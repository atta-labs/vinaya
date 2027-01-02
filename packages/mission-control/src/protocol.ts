/**
 * The Mission Control wire protocol: what the application WebSocket carries between the Brain's server and the page.
 * Imports nothing, so the server endpoint and the browser subscription read the same types, limits and checks.
 *
 * Every message names its protocol version. The server sends a whole snapshot, then whole replacements of changed
 * tasks, each stamped with the snapshot generation it belongs to. A repository is named by an opaque id, never by its
 * local path. The browser may send exactly one message type, `resync`; the protocol has no command channel.
 */

export const PROTOCOL_VERSION = 1

/** The server sends a transport keep-alive this often. It proves the socket is open and nothing about any task. */
export const KEEPALIVE_MS = 20_000
/** The browser treats a socket silent this long (two keep-alives and a grace) as dropped. */
export const SILENCE_LIMIT_MS = 2 * KEEPALIVE_MS + 10_000

/** Reconnect delays in order; the last repeats. Attempts stop at `RECONNECT_MAX_ATTEMPTS` until `retry()`. */
export const RECONNECT_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000]
export const RECONNECT_MAX_ATTEMPTS = 20

/** Largest message the browser may send, the standard display text bound, and the tasks one repository sends. */
export const CLIENT_MESSAGE_MAX_BYTES = 256
export const TEXT_MAX = 500
export const TASKS_PER_REPOSITORY_MAX = 10_000
/** The newest story entries one task sends, and the most reviewer roles one task names. A story is never a full event log. */
export const STORY_PER_TASK_MAX = 50
export const REVIEWER_ROLES_MAX = 16
/** The shape of an opaque story-entry identity: a truncated hash, never a run id, a path or a counter. */
export const STORY_ID_PATTERN = /^[0-9a-f]{24}$/

/** The narration kinds the Log's wording knows; a test holds this list equal to the kernel's. */
export const NARRATION_KIND_NAMES = [
  'starting',
  'working',
  'done',
  'failed',
  'waiting',
  'paused',
  'blocked',
  'information'
] as const
export type NarrationKindName = (typeof NARRATION_KIND_NAMES)[number]

export const TASK_STATE_NAMES = [
  'needs_you',
  'presumed_dead',
  'stopped_itself',
  'needs_a_look',
  'running',
  'ready_to_merge',
  'merged',
  'closed'
] as const
export type TaskStateName = (typeof TASK_STATE_NAMES)[number]

/** What a seat of a round is doing, as the board's glyphs show it. */
export const SEAT_STATE_NAMES = [
  'not_started',
  'working',
  'done',
  'changes_requested',
  'needs_you',
  'no_word',
  'no_verdict'
] as const
export type SeatStateName = (typeof SEAT_STATE_NAMES)[number]

/** Where a task's pull request stands: in review, approved by every reviewer, merged, or closed without merging. */
export const PULL_REQUEST_STATE_NAMES = ['in_review', 'approved', 'merged', 'closed'] as const
export type PullRequestStateName = (typeof PULL_REQUEST_STATE_NAMES)[number]

/** The most seats one round sends. */
export const SEATS_PER_ROUND_MAX = 16
/** The most advice entries one round sends: the newest. */
export const ADVICE_PER_ROUND_MAX = 16
/** What the Advisor, or the agent that checks its answer, is doing on one question. */
export const ADVICE_STATE_NAMES = ['not_started', 'working', 'done', 'no_word'] as const
export type AdviceStateName = (typeof ADVICE_STATE_NAMES)[number]
/** The most turns one seat of one round sends. */
export const TURNS_PER_SEAT_MAX = 20

/** The most roles one round sends tokens for, and the largest round limit a run may name. */
export const ROLES_PER_ROUND_MAX = 16
export const ROUND_LIMIT_MAX = 1_000
export const FINDING_SEVERITIES_MAX = 64
export const PR_URL_MAX = 2_048
export const FINDING_SEVERITY_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

export type TokensView = Record<string, { input: number | null; output: number | null; unknownTurns: number }>

export type FindingCountsView = {
  blocking: number
  nonBlocking: number
  unclassified: number
  /** Absent on earlier version-one frames. */
  severities?: Record<string, number>
}

export type ReviewerView = {
  role: string
  outcome: 'approve' | 'changes_requested' | 'not_reviewed'
  blocking: number | null
  /** Findings attributed to this seat, absent on earlier version-one frames. */
  findings?: FindingCountsView | null
  /** `true` when the record gave this reviewer no findings of its own: the round's counts are shared by its reviewers. */
  shared: boolean
}

/**
 * One bounded story entry. `id` is opaque and the same for the same source event across replay and reconnect; `at` is
 * the recorded time, `null` when unknown; `text` is the Log's narration generated from permitted facts only;
 * `personNeeded` is the server's classification; `command` is the next command as recorded for this event.
 */
export type StoryEntryView = {
  id: string
  at: number | null
  kind: NarrationKindName
  text: string
  personNeeded: boolean
  command: string | null
  /** An entry made from an ended span: its length in ms; `null` for a point event or a span not yet ended. */
  lengthMs?: number | null
}

export type SeatTurnView = { state: SeatStateName; startedAt: number | null; endedAt: number | null }

export type SeatView = {
  seat: string
  state: SeatStateName
  startedAt?: number | null
  endedAt?: number | null
  /** Every turn the seat took in the round, oldest first; absent on a source that keeps only the last. */
  turns?: SeatTurnView[]
}

/** One session on a question of a pause. A figure not recorded is `null`, never zero. */
export type AdviceSessionView = {
  state: AdviceStateName
  agent: string | null
  model: string | null
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
  inputTokens: number | null
  outputTokens: number | null
  cacheReadInputTokens: number | null
  /** A word of the server's closed list, or `unknown`; `null` while none is recorded. */
  outcome: string | null
  reason: string | null
}

/** One question of a pause and what the Advisor did with it. Neither session is a seat of the round. */
export type AdviceView = {
  asked: boolean
  /** Why the question was not asked of the Advisor; `null` when it was, or no reason was recorded. */
  reason: string | null
  /** Whether this is the question of the pause that is open now. */
  open: boolean
  advisor: AdviceSessionView
  checker: AdviceSessionView
  /** The person's newest decision on the advice. */
  decision: { decision: string; at: number | null } | null
}

export type RoundView = {
  n: number
  startedAt: number | null
  endedAt: number | null
  wallMs: number | null
  outcome: 'green' | 'changes_requested' | 'escalated' | null
  checksGreen: boolean | null
  agents: Record<string, 'working' | 'done' | 'escalated' | 'failed'>
  /** The round's seats by their recorded names, each with its state; empty when the source records no seats. */
  seats: SeatView[]
  confidence: number | null
  reviewers: ReviewerView[]
  findings: FindingCountsView | null
  /** Tokens by role from this round's agent turns only (at most 16 roles); unknown stays `null`, never zero. */
  tokens?: TokensView
  /** One entry for each question of a pause, at most `ADVICE_PER_ROUND_MAX`; absent when none, and on earlier frames. */
  advice?: AdviceView[]
}

/**
 * One task, as the page may see it: presentation fields only. Never a gate read, a finding's text, a feed line or a
 * terminal line: a step's file or command is served only by the terminal endpoint below.
 */
/** What ran a task, each as its Log recorded it; `null` for one that was not recorded. */
export type RanView = {
  /** The Vinaya release that started the run. */
  release: string | null
  /** The engine that drove it, its name and version. */
  engine: string | null
  /** The loop's id, which carries its own version. */
  loop: string | null
  /** The version of the rules the loop followed. */
  rules: string | null
}

export type TaskView = {
  task: number
  title: string | null
  /** Set while nothing has run the task: it is starting, or its start failed. Absent for every other task. */
  start?: 'starting' | 'failed'
  /** Start-record fields, optional on earlier version-one frames. */
  trackerUrl?: string | null
  tracker?: string | null
  group?: string | null
  milestone?: string | null
  sources?: string[]
  /** When the current run started, from its started record; `null` when unknown. */
  startedAt?: number | null
  /** The round limit the current run recorded; `null` when it recorded none. */
  roundLimit?: number | null
  /** What ran the current run; `null` or absent when its start is unknown. */
  ran?: RanView | null
  /** When the task first ended ready in the current run; `null` while it is not ready. */
  readyAt?: number | null
  /** Total ms waited on a person over the waits that have ended in the current run; the open wait is not in it. */
  waitedMs?: number
  state: TaskStateName
  amber: boolean
  reason: string | null
  decision: string | null
  pr: number | null
  /** Recorded web address, absent on earlier version-one frames. */
  prUrl?: string | null
  /** The pull request's state; `null` while the task has no pull request. */
  prState: PullRequestStateName | null
  /** When the loop recorded the pull request merged or closed; `null` while it is neither. */
  prStateSince: number | null
  nowLine: string
  lastSign: number
  whoActs: string
  command: string | null
  model: string | null
  /** The machine the newest loop record came from; `null` when unknown. A bounded display name, never a path. */
  machine: string | null
  /** The reviewer roles the loop's policy named; empty when none was read. */
  reviewerRoles: string[]
  /** When the current wait for a person began; `null` when the task is not waiting or the time is unknown. */
  attentionSince: number | null
  /** The zone every time of this task is read in; absent on earlier frames, which read as UTC. */
  timeZone?: string
  /** The newest narrated events, oldest first. */
  story: StoryEntryView[]
  rounds: RoundView[]
  tokens: TokensView
}

export type ConnectionName = 'opening' | 'catching-up' | 'live' | 'reconnecting' | 'stopped' | 'unavailable'

export type StatusView = {
  live: boolean
  connection: ConnectionName
  reason: string | null
  /** The whole Log was read and no record names a task; absent otherwise, and on earlier version-one frames. */
  holdsNoTask?: boolean
}
export type CoverageView = { complete: boolean; limits: { kind: string; detail: string }[] }

/**
 * One repository: an opaque id, its remote's name, the coverage and connection of its picture, and its tasks.
 */
export type RepositoryView = {
  id: string
  remote: string | null
  status: StatusView
  coverage: CoverageView
  /** The zone every time of this repository is read in (the machine the Brain runs on); absent on earlier frames. */
  timeZone?: string
  tasks: TaskView[]
}

export type ServerMessage =
  | { v: 1; type: 'snapshot'; generation: number; repositories: RepositoryView[] }
  | { v: 1; type: 'task'; generation: number; repository: string; task: TaskView }
  | { v: 1; type: 'status'; generation: number; repository: string; status: StatusView; coverage: CoverageView }
  | { v: 1; type: 'keepalive' }

export type ClientMessage = { v: 1; type: 'resync' }

const CONNECTIONS: readonly string[] = ['opening', 'catching-up', 'live', 'reconnecting', 'stopped', 'unavailable']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isNullableInt = (v: unknown): boolean => v === null || isInt(v)
const isNullableText = (v: unknown): boolean => v === null || typeof v === 'string'

const isBoundedText = (v: unknown): v is string => typeof v === 'string' && v.length <= TEXT_MAX
const isNullableBoundedText = (v: unknown): boolean => v === null || isBoundedText(v)
const isNullableTime = (v: unknown): boolean => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0)
const isUnsignedSafeInteger = (v: unknown): v is number => isInt(v) && Number.isSafeInteger(v) && v >= 0

export function isPullRequestUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > PR_URL_MAX || !/^https?:\/\//i.test(v) || /\s/.test(v)) return false
  try {
    const url = new URL(v)
    return url.username === '' && url.password === ''
  } catch {
    return false
  }
}

function isFindingCounts(v: unknown): boolean {
  if (v === null) return true
  if (
    !isRecord(v) ||
    !isUnsignedSafeInteger(v.blocking) ||
    !isUnsignedSafeInteger(v.nonBlocking) ||
    !isUnsignedSafeInteger(v.unclassified)
  ) {
    return false
  }
  if (v.severities === undefined) return true
  if (!isRecord(v.severities)) return false
  const buckets = Object.entries(v.severities)
  return (
    buckets.length <= FINDING_SEVERITIES_MAX &&
    buckets.every(([severity, count]) => FINDING_SEVERITY_PATTERN.test(severity) && isUnsignedSafeInteger(count))
  )
}

function isReviewer(v: unknown): v is ReviewerView {
  return (
    isRecord(v) &&
    isBoundedText(v.role) &&
    (v.outcome === 'approve' || v.outcome === 'changes_requested' || v.outcome === 'not_reviewed') &&
    (v.blocking === null || isUnsignedSafeInteger(v.blocking)) &&
    (v.findings === undefined || isFindingCounts(v.findings)) &&
    typeof v.shared === 'boolean'
  )
}

/** A time or length in ms: absent on an earlier frame, else a finite non-negative number or `null`. */
const isOptionalTime = (v: unknown): boolean => v === undefined || isNullableTime(v)
const isCount = (v: unknown): boolean => isInt(v) && (v as number) >= 0

function isSeat(v: unknown): boolean {
  return (
    isRecord(v) &&
    isBoundedText(v.seat) &&
    typeof v.state === 'string' &&
    (SEAT_STATE_NAMES as readonly string[]).includes(v.state) &&
    isOptionalTime(v.startedAt) &&
    isOptionalTime(v.endedAt) &&
    (v.turns === undefined || (Array.isArray(v.turns) && v.turns.length <= TURNS_PER_SEAT_MAX && v.turns.every(isTurn)))
  )
}

function isTurn(v: unknown): boolean {
  return (
    isRecord(v) &&
    typeof v.state === 'string' &&
    (SEAT_STATE_NAMES as readonly string[]).includes(v.state) &&
    isNullableTime(v.startedAt) &&
    isNullableTime(v.endedAt)
  )
}

function isTokens(v: unknown): boolean {
  if (!isRecord(v)) return false
  const roles = Object.entries(v)
  return (
    roles.length <= ROLES_PER_ROUND_MAX &&
    roles.every(
      ([role, t]) =>
        isBoundedText(role) &&
        isRecord(t) &&
        (t.input === null || isCount(t.input)) &&
        (t.output === null || isCount(t.output)) &&
        isCount(t.unknownTurns)
    )
  )
}

function isAdviceSession(v: unknown): boolean {
  return (
    isRecord(v) &&
    typeof v.state === 'string' &&
    (ADVICE_STATE_NAMES as readonly string[]).includes(v.state) &&
    [v.agent, v.model, v.outcome, v.reason].every(isNullableBoundedText) &&
    [v.startedAt, v.endedAt, v.durationMs, v.inputTokens, v.outputTokens, v.cacheReadInputTokens].every(isNullableTime)
  )
}

// The words are only bounded here: a newer server may name one this page does not know.
function isAdvice(v: unknown): boolean {
  return (
    isRecord(v) &&
    typeof v.asked === 'boolean' &&
    typeof v.open === 'boolean' &&
    isNullableBoundedText(v.reason) &&
    isAdviceSession(v.advisor) &&
    isAdviceSession(v.checker) &&
    (v.decision === null ||
      (isRecord(v.decision) && isBoundedText(v.decision.decision) && isNullableTime(v.decision.at)))
  )
}

function isRound(v: unknown): boolean {
  return (
    isRecord(v) &&
    (v.tokens === undefined || isTokens(v.tokens)) &&
    (v.findings === undefined || isFindingCounts(v.findings)) &&
    Array.isArray(v.reviewers) &&
    v.reviewers.every(isReviewer) &&
    Array.isArray(v.seats) &&
    v.seats.length <= SEATS_PER_ROUND_MAX &&
    v.seats.every(isSeat) &&
    (v.advice === undefined ||
      (Array.isArray(v.advice) && v.advice.length <= ADVICE_PER_ROUND_MAX && v.advice.every(isAdvice)))
  )
}

function isStoryEntry(v: unknown): v is StoryEntryView {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    STORY_ID_PATTERN.test(v.id) &&
    isNullableTime(v.at) &&
    typeof v.kind === 'string' &&
    (NARRATION_KIND_NAMES as readonly string[]).includes(v.kind) &&
    isBoundedText(v.text) &&
    typeof v.personNeeded === 'boolean' &&
    isNullableBoundedText(v.command) &&
    isOptionalTime(v.lengthMs)
  )
}

function isStatus(v: unknown): v is StatusView {
  return (
    isRecord(v) &&
    typeof v.live === 'boolean' &&
    typeof v.connection === 'string' &&
    CONNECTIONS.includes(v.connection) &&
    isNullableText(v.reason) &&
    (v.holdsNoTask === undefined || typeof v.holdsNoTask === 'boolean')
  )
}

function isCoverage(v: unknown): v is CoverageView {
  return (
    isRecord(v) &&
    typeof v.complete === 'boolean' &&
    Array.isArray(v.limits) &&
    v.limits.every((l) => isRecord(l) && typeof l.kind === 'string' && typeof l.detail === 'string')
  )
}

/** A zone name the runtime's own time-zone data knows, e.g. `Asia/Bangkok` or `UTC`. */
function isTimeZone(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: v })
    return true
  } catch {
    return false
  }
}

function isRan(v: unknown): v is RanView {
  return isRecord(v) && [v.release, v.engine, v.loop, v.rules].every(isNullableText)
}

function isTask(v: unknown): v is TaskView {
  return (
    isRecord(v) &&
    isInt(v.task) &&
    isNullableText(v.title) &&
    (v.start === undefined || v.start === 'starting' || v.start === 'failed') &&
    (v.trackerUrl === undefined || isNullableText(v.trackerUrl)) &&
    (v.tracker === undefined || isNullableText(v.tracker)) &&
    (v.group === undefined || isNullableText(v.group)) &&
    (v.milestone === undefined || isNullableText(v.milestone)) &&
    (v.sources === undefined ||
      (Array.isArray(v.sources) && v.sources.every((source) => typeof source === 'string'))) &&
    isOptionalTime(v.startedAt) &&
    (v.roundLimit === undefined ||
      v.roundLimit === null ||
      (isInt(v.roundLimit) && v.roundLimit >= 1 && v.roundLimit <= ROUND_LIMIT_MAX)) &&
    (v.ran === undefined || v.ran === null || isRan(v.ran)) &&
    isOptionalTime(v.readyAt) &&
    (v.waitedMs === undefined || (typeof v.waitedMs === 'number' && Number.isFinite(v.waitedMs) && v.waitedMs >= 0)) &&
    typeof v.state === 'string' &&
    (TASK_STATE_NAMES as readonly string[]).includes(v.state) &&
    typeof v.amber === 'boolean' &&
    isNullableText(v.reason) &&
    isNullableText(v.decision) &&
    isNullableInt(v.pr) &&
    (v.prUrl === undefined || v.prUrl === null || isPullRequestUrl(v.prUrl)) &&
    (v.prState === null ||
      (typeof v.prState === 'string' && (PULL_REQUEST_STATE_NAMES as readonly string[]).includes(v.prState))) &&
    isNullableTime(v.prStateSince) &&
    typeof v.nowLine === 'string' &&
    typeof v.lastSign === 'number' &&
    typeof v.whoActs === 'string' &&
    isNullableText(v.command) &&
    isNullableText(v.model) &&
    isNullableBoundedText(v.machine) &&
    Array.isArray(v.reviewerRoles) &&
    v.reviewerRoles.length <= REVIEWER_ROLES_MAX &&
    v.reviewerRoles.every(isBoundedText) &&
    isNullableTime(v.attentionSince) &&
    (v.timeZone === undefined || isTimeZone(v.timeZone)) &&
    Array.isArray(v.story) &&
    v.story.length <= STORY_PER_TASK_MAX &&
    v.story.every(isStoryEntry) &&
    Array.isArray(v.rounds) &&
    v.rounds.every(isRound) &&
    isRecord(v.tokens)
  )
}

function isRepository(v: unknown): v is RepositoryView {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    isNullableText(v.remote) &&
    isStatus(v.status) &&
    isCoverage(v.coverage) &&
    (v.timeZone === undefined || isTimeZone(v.timeZone)) &&
    Array.isArray(v.tasks) &&
    v.tasks.length <= TASKS_PER_REPOSITORY_MAX &&
    v.tasks.every(isTask)
  )
}

/** Reads one server frame; `null` for anything that is not exactly a version-1 message of a known type. */
export function parseServerMessage(text: string): ServerMessage | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw) || raw.v !== PROTOCOL_VERSION) return null
  switch (raw.type) {
    case 'keepalive':
      return { v: 1, type: 'keepalive' }
    case 'snapshot':
      return isInt(raw.generation) && Array.isArray(raw.repositories) && raw.repositories.every(isRepository)
        ? { v: 1, type: 'snapshot', generation: raw.generation, repositories: raw.repositories as RepositoryView[] }
        : null
    case 'task':
      return isInt(raw.generation) && typeof raw.repository === 'string' && isTask(raw.task)
        ? { v: 1, type: 'task', generation: raw.generation, repository: raw.repository, task: raw.task }
        : null
    case 'status':
      return isInt(raw.generation) &&
        typeof raw.repository === 'string' &&
        isStatus(raw.status) &&
        isCoverage(raw.coverage)
        ? {
            v: 1,
            type: 'status',
            generation: raw.generation,
            repository: raw.repository,
            status: raw.status,
            coverage: raw.coverage
          }
        : null
    default:
      return null
  }
}

// ---------------------------------------------------------------------------
// The terminal endpoint: one task's terminal lines, over plain HTTP, never on the WebSocket

/** One task's terminal lines, paged after a cursor: `GET <route>?owner=<owner>&repo=<repo>&task=<n>&after=<cursor>`. */
/** The Log's record name for a tool step, whose finished line ends with its length; a test holds it equal to the Log's. */
export const STEP_RECORD_NAME = 'execute_tool'

export const TERMINAL_ROUTE = '/api/mission-control/terminal'
/** The most terminal lines one page carries. */
export const TERMINAL_PAGE_MAX = 500
/** The marks a terminal line carries: the shell follower's own. */
export const TERMINAL_MARK_NAMES = ['working', 'done', 'failed', 'waiting', 'round'] as const
export type TerminalMarkName = (typeof TERMINAL_MARK_NAMES)[number]

/**
 * One terminal line, as `vinaya task status --follow` words it: `n` is its number in the task's record order (the
 * cursor), `at` its recorded time, `seat` the seat's title (`Loop` for the loop's own lines), `round` its round when
 * recorded, and `detail` a failed step's first error line. A step's file or command reaches the page only here.
 */
export type TerminalLineView = {
  n: number
  /** The source record and its Log position, absent on earlier terminal pages. */
  recordName?: string
  position?: number
  at: number
  mark: TerminalMarkName
  seat: string
  round: number | null
  words: string
  detail: string | null
}

/** A test run still going: its files done, of its total when known, and how many of them failed. */
export type TerminalTestCountView = { done: number; total: number | null; failed: number }

/**
 * One page of a task's terminal: the lines after the cursor, oldest first; `next`, the cursor to ask from next;
 * `more`, whether lines after this page are already held; and `leftOut`, how many lines after the cursor were dropped
 * to keep the task's bound, so the page never reads as complete when it is not.
 */
export type TerminalPageView = {
  lines: TerminalLineView[]
  next: number
  more: boolean
  leftOut: number
  /** The count of the test run going now, whatever lines the page holds; absent when none is. */
  tests?: TerminalTestCountView
  /** Changes when the server corrects the provisional terminal suffix. */
  revision?: number
}

function isTerminalLine(v: unknown): v is TerminalLineView {
  return (
    isRecord(v) &&
    isInt(v.n) &&
    v.n > 0 &&
    ((v.recordName === undefined && v.position === undefined) ||
      (isBoundedText(v.recordName) && isUnsignedSafeInteger(v.position))) &&
    typeof v.at === 'number' &&
    Number.isFinite(v.at) &&
    typeof v.mark === 'string' &&
    (TERMINAL_MARK_NAMES as readonly string[]).includes(v.mark) &&
    isBoundedText(v.seat) &&
    isNullableInt(v.round) &&
    isBoundedText(v.words) &&
    isNullableBoundedText(v.detail)
  )
}

function isTestCount(v: unknown): v is TerminalTestCountView {
  return isRecord(v) && isCount(v.done) && (v.total === null || isCount(v.total)) && isCount(v.failed)
}

/** Reads one terminal page; `null` for anything that is not exactly one, with every line bounded and in order. */
export function parseTerminalPage(text: string): TerminalPageView | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw) || !Array.isArray(raw.lines) || raw.lines.length > TERMINAL_PAGE_MAX) return null
  if (!raw.lines.every(isTerminalLine) || !isInt(raw.next) || raw.next < 0) return null
  if (typeof raw.more !== 'boolean' || !isInt(raw.leftOut) || raw.leftOut < 0) return null
  if (raw.revision !== undefined && !isUnsignedSafeInteger(raw.revision)) return null
  if (raw.tests !== undefined && !isTestCount(raw.tests)) return null
  const lines = raw.lines as TerminalLineView[]
  if (lines.some((line, i) => i > 0 && line.n <= (lines[i - 1] as TerminalLineView).n)) return null
  return {
    lines,
    next: raw.next,
    more: raw.more,
    leftOut: raw.leftOut,
    ...(raw.tests === undefined
      ? {}
      : { tests: { done: raw.tests.done, total: raw.tests.total, failed: raw.tests.failed } }),
    ...(raw.revision === undefined ? {} : { revision: raw.revision })
  }
}

/** Reads one browser frame. The only message the server accepts is `resync`; every other shape is refused. */
export function parseClientMessage(text: string): ClientMessage | null {
  if (text.length > CLIENT_MESSAGE_MAX_BYTES) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw) || raw.v !== PROTOCOL_VERSION || raw.type !== 'resync') return null
  if (Object.keys(raw).length !== 2) return null
  return { v: 1, type: 'resync' }
}
