import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import { DEFAULT_THRESHOLDS } from './findings/findings'
import { FindingsReadError, type FindingsLiveOptions, readFindings, thresholdsOf, withoutValues } from './findings-live'
import type { StatsPlace } from './statistics-live'
import { createStatisticsStore } from './statistics/store'
import { type CheckJudged, known, type RunSummary, unknown } from './statistics/summary'

const root = mkdtempSync(join(tmpdir(), 'findings-live-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let counter = 0

const SECRET = 'secret-token-value'

function run(id: string, extra: Partial<RunSummary> = {}): RunSummary {
  const U = <T = never>() => unknown<T>('not recorded')
  return {
    runId: known(id),
    traceId: traceIdFor(id),
    workRef: known(`task-${id}`),
    startedAt: known('2026-12-03T00:00:00.000Z'),
    endedAt: known('2026-12-03T01:00:00.000Z'),
    finished: true,
    outcome: known('ok'),
    stopRule: known('approved'),
    rounds: known(2),
    totalMs: known(600000),
    timeToGreenMs: known(500000),
    pauses: 0,
    waitedMs: known(0),
    seats: [],
    agentClockMs: U(),
    roundSummaries: [],
    checks: U(),
    failedNames: U(),
    notPassed: [],
    checkTimeMs: U(),
    phaseTimeMs: U(),
    processName: U(),
    processVersion: known('1'),
    flowVersion: U(),
    processDigest: U(),
    pullRequestNumber: U(),
    pullRequestState: U(),
    reverts: 0,
    incidents: 0,
    ...extra
  }
}

const judged: CheckJudged = {
  toolCalls: known(10),
  toolRefused: known(2),
  refusalReasons: known({ 'branch protected': 2 }),
  checkRuns: known(4),
  notPassed: known(0)
}

async function setup(options: {
  server?: StatsPlace['server']
  env?: NodeJS.ProcessEnv
  fetch?: FindingsLiveOptions['fetch']
}): Promise<{ options: FindingsLiveOptions; place: StatsPlace }> {
  const base = join(root, `case-${counter++}`)
  const folder = join(base, 'logs')
  mkdirSync(folder, { recursive: true })
  const storeDir = join(base, 'statistics')
  const store = createStatisticsStore(storeDir)
  for (const id of ['a', 'b', 'c'])
    await store.put(run(id, id === 'c' ? {} : { checkJudged: known({ 'no-push': judged }) }))
  const place: StatsPlace = { folder, storeDir, ...(options.server ? { server: options.server } : {}) }
  return {
    place,
    options: {
      place: async () => place,
      config: () => ({ minRuns: 2, count: 2 }),
      env: options.env ?? {},
      fetch:
        options.fetch ??
        (async () => {
          throw new Error('connect ECONNREFUSED')
        }),
      filter: {}
    }
  }
}

const SERVER = { recordsUrl: 'https://log.example/v1/repos/o/r/otlp/records' }
const withHeaders = { ...SERVER, readHeaders: { authorization: `Bearer $${'{READ_TOKEN}'}` } }

describe('readFindings', () => {
  test('returns the findings, thresholds, coverage and the summaries it judged for a local store', async () => {
    const { options, place } = await setup({})
    const live = await readFindings(options)
    expect(live.result.status).toBe('findings')
    expect(live.thresholds.minRuns).toBe(2)
    expect(live.summaries.length).toBe(3)
    expect(live.coverage.runsRead).toBe(3)
    expect(live.coverage.sources).toEqual([{ source: `local copy ${place.folder}`, state: 'read' }])
    expect(live.server).toBeUndefined()
  })

  test('returns the server access when the headers and their variables are set', async () => {
    const { options } = await setup({ server: withHeaders, env: { READ_TOKEN: SECRET } })
    const live = await readFindings(options)
    expect(live.server?.recordsUrl).toBe(SERVER.recordsUrl)
    expect(live.server?.headers).toEqual({ authorization: `Bearer ${SECRET}` })
    expect(live.server?.credentialVariables).toEqual(['READ_TOKEN'])
  })

  test('names a server that is not read because the headers are not set', async () => {
    const { options } = await setup({ server: { ...SERVER, readHeaders: undefined } })
    const live = await readFindings(options)
    expect(live.server).toBeUndefined()
    expect(live.coverage.sources[1]).toMatchObject({ state: 'not-read', why: 'logs.readHeaders is not set' })
  })

  test('names a server that is not read because a variable is not set, never a value', async () => {
    const { options } = await setup({ server: withHeaders, env: {} })
    const live = await readFindings(options)
    expect(live.server).toBeUndefined()
    expect(live.coverage.sources[1]?.why).toBe('the variable READ_TOKEN that holds the read credential is not set')
  })

  test('names a failed read apart from the other two, and the credential value is in no text', async () => {
    const { options } = await setup({
      server: withHeaders,
      env: { READ_TOKEN: SECRET },
      fetch: async () => {
        throw new Error(`connect ECONNREFUSED with Bearer ${SECRET}`)
      }
    })
    const live = await readFindings(options)
    const why = live.coverage.sources[1]?.why ?? ''
    expect(live.coverage.sources[1]?.state).toBe('not-read')
    expect(why).not.toBe('logs.readHeaders is not set')
    expect(why).not.toContain('is not set')
    expect(JSON.stringify({ ...live, server: undefined })).not.toContain(SECRET)
  })

  test('throws a place error when the folders cannot be resolved', async () => {
    const { options } = await setup({})
    const failing = { ...options, place: async () => Promise.reject(new Error('no repo')) }
    const error = await readFindings(failing).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(FindingsReadError)
    expect((error as FindingsReadError).stage).toBe('place')
    expect((error as FindingsReadError).detail).toBe('no repo')
  })
})

describe('withoutValues', () => {
  test('replaces a credential variable value with its name and leaves other text', () => {
    const env = { READ_TOKEN: SECRET, OTHER: '' }
    const text = withoutValues(`refused Bearer ${SECRET} twice: ${SECRET}`, ['READ_TOKEN', 'OTHER'], env)
    expect(text).toBe('refused Bearer $READ_TOKEN twice: $READ_TOKEN')
    expect(text).not.toContain(SECRET)
    expect(withoutValues('plain text', ['MISSING'], env)).toBe('plain text')
  })
})

describe('thresholdsOf', () => {
  test('is the defaults with no configuration and the configured values over them', () => {
    expect(thresholdsOf(undefined)).toEqual(DEFAULT_THRESHOLDS)
    expect(thresholdsOf({ count: 7, rounds: 9 })).toMatchObject({ refusals: 7, pauses: 7, taskRounds: 9 })
  })
})

describe('readFindings: refused starts', () => {
  test('a kept record of a refused start is listed', async () => {
    const { options, place } = await setup({})
    await createStatisticsStore(place.storeDir).putStart({
      eventId: 'start-1',
      at: '2026-01-02T00:00:00.000Z',
      action: 'task_start',
      target: 'issue:41',
      result: 'refused',
      kind: 'task_held'
    })
    const live = await readFindings(options)
    expect(live.result.findings.map((finding) => finding.key)).toContain('refused-start:task_held')
  })
})
