import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { compileFlow, type StepsFlow } from '@attalabs/vinaya-engine'
import { parse } from 'yaml'
import { DEFAULT_REVIEW_POLICY, type ReviewPolicy } from '../tools/task-contract/review-policy'
import { objectivesVersion } from '../tools/task-contract/objectives'
import { readManifest } from '@harness/kernel/connectors/checkpoint/control-store/index'
import type { SpawnedProcessLike } from '@attalabs/vinaya-engine'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import type { Tracker } from '@harness/kernel/adapters/tracker/tracker'
import { engineTracker } from '../bin/run-engine'
import { briefMarkerFor } from '../tools/task-contract/brief-validation'
import {
  confidentTurn,
  keepLogLocal,
  QUIET_FORGE_GATES,
  SCENARIO_ENV_KEYS,
  testForge,
  useRuntimeDir,
  testSides
} from './round-fakes'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import {
  clearDriverLock,
  pauseMarker,
  readPauseState,
  renderPauseComment,
  sanitizePublicPauseDetail,
  shownPauseDetail,
  writePauseState
} from '../loops/dev-review/driver/pause-resume'
import { pauseCauseOf } from '../executing/pause-cause'
import {
  isForgeOutagePauseDetail,
  isRateLimitPauseDetail,
  isUsageLimitPauseDetail,
  spendsInfrastructureRetry
} from '../loops/dev-review/driver/round-assess'
import { controlStoreRootFor, heldVerdictPath } from '../loops/dev-review/driver/reviewer-dispatch'
import { MAX_INFRASTRUCTURE_RETRIES } from '../loops/dev-review/driver/round-assess'
import { cleanupAllReviewerIsolationArtifacts } from '../loops/dev-review/driver/reviewer-isolation'
import { readUnpushedWorkDetail } from '../loops/dev-review/driver/unpushed-work'
import { engineDeveloperOperations } from '../loops/dev-review/actions/engine-developer-operations'
import {
  liveTaskInput,
  readUnpublishedWork,
  renderedFlowPath,
  runDirectory,
  runEngine,
  type Agent,
  type EngineForge,
  type RunTrace
} from '../bin/run-engine'
import { claimResume, liveResumeDeps, type ResumeDeps } from '../bin/run-lifecycle'
import {
  appendRefusalReceipt,
  createActions,
  readinessCauseOf,
  readRefusalReceipts,
  refusalLedgerPath,
  repairFindingRecorded,
  type TaskInput
} from '../executing/actions'
import { initialLoopState } from '../tools/dev-review-policy/types'
import { engineRateLimitPauseDetail, FORGE_OUTAGE_PAUSE_DETAIL } from '../loops/dev-review/driver/round-assess'
import {
  isInBriefQuestionRejection,
  isWidenNotNeededRejection,
  offersWidenSurface,
  rulingRequestPaths,
  WIDEN_NOT_NEEDED_FAILURE,
  newestRoundRefusalIsOutage,
  newestRoundRefusalWaitsForReset,
  roundWaitsSpent,
  routeBlocker,
  tallyRefusals,
  type RefusalReceipt,
  UNSUPPORTED_BLOCKER_MARK,
  validateDeveloperTurnResult
} from '../executing/developer/developer-turn-result'
import { uncausedRedCheckSentence } from '../loops/dev-review/v2/v2-actions'
import type { DeveloperPromptFacts } from '../executing/developer-prompt'
import { liveHandoffDeps, type HandoffDeps } from '../executing/handoff'

// The round decisions of the Engine Flow's actions, each driven end to end on the real runner, Flow and bound
// actions: a real git repository and worktree, a stand-in check command, a file-backed fake forge and
// vendor-shaped stub agents. Every decision is the shared assessment's; these tests only arrange the inputs and
// read what the run did. Each case runs once with the Claude stub agent and once with the Codex stub agent.

const PROCESS = loadProcess(resolve(import.meta.dir, '..'), { flow: 'v1' })
const AGENTS: readonly Agent[] = ['claude', 'codex']

test('a red required check names the way out for a failure the change did not cause', () => {
  const sentence = uncausedRedCheckSentence()
  expect(sentence).toContain('change nothing and report the turn completed')
  expect(sentence).toContain('the loop then asks the code host for at most one rerun of the failed jobs')
  expect(sentence).toContain('still red afterwards stops the run')

  // Each of the four red-check send-backs carries it.
  const source = readFileSync(join(import.meta.dir, '../loops/dev-review/v2/v2-actions.ts'), 'utf8')
  const sendBacks = source.split('\n').filter((line) => line.includes('publish the fix with publish_changes'))
  expect(sendBacks).toHaveLength(4)
  for (const line of sendBacks) expect(line).toContain('${uncausedRedCheckSentence()}')

  const route = routeBlocker('test_failure', 'unsupported', { capped: false, repairTried: false })
  const failure = route.route === 'refuse' ? route.failure : ''
  expect(failure).toStartWith('blocker.kind: test_failure ')
  expect(failure).toContain(UNSUPPORTED_BLOCKER_MARK)
  expect(failure).toContain(
    'When this turn answers a red required check whose failure your change did not cause, change nothing and report the turn completed'
  )
})
const TASK = 7
const BRANCH = 'task/issue-7'
const PR = 70
const ROLES = ['developer', 'code-reviewer', 'security-reviewer'] as const
type Role = (typeof ROLES)[number]

/** What one stub agent launch does: its structured output (undefined for none), its exit code, its side effects. */
interface Launch {
  output?: unknown
  exitCode?: number
  /** Runs before the output is delivered, with the prompt the launch was given. */
  act?: (prompt: string) => void
}

interface Scenario {
  /** When set, the task is read from this tracker through the Engine's own task interface, not from stand-ins. */
  memoryTask?: Tracker
  /** When set, the open pull request reads conflicting, in the files this answers at each read. */
  conflictFiles?: () => string[]
  /** The gate results in turn; the last repeats. */
  gates?: Array<{ code: number; output: string }>
  policy?: Partial<ReviewPolicy>
  clock?: { elapsedMs: number; byPhaseMs: Record<string, number> }
  /** The Developer's launches in turn, by attempt (1-based); the default publishes a new head and reports confidence 90. */
  developer?: (attempt: number, world: World) => Launch
  /** A reviewer's launches, by role and attempt; the default approves every objective, bound to its prompt. */
  reviewer?: (role: Role, attempt: number, world: World, prompt: string) => Launch | 'approve' | 'request-changes'
  /** Runs after the named step's action, with the world. */
  after?: Partial<Record<string, (world: World) => void>>
  /** Infrastructure retries an earlier pause of the task already spent. */
  priorRetries?: number
  /** A run that finds the pull request already open, at this review round. */
  attachAtRound?: number
}

interface World {
  repo: string
  worktree: string
  runtimeDir: string
  /** The branch head on the fake remote. */
  remote: string
  rulingOrdinal: number
  objectives: Array<{ id: string; text: string }>
  /** The Developer opens the pull request on its first turn: none is open before it. */
  prOpen: boolean
  git: (...args: string[]) => string
  /** Commits a change in the worktree and, when `push` is set, moves the remote head to it. */
  commit: (push: boolean) => string
}

interface Observed {
  findingSchemas: Array<{ items: { enum?: string[] }; maxItems: number }>
  /** Whether each launch schema's completed shape names `assumptions`: flow v1 launches name none. */
  assumptionFields: boolean[]
  /** Whether each launch schema's completed shape names `contestedFindings`: flow v1 launches name none. */
  contestFields: boolean[]
  trace: RunTrace
  world: World
  spawns: Record<Role, number>
  prompts: Record<Role, string[]>
  launchDirectories: Record<Role, string[]>
  sessionIds: Record<Role, string[]>
  /** Every Log event the run wrote, as `<kind>/<event>`. */
  events: string[]
  rawEvents: Array<Record<string, unknown>>
  /** The recorded result of each step, in the order the steps ran. */
  steps: Array<{ node: string; exitCode: number; stdout: string }>
  markers: string[]
  published: Array<Record<string, unknown>>
  gateRuns: number
  outcome: string
}

const confident = (confidence: number | undefined, addressed: string[] = []) => ({
  turnResult: {
    schemaVersion: 1,
    status: 'completed',
    summary: 'Done.',
    ...(confidence === undefined ? {} : { confidence }),
    confidenceExplanation: 'Stub result.',
    addressedFindingIds: addressed,
    sourceUses: [],
    reportedChecks: null
  }
})

const handoffIds = (prompt: string): string[] => [
  ...new Set([...prompt.matchAll(/^- (R\d+-(?:CR|SEC)-\d+)(?::|$)/gm)].map((m) => m[1]!))
]

/** The CLI-shaped child a vendor launches: its stream is delivered after the executor closes stdin. */
function stubChild(agent: Agent, sessionId: string, launch: (prompt: string) => Launch): SpawnedProcessLike {
  const closeListeners: Array<(code: number | null) => void> = []
  let stdout: ((chunk: string) => void) | undefined
  let prompt = ''
  return {
    stdin: {
      write: (chunk: string) => {
        prompt += chunk
      },
      end: () => {
        setTimeout(() => {
          const { output, exitCode = 0, act } = launch(prompt)
          act?.(prompt)
          const lines =
            agent === 'claude'
              ? [
                  { type: 'system', session_id: sessionId },
                  ...(output === undefined
                    ? []
                    : [{ type: 'result', session_id: sessionId, structured_output: output }])
                ]
              : [
                  { type: 'thread.started', thread_id: sessionId },
                  ...(output === undefined
                    ? []
                    : [{ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(output) } }]),
                  { type: 'turn.completed' }
                ]
          if (exitCode === 0) for (const line of lines) stdout?.(`${JSON.stringify(line)}\n`)
          for (const listener of closeListeners) listener(exitCode)
        }, 0)
      }
    },
    stdout: { on: (_event, listener) => (stdout = listener as (chunk: string) => void) },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') closeListeners.push(listener)
    }) as SpawnedProcessLike['on'],
    kill: () => {
      for (const listener of closeListeners) listener(null)
    }
  } as SpawnedProcessLike
}

function roleOf(agent: Agent, args: readonly string[], env: Record<string, string | undefined> | undefined): Role {
  const marker =
    agent === 'claude' ? (args[args.indexOf('--settings') + 1] ?? '') : `${env?.CODEX_HOME ?? ''}/role-settings.json`
  const role = ROLES.find((name) => marker.includes(`/generated/${name}/`))
  if (role === undefined) throw new Error(`unrecognized ${agent} launch: ${marker}`)
  return role
}

/** A reviewer's result bound to the head and manifest its prompt names, as a live reviewer binds it. */
function review(role: Role, prompt: string, world: World, changes: boolean | string, objectiveIds?: string[]) {
  const binding = /headSha (\S+), and manifestDigest (\S+)\./.exec(prompt)
  return {
    reviewResult: {
      schemaVersion: 1,
      role,
      status: 'completed',
      headSha: binding?.[1] ?? 'unbound',
      manifestDigest: binding?.[2] ?? 'unbound',
      summary: 'Stub review.',
      findings: changes
        ? [
            {
              severity: 'BLOCKER',
              file: 'sample.ts',
              line: 1,
              description: typeof changes === 'string' ? changes : 'a blocking finding to address'
            }
          ]
        : [],
      objectiveResults: (objectiveIds ?? world.objectives.map((o) => o.id)).map((id) => ({
        id,
        status: 'MET',
        evidence: 'sample.ts implements the behavior.'
      }))
    }
  }
}

const savedEnv: Record<string, string | undefined> = {}
const roots: string[] = []
beforeAll(() => {
  for (const key of ['CODEX_HOME', ...SCENARIO_ENV_KEYS]) savedEnv[key] = process.env[key]
  const home = fixtureDir('round-decisions-codex-')
  writeFileSync(join(home, 'auth.json'), '{}\n')
  process.env.CODEX_HOME = home
  keepLogLocal()
})
afterAll(() => {
  // Best-effort: a reviewer's read-only candidate copy is cleared first, as the runner clears it.
  for (const root of roots) {
    cleanupAllReviewerIsolationArtifacts(join(root, 'runtime'), TASK)
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    } catch {}
  }
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  useRuntimeDir(null)
})

async function run(agent: Agent, scenario: Scenario = {}): Promise<Observed> {
  const root = fixtureDir('round-decisions-')
  roots.push(root)
  const runtimeDir = join(root, 'runtime')
  mkdirSync(runtimeDir)
  useRuntimeDir(runtimeDir)
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'sample.ts'), 'export const value = 1\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  const worktree = join(repo, '.worktrees', BRANCH)
  git('worktree', 'add', '-q', '-b', BRANCH, worktree)
  let commits = 0
  const world: World = {
    repo,
    worktree,
    runtimeDir,
    remote: git('rev-parse', 'HEAD'),
    rulingOrdinal: 0,
    objectives: [{ id: 'O1', text: 'Do the thing.' }],
    prOpen: false,
    git: (...args) => git('-C', worktree, ...args),
    commit: (push) => {
      commits += 1
      writeFileSync(join(worktree, 'sample.ts'), `export const value = ${commits + 1}\n`)
      git('-C', worktree, 'commit', '-q', '-am', `change ${commits}`)
      const head = git('-C', worktree, 'rev-parse', 'HEAD')
      if (push) world.remote = head
      return head
    }
  }
  // The stand-in check command the real gate step runs, with the next result in turn.
  const gates = join(root, 'gates.json')
  const gateCli = join(root, 'gate.ts')
  writeFileSync(gates, JSON.stringify(scenario.gates ?? [{ code: 0, output: 'checks passed' }]))
  writeFileSync(
    gateCli,
    `const all = await Bun.file(${JSON.stringify(gates)}).json(); const [next] = all; if (all.length > 1) await Bun.write(${JSON.stringify(gates)}, JSON.stringify(all.slice(1))); await Bun.write(${JSON.stringify(join(root, 'gate-runs'))}, String(Number(await Bun.file(${JSON.stringify(join(root, 'gate-runs'))}).text().catch(() => '0')) + 1)); console.log(next.output); process.exit(next.code)\n`
  )
  const policy: ReviewPolicy = { ...DEFAULT_REVIEW_POLICY, ...scenario.policy }
  const brief = `# Frozen brief\n\n## Objectives\n\nO1. Do the thing.\n\n**Revision:** ${world.remote}\n`
  const published: Array<Record<string, unknown>> = []
  const markers: string[] = []
  const { forge, tracker } = testSides({
    checkTaskDispatchReadiness: () => ({ ready: true, output: 'ready' }),
    createTaskWorktree: () => worktree,
    findOpenPrForBranch: () => (world.prOpen ? { number: PR, branch: BRANCH } : null),
    fetchFrozenBrief: () => brief,
    resolveIssueObjectives: () => ({
      objectives: world.objectives,
      text: world.objectives.map((o) => `${o.id}. ${o.text}`).join('\n'),
      version: objectivesVersion(world.objectives),
      edit: null
    }),
    fetchNewestRulingOrdinal: () => world.rulingOrdinal,
    fetchNewestIssueRulingOrdinal: () => 0,
    fetchSourceRevision: () => 'revision',
    fetchCiConclusion: () => 'green',
    ...QUIET_FORGE_GATES,
    ...(scenario.conflictFiles
      ? {
          fetchMergeableState: () => (world.prOpen ? 'CONFLICTING' : 'MERGEABLE'),
          fetchConflictingFiles: scenario.conflictFiles
        }
      : {}),
    fetchIssueRulingsAfterBrief: () => [],
    fetchRulings: () => [],
    fetchLoopHistory: () => ({
      rounds: [],
      totalWallMs: 0,
      totalFilesChanged: 0,
      summaryUrl: null,
      reviewGate: 'unknown',
      journalFinalized: null
    }),
    resolveHead: () => world.remote,
    resolveParentBranch: () => 'main',
    resolveDeveloperDoctrineText: () => Promise.resolve('Execute the frozen brief.'),
    prBody: () => `Closes #${TASK}`,
    pullRequestView: () => ({ number: PR, body: `Closes #${TASK}`, headRefOid: world.remote, state: 'OPEN' }),
    publishRound: (_runtime, input) => void published.push(input as unknown as Record<string, unknown>)
  })
  if (scenario.memoryTask) {
    await scenario.memoryTask.createTask({ title: 'A test task', body: brief })
    // A posted brief closes its objectives with the next heading, which is where the reader stops.
    const posted = brief.replace('**Revision:**', '## Pre-flight\n\n**Revision:**')
    await scenario.memoryTask.postComment(String(TASK), `${briefMarkerFor(1)}\nBrief hash: x\n${posted}`)
  }
  const memory = scenario.memoryTask
  const task = await liveTaskInput({ task: TASK, agent, dryRun: false }, repo, runtimeDir, 'round-decisions', {
    fetchLabels: () => [],
    fetchTitle: () => 'A test task',
    policy: () => policy,
    forge,
    tracker: memory ? engineTracker(async () => memory) : tracker,
    repository: 'attalabs/round-decisions'
  })
  task.checkProgram = gateCli
  task.bound = {
    ...task.bound,
    protectedChangeRefusal: async () => null,
    localGateControl: () => ({ control: 'local-gate', active: true, detail: '', remedy: '' }),
    probeAgentSandbox: async () => ({ ok: true }),
    // The security-scan command is the default branch's trust-anchor config: none is declared here, so no read of the real GitHub.
    resolveSecurityScanCommand: () => null
  }
  if (scenario.clock) task.clock = scenario.clock
  if (scenario.attachAtRound !== undefined) {
    world.prOpen = true
    task.seedRound?.(scenario.attachAtRound)
  }
  if (scenario.priorRetries !== undefined)
    writePauseState(runtimeDir, {
      task: TASK,
      round: 1,
      head: world.remote,
      branch: BRANCH,
      prNumber: PR,
      reason: 'infrastructure',
      detail: 'an earlier pause',
      pausedAt: new Date().toISOString(),
      agent,
      infrastructureRetries: scenario.priorRetries
    })
  const steps: Observed['steps'] = []
  const actions: ActionRegistry = Object.fromEntries(
    Object.entries(createActions(task)).map(([name, action]) => [
      name,
      async (context: Parameters<typeof action>[0]) => {
        const result = await action(context)
        steps.push({ node: context.nodeId, exitCode: result.exitCode, stdout: result.stdout ?? '' })
        scenario.after?.[context.nodeId]?.(world)
        return result
      }
    ])
  )
  const handoffDeps: HandoffDeps = {
    ...liveHandoffDeps(() => {}),
    postPauseComment: (_task, _round, _head, _pr, reason) => {
      markers.push(pauseMarker(reason))
      return { attempts: 1, posted: true }
    },
    postIssuePauseComment: async (_task, _branch, _round, reason) => {
      markers.push(pauseMarker(reason))
      return { attempts: 1, posted: true }
    }
  }
  const spawns: Record<Role, number> = { developer: 0, 'code-reviewer': 0, 'security-reviewer': 0 }
  const prompts: Record<Role, string[]> = { developer: [], 'code-reviewer': [], 'security-reviewer': [] }
  const launchDirectories: Record<Role, string[]> = { developer: [], 'code-reviewer': [], 'security-reviewer': [] }
  const sessionIds: Record<Role, string[]> = { developer: [], 'code-reviewer': [], 'security-reviewer': [] }
  const rawEvents: Array<Record<string, unknown>> = []
  const findingSchemas: Observed['findingSchemas'] = []
  const assumptionFields: boolean[] = []
  const contestFields: boolean[] = []
  const facts = (): DeveloperPromptFacts => ({
    cliInvocation: 'bun apps/cli/src/index.ts',
    scratch: '/scratch',
    platform: 'linux',
    brief,
    objectives: { objectives: world.objectives, version: objectivesVersion(world.objectives) },
    rulings: [],
    rulingOrdinal: world.rulingOrdinal,
    policy,
    baseSha: world.remote,
    headSha: world.remote,
    sources: { block: null, evidence: [] },
    round: task.reviewRound(),
    doctrine: 'Execute the frozen brief.',
    issueRulings: [],
    keptWork: null,
    resume: { task: TASK, branch: BRANCH, worktree, remoteHead: world.remote },
    heldReview: null
  })
  const result = await runEngine({
    args: { task: TASK, agent, dryRun: false },
    process: PROCESS,
    repoRoot: repo,
    runtimeDir,
    loopId: 'round-decisions',
    taskInput: task,
    handoffDeps,
    actions,
    sink: { log: (event) => void rawEvents.push(event as Record<string, unknown>), drain: async () => {} },
    startHost: async () => ({ close: async () => {} }),
    devToolsContext: {} as never,
    out: () => {},
    developerFacts: async () => facts(),
    spawnFn: (_command, args, options) => {
      const role = roleOf(agent, args, options?.env)
      if (role === 'developer') {
        const inline = args.indexOf('--json-schema')
        const schema = JSON.parse(
          inline === -1 ? readFileSync(args[args.indexOf('--output-schema') + 1]!, 'utf8') : args[inline + 1]!
        )
        findingSchemas.push(schema.properties.turnResult.anyOf[0].properties.addressedFindingIds)
        assumptionFields.push('assumptions' in schema.properties.turnResult.anyOf[0].properties)
        contestFields.push('contestedFindings' in schema.properties.turnResult.anyOf[0].properties)
      }
      spawns[role] += 1
      const attempt = spawns[role]
      const sessionId = `${agent}-${role}-${attempt}`
      launchDirectories[role].push(options?.cwd ?? '')
      sessionIds[role].push(sessionId)
      return stubChild(agent, sessionId, (prompt) => {
        prompts[role].push(prompt)
        if (role === 'developer') {
          world.prOpen = true
          const launch = scenario.developer?.(attempt, world)
          return (
            launch ?? {
              output: confident(90, handoffIds(prompt)),
              act: () => world.commit(true)
            }
          )
        }
        const chosen = scenario.reviewer?.(role, attempt, world, prompt) ?? 'approve'
        if (chosen === 'approve' || chosen === 'request-changes')
          return { output: review(role, prompt, world, chosen === 'request-changes') }
        return chosen
      })
    }
  })
  const trace = JSON.parse(readFileSync(result.tracePath, 'utf8')) as RunTrace
  const gateRuns = existsSync(join(root, 'gate-runs')) ? Number(readFileSync(join(root, 'gate-runs'), 'utf8')) : 0
  return {
    findingSchemas,
    assumptionFields,
    contestFields,
    trace,
    world,
    spawns,
    prompts,
    launchDirectories,
    sessionIds,
    rawEvents,
    events: rawEvents.map((event) => `${String(event.kind)}/${String(event.event)}`),
    steps,
    markers,
    published,
    gateRuns,
    outcome: trace.outcome === 'paused' ? `pause:${trace.pauseReason}` : trace.outcome
  }
}

function camelize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelize)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
        camelize(item)
      ])
    )
  return value
}

/** The records one step left, parsed, in the order it ran. */
const records = (observed: Observed, node: string) =>
  observed.steps.filter((step) => step.node === node).map((step) => JSON.parse(step.stdout) as Record<string, any>)

test("the Engine's unpushed-work operation is the shared reader itself", () => {
  expect(engineDeveloperOperations().readUnpushedWorkDetail).toBe(readUnpushedWorkDetail)
})

test('the Engine runner reads unpushed work with the standalone reader, and nothing for a worktree that is gone', () => {
  const dir = fixtureDir('round-decisions-reader-')
  roots.push(dir)
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      encoding: 'utf8'
    })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  writeFileSync(join(dir, 'draft.ts'), 'draft\n')
  expect(readUnpublishedWork(dir)).toEqual(readUnpushedWorkDetail(dir))
  expect(readUnpublishedWork(dir)?.dirtyFiles).toEqual(['draft.ts'])
  expect(readUnpublishedWork(join(dir, 'missing'))).toBeNull()
})

test("a run asks the remote for the default branch's name once across its rounds, and reads its head fresh each time", async () => {
  const root = fixtureDir('round-decisions-parent-')
  roots.push(root)
  const runtimeDir = join(root, 'runtime')
  mkdirSync(runtimeDir)
  let nameReads = 0
  let headReads = 0
  const task = await liveTaskInput({ task: TASK, agent: 'claude', dryRun: false }, root, runtimeDir, 'parent-once', {
    fetchLabels: () => [],
    fetchTitle: () => 'A test task',
    forge: testForge({
      resolveParentBranch: () => {
        nameReads += 1
        // The first answer fails: a failed resolution is not kept, so the next use asks again.
        if (nameReads === 1) throw new Error('the remote did not answer')
        return 'trunk'
      },
      resolveHead: (branch) => {
        headReads += 1
        return `${branch}@${headReads}`
      }
    })
  })
  const resolveParentHead = task.bound?.resolveParentHead
  if (!resolveParentHead) throw new Error('the Engine runner binds no parent-head reader')
  expect(() => resolveParentHead()).toThrow('the remote did not answer')
  const heads: string[] = []
  for (let round = 0; round < 3; round++) {
    heads.push(resolveParentHead(), resolveParentHead())
    task.seedRound?.(round + 2)
  }
  expect(task.reviewRound?.()).toBe(4)
  // One failed read, then one that answered; never again for the rest of the run.
  expect(nameReads).toBe(2)
  expect(heads).toEqual(['trunk@1', 'trunk@2', 'trunk@3', 'trunk@4', 'trunk@5', 'trunk@6'])
})

for (const agent of AGENTS) {
  test(`a whole round runs with an in-memory tracker behind the task interface (${agent})`, async () => {
    // The Principal list is read from the default branch through `gh`: a stand-in answers that one read.
    const bin = fixtureDir('round-decisions-gh-')
    const config = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${config}'\n`, { mode: 0o755 })
    const savedPath = process.env.PATH
    process.env.PATH = `${bin}:${savedPath ?? ''}`
    try {
      const memory = createMemoryTracker({ user: 'daniboomerang', reference: () => String(TASK) })
      const observed = await run(agent, { memoryTask: memory })
      expect(observed.outcome).toBe('completed')
      expect(observed.published).toHaveLength(1)
      expect(observed.prompts['code-reviewer'][0]).toContain('Do the thing.')
      expect(observed.prompts['security-reviewer'][0]).toContain('Do the thing.')
    } finally {
      process.env.PATH = savedPath
    }
  }, 60_000)

  test(`launch schemas follow each review handoff (${agent})`, async () => {
    const observed = await run(agent, {
      policy: { maxRounds: 4 },
      reviewer: (role, attempt, world, prompt) =>
        role === 'code-reviewer' && attempt <= 3
          ? { output: review(role, prompt, world, `distinct blocking finding ${attempt}`) }
          : 'approve'
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.findingSchemas.map((schema) => schema.items.enum ?? [])).toEqual([
      [],
      ['R1-CR-1'],
      ['R2-CR-1'],
      ['R3-CR-1']
    ])
    expect(observed.findingSchemas.map((schema) => schema.maxItems)).toEqual([0, 1, 1, 1])
    // Flow v1 keeps its contract: results without assumptions are accepted, and no launch asks for the field.
    expect(observed.assumptionFields).toEqual([false, false, false, false])
    // The same for contests: flow v1 launches name no contest field and the loop spends no reviewed budget.
    expect(observed.contestFields).toEqual([false, false, false, false])
    const state = records(observed, 'assess-round')[0]?.state as { config: { reviewedBudgets?: unknown } }
    expect(state.config.reviewedBudgets).toBeUndefined()
  })

  describe(`contested findings: the shared result contract (${agent})`, () => {
    const contest = { findingId: 'R1-CR-1', file: 'sample.ts', line: 1 }
    const completed = (extra: Record<string, unknown>) => ({
      turnResult: {
        schemaVersion: 1,
        status: 'completed',
        summary: 's',
        confidence: 90,
        confidenceExplanation: 'e',
        addressedFindingIds: [],
        sourceUses: [],
        reportedChecks: null,
        assumptions: [],
        ...extra
      }
    })
    const context = {
      knownFindingIds: ['R1-CR-1', 'R1-CR-2'],
      requiredSources: [],
      permissibleDecisions: [],
      allowContests: true
    }

    test('a contest of a handed-over finding by id, file and line is accepted where the flow allows it', () => {
      expect(validateDeveloperTurnResult(completed({ contestedFindings: [contest] }), context).ok).toBe(true)
      expect(validateDeveloperTurnResult(completed({ contestedFindings: [] }), context).ok).toBe(true)
      // A result with no field reads as no contest.
      expect(validateDeveloperTurnResult(completed({}), context).ok).toBe(true)
    })

    test('an unknown id, a repeated id, an addressed id, a prose field and an outside path are each refused', () => {
      const refused = (value: unknown, ctx = context) => {
        const result = validateDeveloperTurnResult(value, ctx)
        return result.ok ? '' : result.errors.join(' | ')
      }
      expect(refused(completed({ contestedFindings: [{ ...contest, findingId: 'R2-CR-1' }] }))).toContain(
        'unknown finding id'
      )
      expect(refused(completed({ contestedFindings: [contest, contest] }))).toContain('contested twice')
      expect(refused(completed({ addressedFindingIds: ['R1-CR-1'], contestedFindings: [contest] }))).toContain(
        'also listed as addressed'
      )
      expect(refused(completed({ contestedFindings: [{ ...contest, reason: 'my justification' }] }))).toContain(
        'reason'
      )
      for (const file of ['../x.ts', '/etc/passwd', 'a//b.ts', './a.ts', 'a\\b.ts'])
        expect(refused(completed({ contestedFindings: [{ ...contest, file }] }))).toContain('repository-relative')
      expect(refused(completed({ contestedFindings: [{ ...contest, line: 0 }] }))).not.toBe('')
      expect(refused(completed({ contestedFindings: [{ ...contest, line: 1.5 }] }))).not.toBe('')
    })

    test('a flow that takes no contest refuses one', () => {
      const result = validateDeveloperTurnResult(completed({ contestedFindings: [contest] }), {
        ...context,
        allowContests: false
      })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.errors.join(' ')).toContain('takes no contest')
    })
  })

  test(`a gate send-back clears findings and validation rejects an earlier ID (${agent})`, async () => {
    const observed = await run(agent, {
      gates: [
        { code: 0, output: 'checks passed' },
        { code: 1, output: 'repair the gate' },
        { code: 0, output: 'checks passed' }
      ],
      reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve'),
      developer: (attempt, world) =>
        attempt === 3
          ? { output: confident(90, ['R1-CR-1']), act: () => world.commit(true) }
          : attempt === 4
            ? { output: confident(90) }
            : { output: confident(90, attempt === 2 ? ['R1-CR-1'] : []), act: () => world.commit(true) }
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.findingSchemas.map((schema) => schema.items.enum ?? [])).toEqual([[], ['R1-CR-1'], [], []])
    expect(observed.findingSchemas.map((schema) => schema.maxItems)).toEqual([0, 1, 0, 0])
    const correction = records(observed, 'validate-developer-output').find(
      (record) => record.sendBack?.kind === 'correction'
    )
    expect(correction?.sendBack.knownFindingIds).toEqual([])
    expect(correction?.sendBack.failures.join(' ')).toContain('unknown finding id "R1-CR-1"')
  })

  describe(`scope questions and blocker routing (${agent})`, () => {
    const context = {
      knownFindingIds: [],
      requiredSources: [],
      permissibleDecisions: ['proceed_as_briefed', 'amend_brief', 'widen_surface', 'supersede_task', 'stop_task']
    }
    const ruling = (decisions: string[]) => ({
      turnResult: {
        schemaVersion: 1,
        status: 'needs_ruling',
        summary: 's',
        rulingRequest: { question: 'q', decisions },
        sourceUses: null
      }
    })

    test('an in-brief question is refused with the decide-and-record instruction; a scope decision is accepted', () => {
      const refused = validateDeveloperTurnResult(ruling(['proceed_as_briefed']), context)
      expect(refused.ok).toBe(false)
      if (!refused.ok) {
        expect(isInBriefQuestionRejection(refused.errors)).toBe(true)
        expect(refused.errors.join(' ')).toContain('record the choice as an assumption')
      }
      expect(validateDeveloperTurnResult(ruling(['proceed_as_briefed', 'widen_surface']), context).ok).toBe(true)
    })

    test('the paths a ruling request names are its backticked repository paths, once each, in order', () => {
      expect(
        rulingRequestPaths('Edit `src/a.ts` and `src/b.ts`?', 'also `src/a.ts`, `..//x/y`, `plain`, `a/../b`')
      ).toEqual(['src/a.ts', 'src/b.ts'])
      expect(rulingRequestPaths('no path here', 's')).toEqual([])
    })

    test('a request offering widen_surface is told apart from one that does not, whatever else it offers', () => {
      expect(offersWidenSurface(['widen_surface'])).toBe(true)
      expect(offersWidenSurface(['proceed_as_briefed', 'widen_surface'])).toBe(true)
      expect(offersWidenSurface(['widen_surface', 'amend_brief', 'stop_task'])).toBe(true)
      expect(offersWidenSurface(['widen_surface', 'supersede_task'])).toBe(true)
      expect(offersWidenSurface(['amend_brief'])).toBe(false)
    })

    test('the widen-not-needed correction tells the Developer to edit and publish, and names the beyond-Surface record', () => {
      expect(isWidenNotNeededRejection([WIDEN_NOT_NEEDED_FAILURE])).toBe(true)
      expect(WIDEN_NOT_NEEDED_FAILURE).toContain('Edit and publish it')
      expect(WIDEN_NOT_NEEDED_FAILURE).toContain('beyond-Surface block')
      expect(WIDEN_NOT_NEEDED_FAILURE).toContain('ask again with amend_brief or supersede_task alone')
    })

    test('a not-ready readiness report supports only the kind it shows', () => {
      expect(readinessCauseOf('dispatch-readiness: NOT READY\nconflicts-with: #12 open')).toBe('conflict_open')
      expect(readinessCauseOf('dispatch-readiness: NOT READY\nnote: no conflict found, worktree dirty')).toBe(
        'preflight_failed'
      )
      expect(readinessCauseOf('dispatch-readiness: NOT READY\nworktree dirty')).toBe('preflight_failed')
    })

    test('a repair finding counts only for its own round, and only as a human_decision refusal', () => {
      const finding = {
        id: 'f',
        kind: 'tool_refusal' as const,
        tool: 'repair_plan',
        disposition: 'human_decision',
        round: 2
      }
      expect(repairFindingRecorded([finding], 2)).toBe(true)
      expect(repairFindingRecorded([finding], 3)).toBe(false)
      expect(repairFindingRecorded([{ ...finding, disposition: 'never' }], 2)).toBe(false)
      expect(repairFindingRecorded([{ ...finding, kind: 'tool_success' as const, disposition: undefined }], 2)).toBe(
        true
      )
      expect(repairFindingRecorded([{ ...finding, tool: 'run_checks', kind: 'tool_success' as const }], 2)).toBe(false)
    })

    test('an unsupported blocker failure carries the mark the refusal ledger charges on', () => {
      const route = routeBlocker('conflict_open', 'unsupported', { capped: false, repairTried: false })
      expect(route.route === 'refuse' && route.failure.includes(UNSUPPORTED_BLOCKER_MARK)).toBe(true)
      expect(routeBlocker('premise_stale', 'unknown', { capped: false, repairTried: true }).route).toBe('pause')
    })

    test('each blocker kind routes on the controller observation, never the claim', () => {
      const idle = { capped: false, repairTried: false }
      expect(routeBlocker('dependency_unmerged', 'confirmed', idle).route).toBe('recover')
      expect(routeBlocker('conflict_open', 'unsupported', idle).route).toBe('refuse')
      expect(routeBlocker('preflight_failed', 'unknown', idle).route).toBe('pause')
      expect(routeBlocker('test_failure', 'unsupported', idle).route).toBe('refuse')
      expect(routeBlocker('premise_stale', 'unknown', idle).route).toBe('refuse')
      expect(routeBlocker('brief_contradicts_code', 'unknown', { capped: false, repairTried: true }).route).toBe(
        'pause'
      )
      expect(routeBlocker('destructive_unauthorized', 'unknown', idle).route).toBe('pause')
      expect(routeBlocker('tooling_unavailable', 'unknown', idle).route).toBe('refuse')
      expect(routeBlocker('tooling_unavailable', 'unknown', { capped: true, repairTried: false }).route).toBe('pause')
    })
  })

  describe(`the red gate is a gate observation (${agent})`, () => {
    test('the same normalized failure twice ends repeat_failure, and no reviewer runs', async () => {
      const observed = await run(agent, {
        // The two failures differ only in their volatile tokens: a duration and a clock time.
        gates: [
          { code: 1, output: 'check failed: sample.test.ts (1200ms) at 10:01:02' },
          { code: 1, output: 'check failed: sample.test.ts (980ms) at 10:04:11' }
        ]
      })
      expect(observed.outcome).toBe('pause:repeat_failure')
      expect(readPauseState(observed.world.runtimeDir, TASK)?.detail).toContain('check failed: sample.test.ts (980ms)')
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns.developer).toBe(2)
      expect(observed.markers).toEqual([pauseMarker('repeat_failure')])
      expect(observed.events).toContain('dev_review_loop/stop_condition_met')
    })

    test('an unreviewed round is recorded with its reason, and the round starts once', async () => {
      const observed = await run(agent, {
        gates: [
          { code: 1, output: 'check failed: lint' },
          { code: 0, output: 'checks passed' }
        ]
      })
      expect(observed.outcome).toBe('completed')
      const [red] = records(observed, 'assess-gate')
      expect(red?.decision).toMatchObject({ type: 'dispatch_developer' })
      expect(red?.state.rounds).toEqual([
        expect.objectContaining({ round: 1, notReviewed: 'checks_red', countsBySeverity: {} })
      ])
      const roundEnds = observed.rawEvents.filter((event) => event.event === 'round_ended')
      expect(roundEnds[0]).toMatchObject({ round: 1, outcome: 'changes_requested' })
      expect(observed.rawEvents.filter((event) => event.event === 'round_started')).toHaveLength(1)
      expect(observed.published.map((input) => input.round)).toEqual([1])
    })

    test('the task time budget is checked on a gate observation', async () => {
      const observed = await run(agent, {
        policy: { maxTaskMinutes: 1 },
        clock: { elapsedMs: 120_000, byPhaseMs: { developing: 120_000 } },
        gates: [{ code: 1, output: 'check failed: lint' }]
      })
      expect(observed.outcome).toBe('pause:time_budget')
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(records(observed, 'assess-gate')[0]?.state.rounds).toEqual([
        expect.objectContaining({ notReviewed: 'time_budget' })
      ])
    })

    test('the task time budget is checked on a mechanical-failure observation', async () => {
      let elapsedMs = 0
      const clock = {
        get elapsedMs() {
          return elapsedMs
        },
        byPhaseMs: {}
      }
      const observed = await run(agent, {
        policy: { maxTaskMinutes: 1 },
        clock: clock as never,
        gates: [{ code: 1, output: 'check failed: lint' }],
        developer: (attempt, world) =>
          attempt === 1
            ? { output: confident(90), act: () => world.commit(true) }
            : {
                // A commit that never reached the remote: a push that did not land.
                output: confident(90),
                act: () => {
                  world.commit(false)
                  world.git('branch', '--set-upstream-to', 'main')
                  elapsedMs = 120_000
                }
              }
      })
      expect(observed.outcome).toBe('pause:time_budget')
      expect(records(observed, 'validate-developer-output').at(-1)?.decision).toMatchObject({
        type: 'pause',
        reason: 'time_budget'
      })
    })
  })

  describe(`Developer output and confidence are the assessment's decisions (${agent})`, () => {
    test('an invalid turn result earns one correction turn, then pauses infrastructure, never a thrown error', async () => {
      const observed = await run(agent, {
        developer: () => ({ output: { turnResult: { schemaVersion: 1, status: 'completed' } } })
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.trace.error).toBeUndefined()
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.prompts.developer[1]).toContain('The driver rejected your turn result')
      expect(records(observed, 'validate-developer-output').map((record) => record.decision.type)).toEqual([
        'correction',
        'pause'
      ])
    })

    test('a corrected turn result stands, and the round goes on to its reviewers', async () => {
      const observed = await run(agent, {
        developer: (attempt, world) =>
          attempt === 1
            ? { output: { turnResult: { schemaVersion: 1, status: 'completed' } }, act: () => world.commit(true) }
            : { output: confident(90) }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.published.map((input) => input.round)).toEqual([1])
    })

    test('a confidence below 50 earns one extra Developer turn, with no reviewer that round', async () => {
      const observed = await run(agent, {
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve'),
        developer: (attempt, world) => ({
          output: confident(attempt === 2 ? 30 : 90, attempt === 2 ? ['R1-CR-1'] : []),
          act: () => world.commit(true)
        })
      })
      expect(observed.outcome).toBe('completed')
      const decisions = records(observed, 'assess-gate').map((record) => record.decision)
      expect(decisions).toEqual([
        { type: 'dispatch_reviewers' },
        { type: 'dispatch_developer', reason: 'confidence' },
        { type: 'dispatch_reviewers' }
      ])
      expect(observed.spawns.developer).toBe(3)
      expect(observed.spawns['code-reviewer']).toBe(2)
    })

    test('a first missing confidence asks again without re-running the gate', async () => {
      // A run that attaches to its open pull request in round 2 holds no accepted turn result to read.
      const observed = await run(agent, { attachAtRound: 2, developer: () => ({ output: confident(80) }) })
      expect(observed.outcome).toBe('completed')
      expect(records(observed, 'assess-gate').map((record) => record.decision.type)).toEqual([
        'ask_confidence',
        'dispatch_reviewers'
      ])
      expect(observed.spawns.developer).toBe(1)
      expect(observed.prompts.developer[0]).toContain('report your turn result for the work already on this branch')
      // The re-asked turn changed nothing, so the head's gate result stands as read.
      expect(observed.gateRuns).toBe(1)
      expect(observed.published.map((input) => input.round)).toEqual([2])
    })
  })

  describe(`a reviewer with no usable review is retried fresh (${agent})`, () => {
    test('two attempts use distinct scratch directories and session ids, and the retry stands', async () => {
      const observed = await run(agent, {
        reviewer: (role, attempt, world) =>
          role === 'code-reviewer' && attempt === 1
            ? {
                output: { reviewResult: { ...review(role, '', world, false).reviewResult, role: 'security-reviewer' } }
              }
            : 'approve'
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(new Set(observed.launchDirectories['code-reviewer']).size).toBe(2)
      expect(new Set(observed.sessionIds['code-reviewer']).size).toBe(2)
      const reviewerTrace = JSON.stringify(observed.trace.steps.filter((step) => step.nodeId === 'code-review'))
      for (const sessionId of observed.sessionIds['code-reviewer']) expect(reviewerTrace).toContain(sessionId)
      expect(records(observed, 'validate-reviewer-outputs').map((record) => record.next)).toEqual(['retry', 'hold'])
    })

    test('a crashed reviewer is classified and retried; a second crash pauses with nothing held and the round unchanged', async () => {
      const observed = await run(agent, {
        reviewer: (role) => (role === 'security-reviewer' ? { exitCode: 3 } : 'approve')
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.trace.error).toBeUndefined()
      expect(observed.spawns['security-reviewer']).toBe(2)
      const held = readPauseState(observed.world.runtimeDir, TASK)
      expect(held).toMatchObject({ reason: 'infrastructure', round: 1, infrastructureRetries: 1 })
      expect(held?.detail).toContain('exited with code 3')
      expect(existsSync(heldVerdictPath(observed.world.runtimeDir, TASK, 1, 'reviewer'))).toBe(false)
      // A launch that gave no review ended its own turn as the launch ended: no earlier-format attempt is written.
      expect(observed.events).not.toContain('role_attempt/attempted')
      expect(observed.events).not.toContain('dev_review_loop/verdicts_read')
    })
  })

  describe(`the review inputs are re-read before the verdicts are held (${agent})`, () => {
    test('a head that moved while the reviewers ran discards both verdicts and dispatches them again', async () => {
      const observed = await run(agent, {
        reviewer: (role, attempt, world, prompt) =>
          role === 'security-reviewer' && attempt === 1
            ? { output: review(role, prompt, world, false), act: () => world.commit(true) }
            : 'approve'
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns['code-reviewer']).toBe(2)
      const validated = records(observed, 'validate-reviewer-outputs')
      expect(validated.map((record) => record.next)).toEqual(['redispatch', 'hold'])
      expect(validated[0]?.decision.detail).toContain('headSha')
      // The verdicts held and published are the second dispatch's, bound to the head that stood.
      const dispatches = records(observed, 'dispatch-reviewers')
      expect(dispatches.map((record) => record.attempt)).toEqual([1, 1])
      expect(dispatches[1]?.inputs.manifest.headSha).toBe(observed.world.remote)
      expect(observed.published[0]?.manifest).toEqual(dispatches[1]?.inputs.manifest)
    })

    test('objectives that moved while the reviewers ran discard both verdicts and pause objectives_changed', async () => {
      const observed = await run(agent, {
        reviewer: (role, attempt, world, prompt) =>
          role === 'security-reviewer' && attempt === 1
            ? {
                output: review(role, prompt, world, false),
                act: () => world.objectives.push({ id: 'O2', text: 'Also do this.' })
              }
            : 'approve'
      })
      expect(observed.outcome).toBe('pause:objectives_changed')
      expect(existsSync(heldVerdictPath(observed.world.runtimeDir, TASK, 1, 'reviewer'))).toBe(false)
      expect(observed.events).not.toContain('dev_review_loop/verdicts_read')
      expect(observed.markers).toEqual([pauseMarker('objectives_changed')])
    })
  })

  describe(`a ruling that moved while the reviewers ran (${agent})`, () => {
    test('discards both verdicts and pauses ruling_posted, so the driver can continue on the new ruling', async () => {
      const observed = await run(agent, {
        reviewer: (role, attempt, world, prompt) =>
          role === 'security-reviewer' && attempt === 1
            ? {
                output: review(role, prompt, world, false),
                act: () => {
                  world.rulingOrdinal += 1
                }
              }
            : 'approve'
      })
      expect(observed.outcome).toBe('pause:ruling_posted')
      for (const role of ['reviewer', 'security'] as const)
        expect(existsSync(heldVerdictPath(observed.world.runtimeDir, TASK, 1, role))).toBe(false)
      expect(observed.events).not.toContain('dev_review_loop/verdicts_read')
      expect(observed.markers).toEqual([pauseMarker('ruling_posted')])
    })
  })

  describe(`committed but unpushed work is resumed once, then no_push (${agent})`, () => {
    test('the first turn is resumed with the commit-and-push instructions, the second pauses no_push', async () => {
      const observed = await run(agent, {
        gates: [{ code: 1, output: 'check failed: lint' }],
        developer: (attempt, world) =>
          attempt === 1
            ? { output: confident(90), act: () => world.commit(true) }
            : // Work left in the worktree, never published: the remote head does not move.
              { output: confident(90), act: () => writeFileSync(join(world.worktree, 'draft.ts'), 'draft\n') }
      })
      expect(observed.outcome).toBe('pause:no_push')
      expect(observed.spawns.developer).toBe(3)
      expect(observed.prompts.developer[2]).toContain('Your previous turn left work that is not yet on the remote.')
      expect(observed.events.filter((name) => name === 'dev_review_loop/unpushed_work_resume')).toHaveLength(1)
      const detail = readPauseState(observed.world.runtimeDir, TASK)?.detail ?? ''
      expect(detail).toContain(`branch ${BRANCH}`)
      expect(detail).toContain('draft.ts')
      expect(observed.markers).toEqual([pauseMarker('no_push')])
    })

    test('a resume that published the work goes on to the gate and the reviewers', async () => {
      const observed = await run(agent, {
        gates: [
          { code: 1, output: 'check failed: lint' },
          { code: 0, output: 'checks passed' }
        ],
        developer: (attempt, world) =>
          attempt === 2
            ? { output: confident(90), act: () => writeFileSync(join(world.worktree, 'draft.ts'), 'draft\n') }
            : {
                output: confident(90),
                act: () => {
                  if (attempt === 3) world.git('add', '-A')
                  world.commit(true)
                }
              }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      expect(observed.spawns['code-reviewer']).toBe(1)
    })
  })

  describe(`a stalled turn names its cause (${agent})`, () => {
    const causes = (observed: Observed) =>
      observed.rawEvents.filter((event) => event.event === 'paused').map((event) => event.cause)
    const changesNothingAfterFirst = (attempt: number, world: World) =>
      attempt === 1 ? { output: confident(90), act: () => world.commit(true) } : { output: confident(90) }

    test('a Developer that changed nothing gives developer-stalled, with the same pause text', async () => {
      const observed = await run(agent, { gates: [{ code: 1, output: '' }], developer: changesNothingAfterFirst })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(causes(observed)).toEqual(['developer-stalled'])
      expect(readPauseState(observed.world.runtimeDir, TASK)?.detail).toBe(
        `head ${observed.world.remote} unchanged after dispatch; no named failure for this head — the developer pushed nothing for the gate to judge`
      )
    })

    test('a conflict that stays gives conflict-unresolved, with the same pause text', async () => {
      // A different file at each read, so the two stalls are never one repeated failure.
      let reads = 0
      const observed = await run(agent, {
        conflictFiles: () => [`file-${'abcdefgh'[reads++]}.ts`],
        developer: changesNothingAfterFirst
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(causes(observed)).toEqual(['conflict-unresolved'])
      expect(readPauseState(observed.world.runtimeDir, TASK)?.detail).toMatch(
        /^head [0-9a-f]{40} unchanged after dispatch; conflict never resolved \(file\(s\): file-[a-h]\.ts\)$/
      )
    })
  })

  describe(`stalled no-push turns are bounded (${agent})`, () => {
    test('two stalled turns with no named failure pause infrastructure through the assessment', async () => {
      const observed = await run(agent, {
        // A red gate that names nothing: the stalls can only be counted, never matched as a repeat.
        gates: [{ code: 1, output: '' }],
        developer: (attempt, world) =>
          attempt === 1 ? { output: confident(90), act: () => world.commit(true) } : { output: confident(90) }
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.spawns.developer).toBe(3)
      expect(observed.spawns['code-reviewer']).toBe(0)
      const held = readPauseState(observed.world.runtimeDir, TASK)
      expect(held?.detail).toContain('unchanged after dispatch')
      expect(held?.infrastructureRetries).toBe(1)
      const stalls = records(observed, 'assess-gate').slice(1)
      expect(stalls.map((record) => record.decision.type)).toEqual(['dispatch_developer', 'pause'])
    })

    test('a stalled turn the gate names twice is the repeat_failure stop', async () => {
      const observed = await run(agent, {
        gates: [{ code: 1, output: 'check failed: lint' }],
        developer: (attempt, world) =>
          attempt === 1 ? { output: confident(90), act: () => world.commit(true) } : { output: confident(90) }
      })
      expect(observed.outcome).toBe('pause:repeat_failure')
      expect(readPauseState(observed.world.runtimeDir, TASK)?.detail).toContain('unchanged after dispatch')
    })

    test('bare retries stop at five: the fifth infrastructure pause needs a ruling to resume', async () => {
      const stalled = (priorRetries: number) =>
        run(agent, {
          priorRetries,
          gates: [{ code: 1, output: '' }],
          developer: (attempt, world) =>
            attempt === 1 ? { output: confident(90), act: () => world.commit(true) } : { output: confident(90) }
        })
      const resume = (observed: Observed) => {
        clearDriverLock(observed.world.runtimeDir, TASK)
        const deps: ResumeDeps = {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          fetchPrBody: () => `Closes #${TASK}`,
          findOpenPrForBranch: () => ({ number: PR, branch: BRANCH }),
          fetchRulings: () => [],
          fetchIssueRulings: () => [],
          fetchNewestRulingOrdinal: () => 0,
          fetchNewestIssueRulingOrdinal: () => 0,
          fetchNewestRulingAuthor: () => null,
          fetchNewestIssueRulingAuthor: () => null
        }
        return () => claimResume(observed.world.runtimeDir, { pr: PR, agent }, deps)
      }
      const fourth = await stalled(MAX_INFRASTRUCTURE_RETRIES - 2)
      expect(readPauseState(fourth.world.runtimeDir, TASK)?.infrastructureRetries).toBe(MAX_INFRASTRUCTURE_RETRIES - 1)
      expect(await resume(fourth)()).toMatchObject({ task: TASK, agent })
      const fifth = await stalled(MAX_INFRASTRUCTURE_RETRIES - 1)
      expect(readPauseState(fifth.world.runtimeDir, TASK)?.infrastructureRetries).toBe(MAX_INFRASTRUCTURE_RETRIES)
      await expect(resume(fifth)()).rejects.toThrow()
    })
  })

  describe(`the Flow's round ceilings are the review policy's (${agent})`, () => {
    const ceilings = (observed: Observed): number[] => {
      const path = renderedFlowPath(runDirectory(observed.world.runtimeDir, TASK))
      const flow = parse(readFileSync(path, 'utf8')) as { steps: Array<{ decision?: { max_revisions: number } }> }
      // The rendered Flow is the one the Engine compiles: it must compile, and its ceilings are its decisions'.
      expect(compileFlow(camelize(flow) as StepsFlow, 'compiles').graph.nodes).toBeDefined()
      return flow.steps.flatMap((step) => (step.decision ? [step.decision.max_revisions] : []))
    }

    test('with maxRounds 2, every ceiling is 2 and a green round at the cap publishes', async () => {
      const observed = await run(agent, {
        policy: { maxRounds: 2 },
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(ceilings(observed)).toEqual([2, 2, 2, 2, 2, 2, 2, 2])
      expect(observed.outcome).toBe('completed')
      expect(observed.published.map((input) => input.round)).toEqual([2])
    })

    test('with maxRounds 2, a round at the cap that is not green pauses max_rounds', async () => {
      // A new blocking finding each round, so the round cap and not a repeated finding ends the run.
      const observed = await run(agent, {
        policy: { maxRounds: 2 },
        reviewer: (role, attempt, world, prompt) =>
          role === 'code-reviewer' ? { output: review(role, prompt, world, `blocking finding ${attempt}`) } : 'approve'
      })
      expect(observed.outcome).toBe('pause:max_rounds')
      expect(observed.published).toEqual([])
    })

    test('changing maxRounds changes the ceilings the Engine compiles and runs', async () => {
      // Every Developer turn fails the gate differently, so no repeat stop: only the ceiling ends the run.
      let gate = 0
      const failing = (maxRounds: number) =>
        run(agent, {
          policy: { maxRounds },
          gates: Array.from({ length: 8 }, () => {
            gate += 1
            return { code: 1, output: `check failed: case ${gate}` }
          }),
          developer: (_attempt, world) => ({ output: confident(90), act: () => world.commit(true) })
        })
      const two = await failing(2)
      const three = await failing(3)
      expect(ceilings(two)).toEqual([2, 2, 2, 2, 2, 2, 2, 2])
      expect(ceilings(three)).toEqual([3, 3, 3, 3, 3, 3, 3, 3])
      expect(two.outcome).toBe('exhausted')
      expect(three.outcome).toBe('exhausted')
      // The spent budget is a durable pause: its comment asks for the ruling that continues the run.
      expect(two.markers).toEqual([pauseMarker('max_rounds')])
      expect(three.markers).toEqual([pauseMarker('max_rounds')])
      expect(two.spawns.developer).toBe(3)
      expect(three.spawns.developer).toBe(4)
    })
  })

  describe(`one review-input snapshot per round (${agent})`, () => {
    test('prompts, held verdicts and publish read the snapshot, persisted once, after the head and rulings move', async () => {
      const observed = await run(agent, {
        after: {
          // Once both verdicts are held, the head and the rulings move before the round is published.
          'validate-reviewer-outputs': (world) => {
            world.rulingOrdinal = 4
            world.commit(true)
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      const [dispatched] = records(observed, 'dispatch-reviewers')
      const snapshot = dispatched?.inputs.manifest
      expect(snapshot.rulingOrdinal).toBe(0)
      for (const role of ['code-reviewer', 'security-reviewer'] as const)
        expect(observed.prompts[role][0]).toContain(`headSha ${snapshot.headSha}`)
      expect(readFileSync(heldVerdictPath(observed.world.runtimeDir, TASK, 1, 'reviewer'), 'utf8')).toContain(
        `Judged head: ${snapshot.headSha}`
      )
      expect(observed.published[0]?.manifest).toEqual(snapshot)
      expect(snapshot.headSha).not.toBe(observed.world.remote)
      const persisted = readManifest({ root: () => controlStoreRootFor(observed.world.runtimeDir) }, TASK, 1)
      expect(persisted.status).toBe('ok')
      if (persisted.status === 'ok')
        expect(persisted.value).toMatchObject({
          round: 1,
          pr: PR,
          branch: BRANCH,
          repository: 'attalabs/round-decisions',
          headSha: snapshot.headSha,
          baseSha: snapshot.baseSha,
          briefHash: snapshot.briefHash,
          objectivesVersion: snapshot.objectivesVersion,
          rulingOrdinal: 0,
          policyDigest: snapshot.policyDigest
        })
    })
  })
}

describe('a refusal that waits for the code host rate limit', () => {
  const refused = (id: string, extra: Partial<RefusalReceipt> = {}): RefusalReceipt => ({
    id,
    kind: 'tool_refusal',
    tool: 'publish_changes',
    ...extra
  })
  const limited = (id: string, round = 1): RefusalReceipt =>
    refused(id, { disposition: 'after_reset', round, check: 'pre-push-hook' })

  test('is never counted, and resets nothing', () => {
    expect(tallyRefusals([limited('a'), limited('b'), limited('c')])).toMatchObject({ consecutive: 0, capped: false })
    // Earlier real refusals keep their count behind it: a run of them cannot hide behind a rate limit.
    expect(tallyRefusals([refused('r1'), refused('r2'), limited('a'), limited('b')]).consecutive).toBe(2)
    expect(tallyRefusals([refused('r1'), refused('r2'), limited('a'), refused('r3')])).toMatchObject({
      consecutive: 3,
      capped: true
    })
    // Every other refusal still counts, and a success still resets.
    expect(tallyRefusals([refused('a'), refused('b'), refused('c')]).capped).toBe(true)
    expect(tallyRefusals([refused('a'), refused('b'), { id: 's', kind: 'tool_success' }]).consecutive).toBe(0)
    expect(tallyRefusals(Array.from({ length: 20 }, (_, i) => limited(`l${i}`))).total).toBe(0)
  })

  test('routes a tooling_unavailable claim to the rate-limit pause only when it is the round newest refusal', () => {
    expect(newestRoundRefusalWaitsForReset([limited('a')], 1)).toBe(true)
    expect(newestRoundRefusalWaitsForReset([limited('a'), refused('b', { round: 1 })], 1)).toBe(false)
    expect(newestRoundRefusalWaitsForReset([limited('a', 1)], 2)).toBe(false)
    // A round that keeps meeting the wait is bounded, so quoted text cannot loop the task without end.
    const many = Array.from({ length: 21 }, (_, i) => limited(`m${i}`))
    expect(newestRoundRefusalWaitsForReset(many, 1)).toBe(false)
    expect(newestRoundRefusalWaitsForReset(many.slice(1), 1)).toBe(true)
    const facts = { capped: false, repairTried: false, rateLimited: true }
    expect(routeBlocker('tooling_unavailable', 'unknown', facts).route).toBe('rate_limit')
    expect(routeBlocker('tooling_unavailable', 'unknown', { ...facts, rateLimited: false }).route).toBe('refuse')
    expect(routeBlocker('tooling_unavailable', 'unknown', { ...facts, capped: true }).route).toBe('pause')
    expect(routeBlocker('destructive_unauthorized', 'unknown', facts).route).toBe('pause')
  })

  const blocked = {
    turnResult: {
      schemaVersion: 1,
      status: 'blocked',
      summary: 's',
      blocker: { kind: 'tooling_unavailable', detail: 'GitHub rate limit' },
      sourceUses: null
    }
  }
  async function validate(receipts: RefusalReceipt[], reader: () => string) {
    const runtimeDir = fixtureDir('after-reset-')
    const paused: Array<{ reason: string; detail: string }> = []
    const task = {
      runtimeDir,
      issueNumber: 2911,
      branch: 'task/x/4',
      worktreePath: '/missing',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      loopState: initialLoopState({
        loopId: 'loop-1',
        task: 2911,
        reviewers: ['reviewer', 'security'],
        models: {},
        maxRounds: 5,
        maxTaskMinutes: 0
      }),
      reviewRound: () => 1,
      remoteHead: () => 'h0',
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      handoff: { pause: (request: { reason: string; detail: string }) => paused.push(request) },
      bound: { findOpenPrForBranch: () => ({ number: 70, branch: 'task/x/4' }), readWorktreeHead: () => 'h1' },
      rateLimitReader: reader
    } as unknown as TaskInput
    for (const receipt of receipts) appendRefusalReceipt(refusalLedgerPath(runtimeDir, 2911), receipt)
    await (createActions(task)['vinaya.validate-developer-output'] as NonNullable<ActionRegistry[string]>)({
      nodeId: 'validate-developer-output',
      action: 'vinaya.validate-developer-output',
      results: { develop: { kind: 'agent-spawn', exitCode: 0, events: [blocked] } } as never
    })
    return paused
  }

  test('pauses a tooling_unavailable turn for the infrastructure with the reset the endpoint reports', async () => {
    const reply = JSON.stringify({ resources: { graphql: { remaining: 0, reset: 1_800_000_000 } } })
    const paused = await validate([limited('a'), limited('b'), limited('c')], () => reply)
    expect(paused).toHaveLength(1)
    expect(paused[0]).toMatchObject({ reason: 'infrastructure' })
    expect(paused[0]?.detail).toBe(engineRateLimitPauseDetail('GraphQL', 1_800_000_000))
  })

  test('takes the no-reset wording when the endpoint read fails', async () => {
    const paused = await validate([limited('a')], () => {
      throw new Error('offline')
    })
    expect(paused[0]).toMatchObject({ reason: 'infrastructure' })
    expect(paused[0]?.detail).toBe(engineRateLimitPauseDetail('GraphQL', null))
  })

  const outage = (id: string, round = 1): RefusalReceipt =>
    refused(id, {
      disposition: 'after_reset',
      round,
      check: 'pr-body-gate',
      errorClass: 'dependency_unavailable'
    })

  for (const agent of AGENTS) {
    test(`${agent}: three outage refusals and a blocked turn give one infrastructure pause that names the outage`, async () => {
      const receipts = [outage('a'), outage('b'), outage('c')]
      expect(tallyRefusals(receipts)).toMatchObject({ consecutive: 0, total: 0, capped: false })
      expect(newestRoundRefusalIsOutage(receipts, 1)).toBe(true)
      const paused = await validate(receipts, () => {
        throw new Error('no rate-limit read is made for an outage')
      })
      expect(paused).toHaveLength(1)
      expect(paused[0]).toMatchObject({
        reason: 'infrastructure',
        detail: FORGE_OUTAGE_PAUSE_DETAIL,
        cause: 'forge-timeout'
      })
    })

    test(`${agent}: two outages and one real refusal count one`, () => {
      expect(tallyRefusals([outage('a'), outage('b'), refused('c')])).toMatchObject({ consecutive: 1, total: 1 })
      expect(newestRoundRefusalIsOutage([outage('a'), refused('b', { round: 1 })], 1)).toBe(false)
      // A rate limit is no outage: its error class is the policy refusal's.
      expect(newestRoundRefusalIsOutage([limited('a')], 1)).toBe(false)
    })

    test(`${agent}: twenty-one waits give an escalation that is not the refusal bound and add no receipt`, async () => {
      const receipts = Array.from({ length: 21 }, (_, i) => outage(`w${i}`))
      expect(roundWaitsSpent(receipts, 1)).toBe(true)
      expect(roundWaitsSpent(receipts.slice(1), 1)).toBe(false)
      const facts = { capped: false, repairTried: false, rateLimited: false, waitsSpent: true }
      expect(routeBlocker('tooling_unavailable', 'unknown', facts).route).toBe('pause')
      // Three real refusals still win over a spent wait.
      expect(routeBlocker('tooling_unavailable', 'unknown', { ...facts, capped: true }).route).toBe('pause')
      const paused = await validate(receipts, () => '{}')
      expect(paused).toHaveLength(1)
      expect(paused[0]).not.toMatchObject({ detail: FORGE_OUTAGE_PAUSE_DETAIL })
      expect(String(paused[0]?.detail)).not.toContain('refusals reached the')
    })
  }

  test('an outage claim is routed apart from a rate limit, and only while within the wait bound', () => {
    const facts = { capped: false, repairTried: false, rateLimited: true }
    expect(routeBlocker('tooling_unavailable', 'unknown', { ...facts, outage: true }).route).toBe('forge_outage')
    expect(routeBlocker('tooling_unavailable', 'unknown', facts).route).toBe('rate_limit')
    expect(routeBlocker('tooling_unavailable', 'unknown', { ...facts, outage: true, capped: true }).route).toBe('pause')
  })

  const header = (id: string) => refused(id, { round: 1, check: 'commit-header' })
  const hook = (id: string) => refused(id, { round: 1, check: 'commit-hook' })
  const pushFinding = (id: string) => refused(id, { round: 1, check: 'pre-push-hook', disposition: 'same_attempt' })

  test('a rate-limited push takes the commit refusals before it out of the consecutive count, not the total', () => {
    // The live order: one header refusal, two hook refusals, then the push held by the rate limit.
    const live = [header('a'), hook('b'), hook('c'), limited('d')]
    expect(tallyRefusals(live)).toMatchObject({ consecutive: 0, total: 3, capped: false })
    // Refusals recorded without a stored round or reason read the same.
    expect(
      tallyRefusals([header('a'), hook('b'), hook('c'), limited('d')].map(({ round: _r, ...r }) => r)).capped
    ).toBe(false)
    // Subtracted, not zeroed: a push-hook finding before them keeps its count.
    expect(tallyRefusals([pushFinding('p'), hook('b'), hook('c'), limited('d')])).toMatchObject({
      consecutive: 1,
      total: 3
    })
  })

  test('a Developer that keeps failing is still stopped at three in a row', () => {
    expect(tallyRefusals([header('a'), hook('b'), hook('c')]).capped).toBe(true)
    expect(tallyRefusals([pushFinding('a'), pushFinding('b'), pushFinding('c'), limited('d')]).capped).toBe(true)
    expect(tallyRefusals([hook('a'), limited('b'), header('c'), hook('d'), hook('e')]).capped).toBe(true)
    expect(tallyRefusals([hook('a'), limited('b'), header('c'), hook('d')]).capped).toBe(false)
    // The set-aside refusals keep counting toward the twenty a task may have.
    const spent = Array.from({ length: 19 }, (_, i) => hook(`h${i}`)).flatMap((r, i) =>
      i % 2 === 0 ? [r, limited(`l${i}`)] : [r]
    )
    expect(tallyRefusals([...spent, header('z')]).total).toBe(20)
    // A rate-limited receipt of another tool, or one with no check, clears nothing.
    expect(
      tallyRefusals([hook('a'), hook('b'), refused('c', { disposition: 'after_reset', tool: 'other' })]).consecutive
    ).toBe(2)
    expect(tallyRefusals([hook('a'), hook('b'), refused('c', { disposition: 'after_reset' })]).consecutive).toBe(2)
  })

  test('the live order pauses once for the infrastructure, never for the refusal bound', async () => {
    const reply = JSON.stringify({ resources: { graphql: { remaining: 0, reset: 1_800_000_000 } } })
    const paused = await validate([header('a'), hook('b'), hook('c'), limited('d')], () => reply)
    expect(paused).toHaveLength(1)
    expect(paused[0]).toMatchObject({ reason: 'infrastructure' })
    expect(paused[0]?.detail).toBe(engineRateLimitPauseDetail('GraphQL', 1_800_000_000))
  })

  test('twenty-one rate-limited pushes in a round do not take the wait', () => {
    const many = [header('a'), ...Array.from({ length: 21 }, (_, i) => limited(`m${i}`))]
    expect(newestRoundRefusalWaitsForReset(many, 1)).toBe(false)
  })

  test('a tooling_unavailable turn after an ordinary refusal is still refused, not paused', async () => {
    const paused = await validate([refused('a', { round: 1 })], () => '{}')
    expect(paused).toEqual([])
  })
})

describe('a widen-only request through the controller acceptance', () => {
  const surfaceBrief = '**Surface in:** `harness/processes/vinaya-strict/executing`, `.github/workflows`\n'
  const ask = (question: string, decisions: string[]) => ({
    turnResult: {
      schemaVersion: 1,
      status: 'needs_ruling',
      summary: 's',
      rulingRequest: { question, decisions },
      sourceUses: null
    }
  })
  async function judge(turn: unknown, receipts: readonly RefusalReceipt[] = []) {
    const paused: Array<{ reason: string; detail: string }> = []
    const task = {
      runtimeDir: fixtureDir('widen-only-'),
      issueNumber: 2963,
      branch: 'task/x/1',
      worktreePath: '/missing',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      loopState: initialLoopState({
        loopId: 'loop-1',
        task: 2963,
        reviewers: ['reviewer', 'security'],
        models: {},
        maxRounds: 5,
        maxTaskMinutes: 0
      }),
      reviewRound: () => 1,
      remoteHead: () => 'h0',
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      frozenBrief: () => surfaceBrief,
      handoff: { pause: (request: { reason: string; detail: string }) => paused.push(request) },
      bound: { findOpenPrForBranch: () => ({ number: 70, branch: 'task/x/1' }), readWorktreeHead: () => 'h1' }
    } as unknown as TaskInput
    const ledger = refusalLedgerPath(task.runtimeDir, task.issueNumber)
    for (const receipt of receipts) appendRefusalReceipt(ledger, receipt)
    const result = await (
      createActions(task)['vinaya.validate-developer-output'] as NonNullable<ActionRegistry[string]>
    )({
      nodeId: 'validate-developer-output',
      action: 'vinaya.validate-developer-output',
      results: { develop: { kind: 'agent-spawn', exitCode: 0, events: [turn] } } as never
    })
    const parsed = JSON.parse(result.stdout ?? '{}') as {
      decision?: { type?: string }
      sendBack?: { failures?: string[] }
    }
    return {
      decision: parsed.decision?.type,
      failures: parsed.sendBack?.failures ?? [],
      paused,
      stored: readRefusalReceipts(ledger)
    }
  }

  test('ordinary paths, or none, are a correction with the edit-and-publish instruction', async () => {
    for (const question of ['May I edit `packages/log/src/a.ts`?', 'May I widen?']) {
      const judged = await judge(ask(question, ['widen_surface']))
      expect(judged.decision).toBe('correction')
      expect(isWidenNotNeededRejection(judged.failures)).toBe(true)
      expect(judged.paused).toEqual([])
    }
  })

  test('a protected path the Surface does not cover is an escalation', async () => {
    const judged = await judge(ask('Need `vinaya.config.json` changed', ['widen_surface']))
    expect(judged.decision).not.toBe('correction')
    expect(judged.paused[0]).toMatchObject({ reason: 'escalation' })
  })

  test('agent settings: a request to widen that names .mcp.json pauses for a person', async () => {
    const judged = await judge(ask('Need `.mcp.json` changed', ['widen_surface']))
    expect(judged.decision).not.toBe('correction')
    expect(judged.paused[0]).toMatchObject({ reason: 'escalation' })
  })

  test('a protected path the Surface covers is judged as the push refusal judges it: a correction', async () => {
    const judged = await judge(ask('Need `.github/workflows/ci.yml` changed', ['widen_surface']))
    expect(judged.decision).toBe('correction')
  })

  test('a request that also offers amend_brief, supersede_task or stop_task for ordinary paths is a correction', async () => {
    for (const second of [['amend_brief'], ['supersede_task'], ['amend_brief', 'stop_task']]) {
      const judged = await judge(
        ask('Need `packages/log/src/a.ts` and `packages/log/src/b.ts`', ['widen_surface', ...second])
      )
      expect(judged.decision).toBe('correction')
      expect(isWidenNotNeededRejection(judged.failures)).toBe(true)
      expect(judged.failures.join(' ')).toContain('ask again with amend_brief or supersede_task alone')
      expect(judged.paused).toEqual([])
    }
  })

  test('a protected path the Surface does not cover is an escalation whatever else is offered', async () => {
    const judged = await judge(ask('Need `vinaya.config.json` changed', ['widen_surface', 'amend_brief', 'stop_task']))
    expect(judged.decision).not.toBe('correction')
    expect(judged.paused[0]).toMatchObject({ reason: 'escalation' })
  })

  test('a request with no widen_surface is an escalation', async () => {
    for (const decisions of [['amend_brief'], ['supersede_task', 'stop_task']]) {
      const judged = await judge(ask('Need `packages/log/src/a.ts`', decisions))
      expect(judged.decision).not.toBe('correction')
      expect(judged.paused[0]).toMatchObject({ reason: 'escalation' })
    }
  })

  const ruled: RefusalReceipt = { id: 'ruling:1', kind: 'ruling' }
  const outside = (id: string): RefusalReceipt => ({
    id,
    kind: 'tool_refusal',
    tool: 'publish_changes',
    check: 'scope-boundary',
    reason: 'outside-surface-unruled'
  })
  const published = (id: string): RefusalReceipt => ({ id, kind: 'tool_success', tool: 'publish_changes' })
  const request = ask('May I edit `packages/log/src/a.ts`?', ['widen_surface'])

  test('after a publication refused for paths outside the Surface the request pauses and is not charged', async () => {
    const stored = [ruled, outside('p')]
    const judged = await judge(request, stored)
    expect(judged.decision).not.toBe('correction')
    expect(judged.paused[0]).toMatchObject({ reason: 'escalation' })
    expect(judged.paused[0]?.detail).toContain('May I edit `packages/log/src/a.ts`?')
    expect(judged.stored).toEqual(stored)
  })

  test('lines of another tool and a refused question after that refusal change nothing', async () => {
    const stored: RefusalReceipt[] = [
      ruled,
      outside('p'),
      { id: 'c', kind: 'tool_success', tool: 'run_checks' },
      { id: 'q', kind: 'question_refusal', check: 'widen-not-needed' }
    ]
    const judged = await judge(request, stored)
    expect(judged.paused[0]).toMatchObject({ reason: 'escalation' })
    expect(judged.stored).toEqual(stored)
  })

  test('with no such refusal as the newest publication or ruling line the request is still a correction', async () => {
    const cases: Array<[string, RefusalReceipt[]]> = [
      ['an empty record', []],
      ['a later successful publication', [outside('p'), published('s')]],
      [
        'a later publication refused by commit-hook',
        [
          outside('p'),
          // A success between them, so the correction is not the third refusal in a row, which stops the run.
          { id: 'c', kind: 'tool_success', tool: 'run_checks' },
          { id: 'h', kind: 'tool_refusal', tool: 'publish_changes', check: 'commit-hook' }
        ]
      ],
      [
        'a scope-boundary refusal with no reason',
        [{ id: 'n', kind: 'tool_refusal', tool: 'publish_changes', check: 'scope-boundary' }]
      ],
      ['a later ruling', [outside('p'), ruled]]
    ]
    for (const [name, stored] of cases) {
      const judged = await judge(request, stored)
      expect([name, judged.decision]).toEqual([name, 'correction'])
      expect(isWidenNotNeededRejection(judged.failures)).toBe(true)
      expect(judged.paused).toEqual([])
    }
  })
})

describe('a ruling restarts the refusals in a row', () => {
  const refusal = (id: string, extra: Partial<RefusalReceipt> = {}): RefusalReceipt => ({
    id,
    kind: 'tool_refusal',
    tool: 'publish_changes',
    ...extra
  })
  const ruling = (id: string): RefusalReceipt => ({ id: `ruling:${id}`, kind: 'ruling' })
  /** A turn result the controller refuses and charges: a question the brief already settles. */
  const refusedResult = {
    turnResult: {
      schemaVersion: 1,
      status: 'needs_ruling',
      summary: 's',
      rulingRequest: { question: 'which name?', decisions: ['proceed_as_briefed'] },
      sourceUses: null
    }
  }
  const claim = {
    turnResult: {
      schemaVersion: 1,
      status: 'blocked',
      summary: 's',
      blocker: { kind: 'tooling_unavailable', detail: 'GitHub' },
      sourceUses: null
    }
  }

  /** Stores `receipts` in a task's ledger and judges `turn` with the step that reads it. */
  async function judged(receipts: readonly RefusalReceipt[], turn: unknown = refusedResult) {
    const runtimeDir = fixtureDir('ruling-restart-')
    const paused: Array<{ reason: string; detail: string }> = []
    const task = {
      runtimeDir,
      issueNumber: 7,
      branch: 'task/x/1',
      worktreePath: '/missing',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      loopState: initialLoopState({
        loopId: 'loop-1',
        task: 7,
        reviewers: ['reviewer', 'security'],
        models: {},
        maxRounds: 5,
        maxTaskMinutes: 0
      }),
      reviewRound: () => 1,
      remoteHead: () => 'h0',
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      handoff: { pause: (request: { reason: string; detail: string }) => paused.push(request) },
      bound: { findOpenPrForBranch: () => ({ number: 70, branch: 'task/x/1' }), readWorktreeHead: () => 'h1' },
      rateLimitReader: () => '{}'
    } as unknown as TaskInput
    const ledger = refusalLedgerPath(runtimeDir, 7)
    for (const receipt of receipts) appendRefusalReceipt(ledger, receipt)
    expect(readRefusalReceipts(ledger)).toHaveLength(receipts.length)
    await (createActions(task)['vinaya.validate-developer-output'] as NonNullable<ActionRegistry[string]>)({
      nodeId: 'validate-developer-output',
      action: 'vinaya.validate-developer-output',
      results: { develop: { kind: 'agent-spawn', exitCode: 0, events: [turn] } } as never
    })
    return paused
  }
  const capped = (paused: ReadonlyArray<{ detail: string }>) =>
    paused.some((pause) => pause.detail.includes("the Developer's refusals reached the task's bound"))

  test('two refusals, a ruling and one more do not pause; the same ledger without the line does', async () => {
    expect(await judged([refusal('a'), refusal('b'), ruling('1')])).toEqual([])
    const without = await judged([refusal('a'), refusal('b')])
    expect(capped(without)).toBe(true)
    expect(without[0]?.detail).toContain('3 consecutive')
    // The commit-gate part of the run restarts with it, so a held push takes nothing from before the line.
    const gate = (id: string) => refusal(id, { check: 'commit-hook' })
    const held = refusal('p', { check: 'pre-push-hook', disposition: 'after_reset' })
    expect(tallyRefusals([gate('a'), ruling('1'), refusal('c'), held])).toMatchObject({ consecutive: 1, total: 2 })
  })

  test('three refusals after the line pause', async () => {
    const paused = await judged([ruling('1'), refusal('a'), refusal('b')])
    expect(capped(paused)).toBe(true)
    expect(paused[0]?.detail).toContain('3 consecutive')
  })

  test('twenty refusals in all pause with lines between them', async () => {
    const receipts = Array.from({ length: 19 }, (_, i) => [refusal(`r${i}`), ruling(`${i}`)]).flat()
    const paused = await judged(receipts)
    expect(capped(paused)).toBe(true)
    expect(paused[0]?.detail).toContain('20 refusals')
  })

  test('a wait for a reset or an outage, and spent waits, are judged the same with the line after', async () => {
    const wait = (id: string, errorClass?: string) =>
      refusal(id, { round: 1, disposition: 'after_reset', ...(errorClass === undefined ? {} : { errorClass }) })
    // A line naming the round, too: the round's readers leave it out by its kind.
    const line: RefusalReceipt = { ...ruling('1'), round: 1 }
    const rounds = [
      [wait('a')],
      [wait('a', 'dependency_unavailable')],
      Array.from({ length: 21 }, (_, i) => wait(`w${i}`))
    ]
    for (const receipts of rounds) {
      const before = await judged(receipts, claim)
      expect(before).toHaveLength(1)
      expect(await judged([...receipts, line], claim)).toEqual(before)
      for (const read of [newestRoundRefusalWaitsForReset, newestRoundRefusalIsOutage, roundWaitsSpent])
        expect(read([...receipts, line], 1)).toBe(read(receipts, 1))
    }
  })
})

describe('a pause at the refusal bound names the refused tool', () => {
  const WORDS = 'error: could not install left-pad\nthe commit hook exited with code 1'
  const REPORTED = "the Developer's rejected answer reported a blocker (tooling_unavailable):\nthe hook cannot install"
  const failed = (id: string, extra: Partial<RefusalReceipt> = {}): RefusalReceipt => ({
    id,
    kind: 'tool_refusal',
    tool: 'publish_changes',
    check: 'commit-hook',
    message: WORDS,
    ...extra
  })
  const unsupported = (id: string): RefusalReceipt => ({
    id,
    kind: 'tool_refusal',
    check: 'controller-unsupported-blocker'
  })
  const claim = {
    turnResult: {
      schemaVersion: 1,
      status: 'blocked',
      summary: 's',
      blocker: { kind: 'tooling_unavailable', detail: 'the hook cannot install' },
      sourceUses: null
    }
  }

  /** Stores `receipts`, then judges one more unsupported report, which is the refusal that reaches the bound. */
  async function paused(receipts: readonly RefusalReceipt[]) {
    const runtimeDir = fixtureDir('cap-cause-')
    const pauses: Array<{ reason: string; detail: string; localWords?: string }> = []
    const task = {
      runtimeDir,
      issueNumber: 7,
      branch: 'task/x/1',
      worktreePath: '/missing',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      loopState: initialLoopState({
        loopId: 'loop-1',
        task: 7,
        reviewers: ['reviewer', 'security'],
        models: {},
        maxRounds: 5,
        maxTaskMinutes: 0
      }),
      reviewRound: () => 1,
      remoteHead: () => 'h0',
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      handoff: { pause: (request: (typeof pauses)[number]) => pauses.push(request) },
      bound: { findOpenPrForBranch: () => ({ number: 70, branch: 'task/x/1' }), readWorktreeHead: () => 'h1' },
      rateLimitReader: () => '{}'
    } as unknown as TaskInput
    for (const receipt of receipts) appendRefusalReceipt(refusalLedgerPath(runtimeDir, 7), receipt)
    const result = await (
      createActions(task)['vinaya.validate-developer-output'] as NonNullable<ActionRegistry[string]>
    )({
      nodeId: 'validate-developer-output',
      action: 'vinaya.validate-developer-output',
      results: { develop: { kind: 'agent-spawn', exitCode: 0, events: [claim] } } as never
    })
    expect(pauses).toHaveLength(1)
    const [pause] = pauses as [(typeof pauses)[number]]
    return { pause, stdout: result.stdout ?? '' }
  }

  test('a refused publish then two unsupported reports: one line with the tool, the check and the file', async () => {
    const { pause, stdout } = await paused([failed('a'), unsupported('b')])
    expect(pause.detail).toStartWith("the Developer's refusals reached the task's bound: ")
    expect(pause.detail).toContain('publish_changes')
    expect(pause.detail).toContain('commit-hook')
    expect(pause.detail).toContain('refusal file developer-refusals/7.jsonl')
    expect(pause.detail).not.toContain('\n')
    for (const word of ['left-pad', 'exited with code']) {
      expect(pause.detail).not.toContain(word)
      expect(stdout).not.toContain(word)
    }
    expect(pause.localWords).toBe(`${WORDS}\n${REPORTED}`)
  })

  test('the public text of a long evidence list keeps the tool, the check and the whole file name', async () => {
    const long = (id: string) => failed(id, { tool: 'update_pull_request_body', check: 'pr-body-gate' })
    const { pause } = await paused(['a', 'b', 'c', 'd', 'e'].map(long))
    const shown = sanitizePublicPauseDetail(pause.detail)
    expect(shown.length).toBeLessThan(pause.detail.length)
    for (const part of [
      "the Developer's refusals reached the task's bound: ",
      'update_pull_request_body',
      'pr-body-gate',
      'developer-refusals/7.jsonl'
    ])
      expect(shown).toContain(part)
  })

  test('a refusal older than the last success or ruling is not named', async () => {
    for (const reset of [
      { id: 's', kind: 'tool_success', tool: 'run_checks' },
      { id: 'ruling:1', kind: 'ruling' }
    ] as RefusalReceipt[]) {
      const { pause } = await paused([failed('old'), reset, unsupported('a'), unsupported('b')])
      expect(pause.detail).not.toContain('refusal file')
      expect(pause.detail).not.toContain('last refused')
      expect(pause.localWords).toBe(REPORTED)
    }
  })

  test('with no kept words the detail is as before', async () => {
    const { pause } = await paused([failed('a', { message: undefined }), unsupported('b')])
    expect(pause.detail).toBe(
      "the Developer's refusals reached the task's bound: 3 consecutive refusals (limit 3). Evidence: " +
        'tool_refusal publish_changes (commit-hook), tool_refusal (controller-unsupported-blocker), tool_refusal (controller-unsupported-blocker)'
    )
    expect(pause.localWords).toBe(REPORTED)
  })
})

describe("a stop after rejected answers shows the Developer's report", () => {
  type Pause = {
    reason: string
    detail: string
    publicDetail?: string
    localWords?: string
    error?: unknown
  }
  const blocked = (detail: string) => ({
    turnResult: {
      schemaVersion: 1,
      status: 'blocked',
      summary: 'the summary is not the report',
      blocker: { kind: 'tooling_unavailable', detail },
      sourceUses: null
    }
  })
  const asked = (question: string) => ({
    turnResult: {
      schemaVersion: 1,
      status: 'needs_ruling',
      summary: 'the summary is not the report',
      rulingRequest: { question, decisions: ['proceed_as_briefed'] },
      sourceUses: null
    }
  })
  const unsupported = (id: string): RefusalReceipt => ({
    id,
    kind: 'tool_refusal',
    check: 'controller-unsupported-blocker'
  })
  const toolRefusal = (id: string): RefusalReceipt => ({
    id,
    kind: 'tool_refusal',
    tool: 'publish_changes',
    check: 'commit-hook',
    message: 'error: could not install left-pad'
  })
  const LONG = Array.from({ length: 50 }, (_, i) => `word${i} `)
    .join('')
    .padEnd(400, 'x')
    .slice(0, 400)

  /** Judges `turns` in order with the real step, each after the record the one before it left. */
  async function stopped(turns: readonly unknown[], receipts: readonly RefusalReceipt[] = []) {
    const runtimeDir = fixtureDir('stop-words-')
    const pauses: Pause[] = []
    const task = {
      runtimeDir,
      issueNumber: 7,
      branch: 'task/x/1',
      worktreePath: '/missing',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      loopState: initialLoopState({
        loopId: 'loop-1',
        task: 7,
        reviewers: ['reviewer', 'security'],
        models: {},
        maxRounds: 5,
        maxTaskMinutes: 0
      }),
      reviewRound: () => 1,
      remoteHead: () => 'h0',
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      handoff: { pause: (request: Pause) => pauses.push(request) },
      bound: { findOpenPrForBranch: () => ({ number: 70, branch: 'task/x/1' }), readWorktreeHead: () => 'h1' },
      rateLimitReader: () => '{}'
    } as unknown as TaskInput
    for (const receipt of receipts) appendRefusalReceipt(refusalLedgerPath(runtimeDir, 7), receipt)
    let record: string | undefined
    for (const turn of turns) {
      const result = await (
        createActions(task)['vinaya.validate-developer-output'] as NonNullable<ActionRegistry[string]>
      )({
        nodeId: 'validate-developer-output',
        action: 'vinaya.validate-developer-output',
        results: {
          develop: { kind: 'agent-spawn', exitCode: 0, events: [turn] },
          ...(record === undefined
            ? {}
            : { 'validate-developer-output': { kind: 'command', exitCode: 1, stdout: record } })
        } as never
      })
      record = result.stdout
    }
    expect(pauses).toHaveLength(1)
    return pauses[0] as Pause
  }

  /** The stop comment as the pull request's post renders it. */
  const comment = (pause: Pause): string =>
    renderPauseComment(
      70,
      pause.reason as 'escalation',
      sanitizePublicPauseDetail(pause.detail),
      { agent: 'claude' },
      7,
      shownPauseDetail(pause.detail, pause.publicDetail)
    )

  test('a long blocker and a long question that reach the bound show their first 150 characters', async () => {
    const report = await stopped([blocked(LONG)], [unsupported('a'), unsupported('b')])
    expect(comment(report)).toContain(LONG.slice(0, 150))
    expect(comment(report)).toContain('a blocker (tooling_unavailable)')
    const question = await stopped([asked(LONG)], [unsupported('a'), unsupported('b')])
    expect(comment(question)).toContain(LONG.slice(0, 150))
    expect(comment(question)).toContain('reported a question')
    expect(comment(question)).not.toContain('the summary is not the report')
  })

  test('an answer rejected twice shows its first 150 characters', async () => {
    for (const turn of [blocked(LONG), asked(LONG)]) {
      const pause = await stopped([turn, turn])
      expect(pause.detail).toContain('rejected twice')
      expect(pause.detail).not.toContain('word000')
      expect(comment(pause)).toContain('rejected twice')
      expect(comment(pause)).toContain(LONG.slice(0, 150))
    }
  })

  test('line breaks, mentions, hidden markers, secrets and home paths never reach the public text', async () => {
    const token = `ghp_${'a1'.repeat(15)}`
    const words = [
      'ask @octocat and @org/team',
      '<!-- vinaya:hidden-marker -->',
      `use ${token} from /Users/someone/keys\u001b[31m now\u200b\u0007`,
      '<details>more</details> &#64;hubot [here](http://hidden.example)'
    ].join('\n')
    const shown = comment(await stopped([blocked(words), blocked(words)]))
    const headline = shown.split('\n')[0] as string
    expect(headline).toContain('ask (at)octocat and (at)org/team')
    expect(headline).toContain('from ~/keys now')
    for (const part of ['@', '<', 'hidden-marker', token, 'someone', '\u001b', '\u200b', '\u0007', '&#', '](http'])
      expect(headline).not.toContain(part)
  })

  test('a refused publish then a long blocker shows the report, tool, check and file, none of the tool words', async () => {
    const pause = await stopped([blocked(LONG)], [toolRefusal('a'), unsupported('b')])
    const shown = comment(pause)
    for (const part of [LONG.slice(0, 150), 'publish_changes', 'commit-hook', 'developer-refusals/7.jsonl'])
      expect(shown).toContain(part)
    expect(shown).not.toContain('left-pad')
    expect(pause.localWords).toContain('left-pad')
    expect(pause.localWords).toContain(LONG)
  })

  test('a bound reached by a tool refusal with a completed answer adds no words', async () => {
    const pause = await stopped([confidentTurn], [toolRefusal('a'), toolRefusal('b'), toolRefusal('c')])
    expect(pause.detail).toContain("refusals reached the task's bound")
    expect(pause.publicDetail).toBeUndefined()
    expect(pause.localWords).toBe('error: could not install left-pad')
  })

  test('only the judged answer is quoted, or the one before an unreadable correction', async () => {
    const completedButRejected = { turnResult: { ...confidentTurn.turnResult, addressedFindingIds: ['R1-CR-1'] } }
    const superseded = await stopped([blocked('the first report'), completedButRejected])
    expect(superseded.publicDetail).toBeUndefined()
    expect(superseded.localWords).toBeUndefined()
    const unreadable = await stopped([blocked('the first report'), {}])
    expect(comment(unreadable)).toContain('the first report')
  })

  test('rate-limit and connection wording in the report changes only the shown words', async () => {
    const words = 'API rate limit exceeded; GitHub did not answer: ECONNRESET, usage limit reached'
    const with_ = await stopped([blocked(words), blocked(words)])
    const without = await stopped([blocked('the tool is missing'), blocked('the tool is missing')])
    expect(with_.publicDetail).toContain(words)
    expect({ reason: with_.reason, detail: with_.detail }).toEqual({ reason: without.reason, detail: without.detail })
    expect(pauseCauseOf({ error: with_.error })).toBe(pauseCauseOf({ error: without.error }))
    expect(spendsInfrastructureRetry(with_.error)).toBe(spendsInfrastructureRetry(without.error))
    for (const search of [isRateLimitPauseDetail, isForgeOutagePauseDetail, isUsageLimitPauseDetail])
      expect(search(with_.detail)).toBe(false)
    expect(comment(with_).replace(words, 'W')).toBe(comment(without).replace('the tool is missing', 'W'))
  })
})
