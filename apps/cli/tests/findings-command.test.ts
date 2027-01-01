import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type FindingsDeps, runFindings, thresholdsOf } from '../src/commands/findings'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import { type CheckJudged, known, type RunSummary, unknown } from '@harness/kernel/telemetry/statistics/summary'
import { DEFAULT_THRESHOLDS, type Finding, type FindingsCoverage } from '@harness/kernel/telemetry/findings/findings'
import { newestProposals } from '@harness/workflow/integration/council-command'
import { decideProposal, storeProposal } from '@harness/workflow/tools/council/store'
import type { StatsPlace } from '@harness/kernel/telemetry/statistics-live'
import { type JudgeDeps, runFindingsJudge } from '@harness/workflow/integration/findings-judge-command'
import { judgementsOf } from '@harness/kernel/telemetry/findings/judgements'
import { askedQuestion, notAskedQuestion } from '@harness/kernel/telemetry/findings/advice.fixture'
import { collectSummaries } from '@harness/kernel/telemetry/statistics/collect'
import { createRunRecorder } from '@harness/kernel/log/run-recorder'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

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
    newestProposals,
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
    expect(await runFindings(['--all'], h.deps)).toBe(0)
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

  /** Twelve checks not passing in both runs, and both tasks over the round threshold. */
  const twelve = () =>
    ['a', 'b'].map((id) =>
      run(id, {
        rounds: known(9),
        checkJudged: known(
          Object.fromEntries(
            Array.from({ length: 12 }, (_, i) => [
              `check-${String(i).padStart(2, '0')}`,
              { ...judged(0), notPassed: known(1) }
            ])
          )
        )
      })
    )

  test('the short list prints no finding without a measured loss and counts each for the full list', async () => {
    const h = await harness(twelve())
    expect(await runFindings([], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text).toContain('No lost time found.')
    expect(text).toContain('14 more findings. --all prints every one.')
    expect(text).not.toContain('[check-not-passing:')
    expect(text).not.toContain('minutes lost unknown')
  })

  test('--all prints every finding in full, slow tasks and run ids included', async () => {
    const h = await harness(twelve())
    expect(await runFindings(['--all'], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text.match(/^check-not-passing {2}/gm)).toHaveLength(12)
    expect(text.match(/^task-over-threshold {2}/gm)).toHaveLength(2)
    expect(text.match(/^ {2}runs: a, b$/gm)).toHaveLength(12)
    expect(text).toContain('quiet is not fixed')
    expect(text).not.toContain('more findings')
  })

  test('--json holds every finding with and without --all', async () => {
    const documents: string[] = []
    for (const args of [['--json'], ['--json', '--all']]) {
      const h = await harness(twelve(), { server: false })
      expect(await runFindings(args, h.deps)).toBe(0)
      const parsed = JSON.parse(h.out.join('')) as { findings: Finding[] }
      expect(parsed.findings).toHaveLength(14)
      documents.push(JSON.stringify(parsed.findings))
    }
    expect(documents[0]).toBe(documents[1] as string)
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
    expect(h.out.join('')).toContain('Not enough data: 1 runs kept, at least 2 needed for recurring counts.')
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

describe('the findings about the Advisor', () => {
  test('the list, --all and --json show a finding of each new kind, with no cause named', async () => {
    const advised = (id: string) =>
      run(id, {
        advice: [
          askedQuestion('ruling', 'wrong'),
          askedQuestion('ruling', 'holds', 'dismissed'),
          notAskedQuestion('host_paused'),
          askedQuestion('no_answer')
        ]
      })
    const keys = [
      'advice-held-back:wrong',
      'advice-not-followed:dismissed',
      'advice-not-asked:host_paused',
      'advice-no-answer:advisor'
    ]
    const h = await harness(['a', 'b', 'c'].map(advised), { server: false, config: () => ({ minRuns: 2 }) })
    const runtimeDir = join(h.base, 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    h.deps.runtimeDir = async () => runtimeDir
    const listed = async (args: string[]) => {
      h.out.length = 0
      expect(await runFindings(args, h.deps)).toBe(0)
      return h.out.join('')
    }
    // The short list names only measured losses and counts the other findings, these four among them.
    expect(await listed([])).toContain('4 more findings. --all prints every one.')

    const all = await listed(['--all'])
    for (const key of keys) expect(all).toContain(`${key.split(':')[0]}  ${key}\n`)
    expect(all.match(/Never looked/g)).toHaveLength(4)

    const json = JSON.parse(await listed(['--json'])) as { findings: (Finding & { cause: { state: string } })[] }
    expect(json.findings.map((f) => [f.key, f.cause.state, f.causes])).toEqual(
      keys.map((key) => [key, 'never looked', undefined])
    )
  })
})

describe('the newest council decision beside a finding', () => {
  const stored = (runtimeDir: string, finding: Finding, at: string) =>
    storeProposal(
      runtimeDir,
      {
        finding,
        coverage: {} as FindingsCoverage,
        runs: { behind: 1, read: [], unreadable: [] },
        established: false,
        cause: null,
        kind: null,
        change: null,
        expectedEffect: null,
        missingEvidence: 'more',
        against: [],
        citations: [],
        agent: 'codex',
        model: null,
        commit: 'c',
        date: at
      },
      new Date(at)
    )

  async function shown(h: Harness, runtimeDir: string) {
    h.deps.runtimeDir = async () => runtimeDir
    expect(await runFindings(['--json'], h.deps)).toBe(0)
    const parsed = JSON.parse(h.out.join('')) as {
      findings: (Finding & { newestProposal?: { id: string; decision: string } })[]
    }
    return parsed.findings
  }

  test('a finding with two proposals shows the newest one, in text and in JSON, and a dismissed one is still listed', async () => {
    const h = await harness([refused('a'), refused('b'), run('c')])
    const [finding] = (await shown(h, join(h.base, 'runtime'))) as Finding[]
    const runtimeDir = join(h.base, 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    const older = stored(runtimeDir, finding as Finding, '2026-12-01T00:00:00.000Z')
    const newer = stored(runtimeDir, finding as Finding, '2026-12-02T00:00:00.000Z')
    decideProposal(runtimeDir, older.id, { decision: 'accepted', name: 'Ada', reason: 'ok', date: 'd' })
    decideProposal(runtimeDir, newer.id, { decision: 'dismissed', name: 'Ada', reason: 'no', date: 'd' })

    const again = await harness([refused('a'), refused('b'), run('c')])
    const withJson = await shown(again, runtimeDir)
    expect(withJson).toHaveLength(1)
    expect(withJson[0]?.newestProposal).toEqual({ id: newer.id, decision: 'dismissed' })

    const text = await harness([refused('a'), refused('b'), run('c')])
    text.deps.runtimeDir = async () => runtimeDir
    expect(await runFindings(['--all'], text.deps)).toBe(0)
    expect(text.out.join('')).toContain(`council: ${newer.id} dismissed`)
    expect(text.out.join('')).toContain('check-refusal')
  })

  test('a finding with no proposal prints as before, with no council line and no extra field', async () => {
    const plain = await harness([refused('a'), refused('b'), run('c')])
    const emptyRuntime = join(plain.base, 'runtime')
    const findings = await shown(plain, emptyRuntime)
    expect(findings[0]).toBeDefined()
    expect('newestProposal' in (findings[0] as object)).toBe(false)
    const text = await harness([refused('a'), refused('b'), run('c')])
    text.deps.runtimeDir = async () => emptyRuntime
    expect(await runFindings([], text.deps)).toBe(0)
    expect(text.out.join('')).not.toContain('council:')
  })

  test('a proposal of another finding is not shown beside this one', async () => {
    const h = await harness([refused('a'), refused('b'), run('c')])
    const runtimeDir = join(h.base, 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    stored(runtimeDir, { kind: 'check-refusal', key: 'other' } as Finding, '2026-12-01T00:00:00.000Z')
    const findings = await shown(h, runtimeDir)
    expect(findings[0]?.newestProposal).toBeUndefined()
  })
})

describe('the status of each finding', () => {
  const KEY = 'stop-time:status'
  const stopped = (id: string) =>
    run(id, {
      pauses: 1,
      pauseEntries: known([
        {
          why: 'infrastructure',
          cause: 'status',
          verifiedCause: null,
          startedAt: known('2026-12-03T00:00:00.000Z'),
          end: known({ at: '2026-12-03T00:30:00.000Z', by: 'person' })
        }
      ])
    })

  type Shown = Finding & {
    status: string
    cause: { state: string; line: string }
    newestProposal?: Record<string, unknown>
  }

  /** The status the short list, `--all` and `--json` show for the lost-time finding. */
  async function statuses(runtimeDir: string, options: { serverRead?: boolean } = {}) {
    const read = async (args: string[]) => {
      const h = await harness([stopped('a'), stopped('b')], options.serverRead ? {} : { server: false })
      if (options.serverRead) h.deps.fetch = async () => Response.json({ records: [], nextCursor: null })
      h.deps.runtimeDir = async () => runtimeDir
      expect(await runFindings(args, h.deps)).toBe(0)
      const text = h.out.join('')
      if (options.serverRead) expect(text).not.toContain('not-read')
      return text
    }
    const short = (await read([])).split('\n').find((line) => line.includes(`[${KEY}]`)) ?? ''
    const full = (await read(['--all'])).split('\n\n').find((block) => block.startsWith(`stop-time  ${KEY}`)) ?? ''
    const json = (JSON.parse(await read(['--json'])) as { findings: Shown[] }).findings
    const found = json.find((finding) => finding.key === KEY) as Shown
    return {
      short: /· status: ([^·]*?)(?: ·|$)/.exec(short)?.[1],
      all: /^ {2}status: (.*)$/m.exec(full)?.[1],
      json: found.status,
      found,
      every: json.map((finding) => finding.status)
    }
  }

  const propose = (runtimeDir: string, established: boolean, at: string, cause: string | null = null) =>
    storeProposal(
      runtimeDir,
      {
        finding: { kind: 'stop-time', key: KEY } as Finding,
        coverage: {} as FindingsCoverage,
        runs: { behind: 1, read: [], unreadable: [] },
        established,
        cause,
        kind: null,
        change: null,
        expectedEffect: null,
        missingEvidence: null,
        against: [],
        citations: [],
        agent: 'codex',
        model: null,
        commit: 'c',
        date: at
      },
      new Date(at)
    )

  const folder = () => {
    const dir = join(root, `status-${counter++}`)
    mkdirSync(dir, { recursive: true })
    return dir
  }
  const same = (word: string) => ({ short: word, all: word, json: word })

  test('a finding with no proposal, then none found, waiting and decided', async () => {
    const dir = folder()
    expect(await statuses(dir)).toMatchObject(same('new'))
    propose(dir, false, '2026-12-01T00:00:00.000Z')
    expect(await statuses(dir)).toMatchObject(same('cause not found'))
    const waiting = propose(dir, true, '2026-12-02T00:00:00.000Z')
    const open = await statuses(dir)
    expect(open).toMatchObject(same('proposal waiting'))
    expect(open.found.newestProposal).toEqual({ id: waiting.id, decision: 'open' })
    decideProposal(dir, waiting.id, { decision: 'accepted', name: 'Ada', reason: 'ok', date: 'd' })
    expect(await statuses(dir)).toMatchObject(same('accepted'))
    decideProposal(dir, waiting.id, { decision: 'dismissed', name: 'Ada', reason: 'no', date: 'd' })
    expect(await statuses(dir)).toMatchObject(same('dismissed'))
  })

  test('with a Log server read, a finding with no proposal is new all the same', async () => {
    const dir = folder()
    expect(await statuses(dir, { serverRead: true })).toMatchObject(same('new'))
    propose(dir, true, '2026-12-01T00:00:00.000Z')
    expect(await statuses(dir, { serverRead: true })).toMatchObject(same('proposal waiting'))
  })

  /** The cause the short list and `--all` print under the finding, and the one `--json` carries. */
  async function causes(runtimeDir: string) {
    const read = async (args: string[]) => {
      const h = await harness([stopped('a'), stopped('b')], { server: false })
      h.deps.runtimeDir = async () => runtimeDir
      expect(await runFindings(args, h.deps)).toBe(0)
      return h.out.join('')
    }
    const short = (await read([])).split('\n')
    const full = (await read(['--all'])).split('\n')
    const json = (JSON.parse(await read(['--json'])) as { findings: Shown[] }).findings
    return {
      short: short[short.findIndex((line) => line.includes(`[${KEY}]`)) + 1],
      all: full[full.indexOf(`stop-time  ${KEY}`) + 1],
      json: json.find((finding) => finding.key === KEY)?.cause
    }
  }
  const shownCause = (state: string, line: string) => ({
    short: `  ${line}`,
    all: `  ${line}`,
    json: { state, line }
  })

  test('a proposal held only in the statistics store gives its finding the status, the cause and the proposal', async () => {
    const h = await harness([stopped('a'), stopped('b')], { server: false })
    const dir = folder()
    // Made elsewhere: its file is in another runtime folder, and only its record reaches this store.
    const elsewhere = propose(folder(), true, '2026-12-01T00:00:00.000Z', 'a cause from elsewhere')
    const { decisions: _decisions, ...content } = elsewhere
    await createStatisticsStore(h.place.storeDir).putFindingRecord({
      record: 'proposal',
      eventId: 'w:1',
      at: '2026-12-01T00:00:00.000Z',
      proposalId: elsewhere.id,
      finding: { kind: 'stop-time', key: KEY },
      proposal: content
    })
    h.deps.runtimeDir = async () => dir
    expect(await runFindings(['--json'], h.deps)).toBe(0)
    const found = (JSON.parse(h.out.join('')) as { findings: Shown[] }).findings.find((f) => f.key === KEY) as Shown
    expect(found.status).toBe('proposal waiting')
    expect(found.cause).toEqual({ state: 'found', line: 'a cause from elsewhere' })
    expect(found.newestProposal).toEqual({ id: elsewhere.id, decision: 'open' })
  })

  test('the cause of the newest proposal is printed under each finding and carried in the JSON', async () => {
    const dir = folder()
    expect(await causes(dir)).toEqual(shownCause('never looked', 'Never looked'))
    propose(dir, false, '2026-12-01T00:00:00.000Z')
    expect(await causes(dir)).toEqual(shownCause('not found', 'Cause not found'))
    const found = propose(dir, true, '2026-12-02T00:00:00.000Z', 'the cache\nis cold')
    const shown = await causes(dir)
    expect(shown.short).toBe('  the cache\\u{a}is cold')
    expect(shown.all).toBe('  the cache\\u{a}is cold')
    expect(shown.json).toEqual({ state: 'found', line: 'the cache\nis cold' })
    writeFileSync(join(dir, 'council', `${found.id}.json`), 'not json')
    expect(await causes(dir)).toEqual(shownCause('not found', 'Cause not found'))
  })

  test('a proposals folder that cannot be listed makes every cause unknown, never never looked', async () => {
    const dir = folder()
    writeFileSync(join(dir, 'council'), 'a file')
    const line = 'Cause not known: the stored proposals could not be read'
    expect(await causes(dir)).toEqual(shownCause('unknown', line))
  })

  test('a proposals folder that cannot be listed makes every status unknown', async () => {
    const dir = folder()
    writeFileSync(join(dir, 'council'), 'a file')
    for (const serverRead of [false, true]) {
      const shown = await statuses(dir, { serverRead })
      expect(shown).toMatchObject(same('unknown'))
      expect(new Set(shown.every)).toEqual(new Set(['unknown']))
      expect(shown.found.newestProposal).toBeUndefined()
    }
  })
})

describe('short list', () => {
  const start = Date.UTC(2026, 11, 3)
  const iso = (minutes: number) => new Date(start + minutes * 60_000).toISOString()
  const date = (minutes: number) => known(iso(minutes))
  const stop = (id: string, minutes: number | null, extra: Partial<RunSummary> = {}) =>
    run(id, {
      pauses: 1,
      pauseEntries: known([
        {
          why: 'infrastructure',
          cause: id,
          verifiedCause: null,
          startedAt: date(0),
          end: minutes === null ? U() : known({ at: iso(minutes), by: 'person' })
        }
      ]),
      ...extra
    })
  const history = [
    stop('behind', 15, { startedAt: date(-8 * 1440) }),
    stop('new', 22),
    run('unknown', { startedAt: U() })
  ]
  const output = async (args: string[], runs: RunSummary[]) => {
    const h = await harness(runs, { server: false, config: () => ({ minRuns: 1 }) })
    expect(await runFindings(args, h.deps)).toBe(0)
    return h.out.join('')
  }

  test('damage appears before the period and losses', async () => {
    const text = await output([], [stop('evidence', 35), run('damage', { incidents: 1 })])
    expect(text.startsWith('Damage after merge\n')).toBe(true)
    expect(text.indexOf('severe-run:damage')).toBeLessThan(text.indexOf('stop-time:evidence'))
    expect(text).not.toContain('minutes lost unknown')
  })

  test('state explicitly when there was no damage', async () => {
    expect(await output([], [run('plain')])).toMatch(/^Damage after merge: none recorded\./)
  })

  test('shows the five greatest of six losses with the key, minutes, count, tasks and last day', async () => {
    const text = await output(
      [],
      Array.from({ length: 6 }, (_, i) => stop(`cause-${i}`, 10 + i))
    )
    const keys = [...(text.match(/\[stop-time:cause-\d\]/g) ?? [])]
    expect(keys).toEqual([5, 4, 3, 2, 1].map((i) => `[stop-time:cause-${i}]`))
    expect(text).toContain('15 minutes lost · 1 time · 1 task · last seen 2026-12-03')
    expect(text).toContain('1 more finding.')
  })

  test('security and immediate refusals get one line each with task counts', async () => {
    const fixed = run('fixed', {
      securityVerdicts: [
        { at: date(1), approved: false, blocking: 2 },
        { at: date(2), approved: true, blocking: 0 }
      ]
    })
    const held = run('held', { securityVerdicts: [{ at: date(3), approved: false, blocking: 1 }] })
    const text = await output([], [fixed, held, refused('a'), refused('b')])
    expect(text.match(/^Security review.*$/gm)).toEqual([
      'Security review stopped 2 tasks. The last security verdict approved in 1 of them.'
    ])
    expect(text.match(/^Immediate agent refusals.*$/gm)).toEqual(['Immediate agent refusals: 4 in 2 tasks.'])
  })

  test('a recorded cause with control characters stays on its one line, shown visibly', async () => {
    const forged = stop('a\nDamage after merge: none recorded.\u001b[2J', 30)
    for (const args of [[], ['--all']]) {
      const text = await output(args, [forged])
      expect(text).toContain('a\\u{a}Damage after merge: none recorded.\\u{1b}[2J')
      expect(text).not.toContain('\u001b')
    }
  })

  test('missing endpoints are counted and named', async () => {
    expect(await output([], [stop('held', null)])).toContain('minutes lost unknown for 1 of 1 occurrence')
  })

  test('seven days end with the newest kept run and exclude unknown start times', async () => {
    const newerOtherHost = run('newer', { hostId: known('elsewhere'), startedAt: date(20 * 1440) })
    const text = await output(
      ['--host', 'here'],
      [...history.map((summary) => ({ ...summary, hostId: known('here') })), newerOtherHost]
    )
    expect(text).toContain(
      'seven days ending at the newest run start (2026-11-26T00:00:00.000Z to 2026-12-03T00:00:00.000Z)'
    )
    expect(text).toContain('Unknown start time excluded 1 run')
    expect(text).not.toContain('stop-time:behind')
    expect(text).toContain('stop-time:new')
  })

  test('--since brings in the older finding', async () => {
    const text = await output(['--since', '2026-11-24'], history)
    expect(text).toContain('requested dates (2026-11-24T00:00:00.000Z to no end bound)')
    expect(text).toContain('stop-time:behind')
  })

  test('--all displays every finding in full over all runs', async () => {
    const text = await output(['--all'], history)
    expect(text).toContain('Period: all runs.')
    expect(text).toContain('stop-time:behind')
    expect(text).toContain('runs: behind')
  })

  test('JSON captures the same period, every finding and exact minutes', async () => {
    const runs = Array.from({ length: 6 }, (_, i) => stop(`loss-${i}`, 10.25 + i))
    const result = JSON.parse(await output(['--json'], [...history, ...runs])) as {
      period: { mode: string; from: string; to: string; unknownStartExcluded: number }
      findings: Finding[]
    }
    expect(result.period).toEqual({
      mode: 'latest-seven-days',
      from: '2026-11-26T00:00:00.000Z',
      to: '2026-12-03T00:00:00.000Z',
      unknownStartExcluded: 1
    })
    expect(result.findings.map(({ key }) => key)).not.toContain('stop-time:behind')
    expect(result.findings.filter(({ kind }) => kind === 'stop-time')).toHaveLength(7)
    expect(result.findings.find(({ key }) => key === 'stop-time:loss-0')?.cost.minutes).toEqual(known(10.25))
  })
})

describe('a person judges, plans, dismisses and reopens a finding', () => {
  const KEY = 'check-refusal:no-push:branch protected'
  const FINDING = { kind: 'check-refusal', key: KEY }
  const OBSERVED = () => [refused('a'), refused('b'), run('c')]

  async function judging(summaries: RunSummary[] = OBSERVED()) {
    const h = await harness(summaries, { server: false })
    const runtimeDir = join(h.base, 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    const logged: Parameters<JudgeDeps['log']>[0][] = []
    let tick = 0
    const deps: JudgeDeps = {
      place: h.deps.place,
      config: h.deps.config,
      env: h.deps.env,
      fetch: h.deps.fetch,
      runtimeDir: async () => runtimeDir,
      // Recording off: the Log gives no event id.
      log: (record) => {
        logged.push(record)
        return undefined
      },
      gitUserName: () => 'Ada',
      now: () => new Date(Date.UTC(2026, 11, 10, 0, 0, tick++)),
      stdout: h.deps.stdout,
      stderr: h.deps.stderr
    }
    const read = async () => judgementsOf(await createStatisticsStore(h.place.storeDir).findingRecords(), FINDING)
    return { ...h, judge: deps, runtimeDir, logged, read }
  }

  const proposalFor = (runtimeDir: string, finding: { kind: string; key: string }) =>
    storeProposal(
      runtimeDir,
      {
        finding: finding as Finding,
        coverage: {} as FindingsCoverage,
        runs: { behind: 1, read: [], unreadable: [] },
        established: false,
        cause: null,
        kind: null,
        change: null,
        expectedEffect: null,
        missingEvidence: 'more',
        against: [],
        citations: [],
        agent: 'codex',
        model: null,
        commit: 'c',
        date: '2026-12-02T00:00:00.000Z'
      },
      new Date('2026-12-02T00:00:00.000Z')
    )

  test('with recording off a judgement is read back at once from the local store', async () => {
    const h = await judging()
    expect(await runFindingsJudge('judge', [KEY, '--noise', '--reason', 'flaky'], h.judge)).toBe(0)
    expect((await h.read()).valid).toMatchObject({ value: 'noise', name: 'Ada', reason: 'flaky', unlogged: true })
    expect(await runFindingsJudge('judge', [KEY, '--real', '--reason', 'seen again'], h.judge)).toBe(0)
    expect((await h.read()).valid?.value).toBe('real')
    expect(h.logged[0]).toEqual({ ...FINDING, judged: 'valid', value: 'noise', name: 'Ada', reason: 'flaky' })
    expect(h.out.join('')).toContain('kept on this machine only')
    expect(h.out.join('')).toContain(`Finding ${KEY}: real by Ada.`)
  })

  test('plan links several tasks, dismiss dismisses and reopen ends the earlier links', async () => {
    const h = await judging()
    const proposal = proposalFor(h.runtimeDir, FINDING)
    expect(await runFindingsJudge('plan', [KEY, '--task', '41'], h.judge)).toBe(0)
    expect(await runFindingsJudge('plan', [KEY, '--task', '42', '--proposal', proposal.id], h.judge)).toBe(0)
    expect((await h.read()).links).toEqual([
      { issue: 41, proposalId: null },
      { issue: 42, proposalId: proposal.id }
    ])
    expect(h.logged[1]).toMatchObject({ judged: 'state', value: 'planned', issue: 42, proposalId: proposal.id })

    expect(await runFindingsJudge('dismiss', [KEY, '--reason', 'not worth it'], h.judge)).toBe(0)
    expect((await h.read()).dismissed).toBe(true)
    expect(await runFindingsJudge('reopen', [KEY, '--reason', 'it grew'], h.judge)).toBe(0)
    expect(await h.read()).toMatchObject({ dismissed: false, links: [] })
    expect(h.logged).toHaveLength(4)
    // Nothing but the store and the proposal folder: no Issue, run or repository file is written.
    expect(readdirSync(h.base).sort()).toEqual(['logs', 'runtime', 'statistics'])
    expect(readdirSync(h.place.folder)).toEqual([])
    expect(h.requests).toEqual([])
  })

  test('without a Git user name the command is refused and nothing is recorded', async () => {
    for (const name of [undefined, '  ']) {
      const h = await judging()
      h.judge.gitUserName = () => name
      expect(await runFindingsJudge('dismiss', [KEY, '--reason', 'r'], h.judge)).toBe(1)
      expect(h.err.join('')).toContain('no Git user name is set')
      expect([h.logged, await createStatisticsStore(h.place.storeDir).findingRecords()]).toEqual([[], []])
    }
  })

  test('an unknown key, an unknown proposal and the proposal of another finding are refused', async () => {
    const h = await judging()
    const other = proposalFor(h.runtimeDir, { kind: 'check-refusal', key: 'check-refusal:other:reason' })
    for (const [args, message] of [
      [['check-refusal:nope', '--task', '1'], 'no finding is observed under the key'],
      [[KEY, '--task', '1', '--proposal', 'missing'], 'no proposal "missing" is stored'],
      [[KEY, '--task', '1', '--proposal', other.id], 'belongs to another finding']
    ] as const) {
      h.err.length = 0
      expect(await runFindingsJudge('plan', args, h.judge)).toBe(1)
      expect(h.err.join('')).toContain(message)
    }
    expect(h.logged).toEqual([])
  })

  test('a wrong command line is refused with its usage', async () => {
    const h = await judging()
    for (const [subcommand, args] of [
      ['judge', [KEY, '--reason', 'r']],
      ['judge', [KEY, '--real', '--noise', '--reason', 'r']],
      ['judge', [KEY, '--real']],
      ['plan', [KEY]],
      ['plan', [KEY, '--task', 'x']],
      ['plan', [KEY, '--task', '0']],
      ['dismiss', [KEY, '--reason', ' ']],
      ['reopen', ['--reason', 'r']],
      ['reopen', [KEY, '--reason', 'r', '--task', '1']]
    ] as const) {
      h.err.length = 0
      expect(await runFindingsJudge(subcommand, args, h.judge)).toBe(1)
      expect(h.err.join('')).toContain(`usage: vinaya findings ${subcommand}`)
    }
    expect(h.logged).toEqual([])
  })

  const dated = (summary: RunSummary, day: string, extra: Partial<RunSummary> = {}): RunSummary => ({
    ...summary,
    startedAt: known(`${day}T00:00:00.000Z`),
    endedAt: known(`${day}T01:00:00.000Z`),
    ...extra
  })
  /** The run of the linked task that records its merge. */
  const merged = (day: string) =>
    dated(run('task-run'), day, { workRef: known('41'), mergedAt: known(`${day}T02:00:00.000Z`) })
  const cleanRun = (id: string) =>
    dated(run(id, { checkJudged: known({ 'no-push': { ...judged(0), refusalReasons: known({}) } }) }), '2026-12-05')

  type Judged = Finding & {
    valid: string | null
    state: { name: string; words: string; laterRuns: number | null }
    linkedTasks: { issue: number; mergedAt: string | null }[]
    history: { event: string; name?: string; reason?: string; proposalId?: string }[]
  }

  test('prints valid and state for each finding, and the JSON carries the linked tasks and the history', async () => {
    const h = await judging([
      refused('a'),
      refused('b'),
      merged('2026-12-04'),
      ...['c', 'd', 'e', 'f', 'g'].map(cleanRun)
    ])
    const listed = async (args: string[]) => {
      h.out.length = 0
      expect(await runFindings(args, h.deps)).toBe(0)
      return h.out.join('')
    }
    expect(await listed(['--all'])).toContain(
      '  valid: not judged\n  state: quiet: not seen since 2026-12-03; 5 later runs could have shown it\n'
    )

    expect(await runFindingsJudge('judge', [KEY, '--real', '--reason', 'seen twice'], h.judge)).toBe(0)
    expect(await runFindingsJudge('plan', [KEY, '--task', '41'], h.judge)).toBe(0)
    const words = 'fixed: not seen since the task was merged on 2026-12-04; 5 later runs could have shown it'
    expect(await listed(['--all'])).toContain(`  valid: real\n  state: ${words}\n`)

    const json = JSON.parse(await listed(['--json'])) as { findings: Judged[] }
    const found = json.findings.find((f) => f.key === KEY) as Judged
    expect(found.valid).toBe('real')
    expect(found.state).toMatchObject({ name: 'fixed', words, laterRuns: 5 })
    expect(found.linkedTasks).toEqual([{ issue: 41, proposalId: null, mergedAt: '2026-12-04T02:00:00.000Z' }] as never)
    expect(found.history.map((entry) => entry.event)).toEqual(['first-seen', 'merge', 'judgement', 'judgement'])
    expect(found.history.at(-2)).toMatchObject({ name: 'Ada', reason: 'seen twice' })
  })

  test('the history holds every investigation of a finding, not only the newest', async () => {
    const h = await judging()
    const older = proposalFor(h.runtimeDir, FINDING)
    const newer = proposalFor(h.runtimeDir, FINDING)
    h.deps.runtimeDir = async () => h.runtimeDir
    expect(await runFindings(['--json'], h.deps)).toBe(0)
    const found = (JSON.parse(h.out.join('')) as { findings: Judged[] }).findings[0]
    expect(found?.history.flatMap((entry) => entry.proposalId ?? []).sort()).toEqual([older.id, newer.id].sort())
    expect(found).toMatchObject({ investigationsRead: true })

    writeFileSync(join(h.runtimeDir, 'council', `${newer.id}.json`), 'not json')
    h.out.length = 0
    expect(await runFindings(['--json'], h.deps)).toBe(0)
    expect((JSON.parse(h.out.join('')) as { findings: Judged[] }).findings[0]).toMatchObject({
      investigationsRead: false
    })
  })

  test('the default seven days show a state that only older runs and an older merge can give', async () => {
    const stopped = run('late', {
      startedAt: known('2026-12-20T00:00:00.000Z'),
      endedAt: known('2026-12-20T01:00:00.000Z'),
      pauses: 1,
      pauseEntries: known([
        {
          why: 'infrastructure',
          cause: 'disk',
          verifiedCause: null,
          startedAt: known('2026-12-20T00:00:00.000Z'),
          end: known({ at: '2026-12-20T00:30:00.000Z', by: 'person' })
        }
      ])
    })
    const h = await judging([merged('2026-11-01'), stopped])
    expect(await runFindingsJudge('plan', ['stop-time:disk', '--task', '41'], h.judge)).toBe(0)
    h.out.length = 0
    expect(await runFindings([], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('[stop-time:disk]')
    expect(h.out.join('')).toContain(
      'valid: not judged · state: came back: seen in a run that started after the task was merged on 2026-11-01'
    )
  })

  test('judgements that cannot be read leave valid and state unknown, never not judged or open', async () => {
    const h = await judging()
    writeFileSync(join(h.place.storeDir, 'finding-records'), 'a file')
    expect(await runFindings(['--all'], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('  valid: unknown\n  state: unknown: the stored judgements could not be read\n')
  })

  test('a finding last seen before the default seven days is accepted by its key', async () => {
    const old = (id: string) => ({ ...refused(id), startedAt: known('2026-11-01T00:00:00.000Z') })
    const h = await judging([old('a'), old('b'), run('c')])
    expect(await runFindings(['--json'], h.deps)).toBe(0)
    expect(h.out.join('')).not.toContain(KEY)
    expect(await runFindingsJudge('judge', [KEY, '--real', '--reason', 'r'], h.judge)).toBe(0)
    expect((await h.read()).valid?.value).toBe('real')
  })

  test('an unwritable store is reported and the command ends with an error', async () => {
    const h = await judging()
    writeFileSync(join(h.place.storeDir, 'finding-records'), 'a file')
    expect(await runFindingsJudge('judge', [KEY, '--real', '--reason', 'r'], h.judge)).toBe(1)
    expect(h.err.join('')).toContain('the statistics store could not be written')
    expect(h.out.join('')).not.toContain('by Ada')
  })

  test('with recording on, collecting the local copy finds one record under the event id of the written one', async () => {
    const h = await judging()
    const logs = join(h.base, 'recorded')
    mkdirSync(logs)
    const recorder = createRunRecorder({
      runId: () => 'findings-judge',
      workRef: () => undefined,
      repository: () => 'o/r',
      place: (repository) => ({ folder: logs, repository }),
      processIdentity: () => undefined,
      sender: () => ({ request: () => {}, remember: () => {}, drain: async () => {} }),
      environment: () => ({}),
      home: () => root,
      // Outside the log folder: a log folder inside the working repository is refused.
      cwd: () => mkdtempSync(join(root, 'recorder-cwd-')),
      onError: (error) => {
        throw error
      }
    })
    let written: string | undefined
    h.judge.log = (record) => {
      written = recorder.handle()?.finding.judged(record)
      return written
    }
    expect(await runFindingsJudge('judge', [KEY, '--real', '--reason', 'r'], h.judge)).toBe(0)
    await recorder.drain()
    const folder = join(logs, 'o-r')
    await collectSummaries({ folder, storeDir: h.place.storeDir })
    const eventIds = async (storeDir: string) =>
      (await createStatisticsStore(storeDir).findingRecords()).map((r) => r.eventId)
    expect(written).toBeDefined()
    expect(await eventIds(h.place.storeDir)).toEqual([written as string])
    // The local copy holds that record, so it was the collect that did not add it again.
    const fresh = join(h.base, 'fresh')
    await collectSummaries({ folder, storeDir: fresh })
    expect(await eventIds(fresh)).toEqual([written as string])
  })

  test('the typed subcommands reach their own parser', () => {
    const home = mkdtempSync(join(root, 'typed-'))
    for (const subcommand of ['judge', 'plan', 'dismiss', 'reopen']) {
      const result = spawnSyncBudgeted(
        'bun',
        [join(import.meta.dir, '..', 'src', 'index.ts'), 'findings', subcommand],
        { cwd: home, encoding: 'utf8', env: { ...stripVinayaEnv(), HOME: home } }
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`usage: vinaya findings ${subcommand}`)
    }
  })

  test('the command source reaches neither an Issue nor a run', async () => {
    const source = await Bun.file(
      join(import.meta.dir, '../../../harness/processes/vinaya-strict/integration/findings-judge-command.ts')
    ).text()
    expect(source).not.toMatch(/code-host\/github\/(?!resolve-repo)|syncForge|liveSweep|dispatch|loops\/|asyncGh/)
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
      advice: 7,
      adviceTasks: DEFAULT_THRESHOLDS.adviceTasks,
      taskRounds: 9,
      taskMinutes: 30,
      rulingTasks: DEFAULT_THRESHOLDS.rulingTasks
    })
  })
})
