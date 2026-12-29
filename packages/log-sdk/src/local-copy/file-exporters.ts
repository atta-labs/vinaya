import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { JsonLogsSerializer, JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import type { LogRecordExporter, ReadableLogRecord } from '@opentelemetry/sdk-logs'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base'
import { DELIVERY_STATE_DIRECTORY, deliveryStateOf, writtenHere } from '../sender/send.js'
import { MAX_COMPONENT_BYTES, repoSegment, type ResolvedSettings } from '../writer/settings.js'

const MAX_BYTES = 8 * 1024 * 1024
const INDEX_WIDTH = 12
const SAFE_SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/
const APPEND_FLAGS = constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK

type Signal = 'traces' | 'logs'
type Segment = { path: string; signal: Signal; bytes: number; dev: bigint; ino: bigint }

function safeSegment(value: string): boolean {
  return SAFE_SEGMENT.test(value) && !value.includes('..')
}

function inside(candidate: string, root: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
}

// Resolve symlinks in existing ancestors even when the configured directory is new.
function physicalPath(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error
    return join(physicalPath(dirname(path)), basename(path))
  }
}

/** Whether `path` or a folder above it holds a `.git` entry. */
function inCheckout(path: string): boolean {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true
    if (dirname(dir) === dir) return false
  }
}

type FileCopyOptions = {
  runId: string
  writerId: string
  repository: string | undefined
  repoRoot: string
  settings: Pick<ResolvedSettings, 'logs' | 'runtimeDir'>
}

function runSegment(runId: string, writerId: string): string {
  const suffixBytes = Buffer.byteLength(`~${writerId}~${'0'.repeat(INDEX_WIDTH)}.traces.jsonl`)
  return safeSegment(runId) && Buffer.byteLength(runId) + suffixBytes <= MAX_COMPONENT_BYTES ? runId : 'unresolved'
}

/** The name every file of this run's local copy starts with, whichever writer wrote it. */
export function copyFilePrefix(runId: string, writerId: string): string {
  return `${runSegment(runId, writerId)}~`
}

/** The folder a repository's local copy is written to; nothing is created or checked. */
export function copyFolder(options: Pick<FileCopyOptions, 'repository' | 'repoRoot' | 'settings'>): string {
  const root = resolve(options.repoRoot)
  const physicalRoot = physicalPath(root)
  const configured = (options.settings.logs || undefined)?.folder
  const folder =
    configured && !inside(configured, root) && !inside(physicalPath(configured), physicalRoot)
      ? configured
      : join(options.settings.runtimeDir, 'logs')
  const target = join(physicalPath(resolve(folder)), repoSegment(options.repository))
  // A process started outside any checkout names its own folder as the root; from the home folder that root holds the
  // runtime folder, and there is no repository to keep the records out of.
  if (inside(target, physicalRoot) && inCheckout(physicalRoot))
    throw new Error(`Log directory is inside the repository: ${target}`)
  return target
}

const COPY_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*~[A-Za-z0-9][A-Za-z0-9._-]*~\d{12}\.(traces|logs)\.jsonl$/
const DAY_MS = 24 * 60 * 60 * 1000
const cleaned = new Set<string>()

/** Runs one file operation; `undefined` when the file is already gone, as when another process removed it first. */
function unlessGone<Result>(operation: () => Result): Result | undefined {
  try {
    return operation()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

/** Forgets which folders this process cleaned; for tests. */
export function resetCleanedFolders(): void {
  cleaned.clear()
}

/**
 * Deletes from one repository's local-copy folder every traces and logs file last written more than `keepDays`
 * days ago, with that file's delivery state; newer files, the caller's own among them, stay. It looks at nothing
 * outside the folder and never follows a symbolic link. A file or state entry another process already removed is
 * not a failure. Runs once per folder per process. Returns the count of files this call deleted.
 */
export function cleanLocalCopy(options: {
  folder: string
  keepDays: number
  /**
   * Once a send has kept delivery state in the folder, a file holding a line with no receipt stays this many days
   * instead. A folder nothing is sent from holds no state, and `keepDays` alone decides.
   */
  keepUnsentDays?: number
  now: number
  /** Files whose name contains this are never deleted. */
  keepWriterId?: string
}): number {
  const { folder } = options
  if (cleaned.has(folder)) return 0
  cleaned.add(folder)
  if (!unlessGone(() => lstatSync(folder))?.isDirectory()) return 0
  const cutoff = options.now - options.keepDays * DAY_MS
  const state = join(folder, DELIVERY_STATE_DIRECTORY)
  const removeState = (name: string): void =>
    unlessGone(() => {
      const path = join(state, name)
      if (lstatSync(path).isFile()) unlinkSync(path)
    })
  const unsentCutoff = options.now - Math.max(options.keepDays, options.keepUnsentDays ?? 0) * DAY_MS
  const old: { name: string; markers: string[]; keys: string[]; modified: number }[] = []
  const doomedKeys = new Set<string>()
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !COPY_FILE.test(entry.name)) continue
    if (options.keepWriterId !== undefined && entry.name.includes(options.keepWriterId)) continue
    const path = join(folder, entry.name)
    const stat = unlessGone(() => lstatSync(path))
    if (!stat?.isFile() || stat.mtimeMs >= cutoff) continue
    // A file gone by now is skipped: whoever removed it also removes its delivery state.
    const data = unlessGone(() => readFileSync(path))
    if (data === undefined) continue
    const { markers, lineKeys } = deliveryStateOf(entry.name, data)
    old.push({ name: entry.name, markers, keys: lineKeys, modified: stat.mtimeMs })
  }
  if (old.length === 0) return 0
  // A line's receipts go first, so a file that stays after a failure is never sent twice.
  let stateNames: string[] = []
  try {
    if (lstatSync(state).isDirectory()) stateNames = readdirSync(state)
  } catch {
    stateNames = []
  }
  let sends = false
  try {
    sends = lstatSync(state).isDirectory()
  } catch {
    sends = false
  }
  // A line is done with once it was sent, or set aside as one the server will never take.
  const done = new Set<string>()
  for (const name of stateNames)
    if (name.endsWith('.sent') || name.endsWith('.rejected.json')) done.add(name.slice(0, 64))
  const going = old.filter((file) => !sends || file.modified < unsentCutoff || file.keys.every((key) => done.has(key)))
  for (const file of going) for (const key of file.keys) doomedKeys.add(key)
  for (const name of stateNames) if (doomedKeys.has(name.slice(0, 64)) && name[64] === '.') removeState(name)
  let deleted = 0
  for (const { name, markers } of going) {
    unlessGone(() => {
      unlinkSync(join(folder, name))
      deleted += 1
    })
    for (const marker of markers) removeState(marker)
  }
  return deleted
}

export function createFileExporters(options: FileCopyOptions): { spans: SpanExporter; logs: LogRecordExporter } {
  const { writerId } = options
  const suffixBytes = Buffer.byteLength(`~${writerId}~${'0'.repeat(INDEX_WIDTH)}.traces.jsonl`)
  const run = runSegment(options.runId, writerId)
  let nextIndex = 0
  // One open file per signal: a run that alternates spans and events keeps appending to the same two files.
  const active = new Map<Signal, Segment>()

  function directory(): string {
    const target = copyFolder(options)
    mkdirSync(target, { recursive: true, mode: 0o700 })
    if (!lstatSync(target).isDirectory() || realpathSync(target) !== target)
      throw new Error(`Unsafe Log directory: ${target}`)
    return target
  }

  function write(folder: string, signal: Signal, line: Buffer, previous?: Segment): void {
    const index = String(nextIndex).padStart(INDEX_WIDTH, '0')
    if (index.length > INDEX_WIDTH) throw new Error('Log file sequence exhausted')
    const path = previous?.path ?? join(folder, `${run}~${writerId}~${index}.${signal}.jsonl`)
    if (dirname(path) !== folder) throw new Error(`Log directory changed: ${path}`)
    const parent = lstatSync(folder, { bigint: true })
    if (!parent.isDirectory() || realpathSync(folder) !== folder) throw new Error(`Unsafe Log directory: ${folder}`)
    const fd = openSync(path, previous ? APPEND_FLAGS : APPEND_FLAGS | constants.O_CREAT | constants.O_EXCL, 0o600)
    try {
      const stat = fstatSync(fd, { bigint: true })
      const currentParent = lstatSync(folder, { bigint: true })
      const entry = lstatSync(path, { bigint: true })
      if (
        !stat.isFile() ||
        stat.nlink !== 1n ||
        !currentParent.isDirectory() ||
        currentParent.dev !== parent.dev ||
        currentParent.ino !== parent.ino ||
        realpathSync(folder) !== folder ||
        entry.dev !== stat.dev ||
        entry.ino !== stat.ino ||
        (previous && (stat.dev !== previous.dev || stat.ino !== previous.ino || stat.size !== BigInt(previous.bytes)))
      ) {
        throw new Error(`Unsafe Log file: ${path}`)
      }
      // Each signal keeps its own open file. The index counter is shared and advances only when a file is created,
      // so a writer's files stay numbered without a gap, and each record's sequence number keeps record order.
      // An oversized record occupies one whole file, and the next record of its signal rolls over.
      if (!previous) nextIndex += 1
      writtenHere().add(path)
      let offset = 0
      while (offset < line.length) {
        const count = writeSync(fd, line, offset, line.length - offset)
        if (count === 0) throw new Error(`Log append made no progress: ${path}`)
        offset += count
      }
      active.set(signal, { path, signal, bytes: Number(stat.size) + line.length, dev: stat.dev, ino: stat.ino })
    } finally {
      closeSync(fd)
    }
  }

  function append(signal: Signal, payload: Uint8Array | undefined): void {
    if (!safeSegment(writerId) || suffixBytes + 'unresolved'.length > MAX_COMPONENT_BYTES)
      throw new Error('Unsafe Log writer identifier')
    if (payload === undefined) throw new Error('OTLP JSON serializer returned no payload')
    const line = Buffer.concat([payload, Buffer.from('\n')])
    const folder = directory()
    const current = active.get(signal)
    const reuse = current !== undefined && current.bytes + line.length <= MAX_BYTES ? current : undefined
    // The signal's file is forgotten before it is checked and remembered only after a whole line is written. After
    // a refused or failed write the next record starts a new file; a partial line stays at the end of the old one.
    active.delete(signal)
    try {
      write(folder, signal, line, reuse)
    } catch (error) {
      // Only a missing remembered file is recovered from: nothing was written, so the record goes to a new file.
      const { code, path } = error as NodeJS.ErrnoException
      if (reuse === undefined || code !== 'ENOENT' || path !== reuse.path) throw error
      write(folder, signal, line)
    }
  }

  function exporter<Record>(signal: Signal, serialize: (records: Record[]) => Uint8Array | undefined) {
    return {
      export(records: Record[], callback: Parameters<SpanExporter['export']>[1]) {
        try {
          for (const record of records) append(signal, serialize([record]))
        } catch (error) {
          callback({ code: 1, error: error instanceof Error ? error : new Error(String(error)) })
          return
        }
        callback({ code: 0 })
      },
      forceFlush: () => Promise.resolve(),
      shutdown: () => Promise.resolve()
    }
  }

  return {
    spans: exporter<ReadableSpan>('traces', (records) => JsonTraceSerializer.serializeRequest(records)),
    logs: exporter<ReadableLogRecord>('logs', (records) => JsonLogsSerializer.serializeRequest(records))
  }
}
