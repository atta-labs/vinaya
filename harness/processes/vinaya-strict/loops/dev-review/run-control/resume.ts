/**
 * The real handler behind the catalog's `task_resume` binding. It never
 * re-derives or re-consumes a decision itself: it reads the SAME durable
 * records the Engine's continuation already reads (the pause state, the
 * durable `EscalationRecord`, a `ResolutionRecord` if one already exists,
 * the driver lock), requires a CURRENT Principal ruling read fresh from where
 * this pause's own comment was posted (never a caller-supplied approval — no
 * free-text approved boolean, the Operator never creates a ruling), and — once
 * every check passes — launches the Engine's continuation through the pull
 * request (`resumeContinuation`). The actual
 * authenticated consumption (`resolveEscalation`) happens inside THAT
 * continuation, unchanged; this handler never calls it itself, so there is
 * no double-consumption risk between a peek here and the real write there.
 *
 * ONE pause is different, because no existing continuation covers it: the one
 * recorded before any pull request existed (`pr: null` — the before-any-push
 * escalation, whose comment the loop posts on the task Issue). Its ruling is
 * read from that Issue, by the same parser under the same principal allowlist
 * a pull-request ruling is read by. And the pull-request continuation cannot
 * continue it at all — it derives its task from a pull request's body — so for
 * that one case this handler consumes the ruling ITSELF, as that
 * escalation's own resolution through the same single-consumption
 * `resolveEscalation`, and then relaunches through `vinaya task run --issue
 * <n>`, the one continuation such a pause has. The consumption comes FIRST,
 * which is what makes a second resume of the same escalation a replay rather
 * than a second run; the price is that a launch failing after it needs a new
 * ruling to retry, and the refusal says so rather than leaving it to be
 * discovered.
 *
 * "No new worker": an idempotent, escalation-scoped claim (mirroring
 * `start.ts`'s own request-identity claim) and a driver-lock liveness check
 * both gate the launch, so the same paused escalation is never handed to two
 * concurrent continuations. "No retry loop": this handler attempts the
 * launch exactly once and returns — every round/retry decision after that is
 * the existing loop's own, never a second layer built here.
 *
 * O1: this call reports a failed start only for a continuation whose process
 * has EXITED before the run was confirmed — never for one that is merely
 * still coming up. It waits, bounded, for the same driver-lock observable
 * `task_start` confirms against (`start.ts`'s own header), on a shorter wait
 * than `task_start`'s own since `--resume` carries no preparation step of its
 * own to size the wait for; a continuation still alive when that wait ends is
 * reported `outcome: 'started'` exactly as a confirmed one is, and KEEPS its
 * claim, so a repeat call replays it rather than handing the same escalation
 * to a second continuation. Only an exited continuation is a failed start,
 * carrying its own captured stderr, and only then is the claim released so an
 * identical retry launches again.
 * O3: a claim old enough that its own launch must already have concluded,
 * naming a task the driver-lock gate just above already proved has no live
 * driver and whose own launched process is gone too, is superseded —
 * released and re-claimed — so this call launches again rather than replaying
 * `'already_resumed'` forever.
 */

import type { ChildProcess } from 'node:child_process'
import { closeSync, ftruncateSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  type ControlStoreDeps,
  defaultControlStoreDeps,
  readResolution
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  TaskResumeInputSchema,
  taskToolError,
  type TaskResumeResult,
  type TaskToolRef
} from '@harness/kernel/tools/catalog/task-tools'
import { type LaunchResult, launchDetached, waitForLiveDriver } from './detached-launch.js'
import { type HostPause, hostPauseRefusalText, readHostPause } from './host-pause.js'
import { liveRoomWait, type RoomRunWait, roomWaitRefusalText } from './run-wait.js'
import { readTaskHold, type TaskHold, taskHoldRefusalText } from './task-hold.js'
import { type AgentVendor, isAgentVendor } from '../dispatch/dispatch.js'
import {
  fetchIssueRulings,
  fetchNewestIssueRulingAuthor,
  fetchNewestIssueRulingOrdinal,
  fetchNewestRulingAuthor,
  fetchNewestRulingOrdinal,
  fetchRulingKind,
  fetchRulingOrdinalsAround,
  fetchRulings
} from '../driver/developer-dispatch.js'
import {
  answersPause,
  escalationIdOfPause,
  escalationPrOf,
  isDriverPidAlive,
  missingEscalationNextStep,
  readDriverLock,
  readEscalationRecord,
  noPushResumeCommandFor,
  readPauseState,
  reraiseSpentEscalation,
  ReplayedResolutionError,
  resolutionPredatesPause,
  type ResolveEscalation,
  resolveEscalation,
  rulingAuthenticatesResume,
  rulingBaselineOfPause,
  StaleEscalationError,
  WrongTargetResolutionError
} from '../driver/pause-resume.js'
import { runtimeDir } from '../driver/reviewer-dispatch.js'
import { engineContinuationArgv, removedRunnerRefusal } from './task-run-engine.js'
import { newestPublishedRound } from './task-status.js'
import { widenSurfaceContinuationFor } from './task-run.js'
import { ensureRunDir, runPath, runtimeDirForThisRepo, tasksExecutionRoot } from '@harness/kernel/run-paths.js'
import { taskFromEscalationId } from '../driver/pause-resume.js'
import { type CommandRecord, type RecordScope, writeCommand } from '@harness/kernel/log/outside-log.js'
import type { TaskToolCallResult } from './handlers.js'
import { resolveIssueForRef } from './handlers.js'
import { readEscalationPacket } from './read.js'
import type { CallerContext } from '@harness/workflow/integration/server.js'

function ok<T>(result: T): TaskToolCallResult<T> {
  return { ok: true, result }
}

function fail<T>(error: ReturnType<typeof taskToolError>): TaskToolCallResult<T> {
  return { ok: false, error }
}

// --- idempotent launch claim, keyed by escalation identity ------------------

/** The durable claim one `task_resume` request writes before it launches — keyed by `escalationId`, so the SAME paused escalation is never handed to two continuations, no matter how many times a caller (or a genuine retry) asks. */
export type ResumeRecord = {
  escalationId: string
  caller: string
  /** `null` for a pause recorded before any pull request existed. */
  pr: number | null
  startedAt: string
  /** The pid of the continuation this claim's own launch spawned, recorded once that launch is known alive — the one liveness signal that exists before its driver lock does, so a continuation still coming up is never mistaken for a dead claim and superseded (`start.ts`'s own `StartRecord.pid`). */
  pid?: number
}

export type ResumeClaimStore = {
  claim: (record: ResumeRecord) => { claimed: boolean; record: ResumeRecord }
  /** Rewrites a record this caller already claimed — how a launch's own child pid joins the claim it was launched under. Never creates a claim. */
  update: (record: ResumeRecord) => void
  release: (escalationId: string) => void
}

/**
 * The durable resume claim, in the task folder of the escalation it
 * resolves: `.../<task>/control/resume-claim-<escalationId>.json`. A
 * resolution is a control-plane record, so it sits beside the escalation
 * record it answers rather than in a flat machine-wide directory where one
 * task's claim sat next to every other task's.
 *
 * An id that carries no task falls back to the unscoped folder — the same
 * folder the scope grammar already reserves for a run file with no
 * resolvable task, never a directory of this module's own.
 */
function resumeRecordPath(escalationId: string): string {
  const task = taskFromEscalationId(escalationId)
  return runPath(runtimeDirForThisRepo(), task ?? 'unscoped', {
    area: 'control',
    file: `resume-claim-${escalationId}.json`
  })
}

export const defaultResumeClaimStore: ResumeClaimStore = {
  claim(record) {
    const path = resumeRecordPath(record.escalationId)
    try {
      ensureRunDir(dirname(path), runtimeDirForThisRepo())
      writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
      return { claimed: true, record }
    } catch {
      try {
        const existing = JSON.parse(readFileSync(path, 'utf8')) as ResumeRecord
        return { claimed: false, record: existing }
      } catch {
        return { claimed: false, record }
      }
    }
  },
  update(record) {
    const path = resumeRecordPath(record.escalationId)
    try {
      // `r+` writes only an EXISTING file: an update never conjures a claim
      // nobody holds, and never undoes a release that raced it.
      const fd = openSync(path, 'r+')
      try {
        const body = `${JSON.stringify(record, null, 2)}\n`
        writeFileSync(fd, body)
        ftruncateSync(fd, Buffer.byteLength(body))
      } finally {
        closeSync(fd)
      }
    } catch {
      // Best-effort — a pid that fails to land only costs the supersede path
      // its extra liveness signal, it never starts a continuation twice.
    }
  },
  release(escalationId) {
    try {
      rmSync(resumeRecordPath(escalationId), { force: true })
    } catch {
      // ignore — a stale record only ever refuses a retry, never starts twice.
    }
  }
}

// --- O3: a claim old enough that its own launch must have concluded --------

/**
 * `defaultResumeLaunch`'s own bounded confirm-wait, below, plus a margin —
 * shorter than `task_start`'s own (`start.ts`'s `START_STALE_CLAIM_GRACE_MS`),
 * since `--resume` carries no preparation step to size a longer wait for.
 * A record still younger than this can only be one call's own launch still
 * in flight — its driver lock may simply not have been written yet, and it
 * is not thereby dead (Traps to avoid: idempotency against a live run is the
 * point).
 */
export const RESUME_CONFIRM_TIMEOUT_MS = 10_000
const RESUME_CONFIRM_POLL_MS = 250
export const RESUME_STALE_CLAIM_GRACE_MS = RESUME_CONFIRM_TIMEOUT_MS + 10_000

function claimIsStale(record: ResumeRecord, now: () => string): boolean {
  const startedAt = Date.parse(record.startedAt)
  const current = Date.parse(now())
  return Number.isFinite(startedAt) && Number.isFinite(current) && current - startedAt > RESUME_STALE_CLAIM_GRACE_MS
}

// --- default detached launcher (the existing continuation), confirmed on the driver lock ------------------

export type { LaunchResult }

/**
 * The continuation a resume launches: the Engine runner, through the task's pull request or else its checkpoint.
 */
export function resumeContinuation(target: {
  pr: number | null
  agent: AgentVendor
  issue: number
  branch: string
  model?: string
  effort?: string
}): { command: string; argv: string[] } {
  return { command: 'bun', argv: engineContinuationArgv(target) }
}

/**
 * `root` defaults to the SAME resolution the run itself uses but is
 * overridable so a test can point the confirm-wait at a temporary tree;
 * `timeoutMs` likewise, so a fixture can drive a REAL continuation slower
 * than its own wait in a fraction of a second (`defaultTaskResumeDeps.launch`
 * overrides neither). `continuation` likewise lets a fixture stand a recording
 * script in for the Engine program while the spawn and the wait stay real.
 */
export function defaultResumeLaunch(
  target: { pr: number | null; agent: AgentVendor; issue: number; branch: string; model?: string; effort?: string },
  meta: { escalationId: string; caller: string },
  root: string = runtimeDir(),
  timeoutMs: number = RESUME_CONFIRM_TIMEOUT_MS,
  continuation: typeof resumeContinuation = resumeContinuation
): Promise<LaunchResult> {
  const stderrPath = runPath(root, target.issue, {
    area: 'output',
    file: `task-resume-${meta.escalationId}.stderr.log`
  })
  ensureRunDir(dirname(stderrPath), root)
  const stderrFd = openSync(stderrPath, 'a')
  // The Engine continues through the pull request when there is one, else the task's checkpoint; the agent, model
  // and effort the paused run was dispatched under travel with it.
  const { command, argv } = continuation(target)
  let child: ChildProcess
  try {
    child = launchDetached(command, argv, ['ignore', 'ignore', stderrFd])
  } finally {
    // Spawn dup's the fd into the child; our own copy is safe to close
    // immediately, whether spawn succeeded or threw synchronously.
    closeSync(stderrFd)
  }
  return waitForLiveDriver(child, root, target.issue, stderrPath, timeoutMs, RESUME_CONFIRM_POLL_MS)
}

// --- deps ---------------------------------------------------------------------

export type TaskResumeDeps = {
  /** The pause of this computer, read before a ruling is used up. */
  hostPause?: () => HostPause | null
  /** The blocked label of the task's Issue, read before a ruling is used up. */
  taskHold?: (issue: number) => TaskHold | null | Promise<TaskHold | null>
  /** The task's start that waits for room, which refuses a resume before a ruling is used up. */
  waitingStart?: (root: string, issue: number) => RoomRunWait | null
  runtimeDir: () => string
  resolveIssueForRef: (ref: TaskToolRef) => number | null | Promise<number | null>
  fetchRulings: (pr: number) => string[]
  fetchNewestRulingAuthor: (pr: number) => string | null
  fetchNewestRulingOrdinal: (pr: number) => number
  /** The Issue-target ruling readers, for a pause recorded before any pull request existed — whose ruling is on the task Issue, where that pause's own comment was posted. Same parser, same principal allowlist as their pull-request siblings above (`developer-dispatch.ts`'s own `fetchIssueRulings`). */
  fetchIssueRulings: (issue: number) => string[] | Promise<string[]>
  fetchNewestIssueRulingAuthor: (issue: number) => string | null | Promise<string | null>
  fetchNewestIssueRulingOrdinal: (issue: number) => number | Promise<number>
  /** The kind of the one Principal ruling an identity (`<pr>-<k>` or `issue-<n>-<k>`) names; `null` or a throw refuses the resume, as a `cancel` does. Absent, the forge's own (`fetchRulingKind`). */
  fetchRulingKind?: (id: string) => Awaited<ReturnType<typeof fetchRulingKind>> | ReturnType<typeof fetchRulingKind>
  /** The ruling ordinals around a pause's start, read for a pause with no record of its own; absent, the forge's own. */
  fetchRulingOrdinalsAround?: typeof fetchRulingOrdinalsAround
  /**
   * O4: the single-consumption resolution write — used ONLY on the
   * no-pull-request path, where no pull-request continuation
   * exists to perform it (see this file's header). Every other path still
   * leaves the consumption entirely to that continuation, so there is still no
   * double-consumption anywhere.
   */
  resolveEscalation: ResolveEscalation
  store: ResumeClaimStore
  /** Is this pid still running? Asked of the pid a claim's own launch recorded — the one liveness signal that exists before a driver lock does. */
  isPidAlive: (pid: number) => boolean
  /**
   * Starts the continuation detached and resolves once its own driver lock
   * confirms it alive, or it exits/errors first, or the bounded wait ends with
   * the process still alive (O1) — see this file's own header.
   */
  launch: (
    target: { pr: number | null; agent: AgentVendor; issue: number; branch: string; model?: string; effort?: string },
    meta: { escalationId: string; caller: string }
  ) => Promise<LaunchResult>
  now: () => string
  /** Writes this handler's command record through the run's Log handle — injectable so a fixture can capture it without writing the machine's own local copy. */
  record: (record: CommandRecord, scope: RecordScope) => void
}

export const defaultTaskResumeDeps: TaskResumeDeps = {
  hostPause: () => readHostPause(),
  taskHold: (issue) => readTaskHold(issue),
  waitingStart: (root, issue) => liveRoomWait(root, issue),
  runtimeDir,
  resolveIssueForRef,
  fetchRulings,
  fetchNewestRulingAuthor,
  fetchNewestRulingOrdinal,
  fetchIssueRulings,
  fetchNewestIssueRulingAuthor,
  fetchNewestIssueRulingOrdinal,
  fetchRulingKind,
  fetchRulingOrdinalsAround,
  resolveEscalation,
  store: defaultResumeClaimStore,
  isPidAlive: isDriverPidAlive,
  launch: defaultResumeLaunch,
  now: () => new Date().toISOString(),
  record: writeCommand
}

/**
 * One `log.command.completed` record for `task_resume`. The record names the
 * task this handler is acting on — not whatever task the shared,
 * multi-tenant `vinaya task-tools serve` MCP server's ambient environment
 * happened to carry — by handing that task to the writer as its scope, so the
 * record is filed under it and the server's own environment is never touched.
 */
function emitOperationEvent(
  record: (record: CommandRecord, scope: RecordScope) => void,
  task: number,
  target: string,
  result: CommandRecord['result'],
  errorClass: string | null
): void {
  try {
    record(
      {
        action: 'task_resume',
        target,
        result,
        ...(errorClass === null ? {} : { errorType: errorClass })
      },
      { task }
    )
  } catch {
    // A record that cannot be written never changes what the handler answers.
  }
}

// --- the handler ---------------------------------------------------------------

export function createTaskResumeHandler(
  deps: TaskResumeDeps = defaultTaskResumeDeps
): (input: unknown, ctx: CallerContext) => Promise<TaskToolCallResult<TaskResumeResult>> {
  return async (input, ctx) => {
    const parsed = TaskResumeInputSchema.safeParse(input)
    if (!parsed.success) {
      return fail(taskToolError('validation', parsed.error.issues[0]?.message ?? 'invalid input'))
    }

    if (!ctx.caller) {
      return fail(
        taskToolError(
          'authority',
          'task_resume requires an authenticated caller from the invocation context; none was present.'
        )
      )
    }
    const caller = ctx.caller

    // Read before anything else: a paused computer launches no continuation and uses up no ruling.
    const pause = deps.hostPause?.() ?? null
    if (pause !== null) {
      return fail(taskToolError('precondition', `task_resume: ${hostPauseRefusalText(pause)}`))
    }

    const issue = await deps.resolveIssueForRef(parsed.data.task)
    if (issue === null) {
      return fail(taskToolError('precondition', 'no open task matches this reference'))
    }
    const blocked = (await deps.taskHold?.(issue)) ?? null
    if (blocked !== null) {
      const kind = blocked.kind === 'held' ? 'precondition' : 'infrastructure'
      return fail(taskToolError(kind, `task_resume: ${taskHoldRefusalText(issue, blocked)}`))
    }
    const target = `task:${issue}`

    const root = deps.runtimeDir()
    const waiting = deps.waitingStart?.(root, issue) ?? null
    if (waiting !== null) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(taskToolError('precondition', `task_resume: ${roomWaitRefusalText(issue, waiting)}`))
    }
    // A task its record says ran on the removed runner cannot be continued: refused before anything is read or
    // consumed, and the record is left as it is.
    const removed = removedRunnerRefusal(issue, root)
    if (removed !== null) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(taskToolError('precondition', removed))
    }
    // The SAME control-store-root-from-outbox-root derivation `read.ts`'s own
    // `readEscalationPacket` uses internally — never the real global default,
    // so a fixture's injected `runtimeDir` fully isolates both reads.
    const controlStoreDeps: ControlStoreDeps = defaultControlStoreDeps(() => tasksExecutionRoot(root))
    const packet = readEscalationPacket(root, issue)
    if (packet === null) {
      // O2: a run that published its verdicts and holds no pause is a
      // finished run, not a broken one — name the round it published at (the
      // same shared reader `task_status`/`deriveLoopState` derive `published`
      // from) rather than the generic "no paused run" refusal an Operator
      // reading it would mistake for a task that never ran.
      const published = newestPublishedRound(root, issue)
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(
        taskToolError(
          'precondition',
          published !== null
            ? `task ${issue}'s run already published at round ${published} and holds no pause — nothing to resume`
            : `task ${issue} has no paused run recorded — nothing to resume`
        )
      )
    }
    if (packet.inputs === null) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(taskToolError('precondition', `task ${issue}'s pause record carries no round inputs to resume from`))
    }
    if (packet.freshness === 'stale') {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(
        taskToolError('precondition', `task ${issue}'s pause has already been superseded by a published round`)
      )
    }

    // O4: `null` is a RESUMABLE pause, not an unresumable one — the run paused
    // before any pull request existed (the before-any-push escalation), so its
    // ruling is on the task Issue and its continuation is `vinaya task run`.
    // This used to refuse outright, and before the pause record could say "no
    // pull request" at all it did worse: the `-1` sentinel read as a real
    // number and reached `gh pr view -1`.
    const pr = packet.inputs.prNumber
    const held = readPauseState(root, issue)
    if (held === null) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(taskToolError('precondition', `task ${issue} has no paused run recorded — nothing to resume`))
    }
    // A pause recorded before any pull request existed and bound to the one
    // opened since still answers as a no-pull-request pause: its escalation
    // names none, its ruling is on the task Issue, and `task run` — which
    // routes to the bound pull request — is its continuation.
    const escalationPr = escalationPrOf(held)
    /** Where this pause's own comment was posted, and so where its ruling is read from. */
    const rulingSource = escalationPr === null ? `Issue ${issue}` : `PR ${escalationPr}`
    let escalationId = escalationIdOfPause(held)

    const resolutionRead = readResolution(controlStoreDeps, issue, escalationId)
    const recordedResolution = resolutionRead.status === 'ok' ? resolutionRead.value : null
    const heldEscalation =
      recordedResolution === null ? null : readEscalationRecord(issue, escalationId, controlStoreDeps)
    // A decision consumed before the held pause was raised again is spent for an earlier pause: it refuses nothing
    // here, and a ruling newer than the pause moves the pause onto a fresh escalation below.
    const spentBeforePause =
      recordedResolution !== null &&
      (!answersPause(held, recordedResolution) ||
        (heldEscalation !== null && resolutionPredatesPause(heldEscalation, recordedResolution)))
    const existingResolution = spentBeforePause ? null : recordedResolution
    if (existingResolution) {
      if (existingResolution.decision === 'cancel') {
        emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
        return fail(
          taskToolError(
            'precondition',
            `task ${issue}'s escalation '${escalationId}' was already resolved as 'cancel', not 'resume'`
          )
        )
      }
      if (escalationPr === null) {
        // O4: on this path THIS handler is what consumed the ruling (there is
        // no pull-request continuation to do it), so an existing
        // `'resume'` resolution means this exact escalation's decision is
        // already spent. Launching again off it would be a replay — refused, in
        // `resolveEscalation`'s own single-consumption terms. A pause WITH a
        // pull request still reports the truthful `'already_resumed'` below:
        // there the consumption belongs to the continuation, and a repeat call
        // is an idempotent replay of a launch that really happened.
        //
        // What the refusal must NOT say is that a new ruling lifts it. It
        // does not: this gate fires before any ruling is read, and
        // `resolveEscalation` refuses the same `escalationId` forever after
        // (`consumeResolutionOnce`) no matter how many rulings land. An
        // identical pause raised again even reuses the same id
        // (`sameEscalationInstance` matches on round/head/branch/pr/reason/
        // detail) — except that a pause raised again after this decision was
        // consumed takes a fresh id, so this tool is done with THIS escalation
        // only. The continuation that IS still available is the command itself, which is
        // why the message names it rather than an action that cannot work.
        emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
        return fail(
          taskToolError(
            'precondition',
            `task ${issue}'s escalation '${escalationId}' already has a consumed 'resume' resolution (by ${existingResolution.authenticatedBy}, from ${existingResolution.authenticatedFrom}) — replay refused. This escalation's decision is spent for good: no later ruling reopens it. Continue the task by running \`${noPushResumeCommandFor(issue, held.branch, held.agent, held.model, held.effort)}\` directly, and the run's next pause will carry the next decision.`
          )
        )
      }
      emitOperationEvent(deps.record, issue, target, 'ok', null)
      return ok({
        task: issue,
        pr,
        escalationId,
        outcome: 'already_resumed',
        authenticatedBy: existingResolution.authenticatedBy,
        authenticatedFrom: existingResolution.authenticatedFrom
      })
    }

    // A pre-pull-request escalation whose Developer asked for `widen_surface`
    // is the Planner's to continue, under the Principal-Operator contract: the
    // continuation changes the task's Surface, which this tool never does. It
    // refuses with the one command that does, rather than relaunching the
    // Developer onto the same narrow brief.
    const widenSurface = escalationPr === null ? widenSurfaceContinuationFor(root, held) : null
    if (widenSurface !== null) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'authority')
      return fail(
        taskToolError(
          'authority',
          `task ${issue}'s escalation '${escalationId}' asks for \`widen_surface\` — widening a Surface is the Planner's act, not the Operator's, so task_resume does not continue it. The Planner continues it with \`${widenSurface}\`.`
        )
      )
    }

    const escalation = readEscalationRecord(issue, escalationId, controlStoreDeps)
    if (escalation === null) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(
        taskToolError(
          'precondition',
          `task ${issue}'s escalation '${escalationId}' has no durable record — cannot authenticate a resume through this tool. ${missingEscalationNextStep(held, undefined, root)}`
        )
      )
    }
    if (escalation.pr !== escalationPr) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(
        taskToolError(
          'precondition',
          `task ${issue}'s escalation '${escalationId}' names PR ${escalation.pr ?? '(none)'}, not PR ${escalationPr ?? '(none)'}`
        )
      )
    }

    const lock = readDriverLock(root, issue)
    if (lock && isDriverPidAlive(lock.pid)) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(
        taskToolError(
          'precondition',
          `task ${issue} already has a driver running (pid ${lock.pid}) — refusing to start a second worker`
        )
      )
    }

    // Unlike the Engine's own unattended retry of a fresh `'infrastructure'`
    // pause, the Operator's tool always requires a
    // real, freshly-read Principal ruling — reconnecting the conversation
    // (or calling this tool at all) never implies resume authorization
    // (Traps to avoid). A driver hitting an infrastructure hiccup still
    // retries on its own; this is a deliberately narrower, more conservative gate for the Operator path.
    //
    // `rulings.length > 0` alone only
    // proves SOME principal ruling exists on this PR at some point in its
    // history — never that it says anything about THIS escalation. A ruling
    // left over from an earlier, already-addressed round would satisfy that
    // check forever after, letting a stale approval authenticate a resume it
    // never spoke to. `escalation.rulingOrdinal` is the ruling ordinal this
    // pause was ALREADY raised under (the same "input version a round was
    // judged against" `ManifestRecord`/`compareManifest` bind a verdict to);
    // a ruling that authorizes resuming THIS pause must postdate that — its
    // ordinal must have moved, exactly the inequality `compareManifest`'s own
    // `binding.rulingOrdinal` already checks for "a new ruling landed."
    const rulings = escalationPr === null ? await deps.fetchIssueRulings(issue) : deps.fetchRulings(escalationPr)
    const newestRulingOrdinal =
      escalationPr === null
        ? await deps.fetchNewestIssueRulingOrdinal(issue)
        : deps.fetchNewestRulingOrdinal(escalationPr)
    const baseline = await rulingBaselineOfPause(
      held,
      escalation.rulingOrdinal,
      deps.fetchRulingOrdinalsAround ?? fetchRulingOrdinalsAround
    )
    if (!rulingAuthenticatesResume(rulings.length, newestRulingOrdinal, baseline)) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'authority')
      return fail(
        taskToolError(
          'authority',
          rulings.length === 0
            ? `${rulingSource} carries no Principal ruling comment yet — nothing authenticates this resume`
            : `${rulingSource}'s newest ruling (ordinal ${newestRulingOrdinal}) is no newer than the ruling this escalation was already raised under (ordinal ${baseline}) — nothing new authenticates resuming this pause`
        )
      )
    }
    // `issue-<n>-<ordinal>` names WHERE an Issue-read decision came from, the
    // same form `cancelPausedTask` records for its own no-pull-request
    // cancel — never a pull-request number the run does not have.
    const authenticatedFrom =
      escalationPr === null ? `issue-${issue}-${newestRulingOrdinal}` : `${escalationPr}-${newestRulingOrdinal}`

    // A `cancel` ruling never authorizes a resume, and neither does a ruling whose kind cannot be read. Refused
    // before anything is written.
    let kind: Awaited<ReturnType<typeof fetchRulingKind>>
    let unread = ''
    try {
      kind = await (deps.fetchRulingKind ?? fetchRulingKind)(authenticatedFrom)
    } catch (error) {
      kind = null
      unread = ` (${error instanceof Error ? error.message : String(error)})`
    }
    if (kind === null) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'infrastructure')
      return fail(
        taskToolError(
          'infrastructure',
          `task_resume: the kind of ${rulingSource}'s newest ruling (${authenticatedFrom}) cannot be read${unread}, so task ${issue} is not resumed and no decision is recorded — retry once it can be read`
        )
      )
    }
    if (kind === 'cancel') {
      emitOperationEvent(deps.record, issue, target, 'refused', 'authority')
      return fail(
        taskToolError(
          'authority',
          `task_resume: task ${issue} was cancelled — ${rulingSource}'s newest ruling (${authenticatedFrom}) is of the kind \`cancel\`; nothing is started and no decision is recorded`
        )
      )
    }
    const authenticatedBy =
      (escalationPr === null
        ? await deps.fetchNewestIssueRulingAuthor(issue)
        : deps.fetchNewestRulingAuthor(escalationPr)) ?? 'unknown-principal'

    if (spentBeforePause) {
      try {
        escalationId = reraiseSpentEscalation(root, held, escalationId, controlStoreDeps, baseline) ?? escalationId
      } catch (err) {
        emitOperationEvent(deps.record, issue, target, 'error', 'infrastructure')
        return fail(
          taskToolError(
            'infrastructure',
            `task_resume could not re-raise task ${issue}'s spent escalation: ${(err as Error).message}`
          )
        )
      }
    }
    // Agent and model are one pair, read from one record. A switch rewrites the
    // held pause record's agent and model together and leaves the escalation
    // record alone, so the pause record is authoritative when it names a known
    // agent. Otherwise the agent comes from the escalation record, and the
    // pause record's model (recorded for some other agent) is not passed.
    const heldAgent = held.agent && isAgentVendor(held.agent) ? held.agent : null
    const agent: AgentVendor =
      heldAgent ?? (escalation.agent && isAgentVendor(escalation.agent) ? escalation.agent : 'claude')
    const model = heldAgent !== null ? held.model : undefined

    const buildRecord = (): ResumeRecord => ({ escalationId, caller: caller.id, pr, startedAt: deps.now() })
    let claim = deps.store.claim(buildRecord())

    // O3: a claim old enough that its own launch must already have
    // concluded, naming a task the driver-lock gate above already proved
    // has no live driver, is dead — superseded rather than replayed as
    // `'already_resumed'` forever. A claim still within its own confirm
    // window is left alone: it may simply not have written its driver lock
    // yet, and the gate above already refused the genuinely-alive case.
    if (!claim.claimed && claimIsStale(claim.record, deps.now)) {
      // The process that claim's own launch spawned, asked on its own: a
      // continuation still coming up has no driver lock yet and a live pid
      // saying so, and superseding it would hand one escalation to a second
      // continuation (O2).
      const launchedPid = claim.record.pid
      if (launchedPid === undefined || !deps.isPidAlive(launchedPid)) {
        deps.store.release(claim.record.escalationId)
        claim = deps.store.claim(buildRecord())
      }
    }

    if (!claim.claimed) {
      emitOperationEvent(deps.record, issue, target, 'ok', null)
      return ok({ task: issue, pr, escalationId, outcome: 'already_resumed', authenticatedBy, authenticatedFrom })
    }

    // O4, and ONLY for a pause with no pull request: consume the ruling as this
    // escalation's own resolution BEFORE launching. The pull-request
    // continuation performs this consumption itself on every other path — but
    // it derives its task from a pull request's body, so it has no entry
    // here, and without this step nothing would ever record that this pause's
    // ruling was spent. Consumed FIRST, never after the launch: the durable
    // resolution is what makes a second resume of the same escalation a replay
    // rather than a second run of the same task. The cost is stated in the
    // failure message below — a launch that then fails needs a NEW ruling to
    // retry, because this one is already consumed. Written through the SAME
    // fixture-testable control store every other read in this handler uses.
    if (escalationPr === null) {
      try {
        await deps.resolveEscalation(
          issue,
          escalationId,
          null,
          'resume',
          authenticatedBy,
          authenticatedFrom,
          controlStoreDeps
        )
      } catch (err) {
        deps.store.release(escalationId)
        if (
          err instanceof ReplayedResolutionError ||
          err instanceof StaleEscalationError ||
          err instanceof WrongTargetResolutionError
        ) {
          emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
          return fail(taskToolError('precondition', err.message))
        }
        emitOperationEvent(deps.record, issue, target, 'error', 'infrastructure')
        return fail(
          taskToolError(
            'infrastructure',
            `task_resume could not consume the ruling as task ${issue}'s resolution: ${(err as Error).message}`
          )
        )
      }
    }

    let outcome: LaunchResult
    try {
      // `model` travels with the launch, not only with the printed command: the
      // paused run was dispatched under a specific model, and relaunching
      // without it silently re-resolved one from the Issue's own agent-class
      // mapping instead. It also made the single-builder claim false for one
      // flag — the comment and `permittedNextActions` both rendered `--model`
      // while the spawned argv dropped it.
      outcome = await deps.launch(
        {
          pr: escalationPr,
          agent,
          issue,
          branch: held.branch,
          ...(model ? { model } : {}),
          ...(held.effort ? { effort: held.effort } : {})
        },
        { escalationId, caller: caller.id }
      )
    } catch (err) {
      deps.store.release(escalationId)
      emitOperationEvent(deps.record, issue, target, 'error', 'infrastructure')
      return fail(taskToolError('infrastructure', `task_resume could not launch the run: ${(err as Error).message}`))
    }
    if (outcome.status === 'exited') {
      // The ONLY failed start: the launched process is gone. Release the claim
      // so an identical retry, once the underlying problem is fixed, launches
      // again instead of replaying a start that never happened. A wait that
      // merely ran out never reaches here — the continuation is alive.
      deps.store.release(escalationId)
      emitOperationEvent(deps.record, issue, target, 'error', 'infrastructure')
      return fail(
        taskToolError(
          'infrastructure',
          escalationPr === null
            ? `task_resume: task ${issue} did not confirm alive: ${outcome.error.message}. Its ruling was already consumed as this escalation's resolution and no later ruling reopens that escalation, so this tool cannot retry it — run \`${noPushResumeCommandFor(issue, held.branch, held.agent, held.model, held.effort)}\` directly once the cause is fixed.`
            : `task_resume: task ${issue} (PR ${pr}) did not confirm alive: ${outcome.error.message}`,
          outcome.error.message
        )
      )
    }

    // Alive — confirmed, or still starting. Either way the claim STAYS, and
    // the launched pid joins it so a later call can re-check liveness against
    // the process itself while its driver lock is still unwritten.
    if (outcome.pid !== null) deps.store.update({ ...claim.record, pid: outcome.pid })

    emitOperationEvent(deps.record, issue, target, 'ok', null)
    return ok({ task: issue, pr, escalationId, outcome: 'started', authenticatedBy, authenticatedFrom })
  }
}

/** The default `task_resume` handler the server binds. */
export const defaultTaskResumeHandler = createTaskResumeHandler()
