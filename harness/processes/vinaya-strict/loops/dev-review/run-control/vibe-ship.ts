/**
 * `vinaya vibe ship` — carries a branch a person finished with one interactive
 * agent through the same planned-Issue, frozen-brief and pull-request path a
 * loop task takes, across two invocations:
 *
 * 1. `--agent <claude|codex>` refuses an unfit branch and a branch whose
 *    stored draft already records a published Issue, runs the steps of
 *    `vinaya vibe check --committed` on the commit to ship and refuses with
 *    every finding when one fails, then dispatches a Planner on that vendor with the Planner's tool server minus its approval
 *    and publish tools. The Planner writes only the short record of the
 *    finished change: a title, a few lines on what changed and why, and one to
 *    three outcome sentences. The command composes the light vibe Issue from
 *    that record and the branch's diff against the default branch — the
 *    Project line from the registered projects of the changed paths, the
 *    Surface from their directories, the pinned files from the changed files,
 *    the vibe label and the head — and stores it through the Planner's tool
 *    server. No plan review judges it: a vibe Issue records a finished change,
 *    and the whole-draft check, then the pull request's own checks and code
 *    review, gate it. When the draft passes the whole-draft check with no
 *    blocking finding, the command stops and prints the draft's fingerprint,
 *    the Issue's title and body, and the command that continues.
 * 2. `--approve <fingerprint>`, run by a forge identity on the Principal
 *    allowlist, records the approval and publishes the Issue through the real
 *    planner operations, freezes its brief from a throwaway detached checkout
 *    at the remote default branch's tip, pushes the branch as
 *    `task/issue-<n>`, fills the pull request's evidence and opens it, marks
 *    the current session's Log run with the Issue and workflow `vibe`, then
 *    waits for the pull request's secret scan and runs the code and security
 *    review with the agent the draft was made with. Its one push carries a
 *    ship marker (`pre-push-ready-policy.ts`): when the default branch lets a
 *    ready push leave its tests to required CI, the push runs every check and
 *    the type check and leaves the selected tests to that check, and the Test
 *    plan and Evidence name it as pending on the pushed commit. Its last line
 *    says whether the required checks on that commit are green, red or still
 *    running.
 *
 * No checkout of the person's is switched, fast-forwarded, stashed or required
 * to be clean for the brief: every step that needs another revision runs in a
 * throwaway worktree this module adds and removes.
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { ghApiGet } from '@harness/kernel/adapters/code-host/github/gh.js'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths.js'
import { resolveTrustedPrincipals } from '@harness/workflow/integration/config/compose.js'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { label } from '@harness/workflow/tools/task-contract/forge/labels.js'
import { parseRegistry } from '@harness/workflow/tools/task-contract/parse-registry.js'
import {
  checkSurfaceScope,
  MAX_LIGHT_OBJECTIVES,
  parseIssueSurface,
  parseIssueTestPlan
} from '@harness/workflow/tools/task-contract/issue-validation.js'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label.js'
import { cliEntryFor, programFile } from '@harness/workflow/tools/programs.js'
import { formatVibeCheck, runVibeCheck, type VibeCheckReport } from '@harness/workflow/integration/vibe-check.js'
import { gitPath } from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests.js'
import { identityOf, type ProcessIdentity } from '@harness/kernel/conformance/unit/process-registry.js'
import {
  DEFERRAL_MARKER_TTL_MS,
  type DeferredTestsRecord,
  deferralMarkerText,
  READY_DEFERRAL_MARKER,
  readDeferredTestsRecord,
  readyCiPlanCommand
} from '@harness/workflow/tools/pre-push-ready-policy.js'
import { readSecretScan, SECRET_SCAN_WAIT_BOUND_MS, SECRET_SCAN_WAIT_INTERVAL_MS } from '../bin/review-post.js'
import { dispatchRole, type PlannerSeatRegistration } from '../dispatch/dispatch.js'
import type { MergeChecks } from './batch-merge.js'

/** The workflow name a shipped session's Log run is marked with. */
export const VIBE_WORKFLOW = 'vibe'

/** The planner tools the dispatched Planner never holds: only the command's second invocation approves and publishes. */
export const WITHHELD_PLANNER_TOOLS = ['plan_approve', 'plan_publish'] as const

export type VibeShipInput = { agent: 'claude' | 'codex' } | { approve: string }
export type VibeShipResult = { kind: 'stopped' | 'opened' | 'refused'; message: string }

type ProgramRun = { status: number; stdout: string; stderr: string }

/**
 * What one shipped branch's first invocation recorded, read back by the
 * second. The second invocation adds each step it finished — the published
 * Issue, the frozen brief, the opened pull request — so running it again
 * after a failure resumes at the step that failed instead of repeating one.
 */
type ShipRecord = {
  draft: string
  branch: string
  head: string
  base: string
  defaultBranch: string
  /** The agent the draft was made with; the approving run reviews with it. */
  agent?: 'claude' | 'codex'
  issue?: number
  /** The head the pull request ships: the drafted head, or a later one that descends from it once the Issue is published. */
  shippedHead?: string
  brief?: string
  pullRequest?: string
  marked?: boolean
}

/** One answer of the Planner's tool server: the tool's result, or the refusal's message. */
export type PlannerCall = { ok: true; result: Record<string, unknown> } | { ok: false; message: string }

/** A connection to the Planner's tool server, over which the command calls the real planner operations. */
export type PlannerSeatClient = {
  call: (tool: string, args: Record<string, unknown>) => Promise<PlannerCall>
  close: () => void
}

export type VibeShipDeps = {
  /** The person's checkout the command runs in. */
  cwd: string
  /** The process environment the command runs under. */
  env: NodeJS.ProcessEnv
  /** The runtime folder the draft name's ship record is kept in. */
  runtimeDir: () => string
  remoteDefault: (cwd: string) => { branch: string; sha: string } | null
  /** The registered projects (name and path) of the repository at `cwd`. */
  projects: (cwd: string) => { name: string; path: string }[]
  /** Starts the Planner's tool server, whose seat calls the real planner operations. */
  planner: (cwd: string) => PlannerSeatClient
  dispatch: typeof dispatchRole
  plannerSeat: () => PlannerSeatRegistration
  /** The command line that prints the Planner's doctrine, for the Planner's prompt. */
  doctrineCommand: () => string
  readActor: () => string | null
  principals: () => string[]
  /** Installs the dependencies, from the lockfile as it stands, in a throwaway worktree the push and evidence run in. */
  install: (checkout: string) => ProgramRun
  /** Runs one of the process's programs (`task-brief`, `pr-report`, `pr`) from `cwd`. */
  runProgram: (name: string, args: readonly string[], cwd: string) => ProgramRun
  /** The repository the command runs in, as `owner/repo`; `undefined` when it cannot be read. */
  readRepository: () => string | undefined
  /** Runs the Log's command that marks the current session's run. */
  markSession: (workRef: string, workflow: string, cwd: string) => ProgramRun
  /** Whether the secret scan has a workflow run for the pull request's head yet (`absent` until CI starts one). */
  scanState: (pr: number, branch: string, head: string) => Promise<'absent' | 'present'>
  /** Waits `ms` milliseconds. */
  sleep: (ms: number) => Promise<void>
  /** Runs the code and security review `vinaya vibe review <pr> --agent <agent>` runs. */
  review: (pr: number, agent: 'claude' | 'codex') => Promise<{ kind: 'posted' | 'refused'; message: string }>
  /** Runs the lint, the registered checks and the type check `vinaya vibe check --committed` runs, on the last commit at `cwd`. */
  vibeCheck: (cwd: string) => Promise<VibeCheckReport>
  /** How the code host's required checks of pull request `pr` stand on the pushed commit `head`, read once. */
  requiredChecks: (pr: number, head: string) => Promise<RequiredChecksState>
  /** This process's identity (pid and start time) for the ship marker, or `null` when it cannot be read. */
  processIdentity: () => ProcessIdentity | null
  out: (line: string) => void
}

/** Where the required checks of the pushed commit stand: never an error while they still run. */
export type RequiredChecksState =
  | { state: 'green' }
  | { state: 'red'; failed: string[] }
  | { state: 'running' }
  | { state: 'unreadable'; reason: string }

const PASSING_CONCLUSIONS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])

/**
 * Pure: the state of the required checks in one rollup read of the pull request, for the pushed commit `head`. Of
 * several runs of one check the latest started decides. Red when a required check or status failed, running while
 * one has not finished or none has reported yet, green only when every required one passed.
 */
export function requiredChecksStateOf(checks: MergeChecks | null, head: string): RequiredChecksState {
  if (checks === null) return { state: 'unreadable', reason: "the pull request's checks could not be read" }
  if (checks.head !== head)
    return { state: 'unreadable', reason: `the pull request's head is ${checks.head ?? 'unknown'}, not ${head}` }
  const latest = new Map<string, (typeof checks.runs)[number]>()
  for (const run of checks.runs.filter((r) => r.required)) {
    const seen = latest.get(run.name)
    if (!seen || (run.startedAt ?? '') >= (seen.startedAt ?? '')) latest.set(run.name, run)
  }
  const runs = [...latest.values()]
  const statuses = checks.statuses.filter((s) => s.required)
  const failed = [
    ...runs.filter((r) => r.status === 'COMPLETED' && !PASSING_CONCLUSIONS.has(r.conclusion ?? '')).map((r) => r.name),
    ...statuses.filter((s) => s.state === 'FAILURE' || s.state === 'ERROR').map((s) => s.context)
  ]
  if (failed.length > 0) return { state: 'red', failed }
  if (runs.length + statuses.length === 0) return { state: 'running' }
  const unfinished =
    runs.some((r) => r.status !== 'COMPLETED') || statuses.some((s) => s.state === 'PENDING' || s.state === 'EXPECTED')
  return unfinished ? { state: 'running' } : { state: 'green' }
}

/** The closing lines of a ship: how the required checks on the pushed commit stand, and whether the pull request may merge. */
export function requiredChecksMessage(head: string, checks: RequiredChecksState): string {
  const notReady = 'The pull request is not ready to merge while its required checks are not green.'
  if (checks.state === 'green') return `Required checks on ${head}: green. Every required check passed.`
  if (checks.state === 'red') return `Required checks on ${head}: red (${checks.failed.join(', ')} failed). ${notReady}`
  if (checks.state === 'running') return `Required checks on ${head}: still running. ${notReady}`
  return `Required checks on ${head}: could not be read (${checks.reason}). ${notReady}`
}

/** The run name a ship's marker and the hook's deferred-tests record carry. */
export const shipRunId = (issue: number): string => `vibe-ship-${issue}`

/**
 * Writes the ship marker under the git directory of `checkout`: this process, its task branch, the exact commit it
 * pushes and a short expiry. The hook defers the push's selected tests to required CI only on it, and only when the
 * default branch opts in. Returns false when this process's identity cannot be read: no marker, the tests run locally.
 */
function beginShipDeferral(
  checkout: string,
  driver: ProcessIdentity | null,
  input: { branch: string; head: string; runId: string }
): boolean {
  const path = gitPath(checkout, READY_DEFERRAL_MARKER)
  if (!path || driver === null) return false
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    deferralMarkerText({
      kind: 'ship',
      ...input,
      driver,
      expiresAt: new Date(Date.now() + DEFERRAL_MARKER_TTL_MS).toISOString()
    }),
    { mode: 0o600 }
  )
  return true
}

function endShipDeferral(checkout: string): void {
  const path = gitPath(checkout, READY_DEFERRAL_MARKER)
  if (path) rmSync(path, { force: true })
}

/** One rollup read of the pull request's required checks, on the repository the command runs in. */
async function liveRequiredChecks(pr: number, head: string): Promise<RequiredChecksState> {
  const repository = LIVE.readRepository()
  const [owner, repo] = repository?.split('/') ?? []
  if (!owner || !repo) return { state: 'unreadable', reason: 'the repository could not be read' }
  const { fetchMergeChecks } = await import('./batch-merge.js')
  return requiredChecksStateOf(fetchMergeChecks({ owner, repo }, pr), head)
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

function tryGit(cwd: string, args: readonly string[]): string | null {
  try {
    return git(cwd, args)
  } catch {
    return null
  }
}

function run(command: string, args: readonly string[], cwd: string): ProgramRun {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: process.env })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.error ? String(result.error.message) : (result.stderr ?? '')
  }
}

/**
 * The Planner's tool server program and its seat argument. It runs with `bun`:
 * the plan review it serves keeps its checkpoints in Bun's SQLite, which is
 * also why this module never imports the planner operations itself.
 */
function plannerSeatServer(): { command: string; args: string[] } {
  return { command: 'bun', args: [programFile('task-tools-serve'), '--seat', 'planner'] }
}

/** Starts the Planner's tool server in `cwd` and speaks its line-delimited JSON-RPC over standard input and output. */
function startPlannerSeat(cwd: string): PlannerSeatClient {
  const server = plannerSeatServer()
  const child = spawn(server.command, server.args, { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map<number, (message: Record<string, unknown>) => void>()
  let stderr = ''
  let ended: string | null = null
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000)
  })
  const fail = (why: string) => {
    ended = why
    for (const resolve of pending.values()) resolve({ error: { message: why } })
    pending.clear()
  }
  child.on('error', (error) => fail(`the Planner's tool server could not start: ${error.message}`))
  child.on('exit', (code) => fail(`the Planner's tool server exited (${code}): ${stderr.trim()}`))
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message: Record<string, unknown>
    try {
      message = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    const resolve = typeof message.id === 'number' ? pending.get(message.id) : undefined
    if (resolve) {
      pending.delete(message.id as number)
      resolve(message)
    }
  })
  let nextId = 1
  const request = (method: string, params: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      if (ended !== null) return resolve({ error: { message: ended } })
      const id = nextId++
      pending.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  const ready = request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'vinaya-vibe-ship', version: '1' }
  }).then(() => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`))
  return {
    call: async (tool, args) => {
      await ready
      const answer = await request('tools/call', { name: tool, arguments: args })
      const error = answer.error as { message?: string } | undefined
      if (error) return { ok: false, message: error.message ?? 'the call failed' }
      const result = answer.result as { isError?: boolean; structuredContent?: Record<string, unknown> } | undefined
      const content = result?.structuredContent ?? {}
      if (result?.isError) {
        const refusal = content.error as { message?: string } | undefined
        return { ok: false, message: refusal?.message ?? JSON.stringify(content) }
      }
      return { ok: true, result: content }
    },
    close: () => {
      child.stdin.end()
      child.kill()
    }
  }
}

/** The registry rows of `.vinaya/projects.md` at the repository's top level, or none when it has no registry. */
function readRegisteredProjects(cwd: string): { name: string; path: string }[] {
  const top = tryGit(cwd, ['rev-parse', '--show-toplevel'])
  if (top === null) return []
  try {
    return parseRegistry(readFileSync(join(top, '.vinaya/projects.md'), 'utf8'))
  } catch {
    return []
  }
}

/**
 * The command that marks a session's Log run: the Log tool the repository
 * itself carries, run with `bun`, never whichever `vinaya-log` is first on `PATH`.
 */
export function liveMarkCommand(workRef: string, workflow: string): { command: string; args: string[] } {
  const root = dirname(fileURLToPath(import.meta.resolve('@attalabs/vinaya-log-sdk/package.json')))
  const source = join(root, 'src', 'bin', 'vinaya-log.ts')
  const entry = existsSync(source) ? source : join(root, 'dist', 'bin', 'vinaya-log.js')
  return { command: 'bun', args: [entry, 'mark', '--work', workRef, '--workflow', workflow] }
}

const LIVE: VibeShipDeps = {
  cwd: process.cwd(),
  env: process.env,
  runtimeDir: runtimeDirForThisRepo,
  remoteDefault: (cwd) => resolveRemoteDefaultBranch(cwd),
  projects: readRegisteredProjects,
  planner: startPlannerSeat,
  dispatch: dispatchRole,
  plannerSeat: () => ({ ...plannerSeatServer(), withheldTools: WITHHELD_PLANNER_TOOLS }),
  doctrineCommand: () => `${process.execPath} ${cliEntryFor()} doctrine --role planner --print`,
  readActor: () => {
    try {
      return ghApiGet<{ login: string }>('user').login
    } catch {
      return null
    }
  },
  principals: () => resolveTrustedPrincipals(),
  // With `bun`, like the tool server: the brief preparation reaches the same SQLite-backed modules.
  install: (checkout) => run('bun', ['install', '--frozen-lockfile'], checkout),
  runProgram: (name, args, cwd) => run('bun', [programFile(name), ...args], cwd),
  readRepository: () => {
    try {
      return (
        execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], {
          encoding: 'utf8'
        }).trim() || undefined
      )
    } catch {
      return undefined
    }
  },
  markSession: (workRef, workflow, cwd) => {
    const mark = liveMarkCommand(workRef, workflow)
    return run(mark.command, mark.args, cwd)
  },
  scanState: async (pr, branch, head) => (readSecretScan(pr, branch, head).status === 'absent' ? 'absent' : 'present'),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  review: async (pr, agent) => (await import('./vibe-review.js')).runVibeReview({ pr, agent }),
  vibeCheck: (cwd) => runVibeCheck({ cwd, committed: true }),
  requiredChecks: (pr, head) => liveRequiredChecks(pr, head),
  processIdentity: () => identityOf(process.pid),
  out: (line) => process.stdout.write(`${line}\n`)
}

class Refusal extends Error {}
const refuse = (message: string): never => {
  throw new Refusal(message)
}

/** The draft a branch's Issue is stored under: `vibe-` and the branch name as a slug. */
export function vibeDraftName(branch: string): string {
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')
  return `vibe-${slug || 'branch'}`
}

type Fit = { branch: string; head: string; base: string; defaultBranch: string; remoteSha: string }

/**
 * The branch the command ships: refused, with nothing written, on the default
 * branch or a detached HEAD, with no commit ahead of the remote default
 * branch, and — when the Planner is about to draft from it — with uncommitted
 * changes to tracked files. The approving run ships the head the draft was
 * written from, which the ship record pins, so it requires no clean tree.
 */
function fitBranch(deps: VibeShipDeps, requireClean: boolean): Fit {
  const remote = deps.remoteDefault(deps.cwd)
  if (!remote) refuse('The remote default branch could not be resolved (`git ls-remote origin HEAD` failed).')
  const { branch: defaultBranch, sha: remoteSha } = remote as { branch: string; sha: string }
  const branch = tryGit(deps.cwd, ['symbolic-ref', '--short', '-q', 'HEAD']) ?? ''
  if (branch === '') refuse('The checkout is on a detached HEAD: run `vinaya vibe ship` from the branch to ship.')
  if (branch === defaultBranch) {
    refuse(
      `The checkout is on the default branch \`${defaultBranch}\`: run \`vinaya vibe ship\` from the branch to ship.`
    )
  }
  const dirty = requireClean ? git(deps.cwd, ['status', '--porcelain', '--untracked-files=no']) : ''
  if (dirty !== '') refuse('The branch carries uncommitted changes to tracked files: commit them first.')
  if (tryGit(deps.cwd, ['cat-file', '-e', `${remoteSha}^{commit}`]) === null) {
    git(deps.cwd, ['fetch', '--no-tags', 'origin', defaultBranch])
  }
  const head = git(deps.cwd, ['rev-parse', 'HEAD'])
  const ahead = Number(git(deps.cwd, ['rev-list', '--count', `${remoteSha}..${head}`]))
  if (!(ahead > 0)) refuse(`The branch \`${branch}\` has no commit ahead of the default branch \`${defaultBranch}\`.`)
  const base = git(deps.cwd, ['merge-base', remoteSha, head])
  return { branch, head, base, defaultBranch, remoteSha }
}

function recordPath(deps: VibeShipDeps, draft: string): string {
  return join(deps.runtimeDir(), 'vibe-ship', `${draft}.json`)
}

type DraftTask = { title: string; body: string; labels: string[] }
type StoredDraft = { singleIssue?: boolean; head?: string; tasks: DraftTask[] }

/** Calls one planner tool and refuses with `what` and the tool's own refusal when it refuses. */
async function callPlanner(seat: PlannerSeatClient, tool: string, args: Record<string, unknown>, what: string) {
  const answer = await seat.call(tool, args)
  if (!answer.ok) refuse(`${what}: ${answer.message}`)
  return (answer as Extract<PlannerCall, { ok: true }>).result
}

/** The checks a vibe Issue's draft must pass before it is shown for approval or published. */
async function checkDraft(seat: PlannerSeatClient, draftName: string, changed: readonly string[]) {
  const read = await callPlanner(
    seat,
    'plan_draft_read',
    { tranche: draftName },
    `The Planner stored no draft named \`${draftName}\``
  )
  const draft = read.draft as StoredDraft
  const fingerprint = String(read.fingerprint)
  const problems: string[] = []
  if (draft.singleIssue !== true) problems.push('the draft is not marked as a single Issue')
  if (draft.tasks.length !== 1) problems.push('the draft does not hold exactly one task')
  const task = draft.tasks[0] as DraftTask
  if (task && !task.labels.includes(label('vibe')))
    problems.push(`the Issue does not carry the \`${label('vibe')}\` label`)
  const surface = task ? parseIssueSurface(task.body) : null
  if (surface && !surface.ok) problems.push(`the Issue's Surface does not parse: ${surface.errors.join('; ')}`)
  else if (surface?.ok) {
    const scope = checkSurfaceScope(changed, surface.value, [])
    if (!scope.ok) problems.push(`the Issue's Surface does not cover \`${scope.violation.path}\``)
  }
  // The light record carries no Test plan: the whole-draft check below judges what it does carry.
  if (problems.length > 0) refuse(`The drafted Issue is not a vibe Issue for this branch: ${problems.join('; ')}.`)
  // The whole-draft check, run at the stored draft's fingerprint, is the draft's only gate: it also records
  // the pass the planner tools read before they approve and publish a vibe draft.
  const whole = await callPlanner(
    seat,
    'plan_draft_check',
    { tranche: draftName },
    `The drafted Issue \`${draftName}\` has a blocking finding in its whole-draft check`
  )
  if (String(whole.fingerprint) !== fingerprint) {
    refuse(`The draft was checked at ${String(whole.fingerprint)}, its stored fingerprint is ${fingerprint}.`)
  }
  return { task, fingerprint, head: draft.head }
}

export type Registry = readonly { name: string; path: string }[]

/** The short record the Planner writes: its title, what changed and why, and its outcomes. */
export type ShortRecord = { title: string; summary: string; objectives: string[] }

/**
 * One line of the Planner's body as account text, or null for a line the command writes itself: a heading, the
 * Project line, a Data sources line, a Surface `in:`/`out:` line. A Boundary line keeps only its account — its marker, its pinned files and
 * its `Out:` clause go — since the command composes the Issue's one Boundary from the diff.
 */
function accountLine(line: string): string | null {
  const text = line.trim()
  if (
    text === '' ||
    /^#{1,6}\s/.test(text) ||
    /^\*\*Project:?\*\*/i.test(text) ||
    /^\*\*Data sources\*\*/i.test(text) ||
    /^(?:in|out)\s*:/i.test(text)
  ) {
    return null
  }
  const boundary = /^\*\*Boundary\*\*\s*[—–-]?\s*(.*)$/i.exec(text)
  if (!boundary) return text
  const account = (boundary[1] as string).split(/\b(?:Pinned files|Out)\s*:/i)[0]?.trim() ?? ''
  return account === '' ? null : account
}

/** Reads a stored task's title and body as the short record, or names what the Planner left out. */
export function readShortRecord(task: DraftTask | undefined): ShortRecord {
  if (!task) return refuse('The Planner stored a draft with no task.')
  const objectives: string[] = []
  const summary: string[] = []
  for (const line of task.body.split('\n')) {
    const outcome = /^O\d+\.\s+(\S.*)$/.exec(line.trim())
    if (outcome) {
      objectives.push((outcome[1] as string).trim())
      continue
    }
    const account = accountLine(line)
    if (account !== null) summary.push(account)
  }
  const problems: string[] = []
  if (task.title.trim() === '') problems.push('no title')
  if (summary.length === 0) problems.push('no lines on what changed and why')
  if (objectives.length < 1 || objectives.length > MAX_LIGHT_OBJECTIVES) {
    problems.push(`${objectives.length} outcome sentences (one to ${MAX_LIGHT_OBJECTIVES} are needed)`)
  }
  if (problems.length > 0) refuse(`The Planner's short record is incomplete: ${problems.join('; ')}.`)
  return { title: task.title.trim(), summary: summary.join(' '), objectives }
}

/** The registered projects owning the changed paths: each path belongs to the registered project with the longest path prefix of it. */
function projectLine(registry: Registry, changed: readonly string[]): string {
  const rows = registry.map((row) => ({
    name: row.name.trim(),
    path: row.path.replace(/^\.\//, '').replace(/\/+$/, '')
  }))
  const owned = new Set<string>()
  for (const file of changed) {
    let best: { name: string; length: number } | null = null
    for (const row of rows) {
      const root = row.path === '.' || row.path === ''
      const covers = root || file === row.path || file.startsWith(`${row.path}/`)
      const length = root ? 0 : row.path.length
      if (covers && (best === null || length > best.length)) best = { name: row.name, length }
    }
    if (best) owned.add(best.name)
  }
  if (owned.size === 0) {
    return refuse('No registered project owns a changed path: the project registry (`.vinaya/projects.md`) names none.')
  }
  return [...owned].sort().join(', ')
}

/** The Surface `in:` globs of the changed paths: each one's directory, and `*` for a file at the repository root. */
function surfaceGlobs(changed: readonly string[]): string[] {
  return [...new Set(changed.map((file) => (file.includes('/') ? dirname(file) : '*')))].sort()
}

/**
 * The light vibe Issue's body, composed from the Planner's short record and the
 * branch diff: the Project line, the objectives, the Surface, and the Boundary
 * holding the record's account and the pinned files.
 */
export function composeVibeBody(input: {
  record: ShortRecord
  registry: Registry
  changed: readonly string[]
}): string {
  // The pinned files come from the diff alone: a path the Planner backticks in its account (an example, a
  // neighbour) is left as plain text, so the Boundary never pins a file the branch does not change.
  const account = input.record.summary
    .replace(/`([^`\s]*\/[^`\s]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  const boundary = /[.!?]$/.test(account) ? account : `${account}.`
  return [
    `**Project:** ${projectLine(input.registry, input.changed)}`,
    '',
    '## Objectives',
    '',
    ...input.record.objectives.map((objective, i) => `O${i + 1}. ${objective}`),
    '',
    '## Surface',
    '',
    `in: ${surfaceGlobs(input.changed).join(', ')}`,
    'out: node_modules',
    '',
    `**Boundary** — ${boundary} Pinned files: ${input.changed.map((file) => `\`${file}\``).join(', ')}.`,
    ''
  ].join('\n')
}

/** Reads the Planner's short record and stores, under the same name, the light vibe draft composed from it and the diff. */
async function composeAndStore(
  seat: PlannerSeatClient,
  draftName: string,
  registry: Registry,
  changed: readonly string[],
  fit: Fit
): Promise<void> {
  const read = await callPlanner(
    seat,
    'plan_draft_read',
    { tranche: draftName },
    `The Planner stored no draft named \`${draftName}\``
  )
  const stored = read.draft as StoredDraft & Record<string, unknown>
  const record = readShortRecord(stored.tasks[0])
  const body = composeVibeBody({ record, registry, changed })
  await callPlanner(
    seat,
    'plan_draft_submit',
    {
      ...stored,
      revision: fit.remoteSha,
      head: fit.head,
      singleIssue: true,
      tasks: [{ number: 1, issue: null, title: record.title, body, labels: [label('vibe')] }],
      scope: []
    },
    `Storing the composed draft \`${draftName}\` was refused`
  )
}

/**
 * The published Issue the branch's earlier shipping recorded — in its ship
 * record, or in the draft stored under its name — or `null`. Read before the
 * Planner starts, so no later approving run publishes a second Issue.
 */
async function recordedIssue(deps: VibeShipDeps, draft: string): Promise<number | null> {
  const path = recordPath(deps, draft)
  if (existsSync(path)) {
    try {
      const issue = (JSON.parse(readFileSync(path, 'utf8')) as ShipRecord).issue
      if (typeof issue === 'number') return issue
    } catch {
      // An unreadable record names no Issue; the stored draft below still can.
    }
  }
  const seat = deps.planner(deps.cwd)
  try {
    const answer = await seat.call('plan_draft_read', { tranche: draft })
    if (!answer.ok) return null
    const stored = answer.result.draft as StoredDraft | undefined
    const issue = (stored?.tasks?.[0] as { issue?: number | null } | undefined)?.issue
    return typeof issue === 'number' ? issue : null
  } finally {
    seat.close()
  }
}

function plannerPrompt(deps: VibeShipDeps, fit: Fit, draft: string, changed: readonly string[], diff: string): string {
  return [
    `You are the Vinaya Planner. Run \`${deps.doctrineCommand()}\` and read its output first, including its section on writing a vibe Issue from a finished diff.`,
    '',
    `Write the short record of the finished branch \`${fit.branch}\`, from its diff against the default branch \`${fit.defaultBranch}\` below.`,
    `- Submit it with \`plan_draft_submit\` as a one-task draft marked \`singleIssue: true\`, stored under the name \`${draft}\`, with revision \`${fit.remoteSha}\` and head \`${fit.head}\` (the \`head\` field of the draft, the branch's head commit), and the \`${label('vibe')}\` label on its task.`,
    "- The task's title is `Type(scope): Description`, which names its type. Its body holds only a few lines on what changed and why, then one to three outcome sentences, each on its own line as `O1. …`, `O2. …`, `O3. …`, one per behavior the diff changes.",
    '- Write no Project, Surface, Boundary, Test plan or other section: the command fills them in from the diff, stores the finished draft and runs the whole-draft check.',
    '- Stop once the draft is submitted. You hold no approval or publish tool: the Principal approves and publishes by running the command again.',
    '',
    'Changed paths:',
    ...changed.map((path) => `- ${path}`),
    '',
    'Diff:',
    '```diff',
    diff,
    '```'
  ].join('\n')
}

async function draftAndReview(deps: VibeShipDeps, agent: 'claude' | 'codex'): Promise<VibeShipResult> {
  const fit = fitBranch(deps, true)
  const draft = vibeDraftName(fit.branch)
  const published = await recordedIssue(deps, draft)
  if (published !== null) {
    refuse(
      `The branch \`${fit.branch}\` already has Issue #${published} published from its draft \`${draft}\`: ship no second Issue for it.`
    )
  }
  // The commit to ship is judged alone, before the Planner starts: an uncommitted file beside it is not shipped,
  // so it changes nothing in the answer.
  const fastChecks = await deps.vibeCheck(deps.cwd)
  if (!fastChecks.ok) {
    refuse(
      `The commit to ship ${fit.head} fails its checks, so no Planner started. Every finding:\n${formatVibeCheck(fastChecks)}`
    )
  }
  deps.out(formatVibeCheck(fastChecks))
  // An earlier ship record goes before the Planner starts: while it runs, no
  // record exists that an approving run could act on.
  rmSync(recordPath(deps, draft), { force: true })
  const changed = git(deps.cwd, ['diff', '--name-only', fit.base, fit.head, '--']).split('\n').filter(Boolean)
  const diff = git(deps.cwd, ['diff', '--no-ext-diff', '--no-textconv', fit.base, fit.head, '--'])
  const prompt = plannerPrompt(deps, fit, draft, changed, diff)
  const scratch = mkdtempSync(join(tmpdir(), 'vinaya-vibe-ship-'))
  let handle: Awaited<ReturnType<typeof dispatchRole>>
  try {
    const promptFile = join(scratch, 'planner-prompt.md')
    writeFileSync(promptFile, prompt)
    handle = await deps.dispatch('planner', agent, prompt, {
      promptFile,
      cwd: deps.cwd,
      plannerSeat: deps.plannerSeat()
    })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  if (handle.failureReason) refuse(`The Planner dispatch on ${agent} failed: ${handle.failureReason}.`)
  const seat = deps.planner(deps.cwd)
  let checked: Awaited<ReturnType<typeof checkDraft>>
  try {
    await composeAndStore(seat, draft, deps.projects(deps.cwd), changed, fit)
    checked = await checkDraft(seat, draft, changed)
  } finally {
    seat.close()
  }
  const { task, fingerprint } = checked
  const record: ShipRecord = {
    draft,
    branch: fit.branch,
    head: fit.head,
    base: fit.remoteSha,
    defaultBranch: fit.defaultBranch,
    agent
  }
  const path = recordPath(deps, draft)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  return {
    kind: 'stopped',
    message: [
      `The draft \`${draft}\` passed the whole-draft check. Fingerprint: ${fingerprint}`,
      '',
      `Title: ${task.title}`,
      `Labels: ${task.labels.join(', ')}`,
      '',
      task.body,
      '',
      'To approve this Issue, publish it and open the pull request, run:',
      `  vinaya vibe ship --approve ${fingerprint}`
    ].join('\n')
  }
}

/** Adds a throwaway worktree with git hooks off, runs `work` in it, and removes it afterwards. */
function withWorktree<T>(cwd: string, addArgs: readonly string[], work: (path: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'vinaya-vibe-ship-'))
  const path = join(root, 'checkout')
  let added = false
  try {
    git(cwd, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', ...addArgs.slice(0, -1), path, ...addArgs.slice(-1)])
    added = true
    return work(path)
  } finally {
    if (added) tryGit(cwd, ['worktree', 'remove', '--force', path])
    rmSync(root, { recursive: true, force: true })
  }
}

/** The value of a brief header field (`**For:** …`), or `null`. */
function briefField(brief: string, field: string): string | null {
  const match = new RegExp(`^\\*\\*${field}:\\*\\*\\s*(.+)$`, 'm').exec(brief)
  return match?.[1]?.trim() ?? null
}

/** The pull request title the frozen brief's Deliverable names, else the Issue's own title. */
function pullRequestTitle(brief: string, issueTitle: string): string {
  const match = /PR title \(exact\): `(.+)`\s*$/m.exec(brief)
  return match?.[1] ?? issueTitle
}

/**
 * The pull request report body for a shipped branch, in the report template's
 * anchored form, with an empty Evidence block the report program fills.
 *
 * When the hook left a deferred-tests record for the pushed commit, the Test plan carries the one required-CI line
 * that names its check, which the report program reports as pending on that commit, never as passed. The line comes
 * from the record the push left, never from the setting: no record, no line.
 */
export function vibePullRequestBody(input: {
  issue: number
  brief: string
  issueBody: string
  deferred?: DeferredTestsRecord | null
}): string {
  const plan = parseIssueTestPlan(input.issueBody)
  const lines = [
    ...(plan.ok && plan.value.kind === 'commands' ? plan.value.lines : []),
    ...(input.deferred ? [readyCiPlanCommand(input.deferred)] : [])
  ]
  const testPlan = lines.length > 0 ? ['```', ...lines, '```'].join('\n') : 'Test Plan: unit-tests-only'
  const tier = briefField(input.brief, 'Tier') ?? '1'
  return [
    '<!-- VINAYA:CLOSES:START -->',
    `Closes #${input.issue}`,
    '<!-- VINAYA:CLOSES:END -->',
    '',
    `**For:** ${briefField(input.brief, 'For') ?? 'an interactive coding agent, pair-programmed with the Principal'}`,
    '<!-- VINAYA:PROJECT:START -->',
    `**Project:** ${briefField(input.brief, 'Project') ?? 'vinaya'}`,
    '<!-- VINAYA:PROJECT:END -->',
    '',
    '## Decisions',
    '',
    '- Written after the work: the branch was finished in a pair-programming session the Principal watched, and its Issue was drafted from the finished diff, checked as a whole and approved by the Principal before this pull request opened.',
    '',
    '## Test plan',
    '',
    '<!-- VINAYA:TEST-PLAN:START -->',
    testPlan,
    '<!-- VINAYA:TEST-PLAN:END -->',
    '',
    '## Evidence',
    '',
    '<!-- VINAYA:EVIDENCE:START -->',
    '<!-- VINAYA:EVIDENCE:END -->',
    '',
    '## Scope',
    '',
    "The change is the finished branch's diff, inside the Surface its Issue names.",
    '',
    '<!-- VINAYA:TIER:START -->',
    `**Tier:** ${tier}`,
    '<!-- VINAYA:TIER:END -->',
    ''
  ].join('\n')
}

function programFailure(name: string, result: ProgramRun): string {
  return `\`vinaya-${name}\` failed (exit ${result.status}): ${(result.stderr || result.stdout).trim()}`
}

/**
 * The environment variables every agent session `dispatchRole` starts carries.
 * The approving run refuses under any of them, so a dispatched agent — the
 * Planner this command starts included — never runs the Principal's step.
 */
export const DISPATCHED_SESSION_MARKERS = ['VINAYA_ROLE', 'VINAYA_DRIVER_PID'] as const

function writeRecord(path: string, record: ShipRecord): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
}

async function approveAndShip(deps: VibeShipDeps, fingerprint: string): Promise<VibeShipResult> {
  const marker = DISPATCHED_SESSION_MARKERS.find((name) => (deps.env[name] ?? '') !== '')
  if (marker !== undefined) {
    refuse(
      `The approving run is the Principal's own step and refuses inside a dispatched agent session (${marker} is set).`
    )
  }
  const fit = fitBranch(deps, false)
  const draft = vibeDraftName(fit.branch)
  const path = recordPath(deps, draft)
  if (!existsSync(path))
    refuse(`No checked draft is recorded for \`${fit.branch}\`: run \`vinaya vibe ship --agent <claude|codex>\` first.`)
  const record = JSON.parse(readFileSync(path, 'utf8')) as ShipRecord
  // Once the Issue is published the branch may move forward from the drafted head; the head the pull
  // request ships is recorded on its own, so every later resume ships that same head.
  if (record.shippedHead === undefined && record.head !== fit.head) {
    if (record.issue === undefined) {
      refuse(`The branch moved since its Issue was drafted (${record.head} then, ${fit.head} now): draft it again.`)
    }
    if (tryGit(deps.cwd, ['merge-base', '--is-ancestor', record.head, fit.head]) === null) {
      refuse(
        `The branch no longer descends from the head its Issue was drafted at (${record.head}; now ${fit.head}): ship that head again from its branch.`
      )
    }
  }
  const shippedHead = record.shippedHead ?? fit.head
  const shipFit: Fit = { ...fit, head: shippedHead }
  const actor = deps.readActor()
  if (!isPrincipal(actor, deps.principals())) {
    refuse(`Only a configured Principal can approve and publish a vibe Issue (${actor ?? 'no forge identity'}).`)
  }
  const changed = git(deps.cwd, ['diff', '--name-only', fit.base, shippedHead, '--']).split('\n').filter(Boolean)
  const seat = deps.planner(deps.cwd)
  let task: DraftTask
  try {
    const checked = await checkDraft(seat, draft, changed)
    task = checked.task
    if (checked.head !== record.head) {
      refuse(
        `The stored draft's head (${checked.head ?? 'none'}) is not the head its ship record pins (${record.head}): draft it again.`
      )
    }
    if (fingerprint !== checked.fingerprint) {
      refuse(`The fingerprint ${fingerprint} is not the stored draft's (${checked.fingerprint}).`)
    }
    if (record.issue === undefined) {
      await callPlanner(seat, 'plan_approve', { tranche: draft, fingerprint }, 'The approval was refused')
      const published = await callPlanner(seat, 'plan_publish', { tranche: draft }, 'Publishing the Issue was refused')
      const issue = (published.tasks as { issue?: number }[] | undefined)?.[0]?.issue
      if (typeof issue !== 'number') refuse('Publishing reported no Issue.')
      record.issue = issue
      writeRecord(path, record)
    }
  } finally {
    seat.close()
  }
  const n = record.issue as number
  const resume = `run \`vinaya vibe ship --approve ${fingerprint}\` again to resume from this step.`
  const after = (step: string) => `Issue #${n} is published; ${step} When it is fixed, ${resume}`

  // The brief is frozen from a detached checkout at the remote default
  // branch's tip, which the freshness step accepts unchanged.
  if (record.brief === undefined) {
    git(deps.cwd, ['fetch', '--no-tags', 'origin', fit.defaultBranch])
    const tip = deps.remoteDefault(deps.cwd)
    if (!tip) refuse(after('the remote default branch could not be resolved to freeze its brief.'))
    const frozen = withWorktree(deps.cwd, ['--detach', (tip as { sha: string }).sha], (checkout) =>
      deps.runProgram('task-brief', ['--issue', String(n)], checkout)
    )
    if (frozen.status !== 0) refuse(after(`freezing its brief failed: ${programFailure('task-brief', frozen)}.`))
    record.brief = frozen.stdout
    writeRecord(path, record)
  }

  if (record.pullRequest === undefined) {
    // From the first push attempt on, every resume ships this same head.
    if (record.shippedHead === undefined) {
      record.shippedHead = shippedHead
      writeRecord(path, record)
    }
    const opened = openPullRequest(deps, { n, fit: shipFit, brief: record.brief as string, task, after })
    record.pullRequest = /https?:\/\/\S+/.exec(opened)?.[0] ?? opened.trim()
    writeRecord(path, record)
  }
  const link = record.pullRequest

  let marking = `This session's Log run is already marked with Issue #${n}.`
  if (record.marked !== true) {
    // The same work reference the review's run records, so the session and the review read as one Issue's work.
    const repository = deps.readRepository()
    const workRef = repository === undefined ? String(n) : `${repository}#${n}`
    const mark = deps.markSession(workRef, VIBE_WORKFLOW, deps.cwd)
    marking =
      mark.status === 0
        ? `Marked this session's Log run with Issue #${n} and workflow \`${VIBE_WORKFLOW}\`.`
        : `Marking this session's Log run failed; the Issue and pull request stay as they are: ${(mark.stderr || mark.stdout).trim()}`
    if (mark.status === 0) {
      record.marked = true
      writeRecord(path, record)
    }
  }
  const reviewing = await reviewPullRequest(deps, { record, link, branch: `task/issue-${n}`, head: shippedHead, path })
  // After the reviews, one read of the required checks on the pushed commit: the code host may let a person merge
  // with red tests, so these closing lines are what tell them. A check still running is printed, never waited for.
  const pr = Number(/\/pull\/(\d+)/.exec(link)?.[1])
  let checks: RequiredChecksState
  if (!(Number.isInteger(pr) && pr > 0)) checks = { state: 'unreadable', reason: `no pull request number in ${link}` }
  else {
    try {
      checks = await deps.requiredChecks(pr, shippedHead)
    } catch (error) {
      checks = { state: 'unreadable', reason: error instanceof Error ? error.message : String(error) }
    }
  }
  return {
    kind: 'opened',
    message: [
      `Published Issue #${n} and opened ${link}`,
      marking,
      reviewing,
      requiredChecksMessage(shippedHead, checks)
    ].join('\n')
  }
}

/**
 * Waits, within the review's own bound, for the pull request head's secret
 * scan to have a workflow run, then runs the review with the agent the draft
 * was made with. The ship record goes only once the review is posted or no
 * agent is recorded; a refusal keeps it, so running `--approve` again retries.
 */
async function reviewPullRequest(
  deps: VibeShipDeps,
  input: { record: ShipRecord; link: string; branch: string; head: string; path: string }
): Promise<string> {
  const { record, link, branch, head, path } = input
  const pr = Number(/\/pull\/(\d+)/.exec(link)?.[1])
  const number = Number.isInteger(pr) && pr > 0 ? String(pr) : '<pr>'
  const command = (agent: string) => `vinaya vibe review ${number} --agent ${agent}`
  if (record.agent === undefined || number === '<pr>') {
    rmSync(path, { force: true })
    return record.agent === undefined
      ? `No agent is recorded for this draft, so no review ran. To review, run: ${command('<claude|codex>')}`
      : `The pull request number could not be read from ${link}, so no review ran. To review, run: ${command(record.agent)}`
  }
  const resume = `To resume the review, run: ${command(record.agent)}`
  let waited = 0
  for (;;) {
    let state: 'absent' | 'present'
    try {
      state = await deps.scanState(pr, branch, head)
    } catch (error) {
      return `The secret scan could not be read (${error instanceof Error ? error.message : String(error)}); no review ran. ${resume}`
    }
    if (state !== 'absent') break
    if (waited >= SECRET_SCAN_WAIT_BOUND_MS) {
      return `The secret scan has not started for ${head} after waiting; no review ran. ${resume}`
    }
    await deps.sleep(SECRET_SCAN_WAIT_INTERVAL_MS)
    waited += SECRET_SCAN_WAIT_INTERVAL_MS
  }
  const review = await deps.review(pr, record.agent)
  if (review.kind === 'posted') {
    rmSync(path, { force: true })
    return `Review: ${review.message}`
  }
  return `The review was refused: ${review.message}\n${resume}`
}

/**
 * Pushes the shipped head as `task/issue-<n>`, fills the report's evidence and
 * opens the pull request, from a throwaway worktree on a local branch of that
 * name. A local branch of that name the command did not create is refused and
 * left alone; the one it created is deleted afterwards.
 */
function openPullRequest(
  deps: VibeShipDeps,
  {
    n,
    fit,
    brief,
    task,
    after
  }: { n: number; fit: Fit; brief: string; task: DraftTask; after: (step: string) => string }
): string {
  const branch = `task/issue-${n}`
  if (tryGit(deps.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) !== null) {
    refuse(after(`a local branch \`${branch}\` already exists here; delete or rename it.`))
  }
  try {
    return withWorktree(deps.cwd, ['-b', branch, fit.head], (checkout) => {
      // Its own install, never links to the checkout's: a linked workspace package resolves into the checkout,
      // so the push's test selection would read files outside the commit it tests.
      const install = deps.install(checkout)
      if (install.status !== 0)
        refuse(after(`installing its dependencies failed: ${programFailure('bun install', install)}.`))
      // The ship marker asks the hook to leave the selected tests to required CI for this one push; it goes when
      // the push ends, however it ends. Whether the hook deferred is read from the record it left, never assumed.
      const runId = shipRunId(n)
      beginShipDeferral(checkout, deps.processIdentity(), { branch, head: fit.head, runId })
      try {
        git(checkout, ['push', 'origin', `${fit.head}:refs/heads/${branch}`])
      } catch (error) {
        refuse(after(`pushing \`${branch}\` failed: ${error instanceof Error ? error.message : String(error)}.`))
      } finally {
        endShipDeferral(checkout)
      }
      const recorded = readDeferredTestsRecord(checkout, { head: fit.head, runId })
      const deferred = recorded?.kind === 'ship' && recorded.branch === branch ? recorded : null
      const bodyFile = join(dirname(checkout), 'pull-request-body.md')
      writeFileSync(bodyFile, vibePullRequestBody({ issue: n, brief, issueBody: task.body, deferred }))
      const report = deps.runProgram('pr-report', ['--write', bodyFile], checkout)
      if (report.status !== 0) refuse(after(`filling the evidence failed: ${programFailure('pr-report', report)}.`))
      const create = deps.runProgram(
        'pr',
        [
          'create',
          '--title',
          pullRequestTitle(brief, task.title),
          '--body-file',
          bodyFile,
          '--base',
          fit.defaultBranch,
          '--head',
          branch
        ],
        checkout
      )
      if (create.status !== 0) refuse(after(`opening the pull request failed: ${programFailure('pr', create)}.`))
      return create.stdout
    })
  } finally {
    // Only a branch this call created: the check above refused an existing one.
    tryGit(deps.cwd, ['branch', '-D', branch])
  }
}

/** Runs one invocation of `vinaya vibe ship`: draft and review on `--agent`, or approve and ship on `--approve`. */
export async function runVibeShip(input: VibeShipInput, deps: VibeShipDeps = LIVE): Promise<VibeShipResult> {
  try {
    return 'agent' in input ? await draftAndReview(deps, input.agent) : await approveAndShip(deps, input.approve)
  } catch (error) {
    return { kind: 'refused', message: error instanceof Error ? error.message : String(error) }
  }
}
