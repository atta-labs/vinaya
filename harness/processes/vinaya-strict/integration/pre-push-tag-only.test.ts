import { describe, expect, test } from 'bun:test'
import type { AgentVendor } from '@harness/kernel/adapters/agents/agent-vendors.js'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture.js'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildInitOps, governedPrePushHook } from './artifacts.js'
import { programFile } from '../tools/programs.js'

// The self-hosted pre-push hook stops before the Vinaya checks on a tag-only push of already-pushed commits; the
// adopter hook does not carry that step.

const prePush = (selfHost: Parameters<typeof buildInitOps>[0]['selfHost']): string => {
  const op = buildInitOps({
    owner: 'acme',
    repo: 'widget',
    hookDir: '.husky',
    selfHost,
    ciSetup: null,
    agents: new Set<AgentVendor>()
  }).find((candidate) => candidate.kind === 'managed-block' && candidate.path.endsWith('/pre-push'))
  if (op?.kind !== 'managed-block') throw new Error('no pre-push hook generated')
  return op.body
}

const PROGRAM = 'harness/kernel/gates/ring0-hooks/pre-push/tag-only-push.ts'

describe('the generated pre-push hook and a tag-only push', () => {
  test('the self-hosted hook exports refs before the tag-only step, then checks and typecheck', () => {
    const body = prePush({ dir: 'apps/cli', bin: 'apps/cli/dist/index.js' })
    const capture = body.indexOf('VINAYA_PUSH_REFS="$(cat)"')
    const exported = body.indexOf('export VINAYA_PUSH_REFS')
    const checks = body.indexOf('--all --local')
    const step = body.indexOf(`bun ${PROGRAM}`)
    const storage = body.indexOf('if [ "$VINAYA_PUSH_MODE" = "storage" ]')
    const typecheck = body.indexOf('bunx turbo typecheck --affected')
    expect(capture).toBeGreaterThan(body.indexOf('export VINAYA_PUSH_MODE'))
    expect(exported).toBeGreaterThan(capture)
    expect(step).toBeGreaterThan(exported)
    expect(checks).toBeGreaterThan(step)
    expect(storage).toBeGreaterThan(checks)
    expect(typecheck).toBeGreaterThan(storage)
    expect(body).toContain('tag-only push of already-pushed commits — no checks, no typecheck, no tests')
  })

  test('the governed self-hosted hook runs every step, the tag-only one included, from a built program', () => {
    const hook = governedPrePushHook({ dir: 'apps/cli', bin: 'apps/cli/dist/index.js' })
    expect(hook).not.toMatch(/\bbun harness\//)
    expect(hook).toContain(programFile('tag-only-push'))
    expect(hook).toContain(programFile('ready-policy'))
  })

  test('the adopter hook does not', () => {
    const body = prePush(null)
    expect(body).not.toContain('tag-only-push')
    expect(body).not.toContain('already-pushed commits')
    expect(body.indexOf('export VINAYA_PUSH_REFS')).toBeGreaterThan(body.indexOf('VINAYA_PUSH_REFS="$(cat)"'))
    expect(body.indexOf('--all --local')).toBeGreaterThan(body.indexOf('export VINAYA_PUSH_REFS'))
  })

  test('the executed hook skips failing checks only for qualifying tags and preserves downstream order', () => {
    const root = mkdtempSync(join(tmpdir(), 'pre-push-tag-only-'))
    try {
      const bin = join(root, 'bin')
      mkdirSync(bin)
      const env = stripVinayaEnv()
      for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
      Object.assign(env, {
        HOME: root,
        XDG_CONFIG_HOME: root,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.test',
        GIT_COMMITTER_NAME: 'fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.test',
        REAL_BUN: process.execPath,
        TAG_PROGRAM: resolve(import.meta.dir, '../../../kernel/gates/ring0-hooks/pre-push/tag-only-push.ts'),
        CALLS: join(root, 'calls'),
        PATH: `${bin}:${env.PATH}`
      })
      const git = (...args: string[]) => {
        const result = spawnSyncBudgeted(
          'git',
          ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args],
          { cwd: root, env, encoding: 'utf8' }
        )
        if (result.status !== 0) throw new Error(result.stderr)
        return result.stdout.trim()
      }
      git('init', '-b', 'main')
      git('commit', '--allow-empty', '-m', 'reached')
      git('update-ref', 'refs/remotes/origin/main', 'HEAD')
      git('tag', '-a', 'reached', '-m', 'release')
      const reached = git('rev-parse', 'reached')
      git('commit', '--allow-empty', '-m', 'unreached')
      const unreached = git('rev-parse', 'HEAD')
      writeFileSync(
        join(bin, 'bun'),
        `#!/bin/sh
case "$1" in
  *pre-push-progress-dir.ts) exit 0 ;;
  *pre-push-changed-files.ts) echo changed.ts ;;
  *pre-push-mode.ts) echo mode >> "$CALLS"; echo "$PUSH_MODE" ;;
  *tag-only-push.ts) echo tag >> "$CALLS"; exec "$REAL_BUN" "$TAG_PROGRAM" ;;
  *checks/check.ts) echo checks >> "$CALLS"; [ "$VINAYA_HOST" = hook ] || exit 9; exit "$CHECK_STATUS" ;;
  *pre-push-ready-policy.ts) echo policy >> "$CALLS"; echo deferred ;;
  *) echo "unexpected bun invocation: $*" >&2; exit 99 ;;
esac
`,
        { mode: 0o755 }
      )
      writeFileSync(
        join(bin, 'bunx'),
        `#!/bin/sh
case "$1" in
  biome) echo biome >> "$CALLS" ;;
  turbo) echo typecheck >> "$CALLS" ;;
  *) exit 99 ;;
esac
`,
        { mode: 0o755 }
      )
      writeFileSync(
        join(root, 'pre-push'),
        `#!/bin/sh\n${prePush({ dir: 'apps/cli', bin: 'apps/cli/dist/index.js' })}\n`
      )
      const run = (refs: string, status: number, mode = 'default') => {
        writeFileSync(join(root, 'calls'), '')
        const result = spawnSyncBudgeted('sh', ['pre-push'], {
          cwd: root,
          env: { ...env, CHECK_STATUS: String(status), PUSH_MODE: mode },
          encoding: 'utf8',
          input: refs
        })
        return { ...result, calls: readFileSync(join(root, 'calls'), 'utf8').trim().split('\n') }
      }
      const zero = '0'.repeat(40)
      const tag = (sha: string) => `refs/tags/release ${sha} refs/tags/release ${zero}\n`
      const branch = `refs/heads/main ${unreached} refs/heads/main ${zero}\n`
      const tags = run(tag(reached), 1)
      expect(tags.status).toBe(0)
      expect(tags.stdout).toBe(
        'vinaya pre-push: tag-only push of already-pushed commits — no checks, no typecheck, no tests\n'
      )
      expect(tags.calls).toEqual(['biome', 'mode', 'tag'])
      for (const refs of [tag(unreached), branch, `${tag(reached)}${branch}`, '']) {
        const refused = run(refs, 1)
        expect(refused.status).toBe(1)
        expect(refused.stdout).not.toContain('tag-only push')
        expect(refused.calls).toEqual(['biome', 'mode', 'tag', 'checks'])
        for (const mode of ['default', 'ready', 'storage']) {
          const passed = run(refs, 0, mode)
          expect(passed.status).toBe(0)
          expect(passed.calls).toEqual(
            mode === 'storage'
              ? ['biome', 'mode', 'tag', 'checks']
              : ['biome', 'mode', 'tag', 'checks', 'typecheck', 'policy']
          )
          expect(passed.stdout).toContain(mode === 'storage' ? 'storage push' : 'tests deferred to required CI')
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)
})
