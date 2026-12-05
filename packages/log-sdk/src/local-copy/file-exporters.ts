import { spawnSync } from 'node:child_process'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  type Stats,
  writeSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { JsonLogsSerializer, JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import type { LogRecordExporter, ReadableLogRecord } from '@opentelemetry/sdk-logs'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base'
import { DELIVERY_STATE_DIRECTORY, deliveryStateOf } from '../sender/send.js'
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
  if (inside(target, physicalRoot)) throw new Error(`Log directory is inside the repository: ${target}`)
  return target
}

const COPY_FILE = /^([A-Za-z0-9][A-Za-z0-9._-]*~[A-Za-z0-9][A-Za-z0-9._-]*)~(\d{12})\.(traces|logs)\.jsonl$/
const SENT_RECEIPT = /^([a-f0-9]{64})\.[a-f0-9]{64}\.sent$/
const COMPLETION_SUFFIX = '.done'
const DAY_MS = 24 * 60 * 60 * 1000
const cleaned = new Set<string>()

/** Forgets which folders this process cleaned; for tests. */
export function resetCleanedFolders(): void {
  cleaned.clear()
}

function ifPresent<T>(operation: () => T): T | undefined {
  try {
    return operation()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

function sameEntry(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

function unchangedFile(a: Stats, b: Stats): boolean {
  return b.isFile() && sameEntry(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

function checkDirectory(path: string, original: Stats): void {
  const current = lstatSync(path)
  if (!current.isDirectory() || !sameEntry(original, current) || realpathSync(path) !== path)
    throw new Error(`Unsafe Log directory: ${path}`)
}

function readRetentionFile(path: string, original: Stats): Buffer | undefined {
  return ifPresent(() => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (stat.nlink !== 1 || !unchangedFile(original, stat)) throw new Error(`Unsafe or changed Log file: ${path}`)
      const data = readFileSync(fd)
      if (!unchangedFile(stat, fstatSync(fd))) throw new Error(`Changed Log file: ${path}`)
      return data
    } finally {
      closeSync(fd)
    }
  })
}

type Removal = { name: string; stat: Stats; protectedBy?: string[] }

// A separate process anchors relative unlinks to its verified working directory.
// Node exposes no descriptor-relative unlink, and changing the caller's cwd is process-wide.
function removeRetentionFiles(folder: string, directory: Stats, files: Removal[]): Set<string> {
  if (files.length === 0) return new Set()
  const script = `
    const { lstatSync, readFileSync, unlinkSync } = require('node:fs')
    const { folder, dev, ino, files } = JSON.parse(readFileSync(0, 'utf8'))
    const cwd = lstatSync('.')
    if (process.cwd() !== folder || cwd.dev !== dev || cwd.ino !== ino) {
      throw new Error('Log directory changed before retention')
    }
    function statIfPresent(name) {
      if (!/^[A-Za-z0-9._~-]+$/.test(name) || name === '.' || name === '..') {
        throw new Error('Invalid retention entry name')
      }
      return lstatSync(name, { throwIfNoEntry: false })
    }
    const removed = []
    for (const { name, stat, protectedBy } of files) {
      const current = statIfPresent(name)
      if (!current?.isFile() || current.dev !== stat.dev || current.ino !== stat.ino ||
          current.size !== stat.size || current.mtimeMs !== stat.mtimeMs || current.ctimeMs !== stat.ctimeMs) continue
      if (protectedBy?.some(statIfPresent)) continue
      try {
        unlinkSync(name)
        removed.push(name)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    process.stdout.write(JSON.stringify(removed))
  `
  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: folder,
    env: { BUN_BE_BUN: '1', NODE_ENV: 'production' },
    input: JSON.stringify({ folder, dev: directory.dev, ino: directory.ino, files }),
    encoding: 'utf8',
    maxBuffer: Buffer.byteLength(JSON.stringify(files.map(({ name }) => name))) + 64 * 1024
  })
  if (child.error) {
    if ((child.error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
    throw child.error
  }
  if (child.status !== 0) throw new Error(`Could not expire Log files in ${folder}: ${child.stderr.trim()}`)
  return new Set<string>(JSON.parse(child.stdout))
}

/**
 * Expires old local-copy files and unneeded terminal delivery state once per folder per process.
 * Returns the number of local-copy files removed.
 */
export function cleanLocalCopy(options: {
  folder: string
  keepDays: number
  now: number
  /** Files whose name contains this are never deleted. */
  keepWriterId?: string
}): number {
  const { folder } = options
  if (cleaned.has(folder)) return 0
  cleaned.add(folder)
  const top = ifPresent(() => lstatSync(folder))
  if (!top?.isDirectory()) return 0

  const cutoff = options.now - options.keepDays * DAY_MS
  const state = join(folder, DELIVERY_STATE_DIRECTORY)
  const checkFolder = () => checkDirectory(folder, top)
  const stateDirectory = ifPresent(() => {
    checkFolder()
    return lstatSync(state)
  })
  const checkState = () => {
    if (stateDirectory) checkDirectory(state, stateDirectory)
  }
  const stateNames = stateDirectory?.isDirectory()
    ? (ifPresent(() => {
        checkState()
        return readdirSync(state)
      }) ?? [])
    : []
  const sent = stateNames.flatMap((name) => {
    const key = SENT_RECEIPT.exec(name)?.[1]
    return key ? [{ name, key }] : []
  })
  const receiptKeys = new Set(sent.map(({ key }) => key))

  const sources: { name: string; stat: Stats; lineKeys: string[] }[] = []
  const expired: Removal[] = []
  checkFolder()
  for (const name of ifPresent(() => readdirSync(folder)) ?? []) {
    if (!COPY_FILE.test(name)) continue
    const path = join(folder, name)
    checkFolder()
    const stat = ifPresent(() => lstatSync(path))
    if (!stat?.isFile()) continue
    const data = receiptKeys.size > 0 ? readRetentionFile(path, stat) : undefined
    if (receiptKeys.size > 0 && data === undefined) continue
    const lineKeys = data ? deliveryStateOf(name, data).lineKeys.filter((key) => receiptKeys.has(key)) : []
    sources.push({ name, stat, lineKeys })
    const ownFile = options.keepWriterId !== undefined && name.includes(options.keepWriterId)
    if (!ownFile && stat.mtimeMs < cutoff) expired.push({ name, stat })
  }

  const removed = removeRetentionFiles(folder, top, expired)
  if (!stateDirectory?.isDirectory()) return removed.size
  const liveKeys = new Set<string>()
  for (const { name, stat, lineKeys } of sources) {
    checkFolder()
    const current = ifPresent(() => lstatSync(join(folder, name)))
    if (current && !unchangedFile(stat, current)) throw new Error(`Changed Log file: ${name}`)
    if (!removed.has(name)) for (const key of lineKeys) liveKeys.add(key)
  }

  ifPresent(() => {
    const orphaned: Removal[] = []
    for (const { name, key } of sent) {
      if (liveKeys.has(key)) continue
      checkState()
      const stat = ifPresent(() => lstatSync(join(state, name)))
      if (!stat?.isFile() || stat.nlink !== 1 || stat.mtimeMs >= cutoff) continue
      orphaned.push({ name, stat, protectedBy: [`${key}.logs.pending`, `${key}.traces.pending`] })
    }
    const listed = new Set(stateNames)
    for (const name of stateNames) {
      if (!name.endsWith(COMPLETION_SUFFIX)) continue
      const stem = name.slice(0, -COMPLETION_SUFFIX.length)
      const source = `${stem}.jsonl`
      const seen = `${stem}.seen`
      if (!COPY_FILE.test(source) || listed.has(seen)) continue
      checkFolder()
      if (ifPresent(() => lstatSync(join(folder, source)))) continue
      checkState()
      const stat = ifPresent(() => lstatSync(join(state, name)))
      if (stat?.isFile() && stat.nlink === 1 && stat.mtimeMs < cutoff) {
        orphaned.push({ name, stat, protectedBy: [seen] })
      }
    }
    removeRetentionFiles(state, stateDirectory, orphaned)
  })
  return removed.size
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
      // If a write fails, leave any partial line at the end of this file.
      // Later records of this signal start a new segment and retain their original sequence numbers.
      active.delete(signal)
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
    write(folder, signal, line, reuse)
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
