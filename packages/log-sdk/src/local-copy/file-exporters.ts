import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, writeSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { JsonLogsSerializer, JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import type { LogRecordExporter, ReadableLogRecord } from '@opentelemetry/sdk-logs'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base'
import { DELIVERY_STATE_DIRECTORY } from '../sender/send.js'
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
const DAY_MS = 24 * 60 * 60 * 1000
const cleaned = new Set<string>()

/** Forgets which folders this process cleaned; for tests. */
export function resetCleanedFolders(): void {
  cleaned.clear()
}

// Run with a private cwd so filesystem lookups stay relative to the verified directory.
// Start the runtime at the filesystem root before entering the Log directory.
const RETENTION_SCRIPT = `
  const { lstatSync, readFileSync, readdirSync, unlinkSync } = require('node:fs')
  const { join, parse, sep } = require('node:path')
  const { folder, cutoff, keepWriterId, stateName, segmentPattern } = JSON.parse(readFileSync(0, 'utf8'))
  const segmentName = new RegExp(segmentPattern)
  const stat = (name) => lstatSync(name, { throwIfNoEntry: false })
  const sameDirectory = (a, b) => b?.isDirectory() && a.dev === b.dev && a.ino === b.ino
  function enter(name, path, expected) {
    try {
      process.chdir(name)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
      throw error
    }
    if (process.cwd() !== path || !sameDirectory(expected, stat('.'))) {
      throw new Error('Log directory changed during retention')
    }
    return true
  }
  function expire(name, unused = () => true) {
    const entry = stat(name)
    if (!entry?.isFile() || entry.nlink !== 1 || entry.mtimeMs >= cutoff || !unused()) return false
    try {
      unlinkSync(name)
      return true
    } catch (error) {
      if (error.code === 'ENOENT') return false
      throw error
    }
  }
  function clean() {
    let path = parse(folder).root
    for (const component of folder.slice(path.length).split(sep)) {
      const entry = stat(component)
      path = join(path, component)
      if (!entry?.isDirectory() || !enter(component, path, entry)) return 0
    }
    const directory = stat('.')
    let removed = 0
    for (const name of readdirSync('.')) {
      if (!segmentName.test(name) || (keepWriterId !== undefined && name.includes(keepWriterId))) continue
      if (expire(name)) removed++
    }

    const state = stat(stateName)
    const statePath = join(folder, stateName)
    if (!state?.isDirectory() || !enter(stateName, statePath, state)) return removed
    for (const name of readdirSync('.')) {
      if (!name.endsWith('.done')) continue
      const stem = name.slice(0, -5)
      const source = stem + '.jsonl'
      if (!segmentName.test(source)) continue
      expire(name, () => {
        if (process.cwd() !== statePath || !sameDirectory(directory, stat('..'))) {
          throw new Error('Log directory changed during retention')
        }
        return !stat(stem + '.seen') && !stat(join('..', source))
      })
    }
    return removed
  }
  process.stdout.write(String(clean()))
`

/** Expires old segments and unused completion markers once per folder per process. Returns the segment count. */
export function cleanLocalCopy(options: {
  folder: string
  keepDays: number
  now: number
  /** Files whose name contains this are never deleted. */
  keepWriterId?: string
}): number {
  const { folder, keepWriterId } = options
  if (cleaned.has(folder)) return 0
  cleaned.add(folder)
  const cutoff = options.now - options.keepDays * DAY_MS
  const runtimeArgs = process.versions.bun ? ['--config=/dev/null', '--no-env-file'] : []
  const child = spawnSync(process.execPath, [...runtimeArgs, '-e', RETENTION_SCRIPT], {
    cwd: resolve(folder, '/'),
    env: { BUN_BE_BUN: '1', NODE_ENV: 'production' },
    input: JSON.stringify({
      folder,
      cutoff,
      keepWriterId,
      stateName: DELIVERY_STATE_DIRECTORY,
      segmentPattern: COPY_FILE.source
    }),
    encoding: 'utf8'
  })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`Could not expire Log files in ${folder}: ${child.stderr.trim()}`)
  return Number(child.stdout)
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
