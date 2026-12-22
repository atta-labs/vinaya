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
import type { SurfaceExemption } from '@harness/workflow/tools/pr-report/surface-exemption'
import { listProposalIds, proposalStatus, readProposal } from '@harness/workflow/tools/council/store'

export { thresholdsOf }

/** `findings` reads the stored council proposals directly until one council chokepoint exists in `apps/cli/src/lib`. */
export const SURFACE_EXEMPTIONS: Record<string, SurfaceExemption> = {
  findings: { date: '2026-12-23', callsToday: 3, retiresVia: 'one council chokepoint in apps/cli/src/lib' }
}

/** The id and decision of the newest stored council proposal of a finding. */
export type NewestProposal = { id: string; decision: string }

/** The newest stored proposal of each finding, by kind and key; a proposal that cannot be read is left out. */
function newestProposals(runtimeDir: string): Map<string, NewestProposal> {
  const newest = new Map<string, NewestProposal>()
  for (const id of listProposalIds(runtimeDir)) {
    try {
      const proposal = readProposal(runtimeDir, id)
      // Ids sort by time, oldest first, so a later id replaces an earlier one.
      newest.set(`${proposal.finding.kind}\u0000${proposal.finding.key}`, { id, decision: proposalStatus(proposal) })
    } catch {
      // A damaged file is not a proposal of any finding.
    }
  }
  return newest
}
export type { CoverageReport, FindingsConfig }

export type FindingsDeps = {
  place: () => Promise<StatsPlace>
  /** The configured `findings` key, or `undefined` when the configuration holds none. */
  config: () => FindingsConfig | undefined
  /** The repository's runtime folder, where council proposals are kept; absent, no proposal is shown. */
  runtimeDir?: () => Promise<string>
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

function renderFinding(finding: Finding, proposal: NewestProposal | undefined): string {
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
  if (deps.runtimeDir !== undefined) {
    try {
      proposals = newestProposals(await deps.runtimeDir())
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
    for (const finding of result.findings) parts.push(renderFinding(finding, proposalOf(finding)))
  }
  parts.push(renderCoverage(coverage))
  deps.stdout(`${parts.join('\n\n')}\n`)
  return 0
}

export async function findingsCommand(args: string[]): Promise<void> {
  process.exitCode = await runFindings(args, {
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
