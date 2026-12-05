/**
 * Collecting run summaries (`harness/kernel/telemetry/statistics.md`): one run
 * at a time from the Log's local-copy folder, and from a Log server's
 * OpenTelemetry records route, into the statistics store. The folder, the
 * route, the resolved read headers and `fetch` all arrive as arguments —
 * nothing here reads config or the environment — so a fake `fetch` proves
 * every behaviour with no network. A run is never summarized from one page of
 * the route: a run found there is read whole through the route's `run` filter.
 */

import { readdir } from 'node:fs/promises'
import {
  ATTRIBUTE_NAMES as A,
  createFolderSource,
  createOtlpSource,
  createReader,
  EVENT_NAMES as E,
  type OtelRecord,
  SPAN_NAMES as S,
  traceIdFor
} from '@attalabs/vinaya-log-sdk'
import { createStatisticsStore, type StatisticsStore } from './store'
import { type RunSummary, summarizeRun } from './summary'

/** The route's own page bound (`apps/log-server/specs/server.md` § 5). */
export const RECORDS_PAGE_MAX = 1000

/** Each request's own timeout. */
export const RECORDS_TIMEOUT_MS = 10_000

/** The most pages one read follows: a server that never stops paging is a failure, not an endless read. */
export const MAX_PAGES = 5_000

/** The most bytes one page's body may hold: the route's own page is at most a thousand records, far below this. */
export const MAX_PAGE_BYTES = 64 * 1024 * 1024

export type CollectFetch = (input: string, init?: RequestInit) => Promise<Response>

export type CollectServer = {
  /** The records route's full address, `…/otlp/records`, without a query. */
  recordsUrl: string
  /** The read headers, already resolved: the caller holds the credential, never this module. */
  headers: Readonly<Record<string, string>>
  fetch: CollectFetch
  /** The names of the variables that hold the read credential, so a refusal can say which to set. Never their values. */
  credentialVariables?: readonly string[]
}

export type CollectOptions = {
  /** The Log's local-copy folder. */
  folder: string
  /** The statistics store's folder (`statisticsStoreDir`). */
  storeDir: string
  /** Omitted: only the local copy is collected. */
  server?: CollectServer
}

export type ServerFailureKind = 'credential' | 'unreachable' | 'server-error'

export type ServerOutcome =
  | { readonly state: 'not-asked' }
  | { readonly state: 'read'; readonly after: number }
  | { readonly state: 'failed'; readonly kind: ServerFailureKind; readonly message: string }

export type CollectReport = {
  /** Runs read in this collect, from the folder and from the server. A run already stored finished is not read again. */
  readonly runsRead: number
  /** Summaries stored for a trace the store had none of. */
  readonly summariesAdded: number
  /** Runs read in this collect whose run span had not ended. */
  readonly unfinished: number
  /** Runs read, or traces seen on the server, with no run start. */
  readonly noRunStart: number
  readonly server: ServerOutcome
}

class ServerFailure extends Error {
  readonly kind: ServerFailureKind
  constructor(kind: ServerFailureKind, message: string) {
    super(message)
    this.kind = kind
    this.name = 'ServerFailure'
  }
}

const RUN_FILE = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)~[A-Za-z0-9._-]+~\d{12}\.(?:logs|traces)\.jsonl$/

/** The run ids of a local-copy folder, from its file names. */
export async function listRunIds(folder: string): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(folder)
  } catch {
    return []
  }
  const ids = new Set<string>()
  for (const name of names) {
    const match = RUN_FILE.exec(name)
    const id = match?.[1]
    if (id !== undefined && !id.includes('..')) ids.add(id)
  }
  return [...ids].sort()
}

async function decode(documents: readonly unknown[]): Promise<OtelRecord[]> {
  const source = createOtlpSource({ name: 'log server', supply: async () => ({ documents }), foreign: false })
  return (await createReader(source).readAll()).records
}

async function readFolderRun(folder: string, runId: string): Promise<RunSummary | null> {
  const source = createFolderSource({ folder, runId })
  return summarizeRun((await createReader(source).readAll()).records)
}

type Page = { documents: unknown[]; nextAfter: number; lastSeq: number | null }

function refusedMessage(variables: readonly string[]): string {
  return variables.length > 0
    ? `the read credential was refused — set ${variables.join(', ')} to the server's read token (the value is never printed).`
    : 'the read credential was refused by the log server.'
}

function createRoute(server: CollectServer) {
  async function page(after: number, run?: string): Promise<Page> {
    const url = new URL(server.recordsUrl)
    url.searchParams.set('after', String(after))
    url.searchParams.set('limit', String(RECORDS_PAGE_MAX))
    if (run !== undefined) url.searchParams.set('run', run)
    let response: Response
    try {
      response = await server.fetch(url.toString(), {
        method: 'GET',
        headers: { ...server.headers },
        signal: AbortSignal.timeout(RECORDS_TIMEOUT_MS)
      })
    } catch (error) {
      // The caller's fetch error text is never echoed: only its name, which says timeout or not.
      const timedOut = error instanceof Error && error.name === 'TimeoutError'
      throw new ServerFailure(
        'unreachable',
        timedOut ? 'the log server timed out on its records route.' : 'the log server could not be reached.'
      )
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {})
      throw new ServerFailure('credential', refusedMessage(server.credentialVariables ?? []))
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new ServerFailure('server-error', `the log server answered ${response.status} on its records route.`)
    }
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > MAX_PAGE_BYTES) {
      await response.body?.cancel().catch(() => {})
      throw new ServerFailure('server-error', 'the log server sent a page larger than a page of its records route.')
    }
    const documents: unknown[] = []
    try {
      const text = await response.text()
      if (text.length > MAX_PAGE_BYTES) throw new RangeError('page too large')
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue
        documents.push((JSON.parse(line) as { record: unknown }).record)
      }
    } catch {
      throw new ServerFailure('server-error', 'the log server sent a line of its records route that is not JSON.')
    }
    const next = Number(response.headers.get('vinaya-log-next-after'))
    const last = response.headers.get('vinaya-log-last-seq')
    return {
      documents,
      nextAfter: Number.isInteger(next) && next >= after ? next : after,
      lastSeq: last !== null && Number.isInteger(Number(last)) ? Number(last) : null
    }
  }

  /** Every page after `after`, handed to `onPage`, until the route has nothing more. Returns the last position reached. */
  async function pages(after: number, run: string | undefined, onPage: (page: Page) => Promise<void>): Promise<number> {
    let current = after
    for (let count = 0; ; count += 1) {
      if (count >= MAX_PAGES) {
        throw new ServerFailure(
          'server-error',
          `the log server kept paging past ${MAX_PAGES} pages of its records route.`
        )
      }
      const next = await page(current, run)
      if (next.documents.length === 0 || next.nextAfter <= current) return current
      await onPage(next)
      current = next.nextAfter
    }
  }

  return { page, pages }
}

const stringAttribute = (record: OtelRecord, name: string): string | null => {
  const value = record.attributes[name]
  return typeof value === 'string' && value !== '' ? value : null
}

/** Collects the local copy, then the server, into the store. */
export async function collectSummaries(options: CollectOptions): Promise<CollectReport> {
  const store = createStatisticsStore(options.storeDir)
  const touched = new Set<string>()
  let runsRead = 0
  let summariesAdded = 0
  let noRunStart = 0

  async function keep(summary: RunSummary): Promise<void> {
    const result = await store.put(summary)
    if (result === 'added') summariesAdded += 1
    touched.add(summary.traceId)
  }

  const storedFinished = async (runId: string): Promise<boolean> =>
    (await store.get(traceIdFor(runId)))?.finished === true

  for (const runId of await listRunIds(options.folder)) {
    if (await storedFinished(runId)) continue
    runsRead += 1
    const summary = await readFolderRun(options.folder, runId)
    if (summary === null) noRunStart += 1
    else await keep(summary)
  }

  let server: ServerOutcome = { state: 'not-asked' }
  if (options.server !== undefined) {
    try {
      const read = await collectFromServer(options.server, store)
      runsRead += read.runsRead
      noRunStart += read.noRunStart
      for (const summary of read.summaries) await keep(summary)
      // Only now, with every summary of the stretch stored, does the position move.
      const pending: string[] = []
      for (const { runId, summary } of read.reads) {
        if (!summary.finished && (await store.get(summary.traceId))?.finished !== true) pending.push(runId)
      }
      await store.savePosition({ route: options.server.recordsUrl, after: read.after, pending })
      server = { state: 'read', after: read.after }
    } catch (error) {
      if (!(error instanceof ServerFailure)) throw error
      server = { state: 'failed', kind: error.kind, message: error.message }
    }
  }

  let unfinished = 0
  for (const traceId of touched) if ((await store.get(traceId))?.finished !== true) unfinished += 1
  return { runsRead, summariesAdded, unfinished, noRunStart, server }
}

type ServerRead = {
  runsRead: number
  noRunStart: number
  after: number
  summaries: RunSummary[]
  reads: { runId: string; summary: RunSummary }[]
}

/** Reads the server without storing anything: a failure anywhere leaves the store and its position as they were. */
async function collectFromServer(server: CollectServer, store: StatisticsStore): Promise<ServerRead> {
  const route = createRoute(server)
  const saved = await store.position()
  let after = saved !== null && saved.route === server.recordsUrl ? saved.after : 0
  const pending = saved !== null && saved.route === server.recordsUrl ? saved.pending : []

  const started = new Set<string>()
  const seenTraces = new Set<string>()
  const note = async ({ documents }: Page): Promise<void> => {
    for (const record of await decode(documents)) {
      seenTraces.add(record.traceId)
      const isStart =
        (record.kind === 'started' && record.name === E.runStarted) ||
        (record.kind === 'span' && record.name === S.run && record.parentSpanId === null)
      const runId = isStart ? stringAttribute(record, A.runId) : null
      if (runId !== null) started.add(runId)
    }
  }

  // A server whose newest position is behind the saved one was emptied or replaced: it is read from the start.
  let first = await route.page(after)
  if (first.lastSeq !== null && first.lastSeq < after) {
    after = 0
    first = await route.page(0)
  }
  let end = after
  if (first.documents.length > 0 && first.nextAfter > after) {
    await note(first)
    end = await route.pages(first.nextAfter, undefined, note)
  }

  const wanted = new Set<string>([...pending, ...started])
  const known = new Set<string>()
  for (const runId of wanted) known.add(traceIdFor(runId))
  let noRunStart = 0
  for (const traceId of seenTraces) {
    if (!known.has(traceId) && (await store.get(traceId)) === null) noRunStart += 1
  }

  const summaries: RunSummary[] = []
  const reads: { runId: string; summary: RunSummary }[] = []
  let runsRead = 0
  for (const runId of wanted) {
    if (await store.get(traceIdFor(runId)).then((stored) => stored?.finished === true)) continue
    runsRead += 1
    const documents: unknown[] = []
    await route.pages(0, runId, async (next) => {
      documents.push(...next.documents)
    })
    const summary = summarizeRun(await decode(documents))
    if (summary === null) {
      noRunStart += 1
      continue
    }
    summaries.push(summary)
    reads.push({ runId, summary })
  }
  return { runsRead, noRunStart, after: end, summaries, reads }
}
