import type {
  FindingCountsView,
  NarrationKindName,
  PullRequestStateName,
  ReviewerView,
  RoundView,
  SeatStateName,
  StoryEntryView,
  TaskStateName,
  TaskView,
  TerminalLineView,
  TerminalMarkName,
  TokensView
} from './protocol'
import { seatTitle } from './seats'
import type { MissionControlState, RepositoryState, TerminalFetch } from './state'

/**
 * The mock engine: a made-up Mission Control picture that plays by itself, for a demo or a landing page. It is a pure
 * function of the clock: every page that asks at the same moment draws the same board, and each task replays its
 * script on its own loop, so the board always has something moving. Nothing here reads a Log.
 */

/** The repository the mock tasks belong to. */
export const MOCK_REPOSITORY = 'atta-labs/vinaya'

type Seat = 'developer' | 'code-reviewer' | 'security'

/** One moment of a task's script: what changes, said as the Log would narrate it. */
type Beat = {
  /** Seconds into the task's loop. */
  at: number
  kind: NarrationKindName
  /** The story line, and the row's now-line from this beat on. */
  text: string
  whoActs: string
  state?: TaskStateName
  /** The round this beat belongs to, with the seats it changes. */
  round?: number
  seats?: Partial<Record<Seat, SeatStateName>>
  /** Ends the round with this outcome. */
  outcome?: RoundView['outcome']
  pr?: PullRequestStateName
  reason?: string | null
  command?: string | null
  /** The decision the waiting person is asked for. */
  decision?: string | null
  personNeeded?: boolean
  /** The terminal lines the beat writes, besides its story line. */
  terminal?: { seat: string; mark: TerminalMarkName; words: string }[]
}

type Script = {
  task: number
  title: string
  milestone: string
  group: string
  model: string
  /** Seconds one loop of the script lasts, and where in it the first page starts. */
  loop: number
  offset: number
  beats: Beat[]
}

const RESUME = (task: number) => `vinaya task run --issue ${task} --resume`

const SCRIPTS: Script[] = [
  {
    task: 2611,
    title: 'Studio fills the window',
    milestone: 'Mission Control',
    group: 'studio-canvas-v1',
    model: 'claude-sonnet-5-5',
    loop: 240,
    offset: 30,
    beats: [
      {
        at: 0,
        kind: 'starting',
        text: 'Run started; round 1 of 6.',
        whoActs: 'Developer',
        state: 'running',
        round: 1,
        seats: { developer: 'working' }
      },
      {
        at: 20,
        kind: 'working',
        text: 'Developer is editing the layout.',
        whoActs: 'Developer',
        terminal: [{ seat: 'Developer', mark: 'working', words: 'Edited apps/vinaya-studio/src/app/layout.tsx' }]
      },
      {
        at: 50,
        kind: 'done',
        text: 'Developer pushed; pull request opened.',
        whoActs: 'Reviewers',
        round: 1,
        seats: { developer: 'done', 'code-reviewer': 'working', security: 'working' },
        pr: 'in_review',
        terminal: [{ seat: 'Developer', mark: 'done', words: 'Finished bun test in 41.2s, no test failed' }]
      },
      {
        at: 90,
        kind: 'done',
        text: 'Security reviewer approved.',
        whoActs: 'Code reviewer',
        round: 1,
        seats: { security: 'done' }
      },
      {
        at: 120,
        kind: 'done',
        text: 'Code reviewer approved; ready to merge.',
        whoActs: 'Principal',
        state: 'ready_to_merge',
        round: 1,
        seats: { 'code-reviewer': 'done' },
        outcome: 'green',
        pr: 'approved'
      },
      { at: 190, kind: 'done', text: 'Pull request merged.', whoActs: 'Nobody', state: 'merged', pr: 'merged' }
    ]
  },
  {
    task: 2597,
    title: 'Planner names a wait truly',
    milestone: 'Planner',
    group: 'planner-v2',
    model: 'gpt-6.1-terra',
    loop: 480,
    offset: 140,
    // Four rounds sent back, then approved in the fifth: the row and the task page fill five round columns.
    beats: fiveRounds()
  },
  {
    task: 2588,
    title: 'Log server retries a refused batch',
    milestone: 'Log',
    group: 'log-delivery-v2',
    model: 'claude-sonnet-5-5',
    loop: 360,
    offset: 200,
    beats: [
      {
        at: 0,
        kind: 'starting',
        text: 'Run started; round 1 of 6.',
        whoActs: 'Developer',
        state: 'running',
        round: 1,
        seats: { developer: 'working' }
      },
      {
        at: 45,
        kind: 'done',
        text: 'Developer pushed.',
        whoActs: 'Reviewers',
        round: 1,
        seats: { developer: 'done', 'code-reviewer': 'working', security: 'working' },
        pr: 'in_review'
      },
      {
        at: 100,
        kind: 'paused',
        text: 'Paused: the reviewers disagree on the retry limit.',
        whoActs: 'Principal',
        state: 'needs_you',
        round: 1,
        seats: { 'code-reviewer': 'needs_you', security: 'done' },
        reason: 'Reviewers disagree on the retry limit; a ruling is needed.',
        command: 'vinaya pr rule 2593 --file ruling.md',
        decision: 'Rule on the retry limit: three attempts, or five with backoff.',
        personNeeded: true,
        terminal: [{ seat: 'Loop', mark: 'waiting', words: 'Waiting for a ruling' }]
      },
      {
        at: 300,
        kind: 'starting',
        text: 'Ruling read; round 2 started.',
        whoActs: 'Developer',
        state: 'running',
        round: 2,
        seats: { developer: 'working' },
        reason: null,
        command: null
      }
    ]
  },
  {
    task: 2604,
    title: 'Terminal keeps its place while you read',
    milestone: 'Mission Control',
    group: 'studio-canvas-v1',
    model: 'claude-opus-5-5',
    loop: 270,
    offset: 90,
    beats: [
      {
        at: 0,
        kind: 'starting',
        text: 'Run started; round 1 of 6.',
        whoActs: 'Developer',
        state: 'running',
        round: 1,
        seats: { developer: 'working' }
      },
      {
        at: 60,
        kind: 'failed',
        text: 'A test failed; Developer is fixing it.',
        whoActs: 'Developer',
        terminal: [{ seat: 'Developer', mark: 'failed', words: 'Failed bun test after 38.4s, 1 test failed' }]
      },
      {
        at: 110,
        kind: 'done',
        text: 'Developer pushed.',
        whoActs: 'Reviewers',
        round: 1,
        seats: { developer: 'done', 'code-reviewer': 'working', security: 'working' },
        pr: 'in_review',
        terminal: [{ seat: 'Developer', mark: 'done', words: 'Finished bun test in 40.1s, no test failed' }]
      },
      {
        at: 170,
        kind: 'done',
        text: 'Both reviewers approved; ready to merge.',
        whoActs: 'Principal',
        state: 'ready_to_merge',
        round: 1,
        seats: { 'code-reviewer': 'done', security: 'done' },
        outcome: 'green',
        pr: 'approved'
      }
    ]
  },
  {
    task: 2609,
    title: 'Statistics read run summaries',
    milestone: 'Statistics',
    group: 'statistics-otel-v1',
    model: 'gpt-6.1-terra',
    loop: 330,
    offset: 10,
    beats: [
      {
        at: 0,
        kind: 'starting',
        text: 'Run started; round 1 of 3.',
        whoActs: 'Developer',
        state: 'running',
        round: 1,
        seats: { developer: 'working' }
      },
      {
        at: 40,
        kind: 'done',
        text: 'Developer pushed.',
        whoActs: 'Reviewers',
        round: 1,
        seats: { developer: 'done', 'code-reviewer': 'working', security: 'working' },
        pr: 'in_review'
      },
      {
        at: 80,
        kind: 'information',
        text: 'Changes requested: 1 blocking.',
        whoActs: 'Developer',
        round: 1,
        seats: { 'code-reviewer': 'changes_requested', security: 'done' },
        outcome: 'changes_requested'
      },
      {
        at: 90,
        kind: 'starting',
        text: 'Round 2 started.',
        whoActs: 'Developer',
        round: 2,
        seats: { developer: 'working' }
      },
      {
        at: 150,
        kind: 'information',
        text: 'Changes requested again: 1 blocking.',
        whoActs: 'Developer',
        round: 2,
        seats: { developer: 'done', 'code-reviewer': 'changes_requested', security: 'done' },
        outcome: 'changes_requested'
      },
      {
        at: 160,
        kind: 'starting',
        text: 'Round 3 started.',
        whoActs: 'Developer',
        round: 3,
        seats: { developer: 'working' }
      },
      {
        at: 230,
        kind: 'blocked',
        text: 'Stopped: round limit.',
        whoActs: 'Principal',
        state: 'stopped_itself',
        round: 3,
        seats: { developer: 'done', 'code-reviewer': 'changes_requested', security: 'done' },
        outcome: 'escalated',
        reason: 'stopped: round limit',
        command: RESUME(2609),
        personNeeded: true
      }
    ]
  }
]

/** A run its reviewers send back four times before both approve in round five. */
function fiveRounds(): Beat[] {
  const beats: Beat[] = [
    {
      at: 0,
      kind: 'starting',
      text: 'Run started; round 1 of 6.',
      whoActs: 'Developer',
      state: 'running',
      round: 1,
      seats: { developer: 'working' }
    }
  ]
  for (let n = 1; n <= 5; n += 1) {
    const start = (n - 1) * 80
    if (n > 1) {
      beats.push({
        at: start,
        kind: 'starting',
        text: `Round ${n} started.`,
        whoActs: 'Developer',
        round: n,
        seats: { developer: 'working' },
        terminal: [{ seat: 'Loop', mark: 'round', words: `Round ${n}` }]
      })
    }
    beats.push({
      at: start + 35,
      kind: 'done',
      text: n === 1 ? 'Developer pushed; pull request opened.' : 'Developer pushed the fix.',
      whoActs: 'Reviewers',
      round: n,
      seats: { developer: 'done', 'code-reviewer': 'working', security: 'working' },
      ...(n === 1 ? { pr: 'in_review' as const } : {})
    })
    beats.push(
      n < 5
        ? {
            at: start + 70,
            kind: 'information',
            text: `Changes requested in round ${n}: ${5 - n} blocking.`,
            whoActs: 'Developer',
            round: n,
            seats: { 'code-reviewer': 'changes_requested', security: n % 2 === 0 ? 'changes_requested' : 'done' },
            outcome: 'changes_requested'
          }
        : {
            at: start + 70,
            kind: 'done',
            text: 'Both reviewers approved in round 5; ready to merge.',
            whoActs: 'Principal',
            state: 'ready_to_merge',
            round: n,
            seats: { 'code-reviewer': 'done', security: 'done' },
            outcome: 'green',
            pr: 'approved'
          }
    )
  }
  return beats
}

const SEATS: Seat[] = ['developer', 'code-reviewer', 'security']
const TERMINAL_MARK: Record<NarrationKindName, TerminalMarkName> = {
  starting: 'working',
  working: 'working',
  done: 'done',
  failed: 'failed',
  waiting: 'waiting',
  paused: 'waiting',
  blocked: 'failed',
  information: 'done'
}

/** Where a task's script stands at a moment: which loop it is in, when that loop began, and the beats played so far. */
function playhead(script: Script, now: number) {
  const loopMs = script.loop * 1000
  const shifted = now + script.offset * 1000
  const cycle = Math.floor(shifted / loopMs)
  const loopStart = cycle * loopMs - script.offset * 1000
  const played = script.beats.filter((beat) => loopStart + beat.at * 1000 <= now)
  return { cycle, loopStart, played }
}

/** A stable 24-hex id for a story entry, as the protocol asks. */
function storyId(task: number, cycle: number, index: number): string {
  return [task, cycle, index].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('')
}

function tokensFor(rounds: number, beats: number): TokensView {
  const base = 18_000 * rounds + 2_500 * beats
  return {
    developer: { input: base * 6, output: Math.round(base * 0.9), unknownTurns: 0 },
    'code-reviewer': { input: base * 2, output: Math.round(base * 0.2), unknownTurns: 0 },
    security: { input: Math.round(base * 1.5), output: Math.round(base * 0.15), unknownTurns: 0 }
  }
}

function reviewersOf(seats: RoundView['seats']): ReviewerView[] {
  return seats
    .filter(({ seat }) => seat !== 'developer')
    .map(({ seat, state }) => {
      const asked = state === 'changes_requested'
      const outcome: ReviewerView['outcome'] =
        state === 'done' ? 'approve' : asked ? 'changes_requested' : 'not_reviewed'
      const findings: FindingCountsView | null = asked
        ? { blocking: 1, nonBlocking: 1, unclassified: 0, severities: { major: 1, minor: 1 } }
        : state === 'done'
          ? { blocking: 0, nonBlocking: 1, unclassified: 0, severities: { nit: 1 } }
          : null
      return {
        role: seat,
        outcome,
        blocking: asked ? 1 : state === 'done' ? 0 : null,
        findings,
        shared: false
      }
    })
}

/** One task as its script has played it by `now`. */
function mockTask(script: Script, now: number): TaskView {
  const { cycle, loopStart, played } = playhead(script, now)
  const at = (beat: Beat) => loopStart + beat.at * 1000
  const rounds = new Map<number, RoundView>()
  const task: TaskView = {
    task: script.task,
    title: script.title,
    tracker: 'GitHub',
    trackerUrl: `https://github.com/${MOCK_REPOSITORY}/issues/${script.task}`,
    group: script.group,
    milestone: script.milestone,
    sources: [
      'apps/vinaya-studio/specs/mission-control.md',
      'apps/vinaya-studio/specs/studio.md',
      'https://ui.shadcn.com/docs/theming'
    ],
    startedAt: loopStart,
    roundLimit: script.beats[0]?.text.includes('of 3') ? 3 : 6,
    readyAt: null,
    waitedMs: 0,
    state: 'running',
    amber: false,
    reason: null,
    decision: null,
    pr: null,
    prUrl: null,
    prState: null,
    prStateSince: null,
    nowLine: '',
    lastSign: loopStart,
    whoActs: 'Developer',
    command: null,
    model: script.model,
    machine: script.task % 2 === 0 ? 'mac' : 'linux',
    reviewerRoles: ['code-reviewer', 'security'],
    attentionSince: null,
    story: [],
    rounds: [],
    tokens: {}
  }
  played.forEach((beat, index) => {
    const time = at(beat)
    if (beat.state && beat.state !== task.state) {
      if (task.state === 'needs_you' && task.attentionSince !== null)
        task.waitedMs = (task.waitedMs ?? 0) + time - task.attentionSince
      task.state = beat.state
      task.attentionSince = beat.state === 'needs_you' || beat.state === 'stopped_itself' ? time : null
      if (beat.state === 'ready_to_merge') task.readyAt = time
    }
    if (beat.reason !== undefined) task.reason = beat.reason
    if (beat.decision !== undefined) task.decision = beat.decision
    if (beat.command !== undefined) task.command = beat.command
    if (beat.pr) {
      task.pr ??= script.task + 3
      task.prUrl = `https://github.com/${MOCK_REPOSITORY}/pull/${task.pr}`
      if (beat.pr !== task.prState) task.prStateSince = beat.pr === 'merged' || beat.pr === 'closed' ? time : null
      task.prState = beat.pr
    }
    if (beat.round !== undefined) {
      const round = rounds.get(beat.round) ?? {
        n: beat.round,
        startedAt: time,
        endedAt: null,
        wallMs: null,
        outcome: null,
        checksGreen: null,
        agents: {},
        seats: SEATS.map((seat) => ({ seat, state: 'not_started' as SeatStateName, startedAt: null, endedAt: null })),
        confidence: null,
        reviewers: [],
        findings: null
      }
      for (const seat of round.seats) {
        const next = beat.seats?.[seat.seat as Seat]
        if (!next) continue
        if (next === 'working') seat.startedAt = time
        else seat.endedAt = time
        seat.state = next
      }
      round.reviewers = reviewersOf(round.seats)
      if (beat.outcome) {
        round.outcome = beat.outcome
        round.endedAt = time
        round.wallMs = time - (round.startedAt ?? time)
        round.checksGreen = beat.outcome === 'green'
        round.confidence = beat.outcome === 'green' ? 86 : 41
        const blocking = round.reviewers.reduce((sum, r) => sum + (r.blocking ?? 0), 0)
        round.findings = { blocking, nonBlocking: blocking, unclassified: 0 }
      }
      round.tokens = tokensFor(1, index + 1)
      rounds.set(beat.round, round)
    }
    const entry: StoryEntryView = {
      id: storyId(script.task, cycle, index),
      at: time,
      kind: beat.kind,
      text: beat.text,
      personNeeded: beat.personNeeded === true,
      command: beat.command ?? null
    }
    task.story.push(entry)
    task.nowLine = beat.text
    task.whoActs = beat.whoActs
    task.lastSign = time
  })
  // A working seat shows signs of life between beats, so a running row's last sign stays fresh.
  if (task.state === 'running') task.lastSign = Math.max(task.lastSign, now - ((now / 1000) % 9) * 1000)
  task.rounds = [...rounds.values()]
  task.tokens = tokensFor(task.rounds.length, played.length)
  return task
}

/** The whole mock picture at `now`: one repository, five tasks, every one at its own point in its loop. */
export function mockMissionControl(now: number): MissionControlState {
  const tasks: Record<number, TaskView> = {}
  for (const script of SCRIPTS) tasks[script.task] = mockTask(script, now)
  const repository: RepositoryState = {
    id: 'mock',
    remote: MOCK_REPOSITORY,
    status: { live: true, connection: 'live', reason: null },
    coverage: { complete: true, limits: [] },
    tasks
  }
  return { phase: 'open', generation: 1, repositories: { [repository.id]: repository }, lastUpdateAt: now, attempts: 0 }
}

type Step = { after: number; seat: string; mark: TerminalMarkName; words: string; detail?: string }

/** The tool steps a seat takes after a beat sets it working, so the terminal reads like a real run between beats. */
function stepsOf(beat: Beat): Step[] {
  const steps: Step[] = []
  if (beat.seats?.developer === 'working') {
    steps.push(
      { after: 4, seat: 'Developer', mark: 'working', words: 'Reading the task brief and its sources' },
      {
        after: 9,
        seat: 'Developer',
        mark: 'done',
        words: 'Finished read apps/vinaya-studio/specs/mission-control.md in 0.2s'
      },
      { after: 15, seat: 'Developer', mark: 'working', words: 'Editing packages/ui/src/mission-control/live-list.tsx' },
      { after: 24, seat: 'Developer', mark: 'done', words: 'Finished bun run typecheck in 18.6s' },
      { after: 30, seat: 'Developer', mark: 'working', words: 'Running bun test apps/vinaya-studio/src' }
    )
  }
  for (const seat of ['code-reviewer', 'security'] as const) {
    if (beat.seats?.[seat] !== 'working') continue
    const title = seatTitle(seat)
    steps.push(
      { after: 6, seat: title, mark: 'working', words: 'Reading the pull request diff' },
      { after: 14, seat: title, mark: 'done', words: 'Finished git diff origin/main...HEAD in 0.4s' }
    )
  }
  return steps
}

/** The terminal lines a task's script has written by `now`, numbered so a new loop's lines follow the last loop's. */
export function mockTerminalLines(task: number, now: number): TerminalLineView[] {
  const script = SCRIPTS.find((s) => s.task === task)
  if (!script) return []
  const { cycle, loopStart, played } = playhead(script, now)
  const lines: TerminalLineView[] = []
  for (const beat of played) {
    const at = loopStart + beat.at * 1000
    const seat =
      beat.whoActs === 'Reviewers' || beat.whoActs === 'Principal' || beat.whoActs === 'Nobody' ? 'Loop' : beat.whoActs
    lines.push({
      n: 0,
      at,
      mark: TERMINAL_MARK[beat.kind],
      seat,
      round: beat.round ?? null,
      words: beat.text,
      detail: null
    })
    for (const step of stepsOf(beat)) {
      const stepAt = at + step.after * 1000
      if (stepAt > now) continue
      lines.push({
        n: 0,
        recordName: 'execute_tool',
        position: lines.length,
        at: stepAt,
        mark: step.mark,
        seat: step.seat,
        round: beat.round ?? null,
        words: step.words,
        detail: step.detail ?? null
      })
    }
    for (const extra of beat.terminal ?? []) {
      lines.push({
        n: 0,
        at,
        mark: extra.mark,
        seat: extra.seat,
        round: beat.round ?? null,
        words: extra.words,
        detail: null
      })
    }
  }
  return lines.map((line, index) => ({ ...line, n: cycle * 1000 + index + 1 }))
}

/** A terminal reader for one mock task, on the page's clock: the lines after the cursor, oldest first. */
export function mockTerminal(_repository: string, task: number, clock: () => number = Date.now): TerminalFetch {
  return async (after) => {
    const lines = mockTerminalLines(task, clock()).filter((line) => line.n > after)
    const next = lines.at(-1)?.n ?? after
    return { lines, next, more: false, leftOut: 0 }
  }
}
