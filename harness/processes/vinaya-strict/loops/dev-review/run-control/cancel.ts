/**
 * The real handler behind the catalog's `task_cancel` binding. It delegates
 * the entire authenticated consumption to `cancelPausedTask`
 * (`dev-review-loop/cancel.ts`), the one function that cancels a paused
 * task: authentication from a fresh Principal
 * ruling read off the run's own PR — or, for a pause recorded before any pull
 * request existed, off the task Issue where that pause's own comment was
 * posted and where the only ruling answering it can be (same parser, same
 * principal allowlist; an Issue comment never authenticates a cancel on
 * easier terms than a pull-request one) — `resolveEscalation`'s wrong-target/
 * stale/replayed refusals, in-flight-role termination, and fencing every
 * still-`'started'` effect as `'uncertain'`. This handler's own job is
 * translating that into the catalog's typed result: resolving the caller's
 * `TaskToolRef` to a PR, classifying the outcome as `'confirmed'`,
 * `'pending'` (the run's own driver was on a different host, so THIS call
 * cannot itself confirm the process stopped) or `'uncertain'` (an effect
 * could not be confirmed and was fenced instead), and reporting the same
 * truthful outcome again — never an error — when a repeat call finds the
 * escalation already cancelled.
 */

import { hostname as osHostname } from 'node:os'
import {
  type ControlStoreDeps,
  defaultControlStoreDeps,
  readResolution
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  TaskCancelInputSchema,
  type TaskCancelOutcome,
  type TaskCancelResult,
  taskToolError,
  type TaskToolRef
} from '@harness/kernel/tools/catalog/task-tools'
import { type AgentVendor, isAgentVendor } from '../dispatch/dispatch.js'
import { cancelPausedTask, type CancelInput, type CancelResult } from '../driver/cancel.js'
import { runtimeDir } from '../driver/reviewer-dispatch.js'
import { tasksExecutionRoot } from '@harness/kernel/run-paths.js'
import {
  CodeHostBudgetsSpentError,
  fetchIssueRulings,
  fetchNewestIssueRulingOrdinal,
  fetchNewestRulingOrdinal,
  fetchRulingOrdinalsAround,
  fetchRulings
} from '../driver/developer-dispatch.js'
import { appendRoleLine, loopLogPathFor } from '@harness/kernel/log/client/loop-log.js'
import {
  answersPause,
  escalationIdFor,
  escalationIdOfPause,
  escalationPrOf,
  isDriverPidAlive,
  missingEscalationNextStep,
  readDriverLock,
  readEscalationRecord,
  readPauseState,
  reraiseSpentEscalation,
  rulingBaselineOfPause,
  ReplayedResolutionError,
  resolutionPredatesPause,
  StaleEscalationError,
  WrongTargetResolutionError
} from '../driver/pause-resume.js'
import { type CommandRecord, type RecordScope, writeCommand } from '@harness/kernel/log/outside-log.js'
import { type RecordedRunner, readTaskRunner } from './task-run-engine.js'
import { resolveIssueForRef, type TaskToolCallResult } from './handlers.js'
import { readEscalationPacket } from './read.js'
import type { CallerContext } from '@harness/workflow/integration/server.js'

function ok<T>(result: T): TaskToolCallResult<T> {
  return { ok: true, result }
}

function fail<T>(error: ReturnType<typeof taskToolError>): TaskToolCallResult<T> {
  return { ok: false, error }
}

export type TaskCancelDeps = {
  runtimeDir: () => string
  resolveIssueForRef: (ref: TaskToolRef) => number | null | Promise<number | null>
  fetchRulings: (pr: number) => string[]
  fetchNewestRulingOrdinal: (pr: number) => number
  /** The Issue-target ruling readers, for a pause recorded before any pull request existed — whose ruling was posted on the task Issue, the only place it could be. Same parser, same principal allowlist as their pull-request siblings above (`developer-dispatch.ts`'s own `fetchIssueRulings`). */
  fetchIssueRulings: (issue: number) => string[] | Promise<string[]>
  fetchNewestIssueRulingOrdinal: (issue: number) => number | Promise<number>
  /** The ruling ordinals around a pause's start, read for a pause with no record of its own; absent, the forge's own. */
  fetchRulingOrdinalsAround?: typeof fetchRulingOrdinalsAround
  cancelPausedTask: (input: CancelInput) => Promise<CancelResult>
  hostname: () => string
  /** Writes this handler's command record through the run's Log handle — injectable so a fixture can capture it without writing the machine's own local copy. */
  record: (record: CommandRecord, scope: RecordScope) => void
  /** The runner the task's run belongs to (`readTaskRunner`); absent, the Engine. */
  runner?: (task: number, root: string) => RecordedRunner
  isPidAlive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
  /** How long a live Engine run gets to see the cancel in its ruling watch and end. */
  engineStopTimeoutMs?: number
}

/** One Engine ruling-watch poll and a grace period: the bound for a live Engine run to see a cancel and end. */
export const ENGINE_STOP_TIMEOUT_MS = 45_000
const ENGINE_STOP_POLL_MS = 100

export const defaultTaskCancelDeps: TaskCancelDeps = {
  runtimeDir,
  resolveIssueForRef,
  fetchRulings,
  fetchNewestRulingOrdinal,
  fetchIssueRulings,
  fetchNewestIssueRulingOrdinal,
  fetchRulingOrdinalsAround,
  cancelPausedTask: (input) => cancelPausedTask(input),
  hostname: osHostname,
  record: writeCommand,
  runner: readTaskRunner,
  isPidAlive: isDriverPidAlive,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Waits, bounded, for a live Engine run to end once the shared cancel has resolved its pause: the run's own ruling
 * watch reads the cancel, halts, ends its agents and releases the driver lock. Nothing here signals a process, so a
 * pid the system reused since the lock was written is never touched. True once that lock is gone or replaced.
 */
async function awaitEngineStop(
  deps: TaskCancelDeps,
  task: number,
  root: string,
  held: { pid: number; startedAt: string }
): Promise<boolean> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const deadline = Date.now() + (deps.engineStopTimeoutMs ?? ENGINE_STOP_TIMEOUT_MS)
  for (;;) {
    const lock = readDriverLock(root, task)
    if (lock === null || lock.pid !== held.pid || lock.startedAt !== held.startedAt) return true
    if (Date.now() >= deadline) return false
    await sleep(ENGINE_STOP_POLL_MS)
  }
}

/**
 * One `log.command.completed` record for `task_cancel`. The record names the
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
        action: 'task_cancel',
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

export function createTaskCancelHandler(
  deps: TaskCancelDeps = defaultTaskCancelDeps
): (input: unknown, ctx: CallerContext) => Promise<TaskToolCallResult<TaskCancelResult>> {
  return async (input, ctx) => {
    const parsed = TaskCancelInputSchema.safeParse(input)
    if (!parsed.success) {
      return fail(taskToolError('validation', parsed.error.issues[0]?.message ?? 'invalid input'))
    }

    if (!ctx.caller) {
      return fail(
        taskToolError(
          'authority',
          'task_cancel requires an authenticated caller from the invocation context; none was present.'
        )
      )
    }

    const issue = await deps.resolveIssueForRef(parsed.data.task)
    if (issue === null) {
      return fail(taskToolError('precondition', 'no open task matches this reference'))
    }
    const target = `task:${issue}`

    const root = deps.runtimeDir()
    // Same control-store-root-from-outbox-root derivation `resume.ts` and
    // `read.ts`'s own `readEscalationPacket` use — never the real global
    // default, so a fixture's injected `runtimeDir` fully isolates every read.
    const controlStoreDeps: ControlStoreDeps = defaultControlStoreDeps(() => tasksExecutionRoot(root))
    const packet = readEscalationPacket(root, issue)
    if (packet === null || packet.inputs === null) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
      return fail(taskToolError('precondition', `task ${issue} has no paused run recorded — nothing to cancel`))
    }
    // `null` is a cancellable pause, not a missing one: the run paused before
    // any pull request existed, so its ruling is on the task Issue and the
    // cancel is addressed by task. This used to refuse here — and, before the
    // pause record could say "no pull request" at all, it did not even refuse:
    // it read the `-1` sentinel as a real number and shelled `gh pr view -1`.
    const pr = packet.inputs.prNumber
    const held = readPauseState(root, issue)
    // A pause bound to a pull request after it was raised keeps its ruling on
    // the task Issue and its escalation naming no pull request — so it is
    // read, and cancelled, as the no-pull-request pause it was raised as.
    const escalationPr = held ? escalationPrOf(held) : pr
    /** Where this pause's ruling was posted, and so where it is read from — the pull request when one exists, the task Issue when the pause predates one. */
    const rulingSource = escalationPr === null ? `Issue ${issue}` : `PR ${escalationPr}`
    let escalationId = held
      ? escalationIdOfPause(held)
      : escalationIdFor(issue, packet.inputs.round, packet.inputs.head)
    const peekedEscalation = readEscalationRecord(issue, escalationId, controlStoreDeps)
    // Read before any wait: a cancel recorded already makes this call a repeat of it, one that reaches the record
    // during this call's own reads makes this the refused one of two attempts at once.
    const earlier = readResolution(controlStoreDeps, issue, escalationId)
    const resolvedBeforeThisCall =
      earlier.status === 'ok' &&
      (held === null || answersPause(held, earlier.value)) &&
      !(peekedEscalation !== null && resolutionPredatesPause(peekedEscalation, earlier.value))

    // The same gate as `resume.ts`'s, for the same reason:
    // `rulings.length > 0` alone only proves SOME principal
    // ruling exists on this PR, ever — never that it authorizes cancelling
    // THIS pause. `peekedEscalation.rulingOrdinal` is the ruling ordinal this
    // pause was already raised under; a ruling that authorizes cancelling it
    // must postdate that, exactly the inequality `compareManifest`'s own
    // `binding.rulingOrdinal` uses for "a new ruling landed." When no durable
    // escalation record exists yet to compare against, this falls back to
    // the plain any-ruling check — `cancelPausedTask`'s own
    // `resolveEscalation` call below refuses that case on its own terms
    // (`StaleEscalationError`) regardless of what this gate decides.
    let rulings: string[]
    let newestRulingOrdinal: number
    let baseline: number | null = null
    try {
      rulings = escalationPr === null ? await deps.fetchIssueRulings(issue) : deps.fetchRulings(escalationPr)
      newestRulingOrdinal =
        escalationPr === null
          ? await deps.fetchNewestIssueRulingOrdinal(issue)
          : deps.fetchNewestRulingOrdinal(escalationPr)
      if (peekedEscalation !== null)
        baseline =
          held === null
            ? peekedEscalation.rulingOrdinal
            : await rulingBaselineOfPause(
                held,
                peekedEscalation.rulingOrdinal,
                deps.fetchRulingOrdinalsAround ?? fetchRulingOrdinalsAround
              )
    } catch (err) {
      // Both GitHub budgets refuse: the cancel says when to try again and writes nothing — it never waits for the reset.
      if (!(err instanceof CodeHostBudgetsSpentError)) throw err
      emitOperationEvent(deps.record, issue, target, 'refused', 'infrastructure')
      return fail(taskToolError('infrastructure', err.message))
    }
    if (rulings.length === 0 || (baseline !== null && newestRulingOrdinal <= baseline)) {
      emitOperationEvent(deps.record, issue, target, 'refused', 'authority')
      return fail(
        taskToolError(
          'authority',
          rulings.length === 0
            ? `${rulingSource} carries no Principal ruling comment yet — nothing authenticates this cancel`
            : `${rulingSource}'s newest ruling (ordinal ${newestRulingOrdinal}) is no newer than the ruling this escalation was already raised under (ordinal ${baseline}) — nothing new authenticates cancelling this pause`
        )
      )
    }

    const agent: AgentVendor =
      peekedEscalation?.agent && isAgentVendor(peekedEscalation.agent) ? peekedEscalation.agent : 'claude'

    appendRoleLine(loopLogPathFor(null, issue, root), 'operator', `task_cancel requested: ${parsed.data.reason}`)

    try {
      // The cancel resolves the held pause; a live Engine run then sees it and ends on its own.
      const engineLock =
        (deps.runner ?? (() => 'vinaya-engine'))(issue, root) === 'vinaya-engine' ? readDriverLock(root, issue) : null
      const liveEngine =
        engineLock !== null && (deps.isPidAlive ?? isDriverPidAlive)(engineLock.pid) ? engineLock : null
      // A held pause whose escalation was resolved before the pause was raised again carries a spent decision that says
      // nothing about this pause; the newer ruling above authenticates it. The cancel moves it onto a fresh escalation
      // only once its own ruling reads have answered, so a refused read leaves the pause as it was.
      const spent = earlier.status === 'ok' && !resolvedBeforeThisCall
      const move: Pick<CancelInput, 'moveSpentEscalation'> =
        spent && held !== null
          ? {
              moveSpentEscalation: (paused, id) => {
                try {
                  const moved = reraiseSpentEscalation(root, paused, id, controlStoreDeps, baseline ?? undefined)
                  escalationId = moved ?? escalationId
                  return moved
                } catch (err) {
                  throw new Error(
                    `task_cancel could not re-raise task ${issue}'s spent escalation: ${(err as Error).message}`,
                    { cause: err }
                  )
                }
              }
            }
          : {}
      const result = await deps.cancelPausedTask(
        escalationPr === null ? { cancelTask: issue, agent, ...move } : { cancelPr: escalationPr, agent, ...move }
      )
      const engineStopped = liveEngine === null ? true : await awaitEngineStop(deps, issue, root, liveEngine)
      const resolutionRead = readResolution(controlStoreDeps, issue, result.escalationId)
      const resolution = resolutionRead.status === 'ok' ? resolutionRead.value : null
      const outcome: TaskCancelOutcome =
        result.fencedEffectKeys.length > 0
          ? 'uncertain'
          : !engineStopped || (peekedEscalation && peekedEscalation.host !== deps.hostname())
            ? 'pending'
            : 'confirmed'
      emitOperationEvent(deps.record, issue, target, 'ok', null)
      return ok({
        task: issue,
        pr,
        escalationId: result.escalationId,
        outcome,
        authenticatedBy: resolution?.authenticatedBy ?? 'unknown-principal',
        authenticatedFrom:
          resolution?.authenticatedFrom ??
          (escalationPr === null ? `issue-${issue}-unknown` : `${escalationPr}-unknown`),
        fencedEffectKeys: result.fencedEffectKeys
      })
    } catch (err) {
      if (err instanceof ReplayedResolutionError) {
        const recordedMeanwhile =
          !resolvedBeforeThisCall && readResolution(controlStoreDeps, issue, escalationId).status === 'ok'
        if (err.existing?.decision === 'cancel' && recordedMeanwhile) {
          emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
          return fail(
            taskToolError(
              'precondition',
              `task ${issue}'s escalation '${escalationId}' was cancelled by another call while this one was under way — this attempt is refused, and the pause is cancelled.`
            )
          )
        }
        if (err.existing?.decision === 'cancel') {
          emitOperationEvent(deps.record, issue, target, 'ok', null)
          return ok({
            task: issue,
            pr,
            escalationId,
            outcome: 'confirmed',
            authenticatedBy: err.existing.authenticatedBy,
            authenticatedFrom: err.existing.authenticatedFrom,
            fencedEffectKeys: []
          })
        }
        emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
        return fail(
          taskToolError(
            'precondition',
            `task ${issue}'s escalation '${escalationId}' was already resolved as 'resume', not 'cancel' — the run that resume started holds the task now, and cancelling it waits for that run's next pause.`
          )
        )
      }
      if (err instanceof StaleEscalationError || err instanceof WrongTargetResolutionError) {
        emitOperationEvent(deps.record, issue, target, 'refused', 'precondition')
        const nextStep =
          err instanceof StaleEscalationError && !/no ruling is needed|is a Principal decision/.test(err.message)
            ? ` ${missingEscalationNextStep(held!)}`
            : ''
        return fail(taskToolError('precondition', `${err.message}${nextStep}`))
      }
      emitOperationEvent(deps.record, issue, target, 'error', 'infrastructure')
      return fail(taskToolError('infrastructure', err instanceof Error ? err.message : String(err)))
    }
  }
}

/** The default `task_cancel` handler the server binds. */
export const defaultTaskCancelHandler = createTaskCancelHandler()
