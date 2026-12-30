import { afterEach, describe, expect, it } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { coreCheckRegistry, installVinayaCheckRegistry } from './registry'

const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'apps', 'cli')
const INDEX = join(CLI_ROOT, 'src', 'index.ts')
const CHECK = join(dirname(fileURLToPath(import.meta.url)), 'check.ts')

let repoDir: string | undefined
let homeDir: string | undefined

afterEach(() => {
  if (repoDir) rmSync(repoDir, { recursive: true, force: true })
  if (homeDir) rmSync(homeDir, { recursive: true, force: true })
  repoDir = undefined
  homeDir = undefined
})

describe('a check stopped at its time limit', () => {
  it('prints its line, then that it gave no answer in time, and leaves the machine output as it was', async () => {
    repoDir = mkdtempSync(join(tmpdir(), 'vinaya-check-repo-'))
    homeDir = mkdtempSync(join(tmpdir(), 'vinaya-check-home-'))
    writeFileSync(join(repoDir, 'slow.sh'), '#!/bin/sh\nexec sleep 30\n')
    chmodSync(join(repoDir, 'slow.sh'), 0o755)
    writeFileSync(
      join(repoDir, 'vinaya.config.json'),
      JSON.stringify({ checks: { 'team/slow': { run: './slow.sh', scope: 'full', timeoutMs: 500 } } })
    )
    installVinayaCheckRegistry()
    const env = {
      ...process.env,
      HOME: homeDir,
      VINAYA_CHECK_EXCLUDE: coreCheckRegistry()
        .map((spec) => spec.name)
        .join(',')
    }
    const run = async (...flags: string[]) => {
      const proc = Bun.spawn(['bun', CHECK, '--all', '--local', ...flags], {
        cwd: repoDir,
        env,
        stdout: 'pipe',
        stderr: 'pipe'
      })
      const stdout = await new Response(proc.stdout).text()
      return { stdout, code: await proc.exited }
    }

    const human = await run()
    const lines = human.stdout.split('\n')
    const at = lines.findIndex((line) => /^✗ team\/slow: timeout \(\d+ms\)$/.test(line))
    expect(at).toBeGreaterThanOrEqual(0)
    expect(lines[at + 1]).toBe('    this check gave no answer within 0.5 seconds; this says nothing about the change')
    expect(human.code).toBe(1)

    const json = await run('--json')
    expect(json.stdout).not.toContain('gave no answer')
    const { data } = JSON.parse(json.stdout) as { data: { checks: { name: string }[] } }
    const slow = data.checks.find((c) => c.name === 'team/slow')
    expect(slow).toMatchObject({ name: 'team/slow', status: 'timeout', exitCode: null, errors: [] })
    expect(json.code).toBe(1)
  }, 30000)
})

describe('vinaya check — global-config checks stripping (Part 3, non-plan path)', () => {
  it("prints the global-config-ignored warning exactly once (regression: two independent loadConfigChecked() calls each fired stripGlobalChecks' console.error)", async () => {
    repoDir = mkdtempSync(join(tmpdir(), 'vinaya-check-repo-'))
    homeDir = mkdtempSync(join(tmpdir(), 'vinaya-check-home-'))
    mkdirSync(join(homeDir, '.vinaya'), { recursive: true })
    writeFileSync(
      join(homeDir, '.vinaya', 'config.json'),
      JSON.stringify({ checks: { 'myteam/global-lint': { run: 'x.ts', scope: 'full' } } }),
      'utf-8'
    )

    const proc = Bun.spawn(['bun', INDEX, 'check', '--all'], {
      cwd: repoDir,
      // Outside a test run the program records its exit, which reads the configuration the warning comes from.
      env: { ...process.env, NODE_ENV: 'production', HOME: homeDir },
      stdout: 'pipe',
      stderr: 'pipe'
    })
    await proc.exited
    const stderr = await new Response(proc.stderr).text()

    const matches = stderr.match(/registration in the global config is ignored/g) ?? []
    expect(matches).toHaveLength(1)
  }, 30000)

  it('also strips and warns on a global-config "principals" declaration — a trust decision must come from the repo-local, reviewed file', async () => {
    repoDir = mkdtempSync(join(tmpdir(), 'vinaya-check-repo-'))
    homeDir = mkdtempSync(join(tmpdir(), 'vinaya-check-home-'))
    mkdirSync(join(homeDir, '.vinaya'), { recursive: true })
    writeFileSync(
      join(homeDir, '.vinaya', 'config.json'),
      JSON.stringify({ principals: ['someone-not-actually-trusted-by-this-repo'] }),
      'utf-8'
    )

    const proc = Bun.spawn(['bun', INDEX, 'check', '--all'], {
      cwd: repoDir,
      // Outside a test run the program records its exit, which reads the configuration the warning comes from.
      env: { ...process.env, NODE_ENV: 'production', HOME: homeDir },
      stdout: 'pipe',
      stderr: 'pipe'
    })
    await proc.exited
    const stderr = await new Response(proc.stderr).text()

    expect(stderr).toContain('"principals" in the global config is ignored')
  }, 30000)
})
