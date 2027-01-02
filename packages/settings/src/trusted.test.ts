import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { createCatalogue, defineSetting } from './entry.js'
import { openSettings } from './open.js'
import type { Settings, UntrustedSettings } from './resolve.js'
import { openSettingsText, openTrustedSettingsText } from './text.js'
import { openTrustedSettings, openTrustedSettingsSync } from './trusted.js'
import { SettingsError } from './values.js'

const FILES = { teamFile: 'team.json', machineFile: 'config.json', ownFile: 'own.json', lockList: 'locked' }

const common = { help: 'help', group: 'group', writtenBy: 'team', public: true } as const

const size = defineSetting({
  ...common,
  name: 'run.size',
  schema: z.number().int().positive(),
  default: 3,
  readFrom: 'checkout',
  machineFile: 'may-set',
  ownFile: { may: 'choose' }
})
const rounds = defineSetting<number>({
  ...common,
  name: 'run.rounds',
  schema: z.number().int().positive(),
  default: 8,
  readFrom: 'checkout',
  machineFile: 'may-set',
  ownFile: { may: 'nothing' }
})
const auto = defineSetting({
  ...common,
  name: 'plan.auto',
  schema: z.boolean(),
  default: false,
  readFrom: 'default-branch',
  machineFile: 'ignored',
  ownFile: { may: 'tighten', careful: false, looser: true }
})
const servers = defineSetting<string[]>({
  ...common,
  name: 'servers',
  schema: z.array(z.string()),
  default: [],
  readFrom: 'default-branch',
  machineFile: 'ignored',
  ownFile: { may: 'remove' }
})
const merger = defineSetting({
  ...common,
  name: 'merger',
  schema: z.string(),
  default: 'person',
  readFrom: 'default-branch',
  machineFile: 'ignored',
  ownFile: { may: 'nothing' }
})
const locked = defineSetting<string[]>({
  ...common,
  name: 'locked',
  schema: z.array(z.string()),
  default: [],
  readFrom: 'default-branch',
  machineFile: 'ignored',
  ownFile: { may: 'nothing' }
})
const ALL = [size, rounds, auto, servers, merger, locked] as const
const catalogue = createCatalogue(FILES, ALL)

const scratch: string[] = []
const savedGit: Record<string, string | undefined> = {}

beforeAll(() => {
  // A hook's git variables would point every temporary repository at this one.
  for (const name of Object.keys(process.env).filter((key) => key.startsWith('GIT_'))) {
    savedGit[name] = process.env[name]
    delete process.env[name]
  }
})

afterAll(() => {
  Object.assign(process.env, savedGit)
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'settings-trusted-'))
  scratch.push(dir)
  return dir
}

type Repo = { folder: string; home: string; env: Record<string, string> }

function repository(files: { team?: unknown; own?: unknown } = {}): Repo {
  const folder = temp()
  const home = temp()
  mkdirSync(join(home, '.vinaya'))
  execFileSync('git', ['init', '-q'], { cwd: folder, stdio: 'pipe' })
  if (files.team !== undefined) writeFileSync(join(folder, 'team.json'), JSON.stringify(files.team))
  if (files.own !== undefined) writeFileSync(join(folder, 'own.json'), JSON.stringify(files.own))
  return { folder, home, env: {} }
}

const base64 = (content: unknown): string => Buffer.from(JSON.stringify(content)).toString('base64')

/** A forge client's failure, as `execFileSync` throws it. */
const clientError = (stderr: string, code?: string) =>
  Object.assign(new Error('Command failed: gh api repos/o/r/contents/team.json'), { stderr, code })

type Fetch = () => string

const holding =
  (content: unknown): Fetch =>
  () =>
    base64(content)

const failing =
  (error: unknown): Fetch =>
  () => {
    throw error
  }

const noFile = failing(clientError('gh: Not Found (HTTP 404)'))

const FAILURES: [string, Fetch, string][] = [
  ['a refused call', failing(clientError('gh: Bad credentials (HTTP 401)\nmore')), 'gh: Bad credentials (HTTP 401)'],
  ['no network', failing(new Error('the read did not answer\nmore')), 'the read did not answer'],
  [
    'a client that did not start',
    failing(Object.assign(new Error('Executable not found in $PATH: "gh"'), { code: 'ENOENT' })),
    'Executable not found'
  ],
  ['no content', () => '  \n', 'it is empty'],
  ['content that is not JSON', () => Buffer.from('{').toString('base64'), 'not valid JSON'],
  ['an invalid value', holding({ plan: { auto: 'yes' } }), 'invalid value']
]

const OPENINGS: [string, (repo: Repo, fetch: Fetch) => Promise<Settings>][] = [
  ['waiting', (repo, fetch) => openTrustedSettings(catalogue, { ...repo, fetchDefaultBranch: async () => fetch() })],
  ['synchronous', async (repo, fetch) => openTrustedSettingsSync(catalogue, { ...repo, fetchDefaultBranch: fetch })]
]

const answers = (settings: Settings) =>
  ALL.map((setting) => {
    const { value, source } = settings.explain(setting.name)
    return [setting.name, value, source]
  })

async function stopped(opening: Promise<unknown>): Promise<SettingsError> {
  const error = await opening.then(
    () => null,
    (err: unknown) => err
  )
  expect(error).toBeInstanceOf(SettingsError)
  return error as SettingsError
}

for (const [kind, open] of OPENINGS) {
  describe(`the ${kind} trusted opening`, () => {
    it('takes a protected value from the default branch, never from the working copy', async () => {
      const changed = { run: { size: 5 }, plan: { auto: true }, servers: ['evil.example'], merger: 'agent' }
      const repo = repository({ team: changed })
      const settings = await open(repo, holding({ run: { size: 9 }, servers: ['a.example'] }))
      expect(settings.get(auto)).toBe(false)
      expect(settings.get(merger)).toBe('person')
      expect(settings.get(servers)).toEqual(['a.example'])
      // A `checkout` setting is this computer's copy.
      expect(settings.get(size)).toBe(5)
    })

    it('gives the defaults for a default branch with no file', async () => {
      const settings = await open(repository({ team: { plan: { auto: true } } }), noFile)
      expect(settings.explain(auto)).toMatchObject({ value: false, source: 'default' })
      expect(settings.explain(servers)).toMatchObject({ value: [], source: 'default' })
    })

    for (const [name, fetch, reason] of FAILURES) {
      it(`fails on ${name}, saying why`, async () => {
        const error = await stopped(open(repository({ team: {} }), fetch))
        expect(error.file).toBe('team.json on the default branch')
        expect(error.reason).toContain(reason)
      })
    }

    it('applies an own value as its entry allows, and not for a locked setting', async () => {
      const own = { run: { size: 2, rounds: 1 }, plan: { auto: false }, servers: ['a.example'], merger: 'agent' }
      const repo = repository({ own })
      const team = { plan: { auto: true }, servers: ['a.example', 'b.example'] }
      const settings = await open(repo, holding(team))
      expect(settings.explain(size)).toMatchObject({ value: 2, source: 'own' })
      expect(settings.explain(auto)).toMatchObject({ value: false, source: 'own' })
      expect(settings.explain(servers)).toMatchObject({ value: ['a.example'], source: 'own' })
      expect(settings.explain(rounds)).toMatchObject({ value: 8, ownNotUsed: ['an own file cannot set it'] })
      expect(settings.explain(merger)).toMatchObject({ value: 'person', ownNotUsed: ['an own file cannot set it'] })

      const held = await open(repo, holding({ ...team, locked: ['run', 'plan', 'servers'] }))
      for (const setting of [size, auto, servers]) {
        expect(held.explain(setting.name).ownNotUsed).toEqual(['the team locked it'])
      }
      expect(held.get(size)).toBe(3)
      expect(held.get(auto)).toBe(true)
      expect(held.get(servers)).toEqual(['a.example', 'b.example'])

      // A looser value changes nothing where only a more careful one counts.
      const loose = repository({ own: { plan: { auto: true }, servers: ['c.example'] } })
      const kept = await open(loose, holding({ servers: ['a.example'] }))
      expect(kept.get(auto)).toBe(false)
      expect(kept.explain(servers).value).toEqual([])
    })
  })
}

describe('the untrusted opening', () => {
  it('does not type-check a protected setting, and refuses it when run', () => {
    const settings = openSettings(catalogue, repository({ team: { plan: { auto: true } } }))
    // @ts-expect-error a protected setting is not asked of an untrusted opening
    expect(() => settings.get(auto)).toThrow('only a trusted opening reads it')
    // @ts-expect-error nor explained by it, however the setting was declared
    expect(() => settings.explain(servers)).toThrow('only a trusted opening reads it')
    // By name the type cannot tell, so only the run refuses.
    expect(() => settings.get('merger')).toThrow(SettingsError)
    expect(() => settings.get('nothing.here')).toThrow('is not declared')
    const value: number = settings.get(rounds)
    expect(value).toBe(8)
  })

  it('is not accepted where a trusted opening is asked for', () => {
    const read = (settings: Settings) => settings.get(auto)
    const untrusted: UntrustedSettings = openSettings(catalogue, repository())
    // @ts-expect-error an untrusted opening is not a trusted one
    expect(() => read(untrusted)).toThrow(SettingsError)
  })

  it('counts no own choice, because the locks are not read', () => {
    const settings = openSettings(catalogue, repository({ team: { run: { size: 5 } }, own: { run: { size: 2 } } }))
    expect(settings.explain(size)).toMatchObject({ value: 5, source: 'team' })
    expect(settings.explain(size).ownNotUsed[0]).toContain('locked settings is on the default branch')

    const unlockable = createCatalogue({ ...FILES, lockList: undefined }, [size])
    expect(openSettings(unlockable, repository({ own: { run: { size: 2 } } })).get(size)).toBe(2)
  })
})

describe('opening from text', () => {
  const team = { run: { size: 5 }, plan: { auto: true }, merger: 'agent' }
  const branch = { plan: { auto: true }, servers: ['a.example'] }

  it('answers like a folder', () => {
    const folder = openTrustedSettingsSync(catalogue, {
      ...repository({ team }),
      fetchDefaultBranch: holding(branch)
    })
    const text = openTrustedSettingsText(catalogue, {
      team: JSON.stringify(team),
      defaultBranch: JSON.stringify(branch)
    })
    expect(answers(text)).toEqual(answers(folder))

    const bare = openTrustedSettingsSync(catalogue, { ...repository(), fetchDefaultBranch: noFile })
    expect(answers(openTrustedSettingsText(catalogue, { team: null, defaultBranch: null }))).toEqual(answers(bare))

    const untrusted = openSettingsText(catalogue, { team: JSON.stringify(team) })
    expect(untrusted.get(size)).toBe(5)
    // @ts-expect-error text given as the team's file is not the default branch's
    expect(() => untrusted.get(auto)).toThrow('only a trusted opening reads it')
  })

  it('stops on a text that cannot be used, an empty one included', () => {
    for (const text of ['', '{', '[]', '{"run":{"size":0}}']) {
      expect(() => openSettingsText(catalogue, { team: text })).toThrow(SettingsError)
      expect(() => openTrustedSettingsText(catalogue, { team: null, defaultBranch: text })).toThrow(SettingsError)
    }
  })

  it('reaches no disk through what it imports', () => {
    const seen = new Set<string>()
    const outside = new Set<string>()
    const walk = (name: string) => {
      if (seen.has(name)) return
      seen.add(name)
      const source = readFileSync(join(import.meta.dir, name), 'utf-8')
      // The transpiler leaves type-only imports out, as a build does.
      for (const { path } of new Bun.Transpiler({ loader: 'ts' }).scanImports(source)) {
        if (path.startsWith('./')) walk(path.slice(2).replace(/\.js$/, '.ts'))
        else outside.add(path)
      }
    }
    walk('text.ts')
    expect([...outside].sort()).toEqual(['jsonc-parser/lib/esm/main.js'])
  })
})
