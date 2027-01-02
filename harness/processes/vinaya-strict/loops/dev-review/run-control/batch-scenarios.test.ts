import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type BatchControllerDeps,
  createBatchController,
  createBatchStartHandler,
  type ForgeTaskReading
} from './batch-controller'
import { type BatchRunReading, NO_RUN } from './batch-eligibility'
import {
  defaultMergeStepDeps,
  type MergeReading,
  type MergeStepDeps,
  type MergeStepOutcome,
  stepMerge
} from './batch-merge'
import { type BatchRecord, recordBatch } from './batch-record'
import type { StartRecord, TaskStartDeps } from './start'

/**
 * Fault scenarios for a whole batch, driven against a fake code host, fake task runs and a fake clock. Nothing here
 * reaches a forge or launches an agent. The scenario list below is a constant: the suite iterates it, so a scenario
 * dropped from the suite is a failing test.
 */
export const SCENARIOS = [
  'independent tasks run in parallel within capacity',
  'a dependency releases only after its pull request is merged',
  'a conflicting sibling waits',
  'two starts race on one task and one worker starts',
  'the controller dies after a merge and before the next dispatch and the restart dispatches once',
  'a paused task does not block an unrelated ready task',
  'factory mode off stops at ready to merge',
  'a listed change waits for a person while the batch continues',
  'a send-back after approval blocks the merge'
] as const

type Scenario = (typeof SCENARIOS)[number]

const covered = new Set<string>()

/** Registers the one test case a listed scenario has. */
function scenario(name: Scenario, body: () => Promise<void>): void {
  covered.add(name)
  test(name, body)
}

const repo = { owner: 'acme', repo: 'widgets' }
const tranche = 'published-plan'
const ISSUES: Record<string, number> = { '1': 101, '2': 102, '3': 103 }
const HEAD = 'a'.repeat(40)
const PUBLISHED: BatchRunReading = { recorded: true, driverLive: false, publishedRound: 1, pause: null }
const PAUSED: BatchRunReading = {
  recorded: true,
  driverLive: false,
  publishedRound: null,
  pause: { reason: 'max_rounds', disposition: 'awaiting_ruling' }
}

const open = (pr: number): ForgeTaskReading => ({ pullRequest: 'open', remoteBranch: true, openPullRequest: pr })
const merged = (pr: number): ForgeTaskReading => ({ pullRequest: 'merged', remoteBranch: true, mergedPullRequest: pr })

let runtimeDir: string

beforeEach(() => {
  runtimeDir = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-scenarios-'))
})

afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

function makeBatch(
  tasks: { id: string; dependsOn?: string[]; conflictsWith?: string[] }[],
  capacity: number
): BatchRecord {
  return recordBatch(
    runtimeDir,
    repo,
    { tranche, agent: 'claude', capacity },
    tasks.map(({ id, dependsOn = [], conflictsWith = [] }) => ({
      id,
      issue: ISSUES[id] as number,
      dependsOn,
      conflictsWith
    }))
  )
}

/** A merge reading no condition holds back. */
function cleanReading(overrides: Partial<MergeReading> = {}): MergeReading {
  return {
    number: 11,
    branch: `task/${tranche}/1`,
    author: 'daniboomerang',
    head: HEAD,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    facts: { head: HEAD, ci: 'green', gate: 'green', codeReview: 'APPROVE', security: 'PASS' },
    checks: {
      head: HEAD,
      runs: [
        {
          name: 'unit',
          required: true,
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          stepCount: 4,
          checkSuiteId: 1,
          startedAt: '2026-01-01T00:00:00Z'
        }
      ],
      statuses: []
    },
    workflowRuns: [],
    unconsumedSendBack: false,
    rulingAfterPublication: false,
    ...overrides
  }
}

/**
 * The fake world: a code host and this host's run records the test moves by hand, a start handler whose launch is
 * recorded instead of started, and a clock that never moves. `process` builds a batch process over the same records.
 */
function world(batch: BatchRecord) {
  const forge = new Map<string, ForgeTaskReading>()
  const runs = new Map<string, BatchRunReading>()
  const launches: string[] = []
  const merges: { pr: number; head: string }[] = []
  const writes: { action: string; target: string }[] = []
  const live = { launching: 0, peak: 0 }
  const store = new Map<string, StartRecord>()
  const mergeState = { factoryMode: true, reading: cleanReading() }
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
      live.launching += 1
      live.peak = Math.max(live.peak, live.launching)
      launches.push(String(target.issue))
      // Yield so that launches of one tick overlap when the controller starts them in parallel.
      await new Promise((resolve) => setTimeout(resolve, 15))
      live.launching -= 1
      return { status: 'confirmed', pid: null }
    },
    now: () => '2026-12-15T00:00:00.000Z'
  }
  const mergeDeps: MergeStepDeps = {
    repo,
    readFactoryMode: () => mergeState.factoryMode,
    readRequiredCheck: () => null,
    readBranchRequiredChecks: () => ({ names: [] }),
    readPrincipals: () => ['daniboomerang'],
    readReading: () => mergeState.reading,
    readPublishedHead: () => HEAD,
    isReleasePr: () => false,
    merge: async (pr, head) => {
      merges.push({ pr, head })
      for (const [id, reading] of forge) if (reading.openPullRequest === pr) forge.set(id, merged(pr))
    },
    recordWrite: (write) => {
      writes.push(write)
    }
  }
  /** A batch process: a fresh controller over the same records. `withMerge` wires the real merge step to the fakes. */
  const process = (withMerge = false, overrides: Partial<BatchControllerDeps> = {}) =>
    createBatchController(batch, {
      runtimeDir,
      repo,
      readForge: async (_, tasks) =>
        new Map(tasks.map((task) => [task.id, forge.get(task.id) ?? { pullRequest: 'none', remoteBranch: false }])),
      readOutsideMerged: async () => false,
      readRun: (task) => runs.get(task.id) ?? NO_RUN,
      launchedProcessAlive: () => false,
      engineRunInFlight: () => false,
      startHandler: createBatchStartHandler(batch, startDeps, () => startDeps.launch),
      merge: withMerge ? (task, pr) => stepMerge(mergeDeps, tranche, task, pr) : undefined,
      sleep: async () => {},
      now: () => new Date('2026-12-15T00:00:00.000Z'),
      ...overrides
    })
  return { forge, runs, launches, merges, writes, live, mergeState, mergeDeps, process }
}

const kinds = (decisions: readonly { id: string; disposition: { kind: string } }[]) =>
  decisions.map(({ id, disposition }) => [id, disposition.kind])

describe('batch fault scenarios', () => {
  scenario('independent tasks run in parallel within capacity', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2' }, { id: '3' }], 2)
    const w = world(batch)
    const { decisions, dispatched } = await w.process().tick()
    expect(kinds(decisions)).toEqual([
      ['1', 'ready'],
      ['2', 'ready'],
      ['3', 'waiting_capacity']
    ])
    expect(dispatched.map(({ task, outcome }) => [task, outcome])).toEqual([
      ['1', 'started'],
      ['2', 'started']
    ])
    expect(w.launches.sort()).toEqual(['101', '102'])
    // Both launches were in flight at once, and never more than the capacity.
    expect(w.live.peak).toBe(2)
  })

  scenario('a dependency releases only after its pull request is merged', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }], 2)
    const w = world(batch)
    const controller = w.process()
    expect(kinds((await controller.tick()).decisions)).toEqual([
      ['1', 'ready'],
      ['2', 'waiting_dependency']
    ])
    // A published run, an open pull request and a closed one never release the dependant.
    w.runs.set('1', PUBLISHED)
    w.forge.set('1', open(11))
    expect(kinds((await controller.tick()).decisions)).toEqual([
      ['1', 'published'],
      ['2', 'waiting_dependency']
    ])
    w.forge.set('1', { pullRequest: 'closed', remoteBranch: true })
    expect((await controller.tick()).decisions[1]?.disposition.kind).toBe('waiting_dependency')
    expect(w.launches).toEqual(['101'])

    w.forge.set('1', merged(11))
    const released = await controller.tick()
    expect(kinds(released.decisions)).toEqual([
      ['1', 'merged'],
      ['2', 'ready']
    ])
    expect(released.dispatched.map(({ task, outcome }) => [task, outcome])).toEqual([['2', 'started']])
    expect(w.launches).toEqual(['101', '102'])
  })

  scenario('a conflicting sibling waits', async () => {
    const batch = makeBatch([{ id: '1', conflictsWith: ['#102'] }, { id: '2' }], 2)
    const w = world(batch)
    const controller = w.process()
    const first = await controller.tick()
    expect(kinds(first.decisions)).toEqual([
      ['1', 'ready'],
      ['2', 'waiting_conflict']
    ])
    expect(w.launches).toEqual(['101'])

    // The sibling's open pull request still holds the conflict, with spare capacity.
    w.runs.set('1', PUBLISHED)
    w.forge.set('1', open(11))
    const published = await controller.tick()
    expect(kinds(published.decisions)).toEqual([
      ['1', 'published'],
      ['2', 'waiting_conflict']
    ])
    expect(published.dispatched).toEqual([])

    w.forge.set('1', merged(11))
    const released = await controller.tick()
    expect(released.dispatched.map(({ task }) => task)).toEqual(['2'])
    expect(w.launches).toEqual(['101', '102'])
  })

  scenario('two starts race on one task and one worker starts', async () => {
    const batch = makeBatch([{ id: '1' }], 1)
    const w = world(batch)
    const task = batch.tasks[0] as BatchRecord['tasks'][number]
    // Two dispatches inside one process and one from a second batch process for the same tranche, all at once.
    const inProcess = w.process()
    const other = w.process()
    const outcomes = await Promise.all([inProcess.dispatch(task), inProcess.dispatch(task), other.dispatch(task)])
    // The two dispatches in one process share one in-flight call, so they report one and the same outcome.
    expect(outcomes[0]).toEqual(outcomes[1])
    expect(outcomes.map(({ outcome }) => outcome).sort()).toEqual(['held_elsewhere', 'started', 'started'])
    expect(w.launches).toEqual(['101'])
    // Afterwards the claim answers every later start.
    expect((await other.dispatch(task)).outcome).toBe('already_claimed')
    expect(w.launches).toEqual(['101'])
  })

  scenario(
    'the controller dies after a merge and before the next dispatch and the restart dispatches once',
    async () => {
      const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }], 2)
      const w = world(batch)
      w.runs.set('1', PUBLISHED)
      w.forge.set('1', open(11))
      // The first process merges task 1 and dies before it dispatches task 2.
      const dying = w.process(false, {
        merge: async (_task, pr) => {
          w.forge.set('1', merged(pr))
          throw new Error('process killed after the merge')
        }
      })
      await expect(dying.tick()).rejects.toThrow('process killed after the merge')
      expect(w.launches).toEqual([])

      const restarted = await w.process().tick()
      expect(restarted.dispatched.map(({ task, outcome }) => [task, outcome])).toEqual([['2', 'started']])
      expect(w.launches).toEqual(['102'])
      // A further restart finds the dispatch claimed and starts nothing.
      const again = await w.process().tick()
      expect(again.dispatched.map(({ outcome }) => outcome)).toEqual(['already_claimed'])
      expect(w.launches).toEqual(['102'])
    }
  )

  scenario('a paused task does not block an unrelated ready task', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2' }, { id: '3', dependsOn: ['#101'] }], 2)
    const w = world(batch)
    w.runs.set('1', PAUSED)
    const { decisions, dispatched } = await w.process().tick()
    expect(kinds(decisions)).toEqual([
      ['1', 'paused'],
      ['2', 'ready'],
      ['3', 'waiting_dependency']
    ])
    expect(decisions[0]?.disposition).toMatchObject({ kind: 'paused', addressee: 'principal' })
    expect(dispatched.map(({ task, outcome }) => [task, outcome])).toEqual([['2', 'started']])
    // The batch never continues the paused task itself.
    expect(w.launches).toEqual(['102'])
  })

  scenario('factory mode off stops at ready to merge', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }], 2)
    const w = world(batch)
    w.mergeState.factoryMode = false
    w.runs.set('1', PUBLISHED)
    w.forge.set('1', open(11))
    const controller = w.process(true)
    const result = await controller.tick()
    expect(result.merges.map(({ task, outcome }) => [task, outcome])).toEqual([
      ['1', { kind: 'ready_to_merge', head: HEAD }]
    ])
    expect(w.merges).toEqual([])
    expect(w.writes).toEqual([])
    expect(result.dispatched).toEqual([])
    expect(w.launches).toEqual([])

    // Continues once a person merges it.
    w.forge.set('1', merged(11))
    const after = await controller.tick()
    expect(after.dispatched.map(({ task }) => task)).toEqual(['2'])
    expect(w.merges).toEqual([])
  })

  test('a line added to the personal file holds a running batch, and removing it lets a later step merge', async () => {
    const folder = join(runtimeDir, 'checkout')
    execFileSync('git', ['init', '-q', folder])
    const file = join(folder, 'vinaya.config.local.json')
    const batch = makeBatch([{ id: '1' }, { id: '2' }], 2)
    const w = world(batch)
    const real = defaultMergeStepDeps(repo, () => Buffer.from('{"factoryMode":true}').toString('base64'), folder)
    const deps: MergeStepDeps = {
      ...w.mergeDeps,
      readFactoryMode: real.readFactoryMode,
      readPersonalHold: real.readPersonalHold
    }
    const controller = w.process(true, {
      merge: (task, pr) =>
        stepMerge(
          { ...deps, readReading: () => cleanReading({ branch: `task/${tranche}/${task.id}` }) },
          tranche,
          task,
          pr
        )
    })
    w.runs.set('1', PUBLISHED)
    w.forge.set('1', open(11))
    await controller.tick()
    expect(w.merges).toEqual([{ pr: 11, head: HEAD }])

    writeFileSync(file, '{"factoryMode":false}')
    w.runs.set('2', PUBLISHED)
    w.forge.set('2', open(12))
    const held = await controller.tick()
    expect(held.merges.map(({ outcome }) => outcome.kind)).toEqual(['ready_to_merge'])
    expect(w.merges).toEqual([{ pr: 11, head: HEAD }])

    rmSync(file)
    await controller.tick()
    expect(w.merges).toEqual([
      { pr: 11, head: HEAD },
      { pr: 12, head: HEAD }
    ])
  })

  scenario('a listed change waits for a person while the batch continues', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2' }, { id: '3', dependsOn: ['#101'] }], 2)
    const w = world(batch)
    w.runs.set('1', PUBLISHED)
    w.runs.set('2', PUBLISHED)
    w.forge.set('1', open(11))
    w.forge.set('2', open(12))
    const controller = w.process(true, {
      merge: (task, pr) =>
        stepMerge(
          {
            ...w.mergeDeps,
            readReading: () => cleanReading({ branch: `task/${tranche}/${task.id}`, baseRef: 'main' }),
            readRiskyChanges: () => [{ name: 'Billing', paths: ['payments'], person: 'octocat' }],
            readChangedFiles: () => ({
              baseOid: HEAD,
              files: task.id === '1' ? ['payments/charge.ts'] : ['invoice.ts']
            }),
            readPrBase: () => ({ ref: 'main', oid: HEAD })
          },
          tranche,
          task,
          pr
        )
    })
    const tick = await controller.tick()
    expect(tick.merges[0]?.outcome).toMatchObject({ kind: 'ready_to_merge', riskyTouches: [{ name: 'Billing' }] })
    expect(w.merges).toEqual([{ pr: 12, head: HEAD }])
    expect(w.launches).toEqual([])
    expect((await controller.tick()).merges[0]?.outcome.kind).toBe('ready_to_merge')
    w.forge.set('1', merged(11))
    expect((await controller.tick()).dispatched.map(({ task }) => task)).toEqual(['3'])
    expect(w.merges).toEqual([{ pr: 12, head: HEAD }])
  })

  scenario('a send-back after approval blocks the merge', async () => {
    const batch = makeBatch([{ id: '1' }, { id: '2', dependsOn: ['#101'] }], 2)
    const w = world(batch)
    w.runs.set('1', PUBLISHED)
    w.forge.set('1', open(11))
    w.mergeState.reading = cleanReading({ unconsumedSendBack: true })
    const controller = w.process(true)
    const blocked = await controller.tick()
    const outcome: MergeStepOutcome | undefined = blocked.merges[0]?.outcome
    expect(outcome?.kind).toBe('waiting')
    expect(outcome && outcome.kind === 'waiting' ? outcome.reasons.join(' ') : '').toContain('send-back')
    expect(w.merges).toEqual([])
    expect(w.writes).toEqual([])
    expect(blocked.dispatched).toEqual([])

    // Once the send-back is consumed, the same pull request merges and releases its dependant.
    w.mergeState.reading = cleanReading()
    const released = await controller.tick()
    expect(w.merges).toEqual([{ pr: 11, head: HEAD }])
    expect(released.dispatched.map(({ task }) => task)).toEqual(['2'])
  })
})

describe('scenario coverage', () => {
  test('every listed scenario has a test case', () => {
    expect(SCENARIOS.filter((name) => !covered.has(name))).toEqual([])
  })

  test('the case registered for a scenario is not one outside the list', () => {
    expect([...covered].filter((name) => !(SCENARIOS as readonly string[]).includes(name))).toEqual([])
  })
})

afterAll(() => {
  covered.clear()
})
