/**
 * `vinaya config list`, `get`, `set` and `unset`, run as a person runs them, on a temporary repository whose default
 * branch a stand-in `gh` answers for. The question is asked in-process, where a terminal can be stood in for.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { planSettingChange } from '@harness/workflow/integration/cli-services.js'
import { configSetCommand, configUnsetCommand } from './config'

const ENTRY = join(import.meta.dir, '..', 'index.ts')

const SECRETS = [
  'server-header-secret',
  'read-header-secret',
  'collector-header-secret',
  'check-literal-secret',
  'address-password-secret',
  'address-query-secret'
]

const TEAM = {
  logs: {
    url: 'https://someone:address-password-secret@log.invalid/in?key=address-query-secret',
    headers: { Authorization: 'Bearer server-header-secret' },
    readHeaders: { Authorization: 'read-header-secret' },
    otlp: { url: 'https://collector.invalid', headers: { 'x-key': 'collector-header-secret' } },
    sendSeconds: 1
  },
  checks: {
    'acme/thing': { run: 'true', scope: 'diff', env: { TOKEN: 'check-literal-secret', FORWARDED: true } }
  },
  hardSettings: ['dispatch.agent'],
  reviewPolicy: { maxRounds: 3 }
}

const OWN = { dispatch: { agent: 'codex' }, factoryMode: true }

let root: string
let repo: string
let env: NodeJS.ProcessEnv

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-config-command-')))
  repo = join(root, 'repo')
  const bin = join(root, 'bin')
  for (const dir of [repo, bin, join(root, 'home')]) mkdirSync(dir)
  execFileSync('git', ['init', '-q'], { cwd: repo })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/widget.git'], { cwd: repo })
  writeFileSync(join(repo, 'vinaya.config.json'), JSON.stringify(TEAM))
  writeFileSync(join(repo, 'vinaya.config.local.json'), JSON.stringify(OWN))
  writeFileSync(join(root, 'default-branch'), Buffer.from(JSON.stringify(TEAM)).toString('base64'))
  writeFileSync(
    join(bin, 'gh'),
    [
      '#!/bin/sh',
      'if [ -n "$STAND_IN_UNREAD" ]; then echo "gh: Bad credentials (HTTP 401)" >&2; exit 1; fi',
      `cat '${join(root, 'default-branch')}'`,
      ''
    ].join('\n')
  )
  chmodSync(join(bin, 'gh'), 0o755)
  env = {
    ...stripVinayaEnv(),
    HOME: join(root, 'home'),
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    VINAYA_NO_DEFER: '1'
  }
  delete env.GITHUB_REPOSITORY
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

function config(args: string[], extra: Record<string, string> = {}) {
  const run = spawnSyncBudgeted('bun', [ENTRY, 'config', ...args], {
    cwd: repo,
    env: { ...env, ...extra },
    encoding: 'utf-8'
  })
  for (const secret of SECRETS) expect(`${run.stdout}${run.stderr}`).not.toContain(secret)
  return run
}

type Setting = {
  name: string
  group: string
  value: unknown
  source: string
  default: unknown
  locked: boolean | null
  trusted: boolean
  ownNotUsed: string[]
}

type Report = { defaultBranch: { read: boolean; reason: string | null }; settings: Setting[]; setting: Setting }

const json = (args: string[], extra?: Record<string, string>) => {
  const run = config([...args, '--json'], extra)
  expect(run.status).toBe(0)
  return (JSON.parse(run.stdout) as { data: Report }).data
}

describe('vinaya config', () => {
  test('lists every setting by group with its value and source', () => {
    const run = config(['list'])
    expect(run.status).toBe(0)
    expect(run.stdout).toMatch(/^Log$/m)
    expect(run.stdout).toMatch(/reviewPolicy\.maxRounds\s+3\s+\(team\)/)
    expect(run.stdout).toMatch(/rings\.ring2_asyncAudits\s+true\s+\(default\)/)
    expect(run.stdout).toContain('{"Authorization":"<redacted>"}')
    expect(run.stdout).toContain('"FORWARDED":true')
    expect(run.stdout).not.toContain('not trusted')
    // A group's settings stand together, under one heading.
    const headings = run.stdout.split('\n').filter((line) => /^\S/.test(line))
    expect(headings).toEqual([...new Set(headings)])
  })

  test('shows only the settings that differ from the default', () => {
    const names = json(['list', '--changed']).settings.map(({ name }) => name)
    expect(names).toContain('reviewPolicy.maxRounds')
    expect(names).toContain('logs.headers')
    expect(names).not.toContain('rings.ring2_asyncAudits')
    const text = config(['list', '--changed']).stdout
    expect(text).toContain('reviewPolicy.maxRounds')
    expect(text).not.toContain('ring2_asyncAudits')
  })

  test('explains one setting: value, source, default, lock and the own value not used', () => {
    const run = config(['get', 'dispatch.agent'])
    expect(run.status).toBe(0)
    expect(run.stdout).toMatch(/value\s+\(not set\)/)
    expect(run.stdout).toMatch(/source\s+default/)
    expect(run.stdout).toMatch(/default\s+\(not set\)/)
    expect(run.stdout).toMatch(/locked\s+yes/)
    expect(run.stdout).toMatch(/own value not used\s+the team locked it/)
    expect(json(['get', 'factoryMode']).setting).toMatchObject({
      value: false,
      source: 'default',
      default: false,
      locked: false,
      ownNotUsed: ['an own file can only make it more careful']
    })
  })

  test('gives the same facts as JSON, with header values redacted', () => {
    const report = json(['list'])
    expect(report.defaultBranch).toEqual({ read: true, reason: null })
    const byName = new Map(report.settings.map((setting) => [setting.name, setting]))
    expect(byName.get('logs.otlp.headers')?.value).toEqual({ 'x-key': '<redacted>' })
    expect(byName.get('logs.readHeaders')?.value).toEqual({ Authorization: '<redacted>' })
    expect(byName.get('logs.url')?.value).toBe('https://log.invalid/in?<redacted>')
    expect(byName.get('logs')?.value).toHaveProperty('otlp', {
      url: 'https://collector.invalid',
      headers: { 'x-key': '<redacted>' }
    })
    expect(json(['get', 'logs.headers']).setting).toEqual(byName.get('logs.headers') as Setting)
    config(['get', 'logs'])
    config(['get', 'checks'])
  })

  test('says so when the default branch cannot be read, and marks the local values as not trusted', () => {
    const unread = { STAND_IN_UNREAD: '1' }
    const report = json(['list'], unread)
    expect(report.defaultBranch).toEqual({ read: false, reason: 'cannot be read — gh: Bad credentials (HTTP 401)' })
    const byName = new Map(report.settings.map((setting) => [setting.name, setting]))
    expect(byName.get('reviewPolicy.maxRounds')).toMatchObject({
      value: 3,
      source: 'team',
      trusted: false,
      locked: null
    })
    expect(byName.get('rings.ring2_asyncAudits')?.trusted).toBe(true)
    const run = config(['get', 'reviewPolicy.maxRounds'], unread)
    expect(run.status).toBe(0)
    expect(run.stdout).toContain('The default branch could not be read')
    expect(run.stdout).toContain('team, not trusted')
  })

  test("applies an own stop, not an own choice or the checkout's locks, when the default branch is unread", () => {
    const team = join(repo, 'vinaya.config.json')
    const own = join(repo, 'vinaya.config.local.json')
    writeFileSync(team, JSON.stringify({ ...TEAM, factoryMode: true, hardSettings: ['factoryMode'] }))
    writeFileSync(own, JSON.stringify({ factoryMode: false, reviewPolicy: { maxRounds: 5 } }))
    try {
      const { settings } = json(['list'], { STAND_IN_UNREAD: '1' })
      const byName = new Map(settings.map((setting) => [setting.name, setting]))
      expect(byName.get('factoryMode')).toMatchObject({ value: false, source: 'own', ownNotUsed: [] })
      expect(byName.get('reviewPolicy.maxRounds')).toMatchObject({ value: 3, source: 'team' })
      expect(byName.get('reviewPolicy.maxRounds')?.ownNotUsed).toEqual([
        "the team's list of locked settings is on the default branch, which could not be read"
      ])
      expect(byName.get('hardSettings')).toMatchObject({ value: ['factoryMode'], source: 'team', trusted: false })
    } finally {
      writeFileSync(team, JSON.stringify(TEAM))
      writeFileSync(own, JSON.stringify(OWN))
    }
  })

  test('refuses a broken settings file without quoting it', () => {
    const broken = '{"logs":{"headers":{"Authorization": server-header-secret}}}'
    const machine = join(root, 'home', '.vinaya', 'config.json')
    mkdirSync(join(root, 'home', '.vinaya'), { recursive: true })
    const files = [
      { path: join(repo, 'vinaya.config.json'), restore: JSON.stringify(TEAM), says: '(invalid JSON)' },
      { path: machine, restore: null, says: '(invalid JSON)' },
      { path: join(repo, 'vinaya.config.local.json'), restore: JSON.stringify(OWN), says: '((root): invalid JSON)' }
    ]
    for (const { path, restore, says } of files) {
      writeFileSync(path, broken)
      try {
        for (const args of [['list'], ['get', 'logs.headers', '--json']]) {
          const run = config(args)
          expect(run.status).toBe(1)
          expect(run.stderr).toContain(`is not a valid Vinaya configuration ${says}`)
        }
      } finally {
        if (restore === null) rmSync(path)
        else writeFileSync(path, restore)
      }
    }
  })

  test('refuses a name that is no setting, and an option it does not know', () => {
    const unknown = config(['get', 'nothing.here'])
    expect(unknown.status).toBe(2)
    expect(unknown.stderr).toContain('is not a setting')
    expect(config(['list', '--all']).status).toBe(2)
    expect(config(['get']).status).toBe(2)
  })
})

describe('vinaya config set and unset', () => {
  // Laid out as a person writes it, so that the difference is one line.
  const team = `${JSON.stringify(TEAM, null, 2)}\n`
  const own = `${JSON.stringify(OWN, null, 2)}\n`
  const teamFile = () => join(repo, 'vinaya.config.json')
  const ownFile = () => join(repo, 'vinaya.config.local.json')
  const text = (path: string) => readFileSync(path, 'utf-8')
  const held = (path: string) => JSON.parse(text(path))

  function reset(): void {
    writeFileSync(teamFile(), team)
    writeFileSync(ownFile(), own)
  }

  function unchanged(): void {
    expect(text(teamFile())).toBe(team)
    expect(text(ownFile())).toBe(own)
  }

  afterAll(() => {
    writeFileSync(teamFile(), JSON.stringify(TEAM))
    writeFileSync(ownFile(), JSON.stringify(OWN))
  })

  /** The command in this process, with a terminal whose person gives `answer`. */
  async function asked(command: typeof configSetCommand, args: string[], answer: boolean | null) {
    const out: string[] = []
    const questions: string[] = []
    const write = spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk))
      return true
    })
    const error = spyOn(console, 'error').mockImplementation((line) => {
      out.push(`${line}\n`)
    })
    const cwd = process.cwd()
    const saved = { VINAYA_ROLE: process.env.VINAYA_ROLE, PATH: process.env.PATH, HOME: process.env.HOME }
    process.chdir(repo)
    delete process.env.VINAYA_ROLE
    Object.assign(process.env, { PATH: env.PATH, HOME: env.HOME })
    try {
      await command(args, planSettingChange, {
        isTerminal: () => true,
        confirm: async (question) => {
          questions.push(question)
          // Nothing is written before the answer.
          unchanged()
          return answer
        }
      })
      return { out: out.join(''), questions, code: Number(process.exitCode ?? 0) }
    } finally {
      process.exitCode = 0
      process.chdir(cwd)
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      write.mockRestore()
      error.mockRestore()
    }
  }

  test("shows the difference, asks, then writes the team's file after a yes", async () => {
    reset()
    const set = await asked(configSetCommand, ['reviewPolicy.maxRounds', '4'], true)
    expect(set.questions).toEqual(['Write this change?'])
    expect(set.out).toMatch(/^- +"maxRounds": 3$/m)
    expect(set.out).toMatch(/^\+ +"maxRounds": 4$/m)
    expect(set.out).toContain('Nothing was committed.')
    expect(set.code).toBe(0)
    expect(held(teamFile()).reviewPolicy.maxRounds).toBe(4)
    expect(text(ownFile())).toBe(own)

    reset()
    expect((await asked(configUnsetCommand, ['reviewPolicy.maxRounds'], true)).code).toBe(0)
    expect(held(teamFile()).reviewPolicy).toEqual({})
    expect(text(ownFile())).toBe(own)
  })

  test('writes your own file on request, setting and unsetting', async () => {
    reset()
    expect((await asked(configSetCommand, ['factoryMode', 'false', '--own'], true)).code).toBe(0)
    expect(held(ownFile()).factoryMode).toBe(false)
    expect(text(teamFile())).toBe(team)

    reset()
    expect(config(['unset', 'factoryMode', '--own', '--yes']).status).toBe(0)
    expect(held(ownFile())).toEqual({ dispatch: { agent: 'codex' } })
    expect(text(teamFile())).toBe(team)
  })

  test('writes nothing after a no, with no answer, or with no terminal and no --yes', async () => {
    reset()
    for (const args of [
      ['reviewPolicy.maxRounds', '4'],
      ['factoryMode', 'false', '--own']
    ]) {
      const no = await asked(configSetCommand, args, false)
      expect(no.out).toContain('Nothing was written.')
      expect(no.code).toBe(0)
      expect((await asked(configSetCommand, args, null)).code).toBe(1)
      const run = config(['set', ...args])
      expect(run.status).toBe(1)
      expect(run.stdout).toContain('@@')
      expect(run.stderr).toContain('no terminal')
    }
    expect((await asked(configUnsetCommand, ['factoryMode', '--own'], false)).code).toBe(0)
    unchanged()
  })

  test('names the file a linked team file is written through to, before it asks', async () => {
    const target = join(root, 'linked-team.json')
    writeFileSync(target, team)
    rmSync(teamFile())
    symlinkSync(target, teamFile())
    try {
      writeFileSync(ownFile(), own)
      const no = await asked(configSetCommand, ['reviewPolicy.maxRounds', '4'], false)
      expect(no.out).toContain(`is a link: the file written is ${target}`)
      expect(text(target)).toBe(team)
      const run = config(['set', 'reviewPolicy.maxRounds', '4', '--yes', '--json'])
      expect(JSON.parse(run.stdout).data.notices.join()).toContain(target)
      expect(held(target).reviewPolicy.maxRounds).toBe(4)
    } finally {
      rmSync(teamFile())
      reset()
    }
  })

  test('redacts a credential standing on a line the difference shows', () => {
    // One line holds the whole file, so the difference shows every value of it.
    writeFileSync(teamFile(), JSON.stringify(TEAM))
    const run = config(['set', 'reviewPolicy.maxRounds', '4'])
    expect(run.status).toBe(1)
    expect(run.stdout).toContain('<redacted>')
  })

  test('refuses both inside an agent run, and writes nothing', () => {
    reset()
    for (const args of [
      ['set', 'reviewPolicy.maxRounds', '4'],
      ['set', 'factoryMode', 'false', '--own'],
      ['unset', 'reviewPolicy.maxRounds'],
      ['unset', 'factoryMode', '--own']
    ]) {
      const run = config([...args, '--yes'], { VINAYA_ROLE: 'developer' })
      expect(run.status).toBe(2)
      expect(run.stderr).toContain('an agent never changes a setting')
    }
    unchanged()
  })

  test("prints the library's refusal with its reason, as text and as JSON", () => {
    reset()
    for (const [args, reason] of [
      [['set', 'reviewPolicy.maxRounds', 'many'], 'invalid value'],
      [['set', 'dispatch.agent', 'claude', '--own'], 'the team locked it'],
      [['set', 'factoryMode', 'true', '--own'], 'only make it more careful'],
      [['set', 'managed.version', '1'], 'only a Vinaya command writes it'],
      [['unset', 'nothing.here'], 'no such setting']
    ] as const) {
      const run = config([...args, '--yes'])
      expect(run.status).toBe(2)
      expect(run.stderr).toContain(reason)
      const asJson = config([...args, '--yes', '--json'])
      expect(asJson.status).toBe(2)
      const { data } = JSON.parse(asJson.stdout)
      expect(data).toMatchObject({ written: false, diff: '' })
      expect(run.stderr).toContain(data.reason)
    }
    const unread = config(['set', 'factoryMode', 'false', '--own', '--yes'], { STAND_IN_UNREAD: '1' })
    expect(unread.status).toBe(2)
    expect(unread.stderr).toContain('cannot be read — gh: Bad credentials')
    expect(unread.stderr).not.toContain('reviewPolicy.maxRounds')
    unchanged()
  })

  test('reports a written change as JSON, and asks nothing there without --yes', () => {
    reset()
    const without = config(['set', 'reviewPolicy.maxRounds', '4', '--json'])
    expect(without.status).toBe(1)
    expect(JSON.parse(without.stdout).data).toMatchObject({ written: false })
    unchanged()
    const run = config(['set', 'reviewPolicy.maxRounds', '4', '--yes', '--json'])
    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout).data).toMatchObject({ written: true, reason: null, file: 'team' })
    expect(config(['set', 'reviewPolicy.maxRounds']).status).toBe(2)
    expect(config(['unset']).status).toBe(2)
  })
})
