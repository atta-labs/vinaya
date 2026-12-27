import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { CONTROL_RUN_RECORDS, touchedSince } from '@harness/kernel/conformance/unit/real-runtime-guard-core'
import {
  acquireOwnership,
  type ControlStoreDeps,
  readCurrentOwnership,
  readEffect,
  readRun,
  writeEffect
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { createEffectExecutor } from '@harness/kernel/effects/effects'
import type { ProcessSnapshot } from '../dispatch/dispatch'
import { START_MARK_ENV, startAlreadyRecorded } from './start-refusal'
import { fenceStartedEffectsAsUncertain } from '../driver/pause-resume'
import {
  BackgroundUnsupportedError,
  ControllerConflictError,
  findLiveBackgroundController,
  findRecordedControllerRun,
  type SpawnedController,
  type StartBackgroundRunDeps,
  startBackgroundRun
} from './task-run-background'
import type { RunTaskInput } from './task-run'

/**
 * `startBackgroundRun` driven entirely with injected deps — a real
 * control-store rooted at a scratch temp directory (the same fault-fixture
 * style `harness/kernel/connectors/checkpoint/control-store/local.test.ts` uses), a
 * recording fake spawn (no real detached process, no real `ps`), and
 * controllable liveness/identity probes. Covers the brief's own Test Plan
 * cases: handle-after-ownership, parent-exit-leaves-controller-alive,
 * status-reattaches, restart-with-no-second-launch, and
 * unsupported-host-refused.
 */

let dir: string
let clock: Date
let nextPid: number
let spawnCalls: Array<{ argv: string[]; opts: { stdioFd: number } }>
let spawnedPids: number[]
let terminated: number[]
let fenced: Array<{ task: number; epoch: number }>
let liveness: Map<number, boolean>
let snapshots: Map<number, ProcessSnapshot | null>

function controlStoreDeps(): ControlStoreDeps {
  return { root: () => dir, now: () => clock, pid: () => 999, hostname: () => 'test-host' }
}

function fakeSpawn(argv: string[], opts: { stdioFd: number }): SpawnedController {
  spawnCalls.push({ argv, opts })
  const pid = nextPid++
  spawnedPids.push(pid)
  liveness.set(pid, true)
  snapshots.set(pid, { ppid: 1, startedAt: `started-${pid}`, command: 'node' })
  return {
    pid,
    unref: () => {},
    on: () => {}
  }
}

function makeDeps(overrides: Partial<StartBackgroundRunDeps> = {}): StartBackgroundRunDeps {
  const controlStore = controlStoreDeps()
  return {
    resolveIssue: async (input: RunTaskInput) => ('issue' in input ? input.issue : 42),
    controlStore,
    isPidAlive: (pid: number) => liveness.get(pid) ?? false,
    getProcessSnapshot: (pid: number) => snapshots.get(pid) ?? null,
    captureSettledChildSnapshot: (pid: number) => snapshots.get(pid) ?? null,
    matchesCapturedIdentity: (record, snapshot) => {
      if (record.childStartedAt !== null && record.childStartedAt !== snapshot.startedAt) return false
      if (record.childCommand !== null && record.childCommand !== snapshot.command) return false
      return true
    },
    terminateChild: (pid: number) => {
      terminated.push(pid)
      liveness.set(pid, false)
    },
    fenceStartedEffects: (task: number, epoch: number) => {
      fenced.push({ task, epoch })
      return fenceStartedEffectsAsUncertain(task, epoch, controlStore)
    },
    spawnDetached: fakeSpawn,
    resolveLoopLogPath: async (task: number) => join(dir, `${task}.log`),
    checkHostSupervisionCapability: () => ({ supported: true }),
    waitForStartup: async () => {},
    ...overrides
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'task-run-background-test-'))
  clock = new Date('2026-09-15T00:00:00.000Z')
  nextPid = 5000
  spawnCalls = []
  spawnedPids = []
  terminated = []
  fenced = []
  liveness = new Map()
  snapshots = new Map()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('startBackgroundRun', () => {
  it('returns a durable run handle only after the control store records ownership', async () => {
    const deps = makeDeps()
    const handle = await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)

    expect(handle.task).toBe(42)
    expect(handle.epoch).toBe(1)
    expect(handle.runId).toBe('bg-42-1')
    expect(spawnedPids).toEqual([handle.pid])
    expect(handle.host).toBe('test-host')
    expect(handle.logPath).toBe(join(dir, '42.log'))

    // The handle is never a promise on trust — the record it names is
    // actually on disk, under the epoch actually acquired.
    const ownership = readCurrentOwnership(deps.controlStore, 42)
    expect(ownership.epoch).toBe(1)
    const run = readRun(deps.controlStore, 42, handle.runId)
    expect(run.status).toBe('ok')
    if (run.status === 'ok') {
      expect(run.value.pid).toBe(handle.pid)
      expect(run.value.childStartedAt).toBe(`started-${handle.pid}`)
      expect(run.value.childCommand).toBe('node')
    }
  })

  it('refuses a detached child that exits before startup readiness', async () => {
    const deps = makeDeps({
      waitForStartup: async () => {
        liveness.set(5000, false)
      }
    })
    await expect(startBackgroundRun({ issue: 42, agent: 'codex' }, deps)).rejects.toThrow(
      /exited before startup readiness/
    )
  })

  it('spawns a detached, self-reinvoking child and returns without waiting on it — the parent exiting never terminates the controller', async () => {
    const deps = makeDeps()
    const handle = await startBackgroundRun({ tranche: 'control-store-v1', n: 7, agent: 'codex' }, deps)

    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0]?.argv).toEqual(['task', 'run', 'control-store-v1', '7', '--agent', 'codex'])
    // `spawnDetached`'s own fake never emits an exit or a completion signal,
    // and `startBackgroundRun` still resolved — nothing in this function's
    // own control flow awaits the child's lifecycle once it is launched and
    // its identity is durably recorded.
    expect(spawnedPids).toEqual([handle.pid])
    expect(liveness.get(handle.pid)).toBe(true)
  })

  // issue-661, round 3 (O1 BLOCKER): the detached child re-parses argv from
  // scratch — an explicit --model given to startBackgroundRun must reach
  // that argv, or the operator's choice is silently lost to the
  // class-mapped/vendor-default model the child resolves on its own.
  it('forwards an explicit --model into the detached child argv', async () => {
    const deps = makeDeps()
    await startBackgroundRun({ tranche: 'control-store-v1', n: 7, agent: 'codex', model: 'claude-opus-5' }, deps)

    expect(spawnCalls[0]?.argv).toEqual([
      'task',
      'run',
      'control-store-v1',
      '7',
      '--agent',
      'codex',
      '--model',
      'claude-opus-5'
    ])
  })

  it('omits --model from the detached child argv when none was given', async () => {
    const deps = makeDeps()
    await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)

    expect(spawnCalls[0]?.argv).toEqual(['task', 'run', '--issue', '42', '--agent', 'claude'])
  })

  it('a repeated background start while the controller is still live reattaches to the SAME run rather than starting another', async () => {
    const deps = makeDeps()
    const first = await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)
    const second = await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)

    expect(second).toEqual(first)
    expect(spawnCalls).toHaveLength(1)

    // `task status`'s own reads (O2) find the identical identity.
    const recorded = findRecordedControllerRun(42, {
      root: deps.controlStore.root,
      hostname: deps.controlStore.hostname,
      isPidAlive: deps.isPidAlive
    })
    expect(recorded).toEqual({ pid: first.pid, startedAt: first.startedAt })
    const live = findLiveBackgroundController(42, {
      root: deps.controlStore.root,
      hostname: deps.controlStore.hostname,
      isPidAlive: deps.isPidAlive,
      getProcessSnapshot: deps.getProcessSnapshot,
      matchesCapturedIdentity: deps.matchesCapturedIdentity
    })
    expect(live).toEqual({ pid: first.pid, startedAt: first.startedAt, epoch: first.epoch })
  })

  it('a recorded controller whose process id belongs to a later process is not reported, and an older one is', async () => {
    const deps = makeDeps()
    const first = await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)
    const read = (startedAfterRecord: (pid: number, recordedAt: string) => boolean) =>
      findRecordedControllerRun(42, {
        root: deps.controlStore.root,
        hostname: deps.controlStore.hostname,
        isPidAlive: deps.isPidAlive,
        startedAfterRecord
      })
    const asked: Array<[number, string]> = []
    expect(
      read((pid, at) => {
        asked.push([pid, at])
        return true
      })
    ).toBeNull()
    expect(asked).toEqual([[first.pid, first.startedAt]])
    expect(read(() => false)).toEqual({ pid: first.pid, startedAt: first.startedAt })
    // A pid that no longer answers is never asked about.
    liveness.set(first.pid, false)
    expect(
      read(() => {
        throw new Error('a gone process is not asked')
      })
    ).toBeNull()
  })

  it('a restart after the prior controller crashed fences its unconfirmed effects and acquires a fresh epoch — never a second live launch', async () => {
    const deps = makeDeps()
    const first = await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)

    // The dead controller left one forge write unconfirmed.
    writeEffect(deps.controlStore, 42, first.epoch, 'pause-comment', {
      operation: 'gh pr comment',
      target: 'pr-1',
      inputVersion: 0,
      payloadDigest: 'abc',
      status: 'started',
      recordedAt: clock.toISOString()
    })

    // Simulate the crash: the recorded pid no longer answers.
    liveness.set(first.pid, false)

    const second = await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)

    expect(second.epoch).toBe(2)
    expect(second.pid).not.toBe(first.pid)
    expect(spawnCalls).toHaveLength(2)
    expect(fenced).toEqual([{ task: 42, epoch: 1 }])

    const effect = readEffect(deps.controlStore, 42, 'pause-comment')
    expect(effect.status).toBe('ok')
    if (effect.status === 'ok') expect(effect.value.status).toBe('uncertain')

    // The stale run record is left as historical fact; the fresh one is
    // what `task status`/a further reattach now finds.
    const stale = readRun(deps.controlStore, 42, first.runId)
    expect(stale.status).toBe('ok')
    const fresh = readRun(deps.controlStore, 42, second.runId)
    expect(fresh.status).toBe('ok')
  })

  it('refuses a controller recorded on a different host rather than guessing, naming the real host', async () => {
    const deps = makeDeps()
    await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)

    const otherHostDeps = makeDeps({ controlStore: { ...deps.controlStore, hostname: () => 'other-host' } })
    let thrown: unknown
    try {
      await startBackgroundRun({ issue: 42, agent: 'claude' }, otherHostDeps)
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(ControllerConflictError)
    // The message must name the recorded run's
    // real host ('test-host', where the first start actually ran) — never
    // the composite `background:<host>:<pid>` ownerId string.
    expect((thrown as Error).message).toContain("host 'test-host'")
    expect((thrown as Error).message).not.toContain('background:')
    expect(spawnCalls).toHaveLength(1)
  })

  it('refuses before launching anything on a host this driver cannot supervise', async () => {
    const deps = makeDeps({ checkHostSupervisionCapability: () => ({ supported: false, reason: 'no ps here' }) })

    await expect(startBackgroundRun({ issue: 42, agent: 'claude' }, deps)).rejects.toThrow(BackgroundUnsupportedError)
    expect(spawnCalls).toHaveLength(0)
    expect(readCurrentOwnership(deps.controlStore, 42).epoch).toBe(0)
  })

  describe('the end-of-run guard reads the launched task', () => {
    /** The real launch into a runtime directory of its own; the child is `pid`, which the guard signals for real. */
    async function launchInto(runtime: string, pid: number) {
      const store: ControlStoreDeps = {
        root: () => join(runtime, 'tasks-execution'),
        now: () => new Date(),
        pid: () => process.pid,
        hostname: () => 'test-host'
      }
      const deps = makeDeps({
        controlStore: store,
        resolveLoopLogPath: async (task: number) => join(runtime, 'logs', `${task}.ndjson`),
        spawnDetached: (argv, opts) => {
          const child = fakeSpawn(argv, opts)
          liveness.set(pid, true)
          snapshots.set(pid, { ppid: 1, startedAt: `started-${pid}`, command: 'node' })
          return { ...child, pid }
        }
      })
      return startBackgroundRun({ issue: 42, agent: 'claude' }, deps)
    }

    it('reads the task live while its recorded child runs, and not once the child has ended', async () => {
      const runtime = mkdtempSync(join(tmpdir(), 'task-run-background-guard-'))
      try {
        // The runtime directory's two top folders already exist on a host that has run before.
        mkdirSync(join(runtime, 'logs'))
        mkdirSync(join(runtime, 'tasks-execution'))
        await Bun.sleep(30)
        const since = Date.now()
        const handle = await launchInto(runtime, process.pid)
        // The core's literal folder names equal the real writer's.
        expect(existsSync(join(runtime, 'tasks-execution', '42', ...CONTROL_RUN_RECORDS, `${handle.runId}.json`))).toBe(
          true
        )
        expect(touchedSince(runtime, since, [])).toEqual([])
        // A file written anywhere else is still reported.
        writeFileSync(join(runtime, 'stray'), 'x')
        expect(touchedSince(runtime, since, [])).toEqual(['stray'])
      } finally {
        rmSync(runtime, { recursive: true, force: true })
      }

      const ended = mkdtempSync(join(tmpdir(), 'task-run-background-guard-'))
      try {
        mkdirSync(join(ended, 'logs'))
        mkdirSync(join(ended, 'tasks-execution'))
        await Bun.sleep(30)
        const sinceEnded = Date.now()
        await launchInto(ended, Bun.spawnSync(['true']).pid)
        const found = touchedSince(ended, sinceEnded, [])
        expect(found).toContain(join('tasks-execution', '42', 'control', 'run', 'bg-42-1.json'))
        expect(found).toContain(join('logs', '42.ndjson'))
      } finally {
        rmSync(ended, { recursive: true, force: true })
      }
    })
  })

  it('creates the per-task loop log file the child inherits stdio into', async () => {
    const deps = makeDeps()
    const handle = await startBackgroundRun({ issue: 7, agent: 'claude' }, deps)
    expect(existsSync(handle.logPath)).toBe(true)
    expect(readFileSync(handle.logPath, 'utf8')).toBe('')
  })
})

/**
 * A live driver takes a control-store epoch for each of its effects, and
 * those epochs carry no run record. A background start asks the driver lock
 * first, so a driver mid-post is never overtaken by a fresh epoch.
 */
describe('startBackgroundRun while the task driver is alive', () => {
  const DRIVER_PID = 7777

  function liveDriverDeps(overrides: Partial<StartBackgroundRunDeps> = {}): StartBackgroundRunDeps {
    return makeDeps({ liveDriver: (task: number) => (task === 42 ? { pid: DRIVER_PID } : null), ...overrides })
  }

  function startedEffect(deps: StartBackgroundRunDeps, epoch: number): void {
    writeEffect(deps.controlStore, 42, epoch, 'driver-comment', {
      operation: 'gh pr comment',
      target: 'pr-1',
      inputVersion: 0,
      payloadDigest: 'abc',
      status: 'started',
      recordedAt: clock.toISOString()
    })
  }

  it('takes no epoch, spawns nothing and fences nothing when the current epoch has no run record, and names the driver pid', async () => {
    const deps = liveDriverDeps()
    acquireOwnership(deps.controlStore, 42, 'driver-effect')
    startedEffect(deps, 1)

    let thrown: unknown
    try {
      await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(ControllerConflictError)
    expect((thrown as Error).message).toContain(`pid ${DRIVER_PID}`)
    expect((thrown as Error).message).toContain('vinaya task status')
    expect(readCurrentOwnership(deps.controlStore, 42).epoch).toBe(1)
    expect(spawnCalls).toHaveLength(0)
    expect(fenced).toEqual([])
    const effect = readEffect(deps.controlStore, 42, 'driver-comment')
    expect(effect.status === 'ok' && effect.value.status).toBe('started')
  })

  it('returns the newest recorded run handle when that run controller is live, at an effect epoch above it', async () => {
    const first = await startBackgroundRun({ issue: 42, agent: 'claude' }, makeDeps())
    const deps = liveDriverDeps()
    acquireOwnership(deps.controlStore, 42, 'driver-effect')
    acquireOwnership(deps.controlStore, 42, 'driver-effect')

    const second = await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)

    expect(second).toEqual(first)
    expect(readCurrentOwnership(deps.controlStore, 42).epoch).toBe(3)
    expect(spawnCalls).toHaveLength(1)
    expect(fenced).toEqual([])
  })

  it('refuses rather than fencing when the newest recorded run reads gone', async () => {
    const first = await startBackgroundRun({ issue: 42, agent: 'claude' }, makeDeps())
    liveness.set(first.pid, false)
    const deps = liveDriverDeps()
    startedEffect(deps, 1)

    await expect(startBackgroundRun({ issue: 42, agent: 'claude' }, deps)).rejects.toThrow(
      new RegExp(`pid ${DRIVER_PID}`)
    )
    expect(readCurrentOwnership(deps.controlStore, 42).epoch).toBe(1)
    expect(spawnCalls).toHaveLength(1)
    expect(fenced).toEqual([])
    const effect = readEffect(deps.controlStore, 42, 'driver-comment')
    expect(effect.status === 'ok' && effect.value.status).toBe('started')
  })

  it('starts a new run from the same state when no live driver holds the lock', async () => {
    const deps = makeDeps({ liveDriver: () => null })
    acquireOwnership(deps.controlStore, 42, 'driver-effect')

    const handle = await startBackgroundRun({ issue: 42, agent: 'claude' }, deps)

    expect(handle.epoch).toBe(2)
    expect(spawnCalls).toHaveLength(1)
    expect(readCurrentOwnership(deps.controlStore, 42).epoch).toBe(2)
  })

  it('leaves a driver executor created before the start to post once and record its effect verified at its own epoch', async () => {
    const deps = liveDriverDeps()
    const executor = createEffectExecutor(deps.controlStore, 42, 'driver-effect', () => {})
    const executorEpoch = readCurrentOwnership(deps.controlStore, 42).epoch

    await startBackgroundRun({ issue: 42, agent: 'claude' }, deps).catch((err: unknown) => {
      expect(err).toBeInstanceOf(ControllerConflictError)
    })

    let posts = 0
    const url = executor.execute({
      key: 'driver-comment',
      identity: { operation: 'gh pr comment', target: 'pr-1', inputVersion: 0, payloadDigest: 'abc' },
      poster: () => {
        posts++
        return 'https://example.test/comment/1'
      },
      reconcile: () => ({ outcome: 'absent' })
    })

    expect(url).toBe('https://example.test/comment/1')
    expect(posts).toBe(1)
    expect(readCurrentOwnership(deps.controlStore, 42).epoch).toBe(executorEpoch)
    const effect = readEffect(deps.controlStore, 42, 'driver-comment')
    expect(effect.status === 'ok' && effect.value.status).toBe('verified')
    expect(spawnCalls).toHaveLength(0)
  })
})

describe('a background start on a paused computer', () => {
  const widenings = [undefined, { globs: ['apps/cli'], reason: 'why' }]
  for (const widenSurface of widenings) {
    const form = widenSurface ? 'with a widened Surface' : 'without a widened Surface'
    it(`a paused computer refuses a background start ${form} before anything is prepared`, async () => {
      // A dead controller is on record, so an unpaused start would fence its effects and take the next epoch.
      const first = await startBackgroundRun({ issue: 42, agent: 'claude' }, makeDeps())
      liveness.set(first.pid, false)
      let pause: ReturnType<NonNullable<StartBackgroundRunDeps['hostPause']>> = {
        kind: 'paused' as const,
        pausedBy: 'ada',
        pausedAt: '2026-12-20T10:00:00.000Z',
        reason: 'disk is full'
      }
      let prepared = 0
      const deps = makeDeps({
        hostPause: () => pause,
        resolveIssue: async () => {
          prepared += 1
          return 42
        }
      })
      const input: RunTaskInput = { issue: 42, agent: 'claude', ...(widenSurface ? { widenSurface } : {}) }
      const refused = await startBackgroundRun(input, deps).catch((error: Error) => error.message)
      for (const part of [
        'this computer is paused',
        'by ada',
        '2026-12-20T10:00:00.000Z',
        'disk is full',
        'vinaya pause --lift'
      ]) {
        expect(refused).toContain(part)
      }
      expect(prepared).toBe(0)
      expect(fenced).toEqual([])
      expect(readCurrentOwnership(deps.controlStore, 42).epoch).toBe(first.epoch)
      expect(spawnedPids).toEqual([first.pid])
      expect(readRun(deps.controlStore, 42, 'bg-42-2').status).toBe('absent')

      pause = null
      const started = await startBackgroundRun(input, deps)
      expect(started.epoch).toBe(first.epoch + 1)
      expect(spawnedPids).toEqual([first.pid, started.pid])
    })
  }
})

describe('a background start of a labelled task', () => {
  const widenings = [undefined, { globs: ['apps/cli'], reason: 'why' }]
  for (const widenSurface of widenings) {
    const form = widenSurface ? 'with a widened Surface' : 'without a widened Surface'
    it(`hold label: a background start ${form} is refused before anything is prepared`, async () => {
      // A dead controller is on record, so an unheld start would fence its effects and take the next epoch.
      const first = await startBackgroundRun({ issue: 42, agent: 'claude' }, makeDeps())
      liveness.set(first.pid, false)
      let hold: ReturnType<NonNullable<StartBackgroundRunDeps['taskHold']>> = {
        kind: 'held',
        setBy: 'ada',
        setAt: '2026-12-20T10:00:00Z'
      }
      let prepared = 0
      const deps = makeDeps({
        findTaskIssue: () => 42,
        taskHold: () => hold,
        resolveIssue: async () => {
          prepared += 1
          return 42
        }
      })
      const input: RunTaskInput = { issue: 42, agent: 'claude', ...(widenSurface ? { widenSurface } : {}) }
      const refused = await startBackgroundRun(input, deps).catch((error: Error) => error.message)
      expect(refused).toContain('Issue #42 carries the label `vinaya/blocked`, set by ada')
      expect(prepared).toBe(0)
      expect(fenced).toEqual([])
      expect(readCurrentOwnership(deps.controlStore, 42).epoch).toBe(first.epoch)
      expect(spawnedPids).toEqual([first.pid])
      expect(readRun(deps.controlStore, 42, 'bg-42-2').status).toBe('absent')

      hold = null
      const started = await startBackgroundRun(input, deps)
      expect(started.epoch).toBe(first.epoch + 1)
      expect(spawnedPids).toEqual([first.pid, started.pid])
    })
  }
})

describe('a background start whose child ends before startup readiness', () => {
  async function refusalOf(childRecords: boolean): Promise<unknown> {
    const deps = makeDeps({
      spawnDetached: (argv, opts) => {
        if (childRecords) writeFileSync(process.env[START_MARK_ENV] as string, '')
        return fakeSpawn(argv, opts)
      },
      waitForStartup: async () => {
        liveness.set(5000, false)
      }
    })
    return startBackgroundRun({ issue: 42, agent: 'codex' }, deps).catch((error: unknown) => error)
  }

  it('is marked recorded only when the child recorded its own start', async () => {
    expect(startAlreadyRecorded(await refusalOf(true))).toBe(true)
    expect(startAlreadyRecorded(await refusalOf(false))).toBe(false)
    expect(process.env[START_MARK_ENV]).toBeUndefined()
  })
})
