import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeDriverLock } from '../standalone/dev-review-loop/pause-resume'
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
import { resumeContinuation } from './resume'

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
})
