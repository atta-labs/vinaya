/**
 * Collecting run summaries (`harness/kernel/telemetry/statistics.md`): one run
 * at a time from the Log's local-copy folder, and from a Log server's
 * OpenTelemetry records route, into the statistics store. The folder, the
 * route, the resolved read headers and `fetch` all arrive as arguments —
 * nothing here reads config or the environment — so a fake `fetch` proves
 * every behaviour with no network. A run is never summarized from one page of
 * the route: a run found there is read whole through the route's `run` filter.
 * A run already stored finished is read again only when its records changed:
 * merges, reverts, incidents and stop rules are written after its run span
 * ends. A run id whose records are only `vinaya` command records is not a run.
 * A long read of the server is made in stretches: what one holds is stored, and the position moves past it, before
 * the next page is asked for.
 * A summary already stored is never replaced by one read from records that lack
 * the run's started event: the folder may hold only part of a run, such as the
 * sweep's end of it. A stored summary built with an older `SUMMARY_VERSION` is
 * read again whole from the server or from an intact local copy. A batch is not a run:
 * its events give a batch summary, kept apart and counted in no run figure.
 * The command records of task starts, batch starts and plan builds are kept apart as well,
 * once for each record, from both places. So are the judgements of findings, the stored proposals and the decisions on
 * them, which are part of no run.
 */

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import {
  createFolderSource,
  createOtlpSource,
  createReader,
  identityOf,
  type OtelRecord
} from '@attalabs/vinaya-log-sdk/reader'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import { type BatchFact, batchFacts, isBatchRecord, summarizeBatchFacts } from './batch-summary'
import {
  createStatisticsStore,
  type FindingRecord,
  type FindingRef,
  type FolderPrint,
  type FolderPrintEntry,
  type StartFact,
  type StatisticsStore,
  type StoredPosition
} from './store'
import { type RunSummary, SUMMARY_VERSION, summarizeRun, summaryVersionOf, withSummaryVersion } from './summary'

/** The route's own page bound (`apps/log-server/specs/server.md` § 5). */
export const RECORDS_PAGE_MAX = 1000

/** Each request's own timeout. */
export const RECORDS_TIMEOUT_MS = 10_000

/** The most pages one read follows: a server that never stops paging is a failure, not an endless read. */
export const MAX_PAGES = 5_000

/** The most pages of new records one stretch holds: what it holds is stored before the next page is asked for. */
export const STRETCH_PAGES = 20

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
  /** Runs read in this collect, from the folder and from the server. A run already stored finished is read again only when its records changed or its summary is of an older version. */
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

/** Each run id of a local-copy folder with its file names, from the folder's file names. */
async function listRunFiles(folder: string): Promise<Map<string, string[]>> {
  let names: string[]
  try {
    names = await readdir(folder)
  } catch {
    return new Map()
  }
  const runs = new Map<string, string[]>()
  for (const name of names.sort()) {
    const match = RUN_FILE.exec(name)
    const id = match?.[1]
    if (id !== undefined && !id.includes('..')) runs.set(id, [...(runs.get(id) ?? []), name])
  }
  return new Map([...runs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

/** The run ids of a local-copy folder, from its file names. */
export async function listRunIds(folder: string): Promise<string[]> {
  return [...(await listRunFiles(folder)).keys()]
}

/** A run's files as they stand: names, sizes and modification times. A file gone meanwhile is left out. */
async function folderPrintOf(folder: string, names: readonly string[]): Promise<FolderPrint> {
  const entries: FolderPrintEntry[] = []
  for (const name of names) {
    try {
      const info = await stat(join(folder, name))
      entries.push({ name, size: info.size, mtimeMs: info.mtimeMs })
    } catch {}
  }
  return entries
}

const samePrint = (a: FolderPrint, b: FolderPrint): boolean =>
  a.length === b.length &&
  a.every((entry, i) => entry.name === b[i]?.name && entry.size === b[i]?.size && entry.mtimeMs === b[i]?.mtimeMs)

/** Whether a file of the earlier print is gone: the folder's cleaning removed it. */
const lostFiles = (before: FolderPrint, now: FolderPrint): boolean => {
  const names = new Set(now.map((entry) => entry.name))
  return before.some((entry) => !names.has(entry.name))
}

/** A `vinaya` command's own record: written under a run id of its own, it is never part of a run. */
const isCommandRecord = (record: OtelRecord): boolean => record.name === E.commandCompleted

const FINDING_EVENTS: ReadonlySet<string> = new Set([E.findingJudged, E.proposalStored, E.proposalDecided])

/** A judgement, a stored proposal or a decision: part of no run, whatever run id it was written under. */
const isFindingEvent = (record: OtelRecord): boolean => FINDING_EVENTS.has(record.name)

/** A record written outside a run: a command's own, or one about a finding. */
const isOutsideRecord = (record: OtelRecord): boolean => isCommandRecord(record) || isFindingEvent(record)

const onlyOutside = (records: readonly OtelRecord[]): boolean => records.length > 0 && records.every(isOutsideRecord)

const withoutFindingEvents = (records: readonly OtelRecord[]): OtelRecord[] =>
  records.filter((record) => !isFindingEvent(record))

const isoTimeOf = (record: OtelRecord): string => new Date(Number(BigInt(record.time) / 1_000_000n)).toISOString()

/** The fact of a task start, batch start or plan build. Every other command's record gives `null`. */
function startFactOf(record: OtelRecord): StartFact | null {
  if (!isCommandRecord(record)) return null
  const action = record.attributes[A.action]
  const target = record.attributes[A.target]
  const result = record.attributes[A.result]
  if (action !== 'task_start' && action !== 'batch_start' && action !== 'plan_build') return null
  if (typeof target !== 'string' || (result !== 'ok' && result !== 'refused')) return null
  const kind = record.attributes[A.errorType]
  return {
    eventId: record.eventId ?? identityOf(record),
    at: isoTimeOf(record),
    action,
    target,
    result,
    kind: typeof kind === 'string' && kind !== '' ? kind : null
  }
}

/** The proposal a record carries as JSON text, or `null` when the text is not an object. */
function proposalOf(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function findingRefOf(value: unknown): FindingRef | null {
  if (typeof value !== 'object' || value === null) return null
  const { kind, key } = value as Partial<FindingRef>
  return typeof kind === 'string' && typeof key === 'string' ? { kind, key } : null
}

/** The judgement, proposal or decision a record holds; `null` for every other record and for one that lacks a part. */
function findingRecordOf(record: OtelRecord): FindingRecord | null {
  if (!isFindingEvent(record)) return null
  const text = (name: string): string | null => stringAttribute(record, name)
  const base = { eventId: record.eventId ?? identityOf(record), at: isoTimeOf(record) }
  const proposalId = text(A.proposalId)
  if (record.name === E.proposalStored) {
    const proposal = proposalOf(text(A.proposalContent) ?? '')
    if (proposalId === null || proposal === null) return null
    return { record: 'proposal', ...base, proposalId, finding: findingRefOf(proposal.finding), proposal }
  }
  const name = text(A.actor)
  const reason = text(A.reason)
  if (name === null || reason === null) return null
  if (record.name === E.proposalDecided) {
    const decision = text(A.proposalDecision)
    const date = text(A.proposalDate)
    if (proposalId === null || decision === null || date === null) return null
    return { record: 'decision', ...base, proposalId, decision, name, reason, date }
  }
  const finding = findingRefOf({ kind: text(A.findingKind), key: text(A.findingKey) })
  const judged = text(A.findingAspect)
  const value = text(A.findingValue)
  if (finding === null || (judged !== 'valid' && judged !== 'state') || value === null) return null
  const issue = record.attributes[A.findingIssue]
  return {
    record: 'judgement',
    ...base,
    finding,
    judged,
    value,
    issue: typeof issue === 'number' ? issue : null,
    proposalId,
    name,
    reason
  }
}

/** Keeps the records the store holds one by one: those of starts and builds, and those about findings. */
async function keepRecords(store: StatisticsStore, records: readonly OtelRecord[]): Promise<void> {
  for (const record of records) {
    const start = startFactOf(record)
    if (start !== null) await store.putStart(start)
    const finding = findingRecordOf(record)
    if (finding !== null) await store.putFindingRecord(finding)
  }
}

/**
 * Whether the records hold the run's started event. Records without it are part of a run at most — the sweep writes
 * a run's end, its run span, with no start — so a summary built from them never replaces one already stored.
 */
const holdsRunStart = (records: readonly OtelRecord[]): boolean =>
  records.some((record) => record.kind === 'started' && record.name === E.runStarted)

/** An unchanged folder can rebuild a summary only if it still reproduces the stored evidence. */
function reproduces(stored: unknown, rebuilt: unknown): boolean {
  if (stored === null || typeof stored !== 'object' || rebuilt === null || typeof rebuilt !== 'object')
    return isDeepStrictEqual(stored, rebuilt)
  if (Array.isArray(stored))
    return (
      Array.isArray(rebuilt) &&
      stored.length === rebuilt.length &&
      stored.every((value, i) => reproduces(value, rebuilt[i]))
    )
  return Object.entries(stored).every(
    ([key, value]) => Object.hasOwn(rebuilt, key) && reproduces(value, (rebuilt as Record<string, unknown>)[key])
  )
}

function canRebuildLocally(stored: RunSummary, summary: RunSummary): boolean {
  const { summaryVersion: _version, ...evidence } = stored
  return reproduces(evidence, summary)
}

async function decode(documents: readonly unknown[]): Promise<OtelRecord[]> {
  const source = createOtlpSource({ name: 'log server', supply: async () => ({ documents }), foreign: false })
  return (await createReader(source).readAll()).records
}

async function readFolderRun(folder: string, runId: string): Promise<OtelRecord[]> {
  const source = createFolderSource({ folder, runId })
  return (await createReader(source).readAll()).records
}

/**
 * Every record of one run: its local-copy files and, when a server is given, the server's records of it read whole
 * through the route's `run` filter. A record found in both is kept twice; whether a span is open reads the same. A
 * judgement, proposal or decision written under the run's id is left out: it is part of no run.
 */
export async function readRunRecords(
  options: { folder: string; server?: CollectServer },
  runId: string
): Promise<OtelRecord[]> {
  const records = (await listRunFiles(options.folder)).has(runId) ? await readFolderRun(options.folder, runId) : []
  if (options.server === undefined) return withoutFindingEvents(records)
  const documents: unknown[] = []
  await createRoute(options.server).pages(0, runId, async (next) => {
    documents.push(...next.documents)
  })
  return withoutFindingEvents([...records, ...(await decode(documents))])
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

/** Keeps a batch's events with those already stored for it: neither source is sure to hold them all for ever. */
async function keepBatch(store: StatisticsStore, traceId: string, facts: readonly BatchFact[]): Promise<void> {
  const stored = await store.batch(traceId)
  const summary = summarizeBatchFacts(traceId, [...(stored?.facts ?? []), ...facts])
  if (summary !== null && JSON.stringify(summary) !== JSON.stringify(stored)) await store.putBatch(summary)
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
  const batchesCollected = await store.batchesCollected()
  const saved = await store.position()
  // The local copy may hold only part of a pending run, even when the collect has no server.
  const pendingLocally = new Set([...(saved?.pending ?? []), ...(saved?.pendingFromOtherRoutes ?? [])])

  async function keep(summary: RunSummary, stored: RunSummary | null, whole: boolean): Promise<void> {
    // Records without the run's started event are part of the run at most: what is stored stays.
    if (stored !== null && !whole) return
    // A finished summary is replaced only by a finished one: a re-read that lost the run span keeps what was stored.
    const replaceFinished = stored?.finished === true && summary.finished
    const result = await store.put(withSummaryVersion(summary), { replaceFinished })
    if (result === 'added') summariesAdded += 1
    touched.add(summary.traceId)
  }

  for (const [runId, names] of await listRunFiles(options.folder)) {
    const traceId = traceIdFor(runId)
    const print = await folderPrintOf(options.folder, names)
    const stored = await store.get(traceId)
    const before = await store.folderPrint(traceId)
    // A run stored finished before prints were kept: what is left of its files may be fewer than the summary was
    // read from, so the summary stays and the print is kept from now on.
    // A summary stored before the workflow existed has none: it is read again while its records remain.
    const lacksWorkflow = stored !== null && stored.workflow === undefined
    const outdated = before !== null && stored?.finished === true && summaryVersionOf(stored) < SUMMARY_VERSION
    if (before === null && stored?.finished === true && !lacksWorkflow) {
      await store.saveFolderPrint(traceId, print)
      continue
    }
    // A print is saved only for a run stored finished, a run with no run start, or a run id that held only records written outside a run.
    // A print saved before batches were read may be a batch's: a run id with no stored summary is opened once more.
    if (before !== null && (stored?.finished === true || (stored === null && batchesCollected))) {
      if (samePrint(before, print) && !lacksWorkflow && !outdated) continue
      // Files the folder's cleaning removed: the summary read from them whole stays, though new files arrived.
      if (stored !== null && lostFiles(before, print)) continue
    }
    const read = await readFolderRun(options.folder, runId)
    await keepRecords(store, read)
    if (onlyOutside(read)) {
      await store.saveFolderPrint(traceId, print)
      continue
    }
    const records = withoutFindingEvents(read)
    const summary = summarizeRun(records)
    const facts = summary === null ? batchFacts(records) : []
    if (facts.length > 0) {
      await keepBatch(store, traceId, facts)
      await store.saveFolderPrint(traceId, print)
      continue
    }
    runsRead += 1
    if (summary === null) {
      if (stored?.finished !== true) noRunStart += 1
    } else {
      // A folder holding only part of a run, such as the sweep's end of it, never replaces its stored summary: the
      // server read below rebuilds the run whole when a server is given.
      const whole = holdsRunStart(records) && (!outdated || stored === null || canRebuildLocally(stored, summary))
      if (!summary.finished && pendingLocally.has(runId)) {
        if (whole) touched.add(summary.traceId)
      } else {
        await keep(summary, stored, whole)
      }
    }
    // A run whose records hold no run start and that has no stored summary keeps its print too, so it is read
    // again only when its files change.
    if ((await store.get(traceId))?.finished === true || (summary === null && stored === null))
      await store.saveFolderPrint(traceId, print)
  }
  if (!batchesCollected) await store.markBatchesCollected()

  let server: ServerOutcome = { state: 'not-asked' }
  if (options.server !== undefined) {
    const { recordsUrl } = options.server
    const tally: ServerTally = { runs: new Set(), seen: new Set(), known: new Set(), noStart: new Set() }
    const position = saved?.route === recordsUrl ? saved : null
    /** Stores one stretch and only then moves the position past it. */
    const commit = async (read: Stretch, before: StoredPosition | null): Promise<StoredPosition> => {
      for (const { summary, stored, whole } of read.reads) await keep(summary, stored, whole)
      for (const { traceId, facts } of read.batches) await keepBatch(store, traceId, facts)
      await keepRecords(store, read.outside)
      // Only now, with every summary of the stretch stored, does the position move.
      const pending = new Set(before?.pending)
      for (const { runId, summary } of read.reads) {
        if (!summary.finished) pending.add(runId)
      }
      const pendingFromOtherRoutes: string[] = []
      for (const runId of new Set([...pending, ...pendingLocally])) {
        if ((await store.get(traceIdFor(runId)))?.finished === true) pending.delete(runId)
        else if (!pending.has(runId)) pendingFromOtherRoutes.push(runId)
      }
      const next: StoredPosition = {
        route: recordsUrl,
        after: read.after,
        pending: [...pending].sort(),
        ...(pendingFromOtherRoutes.length > 0 ? { pendingFromOtherRoutes: pendingFromOtherRoutes.sort() } : {}),
        ...(read.unavailable.length > 0 ? { unavailable: { version: SUMMARY_VERSION, runs: read.unavailable } } : {})
      }
      await store.savePosition(next)
      return next
    }
    try {
      server = { state: 'read', after: await collectFromServer(options.server, store, position, tally, commit) }
    } catch (error) {
      if (!(error instanceof ServerFailure)) throw error
      server = { state: 'failed', kind: error.kind, message: error.message }
    }
    // Counted over the stored stretches together: a run's start may arrive in a later one than its first records.
    runsRead += tally.runs.size
    noRunStart += tally.noStart.size
    for (const traceId of tally.seen) {
      if (!tally.known.has(traceId) && (await store.get(traceId)) === null && (await store.batch(traceId)) === null) {
        noRunStart += 1
      }
    }
  }

  let unfinished = 0
  for (const traceId of touched) if ((await store.get(traceId))?.finished !== true) unfinished += 1
  return { runsRead, summariesAdded, unfinished, noRunStart, server }
}

/** What the report counts over a whole server read, from its stored stretches. */
type ServerTally = {
  /** Run ids read whole, each once. */
  runs: Set<string>
  /** Traces with a record of a run on the pages. */
  seen: Set<string>
  /** Traces of the runs and batches a stretch asked for. */
  known: Set<string>
  /** Traces read whole that hold no run start. */
  noStart: Set<string>
}

/** What one stretch of pages gives to store. */
type Stretch = {
  after: number
  /** Each run read, with the summary stored after collecting the local copy. */
  reads: { runId: string; summary: RunSummary; stored: RunSummary | null; whole: boolean }[]
  /** Runs of an older summary version the server answered for without a whole replacement. */
  unavailable: string[]
  /** Each batch with an event on the new pages, read whole. */
  batches: { traceId: string; facts: BatchFact[] }[]
  /** Each record written outside a run on the new pages. */
  outside: OtelRecord[]
}

/** What the pages of one stretch say there is to read. */
type Notes = {
  started: Set<string>
  seenTraces: Set<string>
  /** Traces with a record other than their run start or run span, with the run id one of those records carried. */
  changed: Map<string, string | null>
  batchRuns: Set<string>
  /** Each record written outside a run. */
  outside: OtelRecord[]
}

async function note({ documents }: Page, { started, seenTraces, changed, batchRuns, outside }: Notes): Promise<void> {
  for (const record of await decode(documents)) {
    if (isOutsideRecord(record)) {
      outside.push(record)
      continue
    }
    // A batch has no start to find: one of its events says to read it whole.
    if (isBatchRecord(record)) {
      const runId = stringAttribute(record, A.runId)
      if (runId !== null && traceIdFor(runId) === record.traceId) batchRuns.add(runId)
      continue
    }
    seenTraces.add(record.traceId)
    const isStart =
      (record.kind === 'started' && record.name === E.runStarted) ||
      (record.kind === 'span' && record.name === S.run && record.parentSpanId === null)
    if (isStart) {
      const runId = stringAttribute(record, A.runId)
      if (runId !== null) started.add(runId)
    } else {
      changed.set(record.traceId, stringAttribute(record, A.runId) ?? changed.get(record.traceId) ?? null)
    }
  }
}

/**
 * Reads the server in stretches of `STRETCH_PAGES` pages and hands each to `commit`, which stores it, before the next
 * page is asked for. A failure leaves what was committed, and its position, stored. Returns the position reached.
 */
async function collectFromServer(
  server: CollectServer,
  store: StatisticsStore,
  saved: StoredPosition | null,
  tally: ServerTally,
  commit: (read: Stretch, before: StoredPosition | null) => Promise<StoredPosition>
): Promise<number> {
  const route = createRoute(server)
  let after = saved?.after ?? 0
  // For each run and batch read whole in this collect, the newest position that read is sure to hold.
  const runsThrough = new Map<string, number>()
  const batchesThrough = new Map<string, number>()

  async function readWhole(runId: string): Promise<{ documents: unknown[]; through: number }> {
    const documents: unknown[] = []
    let newest: number | null = null
    const reached = await route.pages(0, runId, async (next) => {
      documents.push(...next.documents)
      newest ??= next.lastSeq
    })
    return { documents, through: Math.max(reached, newest ?? 0) }
  }

  async function readStretch(
    position: StoredPosition | null,
    { started, seenTraces, changed, batchRuns, outside }: Notes,
    end: number
  ): Promise<{ stretch: Stretch; asked: Set<string>; noStart: Map<string, boolean> }> {
    // A run stored finished whose records arrived on these pages is read again: they were written after its span ended.
    const refresh = new Set<string>()
    for (const [traceId, carried] of changed) {
      const stored = await store.get(traceId)
      if (stored?.finished !== true) continue
      const runId = stored.runId.known ? stored.runId.value : carried
      if (runId !== null && traceIdFor(runId) === traceId) refresh.add(runId)
    }

    // A summary built with an older version is read again whole, so a change to how a run is summarized reaches it. A
    // read that fails leaves it as stored, still older, so a later collect reads it again.
    // A run the server answered for without a whole replacement at this version is not asked for again until records of
    // it arrive on the pages or the version is raised: the server keeps every record, so asking again gains nothing.
    const answered = new Set(position?.unavailable?.version === SUMMARY_VERSION ? position.unavailable.runs : [])
    const outdated = new Set<string>()
    const unavailable = new Set<string>()
    const pendingByTrace = new Map(position?.pending.map((runId) => [traceIdFor(runId), runId]))
    const wanted = new Set<string>([...started, ...refresh])
    for (const traceId of new Set([...pendingByTrace.keys(), ...(await store.traceIds())])) {
      const stored = await store.get(traceId)
      const pending = pendingByTrace.get(traceId)
      if (pending !== undefined && (stored === null || (!stored.finished && seenTraces.has(traceId)))) {
        wanted.add(pending)
      }
      if (stored === null || summaryVersionOf(stored) >= SUMMARY_VERSION) continue
      const runId = pending ?? (stored.runId.known ? stored.runId.value : null)
      if (runId === null || traceIdFor(runId) !== traceId) continue
      if (answered.has(runId) && !seenTraces.has(traceId)) unavailable.add(runId)
      else {
        outdated.add(runId)
        wanted.add(runId)
      }
    }

    const asked = new Set<string>()
    for (const runId of wanted) asked.add(traceIdFor(runId))
    for (const runId of batchRuns) asked.add(traceIdFor(runId))

    const batches: Stretch['batches'] = []
    for (const runId of batchRuns) {
      if (end <= (batchesThrough.get(runId) ?? -1)) continue
      const { documents, through } = await readWhole(runId)
      batchesThrough.set(runId, through)
      batches.push({ traceId: traceIdFor(runId), facts: batchFacts(await decode(documents)) })
    }

    const reads: Stretch['reads'] = []
    // Each run read, with whether it was found to hold no run start.
    const noStart = new Map<string, boolean>()
    for (const runId of wanted) {
      const traceId = traceIdFor(runId)
      const stored = await store.get(traceId)
      if (stored?.finished === true && !refresh.has(runId) && !outdated.has(runId)) continue
      // Read earlier in this collect: again only for records of it that the earlier read may not hold.
      const through = runsThrough.get(runId)
      if (through !== undefined && (end <= through || !seenTraces.has(traceId))) {
        if (outdated.has(runId)) unavailable.add(runId)
        continue
      }
      const read = await readWhole(runId)
      runsThrough.set(runId, read.through)
      const records = withoutFindingEvents(await decode(read.documents))
      const summary = summarizeRun(records)
      const whole = summary !== null && holdsRunStart(records) && (stored?.finished !== true || summary.finished)
      if (outdated.has(runId) && !whole) unavailable.add(runId)
      noStart.set(runId, summary === null && stored?.finished !== true && !outdated.has(runId))
      if (summary === null) continue
      reads.push({ runId, summary, stored, whole: holdsRunStart(records) })
    }
    return { stretch: { after: end, reads, unavailable: [...unavailable].sort(), batches, outside }, asked, noStart }
  }

  // A server whose newest position is behind the saved one was emptied or replaced: it is read from the start. Only
  // the first page tells.
  let first = await route.page(after)
  if (first.lastSeq !== null && first.lastSeq < after) {
    after = 0
    first = await route.page(0)
  }
  let next: Page | null = first
  let requests = 1
  let end = after
  let position = saved
  for (let stretches = 0; ; stretches += 1) {
    const notes: Notes = {
      started: new Set(),
      seenTraces: new Set(),
      changed: new Map(),
      batchRuns: new Set(),
      outside: []
    }
    let count = 0
    let done = false
    while (!done && count < STRETCH_PAGES) {
      if (next === null) {
        // The limit counts over the whole collect: a server that never ends its pages is not read for ever.
        if (requests >= MAX_PAGES) {
          throw new ServerFailure(
            'server-error',
            `the log server kept paging past ${MAX_PAGES} pages of its records route.`
          )
        }
        next = await route.page(end)
        requests += 1
      }
      if (next.documents.length === 0 || next.nextAfter <= end) done = true
      else {
        await note(next, notes)
        end = next.nextAfter
        next = null
        count += 1
      }
    }
    // The first stretch is stored even with no new page: pending runs and older summaries are read in it.
    if (stretches > 0 && count === 0) return end
    const read = await readStretch(position, notes, end)
    position = await commit(read.stretch, position)
    for (const traceId of notes.seenTraces) tally.seen.add(traceId)
    for (const traceId of read.asked) tally.known.add(traceId)
    for (const [runId, without] of read.noStart) {
      tally.runs.add(runId)
      if (without) tally.noStart.add(traceIdFor(runId))
      else tally.noStart.delete(traceIdFor(runId))
    }
    if (done) return end
  }
}
