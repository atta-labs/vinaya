import { afterAll, describe, expect, test } from 'bun:test'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S, traceIdFor } from '@attalabs/vinaya-log-sdk'
import { collectSummaries, type CollectFetch, type CollectServer, listRunIds } from './collect'
import { groupByWorkflow } from './questions'
import { createStatisticsStore } from './store'

const root = mkdtempSync(join(tmpdir(), 'statistics-collect-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let counter = 0

function dirs(): { folder: string; storeDir: string } {
  const base = join(root, `case-${counter++}`)
  const folder = join(base, 'logs')
  mkdirSync(folder, { recursive: true })
  return { folder, storeDir: join(base, 'statistics') }
}

const NS = 1_000_000_000n
const at = (seconds: number): string => (BigInt(seconds) * NS).toString()
const str = (key: string, value: string) => ({ key, value: { stringValue: value } })
const num = (key: string, value: number) => ({ key, value: { intValue: String(value) } })

const sequence = new Map<string, number>()
function stamp(writer: string): (ReturnType<typeof num> | ReturnType<typeof str>)[] {
  const seq = sequence.get(writer) ?? 0
  sequence.set(writer, seq + 1)
  return [num(A.seq, seq), str(A.writerId, writer), str(A.eventId, `${writer}:${seq}`), str(A.provenance, 'governed')]
}

/** The run's started event: its run start. */
function startedDocument(runId: string, writer: string, seconds = 10) {
  return {
    resourceLogs: [
      {
        resource: { attributes: [] },
        scopeLogs: [
          {
            logRecords: [
              {
                eventName: E.runStarted,
                traceId: traceIdFor(runId),
                spanId: 'a'.repeat(16),
                timeUnixNano: at(seconds),
                attributes: [str(A.runId, runId), ...stamp(writer)]
              }
            ]
          }
        ]
      }
    ]
  }
}

/** The run's own span: the run span has arrived. */
function runSpanDocument(runId: string, writer: string, start = 10, end = 20) {
  return {
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [
          {
            spans: [
              {
                name: S.run,
                traceId: traceIdFor(runId),
                spanId: 'a'.repeat(16),
                startTimeUnixNano: at(start),
                endTimeUnixNano: at(end),
                attributes: [str(A.runId, runId), str(A.runOutcome, 'merged'), ...stamp(writer)]
              }
            ]
          }
        ]
      }
    ]
  }
}

/** An event that belongs to a run and says nothing about its start. */
function noiseDocument(runId: string, writer: string) {
  return {
    resourceLogs: [
      {
        resource: { attributes: [] },
        scopeLogs: [
          {
            logRecords: [
              {
                eventName: E.pauseStarted,
                traceId: traceIdFor(runId),
                spanId: 'c'.repeat(16),
                timeUnixNano: at(12),
                attributes: [str(A.pauseWhy, 'waiting'), ...stamp(writer)]
              }
            ]
          }
        ]
      }
    ]
  }
}

/** An event written after the run span ended: a revert of the run's change. */
function revertedDocument(runId: string, writer: string, seconds = 30) {
  return {
    resourceLogs: [
      {
        resource: { attributes: [] },
        scopeLogs: [
          {
            logRecords: [
              {
                eventName: E.changeReverted,
                traceId: traceIdFor(runId),
                spanId: 'a'.repeat(16),
                timeUnixNano: at(seconds),
                attributes: [str(A.runId, runId), str(A.reason, 'broke main'), ...stamp(writer)]
              }
            ]
          }
        ]
      }
    ]
  }
}

/** A \`vinaya\` command's own record, written under a run id of its own. */
function commandDocument(runId: string, writer: string) {
  return {
    resourceLogs: [
      {
        resource: { attributes: [] },
        scopeLogs: [
          {
            logRecords: [
              {
                eventName: E.commandCompleted,
                traceId: traceIdFor(runId),
                spanId: 'b'.repeat(16),
                timeUnixNano: at(40),
                attributes: [str(A.action, 'stats'), str(A.result, 'ok'), ...stamp(writer)]
              }
            ]
          }
        ]
      }
    ]
  }
}

function writeFolderFile(folder: string, runId: string, signal: 'logs' | 'traces', document: unknown, index = 0): void {
  const path = join(folder, `${runId}~w1~${String(index).padStart(12, '0')}.${signal}.jsonl`)
  appendFileSync(path, `${JSON.stringify(document)}\n`)
}

type StoredRecord = { kind: 'span' | 'started'; traceId: string; record: unknown }

/** A fake of the records route (`apps/log-server/specs/server.md` § 5): after, limit, run, and both headers. */
function fakeRoute(options: { pageSize?: number; token?: string } = {}) {
  const records: StoredRecord[] = []
  const requests: { after: number; run: string | null; authorization: string | undefined }[] = []
  let failWith: 'unreachable' | 500 | null = null
  let failRunReads = false
  const fetch: CollectFetch = async (input, init) => {
    const url = new URL(input)
    const after = Number(url.searchParams.get('after'))
    const run = url.searchParams.get('run')
    const headers = (init?.headers ?? {}) as Record<string, string>
    requests.push({ after, run, authorization: headers.authorization })
    if (failWith === 'unreachable') throw new Error('connect ECONNREFUSED')
    if (failWith === 500) return new Response('{"error":"boom"}', { status: 500 })
    if (failRunReads && run !== null) return new Response('{"error":"boom"}', { status: 500 })
    if (headers.authorization !== `Bearer ${options.token ?? 'good'}`) {
      return new Response('{"error":"unauthorized"}', { status: 401 })
    }
    const limit = Math.min(Number(url.searchParams.get('limit')), options.pageSize ?? 1000)
    const matching = records
      .map((stored, index) => ({ stored, seq: index + 1 }))
      .filter(({ stored, seq }) => seq > after && (run === null || stored.traceId === traceIdFor(run)))
      .slice(0, limit)
    const next = matching.at(-1)?.seq ?? after
    return new Response(
      matching
        .map(({ stored, seq }) => `${JSON.stringify({ seq, kind: stored.kind, record: stored.record })}\n`)
        .join(''),
      { headers: { 'vinaya-log-next-after': String(next), 'vinaya-log-last-seq': String(records.length) } }
    )
  }
  return {
    fetch,
    requests,
    add(kind: StoredRecord['kind'], runId: string, record: unknown): void {
      records.push({ kind, traceId: traceIdFor(runId), record })
    },
    failWith(value: 'unreachable' | 500 | null): void {
      failWith = value
    },
    failRunReads(value: boolean): void {
      failRunReads = value
    },
    server(): CollectServer {
      return {
        recordsUrl: 'https://log.example/v1/repos/o/r/otlp/records',
        headers: { authorization: 'Bearer good' },
        fetch,
        credentialVariables: ['VINAYA_LOG_READ_TOKEN']
      }
    }
  }
}

describe('the local copy', () => {
  test('run ids come from the file names, once each', async () => {
    const { folder } = dirs()
    writeFolderFile(folder, 'run-a', 'logs', startedDocument('run-a', 'w1'))
    writeFolderFile(folder, 'run-a', 'traces', runSpanDocument('run-a', 'w1'))
    writeFolderFile(folder, 'run-b', 'logs', startedDocument('run-b', 'w1'))
    writeFileSync(join(folder, 'notes.txt'), 'x')
    expect(await listRunIds(folder)).toEqual(['run-a', 'run-b'])
    expect(await listRunIds(join(folder, 'missing'))).toEqual([])
  })

  test('each run is stored once, and a second collect reads only the unfinished run', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-a', 'logs', startedDocument('run-a', 'w1'))
    writeFolderFile(folder, 'run-a', 'traces', runSpanDocument('run-a', 'w1'))
    writeFolderFile(folder, 'run-b', 'logs', startedDocument('run-b', 'w1'))

    const first = await collectSummaries({ folder, storeDir })
    expect(first).toMatchObject({ runsRead: 2, summariesAdded: 2, unfinished: 1, noRunStart: 0 })
    const store = createStatisticsStore(storeDir)
    expect(await store.traceIds()).toEqual([traceIdFor('run-a'), traceIdFor('run-b')].sort())
    expect((await store.get(traceIdFor('run-a')))?.finished).toBe(true)
    expect((await store.get(traceIdFor('run-b')))?.finished).toBe(false)

    const second = await collectSummaries({ folder, storeDir })
    expect(second).toMatchObject({ runsRead: 1, summariesAdded: 0, unfinished: 1, noRunStart: 0 })
  })

  test('an unfinished summary is replaced when the run is read again finished, and then kept', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-b', 'logs', startedDocument('run-b', 'w1'))
    await collectSummaries({ folder, storeDir })
    writeFolderFile(folder, 'run-b', 'traces', runSpanDocument('run-b', 'w1'))

    const report = await collectSummaries({ folder, storeDir })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 0, unfinished: 0 })
    const stored = await createStatisticsStore(storeDir).get(traceIdFor('run-b'))
    expect(stored?.finished).toBe(true)
    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(0)
  })

  test('a run with no run start is counted and stores nothing', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-c', 'logs', noiseDocument('run-c', 'w1'))
    const report = await collectSummaries({ folder, storeDir })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 0, noRunStart: 1 })
    expect(await createStatisticsStore(storeDir).traceIds()).toEqual([])
  })

  test('a finished run is read again when records arrive after its run span ended, then kept', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-r', 'logs', startedDocument('run-r', 'w1'))
    writeFolderFile(folder, 'run-r', 'traces', runSpanDocument('run-r', 'w1'))
    await collectSummaries({ folder, storeDir })
    const store = createStatisticsStore(storeDir)
    expect((await store.get(traceIdFor('run-r')))?.reverts).toBe(0)

    writeFolderFile(folder, 'run-r', 'logs', revertedDocument('run-r', 'w9'), 1)
    const report = await collectSummaries({ folder, storeDir })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 0, unfinished: 0, noRunStart: 0 })
    expect((await store.get(traceIdFor('run-r')))?.reverts).toBe(1)

    writeFolderFile(folder, 'run-r', 'logs', revertedDocument('run-r', 'w1', 31))
    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(1)
    expect((await store.get(traceIdFor('run-r')))?.reverts).toBe(2)
    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(0)
  })

  test('a finished run whose files were only cleaned away keeps its summary and is not read', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-k', 'logs', startedDocument('run-k', 'w1'))
    writeFolderFile(folder, 'run-k', 'traces', runSpanDocument('run-k', 'w1'))
    await collectSummaries({ folder, storeDir })
    rmSync(join(folder, 'run-k~w1~000000000000.logs.jsonl'))

    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(0)
    const stored = await createStatisticsStore(storeDir).get(traceIdFor('run-k'))
    expect(stored?.finished).toBe(true)
    expect(stored?.startedAt).toEqual({ known: true, value: expect.any(String) })
  })

  test('a run stored finished before its print was kept is not read again from what cleaning left', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-u', 'logs', startedDocument('run-u', 'w1'))
    writeFolderFile(folder, 'run-u', 'traces', runSpanDocument('run-u', 'w1'))
    await collectSummaries({ folder, storeDir })
    // A store from before prints were kept: the summary is there, its print is not.
    rmSync(join(storeDir, 'folder-prints'), { recursive: true, force: true })
    rmSync(join(folder, 'run-u~w1~000000000000.logs.jsonl'))
    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(0)
    expect((await createStatisticsStore(storeDir).get(traceIdFor('run-u')))?.startedAt).toEqual({
      known: true,
      value: expect.any(String)
    })
  })

  test('a finished summary stored without a workflow is read again while its files remain, else it stays', async () => {
    const { folder, storeDir } = dirs()
    for (const id of ['run-w1', 'run-w2']) {
      writeFolderFile(folder, id, 'logs', startedDocument(id, 'w1'))
      writeFolderFile(folder, id, 'traces', runSpanDocument(id, 'w1'))
    }
    await collectSummaries({ folder, storeDir })
    const store = createStatisticsStore(storeDir)
    for (const id of ['run-w1', 'run-w2']) {
      const stored = (await store.get(traceIdFor(id))) as unknown as Record<string, unknown>
      expect(stored.workflow).toBe('vinaya-loop')
      const { workflow: _gone, ...old } = stored
      await store.put(old as never, { replaceFinished: true })
      expect((await store.get(traceIdFor(id)))?.workflow).toBeUndefined()
    }
    // The folder print is unchanged, yet the summary without a workflow is read again.
    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(2)
    expect((await store.get(traceIdFor('run-w1')))?.workflow).toBe('vinaya-loop')
    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(0)

    // A run whose files are gone is not read: its summary stays without one, and the questions count it as unrecorded.
    const stored = (await store.get(traceIdFor('run-w2'))) as unknown as Record<string, unknown>
    const { workflow: _gone, ...old } = stored
    await store.put(old as never, { replaceFinished: true })
    rmSync(join(folder, 'run-w2~w1~000000000000.logs.jsonl'))
    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(0)
    const kept = await store.get(traceIdFor('run-w2'))
    expect(kept?.workflow).toBeUndefined()
    expect([...groupByWorkflow([kept as never]).keys()]).toEqual(['unrecorded'])
  })

  test('a run id holding only command records is not a run', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'cmd-1', 'logs', commandDocument('cmd-1', 'w1'))
    writeFolderFile(folder, 'cmd-2', 'logs', commandDocument('cmd-2', 'w1'))
    writeFolderFile(folder, 'run-a', 'logs', startedDocument('run-a', 'w1'))
    const report = await collectSummaries({ folder, storeDir })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 1, noRunStart: 0 })
    expect(await createStatisticsStore(storeDir).traceIds()).toEqual([traceIdFor('run-a')])
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 1, noRunStart: 0 })
  })

  test('the store sits beside, never inside, the local-copy folder', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-a', 'logs', startedDocument('run-a', 'w1'))
    await collectSummaries({ folder, storeDir })
    expect(readdirSync(folder)).toEqual(['run-a~w1~000000000000.logs.jsonl'])
  })
})

describe('the Log server', () => {
  test('a run is read whole through the run filter, across pages, and stored once', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute({ pageSize: 2 })
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    for (let i = 0; i < 4; i++) route.add('started', 'run-a', noiseDocument('run-a', 'w2'))
    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))

    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 1, unfinished: 0, noRunStart: 0 })
    expect(report.server).toEqual({ state: 'read', after: 6 })
    const reads = route.requests.filter((request) => request.run === 'run-a')
    expect(reads.map((request) => request.after)).toEqual([0, 2, 4, 6])
    const stored = await createStatisticsStore(storeDir).get(traceIdFor('run-a'))
    expect(stored?.finished).toBe(true)
  })

  test('a second collect with nothing new asks only after the saved position and stores nothing', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))
    await collectSummaries({ folder, storeDir, server: route.server() })
    route.requests.length = 0

    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 0, summariesAdded: 0, unfinished: 0 })
    expect(route.requests).toEqual([{ after: 2, run: null, authorization: 'Bearer good' }])
  })

  test('a run whose span has not arrived is pending and read again until it finishes', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    const first = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(first).toMatchObject({ runsRead: 1, summariesAdded: 1, unfinished: 1 })
    const store = createStatisticsStore(storeDir)
    expect(await store.position()).toMatchObject({ after: 1, pending: ['run-a'] })

    const again = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(again).toMatchObject({ runsRead: 1, summariesAdded: 0, unfinished: 1 })
    expect(route.requests.at(-1)).toMatchObject({ run: 'run-a' })

    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))
    const done = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(done).toMatchObject({ runsRead: 1, summariesAdded: 0, unfinished: 0 })
    expect((await store.get(traceIdFor('run-a')))?.finished).toBe(true)
    expect(await store.position()).toMatchObject({ after: 2, pending: [] })
  })

  test('a run read from the folder and the server is stored once', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-a', 'logs', startedDocument('run-a', 'w2'))
    writeFolderFile(folder, 'run-a', 'traces', runSpanDocument('run-a', 'w2'))
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))

    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 1 })
    expect(await createStatisticsStore(storeDir).traceIds()).toEqual([traceIdFor('run-a')])
    expect(route.requests.some((request) => request.run !== null)).toBe(false)
  })

  test('a trace whose run start never arrived is counted and stores nothing', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-x', noiseDocument('run-x', 'w2'))
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 0, summariesAdded: 0, noRunStart: 1 })
    expect(report.server).toEqual({ state: 'read', after: 1 })
  })

  test('a record of a finished run that arrives on a later page reads that run again', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))
    await collectSummaries({ folder, storeDir, server: route.server() })
    const store = createStatisticsStore(storeDir)
    expect((await store.get(traceIdFor('run-a')))?.reverts).toBe(0)

    route.add('started', 'run-a', revertedDocument('run-a', 'w3'))
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 0, unfinished: 0, noRunStart: 0 })
    expect(report.server).toEqual({ state: 'read', after: 3 })
    expect((await store.get(traceIdFor('run-a')))?.reverts).toBe(1)
    expect(await store.position()).toMatchObject({ after: 3, pending: [] })

    route.requests.length = 0
    expect((await collectSummaries({ folder, storeDir, server: route.server() })).runsRead).toBe(0)
    expect(route.requests).toEqual([{ after: 3, run: null, authorization: 'Bearer good' }])
  })

  test('a trace holding only command records is not counted', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'cmd-1', commandDocument('cmd-1', 'w2'))
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 1, noRunStart: 0 })
    expect(report.server).toEqual({ state: 'read', after: 3 })
  })

  test('a server emptied behind the saved position is read from the start', async () => {
    const { folder, storeDir } = dirs()
    await createStatisticsStore(storeDir).savePosition({
      route: 'https://log.example/v1/repos/o/r/otlp/records',
      after: 50,
      pending: []
    })
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ summariesAdded: 1 })
    expect(report.server).toEqual({ state: 'read', after: 2 })
  })
})

describe('a server that fails', () => {
  async function seeded() {
    const paths = dirs()
    writeFolderFile(paths.folder, 'run-f', 'logs', startedDocument('run-f', 'w1'))
    writeFolderFile(paths.folder, 'run-f', 'traces', runSpanDocument('run-f', 'w1'))
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))
    return { ...paths, route }
  }

  test('a refused credential names the variable, never a value, and leaves the position as it was', async () => {
    const { folder, storeDir, route } = await seeded()
    const store = createStatisticsStore(storeDir)
    await store.savePosition({ route: route.server().recordsUrl, after: 0, pending: [] })
    const server = { ...route.server(), headers: { authorization: 'Bearer secret-value-123' } }

    const report = await collectSummaries({ folder, storeDir, server })
    expect(report.server).toMatchObject({ state: 'failed', kind: 'credential' })
    expect(JSON.stringify(report)).toContain('VINAYA_LOG_READ_TOKEN')
    expect(JSON.stringify(report)).not.toContain('secret-value-123')
    expect(await store.traceIds()).toEqual([traceIdFor('run-f')])
    expect(await store.position()).toEqual({ route: server.recordsUrl, after: 0, pending: [] })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 1 })
  })

  test('an unreachable server and an error answer leave the store and position as they were', async () => {
    for (const failure of ['unreachable', 500] as const) {
      const { folder, storeDir, route } = await seeded()
      route.failWith(failure)
      const report = await collectSummaries({ folder, storeDir, server: route.server() })
      expect(report.server).toMatchObject({ state: 'failed', kind: failure === 500 ? 'server-error' : 'unreachable' })
      const store = createStatisticsStore(storeDir)
      expect(await store.traceIds()).toEqual([traceIdFor('run-f')])
      expect(await store.position()).toBeNull()
    }
  })

  test('a failure while reading one run stores none of that stretch and does not move the position', async () => {
    const { folder, storeDir, route } = await seeded()
    route.failRunReads(true)
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report.server).toMatchObject({ state: 'failed', kind: 'server-error' })
    const store = createStatisticsStore(storeDir)
    expect(await store.traceIds()).toEqual([traceIdFor('run-f')])
    expect(await store.position()).toBeNull()

    route.failRunReads(false)
    const retried = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(retried.server).toEqual({ state: 'read', after: 2 })
    expect(await store.traceIds()).toHaveLength(2)
  })
})
