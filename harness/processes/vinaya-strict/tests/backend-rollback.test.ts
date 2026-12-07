// Backend selection and rollback (evaluation program §6.20), the L2 evidence
// of cutover-gate:gate-13: the configured-runner switch, the typed
// cross-runner refusal and the terminate-and-restart procedure's order,
// reconciliation, refusals and kept rehearsal record.
import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acquireOwnership,
  type ControlStoreDeps,
  defaultControlStoreDeps,
  readEffect,
  writeEffect
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { taskToolError } from '@harness/kernel/tools/catalog/task-tools'
import { COMMANDS } from '../integration/commands.js'
import { parseFlags, rollbackFlagConflict } from '../../../../apps/cli/src/commands/task-run.js'
import {
  BackendRollbackRefusedError,
  type BackendRollbackDeps,
  endEngineRunThrough,
  readRollbackRehearsals,
  reconcileEffectOnForge,
  rollbackRehearsalPath,
  terminateAndRestart
} from '../loops/dev-review/run-control/backend-rollback.js'
/** The configuration a run reads its runner from. */
type VinayaConfig = NonNullable<ReturnType<NonNullable<RunTaskDeps['runnerConfig']>>>
import { writeDriverLock, writePauseState } from '../loops/dev-review/standalone/dev-review-loop/pause-resume.js'
import type { EffectIdentity } from '@harness/kernel/effects/effects.js'
import { CrossRunnerRefusedError, runTask, type RunTaskDeps } from '../loops/dev-review/run-control/task-run.js'
import {
  crossRunnerInFlightText,
  crossRunnerRefusal,
  engineRunDirectory,
  engineRunInFlight,
  crossRunnerRefusalReason,
  crossRunnerRefusalText,
  readTaskRunner,
  recordTaskRunner
} from '../loops/dev-review/run-control/task-run-engine.js'

const roots: string[] = []
const root = () => {
  const value = mkdtempSync(join(tmpdir(), 'backend-rollback-'))
  roots.push(value)
  return value
}
afterEach(() => {
  for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true })
})

const TASK = 42
/** A pid no process holds. */
const EXITED_PID = 2 ** 22 + 1

function fixtureDeps(overrides: Partial<RunTaskDeps> = {}): RunTaskDeps {
  return {
    prepareTask: async () => ({ issue: TASK }) as Awaited<ReturnType<RunTaskDeps['prepareTask']>>,
    prepareIssueTask: async () => ({ issue: TASK }) as Awaited<ReturnType<RunTaskDeps['prepareIssueTask']>>,
    assembleAndRenderBrief: async () => {
      throw new Error('unexpected render')
    },
    assembleAndRenderBriefForIssue: async () => {
      throw new Error('unexpected render')
    },
    developerBranchFor: () => `task/issue-${TASK}`,
    findOpenPrForBranch: () => null,
    isDriverAlive: () => false,
    hasPauseState: () => false,
    resolveModelForDispatch: () => undefined,
    devReviewLoop: async () => ({ task: TASK, prNumber: 7, finalDecision: { type: 'publish' } }),
    resolveRepo: async () => null,
    assignIssue: () => {},
    runnerConfig: () => ({ runner: 'standalone' }),
    ...overrides
  }
}

const identity = (round: number): EffectIdentity => ({
  operation: 'pr-comment',
  target: 'pr:7',
  inputVersion: round,
  payloadDigest: `digest-${round}`
})

/** The trace the Engine runner writes when a leg ends, naming how it ended. */
function writeTrace(runtimeDir: string, outcome: string) {
  const dir = engineRunDirectory(TASK, runtimeDir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'trace.json'), JSON.stringify({ outcome }))
}

/** Records an effect at `status`, as an interrupted or fenced write leaves it. */
function recordEffect(store: ControlStoreDeps, key: string, round: number, status: 'started' | 'uncertain') {
  const owned = acquireOwnership(store, TASK, 'fixture')
  if (!owned.acquired) throw new Error('fixture: no epoch')
  writeEffect(store, TASK, owned.epoch, key, { ...identity(round), status, recordedAt: new Date().toISOString() })
}

/** The procedure's deps over one runtime directory, the Engine run recorded and ended by a stand-in cancel. */
function rollbackWorld(overrides: Partial<BackendRollbackDeps> = {}) {
  const runtimeDir = root()
  const controlStore = defaultControlStoreDeps(() => join(runtimeDir, 'tasks-execution'))
  recordTaskRunner(TASK, 'vinaya-engine', runtimeDir)
  const steps: string[] = []
  const deps: BackendRollbackDeps = {
    runtimeDir,
    controlStore,
    readRunner: (task) => readTaskRunner(task, runtimeDir),
    endEngineRun: async () => {
      steps.push('end')
      return { action: 'cancelled', fencedEffectKeys: [] }
    },
    reconcile: () => ({ outcome: 'absent' }),
    recordRunner: (task, runner) => {
      steps.push(`record:${runner}`)
      recordTaskRunner(task, runner, runtimeDir)
    },
    startStandalone: async () => {
      steps.push('start')
      return { terminalState: 'publish' }
    },
    ...overrides
  }
  return { runtimeDir, controlStore, steps, deps }
}

describe('the configured runner switch', () => {
  it('starts and records a new run on standalone once the configured runner is switched from vinaya-engine', async () => {
    const runtimeDir = root()
    const recordRunner = (issue: number, runner: 'standalone' | 'vinaya-engine') =>
      recordTaskRunner(issue, runner, runtimeDir)
    const started: string[] = []
    const deps = (config: VinayaConfig) =>
      fixtureDeps({
        runnerConfig: () => config,
        recordRunner,
        devReviewLoop: async () => {
          started.push('standalone')
          return { task: TASK, prNumber: 7, finalDecision: { type: 'publish' } }
        },
        engine: {
          scriptPath: () => '/runner.ts',
          exists: () => true,
          spawn: async () => {
            started.push('vinaya-engine')
            return 0
          },
          findBun: () => '/usr/local/bin/bun'
        }
      })
    await runTask({ issue: TASK, agent: 'claude' }, deps({ runner: 'vinaya-engine' } as VinayaConfig))
    expect(readTaskRunner(TASK, runtimeDir)).toBe('vinaya-engine')
    await runTask({ issue: TASK, agent: 'claude' }, deps({ runner: 'standalone' } as VinayaConfig))
    expect(started).toEqual(['vinaya-engine', 'standalone'])
    expect(readTaskRunner(TASK, runtimeDir)).toBe('standalone')
  })
})

describe('the typed cross-runner refusal', () => {
  it('names the recorded and the requested runner, and keeps the text both runners print', async () => {
    const runtimeDir = root()
    expect(crossRunnerRefusalReason(TASK, 'standalone', runtimeDir)).toBeNull()
    expect(crossRunnerRefusalReason(TASK, 'vinaya-engine', runtimeDir)).toEqual({
      code: 'recorded_on_another_runner',
      task: TASK,
      recorded: 'standalone',
      requested: 'vinaya-engine'
    })
    recordTaskRunner(TASK, 'vinaya-engine', runtimeDir)
    const reason = crossRunnerRefusalReason(TASK, 'standalone', runtimeDir)
    expect(reason).toEqual({
      code: 'recorded_on_another_runner',
      task: TASK,
      recorded: 'vinaya-engine',
      requested: 'standalone'
    })
    // The text the standalone loop, the Engine runner and its lifecycle print, word for word.
    const text =
      "task 42's paused run was recorded on the vinaya-engine runner, and the standalone runner never continues another runner's run — resume it on vinaya-engine."
    expect(crossRunnerRefusal(TASK, 'standalone', runtimeDir)).toBe(text)
    expect(reason && crossRunnerRefusalText(reason)).toBe(text)
    expect(crossRunnerRefusal(TASK, 'vinaya-engine', runtimeDir)).toBeNull()
  })

  it('refuses an Engine run resumed on standalone and a standalone run resumed on the Engine, typed', async () => {
    for (const [recorded, requested] of [
      ['vinaya-engine', 'standalone'],
      ['standalone', 'vinaya-engine']
    ] as const) {
      const runtimeDir = root()
      recordTaskRunner(TASK, recorded, runtimeDir)
      let starts = 0
      const refusal = await runTask(
        { issue: TASK, agent: 'claude', runner: requested },
        fixtureDeps({
          hasPauseState: () => true,
          crossRunnerRefusalReason: (issue, runner) => crossRunnerRefusalReason(issue, runner, runtimeDir),
          devReviewLoop: async () => {
            starts += 1
            return { task: TASK, prNumber: 7, finalDecision: { type: 'publish' } }
          },
          engine: {
            scriptPath: () => '/runner.ts',
            exists: () => true,
            spawn: async () => {
              starts += 1
              return 0
            },
            findBun: () => '/usr/local/bin/bun'
          }
        })
      ).catch((error: unknown) => error)
      expect(refusal).toBeInstanceOf(CrossRunnerRefusedError)
      expect((refusal as CrossRunnerRefusedError).reason).toEqual({
        code: 'recorded_on_another_runner',
        task: TASK,
        recorded,
        requested
      })
      expect((refusal as Error).message).toBe(
        `runTask: task ${TASK}'s paused run was recorded on the ${recorded} runner, and the ${requested} runner never continues another runner's run — resume it on ${recorded}.`
      )
      expect(starts).toBe(0)
    }
  })
})

describe('an in-flight Engine run with no pause held', () => {
  it('is read as in flight until its last leg completes or is cancelled', () => {
    const runtimeDir = root()
    expect(engineRunInFlight(TASK, runtimeDir)).toBe(false)
    // A checkpoint and no trace: the run stopped before any leg ended.
    mkdirSync(engineRunDirectory(TASK, runtimeDir), { recursive: true })
    writeFileSync(join(engineRunDirectory(TASK, runtimeDir), 'checkpoints.sqlite'), '')
    expect(engineRunInFlight(TASK, runtimeDir)).toBe(true)
    for (const [outcome, inFlight] of [
      ['paused', true],
      ['failed', true],
      ['exhausted', true],
      ['completed', false],
      ['cancelled', false]
    ] as const) {
      writeTrace(runtimeDir, outcome)
      expect(engineRunInFlight(TASK, runtimeDir)).toBe(inFlight)
    }
    // A live driver is in flight whatever its last trace says.
    writeDriverLock(runtimeDir, TASK, { pid: process.pid, startedAt: new Date().toISOString() })
    expect(engineRunInFlight(TASK, runtimeDir)).toBe(true)
  })

  it('is never taken over by a plain start on standalone, and a run that ended is', async () => {
    const runtimeDir = root()
    recordTaskRunner(TASK, 'vinaya-engine', runtimeDir)
    writeTrace(runtimeDir, 'paused')
    let starts = 0
    const start = () =>
      runTask(
        { issue: TASK, agent: 'claude', runner: 'standalone' },
        fixtureDeps({
          recordRunner: (issue, runner) => recordTaskRunner(issue, runner, runtimeDir),
          crossRunnerRefusalReason: (issue, runner) => crossRunnerRefusalReason(issue, runner, runtimeDir),
          engineRunInFlight: (issue) => engineRunInFlight(issue, runtimeDir),
          devReviewLoop: async () => {
            starts += 1
            return { task: TASK, prNumber: 7, finalDecision: { type: 'publish' } }
          }
        })
      )
    const refusal = await start().catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(CrossRunnerRefusedError)
    const reason = {
      code: 'recorded_on_another_runner',
      task: TASK,
      recorded: 'vinaya-engine',
      requested: 'standalone'
    } as const
    expect((refusal as CrossRunnerRefusedError).reason).toEqual(reason)
    expect((refusal as Error).message).toBe(`runTask: ${crossRunnerInFlightText(reason)}`)
    expect([starts, readTaskRunner(TASK, runtimeDir)]).toEqual([0, 'vinaya-engine'])
    writeTrace(runtimeDir, 'completed')
    await start()
    expect([starts, readTaskRunner(TASK, runtimeDir)]).toEqual([1, 'standalone'])
  })
})

describe('the terminate-and-restart procedure', () => {
  it('refuses a task whose recorded runner is not vinaya-engine, before anything runs or is recorded', async () => {
    const { runtimeDir, steps, deps } = rollbackWorld()
    recordTaskRunner(TASK, 'standalone', runtimeDir)
    const refusal = await terminateAndRestart(TASK, deps).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(BackendRollbackRefusedError)
    expect((refusal as BackendRollbackRefusedError).reason).toEqual({
      code: 'not_engine_run',
      task: TASK,
      recorded: 'standalone'
    })
    expect(steps).toEqual([])
    expect(existsSync(rollbackRehearsalPath(TASK, runtimeDir))).toBe(false)
  })

  it('ends the Engine run, reconciles by identity, then records and starts standalone, keeping the record', async () => {
    const { runtimeDir, controlStore, steps, deps } = rollbackWorld({
      reconcile: (seen) =>
        seen.inputVersion === 1 ? { outcome: 'confirmed', url: 'https://example.com/c/1' } : { outcome: 'absent' }
    })
    recordEffect(controlStore, 'landed', 1, 'uncertain')
    recordEffect(controlStore, 'missing', 2, 'started')
    const record = await terminateAndRestart(TASK, deps)
    expect(steps).toEqual(['end', 'record:standalone', 'start'])
    // A landed effect is verified, never repeated; a missing one is started again, for the restart to complete.
    const landed = readEffect(controlStore, TASK, 'landed')
    const missing = readEffect(controlStore, TASK, 'missing')
    expect(landed.status === 'ok' && [landed.value.status, landed.value.url]).toEqual([
      'verified',
      'https://example.com/c/1'
    ])
    expect(missing.status === 'ok' && missing.value.status).toBe('started')
    expect(record).toMatchObject({
      schemaVersion: 1,
      task: TASK,
      recordedRunner: 'vinaya-engine',
      action: 'cancelled',
      reconciledEffects: [
        { key: 'landed', identity: identity(1), found: 'uncertain', outcome: 'confirmed' },
        { key: 'missing', identity: identity(2), found: 'started', outcome: 'absent' }
      ],
      restarted: { runner: 'standalone', terminalState: 'publish' },
      refusal: null
    })
    expect(readTaskRunner(TASK, runtimeDir)).toBe('standalone')
    // The record outlives the run, and a second rehearsal is added beside it.
    recordTaskRunner(TASK, 'vinaya-engine', runtimeDir)
    await terminateAndRestart(TASK, deps)
    expect(readRollbackRehearsals(TASK, runtimeDir)).toHaveLength(2)
    expect(readRollbackRehearsals(TASK, runtimeDir)[0]).toEqual(record)
  })

  it('refuses to restart while an effect stays ambiguous, never replaying it, and keeps the refused rehearsal', async () => {
    const { runtimeDir, controlStore, steps, deps } = rollbackWorld({
      reconcile: () => ({ outcome: 'ambiguous', reason: 'the forge read failed' })
    })
    recordEffect(controlStore, 'unknown', 1, 'uncertain')
    const refusal = await terminateAndRestart(TASK, deps).catch((error: unknown) => error)
    expect((refusal as BackendRollbackRefusedError).reason).toEqual({
      code: 'effect_ambiguous',
      task: TASK,
      keys: ['unknown'],
      detail: 'the forge read failed'
    })
    expect(steps).toEqual(['end'])
    const effect = readEffect(controlStore, TASK, 'unknown')
    expect(effect.status === 'ok' && effect.value.status).toBe('uncertain')
    expect(readTaskRunner(TASK, runtimeDir)).toBe('vinaya-engine')
    expect(readRollbackRehearsals(TASK, runtimeDir)).toEqual([
      expect.objectContaining({ restarted: null, refusal: expect.objectContaining({ code: 'effect_ambiguous' }) })
    ])
  })

  it('never starts the standalone run while the Engine driver is still live, once its bounded wait runs out', async () => {
    const { runtimeDir, steps, deps } = rollbackWorld({ engineStopTimeoutMs: 50 })
    writeDriverLock(runtimeDir, TASK, { pid: process.pid, startedAt: new Date().toISOString() })
    const refusal = await terminateAndRestart(TASK, deps).catch((error: unknown) => error)
    expect((refusal as BackendRollbackRefusedError).reason).toEqual({
      code: 'engine_running',
      task: TASK,
      pid: process.pid
    })
    expect(steps).toEqual(['end'])
  })

  it('waits for a cancelled run’s driver to release its lock, then restarts', async () => {
    const { runtimeDir, steps, deps } = rollbackWorld({
      sleep: async () => {
        // The Engine run's ruling watch reads the cancel and ends, releasing its lock.
        writeDriverLock(runtimeDir, TASK, { pid: EXITED_PID, startedAt: new Date().toISOString() })
      }
    })
    writeDriverLock(runtimeDir, TASK, { pid: process.pid, startedAt: new Date().toISOString() })
    const record = await terminateAndRestart(TASK, deps)
    expect(steps).toEqual(['end', 'record:standalone', 'start'])
    expect(record.refusal).toBeNull()
  })

  it('keeps a rehearsal record when the restarted run or the reconciliation fails', async () => {
    const restart = rollbackWorld({
      startStandalone: async () => {
        throw new Error('the standalone loop crashed')
      }
    })
    await expect(terminateAndRestart(TASK, restart.deps)).rejects.toThrow('the standalone loop crashed')
    expect(readRollbackRehearsals(TASK, restart.runtimeDir)).toEqual([
      expect.objectContaining({
        restarted: null,
        refusal: { code: 'step_failed', task: TASK, step: 'restart', detail: 'the standalone loop crashed' }
      })
    ])
    const reconcile = rollbackWorld({
      reconcile: () => {
        throw new Error('the forge read threw')
      }
    })
    recordEffect(reconcile.controlStore, 'open', 1, 'uncertain')
    await expect(terminateAndRestart(TASK, reconcile.deps)).rejects.toThrow('the forge read threw')
    expect(reconcile.steps).toEqual(['end'])
    expect(readRollbackRehearsals(TASK, reconcile.runtimeDir)).toEqual([
      expect.objectContaining({
        refusal: { code: 'step_failed', task: TASK, step: 'reconcile', detail: 'the forge read threw' }
      })
    ])
  })

  it('reports a refused cancel as the refusal, and starts nothing', async () => {
    const { runtimeDir, steps, deps } = rollbackWorld({
      endEngineRun: async () => {
        throw new Error('PR 7 carries no Principal ruling comment yet')
      }
    })
    const refusal = await terminateAndRestart(TASK, deps).catch((error: unknown) => error)
    expect((refusal as BackendRollbackRefusedError).reason).toEqual({
      code: 'cancel_refused',
      task: TASK,
      detail: 'PR 7 carries no Principal ruling comment yet'
    })
    expect(steps).toEqual([])
    expect(readRollbackRehearsals(TASK, runtimeDir)).toHaveLength(1)
  })
})

describe('ending the Engine run through public run control', () => {
  it('cancels a held pause through the shared cancel, and fences a halted run with no pause held', async () => {
    const runtimeDir = root()
    const controlStore = defaultControlStoreDeps(() => join(runtimeDir, 'tasks-execution'))
    const cancels: unknown[] = []
    const end = endEngineRunThrough(
      async (input) => {
        cancels.push(input)
        return {
          ok: true,
          result: {
            task: TASK,
            pr: 7,
            escalationId: 'e',
            outcome: 'uncertain',
            authenticatedBy: 'principal',
            authenticatedFrom: '7-1',
            fencedEffectKeys: ['in-flight']
          }
        }
      },
      runtimeDir,
      controlStore
    )
    // Halted with no pause held and no live driver: its started effects are fenced as a cancel fences them.
    recordEffect(controlStore, 'in-flight', 1, 'started')
    writeDriverLock(runtimeDir, TASK, { pid: EXITED_PID, startedAt: new Date().toISOString() })
    // A run whose last leg completed is not in flight: nothing to roll back, and nothing fenced.
    writeTrace(runtimeDir, 'completed')
    await expect(end(TASK)).rejects.toThrow(`task ${TASK}'s Engine run has already ended`)
    expect(readEffect(controlStore, TASK, 'in-flight').status === 'ok').toBe(true)
    writeTrace(runtimeDir, 'paused')
    expect(await end(TASK)).toEqual({ action: 'halted', fencedEffectKeys: ['in-flight'] })
    expect(cancels).toEqual([])
    // A live driver holding no pause is refused, never signalled.
    writeDriverLock(runtimeDir, TASK, { pid: process.pid, startedAt: new Date().toISOString() })
    await expect(end(TASK)).rejects.toThrow(`task ${TASK}'s Engine driver (pid ${process.pid}) is still running`)
    // A held pause goes through the shared cancel.
    writePauseState(runtimeDir, {
      task: TASK,
      round: 1,
      head: 'a'.repeat(40),
      reason: 'escalation',
      prNumber: 7,
      branch: `task/issue-${TASK}`,
      pausedAt: new Date().toISOString()
    })
    expect(await end(TASK)).toEqual({ action: 'cancelled', fencedEffectKeys: ['in-flight'] })
    expect(cancels).toEqual([
      expect.objectContaining({ task: { issue: TASK }, reason: expect.stringContaining('terminate and restart') })
    ])
  })

  it('reports the shared cancel’s refusal as a typed cancel refusal', async () => {
    const runtimeDir = root()
    writePauseState(runtimeDir, {
      task: TASK,
      round: 1,
      head: 'a'.repeat(40),
      reason: 'escalation',
      prNumber: 7,
      branch: `task/issue-${TASK}`,
      pausedAt: new Date().toISOString()
    })
    const end = endEngineRunThrough(
      async () => ({ ok: false, error: taskToolError('authority', 'PR 7 carries no Principal ruling comment yet') }),
      runtimeDir,
      defaultControlStoreDeps(() => join(runtimeDir, 'tasks-execution'))
    )
    const refusal = await end(TASK).catch((error: unknown) => error)
    expect((refusal as BackendRollbackRefusedError).reason).toEqual({
      code: 'cancel_refused',
      task: TASK,
      detail: 'PR 7 carries no Principal ruling comment yet'
    })
  })

  it('leaves an effect no forge read reconciles ambiguous', () => {
    expect(reconcileEffectOnForge({ ...identity(1), operation: 'branch-push', target: 'scope:42' })).toEqual({
      outcome: 'ambiguous',
      reason: "no forge read reconciles a 'branch-push' effect on 'scope:42'"
    })
  })
})

describe('task run --rollback', () => {
  it('runs the procedure around a fresh standalone run and returns that run', async () => {
    const { runtimeDir, deps } = rollbackWorld()
    const loops: unknown[] = []
    const result = await runTask(
      { issue: TASK, agent: 'codex', model: 'm1', rollback: true },
      fixtureDeps({
        resolveModelForDispatch: (_agent, _issue, explicit) => explicit,
        recordRunner: (issue, runner) => recordTaskRunner(issue, runner, runtimeDir),
        devReviewLoop: async (input) => {
          loops.push(input)
          return { task: TASK, prNumber: 7, finalDecision: { type: 'publish' } }
        },
        backendRollback: (issue, wiring) => terminateAndRestart(issue, { ...deps, ...wiring })
      })
    )
    expect(loops).toEqual([{ task: TASK, agent: 'codex', model: 'm1' }])
    expect(readTaskRunner(TASK, runtimeDir)).toBe('standalone')
    expect(result).toMatchObject({ task: TASK, prNumber: 7, finalDecision: { type: 'publish' } })
    expect(readRollbackRehearsals(TASK, runtimeDir)).toEqual([
      expect.objectContaining({ restarted: { runner: 'standalone', terminalState: 'publish' } })
    ])
  })

  it('parses --rollback, refuses it beside --runner, --widen-surface or --background, and documents the flag', () => {
    expect(parseFlags(['--agent', 'claude', '--rollback']).rollback).toBe(true)
    expect(rollbackFlagConflict(parseFlags(['--agent', 'claude', '--rollback']))).toBeNull()
    expect(rollbackFlagConflict(parseFlags(['--rollback', '--runner', 'standalone', '--background']))).toBe(
      '--rollback restarts on the standalone runner in this process and takes no --runner, --background.'
    )
    const flag = COMMANDS.find((command) => command.name === 'task run')?.flags?.find((f) => f.flag === '--rollback')
    expect(flag?.description).toContain('terminate-and-restart procedure')
    expect(flag?.description).toContain('Refuses a task whose recorded runner is not `vinaya-engine`')
  })
})
