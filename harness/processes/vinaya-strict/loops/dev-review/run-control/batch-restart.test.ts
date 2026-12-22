import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { runPath } from '@harness/kernel/run-paths'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  type BatchControllerDeps,
  createBatchController,
  createBatchStartHandler,
  type ForgeTaskReading
} from './batch-controller'
import { NO_RUN, type BatchRunReading } from './batch-eligibility'
import {
  type BatchRecord,
  batchRecordPath,
  readStartRefusal,
  readStopContinuations,
  recordBatch,
  recordDispatchClaim
} from './batch-record'
import { startBatch } from './batch-start'
import type { StartRecord, TaskStartDeps } from './start'

const repo = { owner: 'acme', repo: 'widgets' }
const tranche = 'published-plan'
const scope = { batch: tranche, repo }
const ISSUES: Record<string, number> = { '1': 101, '2': 102 }

let runtimeDir: string

beforeEach(() => {
  runtimeDir = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-restart-'))
})

afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

function makeBatch(agent: 'claude' | 'codex' = 'claude'): BatchRecord {
  return recordBatch(runtimeDir, repo, { tranche, agent, capacity: 2 }, [
    { id: '1', issue: 101, dependsOn: [], conflictsWith: [] },
    { id: '2', issue: 102, dependsOn: ['#101'], conflictsWith: [] }
  ])
}

/** The code host and this host's records, moved by hand; every launch the batch makes is listed. */
function world(batch: BatchRecord) {
  const forge = new Map<string, ForgeTaskReading>()
  const runs = new Map<string, BatchRunReading>()
  const launches: string[] = []
  const store = new Map<string, StartRecord>()
  const startFails = { value: false }
  const startClock = { ms: Date.parse('2026-12-15T00:00:00.000Z'), step: 0 }
  const startDeps: TaskStartDeps = {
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
    agent: () => 'claude',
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
      if (startFails.value) return { status: 'exited', error: new Error('run-engine: no launcher') }
      launches.push(String(target.issue))
      // Where a test asks for it, an hour passes after each launch, so a claim of an earlier launch reads stale.
      startClock.ms += startClock.step
      return { status: 'confirmed', pid: null }
    },
    now: () => new Date(startClock.ms).toISOString()
  }
  const flags = { launched: new Set<string>(), engine: new Set<string>() }
  /** A new batch process: fresh controller, same records on disk. */
  const process = (overrides: Partial<BatchControllerDeps> = {}) => {
    const lines: string[] = []
    const controller = createBatchController(batch, {
      runtimeDir,
      repo,
      readForge: async (_, tasks) =>
        new Map(tasks.map((task) => [task.id, forge.get(task.id) ?? { pullRequest: 'none', remoteBranch: false }])),
      readOutsideMerged: async () => false,
      readRun: (task) => runs.get(task.id) ?? NO_RUN,
      launchedProcessAlive: (task) => flags.launched.has(task.id),
      engineRunInFlight: (task) => flags.engine.has(task.id),
      startHandler: createBatchStartHandler(batch, startDeps, () => startDeps.launch),
      sleep: async () => {},
      log: (line) => lines.push(line),
      ...overrides
    })
    return { controller, lines }
  }
  return { forge, runs, launches, flags, process, startFails, startClock }
}

const merged = (pr: number): ForgeTaskReading => ({ pullRequest: 'merged', remoteBranch: true, mergedPullRequest: pr })
const open = (pr: number): ForgeTaskReading => ({ pullRequest: 'open', remoteBranch: true, openPullRequest: pr })

describe('a restarted batch', () => {
  test('restarting after a stop between a merge and the next dispatch dispatches once', async () => {
    const batch = makeBatch()
    const w = world(batch)
    // The first process claimed task 1, which then merged; it stopped before it started task 2.
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    w.forge.set('1', merged(11))

    const first = await w.process().controller.tick()
    expect(first.dispatched.map(({ task, outcome }) => [task, outcome])).toEqual([['2', 'started']])
    expect(w.launches).toEqual(['102'])

    // Another restart finds the dispatch already claimed and starts nothing.
    const second = await w.process().controller.tick()
    expect(second.dispatched.map(({ outcome }) => outcome)).toEqual(['already_claimed'])
    expect(w.launches).toEqual(['102'])
  })

  test('the first tick says what it found for each task an earlier dispatch claimed', async () => {
    const batch = makeBatch()
    const w = world(batch)
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    w.forge.set('1', open(11))
    const stop = new AbortController()
    const { controller, lines } = w.process({ sleep: async () => stop.abort() })
    await controller.run(stop.signal)
    expect(lines.filter((line) => line.startsWith('restart:'))).toEqual([
      'restart: task 1 was dispatched earlier; its pull request is open'
    ])
    expect(w.launches).toEqual([])
  })

  test('a task with a live driver is not started again', async () => {
    const batch = makeBatch()
    const w = world(batch)
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    w.runs.set('1', { recorded: true, driverLive: true, publishedRound: null, pause: null })
    const { dispatched, decisions } = await w.process().controller.tick()
    expect(decisions.find(({ id }) => id === '1')?.disposition.kind).toBe('running')
    expect(dispatched).toEqual([])
    expect(w.launches).toEqual([])
  })

  test('a task whose launched process is alive with no driver lock is not started again', async () => {
    const batch = makeBatch()
    const w = world(batch)
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    w.flags.launched.add('1')
    const { controller } = w.process()
    const { dispatched, decisions, reconciled } = await controller.tick()
    expect(decisions.find(({ id }) => id === '1')?.disposition.kind).toBe('running')
    expect(reconciled.get('1')).toBe('its launched process is alive')
    expect(dispatched).toEqual([])
    expect((await controller.dispatch(batch.tasks[0] as never)).outcome).toBe('has_run')
    expect(w.launches).toEqual([])
  })

  test('a task whose Engine run is in flight with no driver lock is not started again', async () => {
    const batch = makeBatch()
    const w = world(batch)
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    w.flags.engine.add('1')
    const { controller } = w.process()
    const { dispatched, decisions } = await controller.tick()
    expect(decisions.find(({ id }) => id === '1')?.disposition.kind).toBe('stopped')
    expect(dispatched).toEqual([])
    expect((await controller.dispatch(batch.tasks[0] as never)).outcome).toBe('has_run')
    expect(w.launches).toEqual([])
  })

  test('a task with an open pull request is not started again, even by a direct dispatch', async () => {
    const batch = makeBatch()
    const w = world(batch)
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    w.forge.set('1', open(11))
    const { controller } = w.process()
    const { dispatched, decisions } = await controller.tick()
    expect(decisions.find(({ id }) => id === '1')?.disposition.kind).toBe('published')
    expect(dispatched).toEqual([])
    expect((await controller.dispatch(batch.tasks[0] as never)).outcome).toBe('has_run')
    expect(w.launches).toEqual([])
  })

  test('a task with no live run, no pull request and no Engine run may start again, through its own claim', async () => {
    const batch = makeBatch()
    const w = world(batch)
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    const { dispatched } = await w.process().controller.tick()
    expect(dispatched.map(({ task, outcome }) => [task, outcome])).toEqual([['1', 'started']])
    expect(w.launches).toEqual(['101'])
  })

  test('an unreadable record refuses the restart with its path and starts nothing', async () => {
    const batch = makeBatch()
    const path = batchRecordPath(runtimeDir, scope)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '{ not json')
    const source = {
      getTrancheSnapshot: async () => {
        throw new Error('the plan must not be read')
      }
    }
    const w = world(batch)
    await expect(
      startBatch({ tranche, agent: 'claude', capacity: 2 }, { source, runtimeDir, repo, maxCapacity: 2 })
    ).rejects.toThrow(`Cannot read the batch record at ${path}`)
    expect(w.launches).toEqual([])
  })
})

// --- a run that ended with no process left ------------------------------------

const MINUTE_WAITS = 20 // ten minutes of the loop's own waiting at the default thirty second interval

/** An Engine checkpoint with no outcome, and a driver lock naming a dead process or none. */
function unfinishedRun(issue: number, lock: 'dead' | 'none'): void {
  const directory = join(runtimeDir, 'engine-runs', String(issue))
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'checkpoints.sqlite'), '')
  if (lock === 'dead') {
    const path = runPath(runtimeDir, issue, { area: 'task', file: 'driver.pid.json' })
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ pid: 999_999, startedAt: '2026-12-22T00:00:00.000Z' }))
  }
}

/** The readers that look at this host's own records, over the temporary runtime folder. */
const realReaders = {
  engineRunInFlight: undefined,
  driverLockAlive: undefined,
  launchedProcessAlive: undefined
} as unknown as Partial<BatchControllerDeps>

/** Run a batch process for `waits` of its own waits, then stop it. `between` runs after each wait. */
async function runFor(
  w: ReturnType<typeof world>,
  waits: number,
  overrides: Partial<BatchControllerDeps> = {},
  between: (slept: number) => void = () => {}
): Promise<string[]> {
  const stop = new AbortController()
  let slept = 0
  const { controller, lines } = w.process({
    ...realReaders,
    sleep: async () => {
      slept += 1
      between(slept)
      if (slept >= waits) stop.abort()
    },
    ...overrides
  })
  await controller.run(stop.signal)
  return lines
}

function setUp(agent: 'claude' | 'codex', lock: 'dead' | 'none') {
  const batch = makeBatch(agent)
  const w = world(batch)
  w.startClock.step = 60 * 60 * 1000
  recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
  unfinishedRun(101, lock)
  return { batch, w }
}

for (const agent of ['claude', 'codex'] as const) {
  for (const lock of ['dead', 'none'] as const) {
    describe(`a run that ended with no process left (${agent}, ${lock} driver lock)`, () => {
      test('is not started before ten minutes of waiting', async () => {
        const { w } = setUp(agent, lock)
        const lines = await runFor(w, MINUTE_WAITS - 1)
        expect(w.launches).toEqual([])
        expect(lines.some((line) => /^1: stopped$/m.test(line))).toBe(true)
        expect(lines.some((line) => line.includes('the batch continues it after 10 minutes of waiting'))).toBe(true)
      })

      test('starts once in a batch that never stopped', async () => {
        const { w } = setUp(agent, lock)
        const lines = await runFor(w, MINUTE_WAITS + 2)
        expect(w.launches).toEqual(['101'])
        expect(lines).toContain('dispatch 1: started (continuation 1 of 3)')
      })

      test('starts once in a batch that was restarted, counting its own waits', async () => {
        const { w } = setUp(agent, lock)
        await runFor(w, MINUTE_WAITS - 5)
        expect(w.launches).toEqual([])
        // The replaced process starts its count again.
        await runFor(w, MINUTE_WAITS - 1)
        expect(w.launches).toEqual([])
        await runFor(w, MINUTE_WAITS + 2)
        expect(w.launches).toEqual(['101'])
      })
    })
  }
}

describe('a run that ended with no process left, the guards', () => {
  test('a clock that jumps eight hours between two waits gives no early start', async () => {
    const { w } = setUp('claude', 'dead')
    let clock = Date.parse('2026-12-22T00:00:00.000Z')
    await runFor(w, 6, { now: () => new Date(clock) }, () => {
      clock += 8 * 60 * 60 * 1000
    })
    expect(w.launches).toEqual([])
  })

  test('a launched process that is alive gives no start and reads running', async () => {
    const { w } = setUp('claude', 'dead')
    w.flags.launched.add('1')
    const lines = await runFor(w, MINUTE_WAITS * 2, { launchedProcessAlive: (task) => w.flags.launched.has(task.id) })
    expect(w.launches).toEqual([])
    expect(lines.some((line) => /^1: running$/m.test(line))).toBe(true)
  })

  test('a driver that comes up during the wait reads running again and is not started', async () => {
    const { w } = setUp('claude', 'dead')
    const lines = await runFor(w, MINUTE_WAITS * 2, {}, (slept) => {
      if (slept === 5) w.runs.set('1', { recorded: true, driverLive: true, publishedRound: null, pause: null })
    })
    expect(w.launches).toEqual([])
    expect(lines).toContain('task 1: the run is live again')
  })

  test('a driver that comes up between the last wait and the start refuses the start', async () => {
    const { w } = setUp('claude', 'dead')
    const { controller } = w.process({
      ...realReaders,
      readRun: () => ({ recorded: true, driverLive: true, publishedRound: null, pause: null })
    })
    expect((await controller.dispatch(makeBatch().tasks[0] as never)).outcome).toBe('has_run')
    expect(w.launches).toEqual([])
  })

  test('an open pull request reads as before and is never started', async () => {
    const { w } = setUp('claude', 'dead')
    w.forge.set('1', open(11))
    const lines = await runFor(w, MINUTE_WAITS * 2)
    expect(w.launches).toEqual([])
    expect(lines.some((line) => /^1: running$/m.test(line))).toBe(true)
    expect(lines.some((line) => line.includes('minutes of waiting'))).toBe(false)
  })
})

describe('a run that keeps ending with no process left', () => {
  const issueAt = (updatedAt: string, commit = 'main-1'): ForgeTaskReading => ({
    pullRequest: 'none',
    remoteBranch: false,
    issueUpdatedAt: updatedAt,
    defaultBranchCommit: commit
  })

  function people() {
    const comments: string[] = []
    const asked: string[] = []
    return {
      comments,
      asked,
      deps: {
        postIssueComment: (issue: number, _marker: string, body: string) => {
          comments.push(`${issue}: ${body}`)
          return `https://example.test/issues/${issue}#issuecomment-5`
        },
        readCommentCreatedAt: async () => '2026-12-22T00:00:00.000Z',
        askPerson: () => {
          asked.push('asked')
        }
      } satisfies Partial<BatchControllerDeps>
    }
  }

  test('three starts across two batch processes, then one comment and one question, released by the Issue alone', async () => {
    const { w } = setUp('claude', 'dead')
    w.forge.set('1', issueAt('2026-12-21T00:00:00.000Z'))
    const person = people()
    const wait = MINUTE_WAITS + 2
    await runFor(w, wait * 2 + 2, person.deps)
    expect(w.launches).toEqual(['101', '101'])
    await runFor(w, wait + 2, person.deps)
    expect(w.launches).toEqual(['101', '101', '101'])
    expect(readStopContinuations(runtimeDir, scope, '1')).toBe(3)

    // The next end with no process is a pause a person sees, once.
    await runFor(w, 3, person.deps)
    await runFor(w, 3, person.deps)
    expect(readStartRefusal(runtimeDir, scope, '1')?.issueOnly).toBe(true)
    expect(person.comments).toHaveLength(1)
    expect(person.comments[0]).toContain('once this Issue changes')
    expect(person.asked).toHaveLength(1)
    const tick = await w.process({ ...realReaders, ...person.deps }).controller.tick()
    expect(tick.decisions.find(({ id }) => id === '1')?.disposition).toMatchObject({
      kind: 'paused',
      startRefused: true
    })

    // Waiting, and a new commit on the default branch, start nothing.
    w.forge.set('1', issueAt('2026-12-21T00:00:00.000Z', 'main-2'))
    await runFor(w, MINUTE_WAITS * 3, person.deps)
    expect(w.launches).toHaveLength(3)

    // A change of the Issue releases it: the count starts again at zero, and the task starts after the wait.
    w.forge.set('1', issueAt('2026-12-23T00:00:00.000Z', 'main-2'))
    await runFor(w, wait + 2, person.deps)
    expect(w.launches).toHaveLength(4)
    expect(readStopContinuations(runtimeDir, scope, '1')).toBe(1)
    expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
  })

  test('a live run of the task releases the hold and sets the count to zero', async () => {
    const { w } = setUp('claude', 'dead')
    w.forge.set('1', issueAt('2026-12-21T00:00:00.000Z'))
    const person = people()
    for (let i = 0; i < 3; i += 1) await runFor(w, MINUTE_WAITS + 2, person.deps)
    await runFor(w, 3, person.deps)
    await runFor(w, 3, person.deps)
    expect(readStartRefusal(runtimeDir, scope, '1')?.issueOnly).toBe(true)
    w.runs.set('1', { recorded: true, driverLive: true, publishedRound: null, pause: null })
    await runFor(w, 3, person.deps)
    expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
    expect(readStopContinuations(runtimeDir, scope, '1')).toBe(0)
  })

  test('a start the handler refuses is not counted', async () => {
    const { w } = setUp('claude', 'dead')
    w.startFails.value = true
    await runFor(w, MINUTE_WAITS + 2)
    expect(readStopContinuations(runtimeDir, scope, '1')).toBe(0)
  })
})
