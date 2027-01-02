import { nextRoundNumber, type ReconstructedJournal } from '../tools/dev-review-policy/journal-reconstruction'
import type { LoopState } from '../tools/dev-review-policy/types'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { execErrorText, isGithubRateLimitError } from '@harness/kernel/adapters/code-host/github/github-rate-limit'
import { createRequire } from 'node:module'
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { delimiter, dirname, join, resolve as resolvePath } from 'node:path'
import { type BatchScope, DRIVER_LOCK_FILENAME, ensureRunDir, runPath } from '@harness/kernel/run-paths'
import {
  EVERY_PLAN_BATCH,
  readBatchCompletion,
  readBatchRecord,
  readDispatchClaim,
  readUnfinishedBatch
} from '../loops/dev-review/run-control/batch-record'
import { describeMergeOutcome, type MergeStepOutcome } from '../loops/dev-review/run-control/batch-merge'
import type { Writable } from 'node:stream'
import { hostname, tmpdir } from 'node:os'
import {
  type ControlStoreDeps,
  type EffectRecord,
  type EscalationRecord,
  type ExecutionRoundMirrorRecord,
  type ParsedRecord,
  type ResolutionRecord,
  readEffects,
  readExecutionRoundMirror,
  writeExecutionRoundMirror
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  compareManifest,
  manifestAsEchoed,
  type ReviewInputManifest
} from '../tools/task-contract/review-input-manifest'

import {
  readRunCheckpoint,
  readRunOutcome,
  runIdentityForRunId,
  type RunIdentity,
  type SpawnedProcessLike,
  type SpawnFn
} from '@attalabs/vinaya-engine'
import type { BaseCheckpointSaver } from '@langchain/langgraph'
import { type EffectiveResumedState, readExecutionRound } from '@harness/kernel/loops/runtimes/engine/checkpoint-round'
import {
  CheckpointCorruptError,
  type CheckpointProvenance,
  type CheckpointRefusal,
  checkpointRefusal
} from '@harness/kernel/loops/runtimes/engine/sqlite-checkpointer'
import {
  DEFAULT_DISPATCH_EFFORT,
  detectUsageLimit,
  getProcessSnapshot,
  isDispatchEffort,
  resolveDispatchTimeoutMs,
  type DispatchEffort,
  type UsageLimit
} from '../loops/dev-review/dispatch/dispatch'
import {
  classifyChildLiveness,
  fetchIssueRulings,
  fetchNewestIssueRulingAuthor,
  fetchNewestIssueRulingOrdinal,
  fetchNewestRulingAuthor,
  fetchNewestRulingOrdinal,
  fetchPrBody,
  fetchRulingKind,
  fetchRulingOrdinalsAround,
  fetchRulings,
  findOpenPrForBranch,
  reconcileLaunch,
  type RulingOrdinalsAround,
  taskFromPrBody,
  type LaunchReconciliation,
  type ReconcileLaunchDeps
} from '../loops/dev-review/driver/developer-dispatch'
import { keepDriverLock, seedLoopHistory, type DriverLockExit } from '../loops/dev-review/driver/driver-lifecycle'
import {
  acquireDriverLockAtomic,
  bindPauseToPullRequest,
  clearDriverLock,
  answerOfPause,
  answersPause,
  escalationIdOfPause,
  reraiseSpentEscalation,
  rulingBaselineOfPause,
  escalationPrOf,
  fenceCancelledEffects,
  isAutomaticRecoveryPause,
  isDriverPidAlive,
  isHostRepairPause,
  missingEscalationNextStep,
  askAboutUnretriedPause,
  askPersonAgain,
  ReplayedResolutionError,
  readDriverLock,
  readEscalationRecord,
  readPauseState,
  readResolutionRecord,
  recoverLoopState,
  type ResolveEscalation,
  resolveEscalation,
  StaleEscalationError,
  WrongTargetResolutionError,
  writeDriverLock,
  type PauseState
} from '../loops/dev-review/driver/pause-resume'
import {
  type FailingCheckRun,
  fetchPrState,
  type MergeableState,
  onlyBodyChecksFail,
  type PrOpenState,
  type PublishedPullRequestRead,
  readPublishedPullRequest
} from '../loops/dev-review/driver/gate-reading'
import {
  isUsageLimitPauseDetail,
  isGitHubRateLimitError,
  isForgeOutagePauseDetail,
  isGitHubConnectionFailure,
  isSelfResumingPauseDetail,
  engineUsageLimitWaitMs,
  engineRateLimitWaitMs,
  MAX_INFRASTRUCTURE_RETRIES,
  rateLimitResetFromDetail,
  usageLimitAgentFromDetail,
  usageLimitResetFromDetail
} from '../loops/dev-review/driver/round-assess'
import { detectSignInRefusal, signedInAgain, signInAgentFromDetail } from '../loops/dev-review/driver/sign-in-refusal'
import { removedRunnerRefusal } from '../loops/dev-review/run-control/task-run-engine'
import type { HeldCleanVerdict } from '../loops/dev-review/driver/reviewer-dispatch'
import type { ParsedLaunch } from '../loops/dev-review/dispatch/dispatch'
import type { LegExit } from '../executing/log-events'
import { isInputChangePause } from '../executing/handoff'
import { gitToplevel } from '../tools/doctrine/resolve-doctrine'
import { briefCliInvocation } from '../tools/own-version'
import { detectVendoredVinaya } from '../tools/self-host'

// What the Engine runner does around a run, apart from the run itself: the one
// driver lock per task, the choice between resuming a checkpoint and starting
// fresh, the recovery reads a re-run makes, the ceilings each role launches
// with, and the reaping of every agent process the run started. Each takes
// what it needs as a parameter, so a test drives it without the forge.

// --- the driver lock ---------------------------------------------------------

export interface LockHolder {
  pid: number
  startedAt: string
}

export type LockResult = { acquired: true; token: string } | { acquired: false; holder: LockHolder; message: string }

export interface LockDeps {
  pid: number
  now: () => Date
  isPidAlive: (pid: number) => boolean
  token: string
  supervisor?: number
  /** Narrates a takeover to the per-task driver log. */
  narrate: (line: string) => void
}

type EngineDriverLock = LockHolder & { token?: string; childPid?: number; childStart?: string | null }

function liveReservedChild(lock: EngineDriverLock, isPidAlive: LockDeps['isPidAlive']): number | null {
  if (lock.childPid === undefined || !isPidAlive(lock.childPid)) return null
  const currentStart = liveStartTime(lock.childPid)
  return lock.childStart && currentStart && lock.childStart !== currentStart ? null : lock.childPid
}

function withEngineLockTransaction<T>(root: string, task: number, operation: () => T): T {
  const path = runPath(root, task, { area: 'control', file: 'engine-lock.sqlite' })
  ensureRunDir(dirname(path), root)
  // The database module Node and Bun both have, so the Engine on Bun and a batch on Node lock the same file. Loaded
  // on use, so a process that takes no lock never loads it.
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
  const database = new DatabaseSync(path)
  try {
    database.exec('PRAGMA busy_timeout = 5000')
    database.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      database.exec('COMMIT')
      return result
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  } finally {
    database.close()
  }
}

export function releaseEngineReservation(root: string, task: number, pid: number, token: string): void {
  withEngineLockTransaction(root, task, () => {
    const held = readDriverLock(root, task)
    if (held?.pid === pid && held.token === token) clearDriverLock(root, task)
  })
}

const refusal = (task: number, holder: LockHolder): string =>
  `refuses to start for task ${task} — a driver is already running (pid ${holder.pid}, started ${holder.startedAt})`

/**
 * Takes the task's driver lock for this runner, as the standalone loop does: a live holder refuses the start
 * (and names itself), a dead one is taken over, and the claim itself is an exclusive create.
 */
export function takeDriverLock(root: string, task: number, deps: LockDeps): LockResult {
  return withEngineLockTransaction(root, task, () => {
    const existing: EngineDriverLock | null = readDriverLock(root, task)
    const claim = { pid: deps.pid, startedAt: deps.now().toISOString(), token: deps.token }
    if (deps.supervisor !== undefined) {
      if (existing?.pid !== deps.supervisor || existing.token !== deps.token || !deps.isPidAlive(deps.supervisor))
        throw new Error('the Engine child cannot prove ownership of its supervisor’s driver lock')
      const child = liveReservedChild(existing, deps.isPidAlive)
      if (child !== null && child !== deps.pid)
        throw new Error('the supervisor reservation already has a live Engine child')
      const path = runPath(root, task, { area: 'task', file: DRIVER_LOCK_FILENAME })
      const staged = `${path}.${deps.pid}.tmp`
      writeFileSync(
        staged,
        JSON.stringify({
          ...existing,
          childPid: deps.pid,
          childStart: liveStartTime(deps.pid)
        }),
        { mode: 0o600 }
      )
      renameSync(staged, path)
      return { acquired: true, token: deps.token }
    }
    if (existing && deps.isPidAlive(existing.pid)) {
      return { acquired: false, holder: existing, message: refusal(task, existing) }
    }
    const child = existing === null ? null : liveReservedChild(existing, deps.isPidAlive)
    if (existing !== null && child !== null) {
      const holder = { pid: child, startedAt: existing.startedAt }
      return { acquired: false, holder, message: refusal(task, holder) }
    }
    if (existing) {
      deps.narrate(
        `task ${task}'s driver lock names pid ${existing.pid} (started ${existing.startedAt}), which is no longer alive — taking over`
      )
      clearDriverLock(root, task)
    }
    if (!acquireDriverLockAtomic(root, task, claim)) {
      const raced = readDriverLock(root, task)
      if (raced && raced.pid !== deps.pid && deps.isPidAlive(raced.pid))
        return { acquired: false, holder: raced, message: refusal(task, raced) }
      writeDriverLock(root, task, claim)
    }
    return { acquired: true, token: deps.token }
  })
}

/** Clears the lock unless the one shared rule keeps it for this kind of exit. */
export function releaseDriverLock(root: string, task: number, exit: DriverLockExit): 'kept' | 'cleared' {
  if (keepDriverLock(exit)) return 'kept'
  clearDriverLock(root, task)
  return 'cleared'
}

/**
 * How the driver lock sees a leg's exit: a publish, a decided pause, or a crash. A halt is a pause no one else needs
 * to repair. The runner releases the lock only once its watch of a published pull request is over, so a publish is
 * never a watched one by then.
 */
export function lockExitOf(exit: LegExit): DriverLockExit {
  if (exit.reason === 'finished') return { kind: 'publish', watched: false }
  if (exit.reason === 'error') return { kind: 'crash', hostRepair: false }
  const decided = /^pause\((.*)\)$/.exec(exit.lastDecision)
  return { kind: 'pause', reason: decided?.[1] ?? 'halt', watched: false }
}

// --- re-run choice -------------------------------------------------------------

/**
 * The run identity of a task's `generation`th run. The first keeps the task's one identity, so a runner started later
 * finds the checkpoints of the one before it. A run that completed has nothing left to run, so each automatic conflict
 * re-entry of its published pull request starts the next generation under an identity of its own, and every other
 * task's identity is unchanged.
 */
export const runIdentityOfTask = (task: number, generation = 1): RunIdentity =>
  runIdentityForRunId(generation <= 1 ? `engine-task-${task}` : `engine-task-${task}-reentry-${generation - 1}`)

/** The recorded provenance of the newest checkpoint, when the saver keeps one. */
export interface ProvenanceReader {
  latestProvenance?: (threadId: string) => CheckpointProvenance | undefined
}

/** The task's newest run generation with a checkpoint: the one a runner started later continues. 1 when there is none. */
export function currentRunGeneration(reader: ProvenanceReader, task: number): number {
  let generation = 1
  while (reader.latestProvenance?.(runIdentityOfTask(task, generation + 1).threadId) !== undefined) generation += 1
  return generation
}

// --- the published pull request's watch ----------------------------------------

/** The forge reads the watch of a published pull request makes, and how often. */
export interface PublishedWatch {
  fetchPrState: (prNumber: number) => PrOpenState
  fetchMergeableState: (prNumber: number) => MergeableState
  /**
   * The pull request's head's CI conclusion under the every-run-completed rule, with no early red; absent for a Flow
   * whose reconcile step reacts to conflicts only, which the watch then never ends on red.
   */
  fetchHeadCiConclusion?: (prNumber: number) => 'green' | 'red' | 'pending'
  /**
   * Whether a Principal `send-back` ruling on the pull request is one its posted approvals do not yet bind; absent for
   * a Flow whose reconcile step does not send a ruling back, which the watch then never ends on one. Throws when the
   * forge cannot be read.
   */
  readUnconsumedSendBack?: (prNumber: number) => { ordinal: number } | null | Promise<{ ordinal: number } | null>
  /**
   * The remote head the watch's CI read took and that head's failing checks. When a red head's failing checks are all
   * body checks, the watch keeps watching: only an edit of the pull request's body runs them again. Absent, or any
   * other answer or a read that throws, leaves the red read as it is.
   */
  readFailingChecks?: (prNumber: number) => { head: string; failing: readonly FailingCheckRun[] }
  /**
   * The merge step a run no batch holds takes on each poll that reads the pull request open and not conflicting, red or
   * sent back. It never throws. The watch narrates its outcome only when the outcome's description changes, and never
   * ends on it: the next poll's read of the pull request's state decides merged. Absent, the watch merges nothing.
   * `null` is a step left out, because the batch over every plan holds the run; it narrates nothing.
   */
  mergeStep?: (prNumber: number) => Promise<MergeStepOutcome | null>
  pollMs: number
  sleep: (ms: number, stop: AbortSignal) => Promise<void>
}

/**
 * How the watch of a published pull request ended: merged, closed, conflicting with the default branch, red on its
 * head, sent back by a Principal ruling its approvals do not yet bind, or stopped.
 */
export type PublishedWatchResult = 'merged' | 'closed' | 'conflicting' | 'red' | 'send-back' | 'stopped'

/**
 * After a run that published: reads the pull request until it is merged or closed, until the forge reports it
 * conflicting with the default branch, or until its head's CI reads red once every run on it completed
 * (`readPublishedPullRequest`, given the CI read). `UNKNOWN` and pending CI are read
 * again on the next poll, never taken as conflicting, red or clean, and a read that fails is tried again; none ends it.
 * A conflicting or red read is returned only once the pull request's state, read again, is still open.
 */
export async function watchPublishedPullRequest(
  prNumber: number,
  watch: PublishedWatch,
  stop: AbortSignal,
  narrate: (line: string) => void = () => {}
): Promise<PublishedWatchResult> {
  const narratedBodyRed = new Set<string>()
  let lastMergeOutcome: string | null = null
  while (!stop.aborted) {
    let read: PublishedPullRequestRead = 'watching'
    try {
      read = readPublishedPullRequest(prNumber, watch)
    } catch (error) {
      narrate(`a forge read failed: ${error instanceof Error ? error.message : String(error)}; trying again`)
    }
    // A head red only on its body checks is no code red: a commit never runs them again, so a re-entry could not fix
    // it. Any other answer, or a read that fails, leaves the red read.
    if (read === 'red' && watch.readFailingChecks) {
      try {
        const { head, failing } = watch.readFailingChecks(prNumber)
        if (onlyBodyChecksFail(failing)) {
          if (!narratedBodyRed.has(head)) {
            narratedBodyRed.add(head)
            narrate(
              `the pull request's body checks are red on ${head}: ${failing.map((f) => f.name).join(', ')}; an edit of the pull request's body runs them again, so the watch keeps watching`
            )
          }
          read = 'watching'
        }
      } catch {
        // unreadable: stays red
      }
    }
    if (read === 'conflicting' || read === 'red') {
      // A person may merge or close the pull request while its mergeability and CI are read: a re-entry would then
      // send the Developer back to work that is already finished, so the state is read once more before it.
      try {
        const now = watch.fetchPrState(prNumber)
        if (now === 'MERGED') return 'merged'
        if (now === 'CLOSED') return 'closed'
      } catch (error) {
        narrate(
          `a forge read failed: ${error instanceof Error ? error.message : String(error)}; keeping the ${read} read`
        )
      }
    }
    // A Principal's send-back on a pull request that is still open ends the watch before a conflict or a red head
    // does: the ruling names what the Developer is to do. Any other ruling kind leaves the watch as it is. A read that
    // fails is tried again on the next poll and never ends the watch.
    if (read !== 'merged' && read !== 'closed' && watch.readUnconsumedSendBack) {
      try {
        // An answer not in yet is no answer, and an empty one is no send-back.
        if ((await watch.readUnconsumedSendBack(prNumber)) != null) {
          // As for a conflict or a red head: a person may have merged or closed the pull request meanwhile.
          const now = read === 'watching' ? watch.fetchPrState(prNumber) : 'OPEN'
          if (now === 'MERGED') return 'merged'
          if (now === 'CLOSED') return 'closed'
          return 'send-back'
        }
      } catch (error) {
        narrate(
          `a forge read of the pull request's rulings failed: ${error instanceof Error ? error.message : String(error)}; trying again`
        )
      }
    }
    if (read !== 'watching') return read
    if (watch.mergeStep) {
      let described: string | null
      try {
        const outcome = await watch.mergeStep(prNumber)
        described = outcome === null ? null : describeMergeOutcome(outcome)
      } catch (error) {
        described = `merge refused: ${error instanceof Error ? error.message : String(error)}`
      }
      if (described !== null && described !== lastMergeOutcome) {
        lastMergeOutcome = described
        narrate(`PR #${prNumber}: ${described}`)
      }
    }
    await watch.sleep(watch.pollMs, stop)
  }
  return 'stopped'
}

/**
 * Whether a batch on this host holds the task: the batch record of the task branch's tranche lists the Issue and has
 * no completed record. A record or completed record that cannot be read holds it too, so no two processes merge one
 * pull request. A single-Issue branch names no tranche, so no batch holds it.
 */
export function batchHoldsTask(input: {
  runtimeDir: string
  repo: BatchScope['repo']
  branch: string
  issue: number
}): boolean {
  const tranche = /^task\/([^/]+)\/[^/]+$/.exec(input.branch)?.[1]
  if (tranche === undefined) return false
  const scope: BatchScope = { batch: tranche, repo: input.repo }
  try {
    const record = readBatchRecord(input.runtimeDir, scope, true)
    if (record === null || !record.tasks.some((task) => task.issue === input.issue)) return false
    return readBatchCompletion(input.runtimeDir, scope, true) === null
  } catch {
    return true
  }
}

/**
 * Whether the batch over every plan holds the task's run now, asked at each merge step: that batch started the run
 * itself, which its dispatch claim for the Issue says once it is marked. A claim without the mark holds nothing.
 * When the task's own plan has an unfinished batch, the claim counts for nothing and the run is held only where that
 * batch lists the Issue. A claim that cannot be read holds the run, so no two processes merge one pull request.
 */
export function everyPlanBatchHoldsRun(input: {
  runtimeDir: string
  repo: BatchScope['repo']
  branch: string
  issue: number
}): boolean {
  const tranche = /^task\/([^/]+)\/[^/]+$/.exec(input.branch)?.[1]
  if (tranche === undefined || tranche === EVERY_PLAN_BATCH) return false
  try {
    const scope = { batch: EVERY_PLAN_BATCH, repo: input.repo }
    if (readDispatchClaim(input.runtimeDir, scope, String(input.issue), true)?.startedAt === undefined) return false
    if (readUnfinishedBatch(input.runtimeDir, { batch: tranche, repo: input.repo }) === null) return true
    return batchHoldsTask(input)
  } catch {
    return true
  }
}

export type StartChoice =
  | { kind: 'fresh'; identity: RunIdentity }
  | { kind: 'resume'; identity: RunIdentity; checkpointRevision: string | undefined }
  /** The checkpoint records a run that already completed: there is nothing to continue. */
  | { kind: 'completed'; identity: RunIdentity }
  /** The checkpoint records a run that spent its round budget: resuming it has nothing to run either. */
  | { kind: 'exhausted'; identity: RunIdentity }
  /** The checkpoint cannot be resumed by this runner: no step runs, and the run is never started over in its place. */
  | { kind: 'refused'; identity: RunIdentity; refusal: CheckpointRefusal }

/**
 * Resumes the task's checkpoint when one exists, and otherwise starts fresh. A checkpoint whose recorded format or
 * Engine runtime version this runner cannot read, or that records neither, is refused before its state is read; one
 * that cannot be read at all is refused as corrupt. A moved code revision alone resumes.
 */
export async function chooseStart(
  checkpointer: BaseCheckpointSaver & ProvenanceReader,
  identity: RunIdentity
): Promise<StartChoice> {
  try {
    const provenance = checkpointer.latestProvenance?.(identity.threadId)
    const refusal = provenance === undefined ? null : checkpointRefusal(provenance)
    if (refusal !== null) return { kind: 'refused', identity, refusal }
    return await chooseReadableStart(checkpointer, identity, provenance)
  } catch (error) {
    if (!(error instanceof CheckpointCorruptError)) throw error
    return { kind: 'refused', identity, refusal: { code: error.code, detail: error.message } }
  }
}

async function chooseReadableStart(
  checkpointer: BaseCheckpointSaver & ProvenanceReader,
  identity: RunIdentity,
  provenance: CheckpointProvenance | undefined
): Promise<StartChoice> {
  const checkpoint = await readRunCheckpoint(checkpointer, identity)
  if (!checkpoint) return { kind: 'fresh', identity }
  const recorded = await readRunOutcome(checkpointer, identity)
  if (recorded?.reason === 'completed') return { kind: 'completed', identity }
  if (recorded?.reason === 'exhausted') return { kind: 'exhausted', identity }
  return { kind: 'resume', identity, checkpointRevision: provenance?.revision }
}

// --- the execution round a resume continues in ----------------------------------------

/** An effect issued but never acknowledged: a retry reconciles it under the input version it was issued with. */
export interface InterruptedEffect {
  key: string
  operation: string
  inputVersion: number
}

/** What a resume restores as its execution round, read from the checkpoint and checked against the control store. */
export type ExecutionRoundRestore =
  | {
      kind: 'restored'
      round: number
      checkpointId: string
      /** The mirror is absent, unreadable or disagrees with the checkpoint, so it is rewritten from the checkpoint. */
      rewriteMirror: boolean
      interrupted: InterruptedEffect[]
      /** A line for the driver log when the mirror disagreed; null when it agreed. */
      note: string | null
    }
  /** No step of the thread has recorded a round yet: the run is still in the round it started in. */
  | { kind: 'unrecorded' }
  | { kind: 'refused'; detail: string }

/**
 * The execution round a resume continues in: the one the resumed state (the checkpoint with its pending writes)
 * records, never the in-memory counter of the process that wrote it. The mirror is checked against it and loses on
 * any disagreement. An effect record issued at a later input version than that round refuses the resume, since every
 * request it made from there would be refused as a replay; an effect never acknowledged is handed back with the input
 * version it was issued with.
 */
export function restoreExecutionRound(input: {
  threadId: string
  resumed: EffectiveResumedState | null
  mirror: ParsedRecord<ExecutionRoundMirrorRecord>
  effects: readonly ParsedRecord<EffectRecord>[]
  /**
   * When the resuming run's own generation began (the time of its first checkpoint). A later generation restarts its
   * execution round at 1, so an effect recorded before this time belongs to an earlier generation and is not judged
   * against the round; absent, every effect of the task is judged.
   */
  generationStartedAt?: string
}): ExecutionRoundRestore {
  const recorded = input.resumed === null ? null : readExecutionRound(input.resumed)
  if (recorded === null || input.resumed === null) return { kind: 'unrecorded' }
  const { round } = recorded
  const effects = input.effects.flatMap((effect) => (effect.status === 'ok' ? [effect.value] : []))
  const startedAt = input.generationStartedAt === undefined ? Number.NaN : Date.parse(input.generationStartedAt)
  const ownEffects = Number.isNaN(startedAt)
    ? effects
    : effects.filter((effect) => !(Date.parse(effect.recordedAt) < startedAt))
  const ahead = ownEffects.filter((effect) => effect.inputVersion > round)
  if (ahead.length > 0) {
    const named = ahead.map((effect) => `${effect.key} at input version ${effect.inputVersion}`).join(', ')
    return {
      kind: 'refused',
      detail: `the checkpoint holds execution round ${round}, but the control store records effects issued later (${named}); resuming would present an older input version than the one recorded`
    }
  }
  const interrupted = effects
    .filter((effect) => effect.status === 'started')
    .map((effect) => ({ key: effect.key, operation: effect.operation, inputVersion: effect.inputVersion }))
  const mirror = input.mirror.status === 'ok' ? input.mirror.value : null
  const agrees = mirror !== null && mirror.threadId === input.threadId && mirror.round === round
  const note =
    mirror !== null && !agrees
      ? `the control-store mirror records round ${mirror.round} at checkpoint ${mirror.checkpointId}; the checkpoint holds round ${round}, which wins`
      : null
  return {
    kind: 'restored',
    round,
    checkpointId: input.resumed.checkpointId,
    rewriteMirror: !agrees || mirror?.checkpointId !== input.resumed.checkpointId,
    interrupted,
    note
  }
}

/**
 * Restores a resume's execution round before any dispatch: reads the mirror and the effect records, decides, and
 * rewrites the mirror from the checkpoint when it must. The rewrite is a required write: a failure throws, and the
 * run dispatches nothing.
 */
export function restoreExecutionRoundBeforeDispatch(input: {
  store: ControlStoreDeps
  repository: string
  task: number
  threadId: string
  resumed: EffectiveResumedState | null
  /** The time the resuming run's own generation began; see `restoreExecutionRound`. */
  generationStartedAt?: string
}): ExecutionRoundRestore {
  const restore = restoreExecutionRound({
    generationStartedAt: input.generationStartedAt,
    threadId: input.threadId,
    resumed: input.resumed,
    mirror: readExecutionRoundMirror(input.store, input.task, input.threadId),
    effects: readEffects(input.store, input.task)
  })
  if (restore.kind === 'restored' && restore.rewriteMirror)
    writeExecutionRoundMirror(input.store, input.task, {
      repository: input.repository,
      threadId: input.threadId,
      checkpointId: restore.checkpointId,
      round: restore.round,
      recordedAt: input.store.now().toISOString()
    })
  return restore
}

/** The pause detail of a refused checkpoint: its typed code first, so a reader routes on it. */
export const checkpointRefusalDetail = (refusal: CheckpointRefusal): string =>
  `${refusal.code}: ${refusal.detail}; no step ran and the run was not started over`

/** The line a resume appends to the driver log when the code moved since the checkpoint was made; null when it did not. */
export function revisionMovedLine(checkpointRevision: string | undefined, currentRevision: string): string | null {
  if (checkpointRevision === undefined || checkpointRevision === currentRevision) return null
  return `resuming at the next step on revision ${currentRevision}; the checkpoint was made at revision ${checkpointRevision}`
}

// --- the ruling that resumes a halted run --------------------------------------------

/** The agents an Engine run can use. */
export type AgentName = 'claude' | 'codex'

/**
 * The reads and the claim a resume is made of. Each default is the standalone loop's own function, so the
 * forge is reached only through them and a test replaces them with a fake forge.
 */
export interface ResumeDeps {
  readPauseState: (root: string, task: number) => PauseState | null
  readEscalationRecord: (task: number, escalationId: string) => EscalationRecord | null
  readResolution: (task: number, escalationId: string) => ResolutionRecord | null
  resolveEscalation: ResolveEscalation
  /** Records the question of a pause that asked nobody, once nothing will retry it; absent, none is recorded. */
  askAboutUnretriedPause?: typeof askAboutUnretriedPause
  /** Records a waiting pause's question once more, from its stored record if there is one; absent, none is repeated. */
  askPersonAgain?: (task: number, escalationId: string) => void
  bindPauseToPullRequest: typeof bindPauseToPullRequest
  fetchPrBody: (pr: number) => string
  taskFromPrBody: (body: string) => number | null
  findOpenPrForBranch: typeof findOpenPrForBranch
  fetchRulings: (pr: number) => string[]
  fetchIssueRulings: (issue: number) => string[] | Promise<string[]>
  fetchNewestRulingOrdinal: (pr: number) => number
  fetchNewestIssueRulingOrdinal: (issue: number) => number | Promise<number>
  fetchNewestRulingAuthor: (pr: number) => string | null
  fetchNewestIssueRulingAuthor: (issue: number) => string | null | Promise<string | null>
  /**
   * The kind of the one Principal ruling an identity (`<pr>-<k>` or `issue-<n>-<k>`) names; `null` or a throw is a
   * kind that cannot be read, on which nothing is claimed. Absent, the forge's own (`fetchRulingKind`).
   */
  fetchRulingKind?: (id: string) => Awaited<ReturnType<typeof fetchRulingKind>> | ReturnType<typeof fetchRulingKind>
  /** Fences the effects of a task whose pause was recorded as cancelled; absent, `fenceCancelledEffects`. */
  fenceCancelledEffects?: (task: number, epoch: number | null) => string[]
  /** The pull request's own state: the halted watch ends once a pause's pull request is merged or closed. */
  fetchPrState: (pr: number) => PrOpenState
  /**
   * The newest ruling ordinal among the comments created at or before a time, and among all of them, read from the
   * pull request or the task Issue. Read only by a watch that writes a missing escalation record; absent, it never is.
   */
  fetchRulingOrdinalsAround?: (
    target: { pr: number } | { issue: number },
    pausedAt: string
  ) => RulingOrdinalsAround | Promise<RulingOrdinalsAround>
  /** Moves a pause with no record of its own off an earlier pause's answer; absent, `reraiseSpentEscalation`. */
  reraiseSpentEscalation?: typeof reraiseSpentEscalation
  /** The live driver holding the task's lock, or null. */
  liveDriver: (root: string, task: number) => LockHolder | null
  /** The infrastructure retries the control store holds for the task; `null` when it cannot be read. */
  infrastructureRetries: (task: number, root?: string) => number | null
  /** Why the Engine may not continue the task's pause — the removed runner recorded it — or null when it may; absent, none. */
  removedRunnerRefusal?: (root: string, task: number) => string | null
  /** Why a resume of this task may not start at all; `null` when it may. Asked before anything is read or used up. */
  startRefusal?: (task: number) => string | null | Promise<string | null>
}

export const liveResumeDeps: ResumeDeps = {
  removedRunnerRefusal: (root, task) => removedRunnerRefusal(task, root),
  readPauseState,
  readEscalationRecord: (task, escalationId) => readEscalationRecord(task, escalationId),
  readResolution: readResolutionRecord,
  resolveEscalation,
  askAboutUnretriedPause,
  askPersonAgain: (task, escalationId) => {
    const record = readEscalationRecord(task, escalationId)
    if (record !== null) askPersonAgain(record)
  },
  bindPauseToPullRequest,
  fetchPrBody,
  taskFromPrBody,
  findOpenPrForBranch,
  fetchRulings,
  fetchIssueRulings,
  fetchNewestRulingOrdinal,
  fetchNewestIssueRulingOrdinal,
  fetchNewestRulingAuthor,
  fetchNewestIssueRulingAuthor,
  fetchRulingKind,
  fenceCancelledEffects,
  fetchRulingOrdinalsAround,
  fetchPrState,
  liveDriver: (root, task) => {
    const lock = readDriverLock(root, task)
    return lock && isDriverPidAlive(lock.pid) ? lock : null
  },
  infrastructureRetries: (task, root) => {
    const recovered = recoverLoopState(task)
    const loop =
      recovered.status === 'ok'
        ? recovered.value.budgets.infrastructureRetries
        : recovered.status === 'corrupt'
          ? null
          : 0
    if (loop === null) return null
    // The supervisor's own restarts spend the same budget; an unreadable record is an unreadable budget.
    const restarts = root === undefined ? 0 : readEngineRestarts(root, task)
    return restarts === null ? null : Math.max(loop, restarts)
  }
}

/** The environment variable the standalone loop's watcher reads its poll interval from, and its default. */
export const RULING_POLL_MS_ENV = 'VINAYA_DEV_REVIEW_LOOP_WATCH_POLL_MS'
export const DEFAULT_RULING_POLL_MS = 30_000
export const RULING_FORGE_WAIT_CEILING_MS = 300_000
/** The longest the ruling watch goes without writing a line saying it is still watching. */
export const RULING_WATCH_HEARTBEAT_MS = 600_000

/** How often the post-halt watch reads the forge: the standalone watcher's interval. */
export function rulingPollMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env[RULING_POLL_MS_ENV])
  return env[RULING_POLL_MS_ENV] && Number.isFinite(n) && n > 0 ? n : DEFAULT_RULING_POLL_MS
}

/** Sleeps `ms`, or until `stop` aborts. */
export const abortableSleep = (ms: number, stop: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (stop.aborted) return resolve()
    const done = (): void => {
      clearTimeout(timer)
      stop.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    stop.addEventListener('abort', done)
  })

/** The brief, objectives and policy versions as they read now: what a late escalation record binds, apart from the ruling ordinal. */
export type LateEscalationVersions = {
  briefHash: string | null
  objectivesVersion: string | null
  policyDigest: string
}

/** What a watch needs to write the escalation record a pause raised during a code host outage lacks. */
export interface LateEscalation {
  /** The versions as they read now; a read that fails is tried again at the next poll. */
  versions: () => LateEscalationVersions | Promise<LateEscalationVersions>
  /**
   * Writes the record under the id the writer returns, bound to the ruling ordinal the pause saw, and stores that
   * id in the held pause and in its accepted result together, keeping a pull request bound since. Returns the held
   * pause as stored; a failure is tried again at the next poll.
   */
  write: (held: PauseState, versions: LateEscalationVersions, rulingOrdinal: number) => PauseState
}

export interface RulingWatch {
  deps: ResumeDeps
  /** Writes a missing escalation record once the code host answers; absent, a pause without a record is watched as it always was. */
  lateEscalation?: LateEscalation
  /** The task's bound GitHub repository, in owner/name form. */
  rateLimitRepository?: string
  /** Finds the task's pull request across all states for a rate-limit pause. */
  fetchPrForBranch?: (
    branch: string,
    signal: AbortSignal
  ) => RateLimitPullRequest | null | Promise<RateLimitPullRequest | null>
  /** How long to wait between two reads of the forge. */
  pollMs: number
  sleep: (ms: number, stop: AbortSignal) => Promise<void>
  /** The clock a usage-limit reset is measured against; absent, the system clock. */
  now?: () => number
  /**
   * Set for the Engine's version 2 flow: a pause raised because a review input moved (objectives, ruling, brief or
   * policy) is continued by the watch as the driver's own, with no ruling, within the task's automatic recovery budget.
   */
  inputRecovery?: boolean
  /** Whether a signed-out agent has signed in again since `pausedAt`; absent, the host's own check. */
  signedInAgain?: (agent: AgentName, pausedAt: string) => boolean
}

type RateLimitPullRequest = { number: number; state: PrOpenState }
const execFileAsync = promisify(execFile)

export async function readRateLimitBranchPr(
  branch: string,
  repository: string,
  signal: AbortSignal,
  run: (
    file: string,
    args: string[],
    options: { signal: AbortSignal; timeout: number }
  ) => Promise<{ stdout: string }> = execFileAsync
): Promise<RateLimitPullRequest | null> {
  const options = { signal, timeout: USAGE_LIMIT_WAIT_SLICE_MS }
  const { stdout: metadata } = await run('gh', ['api', '--hostname', 'github.com', `repos/${repository}`], options)
  const base = (JSON.parse(metadata) as { default_branch?: unknown }).default_branch
  if (typeof base !== 'string' || base === '') throw new Error('the task repository reports no default branch')
  type ListedPullRequest = RateLimitPullRequest & {
    headRefName: string
    baseRefName: string
    isCrossRepository: boolean
    isDraft?: boolean
  }
  let pulls: ListedPullRequest[]
  try {
    const { stdout } = await run(
      'gh',
      [
        'pr',
        'list',
        '--repo',
        `github.com/${repository}`,
        '--head',
        branch,
        '--base',
        base,
        '--state',
        'all',
        '--json',
        'number,state,headRefName,baseRefName,isCrossRepository,isDraft'
      ],
      options
    )
    pulls = JSON.parse(stdout) as ListedPullRequest[]
  } catch (error) {
    // The GraphQL budget is spent: the REST list of the same pull requests has its own budget.
    if (!isGithubRateLimitError(execErrorText(error))) throw error
    const head = encodeURIComponent(`${repository.split('/')[0]}:${branch}`)
    const { stdout } = await run(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        `repos/${repository}/pulls?state=all&per_page=100&head=${head}&base=${encodeURIComponent(base)}`
      ],
      options
    )
    const rest = JSON.parse(stdout) as {
      number: number
      state: string
      merged_at?: string | null
      draft?: boolean
      head: { ref: string; repo?: { full_name?: string } | null }
      base: { ref: string }
    }[]
    pulls = rest.map((pr) => ({
      number: pr.number,
      state: pr.merged_at ? 'MERGED' : pr.state === 'open' ? 'OPEN' : 'CLOSED',
      headRefName: pr.head.ref,
      baseRefName: pr.base.ref,
      isCrossRepository: pr.head.repo?.full_name?.toLowerCase() !== repository.toLowerCase(),
      isDraft: pr.draft
    }))
  }
  const own = pulls.filter(
    (pr) => pr.headRefName === branch && pr.baseRefName === base && pr.isCrossRepository === false
  )
  const isOpenDraft = (pr: ListedPullRequest) => pr.state === 'OPEN' && pr.isDraft === true
  const open = own.find((pr) => pr.state === 'OPEN' && !isOpenDraft(pr))
  if (open) return open
  // An open draft is a task still in review: no closed pull request beside it ends the wait, only a merged one.
  if (own.some(isOpenDraft)) return own.find((pr) => pr.state === 'MERGED') ?? null
  return own[0] ?? null
}

export type WatchResult =
  /** A newer ruling arrived and this watch claimed its resolution: the run continues. */
  | { kind: 'ruled'; escalationId: string }
  /** The agent's usage limit reset within its bound: the watch waited for it and continues the run with no ruling. */
  | { kind: 'recovered'; escalationId: string }
  /**
   * The pause was cancelled. `byRuling` marks the cancel this watch recorded from a `cancel` ruling: its caller
   * records the run as cancelled, which the Operator's cancel does for itself.
   */
  | { kind: 'cancelled'; byRuling?: true }
  /** Another process consumed the resolution first: it owns the run now. */
  | { kind: 'consumed' }
  /** The resolution was refused; `message` says why. */
  | { kind: 'refused'; message: string }
  /** The pause's pull request was merged or closed: the run ends, and no resolution is claimed. */
  | { kind: 'ended'; state: 'merged' | 'closed'; pr: number }
  /** The watch was stopped, or the run holds no pause that a ruling continues. */
  | { kind: 'stopped' }

/** The longest one sleep of a usage-limit wait lasts; the pause's resolution is read after each. */
export const USAGE_LIMIT_WAIT_SLICE_MS = 30_000

/** How long a wait for the code host goes before it says again that it is still waiting. */
export const HOST_WAIT_LINE_MS = 3_600_000

/** How long a wait on a usage limit or a sign-in goes before its question to a person is recorded again. */
const ASK_AGAIN_MS = 3_600_000

/** The line of a failed read that says what git or the forge answered, else its first line that is no command echo. */
function hostFailureReason(error: unknown): string {
  const { stderr, message } = (error ?? {}) as { stderr?: unknown; message?: unknown }
  const lines = `${stderr ?? ''}\n${message ?? String(error)}`
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  return (
    lines.find((line) => /fatal: unable to access|^ssh: |error connecting to |dial tcp/.test(line)) ??
    lines.find((line) => !line.startsWith('Command failed:')) ??
    String(error)
  )
}

/** A forge read stopped at its time limit (the gate reads' own words for it): no answer came from the host. */
const isStoppedRead = (error: unknown): boolean =>
  error instanceof Error && /gave no answer within \d+ ms and was stopped/.test(error.message)

/**
 * What one wait for the code host says: a line when it begins, one after each full hour and one when the host
 * answers. Hours that passed unseen, while the computer slept, make one line between them.
 */
function codeHostWait(now: () => number, narrate: (line: string) => void) {
  let since: number | null = null
  let hoursSaid = 0
  return {
    /** True from the first unreached read until the host answers. */
    running: (): boolean => since !== null,
    /** A read did not reach the host. */
    unreached(error: unknown): void {
      const at = now()
      const first = since === null
      since ??= at
      const hours = Math.floor((at - since) / HOST_WAIT_LINE_MS)
      if (!first && hours <= hoursSaid) return
      hoursSaid = hours
      narrate(
        `the code host ${first ? '' : 'still '}cannot be reached (waiting since ${new Date(since).toISOString()}); the run goes on by itself once it answers. Last reason: ${hostFailureReason(error)}`
      )
    },
    /** A read reached the host; says so only when a wait was running. */
    answered(): void {
      if (since === null) return
      narrate(`the code host answers again (waiting since ${new Date(since).toISOString()}); the run goes on`)
      since = null
      hoursSaid = 0
    }
  }
}

/** The pull request a held pause's ruling belongs to: null for a pause whose ruling is on the task Issue. */
const rulingOrdinalOf = async (deps: ResumeDeps, held: PauseState, task: number): Promise<number> => {
  const pr = escalationPrOf(held)
  return pr === null ? deps.fetchNewestIssueRulingOrdinal(task) : deps.fetchNewestRulingOrdinal(pr)
}

const rulingAuthorOf = async (deps: ResumeDeps, held: PauseState, task: number): Promise<string | null> => {
  const pr = escalationPrOf(held)
  return pr === null ? deps.fetchNewestIssueRulingAuthor(task) : deps.fetchNewestRulingAuthor(pr)
}

const authenticatedFromOrdinal = (held: PauseState, task: number, ordinal: number): string => {
  const pr = escalationPrOf(held)
  return pr === null ? `issue-${task}-${ordinal}` : `${pr}-${ordinal}`
}

/**
 * After a halt: waits for a ruling newer than the one the pause was raised under, for a cancel, or for the pause's
 * pull request to be merged or closed — which ends the watch with no resolution claimed, since no ruling decided
 * anything and no run continues. A newer ruling's kind is read first: a `cancel` ruling records the pause's decision
 * as `cancel`, fences the started effects and ends the watch as cancelled, and a kind that cannot be read claims
 * nothing until a later poll reads it. On any other ruling it
 * claims the pause's resolution once with `resolveEscalation` — a loss to another claimant ends the watch without a
 * second resume — and returns so the caller continues the run from its checkpoint. A read that fails is tried again
 * on the next poll; it never ends the watch. A claim whose call failed after recording its resolution is still the
 * watch's own: a resume resolution holding the author and source the watch passed to it ends the watch as ruled.
 *
 * A pause for a forge rate limit or an agent's usage limit with a reset is waited out however often it recurs.
 * The watch claims the resolution as the runner's own (`driver-self`) unless cancelled, consumed or the pull
 * request ends. Without a usable reset, a forge rate limit takes the fallback wait and a usage limit waits for a ruling.
 */
export async function watchForRuling(
  root: string,
  task: number,
  watch: RulingWatch,
  stop: AbortSignal,
  narrate: (line: string) => void = () => {}
): Promise<WatchResult> {
  const { deps } = watch
  const first = deps.readPauseState(root, task)
  if (first === null) return { kind: 'stopped' }
  let held: PauseState = first
  const isRateLimit = isSelfResumingPauseDetail(held.detail)
  const isOutage = isForgeOutagePauseDetail(held.detail)
  if (isRateLimit && held.escalationId === undefined)
    return { kind: 'refused', message: 'the forge rate-limit pause has no durable escalation to resolve' }
  let escalationId = escalationIdOfPause(held)
  // A cancel of a pause with no record moves it onto a record of its own: the watch follows it there.
  const followMovedPause = (): boolean => {
    if (held.escalationId !== undefined) return false
    const current = deps.readPauseState(root, task)
    if (current?.escalationId === undefined || current.pausedAt !== held.pausedAt) return false
    held = current
    escalationId = current.escalationId
    return true
  }
  /** The held pause's own answer: one given before it began, under the id it shares with an earlier pause, is none. */
  const readAnswer = (): ResolutionRecord | null => {
    followMovedPause()
    return answerOfPause<ResolutionRecord>(held, (of) => deps.readResolution(of, escalationId))
  }
  // An earlier pause's answer stands under this id, so there is nothing to claim and nothing to write over.
  const takenByEarlierPause = (): boolean => {
    const record = deps.readResolution(task, escalationId)
    return record !== null && !answersPause(held, record)
  }
  const tolerate = <T>(read: () => T, fallback: T): T => {
    try {
      return read()
    } catch (error) {
      narrate(`a forge read failed: ${error instanceof Error ? error.message : String(error)}; trying again`)
      return fallback
    }
  }
  const fenceCancelled = (epoch: number | null): void => {
    const fenced = (deps.fenceCancelledEffects ?? fenceCancelledEffects)(task, epoch)
    if (fenced.length > 0) narrate(`${fenced.length} started effect(s) of the cancelled task are fenced as uncertain`)
  }
  const isUsageLimit = isUsageLimitPauseDetail(held.detail)
  // The agent a sign-in pause waits for: that pause takes no retry budget and needs no ruling.
  const signedOut = signInAgentFromDetail(held.detail) as AgentName | null
  if (signedOut !== null) narrate(`${signedOut} is signed out; waiting for the sign-in, then resuming`)
  const now = watch.now ?? Date.now
  let rateLimitDeadline: number | null = null
  let waitMs: number | null = null
  if (isRateLimit) {
    const started = now()
    waitMs = engineRateLimitWaitMs(rateLimitResetFromDetail(held.detail), started)
    rateLimitDeadline = started + waitMs
    narrate(
      isOutage
        ? `GitHub did not answer: waiting until ${new Date(rateLimitDeadline).toISOString()} before resuming`
        : `GitHub rate limit: waiting until ${new Date(rateLimitDeadline).toISOString()} before resuming`
    )
  } else if (isUsageLimit) {
    const limitedAgent = usageLimitAgentFromDetail(held.detail)
    if (limitedAgent !== null && held.agent !== undefined && limitedAgent !== held.agent) {
      // The task was switched to another agent: the limit belongs to the old one, so nothing is waited out.
      narrate(`the usage limit is ${limitedAgent}'s and the task now runs on ${held.agent}; resuming without waiting`)
      waitMs = 0
    } else {
      waitMs = engineUsageLimitWaitMs(usageLimitResetFromDetail(held.detail), (watch.now ?? Date.now)())
    }
  }
  if (isUsageLimit && waitMs === null)
    narrate('the usage limit pause records no valid reset time; it stays until a ruling or a cancel')
  // A wait on a usage limit or a sign-in records its question again after each full hour since the pause. The hours
  // already over when this watch starts count as asked, and hours that passed unseen make one question between them.
  const asksAgain = (isUsageLimit && waitMs !== 0) || signedOut !== null
  const hoursWaited = (): number => Math.max(0, Math.floor((now() - Date.parse(held.pausedAt)) / ASK_AGAIN_MS))
  let hoursAsked = asksAgain ? hoursWaited() : 0
  // Every wait of this watch sleeps here, asking before the sleep: a wait that ends with it asks nothing more.
  const sleep = (ms: number, signal: AbortSignal): Promise<void> => {
    const hours = asksAgain && !signal.aborted ? hoursWaited() : 0
    if (hours > hoursAsked) {
      hoursAsked = hours
      try {
        // Only the pause's own id: the natural id may name an earlier pause's record at the same head.
        if (held.escalationId !== undefined) deps.askPersonAgain?.(task, held.escalationId)
      } catch (error) {
        narrate(
          `the question for this pause could not be recorded again: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
    return watch.sleep(ms, signal)
  }
  if (waitMs !== null) {
    if (isUsageLimit && waitMs > 0)
      narrate(`the agent's usage limit resets in ${waitMs} ms; waiting for the reset, then resuming`)
    const escalationPr = escalationPrOf(held)
    const resumeTag = isOutage ? 'forge-outage-reset' : isRateLimit ? 'rate-limit-reset' : 'usage-limit-reset'
    const authority = {
      authenticatedBy: 'driver-self',
      authenticatedFrom: `${escalationPr ?? `issue-${task}`}-${resumeTag}`
    }
    // A resolution read that fails is no evidence that none is held: it never lets the watch claim.
    const readResolutionNow = (): { read: true; record: ResolutionRecord | null } | { read: false } => {
      try {
        return { read: true, record: readAnswer() }
      } catch (error) {
        narrate(
          `the pause's resolution could not be read: ${error instanceof Error ? error.message : String(error)}; trying again`
        )
        return { read: false }
      }
    }
    let observedPr = held.prNumber
    const rateLimitRepository = (): string => {
      if (!watch.rateLimitRepository) throw new Error('the rate-limit watch has no bound repository')
      return watch.rateLimitRepository
    }
    // The pull request's state, or null when it could not be read: an unread state never lets the watch claim.
    const prStateNow = (signal: AbortSignal): PrOpenState | null | Promise<PrOpenState> => {
      try {
        if (!isRateLimit) {
          const readPrNumber = () => deps.readPauseState(root, task)?.prNumber ?? held.prNumber
          observedPr = tolerate(readPrNumber, held.prNumber) ?? observedPr
          return observedPr === null ? 'OPEN' : deps.fetchPrState(observedPr)
        }
        // The recorded number binds the resolution. Only branch discovery verifies the PR that gates recovery.
        const found = watch.fetchPrForBranch
          ? watch.fetchPrForBranch(held.branch, signal)
          : readRateLimitBranchPr(held.branch, rateLimitRepository(), signal)
        const observe = (pr: RateLimitPullRequest | null): PrOpenState => {
          observedPr = pr?.number ?? null
          return pr?.state ?? 'OPEN'
        }
        return found instanceof Promise ? found.then(observe) : observe(found)
      } catch (error) {
        narrate(`a forge read failed: ${error instanceof Error ? error.message : String(error)}; trying again`)
        return null
      }
    }
    const readPrWhileWatching = async (): Promise<PrOpenState | null | WatchResult> => {
      const read = new AbortController()
      try {
        const state = prStateNow(read.signal)
        if (!(state instanceof Promise)) return state
        const result = state.catch((error) => {
          if (!read.signal.aborted)
            narrate(`a forge read failed: ${error instanceof Error ? error.message : String(error)}; trying again`)
          return null
        })
        while (!stop.aborted) {
          const slice = new AbortController()
          const woke = await Promise.race([
            result,
            sleep(USAGE_LIMIT_WAIT_SLICE_MS, AbortSignal.any([stop, slice.signal])).then(() => undefined)
          ])
          slice.abort()
          if (stop.aborted) break
          const current = readResolutionNow()
          if (current.read && current.record?.decision === 'cancel') return { kind: 'cancelled' }
          if (current.read && current.record !== null) return { kind: 'consumed' }
          if (woke !== undefined) return current.read ? woke : null
        }
        return { kind: 'stopped' }
      } finally {
        read.abort()
      }
    }
    const endedOf = (state: PrOpenState | null): WatchResult | null => {
      if (state !== 'MERGED' && state !== 'CLOSED') return null
      return observedPr === null
        ? null
        : { kind: 'ended', state: state === 'MERGED' ? 'merged' : 'closed', pr: observedPr }
    }
    // The wait is slept in slices, so a cancel written during it ends the wait within one slice, and the pull
    // request is read now and then so a merge or close ends it too.
    let sincePrRead = 0
    for (
      let remaining = waitMs;
      remaining > 0;
      remaining = rateLimitDeadline === null ? remaining : rateLimitDeadline - now()
    ) {
      const slice = Math.min(remaining, USAGE_LIMIT_WAIT_SLICE_MS)
      await sleep(slice, stop)
      if (stop.aborted) return { kind: 'stopped' }
      remaining -= slice
      sincePrRead += slice
      const sliced = readResolutionNow()
      if (sliced.read && sliced.record?.decision === 'cancel') return { kind: 'cancelled' }
      if (sliced.read && sliced.record !== null) return { kind: 'consumed' }
      if (sincePrRead >= RULING_FORGE_WAIT_CEILING_MS) {
        sincePrRead = 0
        const state = await readPrWhileWatching()
        if (state !== null && typeof state === 'object') return state
        const ended = endedOf(state)
        if (ended !== null) return ended
      }
    }
    // The claim: only for a pause still held, on an open pull request, with no resolution recorded. A claim whose
    // call failed may still have recorded the driver's own resolution, so each retry reads it first.
    while (!stop.aborted) {
      const current = readResolutionNow()
      if (current.read) {
        const record = current.record
        if (record?.decision === 'cancel') return { kind: 'cancelled' }
        if (
          record?.decision === 'resume' &&
          record.authenticatedBy === authority.authenticatedBy &&
          record.authenticatedFrom === authority.authenticatedFrom
        )
          return { kind: 'recovered', escalationId }
        if (record !== null) return { kind: 'consumed' }
        const state = await readPrWhileWatching()
        if (state !== null && typeof state === 'object') return state
        const ended = endedOf(state)
        if (ended !== null) return ended
        if (state === 'OPEN') {
          try {
            if (takenByEarlierPause()) return { kind: 'recovered', escalationId }
            await deps.resolveEscalation(
              task,
              escalationId,
              escalationPr,
              'resume',
              authority.authenticatedBy,
              authority.authenticatedFrom
            )
            return { kind: 'recovered', escalationId }
          } catch (error) {
            if (error instanceof ReplayedResolutionError)
              return isRateLimit && error.existing?.decision === 'cancel' ? { kind: 'cancelled' } : { kind: 'consumed' }
            if (error instanceof WrongTargetResolutionError) return { kind: 'refused', message: error.message }
            // A resume that asks no Principal for anything has nothing to authenticate when the record is missing.
            if (error instanceof StaleEscalationError)
              return isRateLimit ? { kind: 'refused', message: error.message } : { kind: 'recovered', escalationId }
            narrate(
              `claiming the resolution failed: ${error instanceof Error ? error.message : String(error)}; reading it again`
            )
          }
        }
      }
      await sleep(isRateLimit ? Math.min(watch.pollMs, USAGE_LIMIT_WAIT_SLICE_MS) : watch.pollMs, stop)
    }
    return { kind: 'stopped' }
  }
  // An infrastructure or stale-driver pause needs no ruling while the task's durable budget holds: the watch resumes
  // it as the driver's own. A spent budget reports itself and falls through to the ruling the pause asks for; a
  // budget that cannot be read is a refusal, never a guess.
  const inputChange = watch.inputRecovery === true && isInputChangePause(held.reason)
  if ((isAutomaticRecoveryPause(held.reason) || inputChange) && !isUsageLimit && signedOut === null) {
    const spent = Math.max(
      deps.infrastructureRetries(task, root) ?? Number.POSITIVE_INFINITY,
      held.infrastructureRetries ?? 0
    )
    if (!Number.isFinite(spent))
      return {
        kind: 'refused',
        message: `task ${task}'s infrastructure retry budget cannot be read, so the pause is not resumed automatically; a Principal ruling continues it`
      }
    if (spent >= MAX_INFRASTRUCTURE_RETRIES) {
      narrate(
        `the task's ${MAX_INFRASTRUCTURE_RETRIES} automatic infrastructure retries are spent (${spent} of ${MAX_INFRASTRUCTURE_RETRIES}); the pause now waits for a Principal ruling`
      )
      // A pause with no id of its own has no record to read here: the writer below records it, and asks then.
      try {
        if (held.escalationId !== undefined) deps.askAboutUnretriedPause?.(task, held.escalationId)
      } catch (error) {
        narrate(
          `the question for this pause could not be recorded: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    } else {
      const escalationPr = escalationPrOf(held)
      const authority = {
        authenticatedBy: 'driver-self',
        authenticatedFrom: `${escalationPr ?? `issue-${task}`}-${inputChange ? 'input-change' : 'infrastructure-retry'}`
      }
      narrate(
        inputChange
          ? `automatic input recovery ${spent} of ${MAX_INFRASTRUCTURE_RETRIES}: the ${held.reason} pause resumes with no ruling, on the inputs as they read now`
          : `automatic retry ${spent} of ${MAX_INFRASTRUCTURE_RETRIES}: resuming the ${held.reason} pause with no ruling`
      )
      // One wait before the retry, so a cancel or a merge during it is read before anything is claimed.
      await sleep(watch.pollMs, stop)
      // A code host that cannot be reached is waited for, with no limit: nothing is claimed until it answers.
      const hostWait = codeHostWait(now, narrate)
      while (!stop.aborted) {
        let record: ResolutionRecord | null
        try {
          record = readAnswer()
        } catch (error) {
          narrate(
            `the pause's resolution could not be read: ${error instanceof Error ? error.message : String(error)}; trying again`
          )
          await sleep(watch.pollMs, stop)
          continue
        }
        if (record?.decision === 'cancel') return { kind: 'cancelled' }
        if (
          record?.decision === 'resume' &&
          record.authenticatedBy === authority.authenticatedBy &&
          record.authenticatedFrom === authority.authenticatedFrom
        )
          return { kind: 'recovered', escalationId }
        if (record !== null) return { kind: 'consumed' }
        // The pull request must be read as open: a merged or closed one ends the watch, an unread one claims nothing.
        const pr = tolerate(() => deps.readPauseState(root, task)?.prNumber ?? held.prNumber, held.prNumber)
        if (pr !== null) {
          let state: PrOpenState
          try {
            state = deps.fetchPrState(pr)
          } catch (error) {
            // A read stopped at its time limit is no answer, so it never ends a running wait.
            if (isGitHubConnectionFailure(error) || (hostWait.running() && isStoppedRead(error)))
              hostWait.unreached(error)
            else {
              hostWait.answered()
              narrate(`a forge read failed: ${error instanceof Error ? error.message : String(error)}; trying again`)
            }
            await sleep(watch.pollMs, stop)
            continue
          }
          hostWait.answered()
          if (state === 'MERGED' || state === 'CLOSED')
            return { kind: 'ended', state: state === 'MERGED' ? 'merged' : 'closed', pr }
        } else {
          // No pull request to read: the task Issue is read, only to learn that the code host answers.
          try {
            await deps.fetchNewestIssueRulingOrdinal(task)
          } catch (error) {
            // Only a connection failure begins this wait: any other failure of this read, a first read stopped at
            // its time limit included, leaves the resume to go on. A stopped read never ends a wait already running.
            if (isGitHubConnectionFailure(error) || (hostWait.running() && isStoppedRead(error))) {
              hostWait.unreached(error)
              await sleep(watch.pollMs, stop)
              continue
            }
          }
          hostWait.answered()
        }
        try {
          if (takenByEarlierPause()) return { kind: 'recovered', escalationId }
          await deps.resolveEscalation(
            task,
            escalationId,
            escalationPr,
            'resume',
            authority.authenticatedBy,
            authority.authenticatedFrom
          )
          return { kind: 'recovered', escalationId }
        } catch (error) {
          if (error instanceof ReplayedResolutionError) return { kind: 'consumed' }
          if (error instanceof WrongTargetResolutionError) return { kind: 'refused', message: error.message }
          if (error instanceof StaleEscalationError) return { kind: 'recovered', escalationId }
          narrate(
            `claiming the resolution failed: ${error instanceof Error ? error.message : String(error)}; reading it again`
          )
          await sleep(watch.pollMs, stop)
        }
      }
      return { kind: 'stopped' }
    }
  }
  // A pause raised while the code host was down has no escalation record. Its natural id may belong to an earlier
  // pause at the same head, whose record and resolution this pause must never read, so nothing is read under it: the
  // watch writes the record once the host answers, under the id the writer returns.
  const late = watch.lateEscalation
  const readAround = deps.fetchRulingOrdinalsAround
  let recordPending = late !== undefined && readAround !== undefined && held.escalationId === undefined
  // A ruling "newer than the pause" is measured from the ordinal the escalation was raised under.
  let baseline: number | null = recordPending
    ? null
    : tolerate(() => deps.readEscalationRecord(task, escalationId)?.rulingOrdinal ?? null, null)
  // The first forge read is due at once; each later one waits as long as the last or twice as long, up to the ceiling.
  let forgeWaitMs = watch.pollMs
  let sinceForgeReadMs = forgeWaitMs
  // What this watch last passed to a resume claim: a claim whose call failed may still have recorded it, and a
  // resolution holding the same authority is then this watch's own, not another claimant's.
  let claimed: { authenticatedBy: string; authenticatedFrom: string; decision?: 'cancel' } | null = null
  const isOwnResume = (record: ResolutionRecord | null): boolean =>
    claimed !== null &&
    record?.decision === 'resume' &&
    record.authenticatedBy === claimed.authenticatedBy &&
    record.authenticatedFrom === claimed.authenticatedFrom
  // A sign-in pause resumes as the driver's own once the agent is signed in again, or the task moved to the other
  // agent; only on a pull request read as open and a resolution read as absent, so a failed read claims nothing.
  const claimAfterSignIn = async (agent: AgentName, pr: number | null): Promise<WatchResult | null> => {
    const runsOn = tolerate(() => deps.readPauseState(root, task)?.agent, held.agent)
    const switched = runsOn !== undefined && runsOn !== agent
    if (!switched && !(watch.signedInAgain ?? signedInAgain)(agent, held.pausedAt)) return null
    try {
      if (readAnswer() !== null) return null
      if (pr !== null) {
        const state = deps.fetchPrState(pr)
        if (state === 'MERGED' || state === 'CLOSED')
          return { kind: 'ended', state: state === 'MERGED' ? 'merged' : 'closed', pr }
      }
    } catch (error) {
      narrate(
        `a read before the resume failed: ${error instanceof Error ? error.message : String(error)}; trying again`
      )
      return null
    }
    const escalationPr = escalationPrOf(held)
    const authority = {
      authenticatedBy: 'driver-self',
      authenticatedFrom: `${escalationPr ?? `issue-${task}`}-sign-in`
    }
    claimed = authority
    narrate(
      switched
        ? `${agent} is signed out and the task now runs on ${runsOn}; resuming without waiting`
        : `${agent} is signed in again; resuming`
    )
    try {
      if (takenByEarlierPause()) return { kind: 'recovered', escalationId }
      await deps.resolveEscalation(
        task,
        escalationId,
        escalationPr,
        'resume',
        authority.authenticatedBy,
        authority.authenticatedFrom
      )
      return { kind: 'recovered', escalationId }
    } catch (error) {
      if (error instanceof ReplayedResolutionError) return { kind: 'consumed' }
      if (error instanceof WrongTargetResolutionError) return { kind: 'refused', message: error.message }
      if (error instanceof StaleEscalationError) return { kind: 'recovered', escalationId }
      narrate(`claiming the resolution failed: ${error instanceof Error ? error.message : String(error)}; trying again`)
      return null
    }
  }
  // A line at least every ten minutes on the watch's own clock, so a stalled watch shows in the driver log.
  const watchStartedAt = now()
  let lastHeartbeatAt = watchStartedAt
  let lastForgeAnswerAt: number | null = null
  const rulingSource = ((): string => {
    const escalationPr = escalationPrOf(held)
    return escalationPr === null
      ? `the comments of task Issue #${task}`
      : `the comments of pull request #${escalationPr}`
  })()
  while (!stop.aborted) {
    // The next tick is one poll away, so the line is due once waiting for it would pass the interval.
    if (now() - lastHeartbeatAt + watch.pollMs >= RULING_WATCH_HEARTBEAT_MS) {
      lastHeartbeatAt = now()
      narrate(
        `still watching for a ruling in ${rulingSource}; the last forge read that answered: ${
          lastForgeAnswerAt === null ? 'none yet' : new Date(lastForgeAnswerAt).toISOString()
        }`
      )
    }
    // A pause moved onto a record of its own needs none written late.
    if (recordPending && tolerate(followMovedPause, false)) recordPending = false
    const resolution = recordPending ? null : tolerate(readAnswer, null)
    if (resolution?.decision === 'cancel') {
      // Another process's cancel fences its own effects and reports what it fenced.
      if (
        claimed?.decision !== 'cancel' ||
        resolution.authenticatedBy !== claimed.authenticatedBy ||
        resolution.authenticatedFrom !== claimed.authenticatedFrom
      )
        return { kind: 'cancelled' }
      // This watch's claim failed after recording the cancel, so its effects may not be fenced yet.
      try {
        fenceCancelled(null)
        return { kind: 'cancelled', byRuling: true }
      } catch (error) {
        narrate(
          `the cancelled task's effects could not be fenced: ${error instanceof Error ? error.message : String(error)}; trying again`
        )
        await sleep(watch.pollMs, stop)
        continue
      }
    }
    if (isOwnResume(resolution))
      return { kind: claimed?.authenticatedBy === 'driver-self' ? 'recovered' : 'ruled', escalationId }
    if (resolution !== null) return { kind: 'consumed' }
    // The pause's pull request, read again each tick so a pause bound to one since it was raised is watched too.
    const pr = tolerate(() => deps.readPauseState(root, task)?.prNumber ?? held.prNumber, held.prNumber)
    if (signedOut !== null && !recordPending) {
      const outcome = await claimAfterSignIn(signedOut, pr)
      if (outcome !== null) return outcome
    }
    // The forge is read only when its wait has run out; the local reads above keep the configured interval.
    if (sinceForgeReadMs < forgeWaitMs) {
      await sleep(watch.pollMs, stop)
      sinceForgeReadMs += watch.pollMs
      continue
    }
    sinceForgeReadMs = 0
    // A failed read grows the wait like an idle one; one that says the rate limit is spent waits the full ceiling.
    let rateLimited = false
    const forgeRead = async <T>(read: () => T | Promise<T>, fallback: T): Promise<T> => {
      try {
        const answer = await read()
        lastForgeAnswerAt = now()
        return answer
      } catch (error) {
        rateLimited ||= isGitHubRateLimitError(error)
        narrate(`a forge read failed: ${error instanceof Error ? error.message : String(error)}; trying again`)
        return fallback
      }
    }
    forgeWaitMs = Math.max(forgeWaitMs, Math.min(Math.max(RULING_FORGE_WAIT_CEILING_MS, watch.pollMs), forgeWaitMs * 2))
    let ended: WatchResult | null = null
    if (pr !== null) {
      const state = await forgeRead(() => deps.fetchPrState(pr), 'OPEN' as PrOpenState)
      if (state === 'MERGED') ended = { kind: 'ended', state: 'merged', pr }
      if (state === 'CLOSED') ended = { kind: 'ended', state: 'closed', pr }
    }
    if (ended !== null) return ended
    let newest: number | null
    if (recordPending && late !== undefined && readAround !== undefined) {
      // The ordinal the record binds comes from the rulings created at or before the pause; the newest ruling is
      // compared in the same poll, so one posted before the record existed still resumes the run.
      const pausedAt = held.pausedAt
      const pr = escalationPrOf(held)
      const around = await forgeRead(() => readAround(pr === null ? { issue: task } : { pr }, pausedAt), null)
      let versions: LateEscalationVersions | null = null
      if (around !== null) {
        try {
          versions = await late.versions()
        } catch (error) {
          narrate(`a forge read failed: ${error instanceof Error ? error.message : String(error)}; trying again`)
        }
      }
      newest = null
      if (around !== null && versions !== null) {
        try {
          held = late.write(held, versions, around.atPause)
          escalationId = escalationIdOfPause(held)
          recordPending = false
          baseline = around.atPause
          newest = around.newest
        } catch (error) {
          narrate(
            `the escalation record could not be written: ${error instanceof Error ? error.message : String(error)}; trying again`
          )
        }
      }
    } else newest = await forgeRead(() => rulingOrdinalOf(deps, held, task), null)
    if (newest !== null) baseline ??= newest
    // The kind is read by the identity the claim records, so the kind and the number belong to one comment.
    let ruling: { from: string; kind: NonNullable<Awaited<ReturnType<typeof fetchRulingKind>>> } | null = null
    if (newest !== null && baseline !== null && newest > baseline) {
      const from = authenticatedFromOrdinal(held, task, newest)
      const kind = await forgeRead(() => (deps.fetchRulingKind ?? fetchRulingKind)(from), null)
      if (kind === null) narrate(`the kind of ruling ${from} cannot be read; nothing is claimed until it can`)
      else ruling = { from, kind }
    }
    const author = ruling === null ? undefined : await forgeRead(() => rulingAuthorOf(deps, held, task), undefined)
    if (rateLimited) forgeWaitMs = Math.max(RULING_FORGE_WAIT_CEILING_MS, watch.pollMs)
    if (ruling !== null && author !== undefined) {
      const authority = {
        authenticatedBy: author ?? 'unknown-principal',
        authenticatedFrom: ruling.from
      }
      if (stop.aborted) return { kind: 'stopped' }
      const decision = ruling.kind === 'cancel' ? 'cancel' : 'resume'
      // Set before the call: a resolution the call records stays this watch's own even when the call then throws.
      claimed = decision === 'cancel' ? { ...authority, decision } : authority
      try {
        const resolved = await deps.resolveEscalation(
          task,
          escalationId,
          escalationPrOf(held),
          decision,
          authority.authenticatedBy,
          authority.authenticatedFrom
        )
        if (decision === 'resume') return { kind: 'ruled', escalationId }
        fenceCancelled(resolved.epoch)
        return { kind: 'cancelled', byRuling: true }
      } catch (error) {
        if (error instanceof ReplayedResolutionError) return { kind: 'consumed' }
        if (error instanceof StaleEscalationError || error instanceof WrongTargetResolutionError)
          return { kind: 'refused', message: error.message }
        narrate(
          `claiming the resolution failed: ${error instanceof Error ? error.message : String(error)}; trying again`
        )
      }
    }
    await sleep(watch.pollMs, stop)
    sinceForgeReadMs += watch.pollMs
  }
  return { kind: 'stopped' }
}

export interface ResumeRequest {
  /** The pull request whose `Closes` line names the task. */
  pr: number
  /** The agent the Principal asks for; absent takes the pause's own. */
  agent?: AgentName
}

export interface ResumeClaim {
  task: number
  agent: AgentName
  by: 'principal' | 'driver'
  held: PauseState
  escalationId: string
  /** True when the resolution had already been consumed by an earlier run: this resume attaches rather than claims. */
  attached: boolean
}

/**
 * Everything `--resume <pr>` settles before it runs anything: the task from the pull request's `Closes` line, the
 * held pause, the agent, and the authenticated resolution, claimed at most once. A refusal throws with the reason.
 * A resolution an earlier run already consumed as `resume` attaches instead of refusing.
 */
export async function claimResume(root: string, request: ResumeRequest, deps: ResumeDeps): Promise<ResumeClaim> {
  const refuse = (detail: string): never => {
    throw new Error(`run-engine --resume: ${detail}`)
  }
  const { pr } = request
  const task = deps.taskFromPrBody(deps.fetchPrBody(pr))
  if (task === null) return refuse(`PR #${pr}'s body carries no \`Closes #N\` reference — cannot derive its task.`)
  // A start held by the task's Issue is refused here, before a ruling is read or used up.
  const blocked = (await deps.startRefusal?.(task)) ?? null
  if (blocked !== null) return refuse(blocked)
  // Refused before anything is read or consumed: a pause the removed runner recorded cannot be continued.
  const otherRunner = deps.removedRunnerRefusal?.(root, task) ?? null
  if (otherRunner !== null) return refuse(otherRunner)
  const driver = deps.liveDriver(root, task)
  if (driver !== null) return refuse(refusal(task, driver))
  let held = deps.readPauseState(root, task)
  if (held === null) return refuse(`no held pause state found for task ${task} (PR #${pr}) — nothing to resume.`)
  const bindsToPr = held.prNumber === null
  if (held.prNumber === null) {
    // A pause raised before any pull request existed belongs to the open pull request on its own branch, and to no other.
    const open = deps.findOpenPrForBranch(held.branch)
    if (open?.number !== pr)
      return refuse(
        `task ${task}'s held pause state records no pull request and PR #${pr} is not the open pull request on its branch \`${held.branch}\`.`
      )
  }
  if (!bindsToPr && held.prNumber !== pr)
    return refuse(`task ${task}'s held pause state names PR #${held.prNumber}, not PR #${pr}.`)
  if (held.agent !== undefined && held.agent !== 'claude' && held.agent !== 'codex')
    return refuse(`held pause state carries invalid agent '${held.agent}' — expected claude or codex.`)
  const recorded = held.agent as AgentName | undefined
  if (request.agent !== undefined && recorded !== undefined && request.agent !== recorded)
    return refuse(
      `task ${task} paused on ${recorded}, and the Engine continues a run on the agent it started with; asked for ${request.agent}; to continue it on ${request.agent}, run \`${taskSwitchCommand(task, request.agent)}\` first.`
    )
  const agent = request.agent ?? recorded
  if (agent === undefined) return refuse('this pause does not record an agent; retry once with --agent <claude|codex>.')

  const escalationPr = escalationPrOf(held)
  let escalationId = escalationIdOfPause(held)
  const paused = held
  const answerNow = () => answerOfPause<ResolutionRecord>(paused, (of) => deps.readResolution(of, escalationId))
  const resolved = answerNow()
  if (resolved?.decision === 'cancel') return refuse('the pause was cancelled.')
  if (resolved?.decision === 'resume') {
    if (bindsToPr) held = deps.bindPauseToPullRequest(root, held, pr)
    return {
      task,
      agent,
      held,
      escalationId,
      attached: true,
      by: resolved.authenticatedBy === 'driver-self' ? 'driver' : 'principal'
    }
  }
  const retriesSoFar = Math.max(
    deps.infrastructureRetries(task, root) ?? Number.POSITIVE_INFINITY,
    held.infrastructureRetries ?? 0
  )
  const hostRepair = isHostRepairPause(held.reason)
  const bare = hostRepair || (isAutomaticRecoveryPause(held.reason) && retriesSoFar < MAX_INFRASTRUCTURE_RETRIES)
  if (!bare && deps.readEscalationRecord(task, escalationId) === null) {
    const stale = new StaleEscalationError(
      task,
      escalationId,
      'no escalation record was ever written for it, or it could not be read'
    )
    return refuse(`${stale.message}. ${missingEscalationNextStep(held, false)}`)
  }
  const source = escalationPr === null ? `Issue #${task}` : `PR #${pr}`
  /** Set when an earlier pause's answer stands under this pause's id: the ordinal its own record is raised under. */
  let moveUnder: number | undefined
  if (!bare) {
    const rulings = escalationPr === null ? await deps.fetchIssueRulings(task) : deps.fetchRulings(pr)
    if (rulings.length === 0)
      return refuse(
        `${source} carries no Principal ruling comment yet — nothing to resume from. Continuing task ${task} needs a Principal ruling posted on ${source}; then run \`run-engine --resume ${pr}\`.`
      )
  }
  const authenticatedBy = bare
    ? 'driver-self'
    : ((escalationPr === null ? await deps.fetchNewestIssueRulingAuthor(task) : deps.fetchNewestRulingAuthor(pr)) ??
      'unknown-principal')
  // Read once: the ordinal this resume is authenticated by is the one checked against the pause.
  const ordinal = bare ? 0 : await rulingOrdinalOf(deps, held, task)
  const authenticatedFrom = bare
    ? `${pr}-${hostRepair ? 'host-repaired' : 'infrastructure-retry'}`
    : authenticatedFromOrdinal(held, task, ordinal)
  if (!bare) {
    // A resume that needs a ruling goes on only past a ruling whose kind is read and is not `cancel`.
    let kind: Awaited<ReturnType<typeof fetchRulingKind>>
    let unread = ''
    try {
      kind = await (deps.fetchRulingKind ?? fetchRulingKind)(authenticatedFrom)
    } catch (error) {
      kind = null
      unread = ` (${error instanceof Error ? error.message : String(error)})`
    }
    if (kind === null)
      return refuse(
        `the kind of the newest Principal ruling on ${source} (${authenticatedFrom}) cannot be read${unread}, so task ${task} is not resumed and no decision is recorded; retry once it can be read.`
      )
    if (kind === 'cancel')
      return refuse(
        `task ${task} was cancelled: the newest Principal ruling on ${source} (${authenticatedFrom}) is of the kind \`cancel\`. Nothing is resumed and no decision is recorded.`
      )
    const consumedWhileReading = answerNow()
    if (consumedWhileReading !== null)
      return refuse(new ReplayedResolutionError(task, escalationId, consumedWhileReading).message)
    if (paused.escalationId === undefined) {
      const readAround = deps.fetchRulingOrdinalsAround ?? fetchRulingOrdinalsAround
      const recordedOrdinal = deps.readEscalationRecord(task, escalationId)?.rulingOrdinal ?? 0
      const baseline = await rulingBaselineOfPause(paused, recordedOrdinal, readAround)
      if (ordinal <= baseline)
        return refuse(
          `the newest Principal ruling on ${source} (ordinal ${ordinal}) is no newer than this pause, so nothing authenticates continuing task ${task}; post a ruling on ${source}, then run \`run-engine --resume ${pr}\`.`
        )
      const recorded = deps.readResolution(task, escalationId)
      if (recorded !== null && !answersPause(paused, recorded)) moveUnder = baseline
    }
  }
  try {
    if (moveUnder !== undefined) {
      const move = deps.reraiseSpentEscalation ?? reraiseSpentEscalation
      escalationId = move(root, paused, escalationId, undefined, moveUnder) ?? escalationId
      held = deps.readPauseState(root, task) ?? held
    }
    await deps.resolveEscalation(task, escalationId, escalationPr, 'resume', authenticatedBy, authenticatedFrom)
    if (bindsToPr) held = deps.bindPauseToPullRequest(root, held, pr)
    return { task, agent, held, escalationId, attached: false, by: bare ? 'driver' : 'principal' }
  } catch (error) {
    if (error instanceof WrongTargetResolutionError) return refuse(error.message)
    if (error instanceof StaleEscalationError) {
      // A bare resume asks no Principal for anything, so a missing record leaves nothing to authenticate.
      if (!bare) return refuse(`${error.message}. ${missingEscalationNextStep(held, false)}`)
      if (bindsToPr) held = deps.bindPauseToPullRequest(root, held, pr)
      return { task, agent, held, escalationId, attached: true, by: 'driver' }
    }
    if (error instanceof ReplayedResolutionError) {
      // The answer under this id is an earlier pause's: as with no record, a bare resume has nothing to claim.
      if (bare && error.existing && !answersPause(held, error.existing)) {
        if (bindsToPr) held = deps.bindPauseToPullRequest(root, held, pr)
        return { task, agent, held, escalationId, attached: true, by: 'driver' }
      }
      if (error.raced || error.existing?.decision !== 'resume') return refuse(error.message)
      if (bindsToPr) held = deps.bindPauseToPullRequest(root, held, pr)
      return {
        task,
        agent,
        held,
        escalationId,
        attached: true,
        by: error.existing.authenticatedBy === 'driver-self' ? 'driver' : 'principal'
      }
    }
    throw error
  }
}

/**
 * The command that sets a task's checkpoint aside so the next run starts on `agent`, in the command-line form the
 * repository can run: its root is the working directory's git top level, else the working directory itself.
 */
export const taskSwitchCommand = (task: number, agent: string): string => {
  const root = gitToplevel(process.cwd()) ?? process.cwd()
  return `${briefCliInvocation(detectVendoredVinaya(root), root)} task switch --issue ${task} --agent ${agent}`
}

/** The model a resume runs with: the one `--model` names, else the one the run's checkpoint recorded, else the vendor's default. */
export function resumeModel(explicit: string | undefined, recorded: string | undefined): string | undefined {
  if (explicit !== undefined && explicit !== '') return explicit
  return recorded !== undefined && recorded !== '' ? recorded : undefined
}

/** The effort a resume runs at: the one `--effort` names, else the one the run's checkpoint recorded, else `medium`. */
export function resumeEffort(
  explicit: DispatchEffort | undefined,
  recorded: string | null | undefined
): DispatchEffort {
  if (explicit !== undefined) return explicit
  return isDispatchEffort(recorded) ? recorded : DEFAULT_DISPATCH_EFFORT
}

// --- recovery --------------------------------------------------------------------

export interface RecoveryDeps {
  /** The task's open pull request number, or null. */
  prNumber: () => number | null
  /** The round journal rebuilt from Principal-authored forge comments and the review-gate verdict. */
  fetchLoopHistory: (prNumber: number | null) => ReconstructedJournal | Promise<ReconstructedJournal>
  /** The loop state the history seeds. */
  loopState: () => LoopState
  /** The recorded prior Developer launch. */
  readLaunch: () => ParsedLaunch
  launchDeps: ReconcileLaunchDeps
  /** The newest held verdict pair that is clean, or null. */
  heldVerdict: () => HeldCleanVerdict | null
  /** The manifest of the head as it stands now; null when it cannot be built. */
  currentManifest: () => ReviewInputManifest | null | Promise<ReviewInputManifest | null>
  patchIdOf?: (sha: string) => string | null
}

export interface Recovery {
  launch: LaunchReconciliation
  state: LoopState
  /** True when the forge journal has rounds that are not yet concluded, so the next round is numbered after them. */
  historyApplies: boolean
  nextRound: number | null
  /** A held clean verdict still bound to the current head by the manifest comparison. */
  held: HeldCleanVerdict | null
  /** Set when a prior launch forbids another: the runner dispatches nothing. */
  refusal: string | null
}

/** The launch deps a real host reads liveness and identity with. */
export function realLaunchDeps(
  snapshot: ReconcileLaunchDeps['getProcessSnapshot'],
  terminate: ReconcileLaunchDeps['terminateChild']
): ReconcileLaunchDeps {
  return {
    isPidAlive: isDriverPidAlive,
    hostname: () => hostname(),
    getProcessSnapshot: snapshot,
    terminateChild: terminate,
    selfPid: () => process.pid
  }
}

/**
 * What a re-run reads before it dispatches anything: the prior Developer launch, reconciled; the round journal,
 * rebuilt from the forge; and any held clean verdict that still covers the head. The Vinaya Log is never read.
 */
export async function recoverRun(deps: RecoveryDeps): Promise<Recovery> {
  const parsed = deps.readLaunch()
  // An abandoned child is reaped before the reconciliation, so it never races the worker it hands continuity to.
  if (parsed.status === 'ok' && parsed.record.childPid !== null) {
    if (classifyChildLiveness(parsed.record, deps.launchDeps) === 'orphaned')
      deps.launchDeps.terminateChild(parsed.record.childPid)
  }
  const launch = reconcileLaunch(parsed, { requireContinuity: true }, deps.launchDeps)
  const prNumber = deps.prNumber()
  const seeded = await seedLoopHistory({
    fetchLoopHistory: deps.fetchLoopHistory,
    prNumber,
    state: deps.loopState()
  })
  const refusal =
    launch.kind === 'live'
      ? `the Developer's prior launch (pid ${launch.record.childPid}) is still running; a second worker must never race the first`
      : launch.kind === 'pause'
        ? launch.detail
        : null
  let held: HeldCleanVerdict | null = null
  const candidate = refusal === null && prNumber !== null ? deps.heldVerdict() : null
  const current = candidate ? await deps.currentManifest() : null
  // The head the pair judged counts as much as a moved one: either binds only through the one manifest comparison,
  // so a matching sha with a moved brief, objectives, policy, base or scope ruling is still no approval.
  if (candidate && current) {
    // A held record written before manifest v2 has no protocol or pause-ruling slots: it is compared in its own legacy mode.
    const comparable: ReviewInputManifest =
      candidate.manifest.manifestVersion === undefined
        ? {
            headSha: current.headSha,
            baseSha: current.baseSha,
            briefHash: current.briefHash,
            objectivesVersion: current.objectivesVersion,
            rulingOrdinal: current.rulingOrdinal,
            policyDigest: current.policyDigest
          }
        : current
    const binding = compareManifest(manifestAsEchoed(candidate.manifest), comparable, deps.patchIdOf)
    if (binding.bound) held = candidate
  }
  return {
    launch,
    state: seeded.state,
    historyApplies: seeded.historyApplies,
    nextRound: seeded.historyApplies ? nextRoundNumber(seeded.loopHistory.rounds) : null,
    held,
    refusal
  }
}

// --- role ceilings ----------------------------------------------------------------

/** The Flow's agent roles and the dispatch role whose ceiling each launches under. */
const CEILING_ROLE = {
  developer: 'developer',
  'code-reviewer': 'code-reviewer',
  'security-reviewer': 'security'
} as const

/** Each Flow role's launch ceiling, as `resolveDispatchTimeoutMs` gives it for the dispatch config. */
export function roleTimeouts(
  config: { timeoutMs?: number; reviewerTimeoutMs?: number } | undefined
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(CEILING_ROLE).map(([role, dispatchRole]) => [role, resolveDispatchTimeoutMs(dispatchRole, config)])
  )
}

// --- provider usage limits ---------------------------------------------------------

/**
 * Wraps a spawn function so each agent launch's stdout is read, when the launch ends, the way the standalone dispatch
 * reads it (`detectUsageLimit`): a launch that ended on the vendor's usage limit is reported to `onLimit` with the
 * reset it named. A launch that ended on a refused sign-in (`detectSignInRefusal`) is reported to
 * `onSignInRefused`. The launch itself is unchanged.
 */
export function withUsageLimitWatch(
  spawnFn: SpawnFn,
  agent: AgentName,
  onLimit: (limit: UsageLimit) => void,
  now: () => number = Date.now,
  onSignInRefused: () => void = () => {}
): SpawnFn {
  return (command, args, options) => {
    const child = spawnFn(command, args, options)
    let stdout = ''
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.on('close', (code) => {
      const limit = detectUsageLimit(agent, stdout, code, now())
      if (limit !== null) onLimit(limit)
      else if (detectSignInRefusal(agent, stdout, code, now())) onSignInRefused()
    })
    return child
  }
}

// --- no orphaned agent -------------------------------------------------------------

export interface ChildReaper {
  /** Spawns through `base`, each agent as the leader of a process group of its own. */
  spawnFn: SpawnFn
  /** The process groups launched so far. */
  groups: () => readonly number[]
  /** Terminates every launched group that still has a member: the graceful signal, then the forced one after `graceMs`. */
  reap: (graceMs?: number) => Promise<void>
}

const groupAlive = (pgid: number): boolean => {
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}

const signalGroup = (pgid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(-pgid, signal)
  } catch {
    // Already gone.
  }
}

/** One agent process group a runner launched, as its group file records it: the group id and its leader's start time. */
export interface RecordedGroup {
  pgid: number
  /** The leader's start time as `liveStartTime` reads it; null when it could not be read at launch. */
  startedAt: string | null
}

/** Reads a process's start time; the live read unless a test supplies its own. */
export type StartTimeOf = (pid: number) => string | null

/**
 * The kernel's start time of `pid` where `/proc` has it: field 22 of `/proc/<pid>/stat`, in clock ticks since
 * boot, fixed for the life of the process. Linux `ps` derives `lstart` from the current time minus the uptime,
 * so two reads of one process can differ by a second and a live agent would read as a reused pid. Elsewhere
 * (macOS) `ps` reports a fixed `lstart`.
 */
export const liveStartTime: StartTimeOf = (pid) => {
  let stat: string
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  } catch {
    return getProcessSnapshot(pid)?.startedAt ?? null
  }
  // The fields after the parenthesised command name, which may itself hold spaces: state is field 3.
  const ticks = stat
    .slice(stat.lastIndexOf(')') + 2)
    .split(' ')
    .at(22 - 3)
  return ticks === undefined ? null : `ticks:${ticks}`
}

function readGroupFile(path: string): RecordedGroup[] {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is RecordedGroup =>
            typeof entry?.pgid === 'number' && (typeof entry.startedAt === 'string' || entry.startedAt === null)
        )
      : []
  } catch {
    return []
  }
}

/** Ends each group: the graceful signal, then the forced one to any member left after `graceMs`. */
async function endGroups(groups: readonly number[], graceMs: number): Promise<void> {
  for (const pgid of groups) signalGroup(pgid, 'SIGTERM')
  const deadline = Date.now() + graceMs
  while (groups.some(groupAlive) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  for (const pgid of groups) if (groupAlive(pgid)) signalGroup(pgid, 'SIGKILL')
}

function plainSpawn(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  return spawn(command, args, {
    ...options,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe']
  }) as unknown as SpawnedProcessLike
}

/**
 * The gate an agent is held at: it reads one line from descriptor 3 and replaces itself with the agent (same pid,
 * same start time) only when that line is `go`. A launcher that dies before releasing it closes the pipe, and the
 * gate exits without running the agent.
 */
const AGENT_GATE = 'IFS= read -r go <&3 && [ "$go" = go ] || exit 125; exec 3<&-; exec "$@"'

function gatedSpawn(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
): { child: SpawnedProcessLike; release: () => void } {
  const child = spawn('/bin/sh', ['-c', AGENT_GATE, 'vinaya-agent-gate', command, ...args], {
    ...options,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe']
  })
  const gate = child.stdio[3] as Writable
  // The gate may already be gone (killed before release); its pipe error is that exit, reported by the child.
  gate.on('error', () => {})
  return { child: child as unknown as SpawnedProcessLike, release: () => gate.end('go\n') }
}

/**
 * True when `command` names a file the gate's `exec` can run. A command that cannot be found is launched without
 * the gate, so it fails the way a direct launch does (a spawn error), not as the gate's exit status.
 */
function isResolvable(command: string, options: { cwd: string; env: NodeJS.ProcessEnv }): boolean {
  const runnable = (path: string) => {
    try {
      accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  if (command.includes('/')) return runnable(resolvePath(options.cwd, command))
  return (options.env.PATH ?? '')
    .split(delimiter)
    .some((dir) => dir !== '' && runnable(join(resolvePath(options.cwd, dir), command)))
}

/**
 * Wraps a spawn function so every agent starts in a process group of its own, and records the group. The
 * executor's abort signals only the agent it spawned, so what that agent started would outlive a halted run;
 * `reap` ends the whole group. With a `groupFile`, each group is also written to that file in the run's folder
 * as it is launched, and cleared once reaped, so a runner that dies without reaping leaves a record the next
 * runner ends them by (`reapAbandonedGroups`).
 */
export function createChildReaper(
  base?: SpawnFn,
  record: { groupFile?: string; startTimeOf?: StartTimeOf } = {}
): ChildReaper {
  const launched = new Map<number, string | null>()
  // With a group file and the real launcher, an agent starts held at a gate and runs only once its group is
  // recorded: a runner killed between the launch and the record would otherwise leave a working agent no later
  // runner knows to end.
  const gated = base === undefined && record.groupFile !== undefined
  const launch: SpawnFn = base ?? ((command, args, options) => plainSpawn(command, args, options))
  const writeRecord = (): void => {
    if (record.groupFile === undefined) return
    const groups: RecordedGroup[] = [...launched].map(([pgid, startedAt]) => ({ pgid, startedAt }))
    writeFileSync(record.groupFile, `${JSON.stringify(groups)}\n`, { mode: 0o600 })
  }
  const spawnFn: SpawnFn = (command, args, options) => {
    const held = gated && isResolvable(command, options) ? gatedSpawn(command, args, options) : null
    const child = held?.child ?? launch(command, args, { ...options, detached: true } as typeof options)
    const pid = (child as { pid?: unknown }).pid
    if (typeof pid === 'number') {
      launched.set(pid, record.groupFile === undefined ? null : (record.startTimeOf ?? liveStartTime)(pid))
      writeRecord()
    }
    held?.release()
    return child
  }
  return {
    spawnFn,
    groups: () => [...launched.keys()],
    reap: async (graceMs = 2000) => {
      await endGroups([...launched.keys()].filter(groupAlive), graceMs)
      launched.clear()
      writeRecord()
    }
  }
}

/**
 * Ends the agent process groups a runner that died left running, as its group file records them, and clears the
 * file. Called once the task's driver lock is this runner's, so no live runner owns them. A group whose leader is
 * alive is ended only when the leader's start time is the one recorded at launch — a reused process id is never
 * signalled; a group whose leader has exited keeps its id reserved while any member lives, so it is the one launched.
 * Returns the groups it ended.
 */
export async function reapAbandonedGroups(
  groupFile: string,
  graceMs = 2000,
  startTimeOf: StartTimeOf = liveStartTime
): Promise<number[]> {
  if (!existsSync(groupFile)) return []
  const abandoned = readGroupFile(groupFile)
    .filter((group) => groupAlive(group.pgid))
    .filter((group) => {
      const leader = startTimeOf(group.pgid)
      return leader === null || (group.startedAt !== null && leader === group.startedAt)
    })
    .map((group) => group.pgid)
  await endGroups(abandoned, graceMs)
  writeFileSync(groupFile, '[]\n', { mode: 0o600 })
  return abandoned
}

/** The exit code a shell reports for a process ended by `signal`. */
export const SIGNAL_EXIT_CODE: Readonly<Record<'SIGINT' | 'SIGTERM', number>> = { SIGINT: 130, SIGTERM: 143 }

/**
 * Maps SIGINT and SIGTERM to `onSignal` for as long as the returned function has not been called. The handler is
 * the run's abort: the process keeps running until the run has stopped and its agents have been reaped.
 */
export function onShutdownSignals(onSignal: (signal: 'SIGINT' | 'SIGTERM') => void): () => void {
  const handlers = (['SIGINT', 'SIGTERM'] as const).map((signal) => {
    const handler = () => onSignal(signal)
    process.on(signal, handler)
    return [signal, handler] as const
  })
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler)
  }
}

// --- the supervisor: restarting a crashed Engine child ----------------------------

const gitRevision = (value: string): string => {
  if (!/^[a-f0-9]{40}$/.test(value)) throw new Error('the Engine source revision could not be read')
  return value
}

function sourceBaseEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
}

/** Marks a git failure whose tip read or fetch hit its time limit: no `unable to access` line, only the timeout. */
const REMOTE_TIMEOUT = Symbol('engine-source-remote-timeout')

function engineGit(root: string, transportEnv: NodeJS.ProcessEnv, ...args: string[]): string {
  try {
    return execFileSync(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'http.followRedirects=false', ...args],
      {
        cwd: root,
        env: {
          ...transportEnv,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_REPLACE_OBJECTS: '1',
          GIT_OPTIONAL_LOCKS: '0'
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 120_000
      }
    ).trim()
  } catch (error) {
    throw markRemoteTimeout(error, args)
  }
}

/**
 * Marks a git failure that hit its time limit while it read the remote's tip or fetched from it. Only those two
 * commands talk to the remote; a local git command that times out is not a network failure.
 */
export function markRemoteTimeout(error: unknown, args: readonly string[]): unknown {
  const failure = error as NodeJS.ErrnoException | null
  if (failure?.code === 'ETIMEDOUT' && (args.includes('ls-remote') || args.includes('fetch')))
    (failure as unknown as Record<symbol, boolean>)[REMOTE_TIMEOUT] = true
  return error
}

/**
 * True when git could not reach the remote: the failure carries git's own `fatal: unable to access` line (a
 * connection, name or certificate failure) whose cause is not an answer the remote sent, or `ssh`'s own line for a
 * host it could not resolve or connect to, or the tip read or the fetch hit its time limit. An access refusal (a
 * refused SSH key included), a missing repository and every local failure are not.
 */
export function isRemoteUnreachable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ((error as Record<symbol, unknown>)[REMOTE_TIMEOUT] === true) return true
  const { stderr, message } = error as { stderr?: unknown; message?: unknown }
  const text =
    typeof stderr === 'string' ? stderr : Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(message ?? '')
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    const cause = /fatal: unable to access '.*': (.*)$/.exec(trimmed)?.[1]
    if (cause !== undefined && !cause.startsWith('The requested URL returned error')) return true
    // Never `Could not read from remote repository`: git prints it after a refused key too.
    if (/^ssh: (Could not resolve hostname \S+:|connect to host \S+ port \d+:) /.test(trimmed)) return true
  }
  return false
}

/** The wait between two tries of the source copy while the remote cannot be reached; the tries have no limit. */
export const SOURCE_RETRY_WAIT_MS = 30_000

/** Thrown inside the supervisor's wait for the remote when a cancel or a stop signal arrives. */
export class EngineSourceWaitCancelled extends Error {
  constructor() {
    super('the wait for the remote was cancelled')
  }
}

/** Runs one source read with the supervisor's cancellable wait for the remote. */
export type EngineSourceWait = <T>(read: () => T) => Promise<T>

const DIRTY_PATHS_NAMED = 5

function describeDirtyPaths(paths: readonly string[]): string {
  const named = paths.slice(0, DIRTY_PATHS_NAMED).map((path) => JSON.stringify(path))
  const more = paths.length - named.length
  return more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ')
}

/**
 * The paths that make the source checkout dirty, from `git status --porcelain=v1 -z` output: every tracked change,
 * every untracked file at the root, and every untracked file whose top-level directory holds a tracked file. An
 * untracked file under a top-level directory with no tracked file is not reachable by the Engine's imports or
 * directory readers, so it is left out. `listTracked` is only read when an untracked path sits under a directory.
 */
function dirtyEnginePaths(status: string, listTracked: () => string): string[] {
  const entries = status.split('\0').filter((entry) => entry !== '')
  const changed: string[] = []
  const untracked: string[] = []
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] as string
    if (entry.startsWith('?? ')) {
      untracked.push(entry.slice(3))
      continue
    }
    // The command's output is trimmed, which can drop the first entry's leading status space.
    const match = /^ ?([A-Z!?][ A-Z!?]?) (.*)$/s.exec(entry)
    changed.push(match?.[2] ?? entry)
    // A rename or copy is followed by its origin path as a separate entry.
    if (match?.[1]?.includes('R') || match?.[1]?.includes('C')) index++
  }
  let trackedTops: Set<string> | undefined
  const holdsTracked = (path: string): boolean => {
    trackedTops ??= new Set(
      listTracked()
        .split('\0')
        .filter((tracked) => tracked.includes('/'))
        .map((tracked) => tracked.slice(0, tracked.indexOf('/')))
    )
    return trackedTops.has(path.slice(0, path.indexOf('/')))
  }
  return [...changed, ...untracked.filter((path) => !path.includes('/') || holdsTracked(path))]
}

/** Inspect loaded source without consulting the driver's repository config or refreshing its index. */
export function cleanEngineRevision(root: string): string {
  const metadata = join(root, '.git')
  if (!lstatSync(metadata).isDirectory()) throw new Error('the Engine source requires its own Git checkout')
  const scratch = mkdtempSync(join(tmpdir(), 'engine-source-read-'))
  try {
    const env = sourceBaseEnvironment()
    engineGit(scratch, env, 'init', '--bare', '--template=', '--quiet', '.')
    rmdirSync(join(scratch, 'refs', 'heads'))
    symlinkSync(join(metadata, 'refs', 'heads'), join(scratch, 'refs', 'heads'), 'dir')
    symlinkSync(join(metadata, 'packed-refs'), join(scratch, 'packed-refs'))
    const head = readFileSync(join(metadata, 'HEAD'), 'utf8')
    writeFileSync(join(scratch, 'HEAD'), head)
    const excludePath = join(metadata, 'info', 'exclude')
    if (existsSync(excludePath)) {
      mkdirSync(join(scratch, 'info'), { recursive: true })
      writeFileSync(join(scratch, 'info', 'exclude'), readFileSync(excludePath))
    }
    const git = (...args: string[]) =>
      engineGit(
        scratch,
        {
          ...env,
          GIT_OBJECT_DIRECTORY: join(metadata, 'objects'),
          GIT_INDEX_FILE: join(metadata, 'index')
        },
        `--git-dir=${scratch}`,
        `--work-tree=${root}`,
        ...args
      )
    const offending = dirtyEnginePaths(
      git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all'),
      () => git('ls-files', '-z')
    )
    if (offending.length > 0) throw new Error(`the Engine source checkout is dirty: ${describeDirtyPaths(offending)}`)
    if (
      git('ls-files', '-v', '-z')
        .split('\0')
        .some((entry) => /^[a-zS] /.test(entry))
    )
      throw new Error('the Engine source checkout index hides tracked files')
    const revision = gitRevision(git('rev-parse', '--verify', 'HEAD^{commit}'))
    if (readFileSync(join(metadata, 'HEAD'), 'utf8') !== head)
      throw new Error('the Engine source checkout changed branches during the source read')
    return revision
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function advertisedEngineDefault(root: string, origin: string, env: NodeJS.ProcessEnv) {
  const advertised = engineGit(root, env, 'ls-remote', '--symref', '--', origin, 'HEAD')
  const branch = /^ref: (refs\/heads\/[^\s]+)\tHEAD$/m.exec(advertised)?.[1]
  const revision = /^([a-f0-9]{40})\tHEAD$/m.exec(advertised)?.[1]
  if (!branch || branch.startsWith('refs/heads/task/') || !revision)
    throw new Error('the trusted default branch or its revision could not be resolved')
  return { branch, revision }
}

/** Read the remote without entering the driver checkout or touching its Git configuration. */
export function currentEngineSource(origin: string, transportEnv = sourceBaseEnvironment()): string {
  const scratch = mkdtempSync(join(tmpdir(), 'engine-source-tip-'))
  try {
    engineGit(scratch, transportEnv, 'init', '--bare', '--quiet', '--template=', '.')
    return advertisedEngineDefault(scratch, origin, transportEnv).revision
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export interface DetachedEngineSource {
  root: string
  revision: string
  dispose: () => void
}

/** The most reads one source copy makes of a default branch that moves during each of them. */
const SOURCE_MOVED_TIP_READS = 5

/**
 * Fetch and materialize the advertised commit in a private checkout with an independent object store. A default branch
 * that moves during the read gives that copy up and starts over on the new tip in a fresh folder, with no wait.
 */
export function prepareDetachedEngineSource(
  control: string,
  origin: string,
  loaded: string,
  transportEnv = sourceBaseEnvironment()
): DetachedEngineSource | null {
  gitRevision(loaded)
  for (let read = 1; ; read++) {
    const root = mkdtempSync(join(control, 'engine-source-'))
    const dispose = () => rmSync(root, { recursive: true, force: true })
    let moved = false
    try {
      engineGit(root, transportEnv, 'init', '--quiet', '--template=', '.')
      const { branch, revision } = advertisedEngineDefault(root, origin, transportEnv)
      if (revision === loaded) {
        dispose()
        return null
      }
      const fetched = 'refs/vinaya-engine/default'
      engineGit(
        root,
        transportEnv,
        '-c',
        'fetch.fsckObjects=true',
        'fetch',
        '--depth=1',
        '--no-tags',
        '--no-write-fetch-head',
        '--no-recurse-submodules',
        '--',
        origin,
        `${branch}:${fetched}`
      )
      const current = advertisedEngineDefault(root, origin, transportEnv)
      if (
        engineGit(root, transportEnv, 'rev-parse', '--verify', `${fetched}^{commit}`) !== revision ||
        current.branch !== branch ||
        current.revision !== revision
      ) {
        moved = true
        throw new Error('the trusted default branch changed during the source read')
      }
      engineGit(root, transportEnv, 'checkout', '--detach', '--quiet', revision)
      if (cleanEngineRevision(root) !== revision)
        throw new Error('the detached Engine source did not reach the trusted revision')
      return { root, revision, dispose }
    } catch (error) {
      dispose()
      if (!moved || read >= SOURCE_MOVED_TIP_READS) throw error
    }
  }
}

export const ENGINE_REPLACE_EXIT = 75
export const ENGINE_STARTUP_RATE_LIMIT_EXIT = 76

/** The watch decision that belongs to one checkpoint, including a recovery with no escalation record. */
export interface EngineContinuation {
  checkpointId: string
  by: 'principal' | 'driver'
  round: number | undefined
  refreshInputs: boolean
  exhausted: boolean
}

const engineContinuationPath = (root: string, task: number): string =>
  runPath(root, task, { area: 'control', file: 'engine-continuation.json' })

function writeEngineDecision(root: string, path: string, decision: unknown): void {
  ensureRunDir(dirname(path), root)
  const staged = `${path}.${process.pid}.tmp`
  writeFileSync(staged, JSON.stringify(decision), { mode: 0o600 })
  renameSync(staged, path)
}

export function writeEngineContinuation(root: string, task: number, continuation: EngineContinuation): void {
  writeEngineDecision(root, engineContinuationPath(root, task), continuation)
}

export function readEngineContinuation(root: string, task: number): EngineContinuation | null {
  try {
    const record = JSON.parse(readFileSync(engineContinuationPath(root, task), 'utf8')) as EngineContinuation
    if (
      typeof record?.checkpointId !== 'string' ||
      (record.by !== 'driver' && record.by !== 'principal') ||
      typeof record.refreshInputs !== 'boolean' ||
      typeof record.exhausted !== 'boolean' ||
      (record.round !== undefined && (!Number.isInteger(record.round) || record.round < 0))
    )
      throw new Error('invalid Engine continuation record')
    return record
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export interface EngineReentry {
  checkpointId: string
  attempt: number
  pr: number
  reason: 'conflicting' | 'red' | 'send-back'
}

const engineReentryPath = (root: string, task: number): string =>
  runPath(root, task, { area: 'control', file: 'engine-reentry.json' })

export function writeEngineReentry(root: string, task: number, reentry: EngineReentry): void {
  writeEngineDecision(root, engineReentryPath(root, task), reentry)
}

export function resetEngineReentries(root: string, task: number): void {
  rmSync(engineReentryPath(root, task), { force: true })
}

export function readEngineReentry(root: string, task: number): EngineReentry | null {
  try {
    const record = JSON.parse(readFileSync(engineReentryPath(root, task), 'utf8')) as EngineReentry
    if (
      typeof record?.checkpointId !== 'string' ||
      !Number.isSafeInteger(record.attempt) ||
      record.attempt < 1 ||
      !Number.isSafeInteger(record.pr) ||
      record.pr < 1 ||
      (record.reason !== 'conflicting' && record.reason !== 'red' && record.reason !== 'send-back')
    )
      throw new Error('invalid Engine re-entry record')
    return record
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** The pull request a child watches after its run completed, bound to that run's completed checkpoint. */
export interface EnginePublishedWatch {
  checkpointId: string
  pr: number
}

const enginePublishedWatchPath = (root: string, task: number): string =>
  runPath(root, task, { area: 'control', file: 'engine-published-watch.json' })

export function writeEnginePublishedWatch(root: string, task: number, watched: EnginePublishedWatch): void {
  writeEngineDecision(root, enginePublishedWatchPath(root, task), watched)
}

/** `null` when none was written or it cannot be read: the pull request is then not known to be finished. */
export function readEnginePublishedWatch(root: string, task: number): EnginePublishedWatch | null {
  try {
    const record = JSON.parse(readFileSync(enginePublishedWatchPath(root, task), 'utf8')) as EnginePublishedWatch
    return typeof record?.checkpointId === 'string' && Number.isSafeInteger(record.pr) && record.pr > 0 ? record : null
  } catch {
    return null
  }
}

const engineRestartsPath = (root: string, task: number): string =>
  runPath(root, task, { area: 'control', file: 'engine-restarts.json' })

/**
 * The restarts the supervisor has spent on the task, from its durable record: 0 when none was ever written, `null`
 * when the record exists and cannot be read — an unreadable budget is never read as an empty one.
 */
export function readEngineRestarts(root: string, task: number): number | null {
  const path = engineRestartsPath(root, task)
  if (!existsSync(path)) return 0
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { restarts?: unknown }
    return typeof parsed.restarts === 'number' && Number.isInteger(parsed.restarts) && parsed.restarts >= 0
      ? parsed.restarts
      : null
  } catch {
    return null
  }
}

/**
 * Spends one restart durably, before the child it pays for is launched, and returns the count. The count is never
 * lower than what the pause record already spent, so a restart and a pause draw on one budget. Throws when the
 * record cannot be read or written.
 */
export function recordEngineRestart(root: string, task: number, paused = 0): number {
  const held = readEngineRestarts(root, task)
  if (held === null) throw new Error(`task ${task}'s engine restart record cannot be read`)
  const next = Math.max(held, paused) + 1
  const path = engineRestartsPath(root, task)
  ensureRunDir(dirname(path), root)
  const staged = `${path}.${process.pid}.tmp`
  writeFileSync(staged, JSON.stringify({ restarts: next }), 'utf8')
  renameSync(staged, path)
  return next
}

/** How a supervised child ended: its exit code, or the signal that ended it. */
export interface ChildExit {
  code: number | null
  signal: string | null
  launchError?: string
}

export interface SupervisedChild {
  pid: number
  exited: Promise<ChildExit>
}

export type SuperviseOutcome =
  /** The child ended on its own terms (completed, paused, or failed with a record): no restart. */
  | 'finished'
  /** The Principal's cancel or the supervisor's own shutdown signal ended recovery. */
  | 'cancelled'
  /** The task's automatic retries are spent. */
  | 'spent'
  /** The retry budget could not be read or written. */
  | 'budget_unreadable'
  /** A live driver other than the dead child holds the task's lock. */
  | 'foreign_driver'
  | 'refresh_failed'

export interface SuperviseResult {
  outcome: SuperviseOutcome
  exitCode: number
  /** The restarts this supervisor started. */
  restarts: number
}

export interface SuperviseDeps {
  /** Launches one fresh child with the run's own arguments; may throw. */
  spawnChild: (retryingStartup: boolean) => SupervisedChild
  /** Checks the trusted source and prepares a fresh child before a continuation can run. */
  prepareChild?: (replacing: boolean, waitForRemote: EngineSourceWait) => boolean | Promise<boolean>
  /** The wait while the remote cannot be reached; absent, an abort-free wait at the default pace. */
  sourceWait?: {
    signal?: AbortSignal
    sleep?: typeof abortableSleep
    waitMs?: number
    /** The clock the wait's log lines are timed on; absent, the system clock. */
    now?: () => number
  }
  startupRateLimit?: {
    readReset: (signal: AbortSignal) => number | null | Promise<number | null>
    signal: AbortSignal
    sleep?: typeof abortableSleep
    now?: () => number
  }
  /** The retries the task has spent (pauses and restarts alike); `null` when unreadable. */
  readBudget: () => number | null
  /** Spends one restart durably and returns the new count; throws when it cannot. */
  recordRestart: () => number
  /** The live driver holding the task's lock, or null. */
  liveDriver: (deadChildPid: number | null) => LockHolder | null
  /** Ends whatever the dead child left running and releases the lock it held. */
  fenceChild: (pid: number) => void
  /** True once a cancel or a shutdown signal was received. */
  cancelled: () => boolean
  /** True while the task holds a pause that waits for a ruling; absent or throwing, never. */
  heldPause?: () => boolean
  /** True while the child only watches its published pull request, so a stop signal ends it; absent, never. */
  watchingPublished?: () => boolean | Promise<boolean>
  /** True when the task already completed, so a child lost afterwards has nothing left to continue; absent, never. */
  completed?: () => boolean | Promise<boolean>
  /** Reports a line to the run's own output. */
  narrate: (line: string) => void
  /** Reports a stop the Principal must read; best effort. */
  reportStop: (outcome: SuperviseOutcome, detail: string) => void
  /** Told when supervision ends because a signal stopped the child; a cancel ends with the same codes and does not. */
  childStoppedBySignal?: () => void
  /** Records the question of a held pause that asked nobody, when supervision ends and nothing will retry it. */
  askAboutHeldPause?: () => void
  /** Writes one driver-attributed record of an automatic restart; best effort. */
  recordRecovery: (detail: { attempt: number; cause: string }) => void
  /** The cap; absent, `MAX_INFRASTRUCTURE_RETRIES`. */
  max?: number
}

/**
 * Asks about the task's held pause when it asked nobody and nothing will retry it. A pause with no escalation id of
 * its own has no record to read. A merged or closed pull request leaves nothing to ask about; a state that cannot be
 * read asks, since a missing question would leave a run waiting unseen.
 */
export function askAboutHeldPause(
  runtimeDir: string,
  task: number,
  readPrState: (pr: number) => PrOpenState = fetchPrState
): void {
  const held = readPauseState(runtimeDir, task)
  if (held?.escalationId === undefined) return
  if (held.prNumber !== null) {
    let state: PrOpenState = 'OPEN'
    try {
      state = readPrState(held.prNumber)
    } catch {
      // An unread state asks.
    }
    if (state === 'MERGED' || state === 'CLOSED') return
  }
  askAboutUnretriedPause(task, held.escalationId)
}

/** A child that was killed, or exited with a code the runner never returns, did not end on its own terms. */
export const childCrashed = (exit: ChildExit): boolean =>
  exit.signal !== null || (exit.code !== 0 && exit.code !== 1 && exit.code !== 2)

async function waitForStartupRateLimit(deps: SuperviseDeps): Promise<boolean> {
  const wait = deps.startupRateLimit
  const signal = wait?.signal ?? new AbortController().signal
  const cancelled = (): boolean => signal.aborted || deps.cancelled()
  if (cancelled()) return false
  let reset: number | null = null
  try {
    reset = (await wait?.readReset(signal)) ?? null
  } catch {
    // No usable rate-limit read means the fixed fallback wait applies.
  }
  if (cancelled()) return false
  const now = wait?.now ?? Date.now
  const sleep = wait?.sleep ?? abortableSleep
  const started = now()
  const deadline = started + engineRateLimitWaitMs(reset, started)
  deps.narrate(
    `GitHub rate limit at Engine startup: waiting until ${new Date(deadline).toISOString()} before restarting`
  )
  // The signal wakes the timer and each slice also checks for a durable task cancel.
  for (let remaining = deadline - now(); remaining > 0 && !cancelled(); remaining = deadline - now())
    await sleep(Math.min(remaining, USAGE_LIMIT_WAIT_SLICE_MS), signal)
  return !cancelled()
}

/**
 * Keeps one Engine child alive for the task. A child that ends on its own terms ends supervision; one that crashed
 * is fenced, its driver lock released, and one fresh child is started from the same checkpoint — each restart spent
 * from the task's durable budget before it is launched, a failed launch included. Cancellation, an unreadable budget,
 * another live driver and a spent cap each end it with a report.
 */
export async function superviseEngine(deps: SuperviseDeps): Promise<SuperviseResult> {
  const max = deps.max ?? MAX_INFRASTRUCTURE_RETRIES
  let restarts = 0
  let cause = ''
  let replacing = false
  const launch = (retryingStartup = false): SupervisedChild | null => {
    try {
      return deps.spawnChild(retryingStartup)
    } catch (error) {
      cause = `the launch failed: ${error instanceof Error ? error.message : String(error)}`
      deps.narrate(cause)
      return null
    }
  }
  const askAboutLeftPause = (): void => {
    try {
      deps.askAboutHeldPause?.()
    } catch (error) {
      deps.narrate(
        `the question for the held pause could not be recorded: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  const stop = (outcome: SuperviseOutcome, exitCode: number, detail?: string): SuperviseResult => {
    // These ends leave a held pause with nobody to retry it. A cancel ends the task, and another live driver owns it.
    if (outcome === 'spent' || outcome === 'budget_unreadable' || outcome === 'refresh_failed') askAboutLeftPause()
    if (detail !== undefined) {
      deps.narrate(detail)
      try {
        deps.reportStop(outcome, detail)
      } catch {
        // The report is best effort; the stop stands.
      }
    }
    return { outcome, exitCode, restarts }
  }
  // Only the source copy is read again while the remote cannot be reached, for as long as that takes.
  const waitForRemote: EngineSourceWait = async (read) => {
    const config = deps.sourceWait
    const signal = config?.signal ?? new AbortController().signal
    const sleep = config?.sleep ?? abortableSleep
    const waitMs = config?.waitMs ?? SOURCE_RETRY_WAIT_MS
    const hostWait = codeHostWait(config?.now ?? Date.now, deps.narrate)
    for (;;) {
      try {
        const value = read()
        hostWait.answered()
        return value
      } catch (error) {
        if (!isRemoteUnreachable(error)) throw error
        if (signal.aborted || deps.cancelled()) throw new EngineSourceWaitCancelled()
        hostWait.unreached(error)
        await sleep(waitMs, signal)
        if (signal.aborted || deps.cancelled()) throw new EngineSourceWaitCancelled()
      }
    }
  }
  const prepare = async (): Promise<SuperviseResult | null> => {
    try {
      if (deps.prepareChild) replacing = (await deps.prepareChild(replacing, waitForRemote)) || replacing
      return null
    } catch (error) {
      if (error instanceof EngineSourceWaitCancelled) return stop('cancelled', 130)
      return stop(
        'refresh_failed',
        2,
        `Engine source refresh failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  const checkForeignDriver = (deadPid: number | null): SuperviseResult | null => {
    const foreign = deps.liveDriver(deadPid)
    return foreign === null
      ? null
      : stop('foreign_driver', 1, `another driver (pid ${foreign.pid}) holds the task; the dead child is not restarted`)
  }
  const initialRefusal = await prepare()
  if (initialRefusal !== null) return initialRefusal
  if (replacing && deps.cancelled()) return stop('cancelled', 130)
  let child = launch()
  for (;;) {
    if (replacing && child === null) return stop('refresh_failed', 2, cause)
    let deadPid: number | null = null
    if (child !== null) {
      const exit = await child.exited
      deadPid = child.pid
      child = null
      try {
        deps.fenceChild(deadPid)
      } catch (error) {
        const message = `fencing child ${deadPid} failed: ${error instanceof Error ? error.message : String(error)}`
        // Only the self-hosted source path stops here; a crash restart elsewhere narrates and goes on.
        if (deps.prepareChild) return stop('refresh_failed', 2, message)
        deps.narrate(message)
      }
      if (replacing && exit.launchError !== undefined) return stop('refresh_failed', 2, exit.launchError)
      const sourceReplacement =
        deps.prepareChild !== undefined && exit.signal === null && exit.code === ENGINE_REPLACE_EXIT
      const startupRateLimit = exit.signal === null && exit.code === ENGINE_STARTUP_RATE_LIMIT_EXIT
      if (sourceReplacement || startupRateLimit) {
        if (deps.cancelled()) return stop('cancelled', 130)
        if (startupRateLimit) {
          if (!(await waitForStartupRateLimit(deps))) return stop('cancelled', 130)
          const foreign = checkForeignDriver(deadPid)
          if (foreign !== null) return foreign
        }
        replacing ||= sourceReplacement
        const refusal = await prepare()
        if (refusal !== null) return refusal
        if (deps.cancelled() || (startupRateLimit && deps.startupRateLimit?.signal.aborted))
          return stop('cancelled', 130)
        child = launch(startupRateLimit)
        continue
      }
      replacing = false
      // A SIGTERM that ends a child holding a pause stops that child; it is not a crash. Nothing is charged or
      // launched, no resolution is claimed, and the pause stays for a later continuation. A kill or any other
      // code is still a crash.
      if (exit.code === SIGNAL_EXIT_CODE.SIGTERM || exit.signal === 'SIGTERM') {
        let held = false
        try {
          held = deps.heldPause?.() === true
        } catch {
          held = false
        }
        if (held) {
          deps.childStoppedBySignal?.()
          return stop(
            'cancelled',
            SIGNAL_EXIT_CODE.SIGTERM,
            'the child holding the pause was stopped by SIGTERM; the pause is kept and the child is not restarted'
          )
        }
      }
      const stopSignal = (['SIGTERM', 'SIGINT'] as const).find(
        (name) => exit.signal === name || exit.code === SIGNAL_EXIT_CODE[name]
      )
      if (stopSignal !== undefined && (await deps.watchingPublished?.()) === true) {
        deps.childStoppedBySignal?.()
        return stop(
          'cancelled',
          SIGNAL_EXIT_CODE[stopSignal],
          `the child watching the published pull request was stopped by ${stopSignal}; the child is not restarted`
        )
      }
      if (!childCrashed(exit)) {
        // A child that ended in failure, at startup (exit 1) or paused and unwatched (exit 2), retries nothing more.
        // Another live driver's pause is its own to retry.
        if (exit.code !== 0 && !deps.cancelled() && deps.liveDriver(deadPid) === null) askAboutLeftPause()
        return { outcome: 'finished', exitCode: exit.code ?? 1, restarts }
      }
      cause =
        exit.signal !== null ? `the child was killed by ${exit.signal}` : `the child exited with code ${exit.code}`
    }
    if (deps.cancelled()) return stop('cancelled', 130)
    if (deps.completed !== undefined && (await deps.completed()))
      return stop('finished', 0, 'the task already completed; the lost child is not restarted')
    const foreign = checkForeignDriver(deadPid)
    if (foreign !== null) return foreign
    const spent = deps.readBudget()
    if (spent === null)
      return stop(
        'budget_unreadable',
        1,
        'the task’s infrastructure retry budget cannot be read; the crashed child is not restarted'
      )
    if (spent >= max)
      return stop(
        'spent',
        1,
        `the task’s ${max} automatic infrastructure retries are spent (${spent} of ${max}); ${cause}; a Principal decides how to continue`
      )
    let attempt: number
    try {
      attempt = deps.recordRestart()
    } catch (error) {
      return stop(
        'budget_unreadable',
        1,
        `the restart could not be recorded durably (${error instanceof Error ? error.message : String(error)}); the crashed child is not restarted`
      )
    }
    restarts += 1
    deps.narrate(`restarting from the last checkpoint (retry ${attempt} of ${max}): ${cause}`)
    try {
      deps.recordRecovery({ attempt, cause })
    } catch {
      // The record is best effort; it never blocks a restart.
    }
    const refusal = await prepare()
    if (refusal !== null) return refusal
    if (deps.cancelled()) return stop('cancelled', 130)
    child = launch()
  }
}
