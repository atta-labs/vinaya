import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { emptyCheckpoint } from '@langchain/langgraph'
import { ensureRunDir, runPath } from '@harness/kernel/run-paths'
import { SqliteCheckpointer } from '@harness/kernel/loops/runtimes/engine/sqlite-checkpointer'
import { resolveModelForDispatch } from '@harness/workflow/tools/task-contract/dispatch-task'
import { checkpointPath, runDirectory } from '@harness/workflow/bin/run-engine.js'
import { liveStartTime, runIdentityOfTask } from '@harness/workflow/bin/run-lifecycle.js'
import type { ProcessSnapshot } from '../dispatch/dispatch'
import { readDriverLock, writeDriverLock, writePauseState } from '../driver/pause-resume'
import { batchProcessRecordPath } from './batch-background'
import { batchRecordPath, recordBatchCompletion, recordDispatchClaim } from './batch-record'
import { DISK_NEEDED_BYTES, RECENT_START_BYTES, type RoomReaders } from './free-space'
import { processStartedAfterRecord } from './process-start'
import { defaultLaunch, type StartRecord, START_CONFIRM_TIMEOUT_MS, TASK_RUN_COMMAND_ENV } from './start'
import {
  continueCutOff,
  defaultTaskContinueDeps,
  readRecordedRun,
  type RecordedRun,
  type TaskContinueDeps
} from './task-continue'
import { runTask, type RunTaskDeps } from './task-run'
import { runWaitPath } from './run-wait'
import { EVERY_PLAN_BATCH, markDispatchStarted } from './batch-record'
import { removeTrackerOnlyWorlds, trackerOnlyWorld } from '@harness/workflow/tests/tracker-only-world'

describe('`vinaya task continue` over the in-memory tracker with a `gh` that refuses every Issue request', () => {
  afterEach(removeTrackerOnlyWorlds)

  test('reads the task of a run that was cut off, and no call is refused', () => {
    const world = trackerOnlyWorld()
    const run = join(world.home, '.vinaya', 'runtime', 'acme-widget', 'tasks-execution', '9401')
    ensureRunDir(run, join(world.home, '.vinaya', 'runtime', 'acme-widget'), true)
    // A lock whose process is gone is what a cut off run leaves.
    writeFileSync(join(run, 'driver.pid.json'), JSON.stringify({ pid: 999999, startedAt: '2026-01-01T00:00:00.000Z' }))
    const continued = world.cli(['task', 'continue'], undefined, world.checkout())
    expect(continued.stdout).toContain('run #9401 (demo 1)')
    expect(continued.status).toBe(0)
    expect(world.refused()).toEqual([])
  }, 90_000)
})

const REPO = { owner: 'example', repo: 'widgets' }
const ME = 100
const GB = 1_000_000_000

let root: string
let lines: string[]
let alive: Set<number>
/** Pids another program holds now. */
let reused: Set<number>
let launches: { issue: number; agent: string; model?: string | undefined; effort?: string | undefined }[]
let batchStarts: { tranche: string; argv: string[] }[]
let events: string[]
let recorded: Map<number, RecordedRun>
let time: number
let nextPid: number

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vinaya-task-continue-'))
  lines = []
  alive = new Set([ME])
  reused = new Set()
  launches = []
  batchStarts = []
  events = []
  recorded = new Map()
  time = 1_000_000
  nextPid = 5000
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const snapshot = (pid: number): ProcessSnapshot | null =>
  alive.has(pid) ? ({ startedAt: reused.has(pid) ? 'later' : `start-${pid}`, command: 'bun' } as ProcessSnapshot) : null

const room = (bytes = 500 * GB): RoomReaders => ({
  disk: () => ({ free: { bytes, folder: root }, unread: [] }),
  memory: async () => ({ availableBytes: 500 * GB, totalBytes: 600 * GB })
})

/** A cut off run: its driver lock is there, and no process of it is. */
function run(issue: number, pid = issue + 9000, record: RecordedRun | null = { agent: 'claude' }): void {
  writeDriverLock(root, issue, { pid, startedAt: '2020-01-01T00:00:00.000Z', token: `token-${issue}` })
  if (record) recorded.set(issue, record)
}

function batch(
  tranche: string,
  options: { pid?: number; tasks?: { id: string; issue: number }[]; model?: string; claim?: boolean } = {}
): { id: string } {
  const scope = { batch: tranche, repo: REPO }
  const id = crypto.randomUUID()
  const tasks = (options.tasks ?? []).map((task) => ({ ...task, dependsOn: [], conflictsWith: [] }))
  const path = batchRecordPath(root, scope)
  ensureRunDir(dirname(path), root)
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      id,
      repo: REPO,
      tranche,
      createdAt: '2026-12-01T00:00:00.000Z',
      agent: 'codex',
      ...(options.model ? { model: options.model } : {}),
      effort: 'high',
      capacity: 3,
      tasks
    }),
    { mode: 0o600 }
  )
  processRecord(tranche, options.pid ?? 8000, id)
  if (options.claim !== false) {
    for (const task of tasks) recordDispatchClaim(root, REPO, { id, tranche }, task)
  }
  return { id }
}

function processRecord(tranche: string, pid: number, id: string = crypto.randomUUID()): void {
  const path = batchProcessRecordPath(root, { batch: tranche, repo: REPO })
  ensureRunDir(dirname(path), root)
  const identity = { pid, startedAt: `start-${pid}`, command: 'bun' }
  writeFileSync(path, JSON.stringify({ version: 1, batchId: id, first: identity, current: identity, logFile: null }))
}

/** The record a start of the task writes while it waits for room, naming this test's own process. */
function waitsForRoom(issue: number): void {
  const path = runWaitPath(root, issue)
  ensureRunDir(dirname(path), root)
  writeFileSync(
    path,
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
}

function startDeps(): TaskContinueDeps['startDeps'] {
  const claims = new Map<string, StartRecord>()
  return {
    repoRoot: () => root,
    store: {
      claim: (record) => {
        const held = claims.get(record.requestId)
        if (held) return { claimed: false, record: held }
        claims.set(record.requestId, record)
        return { claimed: true, record }
      },
      update: (record) => void claims.set(record.requestId, record),
      release: (id) => void claims.delete(id)
    },
    agent: () => 'codex',
    resolveIssue: (ref) => ('issue' in ref ? ref.issue : Number(ref.id)),
    issueFacts: () => ({ kind: 'issue', open: true, tranche: null }),
    isRunAlive: () => false,
    loopState: () => ({ kind: 'no_driver' }),
    pauseDisposition: () => 'none',
    heldAgent: () => null,
    resume: async () => {
      throw new Error('no resume here')
    },
    rulingPlacement: () => null,
    isPidAlive: (pid) => alive.has(pid),
    processSnapshot: snapshot,
    captureChildSnapshot: () => null,
    pruneClaims: () => {},
    launch: async () => {
      throw new Error('the command gives the handler its own launch')
    },
    now: () => new Date(time).toISOString()
  }
}

/** A started run records itself: a lock naming a live process. */
function comesUp(issue: number): number {
  const pid = nextPid++
  alive.add(pid)
  writeDriverLock(root, issue, { pid, startedAt: new Date().toISOString() })
  return pid
}

function deps(overrides: Partial<TaskContinueDeps> = {}): TaskContinueDeps {
  return {
    ...defaultTaskContinueDeps(root, REPO),
    say: (line) => void lines.push(line),
    now: () => time,
    sleep: async (ms) => {
      time += ms
    },
    pid: ME,
    snapshot,
    startTime: (pid) => snapshot(pid)?.startedAt ?? null,
    isPidAlive: (pid) => alive.has(pid),
    startedAfterRecord: (pid) => reused.has(pid),
    room: () => room(),
    hostPause: () => null,
    taskHold: () => null,
    task: (issue) => ({ ref: { issue }, open: true }),
    mergedPr: () => false,
    recorded: async (issue) => recorded.get(issue) ?? {},
    disposition: () => 'none',
    placement: () => null,
    startBatch: async (scope, argv) => {
      batchStarts.push({ tranche: scope.batch, argv })
      const pid = nextPid++
      alive.add(pid)
      processRecord(scope.batch, pid)
      return { pid, logFile: '/log', started: true }
    },
    startDeps: startDeps(),
    launch: async (target, _meta, options) => {
      launches.push({ issue: target.issue, agent: target.agent, ...options })
      return { status: 'confirmed', pid: comesUp(target.issue) }
    },
    ...overrides
  }
}

const cont = (overrides: Partial<TaskContinueDeps> = {}) => continueCutOff({ list: false }, deps(overrides))
const list = (overrides: Partial<TaskContinueDeps> = {}) => continueCutOff({ list: true }, deps(overrides))
const output = () => lines.join('\n')

describe('finds what was cut off', () => {
  test('a batch whose process is gone', async () => {
    batch('alpha')
    await list()
    expect(output()).toContain('batch alpha: will start it again (agent codex, effort high, capacity 3)')
  })

  test('a run whose process is gone', async () => {
    run(12, 9012, { agent: 'claude', model: 'm-1', effort: 'low' })
    await list()
    expect(output()).toContain('run #12: will continue it (agent claude, model m-1, effort low)')
  })

  test('a batch and a run whose process number another program has now', async () => {
    batch('alpha', { pid: 8000 })
    run(12, 9012)
    alive.add(8000).add(9012)
    reused.add(8000).add(9012)
    await list()
    expect(output()).toContain('batch alpha: will start it again')
    expect(output()).toContain('run #12: will continue it')
  })

  test('a lock older than a real stand-in process that holds its number', async () => {
    const standIn = spawn('sleep', ['30'])
    try {
      run(12, standIn.pid as number)
      // The real comparison, over a fixed answer of `ps`.
      await list({
        isPidAlive: defaultTaskContinueDeps(root, REPO).isPidAlive,
        startedAfterRecord: (pid, at) => processStartedAfterRecord(pid, at, { runPs: () => 'Mon Dec 28 10:00:00 2026' })
      })
      expect(output()).toContain('run #12: will continue it')
    } finally {
      standIn.kill()
    }
  })

  test('one that ended in order, one that is alive and an old folder with only a checkpoint are not', async () => {
    const ended = batch('ended')
    rmSync(batchProcessRecordPath(root, { batch: 'ended', repo: REPO }))
    const completed = batch('completed')
    recordBatchCompletion(
      root,
      REPO,
      { id: completed.id, tranche: 'completed', createdAt: '2026-12-01T00:00:00.000Z' },
      []
    )
    batch('alive', { pid: 8001 })
    run(13, 9013)
    alive.add(8001).add(9013)
    const checkpoint = runPath(root, 14, { area: 'task', file: 'trace.json' })
    ensureRunDir(dirname(checkpoint), root)
    writeFileSync(checkpoint, '{}')
    await list()
    expect(ended.id).toBeString()
    expect(lines).toEqual(['Nothing was cut off.'])
  })

  test('the list names each with what will happen, before the first start', async () => {
    batch('alpha')
    run(12)
    await cont({
      startBatch: async () => {
        events.push(`batch after ${lines.length} lines`)
        return { pid: 1, logFile: null, started: true }
      }
    })
    expect(events).toEqual(['batch after 2 lines'])
    expect(lines.slice(0, 2)).toEqual([
      'batch alpha: will start it again (agent codex, effort high, capacity 3)',
      'run #12: will continue it (agent claude)'
    ])
  })

  test('with the list flag nothing is started and nothing is written', async () => {
    batch('alpha')
    run(12, 9012)
    const before = readFileSync(batchProcessRecordPath(root, { batch: 'alpha', repo: REPO }), 'utf8')
    expect((await list()).exitCode).toBe(0)
    expect(batchStarts).toEqual([])
    expect(launches).toEqual([])
    expect(readDriverLock(root, 12)?.pid).toBe(9012)
    expect(readFileSync(batchProcessRecordPath(root, { batch: 'alpha', repo: REPO }), 'utf8')).toBe(before)
    expect(existsSync(runPath(root, 'unscoped', { area: 'control', file: 'task-continue.json' }))).toBe(false)
  })
})

describe('continues one after the other', () => {
  test('two batches and two runs, each begun after the one before is recorded as running', async () => {
    batch('alpha')
    batch('beta', { pid: 8001 })
    run(12)
    run(13)
    const waiting: number[] = []
    const result = await cont({
      startBatch: async (scope) => {
        events.push(`begin ${scope.batch}`)
        await Promise.resolve()
        events.push(`recorded ${scope.batch}`)
        return { pid: 1, logFile: null, started: true }
      },
      launch: async (target) => {
        events.push(`begin ${target.issue}`)
        waiting.push(target.issue)
        const pid = nextPid++
        alive.add(pid)
        return { status: 'starting', pid }
      },
      sleep: async (ms) => {
        time += ms
        const issue = waiting.shift()
        if (issue === undefined) return
        comesUp(issue)
        events.push(`recorded ${issue}`)
      }
    })
    expect(result.exitCode).toBe(0)
    expect(events).toEqual(['alpha', 'beta', '12', '13'].flatMap((name) => [`begin ${name}`, `recorded ${name}`]))
  })

  test('with room for one the second waits, the wait is shown, and it starts when there is room', async () => {
    run(12)
    run(13)
    let free = DISK_NEEDED_BYTES + RECENT_START_BYTES / 2
    let sleeps = 0
    await cont({
      room: () => ({
        disk: () => ({ free: { bytes: free, folder: root }, unread: [] }),
        memory: room().memory
      }),
      sleep: async (ms) => {
        time += ms
        expect(launches.map((l) => l.issue)).toEqual([12])
        if (++sleeps === 3) free = 500 * GB
      }
    })
    expect(sleeps).toBe(3)
    expect(launches.map((l) => l.issue)).toEqual([12, 13])
    expect(output()).toContain('run #13 waits for room before it starts: disk space:')
    expect(output()).toContain('run #13 goes on: there is room to start it')
  })

  test('a batch gets every option of its record', async () => {
    batch('alpha', { model: 'm-batch' })
    await cont()
    expect(batchStarts).toEqual([
      {
        tranche: 'alpha',
        argv: ['batch', 'run', 'alpha', '--agent', 'codex', '--model', 'm-batch', '--effort', 'high', '--capacity', '3']
      }
    ])
  })

  test('a run of a found batch is not started by itself, also when that batch fails to start', async () => {
    batch('alpha', { tasks: [{ id: '1', issue: 12 }] })
    run(12)
    run(13)
    const result = await cont({
      startBatch: async () => {
        throw new Error('the plan does not validate')
      }
    })
    expect(result.exitCode).toBe(1)
    expect(launches.map((l) => l.issue)).toEqual([13])
    expect(output()).toContain('run #12: not started: batch alpha dispatched it, and continues it')
    expect(output()).toContain('batch alpha: did not come up: the plan does not validate')
  })

  test('the runs of a batch whose record cannot be read are still its own', async () => {
    batch('alpha', { tasks: [{ id: '1', issue: 12 }] })
    writeFileSync(batchRecordPath(root, { batch: 'alpha', repo: REPO }), 'not a record')
    run(12)
    const result = await cont()
    expect(result.exitCode).toBe(1)
    expect(launches).toEqual([])
    expect(output()).toContain('run #12: not started: batch alpha dispatched it')
  })

  for (const [agent, other] of [
    ['claude', 'codex'],
    ['codex', 'claude']
  ] as const) {
    test(`a single run keeps the agent, model and effort of its checkpoint on ${agent}`, async () => {
      const issue = 12
      run(issue, 9012, null)
      const file = checkpointPath(runDirectory(root, issue))
      const saver = new SqliteCheckpointer({ path: file, revision: 'r', agent, model: `m-${agent}`, effort: 'low' })
      await saver.put(
        { configurable: { thread_id: runIdentityOfTask(issue, 1).threadId, checkpoint_ns: '' } },
        emptyCheckpoint(),
        { source: 'input', step: -1, parents: {}, writes: null }
      )
      saver.close()

      const out = join(root, 'argv')
      const script = join(root, 'stand-in.sh')
      writeFileSync(
        script,
        [
          '#!/bin/sh',
          `echo "$@" > '${out}'`,
          `printf '{"pid":%s,"startedAt":"2026-12-28T00:00:00.000Z"}' "$$" > '${runPath(root, issue, { area: 'task', file: 'driver.pid.json' })}'`,
          'exec sleep 30'
        ].join('\n')
      )
      chmodSync(script, 0o755)
      const previous = process.env[TASK_RUN_COMMAND_ENV]
      process.env[TASK_RUN_COMMAND_ENV] = script
      const real = defaultTaskContinueDeps(root, REPO)
      try {
        const result = await cont({
          // The repository configures the other agent.
          startDeps: { ...startDeps(), agent: () => other },
          recorded: (n) => readRecordedRun(root, n),
          isPidAlive: real.isPidAlive,
          launch: (target, meta, options) => defaultLaunch(target, meta, root, START_CONFIRM_TIMEOUT_MS, options)
        })
        expect(result.exitCode).toBe(0)
      } finally {
        if (previous === undefined) delete process.env[TASK_RUN_COMMAND_ENV]
        else process.env[TASK_RUN_COMMAND_ENV] = previous
        const pid = readDriverLock(root, issue)?.pid
        if (pid !== undefined && pid !== 9012) process.kill(pid)
      }

      const argv = readFileSync(out, 'utf8').trim().split(' ')
      expect(argv).toEqual([
        'task',
        'run',
        '--issue',
        '12',
        '--agent',
        agent,
        '--model',
        `m-${agent}`,
        '--effort',
        'low'
      ])

      // What `runTask` makes of that command, when the Issue suggests another model. It marks the process
      // unattended, so the keys it adds are removed again.
      let resolved: string | undefined
      const keys = new Set(Object.keys(process.env))
      try {
        await runTask({ issue, agent, model: argv[argv.indexOf('--model') + 1] as string }, {
          prepareIssueTask: async () => ({ issue, brief: '', commentUrl: '', version: 1 }),
          developerBranchFor: () => `task/issue-${issue}`,
          findOpenPrForBranch: () => null,
          isDriverAlive: () => false,
          hasPauseState: () => false,
          assignIssue: () => {},
          runnerConfig: () => ({}),
          removedRunnerRefusalReason: () => null,
          resolveModelForDispatch: async (vendor: typeof agent, n: number, explicit: string | undefined) => {
            resolved = await resolveModelForDispatch(vendor, n, explicit)
            return resolved
          },
          engine: {
            scriptPath: () => '/engine/run-engine.ts',
            exists: () => true,
            findBun: () => '/usr/local/bin/bun',
            spawn: async () => 0
          }
        } as unknown as RunTaskDeps)
      } finally {
        for (const key of Object.keys(process.env)) if (!keys.has(key)) delete process.env[key]
      }
      expect(resolved).toBe(`m-${agent}`)
    })
  }

  test('a command running under Node reads the same checkpoint through Bun', async () => {
    const file = checkpointPath(runDirectory(root, 12))
    const saver = new SqliteCheckpointer({ path: file, revision: 'r', agent: 'codex', model: 'm-2', effort: 'high' })
    await saver.put(
      { configurable: { thread_id: runIdentityOfTask(12, 1).threadId, checkpoint_ns: '' } },
      emptyCheckpoint(),
      { source: 'input', step: -1, parents: {}, writes: null }
    )
    saver.close()
    expect(await readRecordedRun(root, 12, false)).toEqual({ agent: 'codex', model: 'm-2', effort: 'high' })
  })

  test('a run that recorded no model is started without one', async () => {
    run(12, 9012, { agent: 'claude' })
    await cont()
    expect(launches).toEqual([{ issue: 12, agent: 'claude', model: undefined, effort: undefined }])
  })

  test('a run that does not come up leaves the others going, and the code is not zero', async () => {
    run(12)
    run(13)
    run(14)
    const result = await cont({
      launch: async (target) => {
        if (target.issue === 12) return { status: 'exited', error: new Error('refused at entry') }
        // Alive for the launcher, gone before it records itself.
        if (target.issue === 13) return { status: 'starting', pid: 424242 }
        launches.push({ issue: target.issue, agent: target.agent })
        return { status: 'confirmed', pid: comesUp(target.issue) }
      }
    })
    expect(result.exitCode).toBe(1)
    expect(launches.map((l) => l.issue)).toEqual([14])
    expect(output()).toContain('run #12: did not come up:')
    expect(output()).toContain('refused at entry')
    expect(output()).toContain('run #13: did not come up: its process ended before it recorded itself')
  })

  test('a start that waits for room is waited for before the next one', async () => {
    run(12)
    run(13)
    const wait = runWaitPath(root, 12)
    let sleeps = 0
    await cont({
      launch: async (target) => {
        launches.push({ issue: target.issue, agent: target.agent })
        if (target.issue === 13) return { status: 'confirmed', pid: comesUp(13) }
        waitsForRoom(12)
        return { status: 'starting', pid: null }
      },
      sleep: async (ms) => {
        time += ms
        expect(launches.map((l) => l.issue)).toEqual([12])
        if (++sleeps === 2) {
          rmSync(wait, { force: true })
          comesUp(12)
        }
      }
    })
    expect(launches.map((l) => l.issue)).toEqual([12, 13])
  })

  test('two calls at the same time and a second call start each once', async () => {
    batch('alpha')
    run(12)
    const shared = deps()
    await Promise.all([continueCutOff({ list: false }, shared), continueCutOff({ list: false }, shared)])
    await continueCutOff({ list: false }, shared)
    expect(batchStarts).toHaveLength(1)
    expect(launches).toHaveLength(1)
    expect(output()).toContain('Another `vinaya task continue` is running')
  })

  test('the record of a call that was killed does not hold up the next one', async () => {
    run(12)
    const path = runPath(root, 'unscoped', { area: 'control', file: 'task-continue.json' })
    ensureRunDir(dirname(path), root)
    writeFileSync(path, JSON.stringify({ pid: 7777, startedAt: 'gone', command: 'bun' }))
    await cont()
    expect(launches).toHaveLength(1)
    expect(existsSync(path)).toBe(false)
  })

  test('a lock whose number another program holds is removed before the start', async () => {
    run(12, 9012)
    alive.add(9012)
    reused.add(9012)
    let seen: unknown = 'unread'
    await cont({
      launch: async (target) => {
        seen = readDriverLock(root, 12)
        return { status: 'confirmed', pid: comesUp(target.issue) }
      }
    })
    expect(seen).toBeNull()
  })
})

describe('leaves alone', () => {
  const nothingStarted = () => {
    expect(launches).toEqual([])
    expect(batchStarts).toEqual([])
  }

  test('a run that waits for a ruling, in the words of the start tool', async () => {
    run(12)
    writePauseState(root, {
      task: 12,
      round: 1,
      head: 'abc',
      branch: 'task/issue-12',
      prNumber: null,
      reason: 'escalation',
      pausedAt: new Date().toISOString()
    })
    const result = await cont({ disposition: defaultTaskContinueDeps(root, REPO).disposition })
    expect(result.exitCode).toBe(0)
    expect(output()).toContain('run #12: not started: task_start: Issue #12 is held by a pause awaiting a decision')
    nothingStarted()
  })

  test('a cancelled run, in the words of the start tool', async () => {
    run(12)
    await cont({ disposition: () => 'resolved_cancel' })
    expect(output()).toContain("pause was already resolved as 'cancel'")
    nothingStarted()
  })

  test('a run with a merged pull request', async () => {
    run(12)
    await cont({ task: () => ({ ref: { tranche: 't', id: '1' }, open: false }), mergedPr: (b) => b === 'task/t/1' })
    expect(output()).toContain('run #12 (t 1): not started: it has a merged pull request')
    nothingStarted()
  })

  test('every batch and run on a paused computer', async () => {
    batch('alpha')
    run(12)
    await cont({ hostPause: () => ({ kind: 'paused', pausedBy: 'ada', pausedAt: '2026-12-27' }) })
    expect(output()).toContain('batch alpha: not started: this computer is paused by ada')
    expect(output()).toContain('run #12: not started: this computer is paused by ada')
    nothingStarted()
  })

  test('a run with a hold label', async () => {
    run(12)
    await cont({ taskHold: () => ({ kind: 'held', setBy: 'ada', setAt: null }) })
    expect(output()).toContain('run #12: not started: Issue #12 carries the label `vinaya/blocked`, set by ada')
    nothingStarted()
  })

  test('a run that still runs: its Engine process is alive, or its start waits for room', async () => {
    writeDriverLock(root, 12, { pid: 9012, startedAt: '2020-01-01T00:00:00.000Z', childPid: 6001 })
    alive.add(6001)
    run(13)
    waitsForRoom(13)
    await cont()
    expect(output()).toContain('run #12: not started: it is still running (its Engine process 6001 is alive)')
    expect(output()).toContain('run #13: not started: a start of it is running and waits for room')
    nothingStarted()
  })

  test('a recorded Engine child is compared by the start time the runner wrote, not the one `ps` reports', async () => {
    const lock = { pid: 9012, startedAt: '2020-01-01T00:00:00.000Z', childPid: 6001, childStart: 'ticks:42' }
    writeDriverLock(root, 12, lock)
    writeDriverLock(root, 13, { ...lock, pid: 9013, childPid: 6002 })
    alive.add(6001)
    alive.add(6002)
    recorded.set(13, { agent: 'claude' })
    // 6001 is the child the runner recorded; 6002 is another program's process by now.
    await list({ startTime: (pid) => (pid === 6001 ? 'ticks:42' : 'ticks:99') })
    expect(output()).toContain('run #12: not started: it is still running (its Engine process 6001 is alive)')
    expect(output()).toContain('run #13: will continue it')
    expect(defaultTaskContinueDeps(root, REPO).startTime).toBe(liveStartTime)
  })

  test('a run whose agent cannot be read, with the command that continues it', async () => {
    run(12, 9012, null)
    await cont({ task: () => ({ ref: { tranche: 't', id: '1' }, open: true }) })
    expect(output()).toContain(
      'run #12 (t 1): not started: its agent cannot be read from its checkpoint; continue it with `vinaya task run t 1 --agent <claude|codex>`'
    )
    nothingStarted()
  })

  test('a run that cannot be read is named, the code is not zero and the others go on', async () => {
    run(12)
    run(13)
    const result = await cont({
      task: (issue) => {
        if (issue === 12) throw new Error('offline')
        return { ref: { issue }, open: true }
      }
    })
    expect(result.exitCode).toBe(1)
    expect(output()).toContain('run #12: not started: it could not be read (offline)')
    expect(launches.map((l) => l.issue)).toEqual([13])
  })
})

describe('the batch over every plan, cut off by a restart', () => {
  /** The batch over every plan with one claim per Issue, each task of its own plan; `marked` ones it started. */
  function everyPlan(issues: number[], marked: number[]): void {
    const tasks = issues.map((issue) => ({
      id: String(issue),
      issue,
      plan: { tranche: `plan-${issue}`, number: '1' }
    }))
    batch(EVERY_PLAN_BATCH, { model: 'm-2', tasks })
    for (const issue of marked) markDispatchStarted(root, { batch: EVERY_PLAN_BATCH, repo: REPO }, String(issue))
  }

  test('every plan: it is listed and started again with --all, and none of its runs is started here', async () => {
    everyPlan([12, 13], [12, 13])
    run(12)
    run(13)
    await cont()
    expect(output()).toContain(
      `batch ${EVERY_PLAN_BATCH}: will start it again (agent codex, model m-2, effort high, capacity 3)`
    )
    expect(batchStarts.map(({ argv }) => argv)).toEqual([
      ['batch', 'run', '--all', '--agent', 'codex', '--model', 'm-2', '--effort', 'high', '--capacity', '3']
    ])
    expect(launches).toEqual([])
  })

  test('every plan: a cut off run it claimed and did not mark is continued as a single run', async () => {
    everyPlan([12, 13], [13])
    run(12)
    run(13)
    await cont()
    expect(launches.map(({ issue }) => issue)).toEqual([12])
    expect(batchStarts).toHaveLength(1)
  })

  test('every plan: a marked claim counts for nothing when the plan has an unfinished batch of its own', async () => {
    everyPlan([12], [12])
    batch('plan-12', { pid: 8001, claim: false, tasks: [{ id: '1', issue: 12 }] })
    run(12)
    await cont()
    expect(launches.map(({ issue }) => issue)).toEqual([12])
  })
})
