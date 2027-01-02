import { initialLoopState } from '../tools/dev-review-policy/types'
import type { ReconstructedJournal } from '../tools/dev-review-policy/journal-reconstruction'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { encodeExecutionRound } from '@harness/kernel/loops/runtimes/engine/checkpoint-round'
import { describe, expect, test } from 'bun:test'
import { recordedHandoff } from './handoff-fakes'
import { buildForNode, nodePath } from '@harness/workflow/tests/built-copy'
import { handoffHaltReason } from '../executing/log-events'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { testSides } from './round-fakes'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { buildReviewInputManifest, type ReviewInputManifest } from '../tools/task-contract/review-input-manifest'
import { DEFAULT_REVIEW_POLICY } from '../tools/task-contract/review-policy'

import { objectivesVersion } from '../tools/task-contract/objectives'
import { createRunControl, type RunControl, type SpawnedProcessLike } from '@attalabs/vinaya-engine'
import { MemorySaver } from '@langchain/langgraph'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  startProcessRun,
  type ActionRegistry,
  type ProcessAction,
  type ProcessRunOptions
} from '@harness/kernel/loops/runtimes/engine/run-process'
import { DEFAULT_REVIEWER_TIMEOUT_MS, DEFAULT_TIMEOUT_MS } from '../loops/dev-review/dispatch/dispatch'
import type { LaunchRecord, ParsedLaunch } from '../loops/dev-review/dispatch/dispatch'
import {
  keepDriverLock,
  recordWatchedChangeEnded,
  type DriverLockExit
} from '../loops/dev-review/driver/driver-lifecycle'
import { attributeOf, createRunLifecycleWorld, eventNameOf } from './run-lifecycle-world'
import { loopHistoryFromComments } from '../loops/dev-review/driver/journal-history'
import {
  acquireDriverLockAtomic,
  readDriverLock,
  type PauseState,
  readPauseState,
  writeDriverLock,
  writePauseState
} from '../loops/dev-review/driver/pause-resume'
import {
  buildVerdictFromReview,
  discardHeldVerdicts,
  heldDecisionPath,
  heldVerdictPath,
  latestHeldCleanVerdict,
  writeHeldDecision,
  writeHeldVerdict
} from '../loops/dev-review/driver/reviewer-dispatch'
import { loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import { runPath } from '@harness/kernel/run-paths'
import { batchRecordPath, recordBatch, recordBatchCompletion } from '../loops/dev-review/run-control/batch-record'
import {
  defaultMergeStepDeps,
  type MergeStepDeps,
  type MergeStepOutcome,
  stepMerge
} from '../loops/dev-review/run-control/batch-merge'
import {
  engineRateLimitPauseDetail,
  FORGE_OUTAGE_PAUSE_DETAIL,
  MAX_INFRASTRUCTURE_RETRIES,
  RATE_LIMIT_FALLBACK_WAIT_MS,
  usageLimitAgentFromDetail
} from '../loops/dev-review/driver/round-assess'
import { parseReviewResult } from '../executing/code-reviewer/review-result'
import { manifestDigest } from '../executing/code-reviewer/review-result'
import {
  ACTION_BINDINGS,
  classifyGateResult,
  createActions,
  createRoleLaunchers,
  dispatchReviewers,
  EXIT_OPEN_PR,
  type TaskInput
} from '../executing/actions'
import {
  abortableSleep,
  chooseStart,
  childCrashed,
  cleanEngineRevision,
  createChildReaper,
  currentEngineSource,
  isRemoteUnreachable,
  markRemoteTimeout,
  SOURCE_RETRY_WAIT_MS,
  prepareDetachedEngineSource,
  ENGINE_REPLACE_EXIT,
  ENGINE_STARTUP_RATE_LIMIT_EXIT,
  liveStartTime,
  readEngineRestarts,
  readEngineReentry,
  readRateLimitBranchPr,
  writeEngineReentry,
  recordEngineRestart,
  superviseEngine,
  type LockHolder,
  type SuperviseDeps,
  lockExitOf,
  recoverRun,
  revisionMovedLine,
  roleTimeouts,
  runIdentityOfTask,
  releaseEngineReservation,
  takeDriverLock,
  liveResumeDeps,
  RULING_FORGE_WAIT_CEILING_MS,
  USAGE_LIMIT_WAIT_SLICE_MS,
  watchForRuling,
  watchPublishedPullRequest,
  batchHoldsTask,
  type PublishedWatch,
  type LateEscalation,
  type RecoveryDeps,
  type ResumeDeps,
  type RulingWatch,
  type WatchResult
} from '../bin/run-lifecycle'
import { type SignInAgainSources, signedInAgain, signInPauseDetail } from '../loops/dev-review/driver/sign-in-refusal'
import { unconsumedSendBackOf } from '../loops/dev-review/review-gate-input'
import {
  acquireOwnership,
  defaultControlStoreDeps,
  type EscalationRecord,
  readEffects,
  type ResolutionRecord,
  writeEffect,
  writeEscalation
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  fenceCancelledEffects,
  readEscalationRecord,
  readResolutionRecord,
  reraiseSpentEscalation,
  resolveEscalation,
  writeEscalationRecord
} from '../loops/dev-review/driver/pause-resume'
import {
  heldPullRequestConflictsLive,
  reentryBoundDetail,
  liveTaskInput,
  readStartupRateLimitReset,
  runEngine,
  liveLateEscalation,
  type EngineLifecycleOptions,
  type EngineRunOptions,
  type RunTrace
} from '../bin/run-engine'
import {
  createBatchController,
  type BatchControllerDeps,
  type PlanTask
} from '../loops/dev-review/run-control/batch-controller'
import { EVERY_PLAN_BATCH, readBatchRecord, readDispatchClaim } from '../loops/dev-review/run-control/batch-record'
import { everyPlanBatchHoldsRun } from '../bin/run-lifecycle'

const loaded = loadProcess(resolve(import.meta.dir, '..'), { flow: 'v1' })
const repoRoot = resolve(import.meta.dir, '../../../..')
const TASK = 7

// A stub login keeps the real role launcher from copying an operator's Codex credential into a test run.
const stubHome = fixtureDir('lifecycle-codex-home-')
writeFileSync(join(stubHome, 'auth.json'), '{}\n')
process.env.CODEX_HOME = stubHome

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(done: () => boolean, ms = 10_000): Promise<void> {
  for (let waited = 0; !done() && waited < ms; waited += 25) await sleep(25)
  if (!done()) throw new Error('timed out waiting')
}

// --- a stub run ------------------------------------------------------------------

type AgentName = 'claude' | 'codex'
const ROLE_STEP: Record<string, string> = {
  developer: 'develop',
  'code-reviewer': 'code-review',
  'security-reviewer': 'security-review'
}

/** The role a launch is for: Claude names its role's generated settings, Codex its home. */
function roleOfLaunch(agent: AgentName, args: string[], env: Record<string, string | undefined> | undefined): string {
  const dir =
    agent === 'claude'
      ? (args[args.indexOf('--settings') + 1] ?? '').split('/').at(-2)
      : (env?.CODEX_HOME ?? '').split('/').at(-1)
  return dir ?? ''
}

/** A child that reports `lines` and closes, or one that never closes until it is killed. */
function stubAgent(lines: string[], hang = false): SpawnedProcessLike {
  const closeListeners: Array<(code: number | null) => void> = []
  let stdout: ((chunk: string) => void) | undefined
  return {
    stdin: {
      write: () => {},
      end: () => {
        if (hang) return
        setTimeout(() => {
          for (const line of lines) stdout?.(`${line}\n`)
          for (const listener of closeListeners) listener(0)
        }, 0)
      }
    },
    stdout: { on: (_event, listener) => (stdout = listener as (chunk: string) => void) },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') closeListeners.push(listener)
    }) as SpawnedProcessLike['on'],
    // A real child closes after it is signalled, not while the signal is being sent.
    kill: () => {
      setTimeout(() => {
        for (const listener of closeListeners) listener(null)
      }, 0)
    }
  } as SpawnedProcessLike
}

const review = (role: string) =>
  JSON.stringify({
    reviewResult: {
      schemaVersion: 1,
      role,
      status: 'completed',
      headSha: 'abc',
      manifestDigest: 'd',
      summary: 'fine',
      findings: [],
      objectiveResults: []
    }
  })
const AGENT_LINES: Record<string, string[]> = {
  developer: ['{"type":"result"}'],
  'code-reviewer': [review('code-reviewer')],
  'security-reviewer': [review('security-reviewer')]
}

interface Scenario {
  agent?: AgentName
  /** Replaces the named action; the others exit zero. */
  actions?: Record<string, ProcessAction>
  control?: RunControl
  lifecycle?: EngineLifecycleOptions
  revision?: string
  /** Roles whose launch never ends by itself. */
  hang?: string[]
}

function stubRun(scenario: Scenario = {}, runtimeDir = fixtureDir('lifecycle-')) {
  const agent = scenario.agent ?? 'claude'
  const calls: string[] = []
  const events: Array<{ kind: string; event: string; [field: string]: unknown }> = []
  const actionRuns: Record<string, number> = {}
  const spawns: string[] = []
  const actions: ActionRegistry = Object.fromEntries(
    Object.keys(ACTION_BINDINGS).map((name) => [
      name,
      async (context) => {
        actionRuns[context.nodeId] = (actionRuns[context.nodeId] ?? 0) + 1
        const replaced = scenario.actions?.[name]
        if (replaced) return replaced(context)
        if (name === 'vinaya.classify-gate-result') return classifyGateResult(context)
        if (name === 'vinaya.dispatch-reviewers') return dispatchReviewers()
        return { exitCode: 0 }
      }
    ])
  )
  const handoff = recordedHandoff()
  const options: EngineRunOptions = {
    args: { task: TASK, agent, dryRun: false },
    process: loaded,
    repoRoot,
    runtimeDir,
    loopId: 'lifecycle-test',
    taskInput: { branch: 'task/issue-7' } as TaskInput,
    handoffDeps: handoff.deps,
    actions,
    heldPullRequestConflicts: async () => false,
    sink: {
      log: (event: unknown) => events.push(event as never),
      drain: async () => void calls.push('drain')
    },
    startHost: async () => ({ close: async () => void calls.push('host-close') }),
    devToolsContext: {} as never,
    control: scenario.control,
    out: (line) => calls.push(`out:${line}`),
    revision: scenario.revision ?? 'rev-a',
    lifecycle: { killGraceMs: 200, handleSignals: false, ...scenario.lifecycle },
    spawnFn: (_command, args, spawnOptions) => {
      const role = roleOfLaunch(agent, args, spawnOptions?.env)
      spawns.push(ROLE_STEP[role] as string)
      return stubAgent(AGENT_LINES[role] ?? [], scenario.hang?.includes(role))
    }
  }
  const driverLog = (): string => {
    const path = loopLogPathFor(null, TASK, runtimeDir)
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
  }
  const trace = (path: string): RunTrace => JSON.parse(readFileSync(path, 'utf8')) as RunTrace
  return { options, calls, events, actionRuns, spawns, runtimeDir, driverLog, trace, handoff }
}

/** The calls `run` made to a `gh` first on the search path, which records each one and fails. */
async function ghCallsDuring(run: () => Promise<void>): Promise<string> {
  const bin = fixtureDir('lifecycle-gh-')
  const record = join(bin, 'calls.log')
  writeFileSync(record, '')
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${record}'\nexit 1\n`, { mode: 0o755 })
  const savedPath = process.env.PATH
  process.env.PATH = `${bin}${delimiter}${savedPath ?? ''}`
  try {
    await run()
    return readFileSync(record, 'utf8')
  } finally {
    if (savedPath === undefined) delete process.env.PATH
    else process.env.PATH = savedPath
  }
}

/** Halts the run from inside an action, then lets the action succeed. */
function haltThen(control: RunControl, reason: string): { exitCode: number } {
  control.halt(reason)
  return { exitCode: 0 }
}

const exitsOf = (events: Array<{ event: string }>) => events.filter((event) => event.event === 'driver_exited')

// --- one runner per task (the driver lock) ----------------------------------------

describe('one Engine runner per task', () => {
  test('a second runner for a task whose lock is held exits without dispatching, and names the holder', async () => {
    const run = stubRun()
    writeDriverLock(run.runtimeDir, TASK, { pid: 4242, startedAt: '2026-01-02T03:04:05.000Z', token: 'other' })
    run.options.lifecycle = { ...run.options.lifecycle, isPidAlive: (pid) => pid === 4242 }
    // The running driver's own trace is left as it is.
    const holderTrace = join(run.runtimeDir, 'engine-runs', String(TASK), 'trace.json')
    mkdirSync(dirname(holderTrace), { recursive: true })
    writeFileSync(holderTrace, '{"outcome":"running"}\n')
    const result = await runEngine(run.options)
    expect(readFileSync(holderTrace, 'utf8')).toBe('{"outcome":"running"}\n')
    expect(result.exitCode).toBe(1)
    expect(run.spawns).toEqual([])
    expect(Object.keys(run.actionRuns)).toEqual([])
    expect(run.calls.some((call) => call.includes('pid 4242') && call.includes('2026-01-02T03:04:05.000Z'))).toBe(true)
    expect(run.driverLog()).toContain('a driver is already running (pid 4242, started 2026-01-02T03:04:05.000Z)')
    expect(readDriverLock(run.runtimeDir, TASK)).toMatchObject({ pid: 4242, token: 'other' })
    const trace = run.trace(result.tracePath)
    expect(trace.outcome).toBe('refused')
    expect(trace.error).toContain('pid 4242')
    expect(exitsOf(run.events)).toEqual([])
  })

  test('the lock is an exclusive create: a lost race is refused when its winner is alive', () => {
    const root = fixtureDir('lifecycle-lock-')
    expect(acquireDriverLockAtomic(root, TASK, { pid: 1, startedAt: 'then', token: 'a' })).toBe(true)
    const outcome = takeDriverLock(root, TASK, {
      pid: 2,
      now: () => new Date(0),
      isPidAlive: () => true,
      token: 'b',
      narrate: () => {}
    })
    expect(outcome).toMatchObject({ acquired: false, holder: { pid: 1 } })
  })

  test('a lock whose holder is gone is taken over, and the takeover is narrated', async () => {
    const run = stubRun()
    writeDriverLock(run.runtimeDir, TASK, { pid: 4243, startedAt: 'long ago', token: 'dead' })
    run.options.lifecycle = { ...run.options.lifecycle, isPidAlive: () => false }
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(run.driverLog()).toContain(
      'driver lock names pid 4243 (started long ago), which is no longer alive — taking over'
    )
    expect(run.spawns).toEqual(['develop', 'code-review', 'security-review'])
  })

  test('a dead supervisor reservation is reclaimed only after its registered child has exited', () => {
    const root = fixtureDir('engine-orphan-')
    const supervisor = 4243
    const child = 4244
    const deps = { now: () => new Date(0), narrate: () => {}, token: 'initial' }
    expect(takeDriverLock(root, TASK, { ...deps, pid: supervisor, isPidAlive: () => false }).acquired).toBe(true)
    expect(
      takeDriverLock(root, TASK, {
        ...deps,
        pid: child,
        supervisor,
        isPidAlive: (pid) => pid === supervisor
      }).acquired
    ).toBe(true)
    const compete = (pid: number, live: number) =>
      takeDriverLock(root, TASK, {
        ...deps,
        pid,
        token: String(pid),
        isPidAlive: (candidate) => candidate === live
      })
    expect(compete(4245, child)).toMatchObject({ acquired: false, holder: { pid: child } })
    expect(compete(4245, -1).acquired).toBe(true)
    expect(compete(4246, 4245)).toMatchObject({ acquired: false, holder: { pid: 4245 } })
  })

  test('the runner holds the lock under its own pid for as long as the run lasts', async () => {
    const held: unknown[] = []
    const run = stubRun({
      actions: {
        'harness.run-gates': () => {
          held.push(readDriverLock(run.runtimeDir, TASK))
          return { exitCode: 0 }
        }
      }
    })
    await runEngine(run.options)
    expect(held).toEqual([expect.objectContaining({ pid: process.pid })])
  })

  // A pause decision as the assess-round step reports it: recorded in the step's result, the run halted for it.
  const decided =
    (reason: string, control: RunControl): ProcessAction =>
    () => {
      control.halt(handoffHaltReason(reason))
      return { exitCode: 1, stdout: JSON.stringify({ decision: { type: 'pause', reason }, events: [] }) }
    }
  // Each way a run can end, the same rule on both runners: the standalone loop calls `keepDriverLock` with the
  // exit it describes here, the Engine runner with the exit its own result maps to.
  const exitKinds: Array<{
    name: string
    scenario: (control: RunControl) => Scenario
    standalone: DriverLockExit
    kept: boolean
  }> = [
    { name: 'a publish', scenario: () => ({}), standalone: { kind: 'publish', watched: false }, kept: false },
    {
      name: 'a halt',
      scenario: (control) => ({ actions: { 'harness.run-gates': () => haltThen(control, 'stop') } }),
      standalone: { kind: 'pause', reason: 'halt', watched: false },
      kept: false
    },
    {
      name: 'a pause only a Principal decides',
      scenario: (control) => ({ actions: { 'vinaya.assess-round': decided('escalation', control) } }),
      standalone: { kind: 'pause', reason: 'escalation', watched: false },
      kept: false
    },
    {
      name: 'an infrastructure pause',
      scenario: (control) => ({ actions: { 'vinaya.assess-round': decided('infrastructure', control) } }),
      standalone: { kind: 'pause', reason: 'infrastructure', watched: false },
      kept: true
    },
    {
      name: 'a stale-driver pause',
      scenario: (control) => ({ actions: { 'vinaya.assess-round': decided('stale_driver', control) } }),
      standalone: { kind: 'pause', reason: 'stale_driver', watched: false },
      kept: true
    },
    {
      name: 'an uncaught error',
      scenario: () => ({
        actions: {
          'harness.run-gates': () => {
            throw new Error('the gate broke')
          }
        }
      }),
      standalone: { kind: 'crash', hostRepair: false },
      kept: true
    },
    {
      name: 'a revision ceiling reached',
      scenario: () => ({ actions: { 'harness.run-gates': () => ({ exitCode: 1 }) } }),
      standalone: { kind: 'pause', reason: 'max_rounds', watched: false },
      kept: false
    }
  ]
  for (const agent of ['claude', 'codex'] as const)
    for (const kind of exitKinds)
      test(`${kind.name}: the lock is ${kind.kept ? 'kept' : 'cleared'} on both runners (${agent})`, async () => {
        const control = createRunControl()
        const run = stubRun({ ...kind.scenario(control), agent, control })
        await runEngine(run.options)
        expect(readDriverLock(run.runtimeDir, TASK) !== null).toBe(kind.kept)
        expect(keepDriverLock(kind.standalone)).toBe(kind.kept)
        expect(exitsOf(run.events)).toHaveLength(1)
      })

  test('the watching driver keeps the lock at any pause, the one case only the standalone loop has', () => {
    expect(keepDriverLock({ kind: 'pause', reason: 'escalation', watched: true })).toBe(true)
  })

  test('a leg that ended by signal or halt maps to a pause no one has to repair', () => {
    expect(lockExitOf({ reason: 'signal', lastDecision: 'cancel' })).toEqual({
      kind: 'pause',
      reason: 'halt',
      watched: false
    })
    expect(lockExitOf({ reason: 'error', lastDecision: 'error', failedStep: true })).toEqual({
      kind: 'crash',
      hostRepair: false
    })
  })
})

// --- one lock file, both runtimes -------------------------------------------------

describe('the driver lock on Node and on Bun', () => {
  /** A built copy of the lifecycle module, and the way to run a script against it on Node. */
  const builtCopy = async () => {
    const folder = fixtureDir('lifecycle-built-')
    const module = await buildForNode(join(import.meta.dir, '../bin/run-lifecycle.ts'), folder, 'lifecycle')
    const onNode = (body: string) => {
      const script = join(folder, 'caller.mjs')
      writeFileSync(
        script,
        `import { releaseEngineReservation, takeDriverLock } from ${JSON.stringify(module)}\n${body}`
      )
      return spawnSync(nodePath(), [script], { encoding: 'utf8', timeout: 30_000 })
    }
    return { folder, onNode }
  }
  const release = (root: string) =>
    `releaseEngineReservation(${JSON.stringify(root)}, ${TASK}, 4242, 'mine')\nconsole.log('released')`
  const lock = { pid: 4242, startedAt: 'then', token: 'mine' }

  /** A process of `runtime` that holds the task's lock database for a while, then writes `marker` and lets go. */
  const hold = async (runtime: string, folder: string, root: string) => {
    const script = join(folder, 'holder.mjs')
    const marker = join(folder, `let-go-${runtime === process.execPath ? 'bun' : 'node'}`)
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
const database = new DatabaseSync(process.argv[2])
database.exec('BEGIN IMMEDIATE')
console.log('held')
setTimeout(() => {
  writeFileSync(process.argv[3], '')
  database.exec('COMMIT')
  database.close()
}, 1500)
`
    )
    const database = runPath(root, TASK, { area: 'control', file: 'engine-lock.sqlite' })
    mkdirSync(dirname(database), { recursive: true })
    const child = spawn(runtime, [script, database, marker], { stdio: ['ignore', 'pipe', 'inherit'] })
    const ended = new Promise<void>((done) => child.on('close', () => done()))
    await new Promise<void>((held, failed) => {
      child.stdout.once('data', () => held())
      child.once('close', () => failed(new Error('the holder ended before it held the lock')))
    })
    return { marker, ended }
  }

  test('a built copy on Node releases a lock that Bun wrote, and each runtime waits for a holder on the other', async () => {
    const { folder, onNode } = await builtCopy()
    const root = fixtureDir('lifecycle-shared-')
    const supervised = {
      pid: 4242,
      now: () => new Date(0),
      isPidAlive: () => false,
      token: 'mine',
      narrate: () => {}
    }
    expect(takeDriverLock(root, TASK, supervised).acquired).toBe(true)
    const released = onNode(release(root))
    expect({ status: released.status, out: released.stdout }).toEqual({ status: 0, out: 'released\n' })
    expect(readDriverLock(root, TASK)).toBeNull()

    writeDriverLock(root, TASK, lock)
    const bunHolder = await hold(process.execPath, folder, root)
    expect(onNode(release(root)).status).toBe(0)
    expect(existsSync(bunHolder.marker)).toBe(true)
    expect(readDriverLock(root, TASK)).toBeNull()
    await bunHolder.ended

    writeDriverLock(root, TASK, lock)
    const nodeHolder = await hold(nodePath(), folder, root)
    releaseEngineReservation(root, TASK, lock.pid, lock.token)
    expect(existsSync(nodeHolder.marker)).toBe(true)
    expect(readDriverLock(root, TASK)).toBeNull()
    await nodeHolder.ended
  }, 120_000)

  test('work that throws leaves the lock as it was, and the database free', async () => {
    const { onNode } = await builtCopy()
    const root = fixtureDir('lifecycle-throws-')
    writeDriverLock(root, TASK, lock)
    const thrown = onNode(`try {
  takeDriverLock(${JSON.stringify(root)}, ${TASK}, {
    pid: 7,
    now: () => new Date(0),
    isPidAlive: () => false,
    token: 'other',
    narrate: () => {
      throw new Error('the work failed')
    }
  })
} catch (error) {
  console.log(error.message)
}`)
    expect({ status: thrown.status, out: thrown.stdout }).toEqual({ status: 0, out: 'the work failed\n' })
    expect(readDriverLock(root, TASK)).toEqual(lock)
    releaseEngineReservation(root, TASK, lock.pid, lock.token)
    expect(readDriverLock(root, TASK)).toBeNull()
  }, 120_000)
})

// --- re-run ----------------------------------------------------------------------

describe('re-running a task', () => {
  test('with no checkpoint it starts fresh, on the existing branch', async () => {
    const run = stubRun()
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(run.driverLog()).toContain('no checkpoint; starting fresh on branch task/issue-7')
    expect(run.spawns).toEqual(['develop', 'code-review', 'security-review'])
    expect(run.actionRuns['prepare-run']).toBe(1)
  })

  test('with a checkpoint it resumes: no finished step runs again and the Developer is not launched again', async () => {
    const control = createRunControl()
    const first = stubRun({
      control,
      actions: { 'harness.run-gates': () => haltThen(control, 'stop') }
    })
    const halted = await runEngine(first.options)
    expect(halted.exitCode).toBe(2)
    expect(first.spawns).toEqual(['develop'])

    const second = stubRun({}, first.runtimeDir)
    const resumed = await runEngine(second.options)
    expect(resumed.exitCode).toBe(0)
    expect(second.driverLog()).toContain('resuming the run from its checkpoint')
    expect(second.spawns).toEqual(['code-review', 'security-review'])
    for (const step of ['prepare-run', 'reconcile-external-state', 'prepare-sources', 'validate-developer-output'])
      expect(second.actionRuns[step]).toBeUndefined()
    // The halt landed after the gate step finished, so the next step to run is the one after it.
    expect(second.actionRuns['run-mechanical-gates']).toBeUndefined()
    expect(second.actionRuns['classify-gate-result']).toBe(1)
    // The first leg's checkpoint is the second's: the lock between them was cleared by the halt.
    expect(readDriverLock(first.runtimeDir, TASK)).toBeNull()
  })

  test('a checkpoint resume keeps the round it stopped in: the journal never seeds the next round', async () => {
    const control = createRunControl()
    const first = stubRun({
      control,
      actions: {
        // The run started in round 1, and its checkpoint records it.
        'vinaya.prepare-run': () => ({
          exitCode: 0,
          stderr: encodeExecutionRound({ round: 1, advancedBy: 'prepare-run' })
        }),
        'harness.run-gates': () => haltThen(control, 'stop')
      }
    })
    expect((await runEngine(first.options)).exitCode).toBe(2)
    const second = stubRun({}, first.runtimeDir)
    const seededRounds: number[] = []
    second.options.taskInput = {
      branch: 'task/issue-7',
      loopState: initialLoopState({ loopId: 'l', task: TASK, reviewers: [], models: {}, maxRounds: 5 } as never),
      reviewRound: () => 1,
      seedRound: (n: number) => void seededRounds.push(n)
    } as unknown as TaskInput
    second.options.lifecycle = {
      ...second.options.lifecycle,
      recovery: recoveryDeps({
        fetchLoopHistory: () =>
          loopHistoryFromComments(
            [{ body: '<!-- vinaya:developer:round-1 -->\nHead: h1', author: 'principal' }],
            ['principal'],
            () => 'unknown'
          ),
        loopState: () => (second.options.taskInput as TaskInput).loopState
      })
    }
    second.options.heldPullRequestConflicts = async () => false
    await runEngine(second.options)
    expect(second.driverLog()).toContain('resuming the run from its checkpoint')
    // The round the checkpoint records, never the journal's next one (2).
    expect(seededRounds).toEqual([1])
  })

  test('a run continued from its checkpoint sends no request to GitHub', async () => {
    const control = createRunControl()
    const first = stubRun({ control, actions: { 'harness.run-gates': () => haltThen(control, 'stop') } })
    expect((await runEngine(first.options)).exitCode).toBe(2)
    const second = stubRun({}, first.runtimeDir)
    const calls = await ghCallsDuring(async () => void (await runEngine(second.options)))
    expect(calls).toBe('')
    expect(second.driverLog()).toContain('resuming the run from its checkpoint')
  })

  test('a checkpoint whose pull request is now in conflict is not resumed: a fresh run sends the Developer back', async () => {
    const control = createRunControl()
    const first = stubRun({
      control,
      actions: { 'harness.run-gates': () => haltThen(control, 'stop') }
    })
    expect((await runEngine(first.options)).exitCode).toBe(2)
    const second = stubRun({}, first.runtimeDir)
    second.options.heldPullRequestConflicts = async () => true
    await runEngine(second.options)
    expect(second.driverLog()).toContain('instead of resuming the checkpoint')
    expect(second.driverLog()).not.toContain('resuming the run from its checkpoint')
    expect(second.spawns[0]).toBe('develop')
  })

  test('a checkpoint that spent its round budget is not resumed: the run pauses max_rounds durably', async () => {
    const failingGates = { 'vinaya.assess-gate': async () => ({ exitCode: 1, stdout: 'checks failed' }) }
    const first = stubRun({ actions: failingGates })
    const firstResult = await runEngine(first.options)
    expect(first.trace(firstResult.tracePath).outcome).toBe('exhausted')
    const second = stubRun({ actions: failingGates }, first.runtimeDir)
    const result = await runEngine(second.options)
    expect(second.driverLog()).toContain('spent its round budget')
    expect(second.driverLog()).not.toContain('uncaught error')
    expect(second.handoff.calls).toContain('pause-state:max_rounds')
    expect(second.spawns).toEqual([])
    expect(result.exitCode).not.toBe(0)
  })

  test('a run whose checkpoint records a completed run has nothing to run', async () => {
    const first = stubRun()
    await runEngine(first.options)
    const again = stubRun({}, first.runtimeDir)
    const result = await runEngine(again.options)
    expect(result.exitCode).toBe(0)
    expect(again.spawns).toEqual([])
    expect(again.driverLog()).toContain('the checkpoint records a completed run')
    expect(exitsOf(again.events)).toHaveLength(1)
  })

  test('a fresh start that finds an open pull request attaches to it and dispatches no Developer', async () => {
    const reconcile = ACTION_BINDINGS['vinaya.reconcile-external-state']!.build({
      branch: 'task/issue-7',
      bound: { findOpenPrForBranch: () => ({ number: 31, branch: 'task/issue-7' }) }
    } as unknown as TaskInput)
    expect(
      await reconcile({ nodeId: 'reconcile-external-state', action: 'vinaya.reconcile-external-state', results: {} })
    ).toMatchObject({
      exitCode: EXIT_OPEN_PR
    })
    const run = stubRun({ actions: { 'vinaya.reconcile-external-state': reconcile } })
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(run.spawns).toEqual(['code-review', 'security-review'])
    const trace = run.trace(result.tracePath)
    expect(trace.steps.map((step) => step.nodeId)).toEqual([
      'prepare-run',
      'reconcile-external-state',
      'prepare-sources',
      'choose-start',
      'run-mechanical-gates',
      'check-mergeability',
      'classify-mergeability',
      'refresh-evidence',
      'read-forge-ci',
      'check-premise',
      'assess-gate',
      'classify-gate-result',
      'run-security-scan',
      'dispatch-reviewers',
      'code-review',
      'security-review',
      'validate-reviewer-outputs',
      'classify-reviewer-outputs',
      'assess-round',
      'build-revision-handoff',
      'run-live-checks',
      'classify-live-result',
      'check-publish-mergeability',
      'classify-publish-mergeability',
      'publish-ready-for-merge'
    ])
  })

  test('a start that finds no open pull request launches the Developer', async () => {
    const run = stubRun()
    const result = await runEngine(run.options)
    expect(run.trace(result.tracePath).steps.map((step) => step.nodeId)).toContain('develop')
    expect(run.spawns[0]).toBe('develop')
  })
})

describe('resuming on code that moved', () => {
  test('continues at the next step on the current code, and appends one line naming both revisions', async () => {
    const control = createRunControl()
    const first = stubRun({
      control,
      revision: 'rev-old',
      actions: { 'harness.run-gates': () => haltThen(control, 'stop') }
    })
    await runEngine(first.options)
    expect(first.driverLog()).not.toContain('checkpoint was made at revision')

    const second = stubRun({ revision: 'rev-new' }, first.runtimeDir)
    const result = await runEngine(second.options)
    expect(result.exitCode).toBe(0)
    const moved = second
      .driverLog()
      .split('\n')
      .filter((line) => line.includes('rev-old'))
    expect(moved).toHaveLength(1)
    expect(moved[0]).toContain('rev-new')
    expect(moved[0]).toContain('the checkpoint was made at revision rev-old')
    // No completed step ran again, and the Developer's work stood.
    expect(second.spawns).toEqual(['code-review', 'security-review'])
    for (const step of ['prepare-run', 'prepare-sources', 'validate-developer-output'])
      expect(second.actionRuns[step]).toBeUndefined()
  })

  test('says nothing when the revision did not move', async () => {
    const control = createRunControl()
    const first = stubRun({ control, actions: { 'harness.run-gates': () => haltThen(control, 'stop') } })
    await runEngine(first.options)
    const second = stubRun({}, first.runtimeDir)
    await runEngine(second.options)
    expect(second.driverLog()).not.toContain('the checkpoint was made at revision')
    expect(revisionMovedLine('rev-a', 'rev-a')).toBeNull()
    expect(revisionMovedLine(undefined, 'rev-a')).toBeNull()
  })

  test('chooses to resume from the revision the newest checkpoint recorded', async () => {
    const control = createRunControl()
    const first = stubRun({
      control,
      revision: 'rev-old',
      actions: { 'harness.run-gates': () => haltThen(control, 'x') }
    })
    await runEngine(first.options)
    const { SqliteCheckpointer } = await import('@harness/kernel/loops/runtimes/engine/sqlite-checkpointer')
    const saver = new SqliteCheckpointer({
      path: join(first.runtimeDir, 'engine-runs', String(TASK), 'checkpoints.sqlite'),
      revision: 'rev-new'
    })
    try {
      expect(await chooseStart(saver, runIdentityOfTask(TASK))).toMatchObject({
        kind: 'resume',
        checkpointRevision: 'rev-old'
      })
      expect(await chooseStart(new MemorySaver(), runIdentityOfTask(TASK))).toEqual({
        kind: 'fresh',
        identity: runIdentityOfTask(TASK)
      })
    } finally {
      saver.close()
    }
  })
})

// --- recovery ---------------------------------------------------------------------

const objectives = [{ id: 'O1', text: 'Do the thing.' }]
const manifestAt = (headSha: string): ReviewInputManifest =>
  buildReviewInputManifest({
    headSha,
    baseSha: 'b'.repeat(40),
    briefContent: '# brief\n',
    objectivesVersion: objectivesVersion(objectives),
    rulingOrdinal: 0,
    policy: DEFAULT_REVIEW_POLICY
  })

/**
 * Holds an approving pair for `round`, rendered as the Engine's own review step renders them, and records `decision`
 * as the round's; `null` records none. `unmet` keeps both verdicts approving and reports every objective not met.
 */
function holdCleanPair(
  runtimeDir: string,
  round: number,
  manifest: ReviewInputManifest,
  { decision = 'publish', unmet = false }: { decision?: string | null; unmet?: boolean } = {}
): Record<'reviewer' | 'security', ReturnType<typeof buildVerdictFromReview>> {
  const held = {} as Record<'reviewer' | 'security', ReturnType<typeof buildVerdictFromReview>>
  for (const [role, reviewRole] of [
    ['reviewer', 'code-reviewer'],
    ['security', 'security-reviewer']
  ] as const) {
    const parsed = parseReviewResult({
      reviewResult: {
        schemaVersion: 1,
        role: reviewRole,
        status: 'completed',
        headSha: manifest.headSha,
        manifestDigest: manifestDigest(manifest),
        summary: 'Fine.',
        findings: [],
        objectiveResults: objectives.map((o) => ({
          id: o.id,
          status: unmet ? 'NOT MET' : 'MET',
          evidence: 'src/thing.ts:1 shows it.'
        }))
      }
    })
    if (!parsed.ok) throw new Error(parsed.errors.join('; '))
    const built = buildVerdictFromReview(
      role,
      parsed.result,
      'claude',
      TASK,
      { exitCode: 0, durationMs: 0, usage: null } as never,
      manifest,
      DEFAULT_REVIEW_POLICY,
      objectives
    )
    writeHeldVerdict(runtimeDir, TASK, round, role, built.rendered)
    held[role] = built
  }
  if (decision !== null)
    writeHeldDecision(
      runtimeDir,
      TASK,
      round,
      { reviewer: held.reviewer.rendered, security: held.security.rendered },
      decision
    )
  return held
}

/** Holds a pair for round 1 and has the Engine's own assess step judge it; returns the step's decision. */
async function judgeHeldRound(
  runtimeDir: string,
  manifest: ReviewInputManifest,
  { unmet = false, redTest = false }: { unmet?: boolean; redTest?: boolean } = {}
): Promise<string> {
  const accepted = holdCleanPair(runtimeDir, 1, manifest, { decision: null, unmet })
  const head = manifest.headSha
  const config = { loopId: 'l', task: TASK, reviewers: [], models: {}, maxRounds: 5 } as never
  const stats = { baseHead: head, head, filesChanged: 1, insertions: 1, deletions: 0, wallMs: 1 }
  const task = {
    loopState: {
      ...initialLoopState(config),
      pending: { round: 1, stats, confidenceAskCount: 0, confidence: null, priorIds: new Map() }
    },
    reviewRound: () => 1,
    runtimeDir,
    issueNumber: TASK
  } as unknown as TaskInput
  const recorded = (value: unknown) => ({ exitCode: 0, stdout: JSON.stringify(value) })
  const results = {
    'dispatch-reviewers': recorded({ round: 1, attempt: 1, inputs: { manifest } }),
    'validate-reviewer-outputs': recorded({ round: 1, next: 'hold', accepted }),
    ...(redTest
      ? {
          'run-round-tests': recorded({
            round: 1,
            head,
            result: {
              head,
              outcome: 'failed',
              firstFailure: { test: '/repo/a.test.ts', location: '/repo/a.test.ts:12', excerpt: 'error: no' },
              wallMs: 1
            }
          })
        }
      : {})
  }
  const assess = createActions(task)['vinaya.assess-round'] as NonNullable<ActionRegistry[string]>
  const { stdout } = (await assess({ nodeId: 'assess-round', action: 'vinaya.assess-round', results } as never)) as {
    stdout: string
  }
  return (JSON.parse(stdout) as { decision: { type: string } }).decision.type
}

const noLaunch: ParsedLaunch = { status: 'absent' }
function launchRecord(over: Partial<LaunchRecord> = {}): LaunchRecord {
  return {
    runId: 'r',
    role: 'developer',
    agent: 'claude',
    repo: null,
    task: TASK,
    pr: null,
    round: 1,
    attempt: 1,
    effectId: 'e',
    dispatcherPid: 900,
    childPid: 901,
    childStartedAt: 'Mon Jan  1 00:00:00 2026',
    childCommand: 'claude',
    host: hostname(),
    startedAt: '2026-01-01T00:00:00.000Z',
    status: 'launched',
    resumeId: null,
    boundAt: null,
    finishedAt: null,
    failureReason: null,
    ...over
  }
}

function recoveryDeps(over: Partial<RecoveryDeps> = {}): RecoveryDeps {
  return {
    prNumber: () => 31,
    fetchLoopHistory: () => loopHistoryFromComments([], ['principal'], () => 'unknown'),
    loopState: () => initialLoopState({ loopId: 'l', task: TASK, reviewers: [], models: {}, maxRounds: 5 } as never),
    readLaunch: () => noLaunch,
    launchDeps: {
      isPidAlive: () => false,
      hostname: () => hostname(),
      getProcessSnapshot: () => null,
      terminateChild: () => {},
      selfPid: () => 4242
    },
    heldVerdict: () => null,
    currentManifest: () => null,
    ...over
  }
}

describe('recovering a re-run', () => {
  test('a prior Developer launch still running is not raced: the runner dispatches nothing', async () => {
    const record = launchRecord()
    const run = stubRun({
      lifecycle: {
        recovery: recoveryDeps({
          readLaunch: () => ({ status: 'ok', record }),
          launchDeps: {
            isPidAlive: () => true,
            hostname: () => record.host,
            getProcessSnapshot: () =>
              ({ ppid: record.dispatcherPid, startedAt: record.childStartedAt, command: record.childCommand }) as never,
            terminateChild: () => {},
            selfPid: () => 4242
          }
        })
      }
    })
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(2)
    expect(run.spawns).toEqual([])
    expect(Object.keys(run.actionRuns)).toEqual([])
    expect(run.driverLog()).toContain('not dispatching')
    expect(run.trace(result.tracePath).error).toContain('is still running')
  })

  test('a launch that ended before binding a session dispatches a fresh Developer, and the Log records the prior attempt', async () => {
    const run = stubRun({
      lifecycle: {
        recovery: recoveryDeps({
          readLaunch: () => ({ status: 'ok', record: launchRecord({ status: 'interrupted', failureReason: 'signal' }) })
        })
      }
    })
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(run.spawns).toEqual(['develop', 'code-review', 'security-review'])
    expect(run.driverLog()).toContain('launch_ended_unbound: attempt=1 outcome=cancelled reason=signal')
  })

  test('a corrupt launch record is reconciled as a pause, never a silent fresh start', async () => {
    const recovery = await recoverRun(recoveryDeps({ readLaunch: () => ({ status: 'corrupt', reason: 'torn write' }) }))
    expect(recovery.launch.kind).toBe('pause')
    expect(recovery.refusal).toContain('corrupt')
  })

  test('a finished launch with a bound session is resumed rather than refused', async () => {
    const recovery = await recoverRun(
      recoveryDeps({
        readLaunch: () => ({ status: 'ok', record: launchRecord({ status: 'completed', resumeId: 's-1' }) })
      })
    )
    expect(recovery.launch).toMatchObject({ kind: 'resume', resumeId: 's-1' })
    expect(recovery.refusal).toBeNull()
  })

  test('an abandoned child is ended before the launch is reconciled', async () => {
    const record = launchRecord()
    const ended: number[] = []
    await recoverRun(
      recoveryDeps({
        readLaunch: () => ({ status: 'ok', record }),
        launchDeps: {
          isPidAlive: () => false,
          hostname: () => record.host,
          getProcessSnapshot: () =>
            ({ ppid: 1, startedAt: record.childStartedAt, command: record.childCommand }) as never,
          terminateChild: (pid) => void ended.push(pid),
          selfPid: () => 4242
        }
      })
    )
    expect(ended).toEqual([901])
  })

  test('a held clean verdict that still covers the moved head is published as it stands, without a new review', async () => {
    const run = stubRun()
    holdCleanPair(run.runtimeDir, 1, manifestAt('1'.repeat(40)))
    const held = latestHeldCleanVerdict(run.runtimeDir, TASK)
    expect(held).toMatchObject({ round: 1, head: '1'.repeat(40) })
    run.options.lifecycle = {
      ...run.options.lifecycle,
      recovery: recoveryDeps({
        heldVerdict: () => latestHeldCleanVerdict(run.runtimeDir, TASK),
        currentManifest: () => manifestAt('2'.repeat(40)),
        // The head moved by a patch-identical rebase.
        patchIdOf: () => 'same-patch'
      })
    }
    run.options.heldPullRequestConflicts = async () => false
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(run.spawns).toEqual([])
    expect(run.actionRuns['publish-ready-for-merge']).toBe(1)
    expect(Object.keys(run.actionRuns)).toEqual(['publish-ready-for-merge'])
    expect(run.driverLog()).toContain('held clean verdict from round 1 still covers the head')
    expect(run.trace(result.tracePath).outcome).toBe('completed')
  })

  test('a held clean verdict whose pull request is in conflict is not published; the run goes through the Flow', async () => {
    const run = stubRun()
    holdCleanPair(run.runtimeDir, 1, manifestAt('1'.repeat(40)))
    run.options.lifecycle = {
      ...run.options.lifecycle,
      recovery: recoveryDeps({
        heldVerdict: () => latestHeldCleanVerdict(run.runtimeDir, TASK),
        currentManifest: () => manifestAt('2'.repeat(40)),
        patchIdOf: () => 'same-patch'
      })
    }
    run.options.heldPullRequestConflicts = async () => true
    await runEngine(run.options)
    expect(run.driverLog()).toContain('held clean verdict not published: the pull request is in conflict')
    expect(run.driverLog()).not.toContain('still covers the head; publishing it')
    expect(Object.keys(run.actionRuns)).not.toEqual(['publish-ready-for-merge'])
  })

  test('the live conflict probe reads a mergeable pull request as mergeable when the task sets no poll budget', async () => {
    const probe = heldPullRequestConflictsLive({
      branch: 'task/issue-7',
      bound: {
        findOpenPrForBranch: () => ({ number: 31, branch: 'task/issue-7' }),
        fetchMergeableState: () => 'MERGEABLE'
      }
    } as unknown as TaskInput)
    expect(await probe()).toBe(false)
  })

  test('a held clean pair on the very head is recovered only while the whole manifest still binds', async () => {
    const run = stubRun()
    const head = '1'.repeat(40)
    holdCleanPair(run.runtimeDir, 1, manifestAt(head))
    const recoverAgainst = async (current: ReviewInputManifest) =>
      (
        await recoverRun(
          recoveryDeps({
            heldVerdict: () => latestHeldCleanVerdict(run.runtimeDir, TASK),
            currentManifest: () => current,
            patchIdOf: (sha) => sha
          })
        )
      ).held
    const exact = await recoverAgainst(manifestAt(head))
    expect(exact).toMatchObject({ round: 1, head })
    // Both seats come back whole, for the flow to decide against the candidate.
    expect(exact?.bodies.reviewer).toContain('VERDICT: APPROVE')
    expect(exact?.bodies.security).toContain('VERDICT: PASS')
    // A matching sha with a moved review input is no approval.
    expect(await recoverAgainst({ ...manifestAt(head), rulingOrdinal: 3 })).toBeNull()
    expect(await recoverAgainst({ ...manifestAt(head), briefHash: 'f'.repeat(64) })).toBeNull()
    expect(await recoverAgainst({ ...manifestAt(head), policyDigest: 'other' })).toBeNull()
    // A moved base alone is tolerated on the head the pair judged, exactly as the merge gate tolerates it.
    expect(await recoverAgainst({ ...manifestAt(head), baseSha: 'c'.repeat(40) })).not.toBeNull()
    const pause = { rulingId: 'pr#1', pauseId: 'p1', contentDigest: 'd'.repeat(64) }
    expect(await recoverAgainst({ ...manifestAt(head), pauseBoundRuling: pause })).toBeNull()
  })

  test('a held verdict that no longer covers the head is not reused', async () => {
    const run = stubRun()
    holdCleanPair(run.runtimeDir, 1, manifestAt('1'.repeat(40)))
    const recovery = await recoverRun(
      recoveryDeps({
        heldVerdict: () => latestHeldCleanVerdict(run.runtimeDir, TASK),
        currentManifest: () => manifestAt('2'.repeat(40)),
        patchIdOf: (sha) => sha
      })
    )
    expect(recovery.held).toBeNull()
  })

  describe('a held pair is an approval only when its round was judged approved', () => {
    const manifest = manifestAt('1'.repeat(40))

    test('a held pair whose round was sent back for an unmet objective is no approval', async () => {
      const { runtimeDir } = stubRun()
      expect(await judgeHeldRound(runtimeDir, manifest, { unmet: true })).toBe('dispatch_developer')
      expect(readFileSync(heldVerdictPath(runtimeDir, TASK, 1, 'reviewer'), 'utf8')).toContain('VERDICT: APPROVE')
      expect(readFileSync(heldVerdictPath(runtimeDir, TASK, 1, 'security'), 'utf8')).toContain('VERDICT: PASS')
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toBeNull()
    })

    test('a held pair whose round was sent back for a red round test is no approval', async () => {
      const { runtimeDir } = stubRun()
      expect(await judgeHeldRound(runtimeDir, manifest, { redTest: true })).toBe('dispatch_developer')
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toBeNull()
    })

    test('a held pair judged approved is recovered', async () => {
      const { runtimeDir } = stubRun()
      expect(await judgeHeldRound(runtimeDir, manifest)).toBe('publish')
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toMatchObject({ round: 1, head: manifest.headSha })
    })

    test('a held pair with no record, an unreadable one or one of other texts is no approval', () => {
      const { runtimeDir } = stubRun()
      holdCleanPair(runtimeDir, 1, manifest, { decision: null })
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toBeNull()

      const record = heldDecisionPath(runtimeDir, TASK, 1)
      writeFileSync(record, '{"decision":"publ')
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toBeNull()
      rmSync(record)
      mkdirSync(record)
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toBeNull()
      rmSync(record, { recursive: true })

      holdCleanPair(runtimeDir, 1, manifest)
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).not.toBeNull()
      // A later run writes over the same round's files and dies before it judges them.
      holdCleanPair(runtimeDir, 1, manifestAt('2'.repeat(40)), { decision: null })
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toBeNull()
    })

    test('a record that cannot be written leaves the held round judged as before', async () => {
      const { runtimeDir } = stubRun()
      holdCleanPair(runtimeDir, 1, manifest, { decision: null })
      mkdirSync(heldDecisionPath(runtimeDir, TASK, 1))
      expect(await judgeHeldRound(runtimeDir, manifest)).toBe('publish')
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toBeNull()
    })

    test('after an approved round’s held files are removed, an older rejected round is not read', async () => {
      const { runtimeDir } = stubRun()
      await judgeHeldRound(runtimeDir, manifest, { unmet: true })
      holdCleanPair(runtimeDir, 2, manifest)
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toMatchObject({ round: 2 })
      discardHeldVerdicts(runtimeDir, TASK, 2)
      expect(latestHeldCleanVerdict(runtimeDir, TASK)).toBeNull()
    })
  })

  test('only the highest held round counts, and a round holding changes requested is not clean', async () => {
    const run = stubRun()
    holdCleanPair(run.runtimeDir, 1, manifestAt('1'.repeat(40)))
    writeHeldVerdict(run.runtimeDir, TASK, 2, 'reviewer', 'not a verdict')
    expect(latestHeldCleanVerdict(run.runtimeDir, TASK)).toBeNull()
  })
})

describe('rebuilding the round journal from the forge', () => {
  const PRINCIPALS = ['principal']
  const round = (n: number) => ({ body: `<!-- vinaya:developer:round-${n} -->\nHead: h${n}`, author: 'principal' })
  const summary = {
    body: '<!-- vinaya:loop:published head=abcdef1 confidence=1:90 -->\nReady for merge.',
    author: 'principal',
    url: 'https://forge.example/pr/31#c1'
  }

  const recoverWith = async (
    comments: Parameters<typeof loopHistoryFromComments>[0],
    gate: 'pass' | 'fail' | 'unknown'
  ) => {
    const asked: Array<number | null> = []
    const recovery = await recoverRun(
      recoveryDeps({
        fetchLoopHistory: (pr): ReconstructedJournal => {
          asked.push(pr)
          return loopHistoryFromComments(comments, PRINCIPALS, () => gate)
        }
      })
    )
    return { recovery, asked }
  }

  test('rounds come from Principal-authored markers, and the next round is numbered after them', async () => {
    const { recovery, asked } = await recoverWith(
      [round(1), round(2), { body: round(3).body, author: 'someone-else' }],
      'unknown'
    )
    expect(asked).toEqual([31])
    expect(recovery.state.rounds.map((r) => r.round)).toEqual([1, 2])
    expect(recovery.historyApplies).toBe(true)
    expect(recovery.nextRound).toBe(3)
  })

  test('concluded means a summary and a non-failing gate', async () => {
    expect((await recoverWith([round(1), summary], 'pass')).recovery.historyApplies).toBe(false)
    expect((await recoverWith([round(1), summary], 'unknown')).recovery.historyApplies).toBe(false)
    // The gate has since failed on the posted summary: the review is open again and its rounds seed.
    const reopened = (await recoverWith([round(1), summary], 'fail')).recovery
    expect(reopened.historyApplies).toBe(true)
    expect(reopened.nextRound).toBe(2)
    // A summary alone is not concluded without ... a summary posted by someone other than the Principal.
    expect((await recoverWith([round(1), { ...summary, author: 'intruder' }], 'pass')).recovery.historyApplies).toBe(
      true
    )
  })

  test('with no open pull request the journal is asked for nothing and starts the rounds at one', async () => {
    const asked: Array<number | null> = []
    const recovery = await recoverRun(
      recoveryDeps({
        prNumber: () => null,
        fetchLoopHistory: (pr) => {
          asked.push(pr)
          return loopHistoryFromComments([], PRINCIPALS, () => 'unknown')
        }
      })
    )
    expect(asked).toEqual([null])
    expect(recovery.nextRound).toBeNull()
  })

  test('a re-run seeds the task input from the forge journal, never from the Log', async () => {
    const run = stubRun()
    // The Log says the review concluded, and the driver log says the run finished: neither is read.
    mkdirSync(join(run.runtimeDir, 'logs'), { recursive: true })
    writeFileSync(
      join(run.runtimeDir, 'logs', 'events.jsonl'),
      `${JSON.stringify({ kind: 'dev_review_loop', event: 'journal_finalized', result: 'merged_ready', rounds: 9 })}\n`
    )
    mkdirSync(dirname(loopLogPathFor(null, TASK, run.runtimeDir)), { recursive: true })
    writeFileSync(loopLogPathFor(null, TASK, run.runtimeDir), 'driver_exited: reason=finished last_decision=publish\n')
    let rounds: number[] = []
    const seeded: TaskInput = {
      branch: 'task/issue-7',
      loopState: initialLoopState({ loopId: 'l', task: TASK, reviewers: [], models: {}, maxRounds: 5 } as never),
      reviewRound: () => 1,
      seedRound: (n: number) => {
        rounds = [n]
      }
    } as unknown as TaskInput
    run.options.taskInput = seeded
    run.options.lifecycle = {
      ...run.options.lifecycle,
      recovery: recoveryDeps({
        fetchLoopHistory: () => loopHistoryFromComments([round(1), round(2)], PRINCIPALS, () => 'unknown'),
        loopState: () => seeded.loopState
      })
    }
    const touched = new Set<string | symbol>()
    const deps = run.options.lifecycle?.recovery as RecoveryDeps
    run.options.lifecycle = {
      ...run.options.lifecycle,
      recovery: new Proxy(deps, {
        get: (target, key) => {
          touched.add(key)
          return Reflect.get(target, key)
        }
      })
    }
    await runEngine(run.options)
    expect(seeded.loopState.rounds.map((r) => r.round)).toEqual([1, 2])
    expect(rounds).toEqual([3])
    // Recovery reads the forge, the launch record and the held verdicts, and nothing that could be the Log.
    expect([...touched].sort()).toEqual(
      ['fetchLoopHistory', 'heldVerdict', 'launchDeps', 'loopState', 'prNumber', 'readLaunch'].sort()
    )
  })
})

// --- role ceilings ----------------------------------------------------------------

describe('the ceiling each role launches with', () => {
  test('is the one resolveDispatchTimeoutMs gives that role: the defaults', () => {
    expect(roleTimeouts(undefined)).toEqual({
      developer: DEFAULT_TIMEOUT_MS,
      'code-reviewer': DEFAULT_REVIEWER_TIMEOUT_MS,
      'security-reviewer': DEFAULT_REVIEWER_TIMEOUT_MS
    })
  })

  test('is the one resolveDispatchTimeoutMs gives that role: an override', () => {
    expect(roleTimeouts({ timeoutMs: 111, reviewerTimeoutMs: 222 })).toEqual({
      developer: 111,
      'code-reviewer': 222,
      'security-reviewer': 222
    })
    expect(roleTimeouts({ timeoutMs: 111 })).toMatchObject({
      developer: 111,
      'code-reviewer': DEFAULT_REVIEWER_TIMEOUT_MS
    })
  })

  for (const vendor of ['claude-code', 'codex'] as const)
    test(`reaches each role's launcher as its timeoutMs (${vendor})`, () => {
      const generatedRoot = fixtureDir('ceiling-roles-')
      const roles = createRoleLaunchers({
        vendor,
        generatedRoot,
        timeouts: roleTimeouts({ timeoutMs: 111, reviewerTimeoutMs: 222 })
      })
      expect(Object.fromEntries(Object.entries(roles).map(([role, launcher]) => [role, launcher.timeoutMs]))).toEqual({
        developer: 111,
        'code-reviewer': 222,
        'security-reviewer': 222
      })
      const defaults = createRoleLaunchers({ vendor, generatedRoot, timeouts: roleTimeouts(undefined) })
      expect(defaults.developer?.timeoutMs).toBe(DEFAULT_TIMEOUT_MS)
      expect(defaults['code-reviewer']?.timeoutMs).toBe(DEFAULT_REVIEWER_TIMEOUT_MS)
      expect(defaults['security-reviewer']?.timeoutMs).toBe(DEFAULT_REVIEWER_TIMEOUT_MS)
    })

  test('bounds a launch that never ends: the Developer by the override, then a reviewer by its own', async () => {
    const developer = stubRun({ hang: ['developer'], lifecycle: { dispatchConfig: { timeoutMs: 60 } } })
    const first = await runEngine(developer.options)
    expect(first.exitCode).toBe(2)
    const failedStep = (run: ReturnType<typeof stubRun>, path: string, node: string) =>
      run.trace(path).steps.find((step) => step.nodeId === node)?.error
    expect(failedStep(developer, first.tracePath, 'develop')).toMatch(/'developer'.*exceeded its 60ms timeout/)

    const reviewer = stubRun({ hang: ['code-reviewer'], lifecycle: { dispatchConfig: { reviewerTimeoutMs: 60 } } })
    const second = await runEngine(reviewer.options)
    expect(second.exitCode).toBe(2)
    expect(reviewer.spawns).toContain('develop')
    expect(failedStep(reviewer, second.tracePath, 'code-review')).toMatch(/'code-reviewer'.*exceeded its 60ms timeout/)
  })
})

// --- narration and exit ---------------------------------------------------

describe('the exit record', () => {
  test('keeps no heartbeat timer, and records the exit once with no exit code', async () => {
    const run = stubRun({
      actions: {
        'vinaya.reconcile-external-state': () => ({ exitCode: 0, stdout: JSON.stringify({ number: 31 }) })
      }
    })
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    // The run's liveness is the Log handle's own, so the runner writes no heartbeat of its own.
    expect(run.events.filter((event) => event.event === 'driver_heartbeat')).toEqual([])
    const exits = exitsOf(run.events)
    expect(exits).toHaveLength(1)
    // As on the standalone driver, a finished run's exit record carries no exit code.
    expect(exits[0]).toMatchObject({ reason: 'finished', last_decision: 'publish', task: TASK })
    expect(exits[0]).not.toHaveProperty('exit_code')
    expect(run.events.at(-1)?.event).toBe('driver_exited')
  })

  test('records one exit when the run fails, with the class of the failure', async () => {
    const run = stubRun({
      actions: {
        'harness.run-gates': () => {
          throw new Error('the gate broke')
        }
      }
    })
    const result = await runEngine(run.options)
    // The error is handed off as an infrastructure pause, so the exit says paused, not error.
    expect(result.exitCode).toBe(2)
    const exits = exitsOf(run.events)
    expect(exits).toHaveLength(1)
    expect(exits[0]).toMatchObject({ reason: 'paused', last_decision: 'pause(infrastructure)' })
    expect(exits[0]).not.toHaveProperty('error_class')
    expect(run.driverLog()).toContain('driver exited (paused, pause(infrastructure))')
  })

  test('a pause raised before any pull request existed is bound to the one the reconcile step then finds', async () => {
    const runtimeDir = fixtureDir('lifecycle-')
    writePauseState(runtimeDir, {
      task: TASK,
      round: 1,
      head: 'abc',
      branch: 'task/issue-7',
      prNumber: null,
      reason: 'escalation',
      pausedAt: '2026-01-01T00:00:00.000Z'
    })
    const run = stubRun(
      {
        actions: {
          'vinaya.reconcile-external-state': () => ({
            exitCode: 0,
            stdout: JSON.stringify({ number: 70, branch: 'task/issue-7' })
          })
        }
      },
      runtimeDir
    )
    await runEngine(run.options)
    expect(readPauseState(runtimeDir, TASK)).toMatchObject({ prNumber: 70, reason: 'escalation' })
  })

  test('narrates the run to the per-task driver log', async () => {
    const run = stubRun()
    await runEngine(run.options)
    const log = run.driverLog()
    expect(log).toContain('run started')
    expect(log).toContain('no checkpoint; starting fresh on branch task/issue-7')
    expect(log).toContain('driver exited (finished, publish); driver lock cleared')
  })
})

// --- no orphaned agent ----------------------------------------------------------------

const agentScript = (dir: string): string => {
  const path = join(dir, 'agent.sh')
  // A stand-in for a vendor CLI: it records its argv and environment, starts a child of its own, and waits.
  writeFileSync(
    path,
    [
      '#!/bin/sh',
      'record="$1"; shift',
      'printf "%s\\n" "CODEX_HOME=$CODEX_HOME" "$@" > "$record"',
      'sleep 300 &',
      'echo $! > "$record.child"',
      'echo $$ > "$record.agent"',
      'wait',
      ''
    ].join('\n'),
    { mode: 0o755 }
  )
  return path
}

describe('no orphaned agent', () => {
  test('decide: halting the run control alone leaves what the agent started running', async () => {
    const dir = fixtureDir('decide-')
    const pidFile = join(dir, 'child.pid')
    const control = createRunControl()
    const actions: ActionRegistry = Object.fromEntries(
      Object.keys(ACTION_BINDINGS).map((name) => [name, () => ({ exitCode: 0 })])
    )
    const { decisions } = await import('../executing/actions')
    const options: ProcessRunOptions = {
      process: loaded,
      question: 'q',
      bindings: {
        actions,
        decisions,
        roles: createRoleLaunchers({ vendor: 'claude-code', generatedRoot: join(dir, 'gen') })
      },
      checkpointer: new MemorySaver(),
      workingDirectoryRoot: dir,
      control,
      // What the executor does by default: a plain child, not a group of its own.
      spawnFn: (_command, _args, options) =>
        spawn('sh', ['-c', `sleep 300 & echo $! > ${pidFile}; wait`], options) as never
    }
    const run = startProcessRun(options)
    await until(() => existsSync(pidFile))
    const child = Number(readFileSync(pidFile, 'utf8').trim())
    control.halt('test')
    expect((await run).reason).toBe('paused')
    await sleep(300)
    const survived = alive(child)
    try {
      process.kill(child, 'SIGKILL')
    } catch {}
    // The executor ends the agent it spawned and nothing else, so reaping is the runner's to do.
    expect(survived).toBe(true)
  }, 30_000)

  test('the runner ends the agent’s whole process group when the run control is halted mid-launch', async () => {
    const dir = fixtureDir('reap-')
    const record = join(dir, 'argv')
    const script = agentScript(dir)
    const control = createRunControl()
    const run = stubRun({ control })
    run.options.spawnFn = (_command, args, options) =>
      spawn('sh', [script, record, ...args], { ...options, stdio: ['pipe', 'pipe', 'pipe'] }) as never
    const running = runEngine(run.options)
    await until(() => existsSync(`${record}.child`) && readFileSync(`${record}.child`, 'utf8').trim() !== '')
    const child = Number(readFileSync(`${record}.child`, 'utf8').trim())
    const agent = Number(readFileSync(`${record}.agent`, 'utf8').trim())
    expect(alive(child) && alive(agent)).toBe(true)
    control.halt('stop')
    const result = await running
    expect(result.exitCode).toBe(2)
    await until(() => !alive(child) && !alive(agent), 5000)
  }, 30_000)

  test('a recorded agent does no work until its group is in the group file', async () => {
    const dir = fixtureDir('reap-record-')
    const groupFile = join(dir, 'agent-groups.json')
    const ready = join(dir, 'ready')
    let workedBeforeRecorded = null as boolean | null
    // A slow start-time read (a loaded host) widens the window between the launch and the record.
    const slowStartTime = (pid: number) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)
      workedBeforeRecorded = existsSync(ready)
      return liveStartTime(pid)
    }
    const reaper = createChildReaper(undefined, { groupFile, startTimeOf: slowStartTime })
    const child = reaper.spawnFn('sh', ['-c', `echo $$ > ${ready}; exec sleep 300`], { cwd: dir, env: process.env })
    await until(() => existsSync(ready) && readFileSync(ready, 'utf8').trim() !== '', 5000)
    expect(workedBeforeRecorded).toBe(false)
    // The pid the agent sees is the one recorded: the gate hands over to the agent in place.
    const recorded = JSON.parse(readFileSync(groupFile, 'utf8')) as Array<{ pgid: number }>
    expect(recorded.map((g) => g.pgid)).toEqual([Number(readFileSync(ready, 'utf8').trim())])
    expect(recorded[0]?.pgid).toBe((child as unknown as { pid: number }).pid)
    await reaper.reap(200)
  })

  test('a recorded launch of a command that does not exist still fails as a spawn error', async () => {
    const dir = fixtureDir('reap-missing-')
    const reaper = createChildReaper(undefined, { groupFile: join(dir, 'agent-groups.json') })
    const child = reaper.spawnFn('vinaya-no-such-command', [], { cwd: dir, env: process.env })
    const error = await new Promise<Error>((done) => child.on('error', done))
    expect((error as NodeJS.ErrnoException).code).toBe('ENOENT')
  })

  test('reaps a group whose leader already exited', async () => {
    const reaper = createChildReaper()
    const dir = fixtureDir('reap-leader-')
    const pidFile = join(dir, 'child.pid')
    const child = reaper.spawnFn('sh', ['-c', `sleep 300 >/dev/null 2>&1 & echo $! > ${pidFile}`], {
      cwd: dir,
      env: process.env
    })
    await new Promise<void>((done) => child.on('close', () => done()))
    const grandchild = Number(readFileSync(pidFile, 'utf8').trim())
    expect(alive(grandchild)).toBe(true)
    expect(reaper.groups()).toHaveLength(1)
    await reaper.reap(200)
    await until(() => !alive(grandchild), 3000)
    expect(reaper.groups()).toEqual([])
  })

  test('reads one start time for a live process however often it is read', async () => {
    const reads: (string | null)[] = []
    for (let read = 0; read < 12; read++) {
      reads.push(liveStartTime(process.pid))
      await new Promise((resolve) => setTimeout(resolve, 125))
    }
    expect(new Set(reads).size).toBe(1)
    // Where the kernel's own start time can be read, it is the one recorded.
    if (existsSync(`/proc/${process.pid}/stat`)) expect(reads[0]).toMatch(/^ticks:\d+$/)
  })

  for (const agent of ['claude', 'codex'] as const)
    for (const signal of ['SIGTERM', 'SIGINT'] as const)
      test(`${signal} sent to the runner during a ${agent} launch leaves no process of the agent`, async () => {
        const dir = fixtureDir('signal-')
        const record = join(dir, 'argv')
        const runner = spawn(
          process.execPath,
          [
            join(import.meta.dir, 'fixtures/run-lifecycle-runner.ts'),
            agent,
            join(dir, 'runtime'),
            agentScript(dir),
            record
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] }
        )
        let output = ''
        runner.stdout.on('data', (chunk) => (output += String(chunk)))
        runner.stderr.on('data', (chunk) => (output += String(chunk)))
        const exited = new Promise<number | null>((done) => runner.on('close', (code) => done(code)))
        try {
          await until(
            () => existsSync(`${record}.child`) && readFileSync(`${record}.child`, 'utf8').trim() !== '',
            20_000
          )
          const child = Number(readFileSync(`${record}.child`, 'utf8').trim())
          const agentPid = Number(readFileSync(`${record}.agent`, 'utf8').trim())
          // The launch has the shape of its vendor.
          const argv = readFileSync(record, 'utf8')
          if (agent === 'claude') expect(argv).toContain('--settings')
          else expect(argv).toMatch(/CODEX_HOME=\S*\/codex\/|CODEX_HOME=\S+/)
          expect(alive(child) && alive(agentPid)).toBe(true)
          runner.kill(signal)
          const code = await exited
          expect(code).toBe(signal === 'SIGTERM' ? 143 : 130)
          await until(() => !alive(child) && !alive(agentPid), 5000)
          expect(output).toContain(`exit ${signal === 'SIGTERM' ? 143 : 130}`)
        } finally {
          runner.kill('SIGKILL')
          for (const pidFile of [`${record}.child`, `${record}.agent`])
            if (existsSync(pidFile))
              try {
                process.kill(Number(readFileSync(pidFile, 'utf8').trim()), 'SIGKILL')
              } catch {}
        }
      }, 40_000)

  test('a signalled run records one exit by signal and clears its lock', async () => {
    const dir = fixtureDir('signal-exit-')
    const record = join(dir, 'argv')
    const runtimeDir = join(dir, 'runtime')
    const runner = spawn(
      process.execPath,
      [join(import.meta.dir, 'fixtures/run-lifecycle-runner.ts'), 'claude', runtimeDir, agentScript(dir), record],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const exited = new Promise<number | null>((done) => runner.on('close', (code) => done(code)))
    await until(() => existsSync(`${record}.child`) && readFileSync(`${record}.child`, 'utf8').trim() !== '', 20_000)
    expect(readDriverLock(runtimeDir, TASK)).toMatchObject({ pid: runner.pid })
    runner.kill('SIGTERM')
    expect(await exited).toBe(143)
    expect(readDriverLock(runtimeDir, TASK)).toBeNull()
    const log = readFileSync(loopLogPathFor(null, TASK, runtimeDir), 'utf8')
    expect(log).toContain('received SIGTERM')
    expect(log).toContain('driver exited (signal, cancel); driver lock cleared')
    spawnSync('sh', ['-c', `kill $(cat ${record}.child) 2>/dev/null; true`])
  }, 40_000)
})

describe('the send-back ruling a published pull request owes its Developer', () => {
  const PRINCIPALS = ['principal']
  const ruling = (ordinal: number, kind: string, text: string, author = 'principal') => ({
    author,
    body: `<!-- vinaya:principal:ruling:70-${ordinal} kind=${kind} -->\n${text}`
  })
  const verdict = (ordinal: number, line: string) =>
    `${line}\n\nJudged head: ${'a'.repeat(40)}\n\nRuling ordinal: ${ordinal}`
  const approvals = (ordinal: number) => ({
    reviewer: verdict(ordinal, 'VERDICT: APPROVE'),
    security: verdict(ordinal, 'VERDICT: PASS')
  })

  test('a send-back newer than the ordinal the approvals bind is owed, with its text', () => {
    expect(unconsumedSendBackOf([ruling(2, 'send-back', 'Rename the flag.')], PRINCIPALS, 70, approvals(0))).toEqual({
      ordinal: 2,
      text: 'Rename the flag.'
    })
  })

  test('a send-back the approvals already bind, or one read from a non-principal, is not owed', () => {
    expect(unconsumedSendBackOf([ruling(2, 'send-back', 'x')], PRINCIPALS, 70, approvals(2))).toBeNull()
    expect(unconsumedSendBackOf([ruling(2, 'send-back', 'x', 'mallory')], PRINCIPALS, 70, approvals(0))).toBeNull()
  })

  test('operational rulings and rulings kinded by their text alone leave the approvals standing', () => {
    for (const kind of ['continue', 'answer', 'rerun', 'fresh-run'])
      expect(unconsumedSendBackOf([ruling(2, kind, 'send this back')], PRINCIPALS, 70, approvals(0))).toBeNull()
    expect(unconsumedSendBackOf([ruling(2, 'widen-surface', 'send-back')], PRINCIPALS, 70, approvals(0))).toBeNull()
  })

  test('a newer ruling of another approval-binding kind hides an older send-back the approvals never bound', () => {
    const rulings = [ruling(2, 'send-back', 'Rename the flag.'), ruling(3, 'widen-surface', 'Widen it.')]
    expect(unconsumedSendBackOf(rulings, PRINCIPALS, 70, approvals(0))).toBeNull()
  })

  test('a spent re-entry bound on a send-back names the send-back, and its record reads back', () => {
    const bound = reentryBoundDetail('send-back', 70, 3)
    expect(bound).toContain('PR #70 was sent back by a Principal ruling')
    expect(bound).toContain('3 times')
    expect(bound).not.toBe(reentryBoundDetail('red', 70, 3))
    expect(bound).not.toBe(reentryBoundDetail('conflicting', 70, 3))
    const root = fixtureDir('send-back-reentry-')
    writeEngineReentry(root, 9, { checkpointId: 'c1', attempt: 3, pr: 70, reason: 'send-back' })
    expect(readEngineReentry(root, 9)).toEqual({ checkpointId: 'c1', attempt: 3, pr: 70, reason: 'send-back' })
  })

  test('the lower of the two verdicts decides, and a missing verdict binds nothing', () => {
    const split = { reviewer: verdict(3, 'VERDICT: APPROVE'), security: verdict(1, 'VERDICT: PASS') }
    expect(unconsumedSendBackOf([ruling(2, 'send-back', 'x')], PRINCIPALS, 70, split)?.ordinal).toBe(2)
    expect(
      unconsumedSendBackOf([ruling(2, 'send-back', 'x')], PRINCIPALS, 70, { reviewer: null, security: null })?.ordinal
    ).toBe(2)
  })
})

describe('body checks: a red head only the pull request body can fix is watched', () => {
  const entry = (name: string, extra: object = {}) => ({
    name,
    id: 1,
    startedAt: null,
    workflowPath: '.github/workflows/vinaya-body-checks.yml',
    ...extra
  })
  const watchOf = (states: Array<'OPEN' | 'MERGED'>, failing: () => unknown, ciReads = { n: 0 }) => {
    let read = -1
    return {
      fetchPrState: () => states[Math.min(++read, states.length - 1)]!,
      fetchMergeableState: () => 'MERGEABLE' as const,
      fetchHeadCiConclusion: () => {
        ciReads.n += 1
        return 'red' as const
      },
      readFailingChecks: () => failing() as { head: string; failing: ReturnType<typeof entry>[] },
      pollMs: 0,
      sleep: async () => {}
    }
  }

  test('keeps watching, narrates once per head, and ends merged on a later merge', async () => {
    const lines: string[] = []
    const ciReads = { n: 0 }
    const watch = watchOf(
      ['OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'MERGED'],
      () => ({ head: 'h1', failing: [entry('pr-body'), entry('evidence')] }),
      ciReads
    )
    const read = await watchPublishedPullRequest(400, watch, new AbortController().signal, (l) => lines.push(l))
    expect(read).toBe('merged')
    expect(ciReads.n).toBeGreaterThan(1)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('pr-body')
    expect(lines[0]).toContain('evidence')
    expect(lines[0]).toContain('edit of the pull request')
  })

  const returnsRed = (failing: () => unknown) =>
    watchPublishedPullRequest(401, watchOf(['OPEN'], failing), new AbortController().signal)

  test('a mixed red returns red', async () => {
    const mixed = {
      head: 'h',
      failing: [entry('pr-body'), entry('tests', { workflowPath: '.github/workflows/ci.yml' })]
    }
    expect(await returnsRed(() => mixed)).toBe('red')
  })
  test('a failed workflow run returns red', async () => {
    const failed = { head: 'h', failing: [entry('body', { detail: 'workflow body run 5 ended failure' })] }
    expect(await returnsRed(() => failed)).toBe('red')
  })
  test('an unowned check run returns red', async () => {
    expect(await returnsRed(() => ({ head: 'h', failing: [{ name: 'app', id: 2, startedAt: null }] }))).toBe('red')
  })
  test('an empty failing read returns red', async () => {
    expect(await returnsRed(() => ({ head: 'h', failing: [] }))).toBe('red')
  })
  test('a failing-check read that throws returns red', async () => {
    const throwing = () => {
      throw new Error('forge unreadable')
    }
    expect(await returnsRed(throwing)).toBe('red')
  })
})

describe('a run no batch holds merges its own published pull request', () => {
  const watchOf = (states: Array<'OPEN' | 'MERGED'>, mergeStep?: PublishedWatch['mergeStep']) => {
    let read = -1
    return {
      fetchPrState: () => states[Math.min(++read, states.length - 1)]!,
      fetchMergeableState: () => 'MERGEABLE' as const,
      ...(mergeStep ? { mergeStep } : {}),
      pollMs: 0,
      sleep: async () => {}
    }
  }

  test('calls the merge step while open, ends merged on the poll after it merged, and narrates a reason once until it changes', async () => {
    const outcomes: MergeStepOutcome[] = [
      { kind: 'waiting', reasons: ['the review gate is not green'] },
      { kind: 'waiting', reasons: ['the review gate is not green'] },
      { kind: 'waiting', reasons: ['a required check is pending'] },
      { kind: 'merged', head: 'h1' }
    ]
    let calls = 0
    const lines: string[] = []
    const read = await watchPublishedPullRequest(
      500,
      watchOf(['OPEN', 'OPEN', 'OPEN', 'OPEN', 'MERGED'], async () => outcomes[calls++]!),
      new AbortController().signal,
      (l) => lines.push(l)
    )
    expect(read).toBe('merged')
    expect(calls).toBe(4)
    expect(lines).toEqual([
      'PR #500: not mergeable yet: the review gate is not green',
      'PR #500: not mergeable yet: a required check is pending',
      'PR #500: merged at h1'
    ])
  })

  test('the driver log line names the personal file that holds the merge', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'run-personal-'))
    try {
      execFileSync('git', ['init', '-q', folder])
      writeFileSync(join(folder, 'vinaya.config.local.json'), '{"factoryMode":false}')
      const head = 'a'.repeat(40)
      const deps: MergeStepDeps = {
        ...defaultMergeStepDeps(
          { owner: 'acme', repo: 'widgets' },
          () => Buffer.from('{"factoryMode":true}').toString('base64'),
          folder
        ),
        hostPause: () => null,
        readPrincipals: () => [],
        readPublishedHead: () => head,
        isReleasePr: () => false,
        readBranchRequiredChecks: () => ({ names: ['unit'] }),
        readReading: () => ({
          number: 502,
          branch: 'task/plan/5',
          baseRef: 'main',
          author: 'someone',
          head,
          mergeable: 'MERGEABLE',
          mergeState: 'CLEAN',
          facts: { head, ci: 'green', gate: 'green', codeReview: 'APPROVE', security: 'PASS' },
          checks: {
            head,
            runs: [
              {
                name: 'unit',
                required: true,
                status: 'COMPLETED',
                conclusion: 'SUCCESS',
                stepCount: 1,
                checkSuiteId: null,
                startedAt: null
              }
            ],
            statuses: []
          },
          workflowRuns: [],
          unconsumedSendBack: false,
          rulingAfterPublication: false
        }),
        merge: async () => {
          throw new Error('no merge in this test')
        },
        notice: undefined
      }
      const lines: string[] = []
      await watchPublishedPullRequest(
        502,
        watchOf(['OPEN', 'MERGED'], (pr) => stepMerge(deps, '', { id: '7' }, pr, 'task/plan/5')),
        new AbortController().signal,
        (l) => lines.push(l)
      )
      expect(lines).toHaveLength(1)
      expect(lines[0]).toStartWith('PR #502: ready to merge: the personal file ')
      expect(lines[0]).toContain('vinaya.config.local.json holds it')
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test('a merge step that throws is narrated and never ends the watch', async () => {
    const lines: string[] = []
    const read = await watchPublishedPullRequest(
      501,
      watchOf(['OPEN', 'MERGED'], async () => {
        throw new Error('boom')
      }),
      new AbortController().signal,
      (l) => lines.push(l)
    )
    expect(read).toBe('merged')
    expect(lines).toEqual(['PR #501: merge refused: boom'])
  })

  test('with no merge step the watch merges nothing and narrates nothing', async () => {
    const lines: string[] = []
    const read = await watchPublishedPullRequest(
      502,
      watchOf(['OPEN', 'OPEN', 'MERGED']),
      new AbortController().signal,
      (l) => lines.push(l)
    )
    expect(read).toBe('merged')
    expect(lines).toEqual([])
  })

  test('a conflicting pull request is never offered to the merge step', async () => {
    let calls = 0
    const watch = {
      ...watchOf(['OPEN', 'OPEN'], async () => {
        calls += 1
        return { kind: 'merged' as const, head: 'h' }
      }),
      fetchMergeableState: () => 'CONFLICTING' as const
    }
    expect(await watchPublishedPullRequest(503, watch, new AbortController().signal)).toBe('conflicting')
    expect(calls).toBe(0)
  })

  describe('whether a batch holds the task', () => {
    const repo = { owner: 'acme', repo: 'widgets' }
    const identity = { tranche: 'plan', agent: 'claude' as const, capacity: 1 }
    const tasks = [{ id: '1', issue: 41, dependsOn: [], conflictsWith: [] }]
    const input = (runtimeDir: string, branch = 'task/plan/1', issue = 41) => ({ runtimeDir, repo, branch, issue })
    const freshRuntime = () => realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-held-')))

    test('a record listing the Issue with no completed record holds it; a completed record releases it', () => {
      const runtimeDir = freshRuntime()
      try {
        const record = recordBatch(runtimeDir, repo, identity, tasks)
        expect(batchHoldsTask(input(runtimeDir))).toBe(true)
        expect(batchHoldsTask(input(runtimeDir, 'task/plan/2', 99))).toBe(false)
        recordBatchCompletion(runtimeDir, repo, record, [
          { id: '1', issue: 41, outcome: { kind: 'merged', pullRequest: 5 }, rulings: 0 }
        ])
        expect(batchHoldsTask(input(runtimeDir))).toBe(false)
      } finally {
        rmSync(runtimeDir, { recursive: true, force: true })
      }
    })

    test('no record leaves the task unheld, and an unreadable record holds it', () => {
      const runtimeDir = freshRuntime()
      try {
        expect(batchHoldsTask(input(runtimeDir))).toBe(false)
        recordBatch(runtimeDir, repo, identity, tasks)
        writeFileSync(batchRecordPath(runtimeDir, { batch: 'plan', repo }), '{ not json')
        expect(batchHoldsTask(input(runtimeDir))).toBe(true)
      } finally {
        rmSync(runtimeDir, { recursive: true, force: true })
      }
    })

    test('a single-Issue branch is never held', () => {
      const runtimeDir = freshRuntime()
      try {
        recordBatch(runtimeDir, repo, { ...identity, tranche: 'issue-7' }, [{ ...tasks[0]!, issue: 7 }])
        expect(batchHoldsTask(input(runtimeDir, 'task/issue-7', 7))).toBe(false)
      } finally {
        rmSync(runtimeDir, { recursive: true, force: true })
      }
    })
  })
})

describe('a watched pull request that ends is recorded on the run', () => {
  const where = { runId: 'run-1', repository: 'atta-labs/vinaya' }
  const watchOf = (states: Array<'OPEN' | 'MERGED' | 'CLOSED'>) => {
    let read = -1
    return {
      fetchPrState: () => states[Math.min(++read, states.length - 1)]!,
      fetchMergeableState: () => 'MERGEABLE' as const,
      pollMs: 0,
      sleep: async () => {}
    }
  }
  const mergedAt = Date.parse('2026-11-22T03:00:00Z')

  test('a pull request the run waits on that merges writes one merge, linked to the run, by whoever merged it', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const read = await watchPublishedPullRequest(328, watchOf(['OPEN', 'MERGED']), new AbortController().signal)
    expect(read).toBe('merged')
    const ended = { state: 'merged' as const, task: 8, pr: 328 }
    recordWatchedChangeEnded(ended, { ...where, recorder, readEnd: () => ({ when: mergedAt, by: 'octocat' }) })
    await recorder.drain()
    const merged = world.events().filter((e) => eventNameOf(e) === 'vinaya.change.merged')
    expect(merged).toHaveLength(1)
    expect(attributeOf(merged[0], 'vinaya.run.id')).toBe('run-1')
    expect(attributeOf(merged[0], 'vinaya.actor')).toBe('octocat')
    expect(world.events().some((e) => eventNameOf(e) === 'vinaya.change.closed')).toBe(false)
    expect(world.errors).toEqual([])
  })

  test('a pull request merged while its CI was read red is read as merged, never sent back to the Developer', async () => {
    const watch = { ...watchOf(['OPEN', 'MERGED']), fetchHeadCiConclusion: () => 'red' as const }
    expect(await watchPublishedPullRequest(330, watch, new AbortController().signal)).toBe('merged')
  })

  test('a pull request closed while its mergeability was read conflicting is read as closed', async () => {
    const watch = { ...watchOf(['OPEN', 'CLOSED']), fetchMergeableState: () => 'CONFLICTING' as const }
    expect(await watchPublishedPullRequest(331, watch, new AbortController().signal)).toBe('closed')
  })

  test('a red read on a pull request still open is returned as red', async () => {
    const watch = { ...watchOf(['OPEN']), fetchHeadCiConclusion: () => 'red' as const }
    expect(await watchPublishedPullRequest(332, watch, new AbortController().signal)).toBe('red')
  })

  test('an unconsumed send-back ruling ends the published watch with a send-back re-entry', async () => {
    const reads: number[] = []
    const watch = {
      ...watchOf(['OPEN']),
      readUnconsumedSendBack: (pr: number) => {
        reads.push(pr)
        return { ordinal: 3 }
      }
    }
    expect(await watchPublishedPullRequest(333, watch, new AbortController().signal)).toBe('send-back')
    expect(reads).toEqual([333])
  })

  test('a send-back ruling is read before a conflict or a red head, and a merge meanwhile still ends the watch', async () => {
    const both = {
      ...watchOf(['OPEN']),
      fetchMergeableState: () => 'CONFLICTING' as const,
      fetchHeadCiConclusion: () => 'red' as const,
      readUnconsumedSendBack: () => ({ ordinal: 4 })
    }
    expect(await watchPublishedPullRequest(334, both, new AbortController().signal)).toBe('send-back')
    const merged = { ...watchOf(['OPEN', 'MERGED']), readUnconsumedSendBack: () => ({ ordinal: 4 }) }
    expect(await watchPublishedPullRequest(335, merged, new AbortController().signal)).toBe('merged')
  })

  test('a continue ruling on a published pull request leaves the watch watching', async () => {
    const controller = new AbortController()
    let polls = 0
    const watch = {
      ...watchOf(['OPEN']),
      // An operational ruling is no send-back its approvals miss: the read finds none.
      readUnconsumedSendBack: () => null,
      sleep: async () => {
        if (++polls === 3) controller.abort()
      }
    }
    expect(await watchPublishedPullRequest(336, watch, controller.signal)).toBe('stopped')
    expect(polls).toBe(3)
  })

  test('a failed ruling read is tried again and never ends the watch', async () => {
    const controller = new AbortController()
    const lines: string[] = []
    let reads = 0
    const watch = {
      ...watchOf(['OPEN']),
      readUnconsumedSendBack: () => {
        if (++reads === 1) throw new Error('forge down')
        return { ordinal: 2 }
      }
    }
    expect(await watchPublishedPullRequest(337, watch, controller.signal, (line) => lines.push(line))).toBe('send-back')
    expect(reads).toBe(2)
    expect(lines.join('\n')).toContain('forge down')
  })

  test('a send-back answered late is acted on once', async () => {
    let reads = 0
    let answer = (_value: { ordinal: number }) => {}
    const watch = {
      ...watchOf(['OPEN']),
      readUnconsumedSendBack: () => {
        reads += 1
        return new Promise<{ ordinal: number }>((resolve) => {
          answer = resolve
        })
      }
    }
    let ended: string | null = null
    const run = watchPublishedPullRequest(338, watch, new AbortController().signal).then((result) => {
      ended = result
      return result
    })
    await Bun.sleep(5)
    // The read is not answered yet: nothing was decided on it.
    expect(ended).toBeNull()
    answer({ ordinal: 5 })
    expect(await run).toBe('send-back')
    expect(reads).toBe(1)
  })

  test('a rejected or empty late ruling read changes nothing', async () => {
    const controller = new AbortController()
    const lines: string[] = []
    let reads = 0
    let polls = 0
    const watch = {
      ...watchOf(['OPEN']),
      readUnconsumedSendBack: async () => {
        await Bun.sleep(1)
        reads += 1
        if (reads === 1) throw new Error('forge down')
        return reads === 2 ? null : (undefined as unknown as null)
      },
      sleep: async () => {
        if (++polls === 3) controller.abort()
      }
    }
    expect(await watchPublishedPullRequest(339, watch, controller.signal, (line) => lines.push(line))).toBe('stopped')
    expect(reads).toBe(3)
    expect(lines.join('\n')).toContain('forge down')
  })

  test('a pull request closed without merging writes one close and no merge', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const read = await watchPublishedPullRequest(329, watchOf(['CLOSED']), new AbortController().signal)
    expect(read).toBe('closed')
    recordWatchedChangeEnded(
      { state: 'closed', task: 8, pr: 329 },
      { ...where, recorder, readEnd: () => ({ when: mergedAt, by: 'octocat' }) }
    )
    await recorder.drain()
    const closed = world.events().filter((e) => eventNameOf(e) === 'vinaya.change.closed')
    expect(closed).toHaveLength(1)
    expect(attributeOf(closed[0], 'vinaya.run.id')).toBe('run-1')
    expect(world.events().some((e) => eventNameOf(e) === 'vinaya.change.merged')).toBe(false)
  })

  test('an end the run cannot link to a run is not written', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const saved = process.env.VINAYA_RUN_ID
    delete process.env.VINAYA_RUN_ID
    try {
      recordWatchedChangeEnded(
        { state: 'merged', task: 987654, pr: 320 },
        { recorder, runtimeDir: () => world.runtimeDir, readEnd: () => ({}) }
      )
    } finally {
      if (saved !== undefined) process.env.VINAYA_RUN_ID = saved
    }
    await recorder.drain()
    expect(world.events().some((e) => eventNameOf(e) === 'vinaya.change.merged')).toBe(false)
  })
})

// --- the person's answer ------------------------------------------------------------------

describe('the Engine ruling watch ends the person span an earlier process asked', () => {
  test('a ruling posted after the pause is claimed by the watch: one asked event, one whole person span, no handoff', async () => {
    const harness = await import('./driver/dev-review-loop-harness')
    const support = await import('./driver/person-span-support')
    const { liveResumeDeps, watchForRuling } = await import('../bin/run-lifecycle')
    const { escalationIdFor } = await import('../loops/dev-review/driver/pause-resume')
    const world = harness.makeWorld()
    try {
      const facts = support.escalationFactsFor(world)
      const escalationId = escalationIdFor(facts.task, facts.round, facts.head)
      let ordinal = 0
      const deps = {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        readPauseState: () => ({
          task: facts.task,
          round: facts.round,
          head: facts.head,
          branch: facts.branch,
          prNumber: facts.pr,
          reason: 'escalation' as const,
          pausedAt: '2026-01-01T00:00:00.000Z',
          agent: 'claude',
          escalationId
        }),
        fetchPrState: () => 'OPEN' as const,
        fetchRulings: () => ['Go ahead.'],
        fetchIssueRulings: () => ['Go ahead.'],
        fetchNewestRulingOrdinal: () => ordinal,
        fetchNewestIssueRulingOrdinal: () => ordinal,
        fetchNewestRulingAuthor: () => 'principal-1',
        fetchNewestIssueRulingAuthor: () => 'principal-1'
      }
      const result = await harness.withWorldEnv(world, async () => {
        support.raiseInAnotherProcess(facts)
        const watch = {
          deps,
          pollMs: 1,
          sleep: async () => {
            ordinal = 1
          }
        }
        const watched = await watchForRuling(world.runtimeDir, facts.task, watch, new AbortController().signal)
        await (await import('@harness/kernel/log/run-recorder')).runRecorder().drain()
        return watched
      })
      expect(result).toMatchObject({ kind: 'ruled', escalationId })
      const seen = support.personRecordsOf(world)
      expect(seen.asked()).toHaveLength(1)
      expect(seen.spans()).toHaveLength(1)
      expect(seen.spans()[0]?.attributes).toMatchObject({
        'vinaya.person.answer': 'resume',
        'vinaya.person.answered_by': 'principal-1'
      })
      expect(seen.earlier()).toEqual([])
    } finally {
      harness.cleanupWorlds()
    }
  })
})

// --- the review input versions of a launch's turn ----------------------------------

describe("an Engine runner launch's turn records the review input versions of its round", () => {
  const INPUT_KEYS = ['vinaya.input.brief', 'vinaya.input.objectives', 'vinaya.input.ruling', 'vinaya.input.policy']
  const versionsOf = (record: unknown): unknown[] => INPUT_KEYS.map((key) => attributeOf(record, key))
  const expectedOf = (manifest: ReviewInputManifest): unknown[] => [
    manifest.briefHash,
    manifest.objectivesVersion,
    String(manifest.rulingOrdinal),
    manifest.policyDigest
  ]
  const turnsOf = (world: ReturnType<typeof createRunLifecycleWorld>): any[] =>
    world.spans().filter((span: { name: string }) => span.name.startsWith('invoke_agent '))

  test("a reviewer launch writes its round's manifest versions on its turn's records; the Developer's turn writes none", async () => {
    const world = createRunLifecycleWorld()
    const manifest = manifestAt('c'.repeat(40))
    let taken = 0
    const run = stubRun({
      actions: {
        // As the round's dispatch action: one snapshot of the inputs, recorded as the step's output.
        'vinaya.dispatch-reviewers': async () => {
          const inputs = await run.options.taskInput.reviewInputs?.(1)
          return { exitCode: 0, stdout: JSON.stringify({ round: 1, attempt: 1, inputs }) }
        }
      }
    })
    run.options.turnRecorder = world.process()
    run.options.taskInput = {
      ...run.options.taskInput,
      reviewRound: () => 1,
      reviewInputs: async () => {
        taken += 1
        return { manifest, objectives }
      },
      reviewerPrompt: async () => 'review the change'
    } as TaskInput
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(run.spawns).toEqual(['develop', 'code-review', 'security-review'])
    expect(taken).toBe(1)
    const turns = turnsOf(world)
    const reviewers = turns.filter((span) => span.name !== 'invoke_agent developer')
    expect(reviewers.map((span) => span.name).sort()).toEqual(['invoke_agent code-reviewer', 'invoke_agent security'])
    for (const span of reviewers) expect(versionsOf(span)).toEqual(expectedOf(manifest))
    const developer = turns.find((span) => span.name === 'invoke_agent developer')
    expect(developer).toBeDefined()
    expect(versionsOf(developer)).toEqual([undefined, undefined, undefined, undefined])
    expect(world.errors).toEqual([])
  })

  test('a resumed round reuses the inputs its dispatch recorded, never taking them again', async () => {
    const manifest = manifestAt('d'.repeat(40))
    const control = createRunControl()
    const first = stubRun({
      control,
      actions: {
        'vinaya.dispatch-reviewers': () => {
          control.halt('stop')
          return { exitCode: 0, stdout: JSON.stringify({ round: 1, attempt: 1, inputs: { manifest, objectives } }) }
        }
      }
    })
    expect((await runEngine(first.options)).exitCode).toBe(2)
    expect(first.spawns).toEqual(['develop'])

    const world = createRunLifecycleWorld()
    const second = stubRun({}, first.runtimeDir)
    let taken = 0
    second.options.turnRecorder = world.process()
    second.options.taskInput = {
      ...second.options.taskInput,
      reviewRound: () => 1,
      reviewInputs: async () => {
        taken += 1
        return { manifest: manifestAt('e'.repeat(40)), objectives }
      },
      reviewerPrompt: async () => 'review the change'
    } as TaskInput
    expect((await runEngine(second.options)).exitCode).toBe(0)
    expect(second.spawns).toEqual(['code-review', 'security-review'])
    expect(taken).toBe(0)
    const turns = turnsOf(world)
    expect(turns).toHaveLength(2)
    for (const span of turns) expect(versionsOf(span)).toEqual(expectedOf(manifest))
  })
})

// --- the ruling watch tells its own resolution from another claimant's ----------------

describe('the ruling watch knows the resolution its own claim recorded', () => {
  const WATCH_TASK = 41
  const WATCH_PR = 410
  const ESCALATION = 'esc-watch'

  const held: PauseState = {
    task: WATCH_TASK,
    round: 1,
    head: 'abc',
    branch: `task/issue-${WATCH_TASK}`,
    prNumber: WATCH_PR,
    reason: 'escalation',
    pausedAt: '2026-01-01T00:00:00.000Z',
    agent: 'claude',
    escalationId: ESCALATION
  }

  const recordOf = (decision: 'resume' | 'cancel', by: string, from: string): ResolutionRecord => ({
    version: 1,
    kind: 'resolution',
    task: WATCH_TASK,
    escalationId: ESCALATION,
    decision,
    authenticatedBy: by,
    authenticatedFrom: from,
    consumedAt: '2026-01-01T00:00:00.000Z'
  })

  /**
   * A pause whose ruling is posted before the first forge read. `claim` stands in for the claim the watch makes;
   * `onPoll` runs on each sleep, so a test records a resolution between two passes; `recorded` is the resolution
   * the store already holds when the watch starts.
   */
  async function watchWith(
    claim: (store: { resolution: ResolutionRecord | null }, by: string, from: string) => void,
    onPoll: (store: { resolution: ResolutionRecord | null }, poll: number) => void = () => {},
    recorded: ResolutionRecord | null = null
  ) {
    const store = { resolution: recorded }
    const claims: Array<{ by: string; from: string }> = []
    const narrated: string[] = []
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      fetchRulingKind: () => 'continue' as const,
      fenceCancelledEffects: () => [],
      readPauseState: () => held,
      readEscalationRecord: () => ({ rulingOrdinal: 0 }) as EscalationRecord,
      readResolution: () => store.resolution,
      resolveEscalation: (_task, _escalationId, _pr, _decision, by, from) => {
        claims.push({ by, from })
        claim(store, by, from)
        return { escalation: {} as EscalationRecord, resolution: store.resolution!, epoch: 1 }
      },
      fetchPrState: () => 'OPEN',
      fetchNewestRulingOrdinal: () => 1,
      fetchNewestRulingAuthor: () => 'principal-1'
    }
    const stop = new AbortController()
    let polls = 0
    const watch: RulingWatch = {
      deps,
      pollMs: 1,
      sleep: async () => {
        polls += 1
        onPoll(store, polls)
        if (polls > 20) stop.abort()
      }
    }
    const result = await watchForRuling(fixtureDir('ruling-watch-'), WATCH_TASK, watch, stop.signal, (line) =>
      narrated.push(line)
    )
    return { result, claims, narrated }
  }

  test('a claim that recorded the resume resolution and then failed ends the watch as ruled', async () => {
    const { result, claims, narrated } = await watchWith((store, by, from) => {
      store.resolution = recordOf('resume', by, from)
      throw new Error('the transition after the resolution could not be written')
    })
    expect(result).toEqual({ kind: 'ruled', escalationId: ESCALATION })
    expect(claims).toEqual([{ by: 'principal-1', from: `${WATCH_PR}-1` }])
    expect(narrated.some((line) => line.startsWith('claiming the resolution failed'))).toBe(true)
  })

  test('a resume resolution another claimant recorded after a failed claim ends the watch as consumed', async () => {
    const { result, claims } = await watchWith(
      () => {
        throw new Error('the store could not be read')
      },
      (store, poll) => {
        if (poll === 1) store.resolution = recordOf('resume', 'driver-self', `${WATCH_PR}-host-repaired`)
      }
    )
    expect(result).toEqual({ kind: 'consumed' })
    expect(claims).toHaveLength(1)
  })

  test('a resume resolution recorded before the watch claimed anything ends it as consumed, even with the same authority', async () => {
    const { result, claims } = await watchWith(
      () => {
        throw new Error('the watch claims no resolution already recorded')
      },
      () => {},
      recordOf('resume', 'principal-1', `${WATCH_PR}-1`)
    )
    expect(result).toEqual({ kind: 'consumed' })
    expect(claims).toEqual([])
  })

  test('a cancel resolution recorded after a failed claim ends the watch as cancelled', async () => {
    const { result } = await watchWith(
      () => {
        throw new Error('the store could not be read')
      },
      (store, poll) => {
        if (poll === 1) store.resolution = recordOf('cancel', 'principal-1', `${WATCH_PR}-1`)
      }
    )
    expect(result).toEqual({ kind: 'cancelled' })
  })
})

describe('the ruling watch is never silent while it waits', () => {
  const TASK = 43
  const PR = 430
  const ESCALATION = 'esc-silent'
  const HOUR_MS = 3_600_000
  const POLL_MS = 30_000
  const held: PauseState = {
    task: TASK,
    round: 1,
    head: 'abc',
    branch: `task/issue-${TASK}`,
    prNumber: PR,
    reason: 'escalation',
    pausedAt: '2026-01-01T00:00:00.000Z',
    agent: 'claude',
    escalationId: ESCALATION
  }

  /** A watch on a fake clock whose sleep advances it; `ordinal` and `state` are read at the clock's time. */
  async function run(
    ordinalAt: (clock: number) => number | Error,
    until: number
  ): Promise<{ result: WatchResult; narrated: string[]; clock: number; answered: number[] }> {
    const { liveResumeDeps } = await import('../bin/run-lifecycle')
    let clock = 0
    const answered: number[] = []
    const narrated: string[] = []
    const stop = new AbortController()
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      fetchRulingKind: () => 'continue' as const,
      fenceCancelledEffects: () => [],
      readPauseState: () => held,
      readEscalationRecord: () => ({ rulingOrdinal: 1 }) as EscalationRecord,
      readResolution: () => null,
      resolveEscalation: () => ({ escalation: {} as EscalationRecord, resolution: {} as ResolutionRecord, epoch: 1 }),
      fetchPrState: () => {
        const next = ordinalAt(clock)
        if (next instanceof Error) throw next
        return 'OPEN'
      },
      fetchNewestRulingOrdinal: () => {
        const next = ordinalAt(clock)
        if (next instanceof Error) throw next
        answered.push(clock)
        return next
      },
      fetchNewestRulingAuthor: () => 'principal-1'
    }
    const watch: RulingWatch = {
      deps,
      pollMs: POLL_MS,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
        if (clock >= until) stop.abort()
      }
    }
    const result = await watchForRuling(fixtureDir('silent-watch-'), TASK, watch, stop.signal, (line) =>
      narrated.push(line)
    )
    return { result, narrated, clock, answered }
  }

  test('a watch whose forge reads succeed silently for an hour writes a still-watching line at least every ten minutes', async () => {
    const { result, narrated } = await run(() => 1, HOUR_MS)
    expect(result).toEqual({ kind: 'stopped' })
    const lines = narrated.filter((line) => line.startsWith('still watching for a ruling'))
    expect(lines.length).toBeGreaterThanOrEqual(6)
    expect(lines[0]).toContain(`pull request #${PR}`)
    expect(lines.at(-1)).toContain('the last forge read that answered: 1970-')
  })

  test('refused reads that then answer pick up a ruling within the forge wait ceiling plus one poll', async () => {
    const lifted = HOUR_MS
    const limit = new Error('gh: API rate limit exceeded for user ID 1.')
    const { result, narrated, clock, answered } = await run((now) => (now < lifted ? limit : 2), 2 * HOUR_MS)
    expect(result).toEqual({ kind: 'ruled', escalationId: ESCALATION })
    expect(clock).toBeLessThanOrEqual(lifted + RULING_FORGE_WAIT_CEILING_MS + POLL_MS)
    expect(answered).toHaveLength(1)
    // While refused, every read is a full ceiling after the last: the pacing is unchanged.
    const failures = narrated.filter((line) => line.startsWith('a forge read failed'))
    expect(failures.length).toBeLessThanOrEqual(2 * Math.ceil(lifted / RULING_FORGE_WAIT_CEILING_MS) + 2)
    expect(narrated.some((line) => line.startsWith('still watching for a ruling'))).toBe(true)
  })
})

// --- the usage-limit wait: any known reset, no resume count ----------------------------

describe('the ruling watch waits out usage limits and forge rate limits', () => {
  test('rate-limit branch lookup selects the open pull request targeting the remote default branch', async () => {
    const branch = 'task/issue-7'
    const repository = 'bound-owner/bound-repo'
    const open = { state: 'OPEN', headRefName: branch, isCrossRepository: false }
    const calls: string[][] = []
    const found = await readRateLimitBranchPr(branch, repository, new AbortController().signal, async (file, args) => {
      calls.push([file, ...args])
      if (args[0] === 'api') {
        return { stdout: JSON.stringify({ default_branch: 'trunk' }) }
      }
      return {
        stdout: JSON.stringify([
          { ...open, number: 81, baseRefName: 'release' },
          { ...open, number: 82, baseRefName: 'trunk' }
        ])
      }
    })
    expect(calls[0]).toEqual(['gh', 'api', '--hostname', 'github.com', `repos/${repository}`])
    expect(calls[1]?.slice(0, 9)).toEqual([
      'gh',
      'pr',
      'list',
      '--repo',
      `github.com/${repository}`,
      '--head',
      branch,
      '--base',
      'trunk'
    ])
    expect(found?.number).toBe(82)
  })

  // Both list reads of the same pull requests; the normal one answers only the fields it was asked for.
  const readBothWays = async (pulls: { number: number; state: 'OPEN' | 'CLOSED' | 'MERGED'; isDraft?: boolean }[]) => {
    const repository = 'bound-owner/bound-repo'
    const full = pulls.map((pr) => ({
      ...pr,
      headRefName: 'task/issue-7',
      baseRefName: 'trunk',
      isCrossRepository: false
    }))
    const read = (spent: boolean) =>
      readRateLimitBranchPr('task/issue-7', repository, new AbortController().signal, async (_f, args) => {
        if (args[0] === 'api' && args[3] === `repos/${repository}`)
          return { stdout: JSON.stringify({ default_branch: 'trunk' }) }
        if (args[0] === 'pr') {
          if (spent) throw Object.assign(new Error('gh failed'), { stderr: 'GraphQL: API rate limit already exceeded' })
          const fields = args[args.indexOf('--json') + 1]?.split(',') ?? []
          return {
            stdout: JSON.stringify(
              full.map((pr) => Object.fromEntries(Object.entries(pr).filter(([key]) => fields.includes(key))))
            )
          }
        }
        return {
          stdout: JSON.stringify(
            full.map((pr) => ({
              number: pr.number,
              state: pr.state === 'OPEN' ? 'open' : 'closed',
              merged_at: pr.state === 'MERGED' ? '2026-12-18T00:00:00Z' : null,
              draft: pr.isDraft,
              head: { ref: pr.headRefName, repo: { full_name: repository } },
              base: { ref: pr.baseRefName }
            }))
          )
        }
      })
    const answers = [await read(false), await read(true)]
    return answers.map((pr) => (pr ? { number: pr.number, state: pr.state } : null))
  }

  test('a draft at the usage limit gives no pull request, also beside a closed one', async () => {
    const draft = { number: 2, state: 'OPEN' as const, isDraft: true }
    expect(await readBothWays([draft])).toEqual([null, null])
    expect(await readBothWays([draft, { number: 1, state: 'CLOSED', isDraft: false }])).toEqual([null, null])
  })

  test('a draft at the usage limit leaves an open pull request read as today', async () => {
    const open = { number: 3, state: 'OPEN' as const }
    expect(
      await readBothWays([
        { number: 2, state: 'OPEN', isDraft: true },
        { ...open, isDraft: false }
      ])
    ).toEqual([open, open])
    expect(await readBothWays([open])).toEqual([open, open])
  })

  test('a draft at the usage limit leaves a merged pull request ending the wait', async () => {
    const merged = { number: 1, state: 'MERGED' as const }
    expect(
      await readBothWays([
        { number: 2, state: 'OPEN', isDraft: true },
        { ...merged, isDraft: false }
      ])
    ).toEqual([merged, merged])
  })

  const graphqlRefusal = Object.assign(new Error('gh failed'), {
    stderr: 'GraphQL: API rate limit already exceeded for user ID 1.'
  })
  const restPull = (over: Record<string, unknown>) => ({
    number: 90,
    state: 'closed',
    merged_at: '2026-12-18T00:00:00Z',
    head: { ref: 'task/issue-7', repo: { full_name: 'bound-owner/bound-repo' } },
    base: { ref: 'trunk' },
    ...over
  })

  test('a GraphQL list refused on the rate limit falls back to the REST list and reads a merged pull request as merged', async () => {
    const branch = 'task/issue-7'
    const repository = 'bound-owner/bound-repo'
    const calls: string[][] = []
    const found = await readRateLimitBranchPr(branch, repository, new AbortController().signal, async (file, args) => {
      calls.push([file, ...args])
      if (args[0] === 'api' && args[3] === `repos/${repository}`) {
        return { stdout: JSON.stringify({ default_branch: 'trunk' }) }
      }
      if (args[0] === 'pr') throw graphqlRefusal
      return {
        stdout: JSON.stringify([
          restPull({ number: 91, base: { ref: 'release' } }),
          restPull({ number: 92, head: { ref: 'task/issue-7', repo: { full_name: 'fork-owner/bound-repo' } } }),
          restPull({ number: 93 })
        ])
      }
    })
    expect(calls[2]?.[4]).toBe(
      `repos/${repository}/pulls?state=all&per_page=100&head=bound-owner%3Atask%2Fissue-7&base=trunk`
    )
    expect(found?.number).toBe(93)
    expect(found?.state).toBe('MERGED')
  })

  test('a REST list reads an open pull request as open and an unmerged closed one as closed', async () => {
    const read = async (pull: Record<string, unknown>) =>
      readRateLimitBranchPr(
        'task/issue-7',
        'bound-owner/bound-repo',
        new AbortController().signal,
        async (_f, args) => {
          if (args[0] === 'api' && args[3] === 'repos/bound-owner/bound-repo') {
            return { stdout: JSON.stringify({ default_branch: 'trunk' }) }
          }
          if (args[0] === 'pr') throw graphqlRefusal
          return { stdout: JSON.stringify([restPull(pull)]) }
        }
      )
    expect((await read({ state: 'open', merged_at: null }))?.state).toBe('OPEN')
    expect((await read({ merged_at: null }))?.state).toBe('CLOSED')
  })

  test('a GraphQL failure that is not a rate limit is not read through REST, and both reads failing throws', async () => {
    let restReads = 0
    const failing = (graphql: Error, rest: Error) =>
      readRateLimitBranchPr(
        'task/issue-7',
        'bound-owner/bound-repo',
        new AbortController().signal,
        async (_f, args) => {
          if (args[0] === 'api' && args[3] === 'repos/bound-owner/bound-repo') {
            return { stdout: JSON.stringify({ default_branch: 'trunk' }) }
          }
          if (args[0] === 'pr') throw graphql
          restReads += 1
          throw rest
        }
      )
    await expect(failing(new Error('network down'), new Error('unused'))).rejects.toThrow('network down')
    expect(restReads).toBe(0)
    await expect(failing(graphqlRefusal, new Error('rest down'))).rejects.toThrow('rest down')
    expect(restReads).toBe(1)
  })

  const WAIT_TASK = 43
  const WAIT_PR = 430
  const ESCALATION = 'esc-usage'
  const SEVEN_HOURS = 7 * 60 * 60 * 1000
  const NOW = Date.parse('2026-12-12T00:00:00.000Z')

  // The held record names the agent the detail's limit belongs to unless a test switches the task on purpose.
  const heldWith = (detail: string, agent?: string): PauseState => ({
    task: WAIT_TASK,
    round: 1,
    head: 'abc',
    branch: `task/issue-${WAIT_TASK}`,
    prNumber: WAIT_PR,
    reason: 'infrastructure',
    pausedAt: '2026-01-01T00:00:00.000Z',
    agent: agent ?? usageLimitAgentFromDetail(detail) ?? 'claude',
    escalationId: ESCALATION,
    detail
  })

  const detailOf = async (agent: 'claude' | 'codex', resetAtMs: number | null): Promise<string> => {
    const { usageLimitPauseDetail } = await import('../loops/dev-review/driver/round-assess')
    return usageLimitPauseDetail({ agent, resetAtMs, message: 'limit' } as never, NOW, { engine: true })
  }

  interface Scene {
    resolution: ResolutionRecord | null
    prNumber: number | null
    pauseAgent?: string
    fetchPrForBranch?: RulingWatch['fetchPrForBranch']
    prState: Array<'OPEN' | 'MERGED' | 'CLOSED' | Error>
    resolutionReadFails: number
    claimFailsAfterStoring: number
    onSleep: (scene: Scene, slept: number) => void
  }

  async function watchLimit(detail: string, change: Partial<Scene> = {}, abortAfterPolls = 20) {
    const scene: Scene = {
      resolution: null,
      prNumber: WAIT_PR,
      prState: ['OPEN'],
      resolutionReadFails: 0,
      claimFailsAfterStoring: 0,
      onSleep: () => {},
      ...change
    }
    const claims: Array<{ decision: string; by: string; from: string }> = []
    const sleeps: number[] = []
    const narrated: string[] = []
    let rulingReads = 0
    let clock = NOW
    let prReads = 0
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      fetchRulingKind: () => 'continue' as const,
      fenceCancelledEffects: () => [],
      infrastructureRetries: () => MAX_INFRASTRUCTURE_RETRIES,
      readPauseState: () => ({ ...heldWith(detail, scene.pauseAgent), prNumber: scene.prNumber }),
      readEscalationRecord: () => ({ rulingOrdinal: 0 }) as EscalationRecord,
      readResolution: () => {
        if (scene.resolutionReadFails > 0) {
          scene.resolutionReadFails -= 1
          throw new Error('the control store could not be read')
        }
        return scene.resolution
      },
      resolveEscalation: (_task, escalationId, _pr, decision, by, from) => {
        claims.push({ decision, by, from })
        scene.resolution = {
          version: 1,
          kind: 'resolution',
          task: WAIT_TASK,
          escalationId,
          decision,
          authenticatedBy: by,
          authenticatedFrom: from,
          consumedAt: '2026-01-01T00:00:00.000Z'
        } as ResolutionRecord
        if (scene.claimFailsAfterStoring > 0) {
          scene.claimFailsAfterStoring -= 1
          throw new Error('the acknowledgement was lost')
        }
        return { escalation: {} as EscalationRecord, resolution: scene.resolution, epoch: 1 }
      },
      fetchPrState: () => {
        const next = scene.prState[Math.min(prReads++, scene.prState.length - 1)]!
        if (next instanceof Error) throw next
        return next
      },
      fetchNewestRulingOrdinal: () => {
        rulingReads += 1
        return 0
      },
      fetchNewestIssueRulingOrdinal: () => {
        rulingReads += 1
        return 0
      }
    }
    const stop = new AbortController()
    let polls = 0
    const watch: RulingWatch = {
      deps,
      fetchPrForBranch: scene.fetchPrForBranch ?? (() => ({ number: WAIT_PR, state: deps.fetchPrState(WAIT_PR) })),
      pollMs: 1,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms)
        clock += ms
        scene.onSleep(scene, ms)
        if (ms === 1 && ++polls > abortAfterPolls) stop.abort()
      }
    }
    const result = await watchForRuling(fixtureDir('usage-wait-'), WAIT_TASK, watch, stop.signal, (line) =>
      narrated.push(line)
    )
    return { result, claims, sleeps, narrated, rulingReads: () => rulingReads, scene }
  }

  test.each([
    { reset: (NOW + SEVEN_HOURS) / 1000, wait: SEVEN_HOURS + 5_000 },
    { reset: NOW / 1000 - 1, wait: 4_000 },
    { reset: NOW / 1000 - 10, wait: 0 },
    { reset: null, wait: RATE_LIMIT_FALLBACK_WAIT_MS }
  ])('a forge rate limit with reset $reset resumes at the end of its wait', async ({ reset, wait }) => {
    const run = await watchLimit(engineRateLimitPauseDetail('GraphQL', reset))
    expect(run.result).toEqual({ kind: 'recovered', escalationId: ESCALATION })
    expect(run.claims).toEqual([{ decision: 'resume', by: 'driver-self', from: `${WAIT_PR}-rate-limit-reset` }])
    expect(run.sleeps.reduce((total, slept) => total + slept, 0)).toBe(wait)
    expect(Math.max(0, ...run.sleeps)).toBeLessThanOrEqual(USAGE_LIMIT_WAIT_SLICE_MS)
    expect(run.narrated).toEqual([
      `GitHub rate limit: waiting until ${new Date(NOW + wait).toISOString()} before resuming`
    ])
    expect(run.rulingReads()).toBe(0)
  })

  test('an outage pause resumes after five minutes once the forge read answers, and claims nothing before', async () => {
    const run = await watchLimit(FORGE_OUTAGE_PAUSE_DETAIL, {
      prState: [new Error('gh: Service Unavailable (HTTP 503)'), 'OPEN']
    })
    expect(run.result).toEqual({ kind: 'recovered', escalationId: ESCALATION })
    expect(run.claims).toEqual([{ decision: 'resume', by: 'driver-self', from: `${WAIT_PR}-forge-outage-reset` }])
    expect(run.sleeps.reduce((total, slept) => total + slept, 0)).toBe(RATE_LIMIT_FALLBACK_WAIT_MS)
    expect(run.narrated[0]).toBe(
      `GitHub did not answer: waiting until ${new Date(NOW + RATE_LIMIT_FALLBACK_WAIT_MS).toISOString()} before resuming`
    )
    expect(run.narrated.some((line) => line.includes('Service Unavailable'))).toBe(true)
    expect(run.rulingReads()).toBe(0)
  })

  test('a cancel during a forge rate-limit wait ends it within one slice', async () => {
    const run = await watchLimit(engineRateLimitPauseDetail('REST', null), {
      onSleep: (scene) => {
        scene.resolution = { decision: 'cancel' } as ResolutionRecord
      }
    })
    expect(run.result).toEqual({ kind: 'cancelled' })
    expect(run.sleeps).toEqual([USAGE_LIMIT_WAIT_SLICE_MS])
    expect(run.claims).toEqual([])
  })

  test.each([null, WAIT_PR])('a cancel interrupts a pending rate-limit PR read for %p', async (prNumber) => {
    let pending: AbortSignal | undefined
    const prRead = (_ref: string | number, signal: AbortSignal): Promise<never> =>
      new Promise(() => {
        pending = signal
      })
    const run = await watchLimit(engineRateLimitPauseDetail('REST', NOW / 1000 - 10), {
      prNumber,
      fetchPrForBranch: prRead,
      onSleep: (scene) => {
        if (pending) scene.resolution = { decision: 'cancel' } as ResolutionRecord
      }
    })
    expect(run.result).toEqual({ kind: 'cancelled' })
    expect(run.sleeps).toEqual([USAGE_LIMIT_WAIT_SLICE_MS])
    expect(pending?.aborted).toBe(true)
    expect(run.claims).toEqual([])
  })

  test.each(['MERGED', 'CLOSED'] as const)('a %s pull request ends a forge rate-limit wait', async (state) => {
    const run = await watchLimit(engineRateLimitPauseDetail('REST', (NOW + SEVEN_HOURS) / 1000), {
      prState: [state]
    })
    expect(run.result).toEqual({ kind: 'ended', state: state === 'MERGED' ? 'merged' : 'closed', pr: WAIT_PR })
    expect(run.sleeps.reduce((total, slept) => total + slept, 0)).toBeLessThan(SEVEN_HOURS)
    expect(run.claims).toEqual([])
  })

  test.each(['MERGED', 'CLOSED'] as const)(
    'discovers a %s pull request after initial discovery failed',
    async (state) => {
      let lookups = 0
      const run = await watchLimit(engineRateLimitPauseDetail('REST', null), {
        prNumber: null,
        fetchPrForBranch: (branch) => {
          expect(branch).toBe(`task/issue-${WAIT_TASK}`)
          if (++lookups === 1) throw new Error('API rate limit exceeded')
          return { number: WAIT_PR, state }
        }
      })
      expect(lookups).toBe(2)
      expect(run.result).toEqual({ kind: 'ended', state: state === 'MERGED' ? 'merged' : 'closed', pr: WAIT_PR })
      expect(run.claims).toEqual([])
    }
  )

  // The watch keeps no count; the repeat across one run is proved in the fault-injection suite.
  for (const agent of ['claude', 'codex'] as const)
    test(`${agent}: a reset seven hours out is waited out and resumed by the driver`, async () => {
      const run = await watchLimit(await detailOf(agent, NOW + SEVEN_HOURS))
      expect(run.result).toEqual({ kind: 'recovered', escalationId: ESCALATION })
      expect(run.claims).toEqual([{ decision: 'resume', by: 'driver-self', from: `${WAIT_PR}-usage-limit-reset` }])
      // The wait ran to the reset plus its slack, in slices, and read no ruling.
      expect(run.sleeps.reduce((total, slept) => total + slept, 0)).toBe(SEVEN_HOURS + 5_000)
      expect(Math.max(...run.sleeps)).toBeLessThanOrEqual(USAGE_LIMIT_WAIT_SLICE_MS)
      expect(run.rulingReads()).toBe(0)
    })

  test.each([NOW + SEVEN_HOURS, null])(
    "a switch to another agent ends the old agent's wait at once (reset %p)",
    async (reset) => {
      const run = await watchLimit(await detailOf('codex', reset), { pauseAgent: 'claude' })
      expect(run.result).toEqual({ kind: 'recovered', escalationId: ESCALATION })
      expect(run.claims).toEqual([{ decision: 'resume', by: 'driver-self', from: `${WAIT_PR}-usage-limit-reset` }])
      expect(run.sleeps).toEqual([])
      expect(run.narrated).toEqual([
        "the usage limit is codex's and the task now runs on claude; resuming without waiting"
      ])
    }
  )

  test('a reset in the past resumes after the slack alone', async () => {
    const run = await watchLimit(await detailOf('claude', NOW - 60_000))
    expect(run.result.kind).toBe('recovered')
    expect(run.sleeps.reduce((total, slept) => total + slept, 0)).toBe(5_000)
  })

  test('a pause with no reset claims nothing and waits for a ruling or a cancel', async () => {
    const run = await watchLimit(await detailOf('codex', null))
    expect(run.result).toEqual({ kind: 'stopped' })
    expect(run.claims).toEqual([])
    expect(run.narrated.some((line) => line.includes('no valid reset time'))).toBe(true)
    // The ruling watch reads the forge for a newer ruling, as for any other pause.
    expect(run.rulingReads()).toBeGreaterThan(0)
  })

  test('a reset the detail records as no date claims nothing', async () => {
    const detail = (await detailOf('claude', NOW + 1000)).replace(/, at \d{4}-[^;]+;/, ', at not-a-date;')
    const run = await watchLimit(detail)
    expect(run.result).toEqual({ kind: 'stopped' })
    expect(run.claims).toEqual([])
  })

  test('a cancel written during the wait ends it within one slice and claims nothing', async () => {
    const run = await watchLimit(await detailOf('claude', NOW + SEVEN_HOURS), {
      onSleep: (scene) => {
        scene.resolution = { decision: 'cancel' } as ResolutionRecord
      }
    })
    expect(run.result).toEqual({ kind: 'cancelled' })
    expect(run.sleeps).toEqual([USAGE_LIMIT_WAIT_SLICE_MS])
    expect(run.claims).toEqual([])
  })

  test('a merged pull request ends the wait with no claim', async () => {
    const run = await watchLimit(await detailOf('claude', NOW + SEVEN_HOURS), { prState: ['OPEN', 'MERGED'] })
    expect(run.result).toEqual({ kind: 'ended', state: 'merged', pr: WAIT_PR })
    expect(run.claims).toEqual([])
    expect(run.sleeps.reduce((total, slept) => total + slept, 0)).toBeLessThan(SEVEN_HOURS)
  })

  test('a pull request closed just before the claim is seen at the claim, which is then not taken', async () => {
    const run = await watchLimit(await detailOf('claude', NOW + 1000), { prState: ['CLOSED'] })
    expect(run.result).toEqual({ kind: 'ended', state: 'closed', pr: WAIT_PR })
    expect(run.claims).toEqual([])
  })

  test('a pull request state that cannot be read never lets the claim through', async () => {
    const run = await watchLimit(await detailOf('claude', NOW + 1000), {
      prState: [new Error('the forge is down'), new Error('the forge is down'), 'OPEN']
    })
    expect(run.result.kind).toBe('recovered')
    expect(run.claims).toHaveLength(1)
    expect(run.narrated.filter((line) => line.startsWith('a forge read failed'))).toHaveLength(2)
  })

  test('a resolution that cannot be read never lets the claim through', async () => {
    const run = await watchLimit(await detailOf('claude', NOW + 1000), { resolutionReadFails: 5 })
    expect(run.result.kind).toBe('recovered')
    expect(run.claims).toHaveLength(1)
    // Every failed read came before the one claim.
    expect(run.narrated.filter((line) => line.includes('could not be read')).length).toBeGreaterThan(0)
  })

  test('a claim that stored its resolution and then failed is read back, not claimed again', async () => {
    const run = await watchLimit(await detailOf('claude', NOW + 1000), { claimFailsAfterStoring: 1 })
    expect(run.result).toEqual({ kind: 'recovered', escalationId: ESCALATION })
    expect(run.claims).toHaveLength(1)
    expect(run.narrated.some((line) => line.startsWith('claiming the resolution failed'))).toBe(true)
  })

  test('a resolution another claimant recorded before the claim ends the wait as consumed', async () => {
    const run = await watchLimit(await detailOf('claude', NOW + 1000), {
      onSleep: (scene) => {
        scene.resolution = {
          decision: 'resume',
          authenticatedBy: 'principal-1',
          authenticatedFrom: '430-1'
        } as ResolutionRecord
      }
    })
    expect(run.result).toEqual({ kind: 'consumed' })
    expect(run.claims).toEqual([])
  })
})

// --- a leg after the ruling watch records its resume, whatever run it starts -----------

describe('the leg after the ruling watch records one resume in the paused round', () => {
  const PAUSED_ROUND = 2

  /**
   * A watch over a held pause that a ruling (or a usage-limit reset) ends at once. `detail` makes the pause a usage
   * limit when it is one; the claim records the resume resolution the way the store does.
   */
  const watchOf = (detail?: string, onClaim: () => void = () => {}): RulingWatch => {
    const held: PauseState = {
      task: TASK,
      round: PAUSED_ROUND,
      head: 'abc',
      branch: 'task/issue-7',
      prNumber: 410,
      reason: 'escalation',
      pausedAt: '2026-01-01T00:00:00.000Z',
      agent: 'claude',
      escalationId: 'esc-leg',
      ...(detail === undefined ? {} : { detail })
    }
    let resolution: ResolutionRecord | null = null
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      fetchRulingKind: () => 'continue' as const,
      fenceCancelledEffects: () => [],
      readPauseState: () => held,
      readEscalationRecord: () => ({ rulingOrdinal: 0 }) as EscalationRecord,
      readResolution: () => resolution,
      resolveEscalation: (_task, escalationId, _pr, decision, by, from) => {
        onClaim()
        resolution = {
          version: 1,
          kind: 'resolution',
          task: TASK,
          escalationId,
          decision,
          authenticatedBy: by,
          authenticatedFrom: from,
          consumedAt: '2026-01-01T00:00:00.000Z'
        } as ResolutionRecord
        return { escalation: {} as EscalationRecord, resolution, epoch: 1 }
      },
      fetchPrState: () => 'OPEN',
      fetchNewestRulingOrdinal: () => 1,
      fetchNewestRulingAuthor: () => 'principal-1'
    }
    return { deps, pollMs: 1, sleep: async () => {}, now: () => 0 }
  }

  /** A run whose first leg halts, wired to the watch; the paused round is the counter's value until a leg seeds it. */
  function pausedRun(watch: RulingWatch, actions: Record<string, ProcessAction> = {}) {
    const control = createRunControl()
    let round = PAUSED_ROUND
    let gateRuns = 0
    const run = stubRun({
      control,
      lifecycle: { watch },
      actions: {
        'harness.run-gates': () => {
          gateRuns += 1
          return gateRuns === 1 ? haltThen(control, 'stop') : { exitCode: 0 }
        },
        ...actions
      }
    })
    run.options.taskInput = {
      branch: 'task/issue-7',
      reviewRound: () => round,
      seedRound: (n: number) => {
        round = n
      }
    } as unknown as TaskInput
    const resumes = () => run.events.filter((event) => event.event === 'resumed')
    return {
      run,
      resumes,
      setRound: (n: number) => {
        round = n
      }
    }
  }

  test('a ruling that finds the pull request in conflict starts a fresh run and still ends the pause once', async () => {
    const { run, resumes, setRound } = pausedRun(watchOf())
    let reads = 0
    run.options.heldPullRequestConflicts = async () => {
      // A fresh run seeds the next round before its leg begins.
      if (reads++ === 0) setRound(PAUSED_ROUND + 1)
      return true
    }
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(run.driverLog()).toContain('instead of resuming the checkpoint')
    expect(resumes()).toHaveLength(1)
    expect(resumes()[0]).toMatchObject({ by: 'principal', round: PAUSED_ROUND })
  })

  test('a ruling past an exhausted checkpoint starts a fresh run and still ends the pause once', async () => {
    let ruled = false
    const exhausting = {
      // The first leg spends its budget instead of halting; the ruling lets the fresh run's gates pass.
      'harness.run-gates': () => ({ exitCode: 0 }),
      'vinaya.assess-gate': async () => (ruled ? { exitCode: 0 } : { exitCode: 1, stdout: 'checks failed' })
    }
    const { run, resumes } = pausedRun(
      watchOf(undefined, () => {
        ruled = true
      }),
      exhausting
    )
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(run.driverLog()).toContain('the ruling continues past the round cap as a fresh run')
    expect(resumes()).toHaveLength(1)
    expect(resumes()[0]).toMatchObject({ by: 'principal', round: PAUSED_ROUND })
  })

  test('a ruling that resumes the checkpoint writes one resume, not two', async () => {
    const { run, resumes } = pausedRun(watchOf())
    run.options.heldPullRequestConflicts = async () => false
    expect((await runEngine(run.options)).exitCode).toBe(0)
    expect(run.driverLog()).toContain('resuming the run from its checkpoint')
    expect(resumes()).toHaveLength(1)
    expect(resumes()[0]).toMatchObject({ by: 'principal' })
  })

  test('a usage-limit recovery with no ruling is a resume by the driver', async () => {
    const { usageLimitPauseDetail } = await import('../loops/dev-review/driver/round-assess')
    const detail = usageLimitPauseDetail({ agent: 'claude', resetAtMs: 0, message: 'limit' } as never, 0)
    const { run, resumes } = pausedRun(watchOf(detail))
    run.options.heldPullRequestConflicts = async () => true
    expect((await runEngine(run.options)).exitCode).toBe(0)
    expect(run.driverLog()).toContain('resumes with no ruling')
    expect(resumes()).toHaveLength(1)
    expect(resumes()[0]).toMatchObject({ by: 'driver', round: PAUSED_ROUND })
  })

  test('a Developer turn of the fresh run writes span ids the first run never wrote', async () => {
    const world = createRunLifecycleWorld()
    const { run } = pausedRun(watchOf())
    run.options.turnRecorder = world.process()
    run.options.heldPullRequestConflicts = async () => true
    expect((await runEngine(run.options)).exitCode).toBe(0)
    const developers = world.spans().filter((span: { name: string }) => span.name === 'invoke_agent developer')
    expect(developers).toHaveLength(2)
    expect(new Set(developers.map((span: { spanId: string }) => span.spanId)).size).toBe(2)
  })
})

describe("the run start's seat models", () => {
  async function seatModelsFor(args: { model?: string }) {
    const repo = fixtureDir('lifecycle-models-')
    const runtimeDir = join(repo, 'runtime')
    mkdirSync(runtimeDir)
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], {
        cwd: repo,
        encoding: 'utf8'
      }).trim()
    git('init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'sample.ts'), 'export const value = 1\n')
    git('add', 'sample.ts')
    git('commit', '-q', '-m', 'base')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('worktree', 'add', '-q', '-b', 'task/issue-7', join(repo, '.worktrees', 'task/issue-7'))
    const objectives = [{ id: 'O1', text: 'Do the thing.' }]
    const input = await liveTaskInput(
      { task: 7, agent: 'claude', dryRun: false, ...args },
      repo,
      runtimeDir,
      'models',
      {
        fetchLabels: () => [],
        fetchTitle: () => 'A test task',
        policy: () => DEFAULT_REVIEW_POLICY,
        ...testSides({
          findOpenPrForBranch: () => ({ number: 70, branch: 'task/issue-7' }),
          fetchFrozenBrief: () => '# Frozen brief\n',
          resolveIssueObjectives: () => ({
            objectives,
            text: 'O1. Do the thing.',
            version: objectivesVersion(objectives),
            edit: null
          }),
          fetchNewestRulingOrdinal: () => 0,
          fetchSourceRevision: () => 'abc',
          fetchCiConclusion: () => 'green',
          fetchIssueRulingsAfterBrief: () => [],
          fetchRulings: () => [],
          prBody: () => 'Closes #7'
        })
      }
    )
    return input.loopState!.config.models
  }

  test('a seat whose model the runner does not know records none, never the agent name', async () => {
    expect(await seatModelsFor({})).toEqual({})
  })

  test('the developer seat records the model it was given', async () => {
    expect(await seatModelsFor({ model: 'claude-sonnet-5-5' })).toEqual({ developer: 'claude-sonnet-5-5' })
  })
})

describe('the ruling watch resumes infrastructure and stale-driver pauses within one durable budget', () => {
  const AUTO_TASK = 61
  const AUTO_PR = 610
  const ESCALATION = 'esc-auto'

  const held = (reason: 'infrastructure' | 'stale_driver' | 'escalation', spent: number): PauseState => ({
    task: AUTO_TASK,
    round: 2,
    head: 'abc',
    branch: `task/issue-${AUTO_TASK}`,
    prNumber: AUTO_PR,
    reason,
    pausedAt: '2026-01-01T00:00:00.000Z',
    agent: 'codex',
    escalationId: ESCALATION,
    detail: 'a hiccup',
    infrastructureRetries: spent
  })

  async function watchAuto(pause: PauseState, budget: number | null, inputRecovery = false) {
    const claims: Array<{ decision: string; by: string; from: string }> = []
    const narrated: string[] = []
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      fetchRulingKind: () => 'continue' as const,
      fenceCancelledEffects: () => [],
      readPauseState: () => pause,
      readEscalationRecord: () => ({ rulingOrdinal: 0 }) as EscalationRecord,
      readResolution: () => null,
      infrastructureRetries: () => budget,
      resolveEscalation: (_task, _id, _pr, decision, by, from) => {
        claims.push({ decision, by, from })
        return { escalation: {} as EscalationRecord, resolution: {} as ResolutionRecord, epoch: 1 }
      },
      fetchPrState: () => 'OPEN',
      fetchNewestRulingOrdinal: () => 0,
      fetchNewestIssueRulingOrdinal: () => 0
    }
    const stop = new AbortController()
    let polls = 0
    const watch: RulingWatch = {
      deps,
      pollMs: 1,
      sleep: async () => {
        if (++polls > 3) stop.abort()
      },
      ...(inputRecovery ? { inputRecovery: true } : {})
    }
    const result = await watchForRuling(fixtureDir('auto-wait-'), AUTO_TASK, watch, stop.signal, (line) =>
      narrated.push(line)
    )
    return { result, claims, narrated }
  }

  for (const reason of ['infrastructure', 'stale_driver'] as const)
    test(`a ${reason} pause with budget left resumes as the driver's own, through the fourth spent retry`, async () => {
      for (let spent = 1; spent < MAX_INFRASTRUCTURE_RETRIES; spent++) {
        const run = await watchAuto(held(reason, spent), spent)
        expect(run.result).toEqual({ kind: 'recovered', escalationId: ESCALATION })
        expect(run.claims).toEqual([{ decision: 'resume', by: 'driver-self', from: `${AUTO_PR}-infrastructure-retry` }])
      }
    })

  test('the fifth spent retry claims nothing, reports the spent cap and waits for a ruling', async () => {
    const run = await watchAuto(held('infrastructure', MAX_INFRASTRUCTURE_RETRIES), MAX_INFRASTRUCTURE_RETRIES)
    expect(run.result).toEqual({ kind: 'stopped' })
    expect(run.claims).toEqual([])
    expect(run.narrated.some((line) => line.includes('retries are spent'))).toBe(true)
  })

  test('the pause record alone can spend the cap when the control store reads lower', async () => {
    const run = await watchAuto(held('stale_driver', MAX_INFRASTRUCTURE_RETRIES), 0)
    expect(run.claims).toEqual([])
  })

  test('an unreadable budget is a refusal and claims nothing', async () => {
    const run = await watchAuto(held('infrastructure', 0), null)
    expect(run.result.kind).toBe('refused')
    expect(run.claims).toEqual([])
  })

  test('a pause that asks for a decision is never resumed by the watch', async () => {
    const run = await watchAuto(held('escalation', 0), 0)
    expect(run.claims).toEqual([])
  })

  const inputPauses = ['objectives_changed', 'brief_superseded', 'ruling_posted', 'policy_changed'] as const
  for (const reason of inputPauses) {
    test(`a ${reason} pause resumes once as driver-self in flow v2, with no ruling and no author or act check`, async () => {
      const run = await watchAuto({ ...held('escalation', 1), reason }, 1, true)
      expect(run.result).toEqual({ kind: 'recovered', escalationId: ESCALATION })
      expect(run.claims).toEqual([{ decision: 'resume', by: 'driver-self', from: `${AUTO_PR}-input-change` }])
      expect(run.narrated.some((line) => line.includes('automatic input recovery'))).toBe(true)
    })

    test(`a ${reason} pause outside flow v2 still waits for a ruling`, async () => {
      const run = await watchAuto({ ...held('escalation', 1), reason }, 1)
      expect(run.claims).toEqual([])
    })
  }

  test('input recovery shares the task cap: the fifth spent recovery waits for a ruling', async () => {
    const run = await watchAuto(
      { ...held('escalation', MAX_INFRASTRUCTURE_RETRIES), reason: 'objectives_changed' },
      MAX_INFRASTRUCTURE_RETRIES,
      true
    )
    expect(run.claims).toEqual([])
    expect(run.narrated.some((line) => line.includes('retries are spent'))).toBe(true)
  })
})

describe('the ruling watch and a code host that cannot be reached', () => {
  const TASK = 67
  const PR = 670
  const ESCALATION = 'esc-offline'
  const HOUR = 3_600_000
  const POLL = 600_000
  const START = Date.parse('2026-12-27T08:00:00.000Z')

  const offline = (caller: string) =>
    new Error(
      `${caller}: could not read: Command failed: gh api\nerror connecting to api.github.com\ncheck your internet connection or https://githubstatus.com`
    )

  /**
   * A watch over an infrastructure pause on a test's own clock, each sleep advancing it. `issueRead` and `prRead`
   * answer the two forge reads by their number; `onPoll` runs on each sleep.
   */
  async function watchOffline(scene: {
    prNumber: number | null
    issueRead?: (n: number) => Error | null
    prRead?: (n: number) => Error | null
    onPoll?: (poll: number, stop: AbortController, cancel: () => void) => void
  }) {
    const pause: PauseState = {
      task: TASK,
      round: 1,
      head: 'abc',
      branch: `task/issue-${TASK}`,
      prNumber: scene.prNumber,
      reason: 'infrastructure',
      pausedAt: '2026-12-27T07:59:00.000Z',
      agent: 'claude',
      escalationId: ESCALATION,
      detail: 'a hiccup',
      infrastructureRetries: 2
    }
    const claims: Array<{ by: string; from: string; issueReads: number; prReads: number }> = []
    const narrated: string[] = []
    let issueReads = 0
    let prReads = 0
    let resolution: ResolutionRecord | null = null
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      fetchRulingKind: () => 'continue' as const,
      fenceCancelledEffects: () => [],
      readPauseState: () => pause,
      readEscalationRecord: () => ({ rulingOrdinal: 0 }) as EscalationRecord,
      readResolution: () => resolution,
      infrastructureRetries: () => 2,
      resolveEscalation: (_task, _id, _pr, _decision, by, from) => {
        claims.push({ by, from, issueReads, prReads })
        return { escalation: {} as EscalationRecord, resolution: {} as ResolutionRecord, epoch: 1 }
      },
      fetchNewestIssueRulingOrdinal: () => {
        issueReads += 1
        const failure = scene.issueRead?.(issueReads) ?? null
        if (failure) throw failure
        return 0
      },
      fetchPrState: () => {
        prReads += 1
        const failure = scene.prRead?.(prReads) ?? null
        if (failure) throw failure
        return 'OPEN'
      }
    }
    const stop = new AbortController()
    let clock = START
    let polls = 0
    const watch: RulingWatch = {
      deps,
      pollMs: POLL,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
        polls += 1
        scene.onPoll?.(polls, stop, () => {
          resolution = { decision: 'cancel' } as ResolutionRecord
        })
        if (polls > 100) stop.abort()
      }
    }
    const result = await watchForRuling(fixtureDir('offline-wait-'), TASK, watch, stop.signal, (line) =>
      narrated.push(line)
    )
    const lines = () => narrated.filter((line) => line.startsWith('the code host'))
    return { result, claims, narrated, lines, issueReads, prReads }
  }

  /** Fails the first thirty reads: five hours of polls, many more than there are retries. */
  const thirtyTimes = (caller: string) => (n: number) => (n <= 30 ? offline(caller) : null)

  describe('the watch resumes only when the code host answers', () => {
    test('a pause with no pull request is not resumed until the Issue read reaches the host', async () => {
      const run = await watchOffline({ prNumber: null, issueRead: thirtyTimes('issue') })
      expect(run.result).toEqual({ kind: 'recovered', escalationId: ESCALATION })
      expect(run.claims).toEqual([
        { by: 'driver-self', from: `issue-${TASK}-infrastructure-retry`, issueReads: 31, prReads: 0 }
      ])
      expect(run.narrated.filter((line) => line.startsWith('automatic retry'))).toEqual([
        'automatic retry 2 of 5: resuming the infrastructure pause with no ruling'
      ])
    })

    test('a pause with a pull request is not resumed until its state reaches the host, and reads no Issue', async () => {
      const run = await watchOffline({ prNumber: PR, prRead: thirtyTimes('pr') })
      expect(run.claims).toEqual([
        { by: 'driver-self', from: `${PR}-infrastructure-retry`, issueReads: 0, prReads: 31 }
      ])
    })

    for (const prNumber of [null, PR])
      test(`the log holds the start, one line per hour and the answer, none per poll (pull request ${prNumber})`, async () => {
        const run = await watchOffline({ prNumber, issueRead: thirtyTimes('issue'), prRead: thirtyTimes('pr') })
        expect(run.lines()).toHaveLength(6)
        expect(run.lines()[0]).toContain('waiting since 2026-12-27T08:10:00.000Z')
        expect(run.lines()[0]).toContain('the run goes on by itself')
        expect(run.lines()[0]).toEndWith('Last reason: error connecting to api.github.com')
        expect(run.lines()[4]).toStartWith('the code host still cannot be reached (waiting since 2026-12-27T08:10')
        expect(run.lines()[5]).toStartWith('the code host answers again')
        expect(run.narrated.filter((line) => line.startsWith('a forge read failed'))).toEqual([])
      })

    for (const prNumber of [null, PR])
      test(`a read stopped at its time limit neither ends nor restarts the wait (pull request ${prNumber})`, async () => {
        const stopped = new Error('could not read: gh pr view gave no answer within 60000 ms and was stopped')
        const read = (n: number) => (n > 30 ? null : n % 2 === 0 ? stopped : offline('read'))
        const run = await watchOffline({ prNumber, issueRead: read, prRead: read })
        expect(run.claims).toHaveLength(1)
        expect(prNumber === null ? run.claims[0]!.issueReads : run.claims[0]!.prReads).toBe(31)
        expect(run.lines()).toHaveLength(6)
        for (const line of run.lines()) expect(line).toContain('waiting since 2026-12-27T08:10:00.000Z')
        expect(run.lines().filter((line) => line.startsWith('the code host answers again'))).toHaveLength(1)
        expect(run.narrated.filter((line) => line.startsWith('a forge read failed'))).toEqual([])
      })

    test('a read that fails for another reason does not hold a pause with no pull request back', async () => {
      const run = await watchOffline({ prNumber: null, issueRead: () => new Error('gh: Bad credentials (HTTP 401)') })
      expect(run.claims).toEqual([expect.objectContaining({ issueReads: 1 })])
      expect(run.lines()).toEqual([])
    })

    test('a pause with a pull request never reads the Issue', async () => {
      const run = await watchOffline({ prNumber: PR, issueRead: () => offline('issue') })
      expect(run.claims).toEqual([expect.objectContaining({ issueReads: 0, prReads: 1 })])
    })
  })

  describe('a cancel ends the wait for the code host', () => {
    for (const prNumber of [null, PR])
      for (const mode of ['cancel', 'stop signal'] as const)
        test(`a ${mode} ends the watch's wait with nothing claimed (pull request ${prNumber})`, async () => {
          const run = await watchOffline({
            prNumber,
            issueRead: () => offline('issue'),
            prRead: () => offline('pr'),
            onPoll: (poll, stop, cancel) => {
              if (poll !== 20) return
              if (mode === 'cancel') cancel()
              else stop.abort()
            }
          })
          expect(run.result).toEqual({ kind: mode === 'cancel' ? 'cancelled' : 'stopped' })
          expect(run.claims).toEqual([])
          expect(prNumber === null ? run.issueReads : run.prReads).toBe(19)
        })
  })
})

describe('the self-hosted Engine source checkout', () => {
  test('an unrelated commit prepares only a verified detached checkout', () => {
    const remote = fixtureDir('engine-source-')
    const checkout = fixtureDir('engine-checkout-')
    const control = fixtureDir('engine-control-')
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
    const commit = () =>
      git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'fixture')
    git(remote, 'init', '-b', 'stable')
    writeFileSync(join(remote, 'README.md'), 'original')
    git(remote, 'add', '.')
    commit()
    git(checkout, 'clone', remote, '.')
    const loaded = cleanEngineRevision(checkout)
    const realIndex = readFileSync(join(checkout, '.git', 'index'))
    const realHead = readFileSync(join(checkout, '.git', 'HEAD'))
    expect(prepareDetachedEngineSource(control, remote, loaded)).toBeNull()
    expect(currentEngineSource(remote)).toBe(loaded)
    writeFileSync(join(remote, 'README.md'), 'updated')
    git(remote, 'add', '.')
    commit()
    git(checkout, 'config', `url.${join(remote, 'wrong')}.insteadOf`, remote)
    const current = git(remote, 'rev-parse', 'HEAD')
    expect(currentEngineSource(remote)).toBe(current)
    const replacement = prepareDetachedEngineSource(control, remote, loaded)
    if (!replacement) throw new Error('expected a detached source checkout')
    try {
      expect(replacement.revision).toBe(current)
      expect(cleanEngineRevision(replacement.root)).toBe(current)
      expect(git(replacement.root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
      expect(readFileSync(join(replacement.root, 'README.md'), 'utf8')).toBe('updated')
      expect(readFileSync(join(checkout, '.git', 'index'))).toEqual(realIndex)
      expect(readFileSync(join(checkout, '.git', 'HEAD'))).toEqual(realHead)
      expect(git(checkout, 'rev-parse', 'refs/heads/stable')).toBe(loaded)
      expect(readFileSync(join(checkout, 'README.md'), 'utf8')).toBe('original')
    } finally {
      replacement.dispose()
    }
    expect(existsSync(replacement.root)).toBe(false)
  })
})

describe('the self-hosted Engine source checkout clean-read', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  const fixture = () => {
    const root = fixtureDir('engine-clean-read-')
    git(root, 'init', '-b', 'stable')
    writeFileSync(join(root, 'README.md'), 'original')
    writeFileSync(join(root, 'hidden.txt'), 'tracked')
    git(root, 'add', '.')
    git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'fixture')
    return root
  }

  test('a file listed only in the info exclude list leaves the source checkout clean', () => {
    const root = fixture()
    mkdirSync(join(root, '.git', 'info'), { recursive: true })
    writeFileSync(join(root, '.git', 'info', 'exclude'), 'local-only.txt\n')
    writeFileSync(join(root, 'local-only.txt'), 'x')
    expect(git(root, 'status', '--porcelain')).toBe('')
    expect(cleanEngineRevision(root)).toBe(git(root, 'rev-parse', 'HEAD'))
  })

  test('a checkout with no exclude list file still reads clean', () => {
    const root = fixture()
    rmSync(join(root, '.git', 'info', 'exclude'), { force: true })
    expect(cleanEngineRevision(root)).toBe(git(root, 'rev-parse', 'HEAD'))
  })

  test('an untracked file the exclude list does not name still refuses', () => {
    const root = fixture()
    mkdirSync(join(root, '.git', 'info'), { recursive: true })
    writeFileSync(join(root, '.git', 'info', 'exclude'), 'local-only.txt\n')
    writeFileSync(join(root, 'other.txt'), 'x')
    expect(() => cleanEngineRevision(root)).toThrow('the Engine source checkout is dirty')
  })

  test('a modified tracked file still refuses', () => {
    const root = fixture()
    writeFileSync(join(root, 'README.md'), 'changed')
    expect(() => cleanEngineRevision(root)).toThrow('the Engine source checkout is dirty')
  })

  test('a tracked file hidden from the index still refuses', () => {
    const root = fixture()
    git(root, 'update-index', '--assume-unchanged', 'hidden.txt')
    expect(() => cleanEngineRevision(root)).toThrow('the Engine source checkout index hides tracked files')
  })
})

describe('the supervisor restarts a crashed Engine child from its checkpoint', () => {
  const fake = (options: {
    exits: Array<{ code: number | null; signal: string | null } | 'launch-fails'>
    budget?: number | null
    cancelled?: () => boolean
    foreign?: LockHolder | null
    recordFails?: boolean
    held?: () => boolean
  }) => {
    const calls: string[] = []
    let budget = options.budget ?? 0
    let next = 0
    const exits = [...options.exits]
    const deps: SuperviseDeps = {
      spawnChild: () => {
        const exit = exits.shift()
        calls.push('spawn')
        if (exit === undefined) throw new Error('no more children')
        if (exit === 'launch-fails') throw new Error('spawn EAGAIN')
        const pid = 1000 + next++
        return { pid, exited: Promise.resolve(exit) }
      },
      readBudget: () => (options.budget === null ? null : budget),
      recordRestart: () => {
        calls.push('record')
        if (options.recordFails) throw new Error('disk full')
        budget += 1
        return budget
      },
      liveDriver: () => options.foreign ?? null,
      fenceChild: (pid) => calls.push(`fence:${pid}`),
      cancelled: options.cancelled ?? (() => false),
      ...(options.held ? { heldPause: options.held } : {}),
      narrate: (line) => calls.push(`say:${line}`),
      reportStop: (outcome) => calls.push(`report:${outcome}`),
      recordRecovery: ({ attempt }) => calls.push(`recovery:${attempt}`)
    }
    return { deps, calls, budget: () => budget }
  }

  test('a killed child is fenced, the restart is spent before the launch, and the fresh child finishes', async () => {
    const run = fake({
      exits: [
        { code: null, signal: 'SIGKILL' },
        { code: 0, signal: null }
      ]
    })
    const result = await superviseEngine(run.deps)
    expect(result).toEqual({ outcome: 'finished', exitCode: 0, restarts: 1 })
    const order = run.calls.filter((call) => !call.startsWith('say:'))
    expect(order).toEqual(['spawn', 'fence:1000', 'record', 'recovery:1', 'spawn', 'fence:1001'])
  })

  test('a SIGTERM that stops a child holding a pause ends supervision with no launch, charge or claim', async () => {
    for (const exit of [
      { code: null, signal: 'SIGTERM' },
      { code: 143, signal: null }
    ]) {
      const run = fake({ exits: [exit], held: () => true })
      expect(await superviseEngine(run.deps)).toEqual({ outcome: 'cancelled', exitCode: 143, restarts: 0 })
      expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
      expect(run.calls).not.toContain('record')
      expect(run.budget()).toBe(0)
    }
  })

  test('a signal that stops a child that is not restarted is reported, held pause or published watch', async () => {
    for (const path of ['held pause', 'published watch'] as const) {
      const run = fake({ exits: [{ code: 143, signal: null }], held: () => path === 'held pause' })
      let reported = 0
      run.deps.watchingPublished = () => path === 'published watch'
      run.deps.childStoppedBySignal = () => {
        reported += 1
      }
      expect(await superviseEngine(run.deps)).toEqual({ outcome: 'cancelled', exitCode: 143, restarts: 0 })
      expect(reported).toBe(1)
    }
  })

  test('a SIGKILL of a child holding a pause is still a crash: one restart is spent', async () => {
    const run = fake({
      exits: [
        { code: null, signal: 'SIGKILL' },
        { code: 2, signal: null }
      ],
      held: () => true
    })
    expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: 2, restarts: 1 })
    expect(run.budget()).toBe(1)
  })

  test('a SIGTERM with no held pause, or with an unreadable pause check, is a crash that spends one restart', async () => {
    for (const held of [
      () => false,
      () => {
        throw new Error('unreadable')
      }
    ]) {
      const run = fake({
        exits: [
          { code: null, signal: 'SIGTERM' },
          { code: 0, signal: null }
        ],
        held
      })
      expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: 0, restarts: 1 })
      expect(run.budget()).toBe(1)
    }
  })

  test('a child that ends on its own terms is never replaced', async () => {
    for (const code of [0, 1, 2]) {
      const run = fake({ exits: [{ code, signal: null }] })
      expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: code, restarts: 0 })
      expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
    }
  })

  test('a startup rate limit waits and retries the same launch after an initial start, crash, or source replacement', async () => {
    const limited = { code: ENGINE_STARTUP_RATE_LIMIT_EXIT, signal: null }
    for (const previous of [null, { code: null, signal: 'SIGKILL' }, { code: ENGINE_REPLACE_EXIT, signal: null }]) {
      const run = fake({
        exits: [...(previous === null ? [] : [previous]), limited, { code: 0, signal: null }]
      })
      const launches: boolean[] = []
      const spawn = run.deps.spawnChild
      run.deps.spawnChild = (retryingStartup) => {
        launches.push(retryingStartup)
        return spawn(retryingStartup)
      }
      const prepares: boolean[] = []
      run.deps.prepareChild = (replacing) => {
        prepares.push(replacing)
        return replacing
      }
      const start = Date.parse('2026-12-16T12:00:00Z')
      let now = start
      run.deps.startupRateLimit = {
        readReset: () => start / 1000 + 10,
        signal: new AbortController().signal,
        now: () => now,
        sleep: async (ms) => {
          run.calls.push(`sleep:${ms}`)
          now += ms
        }
      }
      const restarts = previous?.signal === 'SIGKILL' ? 1 : 0
      expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: 0, restarts })
      expect(run.budget()).toBe(restarts)
      expect(launches).toEqual(previous === null ? [false, true] : [false, false, true])
      expect(prepares.at(-1)).toBe(previous?.code === ENGINE_REPLACE_EXIT)
      expect(run.calls.filter((call) => call.startsWith('say:GitHub rate limit'))).toEqual([
        'say:GitHub rate limit at Engine startup: waiting until 2026-12-16T12:00:15.000Z before restarting'
      ])
      const slept = run.calls.indexOf('sleep:15000')
      expect(slept).toBeGreaterThan(0)
      expect(run.calls[slept + 1]).toBe('spawn')
    }
  })

  test('a failed reset read waits the fixed fallback even when the crash budget is spent', async () => {
    const run = fake({
      budget: MAX_INFRASTRUCTURE_RETRIES,
      exits: [
        { code: ENGINE_STARTUP_RATE_LIMIT_EXIT, signal: null },
        { code: 0, signal: null }
      ]
    })
    let now = Date.parse('2026-12-16T12:00:00Z')
    run.deps.startupRateLimit = {
      readReset: () => {
        throw new Error('reset read failed')
      },
      signal: new AbortController().signal,
      now: () => now,
      sleep: async (ms) => {
        now += ms
      }
    }
    expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: 0, restarts: 0 })
    expect(run.calls).toContain(
      'say:GitHub rate limit at Engine startup: waiting until 2026-12-16T12:05:00.000Z before restarting'
    )
    expect(now).toBe(Date.parse('2026-12-16T12:05:00Z'))
    expect(run.calls).not.toContain('record')
  })

  test('a task cancel or shutdown during the startup rate-limit wait prevents another launch', async () => {
    for (const shutdown of [false, true]) {
      let cancelled = false
      const signal = new AbortController()
      const run = fake({
        exits: [{ code: ENGINE_STARTUP_RATE_LIMIT_EXIT, signal: null }],
        cancelled: () => cancelled
      })
      run.deps.startupRateLimit = {
        readReset: () => null,
        signal: signal.signal,
        sleep: async (ms, stop) => {
          const waiting = abortableSleep(shutdown ? ms : 0, stop)
          if (shutdown) signal.abort()
          else cancelled = true
          await waiting
        }
      }
      expect(await superviseEngine(run.deps)).toEqual({ outcome: 'cancelled', exitCode: 130, restarts: 0 })
      expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
      expect(run.calls).not.toContain('record')
    }
  })

  test('a failed source replacement and a cancel both leave the accepted retry uncharged', async () => {
    for (const cancelled of [true, false]) {
      const run = fake({
        exits: [{ code: ENGINE_REPLACE_EXIT, signal: null }, 'launch-fails'],
        cancelled: () => cancelled
      })
      run.deps.prepareChild = (replacing) => {
        run.calls.push(`prepare:${replacing}`)
        return replacing
      }
      const result = await superviseEngine(run.deps)
      expect(result).toMatchObject({ outcome: cancelled ? 'cancelled' : 'refresh_failed', restarts: 0 })
      expect(run.budget()).toBe(0)
      expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(cancelled ? 1 : 2)
      expect(run.calls.includes('prepare:true')).toBe(!cancelled)
    }
  })

  test('five crashes spend the budget and the next one reports the spent cap', async () => {
    const crash = { code: null, signal: 'SIGSEGV' }
    const run = fake({ exits: Array(8).fill(crash) })
    const result = await superviseEngine(run.deps)
    expect(result).toMatchObject({ outcome: 'spent', exitCode: 1, restarts: MAX_INFRASTRUCTURE_RETRIES })
    expect(run.budget()).toBe(MAX_INFRASTRUCTURE_RETRIES)
    expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(MAX_INFRASTRUCTURE_RETRIES + 1)
    expect(run.calls).toContain('report:spent')
  })

  test('a restart counts once even when its launch fails, and the failure uses the same budget', async () => {
    const run = fake({ exits: [{ code: 137, signal: null }, 'launch-fails', { code: 0, signal: null }] })
    const result = await superviseEngine(run.deps)
    expect(result).toEqual({ outcome: 'finished', exitCode: 0, restarts: 2 })
    expect(run.budget()).toBe(2)
  })

  test('a cancel ends recovery with no restart', async () => {
    const run = fake({ exits: [{ code: null, signal: 'SIGTERM' }], cancelled: () => true })
    expect(await superviseEngine(run.deps)).toMatchObject({ outcome: 'cancelled', restarts: 0 })
    expect(run.calls).not.toContain('record')
  })

  test('an unreadable budget refuses to restart', async () => {
    const run = fake({ exits: [{ code: null, signal: 'SIGKILL' }], budget: null })
    expect(await superviseEngine(run.deps)).toMatchObject({ outcome: 'budget_unreadable', restarts: 0 })
    expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
  })

  test('a restart that cannot be recorded durably is never launched', async () => {
    const run = fake({ exits: [{ code: null, signal: 'SIGKILL' }], recordFails: true })
    expect(await superviseEngine(run.deps)).toMatchObject({ outcome: 'budget_unreadable' })
    expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
  })

  test('another live driver on the task is never raced', async () => {
    const run = fake({
      exits: [{ code: null, signal: 'SIGKILL' }],
      foreign: { pid: 4242, startedAt: '2026-01-01T00:00:00.000Z' }
    })
    expect(await superviseEngine(run.deps)).toMatchObject({ outcome: 'foreign_driver' })
    expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
  })

  test('the restart record is durable, shared with the pause count, and an unreadable one is refused', () => {
    const root = fixtureDir('restart-record-')
    expect(readEngineRestarts(root, 71)).toBe(0)
    expect(recordEngineRestart(root, 71)).toBe(1)
    expect(recordEngineRestart(root, 71, 3)).toBe(4)
    expect(readEngineRestarts(root, 71)).toBe(4)
    writeFileSync(runPath(root, 71, { area: 'control', file: 'engine-restarts.json' }), '{not json')
    expect(readEngineRestarts(root, 71)).toBeNull()
    expect(() => recordEngineRestart(root, 71)).toThrow()
    expect(childCrashed({ code: null, signal: 'SIGKILL' })).toBe(true)
    expect(childCrashed({ code: 2, signal: null })).toBe(false)
  })

  describe('while the remote cannot be reached', () => {
    const gitFailure = (stderr: string): Error => Object.assign(new Error(`Command failed: git\n${stderr}`), { stderr })
    const unreachable = gitFailure(
      "fatal: unable to access 'https://example.test/r.git/': SSL certificate problem: self-signed"
    )

    test('a failed name lookup, a refused connection, a certificate failure and a timed-out tip read are unreachable', () => {
      for (const cause of [
        'Could not resolve host: example.test',
        'Failed to connect to example.test port 443 after 10 ms: Connection refused',
        'SSL certificate problem: unable to get local issuer certificate'
      ])
        expect(isRemoteUnreachable(gitFailure(`fatal: unable to access 'https://example.test/r.git/': ${cause}`))).toBe(
          true
        )
      for (const args of [['ls-remote'], ['-c', 'x=y', 'fetch']]) {
        const timedOut = markRemoteTimeout(
          Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }),
          args
        )
        expect(isRemoteUnreachable(timedOut)).toBe(true)
      }
    })

    test('an access refusal, a missing repository, a dirty checkout and a timed-out local git command are not', () => {
      for (const failure of [
        gitFailure("fatal: unable to access 'https://example.test/r.git/': The requested URL returned error: 403"),
        gitFailure("remote: Repository not found.\nfatal: repository 'https://example.test/r.git/' not found"),
        gitFailure("fatal: Authentication failed for 'https://example.test/r.git/'"),
        new Error('the Engine source checkout is dirty: "a.ts"'),
        markRemoteTimeout(Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }), ['status'])
      ])
        expect(isRemoteUnreachable(failure)).toBe(false)
      expect(isRemoteUnreachable('text')).toBe(false)
    })

    const replacing = () => {
      const run = fake({
        exits: [
          { code: ENGINE_REPLACE_EXIT, signal: null },
          { code: 0, signal: null }
        ]
      })
      const slept: number[] = []
      run.deps.sourceWait = {
        sleep: async (ms) => {
          slept.push(ms)
        }
      }
      return { run, slept }
    }

    test('waits 30 seconds per try, then starts the next child with no restart spent', async () => {
      const { run, slept } = replacing()
      let reads = 0
      run.deps.prepareChild = async (replace, waitForRemote) => {
        if (!replace) return false
        await waitForRemote(() => {
          if (++reads <= 12) throw unreachable
          return null
        })
        return true
      }
      expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: 0, restarts: 0 })
      expect(slept).toEqual(Array(12).fill(SOURCE_RETRY_WAIT_MS))
      expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(2)
      expect(run.calls).not.toContain('record')
      expect(run.calls.filter((call) => call.startsWith('say:the code host'))).toHaveLength(2)
    })

    describe('the restart waits for the code host with no limit', () => {
      const HOUR = 3_600_000
      const START = Date.parse('2026-12-27T08:00:00.000Z')
      const sshFailure = (line: string) =>
        gitFailure(`${line}\r\nfatal: Could not read from remote repository.\n\nPlease make sure you have access`)

      /** A restart on a test's own clock: each sleep advances it by the wait, or by `step`; `read` sees the clock. */
      const onClock = (read: (clock: number) => Error | null, step?: (ms: number) => number) => {
        const { run, slept } = replacing()
        let clock = START
        run.deps.sourceWait = {
          now: () => clock,
          sleep: async (ms) => {
            slept.push(ms)
            clock += step?.(ms) ?? ms
          }
        }
        run.deps.prepareChild = async (replace, waitForRemote) => {
          if (replace)
            await waitForRemote(() => {
              const failure = read(clock)
              if (failure) throw failure
              return null
            })
          return replace
        }
        const lines = () =>
          run.calls.filter((call) => call.startsWith('say:the code host')).map((call) => call.slice('say:'.length))
        return { run, slept, lines }
      }
      const awayFor = (ms: number) => (clock: number) => (clock < START + ms ? unreachable : null)

      test('a host away for five hours is waited for, and the run then goes on with no restart spent', async () => {
        const { run, slept } = onClock(awayFor(5 * HOUR))
        expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: 0, restarts: 0 })
        expect(slept).toHaveLength((5 * HOUR) / SOURCE_RETRY_WAIT_MS)
        expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(2)
        expect(run.calls).not.toContain('record')
      })

      test('one line at the start, one after each full hour and one when the host answers', async () => {
        const { run, lines } = onClock(awayFor(5 * HOUR))
        await superviseEngine(run.deps)
        const since = 'waiting since 2026-12-27T08:00:00.000Z'
        const reason = "fatal: unable to access 'https://example.test/r.git/': SSL certificate problem: self-signed"
        expect(lines()).toEqual([
          `the code host cannot be reached (${since}); the run goes on by itself once it answers. Last reason: ${reason}`,
          ...Array(4).fill(
            `the code host still cannot be reached (${since}); the run goes on by itself once it answers. Last reason: ${reason}`
          ),
          'the code host answers again (waiting since 2026-12-27T08:00:00.000Z); the run goes on'
        ])
      })

      test('a jump of five hours in the clock gives one line', async () => {
        let reads = 0
        const { run, lines } = onClock(
          () => (++reads <= 3 ? unreachable : null),
          (ms) => (reads === 1 ? 5 * HOUR : ms)
        )
        await superviseEngine(run.deps)
        expect(lines()).toHaveLength(3)
        expect(lines()[1]).toStartWith('the code host still cannot be reached')
      })

      test('a host that cannot be resolved or connected to over SSH is waited for', async () => {
        for (const line of [
          'ssh: Could not resolve hostname github.com: nodename nor servname provided, or not known',
          'ssh: connect to host github.com port 22: Network is unreachable',
          'ssh: connect to host github.com port 22: Operation timed out'
        ]) {
          let reads = 0
          const { run, slept, lines } = onClock(() => (++reads <= 2 ? sshFailure(line) : null))
          expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: 0, restarts: 0 })
          expect(slept).toHaveLength(2)
          expect(lines()[0]).toEndWith(`Last reason: ${line}`)
        }
      })

      for (const [name, refusal, reason] of [
        [
          'a refused access over HTTPS',
          gitFailure("fatal: unable to access 'https://example.test/r.git/': The requested URL returned error: 403"),
          'The requested URL returned error: 403'
        ],
        [
          'a refused SSH key',
          sshFailure('git@github.com: Permission denied (publickey).'),
          'Permission denied (publickey)'
        ]
      ] as const)
        test(`${name} during the wait stops the run at once with that reason`, async () => {
          let reads = 0
          const { run, slept } = onClock(() => (++reads <= 3 ? unreachable : refusal))
          expect(await superviseEngine(run.deps)).toMatchObject({ outcome: 'refresh_failed', exitCode: 2 })
          expect(slept).toHaveLength(3)
          expect(run.calls.some((call) => call.includes('Engine source refresh failed') && call.includes(reason))).toBe(
            true
          )
          expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
        })
    })

    describe('a cancel ends the wait for the code host', () => {
      for (const mode of ['cancel', 'stop signal'] as const)
        test(`a ${mode} after hours of the restart's wait starts nothing`, async () => {
          let cancelled = false
          const stop = new AbortController()
          const run = fake({ exits: [{ code: ENGINE_REPLACE_EXIT, signal: null }], cancelled: () => cancelled })
          let sleeps = 0
          run.deps.sourceWait = {
            signal: stop.signal,
            sleep: async () => {
              if (++sleeps < 200) return
              if (mode === 'cancel') cancelled = true
              else stop.abort()
            }
          }
          run.deps.prepareChild = async (replace, waitForRemote) => {
            if (replace)
              await waitForRemote(() => {
                throw unreachable
              })
            return replace
          }
          expect(await superviseEngine(run.deps)).toEqual({ outcome: 'cancelled', exitCode: 130, restarts: 0 })
          expect(sleeps).toBe(200)
          expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
          expect(run.calls).not.toContain('record')
        })
    })

    test('any other failure stops at once, with no wait', async () => {
      const { run, slept } = replacing()
      run.deps.prepareChild = async (replace, waitForRemote) => {
        if (replace)
          await waitForRemote(() => {
            throw gitFailure(
              "fatal: unable to access 'https://example.test/r.git/': The requested URL returned error: 403"
            )
          })
        return replace
      }
      expect(await superviseEngine(run.deps)).toMatchObject({ outcome: 'refresh_failed', exitCode: 2 })
      expect(slept).toEqual([])
    })

    test('a task cancel or a stop signal during the wait ends as cancelled, with no launch', async () => {
      for (const mode of ['cancel', 'signal'] as const) {
        let cancelled = false
        const stop = new AbortController()
        const run = fake({ exits: [{ code: ENGINE_REPLACE_EXIT, signal: null }], cancelled: () => cancelled })
        run.deps.sourceWait = {
          signal: stop.signal,
          sleep: async () => {
            if (mode === 'cancel') cancelled = true
            else stop.abort()
          }
        }
        run.deps.prepareChild = async (replace, waitForRemote) => {
          if (replace)
            await waitForRemote(() => {
              throw unreachable
            })
          return replace
        }
        expect(await superviseEngine(run.deps)).toEqual({ outcome: 'cancelled', exitCode: 130, restarts: 0 })
        expect(run.calls.filter((call) => call === 'spawn')).toHaveLength(1)
        expect(run.calls).not.toContain('record')
      }
    })
  })

  describe('a source copy whose tip moves during the read', () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.test']

    // A local remote one commit ahead of the loaded revision, and an environment whose `git` passes every call to the
    // real one, then runs `move` in the remote after each of the first `moves` fetches.
    const movingRemote = (moves: number, move?: (loaded: string) => string) => {
      const remote = fixtureDir('engine-moving-remote-')
      const control = fixtureDir('engine-moving-control-')
      const bin = fixtureDir('engine-moving-git-')
      const count = join(bin, 'fetches')
      git(remote, 'init', '-b', 'stable')
      const commit = (content: string) => {
        writeFileSync(join(remote, 'README.md'), content)
        git(remote, 'add', '.')
        git(remote, ...identity, 'commit', '-m', content)
        return git(remote, 'rev-parse', 'HEAD')
      }
      const loaded = commit('loaded')
      commit('updated')
      writeFileSync(count, '')
      const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
      const onFetch = move?.(loaded) ?? `${identity.join(' ')} commit --allow-empty -m moved`
      writeFileSync(
        join(bin, 'git'),
        `#!/bin/sh
"${realGit}" "$@" || exit $?
for arg in "$@"; do
  if [ "$arg" = fetch ]; then
    echo >> "${count}"
    if [ "$(wc -l < "${count}")" -le ${moves} ]; then "${realGit}" -C "${remote}" ${onFetch} >/dev/null || exit 1; fi
  fi
done
`,
        { mode: 0o755 }
      )
      return {
        remote,
        control,
        loaded,
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
        tip: () => git(remote, 'rev-parse', 'HEAD'),
        fetches: () => readFileSync(count, 'utf8').split('\n').length - 1
      }
    }

    test('one move gives a clean checkout of the new commit and leaves one folder', () => {
      const moving = movingRemote(1)
      const first = moving.tip()
      const copy = prepareDetachedEngineSource(moving.control, moving.remote, moving.loaded, moving.env)
      if (!copy) throw new Error('expected a detached source checkout')
      try {
        expect(moving.tip()).not.toBe(first)
        expect(copy.revision).toBe(moving.tip())
        expect(cleanEngineRevision(copy.root)).toBe(moving.tip())
        expect(moving.fetches()).toBe(2)
        expect(dirname(copy.root)).toBe(moving.control)
      } finally {
        copy.dispose()
      }
      // `rmdirSync` removes only an empty folder, so the disposed copy was the one folder left.
      rmdirSync(moving.control)
    })

    test('a move on each of five reads throws the changed-branch error and leaves no folder', () => {
      const moving = movingRemote(100)
      expect(() => prepareDetachedEngineSource(moving.control, moving.remote, moving.loaded, moving.env)).toThrow(
        'the trusted default branch changed during the source read'
      )
      expect(moving.fetches()).toBe(5)
      rmdirSync(moving.control)
    })

    test('a move back to the loaded revision gives no copy and leaves no folder', () => {
      const moving = movingRemote(1, (loaded) => `reset --hard ${loaded}`)
      expect(prepareDetachedEngineSource(moving.control, moving.remote, moving.loaded, moving.env)).toBeNull()
      expect(moving.fetches()).toBe(1)
      rmdirSync(moving.control)
    })

    test('a supervisor that meets one move starts its next child on the new commit and spends no restart', async () => {
      const moving = movingRemote(1)
      const run = fake({
        exits: [
          { code: ENGINE_REPLACE_EXIT, signal: null },
          { code: 0, signal: null }
        ]
      })
      let revision = moving.loaded
      const started: string[] = []
      const spawnChild = run.deps.spawnChild
      run.deps.spawnChild = (retryingStartup) => {
        started.push(revision)
        return spawnChild(retryingStartup)
      }
      run.deps.prepareChild = async (replace, waitForRemote) => {
        if (!replace) return false
        const copy = await waitForRemote(() =>
          prepareDetachedEngineSource(moving.control, moving.remote, moving.loaded, moving.env)
        )
        revision = copy?.revision ?? moving.loaded
        copy?.dispose()
        return true
      }
      expect(await superviseEngine(run.deps)).toEqual({ outcome: 'finished', exitCode: 0, restarts: 0 })
      expect(started).toEqual([moving.loaded, moving.tip()])
      expect(run.calls).not.toContain('record')
    })
  })
})

describe('the ruling watch writes the escalation record a pause raised during an outage lacks', () => {
  const LATE_TASK = 61
  const LATE_PR = 610
  const PAUSED_AT = '2026-12-22T10:00:00.000Z'
  const NATURAL = `${LATE_TASK}-2-abc`

  for (const agent of ['claude', 'codex'] as const) {
    interface Scene {
      /** What each forge read of the rulings answers, in turn; the last answer repeats. */
      around: Array<{ atPause: number; newest: number } | Error>
      /** Failures the writer throws before it writes. */
      writeFails: number
      /** The resolution an earlier pause at the same head left under the natural id. */
      earlier: ResolutionRecord | null
      withWriter: boolean
    }

    async function watchLate(change: Partial<Scene> = {}, abortAfterPolls = 12) {
      const scene: Scene = {
        around: [{ atPause: 1, newest: 2 }],
        writeFails: 0,
        earlier: null,
        withWriter: true,
        ...change
      }
      let held: PauseState = {
        task: LATE_TASK,
        round: 2,
        head: 'abc',
        branch: `task/issue-${LATE_TASK}`,
        prNumber: LATE_PR,
        boundAt: '2026-12-22T10:05:00.000Z',
        reason: 'escalation',
        pausedAt: PAUSED_AT,
        agent,
        detail: 'the Developer asks for a ruling',
        acceptedResult: {
          status: 'needs_ruling',
          task: LATE_TASK,
          round: 2,
          head: 'abc',
          question: 'q',
          decisions: ['stop_task'],
          summary: 's'
        }
      }
      const reads: string[] = []
      const writes: Array<{ ordinal: number; brief: string | null }> = []
      const claims: Array<{ id: string; pr: number | null; from: string }> = []
      let around = 0
      const deps: ResumeDeps = {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        infrastructureRetries: () => 0,
        readPauseState: () => held,
        readEscalationRecord: (_t, id) => {
          reads.push(`record:${id}`)
          return null
        },
        readResolution: (_t, id) => {
          reads.push(`resolution:${id}`)
          return id === NATURAL ? scene.earlier : null
        },
        resolveEscalation: (_t, id, pr, _d, _by, from) => {
          claims.push({ id, pr, from })
          return { escalation: {} as EscalationRecord, resolution: {} as ResolutionRecord, epoch: 1 }
        },
        fetchPrState: () => 'OPEN',
        fetchNewestRulingOrdinal: () => {
          reads.push('ordinal')
          return 0
        },
        fetchNewestIssueRulingOrdinal: () => {
          reads.push('ordinal')
          return 0
        },
        fetchNewestRulingAuthor: () => 'principal-1',
        fetchNewestIssueRulingAuthor: () => 'principal-1',
        fetchRulingOrdinalsAround: () => {
          const next = scene.around[Math.min(around++, scene.around.length - 1)]!
          if (next instanceof Error) throw next
          return next
        }
      }
      const late: LateEscalation = {
        versions: () => ({ briefHash: 'brief-now', objectivesVersion: 'objectives-now', policyDigest: 'policy-now' }),
        write: (current, versions, ordinal) => {
          if (scene.writeFails > 0) {
            scene.writeFails -= 1
            throw new Error('the control store is busy')
          }
          writes.push({ ordinal, brief: versions.briefHash })
          held = {
            ...current,
            escalationId: `${NATURAL}-2`,
            ...(current.acceptedResult
              ? { acceptedResult: { ...current.acceptedResult, escalationId: `${NATURAL}-2` } }
              : {})
          }
          return held
        }
      }
      const stop = new AbortController()
      let polls = 0
      const watch: RulingWatch = {
        deps,
        ...(scene.withWriter ? { lateEscalation: late } : {}),
        pollMs: 1,
        now: () => Date.now(),
        sleep: async (ms) => {
          if (ms === 1 && ++polls > abortAfterPolls) stop.abort()
        }
      }
      const narrated: string[] = []
      const result = await watchForRuling(fixtureDir('late-record-'), LATE_TASK, watch, stop.signal, (line) =>
        narrated.push(line)
      )
      return { result, reads, writes, claims, held: () => held, narrated }
    }

    test(`${agent}: a pause without a record gets one when the host answers, and a ruling posted before that read resumes it`, async () => {
      const run = await watchLate()
      expect(run.result).toEqual({ kind: 'ruled', escalationId: `${NATURAL}-2` })
      // Versions as they read now; the ordinal of the rulings at or before the pause.
      expect(run.writes).toEqual([{ ordinal: 1, brief: 'brief-now' }])
      expect(run.held().escalationId).toBe(`${NATURAL}-2`)
      expect(run.held().acceptedResult?.escalationId).toBe(`${NATURAL}-2`)
      // A pull request bound since stays bound: the ruling is read from, and claimed on, the task Issue.
      expect(run.held().boundAt).toBeDefined()
      expect(run.claims).toEqual([{ id: `${NATURAL}-2`, pr: null, from: `issue-${LATE_TASK}-2` }])
    })

    test(`${agent}: a ruling created at or before the pause does not resume it, also beside an earlier pause's resolution at the same head`, async () => {
      const earlier = { decision: 'resume', authenticatedBy: 'principal', authenticatedFrom: '1-1' } as ResolutionRecord
      const run = await watchLate({ around: [{ atPause: 2, newest: 2 }], earlier })
      expect(run.result).toEqual({ kind: 'stopped' })
      expect(run.writes).toHaveLength(1)
      expect(run.claims).toEqual([])
      // Nothing was read under the natural id before the record existed.
      const before = run.reads.slice(
        0,
        run.reads.findIndex((line) => line.endsWith(`${NATURAL}-2`))
      )
      expect(before.filter((line) => line.endsWith(NATURAL))).toEqual([])
    })

    test(`${agent}: a failed read or write is tried again at the next poll and never ends the watch`, async () => {
      const run = await watchLate({
        around: [new Error('gh: Service Unavailable (HTTP 503)'), { atPause: 1, newest: 2 }],
        writeFails: 1
      })
      expect(run.result).toEqual({ kind: 'ruled', escalationId: `${NATURAL}-2` })
      expect(run.writes).toHaveLength(1)
      expect(run.narrated.some((line) => line.includes('Service Unavailable'))).toBe(true)
      expect(run.narrated.some((line) => line.includes('the control store is busy'))).toBe(true)
    })

    test(`${agent}: a watch given no writer behaves as it always did`, async () => {
      const run = await watchLate({ withWriter: false })
      expect(run.writes).toEqual([])
      expect(run.held().escalationId).toBeUndefined()
      expect(run.reads).toContain(`resolution:${NATURAL}`)
    })
  }
})

describe('startup reset of a refused GraphQL budget', () => {
  const RESET = 1_800_000_000
  const answer = (remaining: number, reset: number): string =>
    `HTTP/2.0 200 OK\nX-Ratelimit-Remaining: ${remaining}\nX-Ratelimit-Reset: ${reset}\n\n{}`

  /** A stand-in `gh`: its GraphQL answers in turn, the last repeated; its REST budget still has calls left. */
  function standIn(answers: string[], before = ''): { gh: string; asked: () => number } {
    const dir = mkdtempSync(join(tmpdir(), 'startup-reset-gh-'))
    answers.forEach((text, index) => {
      writeFileSync(join(dir, `answer-${index + 1}`), text)
    })
    const gh = join(dir, 'gh')
    writeFileSync(
      gh,
      `#!/bin/sh
if [ "$2" = rate_limit ]; then echo '{"resources":{"core":{"remaining":10,"reset":${RESET}}}}'; exit 0; fi
${before}
echo q >> '${dir}/asked'
n=$(grep -c q '${dir}/asked')
[ "$n" -gt ${answers.length} ] && n=${answers.length}
cat '${dir}'/answer-$n
exit 1
`,
      { mode: 0o755 }
    )
    return { gh, asked: () => readFileSync(join(dir, 'asked'), 'utf8').trim().split('\n').length }
  }

  test('an answer with requests left is not used, and the next with none gives the reset', async () => {
    const { gh, asked } = standIn([answer(4000, RESET + 60), answer(0, RESET)])
    expect(await readStartupRateLimitReset(new AbortController().signal, gh)).toBe(RESET)
    expect(asked()).toBe(2)
  })

  test('answers that all have requests left give no reset, after four questions', async () => {
    const { gh, asked } = standIn([answer(4000, RESET)])
    expect(await readStartupRateLimitReset(new AbortController().signal, gh)).toBeNull()
    expect(asked()).toBe(4)
  })

  test('its signal stops it', async () => {
    const { gh } = standIn([answer(0, RESET)], 'exec sleep 30')
    const stop = new AbortController()
    const read = readStartupRateLimitReset(stop.signal, gh)
    setTimeout(() => stop.abort(), 100)
    await expect(read).rejects.toThrow()
  })
})

describe('the ruling watch waits for the sign-in', () => {
  const TASK = 44
  const PR = 440
  const PAUSED_AT = '2026-12-26T12:00:00.000Z'

  const heldFor = (agent: 'claude' | 'codex'): PauseState => ({
    task: TASK,
    round: 1,
    head: 'abc',
    branch: `task/issue-${TASK}`,
    prNumber: PR,
    reason: 'infrastructure',
    detail: signInPauseDetail(agent),
    pausedAt: PAUSED_AT,
    agent,
    escalationId: 'esc-sign-in',
    infrastructureRetries: MAX_INFRASTRUCTURE_RETRIES
  })

  interface Scene {
    resolution: ResolutionRecord | null
    ordinal: number
    prState: 'OPEN' | 'MERGED' | 'CLOSED'
    runsOn: 'claude' | 'codex'
    signedIn: (agent: 'claude' | 'codex', pausedAt: string) => boolean
    onSleep: (scene: Scene) => void
  }

  async function watchSignIn(change: Partial<Scene> = {}) {
    const scene: Scene = {
      resolution: null,
      ordinal: 0,
      prState: 'OPEN',
      runsOn: 'claude',
      signedIn: () => false,
      onSleep: () => {},
      ...change
    }
    const claims: Array<{ by: string; from: string }> = []
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      fetchRulingKind: () => 'continue' as const,
      fenceCancelledEffects: () => [],
      infrastructureRetries: () => MAX_INFRASTRUCTURE_RETRIES,
      readPauseState: () => ({ ...heldFor('claude'), agent: scene.runsOn }),
      readEscalationRecord: () => ({ rulingOrdinal: 0 }) as EscalationRecord,
      readResolution: () => scene.resolution,
      resolveEscalation: (_task, _id, _pr, decision, by, from) => {
        claims.push({ by, from })
        return { escalation: {} as EscalationRecord, resolution: { decision } as ResolutionRecord, epoch: 1 }
      },
      fetchPrState: () => scene.prState,
      fetchNewestRulingOrdinal: () => scene.ordinal,
      fetchNewestRulingAuthor: () => 'principal'
    }
    const stop = new AbortController()
    let polls = 0
    const watch: RulingWatch = {
      deps,
      pollMs: 1,
      signedInAgain: (agent, pausedAt) => scene.signedIn(agent, pausedAt),
      sleep: async () => {
        scene.onSleep(scene)
        if (++polls > 20) stop.abort()
      }
    }
    const result = await watchForRuling(fixtureDir('sign-in-wait-'), TASK, watch, stop.signal)
    return { result, claims, polls }
  }

  const oldLogin: SignInAgainSources = {
    env: {},
    home: '/nowhere',
    platform: 'linux',
    run: () => ({ status: 0, stdout: '' }),
    modifiedMs: () => Date.parse(PAUSED_AT) - 60_000
  }

  test('a status of signed in with an old login keeps waiting and claims nothing', async () => {
    const run = await watchSignIn({ signedIn: (agent, at) => signedInAgain(agent, at, oldLogin) })
    expect(run.result).toEqual({ kind: 'stopped' })
    expect(run.claims).toEqual([])
    expect(run.polls).toBeGreaterThan(20)
  })

  test('five retries already spent do not stop the resume after the sign-in', async () => {
    let checks = 0
    const run = await watchSignIn({ signedIn: () => ++checks > 3 })
    expect(run.result).toEqual({ kind: 'recovered', escalationId: 'esc-sign-in' })
    expect(run.claims).toEqual([{ by: 'driver-self', from: `${PR}-sign-in` }])
    expect(run.polls).toBe(3)
  })

  test('a cancel ends the wait', async () => {
    const run = await watchSignIn({
      onSleep: (scene) => {
        scene.resolution = { decision: 'cancel' } as ResolutionRecord
      }
    })
    expect(run.result).toEqual({ kind: 'cancelled' })
    expect(run.claims).toEqual([])
  })

  test('a ruling ends the wait', async () => {
    const run = await watchSignIn({ ordinal: 0, onSleep: (scene) => (scene.ordinal = 1) })
    expect(run.result).toEqual({ kind: 'ruled', escalationId: 'esc-sign-in' })
    expect(run.claims).toEqual([{ by: 'principal', from: `${PR}-1` }])
  })

  test.each(['MERGED', 'CLOSED'] as const)('a %s pull request ends the wait', async (prState) => {
    const run = await watchSignIn({ prState, signedIn: () => true })
    expect(run.result).toEqual({ kind: 'ended', state: prState === 'MERGED' ? 'merged' : 'closed', pr: PR })
    expect(run.claims).toEqual([])
  })

  test('a switch to the other agent ends the wait with no sign-in', async () => {
    const run = await watchSignIn({ onSleep: (scene) => (scene.runsOn = 'codex') })
    expect(run.result).toEqual({ kind: 'recovered', escalationId: 'esc-sign-in' })
    expect(run.claims).toEqual([{ by: 'driver-self', from: `${PR}-sign-in` }])
  })
})

// --- a waiting run asks again ---------------------------------------------------------------

const MINUTE = 60_000
const HOUR = 60 * MINUTE

interface AskScene {
  held: PauseState
  resolution: ResolutionRecord | null
  ordinal: number
  prState: 'OPEN' | 'MERGED' | 'CLOSED' | Error
  signedIn: boolean
  /** Runs after each sleep, with the minutes now waited since the pause; may move the clock further. */
  onSleep: (scene: AskScene, minutes: number, jump: (ms: number) => void) => void
}

const ASK_TASK = 46
const ASK_PR = 460
const ASK_START = Date.parse('2026-12-27T08:00:00.000Z')

const askPause = (detail: string | undefined, change: Partial<PauseState> = {}): PauseState => ({
  task: ASK_TASK,
  round: 1,
  head: 'abc',
  branch: `task/issue-${ASK_TASK}`,
  prNumber: ASK_PR,
  reason: 'infrastructure',
  pausedAt: new Date(ASK_START).toISOString(),
  agent: 'claude',
  escalationId: 'esc-ask',
  ...(detail === undefined ? {} : { detail }),
  ...change
})

const limitDetail = async (resetAfterMs: number | null): Promise<string> => {
  const { usageLimitPauseDetail } = await import('../loops/dev-review/driver/round-assess')
  const resetAtMs = resetAfterMs === null ? null : ASK_START + resetAfterMs
  return usageLimitPauseDetail({ agent: 'claude', resetAtMs, message: 'limit' } as never, ASK_START, { engine: true })
}

/**
 * Watches one held pause on the test's own clock until the watch ends by itself or `forMs` passed since the pause,
 * and keeps the minute of the pause at which each repeated question was asked.
 */
async function watchAsking(
  held: PauseState,
  change: Partial<Omit<AskScene, 'held'>> = {},
  options: {
    forMs?: number
    startsAfterMs?: number
    deps?: Partial<ResumeDeps>
    lateEscalation?: (scene: AskScene) => LateEscalation
  } = {}
) {
  const scene: AskScene = {
    held,
    resolution: null,
    ordinal: 0,
    prState: 'OPEN',
    signedIn: false,
    onSleep: () => {},
    ...change
  }
  let clock = ASK_START + (options.startsAfterMs ?? 0)
  const minutes = () => (clock - ASK_START) / MINUTE
  const asked: Array<{ minute: number; id: string }> = []
  const narrated: string[] = []
  const deps: ResumeDeps = {
    ...liveResumeDeps,
    fetchRulingKind: () => 'continue' as const,
    fenceCancelledEffects: () => [],
    askPersonAgain: (_task, id) => {
      asked.push({ minute: Math.floor(minutes()), id })
    },
    infrastructureRetries: () => MAX_INFRASTRUCTURE_RETRIES,
    readPauseState: () => scene.held,
    readEscalationRecord: () => ({ rulingOrdinal: 0 }) as EscalationRecord,
    readResolution: () => scene.resolution,
    resolveEscalation: (_task, _id, _pr, decision) => {
      scene.resolution = { decision } as ResolutionRecord
      return { escalation: {} as EscalationRecord, resolution: scene.resolution, epoch: 1 }
    },
    fetchPrState: () => {
      if (scene.prState instanceof Error) throw scene.prState
      return scene.prState
    },
    fetchNewestRulingOrdinal: () => scene.ordinal,
    fetchNewestIssueRulingOrdinal: () => scene.ordinal,
    fetchNewestRulingAuthor: () => 'principal-1',
    fetchNewestIssueRulingAuthor: () => 'principal-1',
    ...options.deps
  }
  const stop = new AbortController()
  const watch: RulingWatch = {
    deps,
    pollMs: 10 * MINUTE,
    now: () => clock,
    signedInAgain: () => scene.signedIn,
    ...(options.lateEscalation ? { lateEscalation: options.lateEscalation(scene) } : {}),
    sleep: async (ms) => {
      clock += ms
      scene.onSleep(scene, minutes(), (jumped) => {
        clock += jumped
      })
      if (clock - ASK_START > (options.forMs ?? 4 * HOUR + 5 * MINUTE)) stop.abort()
    }
  }
  const result = await watchForRuling(fixtureDir('ask-again-'), ASK_TASK, watch, stop.signal, (line) =>
    narrated.push(line)
  )
  return { result, asked, minutes: () => asked.map((one) => one.minute), narrated }
}

describe('a waiting run asks again every hour', () => {
  test('a usage limit that resets in three and a half hours asks three times', async () => {
    const run = await watchAsking(askPause(await limitDetail(3.5 * HOUR)))
    expect(run.result).toEqual({ kind: 'recovered', escalationId: 'esc-ask' })
    expect(run.minutes()).toEqual([60, 120, 180])
    expect(run.asked.every((one) => one.id === 'esc-ask')).toBe(true)
  })

  test('a usage limit with no reset asks at every full hour', async () => {
    const run = await watchAsking(askPause(await limitDetail(null)))
    expect(run.result).toEqual({ kind: 'stopped' })
    expect(run.minutes()).toEqual([60, 120, 180, 240])
  })

  test('a wait for a sign-in asks at every full hour', async () => {
    const run = await watchAsking(askPause(signInPauseDetail('claude')))
    expect(run.minutes()).toEqual([60, 120, 180, 240])
  })

  test('a clock that jumps five hours gives one question', async () => {
    let jumped = false
    const run = await watchAsking(
      askPause(signInPauseDetail('claude')),
      {
        onSleep: (_scene, _minutes, jump) => {
          if (!jumped) jump(5 * HOUR)
          jumped = true
        }
      },
      { forMs: 5 * HOUR + 40 * MINUTE }
    )
    expect(run.minutes()).toEqual([310])
  })

  test('a watch started forty minutes into the wait asks first after twenty more', async () => {
    const run = await watchAsking(
      askPause(signInPauseDetail('claude')),
      {},
      { startsAfterMs: 40 * MINUTE, forMs: 100 * MINUTE }
    )
    expect(run.minutes()).toEqual([60])
    const later = await watchAsking(
      askPause(signInPauseDetail('claude')),
      {},
      { startsAfterMs: 100 * MINUTE, forMs: 170 * MINUTE }
    )
    expect(later.minutes()).toEqual([120])
  })

  test('a wait that ends at the full hour asks nothing at its end', async () => {
    const signIn = await watchAsking(askPause(signInPauseDetail('claude')), {
      onSleep: (scene, minutes) => {
        scene.signedIn = minutes >= 180
      }
    })
    expect(signIn.result).toEqual({ kind: 'recovered', escalationId: 'esc-ask' })
    expect(signIn.minutes()).toEqual([60, 120])
    // The wait adds five seconds of slack to the reset.
    const limit = await watchAsking(askPause(await limitDetail(3 * HOUR - 5_000)))
    expect(limit.result).toEqual({ kind: 'recovered', escalationId: 'esc-ask' })
    expect(limit.minutes()).toEqual([60, 120])
  })

  test('a wait for the code host and a pause for another reason ask nothing again', async () => {
    const unreached = Object.assign(new Error('gh failed'), { stderr: 'error connecting to api.github.com' })
    const host = await watchAsking(
      askPause(undefined),
      { prState: unreached },
      { deps: { infrastructureRetries: () => 0 } }
    )
    expect(host.narrated.some((line) => line.includes('cannot be reached'))).toBe(true)
    const other = await watchAsking(askPause('a person is asked', { reason: 'escalation' }))
    const switched = await watchAsking(askPause(await limitDetail(3 * HOUR), { agent: 'codex' }), {
      prState: unreached
    })
    expect([host.asked, other.asked, switched.asked]).toEqual([[], [], []])
  })

  test('a question that cannot be written leaves the wait and its result as they were', async () => {
    let tries = 0
    const run = await watchAsking(
      askPause(await limitDetail(3.5 * HOUR)),
      {},
      {
        deps: {
          askPersonAgain: () => {
            tries += 1
            throw new Error('the record could not be read')
          }
        }
      }
    )
    expect(run.result).toEqual({ kind: 'recovered', escalationId: 'esc-ask' })
    expect(tries).toBe(3)
    expect(run.narrated.filter((line) => line.includes('the record could not be read'))).toHaveLength(3)
  })

  test('a pause with no escalation id asks nothing until late.write has given it its own', async () => {
    const natural = `${ASK_TASK}-1-abc`
    let now = 0
    const run = await watchAsking(
      askPause(signInPauseDetail('claude'), { escalationId: undefined }),
      {
        onSleep: (_scene, minutes) => {
          now = minutes
        }
      },
      {
        forMs: 2 * HOUR + 30 * MINUTE,
        deps: {
          // An earlier pause at the same head left its record under the natural id.
          readEscalationRecord: (_task, id) => (id === natural ? ({ rulingOrdinal: 0 } as EscalationRecord) : null),
          fetchRulingOrdinalsAround: () => {
            if (now < 90) throw new Error('gh: Service Unavailable (HTTP 503)')
            return { atPause: 0, newest: 0 }
          }
        },
        lateEscalation: (scene) => ({
          versions: () => ({ briefHash: null, objectivesVersion: null, policyDigest: 'policy' }),
          write: (held) => {
            scene.held = { ...held, escalationId: `${natural}-2` }
            return scene.held
          }
        })
      }
    )
    expect(run.asked).toEqual([{ minute: 120, id: `${natural}-2` }])
  })
})

describe('a wait asks no more once it ends', () => {
  // Each end comes ninety minutes into the wait, and the clock then moves on by ten hours.
  const endingAt = (end: (scene: AskScene) => void): AskScene['onSleep'] => {
    let ended = false
    return (scene, minutes, jump) => {
      if (ended || minutes < 90) return
      ended = true
      end(scene)
      jump(10 * HOUR)
    }
  }
  // A sign-in wait under the end, with room on the test's clock for the jump.
  const watchEnd = (end: (scene: AskScene) => void) =>
    watchAsking(askPause(signInPauseDetail('claude')), { onSleep: endingAt(end) }, { forMs: 30 * HOUR })

  test('after a cancel', async () => {
    const run = await watchEnd((scene) => (scene.resolution = { decision: 'cancel' } as ResolutionRecord))
    expect(run.result).toEqual({ kind: 'cancelled' })
    expect(run.minutes()).toEqual([60])
  })

  test('after a ruling', async () => {
    const run = await watchEnd((scene) => (scene.ordinal = 1))
    expect(run.result).toEqual({ kind: 'ruled', escalationId: 'esc-ask' })
    expect(run.minutes()).toEqual([60])
  })

  test('after a merged pull request', async () => {
    const run = await watchEnd((scene) => (scene.prState = 'MERGED'))
    expect(run.result).toEqual({ kind: 'ended', state: 'merged', pr: ASK_PR })
    expect(run.minutes()).toEqual([60])
  })

  test('after the reset', async () => {
    const run = await watchAsking(askPause(await limitDetail(90 * MINUTE)))
    expect(run.result).toEqual({ kind: 'recovered', escalationId: 'esc-ask' })
    expect(run.minutes()).toEqual([60])
  })
})

describe('the live watch asks again', () => {
  test('a stored escalation gets a second question in the Log after a full hour', async () => {
    const harness = await import('./driver/dev-review-loop-harness')
    const support = await import('./driver/person-span-support')
    const { escalationIdFor, writePauseState } = await import('../loops/dev-review/driver/pause-resume')
    const world = harness.makeWorld()
    try {
      const detail = await limitDetail(null)
      const facts = support.escalationFactsFor(world, { reason: 'infrastructure', detail })
      const escalationId = escalationIdFor(facts.task, facts.round, facts.head)
      const start = Date.now()
      let clock = start
      const result = await harness.withWorldEnv(world, async () => {
        support.raiseInAnotherProcess(facts)
        writePauseState(world.runtimeDir, {
          task: facts.task,
          round: facts.round,
          head: facts.head,
          branch: facts.branch,
          prNumber: facts.pr,
          reason: 'infrastructure',
          pausedAt: new Date(start).toISOString(),
          agent: 'claude',
          escalationId,
          detail
        })
        const stop = new AbortController()
        const watched = await watchForRuling(
          world.runtimeDir,
          facts.task,
          {
            deps: {
              ...liveResumeDeps,
              fetchRulingKind: () => 'continue' as const,
              fenceCancelledEffects: () => [],
              fetchPrState: () => 'OPEN' as const,
              fetchNewestRulingOrdinal: () => 0,
              fetchNewestIssueRulingOrdinal: () => 0
            },
            pollMs: 10 * MINUTE,
            now: () => clock,
            sleep: async (ms) => {
              clock += ms
              if (clock - start > HOUR + 15 * MINUTE) stop.abort()
            }
          },
          stop.signal
        )
        await (await import('@harness/kernel/log/run-recorder')).runRecorder().drain()
        return watched
      })
      expect(result).toEqual({ kind: 'stopped' })
      expect(support.personRecordsOf(world).asked()).toHaveLength(2)
    } finally {
      harness.cleanupWorlds()
    }
  })
})

describe('which process merges a run while the batch over every plan is there', () => {
  const repo = { owner: 'acme', repo: 'widgets' }
  const issue = 41
  const PR = 9
  type Start = Awaited<ReturnType<BatchControllerDeps['startHandler']>>
  const startedAnswer = { ok: true, result: { started: true, startedAt: new Date().toISOString(), requestId: 'r' } }
  const claimedAnswer = { ok: true, result: { started: false, startedAt: new Date().toISOString(), requestId: 'r' } }
  const refusedAnswer = { ok: false, error: { kind: 'precondition', message: 'write gate refused' } }
  const planTask: PlanTask = {
    id: String(issue),
    issue,
    dependsOn: [],
    conflictsWith: [],
    plan: { tranche: 'a-plan', number: '1', unfinishedBatch: false }
  }

  /** The batch over every plan over one task, and the run of that task as its own process sees the batch's records. */
  function world() {
    const runtimeDir = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-every-plan-')))
    const run = { runtimeDir, repo, branch: 'task/a-plan/1', issue }
    recordBatch(runtimeDir, repo, { tranche: EVERY_PLAN_BATCH, agent: 'claude', capacity: 1 }, [])
    const state = { published: false, driverLive: false, claims: [] as { pid?: number }[] }
    const merges = { batch: [] as number[], run: [] as number[] }
    const starts = { count: 0, answer: async (): Promise<unknown> => startedAnswer }
    const scope = { batch: EVERY_PLAN_BATCH, repo }
    /** A new process of the batch over the records on disk. */
    const batch = () =>
      createBatchController(readBatchRecord(runtimeDir, scope)!, {
        runtimeDir,
        repo,
        readForge: async (_, tasks) =>
          new Map(
            tasks.map((task) => [
              task.id,
              state.published
                ? { pullRequest: 'open' as const, openPullRequest: PR, remoteBranch: true }
                : { pullRequest: 'none' as const, remoteBranch: false }
            ])
          ),
        readOutsideMerged: async () => false,
        readRun: () =>
          state.published || state.driverLive
            ? { recorded: true, driverLive: true, publishedRound: state.published ? 1 : null, pause: null }
            : { recorded: false, driverLive: false, publishedRound: null, pause: null },
        launchedProcessAlive: () => false,
        engineRunInFlight: () => false,
        startHandler: async () => {
          starts.count += 1
          return (await starts.answer()) as Start
        },
        merge: async (_, pr) => {
          merges.batch.push(pr)
          return { kind: 'waiting', reasons: ['a check is pending'] }
        },
        everyPlan: { plans: { read: async () => [planTask], setAside: () => false }, otherLoops: (t) => [...t] },
        readBatchStartClaims: () =>
          state.claims.map(({ pid }) => ({
            requestId: 'r',
            target: { tranche: 'a-plan', id: '1' },
            caller: 'batch:a-plan',
            startedAt: new Date(Date.now() + 1000).toISOString(),
            ...(pid === undefined ? {} : { pid })
          })) as unknown as ReturnType<NonNullable<BatchControllerDeps['readBatchStartClaims']>>,
        sleep: async () => {}
      })
    /** One poll of the run's watch of its published pull request, with its merge step as the run wires it. */
    const runPoll = async () => {
      let read = 0
      await watchPublishedPullRequest(
        PR,
        {
          fetchPrState: () => (read++ === 0 ? 'OPEN' : 'MERGED'),
          fetchMergeableState: () => 'MERGEABLE',
          mergeStep: async (pr) => {
            if (everyPlanBatchHoldsRun(run)) return null
            merges.run.push(pr)
            return { kind: 'waiting', reasons: ['a check is pending'] }
          },
          pollMs: 0,
          sleep: async () => {}
        },
        new AbortController().signal
      )
    }
    const publish = () => {
      state.published = true
    }
    const marked = () => readDispatchClaim(runtimeDir, scope, String(issue))?.startedAt !== undefined
    return {
      run,
      state,
      merges,
      starts,
      batch,
      runPoll,
      publish,
      marked,
      runtimeDir,
      done: () => rmSync(runtimeDir, { recursive: true, force: true })
    }
  }

  async function inWorld(body: (w: ReturnType<typeof world>) => Promise<void>): Promise<void> {
    const w = world()
    try {
      await body(w)
    } finally {
      w.done()
    }
  }

  test('every plan: the run settings are built before the answer, yet only the batch merges', () =>
    inWorld(async (w) => {
      let atSettings: boolean[] = []
      w.starts.answer = async () => {
        // The run builds its settings here: after the launch, before the batch has the answer.
        atSettings = [batchHoldsTask(w.run), w.marked()]
        return startedAnswer
      }
      await w.batch().tick()
      expect(atSettings).toEqual([false, false])
      expect(w.marked()).toBe(true)
      w.publish()
      await w.runPoll()
      await w.batch().tick()
      expect(w.merges).toEqual({ run: [], batch: [PR] })
    }))

  test('every plan: a batch ended during the launch wait with no process named leaves the merge to the run', () =>
    inWorld(async (w) => {
      // The batch never reads an answer: the start claim it left names no process.
      w.starts.answer = () => new Promise(() => {})
      void w.batch().tick()
      while (w.starts.count === 0) await new Promise((resolve) => setTimeout(resolve, 1))
      w.state.claims = [{}]
      w.publish()
      await w.runPoll()
      await w.batch().tick()
      await w.runPoll()
      expect(w.merges).toEqual({ run: [PR, PR], batch: [] })
    }))

  test('every plan: a run already watching stops making merge steps once the mark is there', () =>
    inWorld(async (w) => {
      let answer: (value: unknown) => void = () => {}
      w.starts.answer = () => new Promise((resolve) => (answer = resolve))
      const tick = w.batch().tick()
      while (w.starts.count === 0) await new Promise((resolve) => setTimeout(resolve, 1))
      await w.runPoll()
      expect(w.merges.run).toEqual([PR])
      answer(startedAnswer)
      await tick
      await w.runPoll()
      expect(w.merges.run).toEqual([PR])
    }))

  test('every plan: no mark is written while the pull request of an unanswered start is open', () =>
    inWorld(async (w) => {
      w.starts.answer = async () => {
        throw new Error('the call broke')
      }
      await w.batch().tick()
      w.state.claims = [{ pid: 4242 }]
      w.publish()
      await w.batch().tick()
      expect(w.marked()).toBe(false)
      await w.runPoll()
      expect(w.merges).toEqual({ run: [PR], batch: [] })
    }))

  test('every plan: a run the batch started is held by it, also while its process is gone', () =>
    inWorld(async (w) => {
      await w.batch().tick()
      // No batch process is there now: the records alone say who merges.
      w.publish()
      await w.runPoll()
      expect(w.merges.run).toEqual([])
      expect(everyPlanBatchHoldsRun(w.run)).toBe(true)
    }))

  test('every plan: a run started by hand is not held, whether the batch runs or not', () =>
    inWorld(async (w) => {
      expect(everyPlanBatchHoldsRun(w.run)).toBe(false)
      w.state.driverLive = true
      await w.batch().tick()
      w.publish()
      await w.batch().tick()
      await w.runPoll()
      expect(w.starts.count).toBe(0)
      expect(w.merges).toEqual({ run: [PR], batch: [] })
    }))

  for (const [name, answer] of [
    ['was refused for another reason than the label', async () => refusedAnswer],
    [
      'failed with nothing launched',
      async () => {
        throw new Error('nothing was launched')
      }
    ],
    ['answered already claimed', async () => claimedAnswer]
  ] as const) {
    test(`every plan: a run started by hand is not held after the batch's own start ${name}`, () =>
      inWorld(async (w) => {
        w.starts.answer = answer
        await w.batch().tick()
        expect(w.starts.count).toBe(1)
        w.publish()
        await w.batch().tick()
        await w.runPoll()
        expect(w.merges).toEqual({ run: [PR], batch: [] })
      }))
  }

  test('every plan: a start that names its process, with no answer read, is held after the next look', () =>
    inWorld(async (w) => {
      w.starts.answer = async () => {
        throw new Error('the answer was lost')
      }
      await w.batch().tick()
      expect(everyPlanBatchHoldsRun(w.run)).toBe(false)
      w.state.claims = [{ pid: 4242 }]
      w.state.driverLive = true
      await w.batch().tick()
      expect(everyPlanBatchHoldsRun(w.run)).toBe(true)
    }))

  test('every plan: a task whose plan has an unfinished batch is held by that batch only', () =>
    inWorld(async (w) => {
      await w.batch().tick()
      recordBatch(w.runtimeDir, repo, { tranche: 'a-plan', agent: 'claude', capacity: 1 }, [
        { id: '1', issue, dependsOn: [], conflictsWith: [] }
      ])
      w.publish()
      await w.batch().tick()
      expect(w.merges.batch).toEqual([])
      expect(batchHoldsTask(w.run)).toBe(true)
      expect(everyPlanBatchHoldsRun(w.run)).toBe(true)
      // A plan batch that does not list the task holds nothing, and this batch's mark counts for nothing.
      expect(everyPlanBatchHoldsRun({ ...w.run, branch: 'task/a-plan/2', issue: 99 })).toBe(false)
    }))

  test('every plan: without this batch every answer is as before', () =>
    inWorld(async (w) => {
      expect(everyPlanBatchHoldsRun(w.run)).toBe(false)
      expect(everyPlanBatchHoldsRun({ ...w.run, branch: 'task/issue-41' })).toBe(false)
      expect(batchHoldsTask(w.run)).toBe(false)
    }))
})

// --- a newer ruling's kind -------------------------------------------------------------------

describe('a waiting run reads the kind of a newer ruling', () => {
  const KIND_TASK = 47
  const KIND_PR = 470
  const EFFECT = '1-reviewer-verdict'

  /** A pause on a control store of its own, with one started effect, watched until the watch ends or ten polls. */
  async function watchNewerRuling(options: {
    pr: number | null
    kindOn: (read: number) => ReturnType<NonNullable<ResumeDeps['fetchRulingKind']>> | Error
    /** Another process records its cancel before the watch looks. */
    cancelledElsewhere?: boolean
    /** The recording call records its decision and then throws. */
    recordingThrows?: boolean
  }) {
    const root = fixtureDir('ruling-kind-')
    const store = defaultControlStoreDeps(() => join(root, 'store'))
    const owned = acquireOwnership(store, KIND_TASK, 'fixture')
    if (!owned.acquired) throw new Error('fixture: no epoch')
    writeEscalation(store, KIND_TASK, owned.epoch, {
      escalationId: 'esc-kind',
      round: 1,
      head: 'abc',
      branch: `task/issue-${KIND_TASK}`,
      pr: options.pr,
      runId: 'run-kind',
      pid: 1,
      host: 'test-host',
      agent: 'claude',
      reason: 'escalation',
      attemptedRecovery: 'none',
      requestedDecision: 'resume or cancel',
      recipient: 'principal',
      briefHash: null,
      objectivesVersion: null,
      rulingOrdinal: 0,
      policyDigest: 'digest',
      recordedAt: new Date(0).toISOString()
    })
    writeEffect(store, KIND_TASK, owned.epoch, EFFECT, {
      operation: 'pr-comment',
      target: `pr:${KIND_PR}`,
      inputVersion: 1,
      payloadDigest: 'digest',
      status: 'started',
      recordedAt: new Date().toISOString()
    })
    const held: PauseState = {
      task: KIND_TASK,
      round: 1,
      head: 'abc',
      branch: `task/issue-${KIND_TASK}`,
      prNumber: options.pr,
      reason: 'escalation',
      pausedAt: new Date().toISOString(),
      agent: 'claude',
      escalationId: 'esc-kind'
    }
    if (options.cancelledElsewhere)
      await resolveEscalation(KIND_TASK, 'esc-kind', options.pr, 'cancel', 'principal-1', `${options.pr}-1`, store)
    const claims: string[] = []
    const read: string[] = []
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      readPauseState: () => held,
      readEscalationRecord: (task, id) => readEscalationRecord(task, id, store),
      readResolution: (task, id) => readResolutionRecord(task, id, store),
      resolveEscalation: async (task, id, pr, decision, by, from) => {
        claims.push(decision)
        const resolved = await resolveEscalation(task, id, pr, decision, by, from, store)
        if (options.recordingThrows) throw new Error('the answer was lost')
        return resolved
      },
      fenceCancelledEffects: (task, epoch) => fenceCancelledEffects(task, epoch, store),
      fetchRulingKind: async (from) => {
        read.push(from)
        const kind = options.kindOn(read.length)
        if (kind instanceof Error) throw kind
        return kind
      },
      fetchPrState: () => 'OPEN',
      fetchNewestRulingOrdinal: () => 1,
      fetchNewestIssueRulingOrdinal: async () => 1,
      fetchNewestRulingAuthor: () => 'principal-1',
      fetchNewestIssueRulingAuthor: () => 'principal-1'
    }
    const stop = new AbortController()
    let sleeps = 0
    const result = await watchForRuling(
      root,
      KIND_TASK,
      {
        deps,
        pollMs: 1,
        sleep: async () => {
          sleeps += 1
          if (sleeps > 40) stop.abort()
        }
      },
      stop.signal
    )
    return {
      result,
      claims,
      read,
      decision: () => readResolutionRecord(KIND_TASK, 'esc-kind', store)?.decision ?? null,
      effect: () => readEffects(store, KIND_TASK).map((e) => (e.status === 'ok' ? e.value.status : e.status))
    }
  }

  const TARGETS = [
    ['a task Issue', null, `issue-${KIND_TASK}-1`],
    ['a pull request', KIND_PR, `${KIND_PR}-1`]
  ] as const

  for (const [name, pr, identity] of TARGETS) {
    for (const recordingThrows of [false, true]) {
      test(`a cancel on ${name} ends the watch as cancelled${recordingThrows ? ', also when the recording call threw' : ''}`, async () => {
        const run = await watchNewerRuling({ pr, kindOn: () => 'cancel', recordingThrows })
        expect(run.result).toEqual({ kind: 'cancelled', byRuling: true })
        expect(run.claims).toEqual(['cancel'])
        expect(run.read).toEqual([identity])
        expect(run.decision()).toBe('cancel')
        expect(run.effect()).toEqual(['uncertain'])
      })
    }
  }

  test('a cancel another process recorded is left for that process to fence', async () => {
    const run = await watchNewerRuling({ pr: KIND_PR, kindOn: () => 'cancel', cancelledElsewhere: true })
    expect(run.result).toEqual({ kind: 'cancelled' })
    expect(run.claims).toEqual([])
    expect(run.effect()).toEqual(['started'])
  })

  test.each(['continue', 'untyped'] as const)('a %s ruling still resumes the run', async (kind) => {
    const run = await watchNewerRuling({ pr: KIND_PR, kindOn: () => kind })
    expect(run.result).toEqual({ kind: 'ruled', escalationId: 'esc-kind' })
    expect(run.decision()).toBe('resume')
    expect(run.effect()).toEqual(['started'])
  })

  test.each([
    ['answers nothing', null],
    ['throws', new Error('gh: Service Unavailable')]
  ] as const)('a kind read that %s claims nothing until a later poll reads it', async (_name, unread) => {
    const run = await watchNewerRuling({ pr: KIND_PR, kindOn: (read) => (read < 3 ? unread : 'cancel') })
    expect(run.result).toEqual({ kind: 'cancelled', byRuling: true })
    expect(run.read).toHaveLength(3)
    expect(run.claims).toEqual(['cancel'])
  })
})

describe('a pause without a record keeps apart from the answer an earlier pause was given', () => {
  const OLD_TASK = 61
  const NATURAL = `${OLD_TASK}-2-abc`

  /** An earlier pause at the same head, answered, then a pause of now whose own record could not be written. */
  async function scene(spent: number, over: Partial<PauseState> = {}) {
    const root = fixtureDir('older-answer-')
    const store = defaultControlStoreDeps(() => root)
    const facts = {
      task: OLD_TASK,
      round: 2,
      head: 'abc',
      branch: `task/issue-${OLD_TASK}`,
      pr: null,
      runId: 'run-1',
      agent: 'claude',
      reason: 'infrastructure' as const,
      detail: 'an earlier hiccup',
      briefHash: 'brief',
      objectivesVersion: 'objectives',
      rulingOrdinal: 0,
      policyDigest: 'policy',
      retriedByItself: true
    }
    writeEscalationRecord(facts, store)
    await resolveEscalation(OLD_TASK, NATURAL, null, 'resume', 'principal', 'issue-61-1', store)
    const older = readResolutionRecord(OLD_TASK, NATURAL, store)
    await new Promise((done) => setTimeout(done, 5))
    const held: PauseState = {
      task: OLD_TASK,
      round: 2,
      head: 'abc',
      branch: facts.branch,
      prNumber: null,
      reason: 'infrastructure',
      detail: 'a hiccup of now',
      pausedAt: new Date().toISOString(),
      agent: 'claude',
      infrastructureRetries: spent,
      ...over
    }
    writePauseState(root, held)
    const claims: string[] = []
    const deps: ResumeDeps = {
      ...liveResumeDeps,
      fenceCancelledEffects: () => [],
      readEscalationRecord: (task, id) => readEscalationRecord(task, id, store),
      readResolution: (task, id) => readResolutionRecord(task, id, store),
      resolveEscalation: (task, id, pr, decision, by, from) => {
        claims.push(id)
        return resolveEscalation(task, id, pr, decision, by, from, store)
      },
      infrastructureRetries: () => spent,
      fetchPrState: () => 'OPEN',
      fetchNewestIssueRulingOrdinal: () => 0,
      fetchRulingOrdinalsAround: () => ({ atPause: 0, newest: 0 })
    }
    const narrated: string[] = []
    const watch = async (lateEscalation?: LateEscalation) => {
      const stop = new AbortController()
      let polls = 0
      return watchForRuling(
        root,
        OLD_TASK,
        {
          deps,
          ...(lateEscalation ? { lateEscalation } : {}),
          pollMs: 1,
          sleep: async () => {
            if (++polls > 4) stop.abort()
          }
        },
        stop.signal,
        (line) => narrated.push(line)
      )
    }
    return { root, store, held, older, claims, narrated, watch }
  }

  test('the run goes on by its automatic retry and the older answer is unchanged', async () => {
    const run = await scene(1)
    expect(await run.watch()).toEqual({ kind: 'recovered', escalationId: NATURAL })
    expect(run.claims).toEqual([])
    expect(readResolutionRecord(OLD_TASK, NATURAL, run.store)).toEqual(run.older)
  })

  test('with the retries spent it gets a record of its own and waits for a ruling', async () => {
    const run = await scene(MAX_INFRASTRUCTURE_RETRIES)
    const late = liveLateEscalation({
      runtimeDir: run.root,
      loopId: 'late-run',
      agent: 'claude',
      inputVersions: async () => ({
        briefHash: 'brief',
        objectivesVersion: 'objectives',
        rulingOrdinal: 0,
        policyDigest: 'policy'
      }),
      store: run.store
    })
    expect(await run.watch(late)).toEqual({ kind: 'stopped' })
    expect(run.narrated.some((line) => line.includes('retries are spent'))).toBe(true)
    expect(readPauseState(run.root, OLD_TASK)?.escalationId).toStartWith(`${NATURAL}-`)
    expect(run.claims).toEqual([])
    expect(readResolutionRecord(OLD_TASK, NATURAL, run.store)).toEqual(run.older)
  })

  test('an answer claimed after the pause began ends the run as another claimant', async () => {
    const run = await scene(1)
    writePauseState(run.root, { ...run.held, pausedAt: '2000-01-01T00:00:00.000Z' })
    expect(await run.watch()).toEqual({ kind: 'consumed' })
  })

  test('the older answer does not end a usage-limit wait either', async () => {
    const { usageLimitPauseDetail } = await import('../loops/dev-review/driver/round-assess')
    const limit = { agent: 'claude', resetAtMs: Date.now() - 60_000, message: 'limit' } as never
    const detail = usageLimitPauseDetail(limit, Date.now(), { engine: true })
    const run = await scene(1, { detail, prNumber: 70 })
    expect(await run.watch()).toEqual({ kind: 'recovered', escalationId: NATURAL })
    expect(run.claims).toEqual([])
    expect(readResolutionRecord(OLD_TASK, NATURAL, run.store)).toEqual(run.older)
  })

  test('a cancel still works: the pause moves onto a record of its own', async () => {
    const run = await scene(1)
    const moved = reraiseSpentEscalation(run.root, run.held, NATURAL, run.store)
    expect(moved).toStartWith(`${NATURAL}-`)
    await resolveEscalation(OLD_TASK, moved as string, null, 'cancel', 'principal', 'issue-61-1', run.store)
    expect(await run.watch()).toEqual({ kind: 'cancelled' })
    expect(readResolutionRecord(OLD_TASK, NATURAL, run.store)).toEqual(run.older)
  })
})
