// First: Next's storage takes `AsyncLocalStorage` once, when the first import that needs it loads.
import 'next/dist/server/node-environment-baseline'
import { afterAll, describe, expect, it, mock } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '@attalabs/vinaya-log-sdk'
import { STATISTICS_ANSWER_IDS, type StatisticsPicture } from '@vinaya/statistics'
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
import {
  LIVE_FINDINGS_PERIODS,
  STATISTICS_DAYS,
  STATISTICS_SINCE_MS,
  statisticsSinceMs,
  statisticsSinceText
} from './wire'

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
    expect(publicFindings(computed, 0).findings).toMatchObject([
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
    expect(kept.size).toBe(1 + STATISTICS_ANSWER_IDS.length + LIVE_FINDINGS_PERIODS.length)

    const later = harness({ keep })
    later.state.hold = new Promise<void>(() => {})
    later.state.now = first.state.now + 120_000
    const read = await later.statistics.read(BOARD)
    expect(read).toMatchObject({ settled: false, reply: { picture: { kind: 'answers' } } })
    expect(JSON.stringify(read)).toContain('newer runs are being read')
    const opened = await later.statistics.read({ ...BOARD, answer: 'q1' })
    if (typeof opened === 'string' || opened.reply.kind !== 'detail') throw new Error('no opened answer')
    expect(opened.reply.detail?.footnote).toContain('Read 2m ago; newer runs are being read.')
  })

  it('are not served as an empty board, which could not say how old it is', async () => {
    const { keep } = shelf()
    const first = harness({ keep, records: [] })
    await first.statistics.read(BOARD)
    await first.statistics.settled()
    const later = harness({ keep, waitMs: 1 })
    later.state.hold = new Promise<void>(() => {})
    expect(await later.statistics.read(BOARD)).toMatchObject({ reply: { picture: { kind: 'reading' } } })
  })

  it('are never loaded or saved under a visitor-supplied project', async () => {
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
    expect(asked).toContain('save ')
    expect(asked.every((entry) => entry.startsWith('save ') && !entry.includes('made-up'))).toBe(true)
  })

  it('are never kept from a reading that is not whole', async () => {
    const { kept, keep } = shelf()
    const slow = harness({ keep, waitMs: 5 })
    slow.state.hold = new Promise<void>(() => {})
    await slow.statistics.read(BOARD)
    expect(kept.size).toBe(0)
  })

  it('serves kept findings with the original reading time while the first local refresh waits', async () => {
    const { keep } = shelf()
    const first = harness({ keep })
    const original = await first.statistics.findings('7d')
    await first.statistics.settled()

    const later = harness({ keep, waitMs: 1 })
    later.state.now = first.state.now + 60_000
    later.state.hold = new Promise(() => {})
    if (typeof original === 'string') throw new Error(original)
    expect(await later.statistics.findings('7d')).toEqual({ answer: original.answer, settled: false })
    expect(later.asked).toHaveLength(1)
  })

  it('writes kept findings for every period after a Statistics-only request', async () => {
    const { keep, kept } = shelf()
    const first = harness({ keep })
    await first.statistics.read(BOARD)
    await first.statistics.settled()
    for (const period of LIVE_FINDINGS_PERIODS) {
      expect(kept.get(`findings:${period}`)).toMatchObject({
        at: first.state.now,
        findings: { readAt: new Date(first.state.now).toISOString(), period: { name: period } }
      })
    }
  })

  it('writes the board and every opened answer after a request for kept findings', async () => {
    const { keep, kept } = shelf()
    const first = harness({ keep })
    await first.statistics.findings('7d')
    await first.statistics.settled()
    const later = harness({ keep })
    later.state.now = first.state.now + 60_000
    let release = () => {}
    later.state.hold = new Promise((resolve) => {
      release = resolve
    })
    expect(await later.statistics.findings('7d')).toMatchObject({ settled: false })
    release()
    await later.statistics.settled()
    expect(kept.get('')).toMatchObject({ at: later.state.now, reply: { kind: 'picture' } })
    for (const id of STATISTICS_ANSWER_IDS) expect(kept.get(id)?.at).toBe(later.state.now)
  })

  it('refreshes the board in the background when it was served from kept figures and keeps findings too', async () => {
    const { keep, kept } = shelf()
    const first = harness({ keep })
    await first.statistics.read(BOARD)
    await first.statistics.settled()
    const later = harness({ keep })
    later.state.now = first.state.now + 60_000
    let release = () => {}
    later.state.hold = new Promise((resolve) => {
      release = resolve
    })
    expect(await later.statistics.read(BOARD)).toMatchObject({ settled: false })
    release()
    await later.statistics.settled()
    expect(kept.get('')?.at).toBe(later.state.now)
    expect(kept.get('findings:7d')?.at).toBe(later.state.now)
  })

  it('does not replace kept findings or figures when a refresh is unfinished or fails', async () => {
    const { kept, keep } = shelf()
    const { statistics, state } = harness({ keep, waitMs: 1 })
    await statistics.findings('7d')
    await statistics.settled()
    const before = [...kept]
    let release = () => {}
    state.hold = new Promise((resolve) => {
      release = resolve
    })
    state.now += STATISTICS_OLD_MS
    expect(await statistics.findings('7d')).toMatchObject({ settled: false })
    expect([...kept]).toEqual(before)
    state.status = 503
    release()
    await statistics.settled()
    expect(await statistics.findings('7d')).toMatchObject({
      settled: false,
      answer: { sources: [{ source: 'log-server', state: 'not-read' }] }
    })
    expect([...kept]).toEqual(before)
  })

  it('does not ask for kept findings or figures without the read credential', async () => {
    const load = mock(async () => null)
    const { statistics } = harness({ env: {}, keep: { load, save: async () => {} } })
    expect(await statistics.findings('7d')).toBe('not-configured')
    expect(await statistics.read(BOARD)).toBe('not-configured')
    expect(load).not.toHaveBeenCalled()
  })

  it('still returns a whole answer when a write of kept findings fails', async () => {
    const { keep, kept } = shelf()
    const { statistics } = harness({
      keep: {
        ...keep,
        save: async (key, now, value) => {
          if (key === 'findings:7d') throw new Error('too big')
          await keep.save(key, now, value)
        }
      }
    })
    expect(await statistics.findings('7d')).toMatchObject({ settled: true, answer: { runsRead: 1 } })
    await statistics.settled()
    expect(kept.has('findings:30d')).toBe(true)
    expect(kept.has('')).toBe(true)
    expect(kept.has('findings:7d')).toBe(false)
  })
})

/*
 * Next's own `unstable_cache` and `IncrementalCache`, over a store in memory in place of the host's. `cacheClock` is the
 * time entries are written at, so their age is the one Next works out.
 */
async function dataCache() {
  const next = 'next/dist/server'
  const { unstable_cache } = await import(`${next}/web/spec-extension/unstable-cache`)
  const { IncrementalCache } = await import(`${next}/lib/incremental-cache`)
  const { workAsyncStorage } = await import(`${next}/app-render/work-async-storage.external`)
  const cacheClock = { now: 0 }
  const asked: string[] = []
  const entries = new Map<string, { value: unknown; at: number }>()
  class Store {
    async get(key: string) {
      asked.push(key)
      const entry = entries.get(key)
      return entry ? { value: entry.value, lastModified: Date.now() - (cacheClock.now - entry.at) } : null
    }
    async set(key: string, value: unknown) {
      entries.set(key, { value, at: cacheClock.now })
    }
    async revalidateTag() {}
    resetRequestCache() {}
  }
  const incrementalCache = new IncrementalCache({
    dev: false,
    requestHeaders: {},
    previewProps: { previewModeId: 'preview' },
    prerenderManifest: { routes: {}, dynamicRoutes: {}, preview: {}, notFoundRoutes: [] },
    CurCacheHandler: Store
  })
  Object.assign(globalThis, { __incrementalCache: incrementalCache })
  /** Runs `work` as one request of a route does, then waits for what the cache left to finish behind it. */
  async function request<T>(work: () => Promise<T>): Promise<T> {
    const workStore: { pendingRevalidates?: Record<string, Promise<unknown>> } & Record<string, unknown> = {
      route: '/api/live/findings',
      incrementalCache
    }
    const result = await workAsyncStorage.run(workStore, work)
    await Promise.all(Object.values(workStore.pendingRevalidates ?? {}))
    return result
  }
  return { unstable_cache, cacheClock, asked, request }
}

describe('the shared data cache after a day without visits', async () => {
  const { unstable_cache, cacheClock, asked, request } = await dataCache()
  mock.module('server-only', () => ({}))
  mock.module('next/cache', () => ({ unstable_cache }))

  it('replaces a kept answer the same request served, on an instance that had read nothing', async () => {
    const { keep } = await import('./statistics-server')
    const first = harness({ keep })
    first.state.now = cacheClock.now = Date.UTC(2026, 11, 20, 8)
    await request(async () => {
      await first.statistics.findings('7d')
      await first.statistics.settled()
    })
    const later = harness({ keep })
    later.state.now = cacheClock.now = first.state.now + 20 * 60 * 60_000
    let release = () => {}
    later.state.hold = new Promise((resolve) => {
      release = resolve
    })
    await request(async () => {
      expect(await later.statistics.findings('7d')).toMatchObject({ settled: false })
      release()
      await later.statistics.settled()
    })
    expect((await request(() => keep.load('findings:7d', later.state.now)))?.at).toBe(later.state.now)
  })

  it('keeps the later of two whole readings, however close, and finds it a day after a visit-free morning', async () => {
    const { keep } = await import('./statistics-server')
    const early = Date.UTC(2026, 11, 28, 8, 1)
    const reading = (at: number): KeptReply => ({ at, findings: { readAt: String(at) } }) as unknown as KeptReply
    for (const at of [early, early + 30_000, Date.UTC(2026, 11, 28, 9, 59)]) {
      cacheClock.now = at
      await keep.save('findings:30d', at, reading(at))
      expect((await keep.load('findings:30d', at))?.at).toBe(at)
    }
    asked.length = 0
    expect((await keep.load('findings:30d', early + 24 * 60 * 60_000 + 60_000))?.at).toBe(cacheClock.now)
    expect(asked).toHaveLength(1)
  })

  for (const key of ['', 'findings:7d']) {
    it(`finds ${key || 'figures'} after a day without visits in at most eighteen cache reads`, async () => {
      const { keep } = await import('./statistics-server')
      const now = Date.UTC(2026, 11, 29, 12)
      const at = now - 23 * 60 * 60_000
      const first = harness({ keep })
      first.state.now = at
      cacheClock.now = at
      await first.statistics.read(BOARD)
      await first.statistics.settled()
      asked.length = 0
      const found = await keep.load(key, now)
      expect(found?.at).toBe(at)
      expect(asked.length).toBeLessThanOrEqual(18)
      expect(await keep.load(key, at + 24 * 60 * 60_000 + 1)).toBeNull()
    })
  }
})

describe('the route', () => {
  it('answers GET only, reads the one records route whatever a request names, and refuses an unknown answer', async () => {
    mock.module('server-only', () => ({}))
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
