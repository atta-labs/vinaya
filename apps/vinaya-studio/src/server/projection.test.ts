import { describe, expect, test } from 'bun:test'
import {
  type FeedLine,
  PULL_REQUEST_STATES,
  type ReviewerVerdict,
  type RoundPicture,
  SEAT_STATES,
  TASK_STATES,
  type TaskPicture
} from '../../../../harness/processes/vinaya-strict/tools/mission-control/picture.ts'
import { emptyRecordMemory } from '@harness/workflow/tools/record-lines.ts'
import {
  parseServerMessage,
  PULL_REQUEST_STATE_NAMES,
  REVIEWER_ROLES_MAX,
  SEAT_STATE_NAMES,
  SEATS_PER_ROUND_MAX,
  STORY_ID_PATTERN,
  STORY_PER_TASK_MAX,
  TASK_STATE_NAMES,
  TEXT_MAX
} from '../lib/mission-control-protocol.ts'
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

export function internalTask(over: Partial<TaskPicture> = {}): TaskPicture {
  return {
    task: 7,
    title: 'A task',
    trackerUrl: null,
    tracker: null,
    group: null,
    milestone: null,
    sources: [],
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
    ...over
  }
}

export function snapshotOf(tasks: TaskPicture[], over: Partial<RepositorySnapshot> = {}): RepositorySnapshot {
  return {
    repository: SENTINELS.path,
    remote: 'acme/widgets',
    branch: 'feature/board',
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
  test('projects the recorded work fields on task frames and validates them on the wire', () => {
    const work = {
      trackerUrl: 'https://tracker.example/tasks/7',
      tracker: 'github',
      group: 'board',
      milestone: 'Studio',
      sources: ['docs/a.md', 'docs/b.md']
    }
    const view = taskView(internalTask(work))
    const frame = { v: 1, type: 'task', generation: 1, repository: 'r1', task: view } as const
    expect(view).toMatchObject(work)
    expect(parseServerMessage(JSON.stringify(frame))).toEqual(frame)
    for (const invalid of [
      { trackerUrl: 42 },
      { tracker: [] },
      { group: false },
      { milestone: {} },
      { sources: [0] }
    ]) {
      expect(parseServerMessage(JSON.stringify({ ...frame, task: { ...view, ...invalid } }))).toBeNull()
    }
  })

  test('keeps every repository-relative document path in order and excludes unsafe source locators', () => {
    const sources = Array.from({ length: 51 }, (_, index) => `docs/source-${index}.md`)
    sources.push('./docs/Design notes.md', 'docs/What changed?.md', 'docs\\notes.md', '.claude/rules/ui-components.md')
    const excluded = [
      '/mnt/work/repo/docs/design.md',
      ' /opt/private/notes.md',
      'C:/private/notes.md',
      'C:private/notes.md',
      '\\\\host\\share\\notes.md',
      '//host/share/notes.md',
      '~/private/notes.md',
      'docs/../../private/notes.md',
      'file:///mnt/private/notes.md',
      'https://example.test/docs/notes.md?credential=private-value'
    ]
    const view = taskView(internalTask({ sources: [...excluded, ...sources] }))
    expect(view.sources).toEqual(sources)
    const frame = { v: 1, type: 'task', generation: 1, repository: 'r1', task: view } as const
    expect(parseServerMessage(JSON.stringify(frame))).toEqual(frame)
  })

  test('bounds display text without shortening the tracker address', () => {
    const long = 'a'.repeat(TEXT_MAX + 1)
    const view = taskView(
      internalTask({
        trackerUrl: `https://tracker.example/${long}`,
        group: long,
        sources: [long]
      })
    )
    expect(view.trackerUrl).toBeNull()
    const fullAddress = 'https://tracker.example/tasks/…'
    expect(taskView(internalTask({ trackerUrl: fullAddress })).trackerUrl).toBe(fullAddress)
    expect(view.group).toHaveLength(TEXT_MAX)
    expect(view.sources[0]).toHaveLength(TEXT_MAX)
  })

  test('keeps non-web addresses and tracker credentials off the wire', () => {
    for (const trackerUrl of [
      'file:///mnt/private/notes.md',
      '/mnt/private/notes.md',
      'https://user@tracker.example/tasks/7',
      'https://user:example-password@tracker.example/tasks/7',
      'https://tracker.example/tasks/7?access%5Ftoken=example-value',
      'https://tracker.example/tasks/7#access_token=example-value',
      'https://tracker.example/tasks/7?token=<redacted>'
    ]) {
      const wire = JSON.stringify(taskView(internalTask({ trackerUrl })))
      expect(wire).toContain('"trackerUrl":null')
      expect(wire).not.toContain(trackerUrl)
    }
    const trackerUrl = 'https://tracker.example/tasks/7?view=summary#details'
    expect(taskView(internalTask({ trackerUrl })).trackerUrl).toBe(trackerUrl)
  })

  test('a task carries presentation fields and no sentinel from any internal field', () => {
    const wire = JSON.stringify(taskView(internalTask()))
    for (const sentinel of Object.values(SENTINELS)) expect(wire).not.toContain(sentinel)
    expect(wire).not.toContain('gateReads')
    expect(wire).not.toContain('feed')
    expect(wire).not.toContain('loopIds')
    expect(wire).not.toContain('signals')
    expect(wire).not.toContain('severities')
  })

  test('the live task picture carries no terminal line and no step target; only the terminal page does', () => {
    const task = internalTask()
    const live = JSON.stringify(repositoryView('r1', snapshotOf([task])))
    expect(live).not.toContain('SENTINEL-STEP-TARGET')
    expect(live).not.toContain('terminal')
    const message = parseServerMessage(
      JSON.stringify({ v: 1, type: 'task', generation: 1, repository: 'r1', task: taskView(task) })
    )
    expect(JSON.stringify(message)).not.toContain('SENTINEL-STEP-TARGET')
    const page = terminalPage(task, 0, SENTINELS.path)
    expect(page.lines[0]).toEqual({
      n: 1,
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
      terminal: [{ n: 1, at: 1, mark: 'working', seat: 'Developer', round: null, words: long, detail: null }]
    })
    const line = terminalPage(task, 0, SENTINELS.path).lines[0]
    expect(line?.words.length).toBe(TEXT_MAX)
    expect(line?.words.startsWith('Reading src/aaa')).toBe(true)
    expect(JSON.stringify(line)).not.toContain(SENTINELS.path)
  })

  test('a task keeps the fields the board and detail need', () => {
    const view = taskView(internalTask())
    expect(view).toMatchObject({ task: 7, state: 'running', pr: 12, model: 'opus', whoActs: 'the loop' })
    expect(view.rounds[0]).toMatchObject({ n: 1, confidence: 80, checksGreen: true })
    expect(view.rounds[0]?.findings).toEqual({ blocking: 1, nonBlocking: 2, unclassified: 0 })
    expect(view.rounds[0]?.reviewers[0]).toEqual({
      role: 'code-reviewer',
      outcome: 'changes_requested',
      blocking: 1,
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
      { seat: 'developer', state: 'working' },
      { seat: 'code-reviewer', state: 'not_started' },
      { seat: 'accessibility', state: 'no_word' }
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
    const frame = (task: object) => JSON.stringify({ v: 1, type: 'task', generation: 1, repository: 'r1', task })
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
    const again = taskView(internalTask({ feed: feed.map((f) => ({ ...f, position: f.position + 1000 })) })).story
    expect(first.map((s) => s.id)).toEqual(again.map((s) => s.id))
    expect(new Set(first.map((s) => s.id)).size).toBe(2)
    for (const entry of first) expect(entry.id).toMatch(STORY_ID_PATTERN)
    expect(JSON.stringify(first)).not.toContain('run-A')
    expect(first[0]).toMatchObject({ at: 111, kind: 'blocked', personNeeded: true, command: null })
    expect(first[1]).toMatchObject({ at: null, personNeeded: false, command: 'vinaya pr rule 5 --file <ruling.md>' })
    expect(Object.keys(first[0] as object).sort()).toEqual(['at', 'command', 'id', 'kind', 'personNeeded', 'text'])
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
      repository: 'r1',
      task: taskView(internalTask({ state: 'needs_you', attentionSince: 99 }))
    })
    expect(parseServerMessage(message)).not.toBeNull()
  })

  test('a repository is named by an opaque id; its root, start position and diagnostics never appear', () => {
    const wire = JSON.stringify(repositoryView('r1', snapshotOf([internalTask()])))
    for (const sentinel of Object.values(SENTINELS)) expect(wire).not.toContain(sentinel)
    expect(wire).toContain('"id":"r1"')
    expect(wire).toContain('acme/widgets')
    expect(wire).not.toContain('diagnostics')
  })

  test('the repository view carries its checked-out branch, and null when the branch is unknown', () => {
    const known = repositoryView('r1', snapshotOf([]))
    expect(known.branch).toBe('feature/board')
    const unknown = repositoryView('r1', snapshotOf([], { branch: null }))
    expect(unknown.branch).toBeNull()
    for (const view of [known, unknown]) {
      const frame = JSON.stringify({ v: 1, type: 'snapshot', generation: 1, repositories: [view] })
      expect(parseServerMessage(frame)).not.toBeNull()
    }
    // The page refuses a repository that does not state its branch, known or not.
    const { branch: _dropped, ...withoutBranch } = known
    expect(
      parseServerMessage(JSON.stringify({ v: 1, type: 'snapshot', generation: 1, repositories: [withoutBranch] }))
    ).toBeNull()
  })

  test('coverage limits and connection state are carried so a partial picture is never read as live', () => {
    const view = repositoryView(
      'r1',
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

  test('long text is bounded', () => {
    const view = taskView(internalTask({ nowLine: 'x'.repeat(TEXT_MAX * 3) }))
    expect(view.nowLine.length).toBeLessThanOrEqual(TEXT_MAX)
  })
})
