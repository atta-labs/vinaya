import {
  mockBlocks,
  MOCK_LOOP,
  MOCK_PLACES,
  type MockFinding,
  type MockPlace,
  type MockReviewer,
  type MockRun,
  type MockStep,
  type MockTimes,
  mockTimes,
  mockTokens
} from './mock-runs'
import type {
  FindingCountsView,
  NarrationKindName,
  PullRequestStateName,
  ReviewerView,
  RoundView,
  SeatStateName,
  SeatView,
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
 * function of the clock: every page that asks at the same moment draws the same board. The board's places (`MOCK_PLACES`
 * in `mock-runs.ts`) each replay their runs on a loop of one length, started at different points, so something on the
 * board always moves and it never starts over as a whole. Nothing here reads a Log.
 */

/** The repository the mock tasks belong to. */
export const MOCK_REPOSITORY = 'atta-labs/vinaya'

type Seat = 'developer' | MockReviewer
const SEATS: readonly Seat[] = ['developer', 'code-reviewer', 'security']

/** One moment of a run's story: what changes on the board, said as the Log would narrate it. */
type Beat = {
  /** Seconds from the run's start. */
  at: number
  kind: NarrationKindName
  /** The story line, and the row's now-line from this beat on. */
  text: string
  whoActs: string
  round: number
  state?: TaskStateName
  seats?: Partial<Record<Seat, SeatStateName>>
  /** Closes the round with its outcome. */
  closes?: true
  pr?: PullRequestStateName
  reason?: string | null
  command?: string | null
  decision?: string | null
  personNeeded?: boolean
  /** Whether the task has been quiet too long from this beat on; the beat is then the server's clock, no sign of life. */
  amber?: boolean
}

type Line = Omit<TerminalLineView, 'n' | 'at'> & { at: number }

/** One run ready to play: its moments, its story and its terminal, each oldest first and counted from its start. */
type Played = { run: MockRun; times: MockTimes; beats: readonly Beat[]; lines: readonly Line[] }

/** The pull request a run opens: a number of its own, never a task's. */
export const mockPullRequest = (run: MockRun): number => run.task + 412

function verdictBeat(seat: MockReviewer, n: number, at: number, findings: readonly MockFinding[] = []): Beat {
  const blocking = findings.filter(mockBlocks).length
  return {
    at,
    kind: blocking > 0 ? 'information' : 'done',
    text: `${seatTitle(seat)} ${blocking > 0 ? `asked for ${blocking} ${blocking === 1 ? 'change' : 'changes'}.` : 'approved.'}`,
    whoActs: 'Reviewers',
    round: n,
    seats: { [seat]: blocking > 0 ? 'changes_requested' : 'done' }
  }
}

/** A run's story, as beats. */
function beatsOf(run: MockRun, times: MockTimes): Beat[] {
  const beats: Beat[] = []
  const { silentFrom } = times
  for (const { n, round, ...when } of times.rounds) {
    const lastRound = n === times.rounds.length
    beats.push(
      {
        at: when.from,
        kind: 'starting',
        text: n === 1 ? `The run started; round 1 of ${run.roundLimit}.` : `Round ${n} started.`,
        whoActs: 'Developer',
        round: n,
        state: 'running',
        seats: { developer: 'working' }
      },
      {
        at: when.sent,
        kind: 'working',
        text: n === 1 ? 'Developer is working on round 1.' : 'Developer is fixing the findings.',
        whoActs: 'Developer',
        round: n
      }
    )
    if (silentFrom !== null && lastRound) {
      beats.push(
        {
          at: silentFrom + 300,
          kind: 'waiting',
          text: 'No sign of life for five minutes or more.',
          whoActs: 'Developer',
          round: n,
          amber: true
        },
        {
          at: silentFrom + 600,
          kind: 'waiting',
          text: 'No sign of life for 10 min; presumed dead.',
          whoActs: 'Principal',
          round: n,
          state: 'presumed_dead',
          amber: true,
          seats: { developer: 'no_word' },
          reason: 'No sign of life for ten minutes or more, and no exit recorded.',
          command: resumeCommand(run)
        }
      )
      break
    }
    const testing = when.steps.find((step) => step.seat === 'developer' && step.kind === 'running tests')
    if (testing)
      beats.push({
        at: testing.from,
        kind: 'working',
        text: 'Developer is running the tests.',
        whoActs: 'Developer',
        round: n
      })
    if (when.failedAt !== null)
      beats.push({
        at: when.failedAt,
        kind: 'failed',
        text: `The ${round.fails?.[0]} failed; fixing.`,
        whoActs: 'Developer',
        round: n
      })
    beats.push(
      {
        at: when.pushed,
        kind: 'done',
        text: n === 1 ? 'Developer pushed the change.' : 'Developer pushed the fix.',
        whoActs: 'Loop',
        round: n,
        seats: { developer: 'done' }
      },
      {
        at: when.checked,
        kind: 'done',
        text: n === 1 ? `Checks passed; PR ${mockPullRequest(run)} opened.` : `Round ${n}: the checks passed.`,
        whoActs: 'Loop',
        round: n,
        ...(n === 1 ? { pr: 'in_review' as const } : {})
      },
      {
        at: when.reviewFrom,
        kind: 'working',
        text: `Reviewers are reading round ${n}.`,
        whoActs: 'Reviewers',
        round: n,
        seats: { 'code-reviewer': 'working', security: 'working' }
      }
    )
    const { ruling } = round
    const verdicts = [
      verdictBeat('security', n, when.securityTo, round.security),
      verdictBeat('code-reviewer', n, when.codeTo, round.code)
    ].map((beat): Beat => {
      if (!ruling || !beat.seats || !(ruling.by in beat.seats)) return beat
      const text = `${seatTitle(ruling.by)} asked a question.`
      return { ...beat, kind: 'waiting', text, seats: { [ruling.by]: 'needs_you' } }
    })
    beats.push(...verdicts.sort((a, b) => a.at - b.at))
    if (ruling)
      beats.push(
        {
          at: when.to,
          kind: 'blocked',
          text: `Paused: ${ruling.ask}.`,
          whoActs: 'Principal',
          round: n,
          state: 'needs_you',
          closes: true,
          reason: `Paused: ${ruling.ask}. A ruling is needed.`,
          decision: ruling.decision,
          command: `vinaya pr rule ${mockPullRequest(run)} --file ruling.md`,
          personNeeded: true
        },
        {
          at: when.resumedAt ?? when.to,
          kind: 'information',
          text: 'Ruling read; the loop goes on.',
          whoActs: 'Loop',
          round: n,
          state: 'running',
          seats: { [ruling.by]: 'done' },
          reason: null,
          decision: null,
          command: null
        }
      )
    else if (when.outcome === 'changes_requested') {
      beats.push({
        at: when.to,
        kind: 'information',
        text: `Round ${n} ended: changes requested.`,
        whoActs: 'Developer',
        round: n,
        closes: true
      })
      if (when.resumedAt !== null)
        beats.push(
          {
            at: when.to + 1,
            kind: 'paused',
            text: 'Paused itself: main moved past the loop’s code.',
            whoActs: 'Loop',
            round: n,
            state: 'needs_a_look',
            reason: 'Paused: the base branch moved past the driver code.',
            command: resumeCommand(run)
          },
          {
            at: when.resumedAt,
            kind: 'information',
            text: 'Restarted itself on the new code.',
            whoActs: 'Loop',
            round: n,
            state: 'running',
            reason: null,
            command: null
          }
        )
    }
  }
  const n = times.rounds.length
  if (times.stoppedAt !== null)
    beats.push({
      at: times.stoppedAt,
      kind: 'blocked',
      text: `Stopped itself: round limit, ${run.roundLimit} of ${run.roundLimit}.`,
      whoActs: 'Principal',
      round: n,
      state: 'stopped_itself',
      reason: 'Stopped: round limit. The last round still has one blocking finding.',
      command: resumeCommand(run),
      personNeeded: true
    })
  if (times.readyAt !== null)
    beats.push({
      at: times.readyAt,
      kind: 'done',
      text: 'Both approved; ready to merge.',
      whoActs: 'Principal',
      round: n,
      state: 'ready_to_merge',
      closes: true,
      pr: 'approved'
    })
  if (times.mergedAt !== null)
    beats.push({
      at: times.mergedAt,
      kind: 'done',
      text: `Pull request ${mockPullRequest(run)} merged.`,
      whoActs: 'Nobody',
      round: n,
      state: 'merged',
      pr: 'merged'
    })
  return beats.sort((a, b) => a.at - b.at)
}

const resumeCommand = (run: MockRun): string => `vinaya task run --issue ${run.task} --resume`

const TERMINAL_MARK: Record<NarrationKindName, TerminalMarkName> = {
  starting: 'round',
  working: 'working',
  done: 'done',
  failed: 'failed',
  waiting: 'waiting',
  paused: 'waiting',
  blocked: 'waiting',
  information: 'round'
}

const took = (ms: number): string => (ms < 1_000 ? `${Math.round(ms)}ms` : `${(ms / 1_000).toFixed(1)}s`)
const capital = (words: string): string => `${words[0]?.toUpperCase() ?? ''}${words.slice(1)}`

/** A step's two lines, in the words the shell follower uses: what it starts, and how it ended. */
function linesOfStep(step: MockStep, round: number): Line[] {
  const what = `${step.kind} ${step.target}`
  const ms = (step.to - step.from) * 1_000
  const seat = seatTitle(step.seat)
  const tests = step.kind === 'running tests' ? (step.failed ? ', 1 test failed' : ', no test failed') : ''
  const line = (at: number, mark: TerminalMarkName, words: string, detail: string | null = null): Line => ({
    recordName: 'execute_tool',
    at,
    mark,
    seat,
    round,
    words,
    detail
  })
  // A finding is one line, with what is wrong under it.
  if (step.kind === 'reporting') return [line(step.to, step.blocking ? 'waiting' : 'done', capital(what), step.detail)]
  return [
    line(step.from, 'working', capital(what)),
    line(
      step.to,
      step.failed ? 'failed' : 'done',
      `${step.failed ? `Failed ${what} after` : `Finished ${what} in`} ${took(ms)}${tests}`,
      step.detail
    )
  ]
}

function linesOf(times: MockTimes, beats: readonly Beat[]): Line[] {
  const lines = times.rounds.flatMap((round) => round.steps.flatMap((step) => linesOfStep(step, round.n)))
  for (const beat of beats)
    lines.push({
      at: beat.at,
      mark: TERMINAL_MARK[beat.kind],
      seat: 'Loop',
      round: beat.round,
      words: beat.text,
      detail: null
    })
  return lines.sort((a, b) => a.at - b.at)
}

function play(run: MockRun): Played {
  const times = mockTimes(run)
  const beats = beatsOf(run, times)
  return { run, times, beats, lines: linesOf(times, beats) }
}

/** The board's places with every run ready to play, and the moment of the loop each run starts at. */
const PLACES = MOCK_PLACES.map((place: MockPlace) => {
  let at = 0
  const runs = place.runs.map((script, i) => {
    const played = play(script)
    const skipped = i === 0 && place.before ? (played.times.rounds[place.before]?.from ?? 0) : 0
    const from = at - skipped
    at = from + played.times.to
    return { played, from, shows: from + skipped }
  })
  return { offset: place.offset, runs }
})

/** The last item, of items in order, that `began`. */
function newest<Item>(items: readonly Item[], began: (item: Item) => boolean): Item | undefined {
  let found: Item | undefined
  for (const item of items) {
    if (!began(item)) break
    found = item
  }
  return found
}

type Playhead = { played: Played; cycle: number; startedAt: number; seconds: number }

/** The run a place shows at `now`: which loop it is in, when that run began, and how far into it the moment falls. */
function playhead({ offset, runs }: (typeof PLACES)[number], now: number): Playhead {
  const loopMs = MOCK_LOOP * 1_000
  const cycle = Math.floor((now + offset * 1_000) / loopMs)
  const loopStart = cycle * loopMs - offset * 1_000
  const inLoop = (now - loopStart) / 1_000
  const shown = newest(runs, (run) => run.shows <= inLoop) ?? (runs[0] as (typeof runs)[number])
  const startedAt = Math.round(loopStart + shown.from * 1_000)
  return { played: shown.played, cycle, startedAt, seconds: (now - startedAt) / 1_000 }
}

/** A stable 24-hex id for a story entry, as the protocol asks. */
function storyId(task: number, cycle: number, index: number): string {
  return [task, cycle, index].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('')
}

function countsOf(findings: readonly MockFinding[]): FindingCountsView {
  const severities: Record<string, number> = {}
  for (const [severity] of findings) severities[severity] = (severities[severity] ?? 0) + 1
  const blocking = findings.filter(mockBlocks).length
  return { blocking, nonBlocking: findings.length - blocking, unclassified: 0, severities }
}

function reviewersOf(round: RoundView, findingsOf: (seat: MockReviewer) => readonly MockFinding[]): ReviewerView[] {
  return round.seats.flatMap(({ seat, state }): ReviewerView[] => {
    if (seat === 'developer') return []
    const given = state === 'done' || state === 'changes_requested'
    const findings = given ? countsOf(findingsOf(seat as MockReviewer)) : null
    const outcome = !given ? 'not_reviewed' : state === 'done' ? 'approve' : 'changes_requested'
    return [{ role: seat, outcome, blocking: findings?.blocking ?? null, findings, shared: false }]
  })
}

function addTokens(total: TokensView, round: TokensView): void {
  for (const [seat, { input, output }] of Object.entries(round)) {
    const held = total[seat]
    total[seat] = {
      input: (held?.input ?? 0) + (input ?? 0),
      output: (held?.output ?? 0) + (output ?? 0),
      unknownTurns: 0
    }
  }
}

/** One task as its run has played it by `now`. */
function taskAt({ played, cycle, startedAt, seconds }: Playhead): TaskView {
  const { run, times, lines } = played
  const at = (second: number) => Math.round(startedAt + second * 1_000)
  const rounds = new Map<number, RoundView>()
  const task: TaskView = {
    task: run.task,
    title: run.title,
    tracker: 'GitHub',
    trackerUrl: `https://github.com/${MOCK_REPOSITORY}/issues/${run.task}`,
    group: run.group,
    milestone: run.milestone,
    sources: [...run.sources],
    startedAt,
    roundLimit: run.roundLimit,
    ran: { release: '0.50.0', engine: 'vinaya-engine 0.1.0', loop: 'vinaya-dev-review-v2', rules: '0.5.71' },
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
    lastSign: startedAt,
    whoActs: 'Developer',
    command: null,
    model: run.model,
    machine: run.machine,
    reviewerRoles: ['code-reviewer', 'security'],
    attentionSince: null,
    story: [],
    rounds: [],
    tokens: {}
  }
  for (const [index, beat] of played.beats.entries()) {
    if (beat.at > seconds) break
    const time = at(beat.at)
    if (beat.state && beat.state !== task.state) {
      if (task.attentionSince !== null) task.waitedMs = (task.waitedMs ?? 0) + time - task.attentionSince
      task.state = beat.state
      const waits = beat.state !== 'running' && beat.state !== 'ready_to_merge' && beat.state !== 'merged'
      task.attentionSince = waits ? time : null
      if (beat.state === 'ready_to_merge') task.readyAt = time
    }
    if (beat.reason !== undefined) task.reason = beat.reason
    if (beat.decision !== undefined) task.decision = beat.decision
    if (beat.command !== undefined) task.command = beat.command
    if (beat.amber !== undefined) task.amber = beat.amber
    if (beat.pr) {
      task.pr = mockPullRequest(run)
      task.prUrl = `https://github.com/${MOCK_REPOSITORY}/pull/${task.pr}`
      if (beat.pr !== task.prState) task.prStateSince = beat.pr === 'merged' ? time : null
      task.prState = beat.pr
    }
    const script = times.rounds[beat.round - 1]
    if (script) {
      const round = rounds.get(beat.round) ?? {
        n: beat.round,
        startedAt: time,
        endedAt: null,
        wallMs: null,
        outcome: null,
        checksGreen: null,
        agents: {},
        seats: SEATS.map((seat): SeatView => ({ seat, state: 'not_started', startedAt: null, endedAt: null })),
        confidence: null,
        reviewers: [],
        findings: null,
        tokens: {}
      }
      rounds.set(beat.round, round)
      for (const seat of round.seats) {
        const next = beat.seats?.[seat.seat as Seat]
        if (!next) continue
        seat.state = next
        seat.turns ??= []
        const turns = seat.turns
        const turn = turns.at(-1)
        if (next === 'working') turns.push({ state: next, startedAt: time, endedAt: null })
        else if (turn && next !== 'no_word') Object.assign(turn, { state: next, endedAt: turn.endedAt ?? time })
        else if (turn) turn.state = next
        if (next === 'working') {
          seat.startedAt = time
          seat.endedAt = null
        } else if (next !== 'no_word' && !seat.endedAt) {
          seat.endedAt = time
          const { input, output } = mockTokens(run, script.round, beat.round, seat.seat as Seat)
          if (round.tokens) round.tokens[seat.seat] = { input, output, unknownTurns: 0 }
          if (seat.seat === 'developer') round.confidence = script.round.confidence ?? null
        }
      }
      if (beat.at >= script.checked) round.checksGreen = true
      round.reviewers = reviewersOf(
        round,
        (seat) => (seat === 'security' ? script.round.security : script.round.code) ?? []
      )
      if (beat.closes) {
        round.outcome = script.outcome
        round.endedAt = at(script.to)
        round.wallMs = Math.round((script.to - script.from) * 1_000)
        round.findings = countsOf([...(script.round.code ?? []), ...(script.round.security ?? [])])
      }
    }
    task.story.push({
      id: storyId(run.task, cycle, index),
      at: time,
      kind: beat.kind,
      text: beat.text,
      personNeeded: beat.personNeeded === true,
      command: beat.command ?? null
    })
    task.nowLine = beat.text
    task.whoActs = beat.whoActs
    if (!beat.amber) task.lastSign = time
  }
  // Every step an agent takes is a sign of life too, so a running row's last sign counts from its newest line.
  if (task.state === 'running' && !task.amber) {
    const line = newest(lines, (each) => each.at <= seconds)
    if (line) task.lastSign = Math.max(task.lastSign, at(line.at))
  }
  task.rounds = [...rounds.values()]
  // A round still going has lasted until its newest sign.
  const latest = task.rounds.at(-1)
  if (latest && latest.outcome === null)
    latest.wallMs = Math.max(0, task.lastSign - (latest.startedAt ?? task.lastSign))
  for (const round of task.rounds) addTokens(task.tokens, round.tokens ?? {})
  return task
}

/** How many moments of each place's runs are kept, for the few pictures of one page that stand a little apart. */
const KEPT = 4
const kept = new Map<(typeof PLACES)[number], Map<string, TaskView>>()

/**
 * One task as its run has played it by `now`. Between two of its lines nothing on a task changes, so the same object is
 * given again and a board draws only the rows that moved. Still a pure function of the clock: the moment names the task.
 */
function mockTask(place: (typeof PLACES)[number], now: number): TaskView {
  const head = playhead(place, now)
  const { beats, lines, run } = head.played
  const began = (items: readonly { at: number }[]) => items.filter((item) => item.at <= head.seconds).length
  const key = `${run.task}:${head.cycle}:${began(beats)}:${began(lines)}`
  const tasks = kept.get(place) ?? new Map<string, TaskView>()
  kept.set(place, tasks)
  const task = tasks.get(key) ?? taskAt(head)
  // the newest used stays last, the oldest goes first
  tasks.delete(key)
  tasks.set(key, task)
  if (tasks.size > KEPT) tasks.delete(tasks.keys().next().value as string)
  return task
}

/** The whole mock picture at `now`: one repository, one task in each place, every one at its own point in its loop. */
export function mockMissionControl(now: number): MissionControlState {
  const tasks: Record<number, TaskView> = {}
  for (const place of PLACES) {
    const task = mockTask(place, now)
    tasks[task.task] = task
  }
  const repository: RepositoryState = {
    id: 'mock',
    remote: MOCK_REPOSITORY,
    status: { live: true, connection: 'live', reason: null },
    coverage: { complete: true, limits: [] },
    tasks
  }
  return { phase: 'open', generation: 1, repositories: { [repository.id]: repository }, lastUpdateAt: now, attempts: 0 }
}

/**
 * The terminal lines a task's run has written by `now`, oldest first and numbered so a new loop's lines follow the last
 * loop's. A task that shares its place with another writes none while the other one runs.
 */
export function mockTerminalLines(task: number, now: number): TerminalLineView[] {
  const place = PLACES.find(({ runs }) => runs.some(({ played }) => played.run.task === task))
  if (!place) return []
  const { played, cycle, startedAt, seconds } = playhead(place, now)
  if (played.run.task !== task) return []
  return played.lines
    .filter((line) => line.at <= seconds)
    .map((line, index) => ({
      ...line,
      n: cycle * 1_000 + index + 1,
      position: index,
      at: Math.round(startedAt + line.at * 1_000)
    }))
}

/** A terminal reader for one mock task, on the page's clock: the lines after the cursor, oldest first. */
export function mockTerminal(_repository: string, task: number, clock: () => number = Date.now): TerminalFetch {
  return async (after) => {
    const lines = mockTerminalLines(task, clock()).filter((line) => line.n > after)
    const next = lines.at(-1)?.n ?? after
    return { lines, next, more: false, leftOut: 0 }
  }
}
