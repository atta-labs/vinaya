/**
 * The readings that find work cut off on this computer, shared by `vinaya task continue`, which starts it again, and
 * `vinaya task status`, which only says it is there. Local files and processes only. This module imports neither of
 * the two: the command imports the start handler, which imports the status reader.
 *
 * What was cut off is what still has its record with no live process: a batch removes its process record, and a run its
 * driver lock, when they end in order.
 */

import { existsSync, readdirSync } from 'node:fs'
import { hostname as osHostname } from 'node:os'
import { dirname } from 'node:path'
import {
  type BatchScope,
  DRIVER_LOCK_FILENAME,
  isSafeRepoSegment,
  runPath,
  tasksExecutionRoot
} from '@harness/kernel/run-paths'
import type { StartTimeOf } from '@harness/workflow/bin/run-lifecycle.js'
import type { ProcessSnapshot } from '../dispatch/dispatch'
import { readDriverLock } from '../driver/pause-resume'
import { batchProcessRecordPath, readLiveBatchProcess } from './batch-background'
import {
  type BatchRecord,
  EVERY_PLAN_BATCH,
  readBatchCompletion,
  readBatchRecord,
  readDispatchClaim,
  readUnfinishedBatch
} from './batch-record'
import { liveRoomWait } from './run-wait'
import { findRecordedControllerRun } from './task-run-background'

export type CutOffDeps = {
  runtimeDir: string
  repo: BatchScope['repo']
  snapshot: (pid: number) => ProcessSnapshot | null
  /** A process's start time as the runner records it beside its Engine child. */
  startTime: StartTimeOf
  isPidAlive: (pid: number) => boolean
  /** Whether the process holding the pid started well after the record was written: another program's. */
  startedAfterRecord: (pid: number, recordedAt: string) => boolean
}

export type Lock = { pid: number; startedAt: string; token?: string; childPid?: number; childStart?: string | null }

/** A batch with a process record and no live process, or one whose records could not be read. */
export type CutOffBatch = { tranche: string; scope: BatchScope } & (
  | { kind: 'unreadable'; error: unknown }
  /** `record` is `null` when it is missing, or could not be read: `recordError` then says why. */
  | { kind: 'cut_off'; record: BatchRecord | null; recordError?: unknown; claimed: number[] }
)

function folderNames(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * The Issues the dispatch claims of a batch's folder name. The batch over every plan owns only what it marked as
 * started, and nothing of a plan with an unfinished batch of its own.
 */
function claimedIssues(deps: CutOffDeps, scope: BatchScope, record: BatchRecord | null): number[] {
  const control = dirname(batchProcessRecordPath(deps.runtimeDir, scope))
  return readdirSync(control).flatMap((file) => {
    const id = /^dispatch-(.+)\.json$/.exec(file)?.[1]
    if (id === undefined || !isSafeRepoSegment(id)) return []
    let issue: number | undefined
    try {
      const claim = readDispatchClaim(deps.runtimeDir, scope, id, true)
      if (scope.batch === EVERY_PLAN_BATCH) {
        if (claim?.startedAt === undefined) return []
        const plan = record?.tasks.find((task) => task.id === id)?.plan?.tranche
        if (plan && readUnfinishedBatch(deps.runtimeDir, { batch: plan, repo: scope.repo }) !== null) return []
      }
      issue = claim?.issue
    } catch {
      // A claim that cannot be read still stands for a dispatch: the batch's record says of which Issue.
      issue = record?.tasks.find((task) => task.id === id)?.issue
    }
    return issue === undefined ? [] : [issue]
  })
}

/** The batches cut off, in the order of their names, each with the Issues its dispatch claims name. */
export function findCutOffBatches(deps: CutOffDeps): CutOffBatch[] {
  const { runtimeDir, repo } = deps
  const folder = dirname(dirname(dirname(batchProcessRecordPath(runtimeDir, { batch: 'any', repo }))))
  const found: CutOffBatch[] = []
  for (const tranche of folderNames(folder).sort()) {
    // A completed batch's folder is set aside under `<tranche>.completed-<id>`.
    if (!isSafeRepoSegment(tranche) || tranche.includes('.completed-')) continue
    const scope = { batch: tranche, repo }
    try {
      if (!existsSync(batchProcessRecordPath(runtimeDir, scope))) continue
      if (readLiveBatchProcess(runtimeDir, scope, deps) !== null) continue
      let record: BatchRecord | null = null
      let recordError: unknown
      try {
        record = readBatchRecord(runtimeDir, scope, true)
      } catch (error) {
        recordError = error
      }
      if (record !== null && readBatchCompletion(runtimeDir, scope, true)?.batchId === record.id) continue
      // Read also for a batch that cannot be started: its runs are still its own.
      const claimed = claimedIssues(deps, scope, record)
      found.push({ kind: 'cut_off', tranche, scope, record, recordError, claimed })
    } catch (error) {
      found.push({ kind: 'unreadable', tranche, scope, error })
    }
  }
  return found
}

/** The Issues whose run left a driver lock, live or not, lowest first. */
export function lockedRuns(runtimeDir: string): number[] {
  return folderNames(tasksExecutionRoot(runtimeDir))
    .filter((name) => /^[1-9][0-9]*$/.test(name))
    .map(Number)
    .filter((issue) => existsSync(runPath(runtimeDir, issue, { area: 'task', file: DRIVER_LOCK_FILENAME })))
    .sort((a, b) => a - b)
}

export const readLock = (issue: number, deps: CutOffDeps): Lock | null => readDriverLock(deps.runtimeDir, issue)

/** Whether the process the task's lock names is alive and is the one that wrote it. */
export function driverIsLive(issue: number, deps: CutOffDeps): boolean {
  const lock = readLock(issue, deps)
  return lock !== null && deps.isPidAlive(lock.pid) && !deps.startedAfterRecord(lock.pid, lock.startedAt)
}

/** Why a run with a cut off lock is still going, or `null`. */
export function stillRunning(issue: number, lock: Lock, deps: CutOffDeps): string | null {
  if (driverIsLive(issue, deps)) return `it is still running (process ${lock.pid})`
  const child = lock.childPid
  if (child !== undefined && deps.isPidAlive(child)) {
    const started = deps.startTime(child)
    // The same reading the runner's own lock makes: only a start time that differs says the pid is another program's.
    if (!lock.childStart || !started || lock.childStart === started) {
      return `it is still running (its Engine process ${child} is alive)`
    }
  }
  const controller = findRecordedControllerRun(issue, {
    root: () => tasksExecutionRoot(deps.runtimeDir),
    hostname: () => osHostname(),
    isPidAlive: deps.isPidAlive,
    startedAfterRecord: deps.startedAfterRecord
  })
  if (controller !== null) return `it is still running (process ${controller.pid})`
  const waiting = liveRoomWait(deps.runtimeDir, issue)
  return waiting === null ? null : `a start of it is running and waits for room (process ${waiting.pid})`
}
