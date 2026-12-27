/**
 * `vinaya council` — investigates a finding, lists the stored proposals, shows one, and records a decision on one
 * (`harness/processes/vinaya-strict/tools/council/council.md`).
 *
 * `investigate` reads the findings of this repository through `readFindings` (the same read `vinaya findings`
 * makes), starts one fresh read-only agent session on the finding with the Log records of its newest runs, and
 * prints the proposal the investigation stored. `list` and `show` read the stored proposals. `decide` adds one
 * decision to one proposal. None of them changes code, writes an Issue or a Log event, or starts a run; an
 * investigation writes its proposal, and a decision rewrites its proposal, in the repository's runtime folder.
 * Nothing here prints the Log server's read credential.
 *
 * The investigation is also handed the refusal messages and the words of stops and returned rounds kept on this
 * machine, the runs' process versions and the commits since the finding's newest run. None of those words is printed.
 *
 * `next` chooses the finding itself, when the setting `council.automatic` turns it on and an investigation is due,
 * and records each start beside the proposals.
 *
 * The folders, the server, the session, the clock, the Git user name, the commit and the history come in through
 * `CouncilDeps`, so a fake session and temporary folders prove every behaviour without starting an agent.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import { runtimeDirForRepoAsync, repoRootSync } from '@harness/kernel/run-paths.js'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import type { Finding } from '@harness/kernel/telemetry/findings/findings'
import { type FindingsConfig, FindingsReadError, readFindings } from '@harness/kernel/telemetry/findings-live'
import { readRunRecords } from '@harness/kernel/telemetry/statistics/collect'
import { resolveStatsPlace, type StatsPlace } from '@harness/kernel/telemetry/statistics-live'
import type { RefusalReceipt } from '../executing/developer/developer-turn-result'
import { readRefusalReceipts, refusalLedgerPath } from '../executing/actions'
import { readRunWords } from '../executing/run-words'
import {
  describeHostPause,
  type HostPause,
  hostPauseFolder,
  readHostPause
} from '../loops/dev-review/run-control/host-pause'
import { readProcessStart } from '../loops/dev-review/run-control/process-start'
import { chooseFinding } from '../tools/council/next'
import { loadTrustAnchorConfigStrict } from './config/compose'
import { type CommitHistory, MAX_COMMITS } from '../tools/council/handed'
import {
  type InvestigationAgent,
  type InvestigationLauncher,
  type NoProposalReason,
  type RunBehind,
  engineInvestigationLauncher,
  investigateFinding
} from '../tools/council/investigate'
import {
  DECISIONS,
  type DecisionKind,
  decideProposal,
  findingId,
  listProposalIds,
  type LockProcesses,
  newestProposalTimes,
  type Proposal,
  proposalStatus,
  readProposal,
  readStarts,
  recordStart,
  recordStartOutcome,
  takeStartLock
} from '../tools/council/store'

/** How many runs one investigation reads when `council.maxRuns` is not set. */
export const DEFAULT_MAX_RUNS = 20
/** The time one investigation session may take: thirty minutes, after which it is stopped and no proposal is stored (reason `timed_out`). */
export const INVESTIGATION_TIMEOUT_MS = 30 * 60 * 1000

/** The configuration keys the command reads. */
export type CouncilConfig = {
  findings?: FindingsConfig
  council?: {
    maxRuns?: number
    automatic?: { agent: AgentFlag; model: string; merges: number; minutes: number; perDay: number }
  }
  dispatch?: { agent?: 'claude' | 'codex' }
}

export type CouncilDeps = {
  place: () => Promise<StatsPlace>
  /** The repository's runtime folder, where proposals are kept. */
  runtimeDir: () => Promise<string>
  config: () => CouncilConfig | undefined
  /** The default branch's configuration, `null` when it has none; throws when it cannot be read. `next` alone asks. */
  trustedConfig: () => CouncilConfig | null
  /** The pause of this computer, found beside the repository's runtime folder. */
  pause: (runtimeDir: string) => HostPause | null
  /** This process as the lock of `next` names it, and whether another one still runs. */
  processes: LockProcesses
  env: NodeJS.ProcessEnv
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  /** The full commit id the investigation reads the repository at. */
  commit: (repoRoot: string) => string
  /** The first-parent history of `commit` since `since`, newest first; throws when Git cannot read it. */
  commits: (repoRoot: string, since: string, commit: string) => CommitHistory
  /** The repository's Git user name, or `undefined` when none is set. */
  gitUserName: (repoRoot: string) => string | undefined
  now: () => Date
  /** Reads one run's records; absent, the local copy and the Log server are read. A test stands in for both. */
  readRecords?: (runId: string) => Promise<readonly OtelRecord[]> | readonly OtelRecord[]
  /** The session launcher; the real one when absent. */
  launcher?: InvestigationLauncher
  timeoutMs?: number
  stdout: (text: string) => void
  stderr: (text: string) => void
}

const USAGE = {
  investigate: 'usage: vinaya council investigate <finding key> [--agent <claude|codex>] [--model <model>]',
  list: 'usage: vinaya council list',
  show: 'usage: vinaya council show <proposal>',
  decide: 'usage: vinaya council decide <proposal> --accept|--dismiss --reason <text>',
  next: 'usage: vinaya council next'
} as const

const AGENT_FLAGS = ['claude', 'codex'] as const
type AgentFlag = (typeof AGENT_FLAGS)[number]
const AGENT_OF: Record<AgentFlag, InvestigationAgent> = { claude: 'claude-code', codex: 'codex' }

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The text with every value of the variables the read headers reference replaced by the variable's name. */
function withoutCredential(text: string, place: StatsPlace | undefined, env: NodeJS.ProcessEnv): string {
  let clean = text
  for (const value of Object.values(place?.server?.readHeaders ?? {}))
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      const name = match[1] as string
      const secret = env[name] ?? ''
      if (secret !== '') clean = clean.split(secret).join(`$${name}`)
    }
  return clean
}

// ── Printing ────────────────────────────────────────────────────────────────

function citationText(citation: Proposal['citations'][number]): string {
  const where =
    citation.kind === 'record'
      ? `record ${citation.recordId ?? 'unknown'} of run ${citation.runId ?? 'unknown'}`
      : `code ${citation.path ?? 'unknown'}:${citation.lineStart ?? '?'}-${citation.lineEnd ?? '?'}`
  return `  - ${where}: ${citation.shows}`
}

function decisionText(proposal: Proposal): string {
  const last = proposal.decisions.at(-1)
  return last === undefined ? 'open' : `${last.decision} by ${last.name} on ${last.date}: ${last.reason}`
}

/** One proposal, whole. */
export function renderProposal(proposal: Proposal): string {
  const finding = proposal.finding
  const read = proposal.runs.read
  const lines = [
    `Proposal ${proposal.id}`,
    `Finding: ${finding.kind}  ${finding.key}`,
    `  count: ${finding.count}; ${finding.detail}`,
    `Runs read: ${read.length} of ${proposal.runs.behind} behind the finding${
      proposal.runs.unreadable.length > 0 ? `; could not be read: ${proposal.runs.unreadable.join(', ')}` : ''
    }`,
    ...read.map((r) => `  - ${r.runId} (${r.records} records, started ${r.startedAt ?? 'unknown'})`),
    proposal.established ? `Cause: ${proposal.cause}` : 'Cause: not established',
    ...(proposal.established ? [] : [`Evidence missing: ${proposal.missingEvidence ?? 'not stated'}`]),
    `Citations: ${proposal.citations.length === 0 ? 'none' : ''}`.trimEnd(),
    ...proposal.citations.map(citationText),
    `Against: ${proposal.against.length === 0 ? 'nothing stated' : ''}`.trimEnd(),
    ...proposal.against.map((a) => `  - ${a}`)
  ]
  if (proposal.established) {
    lines.push(
      `Kind: ${proposal.kind}`,
      `Change: ${proposal.change?.type}: ${proposal.change?.description}`,
      `Expected effect: ${proposal.expectedEffect}`
    )
  }
  lines.push(
    `Agent: ${proposal.agent}${proposal.model === null ? '' : ` (${proposal.model})`}; commit ${proposal.commit}; ${proposal.date}`,
    `Decision: ${decisionText(proposal)}`
  )
  if (proposal.decisions.length > 1) {
    lines.push('Earlier decisions:')
    for (const d of proposal.decisions.slice(0, -1))
      lines.push(`  - ${d.decision} by ${d.name} on ${d.date}: ${d.reason}`)
  }
  return `${lines.join('\n')}\n`
}

function noProposalText(reason: NoProposalReason, detail: string): string {
  return `No proposal was stored (${reason}): ${detail}\n`
}

// ── Flags ───────────────────────────────────────────────────────────────────

type Parsed<T> = T | { error: string }
const isError = <T extends object>(value: Parsed<T>): value is { error: string } => 'error' in value

function parseInvestigate(args: readonly string[]): Parsed<{ key: string; agent?: AgentFlag; model?: string }> {
  let key: string | undefined
  let agent: AgentFlag | undefined
  let model: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '--agent' || arg === '--model') {
      const value = args[i + 1]
      if (value === undefined || value.startsWith('--')) return { error: `${arg} needs a value; ${USAGE.investigate}` }
      i++
      if (arg === '--model') model = value
      else if ((AGENT_FLAGS as readonly string[]).includes(value)) agent = value as AgentFlag
      else return { error: `--agent ${JSON.stringify(value)} is not one of ${AGENT_FLAGS.join(', ')}` }
    } else if (arg.startsWith('--')) {
      return { error: `unknown argument ${JSON.stringify(arg)}; ${USAGE.investigate}` }
    } else if (key === undefined) key = arg
    else return { error: `unexpected argument ${JSON.stringify(arg)}; ${USAGE.investigate}` }
  }
  if (key === undefined) return { error: `a finding key is needed; ${USAGE.investigate}` }
  return { key, ...(agent === undefined ? {} : { agent }), ...(model === undefined ? {} : { model }) }
}

function parseDecide(args: readonly string[]): Parsed<{ id: string; decision: DecisionKind; reason: string }> {
  let id: string | undefined
  let accept = false
  let dismiss = false
  let reason: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '--accept') accept = true
    else if (arg === '--dismiss') dismiss = true
    else if (arg === '--reason') {
      const value = args[i + 1]
      if (value === undefined) return { error: `--reason needs a value; ${USAGE.decide}` }
      reason = value
      i++
    } else if (arg.startsWith('--')) return { error: `unknown argument ${JSON.stringify(arg)}; ${USAGE.decide}` }
    else if (id === undefined) id = arg
    else return { error: `unexpected argument ${JSON.stringify(arg)}; ${USAGE.decide}` }
  }
  if (id === undefined) return { error: `a proposal id is needed; ${USAGE.decide}` }
  if (accept === dismiss) return { error: `give exactly one of --accept and --dismiss; ${USAGE.decide}` }
  if (reason === undefined || reason.trim() === '') return { error: `--reason <text> is needed; ${USAGE.decide}` }
  return { id, decision: accept ? DECISIONS[0] : DECISIONS[1], reason: reason.trim() }
}

// ── Commands ────────────────────────────────────────────────────────────────

async function investigate(args: readonly string[], deps: CouncilDeps): Promise<number> {
  const flags = parseInvestigate(args)
  if (isError(flags)) {
    deps.stderr(`vinaya council: ${flags.error}\n`)
    return 1
  }
  const config = deps.config()

  let live: Awaited<ReturnType<typeof readFindings>>
  try {
    live = await readFindings({
      place: deps.place,
      config: () => config?.findings,
      env: deps.env,
      fetch: deps.fetch,
      filter: {}
    })
  } catch (error) {
    if (!(error instanceof FindingsReadError)) throw error
    deps.stderr(`vinaya council: the findings could not be read — ${error.detail}\n`)
    return 1
  }
  const found: Finding | undefined =
    live.result.status === 'findings' ? live.result.findings.find((f) => f.key === flags.key) : undefined
  if (found === undefined) {
    deps.stderr(
      `vinaya council: no finding is observed under the key ${JSON.stringify(flags.key)}; run \`vinaya findings\` to see the keys. No session was started.\n`
    )
    return 1
  }

  const prepared = await prepareSession(live, deps)
  if (prepared === null) return 1
  const agentFlag: AgentFlag = flags.agent ?? config?.dispatch?.agent ?? 'claude'
  const outcome = await runSession(found, live, prepared, config, deps, {
    agent: AGENT_OF[agentFlag],
    ...(flags.model === undefined ? {} : { model: flags.model })
  })
  return report(outcome, live, deps)
}

type Live = Awaited<ReturnType<typeof readFindings>>
type Prepared = { repoRoot: string; runtimeDir: string; commit: string }

/** The folders and the commit a session needs; `null`, with a message, when they cannot be had. */
async function prepareSession(live: Live, deps: CouncilDeps): Promise<Prepared | null> {
  const repoRoot = live.place.repoRoot ?? process.cwd()
  try {
    return { repoRoot, runtimeDir: await deps.runtimeDir(), commit: deps.commit(repoRoot) }
  } catch (error) {
    deps.stderr(`vinaya council: ${withoutCredential(errorText(error), live.place, deps.env)}\n`)
    return null
  }
}

/** Says that the investigation started, then runs its one session. */
function runSession(
  found: Finding,
  live: Live,
  { repoRoot, runtimeDir, commit }: Prepared,
  config: CouncilConfig | undefined,
  deps: CouncilDeps,
  chosen: { agent: InvestigationAgent; model?: string }
): ReturnType<typeof investigateFinding> {
  const runLimit = config?.council?.maxRuns ?? DEFAULT_MAX_RUNS
  const kept = new Map<string, RunBehind>()
  for (const summary of live.summaries) {
    if (!summary.runId.known) continue
    kept.set(summary.runId.value, {
      runId: summary.runId.value,
      startedAt: summary.startedAt.known ? summary.startedAt.value : null,
      processVersion: summary.processVersion.known ? summary.processVersion.value : null
    })
  }
  deps.stdout(
    `Investigating ${found.kind} ${found.key} with ${chosen.agent}${chosen.model === undefined ? '' : ` (${chosen.model})`}: reading up to ${runLimit} runs; this can take minutes.\n`
  )
  return investigateFinding(
    {
      finding: found,
      // The findings are computed over every run, whichever of them made this one due.
      coverage: live.result.coverage,
      runs: found.runIds.map((runId) => kept.get(runId) ?? { runId, startedAt: null, processVersion: null }),
      keptRuns: [...kept.values()],
      readRefusals: () => keptRefusals(runtimeDir),
      readWords: () => readRunWords(runtimeDir),
      readCommits: (since, at) => deps.commits(repoRoot, since, at),
      readRun: (runId) =>
        deps.readRecords !== undefined
          ? deps.readRecords(runId)
          : readRunRecords(
              { folder: live.place.folder, ...(live.server === undefined ? {} : { server: live.server }) },
              runId
            ),
      repoRoot,
      commit,
      runtimeDir,
      agent: chosen.agent,
      ...(chosen.model === undefined ? {} : { model: chosen.model }),
      runLimit,
      timeoutMs: deps.timeoutMs ?? INVESTIGATION_TIMEOUT_MS,
      now: deps.now
    },
    deps.launcher ?? engineInvestigationLauncher
  )
}

/** Prints what an investigation came to and returns the exit code. */
function report(outcome: Awaited<ReturnType<typeof investigateFinding>>, live: Live, deps: CouncilDeps): number {
  if (outcome.kind === 'none') {
    deps.stderr(withoutCredential(noProposalText(outcome.reason, outcome.detail), live.place, deps.env))
    return 1
  }
  deps.stdout(renderProposal(outcome.proposal))
  return 0
}

// ── The automatic command ───────────────────────────────────────────────────

/** The setting `council.automatic`, as the default branch's configuration holds it. */
type Automatic = NonNullable<NonNullable<CouncilConfig['council']>['automatic']>

/**
 * `vinaya council next`. The cheap questions come first (the setting, the pause, the daily limit, the lock), because
 * reading the records takes minutes and a run may call this each time it stops. The lock is held from before that read
 * until the investigation ends.
 */
async function next(args: readonly string[], deps: CouncilDeps): Promise<number> {
  if (args.length > 0) {
    deps.stderr(`vinaya council: unexpected argument ${JSON.stringify(args[0])}; ${USAGE.next}\n`)
    return 1
  }
  let setting: Automatic | undefined
  try {
    setting = deps.trustedConfig()?.council?.automatic
  } catch (error) {
    deps.stderr(
      `vinaya council: \`council.automatic\` cannot be read from the default branch's configuration, so no session was started — ${errorText(error)}\n`
    )
    return 1
  }
  if (setting === undefined) {
    deps.stdout("`council.automatic` is not set in the default branch's configuration, so no session was started.\n")
    return 0
  }
  const runtimeDir = await deps.runtimeDir()
  if (heldByPause(runtimeDir, deps) || heldByLimit(runtimeDir, setting, deps)) return 0
  const release = takeStartLock(runtimeDir, deps.processes)
  if (release === null) {
    deps.stdout('Another `vinaya council next` is running, so no session was started.\n')
    return 0
  }
  try {
    // A command that held the lock before this one may have just used up the limit.
    if (heldByLimit(runtimeDir, setting, deps)) return 0
    return await investigateDue(runtimeDir, setting, deps)
  } finally {
    release()
  }
}

function heldByPause(runtimeDir: string, deps: CouncilDeps): boolean {
  const pause = deps.pause(runtimeDir)
  if (pause !== null) deps.stdout(`No session was started: ${describeHostPause(pause)}.\n`)
  return pause !== null
}

/** Whether the starts of the last 24 hours have reached the limit; a started investigation counts, however it ended. */
function heldByLimit(runtimeDir: string, setting: Automatic, deps: CouncilDeps): boolean {
  const since = deps.now().getTime() - 24 * 60 * 60 * 1000
  const started = readStarts(runtimeDir).filter((start) => Date.parse(start.at) > since).length
  const held = started >= setting.perDay
  if (held)
    deps.stdout(`The limit of ${setting.perDay} investigation(s) in 24 hours is reached, so no session was started.\n`)
  return held
}

async function investigateDue(runtimeDir: string, setting: Automatic, deps: CouncilDeps): Promise<number> {
  const config = deps.config()
  const starts = readStarts(runtimeDir)
  // The moment the read begins: a run whose end is written during it still counts the next time.
  const readAt = deps.now()
  let live: Live
  try {
    live = await readFindings({
      place: deps.place,
      config: () => config?.findings,
      env: deps.env,
      fetch: deps.fetch,
      filter: {}
    })
  } catch (error) {
    if (!(error instanceof FindingsReadError)) throw error
    deps.stderr(`vinaya council: the findings could not be read — ${error.detail}\n`)
    return 1
  }

  const lookedInto = newestProposalTimes(runtimeDir)
  let lastStart: number | null = null
  for (const start of starts) {
    const at = Date.parse(start.at)
    const id = findingId(start.kind, start.key)
    lookedInto.set(id, Math.max(at, lookedInto.get(id) ?? at))
    lastStart = Math.max(at, lastStart ?? at)
  }
  const choice = chooseFinding({
    summaries: live.summaries,
    thresholds: live.thresholds,
    now: readAt.getTime(),
    lastStart,
    lookedInto,
    merges: setting.merges,
    minutes: setting.minutes
  })
  if (choice.kind === 'not-due') {
    const period = lastStart === null ? 'in the last seven days' : 'since the last start'
    deps.stdout(
      `Not due: ${choice.merged} of ${setting.merges} tasks merged ${period} (${choice.missing} missing) and no finding lost ${setting.minutes} minutes, so no session was started.\n`
    )
    return 0
  }
  const found =
    choice.kind === 'pick'
      ? live.result.findings.find((f) => f.kind === choice.finding && f.key === choice.key)
      : undefined
  if (choice.kind === 'nothing' || found === undefined) {
    deps.stdout(
      `No finding lost ${setting.minutes} minutes since it was last looked into, so no session was started.\n`
    )
    return 0
  }

  const prepared = await prepareSession(live, deps)
  if (prepared === null) return 1
  // The read takes minutes, and the computer may have been paused meanwhile.
  if (heldByPause(runtimeDir, deps)) return 0

  const at = readAt.toISOString()
  recordStart(runtimeDir, { at, kind: found.kind, key: found.key, outcome: 'started' })
  deps.stdout(`${found.key} lost ${Math.floor(choice.minutes)} minutes since it was last looked into.\n`)
  let outcome: Awaited<ReturnType<typeof investigateFinding>>
  try {
    outcome = await runSession(found, live, prepared, config, deps, {
      agent: AGENT_OF[setting.agent],
      model: setting.model
    })
  } catch (error) {
    recordStartOutcome(runtimeDir, at, found.key, 'failed')
    throw error
  }
  recordStartOutcome(
    runtimeDir,
    at,
    found.key,
    outcome.kind === 'none' ? `no proposal: ${outcome.reason}` : `proposal ${outcome.proposal.id}`
  )
  return report(outcome, live, deps)
}

/** The stored proposals, newest first; an id whose file cannot be read is kept as a line saying so. */
function storedProposals(runtimeDir: string): { id: string; proposal?: Proposal; problem?: string }[] {
  return listProposalIds(runtimeDir)
    .reverse()
    .map((id) => {
      try {
        return { id, proposal: readProposal(runtimeDir, id) }
      } catch (error) {
        return { id, problem: errorText(error) }
      }
    })
}

async function list(args: readonly string[], deps: CouncilDeps): Promise<number> {
  if (args.length > 0) {
    deps.stderr(`vinaya council: unexpected argument ${JSON.stringify(args[0])}; ${USAGE.list}\n`)
    return 1
  }
  const runtimeDir = await deps.runtimeDir()
  const entries = storedProposals(runtimeDir)
  if (entries.length === 0) {
    deps.stdout('No proposals are stored.\n')
    return 0
  }
  const lines = entries.map(({ id, proposal, problem }) =>
    proposal === undefined
      ? `${id}  unreadable: ${problem}`
      : `${id}  ${proposal.finding.key}  ${proposal.date}  ${proposal.established ? 'cause established' : 'cause not established'}  ${proposalStatus(proposal)}`
  )
  deps.stdout(`${lines.join('\n')}\n`)
  return 0
}

async function show(args: readonly string[], deps: CouncilDeps): Promise<number> {
  const [id, ...extra] = args
  if (id === undefined || extra.length > 0 || id.startsWith('--')) {
    deps.stderr(`vinaya council: ${USAGE.show}\n`)
    return 1
  }
  try {
    deps.stdout(renderProposal(readProposal(await deps.runtimeDir(), id)))
    return 0
  } catch (error) {
    deps.stderr(`vinaya council: proposal ${JSON.stringify(id)} cannot be shown — ${errorText(error)}\n`)
    return 1
  }
}

async function decide(args: readonly string[], deps: CouncilDeps): Promise<number> {
  const flags = parseDecide(args)
  if (isError(flags)) {
    deps.stderr(`vinaya council: ${flags.error}\n`)
    return 1
  }
  const name = deps.gitUserName((await deps.place()).repoRoot ?? process.cwd())?.trim()
  if (name === undefined || name === '') {
    deps.stderr(
      'vinaya council: no Git user name is set, so the decision has no name to be stored under; run `git config user.name <name>`.\n'
    )
    return 1
  }
  try {
    const proposal = decideProposal(await deps.runtimeDir(), flags.id, {
      decision: flags.decision,
      name,
      reason: flags.reason,
      date: deps.now().toISOString()
    })
    deps.stdout(`Proposal ${proposal.id}: ${flags.decision} by ${name}.\n`)
    return 0
  } catch (error) {
    deps.stderr(`vinaya council: proposal ${JSON.stringify(flags.id)} cannot be decided — ${errorText(error)}\n`)
    return 1
  }
}

/** Runs one subcommand and returns its exit code. */
export async function runCouncil(subcommand: string, args: readonly string[], deps: CouncilDeps): Promise<number> {
  try {
    return await dispatchSubcommand(subcommand, args, deps)
  } catch (error) {
    // A folder or a repository that cannot be resolved ends the command with a message, never an unhandled rejection.
    deps.stderr(`vinaya council: ${errorText(error)}\n`)
    return 1
  }
}

async function dispatchSubcommand(subcommand: string, args: readonly string[], deps: CouncilDeps): Promise<number> {
  switch (subcommand) {
    case 'investigate':
      return investigate(args, deps)
    case 'next':
      return next(args, deps)
    case 'list':
      return list(args, deps)
    case 'show':
      return show(args, deps)
    case 'decide':
      return decide(args, deps)
    default:
      deps.stderr(`vinaya council: unknown subcommand ${JSON.stringify(subcommand)}\n`)
      return 1
  }
}

function git(repoRoot: string, args: string[]): string | undefined {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

/** Every line of every task's refusal ledger in the runtime folder; none when no ledger was ever written. */
export function keptRefusals(runtimeDir: string): RefusalReceipt[] {
  const folder = dirname(refusalLedgerPath(runtimeDir, 0))
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
    .flatMap((name) => readRefusalReceipts(join(folder, name)))
}

/**
 * The first-parent history of `commit` since `since`, newest first, each commit with its date, subject and changed
 * files; one commit more than is listed, so a longer history is told apart. Throws when Git cannot read it.
 */
export function readCommitsSince(repoRoot: string, since: string, commit: string): CommitHistory {
  const at = new Date(since).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const log = spawnSync(
    'git',
    [
      '-c',
      'core.quotepath=off',
      'log',
      '--first-parent',
      '--diff-merges=first-parent',
      '--no-renames',
      '--no-show-signature',
      '--name-only',
      '--format=%x1e%H%x1f%cI%x1f%s',
      `--since=${at}`,
      `--max-count=${MAX_COMMITS + 1}`,
      commit,
      '--'
    ],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  if (log.status !== 0) throw new Error('the history could not be read')
  const commits = log.stdout
    .split('\u001e')
    .slice(1)
    .map((entry) => {
      const [head = '', ...files] = entry.split('\n')
      const [id = '', date = '', ...subject] = head.split('\u001f')
      return { id, date, subject: subject.join(' '), files: files.filter((file) => file !== '') }
    })
  return { commits, shallow: git(repoRoot, ['rev-parse', '--is-shallow-repository']) === 'true' }
}

/** The id and decision of the newest stored proposal of a finding. */
export type NewestProposal = { id: string; decision: string }

/** The newest stored proposal of each finding, by kind and key (`<kind>\0<key>`); a proposal that cannot be read is left out. */
export function newestProposals(runtimeDir: string): Map<string, NewestProposal> {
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

/**
 * The lock's processes on this computer. A process that exists but whose start time cannot be read is taken as the
 * one that wrote the lock.
 */
export const liveLockProcesses: LockProcesses = {
  self: () => ({ pid: process.pid, startedAt: readProcessStart(process.pid)?.toISOString() ?? null }),
  alive: ({ pid, startedAt }) => {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false
    }
    const started = readProcessStart(pid)?.toISOString()
    return startedAt === null || started === undefined || started === startedAt
  }
}

/** Runs one `vinaya council` subcommand against this repository and sets the process exit code. */
export async function runCouncilLive(subcommand: string, args: string[]): Promise<void> {
  process.exitCode = await runCouncil(subcommand, args, {
    place: () => resolveStatsPlace(),
    runtimeDir: async () => runtimeDirForRepoAsync(await resolveRepo(undefined, { quiet: true })),
    config: () => configProvider().loadConfig() ?? undefined,
    // The setting spends the person's subscription, so it is read from the default branch and never the checkout.
    trustedConfig: () => loadTrustAnchorConfigStrict(),
    pause: (runtimeDir) => readHostPause(hostPauseFolder(runtimeDir)),
    processes: liveLockProcesses,
    env: process.env,
    fetch: (input, init) => fetch(input, init),
    commit: (repoRoot) => {
      const head = git(repoRoot ?? repoRootSync() ?? process.cwd(), ['rev-parse', 'HEAD'])
      if (head === undefined) throw new Error('the repository has no commit to investigate')
      return head
    },
    commits: readCommitsSince,
    gitUserName: (repoRoot) => git(repoRoot, ['config', 'user.name']),
    now: () => new Date(),
    stdout: (text) => {
      process.stdout.write(text)
    },
    stderr: (text) => {
      process.stderr.write(text)
    }
  })
}
