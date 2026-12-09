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

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ghApiGet } from '@harness/kernel/adapters/code-host/github/gh.js'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths.js'
import { resolveTrustedPrincipals } from '@harness/workflow/integration/config/compose.js'
import {
  type PlannerOperations,
  realPlannerOperations
} from '@harness/workflow/thinking/planner/tools/planner-tools.js'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { label } from '@harness/workflow/tools/task-contract/forge/labels.js'
import {
  checkSurfaceScope,
  parseIssueSurface,
  parseIssueTestPlan
} from '@harness/workflow/tools/task-contract/issue-validation.js'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label.js'
import { cliEntryFor, programInvocation } from '@harness/workflow/tools/programs.js'
import { dispatchRole, type PlannerSeatRegistration } from '../dispatch/dispatch.js'

/** The workflow name a shipped session's Log run is marked with. */
export const VIBE_WORKFLOW = 'vibe'

/** The planner tools the dispatched Planner never holds: only the command's second invocation approves and publishes. */
export const WITHHELD_PLANNER_TOOLS = ['plan_approve', 'plan_publish'] as const

export type VibeShipInput = { agent: 'claude' | 'codex' } | { approve: string }
export type VibeShipResult = { kind: 'stopped' | 'opened' | 'refused'; message: string }

type ProgramRun = { status: number; stdout: string; stderr: string }

/** What one shipped branch's first invocation recorded, read back by the second. */
type ShipRecord = { draft: string; branch: string; head: string; base: string; defaultBranch: string }

export type VibeShipDeps = {
  /** The person's checkout the command runs in. */
  cwd: string
  /** The runtime folder the draft name's ship record is kept in. */
  runtimeDir: () => string
  remoteDefault: (cwd: string) => { branch: string; sha: string } | null
  ops: Pick<PlannerOperations, 'readPlanDraft' | 'planReviewStatus' | 'approvePlanReview' | 'publishPlan'>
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

const LIVE: VibeShipDeps = {
  cwd: process.cwd(),
  runtimeDir: runtimeDirForThisRepo,
  remoteDefault: (cwd) => resolveRemoteDefaultBranch(cwd),
  ops: realPlannerOperations,
  dispatch: dispatchRole,
  plannerSeat: () => {
    const server = programInvocation('task-tools-serve', ['--seat', 'planner'])
    return { command: server.command, args: server.argv, withheldTools: WITHHELD_PLANNER_TOOLS }
  },
  doctrineCommand: () => `${process.execPath} ${cliEntryFor()} doctrine --role planner --print`,
  readActor: () => {
    try {
      return ghApiGet<{ login: string }>('user').login
    } catch {
      return null
    }
  },
  principals: () => resolveTrustedPrincipals(),
  runProgram: (name, args, cwd) => {
    const invocation = programInvocation(name, args)
    return run(invocation.command, invocation.argv, cwd)
  },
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
 * branch or a detached HEAD, with uncommitted changes to tracked files, or
 * with no commit ahead of the remote default branch.
 */
function fitBranch(deps: VibeShipDeps): Fit {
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
  const dirty = git(deps.cwd, ['status', '--porcelain', '--untracked-files=no'])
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

/** The checks a vibe Issue's draft must pass before it is shown for approval or published. */
function checkDraft(deps: VibeShipDeps, draftName: string, changed: readonly string[]) {
  const read = deps.ops.readPlanDraft(draftName)
  if (!read.ok) refuse(`The Planner stored no draft named \`${draftName}\`: ${read.message}`)
  const { draft, fingerprint } = read as Extract<typeof read, { ok: true }>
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
  const status = deps.ops.planReviewStatus(draftName)
  if (!status.ok)
    refuse(`The draft's review status could not be read: ${status.findings.map((f) => f.message).join('; ')}`)
  const review = (status as Extract<typeof status, { ok: true }>).status
  return { task, fingerprint, review }
}

function plannerPrompt(deps: VibeShipDeps, fit: Fit, draft: string, changed: readonly string[], diff: string): string {
  return [
    `You are the Vinaya Planner. Run \`${deps.doctrineCommand()}\` and read its output first, including its section on writing a vibe Issue from a finished diff.`,
    '',
    `Write one vibe Issue for the finished branch \`${fit.branch}\`, from its diff against the default branch \`${fit.defaultBranch}\` below.`,
    `- Submit it with \`plan_draft_submit\` as a one-task draft marked \`singleIssue: true\`, stored under the name \`${draft}\`, with revision \`${fit.remoteSha}\`.`,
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
  const fit = fitBranch(deps)
  const draft = vibeDraftName(fit.branch)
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
  const { task, fingerprint, review } = checkDraft(deps, draft, changed)
  if (!review.approved) {
    const open = review.openFindings.map((f) => `- open finding ${f.id}, review question ${f.question}`)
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

async function approveAndShip(deps: VibeShipDeps, fingerprint: string): Promise<VibeShipResult> {
  const fit = fitBranch(deps)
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
  const { task, fingerprint: stored, review } = checkDraft(deps, draft, changed)
  if (fingerprint !== stored) refuse(`The fingerprint ${fingerprint} is not the stored draft's (${stored}).`)
  if (!review.approved) refuse(`The plan review has not approved the draft \`${draft}\` at ${stored}.`)
  const approved = deps.ops.approvePlanReview({ tranche: draft, fingerprint })
  if (!approved.ok) refuse(`The approval was refused: ${approved.findings.map((f) => f.message).join('; ')}`)
  const published = await deps.ops.publishPlan({ tranche: draft })
  if (!published.ok) refuse(`Publishing the Issue was refused: ${published.findings.map((f) => f.message).join('; ')}`)
  const issue = (published as Extract<typeof published, { ok: true }>).tasks[0]?.issue
  if (issue === undefined) refuse('Publishing reported no Issue.')
  const n = issue as number
  const after = (step: string) => `Issue #${n} is published; ${step}`

  // The brief is frozen from a detached checkout at the remote default
  // branch's tip, which the freshness step accepts unchanged.
  git(deps.cwd, ['fetch', '--no-tags', 'origin', fit.defaultBranch])
  const tip = deps.remoteDefault(deps.cwd)
  if (!tip) refuse(after('the remote default branch could not be resolved to freeze its brief.'))
  const frozen = withWorktree(deps.cwd, ['--detach', (tip as { sha: string }).sha], (checkout) =>
    deps.runProgram('task-brief', ['--issue', String(n)], checkout)
  )
  if (frozen.status !== 0) refuse(after(`freezing its brief failed: ${programFailure('task-brief', frozen)}`))
  const brief = frozen.stdout

  const branch = `task/issue-${n}`
  let opened: string
  try {
    opened = openPullRequest(deps, { n, branch, fit, brief, task, after })
  } finally {
    // The local task branch only carried the push; the person's own branch stays theirs.
    tryGit(deps.cwd, ['branch', '-D', branch])
  }
  const link = /https?:\/\/\S+/.exec(opened)?.[0] ?? opened.trim()
  rmSync(path, { force: true })

  const mark = deps.markSession(String(n), VIBE_WORKFLOW, deps.cwd)
  const marking =
    mark.status === 0
      ? `Marked this session's Log run with Issue #${n} and workflow \`${VIBE_WORKFLOW}\`.`
      : `Marking this session's Log run failed; the Issue and pull request stay as they are: ${(mark.stderr || mark.stdout).trim()}`
  return { kind: 'opened', message: [`Published Issue #${n} and opened ${link}`, marking].join('\n') }
}

/** Pushes the shipped head as the task branch, fills the report's evidence and opens the pull request from a throwaway worktree. */
function openPullRequest(
  deps: VibeShipDeps,
  {
    n,
    branch,
    fit,
    brief,
    task,
    after
  }: { n: number; branch: string; fit: Fit; brief: string; task: DraftTask; after: (step: string) => string }
): string {
  return withWorktree(deps.cwd, ['-b', branch, fit.head], (checkout) => {
    try {
      git(checkout, ['push', 'origin', `${branch}:refs/heads/${branch}`])
    } catch (error) {
      refuse(after(`pushing \`${branch}\` failed: ${error instanceof Error ? error.message : String(error)}`))
    }
    const bodyFile = join(dirname(checkout), 'pull-request-body.md')
    writeFileSync(bodyFile, vibePullRequestBody({ issue: n, brief, issueBody: task.body }))
    const report = deps.runProgram('pr-report', ['--write', bodyFile], checkout)
    if (report.status !== 0) refuse(after(`filling the evidence failed: ${programFailure('pr-report', report)}`))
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
    if (create.status !== 0) refuse(after(`opening the pull request failed: ${programFailure('pr', create)}`))
    return create.stdout
  })
}

/** Runs one invocation of `vinaya vibe ship`: draft and review on `--agent`, or approve and ship on `--approve`. */
export async function runVibeShip(input: VibeShipInput, deps: VibeShipDeps = LIVE): Promise<VibeShipResult> {
  try {
    return 'agent' in input ? await draftAndReview(deps, input.agent) : await approveAndShip(deps, input.approve)
  } catch (error) {
    return { kind: 'refused', message: error instanceof Error ? error.message : String(error) }
  }
}
