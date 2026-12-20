import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
import { recordBatch } from './batch-record'
import { defaultBatchSource } from './batch-run'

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
