import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CollectOptions, CollectReport } from '@harness/kernel/telemetry/statistics/collect.ts'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store.ts'
import { known, type RunSummary, unknown } from '@harness/kernel/telemetry/statistics/summary.ts'
import type { StatisticsReply } from '@vinaya/statistics'
import { resolveStudioRepositories, type StudioRepository } from '../repositories.ts'
import { createStatisticsRoute } from './route.ts'
import { createStatisticsService, STATISTICS_FRESH_MS, STATISTICS_STALE_MS } from './service.ts'

const U = (reason = 'not recorded') => unknown(reason)
const NOW = Date.parse('2026-12-07T00:00:00.000Z')

function summary(id: string, traceHex: string, process = 'vinaya'): RunSummary {
  return {
    runId: known(id),
    traceId: traceHex.padEnd(32, '0'),
    workRef: known('7'),
    startedAt: known('2026-12-06T00:00:00.000Z'),
    endedAt: known('2026-12-06T00:10:00.000Z'),
    finished: true,
    outcome: known('ok'),
    stopRule: known('approved'),
    rounds: known(1),
    totalMs: known(600_000),
    timeToGreenMs: known(500_000),
    pauses: 0,
    waitedMs: known(0),
    seats: [],
    agentClockMs: known(1),
    roundSummaries: [],
    checks: U(),
    failedNames: U(),
    notPassed: [],
    checkTimeMs: U(),
    phaseTimeMs: U(),
    processName: known(process),
    processVersion: known('1.0.0'),
    flowVersion: U(),
    processDigest: U(),
    pullRequestNumber: U(),
    pullRequestState: U(),
    reverts: 0,
    incidents: 0
  }
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function repository(name: string, source: StudioRepository['source']): StudioRepository {
  return { root: `/work/${name}`, remote: { owner: 'acme', repo: name }, source }
}

const REPORT: CollectReport = {
  runsRead: 1,
  summariesAdded: 1,
  unfinished: 0,
  noRunStart: 0,
  server: { state: 'not-asked' }
}

/** A collector that stores the given summaries, as the harness's would from the folder. */
function fakeCollect(byStore: Map<string, RunSummary[]>, calls: CollectOptions[], report = REPORT) {
  return async (options: CollectOptions): Promise<CollectReport> => {
    calls.push(options)
    const store = createStatisticsStore(options.storeDir)
    for (const s of byStore.get(options.storeDir) ?? []) await store.put(s)
    return report
  }
}

/**
 * A repository whose configuration names a Log server and a read credential that is not set, resolved the way Studio
 * resolves every launched repository: its source is a stated missing credential, never a server spec.
 */
function serverRepository(root: string, name: string): StudioRepository {
  const checkout = join(root, `${name}-checkout`)
  mkdirSync(checkout)
  writeFileSync(
    join(checkout, 'vinaya.config.json'),
    JSON.stringify({
      logs: {
        url: 'https://log.example/v1/repos/acme/two/events',
        headers: { authorization: 'Bearer ${INGEST_TOKEN}' },
        otlp: {
          url: 'https://log.example/v1/repos/acme/two/otlp',
          headers: { authorization: 'Bearer ${INGEST_TOKEN}' }
        },
        readHeaders: { authorization: 'Bearer ${READ_TOKEN}' }
      }
    })
  )
  const [resolved] = resolveStudioRepositories([{ root: checkout, remote: { owner: 'acme', repo: name } }], { env: {} })
  if (!resolved) throw new Error('the repository did not resolve')
  return resolved
}

function setup(report = REPORT) {
  const root = mkdtempSync(join(tmpdir(), 'studio-stats-'))
  dirs.push(root)
  const repos = [
    repository('one', { ok: true, spec: { kind: 'folder', folderRoot: root, repoDir: join(root, 'one') } }),
    serverRepository(root, 'two')
  ]
  const stores = new Map([
    [join(root, 'one-store'), [summary('r1', 'a1')]],
    [
      join(root, 'two-store'),
      [summary('r2', 'b2'), summary('s1', 'c1', 'superpowers'), summary('s2', 'c2', 'superpowers')]
    ]
  ])
  const calls: CollectOptions[] = []
  let now = NOW
  const service = createStatisticsService({
    repositories: repos,
    placeOf: (r) => ({ folder: join(root, r.remote?.repo ?? ''), storeDir: join(root, `${r.remote?.repo}-store`) }),
    env: {},
    fetch: async () => new Response(''),
    now: () => now,
    collect: fakeCollect(stores, calls, report)
  })
  return {
    service,
    calls,
    repositories: repos,
    storeOfOne: join(root, 'one-store'),
    tick: (ms: number) => (now += ms)
  }
}

describe('the statistics service', () => {
  test('reads one repository by owner/repo, or every repository, naming each run’s repository', async () => {
    const { service } = setup()
    const one = await service.read('acme/one')
    expect(one?.summaries.map((s) => s.traceId.slice(0, 2))).toEqual(['a1'])
    expect(one?.repositoryOf('r1')).toBe('acme/one')
    expect(service.repositories()).toEqual(['acme/one', 'acme/two'])
    const all = await service.read(null)
    expect(all?.summaries).toHaveLength(4)
    expect(all?.repositoryOf('r2')).toBe('acme/two')
    expect(await service.read('acme/none')).toBeNull()
  })

  test('a missing read credential names the variable, never a value, and the local copy is still read', async () => {
    const { service, calls, repositories } = setup()
    expect(repositories[1]?.source).toMatchObject({ ok: false, code: 'missing_read_credential' })
    const two = await service.read('acme/two')
    expect(calls.find((c) => c.storeDir.endsWith('two-store'))?.server).toBeUndefined()
    const missed = two?.sources.find((s) => !s.reached)
    expect(missed?.detail).toContain('READ_TOKEN')
    expect(two?.summaries).toHaveLength(3)
  })

  /** One repository whose reads end when the test says so, by a clock the test moves. */
  function held() {
    const root = mkdtempSync(join(tmpdir(), 'studio-stats-held-'))
    dirs.push(root)
    let now = NOW
    const reads: { end: () => void }[] = []
    let failing = false
    const service = createStatisticsService({
      repositories: [repository('one', { ok: true, spec: { kind: 'folder', folderRoot: root, repoDir: root } })],
      placeOf: () => {
        if (failing) throw new Error('no place')
        return { folder: root, storeDir: join(root, 'store') }
      },
      env: {},
      fetch: async () => new Response(''),
      now: () => now,
      collect: () => new Promise((done) => reads.push({ end: () => done(REPORT) }))
    })
    const settled = () => new Promise((done) => setTimeout(done, 20))
    return {
      service,
      reads,
      settled,
      tick: (ms: number) => (now += ms),
      fail: () => (failing = true),
      /** Reads, ending the read the request waits for. */
      async first() {
        const read = service.read('acme/one')
        await settled()
        reads.at(-1)?.end()
        return read
      }
    }
  }

  test('one repository never has two reads running: a later request joins, however long it takes', async () => {
    const { service, reads, settled, tick } = held()
    const first = service.read('acme/one')
    await settled()
    tick(STATISTICS_STALE_MS * 2)
    const second = service.read('acme/one')
    await settled()
    expect(reads).toHaveLength(1)
    reads[0]?.end()
    expect((await first)?.readAt).toBe((await second)?.readAt as number)
  })

  test('age counts from the end of the read, and a fresh one is served with no new read', async () => {
    const { service, reads, settled, tick } = held()
    const read = service.read('acme/one')
    await settled()
    tick(40_000)
    reads[0]?.end()
    expect((await read)?.readAt).toBe(NOW + 40_000)
    tick(STATISTICS_FRESH_MS - 1)
    await service.read('acme/one')
    await settled()
    expect(reads).toHaveLength(1)
  })

  test('a stale read is served at once while one new read runs behind it', async () => {
    const one = held()
    await one.first()
    one.tick(STATISTICS_FRESH_MS)
    expect((await one.service.read('acme/one'))?.readAt).toBe(NOW)
    expect((await one.service.read('acme/one'))?.readAt).toBe(NOW)
    await one.settled()
    expect(one.reads).toHaveLength(2)
    one.tick(1_000)
    one.reads[1]?.end()
    await one.settled()
    expect((await one.service.read('acme/one'))?.readAt).toBe(NOW + STATISTICS_FRESH_MS + 1_000)
  })

  test('a read ten minutes old is waited for', async () => {
    const one = held()
    await one.first()
    one.tick(STATISTICS_STALE_MS)
    let answered = false
    const read = one.service.read('acme/one').then((value) => {
      answered = true
      return value
    })
    await one.settled()
    expect(answered).toBe(false)
    one.reads[1]?.end()
    expect((await read)?.readAt).toBe(NOW + STATISTICS_STALE_MS)
  })

  test('a failed read behind keeps the last good one until it is ten minutes old', async () => {
    const one = held()
    await one.first()
    one.fail()
    one.tick(STATISTICS_FRESH_MS)
    expect((await one.service.read('acme/one'))?.readAt).toBe(NOW)
    await one.settled()
    expect((await one.service.read('acme/one'))?.readAt).toBe(NOW)
    one.tick(STATISTICS_STALE_MS)
    await expect(one.service.read('acme/one')).rejects.toThrow('no place')
  })

  test('the read also gives the stored starts and the state of each source, in fixed words', async () => {
    const { service } = setup({
      ...REPORT,
      server: { state: 'failed', kind: 'unreachable', message: 'https://log.example could not be reached.' }
    })
    const two = await service.read('acme/two')
    expect(two?.starts).toEqual([])
    expect(two?.states).toEqual([
      { source: 'local-copy', state: 'read' },
      { source: 'log-server', state: 'not-read', reason: 'not reached' },
      { source: 'log-server', state: 'not-read', reason: 'the read credential is not set' }
    ])
    const one = setup()
    const start = {
      eventId: 'e1',
      at: '2026-12-06T00:00:00.000Z',
      action: 'task_start',
      target: 'issue:7',
      result: 'refused',
      kind: 'conflict'
    } as const
    await createStatisticsStore(one.storeOfOne).putStart(start)
    const read = await one.service.read('acme/one')
    expect(read?.starts).toEqual([start])
    expect(read?.states).toEqual([{ source: 'local-copy', state: 'read' }])
  })

  test('a server that failed is named as not reached', async () => {
    const { service } = setup({
      ...REPORT,
      server: { state: 'failed', kind: 'unreachable', message: 'the log server could not be reached.' }
    })
    const one = await service.read('acme/one')
    expect(one?.sources.map((s) => s.reached)).toEqual([true, false])
  })
})

/** Calls a route handler with a GET of `path` and returns the status and the JSON it answered. */
async function get(handler: ReturnType<typeof createStatisticsRoute>, path: string, method = 'GET') {
  let body = ''
  const headers: Record<string, string> = {}
  const res = {
    statusCode: 200,
    setHeader: (k: string, v: string) => {
      headers[k] = v
    },
    end: (text?: string) => {
      body = text ?? ''
    }
  } as unknown as ServerResponse
  await handler({ method, url: path } as IncomingMessage, res)
  return { status: res.statusCode, headers, json: body ? JSON.parse(body) : null }
}

describe('the statistics route', () => {
  test('answers the picture for the filters the address names', async () => {
    const { service } = setup()
    const route = createStatisticsRoute(service, () => NOW)
    const answer = await get(route, '/api/statistics?repository=acme/one&period=7d')
    expect(answer.status).toBe(200)
    expect(answer.headers['cache-control']).toBe('no-store')
    const reply = answer.json as StatisticsReply
    expect(reply.kind).toBe('picture')
    if (reply.kind !== 'picture') return
    expect(reply.picture.filters).toEqual({ repository: 'acme/one', period: '7d', process: 'vinaya-strict' })
    expect(reply.picture.kind).toBe('answers')
  })

  test('reads one repository and one process: the first repository and Vinaya strict when none is named', async () => {
    const { service } = setup()
    const route = createStatisticsRoute(service, () => NOW)
    const picture = async (path: string) => {
      const reply = (await get(route, path)).json as StatisticsReply
      if (reply.kind !== 'picture') throw new Error(reply.kind)
      return reply.picture
    }
    const first = await picture('/api/statistics')
    expect(first.filters).toEqual({ repository: 'acme/one', period: '30d', process: 'vinaya-strict' })
    const two = await picture('/api/statistics?repository=acme/two')
    expect(two.filters.process).toBe('vinaya-strict')
    expect(two.kind === 'reading' ? null : two.processRuns).toEqual({ 'vinaya-strict': 1, superpowers: 2, gsd: 0 })
    expect(two.kind === 'answers' ? two.coverage.read : null).toBe(1)
    const named = await picture('/api/statistics?repository=acme/two&process=superpowers')
    expect(named.filters.process).toBe('superpowers')
    expect(named.kind === 'answers' ? named.coverage.read : null).toBe(2)
  })

  test('answers one answer opened, and refuses an unknown answer, repository or method', async () => {
    const { service } = setup()
    const route = createStatisticsRoute(service, () => NOW)
    const detail = (await get(route, '/api/statistics?answer=q1')).json as StatisticsReply
    expect(detail.kind === 'detail' ? detail.detail?.answer.id : null).toBe('q1')
    expect((await get(route, '/api/statistics?answer=q99')).status).toBe(404)
    const unknown = (await get(route, '/api/statistics?repository=acme/none')).json as StatisticsReply
    expect(unknown.kind === 'picture' ? unknown.picture.filters.repository : null).toBe('acme/one')
    expect(
      (
        await get(
          createStatisticsRoute(null, () => NOW),
          '/api/statistics'
        )
      ).status
    ).toBe(404)
    expect((await get(route, '/api/statistics', 'POST')).status).toBe(405)
  })

  test('never sends a run summary: only the finished picture', async () => {
    const { service } = setup()
    const answer = await get(
      createStatisticsRoute(service, () => NOW),
      '/api/statistics'
    )
    const text = JSON.stringify(answer.json)
    expect(text).not.toContain('traceId')
    expect(text).not.toContain('roundSummaries')
  })
})
