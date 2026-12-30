import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { BUILT_PROCESS_FOLDER, PROGRAMS, processFolderFor, programFile } from '@harness/workflow/tools/programs'

// The Engine runner, run from an installed package: the package's programs built into a temporary folder (never the
// workspace's `dist/`), assembled there as an installed package with its
// `package.json`, the build's output, the process files the packaging script ships and its declared runtime
// dependencies beside it — and the built runner dry-run from another git repository. Nothing here reaches a source
// path of this checkout at run time.

const CLI = join(import.meta.dir, '..')
const REPO = join(CLI, '..', '..')
const PROCESS_FOLDER = join(REPO, 'harness', 'processes', 'vinaya-strict')

let base: string
let installed: string
let dryRun: { status: number; stdout: string; stderr: string }

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'engine-runner-install-')))
  const env = stripVinayaEnv()
  const modules = join(base, 'install', 'node_modules')
  installed = join(modules, '@attalabs', 'vinaya')
  mkdirSync(installed, { recursive: true })
  const built = spawnSyncBudgeted(
    'bun',
    ['scripts/build.ts', '--out', installed],
    { cwd: CLI, env, encoding: 'utf8' },
    300_000
  )
  if (built.status !== 0) throw new Error(`build failed:\n${built.stdout}\n${built.stderr}`)
  // The build links the package and its Log SDK to one zod. npm gives each a copy of its own in a project that
  // already has another zod version, so the SDK's link becomes a real copy of that folder.
  const sdkZod = join(installed, 'node_modules', '@attalabs', 'vinaya-log-sdk', 'node_modules', 'zod')
  const sharedZod = realpathSync(sdkZod)
  rmSync(sdkZod)
  cpSync(sharedZod, sdkZod, { recursive: true })
  const shipped = spawnSyncBudgeted(
    'bun',
    ['scripts/bundle-doctrine.ts', '--out', installed],
    { cwd: CLI, env, encoding: 'utf8' },
    60_000
  )
  if (shipped.status !== 0) throw new Error(`bundle-doctrine failed:\n${shipped.stdout}\n${shipped.stderr}`)
  const other = join(base, 'other')
  mkdirSync(other)
  spawnSyncBudgeted('git', ['init', '--quiet'], { cwd: other, env, encoding: 'utf8' })
  dryRun = spawnSyncBudgeted(
    'bun',
    [join(installed, 'dist', 'programs', 'run-engine.js'), '--task', '1', '--agent', 'claude', '--dry-run'],
    {
      cwd: other,
      env: {
        ...env,
        VINAYA_RUNTIME_DIR: join(base, 'runtime'),
        VINAYA_PROCESS_REGISTRY_DIR: join(base, 'registry')
      },
      encoding: 'utf8'
    },
    60_000
  )
}, 420_000)

afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true })
})

describe('the Engine runner from an installed package', () => {
  it('gives the package and its Log SDK a zod each', () => {
    const zodOf = (packageFolder: string): string =>
      realpathSync(createRequire(join(packageFolder, 'package.json')).resolve('zod'))
    expect(zodOf(join(installed, 'node_modules', '@attalabs', 'vinaya-log-sdk'))).not.toBe(zodOf(installed))
  })

  it('dry-runs from another repository:the process line with the checkout digest, then the flow v2 steps', () => {
    expect(dryRun.status, dryRun.stderr).toBe(0)
    const lines = dryRun.stdout.split('\n')
    const checkout = loadProcess(PROCESS_FOLDER)
    expect(checkout.flowKey).toBe('v2')
    expect(lines[0]).toBe(`process ${checkout.identity.id}@${checkout.identity.version} digest ${checkout.digest}`)
    const steps = (parse(readFileSync(checkout.flowPath, 'utf8')) as { steps: { id: string; type: string }[] }).steps
    const stepLines = lines.filter((line) => line.startsWith('step '))
    expect(stepLines.map((line) => line.split(' ').slice(1, 3).join(' '))).toEqual(
      steps.map((step) => `${step.id} ${step.type}`)
    )
  })

  it('carries the command line entry and the built runner, wrapper, bridge and check program', () => {
    expect(existsSync(join(installed, 'dist', 'index.js'))).toBe(true)
    for (const name of ['run-engine', 'supervised-command', 'dev-bridge', 'check']) {
      const program = PROGRAMS.get(name)
      expect(program, name).toBeDefined()
      expect(existsSync(join(installed, program!.built)), program!.built).toBe(true)
    }
  })

  it('names the built runner and the shipped process folder for that install, off source', () => {
    expect(programFile('run-engine', installed, false)).toBe(join(installed, 'dist', 'programs', 'run-engine.js'))
    expect(processFolderFor(installed, false)).toBe(join(installed, BUILT_PROCESS_FOLDER))
    expect(loadProcess(processFolderFor(installed, false)).digest).toBe(loadProcess(PROCESS_FOLDER).digest)
  })

  it('names the checkout source from source, even beside a built copy', () => {
    expect(programFile('run-engine', installed, true)).toBe(
      join(REPO, 'harness', 'processes', 'vinaya-strict', 'bin', 'run-engine.ts')
    )
    expect(processFolderFor(installed, true)).toBe(PROCESS_FOLDER)
  })
})
