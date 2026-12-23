import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CONFIG_REFERENCE } from '@harness/workflow/integration/config-reference.js'
import { loadConfigChecked, resolveTaskRunner, type VinayaConfig } from '@harness/workflow/integration/config/compose'
import { cancelPausedTask } from '../standalone/dev-review-loop/cancel'
import { taskFromPrBody } from '../standalone/dev-review-loop/developer-dispatch'
import { readDriverLock, readPauseState, writeDriverLock } from '../standalone/dev-review-loop/pause-resume'
import { runnerReadingFor } from './task-status'
import { runTask, type RunTaskDeps } from './task-run'
import { engineContinuationArgv, readTaskRunner, recordTaskRunner, taskRunnerRecordPath } from './task-run-engine'
import { createTaskCancelHandler } from './cancel'
import { resumeContinuation } from './resume'
import {
  makeWorld,
  runLoopInProcess,
  withWorldEnv,
  type RoleOutcome
} from '@harness/workflow/tests/standalone/lib/dev-review-loop-harness'

const REPO_ROOT = resolve(import.meta.dir, '../../../../../..')

const roots: string[] = []
const root = () => {
  const value = mkdtempSync(join(tmpdir(), 'runner-repo-default-'))
  roots.push(value)
  return value
}

afterEach(() => {
  for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true })
})

/** Loads the config `task run` would load from `cwd`, through the same checked loader. */
function configFrom(cwd: string): VinayaConfig | null {
  const previous = process.cwd()
  process.chdir(cwd)
  try {
    const loaded = loadConfigChecked()
    if (!loaded.ok) throw new Error(`${loaded.path}: ${loaded.error}`)
    return loaded.config
  } finally {
    process.chdir(previous)
  }
}

/** This repository's config with its `runner` key removed, written as a repository of its own. */
function configWithoutRunner(): VinayaConfig | null {
  const dir = root()
  const raw = JSON.parse(readFileSync(join(REPO_ROOT, 'vinaya.config.json'), 'utf8')) as Record<string, unknown>
  delete raw.runner
  writeFileSync(join(dir, 'vinaya.config.json'), `${JSON.stringify(raw, null, 2)}\n`)
  return configFrom(dir)
}

/** This repository's config with its `runner` key naming the removed runner, written as a repository of its own. */
function loadWithRemovedRunner(): ReturnType<typeof loadConfigChecked> {
  const dir = root()
  const raw = JSON.parse(readFileSync(join(REPO_ROOT, 'vinaya.config.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(join(dir, 'vinaya.config.json'), `${JSON.stringify({ ...raw, runner: 'standalone' }, null, 2)}\n`)
  const previous = process.cwd()
  process.chdir(dir)
  try {
    return loadConfigChecked()
  } finally {
    process.chdir(previous)
  }
}

function fixtureDeps(overrides: Partial<RunTaskDeps> = {}): RunTaskDeps {
  return {
    prepareTask: async () => ({ issue: 42 }) as Awaited<ReturnType<RunTaskDeps['prepareTask']>>,
    prepareIssueTask: async () => ({ issue: 42 }) as Awaited<ReturnType<RunTaskDeps['prepareIssueTask']>>,
    assembleAndRenderBrief: async () => {
      throw new Error('unexpected render')
    },
    assembleAndRenderBriefForIssue: async () => {
      throw new Error('unexpected render')
    },
    developerBranchFor: () => 'task/issue-42',
    findOpenPrForBranch: () => null,
    isDriverAlive: () => false,
    hasPauseState: () => false,
    resolveModelForDispatch: () => undefined,
    assignIssue: () => {},
    runnerConfig: () => ({}),
    ...overrides
  }
}

describe('the runner this repository configures', () => {
  it('resolves vinaya-engine from this repository, with no runner key and with no config', () => {
    const repo = configFrom(REPO_ROOT)
    expect(repo?.runner).toBe('vinaya-engine')
    expect(resolveTaskRunner(undefined, repo)).toBe('vinaya-engine')
    expect(resolveTaskRunner(undefined, configWithoutRunner())).toBe('vinaya-engine')
    expect(resolveTaskRunner(undefined, null)).toBe('vinaya-engine')
  })

  it('refuses the removed runner by flag and by setting, saying how to run on the Engine', () => {
    const repo = configFrom(REPO_ROOT)
    expect(() => resolveTaskRunner('standalone', repo)).toThrow('standalone runner was removed')
    const loaded = loadWithRemovedRunner()
    expect(loaded.ok).toBe(false)
    if (!loaded.ok) {
      expect(loaded.error).toContain('standalone runner was removed')
      expect(loaded.error).toContain('runs on the Engine')
    }
  })

  it('records vinaya-engine as the runner a run started in this repository used', async () => {
    const runtime = root()
    const repo = configFrom(REPO_ROOT)
    const result = await runTask(
      { issue: 42, agent: 'claude' },
      fixtureDeps({
        runnerConfig: () => repo,
        recordRunner: (issue, runner) => recordTaskRunner(issue, runner, runtime),
        engine: {
          scriptPath: () => '/runner.ts',
          exists: () => true,
          spawn: async () => 0,
          findBun: () => '/usr/local/bin/bun'
        }
      })
    )
    expect(result.exitCode).toBe(0)
    expect(readTaskRunner(42, runtime)).toBe('vinaya-engine')
  })

  it('refuses `--runner standalone` before the Issue is resolved, assigned or anything recorded', async () => {
    const runtime = root()
    const repo = configFrom(REPO_ROOT)
    const calls: string[] = []
    await expect(
      runTask(
        { issue: 42, agent: 'claude', runner: 'standalone' },
        fixtureDeps({
          runnerConfig: () => repo,
          prepareIssueTask: async () => {
            calls.push('prepare')
            return { issue: 42 } as Awaited<ReturnType<RunTaskDeps['prepareIssueTask']>>
          },
          assignIssue: () => {
            calls.push('assign')
          },
          recordRunner: (issue, runner) => recordTaskRunner(issue, runner, runtime),
          engine: {
            scriptPath: () => '/runner.ts',
            exists: () => true,
            spawn: async () => {
              throw new Error('--runner standalone must not start the Engine')
            },
            findBun: () => '/usr/local/bin/bun'
          }
        })
      )
    ).rejects.toThrow('standalone runner was removed')
    expect(calls).toEqual([])
    expect(Bun.file(taskRunnerRecordPath(42, runtime)).size).toBe(0)
  })
})

describe('a run recorded under the Engine runner name before the rename', () => {
  it('is read as an Engine run', () => {
    const runtime = root()
    recordTaskRunner(12, 'vinaya-engine', runtime)
    const path = taskRunnerRecordPath(12, runtime)
    const recorded = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, `${JSON.stringify({ ...recorded, runner: 'atta-engine' })}\n`)
    expect(readTaskRunner(12, runtime)).toBe('vinaya-engine')
  })

  it('reads a recorded runner that is not a string, or a record that cannot be read, as an Engine run', () => {
    const runtime = root()
    recordTaskRunner(13, 'vinaya-engine', runtime)
    const path = taskRunnerRecordPath(13, runtime)
    const recorded = JSON.parse(readFileSync(path, 'utf8'))
    for (const runner of [['standalone'], ['vinaya-engine'], 1, null]) {
      writeFileSync(path, `${JSON.stringify({ ...recorded, runner })}\n`)
      expect(readTaskRunner(13, runtime)).toBe('vinaya-engine')
    }
    writeFileSync(path, '{"schemaVersion": 1, "runner": ')
    expect(readTaskRunner(13, runtime)).toBe('vinaya-engine')
  })
})

describe('a run with no recorded runner', () => {
  it('routes status and resume to the Engine', () => {
    const runtime = root()
    expect(Bun.file(taskRunnerRecordPath(9, runtime)).size).toBe(0)
    expect(readTaskRunner(9, runtime)).toBe('vinaya-engine')
    expect(runnerReadingFor(9, runtime).runner).toBe('vinaya-engine')
    const target = { agent: 'claude' as const, issue: 9, branch: 'task/demo/1' }
    expect(resumeContinuation({ ...target, pr: 70 })).toEqual({
      command: 'bun',
      argv: engineContinuationArgv({ ...target, pr: 70 })
    })
    expect(resumeContinuation({ ...target, pr: null }).argv).toContain('--task')
  })

  it('routes cancel to the Engine: it waits, bounded, on the run behind a live driver lock', async () => {
    const escalate: RoleOutcome = {
      findings: '',
      report: 'ESCALATE: authority\nSUMMARY: needs a call nobody made.\n',
      objectives: null,
      sessionId: 'rev-session-1'
    }
    const world = makeWorld({ roleOutcomes: { 1: { reviewer: escalate } } })
    await runLoopInProcess(world)
    world.rulings = ['Cancel it.']
    world.rulingOrdinal = 1
    world.rulingAuthor = 'principal'
    expect(Bun.file(taskRunnerRecordPath(world.task, world.runtimeDir)).size).toBe(0)
    // A driver lock whose pid reads as alive: the Engine route waits for that run to end.
    const lock = readDriverLock(world.runtimeDir, world.task)
    writeDriverLock(world.runtimeDir, world.task, {
      ...(lock ?? { startedAt: new Date().toISOString(), host: hostname() }),
      pid: process.pid
    } as NonNullable<typeof lock>)
    const livenessReads: number[] = []
    const handler = createTaskCancelHandler({
      runtimeDir: () => world.runtimeDir,
      resolveIssueForRef: () => world.task,
      fetchRulings: () => [...world.rulings],
      fetchNewestRulingOrdinal: () => world.rulingOrdinal,
      fetchIssueRulings: () => [...world.rulings],
      fetchNewestIssueRulingOrdinal: () => world.rulingOrdinal,
      cancelPausedTask: (input) =>
        withWorldEnv(world, () =>
          cancelPausedTask(input, {
            fetchPrBody: () => world.prBody,
            taskFromPrBody,
            readPauseState,
            fetchRulings: () => [...world.rulings],
            fetchNewestRulingOrdinal: () => world.rulingOrdinal,
            fetchNewestRulingAuthor: () => world.rulingAuthor,
            runtimeDir: () => world.runtimeDir,
            resolveRepo: async () => null,
            terminateInFlightLaunchesOnShutdown: () => {},
            sleep: (ms) => new Promise((r) => setTimeout(r, ms > 0 ? 1 : 0))
          })
        ),
      hostname,
      record: () => {},
      runner: readTaskRunner,
      isPidAlive: (pid) => {
        livenessReads.push(pid)
        return true
      },
      engineStopTimeoutMs: 50
    })
    // A dispatched session's spool would take the cancel's Log line away from this world's folder.
    const spool = process.env.VINAYA_LOG_SPOOL_DIR
    delete process.env.VINAYA_LOG_SPOOL_DIR
    try {
      const result = await handler(
        { task: { issue: world.task }, reason: 'the Principal cancelled it' },
        { caller: { id: 'operator-1' } }
      )
      expect(result.ok).toBe(true)
    } finally {
      if (spool !== undefined) process.env.VINAYA_LOG_SPOOL_DIR = spool
    }
    expect(livenessReads.length).toBeGreaterThan(0)
  }, 60_000)
})

describe('the config reference runner entry', () => {
  it('states the Engine as the only runner, the Bun requirement and the refusals, and no fallback', () => {
    const entry = CONFIG_REFERENCE.find((field) => field.key === 'runner')
    const text = entry?.semantics.join('\n') ?? ''
    expect(text).toContain('the Engine is the only one')
    expect(text).toContain('Bun on the PATH')
    expect(text).toContain('`standalone` is refused')
    expect(text).toContain('A run with no recorded runner')
    expect(text).toContain('no other runner is offered')
    expect(text).not.toMatch(/fall(s|ing)? back/)
  })
})
