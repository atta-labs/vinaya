/**
 * Mission Control's picture: the shape the reading (`./reading.ts`) works the
 * Log's events into. Plain data only — no class, no function, no `Date` — so
 * a picture is copied, compared and sent over a stream as it is. Every time
 * shown on the board is milliseconds since the epoch, as the caller handed it
 * in; nothing here reads a clock.
 *
 * The eight states and the rules that pick one are in `./README.md`.
 */

import { EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk/catalogue'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { MISSION_CONTROL_DEFAULT_MINUTES } from '@harness/kernel/config/schema/mission-control-defaults'
import type { NarrationKind } from '@harness/kernel/log/client/narration'
import {
  type RecordMemory,
  type Stage,
  STILL_IN_STAGE_EVERY_MINUTES,
  stillInStageWords,
  type TerminalLine
} from '../record-lines'

/** The eight states, in the order a screen lists them: the first needs a person most. */
export const TASK_STATES = [
  'needs_you',
  'presumed_dead',
  'stopped_itself',
  'needs_a_look',
  'running',
  'ready_to_merge',
  'merged',
  'closed'
] as const
export type TaskState = (typeof TASK_STATES)[number]

/** A merged or closed task leaves the picture this long after the loop's record of the end. */
export const CHANGE_LEAVES_AFTER_MS = 60 * 60_000

/** Feed entries and terminal lines kept per task. */
export const FEED_CAP = 200
export const TERMINAL_CAP = 5_000

/** What one seat is doing in one round, as the board's glyphs show it. */
export const SEAT_STATES = [
  'not_started',
  'working',
  'done',
  'changes_requested',
  'needs_you',
  'no_word',
  'no_verdict'
] as const
export type SeatState = (typeof SEAT_STATES)[number]

/**
 * One seat of a round: the seat's recorded name and its state, and its agent turn's start and end time (ms). A turn
 * still running has a start and no end; a turn never seen has neither. The reading always sets both; absent on a
 * picture built without them reads as `null`.
 */
export type SeatPicture = {
  seat: string
  state: SeatState
  startedAt?: number | null
  endedAt?: number | null
  /**
   * Every agent turn the seat took in this round, oldest first, at most `TURNS_PER_SEAT_MAX`: the newest are kept. The
   * last one is the turn `startedAt` and `endedAt` describe. A turn whose end was never recorded keeps `null`.
   */
  turns?: SeatTurn[]
}

/** One agent turn of a seat: how it stands and when it ran. */
export type SeatTurn = { state: SeatState; startedAt: number | null; endedAt: number | null }

/** The most turns one seat of one round keeps. */
export const TURNS_PER_SEAT_MAX = 20

/** Where a task's pull request stands: in review, approved by every reviewer, merged, or closed without merging. */
export const PULL_REQUEST_STATES = ['in_review', 'approved', 'merged', 'closed'] as const
export type PullRequestState = (typeof PULL_REQUEST_STATES)[number]

/** A loop silent this long is shown with its amber warning while it still reads as running: one heartbeat interval. */
export const AMBER_AFTER_MS = MISSION_CONTROL_DEFAULT_MINUTES.quiet * 60_000
/** A loop silent this long, with no exit recorded, is presumed dead: two heartbeat intervals. */
export const PRESUMED_DEAD_AFTER_MS = MISSION_CONTROL_DEFAULT_MINUTES.presumedDead * 60_000

/** Counts of a set of findings by how the review policy treated them, and by reported severity. Never a finding's text. */
export type FindingCounts = {
  blocking: number
  nonBlocking: number
  /** Findings whose record names no policy treatment: neither blocking nor non-blocking is claimed for them. */
  unclassified: number
  /** How many findings carried each reported severity, as reported. */
  severities: Record<string, number>
}

/**
 * One record of the Log's OpenTelemetry model as the record reading takes it: the record as the log SDK's reader
 * handed it, its position in the Log, and the time it was received. Position is the order — never the time.
 */
export type RecordEvent = {
  position: number
  receivedAt: number
  record: OtelRecord
}

export type ReviewerOutcome = 'approve' | 'changes_requested' | 'not_reviewed'

/**
 * One reviewer's verdict in one round. `findings` is that reviewer's own
 * counts only when the record says which reviewer reported them; otherwise it
 * is `null`, `shared` is `true`, and the round's own `findings` hold the
 * counts every reviewer of the round shares. `blocking` is the reviewer's own
 * blocking count whenever a record states it, and `null` when no record
 * says how many of the round's blocking findings were this reviewer's.
 */
export type ReviewerVerdict = {
  role: string
  outcome: ReviewerOutcome
  blocking: number | null
  findings: FindingCounts | null
  shared: boolean
}

/**
 * Pause codes the review loop writes that a person must answer. The loop pauses
 * on a Developer turn result with `developer_turn_<kind>`: `blocked` and
 * `needs_ruling` are escalations for the Principal, and `rejected`, `stale`
 * and `no_adapter` are infrastructure pauses. The Log narration's table words
 * all five and counts each as needing a person. A code known to neither that
 * table nor this list is not recognised and reads as needs a look.
 */
export const PERSON_NEEDED_PAUSE_CODES: readonly string[] = [
  'developer_turn_blocked',
  'developer_turn_needs_ruling',
  'developer_turn_rejected',
  'developer_turn_stale',
  'developer_turn_no_adapter'
]

/** What one role is doing in a round, from its dispatch records. */
export type AgentState = 'working' | 'done' | 'escalated' | 'failed'

/** What the Advisor, or the agent that checks its answer, is doing on one question of a pause. */
export const ADVICE_SESSION_STATES = ['not_started', 'working', 'done', 'no_word'] as const
export type AdviceSessionState = (typeof ADVICE_SESSION_STATES)[number]

/** The closed lists the words of an advice come from. A recorded word outside its list reads as `unknown`. */
export const ADVICE_ANSWER_WORDS: readonly string[] = ['ruling', 'person', 'refused', 'no_answer']
export const ADVICE_CHECK_WORDS: readonly string[] = ['holds', 'wrong', 'not_proven', 'unchecked']
export const ADVICE_DECISION_WORDS: readonly string[] = [
  'posted',
  'posted_changed',
  'other_ruling',
  'accepted',
  'dismissed'
]
/** Why a pause was not asked about, or why a session ended as it did. */
export const ADVICE_REASON_WORDS: readonly string[] = [
  // not asked
  'switched_off',
  'not_set',
  'no_question',
  'person_only',
  'host_paused',
  'daily_limit',
  'unreadable',
  // a session that gave no answer
  'usage_limit',
  'sign_in_refused',
  'agent_missing',
  'timed_out',
  'cancelled',
  'context_exhausted',
  'resumed',
  'missing',
  'provider_error',
  // an answer refused
  'malformed',
  'incoherent',
  'uncited',
  'unverified',
  'outside_surface',
  'html_comment',
  'repeats_message',
  // a check left unmade
  'interrupted',
  'unusable'
]

/** The most advice entries one round keeps: the newest. */
export const ADVICE_PER_ROUND_MAX = 16

/** One session on a question: the Advisor's, or the checking agent's. A figure not recorded is `null`, never zero. */
export type AdviceSession = {
  state: AdviceSessionState
  agent: string | null
  model: string | null
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
  inputTokens: number | null
  outputTokens: number | null
  cacheReadInputTokens: number | null
  outcome: string | null
  reason: string | null
}

/**
 * One question of a pause, and what the Advisor did with it. The Advisor and the checking agent are not seats of the
 * round: they count in none of its turns, verdicts, tokens or time.
 */
export type AdviceEntry = {
  /** The key of the pause's question. */
  key: string
  /** `null` when the question was not asked of the Advisor. */
  adviceId: string | null
  asked: boolean
  /** Why it was not asked; `null` when it was, or no reason was recorded. */
  reason: string | null
  /** Whether this is the question of the pause that is open now. */
  open: boolean
  advisor: AdviceSession
  checker: AdviceSession
  /** The person's newest decision on the advice; `null` while none is recorded. */
  decision: { decision: string; at: number | null } | null
  /** The records read of the two sessions, and what has happened to the pause and its run. */
  answered: boolean
  checked: boolean
  pauseEnded: boolean
  runOver: boolean
}

/** The Developer's stated confidence at the round's gate read; `null` on the round when none was read. */
export type Confidence = {
  /** A whole number 0–100, or `null` when the statement was missing or malformed. */
  value: number | null
  unavailable: boolean
  extraTurnSpent: boolean
}

export type RoundPicture = {
  n: number
  startedAt: number | null
  endedAt: number | null
  /** The round's own wall time as its end record states it; `null` until it ends. */
  wallMs: number | null
  /** The recorded time of the round's first start; absent until one is read. */
  openedAt?: number | null
  /** The recorded time of the round's newest close; absent until it closes. */
  closedAt?: number | null
  /** A close that stated green, and whether a review was recorded after it; absent for every other close. */
  greenClose?: { wallMs: number | null; reviewedAfter: boolean }
  outcome: 'green' | 'changes_requested' | 'escalated' | null
  /** Whether the round's checks passed at its newest gate read; `null` before one. */
  checksGreen: boolean | null
  agents: Record<string, AgentState>
  /**
   * The round's seats in the order they are shown: the run's recorded seats first, then any other seat by its
   * recorded name. Empty when no record of the round named a seat.
   */
  seats: SeatPicture[]
  confidence: Confidence | null
  reviewers: ReviewerVerdict[]
  /** Every finding of the round, from its verdicts read; `null` before one. */
  findings: FindingCounts | null
  /**
   * Tokens by role from the agent spans of this round only; a role appears once one of its turns of the round
   * returned. The task's own totals (`TaskPicture.tokens`) also count spans that name no round.
   */
  tokens?: Record<string, RoleTokens>
  /** One entry for each question of a pause in this round, oldest first; absent while none is recorded. */
  advice?: AdviceEntry[]
}

/** Tokens one role spent on this task, summed over its turns whose usage was recorded. */
export type RoleTokens = {
  /** `null` while no turn of the role recorded its usage — unknown, never zero. */
  input: number | null
  output: number | null
  /** Turns whose usage was not recorded: when above zero, the sums cover only part of the role's work. */
  unknownTurns: number
}

/**
 * A task's bounded story entry. `id` comes from the record's stable identity or the clock's silence threshold.
 * The browser projection hashes it so a replay or reconnect keeps the same entry. `text` is the clock's warning
 * or the Log's narration generated from permitted facts (`permittedNarratable` in `./reading.ts`). `personNeeded` is the
 * reading's own classification of the event, and `command` the next command as the task stood when the event was
 * read — never a later task command.
 */
export type FeedLine = {
  id: string
  position: number | null
  /** As received, or the clock threshold for a silence warning. */
  at: number
  kind: NarrationKind
  text: string
  personNeeded: boolean
  command: string | null
  /** A record that says nothing of where the task is, such as the Advisor's: the now line passes over it. */
  aside?: boolean
  /** An entry made from an ended span: the span's length in ms, start to end. `null` for a point event or an unreadable span. */
  lengthMs?: number | null
}

/** The facts the state rules read. Each is set and cleared by the events the README names. */
export type RecordTime = Pick<OtelRecord, 'time' | 'writerId' | 'seq'> & { receivedAt: number }

export type TaskSignals = {
  /** The key of the question asked of a person about the pause that is open now. */
  pauseQuestion?: string
  /** The span of the open pause. */
  pauseSpan?: string
  /** The trace of the run that paused last, and whether that run is over. */
  pauseRun?: string
  pauseRunOver?: boolean
  /** The keys of the questions whose pause has ended, the newest `ADVICE_PER_ROUND_MAX`. */
  endedQuestions?: string[]
  /** The newest record that ended a pause: a record of the Advisor made before it belongs to a pause that has ended. */
  pauseEndedAt?: RecordTime
  /**
   * What the task's start says while nothing else of it is known: refused (with its kind), starting, or failed before
   * the first round. `trace` is the start record's own, which the failed end of its command shares.
   */
  start?: { at: RecordTime } & ({ as: 'refused'; kind: string } | { as: 'starting' | 'failed'; trace: string })
  /** An open pause: its code and three-value reason, as recorded, and its cause when it is one of the known causes. */
  pause: { code: string | null; reason: string | null; cause?: string } | null
  /** An open handoff to a person, apart from the infrastructure question. */
  handoff: { class: string; spanId?: string } | null
  /** Kept separately so an infrastructure question cannot replace another open question. */
  infrastructureHandoff?: { class: string; spanId: string }
  /** The newest turn start or usage-limit failure, and the reset it actually recorded. */
  usageLimit?: RecordTime & { resetAt: number | null }
  /**
   * A stop condition met and not yet followed by a new round, or the stopped end of a vibe task's newest review: its
   * condition, as recorded. A vibe review's ready end clears it. A stop from a vibe review also names its run and the
   * word that run's end records give for why, `null` while neither gives one.
   */
  stop: { condition: string; review?: { run: string; word: string | null } } | null
  /**
   * The vibe review run whose end was read last: the word its end records give, and `before`, the newest end of the
   * task when its first end record was read. Its two end records are one end, so neither is late because of the other.
   * A newer end of another kind drops it.
   */
  reviewEnd?: { run: string; word: string | null; before: number }
  /**
   * What each vibe review run's verdicts ask, by run: every refusal a request for a change, or a question open. A run
   * whose verdicts ask neither, or were not read, has no entry. The newest `REVIEW_VERDICTS_KEPT` are kept.
   */
  reviewVerdicts?: Record<string, 'change' | 'question'>
  /**
   * The loop ended ready: a green stop, a ready journal, or a finished driver; or a vibe task's newest review ended
   * ready. A vibe review's stopped end clears it.
   */
  endedReady: boolean
  /** The newest result of the pull request's checks, with its record's time; absent while none is recorded. */
  checks?: { result: 'green' | 'red' | 'pending' | 'skipped'; at: number }
  /** The approved run has ended: nothing more of it is on its way. */
  over?: boolean
  /** The newest driver exit, while no other loop record came after it. */
  exit: { reason: string; lastDecision: string; recordedAt?: RecordTime } | null
  /**
   * The recorded time of the newest end signal read (an exit, a stop, an ended-ready record or a pause). A record
   * recorded before it never clears a signal. Absent while no end signal has a readable time.
   */
  endedAt?: number
  /** The loop's latest resume, with the original log time and writer order for delayed stop and pause records. */
  resumedAt?: RecordTime
  /** The resume that ended a wait for a usage-limit reset: the pause's own question recorded before it is closed. */
  deferredQuestionClosedAt?: RecordTime
  /**
   * The wait a person is in, opened by the event that moved the task out of running: when that event was received
   * (`since` is `null` when its time was unknown). Every later event keeps it while the wait lasts, so a heartbeat or
   * a repeated record never restarts it. `null` while the task is running on events alone.
   */
  wait: { since: number | null } | null
  /** The loop's own record that the pull request was merged or closed without merging, with that record's time. */
  change: { state: 'merged' | 'closed'; at: number } | null
}

/** What ran a task, each as recorded; `null` for one its record does not name. */
export type RanPicture = {
  /** The Vinaya release that started the run. */
  release: string | null
  /** The engine that drove it, its name and version. */
  engine: string | null
  /** The loop's id, which carries its own version. */
  loop: string | null
  /** The version of the rules the loop followed. */
  rules: string | null
}

export type TaskPicture = {
  /** The task Issue. */
  task: number
  /** The task Issue's title as the loop recorded it at start; `null` when no start record carried one. */
  title: string | null
  /** Start-record fields. The reading supplies nulls and an empty list for runs without them. */
  trackerUrl?: string | null
  tracker?: string | null
  group?: string | null
  milestone?: string | null
  sources?: string[]
  /** The time of the current run's started record (ms); `null` when that record is unread or carried no time. */
  startedAt?: number | null
  /** The round limit the current run recorded at its start; `null` when it recorded none. */
  roundLimit?: number | null
  /** What ran the current run, as its started record names it; `null` when that record is unread. */
  ran?: RanPicture | null
  /** The time of the record that first made the ended-ready signal true in the current run; `null` while not ready. */
  readyAt?: number | null
  /** Total ms the task waited on a person over waits that ended in the current run; the open wait is not in it. */
  waitedMs?: number
  state: TaskState
  /** A running task silent for five minutes or more. Only ever `true` while `state` is `running`. */
  amber: boolean
  /** Why the task is in its state, as recorded: the pause or stop code, or the handoff class. `null` when the state needs none. */
  reason: string | null
  /** For `needs_a_look` only: the loop's last decision, word for word. */
  decision: string | null
  rounds: RoundPicture[]
  pr: number | null
  /** The web address recorded when the pull request opened. */
  prUrl: string | null
  /** The pull request's state; `null` while the task has no pull request. */
  prState: PullRequestState | null
  /** When the loop recorded the pull request merged or closed; `null` while it is neither. */
  prStateSince: number | null
  /** One short line saying what is happening now. */
  nowLine: string
  /** When the newest event of this task was received. */
  lastSign: number
  /** Who has to act next: `'the Principal'`, or `'the loop'` while it runs on its own. */
  whoActs: string
  /** The exact command the one who acts runs, or `null` when the Log does not hold what a command would need. */
  command: string | null
  feed: FeedLine[]
  /** By role; a role appears once one of its turns returned. */
  tokens: Record<string, RoleTokens>
  /** The Developer's model: the newest one its dispatches named, else the one the loop's policy named. */
  model: string | null
  /** Every role's model, the same way. */
  models: Record<string, string>
  /**
   * When the current wait for a person began, as the event that opened it was received; `null` when the task is
   * running or that time is unknown. A presumed-dead task's wait began when its silence crossed the ten-minute line.
   */
  attentionSince: number | null
  /** The machine the newest loop record came from. */
  machine: string | null
  /** The reviewer roles the loop's policy named; empty when no start record was read. */
  reviewerRoles: string[]
  /** The seats the run recorded at its start, the Developer's first; empty when no start record was read. */
  runSeats: string[]
  /** The loops recorded for this task. */
  loopIds: string[]
  signals: TaskSignals
  /** The newest gate read of each round, kept so a round's end line states its confidence as the terminal does. */
  gateReads: Record<string, Record<string, unknown>>
  /**
   * The task's record-backed terminal lines, oldest first: every record the shell follower prints, through the same translation
   * (`../record-lines.ts`), steps with their file or command included. Kept apart from the story and never on the live
   * picture the board receives; only the terminal endpoint serves them.
   */
  terminal: TerminalEntry[]
  /** Consecutive clock lines share one range. They are expanded only when a terminal page reads them. */
  terminalStageRanges?: TerminalStageRange[]
  /** Changes when a provisional terminal suffix is replaced. */
  terminalRevision?: number
  /** Terminal lines dropped from the front to keep the bound: the first kept line is number `terminalLeftOut + 1`. */
  terminalLeftOut: number
  /** What the terminal translation remembers of the task's earlier records. */
  terminalMemory: RecordMemory
  /** The open stage and the last five-minute step added to the terminal. */
  terminalStage: TerminalStage | null
  /** The test runs still going, the one heard from last at the end. Counted apart from the lines, which are bounded. */
  terminalTestRuns?: TerminalTestRun[]
  /** Most recent emitted threshold for each warning, independent of feed retention. */
  silenceWarnings?: { amber?: number; dead?: number }
  /**
   * Set while no start of the task has been read and every record read of it arrived late: `session` when all of
   * them are an agent session's own, else `work`. Absent once a start or a record that was not late is read.
   */
  lateOnly?: 'session' | 'work'
}

/** A test run still going, as its records count it: `key` names the run, `trace` the loop run it belongs to. */
export type TerminalTestRun = { key: string; trace: string; done: number; total: number | null; failed: number }

/** The count of the test run heard from last; `null` when none is going, or the task itself is not running. */
export function terminalTestCount(task: TaskPicture): Pick<TerminalTestRun, 'done' | 'total' | 'failed'> | null {
  const run = task.state === 'running' ? task.terminalTestRuns?.at(-1) : undefined
  return run === undefined ? null : { done: run.done, total: run.total, failed: run.failed }
}

/** The append cursor and source record of a terminal line, with a stable identity for a clock line. */
export type TerminalEntry = TerminalLine & { n: number; recordName: string; position: number; id?: string }

export type TerminalStage = {
  stage: Stage
  round: number
  at: number
  position: number
  reported: number
  /** Steps already assigned permanent cursors before a later record. */
  sealed?: number
}

export type TerminalStageRange = {
  stage: TerminalStage
  first: number
  last: number
}

export const STAGE_STEP_MS = STILL_IN_STAGE_EVERY_MINUTES * 60_000
export const TERMINAL_CURSOR_MAX = 999_999_999_999_999

/** The cursor of the newest record or completed stage line. */
export function committedTerminalEnd(task: TaskPicture): number {
  return Math.max(task.terminal.at(-1)?.n ?? 0, task.terminalStageRanges?.at(-1)?.last ?? 0, task.terminalLeftOut)
}

export function terminalEnd(task: TaskPicture): number {
  const stage = task.terminalStage
  return committedTerminalEnd(task) + (stage ? stage.reported - (stage.sealed ?? 0) : 0)
}

export function terminalCutoff(task: TaskPicture): number {
  return Math.max(task.terminalLeftOut, terminalEnd(task) - TERMINAL_CAP)
}

/** Yields record and clock lines in cursor order, starting after both the requested cursor and the retention cutoff. */
export function* terminalEntriesAfter(task: TaskPicture, after: number): IterableIterator<TerminalEntry> {
  let cursor = Math.max(after, terminalCutoff(task))
  const stage = task.terminalStage
  const end = committedTerminalEnd(task)
  const last = terminalEnd(task)
  const committed = task.terminalStageRanges ?? []
  const ranges = stage && last > end ? [...committed, { stage, first: end + 1, last }] : committed
  let i = task.terminal.findIndex((line) => line.n > cursor)
  let j = ranges.findIndex((range) => range.last > cursor)
  while (i >= 0 || j >= 0) {
    const record = task.terminal[i]
    const range = ranges[j]
    if (record && (!range || record.n < range.first)) {
      yield record
      cursor = record.n
      i = i + 1 < task.terminal.length ? i + 1 : -1
      continue
    }
    if (!range) break
    const stage = range.stage
    for (let n = Math.max(cursor + 1, range.first); n <= range.last; n += 1) {
      const step = stage.reported - (range.last - n)
      yield {
        id: `still-in:${task.task}:${stage.position}:${stage.at}:${step}`,
        n,
        recordName: E.stageChanged,
        position: stage.position,
        at: stage.at + step * STAGE_STEP_MS,
        mark: 'waiting',
        seat: 'Loop',
        round: stage.round,
        words: stillInStageWords(stage.stage, stage.round, step * STILL_IN_STAGE_EVERY_MINUTES),
        detail: null
      }
    }
    cursor = range.last
    j = j + 1 < ranges.length ? j + 1 : -1
  }
}

/** How long a run may say nothing before it is shown quiet, and before it is presumed dead. */
export type SilenceLimits = { quietMs: number; deadMs: number }

/** The limits of a picture that names none. */
export const DEFAULT_SILENCE: SilenceLimits = { quietMs: AMBER_AFTER_MS, deadMs: PRESUMED_DEAD_AFTER_MS }

export type Picture = {
  /** The repository's own limits; `DEFAULT_SILENCE` when absent. */
  silence?: SilenceLimits
  /** The time zone of the latest tick when the caller supplies one. */
  timeZone?: string
  /** The time of the newest tick; `null` before the first. */
  now: number | null
  /**
   * The highest position read. The caller delivers events in ascending
   * position order, so an event at or below it is treated as already read:
   * a late event at a lower position is counted as repeated, never read.
   */
  readThrough: number | null
  /** Records that could not be read: skipped, never guessed. The record reading's caller counts its own. */
  skipped: number
  /** Events delivered again at a position already read: changed nothing. */
  repeated: number
  /** Every task, in state order, then by task number. */
  tasks: TaskPicture[]
  /** Which task each loop belongs to. */
  loops: Record<string, number>
  /**
   * Tasks the picture holds off the board, by task number, with everything read of them so far. One kind has only a
   * merged or closed record, the other only an agent session's own records: a row of either would have no title, no
   * rounds and no pull request. A task joins `tasks` with all of it once a record that is not of its kind arrives. One
   * held with an end leaves an hour after it like any merged or closed task; of the session kind the newest
   * `HELD_SESSION_TASKS_KEPT` are kept. A task read only from records that arrived late, with no start and only its
   * silence to give it a state, is held too; the newest `HELD_LATE_TASKS_KEPT` of those are kept. Absent while none is
   * held; never part of what the page receives.
   */
  held?: Record<string, TaskPicture>
}

export function emptyPicture(): Picture {
  return { now: null, readThrough: null, skipped: 0, repeated: 0, tasks: [], loops: {} }
}
