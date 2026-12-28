import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type CollectReport, collectSummaries } from '@harness/kernel/telemetry/statistics/collect.ts'
import { createStatisticsStore, type StartFact } from '@harness/kernel/telemetry/statistics/store.ts'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary.ts'
import type { SourceState } from '../../lib/findings/types.ts'
import {
  credentialVarNames,
  repositoryWireId,
  resolveReadHeaders,
  type StatisticsPlace,
  type StudioRepository
} from '../repositories.ts'
import { type ProjectRegistryRow, parseProjectRegistry, type StatisticsReadSources } from './present.ts'

/**
 * Reads each repository's runs for the Statistics screens: its local copy and, when it names one, its Log server, into
 * the same statistics store `vinaya stats` keeps, then every summary the store holds. A repository has at most one read
 * running, shared by every request that needs it. A finished read is served as it is while fresh, then served at once
 * while a new one runs behind it, and waited for once it is too old. The
 * credential is resolved here, on the server, for one read; nothing of it reaches a browser.
 */

/** How long after it ended a read serves later requests with no new read. */
export const STATISTICS_FRESH_MS = 15_000

/** How long after it ended a read is still served at once, while a new one runs behind it. */
export const STATISTICS_STALE_MS = 600_000

export type StatisticsRead = {
  readonly summaries: readonly RunSummary[]
  /** Each summary's repository, `owner/repo`, by run key. */
  readonly repositoryOf: (key: string) => string | null
  /** The project registry rows of the repositories read, from each checkout's `.vinaya/projects.md`. */
  readonly registry: readonly ProjectRegistryRow[]
  readonly sources: StatisticsReadSources['sources']
  /** The records of starts the repositories' stores hold. */
  readonly starts: readonly StartFact[]
  /** Whether each source was read, in fixed words only: no folder, address or error text. */
  readonly states: readonly SourceState[]
  /** When the read ended, by the server's clock; of several repositories, the oldest. */
  readonly readAt: number
}

export type StatisticsService = {
  /** Every repository of the launch that has an `owner/repo`: the ones a Statistics page can show. */
  repositories(): string[]
  /** The runs of the repository `id` names (`owner/repo`), or of every repository when `id` is `null`. */
  read(id: string | null): Promise<StatisticsRead | null>
}

export type StatisticsServiceDeps = {
  repositories: readonly StudioRepository[]
  placeOf: (repository: StudioRepository) => StatisticsPlace | null
  env: Record<string, string | undefined>
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  now: () => number
  /** Replaced in tests; the harness's collector otherwise. */
  collect?: typeof collectSummaries
}

type RepositoryRead = {
  summaries: RunSummary[]
  sources: StatisticsReadSources['sources']
  id: string | null
  registry: ProjectRegistryRow[]
  starts: StartFact[]
  states: SourceState[]
}

/** The fixed words for each way a Log server's read fails. */
const SERVER_FAILURE = {
  credential: 'the read credential was refused',
  unreachable: 'not reached',
  'server-error': 'the server answered with an error'
} as const

/** The checkout's project registry; a repository with no such file has no rows. */
async function registryOf(root: string): Promise<ProjectRegistryRow[]> {
  try {
    return parseProjectRegistry(await readFile(join(root, '.vinaya', 'projects.md'), 'utf8'))
  } catch {
    return []
  }
}

const keyOf = (run: RunSummary): string => (run.runId.known ? run.runId.value : run.traceId)

type Source = { name: string; reached: boolean; detail: string }

function sourceWords(report: CollectReport | null, kept: number, name: string): Source[] {
  const sources: Source[] = [
    { name: `${name} · this machine's copy`, reached: true, detail: `read · ${kept} runs kept` }
  ]
  if (report?.server.state === 'read') sources.push({ name: `${name} · Log server`, reached: true, detail: 'read' })
  if (report?.server.state === 'failed')
    sources.push({ name: `${name} · Log server`, reached: false, detail: `not reached · ${report.server.message}` })
  return sources
}

function sourceStates(report: CollectReport, credentialMissing: boolean): SourceState[] {
  const states: SourceState[] = [{ source: 'local-copy', state: 'read' }]
  if (report.server.state === 'read') states.push({ source: 'log-server', state: 'read' })
  if (report.server.state === 'failed')
    states.push({ source: 'log-server', state: 'not-read', reason: SERVER_FAILURE[report.server.kind] })
  if (credentialMissing)
    states.push({ source: 'log-server', state: 'not-read', reason: 'the read credential is not set' })
  return states
}

export function createStatisticsService(deps: StatisticsServiceDeps): StatisticsService {
  const collect = deps.collect ?? collectSummaries
  type Finished = { read: RepositoryRead; endedAt: number }
  const cache = new Map<string, { last?: Finished; running?: Promise<Finished> }>()

  async function readOne(repository: StudioRepository): Promise<RepositoryRead> {
    const id = repositoryWireId(repository)
    const name = id ?? repository.root
    const place = deps.placeOf(repository)
    const registry = await registryOf(repository.root)
    if (place === null) {
      return {
        id,
        registry,
        summaries: [],
        starts: [],
        states: [
          {
            source: 'local-copy',
            state: 'not-read',
            reason: 'the configuration is unreadable or turns the Log off'
          }
        ],
        sources: [{ name, reached: false, detail: 'not read · its configuration is unreadable or turns the Log off' }]
      }
    }
    let server: Parameters<typeof collectSummaries>[0]['server']
    const spec = repository.source.ok ? repository.source.spec : null
    // A Log server whose read credential is missing resolves to no source at all: name it as not read, by the
    // variable's name only, while the local copy is still read.
    let credential: string | null =
      !repository.source.ok && repository.source.code === 'missing_read_credential' ? repository.source.message : null
    if (spec?.kind === 'server') {
      try {
        server = {
          recordsUrl: `${spec.url}/records`,
          headers: resolveReadHeaders(spec.readHeaders, deps.env),
          fetch: deps.fetch,
          credentialVariables: credentialVarNames(spec.readHeaders)
        }
      } catch (error) {
        credential = error instanceof Error ? error.message : 'the read credential is missing'
      }
    }
    let report: CollectReport | null = null
    try {
      report = await collect({ folder: place.folder, storeDir: place.storeDir, server })
    } catch (error) {
      // An unwritable store still leaves what it holds readable; the read is named as not reached.
      const message = error instanceof Error ? error.message.split('\n')[0] : 'the store could not be written'
      return {
        id,
        registry,
        summaries: await stored(place.storeDir),
        starts: await createStatisticsStore(place.storeDir).starts(),
        states: [{ source: 'local-copy', state: 'not-read', reason: 'the store could not be written' }],
        sources: [{ name, reached: false, detail: `not collected · ${message}` }]
      }
    }
    const summaries = await stored(place.storeDir)
    const sources = sourceWords(report, summaries.length, name)
    if (credential !== null)
      sources.push({ name: `${name} · Log server`, reached: false, detail: `not read · ${credential}` })
    const starts = await createStatisticsStore(place.storeDir).starts()
    return { id, registry, summaries, sources, starts, states: sourceStates(report, credential !== null) }
  }

  async function stored(storeDir: string): Promise<RunSummary[]> {
    const store = createStatisticsStore(storeDir)
    const summaries: RunSummary[] = []
    for (const traceId of await store.traceIds()) {
      const summary = await store.get(traceId)
      if (summary !== null) summaries.push(summary)
    }
    return summaries
  }

  function cachedRead(repository: StudioRepository): Promise<Finished> {
    const entry = cache.get(repository.root) ?? {}
    cache.set(repository.root, entry)
    const age = entry.last ? deps.now() - entry.last.endedAt : Number.POSITIVE_INFINITY
    if (entry.last && age < STATISTICS_FRESH_MS) return Promise.resolve(entry.last)
    if (!entry.running) {
      entry.running = readOne(repository)
        .then((read) => {
          entry.last = { read, endedAt: deps.now() }
          return entry.last
        })
        .finally(() => {
          entry.running = undefined
        })
    }
    if (entry.last && age < STATISTICS_STALE_MS) {
      // the read behind: if it fails, the last good one stays until it is too old to serve
      entry.running.catch(() => {})
      return Promise.resolve(entry.last)
    }
    return entry.running
  }

  return {
    repositories() {
      return deps.repositories.map(repositoryWireId).filter((id): id is string => id !== null)
    },
    async read(id) {
      const chosen = id === null ? deps.repositories : deps.repositories.filter((r) => repositoryWireId(r) === id)
      if (chosen.length === 0) return null
      const finished = await Promise.all(chosen.map(cachedRead))
      const reads = finished.map((each) => each.read)
      const owner = new Map<string, string | null>()
      for (const read of reads) for (const run of read.summaries) owner.set(keyOf(run), read.id)
      return {
        summaries: reads.flatMap((r) => r.summaries),
        repositoryOf: (key) => owner.get(key) ?? null,
        registry: reads.flatMap((r) => r.registry),
        sources: reads.flatMap((r) => r.sources),
        starts: reads.flatMap((r) => r.starts),
        states: reads.flatMap((r) => r.states),
        readAt: Math.min(...finished.map((each) => each.endedAt))
      }
    }
  }
}
