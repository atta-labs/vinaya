import { describe, expect, test } from 'bun:test'
import {
  type FeedLine,
  PULL_REQUEST_STATES,
  type ReviewerVerdict,
  type RoundPicture,
  SEAT_STATES,
  TASK_STATES,
  type TaskPicture
} from '@harness/workflow/tools/mission-control/picture.ts'
import { emptyRecordMemory } from '@harness/workflow/tools/record-lines.ts'
import {
  ADVICE_PER_ROUND_MAX,
  parseServerMessage,
  parseTerminalPage,
  PULL_REQUEST_STATE_NAMES,
  REVIEWER_ROLES_MAX,
  SEAT_STATE_NAMES,
  ROUND_LIMIT_MAX,
  SEATS_PER_ROUND_MAX,
  STORY_ID_PATTERN,
  STORY_PER_TASK_MAX,
  TASK_STATE_NAMES,
  TERMINAL_PAGE_MAX,
  TEXT_MAX
} from '../../lib/mission-control/protocol.ts'
import type { RepositorySnapshot } from './picture-service.ts'
import { repositoryView, storyId, taskView, terminalPage } from './projection.ts'

export const SENTINELS = {
  finding: 'SENTINEL-FINDING-TEXT-9f3',
  reasoning: 'SENTINEL-REASONING-71c',
  path: '/Users/secret-person/SENTINEL-PATH',
  header: 'Bearer SENTINEL-CREDENTIAL-HEADER',
  secret: 'SENTINEL-BOOTSTRAP-SECRET-u8q',
  runId: 'run-SENTINEL-RUN-ID:42',
  feed: 'SENTINEL-FEED-LINE',
  stepTarget: 'bun test SENTINEL-STEP-TARGET.ts'
}

/** Machine is a deliberately permitted display field, so it is not a sentinel: its own test asserts it. */
const MACHINE = 'build-box-3'
const PR_URL = 'https://example.com/acme/widgets/pull/12'

export function internalTask(over: Partial<TaskPicture> = {}): TaskPicture {
  return {
    task: 7,
    title: 'A task',
    state: 'running',
    amber: false,
    reason: null,
    decision: null,
    rounds: [
      {
        n: 1,
        startedAt: 10,
        endedAt: null,
        wallMs: null,
        outcome: null,
        checksGreen: true,
        agents: { developer: 'working' },
        seats: [
          { seat: 'developer', state: 'working' },
          { seat: 'code-reviewer', state: 'not_started' },
          { seat: 'accessibility', state: 'no_word' }
        ],
        confidence: { value: 80, unavailable: false, extraTurnSpent: false },
        reviewers: [
          {
            role: 'code-reviewer',
            outcome: 'changes_requested',
            blocking: 1,
            findings: { blocking: 1, nonBlocking: 0, unclassified: 0, severities: { high: 1 } },
            shared: false
          }
        ],
        findings: { blocking: 1, nonBlocking: 2, unclassified: 0, severities: { high: 1 } }
      }
    ],
    pr: 12,
    prUrl: PR_URL,
    prState: 'in_review',
    prStateSince: null,
    nowLine: 'Round 1 is running',
    lastSign: 1234,
    whoActs: 'the loop',
    command: null,
    attentionSince: null,
    feed: [
      {
        id: SENTINELS.runId,
        position: 1,
        at: 1,
        kind: 'information',
        text: 'Round 1 started.',
        personNeeded: false,
        command: null
      }
    ],
    tokens: { developer: { input: 5, output: 6, unknownTurns: 0 } },
    model: 'opus',
    models: { developer: 'opus' },
    machine: MACHINE,
    reviewerRoles: ['code-reviewer'],
    runSeats: ['developer', 'code-reviewer'],
    loopIds: ['loop-1'],
    signals: { pause: null, handoff: null, stop: null, endedReady: false, exit: null, wait: null, change: null },
    gateReads: {
      '1': {
        findings: [{ text: SENTINELS.finding, reasoning: SENTINELS.reasoning, file: SENTINELS.path }],
        authorization: SENTINELS.header,
        token: SENTINELS.secret
      }
    },
    terminal: [
      {
        n: 1,
        recordName: 'vinaya.step',
        position: 31,
        at: 1,
        mark: 'failed',
        seat: 'Developer',
        round: 1,
        words: `Failed running ${SENTINELS.stepTarget} after 1.0s`,
        detail: SENTINELS.stepTarget
      }
    ],
    terminalLeftOut: 0,
    terminalMemory: emptyRecordMemory(),
    terminalStage: null,
    ...over
  }
}

export function snapshotOf(tasks: TaskPicture[], over: Partial<RepositorySnapshot> = {}): RepositorySnapshot {
  return {
    repository: SENTINELS.path,
    remote: 'acme/widgets',
    sourceKind: 'server',
    status: { live: true, connection: 'live', reason: null },
    coverage: { startPosition: SENTINELS.secret, complete: true, limits: [] },
    picture: { now: 1, readThrough: 5, skipped: 0, repeated: 0, tasks, loops: { 'loop-1': 7 } },
    partialTasks: [],
    diagnostics: { applied: 1, duplicates: 0, unreadable: 0, identities: 1, sequence: 1 },
    ...over
  }
}

describe('projection', () => {
  test('carries work fields and lists the recorded paths the Issue source classifier accepts', () => {
    const sources = [
      'docs/What changed?.md',
      'docs/Windows\\Linux.md',
      '~release-notes.md',
      'release:notes.md',
      'https://example.com/docs?show_signature=1'
    ]
    const fields = {
      trackerUrl: 'https://example.com/issues/7?show_signature=1',
      tracker: 'github',
      group: 'board',
      milestone: 'Brain',
      sources
    }
    const task = taskView(
      internalTask({ ...fields, sources: [...sources, '/etc/passwd', '../secret.md', 'file:///etc/passwd'] })
    )
    expect(task).toMatchObject(fields)
    const frame = { v: 1, type: 'task', generation: 1, repository: 'repo', task } as const
    expect(parseServerMessage(JSON.stringify(frame))).toEqual(frame)
    expect(taskView(internalTask())).toMatchObject({
      trackerUrl: null,
      tracker: null,
      group: null,
      milestone: null,
      sources: []
    })
  })

  test.each([
    'javascript:void(0)',
    'file:///etc/passwd',
    'issues/7',
    'https://reader@example.com/issues/7',
    'https://:password@example.com/issues/7'
  ])('omits a tracker link for %s', (trackerUrl) => {
    expect(taskView(internalTask({ trackerUrl })).trackerUrl).toBeNull()
  })

  test('the advice entries cross the wire bounded, and a frame with or without them is read', () => {
    const session = {
      state: 'done' as const,
      agent: 'claude',
      model: 'opus',
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      inputTokens: null,
      outputTokens: 3,
      cacheReadInputTokens: null,
      outcome: 'ruling',
      reason: null
    }
    const entries = Array.from({ length: ADVICE_PER_ROUND_MAX + 3 }, (_, n) => ({
      key: SENTINELS.runId,
      adviceId: SENTINELS.secret,
      asked: true,
      reason: null,
      open: n === ADVICE_PER_ROUND_MAX + 2,
      advisor: session,
      checker: { ...session, state: 'working' as const, endedAt: null, outcome: null },
      decision: { decision: 'accepted', at: n },
      answered: true,
      checked: false,
      pauseEnded: false,
      runOver: false
    }))
    const base = internalTask()
    const view = taskView(internalTask({ rounds: base.rounds.map((round) => ({ ...round, advice: entries })) }))
    const sent = view.rounds[0]?.advice ?? []
    expect(sent).toHaveLength(ADVICE_PER_ROUND_MAX)
    expect(sent.map((e) => e.open).lastIndexOf(true)).toBe(ADVICE_PER_ROUND_MAX - 1)
    expect(sent.filter((e) => e.open)).toHaveLength(1)
    expect(JSON.stringify(view)).not.toContain('SENTINEL')
    const frame = { v: 1, type: 'task', generation: 1, repository: 'repo', task: view } as const
    expect(parseServerMessage(JSON.stringify(frame))).toEqual(frame)
    const older = { ...frame, task: taskView(base) }
    expect(older.task.rounds[0]).not.toHaveProperty('advice')
    expect(parseServerMessage(JSON.stringify(older))).toEqual(older)
    const over = { ...view, rounds: [{ ...view.rounds[0], advice: [...sent, sent[0]] }] }
    expect(parseServerMessage(JSON.stringify({ ...frame, task: over }))).toBeNull()
  })

  test("a seat's turns cross the wire, bounded, and a frame without them is still read", () => {
    const base = internalTask()
    const turns = Array.from({ length: 30 }, (_, n) => ({ state: 'done' as const, startedAt: n, endedAt: n + 1 }))
    const task = internalTask({
      rounds: base.rounds.map((round) => ({ ...round, seats: [{ seat: 'developer', state: 'done', turns }] }))
    })
    const view = taskView(task)
    expect(view.rounds[0]?.seats[0]?.turns).toEqual(turns.slice(-20))
    const frame = { v: 1, type: 'task', generation: 1, repository: 'repo', task: view } as const
    expect(parseServerMessage(JSON.stringify(frame))).toEqual(frame)
    const older = { ...frame, task: taskView(base) }
    expect(parseServerMessage(JSON.stringify(older))).toEqual(older)
    const long = { ...view, rounds: view.rounds.map((r) => ({ ...r, seats: [{ ...r.seats[0], turns }] })) }
    expect(parseServerMessage(JSON.stringify({ ...frame, task: long }))).toBeNull()
  })

  test('a task carries presentation fields and no sentinel from any internal field', () => {
    const wire = JSON.stringify(taskView(internalTask()))
    for (const sentinel of Object.values(SENTINELS)) expect(wire).not.toContain(sentinel)
    expect(wire).not.toContain('gateReads')
    expect(wire).not.toContain('feed')
    expect(wire).not.toContain('loopIds')
    expect(wire).not.toContain('signals')
  })

  test('the live task picture carries no terminal line and no step target; only the terminal page does', () => {
    const task = internalTask()
    const live = JSON.stringify(repositoryView('acme/widgets', snapshotOf([task])))
    expect(live).not.toContain('SENTINEL-STEP-TARGET')
    expect(live).not.toContain('terminal')
    const message = parseServerMessage(
      JSON.stringify({ v: 1, type: 'task', generation: 1, repository: 'acme/widgets', task: taskView(task) })
    )
    expect(JSON.stringify(message)).not.toContain('SENTINEL-STEP-TARGET')
    const page = terminalPage(task, 0, SENTINELS.path)
    expect(page.lines[0]).toEqual({
      n: 1,
      recordName: 'vinaya.step',
      position: 31,
      at: 1,
      mark: 'failed',
      seat: 'Developer',
      round: 1,
      words: `Failed running ${SENTINELS.stepTarget} after 1.0s`,
      detail: SENTINELS.stepTarget
    })
  })

  test('a terminal line is cut at 500 characters and the repository folder is taken out of it', () => {
    const long = `Reading ${SENTINELS.path}/src/${'a'.repeat(TEXT_MAX * 2)}.ts`
    const task = internalTask({
      terminal: [
        {
          n: 1,
          recordName: 'vinaya.step.started',
          position: 3,
          at: 1,
          mark: 'working',
          seat: 'Developer',
          round: null,
          words: long,
          detail: null
        }
      ]
    })
    const line = terminalPage(task, 0, SENTINELS.path).lines[0]
    expect(line?.words.length).toBe(TEXT_MAX)
    expect(line?.words.startsWith('Reading src/aaa')).toBe(true)
    expect(JSON.stringify(line)).not.toContain(SENTINELS.path)
  })

  test('terminal pages interleave stage steps and records across cursors and preserve an empty record name', () => {
    const task = internalTask()
    const end = TERMINAL_PAGE_MAX + 1
    task.terminalStageRanges = [
      { first: 2, last: end, stage: { stage: 'review', round: 1, at: 1_000, position: 31, reported: end - 1 } }
    ]
    task.terminal.push({ ...task.terminal[0]!, n: end + 1, position: 32, recordName: '' })
    const first = terminalPage(task, 0, SENTINELS.path)
    expect(first.lines).toHaveLength(TERMINAL_PAGE_MAX)
    expect(first.lines[1]).toMatchObject({ n: 2, position: 31, words: 'Still in review (round 1) after 5m' })
    expect(first).toMatchObject({ next: TERMINAL_PAGE_MAX, more: true, leftOut: 0 })
    const last = terminalPage(task, first.next, SENTINELS.path)
    expect(last.lines.map(({ n, recordName }) => ({ n, recordName }))).toEqual([
      { n: end, recordName: 'vinaya.run.stage_changed' },
      { n: end + 1, recordName: '' }
    ])
    expect(last).toMatchObject({ next: end + 1, more: false })
    expect(parseTerminalPage(JSON.stringify(last))).toEqual(last)
  })

  test('a terminal page carries the running test count, and none for a task that is not running', () => {
    const terminalTestRuns = [{ key: 'run', trace: 'trace', done: 3, total: 9, failed: 1 }]
    const page = terminalPage(internalTask({ terminalTestRuns, state: 'running' }), 0, SENTINELS.path)
    expect(page.tests).toEqual({ done: 3, total: 9, failed: 1 })
    expect(parseTerminalPage(JSON.stringify(page))).toEqual(page)
    const dead = internalTask({ terminalTestRuns, state: 'presumed_dead' })
    expect(terminalPage(dead, 0, SENTINELS.path).tests).toBeUndefined()
  })

  test('a task keeps the fields the board and detail need', () => {
    const view = taskView(internalTask())
    expect(view).toMatchObject({ task: 7, state: 'running', pr: 12, prUrl: PR_URL, model: 'opus', whoActs: 'the loop' })
    expect(taskView(internalTask({ prUrl: null })).prUrl).toBeNull()
    expect(taskView(internalTask({ prUrl: 'https://user:secret@example.com/pull/12' })).prUrl).toBeNull()
    expect(view.rounds[0]).toMatchObject({ n: 1, confidence: 80, checksGreen: true })
    expect(view.rounds[0]?.findings).toEqual({ blocking: 1, nonBlocking: 2, unclassified: 0, severities: { high: 1 } })
    expect(view.rounds[0]?.reviewers[0]).toEqual({
      role: 'code-reviewer',
      outcome: 'changes_requested',
      blocking: 1,
      findings: { blocking: 1, nonBlocking: 0, unclassified: 0, severities: { high: 1 } },
      shared: false
    })
  })

  test('the eight states, the seat names and states and the pull request state are carried', () => {
    for (const state of TASK_STATES) {
      expect(taskView(internalTask({ state })).state).toBe(state)
    }
    expect(TASK_STATE_NAMES).toEqual(TASK_STATES)
    expect(SEAT_STATE_NAMES).toEqual(SEAT_STATES)
    expect(PULL_REQUEST_STATE_NAMES).toEqual(PULL_REQUEST_STATES)
    const view = taskView(internalTask())
    expect(view.prState).toBe('in_review')
    expect(view.rounds[0]?.seats).toEqual([
      { seat: 'developer', state: 'working', startedAt: null, endedAt: null },
      { seat: 'code-reviewer', state: 'not_started', startedAt: null, endedAt: null },
      { seat: 'accessibility', state: 'no_word', startedAt: null, endedAt: null }
    ])
    for (const prState of PULL_REQUEST_STATES) {
      expect(taskView(internalTask({ prState })).prState).toBe(prState)
    }
    expect(taskView(internalTask({ pr: null, prState: null })).prState).toBeNull()
    expect(taskView(internalTask()).prStateSince).toBeNull()
    expect(taskView(internalTask({ prState: 'merged', prStateSince: 5_000 })).prStateSince).toBe(5_000)
  })

  test('a seat name is bounded and the seats of a round are bounded', () => {
    const base = internalTask().rounds[0] as RoundPicture
    const seats = Array.from({ length: SEATS_PER_ROUND_MAX + 4 }, (_, i) => ({
      seat: `s${i}`.padEnd(TEXT_MAX * 2, 'x'),
      state: 'done' as const
    }))
    const view = taskView(internalTask({ rounds: [{ ...base, seats }] }))
    expect(view.rounds[0]?.seats).toHaveLength(SEATS_PER_ROUND_MAX)
    for (const s of view.rounds[0]?.seats ?? []) expect(s.seat.length).toBeLessThanOrEqual(TEXT_MAX)
  })

  test('the protocol check refuses a seat state or a pull request state it does not know', () => {
    const frame = (task: object) =>
      JSON.stringify({ v: 1, type: 'task', generation: 1, repository: 'acme/widgets', task })
    const good = taskView(internalTask({ state: 'merged', prState: 'merged' }))
    expect(parseServerMessage(frame(good))).not.toBeNull()
    expect(parseServerMessage(frame({ ...good, prState: 'abandoned' }))).toBeNull()
    expect(parseServerMessage(frame({ ...good, state: 'archived' }))).toBeNull()
    const badSeat = { ...good, rounds: [{ ...good.rounds[0], seats: [{ seat: 'developer', state: 'sleeping' }] }] }
    expect(parseServerMessage(frame(badSeat))).toBeNull()
  })

  test('the recorded machine and reviewer roles are carried; a missing machine is unknown, never invented', () => {
    expect(taskView(internalTask())).toMatchObject({ machine: MACHINE, reviewerRoles: ['code-reviewer'] })
    expect(taskView(internalTask({ machine: null, reviewerRoles: [] }))).toMatchObject({
      machine: null,
      reviewerRoles: []
    })
  })

  test('own and shared changes-requested verdicts keep their attribution on the wire', () => {
    const base = internalTask().rounds[0] as RoundPicture
    const reviewers: ReviewerVerdict[] = [
      { role: 'code-reviewer', outcome: 'changes_requested', blocking: 1, findings: null, shared: true },
      { role: 'security', outcome: 'changes_requested', blocking: null, findings: null, shared: true },
      {
        role: 'tests',
        outcome: 'changes_requested',
        blocking: 2,
        findings: { blocking: 2, nonBlocking: 0, unclassified: 0, severities: {} },
        shared: false
      }
    ]
    const view = taskView(internalTask({ rounds: [{ ...base, reviewers }] }))
    expect(view.rounds[0]?.reviewers.map((r) => [r.role, r.shared])).toEqual([
      ['code-reviewer', true],
      ['security', true],
      ['tests', false]
    ])
    // The flag is the reading's own; it is never inferred from how many reviewers there are.
    const alone = taskView(internalTask({ rounds: [{ ...base, reviewers: [reviewers[2] as ReviewerVerdict] }] }))
    expect(alone.rounds[0]?.reviewers[0]?.shared).toBe(false)
  })

  test('every payload carries the zone it was read in, and a payload with no zone still parses', () => {
    const view = repositoryView('acme/widgets', snapshotOf([internalTask()]), 'Asia/Bangkok')
    expect(view.timeZone).toBe('Asia/Bangkok')
    expect(view.tasks.every((t) => t.timeZone === 'Asia/Bangkok')).toBe(true)
    const frame = { v: 1 as const, type: 'snapshot' as const, generation: 1, repositories: [view] }
    expect(parseServerMessage(JSON.stringify(frame))).toEqual(frame)
    const bare = { ...view, timeZone: undefined, tasks: view.tasks.map((t) => ({ ...t, timeZone: undefined })) }
    expect(parseServerMessage(JSON.stringify({ ...frame, repositories: [bare] }))).not.toBeNull()
    expect(
      parseServerMessage(JSON.stringify({ ...frame, repositories: [{ ...view, timeZone: 'Not/AZone' }] }))
    ).toBeNull()
    expect(taskView(internalTask()).timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  test('a story lists its entries by recorded time, with untimed entries keeping their arrival place', () => {
    const entry = (id: string, at: number): FeedLine => ({
      id,
      position: null,
      at,
      kind: 'working',
      text: id,
      personNeeded: false,
      command: null
    })
    const story = taskView(
      internalTask({ feed: [entry('c', 300), entry('none', 0), entry('a', 100), entry('b', 200)] })
    ).story
    expect(story.map((s) => s.at)).toEqual([100, null, 200, 300])
    expect(story.map((s) => s.text)).toEqual(['a', 'none', 'b', 'c'])
  })

  test('the attention start is carried as the reading holds it, and unknown stays null', () => {
    expect(taskView(internalTask({ state: 'needs_you', attentionSince: 5000 })).attentionSince).toBe(5000)
    expect(taskView(internalTask({ state: 'needs_you', attentionSince: null })).attentionSince).toBeNull()
    expect(taskView(internalTask({ attentionSince: 0 })).attentionSince).toBeNull()
  })

  test('a story entry carries an opaque, replay-stable identity, its time, kind, text, classification and its own command', () => {
    const feed: FeedLine[] = [
      {
        id: 'run-A:1',
        position: 4,
        at: 111,
        kind: 'blocked',
        text: 'The loop paused for a person: the round limit was reached.',
        personNeeded: true,
        command: null
      },
      {
        id: 'run-A:2',
        position: 9,
        at: 0,
        kind: 'working',
        text: 'The developer is working.',
        personNeeded: false,
        command: 'vinaya pr rule 5 --file <ruling.md>'
      }
    ]
    const first = taskView(internalTask({ feed })).story
    // A reconnect re-projects the same task at other positions: the identity is the source event's, not the position's.
    const again = taskView(
      internalTask({ feed: feed.map((f) => ({ ...f, position: (f.position ?? 0) + 1000 })) })
    ).story
    expect(first.map((s) => s.id)).toEqual(again.map((s) => s.id))
    expect(new Set(first.map((s) => s.id)).size).toBe(2)
    for (const entry of first) expect(entry.id).toMatch(STORY_ID_PATTERN)
    expect(JSON.stringify(first)).not.toContain('run-A')
    expect(first[0]).toMatchObject({ at: 111, kind: 'blocked', personNeeded: true, command: null })
    expect(first[1]).toMatchObject({ at: null, personNeeded: false, command: 'vinaya pr rule 5 --file <ruling.md>' })
    expect(Object.keys(first[0] as object).sort()).toEqual([
      'at',
      'command',
      'id',
      'kind',
      'lengthMs',
      'personNeeded',
      'text'
    ])
  })

  test('the story is bounded to the newest entries and every text is bounded', () => {
    const feed: FeedLine[] = Array.from({ length: STORY_PER_TASK_MAX + 7 }, (_, i) => ({
      id: `e${i}`,
      position: i + 1,
      at: i + 1,
      kind: 'information',
      text: 'x'.repeat(TEXT_MAX * 2),
      personNeeded: false,
      command: 'c'.repeat(TEXT_MAX * 2)
    }))
    const story = taskView(internalTask({ feed })).story
    expect(story).toHaveLength(STORY_PER_TASK_MAX)
    expect(story.at(-1)?.id).toBe(storyId(`e${STORY_PER_TASK_MAX + 6}`))
    for (const s of story) {
      expect(s.text.length).toBeLessThanOrEqual(TEXT_MAX)
      expect((s.command ?? '').length).toBeLessThanOrEqual(TEXT_MAX)
    }
    const roles = Array.from({ length: REVIEWER_ROLES_MAX + 5 }, (_, i) => `role-${i}`)
    expect(taskView(internalTask({ reviewerRoles: roles })).reviewerRoles).toHaveLength(REVIEWER_ROLES_MAX)
  })

  test('the wire shape of a projected task passes the protocol check, so the page and server agree', () => {
    const message = JSON.stringify({
      v: 1,
      type: 'task',
      generation: 1,
      repository: 'acme/widgets',
      task: taskView(internalTask({ state: 'needs_you', attentionSince: 99 }))
    })
    expect(parseServerMessage(message)).not.toBeNull()
  })

  test('a repository is named by an opaque id; its root, start position and diagnostics never appear', () => {
    const wire = JSON.stringify(repositoryView('acme/widgets', snapshotOf([internalTask()])))
    for (const sentinel of Object.values(SENTINELS)) expect(wire).not.toContain(sentinel)
    expect(wire).toContain('"id":"acme/widgets"')
    expect(wire).toContain('acme/widgets')
    expect(wire).not.toContain('diagnostics')
  })

  test('the repository view carries no branch, and a frame without one is accepted', () => {
    const view = repositoryView('acme/widgets', snapshotOf([]))
    expect('branch' in view).toBe(false)
    const frame = JSON.stringify({ v: 1, type: 'snapshot', generation: 1, repositories: [view] })
    expect(parseServerMessage(frame)).not.toBeNull()
  })

  test('the status sent to the page keeps that the Log holds no task yet, and a frame without it is accepted', () => {
    const frameOf = (view: ReturnType<typeof repositoryView>) =>
      parseServerMessage(JSON.stringify({ v: 1, type: 'snapshot', generation: 1, repositories: [view] }))
    const marked = repositoryView(
      'acme/widgets',
      snapshotOf([], { status: { live: true, connection: 'live', reason: null, holdsNoTask: true } })
    )
    expect(marked.status.holdsNoTask).toBe(true)
    const read = frameOf(marked)
    expect(read?.type === 'snapshot' && read.repositories[0]?.status.holdsNoTask).toBe(true)

    const unmarked = repositoryView('acme/widgets', snapshotOf([]))
    expect('holdsNoTask' in unmarked.status).toBe(false)
    expect(frameOf(unmarked)).not.toBeNull()
    expect(frameOf({ ...marked, status: { ...marked.status, holdsNoTask: 'yes' as never } })).toBeNull()
  })

  test('coverage limits and connection state are carried so a partial picture is never read as live', () => {
    const view = repositoryView(
      'acme/widgets',
      snapshotOf([], {
        status: { live: false, connection: 'reconnecting', reason: 'the source dropped' },
        coverage: {
          startPosition: null,
          complete: false,
          limits: [{ kind: 'opening-limited', detail: 'started late' }]
        }
      })
    )
    expect(view.status).toEqual({ live: false, connection: 'reconnecting', reason: 'the source dropped' })
    expect(view.coverage.complete).toBe(false)
    expect(view.coverage.limits).toEqual([{ kind: 'opening-limited', detail: 'started late' }])
  })

  test('the run times, ready time, waited total, turn times, round tokens and story lengths are carried; unknown stays null', () => {
    const base = internalTask().rounds[0] as RoundPicture
    const round: RoundPicture = {
      ...base,
      seats: [
        { seat: 'developer', state: 'done', startedAt: 100, endedAt: 900 },
        { seat: 'code-reviewer', state: 'working', startedAt: 950, endedAt: null },
        { seat: 'accessibility', state: 'no_word' }
      ],
      tokens: {
        developer: { input: 5, output: 6, unknownTurns: 0 },
        security: { input: null, output: null, unknownTurns: 2 }
      }
    }
    const feed: FeedLine[] = [
      {
        id: 'a',
        position: 1,
        at: 10,
        kind: 'done',
        text: 'Round 1 ended.',
        personNeeded: false,
        command: null,
        lengthMs: 800
      },
      {
        id: 'b',
        position: 2,
        at: 20,
        kind: 'information',
        text: 'Round 2 started.',
        personNeeded: false,
        command: null
      }
    ]
    const view = taskView(
      internalTask({ startedAt: 50, roundLimit: 5, readyAt: 999, waitedMs: 7_000, rounds: [round], feed })
    )
    expect(view).toMatchObject({ startedAt: 50, roundLimit: 5, readyAt: 999, waitedMs: 7_000 })
    expect(view.rounds[0]?.seats).toEqual([
      { seat: 'developer', state: 'done', startedAt: 100, endedAt: 900 },
      { seat: 'code-reviewer', state: 'working', startedAt: 950, endedAt: null },
      { seat: 'accessibility', state: 'no_word', startedAt: null, endedAt: null }
    ])
    expect(view.rounds[0]?.tokens).toEqual({
      developer: { input: 5, output: 6, unknownTurns: 0 },
      security: { input: null, output: null, unknownTurns: 2 }
    })
    expect(view.story.map((e) => e.lengthMs)).toEqual([800, null])

    expect(taskView(internalTask({ roundLimit: ROUND_LIMIT_MAX + 1 })).roundLimit).toBeNull()
    const unknown = taskView(internalTask())
    expect(unknown).toMatchObject({ startedAt: null, roundLimit: null, readyAt: null, waitedMs: 0 })
    expect(unknown.rounds[0]?.tokens).toEqual({})
    expect(unknown.story.map((e) => e.lengthMs)).toEqual([null])
    const wire = JSON.stringify({ v: 1, type: 'task', generation: 1, repository: 'acme/widgets', task: view })
    expect(parseServerMessage(wire)).not.toBeNull()
  })

  test('long text is bounded', () => {
    const view = taskView(internalTask({ nowLine: 'x'.repeat(TEXT_MAX * 3) }))
    expect(view.nowLine.length).toBeLessThanOrEqual(TEXT_MAX)
  })
})
