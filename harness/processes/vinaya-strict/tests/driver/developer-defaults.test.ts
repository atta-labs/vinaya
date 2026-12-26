import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import {
  boundedPushOutput,
  defaultBuildVendoredCliIfMissing,
  defaultCommitWorktree,
  pullRequestAddressFromCreateOutput,
  pullRequestAddressOfOutcome
} from '@harness/workflow/loops/dev-review/driver/developer-defaults.js'

const address = 'https://github.com/atta-labs/vinaya/pull/12'

describe('pullRequestAddressFromCreateOutput', () => {
  test('returns the last line when it is a pull request address', () => {
    expect(pullRequestAddressFromCreateOutput(`Creating pull request\n\n${address}\n`)).toBe(address)
    expect(pullRequestAddressFromCreateOutput(address)).toBe(address)
  })

  test('returns nothing for empty output, a bare number or a non-https line', () => {
    expect(pullRequestAddressFromCreateOutput('')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('12')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('http://github.com/o/r/pull/12')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput(`${address}\ndone`)).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('https://github.com/o/r')).toBeUndefined()
  })
})

describe('pullRequestAddressOfOutcome', () => {
  test('a posted open yields the address its create output ends in', () => {
    expect(pullRequestAddressOfOutcome({ kind: 'posted', output: `x\n${address}` })).toBe(address)
    expect(pullRequestAddressOfOutcome({ kind: 'posted', output: '12' })).toBeUndefined()
  })

  test('a confirmed (reconciled) open yields none', () => {
    expect(pullRequestAddressOfOutcome({ kind: 'confirmed' })).toBeUndefined()
  })
})

describe('boundedPushOutput findings', () => {
  const hook = [
    '✓ coherence: pass (3ms)',
    '✗ alpha: fail (12ms)',
    '    error: plain words with no marker at /Users/someone/x.ts',
    '    warning: second finding token=abc123',
    `    error: ${'z'.repeat(400)}`,
    '✓ beta: pass (1ms)',
    '(fail) suite > a test',
    'error: expect(received).toEqual(expected)'
  ].join('\n')

  test('keeps a failing check findings beside it in order, before other details, bounded and redacted', () => {
    const lines = boundedPushOutput(hook, 'failing').split('\n')
    expect(lines.slice(0, 3)).toEqual([
      '✗ alpha: fail (12ms)',
      '    error: plain words with no marker at ~/x.ts',
      '    warning: second finding <redacted>'
    ])
    expect(lines[3]?.length).toBeLessThanOrEqual(4 + 301)
    expect(lines[4]).toBe('(fail) suite > a test')
    expect(lines[5]).toBe('error: expect(received).toEqual(expected)')
    expect(lines.length).toBeLessThanOrEqual(40)
  })
})

describe("the controller's commit and build run with a short environment", () => {
  const CREDENTIALS = ['GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'VINAYA_LOG_TOKEN']
  const INLINE_OFF = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' }

  function withParentEnv(added: Record<string, string>, run: () => void): void {
    const saved = { ...process.env }
    for (const key of Object.keys(process.env)) if (key.startsWith('GIT_CONFIG_')) delete process.env[key]
    Object.assign(process.env, added)
    try {
      run()
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
      Object.assign(process.env, saved)
    }
  }

  for (const [name, inline] of [
    ['turned off in the parent GIT_CONFIG_ variables', INLINE_OFF],
    ['with no GIT_CONFIG_ variable set', {}]
  ] as const) {
    test(`short environment: no credential reaches the hook or the build, fsmonitor ${name}`, () => {
      const root = mkdtempSync(join(tmpdir(), 'commit-env-'))
      const worktree = join(root, 'repo')
      const out = (file: string) => join(root, file)
      const script = (path: string, body: string) => {
        writeFileSync(path, `#!/bin/sh\n${body}\n`)
        chmodSync(path, 0o755)
      }
      try {
        mkdirSync(join(worktree, 'apps', 'cli'), { recursive: true })
        mkdirSync(join(worktree, 'hooks'))
        const git = (...args: string[]) =>
          execFileSync('git', ['-C', worktree, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        git('init', '-q')
        writeFileSync(join(worktree, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }))
        writeFileSync(
          join(worktree, 'apps', 'cli', 'package.json'),
          JSON.stringify({
            name: '@attalabs/vinaya',
            bin: './dist/index.js',
            scripts: { build: `env > '${out('build-env')}'` }
          })
        )
        script(join(worktree, 'hooks', 'pre-commit'), `env > '${out('hook-env')}'\ngit status >/dev/null`)
        script(out('fsmonitor'), `echo started >> '${out('fsmonitor-started')}'`)
        git('config', 'user.name', 'Configured Name')
        git('config', 'user.email', 'configured@example.invalid')
        git('config', 'commit.gpgsign', 'false')
        git('config', 'core.hooksPath', 'hooks')
        git('config', 'core.fsmonitor', out('fsmonitor'))
        const credentials = Object.fromEntries(CREDENTIALS.map((key) => [key, 'invented-value']))
        withParentEnv({ ...credentials, ...inline, VINAYA_TASK: '8' }, () => {
          defaultBuildVendoredCliIfMissing(worktree)
          expect(defaultCommitWorktree(worktree, 'Chore: a commit').ok).toBe(true)
        })
        for (const file of ['hook-env', 'build-env']) {
          const names = readFileSync(out(file), 'utf8')
            .split('\n')
            .map((line) => line.split('=')[0])
          for (const key of CREDENTIALS) expect(names).not.toContain(key)
          expect(names).toContain('PATH')
          expect(names).toContain('VINAYA_TASK')
        }
        expect(existsSync(out('fsmonitor-started'))).toBe(false)
        expect(git('-c', 'core.fsmonitor=false', 'log', '-1', '--format=%an <%ae>').trim()).toBe(
          'Configured Name <configured@example.invalid>'
        )
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  }
})
