import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BATCH_EXIT,
  type BatchControllerDeps,
  createBatchController,
  createBatchStartHandler,
  type ForgeTaskReading
} from './batch-controller'
import { type BatchRunReading, NO_RUN } from './batch-eligibility'
import type { MergeStepOutcome } from './batch-merge'
import { batchCompletionPath, type BatchRecord, readBatchCompletion, recordBatch } from './batch-record'
import type { StartRecord, TaskStartDeps } from './start'

const repo = { owner: 'acme', repo: 'widgets' }
const tranche = 'published-plan'
const ISSUES: Record<string, number> = { '1': 101, '2': 102, '3': 103 }
const PUBLISHED: BatchRunReading = { recorded: true, driverLive: false, publishedRound: 1, pause: null }
const CANCELLED_PAUSE: BatchRunReading = {
  recorded: true,
  driverLive: false,
  publishedRound: null,
  pause: { reason: 'escalation', disposition: 'resolved_cancel' }
}

let runtimeDir: string

beforeEach(() => {
  runtimeDir = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-completion-'))
})

afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

function makeBatch(tasks: { id: string; dependsOn?: string[] }[]): BatchRecord {
  return recordBatch(
    runtimeDir,
    repo,
    { tranche, agent: 'claude', capacity: 2 },
    tasks.map(({ id, dependsOn = [] }) => ({ id, issue: ISSUES[id] as number, dependsOn, conflictsWith: [] }))
  )
}

/** A code host the test moves by hand, and the launches the batch made against it. */
function world(batch: BatchRecord) {
  const forge = new Map<string, ForgeTaskReading>()
  const runs = new Map<string, BatchRunReading>()
  const notPlanned = new Set<number>()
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
  const completedAt = new Date(Date.parse(batch.createdAt) + 90_000)
  const deps = (overrides: Partial<BatchControllerDeps> = {}): BatchControllerDeps => ({
    runtimeDir,
    repo,
    readForge: async (_, tasks) =>
      new Map(tasks.map((task) => [task.id, forge.get(task.id) ?? { pullRequest: 'none', remoteBranch: false }])),
    readOutsideMerged: async () => false,
    readRun: (task) => runs.get(task.id) ?? NO_RUN,
    launchedProcessAlive: () => false,
    engineRunInFlight: () => false,
    readNotPlanned: async (issue) => notPlanned.has(issue),
    readRulings: async (task) => (task.id === '1' ? 3 : 0),
    now: () => completedAt,
    startHandler: createBatchStartHandler(batch, startDeps, () => startDeps.launch),
    sleep: async () => {},
    ...overrides
  })
  return { forge, runs, notPlanned, launches, deps }
}

const open = (pr: number): ForgeTaskReading => ({ pullRequest: 'open', remoteBranch: true, openPullRequest: pr })
const merged = (pr: number): ForgeTaskReading => ({ pullRequest: 'merged', remoteBranch: true, mergedPullRequest: pr })

describe('batch continuation after a merge', () => {
  test('a dependant starts in the same tick that merges its dependency', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }])
    const w = world(batch)
    w.forge.set('1', open(11))
    w.runs.set('1', PUBLISHED)
    const merges: number[] = []
    const merge = async (_task: unknown, pr: number): Promise<MergeStepOutcome> => {
      merges.push(pr)
      w.forge.set('1', merged(11))
      return { kind: 'merged', head: 'a'.repeat(40) }
    }
    const result = await createBatchController(batch, w.deps({ merge })).tick()
    expect(merges).toEqual([11])
    expect(w.launches).toHaveLength(1)
    expect(result.dispatched.map(({ task, outcome }) => `${task}:${outcome}`)).toEqual(['2:started'])
    expect(result.completed).toBeNull()
  })

  test('a pull request merged by a person starts its dependant in the tick that reads it merged', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }])
    const w = world(batch)
    w.forge.set('1', merged(11))
    const result = await createBatchController(batch, w.deps()).tick()
    expect(result.dispatched.map(({ task }) => task)).toEqual(['2'])
    expect(w.launches).toHaveLength(1)
  })

  test('a failed merge call releases nothing', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }])
    const w = world(batch)
    w.forge.set('1', open(11))
    w.runs.set('1', PUBLISHED)
    const merge = async (): Promise<MergeStepOutcome> => ({ kind: 'refused', message: 'head moved' })
    const result = await createBatchController(batch, w.deps({ merge })).tick()
    expect(result.merges.map(({ outcome }) => outcome.kind)).toEqual(['refused'])
    expect(w.launches).toEqual([])
    expect(result.dispatched).toEqual([])
  })

  test('a merge call that failed after the request landed releases the dependant only through the fresh read', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }])
    const w = world(batch)
    w.forge.set('1', open(11))
    w.runs.set('1', PUBLISHED)
    const merge = async (): Promise<MergeStepOutcome> => {
      w.forge.set('1', merged(11))
      return { kind: 'refused', message: 'connection reset after the request was sent' }
    }
    await createBatchController(batch, w.deps({ merge })).tick()
    expect(w.launches).toHaveLength(1)
  })
})

describe('batch completion', () => {
  test('a published task and a task ready to merge keep the batch open', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const w = world(batch)
    w.forge.set('1', merged(11))
    w.forge.set('2', open(12))
    w.runs.set('2', PUBLISHED)
    const merge = async (): Promise<MergeStepOutcome> => ({ kind: 'ready_to_merge', head: 'b'.repeat(40) })
    const result = await createBatchController(batch, w.deps({ merge })).tick()
    expect(result.completed).toBeNull()
    expect(existsSync(batchCompletionPath(runtimeDir, { batch: tranche, repo }))).toBe(false)
  })

  test('a closed Issue with no merged pull request is not a merge and does not complete the batch', async () => {
    const batch = makeBatch([{ id: '1' }])
    const w = world(batch)
    w.forge.set('1', { pullRequest: 'closed', remoteBranch: false })
    const result = await createBatchController(batch, w.deps()).tick()
    expect(result.completed).toBeNull()
    expect(readBatchCompletion(runtimeDir, { batch: tranche, repo })).toBeNull()
  })

  test('the completed record lists outcomes, ruling counts and wall time, and a completed batch starts nothing', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2' }, { id: '3' }])
    const w = world(batch)
    w.forge.set('1', merged(11))
    w.runs.set('2', CANCELLED_PAUSE)
    w.notPlanned.add(ISSUES['3'] as number)
    const controller = createBatchController(batch, w.deps())
    const result = await controller.tick()
    expect(result.completed?.wallTimeMs).toBe(90_000)
    expect(result.completed?.tasks).toEqual([
      { id: '1', issue: 101, outcome: { kind: 'merged', pullRequest: 11 }, rulings: 3 },
      { id: '2', issue: 102, outcome: { kind: 'cancelled', cause: 'pause_resolved_as_cancel' }, rulings: 0 },
      { id: '3', issue: 103, outcome: { kind: 'cancelled', cause: 'issue_closed_as_not_planned' }, rulings: 0 }
    ])
    expect(readBatchCompletion(runtimeDir, { batch: tranche, repo })).toEqual(result.completed)

    // Whatever the code host says later, a completed batch starts no task.
    w.forge.clear()
    w.runs.clear()
    w.notPlanned.clear()
    const later = await controller.tick()
    expect(later.completed).toEqual(result.completed)
    expect(later.dispatched).toEqual([])
    expect(w.launches).toEqual([])
  })

  test('run ends with the merged exit when every task merged, and records the completion once', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const w = world(batch)
    w.forge.set('1', merged(11))
    w.forge.set('2', merged(12))
    const code = await createBatchController(batch, w.deps()).run()
    expect(code).toBe(BATCH_EXIT.merged)
    expect(readBatchCompletion(runtimeDir, { batch: tranche, repo })?.tasks.map(({ id }) => id)).toEqual(['1', '2'])
    expect(await createBatchController(batch, w.deps()).run()).toBe(BATCH_EXIT.merged)
    expect(w.launches).toEqual([])
  })

  test('the completing tick writes its own table before the completion line', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const w = world(batch)
    w.forge.set('1', merged(11))
    w.forge.set('2', open(12))
    w.runs.set('2', { recorded: true, driverLive: true, publishedRound: null, pause: null })
    const lines: string[] = []
    const sleep = async () => {
      w.forge.set('2', merged(12))
    }
    const code = await createBatchController(batch, w.deps({ log: (line) => lines.push(line), sleep })).run()
    expect(code).toBe(BATCH_EXIT.merged)
    const end = lines.findIndex((line) => line.startsWith('batch completed in'))
    expect(end).toBeGreaterThan(0)
    expect(lines.slice(end - 2, end)).toEqual(['1: merged', '2: merged'])
    expect(lines.slice(0, end - 2).join('\n')).toContain('2: running')
    expect(lines[end]).toMatch(/: 1 merged, 3 rulings; 2 merged, 0 rulings$/)
    expect(lines.slice(end - 2).filter((line) => line.endsWith(': running'))).toEqual([])
  })

  test('a start that finds the completed record writes one line per task from it', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2' }])
    const w = world(batch)
    w.forge.set('1', merged(11))
    w.forge.set('2', merged(12))
    await createBatchController(batch, w.deps()).run()
    const lines: string[] = []
    const code = await createBatchController(batch, w.deps({ log: (line) => lines.push(line) })).run()
    expect(code).toBe(BATCH_EXIT.merged)
    const end = lines.findIndex((line) => line.startsWith('batch completed in'))
    expect(lines.slice(0, end)).toEqual(['1: merged', '2: merged'])
  })
})
