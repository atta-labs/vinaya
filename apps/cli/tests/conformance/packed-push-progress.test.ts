import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beginProgressSession } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import { progressObserverEntry } from '@harness/workflow/tools/programs'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

// The hook's progress helper and the driver's progress observer, run from a packed install: the tarball `bun pm
// pack` makes from the built package (its `files` allowlist ships `dist`, never `src`), unpacked as an installed
// dependency beside its declared runtime dependencies. Nothing here reaches a source path.

const CLI = join(import.meta.dir, '..', '..')
const TASK = 3

let base: string
let installed: string
let manifest: { bin: Record<string, string> }
const savedEnv = new Map<string, string | undefined>()
const setEnv = (key: string, value: string) => {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
  process.env[key] = value
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'packed-push-progress-'))
  const env = stripVinayaEnv()
  const stage = join(base, 'stage')
  for (const script of ['scripts/build.ts', 'scripts/bundle-doctrine.ts']) {
    const built = spawnSyncBudgeted('bun', [script, '--out', stage], { cwd: CLI, env, encoding: 'utf8' }, 60_000)
    if (built.status !== 0) throw new Error(`${script} failed:\n${built.stdout}${built.stderr}`)
  }
  const out = join(base, 'pack')
  mkdirSync(out)
  const packed = spawnSyncBudgeted(
    'npm',
    ['pack', '--json', '--ignore-scripts', '--pack-destination', out],
    { cwd: stage, env, encoding: 'utf8' },
    60_000
  )
  if (packed.status !== 0) throw new Error(`pack failed:\n${packed.stdout}${packed.stderr}`)
  const filename = (JSON.parse(packed.stdout) as { filename: string }[])[0]?.filename
  if (!filename) throw new Error(`pack reported no tarball:\n${packed.stdout}`)
  const tarball = join(out, filename)
  const extract = join(base, 'extract')
  mkdirSync(extract)
  spawnSyncBudgeted('tar', ['-xzf', tarball, '-C', extract], { env, encoding: 'utf8' })
  const modules = join(base, 'install', 'node_modules')
  mkdirSync(join(modules, '@attalabs'), { recursive: true })
  installed = join(modules, '@attalabs', 'vinaya')
  renameSync(join(extract, 'package'), installed)
  manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  // Supply the packed install with the same private SDK and dependencies as the build.
  renameSync(join(stage, 'node_modules'), join(installed, 'node_modules'))
  setEnv('VINAYA_RUNTIME_DIR', join(base, 'runtime'))
  setEnv('VINAYA_PROCESS_REGISTRY_DIR', join(base, 'registry'))
}, 120_000)

afterAll(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (base) rmSync(base, { recursive: true, force: true })
})

describe('progress from a packed install', () => {
  it('ships the hook helper and the observer as built entrypoints, and no source', () => {
    expect(existsSync(join(installed, 'src'))).toBe(false)
    expect(manifest.bin['vinaya-push-progress']).toBe('dist/lib/pre-push-progress-dir.js')
    expect(manifest.bin['vinaya-push-progress-observer']).toBe('dist/lib/push-progress-observer.js')
    expect(existsSync(join(installed, 'dist', 'lib', 'pre-push-progress-dir.js'))).toBe(true)
    expect(existsSync(join(installed, 'dist', 'lib', 'push-progress-observer.js'))).toBe(true)
    expect(progressObserverEntry(installed)).toEqual({
      command: 'node',
      args: [join(installed, 'dist', 'lib', 'push-progress-observer.js')]
    })
  })

  it('the packed hook helper and the packed observer start and write progress into the driver log', async () => {
    const work = join(base, 'work')
    mkdirSync(work)
    execFileSync('git', ['init', '-q', work])
    const logPath = join(base, 'runtime', 'tasks-execution', String(TASK), 'output', 'driver.log')
    const session = await beginProgressSession({
      runDir: join(base, 'runtime', 'engine-runs', String(TASK)),
      task: TASK,
      worktreePath: work,
      logPath,
      observer: { entry: progressObserverEntry(installed) }
    })
    expect(session.dir).not.toBeNull()
    const helper = join(installed, manifest.bin['vinaya-push-progress'] as string)
    // No ambient `VINAYA_*` or git key: only the runtime directory and registry this test hands down.
    const env: NodeJS.ProcessEnv = {
      ...stripVinayaEnv(),
      VINAYA_RUNTIME_DIR: join(base, 'runtime'),
      VINAYA_PROCESS_REGISTRY_DIR: join(base, 'registry')
    }
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
    const on = spawnSyncBudgeted('node', [helper, 'dir'], { cwd: work, env, encoding: 'utf8' })
    expect(on.stdout).toBe('on\n')
    expect(on.status).toBe(0)
    const started = String(Math.floor(Date.now() / 1000))
    const record = spawnSyncBudgeted('node', [helper, 'check', 'lint', 'pass', started], {
      cwd: work,
      env,
      encoding: 'utf8'
    })
    expect({ status: record.status, stdout: record.stdout, stderr: record.stderr }).toEqual({
      status: 0,
      stdout: '',
      stderr: ''
    })
    const deadline = Date.now() + 10_000
    while (!(existsSync(logPath) && readFileSync(logPath, 'utf8').includes('check lint')) && Date.now() < deadline)
      await Bun.sleep(100)
    await session.end()
    expect(readFileSync(logPath, 'utf8')).toMatch(/ {2}push progress: check lint ✓, \d+(\.\d+)? (ms|s)/)
  }, 60_000)
})
