import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { connect, type ReadableLogRecord } from '@attalabs/vinaya-log-sdk/writer'
import { taskToolError } from '@harness/kernel/tools/catalog/task-tools'
import { type BatchControllerDeps, createBatchController, type ForgeTaskReading } from './batch-controller'
import { type BatchRunReading, NO_RUN } from './batch-eligibility'
import { defaultMergeStepDeps, type MergeDecision, type MergeStepOutcome } from './batch-merge'
import {
  batchRecordPath,
  readBatchRecord,
  type BatchTask,
  recordBatch,
  recordBatchLogTransition,
  recordDispatchClaim,
  recordStartRefusal
} from './batch-record'
import {
  inspectBatchStatusMerge,
  OWN_START_NOTE,
  readBatchRows,
  renderBatchStatus,
  renderPlanTable
} from './batch-status'
import { readRunOnThisHost } from './batch-controller'
import { writeDriverLock, writePauseState } from '../driver/pause-resume.js'
import { batchLogRecordExists } from './batch-run'
import type { PlanTask } from './batch-controller'
import { EVERY_PLAN_BATCH, markDispatchStarted } from './batch-record'
import {
  removeTrackerOnlyWorlds,
  TWO_OPEN_TASKS_SNAPSHOT,
  trackerOnlyWorld
} from '@harness/workflow/tests/tracker-only-world'
import { readEveryPlanRows } from './batch-status'

const repo = { owner: 'acme', repo: 'widgets' }
const tranche = 'status-test'
const head = 'a'.repeat(40)
const running: BatchRunReading = { ...NO_RUN, recorded: true, driverLive: true }
const published: BatchRunReading = { ...NO_RUN, recorded: true, publishedRound: 1 }
const open = (pr: number): ForgeTaskReading => ({ pullRequest: 'open', remoteBranch: true, openPullRequest: pr })
const merged = (pr: number): ForgeTaskReading => ({ pullRequest: 'merged', remoteBranch: true, mergedPullRequest: pr })
const task = (n: number, edges?: Partial<Pick<BatchTask, 'dependsOn' | 'conflictsWith'>>): BatchTask => ({
  id: String(n),
  issue: 100 + n,
  dependsOn: [],
  conflictsWith: [],
  ...edges
})

let root: string
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-status-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function world(tasks: BatchTask[], runtimeDir = root) {
  const batch = recordBatch(runtimeDir, repo, { tranche, agent: 'codex', capacity: 2 }, tasks)
  const forge = new Map<string, ForgeTaskReading>()
  const runs = new Map<string, BatchRunReading>()
  const cancelled = new Set<number>()
  const actions: string[] = []
  const deps: BatchControllerDeps = {
    runtimeDir,
    repo,
    readForge: async () => forge,
    readRun: ({ id }) => runs.get(id) ?? NO_RUN,
    readOutsideMerged: async () => false,
    readNotPlanned: async (issue) => cancelled.has(issue),
    launchedProcessAlive: () => false,
    engineRunInFlight: () => false,
    readRulings: async () => 2,
    now: () => new Date(Date.parse(batch.createdAt) + 600),
    startHandler: async (input) => {
      const run = input as { tranche: string; id: string }
      actions.push(`start ${run.id}`)
      runs.set(run.id, running)
      return {
        ok: true,
        result: { requestId: run.id, run, started: true, startedAt: batch.createdAt, mode: 'attended' }
      }
    }
  }
  return { batch, deps, forge, runs, cancelled, actions }
}

test('status uses the default branch policy and shows the listed part, file and person', async () => {
  const w = world([task(1)])
  w.runs.set('1', published)
  w.forge.set('1', open(11))
  const riskyChanges = [{ name: 'Billing', paths: ['payments'], person: 'octocat' }]
  let factoryMode = true
  let changedFile = 'payments/charge.ts'
  const deps = defaultMergeStepDeps(
    repo,
    () => Buffer.from(JSON.stringify({ factoryMode, riskyChanges })).toString('base64'),
    tmpdir()
  )
  deps.readPrincipals = () => []
  deps.readBranchRequiredChecks = () => ({ names: [] })
  deps.readPublishedHead = () => head
  deps.readChangedFiles = () => ({ baseOid: head, files: [changedFile] })
  deps.readReading = () => ({
    number: 11,
    branch: `task/${tranche}/1`,
    baseRef: 'main',
    author: 'octocat',
    head,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    facts: { head, ci: 'green', gate: 'green', codeReview: 'APPROVE', security: 'PASS' },
    checks: {
      head,
      runs: [
        {
          name: 'unit',
          required: true,
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          stepCount: 1,
          checkSuiteId: null,
          startedAt: null
        }
      ],
      statuses: []
    },
    workflowRuns: [],
    unconsumedSendBack: false,
    rulingAfterPublication: false
  })
  const rows = () => readBatchRows(w.batch, w.deps, (task, pr) => inspectBatchStatusMerge(deps, tranche, task, pr))
  expect((await rows())[0]).toMatchObject({
    disposition: 'ready_to_merge',
    reason: 'waiting for a person to merge: Billing (payments/charge.ts) — @octocat'
  })
  factoryMode = false
  expect((await rows())[0]).toMatchObject({ disposition: 'ready_to_merge' })
  expect((await rows())[0]).not.toHaveProperty('reason')
  factoryMode = true
  changedFile = 'invoice.ts'
  expect((await rows())[0]).toMatchObject({ disposition: 'ready_to_merge' })
  expect((await rows())[0]).not.toHaveProperty('reason')
})

test('a stopped task reads stopped with its reason, in the table and in JSON', async () => {
  const w = world([task(1), task(2)])
  w.runs.set('1', { ...NO_RUN, recorded: true, stopped: true })
  const rows = await readBatchRows(w.batch, w.deps, () => ({ kind: 'waiting', reasons: [] }))
  const reason = 'the run ended with no live process; the batch continues it'
  expect(JSON.parse(renderBatchStatus(rows, true))[0]).toEqual({
    task: '1',
    issue: 101,
    agent: 'codex',
    model: 'default',
    disposition: 'stopped',
    reason
  })
  const stoppedLine = renderBatchStatus(rows, false)
    .split('\n')
    .find((line) => line.startsWith('1 '))
  expect(stoppedLine).toContain('stopped')
  expect(stoppedLine).toContain(reason)
})

test('a recorded edge that names no Issue is shown beside its task, and every task is listed', async () => {
  const w = world([task(1), task(2, { dependsOn: ['#1'] })])
  const readForge: BatchControllerDeps['readForge'] = async (_, tasks) => {
    if (tasks.some((t) => t.dependsOn.includes('#1'))) {
      throw new Error('gh: Could not resolve to an Issue with the number of 1.')
    }
    return w.forge
  }
  const rows = await readBatchRows(w.batch, { ...w.deps, readForge }, () => ({ kind: 'waiting', reasons: [] }))
  expect(rows.map(({ task, disposition }) => [task, disposition])).toEqual([
    ['1', 'ready_to_dispatch'],
    ['2', 'held']
  ])
  expect(rows[1]?.reason).toContain('task 2 (Issue #102): Depends-on names #1, which is no Issue.')
  const offline = async () => {
    throw new Error('error connecting to api.github.com')
  }
  await expect(
    readBatchRows(w.batch, { ...w.deps, readForge: offline }, () => ({ kind: 'waiting', reasons: [] }))
  ).rejects.toThrow('error connecting')
})

test('table and JSON describe each batch task using the same snapshot and PR checks', async () => {
  const w = world([
    task(1),
    task(2, { dependsOn: ['#101'] }),
    task(3, { conflictsWith: ['#101'] }),
    task(4),
    task(5),
    task(6),
    task(7),
    task(8),
    task(9),
    task(10),
    task(11),
    task(12)
  ])
  w.runs.set('1', running)
  w.runs.set('6', {
    ...NO_RUN,
    pause: { reason: 'escalation', detail: 'a ruling is due', disposition: 'awaiting_ruling' }
  })
  for (const id of ['7', '8', '11']) {
    w.runs.set(id, published)
    w.forge.set(id, open(Number(id)))
  }
  w.forge.set('9', merged(9))
  w.cancelled.add(110)
  w.runs.set('12', {
    ...NO_RUN,
    pause: { reason: 'stale_driver', disposition: 'resolved_resume' }
  })
  const rows = await readBatchRows(w.batch, w.deps, (_task, pr) => {
    if (pr === 7) return { kind: 'waiting', reasons: ['checks on the head are pending'] }
    if (pr === 11) return { kind: 'waiting', reasons: ['the code host reports CONFLICTING'], checksGreen: true }
    return { kind: 'ready_to_merge', head }
  })
  expect(JSON.parse(renderBatchStatus(rows, true))).toEqual([
    { task: '1', issue: 101, agent: 'codex', model: 'default', disposition: 'running' },
    {
      task: '2',
      issue: 102,
      agent: 'codex',
      model: 'default',
      disposition: 'waiting_dependency',
      reason: 'waiting on 1'
    },
    {
      task: '3',
      issue: 103,
      agent: 'codex',
      model: 'default',
      disposition: 'waiting_conflict',
      reason: 'waiting on conflicting 1'
    },
    { task: '4', issue: 104, agent: 'codex', model: 'default', disposition: 'ready_to_dispatch' },
    {
      task: '5',
      issue: 105,
      agent: 'codex',
      model: 'default',
      disposition: 'waiting_capacity',
      reason: 'waiting for capacity (2/2)'
    },
    {
      task: '6',
      issue: 106,
      agent: 'codex',
      model: 'default',
      disposition: 'paused',
      reason: 'escalation — a ruling is due',
      addressee: 'principal'
    },
    {
      task: '7',
      issue: 107,
      agent: 'codex',
      model: 'default',
      disposition: 'waiting_on_ci',
      reason: 'checks on the head are pending'
    },
    { task: '8', issue: 108, agent: 'codex', model: 'default', disposition: 'ready_to_merge' },
    { task: '9', issue: 109, agent: 'codex', model: 'default', disposition: 'merged' },
    {
      task: '10',
      issue: 110,
      agent: 'codex',
      model: 'default',
      disposition: 'cancelled',
      reason: 'Issue closed as not planned'
    },
    {
      task: '11',
      issue: 111,
      agent: 'codex',
      model: 'default',
      disposition: 'waiting_to_merge',
      reason: 'the code host reports CONFLICTING'
    },
    {
      task: '12',
      issue: 112,
      agent: 'codex',
      model: 'default',
      disposition: 'paused',
      reason: 'stale_driver',
      addressee: 'operator'
    }
  ])
  expect(
    renderBatchStatus(rows, false)
      .split('\n')
      .map((line) => line.split(/\s{2,}/))
  ).toEqual([
    ['Task', 'Issue', 'Agent', 'Model', 'Disposition', 'Who must act', 'Reason'],
    ['1', '#101', 'codex', 'default', 'running'],
    ['2', '#102', 'codex', 'default', 'waiting on dependency', 'waiting on 1'],
    ['3', '#103', 'codex', 'default', 'waiting on conflict', 'waiting on conflicting 1'],
    ['4', '#104', 'codex', 'default', 'ready to dispatch'],
    ['5', '#105', 'codex', 'default', 'waiting on capacity', 'waiting for capacity (2/2)'],
    ['6', '#106', 'codex', 'default', 'paused', 'principal', 'escalation — a ruling is due'],
    ['7', '#107', 'codex', 'default', 'waiting on CI', 'checks on the head are pending'],
    ['8', '#108', 'codex', 'default', 'ready to merge'],
    ['9', '#109', 'codex', 'default', 'merged'],
    ['10', '#110', 'codex', 'default', 'cancelled', 'Issue closed as not planned'],
    ['11', '#111', 'codex', 'default', 'waiting to merge', 'the code host reports CONFLICTING'],
    ['12', '#112', 'codex', 'default', 'paused', 'operator', 'stale_driver']
  ])
  expect(w.actions).toEqual([])
})

async function drive(mode: 'enabled' | 'disabled' | 'unwritable') {
  const w = world([task(1), task(2, { dependsOn: ['#101'] }), task(3)], join(root, mode))
  w.cancelled.add(103)
  const records: ReadableLogRecord[] = []
  const errors: unknown[] = []
  // A file where the log folder goes: every write then fails.
  if (mode === 'unwritable') writeFileSync(join(w.deps.runtimeDir, 'logs'), '')
  const log = connect({
    runId: w.batch.id,
    runtimeDir: w.deps.runtimeDir,
    repoRoot: root,
    ...(mode === 'disabled' ? { destination: false } : {}),
    onError: (error) => errors.push(error),
    logRecordProcessors: [
      {
        onEmit: (record) => {
          records.push(record)
        },
        forceFlush: async () => {},
        shutdown: async () => {}
      }
    ]
  })
  let stage: MergeStepOutcome = { kind: 'waiting', reasons: ['checks on the head are pending'] }
  const deps: BatchControllerDeps = {
    ...w.deps,
    batchLog: log.batch,
    merge: async ({ id }, pr) => {
      if (stage.kind === 'merged') {
        w.actions.push(`merge ${id}`)
        w.forge.set(id, merged(pr))
      }
      return stage
    }
  }
  let controller = createBatchController(w.batch, deps)
  try {
    await controller.tick()
    await controller.tick()
    w.runs.set('1', { ...NO_RUN, pause: { reason: 'escalation', disposition: 'awaiting_ruling' } })
    await controller.tick()
    await controller.tick()
    w.runs.set('1', running)
    await controller.tick()
    w.runs.set('1', published)
    w.forge.set('1', open(11))
    await controller.tick()
    await controller.tick()
    stage = { kind: 'ready_to_merge', head }
    await controller.tick()
    await controller.tick()
    stage = { kind: 'merged', head }
    const continuation = await controller.tick()
    expect(continuation.dispatched).toEqual([{ task: '2', outcome: 'started' }])
    controller = createBatchController(w.batch, deps)
    await controller.tick()
    const afterRunningObservation = records.length
    await controller.tick()
    expect(records).toHaveLength(afterRunningObservation)
    w.runs.set('2', published)
    w.forge.set('2', open(12))
    const result = await controller.tick()
    expect(result.completed?.tasks.map(({ outcome }) => outcome.kind)).toEqual(['merged', 'merged', 'cancelled'])
    await controller.tick()
    const rows = await readBatchRows(
      w.batch,
      {
        ...w.deps,
        readForge: async () => {
          throw new Error('completed status should use its record')
        }
      },
      () => {
        throw new Error('completed tasks need no checks')
      }
    )
    expect(rows.map(({ disposition }) => disposition)).toEqual(['merged', 'merged', 'cancelled'])
  } finally {
    await log.shutdown()
  }
  return { actions: w.actions, records, errors }
}

test('records transitions once and makes the same dispatch and merge decisions with Log off or unwritable', async () => {
  const enabled = await drive('enabled')
  const disabled = await drive('disabled')
  const unwritable = await drive('unwritable')
  expect(disabled.actions).toEqual(enabled.actions)
  expect(unwritable.actions).toEqual(enabled.actions)
  expect(enabled.actions).toEqual(['start 1', 'merge 1', 'start 2', 'merge 2'])
  expect(disabled.records).toEqual([])
  expect(unwritable.errors.length).toBeGreaterThan(0)
  expect(enabled.records.map((record) => [record.eventName, record.attributes['vinaya.batch.task.number']])).toEqual([
    ['vinaya.batch.task_waiting', '1'],
    ['vinaya.batch.task_dispatched', '1'],
    ['vinaya.batch.task_waiting', '2'],
    ['vinaya.batch.task_waiting', '1'],
    ['vinaya.batch.task_paused', '1'],
    ['vinaya.batch.task_waiting', '1'],
    ['vinaya.batch.task_waiting', '1'],
    ['vinaya.batch.task_ready_to_merge', '1'],
    ['vinaya.batch.task_merged', '1'],
    ['vinaya.batch.task_waiting', '2'],
    ['vinaya.batch.task_dispatched', '2'],
    ['vinaya.batch.task_waiting', '2'],
    ['vinaya.batch.task_ready_to_merge', '2'],
    ['vinaya.batch.task_merged', '2'],
    ['vinaya.batch.completed', undefined]
  ])
  expect(
    enabled.records
      .filter((record) => record.attributes['vinaya.reason'] === 'ready to dispatch')
      .map((record) => record.attributes['vinaya.batch.task.number'])
  ).toEqual(['1', '2'])
  expect(enabled.records.at(-1)?.attributes).toMatchObject({
    'vinaya.batch.task_numbers': ['1', '2', '3'],
    'vinaya.batch.task_issues': [101, 102, 103],
    'vinaya.batch.task_outcomes': ['merged', 'merged', 'cancelled'],
    'vinaya.batch.task_ruling_counts': [2, 2, 2],
    'vinaya.batch.wall_ms': 600
  })
})

test('an open pull request after restart waits for a local published round', async () => {
  const selected = task(1)
  const w = world([selected])
  recordDispatchClaim(root, repo, w.batch, selected)
  w.forge.set('1', open(11))
  const absent = () => {
    throw new Error('no local published round')
  }
  const rows = await readBatchRows(w.batch, w.deps, absent)
  expect(rows[0]?.disposition).toBe('waiting_on_ci')
  expect(rows[0]?.reason).toContain('local published round')
  expect((await createBatchController(w.batch, { ...w.deps, merge: absent }).tick()).merges).toEqual([])
})

test('a run that ended with its pull request open reads stopped with its work, and ready to merge when nothing is left', async () => {
  const tasks = [task(1), task(2), task(3), task(4)]
  const w = world(tasks)
  for (const each of tasks) {
    recordDispatchClaim(root, repo, w.batch, each)
    w.forge.set(each.id, open(10 + Number(each.id)))
  }
  const deps = { ...w.deps, engineRunNotCancelled: () => true }
  const answers: Record<string, MergeDecision> = {
    '1': { kind: 'waiting', reasons: ['x'], work: { kind: 'left', reason: 'the checks on the head are red: x' } },
    '2': { kind: 'ready_to_merge', head },
    '3': { kind: 'waiting', reasons: ['checks run'], work: { kind: 'none' } },
    '4': { kind: 'waiting', reasons: ['not settled'], work: { kind: 'unknown' } }
  }
  const rows = await readBatchRows(w.batch, deps, (each) => answers[each.id] as MergeDecision)
  expect(rows.map((row) => row.disposition)).toEqual(['stopped', 'ready_to_merge', 'waiting_on_ci', 'waiting_on_ci'])
  const reason = 'the run ended with no live process; the batch continues it: the checks on the head are red: x'
  expect(JSON.parse(renderBatchStatus(rows, true))[0]).toMatchObject({ disposition: 'stopped', reason })
  const line = renderBatchStatus(rows, false)
    .split('\n')
    .find((each) => each.startsWith('1 '))
  expect(line).toContain('stopped')
  expect(line).toContain(reason)
})

test('a run with no Engine run on this host or a cancelled one keeps reading as before, and a live one reading published says nothing of work', async () => {
  const tasks = [task(1), task(2)]
  const w = world(tasks)
  for (const each of tasks) {
    recordDispatchClaim(root, repo, w.batch, each)
    w.forge.set(each.id, open(10 + Number(each.id)))
  }
  w.runs.set('2', published)
  const left: MergeDecision = { kind: 'waiting', reasons: ['x'], work: { kind: 'left', reason: 'red' } }
  const rows = await readBatchRows(w.batch, { ...w.deps, engineRunNotCancelled: () => false }, (each) => {
    if (each.id === '1') throw new Error('no local published round')
    return left
  })
  expect(rows.map((row) => row.disposition)).toEqual(['waiting_on_ci', 'waiting_on_ci'])
})

test('read-only status rejects a world-writable batch directory', () => {
  world([task(1)])
  const scope = { batch: tranche, repo }
  chmodSync(dirname(batchRecordPath(root, scope)), 0o777)
  expect(() => readBatchRecord(root, scope, true)).toThrow('Untrusted batch directory')
})

test('a merge-condition read failure leaves the other rows available', async () => {
  const w = world([task(1), task(2)])
  w.runs.set('1', published)
  w.forge.set('1', open(11))
  w.forge.set('2', merged(12))
  const rows = await readBatchRows(w.batch, w.deps, () => {
    throw new Error('principals could not be read')
  })
  expect(rows).toEqual([
    {
      task: '1',
      issue: 101,
      agent: 'codex',
      model: 'default',
      disposition: 'waiting_on_ci',
      reason: 'Could not read merge conditions: principals could not be read'
    },
    { task: '2', issue: 102, agent: 'codex', model: 'default', disposition: 'merged' }
  ])
})

test('recovers an interrupted Log checkpoint using the event receipt', () => {
  world([task(1)])
  const scope = { batch: tranche, repo }
  const receipts = new Set<string>()
  const write = (key: string, writerId: string, interrupted?: 'before' | 'after') =>
    recordBatchLogTransition(
      root,
      scope,
      key,
      {
        fingerprint: 'fingerprint',
        event: { kind: 'taskMerged', task: { taskNumber: '1', issue: 101 } }
      },
      {
        recorded: (id) => receipts.has(id),
        open: () => ({
          writerId,
          write: () => {
            if (interrupted === 'before') throw new Error('interrupted before emission')
            receipts.add(writerId)
            if (interrupted === 'after') throw new Error('interrupted after emission')
          }
        })
      }
    )
  expect(write('before', 'first', 'before')).toBe(false)
  expect(write('before', 'retry')).toBe(true)
  expect(write('after', 'written', 'after')).toBe(false)
  expect(write('after', 'duplicate')).toBe(true)
  expect([...receipts]).toEqual(['retry', 'written'])
})

test('a restarted controller replays the saved dispatch before observing publication', async () => {
  const w = world([task(1)])
  const receipts = new Set<string>()
  const events: string[] = []
  const log = connect({ runId: w.batch.id, repoRoot: root, destination: false })
  let interrupted = true
  const deps: BatchControllerDeps = {
    ...w.deps,
    batchLogDelivery: {
      open: (emit) => {
        const writerId = randomUUID()
        return {
          writerId,
          write: () =>
            emit({
              ...log.batch,
              taskWaiting: ({ reason }) => {
                events.push(reason)
                receipts.add(writerId)
              },
              taskDispatched: () => {
                if (interrupted) return
                events.push('dispatched')
                receipts.add(writerId)
              }
            })
        }
      },
      recorded: (id) => receipts.has(id)
    }
  }
  try {
    await createBatchController(w.batch, deps).tick()
    expect(events).toEqual(['ready to dispatch'])
    interrupted = false
    w.runs.set('1', published)
    w.forge.set('1', open(11))
    const restarted = createBatchController(w.batch, deps)
    await restarted.tick()
    await restarted.tick()
    expect(w.actions).toEqual(['start 1'])
    expect(events).toEqual([
      'ready to dispatch',
      'dispatched',
      'waiting for a local published round and its pull request checks'
    ])
  } finally {
    await log.shutdown()
  }
})

test('a restart recovers an unconfirmed dispatch that paused before publication', async () => {
  const selected = task(1)
  const w = world([selected])
  const { claim } = recordDispatchClaim(root, repo, w.batch, selected)
  w.runs.set('1', {
    ...NO_RUN,
    recorded: true,
    pausedAt: claim.claimedAt,
    pause: { reason: 'escalation', disposition: 'awaiting_ruling' }
  })
  const log = connect({ runId: w.batch.id, repoRoot: root, destination: false })
  const dispatches: string[] = []
  const deps: BatchControllerDeps = {
    ...w.deps,
    readBatchStartClaims: () => [
      {
        caller: `batch:${tranche}`,
        target: { tranche, id: selected.id },
        requestId: 'launch-id',
        startedAt: claim.claimedAt
      }
    ],
    batchLog: {
      ...log.batch,
      taskDispatched: ({ taskNumber }) => {
        dispatches.push(taskNumber)
      }
    }
  }
  try {
    await createBatchController(w.batch, deps).tick()
    await createBatchController(w.batch, deps).tick()
    expect(dispatches).toEqual(['1'])
    expect(w.actions).toEqual([])
  } finally {
    await log.shutdown()
  }
})

test('a restart recovers an unconfirmed dispatch whose driver started after the claim and then exited', async () => {
  const selected = task(1)
  const w = world([selected])
  const { claim } = recordDispatchClaim(root, repo, w.batch, selected)
  w.runs.set('1', {
    ...NO_RUN,
    recorded: true,
    driverStartedAt: claim.claimedAt,
    pause: { reason: 'stale_driver', disposition: 'resolved_resume' }
  })
  const log = connect({ runId: w.batch.id, repoRoot: root, destination: false })
  const dispatches: string[] = []
  const deps: BatchControllerDeps = {
    ...w.deps,
    readBatchStartClaims: () => [
      {
        caller: `batch:${tranche}`,
        target: { tranche, id: selected.id },
        requestId: 'launch-id',
        startedAt: claim.claimedAt
      }
    ],
    batchLog: {
      ...log.batch,
      taskDispatched: ({ taskNumber }) => {
        dispatches.push(taskNumber)
      }
    }
  }
  try {
    await createBatchController(w.batch, deps).tick()
    expect(dispatches).toEqual(['1'])
  } finally {
    await log.shutdown()
  }
})

test('a completed batch replays the merge after an earlier event could not be delivered', async () => {
  const w = world([task(1)])
  w.runs.set('1', published)
  w.forge.set('1', open(11))
  const log = connect({ runId: w.batch.id, repoRoot: root, destination: false })
  const events: string[] = []
  const receipts = new Set<string>()
  let online = false
  const deps: BatchControllerDeps = {
    ...w.deps,
    merge: async () => {
      w.forge.set('1', merged(11))
      return { kind: 'merged', head }
    },
    batchLogDelivery: {
      open: (emit) => {
        const writerId = randomUUID()
        return {
          writerId,
          write: () => {
            if (!online) return
            emit({
              ...log.batch,
              taskReadyToMerge: () => {
                events.push('ready')
              },
              taskMerged: () => {
                events.push('merged')
              },
              completed: () => {
                events.push('completed')
              }
            })
            receipts.add(writerId)
          }
        }
      },
      recorded: (writerId) => receipts.has(writerId)
    }
  }
  try {
    expect((await createBatchController(w.batch, deps).tick()).completed).not.toBeNull()
    expect(events).toEqual([])
    online = true
    const restarted = createBatchController(w.batch, deps)
    await restarted.tick()
    await restarted.tick()
    expect(events).toEqual(['ready', 'merged', 'completed'])
  } finally {
    await log.shutdown()
  }
})

test('a writer queues a new transition even while another writer holds the delivery lock', () => {
  world([task(1)])
  const scope = { batch: tranche, repo }
  const receipts = new Set<string>()
  const events: string[] = []
  const named = { taskNumber: '1', issue: 101 }
  const options: Parameters<typeof recordBatchLogTransition>[4] = {
    recorded: (id) => receipts.has(id),
    open: (event) => {
      const writerId = randomUUID()
      return {
        writerId,
        write: () => {
          events.push(event.kind)
          if (event.kind === 'taskWaiting') {
            expect(
              recordBatchLogTransition(
                root,
                scope,
                'task-1',
                {
                  fingerprint: 'ready',
                  event: { kind: 'taskReadyToMerge', task: named }
                },
                options
              )
            ).toBe(false)
          }
          receipts.add(writerId)
        }
      }
    }
  }
  expect(
    recordBatchLogTransition(
      root,
      scope,
      'task-1',
      {
        fingerprint: 'waiting',
        event: { kind: 'taskWaiting', task: named, reason: 'checks pending' }
      },
      options
    )
  ).toBe(true)
  expect(recordBatchLogTransition(root, scope, 'task-1', undefined, options)).toBe(true)
  expect(events).toEqual(['taskWaiting', 'taskReadyToMerge'])
})

test('an undeliverable Log queues an unchanged observation once, and a stale reading never replaces a newer one', () => {
  world([task(1)])
  const scope = { batch: tranche, repo }
  const named = { taskNumber: '1', issue: 101 }
  const receipts = new Set<string>()
  let down = true
  const events: string[] = []
  const options: Parameters<typeof recordBatchLogTransition>[4] = {
    recorded: (id) => receipts.has(id),
    open: (event) =>
      down
        ? undefined
        : {
            writerId: event.kind,
            write: () => {
              events.push(event.kind)
              receipts.add(event.kind)
            }
          }
  }
  const queuedFiles = () =>
    (readdirSync(root, { recursive: true }) as string[]).filter((name) => name.includes('log-queue-task-1~')).length
  const pending = { kind: 'taskWaiting', task: named, reason: 'checks pending' } as const
  for (let i = 0; i < 5; i++) {
    recordBatchLogTransition(root, scope, 'task-1', { fingerprint: 'pending', event: pending, observedAt: 10 }, options)
  }
  expect(queuedFiles()).toBe(1)
  down = false
  recordBatchLogTransition(
    root,
    scope,
    'task-1',
    { fingerprint: 'ready', event: { kind: 'taskReadyToMerge', task: named }, observedAt: 20 },
    options
  )
  // A controller that read pending before the ready reading was taken delivers nothing.
  recordBatchLogTransition(root, scope, 'task-1', { fingerprint: 'pending2', event: pending, observedAt: 15 }, options)
  expect(events).toEqual(['taskWaiting', 'taskReadyToMerge'])
})

test('a stale merge refusal cannot replace an already recorded merge', async () => {
  const w = world([task(1), task(2)])
  w.runs.set('1', published)
  w.runs.set('2', running)
  w.forge.set('1', open(11))
  const log = connect({ runId: w.batch.id, repoRoot: root, destination: false })
  const merges: string[] = []
  const deps = {
    ...w.deps,
    batchLog: {
      ...log.batch,
      taskMerged: ({ taskNumber }: { taskNumber: string }) => {
        merges.push(taskNumber)
      }
    }
  }
  const winner = createBatchController(w.batch, {
    ...deps,
    merge: async () => {
      w.forge.set('1', merged(11))
      return { kind: 'merged', head }
    }
  })
  try {
    await createBatchController(w.batch, {
      ...deps,
      merge: async () => {
        await winner.tick()
        return { kind: 'refused', message: 'already merged' }
      }
    }).tick()
    expect(merges).toEqual(['1'])
  } finally {
    await log.shutdown()
  }
})

test('an SDK transition produces a verifiable receipt in its local copy', async () => {
  const w = world([task(1)])
  const folder = join(root, 'telemetry')
  const repository = `${repo.owner}/${repo.repo}`
  const log = connect({
    runId: w.batch.id,
    repository,
    repoRoot: process.cwd(),
    destination: { folder }
  })
  try {
    expect(batchLogRecordExists(folder, repository, w.batch.id, log.writerId)).toBe(false)
    log.batch.started({ tranche, batchId: w.batch.id })
    expect(batchLogRecordExists(folder, repository, w.batch.id, log.writerId)).toBe(true)
  } finally {
    await log.shutdown()
  }
})

test('a cancelled exit with a dependant still waiting writes no completion; the settled batch writes one', async () => {
  const w = world([task(1), task(2, { dependsOn: ['#101'] })])
  w.cancelled.add(101)
  const events: Parameters<ReturnType<typeof connect>['batch']['completed']>[0][] = []
  const log = connect({ runId: w.batch.id, repoRoot: root, destination: false })
  const deps = {
    ...w.deps,
    batchLog: { ...log.batch, completed: (event: (typeof events)[number]) => events.push(event) }
  }
  try {
    expect(await createBatchController(w.batch, deps).run()).toBe(4)
    expect(await createBatchController(w.batch, deps).run()).toBe(4)
    expect(events).toHaveLength(0)
    w.cancelled.add(102)
    expect(await createBatchController(w.batch, deps).run()).toBe(4)
    expect(await createBatchController(w.batch, deps).run()).toBe(4)
    expect(events).toHaveLength(1)
    expect(events[0]?.tasks.map(({ outcome }) => outcome)).toEqual(['cancelled', 'cancelled'])
    expect(w.actions).toEqual([])
  } finally {
    await log.shutdown()
  }
})

test('a refused task start writes one refusal event without recording a dispatch', async () => {
  const selected = task(1)
  const w = world([selected])
  const records: ReadableLogRecord[] = []
  const log = connect({
    runId: w.batch.id,
    runtimeDir: root,
    repoRoot: root,
    logRecordProcessors: [
      {
        onEmit: (record) => {
          records.push(record)
        },
        forceFlush: async () => {},
        shutdown: async () => {}
      }
    ]
  })
  try {
    const controller = createBatchController(w.batch, {
      ...w.deps,
      batchLog: log.batch,
      startHandler: async () => ({ ok: false, error: taskToolError('precondition', 'gate refused') })
    })
    expect(await controller.dispatch(selected)).toEqual({ task: '1', outcome: 'refused', message: 'gate refused' })
    expect(records.map(({ eventName }) => eventName)).toEqual(['vinaya.batch.start_refused'])
    expect(records[0]?.attributes).toMatchObject({
      'vinaya.batch.id': w.batch.id,
      'vinaya.batch.tranche': tranche,
      'vinaya.reason': 'Task 1 (Issue #101): precondition'
    })
  } finally {
    await log.shutdown()
  }
})

const REFUSED_AT = '2026-12-20T00:00:00.000Z'

test('a start refused for a reason only a change clears reads paused for the Principal, in the table and the JSON rows', async () => {
  const w = world([task(1), task(2), task(3)])
  const scope = { batch: tranche, repo }
  recordStartRefusal(root, scope, {
    task: '1',
    class: 'needs_change',
    message: 'the Issue premises no longer hold\nsecond line of stderr',
    refusedAt: REFUSED_AT,
    consecutive: 0,
    inputs: { issueUpdatedAt: null, defaultBranchCommit: null, checkoutDigest: '' }
  })
  recordStartRefusal(root, scope, {
    task: '2',
    class: 'transient',
    message: 'gh: API rate limit exceeded',
    refusedAt: REFUSED_AT,
    consecutive: 0,
    retryAt: '2999-01-01T00:00:00.000Z'
  })
  const rows = await readBatchRows(w.batch, w.deps, () => ({ kind: 'ready_to_merge', head }))
  expect(JSON.parse(renderBatchStatus(rows, true))).toEqual([
    {
      task: '1',
      issue: 101,
      agent: 'codex',
      model: 'default',
      disposition: 'paused',
      reason: 'escalation — the Issue premises no longer hold second line of stderr',
      addressee: 'principal'
    },
    { task: '2', issue: 102, agent: 'codex', model: 'default', disposition: 'ready_to_dispatch' },
    { task: '3', issue: 103, agent: 'codex', model: 'default', disposition: 'ready_to_dispatch' }
  ])
  const line = renderBatchStatus(rows, false)
    .split('\n')
    .find((row) => row.startsWith('1 '))
  expect(line).toContain('paused')
  expect(line).toContain('principal')
  expect(line).toContain('escalation — the Issue premises no longer hold second line of stderr')
})

test('a refused start whose Issue changed since it was refused reads ready to dispatch', async () => {
  const w = world([task(1)])
  recordStartRefusal(
    root,
    { batch: tranche, repo },
    {
      task: '1',
      class: 'needs_change',
      message: 'the Issue premises no longer hold',
      refusedAt: REFUSED_AT,
      consecutive: 0,
      inputs: { issueUpdatedAt: '2026-12-19T00:00:00.000Z', defaultBranchCommit: null, checkoutDigest: '' }
    }
  )
  w.forge.set('1', { pullRequest: 'none', remoteBranch: false, issueUpdatedAt: '2026-12-19T00:00:01.000Z' })
  const rows = await readBatchRows(w.batch, w.deps, () => ({ kind: 'ready_to_merge', head }))
  expect(rows.map(({ disposition }) => disposition)).toEqual(['ready_to_dispatch'])
})

test('a live paused run shows as paused with its reason and who must answer', async () => {
  const w = world([task(1)])
  writeDriverLock(root, 101, { pid: process.pid, startedAt: new Date().toISOString() })
  writePauseState(root, {
    task: 101,
    round: 1,
    head,
    branch: `task/${tranche}/1`,
    prNumber: null,
    reason: 'escalation',
    detail: 'choose a name',
    pausedAt: '2026-12-22T01:00:00.000Z'
  })
  const deps = { ...w.deps, readRun: (named: BatchTask) => readRunOnThisHost(named, w.batch, root) }
  const rows = await readBatchRows(w.batch, deps, () => ({ kind: 'waiting', reasons: [] }))
  expect(JSON.parse(renderBatchStatus(rows, true))[0]).toMatchObject({
    disposition: 'paused',
    reason: 'escalation — choose a name',
    addressee: 'principal'
  })
  const line = renderBatchStatus(rows, false)
    .split('\n')
    .find((text) => text.startsWith('1 '))
  expect(line).toMatch(/paused\s+principal\s+escalation — choose a name/)
})

test('a paused computer shows each task it would start as held with the pause as the reason', async () => {
  const w = world([task(1), task(2, { dependsOn: ['#101'] })])
  const deps: BatchControllerDeps = {
    ...w.deps,
    hostPause: () => ({
      kind: 'paused' as const,
      pausedBy: 'ada',
      pausedAt: '2026-12-20T10:00:00.000Z',
      reason: 'disk is full'
    })
  }
  const rows = await readBatchRows(w.batch, deps, () => ({ kind: 'waiting', reasons: [] }))
  expect(rows.map((row) => row.disposition)).toEqual(['held', 'waiting_dependency'])
  expect(rows[0]?.reason).toContain('this computer is paused by ada since 2026-12-20T10:00:00.000Z')
  expect(rows[0]?.reason).toContain('disk is full')
  expect(renderBatchStatus(rows, false)).toContain('held')
})

test('hold label: a labelled task shows as held with the label as the reason', async () => {
  const w = world([task(1), task(2)])
  w.forge.set('1', { pullRequest: 'none', remoteBranch: false, blocked: true })
  const rows = await readBatchRows(w.batch, w.deps, () => ({ kind: 'waiting', reasons: [] }))
  expect(rows.map((row) => row.disposition)).toEqual(['held', 'ready_to_dispatch'])
  expect(rows[0]?.reason).toContain('Issue #101 carries the label `vinaya/blocked`')
})

test('a task held for too little room reads held with what is short', async () => {
  const w = world([task(1)])
  const rows = await readBatchRows(
    w.batch,
    {
      ...w.deps,
      room: {
        disk: () => ({ free: { bytes: 1_000_000_000, folder: '/repo' }, unread: [] }),
        memory: async () => ({ availableBytes: null, totalBytes: 36 * 1024 ** 3 })
      }
    },
    () => ({ kind: 'waiting', reasons: [] })
  )
  expect(rows[0]).toMatchObject({
    disposition: 'held',
    reason: 'too little room: disk space: 1 GB available at /repo, 5 GB needed'
  })
})

test('plan table: each row carries the plan, task, Issue, whether it would start and why not', () => {
  const lines = renderPlanTable({
    rows: [
      { plan: 'a-plan', task: '1', issue: 10, starts: true, reason: '' },
      { plan: 'b-plan', task: '2', issue: 20, starts: false, reason: 'waiting on #10' }
    ],
    invalidPlans: [],
    unreadableFolders: []
  }).split('\n')
  expect(lines.map((line) => line.split(/ {2,}/))).toEqual([
    ['Plan', 'Task', 'Issue', 'Starts now', 'Why not'],
    ['a-plan', '1', '#10', 'yes'],
    ['b-plan', '2', '#20', 'no', 'waiting on #10'],
    [OWN_START_NOTE]
  ])
})

test('plan table: no control character from a title or a reason is printed', () => {
  const text = renderPlanTable({
    rows: [{ plan: 'a-plan', task: '1', issue: 10, starts: false, reason: 'held\u001b[2J\nby a title' }],
    invalidPlans: [{ plan: 'a-plan', findings: ['task 1: bad title \u001b]0;x\u0007\u202e'] }],
    unreadableFolders: [90]
  })
  expect(text).toContain('Task folder 90 cannot be read: it counts as a used place.')
  expect(text).toContain('Plan a-plan does not validate:')
  expect(text.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\p{Cf}]/u)
  expect(text.split('\n')).toHaveLength(6)
})

describe('`vinaya batch status` over the in-memory tracker with a `gh` that refuses every Issue request', () => {
  test('reads a recorded batch’s tasks, and no call is refused', () => {
    const world = trackerOnlyWorld(TWO_OPEN_TASKS_SNAPSHOT)
    try {
      const runtime = join(world.home, '.vinaya', 'runtime', 'acme-widget')
      recordBatch(runtime, { owner: 'acme', repo: 'widget' }, { tranche: 'demo', agent: 'claude', capacity: 1 }, [
        { id: '1', issue: 9401, dependsOn: [], conflictsWith: [] },
        { id: '2', issue: 9402, dependsOn: [], conflictsWith: [] }
      ])
      const run = world.cli(['batch', 'status', 'demo'], undefined, world.checkout())
      expect(run.status).toBe(0)
      expect(run.stdout).toContain('#9401')
      expect(run.stdout).toContain('#9402')
      expect(world.refused()).toEqual([])
    } finally {
      removeTrackerOnlyWorlds()
    }
  }, 90_000)
})

describe('the status of the batch over every plan', () => {
  const planTask = (issue: number, plan: string, closed = false): PlanTask => ({
    id: String(issue),
    issue,
    dependsOn: [],
    conflictsWith: [],
    plan: { tranche: plan, number: '1', unfinishedBatch: false },
    ...(closed ? { closed: true as const } : {})
  })

  /** 10 never started; 20 and 30 started and closed, 30 merged; 40 closed and never started. */
  function every() {
    const w = world([])
    const tasks = [
      planTask(10, 'a-plan'),
      planTask(20, 'b-plan', true),
      planTask(30, 'c-plan', true),
      planTask(40, 'd-plan', true)
    ]
    const batch = recordBatch(root, repo, { tranche: EVERY_PLAN_BATCH, agent: 'codex', capacity: 2 }, [])
    const scope = { batch: EVERY_PLAN_BATCH, repo }
    for (const task of [tasks[1]!, tasks[2]!]) {
      recordDispatchClaim(root, repo, batch, task)
      markDispatchStarted(root, scope, task.id)
    }
    w.forge.set('30', merged(3))
    const rows = () =>
      readEveryPlanRows(
        batch,
        w.deps,
        { plans: { read: async () => tasks, setAside: () => false }, otherLoops: (read) => [...read] },
        () => ({ kind: 'waiting', reasons: [] })
      )
    return { rows }
  }

  test('every plan: the table and JSON rows carry the plan name and the columns of one plan', async () => {
    const rows = await every().rows()
    expect(rows.find((row) => row.issue === 10)).toMatchObject({ plan: 'a-plan', task: '1', agent: 'codex' })
    const header = renderBatchStatus(rows, false, true).split('\n')[0] as string
    expect(header.split(/\s{2,}/)).toEqual([
      'Plan',
      ...(renderBatchStatus([], false).split('\n')[0] as string).split(/\s{2,}/)
    ])
    expect(JSON.parse(renderBatchStatus(rows, true, true))).toEqual(rows)
  })

  test('every plan: an open task never started has a row', async () => {
    const rows = await every().rows()
    expect(rows.find((row) => row.issue === 10)?.disposition).toBe('ready_to_dispatch')
  })

  test('every plan: a started task no longer open and not merged keeps a row', async () => {
    expect((await every().rows()).map((row) => row.issue)).toContain(20)
  })

  test('every plan: a merged task has no row, nor a closed one never started', async () => {
    expect((await every().rows()).map((row) => row.issue)).toEqual([10, 20])
  })

  test('every plan: the status writes no file', async () => {
    const world_ = every()
    const files = () => readdirSync(root, { recursive: true }).map(String).sort()
    const before = files()
    await world_.rows()
    expect(files()).toEqual(before)
  })
})

test('status reads ready to merge and names the personal file that holds the merge', async () => {
  const folder = join(root, 'checkout')
  execFileSync('git', ['init', '-q', folder])
  writeFileSync(join(folder, 'vinaya.config.local.json'), '{"factoryMode":false}')
  const w = world([task(1)])
  w.runs.set('1', published)
  w.forge.set('1', open(11))
  const deps = defaultMergeStepDeps(repo, () => Buffer.from('{"factoryMode":true}').toString('base64'), folder)
  deps.readPrincipals = () => []
  deps.readBranchRequiredChecks = () => ({ names: [] })
  deps.readPublishedHead = () => head
  deps.readReading = () => ({
    number: 11,
    branch: `task/${tranche}/1`,
    author: 'octocat',
    head,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    facts: { head, ci: 'green', gate: 'green', codeReview: 'APPROVE', security: 'PASS' },
    checks: {
      head,
      runs: [
        {
          name: 'unit',
          required: true,
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          stepCount: 1,
          checkSuiteId: null,
          startedAt: null
        }
      ],
      statuses: []
    },
    workflowRuns: [],
    unconsumedSendBack: false,
    rulingAfterPublication: false
  })
  const [row] = await readBatchRows(w.batch, w.deps, (task, pr) => inspectBatchStatusMerge(deps, tranche, task, pr))
  expect(row?.disposition).toBe('ready_to_merge')
  expect(row?.reason).toContain('vinaya.config.local.json holds it')
  expect(row?.reason).toContain('waiting for a person to merge')
})
