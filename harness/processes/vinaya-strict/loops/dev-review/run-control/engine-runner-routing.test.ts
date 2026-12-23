import { afterEach, describe, expect, it } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acquireOwnership,
  defaultControlStoreDeps,
  readEffect,
  readResolution,
  writeEffect
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { cancelPausedTask } from '../standalone/dev-review-loop/cancel'
import { taskFromPrBody } from '../standalone/dev-review-loop/developer-dispatch'
import {
  escalationIdFor,
  readDriverLock,
  readPauseState,
  writeDriverLock
} from '../standalone/dev-review-loop/pause-resume'
import { engineRunNote, runnerReadingFor } from './task-status'
import { cancelledCheckpointIn, runTask, type RunTaskDeps } from './task-run'
import {
  removedRunnerRefusalReason,
  engineRunDirectory,
  engineRunnerScriptPath,
  readTaskRunner,
  recordTaskRunner,
  taskRunnerRecordPath
} from './task-run-engine'
import { createTaskCancelHandler } from './cancel'
import { readEscalationPacket } from './read'
import { createTaskResumeHandler, resumeContinuation } from './resume'
import { claimResume, liveResumeDeps } from '@harness/workflow/bin/run-lifecycle'
import { parseResumeArgs, refuseRemovedRunnersTask } from '@harness/workflow/bin/run-engine'
import { runEngineScenario, type EngineScenarioRun } from '@harness/workflow/tests/dev-review-engine-loop-adapter.js'
import {
  makeWorld,
  runRecords,
  runLoopInProcess,
  withWorldEnv,
  type LoopWorld,
  type RoleOutcome
} from '@harness/workflow/tests/standalone/lib/dev-review-loop-harness'
import { stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

const roots: string[] = []
const children: number[] = []
const root = () => {
  const value = mkdtempSync(join(tmpdir(), 'engine-runner-routing-'))
  roots.push(value)
  return value
}

afterEach(() => {
  for (const pid of children.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {}
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true })
})

const ESCALATE_REVIEWER: RoleOutcome = {
  findings: '',
  report: 'ESCALATE: authority\nSUMMARY: needs a call nobody made.\n',
  objectives: null,
  sessionId: 'rev-session-1'
}

/** A run paused for the Principal at round 1, with a ruling posted since. It records no runner. */
async function pausedWorld(): Promise<LoopWorld> {
  const world = makeWorld({ roleOutcomes: { 1: { reviewer: ESCALATE_REVIEWER } } })
  await runLoopInProcess(world)
  world.rulings = ['Cancel it.']
  world.rulingOrdinal = 1
  world.rulingAuthor = 'principal'
  return world
}

/** Writes the record a run on the removed runner left behind; returns its bytes so a test can check nothing rewrote it. */
function recordRemovedRunner(task: number, runtimeDir: string): string {
  const path = taskRunnerRecordPath(task, runtimeDir)
  mkdirSync(join(path, '..'), { recursive: true })
  const record = `${JSON.stringify({ schemaVersion: 1, runner: 'standalone', recordedAt: '2026-01-01T00:00:00.000Z' })}\n`
  writeFileSync(path, record)
  return record
}

function fixtureDeps(overrides: Partial<RunTaskDeps> = {}): RunTaskDeps {
  return {
    prepareTask: async () => ({ issue: 42 }) as Awaited<ReturnType<RunTaskDeps['prepareTask']>>,
    prepareIssueTask: async () => ({ issue: 42 }) as Awaited<ReturnType<RunTaskDeps['prepareIssueTask']>>,
    assembleAndRenderBrief: async () => {
      throw new Error('unexpected render')
    },
    assembleAndRenderBriefForIssue: async () => {
      throw new Error('unexpected render')
    },
    developerBranchFor: () => 'task/issue-42',
    findOpenPrForBranch: () => null,
    isDriverAlive: () => false,
    hasPauseState: () => false,
    resolveModelForDispatch: () => undefined,
    assignIssue: () => {},
    runnerConfig: () => ({}),
    ...overrides
  }
}

/**
 * A stand-in for a live Engine run paused in its ruling watch. It launches one stub agent through the Engine's own
 * child reaper and runs the Engine's own `watchForRuling` over the task's records; when the watch reads a cancel it
 * ends the agent's process group and releases the driver lock, as the Engine runner does.
 */
async function startWatchingEngine(
  dir: string,
  runtimeDir: string,
  task: number
): Promise<{ engine: number; agent: number }> {
  const lifecycle = join(import.meta.dir, '../../../bin/run-lifecycle.ts')
  const pauseResume = join(import.meta.dir, '../standalone/dev-review-loop/pause-resume.ts')
  const script = join(dir, 'watching-engine.ts')
  const agentFile = join(dir, 'agent.pid')
  writeFileSync(
    script,
    `
      import { writeFileSync } from 'node:fs'
      import { abortableSleep, createChildReaper, liveResumeDeps, watchForRuling } from ${JSON.stringify(lifecycle)}
      import { clearDriverLock } from ${JSON.stringify(pauseResume)}
      const reaper = createChildReaper()
      const agent = reaper.spawnFn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {})
      writeFileSync(${JSON.stringify(agentFile)}, String(agent.pid))
      const deps = {
        ...liveResumeDeps,
        fetchRulings: () => [],
        fetchIssueRulings: () => [],
        fetchNewestRulingOrdinal: () => 0,
        fetchNewestIssueRulingOrdinal: () => 0,
        fetchNewestRulingAuthor: () => null,
        fetchNewestIssueRulingAuthor: () => null,
        fetchPrState: () => 'OPEN'
      }
      const watched = await watchForRuling(${JSON.stringify(runtimeDir)}, ${task}, { deps, pollMs: 20, sleep: abortableSleep }, new AbortController().signal)
      await reaper.reap(200)
      if (watched.kind === 'cancelled') clearDriverLock(${JSON.stringify(runtimeDir)}, ${task})
      process.exit(0)
    `
  )
  const child = spawn(process.execPath, [script], {
    stdio: 'ignore',
    env: { ...stripVinayaEnv(), HOME: dir, VINAYA_RUNTIME_DIR: runtimeDir }
  })
  children.push(child.pid!)
  // Bounded: a stand-in that outlives its test is killed outright.
  const budget = setTimeout(() => child.kill('SIGKILL'), 30_000)
  budget.unref()
  for (let i = 0; i < 200 && !existsSync(agentFile); i++) await new Promise((r) => setTimeout(r, 50))
  const agent = Number(readFileSync(agentFile, 'utf8'))
  children.push(agent)
  return { engine: child.pid!, agent }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('the recorded runner', () => {
  it('reads a run with no recorded runner as an Engine run, and only a record naming the removed runner as it', async () => {
    const runtime = root()
    expect(readTaskRunner(17, runtime)).toBe('vinaya-engine')
    recordTaskRunner(17, 'vinaya-engine', runtime, () => new Date('2026-01-02T03:04:05.000Z'))
    expect(readTaskRunner(17, runtime)).toBe('vinaya-engine')
    expect(await Bun.file(taskRunnerRecordPath(17, runtime)).json()).toEqual({
      schemaVersion: 1,
      runner: 'vinaya-engine',
      recordedAt: '2026-01-02T03:04:05.000Z'
    })
    recordRemovedRunner(17, runtime)
    expect(readTaskRunner(17, runtime)).toBe('standalone')
    expect(removedRunnerRefusalReason(17, runtime)).toEqual({ code: 'recorded_on_removed_runner', task: 17 })
    expect(removedRunnerRefusalReason(18, runtime)).toBeNull()
  })

  it('task run records the runner it actually used, and an Engine that cannot start records none', async () => {
    const recorded: string[] = []
    const recordRunner = (_issue: number, runner: string) => void recorded.push(runner)
    const engine = (exists: boolean) => ({
      scriptPath: () => '/runner.ts',
      exists: () => exists,
      spawn: async () => 0,
      findBun: () => '/usr/local/bin/bun'
    })
    await runTask(
      { issue: 42, agent: 'claude', runner: 'vinaya-engine' },
      fixtureDeps({ recordRunner, engine: engine(true) })
    )
    await expect(
      runTask(
        { issue: 42, agent: 'claude', runner: 'vinaya-engine' },
        fixtureDeps({ recordRunner, engine: engine(false) })
      )
    ).rejects.toThrow('the Engine runner cannot start')
    await expect(
      runTask({ issue: 42, agent: 'claude', runner: 'standalone' }, fixtureDeps({ recordRunner }))
    ).rejects.toThrow('standalone runner was removed')
    expect(recorded).toEqual(['vinaya-engine'])
  })
})

describe('task_start', () => {
  it('starts the Engine on a task with no record, a pause held or not, and refuses a task recorded on the removed runner', async () => {
    const runtime = root()
    let engineStarts = 0
    const assigned: number[] = []
    const deps = (pause: boolean) =>
      fixtureDeps({
        hasPauseState: () => pause,
        removedRunnerRefusalReason: (issue) => removedRunnerRefusalReason(issue, runtime),
        assignIssue: (issue) => void assigned.push(issue),
        engine: {
          scriptPath: () => '/runner.ts',
          exists: () => true,
          spawn: async () => {
            engineStarts += 1
            return 0
          },
          findBun: () => '/usr/local/bin/bun'
        }
      })
    await runTask({ issue: 42, agent: 'claude' }, deps(false))
    // A pause with no runner record is an Engine pause: the Engine continues it.
    await runTask({ issue: 42, agent: 'claude', runner: 'vinaya-engine' }, deps(true))
    expect(engineStarts).toBe(2)
    const record = recordRemovedRunner(42, runtime)
    for (const pause of [true, false]) {
      await expect(runTask({ issue: 42, agent: 'claude' }, deps(pause))).rejects.toThrow(
        "task 42's run was recorded on the standalone runner, which was removed, so its run cannot be continued."
      )
    }
    expect(engineStarts).toBe(2)
    expect(assigned).toEqual([42, 42])
    expect(readFileSync(taskRunnerRecordPath(42, runtime), 'utf8')).toBe(record)
  })
})

describe('a cancelled Engine checkpoint', () => {
  const CANCELLED_AT = '2026-03-04T05:06:07.000Z'
  const engineDeps = (starts: number[], cancelledCheckpoint: RunTaskDeps['cancelledCheckpoint'], assigned: number[]) =>
    fixtureDeps({
      cancelledCheckpoint,
      assignIssue: (issue) => void assigned.push(issue),
      engine: {
        scriptPath: () => '/runner.ts',
        exists: () => true,
        spawn: async () => {
          starts.push(1)
          return 0
        },
        findBun: () => '/usr/local/bin/bun'
      }
    })
  const runDirWith = (...entries: string[]) => {
    const dir = join(root(), 'engine-runs', '42')
    mkdirSync(dir, { recursive: true })
    for (const entry of entries) {
      if (entry.startsWith('switched-')) mkdirSync(join(dir, entry))
      else writeFileSync(join(dir, entry), '')
    }
    return dir
  }
  const cancel = { decision: 'cancel', consumedAt: CANCELLED_AT }

  it('refuses before assigning the Issue or starting the Engine, naming the switch command', async () => {
    const starts: number[] = []
    const assigned: number[] = []
    const deps = engineDeps(starts, async () => ({ consumedAt: CANCELLED_AT }), assigned)
    await expect(runTask({ issue: 42, agent: 'codex', runner: 'vinaya-engine' }, deps)).rejects.toThrow(
      'task switch --issue 42 --agent codex'
    )
    await expect(runTask({ issue: 42, agent: 'codex', runner: 'vinaya-engine' }, deps)).rejects.toThrow(
      'cancelled at 2026-03-04T05:06:07.000Z and its Engine checkpoint is kept'
    )
    expect([starts, assigned]).toEqual([[], []])
  })

  it('reads the cancel, the checkpoint file and the switched folders from the run directory', () => {
    const refused = { consumedAt: CANCELLED_AT }
    expect(cancelledCheckpointIn(cancel, runDirWith('checkpoints.sqlite'))).toEqual(refused)
    // A folder stamped before the cancel is an older switch: still refused.
    expect(
      cancelledCheckpointIn(cancel, runDirWith('checkpoints.sqlite', 'switched-2026-03-04T05-06-06.000Z'))
    ).toEqual(refused)
    // Set aside after the cancel — also when a new checkpoint exists since.
    expect(
      cancelledCheckpointIn(cancel, runDirWith('checkpoints.sqlite', 'switched-2026-03-04T05-06-08.000Z'))
    ).toBeNull()
    expect(
      cancelledCheckpointIn(cancel, runDirWith('checkpoints.sqlite', 'switched-2026-03-04T05-06-08.000Z-2'))
    ).toBeNull()
    // No checkpoint file, a resume resolution, no pause: nothing to refuse.
    expect(cancelledCheckpointIn(cancel, runDirWith())).toBeNull()
    expect(cancelledCheckpointIn({ ...cancel, decision: 'resume' }, runDirWith('checkpoints.sqlite'))).toBeNull()
    expect(cancelledCheckpointIn(null, runDirWith('checkpoints.sqlite'))).toBeNull()
  })

  it('starts the Engine when nothing of the cancelled run is left', async () => {
    const starts: number[] = []
    const assigned: number[] = []
    await runTask(
      { issue: 42, agent: 'claude', runner: 'vinaya-engine' },
      engineDeps(starts, async () => null, assigned)
    )
    expect([starts.length, assigned]).toEqual([1, [42]])
  })
})

describe('task_status', () => {
  it('reads an Engine run directory, its checkpoint and its lock, and nothing of the Engine for the removed runner', () => {
    const runtime = root()
    recordRemovedRunner(5, runtime)
    expect(runnerReadingFor(5, runtime)).toEqual({ runner: 'standalone', engine: null })
    expect(engineRunNote(null)).toBe('')
    rmSync(taskRunnerRecordPath(5, runtime))
    // No record: an Engine run.
    expect(runnerReadingFor(5, runtime)).toEqual({
      runner: 'vinaya-engine',
      engine: { runDirectory: engineRunDirectory(5, runtime), checkpoint: false, lock: null }
    })
    recordTaskRunner(5, 'vinaya-engine', runtime)
    expect(runnerReadingFor(5, runtime)).toEqual({
      runner: 'vinaya-engine',
      engine: { runDirectory: engineRunDirectory(5, runtime), checkpoint: false, lock: null }
    })
    mkdirSync(engineRunDirectory(5, runtime), { recursive: true })
    writeFileSync(join(engineRunDirectory(5, runtime), 'checkpoints.sqlite'), '')
    writeDriverLock(runtime, 5, { pid: process.pid, startedAt: new Date().toISOString(), host: hostname() } as never)
    const reading = runnerReadingFor(5, runtime)
    expect(reading.engine).toEqual({
      runDirectory: engineRunDirectory(5, runtime),
      checkpoint: true,
      lock: { pid: process.pid, alive: true }
    })
    expect(engineRunNote(reading.engine)).toBe(` · Engine run, checkpoint kept, lock pid ${process.pid}`)
  })
})

describe('task_escalation_read', () => {
  it('names the Engine continuation for a task with or without a record, and none for one on the removed runner', async () => {
    const world = await pausedWorld()
    const unrecorded = readEscalationPacket(world.runtimeDir, world.task)!
    expect(unrecorded.runIdentity).not.toBeNull()
    // The pause holds the run's effort, so its continuation names it.
    const engineContinuation = `Or run: bun ${engineRunnerScriptPath()} --resume ${world.prNumber} --agent claude --effort medium`
    expect(unrecorded.permittedNextActions.at(-1)).toBe(engineContinuation)
    recordTaskRunner(world.task, 'vinaya-engine', world.runtimeDir)
    const engine = readEscalationPacket(world.runtimeDir, world.task)!
    expect(engine.runIdentity).toEqual(unrecorded.runIdentity)
    expect(engine.inputVersions).toEqual(unrecorded.inputVersions)
    expect(engine.permittedNextActions.at(-1)).toBe(engineContinuation)
    recordRemovedRunner(world.task, world.runtimeDir)
    const removed = readEscalationPacket(world.runtimeDir, world.task)!
    expect(removed.permittedNextActions.at(-1)).toBe(
      `task ${world.task}'s run was recorded on the standalone runner, which was removed, so its run cannot be continued.`
    )
    expect(removed.permittedNextActions.join('\n')).not.toContain('dev-review-loop')
  })
})

describe('task_resume', () => {
  it('continues a halted run on the Engine, through its pull request or else its task', () => {
    const target = { issue: 9, branch: 'task/x/9', agent: 'codex' as const, model: 'm1' }
    expect(resumeContinuation({ ...target, pr: 70 })).toEqual({
      command: 'bun',
      argv: [engineRunnerScriptPath(), '--resume', '70', '--agent', 'codex', '--model', 'm1']
    })
    expect(resumeContinuation({ ...target, pr: null })).toEqual({
      command: 'bun',
      argv: [engineRunnerScriptPath(), '--task', '9', '--agent', 'codex', '--model', 'm1']
    })
  })

  /** Drives the task_resume handler over a held pause, with a ruling posted, capturing the continuation it launches. */
  async function resumeThroughOperator(runtimeDir: string, task: number) {
    const launched: Array<ReturnType<typeof resumeContinuation>> = []
    const handler = createTaskResumeHandler({
      runtimeDir: () => runtimeDir,
      resolveIssueForRef: () => task,
      fetchRulings: () => ['Go ahead.'],
      fetchNewestRulingAuthor: () => 'principal',
      fetchNewestRulingOrdinal: () => 1,
      fetchIssueRulings: () => ['Go ahead.'],
      fetchNewestIssueRulingAuthor: () => 'principal',
      fetchNewestIssueRulingOrdinal: () => 1,
      resolveEscalation: () => {
        throw new Error('a pause with a pull request is consumed by its continuation, never by task_resume')
      },
      store: { claim: (record) => ({ claimed: true, record }), update: () => {}, release: () => {} },
      isPidAlive: () => false,
      // The launch the default launcher would make, recorded rather than spawned.
      launch: async (target) => {
        launched.push(resumeContinuation(target))
        return { status: 'confirmed', pid: null }
      },
      now: () => new Date().toISOString(),
      record: () => {}
    })
    const result = await handler({ task: { issue: task } }, { caller: { id: 'operator-1' } })
    return { result, launched }
  }

  it('task_resume continues an Engine pause on the Engine runner, with an argv the Engine accepts', async () => {
    let checked = false
    await runEngineScenario('human-pause', 'codex', undefined, async ({ runtimeDir, task, pr }: EngineScenarioRun) => {
      const { result, launched } = await resumeThroughOperator(runtimeDir, task)
      expect(result.ok).toBe(true)
      expect(launched).toHaveLength(1)
      const [continuation] = launched
      expect(continuation!.command).toBe('bun')
      expect(continuation!.argv[0]).toBe(engineRunnerScriptPath())
      // The Engine's own `--resume` parser takes it: through the pull request, under the paused run's agent.
      expect(parseResumeArgs(continuation!.argv.slice(1))).toEqual({ resume: pr, agent: 'codex', effort: 'medium' })
      checked = true
    })
    expect(checked).toBe(true)
    // A pause with no runner record continues on the Engine too.
    const unrecorded = await pausedWorld()
    const { launched } = await resumeThroughOperator(unrecorded.runtimeDir, unrecorded.task)
    expect(launched).toEqual([
      {
        command: 'bun',
        argv: [
          engineRunnerScriptPath(),
          '--resume',
          String(unrecorded.prNumber),
          '--agent',
          'claude',
          '--effort',
          'medium'
        ]
      }
    ])
  }, 120_000)

  it('keeps a run paused on the Engine from the standalone program and from `--runner standalone`', async () => {
    let checked = false
    await runEngineScenario('human-pause', 'claude', undefined, async ({ runtimeDir, task, pr }: EngineScenarioRun) => {
      // The Engine recorded itself when it took the driver lock; no test wrote this record.
      expect(readTaskRunner(task, runtimeDir)).toBe('vinaya-engine')
      const held = readPauseState(runtimeDir, task)
      expect(held?.reason).toBe('escalation')
      const world = { ...makeWorld({ task, prNumber: pr }), runtimeDir }
      world.rulings = ['Go ahead.']
      world.rulingOrdinal = 1
      world.rulingAuthor = 'principal'
      await expect(runLoopInProcess(world, { resumePr: pr, agent: 'claude' })).rejects.toThrow(
        `task ${task}'s paused run was recorded on the vinaya-engine runner`
      )
      await expect(
        runTask(
          { issue: task, agent: 'claude', runner: 'standalone' },
          fixtureDeps({
            prepareIssueTask: async () => ({ issue: task }) as Awaited<ReturnType<RunTaskDeps['prepareIssueTask']>>,
            findOpenPrForBranch: () => ({ number: pr }) as never,
            hasPauseState: (issue) => readPauseState(runtimeDir, issue) !== null,
            removedRunnerRefusalReason: (issue) => removedRunnerRefusalReason(issue, runtimeDir)
          })
        )
      ).rejects.toThrow('standalone runner was removed')
      // Neither refusal consumed the pause's decision.
      const resolution = readResolution(
        defaultControlStoreDeps(() => join(runtimeDir, 'tasks-execution')),
        task,
        held!.escalationId ?? escalationIdFor(task, held!.round, held!.head)
      )
      expect(resolution.status).toBe('absent')
      checked = true
    })
    expect(checked).toBe(true)
  }, 120_000)

  it('refuses a task recorded on the removed runner when the Engine resumes or starts it, rewriting nothing', async () => {
    const standalone = await pausedWorld()
    const record = recordRemovedRunner(standalone.task, standalone.runtimeDir)
    expect(readTaskRunner(standalone.task, standalone.runtimeDir)).toBe('standalone')
    const refusal = `task ${standalone.task}'s run was recorded on the standalone runner, which was removed, so its run cannot be continued.`
    // `run-engine.ts --resume <pr>`: refused before anything is read or consumed.
    expect(() =>
      claimResume(
        standalone.runtimeDir,
        { pr: standalone.prNumber, agent: 'claude' },
        { ...liveResumeDeps, fetchPrBody: () => standalone.prBody, taskFromPrBody }
      )
    ).toThrow(refusal)
    // A fresh `run-engine.ts --task <n>` start is refused the same way, a pause held or not.
    expect(() => refuseRemovedRunnersTask(standalone.runtimeDir, standalone.task)).toThrow(refusal)
    expect(readFileSync(taskRunnerRecordPath(standalone.task, standalone.runtimeDir), 'utf8')).toBe(record)
    // A paused run with no record is the Engine's: neither refuses it.
    expect(() => refuseRemovedRunnersTask(standalone.runtimeDir, standalone.task + 1)).not.toThrow()
    const held = readPauseState(standalone.runtimeDir, standalone.task)!
    const resolution = readResolution(
      defaultControlStoreDeps(() => join(standalone.runtimeDir, 'tasks-execution')),
      standalone.task,
      held.escalationId ?? escalationIdFor(standalone.task, held.round, held.head)
    )
    expect(resolution.status).toBe('absent')
  }, 60_000)
})

describe('task_cancel', () => {
  async function cancelThroughOperator(world: LoopWorld, options: { effect?: boolean; stopTimeoutMs?: number } = {}) {
    const controlStore = defaultControlStoreDeps(() => join(world.runtimeDir, 'tasks-execution'))
    if (options.effect !== false) {
      const owned = acquireOwnership(controlStore, world.task, 'fixture-effect')
      if (!owned.acquired) throw new Error('fixture: no epoch')
      writeEffect(controlStore, world.task, owned.epoch, 'in-flight-comment', {
        operation: 'pr-comment',
        target: `pr:${world.prNumber}`,
        inputVersion: 1,
        payloadDigest: 'digest-1',
        status: 'started',
        recordedAt: '2026-01-01T00:00:00.000Z'
      })
    }
    const handler = createTaskCancelHandler({
      runtimeDir: () => world.runtimeDir,
      resolveIssueForRef: () => world.task,
      fetchRulings: () => [...world.rulings],
      fetchNewestRulingOrdinal: () => world.rulingOrdinal,
      fetchIssueRulings: () => [...world.rulings],
      fetchNewestIssueRulingOrdinal: () => world.rulingOrdinal,
      // The one cancel, over this world's records.
      cancelPausedTask: (input) =>
        withWorldEnv(world, () =>
          cancelPausedTask(input, {
            fetchPrBody: () => world.prBody,
            taskFromPrBody,
            readPauseState,
            fetchRulings: () => [...world.rulings],
            fetchNewestRulingOrdinal: () => world.rulingOrdinal,
            fetchNewestRulingAuthor: () => world.rulingAuthor,
            runtimeDir: () => world.runtimeDir,
            resolveRepo: async () => null,
            terminateInFlightLaunchesOnShutdown: () => {},
            sleep: (ms) => new Promise((r) => setTimeout(r, ms > 0 ? 1 : 0))
          })
        ),
      hostname,
      record: () => {},
      runner: readTaskRunner,
      ...(options.stopTimeoutMs === undefined ? {} : { engineStopTimeoutMs: options.stopTimeoutMs })
    })
    // A dispatched session's spool would take the cancel's Log line away from this world's folder.
    const spool = process.env.VINAYA_LOG_SPOOL_DIR
    delete process.env.VINAYA_LOG_SPOOL_DIR
    let result: Awaited<ReturnType<typeof handler>>
    try {
      result = await handler(
        { task: { issue: world.task }, reason: 'the Principal cancelled it' },
        {
          caller: { id: 'operator-1' }
        }
      )
    } finally {
      if (spool !== undefined) process.env.VINAYA_LOG_SPOOL_DIR = spool
    }
    const held = readPauseState(world.runtimeDir, world.task)!
    const escalationId = held.escalationId ?? escalationIdFor(world.task, held.round, held.head)
    return {
      result,
      resolution: readResolution(controlStore, world.task, escalationId),
      effect: readEffect(controlStore, world.task, 'in-flight-comment'),
      cancelled: runRecords(world).events.filter((e) => e.eventName === 'vinaya.run.cancelled')
    }
  }

  it('cancels a run with no runner record as an Engine run, its driver already gone', async () => {
    const world = await pausedWorld()
    const lock = readDriverLock(world.runtimeDir, world.task)
    if (lock !== null) writeDriverLock(world.runtimeDir, world.task, { ...lock, pid: 2 ** 22 + 1 })
    const { result, resolution, effect, cancelled } = await cancelThroughOperator(world)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result).toMatchObject({ outcome: 'uncertain', fencedEffectKeys: ['in-flight-comment'] })
    expect(resolution.status === 'ok' && resolution.value.decision).toBe('cancel')
    expect(effect.status === 'ok' && effect.value.status).toBe('uncertain')
    expect(cancelled).toHaveLength(1)
  }, 60_000)

  it('cancels an Engine run: the shared cancel consumes and fences, and the run’s own watch ends it with no agent left', async () => {
    const world = await pausedWorld()
    recordTaskRunner(world.task, 'vinaya-engine', world.runtimeDir)
    const engine = await startWatchingEngine(root(), world.runtimeDir, world.task)
    writeDriverLock(world.runtimeDir, world.task, {
      pid: engine.engine,
      startedAt: new Date().toISOString(),
      token: 'engine-run'
    })
    expect([alive(engine.engine), alive(engine.agent)]).toEqual([true, true])
    const { result, resolution, effect, cancelled } = await cancelThroughOperator(world)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result).toMatchObject({ outcome: 'uncertain', fencedEffectKeys: ['in-flight-comment'] })
    // One resolution, one fence, one cancelled line: the Engine adds no cancel of its own.
    expect(resolution.status === 'ok' && resolution.value.decision).toBe('cancel')
    expect(effect.status === 'ok' && effect.value.status).toBe('uncertain')
    expect(cancelled).toHaveLength(1)
    // The run read the cancel, released its lock and ended: neither it nor its agent survives.
    expect(readDriverLock(world.runtimeDir, world.task)).toBeNull()
    for (let i = 0; i < 100 && (alive(engine.engine) || alive(engine.agent)); i++)
      await new Promise((r) => setTimeout(r, 20))
    expect([alive(engine.engine), alive(engine.agent)]).toEqual([false, false])
  }, 60_000)

  it('never signals the process a kept Engine lock names, so a reused pid is left alone', async () => {
    const world = await pausedWorld()
    recordTaskRunner(world.task, 'vinaya-engine', world.runtimeDir)
    // A process that is not the Engine run, holding the pid an exited run's kept lock names.
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      env: { ...stripVinayaEnv(), HOME: root() }
    })
    children.push(unrelated.pid!)
    const budget = setTimeout(() => unrelated.kill('SIGKILL'), 30_000)
    budget.unref()
    writeDriverLock(world.runtimeDir, world.task, { pid: unrelated.pid!, startedAt: new Date().toISOString() })
    const { result, resolution } = await cancelThroughOperator(world, { effect: false, stopTimeoutMs: 300 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // Resolved, but this call cannot confirm the run stopped: pending, and the other process is untouched.
    expect(result.result.outcome).toBe('pending')
    expect(resolution.status === 'ok' && resolution.value.decision).toBe('cancel')
    expect(alive(unrelated.pid!)).toBe(true)
  }, 60_000)
})
