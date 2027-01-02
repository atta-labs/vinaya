import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createCatalogue, defineSetting } from '@attalabs/vinaya-settings'
import { VINAYA_CATALOGUE } from '@harness/workflow/integration/config/catalogue-all'
import { readVinayaSettings } from '@harness/workflow/integration/config-command'
import { z } from 'zod'
import { type ConfigurationAnswer, configurationParts, type SettingValue } from '@vinaya/configuration'
import { createGitHubConfigReader, openTeamText, readingsOf } from '@vinaya/configuration/reading'

const REPOSITORY = resolve(import.meta.dir, '../../../../..')

// The two web apps' readers, named as the tests run: one app does not depend on the other.
type Repository = { root: string; remote: { owner: string; repo: string } }
type Fetching = { fetch: () => Promise<Response> }
type Brain = {
  createConfigurationRoute: (deps: object) => (req: IncomingMessage, res: ServerResponse) => Promise<void>
  createTeamConfigReader: (deps: Fetching) => (repository: Repository) => Promise<unknown>
  readConfig: (root: string) => { ok: boolean; message?: string }
  resolveBrainRepositories: (repositories: Repository[]) => { source: unknown }[]
  statisticsPlaceOf: (repository: Repository) => unknown
  findingsPlaceOf: (repository: Repository) => unknown
}
type Website = {
  createLiveConfiguration: (deps: Fetching) => () => Promise<ConfigurationAnswer>
  recordsBase: (server: undefined, team: string) => string
}

const load = async <T>(...files: string[]): Promise<T> =>
  Object.assign({}, ...(await Promise.all(files.map((file) => import(join(REPOSITORY, 'apps', file))))))
const brain = await load<Brain>(
  'vinaya-brain/src/server/configuration/route',
  'vinaya-brain/src/server/configuration/source',
  'vinaya-brain/src/server/repositories'
)
const website = await load<Website>(
  'vinaya-portal/src/lib/live/configuration',
  'vinaya-portal/src/lib/live/log-reading'
)
const { createConfigurationRoute, createTeamConfigReader, readConfig, resolveBrainRepositories } = brain
const { statisticsPlaceOf, findingsPlaceOf } = brain
const { createLiveConfiguration } = website
const TEAM = {
  factoryMode: true,
  batch: { maxCapacity: 3 },
  principals: ['octocat'],
  reviewPolicy: { maxRounds: 5 },
  runtimeDir: '/Users/someone/run',
  logs: { url: 'https://log.example.com/here' }
}
const BROKEN = '{ "factoryMode": '
const SCREEN = { mode: 'team', own: null, logKeys: false } as const

let root: string
let before: string

beforeEach(() => {
  before = process.cwd()
  root = mkdtempSync(join(tmpdir(), 'catalogue-screen-'))
  execFileSync('git', ['init', '-q'], { cwd: root })
})

afterEach(() => {
  process.chdir(before)
  rmSync(root, { recursive: true, force: true })
})

const put = (text: string) => writeFileSync(join(root, 'vinaya.config.json'), text)
const answering = (text: string) => async () => new Response(text)
const repository = () => ({ root, remote: { owner: 'acme', repo: 'thing' } })

function opened(content: object | null, catalogue = VINAYA_CATALOGUE) {
  const result = openTeamText(content === null ? null : JSON.stringify(content), catalogue)
  if (!result.ok) throw new Error(result.message)
  return result.team
}

/** The terminal's value of a setting, said as the screen says a value it has no row for. */
function inWords(value: unknown): SettingValue {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.join(', ') || 'None'
  if (typeof value !== 'object') return String(value)
  const count = Object.keys(value).length
  return count === 0 ? 'None' : `${count} ${count === 1 ? 'entry' : 'entries'}`
}

describe('every setting on the screen', () => {
  it('appears with the terminal’s value and source', async () => {
    const team = { factoryMode: true, batch: { maxCapacity: 3 }, principals: ['octocat'] }
    put(JSON.stringify(team))
    // The terminal asks GitHub for the default branch, naming the repository a CI runner sets. A `gh` that fails
    // stands in for it, and the terminal then says what the file says.
    mkdirSync(join(root, 'bin'))
    writeFileSync(join(root, 'bin', 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const path = process.env.PATH
    process.env.PATH = `${join(root, 'bin')}:${path}`
    process.chdir(root)
    const terminal = await readVinayaSettings(root).finally(() => (process.env.PATH = path))
    const entries = readingsOf(opened(team), SCREEN).entries

    expect(terminal.defaultBranch.read).toBe(false)
    expect(entries.map(({ name }) => name).sort()).toEqual([...VINAYA_CATALOGUE.settings.keys()].sort())
    for (const said of terminal.settings) {
      const entry = entries.find(({ name }) => name === said.name)!
      expect([said.name, entry.value, entry.source]).toEqual([said.name, inWords(said.value), said.source])
    }
  })

  it('takes a new setting with no other code, and draws it in a row', () => {
    const added = defineSetting<string>({
      name: 'somethingNew',
      help: 'A setting that no row was written for.',
      group: 'New',
      schema: z.string(),
      default: 'standard',
      readFrom: 'checkout',
      machineFile: 'may-set',
      ownFile: { may: 'nothing' },
      writtenBy: 'team',
      public: true
    })
    const catalogue = createCatalogue(VINAYA_CATALOGUE.files, [...VINAYA_CATALOGUE.settings.values(), added])
    const { entries } = readingsOf(opened({ somethingNew: 'chosen' }, catalogue), SCREEN)
    const shown = configurationParts(entries)
    const rows = shown.parts.flatMap((part) => part.sections.flatMap((section) => section.settings))

    expect(rows.find(({ id }) => id === 'somethingNew')).toMatchObject({
      standard: 'standard',
      control: { kind: 'text' }
    })
    expect(shown.readings.somethingNew).toEqual({ value: 'chosen' })
    // a setting a written row shows is not drawn a second time
    expect(rows.filter(({ id }) => id === 'factoryMode')).toHaveLength(1)
    expect(rows.find(({ id }) => id === 'securityScan.command')).toBeUndefined()
  })

  it('is read from text for the website', async () => {
    const read = createGitHubConfigReader({ fetch: answering(JSON.stringify(TEAM)) })
    const team = await read({ owner: 'acme', repo: 'thing' })
    expect(team?.settings.get('batch.maxCapacity')).toBe(3)
    expect(team?.settings.explain('batch.maxCapacity').source).toBe('team')
    expect(team?.settings.explain('dispatch.timeoutMs')).toMatchObject({ value: 14_400_000, source: 'default' })
  })
})

describe('the public site', () => {
  it('shows nothing of an entry that is not public', async () => {
    const answer = await createLiveConfiguration({ fetch: answering(JSON.stringify(TEAM)) })()
    if (answer.state !== 'read') throw new Error(answer.reason)
    const secret = [...VINAYA_CATALOGUE.settings.values()].filter((setting) => !setting.public)
    expect(secret.map(({ name }) => name)).toContain('runtimeDir')
    for (const { name } of secret) expect(answer.entries!.map((entry) => entry.name)).not.toContain(name)
    for (const row of ['logs', 'logs.url', 'logs.otlp', 'logs.folder', 'runtimeDir']) {
      expect(answer.hidden).toContain(row)
      expect(answer.readings[row]).toBeUndefined()
    }
    expect(answer.file).not.toHaveProperty('runtimeDir')
    expect(answer.file).not.toHaveProperty('logs')
    expect(answer.file).toHaveProperty('factoryMode', true)
    expect(JSON.stringify(answer)).not.toContain('log.example.com')
    const rows = configurationParts(answer.entries!, answer.hidden).parts.flatMap((part) =>
      part.sections.flatMap((section) => section.settings.map(({ id }) => id))
    )
    expect(rows).not.toContain('runtimeDir')
  })

  it('keeps no copy of a default beside the catalogue', () => {
    const readings = readFileSync(join(REPOSITORY, 'packages/configuration/src/readings.ts'), 'utf-8')
    expect(readings).not.toMatch(/FACTORY_DEFAULTS|\bDEFAULT_[A-Z_]+\b|\.default\s*\?\?|14_400_000|1_200_000|900_000/)
  })
})

describe('the moved files', () => {
  /** How many texts each file parses that are not the settings file: a launch's context, and one record of the Log. */
  const FILES: Record<string, number> = {
    'packages/configuration/src/answer.ts': 0,
    'packages/configuration/src/github.ts': 0,
    'packages/configuration/src/index.ts': 0,
    'packages/configuration/src/reading.ts': 0,
    'packages/configuration/src/readings.ts': 0,
    'packages/configuration/src/settings.ts': 0,
    'apps/vinaya-brain/src/server/configuration/route.ts': 0,
    'apps/vinaya-brain/src/server/configuration/source.ts': 0,
    'apps/vinaya-brain/src/server/findings/route.ts': 0,
    'apps/vinaya-brain/src/server/repositories.ts': 1,
    'apps/vinaya-portal/src/lib/live/configuration.ts': 0,
    'apps/vinaya-portal/src/lib/live/log-reading.ts': 1
  }

  it.each(Object.entries(FILES))('%s neither reads nor parses the settings file', (file, parses) => {
    const source = readFileSync(join(REPOSITORY, file), 'utf-8')
    expect(source).not.toMatch(/readFileSync|readFile\(|VinayaConfigSchema|loadConfig|\.safeParse\(/)
    expect(source.match(/JSON\.parse\(/g)?.length ?? 0).toBe(parses)
  })
})

describe('a broken file', () => {
  it('stops the configuration route, on GitHub and in the folder', async () => {
    put(BROKEN)
    expect(await createTeamConfigReader({ fetch: answering(BROKEN) })(repository())).toBeNull()
    let body = ''
    const res = { setHeader: () => {}, end: (text: string) => (body = text) }
    const route = createConfigurationRoute({
      repositories: [{ ...repository(), source: { ok: false, code: 'logs_disabled', message: '' } }],
      mode: 'laptop',
      env: {},
      fetch: answering(BROKEN)
    })
    await route({ method: 'GET', url: '/api/configuration' } as IncomingMessage, res as unknown as ServerResponse)
    expect((JSON.parse(body) as ConfigurationAnswer).state).toBe('not-read')
  })

  it('stops each reader of the Brain server with the one refusal', () => {
    put(BROKEN)
    const read = readConfig(root)
    expect(read).toMatchObject({ ok: false })
    const message = read.ok ? '' : read.message
    expect(message).toStartWith(`${join(root, 'vinaya.config.json')} is not readable JSON`)
    expect(resolveBrainRepositories([repository()])[0]!.source).toEqual({ ok: false, code: 'invalid_config', message })
    expect(statisticsPlaceOf(repository())).toBeNull()
    // the findings route says the configuration cannot be read for a repository with no place
    expect(findingsPlaceOf(repository())).toBeNull()
  })

  it('stops the website', async () => {
    expect((await createLiveConfiguration({ fetch: answering(BROKEN) })()).state).toBe('not-read')
    expect(() => website.recordsBase(undefined, BROKEN)).toThrow('not valid JSON')
  })
})
