import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type BatchControllerDeps,
  type ForgeTaskReading,
  type PreparedHandover,
  createBatchController,
  runBatchProcess
} from './batch-controller'
import type { BatchRunReading } from './batch-eligibility'
import { claimBatchProcess, liveBatchRefusal, readLiveBatchProcess, releaseBatchProcess } from './batch-background'
import { recordBatch } from './batch-record'
import { defaultBatchSource, replacementCommand } from './batch-run'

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

    test('a start that ends early gives its error text', () => {
      const program = standIn('failing.ts', `console.error('plan does not validate: boom')\nprocess.exit(1)`)
      const result = run(starter('starter-failing.ts', program))
      expect(result.error).toContain('plan does not validate: boom')
    }, 60_000)
  })
})
