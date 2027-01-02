/**
 * `vinaya council` — investigates a finding, lists the proposals, shows one, records a decision on one, and sends the
 * records that are missing
 * (`harness/processes/vinaya-strict/tools/council/council.md`).
 *
 * `investigate` reads the findings of this repository through `readFindings` (the same read `vinaya findings`
 * makes), starts one fresh read-only agent session on the finding with the Log records of its newest runs, and
 * prints the proposal the investigation stored. `list` and `show` read the proposals of the files and the statistics
 * store, joined by id. `decide` adds one decision to one proposal. None of them changes code, writes an Issue or starts
 * a run. An investigation writes its proposal file, and a decision rewrites it when there is one, in the repository's
 * runtime folder; each also writes its Log record and keeps it in the statistics store. `send` writes the records that
 * are missing. Nothing here prints the Log server's read credential.
 *
 * The investigation is also handed the refusal messages and the words of stops and returned rounds kept on this
 * machine, the runs' process versions and the commits since the finding's newest run. None of those words is printed.
 *
 * `next` chooses the finding itself, when the setting `council.automatic` turns it on and an investigation is due,
 * and records each start beside the proposals.
 *
 * `advise` answers the question a paused task holds (`tools/council/advise.ts`), when the setting `council.advisor`
 * turns it on. It posts nothing and changes no pause. `list` and `show` also read the outcomes it keeps, and `decide`
 * keeps a person's judgement of one in its file and writes to the Log who judged it and how.
 *
 * The folders, the server, the session, the clock, the Git user name, the commit and the history come in through
 * `CouncilDeps`, so a fake session and temporary folders prove every behaviour without starting an agent.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { COUNCIL_SETTINGS } from '@harness/kernel/config/catalogue.js'
import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import { resolveLogsHeaderValues } from '@harness/kernel/config/schema/config-schema.js'
import { runtimeDirForRepoAsync, repoRootSync } from '@harness/kernel/run-paths.js'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import type { Finding } from '@harness/kernel/telemetry/findings/findings'
import { type FindingsConfig, FindingsReadError, readFindings } from '@harness/kernel/telemetry/findings-live'
import { readRunRecords } from '@harness/kernel/telemetry/statistics/collect'
import {
  createStatisticsStore,
  type NewFindingRecord,
  writeAndKeepFindingRecord
} from '@harness/kernel/telemetry/statistics/store'
import {
  type ProposalDecidedRecord,
  type ProposalStoredRecord,
  writeProposalDecided,
  writeProposalStored
} from '@harness/kernel/log/outside-log'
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
import { readPauseState } from '../loops/dev-review/driver/pause-resume'
import {
  adviceAtWork,
  type AdviceJudgement,
  type AdviseLauncher,
  adviseQuestion,
  type AdvisorSetting,
  engineAdviseLauncher,
  judgeAdvice,
  type KeptAdvice,
  listAdvice,
  liveLockProcesses,
  postRulingCommand,
  renderAdvice,
  type TaskFacts,
  writeRulingFile
} from '../tools/council/advise'
import { type AdviceLog, liveAdviceLog, recordAdviceDecided } from '../tools/council/advice-log'
import { chooseFinding } from '../tools/council/next'
import { loadTrustAnchorConfigStrict, type VinayaConfig, withPersonalSettings } from './config/compose'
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
  decisionId,
  findingId,
  type LockProcesses,
  newestProposalTimes,
  type Proposal,
  type ProposalDecision as Decision,
  proposalStatus,
  readAllProposals,
  readProposal,
  readStarts,
  readStoredProposals,
  readStoreRecords,
  recordStart,
  recordStartOutcome,
  takeStartLock,
  newestProposals as newestStoredProposals
} from '../tools/council/store'

export type { NewestProposal } from '../tools/council/store'
export { liveLockProcesses }

/** What `vinaya findings` is handed: the newest proposal of each finding, and every investigation with its date. */
export async function newestProposals(runtimeDir: string, storeDir: string) {
  const newest = await newestStoredProposals(runtimeDir, storeDir)
  const { proposals } = await readAllProposals(runtimeDir, storeDir)
  const investigations = proposals.map(({ finding, id, date }) => ({
    kind: finding.kind as string,
    key: finding.key,
    proposalId: id,
    at: date
  }))
  return Object.assign(newest, { investigations })
}

/** How many runs one investigation reads when `council.maxRuns` is not set. */
export const DEFAULT_MAX_RUNS = COUNCIL_SETTINGS.maxRuns.default
/** The time one investigation session may take: thirty minutes, after which it is stopped and no proposal is stored (reason `timed_out`). */
export const INVESTIGATION_TIMEOUT_MS = 30 * 60 * 1000

/** Writes a proposal's or a decision's Log record; each gives its event id, or `undefined` when none was written. */
export type ProposalLog = {
  stored: (record: ProposalStoredRecord) => string | undefined
  decided: (record: ProposalDecidedRecord) => string | undefined
}

/** The configuration keys the command reads. */
export type CouncilConfig = {
  findings?: FindingsConfig
  council?: {
    maxRuns?: number
    automatic?: { agent: AgentFlag; model: string; merges: number; minutes: number; perDay: number }
    advisor?: AdvisorSetting
  }
  dispatch?: { agent?: 'claude' | 'codex' }
}

/** `dispatch.agent` as it counts for the person who starts an investigation in the repository at `folder`. */
function configuredAgent(
  config: CouncilConfig | undefined,
  folder: string | null | undefined,
  readTeam: () => CouncilConfig | null
): AgentFlag | undefined {
  const own = withPersonalSettings((config ?? null) as VinayaConfig | null, ['dispatch.agent'], {
    ...(folder ? { folder } : {}),
    readTeam: readTeam as () => VinayaConfig | null
  })
  return own?.dispatch?.agent
}

/** How many runs an investigation started in the repository at `folder` may read. */
function configuredRunLimit(
  config: CouncilConfig | undefined,
  folder: string | null | undefined,
  readTeam: () => CouncilConfig | null
): number {
  const own = withPersonalSettings((config ?? null) as VinayaConfig | null, ['council.maxRuns'], {
    ...(folder ? { folder } : {}),
    readTeam: readTeam as () => VinayaConfig | null
  })
  return own?.council?.maxRuns ?? DEFAULT_MAX_RUNS
}

export type CouncilDeps = {
  place: () => Promise<StatsPlace>
  /** The repository's runtime folder, where proposals are kept. */
  runtimeDir: () => Promise<string>
  log: ProposalLog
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
  /** The newest frozen brief, the rulings since and the Surface of a paused task; throws when they cannot be read. */
  taskFacts: (task: number, pr: number | null) => Promise<TaskFacts> | TaskFacts
  /** The launcher of the Advisor's two sessions; the real one when absent. */
  adviseLauncher?: AdviseLauncher
  /** Where the Advisor's records go; the process's own Log when absent. */
  adviceLog?: AdviceLog
  timeoutMs?: number
  stdout: (text: string) => void
  stderr: (text: string) => void
}

const USAGE = {
  investigate: 'usage: vinaya council investigate <finding key> [--agent <claude|codex>] [--model <model>]',
  list: 'usage: vinaya council list',
  show: 'usage: vinaya council show <id>',
  decide: 'usage: vinaya council decide <id> --accept|--dismiss --reason <text>',
  send: 'usage: vinaya council send',
  next: 'usage: vinaya council next',
  advise: 'usage: vinaya council advise <issue>'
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
  if (id === undefined) return { error: `an id is needed; ${USAGE.decide}` }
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
  let agentFlag: AgentFlag
  let runLimit: number
  try {
    agentFlag = flags.agent ?? configuredAgent(config, live.place.repoRoot, deps.trustedConfig) ?? 'claude'
    runLimit = configuredRunLimit(config, live.place.repoRoot, deps.trustedConfig)
  } catch (error) {
    deps.stderr(`vinaya council: ${(error as Error).message}\n`)
    return 1
  }
  const outcome = await runSession(found, live, prepared, runLimit, deps, {
    agent: AGENT_OF[agentFlag],
    ...(flags.model === undefined ? {} : { model: flags.model })
  })
  return report(outcome, live, deps)
}

// ── Records ─────────────────────────────────────────────────────────────────

/** A proposal or a decision as the store keeps it, with the Log write that carries the same content. */
type Unwritten = { record: NewFindingRecord; write: () => string | undefined }

function proposalRecord(
  content: Readonly<Record<string, unknown>> & { id: string },
  finding: { kind: string; key: string } | null,
  log: ProposalLog
): Unwritten {
  const proposal: Record<string, unknown> & { id: string } = { ...content }
  delete proposal.decisions
  return {
    record: { record: 'proposal', proposalId: proposal.id, finding, proposal },
    write: () => log.stored({ proposal })
  }
}

function decisionRecord(proposalId: string, { decision, name, reason, date }: Decision, log: ProposalLog): Unwritten {
  return {
    record: { record: 'decision', proposalId, decision, name, reason, date },
    write: () => log.decided({ proposalId, decision, name, reason, date })
  }
}

/**
 * Writes one record to the Log and keeps it in the statistics store. Returns the exit code: 1, with what failed, when
 * the store cannot be written. `done` says what has already happened by then.
 */
async function writeAndKeep(
  { record, write }: Unwritten,
  storeDir: string,
  done: string,
  deps: CouncilDeps
): Promise<number> {
  try {
    const { logged } = await writeAndKeepFindingRecord(createStatisticsStore(storeDir), record, write, deps.now())
    if (!logged) deps.stdout('No record was written to the Log; `vinaya council send` sends it.\n')
    return 0
  } catch (error) {
    deps.stderr(`vinaya council: ${done}, but the statistics store could not be written — ${errorText(error)}\n`)
    return 1
  }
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
  runLimit: number,
  deps: CouncilDeps,
  chosen: { agent: InvestigationAgent; model?: string }
): ReturnType<typeof investigateFinding> {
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
      storeDir: live.place.storeDir,
      agent: chosen.agent,
      ...(chosen.model === undefined ? {} : { model: chosen.model }),
      runLimit,
      timeoutMs: deps.timeoutMs ?? INVESTIGATION_TIMEOUT_MS,
      now: deps.now
    },
    deps.launcher ?? engineInvestigationLauncher
  )
}

/** Prints what an investigation came to, records its proposal and returns the exit code. */
async function report(
  outcome: Awaited<ReturnType<typeof investigateFinding>>,
  live: Live,
  deps: CouncilDeps
): Promise<number> {
  if (outcome.kind === 'none') {
    deps.stderr(withoutCredential(noProposalText(outcome.reason, outcome.detail), live.place, deps.env))
    return 1
  }
  const { proposal } = outcome
  deps.stdout(renderProposal(proposal))
  const { kind, key } = proposal.finding
  return writeAndKeep(
    proposalRecord(proposal, { kind, key }, deps.log),
    live.place.storeDir,
    `proposal ${proposal.id} is stored in its file`,
    deps
  )
}

// ── The Advisor ─────────────────────────────────────────────────────────────

/** The records of one run from the local copy and, when its credential is set, the Log server. */
async function runRecords(runId: string, deps: CouncilDeps): Promise<readonly OtelRecord[]> {
  if (deps.readRecords !== undefined) return deps.readRecords(runId)
  const place = await deps.place()
  const headers = resolveLogsHeaderValues(place.server?.readHeaders, deps.env)
  if (place.server !== undefined && headers !== undefined) {
    try {
      return await readRunRecords(
        {
          folder: place.folder,
          server: { recordsUrl: place.server.recordsUrl, headers, fetch: deps.fetch }
        },
        runId
      )
    } catch {
      // A server that cannot be read leaves what this computer holds.
    }
  }
  return readRunRecords({ folder: place.folder }, runId)
}

/**
 * `vinaya council advise <issue>`. It prints the outcome and, for a ruling that holds, the command a person can run.
 * It posts nothing, resumes nothing and writes nothing to the pause.
 */
async function advise(args: readonly string[], deps: CouncilDeps): Promise<number> {
  const [given, ...extra] = args
  if (given === undefined || extra.length > 0 || !/^[1-9][0-9]*$/.test(given)) {
    deps.stderr(`vinaya council: ${USAGE.advise}\n`)
    return 1
  }
  const issue = Number(given)
  const runtimeDir = await deps.runtimeDir()
  const pause = readPauseState(runtimeDir, issue)
  const repoRoot = (await deps.place()).repoRoot ?? process.cwd()
  const result = await adviseQuestion(
    {
      pause,
      setting: () => deps.trustedConfig()?.council?.advisor,
      hostPaused: () => {
        const held = deps.pause(runtimeDir)
        return held === null ? null : describeHostPause(held)
      },
      taskFacts: (held) => deps.taskFacts(held.task, held.prNumber),
      readRun: (runId) => runRecords(runId, deps),
      readRefusals: () => keptRefusals(runtimeDir),
      repoRoot: () => repoRoot,
      runtimeDir,
      processes: deps.processes,
      now: deps.now,
      timeoutMs: deps.timeoutMs ?? INVESTIGATION_TIMEOUT_MS,
      ...(deps.adviceLog === undefined ? {} : { log: deps.adviceLog })
    },
    deps.adviseLauncher ?? engineAdviseLauncher()
  )
  if (result.kind === 'not_asked') {
    const line = `No session was started for task ${issue}: ${result.why}.\n`
    if (result.failed) deps.stderr(`vinaya council: ${line}`)
    else deps.stdout(line)
    return result.failed ? 1 : 0
  }
  const { record } = result
  const running = result.kind === 'kept' && result.running
  deps.stdout(renderAdvice(record, running))
  if (running) return 0
  if (record.outcome?.kind === 'person') return 0
  if (record.outcome?.kind !== 'ruling' || pause === null) return 1
  const file = writeRulingFile(runtimeDir, result.id, record.outcome.ruling)
  deps.stdout(`\nNothing was posted. The text is in ${file}\nTo post it: ${postRulingCommand(pause, file)}\n`)
  return 0
}

// ── Kept outcomes ───────────────────────────────────────────────────────────

/** How an outcome stands, in the words `list` gives it. */
function outcomeState({ record }: KeptAdvice, atWork: boolean): string {
  if (atWork) return 'at work'
  const { outcome } = record
  if (outcome === null) return 'ended without an answer'
  if (outcome.kind === 'ruling') return 'ruling that holds'
  if (outcome.kind === 'person') return 'a person must decide'
  if (outcome.kind === 'refused') return 'answer refused'
  if (outcome.kind === 'rejected') return 'ruling does not hold'
  if (outcome.kind === 'unchecked') return 'ruling not checked'
  return 'no answer'
}

/** The lines `list` adds for the kept outcomes, with the counts of what a person judged. */
function outcomeLines(runtimeDir: string, processes: LockProcesses): string[] {
  const { outcomes, unreadable } = listAdvice(runtimeDir)
  if (outcomes.length + unreadable.length === 0) return []
  const rulings = outcomes.filter((o) => o.record.outcome?.kind === 'ruling')
  const judged = rulings.flatMap((o) => o.record.judgements?.at(-1) ?? [])
  const accepted = judged.filter((j) => j.judgement === 'accepted')
  return [
    'Outcomes of the Advisor:',
    ...outcomes.map(
      (o) =>
        `${o.id}  task ${o.record.task}  ${o.record.startedAt}  ${outcomeState(o, adviceAtWork(o.record, processes))}  ${o.record.judgements?.at(-1)?.judgement ?? 'not judged'}`
    ),
    ...unreadable.map((id) => `${id}  unreadable`),
    `${outcomes.length + unreadable.length} outcome(s); rulings that hold: ${rulings.length}, judged: ${judged.length}, accepted: ${accepted.length}.`
  ]
}

/** One kept outcome, whole, with what a person judged. */
function renderOutcome({ id, record }: KeptAdvice, atWork: boolean): string {
  const judgements = record.judgements ?? []
  const said = (j: AdviceJudgement): string => `${j.judgement} by ${j.name} on ${j.date}: ${j.reason}`
  const last = judgements.at(-1)
  return [
    `Outcome ${id} (round ${record.round}, commit ${record.head})`,
    renderAdvice(record, atWork).trimEnd(),
    `Judgement: ${last === undefined ? 'not judged' : said(last)}`,
    ...(judgements.length > 1 ? ['Earlier judgements:', ...judgements.slice(0, -1).map((j) => `  - ${said(j)}`)] : []),
    ''
  ].join('\n')
}

/** What the forge holds about a paused task: its newest frozen brief, the rulings since and its Surface. */
async function liveTaskFacts(task: number, pr: number | null): Promise<TaskFacts> {
  const { fetchFrozenBrief, fetchIssueRulingsAfterBrief, fetchRulings } = await import(
    '../loops/dev-review/driver/developer-dispatch'
  )
  const { readTaskSurface } = await import('../loops/dev-review/driver/git-defaults')
  const surface = await readTaskSurface(task)
  if (surface === null) throw new Error(`Issue #${task} carries no readable \`## Surface\``)
  return {
    brief: await fetchFrozenBrief(task),
    rulings: [...(await fetchIssueRulingsAfterBrief(task)), ...(pr === null ? [] : fetchRulings(pr))],
    surface
  }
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

  const lookedInto = await newestProposalTimes(runtimeDir, live.place.storeDir)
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

  // Read before the start is recorded: a bad personal value starts nothing and uses none of the day's limit.
  let runLimit: number
  try {
    runLimit = configuredRunLimit(config, live.place.repoRoot, deps.trustedConfig)
  } catch (error) {
    deps.stderr(`vinaya council: ${errorText(error)}\n`)
    return 1
  }

  const at = readAt.toISOString()
  recordStart(runtimeDir, { at, kind: found.kind, key: found.key, outcome: 'started' })
  deps.stdout(`${found.key} lost ${Math.floor(choice.minutes)} minutes since it was last looked into.\n`)
  let outcome: Awaited<ReturnType<typeof investigateFinding>>
  try {
    outcome = await runSession(found, live, prepared, runLimit, deps, {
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

/** Why a held proposal cannot be read: its file's error, else that its record is no proposal. */
function problemOf(runtimeDir: string, id: string): string {
  try {
    readProposal(runtimeDir, id)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return errorText(error)
  }
  return 'its record in the statistics store is not a valid proposal'
}

async function list(args: readonly string[], deps: CouncilDeps): Promise<number> {
  if (args.length > 0) {
    deps.stderr(`vinaya council: unexpected argument ${JSON.stringify(args[0])}; ${USAGE.list}\n`)
    return 1
  }
  const runtimeDir = await deps.runtimeDir()
  const { proposals, unreadable } = await readAllProposals(runtimeDir, (await deps.place()).storeDir)
  const entries = [
    ...proposals.map((p) => ({
      id: p.id,
      line: `${p.id}  ${p.finding.key}  ${p.date}  ${p.established ? 'cause established' : 'cause not established'}  ${proposalStatus(p)}`
    })),
    ...unreadable.map((id) => ({ id, line: `${id}  unreadable: ${problemOf(runtimeDir, id)}` }))
  ]
  // Ids start with their time, so the reversed order is newest first.
  entries.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  const lines = entries.length === 0 ? ['No proposals are stored.'] : entries.map((entry) => entry.line)
  deps.stdout(`${[...lines, ...outcomeLines(runtimeDir, deps.processes)].join('\n')}\n`)
  return 0
}

async function show(args: readonly string[], deps: CouncilDeps): Promise<number> {
  const [id, ...extra] = args
  if (id === undefined || extra.length > 0 || id.startsWith('--')) {
    deps.stderr(`vinaya council: ${USAGE.show}\n`)
    return 1
  }
  const refuse = (why: string): number => {
    deps.stderr(`vinaya council: ${JSON.stringify(id)} cannot be shown — ${why}\n`)
    return 1
  }
  try {
    const runtimeDir = await deps.runtimeDir()
    const { proposals, unreadable } = await readAllProposals(runtimeDir, (await deps.place()).storeDir)
    const found = proposals.find((p) => p.id === id)
    if (found !== undefined) {
      deps.stdout(renderProposal(found))
      return 0
    }
    if (unreadable.includes(id)) return refuse(problemOf(runtimeDir, id))
    const advice = listAdvice(runtimeDir)
    const outcome = advice.outcomes.find((o) => o.id === id)
    if (outcome === undefined)
      return refuse(advice.unreadable.includes(id) ? 'its file cannot be read' : 'it is not stored')
    deps.stdout(renderOutcome(outcome, adviceAtWork(outcome.record, deps.processes)))
    return 0
  } catch (error) {
    return refuse(errorText(error))
  }
}

async function decide(args: readonly string[], deps: CouncilDeps): Promise<number> {
  const flags = parseDecide(args)
  if (isError(flags)) {
    deps.stderr(`vinaya council: ${flags.error}\n`)
    return 1
  }
  const place = await deps.place()
  const name = deps.gitUserName(place.repoRoot ?? process.cwd())?.trim()
  if (name === undefined || name === '') {
    deps.stderr(
      'vinaya council: no Git user name is set, so the decision has no name to be stored under; run `git config user.name <name>`.\n'
    )
    return 1
  }
  const decision = { decision: flags.decision, name, reason: flags.reason, date: deps.now().toISOString() }
  let inFile = false
  try {
    const runtimeDir = await deps.runtimeDir()
    let problem: unknown
    try {
      readProposal(runtimeDir, flags.id)
      inFile = true
    } catch (error) {
      problem = error
    }
    if (inFile) decideProposal(runtimeDir, flags.id, decision)
    // A proposal this machine holds only in the store gets its record and no file.
    else if (!(await readAllProposals(runtimeDir, place.storeDir)).proposals.some((p) => p.id === flags.id)) {
      const advice = listAdvice(runtimeDir)
      if (!advice.outcomes.some((o) => o.id === flags.id) && !advice.unreadable.includes(flags.id)) throw problem
      // The reason stays in the outcome's file: the Log takes who judged and how, never the words.
      const { decision: judgement, reason, date } = decision
      judgeAdvice(runtimeDir, flags.id, { judgement, name, reason, date }, deps.processes)
      const kept = advice.outcomes.find((o) => o.id === flags.id)
      if (kept !== undefined)
        recordAdviceDecided(deps.adviceLog ?? liveAdviceLog, kept.record, kept.id, { decision: judgement, by: name })
      deps.stdout(`Outcome ${flags.id}: ${judgement} by ${name}.\n`)
      return 0
    }
  } catch (error) {
    deps.stderr(`vinaya council: ${JSON.stringify(flags.id)} cannot be decided — ${errorText(error)}\n`)
    return 1
  }
  const code = await writeAndKeep(
    decisionRecord(flags.id, decision, deps.log),
    place.storeDir,
    inFile ? 'the decision is stored in the proposal file' : 'the decision is in no file',
    deps
  )
  if (code === 0) deps.stdout(`Proposal ${flags.id}: ${flags.decision} by ${name}.\n`)
  return code
}

/**
 * Every proposal and decision, from a file or from a record the Log did not take, that the store holds no written
 * record of: proposals first, each group oldest first.
 */
async function unsent(runtimeDir: string, storeDir: string, log: ProposalLog) {
  const files = readStoredProposals(runtimeDir)
  const records = await readStoreRecords(storeDir)
  const written = records.filter((r) => r.unlogged !== true)
  const marked = records.filter((r) => r.unlogged === true)
  const sentProposals = new Set(written.flatMap((r) => (r.record === 'proposal' ? [r.proposalId] : [])))
  const sentDecisions = new Set(
    written.flatMap((r) => (r.record === 'decision' ? [decisionId(r.proposalId, r as Decision)] : []))
  )
  const proposals = new Map<string, Unwritten>()
  const decisions = new Map<string, Unwritten>()
  const addProposal = (id: string, make: () => Unwritten): void => {
    if (!sentProposals.has(id) && !proposals.has(id)) proposals.set(id, make())
  }
  const addDecision = (proposalId: string, decision: Decision): void => {
    const key = decisionId(proposalId, decision)
    if (!sentDecisions.has(key) && !decisions.has(key)) decisions.set(key, decisionRecord(proposalId, decision, log))
  }
  for (const proposal of [...files.proposals].reverse()) {
    const { kind, key } = proposal.finding
    addProposal(proposal.id, () => proposalRecord(proposal, { kind, key }, log))
    for (const decision of proposal.decisions) addDecision(proposal.id, decision)
  }
  for (const r of marked) {
    if (r.record === 'proposal')
      addProposal(r.proposalId, () => proposalRecord({ ...r.proposal, id: r.proposalId }, r.finding, log))
    else if (r.record === 'decision') addDecision(r.proposalId, r as Decision)
  }
  return { pending: [...proposals.values(), ...decisions.values()], unreadable: files.unreadable }
}

async function send(args: readonly string[], deps: CouncilDeps): Promise<number> {
  if (args.length > 0) {
    deps.stderr(`vinaya council: unexpected argument ${JSON.stringify(args[0])}; ${USAGE.send}\n`)
    return 1
  }
  const storeDir = (await deps.place()).storeDir
  const { pending, unreadable } = await unsent(await deps.runtimeDir(), storeDir, deps.log)
  const store = createStatisticsStore(storeDir)
  let sent = 0
  for (const { record, write } of pending) {
    const eventId = write()
    if (eventId === undefined) {
      const soFar = sent === 0 ? 'nothing was sent' : `only ${sent} record(s) were sent`
      deps.stderr(`vinaya council: ${soFar}: the Log took no record; check that recording is on.\n`)
      return 1
    }
    try {
      await writeAndKeepFindingRecord(store, record, () => eventId, deps.now())
    } catch (error) {
      deps.stderr(
        `vinaya council: a record was written to the Log, but the statistics store could not be written — ${errorText(error)}\n`
      )
      return 1
    }
    sent += 1
  }
  deps.stdout(
    sent === 0
      ? 'Nothing to send: every local proposal and decision that can be read has its record.\n'
      : `Sent ${sent} record(s).\n`
  )
  if (unreadable.length > 0) {
    deps.stderr(`vinaya council: not sent, because their files cannot be read: ${unreadable.join(', ')}\n`)
    return 1
  }
  return 0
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
    case 'advise':
      return advise(args, deps)
    case 'list':
      return list(args, deps)
    case 'show':
      return show(args, deps)
    case 'decide':
      return decide(args, deps)
    case 'send':
      return send(args, deps)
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
    taskFacts: liveTaskFacts,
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
    log: { stored: (record) => writeProposalStored(record), decided: (record) => writeProposalDecided(record) },
    stdout: (text) => {
      process.stdout.write(text)
    },
    stderr: (text) => {
      process.stderr.write(text)
    }
  })
}
