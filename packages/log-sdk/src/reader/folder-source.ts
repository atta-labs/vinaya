import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createLineReader } from './lines.js'
import type { OtelRecord } from './records.js'
import type { RecordSource, SourceProblem } from './source.js'

const SAFE_SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/
const NEWLINE = 0x0a

export type FolderSourceOptions = {
  /** The Log folder holding the local copy's files. */
  folder: string
  /** The run whose files are read. */
  runId: string
  name?: string
  /** Defaults to `false`: the local copy is the SDK's own. */
  foreign?: boolean
  home?: string
  /** Runs after the folder is listed and before any file is opened; a test's way to let a writer move in between. */
  afterListing?: () => void | Promise<void>
  /**
   * Runs after each file the first pass reads and before the next is opened, never in the second look; a test's way to
   * let a writer move between two files.
   */
  afterFile?: (file: string) => void | Promise<void>
  /** The caller already resolved the folder and expects it to remain at this path. */
  canonicalFolder?: boolean
}

/** A place in one signal's files: the index of the file being read and the byte offset after its last whole line read. */
type Place = readonly [index: number, offset: number]

type Signal = 'traces' | 'logs'
const SIGNALS: readonly Signal[] = ['traces', 'logs']

/** A writer's places, one per signal, since a writer keeps one growing file of each. */
type Places = Partial<Record<Signal, Place>>

function placeOf(value: unknown): Place | undefined {
  return Array.isArray(value) &&
    Number.isInteger(value[0]) &&
    Number.isInteger(value[1]) &&
    value[0] >= 0 &&
    value[1] >= 0
    ? [value[0], value[1]]
    : undefined
}

function runSegment(runId: string): string {
  return SAFE_SEGMENT.test(runId) && !runId.includes('..') ? runId : 'unresolved'
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Reads a saved position. Version 2 holds one place per signal for each writer, `{ traces: [i, o], logs: [i, o] }`.
 * The earlier version 1 holds one `[i, o]` per writer, the file it was reading in a layout where every later file was
 * unread: it is read as that place for both signals, so a file of either signal numbered after it is read from its
 * start, the file itself from the offset, and every earlier file is skipped.
 */
function readPosition(position: string | undefined): Map<string, Places> {
  const places = new Map<string, Places>()
  if (position === undefined) return places
  try {
    const parsed: unknown = JSON.parse(position)
    const version = (parsed as { v?: unknown } | null)?.v
    const writers = (parsed as { w?: Record<string, unknown> } | null)?.w
    if (writers === undefined || writers === null || typeof writers !== 'object') return places
    for (const [writer, value] of Object.entries(writers)) {
      if (version === 2) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
        const entry: Places = {}
        for (const signal of SIGNALS) {
          const place = placeOf((value as Record<string, unknown>)[signal])
          if (place !== undefined) entry[signal] = place
        }
        places.set(writer, entry)
      } else {
        const place = placeOf(value)
        if (place !== undefined) places.set(writer, { traces: place, logs: place })
      }
    }
  } catch {
    // An unreadable position reads from the start.
  }
  return places
}

function writePosition(places: Map<string, Places>): string {
  const w: Record<string, Places> = {}
  for (const writer of [...places.keys()].sort()) {
    const entry = places.get(writer) as Places
    const out: Places = {}
    for (const signal of SIGNALS) if (entry[signal] !== undefined) out[signal] = entry[signal]
    if (Object.keys(out).length > 0) w[writer] = out
  }
  return JSON.stringify({ v: 2, w })
}

type Segment = { writer: string; index: number; signal: Signal; file: string }

/** The problem that names the indices from `expected` up to the one before `index`, whose files are not in the folder. */
function filesMissing(writer: string, expected: number, index: number): SourceProblem {
  return {
    kind: 'file_missing',
    writerId: writer,
    place: `writer ${writer} files ${expected}${index - 1 > expected ? `–${index - 1}` : ''}`,
    detail: `the files of writer ${writer} numbered before ${index} are gone from the folder`
  }
}

/** The problem that names a half-written line the writer never finished, at its place. */
function lineAbandoned(writer: string, place: string): SourceProblem {
  return {
    kind: 'unreadable_line',
    writerId: writer,
    place,
    detail: 'a last line was left half-written and the writer continued in a later file'
  }
}

/** The highest index a writer's places have reached, `-1` when they hold none. */
function highestIndex(entry: Places): number {
  return Math.max(-1, ...SIGNALS.map((signal) => entry[signal]?.[0] ?? -1))
}

function parsedLine(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function bytesFrom(path: string, offset: number): Promise<{ bytes: Buffer; size: number }> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat({ bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n || (await realpath(path)) !== path) {
      throw new Error('Unsafe local Log segment')
    }
    const entry = await lstat(path, { bigint: true })
    if (entry.dev !== stat.dev || entry.ino !== stat.ino || (await realpath(path)) !== path) {
      throw new Error('Local Log segment changed while opening')
    }
    const size = Number(stat.size)
    if (size <= offset) return { bytes: Buffer.alloc(0), size }
    const bytes = Buffer.alloc(size - offset)
    let filled = 0
    while (filled < bytes.length) {
      const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, offset + filled)
      if (bytesRead === 0) break
      filled += bytesRead
    }
    return { bytes: bytes.subarray(0, filled), size }
  } finally {
    await handle.close()
  }
}

/**
 * A run's local copy in a Log folder, read without changing anything in it.
 *
 * The writer of each process appends to files named
 * `<run>~<writer>~<index>.<signal>.jsonl`, keeping one open file per signal
 * and moving that signal to the next free index when its file is full or
 * after a failed write; the index counter is shared by both signals. An
 * earlier writer moved to the next index on every signal change too, and its
 * files read the same way. The source keeps, for each writer, one place per
 * signal, the index of that signal's file it was reading and the byte offset
 * after the last whole line it read there, so a poll reads on from there: the
 * rest of both growing files, then every later file of the writer, and never
 * a line twice. A last line without its newline is left unread until the
 * writer finishes it; when the writer has gone on to a later file of the same
 * signal the line is abandoned and reported. A numbered file that is missing
 * is reported. A position saved with one place per writer, as the earlier
 * source saved it, is read as that place for both signals.
 *
 * The files are read one after another while the writer goes on, so the pass
 * can hand a record and miss an earlier one, saved meanwhile in a file it had
 * already passed or did not list. A writer numbers and saves each record in
 * one step, so by then every lower number is on disk. Each read therefore
 * takes a second look: it lists the folder again, reads on from the places
 * just reached, and takes only the lines numbered below the highest number
 * the pass handed for that writer. Every other line waits for the next read.
 */
export function createFolderSource(options: FolderSourceOptions): RecordSource {
  const name = options.name ?? `local copy of ${options.runId}`
  const lines = createLineReader(name, options.home === undefined ? {} : { home: options.home })
  const pattern = new RegExp(
    `^${escaped(runSegment(options.runId))}~([A-Za-z0-9._-]+)~(\\d{12})\\.(traces|logs)\\.jsonl$`
  )

  async function segments(): Promise<Map<string, Segment[]>> {
    let names: string[]
    try {
      names = await readdir(options.folder)
    } catch {
      return new Map()
    }
    const byWriter = new Map<string, Segment[]>()
    for (const file of names) {
      const match = pattern.exec(file)
      if (match === null) continue
      const writer = match[1] as string
      const list = byWriter.get(writer) ?? []
      list.push({ writer, index: Number(match[2]), signal: match[3] as Signal, file })
      byWriter.set(writer, list)
    }
    for (const list of byWriter.values()) list.sort((a, b) => a.index - b.index)
    return byWriter
  }

  /**
   * The second look at one writer's files: hands the lines numbered below `limit` that the pass did not see. A place
   * moves, and what it moves past is reported, only when a line is taken; everything else is left to the next read.
   */
  async function lookAgain(
    folder: string,
    list: Segment[],
    entry: Places,
    limit: number,
    records: OtelRecord[],
    problems: SourceProblem[]
  ): Promise<void> {
    // A signal stops at the first line not taken: a later file of it would move its place past that line.
    const stopped = new Set<Signal>()
    // The half-written last lines of files a signal's place has not moved past yet.
    const halves = new Map<Signal, SourceProblem[]>()
    for (const segment of list) {
      const { writer, signal, index, file } = segment
      const place = entry[signal]
      if (stopped.has(signal) || (place !== undefined && index < place[0])) continue
      const offset = place !== undefined && index === place[0] ? place[1] : 0
      let bytes: Buffer
      try {
        bytes = (await bytesFrom(join(folder, file), offset)).bytes
      } catch {
        stopped.add(signal)
        continue
      }
      let start = 0
      for (;;) {
        const end = bytes.indexOf(NEWLINE, start)
        if (end === -1) break
        // Judged by its parsed document: the line reader would remember an earlier-format line that is then left.
        const found = lines.readDocument(parsedLine(bytes.subarray(start, end).toString('utf8'))) ?? []
        const below = found.every(({ writerId, seq }) => writerId === writer && seq !== null && seq < limit)
        if (found.length === 0 || !below) {
          stopped.add(signal)
          break
        }
        records.push(...found)
        start = end + 1
      }
      if (start > 0) {
        let expected = highestIndex(entry) + 1
        for (const listed of list) {
          if (listed.index < expected || listed.index > index) continue
          if (listed.index > expected) problems.push(filesMissing(writer, expected, listed.index))
          expected = listed.index + 1
        }
        problems.push(...(halves.get(signal) ?? []))
        halves.delete(signal)
        entry[signal] = [index, offset + start]
      }
      if (start < bytes.length && !stopped.has(signal)) {
        halves.set(signal, [...(halves.get(signal) ?? []), lineAbandoned(writer, `${file}@${offset + start}`)])
      }
    }
  }

  return {
    name,
    foreign: options.foreign ?? false,
    async read(position) {
      const places = readPosition(position)
      const records: OtelRecord[] = []
      const problems: SourceProblem[] = []
      const folder = options.canonicalFolder
        ? options.folder
        : await realpath(options.folder).catch(() => options.folder)
      const byWriter = await segments()
      await options.afterListing?.()
      // The highest number this pass handed for each writer, by the numbers the writer itself gave.
      const limits = new Map<string, number>()

      for (const writer of [...byWriter.keys()].sort()) {
        const list = byWriter.get(writer) as Segment[]
        // The highest index of each signal: only that file can still grow, so only a line it left half-written waits.
        const lastOf = new Map<Signal, number>()
        for (const segment of list) lastOf.set(segment.signal, segment.index)
        const entry: Places = { ...places.get(writer) }
        places.set(writer, entry)
        // Every index up to the highest place was seen in an earlier read; only files numbered after it are new.
        const high = highestIndex(entry)
        let expected = high + 1
        for (const segment of list) {
          const place = entry[segment.signal]
          if (place !== undefined && segment.index < place[0]) continue
          const current = place !== undefined && segment.index === place[0]
          if (segment.index > high) {
            if (segment.index > expected) {
              problems.push(filesMissing(writer, expected, segment.index))
            }
            expected = segment.index + 1
          }
          const path = join(folder, segment.file)
          const offset = current ? (place as Place)[1] : 0
          let read: { bytes: Buffer; size: number }
          try {
            read = await bytesFrom(path, offset)
          } catch {
            problems.push({
              kind: 'file_missing',
              writerId: writer,
              place: segment.file,
              detail: `${segment.file} was listed but could not be read`
            })
            // Keep the offset already read when this is the file being read on.
            if (!current) entry[segment.signal] = [segment.index, 0]
            continue
          }
          const { bytes } = read
          let consumed = 0
          let start = 0
          for (;;) {
            const end = bytes.indexOf(NEWLINE, start)
            if (end === -1) break
            const text = bytes.subarray(start, end).toString('utf8').trim()
            if (text !== '') {
              const result = lines.readLine(text)
              records.push(...result.records)
              for (const { writerId, seq } of result.records) {
                if (writerId === writer && seq !== null) limits.set(writer, Math.max(seq, limits.get(writer) ?? seq))
              }
              if (result.problem !== null) {
                problems.push({
                  kind: 'unreadable_line',
                  writerId: writer,
                  place: `${segment.file}@${offset + start}`,
                  detail: result.problem.detail
                })
              }
            }
            start = end + 1
            consumed = start
          }
          if (start < bytes.length && segment.index !== lastOf.get(segment.signal)) {
            // The writer finished this file with a half-written line and went on in a later file of the same signal.
            problems.push(lineAbandoned(writer, `${segment.file}@${offset + start}`))
            consumed = bytes.length
          }
          entry[segment.signal] = [segment.index, offset + consumed]
          await options.afterFile?.(segment.file)
        }
      }

      if (limits.size > 0) {
        const listedAgain = await segments()
        for (const [writer, limit] of limits) {
          const list = listedAgain.get(writer) ?? []
          await lookAgain(folder, list, places.get(writer) as Places, limit, records, problems)
        }
      }
      return { records, problems, position: writePosition(places) }
    }
  }
}
