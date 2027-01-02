import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { CustomEventDeclarationsSchema } from '@attalabs/vinaya-log-sdk/custom'
import { z } from 'zod'
import { resolveChecks } from '../gates/checks/resolver'
import { emitCustomEvent } from '../log/client/log-custom.js'
import { realLogSyncDeps } from '../log/client/log-sync.js'
import { resolveLogDestinationFrom } from '../log/log-sink.js'
import { resetRuntimeDirCache, RUNTIME_DIR_ENV_KEY, runtimeDirForRepo, runtimeDirForRepoAsync } from '../run-paths.js'
import { resolveStatsPlace } from '../telemetry/statistics-live'
import { createConfigLoader, InvalidConfigError } from './loader/config-loader.js'
import {
  type ConfigProvider,
  installConfigProvider,
  loadDefaultBranchSettings,
  loadSettings,
  readSettingsIfValid,
  uninstallConfigProvider
} from './loader/config-provider.js'
import { KERNEL_CHECK_ENTRY_FIELDS, kernelConfigFragment } from './schema/config-schema'

const schema = z.object(
  kernelConfigFragment({
    agentVendors: ['claude', 'codex'] as const satisfies readonly [string, ...string[]],
    hookBlockPrefixes: ['.husky/'],
    logEvents: CustomEventDeclarationsSchema,
    checkEntryFields: KERNEL_CHECK_ENTRY_FIELDS
  })
)

const REPO = { owner: 'acme', repo: 'widgets' }
const ONE_ERROR = 'is not usable'

const full = {
  runtimeDir: '/var/lib/runs',
  logs: { url: 'https://log.example.com', headers: { 'x-team': 'a' } },
  checks: { 'team/one': { run: 'true', scope: 'diff' } }
}
const own = { runtimeDir: '/elsewhere', logs: { url: 'https://mine.example.com' }, checks: {} }

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

let previous: ConfigProvider | null
let cwd: string
let handed: string | undefined
beforeEach(() => {
  previous = uninstallConfigProvider()
  cwd = process.cwd()
  handed = process.env[RUNTIME_DIR_ENV_KEY]
  delete process.env[RUNTIME_DIR_ENV_KEY]
  resetRuntimeDirCache()
})
afterEach(() => {
  process.chdir(cwd)
  if (handed !== undefined) process.env[RUNTIME_DIR_ENV_KEY] = handed
  resetRuntimeDirCache()
  uninstallConfigProvider()
  if (previous) installConfigProvider(previous)
})

/** A repository holding `team` as its settings file, with the kernel's loader installed over it. */
function enter(team: string, mine?: object): { home: string } {
  const root = mkdtempSync(join(tmpdir(), 'settings-readers-'))
  roots.push(root)
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  mkdirSync(repo)
  execFileSync('git', ['init', '-q'], { cwd: repo })
  writeFileSync(join(repo, 'vinaya.config.json'), team)
  if (mine) writeFileSync(join(repo, 'vinaya.config.local.json'), JSON.stringify(mine))
  const loader = createConfigLoader({
    schema,
    localFileName: 'vinaya.config.json',
    homeDir: home,
    globalFileName: 'config.json',
    globalOnlyKeys: [],
    invalidMessage: (path) => `${path} ${ONE_ERROR}`,
    trustAnchorFallbackWarning: (why) => why,
    probeRefVariable: 'UNUSED_PROBE_REF'
  })
  const branch = () => loader.parseTrustAnchorContent(Buffer.from(team).toString('base64'))
  installConfigProvider({
    homeDir: home,
    loadConfig: () => loader.loadConfig(),
    loadTrustAnchorConfig: branch,
    loadTrustAnchorConfigAsync: async () => branch()
  })
  process.chdir(repo)
  return { home }
}

const asFull = {
  destination: { kind: 'server', url: 'https://log.example.com', headers: { 'x-team': 'a' } },
  runFolder: () => '/var/lib/runs',
  checks: ['team/one']
}
const asEmpty = {
  destination: { kind: 'folder', folder: '/default/logs' },
  runFolder: (home: string) => join(home, 'runtime', 'acme-widgets'),
  checks: [] as string[]
}

const worlds: Array<[string, object, object | undefined, typeof asFull | typeof asEmpty]> = [
  ['a full file', full, undefined, asFull],
  ['an empty file', {}, undefined, asEmpty],
  ['an own file', full, own, asFull],
  ['a locked setting', { ...full, hardSettings: ['logs', 'runtimeDir', 'checks'] }, own, asFull]
]

describe('log destination, run folder and check entries resolve as before on the four fixtures', () => {
  test.each(worlds)('%s', (_label, team, mine, expected) => {
    const { home } = enter(JSON.stringify(team), mine)
    for (const unattended of [false, true]) {
      expect(
        resolveLogDestinationFrom({
          localSettings: loadSettings(),
          trustAnchorSettings: loadDefaultBranchSettings(),
          unattended,
          env: {},
          defaultFolder: '/default/logs'
        })
      ).toEqual(expected.destination as ReturnType<typeof resolveLogDestinationFrom>)
    }
    expect(runtimeDirForRepo(REPO)).toBe(expected.runFolder(home))
    expect(resolveChecks([], loadSettings()).resolved.map((check) => check.name)).toEqual(expected.checks)
  })
})

const KERNEL = resolve(import.meta.dir, '..')
const ROOT = resolve(KERNEL, '../..')

/** The sources of the Log, telemetry, run folders and check running. */
function movedSources(): string[] {
  const folders = ['log', 'telemetry', 'gates/checks'].map((name) => join(KERNEL, name))
  const bins = join(ROOT, 'harness/processes/vinaya-strict/integration/bin')
  const sources = (folder: string) =>
    readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .map((file) => join(folder, file))
  return [
    ...folders.flatMap(sources),
    ...sources(bins).filter((file) => /\/log-[a-z]+\.ts$/.test(file)),
    join(KERNEL, 'run-paths.ts'),
    join(KERNEL, 'isolation/trial.ts'),
    join(KERNEL, 'adapters/code-host/github/gh-path.ts'),
    join(KERNEL, 'gates/ring0-hooks/pre-push/pre-push-failed-tests.ts')
  ]
}

/** A file that names the settings file to open it, takes a loaded configuration itself, or reads one of its fields. */
const READS_BY_ITSELF = [
  /(['"`])vinaya\.config\.json\1/,
  /(?<!settingsFrom\()\b(loadConfig|readConfigIfValid|loadTrustAnchorConfig(Async)?)\(/,
  /\b[cC]onfig\??\.(logs|runtimeDir|checks)\b/
]

/** The Log SDK's own reader, which opens and parses the file itself. */
const READS_THROUGH_LOG_SDK = [/\b(resolveSettings|sdkResolveSettings)\b/]

/** The moved sources whose code, comments aside, matches one of the patterns. */
function sourcesMatching(patterns: RegExp[]): string[] {
  const found = movedSources().filter((file) => {
    const code = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
      .join('\n')
    return patterns.some((pattern) => pattern.test(code))
  })
  return found.map((file) => relative(ROOT, file)).sort()
}

test('a source scan finds only the two hash readers reading the file themselves', () => {
  expect(sourcesMatching(READS_BY_ITSELF)).toEqual([
    'harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests.ts',
    'harness/kernel/log/run-recorder.ts'
  ])
})

// Records are written and sent from one place, and the SDK's writer finds it this way.
test("a source scan finds only the two named users of the Log SDK's settings reader", () => {
  expect(sourcesMatching(READS_THROUGH_LOG_SDK)).toEqual([
    'harness/kernel/log/local-copy-writer.ts',
    'harness/processes/vinaya-strict/integration/bin/log-send.ts'
  ])
})

describe('with a broken file, each moved reader stops with the one error', () => {
  const readers: Array<[string, () => unknown]> = [
    ['check running', () => resolveChecks([], loadSettings())],
    ['the run folder', () => runtimeDirForRepo(REPO)],
    ['the run folder, without blocking', () => runtimeDirForRepoAsync(REPO)],
    ['telemetry', () => resolveStatsPlace({})],
    ['the Log sync', () => realLogSyncDeps()]
  ]
  test.each(readers)('%s', async (_name, read) => {
    enter('{ "logs": ')
    const attempt = async () => await read()
    await expect(attempt()).rejects.toThrow(InvalidConfigError)
    await expect(attempt()).rejects.toThrow(ONE_ERROR)
  })

  test('Log recording never throws into its host, and takes the defaults', () => {
    enter('{ "logs": ')
    expect(readSettingsIfValid().get('logs')).toBeUndefined()
    expect(emitCustomEvent('acme.deploy', {}, { handle: () => undefined })).toMatchObject({ ok: false })
  })
})
