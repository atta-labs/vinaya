/**
 * `vinaya findings judge|plan|dismiss|reopen` — one person's judgement of one finding
 * (`harness/kernel/telemetry/findings.md`).
 *
 * Each subcommand writes one judgement record to the Log and keeps it in the statistics store under the same event
 * id. It reads and writes no Issue, changes no code and starts no run. A key has to name a finding over all recorded
 * runs, and a proposal id a proposal of that finding. The name stored is the Git user name.
 *
 * The folders, the server, the clock, the Git user name and the Log write come in through `JudgeDeps`, so temporary
 * folders prove every behaviour.
 */

import { spawnSync } from 'node:child_process'
import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { type FindingJudgedRecord, writeFindingJudged } from '@harness/kernel/log/outside-log'
import { runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'
import type { Finding } from '@harness/kernel/telemetry/findings/findings'
import type { StateValue, ValidValue } from '@harness/kernel/telemetry/findings/judgements'
import { type FindingsConfig, FindingsReadError, readFindings } from '@harness/kernel/telemetry/findings-live'
import { createStatisticsStore, writeAndKeepFindingRecord } from '@harness/kernel/telemetry/statistics/store'
import { resolveStatsPlace, type StatsPlace } from '@harness/kernel/telemetry/statistics-live'
import { readAllProposals } from '../tools/council/store'

export type JudgeDeps = {
  place: () => Promise<StatsPlace>
  /** The configured `findings` key, or `undefined` when the configuration holds none. */
  config: () => FindingsConfig | undefined
  /** The repository's runtime folder, where proposals are kept. */
  runtimeDir: () => Promise<string>
  /** Writes the judgement's Log record; gives its event id, or `undefined` when none was written. */
  log: (record: FindingJudgedRecord) => string | undefined
  env: NodeJS.ProcessEnv
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  /** The repository's Git user name, or `undefined` when none is set. */
  gitUserName: (repoRoot: string) => string | undefined
  now: () => Date
  stdout: (text: string) => void
  stderr: (text: string) => void
}

export type JudgeSubcommand = 'judge' | 'plan' | 'dismiss' | 'reopen'

const USAGE: Record<JudgeSubcommand, string> = {
  judge: 'usage: vinaya findings judge <key> --real|--noise --reason <text>',
  plan: 'usage: vinaya findings plan <key> --task <issue number> [--proposal <id>]',
  dismiss: 'usage: vinaya findings dismiss <key> --reason <text>',
  reopen: 'usage: vinaya findings reopen <key> --reason <text>'
}

/** The options each subcommand takes: `true` takes the word after it. */
const OPTIONS: Record<JudgeSubcommand, Record<string, boolean>> = {
  judge: { '--real': false, '--noise': false, '--reason': true },
  plan: { '--task': true, '--proposal': true },
  dismiss: { '--reason': true },
  reopen: { '--reason': true }
}

/** What one command records, before the finding it names is looked up. */
type Request = {
  key: string
  judged: 'valid' | 'state'
  value: ValidValue | StateValue
  issue?: number
  proposalId?: string
  reason: string
}

function parse(subcommand: JudgeSubcommand, args: readonly string[]): Request | { error: string } {
  const usage = USAGE[subcommand]
  const options = OPTIONS[subcommand]
  const given = new Map<string, string>()
  let key: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (!arg.startsWith('--')) {
      if (key !== undefined) return { error: `unexpected argument ${JSON.stringify(arg)}; ${usage}` }
      key = arg
      continue
    }
    if (!Object.hasOwn(options, arg)) return { error: `unknown argument ${JSON.stringify(arg)}; ${usage}` }
    if (given.has(arg)) return { error: `${arg} is given twice; ${usage}` }
    let value = ''
    if (options[arg] === true) {
      const next = args[i + 1]
      if (next === undefined || next.startsWith('--')) return { error: `${arg} needs a value; ${usage}` }
      value = next
      i++
    }
    given.set(arg, value)
  }
  if (key === undefined) return { error: `a finding key is needed; ${usage}` }

  if (subcommand === 'plan') {
    const task = given.get('--task')
    if (task === undefined) return { error: `--task <issue number> is needed; ${usage}` }
    const issue = Number(task)
    if (!/^[1-9]\d*$/.test(task) || !Number.isSafeInteger(issue))
      return { error: `--task ${JSON.stringify(task)} is not an Issue number; ${usage}` }
    const proposalId = given.get('--proposal')
    if (proposalId === '') return { error: `--proposal needs a value; ${usage}` }
    // The command takes no reason, and every judgement record holds one.
    return {
      key,
      judged: 'state',
      value: 'planned',
      issue,
      ...(proposalId === undefined ? {} : { proposalId }),
      reason: `task #${issue} linked`
    }
  }

  if (subcommand === 'judge' && given.has('--real') === given.has('--noise'))
    return { error: `give exactly one of --real and --noise; ${usage}` }
  const reason = given.get('--reason')?.trim()
  if (reason === undefined || reason === '') return { error: `--reason <text> is needed; ${usage}` }
  if (subcommand === 'judge') return { key, judged: 'valid', value: given.has('--real') ? 'real' : 'noise', reason }
  return { key, judged: 'state', value: subcommand === 'dismiss' ? 'dismissed' : 'reopened', reason }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Why the proposal cannot be linked to the finding; `null` when it is a proposal of that finding. */
async function proposalProblem(
  id: string,
  finding: Finding,
  runtimeDir: string,
  storeDir: string
): Promise<string | null> {
  const { proposals, unreadable } = await readAllProposals(runtimeDir, storeDir)
  const proposal = proposals.find((p) => p.id === id)
  if (proposal === undefined)
    return unreadable.includes(id)
      ? `proposal ${JSON.stringify(id)} cannot be read`
      : `no proposal ${JSON.stringify(id)} is stored; run \`vinaya council list\` to see the ids`
  const { kind, key } = proposal.finding
  return kind === finding.kind && key === finding.key
    ? null
    : `proposal ${JSON.stringify(id)} belongs to another finding, ${JSON.stringify(key)}`
}

async function judge(subcommand: JudgeSubcommand, args: readonly string[], deps: JudgeDeps): Promise<number> {
  const refuse = (why: string): number => {
    deps.stderr(`vinaya findings ${subcommand}: ${why}\n`)
    return 1
  }
  const request = parse(subcommand, args)
  if ('error' in request) return refuse(request.error)

  const place = await deps.place()
  const name = deps.gitUserName(place.repoRoot ?? process.cwd())?.trim()
  if (name === undefined || name === '')
    return refuse(
      'no Git user name is set, so there is no name to store this under; run `git config user.name <name>`. Nothing was recorded.'
    )

  let live: Awaited<ReturnType<typeof readFindings>>
  try {
    // No filter and no default period: a finding last seen long ago is still named.
    live = await readFindings({
      place: async () => place,
      config: deps.config,
      env: deps.env,
      fetch: deps.fetch,
      filter: {},
      recent: false
    })
  } catch (error) {
    if (!(error instanceof FindingsReadError)) throw error
    return refuse(
      `collecting into the statistics store in ${error.storeDir} failed, so nothing was recorded — ${error.detail}`
    )
  }
  const finding = live.result.findings.find((f) => f.key === request.key)
  if (finding === undefined)
    return refuse(
      `no finding is observed under the key ${JSON.stringify(request.key)} over all recorded runs; run \`vinaya findings --all\` to see the keys. Nothing was recorded.`
    )
  if (request.proposalId !== undefined) {
    const problem = await proposalProblem(request.proposalId, finding, await deps.runtimeDir(), place.storeDir)
    if (problem !== null) return refuse(`${problem}. Nothing was recorded.`)
  }

  const { judged, value, issue, proposalId, reason } = request
  let eventId: string | undefined
  try {
    await writeAndKeepFindingRecord(
      createStatisticsStore(place.storeDir),
      {
        record: 'judgement',
        finding: { kind: finding.kind, key: finding.key },
        judged,
        value,
        issue: issue ?? null,
        proposalId: proposalId ?? null,
        name,
        reason
      },
      () => {
        eventId = deps.log({
          kind: finding.kind,
          key: finding.key,
          judged,
          value,
          ...(issue === undefined ? {} : { issue }),
          ...(proposalId === undefined ? {} : { proposalId }),
          name,
          reason
        })
        return eventId
      },
      deps.now()
    )
  } catch (error) {
    const logged = eventId === undefined ? 'no record was written to the Log' : 'the record was written to the Log'
    return refuse(`${logged}, but the statistics store could not be written — ${errorText(error)}`)
  }
  if (eventId === undefined)
    deps.stdout('No record was written to the Log; the judgement is kept on this machine only.\n')
  const done = issue === undefined ? value : `linked to task #${issue}`
  deps.stdout(`Finding ${finding.key}: ${done} by ${name}.\n`)
  return 0
}

/** Runs one subcommand and returns its exit code. */
export async function runFindingsJudge(
  subcommand: JudgeSubcommand,
  args: readonly string[],
  deps: JudgeDeps
): Promise<number> {
  try {
    return await judge(subcommand, args, deps)
  } catch (error) {
    // A folder or a repository that cannot be resolved ends the command with a message, never an unhandled rejection.
    deps.stderr(`vinaya findings ${subcommand}: ${errorText(error)}\n`)
    return 1
  }
}

function gitUserName(repoRoot: string): string | undefined {
  const result = spawnSync('git', ['config', 'user.name'], { cwd: repoRoot, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

/** Runs one subcommand against this repository and sets the process exit code. */
export async function runFindingsJudgeLive(subcommand: JudgeSubcommand, args: string[]): Promise<void> {
  process.exitCode = await runFindingsJudge(subcommand, args, {
    place: () => resolveStatsPlace(),
    config: () => configProvider().loadConfig()?.findings,
    runtimeDir: async () => runtimeDirForRepoAsync(await resolveRepo(undefined, { quiet: true })),
    log: (record) => writeFindingJudged(record),
    env: process.env,
    fetch: (input, init) => fetch(input, init),
    gitUserName,
    now: () => new Date(),
    stdout: (text) => {
      process.stdout.write(text)
    },
    stderr: (text) => {
      process.stderr.write(text)
    }
  })
}
