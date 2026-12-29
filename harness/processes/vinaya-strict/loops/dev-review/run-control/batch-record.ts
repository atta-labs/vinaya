import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync
} from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { exclusiveCreateFile, syncDirectory } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { isTrustedDirStat, readTrustedOverflowUid } from '@harness/kernel/connectors/checkpoint/control-store/local'
import { type BatchScope, ensureRunDir, isSafeRepoSegment, runPath } from '@harness/kernel/run-paths'
import { DISPATCH_EFFORT_LEVELS } from '../dispatch/dispatch'
import { DISPATCH_AGENTS } from '@harness/workflow/tools/task-contract/dispatch-task'

const identitySchema = z.object({
  tranche: z.string(),
  agent: z.enum(DISPATCH_AGENTS),
  model: z.string().min(1).optional(),
  effort: z.enum(DISPATCH_EFFORT_LEVELS).optional(),
  capacity: z.number().int().positive()
})

/** The reserved name the batch over every plan keeps its record under, in the folder of batches. No plan may use it. */
export const EVERY_PLAN_BATCH = 'all-plans'

const taskSchema = z.object({
  id: z.string(),
  issue: z.number().int().positive(),
  dependsOn: z.array(z.string()),
  conflictsWith: z.array(z.string()),
  /**
   * The task's own plan and task number. Only the batch over every plan writes it, whose task ids are Issue numbers:
   * a task of a batch of one plan carries none, its record naming both already.
   */
  plan: z.object({ tranche: z.string(), number: z.string() }).optional()
})

const recordSchema = identitySchema.extend({
  repo: z.object({ owner: z.string(), repo: z.string() }),
  version: z.literal(1),
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  tasks: z.array(taskSchema)
})

export type BatchIdentity = z.infer<typeof identitySchema>
export type BatchTask = z.infer<typeof taskSchema>
export type BatchRecord = z.infer<typeof recordSchema>

export function batchRecordPath(runtimeDir: string, scope: BatchScope): string {
  return runPath(runtimeDir, scope, { area: 'task', file: 'batch.json' })
}

/** A concurrent reader can see a linked record before its publisher syncs the name. */
function syncBatchPath(path: string, runtimeDir: string): void {
  const root = resolve(runtimeDir)
  let directory = dirname(resolve(path))
  while (directory !== root) {
    syncDirectory(directory)
    directory = dirname(directory)
  }
  syncDirectory(root)
}

/** Before linking a record, finish syncing any runtime ancestors created by a concurrent starter. */
function syncRuntimeParents(runtimeDir: string): void {
  let directory = dirname(resolve(runtimeDir))
  for (;;) {
    try {
      syncDirectory(directory)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EACCES' || code === 'EPERM') return
      throw error
    }
    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

function canonicalRepo(repo: BatchScope['repo']): BatchScope['repo'] {
  return { owner: repo.owner.toLowerCase(), repo: repo.repo.toLowerCase() }
}

function checkBatchDirectories(path: string, runtimeDir: string): void {
  const root = resolve(runtimeDir)
  const ownUid = process.getuid?.()
  const overflowUid = readTrustedOverflowUid((file) => readFileSync(file, 'utf8'))
  const ancestors: string[] = []
  for (let directory = dirname(resolve(path)); dirname(directory) !== directory; directory = dirname(directory)) {
    ancestors.push(directory)
  }
  for (const directory of ancestors.reverse()) {
    const inRuntime = directory === root || directory.startsWith(root.endsWith(sep) ? root : root + sep)
    const entry = lstatSync(directory)
    const info = entry.isSymbolicLink() && !inRuntime ? statSync(directory) : entry
    if (!info.isDirectory() || !isTrustedDirStat(info, ownUid, inRuntime ? undefined : overflowUid)) {
      throw new Error(`Untrusted batch directory at ${directory}`)
    }
  }
}

function readTrustedBatchFile(path: string, runtimeDir: string): string {
  checkBatchDirectories(path, runtimeDir)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || !isTrustedDirStat(info, process.getuid?.()) || (info.mode & 0o022) !== 0) {
      throw new Error(`Expected a trusted regular file at ${path}`)
    }
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

/** A corrupt or unreadable record still occupies the batch slot. */
export function readBatchRecord(runtimeDir: string, scope: BatchScope, readOnly = false): BatchRecord | null {
  const path = batchRecordPath(runtimeDir, scope)
  let fd: number
  try {
    lstatSync(path)
    if (readOnly) checkBatchDirectories(path, runtimeDir)
    else {
      ensureRunDir(dirname(path), runtimeDir)
    }
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }

  try {
    const info = fstatSync(fd)
    if (!info.isFile() || (readOnly && (!isTrustedDirStat(info, process.getuid?.()) || (info.mode & 0o022) !== 0))) {
      throw new Error('expected a trusted regular file')
    }
    const record = recordSchema.parse(JSON.parse(readFileSync(fd, 'utf8')))
    const repo = canonicalRepo(scope.repo)
    if (record.tranche !== scope.batch || record.repo.owner !== repo.owner || record.repo.repo !== repo.repo) {
      throw new Error('the stored repository or tranche does not match its path')
    }
    if (!readOnly) syncBatchPath(path, runtimeDir)
    return record
  } catch (error) {
    throw new Error(
      `Cannot read the batch record at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  } finally {
    closeSync(fd)
  }
}

/**
 * The plan's unfinished batch on this host: a record with no completed record of its own, whether its process is
 * alive or not. A record that cannot be read still occupies the batch slot, with no id to name. Writes nothing.
 */
export function readUnfinishedBatch(runtimeDir: string, scope: BatchScope): { id: string | null } | null {
  try {
    const record = readBatchRecord(runtimeDir, scope, true)
    if (!record) return null
    return readBatchCompletion(runtimeDir, scope, true)?.batchId === record.id ? null : { id: record.id }
  } catch {
    return { id: null }
  }
}

/** The tranche's batch is held already, under other options than this start's. */
export class BatchHeldDifferentlyError extends Error {}

/** A held record represents a live batch for the tranche. */
export function existingBatch(
  runtimeDir: string,
  repo: BatchScope['repo'],
  identity: BatchIdentity,
  capacityError?: string
): BatchRecord | null {
  const record = readBatchRecord(runtimeDir, { batch: identity.tranche, repo })
  if (
    record &&
    (record.agent !== identity.agent ||
      record.model !== identity.model ||
      record.effort !== identity.effort ||
      record.capacity !== identity.capacity)
  ) {
    throw new BatchHeldDifferentlyError(
      [`Tranche ${identity.tranche} already has live batch ${record.id} with different start options.`, capacityError]
        .filter(Boolean)
        .join(' ')
    )
  }
  return record
}

/** The sibling folder a completed batch is set aside to: `<tranche>.completed-<batch ID>`. */
export function setAsideBatchPath(runtimeDir: string, scope: BatchScope, batchId: string): string {
  const folder = runPath(runtimeDir, scope, { area: 'task' })
  return join(dirname(folder), `${scope.batch}.completed-${batchId}`)
}

/**
 * Rename a batch folder to its set-aside name inside the runtime folder. The name is the one step
 * only one of several racing starts wins: it fails when the name exists, and a start that finds the
 * folder already moved loses too. Returns whether this call moved the folder.
 */
export function setAsideBatch(
  runtimeDir: string,
  scope: BatchScope,
  batchId: string
): { folder: string; moved: boolean } {
  const source = runPath(runtimeDir, scope, { area: 'task' })
  const folder = setAsideBatchPath(runtimeDir, scope, batchId)
  if (lstatExists(folder)) return { folder, moved: false }
  try {
    checkBatchDirectories(join(source, 'batch.json'), runtimeDir)
    renameSync(source, folder)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EEXIST' || code === 'ENOTEMPTY') return { folder, moved: false }
    throw error
  }
  syncDirectory(dirname(folder))
  return { folder, moved: true }
}

function lstatExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export function recordBatch(
  runtimeDir: string,
  repo: BatchScope['repo'],
  identity: BatchIdentity,
  tasks: BatchTask[],
  onCreated?: (record: BatchRecord) => void
): BatchRecord {
  const record = recordSchema.parse({
    tranche: identity.tranche,
    repo: canonicalRepo(repo),
    agent: identity.agent,
    ...(identity.model === undefined ? {} : { model: identity.model }),
    ...(identity.effort === undefined ? {} : { effort: identity.effort }),
    capacity: identity.capacity,
    version: 1,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    tasks
  })
  const path = batchRecordPath(runtimeDir, { batch: identity.tranche, repo })
  ensureRunDir(dirname(path), runtimeDir, true)
  syncRuntimeParents(runtimeDir)
  const claim = exclusiveCreateFile(path, `${JSON.stringify(record, null, 2)}\n`, runtimeDir)
  if (claim.created) {
    syncBatchPath(path, runtimeDir)
    onCreated?.(record)
    return record
  }

  // Another starter linked its record first. Apply the same identity rule to its record.
  const winner = existingBatch(runtimeDir, repo, identity)
  if (!winner) throw new Error(`The batch record for ${identity.tranche} disappeared during start.`)
  return winner
}

const dispatchClaimSchema = z.object({
  version: z.literal(1),
  batchId: z.string().uuid(),
  task: z.string(),
  issue: z.number().int().positive(),
  claimedAt: z.string().datetime(),
  pid: z.number().int().positive(),
  /** The agent and model the task was started with. Absent on a claim an earlier batch wrote. */
  agent: z.enum(DISPATCH_AGENTS).optional(),
  model: z.string().min(1).optional(),
  /**
   * The mark that the batch over every plan started this task's run itself. It decides who merges: that batch only
   * with it, the run only without it. A claim alone proves nothing, being written before the start is asked for.
   */
  startedAt: z.string().datetime().optional(),
  /**
   * The last start of this batch that was answered as started while its process was still coming up, until the task
   * has a run or that process ended: the process, and where its own part of the error file begins.
   */
  launch: z
    .object({
      pid: z.number().int().positive(),
      childStartedAt: z.string().nullable(),
      childCommand: z.string().nullable(),
      errorPath: z.string(),
      errorFrom: z.number().int().nonnegative()
    })
    .optional()
})

/** The durable note that a batch is about to launch a task, written before the launch. */
export type DispatchClaim = z.infer<typeof dispatchClaimSchema>

function requireSafeTask(taskId: string): void {
  if (!isSafeRepoSegment(taskId)) {
    throw new Error(`a dispatch names a task id that is not a safe path segment: ${taskId}`)
  }
}

/** `<batch directory>/control/dispatch-<task>.json`, beside the batch record. */
export function dispatchClaimPath(runtimeDir: string, scope: BatchScope, taskId: string): string {
  requireSafeTask(taskId)
  return runPath(runtimeDir, scope, { area: 'control', file: `dispatch-${taskId}.json` })
}

/** The claim a task already holds, or null. A corrupt claim throws: it still stands for a dispatch. */
export function readDispatchClaim(
  runtimeDir: string,
  scope: BatchScope,
  taskId: string,
  readOnly = false
): DispatchClaim | null {
  const path = dispatchClaimPath(runtimeDir, scope, taskId)
  let text: string
  try {
    text = readOnly ? readTrustedBatchFile(path, runtimeDir) : readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try {
    return dispatchClaimSchema.parse(JSON.parse(text))
  } catch (error) {
    throw new Error(
      `Cannot read the dispatch claim at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * Record that this batch is about to launch `task`, before the launch. The first writer
 * for a task creates the claim; every later call returns the one already there.
 */
export function recordDispatchClaim(
  runtimeDir: string,
  repo: BatchScope['repo'],
  batch: Pick<BatchRecord, 'id' | 'tranche'>,
  task: Pick<BatchTask, 'id' | 'issue'>,
  now: () => Date = () => new Date(),
  choice?: { agent: DispatchClaim['agent']; model?: string | undefined }
): { created: boolean; claim: DispatchClaim } {
  const scope = { batch: batch.tranche, repo }
  const claim = dispatchClaimSchema.parse({
    version: 1,
    batchId: batch.id,
    task: task.id,
    issue: task.issue,
    claimedAt: now().toISOString(),
    pid: process.pid,
    ...(choice?.agent === undefined ? {} : { agent: choice.agent }),
    ...(choice?.model === undefined ? {} : { model: choice.model })
  })
  const path = dispatchClaimPath(runtimeDir, scope, task.id)
  const written = exclusiveCreateFile(path, `${JSON.stringify(claim, null, 2)}\n`, runtimeDir)
  if (written.created) return { created: true, claim }
  const existing = readDispatchClaim(runtimeDir, scope, task.id)
  if (!existing) throw new Error(`The dispatch claim for task ${task.id} disappeared during dispatch.`)
  return { created: false, claim: existing }
}

/** Mark a claim already there as started, written whole or not at all. A task with no claim is left as it is. */
export function markDispatchStarted(
  runtimeDir: string,
  scope: BatchScope,
  taskId: string,
  at: Date = new Date()
): DispatchClaim | null {
  const claim = readDispatchClaim(runtimeDir, scope, taskId)
  if (!claim || claim.startedAt !== undefined) return claim
  const marked = dispatchClaimSchema.parse({ ...claim, startedAt: at.toISOString() })
  replaceBatchFile(runtimeDir, dispatchClaimPath(runtimeDir, scope, taskId), `${JSON.stringify(marked, null, 2)}\n`)
  return marked
}

/** Keep a launch beside a task's claim, or drop the one kept when `launch` is null. A task with no claim is left as it is. */
export function recordDispatchLaunch(
  runtimeDir: string,
  scope: BatchScope,
  taskId: string,
  launch: NonNullable<DispatchClaim['launch']> | null
): void {
  const claim = readDispatchClaim(runtimeDir, scope, taskId)
  if (!claim || (launch === null && claim.launch === undefined)) return
  const { launch: _previous, ...rest } = claim
  const next = dispatchClaimSchema.parse(launch === null ? rest : { ...rest, launch })
  replaceBatchFile(runtimeDir, dispatchClaimPath(runtimeDir, scope, taskId), `${JSON.stringify(next, null, 2)}\n`)
}

/** Replace the tasks of a batch record that changes while its batch runs. The batch's identity stays as recorded. */
export function recordBatchTasks(runtimeDir: string, record: BatchRecord): void {
  const next = recordSchema.parse(record)
  const path = batchRecordPath(runtimeDir, { batch: next.tranche, repo: next.repo })
  replaceBatchFile(runtimeDir, path, `${JSON.stringify(next, null, 2)}\n`)
}

function replaceBatchFile(runtimeDir: string, path: string, body: string): void {
  const temporary = `${path}.${randomUUID()}`
  if (!exclusiveCreateFile(temporary, body, runtimeDir).created) {
    throw new Error(`The batch file at ${path} could not be written.`)
  }
  try {
    renameSync(temporary, path)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
  syncDirectory(dirname(path))
}

const startRefusalInputsSchema = z.object({
  /** The task Issue's update time when the start was refused. Null: the snapshot did not read one. */
  issueUpdatedAt: z.string().nullable(),
  /** The default branch's commit when the start was refused. Null: the snapshot did not read one. */
  defaultBranchCommit: z.string().nullable(),
  /** A digest of the main checkout's uncommitted tracked changes when the start was refused. */
  checkoutDigest: z.string()
})

const startRefusalSchema = z.object({
  version: z.literal(1),
  task: z.string(),
  /** `transient` starts again at `retryAt`; `needs_change` starts again once one of `inputs` differs. */
  class: z.enum(['transient', 'needs_change']),
  message: z.string(),
  refusedAt: z.string().datetime(),
  /** How many refusals in a row waited a doubling backoff, this one included; zero for any other refusal. */
  consecutive: z.number().int().nonnegative(),
  retryAt: z.string().datetime().optional(),
  inputs: startRefusalInputsSchema.optional(),
  /** Names one `needs_change` refusal; the same refusal read again keeps it, so its comment and question are made once. */
  fingerprint: z.string().optional(),
  /** The URL of the comment the batch posted on the task's Issue for this refusal. */
  commentUrl: z.string().optional(),
  /** When the code host created that comment, read back once; the Issue update time it causes is no change. */
  commentCreatedAt: z.string().datetime().optional(),
  /** When the batch recorded the question to a person for this refusal. */
  askedAt: z.string().datetime().optional(),
  /** Set on the hold a stopped task takes once its continuations ran out: only a change of the Issue releases it. */
  issueOnly: z.literal(true).optional()
})

/** The durable note that a task's start was refused, and what must pass or change before it starts again. */
export type StartRefusal = z.infer<typeof startRefusalSchema>
export type StartRefusalInputs = z.infer<typeof startRefusalInputsSchema>

/** `<batch directory>/control/start-refused-<task>.json`, beside the task's dispatch claim. */
export function startRefusalPath(runtimeDir: string, scope: BatchScope, taskId: string): string {
  requireSafeTask(taskId)
  return runPath(runtimeDir, scope, { area: 'control', file: `start-refused-${taskId}.json` })
}

/** The refusal a task holds, or null when it holds none or the record cannot be read: an unreadable note holds nothing. */
export function readStartRefusal(
  runtimeDir: string,
  scope: BatchScope,
  taskId: string,
  readOnly = false
): StartRefusal | null {
  try {
    const path = startRefusalPath(runtimeDir, scope, taskId)
    const text = readOnly ? readTrustedBatchFile(path, runtimeDir) : readFileSync(path, 'utf8')
    return startRefusalSchema.parse(JSON.parse(text))
  } catch {
    return null
  }
}

/** Keep one refusal per task, replacing the one already there, written whole or not at all. */
export function recordStartRefusal(
  runtimeDir: string,
  scope: BatchScope,
  refusal: Omit<StartRefusal, 'version'>
): StartRefusal {
  const record = startRefusalSchema.parse({ version: 1, ...refusal })
  const path = startRefusalPath(runtimeDir, scope, record.task)
  const temporary = `${path}.${randomUUID()}`
  if (!exclusiveCreateFile(temporary, `${JSON.stringify(record, null, 2)}\n`, runtimeDir).created) {
    throw new Error(`The start refusal for task ${record.task} could not be written.`)
  }
  try {
    renameSync(temporary, path)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
  syncDirectory(dirname(path))
  return record
}

/** Add what the batch did for a task's refusal to the record already there. A task with none is left as it is. */
export function noteStartRefusal(
  runtimeDir: string,
  scope: BatchScope,
  taskId: string,
  note: Partial<Pick<StartRefusal, 'commentUrl' | 'commentCreatedAt' | 'askedAt'>>
): StartRefusal | null {
  const held = readStartRefusal(runtimeDir, scope, taskId)
  if (!held) return null
  const { version: _version, ...rest } = held
  return recordStartRefusal(runtimeDir, scope, { ...rest, ...note })
}

const stopContinuationsSchema = z.object({
  version: z.literal(1),
  task: z.string(),
  /** The starts the start handler answered as started for a run that ended with no process left. */
  count: z.number().int().nonnegative(),
  lastStartedAt: z.string().datetime()
})

/** `<batch directory>/control/continuations-<task>.json`, beside the task's dispatch claim. */
export function stopContinuationsPath(runtimeDir: string, scope: BatchScope, taskId: string): string {
  requireSafeTask(taskId)
  return runPath(runtimeDir, scope, { area: 'control', file: `continuations-${taskId}.json` })
}

/** How many times the batch started the task again after its run ended with no process left; zero when none or unreadable. */
export function readStopContinuations(runtimeDir: string, scope: BatchScope, taskId: string): number {
  try {
    const text = readFileSync(stopContinuationsPath(runtimeDir, scope, taskId), 'utf8')
    return stopContinuationsSchema.parse(JSON.parse(text)).count
  } catch {
    return 0
  }
}

/** Count one more start of a stopped task, written whole or not at all. Returns the new count. */
export function recordStopContinuation(
  runtimeDir: string,
  scope: BatchScope,
  taskId: string,
  at: Date = new Date()
): number {
  const record = stopContinuationsSchema.parse({
    version: 1,
    task: taskId,
    count: readStopContinuations(runtimeDir, scope, taskId) + 1,
    lastStartedAt: at.toISOString()
  })
  const path = stopContinuationsPath(runtimeDir, scope, taskId)
  const temporary = `${path}.${randomUUID()}`
  if (!exclusiveCreateFile(temporary, `${JSON.stringify(record, null, 2)}\n`, runtimeDir).created) {
    throw new Error(`The continuation count for task ${taskId} could not be written.`)
  }
  try {
    renameSync(temporary, path)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
  syncDirectory(dirname(path))
  return record.count
}

/** Set a task's count of continuations to zero. A task with none is left as it is. */
export function clearStopContinuations(runtimeDir: string, scope: BatchScope, taskId: string): void {
  try {
    unlinkSync(stopContinuationsPath(runtimeDir, scope, taskId))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** Remove a task's refusal. A task with none is left as it is. */
export function clearStartRefusal(runtimeDir: string, scope: BatchScope, taskId: string): void {
  try {
    unlinkSync(startRefusalPath(runtimeDir, scope, taskId))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export type DispatchLock = { release: () => void }

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Hold the one dispatch slot for a task on this host, across every batch process for the tranche.
 * Null when a live process holds it or the holder cannot be read. A lock left by a dead process
 * is taken over.
 */
export function acquireDispatchLock(
  runtimeDir: string,
  scope: BatchScope,
  taskId: string,
  isAlive: (pid: number) => boolean = pidAlive
): DispatchLock | null {
  requireSafeTask(taskId)
  const path = runPath(runtimeDir, scope, { area: 'control', file: `dispatch-${taskId}.lock` })
  return acquireBatchLock(runtimeDir, path, isAlive)
}

function acquireBatchLock(runtimeDir: string, path: string, isAlive: (pid: number) => boolean): DispatchLock | null {
  const body = `${JSON.stringify({ pid: process.pid })}\n`
  for (let attempt = 0; attempt < 3; attempt++) {
    if (exclusiveCreateFile(path, body, runtimeDir).created) {
      return {
        release: () => {
          try {
            unlinkSync(path)
          } catch {
            // already gone
          }
        }
      }
    }
    let holder: unknown
    try {
      holder = (JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown }).pid
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      return null
    }
    if (typeof holder !== 'number' || isAlive(holder)) return null
    try {
      unlinkSync(path)
    } catch {
      // another process took it over first; read it again
    }
  }
  return null
}

export type BatchLogAttempt = {
  writerId: string
  write: () => void
}

/** `tranche` names a task's own plan where its batch is not of that plan. */
const logTaskSchema = z.object({ taskNumber: z.string(), issue: z.number(), tranche: z.string().optional() })
const batchLogEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('taskDispatched'), task: logTaskSchema }),
  z.object({ kind: z.literal('taskMerged'), task: logTaskSchema }),
  z.object({ kind: z.literal('taskReadyToMerge'), task: logTaskSchema }),
  z.object({ kind: z.literal('taskPaused'), task: logTaskSchema, addressee: z.string() }),
  z.object({ kind: z.literal('taskWaiting'), task: logTaskSchema, reason: z.string() }),
  z.object({ kind: z.literal('startRefused'), reason: z.string(), tranche: z.string().optional() }),
  z.object({
    kind: z.literal('completed'),
    tasks: z.array(logTaskSchema.extend({ outcome: z.string(), rulingCount: z.number() })),
    wallMs: z.number()
  })
])
export type BatchLogEvent = z.infer<typeof batchLogEventSchema>

const queuedLogEventSchema = z.object({
  fingerprint: z.string(),
  event: batchLogEventSchema,
  terminal: z.boolean().optional(),
  /** When the controller read the state this event reports; an older reading never replaces a newer delivered one. */
  observedAt: z.number().optional()
})

const logCheckpointSchema = z.object({
  fingerprint: z.string(),
  terminal: z.boolean(),
  observedAt: z.number().optional(),
  pending: z.object({ writerId: z.string(), event: batchLogEventSchema }).optional()
})

/** A pending checkpoint names one SDK writer. Its local record confirms delivery after a restart. */
export function recordBatchLogTransition(
  runtimeDir: string,
  scope: BatchScope,
  key: string,
  next: z.infer<typeof queuedLogEventSchema> | undefined,
  options: {
    open: (event: BatchLogEvent) => BatchLogAttempt | undefined
    recorded: (writerId: string) => boolean
  }
): boolean {
  try {
    requireSafeTask(key)
    const path = runPath(runtimeDir, scope, { area: 'control', file: `log-${key}.json` })
    const directory = dirname(path)
    const prefix = `log-queue-${key}~`
    const queuedNames = (): string[] => {
      let names: string[]
      try {
        names = readdirSync(directory)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
      return names
        .filter((name) => name.startsWith(prefix) && /^\d+-[\da-f-]{36}\.json$/.test(name.slice(prefix.length)))
        .sort()
    }
    // An observation equal to the newest one already queued or delivered adds nothing: a long wait must not grow
    // the control directory while the Log cannot be written.
    let enqueue = next
    if (next) {
      let latest: string | undefined
      const names = queuedNames()
      const newest = names.at(-1)
      if (newest) {
        latest = queuedLogEventSchema.parse(
          JSON.parse(readTrustedBatchFile(runPath(runtimeDir, scope, { area: 'control', file: newest }), runtimeDir))
        ).fingerprint
      } else {
        try {
          const saved = readTrustedBatchFile(path, runtimeDir)
          if (saved.startsWith('{')) latest = logCheckpointSchema.parse(JSON.parse(saved)).fingerprint
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
      if (latest === next.fingerprint) enqueue = undefined
    }
    // Publish the payload before competing for the delivery lock. The holder may be waiting on an older event.
    if (enqueue) {
      const timestamp = Math.floor((performance.timeOrigin + performance.now()) * 1000).toString()
      const name = `${prefix}${timestamp}-${randomUUID()}.json`
      const queued = runPath(runtimeDir, scope, { area: 'control', file: name })
      if (!exclusiveCreateFile(queued, JSON.stringify(enqueue), runtimeDir).created) return false
    }
    if (!enqueue) {
      let checkpoint: string | undefined
      try {
        checkpoint = readTrustedBatchFile(path, runtimeDir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (
        !queuedNames().length &&
        !(checkpoint?.startsWith('{') && logCheckpointSchema.parse(JSON.parse(checkpoint)).pending)
      ) {
        return true
      }
    }
    const lockPath = runPath(runtimeDir, scope, { area: 'control', file: `log-${key}.lock` })
    const lock = acquireBatchLock(runtimeDir, lockPath, pidAlive)
    if (!lock) return false
    try {
      let previous: string | undefined
      try {
        previous = readTrustedBatchFile(path, runtimeDir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      function save(value: string): void {
        const temporary = `${path}.${randomUUID()}`
        if (!exclusiveCreateFile(temporary, value, runtimeDir).created) throw new Error('Log checkpoint already exists')
        try {
          renameSync(temporary, path)
        } catch (error) {
          unlinkSync(temporary)
          throw error
        }
        syncDirectory(dirname(path))
      }
      function deliver(checkpoint: z.infer<typeof logCheckpointSchema>, event: BatchLogEvent): boolean {
        const attempt = options.open(event)
        if (!attempt) return false
        save(JSON.stringify({ ...checkpoint, pending: { writerId: attempt.writerId, event } }))
        attempt.write()
        if (!options.recorded(attempt.writerId)) return false
        save(
          JSON.stringify({
            fingerprint: checkpoint.fingerprint,
            terminal: checkpoint.terminal,
            observedAt: checkpoint.observedAt
          })
        )
        return true
      }
      let current = previous?.startsWith('{') ? logCheckpointSchema.parse(JSON.parse(previous)) : undefined
      if (current?.pending) {
        const { writerId, event } = current.pending
        if (options.recorded(writerId)) {
          save(
            JSON.stringify({
              fingerprint: current.fingerprint,
              terminal: current.terminal,
              observedAt: current.observedAt
            })
          )
        } else if (!deliver(current, event)) {
          return false
        }
      }
      // Earlier checkpoints had no payload. Keep confirmed fingerprints and check the receipt of pending ones.
      const [legacyFingerprint, legacyWriter] = previous?.split('\n') ?? []
      for (const name of queuedNames()) {
        const queued = runPath(runtimeDir, scope, { area: 'control', file: name })
        const {
          fingerprint,
          event,
          terminal = false,
          observedAt
        } = queuedLogEventSchema.parse(JSON.parse(readTrustedBatchFile(queued, runtimeDir)))
        const stale = observedAt !== undefined && current?.observedAt !== undefined && observedAt < current.observedAt
        if (!current?.terminal && !stale && current?.fingerprint !== fingerprint) {
          const checkpoint = { fingerprint, terminal, observedAt }
          if (!current && legacyFingerprint === fingerprint && (!legacyWriter || options.recorded(legacyWriter))) {
            save(JSON.stringify(checkpoint))
          } else if (!deliver(checkpoint, event)) {
            return false
          }
          current = checkpoint
        }
        unlinkSync(queued)
        syncDirectory(directory)
      }
      return true
    } finally {
      lock.release()
    }
  } catch {
    // A missing checkpoint must never hold a batch decision or cause an untracked write.
    return false
  }
}

// --- the completed record -----------------------------------------------------

/** Why a task counts as cancelled: its pause was resolved as cancel, or its Issue was closed as not planned. */
export const CANCEL_CAUSES = ['pause_resolved_as_cancel', 'issue_closed_as_not_planned'] as const
export type CancelCause = (typeof CANCEL_CAUSES)[number]

const taskOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('merged'), pullRequest: z.number().int().positive().nullable() }),
  z.object({ kind: z.literal('cancelled'), cause: z.enum(CANCEL_CAUSES) })
])

const completionSchema = z.object({
  version: z.literal(1),
  batchId: z.string().uuid(),
  tranche: z.string(),
  completedAt: z.string().datetime(),
  /** Milliseconds from the batch record's creation to its completion. */
  wallTimeMs: z.number().int().nonnegative(),
  tasks: z.array(
    z.object({
      id: z.string(),
      issue: z.number().int().positive(),
      outcome: taskOutcomeSchema,
      /** The number of Principal rulings the task's Issue and its pull request received. */
      rulings: z.number().int().nonnegative()
    })
  )
})

export type TaskOutcome = z.infer<typeof taskOutcomeSchema>
export type BatchCompletion = z.infer<typeof completionSchema>
export type CompletedTask = BatchCompletion['tasks'][number]

/** `<batch directory>/completed.json`, beside the batch record. */
export function batchCompletionPath(runtimeDir: string, scope: BatchScope): string {
  return runPath(runtimeDir, scope, { area: 'task', file: 'completed.json' })
}

/** The completed record of a batch, or null while it is not completed. A corrupt record throws: it still stands for a completion. */
export function readBatchCompletion(runtimeDir: string, scope: BatchScope, readOnly = false): BatchCompletion | null {
  const path = batchCompletionPath(runtimeDir, scope)
  let text: string
  try {
    text = readOnly ? readTrustedBatchFile(path, runtimeDir) : readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try {
    return completionSchema.parse(JSON.parse(text))
  } catch (error) {
    throw new Error(
      `Cannot read the completed record at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * Record that the batch is completed. The first writer creates the record and every later call
 * returns the one already there, so two batch processes agree on one completion.
 */
export function recordBatchCompletion(
  runtimeDir: string,
  repo: BatchScope['repo'],
  batch: Pick<BatchRecord, 'id' | 'tranche' | 'createdAt'>,
  tasks: readonly CompletedTask[],
  now: () => Date = () => new Date(),
  onCreated?: (completion: BatchCompletion) => void
): BatchCompletion {
  const scope = { batch: batch.tranche, repo }
  const completedAt = now()
  const completion = completionSchema.parse({
    version: 1,
    batchId: batch.id,
    tranche: batch.tranche,
    completedAt: completedAt.toISOString(),
    wallTimeMs: Math.max(0, completedAt.getTime() - Date.parse(batch.createdAt)),
    tasks
  })
  const path = batchCompletionPath(runtimeDir, scope)
  if (exclusiveCreateFile(path, `${JSON.stringify(completion, null, 2)}\n`, runtimeDir).created) {
    onCreated?.(completion)
    return completion
  }
  const existing = readBatchCompletion(runtimeDir, scope)
  if (!existing) throw new Error(`The completed record for ${batch.tranche} disappeared during completion.`)
  return existing
}
