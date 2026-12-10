/**
 * `vinaya vibe ship` — carries a branch a person finished with one interactive
 * agent through the same planned-Issue, frozen-brief and pull-request path a
 * loop task takes, across two invocations:
 *
 * 1. `--agent <claude|codex>` refuses an unfit branch, then dispatches a
 *    Planner on that vendor with the Planner's tool server minus its approval
 *    and publish tools. The Planner drafts one single-fix Issue from the
 *    branch's diff against the default branch and runs the plan review on it.
 *    When the review approved the draft, the command stops and prints the
 *    draft's fingerprint, the Issue's title and body, and the command that
 *    continues.
 * 2. `--approve <fingerprint>`, run by a forge identity on the Principal
 *    allowlist, records the approval and publishes the Issue through the real
 *    planner operations, freezes its brief from a throwaway detached checkout
 *    at the remote default branch's tip, pushes the branch as
 *    `task/issue-<n>`, fills the pull request's evidence and opens it, and
 *    marks the current session's Log run with the Issue and workflow `vibe`.
 *
 * No checkout of the person's is switched, fast-forwarded, stashed or required
 * to be clean for the brief: every step that needs another revision runs in a
 * throwaway worktree this module adds and removes.
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { ghApiGet } from '@harness/kernel/adapters/code-host/github/gh.js'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths.js'
import { resolveTrustedPrincipals } from '@harness/workflow/integration/config/compose.js'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { label } from '@harness/workflow/tools/task-contract/forge/labels.js'
import {
  checkSurfaceScope,
  parseIssueSurface,
  parseIssueTestPlan
} from '@harness/workflow/tools/task-contract/issue-validation.js'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label.js'
import { cliEntryFor, programFile } from '@harness/workflow/tools/programs.js'
import { dispatchRole, type PlannerSeatRegistration } from '../dispatch/dispatch.js'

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
  issue?: number
  brief?: string
  pullRequest?: string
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
  /** Starts the Planner's tool server, whose seat calls the real planner operations. */
  planner: (cwd: string) => PlannerSeatClient
  dispatch: typeof dispatchRole
  plannerSeat: () => PlannerSeatRegistration
  /** The command line that prints the Planner's doctrine, for the Planner's prompt. */
  doctrineCommand: () => string
  readActor: () => string | null
  principals: () => string[]
  /** Runs one of the process's programs (`task-brief`, `pr-report`, `pr`) from `cwd`. */
  runProgram: (name: string, args: readonly string[], cwd: string) => ProgramRun
  /** Runs the Log's command that marks the current session's run. */
  markSession: (workRef: string, workflow: string, cwd: string) => ProgramRun
  out: (line: string) => void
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

const LIVE: VibeShipDeps = {
  cwd: process.cwd(),
  env: process.env,
  runtimeDir: runtimeDirForThisRepo,
  remoteDefault: (cwd) => resolveRemoteDefaultBranch(cwd),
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
  runProgram: (name, args, cwd) => run('bun', [programFile(name), ...args], cwd),
  markSession: (workRef, workflow, cwd) => run('vinaya-log', ['mark', '--work', workRef, '--workflow', workflow], cwd),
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
type ReviewState = { approved: boolean; openFindings?: { id: string; question: number }[] }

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
  const plan = task ? parseIssueTestPlan(task.body) : null
  if (plan && !plan.ok) problems.push(`the Issue's Test plan does not parse: ${plan.errors.join('; ')}`)
  else if (plan?.ok && plan.value.kind === 'commands' && plan.value.principal.length > 0) {
    problems.push('the Issue carries a Principal-only Test plan item')
  }
  if (problems.length > 0) refuse(`The drafted Issue is not a vibe Issue for this branch: ${problems.join('; ')}.`)
  const status = await callPlanner(
    seat,
    'plan_review_status',
    { tranche: draftName },
    "The draft's review status could not be read"
  )
  const review = status.status as ReviewState
  return { task, fingerprint, review, head: draft.head }
}

function plannerPrompt(deps: VibeShipDeps, fit: Fit, draft: string, changed: readonly string[], diff: string): string {
  return [
    `You are the Vinaya Planner. Run \`${deps.doctrineCommand()}\` and read its output first, including its section on writing a vibe Issue from a finished diff.`,
    '',
    `Write one vibe Issue for the finished branch \`${fit.branch}\`, from its diff against the default branch \`${fit.defaultBranch}\` below.`,
    `- Submit it with \`plan_draft_submit\` as a one-task draft marked \`singleIssue: true\`, stored under the name \`${draft}\`, with revision \`${fit.remoteSha}\` and head \`${fit.head}\` (the \`head\` field of the draft, the branch's head commit).`,
    `- Give the Issue the \`${label('vibe')}\` label. Its Surface \`in:\` globs cover every changed path listed below, and its Test plan holds no \`[principal]\` item.`,
    '- Run `plan_draft_check` until it reports no blocking finding, then run the plan review with `plan_review_start`, answering findings and reviewing again until `plan_review_status` reports the current fingerprint approved.',
    '- You hold no approval or publish tool: the Principal approves and publishes by running the command again. Stop once the review approved the draft, or when it cannot.',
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
    checked = await checkDraft(seat, draft, changed)
  } finally {
    seat.close()
  }
  const { task, fingerprint, review } = checked
  if (!review.approved) {
    const open = (review.openFindings ?? []).map((f) => `- open finding ${f.id}, review question ${f.question}`)
    refuse([`The plan review has not approved the draft \`${draft}\` at ${fingerprint}.`, ...open].join('\n'))
  }
  const record: ShipRecord = {
    draft,
    branch: fit.branch,
    head: fit.head,
    base: fit.remoteSha,
    defaultBranch: fit.defaultBranch
  }
  const path = recordPath(deps, draft)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  return {
    kind: 'stopped',
    message: [
      `The plan review approved the draft \`${draft}\`. Fingerprint: ${fingerprint}`,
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
 */
export function vibePullRequestBody(input: { issue: number; brief: string; issueBody: string }): string {
  const plan = parseIssueTestPlan(input.issueBody)
  const lines = plan.ok && plan.value.kind === 'commands' ? plan.value.lines : []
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
    '- Written after the work: the branch was finished in a pair-programming session the Principal watched, and its Issue was drafted from the finished diff, reviewed and approved before this pull request opened.',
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
    refuse(
      `No reviewed draft is recorded for \`${fit.branch}\`: run \`vinaya vibe ship --agent <claude|codex>\` first.`
    )
  const record = JSON.parse(readFileSync(path, 'utf8')) as ShipRecord
  if (record.head !== fit.head) {
    refuse(`The branch moved since its Issue was drafted (${record.head} then, ${fit.head} now): draft it again.`)
  }
  const actor = deps.readActor()
  if (!isPrincipal(actor, deps.principals())) {
    refuse(`Only a configured Principal can approve and publish a vibe Issue (${actor ?? 'no forge identity'}).`)
  }
  const changed = git(deps.cwd, ['diff', '--name-only', fit.base, fit.head, '--']).split('\n').filter(Boolean)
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
    if (!checked.review.approved) refuse(`The plan review has not approved the draft \`${draft}\` at ${fingerprint}.`)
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
    const opened = openPullRequest(deps, { n, fit, brief: record.brief as string, task, after })
    record.pullRequest = /https?:\/\/\S+/.exec(opened)?.[0] ?? opened.trim()
    writeRecord(path, record)
  }
  const link = record.pullRequest

  const mark = deps.markSession(String(n), VIBE_WORKFLOW, deps.cwd)
  rmSync(path, { force: true })
  const marking =
    mark.status === 0
      ? `Marked this session's Log run with Issue #${n} and workflow \`${VIBE_WORKFLOW}\`.`
      : `Marking this session's Log run failed; the Issue and pull request stay as they are: ${(mark.stderr || mark.stdout).trim()}`
  return { kind: 'opened', message: [`Published Issue #${n} and opened ${link}`, marking].join('\n') }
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
      try {
        git(checkout, ['push', 'origin', `${fit.head}:refs/heads/${branch}`])
      } catch (error) {
        refuse(after(`pushing \`${branch}\` failed: ${error instanceof Error ? error.message : String(error)}.`))
      }
      const bodyFile = join(dirname(checkout), 'pull-request-body.md')
      writeFileSync(bodyFile, vibePullRequestBody({ issue: n, brief, issueBody: task.body }))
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
