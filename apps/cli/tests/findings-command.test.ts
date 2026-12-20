import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type FindingsDeps, runFindings, thresholdsOf } from '../src/commands/findings'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import { type CheckJudged, known, type RunSummary, unknown } from '@harness/kernel/telemetry/statistics/summary'
import { DEFAULT_THRESHOLDS } from '@harness/kernel/telemetry/findings/findings'
import type { StatsPlace } from '@harness/kernel/telemetry/statistics-live'

const root = mkdtempSync(join(tmpdir(), 'findings-command-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let counter = 0

const U = <T = never>(reason = 'not recorded') => unknown<T>(reason)

function run(id: string, extra: Partial<RunSummary> = {}): RunSummary {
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

const judged = (n: number): CheckJudged => ({
  toolCalls: known(10),
  toolRefused: known(n),
  refusalReasons: known({ 'branch protected': n }),
  checkRuns: known(4),
  notPassed: known(0)
})

const refused = (id: string, version = '1') =>
  run(id, { processVersion: known(version), checkJudged: known({ 'no-push': judged(2) }) })

type Harness = {
  deps: FindingsDeps
  base: string
  place: StatsPlace
  out: string[]
  err: string[]
  requests: { url: string; method: string | undefined }[]
}

async function harness(
  summaries: RunSummary[],
  options: { env?: NodeJS.ProcessEnv; server?: boolean; config?: FindingsDeps['config'] } = {}
): Promise<Harness> {
  const base = join(root, `case-${counter++}`)
  const folder = join(base, 'logs')
  mkdirSync(folder, { recursive: true })
  const storeDir = join(base, 'statistics')
  const store = createStatisticsStore(storeDir)
  for (const summary of summaries) await store.put(summary)
  const requests: Harness['requests'] = []
  const place: StatsPlace = {
    folder,
    storeDir,
    ...(options.server === false
      ? {}
      : {
          server: {
            recordsUrl: 'https://log.example/v1/repos/o/r/otlp/records',
            readHeaders: { authorization: `Bearer $${'{READ_TOKEN}'}` }
          }
        })
  }
  const out: string[] = []
  const err: string[] = []
  const deps: FindingsDeps = {
    place: async () => place,
    config: options.config ?? (() => ({ minRuns: 2, count: 2 })),
    env: options.env ?? { READ_TOKEN: 'secret-token' },
    fetch: async (input, init) => {
      requests.push({ url: input, method: init?.method })
      throw new Error('connect ECONNREFUSED')
    },
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text)
  }
  return { deps, base, place, out, err, requests }
}

describe('vinaya findings', () => {
  test('prints each finding with its denominator, the runs behind it and the coverage', async () => {
    const h = await harness([refused('a'), refused('b'), run('c')])
    expect(await runFindings([], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text).toContain('Every finding is observed, not a diagnosis.')
    expect(text).toContain('check-refusal')
    expect(text).toContain('denominator: 20')
    expect(text).toContain('rate: 20.0%')
    expect(text).toContain('threshold: ')
    expect(text).toContain('runs: ')
    expect(text).toContain('Coverage')
    expect(text).toContain('time range: 2026-12-03T00:00:00.000Z')
    expect(text).not.toContain('secret-token')
  })

  test('--json prints the same findings, thresholds and coverage as one document', async () => {
    const h = await harness([refused('a'), refused('b'), run('c')])
    expect(await runFindings(['--json'], h.deps)).toBe(0)
    const parsed = JSON.parse(h.out.join('')) as {
      status: string
      findings: { kind: string; denominator: { known: boolean }; runIds: string[] }[]
      thresholds: { minRuns: number; refusals: number; taskMinutes: number }
      coverage: { sources: { source: string; state: string }[]; runsKept: number }
    }
    expect(parsed.status).toBe('findings')
    expect(parsed.findings[0]?.kind).toBe('check-refusal')
    expect(parsed.findings[0]?.denominator.known).toBe(true)
    expect(parsed.findings[0]?.runIds.length).toBe(2)
    expect(parsed.thresholds).toMatchObject({ minRuns: 2, refusals: 2, taskMinutes: 120 })
    expect(parsed.coverage.runsKept).toBe(3)
    expect(parsed.coverage.sources.map((s) => s.state)).toEqual(['read', 'not-read'])
  })

  test('--process-version keeps the runs of one version', async () => {
    const h = await harness([refused('a'), refused('b'), refused('c', '2'), run('d', { processVersion: known('2') })])
    expect(await runFindings(['--json', '--process-version', '2'], h.deps)).toBe(0)
    const parsed = JSON.parse(h.out.join('')) as { coverage: { runsRead: number; runsKept: number } }
    expect(parsed.coverage.runsRead).toBe(4)
    expect(parsed.coverage.runsKept).toBe(2)
  })

  test('--since and --until bound the run starts, and a date alone means the whole day', async () => {
    const h = await harness([refused('a'), refused('b'), run('c')])
    expect(await runFindings(['--json', '--since', '2026-12-03', '--until', '2026-12-03'], h.deps)).toBe(0)
    expect((JSON.parse(h.out.join('')) as { coverage: { runsKept: number } }).coverage.runsKept).toBe(3)
    const later = await harness([refused('a')])
    expect(await runFindings(['--json', '--since', '2026-12-04'], later.deps)).toBe(0)
    expect((JSON.parse(later.out.join('')) as { coverage: { runsKept: number } }).coverage.runsKept).toBe(0)
  })

  test('a source that could not be read is named in the coverage with why', async () => {
    const h = await harness([refused('a'), refused('b')])
    expect(await runFindings([], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text).toContain('source: log server https://log.example/v1/repos/o/r/otlp/records — not read: ')
    expect(text).toContain('source: local copy ')
    const noHeaders = await harness([refused('a')], {})
    noHeaders.place.server = { recordsUrl: 'https://log.example/x/otlp/records', readHeaders: undefined }
    expect(await runFindings([], noHeaders.deps)).toBe(0)
    expect(noHeaders.out.join('')).toContain('not read: logs.readHeaders is not set')
  })

  test('too few runs prints not enough data, still with coverage', async () => {
    const h = await harness([refused('a')])
    expect(await runFindings([], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('Not enough data: 1 runs kept, at least 2 needed.')
    expect(h.out.join('')).toContain('Coverage')
  })

  test('reads only: no write outside the statistics store, and the server is only read', async () => {
    const h = await harness([refused('a'), refused('b')])
    expect(await runFindings([], h.deps)).toBe(0)
    expect(readdirSync(h.base).sort()).toEqual(['logs', 'statistics'])
    expect(readdirSync(h.place.folder)).toEqual([])
    expect(h.requests.length).toBeGreaterThan(0)
    for (const request of h.requests) expect(request.method === undefined || request.method === 'GET').toBe(true)
  })

  test('an unset credential variable names the variable and sends no request', async () => {
    const h = await harness([refused('a'), refused('b')], { env: {} })
    expect(await runFindings([], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('not read: the variable READ_TOKEN that holds the read credential is not set')
    expect(h.requests).toEqual([])
  })

  test('the command source reaches neither the forge sync nor a Log writer', async () => {
    const source = await Bun.file(join(import.meta.dir, '..', 'src', 'commands', 'findings.ts')).text()
    expect(source).not.toMatch(/syncForge|log-sdk\/forge|log-sdk\/writer|log-sdk\/sender|liveSweep/)
  })

  test('an unknown flag and a missing or bad value exit 1 with the usage', async () => {
    for (const args of [['--nope'], ['--project'], ['--since', 'yesterday']]) {
      const h = await harness([])
      expect(await runFindings(args, h.deps)).toBe(1)
      expect(h.err.join('')).toContain('usage: vinaya findings')
      expect(h.out).toEqual([])
    }
  })
})

describe('the findings thresholds', () => {
  test('an absent key keeps the defaults and count sets every count threshold', () => {
    expect(thresholdsOf(undefined)).toEqual(DEFAULT_THRESHOLDS)
    const set = thresholdsOf({ minRuns: 1, count: 7, rounds: 9, minutes: 30 })
    expect(set).toMatchObject({
      minRuns: 1,
      refusals: 7,
      pauses: 7,
      rulings: 7,
      notPassed: 7,
      categoryFindings: 7,
      taskRounds: 9,
      taskMinutes: 30,
      rulingTasks: DEFAULT_THRESHOLDS.rulingTasks
    })
  })
})
