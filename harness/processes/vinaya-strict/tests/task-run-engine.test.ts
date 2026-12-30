import { describe, expect, it } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { programFile } from '../tools/programs.js'
import {
  engineStartRefusalForStart,
  flowForFlags,
  parseFlags,
  runnerForFlags
} from '../../../../apps/cli/src/commands/task-run.js'
import { resolveTaskRunner, VinayaConfigSchema } from '../integration/config/compose.js'
import { runTask, widenSurfaceContinuationFor, type RunTaskDeps } from '../loops/dev-review/run-control/task-run.js'
import { readEscalationPacket } from '../loops/dev-review/run-control/read.js'
import { readPauseState, writePauseState, type PauseState } from '../loops/dev-review/driver/pause-resume.js'
import {
  recordTaskRunner,
  defaultEngineRunnerDeps,
  engineContinuationArgv,
  engineRunnerScriptPath,
  engineStartRefusal,
  findBunOnPath,
  runTaskEngine
} from '../loops/dev-review/run-control/task-run-engine.js'
import {
  bunTooOldSentence,
  MINIMUM_BUN_VERSION,
  TESTED_BUN_VERSION
} from '../loops/dev-review/run-control/bun-needed.js'
import { spawnBudgetedAsync, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture.js'

/** A Bun the stand-in lookup finds, so no test depends on a real Bun on the PATH. */
const BUN = '/usr/local/bin/bun'

function fixture(overrides: Partial<RunTaskDeps> = {}): RunTaskDeps {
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
    resolveModelForDispatch: () => 'resolved-model',
    assignIssue: () => {},
    runnerConfig: () => ({}),
    engine: { scriptPath: () => '/runner.ts', exists: () => true, findBun: () => BUN, spawn: async () => 0 },
    ...overrides
  }
}

/** An Engine stand-in that counts its starts. */
function countingEngine(starts: { count: number }): NonNullable<RunTaskDeps['engine']> {
  return {
    scriptPath: () => '/runner.ts',
    exists: () => true,
    findBun: () => BUN,
    spawn: async () => {
      starts.count++
      return 0
    }
  }
}

describe('task runner selection', () => {
  it('defaults to the Engine and accepts its two names', () => {
    expect(resolveTaskRunner(undefined, VinayaConfigSchema.parse({}))).toBe('vinaya-engine')
    for (const runner of ['atta-engine', 'vinaya-engine'] as const) {
      expect(resolveTaskRunner(undefined, VinayaConfigSchema.parse({ runner }))).toBe('vinaya-engine')
    }
  })

  it('refuses the removed runner at the config boundary and as a flag, saying how to run on the Engine', () => {
    const result = VinayaConfigSchema.safeParse({ runner: 'standalone' })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['runner'])
      expect(result.error.issues[0]?.message).toContain('standalone runner was removed')
    }
    expect(() => resolveTaskRunner('standalone', null)).toThrow(
      'the standalone runner was removed; delete the `runner` setting or the `--runner` flag and the task runs on the Engine'
    )
  })

  it('refuses an unknown runner at the config boundary, naming the key', () => {
    const result = VinayaConfigSchema.safeParse({ runner: 'other' })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(['runner'])
    expect(() => resolveTaskRunner('other', null)).toThrow('runner')
  })

  it('refuses an invalid configured runner through the real command, even with an override', async () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-config-'))
    try {
      writeFileSync(join(root, 'vinaya.config.json'), JSON.stringify({ runner: 'other', logs: false }))
      for (const extra of [[], ['--runner', 'vinaya-engine']]) {
        const result = await spawnBudgetedAsync(
          [
            process.execPath,
            join(import.meta.dir, '../../../../apps/cli/src/index.ts'),
            'task',
            'run',
            '--issue',
            '42',
            '--agent',
            'codex',
            ...extra
          ],
          { cwd: root, env: { ...stripVinayaEnv(), HOME: root } }
        )
        expect(result.status).toBe(2)
        expect(result.stderr).toContain('runner')
        expect(result.stderr).not.toContain('falling back')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses invalid config before direct runTask preparation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-config-'))
    const cwd = process.cwd()
    let preparations = 0
    try {
      writeFileSync(join(root, 'vinaya.config.json'), JSON.stringify({ runner: 'other', logs: false }))
      process.chdir(root)
      await expect(
        runTask(
          { issue: 42, agent: 'codex' },
          fixture({
            runnerConfig: undefined,
            prepareIssueTask: async () => {
              preparations++
              throw new Error('unexpected preparation')
            }
          })
        )
      ).rejects.toThrow('runner')
      expect(preparations).toBe(0)
    } finally {
      process.chdir(cwd)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('parses a one-run flag override and refuses a missing flag value', () => {
    const parsed = parseFlags(['--runner', 'vinaya-engine'])
    expect(parsed.unknown).toEqual([])
    expect(runnerForFlags(parsed)).toBe('vinaya-engine')
    expect(runnerForFlags(parseFlags(['--runner', 'atta-engine']))).toBe('vinaya-engine')
    expect(() => runnerForFlags(parseFlags(['--runner', 'standalone']))).toThrow('standalone runner was removed')
    expect(() => runnerForFlags(parseFlags(['--runner']))).toThrow('--runner')
    expect(() => runnerForFlags(parseFlags(['--runner', 'invalid']))).toThrow('runner')
  })

  it('starts the script with the resolved issue, agent and model and inherits output', async () => {
    const calls: unknown[] = []
    const result = await runTask(
      { tranche: 'sample', n: 2, agent: 'codex', runner: 'vinaya-engine' },
      fixture({
        developerBranchFor: (task) => {
          expect(task).toBe(42)
          return 'task/sample/2'
        },
        engine: {
          scriptPath: () => '/workspace/harness/processes/vinaya-strict/bin/run-engine.ts',
          exists: () => true,
          spawn: async (argv, options) => {
            calls.push({ argv, options })
            return 17
          },
          findBun: () => BUN
        }
      })
    )
    expect(calls).toEqual([
      {
        argv: [
          'bun',
          '/workspace/harness/processes/vinaya-strict/bin/run-engine.ts',
          '--task',
          '42',
          '--agent',
          'codex',
          '--model',
          'resolved-model',
          '--effort',
          'medium'
        ],
        options: { stdio: 'inherit' }
      }
    ])
    expect(result).toMatchObject({ exitCode: 17, task: 42, branch: 'task/sample/2' })
  })

  it("starts the Engine runner at the program table's file for its row: the source file in a checkout", () => {
    expect(engineRunnerScriptPath()).toBe(programFile('run-engine'))
    expect(engineRunnerScriptPath()).toBe(join(import.meta.dir, '..', 'bin', 'run-engine.ts'))
    expect(defaultEngineRunnerDeps.scriptPath()).toBe(engineRunnerScriptPath())
    const continuation = engineContinuationArgv({ issue: 9, pr: null, agent: 'claude' })
    expect(continuation[0]).toBe(programFile('run-engine'))
  })

  it('in an installed package the runner path is the built program the package carries', () => {
    const pkg = mkdtempSync(join(tmpdir(), 'runner-install-'))
    try {
      writeFileSync(join(pkg, 'package.json'), '{}')
      mkdirSync(join(pkg, 'dist', 'programs'), { recursive: true })
      writeFileSync(join(pkg, 'dist', 'programs', 'run-engine.js'), '')
      expect(programFile('run-engine', pkg, false)).toBe(join(pkg, 'dist', 'programs', 'run-engine.js'))
    } finally {
      rmSync(pkg, { recursive: true, force: true })
    }
  })

  it('passes the chosen flow to the Engine script as --flow', async () => {
    const calls: string[][] = []
    await runTask(
      { issue: 42, agent: 'claude', runner: 'vinaya-engine', flow: 'v2' },
      fixture({
        engine: {
          scriptPath: () => '/s/run-engine.ts',
          exists: () => true,
          spawn: async (argv) => {
            calls.push(argv)
            return 0
          },
          findBun: () => BUN
        }
      })
    )
    expect(calls[0]?.slice(-2)).toEqual(['--flow', 'v2'])
  })

  it('starts the Engine with the effort --effort names, else medium', async () => {
    const run = async (effort?: 'xhigh') => {
      const calls: string[][] = []
      await runTask(
        { issue: 42, agent: 'claude', runner: 'vinaya-engine', ...(effort ? { effort } : {}) },
        fixture({
          engine: {
            scriptPath: () => '/s/run-engine.ts',
            exists: () => true,
            spawn: async (argv) => {
              calls.push(argv)
              return 0
            },
            findBun: () => BUN
          }
        })
      )
      return calls[0] as string[]
    }
    const named = await run('xhigh')
    expect(named.slice(named.indexOf('--effort'), named.indexOf('--effort') + 2)).toEqual(['--effort', 'xhigh'])
    const unnamed = await run()
    expect(unnamed.slice(unnamed.indexOf('--effort'), unnamed.indexOf('--effort') + 2)).toEqual(['--effort', 'medium'])
  })

  it('carries a held effort onto the continuation of a halted Engine run', () => {
    const continuation = engineContinuationArgv({ issue: 9, pr: 70, agent: 'codex', effort: 'high' })
    expect(continuation.slice(-2)).toEqual(['--effort', 'high'])
    expect(engineContinuationArgv({ issue: 9, pr: null, agent: 'codex' })).not.toContain('--effort')
  })

  it('--flow parses and refuses an empty key', () => {
    expect(flowForFlags(parseFlags(['--flow', 'v2']))).toBe('v2')
    expect(flowForFlags(parseFlags([]))).toBeUndefined()
    expect(flowForFlags(parseFlags(['--flow', 'v1']))).toBe('v1')
    expect(() => flowForFlags(parseFlags(['--flow']))).toThrow('--flow requires a flow key')
  })

  it('selects Engine from config and omits an unresolved model', async () => {
    const calls: string[][] = []
    await runTask(
      { issue: 42, agent: 'claude' },
      fixture({
        runnerConfig: () => ({ runner: 'vinaya-engine' }),
        resolveModelForDispatch: () => undefined,
        engine: {
          scriptPath: () => '/runner.ts',
          exists: () => true,
          spawn: async (argv) => {
            calls.push(argv)
            return 0
          },
          findBun: () => BUN
        }
      })
    )
    expect(calls).toEqual([['bun', '/runner.ts', '--task', '42', '--agent', 'claude', '--effort', 'medium']])
  })

  it('runs a repository that names no runner, started with no --runner, on the Engine', async () => {
    const calls: string[][] = []
    const recorded: string[] = []
    await runTask(
      { issue: 42, agent: 'claude' },
      fixture({
        runnerConfig: () => null,
        recordRunner: (_issue, runner) => void recorded.push(runner),
        engine: {
          scriptPath: () => '/runner.ts',
          exists: () => true,
          spawn: async (argv) => {
            calls.push(argv)
            return 0
          },
          findBun: () => BUN
        }
      })
    )
    expect(calls).toHaveLength(1)
    expect(recorded).toEqual(['vinaya-engine'])
  })

  it('refuses `--runner standalone` over a configured Engine before preparing or assigning anything', async () => {
    const calls: string[] = []
    await expect(
      runTask(
        { issue: 42, agent: 'claude', runner: 'standalone' },
        fixture({
          runnerConfig: () => ({ runner: 'vinaya-engine' }),
          prepareIssueTask: async () => {
            calls.push('prepare')
            return { issue: 42 } as Awaited<ReturnType<RunTaskDeps['prepareIssueTask']>>
          },
          assignIssue: () => void calls.push('assign'),
          recordRunner: () => void calls.push('record'),
          engine: {
            exists: () => {
              throw new Error('unexpected Engine lookup')
            }
          }
        })
      )
    ).rejects.toThrow('standalone runner was removed')
    expect(calls).toEqual([])
  })

  it('propagates a spawn failure without silently switching runners', async () => {
    await expect(
      runTaskEngine(
        { task: 42, agent: 'claude' },
        {
          spawn: async () => {
            throw new Error('spawn refused')
          }
        }
      )
    ).rejects.toThrow('spawn refused')
  })
})

describe('whether the Engine runner can start', () => {
  const present = () => true
  const absent = () => false
  const bun = () => BUN
  const noBun = () => null

  it('answers nothing when the runner file and Bun are both there, and the cause and what to install when either is not', () => {
    expect(engineStartRefusal('/runner.ts', present, bun)).toBeNull()
    const noFile = engineStartRefusal('/runner.ts', absent, bun)
    expect(noFile).toBe(
      'the Engine runner cannot start: its program /runner.ts is absent. Nothing was started; reinstall the @attalabs/vinaya package so its Engine program is there, or in a checkout of this repository restore that file.'
    )
    const bunMissing = engineStartRefusal('/runner.ts', present, noBun)
    expect(bunMissing).toBe(
      `the Engine runner cannot start: \`vinaya task run\` needs Bun, and Bun is not on the PATH, so nothing was started: install Bun (Vinaya is tested with version ${TESTED_BUN_VERSION}) from https://bun.sh and put it on the PATH.`
    )
    for (const text of [noFile, bunMissing]) {
      expect(text).not.toMatch(/fall(s|ing)? back/)
      expect(text).not.toContain('--runner')
      expect(text).not.toContain('standalone')
    }
  })

  it('names a Bun older than the minimum, with its path, its version and how to update', () => {
    const refusal = engineStartRefusal('/runner.ts', present, bun, () => '1.3.11')
    expect(refusal).toBe(`the Engine runner cannot start: ${bunTooOldSentence('task run', BUN, '1.3.11')}`)
    for (const part of [BUN, '1.3.11', MINIMUM_BUN_VERSION, 'bun upgrade']) expect(refusal).toContain(part)
  })

  /** A real executable named `bun` that runs `script`, read the way the Engine reads it. */
  const refusalOf = (script: string): string | null => {
    const dir = mkdtempSync(join(tmpdir(), 'bun-version-'))
    try {
      const path = join(dir, 'bun')
      writeFileSync(path, `#!/bin/sh\n${script}\n`)
      chmodSync(path, 0o755)
      return engineStartRefusal('/runner.ts', present, () => path)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('accepts the minimum and later, and a bun whose version cannot be read', () => {
    for (const version of [MINIMUM_BUN_VERSION, '1.4.0', '1.4.4', '1.10.0', '1.5.0-canary.1', '2.0.0']) {
      expect({ version, refusal: refusalOf(`echo ${version}`) }).toEqual({ version, refusal: null })
    }
    for (const script of ['exit 0', 'echo 1.2.0; exit 1', 'echo some-build', 'echo 1.3']) {
      expect({ script, refusal: refusalOf(script) }).toEqual({ script, refusal: null })
    }
  })

  it('refuses the versions below the minimum', () => {
    for (const version of ['1.3.14', '1.2.14', '0.9.9', '1.3.0-canary.1']) {
      expect(refusalOf(`echo ${version}`)).toContain(`reports version ${version}`)
    }
  })

  it('asks again of a bun it refused, so an update is seen without a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bun-updated-'))
    try {
      const path = join(dir, 'bun')
      writeFileSync(path, '#!/bin/sh\necho 1.3.14\n')
      chmodSync(path, 0o755)
      expect(engineStartRefusal('/runner.ts', present, () => path)).not.toBeNull()
      writeFileSync(path, `#!/bin/sh\necho ${MINIMUM_BUN_VERSION}\n`)
      expect(engineStartRefusal('/runner.ts', present, () => path)).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('finds a plain bun executable on the PATH, and none where there is only a directory or a plain file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bun-lookup-'))
    try {
      const empty = join(dir, 'empty')
      const notExecutable = join(dir, 'plain')
      const withBun = join(dir, 'with-bun')
      mkdirSync(join(empty, 'bun'), { recursive: true })
      mkdirSync(notExecutable)
      writeFileSync(join(notExecutable, 'bun'), '')
      mkdirSync(withBun)
      writeFileSync(join(withBun, 'bun'), '')
      chmodSync(join(withBun, 'bun'), 0o755)
      expect(findBunOnPath([empty, notExecutable].join(delimiter))).toBeNull()
      expect(findBunOnPath([empty, notExecutable, withBun].join(delimiter))).toBe(join(withBun, 'bun'))
      expect(findBunOnPath('')).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('looks for bun.exe on Windows, where Bun is installed under that name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bun-lookup-windows-'))
    const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
    try {
      writeFileSync(join(dir, 'bun.exe'), '')
      chmodSync(join(dir, 'bun.exe'), 0o755)
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      expect(findBunOnPath(dir)).toBe(join(dir, 'bun.exe'))
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
      expect(findBunOnPath(dir)).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  for (const [cause, engine, expected] of [
    ['its program is absent', { exists: () => false, findBun: () => BUN }, 'its program /runner.ts is absent'],
    ['Bun is not on the PATH', { exists: () => true, findBun: () => null }, 'Bun is not on the PATH']
  ] as const) {
    it(`refuses a run when ${cause}: no Issue assigned, no runner recorded, nothing started`, async () => {
      const assigned: number[] = []
      const recorded: string[] = []
      let spawned = 0
      await expect(
        runTask(
          { issue: 42, agent: 'claude' },
          fixture({
            runnerConfig: () => null,
            assignIssue: (issue) => void assigned.push(issue),
            recordRunner: (_issue, runner) => void recorded.push(runner),
            engine: {
              scriptPath: () => '/runner.ts',
              ...engine,
              spawn: async () => {
                spawned++
                return 0
              }
            }
          })
        )
      ).rejects.toThrow(expected)
      expect(assigned).toEqual([])
      expect(recorded).toEqual([])
      expect(spawned).toBe(0)
    })
  }

  it('refuses a v2 start that cannot start the Engine with the same cause, offering no other runner', async () => {
    await expect(
      runTask(
        { issue: 42, agent: 'claude', runner: 'vinaya-engine', flow: 'v2' },
        fixture({
          engine: { scriptPath: () => '/runner.ts', exists: () => false, findBun: () => BUN, spawn: async () => 0 }
        })
      )
    ).rejects.toThrow('its program /runner.ts is absent')
  })

  it('the real command exits 3 with the refusal before preparing, also with --background, when Bun is not on the PATH', async () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-no-bun-'))
    try {
      writeFileSync(join(root, 'vinaya.config.json'), JSON.stringify({ logs: false }))
      for (const extra of [[], ['--background']]) {
        const result = await spawnBudgetedAsync(
          [
            process.execPath,
            join(import.meta.dir, '../../../../apps/cli/src/index.ts'),
            'task',
            'run',
            '--issue',
            '42',
            '--agent',
            'codex',
            ...extra
          ],
          { cwd: root, env: { ...stripVinayaEnv(), HOME: root, PATH: root } }
        )
        expect(result.status).toBe(3)
        expect(result.stderr).toContain(
          'the Engine runner cannot start: `vinaya task run` needs Bun, and Bun is not on the PATH'
        )
        expect(result.stderr).toContain('install Bun')
        expect(result.stderr).not.toContain('--runner standalone')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("task run's own check refuses an Engine that cannot start with the text runTask throws", () => {
    const missing = { script: '/runner.ts', exists: () => false, findBun: () => BUN }
    const noBunOnPath = { script: '/runner.ts', exists: () => true, findBun: () => null }
    const ready = { script: '/runner.ts', exists: () => true, findBun: () => BUN }
    expect(engineStartRefusalForStart(missing)).toContain('its program /runner.ts is absent')
    expect(engineStartRefusalForStart(noBunOnPath)).toContain('Bun is not on the PATH')
    expect(engineStartRefusalForStart(ready)).toBeNull()
    // The same text runTask throws, so both callers print one message.
    expect(engineStartRefusalForStart(missing)).toBe(
      engineStartRefusal(
        '/runner.ts',
        () => false,
        () => BUN
      )
    )
  })
})

describe('runTask fresh-start readiness', () => {
  const NOT_READY = {
    ready: false,
    output: [
      '$ bun check-dispatch-readiness.ts --issue 42',
      '{"schema":1,"check":"dispatch-readiness","severity":"error","message":"an ambiguous bare edge"}',
      'dispatch-readiness: NOT READY',
      'verify-dispatch: NOT READY',
      'all required controls are active'
    ].join('\n')
  }

  it('refuses a not-ready fresh start before the Issue is assigned or a runner recorded', async () => {
    const assigned: number[] = []
    const recorded: string[] = []
    const starts = { count: 0 }
    await expect(
      runTask(
        { issue: 42, agent: 'claude' },
        fixture({
          checkReadiness: () => NOT_READY,
          assignIssue: (issue) => void assigned.push(issue),
          recordRunner: (_issue, runner) => void recorded.push(runner),
          engine: countingEngine(starts)
        })
      )
    ).rejects.toThrow('an ambiguous bare edge')
    expect(assigned).toEqual([])
    expect(recorded).toEqual([])
    expect(starts.count).toBe(0)
  })

  it('does not check a run with an open pull request or a held pause', async () => {
    for (const facts of [
      { findOpenPrForBranch: () => ({ number: 7, branch: 'task/issue-42' }) },
      { hasPauseState: () => true }
    ]) {
      let checks = 0
      await runTask(
        { issue: 42, agent: 'claude' },
        fixture({
          ...facts,
          checkReadiness: () => {
            checks++
            return NOT_READY
          }
        })
      )
      expect(checks).toBe(0)
    }
  })

  it('starts when the only finding is an unmerged dependency, and when no readiness check is given', async () => {
    const starts = { count: 0 }
    const engine = countingEngine(starts)
    const finding =
      'dispatch-gate depends-on: task 10 depends on 9 (#9), whose PR is not merged yet — not dispatchable, it serializes behind it.'
    await runTask(
      { issue: 42, agent: 'claude' },
      fixture({
        engine,
        checkReadiness: () => ({
          ready: false,
          output: [
            JSON.stringify({ schema: 1, check: 'dispatch-readiness', severity: 'error', message: finding }),
            'dispatch-readiness: NOT READY',
            `  ✗ ${finding}`,
            'leftover-detection: clean',
            'verify-dispatch: NOT READY',
            'all required controls are active'
          ].join('\n')
        })
      })
    )
    await runTask({ issue: 42, agent: 'claude' }, fixture({ engine }))
    expect(starts.count).toBe(2)
  })
})

describe('a durable accepted Engine pause names one widen-surface continuation', () => {
  const PAUSE: PauseState = {
    task: 42,
    round: 2,
    head: 'headsha2',
    branch: 'task/t-v1/7',
    prNumber: null,
    reason: 'escalation',
    pausedAt: '2026-01-01T00:00:00.000Z',
    agent: 'codex',
    escalationId: '42-2-headsha2',
    acceptedResult: {
      status: 'needs_ruling',
      task: 42,
      round: 2,
      head: 'headsha2',
      generation: 1,
      escalationId: '42-2-headsha2',
      question: 'May the Surface widen to `harness/processes/vinaya-strict/integration`?',
      decisions: ['widen_surface'],
      summary: 'The command row lives there.'
    }
  }

  it('is the same command in the escalation packet before and after a restart, on the Engine runner', () => {
    const root = mkdtempSync(join(tmpdir(), 'engine-widen-'))
    try {
      writePauseState(root, PAUSE)
      recordTaskRunner(42, 'vinaya-engine', root)
      const expected =
        "vinaya task run t-v1 7 --runner vinaya-engine --widen-surface harness/processes/vinaya-strict/integration --reason '<why the Surface widens>' --agent codex"
      const before = readEscalationPacket(root, 42)
      expect(before?.permittedNextActions).toContain(
        `To widen the Surface the Developer asked for (Planner): ${expected}`
      )
      // A new process holds nothing in memory: the record on disk is the whole input.
      expect(widenSurfaceContinuationFor(root, readPauseState(root, 42) as PauseState)).toBe(expected)
      expect(readEscalationPacket(root, 42)?.permittedNextActions).toEqual(before?.permittedNextActions ?? [])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('names nothing once the record no longer matches its pause, or when no result was accepted', () => {
    const root = mkdtempSync(join(tmpdir(), 'engine-widen-'))
    try {
      writePauseState(root, { ...PAUSE, head: 'moved' })
      expect(widenSurfaceContinuationFor(root, readPauseState(root, 42) as PauseState)).toBeNull()
      const { acceptedResult: _result, ...bare } = PAUSE
      expect(widenSurfaceContinuationFor(root, bare)).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
