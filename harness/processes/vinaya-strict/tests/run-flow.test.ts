import { assessRound } from '../tools/dev-review-policy/assess-round'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { describe, expect, test } from 'bun:test'
import { MemorySaver } from '@langchain/langgraph'
import { readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { parse } from 'yaml'

import { createRunControl, type RunOutcome, type SpawnedProcessLike } from '@attalabs/vinaya-engine'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  resumeProcessRun,
  startProcessRun,
  type ActionRegistry,
  type ProcessRunOptions
} from '@harness/kernel/loops/runtimes/engine/run-process'
import {
  checkTaskDispatchReadiness,
  createTaskWorktree,
  fetchSourceRevision,
  findOpenPrForBranch
} from '../loops/dev-review/driver/developer-dispatch'
import { publishRound } from '../loops/dev-review/driver/publication'
import { cleanupAllReviewerIsolationArtifacts } from '../loops/dev-review/driver/reviewer-isolation'
import { enforcementControlsActive } from '@harness/kernel/gates/enforcement-controls'
import { probeAgentSandbox } from '@harness/kernel/adapters/agents/sandbox-probe'
import { handoffFindings } from '../loops/dev-review/driver/developer-defaults'
import { runCliChecks } from '@harness/kernel/gates/checks/run-checks'
import { validateDeveloperTurnResult } from '../executing/developer/developer-turn-result'
import { classifyReviewOutcome } from '../executing/code-reviewer/review-result'
import {
  ACTION_BINDINGS,
  classifyDeveloperOutput,
  classifyGateResult,
  classifyReviewerOutputs,
  createActions,
  createRoleLaunchers,
  decisions,
  dispatchReviewers,
  type TaskInput
} from '../executing/actions'

const processFolder = resolve(import.meta.dir, '..')
const loaded = loadProcess(processFolder, { flow: 'v1' })

interface FlowStep {
  id: string
  type: string
  action?: string
  role?: string
  decision?: unknown
}
const steps = (parse(readFileSync(loaded.flowPath, 'utf8')) as { steps: FlowStep[] }).steps
const STEP_IDS = steps.map((step) => step.id)

describe('bindings cover the Flow', () => {
  test('every mechanical action, decision and role has an entry', () => {
    const actionNames = steps.flatMap((step) => (step.type === 'mechanical' && step.action ? [step.action] : []))
    expect(actionNames.filter((name) => !Object.hasOwn(ACTION_BINDINGS, name))).toEqual([])
    const decisionIds = steps.flatMap((step) => (step.decision ? [step.id] : []))
    expect(decisionIds.filter((id) => !Object.hasOwn(decisions, id))).toEqual([])
    const roles = createRoleLaunchers({ vendor: 'claude-code', generatedRoot: fixtureDir('roles-') })
    const flowRoles = steps.flatMap((step) => (step.type === 'agent' && step.role ? [step.role] : []))
    expect(flowRoles.filter((role) => !Object.hasOwn(roles, role))).toEqual([])
    expect(Object.keys(roles).sort()).toEqual(['code-reviewer', 'developer', 'plan-reviewer', 'security-reviewer'])
  })

  test('each loop-backed entry records the function it adapts', () => {
    const adapts = (name: string) => ACTION_BINDINGS[name]?.adapts
    expect(adapts('vinaya.prepare-run')).toEqual([
      checkTaskDispatchReadiness,
      createTaskWorktree,
      cleanupAllReviewerIsolationArtifacts,
      enforcementControlsActive,
      probeAgentSandbox
    ])
    expect(adapts('vinaya.prepare-run')?.[0]).toBe(checkTaskDispatchReadiness)
    expect(adapts('vinaya.prepare-run')?.[1]).toBe(createTaskWorktree)
    expect(adapts('vinaya.reconcile-external-state')?.[0]).toBe(findOpenPrForBranch)
    expect(adapts('vinaya.prepare-sources')?.[0]).toBe(fetchSourceRevision)
    expect(adapts('vinaya.validate-developer-output')?.[0]).toBe(validateDeveloperTurnResult)
    expect(adapts('vinaya.classify-developer-output')?.[0]).toBe(classifyDeveloperOutput)
    expect(adapts('harness.run-gates')?.[0]).toBe(runCliChecks)
    expect(adapts('vinaya.assess-gate')?.[0]).toBe(assessRound)
    expect(adapts('vinaya.validate-reviewer-outputs')?.[0]).toBe(classifyReviewOutcome)
    expect(adapts('vinaya.classify-reviewer-outputs')?.[0]).toBe(classifyReviewerOutputs)
    expect(adapts('vinaya.assess-round')?.[0]).toBe(assessRound)
    expect(adapts('vinaya.build-revision-handoff')?.[0]).toBe(handoffFindings)
    expect(adapts('harness.publish')?.[0]).toBe(publishRound)
    expect(adapts('vinaya.classify-gate-result')?.[0]).toBe(classifyGateResult)
    expect(adapts('vinaya.dispatch-reviewers')?.[0]).toBe(dispatchReviewers)
  })
})

describe('bindings read run state when their step runs', () => {
  const review = (role: string) => ({
    reviewResult: {
      schemaVersion: 1,
      role,
      status: 'completed',
      headSha: 'abc123',
      manifestDigest: 'digest',
      summary: 'ok',
      findings: [],
      objectiveResults: []
    }
  })
  const agentResult = (output: unknown) =>
    ({ kind: 'agent-spawn', nodeId: 'x', exitCode: 0, events: [output] }) as never

  test('publish receives the pull request number and head found when it runs', async () => {
    const published: Array<{ root: string; input: Record<string, unknown> }> = []
    let prNumber: number | null = null
    const task = {
      runtimeDir: '/runtime',
      branch: 'task/issue-9',
      issueNumber: 9,
      worktreePath: '/repo/.worktrees/task/issue-9',
      reviewRound: () => 2,
      // No step has recorded a state, so the rounds are those the task's input starts with.
      loopState: { rounds: [{ round: 1, confidence: null }] },
      publish: (at: Record<string, unknown>) => ({ task: 9, ...at }),
      bound: {
        findOpenPrForBranch: (branch: string) => (branch === 'task/issue-9' && prNumber ? { number: prNumber } : null),
        readWorktreeHead: (path: string) => (path === '/repo/.worktrees/task/issue-9' ? 'abc123' : null),
        publishRound: (root: string, input: Record<string, unknown>) => void published.push({ root, input })
      }
    } as unknown as TaskInput
    const publish = createActions(task)['harness.publish'] as (context: never) => unknown
    await expect(publish({} as never) as Promise<unknown>).rejects.toThrow('no open pull request')
    // The pull request is opened after the task started, before the publish step runs.
    prNumber = 4242
    await publish({} as never)
    expect(published).toEqual([
      {
        root: '/runtime',
        input: { task: 9, prNumber: 4242, expectedHead: 'abc123', round: 2, rounds: [{ round: 1, confidence: null }] }
      }
    ])
  })

  test('validating the reviewer outputs holds both verdicts for the round in progress', async () => {
    const held: Array<[string, number, number, string, string]> = []
    const task = {
      runtimeDir: '/runtime',
      issueNumber: 9,
      reviewRound: () => 3,
      buildVerdict: (role: string) => ({ observation: { role }, rendered: `rendered ${role}` }),
      bound: {
        writeHeldVerdict: (root: string, issue: number, round: number, role: string, text: string) =>
          void held.push([root, issue, round, role, text])
      }
    } as unknown as TaskInput
    const validate = createActions(task)['vinaya.validate-reviewer-outputs'] as (context: never) => unknown
    const results = {
      'code-review': agentResult(review('code-reviewer')),
      'security-review': agentResult(review('security-reviewer'))
    }
    await validate({ results } as never)
    expect(held).toEqual([
      ['/runtime', 9, 3, 'reviewer', 'rendered reviewer'],
      ['/runtime', 9, 3, 'security', 'rendered security']
    ])
  })

  test('an invalid reviewer output holds nothing and is retried, never thrown', async () => {
    const held: unknown[] = []
    const task = {
      reviewRound: () => 1,
      buildVerdict: (role: string) => ({ observation: { role }, rendered: '' }),
      bound: { writeHeldVerdict: () => void held.push(1) }
    } as unknown as TaskInput
    const validate = createActions(task)['vinaya.validate-reviewer-outputs'] as (context: never) => Promise<{
      exitCode: number
      stdout: string
    }>
    const results = { 'code-review': agentResult(review('code-reviewer')), 'security-review': agentResult({}) }
    const result = await validate({ results } as never)
    expect(result.exitCode).toBe(1)
    expect((JSON.parse(result.stdout) as { next: string }).next).toBe('retry')
    expect(held).toEqual([])
  })
})

const STEP_OF_ROLE: Record<string, string> = {
  developer: 'develop',
  'code-reviewer': 'code-review',
  'security-reviewer': 'security-review'
}

interface Scenario {
  /** Exit codes the gate step reports in turn; the last repeats. */
  gates?: number[]
  /** Exit codes the assessment step reports in turn (non-zero asks for a revision); the last repeats. */
  assessments?: number[]
  /** Exit codes the mergeability step before the reviewers reports in turn (1: a conflicting head); the last repeats. */
  mergeable?: number[]
  /** Exit codes the mergeability step before publication reports in turn (1: a conflicting head); the last repeats. */
  publishMergeable?: number[]
  /** Spawns for these roles never exit on their own. */
  hang?: string[]
  onSpawn?: (role: string) => void
  onAction?: (step: string) => void
}

function setup(scenario: Scenario = {}) {
  const stepCalls: Record<string, number> = Object.fromEntries(STEP_IDS.map((id) => [id, 0]))
  const spawns: string[] = []
  const killed: string[] = []
  const gates = [...(scenario.gates ?? [0])]
  let lastGate = 0
  const assessments = [...(scenario.assessments ?? [0])]
  const mergeable = [...(scenario.mergeable ?? [0])]
  const publishMergeable = [...(scenario.publishMergeable ?? [0])]
  const next = (queue: number[]) => (queue.length > 1 ? (queue.shift() as number) : (queue[0] ?? 0))

  const real = createActions({ reviewRound: () => 1 } as unknown as TaskInput)
  const actions: ActionRegistry = Object.fromEntries(
    Object.keys(ACTION_BINDINGS).map((name) => [
      name,
      async (context) => {
        stepCalls[context.nodeId] = (stepCalls[context.nodeId] ?? 0) + 1
        scenario.onAction?.(context.nodeId)
        if (name === 'harness.run-gates') {
          lastGate = next(gates)
          return { exitCode: lastGate }
        }
        // The gate assessment's own decision is replaced: a red gate sends the Developer back.
        if (name === 'vinaya.assess-gate') return { exitCode: lastGate === 0 ? 0 : 1 }
        if (name === 'vinaya.assess-round') return { exitCode: next(assessments) }
        if (name === 'vinaya.check-mergeability') return { exitCode: next(mergeable) }
        if (name === 'vinaya.check-publish-mergeability') return { exitCode: next(publishMergeable) }
        if (
          name === 'vinaya.classify-gate-result' ||
          name === 'vinaya.classify-developer-output' ||
          name === 'vinaya.classify-reviewer-outputs' ||
          name === 'vinaya.dispatch-reviewers'
        ) {
          return (real[name] as NonNullable<ActionRegistry[string]>)(context)
        }
        return { exitCode: 0 }
      }
    ])
  )

  const generatedRoot = fixtureDir('flow-roles-')
  const roles = createRoleLaunchers({ vendor: 'claude-code', generatedRoot })
  const spawnFn: ProcessRunOptions['spawnFn'] = (_command, args) => {
    const settings = args[args.indexOf('--settings') + 1] ?? ''
    const role = basename(dirname(settings))
    spawns.push(role)
    const step = STEP_OF_ROLE[role] ?? role
    stepCalls[step] = (stepCalls[step] ?? 0) + 1
    scenario.onSpawn?.(role)
    return fakeAgent(role, scenario.hang?.includes(role) ?? false, () => killed.push(role))
  }

  const options: ProcessRunOptions = {
    process: loaded,
    question: 'the task',
    bindings: { actions, decisions, roles },
    checkpointer: new MemorySaver(),
    workingDirectoryRoot: fixtureDir('flow-root-'),
    spawnFn
  }
  return { options, stepCalls, spawns, killed }
}

function fakeAgent(_role: string, hang: boolean, onKill: () => void): SpawnedProcessLike {
  const closeListeners: Array<(code: number | null) => void> = []
  let stdout: ((chunk: string) => void) | undefined
  return {
    stdin: {
      write: () => {},
      end: () => {
        if (hang) return
        setTimeout(() => {
          stdout?.('{"type":"result"}\n')
          for (const listener of closeListeners) listener(0)
        }, 0)
      }
    },
    stdout: {
      on: (_event, listener) => {
        stdout = listener as (chunk: string) => void
      }
    },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') closeListeners.push(listener)
    }) as SpawnedProcessLike['on'],
    kill: () => {
      onKill()
      for (const listener of closeListeners) listener(null)
    }
  }
}

const everyStepOnce = Object.fromEntries(STEP_IDS.map((id) => [id, 1]))

function completedSteps(outcome: RunOutcome): string[] {
  return outcome.reason === 'completed' || outcome.reason === 'exhausted' ? Object.keys(outcome.checkpoint.results) : []
}

describe('the Vinaya Flow on the Engine, with stub agents', () => {
  test('green path ends at publish-ready-for-merge', async () => {
    const { options, stepCalls } = setup()
    const outcome = await startProcessRun(options)
    expect(outcome.reason).toBe('completed')
    expect(stepCalls).toEqual(everyStepOnce)
    expect(completedSteps(outcome)).toContain('publish-ready-for-merge')
  })

  test('a red gate loops back to develop once, then goes green', async () => {
    const { options, stepCalls } = setup({ gates: [1, 0] })
    const outcome = await startProcessRun(options)
    expect(outcome.reason).toBe('completed')
    expect(stepCalls.develop).toBe(2)
    expect(stepCalls['run-mechanical-gates']).toBe(2)
    expect(stepCalls['code-review']).toBe(1)
    expect(stepCalls['publish-ready-for-merge']).toBe(1)
  })

  test('an assessment asking for revision loops back to develop once, then is clean', async () => {
    const { options, stepCalls } = setup({ assessments: [1, 0] })
    const outcome = await startProcessRun(options)
    expect(outcome.reason).toBe('completed')
    expect(stepCalls.develop).toBe(2)
    expect(stepCalls['code-review']).toBe(2)
    expect(stepCalls['assess-round']).toBe(2)
    expect(stepCalls['publish-ready-for-merge']).toBe(1)
  })

  test('a CONFLICTING head is sent back to the Developer before reviewer dispatch and again before publish', async () => {
    const order: string[] = []
    const { options, stepCalls } = setup({
      mergeable: [1, 0],
      publishMergeable: [1, 0],
      onAction: (step) => order.push(step),
      onSpawn: (role) => order.push(STEP_OF_ROLE[role] ?? role)
    })
    const outcome = await startProcessRun(options)
    expect(outcome.reason).toBe('completed')
    // The head that conflicted before review reached no reviewer: the Developer ran again first.
    const firstConflict = order.indexOf('check-mergeability')
    expect(order.indexOf('code-review')).toBeGreaterThan(order.indexOf('develop', firstConflict))
    // The approved head that fell into conflict was never published: back to the Developer, then reviewed again.
    const publishConflict = order.indexOf('check-publish-mergeability')
    expect(order.indexOf('publish-ready-for-merge')).toBeGreaterThan(order.lastIndexOf('code-review'))
    expect(order.indexOf('develop', publishConflict)).toBeLessThan(order.lastIndexOf('code-review'))
    expect(stepCalls.develop).toBe(3)
    expect(stepCalls['code-review']).toBe(2)
    expect(stepCalls['check-publish-mergeability']).toBe(2)
    expect(stepCalls['publish-ready-for-merge']).toBe(1)
  })

  test('two revisions in a row still complete, counted by the executor', async () => {
    const { options, stepCalls } = setup({ assessments: [1, 1, 0] })
    const outcome = await startProcessRun(options)
    expect(outcome.reason).toBe('completed')
    expect(stepCalls.develop).toBe(3)
  })

  test('gates that never go green exhaust the revision ceiling before any reviewer runs', async () => {
    const { options, stepCalls, spawns } = setup({ gates: [1] })
    const outcome = await startProcessRun(options)
    expect(outcome.reason).toBe('exhausted')
    expect(stepCalls.develop).toBe(4)
    expect(spawns.filter((role) => role !== 'developer')).toEqual([])
    expect(stepCalls['code-review']).toBe(0)
    expect(stepCalls['security-review']).toBe(0)
  })

  test('a halt during a sequential step pauses the run, and a resume does not replay finished steps', async () => {
    const control = createRunControl()
    const { options, stepCalls } = setup({
      onAction: (step) => {
        if (step === 'validate-developer-output') control.halt('stop here')
      }
    })
    options.control = control
    const paused = await startProcessRun(options)
    expect(paused.reason).toBe('paused')
    const before = [
      'prepare-run',
      'reconcile-external-state',
      'prepare-sources',
      'choose-start',
      'develop',
      'validate-developer-output'
    ]
    for (const step of before) expect(stepCalls[step]).toBe(1)
    expect(stepCalls['run-mechanical-gates']).toBe(0)

    const resumed = await resumeProcessRun({ ...options, control: undefined }, paused.identity)
    expect(resumed.reason).toBe('completed')
    expect(stepCalls).toEqual(everyStepOnce)
  })

  test('a cancel while the developer agent runs aborts its signal and does not complete', async () => {
    const abort = new AbortController()
    const control = createRunControl(abort.signal)
    const { options, killed, stepCalls } = setup({
      hang: ['developer'],
      onSpawn: () => queueMicrotask(() => abort.abort(new Error('cancelled by the test')))
    })
    options.control = control
    const outcome = await startProcessRun(options)
    expect(outcome.reason).not.toBe('completed')
    expect(control.signal.aborted).toBe(true)
    expect(killed).toEqual(['developer'])
    expect(stepCalls['run-mechanical-gates']).toBe(0)
  })
})
