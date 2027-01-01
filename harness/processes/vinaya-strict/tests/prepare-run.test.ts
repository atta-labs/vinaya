import { initialLoopState } from '../tools/dev-review-policy/types'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { createRunControl, type RunControl } from '@attalabs/vinaya-engine'
import { MemorySaver } from '@langchain/langgraph'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  resumeProcessRun,
  startProcessRun,
  type ProcessAction,
  type ProcessRunOptions
} from '@harness/kernel/loops/runtimes/engine/run-process'
import { isHostRepairPause, readPauseState } from '../loops/dev-review/driver/pause-resume'
import { DispatchSandboxRefused } from '../loops/dev-review/driver/round-assess'
import type { EnforcementControl } from '@harness/kernel/gates/enforcement-controls'
import type { PreparedSource, RequiredSourceManifest } from '@harness/kernel/source-manifest'
import { sourceReceiptsPath } from '@harness/kernel/source-manifest'
import { SourceReaderUnavailable } from '@harness/kernel/tools/source-provider'
import type { FetchDocumentationDeps } from '@harness/kernel/tools/fetch-documentation'
import type { SandboxProbePlan } from '@harness/kernel/adapters/agents/sandbox-probe'
import { BRANCH, fakeDeps, makeWorld } from './live-developer-context-world'
import {
  createActions,
  createRoleLaunchers,
  readinessFailedOnForgeRead,
  readinessWaitsForDependency,
  sandboxProbePlanFor,
  type TaskInput
} from '../executing/actions'
import { createHandoff } from '../executing/handoff'
import { handoffHaltReason } from '../executing/log-events'
import { takeHandoffCause } from '../executing/pause-cause'
import { developerSourceStoreDir, engineLiveDevToolsContext, liveTaskInput } from '../bin/run-engine'
import { recordedHandoff } from './handoff-fakes'
import { testForge, testSides } from './round-fakes'
import { DEPENDENCY_WAIT_BOUND_MS, DEPENDENCY_WAIT_INTERVAL_MS } from '../tools/task-contract/plan-repair'

const TASK = 10
const URL_SOURCE = 'https://docs.example.com/hooks'

type Result = { exitCode: number; stdout?: string }
type Action = (context: never) => Promise<Result> | Result

const activeGate: EnforcementControl = { control: 'local-gate', active: true, detail: '', remedy: '' }
const missingGate: EnforcementControl = {
  control: 'local-gate',
  active: false,
  detail: 'the pre-push hook is not installed.',
  remedy: 'run `vinaya install`.'
}

/** A handoff whose pauses are recorded and halt `control`. */
function handoffFor(runtimeDir: string, control: RunControl, recorded: ReturnType<typeof recordedHandoff>) {
  return createHandoff(
    {
      task: TASK,
      branch: BRANCH,
      runtimeDir,
      runId: 'run-1',
      agent: 'claude',
      round: () => 1,
      head: () => 'abc123',
      prNumber: () => null,
      versions: () => ({
        briefHash: 'brief',
        objectivesVersion: 'objectives',
        rulingOrdinal: 0,
        policyDigest: 'unknown'
      }),
      halt: (reason) => control.halt(handoffHaltReason(reason))
    },
    'loop-1',
    recorded.deps
  )
}

/** One run of the Flow's preparation steps over a runtime folder of its own, its pauses handed off and recorded. */
function setup(overrides: Partial<TaskInput> = {}) {
  const runtimeDir = overrides.runtimeDir ?? fixtureDir('prepare-run-')
  const control = createRunControl()
  const recorded = recordedHandoff()
  const handoff = handoffFor(runtimeDir, control, recorded)
  const calls: string[] = []
  const task = {
    runtimeDir,
    issueNumber: TASK,
    branch: BRANCH,
    worktreePath: join(runtimeDir, 'worktree'),
    developerContext: { knownFindingIds: [], requiredSources: [] },
    loopState: initialLoopState({
      loopId: 'loop-1',
      task: TASK,
      reviewers: ['reviewer', 'security'],
      models: {},
      maxRounds: 5,
      maxTaskMinutes: 0
    }),
    handoff,
    bound: {
      checkTaskDispatchReadiness: () => {
        calls.push('readiness')
        return { ready: true, output: 'ready' }
      },
      createTaskWorktree: () => {
        calls.push('worktree')
      },
      fetchSourceRevision: () => 'revision-1',
      installWorktreeDependencies: () => {},
      localGateControl: () => activeGate,
      probeAgentSandbox: async () => {
        calls.push('probe')
        return { ok: true as const }
      }
    },
    ...overrides
  } as unknown as TaskInput
  const run = (name: 'vinaya.prepare-run' | 'vinaya.prepare-sources') =>
    (createActions(task)[name] as unknown as Action)({} as never)
  return { task, run, control, recorded, runtimeDir, calls }
}

const paused = (runtimeDir: string) => readPauseState(runtimeDir, TASK)

describe('prepare-run reads the review policy', () => {
  test('an unreadable policy pauses through the handoff and the run input is still built', async () => {
    const runtimeDir = fixtureDir('prepare-run-live-')
    // The input is built without a policy read: a throw here would end the start before any record is written.
    const live = await liveTaskInput({ task: TASK, agent: 'claude', dryRun: false }, runtimeDir, runtimeDir, 'loop-1', {
      fetchTitle: () => 'A task',
      fetchLabels: () => [],
      policy: () => {
        throw new Error('trust-anchor read failed')
      },
      forge: testForge()
    })
    const { task, run, control, recorded, calls } = setup({
      reviewPolicy: live.reviewPolicy,
      runtimeDir
    })
    const result = await run('vinaya.prepare-run')
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('trust-anchor read failed')
    expect(recorded.calls).toEqual([
      'escalation:infrastructure',
      'pause-state:infrastructure',
      'comment:issue:infrastructure'
    ])
    expect(paused(runtimeDir)).toMatchObject({ reason: 'infrastructure', task: TASK })
    expect(control.halted).toBe(true)
    // Nothing was prepared or dispatched behind the refusal.
    expect(calls).toEqual([])
    expect(task.handoff).toBeDefined()
    // The handoff noted the cause its site named for the run-ended pause.
    expect(takeHandoffCause('loop-1')).toBe('forge-unreadable')
  })

  test('the pause records no policy digest, and a readable policy pauses nothing', async () => {
    const unreadable = await liveTaskInput(
      { task: TASK, agent: 'claude', dryRun: false },
      '/repo',
      '/runtime',
      'loop-1',
      {
        fetchTitle: () => 'A task',
        fetchLabels: () => [],
        policy: () => {
          throw new Error('unreadable')
        },
        ...testSides({
          findOpenPrForBranch: () => null,
          fetchFrozenBrief: () => 'brief',
          resolveIssueObjectives: () => ({ text: '', objectives: [], version: 'objectives' }) as never,
          fetchNewestIssueRulingOrdinal: () => 0
        })
      }
    )
    expect(await unreadable.inputVersions?.()).toMatchObject({ policyDigest: 'unknown' })

    const readable = setup({ reviewPolicy: () => ({}) as never })
    expect((await readable.run('vinaya.prepare-run')).exitCode).toBe(0)
    expect(readable.recorded.calls).toEqual([])
    expect(readable.control.halted).toBe(false)
  })
})

describe('prepare-run removes stale reviewer candidates', () => {
  test('a candidate and a scratch copy a prior run left are gone before any agent step; a verdict is kept', async () => {
    const { run, runtimeDir } = setup()
    const round = join(runtimeDir, 'tasks-execution', String(TASK), 'rounds', '2')
    mkdirSync(join(round, 'candidate'), { recursive: true })
    mkdirSync(join(round, 'reviewer-scratch'), { recursive: true })
    writeFileSync(join(round, 'candidate', 'stale.ts'), 'old\n')
    writeFileSync(join(round, 'reviewer-verdict.md'), 'verdict\n')
    expect((await run('vinaya.prepare-run')).exitCode).toBe(0)
    expect(existsSync(join(round, 'candidate'))).toBe(false)
    expect(existsSync(join(round, 'reviewer-scratch'))).toBe(false)
    expect(existsSync(join(round, 'reviewer-verdict.md'))).toBe(true)
  })
})

describe('prepare-run verifies the enforcement controls', () => {
  test('a disabled local gate pauses before any dispatch, naming the control and its remedy', async () => {
    const setupped = setup()
    setupped.task.bound = { ...setupped.task.bound, localGateControl: () => missingGate }
    const result = await setupped.run('vinaya.prepare-run')
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain("enforcement control 'local-gate' is inactive")
    expect(result.stdout).toContain('run `vinaya install`.')
    expect(paused(setupped.runtimeDir)).toMatchObject({ reason: 'infrastructure' })
    expect(setupped.control.halted).toBe(true)
    // No readiness check, worktree or probe ran behind the refusal.
    expect(setupped.calls).toEqual([])
  })
})

// The run's first two steps on the Engine runner: prepare-run, then a step that reads the task worktree.
const PREPARE_FLOW = `schema_version: "2.0"
id: prepare-flow
display_name: Prepare
description: Prepare-run, then a read of the worktree.
experimental: true
benchmarked: false
defaults:
  model: process-supplied
agents: []
steps:
  - { id: prepare-run, type: mechanical, action: vinaya.prepare-run }
  - { id: read-worktree, type: mechanical, action: test.read-worktree }
`

/** Runs PREPARE_FLOW on the Engine runner until prepare-run refuses, fixes the cause, then resumes the run. */
async function refuseThenResume(refuse: (task: TaskInput) => void, fix: (task: TaskInput) => void) {
  const folder = fixtureDir('prepare-run-flow-')
  writeFileSync(join(folder, 'flow.yaml'), PREPARE_FLOW)
  mkdirSync(join(folder, 'worker'))
  writeFileSync(join(folder, 'worker', 'grants.yaml'), 'role: worker\n')
  writeFileSync(join(folder, 'process.yaml'), 'id: prepare\nversion: "1"\nflow: flow.yaml\nroles:\n  - worker\n')
  const setupped = setup()
  const { task, calls, runtimeDir } = setupped
  task.bound = {
    ...task.bound,
    // The fake creates the worktree the later step reads.
    createTaskWorktree: () => {
      calls.push('worktree')
      mkdirSync(task.worktreePath, { recursive: true })
    }
  }
  refuse(task)
  const reads: boolean[] = []
  const prepareRun = createActions(task)['vinaya.prepare-run'] as ProcessAction
  const options: ProcessRunOptions = {
    process: loadProcess(folder),
    question: 'task 10',
    bindings: {
      actions: {
        'vinaya.prepare-run': (context) => prepareRun(context),
        'test.read-worktree': () => {
          reads.push(existsSync(task.worktreePath))
          return { exitCode: existsSync(task.worktreePath) ? 0 : 1 }
        }
      },
      decisions: {},
      roles: {}
    },
    checkpointer: new MemorySaver(),
    workingDirectoryRoot: folder,
    control: setupped.control
  }
  const paused = await startProcessRun(options)
  const pausedCalls = [...calls]
  fix(task)
  // The resume is a fresh leg: its own control, and a handoff that halts it.
  const control = createRunControl()
  task.handoff = handoffFor(runtimeDir, control, setupped.recorded)
  const resumed = await resumeProcessRun({ ...options, control }, paused.identity)
  return { paused, pausedCalls, resumed, reads, calls, setupped }
}

describe('a refused prepare-run runs again when the Engine run resumes', () => {
  test('inactive enforcement controls refuse; once fixed, the resume runs prepare-run and creates the worktree', async () => {
    const run = await refuseThenResume(
      (task) => {
        task.bound = { ...task.bound, localGateControl: () => missingGate }
      },
      (task) => {
        task.bound = { ...task.bound, localGateControl: () => activeGate }
      }
    )
    expect(run.paused.reason).toBe('paused')
    // Nothing read the worktree behind the refusal, and the refusal was not recorded as prepare-run's result.
    expect(run.pausedCalls).toEqual([])
    if (run.paused.reason === 'paused') expect(run.paused.checkpoint?.results['prepare-run']).toBeUndefined()
    expect(run.resumed.reason).toBe('completed')
    expect(run.calls).toEqual(['readiness', 'worktree'])
    // The worktree existed before the later step read it.
    expect(run.reads).toEqual([true])
  })

  test('an unready dispatch pauses instead of running on; once ready, the resume creates the worktree', async () => {
    let ready = false
    let readinessChecks = 0
    const run = await refuseThenResume(
      (task) => {
        task.bound = {
          ...task.bound,
          checkTaskDispatchReadiness: () => {
            readinessChecks += 1
            return ready ? { ready: true, output: 'ready' } : { ready: false, output: 'task 9 has not merged' }
          }
        }
      },
      () => {
        ready = true
      }
    )
    expect(run.paused.reason).toBe('paused')
    expect(run.pausedCalls).toEqual([])
    expect(run.setupped.recorded.calls).toContain('pause-state:escalation')
    expect(run.resumed.reason).toBe('completed')
    expect(readinessChecks).toBe(2)
    expect(run.calls).toEqual(['worktree'])
    expect(run.reads).toEqual([true])
  })
})

describe('prepare-run proves the agent sandbox', () => {
  for (const vendor of ['claude-code', 'codex'] as const) {
    test(`a probe that cannot run a command pauses sandbox_refused for the Operator (${vendor})`, async () => {
      const generatedRoot = fixtureDir('prepare-run-roles-')
      const launchers = createRoleLaunchers({ vendor, generatedRoot })
      const probed: SandboxProbePlan[] = []
      const setupped = setup()
      setupped.task.sandboxPlan = () =>
        sandboxProbePlanFor(vendor, launchers.developer!, join(generatedRoot, 'developer'), setupped.task.worktreePath)
      setupped.task.bound = {
        ...setupped.task.bound,
        probeAgentSandbox: async (plan) => {
          setupped.calls.push('probe')
          probed.push(plan)
          return { ok: false, error: 'bwrap: No permissions to create new namespace' }
        }
      }
      const result = await setupped.run('vinaya.prepare-run')
      expect(result.exitCode).toBe(1)
      // The plan has the shape of the launch the Engine generated for this vendor.
      expect(probed).toHaveLength(1)
      expect(probed[0]?.agent).toBe(vendor === 'claude-code' ? 'claude' : 'codex')
      if (probed[0]?.agent === 'claude')
        expect(probed[0].settingsPath).toBe(join(generatedRoot, 'developer', 'role-settings.json'))
      // The Developer's own settings: the permission profile it launches with.
      else if (probed[0]?.agent === 'codex') expect(probed[0].configToml).toContain('default_permissions =')
      // The probe ran after the worktree and before any agent step.
      expect(setupped.calls).toEqual(['readiness', 'worktree', 'probe'])
      const held = paused(setupped.runtimeDir)
      expect(held).toMatchObject({ reason: 'sandbox_refused', infrastructureRetries: 0 })
      expect(isHostRepairPause(held!.reason)).toBe(true)
      expect(held!.detail).toContain('No permissions to create new namespace')
      expect(held!.detail).toBe(
        new DispatchSandboxRefused(
          { agent: probed[0]!.agent, error: 'bwrap: No permissions to create new namespace' },
          `task ${TASK}`
        ).message
      )
      expect(setupped.recorded.calls).toEqual([
        'escalation:sandbox_refused',
        'pause-state:sandbox_refused',
        'comment:issue:sandbox_refused'
      ])
      expect(setupped.control.halted).toBe(true)
    })
  }

  test('a probe that runs a command lets the run on', async () => {
    const setupped = setup({ sandboxPlan: () => ({ agent: 'claude' }) as never })
    expect((await setupped.run('vinaya.prepare-run')).exitCode).toBe(0)
    expect(setupped.calls).toEqual(['readiness', 'worktree', 'probe'])
    expect(setupped.recorded.calls).toEqual([])
  })
})

describe('prepare-run installs the task worktree dependencies', () => {
  test('a passing start installs once, with the task worktree, after the worktree and before the probe', async () => {
    const setupped = setup({ sandboxPlan: () => ({ agent: 'claude' }) as never })
    const installed: string[] = []
    setupped.task.bound = {
      ...setupped.task.bound,
      installWorktreeDependencies: (path: string) => {
        setupped.calls.push('install')
        installed.push(path)
      }
    }
    expect((await setupped.run('vinaya.prepare-run')).exitCode).toBe(0)
    expect(installed).toEqual([setupped.task.worktreePath])
    expect(setupped.calls).toEqual(['readiness', 'worktree', 'install', 'probe'])
    expect(setupped.recorded.calls).toEqual([])
  })

  test('a failed install pauses infrastructure naming the worktree, before the probe and any Developer turn', async () => {
    const setupped = setup({ sandboxPlan: () => ({ agent: 'claude' }) as never })
    setupped.task.bound = {
      ...setupped.task.bound,
      installWorktreeDependencies: () => {
        setupped.calls.push('install')
        throw new Error('dependency install failed (exit 1): lockfile had changes')
      }
    }
    const result = await setupped.run('vinaya.prepare-run')
    expect(result.exitCode).toBe(1)
    const held = paused(setupped.runtimeDir)
    expect(held).toMatchObject({ reason: 'infrastructure' })
    expect(held!.detail).toContain(setupped.task.worktreePath)
    expect(held!.detail).toContain('lockfile had changes')
    expect(setupped.calls).toEqual(['readiness', 'worktree', 'install'])
    expect(takeHandoffCause('loop-1')).toBe('run-setup-failed')
    expect(setupped.control.halted).toBe(true)
  })

  test('after a failed install, the resume runs prepare-run again and installs', async () => {
    let fixed = false
    let installsBeforeFix = -1
    const installs: string[] = []
    const run = await refuseThenResume(
      (task) => {
        task.bound = {
          ...task.bound,
          installWorktreeDependencies: (path: string) => {
            installs.push(path)
            if (!fixed) throw new Error('registry unreachable')
          }
        }
      },
      () => {
        installsBeforeFix = installs.length
        fixed = true
      }
    )
    expect(run.paused.reason).toBe('paused')
    expect(installsBeforeFix).toBe(1)
    expect(run.setupped.recorded.calls).toContain('pause-state:infrastructure')
    expect(run.resumed.reason).toBe('completed')
    expect(installs).toEqual([run.setupped.task.worktreePath, run.setupped.task.worktreePath])
  })
})

const source = (overrides: Partial<PreparedSource>): PreparedSource => ({
  sourceId: URL_SOURCE,
  canonicalUri: URL_SOURCE,
  requirementText: URL_SOURCE,
  governs: 'hooks',
  objectiveIds: [1],
  retrievedAt: '2026-10-14T00:00:00.000Z',
  versionOrRevision: null,
  contentDigest: 'sha256:abc',
  mediaType: 'text/markdown',
  deliveryMode: 'retrieval_tool',
  snapshotRef: null,
  freshnessPolicy: 'pinned',
  trustClassification: 'public_web_untrusted',
  ...overrides
})

const manifestOf = (sources: PreparedSource[]) => ({ round: 1, sources }) as unknown as RequiredSourceManifest

describe('prepare-sources pauses on a source it cannot read', () => {
  test('an unreadable source pauses missing_source before the Developer is dispatched', async () => {
    const unreadable = source({
      deliveryMode: 'unavailable',
      contentDigest: null,
      unavailable: { reason: 'login_required', detail: 'the page asks for a sign-in' }
    })
    const setupped = setup({
      prepareSources: async () => ({ manifest: manifestOf([unreadable]), unavailable: [unreadable] })
    })
    const result = await setupped.run('vinaya.prepare-sources')
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain(`${URL_SOURCE} (login_required: the page asks for a sign-in)`)
    const held = paused(setupped.runtimeDir)
    expect(held).toMatchObject({ reason: 'missing_source' })
    expect(isHostRepairPause(held!.reason)).toBe(false)
    expect(setupped.recorded.calls).toEqual([
      'escalation:missing_source',
      'pause-state:missing_source',
      'comment:issue:missing_source'
    ])
    expect(setupped.control.halted).toBe(true)
    // The turn is never judged against sources it was not given.
    expect(setupped.task.developerContext.requiredSources).toEqual([])
  })

  test('a missing worktree pauses as an infrastructure stop naming its path, never as a missing source', async () => {
    const missing = join(fixtureDir('prepare-sources-gone-'), 'worktree')
    const setupped = setup({
      prepareSources: async () => {
        throw new SourceReaderUnavailable(missing, 'the worktree does not exist')
      }
    })
    const result = (await setupped.run('vinaya.prepare-sources')) as Result & { refused?: boolean }
    expect(result.exitCode).toBe(1)
    expect(result.refused).toBe(true)
    expect(result.stdout).toContain(missing)
    const held = paused(setupped.runtimeDir)
    expect(held).toMatchObject({ reason: 'infrastructure' })
    expect(held!.detail).toContain(missing)
    expect(setupped.recorded.calls).not.toContain('pause-state:missing_source')
    expect(setupped.control.halted).toBe(true)
  })

  test('readable sources become the sources the Developer turn is judged against', async () => {
    const setupped = setup({
      prepareSources: async () => ({ manifest: manifestOf([source({})]), unavailable: [] })
    })
    const result = await setupped.run('vinaya.prepare-sources')
    expect(result).toEqual({ exitCode: 0, stdout: 'revision-1' })
    expect(setupped.task.developerContext.requiredSources).toEqual([URL_SOURCE])
    expect(setupped.recorded.calls).toEqual([])
  })
})

describe('an empty fetch issues no source receipt on the Engine path', () => {
  const page = (body: string): FetchDocumentationDeps => ({
    resolve: async () => [{ address: '93.184.215.14', family: 4 }],
    request: async () => ({
      status: 200,
      headers: { 'content-type': 'text/markdown' },
      body: new TextEncoder().encode(body),
      framed: true
    }),
    now: () => new Date('2026-10-14T00:00:00.000Z')
  })
  const completedTurn = {
    turnResult: {
      schemaVersion: 1,
      status: 'completed',
      summary: 'Done.',
      confidence: 90,
      confidenceExplanation: 'Tested.',
      addressedFindingIds: [],
      sourceUses: [{ source: URL_SOURCE, use: 'read the hooks page' }],
      reportedChecks: null
    }
  }

  const fetchThenValidate = async (body: string) => {
    const runtimeDir = fixtureDir('prepare-run-fetch-')
    const live = engineLiveDevToolsContext({
      recordLaunch: () => 'test-run',
      completeLaunch: () => {},
      branch: BRANCH,
      worktreePath: '/worktree',
      task: TASK,
      runtimeDir,
      agent: 'claude',
      repo: null,
      round: () => 1,
      deps: { ...fakeDeps(makeWorld()), fetchDocumentationDeps: page(body) }
    })
    const fetched = await live.context.fetchDocumentation({ url: URL_SOURCE })
    const setupped = setup({
      runtimeDir,
      developerContext: { knownFindingIds: [], requiredSources: [URL_SOURCE] },
      reviewRound: () => 1
    })
    setupped.task.bound = { ...setupped.task.bound, findOpenPrForBranch: () => ({ number: 70, branch: BRANCH }) }
    const validate = () =>
      (createActions(setupped.task)['vinaya.validate-developer-output'] as unknown as Action)({
        results: { develop: { kind: 'agent-spawn', nodeId: 'develop', exitCode: 0, events: [completedTurn] } }
      } as never)
    return { fetched, runtimeDir, validate }
  }

  test('an empty body records no receipt, and a completed turn citing the source is rejected', async () => {
    const { fetched, runtimeDir, validate } = await fetchThenValidate('')
    expect(fetched.ok).toBe(true)
    if (fetched.ok) expect(fetched.result.receipt).toMatchObject({ recorded: false })
    expect(existsSync(sourceReceiptsPath(developerSourceStoreDir(runtimeDir, TASK)))).toBe(false)
    // Rejected, never thrown: the turn is sent back for its one correction, naming the missing receipt.
    const rejected = (await validate()) as { exitCode: number; stdout: string }
    expect(rejected.exitCode).toBe(1)
    const record = JSON.parse(rejected.stdout) as { sendBack: { kind: string; failures: string[] } }
    expect(record.sendBack.kind).toBe('correction')
    expect(record.sendBack.failures.join(' ')).toContain('no delivery receipt the controller recorded')
  })

  test('real content records a receipt, and the citation is accepted', async () => {
    const { fetched, runtimeDir, validate } = await fetchThenValidate(`# Hooks\n\n${'Documentation. '.repeat(100)}`)
    expect(fetched.ok).toBe(true)
    if (fetched.ok) expect(fetched.result.receipt).toMatchObject({ recorded: true })
    expect(existsSync(sourceReceiptsPath(developerSourceStoreDir(runtimeDir, TASK)))).toBe(true)
    expect(await validate()).toMatchObject({ exitCode: 0 })
  })
})

// The readiness output a real run paused on: both blocking findings are forge reads that did not complete.
const FORGE_OUTAGE_OUTPUT = [
  '$ bun check-dispatch-readiness.ts some-tranche-v1 16',
  '{"schema":1,"check":"dispatch-readiness","severity":"warning","message":"dispatch-readiness: could not read \\"principals\\" from vinaya.config.json on the default branch: Get \\"https://api.github.com/repos/o/r/contents/vinaya.config.json\\": net/http: TLS handshake timeout"}',
  '{"schema":1,"check":"dispatch-readiness","severity":"error","message":"dispatch-gate prior-tranche-archival severity:infra — could not read the active tranches (Command failed: gh issue list --repo o/r); whether a prior tranche is archived is unknown."}',
  '',
  '$ bun verify-dispatch.ts some-tranche-v1 16 --existing-work',
  'verify-dispatch: READY TO DISPATCH',
  '',
  'enforcement controls',
  'all required controls are active'
].join('\n')

const DEPENDENCY_FINDING =
  'dispatch-gate depends-on: task 10 depends on 9 (#9), whose PR is not merged yet — not dispatchable, it serializes behind it.'
const DEPENDENCY_OUTPUT = [
  '$ bun check-dispatch-readiness.ts --issue 10',
  JSON.stringify({ schema: 1, check: 'dispatch-readiness', severity: 'error', message: DEPENDENCY_FINDING }),
  '$ bun verify-dispatch.ts --issue 10 --existing-work',
  'dispatch-readiness: NOT READY',
  `  ✗ ${DEPENDENCY_FINDING}`,
  'leftover-detection: clean',
  'verify-dispatch: NOT READY',
  'all required controls are active'
].join('\n')

describe('setup waits within a fixed bound for unmerged dependencies', () => {
  test('waits only when both readiness reports fail solely on dependencies', () => {
    expect(readinessWaitsForDependency(DEPENDENCY_OUTPUT)).toBe(true)
    expect(readinessWaitsForDependency(`${DEPENDENCY_OUTPUT}\n  ✗ conflicting task is open`)).toBe(false)
    expect(
      readinessWaitsForDependency(DEPENDENCY_OUTPUT.replace('leftover-detection: clean', 'leftover-detection: stop'))
    ).toBe(false)
    expect(readinessWaitsForDependency(FORGE_OUTAGE_OUTPUT)).toBe(false)
    expect(readinessWaitsForDependency(DEPENDENCY_OUTPUT.replace('verify-dispatch: NOT READY', 'script crashed'))).toBe(
      false
    )
  })

  for (const merges of [true, false]) {
    test(
      merges
        ? 'creates the worktree only after the dependency merges'
        : 'pauses only when the total dependency wait bound is spent',
      async () => {
        let now = 0
        let checks = 0
        const sleeps: number[] = []
        const { task, run, calls, recorded, runtimeDir } = setup()
        task.bound = {
          ...task.bound,
          dependencyClock: {
            now: () => now,
            sleep: async (ms) => {
              expect(calls).not.toContain('worktree')
              sleeps.push(ms)
              now += ms
            }
          },
          checkTaskDispatchReadiness: () => {
            checks++
            return merges && checks > 2 ? { ready: true, output: 'ready' } : { ready: false, output: DEPENDENCY_OUTPUT }
          }
        }
        const result = await run('vinaya.prepare-run')
        expect(sleeps.every((ms) => ms === DEPENDENCY_WAIT_INTERVAL_MS)).toBe(true)
        if (merges) {
          expect(result.exitCode).toBe(0)
          expect(now).toBe(2 * DEPENDENCY_WAIT_INTERVAL_MS)
          expect(calls).toContain('worktree')
          expect(recorded.calls).toEqual([])
        } else {
          expect(result.exitCode).toBe(1)
          expect(now).toBe(DEPENDENCY_WAIT_BOUND_MS)
          expect(calls).not.toContain('worktree')
          expect(paused(runtimeDir)).toMatchObject({ reason: 'escalation' })
          expect(paused(runtimeDir)?.detail).toContain(DEPENDENCY_FINDING)
          expect(paused(runtimeDir)?.detail).toContain('needs a ruling')
        }
      }
    )
  }
})

describe('setup re-checks readiness across a forge outage', () => {
  test('a readiness result that failed only on forge reads is told apart from a real not-ready', () => {
    expect(readinessFailedOnForgeRead(FORGE_OUTAGE_OUTPUT)).toBe(true)
    expect(readinessFailedOnForgeRead('task 9 has not merged')).toBe(false)
    expect(
      readinessFailedOnForgeRead(
        FORGE_OUTAGE_OUTPUT.replace(
          'severity:infra — could not read the active tranches',
          'prior tranche agent-confinement-v1 is not archived'
        )
      )
    ).toBe(false)
    expect(readinessFailedOnForgeRead(FORGE_OUTAGE_OUTPUT.replace('READY TO DISPATCH', 'NOT READY'))).toBe(false)
  })

  test('a forge read that fails once and then completes creates the worktree with no pause', async () => {
    const results = [
      { ready: false, output: FORGE_OUTAGE_OUTPUT },
      { ready: true, output: 'ready' }
    ]
    const sleeps: number[] = []
    const { task, run, recorded, runtimeDir, calls } = setup()
    task.bound = {
      ...task.bound,
      checkTaskDispatchReadiness: () => {
        calls.push('readiness')
        return results.shift() ?? { ready: true, output: 'ready' }
      },
      setupRetrySleep: async (ms: number) => {
        sleeps.push(ms)
      }
    }
    const result = await run('vinaya.prepare-run')
    expect(result.exitCode).toBe(0)
    expect(calls.filter((c) => c === 'readiness')).toHaveLength(2)
    expect(calls).toContain('worktree')
    expect(sleeps).toHaveLength(1)
    expect(recorded.calls).toEqual([])
    expect(paused(runtimeDir)).toBeNull()
  })

  test('a forge outage that never ends pauses only after the retry bound is spent', async () => {
    const sleeps: number[] = []
    const { task, run, recorded, calls } = setup()
    task.bound = {
      ...task.bound,
      checkTaskDispatchReadiness: () => {
        calls.push('readiness')
        return { ready: false, output: FORGE_OUTAGE_OUTPUT }
      },
      setupRetrySleep: async (ms: number) => {
        sleeps.push(ms)
      }
    }
    const result = await run('vinaya.prepare-run')
    expect(result.exitCode).toBe(1)
    expect(sleeps.length).toBeGreaterThan(0)
    expect(calls.filter((c) => c === 'readiness')).toHaveLength(sleeps.length + 1)
    expect(calls).not.toContain('worktree')
    expect(recorded.calls).toContain('pause-state:escalation')
  })

  test('a real not-ready pauses at once with no retry', async () => {
    const sleeps: number[] = []
    const { task, run, recorded, calls } = setup()
    task.bound = {
      ...task.bound,
      checkTaskDispatchReadiness: () => {
        calls.push('readiness')
        return { ready: false, output: 'task 9 has not merged' }
      },
      setupRetrySleep: async (ms: number) => {
        sleeps.push(ms)
      }
    }
    const result = await run('vinaya.prepare-run')
    expect(result.exitCode).toBe(1)
    expect(sleeps).toEqual([])
    expect(calls.filter((c) => c === 'readiness')).toHaveLength(1)
    expect(recorded.calls).toContain('pause-state:escalation')
  })

  const connectionFailure = () =>
    new Error('Get "https://api.github.com/repos/o/r/contents/x": net/http: TLS handshake timeout')

  test('a review policy read that fails to connect once is read again instead of pausing', async () => {
    let reads = 0
    const sleeps: number[] = []
    const { task, run, recorded, calls } = setup({
      reviewPolicy: () => {
        reads += 1
        if (reads === 1) throw connectionFailure()
        return undefined as never
      }
    } as Partial<TaskInput>)
    task.bound = { ...task.bound, setupRetrySleep: async (ms: number) => void sleeps.push(ms) }
    const result = await run('vinaya.prepare-run')
    expect(result.exitCode).toBe(0)
    expect(reads).toBe(2)
    expect(sleeps).toHaveLength(1)
    expect(calls).toContain('worktree')
    expect(recorded.calls).toEqual([])
  })

  test('a dependency install that fails to connect once is run again instead of pausing', async () => {
    let installs = 0
    const sleeps: number[] = []
    const { task, run, recorded } = setup()
    task.bound = {
      ...task.bound,
      installWorktreeDependencies: () => {
        installs += 1
        if (installs === 1) throw connectionFailure()
      },
      setupRetrySleep: async (ms: number) => void sleeps.push(ms)
    }
    const result = await run('vinaya.prepare-run')
    expect(result.exitCode).toBe(0)
    expect(installs).toBe(2)
    expect(sleeps).toHaveLength(1)
    expect(recorded.calls).toEqual([])
  })

  test('a dependency install that fails for any other reason pauses at once', async () => {
    const sleeps: number[] = []
    const { task, run, recorded } = setup()
    task.bound = {
      ...task.bound,
      installWorktreeDependencies: () => {
        throw new Error('lockfile is out of date')
      },
      setupRetrySleep: async (ms: number) => void sleeps.push(ms)
    }
    const result = await run('vinaya.prepare-run')
    expect(result.exitCode).toBe(1)
    expect(sleeps).toEqual([])
    expect(recorded.calls).toContain('pause-state:infrastructure')
  })
})
