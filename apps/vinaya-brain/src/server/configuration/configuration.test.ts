import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { LOG_SETTINGS } from '@attalabs/vinaya-log-sdk/settings-catalogue'
import { COUNCIL_SETTINGS } from '@harness/kernel/config/catalogue.ts'
import {
  CONFIG_KEY_ORDER,
  LOCAL_CHOICE_KEYS,
  LOCAL_NARROWING_KEYS,
  LOCAL_OVERRIDABLE_KEYS,
  LOCAL_STOP_KEYS,
  LOCAL_OVERRIDE_FILENAME,
  VinayaConfigSchema
} from '@harness/workflow/integration/config/compose.ts'
import {
  CONFIGURATION_PARTS,
  type ConfigurationAnswer,
  OWN_FILE,
  OWN_SETTINGS,
  type SettingControl
} from '@vinaya/configuration'
import { FACTORY_DEFAULTS, type Fetch, KEEP_MS, MAX_FILE_BYTES, readingsOf } from '@vinaya/configuration/reading'
import type { BrainRepository } from '../repositories.ts'
import { createConfigurationRoute, type ConfigurationRouteDeps } from './route.ts'
import { createTeamConfigReader } from './source.ts'

const SETTINGS = CONFIGURATION_PARTS.flatMap((part) => part.sections.flatMap((section) => section.settings))
const LAPTOP = { mode: 'laptop', own: null, logKeys: false } as const
const REPO_CONFIG = JSON.parse(readFileSync(resolve(import.meta.dir, '../../../../../vinaya.config.json'), 'utf-8'))

const OMITTED_KEYS = {
  managed: 'Tracks what Vinaya installed and owns.',
  generatedOutputs: 'Tracks files the loop regenerates.',
  gateCutovers: 'Tracks when governance checks took effect.',
  logPublish: 'Retired and refused by the configuration loader.',
  runner: 'There is only one supported runner.'
}

function keysWithoutSettings(keys: readonly string[]): string[] {
  return keys.filter(
    (key) => !Object.hasOwn(OMITTED_KEYS, key) && !SETTINGS.some(({ id }) => id === key || id.startsWith(`${key}.`))
  )
}

describe('configuration key coverage', () => {
  it('accounts for every key in the configuration', () => {
    expect(keysWithoutSettings(CONFIG_KEY_ORDER)).toEqual([])
  })

  it('names every key left uncovered, even a prefix of a setting', () => {
    expect(keysWithoutSettings(['risk', 'review', 'reviewPolicy', 'checks', 'runner', 'newKey'])).toEqual([
      'risk',
      'review',
      'newKey'
    ])
  })
})

function fits(value: unknown, control: SettingControl, on: boolean): void {
  if (control.kind === 'switch' || control.kind === 'sides' || control.kind === 'soon') {
    // two sides, neither of them set, answer in words
    if (control.kind === 'sides' && value === 'You choose at each start') return
    expect(typeof value).toBe('boolean')
    return
  }
  expect(typeof value).toBe('string')
  if (control.kind === 'number' && on) expect(value as string).toMatch(/^\d+(\.\d+)?$/)
  if (control.kind === 'select' && on) expect(control.options).toContain(value as string)
}

function checkAll(readings: ReturnType<typeof readingsOf>['readings']): void {
  expect(Object.keys(readings).sort()).toEqual(SETTINGS.map((setting) => setting.id).sort())
  for (const setting of SETTINGS) {
    const reading = readings[setting.id]!
    fits(reading.value, setting.control, true)
    expect(reading.more?.length).toBe(setting.more?.length)
    for (const [i, more] of (setting.more ?? []).entries()) {
      fits(reading.more![i], more.control, reading.value !== false)
    }
  }
}

describe('the written-again defaults', () => {
  const strict = resolve(import.meta.dir, '../../../../../harness/processes/vinaya-strict')
  const sources: [keyof typeof FACTORY_DEFAULTS, string, string][] = [
    ['dispatchTimeoutMs', 'loops/dev-review/dispatch/dispatch.ts', 'DEFAULT_TIMEOUT_MS'],
    ['reviewerTimeoutMs', 'loops/dev-review/dispatch/dispatch.ts', 'DEFAULT_REVIEWER_TIMEOUT_MS'],
    ['commandTimeoutMs', 'tools/pr-report/pr-report-engine.ts', 'DEFAULT_COMMAND_TIMEOUT_MS'],
    ['batchCapacity', 'loops/dev-review/run-control/batch-start.ts', 'DEFAULT_BATCH_CAPACITY'],
    ['maxRounds', 'tools/task-contract/review-policy.ts', 'DEFAULT_MAX_ROUNDS']
  ]

  it.each(sources)('keeps %s equal to the factory’s', (key, file, name) => {
    const found = new RegExp(`export const ${name} = ([\\d_]+)`).exec(readFileSync(join(strict, file), 'utf-8'))
    expect(Number(found?.[1]?.replaceAll('_', ''))).toBe(FACTORY_DEFAULTS[key])
  })

  // The factory takes these from a catalogue entry: its source names the entry, and the screen shows the entry's.
  const entries: [keyof typeof FACTORY_DEFAULTS, string, string, number][] = [
    [
      'maxRuns',
      'integration/council-command.ts',
      'DEFAULT_MAX_RUNS = COUNCIL_SETTINGS.maxRuns.default',
      COUNCIL_SETTINGS.maxRuns.default
    ],
    [
      'keepDays',
      '../../../packages/log-sdk/src/writer/settings.ts',
      'DEFAULT_KEEP_DAYS = LOG_SETTINGS.keepDays.default',
      LOG_SETTINGS.keepDays.default
    ],
    [
      'keepUnsentDays',
      '../../../packages/log-sdk/src/writer/settings.ts',
      'DEFAULT_KEEP_UNSENT_DAYS = LOG_SETTINGS.keepUnsentDays.default',
      LOG_SETTINGS.keepUnsentDays.default
    ],
    [
      'sendBoundMs',
      '../../kernel/log/local-copy-writer.ts',
      'LOCAL_COPY_SEND_BOUND_MS = LOG_SETTINGS.sendSeconds.default * 1000',
      LOG_SETTINGS.sendSeconds.default * 1000
    ]
  ]

  it.each(entries)('takes %s from its entry, as the factory does', (key, file, declared, value) => {
    expect(readFileSync(join(strict, file), 'utf-8')).toContain(`export const ${declared}\n`)
    expect(FACTORY_DEFAULTS[key]).toBe(value)
  })
})

describe('readingsOf', () => {
  it('uses singular units for the team’s limits of one', () => {
    const config = VinayaConfigSchema.parse({
      reviewPolicy: { maxRounds: 1, maxTaskMinutes: 60, readyPushTimeoutMinutes: 1 }
    })
    const { readings } = readingsOf(config, {
      ...LAPTOP,
      own: VinayaConfigSchema.parse({
        reviewPolicy: { maxRounds: 2, maxTaskMinutes: 120, readyPushTimeoutMinutes: 2 }
      })
    })
    expect(readings['reviewPolicy.maxRounds']).toEqual({ value: '2', team: '1 round' })
    expect(readings['reviewPolicy.maxTaskMinutes']).toEqual({ value: '2', team: '1 hour' })
    expect(readings['reviewPolicy.readyPushTimeoutMinutes']).toEqual({ value: '2', team: '1 minute' })
  })

  it('uses a singular unit for the one-minute quiet threshold', () => {
    const config = VinayaConfigSchema.parse({ missionControl: { quietMinutes: 1 } })
    expect(readingsOf(config, LAPTOP).readings.missionControl).toEqual({ value: '1 minute and 10 minutes' })
  })

  it('keeps a fractional quiet threshold distinct from a singular minute', () => {
    const config = VinayaConfigSchema.parse({ missionControl: { quietMinutes: 1.004 } })
    expect(readingsOf(config, LAPTOP).readings.missionControl).toEqual({ value: '1.004 and 10 minutes' })
  })

  it('keeps dispatch times close to one distinct from an exact hour or minute', () => {
    const config = VinayaConfigSchema.parse({ dispatch: { timeoutMs: 3_596_400, reviewerTimeoutMs: 60_240 } })
    const { readings } = readingsOf(config, LAPTOP)
    expect(readings['dispatch.timeoutMs']).toEqual({ value: '0.999' })
    expect(readings['dispatch.reviewerTimeoutMs']).toEqual({ value: '1.004' })
  })

  it('answers with just the names of the parts that wait for a person', () => {
    const config = VinayaConfigSchema.parse({
      factoryMode: true,
      riskyChanges: [
        { name: 'Billing', paths: ['src/payments/'], person: 'octocat' },
        { name: 'Shipping', paths: ['src/shipping/**'], person: 'hubot' }
      ]
    })
    expect(readingsOf(config, LAPTOP).readings.riskyChanges).toEqual({ value: 'Billing, Shipping' })
  })

  it('names the settings the team locks as the screen does, and a locked group as the file does', () => {
    const config = VinayaConfigSchema.parse({ hardSettings: ['factoryMode', 'reviewPolicy'] })
    expect(readingsOf(config, LAPTOP).readings.hardSettings).toEqual({
      value: 'Add finished work without asking me, reviewPolicy'
    })
    expect(readingsOf(null, LAPTOP).readings.hardSettings).toEqual({ value: 'None' })
  })

  it('answers None when no parts are listed to wait for a person', () => {
    expect(readingsOf(null, LAPTOP).readings.riskyChanges).toEqual({ value: 'None' })
    const config = VinayaConfigSchema.parse({ riskyChanges: [] })
    expect(readingsOf(config, LAPTOP).readings.riskyChanges).toEqual({ value: 'None' })
  })

  it('answers every setting with the real defaults when nothing is set', () => {
    const { readings, changedHere } = readingsOf(null, LAPTOP)
    checkAll(readings)
    expect(changedHere).toBe(0)
    expect(readings['reviewPolicy.maxRounds']).toEqual({ value: '8' })
    expect(readings['reviewPolicy.maxTaskMinutes']).toEqual({ value: '3' })
    expect(readings['batch.maxCapacity']).toEqual({ value: '1' })
    expect(readings['dispatch.timeoutMs']).toEqual({ value: '4' })
    expect(readings.logs).toEqual({ value: true })
    expect(readings.releaseActor).toEqual({ value: 'github-actions[bot]' })
    expect(readings.missionControl).toEqual({ value: '5 and 10 minutes' })
    expect(readings['logs.keepUnsentDays']).toEqual({ value: '30', more: ['3'] })
    expect(readings.principals).toEqual({ value: '' })
  })

  it("answers every setting of this repository's own configuration", () => {
    const { readings } = readingsOf(VinayaConfigSchema.parse(REPO_CONFIG), LAPTOP)
    checkAll(readings)
  })

  it('keeps a fraction of an hour and drops the fraction of an unknown model', () => {
    const config = VinayaConfigSchema.parse({
      reviewPolicy: { maxTaskMinutes: 90 },
      planning: { reviewModel: { codex: 'gpt-9' } }
    })
    const { readings } = readingsOf(config, LAPTOP)
    expect(readings['reviewPolicy.maxTaskMinutes']!.value).toBe('1.5')
    expect(readings['planning.reviewModel']!.value).toBe('gpt-9')
  })

  it('answers a command by its program alone, whatever its arguments hold', () => {
    const shown = (command: string[]) =>
      readingsOf(VinayaConfigSchema.parse({ securityScan: { command } }), LAPTOP).readings.securityScan!.value
    for (const argument of [
      'cd /Users/MARKER/tools && ./scan',
      '-I/Users/MARKER/lib',
      'file:///Users/MARKER/rules.yml',
      '--url=https://h.example/?key=MARKER',
      `--key=${'ab12'.repeat(8)}`
    ])
      expect(shown(['semgrep', argument])).toBe('semgrep …')
    expect(shown(['semgrep'])).toBe('semgrep')
    for (const program of ['/Users/MARKER/scan', './scan', 'KEY=MARKER', '~/scan'])
      expect(shown([program, 'x'])).toBe('Your own command')
  })

  it('says a time limit of 0 is no limit', () => {
    const { readings } = readingsOf(VinayaConfigSchema.parse({ reviewPolicy: { maxTaskMinutes: 0 } }), {
      ...LAPTOP,
      own: VinayaConfigSchema.parse({ reviewPolicy: { maxTaskMinutes: 60 } })
    })
    expect(readings['reviewPolicy.maxTaskMinutes']).toEqual({ value: '1', team: 'No limit' })
  })

  it('leaves out the review settings the factory itself refuses', () => {
    const { readings } = readingsOf(VinayaConfigSchema.parse({ reviewPolicy: { codeReviewThreshold: 'x' } }), LAPTOP)
    expect(readings['reviewPolicy.codeReviewThreshold']).toBeUndefined()
    expect(readings.factoryMode).toBeDefined()
  })
})

const SUPPRESSING = ['VINAYA_ROLE', 'GITHUB_ACTIONS'] as const
let root: string
let saved: (string | undefined)[]

beforeEach(() => {
  saved = SUPPRESSING.map((name) => process.env[name])
  for (const name of SUPPRESSING) delete process.env[name]
  root = mkdtempSync(join(tmpdir(), 'brain-configuration-'))
  execFileSync('git', ['init', '-q'], { cwd: root })
})

afterEach(() => {
  SUPPRESSING.forEach((name, i) => {
    if (saved[i] !== undefined) process.env[name] = saved[i]
  })
  rmSync(root, { recursive: true, force: true })
})

const put = (name: string, content: unknown): void =>
  writeFileSync(join(root, name), typeof content === 'string' ? content : JSON.stringify(content))

const repository = (): BrainRepository => ({
  root,
  remote: { owner: 'acme', repo: 'thing' },
  source: { ok: false, code: 'logs_disabled', message: '' }
})

const answering =
  (content: unknown, status = 200): Fetch =>
  async () =>
    new Response(typeof content === 'string' ? content : JSON.stringify(content), { status })

const offline: Fetch = async () => {
  throw new Error(`MARKER_ERROR ${root}`)
}

async function ask(deps: Partial<ConfigurationRouteDeps>, method = 'GET') {
  const headers: Record<string, string> = {}
  let body = ''
  const res = {
    statusCode: 0,
    setHeader: (name: string, value: string) => {
      headers[name] = value
    },
    end: (text: string) => {
      body = text
    }
  }
  const route = createConfigurationRoute({ repositories: [repository()], mode: 'laptop', env: {}, ...deps })
  await route({ method, url: '/api/configuration' } as IncomingMessage, res as unknown as ServerResponse)
  return { status: res.statusCode, headers, body, answer: JSON.parse(body) as ConfigurationAnswer }
}

function read(answer: ConfigurationAnswer) {
  if (answer.state !== 'read') throw new Error(answer.reason)
  return answer
}

describe('the configuration route', () => {
  it("answers GitHub's file from the default branch, with no credential", async () => {
    const calls: [string, RequestInit][] = []
    const fetcher: Fetch = async (url, init) => {
      calls.push([url, init])
      return answering({ factoryMode: true })(url, init)
    }
    const { status, headers, answer } = await ask({ fetch: fetcher })
    expect(status).toBe(200)
    expect(headers['cache-control']).toBe('no-store')
    expect(read(answer).source).toBe('github')
    expect(read(answer).readings.factoryMode!.value).toBe(true)
    expect(calls[0]![0]).toBe('https://raw.githubusercontent.com/acme/thing/HEAD/vinaya.config.json')
    expect(calls[0]![1].headers).toBeUndefined()
    expect(calls[0]![1].redirect).toBe('error')
  })

  it('refuses any other method', async () => {
    expect((await ask({ fetch: offline }, 'POST')).status).toBe(405)
  })

  it('uses this computer’s own limits, and says what the team has', async () => {
    put('vinaya.config.local.json', { reviewPolicy: { readyPushTimeoutMinutes: 180, maxTaskMinutes: 60 } })
    const { answer } = await ask({ fetch: answering({ reviewPolicy: { maxTaskMinutes: 600 } }) })
    const { readings, changedHere } = read(answer)
    expect(changedHere).toBe(2)
    expect(readings['reviewPolicy.readyPushTimeoutMinutes']).toEqual({ value: '180', team: '20 minutes' })
    expect(readings['reviewPolicy.maxTaskMinutes']).toEqual({ value: '1', team: '10 hours' })
    expect(readings['vinaya.config.local.json']!.value).toBe('2 changed')
  })

  it('ignores the local file in team mode', async () => {
    put('vinaya.config.local.json', { reviewPolicy: { maxRounds: 99 } })
    const { answer } = await ask({ fetch: answering({}), mode: 'team' })
    expect(read(answer).changedHere).toBe(0)
    expect(read(answer).readings['reviewPolicy.maxRounds']).toEqual({ value: '8' })
    expect(read(answer).readings['where-this-website-runs']!.value).toBe('On a team server')
  })

  it('shows the team’s value for a limit the team locks', async () => {
    put('vinaya.config.local.json', { reviewPolicy: { maxRounds: 5, maxTaskMinutes: 60 } })
    const { answer } = await ask({ fetch: answering({ hardSettings: ['reviewPolicy.maxRounds'] }) })
    expect(read(answer).readings['reviewPolicy.maxRounds']).toEqual({ value: '8', locked: true })
    expect(read(answer).readings['reviewPolicy.maxTaskMinutes']).toEqual({ value: '1', team: '3 hours' })
    expect(read(answer).changedHere).toBe(1)
  })

  it('takes the strict values, as a run does, when the own file has a mistake', async () => {
    put('vinaya.config.local.json', '{ not json')
    const { answer } = await ask({ fetch: answering({ factoryMode: true, reviewPolicy: { maxRounds: 5 } }) })
    const { readings, changedHere, ownFile } = read(answer)
    expect(ownFile).toEqual({ refused: true, strict: true, ignored: 0 })
    expect(readings.factoryMode).toEqual({ value: false, team: 'On' })
    expect(readings['reviewPolicy.maxRounds']).toEqual({ value: '5' })
    expect(changedHere).toBe(1)
  })

  it('shows each choice of this computer beside the team’s', async () => {
    put('vinaya.config.local.json', {
      dispatch: { agent: 'codex', timeoutMs: 7_200_000, reviewerTimeoutMs: 60_000 },
      batch: { maxCapacity: 5 },
      planning: { reviewModel: { claude: 'claude-opus-5-6' }, reviewRoundLimit: 9 },
      report: { commandTimeoutMs: 60_000 },
      council: { maxRuns: 7 }
    })
    const { answer } = await ask({ fetch: answering({ dispatch: { agent: 'claude' }, batch: { maxCapacity: 3 } }) })
    const { readings, changedHere } = read(answer)
    expect(readings['dispatch.agent']).toEqual({ value: true, team: 'Claude' })
    expect(readings['batch.maxCapacity']).toEqual({ value: '5', team: '3 tasks' })
    expect(readings['dispatch.timeoutMs']).toEqual({ value: '2', team: '4 hours' })
    expect(readings['planning.reviewModel']).toEqual({ value: 'Claude Opus 5.6', team: 'The AI’s own choice' })
    expect(readings['council.maxRuns']).toEqual({ value: '7', team: '20 runs' })
    expect(changedHere).toBe(8)
    expect(readings['vinaya.config.local.json']).toEqual({ value: '8 changed' })
  })

  it('shows a stricter value of this computer, and the team’s where the file asks for a looser one', async () => {
    const team = {
      factoryMode: true,
      planning: { autoApprove: true },
      scopeBoundary: 'record',
      agentPackageServers: ['pypi.org', 'rubygems.org'],
      council: { automatic: { agent: 'claude', model: 'claude-sonnet-5-6', merges: 10, perDay: 1, minutes: 30 } }
    }
    put('vinaya.config.local.json', {
      factoryMode: false,
      planning: { autoApprove: false },
      scopeBoundary: 'refuse',
      agentPackageServers: ['pypi.org'],
      council: { automatic: false }
    })
    const stricter = read((await ask({ fetch: answering(team) })).answer)
    expect(stricter.readings.factoryMode).toEqual({ value: false, team: 'On' })
    expect(stricter.readings['planning.autoApprove']).toEqual({ value: false, team: 'On' })
    expect(stricter.readings.scopeBoundary).toEqual({ value: false, team: 'Allow' })
    expect(stricter.readings.agentPackageServers).toEqual({ value: 'pypi.org', team: 'pypi.org, rubygems.org' })
    expect(stricter.readings['council.automatic']).toMatchObject({ value: false, team: 'On' })
    expect(stricter.ownFile).toBeUndefined()

    put('vinaya.config.local.json', { scopeBoundary: 'record', agentLocalPorts: true })
    const looser = read((await ask({ fetch: answering({}) })).answer)
    expect(looser.changedHere).toBe(0)
    expect(looser.readings.scopeBoundary).toEqual({ value: false })
    expect(looser.ownFile).toEqual({ refused: false, strict: false, ignored: 2 })
  })

  const ownFileOf = async (own: unknown, team: unknown = {}) => {
    put('vinaya.config.local.json', own)
    return read((await ask({ fetch: answering(team) })).answer).ownFile
  }

  it('counts a switch the own file asks to turn on', async () => {
    const ignored = { refused: false, strict: false, ignored: 2 }
    expect(await ownFileOf({ factoryMode: true, planning: { autoApprove: true } })).toEqual(ignored)
  })

  it('counts every kind of value the team locks', async () => {
    const own = {
      factoryMode: false,
      batch: { maxCapacity: 5 },
      scopeBoundary: 'refuse',
      reviewPolicy: { maxRounds: 5 },
      planning: { reviewModel: { claude: 'claude-opus-5-6', codex: 'gpt-6.2-sol' } }
    }
    const hardSettings = [
      'factoryMode',
      'batch',
      'scopeBoundary',
      'reviewPolicy.maxRounds',
      'planning.reviewModel.codex'
    ]
    expect(await ownFileOf(own, { hardSettings })).toEqual({ refused: false, strict: false, ignored: 5 })
  })

  it('says that a limit or a choice that is not valid stops work, and still counts the rest', async () => {
    const stops = { batch: { maxCapacity: 0 }, principals: ['octocat'] }
    expect(await ownFileOf(stops)).toEqual({ refused: true, strict: false, ignored: 1 })
    const limit = { reviewPolicy: { maxRounds: 0 }, principals: ['octocat'] }
    expect(await ownFileOf(limit)).toEqual({ refused: true, strict: false, ignored: 1 })
  })

  it('says that the strictest value is used where a switch is not clear', async () => {
    expect(await ownFileOf({ factoryMode: 'no' })).toEqual({ refused: false, strict: true, ignored: 0 })
    expect(await ownFileOf({ planning: 'no' })).toEqual({ refused: false, strict: true, ignored: 0 })
    expect(await ownFileOf({ planning: false })).toBeUndefined()
    expect(await ownFileOf({ scopeBoundary: 'maybe' })).toEqual({ refused: false, strict: true, ignored: 0 })
  })

  it('counts package servers the team does not have as one setting, beside the ones that count', async () => {
    const servers = { agentPackageServers: ['pypi.org', 'example.org', 'example.com'] }
    const team = { agentPackageServers: ['pypi.org'] }
    expect(await ownFileOf(servers, team)).toEqual({ refused: false, strict: false, ignored: 1 })
  })

  it('gives the team’s value for every kind of setting the team locks', async () => {
    put('vinaya.config.local.json', { factoryMode: false, batch: { maxCapacity: 5 }, scopeBoundary: 'refuse' })
    const hardSettings = ['factoryMode', 'batch', 'scopeBoundary']
    const { answer } = await ask({ fetch: answering({ hardSettings, factoryMode: true, scopeBoundary: 'record' }) })
    const { readings, changedHere } = read(answer)
    expect(readings.factoryMode).toEqual({ value: true, locked: true })
    expect(readings['batch.maxCapacity']).toEqual({ value: '1', locked: true })
    expect(readings.scopeBoundary).toEqual({ value: true, locked: true })
    expect(changedHere).toBe(0)
  })

  it('counts what the local file sets that is the team’s alone', async () => {
    put('vinaya.config.local.json', { principals: ['octocat'], reviewPolicy: { maxRounds: 5 } })
    const { answer } = await ask({ fetch: answering({}) })
    expect(read(answer).ownFile).toEqual({ refused: false, strict: false, ignored: 1 })
    expect(read(answer).changedHere).toBe(1)
  })

  it('marks as a developer’s own exactly what the factory lets the local file set', () => {
    const keys = (own: 'any' | 'careful') => OWN_SETTINGS.filter((each) => each.own === own).map((each) => each.key)
    expect(keys('any').sort()).toEqual([...LOCAL_OVERRIDABLE_KEYS, ...LOCAL_CHOICE_KEYS].sort())
    expect(keys('careful').sort()).toEqual([...LOCAL_STOP_KEYS, ...LOCAL_NARROWING_KEYS].sort())
    expect(OWN_FILE).toBe(LOCAL_OVERRIDE_FILENAME)
  })

  it('falls back to the project folder when GitHub cannot give a usable file', async () => {
    put('vinaya.config.json', { factoryMode: true })
    for (const fetcher of [
      offline,
      answering('', 404),
      answering('{ no'),
      answering({ factoryMode: 'yes' }),
      answering(' '.repeat(MAX_FILE_BYTES + 1))
    ]) {
      const { answer } = await ask({ fetch: fetcher })
      expect(read(answer).source).toBe('folder')
      expect(read(answer).readings.factoryMode!.value).toBe(true)
    }
  })

  it('answers the defaults, never this computer’s machine-wide file, when the project has none', async () => {
    const { answer } = await ask({ fetch: offline })
    expect(read(answer).source).toBe('folder')
    expect(read(answer).readings).toEqual(readingsOf(null, LAPTOP).readings)
  })

  it('asks GitHub nothing about a repository of another host', async () => {
    put('vinaya.config.json', { factoryMode: true })
    let asked = 0
    const fetcher: Fetch = async (url, init) => {
      asked += 1
      return answering({})(url, init)
    }
    const { answer } = await ask({ fetch: fetcher, repositories: [{ ...repository(), host: 'gitlab.com' }] })
    expect(asked).toBe(0)
    expect(read(answer).source).toBe('folder')
  })

  it('says so, with no path and no error text, when both fail', async () => {
    put('vinaya.config.json', '{ MARKER_FILE')
    const { body, answer } = await ask({ fetch: offline })
    expect(answer.state).toBe('not-read')
    expect(body).not.toContain('MARKER')
    expect(body).not.toContain(root)
  })

  it('lets no header, environment value or folder of this computer out', async () => {
    const config = {
      runtimeDir: '/Users/MARKER_RUNTIME/run',
      logs: {
        url: 'https://MARKER_USER:MARKER_PASS@log.example.com/MARKER_PATH?key=MARKER_QUERY#MARKER_HASH',
        headers: { authorization: 'Bearer MARKER_HEADER' },
        readHeaders: { authorization: ['Bearer $', '{MARKER_VARIABLE}'].join('') },
        otlp: { url: 'https://log.example.com/otlp', headers: { 'x-key': 'MARKER_OTLP' } }
      },
      securityScan: { command: ['/Users/MARKER_BIN/scan', '--token=MARKER_ARG'] },
      tokens: { collect: '/Users/MARKER_INTERPRETER/node count.js' },
      ci: { setup: 'export KEY=MARKER_CI' }
    }
    const env = { VINAYA_LOG_READ_TOKEN: 'MARKER_ENV', MARKER_VARIABLE: 'MARKER_ENV_TWO' }
    const { body, answer } = await ask({ fetch: answering(config), env })
    expect(body).not.toContain('MARKER')
    expect(body).not.toContain(root)
    const { readings } = read(answer)
    expect(readings['logs.url']!.more).toEqual(['https://log.example.com/…'])
    expect(readings.runtimeDir!.value).toBe('Your own folder')
    expect(readings.securityScan!.value).toBe('Your own command')
    expect(readings['keys-for-the-log-server']!.value).toBe('Present')
  })
})

describe('the keys for the log server', () => {
  it('are present when any header of the log names a variable that is set, and absent otherwise', async () => {
    const reference = ['Bearer $', '{MY_SEND_VARIABLE}'].join('')
    const named: Record<string, string> = { MY_SEND_VARIABLE: 'x' }
    for (const logs of [
      { url: 'https://log.example.com', headers: { authorization: reference } },
      { otlp: { url: 'https://log.example.com/otlp', headers: { authorization: reference } } }
    ]) {
      const keys = async (env: Record<string, string>) =>
        read((await ask({ fetch: answering({ logs }), env })).answer).readings['keys-for-the-log-server']!.value
      expect(await keys(named)).toBe('Present')
      expect(await keys({})).toBe('Not present')
    }
  })
})

describe('the team configuration reader', () => {
  it('shares a read in flight and keeps the answer for a minute', async () => {
    let calls = 0
    let now = 0
    const reader = createTeamConfigReader({
      fetch: async (url, init) => {
        calls += 1
        return answering({})(url, init)
      },
      now: () => now
    })
    await Promise.all([reader(repository()), reader(repository())])
    now = KEEP_MS - 1
    await reader(repository())
    expect(calls).toBe(1)
    now = KEEP_MS
    await reader(repository())
    expect(calls).toBe(2)
  })
})
