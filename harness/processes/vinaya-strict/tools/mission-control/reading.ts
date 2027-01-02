/**
 * Mission Control's reading: the Log's OpenTelemetry records in, one picture
 * of every task out (`./picture.ts`, rules in `./README.md`). Two pure
 * functions and nothing else move a picture: `reduceRecord(picture, event)`
 * reads one record, and `tick(picture, now)` lets time pass. Neither reads a
 * clock, the disk or the network, and nothing here imports a Node built-in
 * itself; the imports are the log SDK (record names, the record type and its
 * narration), the kernel Log's table of pause reasons, and the one record
 * translation the shell follower shares (`../record-lines.ts`), which gives
 * each task its terminal lines apart from its story.
 *
 * It reads only the Log. A task enters the picture with a record of a run that
 * names its task; one known only from its end, or only from an agent session's
 * own records, is held off the board (`Picture.held`), as is one known only
 * from records that arrived late and that only silence would put in a state.
 */

import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S, spanName } from '@attalabs/vinaya-log-sdk/catalogue'
import { identityOf, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { type NarratableRecord, narrate as narrateRecord, type SeatNames } from '@attalabs/vinaya-log-sdk/narration'
import { pauseWords, reasonWaitsOn } from '@harness/kernel/log/client/narration'
import { emptyRecordMemory, isStage, rememberAgent, type Stage, translateRecord } from '../record-lines'
import {
  ADVICE_ANSWER_WORDS,
  ADVICE_CHECK_WORDS,
  ADVICE_DECISION_WORDS,
  ADVICE_PER_ROUND_MAX,
  ADVICE_REASON_WORDS,
  type AdviceEntry,
  type AdviceSession,
  type AdviceSessionState,
  CHANGE_LEAVES_AFTER_MS,
  committedTerminalEnd,
  FEED_CAP,
  type FeedLine,
  type FindingCounts,
  PERSON_NEEDED_PAUSE_CODES,
  type Picture,
  type SilenceLimits,
  DEFAULT_SILENCE,
  type PullRequestState,
  type RanPicture,
  type RecordEvent,
  type RecordTime,
  type ReviewerOutcome,
  type ReviewerVerdict,
  type RoleTokens,
  type RoundPicture,
  type SeatPicture,
  type SeatState,
  type SeatTurn,
  TURNS_PER_SEAT_MAX,
  STAGE_STEP_MS,
  TASK_STATES,
  type TaskPicture,
  type TaskState,
  TERMINAL_CAP,
  TERMINAL_CURSOR_MAX,
  type TerminalTestRun
} from './picture'

type Fields = Record<string, unknown>

/** The story's words for the stop a decided pause records just before itself. */
const PERSON_STOP_LINE = narrateRecord({
  kind: 'event',
  name: E.stopRuleMet,
  startTime: null,
  time: '0',
  attributes: { [A.rule]: 'person_stop' }
})?.text

/** The story's words for an open question to a person. */
const QUESTION_LINE = narrateRecord({
  kind: 'event',
  name: E.personAsked,
  startTime: null,
  time: '0',
  attributes: {}
})?.text

/** Whether a pause records a cause the loop answers itself, so the run goes on with no person asked. */
function retriesByItself(why: string | null, cause: string | undefined): boolean {
  return cause !== undefined && reasonWaitsOn(why, why, cause) === 'loop'
}

/**
 * The story with this record's line added. A pause the loop retries by itself takes out the stop for a person recorded
 * just before it, unless a question to a person is open.
 */
function storyWith(
  feed: readonly FeedLine[],
  entry: FeedLine,
  narratable: NarratableRecord,
  asked: boolean
): FeedLine[] {
  const retries =
    !asked &&
    narratable.name === E.pauseStarted &&
    retriesByItself(text(narratable.attributes[A.pauseWhy]), knownCause(narratable.attributes[A.pauseCause]))
  const kept = retries && feed.at(-1)?.text === PERSON_STOP_LINE ? feed.slice(0, -1) : feed
  return [...kept, entry].slice(-FEED_CAP)
}

const PRINCIPAL = 'the Principal'
const LOOP = 'the loop'
const NO_ONE = 'no one'
const SESSION = 'the session that made the change'

/** The most vibe review runs of a task whose verdicts it keeps. */
const REVIEW_VERDICTS_KEPT = 20

/** The words a vibe review records for why it stopped. */
const REVIEW_STOP_WORDS: ReadonlySet<string> = new Set([
  'review_refused',
  'review_missing',
  'secret_scan_not_passed',
  'source_unavailable',
  'input_changed',
  'publisher_not_allowed',
  'verdict_not_posted',
  'review_failed'
])

/**
 * The reason code of a task stopped by a vibe review. A refusal reads by what the verdicts of that same run ask; a
 * missing word, and one not known, reads as a failed review.
 */
function reviewStopCode({ signals }: TaskPicture): string | null {
  const review = signals.stop?.review
  if (review === undefined) return null
  const { run, word } = review
  if (word === 'review_refused') {
    const asks = signals.reviewVerdicts?.[run]
    if (asks === 'change') return 'review_change_requested'
    return asks === 'question' ? 'review_question' : word
  }
  return word !== null && REVIEW_STOP_WORDS.has(word) ? word : 'review_failed'
}

function whole(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** A short readable machine name from a record's `os.type`; `null` when the record carries none. */
function machineName(osType: unknown): string | null {
  const value = text(osType)?.trim()
  if (!value) return null
  const names: Record<string, string> = { darwin: 'mac', linux: 'linux', win32: 'windows' }
  const key = value.toLowerCase()
  return Object.hasOwn(names, key) ? (names[key] as string) : value.slice(0, 64)
}

function fieldsOf(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null
}

// ---------------------------------------------------------------------------
// The state rules

type Standing = Pick<TaskPicture, 'state' | 'amber' | 'reason' | 'decision'>

/** Who a pause waits on: a recorded cause comes before the reason code. */
function pauseWaitsOn(code: string | null, reason: string | null, cause?: string): 'person' | 'loop' | null {
  if (cause !== undefined) return reasonWaitsOn(code, reason, cause)
  return code !== null && PERSON_NEEDED_PAUSE_CODES.includes(code) ? 'person' : reasonWaitsOn(code, reason)
}

/**
 * Pause codes the narration words that, with no recorded cause, move no task: the task is read as it is for a code that
 * is not known.
 */
const WORDS_ONLY_PAUSE_CODES: ReadonlySet<string> = new Set([
  'developer_refusal_cap',
  'developer_blocked_recovery',
  'developer_forge_outage',
  'developer_rate_limited'
])

/** A record's pause cause when it is one of the closed list the narration words; any other value is left out. */
function knownCause(value: unknown): string | undefined {
  return typeof value === 'string' && pauseWords(null, null, value) !== null ? value : undefined
}

/** The reason of a pause with a recorded cause. A cause that is not known leaves a reason code its own sentence. */
function causeReason(code: string | null, cause: string): string {
  const words = pauseWords(null, null, cause)
  const unknown = words === pauseWords(null, null, 'unknown')
  return (unknown ? ownSentence(code) : null) ?? `paused: ${words}`
}

/**
 * The sentence a pause's code has of its own; `null` for none. `paused` is the reading's own stand-in for a code it does
 * not keep, so it says nothing of its own.
 */
function ownSentence(code: string | null): string | null {
  if (code === null || code === 'paused' || !Object.hasOwn(REASON_SENTENCES, code)) return null
  return REASON_SENTENCES[code] as string
}

function usageResetOf(task: TaskPicture): number | null {
  return task.signals.pause?.cause === 'usage-limit' ? (task.signals.usageLimit?.resetAt ?? null) : null
}

/** A driver that left, other than to wait out its pause or to start itself again, resumes nothing. */
function driverLeft(exit: TaskPicture['signals']['exit']): boolean {
  return exit !== null && exit.reason !== 'paused' && exit.reason !== 'reexec'
}

/** The reset the loop is still there to wait for: none once its driver has left. */
function usageWaitOf(task: TaskPicture): number | null {
  return driverLeft(task.signals.exit) ? null : usageResetOf(task)
}

/** Give the driver ten minutes after the reset or its latest sign to start work again. */
function usageWaitUntil(task: TaskPicture, reset: number): number {
  return Math.max(reset, task.lastSign) + DEFAULT_SILENCE.deadMs
}

/** The one state a task is in at `now`, from its signals and its last sign. `now` `null` (no tick yet) reads as no silence at all. */
export function standingOf(task: TaskPicture, now: number | null, limits: SilenceLimits = DEFAULT_SILENCE): Standing {
  const { pause, handoff, infrastructureHandoff, stop, endedReady, exit, change } = task.signals
  // The loop's own record that the pull request ended is the whole truth of the task: nothing after it competes.
  if (change) return { state: change.state, amber: false, reason: null, decision: null }
  // A refused start and a failed one have no run, so silence says nothing of them.
  const { start } = task.signals
  if (start?.as === 'refused')
    return { state: 'needs_a_look', amber: false, reason: refusalSentence(start.kind), decision: null }
  if (start?.as === 'failed')
    return { state: 'needs_a_look', amber: false, reason: START_FAILED_REASON, decision: null }
  const caused = pause?.cause === undefined ? null : causeReason(pause.code, pause.cause)
  const reset = usageWaitOf(task)
  const waitingForReset = reset !== null && (now ?? task.lastSign) <= usageWaitUntil(task, reset)
  const question = handoff ?? (waitingForReset ? undefined : infrastructureHandoff)
  if (question) {
    // An open pause says more of why the task waits than the kind of the question asked about it.
    const reason = caused ?? ownSentence(pause?.code ?? null) ?? reasonSentence(question.class)
    return { state: 'needs_you', amber: false, reason, decision: null }
  }
  if (waitingForReset) return { state: 'running', amber: false, reason: null, decision: null }
  if (pause) {
    const wordsOnly = pause.cause === undefined && WORDS_ONLY_PAUSE_CODES.has(pause.code ?? '')
    const waitsOn = wordsOnly ? null : pauseWaitsOn(pause.code, pause.reason, pause.cause)
    const recorded = pause.code ?? pause.reason
    if (waitsOn === 'person') {
      return { state: 'needs_you', amber: false, reason: caused ?? reasonSentence(recorded), decision: null }
    }
    if (waitsOn === null) {
      return {
        state: 'needs_a_look',
        amber: false,
        reason: reasonSentence(recorded),
        decision: exit?.lastDecision ?? recorded ?? 'paused'
      }
    }
  }
  // A pause with a cause that waits on the loop is retried by the run itself: no earlier stop or ready end decides it.
  if (caused === null) {
    if (stop) {
      const reason = reasonSentence(reviewStopCode(task) ?? stop.condition)
      return { state: 'stopped_itself', amber: false, reason, decision: null }
    }
    if (endedReady) {
      const waiting = readyWaitsFor(task)
      if (waiting === null) return { state: 'ready_to_merge', amber: false, reason: null, decision: null }
      // While its run goes on it is at work; once over, a person looks at what is still missing.
      if (task.signals.over) return { state: 'needs_a_look', amber: false, reason: waiting, decision: null }
    }
  }
  if (exit && exit.reason !== 'reexec') {
    // A driver that exited with nothing recorded that explains why: not
    // running, not silent, so a person reads its own last decision.
    return { state: 'needs_a_look', amber: false, reason: reasonSentence(exit.reason), decision: exit.lastDecision }
  }
  const silence = now === null ? 0 : Math.max(0, now - task.lastSign)
  if (silence >= limits.deadMs) return { state: 'presumed_dead', amber: false, reason: null, decision: null }
  return { state: 'running', amber: silence >= limits.quietMs, reason: null, decision: null }
}

/**
 * What an approved task still lacks to be ready to merge, as its now line says it: a pull request, or checks of it
 * that ran and passed. `null` when it lacks nothing. A result nothing records is never read as passed.
 */
function readyWaitsFor(task: TaskPicture): string | null {
  if (task.pr === null) return 'Approved. Waiting for the pull request.'
  const result = task.signals.checks?.result
  if (result === 'green') return null
  if (result === 'red') return 'Approved. The checks failed.'
  if (result === 'skipped') return 'Approved. No checks ran.'
  if (result === undefined && task.signals.over) return "Approved. The checks' result is not recorded."
  return 'Approved. Waiting for the checks.'
}

const isReady = (task: TaskPicture): boolean => task.signals.endedReady && readyWaitsFor(task) === null

function whoAndCommand(task: TaskPicture, state: TaskState): { whoActs: string; command: string | null } {
  // Neither a refusal's record nor a failed start's says what starts the task again.
  if (task.signals.start && task.signals.start.as !== 'starting') return { whoActs: PRINCIPAL, command: null }
  // an approved task that lacks its pull request or a passed check asks for no ruling
  const pr = state === 'needs_a_look' && task.signals.endedReady ? null : task.pr
  switch (state) {
    case 'running':
      return { whoActs: LOOP, command: null }
    case 'ready_to_merge':
      return { whoActs: PRINCIPAL, command: pr === null ? null : `gh pr merge ${pr} --squash` }
    case 'merged':
    case 'closed':
      return { whoActs: NO_ONE, command: null }
    case 'presumed_dead':
      // The Log holds no agent or branch to build the Engine's continue command from. `vinaya task status` lists
      // the task's state as its own run records it; its single-task form `vinaya task status <tranche> <n>` adds
      // the `vinaya task run` continue command only when that run is paused.
      return { whoActs: PRINCIPAL, command: pr === null ? null : 'vinaya task status' }
    default:
      // Only the session that made the change can answer a request for one: there is nothing for the Principal to run.
      if (state === 'stopped_itself' && reviewStopCode(task) === 'review_change_requested') {
        return { whoActs: SESSION, command: null }
      }
      return {
        whoActs: PRINCIPAL,
        command: pr === null ? null : `vinaya pr rule ${pr} --kind <kind> --file <ruling.md>`
      }
  }
}

/**
 * The fixed sentence for each code the loop records as a task's reason: a pause code, a stop condition, the kind of a
 * question to a person or a driver exit reason. A code with no sentence here reads as recorded.
 */
const REASON_SENTENCES: Record<string, string> = {
  escalation: 'paused: a role escalated a question',
  escalated: 'stopped: a role escalated a question',
  approved_repairs_spent: 'paused: the repair turns ran out without a green check',
  ready_push_failed: 'paused: the ready push failed three times',
  max_rounds: 'stopped: round limit',
  no_progress: 'stopped: the rounds made no progress',
  confidence: 'stopped: the stated confidence collapsed',
  reappearance: 'stopped: a resolved finding came back',
  repeat_finding: 'stopped: the same blocking finding stayed open',
  repeat_failure: 'stopped: the same failure happened twice',
  time_budget: 'stopped: time budget passed',
  infrastructure: `paused: ${pauseWords('infrastructure')}`,
  no_push: 'paused: work was left unpushed',
  objectives_changed: 'paused: the objectives changed during the round',
  ruling_posted: 'paused: a ruling was posted during the round',
  stale_driver: 'paused: the base branch moved past the driver code',
  brief_superseded: 'paused: the brief was replaced during the round',
  policy_changed: 'paused: the review policy changed during the round',
  sandbox_refused: 'paused: this machine needs a repair before the run can go on',
  missing_source: 'paused: a required source could not be prepared',
  principal_stop: 'stopped: a person must decide',
  cancelled: 'stopped: cancelled',
  stopped: 'stopped: the driver stopped',
  developer_turn_blocked: 'paused: the developer reported a blocker',
  developer_turn_needs_ruling: 'paused: the developer needs a ruling',
  developer_turn_rejected: 'paused: the developer turn was rejected',
  developer_turn_stale: 'paused: the developer turn was stale',
  developer_turn_no_adapter: 'paused: no adapter could run the developer',
  developer_refusal_cap: `paused: ${pauseWords('developer_refusal_cap')}`,
  developer_blocked_recovery: `paused: ${pauseWords('developer_blocked_recovery')}`,
  developer_forge_outage: `paused: ${pauseWords('developer_forge_outage')}`,
  developer_rate_limited: `paused: ${pauseWords('developer_rate_limited')}`,
  halt: `paused: ${pauseWords('halt')}`,
  paused: 'the driver paused',
  error: 'the driver exited with an error',
  signal: 'the driver was stopped by a signal',
  unknown: 'the driver exited without saying why',
  authority: 'a person was asked to decide as the authority',
  product: 'a person was asked for a product decision',
  strategy: 'a person was asked for a strategy decision',
  handoff: 'a person was asked to take over',
  review_change_requested: 'stopped: a reviewer asked for a change',
  review_question: 'stopped: a question from a reviewer is open',
  review_refused: 'stopped: the review ended without both approvals',
  review_missing: 'stopped: a reviewer gave no accepted review',
  secret_scan_not_passed: 'stopped: the secret scan did not pass',
  source_unavailable: 'stopped: a required source could not be read',
  input_changed: 'stopped: what was under review changed',
  publisher_not_allowed: 'stopped: the account may not publish review verdicts',
  verdict_not_posted: 'stopped: a review verdict could not be posted',
  review_failed: 'stopped: the review failed with an error'
}

/**
 * Why a start was refused, for each kind a start records: the rest of the sentence `The start was refused …`. A table
 * of its own, since words such as `other` name nothing outside a refusal.
 */
export const START_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  code_host_unanswered: 'because the code host did not answer',
  code_host_rate_limit: "because the code host's request limit was reached",
  review_record_stale: "because the record of the review of the task's plan is out of date",
  review_record_missing: "because there is no record of a review of the task's plan",
  checkout_not_current: 'because the local copy of the code is not current',
  stated_fact_stale: "because something the task's plan says about the code is no longer true",
  task_not_ready: "because the task's plan is not ready to start",
  host_paused: 'because the computer it was to run on is paused',
  task_held: 'because the task is on hold',
  task_running: 'because a run of the task was already going',
  run_cancelled: "because the task's run was cancelled",
  program_missing: 'because a program the run needs was not found',
  other: 'for a reason its record does not name'
}

/** A kind with no words here, such as one a newer release records, reads as `other`. */
function refusalSentence(kind: string): string {
  const words = Object.hasOwn(START_REFUSAL_WORDS, kind) ? START_REFUSAL_WORDS[kind] : START_REFUSAL_WORDS.other
  return `the start was refused ${words}`
}

/** The line of a task known only from a start that went on. */
const STARTING_LINE = 'Starting. Its first round begins soon.'

/** Why a task whose start command failed before its run wrote anything needs a look. The record says no more. */
const START_FAILED_REASON = 'the start failed before the first round'

/** A code as a plain sentence, or as recorded when no sentence is known. A missing code stays missing. */
export function reasonSentence(code: string | null): string | null {
  if (code === null) return null
  return REASON_SENTENCES[code] ?? code
}

const capital = (sentence: string): string => `${sentence[0]?.toUpperCase() ?? ''}${sentence.slice(1)}`

/** The stages whose own words say more than the story's latest line, which was recorded before the stage began. */
const STAGE_LINES: Partial<Record<Stage, string>> = {
  local_checks: 'The local checks are running.',
  focused_checks: 'The focused checks are running.',
  required_ci: 'Waiting for the required checks on GitHub.'
}

/**
 * What a running task is at, by the stage the loop recorded, when the story's latest line is older news; else `null`.
 * In review, once every reviewer's turn has ended, the round is still open and the Log does not say what the loop is
 * doing: the round's tests are recorded when they end, never when they start. The line says that much and no more.
 */
function stageLineOf(task: TaskPicture, latestPosition: number | null): string | null {
  const stage = task.terminalStage
  if (stage === null) return null
  if (stage.stage === 'review') {
    const round = task.rounds.find((r) => r.n === stage.round)
    const reviewers = round?.seats.filter((s) => s.seat !== DEVELOPER_SEAT) ?? []
    const open = round !== undefined && round.endedAt === null && round.reviewers.length === 0
    return open && reviewers.length > 0 && reviewers.every((s) => s.state === 'done' || s.state === 'no_verdict')
      ? `Round ${stage.round}: the reviewers have finished, and the round is still open.`
      : null
  }
  const newer = latestPosition === null || stage.position > latestPosition
  return newer ? (STAGE_LINES[stage.stage] ?? null) : null
}

/** The story's line for a pause, with its recorded cause when it has one. */
function pauseLine(code: string | null, cause?: string): string | null {
  const line = narrateRecord({
    kind: 'event',
    name: E.pauseStarted,
    startTime: null,
    time: '0',
    attributes: {
      ...(cause === undefined ? {} : { [A.pauseCause]: cause }),
      ...(code === null ? {} : { [A.pauseWhy]: code })
    }
  })
  return line?.text ?? null
}

/**
 * The line of the open pause: its cause's reason when it records one, else the narration's line for its code, which says
 * who acts where the code tells. `null` with no open pause, one whose code has no words, or one left to the loop after
 * the driver has gone, since nothing will resume it then.
 */
function openPauseLine(task: TaskPicture): string | null {
  const { pause } = task.signals
  if (!pause) return null
  if (driverLeft(task.signals.exit) && reasonWaitsOn(pause.code, null, pause.cause) === 'loop') return null
  if (pause.cause !== undefined) return `${capital(causeReason(pause.code, pause.cause))}.`
  return pauseWords(pause.code) === null ? null : pauseLine(pause.code)
}

/** Who acts after a vibe review's stop, where its reason tells. */
const AFTER_REVIEW_STOP: Readonly<Record<string, string>> = {
  review_change_requested: ' The session that made the change acts next.',
  review_question: ' A person decides.'
}

/** A silence limit in words: the two default ones spelled out, another one as its number. */
function limitWords(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  const words = minutes === 5 ? 'five' : minutes === 10 ? 'ten' : String(minutes)
  return `${words} ${minutes === 1 ? 'minute' : 'minutes'}`
}

function nowLineOf(
  task: TaskPicture,
  standing: Standing,
  limits: SilenceLimits,
  now: number | null,
  timeZone?: string
): string {
  const { pause } = task.signals
  // A question's line says nothing of where the task is, so the line before it stays.
  const newest = task.feed
    .filter((entry) => entry.position !== null && entry.text !== QUESTION_LINE && !entry.aside)
    .at(-1)
  const latest = newest?.text ?? null
  switch (standing.state) {
    case 'presumed_dead':
      return `No sign of life for ${limitWords(limits.deadMs)} or more, and no exit recorded.`
    case 'needs_a_look':
      if (task.signals.start && standing.reason !== null) return `${capital(standing.reason)}.`
      if (task.signals.endedReady && task.signals.over && standing.reason?.startsWith('Approved.'))
        return standing.reason
      // The driver's leaving says less of why the task waits than the pause that is still open.
      return (
        openPauseLine(task) ??
        (standing.reason !== null && Object.values(REASON_SENTENCES).includes(standing.reason)
          ? `${capital(standing.reason)}.`
          : `Stopped: ${standing.reason ?? standing.decision}.`)
      )
    case 'running': {
      const reset = usageResetOf(task)
      if (reset !== null) {
        const at = signText(reset, timeZone)
        return (now ?? task.lastSign) <= reset
          ? `Waiting for the usage limit to reset at ${at}.`
          : `The usage limit reset at ${at}. Waiting for the loop to resume.`
      }
      if (standing.amber) return `No sign of life for ${limitWords(limits.quietMs)} or more.`
      if (task.signals.start?.as === 'starting') return STARTING_LINE
      // The round's end can be recorded after the pause, so a run retrying after a pause keeps the pause's line.
      const retried = pause?.cause === undefined ? openPauseLine(task) : pauseLine(pause.code, pause.cause)
      const missing = task.signals.endedReady ? readyWaitsFor(task) : null
      return retried ?? stageLineOf(task, newest?.position ?? null) ?? missing ?? latest ?? 'Running.'
    }
    case 'needs_you': {
      // The story's newest line can be the end of a round, so the line says why the task waits.
      if (pause?.cause !== undefined && standing.reason !== null) return `${capital(standing.reason)}.`
      // A question is open or the pause asks for a person, so a person acts whatever the code says of itself.
      const words = pause ? pauseWords(pause.code) : null
      if (words !== null) return `The loop paused for a person: ${words}.`
      const { reason } = standing
      return reason !== null && Object.values(REASON_SENTENCES).includes(reason)
        ? `${capital(reason)}.`
        : 'Waiting for a person.'
    }
    case 'stopped_itself':
      // A vibe review's two end records are read in either order, so the story's latest line is not the reason.
      if (task.signals.stop?.review && standing.reason !== null) {
        const next = AFTER_REVIEW_STOP[reviewStopCode(task) ?? ''] ?? ''
        return `${capital(standing.reason.slice('stopped: '.length))}.${next}`
      }
      // A pause the driver left behind gives no line, and the story's newest one can be the end of a round.
      if (pause && driverLeft(task.signals.exit) && standing.reason !== null) return `${capital(standing.reason)}.`
      return openPauseLine(task) ?? latest ?? (standing.reason === null ? 'Stopped.' : `${capital(standing.reason)}.`)
    case 'ready_to_merge':
      // A vibe review's end writes several records, so here too the story's latest line depends on their order.
      return task.signals.reviewEnd ? 'Ready to merge.' : (latest ?? 'Ready to merge.')
    case 'merged':
      return latest ?? 'Merged.'
    case 'closed':
      return latest ?? 'Closed without merging.'
  }
}

/**
 * When the wait for a person began. A running task has none. A presumed-dead task's wait began when its silence
 * crossed the presumed-dead line — the one rule the shared clock owns — and is unknown when no sign has a readable time.
 * Every other waiting state keeps the time of the event that opened the wait, or `null` when that time was unknown.
 */
function attentionOf(task: TaskPicture, state: TaskState, limits: SilenceLimits): number | null {
  if (state === 'running' || state === 'merged' || state === 'closed') return null
  if (state === 'presumed_dead') return task.lastSign > 0 ? task.lastSign + limits.deadMs : null
  const reset = state === 'needs_you' && !task.signals.handoff ? usageWaitOf(task) : null
  return task.signals.wait?.since ?? (reset === null ? null : usageWaitUntil(task, reset))
}

/**
 * Where the pull request stands: merged or closed as the loop's own record says, else in review, and approved once
 * the newest round's reviewers have every one approved. `null` while the task has no pull request.
 */
function prStateOf(task: TaskPicture): PullRequestState | null {
  if (task.signals.change) return task.signals.change.state
  if (task.pr === null) return null
  const newest = task.rounds.at(-1)
  const approved =
    newest !== undefined && newest.reviewers.length > 0 && newest.reviewers.every((r) => r.outcome === 'approve')
  return approved ? 'approved' : 'in_review'
}

/** The task with its state and everything worked out from the state brought up to `now`. */
function settle(
  task: TaskPicture,
  now: number | null,
  limits: SilenceLimits = DEFAULT_SILENCE,
  timeZone?: string
): TaskPicture {
  const standing = standingOf(task, now, limits)
  return {
    ...withAdviceStates(task),
    ...standing,
    ...whoAndCommand(task, standing.state),
    prState: prStateOf(task),
    prStateSince: task.signals.change?.at ?? null,
    attentionSince: attentionOf(task, standing.state, limits),
    nowLine: nowLineOf(task, standing, limits, now, timeZone)
  }
}

/**
 * Opens, keeps or closes the task's wait after an event. The event's own standing is worked out with no silence, so
 * only events move a wait: one that leaves the task waiting keeps the wait it found (a heartbeat, a repeated pause or
 * a second handoff never restarts the age), one that opens it records its receipt time, one that clears it closes it.
 */
function withWait(task: TaskPicture, receivedAt: number): TaskPicture {
  const state = standingOf(task, null).state
  if (state === 'running' || state === 'merged' || state === 'closed') {
    // A wait that ends here is added to the total, from its start to this record; one with no readable start adds nothing.
    const since = task.signals.wait?.since ?? null
    const waited = since !== null && receivedAt >= since ? receivedAt - since : 0
    return { ...task, waitedMs: (task.waitedMs ?? 0) + waited, signals: { ...task.signals, wait: null } }
  }
  if (task.signals.wait) return task
  return { ...task, signals: { ...task.signals, wait: { since: receivedAt > 0 ? receivedAt : null } } }
}

/**
 * The time the task ended ready: set once, by the record that turns the ended-ready signal from false to true, and
 * kept while a later record repeats the signal; cleared when the signal clears. A record with no readable time of its
 * own takes its receipt time.
 */
function withReadyTime(task: TaskPicture, wasReady: boolean, record: OtelRecord, event: RecordEvent): TaskPicture {
  if (!isReady(task)) return task.readyAt == null ? task : { ...task, readyAt: null }
  if (wasReady) return task
  const at = nanosToMs(record.time) ?? (event.receivedAt > 0 ? event.receivedAt : null)
  return { ...task, readyAt: at }
}

function ordered(tasks: TaskPicture[]): TaskPicture[] {
  return [...tasks].sort((a, b) => TASK_STATES.indexOf(a.state) - TASK_STATES.indexOf(b.state) || a.task - b.task)
}

// ---------------------------------------------------------------------------
// Reading one event into a task

function newTask(task: number, at: number): TaskPicture {
  return {
    task,
    title: null,
    trackerUrl: null,
    tracker: null,
    group: null,
    milestone: null,
    sources: [],
    startedAt: null,
    roundLimit: null,
    ran: null,
    readyAt: null,
    waitedMs: 0,
    state: 'running',
    amber: false,
    reason: null,
    decision: null,
    rounds: [],
    pr: null,
    prUrl: null,
    prState: null,
    prStateSince: null,
    nowLine: 'Running.',
    lastSign: at,
    whoActs: LOOP,
    command: null,
    feed: [],
    tokens: {},
    model: null,
    models: {},
    attentionSince: null,
    machine: null,
    reviewerRoles: [],
    runSeats: [],
    loopIds: [],
    signals: { pause: null, handoff: null, stop: null, endedReady: false, exit: null, wait: null, change: null },
    gateReads: {},
    terminal: [],
    terminalLeftOut: 0,
    terminalMemory: emptyRecordMemory(),
    terminalStage: null
  }
}

function emptyRound(n: number, runSeats: readonly string[] = []): RoundPicture {
  return {
    n,
    startedAt: null,
    endedAt: null,
    wallMs: null,
    outcome: null,
    checksGreen: null,
    agents: {},
    seats: runSeats.map((seat) => ({ seat, state: 'not_started' as const, startedAt: null, endedAt: null })),
    confidence: null,
    reviewers: [],
    findings: null,
    tokens: {}
  }
}

/** The round read as open again when work of it started after its newest close: its old result no longer holds. */
function reopened(round: RoundPicture, startedAt: number | null): RoundPicture {
  if (startedAt === null || round.closedAt == null || startedAt <= round.closedAt) return round
  return { ...round, endedAt: null, wallMs: null, outcome: null }
}

/**
 * The round a review naming none belongs to: the newest one, when the review was recorded after that round closed.
 * Work carried on past a close is recorded with no round number.
 */
function carriedOnRound(task: TaskPicture, record: OtelRecord): number | null {
  const round = task.rounds.at(-1)
  const at = nanosToMs(record.time)
  return round?.closedAt != null && at !== null && at > round.closedAt ? round.n : null
}

/**
 * The newest round of a task that ended ready, when it closed with another result or was reopened: green once every
 * verdict it holds approves and no seat is at work, ending when its last turn did. Some runs record that every review
 * passed with no second close of the round.
 */
function withReadyRound(task: TaskPicture): TaskPicture {
  const round = task.rounds.at(-1)
  if (!task.signals.endedReady || round === undefined || round.closedAt == null || round.outcome === 'green')
    return task
  if (round.reviewers.some((v) => v.outcome !== 'approve')) return task
  if (round.reviewers.length === 0 && !round.greenClose) return task
  if (round.seats.some((s) => s.state === 'working')) return task
  // Closed green with no review since: the close's own length stands.
  const kept = round.greenClose && !round.greenClose.reviewedAfter ? round.greenClose : null
  const end = kept ? round.closedAt : Math.max(round.closedAt, ...round.seats.map((s) => s.endedAt ?? 0))
  const wallMs = kept ? kept.wallMs : round.openedAt != null ? end - round.openedAt : round.wallMs
  return withRound(task, round.n, (r) => ({ ...r, outcome: 'green', endedAt: end, wallMs }))
}

/** The task with round `n` replaced by what `change` makes of it (an empty round when it is new); rounds stay in number order. */
function withRound(task: TaskPicture, n: number, change: (round: RoundPicture) => RoundPicture): TaskPicture {
  const existing = task.rounds.find((r) => r.n === n)
  const next = change(existing ?? emptyRound(n, task.runSeats))
  const rounds = existing ? task.rounds.map((r) => (r.n === n ? next : r)) : [...task.rounds, next]
  return { ...task, rounds: rounds.sort((a, b) => a.n - b.n) }
}

function upsertReviewer(reviewers: ReviewerVerdict[], verdict: ReviewerVerdict): ReviewerVerdict[] {
  const rest = reviewers.filter((r) => r.role !== verdict.role)
  return [...rest, verdict].sort((a, b) => a.role.localeCompare(b.role))
}

/** A pause code or stop condition the narration's table knows, or a pause code the loop writes for a person. */
function knownCode(value: unknown): string | null {
  const code = text(value)
  if (code === null) return null
  return pauseWords(code) !== null || PERSON_NEEDED_PAUSE_CODES.includes(code) ? code : null
}

/** One role's tokens with one more turn counted: its recorded usage, or unknown when the usage is missing or partial. */
function withTurn(tokens: Record<string, RoleTokens>, role: string, usage: unknown): Record<string, RoleTokens> {
  const before = tokens[role] ?? { input: null, output: null, unknownTurns: 0 }
  const known = fieldsOf(usage)
  const input = typeof known?.input === 'number' ? known.input : null
  const output = typeof known?.output === 'number' ? known.output : null
  const after =
    input === null || output === null
      ? { ...before, unknownTurns: before.unknownTurns + 1 }
      : { input: (before.input ?? 0) + input, output: (before.output ?? 0) + output, unknownTurns: before.unknownTurns }
  return { ...tokens, [role]: after }
}

/** Counts one turn in the task's totals and, when the turn names its round, in that round's own tokens. */
function addTokens(task: TaskPicture, role: string, usage: unknown, round: number | null): TaskPicture {
  const counted = { ...task, tokens: withTurn(task.tokens, role, usage) }
  return round === null
    ? counted
    : withRound(counted, round, (r) => ({ ...r, tokens: withTurn(r.tokens ?? {}, role, usage) }))
}

function withPr(task: TaskPicture, pr: unknown): TaskPicture {
  const n = whole(pr)
  return n !== null && n > 0 && n !== task.pr ? { ...task, pr: n, prUrl: null } : task
}

function trimTerminal(task: TaskPicture, last: number): TaskPicture {
  const leftOut = Math.max(0, last - TERMINAL_CAP)
  if (leftOut <= task.terminalLeftOut) return task
  return {
    ...task,
    terminal:
      (task.terminal[0]?.n ?? Number.POSITIVE_INFINITY) <= leftOut
        ? task.terminal.filter((line) => line.n > leftOut)
        : task.terminal,
    terminalStageRanges:
      (task.terminalStageRanges?.[0]?.last ?? Number.POSITIVE_INFINITY) <= leftOut
        ? task.terminalStageRanges?.filter((range) => range.last > leftOut)
        : task.terminalStageRanges,
    terminalLeftOut: leftOut
  }
}

/** OpenTelemetry times are unsigned 64-bit nanoseconds, converted here to whole milliseconds. */
const MAX_STAGE_TIME = 18_446_744_073_709
const isStageTime = (at: number): boolean => Number.isSafeInteger(at) && at > 0 && at <= MAX_STAGE_TIME

function stageSteps(stage: NonNullable<TaskPicture['terminalStage']>, end: number, cursor: number): number {
  const sealed = stage.sealed ?? 0
  if (!isStageTime(end)) return sealed
  // Leave room for the next record's own line.
  return Math.max(
    sealed,
    Math.min(Math.floor((end - stage.at) / STAGE_STEP_MS), sealed + TERMINAL_CURSOR_MAX - cursor - 1)
  )
}

function previewStage(task: TaskPicture, now: number): TaskPicture {
  const stage = task.terminalStage
  if (stage === null) return task
  const reported = stageSteps(stage, now, committedTerminalEnd(task))
  return reported > stage.reported ? { ...task, terminalStage: { ...stage, reported } } : task
}

/** Make a checkpoint range permanent before appending another record. */
function sealStageSteps(
  task: TaskPicture,
  stage: NonNullable<TaskPicture['terminalStage']>,
  reported: number
): TaskPicture {
  const count = reported - (stage.sealed ?? 0)
  if (count === 0) return task
  const end = committedTerminalEnd(task)
  const last = end + count
  return trimTerminal(
    {
      ...task,
      terminalStageRanges: [
        ...(task.terminalStageRanges ?? []),
        { stage: { ...stage, reported }, first: end + 1, last }
      ]
    },
    last
  )
}

/** Seal checkpoints supported by the ending record and discard later provisional lines. */
function closeStage(task: TaskPicture, at: number): TaskPicture {
  const stage = task.terminalStage
  if (stage === null) return task
  const reported = stageSteps(stage, at, committedTerminalEnd(task))
  const next = { ...task, terminalStage: null }
  if (reported < stage.reported) next.terminalRevision = (task.terminalRevision ?? 0) + 1
  return sealStageSteps(next, stage, reported)
}

/** The clock to the second in `timeZone` (the machine's own zone by default), followed by the zone's name. */
function signText(at: number, timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'): string {
  const clock = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone
  }).format(new Date(at))
  return `${clock} ${timeZone}`
}

function addSilence(task: TaskPicture, limits: SilenceLimits, timeZone?: string): TaskPicture {
  const dead = task.state === 'presumed_dead'
  if (!dead && !task.amber) return task
  const at = task.lastSign + (dead ? limits.deadMs : limits.quietMs)
  const minutes = (ms: number) => Math.round(ms / 60_000)
  const warning = dead ? 'dead' : 'amber'
  if (task.silenceWarnings?.[warning] === at) return task
  const id = `silence:${task.task}:${dead ? 'presumed-dead' : 'amber'}:${at}`
  const lastSign = isStageTime(task.lastSign) ? signText(task.lastSign, timeZone) : 'unknown'
  const line: FeedLine = {
    id,
    position: null,
    at,
    kind: 'waiting',
    text: dead
      ? `No sign of life for ${minutes(limits.deadMs)} min · presumed dead`
      : `Quiet for ${minutes(limits.quietMs)} min · last sign ${lastSign}`,
    personNeeded: false,
    command: null
  }
  return {
    ...task,
    silenceWarnings: { ...task.silenceWarnings, [warning]: at },
    feed: [...task.feed, line].slice(-FEED_CAP)
  }
}

/** The most runs of tasks that left the picture it remembers, so their late records stay away. */
export const LEFT_RUNS_KEPT = 500

/** The most tasks known only from an agent session's own records it holds off the board, the longest silent dropped first. */
export const HELD_SESSION_TASKS_KEPT = 100

/** The most tasks known only from records that arrived late it holds off the board, the longest silent dropped first. */
export const HELD_LATE_TASKS_KEPT = 500

/** Every run of a task on the board, and the latest `LEFT_RUNS_KEPT` runs of tasks that left it. */
function boundedLoops(loops: Picture['loops'], tasks: readonly { task: number }[]): Picture['loops'] {
  const onBoard = new Set(tasks.map((t) => t.task))
  const entries = Object.entries(loops)
  const left = entries.filter(([, task]) => !onBoard.has(task))
  if (left.length <= LEFT_RUNS_KEPT) return loops
  const dropped = new Set(left.slice(0, left.length - LEFT_RUNS_KEPT).map(([trace]) => trace))
  return Object.fromEntries(entries.filter(([trace]) => !dropped.has(trace)))
}

/**
 * Lets time pass: every task's state is worked out again at `now`, with no
 * event arriving. Returns the new picture and the tasks whose state, warning
 * or lines changed. A `now` earlier than the picture's own changes nothing.
 */
export function tick(
  picture: Picture,
  now: number,
  timeZone = picture.timeZone
): { picture: Picture; changed: number[]; removed: number[] } {
  if (!Number.isFinite(now) || (picture.now !== null && now < picture.now)) {
    return { picture, changed: [], removed: [] }
  }
  const changed: number[] = []
  const removed: number[] = []
  const tasks: TaskPicture[] = []
  for (const task of picture.tasks) {
    if (hasLeft(task, now)) {
      removed.push(task.task)
      continue
    }
    const next = previewStage(
      addSilence(settle(task, now, picture.silence, timeZone), picture.silence ?? DEFAULT_SILENCE, timeZone),
      now
    )
    if (
      next.state !== task.state ||
      next.amber !== task.amber ||
      next.nowLine !== task.nowLine ||
      next.feed !== task.feed ||
      next.terminalStage !== task.terminalStage
    ) {
      changed.push(task.task)
    }
    tasks.push(next)
  }
  // A task held with its end leaves an hour after that record too, keeping its loops like any task that left.
  let loops = picture.loops
  let held: Picture['held']
  for (const [key, task] of Object.entries(picture.held ?? {})) {
    if (hasLeft(task, now)) loops = withLoops(loops, task.loopIds, task.task)
    else held = { ...held, [key]: task }
  }
  // A task that left keeps its loops, so a later record of the same run is known as the run of a task that left and is
  // not read into a fresh task (`reduceRecord`). The runs of tasks that left are kept up to a fixed count, the oldest
  // dropped first, so a server that runs for months holds a bounded map.
  return {
    picture: withHeld(
      {
        ...picture,
        ...(timeZone === undefined ? {} : { timeZone }),
        now,
        tasks: ordered(tasks),
        loops: boundedLoops(loops, tasks)
      },
      held
    ),
    changed: changed.sort((a, b) => a - b),
    removed: removed.sort((a, b) => a - b)
  }
}

/** Whether a merged or closed task has left the picture: an hour has passed since the loop's record of the end. */
function hasLeft(task: TaskPicture, now: number | null): boolean {
  const { change } = task.signals
  return change !== null && now !== null && now - change.at >= CHANGE_LEAVES_AFTER_MS
}

// ---------------------------------------------------------------------------
// The record reading: one record of the Log's OpenTelemetry model into a task

/** A word a record may carry into a picture: letters, digits and a few separators, bounded. Anything else is not shown. */
const SAFE_WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const safeWord = (value: unknown): string | null => (typeof value === 'string' && SAFE_WORD.test(value) ? value : null)

const DEVELOPER_SEAT = 'developer'

/** The records with which a run sets to work. */
const STARTS_WORK: ReadonlySet<string> = new Set([E.runStarted, E.roundStarted, E.agentStarted])

/** The records that say nothing a run has written: a command's own record, and a run's signs about its writing. */
const NOT_OF_A_RUN: ReadonlySet<string> = new Set([E.commandCompleted, E.alive, E.retried])

/** The stop rules the Log records, and the stop condition each one is on the board. */
const CONDITION_OF_RULE: Record<string, string> = {
  approved: 'green',
  round_limit: 'max_rounds',
  no_progress: 'no_progress',
  escalated: 'escalated',
  person_stop: 'principal_stop',
  confidence: 'confidence',
  fixed_finding_returned: 'reappearance',
  same_finding: 'repeat_finding',
  same_failure: 'repeat_failure',
  time_budget: 'time_budget'
}

/** How a run's exit is named on the board. */
const REASON_OF_EXIT_KIND: Record<string, string> = {
  finished: 'finished',
  paused: 'paused',
  restarted: 'reexec',
  error: 'error',
  signal: 'signal'
}

const VERDICT_WORDS: Record<string, ReviewerOutcome> = {
  approve: 'approve',
  APPROVE: 'approve',
  PASS: 'approve',
  not_reviewed: 'not_reviewed'
}

function nanosToMs(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null
  const ms = Number(BigInt(value) / 1_000_000n)
  return ms > 0 ? ms : null
}

function isSpanOf(record: OtelRecord, base: string): boolean {
  return record.kind === 'span' && (record.name === base || record.name.startsWith(`${base} `))
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** The task a record belongs to: the work reference it is stamped with, else the task its run was first seen on. */
function taskOfRecord(picture: Picture, record: OtelRecord): number | null {
  const ref = text(record.attributes[A.workRef])
  const match = ref === null ? null : /^(?:([^#\s/]+\/[^#\s/]+)#|#)?([1-9]\d*)$/.exec(ref)
  if (match) {
    // A qualified Issue reads only for the repository the record is stamped with; any other repository's is no task here.
    const repository = text(record.resource[A.repository])
    if (match[1] !== undefined && (repository === null || repository.toLowerCase() !== match[1].toLowerCase())) {
      return null
    }
    return Number(match[2])
  }
  return picture.loops[record.traceId] ?? lateHeldTaskOfRun(picture.held, record.traceId)
}

/** The task held for its late records that was read on this run: such a task is in no `loops` entry. */
function lateHeldTaskOfRun(held: Picture['held'], traceId: string): number | null {
  if (held === undefined || traceId === '') return null
  return Object.values(held).find((t) => t.lateOnly !== undefined && t.loopIds.includes(traceId))?.task ?? null
}

/**
 * Whether the server received the record more than `deadMs` after it was made. A record with no readable time of
 * its own, or none of its receipt, is not late.
 */
function arrivedLate(record: OtelRecord, deadMs: number): boolean {
  const made = nanosToMs(record.time)
  const received = nanosToMs(record.receivedTime ?? null)
  return made !== null && received !== null && received - made > deadMs
}

/** Whether nothing but its silence puts the task in a state at `now`: with no silence allowed it reads presumed dead. */
function silenceDecides(task: TaskPicture, now: number | null): boolean {
  return standingOf(task, now, { quietMs: 0, deadMs: 0 }).state === 'presumed_dead'
}

/** What `lateOnly` is after this record; `before` is the task as it stood, absent for one not yet read. */
function lateOnlyAfter(before: TaskPicture | undefined, record: OtelRecord, deadMs: number): TaskPicture['lateOnly'] {
  if (record.name === E.runStarted || !arrivedLate(record, deadMs)) return undefined
  if (before !== undefined && before.lateOnly === undefined) return undefined
  return before?.lateOnly === 'work' || !isSessionRecord(record) ? 'work' : 'session'
}

/** Whether the record belongs to vibe work: its run's flow, or the workflow its session was marked with. */
function isVibeRecord(record: OtelRecord): boolean {
  return record.resource[A.flowId] === 'vibe' || record.attributes[A.workflowName] === 'vibe'
}

/** The names the log SDK's session hooks write under: Claude Code's and Codex's own, one for each host. */
const SESSION_WRITERS = ['claude-code', 'codex'] as const

/** The clean-up writes the end under its own service name and preserves the original run's span name. */
function isSweptSessionEnd(record: OtelRecord): boolean {
  return (
    record.kind === 'span' &&
    record.resource[A.serviceName] === 'vinaya-sweep' &&
    SESSION_WRITERS.some((host) => record.name === spanName(S.run, host))
  )
}

/**
 * Whether the record belongs to the session itself: the records its hooks write and the end written by the clean-up.
 * A session marked with a task keeps that mark after the task is merged, so its records describe the chat's lifetime.
 */
function isSessionRecord(record: OtelRecord): boolean {
  return SESSION_WRITERS.some((host) => record.resource[A.serviceName] === host) || isSweptSessionEnd(record)
}

function changeNumber(value: unknown): number | null {
  const raw = typeof value === 'number' ? String(value) : text(value)
  return raw !== null && /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : null
}

/**
 * A vibe review is a run of its own and numbers its turns and verdicts round one, whatever the round: they belong to
 * the newest round the task's work was shipped in by the time of the record.
 */
function vibeRoundOf(task: TaskPicture, record: OtelRecord, seat: string | null): number | null {
  const named = roundOfRecord(record)
  // The turns of the session that shipped the work are no review's: they keep what they name, which is no round.
  const reviews =
    !isSessionRecord(record) && (record.name === E.reviewVerdicts || (seat !== null && seat !== DEVELOPER_SEAT))
  if (!reviews) return named
  const at = nanosToMs(record.time)
  // A round's end is when it was shipped; its start, the first of its work, may precede an earlier round's review.
  const shipped = task.rounds.filter((r) => r.closedAt != null && (at === null || r.closedAt <= at))
  return shipped.at(-1)?.n ?? named
}

/** The round a record is about: the round number it names, else the round it was stamped in. */
function roundOfRecord(record: OtelRecord): number | null {
  const a = record.attributes
  return whole(a[A.roundNumber]) ?? whole(a[A.round])
}

/** The seat's state set, its turn times kept unless `times` names new ones; a seat not yet in the round joins it with no times. */
function withSeat(
  round: RoundPicture,
  seat: string,
  state: SeatState,
  change: { startedAt?: number | null; endedAt?: number | null; turnStartedAt?: number | null } = {}
): RoundPicture {
  const { turnStartedAt: _, ...times } = change
  const known = round.seats.some((s) => s.seat === seat)
  const changed = (s: SeatPicture): SeatPicture => {
    const turns = turnsAfter(s.turns ?? [], state, change)
    return { ...s, ...times, seat, state, ...(turns.length > 0 ? { turns } : {}) }
  }
  const seats = known
    ? round.seats.map((s) => (s.seat === seat ? changed(s) : s))
    : [...round.seats, changed({ startedAt: null, endedAt: null, seat, state })]
  return { ...round, seats }
}

/**
 * A seat's turns after a change to it. A start with no end opens a new turn. An end closes the open turn, or is a turn
 * of its own when none is open. A change of state alone, such as a verdict read, is the newest turn's.
 */
function turnsAfter(
  turns: readonly SeatTurn[],
  state: SeatState,
  times: { startedAt?: number | null; endedAt?: number | null; turnStartedAt?: number | null }
): SeatTurn[] {
  const newest = turns.at(-1)
  const open = newest !== undefined && newest.endedAt === null && newest.state === 'working'
  const ends = times.endedAt !== undefined && times.endedAt !== null
  if (times.startedAt !== undefined && times.endedAt === null) {
    return [...turns, { state, startedAt: times.startedAt, endedAt: null }].slice(-TURNS_PER_SEAT_MAX)
  }
  if (ends) {
    const turn = {
      state,
      startedAt: open ? newest.startedAt : (times.turnStartedAt ?? null),
      endedAt: times.endedAt ?? null
    }
    return [...(open ? turns.slice(0, -1) : turns), turn].slice(-TURNS_PER_SEAT_MAX)
  }
  return newest === undefined ? [] : [...turns.slice(0, -1), { ...newest, state }]
}

/** A seat's state when its turn ended: an error is no word back, an escalation needs a person, anything else is done. */
/** The round with each reviewer that finished without a verdict read as done: its run says every reviewer approved. */
function withApprovals(round: RoundPicture): RoundPicture {
  const read = <T extends { state: SeatState }>(at: T): T => (at.state === 'no_verdict' ? { ...at, state: 'done' } : at)
  return {
    ...round,
    seats: round.seats.map((s) => read(s.turns ? { ...s, turns: s.turns.map(read) } : s))
  }
}

function seatStateAfterTurn(record: OtelRecord): { seat: SeatState; agent: RoundPicture['agents'][string] } {
  if (record.attributes[A.errorType] !== undefined) return { seat: 'no_word', agent: 'failed' }
  if (record.attributes[A.agentOutcome] === 'escalation') return { seat: 'needs_you', agent: 'escalated' }
  return { seat: 'done', agent: 'done' }
}

function emptyFindingCounts(): FindingCounts {
  return { blocking: 0, nonBlocking: 0, unclassified: 0, severities: {} }
}

function countFinding(counts: FindingCounts, blocking: unknown, severity: string | null): void {
  if (blocking === true) counts.blocking += 1
  else if (blocking === false) counts.nonBlocking += 1
  else counts.unclassified += 1
  if (severity !== null) {
    const previous = Object.hasOwn(counts.severities, severity) ? (counts.severities[severity] ?? 0) : 0
    counts.severities[severity] = previous + 1
  }
}

function findingCountsOf(a: OtelRecord['attributes']) {
  const findings = emptyFindingCounts()
  const bySeat = new Map<string, FindingCounts>()
  const blocking = list(a[A.findingBlocking])
  const severities = list(a[A.findingSeverities])
  const seats = list(a[A.findingSeats])
  const total = Math.max(blocking.length, severities.length, seats.length, list(a[A.findingIds]).length)
  for (let i = 0; i < total; i += 1) {
    const severity = safeWord(severities[i])
    countFinding(findings, blocking[i], severity)
    const seat = safeWord(seats[i])
    if (seat === null) continue
    const own = bySeat.get(seat) ?? emptyFindingCounts()
    countFinding(own, blocking[i], severity)
    bySeat.set(seat, own)
  }
  return { findings, bySeat, attributed: seats.length > 0 }
}

/** The round's verdicts as recorded, with the lone reviewer's totals retained for older records without seats. */
function verdictsOfRecord(round: RoundPicture, record: OtelRecord): RoundPicture {
  const a = record.attributes
  const seats = list(a[A.seats])
  const words = list(a[A.verdicts])
  const blockers = whole(a[A.blockingCount])
  const { findings, bySeat, attributed } = findingCountsOf(a)
  const alone = seats.length === 1
  let next: RoundPicture = { ...round, findings }
  seats.forEach((seat, index) => {
    const role = safeWord(seat)
    if (role === null) return
    const word = words[index]
    const outcome: ReviewerOutcome =
      typeof word !== 'string'
        ? 'not_reviewed'
        : ((Object.hasOwn(VERDICT_WORDS, word) ? VERDICT_WORDS[word] : undefined) ?? 'changes_requested')
    const own = attributed ? (bySeat.get(role) ?? emptyFindingCounts()) : alone ? findings : null
    next = {
      ...next,
      reviewers: upsertReviewer(next.reviewers, {
        role,
        outcome,
        blocking: attributed ? (own?.blocking ?? 0) : alone ? blockers : null,
        findings: own,
        shared: own === null
      })
    }
    next = withSeat(
      next,
      role,
      outcome === 'approve' ? 'done' : outcome === 'not_reviewed' ? 'no_word' : 'changes_requested'
    )
  })
  return next
}

/** The round closed by the verdicts of a review that records no close: green when every one of them approves. */
function closedByVerdicts(round: RoundPicture, { attributes, time }: OtelRecord): RoundPicture {
  const words = list(attributes[A.verdicts]).filter((word) => typeof word === 'string' && word !== '')
  const at = nanosToMs(time)
  if (words.length === 0 || at === null) return round
  const outcome = words.every((word) => VERDICT_WORDS[word as string] === 'approve') ? 'green' : 'changes_requested'
  return { ...round, outcome, closedAt: at, endedAt: at }
}

/**
 * The runs' verdicts with this review run's added. A vibe review reads an escalation as `changes_requested` and counts
 * no blocker for it, so more of those words than the blocking count means a question is open.
 */
function withReviewVerdicts(
  before: TaskPicture['signals']['reviewVerdicts'],
  { traceId, attributes }: OtelRecord
): TaskPicture['signals']['reviewVerdicts'] {
  const asked = list(attributes[A.verdicts]).filter((word) => word === 'changes_requested').length
  const blocking = whole(attributes[A.blockingCount])
  const { [traceId]: _replaced, ...others } = before ?? {}
  if (asked === 0 || blocking === null || asked < blocking) return others
  const entries = [...Object.entries(others), [traceId, asked === blocking ? 'change' : 'question'] as const]
  return Object.fromEntries(entries.slice(-REVIEW_VERDICTS_KEPT))
}

function addUsage(task: TaskPicture, seat: string, a: OtelRecord['attributes'], round: number | null): TaskPicture {
  const input = a[A.usageInputTokens]
  const output = a[A.usageOutputTokens]
  if (typeof input === 'number' && typeof output === 'number') return addTokens(task, seat, { input, output }, round)
  if (a[A.usageUnknownReason] !== undefined) return addTokens(task, seat, null, round)
  return task
}

/** Starts a task over on a run that is not the one it held: its signals, rounds, times, wait total and pull request begin again. */
function freshRun(task: TaskPicture): TaskPicture {
  return {
    ...task,
    rounds: [],
    pr: null,
    prUrl: null,
    startedAt: null,
    roundLimit: null,
    ran: null,
    readyAt: null,
    waitedMs: 0,
    gateReads: {},
    signals: { pause: null, handoff: null, stop: null, endedReady: false, exit: null, wait: null, change: null }
  }
}

/** What the started record says ran, in its own words. */
function ranOf({ attributes, resource }: OtelRecord): RanPicture {
  const engine = [text(resource[A.runnerName]), text(resource[A.runnerVersion])].filter((part) => part !== null)
  return {
    release: text(resource[A.cliVersion]),
    engine: engine.length > 0 ? engine.join(' ') : null,
    loop: text(resource[A.flowId]),
    rules: text(attributes[A.processVersion]) ?? text(resource[A.processVersion])
  }
}

/**
 * A vibe task's start, joined to what its earlier runs recorded: its Developer's work and each of its reviews are runs
 * of their own, and a later start names only its own seats and facts. The task keeps its first start time, every seat,
 * and each fact a later start does not name. A task the loop ran stays the loop's: a vibe run of it replaces neither
 * what ran it nor its round limit.
 */
function joinVibeStart(before: TaskPicture, started: TaskPicture): TaskPicture {
  const seats = [...new Set([...before.runSeats, ...started.runSeats])]
  const sources = [...new Set([...(before.sources ?? []), ...(started.sources ?? [])])]
  const loop = before.ran && before.ran.loop !== 'vibe' ? { ran: before.ran, roundLimit: before.roundLimit } : {}
  return {
    ...started,
    ...loop,
    trackerUrl: started.trackerUrl ?? before.trackerUrl,
    tracker: started.tracker ?? before.tracker,
    group: started.group ?? before.group,
    milestone: started.milestone ?? before.milestone,
    sources,
    startedAt: before.startedAt ?? started.startedAt,
    runSeats: seats,
    reviewerRoles: seats.filter((seat) => seat !== DEVELOPER_SEAT)
  }
}

function readRunStarted(task: TaskPicture, record: OtelRecord): TaskPicture {
  const a = record.attributes
  const limit = whole(a[A.roundLimit])
  const runSeats = strings(a[A.runSeats]).filter((seat) => safeWord(seat) !== null)
  const models: Record<string, string> = {}
  for (const entry of strings(a[A.runSeatModels])) {
    const at = entry.indexOf('=')
    const model = text(entry.slice(at + 1))
    const seat = safeWord(entry.slice(0, at))
    if (at > 0 && model && seat !== null) models[seat] = model
  }
  let next: TaskPicture = {
    ...task,
    trackerUrl: text(a[A.workUrl]),
    tracker: text(a[A.workTracker]),
    group: text(a[A.workGroup]),
    milestone: text(a[A.workMilestone]),
    sources: strings(a[A.workSources]),
    // The started record's own time, never when the reading first saw the task; unknown when the record carries none.
    startedAt: nanosToMs(record.time),
    roundLimit: limit !== null && limit > 0 ? limit : null,
    ran: ranOf(record),
    runSeats,
    reviewerRoles: runSeats.filter((seat) => seat !== DEVELOPER_SEAT),
    models: { ...models, ...task.models }
  }
  next = { ...next, model: next.models[DEVELOPER_SEAT] ?? next.model }
  // Rounds read before the start (a window that began mid-run) take the run's seats too, as not started.
  const rounds = next.rounds.map((round) => {
    let r = round
    for (const seat of runSeats) if (!r.seats.some((s) => s.seat === seat)) r = withSeat(r, seat, 'not_started')
    return r
  })
  return { ...next, rounds }
}

function beforeLoopResume({ record, receivedAt }: RecordEvent, resume: RecordTime): boolean {
  // The board's clock can round or clamp distinct log times to the same millisecond.
  if (record.time !== '0' && resume.time !== '0' && record.time !== resume.time) {
    return BigInt(record.time) < BigInt(resume.time)
  }
  if (record.writerId !== null && record.writerId === resume.writerId && record.seq !== null && resume.seq !== null) {
    return record.seq < resume.seq
  }
  return receivedAt < resume.receivedAt
}

function recordTime({ record, receivedAt }: RecordEvent): RecordTime {
  return { time: record.time, writerId: record.writerId, seq: record.seq, receivedAt }
}

/** The task with each round's advice entries replaced by what `change` makes of them. */
function mapAdvice(task: TaskPicture, change: (entry: AdviceEntry) => AdviceEntry): TaskPicture {
  if (!task.rounds.some((round) => round.advice)) return task
  return {
    ...task,
    rounds: task.rounds.map((round) => {
      // Read apart from the round: a call on `<object>.advice` is what the Log's caller test reads as a record written.
      const { advice } = round
      return advice ? { ...round, advice: advice.map(change) } : round
    })
  }
}

/** The two sessions' states and the mark of the open pause, worked out from what has been read. */
function withAdviceStates(task: TaskPicture): TaskPicture {
  return mapAdvice(task, (entry) => {
    const over = entry.pauseEnded || entry.runOver || task.signals.change !== null
    const waiting: AdviceSessionState = over ? 'no_word' : 'working'
    const advisor: AdviceSessionState = entry.answered ? 'done' : entry.asked ? waiting : 'not_started'
    const ruled = entry.advisor.outcome === 'ruling'
    const checker: AdviceSessionState = entry.checked ? 'done' : ruled ? waiting : 'not_started'
    return {
      ...entry,
      open: !entry.pauseEnded && entry.key === task.signals.pauseQuestion,
      advisor: { ...entry.advisor, state: advisor },
      checker: { ...entry.checker, state: checker }
    }
  })
}

/** The pause that was open has ended: nothing read of it before this record is of a pause still open. */
function endPause(task: TaskPicture, event: RecordEvent): TaskPicture {
  const { signals } = task
  const key = signals.pauseQuestion
  if (key !== undefined) signals.endedQuestions = [...endedQuestionsBut(signals, key), key].slice(-ADVICE_PER_ROUND_MAX)
  delete signals.pauseQuestion
  delete signals.pauseSpan
  delete signals.pauseRunOver
  if (!signals.pauseEndedAt || !beforeLoopResume(event, signals.pauseEndedAt)) signals.pauseEndedAt = recordTime(event)
  return mapAdvice(task, (entry) => (entry.pauseEnded ? entry : { ...entry, pauseEnded: true }))
}

const endedQuestionsBut = (signals: TaskPicture['signals'], key: string): string[] =>
  (signals.endedQuestions ?? []).filter((ended) => ended !== key)

/**
 * The task after an end record of the run that paused: no session still at work on its pause will hear back. Another
 * run's end, such as a session's own, says nothing of it.
 */
function endPausedRun(task: TaskPicture, record: OtelRecord): TaskPicture {
  const { signals } = task
  if (isSessionRecord(record) || (signals.pauseRun ?? record.traceId) !== record.traceId) return task
  signals.pauseRunOver = true
  return mapAdvice(task, (entry) => (entry.runOver ? entry : { ...entry, runOver: true }))
}

function noSession(): AdviceSession {
  return {
    state: 'not_started',
    agent: null,
    model: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadInputTokens: null,
    outcome: null,
    reason: null
  }
}

/** A recorded word as its closed list has it: `unknown` for another one, `null` when none was recorded. */
function listed(words: readonly string[], value: unknown): string | null {
  if (value === undefined || value === null) return null
  return typeof value === 'string' && words.includes(value) ? value : 'unknown'
}

/** A recorded duration or token count; a negative one is no figure, and the page would refuse it. */
function figure(value: unknown): number | null {
  const n = whole(value)
  return n !== null && n >= 0 ? n : null
}

/** The session with what the record of its end says it ran on, cost and came to. */
function endedSession(
  session: AdviceSession,
  a: OtelRecord['attributes'],
  outcomes: readonly string[],
  at: number | null
): AdviceSession {
  return {
    ...session,
    agent: text(a[A.codingAgent]),
    model: text(a[A.requestModel]),
    endedAt: at,
    durationMs: figure(a[A.adviceDurationMs]),
    inputTokens: figure(a[A.adviceInputTokens]),
    outputTokens: figure(a[A.adviceOutputTokens]),
    cacheReadInputTokens: figure(a[A.adviceCacheReadInputTokens]),
    outcome: listed(outcomes, a[A.adviceOutcome]),
    reason: listed(ADVICE_REASON_WORDS, a[A.reason])
  }
}

/** The entry after one record of the Advisor; `null` when the record changes nothing. */
function adviceAfter(before: AdviceEntry, record: OtelRecord, at: number | null): AdviceEntry | null {
  const a = record.attributes
  if (record.name === E.adviceNotAsked) {
    // A question once asked stays asked.
    return before.asked ? null : { ...before, reason: listed(ADVICE_REASON_WORDS, a[A.reason]) }
  }
  const adviceId = text(a[A.adviceId])
  if (adviceId === null) return null
  if (record.name === E.adviceDecided) {
    if (before.adviceId !== adviceId || (at ?? 0) < (before.decision?.at ?? 0)) return null
    return { ...before, decision: { decision: listed(ADVICE_DECISION_WORDS, a[A.adviceDecision]) ?? 'unknown', at } }
  }
  if (record.name === E.adviceAsked) {
    // Another advice on the same question starts the entry over; `pauseEnded` and `runOver` are this one's own.
    if (before.adviceId === adviceId) return null
    return {
      ...before,
      adviceId,
      asked: true,
      reason: null,
      advisor: { ...noSession(), startedAt: at },
      checker: noSession(),
      decision: null,
      answered: false,
      checked: false
    }
  }
  if (before.adviceId !== null && before.adviceId !== adviceId) return null
  const known = { ...before, adviceId, asked: true, reason: null }
  if (record.name === E.adviceAnswered) {
    const advisor = endedSession(known.advisor, a, ADVICE_ANSWER_WORDS, at)
    const checker = advisor.outcome === 'ruling' ? { ...known.checker, startedAt: at } : known.checker
    return { ...known, advisor, checker, answered: true }
  }
  return { ...known, checker: endedSession(known.checker, a, ADVICE_CHECK_WORDS, at), checked: true }
}

/**
 * The task with one record of the Advisor in its round's entry. Nothing else of the task moves. A record of a round the
 * picture has not read adds no round.
 */
function readAdvice(task: TaskPicture, event: RecordEvent): TaskPicture {
  const { record } = event
  const key = text(record.attributes[A.questionKey])
  const n = roundOfRecord(record)
  const round = task.rounds.find((r) => r.n === n)
  if (key === null || round === undefined) return task
  const entries = round.advice ?? []
  const known = entries.find((entry) => entry.key === key)
  // A decision alone tells of no question the picture can show.
  if (known === undefined && record.name === E.adviceDecided) return task
  const { pauseEndedAt, pauseRunOver, endedQuestions } = task.signals
  // A new advice is of the pause as it stands at its record, not as an earlier advice on the question found it.
  const restarts = record.name === E.adviceAsked && known?.adviceId !== text(record.attributes[A.adviceId])
  const standing = {
    // By the question's key for a record made after its pause ended, by time for a question never read.
    pauseEnded:
      (endedQuestions?.includes(key) ?? false) || (pauseEndedAt !== undefined && beforeLoopResume(event, pauseEndedAt)),
    runOver: pauseRunOver ?? false
  }
  const before: AdviceEntry = known
    ? { ...known, ...(restarts ? standing : {}) }
    : {
        key,
        adviceId: null,
        asked: false,
        reason: null,
        open: false,
        advisor: noSession(),
        checker: noSession(),
        decision: null,
        answered: false,
        checked: false,
        ...standing
      }
  const at = nanosToMs(record.time) ?? (event.receivedAt > 0 ? event.receivedAt : null)
  const after = adviceAfter(before, record, at)
  if (after === null) return task
  const advice = known ? entries.map((entry) => (entry === known ? after : entry)) : [...entries, after]
  return withRound(task, round.n, (r) => ({ ...r, advice: advice.slice(-ADVICE_PER_ROUND_MAX) }))
}

function clearUsagePause(task: TaskPicture, event: RecordEvent): void {
  const { signals } = task
  if (signals.pause?.cause !== 'usage-limit') return
  const reset = usageResetOf(task)
  // Only the question deferred to an automatic reset can leave with the pause, whether it is read yet or not.
  if (reset !== null && event.receivedAt <= usageWaitUntil(task, reset)) {
    delete signals.infrastructureHandoff
    signals.deferredQuestionClosedAt = recordTime(event)
  }
  signals.pause = null
  task.rounds = endPause(task, event).rounds
  if (signals.stop?.condition === 'principal_stop') signals.stop = null
  if (signals.exit?.reason === 'paused') signals.exit = null
}

function readOtelRecord(task: TaskPicture, record: OtelRecord, event: RecordEvent): TaskPicture {
  const a = record.attributes
  let next: TaskPicture = { ...task, signals: { ...task.signals } }
  const signals = next.signals

  const title = text(a[A.workTitle])
  if (title) next.title = title
  next = withPr(next, changeNumber(a[A.workChange]))
  const machine = machineName(record.resource[A.osType])
  if (machine) next.machine = machine
  // A vibe review ends with two records, its run's span and its exit, delivered in either order.
  const vibe = isVibeRecord(record)
  const outcome = a[A.runOutcome]
  const reviewSpan = vibe && isSpanOf(record, S.run) && (outcome === 'ready' || outcome === 'stopped')
  const reviewEnds = reviewSpan || (vibe && record.name === E.exited)
  const pair = reviewEnds && signals.reviewEnd?.run === record.traceId ? signals.reviewEnd : undefined
  // A record recorded before the newest end signal never clears one: it was delivered late.
  const late = (pair?.before ?? signals.endedAt ?? 0) > event.receivedAt
  // A paused exit reports that the leg halted. The pause itself can arrive later with the cause.
  const awaitingPause = !vibe && signals.exit?.reason === 'paused' && signals.pause === null && !signals.over
  const resumed = signals.resumedAt
  const beforeResume = !vibe && resumed !== undefined && beforeLoopResume(event, resumed)
  const markEnd = (scope: 'all' | 'resume' = 'all'): void => {
    if (scope === 'resume') {
      // A resume supersedes the stop and pause, while cancellation and an unanswered question can still arrive.
      signals.resumedAt = recordTime(event)
      return
    }
    if (event.receivedAt <= (signals.endedAt ?? 0)) return
    signals.endedAt = event.receivedAt
    if (!reviewEnds) delete signals.reviewEnd
  }
  // Neither a review's own end span nor its verdicts say that a driver which exited is at work again.
  const keepsExit = record.name === E.exited || reviewSpan || (vibe && record.name === E.reviewVerdicts)
  // A driver's leaving also stands against what was recorded before it and delivered after it, and against what the
  // same process still writes while it ends. A new leg is a new process, or starts work.
  const left = !vibe && driverLeft(signals.exit) ? signals.exit?.recordedAt : undefined
  const ending =
    left !== undefined && record.writerId !== null && record.writerId === left.writerId && !STARTS_WORK.has(record.name)
  if (!keepsExit && !late && !ending && !(left && beforeLoopResume(event, left))) signals.exit = null
  /** Notes this end of a vibe review's run and returns the word its end records give so far. */
  const noteReviewEnd = (): string | null => {
    const word = pair?.word ?? safeWord(a[A.errorType])
    signals.reviewEnd = { run: record.traceId, word, before: pair?.before ?? signals.endedAt ?? 0 }
    if (signals.stop?.review?.run === record.traceId)
      signals.stop = { ...signals.stop, review: { run: record.traceId, word } }
    return word
  }
  const seat = safeWord(a[A.agentName]) ?? safeWord(a[A.seat])
  const round = vibe ? vibeRoundOf(next, record, seat) : roundOfRecord(record)
  // A vibe task's work is written when it is shipped, after it was done: its own times are the record's.
  const happenedAt = (vibe ? nanosToMs(record.time) : null) ?? event.receivedAt

  // The session that shipped a vibe task goes on: its own turns hold the work already recorded as the Developer's,
  // and other work besides, so once that is recorded they add no model and no tokens.
  const countedAlready = vibe && isSessionRecord(record) && next.tokens[DEVELOPER_SEAT] !== undefined

  if (record.name === E.runStarted) {
    const started = readRunStarted(next, record)
    return vibe ? joinVibeStart(next, started) : started
  }

  if (record.name === E.roundStarted) {
    if (!late) {
      clearUsagePause(next, event)
      signals.pause = null
      signals.stop = null
      signals.endedReady = false
      signals.over = false
      delete signals.checks
      // The resume is a watermark too: a signal recorded before it and delivered after it is not set again.
      markEnd()
      next = endPause(next, event)
    }
    if (round !== null) next = withRound(next, round, (r) => ({ ...r, startedAt: r.startedAt ?? happenedAt }))
  } else if (isSpanOf(record, S.round)) {
    if (round !== null) {
      const startedAt = nanosToMs(record.startTime)
      const endedAt = nanosToMs(record.time)
      const outcome = a[A.roundOutcome]
      next = withRound(next, round, (r) => {
        // An earlier close delivered late says nothing about a round closed again since.
        if (endedAt !== null && r.closedAt != null && endedAt < r.closedAt) return r
        const workedSince = r.seats.some((s) => r.closedAt != null && (s.startedAt ?? 0) > r.closedAt)
        // A resume closes what it finds open as stopped: with no turn since the earlier close, that result stands.
        if (outcome === 'stopped' && r.closedAt != null && !workedSince) return r
        // A round closed again runs from its first close's start; one closed once, from its own.
        const openedAt = r.openedAt != null && startedAt !== null ? Math.min(r.openedAt, startedAt) : startedAt
        const closed: RoundPicture = {
          ...r,
          openedAt,
          closedAt: endedAt ?? r.closedAt,
          endedAt: event.receivedAt,
          wallMs: openedAt !== null && endedAt !== null && endedAt >= openedAt ? endedAt - openedAt : r.wallMs,
          outcome:
            outcome === 'green' || outcome === 'changes_requested' || outcome === 'escalated' ? outcome : r.outcome
        }
        if (closed.outcome === 'green') closed.greenClose = { wallMs: closed.wallMs, reviewedAfter: false }
        else delete closed.greenClose
        // A turn that started after this close, read before it, still holds the round open.
        const turnAfter = Math.max(...r.seats.map((s) => s.startedAt ?? 0), 0)
        return reopened(closed, turnAfter === 0 ? null : turnAfter)
      })
    }
  } else if (record.name === E.agentStarted) {
    if (!vibe && (signals.usageLimit === undefined || !beforeLoopResume(event, signals.usageLimit))) {
      if (signals.pause?.cause === 'usage-limit') {
        clearUsagePause(next, event)
        markEnd('resume')
      }
      signals.usageLimit = { ...recordTime(event), resetAt: null }
    }
    if (seat !== null) {
      const model = countedAlready ? null : text(a[A.requestModel])
      if (model) {
        next = { ...next, models: { ...next.models, [seat]: model } }
        if (seat === DEVELOPER_SEAT) next = { ...next, model }
      }
      if (round !== null) {
        // A turn starts here: its start is this record's time, and an end from an earlier turn of the seat is cleared.
        const startedAt = nanosToMs(record.time)
        next = withRound(next, round, (r) =>
          reopened(
            withSeat({ ...r, agents: { ...r.agents, [seat]: 'working' } }, seat, 'working', {
              startedAt,
              endedAt: null
            }),
            startedAt
          )
        )
      }
    }
  } else if (isSpanOf(record, S.agent)) {
    if (
      !vibe &&
      a[A.errorType] === 'usage_limit' &&
      !beforeResume &&
      (signals.usageLimit === undefined || !beforeLoopResume(event, signals.usageLimit))
    ) {
      const recorded = text(a[A.agentResetAt])
      // An explicit zone keeps the reading independent of the host's local time.
      const zoned =
        recorded !== null && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(recorded)
      const reset = zoned ? Date.parse(recorded) : Number.NaN
      signals.usageLimit = { ...recordTime(event), resetAt: Number.isFinite(reset) ? reset : null }
    }
    const role = seat ?? safeWord(record.name.slice(S.agent.length + 1))
    if (role !== null) {
      const model = countedAlready ? null : (text(a[A.responseModel]) ?? text(a[A.requestModel]))
      if (model) {
        next = { ...next, models: { ...next.models, [role]: model } }
        if (role === DEVELOPER_SEAT) next = { ...next, model }
      }
      const after = seatStateAfterTurn(record)
      if (round !== null) {
        next = withRound(next, round, (r) => {
          // A reviewer's verdict, read before its turn ended, is its seat's state: a finished turn never overwrites it.
          const verdictRead = after.seat === 'done' && r.reviewers.some((v) => v.role === role)
          // A reviewer that finished has approved nothing until its verdict is read.
          const finished = after.seat === 'done' && role !== DEVELOPER_SEAT ? 'no_verdict' : after.seat
          const seatNow = r.seats.find((s) => s.seat === role)
          // A seat still working has had no verdict read during this turn, whatever an earlier one gave.
          const state = verdictRead && seatNow?.state !== 'working' ? (seatNow?.state ?? finished) : finished
          // The turn's end is the span's end; its start stays the started record's, else the span's own start.
          const times = {
            startedAt: seatNow?.startedAt ?? nanosToMs(record.startTime),
            endedAt: nanosToMs(record.time),
            turnStartedAt: nanosToMs(record.startTime)
          }
          return withSeat({ ...r, agents: { ...r.agents, [role]: after.agent } }, role, state, times)
        })
      }
      if (!countedAlready) next = addUsage(next, role, a, round)
    }
  } else if (record.name === E.checkRead) {
    if (round !== null) {
      next = withRound(next, round, (r) => ({
        ...r,
        checksGreen: typeof a[A.checksGreen] === 'boolean' ? (a[A.checksGreen] as boolean) : r.checksGreen
      }))
    }
  } else if (record.name === E.confidenceStated) {
    if (round !== null) {
      const value = whole(a[A.confidence])
      next = {
        ...next,
        gateReads: {
          ...next.gateReads,
          [String(round)]: {
            name: E.confidenceStated,
            round,
            confidence: value,
            afterExtraTurn: a[A.confidenceAfterExtraTurn] === true
          }
        }
      }
      next = withRound(next, round, (r) => ({
        ...r,
        confidence: { value, unavailable: value === null, extraTurnSpent: a[A.confidenceAfterExtraTurn] === true }
      }))
    }
  } else if (record.name === E.reviewVerdicts) {
    if (vibe) signals.reviewVerdicts = withReviewVerdicts(signals.reviewVerdicts, record)
    // A vibe review records no round and closes none: its verdicts are of the newest one, and they close it.
    const of = round ?? carriedOnRound(next, record) ?? (vibe ? (next.rounds.at(-1)?.n ?? null) : null)
    if (of !== null) {
      next = withRound(next, of, (r) => {
        const at = nanosToMs(record.time)
        // An earlier review delivered late says nothing about a round a later one closed.
        if (vibe && at !== null && r.closedAt != null && at < r.closedAt) return r
        const read = verdictsOfRecord(r, record)
        // A vibe review records no round end: its verdicts are the round's result, whichever round they landed on.
        if (vibe) return closedByVerdicts(read, record)
        return round === null && r.greenClose ? { ...read, greenClose: { ...r.greenClose, reviewedAfter: true } } : read
      })
    }
  } else if (record.name === E.pauseStarted) {
    // Only a reason the narration's table or the loop's own person-needed codes know is kept; free text is not.
    const recorded = text(a[A.pauseWhy])
    const why = recorded !== null && knownCode(recorded) !== null ? recorded : 'paused'
    const cause = knownCause(a[A.pauseCause])
    if (!beforeResume && (!late || (cause === 'usage-limit' && awaitingPause))) {
      // A new pause over one whose end was never read ends that one.
      if (signals.pauseSpan !== undefined && signals.pauseSpan !== record.spanId) next = endPause(next, event)
      signals.pauseSpan = record.spanId
      if (signals.pauseRun !== record.traceId) delete signals.pauseRunOver
      signals.pauseRun = record.traceId
      signals.pause = { code: why, reason: why, ...(cause === undefined ? {} : { cause }) }
      // A decided pause records a stop for a person just before it, and the run goes on by itself.
      if (retriesByItself(why, cause) && signals.stop?.condition === 'principal_stop') signals.stop = null
      markEnd()
    }
  } else if (isSpanOf(record, S.pause)) {
    if (!late) {
      if (!vibe && !beforeResume && (signals.pause?.cause === 'usage-limit' || a[A.pauseCause] === 'usage-limit')) {
        clearUsagePause(next, event)
        signals.usageLimit = { ...recordTime(event), resetAt: null }
        markEnd('resume')
      }
      signals.pause = null
      next = endPause(next, event)
      if (!vibe && !beforeResume && a[A.pauseBy] === 'person') {
        if (signals.stop?.condition !== 'cancelled') signals.stop = null
        markEnd('resume')
      }
    }
  } else if (record.name === E.personAsked) {
    const handoff = { class: safeWord(a[A.questionKind]) ?? 'handoff', spanId: record.spanId }
    if (!late || awaitingPause || (signals.pause?.cause === 'usage-limit' && signals.exit?.reason !== 'finished')) {
      if (a[A.personWhy] !== 'infrastructure') signals.handoff = handoff
      else {
        const closed = signals.deferredQuestionClosedAt
        if (!closed || !beforeLoopResume(event, closed)) signals.infrastructureHandoff = handoff
      }
      const key = text(a[A.questionKey])
      // A question repeated after its pause ended carries its first time.
      const ofEndedPause = signals.pauseEndedAt !== undefined && beforeLoopResume(event, signals.pauseEndedAt)
      if (key !== null && !ofEndedPause) {
        signals.pauseQuestion = key
        signals.endedQuestions = endedQuestionsBut(signals, key)
      }
    }
  } else if (isSpanOf(record, S.person)) {
    if (signals.infrastructureHandoff?.spanId === record.spanId) delete signals.infrastructureHandoff
    else if (
      signals.handoff?.spanId === record.spanId ||
      (!signals.infrastructureHandoff && a[A.personWhy] === undefined)
    ) {
      signals.handoff = null
    }
  } else if (record.name === E.stopRuleMet) {
    const rule = text(a[A.rule])
    const condition = rule === null ? null : (CONDITION_OF_RULE[rule] ?? rule)
    if (condition && !late && !beforeResume) {
      if (condition === 'green') signals.endedReady = true
      else signals.stop = { condition }
      markEnd()
    }
  } else if (record.name === E.cancelled) {
    if (!late) {
      signals.pause = null
      signals.stop = { condition: 'cancelled' }
      markEnd()
      next = endPause(next, event)
    }
  } else if (record.name === E.exited) {
    // A review's exit delivered behind a newer end of the task changes nothing, like its run's end.
    if (vibe && late) return next
    const kind = text(a[A.exitKind])
    const reason = kind === null ? 'unknown' : (REASON_OF_EXIT_KIND[kind] ?? kind)
    signals.exit = { reason, lastDecision: safeWord(a[A.errorType]) ?? reason, recordedAt: recordTime(event) }
    if (reason === 'finished') {
      signals.endedReady = true
      signals.over = true
    }
    if (vibe) {
      // A newer review that crashed wrote no end of its own: the earlier review's stop no longer says where the task is.
      const earlier = signals.stop?.review
      const crashed = reason !== 'finished' && !isSessionRecord(record)
      if (crashed && earlier && earlier.run !== record.traceId) signals.stop = null
      noteReviewEnd()
    }
    markEnd()
    if (!late && driverLeft(signals.exit)) next = endPausedRun(next, record)
  } else if (isSpanOf(record, S.run) && vibe) {
    // A vibe task is reviewed by separate review runs, none of which writes a round: the newest review's end replaces
    // what an earlier review's end set, and an end delivered behind a newer end of the task changes nothing.
    if (!late && (outcome === 'ready' || outcome === 'stopped')) {
      const word = noteReviewEnd()
      signals.endedReady = outcome === 'ready'
      signals.over = outcome === 'ready'
      signals.stop = outcome === 'stopped' ? { condition: 'stopped', review: { run: record.traceId, word } } : null
      // A vibe review ends ready only once both approvals are posted, so a reviewer's finished turn here approved.
      if (outcome === 'ready') next = { ...next, rounds: next.rounds.map(withApprovals) }
      markEnd()
    }
  } else if (isSpanOf(record, S.run)) {
    if (!late) next = endPausedRun(next, record)
    if (outcome === 'ready') {
      signals.endedReady = true
      signals.over = true
      markEnd()
    } else if (outcome === 'stopped' && signals.stop === null && !signals.endedReady) {
      signals.stop = { condition: 'stopped' }
      markEnd()
    }
  } else if (record.name === E.changeOpened) {
    next = { ...withPr(next, changeNumber(a[A.change])), prUrl: text(a[A.changeLink]) }
  } else if (record.name === E.changeConflicted) {
    if (!late) {
      signals.endedReady = false
      signals.over = false
      delete signals.checks
    }
  } else if (record.name === E.stageChanged) {
    // An approved run sent back to its developer, such as by a failed required check, is at work again and not ready.
    if (!late && a[A.stageTo] === 'develop') {
      // The run is carrying on. A pause ended by the run alone could also mean it ended.
      if (!vibe && !beforeResume) {
        if (signals.stop?.condition !== 'cancelled') signals.stop = null
        markEnd('resume')
        next = endPause(next, event)
      }
      signals.endedReady = false
      signals.over = false
      delete signals.checks
    }
  } else if (isSpanOf(record, S.checks) && a[A.checkWhere] === 'ci') {
    // The pull request's own checks. The newest read stands, whenever it is delivered.
    const result = a[A.result]
    const at = nanosToMs(record.time) ?? event.receivedAt
    if (
      (result === 'green' || result === 'red' || result === 'pending' || result === 'skipped') &&
      at >= (signals.checks?.at ?? 0)
    )
      signals.checks = { result, at }
  } else if (record.name === E.changeMerged || record.name === E.changeClosed) {
    signals.change = {
      state: record.name === E.changeMerged ? 'merged' : 'closed',
      at: nanosToMs(record.time) ?? event.receivedAt
    }
    next = endPause(next, event)
  }
  return next
}

/** The records of a run's story: the round, the seats, the checks and the review, the pause and the stop, the change. */
const STORY_EVENTS: ReadonlySet<string> = new Set([
  E.runStarted,
  E.roundStarted,
  E.agentStarted,
  E.checkRead,
  E.reviewVerdicts,
  E.pauseStarted,
  E.personAsked,
  E.stopRuleMet,
  E.exited,
  E.changeConflicted,
  E.changeOpened,
  E.changeMerged,
  E.changeClosed,
  E.adviceAsked,
  E.adviceNotAsked,
  E.adviceAnswered,
  E.adviceChecked,
  E.adviceDecided
])

/** The records of the Advisor, a process of its own: they are not the loop going on. */
const ADVICE_EVENTS: ReadonlySet<string> = new Set([
  E.adviceAsked,
  E.adviceNotAsked,
  E.adviceAnswered,
  E.adviceChecked,
  E.adviceDecided
])

const STOP_RULES: readonly string[] = Object.keys(CONDITION_OF_RULE)
const EXIT_KINDS: readonly string[] = Object.keys(REASON_OF_EXIT_KIND)

/**
 * The only parts of a record the narration may read, copied one by one: whole numbers, flags, and words from a closed
 * vocabulary or of a bounded safe shape. Every other attribute, any step's file or command, a finding, a reason's text
 * and a pause reason the narration's table does not know are left out, so the words a browser later shows are
 * generated from known facts and never carry a recorded string. `null` for a record that is not in the story.
 */
export function permittedNarratable(record: OtelRecord): NarratableRecord | null {
  const a = record.attributes
  const round = roundOfRecord(record)
  const keep = (attributes: Record<string, unknown>): NarratableRecord => ({
    kind: record.kind,
    name: record.name,
    startTime: record.startTime,
    time: record.time,
    attributes
  })
  const roundAttributes = round === null ? {} : { [A.roundNumber]: round }
  if (record.kind === 'span') {
    if (isSpanOf(record, S.round)) {
      const outcome = a[A.roundOutcome]
      return keep({
        ...roundAttributes,
        ...(outcome === 'green' || outcome === 'changes_requested' || outcome === 'escalated' || outcome === 'stopped'
          ? { [A.roundOutcome]: outcome }
          : {})
      })
    }
    if (isSpanOf(record, S.agent)) {
      const seat = safeWord(a[A.agentName]) ?? safeWord(a[A.seat])
      return keep({
        ...(seat === null ? {} : { [A.agentName]: seat }),
        ...(a[A.errorType] === undefined ? {} : { [A.errorType]: safeWord(a[A.errorType]) ?? 'error' }),
        ...(a[A.agentOutcome] === 'escalation' ? { [A.agentOutcome]: 'escalation' } : {})
      })
    }
    if (isSpanOf(record, S.run)) {
      const outcome = a[A.runOutcome]
      return keep(outcome === 'ready' || outcome === 'stopped' ? { [A.runOutcome]: outcome } : {})
    }
    if (isSpanOf(record, S.pause)) {
      const by = a[A.pauseBy]
      return keep(by === 'person' || by === 'run' ? { [A.pauseBy]: by } : {})
    }
    return null
  }
  if (!STORY_EVENTS.has(record.name)) return null
  switch (record.name) {
    case E.roundStarted:
      return keep(roundAttributes)
    case E.agentStarted: {
      const seat = safeWord(a[A.agentName]) ?? safeWord(a[A.seat])
      return keep({ ...roundAttributes, ...(seat === null ? {} : { [A.agentName]: seat }) })
    }
    case E.checkRead:
      return keep({
        ...roundAttributes,
        ...(typeof a[A.checksGreen] === 'boolean' ? { [A.checksGreen]: a[A.checksGreen] } : {})
      })
    case E.reviewVerdicts: {
      const seats = strings(a[A.seats]).map((seat) => safeWord(seat) ?? '')
      const words = list(a[A.verdicts])
      return keep({
        ...roundAttributes,
        [A.seats]: seats,
        [A.verdicts]: seats.map((_, i) => {
          const word = words[i]
          return typeof word === 'string' ? (VERDICT_WORDS[word] ?? 'changes_requested') : ''
        }),
        ...(whole(a[A.blockingCount]) === null ? {} : { [A.blockingCount]: whole(a[A.blockingCount]) })
      })
    }
    case E.pauseStarted: {
      // A reason the narration's table does not know is not shown: the pause is told bare.
      const why = text(a[A.pauseWhy])
      const known = why !== null && knownCode(why) !== null
      const cause = knownCause(a[A.pauseCause])
      return keep({
        ...roundAttributes,
        ...(known ? { [A.pauseWhy]: why } : {}),
        ...(cause === undefined ? {} : { [A.pauseCause]: cause })
      })
    }
    case E.stopRuleMet:
      return keep(
        typeof a[A.rule] === 'string' && STOP_RULES.includes(a[A.rule] as string) ? { [A.rule]: a[A.rule] } : {}
      )
    case E.exited: {
      const kind = a[A.exitKind]
      const code = whole(a[A.exitCode])
      const error = safeWord(a[A.errorType])
      return keep({
        ...(typeof kind === 'string' && EXIT_KINDS.includes(kind) ? { [A.exitKind]: kind } : {}),
        ...(code === null ? {} : { [A.exitCode]: code }),
        ...(error === null ? {} : { [A.errorType]: error })
      })
    }
    case E.changeConflicted: {
      const attempt = whole(a[A.changeReentry])
      const change = changeNumber(a[A.workChange])
      return keep({
        ...(attempt === null ? {} : { [A.changeReentry]: attempt }),
        ...(change === null ? {} : { [A.workChange]: change })
      })
    }
    case E.changeOpened:
    case E.changeMerged:
    case E.changeClosed: {
      const change = changeNumber(a[A.change]) ?? changeNumber(a[A.workChange])
      return keep(change === null ? {} : { [A.change]: String(change) })
    }
    case E.adviceAsked:
    case E.adviceNotAsked:
    case E.adviceAnswered:
    case E.adviceChecked:
    case E.adviceDecided: {
      const known = (attribute: string, words: readonly string[]) => {
        const value = a[attribute]
        return typeof value === 'string' && words.includes(value) ? { [attribute]: value } : {}
      }
      return keep({
        ...roundAttributes,
        ...known(A.reason, ADVICE_REASON_WORDS),
        ...known(A.adviceOutcome, record.name === E.adviceChecked ? ADVICE_CHECK_WORDS : ADVICE_ANSWER_WORDS),
        ...known(A.adviceDecision, ADVICE_DECISION_WORDS)
      })
    }
    default:
      return keep({})
  }
}

/** Whether the record's own event is one a person has to answer, read from the same tables the state rules use. */
function personNeededByRecord(record: OtelRecord, narratable: NarratableRecord): boolean {
  const a = narratable.attributes
  if (isSpanOf(record, S.agent)) return a[A.agentOutcome] === 'escalation'
  if (isSpanOf(record, S.round)) return a[A.roundOutcome] === 'escalated'
  if (record.name === E.personAsked) return true
  if (record.name === E.pauseStarted) {
    const why = text(a[A.pauseWhy])
    return pauseWaitsOn(why, why, knownCause(a[A.pauseCause])) === 'person'
  }
  if (record.name === E.stopRuleMet) {
    const rule = text(a[A.rule])
    return rule !== null && reasonWaitsOn(CONDITION_OF_RULE[rule] ?? rule) === 'person'
  }
  return false
}

function seatNamesOf(task: TaskPicture, narratable: NarratableRecord): SeatNames {
  const names: Record<string, { reading: string; reviews: boolean }> = {}
  const add = (seat: string | null) => {
    if (seat !== null) names[seat] = { reading: seat, reviews: seat !== DEVELOPER_SEAT && task.runSeats.includes(seat) }
  }
  for (const seat of task.runSeats) add(seat)
  add(safeWord(narratable.attributes[A.agentName]))
  for (const seat of strings(narratable.attributes[A.seats])) add(safeWord(seat))
  return names
}

/** An ended span's length in ms, its start to its end; `null` for a point event and for a span whose times are unreadable. */
function lengthOfSpan(record: OtelRecord): number | null {
  if (record.kind !== 'span') return null
  const start = nanosToMs(record.startTime)
  const end = nanosToMs(record.time)
  return start !== null && end !== null && end >= start ? end - start : null
}

function addStory(task: TaskPicture, record: OtelRecord, event: RecordEvent): TaskPicture {
  const narratable = permittedNarratable(record)
  if (narratable === null) return task
  const identity = identityOf(record)
  // A replayed record carries the identity it had: it is the same entry, never a second one.
  if (task.feed.some((f) => f.id === identity)) return task
  const round = roundOfRecord(record)
  const read = round === null ? undefined : task.gateReads[String(round)]
  // The round end states the round's confidence from the confidence record read before it.
  const earlier: NarratableRecord[] = read
    ? [
        {
          kind: 'event',
          name: E.confidenceStated,
          startTime: null,
          time: '0',
          attributes: {
            [A.roundNumber]: read.round,
            [A.confidence]: read.confidence,
            [A.confidenceAfterExtraTurn]: read.afterExtraTurn
          }
        }
      ]
    : []
  const line = narrateRecord(narratable, seatNamesOf(task, narratable), earlier)
  if (line === null) return task
  const entry: FeedLine = {
    id: identity,
    position: event.position,
    at: event.receivedAt,
    kind: line.kind,
    text: line.text,
    lengthMs: lengthOfSpan(record),
    ...(ADVICE_EVENTS.has(record.name) ? { aside: true } : {}),
    personNeeded: personNeededByRecord(record, narratable),
    // The command as the task stood when this record was read: kept with the entry, never refreshed from a later one.
    command: whoAndCommand(task, standingOf(task, null).state).command
  }
  const asked = task.signals.handoff !== null || task.signals.infrastructureHandoff !== undefined
  return { ...task, feed: storyWith(task.feed, entry, narratable, asked) }
}

/** The moments of a test run that carry its count. */
const TEST_RUN_MOMENTS: ReadonlySet<unknown> = new Set(['started', 'file_done', 'file_failed', 'progress', 'ended'])

/**
 * The test runs still going after `record`. A run's start, 60-second and end records carry its counts whole; a
 * finished file carries the files done, and adds one failure when it failed. A run leaves at its own end record, with
 * its loop run's exit or cancellation, and at a new start or the change's merge or close.
 */
function testRunsAfter(task: TaskPicture, record: OtelRecord): TerminalTestRun[] {
  const runs = task.terminalTestRuns ?? []
  const a = record.attributes
  if (a[A.provenance] === 'reported') return runs
  if (record.name === E.runStarted || task.signals.change !== null) return []
  if (record.name === E.cancelled || record.name === E.exited) return runs.filter((run) => run.trace !== record.traceId)
  const moment = a[A.changePushMoment]
  const kind = text(a[A.changeTestRun])
  if (record.name !== E.changePushProgress || kind === null || !TEST_RUN_MOMENTS.has(moment)) return runs
  const key = `${record.traceId}/${text(a[A.changePushId]) ?? ''}/${kind}`
  const others = runs.filter((run) => run.key !== key)
  if (moment === 'ended') return others
  const before = moment === 'started' ? undefined : runs.find((run) => run.key === key)
  const failedFile = moment === 'file_done' && a[A.result] === 'failed' ? 1 : 0
  const run: TerminalTestRun = {
    key,
    trace: record.traceId,
    done: whole(a[A.changeTestsDone]) ?? before?.done ?? 0,
    total: whole(a[A.changeTestsPicked]) ?? before?.total ?? null,
    failed: whole(a[A.changeTestsFailed]) ?? (before?.failed ?? 0) + failedFile
  }
  return [...others, run]
}

/**
 * The task with the record's terminal line, if the record has one: the shell follower's own translation
 * (`translateRecord`), its step's file or command included. The line goes on the task's terminal, never into its
 * story, and the memory the translation carries goes with the task.
 */
function addTerminal(task: TaskPicture, { record, position, receivedAt }: RecordEvent): TaskPicture {
  const known = rememberAgent(task.terminalMemory, record)
  const { memory, translation } = translateRecord(known, record)
  const follow = translation?.line
  const line = translation?.terminal
  const stage = follow?.kind === 'primary' && isStage(follow.meta.stage) ? follow.meta.stage : null
  const round = line?.round ?? null
  const startsStage = stage !== null && round !== null && round > 0
  const endsStage =
    follow?.kind === 'reset' || (follow?.kind === 'primary' && follow.endsStage) || task.signals.change !== null
  let next: TaskPicture = { ...task, terminalMemory: memory, terminalTestRuns: testRunsAfter(task, record) }
  if (startsStage || endsStage) {
    const recorded = nanosToMs(record.time)
    const at = recorded === null ? receivedAt : recorded
    next = closeStage(next, at)
    next.terminalStage =
      startsStage && !endsStage && isStageTime(at) ? { stage, round, at, position, reported: 0 } : null
  }
  if (line == null) return next
  const open = next.terminalStage
  if (open && open.reported > (open.sealed ?? 0)) {
    // The clock ran ahead of the Log: a record written earlier keeps only the lines up to its own time.
    const upTo = stageSteps(open, nanosToMs(record.time) ?? receivedAt, committedTerminalEnd(next))
    if (upTo < open.reported) next.terminalRevision = (next.terminalRevision ?? 0) + 1
    next = sealStageSteps(next, open, upTo)
    next.terminalStage = { ...open, reported: upTo, sealed: upTo }
  }
  const n = committedTerminalEnd(next) + 1
  if (n > TERMINAL_CURSOR_MAX) return next
  return trimTerminal({ ...next, terminal: [...next.terminal, { ...line, recordName: record.name, position, n }] }, n)
}

/** The records that follow a run's end and say nothing about the board: a revert and an incident. */
const READ_PAST: ReadonlySet<string> = new Set([E.changeReverted, E.changeIncident])

/**
 * Whether the task holds nothing but what its start says: nothing read of it at all, an earlier start, or only an agent
 * session's own records while it is held off the board.
 */
function knownByStartAlone(known: TaskPicture | undefined, held: TaskPicture | undefined): boolean {
  if (held !== undefined && held.signals.change === null && held.lateOnly !== 'work') return true
  const before = known ?? held
  return before === undefined || before.signals.start !== undefined
}

/**
 * Reads one record of the Log's OpenTelemetry model into the picture. A record at a position already read changes
 * nothing but the repeat count. Every record of a run moves its task's last sign, the two-minute sign of life
 * included (a refused start, which is no run, moves none of a task shown for another reason); only `tick` moves silence into amber and presumed dead. State is worked out against the picture's own
 * `now`. A merged or closed task already an hour past its end record is not kept.
 */
export function reduceRecord(picture: Picture, event: RecordEvent): Picture {
  if (picture.readThrough !== null && event.position <= picture.readThrough) {
    return { ...picture, repeated: picture.repeated + 1 }
  }
  const read: Picture = { ...picture, readThrough: event.position }
  const { record } = event
  if (READ_PAST.has(record.name)) return read
  const id = taskOfRecord(read, record)
  if (id === null) return read
  if (ADVICE_EVENTS.has(record.name)) return reduceAdvice(read, event, id)
  if (isRefusedStart(record)) return reduceRefusedStart(read, event, id)

  const known = read.tasks.find((t) => t.task === id)
  // A run whose task already left the picture stays gone: its later records (the exit written just after the merge, a
  // span delivered late, its own start read after its end) never bring the task back without its end. A new run of
  // the task, on its own trace, starts it again.
  const held = known === undefined ? read.held?.[String(id)] : undefined
  if (known === undefined && held === undefined && record.traceId !== '' && read.loops[record.traceId] === id) {
    return read
  }
  // Two kinds of task add no row, since it would have no title, no rounds and no pull request: one the picture holds
  // only a merged or closed record of, and one it holds only an agent session's own records of. Each is held off the
  // board, all of it read, until a record that is not of its kind arrives.
  const heldEnded = held === undefined ? null : held.signals.change !== null
  const endRecord = record.name === E.changeMerged || record.name === E.changeClosed
  // A task held for late work records is not one known only from its session.
  const heldSessionOnly = held === undefined || (heldEnded === false && held.lateOnly !== 'work')
  const holds = known === undefined && (endRecord ? heldEnded !== false : isSessionRecord(record) && heldSessionOnly)
  const lateOnly = lateOnlyAfter(known ?? held, record, read.silence?.deadMs ?? DEFAULT_SILENCE.deadMs)
  let task = known ?? held ?? newTask(id, event.receivedAt)
  const started = isStartedStart(record) && knownByStartAlone(known, held)
  // A refusal ends at the task's next record. A start that went on, or failed, ends when a run writes of the task.
  const { start } = task.signals
  if (start && (start.as === 'refused' || started || (!NOT_OF_A_RUN.has(record.name) && !isSessionRecord(record))))
    task = withoutStart(task)
  // A run started on another trace begins the task over. A vibe task's review and session runs are traces of one task,
  // so a start of either joins what the other recorded (its pull request, its merge) and never begins it over.
  if (
    record.name === E.runStarted &&
    task.loopIds.length > 0 &&
    !task.loopIds.includes(record.traceId) &&
    !isVibeRecord(record)
  ) {
    task = freshRun(task)
  }
  if (record.traceId !== '' && !task.loopIds.includes(record.traceId)) {
    task = { ...task, loopIds: [...task.loopIds, record.traceId] }
  }
  // A swept session's outcome closes the chat. It gives neither a task outcome nor a line about the task ending.
  const swept = isSweptSessionEnd(record)
  const wasReady = isReady(task)
  if (!swept) task = withReadyRound(readOtelRecord(task, record, event))
  task = withStart(task, record, event, started)
  const { lateOnly: _before, ...unmarked } = task
  task = { ...unmarked, ...(lateOnly === undefined ? {} : { lateOnly }) }
  task = { ...task, lastSign: Math.max(task.lastSign, event.receivedAt) }
  if (!swept) {
    task = withReadyTime(task, wasReady, record, event)
    task = withWait(task, event.receivedAt)
    task = addStory(task, record, event)
    task = addTerminal(task, event)
  }

  const settled = settle(task, read.now, read.silence, read.timeZone)
  const left = hasLeft(settled, read.now)
  const others = withoutHeld(read.held, id)
  // A third kind is held whether or not it was on the board: only late records and no start, with nothing but its
  // silence to put it in a state. A task that leaves the board for it gives up its runs, so it can come back.
  const waitsOnSilence = settled.lateOnly !== undefined && silenceDecides(settled, read.now)
  if ((holds || waitsOnSilence) && !left) {
    const tasks = known === undefined ? read.tasks : read.tasks.filter((t) => t.task !== id)
    const loops = known === undefined ? read.loops : withoutLoops(read.loops, settled.loopIds)
    return { ...read, tasks, loops, held: boundedHeld({ ...others, [String(id)]: settled }) }
  }
  // The record's run belongs to the task; a task that was held also keeps the runs its held end was read on.
  const loops = withLoops(read.loops, held === undefined ? [record.traceId] : task.loopIds, id)
  const rest = read.tasks.filter((t) => t.task !== id)
  const kept = left ? rest : [...rest, settled]
  return withHeld({ ...read, loops, tasks: ordered(kept) }, others)
}

/** The record of a start that was refused before its run existed. One that went on records the result `ok`. */
function isRefusedStart({ name, attributes }: OtelRecord): boolean {
  return name === E.commandCompleted && attributes[A.action] === 'task_start' && attributes[A.result] === 'refused'
}

/** The record of a start that went on, right before its run. */
function isStartedStart({ name, attributes }: OtelRecord): boolean {
  return name === E.commandCompleted && attributes[A.action] === 'task_start' && attributes[A.result] === 'ok'
}

/** The record a `task run` command that ended with an error writes of its own end; it names no task. */
function isFailedStartCommand({ name, attributes }: OtelRecord): boolean {
  return (
    name === E.commandCompleted &&
    attributes[A.action] === 'cli_command' &&
    attributes[A.target] === 'task run' &&
    attributes[A.result] === 'error'
  )
}

/** The task with what this record says of its start: starting, or failed when the command of that start ended in error. */
function withStart(task: TaskPicture, record: OtelRecord, event: RecordEvent, started: boolean): TaskPicture {
  const { start } = task.signals
  if (started) {
    const signal = { as: 'starting' as const, trace: record.traceId, at: recordTime(event) }
    return { ...task, signals: { ...task.signals, start: signal } }
  }
  if (start?.as !== 'starting' || start.trace !== record.traceId || !isFailedStartCommand(record)) return task
  return { ...task, signals: { ...task.signals, start: { ...start, as: 'failed' } } }
}

/** The task with nothing said of its start: neither the signal nor the wait it opened, which counts in no total. */
function withoutStart(task: TaskPicture): TaskPicture {
  if (!task.signals.start) return task
  const { start: _gone, ...signals } = task.signals
  return { ...task, signals: { ...signals, wait: null } }
}

/**
 * A refused start. It is the state of a task the picture holds nothing else of, an earlier refusal, a failed start or
 * an agent session's own records apart. Any other task keeps its row as it is and gets the terminal line alone. The record's
 * trace is no run, so it joins neither the task's runs nor `loops`.
 */
function reduceRefusedStart(picture: Picture, event: RecordEvent, id: number): Picture {
  const { record } = event
  const known = picture.tasks.find((t) => t.task === id)
  const held = known === undefined ? picture.held?.[String(id)] : undefined
  const before = known ?? held
  // A task that left the board is still held by the runs `loops` remembers.
  if (before === undefined && Object.values(picture.loops).includes(id)) return picture
  // A start that went on is still coming up, so a refusal beside it changes nothing in its row.
  if (before !== undefined && (!knownByStartAlone(known, held) || before.signals.start?.as === 'starting')) {
    const read = addTerminal(before, event)
    return known === undefined
      ? { ...picture, held: { ...picture.held, [String(id)]: read } }
      : { ...picture, tasks: picture.tasks.map((t) => (t.task === id ? read : t)) }
  }

  const from = before ?? newTask(id, event.receivedAt)
  const earlier = from.signals.start
  const start: TaskPicture['signals']['start'] =
    earlier && beforeLoopResume(event, earlier.at)
      ? earlier
      : { as: 'refused', kind: safeWord(record.attributes[A.errorType]) ?? 'other', at: recordTime(event) }
  const lateOnly = lateOnlyAfter(before, record, picture.silence?.deadMs ?? DEFAULT_SILENCE.deadMs)
  const { lateOnly: _before, ...unmarked } = from
  let task: TaskPicture = {
    ...unmarked,
    ...(lateOnly === undefined ? {} : { lateOnly }),
    machine: machineName(record.resource[A.osType]) ?? from.machine,
    lastSign: Math.max(from.lastSign, event.receivedAt),
    signals: { ...from.signals, start }
  }
  task = addTerminal(withWait(task, event.receivedAt), event)
  const settled = settle(task, picture.now, picture.silence, picture.timeZone)
  const loops = held === undefined ? picture.loops : withLoops(picture.loops, held.loopIds, id)
  const tasks = ordered([...picture.tasks.filter((t) => t.task !== id), settled])
  return withHeld({ ...picture, loops, tasks }, withoutHeld(picture.held, id))
}

/**
 * A record of the Advisor, read into a task the picture already holds: its round's entry, one story line and one
 * terminal line. The task's state, wait, last sign, place on or off the board, rounds, seats and tokens stay as they
 * are, so it is never settled again; and a task the picture does not hold is not started by one.
 */
function reduceAdvice(picture: Picture, event: RecordEvent, id: number): Picture {
  const { attributes } = event.record
  const provenance = attributes[A.provenance]
  // The terminal takes the same known words as the story.
  const known = {
    ...event.record,
    attributes: {
      ...(permittedNarratable(event.record)?.attributes as OtelRecord['attributes']),
      ...(provenance === undefined ? {} : { [A.provenance]: provenance })
    }
  }
  const apply = (task: TaskPicture): TaskPicture => {
    const read = addStory(withAdviceStates(readAdvice(task, event)), event.record, event)
    return addTerminal(read, { ...event, record: known })
  }
  if (picture.tasks.some((t) => t.task === id)) {
    return { ...picture, tasks: picture.tasks.map((t) => (t.task === id ? apply(t) : t)) }
  }
  const held = picture.held?.[String(id)]
  return held === undefined ? picture : { ...picture, held: { ...picture.held, [String(id)]: apply(held) } }
}

/** The picture holding the off-board tasks given; with no `held` key at all when there are none. */
function withHeld(picture: Picture, held: Picture['held']): Picture {
  const { held: _previous, ...rest } = picture
  return held === undefined ? rest : { ...rest, held }
}

/** The held tasks without one task; absent when none is left. */
function withoutHeld(held: Picture['held'], id: number): Picture['held'] {
  if (held === undefined || !(String(id) in held)) return held
  const { [String(id)]: _gone, ...rest } = held
  return Object.keys(rest).length > 0 ? rest : undefined
}

/**
 * The held tasks without an end kept to the newest by last sign: `HELD_SESSION_TASKS_KEPT` of those known only from
 * session records and, apart from them, `HELD_LATE_TASKS_KEPT` of those held for late work records.
 */
function boundedHeld(held: Record<string, TaskPicture>): Record<string, TaskPicture> {
  const dropped = new Set<string>()
  const open = Object.entries(held).filter(([, task]) => task.signals.change === null)
  for (const [late, kept] of [
    [false, HELD_SESSION_TASKS_KEPT],
    [true, HELD_LATE_TASKS_KEPT]
  ] as const) {
    const kind = open.filter(([, task]) => (task.lateOnly === 'work') === late)
    if (kind.length <= kept) continue
    kind.sort(([, a], [, b]) => a.lastSign - b.lastSign)
    for (const [key] of kind.slice(0, kind.length - kept)) dropped.add(key)
  }
  if (dropped.size === 0) return held
  return Object.fromEntries(Object.entries(held).filter(([key]) => !dropped.has(key)))
}

/** The loops map without the runs given; the same map when it holds none of them. */
function withoutLoops(loops: Picture['loops'], traces: readonly string[]): Picture['loops'] {
  if (!traces.some((trace) => trace in loops)) return loops
  return Object.fromEntries(Object.entries(loops).filter(([trace]) => !traces.includes(trace)))
}

/** The loops map with each of the runs given belonging to the task; the same map when it already says so. */
function withLoops(loops: Picture['loops'], traces: readonly string[], id: number): Picture['loops'] {
  const missing = traces.filter((trace) => trace !== '' && loops[trace] !== id)
  if (missing.length === 0) return loops
  const next = { ...loops }
  for (const trace of missing) next[trace] = id
  return next
}

/** Reads records in the order given; the same records in the same order always give the same picture. */
export function reduceAllRecords(picture: Picture, events: Iterable<RecordEvent>): Picture {
  let next = picture
  for (const event of events) next = reduceRecord(next, event)
  return next
}
