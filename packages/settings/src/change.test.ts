import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { applyChange, type ChangeOptions, type ChangePlan, type ChangeRequest, planChange } from './change.js'
import { createCatalogue, defineSetting } from './entry.js'

const FILES = { teamFile: 'team.json', machineFile: 'config.json', ownFile: 'own.json', lockList: 'locked' }

const common = { help: 'help', group: 'group', writtenBy: 'team', public: true } as const
const local = { ...common, readFrom: 'checkout', machineFile: 'may-set' } as const
const held = { ...common, readFrom: 'default-branch', machineFile: 'ignored' } as const

const ALL = [
  defineSetting({
    ...local,
    name: 'run.size',
    schema: z.number().int().positive(),
    default: 3,
    ownFile: { may: 'choose' }
  }),
  defineSetting({
    ...local,
    name: 'run.rounds',
    schema: z.number().int().positive(),
    default: 8,
    ownFile: { may: 'nothing' }
  }),
  defineSetting({
    ...local,
    name: 'run.times',
    schema: z.object({ a: z.number().optional(), b: z.number().optional() }),
    default: {},
    ownFile: { may: 'choose' }
  }),
  defineSetting<string[]>({
    ...local,
    name: 'names',
    schema: z.array(z.string()),
    default: [],
    ownFile: { may: 'choose' }
  }),
  defineSetting({
    ...held,
    name: 'plan.auto',
    schema: z.boolean(),
    default: false,
    ownFile: { may: 'tighten', careful: false, looser: true }
  }),
  defineSetting<string[]>({
    ...held,
    name: 'servers',
    schema: z.array(z.string()),
    default: [],
    ownFile: { may: 'remove' }
  }),
  defineSetting<string[]>({
    ...held,
    name: 'locked',
    schema: z.array(z.string()),
    default: [],
    ownFile: { may: 'nothing' }
  }),
  defineSetting({
    ...local,
    name: 'version',
    schema: z.string(),
    default: '0',
    ownFile: { may: 'nothing' },
    writtenBy: 'vinaya'
  })
]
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'settings-change-')))
  scratch.push(dir)
  return dir
}

type Repo = { folder: string; home: string; team: string; own: string; options: ChangeOptions }

const branch = (content: unknown) => () => Buffer.from(JSON.stringify(content)).toString('base64')

const TEAM = `{
  "zeta": "kept",
  "run": {
    "size": 3,
    "rounds": 8
  },
  "names": ["a", "b"],
  "tail": { "x": 1, "y": [2] }
}
`

function repository(files: { team?: string; own?: string } = {}, defaultBranch: unknown = {}): Repo {
  const folder = temp()
  const home = temp()
  execFileSync('git', ['init', '-q'], { cwd: folder, stdio: 'pipe' })
  const team = join(folder, 'team.json')
  const own = join(folder, 'own.json')
  if (files.team !== undefined) writeFileSync(team, files.team)
  if (files.own !== undefined) writeFileSync(own, files.own)
  const options = { folder, home, env: {}, fetchDefaultBranch: branch(defaultBranch) }
  return { folder, home, team, own, options }
}

function planned(request: ChangeRequest, options: ChangeOptions): ChangePlan {
  const result = planChange(catalogue, request, options)
  if (!result.ok) throw new Error(result.reason)
  return result.plan
}

function refusal(request: ChangeRequest, options: ChangeOptions): string {
  const result = planChange(catalogue, request, options)
  if (result.ok) throw new Error(`not refused: ${result.plan.diff}`)
  return result.reason
}

function changed(request: ChangeRequest, options: ChangeOptions): ChangePlan {
  const plan = planned(request, options)
  expect(applyChange(plan)).toMatchObject({ ok: true })
  return plan
}

const read = (path: string) => readFileSync(path, 'utf-8')

const minusPlus = (diff: string) => diff.split('\n').filter((line) => /^[-+](?![-+])/.test(line))

describe('planning and applying a change', () => {
  it('returns the exact difference and writes nothing until applied', () => {
    const repo = repository({ team: TEAM })
    const plan = planned({ name: 'run.size', file: 'team', value: 5 }, repo.options)
    expect(read(repo.team)).toBe(TEAM)
    expect(minusPlus(plan.diff)).toEqual(['-    "size": 3,', '+    "size": 5,'])
    expect(applyChange(plan)).toEqual({ ok: true, notices: [] })
    expect(read(repo.team)).toBe(TEAM.replace('"size": 3', '"size": 5'))
    expect(readdirSync(repo.folder).sort()).toEqual(['.git', 'team.json'])
  })

  it('keeps the layout of a list on one line and of one over several', () => {
    const repo = repository({ team: TEAM })
    changed({ name: 'names', file: 'team', value: ['c'] }, repo.options)
    expect(read(repo.team)).toBe(TEAM.replace('["a", "b"]', '["c"]'))
    const tall = '{\n\t"names": [\n\t\t"a"\n\t]\n}'
    writeFileSync(repo.team, tall)
    changed({ name: 'names', file: 'team', value: ['a', 'b'] }, repo.options)
    expect(read(repo.team)).toBe('{\n\t"names": [\n\t\t"a",\n\t\t"b"\n\t]\n}')
  })

  it('adds a missing setting after the last member, with its groups', () => {
    const repo = repository({ team: '{\r\n    "zeta": 1\r\n}\r\n' })
    changed({ name: 'run.size', file: 'team', value: 5 }, repo.options)
    expect(read(repo.team)).toBe('{\r\n    "zeta": 1,\r\n    "run": {\r\n        "size": 5\r\n    }\r\n}\r\n')
  })

  it('adds inside a group on one line, and inside an empty group', () => {
    const repo = repository({ team: '{\n  "run": { "size": 3 },\n  "plan": {}\n}\n' })
    changed({ name: 'run.rounds', file: 'team', value: 2 }, repo.options)
    changed({ name: 'plan.auto', file: 'team', value: true }, repo.options)
    expect(read(repo.team)).toBe('{\n  "run": { "size": 3, "rounds": 2 },\n  "plan": {\n    "auto": true\n  }\n}\n')
  })

  it('creates the team file at the repository root', () => {
    const repo = repository()
    const nested = join(repo.folder, 'nested')
    mkdirSync(nested)
    const plan = changed({ name: 'run.size', file: 'team', value: 5 }, { ...repo.options, folder: nested })
    expect(plan.before).toBeNull()
    expect(read(repo.team)).toBe('{\n  "run": {\n    "size": 5\n  }\n}\n')
  })

  it('changes nothing when the value is already there', () => {
    const repo = repository({ team: TEAM })
    expect(planned({ name: 'run.size', file: 'team', value: 3 }, repo.options).diff).toBe('')
  })

  it('keeps a linked team file a link, and its mode', () => {
    const repo = repository()
    const real = join(repo.folder, 'real.json')
    writeFileSync(real, TEAM)
    chmodSync(real, 0o600)
    symlinkSync(real, repo.team)
    changed({ name: 'run.size', file: 'team', value: 5 }, repo.options)
    expect(lstatSync(repo.team).isSymbolicLink()).toBe(true)
    expect(read(real)).toContain('"size": 5')
    expect(statSync(real).mode & 0o777).toBe(0o600)
  })

  it('writes the machine-wide file', () => {
    const repo = repository()
    changed({ name: 'run.size', file: 'machine', value: 5 }, repo.options)
    expect(JSON.parse(read(join(repo.home, '.vinaya', 'config.json')))).toEqual({ run: { size: 5 } })
  })
})

describe('removing a setting', () => {
  const remove = (name: string, repo: Repo) => changed({ name, file: 'team', remove: true }, repo.options)

  it('takes out only its lines, wherever it stands', () => {
    const first = repository({ team: TEAM })
    remove('run.size', first)
    expect(read(first.team)).toBe(TEAM.replace('"size": 3,\n    ', ''))
    const last = repository({ team: TEAM })
    const plan = remove('run.rounds', last)
    expect(read(last.team)).toBe(TEAM.replace(',\n    "rounds": 8', ''))
    expect(minusPlus(plan.diff)).toEqual(['-    "size": 3,', '-    "rounds": 8', '+    "size": 3'])
    const only = repository({ team: '{\n  "names": []\n}\n' })
    remove('names', only)
    expect(read(only.team)).toBe('{}\n')
  })

  it('changes nothing, and creates no file, when it is not set', () => {
    const repo = repository()
    expect(remove('run.size', repo).diff).toBe('')
    expect(existsSync(repo.team)).toBe(false)
  })

  it('removes an own stop written as a dotted key and inside its group', () => {
    const repo = repository({ own: '{\n  "plan.auto": false,\n  "plan": {\n    "auto": false\n  }\n}\n' })
    changed({ name: 'plan.auto', file: 'own', remove: true }, repo.options)
    expect(JSON.parse(read(repo.own))).toEqual({ plan: {} })
  })

  it('removes an own value without the default branch', () => {
    const repo = repository({ own: '{\n  "names": ["a"]\n}\n' })
    const offline = () => {
      throw new Error('no network')
    }
    changed({ name: 'names', file: 'own', remove: true }, { ...repo.options, fetchDefaultBranch: offline })
    expect(read(repo.own)).toBe('{}\n')
  })
})

describe('refusals', () => {
  const repo = () => repository({ team: TEAM }, { locked: ['run.size', 'run.times.a'], servers: ['x', 'y'] })
  const own = (name: string, value: unknown): ChangeRequest => ({ name, file: 'own', value })

  it('names an invalid value, an unknown setting and a broken file', () => {
    const r = repo()
    expect(refusal({ name: 'run.size', file: 'team', value: -1 }, r.options)).toContain('invalid value')
    expect(refusal({ name: 'run.size', file: 'team', value: undefined }, r.options)).toContain('invalid value')
    expect(refusal({ name: 'nope', file: 'team', value: 1 }, r.options)).toContain('no such setting')
    writeFileSync(r.team, '{ // note\n}')
    expect(refusal({ name: 'run.size', file: 'team', value: 1 }, r.options)).toContain('not valid JSON')
    expect(read(r.team)).toBe('{ // note\n}')
  })

  it('refuses a new file that would be invalid as a whole', () => {
    const r = repository({ team: '{ "run": { "rounds": "many" } }' })
    expect(refusal({ name: 'run.size', file: 'team', value: 1 }, r.options)).toContain('run.rounds')
    const checked = { ...repo().options, checkFile: () => 'size and rounds disagree' }
    expect(refusal({ name: 'run.size', file: 'team', value: 1 }, checked)).toContain('size and rounds disagree')
    const blocked = repository({ team: '{ "run": 1 }' })
    expect(refusal({ name: 'run.size', file: 'team', value: 1 }, blocked.options)).toContain('not an object')
    const twice = repository({ team: '{ "run": {}, "run": {} }' })
    expect(refusal({ name: 'run.size', file: 'team', value: 1 }, twice.options)).toContain('twice')
  })

  it('refuses an own value for a team-only or locked setting', () => {
    const r = repo()
    expect(refusal(own('run.rounds', 2), r.options)).toContain('only the team can set it')
    expect(refusal(own('run.size', 2), r.options)).toContain('the team locked it')
    expect(refusal(own('run.times', { a: 1 }), r.options)).toContain('run.times.a: the team locked it')
    expect(refusal(own('names', ['a']), { ...r.options, fetchDefaultBranch: undefined })).toContain('was not read')
    const offline = () => {
      throw new Error('no network')
    }
    expect(refusal(own('names', ['a']), { ...r.options, fetchDefaultBranch: offline })).toContain('no network')
    expect(existsSync(r.own)).toBe(false)
  })

  it('refuses an own value that is less careful', () => {
    const r = repo()
    expect(refusal(own('plan.auto', true), r.options)).toContain('more careful')
    expect(refusal(own('servers', ['x', 'z']), r.options)).toContain('does not hold z')
    changed(own('plan.auto', false), r.options)
    changed(own('servers', ['x']), r.options)
    expect(JSON.parse(read(r.own))).toEqual({ plan: { auto: false }, servers: ['x'] })
  })

  it('refuses an own file that is tracked or a link', () => {
    const r = repository({ own: '{}' })
    execFileSync('git', ['add', 'own.json'], { cwd: r.folder, stdio: 'pipe' })
    expect(refusal(own('names', ['a']), r.options)).toContain('git tracks it')
    const linked = repository({ team: '{}' })
    symlinkSync(linked.team, linked.own)
    expect(refusal(own('names', ['a']), linked.options)).toContain('it is a link')
  })

  it('refuses an agent, and a vinaya setting outside a Vinaya command', () => {
    const r = repo()
    const agent = { ...r.options, env: { VINAYA_ROLE: 'developer' } }
    expect(refusal({ name: 'run.size', file: 'team', value: 5 }, agent)).toContain('an agent never changes')
    const version: ChangeRequest = { name: 'version', file: 'team', value: '1' }
    expect(refusal(version, r.options)).toContain('only a Vinaya command')
    changed(version, { ...r.options, vinayaCommand: true })
  })

  it('refuses a setting the machine-wide file may not set', () => {
    expect(refusal({ name: 'plan.auto', file: 'machine', value: false }, repo().options)).toContain('may not set')
  })

  it('refuses the second of two planned changes', () => {
    const r = repo()
    const first = planned({ name: 'run.size', file: 'team', value: 5 }, r.options)
    const second = planned({ name: 'run.rounds', file: 'team', value: 2 }, r.options)
    expect(applyChange(first)).toMatchObject({ ok: true })
    const result = applyChange(second)
    expect(result.ok === false && result.reason).toContain('changed since this change was planned')
    expect(read(r.team)).toBe(TEAM.replace('"size": 3', '"size": 5'))
  })

  it('refuses to create a file that appeared since it was planned', () => {
    const r = repository()
    const plan = planned({ name: 'run.size', file: 'team', value: 5 }, r.options)
    writeFileSync(r.team, '{}')
    expect(applyChange(plan)).toMatchObject({ ok: false })
    expect(read(r.team)).toBe('{}')
  })
})

describe('a write that stops halfway', () => {
  it('keeps the old bytes and leaves nothing beside them', () => {
    const repo = repository({ team: TEAM })
    const plan = planned({ name: 'run.size', file: 'team', value: 5 }, repo.options)
    const stop = () => {
      throw new Error('stopped')
    }
    expect(() => applyChange(plan, { beforeSwap: stop })).toThrow('stopped')
    expect(read(repo.team)).toBe(TEAM)
    expect(readdirSync(repo.folder).sort()).toEqual(['.git', 'team.json'])
  })
})

describe('notices', () => {
  const ownRequest: ChangeRequest = { name: 'names', file: 'own', value: ['a'] }

  it('says when git does not ignore a new own file, once it is created', () => {
    const repo = repository()
    expect(planned(ownRequest, repo.options).notices.join()).toContain('git does not ignore own.json')
    writeFileSync(join(repo.folder, '.gitignore'), '/own.json\n')
    expect(changed(ownRequest, repo.options).notices).toEqual([])
    rmSync(join(repo.folder, '.gitignore'))
    expect(planned({ ...ownRequest, value: ['b'] }, repo.options).notices).toEqual([])
  })

  it('says a protected setting of the team file counts once on the default branch', () => {
    const repo = repository({ team: '{}' })
    const notices = planned({ name: 'plan.auto', file: 'team', value: true }, repo.options).notices
    expect(notices.join()).toContain('only once it is on the default branch')
    expect(planned({ name: 'run.size', file: 'team', value: 5 }, repo.options).notices).toEqual([])
  })

  it('says a new team file ends the machine-wide values', () => {
    const repo = repository()
    mkdirSync(join(repo.home, '.vinaya'))
    writeFileSync(join(repo.home, '.vinaya', 'config.json'), '{}')
    const notices = planned({ name: 'run.size', file: 'team', value: 5 }, repo.options).notices
    expect(notices.join()).toContain('machine-wide file no longer gives any value')
  })
})
