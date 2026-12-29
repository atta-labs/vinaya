/**
 * The statistics store (`harness/kernel/telemetry/statistics.md`): one run
 * summary per run, keyed by trace id, and the position collecting last reached
 * on a Log server. It lives in its own folder under the repository's runtime
 * folder, never inside the Log's local-copy folder, whose cleaning deletes
 * files older than `logs.keepDays`. Nothing here deletes a summary: they stay
 * until a person removes the folder. Beside each summary read from the local
 * copy it keeps that run's folder print, so a finished run is read again only
 * when its files changed. Batch summaries are kept apart from the run summaries.
 * Records of a start are kept apart too, one file for each record, and so are the judgements of findings, the stored
 * proposals and the decisions on them. Those come from collecting, and from the command that wrote one, which keeps it
 * here at once (`writeAndKeepFindingRecord`).
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type BatchFact, type BatchSummary, summarizeBatchFacts } from './batch-summary'
import type { RunSummary } from './summary'

/** The folder name, under the repository's runtime folder, that holds the store. */
export const STATISTICS_DIRNAME = 'statistics'

/** The store's folder for a repository's runtime folder. */
export function statisticsStoreDir(runtimeDir: string): string {
  return join(runtimeDir, STATISTICS_DIRNAME)
}

/** The last Log server position and the unfinished summaries protected from local replacement. */
export type StoredPosition = {
  /** The records route that owns the cursor, pending reads and unavailable runs. */
  readonly route: string
  /** The sequence number to read after. */
  readonly after: number
  /** Run ids whose run span had not arrived when last read. */
  readonly pending: readonly string[]
  /** Unfinished run ids carried from earlier routes for local summary protection. */
  readonly pendingFromOtherRoutes?: readonly string[]
  /**
   * Run ids whose stored summary is of an older version and which the route answered for, at `version`, without a
   * whole run: not asked for again until their records arrive on the pages or the summary version is raised.
   */
  readonly unavailable?: { readonly version: number; readonly runs: readonly string[] }
}

/** One record of a task start, batch start or plan build, as collecting keeps it. */
export type StartFact = {
  readonly eventId: string
  /** ISO time of the record. */
  readonly at: string
  readonly action: 'task_start' | 'batch_start' | 'plan_build'
  /** The task (`task:<tranche>/<n>`, `issue:<n>`, or both), the batch's name or the plan's name. */
  readonly target: string
  readonly result: 'ok' | 'refused'
  /** The kind of a refusal; `null` when the start went on or no kind was recorded. */
  readonly kind: string | null
}

/** A finding by its kind and key. */
export type FindingRef = { readonly kind: string; readonly key: string }

type KeptRecord = {
  readonly eventId: string
  /** ISO time of the record. */
  readonly at: string
  /** `true` for a record the Log did not take: the command that kept it made its event id. */
  readonly unlogged?: boolean
}

/** One person's judgement of a finding, as collecting keeps it. */
export type JudgementFact = KeptRecord & {
  readonly record: 'judgement'
  readonly finding: FindingRef
  readonly judged: 'valid' | 'state'
  readonly value: string
  /** The linked task's Issue number; `null` when none was given. */
  readonly issue: number | null
  readonly proposalId: string | null
  readonly name: string
  readonly reason: string
}

/** One stored proposal, as collecting keeps it. */
export type ProposalFact = KeptRecord & {
  readonly record: 'proposal'
  readonly proposalId: string
  /** The finding the proposal names; `null` when it names none. */
  readonly finding: FindingRef | null
  /** The whole proposal, without its decisions. */
  readonly proposal: Readonly<Record<string, unknown>>
}

/** One decision on a proposal, as collecting keeps it. */
export type DecisionFact = KeptRecord & {
  readonly record: 'decision'
  readonly proposalId: string
  readonly decision: string
  readonly name: string
  readonly reason: string
  readonly date: string
}

export type FindingRecord = JudgementFact | ProposalFact | DecisionFact

type WithoutIdentity<T> = T extends FindingRecord ? Omit<T, 'eventId' | 'at' | 'unlogged'> : never

/** A judgement, a proposal or a decision before it is written and kept. */
export type NewFindingRecord = WithoutIdentity<FindingRecord>

/** What each kind of finding record gives: the two judgements are two kinds, so one never hides the other. */
export type FindingRecordKinds = {
  valid: JudgementFact
  state: JudgementFact
  proposal: ProposalFact
  decision: DecisionFact
}

/** What putting a summary did. */
export type PutResult = 'added' | 'replaced' | 'kept'

/** One local-copy file of a run, as it stood when the run was last read. */
export type FolderPrintEntry = { readonly name: string; readonly size: number; readonly mtimeMs: number }

/** A run's local-copy files as they stood when it was last read, sorted by name. */
export type FolderPrint = readonly FolderPrintEntry[]

export type PutOptions = {
  /**
   * Replace a finished summary already stored, because its run was read again whole: from changed records, or from the
   * Log server because the stored summary was built with an older `SUMMARY_VERSION`. Collecting never sets it for a
   * summary read from part of a run's records.
   */
  readonly replaceFinished?: boolean
}

export type StatisticsStore = {
  get(traceId: string): Promise<RunSummary | null>
  /**
   * Keeps the summary of a trace: an unfinished one is replaced; a finished one
   * already stored stays unless `replaceFinished` says its run was read again
   * whole, from changed records or for an older summary version.
   */
  put(summary: RunSummary, options?: PutOptions): Promise<PutResult>
  /** The folder print saved for a trace, or `null` when none was saved. */
  folderPrint(traceId: string): Promise<FolderPrint | null>
  saveFolderPrint(traceId: string, print: FolderPrint): Promise<void>
  traceIds(): Promise<string[]>
  position(): Promise<StoredPosition | null>
  savePosition(position: StoredPosition): Promise<void>
  /** The stored summary of a batch, or `null` when none is stored or it cannot be read. */
  batch(traceId: string): Promise<BatchSummary | null>
  putBatch(summary: BatchSummary): Promise<void>
  /** Every batch summary that can be read. */
  batches(): Promise<BatchSummary[]>
  /** Whether the local copy was once collected with batches read: a print saved before that says nothing of a batch. */
  batchesCollected(): Promise<boolean>
  markBatchesCollected(): Promise<void>
  /** Keeps a record of a start; one already kept stays as it is. */
  putStart(fact: StartFact): Promise<void>
  /** Every kept record of a start that can be read. */
  starts(): Promise<StartFact[]>
  /** Keeps a judgement, a proposal or a decision; one already kept under its event id stays as it is. */
  putFindingRecord(record: FindingRecord): Promise<void>
  /**
   * Every kept judgement, proposal and decision that can be read, oldest first; none when none was ever kept. A folder
   * that exists and cannot be listed is an error.
   */
  findingRecords(): Promise<FindingRecord[]>
  /** The newest kept record of one kind for one finding, or `null` when none is kept. */
  newestFindingRecord<K extends keyof FindingRecordKinds>(
    kind: K,
    finding: FindingRef
  ): Promise<FindingRecordKinds[K] | null>
}

const TRACE_ID = /^[0-9a-f]{32}$/
const SUMMARIES = 'summaries'
const FOLDER_PRINTS = 'folder-prints'
const POSITION = 'position.json'
const BATCHES = 'batches'
const BATCHES_COLLECTED = 'batches-collected'
const STARTS = 'starts'
const FINDING_RECORDS = 'finding-records'

const isStartFact = (value: unknown): value is StartFact => {
  if (typeof value !== 'object' || value === null) return false
  const fact = value as Partial<StartFact>
  return (
    typeof fact.eventId === 'string' &&
    typeof fact.at === 'string' &&
    (fact.action === 'task_start' || fact.action === 'batch_start' || fact.action === 'plan_build') &&
    typeof fact.target === 'string' &&
    (fact.result === 'ok' || fact.result === 'refused') &&
    (fact.kind === null || typeof fact.kind === 'string')
  )
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFindingRef = (value: unknown): value is FindingRef =>
  isObject(value) && typeof value.kind === 'string' && typeof value.key === 'string'

const isFindingRecord = (value: unknown): value is FindingRecord => {
  if (!isObject(value) || typeof value.at !== 'string' || !Number.isFinite(Date.parse(value.at))) return false
  const texts = (...fields: string[]): boolean => fields.every((field) => typeof value[field] === 'string')
  if (!texts('eventId')) return false
  if (value.unlogged !== undefined && typeof value.unlogged !== 'boolean') return false
  if (value.record === 'judgement') {
    return (
      isFindingRef(value.finding) &&
      (value.judged === 'valid' || value.judged === 'state') &&
      texts('value', 'name', 'reason') &&
      (value.issue === null || typeof value.issue === 'number') &&
      (value.proposalId === null || texts('proposalId'))
    )
  }
  if (value.record === 'proposal') {
    return texts('proposalId') && (value.finding === null || isFindingRef(value.finding)) && isObject(value.proposal)
  }
  return value.record === 'decision' && texts('proposalId', 'decision', 'name', 'reason', 'date')
}

/** The order that says which record is newer: its time, then its event id compared as text. */
const byTimeThenEventId = (a: KeptRecord, b: KeptRecord): number =>
  Date.parse(a.at) - Date.parse(b.at) || (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0)

const isBatchFact = (value: unknown): value is BatchFact => {
  if (typeof value !== 'object' || value === null) return false
  const fact = value as Partial<BatchFact>
  return (
    typeof fact.eventId === 'string' &&
    typeof fact.at === 'string' &&
    typeof fact.name === 'string' &&
    typeof fact.batchId === 'string' &&
    Array.isArray(fact.holds) &&
    Array.isArray(fact.outcomes)
  )
}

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

/**
 * A folder of records kept for good, one file for each event id: one already kept is never changed. With `strict`, a
 * folder that exists and cannot be listed is an error; only a missing one is empty.
 */
function keptRecords<T extends { readonly eventId: string }>(
  folder: string,
  isRecord: (value: unknown) => value is T,
  { strict = false }: { strict?: boolean } = {}
) {
  async function read(name: string): Promise<T | null> {
    const text = await readText(join(folder, name))
    if (text === null) return null
    try {
      const record = JSON.parse(text) as unknown
      return isRecord(record) ? record : null
    } catch {
      return null
    }
  }
  return {
    async put(record: T): Promise<void> {
      const name = `${createHash('sha256').update(record.eventId).digest('hex')}.json`
      // A file that cannot be read keeps no record: it is written again.
      if ((await read(name)) !== null) return
      await mkdir(folder, { recursive: true, mode: 0o700 })
      await writeWhole(join(folder, name), `${JSON.stringify(record)}\n`)
    },
    async all(): Promise<T[]> {
      let names: string[]
      try {
        names = (await readdir(folder)).filter((name) => name.endsWith('.json')).sort()
      } catch (error) {
        if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        return []
      }
      const found: T[] = []
      for (const name of names) {
        const record = await read(name)
        if (record !== null) found.push(record)
      }
      return found
    }
  }
}

export function createStatisticsStore(dir: string): StatisticsStore {
  const summaries = join(dir, SUMMARIES)
  const prints = join(dir, FOLDER_PRINTS)
  const checked = (traceId: string): string => {
    if (!TRACE_ID.test(traceId)) throw new Error(`not a trace id: ${JSON.stringify(traceId)}`)
    return traceId
  }
  const fileOf = (traceId: string): string => join(summaries, `${checked(traceId)}.json`)
  const printOf = (traceId: string): string => join(prints, `${checked(traceId)}.json`)

  const batchesDir = join(dir, BATCHES)
  const batchOf = (traceId: string): string => join(batchesDir, `${checked(traceId)}.json`)

  async function traceIdsIn(folder: string): Promise<string[]> {
    try {
      return (await readdir(folder))
        .filter((name) => name.endsWith('.json'))
        .map((name) => name.slice(0, -'.json'.length))
        .filter((name) => TRACE_ID.test(name))
        .sort()
    } catch {
      return []
    }
  }

  async function batch(traceId: string): Promise<BatchSummary | null> {
    const stored = await readText(batchOf(traceId))
    if (stored === null) return null
    try {
      const { facts } = JSON.parse(stored) as { facts?: unknown }
      return Array.isArray(facts) && facts.every(isBatchFact) ? summarizeBatchFacts(traceId, facts) : null
    } catch {
      return null
    }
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

  const starts = keptRecords(join(dir, STARTS), isStartFact)
  const kept = keptRecords(join(dir, FINDING_RECORDS), isFindingRecord, { strict: true })
  const findingRecords = async (): Promise<FindingRecord[]> => (await kept.all()).sort(byTimeThenEventId)

  return {
    get,
    async put(summary, options = {}) {
      const existing = await get(summary.traceId)
      if (existing?.finished && options.replaceFinished !== true) return 'kept'
      const text = `${JSON.stringify(summary)}\n`
      if (existing !== null && `${JSON.stringify(existing)}\n` === text) return 'kept'
      await mkdir(summaries, { recursive: true, mode: 0o700 })
      await writeWhole(fileOf(summary.traceId), text)
      return existing === null ? 'added' : 'replaced'
    },
    async folderPrint(traceId) {
      const text = await readText(printOf(traceId))
      if (text === null) return null
      try {
        const parsed = JSON.parse(text) as unknown
        if (!Array.isArray(parsed)) return null
        const entries = parsed.filter(
          (entry): entry is FolderPrintEntry =>
            typeof entry === 'object' &&
            entry !== null &&
            typeof entry.name === 'string' &&
            typeof entry.size === 'number' &&
            typeof entry.mtimeMs === 'number'
        )
        return entries.length === parsed.length ? entries : null
      } catch {
        return null
      }
    },
    async saveFolderPrint(traceId, print) {
      const path = printOf(traceId)
      await mkdir(prints, { recursive: true, mode: 0o700 })
      await writeWhole(path, `${JSON.stringify(print)}\n`)
    },
    traceIds: () => traceIdsIn(summaries),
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
        const unavailable = parsed.unavailable as { version?: unknown; runs?: unknown } | undefined
        const pendingFromOtherRoutes = parsed.pendingFromOtherRoutes
        return {
          route: parsed.route,
          after: parsed.after,
          pending: parsed.pending.filter((id): id is string => typeof id === 'string'),
          ...(Array.isArray(pendingFromOtherRoutes)
            ? { pendingFromOtherRoutes: pendingFromOtherRoutes.filter((id): id is string => typeof id === 'string') }
            : {}),
          ...(typeof unavailable === 'object' &&
          unavailable !== null &&
          typeof unavailable.version === 'number' &&
          Array.isArray(unavailable.runs)
            ? {
                unavailable: {
                  version: unavailable.version,
                  runs: unavailable.runs.filter((id): id is string => typeof id === 'string')
                }
              }
            : {})
        }
      } catch {
        return null
      }
    },
    async savePosition(position) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeWhole(join(dir, POSITION), `${JSON.stringify(position)}\n`)
    },
    batch,
    async putBatch(summary) {
      await mkdir(batchesDir, { recursive: true, mode: 0o700 })
      await writeWhole(batchOf(summary.traceId), `${JSON.stringify(summary)}\n`)
    },
    async batches() {
      const found: BatchSummary[] = []
      for (const traceId of await traceIdsIn(batchesDir)) {
        const summary = await batch(traceId)
        if (summary !== null) found.push(summary)
      }
      return found
    },
    async batchesCollected() {
      return (await readText(join(dir, BATCHES_COLLECTED))) !== null
    },
    async markBatchesCollected() {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeWhole(join(dir, BATCHES_COLLECTED), '')
    },
    putStart: starts.put,
    starts: starts.all,
    putFindingRecord: kept.put,
    findingRecords,
    async newestFindingRecord<K extends keyof FindingRecordKinds>(kind: K, finding: FindingRef) {
      const records = await findingRecords()
      const about = (ref: FindingRef | null): boolean => ref?.kind === finding.kind && ref.key === finding.key
      // A decision names only its proposal, and the kept proposal names the finding.
      const proposals = new Set(
        records.flatMap((r) => (r.record === 'proposal' && about(r.finding) ? [r.proposalId] : []))
      )
      const newest = records.reverse().find((r) => {
        if (r.record === 'judgement') return r.judged === kind && about(r.finding)
        return r.record === kind && proposals.has(r.proposalId)
      })
      return (newest ?? null) as FindingRecordKinds[K] | null
    }
  }
}

/**
 * Writes a record to the Log through `write` and keeps it in the store under the same event id, so the next read shows
 * it and collecting never adds it twice. When `write` gives no id (recording is off, or the Log did not take it) the id
 * is made here and the kept record is marked `unlogged`. Throws when the store cannot be written. `logged` says whether
 * the Log took it.
 */
export async function writeAndKeepFindingRecord(
  store: StatisticsStore,
  record: NewFindingRecord,
  write: () => string | undefined,
  now: Date
): Promise<{ logged: boolean }> {
  const eventId = write()
  const logged = eventId !== undefined
  await store.putFindingRecord({
    ...record,
    eventId: eventId ?? `local-${randomUUID()}`,
    at: now.toISOString(),
    ...(logged ? {} : { unlogged: true })
  })
  return { logged }
}
