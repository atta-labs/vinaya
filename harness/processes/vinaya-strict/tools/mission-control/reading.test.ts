import { afterAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import { connect, type LogHandle } from '@attalabs/vinaya-log-sdk/writer'
import { createFolderSource, createReader, identityOf } from '@attalabs/vinaya-log-sdk/reader'
import {
  AMBER_AFTER_MS,
  CHANGE_LEAVES_AFTER_MS,
  emptyPicture,
  FEED_CAP,
  type Picture,
  PRESUMED_DEAD_AFTER_MS,
  type RecordEvent,
  type SeatPicture,
  TASK_STATES,
  type TaskPicture,
  TERMINAL_CAP,
  TERMINAL_CURSOR_MAX,
  terminalCutoff,
  terminalEnd,
  terminalEntriesAfter,
  terminalTestCount
} from './picture'
import { createRecordFollow } from '../follow-records'
import { START_REFUSAL_KINDS } from '../../loops/dev-review/run-control/start-refusal'
import { writtenPauseCodes } from '@harness/kernel/log/fixtures/pause-codes'
import { pauseWords, reasonWaitsOn } from '@harness/kernel/log/client/narration'
import type { TerminalLine } from '../record-lines'
import { rulingCommand } from '../task-contract/ruling-ordinal'
import * as reading from './reading'
import { reduceAllRecords, reduceRecord, tick } from './reading'

function only(picture: Picture): TaskPicture {
  expect(picture.tasks).toHaveLength(1)
  return picture.tasks[0] as TaskPicture
}

/** A round's seats as the board draws them: name and state, without the turn times. */
function seatStates(seats: SeatPicture[] | undefined) {
  return seats?.map(({ seat, state }) => ({ seat, state }))
}

const T0 = Date.parse('2026-11-01T10:00:00.000Z')
const MIN = 60_000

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

describe('the record reading — why a task that asks a person waits', () => {
  const KINDS = [
    ['authority', 'a person was asked to decide as the authority'],
    ['product', 'a person was asked for a product decision'],
    ['strategy', 'a person was asked for a strategy decision']
  ] as const
  const ask = (log: LogHandle, kind: (typeof KINDS)[number][0]) =>
    log.person.asked({ kind, key: 'q', why: 'escalation', startTime: T0 })
  const read = async (runId: string) => only(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)))

  it("gives the open pause's sentence, and no code name in the line about now or in the story", async () => {
    const { runId, log } = startRun(900)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_needs_ruling' })
    ask(log, 'authority')
    const task = await read(runId)
    expect(task).toMatchObject({ state: 'needs_you', reason: 'paused: the developer needs a ruling' })
    for (const text of [task.nowLine, ...task.feed.map((entry) => entry.text)]) {
      expect(text).not.toContain('developer_turn_')
      expect(text).not.toContain('authority')
    }
    expect(task.nowLine).toBe('The loop paused for a person: the Developer needs a ruling.')
  })

  it("gives the recorded cause's sentence before the pause code's", async () => {
    const { runId, log } = startRun(901)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_needs_ruling', cause: 'usage-limit' })
    ask(log, 'authority')
    expect((await read(runId)).reason).toBe("paused: the agent's usage limit is used up")
  })

  it('keeps the state, wait and command of a rejected turn with an unknown cause, and words its story', async () => {
    const { runId, log } = startRun(902)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_rejected', cause: 'unknown' })
    const task = await read(runId)
    expect(task).toMatchObject({ state: 'running', attentionSince: null, whoActs: 'the loop', command: null })
    expect(task.feed.at(-1)?.text).toBe("The loop paused itself: the Developer's turn result was rejected.")
  })

  it('gives each kind of question its own sentence when no pause says why', async () => {
    for (const [index, [kind, sentence]] of KINDS.entries()) {
      const number = 911 + index * 3
      const alone = startRun(number)
      alone.log.round.started({ number: 1 })
      ask(alone.log, kind)
      expect((await read(alone.runId)).reason).toBe(sentence)

      const ended = startRun(number + 1)
      ended.log.round.started({ number: 1 })
      ended.log.run.paused({ round: 1, why: 'developer_turn_blocked' })
      ask(ended.log, kind)
      ended.log.run.resumed({ by: 'person' })
      expect((await read(ended.runId)).reason).toBe(sentence)

      const unheard = startRun(number + 2)
      unheard.log.round.started({ number: 1 })
      unheard.log.run.paused({ round: 1, why: 'a_reason_no_table_knows' })
      ask(unheard.log, kind)
      expect((await read(unheard.runId)).reason).toBe(sentence)
    }
  })
})

describe('the record reading — the line of a waiting task', () => {
  type Order = 'end after the pause' | 'end before the pause'
  const ORDERS: Order[] = ['end after the pause', 'end before the pause']

  /** A run as the loop records a decided pause: the stop for a person, the pause and the end of its round. */
  async function pausedRun(code: string, order: Order, asked: boolean): Promise<TaskPicture> {
    const { runId, log } = startRun(950)
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'person_stop' })
    const end = () => log.round.ended({ outcome: 'changes_requested' })
    if (order === 'end before the pause') end()
    log.run.paused({ round: 1, why: code })
    if (asked) log.person.asked({ kind: 'authority', key: 'q', why: 'escalation', startTime: T0 })
    if (order === 'end after the pause') end()
    return only(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)))
  }

  for (const asked of [true, false]) {
    const which = asked ? 'with' : 'without'

    for (const order of ORDERS) {
      it(`gives the reason, the ${order}, ${which} a question`, async () => {
        const task = await pausedRun('developer_turn_needs_ruling', order, asked)
        expect(task.state).toBe('needs_you')
        expect(task.nowLine).toBe('The loop paused for a person: the Developer needs a ruling.')
      })
    }

    it(`holds the words of every pause code the loop writes, ${which} a question`, async () => {
      for (const code of writtenPauseCodes()) {
        const task = await pausedRun(code, 'end after the pause', asked)
        const words = pauseWords(code) as string
        expect({ code, holds: task.nowLine.toLowerCase().includes(words.toLowerCase()) }).toEqual({ code, holds: true })
        expect(task.nowLine).not.toContain('Round 1 ended')
        if (code.includes('_')) expect(task.nowLine).not.toContain(code)
      }
    })
  }

  // The state each newly worded code had while it had no words: none of them moves a task.
  for (const code of [
    'developer_refusal_cap',
    'developer_blocked_recovery',
    'developer_forge_outage',
    'developer_rate_limited',
    'halt'
  ]) {
    it(`leaves ${code} in the state of a code that is not known, ${ORDERS.length} orders`, async () => {
      for (const order of ORDERS) {
        for (const asked of [true, false]) {
          const unknown = await pausedRun('a_reason_no_table_knows', order, asked)
          const task = await pausedRun(code, order, asked)
          expect(task.state).toBe(unknown.state)
          expect(task.whoActs).toBe(unknown.whoActs)
        }
      }
    })
  }

  it('says a person acts on refused work, and claims no one for a halt', async () => {
    const refused = await pausedRun('developer_refusal_cap', 'end after the pause', false)
    expect(refused).toMatchObject({
      state: 'needs_a_look',
      nowLine: "The loop paused for a person: the Developer's work was refused too many times."
    })
    const halted = await pausedRun('halt', 'end after the pause', false)
    expect(reasonWaitsOn('halt')).toBeNull()
    expect(halted).toMatchObject({ state: 'needs_a_look', nowLine: 'The loop paused: the pause names no reason.' })
    const asked = await pausedRun('halt', 'end after the pause', true)
    expect(asked).toMatchObject({
      state: 'needs_you',
      nowLine: 'The loop paused for a person: the pause names no reason.'
    })
  })

  it('keeps the reason after the driver that paused has left', async () => {
    const { runId, log } = startRun(951)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_refusal_cap' })
    log.round.ended({ outcome: 'changes_requested' })
    log.run.exited({ kind: 'paused', code: 0 })
    expect(only(await readRun(runId)).nowLine).toContain('refused too many times')
  })

  it.each([
    ['signal', 'The driver was stopped by a signal.'],
    ['error', 'The driver exited with an error.']
  ] as const)('does not say the loop goes on by itself once the driver left on %s', async (kind, line) => {
    const { runId, log } = startRun(953)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'ruling_posted' })
    log.round.ended({ outcome: 'changes_requested' })
    log.run.exited({ kind, code: 1 })
    expect(only(await readRun(runId))).toMatchObject({ state: 'needs_a_look', nowLine: line })
  })

  it('tells a round recorded as stopped as stopped in the story', async () => {
    const { runId, log } = startRun(952)
    log.round.started({ number: 1 })
    log.round.ended({ outcome: 'stopped' })
    const task = only(await readRun(runId))
    expect(task.feed.at(-1)?.text).toContain('stopped before it was complete')
  })
})

const RUN_SEATS = [
  { seat: 'developer', model: 'opus' },
  { seat: 'code-reviewer', model: 'sonnet' },
  { seat: 'security' }
]

function openLog(runId: string, task: number | null, governed = false): LogHandle {
  return connect({
    runId,
    repository: 'acme/widgets',
    repoRoot,
    runtimeDir: join(logRoot, 'runtime'),
    destination: { folder: join(logRoot, 'logs') },
    ...(task === null ? {} : { workRef: String(task) }),
    ...(governed ? { provenance: 'governed' as const } : {}),
    onError: (error) => writeErrors.push(error)
  })
}

/** Starts a task's run on a handle of the SDK's own writer; `governed` writes the loop's own records. */
function startRun(task: number, over: { seats?: typeof RUN_SEATS; title?: string; governed?: boolean } = {}) {
  runCounter += 1
  const runId = `run-${task}-${runCounter}`
  const log = openLog(runId, task, over.governed ?? false)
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

/** What a ready task has besides its approvals: a pull request, and its checks run and passed. */
function passed(log: LogHandle, change = '9') {
  log.change.opened({ change })
  log.checks.ci({ result: 'green', failing: [] })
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
  log.checks.ci({ result: 'green', failing: [] })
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
  it('reads work details from the start and clears them for a new run that recorded none', async () => {
    const runId = 'work-fields-at-start'
    const log = openLog(runId, 20)
    const sources = ['docs/What changed?.md', 'docs/Windows\\Linux.md']
    const trackerUrl = 'https://example.com/issues/20?show_signature=1'
    log.run.started({
      work: { url: trackerUrl, tracker: 'github', group: 'board', milestone: 'Brain', sources }
    })
    log.run.ended({ outcome: 'ready' })
    const events = await recordsOf(runId)
    const picture = reduceAllRecords(emptyPicture(), events)
    expect(only(picture)).toMatchObject({ trackerUrl, tracker: 'github', group: 'board', milestone: 'Brain', sources })

    const later = startRun(20)
    const laterEvents = await recordsOf(later.runId)
    const next = reduceAllRecords(
      picture,
      laterEvents.map((event) => ({ ...event, position: event.position + events.length }))
    )
    expect(only(next)).toMatchObject({ trackerUrl: null, tracker: null, group: null, milestone: null, sources: [] })
  })

  it('names the machine from os.type, never the hashed host id, and reads none when os.type is absent', async () => {
    const { runId, log } = startRun(2459)
    log.run.ended({ outcome: 'ready' })
    const events = await recordsOf(runId)
    const withOs = (osType: string | undefined) =>
      events.map((event) => {
        const resource: Record<string, string> = { ...event.record.resource, [A.hostId]: 'a'.repeat(32) }
        if (osType === undefined) delete resource[A.osType]
        else resource[A.osType] = osType
        return { ...event, record: { ...event.record, resource } }
      })
    const read = (osType: string | undefined) => only(reduceAllRecords(emptyPicture(), withOs(osType))).machine
    expect(read('darwin')).toBe('mac')
    expect(read('linux')).toBe('linux')
    expect(read('win32')).toBe('windows')
    expect(read('freebsd')).toBe('freebsd')
    expect(read('constructor')).toBe('constructor')
    expect(read(undefined)).toBeNull()
  })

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
    expect(task.machine).toMatch(/^(mac|linux|windows)$/)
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
    const prUrl = 'https://example.com/acme/widgets/pull/5'
    first.log.change.opened({ change: '5', link: prUrl })
    first.log.change.closed({ when: T0 })
    const opened = await readRun(first.runId)
    expect(only(opened)).toMatchObject({ pr: 5, prUrl })
    const second = startRun(88)
    second.log.round.started({ number: 1 })
    const picture = reduceAllRecords(
      opened,
      (await recordsOf(second.runId, T0 + 10 * MIN)).map((e, i) => ({ ...e, position: 1000 + i }))
    )
    const task = only(picture)
    expect(task).toMatchObject({ state: 'running', pr: null, prUrl: null, prState: null })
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
    expect(pausedTask).toMatchObject({ state: 'needs_you', reason: 'paused: the developer needs a ruling' })
    // The wait began with the record that opened it, and nothing after it restarts it.
    const opening = (await recordsOf(paused.runId, T0)).find((e) => e.record.name === 'vinaya.pause.started')
    expect(pausedTask.attentionSince).toBe(opening?.receivedAt as number)

    const asked = startRun(3)
    asked.log.person.asked({ kind: 'strategy', key: 'q1', why: 'escalation', startTime: T0 })
    expect(only(await readRun(asked.runId))).toMatchObject({
      state: 'needs_you',
      reason: 'a person was asked for a strategy decision'
    })
    asked.log.person.answered({ kind: 'strategy', spanId: 'unused', by: 'principal', startTime: T0 })
  })

  it('a stop answered by a person clears when the pause ends in the same round', async () => {
    const { runId, log } = startRun(4)
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'person_stop' })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    expect(only(await readRun(runId)).state).toBe('needs_you')
    log.run.resumed({ by: 'person' })
    const task = only(await readRun(runId))
    expect(task).toMatchObject({ state: 'running', attentionSince: null })
    expect(task.signals.pause).toBeNull()
    expect(task.signals.stop).toBeNull()
  })

  for (const timing of ['distinct milliseconds', 'same millisecond', 'same recorded time']) {
    it(`a stop answered by a person is ignored after the resume with ${timing}`, async () => {
      const { runId, log } = startRun(41)
      log.round.started({ number: 1 })
      log.run.stopRuleMet({ rule: 'person_stop' })
      log.run.paused({ round: 1, why: 'developer_turn_blocked' })
      log.run.resumed({ by: 'person' })
      log.run.stopRuleMet({ rule: 'round_limit' })
      const events = (await recordsOf(runId)).map((event, index) => ({
        ...event,
        receivedAt: timing === 'distinct milliseconds' ? event.receivedAt : T0,
        record: {
          ...event.record,
          time: String(BigInt(T0) * 1_000_000n + (timing === 'same recorded time' ? 0n : BigInt(index)))
        }
      }))
      const [stop, nextStop] = events.filter((e) => e.record.name === E.stopRuleMet)
      const pause = events.find((e) => e.record.name === E.pauseStarted)!
      // The pause start has not arrived, so only the person's resume can make this stop late.
      const resumed = reduceAllRecords(
        emptyPicture(),
        events.filter((e) => e !== stop && e !== pause && e !== nextStop)
      )
      expect(only(resumed).state).toBe('running')
      const afterStop = reduceRecord(resumed, { ...stop!, position: events.length + 1 })
      expect(only(afterStop).signals.stop).toBeNull()
      const late = reduceRecord(afterStop, { ...pause, position: events.length + 2 })
      expect(only(late).state).toBe('running')
      expect(only(late).signals.pause).toBeNull()
      const newer = reduceRecord(late, { ...nextStop!, position: events.length + 3 })
      expect(only(newer)).toMatchObject({ state: 'stopped_itself', reason: 'stopped: round limit' })
    })
  }

  it('a stop answered by a person leaves an open question in charge', async () => {
    const { runId, log } = startRun(42)
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'person_stop' })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    log.person.asked({ kind: 'strategy', key: 'q', why: 'escalation', startTime: T0 })
    log.run.resumed({ by: 'person' })
    expect(only(await readRun(runId))).toMatchObject({
      state: 'needs_you',
      reason: 'a person was asked for a strategy decision'
    })
    const events = await recordsOf(runId)
    const ask = events.find((e) => e.record.name === E.personAsked)!
    const resumed = reduceAllRecords(
      emptyPicture(),
      events.filter((e) => e !== ask)
    )
    const deliveredLate = reduceRecord(resumed, { ...ask, position: events.length + 1 })
    expect(only(deliveredLate).state).toBe('needs_you')
    log.person.answered({ kind: 'strategy', spanId: 'unused', by: 'principal', startTime: T0 })
    expect(only(await readRun(runId)).state).toBe('running')
  })

  it('a stop before a carried-on run clears when the run returns to develop', async () => {
    const { runId, log } = startRun(43)
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'person_stop' })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    log.run.resumed({ by: 'run' })
    expect(only(await readRun(runId)).state).toBe('stopped_itself')
    log.run.stageChanged({ to: 'develop', round: 1 })
    expect(only(await readRun(runId)).state).toBe('running')
  })

  it('a stop before a carried-on run is ignored when develop arrives first', async () => {
    const { runId, log } = startRun(46)
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'person_stop' })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    log.run.resumed({ by: 'run' })
    log.run.stageChanged({ to: 'develop', round: 1 })
    const events = await recordsOf(runId)
    const develop = events.find((e) => e.record.name === E.stageChanged)!
    const delivered = [...events.slice(0, 2), develop, ...events.slice(2, -1)].map((event, index) => ({
      ...event,
      position: index + 1
    }))
    const task = only(reduceAllRecords(emptyPicture(), delivered))
    expect(task.state).toBe('running')
    expect(task.signals.stop).toBeNull()
    expect(task.signals.pause).toBeNull()
  })

  it('a stop that stands after cancellation survives a resume and a return to develop', async () => {
    const { runId, log } = startRun(44)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    log.run.cancelled()
    log.run.resumed({ by: 'person' })
    const cancelled = { state: 'stopped_itself', reason: 'stopped: cancelled' }
    expect(only(await readRun(runId))).toMatchObject(cancelled)
    log.run.stageChanged({ to: 'develop', round: 1 })
    expect(only(await readRun(runId))).toMatchObject(cancelled)
    const events = await recordsOf(runId)
    const cancel = events.find((e) => e.record.name === E.cancelled)!
    const beforeCancel = reduceAllRecords(
      emptyPicture(),
      events.filter((e) => e !== cancel)
    )
    const deliveredLate = reduceRecord(beforeCancel, { ...cancel, position: events.length + 1 })
    expect(only(deliveredLate)).toMatchObject(cancelled)
  })

  it('a stop that stands when the run ends keeps its stop rule reason', async () => {
    const { runId, log } = startRun(45)
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'round_limit' })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    log.run.ended({ outcome: 'stopped' })
    const task = only(await readRun(runId))
    expect(task).toMatchObject({ state: 'stopped_itself', reason: 'stopped: round limit' })
    expect(task.signals.pause).toBeNull()
  })

  it('a pause the table does not know is needs a look, with the recorded word as the decision', async () => {
    const { runId, log } = startRun(5)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'a_reason_no_table_knows' })
    expect(only(await readRun(runId))).toMatchObject({
      state: 'needs_a_look',
      reason: 'the driver paused',
      decision: 'paused',
      nowLine: 'The driver paused.'
    })
  })

  it('every code with a sentence reads as it, an unknown code as recorded and a missing one as null', () => {
    expect(reading.reasonSentence('max_rounds')).toBe('stopped: round limit')
    for (const code of [
      'escalation',
      'escalated',
      'approved_repairs_spent',
      'ready_push_failed',
      'no_progress',
      'confidence',
      'reappearance',
      'repeat_finding',
      'repeat_failure',
      'time_budget',
      'infrastructure',
      'no_push',
      'objectives_changed',
      'ruling_posted',
      'stale_driver',
      'brief_superseded',
      'policy_changed',
      'sandbox_refused',
      'missing_source',
      'principal_stop',
      'cancelled',
      'stopped',
      'developer_turn_blocked',
      'developer_turn_needs_ruling',
      'developer_turn_rejected',
      'developer_turn_stale',
      'developer_turn_no_adapter',
      'paused',
      'error',
      'signal',
      'unknown',
      'authority',
      'product',
      'strategy',
      'handoff'
    ]) {
      const sentence = reading.reasonSentence(code)
      expect(sentence).not.toBe(code)
      expect(sentence).toMatch(/^[a-z][a-z' :,]+$/)
    }
    expect(reading.reasonSentence('a_reason_no_table_knows')).toBe('a_reason_no_table_knows')
    expect(reading.reasonSentence(null)).toBeNull()
  })

  it('a stop rule other than approval is stopped itself, and approval is ready to merge', async () => {
    const stopped = startRun(6)
    stopped.log.round.started({ number: 1 })
    stopped.log.run.stopRuleMet({ rule: 'round_limit' })
    expect(only(await readRun(stopped.runId))).toMatchObject({
      state: 'stopped_itself',
      reason: 'stopped: round limit'
    })

    const ready = startRun(7)
    ready.log.change.opened({ change: '9' })
    ready.log.checks.ci({ result: 'green', failing: [] })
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
      reason: 'the driver exited with an error',
      nowLine: 'The driver exited with an error.',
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

  it('a silent task with a pull request names a command the Engine answers, never the removed runner', async () => {
    const quiet = startRun(12)
    quiet.log.change.opened({ change: '14' })
    quiet.log.round.started({ number: 1 })
    const dead = only(tick(await readRun(quiet.runId), T0 + 30 * MIN).picture)
    expect(dead).toMatchObject({ state: 'presumed_dead', whoActs: 'the Principal', command: 'vinaya task status' })
    expect(dead.command).not.toContain('dev-review-loop')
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
    // A later record of the same run, such as the exit written just after the merge, never brings the task back.
    openLog(runId, 14).run.exited({ kind: 'finished', code: 0 })
    const after = await recordsOf(runId, end + CHANGE_LEAVES_AFTER_MS + 1000)
    const last = after.at(-1)
    if (!last) throw new Error('the exit was not recorded')
    const read = reduceRecord(left.picture, { ...last, position: 1_000_000 })
    expect(read.tasks).toEqual([])
  })

  it('reads a merged run opened more than an hour later as gone, never as ready (the exit after the merge)', async () => {
    const { runId, log } = startRun(15)
    log.change.opened({ change: '81' })
    log.run.stopRuleMet({ rule: 'approved' })
    const end = Date.parse('2026-11-01T11:00:00.000Z')
    openLog(runId, 15).change.merged({ when: end })
    openLog(runId, 15).run.exited({ kind: 'finished', code: 0 })
    // The board opens a day later: its clock is already past the hour when it reads the merge.
    const opened = tick(emptyPicture(), end + 24 * 60 * MIN).picture
    const picture = reduceAllRecords(opened, await recordsOf(runId, end - 5000))
    expect(picture.tasks).toEqual([])
    // A new run of the same task comes back.
    const again = startRun(15)
    const next = reduceAllRecords(
      picture,
      (await recordsOf(again.runId, end + 24 * 60 * MIN)).map((e, i) => ({ ...e, position: 1_000_000 + i }))
    )
    expect(next.tasks.map((t) => t.task)).toEqual([15])
  })

  it('is ready to merge only with a pull request and passed checks, and says what else it waits for', async () => {
    const approved = async (task: number, more: (log: LogHandle) => void, over = true) => {
      const { runId, log } = startRun(task)
      more(log)
      log.run.stopRuleMet({ rule: 'approved' })
      if (over) log.run.exited({ kind: 'finished', code: 0 })
      return only(await readRun(runId))
    }
    const open = (result?: 'green' | 'red' | 'pending' | 'skipped') => (log: LogHandle) => {
      log.change.opened({ change: '21' })
      if (result) log.checks.ci({ result, failing: result === 'red' ? ['test'] : [] })
    }
    type Seen = { state: string; nowLine: string; command: string | null; ready: boolean }
    const read = async (task: number, more: (log: LogHandle) => void, over?: boolean): Promise<Seen> => {
      const { state, nowLine, command, readyAt } = await approved(task, more, over)
      return { state, nowLine, command, ready: readyAt != null }
    }
    const waits = (nowLine: string) => ({ state: 'needs_a_look', nowLine, command: null, ready: false })
    expect(await read(301, () => {})).toEqual(waits('Approved. Waiting for the pull request.'))
    expect(await read(302, open())).toEqual(waits("Approved. The checks' result is not recorded."))
    expect(await read(303, open('red'))).toEqual(waits('Approved. The checks failed.'))
    expect(await read(304, open('pending'))).toEqual(waits('Approved. Waiting for the checks.'))
    expect(await read(305, open('skipped'))).toEqual(waits('Approved. No checks ran.'))
    expect(await read(306, open('green'))).toMatchObject({ state: 'ready_to_merge', ready: true })
    // While its run goes on it is at work, not something to look at.
    expect(await read(307, open(), false)).toMatchObject({
      state: 'running',
      nowLine: 'Approved. Waiting for the checks.'
    })
  })

  it('the eight states sort in board order, then by task number', async () => {
    const picture = emptyPicture()
    const streams: RecordEvent[] = []
    let position = 0
    const add = async (runId: string) => {
      for (const e of await recordsOf(runId, T0 + position * 1000)) streams.push({ ...e, position: ++position })
    }
    const ready = startRun(30)
    passed(ready.log)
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
    expect(seatStates(working.rounds[0]?.seats)).toEqual([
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
    expect(seatStates(task.rounds[0]?.seats)).toEqual([
      { seat: 'developer', state: 'done' },
      { seat: 'code-reviewer', state: 'changes_requested' },
      { seat: 'security', state: 'done' }
    ])
    expect(seatStates(task.rounds[1]?.seats)).toEqual([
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
      ['code-reviewer', 'changes_requested', false],
      ['security', 'approve', false]
    ])
    expect(task.rounds[0]).toMatchObject({ outcome: 'changes_requested', agents: { developer: 'done' } })
    expect(task.rounds[1]?.agents).toEqual({ developer: 'escalated', 'code-reviewer': 'failed' })
  })

  it('a seat keeps every turn it took in a round, and a turn with no recorded end keeps none', async () => {
    const { runId, log } = startRun(29)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    turn(log, 'code-reviewer', 1)
    log.review.verdicts({
      seats: [{ seat: 'code-reviewer', verdict: 'approve' }],
      blockingCount: 0,
      findings: []
    })
    turn(log, 'developer', 1, 'escalated')
    turn(log, 'developer', 1, 'open')
    const seats = only(await readRun(runId)).rounds[0]?.seats ?? []
    const developer = seats.find((seat) => seat.seat === 'developer')
    expect(developer?.turns?.map((each) => each.state)).toEqual(['done', 'needs_you', 'working'])
    expect(developer?.turns?.map((each) => each.endedAt !== null)).toEqual([true, true, false])
    expect(developer?.turns?.at(-1)).toEqual({
      state: 'working',
      startedAt: developer?.startedAt ?? null,
      endedAt: null
    })
    expect(seats.find((seat) => seat.seat === 'code-reviewer')?.turns?.map((each) => each.state)).toEqual(['done'])
    expect(seats.find((seat) => seat.seat === 'security')?.turns).toBeUndefined()
  })

  it('a reviewer turn that follows a verdict and ends with none of its own reads finished, not working', async () => {
    const { runId, log } = startRun(30)
    log.round.started({ number: 1 })
    turn(log, 'code-reviewer', 1)
    log.review.verdicts({ seats: [{ seat: 'code-reviewer', verdict: 'approve' }], blockingCount: 0, findings: [] })
    turn(log, 'code-reviewer', 1)
    const reviewer = only(await readRun(runId)).rounds[0]?.seats.find((seat) => seat.seat === 'code-reviewer')
    expect(reviewer?.turns?.map((each) => each.state)).toEqual(['done', 'no_verdict'])
    expect(reviewer?.state).toBe('no_verdict')
  })

  it('a seat the run did not list is shown by its recorded name, after the listed ones', async () => {
    const { runId, log } = startRun(22)
    log.round.started({ number: 1 })
    turn(log, 'accessibility', 1)
    expect(seatStates(only(await readRun(runId)).rounds[0]?.seats)).toEqual([
      { seat: 'developer', state: 'not_started' },
      { seat: 'code-reviewer', state: 'not_started' },
      { seat: 'security', state: 'not_started' },
      { seat: 'accessibility', state: 'no_verdict' }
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

  it('counts each finding for the round and only the seat it names', async () => {
    const { runId, log } = startRun(24)
    log.round.started({ number: 1 })
    log.review.verdicts({
      seats: [
        { seat: 'code-reviewer', verdict: 'changes_requested' },
        { seat: 'security', verdict: 'changes_requested' }
      ],
      blockingCount: 2,
      findings: [
        { id: 'a', severity: 'high', place: 'a.ts', blocking: true, seat: 'code-reviewer' },
        { id: 'b', severity: 'medium', place: 'b.ts', blocking: false, seat: 'security' },
        { id: 'c', severity: 'high', place: 'c.ts', blocking: true },
        { id: 'd', severity: 'low', place: 'd.ts', blocking: false, seat: 'code-reviewer' }
      ]
    })
    const events = await recordsOf(runId)
    const round = only(reduceAllRecords(emptyPicture(), events)).rounds[0]
    expect(round?.findings).toEqual({
      blocking: 2,
      nonBlocking: 2,
      unclassified: 0,
      severities: { high: 2, medium: 1, low: 1 }
    })
    expect(round?.reviewers).toMatchObject([
      {
        role: 'code-reviewer',
        blocking: 1,
        shared: false,
        findings: { blocking: 1, nonBlocking: 1, unclassified: 0, severities: { high: 1, low: 1 } }
      },
      {
        role: 'security',
        blocking: 0,
        shared: false,
        findings: { blocking: 0, nonBlocking: 1, unclassified: 0, severities: { medium: 1 } }
      }
    ])
    const legacy = events.map((event) => {
      const { [A.findingSeats]: _seats, ...attributes } = event.record.attributes
      return { ...event, record: { ...event.record, attributes } }
    })
    const legacyRound = only(reduceAllRecords(emptyPicture(), legacy)).rounds[0]
    expect(legacyRound?.findings).toEqual(round?.findings)
    expect(legacyRound?.reviewers).toMatchObject([
      { role: 'code-reviewer', blocking: null, shared: true, findings: null },
      { role: 'security', blocking: null, shared: true, findings: null }
    ])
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
    expect(only(await readRun(runId)).prUrl).toBeNull()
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

  it('a merged and a closed record set the time the pull request state began; a later record leaves it; none carries null', async () => {
    const merged = startRun(40)
    merged.log.change.opened({ change: '95' })
    expect(only(await readRun(merged.runId)).prStateSince).toBeNull()
    openLog(merged.runId, 40).change.merged({ when: T0 + MIN, by: 'someone' })
    const mergedTask = only(await readRun(merged.runId))
    expect(mergedTask.prStateSince).toBe(mergedTask.signals.change?.at ?? Number.NaN)
    expect(mergedTask.prStateSince).toBeGreaterThan(0)
    openLog(merged.runId, 40).run.exited({ kind: 'finished', code: 0 })
    const later = only(await readRun(merged.runId))
    expect(later.lastSign).toBeGreaterThanOrEqual(mergedTask.lastSign)
    expect(later.prStateSince).toBe(mergedTask.prStateSince)

    const closed = startRun(41)
    closed.log.change.opened({ change: '96' })
    openLog(closed.runId, 41).change.closed({ when: T0 + MIN })
    const closedTask = only(await readRun(closed.runId))
    expect(closedTask.prState).toBe('closed')
    expect(closedTask.prStateSince).toBe(closedTask.signals.change?.at ?? Number.NaN)
    expect(closedTask.prStateSince).toBeGreaterThan(0)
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

  it('a record recorded before the newest end signal never clears it, and a record recorded after it does', async () => {
    const { runId, log } = startRun(2703)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    const events = await recordsOf(runId, T0, 1000)
    const pausedAt = events.at(-1)?.receivedAt as number
    const paused = reduceAllRecords(emptyPicture(), events)
    expect(only(paused)).toMatchObject({ state: 'needs_you', lastSign: pausedAt })

    // The round start of an earlier moment, delivered late: the pause stands, the last sign does not move.
    const roundStart = events.find((e) => e.record.name === E.roundStarted)!
    const late = reduceRecord(paused, {
      position: events.length + 1,
      receivedAt: roundStart.receivedAt,
      record: roundStart.record
    })
    expect(only(late)).toMatchObject({ state: 'needs_you', lastSign: pausedAt })
    expect(only(late).signals.pause).not.toBeNull()

    // A new round recorded after the pause resumes the task, as before.
    log.round.started({ number: 2 })
    const next = (await recordsOf(runId)).at(-1)!
    const resumed = reduceRecord(late, {
      position: events.length + 2,
      receivedAt: pausedAt + 5000,
      record: next.record
    })
    expect(only(resumed)).toMatchObject({ state: 'running', lastSign: pausedAt + 5000 })
    expect(only(resumed).signals.pause).toBeNull()
  })

  it('late records of earlier rounds and steps never reopen a finished task or move its last sign later', async () => {
    const { runId, log } = startRun(2704)
    log.change.opened({ change: '9' })
    approvedRound(log, 1)
    log.run.ended({ outcome: 'ready', rounds: 1 })
    log.run.exited({ kind: 'finished', code: 0 })
    const events = await recordsOf(runId, T0, 1000)
    const last = events.at(-1)?.receivedAt as number
    const finished = reduceAllRecords(emptyPicture(), events)
    expect(only(finished)).toMatchObject({ state: 'ready_to_merge', lastSign: last })

    // Every earlier record is delivered again, late, each with its own earlier time.
    const replay = events.slice(0, -2).map((e, i) => ({ ...e, position: events.length + 1 + i }))
    const after = reduceAllRecords(finished, replay)
    expect(only(after)).toMatchObject({ state: 'ready_to_merge', lastSign: last })
    expect(only(after).signals.exit).not.toBeNull()
    expect(only(after).signals.endedReady).toBe(true)
    // A tick far later does not read it as presumed dead either.
    expect(only(tick(after, last + 20 * MIN).picture).state).toBe('ready_to_merge')
    // No feed line is timed after the newest record time.
    expect(only(after).feed.every((line) => line.at <= last)).toBe(true)
  })

  it('a late pause or question never makes a finished task wait, and a late pause after a resume is not set again', async () => {
    const { runId, log } = startRun(2706)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    log.person.asked({ kind: 'strategy', key: 'q', why: 'escalation', startTime: T0 })
    log.round.started({ number: 2 })
    passed(log)
    log.run.ended({ outcome: 'ready', rounds: 2 })
    log.run.exited({ kind: 'finished', code: 0 })
    const events = await recordsOf(runId, T0, 1000)
    const early = events.filter((e) => e.record.name === E.pauseStarted || e.record.name === E.personAsked)
    expect(early.length).toBe(2)
    const rest = events.filter((e) => !early.includes(e))
    // The pause and the question arrive after everything else, each with its own earlier time.
    const picture = reduceAllRecords(emptyPicture(), [...rest, ...early.map((e, i) => ({ ...e, position: 100 + i }))])
    expect(only(picture)).toMatchObject({ state: 'ready_to_merge' })
    expect(only(picture).signals.pause).toBeNull()
    expect(only(picture).signals.handoff).toBeNull()
  })

  it('a stop is cleared by a resumed round recorded after it, not by one recorded before', async () => {
    const { runId, log } = startRun(2705)
    log.round.started({ number: 1 })
    log.run.ended({ outcome: 'stopped' })
    const events = await recordsOf(runId, T0, 1000)
    const stoppedAt = events.at(-1)?.receivedAt as number
    const stopped = reduceAllRecords(emptyPicture(), events)
    expect(only(stopped).state).toBe('stopped_itself')

    log.round.started({ number: 2 })
    const round2 = (await recordsOf(runId)).at(-1)!
    const earlier = reduceRecord(stopped, { position: 100, receivedAt: stoppedAt - 1, record: round2.record })
    expect(only(earlier).state).toBe('stopped_itself')
    const later = reduceRecord(stopped, { position: 100, receivedAt: stoppedAt + 1, record: round2.record })
    expect(only(later).state).toBe('running')
  })

  it('a task that is waiting for a person is never silent', async () => {
    const { runId, log } = startRun(28)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    const waiting = tick(await readRun(runId), T0 + 3 * 60 * MIN).picture
    expect(only(waiting)).toMatchObject({ state: 'needs_you', amber: false })
  })

  it('adds one warning per silence threshold, with the same identity across replays and delayed ticks', async () => {
    const { runId, log } = startRun(2701)
    log.round.started({ number: 1 })
    const events = await recordsOf(runId, T0, 0)
    const replay = (delay: number) => {
      const initial = reduceAllRecords(emptyPicture(), events)
      const amber = tick(initial, T0 + 5 * MIN + delay, 'UTC')
      expect(amber.changed).toEqual([2701])
      const dead = tick(amber.picture, T0 + 10 * MIN + delay, 'UTC')
      expect(dead.changed).toEqual([2701])
      const unchanged = tick(dead.picture, T0 + 12 * MIN)
      expect(unchanged.changed).toEqual([])
      return only(unchanged.picture).feed.filter((line) => line.position === null)
    }
    const lines = replay(0)
    expect(lines).toEqual(replay(0))
    expect(lines).toEqual(replay(MIN))
    expect(lines.map(({ at, text }) => ({ at, text }))).toEqual([
      { at: T0 + 5 * MIN, text: 'Quiet for 5 min · last sign 10:00:00 UTC' },
      { at: T0 + 10 * MIN, text: 'No sign of life for 10 min · presumed dead' }
    ])
    expect(new Set(lines.map((line) => line.id)).size).toBe(2)
  })

  it("uses the picture's own limits for the states, the now line, the warnings and the start of the wait", async () => {
    const { runId, log } = startRun(2705)
    log.round.started({ number: 1 })
    const events = await recordsOf(runId, T0, 0)
    const silence = { quietMs: 8 * MIN, deadMs: 20 * MIN }
    const picture = reduceAllRecords({ ...emptyPicture(), silence }, events)
    expect(only(tick(picture, T0 + 8 * MIN - 1).picture)).toMatchObject({ state: 'running', amber: false })
    const amber = tick(picture, T0 + 8 * MIN, 'UTC').picture
    expect(only(amber)).toMatchObject({
      state: 'running',
      amber: true,
      nowLine: 'No sign of life for 8 minutes or more.'
    })
    expect(only(tick(amber, T0 + 20 * MIN - 1).picture).state).toBe('running')
    const dead = only(tick(amber, T0 + 20 * MIN, 'UTC').picture)
    expect(dead).toMatchObject({
      state: 'presumed_dead',
      nowLine: 'No sign of life for 20 minutes or more, and no exit recorded.',
      attentionSince: T0 + 20 * MIN
    })
    expect(dead.feed.filter((line) => line.position === null).map(({ at, text }) => ({ at, text }))).toEqual([
      { at: T0 + 8 * MIN, text: 'Quiet for 8 min · last sign 10:00:00 UTC' },
      { at: T0 + 20 * MIN, text: 'No sign of life for 20 min · presumed dead' }
    ])
  })

  it('writes the last sign in the zone it is given, named after the clock', async () => {
    const { runId, log } = startRun(2702)
    log.round.started({ number: 1 })
    const events = await recordsOf(runId, T0, 0)
    const amber = tick(reduceAllRecords(emptyPicture(), events), T0 + 5 * MIN, 'Asia/Bangkok').picture
    const warning = only(amber).feed.find((line) => line.position === null)
    expect(warning?.text).toBe('Quiet for 5 min · last sign 17:00:00 Asia/Bangkok')
  })

  it('does not emit an evicted silence warning again after replaying older records', async () => {
    const { runId, log } = startRun(2702)
    log.round.started({ number: 1 })
    const events = await recordsOf(runId, T0, 0)
    const initial = reduceAllRecords(emptyPicture(), events)
    const amber = tick(initial, T0 + 5 * MIN).picture
    const dead = tick(amber, T0 + 10 * MIN).picture
    const older = events.at(-1)!
    const recovered = reduceAllRecords(
      dead,
      Array.from({ length: FEED_CAP }, (_, i) => ({
        ...older,
        position: older.position + i + 1,
        receivedAt: T0 - MIN,
        record: { ...older.record, eventId: `recovered-${i}`, time: String(BigInt(T0 - MIN + i) * 1_000_000n) }
      }))
    )
    expect(only(recovered).lastSign).toBe(T0)
    expect(only(recovered).feed.every((line) => line.position !== null)).toBe(true)
    const next = tick(recovered, T0 + 11 * MIN)
    expect(next.changed).toEqual([])
    expect(only(next.picture).feed).toEqual(only(recovered).feed)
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

describe('the terminal lines — one translation with the shell follower', () => {
  const VIEW_MARKS: Record<TerminalLine['mark'], string> = {
    working: '▸',
    done: '✓',
    failed: '✕',
    waiting: '◌',
    round: '◆'
  }
  const clock = (at: number) => new Date(at).toISOString().slice(11, 19)

  /** A run with every kind of line: stages, a pause, steps that pass and fail, narration of the loop's own records. */
  function busyRun(task: number) {
    const { runId, log } = startRun(task, { governed: true })
    log.run.stageChanged({ to: 'develop', round: 1 })
    log.round.started({ number: 1 })
    log.agent.sent({ seat: 'developer', round: 1 })
    const read = log.agent.stepStarted({ tool: 'Read', callId: 'c1', kind: 'reading', target: 'src/a.ts' })
    log.agent.stepEnded(read)
    const test = log.agent.stepStarted({ tool: 'Bash', callId: 'c2', kind: 'running_tests', target: 'bun test a' })
    log.agent.stepEnded(test, { errorType: 'failed', errorLine: 'expected 1, got 2' })
    const odd = log.agent.stepStarted({ tool: 'Bash', callId: 'c3', kind: 'running', target: 'echo \u0007bell' })
    log.agent.stepEnded(odd)
    log.agent.confidenceStated({ confidence: 70 })
    log.agent.returned({ outcome: 'done' })
    log.checks.read({ round: 1, green: false })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    log.run.stageChanged({ from: 'develop', to: 'paused_principal', round: 1 })
    return runId
  }

  it("a replayed run's terminal lines are the follower's lines for the same records, steps included", async () => {
    const runId = busyRun(2501)
    const events = await recordsOf(runId)
    const task = only(reduceAllRecords(emptyPicture(), events))
    const follower = createRecordFollow({ colour: false, details: true, timeZone: 'UTC' })
    const printed = follower
      .render({ records: events.map((e) => e.record), gaps: [] }, [], new Date(T0), false)
      .map((text) => text.replace(/ \(started \d{2}:\d{2}:\d{2}\)$/, '').replace(/ · typical unavailable ━━$/, ' ━━'))
    const terminal = task.terminal.map((l) => `${clock(l.at)}  ${VIEW_MARKS[l.mark]} ${l.seat}   ${l.words}`)
    expect(terminal).toEqual(printed)
    // Every line is numbered in record order, and steps carry their seat, their file or command, and their round.
    expect(task.terminal.map((l) => l.n)).toEqual(task.terminal.map((_, i) => i + 1))
    for (const line of task.terminal) {
      expect(events.find((event) => event.position === line.position)?.record.name).toBe(line.recordName)
    }
    const steps = task.terminal.filter((l) => l.seat === 'Developer' && /src\/a\.ts|bun test a|bell/.test(l.words))
    expect(steps).toHaveLength(6)
    expect(steps.every((l) => l.round === 1)).toBe(true)
    expect(task.terminal.find((l) => l.words === 'Reading src/a.ts')?.mark).toBe('working')
    const failed = task.terminal.find((l) => l.mark === 'failed' && l.words.includes('bun test a'))
    expect(failed?.detail).toBe('expected 1, got 2')
    expect(task.terminal.filter((l) => l.detail !== null)).toHaveLength(1)
    // A stage change reads as the follower's banner words, a paused stage with its reason and who must act.
    expect(task.terminal.map((l) => l.words)).toContain('━━ Round 1 · develop ━━')
    expect(task.terminal.map((l) => l.words)).toContain(
      '━━ Round 1 · paused for the Principal · developer_turn_blocked · the Principal must act ━━'
    )
    // A control character in a command is escaped as the shell view escapes it.
    expect(task.terminal.map((l) => l.words)).toContain('Running echo \\u0007bell')
  })

  it('adds one still-in line at each five-minute step, using the opening stage record', async () => {
    const { runId, log } = startRun(2502, { governed: true })
    log.run.stageChanged({ to: 'local_checks', round: 2 })
    const events = await recordsOf(runId)
    const initial = reduceAllRecords(emptyPicture(), events)
    const banner = only(initial).terminal.find((line) => line.recordName === E.stageChanged)!
    const { at, position } = banner
    const late = tick(initial, at + 12 * MIN)
    const early = tick(initial, at + 5 * MIN)
    const regular = tick(early.picture, at + 10 * MIN)
    const lines = [...terminalEntriesAfter(only(late.picture), banner.n)]
    expect(lines).toEqual([...terminalEntriesAfter(only(regular.picture), banner.n)])
    expect(lines).toEqual([
      ...terminalEntriesAfter(only(tick(reduceAllRecords(emptyPicture(), events), at + 12 * MIN).picture), banner.n)
    ])
    expect(lines.map((line) => line.words)).toEqual([
      'Still in local checks (round 2) after 5m',
      'Still in local checks (round 2) after 10m'
    ])
    expect(lines.map((line) => [line.recordName, line.position])).toEqual([
      [E.stageChanged, position],
      [E.stageChanged, position]
    ])
    expect(new Set(lines.map((line) => line.id)).size).toBe(2)
    expect(tick(late.picture, at + 13 * MIN).changed).toEqual([])

    const overflow = only(tick(late.picture, at + (TERMINAL_CAP + 3) * 5 * MIN).picture)
    const kept = [...terminalEntriesAfter(overflow, 0)]
    expect(overflow.terminalStage?.reported).toBe(TERMINAL_CAP + 3)
    expect(kept).toHaveLength(TERMINAL_CAP)
    expect(terminalCutoff(overflow)).toBe(only(initial).terminal.length + 3)
    expect(kept[0]?.n).toBe(terminalCutoff(overflow) + 1)
  })

  it('preserves stage steps before a stage change and an exit, including across a delayed tick', async () => {
    const { runId, log } = startRun(2504, { governed: true })
    log.run.stageChanged({ to: 'develop', round: 1 })
    log.run.stageChanged({ to: 'review', round: 1 })
    log.run.exited({ kind: 'finished' })
    const events = (await recordsOf(runId)).map((event) => {
      const receivedAt = T0 + (event.position - 1) * 12 * MIN
      return { ...event, receivedAt, record: { ...event.record, time: String(BigInt(receivedAt) * 1_000_000n) } }
    })
    const initial = reduceAllRecords(emptyPicture(), events.slice(0, 2))
    const early = tick(tick(initial, T0 + 17 * MIN).picture, T0 + 22 * MIN)
    const replaced = reduceAllRecords(early.picture, events.slice(2, 3))
    const regular = reduceAllRecords(tick(replaced, T0 + 34 * MIN).picture, events.slice(3))
    const delayed = tick(reduceAllRecords(initial, events.slice(2)), T0 + 60 * MIN)
    const lines = [...terminalEntriesAfter(only(delayed.picture), 0)]
    expect(lines).toEqual([...terminalEntriesAfter(only(regular), 0)])
    expect(lines.filter((line) => line.id !== undefined).map((line) => line.words)).toEqual([
      'Still in develop (round 1) after 5m',
      'Still in develop (round 1) after 10m',
      'Still in review (round 1) after 5m',
      'Still in review (round 1) after 10m'
    ])
  })

  it('keeps the governed stage open after a reported exit', async () => {
    const { runId, log } = startRun(2505, { governed: true })
    log.run.stageChanged({ to: 'review', round: 1 })
    log.run.exited({ kind: 'error' })
    const events = await recordsOf(runId)
    const reported = events.map((event) =>
      event.record.name === E.exited
        ? {
            ...event,
            record: { ...event.record, attributes: { ...event.record.attributes, [A.provenance]: 'reported' } }
          }
        : event
    )
    const initial = reduceAllRecords(emptyPicture(), reported)
    const stage = only(initial).terminalStage!
    const next = tick(initial, stage.at + 5 * MIN)
    expect([...terminalEntriesAfter(only(next.picture), 0)].at(-1)?.words).toBe('Still in review (round 1) after 5m')
  })

  it('retracts provisional steps past a late recorded exit and keeps the elapsed steps', async () => {
    const { runId, log } = startRun(2507, { governed: true })
    log.run.stageChanged({ to: 'review', round: 1 })
    log.run.exited({ kind: 'finished' })
    const events = await recordsOf(runId)
    const initial = reduceAllRecords(emptyPicture(), events.slice(0, -1))
    const at = only(initial).terminalStage!.at
    const exit = events.at(-1)!
    const late = {
      ...exit,
      receivedAt: at + 10 * MIN,
      record: { ...exit.record, time: String(BigInt(at + 10 * MIN - 1) * 1_000_000n) }
    }
    const preview = tick(initial, late.receivedAt).picture
    expect([...terminalEntriesAfter(only(preview), 0)].filter((line) => line.id)).toHaveLength(2)
    const corrected = only(reduceRecord(preview, late))
    const early = only(tick(reduceRecord(initial, late), late.receivedAt).picture)
    expect(corrected.terminalRevision).toBe(1)
    const lines = [...terminalEntriesAfter(corrected, 0)]
    expect(lines).toEqual([...terminalEntriesAfter(early, 0)])
    expect(lines.filter((line) => line.id).map((line) => line.words)).toEqual(['Still in review (round 1) after 5m'])

    const invalid = { ...late, record: { ...late.record, time: '300000000000000000000000000000' } }
    expect([...terminalEntriesAfter(only(reduceRecord(initial, invalid)), 0)].filter((line) => line.id)).toHaveLength(0)
    const almostFull = { ...initial, tasks: [{ ...only(initial), terminalLeftOut: TERMINAL_CURSOR_MAX - 2 }] }
    const capped = only(reduceRecord(almostFull, late))
    expect(terminalEnd(capped)).toBe(TERMINAL_CURSOR_MAX)
    expect([...terminalEntriesAfter(capped, 0)].at(-1)?.recordName).toBe(E.exited)
  })

  it('appends an ordinary record after an already served still-in checkpoint', async () => {
    const { runId, log } = startRun(2508, { governed: true })
    log.run.stageChanged({ to: 'develop', round: 1 })
    log.agent.stepStarted({ tool: 'Read', callId: 'read', kind: 'reading', target: 'src/a.ts' })
    const events = await recordsOf(runId)
    const initial = reduceAllRecords(emptyPicture(), events.slice(0, -1))
    const at = only(initial).terminalStage!.at
    const checkpoint = tick(initial, at + 5 * MIN).picture
    const served = [...terminalEntriesAfter(only(checkpoint), 0)].at(-1)!
    expect(served.words).toBe('Still in develop (round 1) after 5m')
    const step = events.at(-1)!
    const receivedAt = at + 6 * MIN
    const updated = reduceRecord(checkpoint, {
      ...step,
      receivedAt,
      record: { ...step.record, time: String(BigInt(receivedAt) * 1_000_000n) }
    })
    expect([...terminalEntriesAfter(only(updated), served.n - 1)][0]).toEqual(served)
    expect([...terminalEntriesAfter(only(updated), served.n)]).toMatchObject([
      { n: served.n + 1, recordName: E.stepStarted, words: 'Reading src/a.ts' }
    ])
    const subsequent = only(tick(updated, at + 10 * MIN).picture)
    expect([...terminalEntriesAfter(subsequent, served.n + 1)]).toMatchObject([
      { n: served.n + 2, words: 'Still in develop (round 1) after 10m' }
    ])
  })

  it('reserves a long catch-up in one range per open task', async () => {
    const { runId, log } = startRun(2506, { governed: true })
    log.run.stageChanged({ to: 'review', round: 1 })
    const task = only(await readRun(runId))
    const tasks = Array.from({ length: 1_000 }, (_, index) => ({ ...task, task: index + 1 }))
    const next = tick({ ...emptyPicture(), tasks }, task.terminalStage!.at + TERMINAL_CAP * 10 * MIN)
    expect(next.changed).toHaveLength(tasks.length)
    for (const caughtUp of next.picture.tasks) {
      expect(caughtUp.terminal).toBe(task.terminal)
      expect(caughtUp.terminalStageRanges).toBe(task.terminalStageRanges)
      expect(caughtUp.terminalStage?.reported).toBe(TERMINAL_CAP * 2)
    }
  })

  it('the story carries no step target: a step reaches only the terminal lines', async () => {
    const runId = busyRun(2502)
    const task = only(await readRun(runId))
    const story = JSON.stringify(task.feed)
    for (const target of ['src/a.ts', 'bun test a', 'bell', 'expected 1, got 2']) {
      expect(story).not.toContain(target)
      expect(JSON.stringify(task.terminal)).toContain(target)
    }
  })

  it('a step under a seat with no recorded name reads as Agent, never a guessed seat', async () => {
    const { runId, log } = startRun(2503, { governed: true })
    log.round.started({ number: 1 })
    const step = log.agent.stepStarted({ tool: 'Read', callId: 'c9', kind: 'reading', target: 'src/b.ts' })
    log.agent.stepEnded(step)
    const task = only(await readRun(runId))
    expect(task.terminal.filter((l) => l.words.includes('src/b.ts')).map((l) => l.seat)).toEqual(['Agent', 'Agent'])
  })
})

describe('the reading is bundlable', () => {
  it('imports only the log SDK, the kernel narration, the shared record translation, the silence defaults and its own picture — no Node built-in, no I/O', () => {
    for (const file of ['reading.ts', 'picture.ts']) {
      const source = readFileSync(join(import.meta.dir, file), 'utf8')
      const specifiers = [...source.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
      for (const specifier of specifiers) {
        expect([
          '@attalabs/vinaya-log-sdk/catalogue',
          '@attalabs/vinaya-log-sdk/narration',
          '@attalabs/vinaya-log-sdk/reader',
          '@harness/kernel/log/client/narration',
          '@harness/kernel/config/schema/mission-control-defaults',
          '../record-lines',
          './picture'
        ]).toContain(specifier as string)
      }
    }
    // The silence defaults bring nothing with them into a bundle.
    const defaults = join(import.meta.dir, '../../../../kernel/config/schema/mission-control-defaults.ts')
    expect(readFileSync(defaults, 'utf8')).not.toMatch(/^(import|export .* from)\s/m)
    // The shared translation imports no Node built-in either, and nothing that reads a file or a clock.
    const shared = readFileSync(join(import.meta.dir, '..', 'record-lines.ts'), 'utf8')
    const specifiers = [...shared.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
    expect(specifiers.filter((s) => (s as string).startsWith('node:'))).toEqual([])
    expect(specifiers).not.toContain('./follow-view.js')
  })
})

describe('the records are the only reading', () => {
  it('the earlier event lines are not read: no line reading is exported and no stored-line type is imported', () => {
    expect(Object.keys(reading).sort()).toEqual([
      'HELD_LATE_TASKS_KEPT',
      'HELD_SESSION_TASKS_KEPT',
      'LEFT_RUNS_KEPT',
      'START_REFUSAL_WORDS',
      'permittedNarratable',
      'reasonSentence',
      'reduceAllRecords',
      'reduceRecord',
      'standingOf',
      'tick'
    ])
    const source = readFileSync(join(import.meta.dir, 'reading.ts'), 'utf8')
    expect(source).not.toContain('@harness/kernel/log/sync')
    expect(source).not.toContain('DatasetRow')
  })
})

describe('the record reading — the run, turn, token, story and wait times', () => {
  const msOf = (nanos: string | null): number => Number(BigInt(nanos as string) / 1_000_000n)
  const named = (events: RecordEvent[], name: string) => events.filter((e) => e.record.name === name)
  const shifted = (events: RecordEvent[], by: number) => events.map((e) => ({ ...e, position: e.position + by }))

  it('keeps what ran from the started record, and null for each part it leaves out', async () => {
    const { runId } = startRun(82)
    const events = await recordsOf(runId)
    expect(only(reduceAllRecords(emptyPicture(), events)).ran).toEqual({
      release: null,
      engine: null,
      loop: null,
      rules: null
    })
    const named = events.map((event) => ({
      ...event,
      record: {
        ...event.record,
        resource: {
          ...event.record.resource,
          [A.cliVersion]: '1.2.3',
          [A.runnerName]: 'an-engine',
          [A.runnerVersion]: '4.5',
          [A.flowId]: 'a-loop-v2',
          [A.processVersion]: '6.7'
        }
      }
    }))
    expect(only(reduceAllRecords(emptyPicture(), named)).ran).toEqual({
      release: '1.2.3',
      engine: 'an-engine 4.5',
      loop: 'a-loop-v2',
      rules: '6.7'
    })
  })

  it('keeps the run start and round limit from the started record; a second run replaces both, a bare one clears them', async () => {
    const first = startRun(80)
    first.log.run.ended({ outcome: 'ready' })
    const firstEvents = await recordsOf(first.runId, T0 + 5 * MIN)
    const startRecord = named(firstEvents, E.runStarted)[0] as RecordEvent
    const one = only(reduceAllRecords(emptyPicture(), firstEvents))
    // The started record's own time, not when the reading first saw the task.
    expect(one.startedAt).toBe(msOf(startRecord.record.time))
    expect(one.startedAt).not.toBe(startRecord.receivedAt)
    expect(one.roundLimit).toBe(5)

    const second = openLog('second-run-80', 80)
    second.run.started({ process: 'vinaya-strict', roundLimit: 7 })
    const secondEvents = shifted(await recordsOf('second-run-80'), firstEvents.length)
    const afterFirst = reduceAllRecords(emptyPicture(), firstEvents)
    const two = only(reduceAllRecords(afterFirst, secondEvents))
    expect(two.roundLimit).toBe(7)
    expect(two.startedAt).toBe(msOf((named(secondEvents, E.runStarted)[0] as RecordEvent).record.time))

    const bare = openLog('bare-run-80', 80)
    bare.run.started({})
    const bareEvents = shifted(await recordsOf('bare-run-80'), firstEvents.length + secondEvents.length)
    const three = only(reduceAllRecords(reduceAllRecords(afterFirst, secondEvents), bareEvents))
    expect(three.roundLimit).toBeNull()
    expect(three.startedAt).not.toBeNull()
  })

  it('the ready time is the first ended-ready record, does not move on a repeat and clears for a new run', async () => {
    const { runId, log } = startRun(81)
    log.round.started({ number: 1 })
    expect(only(await readRun(runId)).readyAt).toBeNull()
    passed(log)
    log.run.stopRuleMet({ rule: 'approved' })
    log.run.ended({ outcome: 'ready', rounds: 1 })
    const events = await recordsOf(runId)
    const task = only(reduceAllRecords(emptyPicture(), events))
    const rule = named(events, E.stopRuleMet)[0] as RecordEvent
    expect(task.signals.endedReady).toBe(true)
    expect(task.readyAt).toBe(msOf(rule.record.time))

    const next = openLog('next-run-81', 81)
    next.run.started({ process: 'vinaya-strict', roundLimit: 3 })
    const nextEvents = shifted(await recordsOf('next-run-81'), events.length)
    expect(only(reduceAllRecords(reduceAllRecords(emptyPicture(), events), nextEvents)).readyAt).toBeNull()
  })

  it("each seat keeps its turn's start and end; a running turn has no end and an unseen seat neither", async () => {
    const { runId, log } = startRun(82)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    turn(log, 'code-reviewer', 1, 'open')
    const events = await recordsOf(runId)
    const seats = only(reduceAllRecords(emptyPicture(), events)).rounds[0]?.seats ?? []
    const bySeat = (name: string) => seats.find((s) => s.seat === name)
    const sent = named(events, E.agentStarted)
    const developerSpan = events.find((e) => e.record.kind === 'span' && e.record.name.startsWith(S.agent))
    expect(sent).toHaveLength(2)
    expect(bySeat('developer')?.startedAt).toBe(msOf((sent[0] as RecordEvent).record.time))
    expect(bySeat('developer')?.endedAt).toBe(msOf(developerSpan?.record.time as string))
    expect(bySeat('code-reviewer')?.startedAt).toBe(msOf((sent[1] as RecordEvent).record.time))
    expect(bySeat('code-reviewer')?.endedAt).toBeNull()
    expect(bySeat('security')).toMatchObject({ state: 'not_started', startedAt: null, endedAt: null })
  })

  it('tokens split by round and sum to the task totals, and a record read twice adds nothing', async () => {
    const { runId, log } = startRun(83)
    log.round.started({ number: 1 })
    log.agent.sent({ seat: 'developer', round: 1 })
    log.usage.recorded({ inputTokens: 100, outputTokens: 20 })
    log.agent.returned({ outcome: 'done' })
    log.round.ended({ outcome: 'changes_requested' })
    log.round.started({ number: 2 })
    log.agent.sent({ seat: 'developer', round: 2 })
    log.usage.recorded({ inputTokens: 7, outputTokens: 3 })
    log.agent.returned({ outcome: 'done' })
    log.agent.sent({ seat: 'developer', round: 2 })
    log.usage.recorded({ unknownReason: 'not_reported' })
    log.agent.returned({ outcome: 'done' })
    const events = await recordsOf(runId)
    const task = only(reduceAllRecords(emptyPicture(), events))
    expect(task.rounds[0]?.tokens).toEqual({ developer: { input: 100, output: 20, unknownTurns: 0 } })
    expect(task.rounds[1]?.tokens).toEqual({ developer: { input: 7, output: 3, unknownTurns: 1 } })
    expect(task.tokens).toEqual({ developer: { input: 107, output: 23, unknownTurns: 1 } })
    const again = only(reduceAllRecords(reduceAllRecords(emptyPicture(), events), events))
    expect(again.rounds.map((r) => r.tokens)).toEqual(task.rounds.map((r) => r.tokens))
    expect(again.tokens).toEqual(task.tokens)
  })

  it('a turn that names no round adds to the task totals only', async () => {
    const { runId, log } = startRun(84)
    log.round.started({ number: 1 })
    log.agent.sent({ seat: 'developer', round: 1 })
    log.usage.recorded({ inputTokens: 9, outputTokens: 4 })
    log.agent.returned({ outcome: 'done' })
    const events = (await recordsOf(runId)).map((e) => {
      if (e.record.kind !== 'span' || !e.record.name.startsWith(S.agent)) return e
      const { [A.round]: _round, [A.roundNumber]: _number, ...attributes } = e.record.attributes
      return { ...e, record: { ...e.record, attributes } }
    })
    const task = only(reduceAllRecords(emptyPicture(), events))
    expect(task.tokens).toEqual({ developer: { input: 9, output: 4, unknownTurns: 0 } })
    expect(task.rounds[0]?.tokens).toEqual({})
  })

  it('a story entry from an ended span carries its length and one from a point event carries none', async () => {
    const { runId, log } = startRun(85)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    log.round.ended({ outcome: 'green' })
    const events = await recordsOf(runId)
    const task = only(reduceAllRecords(emptyPicture(), events))
    const span = events.find((e) => e.record.kind === 'span' && e.record.name.startsWith(S.round)) as RecordEvent
    const entry = task.feed.find((f) => f.id === identityOf(span.record))
    expect(entry?.lengthMs).toBe(msOf(span.record.time) - msOf(span.record.startTime))
    const started = named(events, E.roundStarted)[0] as RecordEvent
    expect(task.feed.find((f) => f.id === identityOf(started.record))?.lengthMs).toBeNull()
  })

  it('two ended waits sum into the total, the open wait is left out and a new run starts it at zero', async () => {
    const { runId, log } = startRun(86)
    // A pause is keyed by its round, so each wait sits in a round of its own.
    for (const round of [1, 2]) {
      log.round.started({ number: round })
      log.run.paused({ round, why: 'developer_turn_blocked' })
      log.run.resumed({ by: 'person' })
    }
    log.round.started({ number: 3 })
    log.run.paused({ round: 3, why: 'developer_turn_blocked' })
    const events = await recordsOf(runId, T0, 1000)
    const [p1, p2, p3] = named(events, E.pauseStarted).map((e) => e.receivedAt) as [number, number, number]
    const ended = events.filter((e) => e.record.kind === 'span' && e.record.name.startsWith(S.pause))
    const [r1, r2] = ended.map((e) => e.receivedAt) as [number, number]
    const task = only(reduceAllRecords(emptyPicture(), events))
    expect(task.waitedMs).toBe(r1 - p1 + (r2 - p2))
    expect(task.waitedMs).toBeGreaterThan(0)
    expect(task.attentionSince).toBe(p3)

    const next = openLog('next-run-86', 86)
    next.run.started({ process: 'vinaya-strict', roundLimit: 3 })
    const nextEvents = shifted(await recordsOf('next-run-86'), events.length)
    expect(only(reduceAllRecords(reduceAllRecords(emptyPicture(), events), nextEvents)).waitedMs).toBe(0)
  })
})

describe('the record reading — one Issue across separate vibe review and session traces', () => {
  const ISSUE_REF = 'acme/widgets#40'

  /** A handle on the SDK's own writer, as the vibe review or a marked session writes: one trace per run id. */
  function vibeHandle(runId: string, workRef: string, repository = 'acme/widgets'): LogHandle {
    return connect({
      runId,
      repository,
      repoRoot,
      runtimeDir: join(logRoot, 'runtime'),
      destination: { folder: join(logRoot, 'logs') },
      workRef,
      workflow: 'vibe',
      identity: { flowId: 'vibe' },
      onError: (error) => writeErrors.push(error)
    })
  }

  const tagged = (events: RecordEvent[], from: number) => events.map((e, i) => ({ ...e, position: from + i }))

  async function vibeTask(ref = ISSUE_REF) {
    runCounter += 1
    const session = vibeHandle(`session-${runCounter}`, ref)
    session.run.started({ process: 'claude-code' })
    session.change.opened({ change: '9', link: 'https://github.com/acme/widgets/pull/9' })
    const review = vibeHandle(`review-${runCounter}`, ref)
    review.run.started({
      process: 'vibe',
      work: { title: 'Keep review records on one Issue' },
      seats: [
        { seat: 'code-reviewer', model: 'opus' },
        { seat: 'security', model: 'opus' }
      ]
    })
    review.run.ended({ outcome: 'ready' })
    review.run.exited({ kind: 'finished', code: 0 })
    return { session, review, sessionId: `session-${runCounter}`, reviewId: `review-${runCounter}` }
  }

  it("closes the round with a vibe review's verdicts, which name no round", async () => {
    runCounter += 1
    const run = `review-only-${runCounter}`
    const review = vibeHandle(run, ISSUE_REF)
    review.run.started({ process: 'vibe', seats: [{ seat: 'code-reviewer' }, { seat: 'security' }] })
    turn(review, 'code-reviewer', 1)
    turn(review, 'security', 1)
    review.review.verdicts({
      seats: [
        { seat: 'code-reviewer', verdict: 'approve' },
        { seat: 'security', verdict: 'approve' }
      ],
      blockingCount: 0,
      findings: []
    })
    await review.shutdown()
    const round = only(await readRun(run)).rounds.at(-1)
    expect(round?.outcome).toBe('green')
    expect(round?.reviewers.map((v) => v.outcome)).toEqual(['approve', 'approve'])
  })

  it('joins the review trace and the session trace into one task with the recorded title, model and exit', async () => {
    const t = await vibeTask()
    await t.session.shutdown()
    await t.review.shutdown()
    let picture = reduceAllRecords(emptyPicture(), await recordsOf(t.sessionId))
    picture = reduceAllRecords(picture, tagged(await recordsOf(t.reviewId, T0 + 60_000), 10_000))
    const task = only(picture)
    expect(task.task).toBe(40)
    expect(task.title).toBe('Keep review records on one Issue')
    expect(task.models['code-reviewer']).toBe('opus')
    expect(task.pr).toBe(9)
    expect(task.signals.exit?.reason).toBe('finished')
    expect(task.loopIds).toHaveLength(2)
  })

  it('keeps what ran a loop task and its round limit when a vibe review of it starts later', async () => {
    runCounter += 1
    const loopId = `loop-then-review-${runCounter}`
    const loop = openLog(loopId, 40)
    loop.run.started({ process: 'vinaya-strict', roundLimit: 3 })
    await loop.shutdown()
    const t = await vibeTask()
    await t.session.shutdown()
    await t.review.shutdown()
    const built = reduceAllRecords(emptyPicture(), await recordsOf(loopId))
    const ran = only(built).ran
    const reviewed = only(reduceAllRecords(built, tagged(await recordsOf(t.reviewId, T0 + 60_000), 10_000)))
    expect(reviewed.loopIds).toHaveLength(2)
    expect(reviewed.ran).toEqual(ran)
    expect(reviewed.ran?.loop).not.toBe('vibe')
    expect(reviewed.roundLimit).toBe(3)
  })

  it('keeps one merged row for an hour whatever arrives after the merge, then none', async () => {
    const t = await vibeTask()
    const mergedAt = T0 + 5 * MIN
    t.session.change.merged({ when: mergedAt })
    await t.session.shutdown()
    await t.review.shutdown()
    const session = await recordsOf(t.sessionId, T0)
    const review = await recordsOf(t.reviewId, T0 + 10 * MIN)
    const merge = session.find((e) => e.record.name === E.changeMerged)
    if (!merge) throw new Error('the merge was not recorded')
    // The merge is read first on its trace; the review of the same Issue starts and ends after it, then every
    // record is delivered a second time at new positions.
    let picture = tick(emptyPicture(), mergedAt).picture
    picture = reduceAllRecords(picture, session)
    picture = reduceAllRecords(picture, tagged(review, 10_000))
    picture = reduceAllRecords(picture, tagged(review, 20_000))
    picture = reduceAllRecords(picture, tagged(session, 30_000))
    expect(picture.tasks.filter((x) => x.task === 40)).toHaveLength(1)
    expect(only(picture)).toMatchObject({ state: 'merged', pr: 9 })
    const before = tick(picture, mergedAt + CHANGE_LEAVES_AFTER_MS - 1)
    expect(only(before.picture).state).toBe('merged')
    const left = tick(picture, mergedAt + CHANGE_LEAVES_AFTER_MS)
    expect(left.picture.tasks).toEqual([])
    // A late record of a run already read never brings the task back.
    const late = reduceAllRecords(left.picture, tagged(review, 40_000))
    expect(late.tasks).toEqual([])
  })

  it('reads the legacy number, rejects another repository’s Issue and a malformed reference', async () => {
    const numeric = vibeHandle('legacy-run-1', '41')
    numeric.run.started({ process: 'vibe' })
    const foreign = vibeHandle('foreign-run-1', 'mallory/widgets#42')
    foreign.run.started({ process: 'vibe' })
    const malformed = vibeHandle('malformed-run-1', 'acme/widgets#4x2')
    malformed.run.started({ process: 'vibe' })
    await Promise.all([numeric.shutdown(), foreign.shutdown(), malformed.shutdown()])
    let picture = emptyPicture()
    for (const [i, id] of ['legacy-run-1', 'foreign-run-1', 'malformed-run-1'].entries()) {
      picture = reduceAllRecords(picture, tagged(await recordsOf(id), i * 1000 + 1))
    }
    expect(picture.tasks.map((x) => x.task)).toEqual([41])
  })

  /** One vibe review run of the Issue, written as the vibe review writes its end: ready and finished, or stopped and an error. */
  async function reviewRun(outcome: 'ready' | 'stopped', ref = ISSUE_REF): Promise<string> {
    runCounter += 1
    const runId = `review-${outcome}-${runCounter}`
    const review = vibeHandle(runId, ref)
    review.run.started({ process: 'vibe', seats: [{ seat: 'code-reviewer', model: 'opus' }] })
    if (outcome === 'ready') {
      passed(review)
      review.run.ended({ outcome: 'ready' })
      review.run.exited({ kind: 'finished', code: 0 })
    } else {
      review.run.ended({ outcome: 'stopped', errorType: 'review_failed' })
      review.run.exited({ kind: 'error', code: 1, errorType: 'review_failed' })
    }
    await review.shutdown()
    return runId
  }

  it('calls a reviewer done only when its review ended ready: a finished turn is no approval', async () => {
    const seatAfter = async (outcome: 'ready' | 'stopped') => {
      runCounter += 1
      const runId = `review-turn-${outcome}-${runCounter}`
      const review = vibeHandle(runId, `acme/widgets#${50 + runCounter}`)
      review.run.started({ process: 'vibe', seats: [{ seat: 'code-reviewer', model: 'opus' }] })
      turn(review, 'code-reviewer', 1)
      review.run.ended(outcome === 'ready' ? { outcome } : { outcome, errorType: 'review_refused' })
      if (outcome === 'stopped') review.run.exited({ kind: 'error', code: 1, errorType: 'review_refused' })
      await review.shutdown()
      return only(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)))
    }
    const refused = await seatAfter('stopped')
    expect(refused.rounds[0]?.seats.find((s) => s.seat === 'code-reviewer')?.state).toBe('no_verdict')
    expect(refused.nowLine).toBe('The review ended without both approvals.')
    const ready = await seatAfter('ready')
    expect(ready.rounds[0]?.seats.find((s) => s.seat === 'code-reviewer')?.state).toBe('done')
  })

  it('shows a task ready to merge when a review ends ready after one that ended stopped', async () => {
    const stopped = await reviewRun('stopped')
    const ready = await reviewRun('ready')
    let picture = reduceAllRecords(emptyPicture(), await recordsOf(stopped, T0))
    expect(only(picture).state).toBe('stopped_itself')
    picture = reduceAllRecords(picture, tagged(await recordsOf(ready, T0 + 10 * MIN), 10_000))
    expect(only(picture).state).toBe('ready_to_merge')
  })

  it('shows a task stopped itself when a review ends stopped after one that ended ready', async () => {
    const ready = await reviewRun('ready')
    const stopped = await reviewRun('stopped')
    let picture = reduceAllRecords(emptyPicture(), await recordsOf(ready, T0))
    expect(only(picture).state).toBe('ready_to_merge')
    picture = reduceAllRecords(picture, tagged(await recordsOf(stopped, T0 + 10 * MIN), 10_000))
    expect(only(picture).state).toBe('stopped_itself')
  })

  it('changes neither state for a review end delivered behind a newer end of the task', async () => {
    const stoppedFirst = await reviewRun('stopped')
    const readyNext = await reviewRun('ready')
    let picture = reduceAllRecords(emptyPicture(), await recordsOf(stoppedFirst, T0))
    picture = reduceAllRecords(picture, tagged(await recordsOf(readyNext, T0 + 10 * MIN), 10_000))
    picture = reduceAllRecords(picture, tagged(await recordsOf(stoppedFirst, T0), 20_000))
    expect(only(picture).state).toBe('ready_to_merge')

    const readyFirst = await reviewRun('ready', 'acme/widgets#44')
    const stoppedNext = await reviewRun('stopped', 'acme/widgets#44')
    let other = reduceAllRecords(emptyPicture(), await recordsOf(readyFirst, T0))
    other = reduceAllRecords(other, tagged(await recordsOf(stoppedNext, T0 + 10 * MIN), 10_000))
    other = reduceAllRecords(other, tagged(await recordsOf(readyFirst, T0), 20_000))
    expect(only(other).state).toBe('stopped_itself')
  })

  it('adds no row for a merged or a closed record of a task the picture has not seen', async () => {
    runCounter += 1
    const mergedId = `merged-only-${runCounter}`
    const merged = vibeHandle(mergedId, 'acme/widgets#45')
    merged.change.merged({ when: T0 })
    const closedId = `closed-only-${runCounter}`
    const closed = vibeHandle(closedId, 'acme/widgets#46')
    closed.change.closed({ when: T0 })
    await Promise.all([merged.shutdown(), closed.shutdown()])
    const mergedRecords = await recordsOf(mergedId, T0)
    const closedRecords = await recordsOf(closedId, T0)
    expect(mergedRecords.some((e) => e.record.name === E.changeMerged)).toBe(true)
    expect(closedRecords.some((e) => e.record.name === E.changeClosed)).toBe(true)
    let picture = tick(emptyPicture(), T0).picture
    picture = reduceAllRecords(picture, mergedRecords)
    picture = reduceAllRecords(picture, tagged(closedRecords, 10_000))
    expect(picture.tasks).toEqual([])
  })

  /**
   * The records a marked session's hooks write: an agent's turn with one step in it, under the host's own name. `more`
   * writes on the same trace, still under that name.
   */
  async function sessionRecords(ref: string, host = 'claude-code', startAt = T0, more?: (log: LogHandle) => void) {
    runCounter += 1
    const runId = `chat-${runCounter}`
    const log = connect({
      runId,
      repository: 'acme/widgets',
      repoRoot,
      runtimeDir: join(logRoot, 'runtime'),
      destination: { folder: join(logRoot, 'logs') },
      workRef: ref,
      workflow: 'vibe',
      processName: host,
      onError: (error) => writeErrors.push(error)
    })
    log.run.started({ process: host })
    log.agent.sent({ seat: 'main', model: 'opus' })
    const step = log.agent.stepStarted({ tool: 'Read', callId: `c-${runCounter}`, kind: 'reading', target: 'src/a.ts' })
    log.agent.stepEnded(step)
    log.agent.returned({ outcome: 'done' })
    more?.(log)
    await log.shutdown()
    return await recordsOf(runId, startAt)
  }

  /** Writes a run's start and lets the same SDK operation the Log clean-up uses close it. */
  async function sweptRun(process: string, outcome: 'ready' | 'stopped', endAt: number) {
    const runId = `swept-${++runCounter}`
    const options = {
      runId,
      repository: 'acme/widgets',
      repoRoot,
      runtimeDir: join(logRoot, 'runtime'),
      destination: { folder: join(logRoot, 'logs') },
      workRef: ISSUE_REF,
      onError: (error: unknown) => writeErrors.push(error)
    }
    const original = connect({
      ...options,
      processName: process,
      ...(process === 'vinaya-strict' ? {} : { workflow: 'vibe' })
    })
    original.run.started({ process, startTime: T0 })
    await original.shutdown()
    const start = await recordsOf(runId)
    const sweep = connect({ ...options, processName: 'vinaya-sweep' })
    const swept = sweep.swept({ records: start.map(({ record }) => record), outcome, rule: 'test', endTime: endAt })
    await sweep.shutdown()
    expect(swept).toBe(true)
    const end = (await recordsOf(runId)).find(({ record }) => record.resource[A.serviceName] === 'vinaya-sweep')
    if (end === undefined) throw new Error('the clean-up wrote no end')
    return { start, end: { ...end, receivedAt: endAt } }
  }

  const sessionHosts = ['claude-code', 'codex'] as const

  it.each(
    sessionHosts.flatMap((host) =>
      (['known', 'new'] as const).flatMap(
        (trace) =>
          [
            [host, trace, 'merged', 'ready'],
            [host, trace, 'closed', 'stopped']
          ] as const
      )
    )
  )(
    'an end the clean-up writes for %s on a %s trace leaves a %s task off the board (%s)',
    async (host, trace, state, outcome) => {
      const changeAt = T0 + MIN
      const leavesAt = changeAt + CHANGE_LEAVES_AFTER_MS
      const { start, end } = await sweptRun(host, outcome, leavesAt + MIN)
      const changeId = `finished-${++runCounter}`
      const change = vibeHandle(changeId, ISSUE_REF)
      change.change.opened({ change: '9' })
      if (state === 'merged') change.change.merged({ when: changeAt })
      else change.change.closed({ when: changeAt })
      await change.shutdown()

      let picture = tick(emptyPicture(), T0).picture
      if (trace === 'known') picture = reduceAllRecords(picture, start)
      picture = reduceAllRecords(picture, tagged(await recordsOf(changeId, changeAt - 1000), 10_000))
      expect(only(picture).state).toBe(state)
      const left = tick(picture, leavesAt)
      expect(left.removed).toEqual([40])
      expect(left.picture.loops[end.record.traceId]).toBe(trace === 'known' ? 40 : undefined)

      const after = reduceRecord(left.picture, { ...end, position: 20_000 })
      expect(after.tasks).toEqual([])
      expect(after.held?.['40']?.signals.endedReady).toBe(trace === 'new' ? false : undefined)
      expect(tick(after, end.receivedAt + MIN).changed).toEqual([])
    }
  )

  it.each(
    sessionHosts.flatMap(
      (host) =>
        [
          [host, 'ready'],
          [host, 'stopped']
        ] as const
    )
  )('an end the clean-up writes for %s leaves a running task as it was (%s)', async (host, outcome) => {
    const { end } = await sweptRun(host, outcome, T0 + 2 * MIN)
    const reviewId = `running-review-${++runCounter}`
    const review = vibeHandle(reviewId, ISSUE_REF)
    review.run.started({ process: 'vibe', seats: [{ seat: 'code-reviewer' }] })
    turn(review, 'code-reviewer', 1)
    review.change.opened({ change: '9' })
    await review.shutdown()
    const picture = reduceAllRecords(tick(emptyPicture(), T0).picture, await recordsOf(reviewId))
    const before = only(picture)
    expect(before).toMatchObject({ state: 'running', prState: 'in_review' })

    const after = only(reduceRecord(picture, { ...end, position: 10_000 }))
    expect(after).toMatchObject({
      state: before.state,
      reason: before.reason,
      prState: before.prState,
      nowLine: before.nowLine
    })
    expect(after.signals).toEqual(before.signals)
    expect(after.rounds).toEqual(before.rounds)
    expect(after.feed).toEqual(before.feed)
    expect(after.terminal).toEqual(before.terminal)
  })

  it.each([
    ['vibe', 'ready', 'needs_a_look'],
    ['vibe', 'stopped', 'stopped_itself'],
    ['vinaya-strict', 'ready', 'needs_a_look'],
    ['vinaya-strict', 'stopped', 'stopped_itself']
  ] as const)(
    'an end the clean-up writes for a %s run still sets its outcome (%s)',
    async (process, outcome, state) => {
      const { end } = await sweptRun(process, outcome, T0 + MIN)
      const task = only(reduceRecord(emptyPicture(), end))
      expect(task.state).toBe(state)
      expect(task.signals.endedReady).toBe(outcome === 'ready')
      expect(task.signals.over ?? false).toBe(outcome === 'ready')
      if (process === 'vibe') expect(task.signals.reviewEnd?.run).toBe(end.record.traceId)
    }
  )

  it('adds no row for a task known only from a session’s own records, however long it goes on or falls silent', async () => {
    for (const host of ['claude-code', 'codex']) {
      const events = await sessionRecords('acme/widgets#47', host, T0, (log) => {
        log.change.saved({ branch: 'other-work', commit: 'a'.repeat(40) })
        log.run.ended({})
      })
      const names = events.map((e) => e.record.name.split(' ')[0])
      expect(names).toContain(E.runStarted)
      expect(names).toContain(E.stepStarted)
      expect(names).toContain(E.changeSaved)
      expect(names).toContain(S.agent)
      expect(names).toContain(S.run)
      let picture = tick(emptyPicture(), T0).picture
      for (const event of events) {
        picture = reduceRecord(picture, event)
        expect(picture.tasks).toEqual([])
      }
      expect(picture.loops).toEqual({})
      const silent = tick(picture, T0 + PRESUMED_DEAD_AFTER_MS + MIN)
      expect(silent.picture.tasks).toEqual([])
      expect(silent.changed).toEqual([])
      expect(silent.removed).toEqual([])
      expect(Object.keys(silent.picture.held ?? {})).toEqual(['47'])
    }
  })

  it('brings a held session’s task onto the board, its story and last sign with it, once its work is recorded', async () => {
    const chat = await sessionRecords('acme/widgets#48')
    const later = T0 + 5 * MIN
    runCounter += 1
    const opened = vibeHandle(`opened-${runCounter}`, 'acme/widgets#48')
    opened.change.opened({ change: '12', link: 'https://github.com/acme/widgets/pull/12' })
    await opened.shutdown()
    const pull = await recordsOf(`opened-${runCounter}`, later)
    const review = await recordsOf(await reviewRun('ready', 'acme/widgets#48'), later)
    runCounter += 1
    const merge = vibeHandle(`merge-${runCounter}`, 'acme/widgets#48')
    merge.change.merged({ when: later })
    await merge.shutdown()
    const merged = await recordsOf(`merge-${runCounter}`, later)

    const held = reduceAllRecords(tick(emptyPicture(), T0).picture, chat)
    expect(held.tasks).toEqual([])
    for (const [work, state] of [
      [pull, 'running'],
      [review, 'ready_to_merge'],
      [merged, 'merged']
    ] as const) {
      const picture = reduceAllRecords(held, tagged(work, 10_000))
      const task = only(picture)
      expect(task.state).toBe(state)
      expect(picture.held).toBeUndefined()
      expect(task.lastSign).toBe(later + (work.length - 1) * 1000)
      // What the session recorded before is there: its story, its model and its run.
      expect(task.feed.filter((line) => (line.position ?? 0) < 10_000).map((line) => line.text)).toEqual(
        held.held?.['48']?.feed.map((line) => line.text) as string[]
      )
      expect(task.feed.some((line) => (line.position ?? 0) < 10_000)).toBe(true)
      expect(task.models.main).toBe('opus')
      expect(picture.loops[chat[0]?.record.traceId as string]).toBe(48)
      // The session goes on: its records are read into the row it is now part of.
      const on = await sessionRecords('acme/widgets#48', 'claude-code', later + MIN)
      expect(only(reduceAllRecords(picture, tagged(on, 20_000))).lastSign).toBeGreaterThan(later + MIN)
    }
  })

  it('shows a merged task when a session’s records follow a lone merge, and never a second time', async () => {
    runCounter += 1
    const merge = vibeHandle(`merge-first-${runCounter}`, 'acme/widgets#49')
    merge.change.merged({ when: T0 })
    await merge.shutdown()
    const merged = await recordsOf(`merge-first-${runCounter}`)
    const chat = await sessionRecords('acme/widgets#49', 'claude-code', T0 + MIN)
    let picture = tick(emptyPicture(), T0).picture
    picture = reduceAllRecords(picture, merged)
    expect(picture.tasks).toEqual([])
    picture = reduceAllRecords(picture, tagged(chat, 10_000))
    expect(only(picture).state).toBe('merged')
    picture = tick(picture, T0 + CHANGE_LEAVES_AFTER_MS).picture
    picture = reduceAllRecords(picture, tagged(chat, 20_000))
    expect(picture.tasks).toEqual([])
    expect(picture.held).toBeUndefined()
  })

  it('holds a bounded number of tasks known only from sessions, the longest silent dropped first', async () => {
    const [event] = await sessionRecords('acme/widgets#1')
    if (!event) throw new Error('the session recorded nothing')
    const over = reading.HELD_SESSION_TASKS_KEPT + 2
    let picture = emptyPicture()
    for (let i = 1; i <= over; i++) {
      const record = {
        ...event.record,
        traceId: `chat-trace-${i}`,
        attributes: { ...event.record.attributes, [A.workRef]: `acme/widgets#${i}` }
      }
      picture = reduceRecord(picture, { position: i, receivedAt: T0 + i, record })
    }
    expect(picture.tasks).toEqual([])
    expect(Object.keys(picture.held ?? {})).toHaveLength(reading.HELD_SESSION_TASKS_KEPT)
    expect(picture.held?.['2']).toBeUndefined()
    expect(picture.held?.['3']?.lastSign).toBe(T0 + 3)
  })

  it('still marks a silent open vibe task presumed dead', async () => {
    const t = await vibeTask()
    await t.session.shutdown()
    const open = vibeHandle(`open-${runCounter}`, 'acme/widgets#43')
    open.run.started({ process: 'vibe' })
    await open.shutdown()
    const picture = reduceAllRecords(emptyPicture(), await recordsOf(`open-${runCounter}`))
    expect(tick(picture, T0 + PRESUMED_DEAD_AFTER_MS + 10 * MIN).picture.tasks[0]?.state).toBe('presumed_dead')
  })
})

describe('the record reading — runs of tasks that left the board', () => {
  it('keeps only the latest runs of tasks that left it, the oldest dropped first', () => {
    const left = reading.LEFT_RUNS_KEPT + 3
    const loops: Record<string, number> = {}
    for (let i = 0; i < left; i++) loops[`trace-left-${i}`] = 1000 + i
    const picture = { ...emptyPicture(), loops }
    const after = tick(picture, T0).picture.loops
    expect(Object.keys(after)).toHaveLength(reading.LEFT_RUNS_KEPT)
    expect(after['trace-left-0']).toBeUndefined()
    expect(after['trace-left-2']).toBeUndefined()
    expect(after['trace-left-3']).toBe(1003)
    expect(after[`trace-left-${left - 1}`]).toBe(1000 + left - 1)
  })
})

describe('the record reading — a pause for a GitHub limit', () => {
  const WORDS = /GitHub's request limit is used up, and the run goes on by itself/

  async function limitPaused(task: number, cause: 'forge-rate-limit' | 'forge-timeout', decided = false) {
    const { runId, log } = startRun(task)
    log.round.started({ number: 1 })
    if (decided) log.run.stopRuleMet({ rule: 'person_stop' })
    log.run.paused({ round: 1, why: decided ? 'developer_rate_limited' : 'infrastructure', cause })
    if (decided) log.round.ended({ outcome: 'changes_requested' })
    return await recordsOf(runId, T0)
  }

  it('a GitHub limit leaves the task running, not waiting for a person, and its line gives the reason', async () => {
    for (const [number, decided] of [
      [501, false],
      [502, true]
    ] as const) {
      const events = await limitPaused(number, 'forge-rate-limit', decided)
      const task = only(tick(reduceAllRecords(emptyPicture(), events), T0 + MIN).picture)
      expect(task).toMatchObject({ state: 'running', whoActs: 'the loop', attentionSince: null })
      expect(task.nowLine).toMatch(WORDS)
      const paused = task.feed.find((entry) => WORDS.test(entry.text))
      expect(paused?.personNeeded).toBe(false)
      expect(task.feed.filter((entry) => entry.personNeeded || entry.kind === 'blocked')).toEqual([])
    }
  })

  it('a GitHub limit with ten minutes of no sign of life still reads as presumed dead', async () => {
    const events = await limitPaused(503, 'forge-rate-limit')
    const task = only(tick(reduceAllRecords(emptyPicture(), events), T0 + PRESUMED_DEAD_AFTER_MS + MIN).picture)
    expect(task.state).toBe('presumed_dead')
  })

  it('a pause like the one for a GitHub limit with no cause still waits for a person', async () => {
    const { runId, log } = startRun(504)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'infrastructure' })
    const task = only(tick(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)), T0 + MIN).picture)
    expect(task).toMatchObject({
      state: 'needs_you',
      reason: 'paused: a step could not be carried out and the cause is not known'
    })
  })
})

describe('the record reading — usage limit with a reset', () => {
  const reset = T0 + 2 * 60 * MIN
  const ask = (log: LogHandle, why: string, key = why) => log.person.asked({ kind: 'product', key, why, startTime: T0 })

  function limited(
    resetAt: string | null = new Date(reset).toISOString(),
    cause: 'usage-limit' | 'sign-in-refused' = 'usage-limit'
  ) {
    const run = startRun(550)
    turn(run.log, 'developer', 1, 'open')
    run.log.agent.failed({ errorType: 'usage_limit', ...(resetAt === null ? {} : { resetAt }) })
    const question = ask(run.log, 'infrastructure')
    run.log.run.paused({ round: 1, why: 'infrastructure', cause })
    return { ...run, question }
  }

  it('reads running in every order of the three records and names the reset in the picture’s time zone', async () => {
    const events = await recordsOf(limited().runId)
    const prefix = events.slice(0, -3)
    const last = events.slice(-3)
    expect(last.map(({ record }) => record.name)).toEqual([`${S.agent} developer`, E.personAsked, E.pauseStarted])
    for (const order of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0]
    ]) {
      const reordered = order.map((index, position) => ({
        ...last[index]!,
        position: prefix.length + position + 1
      }))
      const picture = reduceAllRecords(emptyPicture(), [...prefix, ...reordered])
      expect(only(picture)).toMatchObject({ state: 'running', whoActs: 'the loop', attentionSince: null })
      const timed = tick(picture, T0 + MIN, 'Asia/Bangkok').picture
      expect(only(timed).nowLine).toBe('Waiting for the usage limit to reset at 19:00:00 Asia/Bangkok.')
    }
  })

  it('reads running when the paused exit arrives before the failed turn, pause and question', async () => {
    const { runId, log } = limited()
    log.run.exited({ kind: 'paused', code: 0 })
    const events = await recordsOf(runId)
    const prefix = events.slice(0, -4)
    const [failed, asked, paused, exited] = events.slice(-4)
    for (const tail of [
      [exited!, failed!, asked!, paused!],
      [exited!, paused!, asked!, failed!]
    ]) {
      const picture = reduceAllRecords(
        emptyPicture(),
        [...prefix, ...tail].map((event, i) => ({ ...event, position: i + 1 }))
      )
      expect(only(tick(picture, T0 + MIN, 'UTC').picture)).toMatchObject({
        state: 'running',
        whoActs: 'the loop',
        nowLine: 'Waiting for the usage limit to reset at 12:00:00 UTC.'
      })
      expect(only(tick(picture, reset + 11 * MIN).picture).signals.infrastructureHandoff).toBeDefined()
    }
  })

  it('keeps an unrelated question delivered between the paused exit and the delayed pause', async () => {
    const { runId, log } = limited()
    ask(log, 'escalation')
    log.run.exited({ kind: 'paused', code: 0 })
    const events = await recordsOf(runId)
    const reordered = [...events.slice(0, -3), events.at(-1)!, events.at(-2)!, events.at(-3)!].map((event, i) => ({
      ...event,
      position: i + 1
    }))
    expect(only(reduceAllRecords(emptyPicture(), reordered)).state).toBe('needs_you')
  })

  it.each(['2026-11-01T12:00:00Z', '2026-11-01T19:00:00+07:00'])('reads the recorded reset %s', async (at) => {
    const picture = await readRun(limited(at).runId)
    expect(only(tick(picture, T0 + MIN, 'UTC').picture)).toMatchObject({
      state: 'running',
      nowLine: 'Waiting for the usage limit to reset at 12:00:00 UTC.'
    })
  })

  for (const [name, now] of [
    ['an hour of silence', reset - 60 * MIN],
    ['the instant of reset', reset],
    ['five minutes after reset', reset + 5 * MIN],
    ['ten minutes after reset', reset + 10 * MIN]
  ] as const) {
    it(`keeps running without a silence warning at ${name}`, async () => {
      const task = only(tick(await readRun(limited().runId), now).picture)
      expect(task).toMatchObject({ state: 'running', amber: false, command: null })
      expect(task.feed.filter(({ position }) => position === null)).toEqual([])
    })
  }

  it('needs a person eleven minutes after reset without a sign of life', async () => {
    const task = only(tick(await readRun(limited().runId), reset + 11 * MIN).picture)
    expect(task).toMatchObject({ state: 'needs_you', whoActs: 'the Principal', attentionSince: reset + 10 * MIN })
  })

  it('keeps waiting on the loop when the run has given a fresh sign after reset', async () => {
    const { runId, log } = limited()
    const before = await recordsOf(runId)
    log.run.alive()
    const beat = (await recordsOf(runId)).at(-1)!
    const picture = reduceAllRecords(emptyPicture(), [...before, { ...beat, receivedAt: reset + 8 * MIN }])
    expect(only(tick(picture, reset + 11 * MIN).picture)).toMatchObject({ state: 'running', amber: false })
  })

  it('needs a person immediately without a reset or when sign-in was refused', async () => {
    for (const run of [limited(null), limited('2026-11-01T12:00:00'), limited(undefined, 'sign-in-refused')]) {
      const task = only(await readRun(run.runId))
      expect(task.state).toBe('needs_you')
      expect(task.nowLine).not.toContain('reset at')
    }
  })

  it('keeps a different question open when the infrastructure question arrives or is answered', async () => {
    const run = limited()
    const other = ask(run.log, 'escalation')
    const events = await recordsOf(run.runId)
    const otherEvent = events.at(-1)!
    const reordered = [...events.slice(0, -3), otherEvent, ...events.slice(-3, -1)].map((event, index) => ({
      ...event,
      position: index + 1,
      receivedAt: T0 + index * 1000
    }))
    let picture = reduceAllRecords(emptyPicture(), reordered)
    expect(only(picture).state).toBe('needs_you')
    run.log.person.answered({ kind: 'product', spanId: run.question.spanId, by: 'principal' })
    const answered = (await recordsOf(run.runId)).at(-1)!
    picture = reduceRecord(picture, answered)
    expect(only(picture).state).toBe('needs_you')
    picture = reduceRecord(picture, { ...answered, position: answered.position + 1 })
    expect(only(picture).state).toBe('needs_you')
    run.log.person.answered({ kind: 'product', spanId: other.spanId, by: 'principal' })
    const answeredOther = (await recordsOf(run.runId)).at(-1)!
    expect(only(reduceRecord(picture, { ...answeredOther, position: answeredOther.position + 1 })).state).toBe(
      'running'
    )
  })

  it('ends the wait immediately when the pause is resumed or a new turn starts', async () => {
    for (const resume of [false, true]) {
      const { runId, log } = limited()
      log.run.exited({ kind: 'paused', code: 0 })
      if (resume) log.run.resumed({ by: 'run', round: 1 })
      else turn(log, 'developer', 1, 'open')
      const task = only(await readRun(runId))
      expect(task).toMatchObject({ state: 'running', whoActs: 'the loop' })
      expect(task.nowLine).not.toContain('reset at')
    }
  })

  it('keeps an unanswered question when a limit without a reset closes or a new turn starts', async () => {
    for (const resume of [false, true]) {
      const { runId, log, question } = limited(null)
      if (resume) log.run.resumed({ by: 'run', round: 1 })
      else turn(log, 'developer', 1, 'open')
      expect(only(await readRun(runId)).state).toBe('needs_you')
      log.person.answered({ kind: 'product', spanId: question.spanId, by: 'principal' })
      expect(only(await readRun(runId)).state).toBe('running')
    }
  })

  for (const kind of ['signal', 'error'] as const) {
    it(`needs a person once the driver leaves by ${kind} during the wait, in any order`, async () => {
      const { runId, log } = limited()
      log.run.exited({ kind, code: 1 })
      const events = await recordsOf(runId)
      const prefix = events.slice(0, -4)
      const [failed, asked, paused, exited] = events.slice(-4)
      for (const tail of [
        [failed!, asked!, paused!, exited!],
        [exited!, failed!, asked!, paused!],
        [failed!, exited!, paused!, asked!]
      ]) {
        const picture = reduceAllRecords(
          emptyPicture(),
          [...prefix, ...tail].map((event, i) => ({ ...event, position: i + 1, receivedAt: T0 + i }))
        )
        const task = only(tick(picture, T0 + MIN, 'UTC').picture)
        expect(task).toMatchObject({ state: 'needs_you', whoActs: 'the Principal' })
        expect(task.nowLine).not.toContain('reset at')
      }
    })
  }

  it('keeps the unanswered question of a limit without a reset when it arrives after a new turn or resume', async () => {
    for (const resume of [false, true]) {
      const { runId, log } = limited(null)
      if (resume) log.run.resumed({ by: 'run', round: 1 })
      else turn(log, 'developer', 1, 'open')
      const events = await recordsOf(runId)
      const asked = events.find(({ record }) => record.name === E.personAsked)!
      const late = [...events.filter((event) => event !== asked), asked]
      const picture = reduceAllRecords(
        emptyPicture(),
        late.map((event, i) => ({ ...event, position: i + 1, receivedAt: T0 + i }))
      )
      expect(only(picture).state).toBe('needs_you')
    }
  })

  it('drops the deferred question that arrives after the resume that ended its wait', async () => {
    for (const resume of [false, true]) {
      const { runId, log } = limited()
      if (resume) log.run.resumed({ by: 'run', round: 1 })
      else turn(log, 'developer', 1, 'open')
      const events = await recordsOf(runId)
      const asked = events.find(({ record }) => record.name === E.personAsked)!
      const late = [...events.filter((event) => event !== asked), asked]
      const picture = reduceAllRecords(
        emptyPicture(),
        late.map((event, i) => ({ ...event, position: i + 1, receivedAt: T0 + i }))
      )
      expect(only(picture).state).toBe('running')
    }
  })

  it('keeps the unanswered question when the pause closes after the reset grace period', async () => {
    const { runId, log } = limited()
    const overdue = reset + 11 * MIN
    const picture = tick(await readRun(runId), overdue).picture
    log.run.resumed({ by: 'run', round: 1 })
    const resumed = (await recordsOf(runId)).at(-1)!
    expect(only(reduceRecord(picture, { ...resumed, receivedAt: overdue })).state).toBe('needs_you')
  })

  it('does not reuse an earlier reset for a newer usage limit that names none', async () => {
    const { runId, log } = limited()
    log.run.resumed({ by: 'run', round: 1 })
    turn(log, 'developer', 1, 'open')
    log.agent.failed({ errorType: 'usage_limit' })
    ask(log, 'infrastructure', 'new-limit')
    log.run.paused({ round: 1, why: 'infrastructure', cause: 'usage-limit' })
    const events = (await recordsOf(runId)).filter(({ record }) => record.name !== E.agentStarted)
    expect(only(reduceAllRecords(emptyPicture(), events)).state).toBe('needs_you')
  })

  it('keeps the unanswered question when the failed turn arrives too late to establish a reset wait', async () => {
    const { runId, log } = limited()
    turn(log, 'developer', 1, 'open')
    const events = await recordsOf(runId)
    const failed = events.find(({ record }) => record.attributes[A.errorType] === 'usage_limit')!
    const picture = reduceAllRecords(
      emptyPicture(),
      events.filter((event) => event !== failed)
    )
    const task = only(reduceRecord(picture, { ...failed, position: events.length + 1 }))
    expect(task).toMatchObject({ state: 'needs_you', whoActs: 'the Principal' })
    expect(task.signals.pause).toBeNull()
    expect(task.nowLine).not.toContain('reset at')
  })
})

const RETRIED = [
  ['infrastructure', 'forge-timeout', 'the connection to GitHub failed'],
  ['developer_forge_outage', 'forge-unreadable', 'GitHub could not be read'],
  ['developer_blocked_recovery', 'unknown', 'the Developer reported a blocker, and the run checked that it is real'],
  ['developer_turn_no_adapter', 'agent-launch-failed', 'the agent failed to start or to finish']
] as const

describe('the record reading — a paused run that retries by itself', () => {
  type Before = 'none' | 'stop' | 'ready'
  let next = 600

  function retrying(task: number, why: string, cause: (typeof RETRIED)[number][1], before: Before) {
    const { runId, log } = startRun(task)
    log.round.started({ number: 1 })
    if (before === 'stop') log.run.stopRuleMet({ rule: 'person_stop' })
    if (before === 'ready') log.run.stopRuleMet({ rule: 'approved' })
    log.run.paused({ round: 1, why, cause })
    return { runId, log }
  }
  const read = async (runId: string, at = T0 + MIN) =>
    only(tick(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)), at).picture)

  for (const [why, cause, words] of RETRIED) {
    it(`a paused run that retries by itself is running, for ${why}`, async () => {
      for (const before of ['none', 'stop', 'ready'] as const) {
        next += 1
        const task = await read(retrying(next, why, cause, before).runId)
        expect(task).toMatchObject({ state: 'running', whoActs: 'the loop', attentionSince: null })
        expect(task.nowLine).toBe(`The loop paused itself: ${words}.`)
        expect(task.feed.filter((entry) => entry.personNeeded || entry.kind === 'blocked')).toEqual([])
      }
    })
  }

  it('a paused run that retries by itself is presumed dead after ten silent minutes', async () => {
    const { runId } = retrying(620, 'infrastructure', 'forge-timeout', 'ready')
    expect((await read(runId, T0 + PRESUMED_DEAD_AFTER_MS + MIN)).state).toBe('presumed_dead')
  })

  it('a paused run that retries by itself needs a look once its driver exits', async () => {
    const { runId, log } = retrying(621, 'infrastructure', 'forge-timeout', 'ready')
    log.run.exited({ kind: 'paused', code: 0 })
    expect((await read(runId)).state).toBe('needs_a_look')
  })
})

describe('the record reading — a paused run that asks a person', () => {
  const WORDS = 'the connection to GitHub failed'
  const question = (log: LogHandle) =>
    log.person.asked({ kind: 'strategy', key: 'q', why: 'escalation', startTime: T0 })

  for (const [number, order] of [
    [630, 'before'],
    [631, 'after']
  ] as const) {
    it(`a paused run that asks a person needs you, the question ${order} the pause`, async () => {
      const { runId, log } = startRun(number)
      log.round.started({ number: 1 })
      log.run.stopRuleMet({ rule: 'person_stop' })
      if (order === 'before') question(log)
      log.run.paused({ round: 1, why: 'developer_forge_outage', cause: 'forge-timeout' })
      if (order === 'after') question(log)
      const paused = only(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)))
      expect(paused).toMatchObject({ state: 'needs_you', reason: `paused: ${WORDS}` })
      expect(paused.nowLine).toBe(`Paused: ${WORDS}.`)
      expect(paused.feed.filter((e) => e.personNeeded).map((e) => e.text)).toContain('Waiting for a person.')
    })
  }

  it('a paused run that asks a person runs again once the question is answered', async () => {
    const { runId, log } = startRun(632)
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'person_stop' })
    log.run.paused({ round: 1, why: 'infrastructure', cause: 'forge-timeout' })
    question(log)
    log.person.answered({ kind: 'strategy', spanId: 'unused', by: 'principal', startTime: T0 })
    const task = only(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)))
    expect(task).toMatchObject({ state: 'running', whoActs: 'the loop' })
  })

  it('a paused run that asks a person never shows a cause outside the closed list', async () => {
    const SECRET = 'SENTINEL-CAUSE-7c2'
    const { runId, log } = startRun(633)
    log.round.started({ number: 1 })
    log.run.paused({ round: 1, why: 'infrastructure', cause: 'forge-timeout' })
    question(log)
    const events = (await recordsOf(runId, T0)).map((event) =>
      event.record.attributes[A.pauseCause] === undefined
        ? event
        : {
            ...event,
            record: { ...event.record, attributes: { ...event.record.attributes, [A.pauseCause]: SECRET } }
          }
    )
    const picture = reduceAllRecords(emptyPicture(), events)
    expect(only(picture).state).toBe('needs_you')
    expect(JSON.stringify(picture)).not.toContain(SECRET)
  })
})

describe('the record reading — the Now line of a running task', () => {
  const nowLine = async (write: (log: ReturnType<typeof startRun>['log']) => void) => {
    const { runId, log } = startRun(601, { governed: true })
    log.round.started({ number: 1 })
    write(log)
    return only(tick(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)), T0 + MIN).picture).nowLine
  }

  it('says that the reviewers have finished while the round is still open, and does not guess at what follows', async () => {
    const line = await nowLine((log) => {
      log.run.stageChanged({ to: 'review', round: 1 })
      turn(log, 'code-reviewer', 1)
      turn(log, 'security', 1)
    })
    expect(line).toBe('Round 1: the reviewers have finished, and the round is still open.')
  })

  it('keeps the latest story line while a reviewer still works', async () => {
    const line = await nowLine((log) => {
      log.run.stageChanged({ to: 'review', round: 1 })
      turn(log, 'security', 1, 'open')
      turn(log, 'code-reviewer', 1)
    })
    expect(line).toBe('The code-reviewer finished its turn.')
  })

  it('an approved run sent back by a failed required check runs again, and is no longer ready to merge', async () => {
    const { runId, log } = startRun(602, { governed: true })
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'approved' })
    log.change.opened({ change: '9' })
    log.run.stageChanged({ to: 'required_ci', round: 1 })
    const approved = await recordsOf(runId, T0)
    const waiting = only(tick(reduceAllRecords(emptyPicture(), approved), T0 + MIN).picture)
    expect(waiting).toMatchObject({ state: 'running', nowLine: 'Waiting for the required checks on GitHub.' })
    log.checks.ci({ result: 'green', failing: [] })
    const green = only(tick(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)), T0 + MIN).picture)
    expect(green.state).toBe('ready_to_merge')
    log.run.stageChanged({ to: 'develop', round: 1 })
    turn(log, 'developer', 1, 'open')
    const back = only(tick(reduceAllRecords(emptyPicture(), await recordsOf(runId, T0)), T0 + MIN).picture)
    expect(back.state).toBe('running')
    expect(back.readyAt).toBeNull()
  })

  it('names the checks once the loop records their stage after the latest story line', async () => {
    const line = await nowLine((log) => {
      turn(log, 'developer', 1)
      log.run.stageChanged({ to: 'local_checks', round: 1 })
    })
    expect(line).toBe('The local checks are running.')
  })
})

describe('the record reading — a round closed with changes and carried on', () => {
  const later = () => Bun.sleep(5)

  async function closedWithChanges(task: number) {
    const { runId, log } = startRun(task)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    turn(log, 'code-reviewer', 1)
    log.review.verdicts({
      seats: [{ seat: 'code-reviewer', verdict: 'request_changes' }],
      blockingCount: 1,
      findings: []
    })
    log.round.ended({ outcome: 'changes_requested' })
    await later()
    return { runId, log }
  }

  const approve = (log: LogHandle) => {
    turn(log, 'code-reviewer', 1)
    log.review.verdicts({
      seats: [{ seat: 'code-reviewer', verdict: 'approve' }],
      blockingCount: 0,
      findings: []
    })
  }

  const round = async (runId: string) => only(await readRun(runId)).rounds[0]

  it('reads the reopened round as open while its newer turn runs', async () => {
    const { runId, log } = await closedWithChanges(3001)
    turn(log, 'developer', 1, 'open')
    expect(await round(runId)).toMatchObject({ outcome: null, endedAt: null, wallMs: null })
  })

  it('takes the second close of a reopened round', async () => {
    const { runId, log } = await closedWithChanges(3002)
    log.round.started({ number: 1 })
    approve(log)
    await later()
    log.round.ended({ outcome: 'green' })
    const read = await round(runId)
    expect(read?.outcome).toBe('green')
    expect(read?.wallMs).toBe((read?.closedAt ?? 0) - (read?.openedAt ?? 0))
  })

  it('is green when the run records every review passed with no second close', async () => {
    const { runId, log } = await closedWithChanges(3003)
    approve(log)
    log.run.stopRuleMet({ rule: 'approved' })
    const read = await round(runId)
    expect(read?.outcome).toBe('green')
    expect(read?.wallMs).toBeGreaterThan(0)
  })

  it('keeps the recorded result when the run ends ready over a verdict that did not pass', async () => {
    const { runId, log } = await closedWithChanges(3004)
    log.run.stopRuleMet({ rule: 'approved' })
    expect((await round(runId))?.outcome).toBe('changes_requested')
  })
})

describe('the record reading — the end of a vibe review', () => {
  const SESSION = 'the session that made the change'
  const RULE = rulingCommand('pr', 9)
  type Word = 'approve' | 'changes_requested'
  type Verdicts = { words: [Word, Word]; blocking: number }
  const ONE_CHANGE: Verdicts = { words: ['changes_requested', 'approve'], blocking: 1 }
  const TWO_CHANGES: Verdicts = { words: ['changes_requested', 'changes_requested'], blocking: 2 }
  const QUESTION: Verdicts = { words: ['changes_requested', 'approve'], blocking: 0 }
  const QUESTION_BESIDE_CHANGE: Verdicts = { words: ['changes_requested', 'changes_requested'], blocking: 1 }

  /** One review run of the task, its end written as the vibe review writes it. `errorType` `null` records no word. */
  async function review(task: number, errorType: string | null, verdicts?: Verdicts): Promise<RecordEvent[]> {
    return await vibeRun(task, (log) => {
      if (verdicts) postVerdicts(log, verdicts)
      const word = errorType === null ? {} : { errorType }
      log.run.ended({ outcome: 'stopped', ...word })
      log.run.exited({ kind: 'error', code: 1, ...word })
    })
  }

  function postVerdicts(log: LogHandle, verdicts: Verdicts) {
    log.review.verdicts({
      seats: [
        { seat: 'code-reviewer', verdict: verdicts.words[0] },
        { seat: 'security', verdict: verdicts.words[1] }
      ],
      blockingCount: verdicts.blocking,
      findings: []
    })
  }

  /** One vibe run of the task on its own trace: its start, its pull request with green checks, then what `write` adds. */
  async function vibeRun(task: number, write: (log: LogHandle) => void): Promise<RecordEvent[]> {
    runCounter += 1
    const runId = `vibe-end-${task}-${runCounter}`
    const log = connect({
      runId,
      repository: 'acme/widgets',
      repoRoot,
      runtimeDir: join(logRoot, 'runtime'),
      destination: { folder: join(logRoot, 'logs') },
      workRef: `acme/widgets#${task}`,
      workflow: 'vibe',
      identity: { flowId: 'vibe' },
      onError: (error) => writeErrors.push(error)
    })
    log.run.started({ process: 'vibe' })
    passed(log)
    write(log)
    await log.shutdown()
    return await recordsOf(runId)
  }

  const isEnd = (e: RecordEvent) => isRunEnd(e) || e.record.name === E.exited
  const isRunEnd = (e: RecordEvent) => e.record.kind === 'span' && e.record.name.startsWith(S.run)
  const isVerdicts = (e: RecordEvent) => e.record.name === E.reviewVerdicts

  /** The records delivered as listed, each received a millisecond after the one before it. */
  const delivered = (events: RecordEvent[], from = T0) =>
    events.map((e, i) => ({ ...e, position: from - T0 + i + 1, receivedAt: from + i }))

  const read = (events: RecordEvent[]) => only(reduceAllRecords(emptyPicture(), events))

  const shown = ({ state, reason, whoActs, command, nowLine }: TaskPicture) => ({
    state,
    reason,
    whoActs,
    command,
    nowLine
  })

  const stopped = (sentence: string, whoActs = 'the Principal', command: string | null = RULE) => ({
    state: 'stopped_itself' as const,
    reason: `stopped: ${sentence}`,
    whoActs,
    command,
    nowLine: `${sentence[0]?.toUpperCase()}${sentence.slice(1)}.`
  })

  const saying = (shape: ReturnType<typeof stopped>, next: string) => ({
    ...shape,
    nowLine: `${shape.nowLine} ${next}`
  })
  const CHANGE = saying(
    stopped('a reviewer asked for a change', SESSION, null),
    'The session that made the change acts next.'
  )
  const OPEN = saying(stopped('a question from a reviewer is open'), 'A person decides.')
  const WITHOUT = stopped('the review ended without both approvals')

  it.each([
    ['one request for a change', ONE_CHANGE],
    ['two requests for a change', TWO_CHANGES]
  ])('names the session that made the change after %s', async (_, verdicts) => {
    expect(shown(read(delivered(await review(60, 'review_refused', verdicts))))).toEqual(CHANGE)
  })

  it.each([
    ['alone', QUESTION],
    ['beside a request for a change', QUESTION_BESIDE_CHANGE]
  ])('names the Principal for a question %s', async (_, verdicts) => {
    expect(shown(read(delivered(await review(61, 'review_refused', verdicts))))).toEqual(OPEN)
  })

  it('names the Principal without a verdicts record of that run, whatever an earlier review recorded', async () => {
    const earlier = await review(62, 'review_refused', ONE_CHANGE)
    const newer = await review(62, 'review_refused')
    expect(shown(read(delivered(newer)))).toEqual(WITHOUT)
    const both = [...delivered(earlier), ...delivered(newer, T0 + 10 * MIN)]
    expect(shown(read(both))).toEqual(WITHOUT)
    // A verdicts record of the earlier run delivered behind the newer end counts for its own run only.
    const late = [...both, ...delivered(earlier.filter(isVerdicts), T0 + 20 * MIN)]
    expect(shown(read(late))).toEqual(WITHOUT)
  })

  it.each([
    ['a change request', ONE_CHANGE, CHANGE],
    ['an open question', QUESTION, OPEN]
  ])('gives one picture of %s in every order of the verdicts and the two ends', async (_, verdicts, expected) => {
    const events = await review(63, 'review_refused', verdicts)
    const parts = [events.find(isVerdicts), events.find(isRunEnd), events.find((e) => e.record.name === E.exited)]
    const [v, end, exit] = parts as [RecordEvent, RecordEvent, RecordEvent]
    const before = events.filter((e) => !isVerdicts(e) && !isEnd(e))
    for (const order of [
      [v, end, exit],
      [v, exit, end],
      [end, v, exit],
      [end, exit, v],
      [exit, v, end],
      [exit, end, v]
    ]) {
      // Times that follow the delivery, then times that stay with the record so a later one arrives a millisecond early.
      expect(shown(read(delivered([...before, ...order])))).toEqual(expected)
      const written = order.map((e, i) => ({
        ...e,
        position: before.length + i + 1,
        receivedAt: T0 + 100 + [v, end, exit].indexOf(e)
      }))
      expect(shown(read([...delivered(before), ...written]))).toEqual(expected)
    }
  })

  it('gives one picture of a ready review in every order of the verdicts and the two ends', async () => {
    const events = await vibeRun(69, (log) => {
      postVerdicts(log, { words: ['approve', 'approve'], blocking: 0 })
      log.run.ended({ outcome: 'ready' })
      log.run.exited({ kind: 'finished', code: 0 })
    })
    const parts = [events.find(isVerdicts), events.find(isRunEnd), events.find((e) => e.record.name === E.exited)]
    const [v, end, exit] = parts as [RecordEvent, RecordEvent, RecordEvent]
    const before = events.filter((e) => !isVerdicts(e) && !isEnd(e))
    for (const order of [
      [v, end, exit],
      [v, exit, end],
      [end, v, exit],
      [end, exit, v],
      [exit, v, end],
      [exit, end, v]
    ]) {
      expect(shown(read(delivered([...before, ...order])))).toEqual({
        state: 'ready_to_merge',
        reason: null,
        whoActs: 'the Principal',
        command: 'gh pr merge 9 --squash',
        nowLine: 'Ready to merge.'
      })
    }
  })

  it('reads a crashed review after a stopped one as an error, not as the earlier stop', async () => {
    const stoppedRun = await review(70, 'review_refused', ONE_CHANGE)
    const crashed = await vibeRun(70, (log) => log.run.exited({ kind: 'error', code: 1 }))
    const after = [
      ...delivered(stoppedRun),
      ...delivered(crashed, T0 + 10 * MIN).map((e) => ({ ...e, position: e.position + 1e7 }))
    ]
    expect(read(after)).toMatchObject({
      state: 'needs_a_look',
      reason: 'the driver exited with an error',
      whoActs: 'the Principal'
    })
  })

  it.each([
    ['review_missing', 'a reviewer gave no accepted review'],
    ['secret_scan_not_passed', 'the secret scan did not pass'],
    ['source_unavailable', 'a required source could not be read'],
    ['input_changed', 'what was under review changed'],
    ['publisher_not_allowed', 'the account may not publish review verdicts'],
    ['verdict_not_posted', 'a review verdict could not be posted'],
    ['review_failed', 'the review failed with an error'],
    ['a_word_of_tomorrow', 'the review failed with an error'],
    [null, 'the review failed with an error']
  ])('says why a review ended with %s, the exit read first or last', async (word, sentence) => {
    const events = await review(64, word, ONE_CHANGE)
    expect(shown(read(delivered(events)))).toEqual(stopped(sentence))
    const exitFirst = [...events.filter((e) => !isRunEnd(e)), ...events.filter(isRunEnd)]
    expect(shown(read(delivered(exitFirst)))).toEqual(stopped(sentence))
  })

  it('reads the reason from the exit when the end of the run carries none', async () => {
    const events = await review(65, 'review_refused', ONE_CHANGE)
    const bare = events.map((e) => {
      if (!isRunEnd(e)) return e
      const { [A.errorType]: _, ...attributes } = e.record.attributes
      return { ...e, record: { ...e.record, attributes } }
    })
    expect(shown(read(delivered(bare)))).toEqual(CHANGE)
    const exitFirst = [...bare.filter((e) => !isRunEnd(e)), ...bare.filter(isRunEnd)]
    expect(shown(read(delivered(exitFirst)))).toEqual(CHANGE)
  })

  it('reads an exit with an error and no end of a review as an error', async () => {
    const events = await review(66, 'review_refused', ONE_CHANGE)
    const task = read(delivered(events.filter((e) => !isRunEnd(e))))
    expect(task).toMatchObject({
      state: 'needs_a_look',
      reason: 'the driver exited with an error',
      whoActs: 'the Principal'
    })
  })

  it('changes nothing for a check of the code host read after the end', async () => {
    const events = await review(67, 'review_refused', ONE_CHANGE)
    const check = events.filter((e) => e.record.name.startsWith(S.checks))
    expect(check).toHaveLength(1)
    const exitFirst = [...events.filter((e) => !isRunEnd(e)), ...events.filter(isRunEnd)]
    for (const order of [events, exitFirst]) {
      const after = [...delivered(order), ...delivered(check, T0 + 10 * MIN)]
      expect(shown(read(after))).toEqual(CHANGE)
    }
    // Read between the two ends, it does not stop the second one from counting.
    const between = [...events.filter((e) => !isRunEnd(e)), ...check, ...events.filter(isRunEnd)]
    expect(shown(read(delivered(between)))).toEqual(CHANGE)
  })

  it('keeps a newer end of the task over both ends of an older review delivered after it', async () => {
    const older = await review(68, 'review_refused', ONE_CHANGE)
    const newer = await review(68, 'input_changed')
    const after = [
      ...delivered(newer, T0 + 10 * MIN),
      ...delivered(older).map((e) => ({ ...e, position: e.position + 1e7 }))
    ]
    expect(shown(read(after))).toEqual(stopped('what was under review changed'))
  })
})

describe('the record reading — records that arrived late', () => {
  const LATE = PRESUMED_DEAD_AFTER_MS + 1
  const AFTER = T0 + PRESUMED_DEAD_AFTER_MS + MIN

  /** The events as a server hands them: each received `delay` ms after it was made; with no `delay`, none stated. */
  const received = (events: RecordEvent[], delay?: number): RecordEvent[] =>
    delay === undefined
      ? events
      : events.map((event) => ({
          ...event,
          record: { ...event.record, receivedTime: String(BigInt(event.record.time) + BigInt(delay) * 1_000_000n) }
        }))
  const isStart = (event: RecordEvent) => event.record.name === E.runStarted
  const after = (events: RecordEvent[], by: number) => events.map((e) => ({ ...e, position: e.position + by }))

  /** A review and a round sent back, and whatever `more` writes, as the run's records: the start apart from the rest. */
  async function stretch(task: number, more: (log: LogHandle) => void = () => {}) {
    const { runId, log } = startRun(task)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    turn(log, 'code-reviewer', 1)
    log.review.verdicts({
      seats: [{ seat: 'code-reviewer', verdict: 'changes_requested' }],
      blockingCount: 1,
      findings: []
    })
    log.round.ended({ outcome: 'changes_requested' })
    more(log)
    const events = await recordsOf(runId)
    return { start: events.filter(isStart), rest: events.filter((e) => !isStart(e)) }
  }

  it('keeps a task known only from late records off the board, when read and after its silence', async () => {
    const { rest } = await stretch(601)
    let picture = tick(emptyPicture(), T0).picture
    for (const event of received(rest, LATE)) {
      picture = reduceRecord(picture, event)
      expect(picture.tasks).toEqual([])
    }
    expect(picture.loops).toEqual({})
    const silent = tick(picture, AFTER)
    expect(silent.picture.tasks).toEqual([])
    expect(silent.changed).toEqual([])
    expect(Object.keys(silent.picture.held ?? {})).toEqual(['601'])
  })

  it('reads a record received exactly the presumed-dead time after it was made as on time', async () => {
    const { rest } = await stretch(602)
    const picture = reduceAllRecords(emptyPicture(), received(rest, PRESUMED_DEAD_AFTER_MS))
    expect(only(picture).lateOnly).toBeUndefined()
  })

  it('brings a held task on with everything read of it, at an on-time record or its start, however late', async () => {
    const { start, rest } = await stretch(603)
    const last = rest.at(-1) as RecordEvent
    const earlier = rest.slice(0, -1)
    const held = reduceAllRecords(tick(emptyPicture(), T0).picture, received(earlier, LATE))
    expect(held.tasks).toEqual([])
    const whole = only(reduceAllRecords(emptyPicture(), rest))

    const onTime = only(reduceAllRecords(held, received([last], 0)))
    expect(onTime.rounds).toEqual(whole.rounds)
    expect(onTime.feed.map((line) => line.id)).toEqual(whole.feed.map((line) => line.id))

    const started = reduceAllRecords(held, after(received(start, LATE), 1000))
    expect(only(started).title).toBe('Task 603')
    expect(only(started).rounds).toHaveLength(1)
    expect(started.held).toBeUndefined()
    expect(only(tick(started, AFTER).picture).state).toBe('presumed_dead')
  })

  it('reads a record that names no task into the held task its run belongs to', async () => {
    const { rest } = await stretch(604)
    const last = rest.at(-1) as RecordEvent
    const held = reduceAllRecords(emptyPicture(), received(rest.slice(0, -1), LATE))
    const { [A.workRef]: _ref, ...attributes } = last.record.attributes
    const bare = { ...last, record: { ...last.record, attributes } }
    expect(only(reduceAllRecords(held, received([bare], 0))).task).toBe(604)
  })

  it('brings a held task on when a late record gives it a state of its own', async () => {
    const cases: [number, (log: LogHandle) => void, string][] = [
      [611, (log) => log.run.paused({ round: 1, why: 'developer_turn_needs_ruling' }), 'needs_you'],
      [612, (log) => log.person.asked({ kind: 'strategy', key: 'q', why: 'escalation', startTime: T0 }), 'needs_you'],
      [613, (log) => log.run.stopRuleMet({ rule: 'round_limit' }), 'stopped_itself'],
      [614, (log) => log.run.exited({ kind: 'error', code: 1 }), 'needs_a_look'],
      [
        615,
        (log) => {
          passed(log)
          log.run.ended({ outcome: 'ready' })
        },
        'ready_to_merge'
      ],
      [616, (log) => log.change.merged(), 'merged']
    ]
    for (const [task, more, state] of cases) {
      const { rest } = await stretch(task, more)
      const picture = reduceAllRecords(emptyPicture(), received(rest, LATE))
      expect(only(picture)).toMatchObject({ task, state })
      expect(only(picture).rounds).toHaveLength(1)
      expect(picture.held).toBeUndefined()
    }
  })

  it('takes a task off again when a late record ends its state, and brings it back on a later one', async () => {
    const { runId, log } = startRun(620)
    log.round.started({ number: 1 })
    log.run.stopRuleMet({ rule: 'round_limit' })
    log.round.started({ number: 2 })
    turn(log, 'developer', 2)
    const events = (await recordsOf(runId)).filter((e) => !isStart(e))
    const [first, stop, ...rest] = events as [RecordEvent, RecordEvent, ...RecordEvent[]]
    let picture = reduceAllRecords(emptyPicture(), received([first, stop], LATE))
    expect(only(picture).state).toBe('stopped_itself')
    picture = reduceAllRecords(picture, received(rest.slice(0, -1), LATE))
    expect(picture.tasks).toEqual([])
    expect(picture.loops).toEqual({})
    picture = reduceAllRecords(picture, received(rest.slice(-1), 0))
    expect(only(picture).rounds.map((r) => r.n)).toEqual([1, 2])
  })

  it('shows as before a task read from its start, one with an on-time record, and one with no received time', async () => {
    const { start, rest } = await stretch(630)
    for (const events of [
      [...received(start, LATE), ...received(rest, LATE)],
      [...received(rest.slice(0, 1), 0), ...received(rest.slice(1), LATE)],
      rest
    ]) {
      const silent = tick(reduceAllRecords(emptyPicture(), events), AFTER)
      expect(only(silent.picture).state).toBe('presumed_dead')
    }
  })

  it('keeps a bounded number of tasks held for late records, the longest silent dropped first', async () => {
    const { rest } = await stretch(640)
    const [event] = received(rest, LATE) as [RecordEvent]
    let picture = emptyPicture()
    for (let i = 1; i <= reading.HELD_LATE_TASKS_KEPT + 2; i++) {
      const record = {
        ...event.record,
        traceId: `late-trace-${i}`,
        attributes: { ...event.record.attributes, [A.workRef]: String(i) }
      }
      picture = reduceRecord(picture, { position: i, receivedAt: T0 + i, record })
    }
    expect(Object.keys(picture.held ?? {})).toHaveLength(reading.HELD_LATE_TASKS_KEPT)
    expect(picture.held?.['2']).toBeUndefined()
    expect(picture.held?.['3']).toBeDefined()
  })
})

describe('the running test count — apart from the bounded terminal lines', () => {
  const counted = async (runId: string) => only(await readRun(runId))

  it('is exact when a run has more test records than the server keeps lines', async () => {
    const { runId, log } = startRun(2601, { governed: true })
    const files = TERMINAL_CAP + 100
    log.change.pushProgress({ moment: 'started', testRun: 'round', pushId: 'p', total: files + 5 })
    for (let done = 1; done <= files; done++) {
      log.change.pushProgress({
        moment: 'file_done',
        testRun: 'round',
        pushId: 'p',
        file: `f${done}.test.ts`,
        result: done % 500 === 0 || done === 1 ? 'failed' : 'passed',
        done,
        total: files + 5
      })
    }
    const task = await counted(runId)
    expect(task.terminalLeftOut).toBeGreaterThan(0)
    expect(terminalTestCount(task)).toEqual({ done: files, total: files + 5, failed: 11 })
  }, 30_000)

  it('takes a 60-second record’s counts whole, and leaves with the run’s end or the loop run’s exit', async () => {
    const { runId, log } = startRun(2602, { governed: true })
    log.change.pushProgress({ moment: 'started', testRun: 'selected', pushId: 'p' })
    log.change.pushProgress({ moment: 'progress', testRun: 'selected', pushId: 'p', done: 4, failed: 2 })
    expect(terminalTestCount(await counted(runId))).toEqual({ done: 4, total: null, failed: 2 })
    // A CI wait's counts are of jobs, never of test files.
    log.change.pushProgress({ moment: 'ci_progress', done: 1, total: 6, failed: 1 })
    expect(terminalTestCount(await counted(runId))).toEqual({ done: 4, total: null, failed: 2 })
    log.change.pushProgress({ moment: 'ended', testRun: 'selected', pushId: 'p', done: 4, failed: 2 })
    expect(terminalTestCount(await counted(runId))).toBeNull()

    const stopped = startRun(2603, { governed: true })
    stopped.log.change.pushProgress({ moment: 'started', testRun: 'round', pushId: 'q', total: 3 })
    expect(terminalTestCount(await counted(stopped.runId))).toEqual({ done: 0, total: 3, failed: 0 })
    stopped.log.run.exited({ kind: 'error', code: 1 })
    expect((await counted(stopped.runId)).terminalTestRuns).toEqual([])
  })
})

describe('the record reading — each use of the Advisor', () => {
  let tasks = 900

  /** Asks the pause's question at the present time, apart from the records on each side so their order is fixed. */
  function askPerson(log: LogHandle, key: string) {
    Bun.sleepSync(2)
    log.person.asked({ kind: 'strategy', key, why: 'escalation', startTime: Date.now() })
    Bun.sleepSync(2)
  }

  /**
   * The Advisor's own writer on a run. Records are stamped to the millisecond and two writers' records of the same one
   * have no fixed order, so each of its records is written apart from those around it.
   */
  function advisorOf(runId: string, task: number): Pick<LogHandle, 'advice'> {
    const { advice } = openLog(runId, task)
    const apart =
      <T>(write: (record: T) => void) =>
      (record: T) => {
        Bun.sleepSync(2)
        write(record)
        Bun.sleepSync(2)
      }
    return {
      advice: {
        asked: apart(advice.asked),
        notAsked: apart(advice.notAsked),
        answered: apart(advice.answered),
        checked: apart(advice.checked),
        decided: apart(advice.decided)
      }
    }
  }

  /** A task paused on a question it asked a person, in round one, with the Advisor's own writer on the same run. */
  function paused(key = 'question-a') {
    tasks += 1
    const task = tasks
    const { runId, log } = startRun(task)
    log.round.started({ number: 1 })
    turn(log, 'developer', 1)
    log.run.paused({ round: 1, why: 'developer_turn_needs_ruling' })
    askPerson(log, key)
    const advisor = advisorOf(runId, task)
    const of = { issue: task, round: 1, key }
    return { task, runId, log, advisor, of, ask: { ...of, adviceId: `advice-${key}` } }
  }

  const adviceOf = async (runId: string) => only(await readRun(runId)).rounds[0]?.advice ?? []
  const statesOf = async (runId: string) =>
    (await adviceOf(runId)).map((e) => [e.advisor.state, e.checker.state, e.open])

  const turnFigures = {
    agent: 'claude',
    model: 'opus',
    durationMs: 4000,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadInputTokens: 5
  }

  it('O1: a question asked, answered, checked and decided gives its whole entry', async () => {
    const { runId, advisor, ask } = paused()
    advisor.advice.asked(ask)
    advisor.advice.answered({ ...ask, ...turnFigures, outcome: 'ruling' })
    advisor.advice.checked({ ...ask, ...turnFigures, agent: 'codex', outcome: 'holds' })
    advisor.advice.decided({ ...ask, decision: 'dismissed', by: 'someone' })
    advisor.advice.decided({ ...ask, decision: 'posted', by: 'someone' })
    const [entry, ...others] = await adviceOf(runId)
    expect(others).toEqual([])
    expect(entry).toMatchObject({
      asked: true,
      reason: null,
      open: true,
      advisor: {
        state: 'done',
        agent: 'claude',
        model: 'opus',
        durationMs: 4000,
        inputTokens: 100,
        outputTokens: 20,
        cacheReadInputTokens: 5,
        outcome: 'ruling'
      },
      checker: { state: 'done', agent: 'codex', outcome: 'holds' },
      decision: { decision: 'posted' }
    })
    expect(entry?.advisor.startedAt).toBeNumber()
    expect(entry?.advisor.endedAt).toBeNumber()
    expect(entry?.checker.startedAt).toBe(entry?.advisor.endedAt as number)
    expect(entry?.checker.endedAt).toBeNumber()
  })

  it('O1: a question not asked gives its entry with the reason, an unlisted one as unknown', async () => {
    const off = paused()
    off.advisor.advice.notAsked({ ...off.of, reason: 'switched_off' })
    expect(await adviceOf(off.runId)).toMatchObject([
      { asked: false, reason: 'switched_off', open: true, advisor: { state: 'not_started', startedAt: null } }
    ])
    const odd = paused()
    odd.advisor.advice.notAsked({ ...odd.of, reason: 'a_code_no_list_has' })
    expect((await adviceOf(odd.runId))[0]?.reason).toBe('unknown')
  })

  it('O1: an answer a person must decide and a refused answer start no check', async () => {
    for (const [outcome, reason] of [
      ['person', undefined],
      ['refused', 'uncited']
    ] as const) {
      const { runId, advisor, ask } = paused()
      advisor.advice.asked(ask)
      advisor.advice.answered({ ...ask, outcome, ...(reason === undefined ? {} : { reason }) })
      expect(await adviceOf(runId)).toMatchObject([
        {
          advisor: { state: 'done', outcome, reason: reason ?? null, model: null, inputTokens: null },
          checker: { state: 'not_started', startedAt: null }
        }
      ])
    }
  })

  it('O1: two pauses in one round each give an entry, and only the open one is marked', async () => {
    const { runId, log, advisor, ask, of } = paused()
    advisor.advice.asked(ask)
    expect((await adviceOf(runId)).map((e) => e.open)).toEqual([true])
    log.run.resumed({ by: 'person' })
    expect((await adviceOf(runId)).map((e) => e.open)).toEqual([false])
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    askPerson(log, 'question-b')
    advisor.advice.notAsked({ ...of, key: 'question-b', reason: 'daily_limit' })
    expect((await adviceOf(runId)).map((e) => [e.key, e.open])).toEqual([
      ['question-a', false],
      ['question-b', true]
    ])
    log.run.resumed({ by: 'person' })
    log.run.paused({ round: 1, why: 'developer_turn_blocked' })
    expect((await adviceOf(runId)).map((e) => e.open)).toEqual([false, false])
  })

  it('O2: each session is at work between its records', async () => {
    const { runId, advisor, ask, of } = paused()
    advisor.advice.notAsked({ ...of, reason: 'host_paused' })
    expect(await statesOf(runId)).toEqual([['not_started', 'not_started', true]])
    advisor.advice.asked(ask)
    expect(await statesOf(runId)).toEqual([['working', 'not_started', true]])
    advisor.advice.answered({ ...ask, outcome: 'ruling' })
    expect(await statesOf(runId)).toEqual([['done', 'working', true]])
    advisor.advice.checked({ ...ask, outcome: 'wrong' })
    expect(await statesOf(runId)).toEqual([['done', 'done', true]])
  })

  it('O2: a session without its record has no word back once the pause ended or the run is over', async () => {
    const ended = paused()
    ended.advisor.advice.asked(ended.ask)
    ended.log.run.resumed({ by: 'person' })
    expect(await statesOf(ended.runId)).toEqual([['no_word', 'not_started', false]])
    ended.advisor.advice.answered({ ...ended.ask, outcome: 'ruling' })
    expect(await statesOf(ended.runId)).toEqual([['done', 'no_word', false]])

    const gone = paused()
    gone.advisor.advice.asked(gone.ask)
    gone.advisor.advice.answered({ ...gone.ask, outcome: 'ruling' })
    gone.log.run.exited({ kind: 'paused' })
    expect(await statesOf(gone.runId)).toEqual([['done', 'working', true]])
    gone.log.run.exited({ kind: 'error', errorType: 'crash' })
    expect(await statesOf(gone.runId)).toEqual([['done', 'no_word', true]])

    const merged = paused()
    merged.advisor.advice.asked(merged.ask)
    merged.log.change.merged({ when: Date.now() + MIN, by: 'someone' })
    expect((await readRun(merged.runId)).tasks[0]?.rounds[0]?.advice?.[0]).toMatchObject({
      open: false,
      advisor: { state: 'no_word' }
    })
  })

  it("O2: another run's end, a session's own included, leaves a session at work", async () => {
    const { task, runId, advisor, ask } = paused()
    advisor.advice.asked(ask)
    const other = openLog(`other-${task}`, task)
    other.run.started({ process: 'claude-code', seats: [] })
    other.run.exited({ kind: 'error', errorType: 'crash' })
    other.run.ended({ outcome: 'stopped' })
    const asked = await recordsOf(runId, T0)
    const others = (await recordsOf(`other-${task}`, T0 + MIN)).filter((e) => e.record.name !== E.runStarted)
    expect(others.length).toBeGreaterThan(1)
    const end = others.map((e, i) => ({ ...e, position: asked.length + i + 1 }))
    const picture = reduceAllRecords(emptyPicture(), [...asked, ...end])
    expect(only(picture).rounds[0]?.advice?.[0]?.advisor.state).toBe('working')
  })

  it('O2: a question asked after its pause ended has no word back', async () => {
    const { runId, log, advisor, ask } = paused()
    log.run.resumed({ by: 'person' })
    advisor.advice.asked(ask)
    expect(await statesOf(runId)).toEqual([['no_word', 'not_started', false]])
  })

  it('O1: a negative figure reads as not recorded', async () => {
    const { runId, advisor, ask } = paused()
    advisor.advice.asked(ask)
    advisor.advice.answered({ ...ask, ...turnFigures, outcome: 'person' })
    const events = (await recordsOf(runId)).map((e) =>
      e.record.name === E.adviceAnswered
        ? { ...e, record: { ...e.record, attributes: { ...e.record.attributes, [A.adviceInputTokens]: -1 } } }
        : e
    )
    const [entry] = only(reduceAllRecords(emptyPicture(), events)).rounds[0]?.advice ?? []
    expect(entry?.advisor).toMatchObject({ inputTokens: null, outputTokens: 20 })
  })

  it('O3: a waiting, a silent and a merged task are the same with and without the records', async () => {
    const waiting = paused()
    tasks += 1
    const quiet = tasks
    const silent = startRun(quiet)
    silent.log.round.started({ number: 1 })
    turn(silent.log, 'developer', 1, 'open')
    const merged = paused()
    merged.log.change.merged({ when: T0 + MIN, by: 'someone' })
    for (const run of [
      waiting,
      { runId: silent.runId, advisor: silent.log, of: { issue: quiet, round: 1, key: 'question-a' } },
      merged
    ]) {
      const ask = { ...run.of, adviceId: 'advice-1' }
      run.advisor.advice.notAsked({ ...run.of, reason: 'switched_off' })
      run.advisor.advice.asked(ask)
      run.advisor.advice.answered({ ...ask, ...turnFigures, outcome: 'ruling' })
      run.advisor.advice.checked({ ...ask, ...turnFigures, outcome: 'holds' })
      run.advisor.advice.decided({ ...ask, decision: 'accepted', by: 'someone' })
      const events = await recordsOf(run.runId)
      const facts = (picture: Picture) => {
        const task = only(tick(picture, T0 + 20 * MIN).picture)
        const { state, reason, attentionSince, waitedMs, lastSign, tokens, nowLine, command } = task
        const rounds = task.rounds.map(({ advice: _, ...round }) => round)
        const wait = task.signals.wait
        return { state, reason, attentionSince, waitedMs, lastSign, tokens, nowLine, command, wait, rounds }
      }
      const without = events.filter((e) => !e.record.name.startsWith('vinaya.advice.'))
      expect(without.length).toBe(events.length - 5)
      expect(facts(reduceAllRecords(emptyPicture(), events))).toEqual(facts(reduceAllRecords(emptyPicture(), without)))
    }
  })

  it('O3: a record of the Advisor starts no task and no round', async () => {
    const { runId, advisor, ask } = paused()
    advisor.advice.asked({ ...ask, round: 4 })
    expect(only(await readRun(runId)).rounds.map((r) => [r.n, r.advice])).toEqual([[1, undefined]])
    const events = (await recordsOf(runId)).filter((e) => e.record.name.startsWith('vinaya.advice.'))
    expect(reduceAllRecords(emptyPicture(), events).tasks).toEqual([])
  })

  it('O4: the story has one line for each record, and free text is in none', async () => {
    const { runId, advisor, ask, of } = paused()
    const before = only(await readRun(runId)).feed.length
    advisor.advice.notAsked({ ...of, reason: 'switched_off' })
    advisor.advice.asked(ask)
    advisor.advice.answered({ ...ask, outcome: 'refused', reason: 'uncited' })
    advisor.advice.checked({ ...ask, outcome: 'unchecked', reason: 'interrupted' })
    advisor.advice.decided({ ...ask, decision: 'dismissed', by: 'SENTINEL-NAME' })
    expect(
      only(await readRun(runId))
        .feed.slice(before)
        .map((line) => line.text)
    ).toEqual([
      'The Advisor was not asked about a pause (switched_off).',
      'The Advisor was asked about a pause.',
      'The Advisor refused to answer (uncited).',
      "The Advisor's answer was left unchecked (interrupted).",
      "The Advisor's advice was dismissed."
    ])

    const secret = 'secret_words_of_a_session'
    const events = (await recordsOf(runId)).map((e) =>
      e.record.attributes[A.reason] === undefined || !e.record.name.startsWith('vinaya.advice.')
        ? e
        : { ...e, record: { ...e.record, attributes: { ...e.record.attributes, [A.reason]: secret } } }
    )
    const task = only(reduceAllRecords(emptyPicture(), events))
    const shown = [...task.feed.map((l) => l.text), ...task.terminal.map((l) => l.words)].join('\n')
    expect(shown).toContain('The Advisor refused to answer.')
    expect(shown).not.toContain(secret)
    expect(task.rounds[0]?.advice?.[0]?.advisor.reason).toBe('unknown')
  })
})

describe('the record reading — a refused start', () => {
  /** What one refused command writes, on a trace of its own: the refusal under its task, then its own end with none. */
  async function refusedStart(task: number, kind = 'task_not_ready', startAt = T0): Promise<RecordEvent[]> {
    runCounter += 1
    const runId = `refused-${task}-${runCounter}`
    const start = openLog(runId, task)
    start.command.completed({ action: 'task_start', target: `issue:${task}`, result: 'refused', errorType: kind })
    await start.shutdown()
    const end = openLog(runId, null)
    end.command.completed({ action: 'cli_command', target: 'task run', result: 'refused', errorType: '2' })
    await end.shutdown()
    // Two writers of one millisecond are read in either order: put them back in the order written.
    const written = await recordsOf(runId, startAt)
    const events = ['task_start', 'cli_command'].map((action, i) => {
      const event = written.find((e) => e.record.attributes[A.action] === action) as RecordEvent
      return { ...event, position: i + 1, receivedAt: startAt + i }
    })
    expect(events.map((e) => [e.record.traceId, e.record.attributes[A.workRef]])).toEqual([
      [written[0]?.record.traceId, String(task)],
      [written[0]?.record.traceId, undefined]
    ])
    return events
  }

  /** The events read after what the picture has read already. */
  const readOn = (picture: Picture, events: RecordEvent[]): Picture =>
    reduceAllRecords(
      picture,
      events.map((event, i) => ({ ...event, position: (picture.readThrough ?? 0) + 1 + i }))
    )
  const fromNothing = () => tick(emptyPicture(), T0).picture
  const row = ({ terminal: _terminal, terminalTestRuns: _runs, terminalMemory: _memory, ...rest }: TaskPicture) => rest

  it('needs a look at once and however long it is silent, and a person acts', async () => {
    const picture = readOn(fromNothing(), await refusedStart(960))
    const later = tick(picture, T0 + 60 * MIN).picture
    for (const task of [only(picture), only(later)]) {
      expect(task).toMatchObject({
        state: 'needs_a_look',
        amber: false,
        whoActs: 'the Principal',
        command: null,
        decision: null,
        attentionSince: T0,
        lastSign: T0,
        loopIds: [],
        nowLine: "The start was refused because the task's plan is not ready to start."
      })
    }
    expect(picture.loops).toEqual({})
  })

  it('says in plain words why, for every kind a start records', async () => {
    expect(Object.keys(reading.START_REFUSAL_WORDS).sort()).toEqual([...START_REFUSAL_KINDS].sort())
    const lines = new Set<string>()
    for (const kind of START_REFUSAL_KINDS) {
      const { nowLine } = only(readOn(fromNothing(), await refusedStart(961, kind)))
      expect(nowLine).toBe(`The start was refused ${reading.START_REFUSAL_WORDS[kind]}.`)
      if (kind !== 'other') expect(nowLine).not.toContain(kind)
      expect(nowLine).not.toContain('Stopped:')
      lines.add(nowLine)
    }
    expect(lines.size).toBe(START_REFUSAL_KINDS.length)
  })

  it('gives the reason of the newest of two refusals, and reads an unknown kind as other', async () => {
    const older = await refusedStart(962, 'task_held')
    const newer = await refusedStart(962, 'host_paused')
    const line = `The start was refused ${reading.START_REFUSAL_WORDS.host_paused}.`
    expect(only(readOn(readOn(fromNothing(), older), newer)).nowLine).toBe(line)
    expect(only(readOn(readOn(fromNothing(), newer), older)).nowLine).toBe(line)
    const unknown = only(readOn(fromNothing(), await refusedStart(962, 'a_kind_of_later')))
    expect(unknown.nowLine).toBe(`The start was refused ${reading.START_REFUSAL_WORDS.other}.`)
  })

  it('reads the row of a task that then starts as that of any started task', async () => {
    const refused = readOn(fromNothing(), await refusedStart(963))
    const { runId } = startRun(963)
    const task = only(readOn(refused, await recordsOf(runId, T0 + 5 * MIN)))
    expect(task).toMatchObject({ state: 'running', reason: null, waitedMs: 0, attentionSince: null })
    expect(task.loopIds).toHaveLength(1)
    expect(task.signals).not.toHaveProperty('start')
    const text = [task.nowLine, ...task.feed.map((entry) => entry.text)].join(' ')
    expect(text).not.toContain('refused')
  })

  it('drops the refusal at the record of a start that went on', async () => {
    const refused = readOn(fromNothing(), await refusedStart(964))
    const runId = `went-on-${++runCounter}`
    const log = openLog(runId, 964)
    log.command.completed({ action: 'task_start', target: 'issue:964', result: 'ok' })
    await log.shutdown()
    const task = only(readOn(refused, await recordsOf(runId, T0 + MIN)))
    expect(task).toMatchObject({ state: 'running', reason: null, waitedMs: 0, nowLine: STARTING })
  })

  it.each(['running', 'needs_you', 'presumed_dead'] as const)(
    'changes nothing in the row of a %s task',
    async (state) => {
      const { runId, log } = startRun(965)
      log.round.started({ number: 1 })
      if (state === 'needs_you') log.run.paused({ round: 1, why: 'developer_turn_needs_ruling' })
      let picture = readOn(fromNothing(), await recordsOf(runId))
      const now = state === 'presumed_dead' ? T0 + 60 * MIN : T0 + MIN
      picture = tick(picture, now).picture
      const before = only(picture)
      expect(before.state).toBe(state)
      const after = readOn(picture, await refusedStart(965, 'task_running', now))
      expect(row(only(after))).toEqual(row(before))
      expect(after.loops).toEqual(picture.loops)
      expect(only(tick(after, now).picture).state).toBe(state)
    }
  )

  it('puts a task held only for an agent session on the board as refused', async () => {
    const runId = `refused-chat-${++runCounter}`
    const chat = connect({
      runId,
      repository: 'acme/widgets',
      repoRoot,
      runtimeDir: join(logRoot, 'runtime'),
      destination: { folder: join(logRoot, 'logs') },
      workRef: '966',
      processName: 'claude-code',
      onError: (error) => writeErrors.push(error)
    })
    chat.run.started({ process: 'claude-code' })
    await chat.shutdown()
    const held = readOn(fromNothing(), await recordsOf(runId))
    expect(held.tasks).toEqual([])
    const picture = readOn(held, await refusedStart(966))
    expect(only(picture).state).toBe('needs_a_look')
    expect(picture.held).toBeUndefined()
    expect(Object.values(picture.loops)).toEqual([966])
  })

  it('leaves off the board a task held only for its merge, and one that has left', async () => {
    const runId = `refused-merged-${++runCounter}`
    const log = openLog(runId, 967)
    log.change.merged({ when: T0 })
    await log.shutdown()
    const held = readOn(fromNothing(), await recordsOf(runId))
    const after = readOn(held, await refusedStart(967))
    expect(after.tasks).toEqual([])
    expect(row(after.held?.['967'] as TaskPicture)).toEqual(row(held.held?.['967'] as TaskPicture))

    const run = startRun(968)
    run.log.change.merged({ when: T0 })
    const merged = readOn(fromNothing(), await recordsOf(run.runId))
    const left = tick(merged, T0 + CHANGE_LEAVES_AFTER_MS).picture
    expect(readOn(left, await refusedStart(968)).tasks).toEqual([])
  })
})

const STARTING = 'Starting. Its first round begins soon.'
const FAILED = 'The start failed before the first round.'

describe('the record reading — a start that went on', () => {
  const fromNothing = () => tick(emptyPicture(), T0).picture
  const readOn = (picture: Picture, events: RecordEvent[]): Picture =>
    reduceAllRecords(
      picture,
      events.map((event, i) => ({ ...event, position: (picture.readThrough ?? 0) + 1 + i }))
    )

  /** The record of one start that went on, and of its command's failed end on the same trace, which names no task. */
  async function startedCommand(task: number, at = T0) {
    const runId = `start-${task}-${++runCounter}`
    const start = openLog(runId, task)
    start.command.completed({ action: 'task_start', target: `issue:${task}`, result: 'ok' })
    await start.shutdown()
    const end = openLog(runId, null)
    end.command.completed({ action: 'cli_command', target: 'task run', result: 'error', errorType: '1' })
    await end.shutdown()
    const written = await recordsOf(runId, at)
    const of = (action: string) => written.find((e) => e.record.attributes[A.action] === action) as RecordEvent
    const started = { ...of('task_start'), receivedAt: at }
    const failed = { ...of('cli_command'), receivedAt: at + 1000 }
    expect(failed.record.traceId).toBe(started.record.traceId)
    expect(failed.record.attributes[A.workRef]).toBeUndefined()
    return { runId, started, failed }
  }

  it('says that the task is starting, and presumes it dead only after the usual silence', async () => {
    const { started } = await startedCommand(1100)
    const picture = readOn(fromNothing(), [started])
    expect(only(picture)).toMatchObject({ state: 'running', amber: false, reason: null, nowLine: STARTING })
    const later = only(tick(picture, T0 + 11 * MIN).picture)
    expect(later.state).toBe('presumed_dead')
  })

  it('reads as any running task once the run writes', async () => {
    const { started } = await startedCommand(1101)
    const run = startRun(1101)
    run.log.round.started({ number: 1 })
    const records = await recordsOf(run.runId, T0 + MIN)
    const after = only(readOn(readOn(fromNothing(), [started]), records))
    expect(after.nowLine).toBe(only(readOn(fromNothing(), records)).nowLine)
    expect(after.nowLine).not.toBe(STARTING)
    expect(after.signals).not.toHaveProperty('start')
  })

  it('needs a look at once and for good when its command fails, until a new start', async () => {
    const { started, failed } = await startedCommand(1102)
    const picture = readOn(fromNothing(), [started, failed])
    for (const task of [only(picture), only(tick(picture, T0 + 60 * MIN).picture)]) {
      expect(task).toMatchObject({
        state: 'needs_a_look',
        reason: 'the start failed before the first round',
        nowLine: FAILED,
        whoActs: 'the Principal',
        command: null,
        decision: null
      })
    }
    const again = await startedCommand(1102, T0 + 5 * MIN)
    const restarted = only(readOn(picture, [again.started]))
    expect(restarted).toMatchObject({ state: 'running', nowLine: STARTING, waitedMs: 0, attentionSince: null })
  })

  it('changes nothing when the command of a run that worked ends with an error', async () => {
    const { runId, started, failed } = await startedCommand(1103)
    const leg = openLog(runId, 1103)
    leg.run.started({ process: 'vinaya-strict', work: { title: 'Task 1103' } })
    leg.round.started({ number: 1 })
    await leg.shutdown()
    const run = (await recordsOf(runId, T0)).filter((e) => e.record.attributes[A.action] === undefined)
    const worked = only(readOn(fromNothing(), [started, ...run]))
    const after = only(readOn(readOn(fromNothing(), [started, ...run]), [failed]))
    expect(after).toMatchObject({ state: worked.state, nowLine: worked.nowLine, reason: worked.reason })
    expect(after.state).toBe('running')
  })

  it('keeps a starting row when a second start is refused, and takes the refusal over a failed one', async () => {
    const { started, failed } = await startedCommand(1104)
    const runId = `refused-1104-${++runCounter}`
    const log = openLog(runId, 1104)
    log.command.completed({ action: 'task_start', target: 'issue:1104', result: 'refused', errorType: 'task_held' })
    await log.shutdown()
    const refused = await recordsOf(runId, T0 + MIN)
    expect(only(readOn(readOn(fromNothing(), [started]), refused)).nowLine).toBe(STARTING)
    expect(only(readOn(readOn(fromNothing(), [started, failed]), refused)).nowLine).toBe(
      `The start was refused ${reading.START_REFUSAL_WORDS.task_held}.`
    )
  })
})

describe('the record reading — the end of a process that still writes', () => {
  const stopped = async (task: number) => {
    const { runId, log } = startRun(task)
    log.round.started({ number: 1 })
    log.run.exited({ kind: 'signal' })
    log.run.retried({ failed: 'forge', tries: 2, recovered: false })
    await log.shutdown()
    return { runId, picture: reduceAllRecords(tick(emptyPicture(), T0).picture, await recordsOf(runId)) }
  }

  it('names the stop, however long the task is silent', async () => {
    const { picture } = await stopped(1110)
    for (const task of [only(picture), only(tick(picture, T0 + 60 * MIN).picture)]) {
      expect(task).toMatchObject({ state: 'needs_a_look', nowLine: 'The driver was stopped by a signal.' })
    }
  })

  it('reads a new process of the same run that goes on as running', async () => {
    const { runId, picture } = await stopped(1111)
    const leg = openLog(runId, 1111)
    leg.round.started({ number: 2 })
    await leg.shutdown()
    const seen = new Set<string>()
    const all = await recordsOf(runId)
    const legWriter = all.find((e) => e.record.attributes[A.roundNumber] === 2)?.record.writerId
    for (const e of all) if (e.record.writerId === legWriter) seen.add(e.record.name)
    const next = reduceAllRecords(
      picture,
      all
        .filter((e) => e.record.writerId === legWriter)
        .map((e, i) => ({ ...e, position: (picture.readThrough ?? 0) + 1 + i, receivedAt: T0 + MIN }))
    )
    expect(seen.size).toBeGreaterThan(0)
    expect(only(next).state).toBe('running')
  })
})
