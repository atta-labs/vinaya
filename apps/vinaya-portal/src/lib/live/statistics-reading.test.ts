import { afterAll, describe, expect, it, mock } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '@attalabs/vinaya-log-sdk'
import type { StatisticsPicture } from '@vinaya/statistics'
import type { FindingsOfRuns, RunsFetch } from '@vinaya/statistics-reading'
import { StatisticsBoard } from '@vinaya/ui'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LOG_SERVER_VARIABLE, READ_TOKEN_VARIABLE } from './log-reading'
import {
  createLiveStatistics,
  type Keep,
  type KeptReply,
  type LiveStatisticsQuery,
  publicFindings,
  STATISTICS_FRESH_MS,
  STATISTICS_OLD_MS
} from './statistics-reading'
import { STATISTICS_DAYS, STATISTICS_SINCE_MS, statisticsSinceMs, statisticsSinceText } from './wire'

/* The live page's Statistics, over a records route that answers from records the Log SDK's own writer wrote. */

const TOKEN = 'read-token-value-5c21'
const RECORDS = 'https://log.example/v1/repos/atta-labs/vinaya/otlp/records'
const BOARD: LiveStatisticsQuery = { project: null, answer: null }

const scratch = mkdtempSync(join(tmpdir(), 'portal-statistics-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** One finished run of Vinaya strict, as a records route stores it. */
async function finishedRun(): Promise<string[]> {
  mkdirSync(join(scratch, 'repo'), { recursive: true })
  const log = connect({
    runId: 'run-41',
    // The writer of a real run; left to its default it names this test file, whose runs the page leaves out.
    processName: 'vinaya',
    repository: 'atta-labs/vinaya',
    repoRoot: join(scratch, 'repo'),
    runtimeDir: join(scratch, 'runtime'),
    destination: { folder: join(scratch, 'logs') },
    workRef: '41'
  })
  log.run.started({ process: 'vinaya-strict', roundLimit: 5, seats: [{ seat: 'developer', model: 'opus' }] })
  log.round.started({ number: 1 })
  log.run.ended({ outcome: 'ready', rounds: 1 })
  await log.shutdown()
  const folder = join(scratch, 'logs', 'atta-labs-vinaya')
  return readdirSync(folder)
    .filter((file) => file.endsWith('.jsonl'))
    .flatMap((file) => readFileSync(join(folder, file), 'utf8').split('\n'))
    .filter(Boolean)
}

const stored = await finishedRun()

function harness(
  options: { records?: string[]; env?: Record<string, string | undefined>; waitMs?: number; keep?: Keep } = {}
) {
  const records = options.records ?? stored
  const asked: { url: string; headers: Record<string, string>; redirect: string }[] = []
  // `free` requests are answered before `hold` keeps the rest waiting
  const state = { now: Date.now(), status: 200, hold: null as Promise<void> | null, free: 0 }
  const fetchImpl: RunsFetch = async (url, init) => {
    asked.push({ url, ...init })
    if (state.hold && asked.length > state.free) await state.hold
    const query = new URL(url).searchParams
    const after = Number(query.get('after'))
    const page = records.slice(after, after + Number(query.get('limit')))
    return new Response(page.map((record) => `{"record":${record}}\n`).join(''), {
      status: state.status,
      headers: { 'vinaya-log-next-after': String(after + page.length), 'vinaya-log-last-seq': String(records.length) }
    })
  }
  const statistics = createLiveStatistics({
    env: options.env ?? { [LOG_SERVER_VARIABLE]: 'https://log.example', [READ_TOKEN_VARIABLE]: TOKEN },
    fetchImpl,
    clock: () => state.now,
    ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
    ...(options.keep ? { keep: options.keep } : {})
  })
  const picture = async (query: Partial<LiveStatisticsQuery> = {}): Promise<StatisticsPicture> => {
    const read = await statistics.read({ ...BOARD, ...query })
    if (typeof read === 'string' || read.reply.kind !== 'picture') throw new Error('no picture')
    return read.reply.picture
  }
  return { statistics, state, asked, picture }
}

/** The state the shared board draws a picture in. */
const stateOf = (picture: StatisticsPicture) =>
  /data-slot="statistics-board" data-state="(\w+)"/.exec(
    renderToStaticMarkup(
      createElement(StatisticsBoard, {
        picture,
        links: { answerHref: (id) => id, boardHref: '/', runHref: () => null, connectHref: '/' }
      })
    )
  )?.[1]

describe('the live Statistics', () => {
  it('names on the page the period its figures cover: from the release, then the last days alone', () => {
    const day = new Date(STATISTICS_SINCE_MS).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' })
    const days = STATISTICS_DAYS * 24 * 60 * 60 * 1000
    const early = STATISTICS_SINCE_MS + days
    expect(statisticsSinceMs(early)).toBe(STATISTICS_SINCE_MS)
    expect(statisticsSinceText(early)).toEndWith(day)
    expect(statisticsSinceMs(early + 1)).toBe(STATISTICS_SINCE_MS + 1)
    expect(statisticsSinceText(early + 1)).toBe('Last 30 days')
  })

  it('answers from the runs of the one repository, asked for with the read token and no redirect', async () => {
    const { statistics, picture, asked } = harness()
    const board = await picture()
    expect(board.filters).toEqual({ repository: 'atta-labs/vinaya', period: 'all', process: 'vinaya-strict' })
    expect(board.kind === 'answers' ? board.coverage.used : null).toBe(1)
    expect(stateOf(board)).toBe('answers')
    const opened = await statistics.read({ ...BOARD, answer: 'q1' })
    expect(typeof opened === 'string' ? opened : opened.reply.kind).toBe('detail')
    for (const { url, headers, redirect } of asked) {
      expect(url.split('?')[0]).toBe(RECORDS)
      expect(headers).toEqual({ authorization: `Bearer ${TOKEN}` })
      expect(redirect).toBe('error')
    }
  })

  it('reads the Log once for everyone who asks while the figures are fresh', async () => {
    const { statistics, asked, state } = harness()
    await Promise.all([statistics.read(BOARD), statistics.read({ ...BOARD, answer: 'q1' })])
    const opened = asked.length
    state.now += STATISTICS_FRESH_MS - 1
    await statistics.read(BOARD)
    expect(asked.length).toBe(opened)
    state.now += 1
    await statistics.read(BOARD)
    await statistics.settled()
    expect(asked.length).toBe(opened + 1)
  })

  it('serves the figures it has at once while it reads again, and waits for new ones when those are old', async () => {
    const { statistics, state } = harness({ waitMs: 60_000 })
    await statistics.read(BOARD)
    let release = () => {}
    state.hold = new Promise((resolve) => {
      release = resolve
    })
    state.now += STATISTICS_FRESH_MS
    expect(await statistics.read(BOARD)).toMatchObject({ settled: false, reply: { picture: { kind: 'answers' } } })
    state.now += STATISTICS_OLD_MS
    const waiting = statistics.read(BOARD)
    const first = await Promise.race([waiting, new Promise((resolve) => setTimeout(resolve, 20, 'still waiting'))])
    expect(first).toBe('still waiting')
    release()
    expect(await waiting).toMatchObject({ settled: true })
  })

  it('says it is still reading while the first read runs, and gives no figure and nothing to share', async () => {
    const { statistics, state, picture } = harness({ waitMs: 1 })
    let release = () => {}
    state.hold = new Promise((resolve) => {
      release = resolve
    })
    const waiting = await statistics.read(BOARD)
    expect(waiting).toMatchObject({ settled: false, reply: { kind: 'picture', picture: { kind: 'reading' } } })
    release()
    await statistics.settled()
    expect((await picture()).kind).toBe('answers')
  })

  it('answers soon while the first read runs, saying how far into the Log it is', async () => {
    const { statistics, state } = harness()
    let release = () => {}
    state.free = 1
    state.hold = new Promise((resolve) => {
      release = resolve
    })
    // the usual wait is far longer: before any figure a request gives up early
    const late = new Promise<string>((resolve) => setTimeout(resolve, 8_000, 'still waiting'))
    expect(await Promise.race([statistics.read(BOARD), late])).toMatchObject({
      settled: false,
      reply: {
        picture: {
          kind: 'reading',
          log: { read: 0, total: stored.length, since: new Date(statisticsSinceMs(state.now)).toISOString() }
        }
      }
    })
    release()
    await statistics.settled()
  }, 12_000)

  it('gives a finding no status and no proposal', () => {
    const computed = { findings: [{ kind: 'pause', key: 'pause:red-ci:1' }] } as unknown as FindingsOfRuns
    expect(publicFindings(computed, 0, false).findings).toMatchObject([
      { key: 'pause:red-ci:1', status: null, statusWords: 'unknown', proposals: [] }
    ])
  })

  it('answers findings from the same runs, worked out once for one reading', async () => {
    const { statistics } = harness({ waitMs: 60_000 })
    const read = await statistics.findings('7d')
    if (typeof read === 'string') throw new Error(read)
    expect(read.answer).toMatchObject({
      repository: 'atta-labs/vinaya',
      runsRead: 1,
      sources: [{ source: 'log-server', state: 'read' }],
      unreadableProposals: null
    })
    const again = await statistics.findings('7d')
    if (typeof again === 'string') throw new Error(again)
    expect(again.answer).toBe(read.answer)
  })

  it('says findings are still being read, never that there are none', async () => {
    const { statistics, state } = harness({ waitMs: 1 })
    let release = () => {}
    state.hold = new Promise((resolve) => {
      release = resolve
    })
    expect(await statistics.findings('7d')).toBe('reading')
    release()
    await statistics.settled()
    expect(await harness({ env: {} }).statistics.findings('7d')).toBe('not-configured')
  })

  it('tells a missing token, an unreachable Log and a Log with no runs apart', async () => {
    const closed = harness({ env: {} })
    expect(await closed.statistics.read(BOARD)).toBe('not-configured')
    expect(closed.asked).toEqual([])

    const down = harness()
    down.state.status = 503
    expect(await down.statistics.read(BOARD)).toBe('unreachable')

    expect(stateOf(await harness({ records: [] }).picture())).toBe('empty')
  })

  it('keeps the figures it has when the Log stops answering, and names the gap without the server’s words', async () => {
    const { statistics, state } = harness()
    await statistics.read(BOARD)
    state.status = 503
    state.now += STATISTICS_OLD_MS
    const read = await statistics.read(BOARD)
    const text = JSON.stringify(read)
    expect(read).toMatchObject({ settled: false, reply: { picture: { kind: 'answers' } } })
    expect(text).toContain('Log server not reached.')
    for (const secret of [TOKEN, READ_TOKEN_VARIABLE, 'log.example', '503']) expect(text).not.toContain(secret)
  })
})

describe('the last whole figures', () => {
  const shelf = () => {
    const kept = new Map<string, KeptReply>()
    const keep: Keep = {
      load: async (key) => kept.get(key) ?? null,
      save: async (key, _now, value) => void kept.set(key, value)
    }
    return { kept, keep }
  }

  it('are served at once, with their age, by an instance that has read nothing yet', async () => {
    const { kept, keep } = shelf()
    const first = harness({ keep })
    await first.statistics.read(BOARD)
    await first.statistics.settled()
    await first.statistics.read(BOARD)
    expect(kept.size).toBe(1)

    const later = harness({ keep })
    later.state.hold = new Promise<void>(() => {})
    later.state.now = first.state.now + 120_000
    const read = await later.statistics.read(BOARD)
    expect(read).toMatchObject({ settled: false, reply: { picture: { kind: 'answers' } } })
    expect(JSON.stringify(read)).toContain('newer runs are being read')
  })

  it('are neither loaded nor saved for a named project', async () => {
    const asked: string[] = []
    const keep: Keep = {
      load: async (key) => {
        asked.push(`load ${key}`)
        return null
      },
      save: async (key) => void asked.push(`save ${key}`)
    }
    const { statistics } = harness({ keep })
    await statistics.read({ project: 'made-up', answer: null })
    await statistics.settled()
    await statistics.read({ project: 'made-up', answer: null })
    expect(asked).toEqual([])
  })

  it('are never kept from a reading that is not whole', async () => {
    const { kept, keep } = shelf()
    const slow = harness({ keep, waitMs: 5 })
    slow.state.hold = new Promise<void>(() => {})
    await slow.statistics.read(BOARD)
    expect(kept.size).toBe(0)
  })
})

describe('the route', () => {
  it('answers GET only, reads the one records route whatever a request names, and refuses an unknown answer', async () => {
    mock.module('server-only', () => ({}))
    mock.module('next/cache', () => ({ unstable_cache: (make: unknown) => make }))
    mock.module('next/server', () => ({ after: () => {} }))
    const asked: string[] = []
    const real = globalThis.fetch
    globalThis.fetch = (async (url: string) => {
      asked.push(url)
      return new Response('', { headers: { 'vinaya-log-next-after': '0', 'vinaya-log-last-seq': '0' } })
    }) as unknown as typeof fetch
    process.env[READ_TOKEN_VARIABLE] = TOKEN
    try {
      const route = await import('@/app/api/live/statistics/route')
      expect(Object.keys(route).sort()).toEqual(['GET', 'maxDuration'])
      const get = (query: string) => route.GET(new Request(`https://site.example/api/live/statistics?${query}`))
      const named = await get('repository=other/private&process=gsd&url=https://log.example/other')
      expect(named.status).toBe(200)
      expect((await named.json()).picture.filters).toEqual({
        repository: 'atta-labs/vinaya',
        period: 'all',
        process: 'vinaya-strict'
      })
      expect(asked.length).toBeGreaterThan(0)
      for (const url of asked) expect(new URL(url).pathname).toBe('/v1/repos/atta-labs/vinaya/otlp/records')
      expect((await get('answer=q99')).status).toBe(404)
      // the findings come from the same reading of the same Log
      const findings = await import('@/app/api/live/findings/route')
      const reply = await findings.GET(new Request('https://site.example/api/live/findings?period=7d'))
      expect(reply.status).toBe(200)
      expect((await reply.json()).findings).toEqual([])
    } finally {
      globalThis.fetch = real
      delete process.env[READ_TOKEN_VARIABLE]
    }
  })
})
