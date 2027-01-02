import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture.js'
import type { AgentVendor } from '@harness/kernel/adapters/agents/agent-vendors.js'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  BODY_CHECKS_WORKFLOW_PATH,
  buildInitOps,
  CHECKS_WORKFLOW_PATH,
  REVIEW_WORKFLOW_PATH
} from '../integration/artifacts.js'
import { EVIDENCE_SUMMARY_PREFIX, summariseNumstat } from '@harness/kernel/connectors/git/numstat'
import { FROZEN_BRIEF_V1_MARKER } from '../tools/task-contract/brief-validation'
import { runIssueChecks } from '../tools/task-contract/forge/forge-write'
import { WAIVER_LABEL_REVIEW } from '../tools/task-contract/waiver-label'
import { doctrineRepoPath } from '../tools/doctrine/doctrine-map'
import { LEGACY_DOCTRINE_ROOT } from '../tools/legacy-paths'
import { transcriptPointerPath } from '../tools/pr-report/tokens/bin/report-tokens'
import { programFile } from '../tools/programs.js'

/**
 * Every core check an installed git hook runs, with one planted fault each. A case builds a throwaway repository,
 * installs the adopter's rendering of the commit and push hooks, plants its fault, and runs a real `git commit` or
 * `git push`. The hook's command starts with `npx`; a stand-in `npx` first on the path runs this checkout's own source
 * of the named program, so git, the hook text and its arguments are real and nothing is downloaded.
 *
 * The same case without its fault is run as well: the check must then pass, so a refusal comes from the fault and from
 * nothing else in the fixture. Each variant is judged by the check's own result line, never by git's exit alone, since
 * a second red check would otherwise hide a dead one.
 *
 * The checks no hook runs have cases of their own. A check that judges an open pull request runs the command the
 * generated CI workflow runs, read from the workflow's text, with the variables that workflow sets. A check that judges
 * an Issue runs through the same check run an Issue write makes. Neither needs the network or an agent session.
 */

export type HookName = 'pre-commit' | 'pre-push'

export type Variant = 'clean' | 'faulty'

/** A throwaway repository a case plants its files in. Every path is relative to the repository root. */
export type CaseRepo = {
  root: string
  /** The fixture's own home folder, where the stand-in GitHub command line reads what it serves. */
  home: string
  /** Serve what the stand-in GitHub command line answers: open pull requests, a tranche's Issues, the trusted principals. */
  serveForge(forge: {
    issues?: unknown[]
    principals?: string[]
    pullRequests?: unknown[]
    /** What `gh pr view` answers for the pull request under judgment. */
    pullRequestView?: unknown
    /** What `gh issue view` answers for the Issue a pull request closes. */
    issueView?: unknown
    /** The comments on an Issue, in the shape the forge's REST read answers them. */
    issueComments?: unknown[]
    /** The commit every branch reference reads as on the forge. */
    refSha?: string
    /** The pull request's timeline, where a label's actor is read. */
    timeline?: unknown[]
  }): void
  /** Write a file, creating its folders; `mode` makes it executable when given. */
  write(path: string, content: string, mode?: number): void
  /** Run git inside the repository with the fixture's isolated environment; throws on a non-zero status. */
  git(...args: string[]): string
  /** Commit the working tree with the hooks off, as an earlier commit of the branch. */
  commitQuietly(message: string): void
}

export type CoreCheckCase = {
  /** The registry name of the check this case proves. */
  check: string
  /** The hook the case runs through: the commit hook for the diff-scoped checks, the push hook for the rest. */
  hook: HookName
  /** Whether the check refuses. `false` for an advisory check, whose finding is a warning that never refuses. */
  blocks: boolean
  /** A fragment of the finding the check prints for the fault. */
  finding: string
  /** The files the default branch holds, committed before the working branch is cut. */
  base?: (repo: CaseRepo) => void
  /**
   * Plant the case on the working branch. The faulty variant plants its one fault, the clean variant plants the same
   * change without it. Whatever is left uncommitted is staged by the commit hook run, and committed (with the hooks off)
   * ahead of a push.
   */
  plant: (repo: CaseRepo, variant: Variant) => void
  /** Other checks that necessarily refuse the very same fault, so git's own exit cannot tell them apart. */
  alsoRefusedBy?: readonly string[]
}

export type HookRun = {
  /** Git's own exit status for the commit or the push. */
  status: number
  output: string
  /** The run's result line for the named check, e.g. `✗ exec-bits: fail (12ms)`; `null` when the check printed none. */
  line: string | null
  /** The `warning:` and `error:` lines printed under that result line. */
  findings: string[]
}

const DEFAULT_BRANCH_NAME = 'main'
const WORKING_BRANCH_NAME = 'feature/widget'
const HOOK_BUDGET_MS = 90_000
/** Resolves to a GitHub repository for every check that reads the remote's address; nothing is ever fetched from it. */
const REMOTE_ADDRESS = 'https://github.com/acme/widget.git'
/** The folder the prose checks treat as the doctrine root, so none of them reads this checkout's own doctrine. */
const FIXTURE_DOCTRINE_ROOT = 'docs'
/** A path under the temporary folder holding the fixture; the check programs read the fixture's real path. */
const SESSION_ENV_PREFIXES = [
  'VINAYA_',
  'GIT_',
  'CLAUDE',
  'CODEX',
  'ANTHROPIC_',
  'OPENAI_',
  // A CI runner's own repository, token and run variables would point the forge reads at the real repository.
  'GITHUB_',
  'GH_',
  'RUNNER_',
  'PULL_REQUEST_'
]

/** The hook text the adopter's install writes for one hook: the same rendering `vinaya init` produces. */
export function renderedHook(hook: HookName): string {
  const op = buildInitOps({
    owner: 'acme',
    repo: 'widget',
    hookDir: '.husky',
    selfHost: null,
    ciSetup: null,
    agents: new Set<AgentVendor>()
  }).find((candidate) => candidate.kind === 'managed-block' && candidate.path.endsWith(`/${hook}`))
  if (op?.kind !== 'managed-block') throw new Error(`no ${hook} hook is generated`)
  return `#!/usr/bin/env sh\n${op.body}\n`
}

/**
 * A stand-in `npx` that understands the one shape the hooks use — `npx --yes -p <package> vinaya-check <args…>` — and
 * runs this checkout's source of the check program. Anything else is refused, so a hook that grows another command
 * cannot pass by accident.
 */
function standInNpx(checkProgram: string): string {
  return `#!/bin/sh
[ "$1" = "--yes" ] && shift
[ "$1" = "-p" ] && shift 2
program="$1"
shift
case "$program" in
  vinaya-check) exec "${process.execPath}" "${checkProgram}" "$@" ;;
  *) echo "stand-in npx: unexpected program $program" >&2; exit 99 ;;
esac
`
}

/** A stand-in GitHub command line: it serves only what a case wrote into the home folder, and every other call reads as nothing there. */
const STAND_IN_GH = `#!/bin/sh
case "$1 $2" in
  "pr list") if [ -f "$HOME/gh-pr-list.json" ]; then cat "$HOME/gh-pr-list.json"; else echo "[]"; fi ;;
  "issue list") if [ -f "$HOME/gh-issues.json" ]; then cat "$HOME/gh-issues.json"; else echo "[]"; fi ;;
  "pr view") if [ -f "$HOME/gh-pr-view.json" ]; then cat "$HOME/gh-pr-view.json"; else echo "no pull requests found" >&2; exit 1; fi ;;
  "issue view") if [ -f "$HOME/gh-issue-view.json" ]; then cat "$HOME/gh-issue-view.json"; else echo "[]"; fi ;;
  "api repos/acme/widget/issues/"[0-9]) if [ -f "$HOME/gh-issue-row.json" ]; then cat "$HOME/gh-issue-row.json"; else echo "[]"; fi ;;
  "auth status") exit 0 ;;
  "auth token") exit 1 ;;
  "api graphql") case "$*" in *"labels(first:"*) echo '{"data":{"repository":{"labels":{"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}' ;; *) echo "[]" ;; esac ;;
  "api repos/acme/widget/issues?"*) if [ -f "$HOME/gh-issue-rows.json" ]; then cat "$HOME/gh-issue-rows.json"; else echo "[]"; fi ;;
  "api repos/{owner}/{repo}/git/ref/heads/"*) if [ -f "$HOME/gh-ref-sha.txt" ]; then cat "$HOME/gh-ref-sha.txt"; else exit 1; fi ;;
  "api repos/{owner}/{repo}/issues/"*"/comments"*) if [ -f "$HOME/gh-issue-comments.json" ]; then cat "$HOME/gh-issue-comments.json"; else echo "[]"; fi ;;
  "api repos/{owner}/{repo}/issues/"*"/timeline") if [ -f "$HOME/gh-timeline.json" ]; then cat "$HOME/gh-timeline.json"; else echo "[]"; fi ;;
  "api repos/acme/widget/contents/vinaya.config.json")
    if [ -f "$HOME/gh-principals.b64" ]; then cat "$HOME/gh-principals.b64"; else echo "[]"; fi ;;
  *) echo "[]" ;;
esac
exit 0
`

/** Everything that would make git act on the checkout that runs the test, or tie the outcome to an agent session. */
function isolatedEnv(home: string, bin: string): NodeJS.ProcessEnv {
  const env = stripVinayaEnv()
  for (const key of Object.keys(env)) {
    if (SESSION_ENV_PREFIXES.some((prefix) => key.startsWith(prefix)) || key === 'BASE_SHA' || key === 'BRANCH')
      delete env[key]
    if (key === 'CI' || key === 'PR_BODY' || key === 'PR_NUMBER' || key === 'PR_LABELS') delete env[key]
  }
  return {
    ...env,
    HOME: home,
    TMPDIR: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.test',
    PATH: `${bin}:${env.PATH ?? ''}`
  }
}

/** Reads the named check's result line, and the findings printed under it, out of one run's output. */
function readCheckResult(result: { status: number; stdout: string; stderr: string }, check: string): HookRun {
  const output = `${result.stdout}\n${result.stderr}`
  const lines = output.split('\n')
  const index = lines.findIndex((line) => line.startsWith(`✓ ${check}:`) || line.startsWith(`✗ ${check}:`))
  const findings: string[] = []
  if (index >= 0) {
    for (let i = index + 1; i < lines.length && /^\s{4}(warning|error):/.test(lines[i] ?? ''); i++)
      findings.push((lines[i] as string).trim())
  }
  return { status: result.status, output, line: index >= 0 ? (lines[index] as string) : null, findings }
}

export type Fixture = {
  repo: CaseRepo
  /** Run the hook through real git: `git commit` for the commit hook, `git push` for the push hook. */
  run(hook: HookName, check: string): HookRun
  /** Run one shell command in the repository, with the fixture's environment and the given variables added. */
  runCommand(command: string, check: string, extraEnv: Record<string, string>): HookRun
  dispose(): void
}

/** The default configuration: no custom checks, and a doctrine root of the fixture's own. */
const FIXTURE_CONFIG = `${JSON.stringify({ checks: {}, proseGates: { doctrineRoot: FIXTURE_DOCTRINE_ROOT } }, null, 2)}\n`

/**
 * A throwaway repository with both hooks installed, a stand-in `npx` and GitHub command line on the path, and `origin`
 * at a GitHub address with a local folder to push to. `base` plants files on the default branch before the working
 * branch is cut from it.
 */
export function createFixture(base?: (repo: CaseRepo) => void): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'core-check-case-')))
  const work = join(root, 'work')
  const home = join(root, 'home')
  const bin = join(root, 'bin')
  const remote = join(root, 'remote.git')
  for (const dir of [work, home, bin]) mkdirSync(dir, { recursive: true })
  const env = isolatedEnv(home, bin)

  const exec = (command: string, args: string[], cwd: string): string => {
    const result = spawnSyncBudgeted(command, args, { cwd, env, encoding: 'utf8' }, HOOK_BUDGET_MS, command)
    if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed\n${result.stdout}\n${result.stderr}`)
    return result.stdout.trim()
  }
  const git = (...args: string[]): string => exec('git', ['-c', 'commit.gpgsign=false', ...args], work)

  writeFileSync(join(bin, 'npx'), standInNpx(programFile('check')), { mode: 0o755 })
  writeFileSync(join(bin, 'gh'), STAND_IN_GH, { mode: 0o755 })

  const write = (path: string, content: string, mode?: number): void => {
    const full = join(work, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
    if (mode !== undefined) chmodSync(full, mode)
  }
  const commitQuietly = (message: string): void => {
    git('add', '-A')
    git('commit', '-m', message, '--allow-empty', '--no-verify')
  }
  const serveForge: CaseRepo['serveForge'] = (forge) => {
    if (forge.issues) {
      writeFileSync(join(home, 'gh-issues.json'), JSON.stringify(forge.issues))
      writeFileSync(
        join(home, 'gh-issue-rows.json'),
        JSON.stringify((forge.issues as (typeof TASK_ISSUE)[]).map(restIssueRow))
      )
    }
    if (forge.pullRequests) writeFileSync(join(home, 'gh-pr-list.json'), JSON.stringify(forge.pullRequests))
    if (forge.pullRequestView) writeFileSync(join(home, 'gh-pr-view.json'), JSON.stringify(forge.pullRequestView))
    if (forge.issueView) {
      writeFileSync(join(home, 'gh-issue-view.json'), JSON.stringify(forge.issueView))
      // The same Issue as the tracker reads it.
      writeFileSync(
        join(home, 'gh-issue-row.json'),
        JSON.stringify(restIssueRow({ ...TASK_ISSUE, ...(forge.issueView as Partial<typeof TASK_ISSUE>) }))
      )
    }
    if (forge.issueComments) writeFileSync(join(home, 'gh-issue-comments.json'), JSON.stringify(forge.issueComments))
    if (forge.refSha) writeFileSync(join(home, 'gh-ref-sha.txt'), `${forge.refSha}\n`)
    if (forge.timeline) writeFileSync(join(home, 'gh-timeline.json'), JSON.stringify(forge.timeline))
    if (forge.principals)
      writeFileSync(
        join(home, 'gh-principals.b64'),
        Buffer.from(JSON.stringify({ principals: forge.principals })).toString('base64')
      )
  }
  const repo: CaseRepo = { root: work, home, serveForge, write, git, commitQuietly }

  exec('git', ['init', '--bare', '-b', DEFAULT_BRANCH_NAME, remote], root)
  git('init', '-b', DEFAULT_BRANCH_NAME)
  git('remote', 'add', 'origin', REMOTE_ADDRESS)
  git('config', 'remote.origin.pushurl', remote)
  write('README.md', '# widget\n')
  write('vinaya.config.json', FIXTURE_CONFIG)
  base?.(repo)
  commitQuietly('Chore(repo): Start the repository')
  git('push', '--no-verify', 'origin', DEFAULT_BRANCH_NAME)
  git('update-ref', `refs/remotes/origin/${DEFAULT_BRANCH_NAME}`, 'HEAD')
  git('checkout', '-b', WORKING_BRANCH_NAME)
  for (const hook of ['pre-commit', 'pre-push'] as const) write(`.git/hooks/${hook}`, renderedHook(hook), 0o755)

  const run = (hook: HookName, check: string): HookRun => {
    let result: { status: number; stdout: string; stderr: string }
    if (hook === 'pre-commit') {
      git('add', '-A')
      result = spawnSyncBudgeted(
        'git',
        ['-c', 'commit.gpgsign=false', 'commit', '-m', 'Test(widget): Plant one change', '--allow-empty'],
        { cwd: work, env, encoding: 'utf8' },
        HOOK_BUDGET_MS,
        'git commit'
      )
    } else {
      commitQuietly('Test(widget): Plant one change')
      const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
      result = spawnSyncBudgeted(
        'git',
        ['-c', 'commit.gpgsign=false', 'push', 'origin', `HEAD:refs/heads/${branch}`],
        { cwd: work, env, encoding: 'utf8' },
        HOOK_BUDGET_MS,
        'git push'
      )
    }
    return readCheckResult(result, check)
  }

  const runCommand = (command: string, check: string, extraEnv: Record<string, string>): HookRun => {
    const result = spawnSyncBudgeted(
      'sh',
      ['-c', command],
      { cwd: work, env: { ...env, ...extraEnv }, encoding: 'utf8' },
      HOOK_BUDGET_MS,
      command
    )
    return readCheckResult(result, check)
  }

  return { repo, run, runCommand, dispose: () => rmSync(root, { recursive: true, force: true }) }
}

/** Runs one variant of one case in a fresh fixture and returns what the hook printed for the case's own check. */
export function runCase(testCase: CoreCheckCase, variant: Variant): HookRun {
  const fixture = createFixture(testCase.base)
  try {
    testCase.plant(fixture.repo, variant)
    return fixture.run(testCase.hook, testCase.check)
  } finally {
    fixture.dispose()
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Checks a pull request is judged by. No hook runs them, so each case runs the command the generated CI workflow
// runs, taken from the workflow's own text, with the variables that workflow sets for the pull request.
// ---------------------------------------------------------------------------------------------------------------

export type WorkflowName = 'checks' | 'review' | 'body-checks'

const WORKFLOW_PATHS: Record<WorkflowName, string> = {
  checks: CHECKS_WORKFLOW_PATH,
  review: REVIEW_WORKFLOW_PATH,
  'body-checks': BODY_CHECKS_WORKFLOW_PATH
}

/** The pull request a case judges: the variables the workflow sets, and the branch the checked-out work sits on. */
export type PullRequestFacts = {
  body: string
  number?: number
  /** The pull request's head branch; the fixture's own working branch when absent. */
  branch?: string
  /** Further variables the workflow sets for the step, such as the pull request's head commit. */
  env?: Record<string, string>
}

export type PullRequestCase = {
  /** The registry name of the check this case proves. */
  check: string
  /** The generated workflow that runs the check: the suite workflow runs every check, the others run one by name. */
  workflow: WorkflowName
  /** A fragment of the finding the check prints for the fault. */
  finding: string
  base?: (repo: CaseRepo) => void
  /** Plant the checked-out work, and serve what the forge would answer, for one variant. */
  plant: (repo: CaseRepo, variant: Variant) => void
  pullRequest: (variant: Variant, repo: CaseRepo) => PullRequestFacts
  /** Other checks that necessarily refuse the very same fault, so the run's own exit cannot tell them apart. */
  alsoRefusedBy?: readonly string[]
}

const WORKFLOW_COMMAND = /npx --yes -p \S+ vinaya-check (?<args>[^|\n]+?)\s*(?:\||$)/gm

/**
 * The command the generated workflow runs for one check, read from the workflow's own text: the line that runs the
 * whole suite for the suite workflow, the line that names the check for any other. A workflow that stops running its
 * check has no such line and the case fails here, before anything runs.
 */
export function workflowCheckCommand(workflow: WorkflowName, check: string): string {
  const path = WORKFLOW_PATHS[workflow]
  const op = buildInitOps({
    owner: 'acme',
    repo: 'widget',
    hookDir: '.husky',
    selfHost: null,
    ciSetup: null,
    agents: new Set<AgentVendor>()
  }).find((candidate) => candidate.kind === 'create-file' && candidate.path === path)
  if (op?.kind !== 'create-file') throw new Error(`no ${path} is generated`)
  const commands = [...op.content.matchAll(WORKFLOW_COMMAND)].filter((match) => {
    const args = match.groups?.args ?? ''
    return workflow === 'checks' ? args.startsWith('--all') : args === check
  })
  const first = commands[0]
  if (first === undefined) throw new Error(`${path} runs no command for ${check}`)
  return (first[0] as string).replace(/\s*\|$/, '')
}

/** Runs one variant of one pull request case in a fresh fixture, through the workflow's own command. */
export function runPullRequestCase(testCase: PullRequestCase, variant: Variant): HookRun {
  const command = workflowCheckCommand(testCase.workflow, testCase.check)
  const fixture = createFixture(testCase.base)
  try {
    testCase.plant(fixture.repo, variant)
    fixture.repo.commitQuietly('Test(widget): Plant one change')
    const facts = testCase.pullRequest(variant, fixture.repo)
    const env: Record<string, string> = {
      PR_BODY: facts.body,
      PR_NUMBER: String(facts.number ?? 7),
      BRANCH: facts.branch ?? WORKING_BRANCH_NAME,
      BASE_SHA: fixture.repo.git('rev-parse', `origin/${DEFAULT_BRANCH_NAME}`),
      ...facts.env
    }
    return fixture.runCommand(command, testCase.check, env)
  } finally {
    fixture.dispose()
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Checks an Issue write runs. The write's own check run is called by its exported name, with the title, body and
// milestone the write passes, so no check program is started here.
// ---------------------------------------------------------------------------------------------------------------

export type IssueFacts = {
  title?: string | null
  body?: string
  labels?: string[]
  issueNumber?: number | null
  currentMilestoneTitle?: string | null
  resolvedMilestoneTitle?: string | null
}

export type IssueCase = {
  check: string
  /** A fragment of the finding the check prints for the fault. */
  finding: string
  base?: (repo: CaseRepo) => void
  issue: (variant: Variant) => IssueFacts
}

/** What the Issue write's check run answered: the checks it named, with each finding's text. */
export type IssueRun = { checks: string[]; messages: Record<string, string[]> }

/** Runs one variant of one Issue case through the Issue write's check run, inside a throwaway repository. */
export async function runIssueCase(testCase: IssueCase, variant: Variant): Promise<IssueRun> {
  const fixture = createFixture(testCase.base)
  const home = process.cwd()
  const savedEnv = { ...process.env }
  try {
    const facts = testCase.issue(variant)
    for (const key of Object.keys(process.env)) {
      if (SESSION_ENV_PREFIXES.some((prefix) => key.startsWith(prefix)) || key.startsWith('ISSUE_'))
        delete process.env[key]
    }
    process.chdir(fixture.repo.root)
    const errors = await runIssueChecks({
      body: facts.body ?? '',
      labels: facts.labels ?? [],
      title: facts.title ?? null,
      issueNumber: facts.issueNumber ?? null,
      currentMilestoneTitle: facts.currentMilestoneTitle ?? null,
      resolvedMilestoneTitle: facts.resolvedMilestoneTitle ?? null,
      retryCommand: 'write the Issue again'
    })
    const messages: Record<string, string[]> = {}
    for (const error of errors) messages[error.check] = [...(messages[error.check] ?? []), error.message]
    return { checks: Object.keys(messages), messages }
  } finally {
    process.chdir(home)
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, savedEnv)
    fixture.dispose()
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The cases. Text a check refuses is built from pieces where a literal would trip the repository's own prose checks.
// ---------------------------------------------------------------------------------------------------------------

const TASK_BRANCH = 'task/demo/1'
const TASK_ISSUE = {
  number: 1,
  title: '[demo] 1 — Do the thing',
  body: '**Project:** widget\n\n**Depends-on:** —\n**Conflicts-with:** —\n',
  state: 'OPEN',
  labels: [{ name: 'vinaya/tranche:demo' }],
  milestone: null,
  stateReason: null
}
/** The same Issue as the REST listing answers it, which the tracker reads through `gh api`. */
function restIssueRow(issue: typeof TASK_ISSUE) {
  return {
    ...issue,
    state: issue.state.toLowerCase(),
    html_url: `https://github.com/acme/widget/issues/${issue.number}`,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z'
  }
}
const OPEN_PULL_REQUEST_FOR_BRANCH = [{ number: 7, state: 'OPEN' }]
const MERGED_PULL_REQUEST_FOR_BRANCH = [{ number: 7, state: 'MERGED' }]
const RETIRED_DECISION_ID = ['D', String(100 + 23)].join('-')
const FORGE_NUMBER = `#${100 + 23}`
const TOPOLOGY_FILE = `${LEGACY_DOCTRINE_ROOT}/tranches/demo.md`

/** A source file under `src` that a documentation binding in `.vinaya/doc-owners` covers. */
function ownedDocBase(repo: CaseRepo): void {
  repo.write('.vinaya/doc-owners', 'src/** docs/guide.md\n')
  repo.write('docs/guide.md', '# Guide\n')
  repo.write('src/a.ts', 'export const a = 1\n')
}

function changeOwnedSource(repo: CaseRepo, variant: Variant): void {
  repo.write('src/a.ts', 'export const a = 2\nexport const b = 3\n')
  if (variant === 'clean') repo.write('docs/guide.md', '# Guide\n\nUpdated with the change.\n')
}

function startTaskBranch(repo: CaseRepo): void {
  repo.git('checkout', '-b', TASK_BRANCH)
}

/** A shipped package in a fixed release group, for the changeset check. */
function publishedPackageBase(repo: CaseRepo): void {
  repo.write('package.json', `${JSON.stringify({ name: 'widget-root', private: true, workspaces: ['packages/*'] })}\n`)
  repo.write(
    'packages/lib/package.json',
    `${JSON.stringify({ name: '@acme/lib', version: '1.0.0', files: ['src'] })}\n`
  )
  repo.write('packages/lib/src/index.ts', 'export const lib = 1\n')
  repo.write('.changeset/config.json', `${JSON.stringify({ fixed: [['@acme/lib']] })}\n`)
}

/** The enforcement table the registry gate reads, with one ring-0 row naming `implementation`. */
function enforcementTable(implementation: string): string {
  return [
    '# Enforcement',
    '',
    '## Ring 0',
    '',
    '| Action | Gate | What must be true | Implementation | Description |',
    '| --- | --- | --- | --- | --- |',
    `| commit | Is the sentence checked? | The sentence is checked. | \`${implementation}\` | A plain sentence. |`,
    ''
  ].join('\n')
}

export const CORE_CHECK_CASES: readonly CoreCheckCase[] = [
  {
    check: 'doc-coverage',
    hook: 'pre-commit',
    blocks: true,
    finding: 'doc-coverage',
    base: ownedDocBase,
    plant: (repo, variant) => {
      changeOwnedSource(repo, variant)
      repo.commitQuietly('Feat(widget): Change the owned source')
    }
  },
  {
    check: 'single-plan-pr',
    hook: 'pre-commit',
    blocks: true,
    finding: 'another open PR',
    plant: (repo, variant) => {
      repo.write(TOPOLOGY_FILE, '# Demo\n')
      repo.commitQuietly('Docs(plan): Plan the demo work')
      repo.serveForge({
        pullRequests: variant === 'faulty' ? [{ number: 9, files: [{ path: TOPOLOGY_FILE }] }] : []
      })
    },
    alsoRefusedBy: ['no-disk-state']
  },
  {
    check: 'no-disk-state',
    hook: 'pre-commit',
    blocks: true,
    finding: 'no-disk-state',
    plant: (repo, variant) => {
      repo.write(variant === 'faulty' ? 'notes/run.tokens.md' : 'notes/run.md', '# Run\n')
      repo.commitQuietly('Docs(notes): Add a note')
    }
  },
  {
    check: 'doc-coverage-push',
    hook: 'pre-commit',
    blocks: false,
    finding: 'doc-coverage',
    base: ownedDocBase,
    plant: (repo, variant) => {
      changeOwnedSource(repo, variant)
      repo.commitQuietly('Feat(widget): Change the owned source')
    },
    alsoRefusedBy: ['doc-coverage']
  },
  {
    check: 'exec-bits',
    hook: 'pre-commit',
    blocks: true,
    finding: 'index mode',
    plant: (repo, variant) => {
      repo.write('scripts/run.sh', '#!/bin/sh\necho run\n', variant === 'faulty' ? 0o644 : 0o755)
      repo.commitQuietly('Feat(scripts): Add a script')
    }
  },
  {
    check: 'ci-shard-coverage',
    hook: 'pre-commit',
    blocks: true,
    finding: 'not listed in any CI shard',
    base: (repo) => {
      for (let shard = 1; shard <= 6; shard++) repo.write(`apps/cli/tests/ci-shards/shard-${shard}.txt`, '')
    },
    plant: (repo, variant) => {
      repo.write('apps/cli/tests/new-thing.test.ts', 'export {}\n')
      if (variant === 'clean') repo.write('apps/cli/tests/ci-shards/shard-1.txt', 'tests/new-thing.test.ts\n')
    }
  },
  {
    check: 'changeset-coverage',
    hook: 'pre-commit',
    blocks: true,
    finding: 'no accepted `.changeset/*.md`',
    base: publishedPackageBase,
    plant: (repo, variant) => {
      repo.write('packages/lib/src/index.ts', 'export const lib = 2\n')
      if (variant === 'clean')
        repo.write('.changeset/small-change.md', "---\n'@acme/lib': patch\n---\n\nChange the value.\n")
      repo.commitQuietly('Fix(lib): Change the value')
    }
  },
  {
    check: 'main-branch-refusal',
    hook: 'pre-commit',
    blocks: true,
    finding: 'default branch',
    plant: (repo, variant) => {
      repo.write('src/a.ts', 'export const a = 1\n')
      repo.commitQuietly('Feat(widget): Add a')
      if (variant === 'faulty') repo.git('checkout', DEFAULT_BRANCH_NAME)
    }
  },
  {
    check: 'coherence',
    hook: 'pre-push',
    blocks: true,
    finding: 'no Principal is configured',
    plant: (repo, variant) => {
      if (variant === 'faulty') startTaskBranch(repo)
      repo.write('src/a.ts', 'export const a = 1\n')
    }
  },
  {
    check: 'dispatch-readiness',
    hook: 'pre-push',
    blocks: true,
    finding: 'dispatch-gate',
    plant: (repo, variant) => {
      if (variant === 'faulty') startTaskBranch(repo)
      repo.write('src/a.ts', 'export const a = 1\n')
    },
    alsoRefusedBy: ['coherence', 'branch-topology', 'first-push-dispatch']
  },
  {
    check: 'registry-gates',
    hook: 'pre-push',
    blocks: true,
    finding: 'does not exist on disk',
    plant: (repo, variant) => {
      repo.write(
        doctrineRepoPath('enforcement.md'),
        enforcementTable(variant === 'faulty' ? 'scripts/missing-gate.ts' : 'README.md')
      )
    }
  },
  {
    check: 'branch-topology',
    hook: 'pre-push',
    blocks: true,
    finding: 'no row with',
    plant: (repo, variant) => {
      startTaskBranch(repo)
      if (variant === 'clean') repo.serveForge({ issues: [TASK_ISSUE] })
      repo.write('src/a.ts', 'export const a = 1\n')
    },
    alsoRefusedBy: ['coherence', 'dispatch-readiness', 'first-push-dispatch']
  },
  {
    check: 'dead-branch-push',
    hook: 'pre-push',
    blocks: true,
    finding: 'already has a MERGED PR',
    plant: (repo, variant) => {
      repo.serveForge({ pullRequests: variant === 'faulty' ? MERGED_PULL_REQUEST_FOR_BRANCH : [] })
      repo.write('src/a.ts', 'export const a = 1\n')
    }
  },
  {
    check: 'first-push-dispatch',
    hook: 'pre-push',
    blocks: true,
    finding: 'NOT READY',
    plant: (repo, variant) => {
      startTaskBranch(repo)
      repo.serveForge({
        issues: [TASK_ISSUE],
        principals: ['someone'],
        pullRequests: variant === 'clean' ? OPEN_PULL_REQUEST_FOR_BRANCH : []
      })
      repo.write('src/a.ts', 'export const a = 1\n')
    },
    alsoRefusedBy: ['coherence', 'dispatch-readiness']
  },
  {
    check: 'reader-resolvable-prose',
    hook: 'pre-push',
    blocks: true,
    finding: 'SPEC.md',
    plant: (repo, variant) => {
      repo.write(
        'SPEC.md',
        `# Spec\n\n${variant === 'faulty' ? `See ${FORGE_NUMBER} for the history.` : 'The behaviour is described here.'}\n`
      )
    }
  },
  {
    check: 'retired-vocabulary',
    hook: 'pre-push',
    blocks: true,
    finding: 'retired',
    plant: (repo, variant) => {
      repo.write(
        `${FIXTURE_DOCTRINE_ROOT}/note.md`,
        `# Note\n\n${variant === 'faulty' ? `See ${RETIRED_DECISION_ID} for the history.` : 'The reasoning is written here.'}\n`
      )
    }
  },
  {
    check: 'doctrine-portability',
    hook: 'pre-push',
    blocks: false,
    finding: 'packages/core/bin/verify-docs.ts',
    plant: (repo, variant) => {
      repo.write(
        `${FIXTURE_DOCTRINE_ROOT}/note.md`,
        `# Note\n\n${variant === 'faulty' ? 'Run `packages/core/bin/verify-docs.ts` before opening.' : 'Run the documentation check before opening.'}\n`
      )
    }
  },
  {
    check: 'doctrine-no-procedures',
    hook: 'pre-push',
    blocks: true,
    finding: 'command',
    plant: (repo, variant) => {
      const sequence = variant === 'faulty' ? '```\ngit status\ngit add .\n```\n' : '```\ngit status\n```\n'
      repo.write(`${FIXTURE_DOCTRINE_ROOT}/note.md`, `# Note\n\n${sequence}`)
    }
  },
  {
    check: 'doc-claims',
    hook: 'pre-push',
    blocks: true,
    finding: 'src/a.ts',
    plant: (repo, variant) => {
      repo.write('src/a.ts', variant === 'faulty' ? 'export const a = 1\n' : 'export const total = 1\n')
      repo.write(
        `${FIXTURE_DOCTRINE_ROOT}/note.md`,
        '# Note\n\n<!-- VINAYA:CLAIM: src/a.ts contains:export const total -->\nThe total is exported.\n'
      )
    }
  },
  {
    check: 'workspace-escape',
    hook: 'pre-push',
    blocks: false,
    finding: 'packages/a/src/reader.ts',
    plant: (repo, variant) => {
      repo.write('packages/b/src/index.ts', 'export const x = 1\n')
      repo.write(
        'packages/a/src/reader.ts',
        variant === 'faulty' ? "readFileSync('../../b/src/index.ts', 'utf8')\n" : "readFileSync('./index.ts', 'utf8')\n"
      )
      if (variant === 'clean') repo.write('packages/a/src/index.ts', 'export const y = 1\n')
    }
  },
  {
    check: 'quoted-command',
    hook: 'pre-push',
    blocks: false,
    finding: 'src/a.ts',
    plant: (repo, variant) => {
      repo.write('src/a.ts', variant === 'faulty' ? 'export const a = 1\n' : 'export const total = 1\n')
      repo.write(
        `${FIXTURE_DOCTRINE_ROOT}/note.md`,
        '# Note\n\nThe constant is <!-- VINAYA:QUOTES-FILE:START:src/a.ts -->`export const total`<!-- VINAYA:QUOTES-FILE:END -->.\n'
      )
    }
  },
  {
    check: 'token-collection-wired',
    hook: 'pre-push',
    blocks: true,
    finding: 'malformed',
    plant: (repo, variant) => {
      repo.write('src/a.ts', 'export const a = 1\n')
      if (variant === 'faulty') {
        writeFileSync(transcriptPointerPath(repo.root, repo.home), 'not-a-pointer\n', 'utf8')
      }
    }
  }
]

// ---------------------------------------------------------------------------------------------------------------
// The pull request cases and the Issue cases.
// ---------------------------------------------------------------------------------------------------------------

const PRINCIPAL = 'someone'
const SURFACE_OUT = 'scripts'

/** A pull request report in the canonical form; every digit sits where the body-digit rule lets it. */
function reportBody(
  options: { closes?: number; decisions?: string; testPlan?: string; premise?: string } = {}
): string {
  const closes = options.closes ?? 1
  const testPlan =
    options.testPlan ?? '```\nbun test src/a.test.ts → the case passes\n```\n- [x] **[principal]** Look at the page.'
  const premise = options.premise
    ? `\n## Premise\n\n<!-- VINAYA:PREMISE:START -->\n**Premise:**\n- ${options.premise}\n<!-- VINAYA:PREMISE:END -->\n`
    : ''
  return [
    '<!-- VINAYA:CLOSES:START -->',
    `Closes #${closes}`,
    '<!-- VINAYA:CLOSES:END -->',
    '',
    '**For:** a coding agent on a dev machine',
    '<!-- VINAYA:PROJECT:START -->',
    '**Project:** widget',
    '<!-- VINAYA:PROJECT:END -->',
    '',
    '## Decisions',
    '',
    options.decisions ?? 'The change keeps the constant where it was.',
    '',
    '## Test plan',
    '',
    '<!-- VINAYA:TEST-PLAN:START -->',
    testPlan,
    '<!-- VINAYA:TEST-PLAN:END -->',
    premise,
    '## Scope',
    '',
    'One file in one package.',
    '',
    '<!-- VINAYA:TIER:START -->',
    '**Tier:** 1',
    '<!-- VINAYA:TIER:END -->',
    ''
  ].join('\n')
}

/** A body in the brief's own shape, which the brief check grades section by section; its tier line is the one fault. */
const BRIEF_BODY = [
  'Closes #500',
  '',
  '**For:** a coding agent on a dev machine',
  '**Project:** widget',
  '',
  '## Summary',
  '',
  'The change.',
  '',
  '## Pre-flight',
  '',
  'git worktree add .worktrees/task/demo/1 -b task/demo/1 origin/main',
  '',
  '## Technical surface map',
  '',
  '- `src/a.ts`',
  '',
  '## Test plan',
  '',
  'Test Plan: unit-tests-only',
  '',
  '## Documentation-update list',
  '',
  '- none',
  '',
  '## Stop conditions',
  '',
  '- Pre-flight failure.',
  '',
  '## Constraints',
  '',
  '**Autonomy:** Do not stop to ask clarifying questions.',
  '',
  '## Scope',
  '',
  'One file in one package.',
  '',
  '**Tier:** 0'
].join('\n')

/** The evidence block for the head the work sits on, recomputed from the repository the way the check recomputes it. */
function evidenceBody(repo: CaseRepo, recordedHead: string): string {
  const head = repo.git('rev-parse', 'HEAD')
  const numstat = repo.git('diff', `origin/${DEFAULT_BRANCH_NAME}...${head}`, '--numstat')
  return [
    reportBody(),
    '<!-- VINAYA:EVIDENCE:START -->',
    `Head: ${recordedHead === '' ? head : recordedHead}`,
    `${EVIDENCE_SUMMARY_PREFIX}\`${summariseNumstat(numstat)}\``,
    '',
    '### Group A — recomputable',
    '',
    '`git diff $(git merge-base origin/main HEAD)...HEAD --numstat`',
    '',
    '```',
    numstat,
    '```',
    '',
    '### Group B — attested',
    '',
    '`vinaya check --all --diff-only`',
    '',
    '```',
    'brief-shape: pass',
    '```',
    '<!-- VINAYA:EVIDENCE:END -->',
    ''
  ].join('\n')
}

const OWNED_SURFACE_BODY = (inGlob: string): string => `## Surface\n\nin: ${inGlob}\nout: ${SURFACE_OUT}\n`

export const PULL_REQUEST_CASES: readonly PullRequestCase[] = [
  {
    check: 'brief-shape',
    workflow: 'checks',
    finding: 'Tier',
    plant: (repo) => repo.write('src/a.ts', 'export const a = 1\n'),
    pullRequest: (variant) => ({ body: variant === 'faulty' ? BRIEF_BODY.replace('**Tier:** 0', '') : BRIEF_BODY })
  },
  {
    check: 'pr-report-density',
    workflow: 'checks',
    finding: 'Decisions',
    plant: (repo) => repo.write('src/a.ts', 'export const a = 1\n'),
    pullRequest: (variant) => ({
      body: reportBody({
        decisions:
          variant === 'faulty'
            ? 'The change keeps the constant where it was.\n\nA second paragraph is not allowed here.'
            : 'The change keeps the constant where it was.'
      })
    })
  },
  {
    check: 'pr-premise-reassert',
    workflow: 'checks',
    finding: 'src/a.ts',
    plant: (repo, variant) =>
      repo.write('src/a.ts', variant === 'faulty' ? 'export const a = 1\n' : 'export const total = 1\n'),
    pullRequest: () => ({ body: reportBody({ premise: '`src/a.ts` contains `export const total`' }) })
  },
  {
    check: 'closes-n',
    workflow: 'checks',
    finding: 'Closes',
    plant: (repo) => {
      repo.write('src/a.ts', 'export const a = 1\n')
      repo.serveForge({ issues: [TASK_ISSUE] })
    },
    pullRequest: (variant) => ({
      branch: TASK_BRANCH,
      body: reportBody({ closes: variant === 'faulty' ? 2 : 1 })
    })
  },
  {
    check: 'surface-scope',
    workflow: 'checks',
    finding: 'src/a.ts',
    plant: (repo, variant) => {
      repo.write('src/a.ts', 'export const a = 1\n')
      repo.serveForge({
        issues: [TASK_ISSUE],
        issueView: { body: OWNED_SURFACE_BODY(variant === 'faulty' ? 'docs' : 'src') }
      })
    },
    pullRequest: () => ({ branch: TASK_BRANCH, body: reportBody() })
  },
  {
    check: 'test-plan',
    workflow: 'checks',
    finding: 'Test Plan',
    plant: (repo) => {
      repo.write('src/a.ts', 'export const a = 1\n')
      repo.serveForge({
        issues: [TASK_ISSUE],
        principals: [PRINCIPAL],
        issueView: { body: '' },
        issueComments: [
          { body: `${FROZEN_BRIEF_V1_MARKER}\nThe frozen brief.\n\nNo live check here.\n`, user: { login: PRINCIPAL } }
        ]
      })
    },
    pullRequest: (variant) => ({
      branch: TASK_BRANCH,
      body:
        variant === 'faulty'
          ? reportBody().replace(/## Test plan[\s\S]*<!-- VINAYA:TEST-PLAN:END -->\n/, '')
          : reportBody()
    })
  },
  {
    check: 'evidence-fresh',
    workflow: 'checks',
    finding: 'Head',
    plant: (repo) => {
      repo.write('src/a.ts', 'export const a = 1\n')
      repo.commitQuietly('Test(widget): Plant one change')
      repo.serveForge({
        pullRequestView: { headRefOid: repo.git('rev-parse', 'HEAD'), baseRefName: DEFAULT_BRANCH_NAME },
        principals: [PRINCIPAL]
      })
    },
    pullRequest: (variant, repo) => ({ body: evidenceBody(repo, variant === 'faulty' ? 'b'.repeat(40) : '') })
  },
  {
    check: 'principal-test-plan-wait',
    workflow: 'body-checks',
    finding: 'principal',
    plant: (repo) => repo.write('src/a.ts', 'export const a = 1\n'),
    pullRequest: (variant) => ({
      body: reportBody({
        testPlan: `\`\`\`\nbun test src/a.test.ts → the case passes\n\`\`\`\n- [${variant === 'faulty' ? ' ' : 'x'}] **[principal]** Look at the page.`
      })
    })
  },
  {
    check: 'body-bare-digits',
    workflow: 'body-checks',
    finding: 'bare digit',
    plant: (repo) => repo.write('src/a.ts', 'export const a = 1\n'),
    pullRequest: (variant) => ({
      body: reportBody({
        decisions:
          variant === 'faulty' ? 'The suite ran 12 cases and all passed.' : 'The suite ran `12` cases and all passed.'
      })
    })
  },
  {
    check: 'review-gate',
    workflow: 'review',
    finding: 'review-gate',
    plant: (repo, variant) => {
      repo.write('src/a.ts', 'export const a = 1\n')
      const waived = variant === 'clean'
      repo.serveForge({
        principals: [PRINCIPAL],
        refSha: 'c'.repeat(40),
        pullRequestView: {
          number: 7,
          comments: [],
          labels: waived ? [{ name: WAIVER_LABEL_REVIEW }] : [],
          headRefName: WORKING_BRANCH_NAME,
          headRefOid: 'c'.repeat(40),
          baseRefName: DEFAULT_BRANCH_NAME,
          body: reportBody()
        },
        timeline: waived
          ? [{ event: 'labeled', actor: { login: PRINCIPAL }, label: { name: WAIVER_LABEL_REVIEW } }]
          : []
      })
    },
    pullRequest: () => ({ body: reportBody(), env: { GIT_ALLOW_PROTOCOL: 'file' } })
  }
]

const TITLE_ISSUE_BODY =
  '## Objectives\n\nO1. Do the thing.\n\n## Surface\n\nin: src\nout: scripts\n\n## Parts\n\nPart 1 (O1) — the thing.\n'

export const ISSUE_CASES: readonly IssueCase[] = [
  {
    check: 'issue-title-grammar',
    finding: 'title grammar',
    issue: (variant) => ({ title: variant === 'faulty' ? 'do the thing' : '[demo] 1 — Do the thing' })
  },
  {
    check: 'issue-objectives-numbering',
    finding: 'objectives',
    issue: (variant) => ({
      issueNumber: 5000,
      body: `## Objectives\n\nO1. Do the thing.\n${variant === 'faulty' ? 'O3' : 'O2'}. Do the other thing.\n`
    })
  },
  {
    check: 'issue-parts-coverage',
    finding: 'Parts',
    issue: (variant) => ({
      body: `## Objectives\n\nO1. Do the thing.\n\n## Parts\n\nPart 1 (${variant === 'faulty' ? 'O2' : 'O1'}) — the thing.\n`
    })
  },
  {
    check: 'issue-surface-globs',
    finding: 'Surface',
    base: (repo) => repo.write('src/a.ts', 'export const a = 1\n'),
    issue: (variant) => ({ body: `## Surface\n\nin: ${variant === 'faulty' ? 'nowhere' : 'src'}\nout: scripts\n` })
  },
  {
    check: 'issue-milestone-attach',
    finding: 'Milestone',
    issue: (variant) => ({
      body: TITLE_ISSUE_BODY,
      labels: ['vinaya/tranche:demo'],
      currentMilestoneTitle: variant === 'faulty' ? null : 'Demo',
      resolvedMilestoneTitle: 'Demo'
    })
  }
]

export type CoverageGap = {
  /** Registered checks that no case proves. */
  uncovered: string[]
  /** Names a case proves that no registered check carries. */
  casedButUnregistered: string[]
}

/** Compares the registry with the names the cases prove. Pure: every input is passed in. */
export function coverageGap(registered: readonly string[], cased: readonly string[]): CoverageGap {
  const casedSet = new Set(cased)
  const registeredSet = new Set(registered)
  return {
    uncovered: registered.filter((name) => !casedSet.has(name)),
    casedButUnregistered: cased.filter((name) => !registeredSet.has(name))
  }
}
