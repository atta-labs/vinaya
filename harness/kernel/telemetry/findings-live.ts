/**
 * The findings of a repository, read live (`harness/kernel/telemetry/findings.md`): finds the repository's folders
 * and Log server, collects its run summaries through the statistics layer, computes the findings over them and
 * reports what was read.
 *
 * The place, the configuration, the environment and `fetch` all come in as arguments, so a fake server and a
 * temporary folder prove every behaviour. Collecting writes the statistics layer's own summary store, the one file
 * written here. The pure computation stays in `harness/kernel/telemetry/findings/findings.ts`.
 *
 * The server access returned to the caller holds resolved header values: it is for reading the server and is never
 * printed or stored. No error, coverage line or returned text of this module holds a credential's value, only the
 * names of the variables that hold it.
 */

import { resolveLogsHeaderValues } from '@harness/kernel/config/schema/config-schema.js'
import {
  DEFAULT_THRESHOLDS,
  type FindingsFilter,
  type FindingsResult,
  type FindingsThresholds,
  computeFindings
} from './findings/findings'
import type { StatsPlace } from './stats-place'
import { type CollectReport, type CollectServer, collectSummaries } from './statistics/collect'
import { createStatisticsStore, type StartFact } from './statistics/store'
import type { RunSummary } from './statistics/summary'

/** The `findings` configuration key as the schema parses it; each field is a positive number when present. */
export type FindingsConfig = { minRuns?: number; count?: number; rounds?: number; minutes?: number }

export type SourceReport = {
  readonly source: string
  readonly state: 'read' | 'not-read'
  /** Why a source was not read; absent when it was. */
  readonly why?: string
}

const LOG_SERVER_SOURCE = 'log server '

/** Whether a source of the coverage that is a Log server was read. */
export const logServerRead = (coverage: Pick<CoverageReport, 'sources'>): boolean =>
  coverage.sources.some((source) => source.state === 'read' && source.source.startsWith(LOG_SERVER_SOURCE))

export type CoverageReport = {
  readonly sources: readonly SourceReport[]
  readonly timeRange: { readonly firstStart: string | null; readonly lastStart: string | null }
  readonly filter: FindingsFilter
  readonly runsRead: number
  readonly runsKept: number
  /** Per evidence field, the kept runs that lack it. */
  readonly unknown: Readonly<Record<string, number>>
  readonly notRecorded: string
}

export const NOT_RECORDED =
  'Anything the Log never recorded is not counted: a refusal that wrote no Log event is absent here, not zero.'

export type FindingsLiveOptions = {
  place: () => Promise<StatsPlace>
  /** The configured `findings` key, or `undefined` when the configuration holds none. */
  config: () => FindingsConfig | undefined
  env: NodeJS.ProcessEnv
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  filter: FindingsFilter
  /** Use the seven-day period if the caller supplies no dates. */
  recent?: boolean
}

export type FindingsLive = {
  readonly result: FindingsResult
  readonly thresholds: FindingsThresholds
  readonly coverage: CoverageReport
  /** The run summaries the findings were judged over, before the filter. */
  readonly summaries: readonly RunSummary[]
  /** The place the summaries were read from. */
  readonly place: StatsPlace
  /** The Log server access, with resolved headers; present only when a server was named and could be read. Never print or store it. */
  readonly server?: CollectServer
}

/** A read that stopped: the folders could not be resolved, or collecting into the store failed. */
export class FindingsReadError extends Error {
  constructor(
    readonly stage: 'place' | 'collect',
    readonly detail: string,
    /** The store folder, for the `collect` stage. */
    readonly storeDir?: string
  ) {
    super(detail)
    this.name = 'FindingsReadError'
  }
}

/** The thresholds the configuration sets over the documented defaults; `count` sets every count threshold. */
export function thresholdsOf(config: FindingsConfig | undefined): FindingsThresholds {
  if (config === undefined) return DEFAULT_THRESHOLDS
  const count = config.count
  return {
    ...DEFAULT_THRESHOLDS,
    ...(config.minRuns === undefined ? {} : { minRuns: config.minRuns }),
    ...(count === undefined
      ? {}
      : { refusals: count, pauses: count, rulings: count, notPassed: count, categoryFindings: count }),
    ...(config.rounds === undefined ? {} : { taskRounds: config.rounds }),
    ...(config.minutes === undefined ? {} : { taskMinutes: config.minutes })
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The names of the variables a header template references: names only, never values. */
function variableNames(headers: Record<string, string> | undefined): string[] {
  const names = new Set<string>()
  for (const value of Object.values(headers ?? {}))
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) names.add(match[1] as string)
  return [...names]
}

/** The text with every value of the named variables replaced by the variable's name. */
export function withoutValues(text: string, names: readonly string[], env: NodeJS.ProcessEnv): string {
  let clean = text
  for (const name of names) {
    const value = env[name] ?? ''
    if (value !== '') clean = clean.split(value).join(`$${name}`)
  }
  return clean
}

function sourcesOf(place: StatsPlace, collected: CollectReport, serverNote: string | undefined): SourceReport[] {
  const sources: SourceReport[] = [{ source: `local copy ${place.folder}`, state: 'read' }]
  if (place.server === undefined) return sources
  const label = `${LOG_SERVER_SOURCE}${place.server.recordsUrl}`
  if (serverNote !== undefined) sources.push({ source: label, state: 'not-read', why: serverNote })
  else if (collected.server.state === 'failed')
    sources.push({ source: label, state: 'not-read', why: collected.server.message })
  else sources.push({ source: label, state: 'read' })
  return sources
}

async function storedSummaries(storeDir: string): Promise<RunSummary[]> {
  const store = createStatisticsStore(storeDir)
  const summaries: RunSummary[] = []
  for (const traceId of await store.traceIds()) {
    const summary = await store.get(traceId)
    if (summary !== null) summaries.push(summary)
  }
  return summaries
}

/**
 * Collects the repository's run summaries from the local copy and, when it can be read, the Log server, and
 * computes the findings. Throws `FindingsReadError` when the folders cannot be resolved or collecting fails.
 */
export async function readFindings(options: FindingsLiveOptions): Promise<FindingsLive> {
  const { env } = options
  let place: StatsPlace
  try {
    place = await options.place()
  } catch (error) {
    throw new FindingsReadError('place', errorText(error))
  }

  let server: CollectServer | undefined
  let serverNote: string | undefined
  let names: string[] = []
  if (place.server !== undefined) {
    if (place.server.readHeaders === undefined) {
      serverNote = 'logs.readHeaders is not set'
    } else {
      names = variableNames(place.server.readHeaders)
      const unset = names.filter((name) => (env[name] ?? '') === '')
      if (unset.length > 0) {
        serverNote = `the variable ${unset.join(', ')} that holds the read credential is not set`
      } else {
        server = {
          recordsUrl: place.server.recordsUrl,
          headers: resolveLogsHeaderValues(place.server.readHeaders, env) ?? {},
          fetch: options.fetch,
          credentialVariables: names
        }
      }
    }
  }

  let collected: CollectReport
  let summaries: RunSummary[]
  let starts: StartFact[]
  try {
    collected = await collectSummaries({
      folder: place.folder,
      storeDir: place.storeDir,
      ...(server ? { server } : {})
    })
    summaries = await storedSummaries(place.storeDir)
    starts = await createStatisticsStore(place.storeDir).starts()
  } catch (error) {
    throw new FindingsReadError('collect', withoutValues(errorText(error), names, env), place.storeDir)
  }

  const thresholds = thresholdsOf(options.config())
  const result = computeFindings(summaries, options.filter, thresholds, options.recent, starts)
  const sources = sourcesOf(place, collected, serverNote).map((source) =>
    source.why === undefined ? source : { ...source, why: withoutValues(source.why, names, env) }
  )
  const coverage: CoverageReport = {
    sources,
    timeRange: { firstStart: result.coverage.firstStart, lastStart: result.coverage.lastStart },
    filter: options.filter,
    runsRead: result.coverage.runsRead,
    runsKept: result.coverage.runsKept,
    unknown: result.coverage.unknown,
    notRecorded: NOT_RECORDED
  }
  return { result, thresholds, coverage, summaries, place, ...(server ? { server } : {}) }
}
