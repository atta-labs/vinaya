/**
 * The batch's live process: one record per tranche naming the first process (the one to stop) and the current one
 * (each move onto new loop source starts a child and keeps its parents waiting), and the background start that
 * launches a batch with no parent in the terminal or app that ran the command.
 */
import type { ChildProcess } from 'node:child_process'
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { z } from 'zod'
import { exclusiveCreateFile } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { type BatchScope, ensureRunDir, runPath } from '@harness/kernel/run-paths'
import { getProcessSnapshot, matchesCapturedIdentity, type ProcessSnapshot } from '../dispatch/dispatch'
import { checkHostSupervisionCapability } from './task-run-background'
import { launchSelfDetached } from './detached-launch'
import { launchWithStartMark, markStartRecorded } from './start-refusal'

/** The environment key that tells a detached batch process which file its output goes to. Read once and removed. */
export const BATCH_LOG_FILE_ENV = 'VINAYA_BATCH_LOG_FILE'

/** The environment key that tells a detached batch process which Issues were just published. Read once and removed. */
export const BATCH_PUBLISHED_ISSUES_ENV = 'VINAYA_BATCH_PUBLISHED_ISSUES'

const processSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string().nullable(),
  command: z.string().nullable()
})

const recordSchema = z.object({
  version: z.literal(1),
  batchId: z.string().uuid(),
  first: processSchema,
  current: processSchema,
  logFile: z.string().nullable()
})

export type BatchProcessRecord = z.infer<typeof recordSchema>
type ProcessIdentity = z.infer<typeof processSchema>

export type BatchHandle = {
  pid: number
  logFile: string | null
  started: boolean
  /** Set when the batch over every plan answered a start of one plan's batch: the agent that batch runs on. */
  everyPlan?: { agent: 'claude' | 'codex' }
}

export type BatchProcessDeps = {
  pid: number
  ppid: number
  snapshot: (pid: number) => ProcessSnapshot | null
}

const defaultDeps: BatchProcessDeps = {
  get pid() {
    return process.pid
  },
  get ppid() {
    return process.ppid
  },
  snapshot: getProcessSnapshot
}

export function batchProcessRecordPath(runtimeDir: string, scope: BatchScope): string {
  return runPath(runtimeDir, scope, { area: 'control', file: 'batch-process.json' })
}

export function batchLogPath(runtimeDir: string, scope: BatchScope): string {
  return runPath(runtimeDir, scope, { area: 'control', file: 'batch-process.log' })
}

/** Whether `identity` names a live process: the pid answers, and its start time and command are the captured ones. */
export function identityIsLive(identity: ProcessIdentity, snapshot: BatchProcessDeps['snapshot']): boolean {
  const live = snapshot(identity.pid)
  if (!live) return false
  return matchesCapturedIdentity({ childStartedAt: identity.startedAt, childCommand: identity.command }, live)
}

function identityOf(pid: number, snapshot: BatchProcessDeps['snapshot']): ProcessIdentity {
  const live = snapshot(pid)
  return { pid, startedAt: live?.startedAt ?? null, command: live?.command ?? null }
}

function readRecordText(path: string): string | null {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`Expected a regular file at ${path}`)
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

function parseRecord(text: string, path: string): BatchProcessRecord {
  try {
    return recordSchema.parse(JSON.parse(text))
  } catch {
    throw new Error(`Cannot read the batch process record at ${path}.`)
  }
}

/** The recorded batch process when one is live, else null. A dead or unreadable-by-identity record reads as none. */
export function readLiveBatchProcess(
  runtimeDir: string,
  scope: BatchScope,
  deps: Pick<BatchProcessDeps, 'snapshot'> = defaultDeps
): BatchProcessRecord | null {
  const path = batchProcessRecordPath(runtimeDir, scope)
  const text = readRecordText(path)
  if (text === null) return null
  const record = parseRecord(text, path)
  return identityIsLive(record.first, deps.snapshot) || identityIsLive(record.current, deps.snapshot) ? record : null
}

export type BatchProcessClaim = { kind: 'owner'; moved: boolean } | { kind: 'live'; record: BatchProcessRecord }

function writeBody(record: BatchProcessRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`
}

/**
 * Take the tranche's process record. A live record held by another process answers `live`; a record whose own
 * parent is the recorded current process, or the recorded first process while the current one is gone, is the move onto
 * new source, and takes the current place (and the first, when the first is gone); a record whose processes are both
 * gone is taken over.
 */
export function claimBatchProcess(
  runtimeDir: string,
  scope: BatchScope,
  batchId: string,
  logFile: string | null,
  deps: BatchProcessDeps = defaultDeps
): BatchProcessClaim {
  const path = batchProcessRecordPath(runtimeDir, scope)
  const self = identityOf(deps.pid, deps.snapshot)
  for (let attempt = 0; attempt < 5; attempt++) {
    ensureRunDir(dirname(path), runtimeDir, true)
    const fresh: BatchProcessRecord = { version: 1, batchId, first: self, current: self, logFile }
    if (exclusiveCreateFile(path, writeBody(fresh), runtimeDir).created) return { kind: 'owner', moved: false }
    const text = readRecordText(path)
    if (text === null) continue
    const held = parseRecord(text, path)
    const currentLive = identityIsLive(held.current, deps.snapshot)
    const firstLive = identityIsLive(held.first, deps.snapshot)
    // The move is made by a child of the live current process, or, while the current one is gone, of the live first.
    const childOfCurrent = currentLive && held.current.pid === deps.ppid
    const childOfFirst = !currentLive && firstLive && held.first.pid === deps.ppid
    if (childOfCurrent || childOfFirst) {
      // When the first process was killed, the surviving current process is the first from here on.
      const moved: BatchProcessRecord = { ...held, first: firstLive ? held.first : held.current, current: self }
      const temporary = `${path}.move-${deps.pid}-${randomUUID()}`
      if (!exclusiveCreateFile(temporary, writeBody(moved), runtimeDir).created) continue
      try {
        renameSync(temporary, path)
      } catch (error) {
        rmSync(temporary, { force: true })
        throw error
      }
      return { kind: 'owner', moved: true }
    }
    if (currentLive || firstLive) return { kind: 'live', record: held }
    // Both processes are gone: move the dead record aside, and only the one start that moved it takes its place.
    const aside = `${path}.dead-${deps.pid}-${randomUUID()}`
    try {
      renameSync(path, aside)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    const movedText = readRecordText(aside)
    if (movedText !== text) {
      // A newer record was moved by mistake: put it back unless another one took its place.
      try {
        renameSync(aside, path)
      } catch {
        rmSync(aside, { force: true })
      }
      continue
    }
    rmSync(aside, { force: true })
  }
  throw new Error(`Cannot take the batch process record at ${path}.`)
}

/** Remove the record when this process is the current one; a moved-on parent leaves the replacement's record alone. */
export function releaseBatchProcess(
  runtimeDir: string,
  scope: BatchScope,
  deps: Pick<BatchProcessDeps, 'pid'> = defaultDeps
): void {
  const path = batchProcessRecordPath(runtimeDir, scope)
  try {
    const text = readRecordText(path)
    if (text === null) return
    if (parseRecord(text, path).current.pid !== deps.pid) return
    rmSync(path, { force: true })
  } catch {
    // A record that cannot be read is left for the next start to report.
  }
}

/** The refusal a foreground start gets while another batch process of the tranche is live. */
export function liveBatchRefusal(tranche: string, record: BatchProcessRecord): string {
  return `Tranche ${tranche} already has a live batch process ${record.first.pid}${
    record.current.pid === record.first.pid ? '' : ` (now ${record.current.pid})`
  }, log file ${record.logFile ?? 'none: it runs in a terminal'}.`
}

export function handleOf(record: BatchProcessRecord, started: boolean): BatchHandle {
  return { pid: record.first.pid, logFile: record.logFile, started }
}

/** The log file a detached batch process writes to: the one it was started with, only while its output goes there. */
export function inheritedBatchLogFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const path = env[BATCH_LOG_FILE_ENV]
  delete env[BATCH_LOG_FILE_ENV]
  if (!path) return null
  try {
    const out = fstatSync(1)
    const named = statSync(path)
    return out.dev === named.dev && out.ino === named.ino ? path : null
  } catch {
    return null
  }
}

/** The just-published Issues a detached batch process was started with, or undefined when it was given none. */
export function inheritedPublishedIssues(env: NodeJS.ProcessEnv = process.env): number[] | undefined {
  const value = env[BATCH_PUBLISHED_ISSUES_ENV]
  delete env[BATCH_PUBLISHED_ISSUES_ENV]
  return value ? value.split(',').map(Number) : undefined
}

/** Opens the log for appending: private mode, a symbolic link refused. */
function openLogAppend(path: string, runtimeDir: string): number {
  ensureRunDir(dirname(path), runtimeDir, true)
  return openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
}

function logTail(path: string, offset: number): string {
  try {
    const text = readFileSync(path, 'utf8').slice(offset).trim()
    return text ? `:\n${text}` : ''
  } catch {
    return ''
  }
}

export type BackgroundStartDeps = {
  launch: (argv: string[], stdio: (number | 'ignore')[]) => ChildProcess
  checkHost: () => { supported: true } | { supported: false; reason: string }
  process: BatchProcessDeps
  pollMs: number
  timeoutMs: number
  isAlive: (pid: number) => boolean
}

const defaultBackgroundDeps: BackgroundStartDeps = {
  launch: (argv, stdio) => launchSelfDetached(argv, stdio),
  checkHost: checkHostSupervisionCapability,
  process: defaultDeps,
  pollMs: 100,
  timeoutMs: 300_000,
  isAlive: (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
  }
}

/**
 * Start the same command without the flag in a process with no parent in this terminal, its output appended to the
 * batch's private log. Returns once that process recorded itself, or the process of an earlier start that is live.
 * A start that ends first throws what it wrote. `publishedIssues` reaches the launched process through its environment.
 */
export async function startBatchInBackground(
  runtimeDir: string,
  scope: BatchScope,
  argv: string[],
  overrides: Partial<BackgroundStartDeps> = {},
  publishedIssues: readonly number[] = []
): Promise<BatchHandle> {
  const deps = { ...defaultBackgroundDeps, ...overrides }
  const capability = deps.checkHost()
  if (!capability.supported) throw new Error(capability.reason)
  const live = readLiveBatchProcess(runtimeDir, scope, deps.process)
  if (live) return handleOf(live, false)

  const logFile = batchLogPath(runtimeDir, scope)
  const fd = openLogAppend(logFile, runtimeDir)
  let offset = 0
  try {
    offset = fstatSync(fd).size
  } catch {
    offset = 0
  }
  const previous = process.env[BATCH_LOG_FILE_ENV]
  process.env[BATCH_LOG_FILE_ENV] = logFile
  if (publishedIssues.length > 0) process.env[BATCH_PUBLISHED_ISSUES_ENV] = publishedIssues.join(',')
  else delete process.env[BATCH_PUBLISHED_ISSUES_ENV]
  let launched: { child: ChildProcess; recorded: () => boolean }
  try {
    launched = launchWithStartMark(() => deps.launch(argv, ['ignore', fd, fd]))
  } finally {
    if (previous === undefined) delete process.env[BATCH_LOG_FILE_ENV]
    else process.env[BATCH_LOG_FILE_ENV] = previous
    delete process.env[BATCH_PUBLISHED_ISSUES_ENV]
    closeSync(fd)
  }
  const { child } = launched
  let spawnError: Error | null = null
  let exited = false
  child.on('error', (error) => {
    spawnError = error
  })
  child.on('exit', () => {
    exited = true
  })
  const pid = child.pid
  const deadline = Date.now() + deps.timeoutMs
  while (Date.now() < deadline) {
    const record = readLiveBatchProcess(runtimeDir, scope, deps.process)
    if (record && (record.first.pid === pid || record.current.pid === pid)) {
      child.unref()
      return handleOf(record, true)
    }
    const ended = exited || spawnError !== null || pid === undefined || !deps.isAlive(pid)
    if (ended) {
      // Another start may have taken the record first: its process is the one batch.
      if (record) {
        child.unref()
        return handleOf(record, false)
      }
      const failure = new Error(
        `The batch ended before it was running${spawnError ? `: ${(spawnError as Error).message}` : ''}${logTail(logFile, offset)}`
      )
      // Marked only when that process recorded why: one that never spawned, or ended first, recorded nothing.
      throw launched.recorded() ? markStartRecorded(failure) : failure
    }
    await new Promise((resolve) => setTimeout(resolve, deps.pollMs))
  }
  child.unref()
  // Still starting is no refusal: marked, so none is recorded for it.
  throw markStartRecorded(
    new Error(
      `The batch process ${pid ?? 'unknown'} has not recorded itself yet. It keeps starting; follow ${logFile}${logTail(logFile, offset)}`
    )
  )
}
