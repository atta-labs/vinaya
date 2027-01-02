import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { kernelConfigFragment, resolveLogsSetting } from '@harness/kernel/config/schema/config-schema.js'
import { resolveSettings as resolveLogSdkSettings } from '@attalabs/vinaya-log-sdk/writer'
import { z } from 'zod'
import { VINAYA_CATALOGUE } from './catalogue-all.js'
import * as compose from './compose.js'
import { openVinayaSettings } from './settings.js'
import { VINAYA_CONFIG_FRAGMENT, VINAYA_KERNEL_LEAVES, type VinayaSectionConfig } from './vinaya-config-fragment.js'
import {
  LOCAL_CHOICE_KEYS,
  LOCAL_NARROWING_KEYS,
  LOCAL_OVERRIDABLE_KEYS,
  LOCAL_STOP_KEYS,
  personalFileProblem
} from './vinaya-config-section.js'

const settings = [...VINAYA_CATALOGUE.settings.values()]
const names = settings.map(({ name }) => name)

// A person's own values count for no role and no CI job, so today's readers run as a person would.
const marks = ['VINAYA_ROLE', 'GITHUB_ACTIONS'] as const
const saved = marks.map((name) => process.env[name])
beforeAll(() => {
  for (const name of marks) delete process.env[name]
})
const roots: string[] = []
afterAll(() => {
  marks.forEach((name, i) => {
    if (saved[i] !== undefined) process.env[name] = saved[i]
  })
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

// ── One entry per leaf ─────────────────────────────────────────────────────

// Objects a person's own file turns off whole, and the group that is a setting itself.
const WHOLE = ['council.automatic', 'council.advisor']
const GROUPS = ['logs']

function unwrap(value: z.ZodTypeAny): z.ZodTypeAny {
  if (value instanceof z.ZodOptional || value instanceof z.ZodNullable) return unwrap(value.unwrap())
  if (value instanceof z.ZodDefault) return unwrap(value.removeDefault())
  if (value instanceof z.ZodEffects) return unwrap(value.innerType())
  return value
}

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

test('every leaf of the composed schema has exactly one entry, and every entry a leaf', () => {
  const shape = { ...kernelConfigFragment(VINAYA_KERNEL_LEAVES), ...VINAYA_CONFIG_FRAGMENT }
  const leaves = [...leafNames(z.object(shape), ''), ...GROUPS]
  expect(Object.keys(compose.VinayaConfigShape).sort()).toEqual(Object.keys(shape).sort())
  expect([...names].sort()).toEqual(leaves.sort())
})

// ── The rules ──────────────────────────────────────────────────────────────

test('the settings read from the default branch are the ones the code reads there', () => {
  expect(
    settings
      .filter((setting) => setting.readFrom === 'default-branch')
      .map(({ name }) => name)
      .sort()
  ).toEqual(
    [
      'agentLocalPorts',
      'agentPackageServers',
      'council.advisor',
      'council.automatic',
      'factoryMode',
      'gateCutovers.objectivesSinceIssue',
      'generatedOutputs.config-golden',
      'generatedOutputs.loop-scenario-baseline',
      'generatedOutputs.managed-files',
      'generatedOutputs.package-compat-snapshot',
      'generatedOutputs.process-version',
      'hardSettings',
      'planning.autoApprove',
      'prePush.advisoryWorkflows',
      'prePush.readyTests.check',
      'prePush.readyTests.mode',
      'prePush.readyTests.workflow',
      'prePush.requiredCi.check',
      'prePush.requiredCi.workflow',
      'prePush.roundTests',
      'principals',
      'releaseActor',
      'reviewPolicy.codeReviewThreshold',
      'reviewPolicy.maxRounds',
      'reviewPolicy.maxTaskMinutes',
      'reviewPolicy.readyPushTimeoutMinutes',
      'reviewPolicy.securityThreshold',
      'riskyChanges',
      'scopeBoundary',
      'securityScan.command',
      'vibeAutoMerge'
    ].sort()
  )
})

test('what an own file may do follows the lists of the configuration section', () => {
  // A listed name may be a group, as `planning.reviewModel` is.
  const inside = (keys: readonly string[]) =>
    names.filter((name) => keys.some((key) => name === key || name.startsWith(`${key}.`)))
  const may = (rule: string) => settings.filter((s) => s.ownFile.may === rule).map(({ name }) => name)
  expect(may('choose').sort()).toEqual(inside([...LOCAL_OVERRIDABLE_KEYS, ...LOCAL_CHOICE_KEYS]).sort())
  expect([...may('tighten'), ...may('remove')].sort()).toEqual(
    inside([...LOCAL_STOP_KEYS, ...LOCAL_NARROWING_KEYS]).sort()
  )
  expect(may('remove')).toEqual(['agentPackageServers'])
  expect(settings.filter((s) => s.ownFile.may === 'choose' && s.ownFile.anywhere).map(({ name }) => name)).toEqual([
    'planning.reviewRoundLimit',
    'planning.reviewModel.claude',
    'planning.reviewModel.codex'
  ])
})

// ── The same answers ───────────────────────────────────────────────────────

const checkEntry = { run: 'true', scope: 'diff', principalOwed: true }
const full = {
  rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: false },
  checks: { 'team/one': checkEntry },
  roles: { auditor: { contract: 'docs/auditor.md' } },
  briefSchema: {
    pr: { sections: [{ builtin: 'tier' }] },
    issue: { sections: [{ heading: 'Plan' }] },
    milestone: { sections: [{ field: 'Release' }] },
    ack: ['closesN']
  },
  managed: { version: 3, files: ['a'], blocks: [], labels: ['x'], agents: ['claude'] },
  principals: ['octocat'],
  releaseActor: 'release-bot',
  ci: { setup: 'make setup' },
  tokens: { collect: 'node scripts/usage.js' },
  blastRadius: { extraDomains: ['migrations/'] },
  proseGates: {
    doctrineRoot: 'doctrine',
    readerFacingPrefix: 'site',
    readerFacingSuffix: '.tsx',
    legacySlugDir: 'doctrine/done',
    sourceComments: { globs: ['src'], allowlist: ['src/a.ts'], severity: 'error' },
    specGrandfather: ['docs/old.md'],
    specPaths: ['SPEC.md'],
    productPaths: ['src'],
    published: { allow: ['ok'] },
    rules: {}
  },
  projects: [{ name: 'one' }],
  dispatch: { timeoutMs: 1000, reviewerTimeoutMs: 900, killGraceMs: 5, agent: 'claude' },
  batch: { maxCapacity: 4 },
  factoryMode: true,
  vibeAutoMerge: true,
  riskyChanges: [{ name: 'Payments', paths: ['src/payments/'], person: 'octocat' }],
  scopeBoundary: 'record',
  agentLocalPorts: true,
  agentPackageServers: ['PyPI.org', 'crates.io'],
  reviewPolicy: {
    codeReviewThreshold: 'MINOR',
    securityThreshold: 'LOW',
    maxRounds: 4,
    maxTaskMinutes: 90,
    readyPushTimeoutMinutes: 20
  },
  securityScan: { command: ['scan'] },
  gateCutovers: {
    objectivesSinceIssue: 1,
    briefSectionsSinceIssue: 2,
    documentationSinceIssue: 3,
    briefRulesSincePr: 4,
    agentBoxesRefusedSincePr: 5
  },
  planning: {
    collisionThreshold: 5,
    reviewRoundLimit: 3,
    reviewAgent: 'different',
    reviewModel: { claude: 'a', codex: 'b' },
    autoApprove: true
  },
  prePush: {
    alwaysRun: ['x.test.ts'],
    readyTests: { mode: 'ci', workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' },
    requiredCi: { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' },
    roundTests: 'change',
    advisoryWorkflows: ['.github/workflows/mac.yml']
  },
  report: { commandTimeoutMs: 5000 },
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
  },
  decisionRecords: { path: 'decisions' },
  generatedOutputs: {
    'managed-files': ['AGENTS.md'],
    'process-version': ['p.yaml'],
    'package-compat-snapshot': ['s.json'],
    'config-golden': ['g.json'],
    'loop-scenario-baseline': ['l.json']
  },
  commits: { pattern: '^.+$', template: '{summary}' }
}

const own = {
  reviewPolicy: { maxRounds: 2, maxTaskMinutes: 0, readyPushTimeoutMinutes: 7 },
  planning: { autoApprove: false, reviewRoundLimit: 5, reviewModel: { codex: 'mine' } },
  factoryMode: false,
  vibeAutoMerge: false,
  scopeBoundary: 'refuse',
  agentLocalPorts: false,
  agentPackageServers: ['pypi.org'],
  council: { maxRuns: 7, automatic: false, advisor: false },
  dispatch: { agent: 'codex', timeoutMs: 11, reviewerTimeoutMs: 12 },
  batch: { maxCapacity: 2 },
  report: { commandTimeoutMs: 13 },
  // No own file can set these.
  principals: ['intruder'],
  releaseActor: 'intruder'
}

const locks = [
  'reviewPolicy',
  'planning.autoApprove',
  'planning.reviewModel.codex',
  'factoryMode',
  'scopeBoundary',
  'agentPackageServers',
  'council',
  'dispatch.agent',
  'batch.maxCapacity'
]

type World = { team: object; branch: object; own?: object }

const worlds: Array<[string, World]> = [
  ['a full file', { team: full, branch: { ...full, releaseActor: 'branch-bot' } }],
  ['an empty file', { team: {}, branch: {} }],
  ['an own file', { team: full, branch: full, own }],
  ['a locked setting', { team: full, branch: { ...full, hardSettings: locks }, own }]
]

function place(world: World) {
  const root = mkdtempSync(join(tmpdir(), 'vinaya-catalogue-'))
  roots.push(root)
  const folder = join(root, 'repo')
  mkdirSync(folder)
  execFileSync('git', ['init', '-q'], { cwd: folder })
  writeFileSync(join(folder, 'vinaya.config.json'), JSON.stringify(world.team))
  if (world.own) writeFileSync(join(folder, 'vinaya.config.local.json'), JSON.stringify(world.own))
  const content = Buffer.from(JSON.stringify(world.branch)).toString('base64')
  return { folder, home: join(root, 'home'), env: {}, fetchDefaultBranch: () => content }
}

const at = (value: unknown, name: string): unknown =>
  name.split('.').reduce<unknown>((held, part) => (held as Record<string, unknown> | undefined)?.[part], value)

/** What today's readers give: each key from the copy its callers load, then the resolver and the personal reader. */
function today(world: World, folder: string): Record<string, unknown> {
  const config = compose.VinayaConfigSchema.parse(world.team)
  const branch = compose.VinayaConfigSchema.parse(world.branch)
  const answers: Record<string, unknown> = {}
  for (const setting of settings) {
    answers[setting.name] = at(setting.readFrom === 'checkout' ? config : branch, setting.name)
  }

  const chosen = compose.withPersonalSettings(config, LOCAL_CHOICE_KEYS, { folder, readTeam: () => branch }) ?? config
  const hardSettings = compose.resolveHardSettings(branch)
  const pacing = compose.resolveLocalPacingOverride(folder, { hardSettings, quiet: true })
  const policy = compose.resolveReviewPolicy(branch)
  const cutovers = compose.resolveGateCutovers(config)
  const destination = resolveLogsSetting(config)
  const sdk = resolveLogSdkSettings({ repoRoot: folder })
  if (!sdk.ok) throw sdk.error
  const roundTests = compose.resolveRoundTests(branch)

  return {
    ...answers,
    // The kernel's and the Log's keys, as their own readers default them.
    'rings.ring1_forgeWriteInterception': config.rings?.ring1_forgeWriteInterception !== false,
    'rings.ring2_asyncAudits': config.rings?.ring2_asyncAudits !== false,
    runtimeDir: compose.resolveRuntimeDirSetting(config) ?? undefined,
    runner: compose.resolveTaskRunner(undefined, config),
    'logs.folder': destination && 'folder' in destination ? destination.folder : undefined,
    'logs.url': destination && 'url' in destination ? destination.url : undefined,
    'logs.headers': destination && 'url' in destination ? destination.headers : undefined,
    'logs.keepDays': sdk.settings.keepDays,
    'logs.keepUnsentDays': sdk.settings.keepUnsentDays ?? 30,
    'logs.sendSeconds': sdk.settings.sendSeconds ?? 3,
    'findings.minRuns': config.findings?.minRuns ?? 5,
    'findings.count': config.findings?.count ?? 3,
    'findings.rounds': config.findings?.rounds ?? 5,
    'findings.minutes': config.findings?.minutes ?? 120,
    'missionControl.quietMinutes': config.missionControl?.quietMinutes ?? 5,
    'missionControl.presumedDeadMinutes': config.missionControl?.presumedDeadMinutes ?? 10,
    'council.maxRuns': chosen.council?.maxRuns ?? 20,
    'council.automatic': compose.readCouncilStartSetting('automatic', branch, folder)
      ? branch.council?.automatic
      : world.own && branch.council?.automatic !== undefined
        ? false
        : undefined,
    'council.advisor': compose.readCouncilStartSetting('advisor', branch, folder)
      ? branch.council?.advisor
      : world.own && branch.council?.advisor !== undefined
        ? false
        : undefined,
    // Vinaya's keys.
    releaseActor: compose.resolveReleaseActor(branch),
    'dispatch.agent': chosen.dispatch?.agent,
    'dispatch.timeoutMs': chosen.dispatch?.timeoutMs ?? 14_400_000,
    'dispatch.reviewerTimeoutMs': chosen.dispatch?.reviewerTimeoutMs ?? 1_200_000,
    'batch.maxCapacity': chosen.batch?.maxCapacity ?? 1,
    'report.commandTimeoutMs': chosen.report?.commandTimeoutMs ?? 900_000,
    factoryMode: compose.readFactoryModeSetting(branch, folder).on,
    vibeAutoMerge: compose.readVibeAutoMergeSetting(branch, folder).on,
    hardSettings,
    scopeBoundary: compose.readScopeBoundarySetting(branch, folder),
    agentLocalPorts: compose.readAgentLocalPortsSetting(branch, folder),
    agentPackageServers: compose.readAgentPackageServersSetting(branch, folder),
    'reviewPolicy.codeReviewThreshold': policy.codeReviewThreshold,
    'reviewPolicy.securityThreshold': policy.securityThreshold,
    'reviewPolicy.maxRounds': pacing?.maxRounds ?? policy.maxRounds,
    'reviewPolicy.maxTaskMinutes': pacing?.maxTaskMinutes ?? policy.maxTaskMinutes,
    'reviewPolicy.readyPushTimeoutMinutes': pacing?.readyPushTimeoutMinutes ?? policy.readyPushTimeoutMinutes,
    'securityScan.command': compose.resolveSecurityScanCommand(branch) ?? undefined,
    // The review gate's read of this one.
    'gateCutovers.objectivesSinceIssue': compose.resolveGateCutovers(branch).objectivesSinceIssue ?? undefined,
    'gateCutovers.briefSectionsSinceIssue': cutovers.briefSectionsSinceIssue ?? undefined,
    'gateCutovers.documentationSinceIssue': cutovers.documentationSinceIssue ?? undefined,
    'gateCutovers.briefRulesSincePr': cutovers.briefRulesSincePr ?? undefined,
    'gateCutovers.agentBoxesRefusedSincePr': cutovers.agentBoxesRefusedSincePr ?? undefined,
    'planning.collisionThreshold': compose.resolveCollisionThreshold(config),
    'planning.reviewRoundLimit': compose.resolveReviewRoundLimit(chosen),
    'planning.reviewAgent': compose.resolveReviewAgent(config),
    'planning.reviewModel.claude': compose.resolveReviewModel(chosen, 'claude-code'),
    'planning.reviewModel.codex': compose.resolveReviewModel(chosen, 'codex'),
    'planning.autoApprove': compose.readPlanAutoApprove(() => branch, folder).on,
    'prePush.roundTests': roundTests === 'selection' ? undefined : roundTests
  }
}

describe('the library answers every setting as today’s readers do', () => {
  test.each(worlds)('%s', (_label, world) => {
    const where = place(world)
    const opened = openVinayaSettings(where)
    const library = Object.fromEntries(names.map((name) => [name, opened.get(name)]))
    expect(library).toEqual(today(world, where.folder))
  })

  test('a bad own value stops the opening where it stops today', () => {
    const where = place({ team: {}, branch: {}, own: { reviewPolicy: { maxRounds: 0 } } })
    expect(personalFileProblem(() => ({ hardSettings: [] }), where.folder)?.detail).toContain('maxRounds')
    expect(() => openVinayaSettings(where)).toThrow('reviewPolicy.maxRounds')
  })

  test('a lock that names no setting is refused, as the schema refuses it', () => {
    const branch: VinayaSectionConfig = { hardSettings: ['reviewPolicy.maxRound'] }
    expect(compose.VinayaConfigSchema.safeParse(branch).success).toBe(false)
    expect(() => openVinayaSettings(place({ team: {}, branch }))).toThrow('is not a setting')
  })
})

// ── One call ───────────────────────────────────────────────────────────────

test('one call opens a folder, with or without the default branch, against the three parts', () => {
  const { folder, home, env, fetchDefaultBranch } = place({ team: full, branch: full })
  const alone = openVinayaSettings({ folder, home, env })
  const both = openVinayaSettings({ folder, home, env, fetchDefaultBranch })
  for (const opened of [alone, both]) {
    expect(opened.get('rings.ring2_asyncAudits')).toBe(false)
    expect(opened.get('logs.keepDays')).toBe(12)
    expect(opened.get('batch.maxCapacity')).toBe(4)
  }
  expect(both.get('principals')).toEqual(['octocat'])
  expect(() => alone.get('principals')).toThrow('only a trusted opening reads it')
})

// ── What loading it loads ──────────────────────────────────────────────────

test('loading the joined catalogue loads no loop, driver or run module', () => {
  const target = JSON.stringify(join(import.meta.dir, 'catalogue-all.ts'))
  const output = execFileSync(
    process.execPath,
    ['-e', `await import(${target}); console.log(JSON.stringify(Object.keys(require.cache)))`],
    { encoding: 'utf-8' }
  )
  const loaded = (JSON.parse(output) as string[]).filter((path) => !path.includes('node_modules'))
  expect(loaded.some((path) => path.endsWith('config/catalogue.ts'))).toBe(true)
  const runs = /\/(loops|bin|run-control|control-store)\/|driver|\/run-|vinaya-config-section|config\/compose/
  expect(
    loaded.map((path) => path.slice(join(import.meta.dir, '../../../../').length)).filter((p) => runs.test(p))
  ).toEqual([])
})
