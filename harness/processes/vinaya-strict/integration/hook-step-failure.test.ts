import { afterAll, describe, expect, test } from 'bun:test'
import type { AgentVendor } from '@harness/kernel/adapters/agents/agent-vendors.js'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture.js'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildInitOps } from './artifacts.js'

// A hook step that cannot start or crashes stops the commit or push and says which step; the helpers that only
// record or report never do. The rendered hook runs against a stand-in runtime that fails one named program.

const VENDORED = { dir: 'apps/cli', bin: 'apps/cli/dist/index.js' }

const hookBody = (selfHost: typeof VENDORED | null, hook: 'pre-push' | 'pre-commit' | 'commit-msg'): string => {
  const op = buildInitOps({
    owner: 'acme',
    repo: 'widget',
    hookDir: '.husky',
    selfHost,
    ciSetup: null,
    agents: new Set<AgentVendor>()
  }).find((candidate) => candidate.kind === 'managed-block' && candidate.path.endsWith(`/${hook}`))
  if (op?.kind !== 'managed-block') throw new Error(`no ${hook} hook generated`)
  return op.body
}

const REAL_CHANGED = resolve(import.meta.dir, '../../../kernel/gates/ring0-hooks/pre-push/pre-push-changed-files.ts')
const REAL_SELECT = resolve(import.meta.dir, 'pre-push-select-tests.ts')
const ZERO = '0'.repeat(40)

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

type Fixture = {
  root: string
  env: NodeJS.ProcessEnv
  git: (...args: string[]) => string
  run: (
    hook: string,
    extra?: NodeJS.ProcessEnv,
    refs?: string
  ) => { status: number; stdout: string; stderr: string; calls: string[] }
}

/** A throwaway repository, a stand-in `bun`, `bunx` and `npx` on the path, and a runner for a rendered hook. */
function fixture(withRemote: boolean): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'hook-step-failure-'))
  roots.push(root)
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const env = stripVinayaEnv()
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  Object.assign(env, {
    HOME: root,
    TMPDIR: root,
    XDG_CONFIG_HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.test',
    REAL_BUN: process.execPath,
    REAL_CHANGED,
    REAL_SELECT,
    CALLS: join(root, 'calls'),
    PATH: `${bin}:${env.PATH}`
  })
  const git = (...args: string[]) => {
    const result = spawnSyncBudgeted('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      env,
      encoding: 'utf8'
    })
    if (result.status !== 0) throw new Error(result.stderr)
    return result.stdout.trim()
  }
  git('init', '-b', 'main')
  writeFileSync(join(root, 'a.txt'), 'a\n')
  git('add', 'a.txt')
  git('commit', '-m', 'first')
  if (withRemote) {
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    writeFileSync(join(root, 'b.txt'), 'b\n')
    git('add', 'b.txt')
    git('commit', '-m', 'second')
  }
  // Every program the hook starts logs its name; `FAIL` names the one that crashes, `BROKEN` the helper that fails.
  writeFileSync(
    join(bin, 'bun'),
    `#!/bin/sh
name=$(basename "$1")
echo "$name $2" >> "$CALLS"
if [ "$FAIL" = "$name" ]; then echo "module error in $name" >&2; exit 7; fi
case "$name" in
  pre-push-progress-dir.ts)
    [ "$BROKEN" = progress ] && exit 1
    [ "$BROKEN" = progress-later ] && [ "$2" != dir ] && exit 1
    [ "$BROKEN" = progress-later ] && echo "$PROGRESS_DIR"
    exit 0 ;;
  pre-push-changed-files.ts) if [ -n "$REAL" ]; then exec "$REAL_BUN" "$REAL_CHANGED"; fi; echo changed.ts ;;
  pre-push-mode.ts) echo "\${PUSH_MODE:-default}" ;;
  tag-only-push.ts) echo none ;;
  check.ts) exit "\${CHECK_STATUS:-0}" ;;
  pre-push-ready-policy.ts) echo local ;;
  pre-push-select-tests.ts) if [ -n "$REAL" ]; then exec "$REAL_BUN" "$REAL_SELECT"; fi; echo a.test.ts ;;
  pre-push-record-tests.ts)
    case "$2" in
      run) echo "ran tests" ;;
      *) [ "$BROKEN" = record ] && exit 1 ;;
    esac ;;
  pre-push-cache-test-run.ts) [ "$BROKEN" = cache ] && exit 1 ;;
  *) echo "unexpected bun invocation: $*" >&2; exit 99 ;;
esac
exit 0
`,
    { mode: 0o755 }
  )
  writeFileSync(
    join(bin, 'bunx'),
    `#!/bin/sh
echo "$1 $*" >> "$CALLS"
[ "$FAIL" = "$1" ] && { echo "$1 found problems" >&2; exit 1; }
exit 0
`,
    { mode: 0o755 }
  )
  // The hook's capture file comes from a bare `mktemp`, which on some systems ignores `TMPDIR`; keep it in the fixture.
  writeFileSync(join(bin, 'mktemp'), `#!/bin/sh\nexec /usr/bin/mktemp "${root}/capture.XXXXXX"\n`, { mode: 0o755 })
  writeFileSync(join(bin, 'npx'), '#!/bin/sh\necho "npx $*" >> "$CALLS"\n[ "$FAIL" = npx ] && exit 1\nexit 0\n', {
    mode: 0o755
  })
  const run: Fixture['run'] = (hook, extra = {}, refs = `refs/heads/feature ${ZERO} refs/heads/feature ${ZERO}\n`) => {
    writeFileSync(join(root, 'calls'), '')
    writeFileSync(join(root, 'hook'), `#!/bin/sh\n${hook}\n`)
    const result = spawnSyncBudgeted('sh', ['hook', 'message-file', 'message'], {
      cwd: root,
      env: { ...env, ...extra },
      encoding: 'utf8',
      input: refs
    })
    return { ...result, calls: readFileSync(join(root, 'calls'), 'utf8').trim().split('\n') }
  }
  return { root, env, git, run }
}

const lastLine = (text: string): string => text.trim().split('\n').pop() ?? ''
const passedRecords = (calls: string[]): string[] => calls.filter((call) => call === 'pre-push-record-tests.ts passed')

describe('the vendored pre-push hook when a gate step cannot run', () => {
  const steps = [
    ['pre-push-changed-files.ts', 'changed files'],
    ['pre-push-mode.ts', 'push mode'],
    ['check.ts', 'checks'],
    ['pre-push-ready-policy.ts', 'ready-tests policy'],
    ['pre-push-select-tests.ts', 'test selection']
  ] as const

  for (const [program, step] of steps) {
    test(`a crashing ${step} step refuses the push, records no passed run and names the step`, () => {
      const { run } = fixture(true)
      const result = run(hookBody(VENDORED, 'pre-push'), { FAIL: program })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain(`module error in ${program}`)
      expect(lastLine(result.stderr)).toStartWith(`vinaya pre-push: the ${step} step stopped this push`)
      expect(passedRecords(result.calls)).toEqual([])
    })
  }

  test('a green run through the same stand-ins is allowed and records one passed run', () => {
    const { run } = fixture(true)
    const result = run(hookBody(VENDORED, 'pre-push'))
    expect(result.status).toBe(0)
    expect(passedRecords(result.calls)).toEqual(['pre-push-record-tests.ts passed'])
  })

  test('a lint, a typecheck and a checks step that ran and refused keep their findings above the line', () => {
    const { run } = fixture(true)
    for (const [fail, step] of [
      ['biome', 'lint'],
      ['turbo', 'typecheck']
    ]) {
      const result = run(hookBody(VENDORED, 'pre-push'), { FAIL: fail })
      expect(result.status).toBe(1)
      const lines = result.stderr.trim().split('\n')
      expect(lines.at(-2)).toContain(`${fail} found problems`)
      expect(lines.at(-1)).toContain(`the ${step} step stopped this push`)
    }
    const checks = run(hookBody(VENDORED, 'pre-push'), { CHECK_STATUS: '1' })
    expect(checks.status).toBe(1)
    expect(lastLine(checks.stderr)).toContain('the checks step stopped this push')
  })

  test('a crashing tag-only decision leaves every gate running', () => {
    const { run } = fixture(true)
    const tag = `refs/tags/release ${ZERO} refs/tags/release ${ZERO}\n`
    const result = run(hookBody(VENDORED, 'pre-push'), { FAIL: 'tag-only-push.ts' }, tag)
    expect(result.status).toBe(0)
    expect(result.calls).toContain('check.ts --all')
    expect(result.calls).toContain('turbo turbo typecheck --affected')
  })
})

describe('an unreadable change', () => {
  const unreadable = { REAL: '1', VINAYA_PUSH_MODE: 'ready', VINAYA_PUSH_BASE: 'no-such-base' }

  test('the changed-files step refuses the push instead of reading nothing changed', () => {
    const { run } = fixture(true)
    const result = run(hookBody(VENDORED, 'pre-push'), unreadable)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('could not read the files changed since no-such-base')
    expect(lastLine(result.stderr)).toContain('the changed files step stopped this push')
    expect(result.calls.some((call) => call.startsWith('biome'))).toBe(false)
  })

  test('the test selection refuses the push instead of selecting nothing', () => {
    const { root, env } = fixture(true)
    const result = spawnSyncBudgeted(process.execPath, [REAL_SELECT], {
      cwd: root,
      env: { ...env, ...unreadable },
      encoding: 'utf8'
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('could not read the files changed since no-such-base')
  })

  test('a readable change lists the changed files', () => {
    const { root, env } = fixture(true)
    const result = spawnSyncBudgeted(process.execPath, [REAL_CHANGED], { cwd: root, env, encoding: 'utf8' })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('b.txt\n')
  })
})

describe('a first push from a repository with one commit and no remote base', () => {
  test('the changed-files step lists every tracked file and the hook allows the push', () => {
    const { root, env, run } = fixture(false)
    const listed = spawnSyncBudgeted(process.execPath, [REAL_CHANGED], { cwd: root, env, encoding: 'utf8' })
    expect(listed.status).toBe(0)
    expect(listed.stdout).toBe('a.txt\n')
    const result = run(hookBody(VENDORED, 'pre-push'), { REAL: '1', FAIL: '' })
    expect(result.status).toBe(0)
    expect(result.calls.some((call) => call.startsWith('biome') && call.endsWith('-- a.txt'))).toBe(true)
  })

  test('the test selection is not refused', () => {
    const { root, env } = fixture(false)
    const result = spawnSyncBudgeted(process.execPath, [REAL_SELECT], { cwd: root, env, encoding: 'utf8' })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
  })
})

describe('the adopter hooks and the commit hooks', () => {
  test('the adopter pre-push hook ends a stopped checks step with the line', () => {
    const { run } = fixture(true)
    const result = run(hookBody(null, 'pre-push'), { FAIL: 'npx' })
    expect(result.status).toBe(1)
    expect(lastLine(result.stderr)).toStartWith('vinaya pre-push: the checks step stopped this push')
  })

  test('the pre-commit hook names its lint, typecheck and checks steps', () => {
    const { run } = fixture(true)
    for (const [fail, step] of [
      ['biome', 'lint'],
      ['turbo', 'typecheck']
    ]) {
      const result = run(hookBody(VENDORED, 'pre-commit'), { FAIL: fail })
      expect(result.status).toBe(1)
      expect(lastLine(result.stderr)).toStartWith(`vinaya pre-commit: the ${step} step stopped this commit`)
    }
    const adopter = run(hookBody(null, 'pre-commit'), { FAIL: 'npx' })
    expect(adopter.status).toBe(1)
    expect(lastLine(adopter.stderr)).toStartWith('vinaya pre-commit: the checks step stopped this commit')
  })

  test('the commit-msg hook names its step, vendored or not', () => {
    const { run } = fixture(true)
    const adopter = run(hookBody(null, 'commit-msg'), { FAIL: 'npx' })
    expect(adopter.status).toBe(1)
    expect(lastLine(adopter.stderr)).toStartWith(
      'vinaya commit-msg: the message format step stopped this commit message'
    )
  })
})

describe('the helpers that only report', () => {
  for (const broken of ['progress', 'progress-later', 'record', 'cache']) {
    test(`a broken ${broken} helper leaves a push whose gates pass allowed`, () => {
      const { root, run } = fixture(true)
      const result = run(hookBody(VENDORED, 'pre-push'), { BROKEN: broken, PROGRESS_DIR: join(root, 'progress') })
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('all green')
    })
  }
})
