/**
 * The statistics store (`harness/kernel/telemetry/statistics.md`): one run
 * summary per run, keyed by trace id, and the position collecting last reached
 * on a Log server. It lives in its own folder under the repository's runtime
 * folder, never inside the Log's local-copy folder, whose cleaning deletes
 * files older than `logs.keepDays`. Nothing here deletes a summary: they stay
 * until a person removes the folder.
 */

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunSummary } from './summary'

/** The folder name, under the repository's runtime folder, that holds the store. */
export const STATISTICS_DIRNAME = 'statistics'

/** The store's folder for a repository's runtime folder. */
export function statisticsStoreDir(runtimeDir: string): string {
  return join(runtimeDir, STATISTICS_DIRNAME)
}

/** Where collecting from one Log server last stopped, and the runs it must read again. */
export type StoredPosition = {
  /** The records route the position belongs to: a position of another route is not used. */
  readonly route: string
  /** The sequence number to read after. */
  readonly after: number
  /** Run ids whose run span had not arrived when last read. */
  readonly pending: readonly string[]
}

/** What putting a summary did. */
export type PutResult = 'added' | 'replaced' | 'kept'

export type StatisticsStore = {
  get(traceId: string): Promise<RunSummary | null>
  /** Keeps the summary of a trace: a finished one already stored stays, an unfinished one is replaced. */
  put(summary: RunSummary): Promise<PutResult>
  traceIds(): Promise<string[]>
  position(): Promise<StoredPosition | null>
  savePosition(position: StoredPosition): Promise<void>
}

const TRACE_ID = /^[0-9a-f]{32}$/
const SUMMARIES = 'summaries'
const POSITION = 'position.json'

async function writeWhole(path: string, text: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, text, { mode: 0o600 })
  await rename(temporary, path)
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

export function createStatisticsStore(dir: string): StatisticsStore {
  const summaries = join(dir, SUMMARIES)
  const fileOf = (traceId: string): string => {
    if (!TRACE_ID.test(traceId)) throw new Error(`not a trace id: ${JSON.stringify(traceId)}`)
    return join(summaries, `${traceId}.json`)
  }

  async function get(traceId: string): Promise<RunSummary | null> {
    const text = await readText(fileOf(traceId))
    if (text === null) return null
    try {
      return JSON.parse(text) as RunSummary
    } catch {
      return null
    }
  }

  return {
    get,
    async put(summary) {
      const existing = await get(summary.traceId)
      if (existing?.finished) return 'kept'
      const text = `${JSON.stringify(summary)}\n`
      if (existing !== null && `${JSON.stringify(existing)}\n` === text) return 'kept'
      await mkdir(summaries, { recursive: true, mode: 0o700 })
      await writeWhole(fileOf(summary.traceId), text)
      return existing === null ? 'added' : 'replaced'
    },
    async traceIds() {
      try {
        return (await readdir(summaries))
          .filter((name) => name.endsWith('.json'))
          .map((name) => name.slice(0, -'.json'.length))
          .filter((name) => TRACE_ID.test(name))
          .sort()
      } catch {
        return []
      }
    },
    async position() {
      const text = await readText(join(dir, POSITION))
      if (text === null) return null
      try {
        const parsed = JSON.parse(text) as Partial<StoredPosition>
        if (
          typeof parsed.route !== 'string' ||
          typeof parsed.after !== 'number' ||
          !Number.isInteger(parsed.after) ||
          parsed.after < 0 ||
          !Array.isArray(parsed.pending)
        ) {
          return null
        }
        return {
          route: parsed.route,
          after: parsed.after,
          pending: parsed.pending.filter((id): id is string => typeof id === 'string')
        }
      } catch {
        return null
      }
    },
    async savePosition(position) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeWhole(join(dir, POSITION), `${JSON.stringify(position)}\n`)
    }
  }
}
