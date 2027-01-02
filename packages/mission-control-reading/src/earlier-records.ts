import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S, spanName } from '@attalabs/vinaya-log-sdk/catalogue'
import { createLineReader, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'

/**
 * What an opening on a records route reads beyond the newest records: the earlier records of every run that names a
 * task among them and has no start there. Each such run is asked for by its trace, which every record carries, from its
 * first record up to the position where the newest records begin. What is read is bounded, and which runs are read
 * depends on the records alone, never on a clock or on which answer came first.
 */

/** Runs whose earlier records one opening reads: those with the newest records first. */
export const EARLIER_RUNS_MAX = 20
/** A run with more earlier records than this is left out whole. */
export const EARLIER_RUN_RECORDS_MAX = 5_000
/** Earlier records one opening takes in all: the first run that does not fit, and every run after it, is left out. */
export const EARLIER_RECORDS_MAX = 30_000
/** Requests for earlier records open at once. */
export const EARLIER_AT_ONCE = 4

const TRACE_ID = /^[0-9a-f]{32}$/
const TASK_REFERENCE = /^(?:[^#\s/]+\/[^#\s/]+#|#)?[1-9]\d*$/
const POSITION = /^\d+$/
/** The names the Log SDK's session hooks write under. */
const SESSION_WRITERS: readonly string[] = ['claude-code', 'codex']

/** One line of the records route. */
export type RouteLine = { seq?: unknown; record?: unknown; received_at?: unknown } | null

/** A page's lines; `null` for a line that is not a JSON document. */
export function routeLines(body: string): RouteLine[] {
  return body
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      try {
        return JSON.parse(line) as RouteLine
      } catch {
        return null
      }
    })
}

export type EarlierBounds = { runs: number; runRecords: number; records: number }

export type EarlierRead = {
  /** The earlier records' documents, in the order of their positions. */
  documents: unknown[]
  receivedTimes: unknown[]
  /** Whether any run that should have been read was not. */
  missing: boolean
}

type Entry = { seq: number; document: unknown; receivedAt: unknown }

/** How reading one run ended. `ignored`: the server answered with another trace's records. */
type RunRead = { kind: 'read'; entries: Entry[] } | { kind: 'too-long' | 'failed' | 'ignored' }

type Decode = (document: unknown) => readonly OtelRecord[]

/** A record of a chat session itself: such a run is no row of the board, however long it is. */
function isSessionRecord(record: OtelRecord): boolean {
  const service = record.resource[A.serviceName]
  if (SESSION_WRITERS.some((host) => service === host)) return true
  return (
    record.kind === 'span' &&
    service === 'vinaya-sweep' &&
    SESSION_WRITERS.some((host) => record.name === spanName(S.run, host))
  )
}

function namesTask(record: OtelRecord): boolean {
  const reference = record.attributes[A.workRef]
  return typeof reference === 'string' && TASK_REFERENCE.test(reference) && !isSessionRecord(record)
}

/**
 * The traces to read, the one with the newest record first. A run whose newest records are merge records alone is not
 * one: the job that records a merge writes it on a run of its own, which has no earlier record and never a start.
 */
function unstartedRuns(newest: readonly unknown[], decode: Decode): string[] {
  const runs = new Map<string, { last: number; started: boolean; named: boolean; worked: boolean }>()
  newest.forEach((document, index) => {
    for (const record of decode(document)) {
      const trace = record.traceId.toLowerCase()
      if (!TRACE_ID.test(trace)) continue
      const run = runs.get(trace) ?? { last: index, started: false, named: false, worked: false }
      run.last = index
      run.started ||= record.name === E.runStarted
      run.named ||= namesTask(record)
      run.worked ||= record.name !== E.changeMerged
      runs.set(trace, run)
    }
  })
  return [...runs]
    .filter(([, run]) => run.named && run.worked && !run.started)
    .sort(([, a], [, b]) => b.last - a.last)
    .map(([trace]) => trace)
}

export async function readEarlierRecords(options: {
  /** The newest records' documents, in the order of their positions. */
  newest: readonly unknown[]
  /** The position the newest records were read after: no record past it is taken here. */
  start: number
  pageSize: number
  bounds: EarlierBounds
  /** One request of the records route with this query. */
  get(query: string): Promise<{ body: string; headers: { get(name: string): string | null } }>
  home?: string | undefined
}): Promise<EarlierRead> {
  const { newest, start, pageSize, bounds, get } = options
  const lines = createLineReader('the Log server', options.home === undefined ? {} : { home: options.home })
  const decode: Decode = (document) =>
    (typeof document === 'string' ? lines.readLine(document).records : lines.readDocument(document)) ?? []

  async function readRun(trace: string): Promise<RunRead> {
    const entries: Entry[] = []
    let after = 0
    for (;;) {
      const answer = await get(`after=${after}&limit=${pageSize}&trace=${trace}`)
      const page = routeLines(answer.body)
      // A server that does not know the parameter answers with the first records of its whole store.
      if (page.some((line) => decode(line?.record ?? null).some((r) => r.traceId.toLowerCase() !== trace))) {
        return { kind: 'ignored' }
      }
      let reached = page.length < pageSize
      for (const line of page) {
        const seq = line?.seq
        if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) return { kind: 'failed' }
        if (seq > start) reached = true
        else entries.push({ seq, document: line?.record ?? null, receivedAt: line?.received_at })
      }
      if (entries.length > bounds.runRecords) return { kind: 'too-long' }
      if (reached) return { kind: 'read', entries }
      const next = answer.headers.get('vinaya-log-next-after')
      if (next === null || !POSITION.test(next) || Number(next) <= after) return { kind: 'failed' }
      after = Number(next)
      if (after >= start) return { kind: 'read', entries }
    }
  }

  const candidates = start > 0 ? unstartedRuns(newest, decode) : []
  const selected = candidates.slice(0, Math.max(0, bounds.runs))
  const results: (RunRead | undefined)[] = []
  let next = 0
  let ignored = false

  async function readNext(): Promise<void> {
    const index = next++
    // The runs before this one already overflow the total, so it is left out whatever it holds: it is not asked for.
    const before = results.slice(0, index).reduce((sum, r) => sum + (r?.kind === 'read' ? r.entries.length : 0), 0)
    if (before > bounds.records) return
    const result = await readRun(selected[index] as string).catch((): RunRead => ({ kind: 'failed' }))
    results[index] = result
    if (result.kind === 'ignored') ignored = true
  }

  // The first run is asked for alone, so a server that answers it without knowing the parameter is asked once.
  if (selected.length > 0) await readNext()
  await Promise.all(
    Array.from({ length: EARLIER_AT_ONCE }, async () => {
      while (next < selected.length && !ignored) await readNext()
    })
  )
  if (ignored) return { documents: [], receivedTimes: [], missing: true }

  const taken: Entry[] = []
  let missing = candidates.length > selected.length
  let full = false
  for (let index = 0; index < selected.length; index += 1) {
    const result = results[index]
    if (result?.kind === 'read' && !full && taken.length + result.entries.length <= bounds.records) {
      for (const entry of result.entries) taken.push(entry)
      continue
    }
    missing = true
    full ||= result?.kind === 'read'
  }
  taken.sort((a, b) => a.seq - b.seq)
  return {
    documents: taken.map((entry) => entry.document),
    receivedTimes: taken.map((entry) => entry.receivedAt),
    missing
  }
}
