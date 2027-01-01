import {
  postTaskComment,
  quietRepositoryTracker,
  repositoryTracker,
  type TrackerSource
} from '@harness/workflow/tools/task-contract/forge/task-tracker'
import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { LogHandle } from '@attalabs/vinaya-log-sdk/writer'
import type { BatchScope } from '@harness/kernel/run-paths'
import { taskToolError, type TaskStartResult, type TaskToolErrorKind } from '@harness/kernel/tools/catalog/task-tools'
import { runtimeDirForThisRepo, tasksExecutionRoot, runPath } from '@harness/kernel/run-paths'
import { resolveTrustedPrincipals } from '@harness/workflow/integration/config/compose'
import { newestPrincipalRulingOrdinal } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import {
  hasOpenClosingPullRequest,
  outsideTaskBranch,
  type ClosingPullRequest
} from '@harness/workflow/tools/edge-resolve'
import { parseRationaleFields } from '@harness/workflow/tools/task-contract/brief-render'
import { resolveModelFromRationale } from '@harness/workflow/tools/task-contract/dispatch-task'
import { isPlainModelName } from '@harness/workflow/tools/task-contract/agent-model'
import { readIssueAgentAndModel } from '@harness/workflow/tools/task-contract/forge/forge-write'
import { spanIdFor } from '@attalabs/vinaya-log-sdk/ids'
import {
  type PersonAnsweredRecord,
  type PersonAskedRecord,
  type RecordScope,
  writePersonAnswered,
  writePersonAsked
} from '@harness/kernel/log/outside-log.js'
import { fetchTaskComments, markerComments, readTask } from '../driver/developer-dispatch.js'
import {
  describeUsageLimitPause,
  isGitHubConnectionFailure,
  isGitHubRateLimitError,
  isSelfResumingPauseDetail,
  isUsageLimitPauseDetail,
  MAX_INFRASTRUCTURE_RETRIES,
  rateLimitWaitMs,
  usageLimitAgentFromDetail,
  usageLimitResetFromDetail
} from '../driver/round-assess.js'
import { defaultControlStoreDeps, readLoopState } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { readEngineRestarts } from '@harness/workflow/bin/run-lifecycle.js'
import { isInputChangePause } from '@harness/workflow/executing/handoff'
import type { CallerContext } from '@harness/workflow/integration/server'
import {
  type BatchDecision,
  type BatchPullRequestState,
  type BatchRunReading,
  type BatchSnapshot,
  type BatchTaskSnapshot,
  decideBatch,
  NO_RUN,
  roomHold,
  type TaskDisposition
} from './batch-eligibility'
import {
  createRoomReaders,
  judgeRoom,
  readRoom,
  recentStartCount,
  type RoomReaders,
  type RoomSources,
  shortAmountsText,
  unreadRoomLines
} from './free-space'
import { liveRoomWait, START_WAITS_PHRASE } from './run-wait'
import {
  acquireDispatchLock,
  type BatchCompletion,
  type BatchLogAttempt,
  type BatchLogEvent,
  type BatchRecord,
  type BatchTask,
  type CancelCause,
  type CompletedTask,
  clearStartRefusal,
  EVERY_PLAN_BATCH,
  markDispatchStarted,
  recordBatchTasks,
  readUnfinishedBatch,
  clearStopContinuations,
  dispatchClaimPath,
  noteStartRefusal,
  readBatchCompletion,
  readDispatchClaim,
  recordDispatchLaunch,
  readStartRefusal,
  readStopContinuations,
  recordBatchCompletion,
  recordBatchLogTransition,
  recordDispatchClaim,
  recordStartRefusal,
  recordStopContinuation,
  type StartRefusal,
  type StartRefusalInputs
} from './batch-record'
import { recordStart, type StartRecorder, startAlreadyRecorded, startRefusalKind } from './start-refusal'
import { type AgentVendor, getProcessSnapshot } from '../dispatch/dispatch'
import {
  isAutomaticRecoveryPause,
  isDriverPidAlive,
  readDriverLock as readTokenedDriverLock,
  pauseMarker,
  type PauseState,
  readPauseState,
  sanitizePublicPauseDetail
} from '../driver/pause-resume.js'
import { engineRunInFlight, readEngineRun } from './task-run-engine'
import {
  claimLaunchIsAlive,
  createTaskStartHandler,
  defaultLaunch,
  defaultPauseDisposition,
  defaultTaskStartDeps,
  type LaunchOptions,
  readStartClaims,
  type TaskStartAnswer,
  resolvePauseDisposition,
  type TaskStartDeps
} from './start'
import {
  defaultMergeStepDeps,
  describeMergeOutcome,
  describePersonalWait,
  describeRiskyWait,
  type MergeDecision,
  type MergeStepOutcome,
  stepMerge
} from './batch-merge'
import { describeHostPause, HOST_PAUSED_PHRASE, type HostPause, hostPauseFolder, readHostPause } from './host-pause'
import { TASK_HELD_PHRASE, TASK_HOLD_UNKNOWN_PHRASE } from './task-hold'
import { hasLabel } from '@harness/workflow/tools/task-contract/forge/labels'
import {
  deriveLoopState,
  newestEnginePublication,
  newestPublication,
  pauseOver,
  readDriverLock,
  readStartClaim
} from './task-status'
import { findRecordedControllerRun } from './task-run-background'
import { readCapturedStderr } from './detached-launch'
import { processStartedAfterRecord } from './process-start'
import type { TaskToolCallResult } from './handlers'
import { numbersThatAreNoIssue } from '@harness/workflow/tools/plan-draft/check'
import { escapeDiagnostic, noIssueFindings } from './batch-start'

/**
 * The batch controller's tick and the process that repeats it.
 *
 * A tick gathers one fresh snapshot (the code host's view of each task's branch and pull
 * request, this host's run records), asks the eligibility decision which tasks start, and
 * starts each through the task start handler. The controller launches nothing itself: the
 * handler's request identity, claims, readiness check and liveness checks stay the one
 * implementation every start shares.
 */

/** The reason shown for a task whose branch or pull request exists with no run on this host. */
export const OUTSIDE_RUN_DETAIL =
  'a run found outside this host: its branch or pull request exists, and this host has no run record for it'

/** The process exit code for each way a batch ends. A failure of the process itself exits one. */
export const BATCH_EXIT = { merged: 0, failed: 1, paused: 3, cancelled: 4 } as const

export type BatchEnding = 'merged' | 'paused' | 'cancelled'

/** What the code host says about one task's branch and pull request. */
export type ForgeTaskReading = {
  pullRequest: BatchPullRequestState
  remoteBranch: boolean
  /** The number of the task's open pull request, when it has one. */
  openPullRequest?: number | null
  /** The number of the task's merged pull request, when it has one. */
  mergedPullRequest?: number | null
  /** The task Issue's update time, from the snapshot's one answer. Absent: the snapshot did not ask for the Issue. */
  issueUpdatedAt?: string | null
  /** The task Issue carries the blocked label, from the snapshot's one answer. */
  blocked?: boolean
  /** The default branch's commit, from the snapshot's one answer. Absent: the snapshot did not read it. */
  defaultBranchCommit?: string | null
}

/**
 * A task read beside tasks of other plans: `id` is then its own key among them, and `plan` names the plan and the
 * task number its branch and its batch records are made from. A task of one batch carries none.
 */
export type PlanTask = BatchTask & {
  plan?: {
    tranche: string
    number: string
    /** The plan has an unfinished batch on this host, whose dispatch claims say which tasks it started. */
    unfinishedBatch?: boolean
    /** Why the plan keeps its tasks from starting in the batch over every plan. */
    hold?: string
  }
  /** The task's Issue is no longer open. */
  closed?: true
}

/** What the batch over every plan reads beside what a batch of one plan reads. */
export type EveryPlanDeps = {
  plans: {
    read: (known: readonly BatchTask[]) => Promise<PlanTask[]>
    setAside: (error: unknown) => boolean
  }
  /** The snapshot's tasks with every other working loop of this host added, so that it takes a place. */
  otherLoops: NonNullable<BatchReadDeps['otherLoops']>
}

/** The dispatch claim of the batch over every plan for a task, or null when its own plan's unfinished batch owns it. */
function everyPlanClaim(
  runtimeDir: string,
  repo: BatchScope['repo'],
  task: PlanTask,
  readOnly = false
): ReturnType<typeof readDispatchClaim> {
  if (task.plan && readUnfinishedBatch(runtimeDir, { batch: task.plan.tranche, repo }) !== null) return null
  return readDispatchClaim(runtimeDir, { batch: EVERY_PLAN_BATCH, repo }, task.id, readOnly)
}

/** The batch and the task as the task's own plan names them. */
function inOwnPlan(batch: BatchRecord, task: PlanTask): { batch: BatchRecord; task: BatchTask } {
  if (!task.plan) return { batch, task }
  return { batch: { ...batch, tranche: task.plan.tranche }, task: { ...task, id: task.plan.number } }
}

export type BatchControllerDeps = {
  runtimeDir: string
  repo: BatchScope['repo']
  /** The pause of this computer. While there is one no task starts or is continued. */
  hostPause?: () => HostPause | null
  /** This computer's free disk space and memory. While one is too small no task starts or is continued. */
  room?: RoomReaders
  /** The code host's reading of every named task, keyed by task id. Read fresh on every tick. */
  readForge: (batch: BatchRecord, tasks: readonly BatchTask[]) => Promise<ReadonlyMap<string, ForgeTaskReading>>
  /** Whether an Issue outside the batch that a task depends on is closed as completed. */
  readOutsideMerged: (issue: number) => Promise<boolean>
  /**
   * Whether an Issue outside the batch that a task conflicts with is in flight: open, and either an open pull request
   * on the default branch closes it or its task branch exists. A read that fails rejects. Absent: no outside Issue is in flight.
   */
  readOutsideInFlight?: (issue: number) => Promise<boolean>
  /** Whether the code host closed a task's Issue as not planned. Absent: no task counts as cancelled that way. */
  readNotPlanned?: (issue: number) => Promise<boolean>
  /** The number of Principal rulings a task's Issue and its pull request received. Absent: zero. */
  readRulings?: (task: BatchTask, pullRequest: number | null) => Promise<number>
  now?: () => Date
  /** This host's run records for a task. */
  readRun: (task: BatchTask, batch: BatchRecord) => BatchRunReading | Promise<BatchRunReading>
  /** The merge step for a published task's open pull request. Absent: the batch merges nothing. */
  merge?: (task: BatchTask, pullRequest: number) => Promise<MergeStepOutcome>
  /** The agent and model each task starts with. Absent: every task starts with the batch's own. */
  chooseLaunch?: LaunchChooser
  /** The task start handler built for this batch. */
  startHandler: (input: unknown, ctx: CallerContext) => Promise<TaskToolCallResult<TaskStartResult>>
  sleep?: (ms: number) => Promise<void>
  intervalMs?: number
  /** The reset (epoch seconds) the code host reported for its latest rate-limit refusal. Absent or null: unknown. */
  readRateLimitReset?: () => Promise<number | null>
  /** The account's GraphQL budget the latest snapshot's own request reported. Absent or null: no budget is known. */
  readCodeHostBudget?: () => CodeHostBudget | null
  /** A digest of the main checkout's uncommitted tracked changes, read on this host. Absent: it never differs. */
  readCheckoutDigest?: () => string
  /** Posts a marked comment on a task's Issue and returns its URL; a failure throws. Absent: the batch posts no comment. */
  postIssueComment?: (issue: number, marker: string, body: string) => string | Promise<string>
  /** The code host's creation time of an Issue comment, by its id; a failure rejects. Absent: no creation time is read. */
  readCommentCreatedAt?: (issue: number, commentId: number) => Promise<string>
  /** Records one question to a person. Absent: nobody is asked. */
  askPerson?: (record: PersonAskedRecord, scope: RecordScope) => void
  /** Records a person question's answer. Absent: none is recorded. */
  answerPerson?: (record: PersonAnsweredRecord, scope: RecordScope) => void
  /** Records a start the batch refused before or around the start tool. Absent, nothing is recorded. */
  recordStart?: StartRecorder
  isPidAlive?: (pid: number) => boolean
  /** Removes a task's driver lock only if it still names this process id and token. Absent: no lock is removed. */
  releaseDriverLock?: (task: number, pid: number, token: string) => void | Promise<void>
  /** Whether a process a start claim of this task launched is still alive, by the claim's own identity check. Absent: read this host's start claims. */
  launchedProcessAlive?: (task: BatchTask, batch: BatchRecord) => boolean
  /** Whether the task's Engine run has not ended. Absent: read this host's Engine run records. */
  engineRunInFlight?: (task: BatchTask) => boolean
  /** Whether an Engine run of the task is on this host and was not cancelled. Absent: read this host's Engine run records. */
  engineRunNotCancelled?: (task: BatchTask) => boolean
  /** Whether the task's driver lock names a live process. Absent: read this host's driver lock. */
  driverLockAlive?: (task: BatchTask) => boolean
  log?: (line: string) => void
  batchLog?: LogHandle['batch'] | undefined
  batchLogDelivery?: BatchLogDelivery | undefined
  readBatchStartClaims?: () => ReturnType<typeof readStartClaims>
  /** How this process moves onto new loop source between ticks. Absent: it runs on its source until it ends. */
  source?: BatchSourceDeps
  /** Set for the batch over every plan, whose tasks change while it runs and which never ends. */
  everyPlan?: EveryPlanDeps
  /** Adds this host's other working loops to a snapshot. Absent: only the batch's own tasks take places. */
  otherLoops?: (
    tasks: readonly BatchTaskSnapshot[],
    batch: BatchRecord
  ) => BatchTaskSnapshot[] | Promise<BatchTaskSnapshot[]>
}

/** A batch process prepared on a newer source revision, ready to take over the batch. */
export type PreparedHandover = {
  revision: string
  /** Runs the replacement batch process to its end and returns its exit code. */
  start: () => Promise<number>
  dispose: () => void
}

export type BatchSourceDeps = {
  /** The source revision this process runs on. A throw (a source checkout that is not clean) keeps the batch on its source. */
  runningRevision: () => string
  /** The default branch's current tip, read from the remote. A throw keeps the batch on its source. */
  currentTip: () => string
  /** A private checkout of the tip with its dependencies installed, or null when the tip is the running revision. A throw keeps the batch on its source. */
  prepare: (tip: string) => PreparedHandover | null
}

export type BatchLogDelivery = {
  open: (emit: (writer: LogHandle['batch']) => void) => BatchLogAttempt | undefined
  recorded: (writerId: string) => boolean
}

export type BatchReadDeps = Pick<
  BatchControllerDeps,
  | 'runtimeDir'
  | 'repo'
  | 'hostPause'
  | 'room'
  | 'readForge'
  | 'readOutsideMerged'
  | 'readOutsideInFlight'
  | 'readNotPlanned'
  | 'readRun'
  | 'readCheckoutDigest'
  | 'readCodeHostBudget'
  | 'launchedProcessAlive'
  | 'engineRunInFlight'
  | 'engineRunNotCancelled'
  | 'driverLockAlive'
  | 'otherLoops'
  | 'now'
>

export const DEFAULT_TICK_INTERVAL_MS = 30_000

/** The longest wait between two code host reads while nothing changes: five minutes. */
const CODE_HOST_WAIT_CEILING_MS = 300_000

/** The budget floor: below one fifth of the hourly limit left, the batch reads the code host again only after the reset. */
const CODE_HOST_BUDGET_FLOOR_DIVISOR = 5

/** The account's GraphQL budget one snapshot's request reported: the hourly limit, the points left and the reset time. */
export type CodeHostBudget = { limit: number; remaining: number; resetAtMs: number }

/** The first wait after a start refused because the code host could not be reached, timed out or threw: one minute. */
export const START_BACKOFF_FIRST_MS = 60_000

/** The longest such wait: fifteen minutes. */
export const START_BACKOFF_CEILING_MS = 900_000

/** A refusal of the model an Issue names: only an edit of that Issue clears it. */
export class LaunchChoiceRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LaunchChoiceRefused'
  }
}

/** Where a refused start came from: the chooser, the handler's returned refusal, or an error the handler call threw. */
export type StartRefusalSource = 'chooser' | 'returned' | 'thrown'

/** What a refused start waits for: the code host's rate limit reset, a doubling backoff, or a change of what refused it. */
export type StartRefusalWait = 'rate_limit' | 'backoff' | 'needs_change'

/** Whether a failed code host read is the GitHub CLI saying nobody is signed in, or the credential is rejected. */
export function isGitHubSignInError(message: string): boolean {
  return /gh auth login|Bad credentials|HTTP 401/.test(message)
}

/**
 * Sorts one refused start from where it came from and that one attempt's own kind and message, never from the
 * agent. A thrown handler error waits a backoff; the chooser's refusal needs a change. A returned refusal is
 * transient only when it is a code host rate limit, a failure to reach the code host, or of the `timeout` kind:
 * a launch that exited arrives as `infrastructure` whatever its cause, so the kind alone never decides.
 */
export function classifyStartRefusal(
  source: StartRefusalSource,
  kind: TaskToolErrorKind,
  message: string
): StartRefusalWait {
  if (source === 'chooser') return 'needs_change'
  if (source === 'thrown') return 'backoff'
  if (isGitHubRateLimitError(new Error(message))) return 'rate_limit'
  if (kind === 'timeout' || isGitHubConnectionFailure(new Error(message))) return 'backoff'
  return 'needs_change'
}

/** Whether `after` is a time later than `before`. A missing `after` is never later; a missing `before` always is. */
function laterTime(before: string | null, after: string | null): boolean {
  if (after === null) return false
  if (before === null) return true
  const [was, is] = [Date.parse(before), Date.parse(after)]
  return Number.isFinite(was) && Number.isFinite(is) ? is > was : before !== after
}

/**
 * Whether any input read when a start was refused differs now. The Issue's update time counts only when later than
 * the stored one and than the creation time of the comment the batch posted itself: until that creation time is
 * read back, the Issue's update time counts for nothing.
 */
export function startRefusalInputsChanged(
  refusal: Pick<StartRefusal, 'commentUrl' | 'commentCreatedAt' | 'issueOnly'>,
  stored: StartRefusalInputs,
  current: StartRefusalInputs
): boolean {
  const commentPending = refusal.commentUrl !== undefined && refusal.commentCreatedAt === undefined
  const issueChanged =
    !commentPending &&
    laterTime(stored.issueUpdatedAt, current.issueUpdatedAt) &&
    (refusal.commentCreatedAt === undefined || laterTime(refusal.commentCreatedAt, current.issueUpdatedAt))
  // The hold of a task whose continuations ran out is released by its Issue alone: a merge pays for no new attempt.
  if (refusal.issueOnly) return issueChanged
  return (
    issueChanged ||
    (current.defaultBranchCommit !== null && current.defaultBranchCommit !== stored.defaultBranchCommit) ||
    current.checkoutDigest !== stored.checkoutDigest
  )
}

/** The refusal's message as one sanitized line: every line joined, then redacted and cut like a loop pause's public detail. */
function oneLineRefusal(message: string): string {
  const joined = message
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ')
  return sanitizePublicPauseDetail(joined)
}

/** What a launch's captured output follows in a refusal's message. */
const CAPTURED_OUTPUT = 'captured stderr:'

/**
 * What a refusal said, for telling whether it is the same one again: a launch's captured output without the line
 * clocks, so that one that ended after the answer compares equal to one that ended before it.
 */
function refusalSaid(message: string): string {
  const at = message.indexOf(CAPTURED_OUTPUT)
  return (at < 0 ? message : message.slice(at)).replace(LINE_CLOCK, '')
}

/** A clock that begins a line: a driver line's time of day, a runner line's ISO time, either one also in brackets. */
const LINE_CLOCK = /^\[?(?:\d{4}-\d{2}-\d{2}T)?\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\]? +/gm

/** The prefix of the line the Engine runner writes when it stops a start itself. */
const RUNNER_STOP_PREFIX = 'run-engine: '

/** The last line of a launch's output that starts with the runner's stop prefix, or undefined when there is none. */
export function runnerStopLine(output: string): string | undefined {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(RUNNER_STOP_PREFIX))
  return lines.at(-1)
}

/** A line that names an error: it begins with `error:`, or with an error class's name and a colon. */
const ERROR_LINE = /^(?:error|(?:[A-Z][\w$]*)?(?:Error|Exception)(?: \[[A-Z0-9_]+\])?):/

/** What follows an error's message: the first frame of its stack, or the runtime's version line. */
const AFTER_ERROR = /^(?:\s+at (?:.*:\d+\)?|.*\((?:native|<anonymous>)\))$|(?:Bun|Node\.js) v\d)/

/**
 * What the batch keeps of a refusal: the runner's stop line when there is one; else, for a launch's captured output
 * that names an error, what came before the output and the error, which starts at the last such line, the crash, and
 * ends before the stack, so that a message of several lines stays whole; else the whole message.
 */
function keptRefusal(message: string): string {
  const stop = runnerStopLine(message)
  if (stop !== undefined) return stop
  const at = message.indexOf(CAPTURED_OUTPUT)
  if (at < 0) return message
  const from = at + CAPTURED_OUTPUT.length
  const lines = message
    .slice(from)
    .split('\n')
    .map((line) => line.trimEnd())
  const last = lines.filter((line) => ERROR_LINE.test(line)).at(-1)
  if (last === undefined) return message
  const error = lines.slice(lines.lastIndexOf(last))
  const end = error.findIndex((line) => AFTER_ERROR.test(line))
  return `${message.slice(0, from)}\n${error
    .slice(0, end < 0 ? undefined : end)
    .join('\n')
    .trimEnd()}`
}

/** A digest of a checkout's changes, untracked files included: what `git status --porcelain --untracked-files=all` prints there. */
export function readCheckoutDigest(cwd: string): string {
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000
  })
  return createHash('sha256').update(status).digest('hex')
}

/** The caller identity the batch presents to the start handler. It is fixed per tranche, so a retry computes the same request identity. */
export function batchCaller(tranche: string): { caller: NonNullable<CallerContext['caller']> } {
  return { caller: { id: `batch:${tranche}` } }
}

export function developerBranchForTask(tranche: string, task: BatchTask): string {
  return `task/${tranche}/${task.id}`
}

// --- the start handler ------------------------------------------------------

/** What a task Issue says about the agent and model it runs on, and its suggested agent class. */
export type TaskIssueSelection = {
  /** The agent and model its header names, or null when it names no agent. */
  header: { agent: AgentVendor; model?: string | undefined } | null
  /** The Issue's own "Suggested agent-class" rationale field, when it has one. */
  agentClassField?: string | undefined
}

/** How a batch starts one task: the agent, the options its launch passes, and the model it runs on. */
export type TaskLaunchChoice = {
  agent: AgentVendor
  launch: LaunchOptions
  /** The model the task runs on. Undefined: the agent's own configured default. */
  model: string | undefined
}

export type LaunchChooser = (task: Pick<BatchTask, 'id' | 'issue'>) => Promise<TaskLaunchChoice>

/**
 * The choice for one task, from its Issue. A task that names no agent runs on the batch's own agent, model and
 * effort. A task that names an agent runs on it, with the model it names; naming none, on the batch's model when
 * that agent is the batch's, and otherwise on the model its suggested agent class maps to for that agent, or none,
 * so the agent's own configured default applies. The batch's model never reaches the other agent.
 */
export function chooseTaskLaunch(
  batch: Pick<BatchRecord, 'agent' | 'model' | 'effort'>,
  selection: TaskIssueSelection
): TaskLaunchChoice {
  const classModel = (agent: AgentVendor) => resolveModelFromRationale(agent, selection.agentClassField, undefined)
  const { header } = selection
  if (header?.model !== undefined && !isPlainModelName(header.model)) {
    throw new LaunchChoiceRefused(
      `the Issue names a model that is not a plain model name: ${JSON.stringify(header.model)}`
    )
  }
  if (header === null) {
    return {
      agent: batch.agent,
      launch: { model: batch.model, effort: batch.effort },
      model: batch.model ?? classModel(batch.agent)
    }
  }
  const model = header.model ?? (header.agent === batch.agent ? batch.model : classModel(header.agent))
  return {
    agent: header.agent,
    launch: { model, effort: batch.effort },
    model: model ?? classModel(header.agent)
  }
}

/** The Issue's agent, model and suggested agent class, read from its description on the tracker. */
export async function readTaskIssueSelection(
  issue: number,
  source: TrackerSource = quietRepositoryTracker
): Promise<TaskIssueSelection> {
  const body = (await readTask(issue, source, 1)).body ?? ''
  return {
    header: readIssueAgentAndModel(body),
    agentClassField: parseRationaleFields(body).suggestedAgentClass
  }
}

/**
 * A chooser that reads each task's Issue once, however many times it is asked: the start handler and the
 * controller's own record of the choice share the answer. A read that fails is not kept, so a later ask reads again.
 */
export function createLaunchChooser(
  batch: Pick<BatchRecord, 'agent' | 'model' | 'effort'>,
  read: (issue: number) => TaskIssueSelection | Promise<TaskIssueSelection> = readTaskIssueSelection
): LaunchChooser {
  const chosen = new Map<string, Promise<TaskLaunchChoice>>()
  return (task) => {
    const kept = chosen.get(task.id)
    if (kept) return kept
    // A refusal is not kept: the batch holds a refused task until its Issue changes, and the next ask reads the edited Issue.
    const selection = (async () => read(task.issue))()
    const choice = selection.then((issueSelection) => chooseTaskLaunch(batch, issueSelection))
    chosen.set(task.id, choice)
    choice.catch(() => chosen.delete(task.id))
    return choice
  }
}

/** What the start tool would have recorded for a refusal, handed to the batch to record. */
type HandedStartRecord = {
  startRecord?: { subject: Parameters<StartRecorder>[0]; refusal: Parameters<StartRecorder>[1] } | undefined
}

/**
 * The start handler a batch dispatches through: the shared handler over the shared deps, with the agent and the
 * launch the chooser picks for each task, or the batch's own agent and a launch that passes the batch's model and
 * effort when it has no chooser. A continuation is never taken: the loop resumes a paused task itself after a ruling.
 */
export function createBatchStartHandler(
  batch: Pick<BatchRecord, 'agent' | 'model' | 'effort'> & Partial<Pick<BatchRecord, 'tranche' | 'tasks'>>,
  base: TaskStartDeps = defaultTaskStartDeps,
  launchFor: (options: LaunchOptions) => TaskStartDeps['launch'] = (options) => (target, meta) =>
    defaultLaunch(target, meta, undefined, undefined, options),
  choose?: LaunchChooser
) {
  const toolFor = (
    choice: Pick<TaskLaunchChoice, 'agent'>,
    launch: TaskStartDeps['launch'],
    recorder: StartRecorder | undefined
  ) =>
    createTaskStartHandler({
      ...base,
      ...(recorder ? { recordStart: recorder } : {}),
      agent: () => choice.agent,
      launch,
      resume: async () => ({
        ok: false as const,
        error: taskToolError(
          'precondition',
          'a batch never continues a paused task; the loop resumes it after a ruling'
        )
      })
    })
  // The tool's record of a refusal is not written here but handed to the batch, which writes the same refusal of a
  // task once, however many times it looks.
  const handlerFor = (choice: Pick<TaskLaunchChoice, 'agent' | 'launch'>) => {
    type Handler = ReturnType<typeof createTaskStartHandler>
    const launch = launchFor(choice.launch)
    return async (...args: Parameters<Handler>): Promise<Awaited<ReturnType<Handler>> & HandedStartRecord> => {
      let startRecord: HandedStartRecord['startRecord']
      const capture: StartRecorder | undefined = base.recordStart
        ? (subject, refusal) => {
            startRecord = { subject, refusal }
          }
        : undefined
      try {
        const result = await toolFor(choice, launch, capture)(...args)
        return startRecord ? { ...result, startRecord } : result
      } catch (error) {
        if (startRecord && typeof error === 'object' && error !== null) Object.assign(error, { startRecord })
        throw error
      }
    }
  }
  const own = handlerFor({
    agent: batch.agent,
    launch: { model: batch.model, effort: batch.effort }
  })
  if (!choose) return own
  const taskOf = (input: unknown) => {
    const ref = input as { tranche?: unknown; id?: unknown } | null
    return batch.tasks?.find(
      (task: PlanTask) =>
        (task.plan?.number ?? task.id) === ref?.id && ref?.tranche === (task.plan?.tranche ?? batch.tranche)
    )
  }
  return (async (input, ctx) => {
    const task = taskOf(input)
    return task ? handlerFor(await choose(task))(input, ctx) : own(input, ctx)
  }) as typeof own
}

// --- the snapshot ------------------------------------------------------------

type GatheredSnapshot = {
  snapshot: BatchSnapshot
  batchIds: ReadonlySet<string>
  /** The open pull request of each batch task that has one, by task id. */
  openPullRequests: ReadonlyMap<string, number>
  /** The merged pull request of each batch task that has one, by task id. */
  mergedPullRequests: ReadonlyMap<string, number>
  /** Why each cancelled batch task counts as cancelled, by task id. */
  cancelCauses: ReadonlyMap<string, CancelCause>
  /** What the reconciliation found for each task a dispatch of this batch already claimed, by task id. */
  reconciled: ReadonlyMap<string, string>
  /** What the snapshot's one answer says about each task's Issue update time and the default branch's commit, by task id. */
  inputs: ReadonlyMap<string, { issueUpdatedAt: string | null; defaultBranchCommit: string | null }>
}

/**
 * The open pull request the merge step judges for a task: one a run published a round for, or one whose run ended on
 * this host with no process left. A pull request with no Engine run on this host is neither.
 */
export function publishedPullRequest(gathered: GatheredSnapshot, id: string): number | undefined {
  const run = gathered.snapshot.tasks.find((task) => task.id === id)?.run
  if (run?.publishedRound == null && run?.ended !== true) return undefined
  return gathered.openPullRequests.get(id)
}

/** The reason a stopped task's row shows when its run still has work on its open pull request. */
export function stoppedWithWorkReason(work: string): string {
  return `${STOPPED_REASON}: ${work}`
}

/** Whether the merge step's answer says the run of an ended task still has work on its pull request. */
export function workLeftOf(outcome: MergeStepOutcome | MergeDecision | undefined): string | undefined {
  return outcome?.kind === 'waiting' && outcome.work?.kind === 'left' ? outcome.work.reason : undefined
}

/**
 * Whether an Engine run of the task is on this host and was not cancelled: it left a checkpoint or a trace, and the
 * trace names no cancelled outcome. A run that finished its watch with a signal records a completed trace.
 */
export function engineRunNotCancelled(task: number, root: string = runtimeDirForThisRepo()): boolean {
  const reading = readEngineRun(task, root)
  const tracePath = join(reading.runDirectory, 'trace.json')
  if (!existsSync(tracePath)) return reading.checkpoint
  try {
    return (JSON.parse(readFileSync(tracePath, 'utf8')) as { outcome?: unknown }).outcome !== 'cancelled'
  } catch {
    return true
  }
}

/** Edges are recorded as Issue references; the eligibility decision names tasks by their task id. */
function edgeTarget(edge: string, byIssue: ReadonlyMap<number, string>): { id: string; issue: number | null } {
  const match = /^#(\d+)$/.exec(edge)
  if (!match) return { id: edge, issue: null }
  const issue = Number(match[1])
  return { id: byIssue.get(issue) ?? edge, issue }
}

function hasRunOnThisHost(run: BatchRunReading): boolean {
  return run.recorded || run.driverLive || run.publishedRound !== null || run.pause !== null
}

/**
 * Whether the run's pause is an infrastructure pause that needs no person: its disposition is resolved as resume, or
 * resumes by itself, and a usage limit still waiting for its reset is not that. A live driver reading is never one.
 */
function resumesWithoutPerson(run: BatchRunReading): boolean {
  const pause = run.pause
  if (pause === null || run.driverLive || run.publishedRound !== null) return false
  if (pause.reason !== 'infrastructure') return false
  if (pause.disposition === 'resolved_resume') return true
  return pause.disposition === 'self_resuming' && describeUsageLimitPause(pause.detail) === null
}

/** Whether a process one of the task's start claims launched is still alive, whatever the claim's age. */
export function launchedProcessAliveOnThisHost(
  task: BatchTask,
  batch: Pick<BatchRecord, 'tranche'>,
  root: string = runtimeDirForThisRepo()
): boolean {
  return readStartClaims(root).some((record) => {
    const target = record.target
    const named =
      'issue' in target ? target.issue === task.issue : target.tranche === batch.tranche && target.id === task.id
    return named && claimLaunchIsAlive(record, isDriverPidAlive, getProcessSnapshot)
  })
}

/**
 * This host's run reading for a task, reconciled for a task this batch already dispatched. The start claim and
 * the driver lock say nothing about a launch that is alive without a lock, or an Engine run in flight with none,
 * so a dispatched task with no run reading is checked against both: either one reads it as running. A missing
 * lock never reads as a dead run.
 */
export async function reconcileRun(
  task: BatchTask,
  batch: BatchRecord,
  deps: BatchReadDeps,
  dispatchedHere?: boolean
): Promise<{ run: BatchRunReading; found: string | null }> {
  const run = await deps.readRun(task, batch)
  const scope = { batch: batch.tranche, repo: deps.repo }
  const dispatched = dispatchedHere ?? readDispatchClaim(deps.runtimeDir, scope, task.id) !== null
  const live: BatchRunReading = { recorded: true, driverLive: true, publishedRound: null, pause: null }
  const launched =
    deps.launchedProcessAlive ?? ((named, tranche) => launchedProcessAliveOnThisHost(named, tranche, deps.runtimeDir))
  const lockAlive =
    deps.driverLockAlive ?? ((named: BatchTask) => driverLockHoldsLiveDriver(named.issue, deps.runtimeDir))
  if (hasRunOnThisHost(run)) {
    // A pause of this batch's own task that resumes by itself or is resolved as resume, recorded for
    // infrastructure, with no process of the run alive, is a stopped run: a network outage ended the run.
    // The pause reading is replaced; its start and pause times stay for a restarted batch's recovery.
    if (dispatched && resumesWithoutPerson(run)) {
      if (launched(task, batch)) return { run: live, found: 'its launched process is alive' }
      if (lockAlive(task)) return { run: live, found: 'its driver is live' }
      return { run: { ...run, pause: null, stopped: true }, found: STOPPED_FOUND }
    }
    return { run, found: null }
  }
  if (!dispatched) return { run, found: null }
  if (launched(task, batch)) return { run: live, found: 'its launched process is alive' }
  if (lockAlive(task)) return { run: live, found: 'its driver is live' }
  const inFlight =
    deps.engineRunInFlight ?? ((named: BatchTask) => engineRunInFlightOnThisHost(named.issue, deps.runtimeDir))
  // An unfinished run with no live driver, recorded controller or launched process is stopped, not running.
  if (inFlight(task)) return { run: { ...live, driverLive: false, stopped: true }, found: STOPPED_FOUND }
  return { run, found: null }
}

/**
 * Whether the task's driver lock names a live driver: its process answers, and that process did not start more than
 * five minutes after the lock was written. A process that started later is another program's, given the same id again.
 */
export function driverLockHoldsLiveDriver(
  task: number,
  root: string = runtimeDirForThisRepo(),
  startedAfterRecord: StartedAfterRecord = processStartedAfterRecord
): boolean {
  const lock = readEngineRun(task, root).lock
  if (lock?.alive !== true) return false
  const record = readDriverLock(root, task)
  return !(record && record.pid === lock.pid && startedAfterRecord(record.pid, record.startedAt))
}

/** Whether the task's Engine run has not ended, with a lock held by another program's process counting for nothing. */
export function engineRunInFlightOnThisHost(
  task: number,
  root: string = runtimeDirForThisRepo(),
  startedAfterRecord: StartedAfterRecord = processStartedAfterRecord
): boolean {
  const reading = readEngineRun(task, root)
  if (reading.lock?.alive !== true || driverLockHoldsLiveDriver(task, root, startedAfterRecord)) {
    return engineRunInFlight(task, root)
  }
  const tracePath = join(reading.runDirectory, 'trace.json')
  if (!existsSync(tracePath)) return reading.checkpoint
  try {
    const outcome = (JSON.parse(readFileSync(tracePath, 'utf8')) as { outcome?: unknown }).outcome
    return outcome !== 'completed' && outcome !== 'cancelled'
  } catch {
    return true
  }
}

/** What the batch found for a task whose Engine run is unfinished with no live process. */
export const STOPPED_FOUND = 'its Engine run is unfinished and no process of it is alive'

/** The reason a stopped task's row shows. */
export const STOPPED_REASON = 'the run ended with no live process; the batch continues it'

/** How long the batch's own waiting runs before it starts a stopped task again: ten minutes. */
export const STOPPED_WAIT_MS = 10 * 60 * 1000

/** How many times the batch starts one task again before the next end with no live process is a pause a person sees. */
export const MAX_CONTINUATIONS = 3

/** The message of the hold a stopped task takes once its continuations ran out; the same on every tick. */
export const CONTINUATIONS_EXHAUSTED_MESSAGE = `the task's run ended with no live process after the batch started it again ${MAX_CONTINUATIONS} times`

function describeReconciled(run: BatchRunReading, found: string | null, reading: ForgeTaskReading): string {
  if (reading.pullRequest === 'merged') return 'its pull request is merged'
  if (run.ended) return 'its pull request is open and its run ended with no live process'
  if (found) return found
  if (run.pause) return 'it is paused'
  if (run.publishedRound !== null) return 'it has published a round'
  if (run.driverLive) return 'its driver is live or its start is coming up'
  if (run.stopped && reading.pullRequest !== 'open') return STOPPED_FOUND
  if (reading.pullRequest === 'open') return 'its pull request is open'
  return 'no live run was found; it may start again'
}

/** A run found outside this host: shown as a pause the Principal owes a ruling on, never started. */
function outsideRun(): BatchRunReading {
  return {
    recorded: false,
    driverLive: false,
    publishedRound: null,
    pause: { reason: 'escalation', detail: OUTSIDE_RUN_DETAIL, disposition: 'awaiting_ruling' }
  }
}

/** Why a refused start, or a person's start that waits for room, is not asked for now. */
function startWaitReason(runtimeDir: string, scope: BatchScope, task: BatchTask, now: Date): string | undefined {
  const refusal = readStartRefusal(runtimeDir, scope, task.id, true)
  if (refusal?.class === 'transient' && refusal.retryAt !== undefined && now.getTime() < Date.parse(refusal.retryAt)) {
    return `the start was refused; it is tried again at ${refusal.retryAt}`
  }
  return liveRoomWait(runtimeDir, task.issue) === null ? undefined : 'a start a person made waits for room'
}

export async function gatherBatchSnapshot(
  batch: BatchRecord,
  deps: BatchReadDeps,
  readOnly = false,
  recentStarts = 0
): Promise<GatheredSnapshot> {
  const forge = await deps.readForge(batch, batch.tasks)
  const byIssue = new Map(batch.tasks.map((task) => [task.issue, task.id]))
  const scope = { batch: batch.tranche, repo: deps.repo }
  const outside = new Map<string, { issue: number | null; dependency: boolean; conflict: boolean }>()
  const noteOutside = (target: { id: string; issue: number | null }, kind: 'dependency' | 'conflict'): void => {
    if (byIssue.has(target.issue ?? -1)) return
    const held = outside.get(target.id) ?? { issue: target.issue, dependency: false, conflict: false }
    outside.set(target.id, { ...held, [kind]: true })
  }
  const openPullRequests = new Map<string, number>()
  const mergedPullRequests = new Map<string, number>()
  const cancelCauses = new Map<string, CancelCause>()
  const reconciled = new Map<string, string>()
  // An Issue closed as not planned is a cancellation. A closed Issue is never a merge: only the pull request says merged.
  const notPlanned = new Set<string>()
  if (deps.readNotPlanned) {
    const readNotPlanned = deps.readNotPlanned
    await Promise.all(
      batch.tasks.map(async (task) => {
        const state = forge.get(task.id)?.pullRequest ?? 'none'
        if (state === 'merged' || state === 'open') return
        if (await readNotPlanned(task.issue)) notPlanned.add(task.id)
      })
    )
  }

  // This host's checkout is read at most once, and only when a refusal waits on it.
  let checkoutDigest: string | undefined
  const readCheckout = (stored: string): string => {
    if (!deps.readCheckoutDigest) return stored
    if (checkoutDigest === undefined) {
      try {
        checkoutDigest = deps.readCheckoutDigest()
      } catch {
        checkoutDigest = ''
      }
    }
    return checkoutDigest
  }

  const everyPlan = batch.tranche === EVERY_PLAN_BATCH
  const wasDispatchedHere = (task: PlanTask): boolean => {
    if (everyPlan) {
      try {
        return everyPlanClaim(deps.runtimeDir, deps.repo, task, readOnly) !== null
      } catch {
        // A claim that cannot be read still stands for a dispatch.
        return true
      }
    }
    if (!task.plan) return readDispatchClaim(deps.runtimeDir, scope, task.id, readOnly) !== null
    if (!task.plan.unfinishedBatch) return false
    try {
      const planScope = { batch: task.plan.tranche, repo: deps.repo }
      return readDispatchClaim(deps.runtimeDir, planScope, task.plan.number, readOnly) !== null
    } catch {
      // A claim that cannot be read still stands for a dispatch.
      return true
    }
  }

  const tasks: BatchTaskSnapshot[] = []
  for (const task of batch.tasks) {
    const reading = forge.get(task.id) ?? { pullRequest: 'none' as const, remoteBranch: false }
    // A branch or an open pull request with no run record here, and no dispatch of this host's own, is another host's run.
    const own = inOwnPlan(batch, task)
    const dispatchedHere = wasDispatchedHere(task)
    const found = await reconcileRun(own.task, own.batch, deps, dispatchedHere)
    let run = found.run
    // A dispatched task with an open pull request, an Engine run on this host that was not cancelled and no live
    // process is given to the merge step: it merges, waits, or has work left that the batch continues.
    if (
      dispatchedHere &&
      reading.pullRequest === 'open' &&
      !run.driverLive &&
      run.pause === null &&
      run.publishedRound === null &&
      (run.stopped === true ||
        (deps.engineRunNotCancelled ?? ((named) => engineRunNotCancelled(named.issue, deps.runtimeDir)))(task))
    ) {
      run = { ...run, recorded: true, ended: true }
    }
    if (dispatchedHere) reconciled.set(task.id, describeReconciled(run, found.found, reading))
    if (
      !hasRunOnThisHost(run) &&
      !dispatchedHere &&
      reading.pullRequest !== 'merged' &&
      (reading.remoteBranch || reading.pullRequest === 'open')
    ) {
      run = outsideRun()
    }
    const blocked = reading.blocked && reading.pullRequest !== 'merged' ? labelHoldReason(task.issue) : undefined
    const planned = (task as PlanTask).plan
    // In the batch over every plan, a plan that holds its tasks keeps one that nothing runs from starting.
    const idle = !run.driverLive && run.publishedRound === null && !run.pause && !run.ended
    const labelHold = blocked ?? (everyPlan && idle ? planned?.hold : undefined)
    // A start refused for a reason only a change can clear is a pause the Principal sees, while nothing it waits on changed.
    // A task its label holds reads held instead, so nothing is posted or asked about it.
    if (
      labelHold === undefined &&
      (!hasRunOnThisHost(run) || run.stopped) &&
      reading.pullRequest !== 'merged' &&
      reading.pullRequest !== 'open' &&
      // A refused start is a fact of one batch's records; a plan read with others is held by that batch as a whole.
      (everyPlan || !planned)
    ) {
      const refusal = readStartRefusal(deps.runtimeDir, scope, task.id, readOnly)
      if (refusal?.class === 'needs_change' && refusal.inputs) {
        const current: StartRefusalInputs = {
          issueUpdatedAt: reading.issueUpdatedAt ?? null,
          defaultBranchCommit: reading.defaultBranchCommit ?? null,
          checkoutDigest: readCheckout(refusal.inputs.checkoutDigest)
        }
        if (!startRefusalInputsChanged(refusal, refusal.inputs, current)) {
          run = {
            ...run,
            pause: {
              reason: 'escalation',
              detail: oneLineRefusal(refusal.message),
              disposition: 'awaiting_ruling',
              startRefused: true
            }
          }
        }
      }
    }
    if (reading.pullRequest === 'open' && reading.openPullRequest)
      openPullRequests.set(task.id, reading.openPullRequest)
    if (reading.pullRequest === 'merged' && reading.mergedPullRequest)
      mergedPullRequests.set(task.id, reading.mergedPullRequest)
    if (reading.pullRequest !== 'merged') {
      if (run.pause?.disposition === 'resolved_cancel') cancelCauses.set(task.id, 'pause_resolved_as_cancel')
      else if (notPlanned.has(task.id)) cancelCauses.set(task.id, 'issue_closed_as_not_planned')
    }
    // A start that waits, for a time or for a start a person made, takes no place: the next ready task starts.
    const waits =
      everyPlan && labelHold === undefined && (idle || run.stopped) && reading.pullRequest !== 'merged'
        ? startWaitReason(deps.runtimeDir, scope, task, deps.now?.() ?? new Date())
        : undefined
    const hold = labelHold ?? waits
    // A closed Issue with no live run and no open pull request is never started or continued: dropped, or only shown.
    const closed = (task as PlanTask).closed === true && reading.pullRequest !== 'open' && !run.driverLive
    for (const edge of task.dependsOn) noteOutside(edgeTarget(edge, byIssue), 'dependency')
    for (const edge of task.conflictsWith) noteOutside(edgeTarget(edge, byIssue), 'conflict')
    tasks.push({
      id: task.id,
      dependsOn: task.dependsOn.map((edge) => edgeTarget(edge, byIssue).id),
      // An outside Issue a task conflicts with stays an edge: it occupies the conflict while it is in flight.
      conflictsWith: task.conflictsWith.map((edge) => edgeTarget(edge, byIssue)).map((target) => target.id),
      pullRequest: reading.pullRequest,
      cancelled: notPlanned.has(task.id) || closed,
      ...(hold === undefined ? {} : { labelHold: hold }),
      run
    })
  }

  // A dependency on an Issue the batch does not hold is a closed sibling: merged only when the code host closed it as completed.
  // A conflict with one holds the task only while that Issue is in flight, read as an open pull request.
  for (const [id, { issue, dependency, conflict }] of outside) {
    const merged = dependency && issue !== null && (await deps.readOutsideMerged(issue))
    const inFlight =
      !merged && conflict && issue !== null && deps.readOutsideInFlight !== undefined
        ? await deps.readOutsideInFlight(issue)
        : false
    tasks.push({
      id,
      dependsOn: [],
      conflictsWith: [],
      pullRequest: merged ? 'merged' : inFlight ? 'open' : 'none',
      cancelled: !merged,
      run: NO_RUN
    })
  }
  const pause = deps.hostPause?.() ?? null
  const room = deps.room ? { reading: await readRoom(deps.room), recentStarts } : undefined
  return {
    snapshot: {
      capacity: batch.capacity,
      ...(pause ? { hostPause: describeHostPause(pause) } : {}),
      ...(room ? { room } : {}),
      tasks: deps.otherLoops ? await deps.otherLoops(tasks, batch) : tasks
    },
    batchIds: new Set(batch.tasks.map((task) => task.id)),
    openPullRequests,
    mergedPullRequests,
    cancelCauses,
    reconciled,
    inputs: new Map(
      batch.tasks.flatMap((task) => {
        const reading = forge.get(task.id)
        // A task the snapshot did not ask for (settled as merged) carries no inputs, and is never ready to hold.
        return reading?.issueUpdatedAt === undefined && reading?.defaultBranchCommit === undefined
          ? []
          : [
              [
                task.id,
                {
                  issueUpdatedAt: reading?.issueUpdatedAt ?? null,
                  defaultBranchCommit: reading?.defaultBranchCommit ?? null
                }
              ] as const
            ]
      })
    )
  }
}

/** The decisions for the batch's own tasks, in ascending task number. */
export async function decideTick(batch: BatchRecord, deps: BatchControllerDeps): Promise<BatchDecision[]> {
  return (await decideGathered(await gatherBatchSnapshot(batch, deps))).decisions
}

function decideGathered(gathered: GatheredSnapshot): { decisions: BatchDecision[]; gathered: GatheredSnapshot } {
  const decisions = decideBatch(gathered.snapshot).filter(({ id }) => gathered.batchIds.has(id))
  return { decisions, gathered }
}

// --- the ending --------------------------------------------------------------

/** What a pause reads when the task's run exited on this host. */
const EXITED_RUN_DETAIL = 'the run exited on this host'

/** How long the batch waits for a live driver after a task first reads as a run that exited on this host. */
export const EXITED_GRACE_MS = 10 * 60 * 1000

function isExitedPause(disposition: BatchDecision['disposition']): boolean {
  return (
    disposition.kind === 'paused' &&
    !disposition.driverLive &&
    disposition.reason === 'stale_driver' &&
    disposition.detail === EXITED_RUN_DETAIL
  )
}

/**
 * How the batch ends, or null while it still moves: a task is ready, running or published.
 * A task waiting on a paused or cancelled sibling cannot move, so the batch ends with that
 * pause, unless a live run holds it: that run goes on after the answer, and the batch waits
 * for it. Paused outranks cancelled outranks merged.
 */
export function classifyEnding(decisions: readonly BatchDecision[]): BatchEnding | null {
  const kinds = decisions.map(({ disposition }) => disposition.kind)
  const moves = ['ready', 'held', 'running', 'stopped', 'published']
  if (kinds.some((kind) => moves.includes(kind))) return null
  // A held start refusal is a pause a person sees, yet the batch starts the task itself once an input changes.
  if (decisions.some(({ disposition }) => disposition.kind === 'paused' && disposition.startRefused)) return null
  // A live paused run merges and releases what waits on it only while the batch is there to see it.
  if (decisions.some(({ disposition }) => disposition.kind === 'paused' && disposition.driverLive)) return null
  if (kinds.some((kind) => kind === 'paused')) return 'paused'
  if (kinds.some((kind) => kind === 'cancelled')) return 'cancelled'
  if (kinds.every((kind) => kind === 'merged')) return 'merged'
  return null
}

/**
 * Whether the batch is complete: every task reads merged on the code host or cancelled. A published task, one ready
 * to merge, a closed Issue with no merged pull request and a paused task never count.
 */
export function isCompletable(decisions: readonly BatchDecision[]): boolean {
  return (
    decisions.length > 0 &&
    decisions.every(({ disposition }) => disposition.kind === 'merged' || disposition.kind === 'cancelled')
  )
}

/** The ending a completed record stands for: cancelled when any task is, else merged. */
export function endingOfCompletion(completion: BatchCompletion): BatchEnding {
  return completion.tasks.some(({ outcome }) => outcome.kind === 'cancelled') ? 'cancelled' : 'merged'
}

function stuckDetail(decisions: readonly BatchDecision[]): string {
  return decisions
    .filter(({ disposition }) => disposition.kind !== 'merged')
    .map(({ id, disposition }) => `${id}: ${describeDisposition(disposition)}`)
    .join('; ')
}

export function describeDisposition(disposition: TaskDisposition): string {
  switch (disposition.kind) {
    case 'waiting_dependency':
      return `waiting on ${disposition.unmerged.join(', ')}`
    case 'waiting_conflict':
      return `waiting on conflicting ${disposition.siblings.join(', ')}`
    case 'held':
      return `held: ${disposition.reason}`
    case 'waiting_capacity':
      return `waiting for capacity (${disposition.inUse}/${disposition.capacity})`
    case 'paused':
      return `paused for the ${disposition.addressee}: ${disposition.reason}${disposition.detail ? ` — ${disposition.detail}` : ''}`
    case 'stopped':
      return disposition.reason ? `stopped — ${disposition.reason}` : 'stopped'
    default:
      return disposition.kind
  }
}

type PublishedOutcome = Exclude<MergeStepOutcome, { kind: 'merged' }>

export function describePublished(outcome?: PublishedOutcome): {
  kind: 'waiting_on_ci' | 'waiting_to_merge' | 'ready_to_merge'
  reason?: string
} {
  switch (outcome?.kind) {
    case 'ready_to_merge':
      return {
        kind: 'ready_to_merge',
        ...(outcome.riskyTouches
          ? { reason: describeRiskyWait(outcome.riskyTouches) }
          : outcome.personalHold !== undefined
            ? { reason: describePersonalWait(outcome.personalHold) }
            : {})
      }
    case 'never':
      return { kind: 'waiting_to_merge', reason: outcome.reason }
    case 'refused':
      return { kind: 'waiting_to_merge', reason: outcome.message }
    case 'waiting':
      return { kind: outcome.checksGreen ? 'waiting_to_merge' : 'waiting_on_ci', reason: outcome.reasons.join('; ') }
    default:
      return { kind: 'waiting_on_ci', reason: 'waiting for a local published round and its pull request checks' }
  }
}

function describeCompletedOutcome(task: CompletedTask): string {
  return task.outcome.kind === 'merged'
    ? 'merged'
    : task.outcome.cause === 'pause_resolved_as_cancel'
      ? 'cancelled: pause resolved as cancel'
      : 'cancelled: Issue closed as not planned'
}

export function describeCompletedTask(task: CompletedTask): string {
  const outcome = describeCompletedOutcome(task)
  return `${task.id} ${outcome}, ${task.rulings} ruling${task.rulings === 1 ? '' : 's'}`
}

// --- dispatch ----------------------------------------------------------------

export type DispatchOutcome =
  | { task: string; outcome: 'started'; choice?: TaskLaunchChoice; continuation?: number }
  | { task: string; outcome: 'already_claimed' }
  | { task: string; outcome: 'held_elsewhere' }
  | { task: string; outcome: 'has_run' }
  /** This computer was paused after the task read ready: nothing was started or kept. */
  | { task: string; outcome: 'held_by_pause' }
  /** A start a person made waits for room: nothing was started or kept, and the next reading finds that run. */
  | { task: string; outcome: 'waiting_by_hand' }
  /** The blocked label was set after the task read ready: nothing was started or kept. */
  | { task: string; outcome: 'held_by_label' }
  | { task: string; outcome: 'refused'; message: string }

/** The driver log line for a dispatch: a started task names the agent and model it runs on. */
export function describeDispatch(outcome: DispatchOutcome): string {
  const detail =
    'message' in outcome
      ? ` — ${outcome.message}`
      : 'choice' in outcome && outcome.choice
        ? ` on ${outcome.choice.agent} (model ${outcome.choice.model ?? 'default'})`
        : ''
  const continued =
    'continuation' in outcome && outcome.continuation !== undefined
      ? ` (continuation ${outcome.continuation} of ${MAX_CONTINUATIONS})`
      : ''
  return `dispatch ${outcome.task}: ${outcome.outcome}${detail}${continued}`
}

export type BatchController = {
  dispatch: (task: BatchTask) => Promise<DispatchOutcome>
  tick: () => Promise<{
    decisions: BatchDecision[]
    dispatched: DispatchOutcome[]
    merges: { task: string; outcome: MergeStepOutcome }[]
    /** The completed record, once every task reads merged or cancelled. A completed batch starts nothing. */
    completed: BatchCompletion | null
    /** What the reconciliation found for each task an earlier dispatch of this batch claimed, by task id. */
    reconciled: ReadonlyMap<string, string>
    /** The error of a failed code host read. The tick decided, dispatched and merged nothing after that read. */
    readFailed?: string
  }>
  run: (stop?: AbortSignal) => Promise<number>
  /** The prepared replacement a finished `run` asks for, or null when the batch ended on its own. */
  handover: () => PreparedHandover | null
}

export function createBatchController(batch: BatchRecord, deps: BatchControllerDeps): BatchController {
  const scope = { batch: batch.tranche, repo: deps.repo }
  const inflight = new Map<string, Promise<DispatchOutcome>>()
  const log = deps.log ?? (() => {})
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const batchLog = deps.batchLog
  const identity = { tranche: batch.tranche, batchId: batch.id }
  const recording = batchLog !== undefined || deps.batchLogDelivery !== undefined
  const everyPlan = deps.everyPlan
  /** The batch and the task as the task's own plan names them: what leaves the batch uses these. */
  const own = (task: BatchTask) => inOwnPlan(batch, task)
  const logTask = (task: PlanTask) =>
    task.plan
      ? { taskNumber: task.plan.number, issue: task.issue, tranche: task.plan.tranche }
      : { taskNumber: task.id, issue: task.issue }
  const fingerprintOf = (values: unknown[]) =>
    createHash('sha256')
      .update(JSON.stringify([batch.id, ...values]))
      .digest('hex')

  function emit(writer: LogHandle['batch'], event: BatchLogEvent): void {
    switch (event.kind) {
      case 'taskDispatched':
      case 'taskMerged':
      case 'taskReadyToMerge':
        writer[event.kind]({ ...identity, ...event.task })
        break
      case 'taskPaused':
        writer.taskPaused({ ...identity, ...event.task, addressee: event.addressee })
        break
      case 'taskWaiting':
        writer.taskWaiting({ ...identity, ...event.task, reason: event.reason })
        break
      case 'startRefused':
        writer.startRefused({
          ...identity,
          ...(event.tranche ? { tranche: event.tranche } : {}),
          reason: event.reason
        })
        break
      case 'completed':
        writer.completed({ ...identity, tasks: event.tasks, wallMs: event.wallMs })
        break
    }
  }

  /** When this tick began reading; an older reading never replaces a newer delivered one. */
  let observedStamp = Date.now()

  function recordEvent(key: string, raw?: { fingerprint: string; event: BatchLogEvent; terminal?: boolean }): void {
    const next = raw && { ...raw, observedAt: observedStamp }
    const delivery = deps.batchLogDelivery
    if (delivery) {
      recordBatchLogTransition(deps.runtimeDir, scope, key, next, {
        open: (event) => delivery.open((writer) => emit(writer, event)),
        recorded: delivery.recorded
      })
    } else if (batchLog) {
      const writerId = randomUUID()
      let written = false
      recordBatchLogTransition(deps.runtimeDir, scope, key, next, {
        open: (event) => ({
          writerId,
          write: () => {
            emit(batchLog, event)
            written = true
          }
        }),
        recorded: (id) => written && id === writerId
      })
    }
  }

  function observe(task: BatchTask, kind: string, reason?: string, addressee?: string): void {
    if (!recording || kind === 'cancelled') return
    const named = logTask(task)
    let event: BatchLogEvent
    switch (kind) {
      case 'running':
        event = { kind: 'taskWaiting', task: named, reason: 'running' }
        break
      case 'paused':
        if (!addressee) return
        event = { kind: 'taskPaused', task: named, addressee }
        break
      case 'ready_to_merge':
        event = { kind: 'taskReadyToMerge', task: named }
        break
      case 'merged':
        event = { kind: 'taskMerged', task: named }
        break
      default:
        if (!reason) return
        event = { kind: 'taskWaiting', task: named, reason }
    }
    recordEvent(`task-${task.id}`, {
      fingerprint: fingerprintOf([kind, reason, addressee]),
      event,
      terminal: kind === 'merged'
    })
  }

  /** When this process made each of its starts. A replaced batch process forgets them. */
  const startTimes: number[] = []
  const recentStarts = () => recentStartCount(startTimes, nowDate().getTime())
  /** The amounts that are too small for one more start now. */
  const shortNow = async () =>
    deps.room ? judgeRoom(await readRoom(deps.room), recentStarts()).map((short) => short.amount) : []
  /** What the log last said starts are held for, or null while they are not. */
  let heldFor: string | null = null
  const unreadTold = new Set<string>()

  /** One line when starts are held or held for another cause, one when they go on, one for each unread amount. */
  function noteRoom(decisions: readonly BatchDecision[], gathered: GatheredSnapshot): void {
    const room = gathered.snapshot.room
    if (!room) return
    for (const line of unreadRoomLines(room.reading)) {
      if (unreadTold.has(line)) continue
      unreadTold.add(line)
      log(line)
    }
    const amounts = new Set(
      decisions.flatMap(({ disposition }) => (disposition.kind === 'held' ? (disposition.short ?? []) : []))
    )
    const cause = shortAmountsText((['disk', 'memory'] as const).filter((amount) => amounts.has(amount)))
    if (cause !== '') {
      if (cause !== heldFor) log(`holding starts for lack of ${cause}`)
      heldFor = cause
    } else if (heldFor !== null && judgeRoom(room.reading).length === 0) {
      log('there is room again: starting tasks again')
      heldFor = null
    }
  }

  /** A disposition as text that a moving number does not change. */
  const steadyDisposition = (disposition: TaskDisposition): string =>
    disposition.kind === 'held' && disposition.short
      ? `held: too little room (${shortAmountsText(disposition.short)})`
      : describeDisposition(disposition)

  function recordDispatch(task: BatchTask, startedAt: string, requestId: string): void {
    if (!recording) return
    recordEvent(`launch-${task.id}`, {
      fingerprint: fingerprintOf([requestId, startedAt]),
      event: { kind: 'taskDispatched', task: logTask(task) }
    })
  }

  async function recoverLog(gathered?: GatheredSnapshot): Promise<void> {
    if (!recording) return
    for (const task of batch.tasks) {
      for (const key of ['task', 'launch', 'refusal']) recordEvent(`${key}-${task.id}`)
    }
    if (!deps.readBatchStartClaims) return
    try {
      for (const start of deps.readBatchStartClaims()) {
        const { target } = start
        if ('issue' in target || start.caller !== batchCaller(target.tranche).caller.id) continue
        const task = batch.tasks.find((candidate) => {
          const named = own(candidate)
          return named.batch.tranche === target.tranche && named.task.id === target.id
        })
        if (!task) continue
        const claim = readDispatchClaim(deps.runtimeDir, scope, task.id)
        const startedAt = Date.parse(start.startedAt)
        if (claim?.batchId !== batch.id || !Number.isFinite(startedAt) || startedAt < Date.parse(claim.claimedAt))
          continue
        const run =
          gathered?.snapshot.tasks.find(({ id }) => id === task.id)?.run ??
          (gathered ? undefined : await deps.readRun(own(task).task, own(task).batch))
        const pausedAfterStart = run?.recorded && Date.parse(run.pausedAt ?? '') >= startedAt
        // A start reservation by itself is not evidence that a child was launched.
        const driverAfterStart = run?.driverStartedAt !== undefined && Date.parse(run.driverStartedAt) >= startedAt
        if (
          start.pid !== undefined ||
          start.confirmedAt ||
          run?.publishedRound != null ||
          pausedAfterStart ||
          driverAfterStart
        ) {
          recordDispatch(task, start.startedAt, start.requestId)
        }
      }
    } catch {
      // Recovering telemetry never changes the batch's decisions.
    }
  }

  function recordCompletion(tasks: Parameters<LogHandle['batch']['completed']>[0]['tasks'], wallMs: number): void {
    if (!recording) return
    const outcomes = tasks.map(({ taskNumber, issue, outcome }) => [taskNumber, issue, outcome])
    recordEvent('completion', {
      fingerprint: fingerprintOf([outcomes]),
      event: { kind: 'completed', tasks: [...tasks], wallMs },
      terminal: true
    })
  }

  function recordSettledBatch(completion: BatchCompletion): void {
    recordCompletion(
      completion.tasks.map(({ id, issue, outcome, rulings }) => ({
        taskNumber: id,
        issue,
        outcome: outcome.kind,
        rulingCount: rulings
      })),
      completion.wallTimeMs
    )
  }

  const nowDate = () => (deps.now ?? (() => new Date()))()

  /** What the latest snapshot said about each task's Issue update time and the default branch's commit. */
  let latestInputs: GatheredSnapshot['inputs'] = new Map()

  /** The inputs a refused start is compared against: the snapshot's two reads and this host's checkout digest. */
  function readInputs(task: BatchTask, checkoutDigest: () => string): StartRefusalInputs {
    const snapshot = latestInputs.get(task.id)
    return {
      issueUpdatedAt: snapshot?.issueUpdatedAt ?? null,
      defaultBranchCommit: snapshot?.defaultBranchCommit ?? null,
      checkoutDigest: checkoutDigest()
    }
  }

  function readDigest(): string {
    try {
      return deps.readCheckoutDigest?.() ?? ''
    } catch {
      return ''
    }
  }

  /** Whether the task's kept refusal says it may not start yet. A record that cannot be read holds nothing. */
  function startIsHeld(task: BatchTask, checkoutDigest: () => string): boolean {
    const refusal = readStartRefusal(deps.runtimeDir, scope, task.id)
    if (!refusal) return false
    if (refusal.class === 'transient')
      return refusal.retryAt === undefined || nowDate().getTime() < Date.parse(refusal.retryAt)
    return refusal.inputs === undefined
      ? false
      : !startRefusalInputsChanged(refusal, refusal.inputs, readInputs(task, checkoutDigest))
  }

  function releaseStartRefusal(task: BatchTask): void {
    try {
      // Releasing the hold of a task whose continuations ran out gives it its attempts back.
      if (readStartRefusal(deps.runtimeDir, scope, task.id)?.issueOnly) {
        clearStopContinuations(deps.runtimeDir, scope, task.id)
      }
      clearStartRefusal(deps.runtimeDir, scope, task.id)
    } catch {
      // A record that cannot be removed holds the task no longer than its own wait or its inputs do.
    }
  }

  /** The Log record a start refusal's question lives under: the batch is the run, and the refusal's fingerprint names the question. */
  const personScope = (task: BatchTask): RecordScope => ({ task: task.issue, runId: batch.id })
  const personKey = (task: BatchTask, fingerprint: string) =>
    `person:start-refused:${batch.tranche}:${task.id}:${fingerprint}`

  /**
   * Tell a person about the refusal a task holds, once: one marked comment on its Issue, the creation time of that
   * comment read back once, and one question. What is done is kept in the refusal record, so a later tick or a
   * restarted process finishes what failed and repeats nothing. A failure is one log line and never ends the batch.
   */
  async function announceStartRefusal(task: BatchTask): Promise<void> {
    let refusal = readStartRefusal(deps.runtimeDir, scope, task.id)
    if (refusal?.class !== 'needs_change' || refusal.fingerprint === undefined) return
    const { fingerprint } = refusal
    if (refusal.commentUrl === undefined && deps.postIssueComment) {
      try {
        const body = [
          `The batch could not start this task: ${oneLineRefusal(refusal.message)}`,
          '',
          refusal.issueOnly
            ? 'The batch starts the task again by itself once this Issue changes, or once a person has started the run. A new commit on the default branch does not start it again.'
            : 'The batch starts the task again by itself once this Issue, the default branch or the main checkout changes.'
        ].join('\n')
        const url = await deps.postIssueComment(task.issue, pauseMarker('escalation'), body)
        // A post that names no comment id cannot be read back: the batch's own clock stands for its creation time.
        const named = /#issuecomment-\d+/.test(url)
        refusal =
          noteStartRefusal(deps.runtimeDir, scope, task.id, {
            commentUrl: url || 'posted',
            ...(named ? {} : { commentCreatedAt: nowDate().toISOString() })
          }) ?? refusal
      } catch (error) {
        log(
          `task ${task.id}: the start refusal comment could not be posted: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
    if (refusal.commentUrl !== undefined && refusal.commentCreatedAt === undefined) {
      const id = /#issuecomment-(\d+)/.exec(refusal.commentUrl)?.[1]
      try {
        if (id !== undefined && deps.readCommentCreatedAt) {
          const createdAt = await deps.readCommentCreatedAt(task.issue, Number(id))
          refusal = noteStartRefusal(deps.runtimeDir, scope, task.id, { commentCreatedAt: createdAt }) ?? refusal
        }
      } catch (error) {
        log(
          `task ${task.id}: the start refusal comment's creation time could not be read: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
    if (refusal.askedAt === undefined && deps.askPerson) {
      try {
        const askedAt = nowDate()
        deps.askPerson(
          {
            kind: 'authority',
            key: personKey(task, fingerprint),
            why: 'start_refused',
            decision: 'fix',
            howToAnswer: 'fix what the refusal names; the batch starts the task again by itself',
            startTime: askedAt
          },
          personScope(task)
        )
        noteStartRefusal(deps.runtimeDir, scope, task.id, { askedAt: askedAt.toISOString() })
      } catch (error) {
        log(
          `task ${task.id}: the start refusal question could not be recorded: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  }

  /** The question a held refusal asked is answered when the task starts. */
  function answerStartRefusal(task: BatchTask, refusal: StartRefusal | null): void {
    if (refusal?.class !== 'needs_change' || refusal.askedAt === undefined || refusal.fingerprint === undefined) return
    try {
      deps.answerPerson?.(
        {
          kind: 'authority',
          spanId: spanIdFor(batch.id, personKey(task, refusal.fingerprint)),
          why: 'start_refused',
          decision: 'fix',
          answer: 'started',
          by: 'batch'
        },
        personScope(task)
      )
    } catch (error) {
      log(
        `task ${task.id}: the start refusal answer could not be recorded: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  /** Keep what refused the start and what it waits for. A write that fails leaves the task without a hold: it starts again next tick. */
  async function keepStartRefusal(
    task: BatchTask,
    wait: StartRefusalWait,
    message: string,
    issueOnly = false
  ): Promise<void> {
    try {
      const at = nowDate()
      const previous = readStartRefusal(deps.runtimeDir, scope, task.id)
      const base = { task: task.id, message, refusedAt: at.toISOString() }
      if (wait === 'needs_change') {
        // The same refusal read again keeps what the batch already did for it: one comment, one question.
        const same =
          previous?.class === 'needs_change' && refusalSaid(previous.message) === refusalSaid(message)
            ? previous
            : undefined
        recordStartRefusal(deps.runtimeDir, scope, {
          ...base,
          class: 'needs_change',
          consecutive: 0,
          inputs: readInputs(task, readDigest),
          ...(issueOnly ? { issueOnly: true as const } : {}),
          fingerprint: same?.fingerprint ?? fingerprintOf([task.id, message, base.refusedAt]),
          ...(same?.commentUrl === undefined ? {} : { commentUrl: same.commentUrl }),
          ...(same?.commentCreatedAt === undefined ? {} : { commentCreatedAt: same.commentCreatedAt }),
          ...(same?.askedAt === undefined ? {} : { askedAt: same.askedAt })
        })
        await announceStartRefusal(task)
        return
      }
      let waitMs: number
      let consecutive = 0
      if (wait === 'rate_limit') {
        let reset: number | null = null
        try {
          reset = (await deps.readRateLimitReset?.()) ?? null
        } catch {
          reset = null
        }
        waitMs = rateLimitWaitMs(reset, at.getTime())
      } else {
        consecutive = (previous?.class === 'transient' ? previous.consecutive : 0) + 1
        waitMs = Math.min(START_BACKOFF_FIRST_MS * 2 ** (consecutive - 1), START_BACKOFF_CEILING_MS)
      }
      recordStartRefusal(deps.runtimeDir, scope, {
        ...base,
        class: 'transient',
        consecutive,
        retryAt: new Date(at.getTime() + waitMs).toISOString()
      })
    } catch (error) {
      log(
        `task ${task.id}: the refused start could not be kept: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  /** `<batch directory>/control/start-recorded-<task>`: the kind of the task's last recorded refusal. */
  const recordedRefusalPath = (task: BatchTask): string =>
    runPath(deps.runtimeDir, scope, { area: 'control', file: `start-recorded-${task.id}` })

  /** Writes a task's refusal once: the same kind again writes nothing until the task starts, restarts included. */
  function recordRefusalOnce(task: BatchTask, { subject, refusal }: NonNullable<HandedStartRecord['startRecord']>) {
    if (!deps.recordStart || refusal === null) return
    const path = recordedRefusalPath(task)
    try {
      if (readFileSync(path, 'utf8') === refusal) return
    } catch {
      // None recorded yet.
    }
    deps.recordStart(subject, refusal)
    try {
      rmSync(path, { force: true })
      writeFileSync(path, refusal, { flag: 'wx', mode: 0o600 })
    } catch {
      // Unkept, the next look records it again; the start stays refused either way.
    }
  }

  const forgetRecordedRefusal = (task: BatchTask): void => rmSync(recordedRefusalPath(task), { force: true })

  const hostPaused = (): boolean => (deps.hostPause?.() ?? null) !== null

  async function refuseDispatch(
    task: BatchTask,
    category: TaskToolErrorKind,
    message: string,
    source: StartRefusalSource,
    thrown?: unknown,
    handed?: HandedStartRecord['startRecord']
  ): Promise<DispatchOutcome> {
    // The tool hands over what it would have recorded; a refusal that never reached the tool is the batch's to name.
    // A look at a task whose start by a person waits for room is no refused start: that start already went on.
    if (!message.includes(START_WAITS_PHRASE)) {
      const toRecord =
        handed ??
        (source !== 'returned' && !startAlreadyRecorded(thrown)
          ? {
              subject: { tranche: own(task).batch.tranche, n: own(task).task.id, issue: task.issue },
              refusal: startRefusalKind(thrown ?? message)
            }
          : undefined)
      if (toRecord) recordRefusalOnce(task, toRecord)
    }
    // A start the pause of this computer refused is no refusal to keep: no comment, no question.
    if (hostPaused() || message.includes(HOST_PAUSED_PHRASE)) return { task: task.id, outcome: 'held_by_pause' }
    // Nor is one refused because a start a person made waits for room.
    if (message.includes(START_WAITS_PHRASE)) return { task: task.id, outcome: 'waiting_by_hand' }
    // Nor is one the blocked label refused.
    if (message.includes(TASK_HELD_PHRASE)) return { task: task.id, outcome: 'held_by_label' }
    if (recording) {
      recordEvent(`refusal-${task.id}`, {
        // The same refusal on every tick is one record, not one per tick.
        fingerprint: fingerprintOf([category, message]),
        event: {
          kind: 'startRefused',
          reason: `Task ${own(task).task.id} (Issue #${task.issue}): ${category}`,
          ...(everyPlan ? { tranche: own(task).batch.tranche } : {})
        }
      })
    }
    // The sort reads the launch's whole output; only what is kept, posted and compared shrinks to the line that says why.
    await keepStartRefusal(task, classifyStartRefusal(source, category, message), keptRefusal(message))
    return { task: task.id, outcome: 'refused', message }
  }

  /** Removes the task's driver lock when its process id now belongs to a later process; says whether another lock took its place. */
  async function removeReusedDriverLock(task: BatchTask): Promise<'none' | 'removed' | 'replaced'> {
    const lock = readTokenedDriverLock(deps.runtimeDir, task.issue)
    if (!lock || lock.token === undefined || !deps.releaseDriverLock) return 'none'
    if (!isDriverPidAlive(lock.pid) || !processStartedAfterRecord(lock.pid, lock.startedAt)) return 'none'
    await deps.releaseDriverLock(task.issue, lock.pid, lock.token)
    const after = readTokenedDriverLock(deps.runtimeDir, task.issue)
    if (after && (after.pid !== lock.pid || after.token !== lock.token)) return 'replaced'
    // A lock the release did not delete still names the other program's process: the start is refused by it as before.
    return after ? 'none' : 'removed'
  }

  async function dispatchOnce(task: BatchTask, forgeJustRead: boolean, continuation = false): Promise<DispatchOutcome> {
    if (hostPaused()) return { task: task.id, outcome: 'held_by_pause' }
    const lock = acquireDispatchLock(deps.runtimeDir, scope, task.id, deps.isPidAlive)
    if (!lock) return { task: task.id, outcome: 'held_elsewhere' }
    try {
      // Read again under the lock: another batch process may have started the task since the snapshot. A continuation
      // passes only for a run still read stopped: a live driver, recorded controller or launched process refuses it.
      const named = own(task)
      const plan = (task as PlanTask).plan
      // A batch of the task's own plan that began since the reading owns the task: it starts nothing here.
      if (everyPlan && plan && readUnfinishedBatch(deps.runtimeDir, { batch: plan.tranche, repo: deps.repo })) {
        return { task: task.id, outcome: 'held_elsewhere' }
      }
      const claimed = readDispatchClaim(deps.runtimeDir, scope, task.id) !== null
      const again = (await reconcileRun(named.task, named.batch, deps, claimed)).run
      if (hasRunOnThisHost(again) && !(continuation && again.stopped === true && again.pause === null)) {
        return { task: task.id, outcome: 'has_run' }
      }
      // A task an earlier dispatch claimed starts again only when the code host shows no pull request for it. A tick
      // that read the task ready has just read the code host; a direct dispatch reads it here.
      if (!forgeJustRead && readDispatchClaim(deps.runtimeDir, scope, task.id) !== null) {
        const reading = (await deps.readForge(batch, [task])).get(task.id)
        // Only a continuation of a run that ended on this host passes an open pull request; a direct dispatch never does.
        const continuesEnded =
          continuation &&
          reading?.pullRequest === 'open' &&
          !again.driverLive &&
          again.pause === null &&
          (again.stopped === true ||
            (deps.engineRunNotCancelled ?? ((named) => engineRunNotCancelled(named.issue, deps.runtimeDir)))(task))
        if (reading?.pullRequest === 'merged' || (reading?.pullRequest === 'open' && !continuesEnded)) {
          return { task: task.id, outcome: 'has_run' }
        }
      }
      const choice = await deps.chooseLaunch?.(task)
      // A driver lock whose process id another program holds now would refuse the start: take it away first, only if
      // it still names the same process and token. A lock a new driver replaced it with holds the task.
      if (continuation && (await removeReusedDriverLock(task)) === 'replaced')
        return { task: task.id, outcome: 'has_run' }
      if (hostPaused()) return { task: task.id, outcome: 'held_by_pause' }
      const claim = recordDispatchClaim(deps.runtimeDir, deps.repo, batch, task, undefined, choice)
      const madeAt = nowDate().getTime()
      const result: TaskStartAnswer = await deps.startHandler(
        { tranche: named.batch.tranche, id: named.task.id },
        batchCaller(named.batch.tranche)
      )
      if (!result.ok) {
        forgetLaunch(task)
        const refused = await refuseDispatch(
          task,
          result.error.kind,
          result.error.message,
          'returned',
          undefined,
          (result as HandedStartRecord).startRecord
        )
        // A start the label or a waiting start refused, or one that could not read the label, leaves no claim behind.
        const byLabel = refused.outcome === 'held_by_label' || result.error.message.includes(TASK_HOLD_UNKNOWN_PHRASE)
        if ((byLabel || refused.outcome === 'waiting_by_hand') && claim.created) {
          rmSync(dispatchClaimPath(deps.runtimeDir, scope, task.id), { force: true })
        }
        return refused
      }
      // A replayed start launched nothing: it leads to no run, so nothing is released or answered for it.
      if (!result.result.started) return { task: task.id, outcome: 'already_claimed' }
      // A process still coming up has shown no run: its refusal and question wait until the task has one. A
      // continuation is of a run that began, so it releases them now, as a confirmed start does.
      if (!keepLaunch(task, continuation ? undefined : result.launched)) {
        forgetRecordedRefusal(task)
        const held = readStartRefusal(deps.runtimeDir, scope, task.id)
        releaseStartRefusal(task)
        answerStartRefusal(task, held)
      }
      // Only an answer that this call started the run marks it: from here the batch merges it, and the run does not.
      if (everyPlan) markStarted(task)
      startTimes.push(madeAt)
      recordDispatch(task, result.result.startedAt, result.result.requestId)
      // The count is kept on disk, so a replaced batch process keeps it.
      const number = continuation ? recordStopContinuation(deps.runtimeDir, scope, task.id, nowDate()) : undefined
      return {
        task: task.id,
        outcome: 'started',
        ...(choice ? { choice } : {}),
        ...(number === undefined ? {} : { continuation: number })
      }
    } catch (error) {
      return await refuseDispatch(
        task,
        'infrastructure',
        error instanceof Error ? error.message : String(error),
        error instanceof LaunchChoiceRefused ? 'chooser' : 'thrown',
        error,
        (error as HandedStartRecord | null)?.startRecord
      )
    } finally {
      lock.release()
    }
  }

  /** Keeps the launch beside the task's claim, or drops the one kept. Returns whether a launch is now kept. */
  function keepLaunch(task: BatchTask, launch: TaskStartAnswer['launched']): boolean {
    try {
      recordDispatchLaunch(deps.runtimeDir, scope, task.id, launch ?? null)
      return launch !== undefined
    } catch (error) {
      log(`task ${task.id}: the launch could not be kept: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  const forgetLaunch = (task: BatchTask): void => void keepLaunch(task, undefined)

  /** The launch kept beside the task's claim, or undefined when there is none or the claim cannot be read. */
  function keptLaunch(task: BatchTask) {
    try {
      return readDispatchClaim(deps.runtimeDir, scope, task.id)?.launch
    } catch {
      return undefined
    }
  }

  /** Whether the task has a run. A process or a start claim that is only coming up is none. */
  async function hasRun(task: BatchTask): Promise<boolean> {
    const named = own(task)
    const run = await deps.readRun(named.task, named.batch)
    if (hasRunOnThisHost(run) && run.comingUp !== true) return true
    return (
      (deps.driverLockAlive?.(named.task) ?? driverLockHoldsLiveDriver(task.issue, deps.runtimeDir)) ||
      (deps.engineRunInFlight?.(named.task) ?? engineRunInFlightOnThisHost(task.issue, deps.runtimeDir))
    )
  }

  /**
   * The start that was answered as started, read before the task starts again. `live`: its process may still be
   * coming up, so nothing starts. A dispatch outcome: it ended with an error text, which is now a refused start.
   * Null: there is none to tell, and the task is read as any other.
   */
  async function readEndedLaunch(task: BatchTask): Promise<DispatchOutcome | 'live' | null> {
    if (!keptLaunch(task)) return null
    const lock = acquireDispatchLock(deps.runtimeDir, scope, task.id, deps.isPidAlive)
    if (!lock) return 'live'
    try {
      const launch = keptLaunch(task)
      if (!launch) return null
      // A process that answers but cannot be identified is taken for the launched one, never for an ended start.
      if (
        isDriverPidAlive(launch.pid) &&
        (claimLaunchIsAlive(launch, isDriverPidAlive, getProcessSnapshot) || getProcessSnapshot(launch.pid) === null)
      ) {
        return 'live'
      }
      const said = (await hasRun(task)) ? '' : readCapturedStderr(launch.errorPath, launch.errorFrom)
      if (said === '') {
        forgetLaunch(task)
        return null
      }
      const named = own(task)
      const outcome = await refuseDispatch(
        task,
        'infrastructure',
        `task_start: ${named.batch.tranche}/${named.task.id} ended after it was answered as started${said}`,
        'returned'
      )
      // Dropped only once the refusal is kept: a process replaced in between reads the same text again.
      forgetLaunch(task)
      return outcome
    } finally {
      lock.release()
    }
  }

  /** A mark that cannot be written leaves the merge to the run; the next look tries again. */
  function markStarted(task: BatchTask): void {
    try {
      markDispatchStarted(deps.runtimeDir, scope, task.id, nowDate())
    } catch (error) {
      log(`task ${task.id}: the start could not be marked: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Marks a start whose answer this batch never read: it ended, or the call failed, before it. The proof is a start
   * claim of this batch's own request, not older than the dispatch claim, that names a process. None is written while
   * the task has an open pull request, whose run may already be merging it.
   */
  function markUnanswered(gathered: GatheredSnapshot): void {
    if (!everyPlan || !deps.readBatchStartClaims) return
    let starts: ReturnType<typeof readStartClaims> | undefined
    for (const task of batch.tasks as PlanTask[]) {
      const reading = gathered.snapshot.tasks.find(({ id }) => id === task.id)
      if (!reading || reading.pullRequest === 'open') continue
      try {
        const claim = everyPlanClaim(deps.runtimeDir, deps.repo, task)
        if (!claim || claim.startedAt !== undefined) continue
        starts ??= deps.readBatchStartClaims()
        const named = own(task)
        const proven = starts.some(
          ({ target, caller, startedAt, pid }) =>
            !('issue' in target) &&
            target.tranche === named.batch.tranche &&
            target.id === named.task.id &&
            caller === batchCaller(named.batch.tranche).caller.id &&
            Date.parse(startedAt) >= Date.parse(claim.claimedAt) &&
            pid !== undefined
        )
        if (proven) markStarted(task)
      } catch {
        // Unread records prove nothing: the run keeps its own merge.
      }
    }
  }

  /** Whether this batch may merge the task now. The batch over every plan asks for its mark at that moment. */
  function mayMerge(task: BatchTask): boolean {
    if (!everyPlan) return true
    try {
      return everyPlanClaim(deps.runtimeDir, deps.repo, task)?.startedAt !== undefined
    } catch {
      return false
    }
  }

  /** One dispatch per task at a time inside this process; the lock holds it across processes. */
  function dispatch(task: BatchTask, forgeJustRead = false, continuation = false): Promise<DispatchOutcome> {
    const running = inflight.get(task.id)
    if (running) return running
    const started = dispatchOnce(task, forgeJustRead, continuation).finally(() => inflight.delete(task.id))
    inflight.set(task.id, started)
    return started
  }

  /**
   * The merge step for each published task whose run published a round on this host and whose pull request is open.
   * A task in a Developer or review round reads running, and a task with a pause reads paused: neither is merged.
   */
  async function mergePublished(gathered: GatheredSnapshot, decisions: readonly BatchDecision[]) {
    const merge = deps.merge
    if (!merge) return []
    const outcomes: { task: string; outcome: MergeStepOutcome }[] = []
    for (const { id, disposition } of decisions) {
      const task = byId.get(id)
      const pullRequest = publishedPullRequest(gathered, id)
      if (disposition.kind !== 'published' || !task || !pullRequest || !mayMerge(task)) continue
      const outcome = await merge(task, pullRequest)
      if (outcome.kind === 'merged') {
        observe(task, 'ready_to_merge')
        observe(task, 'merged')
      }
      outcomes.push({ task: id, outcome })
    }
    return outcomes
  }

  const byId = new Map(batch.tasks.map((task) => [task.id, task]))

  /** What the record keeps of a task: its plan's name and number, never what one reading found about it. */
  function kept({ id, issue, dependsOn, conflictsWith, plan }: PlanTask): BatchTask {
    const named = plan ? { plan: { tranche: plan.tranche, number: plan.number } } : {}
    return { id, issue, dependsOn, conflictsWith, ...named }
  }

  /** The tasks as they are now, in this process and in the record, which is written only when it changes. */
  function setTasks(tasks: readonly BatchTask[]): void {
    const before = JSON.stringify(batch.tasks.map(kept))
    const after = JSON.stringify(tasks.map(kept))
    if (before !== after) recordBatchTasks(deps.runtimeDir, { ...batch, tasks: tasks.map(kept) })
    batch.tasks.splice(0, batch.tasks.length, ...tasks)
    byId.clear()
    for (const task of batch.tasks) byId.set(task.id, task)
  }

  /** One reading of the code host: for the batch over every plan, of its tasks first. */
  async function read(): Promise<GatheredSnapshot> {
    if (!everyPlan) return gatherBatchSnapshot(batch, deps, false, recentStarts())
    const gather = async () => {
      setTasks(await everyPlan.plans.read(batch.tasks))
      return gatherBatchSnapshot(batch, { ...deps, otherLoops: everyPlan.otherLoops }, false, recentStarts())
    }
    try {
      return await gather()
    } catch (error) {
      if (!everyPlan.plans.setAside(error)) throw error
      return gather()
    }
  }

  /** Whether the task carries the mark. A claim that cannot be read counts as one: the task is kept. */
  function started(task: BatchTask): boolean {
    try {
      return readDispatchClaim(deps.runtimeDir, scope, task.id)?.startedAt !== undefined
    } catch {
      return true
    }
  }

  /**
   * Drops each task whose Issue is closed once this batch has no unfinished run of it. A task it started stays until
   * it is merged, so that the status still shows it.
   */
  function dropClosed(gathered: GatheredSnapshot): void {
    if (!everyPlan) return
    const rest = (batch.tasks as PlanTask[]).filter((task) => {
      if (!task.closed) return true
      const reading = gathered.snapshot.tasks.find(({ id }) => id === task.id)
      if (!reading || reading.pullRequest === 'open' || reading.run.driverLive || reading.run.stopped) return true
      const named = own(task)
      const running =
        (deps.launchedProcessAlive?.(named.task, named.batch) ??
          launchedProcessAliveOnThisHost(named.task, named.batch, deps.runtimeDir)) ||
        (deps.engineRunInFlight?.(task) ?? engineRunInFlightOnThisHost(task.issue, deps.runtimeDir))
      return running || (reading.pullRequest !== 'merged' && started(task))
    })
    if (rest.length !== batch.tasks.length) setTasks(rest)
  }

  /**
   * A task whose run ended with its pull request open reads stopped, with that work as its reason, when the merge
   * step's answer says the run still has work on it. `holding` lists the ended tasks whose answer cannot tell yet:
   * they neither start nor reset the wait. Every other answer leaves the task read as published.
   */
  function readEndedTasks(
    gathered: GatheredSnapshot,
    decisions: readonly BatchDecision[],
    merges: readonly { task: string; outcome: MergeStepOutcome }[]
  ): { decisions: BatchDecision[]; holding: Set<string> } {
    const answers = new Map(merges.map(({ task, outcome }) => [task, outcome]))
    const holding = new Set<string>()
    const read = decisions.map((decision): BatchDecision => {
      const snapshot = gathered.snapshot.tasks.find(({ id }) => id === decision.id)
      if (snapshot?.run.ended !== true || decision.disposition.kind !== 'published') return decision
      const outcome = answers.get(decision.id)
      const work = workLeftOf(outcome)
      if (work !== undefined) {
        // The label and too little room stop the continuation, never the merge: only a task with work left reads held.
        return snapshot.labelHold === undefined
          ? { id: decision.id, disposition: roomHold(gathered.snapshot) ?? { kind: 'stopped', reason: work } }
          : { id: decision.id, disposition: { kind: 'held', reason: snapshot.labelHold } }
      }
      if (outcome?.kind === 'refused' || (outcome?.kind === 'waiting' && outcome.work?.kind !== 'none')) {
        holding.add(decision.id)
      }
      return decision
    })
    return { decisions: read, holding }
  }

  function observeDecisions(
    decisions: readonly BatchDecision[],
    dispatched: readonly DispatchOutcome[],
    merges: { task: string; outcome: MergeStepOutcome }[],
    refreshed = false
  ): void {
    if (!batchLog && !deps.batchLogDelivery) return
    const starts = new Map(dispatched.map(({ task, outcome }) => [task, outcome]))
    const published = new Map(merges.map(({ task, outcome }) => [task, outcome]))
    for (const { id, disposition } of decisions) {
      const task = byId.get(id)
      if (!task) continue
      const { kind } = disposition
      if (kind === 'published') {
        const outcome = published.get(id)
        if (outcome?.kind === 'merged' || (outcome?.kind === 'refused' && !refreshed)) continue
        const view = describePublished(outcome)
        observe(task, view.kind, outcome?.kind === 'refused' ? 'merge refused' : view.reason)
      } else if (kind === 'ready') {
        const start = starts.get(id)
        if (start === 'started') continue
        if (start === 'already_claimed' || start === 'has_run') observe(task, 'running')
      } else if (kind === 'paused') {
        observe(task, kind, describeDisposition(disposition), disposition.addressee)
      } else {
        const waits = kind === 'held' || kind.startsWith('waiting_')
        observe(task, kind, waits ? steadyDisposition(disposition) : undefined)
      }
    }
  }

  /**
   * After the third continuation, the next end with no live process is a held refusal: the task's place in the
   * status, one comment and one question. A hold the task already keeps, released by a change of its Issue or not,
   * is left as it is.
   */
  async function holdExhaustedTask(task: BatchTask): Promise<void> {
    if (readStopContinuations(deps.runtimeDir, scope, task.id) < MAX_CONTINUATIONS) return
    if (readStartRefusal(deps.runtimeDir, scope, task.id)?.issueOnly) return
    log(`task ${task.id}: ${CONTINUATIONS_EXHAUSTED_MESSAGE}; held until its Issue changes or a person starts the run`)
    await keepStartRefusal(task, 'needs_change', CONTINUATIONS_EXHAUSTED_MESSAGE, true)
  }

  /** Start every task the decisions read ready. A task already claimed or running answers from its claim, never a second launch. */
  async function dispatchReady(
    decisions: readonly BatchDecision[],
    already: readonly DispatchOutcome[] = [],
    gathered?: GatheredSnapshot
  ): Promise<DispatchOutcome[]> {
    if (gathered) latestInputs = gathered.inputs
    const taken = new Set(already.map(({ task }) => task))
    // This host's checkout is read at most once per call, and only when a refusal waits on it.
    let digest: string | undefined
    const checkoutDigest = () => (digest ??= readDigest())
    // A held start refusal tells a person once: whatever a failed post or read left undone is tried again here.
    // While this computer is paused no comment is posted and no question asked.
    const quiet = hostPaused()
    await Promise.all(
      decisions.flatMap(({ id, disposition }) => {
        const task = byId.get(id)
        return !quiet && task && disposition.kind === 'paused' && disposition.startRefused
          ? [announceStartRefusal(task)]
          : []
      })
    )
    // A stopped task whose continuations ran out takes the held refusal a person sees; it is never started here.
    await Promise.all(
      decisions.flatMap(({ id, disposition }) => {
        const task = byId.get(id)
        return !quiet && task && disposition.kind === 'stopped' ? [holdExhaustedTask(task)] : []
      })
    )
    const outcomes = await Promise.all(
      decisions.map(async ({ id, disposition }) => {
        const task = byId.get(id)
        if (!task) return null
        if (disposition.kind === 'paused' && disposition.startRefused) {
          return taken.has(id) ? null : startOrReadEnded(task, disposition, checkoutDigest, quiet)
        }
        // A stopped task keeps the refusal it holds: only a live run of it, a merge or a pause releases that. One
        // whose kept launch led to the run that stopped releases it too.
        const launched = keptLaunch(task) !== undefined
        if (
          ['merged', 'cancelled', 'running', 'published', 'paused'].includes(disposition.kind) ||
          (disposition.kind === 'stopped' && launched)
        ) {
          // Running by a launched process alone is no run yet: what the batch already told a person stays.
          if (disposition.kind === 'running' && !(await hasRun(task))) return null
          const held = readStartRefusal(deps.runtimeDir, scope, task.id)
          releaseStartRefusal(task)
          forgetLaunch(task)
          // The task got past its start: a later refusal of it is a new one.
          forgetRecordedRefusal(task)
          if (held?.issueOnly || (launched && disposition.kind !== 'cancelled')) answerStartRefusal(task, held)
          return null
        }
        return taken.has(id) ? null : startOrReadEnded(task, disposition, checkoutDigest, quiet)
      })
    )
    return outcomes.filter((outcome) => outcome !== null)
  }

  /** One task that may start: an ended launch of it is told first, and only then is it started. */
  async function startOrReadEnded(
    task: BatchTask,
    disposition: TaskDisposition,
    checkoutDigest: () => string,
    quiet: boolean
  ): Promise<DispatchOutcome | null> {
    const mayStart = disposition.kind === 'ready'
    const waits =
      disposition.kind === 'waiting_capacity' || (disposition.kind === 'paused' && disposition.startRefused === true)
    if (!mayStart && !waits) return null
    if (mayStart) observe(task, 'ready', 'ready to dispatch')
    if (!quiet) {
      const ended = await readEndedLaunch(task)
      if (ended !== null) return ended === 'live' ? null : ended
    }
    // A refused start waits for what refused it to change: no start call, no code host read, no dispatch outcome.
    if (!mayStart || startIsHeld(task, checkoutDigest)) return null
    return dispatch(task, true)
  }

  /**
   * The completed record once every task reads merged or cancelled, or null while one is still moving, paused or
   * waiting. Written once: a later call returns the record already there.
   */
  async function completeIfDone(gathered: GatheredSnapshot, decisions: readonly BatchDecision[]) {
    if (!isCompletable(decisions)) return null
    const tasks: CompletedTask[] = []
    for (const { id, disposition } of decisions) {
      const task = byId.get(id)
      if (!task) continue
      const mergedPullRequest = gathered.mergedPullRequests.get(id) ?? null
      const outcome: CompletedTask['outcome'] =
        disposition.kind === 'merged'
          ? { kind: 'merged', pullRequest: mergedPullRequest }
          : { kind: 'cancelled', cause: gathered.cancelCauses.get(id) ?? 'pause_resolved_as_cancel' }
      const rulings = deps.readRulings ? await deps.readRulings(task, mergedPullRequest) : 0
      tasks.push({ id, issue: task.issue, outcome, rulings })
    }
    const completion = recordBatchCompletion(deps.runtimeDir, deps.repo, batch, tasks, deps.now)
    recordSettledBatch(completion)
    return completion
  }

  async function tick() {
    // A completed batch starts nothing, and reads nothing from the code host.
    const done = everyPlan ? null : readBatchCompletion(deps.runtimeDir, scope)
    if (done) {
      await recoverLog()
      recordSettledBatch(done)
      return {
        decisions: [] as BatchDecision[],
        dispatched: [],
        merges: [],
        completed: done,
        reconciled: new Map(),
        holding: new Set<string>()
      }
    }

    observedStamp = Date.now()
    let gathered: Awaited<ReturnType<typeof gatherBatchSnapshot>>
    try {
      gathered = await read()
    } catch (error) {
      // A read that could not be made decides nothing: no dispatch, no merge, no completion on this tick.
      return {
        decisions: [] as BatchDecision[],
        dispatched: [],
        merges: [],
        completed: null,
        reconciled: new Map<string, string>(),
        holding: new Set<string>(),
        readFailed: error instanceof Error ? error.message : String(error)
      }
    }
    await recoverLog(gathered)
    markUnanswered(gathered)
    const reconciled = gathered.reconciled
    let { decisions } = decideGathered(gathered)
    // The merge step answers first: a task whose run ended with its pull request open reads stopped when it has work left.
    const merges = await mergePublished(gathered, decisions)
    let ended = readEndedTasks(gathered, decisions, merges)
    decisions = ended.decisions
    const dispatched = await dispatchReady(decisions, [], gathered)
    observeDecisions(decisions, dispatched, merges)
    // A merge call can fail after its request was sent, so any attempt that merged or was refused is followed by a
    // fresh read. Only that read releases a dependant, never the outcome of the call itself. A person's merge needs
    // no such step: the snapshot above already reads it merged.
    if (merges.some(({ outcome }) => outcome.kind === 'merged' || outcome.kind === 'refused')) {
      observedStamp = Date.now()
      try {
        gathered = await read()
      } catch (error) {
        // The merge attempt already happened; report it, decide nothing further and write no completion.
        return {
          decisions,
          dispatched,
          merges,
          completed: null,
          reconciled,
          holding: ended.holding,
          readFailed: error instanceof Error ? error.message : String(error)
        }
      }
      ;({ decisions } = decideGathered(gathered))
      ended = readEndedTasks(gathered, decisions, merges)
      decisions = ended.decisions
      dispatched.push(...(await dispatchReady(decisions, dispatched, gathered)))
      observeDecisions(decisions, dispatched, merges, true)
    }
    noteRoom(decisions, gathered)
    let completed: BatchCompletion | null = null
    try {
      completed = everyPlan ? null : await completeIfDone(gathered, decisions)
    } catch (error) {
      log(`batch not completed yet: ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      dropClosed(gathered)
    } catch (error) {
      log(`closed tasks not dropped yet: ${error instanceof Error ? error.message : String(error)}`)
    }
    return { decisions, dispatched, merges, completed, reconciled, holding: ended.holding }
  }

  /** This host's run records of every batch task, as one comparable text. A reading that only aged is no change. */
  async function localReading(): Promise<string> {
    // A change of this computer's pause is such a change too, so a lift is seen soon; so is one between room and no
    // room. The amounts themselves are left out: they move all the time.
    const runs = []
    for (const task of batch.tasks) {
      const named = own(task)
      runs.push([task.id, await deps.readRun(named.task, named.batch)])
    }
    return JSON.stringify([deps.hostPause?.() ?? null, await shortNow(), ...runs])
  }

  let pendingHandover: PreparedHandover | null = null

  /**
   * Between two ticks: compare the default branch's tip with the revision this process runs on. A difference
   * prepares the replacement and asks the loop to end. Any failure is one line and the batch keeps its source.
   */
  function prepareHandover(): boolean {
    const source = deps.source
    if (!source) return false
    let running = 'unknown'
    try {
      running = source.runningRevision()
      const tip = source.currentTip()
      if (tip === running) return false
      const prepared = source.prepare(tip)
      if (!prepared) return false
      log(
        `loop source changed from ${running} to ${prepared.revision}; handing the batch to a process on the new source`
      )
      pendingHandover = prepared
      return true
    } catch (error) {
      log(
        `loop source not moved: ${error instanceof Error ? error.message : String(error)}; the batch stays on revision ${running} and tries again after the next tick`
      )
      return false
    }
  }

  async function run(stop?: AbortSignal): Promise<number> {
    const interval = deps.intervalMs ?? DEFAULT_TICK_INTERVAL_MS
    const ceiling = Math.max(interval, CODE_HOST_WAIT_CEILING_MS)
    const nowMs = () => (deps.now ?? (() => new Date()))().getTime()
    let previous = ''
    let restarted = false
    // The code host is read when its own wait has run out or a batch task's run reading changed; this host's run
    // records are read every tick interval. `waited` counts the sleeps since the last code host read.
    let codeHostWait = interval
    let waited = 0
    let local: string | null = null
    let localChange = false
    // Tasks whose run exited on this host, each with when its grace ends; `settled` once the grace ran out.
    const exitedTasks = new Map<string, { until: number; settled: boolean }>()
    // Tasks whose run ended with no live process, each with the batch's own waiting when it first read so. The count
    // is of the waits this loop made, never of clock time: a night asleep is no finished wait.
    let slept = 0
    // One held for lack of room keeps its wait, and brings no read forward until there is room.
    const stoppedTasks = new Map<string, { since: number; roomHeld?: boolean }>()
    const stoppedDue = () =>
      !hostPaused() &&
      [...stoppedTasks.values()].some(({ since, roomHeld }) => !roomHeld && slept - since >= STOPPED_WAIT_MS)
    const pause = async (ms: number = interval) => {
      await sleep(ms)
      waited += ms
      slept += ms
    }
    let tickedSinceSourceCheck = false
    // While the budget is below the floor: when the next code host read may happen, and the reset already announced.
    let budgetHoldUntil: number | null = null
    let announcedReset: number | null = null
    // The pauses of live runs this process has said it waits on, each by its task and the pause's time.
    const waitingOn = new Set<string>()
    while (!stop?.aborted) {
      // The source is checked only here, where the loop waits for its next tick: never inside a tick or a dispatch.
      if (tickedSinceSourceCheck) {
        tickedSinceSourceCheck = false
        if (prepareHandover()) return BATCH_EXIT.failed
      }
      // Below the budget floor nothing reads the code host, whatever changed locally, until the reported reset.
      if (budgetHoldUntil !== null) {
        const remainingHold = budgetHoldUntil - nowMs()
        if (remainingHold > 0) {
          tickedSinceSourceCheck = true
          await pause(Math.min(interval, remainingHold))
          continue
        }
        budgetHoldUntil = null
        local = null
      }
      // The end of a wait brings the next read forward, as the exited grace does.
      const graceDue =
        [...exitedTasks.values()].some(({ until, settled }) => !settled && nowMs() >= until) || stoppedDue()
      if (local !== null && waited < codeHostWait && !graceDue) {
        const reading = await localReading()
        if (reading === local) {
          await pause()
          continue
        }
        codeHostWait = interval
        localChange = true
      }
      waited = 0
      const { decisions, dispatched, merges, completed, reconciled, readFailed, holding } = await tick()
      tickedSinceSourceCheck = true
      if (readFailed !== undefined) {
        // Nothing was decided on this tick; the restart report waits for the first tick that reads successfully.
        codeHostWait = interval
        localChange = false
        local = await localReading()
        for (const { task, outcome } of merges) log(`merge ${task}: ${describeMergeOutcome(outcome)}`)
        for (const outcome of dispatched) {
          log(describeDispatch(outcome))
        }
        // A recorded edge naming a number that is no Issue fails every read: waiting would never end. The batch
        // over every plan sets such an edge aside itself.
        const wrong = everyPlan
          ? []
          : noIssueFindings(batch.tasks, numbersThatAreNoIssue(readFailed), new Set(batch.tasks.map(({ id }) => id)))
        if (wrong.length > 0) {
          for (const { finding } of wrong) log(escapeDiagnostic(finding))
          return BATCH_EXIT.failed
        }
        if (isGitHubRateLimitError(new Error(readFailed))) {
          // A batch has no Principal to hand a rate limit to: wait out the reset, read again, never exit or pause.
          let reset: number | null = null
          try {
            reset = (await deps.readRateLimitReset?.()) ?? null
          } catch {
            reset = null
          }
          const refusedAt = nowMs()
          const waitMs = rateLimitWaitMs(reset, refusedAt)
          log(
            `code host read refused for a rate limit (${readFailed}); reading again at ${new Date(refusedAt + waitMs).toISOString()}`
          )
          await pause(waitMs)
          continue
        }
        // A batch that has never read the code host and is not signed in to it cannot start: waiting would never end.
        // Once it has read successfully it keeps waiting, so a sign-in that lapses mid-run resumes by itself.
        if (!restarted && isGitHubSignInError(readFailed)) {
          throw new Error(
            `The GitHub CLI is not signed in, so the batch cannot start. Run \`gh auth login\`, then run this command again.\n${readFailed}`
          )
        }
        log(`code host read failed: ${readFailed}`)
        await pause()
        continue
      }
      // The first tick of a restarted batch reads every task before it acts; say what it found for tasks already dispatched.
      if (!restarted) {
        restarted = true
        for (const [id, found] of reconciled) log(`restart: task ${id} was dispatched earlier; ${found}`)
      }
      if (completed) {
        // The table above the completion line comes from the same read that completed the batch; a start that finds
        // the record has no read, so the record's own outcomes stand for it.
        const finalTable =
          decisions.length > 0
            ? [
                ...decisions.map(({ id, disposition }) => `${id}: ${describeDisposition(disposition)}`),
                ...merges.map(({ task, outcome }) => `merge ${task}: ${describeMergeOutcome(outcome)}`)
              ]
            : completed.tasks.map((task) => `${task.id}: ${describeCompletedOutcome(task)}`)
        for (const line of finalTable) log(line)
        for (const outcome of dispatched) log(describeDispatch(outcome))
        log(`batch completed in ${completed.wallTimeMs} ms: ${completed.tasks.map(describeCompletedTask).join('; ')}`)
        return BATCH_EXIT[endingOfCompletion(completed)]
      }
      const budget = deps.readCodeHostBudget?.() ?? null
      if (budget !== null && budget.remaining * CODE_HOST_BUDGET_FLOOR_DIVISOR < budget.limit) {
        const checkedAt = nowMs()
        const readAgainAt =
          budget.resetAtMs > checkedAt
            ? checkedAt + Math.round(rateLimitWaitMs(budget.resetAtMs / 1000, checkedAt))
            : null
        if (readAgainAt !== null) {
          budgetHoldUntil = readAgainAt
          if (announcedReset !== budget.resetAtMs) {
            announcedReset = budget.resetAtMs
            log(
              `code host budget low: ${budget.remaining} of ${budget.limit} points left; reading again at ${new Date(readAgainAt).toISOString()}`
            )
          }
        }
      }
      const mergeLines = merges.map(({ task, outcome }) => `merge ${task}: ${describeMergeOutcome(outcome)}`)
      const summary = [
        ...decisions.map(({ id, disposition }) => `${id}: ${describeDisposition(disposition)}`),
        ...mergeLines
      ].join('\n')
      // What a change is judged by: the same lines, without the amounts of a task held for lack of room.
      const steady = [
        ...decisions.map(({ id, disposition }) => `${id}: ${steadyDisposition(disposition)}`),
        ...mergeLines
      ].join('\n')
      // An unchanged read (same summary, nothing dispatched) doubles the wait before the next code host read.
      const changed = steady !== previous || dispatched.length > 0 || localChange
      localChange = false
      codeHostWait = changed ? interval : Math.min(codeHostWait * 2, ceiling)
      local = await localReading()
      if (changed) {
        log(summary)
        for (const outcome of dispatched) {
          log(describeDispatch(outcome))
        }
        previous = steady
      }
      // Every task is merged or cancelled yet no record was written: the record is retried next tick.
      if (!everyPlan && isCompletable(decisions)) {
        codeHostWait = interval
        await pause()
        continue
      }
      // A run that ended with no live process is started again after ten minutes of this loop's own waiting.
      const stoppedNow = new Set(
        decisions.filter(({ disposition }) => disposition.kind === 'stopped').map(({ id }) => id)
      )
      // In the batch over every plan a refused continuation reads held while it waits; it keeps its wait too.
      const refusedWait = (id: string) =>
        everyPlan !== undefined && readStartRefusal(deps.runtimeDir, scope, id)?.class === 'transient'
      const heldForRoom = new Set(
        decisions
          .filter(
            ({ id, disposition }) => disposition.kind === 'held' && (disposition.short !== undefined || refusedWait(id))
          )
          .map(({ id }) => id)
      )
      for (const [id, entry] of [...stoppedTasks]) {
        entry.roomHeld = heldForRoom.has(id)
        // An answer that cannot tell yet neither starts the wait nor resets it, and nor does a lack of room.
        if (stoppedNow.has(id) || holding.has(id) || entry.roomHeld) continue
        stoppedTasks.delete(id)
        if (decisions.some(({ id: other, disposition }) => other === id && disposition.kind === 'running')) {
          log(`task ${id}: the run is live again`)
        }
      }
      for (const id of stoppedNow) {
        const task = byId.get(id)
        if (!task) continue
        const count = readStopContinuations(deps.runtimeDir, scope, id)
        const known = stoppedTasks.get(id)
        if (!known) {
          stoppedTasks.set(id, { since: slept })
          log(
            `task ${id}: ${STOPPED_FOUND}; the batch continues it after ${STOPPED_WAIT_MS / 60_000} minutes of waiting` +
              ` (continuation ${Math.min(count + 1, MAX_CONTINUATIONS)} of ${MAX_CONTINUATIONS})`
          )
        } else if (slept - known.since >= STOPPED_WAIT_MS && !hostPaused()) {
          // An exhausted task waits for its Issue: until that hold is kept or released, nothing starts it.
          const exhausted = count >= MAX_CONTINUATIONS && !readStartRefusal(deps.runtimeDir, scope, id)?.issueOnly
          // Read again: a start made since this reading took its share. The wait is kept until there is room.
          if ((await shortNow()).length > 0) {
            known.roomHeld = true
            continue
          }
          known.since = slept
          if (exhausted || startIsHeld(task, () => readDigest())) continue
          const outcome = await dispatch(task, false, true)
          log(describeDispatch(outcome))
          if (outcome.outcome === 'started') stoppedTasks.delete(id)
          codeHostWait = interval
        }
      }
      // A run that exited on this host may be a run restarted in place: wait a fixed grace for a live driver.
      const readAt = nowMs()
      const exitedNow = new Set(
        decisions
          .filter(({ disposition }) => disposition.kind === 'paused' && isExitedPause(disposition))
          .map(({ id }) => id)
      )
      for (const id of [...exitedTasks.keys()]) {
        if (exitedNow.has(id)) continue
        exitedTasks.delete(id)
        if (decisions.some(({ id: other, disposition }) => other === id && disposition.kind === 'running')) {
          log(`task ${id}: the run is live again`)
        }
      }
      for (const id of exitedNow) {
        const known = exitedTasks.get(id)
        if (!known) {
          const until = readAt + EXITED_GRACE_MS
          exitedTasks.set(id, { until, settled: false })
          log(`task ${id}: the run exited on this host; waiting for a driver until ${new Date(until).toISOString()}`)
        } else if (readAt >= known.until) {
          known.settled = true
        }
      }
      const inGrace = [...exitedTasks.values()].some(({ settled }) => !settled)
      // The batch over every plan waits for more, whatever its tasks read.
      const ending = inGrace || everyPlan ? null : classifyEnding(decisions)
      if (ending) {
        return BATCH_EXIT[ending]
      }
      if (inGrace) {
        await pause()
        continue
      }
      // With nothing left but to wait on a live paused run, say once for each pause who must answer.
      const busy = decisions.some(({ disposition }) =>
        ['ready', 'held', 'running', 'stopped', 'published'].includes(disposition.kind)
      )
      for (const { id, disposition } of busy ? [] : decisions) {
        if (disposition.kind !== 'paused' || !disposition.driverLive) continue
        const key = `${id} ${disposition.pausedAt}`
        if (waitingOn.has(key)) continue
        waitingOn.add(key)
        log(
          `task ${id}: the batch waits for the answer of the ${disposition.addressee} to its pause (${disposition.reason}), and goes on by itself after it`
        )
      }
      // Nothing can move and nothing is waiting on a pause: the plan is stuck on something no run can change.
      const moving = decisions.some(
        ({ disposition }) =>
          ['ready', 'held', 'running', 'stopped', 'published', 'waiting_capacity', 'waiting_conflict'].includes(
            disposition.kind
          ) ||
          (disposition.kind === 'paused' && (disposition.startRefused === true || disposition.driverLive === true))
      )
      if (
        !everyPlan &&
        !moving &&
        !decisions.some(({ disposition }) => disposition.kind === 'paused' || disposition.kind === 'cancelled')
      ) {
        log(`batch cannot move: ${stuckDetail(decisions)}`)
        return BATCH_EXIT.failed
      }
      await pause()
    }
    return BATCH_EXIT.failed
  }

  return { dispatch, tick, run, handover: () => pendingHandover }
}

/**
 * Run the batch controller to its end. When it ended by asking for a hand-over, the prepared replacement runs the
 * batch from here on and its exit code is this process's exit code. The replacement's checkout is always disposed.
 */
export async function runBatchProcess(controller: BatchController, stop?: AbortSignal): Promise<number> {
  const exitCode = await controller.run(stop)
  const next = controller.handover()
  if (!next) return exitCode
  try {
    return await next.start()
  } finally {
    next.dispose()
  }
}

// --- this host's run records and the code host --------------------------------

/** What this host's run records say about a task, read the way `task status` reads them. */
export async function readRunOnThisHost(
  task: BatchTask,
  batch: Pick<BatchRecord, 'tranche'>,
  root: string = runtimeDirForThisRepo(),
  startedAfterRecord: StartedAfterRecord = processStartedAfterRecord
): Promise<BatchRunReading> {
  const reading = await readRunStateOnThisHost(task, batch, root, startedAfterRecord)
  if (!reading.recorded) return reading
  const driverStartedAt = readDriverLock(root, task.issue)?.startedAt
  return driverStartedAt ? { ...reading, driverStartedAt } : reading
}

/** Whether the process that holds a pid started well after the record naming it: the pid was given out again. */
type StartedAfterRecord = (pid: number, recordedAt: string) => boolean

/**
 * The state a task reads when its driver lock names a process that started well after the lock was written: the
 * lock says nothing of a live driver, so a recorded controller, a pause or a published round speaks as it does for a
 * lock whose process is gone.
 */
function stateWithoutLockedProcess(root: string, task: number): ReturnType<typeof deriveLoopState> {
  const controller = findRecordedControllerRun(task)
  if (controller) return { kind: 'running', pid: controller.pid, startedAt: controller.startedAt }
  const publication = newestPublication(root, task)
  const pause = readPauseState(root, task)
  if (pause && !pauseOver(root, task, pause, publication)) {
    return { kind: 'paused', reason: pause.reason, detail: pause.detail, round: pause.round }
  }
  if (publication !== null) return { kind: 'published', round: publication.round }
  return { kind: 'no_driver' }
}

/** Whether the retries a watching run may spend without a ruling are spent. A count that cannot be read is spent. */
function retryBudgetSpent(root: string, issue: number, held: PauseState): boolean {
  try {
    const loop = readLoopState(
      defaultControlStoreDeps(() => tasksExecutionRoot(root)),
      issue
    )
    const restarts = readEngineRestarts(root, issue)
    if (loop.status === 'corrupt' || restarts === null) return true
    const looped = loop.status === 'ok' ? loop.value.budgets.infrastructureRetries : 0
    return Math.max(held.infrastructureRetries ?? 0, looped, restarts) >= MAX_INFRASTRUCTURE_RETRIES
  } catch {
    return true
  }
}

/**
 * The pause of a live run that only a person can end, or null when the run is working or ends its pause by itself.
 * It decides as the run's own watch does, from this host's records alone. A resolution of any kind, no pause and a
 * record that cannot be read are no pause; a resolution is written before the watching run goes on.
 */
function livePauseForAPerson(root: string, issue: number): PauseState | null {
  const disposition = defaultPauseDisposition(issue, root)
  if (disposition !== 'awaiting_ruling' && disposition !== 'self_resuming') return null
  const held = readPauseState(root, issue)
  if (held === null || isSelfResumingPauseDetail(held.detail)) return null
  if (isUsageLimitPauseDetail(held.detail)) {
    const limited = usageLimitAgentFromDetail(held.detail)
    const switched = limited !== null && held.agent !== undefined && limited !== held.agent
    return switched || usageLimitResetFromDetail(held.detail) !== null ? null : held
  }
  if (!isAutomaticRecoveryPause(held.reason) && !isInputChangePause(held.reason)) return held
  return retryBudgetSpent(root, issue, held) ? held : null
}

async function readRunStateOnThisHost(
  task: BatchTask,
  batch: Pick<BatchRecord, 'tranche'>,
  root: string,
  startedAfterRecord: StartedAfterRecord
): Promise<BatchRunReading> {
  let state = deriveLoopState(root, task.issue, undefined, () =>
    readStartClaim(root, task.issue, { tranche: batch.tranche, id: task.id })
  )
  if (state.kind === 'running') {
    const lock = readDriverLock(root, task.issue)
    if (lock && lock.pid === state.pid && startedAfterRecord(lock.pid, lock.startedAt)) {
      state = stateWithoutLockedProcess(root, task.issue)
    }
  }
  // A run paused for a person keeps its process, which watches for the answer: live, and held all the same.
  const held = state.kind === 'running' ? livePauseForAPerson(root, task.issue) : null
  if (held) {
    return {
      recorded: true,
      driverLive: true,
      publishedRound: null,
      pausedAt: held.pausedAt,
      // Only a ruling or a cancel ends this pause, whatever a reader of a dead run's pause would say.
      pause: { reason: held.reason, detail: held.detail, disposition: 'awaiting_ruling' }
    }
  }
  switch (state.kind) {
    case 'running':
    case 'starting':
      // The runner stays alive while it watches the published pull request, so a live driver may carry a publication:
      // a stand-alone run's from its loop state record, an Engine run's from its waiting-for-merge stage.
      return {
        recorded: true,
        driverLive: true,
        publishedRound:
          (newestPublication(root, task.issue) ?? newestEnginePublication(root, task.issue))?.round ?? null,
        pause: null,
        ...(state.kind === 'starting' ? { comingUp: true as const } : {})
      }
    case 'published':
      return { recorded: true, driverLive: false, publishedRound: state.round, pause: null }
    case 'paused':
      return {
        recorded: true,
        driverLive: false,
        publishedRound: null,
        pausedAt: readPauseState(root, task.issue)?.pausedAt,
        pause: { reason: state.reason, detail: state.detail, disposition: await resolvePauseDisposition(task.issue) }
      }
    case 'exited':
      // Continuing an exited run is a restart, which the batch leaves to the Operator.
      return {
        recorded: true,
        driverLive: false,
        publishedRound: null,
        pause: { reason: 'stale_driver', detail: EXITED_RUN_DETAIL, disposition: 'resolved_resume' }
      }
    default:
      return NO_RUN
  }
}

const execFileAsync = promisify(execFile)
const FORGE_TIMEOUT_MS = 30_000
const FORGE_MAX_BUFFER = 16 * 1024 * 1024

async function gh(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('gh', args, { timeout: FORGE_TIMEOUT_MS, maxBuffer: FORGE_MAX_BUFFER })
  return stdout
}

/** The `X-Ratelimit-Reset` header (epoch seconds) of a response printed by `gh api -i`, or null when it carries none. */
export function rateLimitResetOf(response: string): number | null {
  const match = /^x-ratelimit-reset:\s*(\d+)\s*$/im.exec(response)
  return match?.[1] ? Number(match[1]) : null
}

/**
 * The reset the code host reports for a refusal, read from the headers of a GraphQL request's own response: the
 * `rate_limit` endpoint reports a different budget than the one a GraphQL request is refused on. A refused request
 * makes `gh` exit non-zero with the response still on its standard output.
 */
export async function readGraphqlRateLimitReset(): Promise<number | null> {
  const args = ['api', '-i', 'graphql', '-f', 'query=query { viewer { login } }']
  try {
    return rateLimitResetOf(await gh(args))
  } catch (error) {
    const stdout = (error as { stdout?: unknown }).stdout
    return typeof stdout === 'string' ? rateLimitResetOf(stdout) : null
  }
}

type ListedPullRequest = { state: string; isCrossRepository?: boolean; number?: number; isDraft?: boolean }

/** An open draft is a task still in review: it reads as no open pull request. */
const isOpen = (pr: ListedPullRequest): boolean => pr.state === 'OPEN' && pr.isDraft !== true

/** The number of the task's merged pull request from the same repository, when it has one. */
export function mergedPullRequestOf(listed: readonly ListedPullRequest[]): number | null {
  return listed.find((pr) => pr.isCrossRepository !== true && pr.state === 'MERGED')?.number ?? null
}

/** The number of the task's open pull request from the same repository, when it has one. */
export function openPullRequestOf(listed: readonly ListedPullRequest[]): number | null {
  return listed.find((pr) => pr.isCrossRepository !== true && isOpen(pr))?.number ?? null
}

/**
 * The state of a task's pull request: merged wins over open, open over closed. Pull requests from forks never count,
 * and neither does an open draft.
 */
export function pullRequestStateOf(listed: readonly ListedPullRequest[]): BatchPullRequestState {
  const own = listed.filter((pr) => pr.isCrossRepository !== true)
  if (own.some((pr) => pr.state === 'MERGED')) return 'merged'
  if (own.some(isOpen)) return 'open'
  return own.some((pr) => pr.state !== 'OPEN') ? 'closed' : 'none'
}

/** The commands the default code host readers run, replaceable so a test counts requests without a network. */
export type ForgeCommands = {
  /** One `gh` call, returning its standard output. Every call is one GraphQL request. */
  gh: (args: string[]) => Promise<string>
  /** The remote's branch listing for a ref prefix: one `git ls-remote` line per branch. It is no GraphQL request. */
  listBranches: (prefix: string) => string
}

export const defaultForgeCommands: ForgeCommands = {
  gh,
  listBranches: (prefix) =>
    execFileSync('git', ['ls-remote', '--heads', 'origin', `${prefix}*`], {
      encoding: 'utf8',
      timeout: FORGE_TIMEOUT_MS
    })
}

type IssueAnswer = {
  state: string
  updatedAt?: string | null
  stateReason?: string | null
  title?: string
  labels?: { nodes?: Array<{ name?: string }> }
  closedByPullRequestsReferences?: { nodes?: ClosingPullRequest[] }
}
type PullRequestsAnswer = { nodes?: ListedPullRequest[] }

/** Why a task the blocked label holds reads held. Who set it is not read: the batch makes no request for this. */
const labelHoldReason = (issue: number): string =>
  `Issue #${issue} ${TASK_HELD_PHRASE}; the batch starts the task once the label is gone`

/** The one GraphQL query of a snapshot: each branch's pull requests in every state and each Issue's state. */
function forgeQuery(branchCount: number, issues: readonly number[]): string {
  const variables = [
    '$owner: String!',
    '$repo: String!',
    ...Array.from({ length: branchCount }, (_, index) => `$b${index}: String!`)
  ]
  const pullRequests = Array.from(
    { length: branchCount },
    (_, index) =>
      `p${index}: pullRequests(headRefName: $b${index}, states: [OPEN, CLOSED, MERGED], first: 100) { nodes { state number isCrossRepository isDraft } }`
  )
  const issueFields = issues.map((issue, index) => {
    if (!Number.isSafeInteger(issue) || issue <= 0) throw new Error(`not an Issue number: ${String(issue)}`)
    return `i${index}: issue(number: ${issue}) { state stateReason updatedAt title labels(first: 30) { nodes { name } } closedByPullRequestsReferences(first: 20) { nodes { state baseRefName } } }`
  })
  return `query(${variables.join(', ')}) { repository(owner: $owner, name: $repo) { defaultBranchRef { name target { ... on Commit { oid } } } ${[...pullRequests, ...issueFields].join(' ')} } rateLimit { limit remaining resetAt } }`
}

/** The budget a snapshot's answer carries, or null when it carries none or a malformed one. */
function budgetOfAnswer(raw: unknown): CodeHostBudget | null {
  const { limit, remaining, resetAt } = (raw ?? {}) as { limit?: unknown; remaining?: unknown; resetAt?: unknown }
  if (typeof limit !== 'number' || typeof remaining !== 'number' || typeof resetAt !== 'string') return null
  const resetAtMs = Date.parse(resetAt)
  return limit > 0 && Number.isFinite(resetAtMs) ? { limit, remaining, resetAtMs } : null
}

/**
 * The default code host readers of one controller. A snapshot makes one GraphQL request, whatever the number of
 * tasks and outside Issues: `readForge` asks for every named task's pull requests by branch and every task and
 * outside Issue's state together, and `readNotPlanned` and `readOutsideMerged` answer from that answer. Only an
 * Issue the answer does not hold is read on its own. A merged pull request and an outside Issue closed as completed
 * cannot change back, so they are kept for the life of the readers and left out of later requests. A failed request
 * rejects: nothing is answered from a read that was not made.
 */
export function createForgeReaders(
  repo: BatchScope['repo'],
  commands: ForgeCommands = defaultForgeCommands,
  source: TrackerSource = () => repositoryTracker(`${repo.owner}/${repo.repo}`)
): Pick<BatchControllerDeps, 'readForge' | 'readOutsideMerged'> & {
  readCodeHostBudget: () => CodeHostBudget | null
  readNotPlanned: NonNullable<BatchControllerDeps['readNotPlanned']>
  readOutsideInFlight: NonNullable<BatchControllerDeps['readOutsideInFlight']>
} {
  const settledMerged = new Map<string, number | null>()
  const settledOutside = new Set<number>()
  let answered = new Map<number, IssueAnswer>()
  let defaultBranch: string | null = null
  let defaultCommit: string | null = null
  let codeHostBudget: CodeHostBudget | null = null

  const readIssue = async (issue: number): Promise<IssueAnswer> => {
    const held = answered.get(issue)
    if (held) return held
    const task = await (await source()).getTask(String(issue))
    // An Issue that is not there is no answer about its state: the read fails, never reads as open.
    if (task === null) throw new Error(`there is no Issue #${issue}`)
    return { state: task.state.toUpperCase(), stateReason: task.closeReason?.toUpperCase() ?? null }
  }

  const readForge: BatchControllerDeps['readForge'] = async (batch, tasks) => {
    // Tasks of several plans are read together: their branches share only the task prefix.
    const prefix = batch.tasks.some((task: PlanTask) => task.plan)
      ? 'refs/heads/task/'
      : `refs/heads/task/${batch.tranche}/`
    const branchOf = (task: PlanTask): string => {
      const own = inOwnPlan(batch, task)
      return developerBranchForTask(own.batch.tranche, own.task)
    }
    const branches = new Set(
      commands
        .listBranches(prefix)
        .split('\n')
        .map((line) => line.split('\t')[1])
        .filter((ref): ref is string => ref !== undefined)
    )
    const inBatch = new Set(batch.tasks.map((task) => task.issue))
    const askBranches = tasks.map(branchOf).filter((branch) => !settledMerged.has(branch))
    const askIssues = new Set<number>()
    for (const task of tasks) {
      if (!settledMerged.has(branchOf(task))) askIssues.add(task.issue)
      for (const edge of [...task.dependsOn, ...task.conflictsWith]) {
        const match = /^#(\d+)$/.exec(edge)
        const issue = match ? Number(match[1]) : null
        if (issue !== null && !inBatch.has(issue) && !settledOutside.has(issue)) askIssues.add(issue)
      }
    }
    const listed = new Map<string, ListedPullRequest[]>()
    const issues = [...askIssues]
    const fresh = new Map<number, IssueAnswer>()
    if (askBranches.length > 0 || issues.length > 0) {
      const output = await commands.gh([
        'api',
        'graphql',
        '-f',
        `query=${forgeQuery(askBranches.length, issues)}`,
        '-f',
        `owner=${repo.owner}`,
        '-f',
        `repo=${repo.repo}`,
        ...askBranches.flatMap((branch, index) => ['-f', `b${index}=${branch}`])
      ])
      const parsed = JSON.parse(output) as {
        data?: {
          rateLimit?: unknown
          repository?:
            | (Record<string, PullRequestsAnswer | IssueAnswer | null> & {
                defaultBranchRef?: { name?: string; target?: { oid?: string } | null } | null
              })
            | null
        }
        errors?: unknown
      }
      const repository = parsed.data?.repository
      if (!repository || parsed.errors) throw new Error(`code host query failed: ${output.slice(0, 300)}`)
      codeHostBudget = budgetOfAnswer(parsed.data?.rateLimit)
      defaultBranch = repository.defaultBranchRef?.name ?? defaultBranch
      defaultCommit = repository.defaultBranchRef?.target?.oid ?? defaultCommit
      askBranches.forEach((branch, index) => {
        const answer = repository[`p${index}`] as PullRequestsAnswer | null | undefined
        if (!answer?.nodes) throw new Error(`code host query failed: no pull requests answer for ${branch}`)
        listed.set(branch, answer.nodes)
      })
      issues.forEach((issue, index) => {
        const answer = repository[`i${index}`] as IssueAnswer | null | undefined
        if (answer) fresh.set(issue, answer)
      })
    }
    answered = fresh
    for (const [issue, answer] of fresh) {
      if (!inBatch.has(issue) && answer.state === 'CLOSED' && answer.stateReason === 'COMPLETED')
        settledOutside.add(issue)
    }
    const readings = tasks.map((task) => {
      const branch = branchOf(task)
      const remoteBranch = branches.has(`refs/heads/${branch}`)
      if (settledMerged.has(branch)) {
        const settled: ForgeTaskReading = {
          pullRequest: 'merged',
          openPullRequest: null,
          mergedPullRequest: settledMerged.get(branch) ?? null,
          remoteBranch
        }
        return [task.id, settled] as const
      }
      const nodes = listed.get(branch) ?? []
      const reading: ForgeTaskReading = {
        pullRequest: pullRequestStateOf(nodes),
        openPullRequest: openPullRequestOf(nodes),
        mergedPullRequest: mergedPullRequestOf(nodes),
        remoteBranch,
        ...(hasLabel(
          'blocked',
          (fresh.get(task.issue)?.labels?.nodes ?? []).flatMap((l) => (l.name ? [l.name] : []))
        )
          ? { blocked: true }
          : {}),
        ...(fresh.get(task.issue)?.updatedAt ? { issueUpdatedAt: fresh.get(task.issue)?.updatedAt } : {}),
        ...(defaultCommit ? { defaultBranchCommit: defaultCommit } : {})
      }
      if (reading.pullRequest === 'merged') settledMerged.set(branch, reading.mergedPullRequest ?? null)
      return [task.id, reading] as const
    })
    return new Map(readings)
  }

  return {
    readForge,
    readCodeHostBudget: () => codeHostBudget,
    readOutsideMerged: async (issue) => {
      if (settledOutside.has(issue)) return true
      const view = await readIssue(issue)
      const merged = view.state === 'CLOSED' && view.stateReason === 'COMPLETED'
      if (merged) settledOutside.add(issue)
      return merged
    },
    /**
     * Whether an outside Issue is in flight: open, and either an open pull request on the default branch closes it or
     * its task branch exists on the code host. An Issue the snapshot's answer does not hold is asked about on its own.
     */
    readOutsideInFlight: async (issue) => {
      if (settledOutside.has(issue)) return false
      let answer = answered.get(issue)
      if (!answer) {
        const output = await commands.gh([
          'api',
          'graphql',
          '-f',
          `query=${forgeQuery(0, [issue])}`,
          '-f',
          `owner=${repo.owner}`,
          '-f',
          `repo=${repo.repo}`
        ])
        const parsed = JSON.parse(output) as {
          data?: {
            rateLimit?: unknown
            repository?: { defaultBranchRef?: { name?: string } | null; i0?: IssueAnswer | null } | null
          }
          errors?: unknown
        }
        const repository = parsed.data?.repository
        if (!repository || parsed.errors) throw new Error(`code host query failed: ${output.slice(0, 300)}`)
        codeHostBudget = budgetOfAnswer(parsed.data?.rateLimit)
        defaultBranch = repository.defaultBranchRef?.name ?? defaultBranch
        if (!repository.i0) throw new Error(`code host query failed: no answer for Issue ${issue}`)
        answer = repository.i0
      }
      if (answer.state !== 'OPEN') return false
      if (hasOpenClosingPullRequest(answer.closedByPullRequestsReferences?.nodes ?? [], defaultBranch)) return true
      const branch = outsideTaskBranch(
        answer.title,
        (answer.labels?.nodes ?? []).flatMap((label) => (label.name ? [label.name] : []))
      )
      if (branch === null) return false
      return commands
        .listBranches(`refs/heads/${branch}`)
        .split('\n')
        .some((line) => line.split('\t')[1] === `refs/heads/${branch}`)
    },
    /** Whether the code host closed the Issue as not planned. A closed-as-completed Issue is no cancellation. */
    readNotPlanned: async (issue) => {
      const view = await readIssue(issue)
      return view.state === 'CLOSED' && view.stateReason === 'NOT_PLANNED'
    }
  }
}

/**
 * The Principal rulings a task received: the newest ruling ordinal on its Issue plus the newest on its merged pull
 * request. Each reference numbers its own rulings upward from one, so the newest ordinal is that reference's count.
 */
export function defaultReadRulings(
  repo: BatchScope['repo'],
  source: TrackerSource = () => repositoryTracker(`${repo.owner}/${repo.repo}`),
  run: ForgeCommands['gh'] = gh
): NonNullable<BatchControllerDeps['readRulings']> {
  return async (task, pullRequest) => {
    const principals = resolveTrustedPrincipals()
    const taskComments = await fetchTaskComments(task.issue, 'defaultReadRulings', source)
    const onIssue = newestPrincipalRulingOrdinal(taskComments, principals, task.issue)
    if (pullRequest === null) return onIssue
    const pullComments = markerComments(
      await run(['pr', 'view', String(pullRequest), '--repo', `${repo.owner}/${repo.repo}`, '--json', 'comments'])
    )
    return onIssue + newestPrincipalRulingOrdinal(pullComments, principals, pullRequest)
  }
}

/** The controller over this host's real records, the code host and the shared start handler. */
export function defaultBatchReadDeps(
  base: Pick<BatchReadDeps, 'runtimeDir' | 'repo'>,
  commands?: ForgeCommands,
  roomSources?: RoomSources,
  source?: TrackerSource
): BatchReadDeps {
  return {
    ...base,
    // The repository's own folder stands for its worktrees, whose folder may not exist yet.
    room: createRoomReaders([defaultTaskStartDeps.repoRoot() ?? process.cwd(), base.runtimeDir], roomSources),
    hostPause: () => readHostPause(hostPauseFolder(base.runtimeDir)),
    ...createForgeReaders(base.repo, commands, source),
    readRun: (task, batch) => readRunOnThisHost(task, batch),
    readCheckoutDigest: () => readCheckoutDigest(defaultTaskStartDeps.repoRoot() ?? process.cwd())
  }
}

/** The creation time of one comment of a task, as the tracker holds it. */
export function createCommentTimeReader(
  repo: BatchScope['repo'],
  source: TrackerSource = () => repositoryTracker(`${repo.owner}/${repo.repo}`)
): (issue: number, commentId: number) => Promise<string> {
  return async (issue, commentId) => {
    const comments = await (await source()).listComments(String(issue))
    const createdAt = comments.find((comment) => comment.ref === String(commentId))?.createdAt
    if (createdAt === undefined || Number.isNaN(Date.parse(createdAt)))
      throw new Error(`the tracker answered no creation time for comment ${commentId}`)
    return new Date(createdAt).toISOString()
  }
}

export function createDefaultBatchController(
  batch: BatchRecord,
  base: { runtimeDir: string; repo: BatchScope['repo'] },
  log: (line: string) => void,
  batchLogDelivery?: BatchLogDelivery,
  source?: BatchSourceDeps,
  releaseDriverLock?: BatchControllerDeps['releaseDriverLock'],
  everyPlan?: EveryPlanDeps
): BatchController {
  const mergeDeps = {
    ...defaultMergeStepDeps(base.repo),
    hostPause: () => readHostPause(hostPauseFolder(base.runtimeDir))
  }
  const tracker: TrackerSource = () => repositoryTracker(`${base.repo.owner}/${base.repo.repo}`)
  const chooseLaunch = createLaunchChooser(batch, (issue) => readTaskIssueSelection(issue, tracker))
  return createBatchController(batch, {
    ...defaultBatchReadDeps(base),
    readRulings: defaultReadRulings(base.repo),
    merge: (task, pullRequest) => {
      const named = inOwnPlan(batch, task)
      return stepMerge(mergeDeps, named.batch.tranche, named.task, pullRequest)
    },
    ...(everyPlan ? { everyPlan } : {}),
    chooseLaunch,
    startHandler: createBatchStartHandler(batch, undefined, undefined, chooseLaunch),
    readRateLimitReset: readGraphqlRateLimitReset,
    postIssueComment: (issue, marker, body) => postTaskComment(String(issue), marker, body, tracker),
    recordStart,
    readCommentCreatedAt: createCommentTimeReader(base.repo),
    askPerson: writePersonAsked,
    answerPerson: writePersonAnswered,
    log,
    batchLogDelivery,
    readBatchStartClaims: () => readStartClaims(base.runtimeDir),
    ...(releaseDriverLock ? { releaseDriverLock } : {}),
    ...(source ? { source } : {})
  })
}
