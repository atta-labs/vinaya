import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { runPath } from '@harness/kernel/run-paths'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  BATCH_EXIT,
  type BatchControllerDeps,
  createBatchController,
  createBatchStartHandler,
  createForgeReaders,
  type ForgeTaskReading
} from './batch-controller'
import { NO_RUN, type BatchRunReading } from './batch-eligibility'
import { type MergeCheckRun, type MergeReading, type MergeStepDeps, stepMerge } from './batch-merge'
import {
  type BatchRecord,
  batchRecordPath,
  readStartRefusal,
  readStopContinuations,
  recordBatch,
  recordDispatchClaim
} from './batch-record'
import { startBatch } from './batch-start'
import { processStartedAfterRecord, readProcessStart } from './process-start'
import { writePauseState } from '../driver/pause-resume.js'
import { readDriverLock } from './task-status'
import { readRunOnThisHost } from './batch-controller'
import { releaseEngineReservation } from '@harness/workflow/bin/run-lifecycle.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import type { StartRecord, TaskStartDeps } from './start'
import type { PlanTask } from './batch-controller'
import { EVERY_PLAN_BATCH, readBatchRecord, readDispatchClaim } from './batch-record'
import { foregroundArgv, replacementCommand } from './batch-run'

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
  const beforeLaunch = { value: () => {} }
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
      beforeLaunch.value()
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
  return { forge, runs, launches, flags, process, startFails, startClock, beforeLaunch, startDeps }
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

describe('a batch restart with a draft', () => {
  test('a restart with a draft and no live process continues the task and merges nothing', async () => {
    const batch = makeBatch()
    const w = world(batch)
    w.startClock.step = 60 * 60 * 1000
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    unfinishedRun(101, 'dead')
    const host = codeHost(w)
    const readers = createForgeReaders(repo, {
      gh: async (args) => {
        const query = args.find((arg) => arg.startsWith('query=')) ?? ''
        const draft = { state: 'OPEN', number: 11, ...(query.includes('isDraft') ? { isDraft: true } : {}) }
        const repository: Record<string, unknown> = {}
        for (const match of query.matchAll(/p(\d+): pullRequests/g)) {
          repository[`p${match[1]}`] = { nodes: args.includes(`b${match[1]}=${BRANCH}`) ? [draft] : [] }
        }
        for (const match of query.matchAll(/i(\d+): issue\(/g)) {
          repository[`i${match[1]}`] = { state: 'OPEN', stateReason: null }
        }
        return JSON.stringify({ data: { repository } })
      },
      listBranches: () => `abc\trefs/heads/${BRANCH}\n`
    })
    await runFor(w, MINUTE_WAITS + 2, { readForge: readers.readForge, merge: host.merge })
    expect(w.launches).toEqual(['101'])
    expect(host.state.merged).toEqual([])
  })
})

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

  test('an open pull request with no merge step to judge it is never started', async () => {
    const { w } = setUp('claude', 'dead')
    w.forge.set('1', open(11))
    const lines = await runFor(w, MINUTE_WAITS * 2)
    expect(w.launches).toEqual([])
    expect(lines.some((line) => /^1: published$/m.test(line))).toBe(true)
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

// --- a run that ended with its pull request open --------------------------------

const HEAD = 'a'.repeat(40)
const BRANCH = `task/${tranche}/1`

function checkRun(name: string, over: Partial<MergeCheckRun> = {}): MergeCheckRun {
  return {
    name,
    required: true,
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    stepCount: 3,
    checkSuiteId: 100,
    startedAt: '2026-12-22T00:00:00Z',
    ...over
  }
}

/** An approved green pull request on the published head, unless a test changes it. */
function pullRequest(over: Partial<MergeReading> = {}): MergeReading {
  return {
    number: 11,
    branch: BRANCH,
    author: 'someone',
    head: HEAD,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    facts: { head: HEAD, ci: 'green', gate: 'green', codeReview: 'APPROVE', security: 'PASS' },
    checks: { head: HEAD, runs: [checkRun('unit')], statuses: [] },
    workflowRuns: [],
    unconsumedSendBack: false,
    rulingAfterPublication: false,
    ...over
  }
}

const withRuns = (runs: MergeCheckRun[]): Partial<MergeReading> => ({
  mergeState: 'UNSTABLE',
  checks: { head: HEAD, runs, statuses: [] }
})
const redChecks = withRuns([checkRun('unit', { conclusion: 'FAILURE' })])
const runningChecks = withRuns([checkRun('unit', { status: 'IN_PROGRESS', conclusion: null })])
const unfinishedReview: Partial<MergeReading> = {
  facts: { head: HEAD, ci: 'green', gate: null, codeReview: null, security: null }
}
const unsettled: Partial<MergeReading> = { head: 'b'.repeat(40) }

/** The trace an Engine run leaves: a run ended by a signal records `completed`. */
function writeTrace(issue: number, outcome: string): void {
  const directory = join(runtimeDir, 'engine-runs', String(issue))
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'trace.json'), JSON.stringify({ outcome }))
}

/** The code host's pull request and the merge step over it, moved by hand. */
function codeHost(w: ReturnType<typeof world>) {
  const state = { reading: pullRequest(), factory: true, merged: [] as number[], reads: 0 }
  const deps: MergeStepDeps = {
    repo,
    readFactoryMode: () => state.factory,
    readRequiredCheck: () => null,
    readBranchRequiredChecks: () => ({ names: [] }),
    readPrincipals: () => [],
    readReading: () => {
      state.reads += 1
      return state.reading
    },
    readPublishedHead: () => HEAD,
    isReleasePr: () => false,
    merge: async (number) => {
      state.merged.push(number)
      w.forge.set('1', merged(number))
    },
    recordWrite: () => {}
  }
  return { state, merge: ((task, number) => stepMerge(deps, tranche, task, number)) as BatchControllerDeps['merge'] }
}

/** Task 1 was dispatched, its run ended on this host, and its pull request is open. */
function endedWithPullRequest(
  agent: 'claude' | 'codex',
  ending: 'killed' | 'signal' | 'none' | 'cancelled' = 'killed'
) {
  const batch = makeBatch(agent)
  const w = world(batch)
  w.startClock.step = 60 * 60 * 1000
  recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
  if (ending !== 'none') unfinishedRun(101, 'dead')
  if (ending === 'signal') writeTrace(101, 'completed')
  if (ending === 'cancelled') writeTrace(101, 'cancelled')
  w.forge.set('1', open(11))
  const host = codeHost(w)
  return { batch, w, host }
}

for (const agent of ['claude', 'codex'] as const) {
  describe(`a run that ended with its pull request open (${agent})`, () => {
    const withWork = [
      ['red checks', redChecks, /^1: stopped — the checks on the head are red/m],
      ['an unfinished review', unfinishedReview, /^1: stopped — a review of the head is not finished/m]
    ] as const
    for (const [name, state, line] of withWork) {
      test(`${name} read stopped, and start once after ten minutes and not before`, async () => {
        const { w, host } = endedWithPullRequest(agent)
        host.state.reading = pullRequest(state)
        const early = await runFor(w, MINUTE_WAITS - 1, { merge: host.merge })
        expect(w.launches).toEqual([])
        expect(early.some((each) => line.test(each))).toBe(true)
        expect(host.state.merged).toEqual([])
        const lines = await runFor(w, MINUTE_WAITS + 2, { merge: host.merge })
        expect(w.launches).toEqual(['101'])
        expect(lines).toContain('dispatch 1: started (continuation 1 of 3)')
        expect(readStopContinuations(runtimeDir, scope, '1')).toBe(1)
      })
    }

    test('running checks that turn green give one merge and no launch', async () => {
      const { w, host } = endedWithPullRequest(agent)
      host.state.reading = pullRequest(runningChecks)
      await runFor(w, MINUTE_WAITS * 2, { merge: host.merge }, (slept) => {
        if (slept === 5) host.state.reading = pullRequest()
      })
      expect(host.state.merged).toEqual([11])
      expect(w.launches).not.toContain('101')
    })

    test('running checks that turn red give a launch ten minutes after the red is read', async () => {
      const { w, host } = endedWithPullRequest(agent)
      host.state.reading = pullRequest(runningChecks)
      const at: number[] = []
      await runFor(w, MINUTE_WAITS + 9, { merge: host.merge }, (slept) => {
        if (slept === 5) host.state.reading = pullRequest(redChecks)
        at[slept] = w.launches.length
      })
      // Nothing starts while the checks run, nor in the ten minutes after the red is read.
      expect(at.slice(0, 5 + MINUTE_WAITS - 2).every((count) => count === 0)).toBe(true)
      expect(w.launches).toEqual(['101'])
    })

    for (const ending of ['killed', 'signal'] as const) {
      test(`an approved green pull request is merged at once with no launch, after a run ${ending === 'killed' ? 'killed while it watched' : 'ended by a signal'}`, async () => {
        const { w, host } = endedWithPullRequest(agent, ending)
        await runFor(w, MINUTE_WAITS * 2, { merge: host.merge })
        expect(host.state.merged).toEqual([11])
        expect(w.launches).not.toContain('101')
      })
    }

    test('with factory mode off an approved green pull request reads ready to merge and nothing starts', async () => {
      const { w, host } = endedWithPullRequest(agent, 'signal')
      host.state.factory = false
      const lines = await runFor(w, MINUTE_WAITS * 2, { merge: host.merge })
      expect(host.state.merged).toEqual([])
      expect(w.launches).toEqual([])
      expect(lines.join('\n')).toMatch(/^merge 1: ready to merge/m)
    })

    test('a run that ended by a signal with red checks is continued like one that was killed', async () => {
      const { w, host } = endedWithPullRequest(agent, 'signal')
      host.state.reading = pullRequest(redChecks)
      await runFor(w, MINUTE_WAITS + 2, { merge: host.merge })
      expect(w.launches).toEqual(['101'])
    })

    test('an answer that cannot tell yet neither starts the wait nor resets it', async () => {
      const { w, host } = endedWithPullRequest(agent)
      host.state.reading = pullRequest(redChecks)
      const at: number[] = []
      await runFor(w, MINUTE_WAITS + 2, { merge: host.merge }, (slept) => {
        // The reading cannot be tied to the published head between the fifth and the fifteenth wait.
        host.state.reading =
          slept >= 5 && slept < 15 ? pullRequest({ ...redChecks, ...unsettled }) : pullRequest(redChecks)
        at[slept] = w.launches.length
      })
      expect(at.slice(0, 15).every((count) => count === 0)).toBe(true)
      expect(w.launches).toEqual(['101'])
    })

    test('checks still running, a head not settled and a merge a person makes start nothing', async () => {
      const { w, host } = endedWithPullRequest(agent)
      host.state.reading = pullRequest(runningChecks)
      await runFor(w, MINUTE_WAITS * 2, { merge: host.merge })
      host.state.reading = pullRequest({ mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' })
      await runFor(w, MINUTE_WAITS * 2, { merge: host.merge })
      expect(w.launches).toEqual([])
      // A person merges it: the batch reads it merged and starts nothing for it.
      w.forge.set('1', merged(11))
      await runFor(w, MINUTE_WAITS * 2, { merge: host.merge })
      expect(w.launches).not.toContain('101')
      expect(host.state.merged).toEqual([])
    })

    test('a live process that comes up in the wait gives no launch', async () => {
      const { w, host } = endedWithPullRequest(agent)
      host.state.reading = pullRequest(redChecks)
      const lines = await runFor(
        w,
        MINUTE_WAITS * 3,
        { merge: host.merge, launchedProcessAlive: (task) => w.flags.launched.has(task.id) },
        (slept) => {
          if (slept === 10) w.flags.launched.add('1')
        }
      )
      expect(w.launches).toEqual([])
      expect(lines).toContain('task 1: the run is live again')
    })

    test('a live run that watches its pull request reads published and never counts toward a start', async () => {
      const { w, host } = endedWithPullRequest(agent)
      host.state.reading = pullRequest(redChecks)
      w.runs.set('1', { recorded: true, driverLive: true, publishedRound: 1, pause: null })
      const lines = await runFor(w, MINUTE_WAITS * 3, { merge: host.merge })
      expect(w.launches).toEqual([])
      expect(lines.some((line) => /^1: published$/m.test(line))).toBe(true)
      expect(lines.some((line) => line.includes('minutes of waiting'))).toBe(false)
    })

    test('a pause that waits for a person is not merged and not started', async () => {
      const { w, host } = endedWithPullRequest(agent)
      host.state.reading = pullRequest()
      w.runs.set('1', {
        recorded: true,
        driverLive: false,
        publishedRound: null,
        pause: { reason: 'escalation', disposition: 'awaiting_ruling' }
      })
      await runFor(w, MINUTE_WAITS * 2, { merge: host.merge })
      expect(w.launches).toEqual([])
      expect(host.state.reads).toBe(0)
    })

    test('a merged pull request is neither merged again nor started', async () => {
      const { w, host } = endedWithPullRequest(agent)
      w.forge.set('1', merged(11))
      await runFor(w, MINUTE_WAITS * 2, { merge: host.merge })
      expect(w.launches).not.toContain('101')
      expect(host.state.reads).toBe(0)
    })

    for (const ending of ['cancelled', 'none'] as const) {
      test(`a run ${ending === 'none' ? 'with no Engine run on this host' : 'whose Engine run was cancelled'} is not merged and not started`, async () => {
        const { w, host } = endedWithPullRequest(agent, ending)
        host.state.reading = pullRequest(redChecks)
        const lines = await runFor(w, MINUTE_WAITS * 2, { merge: host.merge })
        expect(w.launches).toEqual([])
        expect(host.state.reads).toBe(0)
        expect(lines.some((line) => /^1: published$/m.test(line))).toBe(true)
      })
    }

    test('a direct dispatch of the task is still refused while its pull request is open', async () => {
      const { batch, w, host } = endedWithPullRequest(agent)
      host.state.reading = pullRequest(redChecks)
      const { controller } = w.process({ ...realReaders, merge: host.merge })
      expect((await controller.dispatch(batch.tasks[0] as never)).outcome).toBe('has_run')
      expect(w.launches).toEqual([])
    })
  })
}

describe('a run that ended with its pull request open, the limit of starts', () => {
  test('starts with and without a pull request share the limit of three, then the hold a person sees', async () => {
    const { w, host } = endedWithPullRequest('claude')
    host.state.reading = pullRequest(redChecks)
    const comments: string[] = []
    const asked: string[] = []
    const person: Partial<BatchControllerDeps> = {
      postIssueComment: (issue, _marker, body) => {
        comments.push(`${issue}: ${body}`)
        return `https://example.test/issues/${issue}#issuecomment-5`
      },
      readCommentCreatedAt: async () => '2026-12-22T00:00:00.000Z',
      askPerson: () => {
        asked.push('asked')
      }
    }
    const noPullRequest: ForgeTaskReading = {
      pullRequest: 'none',
      remoteBranch: false,
      issueUpdatedAt: '2026-12-21T00:00:00.000Z',
      defaultBranchCommit: 'main-1'
    }
    // The first start continues the run on its open pull request; the pull request is then closed, and two more follow.
    await runFor(w, MINUTE_WAITS * 5, { merge: host.merge, ...person }, (slept) => {
      if (slept === MINUTE_WAITS + 5) w.forge.set('1', noPullRequest)
    })
    expect(w.launches).toEqual(['101', '101', '101'])
    expect(readStopContinuations(runtimeDir, scope, '1')).toBe(3)
    await runFor(w, MINUTE_WAITS * 3, { merge: host.merge, ...person })
    await runFor(w, 3, { merge: host.merge, ...person })
    expect(w.launches).toHaveLength(3)
    expect(readStartRefusal(runtimeDir, scope, '1')?.issueOnly).toBe(true)
    expect(comments).toHaveLength(1)
    expect(asked).toHaveLength(1)
  })

  test('a held start for a task whose pull request is open is released once the pull request is merged', async () => {
    const { w, host } = endedWithPullRequest('claude')
    host.state.reading = pullRequest(redChecks)
    for (let i = 0; i < 3; i += 1) await runFor(w, MINUTE_WAITS + 2, { merge: host.merge })
    expect(w.launches).toEqual(['101', '101', '101'])
    // The next end with no process is the hold; it is released when the pull request is merged.
    await runFor(w, 3, { merge: host.merge })
    expect(readStartRefusal(runtimeDir, scope, '1')?.issueOnly).toBe(true)
    host.state.reading = pullRequest()
    await runFor(w, 3, { merge: host.merge })
    expect(host.state.merged).toEqual([11])
    expect(readStartRefusal(runtimeDir, scope, '1')).toBeNull()
    // The merge releases the next task, which starts; task 1 is not started again.
    expect(w.launches.filter((issue) => issue === '101')).toHaveLength(3)
  })
})

// --- a process id given out again -----------------------------------------------

const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
})

/** A real process the test started, that no driver lock belongs to. */
function unrelatedProcess(): number {
  const child = spawn('sleep', ['300'], { stdio: 'ignore' })
  children.push(child)
  return child.pid as number
}

function lockPath(issue: number): string {
  return runPath(runtimeDir, issue, { area: 'task', file: 'driver.pid.json' })
}

function writeLock(issue: number, lock: { pid: number; startedAt: string; token?: string }): void {
  mkdirSync(dirname(lockPath(issue)), { recursive: true })
  writeFileSync(lockPath(issue), JSON.stringify(lock))
}

const THREE_WEEKS_AGO = () => new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString()

/** The same release the batch process is given. */
const release: NonNullable<BatchControllerDeps['releaseDriverLock']> = (task, pid, token) =>
  releaseEngineReservation(runtimeDir, task, pid, token)

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

for (const agent of ['claude', 'codex'] as const) {
  describe(`a driver lock whose process id another program holds now (${agent})`, () => {
    test('is removed once before the one continuation, and the other program is left running', async () => {
      const { w } = setUp(agent, 'none')
      const pid = unrelatedProcess()
      writeLock(101, { pid, startedAt: THREE_WEEKS_AGO(), token: 'old-driver' })
      let lockAtStart = null as boolean | null
      w.beforeLaunch.value = () => {
        lockAtStart = existsSync(lockPath(101))
      }
      const early = await runFor(w, MINUTE_WAITS - 1, { releaseDriverLock: release })
      expect(w.launches).toEqual([])
      expect(early.some((line) => /^1: stopped$/m.test(line))).toBe(true)
      expect(existsSync(lockPath(101))).toBe(true)

      const lines = await runFor(w, MINUTE_WAITS + 2, { releaseDriverLock: release })
      expect(w.launches).toEqual(['101'])
      expect(lines).toContain('dispatch 1: started (continuation 1 of 3)')
      expect(lockAtStart).toBe(false)
      expect(isAlive(pid)).toBe(true)
    })

    test('a lock a new driver replaced it with before the removal is kept and nothing starts', async () => {
      const { w } = setUp(agent, 'none')
      const pid = unrelatedProcess()
      writeLock(101, { pid, startedAt: THREE_WEEKS_AGO(), token: 'old-driver' })
      const replace: NonNullable<BatchControllerDeps['releaseDriverLock']> = (task, oldPid, token) => {
        writeLock(101, { pid: process.pid, startedAt: new Date().toISOString(), token: 'new-driver' })
        release(task, oldPid, token)
      }
      await runFor(w, MINUTE_WAITS + 2, { releaseDriverLock: replace })
      expect(w.launches).toEqual([])
      expect(readDriverLock(runtimeDir, 101)).toMatchObject({ pid: process.pid, token: 'new-driver' })
      expect(isAlive(pid)).toBe(true)
    })

    test('a lock whose process is dead reads as before and is not removed by the batch', async () => {
      const { w } = setUp(agent, 'dead')
      const lines = await runFor(w, MINUTE_WAITS + 2, { releaseDriverLock: release })
      expect(w.launches).toEqual(['101'])
      expect(lines).toContain('dispatch 1: started (continuation 1 of 3)')
      expect(JSON.parse(readFileSync(lockPath(101), 'utf8')).pid).toBe(999_999)
    })

    test('a lock written by a process that is alive and older than the lock holds the task', async () => {
      const { w } = setUp(agent, 'none')
      const pid = unrelatedProcess()
      writeLock(101, { pid, startedAt: new Date().toISOString(), token: 'driver' })
      const lines = await runFor(w, MINUTE_WAITS + 2, { releaseDriverLock: release })
      expect(w.launches).toEqual([])
      expect(lines.some((line) => /^1: running$/m.test(line))).toBe(true)
      expect(existsSync(lockPath(101))).toBe(true)
    })
  })
}

describe('a live driver is never read as gone', () => {
  const batch = () => makeBatch()
  const task = () => batch().tasks[0] as never

  for (const zone of ['Asia/Bangkok', 'America/Los_Angeles']) {
    test(`under the time zone ${zone}`, async () => {
      const was = process.env.TZ
      process.env.TZ = zone
      try {
        const pid = unrelatedProcess()
        writeLock(101, { pid, startedAt: new Date().toISOString(), token: 'driver' })
        const reading = await readRunOnThisHost(task(), { tranche }, runtimeDir)
        expect(reading.driverLive).toBe(true)
      } finally {
        if (was === undefined) delete process.env.TZ
        else process.env.TZ = was
      }
    })
  }

  test('a record written four minutes before the process started is inside the margin', async () => {
    const pid = unrelatedProcess()
    writeLock(101, { pid, startedAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(), token: 'driver' })
    expect((await readRunOnThisHost(task(), { tranche }, runtimeDir)).driverLive).toBe(true)
  })

  test('a start time that cannot be read reads running', async () => {
    const pid = unrelatedProcess()
    writeLock(101, { pid, startedAt: THREE_WEEKS_AGO(), token: 'driver' })
    const unreadable = (at: number, recordedAt: string) =>
      processStartedAfterRecord(at, recordedAt, {
        runPs: () => {
          throw new Error('ps failed')
        }
      })
    expect((await readRunOnThisHost(task(), { tranche }, runtimeDir, unreadable)).driverLive).toBe(true)
    // The same lock read with the real reader belongs to a later process.
    expect((await readRunOnThisHost(task(), { tranche }, runtimeDir)).driverLive).toBe(false)
  })
})

describe('the start time of a process', () => {
  test('reads the same instant under two time zones, within a few seconds of now', () => {
    const pid = unrelatedProcess()
    const was = process.env.TZ
    try {
      const starts = ['Asia/Bangkok', 'America/Los_Angeles'].map((zone) => {
        process.env.TZ = zone
        return readProcessStart(pid)?.getTime()
      })
      expect(starts[0]).toBeDefined()
      expect(starts[0]).toBe(starts[1])
      expect(Math.abs((starts[0] as number) - Date.now())).toBeLessThan(30_000)
    } finally {
      if (was === undefined) delete process.env.TZ
      else process.env.TZ = was
    }
  })

  test('is unknown when ps fails or prints what cannot be read', () => {
    expect(
      readProcessStart(4242, () => {
        throw new Error('no such process')
      })
    ).toBeNull()
    expect(readProcessStart(4242, () => 'not a time')).toBeNull()
    expect(readProcessStart(4242, () => '')).toBeNull()
    expect(readProcessStart(4242, () => 'Mon Dec  7 10:00:00 2026\n')?.toISOString()).toBe('2026-12-07T10:00:00.000Z')
  })

  test('asks ps with a fixed zone and locale', () => {
    let seen: NodeJS.ProcessEnv = {}
    readProcessStart(4242, (_, env) => {
      seen = env
      return ''
    })
    expect(seen.TZ).toBe('UTC')
    expect(seen.LC_ALL).toBe('C')
  })

  const start = () => 'Mon Dec 21 10:00:00 2026'
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 21, 10, 0, 0) - minutes * 60_000).toISOString()

  test('later than the record by more than five minutes is another process', () => {
    expect(processStartedAfterRecord(1, at(6), { runPs: start })).toBe(true)
    expect(processStartedAfterRecord(1, at(5), { runPs: start })).toBe(false)
    expect(processStartedAfterRecord(1, at(4), { runPs: start })).toBe(false)
    expect(processStartedAfterRecord(1, at(-60), { runPs: start })).toBe(false)
  })

  test('an unreadable record time reads as the same process', () => {
    expect(processStartedAfterRecord(1, 'yesterday-ish', { runPs: start })).toBe(false)
  })
})

// --- an infrastructure pause with no process left -------------------------------

type PauseReading = NonNullable<BatchRunReading['pause']>

const pausedFor = (reason: string, disposition: PauseReading['disposition'], detail?: string): BatchRunReading => ({
  recorded: true,
  driverLive: false,
  publishedRound: null,
  pause: { reason, disposition, ...(detail === undefined ? {} : { detail }) } as PauseReading
})

const USAGE_LIMIT_DETAIL = "Usage limit: claude's usage limit was reached; resets Mon, at 2026-12-22T09:00:00.000Z"

for (const agent of ['claude', 'codex'] as const) {
  describe(`an infrastructure pause that needs no person (${agent})`, () => {
    for (const disposition of ['resolved_resume', 'self_resuming'] as const) {
      for (const prState of ['none', 'open'] as const) {
        test(`${disposition} with pull request ${prState} starts once after ten minutes`, async () => {
          const batch = makeBatch(agent)
          const w = world(batch)
          recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
          w.runs.set('1', pausedFor('infrastructure', disposition))
          w.forge.set('1', prState === 'open' ? open(11) : { pullRequest: 'none', remoteBranch: false })
          const host = codeHost(w)
          host.state.reading = pullRequest(redChecks)
          const overrides = prState === 'open' ? { merge: host.merge } : {}
          const early = await runFor(w, MINUTE_WAITS - 1, overrides)
          expect(w.launches).toEqual([])
          expect(early.some((line) => /^1: stopped/m.test(line))).toBe(true)
          await runFor(w, MINUTE_WAITS + 2, overrides)
          expect(w.launches).toEqual(['101'])
        })
      }
    }

    test('is held for a person after three starts', async () => {
      const batch = makeBatch(agent)
      const w = world(batch)
      w.startClock.step = 60 * 60 * 1000
      recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
      w.runs.set('1', pausedFor('infrastructure', 'resolved_resume'))
      await runFor(w, MINUTE_WAITS * 5)
      expect(w.launches).toEqual(['101', '101', '101'])
      expect(readStopContinuations(runtimeDir, scope, '1')).toBe(3)
    })

    test('a live driver starts nothing', async () => {
      const batch = makeBatch(agent)
      const w = world(batch)
      recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
      w.runs.set('1', { ...pausedFor('infrastructure', 'resolved_resume'), driverLive: true })
      await runFor(w, MINUTE_WAITS * 2)
      expect(w.launches).toEqual([])
    })

    test('a live launched process starts nothing', async () => {
      const batch = makeBatch(agent)
      const w = world(batch)
      recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
      w.runs.set('1', pausedFor('infrastructure', 'resolved_resume'))
      await runFor(w, MINUTE_WAITS * 2, { launchedProcessAlive: () => true })
      expect(w.launches).toEqual([])
    })

    const left: [string, BatchRunReading, boolean][] = [
      ['an infrastructure pause that waits for a ruling', pausedFor('infrastructure', 'awaiting_ruling'), true],
      ['an infrastructure pause that has a ruling', pausedFor('infrastructure', 'ruled'), true],
      ['an infrastructure pause resolved as cancel', pausedFor('infrastructure', 'resolved_cancel'), true],
      ['an infrastructure pause that cannot be read', pausedFor('infrastructure', 'unreadable'), true],
      ['an unresolved usage-limit pause', pausedFor('infrastructure', 'self_resuming', USAGE_LIMIT_DETAIL), true],
      ['a stale_driver pause resolved as resume', pausedFor('stale_driver', 'resolved_resume'), true],
      ['a stale_driver pause that resumes by itself', pausedFor('stale_driver', 'self_resuming'), true],
      ['an escalation resolved as resume', pausedFor('escalation', 'resolved_resume'), true],
      ['a max_rounds pause that resumes by itself', pausedFor('max_rounds', 'self_resuming'), true],
      [
        'an infrastructure pause of a task this batch did not dispatch',
        pausedFor('infrastructure', 'resolved_resume'),
        false
      ]
    ]
    for (const [name, reading, dispatched] of left) {
      test(`${name} starts nothing and reads as before`, async () => {
        const batch = makeBatch(agent)
        const w = world(batch)
        if (dispatched) recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
        w.runs.set('1', reading)
        await runFor(w, MINUTE_WAITS * 2)
        expect(w.launches).toEqual([])
        const { controller } = w.process({ ...realReaders })
        const tick = await controller.tick()
        expect(tick.decisions.find((decision) => decision.id === '1')?.disposition.kind).toBe(
          reading.pause?.disposition === 'resolved_cancel' ? 'cancelled' : 'paused'
        )
      })
    }
  })
}

describe('a paused run that no process holds', () => {
  test('a paused run with no live process ends the batch with exit code 3', async () => {
    const batch = makeBatch()
    const w = world(batch)
    recordDispatchClaim(runtimeDir, repo, batch, batch.tasks[0] as never)
    const write = (file: string, value: unknown) => {
      const path = runPath(runtimeDir, 101, { area: 'task', file })
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(value))
    }
    write('driver.pid.json', { pid: 999_999, startedAt: '2026-12-22T00:00:00.000Z' })
    writePauseState(runtimeDir, {
      task: 101,
      round: 1,
      head: 'a'.repeat(40),
      branch: `task/${tranche}/1`,
      prNumber: null,
      reason: 'escalation',
      pausedAt: '2026-12-22T01:00:00.000Z'
    })
    const stop = new AbortController()
    const { controller, lines } = w.process({
      ...realReaders,
      readRun: (task) => readRunOnThisHost(task, batch, runtimeDir),
      // A batch that did not end by itself fails here in place of looping.
      sleep: async () => stop.abort()
    })
    expect(await controller.run(stop.signal)).toBe(BATCH_EXIT.paused)
    expect(lines.some((line) => line.includes('waits for the answer'))).toBe(false)
    expect(w.launches).toEqual([])
  })
})

describe('the batch over every plan, restarted', () => {
  const scopeOfAll = { batch: EVERY_PLAN_BATCH, repo }
  const planTasks: PlanTask[] = [101, 102].map((issue) => ({
    id: String(issue),
    issue,
    dependsOn: [],
    conflictsWith: [],
    plan: { tranche: `plan-${issue}`, number: '1', unfinishedBatch: false }
  }))

  function everyWorld() {
    recordBatch(runtimeDir, repo, { tranche: EVERY_PLAN_BATCH, agent: 'claude', capacity: 2 }, [])
    const w = world(makeBatch())
    /** A new process of the batch: the record read from disk, the plans read again. */
    const newProcess = (overrides: Partial<BatchControllerDeps> = {}) => {
      const record = readBatchRecord(runtimeDir, scopeOfAll) as BatchRecord
      const startDeps: TaskStartDeps = {
        ...w.startDeps,
        resolveIssue: (ref) => ('id' in ref ? Number(ref.tranche.replace('plan-', '')) : ref.issue)
      }
      const lines: string[] = []
      const controller = createBatchController(record, {
        runtimeDir,
        repo,
        readForge: async (_, tasks) =>
          new Map<string, ForgeTaskReading>(
            tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])
          ),
        readOutsideMerged: async () => false,
        readRun: (task) => w.runs.get(String(task.issue)) ?? NO_RUN,
        launchedProcessAlive: () => false,
        engineRunInFlight: () => false,
        startHandler: createBatchStartHandler(record, startDeps, () => startDeps.launch),
        everyPlan: { plans: { read: async () => planTasks, setAside: () => false }, otherLoops: (read) => [...read] },
        sleep: async () => {},
        log: (line) => lines.push(line),
        ...overrides
      })
      return { controller, lines }
    }
    return { ...w, newProcess }
  }

  const live: BatchRunReading = { ...NO_RUN, recorded: true, driverLive: true }

  test('every plan: a new process of the batch finds the runs it started and starts none twice', async () => {
    const w = everyWorld()
    await w.newProcess().controller.tick()
    expect([...w.launches].sort()).toEqual(['101', '102'])
    w.runs.set('101', live)
    w.runs.set('102', live)
    const again = await w.newProcess().controller.tick()
    expect(again.dispatched).toEqual([])
    expect(again.decisions.map(({ disposition }) => disposition.kind)).toEqual(['running', 'running'])
    expect(w.launches).toHaveLength(2)
    expect(readDispatchClaim(runtimeDir, scopeOfAll, '101')?.startedAt).toBeDefined()
  })

  test('every plan: a new process of the batch continues a stopped run it started', async () => {
    const w = everyWorld()
    w.startClock.step = 60 * 60 * 1000
    await w.newProcess().controller.tick()
    w.runs.set('101', { ...NO_RUN, recorded: true, stopped: true })
    w.runs.set('102', live)
    const stop = new AbortController()
    let slept = 0
    const { controller, lines } = w.newProcess({
      sleep: async () => {
        slept += 1
        if (slept >= MINUTE_WAITS + 2) stop.abort()
      }
    })
    await controller.run(stop.signal)
    expect(w.launches.filter((issue) => issue === '101')).toHaveLength(2)
    expect(w.launches.filter((issue) => issue === '102')).toHaveLength(1)
    expect(lines).toContain('dispatch 101: started (continuation 1 of 3)')
  })

  test('every plan: the replacement on new loop source is started with --all', () => {
    const input = { tranche: EVERY_PLAN_BATCH, agent: 'codex' as const, everyPlan: true }
    const { argv } = replacementCommand('/checkout', 'origin', input, {
      capacity: 2,
      model: undefined,
      effort: undefined
    })
    expect(argv.slice(argv.indexOf('batch'))).toEqual(['batch', 'run', '--all', '--agent', 'codex', '--capacity', '2'])
    expect(foregroundArgv(input)).toEqual(['batch', 'run', '--all', '--agent', 'codex'])
  })
})
