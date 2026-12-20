/**
 * `vinaya findings` — prints the findings observed in this repository's run summaries, each with the population its
 * count is judged against, then what was read to find them (`harness/kernel/telemetry/findings.md`).
 *
 * Read only. The summaries are collected through the statistics layer from the Log's local copy and, when the
 * configuration names a Log server, from that server. The command never runs the forge facts sync and never writes an
 * Issue, a comment, a Log event or a repository file; collecting writes the statistics layer's own summary store, the
 * one file it may write. Every finding is observed, never a diagnosis.
 *
 * The folder, the server and the credential come in through `FindingsDeps`, so a fake server and a temporary folder
 * prove every behaviour.
 */

import { resolveLogsHeaderValues } from '@harness/kernel/config/schema/config-schema.js'
import {
  DEFAULT_THRESHOLDS,
  type Finding,
  type FindingsFilter,
  type FindingsResult,
  type FindingsThresholds,
  computeFindings
} from '@harness/kernel/telemetry/findings/findings'
import { type CollectReport, collectSummaries } from '@harness/kernel/telemetry/statistics/collect'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import { resolveStatsPlace, type StatsPlace } from '@harness/kernel/telemetry/statistics-live'
import { configProvider } from '@harness/kernel/config/loader/config-provider.js'

/** The `findings` configuration key as the schema parses it; each field is a positive number when present. */
export type FindingsConfig = { minRuns?: number; count?: number; rounds?: number; minutes?: number }

export type FindingsDeps = {
  place: () => Promise<StatsPlace>
  /** The configured `findings` key, or `undefined` when the configuration holds none. */
  config: () => FindingsConfig | undefined
  env: NodeJS.ProcessEnv
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  stdout: (text: string) => void
  stderr: (text: string) => void
}

const USAGE =
  'usage: vinaya findings [--json] [--project <name>] [--process-version <version>] [--model <model>] [--host <host>] [--tranche <name>] [--since <date>] [--until <date>]'

type Flags = { json: boolean; filter: FindingsFilter }

const VALUE_FLAGS: Record<string, keyof FindingsFilter> = {
  '--project': 'project',
  '--process-version': 'processVersion',
  '--model': 'model',
  '--host': 'host',
  '--tranche': 'tranche',
  '--since': 'from',
  '--until': 'to'
}

/** A date alone names the whole day: `--until 2026-12-16` keeps runs started that day. */
function instantOf(flag: string, text: string): string | { error: string } {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(text)
  const iso = dateOnly ? (flag === '--until' ? `${text}T23:59:59.999Z` : `${text}T00:00:00.000Z`) : text
  return Number.isNaN(Date.parse(iso)) ? { error: `${flag} ${JSON.stringify(text)} is not a date` } : iso
}

function parseFlags(args: readonly string[]): Flags | string {
  let json = false
  const filter: { -readonly [K in keyof FindingsFilter]: FindingsFilter[K] } = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '--json') {
      json = true
      continue
    }
    const key = VALUE_FLAGS[arg]
    if (key === undefined) return `unknown argument ${JSON.stringify(arg)}; ${USAGE}`
    const value = args[i + 1]
    if (value === undefined || value.startsWith('--')) return `${arg} needs a value; ${USAGE}`
    i++
    if (key === 'from' || key === 'to') {
      const instant = instantOf(arg, value)
      if (typeof instant !== 'string') return `${instant.error}; ${USAGE}`
      filter[key] = instant
    } else filter[key] = value
  }
  return { json, filter }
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

export type SourceReport = {
  readonly source: string
  readonly state: 'read' | 'not-read'
  /** Why a source was not read; absent when it was. */
  readonly why?: string
}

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

const NOT_RECORDED =
  'Anything the Log never recorded is not counted: a refusal that wrote no Log event is absent here, not zero.'

const figureText = (figure: Finding['denominator']): string =>
  figure.known ? String(figure.value) : `unknown (${figure.reason})`

const costText = (finding: Finding): string => {
  const part = (name: string, figure: Finding['cost']['rounds']): string => `${name} ${figureText(figure)}`
  return [
    part('rounds', finding.cost.rounds),
    part('stops', finding.cost.stops),
    part('minutes', finding.cost.minutes)
  ].join(', ')
}

function renderFinding(finding: Finding): string {
  const rate = finding.rate === null ? 'unknown' : `${(finding.rate * 100).toFixed(1)}%`
  const lines = [
    `${finding.kind}  ${finding.key}`,
    `  count: ${finding.count}`,
    `  denominator: ${figureText(finding.denominator)} (per ${finding.per}); rate: ${rate}${finding.runsOutsideRate > 0 ? `; ${finding.runsOutsideRate} runs outside the rate` : ''}`,
    `  affected: ${finding.runs} runs, ${finding.tasks.length} tasks${finding.runsWithoutTask > 0 ? ` (+${finding.runsWithoutTask} runs with no task)` : ''}${finding.tasks.length > 0 ? `: ${finding.tasks.join(', ')}` : ''}`,
    `  cost: ${costText(finding)}`,
    `  seen: ${finding.firstSeen ?? 'unknown'} to ${finding.lastSeen ?? 'unknown'}`,
    `  threshold: ${finding.threshold === null ? 'none' : `${finding.threshold.name} ${finding.threshold.value}`}`,
    `  observed: ${finding.detail}`
  ]
  if (finding.causes !== undefined) {
    const verified = Object.entries(finding.causes.verified)
      .map(([cause, n]) => `${cause} ${n}`)
      .join(', ')
    lines.push(
      `  cause: reported ${finding.causes.reported}; verified ${verified === '' ? 'none' : verified}; ${finding.causes.unverified} with none`
    )
  }
  lines.push(`  runs: ${finding.runIds.join(', ')}`)
  return lines.join('\n')
}

function renderCoverage(coverage: CoverageReport): string {
  const lines = ['Coverage']
  for (const source of coverage.sources)
    lines.push(`  source: ${source.source} — ${source.state === 'read' ? 'read' : `not read: ${source.why}`}`)
  lines.push(
    `  time range: ${coverage.timeRange.firstStart ?? 'unknown'} to ${coverage.timeRange.lastStart ?? 'unknown'}`
  )
  lines.push(`  runs: ${coverage.runsRead} read, ${coverage.runsKept} kept by the filters`)
  const missing = Object.entries(coverage.unknown).filter(([, n]) => n > 0)
  for (const [field, n] of missing) lines.push(`  unknown: ${field} missing in ${n} kept runs`)
  lines.push(`  ${coverage.notRecorded}`)
  return lines.join('\n')
}

function sourcesOf(place: StatsPlace, collected: CollectReport, serverNote: string | undefined): SourceReport[] {
  const sources: SourceReport[] = [{ source: `local copy ${place.folder}`, state: 'read' }]
  if (place.server === undefined) return sources
  const label = `log server ${place.server.recordsUrl}`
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

/** Runs the command and returns its exit code. */
export async function runFindings(args: readonly string[], deps: FindingsDeps): Promise<number> {
  const flags = parseFlags(args)
  if (typeof flags === 'string') {
    deps.stderr(`vinaya findings: ${flags}\n`)
    return 1
  }

  let place: StatsPlace
  try {
    place = await deps.place()
  } catch (error) {
    deps.stderr(`vinaya findings: this repository's folders could not be resolved — ${errorText(error)}\n`)
    return 1
  }

  let server: Parameters<typeof collectSummaries>[0]['server']
  let serverNote: string | undefined
  if (place.server !== undefined) {
    if (place.server.readHeaders === undefined) {
      serverNote = 'logs.readHeaders is not set'
    } else {
      const names = variableNames(place.server.readHeaders)
      const unset = names.filter((name) => (deps.env[name] ?? '') === '')
      if (unset.length > 0) {
        serverNote = `the variable ${unset.join(', ')} that holds the read credential is not set`
      } else {
        server = {
          recordsUrl: place.server.recordsUrl,
          headers: resolveLogsHeaderValues(place.server.readHeaders, deps.env) ?? {},
          fetch: deps.fetch,
          credentialVariables: names
        }
      }
    }
  }

  let collected: CollectReport
  let summaries: RunSummary[]
  try {
    collected = await collectSummaries({
      folder: place.folder,
      storeDir: place.storeDir,
      ...(server ? { server } : {})
    })
    summaries = await storedSummaries(place.storeDir)
  } catch (error) {
    deps.stderr(
      `vinaya findings: collecting into the statistics store in ${place.storeDir} failed — ${errorText(error)}\n`
    )
    return 1
  }

  const thresholds = thresholdsOf(deps.config())
  const result: FindingsResult = computeFindings(summaries, flags.filter, thresholds)
  const coverage: CoverageReport = {
    sources: sourcesOf(place, collected, serverNote),
    timeRange: { firstStart: result.coverage.firstStart, lastStart: result.coverage.lastStart },
    filter: flags.filter,
    runsRead: result.coverage.runsRead,
    runsKept: result.coverage.runsKept,
    unknown: result.coverage.unknown,
    notRecorded: NOT_RECORDED
  }

  if (flags.json) {
    deps.stdout(
      `${JSON.stringify(
        {
          observed: true,
          note: 'Every finding is observed, not a diagnosis.',
          status: result.status,
          thresholds,
          ...(result.status === 'findings'
            ? { findings: result.findings }
            : { findings: [], runsKept: result.runsKept, minRuns: result.minRuns }),
          coverage
        },
        null,
        2
      )}\n`
    )
    return 0
  }

  const parts: string[] = ['Every finding is observed, not a diagnosis.']
  if (result.status === 'not-enough-data')
    parts.push(`Not enough data: ${result.runsKept} runs kept, at least ${result.minRuns} needed.`)
  else if (result.findings.length === 0) parts.push('No finding crossed its threshold.')
  else {
    parts.push(`${result.findings.length} findings.`)
    for (const finding of result.findings) parts.push(renderFinding(finding))
  }
  parts.push(renderCoverage(coverage))
  deps.stdout(`${parts.join('\n\n')}\n`)
  return 0
}

export async function findingsCommand(args: string[]): Promise<void> {
  process.exitCode = await runFindings(args, {
    place: () => resolveStatsPlace(),
    config: () => configProvider().loadConfig()?.findings,
    env: process.env,
    fetch: (input, init) => fetch(input, init),
    stdout: (text) => {
      process.stdout.write(text)
    },
    stderr: (text) => {
      process.stderr.write(text)
    }
  })
}
