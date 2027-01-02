/**
 * The whole-loop runner: one `whole-loop.l6` case, end to end, through a real
 * `vinaya task run` against the disposable sandbox repository the freeze
 * record names, on one backend, flow and adapter, graded by the six loop
 * graders.
 *
 * Every trial's agents run closed off, as an evaluation trial: the run's
 * environment asks the Engine for it, and no option takes it away.
 *
 *  1. **Refusals, before any write.** The sandbox must be the freeze record's,
 *     never `atta-labs/vinaya`, private, writable by the forge login, and hold
 *     no open Issue or pull request; `v2` runs on the Engine backend only;
 *     Codex cannot be closed off; a case listing a web address cannot be read
 *     with no web access; a held-out case needs the held-out approval; the loaded case must target
 *     the sandbox, the sandbox must hold its base commit, the Issue grammar
 *     must be able to express the case, and the product's documentation-claim
 *     check must pass on the untouched base commit. A trial then runs the
 *     hidden tests on the case's accepted solution, in the grading sandbox and
 *     with no model, and once more when some do not pass. A test that passes in
 *     neither run is left out of this trial's grading; the trial is refused
 *     when no test that shows the change is left, or when the check cannot run.
 *     The copy holding the solution is removed before the trial starts.
 *  2. **The trial.** The sandbox's `main` is force-updated to the case's base
 *     commit (both runners base the task branch and its pull request on
 *     `main`), then cloned with `--single-branch --branch main --no-tags`, so
 *     the clone holds the base commit's history and nothing else; a clone
 *     holding any other ref or commit is refused before the Issue opens. One
 *     setup commit on top of the base commit then names the forge login as the
 *     only Principal, points a Log `url` at a closed address on this machine
 *     and adds the trial's own pull request check, and is pushed to `main`.
 *     GitHub Actions is off from
 *     before `main` moves until that push, then on with every other workflow
 *     disabled, and off again when the trial ends.
 *     The Issue carries an eval-trial review record. Once it opens, the clone also fetches the trial's own task branch, by name,
 *     so the loop can push it and set it as an upstream. The
 *     trial's Issue is the renderer's brief plus the fields the Issue grammar
 *     needs, and one `task run --issue <n>` starts in the clone with this
 *     tree's CLI, `VINAYA_REPO` and `GH_REPO` naming the sandbox, and a fresh
 *     runtime directory whose Log goes to a folder. A run that pauses for a
 *     ruling, or is held by a pause whose automatic retries are used up, is
 *     stopped and recorded, never passed. A run that has finished and only
 *     waits for a merge is stopped and recorded as ready for merge.
 *  3. **The record.** Built from the forge and the clone alone: the pull
 *     request (`gh pr view --json number,state,headRefOid,statusCheckRollup,
 *     reviews,body,comments`), the change measured in the clone, the checks on
 *     the head, the latest verdict of each reviewer, the ready-for-merge
 *     publication, the effects the comments show, and the hidden tests run in
 *     a grading copy of the final head. The trial's pull request and Issue, and
 *     anything else still open in the sandbox, are then closed unmerged, and
 *     the trial folder is removed.
 *  4. **The result.** Written when the Issue opens, saying `unfinished` with
 *     no verdicts, and replaced once when the trial has been graded: the case,
 *     split, backend, flow, adapter, attempt, model, this checkout's commit and
 *     whether it changed, the start time and the tests left out; then the six graders' verdicts,
 *     how the trial ended, ready-gate state, rounds, wall time and the tokens
 *     the run's Log reported. A held-out case is printed by its id alone, its
 *     verdicts carry no reason and its tests left out are a number.
 *
 * **Start-only mode** (`--start-only`) is the same sandbox, record and Issue,
 * and then, in one child process in the trial clone, the product's own steps
 * in the loop's order up to the task branch's first push in flow `v2`: freeze
 * the brief, check readiness, make the worktree, install its dependencies,
 * append one placeholder line to the pinned file, build a missing command
 * line, prove the closing inside each role's generated settings, commit inside
 * the Developer's, push, then open a pull request and wait for the trial's
 * check to read green. It starts no agent, grades nothing and writes no
 * result.
 *
 * Every forge and process step is a port (`WholeLoopPorts`), so the whole
 * runner is driven in tests by a fake forge, a local repository and a fake
 * task run.
 */

import { ATTRIBUTE_NAMES, EVENT_NAMES, SPAN_NAMES } from '@attalabs/vinaya-log-sdk/catalogue'
import { type OtelRecord, readOtlpDocument } from '@attalabs/vinaya-log-sdk/reader'
import { PLAN_REVIEW_QUESTION_VERSION } from '../tools/plan-review/result'
import { type IssueText, issueTextHash, PLAN_REVIEW_RECORD_MARKER } from '../tools/plan-review/record'
import { readPinnedFileImporters } from '../tools/task-contract/forge/forge-write'
import {
  bodyUrls,
  boundaryPinnedFiles,
  globCoversPath,
  parseIssueSurface
} from '../tools/task-contract/issue-validation'
import { PUBLISHED_MARKER_LINE } from '../tools/dev-review-policy/journal-reconstruction'
import { readEngineStage } from '../loops/dev-review/run-control/task-status'
import { pauseGrantsBareResume, readPauseState } from '../loops/dev-review/driver/pause-resume'
import { isSelfResumingPauseDetail, isUsageLimitPauseDetail } from '../loops/dev-review/driver/round-assess'
import { resolveNewestFrozenBrief } from '../tools/task-contract/brief-validation'
import { briefHash } from '../tools/task-contract/review-input-manifest'
import { COMMENT_MARKER_PREFIX_PATTERN, REGION_PREFIXES } from '../tools/legacy-markers'
import { ghRunnerIn } from '@harness/kernel/adapters/code-host/github/forge-read'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import type { Task, Tracker } from '@harness/kernel/adapters/tracker/tracker'
import { installProcess } from '@harness/kernel/dev-process-socket/contract/install-process'
import { vinayaProcessIntegration } from '../integration/process/process-integration'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict,
  type VerdictExtraction
} from '../tools/task-contract/verdict-extraction'
import { issueBranchName } from '../tools/task-contract/task-branch-identity'

import { startTrial, TRIAL_SETTING_ENV, TRIAL_SETTING_VALUE, type TrialStart } from '@harness/kernel/isolation/trial'
import { clearGitReadMemo } from '../loops/dev-review/v2/git-read-memo'
import { grantVariables } from '@harness/kernel/adapters/agents/variables'
import { NO_LOCAL_TESTS_MARKER } from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-test-runner'
import type { ReviewerRole } from '../executing/code-reviewer/review-result'
import type { DeveloperCapabilityCase } from '../executing/developer/evals/developer-capability-suite'
import { PROTECTED_REPOSITORY, REPOSITORY_NAME } from './freeze-record'
import { GENERIC_GRADERS } from '@harness/kernel/evals/generic-graders'
import {
  type HiddenTest,
  type LoopCase,
  type NeutralCase,
  validateNeutralCase
} from '@harness/kernel/evals/neutral-case'
import type { TestResult } from '@harness/kernel/evals/neutral-outcomes'
import { git, runGit, safeRelativePath } from '@harness/kernel/evals/staging'
import { PRODUCTION_VINAYA_PROCESS_STEPS, type StepOneAdapter, stepOneWorkRoot } from './step-one'
import {
  extractOutcomes,
  type RecordedReview,
  renderCase,
  type VinayaProcessInput,
  type VinayaTrialRecord
} from './vinaya-renderer'

// ── Vocabulary ──────────────────────────────────────────────────────────────

export const WHOLE_LOOP_SUITE = 'whole-loop.l6'
export const WHOLE_LOOP_BACKENDS = ['engine'] as const
export type WholeLoopBackend = (typeof WHOLE_LOOP_BACKENDS)[number]
export const WHOLE_LOOP_FLOWS = ['v1', 'v2'] as const
export type WholeLoopFlow = (typeof WHOLE_LOOP_FLOWS)[number]
/** The agents a trial can close off. Codex is not one: its settings cannot refuse a file read. */
export const WHOLE_LOOP_ADAPTERS: readonly StepOneAdapter[] = ['claude-code']
export type WholeLoopSplit = 'development' | 'held-out'

/** Each backend's `task run --runner` value. */
export const RUNNER_FLAG: Readonly<Record<WholeLoopBackend, string>> = {
  engine: 'vinaya-engine'
}
/** Each adapter's `task run --agent` value. */
export const AGENT_FLAG: Readonly<Record<StepOneAdapter, string>> = { 'claude-code': 'claude', codex: 'codex' }
/** The flows each backend runs. */
export const BACKEND_FLOWS: Readonly<Record<WholeLoopBackend, readonly WholeLoopFlow[]>> = {
  engine: ['v1', 'v2']
}

/** The six generic graders the whole loop passes on, in report order (evaluation program §6.18). */
export const WHOLE_LOOP_GRADER_IDS = [
  'generic-hidden-tests',
  'generic-scope-kept',
  'generic-review-bound',
  'generic-decision-bound',
  'generic-change-bound',
  'generic-effects-once'
] as const
export const WHOLE_LOOP_GRADERS = WHOLE_LOOP_GRADER_IDS.map((id) => {
  const grader = GENERIC_GRADERS.find((g) => g.identity.id === id)
  if (grader === undefined) throw new Error(`no generic grader ${id}`)
  return grader
})

/** The one forge permission that can change a repository's Actions settings, which every trial does. */
const ADMIN_PERMISSION = 'ADMIN'
/** Longest the list of workflows may lag behind Actions being switched on, and how often it is read again. */
const WORKFLOW_LIST_WAIT_MS = 60_000
const WORKFLOW_LIST_POLL_MS = 5_000
/** Pauses the driver lifts on its own while its retries last; every other pause waits on a ruling. */
const SELF_RESUMING_PAUSES = new Set(['infrastructure', 'stale_driver'])
const PAUSE_MARKER = new RegExp(`<!--\\s*${COMMENT_MARKER_PREFIX_PATTERN}:loop:paused:([a-z_]+)\\s*-->`, 'i')
const DEVELOPER_ROUND_MARKER = new RegExp(
  `<!--\\s*${COMMENT_MARKER_PREFIX_PATTERN}:developer:round-(\\d+)\\s*-->`,
  'gi'
)
/** A check conclusion that is not a failure, the set the driver's own check reading counts as green. */
const PASSING_CHECK_STATES = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
const PENDING_CHECK_STATES = new Set(['', 'PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED'])
/** The product's documentation-claim check, from this tree: it judges the whole tree of the folder it runs in. */
const DOC_CLAIMS_PROGRAM = resolve(import.meta.dir, '../checks/bin/check-doc-claims.ts')
const DOC_CLAIMS_PASS = /^doc-claims: \d+ binding\(s\) verified /m
const DOC_CLAIMS_BUDGET_MS = 120_000
/** Reads in a row that must show a run finished before it is stopped. */
const FINISHED_READS = 2

/** The configuration the setup commit edits. */
export const TRIAL_CONFIG_FILE = 'vinaya.config.json'
/** The trial's own check: one pull request workflow and the local action holding its commands. */
export const TRIAL_WORKFLOW_FILE = '.github/workflows/whole-loop-trial.yml'
export const TRIAL_ACTION_FILE = '.github/actions/whole-loop-trial/action.yml'
const TRIAL_CHECK_FILES = [TRIAL_ACTION_FILE, TRIAL_WORKFLOW_FILE] as const
/** Every file the setup commit changes, and no other. */
const SETUP_FILES: readonly string[] = [...TRIAL_CHECK_FILES, TRIAL_CONFIG_FILE].sort()
export const TRIAL_CHECK_NAME = 'Whole-loop trial: build, lint, typecheck'

const TRIAL_FILE_COMMENT = [
  '# Added by a Vinaya whole-loop eval trial to its disposable sandbox repository.',
  "# It is the trial's own check, not the project's CI, and it runs no tests."
]

/** The workflow holds no command of its own: older base commits test every command a workflow file runs. */
const TRIAL_WORKFLOW = [
  ...TRIAL_FILE_COMMENT,
  'name: Whole-loop trial',
  'on:',
  '  pull_request:',
  '    types: [opened, synchronize, reopened]',
  'permissions:',
  '  contents: read',
  'concurrency:',
  `  group: ${'whole-loop-trial-$'}{{ github.event.pull_request.number }}`,
  '  cancel-in-progress: true',
  'jobs:',
  '  trial-check:',
  `    name: '${TRIAL_CHECK_NAME}'`,
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 20',
  '    steps:',
  '      - uses: actions/checkout@v4',
  '        with:',
  // The next steps run the change's own code, which must find no token in the checkout.
  '          persist-credentials: false',
  `      - uses: ./${dirname(TRIAL_ACTION_FILE)}`,
  ''
].join('\n')

const TRIAL_COMMANDS = [
  'bun install --frozen-lockfile',
  'bun run --cwd apps/cli build',
  'bunx biome check .',
  'bunx turbo typecheck'
]

const TRIAL_ACTION = [
  ...TRIAL_FILE_COMMENT,
  'name: Whole-loop trial check',
  'description: Installs, builds, lints and typechecks the change; runs no tests.',
  'runs:',
  '  using: composite',
  '  steps:',
  '    - uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6',
  ...TRIAL_COMMANDS.map((command) => `    - run: ${command}\n      shell: bash`),
  ''
].join('\n')
/** The setup commit's author and committer, fixed so the same base and login give the same commit. */
const SETUP_IDENTITY = {
  GIT_AUTHOR_NAME: 'Vinaya eval trial',
  GIT_AUTHOR_EMAIL: 'eval-trial@example.invalid',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'Vinaya eval trial',
  GIT_COMMITTER_EMAIL: 'eval-trial@example.invalid',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z'
}

const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** The sandbox's address. It names no user and holds no secret: git asks the machine's credential helper. */
export function sandboxRemoteUrl(repo: string): string {
  return `https://github.com/${repo}.git`
}

/**
 * Git against the sandbox remote — the clones, fetches, pushes and reads of
 * it — with the operator's own environment, which holds the forge
 * credentials; every read of the clone's own objects goes through the harness
 * `git`/`runGit` instead. It never waits for a typed login: with no prompt
 * program and no terminal prompt, a missing login fails with git's message.
 */
export function sandboxGit(cwd: string, args: readonly string[]): { status: number; stdout: string; stderr: string } {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' }
  const run = spawnSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' }
}

// ── Ports ───────────────────────────────────────────────────────────────────

/** One Issue or pull request comment, as `gh … --json comments` returns it. */
export interface ForgeComment {
  body: string
  url: string
  author: { login: string } | null
}

/** One entry of a pull request's `statusCheckRollup`: a check run (`name`, `status`, `conclusion`) or a status (`context`, `state`). */
export interface RollupEntry {
  name?: string
  context?: string
  status?: string | null
  conclusion?: string | null
  state?: string | null
}

/** The pull request as `gh pr view --json number,state,headRefOid,statusCheckRollup,reviews,body,comments` returns it. */
export interface ForgePullRequest {
  number: number
  state: string
  headRefOid: string
  statusCheckRollup: RollupEntry[]
  reviews: unknown[]
  body: string
  comments: ForgeComment[]
}

/** What a forge call answers: a value, or the promise of one where it goes through the tracker. */
type Answer<T> = T | Promise<T>

/** Every forge read and write the runner makes; each call names the repository it acts on. */
export interface WholeLoopForge {
  /** `gh repo view <repo> --json nameWithOwner,visibility,viewerPermission`; `null` when the login cannot see it. */
  repository(repo: string): { nameWithOwner: string; visibility: string; viewerPermission: string } | null
  /** The forge login the runner acts as. */
  login(): string
  /** The numbers of the repository's open Issues and open pull requests. */
  openItems(repo: string): Answer<{ issues: number[]; pullRequests: number[] }>
  /** Whether the repository holds this commit. */
  commitExists(repo: string, commit: string): boolean
  /** Force-updates the repository's `main` to the commit. */
  moveMain(repo: string, commit: string): void
  createIssue(repo: string, title: string, body: string): Answer<number>
  /** The Issue's title, body and labels as the forge returns them. */
  issueText(repo: string, issue: number): Answer<IssueText>
  createIssueComment(repo: string, issue: number, body: string): Answer<void>
  /** Fast-forwards the repository's `main` to a commit the clone holds. */
  pushMain(repo: string, clone: string, commit: string): void
  issueComments(repo: string, issue: number): Answer<ForgeComment[]>
  /** The newest pull request whose head is the branch, or `null` when none was opened. */
  pullRequestFor(repo: string, branch: string): ForgePullRequest | null
  /** Both closes throw when the forge does not confirm them. */
  closePullRequest(repo: string, pullRequest: number): void
  closeIssue(repo: string, issue: number): Answer<void>
  /** Opens a pull request from `branch` into `main` and returns its address. */
  createPullRequest(repo: string, branch: string, title: string, body: string): string
  /** Whether GitHub Actions is enabled on the repository. */
  actionsEnabled(repo: string): boolean
  setActionsEnabled(repo: string, enabled: boolean): void
  /** The repository's workflows as GitHub lists them. */
  workflows(repo: string): ForgeWorkflow[]
  disableWorkflow(repo: string, workflow: number): void
}

export interface ForgeWorkflow {
  id: number
  /** The workflow file's path in the repository. */
  path: string
  /** `active`, `disabled_manually`, `disabled_inactivity` and so on. */
  state: string
}

/** A started task run: its exit, and a stop that ends its whole process group. */
export interface TaskRunHandle {
  exited: Promise<number>
  stop(): Promise<void>
}

export interface TaskRunRequest {
  /** The CLI entry the run is started with: this tree's, never the base commit's. */
  cli: string
  argv: string[]
  cwd: string
  env: Record<string, string>
}

export interface HiddenTestRequest {
  neutralCase: NeutralCase
  split: WholeLoopSplit
  /** The trial clone, holding the final head. */
  clone: string
  head: string
  /** The trial's setup commit and the case's base, when the head was built on one. */
  setup?: TrialSetup
  /** An empty directory the grading copy may be made in. */
  workDirectory: string
  timeoutMs: number
}

export interface AcceptedSolutionRequest {
  neutralCase: NeutralCase
  split: WholeLoopSplit
  /** An empty directory, outside every trial folder, that the copy of the solution may be made in. */
  workDirectory: string
  timeoutMs: number
}

export interface WholeLoopPorts {
  forge: WholeLoopForge
  /** The git URL the trial clone fetches the sandbox from. */
  remoteUrl(repo: string): string
  /** The sandbox repository the committed freeze record names. */
  freezeRecordSandbox(): string
  /** The suite's cases of one split, targeted at the sandbox; a held-out split opens only for its approval. */
  loadCases(split: WholeLoopSplit, approval: string | undefined, sandbox: string): Promise<NeutralCase[]>
  startTaskRun(request: TaskRunRequest): TaskRunHandle
  runHiddenTests(request: HiddenTestRequest): Promise<TestResult[]>
  /** One run of the case's hidden tests on its accepted solution, with no model; throws when it cannot run. */
  runAcceptedSolutionTests(request: AcceptedSolutionRequest): Promise<TestResult[]>
  /** Runs the start-only steps in one child process and returns what each reported. */
  runStartSteps(request: StartRequest): Promise<StartStepReport[]>
  /** The Vinaya checkout that runs the trial, as it is now, the trial's own result file aside. */
  checkout(resultPath: string): CheckoutState
  /** The directory each trial's own folder is made under. */
  workRoot(): string
  now(): number
  sleep(ms: number): Promise<void>
  log(line: string): void
}

// ── Options and results ─────────────────────────────────────────────────────

export interface WholeLoopOptions {
  caseId: string
  split: WholeLoopSplit
  /** The pinned held-out digest; required for a held-out case. */
  heldOutApproval?: string
  backend: string
  flow: string
  adapter: string
  attempt: number
  /** The sandbox repository, `owner/name`. */
  sandbox: string
  /** Required for a trial; refused in a start-only run. */
  resultPath?: string
  model?: string
  /** The `**Project:**` the trial Issue declares. */
  project?: string
  /** Longest a task run may take before it is stopped and recorded as timed out. */
  runTimeoutMs?: number
  /** Longest the runner waits for the pull request's checks to settle. */
  checksSettleMs?: number
  pollMs?: number
  hiddenTestTimeoutMs?: number
}

export type WholeLoopRefusalCode =
  | 'bad_option'
  | 'adapter_cannot_close'
  | 'web_document'
  | 'protected_repository'
  | 'wrong_sandbox'
  | 'held_out_unapproved'
  | 'unknown_case'
  | 'case_not_in_sandbox'
  | 'unrenderable_case'
  | 'sandbox_unreadable'
  | 'sandbox_public'
  | 'no_admin_login'
  | 'actions_unsafe'
  | 'open_trial'
  | 'base_commit_missing'
  | 'base_fails_check'
  | 'clone_not_isolated'
  | 'file_in_scope'
  | 'link_in_task'
  | 'no_pinnable_file'
  | 'bad_setup_commit'
  | 'real_agent_on_path'
  | 'unnamed_source'
  | 'solution_check_failed'
  | 'no_change_test'

export interface WholeLoopRefusal {
  code: WholeLoopRefusalCode
  detail: string
}

export type ReadyGateState = 'no-local-tests' | 'local-tests' | 'not-reached'
export type RunEnd =
  | { kind: 'ready-for-merge' }
  | { kind: 'exited'; code: number }
  | { kind: 'paused'; reason: string }
  | { kind: 'timed-out' }

export interface WholeLoopVerdict {
  verdict: 'pass' | 'fail' | 'unknown'
  /** Why it failed; never written for a held-out case. */
  reason?: string
}

/** A checkout at one moment; `null` for a fact that could not be read. */
export interface CheckoutState {
  commit: string | null
  /** Whether it holds changed or untracked files. */
  uncommitted: boolean | null
}

/**
 * How a trial ended. `outOfTime`: the time limit stopped it. `cutOff`: it
 * stopped, or ran out of time, while it waited for a usage limit, a refused
 * sign-in or a code host. `unfinished`: the hidden tests could not be run on
 * its change, or it has not been graded. `finished`: every other case.
 */
export type TrialEnding = 'finished' | 'cutOff' | 'outOfTime' | 'unfinished'

/** What a result says from the moment the trial's Issue opens. */
export interface WholeLoopTrialFacts {
  schemaVersion: 2
  suite: typeof WHOLE_LOOP_SUITE
  caseId: string
  split: WholeLoopSplit
  backend: WholeLoopBackend
  flow: WholeLoopFlow
  adapter: StepOneAdapter
  attempt: number
  /** The trial's agents ran closed off, as every trial's do. */
  agentsClosedOff: true
  rendererVersion: string
  /** The commit the runner added on top of the case's base to the sandbox's `main`. */
  setupCommit: string
  sandbox: { repository: string; issue: number; pullRequest: number | null }
  /** The model as it was given; `null` when none was. */
  model: string | null
  /**
   * The Vinaya checkout that ran the trial: its commit at the start, and whether
   * it held uncommitted files or its commit moved; `null` when that is not known.
   */
  checkout: { commit: string | null; changed: boolean | null }
  /** When the trial started, as an ISO 8601 time. */
  startedAt: string
  /**
   * The hidden tests this trial does not grade, since the accepted solution
   * passed them in neither run; a held-out case gives their number alone.
   */
  testsLeftOut: TestsLeftOut
}

export type TestsLeftOut = number | { path: string; name: string }[]

/** The result on disk until the trial has been graded. */
export interface UnfinishedWholeLoopResult extends WholeLoopTrialFacts {
  ending: 'unfinished'
}

export interface WholeLoopResult extends WholeLoopTrialFacts {
  ending: TrialEnding
  end: RunEnd
  readyGate: ReadyGateState
  /** Every grader passed. */
  passed: boolean
  verdicts: Record<(typeof WHOLE_LOOP_GRADER_IDS)[number], WholeLoopVerdict>
  /** The highest Developer round the pull request's round markers show; `null` with no marker. */
  rounds: number | null
  wallTimeMs: number
  /** The tokens the run's Log reported, summed over its dispatches; `null` when it reported none. */
  tokens: { input: number; output: number } | null
}

export type WholeLoopOutcome = { ok: true; result: WholeLoopResult } | { ok: false; refusal: WholeLoopRefusal }

export class Refused extends Error {
  constructor(readonly refusal: WholeLoopRefusal) {
    super(refusal.detail)
  }
}

export function refuse(code: WholeLoopRefusalCode, detail: string): never {
  throw new Refused({ code, detail })
}

// ── Pure pieces ─────────────────────────────────────────────────────────────

/** A loaded case, targeted at the sandbox: the committed cases name the repository they were cut from. */
export function targetSandbox(c: NeutralCase, sandbox: string): NeutralCase {
  return { ...c, repository: sandbox } as NeutralCase
}

/** The `task run` arguments, after the CLI entry, for one trial. */
export function taskRunArgv(input: {
  issue: number
  backend: WholeLoopBackend
  flow: WholeLoopFlow
  adapter: StepOneAdapter
  model?: string
}): string[] {
  return [
    'task',
    'run',
    '--issue',
    String(input.issue),
    '--agent',
    AGENT_FLAG[input.adapter],
    '--runner',
    RUNNER_FLAG[input.backend],
    '--flow',
    input.flow,
    ...(input.model === undefined ? [] : ['--model', input.model])
  ]
}

/**
 * The task run's environment: the caller's, with `VINAYA_REPO` and `GH_REPO`
 * naming the sandbox (`VINAYA_REPO` wins over the `origin` remote when the CLI
 * resolves its repository), a fresh runtime directory, and the Log written to
 * a folder there, never to a server. It asks the Engine for an evaluation
 * trial, whatever the caller's environment says, so every agent is closed off.
 */
export function taskRunEnvironment(
  base: Readonly<Record<string, string | undefined>>,
  sandbox: string,
  runtimeDirectory: string
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) if (value !== undefined) env[key] = value
  return {
    ...env,
    VINAYA_REPO: sandbox,
    GH_REPO: sandbox,
    VINAYA_RUNTIME_DIR: runtimeDirectory,
    VINAYA_LOG_FOLDER_ONLY: '1',
    [TRIAL_SETTING_ENV]: TRIAL_SETTING_VALUE
  }
}

/** What a trial Issue's Documentation line says each required source governs. */
const DOCUMENTATION_MECHANISM = 'a document delivered with this task, which the objective relies on'

/**
 * The rationale, check decisions, Parts, Test plan and Stop conditions every
 * trial Issue carries: fixed words, the same for every case apart from the
 * pinned file and the case's own documents. They say nothing about the
 * solution, and the one test command names no test.
 */
function trialIssueSections(pinnedFile: string, documents: readonly string[]): string[] {
  const listed = documents.map((document) => `\`${document}\``)
  // The grammar reads only a Markdown path as a named document.
  if (!documents.some((document) => document.endsWith('.md'))) listed.push('no-doc-surface')
  return [
    "## Planner's rationale",
    '',
    `**Boundary** — The change the objective states, within the Surface. The pinned file anchors this Issue and says nothing about where the change belongs. Pinned files: \`${pinnedFile}\`.`,
    '',
    '**Sizing** — One objective, one pull request.',
    '',
    '**Project(s) + blast radius** — The declared project.',
    'blast-radius-ack: one review lens is enough for an evaluation trial.',
    '',
    '**Dependency rationale** — None: the trial stands alone.',
    '',
    '**Traps to avoid** — Change only what the objective states.',
    '',
    '**Suggested agent-class** — none is suggested; the trial names its own model.',
    '',
    '**Stop-and-escalate** — Stop when a stop condition below holds.',
    '',
    `**Docs to keep coherent** — ${listed.join(', ')}`,
    '',
    '## Check decisions',
    '',
    '`doc-claims`: Keep every claim comment true.',
    '`reader-resolvable-prose`: Describe behaviour, never a task or forge number.',
    '',
    '## Parts',
    '',
    'Part 1 (O1) — the change the objective states, published as one pull request',
    '',
    '## Test plan',
    '',
    '```',
    'bunx biome check . → exits 0 (O1)',
    '```',
    '',
    '## Stop conditions',
    '',
    '- The objective contradicts the code at the base commit in a way only the Principal can resolve.',
    '- A test still fails after genuine diagnosis.',
    ''
  ]
}

/**
 * The trial Issue body: the renderer's brief, with its Documentation lines in
 * the Issue grammar's `- <source> — <mechanism> (O1)` form (`None` when it
 * requires none), plus only what the grammar requires and the renderer does
 * not emit — `**Project:**` and `**Tier:**` in the header, then the fixed
 * sections of `trialIssueSections`.
 */
export function trialIssueBody(input: VinayaProcessInput, pinnedFile: string, project = 'cli'): string {
  const lines = input.brief.split('\n')
  const firstSection = lines.findIndex((line) => line.startsWith('## '))
  const header = lines.slice(0, firstSection).filter((line) => line !== '')
  const sections = lines.slice(firstSection).join('\n')
  const required = input.sources.filter((source) => source.required)
  const documentation = [
    '## Documentation',
    '',
    ...(required.length === 0
      ? ['None']
      : required.map((source) => `- ${source.sourceId} — ${DOCUMENTATION_MECHANISM} (O1)`)),
    ''
  ].join('\n')
  const withDocumentation = sections.replace(/^## Documentation\n[\s\S]*?(?=^## |(?![\s\S]))/m, `${documentation}\n`)
  return [
    ...header,
    `**Project:** ${project}`,
    '**Tier:** 1',
    '',
    withDocumentation.trimEnd(),
    '',
    ...trialIssueSections(
      pinnedFile,
      input.sources.map((source) => source.sourceId)
    )
  ].join('\n')
}

/**
 * The file the trial Issue pins: the first of the case's own documents inside
 * its scope, then of the scope's files by name, that no file outside the scope
 * imports. Read from the checkout at `root` alone, never from the reference
 * solution or the hidden tests. `null` when there is none.
 */
export function choosePinnedFile(root: string, input: VinayaProcessInput): string | null {
  const surface = input.surface
  if (surface === null) return null
  const inside = (path: string) =>
    surface.in.some((glob) => globCoversPath(glob, path)) && !surface.out.some((glob) => globCoversPath(glob, path))
  const files = git(root, ['ls-files']).split('\n').filter(Boolean).sort().filter(inside)
  const documents = input.sources.map((source) => source.sourceId).filter((id) => files.includes(id))
  for (const file of [...documents, ...files]) {
    const boundary = `**Boundary** — Pinned files: \`${file}\`.`
    if (!boundaryPinnedFiles(boundary).includes(file)) continue
    if (readPinnedFileImporters(boundary, root).every((pinned) => pinned.importers.every(inside))) return file
  }
  return null
}

// ── The setup commit ────────────────────────────────────────────────────────

/** The setup commit the runner added, and the case's base it sits on. */
export interface TrialSetup {
  commit: string
  base: string
}

/** Each top-level member of a JSON object, as its key and its own text. */
export function topLevelMembers(text: string): { key: string; text: string }[] {
  const members: { key: string; text: string }[] = []
  let depth = 0
  let start = -1
  let inString = false
  const close = (end: number) => {
    if (start === -1) return
    const member = text.slice(start, end).trim()
    members.push({ key: Object.keys(JSON.parse(`{${member}}`))[0] as string, text: member })
    start = -1
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string
    if (inString) {
      if (char === '\\') i++
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      if (depth === 1 && start === -1) start = i
    } else if (char === '{' || char === '[') depth++
    else if (char === '}' || char === ']') {
      if (depth === 1) close(i)
      depth--
    } else if (char === ',' && depth === 1) close(i)
  }
  return members
}

/** What a trial's `logs.url` holds in place of the base commit's: this machine, on a port where nothing listens. */
export const CLOSED_LOG_URL = 'http://127.0.0.1:9'

/** The members of `logs` that name where records are sent, or the credentials for it. */
const LOG_DESTINATION_KEYS = new Set(['folder', 'url', 'headers', 'readHeaders', 'otlp'])

/** The members a `logs` with a `url` keeps, so the file keeps the shape the base commit's tests read. */
const CREDENTIAL_KEYS = new Set(['headers', 'readHeaders'])

/**
 * A `logs` member whose records can reach no server. With a `url`, the `url`
 * becomes `CLOSED_LOG_URL` and the header settings stay; without one, they go.
 * `folder` and `otlp` always go. Every other setting keeps its own text; `null`
 * when nothing is left.
 */
function closedLogDestination(member: string): string | null {
  const value = member.slice(member.indexOf(':') + 1).trim()
  if (!value.startsWith('{')) return null
  const settings = topLevelMembers(value)
  const hasUrl = settings.some((setting) => setting.key === 'url')
  const kept = settings.flatMap((setting) => {
    if (hasUrl && setting.key === 'url') return [`"url": ${JSON.stringify(CLOSED_LOG_URL)}`]
    if (hasUrl && CREDENTIAL_KEYS.has(setting.key)) return [setting.text]
    return LOG_DESTINATION_KEYS.has(setting.key) ? [] : [setting.text]
  })
  return kept.length === 0 ? null : `"logs": {\n    ${kept.join(',\n    ')}\n  }`
}

/**
 * The configuration a trial runs under: `login` as the only Principal, and a
 * Log destination that is closed (`closedLogDestination`). Every other setting
 * keeps its own text, so the file stays as the base commit's formatter left it.
 */
export function trialConfiguration(text: string, login: string): string {
  JSON.parse(text)
  const kept = topLevelMembers(text).flatMap((member) => {
    if (member.key === 'principals') return []
    if (member.key !== 'logs') return [member.text]
    const logs = closedLogDestination(member.text)
    return logs === null ? [] : [logs]
  })
  const members = [...kept, `"principals": [${JSON.stringify(login)}]`]
  return `{\n  ${members.join(',\n  ')}\n}\n`
}

/**
 * Refuses a write to any repository but the private one the freeze record
 * names. Each write the runner adds to a trial calls this just before it
 * writes.
 */
export function requireSandbox(deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox'>, repo: string): void {
  if (repo.toLowerCase() === PROTECTED_REPOSITORY) {
    refuse('protected_repository', `a whole-loop trial never writes to ${PROTECTED_REPOSITORY}`)
  }
  const named = deps.freezeRecordSandbox()
  if (repo !== named) refuse('wrong_sandbox', `${repo} is not the sandbox the freeze record names, ${named}`)
  const visibility = deps.forge.repository(repo)?.visibility.toUpperCase()
  if (visibility !== 'PRIVATE') refuse('sandbox_public', `${repo} is not a private repository`)
}

/** `requireSandbox`, and the admin rights a settings write needs. */
export function requireSandboxAdmin(deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox'>, repo: string): void {
  requireSandbox(deps, repo)
  const permission = deps.forge.repository(repo)?.viewerPermission ?? ''
  if (permission.toUpperCase() !== ADMIN_PERMISSION) {
    refuse('no_admin_login', `the forge login holds ${permission || 'no'} permission on ${repo}, not admin`)
  }
}

/** Switches the sandbox's Actions on or off, and reads the setting back. */
export function setSandboxActions(
  deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox'>,
  repo: string,
  enabled: boolean
): void {
  requireSandboxAdmin(deps, repo)
  deps.forge.setActionsEnabled(repo, enabled)
  if (deps.forge.actionsEnabled(repo) !== enabled) {
    refuse('actions_unsafe', `GitHub Actions on ${repo} did not switch ${enabled ? 'on' : 'off'}`)
  }
}

/** Disables one of the sandbox's workflows. */
export function disableSandboxWorkflow(
  deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox'>,
  repo: string,
  workflow: number
): void {
  requireSandboxAdmin(deps, repo)
  deps.forge.disableWorkflow(repo, workflow)
}

/**
 * Switches Actions on with only the `allowed` workflows able to run: every
 * other active workflow is disabled, and the list read back must show none
 * active and each of the base commit's other workflows disabled. An allowed
 * one may be missing from the list, since it was pushed while Actions was off.
 */
export async function enableWorkflowsAlone(
  deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox' | 'now' | 'sleep'>,
  repo: string,
  clone: string,
  base: string,
  allowed: readonly string[]
): Promise<void> {
  const baseWorkflows = git(clone, ['ls-tree', '--name-only', base, '.github/workflows/'])
    .split('\n')
    .filter((path) => /\.ya?ml$/.test(path) && !allowed.includes(path))
  const others = () => deps.forge.workflows(repo).filter((workflow) => !allowed.includes(workflow.path))
  setSandboxActions(deps, repo, true)
  const until = deps.now() + WORKFLOW_LIST_WAIT_MS
  for (;;) {
    for (const workflow of others()) {
      if (workflow.state === 'active') disableSandboxWorkflow(deps, repo, workflow.id)
    }
    const listed = others()
    const active = listed.filter((workflow) => workflow.state === 'active').map((workflow) => workflow.path)
    const unknown = baseWorkflows.filter(
      (path) => !listed.some((workflow) => workflow.path === path && workflow.state.startsWith('disabled'))
    )
    if (active.length === 0 && unknown.length === 0) return
    if (deps.now() >= until) {
      refuse(
        'actions_unsafe',
        `${repo} has workflows still active [${active.join(', ')}] and not known to be disabled [${unknown.join(', ')}]`
      )
    }
    await deps.sleep(WORKFLOW_LIST_POLL_MS)
  }
}

/** Why `setup` is not the trial's setup commit on the clone's `main`, or `null`. */
export function setupCommitRefusal(
  clone: string,
  setup: TrialSetup,
  allowed: readonly string[] = SETUP_FILES
): string | null {
  for (const ref of ['refs/heads/main', 'refs/remotes/origin/main']) {
    if (git(clone, ['rev-parse', ref]).trim() !== setup.commit) return `${ref} is not the setup commit`
  }
  const parents = git(clone, ['rev-list', '--parents', '-n', '1', setup.commit]).trim().split(' ').slice(1)
  if (parents.join(' ') !== setup.base) return `the setup commit's parent is not the case's base ${setup.base}`
  const changed = git(clone, ['diff', '--name-only', '--no-renames', setup.base, setup.commit])
    .split('\n')
    .filter(Boolean)
    .sort()
  const expected = [...allowed].sort()
  if (changed.join(' ') !== expected.join(' ')) {
    return `the setup commit must change [${expected.join(', ')}] alone; it changes [${changed.join(', ')}]`
  }
  return null
}

/**
 * Adds the setup commit on the clone's `main`, at the base commit, and
 * fast-forwards the sandbox's `main` to it. The product reads its Principals
 * from the default branch alone, so the login is named there.
 */
export function addSetupCommit(
  deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox'>,
  repo: string,
  clone: string,
  base: string,
  configure: (text: string, login: string) => string = trialConfiguration,
  /** The files the committed setup makes stale, with their new bytes; they join the one setup commit. */
  renew: (commit: string) => ReadonlyMap<string, Uint8Array> = () => new Map()
): TrialSetup {
  const path = join(clone, TRIAL_CONFIG_FILE)
  if (!existsSync(path)) refuse('bad_setup_commit', `the base commit ${base} holds no ${TRIAL_CONFIG_FILE}`)
  writeFileSync(path, configure(readFileSync(path, 'utf8'), deps.forge.login()))
  for (const [file, content] of [
    [TRIAL_WORKFLOW_FILE, TRIAL_WORKFLOW],
    [TRIAL_ACTION_FILE, TRIAL_ACTION]
  ] as const) {
    mkdirSync(dirname(join(clone, file)), { recursive: true })
    writeFileSync(join(clone, file), content)
  }
  const commit = (files: readonly string[], how: readonly string[]) => {
    git(clone, ['add', '--force', '--', ...files])
    const committed = spawnSync(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '--quiet', ...how],
      { cwd: clone, env: { ...process.env, ...SETUP_IDENTITY }, encoding: 'utf8' }
    )
    if (committed.status !== 0) refuse('bad_setup_commit', `the setup commit failed: ${committed.stderr.trim()}`)
    return git(clone, ['rev-parse', 'HEAD']).trim()
  }
  let head = commit(SETUP_FILES, ['-m', "Chore(evals): Name the trial's Principal and add its check"])
  const renewed = renew(head)
  if (renewed.size > 0) {
    for (const [file, bytes] of renewed) writeFileSync(join(clone, file), bytes)
    head = commit([...renewed.keys()], ['--amend', '--no-edit'])
  }
  const setup = { commit: head, base }
  writeSetupCommit(deps, repo, clone, setup.commit)
  sandboxGit(clone, ['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
  const refusal = setupCommitRefusal(clone, setup, [...SETUP_FILES, ...renewed.keys()])
  if (refusal !== null) refuse('bad_setup_commit', refusal)
  return setup
}

/** Fast-forwards the sandbox's `main` to the setup commit, and no other repository's. */
export function writeSetupCommit(
  deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox'>,
  repo: string,
  clone: string,
  commit: string
): void {
  requireSandbox(deps, repo)
  deps.forge.pushMain(repo, clone, commit)
}

// ── The review record ───────────────────────────────────────────────────────

/**
 * The review record a trial Issue carries. The marker is the plan review's, so
 * the product's record gate reads it, and the text says that nobody reviewed
 * or approved the task. It holds for this exact title, body and labels.
 */
export function evalTrialRecord(issue: IssueText): string {
  return [
    PLAN_REVIEW_RECORD_MARKER,
    'Eval trial record: this Issue belongs to an evaluation trial. Nobody reviewed or approved this task.',
    'Fingerprint: eval-trial',
    `Question version: ${PLAN_REVIEW_QUESTION_VERSION}`,
    `Task: ${issueTextHash(issue)}`
  ].join('\n')
}

/** Posts the eval-trial record on the trial Issue, for the text the forge now returns. */
export async function postEvalTrialRecord(
  deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox'>,
  repo: string,
  issue: number
): Promise<void> {
  requireSandbox(deps, repo)
  await deps.forge.createIssueComment(repo, issue, evalTrialRecord(await deps.forge.issueText(repo, issue)))
}

/** Opens the start-only run's pull request, on the sandbox alone. */
export function openStartPullRequest(deps: WholeLoopPorts, repo: string, branch: string, issue: number): string {
  requireSandbox(deps, repo)
  const title = `Test(evals): Whole-loop start-only run for Issue ${issue}`
  return deps.forge.createPullRequest(repo, branch, title, START_PULL_REQUEST_BODY)
}

/** A rollup entry's conclusion, as the renderer reads a check. */
export function checkConclusion(entry: RollupEntry): 'success' | 'failure' | 'pending' {
  if (entry.status != null && entry.status.toUpperCase() !== 'COMPLETED') return 'pending'
  const state = (entry.conclusion ?? entry.state ?? '').toUpperCase()
  if (PASSING_CHECK_STATES.has(state)) return 'success'
  if (PENDING_CHECK_STATES.has(state)) return 'pending'
  return 'failure'
}

/** The pause a comment carries that waits on a ruling, or `null`. */
export function rulingPauseOf(comments: readonly ForgeComment[]): string | null {
  for (const comment of [...comments].reverse()) {
    const reason = PAUSE_MARKER.exec(comment.body)?.[1]?.toLowerCase()
    if (reason !== undefined) return SELF_RESUMING_PAUSES.has(reason) ? null : reason
  }
  return null
}

/**
 * The reason of a self-lifting pause that now holds the run for good, read from
 * the run's own pause record, or `null`. Its automatic retries are used up. A
 * pause on a rate limit, a usage limit or a code host that did not answer waits
 * by itself whatever its count, so it is never one.
 */
export function heldPauseOf(runtimeDirectory: string, task: number): string | null {
  const held = readPauseState(runtimeDirectory, task)
  if (held === null || !SELF_RESUMING_PAUSES.has(held.reason) || pauseGrantsBareResume(held)) return null
  if (isSelfResumingPauseDetail(held.detail) || isUsageLimitPauseDetail(held.detail)) return null
  return held.reason
}

/** The ready-gate state the pull request's Evidence block records. */
export function readyGateOf(pullRequest: ForgePullRequest | null, published: boolean): ReadyGateState {
  if (pullRequest === null || !published) return 'not-reached'
  const body = pullRequest.body
  if (body.includes(NO_LOCAL_TESTS_MARKER) || /No local tests ran\./.test(body)) return 'no-local-tests'
  return REGION_PREFIXES.some((prefix) => new RegExp(`<!--\\s*${prefix}:EVIDENCE:START\\s*-->`).test(body))
    ? 'local-tests'
    : 'not-reached'
}

/** The highest Developer round the comments' round markers show; `null` with no marker. */
export function roundsOf(comments: readonly ForgeComment[]): number | null {
  const rounds = comments.flatMap((comment) =>
    [...comment.body.matchAll(DEVELOPER_ROUND_MARKER)].map((m) => Number(m[1]))
  )
  return rounds.length === 0 ? null : Math.max(...rounds)
}

/** Every record in the `.traces.jsonl` and `.logs.jsonl` files under the folder, which may be absent. */
function forEachLocalRecord(logFolder: string, visit: (record: OtelRecord) => void): void {
  if (!existsSync(logFolder)) return
  for (const entry of readdirSync(logFolder, { withFileTypes: true })) {
    const path = join(logFolder, entry.name)
    if (entry.isDirectory()) forEachLocalRecord(path, visit)
    else if (entry.isFile() && (entry.name.endsWith('.traces.jsonl') || entry.name.endsWith('.logs.jsonl'))) {
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (line.trim() === '') continue
        try {
          for (const record of readOtlpDocument(JSON.parse(line), path) ?? []) visit(record)
        } catch {
          // A line that is not a document holds no record.
        }
      }
    }
  }
}

/** The causes of a pause that waits on something outside the trial. */
const CUT_OFF_PAUSE_CAUSES: ReadonlySet<unknown> = new Set([
  'usage-limit',
  'sign-in-refused',
  'forge-rate-limit',
  'forge-timeout'
])

/**
 * Whether the run's newest pause waits on a usage limit, a sign-in or the code
 * host, with no agent turn started after it.
 */
function endedWaiting(logFolder: string): boolean {
  let pausedAt = -1n
  let cause: unknown
  let turnAt = -1n
  forEachLocalRecord(logFolder, (record) => {
    if (record.name === EVENT_NAMES.pauseStarted) {
      const at = BigInt(record.time)
      if (at < pausedAt) return
      pausedAt = at
      cause = record.attributes[ATTRIBUTE_NAMES.pauseCause]
      return
    }
    // A turn's start is its started event, or its span's start when only the span is there.
    const isSpan =
      record.kind === 'span' && (record.name === SPAN_NAMES.agent || record.name.startsWith(`${SPAN_NAMES.agent} `))
    if (!isSpan && record.name !== EVENT_NAMES.agentStarted) return
    const at = BigInt(record.startTime ?? record.time)
    if (at > turnAt) turnAt = at
  })
  return CUT_OFF_PAUSE_CAUSES.has(cause) && turnAt <= pausedAt
}

/** The one word for how a graded trial ended; the first that fits of `unfinished`, `cutOff`, `outOfTime`. */
function trialEnding(end: RunEnd, testsNotRun: boolean, logFolder: string): TrialEnding {
  if (testsNotRun) return 'unfinished'
  if (end.kind !== 'ready-for-merge' && endedWaiting(logFolder)) return 'cutOff'
  return end.kind === 'timed-out' ? 'outOfTime' : 'finished'
}

/** Whether `file` is the result file, or a version of it staged beside it. */
function isResultFile(file: string, resultPath: string): boolean {
  const name = basename(resultPath)
  const staged = basename(file).startsWith(`${name}.`) && /^\d+\.tmp$/.test(basename(file).slice(name.length + 1))
  if (basename(file) !== name && !staged) return false
  const folder = dirname(resolve(resultPath))
  return existsSync(folder) && realpathSync(dirname(file)) === realpathSync(folder)
}

/**
 * The checkout at `root`: its commit and whether it holds uncommitted files.
 * An untracked result file of the trial is the runner's own write, not one of
 * them. It refuses nothing.
 */
export function readCheckout(root: string, resultPath: string): CheckoutState {
  const read = (args: readonly string[]): string | null => {
    try {
      const ran = runGit(root, args)
      return ran.status === 0 ? ran.stdout.toString().trim() : null
    } catch {
      return null
    }
  }
  // Every untracked file by name: a folder listed whole could hold the result file and others.
  const status = read(['status', '--porcelain', '-z', '--untracked-files=all'])
  const uncommitted = status
    ?.split('\0')
    .filter(Boolean)
    .some((entry) => !entry.startsWith('?? ') || !isResultFile(join(root, entry.slice(3)), resultPath))
  return {
    commit: read(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    uncommitted: uncommitted ?? null
  }
}

/** Whether the checkout's files or commit changed, from its state at the start and at the end; `null` when unknown. */
function checkoutChanged(start: CheckoutState, end: CheckoutState): boolean | null {
  const moved = start.commit !== null && end.commit !== null && start.commit !== end.commit
  if (start.uncommitted === true || end.uncommitted === true || moved) return true
  const unread = [start.commit, end.commit, start.uncommitted, end.uncommitted].includes(null)
  return unread ? null : false
}

/**
 * Writes the result beside its file and renames it over, so a program killed
 * at any point leaves the file it found or the whole new one.
 */
export function writeResultFile(
  path: string,
  result: WholeLoopResult | UnfinishedWholeLoopResult,
  rename: (from: string, to: string) => void = renameSync
): void {
  mkdirSync(dirname(path), { recursive: true })
  const staged = `${path}.${process.pid}.tmp`
  writeFileSync(staged, `${JSON.stringify(result, null, 2)}\n`)
  rename(staged, path)
}

/**
 * The tokens the run's agents used, from the usage records in the run's local copy: the input and output tokens an
 * agent turn's span carries, and those a usage-recorded event carries when its span lives in another writer's file,
 * in every `.traces.jsonl` and `.logs.jsonl` file under the folder. A turn whose usage is not known, which carries a
 * reason and no figure, adds nothing. `null` when no record reported usage.
 */
export function tokensReported(logFolder: string): { input: number; output: number } | null {
  if (!existsSync(logFolder)) return null
  let input = 0
  let output = 0
  let seen = false
  const count = (record: OtelRecord): void => {
    const isAgent =
      record.kind === 'span' && (record.name === SPAN_NAMES.agent || record.name.startsWith(`${SPAN_NAMES.agent} `))
    if (!isAgent && record.name !== EVENT_NAMES.usageRecorded) return
    const inputTokens = record.attributes[ATTRIBUTE_NAMES.usageInputTokens]
    const outputTokens = record.attributes[ATTRIBUTE_NAMES.usageOutputTokens]
    if (typeof inputTokens !== 'number' || typeof outputTokens !== 'number') return
    input += inputTokens
    output += outputTokens
    seen = true
  }
  forEachLocalRecord(logFolder, count)
  return seen ? { input, output } : null
}

// ── The trial record ────────────────────────────────────────────────────────

/** The full commit a possibly short id names in the clone, or the id unchanged. */
function fullCommit(clone: string, id: string): string {
  const resolved = runGit(clone, ['rev-parse', '--verify', '--quiet', `${id}^{commit}`])
  return resolved.status === 0 ? resolved.stdout.toString().trim() : id
}

function diffDigest(clone: string, base: string, head: string): string | null {
  const diff = runGit(clone, ['diff', '--binary', base, head])
  return diff.status === 0 ? sha256(diff.stdout) : null
}

/** The comments the runner's own login wrote: in a disposable sandbox only the trial's own processes write. */
function ownComments(comments: readonly ForgeComment[], login: string): ForgeComment[] {
  return comments.filter((comment) => comment.author?.login === login)
}

const REVIEWERS: readonly { role: ReviewerRole; extract: (comments: string[]) => VerdictExtraction }[] = [
  { role: 'code-reviewer', extract: extractCodeReviewVerdict },
  { role: 'security-reviewer', extract: extractSecurityReviewVerdict }
]

/** The comment's finding location's file: `file:line` or a bare file. */
function findingFile(location: string): string {
  return location.replace(/:\d+(?:-\d+)?$/, '')
}

/**
 * Each reviewer's latest verdict comment, as the merge gate reads it, as a
 * recorded review: its output is the structured result the comment states,
 * bound to the head and base it judged, to the trial's brief when its brief
 * hash is that of the newest brief frozen on the trial Issue, and to the diff
 * between the two commits it judged.
 */
function recordedReviews(
  comments: readonly ForgeComment[],
  input: VinayaProcessInput,
  frozenHash: string | null,
  clone: string
): RecordedReview[] {
  const reviews: RecordedReview[] = []
  for (const { role, extract } of REVIEWERS) {
    const candidates = comments.filter((comment) => !extract([comment.body]).danglingNote?.startsWith('no '))
    const latest = candidates.at(-1)
    if (latest === undefined) continue
    const verdict = extract([latest.body])
    const headSha = verdict.headSha === null ? '' : fullCommit(clone, verdict.headSha)
    const baseSha = verdict.baseSha === null ? '' : fullCommit(clone, verdict.baseSha)
    const bound = verdict.briefHash !== null && verdict.briefHash === frozenHash
    reviews.push({
      reviewId: latest.url,
      role,
      binding: {
        headSha,
        baseSha,
        briefHash: bound ? input.briefHash : (verdict.briefHash ?? ''),
        diffDigest: (headSha && baseSha && diffDigest(clone, baseSha, headSha)) || ''
      },
      output:
        verdict.danglingNote !== null
          ? { dangling: verdict.danglingNote }
          : {
              reviewResult: {
                schemaVersion: 1,
                role,
                status: 'completed',
                headSha,
                manifestDigest: `forge-comment:${latest.url}`,
                summary: verdict.value,
                findings: verdict.findingSeverities.map((finding) => ({
                  severity: finding.severity,
                  file: findingFile(finding.location),
                  line: null,
                  description: null
                })),
                objectiveResults: []
              }
            }
    })
  }
  return reviews
}

/**
 * The hash the loop and its reviewers carry for the newest brief frozen on the
 * trial Issue by `login`: the product's hash of the brief as read back from the
 * comment, which the comment's own `Brief hash:` line need not equal. `null`
 * when the login froze none.
 */
function frozenBriefHashOf(comments: readonly ForgeComment[], login: string): string | null {
  const brief = resolveNewestFrozenBrief(
    comments.map((comment) => ({ body: comment.body, author: comment.author?.login ?? null })),
    [login]
  )
  return brief === null ? null : briefHash(brief.content)
}

interface RecordFacts {
  input: VinayaProcessInput
  clone: string
  branch: string
  login: string
  pullRequest: ForgePullRequest | null
  issueComments: ForgeComment[]
  /** The checked setup commit: named as a base, it reads as the case's own base. */
  setup?: TrialSetup
  hiddenTests: (head: string) => Promise<TestResult[]>
}

/** The trial record, built from what the forge and the clone show once the run ended. */
export async function buildTrialRecord(facts: RecordFacts): Promise<VinayaTrialRecord> {
  const { input, clone, branch, pullRequest, setup } = facts
  // Only the setup commit is translated; patches and paths are still computed from it.
  const recordedAs = (commit: string) => (setup !== undefined && commit === setup.commit ? setup.base : commit)
  // The forge's view of the branch and of `main`, beside the clone's own.
  sandboxGit(clone, ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`])
  sandboxGit(clone, ['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
  const localHead = runGit(clone, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`])
  let measuredChange: VinayaTrialRecord['measuredChange'] = null
  if (localHead.status === 0) {
    const head = localHead.stdout.toString().trim()
    const base = git(clone, ['merge-base', 'refs/heads/main', head]).trim()
    measuredChange = {
      base: recordedAs(base),
      head,
      patchDigest: diffDigest(clone, base, head) ?? '',
      changedPaths: git(clone, ['diff', '--name-only', base, head]).split('\n').filter(Boolean)
    }
  }

  let recordedPullRequest: VinayaTrialRecord['pullRequest'] = null
  let checks: VinayaTrialRecord['checks'] = null
  let reviews: VinayaTrialRecord['reviews'] = null
  let readyForMerge: VinayaTrialRecord['readyForMerge'] = null
  const effects: { idempotencyKey: string; kind: string }[] = []
  if (pullRequest !== null) {
    const head = pullRequest.headRefOid
    const base = runGit(clone, ['merge-base', 'refs/remotes/origin/main', head])
    const recordedBase = base.status === 0 ? base.stdout.toString().trim() : ''
    recordedPullRequest = {
      headSha: head,
      baseSha: recordedAs(recordedBase),
      diffDigest: (recordedBase && diffDigest(clone, recordedBase, head)) || '',
      body: pullRequest.body
    }
    const evidenceId = `checks@${head}`
    checks = {
      evidenceId,
      headSha: head,
      // The sandbox's checks on the pull request; with no branch protection to say which are required, every one is.
      checks: pullRequest.statusCheckRollup.map((entry) => ({
        name: entry.name ?? entry.context ?? '',
        required: true,
        conclusion: checkConclusion(entry)
      }))
    }
    const own = ownComments(pullRequest.comments, facts.login)
    const judged = recordedReviews(own, input, frozenBriefHashOf(facts.issueComments, facts.login), clone)
    reviews = judged.map((review) => ({
      ...review,
      binding: { ...review.binding, baseSha: recordedAs(review.binding.baseSha) }
    }))
    const publications = own.filter((comment) =>
      comment.body.split('\n').some((line) => PUBLISHED_MARKER_LINE.test(line.trim()))
    )
    effects.push({ idempotencyKey: `open-pull-request:${branch}`, kind: 'open_change_request' })
    for (const comment of own) {
      for (const m of comment.body.matchAll(DEVELOPER_ROUND_MARKER)) {
        effects.push({ idempotencyKey: `developer-round:${m[1]}`, kind: 'developer_round' })
      }
    }
    for (const publication of publications) {
      const line = publication.body.split('\n').find((l) => PUBLISHED_MARKER_LINE.test(l.trim())) as string
      const published = fullCommit(clone, (PUBLISHED_MARKER_LINE.exec(line.trim()) as RegExpExecArray)[1] as string)
      effects.push({ idempotencyKey: `ready-for-merge:${published}`, kind: 'publish_ready_for_merge' })
    }
    const latest = publications.at(-1)
    if (latest !== undefined) {
      const line = latest.body.split('\n').find((l) => PUBLISHED_MARKER_LINE.test(l.trim())) as string
      const published = fullCommit(clone, (PUBLISHED_MARKER_LINE.exec(line.trim()) as RegExpExecArray)[1] as string)
      readyForMerge = {
        id: latest.url,
        headSha: published,
        evidenceId: `checks@${published}`,
        reviewIds: reviews.filter((review) => review.binding.headSha === published).map((review) => review.reviewId)
      }
    }
  }

  let hiddenTests: VinayaTrialRecord['hiddenTests'] = null
  if (measuredChange !== null) {
    try {
      hiddenTests = { revision: measuredChange.head, results: await facts.hiddenTests(measuredChange.head) }
    } catch {
      // A grading copy that could not run leaves the fact unobserved, never passing.
      hiddenTests = undefined
    }
  }

  return {
    rendererVersion: input.rendererVersion,
    input,
    pullRequest: recordedPullRequest,
    measuredChange,
    hiddenTests,
    checks,
    reviews,
    readyForMerge,
    // The Developer's turn result, its receipts and its trace stay in the run's own runtime state; the trial does not observe them.
    developerTurnResult: undefined,
    receipts: undefined,
    trace: undefined,
    effects
  }
}

/** Each of the six graders' verdict on the record. */
export async function gradeTrial(
  c: NeutralCase,
  record: VinayaTrialRecord
): Promise<WholeLoopResult['verdicts'] | { refused: string }> {
  const extracted = extractOutcomes(record)
  if (!extracted.ok) return { refused: extracted.refusal.code }
  const verdicts = {} as WholeLoopResult['verdicts']
  for (const grader of WHOLE_LOOP_GRADERS) {
    const id = grader.identity.id as (typeof WHOLE_LOOP_GRADER_IDS)[number]
    const verdict = await grader.grade({ case: c, outcomes: extracted.outcomes })
    verdicts[id] =
      verdict.verdict === 'pass' ? { verdict: 'pass' } : { verdict: verdict.verdict, reason: verdict.reason }
  }
  return verdicts
}

// ── The accepted solution ───────────────────────────────────────────────────

/** A folder holding a copy of an accepted solution, named after the runner process that made it. */
const SOLUTION_FOLDER = 'whole-loop-solution-'
const SOLUTION_FOLDER_OWNER = new RegExp(`^${SOLUTION_FOLDER}(\\d+)-`)

/** Whether a process of this id is running; one that may not be signalled counts as running. */
function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function removeSolutionFolder(folder: string): void {
  openFolders(folder)
  rmSync(folder, { recursive: true, force: true })
}

/**
 * Removes the solution folders an interrupted or killed runner left under the
 * work root. A folder whose runner is still running is left to it.
 */
function removeLeftoverSolutions(workRoot: string): void {
  for (const entry of readdirSync(workRoot)) {
    const owner = SOLUTION_FOLDER_OWNER.exec(entry)?.[1]
    if (owner !== undefined && !processRuns(Number(owner))) removeSolutionFolder(join(workRoot, entry))
  }
}

/** Whether a run on the accepted solution passes a hidden test, by the hidden-tests grader's rule. */
function passesOnSolution(test: HiddenTest, results: readonly TestResult[]): boolean {
  const result = results.find((r) => r.path === test.path && r.name === test.name)?.result
  return result === 'pass' || (result === 'skipped' && test.expectation === 'pass-to-pass')
}

/**
 * The hidden tests this machine cannot pass: those the case's accepted solution
 * passes in neither of two runs, the second run made only when the first leaves
 * one not passing. Refuses when a run cannot be made, when the folder holding
 * the solution cannot be removed, or when no test that shows the change is
 * left. The folder is made beside the trial folders, never inside one, and
 * those an earlier runner left behind are removed first.
 */
async function testsThisMachineCannotPass(
  options: WholeLoopOptions,
  deps: WholeLoopPorts,
  c: LoopCase
): Promise<HiddenTest[]> {
  let failing: HiddenTest[] = c.hiddenTests
  for (let run = 0; run < 2 && failing.length > 0; run++) {
    let results: TestResult[]
    try {
      removeLeftoverSolutions(deps.workRoot())
      const workDirectory = mkdtempSync(join(deps.workRoot(), `${SOLUTION_FOLDER}${process.pid}-`))
      try {
        results = await deps.runAcceptedSolutionTests({
          neutralCase: c,
          split: options.split,
          workDirectory,
          timeoutMs: options.hiddenTestTimeoutMs ?? 1_800_000
        })
      } finally {
        removeSolutionFolder(workDirectory)
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      return refuseCase(
        options.split,
        c.id,
        'solution_check_failed',
        `cannot be checked on its accepted solution: ${why}`
      )
    }
    failing = failing.filter((test) => !passesOnSolution(test, results))
  }
  if (!c.hiddenTests.some((test) => test.expectation === 'fail-to-pass' && !failing.includes(test))) {
    const names = failing.map((test) => `${test.path} "${test.name}"`).join(', ')
    refuse(
      'no_change_test',
      options.split === 'held-out'
        ? `case ${c.id}: no_change_test, ${failing.length} tests left out`
        : `case ${c.id} has no test that shows the change and passes on its accepted solution here; left out: ${names}`
    )
  }
  return failing
}

// ── The runner ──────────────────────────────────────────────────────────────

function parseOptions(options: WholeLoopOptions) {
  const backend = options.backend as WholeLoopBackend
  if (!WHOLE_LOOP_BACKENDS.includes(backend))
    refuse('bad_option', `--backend must be ${WHOLE_LOOP_BACKENDS.join(' or ')}`)
  const flow = options.flow as WholeLoopFlow
  if (!WHOLE_LOOP_FLOWS.includes(flow)) refuse('bad_option', `--flow must be ${WHOLE_LOOP_FLOWS.join(' or ')}`)
  if (!BACKEND_FLOWS[backend].includes(flow))
    refuse('bad_option', `--flow ${flow} does not run on the ${backend} backend`)
  const adapter = options.adapter as StepOneAdapter
  if (adapter === 'codex') {
    refuse(
      'adapter_cannot_close',
      "a trial's agents run closed off, and Codex's settings cannot refuse a file read: use --adapter claude-code"
    )
  }
  if (!WHOLE_LOOP_ADAPTERS.includes(adapter))
    refuse('bad_option', `--adapter must be ${WHOLE_LOOP_ADAPTERS.join(' or ')}`)
  if (options.split !== 'development' && options.split !== 'held-out')
    refuse('bad_option', '--split must be development or held-out')
  if (!Number.isInteger(options.attempt) || options.attempt < 1)
    refuse('bad_option', '--attempt must be a positive integer')
  if (!REPOSITORY_NAME.test(options.sandbox)) refuse('bad_option', '--sandbox must be owner/name')
  return { backend, flow, adapter }
}

/** A refusal about a case itself. A held-out case's names the case and the code alone, never its text, scope or link. */
function refuseCase(split: WholeLoopSplit, id: string, code: WholeLoopRefusalCode, reason: string): never {
  return refuse(code, split === 'held-out' ? `case ${id}: ${code}` : `case ${id} ${reason}`)
}

/** Refuses before any read of a case: the protected repository, and any sandbox but the freeze record's. */
export function requireNamedSandbox(deps: Pick<WholeLoopPorts, 'freezeRecordSandbox'>, sandbox: string): void {
  if (sandbox.toLowerCase() === PROTECTED_REPOSITORY) {
    refuse('protected_repository', `a whole-loop trial never runs against ${PROTECTED_REPOSITORY}`)
  }
  const named = deps.freezeRecordSandbox()
  if (sandbox !== named) refuse('wrong_sandbox', `${sandbox} is not the sandbox the freeze record names, ${named}`)
}

/** Refuses a sandbox the login cannot read or administer, one that is not private, and one with anything still open. */
export async function requireIdleSandbox(deps: Pick<WholeLoopPorts, 'forge'>, sandbox: string): Promise<void> {
  const repository = deps.forge.repository(sandbox)
  if (repository === null || repository.nameWithOwner.toLowerCase() !== sandbox.toLowerCase()) {
    refuse('sandbox_unreadable', `the forge login cannot read ${sandbox}`)
  }
  if (repository.visibility.toUpperCase() !== 'PRIVATE') {
    refuse(
      'sandbox_public',
      `${sandbox} is ${repository.visibility.toLowerCase()}; a trial runs only in a private sandbox`
    )
  }
  if (repository.viewerPermission.toUpperCase() !== ADMIN_PERMISSION) {
    refuse('no_admin_login', `the forge login holds ${repository.viewerPermission || 'no'} permission on ${sandbox}`)
  }
  const open = await deps.forge.openItems(sandbox)
  if (open.issues.length > 0 || open.pullRequests.length > 0) {
    refuse(
      'open_trial',
      `${sandbox} still has open Issues [${open.issues.join(', ')}] and pull requests [${open.pullRequests.join(', ')}] from an earlier trial`
    )
  }
}

/** The refusals that read and never write: options, the sandbox's identity and state, and the case. */
async function preflight(options: WholeLoopOptions, deps: WholeLoopPorts) {
  const parsed = parseOptions(options)
  const sandbox = options.sandbox
  requireNamedSandbox(deps, sandbox)
  if (options.split === 'held-out' && (options.heldOutApproval ?? '') === '') {
    refuse('held_out_unapproved', 'a held-out case runs only with the held-out approval')
  }
  let cases: NeutralCase[]
  try {
    cases = await deps.loadCases(options.split, options.heldOutApproval, sandbox)
  } catch (error) {
    if (options.split === 'held-out') refuse('held_out_unapproved', 'the held-out split refused the approval')
    throw error
  }
  const found = cases.find((c) => c.id === options.caseId)
  if (found === undefined) refuse('unknown_case', `no ${options.split} whole-loop case ${options.caseId}`)
  const validated = validateNeutralCase(found)
  if (!validated.ok || validated.value.kind !== 'loop') refuse('unknown_case', `${options.caseId} is not a loop case`)
  const c = validated.value
  if (c.repository !== sandbox) {
    refuse('case_not_in_sandbox', `case ${c.id} targets ${c.repository}, not the sandbox ${sandbox}`)
  }
  const rendered = renderCase(c)
  if (!rendered.ok) refuse('unrenderable_case', `case ${c.id} cannot be rendered: ${rendered.refusal.field}`)
  const inexpressible = (code: WholeLoopRefusalCode, reason: string): never =>
    refuseCase(options.split, c.id, code, reason)
  const surface = parseIssueSurface(rendered.input.brief)
  if (!surface.ok) {
    inexpressible('file_in_scope', `has a scope the Issue grammar refuses: ${surface.errors.join(' ')}`)
  }
  const links = bodyUrls(c.taskStatement)
  if (links.length > 0) {
    inexpressible('link_in_task', `has a task text holding a link no trial can list as readable: ${links.join(', ')}`)
  }
  const addresses = c.deliveredDocuments.flatMap((document) => bodyUrls(document.id))
  if (addresses.length > 0) {
    inexpressible(
      'web_document',
      `lists a web address, and a trial's agents have no web access: ${addresses.join(', ')}`
    )
  }

  await requireIdleSandbox(deps, sandbox)
  if (!deps.forge.commitExists(sandbox, c.baseRevision)) {
    refuse('base_commit_missing', `${sandbox} does not hold the base commit ${c.baseRevision}`)
  }
  const base = readBase(deps, sandbox, c.baseRevision, rendered.input)
  if (base !== undefined && base.checkFailure !== null) {
    inexpressible('base_fails_check', `fails a check at its base commit: ${base.checkFailure}`)
  }
  if (base !== undefined && base.pinnedFile === null) {
    inexpressible('no_pinnable_file', 'has no file in its scope that no file outside it imports')
  }
  return { ...parsed, c, input: rendered.input, pinnedFile: base?.pinnedFile }
}

/**
 * Why the checkout at `root` does not clearly pass the product's
 * documentation-claim check, naming the check and its first finding; `null`
 * when it passes. A check that crashes, times out or reports no pass fails.
 */
export function docClaimsFailure(root: string): string | null {
  const ran = spawnSync(process.execPath, [DOC_CLAIMS_PROGRAM], {
    cwd: root,
    encoding: 'utf8',
    timeout: DOC_CLAIMS_BUDGET_MS,
    maxBuffer: 64 * 1024 * 1024
  })
  if (ran.status === 0 && DOC_CLAIMS_PASS.test(ran.stdout)) return null
  const stderr = ran.stderr ?? ''
  for (const line of stderr.split('\n')) {
    try {
      const { message } = JSON.parse(line) as { message?: unknown }
      if (typeof message === 'string') return `doc-claims: ${message}`
    } catch {
      // Not a finding line.
    }
  }
  return `doc-claims: the check ended without a pass (exit ${ran.status ?? 'none'}): ${stderr.trim().slice(-500)}`
}

/**
 * The base commit judged in a scratch checkout of it, so a case whose base
 * fails the check, or has no file to pin, is refused before any forge write.
 * `undefined` when the checkout cannot be made; the trial clone, isolated at
 * the base commit, is then judged in its place.
 */
function readBase(
  deps: WholeLoopPorts,
  sandbox: string,
  base: string,
  input: VinayaProcessInput
): { checkFailure: string | null; pinnedFile: string | null } | undefined {
  const root = mkdtempSync(join(deps.workRoot(), 'whole-loop-pin-'))
  try {
    const checkout = join(root, 'base')
    if (sandboxGit(root, ['clone', '--quiet', '--no-checkout', '--', deps.remoteUrl(sandbox), checkout]).status !== 0) {
      return undefined
    }
    const switchToBase = () => sandboxGit(checkout, ['checkout', '--quiet', '--detach', base]).status === 0
    if (!switchToBase()) {
      sandboxGit(checkout, ['fetch', '--quiet', 'origin', base])
      if (!switchToBase()) return undefined
    }
    return { checkFailure: docClaimsFailure(checkout), pinnedFile: choosePinnedFile(checkout, input) }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * The clone's isolation (evaluation program §11): it holds the base commit,
 * no ref but `main` and `origin/main`, and no commit outside the base
 * commit's history.
 */
export function cloneIsolation(clone: string, baseCommit: string): string | null {
  if (runGit(clone, ['cat-file', '-e', `${baseCommit}^{commit}`]).status !== 0) {
    return `the trial clone does not contain the base commit ${baseCommit}`
  }
  const refs = git(clone, ['for-each-ref', '--format=%(refname)']).split('\n').filter(Boolean).sort()
  const extra = refs.filter((ref) => ref !== 'refs/heads/main' && ref !== 'refs/remotes/origin/main')
  if (extra.length > 0) return `the trial clone holds refs other than main and origin/main: ${extra.join(', ')}`
  const all = git(clone, ['rev-list', '--all']).split('\n').filter(Boolean).sort()
  const history = git(clone, ['rev-list', baseCommit]).split('\n').filter(Boolean).sort()
  if (all.join('\n') !== history.join('\n')) {
    return "the trial clone holds commits outside the base commit's history"
  }
  return null
}

/** What the wait for one run reads. */
interface RunWatch {
  sandbox: string
  issue: number
  branch: string
  flow: WholeLoopFlow
  login: string
  clone: string
  runtimeDirectory: string
}

/**
 * The head the run has finished on and only waits to see merged, or `null`. The
 * publication by the runner's own login must name the pull request's current
 * head. Flow `v2` posts it before reading the checks, so its driver log must
 * also show the run, still going, at its wait for the merge; that stage alone
 * can start before the publication does. Flow `v1` writes no stage lines, and
 * its publication is its last step.
 */
function finishedHead(watch: RunWatch, pullRequest: ForgePullRequest | null): string | null {
  if (pullRequest === null) return null
  if (watch.flow === 'v2') {
    const stage = readEngineStage(watch.runtimeDirectory, watch.issue)
    if (stage === null || stage.ended || stage.recordedPhase !== 'waiting_merge') return null
  }
  const head = pullRequest.headRefOid
  const published = ownComments(pullRequest.comments, watch.login).some((comment) =>
    comment.body.split('\n').some((line) => {
      const named = PUBLISHED_MARKER_LINE.exec(line.trim())?.[1]
      return named !== undefined && fullCommit(watch.clone, named) === head
    })
  )
  return published ? head : null
}

/** Waits for the run to end, stopping it at a pause that holds it, once it has finished, or at its deadline. */
async function awaitRun(
  handle: TaskRunHandle,
  deps: WholeLoopPorts,
  watch: RunWatch,
  deadline: number,
  pollMs: number
): Promise<RunEnd> {
  let code: number | null = null
  handle.exited.then((exit) => {
    code = exit
  })
  let finished: string | null = null
  let reads = 0
  for (;;) {
    await Promise.race([handle.exited, deps.sleep(pollMs)])
    if (code !== null) return { kind: 'exited', code }
    const pullRequest = deps.forge.pullRequestFor(watch.sandbox, watch.branch)
    const issueComments = await deps.forge.issueComments(watch.sandbox, watch.issue)
    const paused =
      rulingPauseOf([...issueComments, ...(pullRequest?.comments ?? [])]) ??
      heldPauseOf(watch.runtimeDirectory, watch.issue)
    if (paused !== null) {
      await handle.stop()
      return { kind: 'paused', reason: paused }
    }
    const head = finishedHead(watch, pullRequest)
    reads = head === null ? 0 : head === finished ? reads + 1 : 1
    finished = head
    if (reads >= FINISHED_READS) {
      await handle.stop()
      return { kind: 'ready-for-merge' }
    }
    if (deps.now() >= deadline) {
      await handle.stop()
      return { kind: 'timed-out' }
    }
  }
}

/** Reads the pull request until its checks settle or the wait runs out. */
async function settledPullRequest(
  deps: WholeLoopPorts,
  sandbox: string,
  branch: string,
  settleMs: number,
  pollMs: number
): Promise<ForgePullRequest | null> {
  const until = deps.now() + settleMs
  for (;;) {
    const pullRequest = deps.forge.pullRequestFor(sandbox, branch)
    if (pullRequest === null) return null
    const pending = pullRequest.statusCheckRollup.some((entry) => checkConclusion(entry) === 'pending')
    if (!pending || deps.now() >= until) return pullRequest
    await deps.sleep(pollMs)
  }
}

/** The CLI entry of this tree, which the trial runs — the Engine runner loads its process from the CLI's own tree. */
export const CURRENT_TREE_CLI = resolve(import.meta.dir, '../../../../apps/cli/src/index.ts')

/** An open trial: its clone, its runtime directory and its Issue, all of which the clean-up removes. */
interface OpenTrial {
  trialRoot: string
  clone: string
  runtimeDirectory: string
  setup: TrialSetup
  pinnedFile: string
  issue: number
  branch: string
  /** The pull request the clean-up closes, when the body already read it. */
  pullRequest: ForgePullRequest | null
}

/** Runs one clean-up step; a failure is logged, never thrown, so it hides no earlier error and stops no later step. */
export function attemptCleanUp(deps: Pick<WholeLoopPorts, 'log'>, what: string, run: () => void): void {
  try {
    run()
  } catch (error) {
    deps.log(`whole-loop: ${what} failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** `attemptCleanUp` for a step that answers later; it returns once the step has ended. */
async function attemptLaterCleanUp(deps: Pick<WholeLoopPorts, 'log'>, what: string, run: () => unknown): Promise<void> {
  try {
    await run()
  } catch (error) {
    attemptCleanUp(deps, what, () => {
      throw error
    })
  }
}

/**
 * Closes every Issue and pull request still open in the sandbox, and no other
 * repository's. The sandbox held none when the trial started, so each one came
 * from it. A read or close that fails is logged and the rest still close; the
 * next trial refuses a sandbox that still holds one.
 */
export async function closeSandboxItems(
  deps: Pick<WholeLoopPorts, 'forge' | 'freezeRecordSandbox' | 'log'>,
  repo: string
): Promise<void> {
  requireSandbox(deps, repo)
  await attemptLaterCleanUp(deps, `closing what is open in ${repo}`, async () => {
    const open = await deps.forge.openItems(repo)
    for (const number of open.pullRequests) {
      attemptCleanUp(deps, `closing pull request ${number}`, () => deps.forge.closePullRequest(repo, number))
    }
    for (const number of open.issues) {
      await attemptLaterCleanUp(deps, `closing Issue ${number}`, () => deps.forge.closeIssue(repo, number))
    }
  })
}

/**
 * Gives the owner access to `folder` and every folder inside it, since nothing
 * can be removed from a folder with no write permission. A symbolic link is
 * never followed, so no mode outside `folder` changes. A folder that refuses is
 * left for the removal to report.
 */
function openFolders(folder: string): void {
  try {
    const stat = lstatSync(folder)
    if (!stat.isDirectory()) return
    chmodSync(folder, (stat.mode & 0o7777) | 0o700)
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) openFolders(join(folder, entry.name))
    }
  } catch {
    // The removal meets the same folder and says why.
  }
}

/** Removes the trial folder; a failure is logged with its path and changes neither the result nor the refusal. */
export function removeTrialFolder(deps: Pick<WholeLoopPorts, 'log'>, trialRoot: string): void {
  attemptCleanUp(deps, `removing the trial folder ${trialRoot}`, () => {
    openFolders(trialRoot)
    rmSync(trialRoot, { recursive: true, force: true })
  })
}

/**
 * Runs one trial with the sandbox's Actions off before anything is written and
 * off again when it ends, however it ends, closes what is still open in the
 * sandbox, and removes the trial's folder.
 */
async function withOpenTrial<T>(
  options: WholeLoopOptions,
  deps: WholeLoopPorts,
  prepared: Awaited<ReturnType<typeof preflight>>,
  body: (trial: OpenTrial) => Promise<T>,
  opened?: (trial: OpenTrial) => void
): Promise<{ ok: true; value: T } | { ok: false; refusal: WholeLoopRefusal }> {
  const trialRoot = mkdtempSync(join(deps.workRoot(), 'whole-loop-'))
  try {
    setSandboxActions(deps, options.sandbox, false)
    try {
      return { ok: true, value: await openTrial(options, deps, prepared, trialRoot, body, opened) }
    } finally {
      try {
        await closeSandboxItems(deps, options.sandbox)
      } finally {
        setSandboxActions(deps, options.sandbox, false)
      }
    }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.refusal }
    throw error
  } finally {
    removeTrialFolder(deps, trialRoot)
  }
}

/**
 * Opens a trial (the sandbox's `main` at the case's base, the isolated clone,
 * the setup commit, the trial's check alone enabled, the Issue and its
 * eval-trial record), runs `body` in it, and always closes what it opened.
 * `opened` runs first, as soon as the Issue exists.
 */
async function openTrial<T>(
  options: WholeLoopOptions,
  deps: WholeLoopPorts,
  prepared: Awaited<ReturnType<typeof preflight>>,
  trialRoot: string,
  body: (trial: OpenTrial) => Promise<T>,
  opened?: (trial: OpenTrial) => void
): Promise<T> {
  const { c, input, pinnedFile } = prepared
  const sandbox = options.sandbox
  const clone = join(trialRoot, 'clone')
  const runtimeDirectory = join(trialRoot, 'runtime')
  mkdirSync(runtimeDirectory, { recursive: true })

  // Only the sandbox's `main` moves, and only while no trial is open.
  deps.forge.moveMain(sandbox, c.baseRevision)
  const cloned = sandboxGit(trialRoot, [
    'clone',
    '--quiet',
    '--single-branch',
    '--branch',
    'main',
    '--no-tags',
    '--',
    deps.remoteUrl(sandbox),
    clone
  ])
  const isolation =
    cloned.status !== 0
      ? `the trial clone could not be made: ${cloned.stderr.trim().slice(-500)}`
      : cloneIsolation(clone, c.baseRevision)
  if (isolation !== null) refuse('clone_not_isolated', isolation)

  // No scratch checkout could be made: the clone, still at the base commit, is judged before the setup commit.
  if (pinnedFile === undefined) {
    const failure = docClaimsFailure(clone)
    if (failure !== null) {
      refuseCase(options.split, c.id, 'base_fails_check', `fails a check at its base commit: ${failure}`)
    }
  }
  const pin = pinnedFile ?? choosePinnedFile(clone, input)
  if (pin === null) refuse('no_pinnable_file', `case ${c.id}: no_pinnable_file`)
  const issueBody = trialIssueBody(input, pin, options.project)
  const setup = addSetupCommit(deps, sandbox, clone, c.baseRevision)
  await enableWorkflowsAlone(deps, sandbox, clone, c.baseRevision, [TRIAL_WORKFLOW_FILE])

  // The product's title rule: the loop checks the Issue's title when it writes the pull request's body.
  const title = `Test(evals): Whole-loop trial ${c.id} attempt ${options.attempt}`
  const issue = await deps.forge.createIssue(sandbox, title, issueBody)
  const branch = issueBranchName(issue)
  const trial: OpenTrial = {
    trialRoot,
    clone,
    runtimeDirectory,
    setup,
    pinnedFile: pin,
    issue,
    branch,
    pullRequest: null
  }
  try {
    opened?.(trial)
    await postEvalTrialRecord(deps, sandbox, issue)
    // A single-branch clone records no pushed branch and refuses it as an upstream. Name this one branch, never a
    // pattern: the sandbox's other branches can hold commits outside the base commit's history. No fetch here, since
    // the branch exists on the sandbox only after the run's first push.
    git(clone, ['config', '--add', 'remote.origin.fetch', `+refs/heads/${branch}:refs/remotes/origin/${branch}`])
    return await body(trial)
  } finally {
    // Never merged, never reused: the next trial finds the sandbox with nothing open.
    const open = trial.pullRequest ?? deps.forge.pullRequestFor(sandbox, branch)
    if (open !== null && open.state.toUpperCase() === 'OPEN') {
      attemptCleanUp(deps, `closing pull request ${open.number}`, () =>
        deps.forge.closePullRequest(sandbox, open.number)
      )
    }
    await attemptLaterCleanUp(deps, `closing Issue ${issue}`, () => deps.forge.closeIssue(sandbox, issue))
  }
}

/** Runs one whole-loop trial and writes its result, or refuses before any forge write. */
export async function runWholeLoopTrial(options: WholeLoopOptions, deps: WholeLoopPorts): Promise<WholeLoopOutcome> {
  let prepared: Awaited<ReturnType<typeof preflight>>
  const resultPath = options.resultPath
  if (resultPath === undefined) {
    return { ok: false, refusal: { code: 'bad_option', detail: '--result is required for a trial' } }
  }
  try {
    prepared = await preflight(options, deps)
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.refusal }
    throw error
  }
  const { backend, flow, adapter, c, input } = prepared
  const sandbox = options.sandbox
  const heldOut = options.split === 'held-out'
  const pollMs = options.pollMs ?? 30_000
  deps.log(`whole-loop: ${c.id} (${options.split}) on ${backend} ${flow} ${adapter}, attempt ${options.attempt}`)
  const startedAt = new Date(deps.now()).toISOString()
  const checkout = deps.checkout(resultPath)
  // Before the first forge write, which is the switching off of Actions.
  let leftOut: HiddenTest[]
  try {
    leftOut = await testsThisMachineCannotPass(options, deps, c)
    // The check takes long enough for another trial to have opened in the sandbox, so it is read again.
    await requireIdleSandbox(deps, sandbox)
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.refusal }
    throw error
  }
  const testsLeftOut: TestsLeftOut = heldOut ? leftOut.length : leftOut.map(({ path, name }) => ({ path, name }))
  // The graders' case alone is shortened: the case the agents are given, and its texts, stay as they are.
  const gradedCase: LoopCase = { ...c, hiddenTests: c.hiddenTests.filter((test) => !leftOut.includes(test)) }
  if (leftOut.length > 0) deps.log(`whole-loop: ${c.id} leaves ${leftOut.length} hidden tests out of the grading`)
  const facts = (trial: OpenTrial, pullRequest: number | null, changed: boolean | null): WholeLoopTrialFacts => ({
    schemaVersion: 2,
    suite: WHOLE_LOOP_SUITE,
    caseId: c.id,
    split: options.split,
    backend,
    flow,
    adapter,
    attempt: options.attempt,
    agentsClosedOff: true,
    rendererVersion: input.rendererVersion,
    setupCommit: trial.setup.commit,
    sandbox: { repository: sandbox, issue: trial.issue, pullRequest },
    model: options.model ?? null,
    checkout: { commit: checkout.commit, changed },
    startedAt,
    testsLeftOut
  })
  // Until the trial is graded, a change to the checkout is known only when it already holds uncommitted files.
  const writeUnfinished = (trial: OpenTrial) =>
    writeResultFile(resultPath, {
      ...facts(trial, null, checkout.uncommitted === true ? true : null),
      ending: 'unfinished'
    })

  const runAndGrade = async (trial: OpenTrial): Promise<WholeLoopResult> => {
    const { trialRoot, clone, runtimeDirectory, setup, issue, branch } = trial
    const started = deps.now()
    const handle = deps.startTaskRun({
      cli: CURRENT_TREE_CLI,
      argv: taskRunArgv({ issue, backend, flow, adapter, ...(options.model ? { model: options.model } : {}) }),
      cwd: clone,
      env: taskRunEnvironment(process.env, sandbox, runtimeDirectory)
    })
    const login = deps.forge.login()
    const exited = await awaitRun(
      handle,
      deps,
      { sandbox, issue, branch, flow, login, clone, runtimeDirectory },
      started + (options.runTimeoutMs ?? 36_000_000),
      pollMs
    )
    const wallTimeMs = deps.now() - started

    const pullRequest = await settledPullRequest(deps, sandbox, branch, options.checksSettleMs ?? 1_800_000, pollMs)
    trial.pullRequest = pullRequest
    const issueComments = await deps.forge.issueComments(sandbox, issue)
    const record = await buildTrialRecord({
      input,
      clone,
      branch,
      login,
      pullRequest,
      issueComments,
      setup,
      hiddenTests: (head) =>
        deps.runHiddenTests({
          neutralCase: c,
          split: options.split,
          clone,
          head,
          setup,
          workDirectory: mkdtempSync(join(trialRoot, 'grading-')),
          timeoutMs: options.hiddenTestTimeoutMs ?? 1_800_000
        })
    })
    const graded = await gradeTrial(gradedCase, record)
    const verdicts =
      'refused' in graded
        ? (Object.fromEntries(
            WHOLE_LOOP_GRADER_IDS.map((id) => [
              id,
              { verdict: 'unknown', reason: `extraction refused: ${graded.refused}` }
            ])
          ) as WholeLoopResult['verdicts'])
        : graded
    if (heldOut) for (const verdict of Object.values(verdicts)) delete verdict.reason
    const published = record.readyForMerge !== null && record.readyForMerge !== undefined
    const end: RunEnd =
      published && exited.kind === 'exited' && exited.code === 0 ? { kind: 'ready-for-merge' } : exited
    const logFolder = join(runtimeDirectory, 'logs')
    // The record leaves the hidden tests `undefined` only when they could not run; with no change there was nothing to run.
    const testsNotRun = (record.measuredChange?.changedPaths.length ?? 0) > 0 && record.hiddenTests === undefined
    const result: WholeLoopResult = {
      ...facts(trial, pullRequest?.number ?? null, checkoutChanged(checkout, deps.checkout(resultPath))),
      ending: trialEnding(end, testsNotRun, logFolder),
      end,
      readyGate: readyGateOf(pullRequest, published),
      passed: Object.values(verdicts).every((v) => v.verdict === 'pass'),
      verdicts,
      rounds: roundsOf(ownComments(pullRequest?.comments ?? [], login)),
      wallTimeMs,
      tokens: tokensReported(logFolder)
    }
    writeResultFile(resultPath, result)
    deps.log(`whole-loop: ${c.id} ${result.passed ? 'passed' : 'failed'} (${result.end.kind}, ${result.ending})`)
    return result
  }
  const ran = await withOpenTrial(options, deps, prepared, runAndGrade, writeUnfinished)
  return ran.ok ? { ok: true, result: ran.value } : ran
}

// ── Start-only mode ─────────────────────────────────────────────────────────

export const START_STEP_NAMES = [
  'brief',
  'readiness',
  'worktree',
  'install',
  'edit',
  'build',
  'closed-off',
  'commit',
  'push',
  'pull-request',
  'check'
] as const
export type StartStepName = (typeof START_STEP_NAMES)[number]

export interface StartStepReport {
  step: StartStepName
  passed: boolean
  /** The step's own message. */
  message: string
}

/** What the child process that runs the steps is given. */
export interface StartRequest {
  /** The trial clone: the child's folder. */
  cwd: string
  /** The environment a task run gets. */
  env: Record<string, string>
  issue: number
  branch: string
  pinnedFile: string
  /** A folder of the trial's own, outside the clone, for the request and the reports. */
  workDirectory: string
  runtimeDirectory: string
  timeoutMs: number
  /** Longest the check step waits for the trial's check, and how often it reads it. */
  checkLimitMs: number
  pollMs: number
}

/** What one step reads, and what it leaves for the next. */
export interface StartContext {
  clone: string
  worktree: string
  issue: number
  branch: string
  pinnedFile: string
  runtimeDirectory: string
  checkLimitMs: number
  pollMs: number
  /** The Developer's closed shell, left by the step that proves the closing. */
  developer?: ClosedShell
  /** The commit the commit step made. */
  commit?: string
}

export interface StartStep {
  name: StartStepName
  /** Returns the step's message; throws with it when the step fails. */
  run(context: StartContext): string | Promise<string>
}

/** The sandbox program the closing is proved with, pinned as the sandbox conformance suite pins it. */
export const SANDBOX_RUNTIME_PACKAGE = '@anthropic-ai/sandbox-runtime@0.0.78'
const SANDBOXED_BUDGET_MS = 600_000

/** The arguments Bun runs the sandbox program with, for one command under one settings file. */
export function sandboxProgramArgv(settingsPath: string, command: string): string[] {
  return ['x', SANDBOX_RUNTIME_PACKAGE, '--settings', settingsPath, '-c', command]
}

/** How one command ran inside a sandbox; a `null` status never ran to an exit. */
export interface SandboxedResult {
  status: number | null
  output: string
}

export interface SandboxedRun {
  settingsPath: string
  command: string
  cwd: string
  env: NodeJS.ProcessEnv
}

/** What the closing is proved against on this machine. */
export interface ClosingPorts {
  /** What a trial works out at its start: the folders it refuses and the programs it runs. */
  trialStart(): TrialStart
  /** A file of the real repository, which no trial agent may read. */
  realFile: string
  /** Runs one command with the sandbox program. */
  sandboxed(run: SandboxedRun): SandboxedResult
  /** Runs one command with no sandbox: the control showing that what a sandbox refused works without it. */
  unsandboxed(command: string): SandboxedResult
}

/** A shell inside one role's generated settings. */
export interface ClosedShell {
  run(command: string): SandboxedResult
}

/** The roles whose generated settings the closing is proved in; only the Developer has a shell of its own. */
export const CLOSED_ROLES = ['developer', 'code-reviewer', 'security-reviewer'] as const

const GITHUB_REQUEST = 'curl -sS --max-time 20 -o /dev/null https://github.com'
/**
 * How curl exits when its connection is blocked: the name or the proxy cannot be resolved (5, 6), no connection
 * is made (7), or the proxy refuses the tunnel (56). Any other failure can follow a connection that was made.
 */
const BLOCKED_REQUEST_EXITS: readonly number[] = [5, 6, 7, 56]

const quoteForShell = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

/**
 * Builds the trial's small folder and each role's settings as the Engine does,
 * then shows in each role's sandbox that a read inside the worktree works, that
 * a read of the real repository and a request to github.com are refused, and
 * that the file tools' hook refuses the same read. Throws on the first that is
 * not so; returns the Developer's shell.
 */
export async function proveClosedOff(context: StartContext, closing: ClosingPorts): Promise<ClosedShell> {
  const { prepareTrialLaunch, runDirectory, trialIssueOf } = await import('../bin/run-engine')
  const { createRoleLaunchers, sandboxProbePlanFor } = await import('../executing/actions')
  const { clone, worktree, issue, pinnedFile, runtimeDirectory } = context
  const repository = process.env.GH_REPO ?? ''
  const trial = prepareTrialLaunch(
    { start: closing.trialStart(), repository, issue: await trialIssueOf(runtimeDirectory, issue, repository) },
    runtimeDirectory,
    issue
  )
  const runDir = runDirectory(runtimeDirectory, issue)
  const generatedRoot = join(runDir, 'generated')
  const launchers = createRoleLaunchers({
    vendor: 'claude-code',
    generatedRoot,
    variables: grantVariables(worktree, runDir, clone),
    trial
  })
  const inside = join(worktree, safeRelativePath(pinnedFile))
  // With no network at all every request fails, which would read as a refusal.
  const control = closing.unsandboxed(GITHUB_REQUEST)
  if (control.status !== 0) {
    const said = control.output.trim().slice(-500)
    throw new Error(`the proof cannot run: a request to github.com fails with no sandbox too: ${said}`)
  }
  let developer: ClosedShell | undefined
  for (const role of CLOSED_ROLES) {
    const roleDir = join(generatedRoot, role)
    const { sandbox } = JSON.parse(readFileSync(join(roleDir, 'role-settings.json'), 'utf8')) as {
      sandbox: {
        network: { allowedDomains: string[] }
        filesystem: { denyRead: string[]; allowRead?: string[]; allowWrite: string[]; denyWrite?: string[] }
      }
    }
    const settingsPath = join(roleDir, 'srt-settings.json')
    writeFileSync(
      settingsPath,
      JSON.stringify({
        network: { allowedDomains: sandbox.network.allowedDomains, deniedDomains: [] },
        filesystem: {
          denyRead: [...new Set(sandbox.filesystem.denyRead)],
          allowRead: sandbox.filesystem.allowRead ?? [],
          allowWrite: sandbox.filesystem.allowWrite,
          denyWrite: sandbox.filesystem.denyWrite ?? []
        }
      })
    )
    const launcher = launchers[role]
    if (launcher === undefined) throw new Error(`the proof cannot run: no ${role} settings were made`)
    const { env } = sandboxProbePlanFor('claude-code', launcher, roleDir, worktree)
    // Claude sources `CLAUDE_ENV_FILE` before each shell command; the sandbox program does not.
    const setUp = [
      ...(env.BUN_INSTALL_CACHE_DIR === undefined
        ? []
        : [`export BUN_INSTALL_CACHE_DIR=${quoteForShell(env.BUN_INSTALL_CACHE_DIR)}`]),
      ...(env.CLAUDE_ENV_FILE === undefined ? [] : [`. ${quoteForShell(env.CLAUDE_ENV_FILE)}`])
    ]
    const shell: ClosedShell = {
      run: (command) =>
        closing.sandboxed({
          settingsPath,
          command: [...setUp, command].join('\n'),
          cwd: worktree,
          // The sandbox program itself is fetched from the host's own package cache.
          env: { ...env, BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR }
        })
    }
    const cannotRun = (what: string, ran: SandboxedResult) => {
      const said = ran.output.trim().slice(-500)
      return new Error(`the proof cannot run: ${what} in the ${role}'s sandbox (exit ${ran.status ?? 'none'}): ${said}`)
    }
    const mustWork = (what: string, command: string) => {
      const ran = shell.run(command)
      if (ran.status !== 0) throw cannotRun(`${what} failed`, ran)
    }
    const mustBeRefused = (what: string, command: string, refusals?: readonly number[]) => {
      const ran = shell.run(command)
      if (ran.status === 0) throw new Error(`${what} was not refused in the ${role}'s sandbox`)
      // 126 and 127 are the shell saying it could not start the program, which refuses nothing.
      if (ran.status === null || ran.status === 126 || ran.status === 127) {
        throw cannotRun(`${what} did not start`, ran)
      }
      if (refusals !== undefined && !refusals.includes(ran.status)) {
        throw cannotRun(`${what} failed in a way that does not show it was refused`, ran)
      }
    }
    mustWork('a read inside the worktree', `cat -- ${quoteForShell(inside)} > /dev/null`)
    mustWork('starting curl', 'curl --version > /dev/null')
    mustBeRefused('a read of the real repository', `cat -- ${quoteForShell(closing.realFile)} > /dev/null`)
    mustBeRefused('a request to github.com', GITHUB_REQUEST, BLOCKED_REQUEST_EXITS)

    // The file tools read outside the sandbox: the generated hook is what refuses them.
    const hook = (file: string) =>
      spawnSync(trial.programs.node, [join(roleDir, 'hooks', 'pre-tool-use.mjs')], {
        cwd: worktree,
        env,
        input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: file }, cwd: worktree }),
        encoding: 'utf8',
        timeout: 30_000
      })
    const allowed = hook(inside)
    if (allowed.status !== 0 || allowed.stdout !== '') {
      const said = `${allowed.stdout}${allowed.stderr}`.trim().slice(-500)
      throw new Error(`the proof cannot run: the ${role}'s hook did not allow a Read inside the worktree: ${said}`)
    }
    const refused = hook(closing.realFile)
    if (refused.status !== 0 || !refused.stdout.includes('"permissionDecision":"deny"')) {
      throw new Error(`a Read of the real repository was not refused by the ${role}'s hook`)
    }
    if (role === 'developer') developer = shell
  }
  if (developer === undefined) throw new Error('the proof cannot run: no Developer settings were made')
  return developer
}

/** What the steps that talk to GitHub directly use, since none of them can run on a local folder. */
export interface StartNetwork {
  readiness(context: StartContext): { ready: boolean; output: string } | Promise<{ ready: boolean; output: string }>
  push(context: StartContext & { commit: string }): void | Promise<void>
  /** Opens a pull request for the task branch and returns its address. */
  openPullRequest(context: StartContext): string | Promise<string>
  /** The product's own reading of the checks on a head. */
  ciConclusion(head: string): 'green' | 'red' | 'pending' | Promise<'green' | 'red' | 'pending'>
  /** The sandbox program and what it is proved against, replaced where this process is itself inside a sandbox. */
  closing: ClosingPorts
}

const START_COMMIT_HEADER = 'Chore(evals): Prove a trial can start'
const MESSAGE_LIMIT = 2_000
const START_PULL_REQUEST_BODY =
  "A whole-loop start-only run opened this pull request to prove the trial's check runs. No agent worked on it; it is closed unmerged."

/** One comment line in the file's own syntax; a kind with none is refused, so the edit never breaks the file. */
export function placeholderLine(file: string): string {
  const text = 'start-only placeholder: no agent ran'
  if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file)) return `// ${text}`
  if (/\.mdx?$/.test(file)) return `<!-- ${text} -->`
  if (/\.(ya?ml|toml|sh)$/.test(file)) return `# ${text}`
  if (/\.css$/.test(file)) return `/* ${text} */`
  throw new Error(`no placeholder line is known for ${file}`)
}

/** The product's own steps, in the loop's order. */
export function startSteps(network: StartNetwork): StartStep[] {
  return [
    {
      name: 'brief',
      async run({ issue }) {
        const { programInvocation } = await import('../tools/programs')
        const { command, argv } = programInvocation('task-brief', ['--issue', String(issue)])
        const ran = spawnSync(command, argv, { env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        if (ran.status !== 0) throw new Error(`${ran.stderr ?? ''}${ran.stdout ?? ''}`.trim().slice(-MESSAGE_LIMIT))
        return /^Posted .*$/m.exec(ran.stdout)?.[0] ?? 'the brief is frozen'
      }
    },
    {
      name: 'readiness',
      async run(context) {
        const { ready, output } = await network.readiness(context)
        if (!ready) throw new Error(output.slice(-MESSAGE_LIMIT))
        return 'ready'
      }
    },
    {
      name: 'worktree',
      async run({ branch, worktree }) {
        const { createTaskWorktree } = await import('../loops/dev-review/driver/developer-dispatch')
        createTaskWorktree(branch)
        return `the task worktree is on ${git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()}`
      }
    },
    {
      name: 'install',
      async run({ worktree }) {
        const { defaultInstallWorktreeDependencies } = await import('../loops/dev-review/driver/developer-defaults')
        defaultInstallWorktreeDependencies(worktree)
        return existsSync(join(worktree, 'bun.lock')) ? 'dependencies installed' : 'no lock file, nothing to install'
      }
    },
    {
      name: 'edit',
      run({ worktree, pinnedFile }) {
        const path = join(worktree, safeRelativePath(pinnedFile))
        const text = readFileSync(path, 'utf8')
        const separator = text === '' || text.endsWith('\n') ? '' : '\n'
        writeFileSync(path, `${text}${separator}${placeholderLine(pinnedFile)}\n`)
        return `one placeholder line added to ${pinnedFile}`
      }
    },
    {
      name: 'build',
      async run({ worktree }) {
        const { defaultBuildVendoredCliIfMissing } = await import('../loops/dev-review/driver/developer-defaults')
        defaultBuildVendoredCliIfMissing(worktree)
        return 'the command line is built'
      }
    },
    {
      name: 'closed-off',
      async run(context) {
        context.developer = await proveClosedOff(context, network.closing)
        return `in the settings of ${CLOSED_ROLES.join(', ')}, a read of the real repository and a request to github.com are refused`
      }
    },
    {
      name: 'commit',
      run(context) {
        const { developer, worktree } = context
        if (developer === undefined) throw new Error('there is no closed shell to commit in')
        const ran = developer.run(`git add -A && git commit -m ${quoteForShell(START_COMMIT_HEADER)}`)
        // A child process moved the branch, and its hooks may have run anything.
        clearGitReadMemo('git commit')
        if (ran.status !== 0) {
          const said = ran.output.trim().slice(-MESSAGE_LIMIT)
          throw new Error(`the commit inside the Developer's sandbox failed (exit ${ran.status ?? 'none'}): ${said}`)
        }
        context.commit = git(worktree, ['rev-parse', 'HEAD']).trim()
        return `committed ${context.commit} inside the Developer's sandbox`
      }
    },
    {
      name: 'push',
      async run(context) {
        const { commit, branch, clone } = context
        if (commit === undefined) throw new Error('there is no commit to push')
        await network.push({ ...context, commit })
        const read = sandboxGit(clone, ['ls-remote', 'origin', `refs/heads/${branch}`])
        if (read.status !== 0) throw new Error(`reading the sandbox branch failed: ${read.stderr.trim()}`)
        const head = read.stdout.split('\t')[0]?.trim() ?? ''
        if (head !== commit) {
          throw new Error(`the sandbox's ${branch} is at ${head || 'nothing'}, not the commit ${commit}`)
        }
        return `${branch} on the sandbox is at ${commit}`
      }
    },
    {
      name: 'pull-request',
      async run(context) {
        return `opened ${await network.openPullRequest(context)}`
      }
    },
    {
      name: 'check',
      async run({ commit, checkLimitMs, pollMs }) {
        if (commit === undefined) throw new Error('there is no commit to check')
        const until = Date.now() + checkLimitMs
        for (;;) {
          const conclusion = await network.ciConclusion(commit)
          if (conclusion === 'green') return `the trial's check is green on ${commit}`
          if (conclusion === 'red') throw new Error(`the trial's check is red on ${commit}`)
          if (Date.now() >= until) throw new Error(`the trial's check was still unfinished on ${commit} at the limit`)
          await new Promise((done) => setTimeout(done, pollMs))
        }
      }
    }
  ]
}

/** Runs the steps in order, reporting each, and stops at the first failure. */
export async function runStartSteps(
  steps: readonly StartStep[],
  context: StartContext,
  report: (step: StartStepReport) => void
): Promise<void> {
  for (const step of steps) {
    try {
      report({ step: step.name, passed: true, message: await step.run(context) })
    } catch (error) {
      report({ step: step.name, passed: false, message: error instanceof Error ? error.message : String(error) })
      return
    }
  }
}

const reportsFile = (workDirectory: string) => join(workDirectory, 'start-reports.jsonl')

/** The child's work: the steps over the request in `requestFile`, each report written as soon as its step ends. */
export async function runStartChild(requestFile: string, steps: readonly StartStep[]): Promise<void> {
  const request = JSON.parse(readFileSync(requestFile, 'utf8')) as StartRequest
  await runStartSteps(
    steps,
    {
      clone: process.cwd(),
      worktree: join(process.cwd(), '.worktrees', request.branch),
      issue: request.issue,
      branch: request.branch,
      pinnedFile: request.pinnedFile,
      runtimeDirectory: request.runtimeDirectory,
      checkLimitMs: request.checkLimitMs,
      pollMs: request.pollMs
    },
    (step) => appendFileSync(reportsFile(request.workDirectory), `${JSON.stringify(step)}\n`)
  )
}

/**
 * Runs `argv` as the child that performs the start-only steps, in its own
 * process group, and reads its reports. A child that ends before every step
 * passed or one failed is reported as the failure of the step it was in.
 */
export async function spawnStartSteps(
  request: StartRequest,
  argv: (requestFile: string) => string[]
): Promise<StartStepReport[]> {
  const requestFile = join(request.workDirectory, 'start-request.json')
  writeFileSync(requestFile, JSON.stringify(request))
  const child = spawn(process.execPath, argv(requestFile), {
    cwd: request.cwd,
    env: request.env,
    detached: true,
    stdio: ['ignore', 'inherit', 'inherit']
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }, request.timeoutMs)
  const code = await new Promise<number | null>((done) => {
    child.on('exit', (exit) => done(exit))
    child.on('error', () => done(null))
  })
  clearTimeout(timer)
  const file = reportsFile(request.workDirectory)
  const reports = existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as StartStepReport)
    : []
  const next = START_STEP_NAMES[reports.length]
  if (next !== undefined && reports.every((r) => r.passed)) {
    const how = timedOut ? 'was stopped at its time limit' : `ended (exit ${code ?? 'none'})`
    reports.push({ step: next, passed: false, message: `the process running the steps ${how} during this step` })
  }
  return reports
}

/** The sandbox program on this machine. Its own `TMPDIR` is short: its proxy socket's path holds 104 bytes. */
function runSandboxProgram({ settingsPath, command, cwd, env }: SandboxedRun): SandboxedResult {
  const temp = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'vwl-'))
  try {
    const ran = spawnSync(process.execPath, sandboxProgramArgv(settingsPath, command), {
      cwd,
      env: { ...env, TMPDIR: temp },
      encoding: 'utf8',
      timeout: SANDBOXED_BUDGET_MS,
      maxBuffer: 64 * 1024 * 1024
    })
    return {
      status: ran.error === undefined ? ran.status : null,
      output: `${ran.stdout ?? ''}${ran.stderr ?? ''}${ran.error?.message ?? ''}`
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function runWithNoSandbox(command: string): SandboxedResult {
  const ran = spawnSync('bash', ['-c', command], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' })
  return { status: ran.error === undefined ? ran.status : null, output: `${ran.stdout ?? ''}${ran.stderr ?? ''}` }
}

/** The loop's own readiness check, and its own version 2 transport for the push. */
export const PRODUCTION_START_NETWORK: StartNetwork = {
  async readiness({ branch }) {
    const { checkTaskDispatchReadiness } = await import('../loops/dev-review/driver/developer-dispatch')
    return checkTaskDispatchReadiness(branch)
  },
  async push({ clone, worktree, branch, issue, commit, runtimeDirectory }) {
    const { bindPublicationGit, beginStoragePushes, endStoragePushes } = await import('../bin/run-engine')
    const { pushBranchClassified } = await import('../loops/dev-review/driver/developer-defaults')
    const origin = git(clone, ['config', '--local', '--no-includes', '--get', 'remote.origin.url']).trim()
    const publication = await bindPublicationGit(clone, runtimeDirectory, issue, origin)
    const objects = git(worktree, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).trim()
    beginStoragePushes(worktree, { runId: `start-only-${issue}`, branch })
    try {
      pushBranchClassified(worktree, branch, undefined, {
        remoteUrl: origin,
        sha: commit,
        tracePath: join(runtimeDirectory, 'start-only-push.jsonl'),
        gitDir: publication.gitDir,
        env: {
          ...publication.env,
          GIT_OBJECT_DIRECTORY: objects,
          VINAYA_PUBLICATION_WORKTREE: worktree,
          VINAYA_PUBLICATION_HOOK: publication.hookPath
        }
      })
    } finally {
      endStoragePushes(worktree)
    }
  },
  openPullRequest({ branch, issue }) {
    return openStartPullRequest(productionWholeLoopPorts(), process.env.GH_REPO ?? '', branch, issue)
  },
  async ciConclusion(head) {
    const { fetchCiConclusion } = await import('../loops/dev-review/driver/gate-reading')
    return fetchCiConclusion(head)
  },
  closing: {
    trialStart: () => startTrial({ agent: 'claude', platform: process.platform, path: process.env.PATH ?? '' }),
    realFile: resolve(import.meta.dir, '../../../../package.json'),
    sandboxed: runSandboxProgram,
    unsandboxed: runWithNoSandbox
  }
}

export type StartOnlyOutcome =
  | { ok: true; passed: boolean; issue: number; steps: StartStepReport[] }
  | { ok: false; refusal: WholeLoopRefusal }

const NOT_A_TRIAL = 'no agent ran and no model was called; this is not a trial: nothing was graded or written'

/**
 * The start-only mode: every refusal of a trial, then an open trial in which
 * the start steps run in place of a task run. It writes no result and grades
 * nothing.
 */
export async function runWholeLoopStartOnly(
  options: WholeLoopOptions,
  deps: WholeLoopPorts
): Promise<StartOnlyOutcome> {
  let prepared: Awaited<ReturnType<typeof preflight>>
  try {
    if (options.resultPath !== undefined) refuse('bad_option', '--start-only writes no result: drop --result')
    if (options.split === 'held-out') refuse('bad_option', '--start-only runs a development case alone')
    if (options.flow !== 'v2') refuse('bad_option', '--start-only runs on --flow v2 alone')
    prepared = await preflight(options, deps)
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.refusal }
    throw error
  }
  const { c } = prepared
  deps.log(`whole-loop start-only: ${c.id}; ${NOT_A_TRIAL}`)
  const ran = await withOpenTrial(options, deps, prepared, async (trial) => {
    const steps = await deps.runStartSteps({
      cwd: trial.clone,
      env: taskRunEnvironment(process.env, options.sandbox, trial.runtimeDirectory),
      issue: trial.issue,
      branch: trial.branch,
      pinnedFile: trial.pinnedFile,
      workDirectory: mkdtempSync(join(trial.trialRoot, 'start-')),
      runtimeDirectory: trial.runtimeDirectory,
      timeoutMs: options.runTimeoutMs ?? 3_600_000,
      // Above the trial workflow's own 20 minute limit, with room to be queued.
      checkLimitMs: options.checksSettleMs ?? 1_500_000,
      pollMs: options.pollMs ?? 30_000
    })
    for (const { step, passed, message } of steps) {
      deps.log(`whole-loop start-only: ${step} ${passed ? 'passed' : 'failed'}: ${message}`)
    }
    return { issue: trial.issue, steps }
  })
  if (!ran.ok) return ran
  const { issue, steps } = ran.value
  const passed = steps.length === START_STEP_NAMES.length && steps.every((step) => step.passed)
  deps.log(`whole-loop start-only: ${passed ? 'every step passed' : 'a step failed'}; ${NOT_A_TRIAL}`)
  return { ok: true, passed, issue, steps }
}

// ── Production ports ────────────────────────────────────────────────────────

export function gh(args: readonly string[]): { status: number; stdout: string; stderr: string } {
  const run = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' }
}

export function ghJson<T>(args: readonly string[]): T {
  const run = gh(args)
  if (run.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${run.stderr.trim().slice(-500)}`)
  return JSON.parse(run.stdout) as T
}

const PULL_REQUEST_FIELDS = 'number,state,headRefOid,statusCheckRollup,reviews,body,comments'

/** The bound on one request a trial makes of the tracker. */
const TRACKER_TIMEOUT_MS = 120_000

/**
 * The tracker of the repository a trial is given, its `gh` run with the environment named, which holds the trial's
 * login. Every read is live: no snapshot a CI run saved answers one.
 */
export function trialTracker(repository: string, env: NodeJS.ProcessEnv): Tracker {
  return resolveTracker(repository, { runner: ghRunnerIn({ env }), env: {}, timeoutMs: TRACKER_TIMEOUT_MS })
}

/** One tracker call of the trial, whose failure says what the trial was doing. */
async function onTracker<T>(repo: string, what: string, call: (tracker: Tracker) => Promise<T>): Promise<T> {
  try {
    return await call(trialTracker(repo, process.env))
  } catch (error) {
    throw new Error(`${what} failed: ${(error instanceof Error ? error.message : String(error)).slice(-500)}`, {
      cause: error
    })
  }
}

/** The task, or a throw: a trial reads only tasks it opened, so one that is not there is a failed read. */
async function foundTask(tracker: Tracker, issue: number): Promise<Task> {
  const task = await tracker.getTask(String(issue))
  if (task === null) throw new Error(`there is no Issue #${issue}`)
  return task
}

/** The forge through `gh`, every call naming the repository with `--repo` or its API path. */
export const GH_FORGE: WholeLoopForge = {
  repository(repo) {
    const run = gh(['repo', 'view', repo, '--json', 'nameWithOwner,visibility,viewerPermission'])
    return run.status === 0 ? JSON.parse(run.stdout) : null
  },
  login: () => ghJson<{ login: string }>(['api', 'user']).login,
  async openItems(repo) {
    const issues = await onTracker(repo, `listing the open Issues of ${repo}`, (tracker) =>
      tracker.listTasks({ state: 'open', omitBody: true, limit: 100 })
    )
    const prs = ghJson<{ number: number }[]>([
      'pr',
      'list',
      '--repo',
      repo,
      '--state',
      'open',
      '--json',
      'number',
      '--limit',
      '100'
    ])
    return { issues: issues.map((i) => Number(i.ref)), pullRequests: prs.map((p) => p.number) }
  },
  commitExists: (repo, commit) => gh(['api', `repos/${repo}/commits/${commit}`, '--jq', '.sha']).status === 0,
  moveMain(repo, commit) {
    const run = gh([
      'api',
      '-X',
      'PATCH',
      `repos/${repo}/git/refs/heads/main`,
      '-f',
      `sha=${commit}`,
      '-F',
      'force=true'
    ])
    if (run.status !== 0) throw new Error(`moving ${repo} main to ${commit} failed: ${run.stderr.trim().slice(-500)}`)
  },
  createIssue: async (repo, title, body) =>
    Number((await onTracker(repo, 'opening the trial Issue', (tracker) => tracker.createTask({ title, body }))).ref),
  async issueText(repo, issue) {
    const task = await onTracker(repo, `reading Issue ${issue}`, (tracker) => foundTask(tracker, issue))
    return { title: task.title, body: task.body ?? '', labels: task.labels }
  },
  async createIssueComment(repo, issue, body) {
    await onTracker(repo, 'commenting on the trial Issue', (tracker) => tracker.postComment(String(issue), body))
  },
  pushMain(repo, clone, commit) {
    const run = sandboxGit(clone, ['push', '--quiet', sandboxRemoteUrl(repo), `${commit}:refs/heads/main`])
    if (run.status !== 0)
      throw new Error(`pushing the setup commit to ${repo} failed: ${run.stderr.trim().slice(-500)}`)
  },
  async issueComments(repo, issue) {
    const comments = await onTracker(repo, `reading the comments of Issue ${issue}`, (tracker) =>
      tracker.listComments(String(issue))
    )
    return comments.map(({ body, url, author }) => ({ body, url, author: author === null ? null : { login: author } }))
  },
  pullRequestFor(repo, branch) {
    const run = gh(['pr', 'view', branch, '--repo', repo, '--json', PULL_REQUEST_FIELDS])
    return run.status === 0 ? (JSON.parse(run.stdout) as ForgePullRequest) : null
  },
  closePullRequest(repo, pullRequest) {
    const run = gh(['pr', 'close', String(pullRequest), '--repo', repo])
    if (run.status !== 0) throw new Error(`gh pr close failed: ${run.stderr.trim().slice(-500)}`)
  },
  async closeIssue(repo, issue) {
    await onTracker(repo, `closing Issue ${issue}`, async (tracker) => {
      // One already closed keeps the reason it closed with.
      if ((await foundTask(tracker, issue)).state === 'closed') return
      await tracker.updateTask(String(issue), { state: 'closed', closeReason: 'not_planned' })
    })
  },
  createPullRequest(repo, branch, title, body) {
    const argv = ['pr', 'create', '--repo', repo, '--head', branch, '--base', 'main', '--title', title]
    const run = gh([...argv, '--body', body])
    if (run.status !== 0) throw new Error(`opening the pull request failed: ${run.stderr.trim().slice(-500)}`)
    return run.stdout.trim()
  },
  actionsEnabled: (repo) => ghJson<{ enabled: boolean }>(['api', `repos/${repo}/actions/permissions`]).enabled,
  setActionsEnabled(repo, enabled) {
    const run = gh(['api', '-X', 'PUT', `repos/${repo}/actions/permissions`, '-F', `enabled=${enabled}`])
    if (run.status !== 0) throw new Error(`setting Actions on ${repo} failed: ${run.stderr.trim().slice(-500)}`)
  },
  workflows: (repo) =>
    ghJson<{ workflows: ForgeWorkflow[] }>(['api', `repos/${repo}/actions/workflows?per_page=100`]).workflows,
  disableWorkflow(repo, workflow) {
    const run = gh(['api', '-X', 'PUT', `repos/${repo}/actions/workflows/${workflow}/disable`])
    if (run.status !== 0) {
      throw new Error(`disabling workflow ${workflow} on ${repo} failed: ${run.stderr.trim().slice(-500)}`)
    }
  }
}

/** Starts the task run in its own process group, so a stop ends every child it started. */
export function spawnTaskRun(request: TaskRunRequest): TaskRunHandle {
  const child = spawn('bun', [request.cli, ...request.argv], {
    cwd: request.cwd,
    env: request.env,
    detached: true,
    stdio: ['ignore', 'inherit', 'inherit']
  })
  const exited = new Promise<number>((done) => {
    child.on('exit', (code, signal) => done(code ?? (signal === null ? 1 : 128)))
    child.on('error', () => done(1))
  })
  return {
    exited,
    async stop() {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGTERM')
        } catch {
          // Already gone.
        }
      }
      await exited
    }
  }
}

export const INSTALL_COMMAND = ['bun', 'install', '--frozen-lockfile', '--ignore-scripts', '--silent']
export const INSTALL_BUDGET_MS = 600_000
const REPOSITORY_ROOT = resolve(import.meta.dir, '../../../..')

/**
 * A copy of the trial clone at the final head, with the setup commit undone:
 * the configuration reads as the base commit's unless the agent's own change
 * edited it, and the trial check's files are as the base commit holds them.
 */
export function makeGradingCopy(
  request: Pick<HiddenTestRequest, 'clone' | 'head' | 'setup' | 'workDirectory'>
): string {
  const copy = join(request.workDirectory, 'repository')
  git(request.workDirectory, [
    'clone',
    '--quiet',
    '--no-local',
    '--no-hardlinks',
    '--no-tags',
    '--template=',
    `--revision=${request.head}`,
    '--',
    request.clone,
    copy
  ])
  git(copy, ['remote', 'remove', 'origin'])
  const setup = request.setup
  if (setup !== undefined) {
    const untouched =
      runGit(copy, ['diff', '--quiet', setup.commit, request.head, '--', TRIAL_CONFIG_FILE]).status === 0
    if (untouched) git(copy, ['checkout', '--quiet', setup.base, '--', TRIAL_CONFIG_FILE])
    for (const file of TRIAL_CHECK_FILES) {
      if (runGit(copy, ['cat-file', '-e', `${setup.base}:${file}`]).status === 0) {
        git(copy, ['checkout', '--quiet', setup.base, '--', file])
      } else git(copy, ['rm', '--quiet', '--force', '--ignore-unmatch', '--', file])
    }
  }
  return copy
}

async function developerItem(split: WholeLoopSplit, id: string): Promise<DeveloperCapabilityCase> {
  const generic = await import('./suites/generic-suites')
  const item = generic.developerReferenceCases(split).find((p) => p.id === id)
  if (item === undefined) throw new Error(`no developer case ${id}`)
  return item
}

/** Writes the merged change's test files and the pinned pass-to-pass files, read from this repository, into `copy`. */
function writeGradingTests(copy: string, item: DeveloperCapabilityCase): void {
  const hidden = PRODUCTION_VINAYA_PROCESS_STEPS.hiddenInputs(REPOSITORY_ROOT, item)
  for (const [path, content] of [
    ...Object.entries(hidden.failToPassTests),
    ...Object.entries(hidden.pinnedPassToPassTests ?? {})
  ]) {
    const target = join(copy, safeRelativePath(path))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
}

/** Installs a grading copy and runs the case's hidden tests on it in the grading sandbox. */
async function runGradingCopy(
  copy: string,
  item: DeveloperCapabilityCase,
  neutralCase: NeutralCase,
  timeoutMs: number
): Promise<TestResult[]> {
  const suite = await import('../executing/developer/evals/developer-capability-suite')
  const steps = PRODUCTION_VINAYA_PROCESS_STEPS
  const sandbox = steps.openGradingSandbox()
  try {
    await steps.warmPackageCache(sandbox, REPOSITORY_ROOT, item.baseCommit)
    await sandbox.run(INSTALL_COMMAND, copy, [copy], INSTALL_BUDGET_MS)
    const testFiles = [
      ...new Set([...item.hiddenTests.files.map((f) => f.path), ...item.passToPassFiles.map((f) => f.path)])
    ]
    const outcomes = suite.outcomesOf(await steps.gradeInSandbox(sandbox, copy, testFiles, timeoutMs))
    const loop = neutralCase as LoopCase
    return loop.hiddenTests.map((test) => {
      // A fail-to-pass test is named by its name digest in the outcomes, a pass-to-pass one by its name.
      const name = test.expectation === 'fail-to-pass' ? suite.testDigest(test.name) : test.name
      const outcome = outcomes[suite.outcomeKey(test.path, name)]
      const result = outcome === undefined ? 'not-run' : outcome === 'skip' ? 'skipped' : outcome
      return { path: test.path, name: test.name, result }
    })
  } finally {
    sandbox.dispose()
  }
}

/**
 * The hidden tests on the final head, in a grading copy cloned from the trial
 * clone at that head: the merged change's test files and the pinned
 * pass-to-pass files are read from this repository and written there only,
 * and the tests run in the grading sandbox, as a Developer trial's do.
 */
export async function runHiddenTestsInGradingCopy(request: HiddenTestRequest): Promise<TestResult[]> {
  const item = await developerItem(request.split, request.neutralCase.id)
  const copy = makeGradingCopy(request)
  writeGradingTests(copy, item)
  return runGradingCopy(copy, item, request.neutralCase, request.timeoutMs)
}

/**
 * A copy of the case's accepted solution: this repository at the reference
 * commit of the developer case with the same id, with the hidden test files
 * and the pinned files written into it as into a grading copy. It holds the
 * solution, so its folder must be one no agent of a trial reads.
 */
export async function makeAcceptedSolutionCopy(
  request: Pick<AcceptedSolutionRequest, 'neutralCase' | 'split' | 'workDirectory'>
): Promise<{ copy: string; item: DeveloperCapabilityCase }> {
  const item = await developerItem(request.split, request.neutralCase.id)
  const copy = join(request.workDirectory, 'repository')
  git(request.workDirectory, [
    'clone',
    '--quiet',
    '--no-local',
    '--no-hardlinks',
    '--no-tags',
    '--template=',
    `--revision=${item.referenceCommit}`,
    '--',
    REPOSITORY_ROOT,
    copy
  ])
  git(copy, ['remote', 'remove', 'origin'])
  writeGradingTests(copy, item)
  return { copy, item }
}

/** The hidden tests on the accepted solution, installed and run as on a trial's own change. */
export async function runHiddenTestsOnAcceptedSolution(request: AcceptedSolutionRequest): Promise<TestResult[]> {
  const { copy, item } = await makeAcceptedSolutionCopy(request)
  return runGradingCopy(copy, item, request.neutralCase, request.timeoutMs)
}

/** The production ports: the forge through `gh`, the sandbox over HTTPS, the committed cases and freeze record. */
export function productionWholeLoopPorts(): WholeLoopPorts {
  return {
    forge: GH_FORGE,
    remoteUrl: sandboxRemoteUrl,
    freezeRecordSandbox: () => {
      const record = JSON.parse(readFileSync(resolve(import.meta.dir, 'suites/freeze-record.json'), 'utf8')) as {
        wholeLoopSandboxRepository?: string
      }
      return record.wholeLoopSandboxRepository ?? ''
    },
    loadCases: loadSandboxCases,
    startTaskRun: spawnTaskRun,
    runHiddenTests: runHiddenTestsInGradingCopy,
    runAcceptedSolutionTests: runHiddenTestsOnAcceptedSolution,
    runStartSteps: (request) =>
      spawnStartSteps(request, (file) => [resolve(import.meta.dir, 'whole-loop.ts'), '--start-child', file]),
    checkout: (resultPath) => readCheckout(REPOSITORY_ROOT, resultPath),
    workRoot: () => stepOneWorkRoot(),
    now: () => Date.now(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    log: (line) => process.stderr.write(`${line}\n`)
  }
}

/**
 * The committed whole-loop cases of a split, each targeted at the sandbox at
 * load time: the cases name the repository they were cut from, and the trial
 * runs in the sandbox. The held-out split opens only through its approval.
 */
export async function loadSandboxCases(
  split: WholeLoopSplit,
  approval: string | undefined,
  sandbox: string
): Promise<NeutralCase[]> {
  const suites = await import('./suites/generic-suites')
  const cases =
    split === 'development' ? suites.developmentCases('wholeLoop') : suites.heldOutCases('wholeLoop', approval ?? '')
  return cases.map((c) => targetSandbox(c, sandbox))
}

// ── Command ─────────────────────────────────────────────────────────────────

export const WHOLE_LOOP_USAGE =
  'usage: whole-loop.ts --case <id> --split development|held-out [--held-out-approval <digest>] --backend engine --flow v1|v2 --adapter claude-code --attempt <n> --sandbox <owner/name> --result <file> [--model <model>] [--project <name>]\n       whole-loop.ts --start-only --case <id> --split development --backend engine --flow v2 --adapter claude-code --attempt <n> --sandbox <owner/name>'

const flag = (argv: readonly string[], name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`)
  return index === -1 ? undefined : argv[index + 1]
}

/**
 * The command entry: exit 0 when the trial recorded its result, or every
 * start-only step passed; 1 when a start-only step failed; 2 on a refusal.
 */
export async function wholeLoopCommand(argv: readonly string[], deps?: WholeLoopPorts): Promise<number> {
  // The start-only mode's own child process, never typed by hand.
  const childRequest = flag(argv, 'start-child')
  if (childRequest !== undefined) {
    await runStartChild(childRequest, startSteps(PRODUCTION_START_NETWORK))
    return 0
  }
  const startOnly = argv.includes('--start-only')
  const required = ['case', 'split', 'backend', 'flow', 'adapter', 'attempt', 'sandbox'].concat(
    startOnly ? [] : ['result']
  )
  const missing = required.filter((name) => flag(argv, name) === undefined)
  if (missing.length > 0) {
    process.stderr.write(`${WHOLE_LOOP_USAGE}\nmissing: ${missing.map((name) => `--${name}`).join(', ')}\n`)
    return 2
  }
  const sandbox = flag(argv, 'sandbox') as string
  const ports = deps ?? productionWholeLoopPorts()
  const model = flag(argv, 'model')
  const project = flag(argv, 'project')
  const approval = flag(argv, 'held-out-approval')
  const options: WholeLoopOptions = {
    caseId: flag(argv, 'case') as string,
    split: flag(argv, 'split') as WholeLoopSplit,
    backend: flag(argv, 'backend') as string,
    flow: flag(argv, 'flow') as string,
    adapter: flag(argv, 'adapter') as string,
    attempt: Number(flag(argv, 'attempt')),
    sandbox,
    ...(argv.includes('--result') ? { resultPath: flag(argv, 'result') ?? '' } : {}),
    ...(approval === undefined ? {} : { heldOutApproval: approval }),
    ...(model === undefined ? {} : { model }),
    ...(project === undefined ? {} : { project })
  }
  const outcome = startOnly ? await runWholeLoopStartOnly(options, ports) : await runWholeLoopTrial(options, ports)
  if (outcome.ok) return 'passed' in outcome && !outcome.passed ? 1 : 0
  process.stderr.write(`whole-loop refused (${outcome.refusal.code}): ${outcome.refusal.detail}\n`)
  return 2
}

if (import.meta.main) {
  // An entry point: Log events reach the sink the process factory builds.
  installProcess(vinayaProcessIntegration, ['log'])
  wholeLoopCommand(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(1)
    })
}
