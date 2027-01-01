import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

/**
 * Every `harness/processes/vinaya-strict/checks/bin/*.ts` file must carry mode `100755` in the
 * git index. The source check runner starts these files directly, and
 * `posix_spawn` refuses a non-executable regular file with `EACCES`.
 */

const REPO_ROOT = join(import.meta.dir, '../../../..')

describe('every checks/bin executable carries mode 100755 in the git index', () => {
  it('git ls-files -s reports no non-executable entry', () => {
    const output = execFileSync('git', ['ls-files', '-s', 'harness/processes/vinaya-strict/checks/bin'], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    })
    const nonExecutable = output
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .filter((line) => !line.startsWith('100755'))
    expect(nonExecutable, output).toEqual([])
  })

  it('the source CLI executes a source check even beside an older unusable dist check (Issue #1036, O2)', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'vinaya-stale-check-'))
    try {
      for (const path of [
        'harness',
        'apps/cli/src',
        'apps/cli/package.json',
        'packages/typescript-config',
        'tsconfig.json'
      ]) {
        const target = join(scratch, path)
        mkdirSync(dirname(target), { recursive: true })
        cpSync(join(REPO_ROOT, path), target, {
          recursive: true,
          filter: (source) => !['node_modules', 'dist'].includes(basename(source))
        })
      }
      symlinkSync(join(REPO_ROOT, 'node_modules'), join(scratch, 'node_modules'), 'dir')
      const staleDistCheck = join(scratch, 'apps/cli/dist/checks/bin/check-pr-report-density.js')
      mkdirSync(dirname(staleDistCheck), { recursive: true })
      writeFileSync(staleDistCheck, 'throw new Error("stale dist check")\n')
      chmodSync(staleDistCheck, 0o000)
      utimesSync(staleDistCheck, new Date(0), new Date(0))
      const result = spawnSyncBudgeted(
        process.execPath,
        ['harness/processes/vinaya-strict/checks/check.ts', 'pr-report-density'],
        {
          cwd: scratch,
          encoding: 'utf8',
          env: {
            ...stripVinayaEnv(),
            PR_BODY: '## Scope\n\nSource execution.\n<!-- VINAYA:TIER:START -->\n**Tier:** 0\n<!-- VINAYA:TIER:END -->'
          }
        }
      )
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
      expect(result.stdout).toContain('pr-report-density: pass')
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})

describe('every built dist/checks/bin script loads under node and bun', () => {
  it('carries no __require.main and raises no uncaught error of any type', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'vinaya-built-checks-'))
    try {
      // Mirror the workspace layout so the built Surface check can link the
      // repository's dependencies when it replays a generated commit.
      const cli = join(scratch, 'apps/cli')
      symlinkSync(join(REPO_ROOT, 'node_modules'), join(scratch, 'node_modules'), 'dir')
      const build = spawnSyncBudgeted(
        'bun',
        ['scripts/build.ts', '--out', cli],
        { cwd: join(REPO_ROOT, 'apps/cli'), encoding: 'utf8', env: stripVinayaEnv() },
        100_000
      )
      expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0)
      const binDir = join(cli, 'dist/checks/bin')
      const files = readdirSync(binDir).filter((f) => f.endsWith('.js'))
      expect(files).toContain('verify-dispatch.js')
      for (const file of files) {
        const path = join(binDir, file)
        expect(readFileSync(path, 'utf8'), `${file} carries __require.main`).not.toContain('__require.main')
        for (const runtime of ['node', 'bun']) {
          // A script started with no arguments runs its body against closed stdin; only an uncaught
          // error is under test, so the exit status is not asserted.
          // The verification tools bundled for the finding counts run a full repository sweep when
          // started as a script, so they are only imported: that still raises any load-time error.
          const importOnly = file === 'verify-docs.js' || file === 'verify-coherence.js'
          const result = spawnSyncBudgeted(
            runtime,
            importOnly
              ? runtime === 'node'
                ? ['--input-type=module', '-e', `await import(${JSON.stringify(path)})`]
                : ['-e', `await import(${JSON.stringify(path)})`]
              : [path],
            {
              cwd: REPO_ROOT,
              encoding: 'utf8',
              input: '',
              // On a task branch the Surface check rebuilds the package to replay a generated commit, which takes
              // longer than a load check may. Judged as `main` it loads the same code and ends.
              env: {
                ...stripVinayaEnv(),
                ...(file === 'check-surface-scope.js' ? { BRANCH: 'main' } : {})
              }
            },
            30000
          )
          // Each runtime ends the report of an uncaught error, of any type, with a line naming its version.
          expect(`${result.stderr}`, `${file} under ${runtime}`).not.toMatch(/^(Node\.js v|Bun v)\d+\./m)
          expect(result.stderr, `${file} under ${runtime}`).not.toMatch(
            /ERR_MODULE_NOT_FOUND|Cannot find (module|package)|Module not found/
          )
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 300000)
})
