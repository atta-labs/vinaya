import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import { createOtlpSource, createReader, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import {
  type RunSummary,
  SUMMARY_VERSION,
  summarizeRun,
  withSummaryVersion
} from '@harness/kernel/telemetry/statistics/summary'
import type { VibeMerge } from './vibe'

/**
 * Every run of one Log server, summarized with the harness's own `summarizeRun` and kept in memory. The Brain and
 * `vinaya stats` collect into a store on disk; this is for a server that has neither a checkout nor a disk that lasts.
 *
 * It reads the records route twice over, as the collector does: once from end to end to learn which runs started and
 * where each was last written to, then each run whole through the route's `run` filter. Both reads take several
 * requests at a time. The route's positions only grow and its records never change, so a full stretch of the Log and a
 * run as it stood at the end of one are the same whenever they are read: `remember` may keep them for good, and a server
 * that starts later then asks the Log only for what is new.
 */

/** Records the route hands per page: its own maximum. */
const PAGE = 1_000
/** Records in one stretch of the Log, noted and remembered as one. */
export const RUNS_STRETCH = 5_000
/** Stretches noted at once. */
const STRETCHES_AT_ONCE = 6
/** Runs read whole at once: fewer, because one run may hold tens of thousands of records in memory. */
const RUNS_AT_ONCE = 4
/** Times one page is asked for before the read fails. */
const TRIES = 3
/** Records read at each step of the search for where a date starts. */
const PROBE = 100
/** How far before the date the reading starts: a record may reach the server some hours after it was written. */
const LATE_MS = 24 * 60 * 60 * 1000

export type RunsFetch = (
  url: string,
  init: { headers: Record<string, string>; redirect: 'error' }
) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>

/** Gives the value kept under `key`, or makes it, keeps it and gives it. Only values that never change are asked for. */
export type Remember = <T>(key: string, make: () => Promise<T>) => Promise<T>

export type LogRunsOptions = {
  /** The records route's full address, without a query. */
  recordsUrl: string
  /** The read headers, already resolved. */
  headers: Record<string, string>
  fetchImpl: RunsFetch
  /** By default nothing outlives this reading. */
  remember?: Remember
  /**
   * Only runs started at or after this time are read whole and given, and the Log before it is left unread; by default
   * every run is. A function is asked at each use, for a period that moves.
   */
  sinceMs?: number | (() => number)
}

export type LogRuns = {
  /** Reads what is new. Throws when the Log cannot be read; what was read before stays, and the next call reads on. */
  refresh(): Promise<void>
  /** The summary of every run read so far that started late enough. */
  summaries(): RunSummary[]
  /** Every merge the Log records with the work it names, whichever run wrote it. */
  merges(): VibeMerge[]
  /** Runs read and runs found; `null` until every run of the Log is found. */
  progress(): { read: number; total: number } | null
  /**
   * Records looked through so far and records to look through, counted from where the reading starts, a little before
   * the period; `null` until the Log's end is known.
   */
  reach(): { read: number; total: number } | null
}

/** What a part of the Log says: the id and the time of each run that started in it (`null` when unknown), every trace written to, and the merges it names. */
type Noted = {
  started: [traceId: string, runId: string, atMs: number | null][]
  touched: string[]
  merges: VibeMerge[]
}

/** The read credential was refused: asking again changes nothing. */
class Refused extends Error {}

type Page = { lines: string[]; next: number; head: number }

const TRACE = /"traceId":"([0-9a-f]{32})"/i

const documentsOf = (lines: readonly string[]): unknown[] =>
  lines.map((line) => (JSON.parse(line) as { record: unknown }).record)

async function decode(lines: readonly string[]): Promise<OtelRecord[]> {
  const source = createOtlpSource({
    name: 'log server',
    supply: async () => ({ documents: documentsOf(lines) }),
    foreign: false
  })
  return (await createReader(source).readAll()).records
}

/** The run a record starts, by its started event or by its run span; `null` for any other record. */
function startedRun(record: OtelRecord): string | null {
  const starts =
    (record.kind === 'started' && record.name === E.runStarted) ||
    (record.kind === 'span' && record.name === S.run && record.parentSpanId === null)
  const id = starts ? record.attributes[A.runId] : null
  return typeof id === 'string' && id !== '' ? id : null
}

/** Whether a stored line may start a run or tell of a merge, by the names it holds: a page is a thousand records, and few of them do. */
const mayMatter = (line: string): boolean =>
  line.includes(E.runStarted) || line.includes(S.run) || line.includes(E.changeMerged)

/** When a record was written, or its span ended. */
const timeOf = (record: OtelRecord): number =>
  record.time === null ? Number.NaN : Number(BigInt(record.time) / 1_000_000n)

/** The merge a record tells of: the work it names, and when. `null` for any other record. */
function mergeOf(record: OtelRecord): VibeMerge | null {
  if (record.kind !== 'event' || record.name !== E.changeMerged) return null
  const workRef = record.attributes[A.workRef]
  const atMs = timeOf(record)
  return typeof workRef === 'string' && workRef !== '' && Number.isFinite(atMs) ? { workRef, atMs } : null
}

/** `work` over every item, `atOnce` at a time; the first failure starts nothing more and is thrown once all have ended. */
async function each<T>(items: readonly T[], atOnce: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  let failure: { error: unknown } | null = null
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined && failure === null; item = queue.shift()) {
      try {
        await work(item)
      } catch (error) {
        failure ??= { error }
      }
    }
  }
  await Promise.all(Array.from({ length: atOnce }, worker))
  if (failure !== null) throw (failure as { error: unknown }).error
}

export function createLogRuns({
  recordsUrl,
  headers,
  fetchImpl,
  remember = (_, make) => make(),
  sinceMs = Number.NEGATIVE_INFINITY
}: LogRunsOptions): LogRuns {
  const since = typeof sinceMs === 'function' ? sinceMs : () => sinceMs
  /** The stretch the reading starts at; `null` until it is looked for. */
  let first: number | null = null
  /** The run id of each trace that started a run. */
  const runs = new Map<string, string>()
  /** The position each trace was last written to by, as far as the Log was noted. */
  const written = new Map<string, number>()
  const held = new Map<string, { at: number; summary: RunSummary | null }>()
  const stretches = new Set<number>()
  const merged: VibeMerge[] = []
  /** The Log is noted to here. */
  let noted = 0
  let found = false
  let newest = 0

  /** One page, asked for again when it does not come: a first read of a long Log makes thousands of requests. */
  async function page(after: number, limit: number, run?: string): Promise<Page> {
    for (let tries = 1; ; tries += 1) {
      try {
        return await ask(after, limit, run)
      } catch (error) {
        if (tries >= TRIES || error instanceof Refused) throw error
      }
    }
  }

  async function ask(after: number, limit: number, run?: string): Promise<Page> {
    const query = new URLSearchParams({ after: String(after), limit: String(limit), ...(run ? { run } : {}) })
    const response = await fetchImpl(`${recordsUrl}?${query}`, { headers, redirect: 'error' })
    if (response.status === 401 || response.status === 403) throw new Refused('the read credential was refused.')
    if (!response.ok) throw new Error(`the records route answered HTTP ${response.status}.`)
    const next = response.headers.get('vinaya-log-next-after')
    const head = response.headers.get('vinaya-log-last-seq')
    if (!/^\d+$/.test(next ?? '') || !/^\d+$/.test(head ?? '')) throw new Error('the records route gave no position.')
    const lines = (await response.text()).split('\n').filter((line) => line.trim() !== '')
    return { lines, next: Number(next), head: Number(head) }
  }

  async function note(from: number, to: number): Promise<Noted> {
    const started: Noted['started'] = []
    const touched = new Set<string>()
    const merges: VibeMerge[] = []
    for (let after = from; after < to; ) {
      const { lines, next } = await page(after, Math.min(PAGE, to - after))
      if (lines.length === 0 || next <= after) throw new Error('the records route ended before its newest position.')
      for (const line of lines) {
        const trace = TRACE.exec(line)?.[1]
        if (trace) touched.add(trace.toLowerCase())
      }
      for (const record of await decode(lines.filter(mayMatter))) {
        const merge = mergeOf(record)
        if (merge !== null) merges.push(merge)
        const run = startedRun(record)
        // The route's filter finds a run by the trace its id gives; a record of any other trace is not its start.
        if (run !== null && traceIdFor(run) === record.traceId) {
          const atMs = timeOf(record)
          started.push([record.traceId, run, Number.isFinite(atMs) ? atMs : null])
        }
      }
      after = next
    }
    return { started, touched: [...touched], merges }
  }

  /**
   * The start of a stretch that holds nothing later than `bound`, found by halving: positions grow as records arrive,
   * so only a few pages are read. The newest time of a page decides, so one record delivered late does not mislead.
   */
  async function startOf(head: number, bound: number): Promise<number> {
    let low = 0
    let high = head
    while (Number.isFinite(bound) && high - low > RUNS_STRETCH) {
      const middle = Math.floor((low + high) / 2)
      const { lines } = await page(middle, PROBE)
      const times = (await decode(lines)).map(timeOf).filter(Number.isFinite)
      if (times.length > 0 && Math.max(...times) < bound) low = middle
      else high = middle
    }
    return low - (low % RUNS_STRETCH)
  }

  function keep({ started, touched, merges }: Noted, end: number): void {
    merged.push(...merges)
    // A span's time is its end, so a run may be read whole and still prove too old: `summaries` leaves it out.
    for (const [trace, run, atMs] of started) if (atMs === null || atMs >= since()) runs.set(trace, run)
    for (const trace of touched) written.set(trace, Math.max(end, written.get(trace) ?? 0))
  }

  async function summary(run: string): Promise<RunSummary | null> {
    let more = true
    let failure: { error: unknown } | null = null
    const source = createOtlpSource({
      name: 'log server',
      foreign: false,
      async supply(cursor) {
        if (!more) return { documents: [], cursor }
        const after = Number(cursor ?? 0)
        try {
          const { lines, next } = await page(after, PAGE, run)
          more = lines.length === PAGE && next > after
          return { documents: documentsOf(lines), cursor: String(next) }
        } catch (error) {
          failure = { error }
          throw error
        }
      }
    })
    // A page is decoded as it comes and its text let go. No record is handed on past a missing one until the last page
    // is read, so each writer's records keep their order as if the run had come in one piece.
    const reader = createReader(source, { patience: Number.POSITIVE_INFINITY })
    const records: OtelRecord[] = []
    while (more && failure === null) records.push(...(await reader.pull()).records)
    if (failure !== null) throw (failure as { error: unknown }).error
    records.push(...(await reader.readAll()).records)
    const read = summarizeRun(records)
    return read === null ? null : withSummaryVersion(read)
  }

  const startedLateEnough = ({ startedAt }: RunSummary): boolean => {
    const bound = since()
    return bound === Number.NEGATIVE_INFINITY || (startedAt.known && Date.parse(startedAt.value) >= bound)
  }

  return {
    async refresh() {
      const { head } = await page(noted, 1)
      first ??= await startOf(head, since() - LATE_MS)
      newest = head
      const settled = head - (head % RUNS_STRETCH)
      const whole: number[] = []
      for (let start = first; start < settled; start += RUNS_STRETCH) if (!stretches.has(start)) whole.push(start)
      await each(whole, STRETCHES_AT_ONCE, async (start) => {
        const end = start + RUNS_STRETCH
        keep(await remember(`${recordsUrl} stretch 3 ${start}-${end}`, () => note(start, end)), end)
        stretches.add(start)
      })
      const from = Math.max(noted, settled, first)
      if (head > from) keep(await note(from, head), head)
      noted = Math.max(noted, head)
      found = true

      const changed = [...runs].filter(([trace]) => (held.get(trace)?.at ?? -1) < (written.get(trace) ?? 0))
      await each(changed, RUNS_AT_ONCE, async ([trace, run]) => {
        const at = written.get(trace) ?? 0
        const read = () => summary(run)
        // A run written to since the last full stretch may be written to again: only a settled one is worth keeping.
        const kept = at <= settled ? remember(`${recordsUrl} run ${SUMMARY_VERSION} ${run} ${at}`, read) : read()
        held.set(trace, { at, summary: await kept })
      })
    },
    summaries: () =>
      [...held.values()].flatMap(({ summary: read }) => (read === null || !startedLateEnough(read) ? [] : [read])),
    merges: () => [...merged],
    progress: () => (found ? { read: held.size, total: runs.size } : null),
    reach: () => {
      if (first === null) return null
      const total = newest - first
      return { read: found ? total : Math.min(total, stretches.size * RUNS_STRETCH), total }
    }
  }
}
