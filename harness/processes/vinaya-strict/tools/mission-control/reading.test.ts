import { afterAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, createFolderSource, createReader, type LogHandle } from '@attalabs/vinaya-log-sdk'
import { narrate } from '@harness/kernel/log/client/narration'
import { buildExecution, EXECUTION_NAMES, type ExecutionName } from '@harness/kernel/log/fixtures/executions'
import { normalizeStoredLine } from '@harness/kernel/log/sync/normalize'
import {
  AMBER_AFTER_MS,
  CHANGE_LEAVES_AFTER_MS,
  emptyPicture,
  type Picture,
  PRESUMED_DEAD_AFTER_MS,
  type ReadingEvent,
  type RecordEvent,
  TASK_STATES,
  type TaskPicture
} from './picture'
import { permittedRecord, reduce, reduceAll, reduceAllRecords, reduceRecord, tick } from './reading'

type Fields = Record<string, unknown>

/** An execution's lines as the reading takes them: position from 1, received when the line says it was written (an unreadable line keeps the time before it). */
function eventsOf(name: ExecutionName): ReadingEvent[] {
  let at = 0
  return buildExecution(name).lines.map((fixture, index) => {
    const line = normalizeStoredLine(fixture.raw)
    if (line.type === 'row') at = Date.parse(line.row.time)
    return { position: index + 1, receivedAt: at, line }
  })
}

function replay(events: ReadingEvent[]): Picture {
  return reduceAll(emptyPicture(), events)
}

function only(picture: Picture): TaskPicture {
  expect(picture.tasks).toHaveLength(1)
  return picture.tasks[0] as TaskPicture
}

const counts = (blocking: number, nonBlocking: number, severities: Record<string, number>) => ({
  blocking,
  nonBlocking,
  unclassified: 0,
  severities
})

// ---------------------------------------------------------------------------
// Synthetic lines, built on a real fixture header so they pass the real normaliser.

const template = JSON.parse(buildExecution('green-one-round').lines[0]?.raw as string) as Fields
const T0 = Date.parse('2026-11-01T10:00:00.000Z')
const MIN = 60_000

let seq = 0
function line(
  task: number,
  body: Fields,
  at: number,
  extra: { round?: number; pr?: number } = {}
): ReadingEvent['line'] {
  seq += 1
  const meta = { ...(template.meta as Fields), ts: new Date(at).toISOString(), seq, event_id: `evt-test-${seq}` }
  const subject = { issue: task, role: 'unattributed', ...extra }
  return normalizeStoredLine(JSON.stringify({ meta, subject, payload: {}, ...body }))
}

const loopBody = (event: string, fields: Fields = {}) => ({
  kind: 'dev_review_loop',
  event,
  loop_id: 'loop-test',
  ...fields
})

function loopStarted(task: number, title?: string): Fields {
  return loopBody('loop_started', {
    task,
    ...(title === undefined ? {} : { title }),
    policy: { max_rounds: 5, reviewers: ['code-reviewer', 'security'], models: { developer: 'opus' } }
  })
}

/** Builds events from `[minutesAfterT0, body]` pairs for one task, positions from `start`. */
function stream(task: number, entries: Array<[number, Fields]>, start = 1): ReadingEvent[] {
  return entries.map(([minutes, body], index) => {
    const at = T0 + minutes * MIN
    const round = typeof body.round === 'number' ? body.round : undefined
    return { position: start + index, receivedAt: at, line: line(task, body, at, round === undefined ? {} : { round }) }
  })
}

const heartbeat = (task: number, round = 1) =>
  loopBody('driver_heartbeat', { task, round, phase: 'dispatch_developer' })

function stateAt(events: ReadingEvent[], minutes: number) {
  return only(tick(replay(events), T0 + minutes * MIN).picture)
}

// ---------------------------------------------------------------------------

describe('O6 — every recorded fixture execution replays into its expected picture', () => {
  it('green in one round: ready to merge, one approving round, the merge command', () => {
    const task = only(replay(eventsOf('green-one-round')))
    expect(task).toMatchObject({
      task: 101,
      title: '[fixtures] 101 — A recorded execution',
      state: 'ready_to_merge',
      amber: false,
      pr: 201,
      whoActs: 'the Principal',
      command: 'gh pr merge 201 --squash',
      model: 'sonnet',
      models: { developer: 'sonnet', 'code-reviewer': 'opus' },
      nowLine: 'The loop stopped: every check and review passed.'
    })
    expect(task.rounds).toHaveLength(1)
    expect(task.rounds[0]).toMatchObject({
      n: 1,
      outcome: 'green',
      checksGreen: true,
      agents: { developer: 'done', 'code-reviewer': 'done' },
      confidence: null,
      reviewers: [{ role: 'code-reviewer', outcome: 'approve', blocking: 0, findings: counts(0, 0, {}), shared: false }]
    })
    expect(task.machine).toMatch(/^[0-9a-f]{64}$/)
    for (const role of ['developer', 'code-reviewer']) {
      expect(task.tokens[role]?.unknownTurns).toBe(0)
      expect(task.tokens[role]?.input).toBeGreaterThan(0)
      expect(task.tokens[role]?.output).toBeGreaterThan(0)
    }
  })

  it('three rounds: blocking and non-blocking counts and severities per round, confidence from round 2', () => {
    const task = only(replay(eventsOf('three-rounds-recurring-finding')))
    expect(task).toMatchObject({ task: 102, state: 'ready_to_merge', pr: 202 })
    expect(task.rounds.map((r) => r.outcome)).toEqual(['changes_requested', 'changes_requested', 'green'])
    expect(task.rounds.map((r) => r.confidence)).toEqual([
      null,
      { value: 70, unavailable: false, extraTurnSpent: false },
      { value: 92, unavailable: false, extraTurnSpent: true }
    ])
    expect(task.rounds[0]?.reviewers).toEqual([
      {
        role: 'code-reviewer',
        outcome: 'changes_requested',
        blocking: 1,
        findings: counts(1, 0, { MAJOR: 1 }),
        shared: false
      }
    ])
    expect(task.rounds[1]?.reviewers).toEqual([
      {
        role: 'code-reviewer',
        outcome: 'changes_requested',
        blocking: 1,
        findings: counts(1, 1, { MAJOR: 1, MINOR: 1 }),
        shared: false
      }
    ])
    // Round 3's verdicts name a security reviewer whose own findings no record gives.
    expect(task.rounds[2]?.reviewers).toEqual([
      { role: 'code-reviewer', outcome: 'approve', blocking: 0, findings: counts(0, 0, {}), shared: false },
      { role: 'security', outcome: 'approve', blocking: 0, findings: null, shared: true }
    ])
  })

  it('paused and resumed: the pause is answered, so the green end reads ready to merge', () => {
    const task = only(replay(eventsOf('paused-and-resumed')))
    expect(task).toMatchObject({ task: 103, state: 'ready_to_merge', pr: 203, reason: null })
    expect(task.feed.map((f) => f.text)).toContain('The loop paused for a person: an item needs a person to decide.')
    expect(task.rounds[0]?.findings).toEqual(counts(1, 1, { MAJOR: 1, LOW: 1 }))
  })

  it('escalated handoff: needs you, by its class, with no pull request and so no command', () => {
    const task = only(replay(eventsOf('escalated-handoff')))
    expect(task).toMatchObject({
      task: 104,
      state: 'needs_you',
      reason: 'strategy',
      pr: null,
      whoActs: 'the Principal',
      command: null,
      nowLine: 'Round 1 ended after 8m 48s: a role escalated, a person has to decide.'
    })
    expect(task.rounds[0]).toMatchObject({ outcome: 'escalated', agents: { developer: 'escalated' } })
  })

  it('executions with no loop record give no task: gate runs and usage alone are not a running loop', () => {
    for (const name of ['gate-two-commits', 'gate-no-commit', 'gate-same-commit-twice', 'usage-and-models'] as const) {
      const picture = replay(eventsOf(name))
      expect(picture.tasks).toEqual([])
      expect(picture.skipped).toBe(0)
    }
  })

  it('historical and hostile lines: the two lines the normaliser cannot read are skipped and counted, nothing guessed', () => {
    const picture = replay(eventsOf('historical-and-hostile-lines'))
    expect(picture.skipped).toBe(2)
    expect(picture.tasks).toEqual([])
    expect(picture.readThrough).toBe(7)
  })

  it('every task of every execution is in exactly one of the six states, at any time', () => {
    for (const name of EXECUTION_NAMES) {
      const picture = replay(eventsOf(name))
      for (const minutes of [0, 6, 11, 600]) {
        const later = tick(picture, Date.parse('2026-12-01T00:00:00.000Z') + minutes * MIN).picture
        for (const task of later.tasks) expect(TASK_STATES).toContain(task.state)
      }
    }
  })

  it('a duplicated event and a reconnection in the middle give the same picture as the clean replay', () => {
    for (const name of EXECUTION_NAMES) {
      const events = eventsOf(name)
      const clean = replay(events)
      const middle = Math.floor(events.length / 2)

      const duplicated = [...events.slice(0, middle + 1), events[middle] as ReadingEvent, ...events.slice(middle + 1)]
      expect({ ...replay(duplicated), repeated: 0 }).toEqual(clean)
      expect(replay(duplicated).repeated).toBe(1)

      // A reconnection resends everything from the start up to where it dropped, then carries on.
      const reconnected = [...events.slice(0, middle), ...events.slice(0, middle), ...events.slice(middle)]
      expect({ ...replay(reconnected), repeated: 0 }).toEqual(clean)
    }
  })
})

describe('O4 — the same events in the same position order always give the same picture', () => {
  it('two replays are equal, and the picture is plain data', () => {
    for (const name of EXECUTION_NAMES) {
      const first = replay(eventsOf(name))
      expect(replay(eventsOf(name))).toEqual(first)
      expect(JSON.parse(JSON.stringify(first))).toEqual(first)
    }
  })

  it('order is the position, never the time received', () => {
    const events = eventsOf('three-rounds-recurring-finding')
    const shuffledTimes = events.map((e, i) => ({ ...e, receivedAt: e.receivedAt + ((i * 7919) % 13) * 1000 }))
    const a = only(replay(events))
    const b = only(replay(shuffledTimes))
    expect(b.feed.map((f) => f.text)).toEqual(a.feed.map((f) => f.text))
    expect(b.state).toBe(a.state)
  })

  it('an event at a position already read changes nothing but the repeat count', () => {
    const events = eventsOf('green-one-round')
    const picture = replay(events)
    const again = reduce(picture, events[3] as ReadingEvent)
    expect({ ...again, repeated: 0 }).toEqual(picture)
    expect(again.repeated).toBe(1)
  })

  it('a gap in the positions is read past', () => {
    const events = eventsOf('green-one-round').map((e, i) => ({ ...e, position: (i + 1) * 10 }))
    expect(only(replay(events)).state).toBe('ready_to_merge')
  })

  it('events from before titles were recorded give a task with no title', () => {
    const untitled = eventsOf('green-one-round').map((event, index) => {
      if (index !== 0) return event
      const record = JSON.parse(buildExecution('green-one-round').lines[0]?.raw as string) as Fields
      delete record.title
      return { ...event, line: normalizeStoredLine(JSON.stringify(record)) }
    })
    expect(untitled[0]?.line.type).toBe('row')
    const task = only(replay(untitled))
    expect(task.title).toBeNull()
    expect(task.state).toBe('ready_to_merge')
  })

  it('a later start record with no title keeps the title an earlier one recorded', () => {
    const events = stream(7, [
      [0, loopStarted(7, '[studio-v1] 7 — A task')],
      [1, loopStarted(7)]
    ])
    expect(only(replay(events)).title).toBe('[studio-v1] 7 — A task')
  })

  it('a line the normaliser cannot read is skipped and counted', () => {
    const events = eventsOf('green-one-round')
    const garbage: ReadingEvent = { position: 5.5, receivedAt: 0, line: normalizeStoredLine('{not json') }
    const withGarbage = [...events.slice(0, 5), garbage, ...events.slice(5)]
    const picture = replay(withGarbage)
    expect(picture.skipped).toBe(1)
    expect({ ...picture, skipped: 0 }).toEqual(replay(events))
  })
})

describe('O2 — eight states, in their order', () => {
  it('the order is needs you, presumed dead, stopped itself, needs a look, running, ready to merge, merged, closed', () => {
    expect([...TASK_STATES]).toEqual([
      'needs_you',
      'presumed_dead',
      'stopped_itself',
      'needs_a_look',
      'running',
      'ready_to_merge',
      'merged',
      'closed'
    ])
  })

  it('a pause whose reason needs a person is needs you, and silence after it never makes it dead', () => {
    const events = stream(11, [
      [0, loopStarted(11)],
      [1, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'max_rounds' })],
      [1, loopBody('driver_exited', { task: 11, reason: 'paused', last_decision: 'pause(max_rounds)' })]
    ])
    const task = stateAt(events, 600)
    expect(task).toMatchObject({ state: 'needs_you', reason: 'max_rounds', amber: false })
  })

  it('a loop silent ten minutes with no exit is presumed dead, never paused', () => {
    const events = stream(12, [
      [0, loopStarted(12)],
      [0, heartbeat(12)]
    ])
    expect(stateAt(events, 10).state).toBe('presumed_dead')
    expect(stateAt(events, 10).nowLine).toBe('No sign of life for ten minutes or more, and no exit recorded.')
  })

  it('a stop condition met is stopped itself, with its reason', () => {
    const events = stream(13, [
      [0, loopStarted(13)],
      [1, loopBody('stop_condition_met', { round: 5, condition: 'max_rounds' })]
    ])
    expect(stateAt(events, 60)).toMatchObject({ state: 'stopped_itself', reason: 'max_rounds' })
  })

  it('a pause whose reason is not recognised is needs a look, carrying the last decision word for word', () => {
    const events = stream(
      14,
      [
        [0, loopStarted(14)],
        [1, loopBody('paused', { round: 2, reason: 'principal_item', reason_code: 'brand_new_reason' })],
        [1, loopBody('driver_exited', { task: 14, reason: 'paused', last_decision: 'pause(brand_new_reason)' })]
      ],
      1
    )
    const task = stateAt(events, 60)
    expect(task).toMatchObject({ state: 'needs_a_look', decision: 'pause(brand_new_reason)' })
    expect(task.nowLine).toContain('pause(brand_new_reason)')
  })

  it('an unrecognised pause with no exit after it carries its own recorded code', () => {
    const events = stream(15, [
      [0, loopStarted(15)],
      [1, loopBody('paused', { round: 1, reason: 'refreeze_needed' })]
    ])
    expect(stateAt(events, 60)).toMatchObject({ state: 'needs_a_look', decision: 'refreeze_needed' })
  })

  it("the loop's own pause on a Developer turn result is needs you, as the loop writes it", () => {
    for (const kind of ['blocked', 'needs_ruling', 'rejected', 'stale', 'no_adapter']) {
      const code = `developer_turn_${kind}`
      // The driver-decided pause: a principal stop, then the pause with its code, then the round's end.
      const events = stream(60, [
        [0, loopStarted(60)],
        [1, loopBody('stop_condition_met', { round: 2, condition: 'principal_stop' })],
        [1, loopBody('paused', { round: 2, reason: 'principal_item', reason_code: code })],
        [1, loopBody('driver_exited', { task: 60, reason: 'paused', last_decision: `pause(${code})` })]
      ])
      expect(stateAt(events, 600)).toMatchObject({ state: 'needs_you', reason: code, decision: null })
    }
  })

  it('a pause the loop answers itself leaves the liveness rules in charge', () => {
    const events = stream(16, [
      [0, loopStarted(16)],
      [1, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'stale_driver' })]
    ])
    expect(stateAt(events, 2).state).toBe('running')
    expect(stateAt(events, 11).state).toBe('presumed_dead')
  })

  it('a driver that exited on an error, with nothing else explaining it, is needs a look with its decision', () => {
    const events = stream(17, [
      [0, loopStarted(17)],
      [1, loopBody('driver_exited', { task: 17, reason: 'error', last_decision: 'publish', error_class: 'ENOENT' })]
    ])
    expect(stateAt(events, 60)).toMatchObject({ state: 'needs_a_look', decision: 'publish' })
  })

  it('a re-exec exit is not an exit: the next driver carries on, or silence makes it dead', () => {
    const events = stream(18, [
      [0, loopStarted(18)],
      [1, loopBody('driver_exited', { task: 18, reason: 'reexec', last_decision: 'publish' })]
    ])
    expect(stateAt(events, 2).state).toBe('running')
    expect(stateAt(events, 12).state).toBe('presumed_dead')
  })

  it('a finished driver ended ready; a new round clears it', () => {
    const finished = stream(19, [
      [0, loopStarted(19)],
      [0, loopBody('driver_heartbeat', { task: 19, round: 1, phase: 'publish', pr: 77 })],
      [1, loopBody('driver_exited', { task: 19, reason: 'finished', last_decision: 'publish' })]
    ])
    expect(stateAt(finished, 600)).toMatchObject({
      state: 'ready_to_merge',
      pr: 77,
      command: 'gh pr merge 77 --squash'
    })
    const reentered = [...finished, ...stream(19, [[2, loopBody('round_started', { round: 2, base_head: 'abc' })]], 4)]
    expect(stateAt(reentered, 3).state).toBe('running')
  })

  it('a resume answers the pause, and a resolved handoff stops asking for a person', () => {
    const events = stream(20, [
      [0, loopStarted(20)],
      [1, loopBody('paused', { round: 1, reason: 'principal_item' })],
      [2, { kind: 'handoff', event: 'raised', class: 'authority', reason: 'r', requested_decision: null }],
      [3, loopBody('resumed', { round: 1, by: 'principal' })]
    ])
    expect(stateAt(events, 4).state).toBe('needs_you')
    const resolved = [
      ...events,
      ...stream(
        20,
        [
          [
            4,
            { kind: 'handoff', event: 'resolved', class: 'authority', reason: 'r', resolution: null, resolved_by: null }
          ]
        ],
        5
      )
    ]
    expect(stateAt(resolved, 5).state).toBe('running')
  })

  it('who acts and the exact command follow the state and the pull request', () => {
    const dead = stream(21, [[0, loopBody('driver_heartbeat', { task: 21, round: 2, phase: 'review', pr: 88 })]])
    expect(stateAt(dead, 30)).toMatchObject({ whoActs: 'the Principal', command: 'vinaya dev-review-loop --resume 88' })
    expect(stateAt(dead, 1)).toMatchObject({ whoActs: 'the loop', command: null })
    const paused = [...dead, ...stream(21, [[1, loopBody('paused', { round: 2, reason: 'escalation' })]], 2)]
    expect(stateAt(paused, 1)).toMatchObject({
      whoActs: 'the Principal',
      command: 'vinaya pr rule 88 --file <ruling.md>'
    })
  })

  it('tasks are listed in state order, then by task number', () => {
    const events = [
      ...stream(
        31,
        [
          [0, loopStarted(31)],
          [0, loopBody('stop_condition_met', { round: 1, condition: 'green' })]
        ],
        1
      ),
      ...stream(
        32,
        [
          [0, loopStarted(32)],
          [9, heartbeat(32)]
        ],
        3
      ),
      ...stream(
        33,
        [
          [0, loopStarted(33)],
          [0, loopBody('paused', { round: 1, reason: 'escalation' })]
        ],
        5
      ),
      ...stream(34, [[0, loopStarted(34)]], 7),
      ...stream(
        30,
        [
          [0, loopStarted(30)],
          [0, loopBody('stop_condition_met', { round: 1, condition: 'no_progress' })]
        ],
        8
      )
    ]
    const picture = tick(replay(events), T0 + 12 * MIN).picture
    expect(picture.tasks.map((t) => [t.task, t.state])).toEqual([
      [33, 'needs_you'],
      [34, 'presumed_dead'],
      [30, 'stopped_itself'],
      [32, 'running'],
      [31, 'ready_to_merge']
    ])
  })
})

describe('O3 — time enters only through a tick', () => {
  const events = stream(40, [
    [0, loopStarted(40)],
    [0, heartbeat(40)]
  ])

  it('silence moves a running task to amber at five minutes and presumed dead at ten, reporting the change', () => {
    const start = tick(replay(events), T0).picture
    const four = tick(start, T0 + 4 * MIN + 59_999)
    expect(four.changed).toEqual([])
    expect(only(four.picture)).toMatchObject({ state: 'running', amber: false })

    const five = tick(four.picture, T0 + AMBER_AFTER_MS)
    expect(five.changed).toEqual([40])
    expect(only(five.picture)).toMatchObject({ state: 'running', amber: true })
    expect(only(five.picture).nowLine).toBe('No sign of life for five minutes or more.')

    const nine = tick(five.picture, T0 + 9 * MIN)
    expect(nine.changed).toEqual([])

    const ten = tick(nine.picture, T0 + PRESUMED_DEAD_AFTER_MS)
    expect(ten.changed).toEqual([40])
    expect(only(ten.picture)).toMatchObject({ state: 'presumed_dead', amber: false })
  })

  it('a sign of life brings a silent task back, and reduce never moves the clock itself', () => {
    const dead = tick(replay(events), T0 + 20 * MIN).picture
    const alive = reduce(dead, stream(40, [[21, heartbeat(40)]], 3)[0] as ReadingEvent)
    expect(alive.now).toBe(dead.now)
    expect(only(alive).state).toBe('running')
  })

  it('before any tick there is no silence, and a tick earlier than the last changes nothing', () => {
    expect(only(replay(events)).state).toBe('running')
    const later = tick(replay(events), T0 + 20 * MIN).picture
    const back = tick(later, T0)
    expect(back.changed).toEqual([])
    expect(back.picture).toBe(later)
  })
})

describe('O1 — what a task holds', () => {
  it('reviewers share one changes-requested mark when the record does not say which one blocked', () => {
    const events = stream(50, [
      [0, loopStarted(50)],
      [
        1,
        loopBody('verdicts_read', {
          round: 1,
          head: 'h1',
          all_approve: false,
          blockers: 1,
          findings: [
            { id: 'F1', severity: 'MAJOR', policy_treatment: 'blocking' },
            { id: 'F2', severity: 'MINOR', policy_treatment: 'non_blocking' },
            { id: 'F3', severity: 'NIT' }
          ]
        })
      ]
    ])
    const round = only(replay(events)).rounds[0]
    expect(round?.findings).toEqual({
      blocking: 1,
      nonBlocking: 1,
      unclassified: 1,
      severities: { MAJOR: 1, MINOR: 1, NIT: 1 }
    })
    expect(round?.reviewers).toEqual([
      { role: 'code-reviewer', outcome: 'changes_requested', blocking: null, findings: null, shared: true },
      { role: 'security', outcome: 'changes_requested', blocking: null, findings: null, shared: true }
    ])
  })

  it('a verdict listing each reviewer keeps each outcome and blocking count, still sharing findings it does not attribute', () => {
    const events = stream(51, [
      [0, loopStarted(51)],
      [
        1,
        loopBody('verdicts_read', {
          round: 1,
          head: 'h1',
          all_approve: false,
          blockers: 1,
          findings: [{ id: 'F1', severity: 'HIGH', policy_treatment: 'blocking' }],
          reviewers: [
            { role: 'code-reviewer', outcome: 'approve', blockers: 0 },
            { role: 'security', outcome: 'changes_requested', blockers: 1 }
          ]
        })
      ]
    ])
    expect(only(replay(events)).rounds[0]?.reviewers).toEqual([
      { role: 'code-reviewer', outcome: 'approve', blocking: 0, findings: null, shared: true },
      { role: 'security', outcome: 'changes_requested', blocking: 1, findings: null, shared: true }
    ])
  })

  it('tokens a turn did not record stay unknown, never zero', () => {
    const dispatchBody = (event: string, usage: Fields | null) => ({
      kind: 'dispatch',
      event,
      target_role: 'developer',
      model: 'opus',
      round: 1,
      effect_id: 'eff-1',
      outcome: { type: 'completed' },
      usage
    })
    const unknown = stream(52, [
      [0, loopStarted(52)],
      [1, dispatchBody('outcome_received', null)]
    ])
    expect(only(replay(unknown)).tokens.developer).toEqual({ input: null, output: null, unknownTurns: 1 })
    const mixed = [...unknown, ...stream(52, [[2, dispatchBody('outcome_received', { input: 10, output: 4 })]], 3)]
    expect(only(replay(mixed)).tokens.developer).toEqual({ input: 10, output: 4, unknownTurns: 1 })
    expect(only(replay(unknown)).tokens['code-reviewer']).toBeUndefined()
  })

  it('a loop record with no Issue on its subject finds its task through its loop', () => {
    const started = stream(53, [[0, loopStarted(53, 'titled')]])
    const record = JSON.parse(buildExecution('green-one-round').lines[0]?.raw as string) as Fields
    const orphan: Fields = {
      ...record,
      subject: { issue: null, role: 'unattributed', round: 1 },
      event: 'round_started',
      loop_id: 'loop-test',
      round: 1,
      base_head: 'abc'
    }
    delete orphan.task
    delete orphan.title
    delete orphan.policy
    const event: ReadingEvent = { position: 2, receivedAt: T0 + MIN, line: normalizeStoredLine(JSON.stringify(orphan)) }
    expect(event.line.type).toBe('row')
    expect(only(replay([...started, event])).rounds.map((r) => r.n)).toEqual([1])
  })
})

describe('O5 — feed lines are the Log narration, with no reasoning and no finding text', () => {
  it("a task's feed says exactly what the terminal narration says for the same records", () => {
    for (const name of ['three-rounds-recurring-finding', 'paused-and-resumed', 'escalated-handoff'] as const) {
      const records = buildExecution(name).lines.map((l) => JSON.parse(l.raw) as Fields)
      const terminal = records
        .map((record, index) => narrate(record, records.slice(0, index)))
        .filter((l) => l !== null)
        .map((l) => l.text)
      // The one difference: the terminal prints a recorded escalation class; the board's narration never does.
      expect(only(replay(eventsOf(name))).feed.map((f) => f.text)).toEqual(
        terminal.map((t) => t.replace(/ raised an escalation \([^)]*\)\./, ' raised an escalation.'))
      )
    }
  })

  it('no feed line or now-line carries a confidence reason, a handoff reason or a finding id', () => {
    for (const name of EXECUTION_NAMES) {
      const picture = tick(replay(eventsOf(name)), Date.parse('2026-12-01T00:00:00.000Z')).picture
      const words = picture.tasks.flatMap((t) => [t.nowLine, ...t.feed.map((f) => f.text)]).join('\n')
      for (const secret of [
        'the auth path is covered',
        'every finding is addressed',
        'the brief assumes an approach',
        'keep the brief as written',
        'fnd-'
      ]) {
        expect(words).not.toContain(secret)
      }
    }
  })
})

describe('the board contract — waiting age, replay-stable story entries, event-time commands', () => {
  /** A developer turn that opened a pull request: the dispatch record that tells the reading the task's PR. */
  const prTurn = {
    kind: 'dispatch',
    event: 'outcome_received',
    target_role: 'developer',
    model: 'opus',
    round: 1,
    effect_id: 'eff-pr',
    usage: null
  }
  const escalation = (round: number, klass = 'strategy') => ({
    kind: 'dispatch',
    event: 'outcome_received',
    target_role: 'developer',
    model: 'opus',
    round,
    effect_id: `eff-${round}`,
    outcome: { type: 'escalation', class: klass, comment_id: 1234 },
    usage: null
  })

  it('a wait starts at the event that opened it and a heartbeat, a repeat or a handoff never restart it', () => {
    const events = stream(70, [
      [0, loopStarted(70)],
      [1, { ...prTurn, outcome: { type: 'pr_opened', pr: 700, head: 'abc' } }],
      [2, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'max_rounds' })],
      [5, heartbeat(70)],
      [6, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'max_rounds' })],
      [7, { kind: 'handoff', event: 'raised', class: 'authority', reason: 'r', requested_decision: null }]
    ])
    expect(only(replay(events.slice(0, 2))).attentionSince).toBeNull()
    for (const upTo of [3, 4, 5, 6]) {
      const task = only(replay(events.slice(0, upTo)))
      expect(task.state).toBe('needs_you')
      expect(task.attentionSince).toBe(T0 + 2 * MIN)
    }
  })

  it('a wait that was answered ends, and the next one starts at its own event', () => {
    const events = stream(71, [
      [0, loopStarted(71)],
      [1, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'max_rounds' })],
      [3, loopBody('resumed', { round: 1, by: 'principal' })],
      [4, loopBody('round_started', { round: 2, base_head: 'abc' })],
      [9, loopBody('paused', { round: 2, reason: 'escalation', reason_code: 'no_progress' })]
    ])
    expect(only(replay(events.slice(0, 4))).attentionSince).toBeNull()
    expect(only(replay(events)).attentionSince).toBe(T0 + 9 * MIN)
  })

  it('an unreadable event time leaves the start unknown, and a later event does not invent one', () => {
    const [started, paused, beat] = stream(72, [
      [0, loopStarted(72)],
      [1, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'max_rounds' })],
      [2, heartbeat(72)]
    ]) as [ReadingEvent, ReadingEvent, ReadingEvent]
    const task = only(replay([started, { ...paused, receivedAt: 0 }, beat]))
    expect(task.state).toBe('needs_you')
    expect(task.attentionSince).toBeNull()
  })

  it('a task running or merely amber has no attention start; a presumed-dead one starts at the ten-minute line', () => {
    const events = stream(73, [
      [0, loopStarted(73)],
      [1, heartbeat(73)]
    ])
    expect(stateAt(events, 1 + 5)).toMatchObject({ state: 'running', amber: true, attentionSince: null })
    expect(stateAt(events, 1 + 10)).toMatchObject({
      state: 'presumed_dead',
      attentionSince: T0 + 1 * MIN + PRESUMED_DEAD_AFTER_MS
    })
    expect(stateAt(events, 1 + 9.5).state).toBe('running')
  })

  it('every story entry carries the source event identity, the classification and the command of its own moment', () => {
    const events = stream(74, [
      [0, loopStarted(74)],
      [1, loopBody('round_started', { round: 1, base_head: 'abc' })],
      [2, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'max_rounds' })],
      [3, { ...prTurn, outcome: { type: 'pr_opened', pr: 740, head: 'abc' } }],
      [4, loopBody('resumed', { round: 1, by: 'principal' })],
      [5, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'no_progress' })]
    ])
    const feed = only(replay(events)).feed
    expect(feed.every((f) => f.id.startsWith('evt-test-'))).toBe(true)
    const [started, firstPause, , secondPause] = feed
    expect(feed).toHaveLength(4)
    expect(started).toMatchObject({ personNeeded: false, command: null })
    // The first pause came before any pull request was known: it never borrows the later command.
    expect(firstPause).toMatchObject({ personNeeded: true, command: null })
    expect(secondPause).toMatchObject({ personNeeded: true, command: 'vinaya pr rule 740 --file <ruling.md>' })
  })

  it('a replayed event, delivered again at a new position, is the same entry and not a second one', () => {
    const events = stream(75, [
      [0, loopStarted(75)],
      [1, loopBody('round_started', { round: 1, base_head: 'abc' })]
    ])
    const again = events.map((e, i) => ({ ...e, position: 10 + i }))
    expect(only(replay([...events, ...again])).feed).toHaveLength(1)
  })

  it('poison payloads never reach the narration, the now-line or the classification', () => {
    const events = stream(76, [
      [0, loopStarted(76)],
      [1, escalation(1)],
      [2, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'brand_new_reason_SECRET' })],
      [3, loopBody('stop_condition_met', { condition: 'brand_new_condition_hunter2' })],
      [4, loopBody('driver_exited', { task: 76, reason: 'error', last_decision: 'publish', error_class: 'ENOENT' })],
      [5, loopBody('paused', { round: 1, reason: 'escalation', reason_code: 'developer_turn_needs_ruling' })]
    ])
    const task = only(replay(events))
    const words = [task.nowLine, ...task.feed.map((f) => f.text)].join('\n')
    for (const secret of ['SECRET', 'hunter2', 'brand_new']) expect(words).not.toContain(secret)
    expect(task.feed.map((f) => [f.text, f.personNeeded])).toEqual([
      ['The developer raised an escalation. A person has to decide.', true],
      ['Paused.', false],
      ['The driver stopped on an error.', false],
      ['Paused: developer_turn_needs_ruling.', true]
    ])
  })
})

describe('the permitted input projection', () => {
  it('copies whole numbers, flags and closed-vocabulary words only; every recorded string outside them is dropped', () => {
    const poison = 'SECRET /home/dev/.ssh sk-live-1'
    const dispatched = permittedRecord({
      kind: 'dispatch',
      event: 'outcome_received',
      target_role: poison,
      outcome: { type: 'escalation', class: poison, detail: poison },
      usage: { input: 1 }
    })
    expect(dispatched).toEqual({
      kind: 'dispatch',
      event: 'outcome_received',
      target_role: null,
      outcome: { type: 'escalation' }
    })
    expect(
      permittedRecord({
        kind: 'dev_review_loop',
        event: 'paused',
        loop_id: 'loop-x',
        round: 2,
        reason_code: poison,
        reason: 'escalation',
        detail: poison
      })
    ).toEqual({
      kind: 'dev_review_loop',
      event: 'paused',
      loop_id: 'loop-x',
      round: 2,
      reason_code: null,
      reason: null
    })
    expect(
      permittedRecord({ kind: 'dev_review_loop', event: 'stop_condition_met', condition: poison, extra: poison })
    ).toMatchObject({ condition: null })
    expect(
      permittedRecord({
        kind: 'dev_review_loop',
        event: 'driver_exited',
        reason: poison,
        exit_code: 3,
        error_class: poison,
        last_decision: poison
      })
    ).toMatchObject({ reason: null, exit_code: 3 })
    expect(
      JSON.stringify(
        permittedRecord({
          kind: 'dev_review_loop',
          event: 'verdicts_read',
          reviewers: [{ role: poison, outcome: poison, blockers: 1, findings: [poison] }],
          findings: [poison]
        })
      )
    ).not.toContain('SECRET')
    expect(permittedRecord({ kind: 'dev_review_loop', event: 'heartbeat_unknown' })).toBeNull()
    expect(permittedRecord({ kind: 'gate', event: 'checked' })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// The record reading: every run is written by the log SDK's own writer into a temporary folder and read back with
// the SDK's own folder source and reader, so no fixture is typed by hand.

const logRoot = mkdtempSync(join(tmpdir(), 'mission-control-records-'))
const repoRoot = join(logRoot, 'repo')
mkdirSync(repoRoot)
afterAll(() => rmSync(logRoot, { recursive: true, force: true }))
const RECORD_FOLDER = join(logRoot, 'logs', 'acme-widgets')
const writeErrors: unknown[] = []
let runCounter = 0

const RUN_SEATS = [
  { seat: 'developer', model: 'opus' },
  { seat: 'code-reviewer', model: 'sonnet' },
  { seat: 'security' }
]

function openLog(runId: string, task: number | null): LogHandle {
  return connect({
    runId,
    repository: 'acme/widgets',
    repoRoot,
    runtimeDir: join(logRoot, 'runtime'),
    destination: { folder: join(logRoot, 'logs') },
    ...(task === null ? {} : { workRef: String(task) }),
    onError: (error) => writeErrors.push(error)
  })
}

/** Starts a task's run on a handle of the SDK's own writer. */
function startRun(task: number, over: { seats?: typeof RUN_SEATS; title?: string } = {}) {
  runCounter += 1
  const runId = `run-${task}-${runCounter}`
  const log = openLog(runId, task)
  log.run.started({
    process: 'vinaya-strict',
    roundLimit: 5,
    work: { title: over.title ?? `Task ${task}` },
    seats: over.seats ?? RUN_SEATS
  })
  return { runId, log }
}

/** One agent turn on the open round: `open` leaves it working, the others end it. */
function turn(
  log: LogHandle,
  seat: string,
  round: number,
  how: 'open' | 'returned' | 'escalated' | 'failed' = 'returned'
) {
  log.agent.sent({ seat, round, model: seat === 'developer' ? 'opus' : 'sonnet' })
  if (how === 'returned') log.agent.returned({ outcome: 'done' })
  else if (how === 'escalated') log.agent.returned({ outcome: 'escalation' })
  else if (how === 'failed') log.agent.failed({ errorType: 'timeout' })
}

/** A round that approved: the developer, both reviewers, green checks, every verdict approve. */
function approvedRound(log: LogHandle, n: number) {
  log.round.started({ number: n })
  turn(log, 'developer', n)
  log.checks.read({ round: n, green: true })
  turn(log, 'code-reviewer', n)
  turn(log, 'security', n)
  log.review.verdicts({
    seats: [
      { seat: 'code-reviewer', verdict: 'approve' },
      { seat: 'security', verdict: 'approve' }
    ],
    blockingCount: 0,
    findings: []
  })
  log.round.ended({ outcome: 'green' })
}

/** Every record of the run, in the SDK reader's order, taken as the record reading takes them. */
async function recordsOf(runId: string, startAt = T0, stepMs = 1000): Promise<RecordEvent[]> {
  const reader = createReader(createFolderSource({ folder: RECORD_FOLDER, runId }))
  const update = await reader.readAll()
  expect(update.gaps).toEqual([])
  expect(writeErrors).toEqual([])
  return update.records.map((record, index) => ({ position: index + 1, receivedAt: startAt + index * stepMs, record }))
}

const readRun = async (runId: string, startAt = T0) => reduceAllRecords(emptyPicture(), await recordsOf(runId, startAt))

describe('the record reading — O1, the same task facts as the line reading', () => {
  it('a run that finished ready reads as ready to merge with its pull request, model, machine, seats and story', async () => {
    const { runId, log } = startRun(2458, { title: 'A recorded task' })
    log.change.opened({ change: '31' })
    approvedRound(log, 1)
    log.run.stopRuleMet({ rule: 'approved' })
    log.run.ended({ outcome: 'ready', rounds: 1 })
    log.run.exited({ kind: 'finished', code: 0 })
    const task = only(await readRun(runId))
    expect(task).toMatchObject({
      task: 2458,
      title: 'A recorded task',
      state: 'ready_to_merge',
      amber: false,
      pr: 31,
      prState: 'approved',
      whoActs: 'the Principal',
      command: 'gh pr merge 31 --squash',
      model: 'opus',
      models: { developer: 'opus', 'code-reviewer': 'sonnet' },
      reviewerRoles: ['code-reviewer', 'security'],
      runSeats: ['developer', 'code-reviewer', 'security'],
      reason: null,
      attentionSince: expect.any(Number)
    })
    expect(task.machine).toMatch(/^[0-9a-f]{32}$/)
    expect(task.loopIds).toHaveLength(1)
    expect(task.rounds).toHaveLength(1)
    expect(task.rounds[0]).toMatchObject({ n: 1, outcome: 'green', checksGreen: true })
    expect(task.rounds[0]?.reviewers.map((r) => [r.role, r.outcome])).toEqual([
      ['code-reviewer', 'approve'],
      ['security', 'approve']
    ])
    expect(task.feed.length).toBeGreaterThan(5)
    expect(task.nowLine).toBe(task.feed.at(-1)?.text as string)
  })

  it('a run with nothing recorded about a fact leaves it unknown, never invented', async () => {
    runCounter += 1
    const runId = `run-bare-${runCounter}`
    const log = openLog(runId, 77)
    log.run.started({})
    const task = only(await readRun(runId))
    expect(task).toMatchObject({
      task: 77,
      state: 'running',
      pr: null,
      prState: null,
      model: null,
      models: {},
      reviewerRoles: [],
      runSeats: [],
      command: null,
      rounds: [],
      title: null
    })
  })

  it("the Developer's tokens are summed from the turn that recorded them and an unknown turn stays unknown", async () => {
    const { runId, log } = startRun(41)
    log.round.started({ number: 1 })
    log.agent.sent({ seat: 'developer', round: 1 })
    log.usage.recorded({ inputTokens: 100, outputTokens: 20 })
    log.agent.returned({ outcome: 'done' })
    log.agent.sent({ seat: 'developer', round: 1 })
    log.usage.recorded({ unknownReason: 'not_reported' })
    log.agent.returned({ outcome: 'done' })
    expect(only(await readRun(runId)).tokens).toEqual({ developer: { input: 100, output: 20, unknownTurns: 1 } })
  })

  it('records of a run with no work reference join the task their run was first seen on', async () => {
    const { runId, log } = startRun(52)
    log.change.opened({ change: '60' })
    // The merge is written after the run, by a process that holds only the run's id: it joins by the run's trace.
    const later = openLog(runId, null)
    later.change.merged({ when: Date.now() + MIN })
    const task = only(await readRun(runId))
    expect(task).toMatchObject({ task: 52, state: 'merged', pr: 60 })
  })

  it('a record that names no task and belongs to no known run is read past', async () => {
    runCounter += 1
    const runId = `run-stray-${runCounter}`
    const log = openLog(runId, null)
    log.run.started({})
    log.run.alive()
    const picture = await readRun(runId)
    expect(picture.tasks).toEqual([])
    expect(picture.readThrough).toBe(2)
  })

  it('a record delivered again at a position already read changes nothing but the repeat count', async () => {
    const { runId, log } = startRun(63)
    log.round.started({ number: 1 })
    const events = await recordsOf(runId)
    const once = reduceAllRecords(emptyPicture(), events)
    const twice = reduceAllRecords(once, events)
    expect({ ...twice, repeated: 0 }).toEqual({ ...once, repeated: 0 })
    expect(twice.repeated).toBe(events.length)
    // Replaying the same records into an empty picture is the same picture, whatever time they arrive.
    expect(reduceAllRecords(emptyPicture(), events)).toEqual(once)
  })

  it("a later run of the same task starts the task over: its rounds, pull request and wait are the new run's", async () => {
    const first = startRun(88)
    first.log.change.opened({ change: '5' })
    first.log.change.closed({ when: T0 })
    const second = startRun(88)
    second.log.round.started({ number: 1 })
    const picture = reduceAllRecords(
      reduceAllRecords(emptyPicture(), await recordsOf(first.runId)),
      (await recordsOf(second.runId, T0 + 10 * MIN)).map((e, i) => ({ ...e, position: 1000 + i }))
    )
    const task = only(picture)
    expect(task).toMatchObject({ state: 'running', pr: null, prState: null })
    expect(task.rounds.map((r) => r.n)).toEqual([1])
    expect(task.loopIds).toHaveLength(2)
  })
})

describe('the record reading — O2, eight states', () => {
  it('a round under way is running', async () => {
    const { runId, log } = startRun(1)
    log.round.started({ number: 1 })
    expect(only(await readRun(runId))).toMatchObject({ state: 'running', whoActs: 'the loop', command: null })
  })

  it("a pause for a reason a person must answer, and a person asked, are needs you with the wait's start", async () => {
    const paused = startRun(2)
    paused.log.round.started({ number: 1 })
    paused.log.run.paused({ round: 1, why: 'developer_turn_needs_ruling' })
    const pausedTask = only(await readRun(paused.runId, T0))
    expect(pausedTask).toMatchObject({ state: 'needs_you', reason: 'developer_turn_needs_ruling' })
    // The wait began with the record that opened it, and nothing after it restarts it.
    const opening = (await recordsOf(paused.runId, T0)).find((e) => e.record.name === 'vinaya.pause.started')
    expect(pausedTask.attentionSince).toBe(opening?.receivedAt as number)

    const asked = startRun(3)
    asked.log.person.asked({ kind: 'strategy', key: 'q1', why: 'escalation', startTime: T0 })
    expect(only(await readRun(asked.runId))).toMatchObject({ state: 'needs_you', reason: 'strategy' })
    asked.log.person.answered({ kind: 'strategy', spanId: 'unused', by: 'principal', startTime: T0 })
  })

  it('a resumed pause and an answered question return the task to running', async () => {
    const { runId, log } = startRun(4)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    log.run.resumed({ by: 'person' })
    const task = only(await readRun(runId))
    expect(task).toMatchObject({ state: 'running', attentionSince: null })
    expect(task.signals.pause).toBeNull()
  })

  it('a pause the table does not know is needs a look, with the recorded word as the decision', async () => {
    const { runId, log } = startRun(5)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'a_reason_no_table_knows' })
    expect(only(await readRun(runId))).toMatchObject({ state: 'needs_a_look', decision: 'paused' })
  })

  it('a stop rule other than approval is stopped itself, and approval is ready to merge', async () => {
    const stopped = startRun(6)
    stopped.log.round.started({ number: 1 })
    stopped.log.run.stopRuleMet({ rule: 'round_limit' })
    expect(only(await readRun(stopped.runId))).toMatchObject({ state: 'stopped_itself', reason: 'max_rounds' })

    const ready = startRun(7)
    ready.log.change.opened({ change: '9' })
    ready.log.run.stopRuleMet({ rule: 'approved' })
    expect(only(await readRun(ready.runId))).toMatchObject({
      state: 'ready_to_merge',
      command: 'gh pr merge 9 --squash'
    })
  })

  it('a driver that exited with nothing that explains it is needs a look, and a restart is read as running', async () => {
    const errored = startRun(8)
    errored.log.round.started({ number: 1 })
    errored.log.run.exited({ kind: 'error', errorType: 'crash' })
    expect(only(await readRun(errored.runId))).toMatchObject({
      state: 'needs_a_look',
      reason: 'error',
      decision: 'crash'
    })

    const restarted = startRun(9)
    restarted.log.round.started({ number: 1 })
    restarted.log.run.exited({ kind: 'restarted' })
    expect(only(await readRun(restarted.runId)).state).toBe('running')
  })

  it('silence with no exit is presumed dead, and a task that exited is never silent', async () => {
    const quiet = startRun(10)
    quiet.log.round.started({ number: 1 })
    const dead = only(tick(await readRun(quiet.runId), T0 + 30 * MIN).picture)
    expect(dead).toMatchObject({ state: 'presumed_dead', whoActs: 'the Principal' })
    expect(dead.command).toBeNull()
    expect(dead.attentionSince).toBe(dead.lastSign + PRESUMED_DEAD_AFTER_MS)
  })

  it("merged and closed come from the loop's own change records and nothing else", async () => {
    const merged = startRun(11)
    merged.log.change.opened({ change: '70' })
    approvedRound(merged.log, 1)
    merged.log.run.stopRuleMet({ rule: 'approved' })
    merged.log.run.exited({ kind: 'finished', code: 0 })
    const beforeEnd = only(await readRun(merged.runId))
    expect(beforeEnd.state).toBe('ready_to_merge')
    openLog(merged.runId, 11).change.merged({ when: T0 + MIN, by: 'someone' })
    const mergedTask = only(await readRun(merged.runId))
    expect(mergedTask).toMatchObject({
      state: 'merged',
      prState: 'merged',
      whoActs: 'no one',
      command: null,
      attentionSince: null,
      amber: false
    })

    const closed = startRun(12)
    closed.log.change.opened({ change: '71' })
    openLog(closed.runId, 12).change.closed({ when: T0 + MIN })
    expect(only(await readRun(closed.runId))).toMatchObject({ state: 'closed', prState: 'closed', pr: 71 })

    // A reverted change and an incident are read past: they are not a merge and not a close.
    const reverted = startRun(13)
    reverted.log.change.opened({ change: '72' })
    openLog(reverted.runId, 13).change.reverted({ when: T0 + MIN, reason: 'bad' })
    openLog(reverted.runId, 13).change.incident({ when: T0 + MIN, severity: 'high' })
    expect(only(await readRun(reverted.runId)).state).not.toBe('merged')
    expect(only(await readRun(reverted.runId)).state).not.toBe('closed')
  })

  it("a merged or closed task leaves the picture one hour after the loop's record, and not before", async () => {
    const { runId, log } = startRun(14)
    log.change.opened({ change: '80' })
    const end = Date.parse('2026-11-01T11:00:00.000Z')
    openLog(runId, 14).change.merged({ when: end })
    const picture = await readRun(runId, end - 5000)
    expect(only(picture).state).toBe('merged')
    const justBefore = tick(picture, end + CHANGE_LEAVES_AFTER_MS - 1)
    expect(only(justBefore.picture).state).toBe('merged')
    expect(justBefore.removed).toEqual([])
    const left = tick(justBefore.picture, end + CHANGE_LEAVES_AFTER_MS)
    expect(left.picture.tasks).toEqual([])
    expect(left.removed).toEqual([14])
    expect(Object.values(left.picture.loops)).not.toContain(14)
  })

  it('the eight states sort in board order, then by task number', async () => {
    const picture = emptyPicture()
    const streams: RecordEvent[] = []
    let position = 0
    const add = async (runId: string) => {
      for (const e of await recordsOf(runId, T0 + position * 1000)) streams.push({ ...e, position: ++position })
    }
    const ready = startRun(30)
    ready.log.run.stopRuleMet({ rule: 'approved' })
    const running = startRun(31)
    running.log.round.started({ number: 1 })
    const needs = startRun(32)
    needs.log.run.paused({ why: 'developer_turn_blocked' })
    const look = startRun(33)
    look.log.run.paused({ why: 'unknown_reason_x' })
    const stopped = startRun(34)
    stopped.log.run.stopRuleMet({ rule: 'same_failure' })
    const merged = startRun(35)
    openLog(merged.runId, 35).change.merged({ when: T0 + 1 })
    const closed = startRun(36)
    openLog(closed.runId, 36).change.closed({ when: T0 + 1 })
    const dead = startRun(37)
    for (const run of [ready, running, needs, look, stopped, merged, closed, dead]) await add(run.runId)
    const read = tick(reduceAllRecords(picture, streams), T0 + 20 * MIN).picture
    // Every task but the silent ones is held by an event; the dead one is silent, and the running one too.
    expect(read.tasks.map((t) => [t.task, t.state])).toEqual([
      [32, 'needs_you'],
      [31, 'presumed_dead'],
      [37, 'presumed_dead'],
      [34, 'stopped_itself'],
      [33, 'needs_a_look'],
      [30, 'ready_to_merge'],
      [35, 'merged'],
      [36, 'closed']
    ])
    expect(read.tasks.map((t) => TASK_STATES.indexOf(t.state))).toEqual(
      [...read.tasks.map((t) => TASK_STATES.indexOf(t.state))].sort((a, b) => a - b)
    )
  })
})

describe('the record reading — O3, seats', () => {
  it("each round's seats are the run's recorded seats, each with the state its records give", async () => {
    const { runId, log } = startRun(20)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    turn(log, 'code-reviewer', 1, 'open')
    const working = only(await readRun(runId))
    expect(working.rounds[0]?.seats).toEqual([
      { seat: 'developer', state: 'done' },
      { seat: 'code-reviewer', state: 'working' },
      { seat: 'security', state: 'not_started' }
    ])
  })

  it('changes requested, done, needs a person and no word back are each read from the records', async () => {
    const { runId, log } = startRun(21)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    turn(log, 'code-reviewer', 1)
    turn(log, 'security', 1)
    log.review.verdicts({
      seats: [
        { seat: 'code-reviewer', verdict: 'changes_requested' },
        { seat: 'security', verdict: 'approve' }
      ],
      blockingCount: 2,
      findings: [
        { id: 'f1', severity: 'high', place: 'src/a.ts', blocking: true },
        { id: 'f2', severity: 'low', place: 'src/b.ts', blocking: false }
      ]
    })
    log.round.ended({ outcome: 'changes_requested' })
    log.round.started({ number: 2 })
    turn(log, 'developer', 2, 'escalated')
    turn(log, 'code-reviewer', 2, 'failed')
    const task = only(await readRun(runId))
    expect(task.rounds[0]?.seats).toEqual([
      { seat: 'developer', state: 'done' },
      { seat: 'code-reviewer', state: 'changes_requested' },
      { seat: 'security', state: 'done' }
    ])
    expect(task.rounds[1]?.seats).toEqual([
      { seat: 'developer', state: 'needs_you' },
      { seat: 'code-reviewer', state: 'no_word' },
      { seat: 'security', state: 'not_started' }
    ])
    expect(task.rounds[0]?.findings).toEqual({
      blocking: 1,
      nonBlocking: 1,
      unclassified: 0,
      severities: { high: 1, low: 1 }
    })
    expect(task.rounds[0]?.reviewers.map((r) => [r.role, r.outcome, r.shared])).toEqual([
      ['code-reviewer', 'changes_requested', true],
      ['security', 'approve', true]
    ])
    expect(task.rounds[0]).toMatchObject({ outcome: 'changes_requested', agents: { developer: 'done' } })
    expect(task.rounds[1]?.agents).toEqual({ developer: 'escalated', 'code-reviewer': 'failed' })
  })

  it('a seat the run did not list is shown by its recorded name, after the listed ones', async () => {
    const { runId, log } = startRun(22)
    log.round.started({ number: 1 })
    turn(log, 'accessibility', 1)
    expect(only(await readRun(runId)).rounds[0]?.seats).toEqual([
      { seat: 'developer', state: 'not_started' },
      { seat: 'code-reviewer', state: 'not_started' },
      { seat: 'security', state: 'not_started' },
      { seat: 'accessibility', state: 'done' }
    ])
  })

  it("a lone reviewer owns the round's blocking count; several share it", async () => {
    const { runId, log } = startRun(23, {
      seats: [
        { seat: 'developer', model: 'opus' },
        { seat: 'code-reviewer', model: 'sonnet' }
      ]
    })
    log.round.started({ number: 1 })
    log.review.verdicts({
      seats: [{ seat: 'code-reviewer', verdict: 'changes_requested' }],
      blockingCount: 3,
      findings: []
    })
    const reviewer = only(await readRun(runId)).rounds[0]?.reviewers[0]
    expect(reviewer).toMatchObject({ role: 'code-reviewer', blocking: 3, shared: false })
  })

  it("the Developer's confidence is read from the round's confidence record", async () => {
    const { runId, log } = startRun(24)
    log.round.started({ number: 1 })
    log.agent.sent({ seat: 'developer', round: 1 })
    log.agent.confidenceStated({ confidence: 85 })
    log.agent.returned({ outcome: 'done' })
    log.round.ended({ outcome: 'green' })
    const task = only(await readRun(runId))
    expect(task.rounds[0]?.confidence).toEqual({ value: 85, unavailable: false, extraTurnSpent: false })
    expect(task.feed.map((f) => f.text).join(' ')).toContain('85')
  })
})

describe('the record reading — O4, pull request state', () => {
  it('in review until every reviewer of the newest round approved, then approved, then merged', async () => {
    const { runId, log } = startRun(25)
    log.change.opened({ change: '90' })
    log.round.started({ number: 1 })
    expect(only(await readRun(runId)).prState).toBe('in_review')
    log.review.verdicts({
      seats: [
        { seat: 'code-reviewer', verdict: 'approve' },
        { seat: 'security', verdict: 'changes_requested' }
      ],
      blockingCount: 1,
      findings: [{ id: 'f', severity: 'high', place: 'x', blocking: true }]
    })
    expect(only(await readRun(runId)).prState).toBe('in_review')
    log.round.ended({ outcome: 'changes_requested' })
    log.round.started({ number: 2 })
    expect(only(await readRun(runId)).prState).toBe('in_review')
    log.review.verdicts({
      seats: [
        { seat: 'code-reviewer', verdict: 'approve' },
        { seat: 'security', verdict: 'approve' }
      ],
      blockingCount: 0,
      findings: []
    })
    expect(only(await readRun(runId)).prState).toBe('approved')
    openLog(runId, 25).change.merged({ when: T0 })
    expect(only(await readRun(runId)).prState).toBe('merged')
  })

  it('a task with no pull request has no pull request state', async () => {
    const { runId, log } = startRun(26)
    log.round.started({ number: 1 })
    expect(only(await readRun(runId)).prState).toBeNull()
  })
})

describe('the record reading — O5, last sign and silence', () => {
  it('every record moves the last sign, the two-minute sign of life included, and only the tick moves silence', async () => {
    const { runId, log } = startRun(27)
    log.round.started({ number: 1 })
    const events = await recordsOf(runId, T0, 1000)
    const quiet = reduceAllRecords(emptyPicture(), events)
    const last = events.at(-1)?.receivedAt as number
    expect(only(quiet)).toMatchObject({ lastSign: last, amber: false, state: 'running' })

    // Five minutes of silence: amber, still running. Arrival of a record alone never moves it.
    const amber = tick(quiet, last + AMBER_AFTER_MS).picture
    expect(only(amber)).toMatchObject({ state: 'running', amber: true })
    expect(only(amber).nowLine).toBe('No sign of life for five minutes or more.')
    // Ten minutes: presumed dead.
    expect(only(tick(amber, last + PRESUMED_DEAD_AFTER_MS).picture).state).toBe('presumed_dead')

    // The writer's own sign of life arrives at minute six: the last sign moves to it, and the next tick finds a live task.
    log.run.alive()
    const more = (await recordsOf(runId)).slice(events.length)
    expect(more.map((e) => e.record.name)).toEqual(['vinaya.run.alive'])
    const sign = last + 6 * MIN
    const alive = reduceRecord(amber, { position: events.length + 1, receivedAt: sign, record: more[0]!.record })
    expect(only(alive).lastSign).toBe(sign)
    expect(only(tick(alive, sign + 1000).picture)).toMatchObject({ state: 'running', amber: false })
    expect(only(tick(alive, sign + AMBER_AFTER_MS).picture).amber).toBe(true)
  })

  it('a task that is waiting for a person is never silent', async () => {
    const { runId, log } = startRun(28)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    const waiting = tick(await readRun(runId), T0 + 3 * 60 * MIN).picture
    expect(only(waiting)).toMatchObject({ state: 'needs_you', amber: false })
  })
})

describe("the record reading — O6, the story is the SDK's narration of permitted facts only", () => {
  const SECRET = 'SENTINEL-SECRET-9d1'

  it('no finding place, command, reason text or other raw attribute reaches a story line or the picture', async () => {
    const { runId, log } = startRun(29)
    log.round.started({ number: 1 })
    log.agent.sent({ seat: 'developer', round: 1 })
    const step = log.agent.stepStarted({ tool: 'Bash', kind: 'running', target: `rm -rf ${SECRET}` })
    log.agent.stepEnded(step, { errorType: 'failed', errorLine: SECRET })
    log.agent.confidenceStated({ confidence: 70, reason: SECRET })
    log.agent.returned({ outcome: 'done' })
    log.review.verdicts({
      seats: [{ seat: 'code-reviewer', verdict: 'changes_requested' }],
      blockingCount: 1,
      findings: [{ id: SECRET, severity: 'high', place: `${SECRET}/file.ts`, blocking: true }]
    })
    log.run.paused({ round: 1, why: SECRET })
    log.person.asked({ kind: 'strategy', key: 'q', why: SECRET, decision: SECRET, howToAnswer: SECRET, startTime: T0 })
    log.run.exited({ kind: 'error', errorType: 'a_crash' })
    const task = only(await readRun(runId))
    expect(task.feed.length).toBeGreaterThan(3)
    expect(JSON.stringify(task.feed)).not.toContain(SECRET)
    // The step is not in the story at all, and a pause whose reason the table does not know is told bare.
    expect(task.feed.some((f) => f.text.toLowerCase().includes('bash'))).toBe(false)
    expect(task.feed.map((f) => f.text)).toContain('Paused.')
    // The state fields carry no recorded free text either.
    expect(JSON.stringify({ reason: task.reason, decision: task.decision, nowLine: task.nowLine })).not.toContain(
      SECRET
    )
    expect(JSON.stringify(task.signals)).not.toContain(SECRET)
  })

  it("every story line is the SDK narration of the record, with the reading's own seat names", async () => {
    const { runId, log } = startRun(30 + 100)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    log.checks.read({ round: 1, green: false })
    const task = only(await readRun(runId))
    expect(task.feed.map((f) => [f.kind, f.text])).toEqual([
      ['starting', 'The run started.'],
      ['starting', 'Round 1 started.'],
      ['working', 'The developer is working on round 1.'],
      ['done', 'The developer finished its turn.'],
      ['failed', 'Round 1: the checks failed.']
    ])
    expect(new Set(task.feed.map((f) => f.id)).size).toBe(task.feed.length)
  })

  it("a pause that needs a person, and an escalation, are marked as a person's to answer", async () => {
    const { runId, log } = startRun(131)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1, 'escalated')
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    const task = only(await readRun(runId))
    const needed = task.feed.filter((f) => f.personNeeded).map((f) => f.kind)
    expect(needed.length).toBe(2)
    // The command an entry carries is the one the task had when the entry was read.
    expect(task.feed.find((f) => f.text === 'Round 1 started.')?.command).toBeNull()
  })

  it('the reading takes every name from the SDK catalogue: none is copied as a string', () => {
    const source = readFileSync(join(import.meta.dir, 'reading.ts'), 'utf8')
    expect(source).not.toMatch(/['"`](?:vinaya|gen_ai|error)\.[a-z_.]+['"`]/)
  })
})

describe('the reading is bundlable', () => {
  it('imports only the log SDK, the kernel narration, the normaliser row type and its own picture — no Node built-in, no I/O', () => {
    for (const file of ['reading.ts', 'picture.ts']) {
      const source = readFileSync(join(import.meta.dir, file), 'utf8')
      const specifiers = [...source.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
      for (const specifier of specifiers) {
        expect([
          '@attalabs/vinaya-log-sdk',
          '@harness/kernel/log/client/narration',
          '@harness/kernel/log/roles',
          '@harness/kernel/log/sync/row',
          '../../integration/log/log-roles',
          './picture'
        ]).toContain(specifier as string)
      }
    }
  })
})
