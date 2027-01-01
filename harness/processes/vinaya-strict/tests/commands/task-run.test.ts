import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'bun:test'
import { logQuiet } from '@harness/kernel/adapters/agents/agent-line.js'
import { appendRoleLine } from '@harness/kernel/log/client/loop-log.js'
import { quietLogWriter } from '../../../../../apps/cli/src/commands/task-status.js'
import {
  applyQuiet,
  attachedRunNotice,
  engineStartRefusalForStart,
  effortForFlags,
  parseFlags,
  parseWidenSurface,
  runnerForFlags,
  type TaskRunCommandDeps,
  taskRunCommand
} from '../../../../../apps/cli/src/commands/task-run.js'
import { spyOn } from 'bun:test'
import {
  markStartRecorded,
  recordStart,
  type StartRefusalKind,
  type StartSubject
} from '@harness/workflow/loops/dev-review/run-control/start-refusal.js'
import type { RunTaskDeps } from '@harness/workflow/loops/dev-review/run-control/task-run.js'
import { DispatchTaskError } from '@harness/workflow/tools/task-contract/dispatch-task.js'
import { recordedRunAgent, runTask } from '@harness/workflow/loops/dev-review/run-control/task-run.js'
import { writePauseState } from '@harness/workflow/loops/dev-review/driver/pause-resume.js'
import { lastJson, personalCheckout } from '../lib/personal-checkout.js'
import { spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture'
import { removeTrackerOnlyWorlds, trackerOnlyWorld } from '../tracker-only-world.js'

const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', 'apps', 'cli')
const INDEX = join(CLI_ROOT, 'src', 'index.ts')
const TASK_RUN_MODULE = JSON.stringify(join(CLI_ROOT, 'src', 'commands', 'task-run'))
const LOOP_DIR = join(CLI_ROOT, '..', '..', 'harness', 'processes', 'vinaya-strict', 'loops', 'dev-review')

type CliResult = { status: number; stdout: string; stderr: string }

/**
 * `cwd` defaults to this repo's own root (the historical behavior every
 * pre-existing test here relies on) — but that root now declares
 * `dispatch.agent` in its own `vinaya.config.json` (O10, task-run-v1 13,
 * `#508`), so a test asserting the NO-config `--agent` refusal must pass an
 * isolated `cwd` carrying no such file, same as `O10`'s own fallback test
 * below passes one that deliberately does.
 */
/**
 * Issue #660, O3 round 3 — `task run` reaches `task-run-background.ts`'s
 * `acquireOwnership`, the same driver-lock/control-store surface
 * `apps/cli/tests/lib/dispatch.test.ts`'s own `stripVinayaEnv` + budget
 * already guards: a leaked `VINAYA_RUNTIME_DIR` from a dispatched session's
 * own environment survives past this fixture's `HOME` override
 * (`resolveRuntimeDirUncached` checks it first), and an unbounded
 * `execFileSync` call hangs with zero diagnostic under lock contention.
 */
function stripVinayaEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  for (const key of Object.keys(out)) {
    if (key.startsWith('VINAYA_')) delete out[key]
  }
  // Left in place, a leaked GITHUB_ACTIONS makes a spawned child's own
  // log() resolve its destination to 'none' (log-sink.ts's
  // resolveLogDestinationFrom) instead of the folder/server a test expects
  // — the same leak #721 fixed for the in-process loop harness.
  delete out.GITHUB_ACTIONS
  return out
}

const SUBPROCESS_BUDGET_MS = 18_000

function runCli(args: string[], opts?: { cwd?: string; home?: string }): CliResult {
  try {
    const stdout = execFileSync('bun', [INDEX, ...args], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
      env: { ...stripVinayaEnv(process.env), ...(opts?.home ? { HOME: opts.home } : {}) },
      timeout: SUBPROCESS_BUDGET_MS,
      killSignal: 'SIGKILL'
    })
    return { status: 0, stdout, stderr: '' }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string; signal?: string | null }
    if (err.signal) {
      throw new Error(
        `vinaya task run subprocess killed by ${err.signal} after exceeding its ${SUBPROCESS_BUDGET_MS}ms budget ` +
          `(args: ${args.join(' ')})\n--- stdout ---\n${err.stdout ?? ''}\n--- stderr ---\n${err.stderr ?? ''}`
      )
    }
    return { status: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') }
  }
}

/**
 * A directory with no `vinaya.config.json` up its tree (unlike this repo's
 * own root) AND, passed as `home` too, no `~/.vinaya/config.json` either —
 * full isolation from both this repo's own `dispatch.agent` default (O10,
 * task-run-v1 13, `#508`) and whatever the real machine's global config
 * carries.
 */
function isolatedCwd(): string {
  return mkdtempSync(join(tmpdir(), 'vinaya-task-run-test-'))
}

describe("vinaya task run — router wiring (O2's 'run' subcommand)", () => {
  it("the 'task' router now names 'run' among its expected subcommands", () => {
    const r = runCli(['task', 'bogus'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain("Unknown 'task' subcommand")
    expect(r.stderr).toContain('run')
  })
})

describe('vinaya task run — argv parsing', () => {
  it('refuses with no tranche/task id', () => {
    const r = runCli(['task', 'run'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('Usage: vinaya task run')
    expect(r.stderr).toContain('--agent')
  })

  it('refuses a non-numeric task id', () => {
    const r = runCli(['task', 'run', 'task-run-v1', 'two', '--agent', 'claude'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('task id must be numeric')
  })

  it('refuses with no --agent at all and no `dispatch.agent` config to fall back to', () => {
    const home = isolatedCwd()
    const cwd = isolatedCwd()
    const r = runCli(['task', 'run', 'task-run-v1', '2'], { cwd, home })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--agent')
    expect(r.stderr).toContain('is required')
  })

  it('refuses an --agent value outside claude|codex', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'gemini'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('claude')
    expect(r.stderr).toContain('codex')
  })

  it('refuses --agent with no value', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--agent')
  })

  it("has no --resume flag of its own (O2 — resuming is the loop's existing path)", () => {
    const r = runCli(['task', 'run'])
    expect(r.stderr).not.toContain('--resume')
  })

  it('refuses an unrecognized flag rather than silently dropping it (round 2 security review, MEDIUM)', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'claude', '--bogus'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('unrecognized flag')
    expect(r.stderr).toContain("'--bogus'")
  })

  it('refuses an unrecognized flag even when a valid --agent is also present, plural wording for two+', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'claude', '--one', '--two'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('unrecognized flags')
    expect(r.stderr).toContain("'--one'")
    expect(r.stderr).toContain("'--two'")
  })

  it('resolves --agent from `dispatch.agent` in vinaya.config.json when omitted (O10, task-run-v1 13, #508)', () => {
    const home = isolatedCwd()
    const cwd = isolatedCwd()
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ dispatch: { agent: 'claude' } }))
    // No `--agent` flag at all, and a bogus tranche/task id no real repo
    // carries — if the config fallback did NOT resolve an agent, this would
    // stop at the same usage refusal (exit `2`, "--agent ... is required")
    // the no-config test above asserts. Getting past that into `runTask`'s
    // own failure (a real repo/tranche it cannot resolve, exit `3`) is the
    // proof the fallback supplied one.
    const r = runCli(['task', 'run', 'bogus-tranche-xyz', '999'], { cwd, home })
    expect(r.stderr).not.toContain('--agent')
    expect(r.status).toBe(3)
  })
})

// issue-661, round 2 (O1): `--model` is a known flag, parsed through to
// `runTask`'s own `RunTaskInput.model` — never refused as unrecognized, and
// never required (its absence resolves through the library's own
// class-to-model precedence, out of this command's own concern).
describe('vinaya task run --model — argv parsing (issue-661, round 2, O1)', () => {
  it('is a known flag, not refused as unrecognized', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'claude', '--model', 'opus'])
    expect(r.stderr).not.toContain('unrecognized flag')
  })

  it('reaches past argv parsing into `runTask` itself (a real repo/tranche it cannot resolve, exit 3) — proof the value was accepted rather than short-circuited by usage', () => {
    const r = runCli(['task', 'run', 'bogus-tranche-xyz', '999', '--agent', 'claude', '--model', 'opus'])
    expect(r.stderr).not.toContain('Usage: vinaya task run')
    expect(r.status).toBe(3)
  })

  it('is accepted the same way under --issue', () => {
    const r = runCli(['task', 'run', '--issue', '999999', '--agent', 'claude', '--model', 'opus'])
    expect(r.stderr).not.toContain('unrecognized flag')
    expect(r.stderr).not.toContain('Usage: vinaya task run')
    expect(r.status).toBe(3)
  })
})

// task-run-v1 task 15, O1: `--issue <n>` is `task run`'s tranche-less form —
// argv parsing only, mirroring the `<tranche> <n>` block above.
describe('vinaya task run --issue — argv parsing (task-run-v1 task 15, O1)', () => {
  it('refuses both --issue and a positional tranche/n together', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--issue', '521', '--agent', 'claude'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('pass either <tranche> <n> or --issue <n>, never both')
  })

  it('refuses a non-numeric --issue value', () => {
    const r = runCli(['task', 'run', '--issue', 'five-twenty-one', '--agent', 'claude'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--issue must be numeric')
  })

  it('refuses with no --agent at all under --issue too', () => {
    const home = isolatedCwd()
    const cwd = isolatedCwd()
    const r = runCli(['task', 'run', '--issue', '521'], { cwd, home })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--agent')
    expect(r.stderr).toContain('is required')
  })
})

// The Engine is the only runner: the removed runner is refused by name before anything is written, `--rollback` is
// an unknown flag, and the usage names neither.
describe('vinaya task run — the Engine is the only runner', () => {
  it('refuses `--runner standalone` with the removal message and exit 2, writing nothing', () => {
    const home = isolatedCwd()
    const cwd = isolatedCwd()
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'claude', '--runner', 'standalone'], { cwd, home })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('standalone runner was removed')
    expect(r.stderr).toContain('runs on the Engine')
    expect(existsSync(join(home, '.vinaya'))).toBe(false)
    expect(readdirSync(cwd)).toEqual([])
  })

  it('refuses a `runner` setting naming the removed runner the same way, under --issue too', () => {
    const home = isolatedCwd()
    const cwd = isolatedCwd()
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ runner: 'standalone' }))
    const r = runCli(['task', 'run', '--issue', '999999', '--agent', 'claude'], { cwd, home })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('standalone runner was removed')
    expect(existsSync(join(home, '.vinaya'))).toBe(false)
    expect(readdirSync(cwd)).toEqual(['vinaya.config.json'])
  })

  it('accepts `vinaya-engine` and its earlier name `atta-engine` as the runner', () => {
    expect(runnerForFlags(parseFlags(['--runner', 'vinaya-engine']))).toBe('vinaya-engine')
    expect(runnerForFlags(parseFlags(['--runner', 'atta-engine']))).toBe('vinaya-engine')
    expect(() => runnerForFlags(parseFlags(['--runner', 'standalone']))).toThrow('standalone runner was removed')
  })

  it('refuses `--rollback` as an unrecognized flag, and the usage never names it', () => {
    expect(parseFlags(['--agent', 'claude', '--rollback']).unknown).toEqual(['--rollback'])
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'claude', '--rollback'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain("unrecognized flag '--rollback'")
    expect(r.stderr).not.toContain('--rollback,')
    const usage = runCli(['task', 'run'])
    expect(usage.stderr).not.toContain('--rollback')
    expect(usage.stderr).not.toContain('standalone')
  })

  it('refuses an Engine that cannot start naming the cause and what to install, and no other runner', () => {
    const noBun = engineStartRefusalForStart({ exists: () => true, findBun: () => null })
    expect(noBun).toContain('Bun is not on the PATH')
    expect(noBun).toContain('install Bun')
    const noProgram = engineStartRefusalForStart({ script: '/nowhere/run-engine.js', exists: () => false })
    expect(noProgram).toContain('/nowhere/run-engine.js is absent')
    expect(noProgram).toContain('reinstall the @attalabs/vinaya package')
    for (const text of [noBun, noProgram]) {
      expect(text).not.toContain('--runner')
      expect(text).not.toContain('standalone')
    }
    expect(engineStartRefusalForStart({ exists: () => true, findBun: () => '/usr/bin/bun' })).toBeNull()
  })
})

describe('vinaya task run --quiet', () => {
  it('parseFlags maps --quiet to a plain switch, absent by default', () => {
    expect(parseFlags(['--agent', 'claude', '--quiet']).quiet).toBe(true)
    expect(parseFlags(['--agent', 'claude']).quiet).toBe(false)
    expect(parseFlags(['--quiet']).unknown).toEqual([])
  })

  it('the command accepts --quiet as a known flag', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'gemini', '--quiet'])
    expect(r.stderr).not.toContain('unrecognized flag')
    expect(r.stderr).toContain('claude')
  })

  it('sets the quiet view for the live terminal, and the log file still receives detail records', () => {
    const saved = process.env.VINAYA_LOG_QUIET
    try {
      delete process.env.VINAYA_LOG_QUIET
      applyQuiet({ quiet: false })
      expect(logQuiet()).toBe(false)
      applyQuiet({ quiet: true })
      expect(logQuiet()).toBe(true)
      const path = join(mkdtempSync(join(tmpdir(), 'quiet-run-')), 'driver.log')
      appendRoleLine(path, 'developer', 'Editing a.ts', ['kept detail'])
      expect(readFileSync(path, 'utf8')).toContain('kept detail')
    } finally {
      if (saved === undefined) delete process.env.VINAYA_LOG_QUIET
      else process.env.VINAYA_LOG_QUIET = saved
    }
  })
})

describe('vinaya task status --follow --quiet — quietLogWriter', () => {
  it('quietLogWriter holds a partial line and keeps split multibyte characters whole', () => {
    const out: string[] = []
    const write = quietLogWriter((t) => void out.push(t))
    const bytes = Buffer.from('2026-10-08T00:00:00.000Z  > Developer   ▸ go\n2026-10-08T00:00:00.000Z  · hidden\n')
    write(bytes.subarray(0, 45))
    write(bytes.subarray(45))
    expect(out.join('')).toBe('2026-10-08T00:00:00.000Z  > Developer   ▸ go\n')
  })

  it('hides detail lines of both the log form and the terminal copy and keeps every action line', () => {
    const out: string[] = []
    const write = quietLogWriter((t) => void out.push(t))
    const ts = '2026-10-08T00:00:00.000Z'
    const actions = [`${ts}  > Developer   ▸ go`, '> Developer   ▸ go', `${ts}  ✓ round 1 done`, '✓ round 1 done']
    const lines = [
      actions[0],
      `${ts}  · detail one`,
      '  · detail one',
      actions[1],
      `${ts}  · detail two`,
      '  · detail two',
      actions[2],
      actions[3]
    ]
    write(Buffer.from(`${lines.join('\n')}\n`))
    expect(out.join('').split('\n').filter(Boolean)).toEqual(actions)
  })
})

describe('vinaya task run --widen-surface — argv parsing', () => {
  it('parses the pair into globs and a reason', () => {
    expect(parseWidenSurface(parseFlags(['--widen-surface', 'a/b, c/d ,', '--reason', 'needs the row']))).toEqual({
      globs: ['a/b', 'c/d'],
      reason: 'needs the row'
    })
    expect(parseWidenSurface(parseFlags(['--agent', 'claude']))).toBeNull()
  })

  it('refuses one flag without the other, or globs that resolve to none', () => {
    expect(parseWidenSurface(parseFlags(['--widen-surface', 'a/b']))).toEqual({
      error: '--widen-surface requires --reason <text> — the superseding brief records why its Surface widened.'
    })
    expect(parseWidenSurface(parseFlags(['--reason', 'x']))).toEqual({
      error: '--reason is only meaningful with --widen-surface.'
    })
    expect(parseWidenSurface(parseFlags(['--widen-surface', ' , ', '--reason', 'x']))).toEqual({
      error: '--widen-surface <glob,...> resolved to zero globs.'
    })
  })

  it('exits 2 on a lone --widen-surface, before anything reaches the forge', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'claude', '--widen-surface', 'a/b'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--widen-surface requires --reason <text>')
  })
})

describe('vinaya task run --effort — argv parsing', () => {
  it.each(['low', 'medium', 'high', 'xhigh'])('accepts --effort %s', (level) => {
    expect(effortForFlags(parseFlags(['--effort', level]))).toEqual({ effort: level })
  })

  it('names no effort when the flag is absent, so a fresh run takes the default and a resume keeps the held one', () => {
    expect(effortForFlags(parseFlags([]))).toEqual({})
  })

  it.each(['max', 'minimal', 'MEDIUM', ''])('refuses --effort %p with the one message', (level) => {
    expect(effortForFlags(parseFlags(['--effort', level]))).toEqual({
      error: '--effort takes one of low, medium, high, xhigh.'
    })
  })

  it('refuses a bare --effort with no value', () => {
    expect(effortForFlags(parseFlags(['--effort']))).toEqual({
      error: '--effort takes one of low, medium, high, xhigh.'
    })
  })

  it('takes the same levels for an Engine run, which has no runner-specific refusal', () => {
    expect(effortForFlags(parseFlags(['--effort', 'high']))).toEqual({ effort: 'high' })
    expect(effortForFlags(parseFlags([]))).toEqual({})
  })

  it('is a known flag, never refused as unrecognized', () => {
    expect(parseFlags(['--effort', 'high']).unknown).toEqual([])
  })

  it('exits 2 on --effort max before anything launches', () => {
    const r = runCli(['task', 'run', 'task-run-v1', '2', '--agent', 'claude', '--effort', 'max'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--effort takes one of low, medium, high, xhigh.')
  })

  it('exits 2 on --effort max with --runner vinaya-engine, with the same message', () => {
    const r = runCli([
      'task',
      'run',
      'task-run-v1',
      '2',
      '--agent',
      'claude',
      '--runner',
      'vinaya-engine',
      '--effort',
      'max'
    ])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--effort takes one of low, medium, high, xhigh.')
  })

  it('carries --effort onto the printed background command', () => {
    expect(attachedRunNotice({ issue: 9, agent: 'claude', effort: 'low' }, true)).toContain(
      '--agent claude --effort low --background'
    )
  })
})

describe('`vinaya task run` over the in-memory tracker with a `gh` that refuses every Issue request', () => {
  it('starts a task it reads from the tracker, and no call is refused', () => {
    const world = trackerOnlyWorld()
    try {
      // Stand-ins only where the tracker is not the reader: the brief's rendering asks the code host over HTTP, the
      // readiness gate is a check, and no Engine is started.
      const run = world.script(`
import { taskRunCommand } from ${TASK_RUN_MODULE}
import { defaultRunTaskDeps } from ${JSON.stringify(join(LOOP_DIR, 'run-control', 'task-run.ts'))}
const started: string[][] = []
await taskRunCommand(['demo', '1', '--agent', 'claude'], {
  engineRefusal: () => null,
  recordStart: () => {},
  runDeps: {
    ...defaultRunTaskDeps,
    prepareTask: async () => ({ issue: 9401 }),
    checkReadiness: undefined,
    recordStart: () => {},
    engine: {
      scriptPath: () => 'engine',
      exists: () => true,
      findBun: () => 'bun',
      bunVersion: () => null,
      spawn: async (argv: string[]) => {
        started.push(argv)
        process.stdout.write('\\nSTARTED ' + argv.join(' ') + '\\n')
        return 0
      }
    }
  }
})
`)
      expect(run.stdout).toContain('STARTED bun engine --task 9401 --agent claude')
      expect(run.status).toBe(0)
      expect(world.refused()).toEqual([])
    } finally {
      removeTrackerOnlyWorlds()
    }
  }, 90_000)
})

describe('vinaya task run: the record of a start', () => {
  const ARGS = ['--issue', '41', '--agent', 'claude']

  function commandDeps(overrides: Partial<TaskRunCommandDeps> = {}, run: Partial<RunTaskDeps> = {}) {
    const records: [StartSubject, StartRefusalKind | null][] = []
    const deps: TaskRunCommandDeps = {
      engineRefusal: () => null,
      runDeps: {
        prepareIssueTask: async () => {
          throw new DispatchTaskError('cannot dispatch — brief_render refused: missing Objectives')
        },
        ...run
      } as unknown as RunTaskDeps,
      startBackground: (async () => {
        throw new Error('a driver is already running for it')
      }) as TaskRunCommandDeps['startBackground'],
      recordStart: (subject, refusal) => void records.push([subject, refusal]),
      ...overrides
    }
    return { deps, records }
  }

  /** Runs the command with the process's exit and output caught. */
  async function run(args: string[], deps: TaskRunCommandDeps): Promise<{ exit: number | null; output: string }> {
    let exit: number | null = null
    let output = ''
    const exited = spyOn(process, 'exit').mockImplementation(((code: number) => {
      exit = code
      throw new Error('exited')
    }) as never)
    const stderr = spyOn(process.stderr, 'write').mockImplementation(((text: string) => {
      output += text
      return true
    }) as never)
    const stdout = spyOn(process.stdout, 'write').mockImplementation((() => true) as never)
    try {
      await taskRunCommand(args, deps)
    } catch (error) {
      if ((error as Error).message !== 'exited') throw error
    } finally {
      exited.mockRestore()
      stderr.mockRestore()
      stdout.mockRestore()
    }
    return { exit, output }
  }

  it('a missing program leaves one record with the task and the kind', async () => {
    const { deps, records } = commandDeps({ engineRefusal: () => 'the Engine runner cannot start' })
    await run(ARGS, deps)
    expect(records).toEqual([[{ issue: 41 }, 'program_missing']])
  })

  it('a refused preparation leaves one record with the task and the kind', async () => {
    const { deps, records } = commandDeps()
    const { exit } = await run(ARGS, deps)
    expect(exit).not.toBeNull()
    expect(records).toEqual([[{ issue: 41 }, 'task_not_ready']])
  })

  it('a held task leaves one record with the task and the kind', async () => {
    const { deps, records } = commandDeps(
      {},
      { findTaskIssue: () => 41, taskHold: () => ({ kind: 'held', setBy: null, setAt: null }) }
    )
    await run(['plan', '2', '--agent', 'claude'], deps)
    expect(records).toEqual([[{ tranche: 'plan', n: 2, issue: 41 }, 'task_held']])
  })

  it('a background start this process refuses leaves one record', async () => {
    const { deps, records } = commandDeps()
    await run([...ARGS, '--background'], deps)
    expect(records).toEqual([[{ issue: 41 }, 'task_running']])
  })

  it('a background start whose launched process ended leaves none here: that process recorded it', async () => {
    const { deps, records } = commandDeps({
      startBackground: (async () => {
        throw markStartRecorded(new Error('exited before startup readiness'))
      }) as TaskRunCommandDeps['startBackground']
    })
    await run([...ARGS, '--background'], deps)
    expect(records).toEqual([])
  })

  it('a background start that goes on leaves none here: the launched process records it', async () => {
    const { deps, records } = commandDeps({
      startBackground: (async () => ({
        task: 41,
        pid: 1,
        runId: 'run',
        logPath: '/log'
      })) as unknown as TaskRunCommandDeps['startBackground']
    })
    await run([...ARGS, '--background'], deps)
    expect(records).toEqual([])
  })

  it('a preparation that ends the process itself leaves one record', async () => {
    const before = process.listeners('exit')
    const { deps, records } = commandDeps(
      {},
      {
        prepareIssueTask: async () => {
          for (const listener of process.listeners('exit')) if (!before.includes(listener)) listener(1)
          throw new Error('exited')
        }
      }
    )
    await run(ARGS, deps)
    expect(records).toEqual([[{ issue: 41 }, 'other']])
    expect(process.listeners('exit')).toEqual(before)
  })

  it('a record that cannot be written changes neither the message nor the exit code', async () => {
    const recorded = await run(ARGS, commandDeps().deps)
    const unwritable = commandDeps({
      recordStart: (subject, refusal) =>
        recordStart(subject, refusal, () => {
          throw new Error('the Log is not writable')
        })
    })
    expect(await run(ARGS, unwritable.deps)).toEqual(recorded)
  })
})

/** The input a `task run --background` start hands on, from a checkout with its own personal file. */
function startedWith(checkout: ReturnType<typeof personalCheckout>, flags: string[]) {
  return lastJson(
    checkout.run(`import { taskRunCommand } from ${TASK_RUN_MODULE}
await taskRunCommand(['a-plan', '1', '--background', ...${JSON.stringify(flags)}], {
  engineRefusal: () => null,
  runDeps: {},
  recordStart: () => {},
  startBackground: async (input) => {
    process.stdout.write('\\n' + JSON.stringify({ agent: input.agent, defaulted: input.agentDefaulted ?? false }) + '\\n')
    process.exit(0)
  }
})
`)
  )
}

describe('vinaya task run — the personal agent', () => {
  it('is the default of a new start, and a flag still wins', () => {
    const checkout = personalCheckout({
      team: { dispatch: { agent: 'claude' } },
      personal: { dispatch: { agent: 'codex' } }
    })
    try {
      expect(startedWith(checkout, [])).toEqual({ agent: 'codex', defaulted: true })
      expect(startedWith(checkout, ['--agent', 'claude'])).toEqual({ agent: 'claude', defaulted: false })
    } finally {
      checkout.cleanup()
    }
  }, 60_000)

  it('ends the start when it is not valid, naming the file and the setting, with nothing started', () => {
    const checkout = personalCheckout({
      team: { dispatch: { agent: 'claude' } },
      personal: { dispatch: { agent: 'gemini' } }
    })
    try {
      // The stand-in code host answers, so the team's list of locked settings is read.
      const r = spawnSyncBudgeted(
        process.execPath,
        [INDEX, 'task', 'run', 'a-plan', '1'],
        { cwd: checkout.root, env: checkout.env, encoding: 'utf8' },
        SUBPROCESS_BUDGET_MS
      )
      expect(r.status).toBe(2)
      expect(r.stderr).toContain(checkout.file)
      expect(r.stderr).toContain('dispatch.agent is not valid')
      expect(existsSync(checkout.runtimeDir)).toBe(false)
    } finally {
      checkout.cleanup()
    }
  }, 60_000)

  /** The agent a run asks the model for, which is the one it goes on to start. */
  async function agentOfRun(recorded: 'codex' | null, defaulted: boolean): Promise<string> {
    let seen = ''
    const before = process.env.VINAYA_UNATTENDED
    try {
      await runTask({ issue: 7, agent: 'claude', ...(defaulted ? { agentDefaulted: true } : {}) }, {
        runnerConfig: () => null,
        prepareIssueTask: async () => ({ issue: 7 }),
        recordedAgent: async () => recorded,
        resolveModelForDispatch: async (agent: string) => {
          seen = agent
          throw new Error('stop here')
        }
      } as unknown as RunTaskDeps)
    } catch (error) {
      if ((error as Error).message !== 'stop here') throw error
    } finally {
      if (before === undefined) delete process.env.VINAYA_UNATTENDED
      else process.env.VINAYA_UNATTENDED = before
    }
    return seen
  }

  it('leaves a run that goes on with the agent it recorded', async () => {
    expect(await agentOfRun('codex', true)).toBe('codex')
    expect(await agentOfRun(null, true)).toBe('claude')
    expect(await agentOfRun('codex', false)).toBe('claude')
  })

  it("reads the recorded agent from the run's held pause", async () => {
    const root = mkdtempSync(join(tmpdir(), 'recorded-agent-'))
    expect(await recordedRunAgent(7, root)).toBeNull()
    writePauseState(root, { task: 7, agent: 'codex' } as Parameters<typeof writePauseState>[1])
    expect(await recordedRunAgent(7, root)).toBe('codex')
  })

  it('is left off the printed background command when the command named none', () => {
    const notice = attachedRunNotice({ issue: 7, agent: 'codex', agentDefaulted: true }, true)
    expect(notice).not.toContain('--agent')
  })
})
