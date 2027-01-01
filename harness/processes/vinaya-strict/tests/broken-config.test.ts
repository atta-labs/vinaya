/**
 * A broken settings file: the team's `vinaya.config.json`, the machine-wide
 * `~/.vinaya/config.json` and a person's `vinaya.config.local.json`. Every
 * case runs the real program in a child process with a scratch `HOME`, since
 * the machine-wide file's path is fixed from `homedir()` at first import.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { brokenSettingsMessage, publicBrokenSettingsMessage } from '../integration/config/compose'
import { spawnBudgetedAsync, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

const ROOT = join(import.meta.dir, '..', '..', '..', '..')
const CLI = join(ROOT, 'apps', 'cli', 'src', 'index.ts')
const PROCESS = join(ROOT, 'harness', 'processes', 'vinaya-strict')
const CHECK = join(PROCESS, 'checks', 'check.ts')
const COMMIT_MSG = join(PROCESS, 'gates', 'bin', 'commit-msg.ts')
const LOG_SEND = join(PROCESS, 'integration', 'bin', 'log-send.ts')
const COMPOSE = join(PROCESS, 'integration', 'config', 'compose.ts')
const DISPATCH = join(PROCESS, 'loops', 'dev-review', 'dispatch', 'dispatch.ts')

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

type World = { repo: string; home: string; bin: string; team: string; global: string; own: string }

function world(): World {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-broken-config-')))
  dirs.push(base)
  const repo = join(base, 'repo')
  const home = join(base, 'home')
  const bin = join(base, 'bin')
  for (const dir of [repo, join(home, '.vinaya'), bin]) mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '--quiet'], { cwd: repo })
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:test-owner/test-repo.git'], { cwd: repo })
  // No case may reach the real forge.
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'gh'), 0o755)
  return {
    repo,
    home,
    bin,
    team: join(repo, 'vinaya.config.json'),
    global: join(home, '.vinaya', 'config.json'),
    own: join(repo, 'vinaya.config.local.json')
  }
}

async function run(w: World, args: string[]) {
  const env: NodeJS.ProcessEnv = {
    ...stripVinayaEnv(process.env),
    HOME: w.home,
    PATH: `${w.bin}:${process.env.PATH}`,
    VINAYA_NO_DEFER: '1'
  }
  delete env.GITHUB_ACTIONS
  delete env.CI
  const result = await spawnBudgetedAsync([process.execPath, ...args], { cwd: w.repo, env })
  return { status: result.status, stdout: String(result.stdout), stderr: String(result.stderr) }
}

const errorLines = (stderr: string): string[] => stderr.split('\n').filter((line) => line.includes('is not a valid'))

const BROKEN: ReadonlyArray<{ file: 'team' | 'global' | 'own'; content: string; setting: string }> = [
  { file: 'team', content: '{ not json', setting: 'invalid JSON' },
  { file: 'team', content: '{"dispatch":{"agent":"gemini"}}', setting: 'dispatch.agent:' },
  { file: 'global', content: '{"reviewPolicy":{"maxRounds":"many"}}', setting: 'reviewPolicy.maxRounds:' },
  { file: 'own', content: '[]', setting: 'must be a JSON object' },
  { file: 'own', content: '{"factoryMode":"sometimes"}', setting: 'factoryMode is not valid' }
]

describe('a broken settings file stops a command', () => {
  for (const broken of BROKEN) {
    it(`${broken.file}: ${broken.content}`, async () => {
      const w = world()
      writeFileSync(w[broken.file], broken.content)
      const result = await run(w, [CLI, 'stats'])
      expect(result.status).toBe(1)
      const lines = errorLines(result.stderr)
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(w[broken.file])
      expect(lines[0]).toContain(broken.setting)
      expect(result.stderr).not.toContain('built-in defaults')
    })
  }

  it('stops on a broken machine-wide file even when the team file is good', async () => {
    const w = world()
    writeFileSync(w.team, '{}')
    writeFileSync(w.global, '{ not json')
    const result = await run(w, [CLI, 'doctrine', '--role', 'developer', '--print'])
    expect(result.status).toBe(1)
    expect(errorLines(result.stderr)[0]).toContain(w.global)
  })
})

describe('the commands that repair or report still run', () => {
  it('runs version and help', async () => {
    const w = world()
    writeFileSync(w.team, '{ not json')
    for (const args of [['version'], ['help'], ['stats', '--help']]) {
      const result = await run(w, [CLI, ...args])
      expect(result.status).toBe(0)
      expect(errorLines(result.stderr)).toEqual([])
    }
  })

  it('lists every broken file in the health report, in the words a command stops with', async () => {
    const w = world()
    writeFileSync(w.team, '{"dispatch":{"agent":"gemini"}}')
    writeFileSync(w.global, '{ not json')
    const stopped = await run(w, [CLI, 'stats'])
    const report = await run(w, [CLI, 'doctor', '--json'])
    const findings = JSON.parse(report.stdout).data.findings as Array<{ severity: string; message: string }>
    const said = findings.filter((f) => f.message.includes('is not a valid'))
    expect(said.map((f) => f.severity)).toEqual(['error', 'error'])
    expect(errorLines(stopped.stderr)[0]).toBe(`Error: ${said[0]?.message}`)
    expect(said[1]?.message).toContain(w.global)
  })

  it('runs upgrade and install past a broken machine-wide file, and writes nothing from a broken team file', async () => {
    const w = world()
    writeFileSync(w.global, '{ not json')
    // Install asks the forge client whether it is signed in, and creates labels through it.
    writeFileSync(join(w.bin, 'gh'), '#!/bin/sh\nexit 0\n')
    const installed = await run(w, [CLI, 'init', '--yes', '--agents=none'])
    expect(errorLines(installed.stderr)).toEqual([])
    expect(existsSync(w.team)).toBe(true)
    const upgraded = await run(w, [CLI, 'upgrade', '--dry-run'])
    expect(upgraded.status).toBe(0)

    writeFileSync(w.team, '{ not json')
    for (const args of [
      ['upgrade', '--dry-run'],
      ['init', '--yes']
    ]) {
      const result = await run(w, [CLI, ...args])
      expect(result.status).toBe(1)
      expect(errorLines(result.stderr)[0]).toContain(w.team)
    }
    expect(readFileSync(w.team, 'utf-8')).toBe('{ not json')
  })
})

describe('no hook and no check passes', () => {
  for (const file of ['team', 'global', 'own'] as const) {
    it(`refuses the commit message and every check with a broken ${file} file`, async () => {
      const w = world()
      writeFileSync(w[file], '{ not json')
      const message = join(w.repo, 'message')
      writeFileSync(message, 'Fix(cli): A good message\n')

      const commit = await run(w, [COMMIT_MSG, message])
      expect(commit.status).toBe(1)
      expect(errorLines(commit.stderr)[0]).toContain(w[file])

      const check = await run(w, [CHECK, '--all', '--local'])
      expect(check.status).toBe(1)
      const finding = JSON.parse(errorLines(check.stderr)[0] as string)
      expect(finding).toMatchObject({ schema: 1, check: 'config', severity: 'error' })
      expect(finding.message).toContain(w[file])
    })
  }

  it('fails a check process that reads the settings itself, in the check-error form', async () => {
    const w = world()
    writeFileSync(w.team, '{ not json')
    const script = join(dirname(w.repo), 'read.ts')
    writeFileSync(
      script,
      `import { loadConfig } from ${JSON.stringify(COMPOSE)}\nprocess.env.VINAYA_CHECK_NAME = 'my-check'\nloadConfig()\n`
    )
    const result = await run(w, [script])
    expect(result.status).toBe(1)
    const lines = result.stderr.trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] as string)).toMatchObject({ check: 'my-check', severity: 'error', file: w.team })
  })
})

// The `task run` engine's own stop and continuation are covered in `run-engine.test.ts`.
describe('a single dispatched agent', () => {
  it('is refused while a file is broken, and the repaired file is read again', async () => {
    const w = world()
    writeFileSync(w.team, '{}')
    const script = join(dirname(w.repo), 'run.ts')
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs'
import { loadConfig } from ${JSON.stringify(COMPOSE)}
import { dispatchRole } from ${JSON.stringify(DISPATCH)}
const own = ${JSON.stringify(w.own)}
loadConfig()
writeFileSync(own, '{ not json')
try {
  await dispatchRole('developer', 'claude', 'prompt', {})
} catch (error) {
  console.log((error as Error).message)
}
writeFileSync(own, '{}')
console.log(JSON.stringify(loadConfig()))
process.exit(0)
`
    )
    const result = await run(w, [script])
    expect(result.status).toBe(0)
    const [stopped, resumed] = result.stdout.trim().split('\n')
    expect(stopped).toContain(`${w.own} is not a valid`)
    expect(resumed).toBe('{}')
  })
})

describe('a refusal that other people read', () => {
  it('names a personal file and its setting and never quotes what the file holds', () => {
    const path = '/h/.vinaya/config.json'
    expect(publicBrokenSettingsMessage({ path, detail: 'a.b: expected number, got "s3cret"' })).toContain('`a.b`')
    for (const detail of ['a.b is not valid: "s3cret" is not true or false', 'invalid JSON: Unexpected "s3cret"']) {
      const message = publicBrokenSettingsMessage({ path, detail })
      expect(message).toContain(`${path} is not a valid Vinaya configuration`)
      expect(message).not.toContain('s3cret')
    }
    const team = { path: '/r/vinaya.config.json', detail: 'a.b: expected number' }
    expect(publicBrokenSettingsMessage(team)).toBe(brokenSettingsMessage(team))
  })
})

describe('log records', () => {
  it('keeps every written record while the file is broken', async () => {
    const w = world()
    const folder = join(w.home, '.vinaya', 'runtime', 'test-owner-test-repo', 'logs', 'test-owner-test-repo')
    const queue = join(w.home, '.vinaya', 'outbox', 'test-owner-test-repo')
    const files = [join(folder, '7.ndjson'), join(queue, '8.ndjson')]
    for (const file of files) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, '{"kept":true}\n')
    }
    writeFileSync(w.team, '{ not json')
    const result = await run(w, [LOG_SEND])
    expect(result.status).toBe(1)
    expect(errorLines(result.stderr)[0]).toContain(w.team)
    for (const file of files) expect(readFileSync(file, 'utf-8')).toBe('{"kept":true}\n')
    expect(existsSync(join(folder, '7.draining.ndjson'))).toBe(false)
  })
})

describe('an unknown key', () => {
  it('is accepted in all three files, as before', async () => {
    const w = world()
    writeFileSync(w.team, '{"somethingNew":1}')
    writeFileSync(w.global, '{"somethingElse":{"deeper":true}}')
    writeFileSync(w.own, '{"notASetting":"x"}')
    const message = join(w.repo, 'message')
    writeFileSync(message, 'Fix(cli): A good message\n')
    const result = await run(w, [COMMIT_MSG, message])
    expect(result.status).toBe(0)
    expect(errorLines(result.stderr)).toEqual([])
  })
})
