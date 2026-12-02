import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  ATTRIBUTE_NAMES as A,
  createFolderSource,
  createOtlpSource,
  createReader,
  EVENT_NAMES as E,
  identityOf,
  type OtelRecord,
  type ReadGap,
  type Reader
} from '@attalabs/vinaya-log-sdk'
import {
  type Picture,
  emptyPicture
} from '../../../../harness/processes/vinaya-strict/tools/mission-control/picture.ts'
import { reduceRecord, tick } from '../../../../harness/processes/vinaya-strict/tools/mission-control/reading.ts'
import {
  credentialVarNames,
  type LogSourceSpec,
  readCheckedOutBranch,
  resolveReadHeaders,
  type StudioRepository
} from './repositories.ts'

/**
 * The repository-picture service: one per Studio launch, one shared task picture per selected repository. It combines a
 * repository's one source of OpenTelemetry records, read through the Log SDK's reader, and the pure Mission Control
 * record reading, and nothing else — no HTTP listener, no React, no browser transport — so another launcher can reuse
 * it. Every effect (clock, timers, sources, the branch read) is a constructor argument; production callers pass nothing
 * and get the real ones.
 *
 * Rules the code below keeps (the spec holds the product statement):
 *  - A server source opens at the records route's newest position less the stretch and pages forward from there; a
 *    folder source opens on its most recently written runs. What the opening leaves out is declared, never hidden.
 *  - Following reads on from exactly the last position each reader kept; a failed read is retried from that position.
 *  - A record already applied (by its identity) adds nothing again: a repeated record, a reopening that reads the
 *    stretch again, and a retry after a failure all leave the picture as it was.
 *  - Records read while opening keep their recorded time; records read while following take the local receipt time,
 *    except after a failed read, until the source is caught up again, when no record is newer than its recorded time.
 *  - Only the one thirty-second timer moves silence (`tick`); a record never does.
 *  - A failed read is a stated source failure with its cause, never an empty picture.
 */

/** The silence clock: one timer, every thirty seconds. */
export const TICK_INTERVAL_MS = 30_000
/** How often every source is read for new records. */
export const POLL_INTERVAL_MS = 2_000
/** Records a server opening reads back from the records route's newest position. */
export const DEFAULT_STRETCH = 5_000
/** Runs a folder opening reads: the most recently written ones. */
export const DEFAULT_RECENT_RUNS = 50
/** Records the records route hands per page: its own maximum. */
export const RECORDS_PAGE_MAX = 1_000
/** Narrated feed entries kept per task; older narration is dropped, state signals and round facts never are. */
export const FEED_CAP = 200
/** Terminal lines kept per task; older lines are dropped, counted, and declared left out by the terminal endpoint. */
export const TERMINAL_CAP = 5_000
/** Pages one read takes from a server before it waits for the next poll. */
const PAGES_PER_READ = 50

export type Budgets = {
  /** Distinct record identities remembered for de-duplication. Never aged out. */
  identities: number
  tasks: number
  roundsPerTask: number
}

export const DEFAULT_BUDGETS: Budgets = {
  identities: 100_000,
  tasks: 10_000,
  roundsPerTask: 1_000
}

/** What one read of a source hands: records in reading order, and what could not be read. */
export type RecordBatch = {
  records: OtelRecord[]
  gaps: ReadGap[]
  /** The cause, when the read failed after it had already read `records`: they are applied, then the failure stated. */
  failure?: string
}

export type CoverageLimitKind = 'opening-limited' | 'source-gap' | 'unreadable-records' | 'capacity-limited'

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

export type SourceFactory = (spec: LogSourceSpec, repository: StudioRepository) => RecordFeed

export type Timers = {
  setInterval: (handler: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
}

export type PictureServiceOptions = {
  /** The repositories the launcher selected, each with its resolved source. */
  repositories: readonly StudioRepository[]
  clock?: () => number
  timers?: Timers
  createSource?: SourceFactory
  /** Reads a repository root's checked-out branch on every tick of the clock. */
  readBranch?: (root: string) => string | null
  budgets?: Partial<Budgets>
  tickMs?: number
  pollMs?: number
}

export type Connection = 'opening' | 'catching-up' | 'live' | 'reconnecting' | 'stopped' | 'unavailable'

export type RepositoryStatus = {
  /** `live` only while the last read succeeded and nothing below is exhausted; otherwise the picture is not claimed to be current. */
  live: boolean
  connection: Connection
  reason: string | null
}

export type RepositoryCoverage = {
  /** Where the opening started reading (the source's own position, as text); `null` when it left nothing out. */
  startPosition: string | null
  /** No declared limit. A picture with limits is partial, whatever its connection. */
  complete: boolean
  limits: CoverageLimit[]
}

export type RepositoryDiagnostics = {
  applied: number
  duplicates: number
  unreadable: number
  identities: number
  sequence: number
}

export type RepositorySnapshot = {
  repository: string
  remote: string | null
  /** The branch checked out at the repository's root, `null` when unknown. */
  branch: string | null
  sourceKind: 'folder' | 'server' | null
  status: RepositoryStatus
  coverage: RepositoryCoverage
  picture: Picture
  /** Tasks whose run start was never read: whatever their records show, the rest is unknown. */
  partialTasks: number[]
  diagnostics: RepositoryDiagnostics
}

export type PictureServiceEvent =
  | { type: 'snapshot'; repository: string; snapshot: RepositorySnapshot }
  | { type: 'changed'; repository: string; tasks: number[]; snapshot: RepositorySnapshot }
  | { type: 'status'; repository: string; snapshot: RepositorySnapshot }

export type PictureService = {
  /** Opens every repository's source and starts the clock and the poll. Resolves when every opening has settled. Idempotent. */
  start(): Promise<void>
  /** Reads every source once now, as the poll timer does; resolves when every read has settled. */
  poll(): Promise<void>
  snapshot(repository: string): RepositorySnapshot | null
  snapshots(): RepositorySnapshot[]
  subscribe(listener: (event: PictureServiceEvent) => void): () => void
  /** Stops the clock, the poll and every listener. Idempotent. */
  close(): Promise<void>
}

// ---------------------------------------------------------------------------
// The real sources: the Log SDK's readers over the records route or the Log folder

type FetchLike = (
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
  pageSize?: number
  home?: string
}

const POSITION = /^\d+$/

function causeOf(err: unknown): string {
  if (err instanceof Error)
    return (err as Error & { code?: unknown }).code ? String((err as { code?: unknown }).code) : err.name
  return 'an unknown error'
}

/**
 * Follows a repository's records on its Log server's records route. Opening asks the route for its newest position
 * (`vinaya-log-last-seq`), reads from that position less the stretch, and pages on with `vinaya-log-next-after`; every
 * request carries the resolved read headers and nothing else. A refused, failed or malformed answer is a failure whose
 * message names the cause and, for a refused credential, the variable to set — never a value.
 */
export function createServerFeed(options: ServerFeedOptions): RecordFeed {
  const pageSize = Math.max(1, Math.min(options.pageSize ?? RECORDS_PAGE_MAX, RECORDS_PAGE_MAX))
  const stretch = Math.max(0, options.stretch ?? DEFAULT_STRETCH)
  const records = `${options.url}/records`
  let failure: string | null = null
  let lastCount = 0
  let reader: Reader | null = null

  async function get(after: string, limit: number) {
    // A redirect is refused, never followed: following one could carry a custom read header to another origin.
    const init = { headers: resolveReadHeaders(options.readHeaders, options.env), redirect: 'error' as const }
    let response: Awaited<ReturnType<FetchLike>>
    try {
      response = await options.fetchImpl(`${records}?after=${after}&limit=${limit}`, init)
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

  const source = createOtlpSource({
    name: 'the Log server',
    foreign: false,
    ...(options.home === undefined ? {} : { home: options.home }),
    async supply(cursor) {
      const after = cursor ?? '0'
      try {
        const { body, headers: answer } = await get(after, pageSize)
        const next = answer.get('vinaya-log-next-after')
        if (next === null || !POSITION.test(next)) {
          throw new Error('the records route gave no next position (vinaya-log-next-after).')
        }
        const lines = body.split('\n').filter((line) => line.trim() !== '')
        lastCount = lines.length
        failure = null
        const documents = lines.map((line) => {
          try {
            return (JSON.parse(line) as { record?: unknown }).record ?? null
          } catch {
            return null
          }
        })
        return { documents, cursor: next }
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
      const probe = await get('0', 1)
      const newest = probe.headers.get('vinaya-log-last-seq')
      if (newest === null || !POSITION.test(newest)) {
        throw new Error('the records route states no newest position (vinaya-log-last-seq).')
      }
      const head = Number(newest)
      const start = Math.max(0, head - stretch)
      const next = createReader(source, {
        position: String(start),
        ...(options.home === undefined ? {} : { home: options.home })
      })
      const batch: RecordBatch = { records: [], gaps: [] }
      // Page until the route brings fewer than a page: the stretch is read whole before the board is presented.
      for (;;) {
        const page = await readOn(next)
        batch.records.push(...page.records)
        batch.gaps.push(...page.gaps)
        if (lastCount < pageSize) break
      }
      reader = next
      const limits: CoverageLimit[] =
        start > 0
          ? [
              {
                kind: 'opening-limited',
                detail: `opened on the ${stretch} newest records, from position ${start} of ${head}; older records are not shown.`
              }
            ]
          : []
      return { ...batch, startPosition: String(start), limits }
    },
    async pull() {
      if (reader === null) throw new Error('the records route was not opened.')
      return readOn(reader)
    }
  }
}

export type FolderFeedOptions = {
  /** The repository's Log folder holding each run's local copy. */
  repoDir: string
  recentRuns?: number
  home?: string
}

/** A run's local-copy file name, as the Log SDK writes it; the harness's follow tool lists runs by the same pattern. */
const RUN_FILE = /^([A-Za-z0-9][A-Za-z0-9._-]*)~[A-Za-z0-9._-]+~\d{12}\.(?:logs|traces)\.jsonl$/

/** Interleave runs by recorded time without undoing each run's own reading order. */
function mergeRuns(batches: OtelRecord[][]): OtelRecord[] {
  const positions = batches.map(() => 0)
  const output: OtelRecord[] = []
  for (;;) {
    let next: OtelRecord | undefined
    let from = 0
    for (const [i, batch] of batches.entries()) {
      const candidate = batch[positions[i] ?? 0]
      if (candidate && (!next || BigInt(candidate.time) < BigInt(next.time))) {
        next = candidate
        from = i
      }
    }
    if (!next) return output
    output.push(next)
    positions[from] = (positions[from] ?? 0) + 1
  }
}

/**
 * Follows every run in a repository's Log folder: each run is read by the Log SDK's folder source and its own reader,
 * from its start, and the runs are interleaved by recorded time. Opening reads the most recently written runs; every
 * later listing adds the runs that started since. A folder that cannot be listed is a failure naming why; its path is
 * never part of the message.
 */
export function createFolderFeed(options: FolderFeedOptions): RecordFeed {
  const recentRuns = Math.max(1, options.recentRuns ?? DEFAULT_RECENT_RUNS)
  const readers = new Map<string, Reader>()
  /** Runs left out at opening: never read, so a later listing does not add them as new. */
  const skipped = new Set<string>()

  async function listRuns(): Promise<Map<string, string[]>> {
    let names: string[]
    try {
      names = await readdir(options.repoDir)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      throw new Error(
        code === 'ENOENT'
          ? "the repository's Log folder does not exist: no run has been recorded on this machine yet."
          : `the repository's Log folder cannot be read (${code ?? causeOf(err)}).`
      )
    }
    const runs = new Map<string, string[]>()
    for (const name of names) {
      const runId = RUN_FILE.exec(name)?.[1]
      if (!runId || runId.includes('..')) continue
      runs.set(runId, [...(runs.get(runId) ?? []), name])
    }
    return runs
  }

  function readerFor(runId: string): Reader {
    const home = options.home === undefined ? {} : { home: options.home }
    // A Log SDK writer numbers its records from 1; a converted earlier writer from 0 reads as early, not missing.
    const reader = createReader(createFolderSource({ folder: options.repoDir, runId, ...home }), {
      ...home,
      patience: 1,
      firstSequence: 1
    })
    readers.set(runId, reader)
    return reader
  }

  async function readAll(): Promise<RecordBatch> {
    const batches: OtelRecord[][] = []
    const gaps: ReadGap[] = []
    for (const reader of readers.values()) {
      const update = await reader.pull()
      if (update.records.length > 0) batches.push(update.records)
      gaps.push(...update.gaps)
    }
    return { records: mergeRuns(batches), gaps }
  }

  return {
    kind: 'folder',
    async open() {
      const runs = await listRuns()
      const written = await Promise.all(
        [...runs].map(async ([runId, files]) => {
          const times = await Promise.all(
            files.map((file) =>
              stat(join(options.repoDir, file)).then(
                (s) => s.mtimeMs,
                () => 0
              )
            )
          )
          return { runId, at: Math.max(0, ...times) }
        })
      )
      written.sort((a, b) => b.at - a.at || a.runId.localeCompare(b.runId))
      readers.clear()
      skipped.clear()
      for (const [index, run] of written.entries()) {
        if (index < recentRuns) readerFor(run.runId)
        else skipped.add(run.runId)
      }
      const batch = await readAll()
      const limits: CoverageLimit[] =
        skipped.size > 0
          ? [
              {
                kind: 'opening-limited',
                detail: `opened on the ${recentRuns} most recently written runs of ${written.length}; the ${skipped.size} older runs are not shown.`
              }
            ]
          : []
      return { ...batch, startPosition: null, limits }
    },
    async pull() {
      const runs = await listRuns()
      for (const runId of [...runs.keys()].sort()) {
        if (!readers.has(runId) && !skipped.has(runId)) readerFor(runId)
      }
      return readAll()
    }
  }
}

export type RealSourceDeps = {
  env?: Record<string, string | undefined>
  fetchImpl?: FetchLike
  stretch?: number
  recentRuns?: number
  home?: string
}

/** The real source of one repository's spec: the records route for a server, the run copies for a folder. */
export function createRealSourceFactory(deps: RealSourceDeps = {}): SourceFactory {
  const home = deps.home ?? homedir()
  return (spec) =>
    spec.kind === 'server'
      ? createServerFeed({
          url: spec.url,
          readHeaders: spec.readHeaders,
          env: deps.env ?? process.env,
          fetchImpl: deps.fetchImpl ?? ((url, init) => fetch(url, init)),
          ...(deps.stretch === undefined ? {} : { stretch: deps.stretch }),
          home
        })
      : createFolderFeed({
          repoDir: spec.repoDir,
          ...(deps.recentRuns === undefined ? {} : { recentRuns: deps.recentRuns }),
          home
        })
}

export const createRealSource: SourceFactory = (spec, repository) => createRealSourceFactory()(spec, repository)

// ---------------------------------------------------------------------------
// The service

const realTimers: Timers = {
  setInterval: (handler, ms) => setInterval(handler, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>)
}

function nanosToMs(value: string): number | null {
  if (!/^\d+$/.test(value)) return null
  const ms = Number(BigInt(value) / 1_000_000n)
  return ms > 0 ? ms : null
}

/** The task a record names by its work reference; else the task its run was first seen on, after the reading. */
function taskOf(picture: Picture, record: OtelRecord): number | null {
  const ref = record.attributes[A.workRef]
  const match = typeof ref === 'string' || typeof ref === 'number' ? /^#?(\d+)$/.exec(String(ref)) : null
  if (match) return Number(match[1])
  return picture.loops[record.traceId] ?? null
}

const UNREADABLE: ReadonlySet<ReadGap['kind']> = new Set(['unreadable_line', 'unrecognised_document', 'contract'])

type Phase = 'opening' | 'following'

type RepoState = {
  repository: StudioRepository
  branch: string | null
  kind: 'folder' | 'server' | null
  feed: RecordFeed | null
  opened: boolean
  busy: Promise<void> | null
  picture: Picture
  sequence: number
  seen: Set<string>
  connection: Connection
  reason: string | null
  limits: Map<string, CoverageLimit>
  gapCount: number
  startPosition: string | null
  startSeen: Set<number>
  exhausted: string | null
  /** A read failed since the source was last caught up: records are not taken as newer than their recorded time. */
  recovering: boolean
  applied: number
  duplicates: number
  unreadable: number
}

export function createPictureService(options: PictureServiceOptions): PictureService {
  const clock = options.clock ?? Date.now
  const timers = options.timers ?? realTimers
  const createSource = options.createSource ?? createRealSource
  const readBranch = options.readBranch ?? readCheckedOutBranch
  const budgets: Budgets = { ...DEFAULT_BUDGETS, ...options.budgets }
  const tickMs = options.tickMs ?? TICK_INTERVAL_MS
  const pollMs = options.pollMs ?? POLL_INTERVAL_MS

  const repos = new Map<string, RepoState>()
  for (const repository of options.repositories) {
    repos.set(repository.root, {
      repository,
      branch: repository.branch,
      kind: repository.source.ok ? repository.source.spec.kind : null,
      feed: null,
      opened: false,
      busy: null,
      picture: emptyPicture(),
      sequence: 0,
      seen: new Set(),
      connection: 'opening',
      reason: null,
      limits: new Map(),
      gapCount: 0,
      startPosition: null,
      startSeen: new Set(),
      exhausted: null,
      recovering: false,
      applied: 0,
      duplicates: 0,
      unreadable: 0
    })
  }

  const listeners = new Set<(event: PictureServiceEvent) => void>()
  let closed = false
  let started: Promise<void> | null = null
  let tickTimer: unknown = null
  let pollTimer: unknown = null

  // -------------------------------------------------------------------------
  // Snapshots and notifications

  function snapshotOf(repo: RepoState): RepositorySnapshot {
    const limits = [...repo.limits.values()]
    const live = repo.connection === 'live' && repo.exhausted === null
    return {
      repository: repo.repository.root,
      remote: repo.repository.remote ? `${repo.repository.remote.owner}/${repo.repository.remote.repo}` : null,
      branch: repo.branch,
      sourceKind: repo.kind,
      status: { live, connection: repo.connection, reason: repo.reason },
      coverage: { startPosition: repo.startPosition, complete: limits.length === 0, limits },
      picture: repo.picture,
      partialTasks: repo.picture.tasks
        .map((t) => t.task)
        .filter((t) => !repo.startSeen.has(t))
        .sort((a, b) => a - b),
      diagnostics: {
        applied: repo.applied,
        duplicates: repo.duplicates,
        unreadable: repo.unreadable,
        identities: repo.seen.size,
        sequence: repo.sequence
      }
    }
  }

  function emit(event: PictureServiceEvent): void {
    if (closed) return
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        // one failing listener never stops the others or the reading
      }
    }
  }

  const emitStatus = (repo: RepoState): void =>
    emit({ type: 'status', repository: repo.repository.root, snapshot: snapshotOf(repo) })

  function setConnection(repo: RepoState, connection: Connection, reason: string | null = null): void {
    if (repo.connection === connection && repo.reason === reason) return
    repo.connection = connection
    repo.reason = reason
    emitStatus(repo)
  }

  // -------------------------------------------------------------------------
  // Applying one record

  function exhaust(repo: RepoState, what: string): void {
    if (repo.exhausted !== null) return
    repo.exhausted = what
    repo.limits.set('capacity-limited', {
      kind: 'capacity-limited',
      detail: `${what} budget exhausted: reading stopped after ${repo.applied} records; the picture so far is kept and is not live or complete.`
    })
    repo.connection = 'stopped'
    repo.reason = `${what} budget exhausted.`
    emitStatus(repo)
  }

  function receivedAtFor(repo: RepoState, record: OtelRecord, phase: Phase): number {
    const recorded = nanosToMs(record.time)
    if (phase === 'opening') return recorded ?? 0
    if (!repo.recovering) return clock()
    // Read after a failure: never newer than its recorded time, never newer than now.
    return recorded === null ? 0 : Math.min(recorded, clock())
  }

  /** Reads one record into the repository's picture. Returns the task it changed, if any. */
  function apply(repo: RepoState, record: OtelRecord, phase: Phase): number | null {
    if (repo.exhausted !== null) return null
    const key = identityOf(record)
    if (repo.seen.has(key)) {
      repo.duplicates += 1
      return null
    }
    if (repo.seen.size >= budgets.identities) {
      exhaust(repo, 'record identity')
      return null
    }
    const sequence = repo.sequence + 1
    let after = reduceRecord(repo.picture, {
      position: sequence,
      receivedAt: receivedAtFor(repo, record, phase),
      record
    })
    const id = taskOf(after, record)
    if (id !== null) {
      const changed = after.tasks.find((t) => t.task === id)
      if (changed) {
        if (changed.rounds.length > budgets.roundsPerTask) {
          exhaust(repo, 'rounds per task')
          return null
        }
        const overFeed = changed.feed.length > FEED_CAP
        const overTerminal = changed.terminal.length > TERMINAL_CAP
        if (overFeed || overTerminal) {
          // The oldest terminal lines leave first, and how many left is kept so the endpoint declares them.
          const dropped = Math.max(0, changed.terminal.length - TERMINAL_CAP)
          const trimmed = {
            ...changed,
            feed: overFeed ? changed.feed.slice(-FEED_CAP) : changed.feed,
            terminal: overTerminal ? changed.terminal.slice(dropped) : changed.terminal,
            terminalLeftOut: changed.terminalLeftOut + dropped
          }
          after = { ...after, tasks: after.tasks.map((t) => (t.task === id ? trimmed : t)) }
        }
      }
    }
    if (after.tasks.length > budgets.tasks) {
      exhaust(repo, 'task')
      return null
    }
    repo.picture = after
    repo.sequence = sequence
    repo.seen.add(key)
    repo.applied += 1
    if (id !== null && record.name === E.runStarted) repo.startSeen.add(id)
    return id
  }

  /** Declares what a read could not hand: unreadable records and gaps in a writer's records. */
  function noteGaps(repo: RepoState, gaps: readonly ReadGap[]): boolean {
    let noted = false
    for (const gap of gaps) {
      noted = true
      if (UNREADABLE.has(gap.kind)) {
        repo.unreadable += 1
        repo.limits.set('unreadable-records', {
          kind: 'unreadable-records',
          detail: `${repo.unreadable} record(s) could not be read and were skipped, never guessed.`
        })
      } else {
        repo.gapCount += 1
        repo.limits.set('source-gap', {
          kind: 'source-gap',
          detail: `${repo.gapCount} gap(s) in the records read; the latest: ${gap.detail}.`
        })
      }
    }
    return noted
  }

  function applyBatch(repo: RepoState, records: readonly OtelRecord[], phase: Phase): number[] {
    const changed = new Set<number>()
    for (const record of records) {
      if (closed || repo.exhausted !== null) break
      const id = apply(repo, record, phase)
      if (id !== null) changed.add(id)
    }
    return [...changed].sort((a, b) => a - b)
  }

  // -------------------------------------------------------------------------
  // Opening and following

  function reasonOf(err: unknown): string {
    return err instanceof Error ? err.message : String(err)
  }

  async function open(repo: RepoState): Promise<void> {
    const source = repo.repository.source
    if (!source.ok) return
    try {
      repo.feed ??= createSource(source.spec, repo.repository)
      const opening = await repo.feed.open()
      if (closed) return
      repo.startPosition = opening.startPosition
      for (const limit of opening.limits) repo.limits.set(limit.kind, limit)
      noteGaps(repo, opening.gaps)
      applyBatch(repo, opening.records, 'opening')
      repo.opened = true
      repo.picture = tick(repo.picture, clock()).picture
      if (repo.exhausted === null) repo.connection = 'catching-up'
      repo.reason = null
      emit({ type: 'snapshot', repository: repo.repository.root, snapshot: snapshotOf(repo) })
    } catch (err) {
      if (!closed) setConnection(repo, 'unavailable', reasonOf(err))
    }
  }

  async function follow(repo: RepoState): Promise<void> {
    const feed = repo.feed
    if (feed === null) return
    let batch: RecordBatch
    try {
      batch = await feed.pull()
    } catch (err) {
      if (closed) return
      repo.recovering = true
      setConnection(repo, 'reconnecting', reasonOf(err))
      return
    }
    if (closed) return
    const gapped = noteGaps(repo, batch.gaps)
    const changed = applyBatch(repo, batch.records, 'following')
    if (batch.records.length === 0 && batch.failure === undefined) repo.recovering = false
    if (changed.length > 0) {
      emit({ type: 'changed', repository: repo.repository.root, tasks: changed, snapshot: snapshotOf(repo) })
    } else if (gapped) emitStatus(repo)
    if (repo.exhausted !== null) return
    if (batch.failure !== undefined) {
      repo.recovering = true
      setConnection(repo, 'reconnecting', batch.failure)
    } else setConnection(repo, 'live')
  }

  /** One read of a repository: its opening until it succeeds, then a follow. Never two at once for one repository. */
  function read(repo: RepoState): Promise<void> {
    if (closed || repo.exhausted !== null) return Promise.resolve()
    const source = repo.repository.source
    if (!source.ok) {
      // No source was resolved: the failure is the status, and nothing is read.
      setConnection(repo, 'unavailable', source.message)
      return Promise.resolve()
    }
    if (repo.busy) return repo.busy
    const run = (repo.opened ? follow(repo) : open(repo).then(() => (repo.opened ? follow(repo) : undefined))).finally(
      () => {
        repo.busy = null
      }
    )
    repo.busy = run
    return run
  }

  async function pollAll(): Promise<void> {
    await Promise.all([...repos.values()].map(read))
  }

  // -------------------------------------------------------------------------
  // The one clock

  function onTick(): void {
    if (closed) return
    const now = clock()
    for (const repo of repos.values()) {
      const result = tick(repo.picture, now)
      repo.picture = result.picture
      const branch = readBranch(repo.repository.root)
      if (branch !== repo.branch) {
        // The branch travels on the repository's whole view, so a change is a fresh snapshot.
        repo.branch = branch
        emit({ type: 'snapshot', repository: repo.repository.root, snapshot: snapshotOf(repo) })
      } else if (result.changed.length > 0) {
        emit({
          type: 'changed',
          repository: repo.repository.root,
          tasks: result.changed,
          snapshot: snapshotOf(repo)
        })
      }
    }
  }

  return {
    start() {
      if (closed) return Promise.resolve()
      if (started === null) {
        tickTimer = timers.setInterval(onTick, tickMs)
        pollTimer = timers.setInterval(() => void pollAll(), pollMs)
        started = pollAll()
      }
      return started
    },
    poll() {
      return pollAll()
    },
    snapshot(repository) {
      const repo = repos.get(repository)
      return repo ? snapshotOf(repo) : null
    },
    snapshots() {
      return [...repos.values()].map(snapshotOf)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async close() {
      if (closed) return
      closed = true
      for (const handle of [tickTimer, pollTimer]) if (handle !== null) timers.clearInterval(handle)
      tickTimer = null
      pollTimer = null
      listeners.clear()
      await Promise.all([...repos.values()].map((repo) => repo.busy?.catch(() => undefined)))
    }
  }
}
