// The pre-push hook's push mode: storage pushes (no tests) are allowed only
// while no pull request is open, and a forge read that fails refuses them.
import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { PUSH_MODE_MARKER, resolvePushMode, storageMarkerText } from './pre-push-mode-logic'
import { resolveRemoteBase } from '@harness/kernel/connectors/git/remote-base'

const never = () => {
  throw new Error('the forge must not be asked outside a storage push')
}

const alive = () => true
const dead = () => false
const marker = (over: Partial<{ runId: string; branch: string; pid: number }> = {}) =>
  storageMarkerText({ runId: 'run-1', branch: 'task/x', pid: 4242, ...over })

describe('resolvePushMode', () => {
  it('no mode named and no marker is the default push, with no forge read', () => {
    expect(
      resolvePushMode({ envMode: undefined, marker: null, branch: 'b', isPidAlive: alive, openPullRequests: never })
    ).toEqual({ ok: true, mode: 'default' })
  })

  it('the environment names a ready push over a marker', () => {
    expect(
      resolvePushMode({
        envMode: 'ready',
        marker: marker(),
        branch: 'task/x',
        isPidAlive: alive,
        openPullRequests: never
      })
    ).toEqual({ ok: true, mode: 'ready' })
  })

  it("a live run's marker on its own task branch with no pull request open is a storage push", () => {
    expect(
      resolvePushMode({
        envMode: undefined,
        marker: marker(),
        branch: 'task/x',
        isPidAlive: alive,
        openPullRequests: () => 0
      })
    ).toEqual({ ok: true, mode: 'storage' })
  })

  it('a marker whose run process is gone (a crash, a finished run) is ignored: the push runs the tests', () => {
    expect(
      resolvePushMode({
        envMode: undefined,
        marker: marker(),
        branch: 'task/x',
        isPidAlive: dead,
        openPullRequests: never
      })
    ).toEqual({ ok: true, mode: 'default' })
  })

  it('a marker for another branch, a non-task branch, or the old plain line is ignored', () => {
    for (const [text, branch] of [
      [marker({ branch: 'task/y' }), 'task/x'],
      [marker({ branch: 'feature' }), 'feature'],
      ['storage\n', 'task/x']
    ] as const) {
      expect(
        resolvePushMode({ envMode: undefined, marker: text, branch, isPidAlive: alive, openPullRequests: never })
      ).toEqual({ ok: true, mode: 'default' })
    }
  })

  it('the environment alone never turns on storage mode', () => {
    expect(
      resolvePushMode({
        envMode: 'storage',
        marker: null,
        branch: 'task/x',
        isPidAlive: alive,
        openPullRequests: never
      })
    ).toEqual({ ok: true, mode: 'default' })
  })

  it('a storage push is refused while a pull request is open', () => {
    const resolved = resolvePushMode({
      envMode: undefined,
      marker: marker(),
      branch: 'task/x',
      isPidAlive: alive,
      openPullRequests: () => 1
    })
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.reason).toContain('a pull request is open for task/x')
  })

  it('a storage push is refused when the forge cannot say', () => {
    const resolved = resolvePushMode({
      envMode: undefined,
      marker: marker(),
      branch: 'task/x',
      isPidAlive: alive,
      openPullRequests: () => {
        throw new Error('gh: not logged in')
      }
    })
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.reason).toContain('gh: not logged in')
  })

  it('an unknown mode reads as the default', () => {
    expect(
      resolvePushMode({ envMode: 'turbo', marker: 'nope', branch: 'b', isPidAlive: alive, openPullRequests: never })
    ).toEqual({ ok: true, mode: 'default' })
  })
})

describe('a draft and stored work', () => {
  const script = join(import.meta.dir, 'pre-push-mode.ts')
  const branch = 'task/x'
  const draft = { number: 1, isDraft: true }
  const open = { number: 2, isDraft: false }

  /** Runs the hook's own program on a live run's marker, with a `gh` that answers only the fields it is asked for. */
  function runHook(answer: unknown) {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-push-mode-'))
    try {
      const env: NodeJS.ProcessEnv = { ...stripVinayaEnv(), PATH: `${root}:${process.env.PATH ?? ''}` }
      for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, stdio: 'pipe' })
      git('init', '--quiet', '-b', branch)
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--no-verify', '--allow-empty', '-m', 'x')
      mkdirSync(join(root, '.git', 'vinaya'), { recursive: true })
      writeFileSync(join(root, '.git', PUSH_MODE_MARKER), storageMarkerText({ runId: 'r', branch, pid: process.pid }))
      const gh = `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args.includes('--jq')) process.exit(2)
const fields = args[args.indexOf('--json') + 1].split(',')
const answer = ${JSON.stringify(answer)}
const only = (pr) => Object.fromEntries(fields.filter((f) => f in pr).map((f) => [f, pr[f]]))
console.log(JSON.stringify(Array.isArray(answer) ? answer.map(only) : answer))
`
      writeFileSync(join(root, 'gh'), gh)
      chmodSync(join(root, 'gh'), 0o755)
      const run = spawnSyncBudgeted(process.execPath, [script], { cwd: root, env, encoding: 'utf8' })
      return { status: run.status, mode: run.stdout.trim(), reason: run.stderr }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  const refused = (answer: unknown) => {
    const run = runHook(answer)
    expect(run.status).toBe(1)
    return run.reason
  }

  it("allows the driver's stored push with a draft", () => {
    expect(runHook([draft])).toMatchObject({ status: 0, mode: 'storage' })
  })

  it('refuses it with an open pull request', () => {
    expect(refused([open])).toContain(`a pull request is open for ${branch}`)
  })

  it('refuses it with both', () => {
    expect(refused([draft, open])).toContain(`a pull request is open for ${branch}`)
  })

  it('refuses it with an entry that does not say whether it is a draft', () => {
    expect(refused([{ number: 3 }])).toContain(`a pull request is open for ${branch}`)
  })

  it('refuses it when the answer is no list', () => {
    expect(refused({ number: 0 })).toContain('gh answered')
  })
})

describe('resolveRemoteBase', () => {
  it('a ready push names its base with VINAYA_PUSH_BASE', () => {
    const before = { base: process.env.VINAYA_PUSH_BASE, mode: process.env.VINAYA_PUSH_MODE }
    process.env.VINAYA_PUSH_BASE = 'origin/some-base'
    try {
      process.env.VINAYA_PUSH_MODE = 'ready'
      expect(resolveRemoteBase('/nonexistent')).toBe('origin/some-base')
      // Outside a ready push the variable redirects nothing.
      delete process.env.VINAYA_PUSH_MODE
      expect(resolveRemoteBase('/nonexistent')).not.toBe('origin/some-base')
    } finally {
      for (const [key, value] of [
        ['VINAYA_PUSH_BASE', before.base],
        ['VINAYA_PUSH_MODE', before.mode]
      ] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})
