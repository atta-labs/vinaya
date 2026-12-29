/**
 * `vinaya findings` — prints the findings observed in this repository's run summaries, each with the population its
 * count is judged against, then what was read to find them (`harness/kernel/telemetry/findings.md`).
 *
 * Its four subcommands (`judge`, `plan`, `dismiss`, `reopen`) record a person's judgement of one finding. The program's
 * entry hands in the function that runs one, so this file reaches no Log writer itself.
 *
 * The listing is read only. The summaries are collected, and the findings computed, by `readFindings` in
 * `harness/kernel/telemetry/findings-live.ts`: from the Log's local copy and, when the configuration names a Log
 * server, from that server. This command keeps the flags and the printing. It never runs the forge facts sync and
 * never writes an Issue, a comment, a Log event or a repository file; collecting writes the statistics layer's own
 * summary store, the one file it may write. It never prints the read credential's value. Every finding is observed,
 * never a diagnosis. Each finding's valid mark, state and history come from `findingStates`, over every recorded run.
 *
 * The folder, the server and the credential come in through `FindingsDeps`, so a fake server and a temporary folder
 * prove every behaviour.
 */

import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import type { Finding, FindingsFilter, FindingsPeriod } from '@harness/kernel/telemetry/findings/findings'
import {
  type CoverageReport,
  type FindingsConfig,
  FindingsReadError,
  readFindings,
  thresholdsOf
} from '@harness/kernel/telemetry/findings-live'
import { type FindingCause, findingCause, findingStatus, statusWords } from '@harness/kernel/telemetry/findings/status'
import { findingStates, type Investigation, type JudgedFinding } from '@harness/kernel/telemetry/findings/state'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import { resolveStatsPlace, type StatsPlace } from '@harness/kernel/telemetry/statistics-live'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'

export { thresholdsOf }

/** The newest council proposal of a finding, from the files and the statistics store. */
export type NewestProposal = {
  id: string
  decision: string
  established: boolean
  cause: string | null
  missingEvidence: string | null
}

/**
 * The newest proposal of each finding, keyed `<kind>\0<key>`, with how many proposals could not be read and every
 * investigation that could, for a finding's history.
 */
export type NewestProposals = Map<string, NewestProposal> & {
  readonly unreadable: number
  readonly investigations?: readonly Investigation[]
}

/** Reads the newest proposals from the runtime folder's files and the statistics store; the program's entry supplies it. */
export type NewestProposalsReader = (runtimeDir: string, storeDir: string) => NewestProposals | Promise<NewestProposals>
export type { CoverageReport, FindingsConfig }

export type FindingsDeps = {
  place: () => Promise<StatsPlace>
  /** The configured `findings` key, or `undefined` when the configuration holds none. */
  config: () => FindingsConfig | undefined
  /** The repository's runtime folder, where council proposals are kept; absent, no proposal is shown and every status is unknown. */
  runtimeDir?: () => Promise<string>
  /** Reads the stored proposals; absent, none is shown and every status is unknown. */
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
const SHORT_LIST = 5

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
  return [part('rounds', finding.cost.rounds), part('stops', finding.cost.stops)].join(', ')
}

const rateText = (finding: Finding): string =>
  finding.rate === null ? 'unknown' : `${(finding.rate * 100).toFixed(1)}%`

const tasksText = (finding: Finding): string =>
  `${finding.tasks.length} of ${finding.keptTasks} tasks${finding.runsWithoutTask > 0 ? ` (+${finding.runsWithoutTask} runs with no task)` : ''}`

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

function quietText({ quiet, loss }: Finding): string {
  const unrecorded = loss === undefined ? 'no run behind it recorded its start' : 'no time it was seen is recorded'
  const since =
    quiet.since === null
      ? `quiet since: unknown, ${unrecorded}`
      : `quiet since ${quiet.since}: ${quiet.laterRuns} kept runs that could have shown it started after that`
  return `${since}; quiet is not fixed`
}

/** The minutes of a lost-time finding; `null` for a finding that measures no time. */
function minutesText(finding: Finding): string | null {
  if (finding.loss === undefined) return null
  if (finding.cost.minutes.known) return `${counted(Math.round(finding.cost.minutes.value), 'minute')} lost`
  const { knownMinutes, missingTimes } = finding.loss
  const measured = knownMinutes > 0 ? ` (${Math.round(knownMinutes)} minutes measured)` : ''
  return `minutes lost unknown for ${missingTimes} of ${counted(finding.count, 'occurrence')}${measured}`
}

/** Keep each telemetry value on its report line and make terminal controls visible. */
function terminalText(text: string): string {
  return text.replace(/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character === '\\' ? '\\\\' : `\\u{${character.codePointAt(0)?.toString(16)}}`
  )
}

/** What is printed beside a finding, from the stored proposals and judgements. */
type Stored = {
  proposal: NewestProposal | undefined
  status: string
  cause: FindingCause
  judged: JudgedFinding | undefined
}

/** Said when the judgements cannot be read: an unread mark is never shown as none, nor a state as open. */
const UNREAD_STATE = 'unknown: the stored judgements could not be read'

const validWords = (judged: JudgedFinding | undefined): string =>
  judged === undefined ? 'unknown' : (judged.valid ?? 'not judged')

const stateWords = (judged: JudgedFinding | undefined): string => judged?.state.words ?? UNREAD_STATE

/** A finding line, including the stable key used by council, with its cause on the line under it. */
function renderShort(finding: Finding, { proposal, status, cause, judged }: Stored): string {
  const tasks = finding.tasks.length + finding.runsWithoutTask
  const council = proposal === undefined ? '' : ` · council: ${proposal.id} ${proposal.decision}`
  const minutes = minutesText(finding)
  const lost = minutes === null ? '' : ` · ${minutes}`
  const line = `${finding.detail} [${finding.key}]${lost} · ${counted(finding.count, 'time')} · ${counted(tasks, 'task')} · last seen ${finding.lastSeen?.slice(0, 10) ?? 'unknown'} · status: ${status}${council}`
  return [line, `  ${cause.line}`, `  valid: ${validWords(judged)} · state: ${stateWords(judged)}`]
    .map(terminalText)
    .join('\n')
}

function renderFinding(finding: Finding, { proposal, status, cause, judged }: Stored): string {
  const lines = [
    `${finding.kind}  ${finding.key}`,
    `  ${cause.line}`,
    `  status: ${status}`,
    `  valid: ${validWords(judged)}`,
    `  state: ${stateWords(judged)}`,
    `  count: ${finding.count}`,
    `  denominator: ${figureText(finding.denominator)} (per ${finding.per}); rate: ${rateText(finding)}${finding.runsOutsideRate > 0 ? `; ${finding.runsOutsideRate} runs outside the rate` : ''}`,
    `  affected: ${finding.runs} runs, ${tasksText(finding)}${finding.tasks.length > 0 ? `: ${finding.tasks.join(', ')}` : ''}`,
    `  cost: ${costText(finding)}`,
    ...(finding.loss === undefined ? [] : [`  ${minutesText(finding)}`]),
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
  return lines.map(terminalText).join('\n')
}

function renderPeriod(period: FindingsPeriod): string {
  if (period.mode === 'all') return 'Period: all runs.'
  const label = period.mode === 'latest-seven-days' ? 'seven days ending at the newest run start' : 'requested dates'
  return `Period: ${label} (${period.from ?? 'no start bound'} to ${period.to ?? 'no end bound'}). Unknown start time excluded ${counted(period.unknownStartExcluded, 'run')}.`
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
      filter: flags.filter,
      recent: !flags.all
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
  // `null` when the proposals could not be read: then no finding is said to have none.
  let proposals: NewestProposals | null = null
  if (deps.runtimeDir !== undefined && deps.newestProposals !== undefined) {
    try {
      proposals = await deps.newestProposals(await deps.runtimeDir(), live.place.storeDir)
    } catch {
      proposals = null
    }
  }
  const proposalOf = (finding: Finding): NewestProposal | undefined =>
    proposals?.get(`${finding.kind}\u0000${finding.key}`)
  const statusOf = (finding: Finding): string =>
    statusWords(proposals === null ? null : findingStatus(proposalOf(finding)))
  const causeOf = (finding: Finding): FindingCause => findingCause(proposalOf(finding), proposals?.unreadable === 0)

  // Told from every recorded run, whatever the filters and the period kept. Computed here and never stored.
  let judged: Map<string, JudgedFinding> | null = null
  try {
    const store = createStatisticsStore(live.place.storeDir)
    judged = findingStates({
      findings: result.findings,
      summaries: live.summaries,
      starts: await store.starts(),
      records: await store.findingRecords(),
      investigations: proposals?.investigations ?? [],
      thresholds
    })
  } catch {
    judged = null
  }

  if (flags.json) {
    deps.stdout(
      `${JSON.stringify(
        {
          observed: true,
          note: 'Every finding is observed, not a diagnosis.',
          status: result.status,
          thresholds,
          ...(result.status === 'not-enough-data' ? { runsKept: result.runsKept, minRuns: result.minRuns } : {}),
          period: result.period,
          security: result.security,
          refusals: result.refusals,
          findings: result.findings.map((finding) => {
            const own = judged?.get(finding.key)
            const shown = {
              ...finding,
              status: statusOf(finding),
              cause: causeOf(finding),
              valid: own === undefined ? 'unknown' : own.valid,
              state: own?.state ?? { name: 'unknown', words: UNREAD_STATE },
              linkedTasks: own?.linkedTasks ?? null,
              history: own?.history ?? null,
              // A history without every stored proposal may lack an investigation, and says so.
              investigationsRead: proposals?.unreadable === 0
            }
            const newest = proposalOf(finding)
            if (newest === undefined) return shown
            return { ...shown, newestProposal: { id: newest.id, decision: newest.decision } }
          }),
          coverage
        },
        null,
        2
      )}\n`
    )
    return 0
  }

  const damage = result.findings.filter((finding) => finding.kind === 'severe-run')
  const problems = result.findings.filter((finding) => finding.kind !== 'severe-run')
  const parts = [damage.length === 0 ? 'Damage after merge: none recorded.' : 'Damage after merge']
  const render = (finding: Finding) =>
    (flags.all ? renderFinding : renderShort)(finding, {
      proposal: proposalOf(finding),
      status: statusOf(finding),
      cause: causeOf(finding),
      judged: judged?.get(finding.key)
    })
  parts.push(...damage.map(render), renderPeriod(result.period), 'Every finding is observed, not a diagnosis.')
  if (result.status === 'not-enough-data') {
    parts.push(`Not enough data: ${result.runsKept} runs kept, at least ${result.minRuns} needed for recurring counts.`)
  } else if (result.findings.length === 0) parts.push('No finding crossed its threshold.')
  // The short list holds losses of time only; every other finding is counted for the full list.
  const listed = flags.all ? problems : problems.filter((finding) => finding.loss !== undefined).slice(0, SHORT_LIST)
  if (!flags.all && listed.length === 0) parts.push('No lost time found.')
  parts.push(...listed.map(render))
  parts.push(
    `Security review stopped ${counted(result.security.stoppedTasks, 'task')}. The last security verdict approved in ${result.security.lastApprovedTasks} of them.`,
    `Immediate agent refusals: ${result.refusals.count} in ${counted(result.refusals.tasks, 'task')}.`
  )
  if (!flags.all) {
    const more = problems.length - listed.length
    parts.push(`${more} more ${more === 1 ? 'finding' : 'findings'}. --all prints every one.`)
  }
  parts.push(renderCoverage(coverage))
  deps.stdout(`${parts.join('\n\n')}\n`)
  return 0
}

/** Runs one judgement subcommand against this repository and sets the exit code. */
export type JudgeRunner = (subcommand: 'judge' | 'plan' | 'dismiss' | 'reopen', args: string[]) => Promise<void>

export const findingsJudgeCommand = (args: string[], run: JudgeRunner): Promise<void> => run('judge', args)
export const findingsPlanCommand = (args: string[], run: JudgeRunner): Promise<void> => run('plan', args)
export const findingsDismissCommand = (args: string[], run: JudgeRunner): Promise<void> => run('dismiss', args)
export const findingsReopenCommand = (args: string[], run: JudgeRunner): Promise<void> => run('reopen', args)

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
