/**
 * The checks, git hooks and audits ask the settings library for each setting. Every case runs in a child process with
 * a scratch `HOME` and a fake `gh` that serves the default branch's file.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnBudgetedAsync, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { plannerExtraDomains } from '../integration/config/read-settings'

const PROCESS = join(import.meta.dir, '..')
const CHECKS = join(PROCESS, 'checks')
const COMMIT_MSG = join(PROCESS, 'gates', 'bin', 'commit-msg.ts')
const source = (path: string) => JSON.stringify(join(PROCESS, path))

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

type Files = { team?: unknown; branch?: unknown; own?: unknown }

function world({ team, branch, own }: Files) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-checks-settings-')))
  dirs.push(base)
  const repo = join(base, 'repo')
  const home = join(base, 'home')
  const bin = join(base, 'bin')
  for (const dir of [repo, home, bin]) mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '--quiet'], { cwd: repo })
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:test-owner/test-repo.git'], { cwd: repo })
  const write = (name: string, value: unknown) => {
    if (value === undefined) return
    writeFileSync(join(repo, name), typeof value === 'string' ? value : JSON.stringify(value))
  }
  write('vinaya.config.json', team)
  write('vinaya.config.local.json', own)
  const served = Buffer.from(JSON.stringify(branch ?? team ?? {})).toString('base64')
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${served}'\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  return { base, repo, home, bin }
}

async function run(w: ReturnType<typeof world>, args: string[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = {
    ...stripVinayaEnv(process.env),
    HOME: w.home,
    PATH: `${w.bin}:${process.env.PATH}`,
    VINAYA_NO_DEFER: '1',
    ...extra
  }
  for (const name of ['GITHUB_ACTIONS', 'GITHUB_REPOSITORY', 'CI']) delete env[name]
  const result = await spawnBudgetedAsync([process.execPath, ...args], { cwd: w.repo, env })
  return { status: result.status, stdout: String(result.stdout), stderr: String(result.stderr) }
}

/**
 * Reads every setting the moved files read, once from the loaded configuration object, as they did, and once by
 * catalogue name, as they do.
 */
const PROBE = `
import * as compose from ${source('integration/config/compose.ts')}
import * as read from ${source('integration/config/read-settings.ts')}
import { readConfigPrincipals } from ${source('tools/task-contract/principals-config.ts')}
import { readyTestsPolicyOf, requiredCiPolicyOf } from ${source('tools/pre-push-ready-policy.ts')}

const attempt = (f) => { try { return f() } catch (error) { return { error: error.message } } }
const config = compose.loadConfig()
const branch = compose.loadTrustAnchorConfig()
const settings = read.checkoutSettings()
const checked = read.checkedCheckoutSettings()
const trusted = read.readDefaultBranch().settings
const team = read.teamFileSettings()
const prose = config?.proseGates
const ready = branch?.prePush?.readyTests
const required = branch?.prePush?.requiredCi ?? (ready ? { workflow: ready.workflow, check: ready.check } : null)
const own = readConfigPrincipals('.')
const domains = config?.blastRadius?.extraDomains

const named = (opened, names) => names.map((name) => opened.get(name))
const pattern = settings.get('commits.pattern')
const template = settings.get('commits.template')

const before = [
  prose?.doctrineRoot, prose?.readerFacingPrefix, prose?.readerFacingSuffix, prose?.legacySlugDir,
  prose?.sourceComments?.globs, prose?.sourceComments?.allowlist, prose?.sourceComments?.severity,
  prose?.specGrandfather, prose?.specPaths, prose?.productPaths, prose?.rules,
  config?.decisionRecords?.path, config?.checks, config?.roles, config?.decisionRecords?.path,
  prose?.published?.allow, config?.decisionRecords?.path,
  compose.resolveCollisionThreshold(config), config?.prePush?.alwaysRun, config?.commits,
  config?.rings?.ring2_asyncAudits === false, config?.logs,
  compose.resolveGateCutovers(config),
  attempt(() => compose.resolveTrustedPrincipals()),
  compose.resolveReleaseActor(branch),
  ready?.mode === 'ci' ? ready : { mode: 'local' },
  required,
  config?.principals,
  domains
]
const after = [
  ...named(settings, ['doctrineRoot', 'readerFacingPrefix', 'readerFacingSuffix', 'legacySlugDir',
    'sourceComments.globs', 'sourceComments.allowlist', 'sourceComments.severity', 'specGrandfather',
    'specPaths', 'productPaths', 'rules'].map((key) => 'proseGates.' + key)),
  settings.get('decisionRecords.path'),
  ...named(checked.settings, ['checks', 'roles', 'decisionRecords.path']),
  ...named(team, ['proseGates.published.allow', 'decisionRecords.path']),
  settings.get('planning.collisionThreshold'), settings.get('prePush.alwaysRun'),
  pattern === undefined ? undefined : { pattern, template },
  settings.get('rings.ring2_asyncAudits') === false, settings.get('logs'),
  read.checkoutGateCutovers(),
  attempt(() => read.trustedPrincipals()),
  trusted.get('releaseActor'),
  readyTestsPolicyOf(trusted),
  requiredCiPolicyOf(trusted),
  own.ok ? own.principals : null,
  read.checkoutCopyAt('.')?.get('blastRadius.extraDomains')
]
const plain = (values) => JSON.parse(JSON.stringify(values, (_, value) => value ?? null))
process.stdout.write(JSON.stringify({ before: plain(before), after: plain(after) }))
`

const PAIR = { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }

const FULL = {
  rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: false },
  checks: { 'team-check': { run: 'true', scope: 'diff' } },
  principals: ['alice'],
  releaseActor: 'releaser',
  proseGates: {
    doctrineRoot: 'docs',
    readerFacingPrefix: 'site/',
    readerFacingSuffix: '.mdx',
    legacySlugDir: 'docs/old',
    sourceComments: { globs: ['src/**'], allowlist: ['src/a.ts'], severity: 'error' },
    specGrandfather: { 'spec.md': 2 },
    specPaths: ['more.md'],
    productPaths: ['app/'],
    published: { allow: ['word'] }
  },
  decisionRecords: { path: 'decisions' },
  planning: { collisionThreshold: 7, reviewRoundLimit: 4 },
  blastRadius: { extraDomains: ['migrations'] },
  gateCutovers: { objectivesSinceIssue: 10, briefRulesSincePr: 20 },
  prePush: { alwaysRun: ['a.test.ts'], readyTests: { mode: 'ci', ...PAIR } },
  commits: { pattern: '^\\w+: ', template: 'Chore: {summary}' },
  logs: false
}

const OWN = { planning: { reviewRoundLimit: 1 }, dispatch: { agent: 'codex' }, agentLocalPorts: false }

const FIXTURES: ReadonlyArray<[string, Files]> = [
  ['a full file', { team: FULL }],
  ['an empty file', { team: {} }],
  ['an own file', { team: FULL, own: OWN }],
  [
    'a locked setting with a bad own value',
    { team: FULL, branch: { ...FULL, hardSettings: ['reviewPolicy'] }, own: { reviewPolicy: { maxRounds: 'x' } } }
  ],
  ['a default branch that differs from the checkout', { team: FULL, branch: { principals: ['bob'] } }],
  [
    'review values only the review refuses',
    { team: { ...FULL, reviewPolicy: { maxRounds: 0, maxTaskMinutes: -1, codeReviewThreshold: 'none' } } }
  ]
]

async function probe(files: Files) {
  const w = world(files)
  const script = join(w.base, 'probe.ts')
  writeFileSync(script, PROBE)
  const result = await run(w, [script])
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as { before: unknown[]; after: unknown[] }
}

describe('each moved reader gets the values it got before', () => {
  it.each(FIXTURES)('%s', async (_label, files) => {
    const { before, after } = await probe(files)
    expect(after).toEqual(before)
  })
})

/** Names the path in a refusal's reason, and reads it only through the library. */
const EXCEPTIONS = ['tools/task-contract/principals-config.ts']

/** The files that read settings, and the ones the task names that only could. */
const MOVED = [
  ...[
    'body-bare-digits',
    'brief-shape',
    'coherence',
    'dispatch-readiness',
    'doc-claims',
    'doc-coverage-push',
    'doc-coverage',
    'doctrine-no-procedures',
    'doctrine-portability',
    'evidence-fresh',
    'first-push-dispatch',
    'issue-objectives-numbering',
    'quoted-command',
    'reader-resolvable-prose',
    'retired-vocabulary'
  ].map((name) => `checks/bin/check-${name}.ts`),
  'checks/check.ts',
  'checks/frozen-brief.ts',
  'checks/principals-refusal.ts',
  'checks/registry.ts',
  'checks/standalone/verify-coherence.ts',
  'checks/standalone/verify-docs.ts',
  'gates/bin/commit-msg.ts',
  'gates/ring2-audits/audit.ts',
  'integration/gate-trigger-policy.ts',
  'integration/pre-push-select-tests.ts',
  'integration/pre-push-selection.ts',
  'retrospecting/bin/archive.ts',
  'tools/pre-push-ready-policy.ts'
]

/** Code that builds the path of a settings file, or reads one. */
const FILE_READ = /\b(join|resolve|readFileSync)\([^\n]*['"`]vinaya\.config(\.local)?\.json['"`]/

const DIRECT_READS = [
  /\bloadConfig(Checked)?\(\)\??\./,
  /\bloadConfigChecked\(/,
  /\bresolve(GateCutovers|TrustedPrincipals|ReleaseActor|CollisionThreshold)\(/,
  FILE_READ
]

const codeOf = (path: string) =>
  readFileSync(join(PROCESS, path), 'utf-8')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
    .join('\n')

/** Every source file of the folders holding checks, hooks, audits and the scripts they share. */
const SWEPT = ['checks', 'gates', 'retrospecting', 'tools', 'thinking'].flatMap((folder) =>
  (readdirSync(join(PROCESS, folder), { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.includes('node_modules'))
    .map((file) => join(folder, file))
)

describe('no check, hook or audit opens or parses the settings file', () => {
  it.each(MOVED)('%s', (path) => {
    const code = codeOf(path)
    for (const read of DIRECT_READS) expect(code).not.toMatch(read)
  })

  it('no file of their folders reads it either', () => {
    expect(SWEPT).toContain('checks/standalone/verify-dispatch.ts')
    expect(SWEPT.filter((path) => FILE_READ.test(codeOf(path)))).toEqual(EXCEPTIONS)
  })
})

const errorLines = (stderr: string) => stderr.split('\n').filter((line) => line.includes('is not a valid'))

describe('a broken file stops each moved reader with the one error', () => {
  const broken = { team: '{ not json' }

  it.each([
    'checkoutSettings()',
    'teamFileSettings()',
    'checkoutGateCutovers()',
    'checkedCheckoutSettings()',
    "checkoutCopyAt('.')"
  ])('%s', async (call) => {
    const w = world(broken)
    const script = join(w.base, 'reader.ts')
    writeFileSync(
      script,
      `import * as read from ${source('integration/config/read-settings.ts')}
try { process.stdout.write(JSON.stringify(read.${call})) } catch (error) { process.stdout.write(error.message) }`
    )
    const { stdout } = await run(w, [script])
    expect(stdout).toMatch(/is not a valid Vinaya configuration|invalid JSON/)
  })

  it.each([
    'check-doc-claims',
    'check-doctrine-no-procedures',
    'check-doctrine-portability',
    'check-quoted-command',
    'check-issue-objectives-numbering'
  ])('%s, run as the runner runs it', async (name) => {
    const w = world(broken)
    // The Issue body is what the numbering check grades; without one it has nothing to read a setting for.
    const env = { VINAYA_CHECK_NAME: name, ISSUE_BODY: '## Objectives' }
    const result = await run(w, [join(CHECKS, 'bin', `${name}.ts`)], env)
    expect(result.status).not.toBe(0)
    expect(errorLines(result.stderr)).toHaveLength(1)
    expect(result.stderr.trim().split('\n')).toHaveLength(1)
  })

  it('the commit-msg hook', async () => {
    const w = world(broken)
    const message = join(dirname(w.repo), 'message')
    writeFileSync(message, 'Fix: Something\n')
    const result = await run(w, [COMMIT_MSG, message])
    expect(result.status).not.toBe(0)
    expect(errorLines(result.stderr)).toHaveLength(1)
  })

  it.each([
    ['principals-config', 'readConfigPrincipals', 'JSON.stringify(result)'],
    ['objectives-cutover-config', 'readConfigObjectivesSinceIssue', 'String(result)']
  ])('%s', async (module, reader, shown) => {
    const w = world(broken)
    const script = join(w.base, 'script.ts')
    writeFileSync(
      script,
      `import { ${reader} } from ${source(`tools/task-contract/${module}.ts`)}
try { const result = ${reader}('.'); process.stdout.write(${shown}) } catch (error) { process.stdout.write(error.message) }`
    )
    const { stdout } = await run(w, [script])
    expect(stdout).toContain('is not a valid Vinaya configuration')
  })

  it('a default branch whose file cannot be used leaves no Principal', async () => {
    const w = world({ team: {}, branch: { principals: 'alice' } })
    const script = join(w.base, 'principals.ts')
    writeFileSync(
      script,
      `import * as read from ${source('integration/config/read-settings.ts')}
try { read.trustedPrincipals() } catch (error) { process.stdout.write(error.name + ': ' + error.message) }`
    )
    const { stdout } = await run(w, [script])
    expect(stdout).toContain('PrincipalsUnresolvedError')
  })
})

describe('the planner takes the extra domains as written', () => {
  const domainsOf = (text: string | null) => {
    const folder = mkdtempSync(join(tmpdir(), 'vinaya-planner-domains-'))
    try {
      if (text !== null) writeFileSync(join(folder, 'vinaya.config.json'), text)
      return plannerExtraDomains(folder)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }

  it('keeps them when another setting is not valid', () => {
    expect(domainsOf('{"principals":5,"blastRadius":{"extraDomains":["migrations",1]}}')).toEqual(['migrations'])
  })

  it.each([null, '{', '[]', '{"blastRadius":3}', '{"blastRadius":{"extraDomains":"x"}}'])(
    'adds none for %s',
    (text) => {
      expect(domainsOf(text)).toEqual([])
    }
  )
})
