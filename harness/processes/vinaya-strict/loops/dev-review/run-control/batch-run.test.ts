import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildForNode, nodePath } from '@harness/workflow/tests/built-copy'
import {
  BATCH_COPY_PREFIX,
  BATCH_HANDOVER_EXIT,
  BATCH_SUPERVISOR_ENV,
  handoverRequestPath,
  namedBatchCopyFolder,
  removeLeftoverBatchCopies,
  removeLeftoversUnlessMoved,
  superviseBatchProcesses,
  writeHandoverRequest
} from './batch-source-copies'
import {
  type BatchControllerDeps,
  type ForgeTaskReading,
  type PreparedHandover,
  createBatchController,
  createForgeReaders,
  runBatchProcess
} from './batch-controller'
import type { BatchRunReading } from './batch-eligibility'
import {
  claimBatchProcess,
  liveBatchRefusal,
  readLiveBatchProcess,
  releaseBatchProcess,
  startBatchInBackground
} from './batch-background'
import { START_MARK_ENV, startAlreadyRecorded } from './start-refusal'
import { recordBatch } from './batch-record'
import { startBatch } from './batch-start'
import { readIssueTitles } from '@harness/workflow/tools/plan-draft/check'
import { checkedTrancheSnapshot } from '@harness/workflow/tools/task-contract/forge/derive-from-forge'
import type { QueueDeps } from './batch-queue'
import { defaultBatchSource, replacementCommand, runQueueDryRun } from './batch-run'
import {
  removeTrackerOnlyWorlds,
  TWO_OPEN_TASKS_SNAPSHOT,
  trackerOnlyWorld
} from '@harness/workflow/tests/tracker-only-world'

describe('the batch queue over the in-memory tracker with a `gh` that refuses every Issue request', () => {
  test('lists the open tasks across plans, and no call is refused', () => {
    const world = trackerOnlyWorld(TWO_OPEN_TASKS_SNAPSHOT)
    try {
      const run = world.cli(['batch', 'run', '--all', '--dry-run'], undefined, world.checkout())
      expect(run.status).toBe(0)
      expect(run.stdout).toContain('#9401')
      expect(run.stdout).toContain('#9402')
      expect(world.refused()).toEqual([])
    } finally {
      removeTrackerOnlyWorlds()
    }
  }, 90_000)
})
import type { PlanTask } from './batch-controller'
import { EVERY_PLAN_BATCH, markDispatchStarted, recordDispatchClaim } from './batch-record'
import { defaultMergeStepDeps, type MergeReading, type MergeStepDeps, stepMerge } from './batch-merge'

import { lastJson, personalCheckout } from '@harness/workflow/tests/lib/personal-checkout'

const repo = { owner: 'acme', repo: 'widgets' }
const running: BatchRunReading = { recorded: true, driverLive: true, publishedRound: null, pause: null }

let scratch: string
let runtimeDir: string

beforeEach(() => {
  scratch = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-run-'))
  runtimeDir = join(scratch, 'runtime')
})

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()

/** A bare remote whose default branch has one commit, a work repository that pushes to it, and a clone of it. */
function sourceFixture() {
  const work = join(scratch, 'work')
  const remote = join(scratch, 'remote.git')
  const checkout = join(scratch, 'checkout')
  execFileSync('mkdir', ['-p', work, remote, checkout])
  git(work, 'init', '-b', 'stable')
  writeFileSync(join(work, 'README.md'), 'original')
  git(work, 'add', '.')
  const commit = () =>
    git(work, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'fixture')
  commit()
  git(remote, 'init', '--bare', '-b', 'stable')
  git(work, 'push', remote, 'stable')
  git(checkout, 'clone', remote, '.')
  const first = git(checkout, 'rev-parse', 'HEAD')
  return {
    checkout,
    first,
    /** A new commit on the remote's default branch; the clone is not touched. */
    advanceRemote: () => {
      writeFileSync(join(work, 'README.md'), 'updated')
      git(work, 'add', '.')
      commit()
      git(work, 'push', remote, 'stable')
      return git(work, 'rev-parse', 'HEAD')
    },
    fastForward: () => git(checkout, 'pull', '--ff-only', 'origin', 'stable')
  }
}

function controllerFor(
  agent: 'claude' | 'codex',
  source: ReturnType<typeof defaultBatchSource>,
  lines: string[],
  overrides: Partial<BatchControllerDeps> = {}
) {
  const batch = recordBatch(runtimeDir, repo, { tranche: 'published-plan', agent, capacity: 1 }, [
    { id: '1', issue: 101, dependsOn: [], conflictsWith: [] }
  ])
  return createBatchController(batch, {
    runtimeDir,
    repo,
    readForge: async (_, tasks) =>
      new Map<string, ForgeTaskReading>(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])),
    readOutsideMerged: async () => false,
    readRun: () => running,
    launchedProcessAlive: () => false,
    engineRunInFlight: () => false,
    startHandler: async () => {
      throw new Error('no task starts in this test')
    },
    sleep: async () => {},
    intervalMs: 10,
    log: (line) => lines.push(line),
    source,
    ...overrides
  })
}

/** Wraps the prepared hand-over so no replacement process starts, and records the private checkout it prepared. */
function withFakeStart(source: ReturnType<typeof defaultBatchSource>, prepared: PreparedHandover[]) {
  return {
    ...source,
    prepare: (tip: string) => {
      const handover = source.prepare(tip)
      if (!handover) return null
      prepared.push(handover)
      return { ...handover, start: async () => 7 }
    }
  }
}

describe('the batch source revision', () => {
  test('a checkout that moves after the source is built leaves the running revision at the first commit', () => {
    const fixture = sourceFixture()
    const source = defaultBatchSource({ tranche: 'published-plan', agent: 'claude' }, { capacity: 1 }, fixture.checkout)
    const next = fixture.advanceRemote()
    fixture.fastForward()
    expect(git(fixture.checkout, 'rev-parse', 'HEAD')).toBe(next)
    expect(source.runningRevision()).toBe(fixture.first)
    expect(source.currentTip()).toBe(next)
  })

  for (const agent of ['claude', 'codex'] as const) {
    test(`a batch on ${agent} writes one source change line and prepares the new revision after its checkout moved`, async () => {
      const fixture = sourceFixture()
      const source = defaultBatchSource({ tranche: 'published-plan', agent }, { capacity: 1 }, fixture.checkout)
      const next = fixture.advanceRemote()
      fixture.fastForward()
      const lines: string[] = []
      const prepared: PreparedHandover[] = []
      const controller = controllerFor(agent, withFakeStart(source, prepared), lines)
      try {
        expect(await runBatchProcess(controller)).toBe(7)
        const changed = lines.filter((line) => line.includes('loop source changed'))
        expect(changed).toHaveLength(1)
        expect(changed[0]).toContain(fixture.first)
        expect(changed[0]).toContain(next)
        expect(prepared).toHaveLength(1)
        expect(prepared[0]?.revision).toBe(next)
      } finally {
        for (const handover of prepared) handover.dispose()
      }
    })
  }
})

describe('the batch source of a dirty checkout', () => {
  test('a checkout dirty when the source is built keeps the batch on its source at every check', async () => {
    const fixture = sourceFixture()
    writeFileSync(join(fixture.checkout, 'README.md'), 'changed')
    const source = defaultBatchSource({ tranche: 'published-plan', agent: 'claude' }, { capacity: 1 }, fixture.checkout)
    fixture.advanceRemote()
    // Cleaning the checkout afterwards does not start a hand-over: the dirty read was held.
    execFileSync('git', ['checkout', '--', 'README.md'], { cwd: fixture.checkout })
    const lines: string[] = []
    const prepared: PreparedHandover[] = []
    const stop = new AbortController()
    let reads = 0
    let sleeps = 0
    const controller = controllerFor('claude', withFakeStart(source, prepared), lines, {
      sleep: async () => {
        if (++sleeps > 200) stop.abort()
      },
      readForge: async (_, tasks) => {
        if (++reads >= 4) stop.abort()
        return new Map<string, ForgeTaskReading>(
          tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])
        )
      }
    })
    await runBatchProcess(controller, stop.signal)
    const refused = lines.filter((line) => line.startsWith('loop source not moved'))
    expect(refused).toHaveLength(3)
    for (const line of refused) expect(line).toContain('the Engine source checkout is dirty')
    expect(lines.some((line) => line.includes('loop source changed'))).toBe(false)
    expect(prepared).toEqual([])
  })

  test('a checkout made dirty after the source is built still hands over', async () => {
    const fixture = sourceFixture()
    const source = defaultBatchSource({ tranche: 'published-plan', agent: 'claude' }, { capacity: 1 }, fixture.checkout)
    const next = fixture.advanceRemote()
    writeFileSync(join(fixture.checkout, 'README.md'), 'changed after the run began')
    const lines: string[] = []
    const prepared: PreparedHandover[] = []
    const controller = controllerFor('claude', withFakeStart(source, prepared), lines)
    try {
      expect(await runBatchProcess(controller)).toBe(7)
      expect(lines.filter((line) => line.includes('loop source changed'))).toHaveLength(1)
      expect(prepared[0]?.revision).toBe(next)
      expect(existsSync(join(fixture.checkout, 'README.md'))).toBe(true)
    } finally {
      for (const handover of prepared) handover.dispose()
    }
  })
})

describe('the batch process record and the background start', () => {
  const scope = { batch: 'published-plan', repo }
  const batchId = '11111111-1111-4111-8111-111111111111'
  const live = (pids: Record<number, { startedAt: string; command: string }>) => (pid: number) => {
    const found = pids[pid]
    return found ? { ppid: 1, startedAt: found.startedAt, command: found.command } : null
  }
  const bun = { startedAt: 'Mon Dec 21 10:00:00 2026', command: 'bun' }

  test('a second start finds the first live and starts nothing', () => {
    const snapshot = live({ 100: bun, 200: bun })
    expect(claimBatchProcess(runtimeDir, scope, batchId, '/log', { pid: 100, ppid: 50, snapshot })).toEqual({
      kind: 'owner',
      moved: false
    })
    const second = claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 200, ppid: 50, snapshot })
    expect(second.kind).toBe('live')
    if (second.kind !== 'live') return
    expect(liveBatchRefusal('published-plan', second.record)).toContain('100')
    expect(liveBatchRefusal('published-plan', second.record)).toContain('/log')
  })

  test('a child of the recorded current process is the move onto new source', () => {
    const snapshot = live({ 100: bun, 300: bun, 400: bun })
    claimBatchProcess(runtimeDir, scope, batchId, '/log', { pid: 100, ppid: 50, snapshot })
    expect(claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 300, ppid: 100, snapshot })).toEqual({
      kind: 'owner',
      moved: true
    })
    const record = readLiveBatchProcess(runtimeDir, scope, { snapshot })
    expect(record?.first.pid).toBe(100)
    expect(record?.current.pid).toBe(300)
    expect(record?.logFile).toBe('/log')
    // The moved-on parent leaves the replacement's record alone; the replacement removes it.
    releaseBatchProcess(runtimeDir, scope, { pid: 100 })
    expect(readLiveBatchProcess(runtimeDir, scope, { snapshot })).not.toBeNull()
    releaseBatchProcess(runtimeDir, scope, { pid: 300 })
    expect(readLiveBatchProcess(runtimeDir, scope, { snapshot })).toBeNull()
    // A process that is not a child of the current one is no move.
    claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 100, ppid: 50, snapshot })
    expect(claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 400, ppid: 999, snapshot }).kind).toBe('live')
  })

  test('a record of ended processes, or of a pid another program now holds, is taken over', () => {
    claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 100, ppid: 50, snapshot: live({ 100: bun }) })
    const recycled = live({ 100: { startedAt: 'Tue Dec 22 08:00:00 2026', command: 'sleep' }, 500: bun })
    expect(claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 500, ppid: 1, snapshot: recycled }).kind).toBe(
      'owner'
    )
    expect(readLiveBatchProcess(runtimeDir, scope, { snapshot: recycled })?.first.pid).toBe(500)
    // Nothing recorded is alive any more: a signal removed nothing, and the next start takes the record.
    const next = live({ 600: bun })
    expect(claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 600, ppid: 1, snapshot: next }).kind).toBe(
      'owner'
    )
  })

  test.each(['claude', 'codex'] as const)('the replacement command for %s names no background flag', (agent) => {
    const { argv } = replacementCommand(
      '/checkout',
      'origin',
      { tranche: 'published-plan', agent, background: true },
      { capacity: 1, model: undefined, effort: undefined }
    )
    expect(argv).toContain(agent)
    expect(argv).not.toContain('--background')
  })

  describe('with stand-in programs', () => {
    const started: number[] = []
    const moduleDir = import.meta.dir
    afterEach(() => {
      for (const pid of started.splice(0)) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // already gone
        }
      }
    })

    const write = (name: string, text: string) => {
      const path = join(scratch, name)
      writeFileSync(path, text)
      return path
    }

    function standIn(name: string, body: string): string {
      return write(
        name,
        `import { claimBatchProcess, inheritedBatchLogFile } from ${JSON.stringify(join(moduleDir, 'batch-background'))}
const [runtimeDir] = process.argv.slice(2)
const scope = { batch: 'published-plan', repo: { owner: 'acme', repo: 'widgets' } }
${body}
`
      )
    }

    function starter(name: string, standInPath: string): string {
      return write(
        name,
        `import { startBatchInBackground } from ${JSON.stringify(join(moduleDir, 'batch-background'))}
import { launchDetached } from ${JSON.stringify(join(moduleDir, 'detached-launch'))}
const runtimeDir = process.argv[2]
const scope = { batch: 'published-plan', repo: { owner: 'acme', repo: 'widgets' } }
try {
  const handle = await startBatchInBackground(runtimeDir, scope, [], {
    launch: (_argv, stdio) => launchDetached(process.execPath, [${JSON.stringify(standInPath)}, runtimeDir], stdio),
    timeoutMs: 20000,
    process: {
      pid: process.pid,
      ppid: process.ppid,
      snapshot: (pid) => {
        try {
          process.kill(pid, 0)
          return { ppid: 0, startedAt: null, command: null }
        } catch {
          return null
        }
      }
    }
  })
  console.log(JSON.stringify(handle))
} catch (error) {
  console.log(JSON.stringify({ error: (error as Error).message }))
}
`
      )
    }

    const run = (script: string): { pid?: number; logFile?: string; started?: boolean; error?: string } => {
      const out = execFileSync(process.execPath, [script, runtimeDir], { encoding: 'utf8', timeout: 30_000 })
      const result = JSON.parse(out.trim().split('\n').pop() as string)
      if (typeof result.pid === 'number') started.push(result.pid)
      return result
    }

    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }

    test('a batch started in the background outlives the starter, and a second start answers with the same handle', () => {
      const program = standIn(
        'running.ts',
        `const snapshot = (pid) => { try { process.kill(pid, 0); return { ppid: 0, startedAt: null, command: null } } catch { return null } }\nclaimBatchProcess(runtimeDir, scope, '${batchId}', inheritedBatchLogFile(), { pid: process.pid, ppid: process.ppid, snapshot })\nconsole.log('batch running')\nsetTimeout(() => console.log('parent ' + process.ppid), 1500)\nsetInterval(() => {}, 1000)`
      )
      const script = starter('starter.ts', program)
      const first = run(script)
      expect(first.error).toBeUndefined()
      expect(first.started).toBe(true)
      expect(first.logFile).toContain('batch-process.log')
      const pid = first.pid as number
      expect(alive(pid)).toBe(true)
      // The starter has exited: the batch process has no parent in the terminal that ran it.
      const logged = () => readFileSync(first.logFile as string, 'utf8')
      const waitUntil = Date.now() + 10_000
      while (!logged().includes('parent ') && Date.now() < waitUntil) execFileSync('sleep', ['0.2'])
      expect(logged()).toContain('parent 1\n')
      const second = run(script)
      expect(second.pid).toBe(pid)
      expect(second.logFile).toBe(first.logFile)
      expect(second.started).toBe(false)
      // Stopping the first process ends it, and the next start is accepted.
      process.kill(pid, 'SIGTERM')
      const deadline = Date.now() + 5000
      while (alive(pid) && Date.now() < deadline) execFileSync('sleep', ['0.1'])
      const third = run(script)
      expect(third.started).toBe(true)
      expect(third.pid).not.toBe(pid)
    }, 60_000)

    test('published Issue numbers reach the batch start of the launched process, and no environment keeps them', () => {
      // The checkout both processes resolve their repository and configuration from.
      const checkout = join(scratch, 'checkout')
      git(scratch, 'init', checkout)
      git(checkout, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
      const from = (module: string) => JSON.stringify(join(moduleDir, module))
      const launched = write(
        'launched.ts',
        `import { writeFileSync } from 'node:fs'
import { BATCH_PUBLISHED_ISSUES_ENV, claimBatchProcess, inheritedBatchLogFile } from ${from('batch-background')}
import { runBatch } from ${from('batch-run')}
const snapshot = () => ({ ppid: 0, startedAt: null, command: null })
await runBatch({ tranche: 'published-plan', agent: 'codex' }, {
  startBatch: async (_input, deps) => {
    const seen = { issues: deps.publishedIssues ?? null, kept: BATCH_PUBLISHED_ISSUES_ENV in process.env }
    writeFileSync(process.argv[2], JSON.stringify(seen))
    claimBatchProcess(deps.runtimeDir, { batch: 'published-plan', repo: deps.repo }, '${batchId}', inheritedBatchLogFile(), { pid: process.pid, ppid: process.ppid, snapshot })
    setInterval(() => {}, 1000)
    return new Promise(() => {})
  }
})
`
      )
      const starting = write(
        'starting.ts',
        `import { BATCH_PUBLISHED_ISSUES_ENV, startBatchInBackground } from ${from('batch-background')}
import { launchDetached } from ${from('detached-launch')}
import { runBatch } from ${from('batch-run')}
const [received, numbers] = process.argv.slice(2)
let handle
await runBatch(
  { tranche: 'published-plan', agent: 'codex', background: true, publishedIssues: JSON.parse(numbers) ?? undefined },
  {
    onBackground: (started) => { handle = started },
    startBatchInBackground: (runtimeDir, scope, argv, _overrides, publishedIssues) =>
      startBatchInBackground(runtimeDir, scope, argv, {
        launch: (_argv, stdio) => launchDetached(process.execPath, [${JSON.stringify(launched)}, received], stdio),
        timeoutMs: 20000,
        process: { pid: process.pid, ppid: process.ppid, snapshot: () => ({ ppid: 0, startedAt: null, command: null }) }
      }, publishedIssues)
  }
)
console.log(JSON.stringify({ ...handle, kept: BATCH_PUBLISHED_ISSUES_ENV in process.env }))
`
      )
      const roundTrip = (name: string, numbers: number[] | null) => {
        const received = join(scratch, `${name}.json`)
        const env: NodeJS.ProcessEnv = { ...process.env, VINAYA_RUNTIME_DIR: join(scratch, name) }
        delete env.VINAYA_REPO
        const out = execFileSync(process.execPath, [starting, received, JSON.stringify(numbers)], {
          cwd: checkout,
          env,
          encoding: 'utf8',
          timeout: 30_000
        })
        const handle = JSON.parse(out.trim().split('\n').pop() as string)
        started.push(handle.pid)
        return { starterKept: handle.kept, launched: JSON.parse(readFileSync(received, 'utf8')) }
      }

      expect(roundTrip('given', [101, 102])).toEqual({
        starterKept: false,
        launched: { issues: [101, 102], kept: false }
      })
      expect(roundTrip('none', null)).toEqual({ starterKept: false, launched: { issues: null, kept: false } })
    }, 60_000)

    test('a start that ends early gives its error text', () => {
      const program = standIn('failing.ts', `console.error('plan does not validate: boom')\nprocess.exit(1)`)
      const result = run(starter('starter-failing.ts', program))
      expect(result.error).toContain('plan does not validate: boom')
    }, 60_000)
  })
})

describe('the record across a hand-over', () => {
  const scope = { batch: 'published-plan', repo }
  const batchId = '11111111-1111-4111-8111-111111111111'
  const bun = { startedAt: 'Mon Dec 21 10:00:00 2026', command: 'bun' }
  const live = (pids: number[]) => (pid: number) => (pids.includes(pid) ? { ppid: 1, ...bun } : null)

  test('a child of the live first process takes the current place while the current process is gone', () => {
    const everyone = live([100, 300, 400, 500, 600])
    claimBatchProcess(runtimeDir, scope, batchId, '/log', { pid: 100, ppid: 50, snapshot: everyone })
    claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 300, ppid: 100, snapshot: everyone })
    // Between two processes: the first waits, the current one has ended.
    const between = live([100, 500, 600])
    const refused = claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 500, ppid: 1, snapshot: between })
    expect(refused.kind).toBe('live')
    expect(claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 600, ppid: 100, snapshot: between })).toEqual({
      kind: 'owner',
      moved: true
    })
    const record = readLiveBatchProcess(runtimeDir, scope, { snapshot: between })
    expect(record?.first.pid).toBe(100)
    expect(record?.current.pid).toBe(600)
    expect(record?.logFile).toBe('/log')
  })

  test('a live current process with a gone first one is named first by its next move', () => {
    const everyone = live([100, 300, 400])
    claimBatchProcess(runtimeDir, scope, batchId, '/log', { pid: 100, ppid: 50, snapshot: everyone })
    claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 300, ppid: 100, snapshot: everyone })
    const killed = live([300, 400])
    expect(claimBatchProcess(runtimeDir, scope, batchId, null, { pid: 400, ppid: 300, snapshot: killed }).kind).toBe(
      'owner'
    )
    const record = readLiveBatchProcess(runtimeDir, scope, { snapshot: killed })
    expect(record?.first.pid).toBe(300)
    expect(record?.current.pid).toBe(400)
    // A process that handed over does not remove the record.
    releaseBatchProcess(runtimeDir, scope, { pid: 300 })
    expect(readLiveBatchProcess(runtimeDir, scope, { snapshot: killed })).not.toBeNull()
  })
})

describe('the leftover source copies', () => {
  let tmp: string
  const hour = 60 * 60 * 1000
  beforeEach(() => {
    tmp = join(scratch, 'tmp')
    mkdirSync(tmp, { recursive: true })
  })

  const folder = (name: string, ageMs: number) => {
    const path = join(tmp, name)
    mkdirSync(join(path, 'engine-source-x'), { recursive: true })
    const when = new Date(Date.now() - ageMs)
    utimesSync(path, when, when)
    return path
  }

  test('a start removes an old copy no process names and keeps everything else', () => {
    const old = folder(`${BATCH_COPY_PREFIX}old001`, 2 * hour)
    const named = folder(`${BATCH_COPY_PREFIX}run001`, 2 * hour)
    const young = folder(`${BATCH_COPY_PREFIX}new001`, hour / 2)
    const other = folder('some-other-folder', 2 * hour)
    const target = folder('link-target', 2 * hour)
    symlinkSync(target, join(tmp, `${BATCH_COPY_PREFIX}link001`))
    const lines: string[] = []
    const removed = removeLeftoverBatchCopies({
      tmp,
      commands: () => [`bun --config ${join('/private', named)}/engine-source-x/bunfig.toml batch run`, 'sleep 1'],
      log: (line) => lines.push(line)
    })
    expect(removed).toEqual([old])
    expect(existsSync(old)).toBe(false)
    for (const kept of [named, young, other, target, join(tmp, `${BATCH_COPY_PREFIX}link001`)])
      expect(existsSync(kept)).toBe(true)
    expect(lines).toEqual([])
  })

  test('a start runs the removal after its claim, a move does not, and a failure never ends the start', () => {
    let runs = 0
    removeLeftoversUnlessMoved(false, () => void runs++)
    removeLeftoversUnlessMoved(true, () => void runs++)
    expect(runs).toBe(1)
    expect(() =>
      removeLeftoversUnlessMoved(false, () => {
        throw new Error('no ps')
      })
    ).not.toThrow()
  })

  test('processes that cannot be read remove nothing', () => {
    const old = folder(`${BATCH_COPY_PREFIX}old001`, 2 * hour)
    expect(removeLeftoverBatchCopies({ tmp, commands: () => null })).toEqual([])
    expect(existsSync(old)).toBe(true)
  })

  test('a copy that cannot be removed is one line and the others are still removed', () => {
    const first = folder(`${BATCH_COPY_PREFIX}aaa001`, 2 * hour)
    const second = folder(`${BATCH_COPY_PREFIX}bbb001`, 2 * hour)
    const lines: string[] = []
    const removed = removeLeftoverBatchCopies({
      tmp,
      commands: () => ['sleep 1'],
      remove: (path) => {
        if (path === first) throw new Error('busy')
        rmSync(path, { recursive: true, force: true })
      },
      log: (line) => lines.push(line)
    })
    expect(removed).toEqual([second])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('busy')
  })
})

describe('the process that waits for the batch', () => {
  let tmp: string
  beforeEach(() => {
    tmp = join(scratch, 'tmp')
    mkdirSync(tmp, { recursive: true })
  })

  const copy = (suffix: string) => {
    const folder = join(tmp, `${BATCH_COPY_PREFIX}${suffix}`)
    mkdirSync(join(folder, 'engine-source-x'), { recursive: true })
    return { folder, checkout: join(folder, 'engine-source-x'), revision: `rev-${suffix}` }
  }

  /** Stand-in processes: the Nth start runs the Nth step with its pid and the announced request path. */
  function fakeSpawn(steps: Array<(pid: number, requestPath: string) => number>) {
    const starts: Array<{ pid: number; env: NodeJS.ProcessEnv }> = []
    const spawnProcess = (_argv: string[], env: NodeJS.ProcessEnv) => {
      const pid = 9000 + starts.length
      const step = steps[starts.length]
      starts.push({ pid, env })
      const child = Object.assign(new EventEmitter(), { pid, kill: () => true })
      setTimeout(() => {
        const requestPath = String(env[BATCH_SUPERVISOR_ENV]).split(':').slice(1).join(':')
        child.emit('exit', step ? step(pid, requestPath) : 1)
      }, 5)
      return child as never
    }
    return { starts, spawnProcess }
  }
  const command = () => ({ argv: [], env: {} })

  test('the last process exit code is the batch exit code, and no copy is left', async () => {
    const [a, b, c] = [copy('aaa001'), copy('bbb001'), copy('ccc001')]
    const fake = fakeSpawn([
      (pid, path) => {
        writeHandoverRequest(path, { pid, ...b })
        return BATCH_HANDOVER_EXIT
      },
      (pid, path) => {
        writeHandoverRequest(path, { pid, ...c })
        return BATCH_HANDOVER_EXIT
      },
      () => 3
    ])
    expect(await superviseBatchProcesses(a, command, { ...fake, tmp })).toBe(3)
    expect(fake.starts).toHaveLength(3)
    expect(fake.starts[0]?.env[BATCH_SUPERVISOR_ENV]).toBe(`${process.pid}:${handoverRequestPath(a.folder)}`)
    expect(fake.starts[1]?.env[BATCH_SUPERVISOR_ENV]).toBe(`${process.pid}:${handoverRequestPath(b.folder)}`)
    expect(readdirSync(tmp)).toEqual([])
  })

  test('the reserved code with no request, a request of another process, or a folder that is no batch copy ends as failed', async () => {
    const outside = join(scratch, 'elsewhere')
    mkdirSync(join(outside, 'engine-source-x'), { recursive: true })
    const cases: Array<(pid: number, path: string, next: ReturnType<typeof copy>) => void> = [
      () => {},
      (pid, path, next) => writeHandoverRequest(path, { pid: pid + 1, ...next }),
      (pid, path) =>
        writeHandoverRequest(path, { pid, folder: outside, checkout: join(outside, 'engine-source-x'), revision: 'r' }),
      (pid, path, next) => writeHandoverRequest(path, { pid, ...next, checkout: join(tmp, 'elsewhere') })
    ]
    for (const [index, write] of cases.entries()) {
      const a = copy(`aaa00${index}`)
      const next = copy(`bbb00${index}`)
      const fake = fakeSpawn([
        (pid, path) => {
          write(pid, path, next)
          return BATCH_HANDOVER_EXIT
        }
      ])
      expect(await superviseBatchProcesses(a, command, { ...fake, tmp, log: () => {} })).toBe(1)
      expect(fake.starts).toHaveLength(1)
      expect(existsSync(a.folder)).toBe(false)
    }
    expect(existsSync(outside)).toBe(true)
  })

  test('a refused request still removes the copy it names when that is a batch copy of the temporary folder', async () => {
    const a = copy('aaa010')
    const next = copy('bbb010')
    const fake = fakeSpawn([
      (pid, path) => {
        writeHandoverRequest(path, { pid: pid + 1, ...next })
        return BATCH_HANDOVER_EXIT
      }
    ])
    expect(await superviseBatchProcesses(a, command, { ...fake, tmp, log: () => {} })).toBe(1)
    expect(readdirSync(tmp)).toEqual([])
    expect(namedBatchCopyFolder(join(tmp, 'missing.json'), tmp)).toBeNull()
  })

  test('a signal that arrives between two processes ends the batch and starts nothing', async () => {
    const [a, b] = [copy('aaa001'), copy('bbb001')]
    const fake = fakeSpawn([
      (pid, path) => {
        writeHandoverRequest(path, { pid, ...b })
        queueMicrotask(() => process.emit('SIGTERM'))
        return BATCH_HANDOVER_EXIT
      }
    ])
    expect(await superviseBatchProcesses(a, command, { ...fake, tmp })).toBe(4)
    expect(fake.starts).toHaveLength(1)
    expect(readdirSync(tmp)).toEqual([])
  })
})

describe('a batch that moves several times with real processes', () => {
  const moduleDir = import.meta.dir
  const sourceRoot = join(moduleDir, '../../../../../..')
  const processBatchId = '22222222-2222-4222-8222-222222222222'
  const scope = { batch: 'published-plan', repo }
  let tmp: string
  let out: string
  const children: number[] = []

  beforeEach(() => {
    tmp = join(scratch, 'tmp')
    out = join(scratch, 'out')
    mkdirSync(tmp, { recursive: true })
    mkdirSync(out, { recursive: true })
  })
  afterEach(() => {
    const logged = existsSync(join(out, 'processes.log'))
      ? readFileSync(join(out, 'processes.log'), 'utf8').split('\n').filter(Boolean).map(Number)
      : []
    for (const pid of [...logged, ...children.splice(0)]) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already gone
      }
    }
  })

  /** The stand-in batch program: claims the record, then follows the default branch with the real source module. */
  const standInProgram = `import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { claimBatchProcess, inheritedBatchLogFile, releaseBatchProcess } from ${JSON.stringify(join(moduleDir, 'batch-background'))}
import { defaultBatchSource } from ${JSON.stringify(join(moduleDir, 'batch-run'))}
import { BATCH_HANDOVER_EXIT } from ${JSON.stringify(join(moduleDir, 'batch-source-copies'))}
const root = resolve(import.meta.dir, '../../..')
const args = process.argv.slice(2)
const agent = args[args.indexOf('--agent') + 1]
const out = process.env.STANDIN_OUT
const runtimeDir = process.env.STANDIN_RUNTIME
const scope = { batch: 'published-plan', repo: { owner: 'acme', repo: 'widgets' } }
const source = defaultBatchSource({ tranche: 'published-plan', agent }, { capacity: 1 }, root)
const snapshot = (pid) => { try { process.kill(pid, 0); return { ppid: 0, startedAt: null, command: null } } catch { return null } }
const claim = claimBatchProcess(runtimeDir, scope, ${JSON.stringify(processBatchId)}, inheritedBatchLogFile(), { pid: process.pid, ppid: process.ppid, snapshot })
if (claim.kind === 'live') process.exit(2)
appendFileSync(join(out, 'processes.log'), process.pid + '\\n')
let exitCode
while (exitCode === undefined) {
  if (existsSync(join(out, 'exit'))) exitCode = Number(readFileSync(join(out, 'exit'), 'utf8'))
  else {
    const tip = source.currentTip()
    if (tip !== source.runningRevision()) {
      const next = source.prepare(tip)
      if (next) {
        try {
          exitCode = await next.start()
        } finally {
          next.dispose()
        }
      }
    } else await Bun.sleep(100)
  }
}
if (exitCode !== ${BATCH_HANDOVER_EXIT}) releaseBatchProcess(runtimeDir, scope)
process.exit(exitCode)
`

  /** A remote with the stand-in program, its clone, and a way to advance the default branch. */
  function fixture() {
    const work = join(scratch, 'work')
    const remote = join(scratch, 'remote.git')
    const checkout = join(scratch, 'checkout')
    mkdirSync(join(work, 'apps/cli/src'), { recursive: true })
    mkdirSync(remote)
    mkdirSync(checkout)
    git(work, 'init', '-b', 'stable')
    writeFileSync(join(work, 'apps/cli/src/index.ts'), standInProgram)
    writeFileSync(join(work, 'moves.txt'), '0')
    git(work, 'add', '.')
    const commit = () =>
      git(work, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'fixture')
    commit()
    git(remote, 'init', '--bare', '-b', 'stable')
    git(work, 'push', remote, 'stable')
    git(checkout, 'clone', remote, '.')
    let moves = 0
    return {
      checkout,
      advance: () => {
        writeFileSync(join(work, 'moves.txt'), String(++moves))
        git(work, 'add', '.')
        commit()
        git(work, 'push', remote, 'stable')
      }
    }
  }

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const pids = () =>
    existsSync(join(out, 'processes.log'))
      ? readFileSync(join(out, 'processes.log'), 'utf8').split('\n').filter(Boolean).map(Number)
      : []
  const copies = () => readdirSync(tmp).filter((name) => name.startsWith(BATCH_COPY_PREFIX))
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  async function until(what: string, condition: () => boolean, ms = 45_000) {
    const deadline = Date.now() + ms
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await sleep(100)
    }
  }

  function startFirst(agent: 'claude' | 'codex') {
    const fixed = fixture()
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TMPDIR: tmp,
      STANDIN_OUT: out,
      STANDIN_RUNTIME: runtimeDir
    }
    delete env[BATCH_SUPERVISOR_ENV]
    const child = spawn(
      process.execPath,
      [
        join(fixed.checkout, 'apps/cli/src/index.ts'),
        'batch',
        'run',
        'published-plan',
        '--agent',
        agent,
        '--capacity',
        '1'
      ],
      { cwd: sourceRoot, env, stdio: 'ignore' }
    )
    if (child.pid) children.push(child.pid)
    const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
      child.once('exit', (code, signal) => done({ code, signal }))
    )
    const move = async (count: number) => {
      fixed.advance()
      await until(`process ${count}`, () => pids().length === count)
    }
    const first = async () => {
      await until('the first process', () => pids().length === 1)
      return pids()[0] as number
    }
    return { child, ended, move, first }
  }

  // The identity check by process id alone: it needs no `ps`, which a confined run may not start.
  const snapshot = (pid: number) => (alive(pid) ? { ppid: 0, startedAt: null, command: null } : null)
  const record = () => readLiveBatchProcess(runtimeDir, scope, { snapshot })

  for (const agent of ['claude', 'codex'] as const) {
    test(`on ${agent}, four moves leave two processes and one copy, and the last exit code reaches the caller`, async () => {
      const batch = startFirst(agent)
      const first = await batch.first()
      for (const count of [2, 3, 4, 5]) await batch.move(count)
      const all = pids()
      expect(all.filter(alive)).toHaveLength(2)
      expect(alive(first)).toBe(true)
      expect(alive(all[4] as number)).toBe(true)
      expect(copies()).toHaveLength(1)
      // The record names the same first process, and a second start is refused while the batch runs.
      expect(record()?.first.pid).toBe(first)
      expect(record()?.current.pid).toBe(all[4])
      expect(
        claimBatchProcess(runtimeDir, scope, processBatchId, null, { pid: process.pid, ppid: process.ppid, snapshot })
          .kind
      ).toBe('live')
      writeFileSync(join(out, 'exit'), '9')
      expect(await batch.ended).toEqual({ code: 9, signal: null })
      expect(pids().filter(alive)).toEqual([])
      expect(copies()).toEqual([])
      expect(record()).toBeNull()
    }, 120_000)
  }

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    test(`${signal} to the first process after two moves leaves no process and no copy`, async () => {
      const batch = startFirst('claude')
      const first = await batch.first()
      await batch.move(2)
      await batch.move(3)
      process.kill(first, signal)
      await batch.ended
      await until('every process to end', () => pids().every((pid) => !alive(pid)))
      expect(copies()).toEqual([])
      expect(pids()).toHaveLength(3)
    }, 120_000)
  }

  test('after a SIGKILL of the first process the current one waits itself and is named first', async () => {
    const batch = startFirst('claude')
    const first = await batch.first()
    await batch.move(2)
    const survivor = pids()[1] as number
    process.kill(first, 'SIGKILL')
    await batch.ended
    await batch.move(3)
    await batch.move(4)
    const all = pids()
    expect(all.filter(alive)).toEqual([survivor, all[3] as number])
    expect(record()?.first.pid).toBe(survivor)
    expect(record()?.current.pid).toBe(all[3])
    // The survivor keeps the copy it runs from; the current process has its own.
    expect(copies()).toHaveLength(2)
    writeFileSync(join(out, 'exit'), '0')
    await until('every process to end', () => all.every((pid) => !alive(pid)))
    expect(copies()).toHaveLength(1)
  }, 120_000)
})

describe('the batch source of a built copy', () => {
  test('a copy built below a Git repository has no source and writes no source line', async () => {
    const fixture = sourceFixture()
    // The layout of an installed package: the folder the source file's parent count ends in is the customer's repository.
    const packageDir = join(fixture.checkout, 'apps/shop/node_modules/@attalabs/vinaya')
    const entry = join(scratch, 'entry.ts')
    const exported = (names: string, file: string) =>
      `export { ${names} } from ${JSON.stringify(join(import.meta.dir, file))}\n`
    writeFileSync(
      entry,
      exported('defaultBatchSource', 'batch-run') +
        exported('createBatchController, runBatchProcess', 'batch-controller') +
        exported('recordBatch', 'batch-record')
    )
    await buildForNode(entry, packageDir, 'batch')
    fixture.advanceRemote()
    const driver = join(packageDir, 'driver.mjs')
    writeFileSync(
      driver,
      `import { createBatchController, defaultBatchSource, recordBatch, runBatchProcess } from './dist/batch.js'
const repo = ${JSON.stringify(repo)}
const runtimeDir = ${JSON.stringify(runtimeDir)}
const source = defaultBatchSource({ tranche: 'published-plan', agent: 'claude' }, { capacity: 1 })
const batch = recordBatch(runtimeDir, repo, { tranche: 'published-plan', agent: 'claude', capacity: 1 }, [
  { id: '1', issue: 101, dependsOn: [], conflictsWith: [] }
])
const lines = []
const stop = new AbortController()
let reads = 0
const controller = createBatchController(batch, {
  runtimeDir,
  repo,
  readForge: async (_, tasks) => {
    if (++reads >= 4) stop.abort()
    return new Map(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }]))
  },
  readOutsideMerged: async () => false,
  readRun: () => (${JSON.stringify(running)}),
  launchedProcessAlive: () => false,
  engineRunInFlight: () => false,
  startHandler: async () => { throw new Error('no task starts in this test') },
  sleep: async () => {},
  intervalMs: 10,
  log: (line) => lines.push(line),
  ...(source ? { source } : {})
})
await runBatchProcess(controller, stop.signal)
console.log(JSON.stringify({ hasSource: source !== undefined, reads, lines: lines.filter((l) => l.includes('loop source')) }))
`
    )
    const out = execFileSync(nodePath(), [driver], { cwd: packageDir, encoding: 'utf8', stdio: 'pipe' })
    const result = JSON.parse(out.trim().split('\n').at(-1) as string)
    expect(result).toMatchObject({ hasSource: false, lines: [] })
    expect(result.reads).toBeGreaterThanOrEqual(4)
  }, 120_000)
})

describe('the dry run over every plan', () => {
  function queueDeps(issues: number, calls: string[]): QueueDeps {
    return {
      reads: {
        runtimeDir,
        repo,
        readForge: async (_, tasks) => {
          calls.push('read')
          return new Map(tasks.map((task) => [task.id, { pullRequest: 'none' as const, remoteBranch: false }]))
        },
        readOutsideMerged: async () => false,
        readRun: () => ({ recorded: false, driverLive: false, publishedRound: null, pause: null })
      },
      listOpenIssues: async () =>
        Array.from({ length: issues }, (_, index) => ({
          number: index + 1,
          labels: [{ name: 'vinaya/tranche:published-plan' }]
        })),
      source: {
        getTrancheSnapshot: async () => {
          calls.push('plan')
          return {
            tranche: { name: 'published-plan', tasks: [] } as never,
            openIssues: new Map(),
            milestoneTranchesByIssue: new Map()
          }
        }
      }
    }
  }

  test('every plan: the dry run reads only and leaves no file in the batches folder', async () => {
    const calls: string[] = []
    const tables: string[] = []
    // The readers it is given hold no start, merge or comment: there is nothing it could call one with.
    await runQueueDryRun({}, { deps: queueDeps(1, calls), onTable: (table) => tables.push(table) })
    expect(calls).toEqual(['plan', 'read'])
    expect(tables).toHaveLength(1)
    expect(tables[0]).toContain('Starts now')
    expect(existsSync(join(runtimeDir, 'batches'))).toBe(false)
  })

  test('every plan: a list of open Issues that cannot be read ends with that failure and no table', async () => {
    const tables: string[] = []
    const deps: QueueDeps = {
      ...queueDeps(1, []),
      listOpenIssues: async () => {
        throw new Error('the list of open Issues could not be read')
      }
    }
    await expect(runQueueDryRun({}, { deps, onTable: (table) => tables.push(table) })).rejects.toThrow(
      'could not be read'
    )
    expect(tables).toEqual([])
  })
})

describe('a batch run: the record of a start', () => {
  test('a batch that cannot start leaves its name and the kind, once', () => {
    const checkout = join(scratch, 'checkout')
    git(scratch, 'init', checkout)
    git(checkout, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    const script = join(scratch, 'refused.ts')
    writeFileSync(
      script,
      `import { runBatch } from ${JSON.stringify(join(import.meta.dir, 'batch-run'))}
const records = []
try {
  await runBatch({ tranche: 'published-plan', agent: 'codex' }, {
    startBatch: async (_input, deps) => {
      // The real run hands the start its reader of the Issues named by number.
      throw new Error(typeof deps.readIssues === 'function' ? 'the task has no review record' : 'no reader')
    },
    recordStart: (subject, refusal) => records.push([subject, refusal])
  })
} catch {}
console.log(JSON.stringify(records))
process.exit(0)
`
    )
    const env: NodeJS.ProcessEnv = { ...process.env, VINAYA_RUNTIME_DIR: join(scratch, 'refused-runtime') }
    delete env.VINAYA_REPO
    const out = execFileSync(process.execPath, [script], { cwd: checkout, env, encoding: 'utf8', timeout: 30_000 })
    expect(JSON.parse(out.trim().split('\n').pop() as string)).toEqual([
      [{ batch: 'published-plan' }, 'review_record_missing']
    ])
  }, 60_000)
})

describe('a background batch that ends before it is running', () => {
  async function refusalOf(childRecords: boolean): Promise<unknown> {
    const scope = { batch: 'published-plan', repo: { owner: 'acme', repo: 'widgets' } }
    return startBatchInBackground(runtimeDir, scope, [], {
      checkHost: () => ({ supported: true }),
      isAlive: () => false,
      launch: (_argv, stdio) => {
        if (childRecords) writeFileSync(process.env[START_MARK_ENV] as string, '')
        return spawn('true', [], { stdio })
      }
    }).catch((error: unknown) => error)
  }

  test('is marked recorded only when that process recorded why', async () => {
    expect(startAlreadyRecorded(await refusalOf(true))).toBe(true)
    expect(startAlreadyRecorded(await refusalOf(false))).toBe(false)
    expect(process.env[START_MARK_ENV]).toBeUndefined()
  })
})

describe('a batch run that fails after its batch is recorded', () => {
  test('a claim of the batch process that fails leaves one record', () => {
    const checkout = join(scratch, 'checkout')
    git(scratch, 'init', checkout)
    git(checkout, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    const script = join(scratch, 'unclaimed.ts')
    writeFileSync(
      script,
      `import { rmSync, writeFileSync } from 'node:fs'
import { runBatch } from ${JSON.stringify(join(import.meta.dir, 'batch-run'))}
const records = []
let failed = false
try {
  await runBatch({ tranche: 'published-plan', agent: 'codex' }, {
    startBatch: async (_input, deps) => {
      // A runtime folder that is now a file: the batch is recorded, and its process cannot be claimed.
      rmSync(deps.runtimeDir, { recursive: true, force: true })
      writeFileSync(deps.runtimeDir, '')
      return { id: 'batch' }
    },
    recordStart: (subject, refusal) => records.push([subject, refusal])
  })
} catch { failed = true }
console.log(JSON.stringify({ failed, records }))
process.exit(0)
`
    )
    const env: NodeJS.ProcessEnv = { ...process.env, VINAYA_RUNTIME_DIR: join(scratch, 'unclaimed-runtime') }
    delete env.VINAYA_REPO
    const out = execFileSync(process.execPath, [script], { cwd: checkout, env, encoding: 'utf8', timeout: 30_000 })
    expect(JSON.parse(out.trim().split('\n').pop() as string)).toEqual({
      failed: true,
      records: [[{ batch: 'published-plan' }, 'other']]
    })
  }, 60_000)
})

describe('the batch over every plan and what it merges', () => {
  const HEAD = 'a'.repeat(40)

  function planTask(issue: number, plan = 'a-plan'): PlanTask {
    return {
      id: String(issue),
      issue,
      dependsOn: [],
      conflictsWith: [],
      plan: { tranche: plan, number: String(issue), unfinishedBatch: false }
    }
  }

  function mergeStep(factoryMode: boolean, writes: number[]): MergeStepDeps {
    return {
      readFactoryMode: () => factoryMode,
      readRequiredCheck: () => null,
      readBranchRequiredChecks: () => ({ names: [] }),
      readPrincipals: () => [],
      readReading: (pr: number) =>
        ({
          number: pr,
          branch: `task/a-plan/${pr}`,
          author: 'someone',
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
                stepCount: 5,
                checkSuiteId: 100,
                startedAt: '2026-01-01T00:00:00Z'
              }
            ],
            statuses: []
          },
          workflowRuns: [],
          unconsumedSendBack: false,
          rulingAfterPublication: false
        }) as MergeReading,
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: (pr: number) => void writes.push(pr)
    } as unknown as MergeStepDeps
  }

  /** The batch over every plan over tasks whose runs all published, each pull request numbered as its task. */
  function published(
    tasks: PlanTask[],
    factoryMode = true,
    over: { step?: MergeStepDeps; log?: (line: string) => void; stop?: AbortController } = {}
  ) {
    const record = recordBatch(runtimeDir, repo, { tranche: EVERY_PLAN_BATCH, agent: 'claude', capacity: 3 }, [])
    const asked: string[] = []
    const writes: number[] = []
    const step = over.step ?? mergeStep(factoryMode, writes)
    const controller = createBatchController(record, {
      runtimeDir,
      repo,
      readForge: async (_, read) =>
        new Map<string, ForgeTaskReading>(
          read.map((task) => [task.id, { pullRequest: 'open', openPullRequest: task.issue, remoteBranch: true }])
        ),
      readOutsideMerged: async () => false,
      readRun: () => ({ recorded: true, driverLive: false, publishedRound: 1, pause: null }),
      launchedProcessAlive: () => false,
      engineRunInFlight: () => false,
      startHandler: async () => {
        throw new Error('no task starts in this test')
      },
      merge: (task, pullRequest) => {
        asked.push(task.id)
        return stepMerge(step, (task as PlanTask).plan?.tranche ?? '', { id: task.id }, pullRequest)
      },
      everyPlan: { plans: { read: async () => tasks, setAside: () => false }, otherLoops: (read) => [...read] },
      sleep: async () => over.stop?.abort(),
      ...(over.log ? { log: over.log } : {})
    })
    return { controller, asked, writes, record }
  }

  /** The claim this batch writes before it asks for a start; `marked` when the start tool answered it started. */
  function claim(batch: { id: string; tranche: string }, task: PlanTask, marked: boolean): void {
    recordDispatchClaim(runtimeDir, repo, batch, task)
    if (marked) markDispatchStarted(runtimeDir, { batch: EVERY_PLAN_BATCH, repo }, task.id)
  }

  test('every plan: a published run the batch did not start is not merged by it', async () => {
    const world = published([planTask(1), planTask(2), planTask(3)])
    // Task 1 was started by hand; 2's start was refused or answered as already claimed; 3 was started by the batch.
    claim(world.record, planTask(2), false)
    claim(world.record, planTask(3), true)
    await world.controller.tick()
    expect(world.asked).toEqual(['3'])
    expect(world.writes).toEqual([3])
  })

  test("the batch's log line names the personal file that holds a merge", async () => {
    const folder = join(scratch, 'personal')
    git(scratch, 'init', folder)
    writeFileSync(join(folder, 'vinaya.config.local.json'), '{"factoryMode":false}')
    const writes: number[] = []
    const lines: string[] = []
    const stop = new AbortController()
    const step: MergeStepDeps = {
      ...mergeStep(true, writes),
      ...(({ readFactoryMode, readPersonalHold }) => ({ readFactoryMode, readPersonalHold }))(
        defaultMergeStepDeps(repo, () => Buffer.from('{"factoryMode":true}').toString('base64'), folder)
      )
    }
    const world = published([planTask(3)], true, { step, log: (line) => lines.push(line), stop })
    claim(world.record, planTask(3), true)
    await world.controller.run(stop.signal)
    const line = lines.join('\n')
    expect(line).toContain('merge 3: ready to merge: the personal file ')
    expect(line).toContain('vinaya.config.local.json holds it')
    expect(writes).toEqual([])
  })

  test('every plan: with factory mode off nothing is merged', async () => {
    const world = published([planTask(3)], false)
    claim(world.record, planTask(3), true)
    const { merges } = await world.controller.tick()
    expect(merges.map(({ outcome }) => outcome.kind)).toEqual(['ready_to_merge'])
    expect(world.writes).toEqual([])
  })

  test('every plan: a task of a plan with an unfinished batch is not merged here, whatever this batch claimed', async () => {
    recordBatch(runtimeDir, repo, { tranche: 'a-plan', agent: 'claude', capacity: 1 }, [
      { id: '3', issue: 3, dependsOn: [], conflictsWith: [] }
    ])
    const world = published([planTask(3)])
    claim(world.record, planTask(3), true)
    await world.controller.tick()
    expect(world.asked).toEqual([])
    expect(world.writes).toEqual([])
  })

  function started(): Record<string, { error?: string; handle?: unknown; argv?: string[] }> {
    const checkout = join(scratch, 'checkout')
    git(scratch, 'init', checkout)
    git(checkout, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    const script = join(scratch, 'second.ts')
    // A stand-in `ps` that answers for every pid, so the recorded batch process reads as live on any host.
    const bin = join(scratch, 'bin')
    execFileSync('mkdir', ['-p', bin])
    writeFileSync(
      join(bin, 'ps'),
      '#!/bin/sh\ncase "$4" in ppid=) echo 1;; lstart=) echo "Mon Dec 21 10:00:00 2026";; comm=) echo bun;; esac\n',
      { mode: 0o755 }
    )
    const from = (name: string) => JSON.stringify(join(import.meta.dir, name))
    writeFileSync(
      script,
      `import { claimBatchProcess } from ${from('batch-background')}
import { getProcessSnapshot } from ${from('../dispatch/dispatch')}
import { recordBatch } from ${from('batch-record')}
import { runBatch } from ${from('batch-run')}
const repo = { owner: 'acme', repo: 'widgets' }
const runtimeDir = process.env.VINAYA_RUNTIME_DIR
const out = {}
async function start(name, input) {
  const answer = {}
  try {
    await runBatch(input, {
      recordStart: () => {},
      onBackground: (handle) => { answer.handle = handle },
      startBatchInBackground: async (_dir, _scope, argv) => { answer.argv = argv; return {} }
    })
  } catch (error) { answer.error = error.message }
  out[name] = answer
}
await start('first', { tranche: 'all-plans', agent: 'claude', everyPlan: true, background: true })
const batch = recordBatch(runtimeDir, repo, { tranche: 'all-plans', agent: 'claude', capacity: 3 }, [])
claimBatchProcess(runtimeDir, { batch: 'all-plans', repo }, batch.id, '/logs/all.log', { pid: 4242, ppid: 1, snapshot: getProcessSnapshot })
const all = { tranche: 'all-plans', agent: 'claude', everyPlan: true, capacity: 3 }
await start('second', all)
await start('secondBackground', { ...all, background: true })
await start('plan', { tranche: 'published-plan', agent: 'codex' })
await start('planBackground', { tranche: 'published-plan', agent: 'codex', background: true })
await start('reserved', { tranche: 'all-plans', agent: 'codex' })
recordBatch(runtimeDir, repo, { tranche: 'own-plan', agent: 'codex', capacity: 3 }, [
  { id: '1', issue: 101, dependsOn: [], conflictsWith: [] }
])
await start('ownPlan', { tranche: 'own-plan', agent: 'codex', background: true })
console.log(JSON.stringify(out))
process.exit(0)
`
    )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      VINAYA_RUNTIME_DIR: join(scratch, 'second-runtime')
    }
    delete env.VINAYA_REPO
    const out = execFileSync(process.execPath, [script], { cwd: checkout, env, encoding: 'utf8', timeout: 30_000 })
    return JSON.parse(out.trim().split('\n').pop() as string)
  }

  test('every plan: a second batch is refused or answers with the running one, and so does a plan batch', () => {
    const out = started()
    // With none running, the background start runs the same command, never the reserved name as a plan.
    expect(out.first?.argv).toContain('--all')
    expect(out.first?.argv).not.toContain(EVERY_PLAN_BATCH)
    expect(out.second?.error).toContain('already')
    expect(out.secondBackground?.handle).toMatchObject({ started: false, logFile: '/logs/all.log' })
    expect(out.plan?.error).toContain('The batch over every plan already runs')
    expect(out.planBackground?.handle).toMatchObject({ logFile: '/logs/all.log', everyPlan: { agent: 'claude' } })
    expect(out.planBackground?.argv).toBeUndefined()
    expect(out.reserved?.error).toContain('is reserved for the batch over every plan')
    // A plan with an unfinished batch of its own is left to that batch.
    expect(out.ownPlan?.argv).toContain('own-plan')
    expect(out.ownPlan?.error).toBeUndefined()
  }, 60_000)
})

describe('a recorded batch with an edge that names no Issue', () => {
  const rationale = (dependsOn: string) =>
    [
      '**Boundary** — source files',
      '**Sizing** — small change',
      '**Project(s) + blast radius** — this project',
      `**Dependency rationale** — \`Depends-on: ${dependsOn}\` \`Conflicts-with: —\``,
      '**Traps to avoid** — check the shared interface',
      '**Suggested agent-class** — standard',
      '**Stop-and-escalate** — if the interface moved',
      '**Docs to keep coherent** — command reference'
    ].join('\n\n')

  /** A plan of two Issues and a `gh` that answers the batch's own requests; number 1 is no Issue. */
  function world() {
    const edge = { second: '#1' }
    const seen = { reads: 0, lines: [] as string[], started: [] as string[] }
    const gh = async (args: string[]) => {
      seen.reads++
      const query = args.find((arg) => arg.startsWith('query=')) ?? ''
      const repository: Record<string, unknown> = {}
      for (const [, field = ''] of query.matchAll(/(p\d+): pullRequests/g)) repository[field] = { nodes: [] }
      const missing: string[] = []
      for (const [, field = '', number] of query.matchAll(/(i\d+): issue\(number: (\d+)\)/g)) {
        const known = number === '101' || number === '102'
        repository[field] = known ? { state: 'OPEN', title: 'Planned work', labels: { nodes: [] } } : null
        if (!known) missing.push(`gh: Could not resolve to an Issue with the number of ${number}.`)
      }
      const stdout = JSON.stringify({ data: { repository } })
      if (missing.length === 0) return stdout
      throw Object.assign(new Error(`Command failed: gh api graphql\n${missing.join('\n')}`), { stdout })
    }
    const source = {
      async getTrancheSnapshot(slug: string) {
        const issues = [rationale('—'), rationale(edge.second)].map((body, i) => ({
          number: 101 + i,
          title: `[published-plan] ${i + 1} — Planned work`,
          body,
          state: 'OPEN' as const,
          labels: [],
          milestone: null
        }))
        return { ...checkedTrancheSnapshot(slug, issues), milestoneTranchesByIssue: new Map() }
      }
    }
    const start = () =>
      startBatch(
        { tranche: 'published-plan', agent: 'codex', model: 'a-model', capacity: 2 },
        { source, runtimeDir, repo, maxCapacity: 2, readIssues: (numbers) => readIssueTitles(numbers, gh, repo) }
      )
    const record = () =>
      recordBatch(runtimeDir, repo, { tranche: 'published-plan', agent: 'codex', model: 'a-model', capacity: 2 }, [
        { id: '1', issue: 101, dependsOn: [], conflictsWith: [] },
        { id: '2', issue: 102, dependsOn: ['#1'], conflictsWith: [] }
      ])
    const run = (batch: ReturnType<typeof record>) => {
      const stop = new AbortController()
      let sleeps = 0
      const controller = createBatchController(batch, {
        runtimeDir,
        repo,
        // Number 1 is no task, so the tracker holds none for it.
        ...createForgeReaders(repo, { gh, listBranches: () => '' }, async () => createMemoryTracker()),
        readRun: () => ({ recorded: false, driverLive: false, publishedRound: null, pause: null }),
        launchedProcessAlive: () => false,
        engineRunInFlight: () => false,
        startHandler: async (input) => {
          const started = input as { tranche: string; id: string }
          seen.started.push(started.id)
          stop.abort()
          return {
            ok: true,
            result: {
              requestId: started.id,
              run: started,
              started: true,
              startedAt: batch.createdAt,
              mode: 'attended'
            }
          }
        },
        sleep: async () => {
          if (++sleeps > 20) stop.abort()
        },
        intervalMs: 10,
        log: (line) => seen.lines.push(line)
      })
      return runBatchProcess(controller, stop.signal)
    }
    return { edge, seen, start, record, run }
  }

  const finding = 'task 2 (Issue #102): Depends-on names #1, which is no Issue.'

  test('the start ends with the finding after a counted number of reads', async () => {
    const w = world()
    w.record()
    await expect(w.start()).rejects.toThrow(finding)
    // The record's numbers, then the Issue's edges again.
    expect(w.seen.reads).toBe(2)
  })

  test('a running batch ends with the finding and a failing exit code after one read', async () => {
    const w = world()
    expect(await w.run(w.record())).toBe(1)
    expect(w.seen.lines).toEqual([expect.stringContaining(finding)])
    expect(w.seen.reads).toBe(1)
    expect(w.seen.started).toEqual([])
  })

  test('after the Issue is corrected the same start takes the edge, keeps the record and starts the first task', async () => {
    const w = world()
    const first = w.record()
    await expect(w.start()).rejects.toThrow(finding)
    w.edge.second = '1'
    const corrected = await w.start()
    expect(corrected).toEqual({
      ...first,
      tasks: [
        { id: '1', issue: 101, dependsOn: [], conflictsWith: [] },
        { id: '2', issue: 102, dependsOn: ['#101'], conflictsWith: [] }
      ]
    })
    // The record on disk holds the corrected edge: the next start reads it and asks for nothing.
    const reads = w.seen.reads
    expect(await w.start()).toEqual(corrected)
    expect(w.seen.reads).toBe(reads)
    await w.run(corrected)
    expect(w.seen.started).toEqual(['1'])
  })
})

describe('a batch run: the personal ceiling', () => {
  const RUN = JSON.stringify(join(import.meta.dir, 'batch-run'))
  const START = JSON.stringify(join(import.meta.dir, 'batch-start'))
  const RECORD = JSON.stringify(join(import.meta.dir, 'batch-record'))
  const team = { batch: { maxCapacity: 3 } }

  /** The real loading and the real start of a batch; says what came of it without reading any plan. */
  function started(checkout: ReturnType<typeof personalCheckout>, capacity: number) {
    return lastJson(
      checkout.run(`import { runBatch } from ${RUN}
import { startBatch } from ${START}
let outcome = 'not started'
try {
  await runBatch({ tranche: 'published-plan', agent: 'codex', capacity: ${capacity} }, {
    startBatch: async (input, deps) => {
      const source = { snapshot: async () => { throw new Error('the capacity was accepted') } }
      const record = await startBatch(input, { ...deps, source })
      outcome = 'goes on with ' + record.capacity
      throw new Error(outcome)
    },
    recordStart: () => {}
  })
} catch (error) {
  console.log(JSON.stringify(String(error.message)))
}
process.exit(0)
`)
    ) as string
  }

  test('a ceiling above the team’s accepts more, and one below it accepts less', () => {
    const checkout = personalCheckout({ team, personal: { batch: { maxCapacity: 6 } } })
    try {
      expect(started(checkout, 5)).not.toContain('exceeds the configured maximum')
      checkout.write({ batch: { maxCapacity: 2 } })
      expect(started(checkout, 3)).toContain('batch.maxCapacity = 2')
    } finally {
      checkout.cleanup()
    }
  }, 60_000)

  test('a batch created before the file changed goes on with its recorded capacity', () => {
    const checkout = personalCheckout({ team, personal: { batch: { maxCapacity: 2 } } })
    try {
      const made = checkout.run(`import { recordBatch } from ${RECORD}
recordBatch(${JSON.stringify(checkout.runtimeDir)}, { owner: 'acme', repo: 'widgets' }, { tranche: 'published-plan', agent: 'codex', capacity: 5 }, [])
`)
      expect(made.status).toBe(0)
      expect(started(checkout, 5)).toBe('goes on with 5')
      checkout.write({ batch: { maxCapacity: 0 } })
      expect(started(checkout, 5)).toBe('goes on with 5')
    } finally {
      checkout.cleanup()
    }
  }, 60_000)

  test('a ceiling that is not valid ends the start, naming the file and the setting', () => {
    const checkout = personalCheckout({ team, personal: { batch: { maxCapacity: 0 } } })
    try {
      const outcome = started(checkout, 1)
      expect(outcome).toContain(checkout.file)
      expect(outcome).toContain('batch.maxCapacity is not valid')
    } finally {
      checkout.cleanup()
    }
  }, 60_000)
})
