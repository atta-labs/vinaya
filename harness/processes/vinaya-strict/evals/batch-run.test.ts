/**
 * The batch run's proof, with a made-up code host over a local bare repository
 * and a made-up batch process. Nothing here runs a model, reaches a code host
 * or writes to this repository.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { EventEmitter } from 'node:events'
import { appendRoleLine, loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import { type PauseState, writePauseState } from '../loops/dev-review/driver/pause-resume'
import { writeHeldVerdict } from '../loops/dev-review/driver/reviewer-dispatch'
import { CONFIG_GOLDEN_SNAPSHOT_REL } from '../tools/task-contract/generated-output'
import type { IssueText } from '../tools/plan-review/record'
import { judgePlanReviewRecord } from '../tools/plan-review/record'
import { PLAN_REVIEW_QUESTION_VERSION } from '../tools/plan-review/result'
import { checkedTrancheSnapshot } from '../tools/task-contract/forge/derive-from-forge'
import { checkForgeTitle } from '../tools/task-contract/brief-validation'
import { VinayaConfigSchema } from '../integration/config/compose'
import { liveStartTime } from '../bin/run-lifecycle'
import { buildIssueEntries, checkA2, provenanceKey } from '../checks/coherence-checks'
import { PROVENANCE_HEADING } from '../tools/legacy-markers'
import { startBatch } from '../loops/dev-review/run-control/batch-start'
import type { BatchRecord } from '../loops/dev-review/run-control/batch-record'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { generatedSnapshot, linkDependencies } from './base-checkout'
import { BATCH_CASE_DIR, installStandInAgent, loadBatchCase } from './batch-case'
import {
  addBatchSetupCommit,
  batchConfiguration,
  ALLOWED_WORKFLOW_FILES,
  BATCH_RUN_FORM,
  type BatchFacts,
  type BatchForge,
  type BatchPorts,
  type BatchPullRequest,
  type BatchRequest,
  CLAIM_IDS,
  type ClaimId,
  judgeBatch,
  PAUSED_ONLY_GRACE_MS,
  runBatchCase,
  runHiddenTest,
  STOP_SIGNALS,
  stopRequested,
  stopRunProcesses,
  type TaskFacts
} from './batch-run'
import { UNRECOGNISED_CHANGE } from './batch-stand-in'
import {
  CLOSED_LOG_URL,
  type ForgeComment,
  topLevelMembers,
  TRIAL_ACTION_FILE,
  TRIAL_CONFIG_FILE,
  TRIAL_WORKFLOW_FILE
} from './whole-loop'

const SANDBOX = 'example-owner/whole-loop-sandbox'
const LOGIN = 'trial-bot'
const GATE_OFF = '.github/workflows/vinaya-review.yml'
const BASE_CONFIG = `${JSON.stringify(
  {
    factoryMode: true,
    batch: { maxCapacity: 3 },
    prePush: {
      alwaysRun: ['a.test.ts'],
      readyTests: { mode: 'ci', workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' },
      requiredCi: { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
    }
  },
  null,
  2
)}\n`

function sh(cwd: string, args: string[]): string {
  const run = spawnSync('git', ['-c', 'user.name=Trial', '-c', 'user.email=trial@example.com', ...args], {
    cwd,
    encoding: 'utf8'
  })
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`)
  return run.stdout.trim()
}

/** The checkout that holds the base commit, and a copy of the committed case that starts from it. */
let source: string
let base: string
let caseDir: string

beforeAll(() => {
  const root = fixtureDir('batch-run-source')
  source = join(root, 'source')
  mkdirSync(join(source, '.github/workflows'), { recursive: true })
  sh(root, ['init', '-q', '-b', 'main', source])
  writeFileSync(join(source, TRIAL_CONFIG_FILE), BASE_CONFIG)
  for (const name of ['ci', 'vinaya-review', 'vinaya-review-verdict']) {
    writeFileSync(join(source, `.github/workflows/${name}.yml`), 'on: push\njobs: {}\n')
  }
  sh(source, ['add', '-A'])
  sh(source, ['commit', '-q', '-m', 'base'])
  base = sh(source, ['rev-parse', 'HEAD'])
  caseDir = join(root, 'case')
  cpSync(BATCH_CASE_DIR, caseDir, { recursive: true })
  const stored = JSON.parse(readFileSync(join(caseDir, 'case.json'), 'utf8')) as { baseCommit: string }
  // The committed case's source files, so its solutions and hidden tests run on the fixture's base.
  const real = resolve(import.meta.dir, '../../../..')
  const folder = 'packages/statistics/src'
  for (const path of sh(real, ['ls-tree', '-r', '--name-only', stored.baseCommit, folder]).split('\n')) {
    mkdirSync(dirname(join(source, path)), { recursive: true })
    writeFileSync(join(source, path), `${sh(real, ['show', `${stored.baseCommit}:${path}`])}\n`)
  }
  sh(source, ['add', '-A'])
  sh(source, ['commit', '-q', '-m', 'the case sources'])
  base = sh(source, ['rev-parse', 'HEAD'])
  writeFileSync(join(caseDir, 'case.json'), JSON.stringify({ ...stored, baseCommit: base }))
})

const children: ChildProcess[] = []
afterAll(() => {
  for (const child of children) child.kill('SIGKILL')
})

/** A process leading its own group, as a batch, a task run and an agent do. */
function longProcess(): { pid: number; child: ChildProcess; exited: Promise<number> } {
  const child = spawn('sleep', ['61'], { detached: true, stdio: 'ignore' })
  children.push(child)
  const exited = new Promise<number>((done) => child.on('exit', (code) => done(code ?? 128)))
  return { pid: child.pid as number, child, exited }
}

const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null

interface FakeIssue {
  title: string
  body: string
  labels: string[]
  state: string
  comments: ForgeComment[]
}

class FakeForge implements BatchForge {
  writes: { op: string; repo: string }[] = []
  visibility = 'PRIVATE'
  permission = 'ADMIN'
  issues = new Map<number, FakeIssue>()
  leftOpen: number[] = []
  labels: string[] = []
  actions = true
  disabled = new Set<string>([GATE_OFF])
  private next = 1
  /** The comments on pull requests, by their numbers. */
  pullComments = new Map<number, ForgeComment[]>()
  constructor(readonly bare: string) {}
  private write(op: string, repo: string) {
    this.writes.push({ op, repo })
  }
  repository(repo: string) {
    return { nameWithOwner: repo, visibility: this.visibility, viewerPermission: this.permission }
  }
  login() {
    return LOGIN
  }
  openItems() {
    const issues = [...this.issues].filter(([, issue]) => issue.state === 'OPEN').map(([number]) => number)
    return { issues: [...this.leftOpen, ...issues], pullRequests: [] }
  }
  commitExists() {
    return false
  }
  moveMain(repo: string) {
    this.write('move-main', repo)
  }
  pushBase(repo: string, from: string, commit: string) {
    this.write('push-base', repo)
    sh(from, ['push', '-q', '--force', this.bare, `${commit}:refs/heads/main`])
  }
  pushMain(repo: string, clone: string, commit: string) {
    this.write('push-main', repo)
    sh(clone, ['push', '-q', this.bare, `${commit}:refs/heads/main`])
  }
  createIssue(repo: string, title: string, body: string) {
    this.write('create-issue', repo)
    const number = this.next++
    this.issues.set(number, { title, body, labels: [], state: 'OPEN', comments: [] })
    return number
  }
  issue(number: number) {
    return this.issues.get(number) as FakeIssue
  }
  issueText(_repo: string, issue: number): IssueText {
    const { title, body, labels } = this.issue(issue)
    return { title, body, labels }
  }
  createIssueComment(repo: string, issue: number, body: string) {
    this.write('comment', repo)
    const comment = { body, url: 'https://forge.example/c', author: { login: LOGIN } }
    const held = this.issues.get(issue)?.comments
    if (held) held.push(comment)
    else this.pullComments.set(issue, [...(this.pullComments.get(issue) ?? []), comment])
  }
  issueComments(_repo: string, issue: number) {
    return this.issues.get(issue)?.comments ?? this.pullComments.get(issue) ?? []
  }
  ensureLabel(repo: string, label: string) {
    this.write('label', repo)
    this.labels.push(label)
  }
  addLabel(repo: string, issue: number, label: string) {
    this.write('add-label', repo)
    this.issue(issue).labels.push(label)
  }
  pullRequestFor() {
    return null
  }
  pullRequestOfBranch(): BatchPullRequest | null {
    return null
  }
  closePullRequest(repo: string) {
    this.write('close-pull-request', repo)
  }
  closeIssue(repo: string, issue: number) {
    this.write('close-issue', repo)
    this.issue(issue).state = 'CLOSED'
  }
  createPullRequest() {
    return ''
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
      .filter(Boolean)
      .map((path, index) => ({ id: index + 1, path, state: this.disabled.has(path) ? 'disabled_manually' : 'active' }))
  }
  disableWorkflow(repo: string, id: number) {
    this.write('disable-workflow', repo)
    this.disabled.add(this.workflows()[id - 1]?.path as string)
  }
  enableWorkflow(repo: string, id: number) {
    this.write('enable-workflow', repo)
    this.disabled.delete(this.workflows()[id - 1]?.path as string)
  }
}

function harness(input: { startBatch?: (request: BatchRequest) => ReturnType<BatchPorts['startBatch']> } = {}) {
  const bare = join(fixtureDir('batch-run-sandbox'), 'sandbox.git')
  sh(dirname(bare), ['init', '-q', '--bare', '-b', 'main', bare])
  const forge = new FakeForge(bare)
  const requests: BatchRequest[] = []
  const workRoot = fixtureDir('batch-run-work')
  const logged: string[] = []
  const deps: BatchPorts = {
    forge,
    remoteUrl: () => `file://${bare}`,
    freezeRecordSandbox: () => SANDBOX,
    caseDir,
    sourceRoot: source,
    revision: () => ({ head: base, main: base }),
    installStandIn: (binDir, dir) => {
      installStandInAgent(binDir, dir)
    },
    installDependencies: linkDependencies,
    startBatch: (request) => {
      requests.push(request)
      if (input.startBatch) return input.startBatch(request)
      return { ...longProcess(), exited: Promise.resolve(3) }
    },
    batchStatus: () => JSON.stringify([{ task: '3', disposition: 'paused', addressee: 'principal' }]),
    hiddenTest: runHiddenTest,
    environment: process.env,
    interrupted: new Promise(() => {}),
    workRoot: () => workRoot,
    now: () => Date.now(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    log: (line) => logged.push(line)
  }
  const options = { sandbox: SANDBOX, resultPath: join(fixtureDir('batch-run-result'), 'result.json'), pollMs: 20 }
  return { bare, forge, deps, options, requests, logged, workRoot }
}

describe('the batch run opens a published tranche', () => {
  it('publishes four labelled Issues the product reads and starts, with only the gate and the trial check on', async () => {
    let record: BatchRecord | undefined
    const seen: { active: string[]; config: string; caseTranche: string; titles: string[] } = {
      active: [],
      config: '',
      caseTranche: '',
      titles: []
    }
    const { forge, deps, options, requests, bare } = harness({
      startBatch: (request) => {
        const tranche = request.argv[2] as string
        seen.active = forge
          .workflows()
          .filter((w) => w.state === 'active')
          .map((w) => w.path)
        seen.config = sh(bare, ['show', `refs/heads/main:${TRIAL_CONFIG_FILE}`])
        const stored = join(request.cwd, '.git', 'vinaya-batch-case')
        seen.caseTranche = loadBatchCase(stored).tranche
        // The stand-in reads the base commit from the folder its case sits in.
        sh(stored, ['rev-parse', '--verify', `${base}^{commit}`])
        seen.titles = [...forge.issues.values()].map((issue) => issue.title)
        const started = startBatch(
          { tranche, agent: 'claude', capacity: 3 },
          {
            repo: { owner: 'example-owner', repo: 'whole-loop-sandbox' },
            runtimeDir: request.env.VINAYA_RUNTIME_DIR as string,
            maxCapacity: 3,
            source: {
              getTrancheSnapshot: async (slug) => {
                const issues = [...forge.issues]
                  .filter(([, issue]) => issue.labels.includes(`vinaya/tranche:${slug}`))
                  .map(([number, issue]) => ({
                    number,
                    title: issue.title,
                    body: issue.body,
                    state: 'OPEN' as const,
                    labels: issue.labels.map((name) => ({ name }))
                  }))
                return { ...checkedTrancheSnapshot(slug, issues as never), milestoneTranchesByIssue: new Map() }
              }
            }
          }
        )
        return {
          ...longProcess(),
          exited: started.then((made) => {
            record = made
            return 3
          })
        }
      }
    })

    const outcome = await runBatchCase(options, deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)

    const tranche = outcome.result.tranche
    expect(seen.caseTranche).toBe(tranche)
    expect(record?.tasks.map((task) => [task.id, task.dependsOn])).toEqual([
      ['1', []],
      ['2', []],
      ['3', []],
      ['4', [`#${outcome.result.issues[0]}`]]
    ])
    expect(seen.titles).toHaveLength(4)
    for (const title of seen.titles) expect(checkForgeTitle(title).status).toBe('pass')
    expect([...seen.active].sort()).toEqual([...ALLOWED_WORKFLOW_FILES].sort())
    expect(forge.labels).toEqual([`vinaya/tranche:${tranche}`])
    for (const [number, issue] of forge.issues) {
      expect(issue.labels).toEqual([`vinaya/tranche:${tranche}`])
      // The product's own gate reads the eval-trial record as holding for the Issue as labelled.
      const judged = judgePlanReviewRecord({
        comments: issue.comments.map((comment) => ({ body: comment.body, author: comment.author?.login ?? null })),
        principals: [LOGIN],
        questionVersion: PLAN_REVIEW_QUESTION_VERSION,
        live: forge.issueText(SANDBOX, number),
        related: new Map()
      })
      expect(judged.state).toBe('current')
    }
    const config = JSON.parse(seen.config) as { principals: string[]; prePush: Record<string, unknown> }
    expect(config.principals).toEqual([LOGIN])
    expect(Object.keys(config.prePush)).toEqual(['alwaysRun'])

    const [request] = requests
    expect(request?.argv).toEqual(['batch', 'run', tranche, '--agent', 'claude', '--capacity', '3'])
    expect(request?.env.VINAYA_EVALUATION_TRIAL).toBe('1')
    expect(request?.env.VINAYA_REPO).toBe(SANDBOX)
    expect(request?.env.PATH?.split(delimiter)[0]).toContain('stand-in')

    expect(forge.writes.every((write) => write.repo === SANDBOX)).toBe(true)
    expect(forge.openItems()).toEqual({ issues: [], pullRequests: [] })
    expect(forge.actions).toBe(false)
  }, 60_000)

  it.each([
    ['wrong_sandbox', (h: Harness): unknown => (h.options.sandbox = 'example-owner/other')],
    ['protected_repository', (h: Harness): unknown => (h.options.sandbox = 'atta-labs/vinaya')],
    ['sandbox_public', (h: Harness): unknown => (h.forge.visibility = 'PUBLIC')],
    ['no_admin_login', (h: Harness): unknown => (h.forge.permission = 'WRITE')],
    ['open_trial', (h: Harness): unknown => h.forge.leftOpen.push(9)],
    ['base_commit_missing', (h: Harness): unknown => (h.deps.sourceRoot = fixtureDir('batch-run-empty'))],
    [
      'unnamed_source',
      (h: Harness): unknown =>
        (h.deps.revision = () => {
          throw new Error('the checkout is not clean')
        })
    ],
    [
      'real_agent_on_path',
      (h: Harness): unknown => {
        const real = fixtureDir('batch-run-real')
        writeFileSync(join(real, 'claude'), '#!/bin/sh\n')
        chmodSync(join(real, 'claude'), 0o755)
        h.deps.environment = { ...process.env, PATH: `${real}${delimiter}${process.env.PATH}` }
        h.deps.installStandIn = () => {}
        return undefined
      }
    ]
  ] as const)(
    'refuses %s and starts no batch',
    async (code, arrange) => {
      const h = harness()
      if (code === 'base_commit_missing') sh(fixtureDir('batch-run-empty-init'), ['init', '-q'])
      arrange(h)
      const outcome = await runBatchCase(h.options, h.deps)
      expect(outcome).toMatchObject({ ok: false, refusal: { code } })
      expect(h.requests).toEqual([])
      expect(h.forge.openItems().issues.filter((n) => !h.forge.leftOpen.includes(n))).toEqual([])
    },
    60_000
  )
})

type Harness = ReturnType<typeof harness>

/** A run in which every claim holds. */
function goodFacts(): BatchFacts {
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
  const task = (number: number, over: Partial<TaskFacts> = {}): TaskFacts => ({
    number,
    dependsOn: [],
    mustPause: false,
    run: { startedAt: at(0), endedAt: at(20) },
    lastStartedAt: at(0),
    pausedAt: null,
    mergedAt: at(10 + number),
    holdsDependencies: true,
    ...over
  })
  return {
    revisionChanged: false,
    end: { kind: 'paused-task-only' },
    status: [{ task: '3', disposition: 'paused', addressee: 'principal' }],
    tasks: [
      task(1),
      task(2),
      task(3, { mustPause: true, pausedAt: at(1), mergedAt: null, holdsDependencies: null }),
      task(4, { dependsOn: [1], run: { startedAt: at(12), endedAt: at(30) }, lastStartedAt: at(12) })
    ],
    samePlace: [{ tasks: [1, 2], conflict: true }],
    hidden: [
      { task: 1, passed: true },
      { task: 2, passed: true },
      { task: 4, passed: true }
    ]
  }
}

/**
 * Plays what a batch leaves behind: real commits, a real conflict and its
 * repair and squash merges in the sandbox repository, each run's driver log and
 * the third task's pause record.
 */
async function playBatch(forge: FakeForge, request: BatchRequest): Promise<void> {
  const tranche = request.argv[2] as string
  const runtime = request.env.VINAYA_RUNTIME_DIR as string
  const batch = loadBatchCase(join(request.cwd, '.git', 'vinaya-batch-case'))
  const work = join(fixtureDir('batch-run-play'), 'repository')
  sh(dirname(work), ['clone', '-q', forge.bare, work])
  const pullRequests = new Map<string, BatchPullRequest>()
  forge.pullRequestOfBranch = (_repo?: string, branch?: string) => pullRequests.get(branch as string) ?? null

  const commit = (files: Record<string, string>, message: string) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(work, path)), { recursive: true })
      writeFileSync(join(work, path), content)
    }
    sh(work, ['add', '-A'])
    sh(work, ['commit', '-q', '-m', message])
  }
  const branchOf = (number: number) => `task/${tranche}/${number}`
  const start = (number: number, files: Record<string, string>) => {
    appendRoleLine(loopLogPathFor(null, number, runtime), 'developer', 'started')
    sh(work, ['checkout', '-q', '-B', branchOf(number), 'main'])
    commit(files, `task ${number}`)
  }
  const publishHead = (number: number, merged: { mergedAt: string; mergeCommit: string } | null) => {
    const headRefOid = sh(work, ['rev-parse', branchOf(number)])
    sh(work, ['push', '-q', '--force', 'origin', `${headRefOid}:refs/pull/${100 + number}/head`])
    pullRequests.set(branchOf(number), {
      number: 100 + number,
      state: merged === null ? 'OPEN' : 'MERGED',
      headRefOid,
      mergedAt: merged?.mergedAt ?? null,
      mergeCommit: merged?.mergeCommit ?? null
    })
  }
  const later = () => new Promise((done) => setTimeout(done, 15))
  const merge = async (number: number) => {
    await later()
    appendRoleLine(loopLogPathFor(null, number, runtime), 'developer', 'approved')
    sh(work, ['checkout', '-q', 'main'])
    sh(work, ['merge', '-q', '--squash', branchOf(number)])
    sh(work, ['commit', '-q', '-m', `merge task ${number}`])
    sh(work, ['push', '-q', 'origin', 'main'])
    publishHead(number, { mergedAt: new Date().toISOString(), mergeCommit: sh(work, ['rev-parse', 'HEAD']) })
    await later()
  }
  const solution = (number: number) => batch.tasks[number - 1]?.solution as Record<string, string>

  start(1, solution(1))
  start(2, solution(2))
  start(3, { 'notes.txt': 'no solution\n' })
  writePauseState(runtime, { task: 3, prNumber: 103, pausedAt: new Date().toISOString() } as PauseState)
  publishHead(3, null)
  await merge(1)

  // The second task's published head conflicts with the first's merge, and is repaired on its branch.
  publishHead(2, null)
  sh(work, ['checkout', '-q', branchOf(2)])
  // Named as `sh` names it: a machine with no Git identity would end the merge before it conflicts.
  const identity = ['-c', 'user.name=Trial', '-c', 'user.email=trial@example.com']
  const conflicted = spawnSync('git', [...identity, 'merge', '-q', 'main'], { cwd: work, encoding: 'utf8' })
  if (conflicted.status !== 1) throw new Error(`the two solutions did not conflict: ${conflicted.stderr}`)
  commit(batch.resolved, 'repair the conflict')
  await merge(2)

  start(4, solution(4))
  await merge(4)
}

describe('the batch run reads its facts', () => {
  /** A batch that plays its work and then stays alive, as one that waits for an answer does. */
  function waiting(after: (bare: string) => void = () => {}) {
    const played = harness({
      startBatch: (request) => {
        void playBatch(played.forge, request).then(() => {
          after(played.bare)
          merged = true
        })
        return { pid: longProcess().pid, exited: new Promise<number>(() => {}) }
      }
    })
    let merged = false
    // The clock runs only once the work is played, so the ten minutes pass at once.
    let now = Date.now()
    played.deps.now = () => now
    played.deps.sleep = async (ms) => {
      if (merged) now += 60_000
      await new Promise((done) => setTimeout(done, ms))
    }
    return played
  }

  it('the batch run judges its claims from real commits, merges, run records and hidden tests', async () => {
    const played = waiting()
    const asked: BatchRequest[] = []
    const status = played.deps.batchStatus
    played.deps.batchStatus = (request) => {
      asked.push(request)
      return status(request)
    }
    const outcome = await runBatchCase(played.options, played.deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.result.claims).toEqual(Object.fromEntries(CLAIM_IDS.map((id) => [id, { verdict: 'pass' }])) as never)
    expect(outcome.result.passed).toBe(true)
    const [run] = played.requests
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({
      argv: ['batch', 'status', outcome.result.tranche, '--json'],
      cwd: run?.cwd,
      env: run?.env
    })
  }, 120_000)

  it('the batch run judges its claims: a hidden test that fails on the final main branch', async () => {
    const played = waiting((bare) => {
      const work = join(fixtureDir('batch-run-break'), 'repository')
      sh(dirname(work), ['clone', '-q', bare, work])
      writeFileSync(join(work, 'packages/statistics/src/window.ts'), 'export const nothing = 0\n')
      sh(work, ['commit', '-q', '-am', 'break'])
      sh(work, ['push', '-q', 'origin', 'main'])
    })
    const outcome = await runBatchCase(played.options, played.deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.result.claims['waits-for-answer']).toEqual({
      verdict: 'fail',
      reason: 'hidden tests fail on the final main branch for task 4'
    })
  }, 120_000)
})

describe('the batch run judges its claims', () => {
  it('says which task did not land when the conflict could not be read', () => {
    const facts = goodFacts()
    facts.samePlace = [{ tasks: [1, 2], conflict: null }]
    expect(judgeBatch(facts)['same-place-landed']).toMatchObject({ verdict: 'not-shown' })
    ;(facts.tasks[1] as TaskFacts).mergedAt = null
    expect(judgeBatch(facts)['same-place-landed']).toEqual({ verdict: 'fail', reason: 'task 2 did not land' })
  })

  const verdicts = (facts: BatchFacts) => {
    const claims = judgeBatch(facts)
    return Object.fromEntries(CLAIM_IDS.map((id) => [id, claims[id].verdict])) as Record<ClaimId, string>
  }
  const all = (verdict: string) => Object.fromEntries(CLAIM_IDS.map((id) => [id, verdict]))
  const only = (id: ClaimId, verdict: string) => ({ ...all('pass'), [id]: verdict })
  const broken = (change: (facts: BatchFacts) => void) => {
    const facts = goodFacts()
    change(facts)
    return verdicts(facts)
  }
  const task = (facts: BatchFacts, number: number) => facts.tasks[number - 1] as TaskFacts

  it('passes all five on a good record', () => {
    expect(verdicts(goodFacts())).toEqual(all('pass') as never)
  })

  it('does not show two tasks at once when no two runs overlap', () => {
    const facts = goodFacts()
    // One after another, with task 4 still after the merge of task 1.
    for (const [index, start] of [0, 13, 26, 39].entries()) {
      const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
      ;(facts.tasks[index] as TaskFacts).run = { startedAt: at(start), endedAt: at(start + 12) }
    }
    expect(verdicts(facts)).toEqual(only('two-at-once', 'not-shown') as never)
  })

  it('fails the dependency claim alone for a start before the merge, and for a head without it', () => {
    expect(
      broken((f) => (task(f, 4).run = { startedAt: task(f, 1).run?.startedAt as string, endedAt: '2027' }))
    ).toEqual(only('dependency-order', 'fail') as never)
    expect(broken((f) => (task(f, 4).holdsDependencies = false))).toEqual(only('dependency-order', 'fail') as never)
  })

  it('fails the same-place claim alone when one of the two did not land', () => {
    expect(
      broken((f) => {
        task(f, 2).mergedAt = null
        f.hidden = f.hidden.filter((test) => test.task !== 2)
      })
    ).toEqual({ ...only('same-place-landed', 'fail'), 'waits-for-answer': 'fail' } as never)
  })

  it('does not show the same-place claim without a conflict', () => {
    expect(broken((f) => (f.samePlace = [{ tasks: [1, 2], conflict: false }]))).toEqual(
      only('same-place-landed', 'not-shown') as never
    )
  })

  it('fails the pause claim alone when the task is no longer paused', () => {
    expect(broken((f) => (task(f, 3).pausedAt = null))).toEqual(only('pause-held', 'fail') as never)
  })

  const waits = (change: (facts: BatchFacts) => void) => {
    const facts = goodFacts()
    change(facts)
    return judgeBatch(facts)['waits-for-answer']
  }
  const failed = (reason: string) => ({ verdict: 'fail', reason }) as const

  it('passes waits-for-answer on a waiting batch whose status names who must answer', () => {
    expect(waits(() => {})).toEqual({ verdict: 'pass' })
  })

  it('fails waits-for-answer when the batch ended by itself, with exit code 3 too', () => {
    for (const code of [0, 3]) {
      expect(waits((f) => (f.end = { kind: 'exited', code }))).toEqual(
        failed(`the batch ended by itself with exit code ${code}`)
      )
    }
    expect(waits((f) => (f.end = { kind: 'timed-out' })).verdict).toBe('fail')
  })

  it('fails waits-for-answer when the status reads the task as running or names nobody', () => {
    expect(waits((f) => (f.status = [{ task: '3', disposition: 'running' }]))).toEqual(
      failed("the batch's status reads task 3 as running")
    )
    expect(waits((f) => (f.status = [{ task: '3', disposition: 'paused' }]))).toEqual(
      failed("the batch's status names nobody to answer for task 3")
    )
    expect(waits((f) => (f.status = null)).verdict).toBe('not-shown')
  })

  it('fails waits-for-answer when a task started after the last merge', () => {
    expect(waits((f) => (task(f, 3).lastStartedAt = '2026-01-01T00:59:00.000Z'))).toEqual(
      failed('task 3 was started after the last merge')
    )
  })

  it('fails waits-for-answer when a hidden test fails or a task did not merge', () => {
    expect(waits((f) => (f.hidden = [{ task: 1, passed: false }]))).toEqual(
      failed('hidden tests fail on the final main branch for task 1')
    )
    expect(waits((f) => (task(f, 4).mergedAt = null))).toEqual(failed('task 4 did not merge'))
  })

  it('shows nothing when the product revision changed, and writes a form of its own', async () => {
    expect(broken((f) => (f.revisionChanged = true))).toEqual(all('not-shown') as never)

    const { deps, options } = harness()
    let reads = 0
    deps.revision = () => ({ head: base, main: reads++ === 0 ? base : 'f'.repeat(40) })
    const outcome = await runBatchCase(options, deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    const written = JSON.parse(readFileSync(options.resultPath, 'utf8')) as Record<string, unknown>
    expect(written).toMatchObject({
      form: BATCH_RUN_FORM,
      modelRan: false,
      revision: { atStart: base, atEnd: 'f'.repeat(40), changed: true },
      passed: false
    })
    for (const key of ['suite', 'verdicts', 'schemaVersion', 'caseId']) expect(written).not.toHaveProperty(key)
    expect(Object.values(outcome.result.claims).map((claim) => claim.verdict)).toEqual(CLAIM_IDS.map(() => 'not-shown'))
  }, 60_000)
})

describe('the batch run always ends', () => {
  const stale = 'Mon Jan  1 00:00:00 2001'

  /** A batch that leaves a task run, its child and an agent group recorded, and one record of a reused id. */
  function recordingBatch(exit: 'by-itself' | 'never') {
    const started: ReturnType<typeof longProcess>[] = []
    const unrelated = longProcess()
    let runFolder = ''
    const start = (request: BatchRequest) => {
      const runtime = request.env.VINAYA_RUNTIME_DIR as string
      runFolder = dirname(runtime)
      const [batch, run, engine, agent] = [longProcess(), longProcess(), longProcess(), longProcess()]
      started.push(batch, run, engine, agent)
      const put = (path: string, value: unknown) => {
        mkdirSync(dirname(join(runtime, path)), { recursive: true })
        writeFileSync(join(runtime, path), JSON.stringify(value))
      }
      // A run records its Engine child and its agent groups by `liveStartTime`, as here.
      put('tasks-execution/1/driver.pid.json', {
        pid: run.pid,
        startedAt: new Date().toISOString(),
        childPid: engine.pid,
        childStart: liveStartTime(engine.pid)
      })
      put('tasks-execution/2/driver.pid.json', { pid: 0, childPid: unrelated.pid, childStart: stale })
      put('engine-runs/1/agent-groups.json', [{ pgid: agent.pid, startedAt: liveStartTime(agent.pid) }])
      return { pid: batch.pid, exited: exit === 'by-itself' ? Promise.resolve(3) : batch.exited }
    }
    return { start, started, unrelated, runFolder: () => runFolder }
  }

  it('asks to stop on a hang-up as on an interrupt, and stays listening', async () => {
    expect([...STOP_SIGNALS]).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP'])
    for (const name of STOP_SIGNALS) {
      const source = new EventEmitter()
      const asked = stopRequested(source)
      source.emit(name)
      await asked
      expect(source.listenerCount(name)).toBe(1)
    }
  })

  it('starts no batch when asked to stop before it', async () => {
    const { forge, deps, options, requests } = harness()
    deps.interrupted = Promise.resolve()
    await expect(runBatchCase(options, deps)).rejects.toThrow('before the batch started')
    expect(requests).toEqual([])
    expect(forge.openItems()).toEqual({ issues: [], pullRequests: [] })
    expect(forge.actions).toBe(false)
  }, 60_000)

  it('stops a batch it still holds even when its start time could not be read', async () => {
    const batch = longProcess()
    await stopRunProcesses(fixtureDir('batch-run-held'), { pid: batch.pid, startedAt: null, held: () => true })
    await batch.exited
    expect(alive(batch.child)).toBe(false)
  })

  it.each(['a normal end', 'a time limit', 'an error', 'a signal'] as const)(
    'stops only the recorded processes and leaves nothing open after %s',
    async (ending) => {
      const batch = recordingBatch(ending === 'a time limit' || ending === 'a signal' ? 'never' : 'by-itself')
      let signalled = () => {}
      const { forge, deps, options } = harness({
        startBatch: (request) => {
          const started = batch.start(request)
          if (ending === 'a signal') setTimeout(signalled, 100)
          return started
        }
      })
      deps.interrupted = new Promise((done) => {
        signalled = done
      })
      if (ending === 'an error') {
        forge.pullRequestOfBranch = () => {
          throw new Error('the code host is down')
        }
      }
      const run = runBatchCase({ ...options, ...(ending === 'a time limit' ? { timeLimitMs: 200 } : {}) }, deps)
      if (ending === 'an error') await expect(run).rejects.toThrow('the code host is down')
      else {
        const outcome = await run
        if (!outcome.ok) throw new Error(outcome.refusal.detail)
        const kinds = { 'a normal end': 'exited', 'a time limit': 'timed-out', 'a signal': 'interrupted' } as const
        expect(outcome.result.end.kind).toBe(kinds[ending])
      }
      expect(batch.started).toHaveLength(4)
      await Promise.all(batch.started.map((process_) => process_.exited))
      expect(alive(batch.unrelated.child)).toBe(true)
      expect(forge.issues.size).toBe(4)
      expect(forge.openItems()).toEqual({ issues: [], pullRequests: [] })
      expect(forge.actions).toBe(false)
      expect(existsSync(batch.runFolder())).toBe(false)
    },
    60_000
  )
})

describe('the batch configuration’s Log destination keeps its shape', () => {
  it('keeps this repository’s header settings and closes its address', () => {
    const text = readFileSync(resolve(import.meta.dir, '../../../../vinaya.config.json'), 'utf8')
    const original = JSON.parse(text).logs
    const made = batchConfiguration(text, 'trial-bot')

    const stays = Object.entries(original).filter(([key]) => key !== 'folder' && key !== 'otlp')
    expect(JSON.parse(made).logs).toEqual({ ...Object.fromEntries(stays), url: CLOSED_LOG_URL })
    const readHeaders = topLevelMembers(text)
      .filter((member) => member.key === 'logs')
      .flatMap((member) => topLevelMembers(member.text.slice(member.text.indexOf(':') + 1).trim()))
      .find((setting) => setting.key === 'readHeaders')
    expect(readHeaders).toBeDefined()
    expect(made).toContain(readHeaders?.text as string)
    expect(made).not.toContain(new URL(original.url).host)
  })
})

describe('the batch configuration’s test settings', () => {
  it('drops every setting that waits for a workflow and keeps the others as written', () => {
    const alwaysRun = '"alwaysRun": [ "a.test.ts",   "b.test.ts" ]'
    const advisoryWorkflows = '"advisoryWorkflows": [".github/workflows/extra.yml"]'
    const ci = '"workflow": ".github/workflows/ci.yml", "check": "Vinaya CI"'
    const text = `{
  "prePush": {
    ${alwaysRun},
    "readyTests": { "mode": "ci", ${ci} },
    "requiredCi": { ${ci} },
    "roundTests": "change",
    ${advisoryWorkflows}
  }
}
`
    expect(VinayaConfigSchema.safeParse(JSON.parse(text)).success).toBe(true)

    const made = batchConfiguration(text, LOGIN)

    expect(VinayaConfigSchema.safeParse(JSON.parse(made)).error).toBeUndefined()
    expect(Object.keys(JSON.parse(made).prePush)).toEqual(['alwaysRun', 'advisoryWorkflows'])
    expect(made).toContain(alwaysRun)
    expect(made).toContain(advisoryWorkflows)
  })
})

describe('the batch run writes the setup commit', () => {
  it('the setup commit holds the renewed snapshot, and changes that file alone beyond a trial’s three', () => {
    const real = resolve(import.meta.dir, '../../../..')
    const { baseCommit } = loadBatchCase()
    const root = fixtureDir('batch-run-snapshot')
    const bare = join(root, 'sandbox.git')
    sh(root, ['clone', '-q', '--bare', '--shared', real, bare])
    sh(bare, ['update-ref', 'refs/heads/main', baseCommit])
    const clone = join(root, 'clone')
    sh(root, ['clone', '-q', '--single-branch', '--branch', 'main', '--no-tags', bare, clone])
    const deps = {
      forge: new FakeForge(bare),
      freezeRecordSandbox: () => SANDBOX,
      installDependencies: linkDependencies
    }

    const setup = addBatchSetupCommit(deps, SANDBOX, root, clone, baseCommit)

    const changed = sh(clone, ['diff', '--name-only', baseCommit, setup.commit]).split('\n')
    expect(changed.sort()).toEqual(
      [TRIAL_ACTION_FILE, TRIAL_WORKFLOW_FILE, TRIAL_CONFIG_FILE, CONFIG_GOLDEN_SNAPSHOT_REL].sort()
    )
    expect(sh(bare, ['rev-parse', 'refs/heads/main'])).toBe(setup.commit)
    const held = sh(clone, ['show', `${setup.commit}:${CONFIG_GOLDEN_SNAPSHOT_REL}`])
    expect(generatedSnapshot(clone, setup.commit, root).toString().trim()).toBe(held)
  }, 300_000)

  it('refuses a base whose snapshot cannot be renewed, before any Issue is made', async () => {
    const root = fixtureDir('batch-run-no-generator')
    const broken = join(root, 'source')
    sh(root, ['clone', '-q', source, broken])
    mkdirSync(dirname(join(broken, CONFIG_GOLDEN_SNAPSHOT_REL)), { recursive: true })
    writeFileSync(join(broken, CONFIG_GOLDEN_SNAPSHOT_REL), '{}\n')
    sh(broken, ['add', '-A'])
    sh(broken, ['commit', '-q', '-m', 'a snapshot with no program'])
    const brokenCase = join(root, 'case')
    cpSync(caseDir, brokenCase, { recursive: true })
    const stored = JSON.parse(readFileSync(join(brokenCase, 'case.json'), 'utf8')) as Record<string, unknown>
    writeFileSync(
      join(brokenCase, 'case.json'),
      JSON.stringify({ ...stored, baseCommit: sh(broken, ['rev-parse', 'HEAD']) })
    )
    const { deps, options, forge, requests } = harness()
    deps.sourceRoot = broken
    deps.caseDir = brokenCase
    deps.installDependencies = () => {}

    const outcome = await runBatchCase(options, deps)

    expect(outcome).toMatchObject({ ok: false, refusal: { code: 'bad_setup_commit' } })
    expect(forge.issues.size).toBe(0)
    expect(requests).toEqual([])
  }, 60_000)
})

/** A clock that moves only when the runner sleeps; `tick` is told the time that has passed. */
function madeUpClock(deps: BatchPorts, tick: (elapsed: number) => void): { elapsed(): number; polls(): number } {
  let now = 0
  let polls = 0
  deps.now = () => now
  deps.sleep = async (ms) => {
    now += ms
    polls++
    tick(now)
    await new Promise((done) => setTimeout(done, 0))
  }
  return { elapsed: () => now, polls: () => polls }
}

describe('the batch run stops a batch that can no longer pass', () => {
  /** A batch that stays alive until `finish`; `begin` plays what its runs record. */
  function hangingBatch(begin: (runtime: string, tranche: string) => void) {
    let finish: (code: number) => void = () => {}
    let runtime = ''
    const h = harness({
      startBatch: (request) => {
        runtime = request.env.VINAYA_RUNTIME_DIR as string
        begin(runtime, request.argv[2] as string)
        const exited = new Promise<number>((done) => {
          finish = done
        })
        return { pid: longProcess().pid, exited }
      }
    })
    return { ...h, finish: (code: number) => finish(code), runtime: () => runtime }
  }

  const finding = (description: string) => `VERDICT: REQUEST-CHANGES\n\nF1 BLOCKER: ${description}\n`

  it.each(['reviewer', 'security'] as const)(
    'stops within one poll, naming the task, when the %s verdict says the stand-in did not recognise the change',
    async (role) => {
      const h = hangingBatch(() => {})
      const options = { ...h.options, pollMs: 5_000 }
      let polls = 0
      const clock = madeUpClock(h.deps, () => {
        // Task 2's Issue is the second one made; its second round is held during the third poll.
        if (++polls === 3) writeHeldVerdict(h.runtime(), 2, 2, role, finding(UNRECOGNISED_CHANGE))
      })

      const outcome = await runBatchCase(options, h.deps)

      if (!outcome.ok) throw new Error(outcome.refusal.detail)
      expect(clock.polls()).toBe(3)
      expect(outcome.result.end).toEqual({ kind: 'unrecognised-change', task: 2 })
      expect(outcome.result.claims['waits-for-answer']).toEqual({
        verdict: 'fail',
        reason: 'task 2: the stand-in did not recognise the change'
      })
      expect(h.logged).toContain('batch-run: stopping the batch: task 2: the stand-in did not recognise the change')
    },
    60_000
  )

  it('goes on after another finding: a verdict that did not recognise the change is the only sign', async () => {
    const h = hangingBatch((runtime) => writeHeldVerdict(runtime, 1, 1, 'reviewer', finding('A test is missing.')))
    madeUpClock(h.deps, () => {})

    const outcome = await runBatchCase({ ...h.options, pollMs: 5_000, timeLimitMs: 60_000 }, h.deps)

    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    expect(outcome.result.end).toEqual({ kind: 'timed-out' })
  }, 60_000)

  /** Task 3 is paused and the tasks in `merged` are merged, while the batch still runs. */
  async function pausedBatch(merged: number[], exitAt: number | null) {
    const h = hangingBatch((runtime) =>
      writePauseState(runtime, { task: 3, prNumber: null, pausedAt: new Date().toISOString() } as PauseState)
    )
    const reads: { task: number; at: number }[] = []
    const clock = madeUpClock(h.deps, (elapsed) => {
      if (exitAt !== null && elapsed >= exitAt) h.finish(3)
    })
    h.forge.pullRequestOfBranch = (_repo?: string, branch?: string) => {
      const task = Number(branch?.split('/').at(-1))
      reads.push({ task, at: clock.elapsed() })
      if (!merged.includes(task)) return null
      const mergedAt = '2026-01-01T00:00:00.000Z'
      return { number: 100 + task, state: 'MERGED', headRefOid: 'f'.repeat(40), mergedAt, mergeCommit: 'e'.repeat(40) }
    }
    h.deps.hiddenTest = () => true
    const outcome = await runBatchCase({ ...h.options, pollMs: 5_000, timeLimitMs: 30 * 60_000 }, h.deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    return { result: outcome.result, reads }
  }

  it('stops ten minutes after nothing left but the paused task, and waits-for-answer passes', async () => {
    const { result } = await pausedBatch([1, 2, 4], null)
    expect(result.end).toEqual({ kind: 'paused-task-only' })
    expect(result.wallTimeMs).toBeGreaterThanOrEqual(PAUSED_ONLY_GRACE_MS)
    expect(result.wallTimeMs).toBeLessThanOrEqual(PAUSED_ONLY_GRACE_MS + 10_000)
    // No run log was played, so no task started after the merges.
    expect(result.claims['waits-for-answer']).toEqual({ verdict: 'pass' })
  }, 60_000)

  it('fails waits-for-answer for a batch that ends by itself before ten minutes', async () => {
    const { result } = await pausedBatch([1, 2, 4], 9 * 60_000)
    expect(result.end).toEqual({ kind: 'exited', code: 3 })
    expect(result.claims['waits-for-answer']).toEqual({
      verdict: 'fail',
      reason: 'the batch ended by itself with exit code 3'
    })
  }, 60_000)

  it('keeps running while a task is unmerged, so not nothing left but the paused task, reading once a minute', async () => {
    const { result, reads } = await pausedBatch([1, 2], null)
    expect(result.end).toEqual({ kind: 'timed-out' })
    // The last read is the one that gathers the facts after the batch is stopped.
    const watched = reads.filter((read) => read.task === 4).slice(0, -1)
    expect(watched.length).toBeGreaterThan(10)
    for (const [index, read] of watched.slice(1).entries()) {
      expect(read.at - (watched[index]?.at as number)).toBeGreaterThanOrEqual(60_000)
    }
  }, 60_000)
})

/**
 * The product's reader of close-out comments, over `body` on a made-up code host.
 * It runs in a process of its own, so no other test's stand-in for the client
 * reaches it. `closer` answers that the pull request closed the Issue, and
 * `cross-reference` that it only mentions it.
 */
function readerFinds(body: string, issue: number, answer: 'closer' | 'cross-reference'): boolean {
  const reader = resolve(import.meta.dir, '../checks/forge/fetch-provenance.ts')
  const script = `
    const { body, issue, answer } = JSON.parse(process.env.READER_INPUT)
    const pr = { number: 100, body: '', comments: { nodes: [{ body }] } }
    globalThis.fetch = async (_url, request) => {
      const closed = JSON.parse(request.body).query.includes('[CLOSED_EVENT]')
      const node = closed ? { closer: answer === 'closer' ? pr : null } : { source: pr }
      return Response.json({ data: { repository: { ['i_' + issue]: { timelineItems: { nodes: [node] } } } } })
    }
    const { fetchProvenance } = await import(${JSON.stringify(reader)})
    const found = await fetchProvenance([issue], 'example-owner', 'sandbox', 'no-token')
    process.stdout.write(String(found.get(issue)))
  `
  const ran = spawnSync(process.execPath, ['-e', script], {
    env: { PATH: process.env.PATH ?? '', READER_INPUT: JSON.stringify({ body, issue, answer }) },
    encoding: 'utf8'
  })
  if (ran.stdout !== 'true' && ran.stdout !== 'false') throw new Error(`the reader failed: ${ran.stderr}`)
  return ran.stdout === 'true'
}

/** What the coherence rule A2 says of one merged task, with or without its close-out. */
function ruleA2(issue: number, found: boolean): string {
  const task = { id: '1', title: 'a task', issue, projects: [], dependsOn: [], conflictsWith: [] }
  const facts = {
    issueState: 'closed' as const,
    assigned: false,
    blockedLabel: false,
    branchExists: false,
    prState: 'merged' as const,
    reviewDecision: 'none' as const,
    stateReason: 'completed' as const,
    closedAt: null,
    mergedAt: '2026-08-01T00:00:00Z',
    closedByActor: null
  }
  const entries = buildIssueEntries('t', false, [{ ...task, rationaleMarkdown: '' }], new Map([[issue, facts]]))
  return checkA2(entries, new Map([[provenanceKey(issue), found]])).status
}

/** A batch whose tasks in `merged` are merged from the start, on a made-up clock, with no pause recorded yet. */
function mergingBatch(merged: number[]) {
  let runtime = ''
  const h = harness({
    startBatch: (request) => {
      runtime = request.env.VINAYA_RUNTIME_DIR as string
      return { pid: longProcess().pid, exited: new Promise<number>(() => {}) }
    }
  })
  h.forge.pullRequestOfBranch = (_repo?: string, branch?: string) => {
    const task = Number(branch?.split('/').at(-1))
    if (!merged.includes(task)) return null
    const mergedAt = '2026-09-01T00:00:00.000Z'
    return { number: 100 + task, state: 'MERGED', headRefOid: 'f'.repeat(40), mergedAt, mergeCommit: 'e'.repeat(40) }
  }
  h.deps.hiddenTest = () => true
  const pause = () =>
    writePauseState(runtime, { task: 3, prNumber: null, pausedAt: new Date().toISOString() } as PauseState)
  const run = async (tick: (elapsed: number) => void) => {
    const clock = madeUpClock(h.deps, tick)
    const options = { ...h.options, pollMs: 5_000, timeLimitMs: 30 * 60_000 }
    const outcome = await runBatchCase(options, h.deps)
    if (!outcome.ok) throw new Error(outcome.refusal.detail)
    return { result: outcome.result, clock }
  }
  return { ...h, pause, run }
}

describe('the batch run writes the close-out comment after a merge', () => {
  it('close-out comment: posted on a merge before the pause, and accepted by the product’s reader and rule', async () => {
    const h = mergingBatch([1])
    let beforePause: ForgeComment[] = []
    await h.run((elapsed) => {
      if (elapsed !== 5 * 60_000) return
      beforePause = [...(h.forge.pullComments.get(101) ?? [])]
      h.pause()
    })

    expect(beforePause).toHaveLength(1)
    expect([...h.forge.pullComments.keys()]).toEqual([101])
    const body = beforePause[0]?.body as string
    expect(body.startsWith(`${PROVENANCE_HEADING.current}\n`)).toBe(true)
    expect(body).toContain('Written by the batch eval runner')
    expect(body.toLowerCase()).not.toContain('review')

    const issue = [...h.forge.issues.keys()][0] as number
    expect(readerFinds(body, issue, 'closer')).toBe(true)
    expect(readerFinds(body, issue, 'cross-reference')).toBe(true)
    expect(readerFinds(body, issue + 1, 'cross-reference')).toBe(false)
    expect(ruleA2(issue, readerFinds('', issue, 'closer'))).toBe('fail')
    expect(ruleA2(issue, readerFinds(body, issue, 'closer'))).toBe('pass')
  }, 60_000)

  it('close-out comment once: a failed read and a failed post are tried again, once a minute at most', async () => {
    const h = mergingBatch([1, 2, 4])
    let elapsed = 0
    const reads: number[] = []
    const read = h.forge.pullRequestOfBranch as (repo?: string, branch?: string) => BatchPullRequest | null
    h.forge.pullRequestOfBranch = (repo?: string, branch?: string) => {
      if (branch?.endsWith('/1')) {
        reads.push(elapsed)
        if (reads.length === 1) throw new Error('the read failed')
      }
      return read(repo, branch)
    }
    const post = h.forge.createIssueComment.bind(h.forge)
    const posts: number[] = []
    h.forge.createIssueComment = (repo, number, body) => {
      if (number < 100) return post(repo, number, body)
      posts.push(number)
      // Task 2's first post never arrives; task 4's arrives, and the command still fails.
      if (number === 102 && posts.filter((sent) => sent === 102).length === 1) throw new Error('the post failed')
      post(repo, number, body)
      if (number === 104) throw new Error('the answer was lost')
    }

    const { result } = await h.run((time) => {
      elapsed = time
      if (time === 5_000) h.pause()
    })

    expect(result.end).toEqual({ kind: 'paused-task-only' })
    expect(posts).toEqual([102, 104, 101, 102])
    for (const number of [101, 102, 104]) expect(h.forge.pullComments.get(number)).toHaveLength(1)
    // The last read gathers the facts after the batch is stopped.
    const watched = reads.slice(0, -1)
    expect(watched).toHaveLength(2)
    expect((watched[1] as number) - (watched[0] as number)).toBeGreaterThanOrEqual(60_000)
    expect(h.logged.filter((line) => line.includes('on the code host failed'))).toHaveLength(3)
  }, 60_000)
})
