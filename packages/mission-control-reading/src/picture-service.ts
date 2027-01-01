import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk/catalogue'
import { identityOf, type OtelRecord, type ReadGap } from '@attalabs/vinaya-log-sdk/reader'
import { emptyPicture, type Picture, type TaskPicture } from '@harness/workflow/tools/mission-control/picture'
import { reduceRecord, tick } from '@harness/workflow/tools/mission-control/reading'
import type { BrainRepository } from './repository'
import type { CoverageLimit, RecordBatch, RecordFeed, SourceFactory } from './server-feed'

/**
 * The repository-picture service: one per Brain launch, one shared task picture per selected repository. It combines a
 * repository's one source of OpenTelemetry records, read through the Log SDK's reader, and the pure Mission Control
 * record reading, and nothing else — no HTTP listener, no React, no browser transport — so another launcher can reuse
 * it. Every effect (clock, timers, sources) is a constructor argument; production callers pass nothing
 * and get the real ones.
 *
 * Rules the code below keeps (the spec holds the product statement):
 *  - A server source opens at the records route's newest position less the stretch and pages forward from there; a
 *    folder source opens on its most recently written runs. What the opening leaves out is declared, never hidden.
 *  - Following reads on from exactly the last position each reader kept; a failed read is retried from that position.
 *  - A record already applied (by its identity) adds nothing again: a repeated record, a reopening that reads the
 *    stretch again, and a retry after a failure all leave the picture as it was.
 *  - Every record takes the time it was recorded, never later than the local clock, whether read while opening or while
 *    following. A followed record with no readable time takes the local receipt time, except after a failed read,
 *    until the source is caught up again, when it takes none (never a sign of life).
 *  - Only the one thirty-second timer moves silence (`tick`); a record never does.
 *  - A failed read is a stated source failure with its cause, never an empty picture.
 */

/** The silence clock: one timer, every thirty seconds. */
export const TICK_INTERVAL_MS = 30_000
/** How often every source is read for new records. */
export const POLL_INTERVAL_MS = 2_000
export { FEED_CAP, TERMINAL_CAP } from '@harness/workflow/tools/mission-control/picture'

/** Accept the Advisor writer's skip codes alongside the reason codes the shared reducer already knows. */
function normalizeAdviceSkip(record: OtelRecord): OtelRecord {
  if (record.name !== E.adviceNotAsked) return record
  let reason: string
  switch (record.attributes[A.reason]) {
    case 'limit':
      reason = 'daily_limit'
      break
    case 'computer_paused':
      reason = 'host_paused'
      break
    case 'setting_unreadable':
    case 'facts_unreadable':
      reason = 'unreadable'
      break
    case 'not_started':
      reason = 'agent_missing'
      break
    default:
      return record
  }
  return { ...record, attributes: { ...record.attributes, [A.reason]: reason } }
}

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

export type Timers = {
  setInterval: (handler: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
}

export type PictureServiceOptions = {
  /** The repositories the launcher selected, each with its resolved source. */
  repositories: readonly BrainRepository[]
  clock?: () => number
  timers?: Timers
  /** Opens one repository's source of records. */
  createSource: SourceFactory
  budgets?: Partial<Budgets>
  /** How many of the tasks that last left the board (merged or closed an hour ago) a snapshot still carries. Absent, none. */
  keepLeft?: number
  tickMs?: number
  pollMs?: number
}

export type Connection = 'opening' | 'catching-up' | 'live' | 'reconnecting' | 'stopped' | 'unavailable'

export type RepositoryStatus = {
  /** `live` only while the last read succeeded and nothing below is exhausted; otherwise the picture is not claimed to be current. */
  live: boolean
  connection: Connection
  reason: string | null
  /** Set only while the source is live, was read whole, and no record read names a task. */
  holdsNoTask?: true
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
  sourceKind: 'folder' | 'server' | null
  status: RepositoryStatus
  coverage: RepositoryCoverage
  picture: Picture
  /** The tasks that last left the board, newest end first, at most `keepLeft`; absent when the service keeps none. */
  left?: TaskPicture[]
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
  /** Lets time pass now, as the clock's timer does, for a caller that runs without timers. */
  tick(): void
  snapshot(repository: string): RepositorySnapshot | null
  snapshots(): RepositorySnapshot[]
  subscribe(listener: (event: PictureServiceEvent) => void): () => void
  /** Stops the clock, the poll and every listener. Idempotent. */
  close(): Promise<void>
}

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
  repository: BrainRepository
  kind: 'folder' | 'server' | null
  feed: RecordFeed | null
  opened: boolean
  busy: Promise<void> | null
  picture: Picture
  left: TaskPicture[]
  sequence: number
  seen: Set<string>
  connection: Connection
  reason: string | null
  limits: Map<string, CoverageLimit>
  gapCount: number
  startPosition: string | null
  startSeen: Set<number>
  /** A record has named a task, on the board or off it. Never unset: what was read stays read. */
  namedTask: boolean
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
  const { createSource } = options
  const budgets: Budgets = { ...DEFAULT_BUDGETS, ...options.budgets }
  const tickMs = options.tickMs ?? TICK_INTERVAL_MS
  const pollMs = options.pollMs ?? POLL_INTERVAL_MS
  const keepLeft = Math.max(0, options.keepLeft ?? 0)

  const repos = new Map<string, RepoState>()
  for (const repository of options.repositories) {
    repos.set(repository.root, {
      repository,
      kind: repository.source.ok ? repository.source.spec.kind : null,
      feed: null,
      opened: false,
      busy: null,
      picture: repository.silence ? { ...emptyPicture(), silence: repository.silence } : emptyPicture(),
      left: [],
      sequence: 0,
      seen: new Set(),
      connection: 'opening',
      reason: null,
      limits: new Map(),
      gapCount: 0,
      startPosition: null,
      startSeen: new Set(),
      namedTask: false,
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
      sourceKind: repo.kind,
      status: {
        live,
        connection: repo.connection,
        reason: repo.reason,
        ...(live && limits.length === 0 && !repo.namedTask ? { holdsNoTask: true as const } : {})
      },
      coverage: { startPosition: repo.startPosition, complete: limits.length === 0, limits },
      picture: repo.picture,
      ...(keepLeft > 0 ? { left: repo.left } : {}),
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
    // Every record takes the time it was recorded, never later than the Brain's own clock (two machines' clocks differ).
    if (recorded !== null) return Math.min(recorded, clock())
    // No readable time: opening has none; following takes the receipt time, except after a failed read (never a sign of life).
    if (phase === 'opening' || repo.recovering) return 0
    return clock()
  }

  /** Reads one record into the repository's picture. Returns the task it changed on the board, if any. */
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
    const before = repo.picture
    const after = reduceRecord(before, {
      position: sequence,
      receivedAt: receivedAtFor(repo, record, phase),
      record: normalizeAdviceSkip(record)
    })
    const id = taskOf(after, record)
    if (id !== null) {
      const changed = after.tasks.find((t) => t.task === id)
      if (changed && changed.rounds.length > budgets.roundsPerTask) {
        exhaust(repo, 'rounds per task')
        return null
      }
    }
    if (after.tasks.length > budgets.tasks) {
      exhaust(repo, 'task')
      return null
    }
    repo.picture = after
    // A task is on the board, held off it, or left it with its runs remembered.
    repo.namedTask ||= after.tasks.length > 0 || after.held !== undefined || Object.keys(after.loops).length > 0
    repo.sequence = sequence
    repo.seen.add(key)
    repo.applied += 1
    if (id !== null && record.name === E.runStarted) repo.startSeen.add(id)
    // A task the reading holds off the board changed nothing a listener can show.
    const shown = (picture: Picture): boolean => picture.tasks.some((t) => t.task === id)
    return shown(after) || shown(before) ? id : null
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
          detail: `${repo.unreadable} ${repo.unreadable === 1 ? 'record' : 'records'} could not be read, so a task may miss some of its steps.`
        })
      } else {
        repo.gapCount += 1
        repo.limits.set('source-gap', {
          kind: 'source-gap',
          detail: `Some records never arrived (${repo.gapCount} ${repo.gapCount === 1 ? 'gap' : 'gaps'}), so a task may miss some of its steps.`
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

  /** Lets time pass for one repository, keeping the tasks that leave its board; returns the tasks whose state changed. */
  function passTime(repo: RepoState, now: number): number[] {
    const { picture, changed, removed } = tick(repo.picture, now)
    if (keepLeft > 0 && removed.length > 0) {
      const gone = repo.picture.tasks.filter((task) => removed.includes(task.task))
      const held = repo.left.filter((task) => !removed.includes(task.task))
      repo.left = [...gone, ...held]
        .sort((a, b) => (b.signals.change?.at ?? 0) - (a.signals.change?.at ?? 0))
        .slice(0, keepLeft)
    }
    repo.picture = picture
    return changed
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
      passTime(repo, clock())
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
    const named = repo.namedTask
    const changed = applyBatch(repo, batch.records, 'following')
    if (batch.records.length === 0 && batch.failure === undefined) repo.recovering = false
    // A task gone back off the board has no row to send as changed: only a whole snapshot takes it off a screen.
    if (changed.some((id) => repo.picture.held?.[String(id)] !== undefined)) {
      emit({ type: 'snapshot', repository: repo.repository.root, snapshot: snapshotOf(repo) })
    } else if (changed.length > 0) {
      emit({ type: 'changed', repository: repo.repository.root, tasks: changed, snapshot: snapshotOf(repo) })
    } else if (gapped || named !== repo.namedTask) emitStatus(repo)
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
      const changed = passTime(repo, now)
      if (changed.length > 0) {
        emit({
          type: 'changed',
          repository: repo.repository.root,
          tasks: changed,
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
    tick: onTick,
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
