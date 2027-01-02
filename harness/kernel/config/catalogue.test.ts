import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { CustomEventDeclarationsSchema } from '@attalabs/vinaya-log-sdk/custom'
import { resolveSettings as resolveLogSdkSettings } from '@attalabs/vinaya-log-sdk/writer'
import { createCatalogue, defineSetting, openSettingsText, openTrustedSettingsSync } from '@attalabs/vinaya-settings'
import { z } from 'zod'
import { kernelSettings } from './catalogue'
import { createConfigLoader } from './loader/config-loader'
import {
  KERNEL_CHECK_ENTRY_FIELDS,
  type KernelConfig,
  kernelConfigFragment,
  resolveLogsSetting,
  resolveRuntimeDirSetting,
  resolveTaskRunner,
  resolveTrustAnchorLogsDestination
} from './schema/config-schema'

const leaves = {
  agentVendors: ['claude', 'codex'] as const satisfies readonly [string, ...string[]],
  hookBlockPrefixes: ['.husky/'],
  logEvents: CustomEventDeclarationsSchema,
  checkEntryFields: KERNEL_CHECK_ENTRY_FIELDS
}
const fragment = kernelConfigFragment(leaves)
const schema = z.object(fragment)

// The lock list is a process's key; the test declares it as one would.
const hardSettings = defineSetting<string[]>({
  name: 'hardSettings',
  help: 'The settings the team locked.',
  group: 'Test',
  schema: z.array(z.string()),
  default: [],
  readFrom: 'default-branch',
  machineFile: 'ignored',
  ownFile: { may: 'nothing' },
  writtenBy: 'team',
  public: true
})
const settings = kernelSettings(leaves)
const files = {
  teamFile: 'vinaya.config.json',
  machineFile: 'config.json',
  ownFile: 'vinaya.config.local.json',
  lockList: 'hardSettings'
}
const catalogue = createCatalogue(files, [...settings, hardSettings])

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const full = {
  rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: false },
  checks: { 'team/one': { run: 'true', scope: 'diff' } },
  managed: { version: 3, files: ['a'], blocks: [], labels: ['x'], agents: ['claude'] },
  ci: { setup: 'make setup' },
  runtimeDir: '/var/lib/runs',
  runner: 'atta-engine',
  logs: {
    url: 'https://log.example.com',
    otlp: { url: 'https://otlp.example.com', headers: { a: 'b' } },
    headers: { authorization: 'Bearer ${TOKEN}' },
    readHeaders: { authorization: 'Bearer ${READ}' },
    keepDays: 12,
    keepUnsentDays: 6,
    sendSeconds: 9,
    events: { 'acme.deploy': { fields: { ok: 'boolean' } } }
  },
  findings: { minRuns: 10, count: 4, rounds: 6, minutes: 180 },
  missionControl: { quietMinutes: 8, presumedDeadMinutes: 20 },
  council: {
    maxRuns: 10,
    automatic: { agent: 'claude', model: 'm', merges: 5, minutes: 60, perDay: 1 },
    advisor: { agent: 'codex', model: 'm', checkerModel: 'n', perDay: 2 }
  }
}
const own = { council: { maxRuns: 7, automatic: false, advisor: false }, runtimeDir: '/elsewhere' }

type World = { team: object; branch?: object; own?: object }

function place({ team, own: mine }: World): { folder: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), 'catalogue-'))
  roots.push(root)
  const folder = join(root, 'repo')
  mkdirSync(folder)
  execFileSync('git', ['init', '-q'], { cwd: folder })
  writeFileSync(join(folder, files.teamFile), JSON.stringify(team))
  if (mine) writeFileSync(join(folder, files.ownFile), JSON.stringify(mine))
  return { folder, home: join(root, 'home') }
}

const base64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64')

/** What today's readers give for one world: the working tree's file, and the default branch's for what only it holds. */
function today(world: World, folder: string): Record<string, unknown> {
  const loader = createConfigLoader({
    schema,
    localFileName: files.teamFile,
    homeDir: join(folder, 'no-home'),
    globalFileName: files.machineFile,
    globalOnlyKeys: [],
    invalidMessage: (path, detail) => `${path}: ${detail}`,
    trustAnchorFallbackWarning: (why) => why,
    probeRefVariable: 'UNUSED_PROBE_REF'
  })
  const config = loader.readRepoConfig(folder) as KernelConfig
  const branch = loader.parseTrustAnchorContent(base64(world.branch ?? world.team)) as KernelConfig
  const logs = config.logs || undefined
  const destination = resolveLogsSetting(config)
  const sdk = resolveLogSdkSettings({ repoRoot: folder })
  if (!sdk.ok) throw sdk.error
  return {
    'rings.ring1_forgeWriteInterception': config.rings?.ring1_forgeWriteInterception !== false,
    'rings.ring2_asyncAudits': config.rings?.ring2_asyncAudits !== false,
    checks: config.checks,
    'managed.version': config.managed?.version,
    'managed.files': config.managed?.files,
    'managed.blocks': config.managed?.blocks,
    'managed.labels': config.managed?.labels,
    'managed.agents': config.managed?.agents,
    'ci.setup': config.ci?.setup,
    logPublish: undefined,
    runtimeDir: resolveRuntimeDirSetting(config) ?? undefined,
    runner: resolveTaskRunner(undefined, config),
    logs: config.logs,
    'logs.folder': destination && 'folder' in destination ? destination.folder : undefined,
    'logs.url': destination && 'url' in destination ? destination.url : undefined,
    'logs.headers': destination && 'url' in destination ? destination.headers : undefined,
    'logs.readHeaders': logs?.readHeaders,
    'logs.otlp.url': logs?.otlp?.url,
    'logs.otlp.headers': logs?.otlp?.headers,
    'logs.keepDays': sdk.settings.keepDays,
    'logs.keepUnsentDays': sdk.settings.keepUnsentDays ?? 30,
    'logs.sendSeconds': sdk.settings.sendSeconds ?? 3,
    'logs.events': logs?.events,
    'findings.minRuns': config.findings?.minRuns ?? 5,
    'findings.count': config.findings?.count ?? 3,
    'findings.rounds': config.findings?.rounds ?? 5,
    'findings.minutes': config.findings?.minutes ?? 120,
    'missionControl.quietMinutes': config.missionControl?.quietMinutes ?? 5,
    'missionControl.presumedDeadMinutes': config.missionControl?.presumedDeadMinutes ?? 10,
    'council.maxRuns': config.council?.maxRuns ?? 20,
    'council.automatic': branch.council?.automatic,
    'council.advisor': branch.council?.advisor
  }
}

function library(world: World, at: { folder: string; home: string }): Record<string, unknown> {
  const opened = openTrustedSettingsSync(catalogue, {
    ...at,
    env: {},
    fetchDefaultBranch: () => base64(world.branch ?? world.team)
  })
  return Object.fromEntries(settings.map(({ name }) => [name, opened.get(name)]))
}

// A branch copy that differs in what only the default branch decides, so a checkout read would show.
const branch = { ...full, council: { ...full.council, automatic: { ...full.council.automatic, merges: 9 } } }

/** The own file's effect, as `vinaya-config-section.ts` applies it; the process suite compares the two readers. */
const chosen = { 'council.maxRuns': 7, 'council.automatic': false, 'council.advisor': false }

const worlds: Array<[string, World, Record<string, unknown>]> = [
  ['a full file', { team: full, branch }, {}],
  ['an empty file', { team: {} }, {}],
  ['an own file', { team: full, branch, own }, chosen],
  ['a locked setting', { team: full, branch: { ...branch, hardSettings: ['council'] }, own }, {}],
  ['a Log folder', { team: { logs: { folder: '/var/log/runs' } } }, {}],
  ['the Log turned off', { team: { logs: false } }, {}]
]

describe('the library answers each kernel and Log setting as today’s reader does', () => {
  test.each(worlds)('%s', (_label, world, overlaid) => {
    const at = place(world)
    const expected = { ...today(world, at.folder), ...overlaid }
    expect(settings.map(({ name }) => name).sort()).toEqual(Object.keys(expected).sort())
    expect(library(world, at)).toEqual(expected)
  })

  test('a destination both copies give is the one an unattended caller honours', () => {
    const destination = (file: object) => {
      const opened = openSettingsText(catalogue, { team: JSON.stringify(file) })
      return resolveLogsSetting({ logs: opened.get('logs') as KernelConfig['logs'] })
    }
    const anchored = {
      logs: openSettingsText(catalogue, { team: JSON.stringify(full) }).get('logs') as KernelConfig['logs']
    }
    const local = destination(full)
    const edited = destination({ logs: { url: 'https://other.example.com' } })
    if (!local || !edited) throw new Error('both files name a destination')
    expect(resolveTrustAnchorLogsDestination(local, anchored)).toEqual({
      url: full.logs.url,
      headers: full.logs.headers
    })
    expect(resolveTrustAnchorLogsDestination(edited, anchored)).toBeNull()
  })

  test('the machine-wide file may not register a check, a CI command or the runtime folder', () => {
    const at = place({ team: {} })
    rmSync(join(at.folder, files.teamFile))
    mkdirSync(join(at.home, '.vinaya'), { recursive: true })
    writeFileSync(join(at.home, '.vinaya', files.machineFile), JSON.stringify(full))
    const opened = openTrustedSettingsSync(catalogue, { ...at, env: {}, fetchDefaultBranch: () => base64({}) })
    expect(opened.get('checks')).toBeUndefined()
    expect(opened.get('runtimeDir')).toBeUndefined()
    expect(opened.get('ci.setup')).toBeUndefined()
    expect(opened.get('logs.url')).toBe(full.logs.url)
  })
})

test('each entry records what a caller with nobody at it must do', () => {
  const ruled = (rule: string) => settings.filter((setting) => setting.unattended === rule).map(({ name }) => name)
  expect(ruled('both-copies')).toEqual(['runtimeDir', 'logs.folder', 'logs.url', 'logs'])
  expect(ruled('default-branch')).toEqual(['logs.otlp.url', 'logs.otlp.headers', 'logs.headers'])
  expect(ruled('default')).toEqual(['logs.keepDays', 'logs.keepUnsentDays', 'logs.sendSeconds'])
})

// Objects a person's own file turns off whole: one entry each, their keys pinned below.
const WHOLE = ['council.automatic', 'council.advisor']
// A group that is a setting itself: `false` turns it off.
const GROUPS = ['logs']

function unwrap(value: z.ZodTypeAny): z.ZodTypeAny {
  if (value instanceof z.ZodOptional || value instanceof z.ZodNullable) return unwrap(value.unwrap())
  if (value instanceof z.ZodDefault) return unwrap(value.removeDefault())
  if (value instanceof z.ZodEffects) return unwrap(value.innerType())
  return value
}

/** Every setting the schema names: objects are walked, anything else is one setting. */
function leafNames(value: z.ZodTypeAny, name: string): string[] {
  const inner = unwrap(value)
  if (inner instanceof z.ZodUnion) {
    const objects = (inner.options as z.ZodTypeAny[]).map(unwrap).filter((option) => option instanceof z.ZodObject)
    if (objects.length > 0) return objects.flatMap((option) => leafNames(option, name))
  }
  if (inner instanceof z.ZodObject && !WHOLE.includes(name)) {
    return Object.entries(inner.shape as z.ZodRawShape).flatMap(([key, child]) =>
      leafNames(child, name ? `${name}.${key}` : key)
    )
  }
  return [name]
}

function coverage(shape: z.ZodRawShape, names: readonly string[]) {
  const expected = [...leafNames(z.object(shape), ''), ...GROUPS]
  return {
    withoutEntry: expected.filter((name) => names.filter((n) => n === name).length !== 1),
    withoutKey: names.filter((name) => !expected.includes(name))
  }
}

describe('coverage', () => {
  const names = settings.map(({ name }) => name)

  test('every schema key has exactly one entry, and every entry a key', () => {
    expect(coverage(fragment, names)).toEqual({ withoutEntry: [], withoutKey: [] })
  })

  test('a schema key without an entry fails the coverage assertion', () => {
    const findings = fragment.findings.unwrap()
    const planted = {
      ...fragment,
      findings: findings.extend({ planted: z.string() }).optional(),
      planted: z.string().optional()
    }
    expect(coverage(planted, names).withoutEntry).toEqual(['findings.planted', 'planted'])
  })

  test('the keys of the settings held whole are the ones their entry was written for', () => {
    const council = fragment.council.unwrap().shape
    expect(Object.keys((unwrap(council.automatic) as z.AnyZodObject).shape)).toEqual([
      'agent',
      'model',
      'merges',
      'minutes',
      'perDay'
    ])
    expect(Object.keys((unwrap(council.advisor) as z.AnyZodObject).shape)).toEqual([
      'agent',
      'model',
      'checkerModel',
      'perDay'
    ])
  })
})

test('the catalogue loads nothing but zod, so a website can load it', () => {
  const seen = new Set<string>()
  const outside = new Set<string>()
  const sdk = resolve(import.meta.dir, '../../../packages/log-sdk/src')
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const text = readFileSync(file, 'utf-8')
    for (const match of text.matchAll(/^(?:import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      const [, typeOnly, from] = match as unknown as [string, string | undefined, string]
      if (typeOnly) continue
      if (from === '@attalabs/vinaya-log-sdk/settings-catalogue') visit(join(sdk, 'settings-catalogue.ts'))
      else if (from.startsWith('.')) visit(resolve(dirname(file), `${from.replace(/\.js$/, '')}.ts`))
      else outside.add(from)
    }
  }
  visit(join(import.meta.dir, 'catalogue.ts'))
  expect([...outside]).toEqual(['zod'])
  expect(seen.size).toBeGreaterThan(3)
})
