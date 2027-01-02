import {
  createOtlpSource,
  createReader,
  type OtelRecord,
  type ReadGap,
  type Reader
} from '@attalabs/vinaya-log-sdk/reader'
import {
  EARLIER_RECORDS_MAX,
  EARLIER_RUN_RECORDS_MAX,
  EARLIER_RUNS_MAX,
  type EarlierBounds,
  readEarlierRecords,
  routeLines
} from './earlier-records'
import { credentialVarNames, type LogSourceSpec, resolveReadHeaders, type BrainRepository } from './repository'

/**
 * What a source of records hands the picture service, and the one source that needs no file system: a repository's
 * records route on its Log server.
 */

/** Records a server opening reads back from the records route's newest position. */
export const DEFAULT_STRETCH = 5_000
/** Records the records route hands per page: its own maximum. */
export const RECORDS_PAGE_MAX = 1_000
/** Pages one read takes from a server before it waits for the next poll. */
const PAGES_PER_READ = 50

/** What one read of a source hands: records in reading order, and what could not be read. */
export type RecordBatch = {
  records: OtelRecord[]
  gaps: ReadGap[]
  /** The cause, when the read failed after it had already read `records`: they are applied, then the failure stated. */
  failure?: string
}

export type CoverageLimitKind =
  | 'opening-limited'
  | 'earlier-records-missing'
  | 'source-gap'
  | 'unreadable-records'
  | 'capacity-limited'

export type CoverageLimit = { kind: CoverageLimitKind; detail: string }

export type FeedOpening = RecordBatch & {
  /** Where the opening started, as the source names it; `null` when it read every run it found. */
  startPosition: string | null
  /** What the opening left out. */
  limits: CoverageLimit[]
}

/**
 * One repository's source of records. `open` reads the opening stretch; `pull` reads what arrived since the last read,
 * from the position the feed keeps. Either throws, with the cause as its message, when the source cannot be read; the
 * next call reads again from the same place.
 */
export type RecordFeed = {
  readonly kind: 'folder' | 'server'
  open(): Promise<FeedOpening>
  pull(): Promise<RecordBatch>
}

export type SourceFactory = (spec: LogSourceSpec, repository: BrainRepository) => RecordFeed

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; redirect: 'error' }
) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>

export type ServerFeedOptions = {
  /** `logs.otlp.url`; the records route is `<url>/records`. */
  url: string
  /** The raw read headers, resolved against `env` only when a request is made. */
  readHeaders: Record<string, string>
  env: Record<string, string | undefined>
  fetchImpl: FetchLike
  stretch?: number
  /**
   * Opens at a multiple of this position, reading up to that many records more than the stretch. Two servers that open
   * in the same span of the Log then start at the same place, and those that also reach the same newest record read the
   * same records, earlier ones included, so they show the same tasks. Two that open at different moments can differ in
   * the earlier records they hold, since each reads up to its own newest record. A task's terminal lines are not always
   * in the same order or numbers: records of several writers that arrive in one read are interleaved by time, and two
   * servers cut their reads at different places.
   */
  align?: number
  pageSize?: number
  /** Smaller bounds on the earlier records an opening reads; each one left out keeps its default. */
  earlier?: Partial<EarlierBounds>
  home?: string
}

/** Where an opening starts: the stretch back from the newest position, moved back to a multiple of `align`. */
export function openingPosition(head: number, stretch: number, align = 1): number {
  const start = Math.max(0, head - stretch)
  return start - (start % Math.max(1, align))
}

const POSITION = /^\d+$/

export function causeOf(err: unknown): string {
  if (err instanceof Error)
    return (err as Error & { code?: unknown }).code ? String((err as { code?: unknown }).code) : err.name
  return 'an unknown error'
}

/** One page of the route, as the reader's source takes it. */
type RoutePage = { documents: unknown[]; receivedTimes: unknown[]; cursor: string; count: number }

/**
 * Follows a repository's records on its Log server's records route. Opening asks the route for its newest position
 * (`vinaya-log-last-seq`), reads from that position less the stretch, and pages on with `vinaya-log-next-after`; then it
 * reads the earlier records of the runs that have no start among those, and takes them first. Every request carries the
 * resolved read headers and nothing else. A refused, failed or malformed answer is a failure whose message names the
 * cause and, for a refused credential, the variable to set — never a value.
 */
export function createServerFeed(options: ServerFeedOptions): RecordFeed {
  const pageSize = Math.max(1, Math.min(options.pageSize ?? RECORDS_PAGE_MAX, RECORDS_PAGE_MAX))
  const stretch = Math.max(0, options.stretch ?? DEFAULT_STRETCH)
  const records = `${options.url}/records`
  let failure: string | null = null
  let lastCount = 0
  let reader: Reader | null = null
  /** A page already fetched, which the reader's next read takes instead of asking the route. */
  let fetched: RoutePage | null = null

  async function get(query: string) {
    // A redirect is refused, never followed: following one could carry a custom read header to another origin.
    const init = { headers: resolveReadHeaders(options.readHeaders, options.env), redirect: 'error' as const }
    let response: Awaited<ReturnType<FetchLike>>
    try {
      response = await options.fetchImpl(`${records}?${query}`, init)
    } catch (err) {
      throw new Error(`the Log server could not be reached (${causeOf(err)}).`)
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `the read credential was refused (HTTP ${response.status}) — set ${credentialVarNames(options.readHeaders).join(', ')} to the server's read token (the value is never shown).`
      )
    }
    if (!response.ok) throw new Error(`the records route answered HTTP ${response.status}.`)
    let body: string
    try {
      body = await response.text()
    } catch (err) {
      throw new Error(`the records route's answer could not be read (${causeOf(err)}).`)
    }
    return { body, headers: response.headers }
  }

  async function fetchPage(after: string): Promise<RoutePage> {
    const { body, headers: answer } = await get(`after=${after}&limit=${pageSize}`)
    const next = answer.get('vinaya-log-next-after')
    if (next === null || !POSITION.test(next)) {
      throw new Error('the records route gave no next position (vinaya-log-next-after).')
    }
    const lines = routeLines(body)
    return {
      // A line that is no JSON document is handed on as no document, which the source reports.
      documents: lines.map((line) => line?.record ?? null),
      // A server that states no received time leaves every entry `undefined`.
      receivedTimes: lines.map((line) => line?.received_at),
      cursor: next,
      count: lines.length
    }
  }

  const source = createOtlpSource({
    name: 'the Log server',
    foreign: false,
    ...(options.home === undefined ? {} : { home: options.home }),
    async supply(cursor) {
      try {
        const page = fetched ?? (await fetchPage(cursor ?? '0'))
        fetched = null
        lastCount = page.count
        failure = null
        return page
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err)
        lastCount = 0
        throw err
      }
    }
  })

  /** One read through the reader; a supplier failure becomes this read's failure, the position unchanged. */
  async function read(r: Reader): Promise<RecordBatch & { count: number }> {
    const update = await r.pull()
    if (update.gaps.some((gap) => gap.kind === 'source_unavailable')) {
      throw new Error(failure ?? 'the records route could not be read.')
    }
    return { records: update.records, gaps: update.gaps, count: lastCount }
  }

  /**
   * Reads page after page. The reader's position has already moved past every page that succeeded, so when a later
   * page fails the records read before it are handed back with the failure, never dropped: the next read starts at
   * the failed page and nothing before it is lost.
   */
  async function readOn(r: Reader): Promise<RecordBatch> {
    const out: RecordBatch = { records: [], gaps: [] }
    for (let page = 0; page < PAGES_PER_READ; page += 1) {
      let batch: Awaited<ReturnType<typeof read>>
      try {
        batch = await read(r)
      } catch (err) {
        if (out.records.length === 0 && out.gaps.length === 0) throw err
        return { ...out, failure: err instanceof Error ? err.message : String(err) }
      }
      out.records.push(...batch.records)
      out.gaps.push(...batch.gaps)
      if (batch.count < pageSize) break
    }
    return out
  }

  return {
    kind: 'server',
    async open() {
      const probe = await get('after=0&limit=1')
      const newest = probe.headers.get('vinaya-log-last-seq')
      if (newest === null || !POSITION.test(newest)) {
        throw new Error('the records route states no newest position (vinaya-log-last-seq).')
      }
      const head = Number(newest)
      const start = openingPosition(head, stretch, options.align)
      const next = createReader(source, {
        position: String(start),
        ...(options.home === undefined ? {} : { home: options.home })
      })
      // Page until the route brings fewer than a page: the stretch is read whole before the board is presented. A page
      // that fails after others leaves those read, and the next read asks for it again.
      const pages: RoutePage[] = []
      // The runs of a page not read are not known here, so their earlier records are not asked for.
      let cutShort = false
      for (let after = String(start); ; ) {
        let page: RoutePage
        try {
          page = await fetchPage(after)
        } catch (err) {
          if (pages.length === 0) throw err
          cutShort = true
          break
        }
        pages.push(page)
        if (page.count < pageSize) break
        after = page.cursor
      }
      const earlier = await readEarlierRecords({
        newest: pages.flatMap((page) => page.documents),
        start,
        pageSize,
        bounds: {
          runs: options.earlier?.runs ?? EARLIER_RUNS_MAX,
          runRecords: options.earlier?.runRecords ?? EARLIER_RUN_RECORDS_MAX,
          records: options.earlier?.records ?? EARLIER_RECORDS_MAX
        },
        get,
        home: options.home
      })
      // The earlier records go first. Their page leaves the reader's position where the newest records begin.
      if (earlier.documents.length > 0) {
        pages.unshift({
          documents: earlier.documents,
          receivedTimes: earlier.receivedTimes,
          cursor: String(start),
          count: earlier.documents.length
        })
      }
      const batch: RecordBatch = { records: [], gaps: [] }
      for (const page of pages) {
        fetched = page
        const update = await read(next)
        batch.records.push(...update.records)
        batch.gaps.push(...update.gaps)
      }
      reader = next
      const limits: CoverageLimit[] =
        start > 0
          ? [
              {
                kind: 'opening-limited',
                detail: `This page reads the newest ${(head - start).toLocaleString('en-US')} records of the Log. A task with no record among them, such as one paused long ago, is not shown.`
              }
            ]
          : []
      if (earlier.missing || (cutShort && start > 0)) {
        limits.push({
          kind: 'earlier-records-missing',
          detail: 'Earlier records of some tasks are missing: those tasks are shown from the newest records.'
        })
      }
      return { ...batch, startPosition: String(start), limits }
    },
    async pull() {
      if (reader === null) throw new Error('the records route was not opened.')
      return readOn(reader)
    }
  }
}
