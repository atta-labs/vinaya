import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  formatVibeCheck,
  LIVE_VIBE_CHECK,
  type ProgramRun,
  readCheckOutcomes,
  runVibeCheck,
  type VibeCheckDeps
} from './vibe-check.js'

const tempDirs: string[] = []
const savedEnv: Record<string, string | undefined> = {}
let gitConfigDir = ''
beforeAll(() => {
  // Every git call here, the module's included, reads a scratch identity and no machine-wide hook setting.
  gitConfigDir = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-vibe-check-gitconfig-')))
  const config = join(gitConfigDir, 'config')
  writeFileSync(config, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n')
  for (const [key, value] of Object.entries({ GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' })) {
    savedEnv[key] = process.env[key]
    process.env[key] = value
  }
})
afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(gitConfigDir, { recursive: true, force: true })
})
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/**
 * A bare remote on `main` and a linked worktree on `feature/glow`: one commit ahead with a lint error, a changed
 * tracked file with a type error, and an untracked file a registered check refuses. An ignored file sits beside them.
 */
function fixture(opts: { tools?: boolean } = {}) {
  const root = tempDir('vinaya-vibe-check-')
  const remote = join(root, 'origin.git')
  const main = join(root, 'main')
  const work = join(root, 'work')
  git(root, 'init', '--bare', '-b', 'main', remote)
  git(root, 'clone', remote, main)
  writeFileSync(join(main, 'package.json'), '{ "name": "fixture", "private": true }\n')
  if (opts.tools !== false) writeFileSync(join(main, 'turbo.json'), '{}\n')
  writeFileSync(join(main, '.gitignore'), 'node_modules\nignored.ts\n')
  mkdirSync(join(main, 'src'))
  writeFileSync(join(main, 'src', 'types.ts'), 'export const n: number = 1\n')
  git(main, 'add', '.')
  git(main, 'commit', '-m', 'base')
  git(main, 'push', 'origin', 'main')
  git(main, 'worktree', 'add', '-b', 'feature/glow', work, 'main')
  writeFileSync(join(work, 'src', 'lint.ts'), 'LINT_ERROR\n')
  git(work, 'add', '.')
  git(work, 'commit', '-m', 'glow')
  writeFileSync(join(work, 'src', 'types.ts'), 'export const n: number = "TYPE_ERROR"\n')
  writeFileSync(join(work, 'src', 'untracked.ts'), 'CHECK_ERROR\n')
  writeFileSync(join(work, 'ignored.ts'), 'CHECK_ERROR LINT_ERROR TYPE_ERROR\n')

  const calls: { step: string; cwd: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = []
  const has = (cwd: string, marker: string) =>
    git(cwd, 'ls-files')
      .split('\n')
      .filter(Boolean)
      .filter((file) => readFileSync(join(cwd, file), 'utf8').includes(marker))
  const run = async (
    command: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv
  ): Promise<ProgramRun> => {
    const step =
      command === 'bun' ? (args[0] === 'install' ? 'install' : 'checks') : (command.split('/').pop() as string)
    calls.push({ step, cwd, args, env })
    if (step === 'install') {
      if (opts.tools !== false) {
        mkdirSync(join(cwd, 'node_modules', '.bin'), { recursive: true })
        writeFileSync(join(cwd, 'node_modules', '.bin', 'biome'), '')
        writeFileSync(join(cwd, 'node_modules', '.bin', 'turbo'), '')
      }
      return { status: 0, stdout: '', stderr: '' }
    }
    if (step === 'biome') {
      const bad = args.filter(
        (file) => existsSync(join(cwd, file)) && readFileSync(join(cwd, file), 'utf8').includes('LINT_ERROR')
      )
      return {
        status: bad.length > 0 ? 1 : 0,
        stdout: bad.map((file) => `${file}:1:1 lint/fixture ✖ a lint error`).join('\n'),
        stderr: ''
      }
    }
    if (step === 'checks') {
      const bad = has(cwd, 'CHECK_ERROR')
      const checks = [
        {
          name: 'ui-rules',
          status: bad.length > 0 ? 'fail' : 'pass',
          errors: bad.map((file) => ({ severity: 'error', message: `${file} breaks a UI rule` }))
        },
        { name: 'closes-n', status: 'skipped', skipReason: 'requires-open-pr, local-only', errors: [] },
        { name: 'docs', status: 'pass', errors: [] }
      ]
      return { status: bad.length > 0 ? 1 : 0, stdout: JSON.stringify({ schema: 1, data: { checks } }), stderr: '' }
    }
    const bad = has(cwd, 'TYPE_ERROR')
    return {
      status: bad.length > 0 ? 1 : 0,
      stdout: [
        '• Packages in scope: fixture',
        ...bad.map(
          (file) => `fixture:typecheck: ${file}(1,14): error TS2322: Type 'string' is not assignable to type 'number'.`
        )
      ].join('\n'),
      stderr: ''
    }
  }
  const deps: VibeCheckDeps = {
    ...LIVE_VIBE_CHECK,
    run,
    checkProgram: () => 'check.ts'
  }
  return { root, main, work, deps, calls }
}

function worktreeState(work: string) {
  const gitDir = git(work, 'rev-parse', '--absolute-git-dir')
  const index = createHash('sha256')
    .update(readFileSync(join(gitDir, 'index')))
    .digest('hex')
  return {
    head: git(work, 'rev-parse', 'HEAD'),
    branch: git(work, 'symbolic-ref', '--short', 'HEAD'),
    // Without optional locks, so reading the status never refreshes the index this compares.
    status: git(work, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'),
    index,
    branches: git(work, 'branch', '--list', '--all'),
    worktrees: git(work, 'worktree', 'list', '--porcelain')
  }
}

const vibeCheckTemps = () => readdirSync(tmpdir()).filter((name) => /^vinaya-vibe-check-(?!gitconfig)/.test(name))

describe('vibe check judges a private copy of the branch', () => {
  it('reports the lint error, the failing check on an untracked file and the type error in one run', async () => {
    const f = fixture()
    const before = worktreeState(f.work)
    const tempsBefore = vibeCheckTemps().filter((name) => !f.root.endsWith(name))
    const report = await runVibeCheck({ cwd: f.work }, f.deps)

    expect(report.ok).toBe(false)
    expect(report.included).toEqual(['src/types.ts', 'src/untracked.ts'])
    expect(report.steps.map((s) => [s.name, s.status])).toEqual([
      ['install', 'pass'],
      ['lint', 'fail'],
      ['checks', 'fail'],
      ['typecheck', 'fail']
    ])
    const text = formatVibeCheck(report)
    expect(text).toContain('src/lint.ts:1:1 lint/fixture ✖ a lint error')
    expect(text).toContain('ui-rules: src/untracked.ts breaks a UI rule')
    expect(text).toContain('error TS2322')
    expect(text).toContain('  + src/untracked.ts')
    expect(text).toContain('skipped, not passed: closes-n (requires-open-pr, local-only)')
    expect(text).toMatch(/✗ lint: fail \(\d+\.\ds\)/)
    expect(text).toContain('No test ran: the tests run in CI.')
    expect(text).not.toContain('ignored.ts')

    // Every step ran in one throwaway checkout of the private commit, detached, with the person's branch named.
    const cwds = new Set(f.calls.map((c) => c.cwd))
    expect(cwds.size).toBe(1)
    const checkout = [...cwds][0] as string
    expect(checkout.startsWith(f.work)).toBe(false)
    expect(f.calls.map((c) => c.step)).toEqual(['install', 'biome', 'checks', 'turbo'])
    expect(f.calls.find((c) => c.step === 'checks')?.args).toEqual(['check.ts', '--all', '--local', '--json'])
    expect(f.calls.find((c) => c.step === 'checks')?.env.BRANCH).toBe('feature/glow')
    expect(f.calls.find((c) => c.step === 'turbo')?.env.TURBO_SCM_BASE).toBe(report.base as string)
    // The lint reads only the files changed since the default branch, the ignored one never among them.
    expect([...(f.calls.find((c) => c.step === 'biome')?.args ?? [])].sort()).toEqual(
      ['check', '--no-errors-on-unmatched', '--', 'src/lint.ts', 'src/types.ts', 'src/untracked.ts'].sort()
    )
    expect(git(f.work, 'cat-file', '-p', `${report.commit}:src/untracked.ts`)).toBe('CHECK_ERROR')
    expect(git(f.work, 'rev-parse', `${report.commit}^`)).toBe(before.head)

    // The person's worktree is as it was, and nothing is left behind.
    expect(worktreeState(f.work)).toEqual(before)
    expect(existsSync(checkout)).toBe(false)
    expect(vibeCheckTemps().filter((name) => !f.root.endsWith(name))).toEqual(tempsBefore)
  })

  it('with committed, judges the last commit alone and leaves the uncommitted files out', async () => {
    const f = fixture()
    const before = worktreeState(f.work)
    const report = await runVibeCheck({ cwd: f.work, committed: true }, f.deps)
    expect(report.commit).toBe(before.head)
    expect(report.included).toEqual([])
    expect(report.steps.map((s) => [s.name, s.status])).toEqual([
      ['install', 'pass'],
      ['lint', 'fail'],
      ['checks', 'pass'],
      ['typecheck', 'pass']
    ])
    expect(formatVibeCheck(report)).toContain('judged the last commit')
    expect(formatVibeCheck(report)).not.toContain('untracked.ts')
    expect(worktreeState(f.work)).toEqual(before)
  })

  it('says the lint and type check were skipped in a repository without Biome or Turbo', async () => {
    const f = fixture({ tools: false })
    const report = await runVibeCheck({ cwd: f.work }, f.deps)
    const steps = Object.fromEntries(report.steps.map((s) => [s.name, s]))
    expect(steps.lint?.status).toBe('skipped')
    expect(steps.typecheck?.status).toBe('skipped')
    expect(steps.checks?.status).toBe('fail')
    expect(formatVibeCheck(report)).toContain('· lint: skipped')
    expect(f.calls.map((c) => c.step)).toEqual(['install', 'checks'])
  })

  it('passes with every step green once the findings are fixed', async () => {
    const f = fixture()
    writeFileSync(join(f.work, 'src', 'types.ts'), 'export const n: number = 2\n')
    rmSync(join(f.work, 'src', 'untracked.ts'))
    writeFileSync(join(f.work, 'src', 'lint.ts'), 'export const fine = true\n')
    const report = await runVibeCheck({ cwd: f.work }, f.deps)
    expect(report.ok).toBe(true)
    expect(report.included).toEqual(['src/lint.ts', 'src/types.ts'])
    expect(formatVibeCheck(report)).toContain('No step failed')
  })
})

describe('the vibe ship signal', () => {
  const signals = (f: ReturnType<typeof fixture>) =>
    Object.fromEntries(f.calls.map((c) => [c.step, c.env.VINAYA_VIBE_SHIP]))

  async function withInherited(work: () => Promise<void>) {
    const saved = process.env.VINAYA_VIBE_SHIP
    process.env.VINAYA_VIBE_SHIP = '1'
    try {
      await work()
    } finally {
      if (saved === undefined) delete process.env.VINAYA_VIBE_SHIP
      else process.env.VINAYA_VIBE_SHIP = saved
    }
  }

  it('reaches the checks step alone, only when the last commit is judged alone', () =>
    withInherited(async () => {
      const f = fixture()
      await runVibeCheck({ cwd: f.work, committed: true }, f.deps)
      expect(signals(f)).toEqual({ install: undefined, biome: undefined, checks: '1', turbo: undefined })
    }))

  it('is removed, inherited, from every step of a plain run', () =>
    withInherited(async () => {
      const f = fixture()
      await runVibeCheck({ cwd: f.work }, f.deps)
      expect(signals(f)).toEqual({ install: undefined, biome: undefined, checks: undefined, turbo: undefined })
    }))
})

describe('a signal during the check', () => {
  it('removes the throwaway worktree, leaves the person’s worktree as it was, then ends the process', async () => {
    const f = fixture()
    const before = worktreeState(f.work)
    let handler: ((signal: NodeJS.Signals) => void) | null = null
    let unsubscribed = 0
    const exits: string[] = []
    let checkoutAtSignal = ''
    let existedAtSignal = false
    const deps: VibeCheckDeps = {
      ...f.deps,
      onSignal: (h) => {
        handler = h
        return () => {
          unsubscribed += 1
        }
      },
      exitOnSignal: (signal) => {
        exits.push(signal)
      },
      // The signal lands while the last step runs.
      run: async (command, args, cwd, env) => {
        if (command.endsWith('/turbo')) {
          checkoutAtSignal = cwd
          existedAtSignal = existsSync(cwd)
          ;(handler as unknown as (signal: NodeJS.Signals) => void)('SIGTERM')
        }
        return f.deps.run(command, args, cwd, env)
      }
    }
    await runVibeCheck({ cwd: f.work }, deps).catch(() => undefined)
    expect(existedAtSignal).toBe(true)
    expect(exits).toEqual(['SIGTERM'])
    expect(unsubscribed).toBe(1)
    expect(existsSync(checkoutAtSignal)).toBe(false)
    expect(git(f.work, 'worktree', 'list', '--porcelain')).not.toContain(checkoutAtSignal)
    expect(worktreeState(f.work)).toEqual(before)
  })
})

describe('the check outcomes', () => {
  it('reads a failure, a skip and a pass from the check program JSON, and refuses other output', () => {
    const read = readCheckOutcomes(
      JSON.stringify({
        schema: 1,
        data: {
          checks: [
            { name: 'a', status: 'fail', errors: [{ severity: 'error', message: 'broken' }] },
            { name: 'b', status: 'skipped', skipReason: 'requires-open-pr, local-only' },
            { name: 'c', status: 'timeout', errors: [] },
            { name: 'd', status: 'pass', errors: [] }
          ]
        }
      })
    )
    expect(read).toEqual({ findings: ['a: broken', 'c: timeout'], skipped: ['b (requires-open-pr, local-only)'] })
    expect(readCheckOutcomes('not json')).toBeNull()
  })
})
