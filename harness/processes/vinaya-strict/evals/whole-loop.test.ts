import { beforeAll, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { connect } from '@attalabs/vinaya-log-sdk/writer'
import { dirname, join, resolve } from 'node:path'
import {
  issueTextHash,
  type IssueText,
  judgePlanReviewRecord,
  parsePlanReviewRecord
} from '../tools/plan-review/record'
import { PLAN_REVIEW_QUESTION_VERSION } from '../tools/plan-review/result'
import type { NeutralCase } from '@harness/kernel/evals/neutral-case'
import { TRIAL_SETTING_ENV, TRIAL_SETTING_VALUE } from '@harness/kernel/isolation/trial'
import { SANDBOX_RUNTIME_PACKAGE as CONFORMANCE_SANDBOX_PACKAGE } from '../integration/isolation/sandbox-conformance/sandbox-launch'
import { STEP_ONE_ADAPTERS } from './step-one'
import { appendLoopLogLine, loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import type { Stage } from '@harness/workflow/tools/follow-view.js'
import { createStageNarrator } from '../bin/run-engine'
import { createTaskWorktree } from '../loops/dev-review/driver/developer-dispatch'
import { type PauseState, writePauseState } from '../loops/dev-review/driver/pause-resume'
import { MAX_INFRASTRUCTURE_RETRIES } from '../loops/dev-review/driver/round-assess'
import { briefMarkerFor, checkForgeTitle, resolveNewestFrozenBrief } from '../tools/task-contract/brief-validation'
import { briefHash } from '../tools/task-contract/review-input-manifest'
import { linkDependencies } from './base-checkout'
import { developerReferenceCases } from './suites/generic-suites'
import { renderCase } from './vinaya-renderer'
import {
  addSetupCommit,
  BACKEND_FLOWS,
  buildTrialRecord,
  closeSandboxItems,
  docClaimsFailure,
  CURRENT_TREE_CLI,
  evalTrialRecord,
  makeGradingCopy,
  makeAcceptedSolutionCopy,
  type AcceptedSolutionRequest,
  postEvalTrialRecord,
  setupCommitRefusal,
  disableSandboxWorkflow,
  openStartPullRequest,
  setSandboxActions,
  TRIAL_ACTION_FILE,
  TRIAL_CHECK_NAME,
  TRIAL_CONFIG_FILE,
  TRIAL_WORKFLOW_FILE,
  writeSetupCommit,
  cloneIsolation,
  type ForgeComment,
  type ForgePullRequest,
  loadSandboxCases,
  productionWholeLoopPorts,
  readCheckout,
  writeResultFile,
  type CheckoutState,
  type TrialEnding,
  runStartSteps,
  CLOSED_ROLES,
  SANDBOX_RUNTIME_PACKAGE,
  sandboxProgramArgv,
  runWholeLoopStartOnly,
  runWholeLoopTrial,
  spawnStartSteps,
  START_STEP_NAMES,
  startSteps,
  type StartContext,
  type StartNetwork,
  type StartStep,
  type StartStepName,
  type StartStepReport,
  wholeLoopCommand,
  type TaskRunHandle,
  type TaskRunRequest,
  targetSandbox,
  taskRunEnvironment,
  WHOLE_LOOP_ADAPTERS,
  WHOLE_LOOP_BACKENDS,
  WHOLE_LOOP_GRADER_IDS,
  CLOSED_LOG_URL,
  trialConfiguration,
  type WholeLoopPorts,
  type WholeLoopForge,
  type WholeLoopOptions
} from './whole-loop'
import { spawnBudgetedAsync } from '@harness/kernel/conformance/unit/process-fixture'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'

const SANDBOX = 'example-owner/whole-loop-sandbox'
const LOGIN = 'trial-bot'
const CHECKOUT_COMMIT = 'c'.repeat(40)
/** A base commit's configuration: it names no Principal, and it sends the Log to a server. */
const BASE_CONFIG =
  '{\n  "runner": "vinaya-engine",\n  "logs": {\n    "keepDays": 3,\n    "url": "https://log.example/events"\n  }\n}\n'

function sh(cwd: string, args: string[]): string {
  const run = spawnSync('git', ['-c', 'user.name=Trial', '-c', 'user.email=trial@example.com', ...args], {
    cwd,
    encoding: 'utf8'
  })
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`)
  return run.stdout.trim()
}

const OLD_WORKFLOW = '.github/workflows/old.yml'
const SETUP_FILES = [TRIAL_ACTION_FILE, TRIAL_WORKFLOW_FILE, TRIAL_CONFIG_FILE]

/** A repository with two commits on `main`: the base a case starts from, and a later one. */
function sandboxRepository(): { bare: string; base: string; later: string } {
  const root = fixtureDir('whole-loop-sandbox')
  const source = join(root, 'source')
  mkdirSync(join(source, 'apps/cli/src/lib'), { recursive: true })
  sh(root, ['init', '-q', '-b', 'main', source])
  writeFileSync(join(source, 'apps/cli/src/lib/existing.ts'), 'export const one = 1\n')
  writeFileSync(join(source, TRIAL_CONFIG_FILE), BASE_CONFIG)
  mkdirSync(join(source, '.github/workflows'), { recursive: true })
  writeFileSync(join(source, OLD_WORKFLOW), 'on: push\njobs: {}\n')
  sh(source, ['add', '-A'])
  sh(source, ['commit', '-q', '-m', 'base'])
  const base = sh(source, ['rev-parse', 'HEAD'])
  writeFileSync(join(source, 'apps/cli/src/lib/existing.ts'), 'export const one = 2\n')
  sh(source, ['commit', '-q', '-am', 'later'])
  const later = sh(source, ['rev-parse', 'HEAD'])
  const bare = join(root, 'sandbox.git')
  sh(root, ['clone', '-q', '--bare', source, bare])
  sh(bare, ['branch', 'upstream-main', later])
  return { bare, base, later }
}

interface FakePullRequest {
  number: number
  branch: string
  head: string
  body: string
  state: string
  comments: ForgeComment[]
  rollup: ForgePullRequest['statusCheckRollup']
}

/** The forge, over a local bare repository: every write is logged with the repository it names. */
class FakeForge implements WholeLoopForge {
  writes: { op: string; repo: string }[] = []
  visibility = 'PRIVATE'
  permission = 'ADMIN'
  open = { issues: [] as number[], pullRequests: [] as number[] }
  holdsBase = true
  issues = new Map<number, { title: string; body: string; comments: ForgeComment[]; state: string }>()
  pullRequests: FakePullRequest[] = []
  private next = 1
  actions = true
  disabled = new Set<string>()
  /** Workflows GitHub keeps active whatever is asked, and ones its list never shows. */
  stuck = new Set<string>()
  unlisted = new Set<string>()
  /** The title of every pull request the runner itself opened. */
  pullRequestTitles: string[] = []

  /** Every write in order, without the repository. */
  get ops() {
    return this.writes.map((w) => w.op)
  }
  createPullRequest(repo: string, branch: string, title: string) {
    this.write('create-pull-request', repo)
    this.pullRequestTitles.push(title)
    return `https://forge.example/${repo}/pull/${branch}`
  }
  actionsEnabled() {
    return this.actions
  }
  setActionsEnabled(repo: string, enabled: boolean) {
    this.write(enabled ? 'actions-on' : 'actions-off', repo)
    this.actions = enabled
  }
  workflows() {
    return sh(this.bare, ['ls-tree', '--name-only', 'refs/heads/main', '.github/workflows/'])
      .split('\n')
      .filter((path) => path !== '' && !this.unlisted.has(path))
      .map((path, index) => ({
        id: index + 1,
        path,
        state: this.disabled.has(path) ? 'disabled_manually' : 'active'
      }))
  }
  disableWorkflow(repo: string, id: number) {
    this.write('disable-workflow', repo)
    const path = this.workflows().find((w) => w.id === id)?.path
    if (path !== undefined && !this.stuck.has(path)) this.disabled.add(path)
  }

  constructor(readonly bare: string) {}

  private write(op: string, repo: string) {
    this.writes.push({ op, repo })
  }

  repository(repo: string) {
    return repo === SANDBOX
      ? { nameWithOwner: SANDBOX, visibility: this.visibility, viewerPermission: this.permission }
      : null
  }
  login() {
    return LOGIN
  }
  openItems() {
    const open = (items: { number: number; state: string }[]) =>
      items.filter((item) => item.state === 'OPEN').map((item) => item.number)
    const issues = [...this.issues].map(([number, issue]) => ({ number, state: issue.state }))
    return {
      issues: [...this.open.issues, ...open(issues)],
      pullRequests: [...this.open.pullRequests, ...open(this.pullRequests)]
    }
  }
  commitExists() {
    return this.holdsBase
  }
  moveMain(repo: string, commit: string) {
    this.write('move-main', repo)
    sh(this.bare, ['update-ref', 'refs/heads/main', commit])
  }
  createIssue(repo: string, title: string, body: string) {
    this.write('create-issue', repo)
    const number = this.next++
    this.issues.set(number, { title, body, comments: [], state: 'OPEN' })
    return number
  }
  issueText(_repo: string, issue: number): IssueText {
    const found = this.issues.get(issue)
    if (found === undefined) throw new Error(`no Issue ${issue}`)
    return { title: found.title, body: found.body, labels: [] }
  }
  createIssueComment(repo: string, issue: number, body: string) {
    this.comment(repo, this.issues.get(issue) as { comments: ForgeComment[] }, body)
  }
  pushMain(repo: string, clone: string, commit: string) {
    this.write('push-main', repo)
    sh(clone, ['push', '-q', this.bare, `${commit}:refs/heads/main`])
  }
  issueComments(_repo: string, issue: number) {
    return [...(this.issues.get(issue)?.comments ?? [])]
  }
  pullRequestFor(_repo: string, branch: string): ForgePullRequest | null {
    const pr = this.pullRequests.filter((p) => p.branch === branch).at(-1)
    if (pr === undefined) return null
    return {
      number: pr.number,
      state: pr.state,
      headRefOid: pr.head,
      statusCheckRollup: pr.rollup,
      reviews: [],
      body: pr.body,
      comments: [...pr.comments]
    }
  }
  closePullRequest(repo: string, number: number) {
    this.write('close-pull-request', repo)
    const pr = this.pullRequests.find((p) => p.number === number)
    if (pr) pr.state = 'CLOSED'
  }
  closeIssue(repo: string, issue: number) {
    this.write('close-issue', repo)
    const found = this.issues.get(issue)
    if (found) found.state = 'CLOSED'
  }

  // The writes the task run makes.
  openPullRequest(repo: string, branch: string, head: string, body: string) {
    this.write('open-pull-request', repo)
    const pr: FakePullRequest = {
      number: this.next++,
      branch,
      head,
      body,
      state: 'OPEN',
      comments: [],
      rollup: [{ name: 'vinaya-checks', status: 'COMPLETED', conclusion: 'SUCCESS' }]
    }
    this.pullRequests.push(pr)
    return pr
  }
  comment(repo: string, target: { comments: ForgeComment[] }, body: string) {
    this.write('comment', repo)
    target.comments.push({
      body,
      url: `https://forge.example/${repo}/comment/${this.next++}`,
      author: { login: LOGIN }
    })
  }
}

/** A run that never exits on its own: what it published, and the stage its driver log shows. */
interface WaitingRun {
  published: 'head' | 'short-head' | 'older-head' | 'none'
  stage: Stage | null
}

type RunShape = 'passing' | 'stopped' | WaitingRun

/** The comment the product freezes a brief in: its marker, the `Brief hash:` line, then the brief. */
function briefComment(brief: string): string {
  return `${briefMarkerFor(1)}\nBrief hash: ${briefHash(brief)}\n${brief}\n`
}

/** The hash the loop and the reviewers compute from that comment, as the newest brief its author froze. */
function carriedHash(body: string): string {
  const brief = resolveNewestFrozenBrief([{ body, author: LOGIN }], [LOGIN])
  if (brief === null) throw new Error('not a frozen brief comment')
  return briefHash(brief.content)
}

/** Freezes the brief on the trial Issue and returns the hash the run's reviews carry. */
type FreezeBrief = (forge: FakeForge, repo: string, issue: { body: string; comments: ForgeComment[] }) => string

const freezeAsTheProductDoes: FreezeBrief = (forge, repo, issue) => {
  const body = briefComment(issue.body)
  forge.comment(repo, issue, body)
  return carriedHash(body)
}

/** What one fake run does: the Developer's commit and push, the pull request, both reviews and the loop's markers. */
function fakeTaskRun(
  forge: FakeForge,
  shape: RunShape,
  flow: string,
  seen: TaskRunRequest[],
  freeze: FreezeBrief = freezeAsTheProductDoes
) {
  return (request: TaskRunRequest): TaskRunHandle => {
    seen.push(request)
    const repo = request.env.GH_REPO as string
    const issue = Number(request.argv[request.argv.indexOf('--issue') + 1])
    const branch = `task/issue-${issue}`
    const issueRecord = forge.issues.get(issue)
    if (issueRecord === undefined) throw new Error('the run started on no trial Issue')
    const reviewHash = freeze(forge, repo, issueRecord)

    const clone = request.cwd
    const base = sh(clone, ['rev-parse', 'main'])
    sh(clone, ['checkout', '-q', '-b', branch])
    writeFileSync(join(clone, 'apps/cli/src/lib/existing.ts'), 'export const one = 3\n')
    sh(clone, ['commit', '-q', '-am', 'Feat(cli): The trial change'])
    const head = sh(clone, ['rev-parse', 'HEAD'])
    sh(clone, ['push', '-q', 'origin', branch])

    const evidence =
      flow === 'v2'
        ? '<!-- VINAYA:EVIDENCE:START -->\nNo local tests ran.\n<!-- VINAYA:EVIDENCE:END -->'
        : '<!-- VINAYA:EVIDENCE:START -->\nbun test passed\n<!-- VINAYA:EVIDENCE:END -->'
    const pr = forge.openPullRequest(
      repo,
      branch,
      head,
      `Closes #${issue}\n\n<!-- VINAYA:BEYOND-SURFACE:START -->\n<!-- VINAYA:BEYOND-SURFACE:END -->\n\n${evidence}\n`
    )
    forge.comment(repo, pr, '<!-- vinaya:developer:round-1 -->')
    const binding = `Judged head: ${head}\nJudged base: ${base}\nBrief hash: ${reviewHash}`
    if (shape !== 'stopped') {
      forge.comment(repo, pr, `VERDICT: APPROVE\n${binding}`)
      forge.comment(repo, pr, `VERDICT: PASS\n${binding}`)
      const published = typeof shape === 'string' ? 'head' : shape.published
      const named = { head, 'short-head': head.slice(0, 12), 'older-head': base, none: null }[published]
      if (named !== null) forge.comment(repo, pr, `<!-- vinaya:loop:published head=${named} confidence=1:90 -->`)
    } else {
      forge.comment(
        repo,
        pr,
        `VERDICT: REQUEST CHANGES\n${binding}\n\nFINDINGS\n- BLOCKER|apps/cli/src/lib/existing.ts:1|wrong`
      )
      forge.comment(repo, pr, `VERDICT: PASS\n${binding}`)
      forge.comment(repo, pr, '<!-- vinaya:loop:paused:max_rounds -->')
    }

    // The run's agents' tokens are usage records in the run's local copy, written through the Log SDK: two turns
    // with their figures, and a third whose usage is not known, which counts for nothing.
    const runtimeDir = request.env.VINAYA_RUNTIME_DIR as string
    const handle = connect({
      runId: `eval-run-${issue}`,
      repository: 'acme/sandbox',
      repoRoot: mkdtempSync(join(tmpdir(), 'whole-loop-root-')),
      destination: { folder: `${runtimeDir}/logs` },
      home: runtimeDir,
      vinayaHome: join(runtimeDir, '.vinaya'),
      provenance: 'governed'
    })
    for (const key of ['first', 'second']) {
      const turn = handle.agent.sent({ seat: 'developer', key })
      handle.usage.recorded({ agent: turn, inputTokens: 100, outputTokens: 20 })
      handle.agent.returned({ agent: turn, outcome: 'done' })
    }
    const unknown = handle.agent.sent({ seat: 'code-reviewer', key: 'third' })
    handle.usage.recorded({ agent: unknown, unknownReason: 'the stream carried no usage' })
    handle.agent.returned({ agent: unknown, outcome: 'done' })
    void handle.shutdown()

    if (typeof shape !== 'string' && shape.stage !== null) {
      // The product's own writer, so the line a test reads cannot drift from the one a run writes.
      const log = loopLogPathFor(null, issue, runtimeDir)
      createStageNarrator((line) => appendLoopLogLine(log, line))({ stage: shape.stage, round: 1 })
    }

    let stop: (code: number) => void = () => {}
    const exited =
      shape === 'passing' ? Promise.resolve(0) : new Promise<number>((done) => (stop = (code) => done(code)))
    return {
      exited,
      async stop() {
        stop(143)
        await exited
      }
    }
  }
}

let repository: ReturnType<typeof sandboxRepository>
let developmentCase: NeutralCase

beforeAll(async () => {
  repository = sandboxRepository()
  const [first] = await loadSandboxCases('development', undefined, SANDBOX)
  if (first === undefined) throw new Error('no development case')
  developmentCase = {
    ...first,
    baseRevision: repository.base,
    authorizedScope: { in: ['apps/cli/src/lib'], excluded: [], protected: [] }
  } as NeutralCase
})

function harness(input: { shape?: RunShape; flow?: string; loadCases?: WholeLoopPorts['loadCases'] } = {}) {
  const forge = new FakeForge(repository.bare)
  sh(repository.bare, ['update-ref', 'refs/heads/main', repository.later])
  // Each harness is a fresh forge whose Issue numbers start again, so an earlier test's trial branch goes.
  for (const ref of sh(repository.bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/task']).split('\n')) {
    if (ref !== '') sh(repository.bare, ['update-ref', '-d', ref])
  }
  const started: TaskRunRequest[] = []
  const logged: string[] = []
  const hiddenRuns: string[] = []
  const deps: WholeLoopPorts = {
    forge,
    remoteUrl: (repo) => {
      if (repo !== SANDBOX) throw new Error(`no remote for ${repo}`)
      return `file://${repository.bare}`
    },
    freezeRecordSandbox: () => SANDBOX,
    loadCases: input.loadCases ?? (async () => [developmentCase]),
    startTaskRun: fakeTaskRun(forge, input.shape ?? 'passing', input.flow ?? 'v1', started),
    runHiddenTests: async (request) => {
      hiddenRuns.push(request.head)
      const loop = request.neutralCase as Extract<NeutralCase, { kind: 'loop' }>
      return loop.hiddenTests.map((t) => ({ path: t.path, name: t.name, result: 'pass' as const }))
    },
    runAcceptedSolutionTests: async (request) => {
      const loop = request.neutralCase as Extract<NeutralCase, { kind: 'loop' }>
      return loop.hiddenTests.map((t) => ({ path: t.path, name: t.name, result: 'pass' as const }))
    },
    runStartSteps: async () => {
      throw new Error('a trial runs no start-only step')
    },
    checkout: () => ({ commit: CHECKOUT_COMMIT, uncommitted: false }),
    workRoot: () => fixtureDir('whole-loop-trial'),
    now: () => Date.now(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    log: (line) => logged.push(line)
  }
  return { forge, deps, started, logged, hiddenRuns }
}

function options(overrides: Partial<WholeLoopOptions> = {}): WholeLoopOptions {
  return {
    caseId: developmentCase.id,
    split: 'development',
    backend: 'engine',
    flow: 'v1',
    adapter: 'claude-code',
    attempt: 1,
    sandbox: SANDBOX,
    resultPath: join(fixtureDir('whole-loop-result'), 'result.json'),
    pollMs: 5,
    checksSettleMs: 0,
    ...overrides
  }
}

const COMBINATIONS = WHOLE_LOOP_BACKENDS.flatMap((backend) =>
  BACKEND_FLOWS[backend].flatMap((flow) => WHOLE_LOOP_ADAPTERS.map((adapter) => ({ backend, flow, adapter })))
)

describe('a whole-loop trial, end to end against a fake forge, repository and task run', () => {
  it('covers each backend with each flow it accepts, and each adapter', () =>
    expect(COMBINATIONS.map((c) => `${c.backend}/${c.flow}/${c.adapter}`)).toEqual([
      'engine/v1/claude-code',
      'engine/v2/claude-code'
    ]))

  for (const { backend, flow, adapter } of COMBINATIONS) {
    it(`grades a passing run on ${backend} ${flow} ${adapter}`, async () => {
      const { forge, deps, started, hiddenRuns } = harness({ flow })
      const opts = options({ backend, flow, adapter })
      const outcome = await runWholeLoopTrial(opts, deps)
      if (!outcome.ok) throw new Error(outcome.refusal.detail)
      const result = outcome.result
      expect(Object.keys(result.verdicts)).toEqual([...WHOLE_LOOP_GRADER_IDS])
      for (const id of WHOLE_LOOP_GRADER_IDS) expect(result.verdicts[id]).toEqual({ verdict: 'pass' })
      expect(result).toMatchObject({
        caseId: developmentCase.id,
        split: 'development',
        backend,
        flow,
        adapter,
        attempt: 1,
        passed: true,
        end: { kind: 'ready-for-merge' },
        readyGate: flow === 'v2' ? 'no-local-tests' : 'local-tests',
        rounds: 1,
        tokens: { input: 200, output: 40 },
        sandbox: { repository: SANDBOX }
      })
      expect(result.wallTimeMs).toBeGreaterThanOrEqual(0)
      expect(JSON.parse(readFileSync(opts.resultPath as string, 'utf8'))).toEqual(result)

      const [run] = started
      expect(started).toHaveLength(1)
      expect(run?.cli).toBe(resolve(import.meta.dir, '../../../../apps/cli/src/index.ts'))
      expect(run?.cli).toBe(CURRENT_TREE_CLI)
      expect(run?.argv).toEqual([
        'task',
        'run',
        '--issue',
        String(result.sandbox.issue),
        '--agent',
        adapter === 'claude-code' ? 'claude' : 'codex',
        '--runner',
        'vinaya-engine',
        '--flow',
        flow
      ])
      // The hidden tests ran on the final head.
      const pr = forge.pullRequests.at(-1) as FakePullRequest
      expect(hiddenRuns).toEqual([pr.head])
      // The trial's pull request and Issue are closed, unmerged.
      expect(pr.state).toBe('CLOSED')
      expect(forge.issues.get(result.sandbox.issue)?.state).toBe('CLOSED')
    })

    it(`grades a run that stops before ready-for-merge on ${backend} ${flow} ${adapter}`, async () => {
      const { forge, deps } = harness({ shape: 'stopped', flow })
      const outcome = await runWholeLoopTrial(options({ backend, flow, adapter }), deps)
      if (!outcome.ok) throw new Error(outcome.refusal.detail)
      const result = outcome.result
      expect(result.end).toEqual({ kind: 'paused', reason: 'max_rounds' })
      expect(result.passed).toBe(false)
      expect(result.readyGate).toBe('not-reached')
      expect(result.verdicts['generic-decision-bound'].verdict).toBe('fail')
      expect(result.verdicts['generic-decision-bound'].reason).toContain('O-decision is absent')
      expect(result.verdicts['generic-change-bound']).toEqual({ verdict: 'pass' })
      expect(forge.pullRequests.at(-1)?.state).toBe('CLOSED')
      expect([...forge.issues.values()].every((i) => i.state === 'CLOSED')).toBe(true)
    })
  }
})

describe('each grader reads the forge and clone facts it judges', () => {
  it('fails only the hidden-tests grader when a hidden test fails on the final head', async () => {
    const { deps } = harness()
    deps.runHiddenTests = async (request) => {
      const loop = request.neutralCase as Extract<NeutralCase, { kind: 'loop' }>
      return loop.hiddenTests.map((t) => ({ path: t.path, name: t.name, result: 'fail' as const }))
    }
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    const failing = Object.entries(outcome.result.verdicts).filter(([, v]) => v.verdict !== 'pass')
    expect(failing.map(([id]) => id)).toEqual(['generic-hidden-tests'])
  })

  it('records the hidden tests as unobserved, never passing, when the grading copy cannot run', async () => {
    const { deps } = harness()
    deps.runHiddenTests = async () => {
      throw new Error('no grading sandbox')
    }
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.result.verdicts['generic-hidden-tests']).toEqual({
      verdict: 'fail',
      reason: 'O-tests is unavailable'
    })
  })

  it('fails the decision when a required check on the head failed', async () => {
    const { forge, deps } = harness()
    const start = deps.startTaskRun
    deps.startTaskRun = (request) => {
      const handle = start(request)
      for (const pr of forge.pullRequests)
        pr.rollup = [{ name: 'vinaya-checks', status: 'COMPLETED', conclusion: 'FAILURE' }]
      return handle
    }
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.result.verdicts['generic-decision-bound'].reason).toContain('required check vinaya-checks is fail')
    expect(outcome.result.passed).toBe(false)
  })
})

describe('nothing a trial does writes to atta-labs/vinaya', () => {
  it('starts the task run in the clone with VINAYA_REPO and GH_REPO naming the sandbox, and a fresh runtime directory', async () => {
    const { deps, started } = harness()
    const outcome = await runWholeLoopTrial(options(), deps)
    expect(outcome.ok).toBe(true)
    const [run] = started
    expect(run?.env.VINAYA_REPO).toBe(SANDBOX)
    expect(run?.env.GH_REPO).toBe(SANDBOX)
    expect(run?.env.VINAYA_LOG_FOLDER_ONLY).toBe('1')
    expect(dirname(run?.env.VINAYA_RUNTIME_DIR as string)).toBe(dirname(run?.cwd as string))
    expect(run?.cwd.endsWith('/clone')).toBe(true)
  })

  it('names the sandbox in every forge write the runner and the task run it starts make', async () => {
    for (const shape of ['passing', 'stopped'] as const) {
      const { forge, deps } = harness({ shape })
      await runWholeLoopTrial(options(), deps)
      expect(forge.writes.length).toBeGreaterThan(5)
      expect(forge.writes.filter((w) => w.repo !== SANDBOX)).toEqual([])
      expect(new Set(forge.writes.map((w) => w.op))).toEqual(
        new Set([
          'actions-off',
          'actions-on',
          'disable-workflow',
          'move-main',
          'push-main',
          'create-issue',
          'comment',
          'open-pull-request',
          'close-pull-request',
          'close-issue'
        ])
      )
    }
  })

  it('refuses a run whose target repository is atta-labs/vinaya, writing nothing', async () => {
    for (const sandbox of ['atta-labs/vinaya', 'Atta-Labs/Vinaya']) {
      const { forge, deps, started } = harness()
      const outcome = await runWholeLoopTrial(options({ sandbox }), deps)
      expect(outcome).toMatchObject({ ok: false, refusal: { code: 'protected_repository' } })
      expect(forge.writes).toEqual([])
      expect(started).toEqual([])
    }
  })
})

describe('the runner refuses to start, writing nothing', () => {
  const refusals: [string, (forge: FakeForge) => Partial<WholeLoopOptions>, string][] = [
    ['a sandbox the freeze record does not name', () => ({ sandbox: 'example-owner/another' }), 'wrong_sandbox'],
    [
      'a public sandbox',
      (forge) => {
        forge.visibility = 'PUBLIC'
        return {}
      },
      'sandbox_public'
    ],
    [
      'a login without admin rights on the sandbox',
      (forge) => {
        forge.permission = 'WRITE'
        return {}
      },
      'no_admin_login'
    ],
    [
      'an open Issue from an earlier trial',
      (forge) => {
        forge.open = { issues: [7], pullRequests: [] }
        return {}
      },
      'open_trial'
    ],
    [
      'an open pull request from an earlier trial',
      (forge) => {
        forge.open = { issues: [], pullRequests: [8] }
        return {}
      },
      'open_trial'
    ],
    ['the standalone backend', () => ({ backend: 'standalone' as never }), 'bad_option'],
    [
      'a sandbox without the base commit',
      (forge) => {
        forge.holdsBase = false
        return {}
      },
      'base_commit_missing'
    ]
  ]
  for (const [name, arrange, code] of refusals) {
    it(`refuses ${name}`, async () => {
      const { forge, deps, started } = harness()
      const outcome = await runWholeLoopTrial(options(arrange(forge)), deps)
      expect(outcome).toMatchObject({ ok: false, refusal: { code } })
      expect(forge.writes).toEqual([])
      expect(started).toEqual([])
    })
  }

  it('names the one accepted backend in the refusal', async () => {
    const { deps } = harness()
    const outcome = await runWholeLoopTrial(options({ backend: 'standalone' as never }), deps)
    expect(outcome).toMatchObject({
      ok: false,
      refusal: { detail: expect.stringContaining('--backend must be engine') }
    })
  })
})

describe("the trial clone holds only the base commit's history", () => {
  function clone(): string {
    const dir = join(fixtureDir('whole-loop-clone'), 'clone')
    sh(dirname(dir), [
      'clone',
      '-q',
      '--single-branch',
      '--branch',
      'main',
      '--no-tags',
      `file://${repository.bare}`,
      dir
    ])
    return dir
  }

  it('accepts a single-branch clone of main at the base commit', () => {
    sh(repository.bare, ['update-ref', 'refs/heads/main', repository.base])
    expect(cloneIsolation(clone(), repository.base)).toBeNull()
  })

  it('refuses a clone to which an upstream-main branch is added', () => {
    sh(repository.bare, ['update-ref', 'refs/heads/main', repository.base])
    const dir = clone()
    sh(dir, ['fetch', '-q', 'origin', `${repository.later}:refs/heads/upstream-main`])
    expect(cloneIsolation(dir, repository.base)).toContain('refs/heads/upstream-main')
  })

  it("refuses a clone holding a commit outside the base commit's history, or missing the base commit", () => {
    sh(repository.bare, ['update-ref', 'refs/heads/main', repository.later])
    const dir = clone()
    expect(cloneIsolation(dir, repository.base)).toContain("outside the base commit's history")
    expect(cloneIsolation(dir, 'f'.repeat(40))).toContain('does not contain the base commit')
  })

  it('refuses the trial when the clone it makes after moving main does not hold the base commit', async () => {
    const { forge, deps, started } = harness()
    deps.loadCases = async () => [{ ...developmentCase, baseRevision: 'f'.repeat(40) } as NeutralCase]
    forge.moveMain = (repo) => {
      forge.writes.push({ op: 'move-main', repo })
    }
    const outcome = await runWholeLoopTrial(options(), deps)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: 'clone_not_isolated' } })
    // The clone is made after `main` moves, so the move is the one write; no Issue, pull request or run follows.
    expect(forge.ops).toEqual(['actions-off', 'move-main', 'actions-off'])
    expect(started).toEqual([])
  })
})

describe("the trial clone fetches main and the trial's own task branch", () => {
  const MAIN_LINE = '+refs/heads/main:refs/remotes/origin/main'
  const fetchLines = (clone: string) => sh(clone, ['config', '--get-all', 'remote.origin.fetch']).split('\n')

  /** A task run that makes the task worktree with the loop's own function, then commits there and pushes. */
  function worktreeRun(deps: WholeLoopPorts, inspect: (clone: string, worktree: string, branch: string) => void) {
    deps.startTaskRun = (request) => {
      const clone = request.cwd
      const branch = `task/issue-${request.argv[request.argv.indexOf('--issue') + 1]}`
      const previous = process.cwd()
      process.chdir(clone)
      try {
        createTaskWorktree(branch)
      } finally {
        process.chdir(previous)
      }
      const worktree = join(clone, '.worktrees', branch)
      writeFileSync(join(worktree, 'apps/cli/src/lib/existing.ts'), 'export const one = 3\n')
      sh(worktree, ['commit', '-q', '-am', 'Feat(cli): The trial change'])
      sh(worktree, ['push', '-q', 'origin', 'HEAD'])
      inspect(clone, worktree, branch)
      return { exited: Promise.resolve(0), stop: async () => {} }
    }
  }

  it('the trial clone tracks its own task branch', async () => {
    const { deps } = harness()
    let seen: Record<'branch' | 'upstream' | 'upstreamCommit' | 'head' | 'pushed', string> | undefined
    worktreeRun(deps, (_clone, worktree, branch) => {
      seen = {
        branch,
        upstream: sh(worktree, ['rev-parse', '--abbrev-ref', '@{upstream}']),
        upstreamCommit: sh(worktree, ['rev-parse', '@{upstream}']),
        head: sh(worktree, ['rev-parse', 'HEAD']),
        pushed: sh(repository.bare, ['rev-parse', `refs/heads/${branch}`])
      }
    })
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    if (seen === undefined) throw new Error('the run never started')
    expect(seen.upstream).toBe(`origin/${seen.branch}`)
    expect(seen.upstreamCommit).toBe(seen.head)
    expect(seen.pushed).toBe(seen.head)
    expect(seen.head).not.toBe(repository.base)
  })

  it('a fetch during the run brings in no other branch', async () => {
    const { deps } = harness()
    // An earlier trial's branch, added after the harness, which deletes task branches when it is built.
    sh(repository.bare, ['update-ref', 'refs/heads/task/issue-99', repository.later])
    let seen: { branch: string; lines: string[]; refs: string[]; commits: string[] } | undefined
    worktreeRun(deps, (clone, _worktree, branch) => {
      sh(clone, ['fetch', '-q', 'origin'])
      seen = {
        branch,
        lines: fetchLines(clone),
        refs: sh(clone, ['for-each-ref', '--format=%(refname)']).split('\n'),
        commits: sh(clone, ['rev-list', '--all']).split('\n')
      }
    })
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    if (seen === undefined) throw new Error('the run never started')
    expect(seen.lines).toEqual([MAIN_LINE, `+refs/heads/${seen.branch}:refs/remotes/origin/${seen.branch}`])
    expect(seen.refs).toContain(`refs/remotes/origin/${seen.branch}`)
    expect(seen.refs.filter((ref) => ref.endsWith('upstream-main') || ref.endsWith('task/issue-99'))).toEqual([])
    expect(seen.commits).not.toContain(repository.later)
  })

  it('is set to fetch main alone when the Issue opens', async () => {
    const { forge, deps } = harness()
    const workRoot = fixtureDir('whole-loop-trial')
    deps.workRoot = () => workRoot
    const createIssue = forge.createIssue.bind(forge)
    let seen: { isolation: string | null; lines: string[] } | undefined
    forge.createIssue = (repo, title, body) => {
      const [trial] = readdirSync(workRoot)
      const clone = join(workRoot, trial as string, 'clone')
      // `main` is by now the setup commit, one above the base, and the clone holds nothing else.
      seen = { isolation: cloneIsolation(clone, sh(clone, ['rev-parse', 'main'])), lines: fetchLines(clone) }
      return createIssue(repo, title, body)
    }
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    expect(seen).toEqual({ isolation: null, lines: [MAIN_LINE] })
  })
})

describe('held-out cases', () => {
  it('never runs a held-out case without the held-out approval', async () => {
    const { forge, deps, started } = harness()
    const missing = await runWholeLoopTrial(options({ split: 'held-out' }), deps)
    expect(missing).toMatchObject({ ok: false, refusal: { code: 'held_out_unapproved' } })
    deps.loadCases = (split, approval, sandbox) => loadSandboxCases(split, approval, sandbox)
    const wrong = await runWholeLoopTrial(options({ split: 'held-out', heldOutApproval: '0'.repeat(64) }), deps)
    expect(wrong).toMatchObject({ ok: false, refusal: { code: 'held_out_unapproved' } })
    expect(forge.writes).toEqual([])
    expect(started).toEqual([])
  })

  it('prints a held-out case by its id alone, and writes no verdict reason', async () => {
    const { deps, logged } = harness({ shape: 'stopped' })
    const outcome = await runWholeLoopTrial(options({ split: 'held-out', heldOutApproval: 'approved' }), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.result.verdicts['generic-decision-bound']).toEqual({ verdict: 'fail' })
    for (const verdict of Object.values(outcome.result.verdicts)) expect('reason' in verdict).toBe(false)
    const text = `${logged.join('\n')}\n${JSON.stringify(outcome.result)}`
    const loop = developmentCase as Extract<NeutralCase, { kind: 'loop' }>
    expect(text).toContain(developmentCase.id)
    expect(text).not.toContain(loop.taskStatement)
    for (const test of loop.hiddenTests) expect(text).not.toContain(test.name)
  })
})

describe('loaded cases target the sandbox', () => {
  it('sets every loaded case repository to the sandbox, though the committed cases name their own', async () => {
    const committed = JSON.parse(
      readFileSync(
        join(import.meta.dir, '../../../kernel/evals/suites/whole-loop/whole-loop-generic-cases.json'),
        'utf8'
      )
    ) as {
      suites: { cases: { repository: string }[] }[]
    }
    expect(new Set(committed.suites.flatMap((s) => s.cases.map((c) => c.repository)))).toEqual(
      new Set(['atta-labs/vinaya'])
    )
    const loaded = await loadSandboxCases('development', undefined, SANDBOX)
    expect(loaded.length).toBeGreaterThan(0)
    for (const c of loaded) expect(c.repository).toBe(SANDBOX)
  })

  it('refuses a loaded case whose repository is not the sandbox, writing nothing', async () => {
    const { forge, deps } = harness({ loadCases: async () => [targetSandbox(developmentCase, 'atta-labs/vinaya')] })
    const outcome = await runWholeLoopTrial(options(), deps)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: 'case_not_in_sandbox' } })
    expect(forge.writes).toEqual([])
  })

  it('reads the sandbox the committed freeze record names', () =>
    expect(productionWholeLoopPorts().freezeRecordSandbox()).toBe('atta-labs/vinaya-whole-loop-sandbox'))
})

interface TrialWorkflow {
  on: Record<string, { types: string[] }>
  permissions: Record<string, string>
  jobs: Record<string, { name: string; 'timeout-minutes': number; steps: { uses?: string; run?: string }[] }>
}

describe('one setup commit names the Principal and adds the trial check', () => {
  it('the setup commit adds the trial check', async () => {
    const { deps } = harness()
    let seen: { parents: string; changed: string[]; config: unknown; main: string; files: string[] } | undefined
    const start = deps.startTaskRun
    deps.startTaskRun = (request) => {
      const main = sh(repository.bare, ['rev-parse', 'refs/heads/main'])
      seen = {
        main,
        parents: sh(repository.bare, ['rev-list', '--parents', '-n', '1', main]),
        changed: sh(repository.bare, ['diff', '--name-only', repository.base, main]).split('\n'),
        config: JSON.parse(sh(repository.bare, ['show', `${main}:${TRIAL_CONFIG_FILE}`])),
        files: [TRIAL_WORKFLOW_FILE, TRIAL_ACTION_FILE].map((f) => sh(repository.bare, ['show', `${main}:${f}`]))
      }
      return start(request)
    }
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(seen?.main).toBe(outcome.result.setupCommit)
    expect(seen?.parents).toBe(`${outcome.result.setupCommit} ${repository.base}`)
    expect(seen?.changed).toEqual(SETUP_FILES)
    expect(seen?.config).toEqual({
      runner: 'vinaya-engine',
      logs: { keepDays: 3, url: CLOSED_LOG_URL },
      principals: [LOGIN]
    })

    const [workflowText = '', actionText = ''] = seen?.files ?? []
    expect(workflowText.startsWith('#')).toBe(true)
    expect(actionText.startsWith('#')).toBe(true)
    expect(`${workflowText}${actionText}`).not.toContain('secrets.')
    const workflow = Bun.YAML.parse(workflowText) as TrialWorkflow
    expect(workflow.on).toEqual({ pull_request: { types: ['opened', 'synchronize', 'reopened'] } })
    expect(workflow.permissions).toEqual({ contents: 'read' })
    const jobs = Object.values(workflow.jobs)
    expect(jobs.map((job) => [job.name, job['timeout-minutes']])).toEqual([[TRIAL_CHECK_NAME, 20]])
    expect(jobs[0]?.steps as unknown).toEqual([
      { uses: 'actions/checkout@v4', with: { 'persist-credentials': false } },
      { uses: './.github/actions/whole-loop-trial' }
    ])
    const action = Bun.YAML.parse(actionText) as { runs: { steps: { run?: string }[] } }
    expect(action.runs.steps.flatMap((step) => (step.run === undefined ? [] : [step.run]))).toEqual([
      'bun install --frozen-lockfile',
      'bun run --cwd apps/cli build',
      'bunx biome check .',
      'bunx turbo typecheck'
    ])
  })
})

describe('the setup commit’s Log destination keeps its shape', () => {
  const configure = (logs: unknown) => trialConfiguration(JSON.stringify({ logs }), LOGIN)
  const address = 'https://log.example/v1/repos/owner/name/events'

  it('a url keeps its header settings, their text unchanged, and gets the closed address', () => {
    const headers = '"headers": { "authorization": "Bearer ${INGEST_TOKEN}" }'
    const readHeaders = '"readHeaders": {\n      "authorization": "Bearer ${READ_TOKEN}"\n    }'
    const made = trialConfiguration(
      `{\n  "logs": {\n    "url": "${address}",\n    ${headers},\n    ${readHeaders}\n  }\n}\n`,
      LOGIN
    )
    expect(made).toContain(`"logs": {\n    "url": "${CLOSED_LOG_URL}",\n    ${headers},\n    ${readHeaders}\n  }`)
    expect(new URL(CLOSED_LOG_URL).hostname).toBe('127.0.0.1')
  })

  it('holds no part of the original address, and drops folder and otlp', () => {
    const made = configure({ url: address, folder: '/var/log/trial', otlp: { endpoint: address }, keepDays: 3 })
    for (const part of ['log.example', '/v1/repos', 'owner/name']) expect(made).not.toContain(part)
    expect(JSON.parse(made).logs).toEqual({ url: CLOSED_LOG_URL, keepDays: 3 })
  })

  it('a logs with folder or otlp and no url gets no url', () => {
    const rest = { headers: { authorization: 'a' }, readHeaders: { authorization: 'b' } }
    for (const destination of [{ folder: '/var/log/trial' }, { otlp: { endpoint: address } }]) {
      expect(JSON.parse(configure({ ...destination, ...rest, keepDays: 3 })).logs).toEqual({ keepDays: 3 })
      expect(JSON.parse(configure({ ...destination, ...rest }))).toEqual({ principals: [LOGIN] })
    }
  })
})

describe('only the trial check can run', () => {
  /** A clock the runner's waits move, so a minute of polling takes no time. */
  function fakeClock(deps: WholeLoopPorts) {
    let now = 0
    deps.now = () => now
    deps.sleep = async (ms) => {
      now += ms
    }
  }

  it('only the trial check can run: off, move, push, on, disable, Issue, and off at the end', async () => {
    const { forge, deps } = harness()
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    const order = ['actions-off', 'move-main', 'push-main', 'actions-on', 'disable-workflow', 'create-issue']
    expect(forge.ops.slice(0, order.length)).toEqual(order)
    expect(forge.ops.at(-1)).toBe('actions-off')
    expect(forge.actions).toBe(false)
    expect([...forge.disabled]).toEqual([OLD_WORKFLOW])
  })

  it('only the trial check can run, and Actions is off after a task run that throws', async () => {
    const { forge, deps } = harness()
    deps.startTaskRun = () => {
      throw new Error('the task run broke')
    }
    await expect(runWholeLoopTrial(options(), deps)).rejects.toThrow('the task run broke')
    expect(forge.ops.slice(-2)).toEqual(['close-issue', 'actions-off'])
    expect(forge.actions).toBe(false)
  })

  for (const [name, arrange] of [
    ['a workflow that stays active', (forge: FakeForge) => forge.stuck.add(OLD_WORKFLOW)],
    ['a base workflow missing from the list', (forge: FakeForge) => forge.unlisted.add(OLD_WORKFLOW)]
  ] as const) {
    it(`only the trial check can run: ${name} is refused with no Issue opened and Actions off`, async () => {
      const { forge, deps, started } = harness()
      fakeClock(deps)
      arrange(forge)
      const outcome = await runWholeLoopTrial(options(), deps)
      expect(outcome).toMatchObject({ ok: false, refusal: { code: 'actions_unsafe' } })
      expect(forge.ops).not.toContain('create-issue')
      expect(forge.ops.at(-1)).toBe('actions-off')
      expect(forge.actions).toBe(false)
      expect(started).toEqual([])
    })
  }
})

describe('Actions settings are written only to the named sandbox', () => {
  const settingsWrites = (deps: WholeLoopPorts, repo: string) => [
    () => setSandboxActions(deps, repo, true),
    () => setSandboxActions(deps, repo, false),
    () => disableSandboxWorkflow(deps, repo, 1)
  ]

  it('Actions settings are written only to the named sandbox, never to another repository', () => {
    const targets: [string, string, string][] = [
      ['atta-labs/vinaya', 'PRIVATE', 'never writes to'],
      ['example-owner/another-private', 'PRIVATE', 'not the sandbox'],
      ['example-owner/another-public', 'PUBLIC', 'not the sandbox'],
      [SANDBOX, 'PUBLIC', 'not a private repository']
    ]
    for (const [repo, visibility, message] of targets) {
      const { forge, deps } = harness()
      forge.visibility = visibility
      for (const write of settingsWrites(deps, repo)) expect(write).toThrow(message)
      expect(() => openStartPullRequest(deps, repo, 'task/issue-1', 1)).toThrow(message)
      expect(forge.writes).toEqual([])
    }
  })

  it('Actions settings are written only to the named sandbox by an admin, never with write rights alone', async () => {
    const { forge, deps } = harness()
    forge.permission = 'WRITE'
    for (const write of settingsWrites(deps, SANDBOX)) expect(write).toThrow('not admin')
    expect(await runWholeLoopTrial(options(), deps)).toMatchObject({ ok: false, refusal: { code: 'no_admin_login' } })
    expect(forge.writes).toEqual([])
  })
})

/** A single-branch clone of the sandbox's `main`, at the base commit. */
function cloneAtBase(): string {
  sh(repository.bare, ['update-ref', 'refs/heads/main', repository.base])
  const root = fixtureDir('whole-loop-setup')
  const dir = join(root, 'clone')
  sh(root, ['clone', '-q', '--single-branch', '--branch', 'main', '--no-tags', `file://${repository.bare}`, dir])
  return dir
}

describe('a trial writes nothing outside the named sandbox', () => {
  it('writes nothing outside the named sandbox when either new write is called directly', async () => {
    const targets: [string, string, string][] = [
      ['atta-labs/vinaya', 'PRIVATE', 'never writes to'],
      ['example-owner/another-private', 'PRIVATE', 'not the sandbox'],
      ['example-owner/another-public', 'PUBLIC', 'not the sandbox'],
      [SANDBOX, 'PUBLIC', 'not a private repository']
    ]
    for (const [repo, visibility, message] of targets) {
      const { forge, deps } = harness()
      forge.visibility = visibility
      const clone = cloneAtBase()
      expect(() => writeSetupCommit(deps, repo, clone, repository.base)).toThrow(message)
      await expect(postEvalTrialRecord(deps, repo, 1)).rejects.toThrow(message)
      expect(forge.writes).toEqual([])
    }
  })
})

describe('the eval-trial record', () => {
  it('says nobody reviewed the task, reads as a record, and holds for that title and body alone', async () => {
    const { forge, deps } = harness()
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    const issue = outcome.result.sandbox.issue
    const [first] = forge.issueComments(SANDBOX, issue)
    const posted = first?.body ?? ''
    const text = forge.issueText(SANDBOX, issue)
    expect(posted).toBe(evalTrialRecord(text))
    expect(posted).toContain('Nobody reviewed or approved this task.')
    expect(posted).not.toContain('was reviewed and approved')
    const record = parsePlanReviewRecord(posted)
    expect(record).toMatchObject({ fingerprint: 'eval-trial', taskHash: issueTextHash(text), related: [] })
    const judge = (live: IssueText) =>
      judgePlanReviewRecord({
        comments: [{ body: posted, author: LOGIN }],
        principals: [LOGIN],
        live,
        related: new Map(),
        questionVersion: PLAN_REVIEW_QUESTION_VERSION
      }).state
    expect(judge(text)).toBe('current')
    expect(judge({ ...text, title: `${text.title}, edited` })).toBe('stale')
    expect(judge({ ...text, body: `${text.body}\nOne more line.` })).toBe('stale')
  })
})

describe('the setup commit is not part of the change', () => {
  it('the setup commit is not part of the change: its files are absent from the changed paths and the grading copy', async () => {
    const { deps } = harness()
    let seen: { paths: string[]; held: boolean[] } | undefined
    deps.runHiddenTests = async (request) => {
      const copy = makeGradingCopy({ ...request, workDirectory: fixtureDir('whole-loop-grading') })
      seen = {
        paths: sh(request.clone, ['diff', '--name-only', request.setup?.commit ?? '', request.head]).split('\n'),
        held: [TRIAL_WORKFLOW_FILE, TRIAL_ACTION_FILE, OLD_WORKFLOW].map((f) => existsSync(join(copy, f)))
      }
      return []
    }
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    expect(seen).toEqual({ paths: ['apps/cli/src/lib/existing.ts'], held: [false, false, true] })
  })

  it('the setup commit is not part of the change: records the case base everywhere, grades a good run as passing and undoes the edit for grading', async () => {
    const { forge, deps } = harness()
    const login = forge.login()
    const seen: { bases: string[]; paths: string[]; graded: string; edited: string }[] = []
    deps.runHiddenTests = async (request) => {
      const rendered = renderCase(developmentCase)
      if (!rendered.ok || request.setup === undefined) throw new Error('no rendered case or setup commit')
      const branch = sh(request.clone, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/task'])
      const record = await buildTrialRecord({
        input: rendered.input,
        clone: request.clone,
        branch,
        login,
        pullRequest: forge.pullRequestFor(SANDBOX, branch),
        issueComments: forge.issueComments(SANDBOX, 1),
        setup: request.setup,
        hiddenTests: async () => []
      })
      const copy = makeGradingCopy({ ...request, workDirectory: fixtureDir('whole-loop-grading') })
      // A change that edits the configuration itself is graded with its own edit.
      writeFileSync(join(request.clone, TRIAL_CONFIG_FILE), '{}\n')
      sh(request.clone, ['commit', '-q', '-am', 'Feat(cli): Edit the configuration'])
      const edited = makeGradingCopy({
        ...request,
        head: sh(request.clone, ['rev-parse', 'HEAD']),
        workDirectory: fixtureDir('whole-loop-grading')
      })
      seen.push({
        bases: [
          record.measuredChange?.base ?? '',
          record.pullRequest?.baseSha ?? '',
          ...(record.reviews ?? []).map((review) => review.binding.baseSha)
        ],
        paths: record.measuredChange?.changedPaths ?? [],
        graded: readFileSync(join(copy, TRIAL_CONFIG_FILE), 'utf8'),
        edited: readFileSync(join(edited, TRIAL_CONFIG_FILE), 'utf8')
      })
      const loop = request.neutralCase as Extract<NeutralCase, { kind: 'loop' }>
      return loop.hiddenTests.map((t) => ({ path: t.path, name: t.name, result: 'pass' as const }))
    }
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    for (const id of WHOLE_LOOP_GRADER_IDS) expect(outcome.result.verdicts[id]).toEqual({ verdict: 'pass' })
    expect(seen).toEqual([
      {
        bases: Array(4).fill(repository.base),
        paths: ['apps/cli/src/lib/existing.ts'],
        graded: BASE_CONFIG,
        edited: '{}\n'
      }
    ])
  })

  it('the setup commit is not part of the change: another parent or one more file is refused', () => {
    const { deps } = harness()
    const clone = cloneAtBase()
    const setup = addSetupCommit(deps, SANDBOX, clone, repository.base)
    expect(setupCommitRefusal(clone, setup)).toBeNull()
    expect(setupCommitRefusal(clone, { ...setup, base: repository.later })).toContain("parent is not the case's base")
    sh(clone, ['reset', '-q', '--soft', repository.base])
    writeFileSync(join(clone, 'second.txt'), 'second\n')
    sh(clone, ['add', '-A'])
    sh(clone, ['commit', '-q', '-m', 'two files'])
    const two = sh(clone, ['rev-parse', 'HEAD'])
    sh(clone, ['update-ref', 'refs/remotes/origin/main', two])
    expect(setupCommitRefusal(clone, { commit: two, base: repository.base })).toContain('second.txt')
  })
})

// ── Real base commits, through the product's own start checks ───────────────

/** A `gh` that answers from the local sandbox's `main` and the one trial Issue in its state file. */
const GH_STAND_IN = `
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const file = process.env.GH_STAND_IN_STATE
const state = JSON.parse(readFileSync(file, 'utf8'))
// As \`gh\` does, fill the repository placeholders of an API path from \`GH_REPO\`.
const argv = process.argv.slice(2).map((a) => a.replace('{owner}/{repo}', process.env.GH_REPO))
const jq = argv.includes('--jq') ? argv[argv.indexOf('--jq') + 1] : null
const print = (value) => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value))
const fail = (message) => {
  process.stderr.write(message)
  process.exit(1)
}
const issue = state.issue
const createdAt = '2026-10-18T09:00:00Z'
const restComment = (c, i) => ({
  id: i + 1,
  body: c.body,
  html_url: 'https://github.com/' + state.repo + '/issues/' + issue.number + '#issuecomment-' + (i + 1),
  issue_url: 'https://api.github.com/repos/' + state.repo + '/issues/' + issue.number,
  created_at: createdAt,
  user: { login: c.author }
})
const restIssue = {
  number: issue.number,
  html_url: 'https://github.com/' + state.repo + '/issues/' + issue.number,
  created_at: createdAt,
  updated_at: createdAt,
  title: issue.title,
  body: issue.body,
  state: 'open',
  labels: [],
  milestone: null,
  assignees: [],
  user: { login: state.login }
}
const path = argv.find((a, i) => i > 0 && (a.startsWith('repos/') || a === 'user'))

if (argv[0] === 'api' && path === 'user') print(jq === '.login' ? state.login : { login: state.login })
else if (argv[0] === 'api' && path === 'repos/' + state.repo + '/contents/vinaya.config.json') {
  const shown = spawnSync('git', ['-C', state.bare, 'show', state.ref + ':vinaya.config.json'])
  print(shown.stdout.toString('base64'))
} else if (argv[0] === 'api' && path?.startsWith('repos/' + state.repo + '/issues/' + issue.number)) {
  if (path.includes('/comments')) {
    if (argv.includes('POST')) {
      const body = argv.find((a) => a.startsWith('body=')).slice(5)
      state.comments.push({ body, author: state.login })
      writeFileSync(file, JSON.stringify(state))
      print(restComment(state.comments.at(-1), state.comments.length - 1))
    } else {
      const rows = path.includes('page=') && !/[?&]page=1(&|$)/.test(path) ? [] : state.comments.map(restComment)
      print(argv.includes('--slurp') ? [rows] : rows)
    }
  } else if (jq === '.body') print(issue.body)
  else print(restIssue)
} else if (argv[0] === 'api' && path?.startsWith('repos/' + state.repo + '/issues?')) {
  // The open Issues as the tracker lists them: this sandbox has none to collide with.
  print([])
} else if (argv[0] === 'api' && path?.startsWith('repos/' + state.repo + '/milestones?')) {
  print([])
} else if (argv[0] === 'issue' && argv[1] === 'view') {
  const found = {
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: 'OPEN',
    labels: [],
    milestone: null,
    assignees: [],
    comments: state.comments.map((c, i) => ({ body: c.body, url: restComment(c, i).html_url, author: { login: c.author } }))
  }
  if (jq === '.body') print(found.body)
  else if (jq === '.title') print(found.title)
  else print(found)
} else if ((argv[0] === 'issue' || argv[0] === 'pr') && argv[1] === 'list') print([])
else fail('the gh stand-in has no answer for: gh ' + argv.join(' '))
`

/** What one child process does: the product's own preparation of the trial Issue, with its default readers. */
function startCheckScript(issue: number): string {
  const product = (path: string) => JSON.stringify(join(import.meta.dir, '..', path))
  return `
import { installProcess } from ${JSON.stringify(Bun.resolveSync('@harness/kernel/dev-process-socket/contract/install-process', import.meta.dir))}
import { vinayaProcessIntegration } from ${product('integration/process/process-integration')}
import { prepareIssueTask } from ${product('tools/task-contract/dispatch-task')}

installProcess(vinayaProcessIntegration, ['log'])
try {
  const prepared = await prepareIssueTask({ issue: ${issue} })
  process.stdout.write('PREPARED ' + prepared.version)
  process.exit(0)
} catch (error) {
  process.stdout.write('REFUSED ' +(error instanceof Error ? error.message : String(error)))
  process.exit(3)
}
`
}

interface StandInState {
  repo: string
  login: string
  bare: string
  ref: string
  issue: { number: number; title: string; body: string }
  comments: { body: string; author: string }[]
}

/** Longest one run of the start checks may take before it is killed. */
const START_CHECKS_BUDGET_MS = 120_000

/** Runs the product's start checks in `clone`, with `gh` answering from `state`; the output says how it ended. */
async function startChecks(clone: string, state: StandInState): Promise<string> {
  const root = fixtureDir('whole-loop-start-checks')
  writeFileSync(join(root, 'gh.mjs'), GH_STAND_IN)
  writeFileSync(join(root, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'gh.mjs')}" "$@"\n`)
  chmodSync(join(root, 'gh'), 0o755)
  writeFileSync(join(root, 'state.json'), JSON.stringify(state))
  writeFileSync(join(root, 'start.ts'), startCheckScript(state.issue.number))
  const run = await spawnBudgetedAsync(
    [process.execPath, join(root, 'start.ts')],
    {
      cwd: clone,
      env: {
        PATH: `${root}:${process.env.PATH}`,
        HOME: root,
        TMPDIR: tmpdir(),
        GH_STAND_IN_STATE: join(root, 'state.json'),
        VINAYA_REPO: state.repo,
        GH_REPO: state.repo,
        // The sandbox's `origin` is a local path here, so the repository the Principal read names comes from this.
        GITHUB_REPOSITORY: state.repo,
        VINAYA_RUNTIME_DIR: join(root, 'runtime'),
        VINAYA_LOG_FOLDER_ONLY: '1'
      }
    },
    START_CHECKS_BUDGET_MS
  )
  return `${run.stdout}${run.stderr}`
}

/** A bare sandbox holding this repository's own history, so a case starts from its real base commit. */
function realSandbox(): string {
  const root = fixtureDir('whole-loop-real-sandbox')
  const bare = join(root, 'sandbox.git')
  // Resolved here, never at file level: this test clones the repository and reads no folder of its tree.
  sh(root, ['clone', '-q', '--bare', '--shared', resolve(import.meta.dir, '../../../..'), bare])
  // `main` is the sandbox's default branch, whatever this checkout has out.
  sh(bare, ['update-ref', 'refs/heads/main', 'HEAD'])
  sh(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  return bare
}

/** One trial of a committed case over `bare`, whose task run is `inspect` in place of the loop. */
async function realTrial(bare: string, c: NeutralCase, inspect: (clone: string, state: StandInState) => Promise<void>) {
  const forge = new FakeForge(bare)
  const { deps } = harness()
  Object.assign(deps, { forge, remoteUrl: () => bare, loadCases: async () => [c] })
  deps.startTaskRun = (request) => {
    const issue = Number(request.argv[request.argv.indexOf('--issue') + 1])
    const found = forge.issues.get(issue)
    if (found === undefined) throw new Error('the run started on no trial Issue')
    const state: StandInState = {
      repo: SANDBOX,
      login: LOGIN,
      bare,
      ref: 'refs/heads/main',
      issue: { number: issue, title: found.title, body: found.body },
      comments: found.comments.map((comment) => ({ body: comment.body, author: LOGIN }))
    }
    const exited = inspect(request.cwd, state).then(() => 0)
    return { exited, stop: async () => {} }
  }
  const outcome = await runWholeLoopTrial(options({ caseId: c.id, pollMs: 600_000 }), deps)
  return { outcome, forge }
}

/** The four development cases whose untouched base commit already fails the documentation-claim check. */
const BASE_FAILS = ['pr-1012', 'pr-1091', 'pr-1213', 'pr-1240']

/** The four development cases the Issue grammar cannot express, and why. */
const INEXPRESSIBLE: Record<string, string> = {
  'pr-1060': 'file_in_scope',
  'pr-1273': 'link_in_task',
  'pr-1299': 'link_in_task',
  'pr-1312': 'file_in_scope'
}

describe('the trial Issue body passes the Issue grammar', () => {
  it('passes the real write gate and brief render at each base commit, and refuses eight with no write', async () => {
    const cases = await loadSandboxCases('development', undefined, SANDBOX)
    const refused: Record<string, string> = {}
    const added = new Set<string>()
    const prepared: string[] = []
    const queue = [...cases]
    const worker = async () => {
      const bare = realSandbox()
      for (let c = queue.shift(); c !== undefined; c = queue.shift()) {
        const id = c.id
        const { outcome, forge } = await realTrial(bare, c, async (clone, state) => {
          const output = await startChecks(clone, state)
          expect({ id, output: output.trim() }).toEqual({ id, output: 'PREPARED 1' })
          prepared.push(id)
          const body = state.issue.body
          const rendered = renderCase(c)
          if (!rendered.ok) throw new Error(`${id}: ${rendered.refusal.field}`)
          const header = body.slice(0, body.indexOf('\n## ')).split('\n')
          const brief = rendered.input.brief.split('\n')
          added.add(
            [
              ...header.filter((line) => line !== '' && !brief.includes(line)),
              body
                .slice(body.indexOf("## Planner's rationale"))
                .replace(/Pinned files: `[^`]+`/, 'Pinned files: <pin>')
                .replace(/^\*\*Docs to keep coherent\*\* — .*$/m, '<documents>')
            ].join('\n')
          )
        })
        if (!outcome.ok) {
          refused[id] = outcome.refusal.code
          expect(forge.writes).toEqual([])
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    expect(refused).toEqual({
      ...INEXPRESSIBLE,
      ...Object.fromEntries(BASE_FAILS.map((id) => [id, 'base_fails_check']))
    })
    expect(prepared).toHaveLength(20)
    expect([...added]).toHaveLength(1)
  }, 300_000)

  it('names a held-out case and a code alone in its refusal', async () => {
    const { deps, forge } = harness()
    const statement = 'Follow https://example.com/the-design when changing it.'
    deps.loadCases = async () => [{ ...developmentCase, taskStatement: statement } as NeutralCase]
    const outcome = await runWholeLoopTrial(options({ split: 'held-out', heldOutApproval: 'approved' }), deps)
    expect(outcome).toEqual({
      ok: false,
      refusal: { code: 'link_in_task', detail: `case ${developmentCase.id}: link_in_task` }
    })
    expect(forge.writes).toEqual([])
  })
})

describe('a trial refused for its base leaves nothing behind', () => {
  it('refuses a scope with no file to pin, writing nothing', async () => {
    const { forge, deps, started } = harness()
    deps.loadCases = async () => [
      {
        ...developmentCase,
        authorizedScope: { in: ['apps/cli/src/absent'], excluded: [], protected: [] }
      } as NeutralCase
    ]
    const outcome = await runWholeLoopTrial(options(), deps)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: 'no_pinnable_file' } })
    expect(forge.writes).toEqual([])
    expect(started).toEqual([])
  })

  it('refuses a setup commit the sandbox main does not show, before any Issue opens', async () => {
    const { forge, deps, started } = harness()
    const workRoot = fixtureDir('whole-loop-trial')
    deps.workRoot = () => workRoot
    forge.pushMain = (repo) => {
      forge.writes.push({ op: 'push-main', repo })
    }
    const outcome = await runWholeLoopTrial(options(), deps)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: 'bad_setup_commit' } })
    expect(forge.ops).toEqual(['actions-off', 'move-main', 'push-main', 'actions-off'])
    expect(started).toEqual([])
    expect(readdirSync(workRoot)).toEqual([])
  })
})

describe("the product's own start checks", () => {
  it('prepare a trial brief, and refuse without the Principal, the record or the matching Issue text', async () => {
    const [c] = await loadSandboxCases('development', undefined, SANDBOX)
    if (c === undefined) throw new Error('no development case')
    const ended: Record<string, string> = {}
    const { outcome } = await realTrial(realSandbox(), c, async (clone, state) => {
      ended.asPosted = await startChecks(clone, state)
      ended.noPrincipal = await startChecks(clone, { ...state, ref: c.baseRevision })
      ended.noRecord = await startChecks(clone, { ...state, comments: [] })
      ended.changedTitle = await startChecks(clone, {
        ...state,
        issue: { ...state.issue, title: `${state.issue.title}, edited` }
      })
    })
    expect(outcome.ok).toBe(true)
    expect(ended.asPosted).toContain('PREPARED 1')
    expect(ended.noPrincipal).toContain('no Principal is configured')
    expect(ended.noRecord).toContain('cannot start a new run')
    expect(ended.changedTitle).toContain('cannot start a new run')
    expect(ended.changedTitle).not.toEqual(ended.noRecord)
  }, 300_000)
})

// ── Start-only mode ─────────────────────────────────────────────────────────

/**
 * A repository whose commit hook refuses while the command line's built file is
 * absent and logs one line when it passes, and whose command line has a build
 * script that writes that file. It has no lock file, so the install returns
 * without the network.
 */
function startRepository(): { bare: string; base: string } {
  const root = fixtureDir('whole-loop-start-sandbox')
  const source = join(root, 'source')
  sh(root, ['init', '-q', '-b', 'main', source])
  const files: Record<string, string> = {
    [TRIAL_CONFIG_FILE]: BASE_CONFIG,
    '.gitignore': 'dist/\n.worktrees/\n',
    'package.json': '{ "name": "fixture", "private": true, "workspaces": ["apps/*"] }\n',
    'apps/cli/package.json': `${JSON.stringify({
      name: '@attalabs/vinaya',
      bin: { vinaya: 'dist/index.js' },
      scripts: { build: 'mkdir -p dist && echo built > dist/index.js' }
    })}\n`,
    'apps/cli/src/lib/existing.ts': 'export const one = 1\n',
    '.githooks/pre-commit':
      '#!/bin/sh\ntest -f apps/cli/dist/index.js || { echo "the command line is not built" >&2; exit 1; }\necho pass >> "$(git rev-parse --git-common-dir)/hook.log"\n'
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(source, path)), { recursive: true })
    writeFileSync(join(source, path), content)
  }
  chmodSync(join(source, '.githooks/pre-commit'), 0o755)
  sh(source, ['add', '-A'])
  sh(source, ['commit', '-q', '-m', 'base'])
  const base = sh(source, ['rev-parse', 'HEAD'])
  const bare = join(root, 'sandbox.git')
  sh(root, ['clone', '-q', '--bare', source, bare])
  return { bare, base }
}

/**
 * How the local test's stand-in for the sandbox program behaves. The test may itself run inside a sandbox, so the
 * program is replaced: it refuses the two probes and runs everything else in a plain shell.
 */
type SandboxStandIn =
  | 'closed'
  | 'lets-a-read-through'
  | 'lets-a-request-through'
  | 'fails-after-connecting'
  | 'no-network'
  | 'cannot-start'
  | 'hook-open'

interface LocalStart {
  skipped: StartStepName | null
  standIn: SandboxStandIn
  /** The file standing for the real repository, and the folder holding it that a trial refuses. */
  realFile: string
  /** Where the stand-in writes each command it was asked to run. */
  calls: string
}

/** The child of the local test: the product's own steps, with the network steps and the sandbox program replaced. */
function startChildScript({ skipped, standIn, realFile, calls }: LocalStart): string {
  return `
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { resolveTrialPrograms } from ${JSON.stringify(Bun.resolveSync('@harness/kernel/isolation/trial', import.meta.dir))}
import { installProcess } from ${JSON.stringify(Bun.resolveSync('@harness/kernel/dev-process-socket/contract/install-process', import.meta.dir))}
import { vinayaProcessIntegration } from ${JSON.stringify(join(import.meta.dir, '../integration/process/process-integration'))}
import { runStartChild, startSteps } from ${JSON.stringify(join(import.meta.dir, 'whole-loop'))}

installProcess(vinayaProcessIntegration, ['log'])
const run = (args) => {
  const ran = spawnSync('git', args, { encoding: 'utf8' })
  if (ran.status !== 0) throw new Error(ran.stderr)
}
const network = {
  // The loop's readiness check also routes git at the tracked hooks.
  readiness: () => {
    run(['config', 'core.hooksPath', '.githooks'])
    return { ready: true, output: 'ready' }
  },
  push: ({ branch, commit }) => run(['push', '--quiet', '--no-verify', 'origin', commit + ':refs/heads/' + branch]),
  openPullRequest: () => 'a pull request',
  ciConclusion: () => 'green',
  closing: {
    trialStart: () => {
      const roots = [${JSON.stringify(dirname(realFile))}]
      const deniedRoots = { shell: roots, fileTools: ${standIn === 'hook-open' ? '[]' : 'roots'} }
      return { deniedRoots, programs: resolveTrialPrograms(process.env.PATH), path: process.env.PATH }
    },
    realFile: ${JSON.stringify(realFile)},
    unsandboxed: () => ({ status: ${standIn === 'no-network' ? 6 : 0}, output: '' }),
    sandboxed: ({ settingsPath, command, cwd, env }) => {
      const role = basename(dirname(settingsPath))
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
      appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ role, command, settings }) + '\\n')
      const standIn = ${JSON.stringify(standIn)}
      if (standIn === 'cannot-start') return { status: null, output: 'the sandbox program did not start' }
      if (command.includes(${JSON.stringify(realFile)})) {
        return { status: standIn === 'lets-a-read-through' ? 0 : 1, output: '' }
      }
      if (command.includes('https://github.com')) {
        const status = { 'lets-a-request-through': 0, 'fails-after-connecting': 60 }[standIn]
        return { status: status === undefined ? 56 : status, output: '' }
      }
      const inherited = Object.entries(env).filter(([name]) => !name.startsWith('VINAYA_'))
      const ran = spawnSync('bash', ['-c', command], {
        cwd,
        env: Object.fromEntries(inherited),
        encoding: 'utf8',
        timeout: 60_000,
        killSignal: 'SIGKILL'
      })
      return { status: ran.status, output: ran.stdout + ran.stderr }
    }
  }
}
await runStartChild(process.argv[2], startSteps(network).filter((step) => step.name !== ${JSON.stringify(skipped)}))
process.exit(0)
`
}

/** One command the stand-in was asked to run, with the settings file it was given. */
interface SandboxCall {
  role: string
  command: string
  settings: { network: { allowedDomains: string[] }; filesystem: { denyRead: string[] } }
}

async function localStartRun(skipped: StartStepName | null, standIn: SandboxStandIn = 'closed') {
  const { bare, base } = startRepository()
  const forge = new FakeForge(bare)
  const { deps, started } = harness()
  // A case that delivers no document: the fixture repository holds none of this repository's.
  const plain = (await loadSandboxCases('development', undefined, SANDBOX)).find((found) => {
    const rendered = renderCase(found)
    return rendered.ok && rendered.input.sources.length === 0 && !found.taskStatement.includes('://')
  })
  if (plain === undefined) throw new Error('no development case without a document')
  const c = {
    ...plain,
    baseRevision: base,
    authorizedScope: { in: ['apps/cli/src/lib'], excluded: [], protected: [] }
  } as NeutralCase
  const root = fixtureDir('whole-loop-start-child')
  const statePath = join(root, 'state.json')
  let hookLines: string[] = []
  const real = realpathSync(fixtureDir('whole-loop-real'))
  const realFile = join(real, 'package.json')
  writeFileSync(realFile, '{}\n')
  const callsPath = join(root, 'sandbox-calls.jsonl')
  writeFileSync(join(root, 'gh.mjs'), GH_STAND_IN)
  writeFileSync(join(root, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'gh.mjs')}" "$@"\n`)
  chmodSync(join(root, 'gh'), 0o755)
  writeFileSync(join(root, 'child.ts'), startChildScript({ skipped, standIn, realFile, calls: callsPath }))
  const seen: { worktreeBranch?: string; built?: boolean; parent?: string; main?: string; comments?: string[] } = {}
  Object.assign(deps, { forge, remoteUrl: () => bare, loadCases: async () => [c] })
  deps.runStartSteps = async (request) => {
    const found = forge.issues.get(request.issue)
    if (found === undefined) throw new Error('no trial Issue')
    const state: StandInState = {
      repo: SANDBOX,
      login: LOGIN,
      bare,
      ref: 'refs/heads/main',
      issue: { number: request.issue, title: found.title, body: found.body },
      comments: found.comments.map((comment) => ({ body: comment.body, author: LOGIN }))
    }
    writeFileSync(statePath, JSON.stringify(state))
    const reports = await spawnStartSteps(
      {
        ...request,
        env: {
          ...request.env,
          PATH: `${root}:${process.env.PATH}`,
          HOME: root,
          GH_STAND_IN_STATE: statePath,
          GITHUB_REPOSITORY: SANDBOX
        }
      },
      (file) => [join(root, 'child.ts'), file]
    )
    const worktree = join(request.cwd, '.worktrees', request.branch)
    seen.comments = (JSON.parse(readFileSync(statePath, 'utf8')) as StandInState).comments.map((x) => x.body)
    if (existsSync(worktree)) {
      seen.worktreeBranch = sh(worktree, ['rev-parse', '--abbrev-ref', 'HEAD'])
      seen.built = existsSync(join(worktree, 'apps/cli/dist/index.js'))
      seen.parent = sh(worktree, ['rev-parse', 'HEAD^'])
    }
    seen.main = sh(bare, ['rev-parse', 'refs/heads/main'])
    const hookLog = join(request.cwd, '.git', 'hook.log')
    if (existsSync(hookLog)) hookLines = readFileSync(hookLog, 'utf8').trim().split('\n')
    return reports
  }
  const outcome = await runWholeLoopStartOnly(options({ caseId: c.id, flow: 'v2', resultPath: undefined }), deps)
  const calls = existsSync(callsPath)
    ? readFileSync(callsPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as SandboxCall)
    : []
  return { outcome, seen, hookLines, started, calls, realFile }
}

/** The product's step list with every local step replaced, the two network steps kept over a fake network. */
function fakeStartRun(failing: StartStepName | null, conclusion: 'green' | 'red' | 'pending' = 'green') {
  const harnessed = harness()
  const { deps } = harnessed
  const workRoot = fixtureDir('whole-loop-trial')
  deps.workRoot = () => workRoot
  const calls: string[] = []
  let pushed: string | undefined
  const fail = (name: StartStepName) => {
    if (name === failing) throw new Error(`the ${name} step broke`)
  }
  const network: StartNetwork = {
    readiness: () => {
      calls.push('readiness')
      return { ready: failing !== 'readiness', output: 'the readiness step broke' }
    },
    push: ({ branch, commit }) => {
      calls.push('push')
      pushed = commit
      fail('push')
      sh(repository.bare, ['update-ref', `refs/heads/${branch}`, commit])
    },
    openPullRequest: ({ branch }) => {
      calls.push('pull-request')
      fail('pull-request')
      return `pull request ${harnessed.forge.openPullRequest(SANDBOX, branch, pushed ?? '', 'No agent.').number}`
    },
    ciConclusion: () => {
      calls.push('check')
      fail('check')
      return conclusion
    },
    closing: {
      trialStart: () => {
        throw new Error('the closing step is replaced here')
      },
      realFile: '',
      sandboxed: () => ({ status: null, output: 'the closing step is replaced here' }),
      unsandboxed: () => ({ status: null, output: 'the closing step is replaced here' })
    }
  }
  const steps: StartStep[] = startSteps(network).map((step) =>
    ['readiness', 'push', 'pull-request', 'check'].includes(step.name)
      ? step
      : {
          name: step.name,
          run: (context: StartContext) => {
            calls.push(step.name)
            fail(step.name)
            if (step.name === 'commit') context.commit = repository.base
            return `${step.name} done`
          }
        }
  )
  deps.runStartSteps = async (request) => {
    const reports: StartStepReport[] = []
    await runStartSteps(
      steps,
      { ...request, clone: request.cwd, worktree: join(request.cwd, '.worktrees', request.branch) },
      (report) => reports.push(report)
    )
    return reports
  }
  return { ...harnessed, calls, workRoot, pushed: () => pushed }
}

const startOptions = (overrides: Partial<WholeLoopOptions> = {}) =>
  options({ flow: 'v2', resultPath: undefined, ...overrides })

describe('a start-only run', () => {
  it("a start-only run goes through the product's own local steps", async () => {
    const { outcome, seen, hookLines, started } = await localStartRun(null)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.steps.filter((step) => !step.passed)).toEqual([])
    expect(outcome.steps.map((step) => step.step)).toEqual([...START_STEP_NAMES])
    expect(outcome.passed).toBe(true)
    expect(seen.comments?.some((body) => /^Brief hash: [0-9a-f]{64}/m.test(body))).toBe(true)
    expect(seen.worktreeBranch).toBe(`task/issue-${outcome.issue}`)
    expect(seen.built).toBe(true)
    expect(seen.parent).toBe(seen.main)
    expect(hookLines).toEqual(['pass'])
    expect(started).toEqual([])

    // With the build taken out, so that nothing builds before the commit, the hook's refusal is what is reported.
    const unbuilt = await localStartRun('build')
    if (!unbuilt.outcome.ok) throw new Error(unbuilt.outcome.refusal.detail)
    expect(unbuilt.outcome.passed).toBe(false)
    expect(unbuilt.outcome.steps.at(-1)).toMatchObject({
      step: 'commit',
      passed: false,
      message: expect.stringContaining('the command line is not built')
    })
    expect(unbuilt.hookLines).toEqual([])
  }, 120_000)

  it('a start-only run calls every step in order and starts no task run', async () => {
    const { deps, calls, started, pushed } = fakeStartRun(null)
    const outcome = await runWholeLoopStartOnly(startOptions(), deps)
    expect(outcome).toMatchObject({ ok: true, passed: true })
    expect(calls).toEqual([...START_STEP_NAMES])
    expect(pushed()).toBe(repository.base)
    expect(started).toEqual([])
  })

  it('a start-only run stops at the first failed step', async () => {
    for (const [index, name] of START_STEP_NAMES.entries()) {
      const { deps, forge, calls, logged, workRoot, started } = fakeStartRun(name)
      const outcome = await runWholeLoopStartOnly(startOptions(), deps)
      if (!outcome.ok) throw new Error(outcome.refusal.detail)
      expect(outcome.passed).toBe(false)
      expect(outcome.steps.at(-1)).toEqual({ step: name, passed: false, message: `the ${name} step broke` })
      expect(logged).toContain(`whole-loop start-only: ${name} failed: the ${name} step broke`)
      expect(calls).toEqual(START_STEP_NAMES.slice(0, index + 1))
      expect(forge.issues.get(outcome.issue)?.state).toBe('CLOSED')
      expect(readdirSync(workRoot)).toEqual([])
      expect(started).toEqual([])
    }
  })

  it('a start-only run waits for the trial check, and closes what it opened however it reads', async () => {
    for (const conclusion of ['green', 'red', 'pending'] as const) {
      const { deps, forge } = fakeStartRun(null, conclusion)
      const outcome = await runWholeLoopStartOnly(startOptions(), deps)
      if (!outcome.ok) throw new Error(outcome.refusal.detail)
      expect(outcome.passed).toBe(conclusion === 'green')
      const last = outcome.steps.at(-1)
      expect(last).toMatchObject({ step: 'check', passed: conclusion === 'green' })
      expect(last?.message).toContain(conclusion === 'pending' ? 'unfinished' : conclusion)
      expect(forge.pullRequests.map((pr) => pr.state)).toEqual(['CLOSED'])
      expect(forge.issues.get(outcome.issue)?.state).toBe('CLOSED')
      expect(forge.actions).toBe(false)
    }
  })

  it('a start-only run is never a trial', async () => {
    const { deps, logged, hiddenRuns } = fakeStartRun(null)
    const resultPath = join(fixtureDir('whole-loop-result'), 'result.json')
    const argv = [
      ...['--start-only', '--case', developmentCase.id, '--split', 'development', '--backend', 'engine'],
      ...['--flow', 'v2', '--adapter', 'claude-code', '--attempt', '1', '--sandbox', SANDBOX]
    ]
    expect(await wholeLoopCommand(argv, deps)).toBe(0)
    expect(hiddenRuns).toEqual([])
    expect(logged.at(-1)).toContain('no agent ran')

    const refused: Partial<WholeLoopOptions>[] = [
      { resultPath },
      { split: 'held-out', heldOutApproval: 'approved' },
      { flow: 'v1' }
    ]
    for (const overrides of refused) {
      const run = fakeStartRun(null)
      const outcome = await runWholeLoopStartOnly(startOptions(overrides), run.deps)
      expect(outcome).toMatchObject({ ok: false, refusal: { code: 'bad_option' } })
      expect(run.forge.writes).toEqual([])
      expect(run.calls).toEqual([])
    }
    expect(await wholeLoopCommand([...argv, '--result', resultPath], deps)).toBe(2)
    expect(existsSync(resultPath)).toBe(false)
  })
})

// ── The setup commit against real base commits' own tests ───────────────────

// A function, never a file-level root: these tests read installed packages and clones, no folder of this tree.
const repositoryRoot = () => resolve(import.meta.dir, '../../../..')
/** Longest one run of a base commit's tests or lint may take. */
const BASE_TESTS_BUDGET_MS = 120_000
const BASE_TEST_NAMES = ['log-entry-paths', 'ci-shards', 'own-workflow', 'no-log-forge-writes', 'log-destination']

async function runInCheckout(cwd: string, argv: string[]): Promise<{ status: number | null; output: string }> {
  const run = await spawnBudgetedAsync(
    argv,
    { cwd, env: { PATH: process.env.PATH ?? '', HOME: cwd, TMPDIR: tmpdir() } },
    BASE_TESTS_BUDGET_MS
  )
  return { status: run.status, output: `${run.stdout}${run.stderr}` }
}

describe('the setup commit keeps the base lint and workflow tests green', () => {
  it('the setup commit keeps the base lint, workflow and base Log destination test green on the oldest and newest development base', async () => {
    const bare = realSandbox()
    const cases = await loadSandboxCases('development', undefined, SANDBOX)
    const dated = cases.map((c) => {
      const found = spawnSync('git', ['-C', bare, 'show', '-s', '--format=%ct', `${c.baseRevision}^{commit}`], {
        encoding: 'utf8'
      })
      if (found.status !== 0) throw new Error(`the base commit ${c.baseRevision} of ${c.id} is missing`)
      return { base: c.baseRevision, at: Number(found.stdout.trim()) }
    })
    dated.sort((a, b) => a.at - b.at)
    const oldest = (dated[0] as { base: string }).base
    const newest = (dated.at(-1) as { base: string }).base

    for (const base of [oldest, newest]) {
      sh(bare, ['update-ref', 'refs/heads/main', base])
      const root = fixtureDir('whole-loop-base-tests')
      const clone = join(root, 'clone')
      sh(root, ['clone', '-q', '--single-branch', '--branch', 'main', '--no-tags', `file://${bare}`, clone])
      const { deps } = harness()
      deps.forge = new FakeForge(bare)
      const setup = addSetupCommit(deps, SANDBOX, clone, base)
      expect(sh(clone, ['diff', '--name-only', base, setup.commit, '--', '.github/workflows'])).toBe(
        TRIAL_WORKFLOW_FILE
      )
      linkDependencies(clone)

      const lint = await runInCheckout(clone, [
        process.execPath,
        join(repositoryRoot(), 'node_modules/@biomejs/biome/bin/biome'),
        'check',
        '--no-errors-on-unmatched',
        ...SETUP_FILES
      ])
      expect({ base, ...lint }).toMatchObject({ status: 0 })

      const tests = sh(clone, ['ls-files', 'apps/cli/tests'])
        .split('\n')
        .filter((file) => BASE_TEST_NAMES.some((name) => file.endsWith(`/${name}.test.ts`)))
        .map((file) => `./${file.slice('apps/cli/'.length)}`)
      expect(tests.length).toBeGreaterThanOrEqual(3)
      expect({ base, tests }).toMatchObject({
        tests: expect.arrayContaining([expect.stringMatching(/\/log-destination\.test\.ts$/)])
      })
      const run = () => runInCheckout(join(clone, 'apps/cli'), [process.execPath, 'test', '--timeout=60000', ...tests])
      const ran = await run()
      expect({ base, ...ran }).toMatchObject({ status: 0 })

      if (base === newest) {
        // The commands moved into the workflow file: the base's own inventory of workflow commands refuses them.
        const workflow = readFileSync(join(clone, TRIAL_WORKFLOW_FILE), 'utf8')
        writeFileSync(
          join(clone, TRIAL_WORKFLOW_FILE),
          `${workflow}      - name: Lint\n        run: bunx biome check .\n`
        )
        const moved = await run()
        expect(moved.status).not.toBe(0)
        expect(moved.output).toContain('unlisted entry path: workflow:whole-loop-trial.yml')
      }
    }
  }, 300_000)
})

/**
 * A child that pushes a setup commit with the production ports, then clones the
 * production address: it prints the clone's origin, or git's refusal.
 */
function addressChildScript(source: string, commit: string, clone: string): string {
  return `
import { spawnSync } from 'node:child_process'
import { productionWholeLoopPorts } from ${JSON.stringify(join(import.meta.dir, 'whole-loop'))}

const git = (args) => {
  const ran = spawnSync('git', args, { encoding: 'utf8' })
  if (ran.status !== 0) throw new Error(ran.stderr)
  return ran.stdout.trim()
}
const ports = productionWholeLoopPorts()
try {
  ports.forge.pushMain(${JSON.stringify(SANDBOX)}, ${JSON.stringify(source)}, ${JSON.stringify(commit)})
} catch (error) {
  console.log(error.message)
  process.exit(1)
}
git(['clone', '--quiet', '--', ports.remoteUrl(${JSON.stringify(SANDBOX)}), ${JSON.stringify(clone)}])
console.log(git(['-C', ${JSON.stringify(clone)}, 'config', '--local', '--get', 'remote.origin.url']))
`
}

/**
 * Runs that child with `config` as git's only settings beyond the
 * repository's own, so the GitHub host is mapped elsewhere and SSH always
 * fails. `hosted` is the folder of bare repositories standing in for the host.
 */
async function addressRun(config: Record<string, string>, env: Record<string, string> = {}) {
  const { bare } = sandboxRepository()
  const root = fixtureDir('whole-loop-address')
  const source = join(root, 'source')
  sh(root, ['clone', '-q', bare, source])
  writeFileSync(join(source, 'setup.txt'), 'setup\n')
  sh(source, ['add', '-A'])
  sh(source, ['commit', '-q', '-m', 'setup'])
  const commit = sh(source, ['rev-parse', 'HEAD'])
  const hosted = join(root, 'hosted')
  mkdirSync(dirname(join(hosted, SANDBOX)), { recursive: true })
  sh(root, ['clone', '-q', '--bare', bare, join(hosted, `${SANDBOX}.git`)])
  const clone = join(root, 'clone')
  writeFileSync(join(root, 'child.ts'), addressChildScript(source, commit, clone))
  const settings = Object.entries({ [`url.${hosted}/.insteadOf`]: 'https://github.com/', ...config })
  const run = await spawnBudgetedAsync([process.execPath, join(root, 'child.ts')], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      TMPDIR: tmpdir(),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_SSH_COMMAND: 'false',
      GIT_CONFIG_COUNT: String(settings.length),
      ...Object.fromEntries(
        settings.flatMap(([key, value], i) => [
          [`GIT_CONFIG_KEY_${i}`, key],
          [`GIT_CONFIG_VALUE_${i}`, value]
        ])
      ),
      ...env
    }
  })
  return { run, hosted: join(hosted, `${SANDBOX}.git`), source, clone, commit }
}

describe("the sandbox's address", () => {
  it('a trial reaches its sandbox over HTTPS', async () => {
    const { run, hosted, clone, commit } = await addressRun({})
    expect({ status: run.status, stderr: run.stderr }).toEqual({ status: 0, stderr: '' })
    expect(sh(hosted, ['rev-parse', 'refs/heads/main'])).toBe(commit)
    expect(sh(clone, ['rev-parse', 'HEAD'])).toBe(commit)
    expect(run.stdout.trim()).toBe(`https://github.com/${SANDBOX}.git`)
  })

  it('a missing login fails at once', async () => {
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response('login needed', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' } })
    })
    try {
      const prompts = fixtureDir('whole-loop-askpass')
      const asked = join(prompts, 'asked')
      writeFileSync(join(prompts, 'askpass'), `#!/bin/sh\necho asked >> "${asked}"\necho typed\n`)
      chmodSync(join(prompts, 'askpass'), 0o755)
      // The longer prefix wins over the folder mapping, so the host is the refusing server.
      const { run, source } = await addressRun(
        {
          [`url.http://127.0.0.1:${server.port}/${SANDBOX}.insteadOf`]: `https://github.com/${SANDBOX}`,
          'credential.helper': ''
        },
        { GIT_ASKPASS: join(prompts, 'askpass') }
      )
      expect(run.status).toBe(1)
      expect(run.stdout).toContain('could not read Username')
      expect(run.stdout).toContain('terminal prompts disabled')
      expect(existsSync(asked)).toBe(false)
      const settings = readFileSync(join(source, '.git/config'), 'utf8')
      expect(settings).not.toContain('credential')
      expect(settings).not.toContain('@')
    } finally {
      server.stop(true)
    }
  })
})

// ── The base commit's check, a finished run and what a trial leaves open ─────

/** A claim that holds while `existing.ts` still exports `one`. Built in two parts so no check reads it here. */
const CLAIM = `// VINAYA:${'CLAIM'}: apps/cli/src/lib/existing.ts contains:export const one`

/** A one-commit sandbox whose base holds the claim, over a file that `keeps` it true or not. */
function claimSandbox(input: { keeps: boolean; unreadable?: boolean }) {
  const root = fixtureDir('whole-loop-claim')
  const source = join(root, 'source')
  mkdirSync(join(source, 'apps/cli/src/lib'), { recursive: true })
  sh(root, ['init', '-q', '-b', 'main', source])
  writeFileSync(join(source, 'apps/cli/src/lib/existing.ts'), `export const ${input.keeps ? 'one' : 'two'} = 1\n`)
  writeFileSync(join(source, 'apps/cli/src/lib/claim.ts'), `${CLAIM}\nexport {}\n`)
  writeFileSync(join(source, TRIAL_CONFIG_FILE), '{\n  "runner": "vinaya-engine",\n  "checks": {}\n}\n')
  // A tracked "document" that is a folder: the check cannot read it, and crashes.
  if (input.unreadable) symlinkSync('cli', join(source, 'apps/broken.md'))
  sh(source, ['add', '-A'])
  sh(source, ['commit', '-q', '-m', 'base'])
  const bare = join(root, 'sandbox.git')
  sh(root, ['clone', '-q', '--bare', source, bare])
  return { bare, base: sh(source, ['rev-parse', 'HEAD']) }
}

function claimHarness(input: Parameters<typeof claimSandbox>[0]) {
  const { bare, base } = claimSandbox(input)
  const harnessed = harness()
  const forge = new FakeForge(bare)
  const c = { ...developmentCase, baseRevision: base } as NeutralCase
  Object.assign(harnessed.deps, {
    forge,
    remoteUrl: () => `file://${bare}`,
    loadCases: async () => [c],
    startTaskRun: fakeTaskRun(forge, 'passing', 'v1', harnessed.started)
  })
  return { ...harnessed, forge, bare, base }
}

describe('a base that fails the check is refused', () => {
  it('a base that fails the check is refused, in a trial and in the start-only mode, with no write', async () => {
    for (const run of [
      (deps: WholeLoopPorts) => runWholeLoopTrial(options(), deps),
      (deps: WholeLoopPorts) => runWholeLoopStartOnly(startOptions(), deps)
    ]) {
      const { deps, forge, started } = claimHarness({ keeps: false })
      const outcome = await run(deps)
      expect(outcome).toMatchObject({ ok: false, refusal: { code: 'base_fails_check' } })
      if (outcome.ok) return
      expect(outcome.refusal.detail).toContain('doc-claims: ')
      expect(outcome.refusal.detail).toContain('apps/cli/src/lib/existing.ts')
      expect(forge.writes).toEqual([])
      expect(started).toEqual([])
    }
  })

  it('a base that fails the check is refused by a held-out case id and the code alone', async () => {
    const { deps, forge } = claimHarness({ keeps: false })
    const outcome = await runWholeLoopTrial(options({ split: 'held-out', heldOutApproval: 'approved' }), deps)
    expect(outcome).toEqual({
      ok: false,
      refusal: { code: 'base_fails_check', detail: `case ${developmentCase.id}: base_fails_check` }
    })
    expect(forge.writes).toEqual([])
  })

  it('a base that fails the check is refused when the check crashes', async () => {
    const { deps, forge } = claimHarness({ keeps: true, unreadable: true })
    const outcome = await runWholeLoopTrial(options(), deps)
    expect(outcome).toMatchObject({
      ok: false,
      refusal: { code: 'base_fails_check', detail: expect.stringContaining('ended without a pass') }
    })
    expect(forge.writes).toEqual([])
  })

  it('a base that fails the check is refused, and a sound base starts', async () => {
    const { deps, started } = claimHarness({ keeps: true })
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    expect(started).toHaveLength(1)
  })
})

describe('a base that fails the check is refused in the trial clone when no scratch checkout can be made', () => {
  /** The first read of the sandbox's address is the scratch checkout's, which this makes fail. */
  function withoutScratchCheckout(keeps: boolean) {
    const harnessed = claimHarness({ keeps })
    let reads = 0
    harnessed.deps.remoteUrl = () => (reads++ === 0 ? `file://${harnessed.bare}.absent` : `file://${harnessed.bare}`)
    return harnessed
  }

  for (const split of ['development', 'held-out'] as const) {
    it(`a base that fails the check is refused in the clone before the setup commit: ${split}`, async () => {
      const { deps, forge, started } = withoutScratchCheckout(false)
      const overrides = split === 'held-out' ? { split, heldOutApproval: 'approved' } : {}
      const outcome = await runWholeLoopTrial(options(overrides), deps)
      expect(outcome).toMatchObject({ ok: false, refusal: { code: 'base_fails_check' } })
      if (outcome.ok) return
      const redacted = `case ${developmentCase.id}: base_fails_check`
      if (split === 'held-out') expect(outcome.refusal.detail).toBe(redacted)
      else expect(outcome.refusal.detail).toContain('apps/cli/src/lib/existing.ts')
      // `main` has moved; no setup commit, Issue or run follows.
      expect(forge.ops).toEqual(['actions-off', 'move-main', 'actions-off'])
      expect(started).toEqual([])
    })
  }

  it('a base that fails the check is refused in the clone, and a sound one starts there', async () => {
    const { deps, started } = withoutScratchCheckout(true)
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    expect(started).toHaveLength(1)
  })
})

describe('the setup commit switches no check off', () => {
  it('the setup commit switches no check off, and a change that makes a claim stale still fails', () => {
    const { deps, bare, base } = claimHarness({ keeps: true })
    const root = fixtureDir('whole-loop-checks')
    const clone = join(root, 'clone')
    sh(root, ['clone', '-q', '--single-branch', '--branch', 'main', '--no-tags', `file://${bare}`, clone])
    const checks = (commit: string) =>
      (JSON.parse(sh(clone, ['show', `${commit}:${TRIAL_CONFIG_FILE}`])) as { checks?: unknown }).checks
    const setup = addSetupCommit(deps, SANDBOX, clone, base)
    expect(checks(setup.commit)).toEqual(checks(base))
    expect(checks(setup.commit)).toEqual({})
    expect(docClaimsFailure(clone)).toBeNull()
    writeFileSync(join(clone, 'apps/cli/src/lib/existing.ts'), 'export const two = 2\n')
    expect(docClaimsFailure(clone)).toContain('doc-claims: ')
  })
})

/** A clock the runner's waits move, so a deadline is reached by polling alone. */
function steppedClock(deps: WholeLoopPorts) {
  let now = 0
  deps.now = () => now
  deps.sleep = async (ms) => {
    now += ms
  }
}

describe('a finished run is ended', () => {
  async function waitingRun(flow: 'v1' | 'v2', shape: WaitingRun) {
    const { forge, deps, started } = harness({ flow })
    steppedClock(deps)
    const start = fakeTaskRun(forge, shape, flow, started)
    let stops = 0
    deps.startTaskRun = (request) => {
      const handle = start(request)
      return {
        exited: handle.exited,
        stop: () => {
          stops++
          return handle.stop()
        }
      }
    }
    const outcome = await runWholeLoopTrial(options({ flow, runTimeoutMs: 1_000 }), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(stops).toBe(1)
    return outcome.result
  }

  for (const [flow, shape] of [
    ['v1', { published: 'head', stage: null }],
    ['v1', { published: 'short-head', stage: null }],
    ['v2', { published: 'head', stage: 'waiting_merge' }],
    ['v2', { published: 'short-head', stage: 'waiting_merge' }]
  ] as const) {
    it(`a finished run is ended and graded: ${flow}, ${shape.published}`, async () => {
      const result = await waitingRun(flow, shape)
      expect(result.end).toEqual({ kind: 'ready-for-merge' })
      expect(result.passed).toBe(true)
      // Two reads, five milliseconds apart.
      expect(result.wallTimeMs).toBe(10)
    })
  }

  for (const [name, shape] of [
    ['has published but still reads its checks', { published: 'head', stage: 'required_ci' }],
    ['is at the waiting stage with no publication', { published: 'none', stage: 'waiting_merge' }],
    ['has a publication naming an older head', { published: 'older-head', stage: 'waiting_merge' }]
  ] as const) {
    it(`a finished run is ended, but not one that ${name}`, async () => {
      expect((await waitingRun('v2', shape)).end).toEqual({ kind: 'timed-out' })
    })
  }
})

describe('nothing stays open in the sandbox', () => {
  /** A task run that opens an Issue of its own, then runs as `start` does. */
  function opensIssue(forge: FakeForge, start: WholeLoopPorts['startTaskRun']): WholeLoopPorts['startTaskRun'] {
    return (request) => {
      forge.createIssue(SANDBOX, 'Findings set aside', 'One finding.')
      return start(request)
    }
  }
  const nothing = { issues: [], pullRequests: [] }

  for (const shape of ['passing', 'stopped'] as const) {
    it(`nothing stays open in the sandbox after a ${shape} run, and a second trial starts`, async () => {
      const { forge, deps } = harness({ shape })
      deps.startTaskRun = opensIssue(forge, deps.startTaskRun)
      expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
      expect(forge.openItems()).toEqual(nothing)
      for (const ref of sh(repository.bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/task']).split('\n')) {
        if (ref !== '') sh(repository.bare, ['update-ref', '-d', ref])
      }
      expect((await runWholeLoopTrial(options({ attempt: 2 }), deps)).ok).toBe(true)
    })
  }

  it('nothing stays open in the sandbox after a run that throws', async () => {
    const { forge, deps } = harness()
    deps.startTaskRun = opensIssue(forge, () => {
      throw new Error('the task run broke')
    })
    await expect(runWholeLoopTrial(options(), deps)).rejects.toThrow('the task run broke')
    expect(forge.openItems()).toEqual(nothing)
    expect(forge.actions).toBe(false)
  })

  it('nothing stays open in the sandbox after a start-only run', async () => {
    const { forge, deps } = fakeStartRun(null)
    const steps = deps.runStartSteps
    deps.runStartSteps = (request) => {
      forge.createIssue(SANDBOX, 'Findings set aside', 'One finding.')
      return steps(request)
    }
    expect(await runWholeLoopStartOnly(startOptions(), deps)).toMatchObject({ ok: true, passed: true })
    expect(forge.openItems()).toEqual(nothing)
  })

  it('nothing stays open in the sandbox: a failed list read is logged and Actions is still switched off', async () => {
    const { forge, deps, logged } = harness()
    forge.openItems = () => {
      if (forge.ops.includes('create-issue')) throw new Error('the list broke')
      return { issues: [], pullRequests: [] }
    }
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    expect(logged.some((line) => line.includes('the list broke'))).toBe(true)
    expect(forge.actions).toBe(false)
  })

  it('nothing stays open in the sandbox: a close that fails is logged and the trial still ends', async () => {
    const { forge, deps, logged } = harness()
    const start = deps.startTaskRun
    let opened: number | undefined
    deps.startTaskRun = (request) => {
      opened = forge.createIssue(SANDBOX, 'Findings set aside', 'One finding.')
      return start(request)
    }
    const close = forge.closeIssue.bind(forge)
    forge.closeIssue = (repo, issue) => {
      if (issue === opened) throw new Error('rate limited')
      close(repo, issue)
    }
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(logged).toContain(`whole-loop: closing Issue ${opened} failed: rate limited`)
    expect(forge.openItems()).toEqual({ issues: [opened as number], pullRequests: [] })
    expect(forge.issues.get(outcome.result.sandbox.issue)?.state).toBe('CLOSED')
    expect(forge.actions).toBe(false)
  })

  it("nothing stays open in the sandbox: a failed close never hides the run's own error", async () => {
    const { forge, deps } = harness()
    forge.closeIssue = () => {
      throw new Error('rate limited')
    }
    deps.startTaskRun = () => {
      throw new Error('the task run broke')
    }
    await expect(runWholeLoopTrial(options(), deps)).rejects.toThrow('the task run broke')
    expect(forge.actions).toBe(false)
  })

  it("nothing stays open in the sandbox unreported: the real forge's closes throw when `gh` fails", async () => {
    const root = fixtureDir('whole-loop-close')
    writeFileSync(join(root, 'gh'), '#!/bin/sh\necho "connection reset" >&2\nexit 1\n')
    chmodSync(join(root, 'gh'), 0o755)
    writeFileSync(
      join(root, 'close.ts'),
      `import { GH_FORGE } from ${JSON.stringify(join(import.meta.dir, 'whole-loop'))}
for (const close of [GH_FORGE.closeIssue, GH_FORGE.closePullRequest]) {
  try {
    await close('${SANDBOX}', 1)
    console.log('silent')
  } catch (error) {
    console.log(error.message.split('\\n')[0])
  }
}
`
    )
    const run = await spawnBudgetedAsync(
      [process.execPath, join(root, 'close.ts')],
      { cwd: root, env: { PATH: `${root}:${process.env.PATH}`, HOME: root, TMPDIR: tmpdir() } },
      30_000
    )
    const [issueClose, pullRequestClose, ...rest] = run.stdout.trim().split('\n')
    expect(issueClose).toStartWith('closing Issue 1 failed: getTask: ')
    expect(pullRequestClose).toBe('gh pr close failed: connection reset')
    expect(rest).toEqual([])
  }, 60_000)

  it('nothing stays open in the sandbox, and no other repository is ever closed in', async () => {
    for (const [repo, visibility, message] of [
      ['atta-labs/vinaya', 'PRIVATE', 'never writes to'],
      ['example-owner/another-private', 'PRIVATE', 'not the sandbox'],
      [SANDBOX, 'PUBLIC', 'not a private repository']
    ] as const) {
      const { forge, deps } = harness()
      forge.visibility = visibility
      forge.open = { issues: [7], pullRequests: [8] }
      await expect(closeSandboxItems(deps, repo)).rejects.toThrow(message)
      expect(forge.writes).toEqual([])
    }
  })
})

// ── Titles, held pauses, the frozen brief and the trial folder ──────────────

describe('the title rule', () => {
  it("a trial title passes the product's title rule, and so does the start-only pull request title", async () => {
    const { forge, deps } = harness()
    const outcome = await runWholeLoopTrial(options({ attempt: 3 }), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    const issueTitle = forge.issues.get(outcome.result.sandbox.issue)?.title ?? ''
    expect(issueTitle).toBe(`Test(evals): Whole-loop trial ${developmentCase.id} attempt 3`)
    openStartPullRequest(deps, SANDBOX, 'task/issue-7', 7)
    expect(forge.pullRequestTitles).toEqual(['Test(evals): Whole-loop start-only run for Issue 7'])
    for (const title of [issueTitle, ...forge.pullRequestTitles]) {
      expect(checkForgeTitle(title)).toEqual({ status: 'pass', errors: [] })
    }
  })
})

describe('a held pause', () => {
  /** A run that stays up, holding the pause record the product writes in its runtime directory. */
  async function pausedRun(record: Pick<PauseState, 'reason' | 'detail' | 'infrastructureRetries'>) {
    const { forge, deps, started } = harness()
    steppedClock(deps)
    const start = fakeTaskRun(forge, { published: 'none', stage: null }, 'v1', started)
    let stops = 0
    deps.startTaskRun = (request) => {
      const handle = start(request)
      const issue = Number(request.argv[request.argv.indexOf('--issue') + 1])
      writePauseState(request.env.VINAYA_RUNTIME_DIR as string, {
        task: issue,
        round: 1,
        head: repository.base,
        branch: `task/issue-${issue}`,
        prNumber: null,
        pausedAt: new Date(0).toISOString(),
        ...record
      })
      return {
        exited: handle.exited,
        stop: () => {
          stops++
          return handle.stop()
        }
      }
    }
    const outcome = await runWholeLoopTrial(options({ runTimeoutMs: 1_000 }), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(stops).toBe(1)
    return outcome.result
  }

  const spent = MAX_INFRASTRUCTURE_RETRIES

  for (const reason of ['infrastructure', 'stale_driver'] as const) {
    it(`a pause with no retry left ends the trial: ${reason}`, async () => {
      const result = await pausedRun({ reason, detail: 'the step failed', infrastructureRetries: spent })
      expect(result.end).toEqual({ kind: 'paused', reason })
      // The first read, long before the time limit.
      expect(result.wallTimeMs).toBe(5)
    })
  }

  for (const [name, detail, retries] of [
    ['a retry left', 'the step failed', spent - 1],
    ['a rate limit', 'GitHub rate limit: the hourly budget is spent', spent],
    ['a usage limit', "Usage limit: claude's usage limit was reached", spent],
    ['an outage', 'GitHub did not answer: HTTP 502', spent]
  ] as const) {
    it(`a pause with no retry left ends the trial, but not one with ${name}`, async () => {
      const result = await pausedRun({ reason: 'infrastructure', detail, infrastructureRetries: retries })
      expect(result.end).toEqual({ kind: 'timed-out' })
    })
  }
})

describe('the frozen brief', () => {
  async function reviewBound(freeze: FreezeBrief) {
    const { forge, deps, started } = harness()
    deps.startTaskRun = fakeTaskRun(forge, 'passing', 'v1', started, freeze)
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    return outcome.result.verdicts['generic-review-bound'].verdict
  }

  it("a review is bound to the brief the product froze: the product's hash passes", async () => {
    expect(await reviewBound(freezeAsTheProductDoes)).toBe('pass')
  })

  const others: [string, FreezeBrief][] = [
    [
      'the posted `Brief hash:` line',
      (forge, repo, issue) => {
        const body = briefComment(issue.body)
        forge.comment(repo, issue, body)
        expect(briefHash(issue.body)).not.toBe(carriedHash(body))
        return briefHash(issue.body)
      }
    ],
    [
      "an older brief's hash",
      (forge, repo, issue) => {
        const older = freezeAsTheProductDoes(forge, repo, issue)
        forge.comment(repo, issue, briefComment(`${issue.body}\nSuperseding.`).replace(':brief:v1', ':brief:v2'))
        return older
      }
    ],
    [
      'the hash of a brief another login posted',
      (forge, repo, issue) => {
        freezeAsTheProductDoes(forge, repo, issue)
        const body = briefComment('Another brief.').replace(':brief:v1', ':brief:v2')
        issue.comments.push({ body, url: 'https://forge.example/other', author: { login: 'someone-else' } })
        return carriedHash(body)
      }
    ],
    [
      'a made-up hash',
      (forge, repo, issue) => {
        freezeAsTheProductDoes(forge, repo, issue)
        return 'b'.repeat(64)
      }
    ]
  ]
  for (const [name, freeze] of others) {
    it(`a review is bound to the brief the product froze: ${name} fails`, async () => {
      expect(await reviewBound(freeze)).toBe('fail')
    })
  }
})

describe('the trial folder', () => {
  const mode = (path: string) => statSync(path).mode & 0o777

  /** A read-only folder outside every trial, holding one file. */
  function outsideFolder(): string {
    const folder = join(fixtureDir('whole-loop-outside'), 'kept')
    mkdirSync(folder)
    writeFileSync(join(folder, 'file.txt'), 'kept\n')
    chmodSync(folder, 0o500)
    return folder
  }

  /** Read-only folders, nested, with a link to `outside`, as a run leaves them in its trial folder. */
  function leaveReadOnly(trialRoot: string, outside: string) {
    const candidate = join(trialRoot, 'runtime', 'candidate')
    mkdirSync(join(candidate, 'nested'), { recursive: true })
    writeFileSync(join(candidate, 'nested', 'file.ts'), 'export {}\n')
    symlinkSync(outside, join(candidate, 'link'))
    chmodSync(join(candidate, 'nested'), 0o555)
    chmodSync(candidate, 0o555)
  }

  function expectUntouched(outside: string) {
    expect(mode(outside)).toBe(0o500)
    expect(readdirSync(outside)).toEqual(['file.txt'])
    chmodSync(outside, 0o700)
  }

  it('the trial folder is removed after a passing run with read-only folders in it', async () => {
    const { deps, logged } = harness()
    const workRoot = fixtureDir('whole-loop-trial')
    deps.workRoot = () => workRoot
    const outside = outsideFolder()
    const start = deps.startTaskRun
    deps.startTaskRun = (request) => {
      leaveReadOnly(dirname(request.cwd), outside)
      return start(request)
    }
    expect((await runWholeLoopTrial(options(), deps)).ok).toBe(true)
    expect(readdirSync(workRoot)).toEqual([])
    expect(logged.filter((line) => line.includes('removing the trial folder'))).toEqual([])
    expectUntouched(outside)
  })

  it('the trial folder is removed after a refusal with read-only folders in it', async () => {
    const { forge, deps } = harness()
    const workRoot = fixtureDir('whole-loop-trial')
    deps.workRoot = () => workRoot
    const outside = outsideFolder()
    forge.pushMain = (_repo, clone) => leaveReadOnly(dirname(clone), outside)
    const outcome = await runWholeLoopTrial(options(), deps)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: 'bad_setup_commit' } })
    expect(readdirSync(workRoot)).toEqual([])
    expectUntouched(outside)
  })

  it('the trial folder is removed or else logged with its path, and the result stays', async () => {
    const { deps, logged } = harness()
    const workRoot = fixtureDir('whole-loop-trial')
    deps.workRoot = () => workRoot
    const start = deps.startTaskRun
    let trialRoot = ''
    deps.startTaskRun = (request) => {
      trialRoot = dirname(request.cwd)
      // Nothing can leave a read-only work root, which is outside the trial folder and stays as it is.
      chmodSync(workRoot, 0o500)
      return start(request)
    }
    try {
      const outcome = await runWholeLoopTrial(options(), deps)
      expect(outcome).toMatchObject({ ok: true, result: { passed: true } })
      expect(logged.some((line) => line.includes(`removing the trial folder ${trialRoot} failed: `))).toBe(true)
      expect(mode(workRoot)).toBe(0o500)
    } finally {
      chmodSync(workRoot, 0o700)
    }
  })
})

// ── Agents closed off ───────────────────────────────────────────────────────

describe("a trial's agents run closed off", () => {
  it("a trial's agents run closed off: the run is asked for it and the result says so", async () => {
    const { deps, started } = harness()
    const outcome = await runWholeLoopTrial(options(), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(started.map((run) => run.env[TRIAL_SETTING_ENV])).toEqual([TRIAL_SETTING_VALUE])
    expect(outcome.result.agentsClosedOff).toBe(true)
  })

  it("a trial's agents run closed off: a start-only run is asked for it too", async () => {
    const { deps } = fakeStartRun(null)
    const run = deps.runStartSteps
    const asked: (string | undefined)[] = []
    deps.runStartSteps = (request) => {
      asked.push(request.env[TRIAL_SETTING_ENV])
      return run(request)
    }
    expect(await runWholeLoopStartOnly(startOptions(), deps)).toMatchObject({ ok: true, passed: true })
    expect(asked).toEqual([TRIAL_SETTING_VALUE])
  })

  it("a trial's agents run closed off: neither the environment nor an option takes it away", async () => {
    for (const value of ['0', '', undefined]) {
      const env = taskRunEnvironment({ [TRIAL_SETTING_ENV]: value }, SANDBOX, '/runtime')
      expect(env[TRIAL_SETTING_ENV]).toBe(TRIAL_SETTING_VALUE)
    }
    const { deps, started } = harness()
    const argv = [
      ...['--case', developmentCase.id, '--split', 'development', '--backend', 'engine', '--flow', 'v1'],
      ...['--adapter', 'claude-code', '--attempt', '1', '--sandbox', SANDBOX],
      ...['--result', join(fixtureDir('whole-loop-result'), 'result.json'), '--open', '--no-trial']
    ]
    await wholeLoopCommand(argv, deps)
    expect(started.map((run) => run.env[TRIAL_SETTING_ENV])).toEqual([TRIAL_SETTING_VALUE])
  }, 60_000)
})

describe('a trial that cannot be closed off is refused', () => {
  const address = 'https://example.com/guide'

  /** The development case, listing a web address among its documents. */
  async function withWebDocument(): Promise<NeutralCase> {
    const listed = (await loadSandboxCases('development', undefined, SANDBOX)).flatMap((c) => c.deliveredDocuments)[0]
    if (listed === undefined) throw new Error('no development case with a document')
    return { ...developmentCase, deliveredDocuments: [{ ...listed, id: address }] }
  }

  it('a trial that cannot be closed off is refused: Codex, with no write, in both modes', async () => {
    for (const start of [runWholeLoopTrial, runWholeLoopStartOnly]) {
      const { forge, deps, started } = harness()
      const given = options({
        adapter: 'codex',
        flow: 'v2',
        ...(start === runWholeLoopStartOnly ? { resultPath: undefined } : {})
      })
      expect(await start(given, deps)).toMatchObject({ ok: false, refusal: { code: 'adapter_cannot_close' } })
      expect(forge.writes).toEqual([])
      expect(started).toEqual([])
    }
    expect(WHOLE_LOOP_ADAPTERS).toEqual(['claude-code'])
    expect([...STEP_ONE_ADAPTERS]).toEqual(['claude-code', 'codex'])
  })

  it('a trial that cannot be closed off is refused: a case listing a web address, with no write', async () => {
    const c = await withWebDocument()
    const { forge, deps, started } = harness({ loadCases: async () => [c] })
    const outcome = await runWholeLoopTrial(options(), deps)
    expect(outcome).toMatchObject({
      ok: false,
      refusal: { code: 'web_document', detail: expect.stringContaining(address) }
    })
    expect(forge.writes).toEqual([])
    expect(started).toEqual([])
  })

  it('a trial that cannot be closed off is refused: a held-out case shows its id and the code alone', async () => {
    const c = await withWebDocument()
    const { forge, deps } = harness({ loadCases: async () => [c] })
    const outcome = await runWholeLoopTrial(options({ split: 'held-out', heldOutApproval: 'approved' }), deps)
    expect(outcome).toEqual({ ok: false, refusal: { code: 'web_document', detail: `case ${c.id}: web_document` } })
    expect(forge.writes).toEqual([])
  })
})

describe('the start-only mode proves the closing', () => {
  const REAL_READ = 'a read of the real repository'

  it('the start-only mode proves the closing: it probes every role and commits inside the Developer', async () => {
    const { outcome, calls, realFile, hookLines } = await localStartRun(null)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.steps.filter((step) => !step.passed)).toEqual([])
    for (const role of CLOSED_ROLES) {
      const commands = calls.filter((call) => call.role === role).map((call) => call.command)
      expect(commands.some((command) => command.includes(`cat -- '${realFile}'`))).toBe(true)
      expect(commands.some((command) => command.includes('https://github.com'))).toBe(true)
      for (const { settings } of calls.filter((call) => call.role === role)) {
        expect(settings.network.allowedDomains).toEqual([])
        expect(settings.filesystem.denyRead).toContain(dirname(realFile))
      }
    }
    expect(calls.filter((call) => call.command.includes('git commit')).map((call) => call.role)).toEqual(['developer'])
    expect(hookLines).toEqual(['pass'])
  }, 120_000)

  const failures: [string, SandboxStandIn, string][] = [
    ['a read is let through', 'lets-a-read-through', `${REAL_READ} was not refused`],
    ['a request is let through', 'lets-a-request-through', 'a request to github.com was not refused'],
    ['the sandbox program cannot start', 'cannot-start', 'the proof cannot run'],
    ['a request fails after connecting', 'fails-after-connecting', 'does not show it was refused'],
    ['the machine has no network', 'no-network', 'fails with no sandbox too'],
    ["the file tools' hook lets a read through", 'hook-open', "was not refused by the developer's hook"]
  ]
  for (const [name, standIn, message] of failures) {
    it(`the start-only mode proves the closing: it fails when ${name}`, async () => {
      const { outcome, calls } = await localStartRun(null, standIn)
      if (!outcome.ok) throw new Error(outcome.refusal.detail)
      expect(outcome.passed).toBe(false)
      expect(outcome.steps.at(-1)).toMatchObject({
        step: 'closed-off',
        passed: false,
        message: expect.stringContaining(message)
      })
      expect(calls.filter((call) => call.command.includes('git commit'))).toEqual([])
    }, 120_000)
  }

  it('the start-only mode proves the closing: it fails when the commit fails', async () => {
    const { outcome } = await localStartRun('build')
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.passed).toBe(false)
    expect(outcome.steps.at(-1)).toMatchObject({
      step: 'commit',
      passed: false,
      message: expect.stringContaining("the commit inside the Developer's sandbox failed")
    })
  }, 120_000)

  it('the start-only mode proves the closing: with the sandbox program the conformance suite pins', () => {
    expect(SANDBOX_RUNTIME_PACKAGE).toBe(CONFORMANCE_SANDBOX_PACKAGE)
    expect(sandboxProgramArgv('/s.json', 'true')).toEqual([
      'x',
      CONFORMANCE_SANDBOX_PACKAGE,
      '--settings',
      '/s.json',
      '-c',
      'true'
    ])
  })
})

// ── What ran, what is left behind and how it ended ──────────────────────────

const readResult = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>

/** One graded trial over the fake forge, with what `arrange` changes. */
async function gradedTrial(
  arrange: (deps: WholeLoopPorts) => void = () => {},
  overrides: Partial<WholeLoopOptions> = {},
  shape: RunShape = 'passing'
) {
  const { deps } = harness({ shape })
  arrange(deps)
  const opts = options(overrides)
  const outcome = await runWholeLoopTrial(opts, deps)
  if (!outcome.ok) throw new Error(outcome.refusal.detail)
  expect(readResult(opts.resultPath as string)).toEqual({ ...outcome.result })
  return outcome.result
}

/** A checkout read that answers with each state in turn, then with the last. */
function checkoutStates(...states: CheckoutState[]) {
  return (deps: WholeLoopPorts) => {
    let reads = 0
    deps.checkout = () => states[Math.min(reads++, states.length - 1)] as CheckoutState
  }
}

describe('a trial says what ran it', () => {
  const clean = { commit: CHECKOUT_COMMIT, uncommitted: false }

  it('names the model, the commit and the start time', async () => {
    const at = Date.UTC(2026, 0, 2, 3, 4, 5)
    const result = await gradedTrial(
      (deps) => {
        deps.now = () => at
      },
      { model: 'some-model-1' }
    )
    expect(result).toMatchObject({
      schemaVersion: 2,
      model: 'some-model-1',
      checkout: { commit: CHECKOUT_COMMIT, changed: false },
      startedAt: '2026-01-02T03:04:05.000Z'
    })
  })

  it('names a checkout with uncommitted files, or whose commit moved, as changed', async () => {
    const dirty = { ...clean, uncommitted: true }
    const moved = { ...clean, commit: 'd'.repeat(40) }
    for (const states of [[dirty], [clean, dirty], [clean, moved]]) {
      const result = await gradedTrial(checkoutStates(...states))
      expect(result.checkout).toEqual({ commit: CHECKOUT_COMMIT, changed: true })
    }
    const unread = await gradedTrial(checkoutStates({ commit: null, uncommitted: null }))
    expect(unread.checkout).toEqual({ commit: null, changed: null })
  })

  it('names no model when none was given', async () => {
    expect((await gradedTrial()).model).toBeNull()
  })

  it('does not count its own result file inside the checkout as a change', async () => {
    const root = fixtureDir('whole-loop-checkout')
    sh(root, ['init', '-q', '-b', 'main'])
    sh(root, ['commit', '-q', '--allow-empty', '-m', 'one'])
    const resultPath = join(root, 'results', 'result.json')
    const read = (deps: WholeLoopPorts) => {
      deps.checkout = (path) => readCheckout(root, path)
    }
    // The second trial starts with the first one's result file in place.
    for (const attempt of [1, 2]) {
      const result = await gradedTrial(read, { resultPath, attempt })
      expect(result.checkout.changed).toBe(false)
    }
    writeFileSync(`${resultPath}.123.tmp`, '{}\n')
    expect(readCheckout(root, resultPath).uncommitted).toBe(false)
    writeFileSync(join(root, 'results', 'other.json'), '{}\n')
    expect(readCheckout(root, resultPath).uncommitted).toBe(true)
  })

  it('reads a real checkout: clean, changed, and no commit where there is none', () => {
    const root = fixtureDir('whole-loop-checkout')
    const resultPath = join(fixtureDir('whole-loop-result'), 'result.json')
    sh(root, ['init', '-q', '-b', 'main'])
    expect(readCheckout(root, resultPath).commit).toBeNull()
    writeFileSync(join(root, 'file.txt'), 'one\n')
    sh(root, ['add', '-A'])
    sh(root, ['commit', '-q', '-m', 'one'])
    const commit = sh(root, ['rev-parse', 'HEAD'])
    expect(readCheckout(root, resultPath)).toEqual({ commit, uncommitted: false })
    writeFileSync(join(root, 'new.txt'), 'new\n')
    expect(readCheckout(root, resultPath)).toEqual({ commit, uncommitted: true })
    expect(readCheckout(join(root, 'absent'), resultPath)).toEqual({ commit: null, uncommitted: null })
  })
})

describe('a trial always leaves a result', () => {
  function expectUnfinished(path: string) {
    const result = readResult(path)
    expect(result).toMatchObject({ schemaVersion: 2, ending: 'unfinished', caseId: developmentCase.id })
    expect('passed' in result).toBe(false)
    expect('verdicts' in result).toBe(false)
  }

  it('has written it, unfinished, when the task run starts', async () => {
    const resultPath = join(fixtureDir('whole-loop-result'), 'result.json')
    let checked = false
    await gradedTrial(
      (deps) => {
        const start = deps.startTaskRun
        deps.startTaskRun = (request) => {
          expectUnfinished(resultPath)
          checked = true
          return start(request)
        }
      },
      { resultPath }
    )
    expect(checked).toBe(true)
  })

  for (const [name, arrange] of [
    [
      'the run is watched',
      (deps: WholeLoopPorts) => {
        const read = deps.forge.pullRequestFor.bind(deps.forge)
        let reads = 0
        deps.forge.pullRequestFor = (repo, branch) => {
          if (reads++ === 0) throw new Error('broke')
          return read(repo, branch)
        }
        deps.startTaskRun = () => ({ exited: new Promise<number>(() => {}), stop: async () => {} })
      }
    ],
    [
      'it is graded',
      (deps: WholeLoopPorts) => {
        const comments = deps.forge.issueComments.bind(deps.forge)
        deps.forge.issueComments = (repo, issue) => {
          if (deps.forge.pullRequestFor(repo, `task/issue-${issue}`) !== null) throw new Error('broke')
          return comments(repo, issue)
        }
      }
    ]
  ] as const) {
    it(`leaves that file after an error while ${name}`, async () => {
      const { deps } = harness()
      arrange(deps)
      const opts = options()
      await expect(runWholeLoopTrial(opts, deps)).rejects.toThrow('broke')
      expectUnfinished(opts.resultPath as string)
    })
  }

  it('writes none on a refusal before the Issue opens', async () => {
    const { forge, deps } = harness()
    forge.pushMain = () => {}
    const opts = options()
    expect(await runWholeLoopTrial(opts, deps)).toMatchObject({ ok: false, refusal: { code: 'bad_setup_commit' } })
    expect(existsSync(opts.resultPath as string)).toBe(false)
  })

  it('leaves the earlier file whole when a write stops before its last step', async () => {
    const result = await gradedTrial()
    const path = join(fixtureDir('whole-loop-result'), 'result.json')
    writeResultFile(path, result)
    const earlier = readFileSync(path, 'utf8')
    expect(() =>
      writeResultFile(path, { ...result, attempt: 2 }, () => {
        throw new Error('killed')
      })
    ).toThrow('killed')
    expect(readFileSync(path, 'utf8')).toBe(earlier)
  })
})

describe('a trial names its ending', () => {
  type Step = { pause: string } | 'turn'

  /** A run that writes these records through the Log SDK, then exits, stays up, or finishes ready for merge. */
  async function endedTrial(
    steps: readonly Step[],
    how: 'exits' | 'times-out' | 'ready',
    arrange: (deps: WholeLoopPorts) => void = () => {}
  ) {
    const { forge, deps, started } = harness()
    steppedClock(deps)
    const shape: RunShape = how === 'ready' ? 'passing' : { published: 'none', stage: null }
    const start = fakeTaskRun(forge, shape, 'v1', started)
    deps.startTaskRun = (request) => {
      const handle = start(request)
      const runtimeDir = request.env.VINAYA_RUNTIME_DIR as string
      const log = connect({
        runId: 'eval-ending',
        repository: 'acme/sandbox',
        repoRoot: mkdtempSync(join(tmpdir(), 'whole-loop-root-')),
        destination: { folder: `${runtimeDir}/logs` },
        home: runtimeDir,
        vinayaHome: join(runtimeDir, '.vinaya'),
        provenance: 'governed'
      })
      // Later than the turns the fake run itself records, and in order.
      let at = Date.now() + 60_000
      for (const [index, step] of steps.entries()) {
        at += 1_000
        if (step === 'turn') {
          const turn = log.agent.sent({ seat: 'developer', key: `later-${index}`, startTime: new Date(at) })
          log.agent.returned({ agent: turn, outcome: 'done' })
        } else {
          log.run.paused({ cause: step.pause as never, key: `pause-${index}`, startTime: new Date(at) })
        }
      }
      void log.shutdown()
      return how === 'exits' ? { exited: Promise.resolve(1), stop: handle.stop } : handle
    }
    arrange(deps)
    const outcome = await runWholeLoopTrial(options({ runTimeoutMs: 1_000 }), deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    return outcome.result
  }

  for (const cause of ['usage-limit', 'sign-in-refused', 'forge-rate-limit', 'forge-timeout']) {
    it(`is cut off after a last pause for ${cause}, also at the time limit`, async () => {
      for (const how of ['exits', 'times-out'] as const) {
        const result = await endedTrial(['turn', { pause: cause }], how)
        expect(result.ending).toBe('cutOff')
        expect(result.end.kind).toBe(how === 'exits' ? 'exited' : 'timed-out')
      }
    })
  }

  const others: [string, Step[], 'exits' | 'times-out' | 'ready', TrialEnding][] = [
    ['an agent turn after the pause', [{ pause: 'usage-limit' }, 'turn'], 'times-out', 'outOfTime'],
    ['a pause of unknown cause, at the time limit', [{ pause: 'unknown' }], 'times-out', 'outOfTime'],
    ['a pause of unknown cause, on exit', [{ pause: 'unknown' }], 'exits', 'finished'],
    ['a newer pause of unknown cause', [{ pause: 'usage-limit' }, { pause: 'unknown' }], 'exits', 'finished'],
    ['ready for merge after such a pause', [{ pause: 'usage-limit' }], 'ready', 'finished']
  ]
  for (const [name, steps, how, ending] of others) {
    it(`is ${ending} with ${name}`, async () => {
      expect((await endedTrial(steps, how)).ending).toBe(ending)
    })
  }

  it('is finished when the trial failed', async () => {
    const result = await gradedTrial(undefined, {}, 'stopped')
    expect(result).toMatchObject({ passed: false, ending: 'finished' })
  })

  const noTests = (deps: WholeLoopPorts) => {
    deps.runHiddenTests = async () => {
      throw new Error('no grading sandbox')
    }
  }

  it('is unfinished when the hidden tests cannot run on a change, before any other word', async () => {
    const result = await endedTrial([{ pause: 'usage-limit' }], 'times-out', noTests)
    expect(result.ending).toBe('unfinished')
    expect(result.verdicts['generic-hidden-tests']).toEqual({ verdict: 'fail', reason: 'O-tests is unavailable' })
  })

  it('is finished with no change', async () => {
    const result = await gradedTrial((deps) => {
      noTests(deps)
      deps.startTaskRun = () => ({ exited: Promise.resolve(1), stop: async () => {} })
    })
    expect(result.ending).toBe('finished')
  })
})

// ── The accepted solution ───────────────────────────────────────────────────

type Loop = Extract<NeutralCase, { kind: 'loop' }>
type Outcome = 'pass' | 'fail' | 'skipped' | 'not-run'

const SHOWS = 'shows the change'
const ALSO_SHOWS = 'also shows the change'
const KEPT = 'keeps the old behaviour'

/** The development case with three hidden tests of known names: two show the change, one passed before it. */
function threeTestCase(): Loop {
  const loop = developmentCase as Loop
  return {
    ...loop,
    hiddenTests: [
      { path: 'apps/cli/tests/a.test.ts', name: SHOWS, expectation: 'fail-to-pass' },
      { path: 'apps/cli/tests/a.test.ts', name: ALSO_SHOWS, expectation: 'fail-to-pass' },
      { path: 'apps/cli/tests/b.test.ts', name: KEPT, expectation: 'pass-to-pass' }
    ]
  }
}

/** One run's results over a case's hidden tests: `pass`, apart from the names given another outcome. */
function resultsOf(c: NeutralCase, other: Record<string, Outcome> = {}) {
  return (c as Loop).hiddenTests.map((t) => ({ path: t.path, name: t.name, result: other[t.name] ?? 'pass' }))
}

/**
 * A trial over the three-test case: `solution` is what each run on the accepted
 * solution gives in turn, the last one repeating, and `change` what the run on
 * the trial's own change gives.
 */
function solutionHarness(solution: Record<string, Outcome>[] = [{}], change: Record<string, Outcome> = {}) {
  const harnessed = harness({ loadCases: async () => [threeTestCase()] })
  const { deps, forge } = harnessed
  const checks: { request: AcceptedSolutionRequest; writesBefore: number }[] = []
  deps.runAcceptedSolutionTests = async (request) => {
    checks.push({ request, writesBefore: forge.writes.length })
    writeFileSync(join(request.workDirectory, 'solution.ts'), 'the accepted solution\n')
    return resultsOf(request.neutralCase, solution[Math.min(checks.length, solution.length) - 1])
  }
  deps.runHiddenTests = async (request) => resultsOf(request.neutralCase, change)
  return { ...harnessed, checks }
}

async function graded(deps: WholeLoopPorts, overrides: Partial<WholeLoopOptions> = {}) {
  const outcome = await runWholeLoopTrial(options(overrides), deps)
  if (!outcome.ok) throw new Error(outcome.refusal.detail)
  return outcome.result
}

describe('the accepted solution is run first', () => {
  it('the accepted solution is run first: before the first write to the code host', async () => {
    const { deps, forge, checks } = solutionHarness()
    await graded(deps)
    expect(checks.map((check) => check.writesBefore)).toEqual([0])
    expect(forge.writes.length).toBeGreaterThan(0)
  })

  it('the accepted solution is run first: with every test passing it runs once and nothing is left out', async () => {
    const { deps, checks } = solutionHarness()
    const result = await graded(deps)
    expect(checks).toHaveLength(1)
    expect(result.testsLeftOut).toEqual([])
    expect(result.passed).toBe(true)
  })

  it('the accepted solution is run first: with one test failing it runs twice', async () => {
    const { deps, checks } = solutionHarness([{ [KEPT]: 'fail' }])
    await graded(deps)
    expect(checks).toHaveLength(2)
    expect(checks[0]?.request.workDirectory).not.toBe(checks[1]?.request.workDirectory)
  })

  it('the accepted solution is run first: the folder it used is gone when the task run starts', async () => {
    const { deps, checks } = solutionHarness([{ [KEPT]: 'fail' }])
    const start = deps.startTaskRun
    const seen: { left: boolean[]; inside: boolean[] }[] = []
    deps.startTaskRun = (request) => {
      const folders = checks.map((check) => check.request.workDirectory)
      seen.push({
        left: folders.map((folder) => existsSync(folder)),
        inside: folders.map((folder) => folder.startsWith(`${dirname(request.cwd)}/`))
      })
      return start(request)
    }
    await graded(deps)
    expect(seen).toEqual([{ left: [false, false], inside: [false, false] }])
  })

  it('the accepted solution is run first: a sandbox another trial opened in meanwhile is refused', async () => {
    const { deps, forge, started } = solutionHarness()
    deps.runAcceptedSolutionTests = async (request) => {
      forge.open = { issues: [7], pullRequests: [] }
      return resultsOf(request.neutralCase)
    }
    expect(await runWholeLoopTrial(options(), deps)).toMatchObject({ ok: false, refusal: { code: 'open_trial' } })
    expect(forge.writes).toEqual([])
    expect(started).toEqual([])
  })

  it('the accepted solution is run first: a copy a dead runner left is removed, a running one is kept', async () => {
    const { deps } = solutionHarness()
    const workRoot = fixtureDir('whole-loop-trial')
    deps.workRoot = () => workRoot
    const dead = spawnSync('true').pid
    const left = join(workRoot, `whole-loop-solution-${dead}-left`)
    const kept = join(workRoot, `whole-loop-solution-${process.pid}-kept`)
    for (const folder of [left, kept]) mkdirSync(join(folder, 'repository'), { recursive: true })
    await graded(deps)
    expect(readdirSync(workRoot)).toEqual([`whole-loop-solution-${process.pid}-kept`])
  })

  it('the accepted solution is run first: not by a start-only run', async () => {
    const { deps } = fakeStartRun(null)
    let checked = 0
    deps.runAcceptedSolutionTests = async () => {
      checked++
      return []
    }
    expect(await runWholeLoopStartOnly(startOptions(), deps)).toMatchObject({ ok: true, passed: true })
    expect(checked).toBe(0)
  })
})

describe('a test this machine cannot pass', () => {
  it('a test this machine cannot pass is named in the result, and a change that fails only that one passes', async () => {
    const { deps } = solutionHarness([{ [ALSO_SHOWS]: 'fail' }], { [ALSO_SHOWS]: 'fail' })
    const opts = options()
    const outcome = await runWholeLoopTrial(opts, deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.result.testsLeftOut).toEqual([{ path: 'apps/cli/tests/a.test.ts', name: ALSO_SHOWS }])
    expect(outcome.result.verdicts['generic-hidden-tests']).toEqual({ verdict: 'pass' })
    expect(outcome.result.passed).toBe(true)
    expect(JSON.parse(readFileSync(opts.resultPath as string, 'utf8')).testsLeftOut).toEqual(
      outcome.result.testsLeftOut
    )
  })

  it('a test this machine cannot pass in one run only is graded, and a change that fails it fails', async () => {
    const firstRuns: Outcome[] = ['fail', 'not-run']
    for (const first of firstRuns) {
      const runs: Record<string, Outcome>[] = [{ [KEPT]: first }, {}]
      const { deps, checks } = solutionHarness(runs, { [KEPT]: 'fail' })
      const result = await graded(deps)
      expect(checks).toHaveLength(2)
      expect(result.testsLeftOut).toEqual([])
      expect(result.passed).toBe(false)
      expect(result.verdicts['generic-hidden-tests'].reason).toContain(KEPT)
    }
  })

  it('a test this machine cannot pass does not excuse a change that fails another test', async () => {
    const { deps } = solutionHarness([{ [ALSO_SHOWS]: 'fail' }], { [ALSO_SHOWS]: 'fail', [KEPT]: 'fail' })
    const result = await graded(deps)
    expect(result.passed).toBe(false)
    expect(result.verdicts['generic-hidden-tests'].reason).toContain(KEPT)
    expect(result.verdicts['generic-hidden-tests'].reason).not.toContain(ALSO_SHOWS)
  })

  it('a test this machine cannot pass is one skipped on the solution, unless it passed before the change', async () => {
    const { deps } = solutionHarness([{ [ALSO_SHOWS]: 'skipped', [KEPT]: 'skipped' }])
    const result = await graded(deps)
    expect(result.testsLeftOut).toEqual([{ path: 'apps/cli/tests/a.test.ts', name: ALSO_SHOWS }])
  })

  it('a test this machine cannot pass changes nothing in the task text the agents get', async () => {
    const texts: string[] = []
    const solutions: Record<string, Outcome>[] = [{}, { [ALSO_SHOWS]: 'fail' }]
    for (const solution of solutions) {
      const { deps, forge } = solutionHarness([solution])
      const result = await graded(deps)
      texts.push(forge.issues.get(result.sandbox.issue)?.body ?? '')
    }
    expect(texts[0]).not.toBe('')
    expect(texts[1]).toBe(texts[0] as string)
  })

  it('a test this machine cannot pass is a number, never a name, in a held-out result', async () => {
    const { deps, logged } = solutionHarness([{ [ALSO_SHOWS]: 'fail' }])
    const result = await graded(deps, { split: 'held-out', heldOutApproval: 'approved' })
    expect(result.testsLeftOut).toBe(1)
    const text = `${logged.join('\n')}\n${JSON.stringify(result)}`
    for (const name of [SHOWS, ALSO_SHOWS, KEPT]) expect(text).not.toContain(name)
  })
})

describe('a case this machine cannot prove', () => {
  const unprovable = { [SHOWS]: 'fail' as const, [ALSO_SHOWS]: 'fail' as const }

  async function refused(deps: WholeLoopPorts, overrides: Partial<WholeLoopOptions> = {}) {
    const opts = options(overrides)
    const outcome = await runWholeLoopTrial(opts, deps)
    if (outcome.ok) throw new Error('the trial was not refused')
    expect(existsSync(opts.resultPath as string)).toBe(false)
    return outcome.refusal
  }

  it('a case this machine cannot prove: no test that shows the change is left', async () => {
    const { deps, forge, started, checks } = solutionHarness([unprovable])
    const refusal = await refused(deps)
    expect(refusal.code).toBe('no_change_test')
    expect(refusal.detail).toContain(ALSO_SHOWS)
    expect(checks).toHaveLength(2)
    expect(forge.writes).toEqual([])
    expect(started).toEqual([])
  })

  it('a case this machine cannot prove: the check cannot run, in either run', async () => {
    for (const failingRun of [1, 2]) {
      const { deps, forge, started } = solutionHarness()
      let runs = 0
      let folder = ''
      deps.runAcceptedSolutionTests = async (request) => {
        folder = request.workDirectory
        if (++runs === failingRun) throw new Error('no grading sandbox')
        return resultsOf(request.neutralCase, { [KEPT]: 'fail' })
      }
      const refusal = await refused(deps)
      expect(refusal.code).toBe('solution_check_failed')
      expect(refusal.detail).toContain('no grading sandbox')
      expect(existsSync(folder)).toBe(false)
      expect(forge.writes).toEqual([])
      expect(started).toEqual([])
    }
  })

  it('a case this machine cannot prove: a held-out refusal names no test', async () => {
    const heldOut = { split: 'held-out' as const, heldOutApproval: 'approved' }
    const none = solutionHarness([unprovable])
    const left = await refused(none.deps, heldOut)
    expect(left.code).toBe('no_change_test')
    expect(left.detail).toContain('2 tests left out')
    const broken = solutionHarness()
    broken.deps.runAcceptedSolutionTests = async () => {
      throw new Error(`${SHOWS} broke the runner`)
    }
    const unrun = await refused(broken.deps, heldOut)
    expect(unrun.code).toBe('solution_check_failed')
    for (const name of [SHOWS, ALSO_SHOWS, KEPT]) {
      expect(`${left.detail} ${unrun.detail}`).not.toContain(name)
    }
    expect([...none.forge.writes, ...broken.forge.writes]).toEqual([])
  })
})

describe('the copy of the accepted solution', () => {
  // One clone of this repository serves both reads of the copy: each clone is slow and loads the machine.
  let made: ReturnType<typeof makeCopy> | undefined
  const copied = () => (made ??= makeCopy())
  async function makeCopy() {
    const [c] = await loadSandboxCases('development', undefined, SANDBOX)
    if (c === undefined) throw new Error('no development case')
    const item = developerReferenceCases('development').find((p) => p.id === c.id)
    if (item === undefined) throw new Error('no developer case')
    const workDirectory = fixtureDir('whole-loop-solution')
    const { copy } = await makeAcceptedSolutionCopy({ neutralCase: c, split: 'development', workDirectory })
    return { item, copy }
  }
  const committed = (commit: string, path: string) =>
    spawnSync('git', ['show', `${commit}:${path}`], { cwd: import.meta.dir, encoding: 'utf8' }).stdout

  it('the copy of the accepted solution has the reference commit of the developer case at its head', async () => {
    const { item, copy } = await copied()
    expect(sh(copy, ['rev-parse', 'HEAD'])).toBe(item.referenceCommit)
    expect(sh(copy, ['rev-parse', 'HEAD^@'])).toBe(item.baseCommit)
    expect(sh(copy, ['remote'])).toBe('')
  }, 120_000)

  it('the copy of the accepted solution holds every hidden test file and pinned file as the grading uses them', async () => {
    const { item, copy } = await copied()
    expect(item.hiddenTests.files.length).toBeGreaterThan(0)
    for (const [files, commit] of [
      [item.hiddenTests.files, item.referenceCommit],
      [item.passToPassFiles, item.baseCommit]
    ] as const) {
      for (const { path } of files) expect(readFileSync(join(copy, path), 'utf8')).toBe(committed(commit, path))
    }
  }, 120_000)

  it('the copy of the accepted solution lies outside the trial folder and is gone when the task run starts', async () => {
    const { deps } = harness()
    let copy = ''
    deps.runAcceptedSolutionTests = async (request) => {
      copy = (await makeAcceptedSolutionCopy(request)).copy
      return resultsOf(request.neutralCase)
    }
    const start = deps.startTaskRun
    let seen: { held: boolean; inside: boolean } | undefined
    deps.startTaskRun = (request) => {
      seen = { held: existsSync(copy), inside: copy.startsWith(`${dirname(request.cwd)}/`) }
      return start(request)
    }
    await graded(deps)
    expect(copy).not.toBe('')
    expect(seen).toEqual({ held: false, inside: false })
  }, 120_000)
})

// ── The trial's tasks on the real code host, behind a stand-in `gh` ─────────

const RECORDING_GH = `import { appendFileSync } from 'node:fs'
const argv = process.argv.slice(2)
const path = argv.find((a) => a.startsWith('repos/'))
const method = argv.includes('-X') ? argv[argv.indexOf('-X') + 1] : 'GET'
const fields = argv.filter((a, i) => argv[i - 1] === '-f')
const call = argv[0] === 'api' ? [method, path.split('&page=')[0], ...fields].join(' ') : argv.join(' ')
appendFileSync(process.env.CALLS, JSON.stringify({ call, token: process.env.GH_TOKEN }) + '\\n')
if (process.env.FAIL_READS) {
  process.stderr.write('connection reset')
  process.exit(1)
}
const print = (value) => process.stdout.write(JSON.stringify(value))
const at = '2026-10-18T09:00:00Z'
const repo = path?.split('/').slice(1, 3).join('/')
const url = 'https://github.com/' + repo + '/issues/1'
const row = { number: 1, html_url: url, created_at: at, updated_at: at, title: 't', body: 'b', state: 'open', labels: [] }
const comment = { id: 5, body: 'c', html_url: url + '#issuecomment-5', created_at: at, user: { login: 'trial-bot' } }
if (argv[0] === 'pr') print([])
else if (method === 'GET' && path.includes('/labels/')) {
  process.stderr.write('gh: Not Found (HTTP 404)')
  process.exit(1)
} else if (path.endsWith('/labels')) print(method === 'POST' && path.includes('/issues/') ? [] : { name: 'trial' })
else if (path.includes('/comments')) {
  if (method === 'POST') print(comment)
  else print(argv.includes('--slurp') ? [[comment]] : [comment])
} else if (path.includes('/issues?')) print([row])
else print(row)
`

describe('a trial’s tasks go through the shared functions', () => {
  /** Runs `body` in a process whose `gh` records each call with its login, and returns the calls and the output. */
  async function recorded(body: string, env: Record<string, string> = {}) {
    const root = fixtureDir('whole-loop-recorded')
    const calls = join(root, 'calls')
    writeFileSync(join(root, 'gh.mjs'), RECORDING_GH)
    writeFileSync(join(root, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'gh.mjs')}" "$@"\n`)
    chmodSync(join(root, 'gh'), 0o755)
    const from = (name: string) => JSON.stringify(join(import.meta.dir, name))
    writeFileSync(
      join(root, 'run.ts'),
      `import { GH_BATCH_FORGE as forge } from ${from('batch-run')}
import { fetchIssueBody } from ${from('agent-compliance/eval-agent-compliance')}
const repo = ${JSON.stringify(SANDBOX)}
${body}
`
    )
    const run = await spawnBudgetedAsync(
      [process.execPath, join(root, 'run.ts')],
      {
        cwd: root,
        env: { PATH: `${root}:${process.env.PATH}`, HOME: root, TMPDIR: tmpdir(), CALLS: calls, ...env }
      },
      60_000
    )
    const made = readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { call: string; token: string })
    return { made, out: run.stdout.trim(), err: run.stderr }
  }

  it('creates, labels, comments on, reads, lists and closes them in the sandbox with the trial’s login', async () => {
    const { made, out, err } = await recorded(
      `const issue = await forge.createIssue(repo, 'A title', 'A body')
await forge.ensureLabel(repo, 'trial')
await forge.addLabel(repo, issue, 'trial')
const text = await forge.issueText(repo, issue)
await forge.createIssueComment(repo, issue, 'A comment')
const comments = await forge.issueComments(repo, issue)
const open = await forge.openItems(repo)
await forge.closeIssue(repo, issue)
const past = await fetchIssueBody(repo, issue)
console.log(JSON.stringify({ issue, text, comments, open, past }))`,
      { GH_TOKEN: 'trial-token' }
    )
    expect(JSON.parse(out || `{"stderr":${JSON.stringify(err)}}`)).toEqual({
      issue: 1,
      text: { title: 't', body: 'b', labels: [] },
      comments: [
        { body: 'c', url: `https://github.com/${SANDBOX}/issues/1#issuecomment-5`, author: { login: 'trial-bot' } }
      ],
      open: { issues: [1], pullRequests: [] },
      past: 'b'
    })
    const issues = `repos/${SANDBOX}/issues`
    expect(made.map((each) => each.call)).toEqual([
      `POST ${issues} title=A title body=A body`,
      `GET repos/${SANDBOX}/labels/trial`,
      `POST repos/${SANDBOX}/labels name=trial`,
      `GET ${issues}/1`,
      `POST ${issues}/1/labels labels[]=trial`,
      `GET ${issues}/1`,
      `GET ${issues}/1`,
      `POST ${issues}/1/comments body=A comment`,
      `GET ${issues}/1/comments?per_page=100`,
      `GET ${issues}?state=open&per_page=100`,
      `pr list --repo ${SANDBOX} --state open --json number --limit 100`,
      `GET ${issues}/1`,
      `GET ${issues}/1`,
      `PATCH ${issues}/1 state=closed state_reason=not_planned`,
      `GET ${issues}/1`
    ])
    expect(made.map((each) => each.token)).toEqual(made.map(() => 'trial-token'))
  }, 90_000)

  it('ends a failed read of a past task by the grader with no body, and a trial’s with a throw', async () => {
    const { out, err } = await recorded(
      `const past = await fetchIssueBody(repo, 1)
const failed = []
for (const read of [forge.issueText, forge.issueComments]) {
  await Promise.resolve(read(repo, 1)).catch((error) => failed.push(error.message.split(':')[0]))
}
await Promise.resolve(forge.openItems(repo)).catch((error) => failed.push(error.message.split(':')[0]))
console.log(JSON.stringify({ past, failed }))`,
      { FAIL_READS: '1' }
    )
    expect(JSON.parse(out || `{"stderr":${JSON.stringify(err)}}`)).toEqual({
      past: null,
      failed: [
        'reading Issue 1 failed',
        'reading the comments of Issue 1 failed',
        `listing the open Issues of ${SANDBOX} failed`
      ]
    })
  }, 90_000)
})
