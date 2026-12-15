import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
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
import { type BatchRecord, batchRecordPath, recordBatch, recordDispatchClaim } from './batch-record'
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

function makeBatch(): BatchRecord {
  return recordBatch(runtimeDir, repo, { tranche, agent: 'claude', capacity: 2 }, [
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
      launches.push(String(target.issue))
      return { status: 'confirmed', pid: null }
    },
    now: () => '2026-12-15T00:00:00.000Z'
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
  return { forge, runs, launches, flags, process }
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
    expect(decisions.find(({ id }) => id === '1')?.disposition.kind).toBe('running')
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
