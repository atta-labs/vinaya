import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { createCatalogue, defineSetting } from './entry.js'
import { openTrustedSettingsSync, type TrustedOptions } from './trusted.js'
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
const models = defineSetting<{ a?: string; b?: string } | undefined>({
  ...common,
  name: 'plan.models',
  schema: z.object({ a: z.string().optional(), b: z.string().optional() }),
  default: undefined,
  readFrom: 'checkout',
  machineFile: 'may-set',
  ownFile: { may: 'choose', anywhere: true }
})
const owner = defineSetting({
  ...common,
  name: 'owner',
  schema: z.string(),
  default: 'nobody',
  readFrom: 'checkout',
  machineFile: 'ignored',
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
  ownFile: { may: 'remove', normalize: (item) => item.toLowerCase() }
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
const catalogue = createCatalogue(FILES, [size, models, owner, auto, servers, locked])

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
  const dir = mkdtempSync(join(tmpdir(), 'settings-'))
  scratch.push(dir)
  return dir
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' })

function write(dir: string, name: string, content: unknown): string {
  const path = join(dir, name)
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
  return path
}

function repository() {
  const root = temp()
  const home = temp()
  mkdirSync(join(home, '.vinaya'))
  git(root, 'init', '-q')
  return { root, home }
}

const branch = (content: unknown) => (): string =>
  Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)).toString('base64')

/** The fetch of a default branch that holds no team file, as the forge client reports it. */
const missing = (): string => {
  throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Not Found (HTTP 404)' })
}

function open(repo: { root: string; home: string }, options: Partial<TrustedOptions> = {}) {
  return openTrustedSettingsSync(catalogue, {
    folder: repo.root,
    home: repo.home,
    env: {},
    fetchDefaultBranch: missing,
    ...options
  })
}

function failure(run: () => unknown): SettingsError {
  try {
    run()
  } catch (err) {
    expect(err).toBeInstanceOf(SettingsError)
    return err as SettingsError
  }
  throw new Error('the opening did not stop')
}

describe('a catalogue', () => {
  it('refuses a name declared twice', () => {
    expect(() => createCatalogue(FILES, [locked, size, size])).toThrow('setting "run.size" is declared twice')
  })

  it('refuses a default outside the valid values and a lock list an own file could shorten', () => {
    expect(() => createCatalogue(FILES, [locked, { ...size, default: 0 }])).toThrow('default')
    expect(() => createCatalogue(FILES, [{ ...locked, ownFile: { may: 'choose' } }])).toThrow('lock list')
  })
})

describe('reading and explaining', () => {
  it('gives the default when there is no file and no setting', () => {
    const repo = repository()
    const settings = open(repo)
    expect(settings.get(size)).toBe(3)
    expect(settings.explain(size)).toMatchObject({ source: 'default', file: null, ownNotUsed: [] })
    write(repo.root, 'team.json', {})
    expect(open(repo).get(owner)).toBe('nobody')
  })

  it("finds the team's file by walking up, never past the repository root", () => {
    const repo = repository()
    const path = write(repo.root, 'team.json', { run: { size: 5 } })
    mkdirSync(join(repo.root, 'deep', 'er'), { recursive: true })
    const found = open(repo, { folder: join(repo.root, 'deep', 'er') }).explain(size)
    expect(found).toMatchObject({ value: 5, source: 'team' })
    expect(found.file).toBe(path)

    const outer = temp()
    write(outer, 'team.json', { run: { size: 9 } })
    mkdirSync(join(outer, 'inner'))
    git(join(outer, 'inner'), 'init', '-q')
    expect(open(repo, { folder: join(outer, 'inner') }).get(size)).toBe(3)
  })

  it('falls back to the machine-wide file, without the keys it may not set', () => {
    const repo = repository()
    write(join(repo.home, '.vinaya'), 'config.json', { run: { size: 7 }, owner: 'me' })
    const settings = open(repo)
    expect(settings.explain(size)).toMatchObject({ value: 7, source: 'machine' })
    expect(settings.explain(owner)).toMatchObject({ value: 'nobody', source: 'default' })
    expect(settings.explain(owner).machineNotUsed).toContain('may not set it')

    write(repo.root, 'team.json', {})
    expect(open(repo).get(size)).toBe(3)
  })

  it('reads a default-branch setting from the default branch only', () => {
    const repo = repository()
    write(repo.root, 'team.json', { plan: { auto: true } })
    expect(open(repo).get(auto)).toBe(false)
    expect(open(repo, { fetchDefaultBranch: branch({ plan: { auto: true } }) }).explain(auto)).toMatchObject({
      value: true,
      source: 'team'
    })
  })

  it('takes an own choice over the team value, and merges a group value', () => {
    const repo = repository()
    write(repo.root, 'team.json', { run: { size: 5 }, plan: { models: { a: 'x', b: 'y' } }, owner: 'team' })
    const path = write(repo.root, 'own.json', { run: { size: 2 }, plan: { models: { b: 'z' } }, owner: 'me' })
    const settings = open(repo)
    expect(settings.explain(size)).toMatchObject({ value: 2, source: 'own' })
    expect(settings.explain(size).file).toContain('own.json')
    expect(path).toContain('own.json')
    expect(settings.get(models)).toEqual({ a: 'x', b: 'z' })
    expect(settings.explain(owner)).toMatchObject({ value: 'team', ownNotUsed: ['an own file cannot set it'] })
  })

  it('says why an own choice was not used', () => {
    const repo = repository()
    write(repo.root, 'own.json', { run: { size: 2 }, plan: { models: { a: 'mine' } } })
    for (const name of ['VINAYA_ROLE', 'GITHUB_ACTIONS']) {
      const settings = open(repo, { env: { [name]: 'yes' } })
      expect(settings.explain(size)).toMatchObject({ value: 3, ownNotUsed: [`${name} is set`] })
      expect(settings.get(models)).toEqual({ a: 'mine' })
    }

    git(repo.root, 'commit', '-q', '--allow-empty', '-m', 'start')
    const linked = join(temp(), 'linked')
    git(repo.root, 'worktree', 'add', '-q', linked)
    const away = open(repo, { folder: linked })
    expect(away.explain(size).ownNotUsed).toEqual(['this command runs in a linked worktree'])
    expect(away.get(models)).toEqual({ a: 'mine' })

    git(repo.root, 'add', 'own.json')
    const tracked = open(repo)
    expect(tracked.explain(size)).toMatchObject({ value: 3, ownNotUsed: ['git tracks it'] })
    expect(tracked.get(models)).toBeUndefined()
  })

  it('ignores a linked own file for a choice', () => {
    const repo = repository()
    symlinkSync(write(temp(), 'elsewhere.json', { run: { size: 2 } }), join(repo.root, 'own.json'))
    expect(open(repo).explain(size)).toMatchObject({ value: 3, ownNotUsed: ['it is a link'] })
  })

  it('honours an own stop wherever it runs, and never an own loosening', () => {
    const repo = repository()
    const team = branch({ plan: { auto: true } })
    write(repo.root, 'own.json', { 'plan.auto': false })
    const stopped = open(repo, { fetchDefaultBranch: team, env: { VINAYA_ROLE: 'developer' } })
    expect(stopped.explain(auto)).toMatchObject({ value: false, source: 'own', ownNotUsed: [] })

    write(repo.root, 'own.json', { plan: { auto: true } })
    expect(open(repo, { fetchDefaultBranch: team }).explain(auto)).toMatchObject({ value: true, source: 'team' })
    expect(open(repo).explain(auto)).toMatchObject({ value: false, source: 'default' })
  })

  it('holds the careful value for an own file that cannot be trusted, without stopping', () => {
    const repo = repository()
    const defaultBranch = branch({ plan: { auto: true }, servers: ['a.example'] })
    for (const untrusted of ['link', 'tracked']) {
      if (untrusted === 'link') symlinkSync(write(temp(), 'elsewhere.json', '{'), join(repo.root, 'own.json'))
      else {
        rmSync(join(repo.root, 'own.json'))
        write(repo.root, 'own.json', '{')
        git(repo.root, 'add', 'own.json')
      }
      const settings = open(repo, { fetchDefaultBranch: defaultBranch })
      expect(settings.get(size)).toBe(3)
      expect(settings.get(auto)).toBe(false)
      expect(settings.get(servers)).toEqual([])
      expect(settings.explain(auto).ownNotUsed[0]).toContain('so the careful value counts')
    }
  })

  it("keeps only the team's servers an own list also holds", () => {
    const repo = repository()
    const team = branch({ servers: ['A.example', 'b.example'] })
    write(repo.root, 'own.json', { servers: ['a.EXAMPLE', 'c.example'] })
    const found = open(repo, { fetchDefaultBranch: team }).explain(servers)
    expect(found).toMatchObject({ value: ['a.example'], source: 'own' })
    expect(found.ownNotUsed).toEqual(["c.example: the team's list does not hold it, and an own file can only remove"])
  })

  it('ignores every own value of a locked setting or group', () => {
    const repo = repository()
    const team = branch({ locked: ['run', 'plan.auto', 'plan.models.a'], plan: { auto: true } })
    write(repo.root, 'own.json', { run: { size: 2 }, plan: { auto: false, models: { a: 'x', b: 'y' } } })
    const settings = open(repo, { fetchDefaultBranch: team })
    expect(settings.explain(size)).toMatchObject({ value: 3, ownNotUsed: ['the team locked it'] })
    expect(settings.explain(auto)).toMatchObject({ value: true, ownNotUsed: ['the team locked it'] })
    expect(settings.explain(models)).toMatchObject({ value: { b: 'y' }, ownNotUsed: ['a: the team locked it'] })
  })
})

describe('a file that cannot be used', () => {
  it('stops on broken JSON with the file and the setting', () => {
    const repo = repository()
    const path = write(repo.root, 'team.json', '{ "run": { "size": 1x } }')
    const error = failure(() => open(repo))
    expect(error.file).toBe(path)
    expect(error.settings).toEqual(['run.size'])
    expect(error.reason).toContain('not valid JSON at line 1')
    expect(error.message).toContain(path)
  })

  it('stops on an invalid value in any file, never giving the default', () => {
    const repo = repository()
    const path = write(repo.root, 'team.json', { run: { size: 0 } })
    const error = failure(() => open(repo))
    expect(error).toMatchObject({ file: path, settings: ['run.size'] })
    expect(error.reason).toContain('invalid value')

    write(repo.root, 'team.json', { run: 4 })
    expect(failure(() => open(repo)).settings).toEqual(['run.size'])

    rmSync(join(repo.root, 'team.json'))
    const machine = write(join(repo.home, '.vinaya'), 'config.json', { owner: 1 })
    expect(failure(() => open(repo))).toMatchObject({ file: machine, settings: ['owner'] })
  })

  it('stops on a file that cannot be read', () => {
    const repo = repository()
    mkdirSync(join(repo.root, 'team.json'))
    expect(failure(() => open(repo)).reason).toContain('cannot be read')

    rmSync(join(repo.root, 'team.json'), { recursive: true })
    const path = write(repo.root, 'team.json', {})
    chmodSync(path, 0o000)
    // A superuser reads it whatever its mode says.
    if (process.getuid?.() !== 0) expect(failure(() => open(repo)).file).toBe(path)
    chmodSync(path, 0o600)
  })

  it('stops when the default branch cannot be read', () => {
    const repo = repository()
    const unanswered = () => {
      throw new Error('no answer')
    }
    const error = failure(() => open(repo, { fetchDefaultBranch: unanswered }))
    expect(error.settings).toEqual(['plan.auto', 'servers', 'locked'])
    expect(error.message).toContain('no answer')
    expect(failure(() => open(repo, { fetchDefaultBranch: branch({ servers: 'x' }) })).settings).toEqual(['servers'])
  })

  it('stops on a broken machine-wide file even beside a team file', () => {
    const repo = repository()
    write(repo.root, 'team.json', {})
    const machine = write(join(repo.home, '.vinaya'), 'config.json', '{')
    expect(failure(() => open(repo)).file).toBe(machine)
  })

  it('stops on a broken own file or a bad own value wherever the command runs', () => {
    const repo = repository()
    git(repo.root, 'commit', '-q', '--allow-empty', '-m', 'start')
    const linked = join(temp(), 'linked')
    git(repo.root, 'worktree', 'add', '-q', linked)
    const elsewhere = [{}, { env: { VINAYA_ROLE: 'developer' } }, { folder: linked }]
    const bad: [unknown, string][] = [
      ['{', 'not valid JSON'],
      ['[]', 'it must be a JSON object'],
      [{ run: { size: 'big' } }, 'invalid value'],
      [{ plan: 'off' }, 'its group is not an object'],
      [{ 'plan.auto': 'no' }, 'invalid value'],
      [{ servers: 'a.example' }, 'invalid value']
    ]
    for (const [content, reason] of bad) {
      write(repo.root, 'own.json', content)
      for (const options of elsewhere) expect(failure(() => open(repo, options)).reason).toContain(reason)
    }

    const path = write(repo.root, 'own.json', {})
    chmodSync(path, 0o000)
    if (process.getuid?.() !== 0) expect(failure(() => open(repo)).reason).toContain('cannot be read')
    chmodSync(path, 0o600)
  })

  it('does not check an own value the team locked, or a tracked own file', () => {
    const repo = repository()
    write(repo.root, 'own.json', { run: { size: 'big' }, plan: 'off', unknown: 1 })
    const defaultBranch = branch({ locked: ['run', 'plan'] })
    expect(open(repo, { fetchDefaultBranch: defaultBranch }).get(size)).toBe(3)
    git(repo.root, 'add', 'own.json')
    expect(open(repo).get(size)).toBe(3)
  })
})

describe('a group that is a setting itself', () => {
  const log = defineSetting({
    ...common,
    name: 'log',
    schema: z
      .literal(false)
      .or(z.object({ days: z.number().optional() }))
      .optional(),
    default: undefined,
    readFrom: 'checkout',
    machineFile: 'may-set',
    ownFile: { may: 'nothing' }
  })
  const days = defineSetting({
    ...common,
    name: 'log.days',
    schema: z.number(),
    default: 9,
    readFrom: 'checkout',
    machineFile: 'may-set',
    ownFile: { may: 'nothing' }
  })
  const grouped = createCatalogue({ ...FILES, lockList: undefined }, [days, log])
  const read = (team: unknown) => {
    const repo = repository()
    write(repo.root, 'team.json', team)
    return openTrustedSettingsSync(grouped, {
      folder: repo.root,
      home: repo.home,
      env: {},
      fetchDefaultBranch: missing
    })
  }

  it('may hold a value of its own, and the settings inside it are not set', () => {
    const opened = read({ log: false })
    expect(opened.get(log)).toBe(false)
    expect(opened.get(days)).toBe(9)
  })

  it('still refuses a value its own schema does not accept', () => {
    expect(failure(() => read({ log: 5 })).settings).toEqual(['log'])
  })
})
