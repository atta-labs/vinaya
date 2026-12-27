/**
 * `vinaya findings` — prints the findings observed in this repository's run summaries, each with the population its
 * count is judged against, then what was read to find them (`harness/kernel/telemetry/findings.md`).
 *
 * Read only. The summaries are collected, and the findings computed, by `readFindings` in
 * `harness/kernel/telemetry/findings-live.ts`: from the Log's local copy and, when the configuration names a Log
 * server, from that server. This command keeps the flags and the printing. It never runs the forge facts sync and
 * never writes an Issue, a comment, a Log event or a repository file; collecting writes the statistics layer's own
 * summary store, the one file it may write. It never prints the read credential's value. Every finding is observed,
 * never a diagnosis.
 *
 * The folder, the server and the credential come in through `FindingsDeps`, so a fake server and a temporary folder
 * prove every behaviour.
 */

import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import type { Finding, FindingsFilter } from '@harness/kernel/telemetry/findings/findings'
import {
  type CoverageReport,
  type FindingsConfig,
  FindingsReadError,
  readFindings,
  thresholdsOf
} from '@harness/kernel/telemetry/findings-live'
import { resolveStatsPlace, type StatsPlace } from '@harness/kernel/telemetry/statistics-live'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'

export { thresholdsOf }

/** The id and decision of the newest stored council proposal of a finding. */
export type NewestProposal = { id: string; decision: string }

/** Reads the newest stored proposal of each finding, keyed `<kind>\0<key>`, from the runtime folder; the program's entry supplies it. */
export type NewestProposalsReader = (
  runtimeDir: string
) => Map<string, NewestProposal> | Promise<Map<string, NewestProposal>>
export type { CoverageReport, FindingsConfig }

export type FindingsDeps = {
  place: () => Promise<StatsPlace>
  /** The configured `findings` key, or `undefined` when the configuration holds none. */
  config: () => FindingsConfig | undefined
  /** The repository's runtime folder, where council proposals are kept; absent, no proposal is shown. */
  runtimeDir?: () => Promise<string>
  /** Reads the stored proposals; absent, none is shown. */
  newestProposals?: NewestProposalsReader
  env: NodeJS.ProcessEnv
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  stdout: (text: string) => void
  stderr: (text: string) => void
}

const USAGE =
  'usage: vinaya findings [--json] [--all] [--project <name>] [--process-version <version>] [--model <model>] [--host <host>] [--tranche <name>] [--since <date>] [--until <date>]'

type Flags = { json: boolean; all: boolean; filter: FindingsFilter }

/** How many findings the short list prints. */
const SHORT_LIST = 10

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
  let all = false
  const filter: { -readonly [K in keyof FindingsFilter]: FindingsFilter[K] } = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '--json') {
      json = true
      continue
    }
    if (arg === '--all') {
      all = true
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
  return { json, all, filter }
}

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

const rateText = (finding: Finding): string =>
  finding.rate === null ? 'unknown' : `${(finding.rate * 100).toFixed(1)}%`

const tasksText = (finding: Finding): string =>
  `${finding.tasks.length} of ${finding.keptTasks} tasks${finding.runsWithoutTask > 0 ? ` (+${finding.runsWithoutTask} runs with no task)` : ''}`

function quietText({ quiet }: Finding): string {
  const since =
    quiet.since === null
      ? 'quiet since: unknown, no run behind it recorded its start'
      : `quiet since ${quiet.since}: ${quiet.laterRuns} kept runs that could have shown it started after that`
  return `${since}; quiet is not fixed`
}

/** A finding in a few lines, for the short list. */
function renderShort(finding: Finding, proposal: NewestProposal | undefined): string {
  // A task's own rounds are its count, not a share of anything, so only a share of a population is a rate.
  const rate = finding.rate === null ? '' : `; rate ${rateText(finding)} of ${figureText(finding.denominator)}`
  const lines = [
    `${finding.kind}  ${finding.key}`,
    `  ${finding.detail}${rate}`,
    `  ${tasksText(finding)}`,
    `  ${quietText(finding)}`
  ]
  if (proposal !== undefined) lines.push(`  council: ${proposal.id} ${proposal.decision}`)
  return lines.join('\n')
}

/** The short list: the first findings, how many more there are, and the slow tasks as one line. */
function renderShortList(
  findings: readonly Finding[],
  proposalOf: (finding: Finding) => NewestProposal | undefined
): string[] {
  const listed = findings.filter((finding) => finding.kind !== 'task-over-threshold')
  const parts = listed.slice(0, SHORT_LIST).map((finding) => renderShort(finding, proposalOf(finding)))
  const more = listed.length - SHORT_LIST
  if (more > 0) parts.push(`${more} more findings; --all prints every one.`)
  const slow = findings.length - listed.length
  if (slow > 0) parts.push(`Tasks over the round or time threshold: ${slow}; --all lists them.`)
  return parts
}

function renderFinding(finding: Finding, proposal: NewestProposal | undefined): string {
  const lines = [
    `${finding.kind}  ${finding.key}`,
    `  count: ${finding.count}`,
    `  denominator: ${figureText(finding.denominator)} (per ${finding.per}); rate: ${rateText(finding)}${finding.runsOutsideRate > 0 ? `; ${finding.runsOutsideRate} runs outside the rate` : ''}`,
    `  affected: ${finding.runs} runs, ${tasksText(finding)}${finding.tasks.length > 0 ? `: ${finding.tasks.join(', ')}` : ''}`,
    `  cost: ${costText(finding)}`,
    `  seen: ${finding.firstSeen ?? 'unknown'} to ${finding.lastSeen ?? 'unknown'}`,
    `  ${quietText(finding)}`,
    `  threshold: ${finding.threshold === null ? 'none' : `${finding.threshold.name} ${finding.threshold.value}`}`,
    `  observed: ${finding.detail}`
  ]
  if (finding.names !== undefined) lines.push(`  joins: ${finding.names.join(', ')}`)
  if (finding.causes !== undefined) {
    const verified = Object.entries(finding.causes.verified)
      .map(([cause, n]) => `${cause} ${n}`)
      .join(', ')
    lines.push(
      `  cause: reported ${finding.causes.reported}; verified ${verified === '' ? 'none' : verified}; ${finding.causes.unverified} with none`
    )
  }
  if (proposal !== undefined) lines.push(`  council: ${proposal.id} ${proposal.decision}`)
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

/** Runs the command and returns its exit code. */
export async function runFindings(args: readonly string[], deps: FindingsDeps): Promise<number> {
  const flags = parseFlags(args)
  if (typeof flags === 'string') {
    deps.stderr(`vinaya findings: ${flags}\n`)
    return 1
  }

  let live: Awaited<ReturnType<typeof readFindings>>
  try {
    live = await readFindings({
      place: deps.place,
      config: deps.config,
      env: deps.env,
      fetch: deps.fetch,
      filter: flags.filter
    })
  } catch (error) {
    if (!(error instanceof FindingsReadError)) throw error
    deps.stderr(
      error.stage === 'place'
        ? `vinaya findings: this repository's folders could not be resolved — ${error.detail}\n`
        : `vinaya findings: collecting into the statistics store in ${error.storeDir} failed — ${error.detail}\n`
    )
    return 1
  }
  const { result, thresholds, coverage } = live

  // A stored proposal is shown beside its finding and never changes which findings there are.
  let proposals = new Map<string, NewestProposal>()
  if (deps.runtimeDir !== undefined && deps.newestProposals !== undefined) {
    try {
      proposals = await deps.newestProposals(await deps.runtimeDir())
    } catch {
      proposals = new Map()
    }
  }
  const proposalOf = (finding: Finding): NewestProposal | undefined =>
    proposals.get(`${finding.kind}\u0000${finding.key}`)

  if (flags.json) {
    deps.stdout(
      `${JSON.stringify(
        {
          observed: true,
          note: 'Every finding is observed, not a diagnosis.',
          status: result.status,
          thresholds,
          ...(result.status === 'findings'
            ? {
                findings: result.findings.map((finding) => {
                  const newestProposal = proposalOf(finding)
                  return newestProposal === undefined ? finding : { ...finding, newestProposal }
                })
              }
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
    if (flags.all) for (const finding of result.findings) parts.push(renderFinding(finding, proposalOf(finding)))
    else parts.push(...renderShortList(result.findings, proposalOf))
  }
  parts.push(renderCoverage(coverage))
  deps.stdout(`${parts.join('\n\n')}\n`)
  return 0
}

export async function findingsCommand(args: string[], newestProposals?: NewestProposalsReader): Promise<void> {
  process.exitCode = await runFindings(args, {
    ...(newestProposals === undefined ? {} : { newestProposals }),
    place: () => resolveStatsPlace(),
    config: () => configProvider().loadConfig()?.findings,
    runtimeDir: async () => runtimeDirForRepoAsync(await resolveRepo(undefined, { quiet: true })),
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
