import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  BATCH_EXIT,
  type BatchControllerDeps,
  createBatchController,
  chooseTaskLaunch,
  classifyEnding,
  classifyStartRefusal,
  createBatchStartHandler,
  defaultBatchReadDeps,
  LaunchChoiceRefused,
  createLaunchChooser,
  describeDispatch,
  createForgeReaders,
  createCommentTimeReader,
  defaultReadRulings,
  readTaskIssueSelection,
  type ForgeCommands,
  type ForgeTaskReading,
  type TaskIssueSelection,
  OUTSIDE_RUN_DETAIL,
  type PreparedHandover,
  pullRequestStateOf,
  readRunOnThisHost,
  readCheckoutDigest,
  runBatchProcess
} from './batch-controller'
import { execFileSync, spawnSync } from 'node:child_process'
import { formatAgentLine } from '@harness/kernel/adapters/agents/agent-line'
import { runPath } from '@harness/kernel/run-paths'
import { BATCH_SOURCE_ORIGIN_ENV, batchSourceOrigin, replacementCommand } from './batch-run'
import { decideBatch, NO_RUN } from './batch-eligibility'
import type { RoomReaders } from './free-space'
import { createTaskStartHandler, pruneDeadStartClaims } from './start'
import type { BatchRunReading } from './batch-eligibility'
import {
  type BatchRecord,
  type BatchTask,
  dispatchClaimPath,
  readDispatchClaim,
  readStartRefusal,
  readStopContinuations,
  recordBatch,
  recordDispatchClaim
} from './batch-record'
import type { LaunchOptions, StartRecord, TaskStartDeps } from './start'
import {
  type PauseState,
  pauseMarker,
  pauseStatePath,
  writeDriverLock,
  writePauseState
} from '../driver/pause-resume.js'
import { engineRateLimitPauseDetail, usageLimitPauseDetail } from '../driver/round-assess.js'
import { markStartRecorded } from './start-refusal'
import type { ForgeTrancheSource } from '@harness/workflow/tools/sources/forge-adapter'
import { createOtherLoops, createPlanReader, type OpenIssue } from './batch-queue'
import { EVERY_PLAN_BATCH } from './batch-record'
import { runWaitPath } from './run-wait'

const repo = { owner: 'acme', repo: 'widgets' }
const tranche = 'published-plan'
const ISSUES: Record<string, number> = { '1': 101, '2': 102, '3': 103, '9': 9_000_009 }

let runtimeDir: string

beforeEach(() => {
  runtimeDir = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-controller-'))
})

afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

function makeBatch(
  tasks: { id: string; dependsOn?: string[]; conflictsWith?: string[] }[],
  capacity = 2,
  options: { model?: string; effort?: 'high' } = {}
): BatchRecord {
  return recordBatch(runtimeDir, repo, { tranche, agent: 'claude', capacity, ...options }, [
    ...tasks.map(({ id, dependsOn = [], conflictsWith = [] }) => ({
      id,
      issue: ISSUES[id] as number,
      dependsOn,
      conflictsWith
    }))
  ])
}

type Fixture = {
  launches: { ref: unknown; agent: string; issue: number }[]
  launchOptions: LaunchOptions[]
  claimedBeforeLaunch: boolean[]
  store: Map<string, StartRecord>
  startDeps: (launchDelayMs?: number) => TaskStartDeps
}

function fixture(): Fixture {
  const launches: Fixture['launches'] = []
  const launchOptions: LaunchOptions[] = []
  const claimedBeforeLaunch: boolean[] = []
  const store = new Map<string, StartRecord>()
  return {
    launches,
    launchOptions,
    claimedBeforeLaunch,
    store,
    startDeps: (launchDelayMs = 0) => ({
      repoRoot: () => '/checkout',
      store: {
        existing: (id) => store.get(id) ?? null,
        claim: (record) => {
          const held = store.get(record.requestId)
          if (held) return { claimed: false, record: held }
          store.set(record.requestId, record)
          return { claimed: true, record }
        },
        update: (record) => {
          store.set(record.requestId, record)
        },
        release: (id) => {
          store.delete(id)
        }
      },
      agent: () => 'codex',
      resolveIssue: (ref) => ('id' in ref ? (ISSUES[ref.id] ?? null) : ref.issue),
      issueFacts: () => ({ kind: 'issue', open: true, tranche: null }),
      isRunAlive: () => false,
      loopState: () => ({ kind: 'no_driver' }),
      pauseDisposition: () => 'none',
      heldAgent: () => null,
      resume: async () => ({ ok: false as const, error: { kind: 'precondition' as const, message: 'unused' } }),
      rulingPlacement: () => null,
      isPidAlive: () => false,
      processSnapshot: () => null,
      captureChildSnapshot: () => null,
      pruneClaims: () => {},
      launch: async (target) => {
        claimedBeforeLaunch.push(store.size > 0)
        launches.push(target)
        if (launchDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, launchDelayMs))
        return { status: 'confirmed', pid: null }
      },
      now: () => '2026-12-15T00:00:00.000Z'
    })
  }
}

function controllerFor(
  batch: BatchRecord,
  fx: Fixture,
  overrides: Partial<BatchControllerDeps> = {},
  launchDelayMs = 0
) {
  const startHandler = createBatchStartHandler(batch, fx.startDeps(launchDelayMs), (options) => {
    fx.launchOptions.push(options)
    return fx.startDeps(launchDelayMs).launch
  })
  // The fixture's launch closes over its own deps object; route every launch through one shared list.
  const deps: BatchControllerDeps = {
    runtimeDir,
    repo,
    readForge: async (_, tasks) =>
      new Map(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])),
    readOutsideMerged: async () => false,
    readRun: () => NO_RUN,
    launchedProcessAlive: () => false,
    engineRunInFlight: () => false,
    startHandler,
    sleep: async () => {},
    ...overrides
  }
  return createBatchController(batch, deps)
}

describe('batch controller dispatch', () => {
  test('starts two independent tasks in parallel at capacity two, with a claim written before each launch', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }, { id: '3' }], 2, { model: 'test-model', effort: 'high' })
    const claimBeforeLaunch: boolean[] = []
    const startDeps = fx.startDeps(20)
    const base = startDeps.launch
    startDeps.launch = async (target, meta) => {
      claimBeforeLaunch.push(
        existsSync(dispatchClaimPath(runtimeDir, { batch: tranche, repo }, (target.ref as { id: string }).id))
      )
      return base(target, meta)
    }
    const controller = createBatchController(batch, {
      runtimeDir,
      repo,
      readForge: async (_, tasks) =>
        new Map<string, ForgeTaskReading>(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])),
      readOutsideMerged: async () => false,
      readRun: () => NO_RUN,
      launchedProcessAlive: () => false,
      engineRunInFlight: () => false,
      startHandler: createBatchStartHandler(batch, startDeps, (options) => {
        fx.launchOptions.push(options)
        return startDeps.launch
      }),
      sleep: async () => {}
    })

    const started = Date.now()
    const { decisions, dispatched } = await controller.tick()
    expect(decisions.map(({ id, disposition }) => [id, disposition.kind])).toEqual([
      ['1', 'ready'],
      ['2', 'ready'],
      ['3', 'waiting_capacity']
    ])
    expect(dispatched.map((outcome) => [outcome.task, outcome.outcome])).toEqual([
      ['1', 'started'],
      ['2', 'started']
    ])
    // Parallel: two 20ms launches finish well under their sum.
    expect(Date.now() - started).toBeLessThan(200)
    expect(fx.launches).toHaveLength(2)
    expect(claimBeforeLaunch).toEqual([true, true])
    // The batch's agent, model and effort reach the launch, not the repository default.
    expect(fx.launchOptions).toEqual([{ model: 'test-model', effort: 'high' }])
    expect(fx.launches.every((launch) => launch.agent === 'claude')).toBe(true)
  })

  test('a repeated tick reconciles through the start handler and launches nothing new', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const controller = controllerFor(batch, fx)
    await controller.tick()
    expect(fx.launches).toHaveLength(2)
    const second = await controller.tick()
    expect(second.dispatched.map((outcome) => outcome.outcome)).toEqual(['already_claimed', 'already_claimed'])
    expect(fx.launches).toHaveLength(2)
  })

  test('two dispatches of one task racing in a batch start one worker', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const controller = controllerFor(batch, fx, {}, 30)
    const task = batch.tasks[0]
    if (!task) throw new Error('fixture has a task')
    const [a, b] = await Promise.all([controller.dispatch(task), controller.dispatch(task)])
    expect(a).toEqual(b)
    expect(fx.launches).toHaveLength(1)
  })

  test('two batch processes for one tranche start one worker', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const first = controllerFor(batch, fx, {}, 30)
    const second = controllerFor(batch, fx, {}, 30)
    const task = batch.tasks[0]
    if (!task) throw new Error('fixture has a task')
    const outcomes = await Promise.all([first.dispatch(task), second.dispatch(task)])
    expect(outcomes.map((outcome) => outcome.outcome).sort()).toEqual(['held_elsewhere', 'started'])
    expect(fx.launches).toHaveLength(1)
    // The lock is released: a later dispatch reconciles through the handler, still one launch.
    expect((await second.dispatch(task)).outcome).toBe('already_claimed')
    expect(fx.launches).toHaveLength(1)
  })

  test('a dispatch reads this host again under the lock and starts nothing when a run appeared', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const task = batch.tasks[0]
    if (!task) throw new Error('fixture has a task')
    const running: BatchRunReading = { ...NO_RUN, recorded: true, driverLive: true }
    const controller = controllerFor(batch, fx, { readRun: () => running })
    expect((await controller.dispatch(task)).outcome).toBe('has_run')
    expect(fx.launches).toHaveLength(0)
  })

  test('a remote branch with no run on this host is held for the Principal and never started', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const controller = controllerFor(batch, fx, {
      readForge: async (_, tasks) =>
        new Map<string, ForgeTaskReading>(
          tasks.map((task) => [
            task.id,
            task.id === '1' ? { pullRequest: 'none', remoteBranch: true } : { pullRequest: 'none', remoteBranch: false }
          ])
        )
    })
    const { decisions, dispatched } = await controller.tick()
    expect(decisions[0]).toEqual({
      id: '1',
      disposition: { kind: 'paused', reason: 'escalation', detail: OUTSIDE_RUN_DETAIL, addressee: 'principal' }
    })
    expect(dispatched.map((outcome) => outcome.task)).toEqual(['2'])
    expect(fx.launches.map((launch) => launch.issue)).toEqual([102])
  })

  test('an open pull request with no run on this host is held, a merged one is not', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const controller = controllerFor(batch, fx, {
      readForge: async () =>
        new Map<string, ForgeTaskReading>([
          ['1', { pullRequest: 'open', remoteBranch: true }],
          ['2', { pullRequest: 'merged', remoteBranch: true }]
        ])
    })
    const { decisions, dispatched } = await controller.tick()
    expect(decisions.map(({ id, disposition }) => [id, disposition.kind])).toEqual([
      ['1', 'paused'],
      ['2', 'merged']
    ])
    expect(dispatched).toEqual([])
  })

  test('a branch this host dispatched itself is not another host', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const forge = { pullRequest: 'none', remoteBranch: false } as ForgeTaskReading
    const controller = controllerFor(batch, fx, { readForge: async () => new Map([['1', forge]]) })
    await controller.tick()
    forge.remoteBranch = true
    const { decisions } = await controller.tick()
    expect(decisions[0]?.disposition.kind).toBe('ready')
    expect(fx.launches).toHaveLength(1)
  })

  test('a dependency on a closed Issue outside the batch counts as merged only when completed', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1', dependsOn: ['#999'] }])
    const waiting = controllerFor(batch, fx, { readOutsideMerged: async () => false })
    expect((await waiting.tick()).decisions[0]?.disposition.kind).toBe('waiting_dependency')
    const merged = controllerFor(batch, fx, { readOutsideMerged: async () => true })
    expect((await merged.tick()).decisions[0]?.disposition.kind).toBe('ready')
  })

  test('a conflict with an outside Issue in flight waits naming it while another ready task starts, and starts once it is not', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1', conflictsWith: ['#999'] }, { id: '2' }], 1)
    let inFlight = true
    const controller = controllerFor(batch, fx, { readOutsideInFlight: async () => inFlight })
    const held = await controller.tick()
    expect(held.decisions.map(({ id, disposition }) => [id, disposition.kind])).toEqual([
      ['1', 'waiting_conflict'],
      ['2', 'ready']
    ])
    expect(held.decisions[0]?.disposition).toEqual({ kind: 'waiting_conflict', siblings: ['#999'] })
    expect(fx.launches.map((launch) => launch.issue)).toEqual([ISSUES['2'] as number])
    inFlight = false
    const released = await controller.tick()
    expect(released.decisions[0]?.disposition.kind).toBe('ready')
  })

  test('a conflict with an outside Issue that is open but not in flight holds nothing, and a failed read holds the task', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1', conflictsWith: ['#999'] }])
    const free = controllerFor(batch, fx, { readOutsideInFlight: async () => false })
    expect((await free.tick()).decisions[0]?.disposition.kind).toBe('ready')
    const failFx = fixture()
    const failing = controllerFor(makeBatch([{ id: '1', conflictsWith: ['#999'] }]), failFx, {
      readOutsideInFlight: async () => {
        throw new Error('code host unavailable')
      }
    })
    const failed = await failing.tick()
    expect(failed.readFailed).toContain('code host unavailable')
    expect(failed.dispatched).toEqual([])
    expect(failFx.launches).toHaveLength(0)
  })

  test('a dependency on an outside Issue still waits for closed as completed, whether or not it is in flight', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1', dependsOn: ['#999'] }])
    const waiting = controllerFor(batch, fx, {
      readOutsideMerged: async () => false,
      readOutsideInFlight: async () => false
    })
    expect((await waiting.tick()).decisions[0]?.disposition.kind).toBe('waiting_dependency')
  })

  test('a dependency edge to a batch Issue waits on that task until its pull request merges', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }])
    const prs = new Map<string, ForgeTaskReading['pullRequest']>([['1', 'none']])
    const controller = controllerFor(batch, fx, {
      readForge: async (_, tasks) =>
        new Map(tasks.map((task) => [task.id, { pullRequest: prs.get(task.id) ?? 'none', remoteBranch: false }]))
    })
    expect((await controller.tick()).decisions.map(({ disposition }) => disposition.kind)).toEqual([
      'ready',
      'waiting_dependency'
    ])
    prs.set('1', 'merged')
    expect((await controller.tick()).decisions.map(({ disposition }) => disposition.kind)).toEqual(['merged', 'ready'])
  })
})

describe('batch controller ending', () => {
  function runFor(pullRequests: Record<string, 'merged' | 'none'>, run: Record<string, BatchRunReading> = {}) {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    return controllerFor(batch, fx, {
      readForge: async (_, tasks) =>
        new Map(tasks.map((task) => [task.id, { pullRequest: pullRequests[task.id] ?? 'none', remoteBranch: false }])),
      readRun: (task) => run[task.id] ?? NO_RUN
    })
  }

  test('exits 0 once every task is merged', async () => {
    expect(await runFor({ '1': 'merged', '2': 'merged' }).run()).toBe(BATCH_EXIT.merged)
  })

  test('exits with its own code when a task is paused', async () => {
    const paused: BatchRunReading = {
      recorded: true,
      driverLive: false,
      publishedRound: null,
      pause: { reason: 'max_rounds', disposition: 'awaiting_ruling' }
    }
    expect(await runFor({ '1': 'merged' }, { '2': paused }).run()).toBe(BATCH_EXIT.paused)
  })

  test('exits with its own code when a task is cancelled and none is paused', async () => {
    const cancelled: BatchRunReading = {
      recorded: true,
      driverLive: false,
      publishedRound: null,
      pause: { reason: 'max_rounds', disposition: 'resolved_cancel' }
    }
    expect(await runFor({ '1': 'merged' }, { '2': cancelled }).run()).toBe(BATCH_EXIT.cancelled)
  })

  test('the three endings and the failure exit with four different codes', () => {
    expect(new Set(Object.values(BATCH_EXIT)).size).toBe(4)
  })

  test('keeps re-reading on its interval until the batch ends', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    let reads = 0
    const sleeps: number[] = []
    const controller = controllerFor(batch, fx, {
      intervalMs: 1234,
      readForge: async () => {
        reads += 1
        return new Map([['1', { pullRequest: reads >= 3 ? 'merged' : 'none', remoteBranch: false }]])
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })
    expect(await controller.run()).toBe(BATCH_EXIT.merged)
    expect(reads).toBe(3)
    expect(sleeps).toEqual([1234, 1234])
  })

  test('a failed code host read leaves the run alive, decides nothing, and the next good read acts as normal', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    let reads = 0
    const lines: string[] = []
    const sleeps: number[] = []
    const controller = controllerFor(batch, fx, {
      intervalMs: 77,
      log: (line) => lines.push(line),
      readForge: async (_, tasks) => {
        reads += 1
        if (reads === 1) throw new Error('gh issue view failed: connection reset')
        return new Map(
          tasks.map((task) => [task.id, { pullRequest: reads >= 3 ? 'merged' : 'none', remoteBranch: false }])
        ) as Map<string, ForgeTaskReading>
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })
    const failed = await controller.tick()
    expect(failed.readFailed).toContain('connection reset')
    expect(failed.decisions).toEqual([])
    expect(failed.dispatched).toEqual([])
    expect(failed.merges).toEqual([])
    expect(failed.completed).toBeNull()
    expect(fx.launches).toHaveLength(0)
    expect(await controller.run()).toBe(BATCH_EXIT.merged)
    expect(fx.launches).toHaveLength(1)
    expect(sleeps).toEqual([77])
    expect(lines.filter((line) => line.includes('code host read failed'))).toEqual([])
  })

  test('run writes one line for a failed read, sleeps the tick interval, and reads again', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    let reads = 0
    const lines: string[] = []
    const sleeps: number[] = []
    const controller = controllerFor(batch, fx, {
      intervalMs: 77,
      log: (line) => lines.push(line),
      readNotPlanned: async () => {
        reads += 1
        if (reads === 1) throw new Error('gh issue view failed: connection reset')
        return false
      },
      readForge: async (_, tasks) =>
        new Map(
          tasks.map((task) => [task.id, { pullRequest: reads >= 2 ? 'merged' : 'none', remoteBranch: false }])
        ) as Map<string, ForgeTaskReading>,
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })
    expect(await controller.run()).toBe(BATCH_EXIT.merged)
    const failures = lines.filter((line) => line.includes('code host read failed'))
    expect(failures).toEqual(['code host read failed: gh issue view failed: connection reset'])
    expect(sleeps[0]).toBe(77)
    // The failed tick started nothing; the good tick after it started the ready task once.
    expect(fx.launches).toHaveLength(1)
  })

  test('a batch that never read the code host and is not signed in stops with the sign-in step, starting nothing', async () => {
    const fx = fixture()
    let sleeps = 0
    const controller = controllerFor(makeBatch([{ id: '1' }]), fx, {
      readForge: async () => {
        throw new Error('To get started with GitHub CLI, please run:  gh auth login')
      },
      sleep: async () => {
        if (++sleeps > 2) throw new Error('kept waiting')
      }
    })
    await expect(controller.run()).rejects.toThrow('not signed in, so the batch cannot start')
    expect(sleeps).toBe(0)
    expect(fx.launches).toHaveLength(0)
  })

  describe('pacing of code host reads', () => {
    const running: BatchRunReading = { recorded: true, driverLive: true, publishedRound: null, pause: null }
    const INTERVAL = 30_000
    const START = Date.parse('2026-12-16T00:00:00.000Z')

    /** A batch of one running task on a fake clock: `sleep` records each wait and advances the clock. */
    function paced(options: {
      stopAfterReads: number
      forge?: (read: number) => Promise<ReadonlyMap<string, ForgeTaskReading>>
      run?: () => BatchRunReading
      readRateLimitReset?: () => Promise<number | null>
      onSleep?: (clock: number) => void
    }) {
      const fx = fixture()
      const batch = makeBatch([{ id: '1' }])
      const stop = new AbortController()
      const state = { clock: START, readAt: [] as number[], sleeps: [] as number[], lines: [] as string[] }
      const controller = controllerFor(batch, fx, {
        intervalMs: INTERVAL,
        now: () => new Date(state.clock),
        log: (line) => state.lines.push(line),
        readRun: () => options.run?.() ?? running,
        readRateLimitReset: options.readRateLimitReset,
        readForge: async (_, tasks) => {
          state.readAt.push(state.clock)
          if (options.forge) return options.forge(state.readAt.length)
          return new Map(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])) as Map<
            string,
            ForgeTaskReading
          >
        },
        sleep: async (ms) => {
          state.sleeps.push(ms)
          state.clock += ms
          options.onSleep?.(state.clock)
          if (state.readAt.length >= options.stopAfterReads) stop.abort()
        }
      })
      return { controller, stop, state, fx }
    }
    const seconds = (state: { readAt: number[] }) => state.readAt.map((at) => (at - START) / 1000)

    test('an unchanged batch reads the code host after 30, 60, 120, 240 and then every 300 seconds', async () => {
      const { controller, stop, state } = paced({ stopAfterReads: 8 })
      expect(await controller.run(stop.signal)).toBe(BATCH_EXIT.failed)
      expect(seconds(state)).toEqual([0, 30, 90, 210, 450, 750, 1050, 1350])
      // This host's run records are read on every tick interval, so no sleep is longer than the interval.
      expect(new Set(state.sleeps)).toEqual(new Set([INTERVAL]))
    })

    test('a run reading that changes between code host reads reads the code host on that tick', async () => {
      let reading = running
      const { controller, stop, state } = paced({
        stopAfterReads: 5,
        run: () => reading,
        onSleep: (clock) => {
          // At 150 seconds, the middle of the 120-second wait that began at 90.
          if (clock === START + 150_000) reading = { ...running, publishedRound: 2 }
        }
      })
      await controller.run(stop.signal)
      expect(seconds(state)).toEqual([0, 30, 90, 150, 180])
    })

    test('a changed summary and a dispatch return the next read to the tick interval', async () => {
      const fx = fixture()
      const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }])
      const stop = new AbortController()
      const readAt: number[] = []
      let clock = START
      const controller = controllerFor(batch, fx, {
        intervalMs: INTERVAL,
        // Task 1 runs throughout; task 2 runs once it was launched.
        readRun: (task) => (task.id === '1' || fx.launches.length > 0 ? running : NO_RUN),
        readForge: async (_, tasks) => {
          readAt.push(clock)
          // Task 1 reads merged from 200 seconds on: that makes task 2 ready, and the tick dispatches it.
          const merged = clock >= START + 200_000
          return new Map(
            tasks.map((task) => [
              task.id,
              { pullRequest: task.id === '1' && merged ? 'merged' : 'none', remoteBranch: false }
            ])
          ) as Map<string, ForgeTaskReading>
        },
        sleep: async (ms) => {
          clock += ms
          if (readAt.length >= 6) stop.abort()
        }
      })
      await controller.run(stop.signal)
      expect(fx.launches).toHaveLength(1)
      // Unchanged reads double the wait (30, 60, 120); the dispatch at 210 and the summary change after it read at 30.
      expect(readAt.map((at) => (at - START) / 1000)).toEqual([0, 30, 90, 210, 240, 270])
    })

    test('a read refused for a rate limit waits until the reported reset plus slack and reads again', async () => {
      const resetEpochSeconds = (START + 200_000) / 1000
      const { controller, stop, state, fx } = paced({
        stopAfterReads: 3,
        readRateLimitReset: async () => resetEpochSeconds,
        forge: async (count) => {
          if (count <= 2) throw new Error('gh: API rate limit already exceeded for user ID 1')
          return new Map([['1', { pullRequest: 'none', remoteBranch: false }]]) as Map<string, ForgeTaskReading>
        },
        run: () => NO_RUN
      })
      expect(await controller.run(stop.signal)).toBe(BATCH_EXIT.failed)
      // The first refusal waits to the reset plus slack; the second reads the same reset, now past: five minutes.
      expect(state.sleeps.slice(0, 2)).toEqual([205_000, 300_000])
      expect(seconds(state)).toEqual([0, 205, 505])
      expect(state.lines.filter((line) => line.includes('rate limit'))).toEqual([
        'code host read refused for a rate limit (gh: API rate limit already exceeded for user ID 1); reading again at 2026-12-16T00:03:25.000Z',
        'code host read refused for a rate limit (gh: API rate limit already exceeded for user ID 1); reading again at 2026-12-16T00:08:25.000Z'
      ])
      // The ready task is dispatched on the first read that works, after both waits.
      expect(fx.launches).toHaveLength(1)
    })

    test('a rate-limit wait is five minutes when no reset is read, and a local change does not end it early', async () => {
      let reading = NO_RUN
      const { controller, stop, state } = paced({
        stopAfterReads: 2,
        run: () => reading,
        readRateLimitReset: async () => {
          throw new Error('no headers')
        },
        forge: async (count) => {
          if (count === 1) throw new Error('GraphQL: API rate limit already exceeded')
          return new Map([['1', { pullRequest: 'none', remoteBranch: false }]]) as Map<string, ForgeTaskReading>
        },
        onSleep: () => {
          reading = running
        }
      })
      await controller.run(stop.signal)
      expect(state.sleeps[0]).toBe(300_000)
      expect(seconds(state)).toEqual([0, 300])
    })

    describe('the budget floor', () => {
      const HOUR = 3_600_000
      /** One running task for one simulated hour; the answer reports `remaining` of 5,000 points, or no budget. */
      async function anHour(agent: 'claude' | 'codex', remaining: number | null, changing = false) {
        const fx = fixture()
        const batch = recordBatch(runtimeDir, repo, { tranche, agent, capacity: 2 }, [
          { id: '1', issue: ISSUES['1'] as number, dependsOn: [], conflictsWith: [] }
        ])
        const stop = new AbortController()
        const state = { clock: START, readAt: [] as number[], lines: [] as string[] }
        let round = 0
        const controller = controllerFor(batch, fx, {
          intervalMs: INTERVAL,
          now: () => new Date(state.clock),
          log: (line) => state.lines.push(line),
          readRun: () => (changing ? { ...running, publishedRound: round } : running),
          // The budget stays low across windows: the first window resets 50 minutes in, the next an hour later.
          readCodeHostBudget: () =>
            remaining === null
              ? null
              : {
                  limit: 5000,
                  remaining,
                  resetAtMs: state.readAt.length < 2 ? START + 50 * 60_000 : START + 110 * 60_000
                },
          readForge: async (_, tasks) => {
            state.readAt.push(state.clock)
            return new Map(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])) as Map<
              string,
              ForgeTaskReading
            >
          },
          sleep: async (ms) => {
            state.clock += ms
            round += changing && state.clock % 120_000 === 0 ? 1 : 0
            if (state.clock >= START + HOUR) stop.abort()
          }
        })
        await controller.run(stop.signal)
        return state
      }

      for (const agent of ['claude', 'codex'] as const) {
        test(`${agent}: below one fifth left, one hour makes two reads and one line, even as a run reading changes`, async () => {
          const state = await anHour(agent, 500, true)
          expect(state.readAt.map((at) => (at - START) / 1000)).toEqual([0, 3005])
          // One line per low-budget stretch: one for each reset, none repeated while a reset is waited for.
          expect(state.lines.filter((line) => line.includes('budget'))).toEqual([
            'code host budget low: 500 of 5000 points left; reading again at 2026-12-16T00:50:05.000Z',
            'code host budget low: 500 of 5000 points left; reading again at 2026-12-16T01:50:05.000Z'
          ])
        })

        test(`${agent}: with 4,000 of 5,000 left the pacing stays what it is`, async () => {
          const state = await anHour(agent, 4000)
          expect(state.readAt.slice(0, 8).map((at) => (at - START) / 1000)).toEqual([
            0, 30, 90, 210, 450, 750, 1050, 1350
          ])
          expect(state.lines.filter((line) => line.includes('budget'))).toEqual([])
        })
      }

      test('an answer with no budget keeps the pacing', async () => {
        const state = await anHour('claude', null)
        expect(state.readAt.slice(0, 5).map((at) => (at - START) / 1000)).toEqual([0, 30, 90, 210, 450])
      })
    })

    test('a read that fails for another reason is read again after the tick interval', async () => {
      const { controller, stop, state } = paced({
        stopAfterReads: 2,
        forge: async (count) => {
          if (count === 1) throw new Error('connection reset')
          return new Map([['1', { pullRequest: 'none', remoteBranch: false }]]) as Map<string, ForgeTaskReading>
        }
      })
      await controller.run(stop.signal)
      expect(seconds(state)).toEqual([0, 30])
    })
  })

  test('a restarted batch whose first read fails reports earlier dispatches on its first good tick and starts none again', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    await controllerFor(batch, fx).tick()
    expect(fx.launches).toHaveLength(1)
    let reads = 0
    const lines: string[] = []
    const restarted = controllerFor(batch, fx, {
      log: (line) => lines.push(line),
      launchedProcessAlive: () => true,
      readForge: async (_, tasks) => {
        reads += 1
        if (reads === 1) throw new Error('boom')
        return new Map(
          tasks.map((task) => [task.id, { pullRequest: reads >= 3 ? 'merged' : 'none', remoteBranch: false }])
        ) as Map<string, ForgeTaskReading>
      }
    })
    expect(await restarted.run()).toBe(BATCH_EXIT.merged)
    expect(lines.filter((line) => line.startsWith('restart: task 1 was dispatched earlier'))).toHaveLength(1)
    expect(fx.launches).toHaveLength(1)
  })

  describe('a run that exited on this host', () => {
    const INTERVAL = 30_000
    const START = Date.parse('2026-12-16T00:00:00.000Z')
    const exited: BatchRunReading = {
      recorded: true,
      driverLive: false,
      publishedRound: null,
      pause: { reason: 'stale_driver', detail: 'the run exited on this host', disposition: 'resolved_resume' }
    }
    const live: BatchRunReading = { recorded: true, driverLive: true, publishedRound: null, pause: null }

    /** One task on a fake clock: `sleep` advances it; `run` reads the record at the current time. */
    function exitedBatch(run: (elapsedMs: number) => BatchRunReading, maxSleeps = 200) {
      const fx = fixture()
      const batch = makeBatch([{ id: '1' }])
      const state = { clock: START, lines: [] as string[], sleeps: 0 }
      const stop = new AbortController()
      const controller = controllerFor(batch, fx, {
        intervalMs: INTERVAL,
        now: () => new Date(state.clock),
        log: (line) => state.lines.push(line),
        readRun: () => run(state.clock - START),
        readForge: async (_, tasks) =>
          new Map(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])) as Map<
            string,
            ForgeTaskReading
          >,
        sleep: async (ms) => {
          state.clock += ms
          state.sleeps += 1
          if (state.sleeps >= maxSleeps) stop.abort()
        }
      })
      return { controller, stop, state }
    }

    test('a task that reads running again within ten minutes keeps the batch alive and says so', async () => {
      const { controller, stop, state } = exitedBatch((elapsed) => (elapsed >= 300_000 ? live : exited), 40)
      expect(await controller.run(stop.signal)).toBe(BATCH_EXIT.failed)
      const waiting = state.lines.filter((line) => line.includes('waiting for a driver'))
      expect(waiting).toEqual([
        'task 1: the run exited on this host; waiting for a driver until 2026-12-16T00:10:00.000Z'
      ])
      expect(state.lines.filter((line) => line.includes('the run is live again'))).toEqual([
        'task 1: the run is live again'
      ])
    })

    test('a task still exited after ten minutes ends the batch with the paused code', async () => {
      const { controller, state } = exitedBatch(() => exited)
      expect(await controller.run()).toBe(BATCH_EXIT.paused)
      expect(state.clock - START).toBeGreaterThanOrEqual(600_000)
      expect(state.lines.filter((line) => line.includes('waiting for a driver'))).toHaveLength(1)
    })

    test('a task that recovers and exits again starts a new grace', async () => {
      const { controller, state } = exitedBatch((elapsed) => (elapsed >= 120_000 && elapsed < 180_000 ? live : exited))
      expect(await controller.run()).toBe(BATCH_EXIT.paused)
      expect(state.lines.filter((line) => line.includes('waiting for a driver'))).toHaveLength(2)
      expect(state.clock - START).toBeGreaterThanOrEqual(180_000 + 600_000)
    })

    test('a task paused for a ruling still ends the batch at once', async () => {
      const awaiting: BatchRunReading = {
        recorded: true,
        driverLive: false,
        publishedRound: null,
        pause: { reason: 'max_rounds', disposition: 'awaiting_ruling' }
      }
      const { controller, state } = exitedBatch(() => awaiting)
      expect(await controller.run()).toBe(BATCH_EXIT.paused)
      expect(state.clock).toBe(START)
      expect(state.lines.filter((line) => line.includes('waiting for a driver'))).toEqual([])
    })
  })

  test('a batch that cannot move exits one', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1', dependsOn: ['#999'] }])
    const lines: string[] = []
    const controller = controllerFor(batch, fx, { log: (line) => lines.push(line) })
    expect(await controller.run()).toBe(BATCH_EXIT.failed)
    expect(lines.join('\n')).toContain('cannot move')
  })
})

describe('pull request state', () => {
  test('merged outranks open outranks closed, and a fork never counts', () => {
    expect(pullRequestStateOf([])).toBe('none')
    expect(pullRequestStateOf([{ state: 'CLOSED' }])).toBe('closed')
    expect(pullRequestStateOf([{ state: 'CLOSED' }, { state: 'OPEN' }])).toBe('open')
    expect(pullRequestStateOf([{ state: 'OPEN' }, { state: 'MERGED' }])).toBe('merged')
    expect(pullRequestStateOf([{ state: 'OPEN', isCrossRepository: true }])).toBe('none')
  })
})

describe('Engine-shaped control store', () => {
  const ENGINE_ISSUE = 9_000_009
  const taskDir = () => join(runtimeDir, 'tasks-execution', String(ENGINE_ISSUE))

  function writeEffect(key: string): void {
    const dir = join(taskDir(), 'control', 'effect')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, `${key}.json`),
      JSON.stringify({
        version: 1,
        kind: 'effect',
        task: ENGINE_ISSUE,
        key,
        operation: 'pr-comment',
        target: 'pr:517',
        inputVersion: 1,
        payloadDigest: 'digest',
        status: 'verified',
        url: 'https://example.test/comment',
        recordedAt: '2026-12-15T00:00:00.000Z'
      }),
      'utf8'
    )
  }

  /** An Engine run's files: a live driver lock, verified verdicts for one head, and a driver log ending at `stage`. */
  function writeEngineRun(stage: string): void {
    mkdirSync(join(taskDir(), 'output'), { recursive: true })
    writeFileSync(
      join(taskDir(), 'driver.pid.json'),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      'utf8'
    )
    writeEffect('1-aaaa1111-reviewer-verdict')
    writeEffect('1-aaaa1111-security-verdict')
    writeEffect('1-aaaa1111-pr-open')
    writeFileSync(
      join(taskDir(), 'output', 'driver.log'),
      `2026-12-15T00:00:00.000Z [stage=${stage} round=1]  # Loop   Round 1: ${stage}.\n`,
      'utf8'
    )
  }

  async function tickOver(stage: string) {
    writeEngineRun(stage)
    const merged: [string, number][] = []
    const controller = controllerFor(makeBatch([{ id: '9' }]), fixture(), {
      readForge: async (_, tasks) =>
        new Map<string, ForgeTaskReading>(
          tasks.map((task) => [task.id, { pullRequest: 'open', remoteBranch: true, openPullRequest: 517 }])
        ),
      readRun: (task, batch) => readRunOnThisHost(task, batch, runtimeDir),
      merge: async (task, pullRequest) => {
        merged.push([task.id, pullRequest])
        return { kind: 'ready_to_merge', head: 'aaaa1111' }
      }
    })
    const { decisions } = await controller.tick()
    return { kind: decisions[0]?.disposition.kind, merged }
  }

  test('a live Engine run waiting for merge reads published and its pull request reaches the merge step', async () => {
    expect(await tickOver('waiting_merge')).toEqual({ kind: 'published', merged: [['9', 517]] })
  })

  test('the same store at the required CI stage reads running and merges nothing', async () => {
    expect(await tickOver('required_ci')).toEqual({ kind: 'running', merged: [] })
  })
})

describe('a draft in the batch', () => {
  const branchOf = (id: string) => `task/${tranche}/${id}`
  type Listed = { state: string; number: number; isDraft?: boolean }
  const draft: Listed = { state: 'OPEN', number: 31, isDraft: true }
  const killed: BatchRunReading = {
    recorded: true,
    driverLive: false,
    publishedRound: null,
    pause: null,
    stopped: true
  }

  /** The real readers over a code host that answers only the node fields the query asks for. Task 1 has a draft. */
  function draftHost() {
    const queries: string[] = []
    const commands: ForgeCommands = {
      gh: async (args) => {
        const query = args.find((arg) => arg.startsWith('query=')) ?? ''
        queries.push(query)
        const repository: Record<string, unknown> = {}
        for (const match of query.matchAll(/p(\d+): pullRequests[^{]*\{ nodes \{ ([^}]*) \}/g)) {
          const fields = (match[2] ?? '').split(' ')
          const nodes = args.includes(`b${match[1]}=${branchOf('1')}`) ? [draft] : []
          repository[`p${match[1]}`] = {
            nodes: nodes.map((pr) => Object.fromEntries(Object.entries(pr).filter(([key]) => fields.includes(key))))
          }
        }
        for (const match of query.matchAll(/i(\d+): issue\(/g)) {
          repository[`i${match[1]}`] = { state: 'OPEN', stateReason: null }
        }
        return JSON.stringify({ data: { repository } })
      },
      listBranches: () => `abc\trefs/heads/${branchOf('1')}\n`
    }
    return { readers: createForgeReaders(repo, commands), queries }
  }

  test('the one query asks for isDraft, and a draft reads as none with no open number', async () => {
    const batch = makeBatch([{ id: '1' }])
    const { readers, queries } = draftHost()
    const forge = await readers.readForge(batch, batch.tasks)
    expect(queries).toHaveLength(1)
    expect(queries[0]).toContain('nodes { state number isCrossRepository isDraft }')
    expect(forge.get('1')).toMatchObject({ pullRequest: 'none', openPullRequest: null, remoteBranch: true })
  })

  test('a task with a draft in the batch is not published and is not offered to the merge step', async () => {
    const batch = makeBatch([{ id: '1' }])
    const merges: number[] = []
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    const controller = controllerFor(batch, fixture(), {
      readForge: draftHost().readers.readForge,
      readRun: () => killed,
      engineRunNotCancelled: () => true,
      merge: async (_, pullRequest) => {
        merges.push(pullRequest)
        throw new Error('a draft was offered to the merge step')
      }
    })
    const { decisions } = await controller.tick()
    expect(merges).toEqual([])
    expect(decisions.map((decision) => decision.disposition.kind)).not.toContain('published')
  })

  test('a stopped run of a task with a draft in the batch is started again', async () => {
    const batch = makeBatch([{ id: '1' }])
    const fx = fixture()
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    const stop = new AbortController()
    let slept = 0
    const controller = controllerFor(batch, fx, {
      readForge: draftHost().readers.readForge,
      readRun: () => killed,
      // Past the ten minutes of its own waiting a batch takes before it starts a stopped run again.
      sleep: async () => {
        slept += 1
        if (slept >= 22) stop.abort()
      }
    })
    await controller.run(stop.signal)
    expect(fx.launches).toHaveLength(1)
  })

  test('a task that conflicts with a draft in the batch waits, also when that run is on another computer', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2', conflictsWith: ['1'] }])
    const fx = fixture()
    const controller = controllerFor(batch, fx, { readForge: draftHost().readers.readForge })
    await controller.tick()
    expect(fx.launches).toEqual([])
  })

  test('a draft in the batch is only an explicit one: a node without the field reads open', () => {
    expect(pullRequestStateOf([{ state: 'OPEN' }])).toBe('open')
    expect(pullRequestStateOf([draft])).toBe('none')
    expect(pullRequestStateOf([draft, { state: 'OPEN' }])).toBe('open')
    expect(pullRequestStateOf([draft, { state: 'MERGED' }])).toBe('merged')
    expect(pullRequestStateOf([draft, { state: 'CLOSED' }])).toBe('closed')
  })
})

describe('the default code host readers', () => {
  type Facts = {
    pullRequests: Record<string, { state: string; number: number; isCrossRepository?: boolean }[]>
    issues: Record<number, { state: string; stateReason: string | null }>
  }

  function fakeCommands(facts: Facts) {
    const calls: string[][] = []
    const commands: ForgeCommands = {
      gh: async (args) => {
        calls.push(args)
        const query = args.find((arg) => arg.startsWith('query=')) ?? ''
        const branch = (index: number) => args.find((arg) => arg.startsWith(`b${index}=`))?.slice(`b${index}=`.length)
        const repository: Record<string, unknown> = {}
        for (const match of query.matchAll(/p(\d+): pullRequests/g)) {
          repository[`p${match[1]}`] = { nodes: facts.pullRequests[branch(Number(match[1])) ?? ''] ?? [] }
        }
        for (const match of query.matchAll(/i(\d+): issue\(number: (\d+)\)/g)) {
          repository[`i${match[1]}`] = facts.issues[Number(match[2])] ?? null
        }
        return JSON.stringify({ data: { repository } })
      },
      listBranches: () => `abc\trefs/heads/task/${tranche}/1\n`
    }
    return { commands, calls }
  }

  const graphql = (calls: string[][]) => calls.filter((args) => args[0] === 'api' && args[1] === 'graphql')

  function batchWithOutside() {
    return recordBatch(runtimeDir, repo, { tranche, agent: 'claude', capacity: 2 }, [
      { id: '1', issue: 101, dependsOn: ['#500'], conflictsWith: [] },
      { id: '2', issue: 102, dependsOn: ['#501'], conflictsWith: ['#500'] },
      { id: '3', issue: 103, dependsOn: [], conflictsWith: [] },
      { id: '9', issue: 9_000_009, dependsOn: ['1'], conflictsWith: [] }
    ])
  }

  const branch = (id: string) => `task/${tranche}/${id}`

  test('the snapshot query asks the rate limit and its answer is kept, from the same one request', async () => {
    const batch = batchWithOutside()
    const { commands, calls } = fakeCommands({ pullRequests: {}, issues: {} })
    const answering: ForgeCommands = {
      ...commands,
      gh: async (args) => {
        const answer = JSON.parse(await commands.gh(args))
        return JSON.stringify({
          data: { ...answer.data, rateLimit: { limit: 5000, remaining: 800, resetAt: '2026-12-16T01:00:00Z' } }
        })
      }
    }
    const readers = createForgeReaders(repo, answering)
    expect(readers.readCodeHostBudget()).toBeNull()
    await readers.readForge(batch, batch.tasks)
    expect(graphql(calls)).toHaveLength(1)
    expect(calls[0]?.find((arg) => arg.startsWith('query='))).toContain('rateLimit { limit remaining resetAt }')
    expect(readers.readCodeHostBudget()).toEqual({
      limit: 5000,
      remaining: 800,
      resetAtMs: Date.parse('2026-12-16T01:00:00Z')
    })
    const bare = createForgeReaders(repo, commands)
    await bare.readForge(batch, batch.tasks)
    expect(bare.readCodeHostBudget()).toBeNull()
  })

  test('one snapshot of four tasks and two outside Issues makes one request, and a settled one makes none', async () => {
    const batch = batchWithOutside()
    const { commands, calls } = fakeCommands({
      pullRequests: {
        [branch('1')]: [{ state: 'MERGED', number: 11 }],
        [branch('2')]: [{ state: 'OPEN', number: 12 }],
        [branch('3')]: [
          { state: 'CLOSED', number: 13 },
          { state: 'MERGED', number: 14, isCrossRepository: true }
        ]
      },
      issues: {
        101: { state: 'CLOSED', stateReason: 'COMPLETED' },
        102: { state: 'OPEN', stateReason: null },
        103: { state: 'CLOSED', stateReason: 'NOT_PLANNED' },
        9000009: { state: 'OPEN', stateReason: null },
        500: { state: 'CLOSED', stateReason: 'COMPLETED' },
        501: { state: 'CLOSED', stateReason: 'NOT_PLANNED' }
      }
    })
    const readers = createForgeReaders(repo, commands)
    const forge = await readers.readForge(batch, batch.tasks)
    expect(graphql(calls)).toHaveLength(1)
    expect(forge.get('1')).toEqual({
      pullRequest: 'merged',
      openPullRequest: null,
      mergedPullRequest: 11,
      remoteBranch: true
    })
    expect(forge.get('2')).toMatchObject({ pullRequest: 'open', openPullRequest: 12, remoteBranch: false })
    expect(forge.get('3')).toMatchObject({ pullRequest: 'closed', mergedPullRequest: null })
    expect(forge.get('9')).toMatchObject({ pullRequest: 'none' })
    expect(await readers.readNotPlanned(103)).toBe(true)
    expect(await readers.readNotPlanned(102)).toBe(false)
    expect(await readers.readNotPlanned(101)).toBe(false)
    expect(await readers.readOutsideMerged(500)).toBe(true)
    expect(await readers.readOutsideMerged(501)).toBe(false)
    expect(calls).toHaveLength(1)

    // Task 1 stays merged and outside Issue 500 stays completed without being asked again.
    const next = await readers.readForge(batch, batch.tasks)
    expect(graphql(calls)).toHaveLength(2)
    const query = graphql(calls)[1]?.find((arg) => arg.startsWith('query=')) ?? ''
    expect(query).not.toContain('issue(number: 101)')
    expect(query).not.toContain('issue(number: 500)')
    expect(query).toContain('issue(number: 501)')
    expect(next.get('1')?.mergedPullRequest).toBe(11)
  })

  test('an outside Issue is in flight with an open pull request on the default branch or its task branch, and never when merely open or closed', async () => {
    const issues: Record<number, object> = {
      600: {
        state: 'OPEN',
        title: '[other] 1 — A',
        labels: { nodes: [{ name: 'vinaya/tranche:other' }] },
        closedByPullRequestsReferences: { nodes: [{ state: 'OPEN', baseRefName: 'main' }] }
      },
      601: {
        state: 'OPEN',
        title: '[other] 2 — B',
        labels: { nodes: [{ name: 'vinaya/tranche:other' }] },
        closedByPullRequestsReferences: { nodes: [] }
      },
      602: {
        state: 'OPEN',
        title: '[other] 3 — C',
        labels: { nodes: [{ name: 'vinaya/tranche:other' }] },
        closedByPullRequestsReferences: { nodes: [{ state: 'OPEN', baseRefName: 'feature' }] }
      },
      603: {
        state: 'OPEN',
        title: 'Backlog idea',
        labels: { nodes: [] },
        closedByPullRequestsReferences: { nodes: [] }
      },
      604: { state: 'CLOSED', stateReason: 'COMPLETED', title: '[other] 4 — D', labels: { nodes: [] } }
    }
    const commands: ForgeCommands = {
      gh: async (args) => {
        const query = args.find((arg) => arg.startsWith('query=')) ?? ''
        const match = /i0: issue\(number: (\d+)\)/.exec(query)
        const answer = match ? (issues[Number(match[1])] ?? null) : null
        return JSON.stringify({ data: { repository: { defaultBranchRef: { name: 'main' }, i0: answer } } })
      },
      listBranches: (prefix) => (prefix === 'refs/heads/task/other/2' ? 'abc\trefs/heads/task/other/2\n' : '')
    }
    const readers = createForgeReaders(repo, commands)
    expect(await readers.readOutsideInFlight(600)).toBe(true)
    expect(await readers.readOutsideInFlight(601)).toBe(true)
    expect(await readers.readOutsideInFlight(602)).toBe(false)
    expect(await readers.readOutsideInFlight(603)).toBe(false)
    expect(await readers.readOutsideInFlight(604)).toBe(false)
  })

  test('a snapshot with every task merged and every outside Issue completed makes no request', async () => {
    const batch = batchWithOutside()
    const merged = Object.fromEntries(
      batch.tasks.map((task, index) => [branch(task.id), [{ state: 'MERGED', number: 20 + index }]])
    )
    const { commands, calls } = fakeCommands({
      pullRequests: merged,
      issues: { 500: { state: 'CLOSED', stateReason: 'COMPLETED' }, 501: { state: 'CLOSED', stateReason: 'COMPLETED' } }
    })
    const readers = createForgeReaders(repo, commands)
    await readers.readForge(batch, batch.tasks)
    expect(graphql(calls)).toHaveLength(1)
    const again = await readers.readForge(batch, batch.tasks)
    expect(await readers.readOutsideMerged(500)).toBe(true)
    expect(await readers.readOutsideMerged(501)).toBe(true)
    expect(calls).toHaveLength(1)
    expect([...again.values()].every((reading) => reading.pullRequest === 'merged')).toBe(true)
  })

  test('an open pull request and an open Issue are asked about again, and a reopened task reads open', async () => {
    const batch = batchWithOutside()
    const facts: Facts = {
      pullRequests: { [branch('2')]: [{ state: 'CLOSED', number: 12 }] },
      issues: { 500: { state: 'OPEN', stateReason: null }, 501: { state: 'OPEN', stateReason: null } }
    }
    const { commands, calls } = fakeCommands(facts)
    const readers = createForgeReaders(repo, commands)
    expect((await readers.readForge(batch, batch.tasks)).get('2')?.pullRequest).toBe('closed')
    facts.pullRequests[branch('2')] = [
      { state: 'CLOSED', number: 12 },
      { state: 'OPEN', number: 15 }
    ]
    expect((await readers.readForge(batch, batch.tasks)).get('2')).toMatchObject({
      pullRequest: 'open',
      openPullRequest: 15
    })
    expect(graphql(calls)).toHaveLength(2)
  })

  test('an Issue the answer does not hold is read on its own, and a failed request rejects', async () => {
    const batch = batchWithOutside()
    const { commands, calls } = fakeCommands({ pullRequests: {}, issues: {} })
    const tracker = createMemoryTracker({ reference: () => '777' })
    await tracker.createTask({ title: 'outside the batch' })
    await tracker.updateTask('777', { state: 'closed', closeReason: 'completed' })
    const readers = createForgeReaders(repo, commands, async () => tracker)
    expect(await readers.readOutsideMerged(777)).toBe(true)
    expect(calls).toHaveLength(0)
    // A number the tracker holds no task for is no answer about its state.
    const absent = createForgeReaders(repo, commands, async () => createMemoryTracker())
    await expect(absent.readOutsideMerged(777)).rejects.toThrow('there is no Issue #777')
    const failing = createForgeReaders(repo, {
      ...commands,
      gh: async () => {
        throw new Error('GraphQL: API rate limit already exceeded')
      }
    })
    await expect(failing.readForge(batch, batch.tasks)).rejects.toThrow('rate limit')
  })
})

describe('the replacement batch process', () => {
  const input = { tranche: 'published-plan', agent: 'codex' as const }

  test('starts with the same tranche, agent, model, effort and capacity, and carries the remote', () => {
    const { argv, env } = replacementCommand(
      '/nonexistent-checkout',
      'https://example.test/acme/widgets.git',
      input,
      { capacity: 3, model: 'm-1', effort: 'high' },
      {}
    )
    expect(argv).toEqual([
      '/nonexistent-checkout/apps/cli/src/index.ts',
      'batch',
      'run',
      'published-plan',
      '--agent',
      'codex',
      '--model',
      'm-1',
      '--effort',
      'high',
      '--capacity',
      '3'
    ])
    expect(env[BATCH_SOURCE_ORIGIN_ENV]).toBe('https://example.test/acme/widgets.git')
  })

  test('leaves out a model and an effort the batch never recorded', () => {
    const { argv } = replacementCommand('/nonexistent-checkout', 'o', input, { capacity: 1 }, {})
    expect(argv).not.toContain('--model')
    expect(argv).not.toContain('--effort')
  })

  test('a replacement reads the remote it was passed, since its checkout has no origin remote', () => {
    const passed = { [BATCH_SOURCE_ORIGIN_ENV]: 'https://example.test/acme/widgets.git' }
    expect(batchSourceOrigin('/nonexistent-checkout', passed)).toBe('https://example.test/acme/widgets.git')
  })
})

describe('moving onto new loop source between ticks', () => {
  const OLD = 'a'.repeat(40)
  const NEW = 'b'.repeat(40)
  const running: BatchRunReading = { recorded: true, driverLive: true, publishedRound: null, pause: null }
  const none = (tasks: readonly { id: string }[], pullRequest: 'none' | 'merged' = 'none') =>
    new Map(tasks.map((task) => [task.id, { pullRequest, remoteBranch: false }])) as Map<string, ForgeTaskReading>

  function prepared(events: string[], code = 3): PreparedHandover {
    return {
      revision: NEW,
      start: async () => {
        events.push('start')
        return code
      },
      dispose: () => events.push('dispose')
    }
  }

  test('a tip that changes after the first tick ends the loop between ticks and names both revisions', async () => {
    const batch = makeBatch([{ id: '1' }])
    const lines: string[] = []
    const events: string[] = []
    let reads = 0
    const controller = controllerFor(batch, fixture(), {
      intervalMs: 10,
      log: (line) => lines.push(line),
      readForge: async (_, tasks) => {
        reads++
        return none(tasks)
      },
      source: {
        runningRevision: () => OLD,
        currentTip: () => (reads >= 1 ? NEW : OLD),
        prepare: () => prepared(events)
      }
    })
    expect(await runBatchProcess(controller)).toBe(3)
    expect(reads).toBe(1)
    expect(events).toEqual(['start', 'dispose'])
    const changed = lines.filter((line) => line.includes('loop source changed'))
    expect(changed).toHaveLength(1)
    expect(changed[0]).toContain(OLD)
    expect(changed[0]).toContain(NEW)
  })

  test('a batch that ends on its own starts no replacement and keeps its exit code', async () => {
    const events: string[] = []
    const controller = controllerFor(makeBatch([{ id: '1' }]), fixture(), {
      intervalMs: 10,
      readForge: async (_, tasks) => none(tasks, 'merged'),
      source: { runningRevision: () => OLD, currentTip: () => NEW, prepare: () => prepared(events) }
    })
    expect(await runBatchProcess(controller)).toBe(BATCH_EXIT.merged)
    expect(events).toEqual([])
  })

  test('a replacement adopting the same record starts no task a second time', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const first = controllerFor(batch, fx, {
      intervalMs: 10,
      readRun: () => (fx.launches.length > 0 ? running : NO_RUN),
      source: { runningRevision: () => OLD, currentTip: () => NEW, prepare: () => prepared([]) }
    })
    await first.run()
    expect(fx.launches).toHaveLength(1)
    const stop = new AbortController()
    let reads = 0
    const second = controllerFor(batch, fx, {
      intervalMs: 10,
      readRun: () => (fx.launches.length > 0 ? running : NO_RUN),
      readForge: async (_, tasks) => {
        if (++reads >= 3) stop.abort()
        return none(tasks)
      }
    })
    await second.run(stop.signal)
    expect(reads).toBeGreaterThanOrEqual(3)
    expect(fx.launches).toHaveLength(1)
  })

  test('a failed tip read, checkout read or preparation writes one line each and the loop keeps ticking', async () => {
    const lines: string[] = []
    const events: string[] = []
    const stop = new AbortController()
    let reads = 0
    let sleeps = 0
    const controller = controllerFor(makeBatch([{ id: '1' }]), fixture(), {
      intervalMs: 10,
      log: (line) => lines.push(line),
      readRun: () => running,
      sleep: async () => {
        if (++sleeps > 200) stop.abort()
      },
      readForge: async (_, tasks) => {
        reads++
        return none(tasks)
      },
      source: {
        runningRevision: () => {
          if (reads === 2) throw new Error('the Engine source checkout is dirty: a.ts')
          return OLD
        },
        currentTip: () => {
          if (reads === 1) throw new Error('ls-remote failed')
          return NEW
        },
        prepare: () => {
          if (reads === 3) throw new Error('could not install the dependencies')
          return prepared(events)
        }
      }
    })
    expect(await runBatchProcess(controller, stop.signal)).toBe(3)
    const failed = lines.filter((line) => line.startsWith('loop source not moved'))
    expect(failed).toHaveLength(3)
    expect(failed[0]).toContain('ls-remote failed')
    expect(failed[1]).toContain('dirty')
    expect(failed[2]).toContain('install')
    expect(reads).toBe(4)
    expect(events).toEqual(['start', 'dispose'])
  })
})

describe('batch per-task agent and model', () => {
  const selections: Record<number, TaskIssueSelection> = {
    101: { header: null },
    102: { header: { agent: 'claude', model: 'opus' } },
    103: { header: { agent: 'codex' } },
    9000009: { header: { agent: 'codex', model: 'gpt-test' } }
  }

  test('starts each task with the agent and model its Issue names, and records them', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }, { id: '3' }, { id: '9' }], 4, {
      model: 'test-model',
      effort: 'high'
    })
    const reads: number[] = []
    const chooseLaunch = createLaunchChooser(batch, (issue) => {
      reads.push(issue)
      return selections[issue] as TaskIssueSelection
    })
    const startDeps = fx.startDeps()
    const controller = createBatchController(batch, {
      runtimeDir,
      repo,
      readForge: async (_, tasks) =>
        new Map<string, ForgeTaskReading>(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])),
      readOutsideMerged: async () => false,
      readRun: () => NO_RUN,
      launchedProcessAlive: () => false,
      engineRunInFlight: () => false,
      chooseLaunch,
      startHandler: createBatchStartHandler(
        batch,
        startDeps,
        (options) => async (target, meta) => {
          fx.launchOptions.push(options)
          return startDeps.launch(target, meta)
        },
        chooseLaunch
      ),
      sleep: async () => {}
    })

    const { dispatched } = await controller.tick()
    expect(dispatched.map((outcome) => outcome.outcome)).toEqual(['started', 'started', 'started', 'started'])
    // Launches run in parallel, so each is matched to its options through the order the launch recorded them in.
    const launched = new Map(fx.launches.map((launch, i) => [launch.issue, [launch.agent, fx.launchOptions[i]]]))
    expect(launched.get(101)).toEqual(['claude', { model: 'test-model', effort: 'high' }])
    expect(launched.get(102)).toEqual(['claude', { model: 'opus', effort: 'high' }])
    expect(launched.get(103)).toEqual(['codex', { model: undefined, effort: 'high' }])
    expect(launched.get(9_000_009)).toEqual(['codex', { model: 'gpt-test', effort: 'high' }])

    // The driver log line and the dispatch claim name each task's agent and model.
    expect(dispatched.map((outcome) => describeDispatch(outcome))).toEqual([
      'dispatch 1: started on claude (model test-model)',
      'dispatch 2: started on claude (model opus)',
      'dispatch 3: started on codex (model default)',
      'dispatch 9: started on codex (model gpt-test)'
    ])
    const scope = { batch: tranche, repo }
    const recorded = ['1', '2', '3', '9'].map((id) => {
      const claim = readDispatchClaim(runtimeDir, scope, id)
      return [claim?.agent, claim?.model]
    })
    expect(recorded).toEqual([
      ['claude', 'test-model'],
      ['claude', 'opus'],
      ['codex', undefined],
      ['codex', 'gpt-test']
    ])

    // A second tick starts nothing and reads no Issue again.
    await controller.tick()
    expect(fx.launches).toHaveLength(4)
    expect([...reads].sort()).toEqual([101, 102, 103, 9_000_009])
  })

  test('never passes the batch model to the other agent, and maps a suggested class for it', () => {
    const batch = {
      agent: 'codex',
      model: 'gpt-batch',
      effort: 'high'
    } as const
    expect(
      chooseTaskLaunch(batch, {
        header: { agent: 'claude' },
        agentClassField: 'Suggested agent-class — mid'
      })
    ).toEqual({
      agent: 'claude',
      launch: { model: 'sonnet', effort: 'high' },
      model: 'sonnet'
    })
    expect(chooseTaskLaunch(batch, { header: { agent: 'claude' } })).toEqual({
      agent: 'claude',
      launch: { model: undefined, effort: 'high' },
      model: undefined
    })
    expect(chooseTaskLaunch(batch, { header: { agent: 'codex' } }).launch.model).toBe('gpt-batch')
    // A class that maps to no model for the other agent leaves the agent's own default.
    const claudeBatch = { agent: 'claude', model: 'opus', effort: 'high' } as const
    expect(
      chooseTaskLaunch(claudeBatch, { header: { agent: 'codex' }, agentClassField: 'Suggested agent-class — mid' })
    ).toEqual({ agent: 'codex', launch: { model: undefined, effort: 'high' }, model: undefined })
    // A model that could be read as a flag is refused.
    expect(() => chooseTaskLaunch(batch, { header: { agent: 'codex', model: '--yolo' } })).toThrow('not a plain model')
    expect(chooseTaskLaunch(batch, { header: null })).toEqual({
      agent: 'codex',
      launch: { model: 'gpt-batch', effort: 'high' },
      model: 'gpt-batch'
    })
  })
})

describe('a refused batch start', () => {
  type Start = Awaited<ReturnType<BatchControllerDeps['startHandler']>>
  const T0 = Date.parse('2026-12-20T00:00:00.000Z')
  const MINUTE = 60_000
  const refused = (kind: 'infrastructure' | 'timeout' | 'precondition', message: string): Start => ({
    ok: false,
    error: { kind, message }
  })
  const exited = (stderr: string) =>
    refused(
      'infrastructure',
      `process exited before its driver confirmed alive (code 1, signal null) — captured stderr:\n${stderr}`
    )
  const started = {
    ok: true,
    result: { started: true, startedAt: '2026-12-20T00:00:00.000Z', requestId: 'request-1' }
  } as unknown as Start

  function heldBatch(
    agent: 'claude' | 'codex',
    answer: () => Start | Promise<Start>,
    extra: Partial<BatchControllerDeps> = {}
  ) {
    const batch = recordBatch(runtimeDir, repo, { tranche, agent, capacity: 1 }, [
      { id: '1', issue: 101, dependsOn: [], conflictsWith: [] }
    ])
    const state = {
      clock: T0,
      updatedAt: '2026-12-19T00:00:00.000Z',
      commit: 'commit-1',
      digest: 'digest-1',
      calls: 0,
      reads: 0,
      reset: null as number | null,
      readAt: [] as number[],
      merged: false
    }
    const make = () =>
      createBatchController(batch, {
        runtimeDir,
        repo,
        now: () => new Date(state.clock),
        readForge: async (_, tasks) => {
          state.reads += 1
          state.readAt.push(state.clock)
          return new Map(
            tasks.map((task) => [
              task.id,
              {
                pullRequest: state.merged ? 'merged' : 'none',
                remoteBranch: false,
                issueUpdatedAt: state.updatedAt,
                defaultBranchCommit: state.commit
              }
            ])
          ) as Map<string, ForgeTaskReading>
        },
        readOutsideMerged: async () => false,
        readRun: () => NO_RUN,
        launchedProcessAlive: () => false,
        engineRunInFlight: () => false,
        readCheckoutDigest: () => state.digest,
        readRateLimitReset: async () => state.reset,
        startHandler: async () => {
          state.calls += 1
          return answer()
        },
        sleep: async () => {},
        ...extra
      })
    return { batch, state, make, controller: make() }
  }

  for (const agent of ['claude', 'codex'] as const) {
    test(`a refusal only a change clears is held for ${agent} until the Issue, the default branch or the checkout changes`, async () => {
      const { state, controller } = heldBatch(agent, () => exited('the Issue premises no longer hold'))
      expect((await controller.tick()).dispatched.map(({ outcome }) => outcome)).toEqual(['refused'])
      expect(state.calls).toBe(1)
      for (let tick = 2; tick <= 6; tick += 1) {
        state.clock += 30_000
        expect((await controller.tick()).dispatched).toEqual([])
        expect(state.reads).toBe(tick)
      }
      expect(state.calls).toBe(1)

      // An older update time is no change; a later one is.
      state.updatedAt = '2026-12-18T00:00:00.000Z'
      await controller.tick()
      expect(state.calls).toBe(1)
      state.updatedAt = '2026-12-19T00:00:01.000Z'
      expect((await controller.tick()).dispatched.map(({ outcome }) => outcome)).toEqual(['refused'])
      expect(state.calls).toBe(2)
      await controller.tick()
      expect(state.calls).toBe(2)

      state.commit = 'commit-2'
      await controller.tick()
      expect(state.calls).toBe(3)
      await controller.tick()
      expect(state.calls).toBe(3)

      state.digest = 'digest-2'
      await controller.tick()
      expect(state.calls).toBe(4)
      await controller.tick()
      expect(state.calls).toBe(4)
    })
  }

  test('a rate limit refusal is tried again at the reported reset, or five minutes later with none', async () => {
    const { state, controller } = heldBatch('claude', () => refused('infrastructure', 'gh: API rate limit exceeded'))
    state.reset = (T0 + 2 * MINUTE) / 1000
    await controller.tick()
    expect(state.calls).toBe(1)
    state.clock = T0 + 2 * MINUTE + 4_000
    await controller.tick()
    expect(state.calls).toBe(1)
    state.clock = T0 + 2 * MINUTE + 5_000
    state.reset = null
    await controller.tick()
    expect(state.calls).toBe(2)
    state.clock += 5 * MINUTE - 1
    await controller.tick()
    expect(state.calls).toBe(2)
    state.clock += 1
    await controller.tick()
    expect(state.calls).toBe(3)
  })

  const backoffs: [string, () => Start][] = [
    ['an unreachable code host', () => exited('error connecting to api.github.com')],
    ['a timeout refusal', () => refused('timeout', 'the start timed out')],
    [
      'a start handler that throws',
      () => {
        throw new Error('the handler broke')
      }
    ]
  ]
  for (const [name, answer] of backoffs) {
    test(`${name} is tried again after one minute, doubling to fifteen`, async () => {
      const { state, controller } = heldBatch('claude', answer)
      let calls = 0
      for (const wait of [1, 2, 4, 8, 15, 15]) {
        await controller.tick()
        calls += 1
        expect(state.calls).toBe(calls)
        state.clock += wait * MINUTE - 1
        await controller.tick()
        expect(state.calls).toBe(calls)
        state.clock += 1
      }
    })
  }

  test('a model the chooser refuses is held until the Issue update time moves, with the handler never called', async () => {
    let chosen = 0
    const { state, controller } = heldBatch('codex', () => started, {
      chooseLaunch: async () => {
        chosen += 1
        throw new LaunchChoiceRefused('the Issue names a model that is not a plain model name: "--yolo"')
      }
    })
    await controller.tick()
    await controller.tick()
    await controller.tick()
    expect([chosen, state.calls]).toEqual([1, 0])
    state.updatedAt = '2026-12-19T00:00:01.000Z'
    await controller.tick()
    expect([chosen, state.calls]).toEqual([2, 0])
  })

  test('a restarted controller over the same records holds the task the same way', async () => {
    const { state, make, controller } = heldBatch('claude', () => exited('write gate refused'))
    await controller.tick()
    const restarted = make()
    await restarted.tick()
    await restarted.tick()
    expect(state.calls).toBe(1)
    state.updatedAt = '2026-12-19T00:00:01.000Z'
    await restarted.tick()
    expect(state.calls).toBe(2)
  })

  test('a start that succeeds removes the record', async () => {
    let answer: Start = exited('stale review record')
    const { state, controller } = heldBatch('claude', () => answer)
    const scope = { batch: tranche, repo }
    await controller.tick()
    expect(readStartRefusal(runtimeDir, scope, '1')?.class).toBe('needs_change')
    answer = started
    state.updatedAt = '2026-12-19T00:00:01.000Z'
    expect((await controller.tick()).dispatched.map(({ outcome }) => outcome)).toEqual(['started'])
    expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
  })

  test('a task that leaves ready loses its record', async () => {
    const { state, controller } = heldBatch('claude', () => exited('write gate refused'))
    const scope = { batch: tranche, repo }
    await controller.tick()
    expect(readStartRefusal(runtimeDir, scope, '1')).not.toBeNull()
    state.merged = true
    await controller.tick()
    expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
  })

  test('the code host wait doubles while a refused start is held', async () => {
    const stop = new AbortController()
    let state: ReturnType<typeof heldBatch>['state'] | undefined
    const held = heldBatch('claude', () => exited('write gate refused'), {
      intervalMs: 30_000,
      sleep: async (ms) => {
        if (!state) return
        state.clock += ms
        if (state.readAt.length >= 4) stop.abort()
      }
    })
    state = held.state
    await held.controller.run(stop.signal)
    expect(held.state.calls).toBe(1)
    expect(held.state.readAt.map((at) => (at - T0) / 1000)).toEqual([0, 30, 60, 120])
  })

  /** What a person is told about a held refusal, recorded by fakes: nothing reaches the code host or the Log. */
  function telling() {
    const told = {
      comments: [] as { issue: number; marker: string; body: string }[],
      asked: [] as { key: string; kind: string; why?: string; decision?: string }[],
      answered: [] as { spanId: string; answer?: string; by: string }[],
      lines: [] as string[],
      postFailures: 0,
      readFailures: 0,
      createdAt: '2026-12-20T00:00:05.000Z',
      reads: 0
    }
    const extra: Partial<BatchControllerDeps> = {
      log: (line) => told.lines.push(line),
      postIssueComment: (issue, marker, body) => {
        if (told.postFailures > 0) {
          told.postFailures -= 1
          throw new Error('gh: could not post')
        }
        told.comments.push({ issue, marker, body })
        return `https://github.com/acme/widgets/issues/${issue}#issuecomment-${900 + told.comments.length}`
      },
      readCommentCreatedAt: async () => {
        told.reads += 1
        if (told.readFailures > 0) {
          told.readFailures -= 1
          throw new Error('gh: could not read')
        }
        return told.createdAt
      },
      askPerson: (record) => told.asked.push(record),
      answerPerson: (record) => told.answered.push(record)
    }
    return { told, extra }
  }

  for (const agent of ['claude', 'codex'] as const) {
    test(`a held refusal on ${agent} is one pause comment and one question, then starts once the Issue changes past the comment`, async () => {
      const { told, extra } = telling()
      let answer: Start = exited('the Issue premises no longer hold\nmore stderr')
      const { state, make, controller } = heldBatch(agent, () => answer, extra)
      const scope = { batch: tranche, repo }
      await controller.tick()
      expect(told.comments).toHaveLength(1)
      expect(told.comments[0]?.marker).toBe(pauseMarker('escalation'))
      expect(told.comments[0]?.issue).toBe(101)
      expect(told.comments[0]?.body).toContain('captured stderr: the Issue premises no longer hold more stderr')
      expect(told.comments[0]?.body).toContain('starts the task again by itself')

      let restarted = controller
      for (let tick = 2; tick <= 11; tick += 1) {
        state.clock += 30_000
        if (tick === 6) restarted = make()
        const { decisions, dispatched } = await restarted.tick()
        expect(dispatched).toEqual([])
        expect(decisions[0]?.disposition).toMatchObject({
          kind: 'paused',
          reason: 'escalation',
          addressee: 'principal',
          startRefused: true
        })
        expect(classifyEnding(decisions)).toBeNull()
      }
      expect(told.comments).toHaveLength(1)
      expect(told.asked).toHaveLength(1)
      expect(told.asked[0]).toMatchObject({ kind: 'authority', why: 'start_refused', decision: 'fix' })
      expect(told.reads).toBe(1)
      expect(state.calls).toBe(1)

      // The Issue's update time the comment caused is no change.
      state.updatedAt = told.createdAt
      await restarted.tick()
      expect(state.calls).toBe(1)
      state.updatedAt = '2026-12-20T00:00:06.000Z'
      answer = started
      expect((await restarted.tick()).dispatched.map(({ outcome }) => outcome)).toEqual(['started'])
      expect(state.calls).toBe(2)
      expect(told.answered).toHaveLength(1)
      expect(told.answered[0]).toMatchObject({ answer: 'started', by: 'batch' })
      expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
      expect((await restarted.tick()).decisions[0]?.disposition.kind).not.toBe('paused')
      expect(told.answered).toHaveLength(1)
    })
  }

  test('the tracker receives the marked Issue refusal once across a restart', async () => {
    const tracker = createMemoryTracker({ reference: () => '101' })
    const { ref } = await tracker.createTask({ title: 'A task' })
    const { extra, told } = telling()
    const observePost = extra.postIssueComment!
    extra.postIssueComment = async (issue, marker, body) => {
      await observePost(issue, marker, body)
      return postTaskComment(String(issue), marker, body, async () => tracker)
    }
    const { controller, make } = heldBatch('claude', () => exited('write gate refused'), extra)
    await controller.tick()
    await make().tick()
    expect(told.comments).toHaveLength(1)
    const { marker, body } = told.comments[0]!
    expect(marker).toBe(pauseMarker('escalation'))
    expect((await tracker.listComments(ref)).map((comment) => comment.body)).toEqual([`${marker}\n${body}\n`])
  })

  test('a comment that fails to post is logged, does not end the batch, and is posted on the next tick', async () => {
    const { told, extra } = telling()
    told.postFailures = 1
    const { controller } = heldBatch('claude', () => exited('write gate refused'), extra)
    const first = await controller.tick()
    expect(told.comments).toHaveLength(0)
    expect(told.lines.filter((line) => line.includes('could not be posted'))).toHaveLength(1)
    expect(told.asked).toHaveLength(1)
    const second = await controller.tick()
    expect(classifyEnding(second.decisions)).toBeNull()
    expect(first.decisions).toHaveLength(1)
    expect(told.comments).toHaveLength(1)
    await controller.tick()
    expect(told.comments).toHaveLength(1)
    expect(told.asked).toHaveLength(1)
  })

  test('a failed read-back starts nothing until it succeeds, and the comment is never posted again', async () => {
    const { told, extra } = telling()
    told.readFailures = 1
    const { state, controller } = heldBatch('claude', () => exited('write gate refused'), extra)
    await controller.tick()
    expect(told.lines.filter((line) => line.includes('creation time could not be read'))).toHaveLength(1)
    state.updatedAt = '2026-12-21T00:00:00.000Z'
    await controller.tick()
    expect(state.calls).toBe(1)
    expect(told.reads).toBe(2)
    await controller.tick()
    expect(state.calls).toBe(2)
    expect(told.comments).toHaveLength(1)
  })

  test('a post that names no comment id counts the Issue update time from the batch clock, so the task can still start', async () => {
    const { told, extra } = telling()
    const post = extra.postIssueComment
    extra.postIssueComment = (issue, marker, body) => {
      post?.(issue, marker, body)
      return ''
    }
    const { state, controller } = heldBatch('claude', () => exited('write gate refused'), extra)
    await controller.tick()
    expect(told.reads).toBe(0)
    state.updatedAt = '2026-12-21T00:00:00.000Z'
    await controller.tick()
    expect(state.calls).toBe(2)
    expect(told.comments).toHaveLength(1)
  })

  test('a rate limit refusal posts nothing, asks nobody and shows no pause', async () => {
    const { told, extra } = telling()
    const { controller } = heldBatch('claude', () => refused('infrastructure', 'gh: API rate limit exceeded'), extra)
    await controller.tick()
    const { decisions } = await controller.tick()
    expect(decisions[0]?.disposition.kind).toBe('ready')
    expect([told.comments.length, told.asked.length]).toEqual([0, 0])
  })

  test('a batch keeps starting and merging its other task while one is paused on a refusal, and ends merged', async () => {
    const batch = recordBatch(runtimeDir, repo, { tranche, agent: 'claude', capacity: 2 }, [
      { id: '1', issue: 101, dependsOn: [], conflictsWith: [] },
      { id: '2', issue: 102, dependsOn: [], conflictsWith: [] }
    ])
    const { told, extra } = telling()
    const world = {
      updatedAt: '2026-12-19T00:00:00.000Z',
      merged: new Set<string>(),
      one: exited('write gate refused')
    }
    const controller = createBatchController(batch, {
      runtimeDir,
      repo,
      readForge: async (_, tasks) =>
        new Map(
          tasks.map((task) => [
            task.id,
            {
              pullRequest: world.merged.has(task.id) ? 'merged' : 'none',
              remoteBranch: false,
              ...(task.id === '1' ? { issueUpdatedAt: world.updatedAt } : {})
            }
          ])
        ) as Map<string, ForgeTaskReading>,
      readOutsideMerged: async () => false,
      readRun: () => NO_RUN,
      launchedProcessAlive: () => false,
      engineRunInFlight: () => false,
      startHandler: async (input) => (new Set(['1']).has((input as { id: string }).id) ? world.one : started),
      sleep: async () => {},
      ...extra
    })
    const first = await controller.tick()
    expect(first.dispatched.map(({ task, outcome }) => `${task} ${outcome}`).sort()).toEqual(['1 refused', '2 started'])
    world.merged.add('2')
    const second = await controller.tick()
    expect(second.decisions.map(({ disposition }) => disposition.kind)).toEqual(['paused', 'merged'])
    expect(classifyEnding(second.decisions)).toBeNull()
    expect(second.completed).toBeNull()
    world.updatedAt = '2026-12-20T00:00:06.000Z'
    world.one = started
    expect((await controller.tick()).dispatched.map(({ outcome }) => outcome)).toEqual(['started'])
    world.merged.add('1')
    const last = await controller.tick()
    expect(last.completed).not.toBeNull()
    expect(classifyEnding(last.decisions)).toBe('merged')
  })

  const STOP = 'run-engine: refresh_failed: the Engine source checkout is dirty: harness/x.ts'
  const sourceRefusal = (clock: string) =>
    exited(`[${clock}] narration line one\n[${clock}] starting the supervisor\n${STOP}\n[${clock}] done`)

  for (const agent of ['claude', 'codex'] as const) {
    test(`a start refused for a source checkout that is not clean on ${agent} posts the stop line once and starts once the digest reads clean`, async () => {
      const { told, extra } = telling()
      let clock = '10:00:01'
      let answer: Start = sourceRefusal(clock)
      const { state, controller } = heldBatch(agent, () => answer, extra)
      await controller.tick()
      expect(told.comments).toHaveLength(1)
      expect(told.comments[0]?.body).toContain(STOP)
      expect(told.comments[0]?.body).not.toContain('10:00:01')
      for (let tick = 2; tick <= 6; tick += 1) {
        state.clock += 30_000
        await controller.tick()
      }
      expect(state.calls).toBe(1)
      // A change that leaves the same file not clean is tried once and adds no comment and no question.
      clock = '10:09:59'
      answer = sourceRefusal(clock)
      state.digest = 'digest-2'
      await controller.tick()
      expect(state.calls).toBe(2)
      await controller.tick()
      expect(state.calls).toBe(2)
      expect(told.comments).toHaveLength(1)
      expect(told.asked).toHaveLength(1)
      // The checkout reads clean: the task starts by itself.
      state.digest = 'digest-3'
      answer = started
      expect((await controller.tick()).dispatched.map(({ outcome }) => outcome)).toEqual(['started'])
      expect(state.calls).toBe(3)
    })
  }

  test('a rate limit line elsewhere in an output that holds a stop line still waits for a time', async () => {
    const { told, extra } = telling()
    const { controller } = heldBatch('claude', () => exited(`gh: API rate limit exceeded\n${STOP}`), extra)
    await controller.tick()
    const { decisions } = await controller.tick()
    expect(decisions[0]?.disposition.kind).toBe('ready')
    expect([told.comments.length, told.asked.length]).toEqual([0, 0])
  })

  test('an output with no runner stop line is kept whole', async () => {
    const { told, extra } = telling()
    const { controller } = heldBatch('claude', () => exited('write gate refused'), extra)
    await controller.tick()
    expect(told.comments[0]?.body).toContain('captured stderr: write gate refused')
  })

  /** What a runtime prints for a program that crashed at its start: source lines, then the error, then the stack. */
  const crash = (error: string, line = 12) =>
    [
      `${line - 2} | import { z } from 'zod'`,
      `${line - 1} | const shape = z.object({})`,
      `${line} | export const parsed = shape.parse(null)`,
      '                        ^',
      error,
      `      at /repo/harness/x.ts:${line}:29`,
      '',
      'Bun v1.3.0 (macOS arm64)'
    ].join('\n')

  /** A start that exited before it was alive, as the start handler words it. */
  const crashedStart = (stderr: string) =>
    refused(
      'infrastructure',
      `task_start: ${tranche}/1 did not confirm alive: process exited before its driver confirmed alive (code 1, signal null) — captured stderr:\n${stderr}`
    )

  test('a program that crashed at its start is told by the task and the error line, with no source line', async () => {
    const { told, extra } = telling()
    const { controller } = heldBatch(
      'claude',
      () => crashedStart(crash('error: first\nTypeError: z.object is not a function')),
      extra
    )
    const first = await controller.tick()
    // The dispatch outcome, which the batch logs, still holds the whole captured text.
    expect((first.dispatched[0] as { message?: string }).message).toContain('import { z }')
    const { decisions } = await controller.tick()
    const disposition = decisions[0]?.disposition as { detail?: string }
    for (const reason of [disposition.detail ?? '', told.comments[0]?.body ?? '']) {
      expect(reason).toContain(`task_start: ${tranche}/1 did not confirm alive`)
      expect(reason).toContain('captured stderr: TypeError: z.object is not a function')
      expect(reason).not.toContain('import { z }')
      expect(reason).not.toContain('error: first')
      expect(reason).not.toContain('at /repo')
    }
  })

  test('the runner stop line still wins over an error line', async () => {
    const { told, extra } = telling()
    const { controller } = heldBatch('claude', () => crashedStart(`${STOP}\n${crash('error: later')}`), extra)
    await controller.tick()
    expect(told.comments[0]?.body).toContain(`The batch could not start this task: ${STOP}\n`)
    expect(told.comments[0]?.body).not.toContain('error: later')
  })

  test('the same crash twice is one refusal, and another error is another', async () => {
    const { told, extra } = telling()
    let answer: Start = crashedStart(crash('error: boom'))
    const { state, controller } = heldBatch('claude', () => answer, extra)
    await controller.tick()
    // The same crash from a source that moved, and so with other source lines.
    answer = crashedStart(crash('error: boom', 40))
    state.digest = 'digest-2'
    await controller.tick()
    expect([state.calls, told.comments.length, told.asked.length]).toEqual([2, 1, 1])
    answer = crashedStart(crash('error: bang', 40))
    state.digest = 'digest-3'
    await controller.tick()
    expect([state.calls, told.comments.length, told.asked.length]).toEqual([3, 2, 2])
  })

  test('two crashes whose messages differ below the header line are two refusals', async () => {
    const { told, extra } = telling()
    const invalid = (field: string) => crash(`ZodError: [\n  {\n    "path": ["${field}"]\n  }\n]`)
    let answer: Start = crashedStart(invalid('agent'))
    const { state, controller } = heldBatch('claude', () => answer, extra)
    await controller.tick()
    answer = crashedStart(invalid('model'))
    state.digest = 'digest-2'
    await controller.tick()
    expect([state.calls, told.comments.length, told.asked.length]).toEqual([2, 2, 2])
    expect(told.comments[1]?.body).toContain('captured stderr: ZodError: [ { "path": ["model"] } ]\n')
    expect(told.comments[1]?.body).not.toContain('at /repo')
  })

  test('captured output with no error line is kept whole', async () => {
    const { told, extra } = telling()
    const { controller } = heldBatch('claude', () => crashedStart(crash('the program gave up')), extra)
    await controller.tick()
    expect(told.comments[0]?.body).toContain("captured stderr: 10 | import { z } from 'zod'")
    expect(readStartRefusal(runtimeDir, { batch: tranche, repo }, '1')?.message).toContain(
      `captured stderr:\n${crash('the program gave up')}`
    )
  })

  test('the checkout digest differs after a tracked change is undone and after an untracked file is removed', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'digest-')))
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
      git('init', '-q')
      writeFileSync(join(dir, 'a.txt'), 'one')
      git('add', '.')
      git('-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'x')
      const clean = readCheckoutDigest(dir)
      writeFileSync(join(dir, 'a.txt'), 'two')
      const changed = readCheckoutDigest(dir)
      expect(changed).not.toBe(clean)
      writeFileSync(join(dir, 'a.txt'), 'one')
      expect(readCheckoutDigest(dir)).toBe(clean)
      writeFileSync(join(dir, 'new.txt'), 'x')
      const untracked = readCheckoutDigest(dir)
      expect(untracked).not.toBe(clean)
      rmSync(join(dir, 'new.txt'))
      expect(readCheckoutDigest(dir)).toBe(clean)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('the classifier still ends a batch paused on a loop pause', () => {
    const paused = { kind: 'paused', reason: 'escalation', addressee: 'principal' } as const
    expect(classifyEnding([{ id: '1', disposition: paused }])).toBe('paused')
    expect(classifyEnding([{ id: '1', disposition: { ...paused, startRefused: true } }])).toBeNull()
  })

  describe('a start that ended after the answer', () => {
    const scope = { batch: tranche, repo }
    const errorPath = () => join(runtimeDir, 'start-errors.log')
    const gone = () => spawnSync('true').pid as number

    /** A start answered as started: its process wrote `text` after whatever the file already held. */
    function slow(text: string, pid: number = gone()): Start {
      const errorFrom = existsSync(errorPath()) ? statSync(errorPath()).size : 0
      appendFileSync(errorPath(), text)
      return {
        ...(started as object),
        launched: { pid, childStartedAt: null, childCommand: null, errorPath: errorPath(), errorFrom }
      } as unknown as Start
    }

    const outcomes = async (controller: ReturnType<typeof createBatchController>) =>
      (await controller.tick()).dispatched.map(({ outcome }) => outcome)

    test('a refusal is kept as needing a change, told once and not started again until the Issue changes', async () => {
      const { told, extra } = telling()
      const { state, make, controller } = heldBatch('claude', () => slow('write gate refused\n'), extra)
      expect(await outcomes(controller)).toEqual(['started'])
      expect(told.comments).toEqual([])
      expect(await outcomes(controller)).toEqual(['refused'])
      expect(readStartRefusal(runtimeDir, scope, '1')?.class).toBe('needs_change')
      expect(told.comments).toHaveLength(1)
      expect(told.comments[0]?.body).toContain('captured stderr: write gate refused')
      const restarted = make()
      for (let tick = 0; tick < 4; tick += 1) {
        state.clock += 30_000
        expect(await outcomes(restarted)).toEqual([])
      }
      expect(state.calls).toBe(1)
      state.updatedAt = '2026-12-20T00:00:06.000Z'
      expect(await outcomes(restarted)).toEqual(['started'])
      expect(state.calls).toBe(2)
      // The same text after the new try adds no comment and no question.
      expect(await outcomes(restarted)).toEqual(['refused'])
      expect([told.comments.length, told.asked.length, told.answered.length]).toEqual([1, 1, 0])
    })

    test('the same output returned at once and then late, with other line clocks, adds no second comment', async () => {
      const { told, extra } = telling()
      // The line forms a task run writes to its error output: a driver line and a runner line.
      const output = (at: string) =>
        `${formatAgentLine('dev-review-loop', 'preparing', { now: new Date(at), unicode: false })}\n` +
        `${new Date(at).toISOString()}  write gate refused`
      let answer: () => Start = () => exited(output('2026-12-20T10:00:01.000Z'))
      const { state, controller } = heldBatch('claude', () => answer(), extra)
      await controller.tick()
      answer = () => slow(`${output('2026-12-20T10:09:59.000Z')}\n`)
      state.digest = 'digest-2'
      expect(await outcomes(controller)).toEqual(['started'])
      expect(await outcomes(controller)).toEqual(['refused'])
      expect([told.comments.length, told.asked.length]).toEqual([1, 1])
    })

    test('the question of a refusal is answered only once the task has a run', async () => {
      const { told, extra } = telling()
      let run: BatchRunReading = NO_RUN
      let processAlive = false
      let answer: () => Start = () => slow('write gate refused\n')
      const { state, controller } = heldBatch('claude', () => answer(), {
        ...extra,
        readRun: () => run,
        launchedProcessAlive: () => processAlive
      })
      await controller.tick()
      await controller.tick()
      answer = () => slow('', process.pid)
      state.updatedAt = '2026-12-20T00:00:06.000Z'
      expect(await outcomes(controller)).toEqual(['started'])
      expect(told.answered).toEqual([])
      // Running by its process alone, then by a start still coming up: neither is a run.
      processAlive = true
      expect((await controller.tick()).decisions[0]?.disposition.kind).toBe('running')
      run = { recorded: true, driverLive: true, publishedRound: null, pause: null, comingUp: true }
      await controller.tick()
      expect(readStartRefusal(runtimeDir, scope, '1')).not.toBeNull()
      expect(told.answered).toEqual([])
      run = { recorded: true, driverLive: true, publishedRound: null, pause: null }
      await controller.tick()
      await controller.tick()
      expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
      expect(told.answered).toHaveLength(1)
      expect(told.answered[0]).toMatchObject({ answer: 'started', by: 'batch' })
    })

    test('a dropped connection waits its time, and nobody is told', async () => {
      const { told, extra } = telling()
      const { state, controller } = heldBatch('claude', () => slow('error connecting to api.github.com\n'), extra)
      await controller.tick()
      expect(await outcomes(controller)).toEqual(['refused'])
      expect(readStartRefusal(runtimeDir, scope, '1')?.class).toBe('transient')
      state.clock += MINUTE - 1
      expect(await outcomes(controller)).toEqual([])
      state.clock += 1
      expect(await outcomes(controller)).toEqual(['started'])
      expect([told.comments.length, told.asked.length]).toEqual([0, 0])
    })

    test('a look an hour later, after another start deleted the start claim, still tells the refusal once', async () => {
      const { told, extra } = telling()
      const pid = gone()
      const claimFile = runPath(runtimeDir, 'unscoped', { area: 'control', file: 'start-request-first.json' })
      const { state, controller } = heldBatch('claude', () => slow('write gate refused\n', pid), {
        ...extra,
        launchedProcessAlive: undefined
      })
      await controller.tick()
      mkdirSync(dirname(claimFile), { recursive: true })
      writeFileSync(
        claimFile,
        JSON.stringify({
          requestId: 'first',
          caller: `batch:${tranche}`,
          target: { tranche, id: '1' },
          startedAt: new Date(state.clock).toISOString(),
          pid
        })
      )
      state.clock += 60 * MINUTE
      expect(pruneDeadStartClaims(runtimeDir, () => new Date(state.clock).toISOString())).toBe(1)
      expect(await outcomes(controller)).toEqual(['refused'])
      await controller.tick()
      expect(told.comments).toHaveLength(1)
      expect(state.calls).toBe(1)
    })

    test('an ended launch without text starts again as before, whatever an earlier start wrote', async () => {
      const { told, extra } = telling()
      writeFileSync(errorPath(), 'write gate refused\n')
      const { state, controller } = heldBatch('claude', () => slow(''), extra)
      await controller.tick()
      expect(await outcomes(controller)).toEqual(['started'])
      expect(state.calls).toBe(2)
      expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
      expect(told.comments).toEqual([])
    })

    test('a live process is never read as an ended start, though its file holds text', async () => {
      const { told, extra } = telling()
      const { state, controller } = heldBatch('claude', () => slow('preparing\n', process.pid), extra)
      await controller.tick()
      expect(await outcomes(controller)).toEqual([])
      expect(state.calls).toBe(1)
      expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
      expect(told.comments).toEqual([])
    })

    test('a recorded run that stopped is not read as a refused start', async () => {
      const { told, extra } = telling()
      let run: BatchRunReading = NO_RUN
      const { controller } = heldBatch('claude', () => slow('the run broke\n'), { ...extra, readRun: () => run })
      await controller.tick()
      run = { recorded: true, driverLive: false, publishedRound: null, pause: null, stopped: true }
      await controller.tick()
      expect(readDispatchClaim(runtimeDir, scope, '1')?.launch).toBeUndefined()
      expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
      expect(told.comments).toEqual([])
    })

    test('a dispatch claim without the new fields is read as before', async () => {
      const { told, extra } = telling()
      writeFileSync(errorPath(), 'write gate refused\n')
      const { batch, state, controller } = heldBatch('claude', () => started, extra)
      recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
      expect(await outcomes(controller)).toEqual(['started'])
      expect(state.calls).toBe(1)
      expect(told.comments).toEqual([])
    })
  })

  test('the classifier sorts a refusal by where it came from and its own text', () => {
    expect(classifyStartRefusal('thrown', 'infrastructure', 'boom')).toBe('backoff')
    expect(classifyStartRefusal('chooser', 'infrastructure', 'API rate limit exceeded')).toBe('needs_change')
    expect(classifyStartRefusal('returned', 'infrastructure', 'secondary rate limit')).toBe('rate_limit')
    expect(classifyStartRefusal('returned', 'timeout', 'slow')).toBe('backoff')
    expect(classifyStartRefusal('returned', 'infrastructure', 'exited\nerror connecting to api.github.com')).toBe(
      'backoff'
    )
    expect(classifyStartRefusal('returned', 'infrastructure', 'exited\nwrite gate refused')).toBe('needs_change')
    expect(classifyStartRefusal('returned', 'precondition', 'the checkout is dirty')).toBe('needs_change')
  })
})

// --- a live paused run ---------------------------------------------------------

const PAUSED_AT = '2026-12-20T00:00:00.000Z'
const ESCALATION = 'escalation-101-2'

function taskFile(name: string): string {
  return join(runtimeDir, 'tasks-execution', '101', 'control', name)
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
}

/** A driver lock naming this test process: a run that is alive. */
function liveDriver(): void {
  writeDriverLock(runtimeDir, 101, { pid: process.pid, startedAt: new Date().toISOString() })
}

function pauseRecord(over: Partial<PauseState> = {}): void {
  writePauseState(runtimeDir, {
    task: 101,
    round: 2,
    head: 'abc123',
    branch: `task/${tranche}/1`,
    prNumber: null,
    reason: 'escalation',
    pausedAt: PAUSED_AT,
    escalationId: ESCALATION,
    ...over
  })
}

function resolution(decision: 'resume' | 'cancel' = 'resume', escalationId: string = ESCALATION): void {
  writeJson(taskFile(join('resolution', `${escalationId}.json`)), {
    version: 1,
    kind: 'resolution',
    task: 101,
    escalationId,
    decision,
    authenticatedBy: 'principal-1',
    authenticatedFrom: '900-9',
    consumedAt: '2026-12-20T01:00:00.000Z'
  })
}

function loopRetries(infrastructureRetries: number): void {
  writeJson(taskFile('loop-state.json'), {
    version: 1,
    kind: 'loop_state',
    task: 101,
    round: 2,
    phase: 'pause',
    pauseReason: 'infrastructure',
    budgets: { mechanicalRetries: 0, reviewRounds: 1, infrastructureRetries },
    heldResult: null,
    deliveredFindings: null,
    recordedAt: PAUSED_AT
  })
}

function engineRestarts(value: unknown): void {
  // The Engine's restarts are kept beside the pause record.
  writeJson(join(dirname(pauseStatePath(runtimeDir, 101)), 'engine-restarts.json'), value)
}

function readLive(): Promise<BatchRunReading> {
  return readRunOnThisHost({ id: '1', issue: 101, dependsOn: [], conflictsWith: [] }, { tranche }, runtimeDir)
}

function usageLimit(agent: 'claude' | 'codex', resetAtMs: number | null): string {
  const limit = { agent, resetAtMs, message: 'limit reached' }
  return usageLimitPauseDetail(limit, Date.parse(PAUSED_AT), { engine: true })
}

describe('a live paused run', () => {
  test('a live paused run reads paused for who must answer, and running once its resolution is written', async () => {
    // A code host call would go through `gh`: this one leaves a mark.
    const called = join(runtimeDir, 'gh-was-called')
    const bin = join(runtimeDir, 'bin')
    writeJson(join(bin, 'gh'), `#!/bin/sh\ntouch '${called}'\nexit 1\n`)
    chmodSync(join(bin, 'gh'), 0o755)
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try {
      liveDriver()
      pauseRecord({ detail: 'choose a name' })
      const run = await readLive()
      expect(run).toMatchObject({
        driverLive: true,
        pausedAt: PAUSED_AT,
        pause: { reason: 'escalation', detail: 'choose a name', disposition: 'awaiting_ruling' }
      })
      const [decision] = decideBatch({
        capacity: 1,
        tasks: [{ id: '1', dependsOn: [], conflictsWith: [], pullRequest: 'none', cancelled: false, run }]
      })
      expect(decision?.disposition).toMatchObject({ kind: 'paused', addressee: 'principal', driverLive: true })

      resolution()
      expect(await readLive()).toMatchObject({ driverLive: true, pause: null })
      expect(existsSync(called)).toBe(false)
    } finally {
      process.env.PATH = path
    }
  })

  const later = Date.parse(PAUSED_AT) + 3_600_000
  const endsByItself: [string, () => void][] = [
    ['no pause record', () => {}],
    ['a pause record that cannot be read', () => writeJson(pauseStatePath(runtimeDir, 101), '{')],
    [
      'a resolved resume',
      () => {
        pauseRecord()
        resolution('resume')
      }
    ],
    [
      'a resolved cancel',
      () => {
        pauseRecord()
        resolution('cancel')
      }
    ],
    [
      'a rate limit, with the budget spent',
      () => {
        const detail = engineRateLimitPauseDetail('REST', null)
        pauseRecord({ reason: 'infrastructure', detail, infrastructureRetries: 9 })
        loopRetries(9)
        engineRestarts({ restarts: 9 })
      }
    ],
    [
      'a code host that did not answer, with the budget spent',
      () =>
        pauseRecord({ reason: 'infrastructure', detail: 'GitHub did not answer: timeout', infrastructureRetries: 9 })
    ],
    [
      'a usage limit with a reset time, with the budget spent',
      () =>
        pauseRecord({
          reason: 'infrastructure',
          detail: usageLimit('claude', later),
          agent: 'claude',
          infrastructureRetries: 9
        })
    ],
    [
      'a usage limit of another agent than the pause records',
      () => pauseRecord({ reason: 'infrastructure', detail: usageLimit('claude', null), agent: 'codex' })
    ]
  ]
  for (const [name, arrange] of endsByItself) {
    test(`a live paused run with ${name} reads running`, async () => {
      liveDriver()
      arrange()
      expect(await readLive()).toMatchObject({ driverLive: true, pause: null })
    })
  }

  test('a live paused run on a usage limit with no reset time is paused inside the retry budget', async () => {
    liveDriver()
    pauseRecord({ reason: 'infrastructure', detail: usageLimit('claude', null), agent: 'claude' })
    expect((await readLive()).pause).toMatchObject({ reason: 'infrastructure', disposition: 'awaiting_ruling' })
  })

  test('a live paused run of any other kind is paused', async () => {
    liveDriver()
    for (const reason of ['escalation', 'max_rounds'] as const) {
      pauseRecord({ reason })
      expect((await readLive()).pause).toMatchObject({ reason })
    }
  })

  const budgeted = [
    'infrastructure',
    'stale_driver',
    'objectives_changed',
    'ruling_posted',
    'brief_superseded',
    'policy_changed'
  ] as const
  const spentBy: [string, (reason: PauseState['reason']) => void][] = [
    ['the pause record', (reason) => pauseRecord({ reason, infrastructureRetries: 5 })],
    [
      'the loop state',
      (reason) => {
        pauseRecord({ reason })
        loopRetries(5)
      }
    ],
    [
      'the Engine restarts',
      (reason) => {
        pauseRecord({ reason })
        engineRestarts({ restarts: 5 })
      }
    ],
    [
      'an unreadable loop state',
      (reason) => {
        pauseRecord({ reason })
        writeJson(taskFile('loop-state.json'), '{')
      }
    ],
    [
      'unreadable Engine restarts',
      (reason) => {
        pauseRecord({ reason })
        engineRestarts('{')
      }
    ]
  ]
  for (const reason of budgeted) {
    test(`a live paused run on ${reason} reads running inside the retry budget`, async () => {
      liveDriver()
      pauseRecord({ reason, infrastructureRetries: 4 })
      loopRetries(4)
      engineRestarts({ restarts: 4 })
      expect((await readLive()).pause).toBeNull()
    })
    for (const [count, spend] of spentBy) {
      test(`a live paused run on ${reason} is paused once the budget is spent by ${count}`, async () => {
        liveDriver()
        spend(reason)
        expect((await readLive()).pause).toMatchObject({ reason, disposition: 'awaiting_ruling' })
      })
    }
  }
})

describe('a batch that waits for the answer', () => {
  test('a chain whose first task is paused and live waits for the answer, then merges it and starts the next', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }])
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    liveDriver()
    pauseRecord()
    const lines: string[] = []
    const waiting = () => lines.filter((line) => line.includes('waits for the answer'))
    const stop = new AbortController()
    let published = false
    let merged = false
    let sleeps = 0
    const controller = controllerFor(batch, fx, {
      readForge: async (_, tasks) =>
        new Map(
          tasks.map((task) => [
            task.id,
            task.id !== '1' || !published
              ? { pullRequest: 'none' as const, remoteBranch: false }
              : merged
                ? { pullRequest: 'merged' as const, remoteBranch: true, mergedPullRequest: 11 }
                : { pullRequest: 'open' as const, remoteBranch: true, openPullRequest: 11 }
          ])
        ),
      readRun: async (task) => {
        if (task.id !== '1') return NO_RUN
        const run = await readLive()
        return published ? { ...run, publishedRound: 2 } : run
      },
      merge: async () => {
        merged = true
        return { kind: 'merged' } as never
      },
      log: (line) => lines.push(line),
      sleep: async () => {
        sleeps += 1
        if (sleeps === 50) {
          expect(waiting()).toHaveLength(1)
          expect(fx.launches).toEqual([])
          // The answer, and later a second pause with the same text.
          resolution()
        }
        if (sleeps === 55) pauseRecord({ pausedAt: '2026-12-20T02:00:00.000Z', escalationId: `${ESCALATION}-2` })
        if (sleeps === 100) {
          expect(waiting()).toHaveLength(2)
          expect(fx.launches).toEqual([])
          resolution('resume', `${ESCALATION}-2`)
          published = true
        }
        if (fx.launches.length > 0 || sleeps === 200) stop.abort()
      }
    })
    await controller.run(stop.signal)
    expect(merged).toBe(true)
    expect(fx.launches.map((launch) => (launch as never as { ref: { id: string } }).ref.id)).toEqual(['2'])
    expect(waiting()).toEqual(
      Array(2).fill(
        'task 1: the batch waits for the answer of the principal to its pause (escalation), and goes on by itself after it'
      )
    )
  })
})

describe('a batch on a paused computer', () => {
  const paused = {
    kind: 'paused' as const,
    pausedBy: 'ada',
    pausedAt: '2026-12-20T10:00:00.000Z',
    reason: 'disk is full'
  }

  test('a paused computer holds the ready tasks of a new batch, which does not end and starts them after the lift', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    let pause: typeof paused | null = paused
    const comments: string[] = []
    const lines: string[] = []
    const stop = new AbortController()
    let sleeps = 0
    const controller = controllerFor(batch, fx, {
      hostPause: () => pause,
      postIssueComment: (_issue, marker) => {
        comments.push(marker)
        return 'https://example.test/c'
      },
      askPerson: () => comments.push('question'),
      log: (line) => lines.push(line),
      sleep: async () => {
        sleeps += 1
        if (sleeps === 20) {
          expect(fx.launches).toEqual([])
          expect(readDispatchClaim(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
          expect(fx.store.size).toBe(0)
          pause = null
        }
        // The lift is a change of this computer's records: the next read follows within one tick interval.
        if (sleeps === 22) stop.abort()
      }
    })
    await controller.run(stop.signal)
    expect(sleeps).toBe(22)
    expect(lines.join('\n')).toContain('1: held: this computer is paused by ada')
    expect(fx.launches).toHaveLength(2)
    expect(comments).toEqual([])
  })

  test('a paused computer continues no stopped run and uses up no continuation', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    let pause: typeof paused | null = paused
    const lines: string[] = []
    const stop = new AbortController()
    let sleeps = 0
    const controller = controllerFor(batch, fx, {
      hostPause: () => pause,
      readRun: () => ({ ...NO_RUN, recorded: true, stopped: true }),
      log: (line) => lines.push(line),
      sleep: async () => {
        sleeps += 1
        if (sleeps === 100) {
          expect(fx.launches).toEqual([])
          expect(readStopContinuations(runtimeDir, { batch: tranche, repo }, '1')).toBe(0)
          pause = null
        }
        if (sleeps === 102) stop.abort()
      }
    })
    await controller.run(stop.signal)
    expect(fx.launches).toHaveLength(1)
    expect(readStopContinuations(runtimeDir, { batch: tranche, repo }, '1')).toBe(1)
  })

  test('a paused computer that appears during a start leaves no kept refusal, comment or question', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    let pause: typeof paused | null = null
    const comments: string[] = []
    const controller = controllerFor(batch, fx, {
      hostPause: () => pause,
      postIssueComment: (_issue, marker) => {
        comments.push(marker)
        return 'https://example.test/c'
      },
      askPerson: () => comments.push('question'),
      startHandler: async () => {
        pause = paused
        return { ok: false, error: { kind: 'precondition', message: 'task_start: this computer is paused' } }
      }
    })
    const { dispatched } = await controller.tick()
    expect(dispatched).toEqual([{ task: '1', outcome: 'held_by_pause' }])
    expect(readStartRefusal(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
    expect(comments).toEqual([])
    expect((await controller.tick()).decisions.map(({ disposition }) => disposition.kind)).toEqual(['held'])
  })
})

describe('a batch with a labelled task', () => {
  const readingsWith =
    (blocked: () => boolean): BatchControllerDeps['readForge'] =>
    async (_, tasks) =>
      new Map<string, ForgeTaskReading>(
        tasks.map((task) => [
          task.id,
          { pullRequest: 'none', remoteBranch: false, ...(task.id === '1' && blocked() ? { blocked: true } : {}) }
        ])
      )

  test('hold label: it is held, the conflicting task starts, nothing is posted, and it starts after the label', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1', conflictsWith: ['#102'] }, { id: '2' }])
    let blocked = true
    const posted: string[] = []
    const lines: string[] = []
    const stop = new AbortController()
    let sleeps = 0
    const controller = controllerFor(batch, fx, {
      readForge: readingsWith(() => blocked),
      postIssueComment: (_issue, marker) => {
        posted.push(marker)
        return 'https://example.test/c'
      },
      askPerson: () => posted.push('question'),
      log: (line) => lines.push(line),
      sleep: async () => {
        sleeps += 1
        if (sleeps === 5) stop.abort()
      }
    })
    await controller.run(stop.signal)
    // The loop went on until it was stopped: a held task never ends the batch.
    expect(sleeps).toBe(5)
    expect(lines.join('\n')).toContain('1: held: Issue #')
    expect(fx.launches.map((launch) => launch.issue)).toEqual([batch.tasks[1]?.issue as number])
    expect(posted).toEqual([])
    expect(readDispatchClaim(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()

    blocked = false
    const later = controllerFor(makeBatch([{ id: '1' }]), fx, { readForge: readingsWith(() => blocked) })
    expect((await later.tick()).dispatched.map((d) => d.outcome)).toEqual(['started'])
  })

  test('hold label: a stopped run of it is not continued and its count stays', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    const stop = new AbortController()
    let sleeps = 0
    const controller = controllerFor(batch, fx, {
      readForge: readingsWith(() => true),
      readRun: () => ({ ...NO_RUN, recorded: true, stopped: true }),
      sleep: async () => {
        sleeps += 1
        if (sleeps === 100) stop.abort()
      }
    })
    await controller.run(stop.signal)
    expect(sleeps).toBe(100)
    expect(fx.launches).toEqual([])
    expect(readStopContinuations(runtimeDir, { batch: tranche, repo }, '1')).toBe(0)
  })

  test('hold label: a label set during a start leaves no claim, kept refusal, comment or question', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const posted: string[] = []
    const startDeps: TaskStartDeps = {
      ...fx.startDeps(),
      taskHold: () => ({ kind: 'held', setBy: 'ada', setAt: null })
    }
    const controller = controllerFor(batch, fx, {
      startHandler: createBatchStartHandler(batch, startDeps, () => startDeps.launch),
      postIssueComment: (_issue, marker) => {
        posted.push(marker)
        return 'https://example.test/c'
      },
      askPerson: () => posted.push('question')
    })
    const { dispatched } = await controller.tick()
    expect(dispatched).toEqual([{ task: '1', outcome: 'held_by_label' }])
    expect(readStartRefusal(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
    expect(readDispatchClaim(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
    expect(fx.store.size).toBe(0)
    expect(posted).toEqual([])
  })

  test('hold label: a start that cannot read the labels leaves no claim', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const startDeps: TaskStartDeps = {
      ...fx.startDeps(),
      taskHold: () => ({ kind: 'unreadable', detail: 'no answer' })
    }
    const controller = controllerFor(batch, fx, {
      startHandler: createBatchStartHandler(batch, startDeps, () => startDeps.launch)
    })
    const { dispatched } = await controller.tick()
    expect(dispatched.map((d) => d.outcome)).toEqual(['refused'])
    expect(readDispatchClaim(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
    expect(fx.launches).toEqual([])
  })

  test('hold label: a published task with the label is still merged', async () => {
    const batch = makeBatch([{ id: '1' }])
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    const merged: number[] = []
    const controller = controllerFor(batch, fixture(), {
      readForge: async () =>
        new Map<string, ForgeTaskReading>([
          ['1', { pullRequest: 'open', openPullRequest: 41, remoteBranch: true, blocked: true }]
        ]),
      readRun: () => ({ ...NO_RUN, recorded: true, publishedRound: 1 }),
      merge: async (_, pullRequest) => {
        merged.push(pullRequest)
        return { kind: 'merged' } as never
      }
    })
    await controller.tick()
    expect(merged).toEqual([41])
  })

  test('hold label: the snapshot takes the label from its one request', async () => {
    const batch = makeBatch([{ id: '1' }])
    const askedWith = async (labels: string[]) => {
      let requests = 0
      const readers = createForgeReaders(repo, {
        gh: async () => {
          requests += 1
          return JSON.stringify({
            data: {
              repository: {
                defaultBranchRef: { name: 'main' },
                p0: { nodes: [] },
                i0: { state: 'OPEN', labels: { nodes: labels.map((name) => ({ name })) } }
              }
            }
          })
        },
        listBranches: () => ''
      })
      const forge = await readers.readForge(batch, batch.tasks)
      return { requests, blocked: forge.get('1')?.blocked === true }
    }
    expect(await askedWith(['vinaya/blocked'])).toEqual({ requests: 1, blocked: true })
    expect(await askedWith(['bug'])).toEqual({ requests: 1, blocked: false })
  })
})

const GB = 1_000_000_000
const GIB = 1024 ** 3

/** Room readers over amounts a test moves. */
function roomOf(amounts: { disk: number; memory: number | null }): RoomReaders {
  return {
    disk: () => ({ free: { bytes: amounts.disk, folder: '/repo' }, unread: [] }),
    memory: async () => ({ availableBytes: amounts.memory, totalBytes: 36 * GIB })
  }
}

const roomLines = (lines: readonly string[]) =>
  lines.filter((line) => /^(holding starts|there is room again|could not read)/.test(line))

describe('room check of a real batch', () => {
  function real(amounts: { disk: number; memory: number }) {
    const asked: string[] = []
    const deps = defaultBatchReadDeps({ runtimeDir, repo }, undefined, {
      statfs: (path) => {
        asked.push(path)
        return { bsize: 1, bavail: amounts.disk }
      },
      availableMemory: async () => amounts.memory,
      totalMemory: () => 36 * GIB
    })
    return { asked, deps }
  }

  test('the dependencies a real batch is built from carry both readers, over the repository and runtime folders', () => {
    const { asked, deps } = real({ disk: 100 * GB, memory: 20 * GIB })
    expect(typeof deps.room?.disk).toBe('function')
    expect(typeof deps.room?.memory).toBe('function')
    deps.room?.disk()
    const checkout = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
    expect(asked).toEqual([checkout, runtimeDir])
  })

  for (const [short, amounts] of [
    ['disk space', { disk: GB, memory: 20 * GIB }],
    ['memory', { disk: 100 * GB, memory: GIB }]
  ] as const) {
    test(`a batch built from them starts nothing with too little ${short}`, async () => {
      const fx = fixture()
      const batch = makeBatch([{ id: '1' }])
      const controller = controllerFor(batch, fx, { room: real(amounts).deps.room as RoomReaders })
      const { decisions } = await controller.tick()
      expect(decisions[0]?.disposition).toMatchObject({ kind: 'held' })
      expect(fx.launches).toEqual([])
    })
  }
})

describe('a batch with too little room', () => {
  test('too little room holds the ready tasks, keeps nothing, and the batch starts them once room is back', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const amounts = { disk: GB, memory: (20 * GIB) as number }
    const comments: string[] = []
    const lines: string[] = []
    const stop = new AbortController()
    let sleeps = 0
    const controller = controllerFor(batch, fx, {
      room: roomOf(amounts),
      postIssueComment: (_issue, marker) => {
        comments.push(marker)
        return 'https://example.test/c'
      },
      askPerson: () => comments.push('question'),
      log: (line) => lines.push(line),
      sleep: async () => {
        sleeps += 1
        // Only the number moves: nothing new is said.
        if (sleeps === 5) amounts.disk = 2 * GB
        if (sleeps === 20) {
          expect(fx.launches).toEqual([])
          expect(readDispatchClaim(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
          expect(readStartRefusal(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
          amounts.disk = 100 * GB
        }
        if (sleeps === 22) stop.abort()
      }
    })
    await controller.run(stop.signal)
    expect(sleeps).toBe(22)
    expect(lines.join('\n')).toContain('1: held: too little room: disk space: 1 GB available at /repo, 5 GB needed')
    expect(fx.launches).toHaveLength(2)
    expect(comments).toEqual([])
    expect(roomLines(lines)).toEqual([
      'holding starts for lack of disk space',
      'there is room again: starting tasks again'
    ])
  })

  test('too little room for a second start: only the first of two ready tasks starts, and the cause is said once', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const amounts = { disk: 6 * GB, memory: 20 * GIB }
    const lines: string[] = []
    const controller = controllerFor(batch, fx, { room: roomOf(amounts), log: (line) => lines.push(line) })
    const first = await controller.tick()
    expect(first.decisions.map(({ disposition }) => disposition.kind)).toEqual(['ready', 'held'])
    expect(first.dispatched.map(({ task, outcome }) => [task, outcome])).toEqual([['1', 'started']])
    // The start just made still counts, so the second stays held.
    expect((await controller.tick()).decisions[1]?.disposition).toMatchObject({ kind: 'held', short: ['disk'] })
    expect(fx.launches).toHaveLength(1)
    expect(roomLines(lines)).toEqual(['holding starts for lack of disk space'])
  })

  test('too little room continues no stopped run and uses up no continuation', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    const amounts = { disk: 100 * GB, memory: 20 * GIB }
    const stop = new AbortController()
    let sleeps = 0
    const controller = controllerFor(batch, fx, {
      room: roomOf(amounts),
      readRun: () => ({ ...NO_RUN, recorded: true, stopped: true }),
      sleep: async () => {
        sleeps += 1
        // Room goes after the run read stopped, and is back once its wait of ten minutes is long over.
        if (sleeps === 2) amounts.disk = GB
        if (sleeps === 100) {
          expect(fx.launches).toEqual([])
          expect(readStopContinuations(runtimeDir, { batch: tranche, repo }, '1')).toBe(0)
          amounts.disk = 100 * GB
        }
        if (sleeps === 102) stop.abort()
      }
    })
    await controller.run(stop.signal)
    expect(sleeps).toBe(102)
    expect(fx.launches).toHaveLength(1)
    expect(readStopContinuations(runtimeDir, { batch: tranche, repo }, '1')).toBe(1)
  })

  test('too little room stops no merge and no running task', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const merged: number[] = []
    const controller = controllerFor(batch, fx, {
      room: roomOf({ disk: GB, memory: GIB }),
      readForge: async (_, tasks) =>
        new Map<string, ForgeTaskReading>(
          tasks.map((task) => [
            task.id,
            task.id === '1'
              ? { pullRequest: 'open', remoteBranch: true, openPullRequest: 11 }
              : { pullRequest: 'none', remoteBranch: false }
          ])
        ),
      readRun: (task) => ({
        ...NO_RUN,
        recorded: true,
        driverLive: true,
        publishedRound: task.id === '1' ? 1 : null
      }),
      merge: async (_, pullRequest) => {
        merged.push(pullRequest)
        return { kind: 'waiting', reasons: ['checks'] }
      }
    })
    const { decisions } = await controller.tick()
    expect(decisions.map(({ disposition }) => disposition.kind)).toEqual(['published', 'running'])
    expect(merged).toEqual([11])
  })

  test('too little room is not reported for an unreadable amount: the task starts and one line says so', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const lines: string[] = []
    const controller = controllerFor(batch, fx, {
      room: roomOf({ disk: 100 * GB, memory: null }),
      log: (line) => lines.push(line)
    })
    await controller.tick()
    await controller.tick()
    expect(fx.launches).toHaveLength(1)
    expect(roomLines(lines)).toEqual(['could not read the available memory; starts go on without that reading'])
  })

  test('too little room: a start by hand still waiting is refused once, nothing is kept, and it later reads running', async () => {
    const fx = fixture()
    const batch = makeBatch([{ id: '1' }])
    const comments: string[] = []
    let live = false
    const startHandler = createTaskStartHandler({
      ...fx.startDeps(),
      waitingStart: () => ({
        schemaVersion: 1,
        reason: 'room',
        since: '2026-12-20T10:00:00.000Z',
        short: [],
        pid: 4242,
        childStartedAt: null,
        childCommand: null
      })
    })
    const controller = controllerFor(batch, fx, {
      room: roomOf({ disk: 100 * GB, memory: 20 * GIB }),
      readRun: () => (live ? { ...NO_RUN, recorded: true, driverLive: true } : NO_RUN),
      startHandler,
      postIssueComment: (_issue, marker) => {
        comments.push(marker)
        return 'https://example.test/c'
      },
      askPerson: () => comments.push('question')
    })
    const first = await controller.tick()
    expect(first.dispatched).toEqual([{ task: '1', outcome: 'waiting_by_hand' }])
    expect(fx.launches).toEqual([])
    expect(comments).toEqual([])
    expect(readStartRefusal(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
    expect(readDispatchClaim(runtimeDir, { batch: tranche, repo }, '1')).toBeNull()
    expect(readStopContinuations(runtimeDir, { batch: tranche, repo }, '1')).toBe(0)
    live = true
    expect((await controller.tick()).decisions[0]?.disposition).toEqual({ kind: 'running' })
  })
})

describe('the code host readers over every plan', () => {
  test('every plan: tasks of three plans are read with one GraphQL request, one plan as before', async () => {
    const calls: string[][] = []
    const prefixes: string[] = []
    const commands: ForgeCommands = {
      gh: async (args) => {
        calls.push(args)
        const query = args.find((arg) => arg.startsWith('query=')) ?? ''
        const repository: Record<string, unknown> = {}
        for (const match of query.matchAll(/p(\d+): pullRequests/g)) repository[`p${match[1]}`] = { nodes: [] }
        for (const match of query.matchAll(/i(\d+): issue\(/g)) repository[`i${match[1]}`] = { state: 'OPEN' }
        return JSON.stringify({ data: { repository } })
      },
      listBranches: (prefix) => {
        prefixes.push(prefix)
        return 'abc\trefs/heads/task/b-plan/1\n'
      }
    }
    const batch = makeBatch([{ id: '1' }])
    const planTask = (issue: number, name: string) => ({
      id: String(issue),
      issue,
      dependsOn: [],
      conflictsWith: [],
      plan: { tranche: name, number: '1', unfinishedBatch: false }
    })
    const tasks = [planTask(10, 'a-plan'), planTask(20, 'b-plan'), planTask(30, 'c-plan')]
    const forge = await createForgeReaders(repo, commands).readForge({ ...batch, tasks }, tasks)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual(expect.arrayContaining(['b0=task/a-plan/1', 'b1=task/b-plan/1', 'b2=task/c-plan/1']))
    expect(prefixes).toEqual(['refs/heads/task/'])
    expect([...forge].map(([id, reading]) => [id, reading.remoteBranch])).toEqual([
      ['10', false],
      ['20', true],
      ['30', false]
    ])

    await createForgeReaders(repo, commands).readForge(batch, batch.tasks)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toContain(`b0=task/${tranche}/1`)
    expect(prefixes[1]).toBe(`refs/heads/task/${tranche}/`)
  })
})

describe('batch controller: the record of a start', () => {
  function recording(overrides: Partial<BatchControllerDeps>, launch?: () => never) {
    const records: unknown[] = []
    const fx = fixture()
    const startDeps = fx.startDeps
    if (launch) fx.startDeps = (delay) => ({ ...startDeps(delay), launch })
    const controller = controllerFor(makeBatch([{ id: '1' }]), fx, {
      recordStart: (subject, refusal) => void records.push([subject, refusal]),
      ...overrides
    })
    return { controller, records }
  }
  const subject = { tranche, n: '1', issue: ISSUES['1'] }

  test('a model name refused before the start leaves one record, and the next look none', async () => {
    const { controller, records } = recording({
      chooseLaunch: async () => {
        throw new LaunchChoiceRefused('the Issue names a model that is not a plain model name: "--yolo"')
      }
    })
    await controller.tick()
    await controller.tick()
    expect(records).toEqual([[subject, 'task_not_ready']])
  })

  test('an Issue that cannot be read before the start leaves one record with the task and the kind', async () => {
    const { controller, records } = recording({
      chooseLaunch: async () => {
        throw new Error('could not fetch Issue #1: error connecting to api.github.com')
      }
    })
    await controller.tick()
    expect(records).toEqual([[subject, 'code_host_unanswered']])
  })

  test('a refusal the start tool returned leaves none here: the tool recorded it', async () => {
    const { controller, records } = recording({
      startHandler: async () => ({ ok: false, error: { kind: 'precondition', message: 'write gate refused' } })
    })
    await controller.tick()
    expect(records).toEqual([])
  })

  test('a thrown error that already has its record leaves no second', async () => {
    const { controller, records } = recording({
      startHandler: async () => {
        throw markStartRecorded(new Error('the handler broke'))
      }
    })
    await controller.tick()
    expect(records).toEqual([])
  })
})

describe('batch controller: the record of a start the tool refused', () => {
  function looking(extra: Partial<TaskStartDeps>, launch?: TaskStartDeps['launch']) {
    const records: unknown[] = []
    const fx = fixture()
    const startDeps = fx.startDeps
    fx.startDeps = (delay) => ({
      ...startDeps(delay),
      ...extra,
      ...(launch ? { launch } : {}),
      recordStart: () => {
        throw new Error('the tool writes nothing of its own under a batch')
      }
    })
    const batch = makeBatch([{ id: '1' }])
    const run = { live: false }
    const make = () =>
      controllerFor(batch, fx, {
        readRun: () => (run.live ? { ...NO_RUN, recorded: true, driverLive: true } : NO_RUN),
        recordStart: (subject, refusal) => void records.push([subject, refusal])
      })
    return { make, records, run }
  }
  const subject = { tranche, n: '1', issue: ISSUES['1'] }

  test('a task whose start by a person waits for room leaves no record, however many looks', async () => {
    const { make, records } = looking({
      waitingStart: () => ({
        schemaVersion: 1,
        reason: 'room',
        since: '2026-12-20T10:00:00.000Z',
        short: [],
        pid: 4242,
        childStartedAt: null,
        childCommand: null
      })
    })
    const controller = make()
    await controller.tick()
    await controller.tick()
    expect(records).toEqual([])
  })

  test('a held task leaves one record over many looks and a restart', async () => {
    const { make, records } = looking({ taskHold: () => ({ kind: 'held', setBy: null, setAt: null }) })
    const controller = make()
    await controller.tick()
    await controller.tick()
    await make().tick()
    expect(records).toEqual([[subject, 'task_held']])
  })

  test('a task refused again after it ran is recorded again', async () => {
    const { make, records, run } = looking({ taskHold: () => ({ kind: 'held', setBy: null, setAt: null }) })
    const controller = make()
    await controller.tick()
    run.live = true
    await controller.tick()
    run.live = false
    await controller.tick()
    expect(records).toEqual([
      [subject, 'task_held'],
      [subject, 'task_held']
    ])
  })
})

describe('the batch over every plan', () => {
  type Planned = { id: string; issue: number }
  type Snapshot = Awaited<ReturnType<ForgeTrancheSource['getTrancheSnapshot']>>

  function snapshot(plan: string, tasks: Planned[], closed: ReadonlySet<number>): Snapshot {
    const rationale = [
      '## Planner rationale',
      `**Boundary** — In ${plan}.`,
      '**Sizing** — One pull request.',
      '**Dependency rationale** — `Depends-on: —`; `Conflicts-with: —`',
      '**Suggested agent-class** — Medium.',
      '**Traps to avoid** — Stay in scope.',
      '**Project(s) + blast radius** — `vinaya`.',
      '**Stop-and-escalate** — Stop on a conflict.',
      '**Docs to keep coherent** — `docs/x.md`.'
    ].join('\n\n')
    return {
      tranche: {
        name: plan,
        lifecycle: 'active',
        goal: '',
        backlog: [],
        tasks: tasks.map((task) => ({
          id: task.id,
          title: `task ${task.id}`,
          issue: task.issue,
          dependsOn: [],
          conflictsWith: [],
          rationaleMarkdown: rationale
        }))
      } as unknown as Snapshot['tranche'],
      openIssues: new Map(
        tasks.filter((task) => !closed.has(task.issue)).map((task) => [task.issue, { number: task.issue }])
      ) as Snapshot['openIssues'],
      milestoneTranchesByIssue: new Map()
    }
  }

  /** The batch over every plan over plans a test changes, with the real plan reader and the real start tool. */
  function everyPlan(plans: Record<string, Planned[]>, capacity: number, overrides: Partial<BatchControllerDeps> = {}) {
    const runs = new Map<number, BatchRunReading>()
    const merged = new Set<number>()
    const closed = new Set<number>()
    const calls = { listings: 0, snapshots: [] as string[] }
    const logged: [string, unknown][] = []
    const refusals: unknown[] = []
    const launched: unknown[] = []
    const issueOf = (plan: string, id: string) => plans[plan]?.find((task) => task.id === id)?.issue ?? null
    const fx = fixture()
    const base = fx.startDeps()
    const startDeps: TaskStartDeps = {
      ...base,
      resolveIssue: (ref) => ('id' in ref ? issueOf(ref.tranche, ref.id) : ref.issue),
      launch: async (target) => {
        const ref = target.ref as { tranche: string; id: string }
        launched.push(ref)
        const issue = issueOf(ref.tranche, ref.id)
        if (issue !== null) runs.set(issue, { ...NO_RUN, recorded: true, driverLive: true })
        return { status: 'confirmed', pid: null }
      }
    }
    const readForge: BatchControllerDeps['readForge'] = async (_, tasks) =>
      new Map(
        tasks.map((task) => [
          task.id,
          merged.has(task.issue)
            ? { pullRequest: 'merged' as const, remoteBranch: false }
            : { pullRequest: 'none' as const, remoteBranch: false }
        ])
      )
    const readRun: BatchControllerDeps['readRun'] = (task) => runs.get(task.issue) ?? NO_RUN
    const reads = { runtimeDir, repo, readForge, readOutsideMerged: async () => false, readRun }
    const queue = {
      reads,
      listOpenIssues: async (): Promise<OpenIssue[]> => {
        calls.listings += 1
        return Object.entries(plans).flatMap(([plan, tasks]) =>
          tasks
            .filter((task) => !closed.has(task.issue))
            .map((task) => ({ number: task.issue, labels: [{ name: `vinaya/tranche:${plan}` }], updatedAt: 'then' }))
        )
      },
      source: {
        getTrancheSnapshot: async (slug: string) => {
          calls.snapshots.push(slug)
          return snapshot(slug, plans[slug] ?? [], closed)
        }
      }
    }
    const record = recordBatch(runtimeDir, repo, { tranche: EVERY_PLAN_BATCH, agent: 'claude', capacity }, [])
    const write =
      (kind: string) =>
      (event: unknown): void =>
        void logged.push([kind, event])
    const controller = createBatchController(record, {
      ...reads,
      launchedProcessAlive: () => false,
      engineRunInFlight: () => false,
      startHandler: createBatchStartHandler(record, startDeps, () => startDeps.launch),
      everyPlan: { plans: createPlanReader(queue), otherLoops: createOtherLoops(reads) },
      batchLog: {
        taskDispatched: write('taskDispatched'),
        taskMerged: write('taskMerged'),
        taskReadyToMerge: write('taskReadyToMerge'),
        taskPaused: write('taskPaused'),
        taskWaiting: write('taskWaiting'),
        startRefused: write('startRefused'),
        completed: write('completed')
      } as unknown as BatchControllerDeps['batchLog'],
      recordStart: (subject, refusal) => void refusals.push([subject, refusal]),
      now: () => new Date('2026-12-15T00:00:00.000Z'),
      sleep: async () => {},
      ...overrides
    })
    return { controller, plans, runs, merged, closed, calls, logged, refusals, launched }
  }

  const started = (outcomes: { task: string; outcome: string }[]) =>
    outcomes.filter(({ outcome }) => outcome === 'started').map(({ task }) => task)

  test('every plan: tasks of two plans start with their own plan name and task number', async () => {
    const world = everyPlan({ 'a-plan': [{ id: '1', issue: 20 }], 'b-plan': [{ id: '1', issue: 10 }] }, 2)
    const { dispatched } = await world.controller.tick()
    expect(started(dispatched).sort()).toEqual(['10', '20'])
    expect(world.launched).toEqual(
      expect.arrayContaining([
        { tranche: 'a-plan', id: '1' },
        { tranche: 'b-plan', id: '1' }
      ])
    )
    const claim = readDispatchClaim(runtimeDir, { batch: EVERY_PLAN_BATCH, repo }, '10')
    expect(claim?.startedAt).toBeDefined()
  })

  test('every plan: a freed place starts the next oldest Issue', async () => {
    const world = everyPlan(
      {
        'a-plan': [
          { id: '1', issue: 30 },
          { id: '2', issue: 20 }
        ],
        'b-plan': [{ id: '1', issue: 10 }]
      },
      1
    )
    expect(started((await world.controller.tick()).dispatched)).toEqual(['10'])
    expect(started((await world.controller.tick()).dispatched)).toEqual([])
    world.runs.delete(10)
    world.merged.add(10)
    expect(started((await world.controller.tick()).dispatched)).toEqual(['20'])
  })

  test('every plan: a plan published while the batch runs is taken up', async () => {
    const world = everyPlan({}, 2)
    const first = await world.controller.tick()
    expect(first.dispatched).toEqual([])
    expect(first.completed).toBeNull()
    world.plans['late-plan'] = [{ id: '3', issue: 40 }]
    expect(started((await world.controller.tick()).dispatched)).toEqual(['40'])
    expect(world.launched).toEqual([{ tranche: 'late-plan', id: '3' }])
  })

  test('every plan: a refused start and a start that waits let the next ready task start in the same reading', async () => {
    const world = everyPlan(
      {
        'a-plan': [
          { id: '1', issue: 10 },
          { id: '2', issue: 20 },
          { id: '3', issue: 30 }
        ]
      },
      1,
      {
        chooseLaunch: async (task) => {
          if (task.issue === 10) throw new Error('could not fetch Issue #10: error connecting to api.github.com')
          return { agent: 'claude', model: undefined, launch: {} }
        }
      }
    )
    const wait = runWaitPath(runtimeDir, 20)
    mkdirSync(dirname(wait), { recursive: true })
    writeFileSync(
      wait,
      JSON.stringify({
        schemaVersion: 1,
        reason: 'room',
        pid: process.pid,
        since: new Date().toISOString(),
        short: [{ amount: 'memory', availableBytes: 1, neededBytes: 2 }],
        childStartedAt: null,
        childCommand: null
      })
    )
    const first = await world.controller.tick()
    expect(first.dispatched.map(({ task, outcome }) => [task, outcome])).toEqual([['10', 'refused']])
    const second = await world.controller.tick()
    expect(second.decisions.map(({ id, disposition }) => [id, disposition.kind])).toEqual([
      ['10', 'held'],
      ['20', 'held'],
      ['30', 'ready']
    ])
    expect(started(second.dispatched)).toEqual(['30'])
    // The record of the refused start names the task's own plan and number.
    expect(world.refusals).toEqual([[{ tranche: 'a-plan', n: '1', issue: 10 }, 'code_host_unanswered']])
    expect(world.logged.filter(([kind]) => kind === 'startRefused').map(([, event]) => event)).toEqual([
      expect.objectContaining({ tranche: 'a-plan', reason: expect.stringContaining('Task 1 (Issue #10)') })
    ])
  })

  test('every plan: the Log records name the task by its own plan and number', async () => {
    const world = everyPlan({ 'a-plan': [{ id: '7', issue: 20 }] }, 1)
    await world.controller.tick()
    await world.controller.tick()
    const tasks = world.logged.filter(([kind]) => kind === 'taskDispatched' || kind === 'taskWaiting')
    expect(tasks.map(([kind]) => kind)).toEqual(expect.arrayContaining(['taskDispatched', 'taskWaiting']))
    for (const [, event] of tasks) {
      expect(event).toMatchObject({ tranche: 'a-plan', taskNumber: '7', issue: 20 })
    }
  })

  test('every plan: with nothing to start, a paused task and a cancelled task the batch goes on', async () => {
    const stop = new AbortController()
    let sleeps = 0
    const world = everyPlan(
      {
        'a-plan': [
          { id: '1', issue: 10 },
          { id: '2', issue: 20 }
        ]
      },
      2,
      {
        readNotPlanned: async (issue) => issue === 20,
        sleep: async () => {
          sleeps += 1
          if (sleeps >= 4) stop.abort()
        }
      }
    )
    world.runs.set(10, {
      ...NO_RUN,
      recorded: true,
      pause: { reason: 'escalation', detail: 'a question', disposition: 'awaiting_ruling' }
    })
    const { decisions, completed } = await world.controller.tick()
    expect(decisions.map(({ disposition }) => disposition.kind)).toEqual(['paused', 'cancelled'])
    expect(completed).toBeNull()
    await world.controller.run(stop.signal)
    expect(sleeps).toBe(4)
    expect(world.launched).toEqual([])

    // A closed Issue with no run of this batch is dropped, and nothing left to start ends nothing.
    world.closed.add(10)
    world.closed.add(20)
    world.runs.clear()
    const after = await world.controller.tick()
    expect(after.completed).toBeNull()
  })

  test('every plan: a quiet reading makes one listing and one state request', async () => {
    const gh: string[][] = []
    const commands: ForgeCommands = {
      gh: async (args) => {
        gh.push(args)
        const query = args.find((arg) => arg.startsWith('query=')) ?? ''
        const repository: Record<string, unknown> = {}
        for (const match of query.matchAll(/p(\d+): pullRequests/g)) repository[`p${match[1]}`] = { nodes: [] }
        for (const match of query.matchAll(/i(\d+): issue\(/g)) repository[`i${match[1]}`] = { state: 'OPEN' }
        return JSON.stringify({ data: { repository } })
      },
      listBranches: () => ''
    }
    const world = everyPlan(
      {
        'a-plan': [
          { id: '1', issue: 10 },
          { id: '2', issue: 11 }
        ],
        'b-plan': [{ id: '1', issue: 20 }]
      },
      3,
      { ...createForgeReaders(repo, commands) }
    )
    world.closed.add(11)
    await world.controller.tick()
    const before = { gh: gh.length, listings: world.calls.listings, snapshots: world.calls.snapshots.length }
    await world.controller.tick()
    expect(world.calls.listings - before.listings).toBe(1)
    expect(gh.length - before.gh).toBe(1)
    // No plan is read again while none of its open Issues changed, so no closed task is read again.
    expect(world.calls.snapshots.length).toBe(before.snapshots)
  })
})

test('a running batch whose read fails for another reason reads again and then goes on', async () => {
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-reread-'))
  try {
    const target = { owner: 'acme', repo: 'widgets' }
    const batch = recordBatch(folder, target, { tranche: 'published-plan', agent: 'codex', capacity: 1 }, [
      { id: '1', issue: 101, dependsOn: ['#7'], conflictsWith: [] }
    ])
    const stop = new AbortController()
    const lines: string[] = []
    let reads = 0
    const controller = createBatchController(batch, {
      runtimeDir: folder,
      repo: target,
      readForge: async (_, tasks) => {
        if (++reads === 1) throw new Error('error connecting to api.github.com')
        stop.abort()
        return new Map(tasks.map((task) => [task.id, { pullRequest: 'none' as const, remoteBranch: false }]))
      },
      readOutsideMerged: async () => false,
      readRun: () => ({ recorded: false, driverLive: false, publishedRound: null, pause: null }),
      launchedProcessAlive: () => false,
      engineRunInFlight: () => false,
      startHandler: async () => {
        throw new Error('the task waits for its dependency')
      },
      sleep: async () => {},
      intervalMs: 10,
      log: (line) => lines.push(line)
    })
    await controller.run(stop.signal)
    expect(reads).toBe(2)
    expect(lines).toContain('code host read failed: error connecting to api.github.com')
    expect(lines.join('\n')).not.toContain('no Issue')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { postTaskComment } from '@harness/workflow/tools/task-contract/forge/task-tracker'

describe("the batch's reads beside its snapshot, on the tracker", () => {
  async function trackerWithTask(body: string) {
    const tracker = createMemoryTracker({ reference: (_kind, sequence) => String(sequence) })
    const task = await tracker.createTask({ title: 'a task', body })
    return { tracker, source: async () => tracker, issue: Number(task.ref) }
  }

  test("a task's agent, model and agent class come from its description", async () => {
    const { source, issue } = await trackerWithTask('**Suggested agent-class** — standard')
    expect((await readTaskIssueSelection(issue, source)).agentClassField).toContain('standard')
    await expect(readTaskIssueSelection(issue + 1, source)).rejects.toThrow(`there is no Issue #${issue + 1}`)
  })

  test("a comment's time is the one the tracker holds, and a comment it does not hold is a failed read", async () => {
    const { tracker, source, issue } = await trackerWithTask('')
    const comment = await tracker.postComment(String(issue), 'a note')
    const [held] = await tracker.listComments(String(issue))
    const read = createCommentTimeReader(repo, async () => ({
      ...tracker,
      listComments: async () => [
        { ...(held as NonNullable<typeof held>), ref: '42', createdAt: '2026-01-02T03:04:05Z' }
      ]
    }))
    expect(comment).toBeDefined()
    expect(await read(issue, 42)).toBe('2026-01-02T03:04:05.000Z')
    await expect(read(issue, 43)).rejects.toThrow('no creation time for comment 43')
    await expect(
      createCommentTimeReader(repo, async () => createMemoryTracker({ faults: { listComments: 'offline' } }))(issue, 42)
    ).rejects.toThrow('offline')
    expect(await source()).toBe(tracker)
  })

  test("rulings on a task are read from the tracker, its pull request's from the code host", async () => {
    const { source, issue } = await trackerWithTask('')
    // The Principals are read from the default branch's configuration, which this `gh` answers.
    const bin = mkdtempSync(join(tmpdir(), 'vinaya-batch-principals-'))
    const config = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${config}'\n`)
    chmodSync(join(bin, 'gh'), 0o755)
    const savedPath = process.env.PATH
    process.env.PATH = `${bin}:${savedPath}`
    const asked: string[][] = []
    const read = defaultReadRulings(repo, source, async (args) => {
      asked.push(args)
      return JSON.stringify({ comments: [] })
    })
    const task = makeBatch([{ id: '1' }]).tasks[0] as BatchTask
    expect(await read({ ...task, issue }, null)).toBe(0)
    expect(asked).toEqual([])
    expect(await read({ ...task, issue }, 12)).toBe(0)
    expect(asked.map((args) => args.slice(0, 3))).toEqual([['pr', 'view', '12']])
    const offline = defaultReadRulings(repo, async () => createMemoryTracker({ faults: { listComments: 'offline' } }))
    await expect(offline({ ...task, issue }, null)).rejects.toThrow('offline')
    process.env.PATH = savedPath
    rmSync(bin, { recursive: true, force: true })
  })
})
