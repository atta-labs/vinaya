import { afterAll, describe, expect, test } from 'bun:test'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import {
  collectSummaries,
  type CollectFetch,
  type CollectServer,
  listRunIds,
  MAX_PAGES,
  readRunRecords,
  STRETCH_PAGES
} from './collect'
import { groupByWorkflow } from './questions'
import { createStatisticsStore, type FindingRecord } from './store'
import { type RunSummary, SUMMARY_VERSION } from './summary'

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

/** One seat's agent span under the run span: what a summary built from the sweep's records alone loses. */
function agentSpanDocument(runId: string, writer: string) {
  return {
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [
          {
            spans: [
              {
                name: `${S.agent} developer`,
                traceId: traceIdFor(runId),
                spanId: 'd'.repeat(16),
                parentSpanId: 'a'.repeat(16),
                startTimeUnixNano: at(11),
                endTimeUnixNano: at(15),
                attributes: [str(A.agentName, 'developer'), ...stamp(writer)]
              }
            ]
          }
        ]
      }
    ]
  }
}

/** The sweep's end of a run: its run span written whole, with no started event and no agent span. */
function sweptSpanDocument(runId: string, writer: string) {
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
                startTimeUnixNano: at(10),
                endTimeUnixNano: at(90),
                attributes: [
                  str(A.runId, runId),
                  str(A.runOutcome, 'stopped'),
                  str(A.actor, 'sweep'),
                  str(A.reason, 'quiet'),
                  ...stamp(writer)
                ]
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

  test('a run with no run start is read again only when its files change', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-n', 'logs', noiseDocument('run-n', 'w1'))
    writeFolderFile(folder, 'cmd-1', 'logs', commandDocument('cmd-1', 'w1'))
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 1, noRunStart: 1 })
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 0, noRunStart: 0 })
    writeFolderFile(folder, 'run-n', 'logs', noiseDocument('run-n', 'w1'), 1)
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 1, noRunStart: 1 })
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 0, noRunStart: 0 })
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

  test('an older summary is built again from its folder only when the folder still holds all it says', async () => {
    const { folder, storeDir } = dirs()
    for (const runId of ['run-whole', 'run-less']) {
      writeFolderFile(folder, runId, 'logs', startedDocument(runId, 'w1'))
      writeFolderFile(folder, runId, 'traces', runSpanDocument(runId, 'w1'))
    }
    await collectSummaries({ folder, storeDir })
    const store = createStatisticsStore(storeDir)
    const age = async (runId: string, extra: Partial<RunSummary>) => {
      const stored = (await store.get(traceIdFor(runId))) as RunSummary
      await store.put({ ...stored, ...extra, summaryVersion: SUMMARY_VERSION - 1 }, { replaceFinished: true })
    }
    await age('run-whole', {})
    // A fact the files no longer give: a read of them would lose it.
    await age('run-less', { reverts: 1 })

    await collectSummaries({ folder, storeDir })
    expect((await store.get(traceIdFor('run-whole')))?.summaryVersion).toBe(SUMMARY_VERSION)
    expect(await store.get(traceIdFor('run-less'))).toMatchObject({ reverts: 1, summaryVersion: SUMMARY_VERSION - 1 })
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

  test('an unfinished run without news keeps its summary and stays pending without a run request', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    const first = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(first).toMatchObject({ runsRead: 1, summariesAdded: 1, unfinished: 1 })
    const store = createStatisticsStore(storeDir)
    expect(await store.position()).toMatchObject({ after: 1, pending: ['run-a'] })
    const summary = await store.get(traceIdFor('run-a'))
    route.requests.length = 0

    const again = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(again).toMatchObject({ runsRead: 0, summariesAdded: 0, unfinished: 0 })
    expect(route.requests).toEqual([{ after: 1, run: null, authorization: 'Bearer good' }])
    expect(await store.get(traceIdFor('run-a'))).toEqual(summary)
    expect(await store.position()).toMatchObject({ after: 1, pending: ['run-a'] })
  })

  test('an unfinished run without news is read when its end arrives after a skipped collect', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    const options = { folder, storeDir, server: route.server() }
    await collectSummaries(options)
    await collectSummaries(options)
    route.requests.length = 0

    route.add('span', 'run-a', runSpanDocument('run-a', 'w2'))
    const done = await collectSummaries(options)
    expect(done).toMatchObject({ runsRead: 1, summariesAdded: 0, unfinished: 0 })
    expect(route.requests).toContainEqual({ after: 0, run: 'run-a', authorization: 'Bearer good' })
    const store = createStatisticsStore(storeDir)
    expect((await store.get(traceIdFor('run-a')))?.finished).toBe(true)
    expect(await store.position()).toMatchObject({ after: 2, pending: [] })
  })

  test('an unfinished run without news stays pending beside a run read after a new event', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    const server = route.server()
    route.add('started', 'run-a', startedDocument('run-a', 'w2'))
    route.add('started', 'run-b', startedDocument('run-b', 'w2'))
    await collectSummaries({ folder, storeDir, server })
    route.add('started', 'run-b', noiseDocument('run-b', 'w2'))
    route.requests.length = 0

    const report = await collectSummaries({ folder, storeDir, server })

    expect(report).toMatchObject({ runsRead: 1, unfinished: 1 })
    expect(route.requests.filter((request) => request.after === 0).map((request) => request.run)).toEqual(['run-b'])
    const store = createStatisticsStore(storeDir)
    expect(await store.position()).toMatchObject({ after: 3, pending: ['run-a', 'run-b'] })
    expect((await store.get(traceIdFor('run-b')))?.pauses).toBe(1)
  })

  test('a reset server can answer without a summary and the unfinished run stays pending', async () => {
    const { folder, storeDir } = dirs()
    const original = fakeRoute()
    original.add('started', 'run-a', startedDocument('run-a', 'w2'))
    original.add('span', 'run-a', agentSpanDocument('run-a', 'w2'))
    await collectSummaries({ folder, storeDir, server: original.server() })
    const store = createStatisticsStore(storeDir)
    const traceId = traceIdFor('run-a')
    const summary = await store.get(traceId)
    const reset = fakeRoute()
    reset.add('started', 'run-a', noiseDocument('run-a', 'w3'))
    const options = { folder, storeDir, server: reset.server() }

    const report = await collectSummaries(options)
    expect(report).toMatchObject({ runsRead: 1, server: { state: 'read', after: 1 } })
    expect(await store.get(traceId)).toEqual(summary)
    expect(await store.position()).toMatchObject({ after: 1, pending: ['run-a'] })

    reset.add('started', 'run-a', startedDocument('run-a', 'w3'))
    reset.add('span', 'run-a', runSpanDocument('run-a', 'w3'))
    await collectSummaries(options)
    expect((await store.get(traceId))?.finished).toBe(true)
    expect(await store.position()).toMatchObject({ after: 3, pending: [] })
  })

  function pendingWithLocalStart() {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    const server = route.server()
    const start = startedDocument('run-a', 'w1')
    writeFolderFile(folder, 'run-a', 'logs', start)
    route.add('started', 'run-a', start)
    route.add('span', 'run-a', agentSpanDocument('run-a', 'w2'))
    const store = createStatisticsStore(storeDir)
    return { folder, storeDir, route, server, store, traceId: traceIdFor('run-a') }
  }

  test('an unfinished run without news is read when its summary is missing despite a local start', async () => {
    const { folder, storeDir, route, server, store, traceId } = pendingWithLocalStart()
    await store.savePosition({ route: server.recordsUrl, after: 2, pending: ['run-a'] })

    await collectSummaries({ folder, storeDir, server })

    expect(route.requests).toContainEqual({ after: 0, run: 'run-a', authorization: 'Bearer good' })
    expect(await store.get(traceId)).toMatchObject({
      summaryVersion: SUMMARY_VERSION,
      agentClockMs: { known: true, value: 4000 }
    })
    expect(await store.position()).toMatchObject({ after: 2, pending: ['run-a'] })
  })

  test('an unfinished run without news is read when its summary version is older despite a local start', async () => {
    const { folder, storeDir, route, server, store, traceId } = pendingWithLocalStart()
    await collectSummaries({ folder, storeDir, server })
    const current = (await store.get(traceId)) as RunSummary
    await store.put({ ...current, summaryVersion: SUMMARY_VERSION - 1 })
    route.requests.length = 0

    await collectSummaries({ folder, storeDir, server })

    expect(route.requests).toContainEqual({ after: 0, run: 'run-a', authorization: 'Bearer good' })
    expect(await store.get(traceId)).toEqual(current)
    expect(await store.position()).toMatchObject({ after: 2, pending: ['run-a'] })
  })

  test.each(['with the server', 'offline', 'with the server unreachable'])(
    'an unfinished run without news keeps its server summary when collected %s',
    async (mode) => {
      const { folder, storeDir, route, server, store, traceId } = pendingWithLocalStart()
      await collectSummaries({ folder, storeDir, server })
      const summary = await store.get(traceId)
      expect(summary?.agentClockMs).toEqual({ known: true, value: 4000 })
      const position = await store.position()
      route.requests.length = 0
      if (mode === 'with the server unreachable') route.failWith('unreachable')

      const report = await collectSummaries(mode === 'offline' ? { folder, storeDir } : { folder, storeDir, server })

      expect(await store.get(traceId)).toEqual(summary)
      expect(await store.position()).toEqual(position)
      expect(route.requests).toEqual(mode === 'offline' ? [] : [{ after: 2, run: null, authorization: 'Bearer good' }])
      if (mode === 'with the server unreachable') expect(report.server).toMatchObject({ state: 'failed' })
      if (mode === 'offline') {
        await collectSummaries({ folder, storeDir, server })
        expect(route.requests).toEqual([{ after: 2, run: null, authorization: 'Bearer good' }])
        expect(await store.get(traceId)).toEqual(summary)
      }
    }
  )

  test('a route switch preserves the former server summary across later collects', async () => {
    const { folder, storeDir, server, store, traceId } = pendingWithLocalStart()
    await collectSummaries({ folder, storeDir, server })
    const summary = await store.get(traceId)
    expect(summary?.agentClockMs).toEqual({ known: true, value: 4000 })

    const replacement = fakeRoute()
    replacement.add('started', 'run-b', startedDocument('run-b', 'w3'))
    const nextServer = { ...replacement.server(), recordsUrl: 'https://other.example/v1/repos/o/r/otlp/records' }
    const options = { folder, storeDir, server: nextServer }
    await collectSummaries(options)
    expect(replacement.requests[0]).toMatchObject({ after: 0, run: null })
    expect(replacement.requests.some((request) => request.run === 'run-a')).toBe(false)
    expect(await store.position()).toMatchObject({ route: nextServer.recordsUrl, after: 1, pending: ['run-b'] })
    expect(await store.get(traceId)).toEqual(summary)

    await collectSummaries({ folder, storeDir })
    expect(await store.get(traceId)).toEqual(summary)

    replacement.requests.length = 0
    await collectSummaries(options)
    expect(replacement.requests).toEqual([{ after: 1, run: null, authorization: 'Bearer good' }])
    expect(await store.get(traceId)).toEqual(summary)
    expect(await store.position()).toMatchObject({ pending: ['run-b'], pendingFromOtherRoutes: ['run-a'] })

    writeFolderFile(folder, 'run-a', 'traces', runSpanDocument('run-a', 'w1'))
    await collectSummaries(options)
    expect((await store.get(traceId))?.finished).toBe(true)
    expect((await store.position())?.pendingFromOtherRoutes).toBeUndefined()
  })

  test('an unfinished run without news leaves pending when the local copy finishes it', async () => {
    const { folder, storeDir, route, server, store, traceId } = pendingWithLocalStart()
    await collectSummaries({ folder, storeDir, server })
    writeFolderFile(folder, 'run-a', 'traces', runSpanDocument('run-a', 'w1'))
    route.requests.length = 0

    await collectSummaries({ folder, storeDir })
    expect((await store.get(traceId))?.finished).toBe(true)
    await collectSummaries({ folder, storeDir, server })
    expect(route.requests).toEqual([{ after: 2, run: null, authorization: 'Bearer good' }])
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

describe('a summary is never replaced by part of its run', () => {
  /** A run the server holds whole: its start, one seat's agent span and its run span. */
  function wholeOnServer(route: ReturnType<typeof fakeRoute>, runId: string): void {
    route.add('started', runId, startedDocument(runId, 'w2'))
    route.add('span', runId, agentSpanDocument(runId, 'w2'))
    route.add('span', runId, runSpanDocument(runId, 'w2'))
  }

  test('a finished run whose folder holds only the sweep records keeps its full stored summary', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    wholeOnServer(route, 'run-s')
    await collectSummaries({ folder, storeDir, server: route.server() })
    const store = createStatisticsStore(storeDir)
    const full = await store.get(traceIdFor('run-s'))
    expect(full?.finished).toBe(true)
    expect(full?.seats.map((seat) => seat.seat)).toEqual(['developer'])

    // The sweep's end lands in the folder; the print is kept, then a later record of the run arrives beside it.
    writeFolderFile(folder, 'run-s', 'traces', sweptSpanDocument('run-s', 'sweep'))
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 0 })
    writeFolderFile(folder, 'run-s', 'logs', revertedDocument('run-s', 'sweep'), 1)
    const local = await collectSummaries({ folder, storeDir })
    expect(local).toMatchObject({ runsRead: 1, summariesAdded: 0, noRunStart: 0 })
    expect(await store.get(traceIdFor('run-s'))).toEqual(full)

    // With its print kept, the same part is not opened again, with or without the server.
    expect(await collectSummaries({ folder, storeDir, server: route.server() })).toMatchObject({ runsRead: 0 })
    expect(await store.get(traceIdFor('run-s'))).toEqual(full)
  })

  test('a summary stored without a workflow is not read again from a folder holding only the sweep records', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    wholeOnServer(route, 'run-o')
    await collectSummaries({ folder, storeDir, server: route.server() })
    const store = createStatisticsStore(storeDir)
    const { workflow: _gone, ...old } = (await store.get(traceIdFor('run-o'))) as RunSummary
    await store.put(old, { replaceFinished: true })

    writeFolderFile(folder, 'run-o', 'traces', sweptSpanDocument('run-o', 'sweep'))
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 1, summariesAdded: 0 })
    expect(await store.get(traceIdFor('run-o'))).toEqual(old)
  })

  test('an unfinished run the sweep closed in the folder is rebuilt whole from the server, never from the folder', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-p', startedDocument('run-p', 'w2'))
    route.add('span', 'run-p', agentSpanDocument('run-p', 'w2'))
    await collectSummaries({ folder, storeDir, server: route.server() })
    const store = createStatisticsStore(storeDir)
    const open = await store.get(traceIdFor('run-p'))
    expect(open?.finished).toBe(false)

    // The sweep writes the run's end into the local copy alone: without a server, the open summary stays.
    writeFolderFile(folder, 'run-p', 'traces', sweptSpanDocument('run-p', 'sweep'))
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 1, summariesAdded: 0 })
    expect(await store.get(traceIdFor('run-p'))).toEqual(open)

    // Once the local copy is sent, the server read rebuilds the run whole.
    route.add('span', 'run-p', sweptSpanDocument('run-p', 'sweep'))
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ summariesAdded: 0, unfinished: 0 })
    const closed = await store.get(traceIdFor('run-p'))
    expect(closed?.finished).toBe(true)
    expect(closed?.sweptBecause).toBe('quiet')
    expect(closed?.seats.map((seat) => seat.seat)).toEqual(['developer'])
  })

  test('a run with no stored summary and no server is still summarized from its folder', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-n', 'traces', sweptSpanDocument('run-n', 'sweep'))
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 1, summariesAdded: 1 })
    expect((await createStatisticsStore(storeDir).get(traceIdFor('run-n')))?.finished).toBe(true)
  })
})

describe('the summary version', () => {
  /** Stores the run whole from the server, then replaces it with an older summary. */
  async function outdated(version: number | null = 8) {
    const paths = dirs()
    const route = fakeRoute()
    route.add('started', 'run-v', startedDocument('run-v', 'w2'))
    route.add('span', 'run-v', agentSpanDocument('run-v', 'w2'))
    route.add('span', 'run-v', runSpanDocument('run-v', 'w2'))
    await collectSummaries({ ...paths, server: route.server() })
    const store = createStatisticsStore(paths.storeDir)
    const current = await store.get(traceIdFor('run-v'))
    expect(current?.summaryVersion).toBe(SUMMARY_VERSION)
    const { summaryVersion: _currentVersion, ...rest } = current as RunSummary
    const old = version === null ? rest : { ...rest, summaryVersion: version }
    await store.put(old, { replaceFinished: true })
    expect(await store.get(traceIdFor('run-v'))).toEqual(old)
    return { ...paths, route, store, current, old }
  }

  test('every stored summary records the version it was built with', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-a', 'logs', startedDocument('run-a', 'w1'))
    await collectSummaries({ folder, storeDir })
    expect((await createStatisticsStore(storeDir).get(traceIdFor('run-a')))?.summaryVersion).toBe(SUMMARY_VERSION)
  })

  test.each([9, 8, null])('a stored summary with version %s is rebuilt once from the server', async (version) => {
    const { folder, storeDir, route, store, current } = await outdated(version)
    route.requests.length = 0
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 0, unfinished: 0, noRunStart: 0 })
    expect(route.requests.filter((request) => request.run === 'run-v').map((request) => request.after)).toEqual([0, 3])
    expect(await store.get(traceIdFor('run-v'))).toEqual(current)

    route.requests.length = 0
    expect((await collectSummaries({ folder, storeDir, server: route.server() })).runsRead).toBe(0)
    expect(route.requests).toEqual([{ after: 3, run: null, authorization: 'Bearer good' }])
  })

  test('without a server an older summary is not read again for its version', async () => {
    const { folder, storeDir, store, old } = await outdated()
    expect((await collectSummaries({ folder, storeDir })).runsRead).toBe(0)
    expect(await store.get(traceIdFor('run-v'))).toEqual(old)
  })

  test('with the server refusing, the older summary stays and is read again by a later collect', async () => {
    const { folder, storeDir, route, store, current, old } = await outdated()
    const position = await store.position()
    for (const refuse of ['run reads', 'unreachable', 'credential'] as const) {
      route.failRunReads(refuse === 'run reads')
      route.failWith(refuse === 'unreachable' ? 'unreachable' : null)
      const server =
        refuse === 'credential' ? { ...route.server(), headers: { authorization: 'Bearer wrong' } } : route.server()
      const report = await collectSummaries({ folder, storeDir, server })
      expect(report.server).toMatchObject({ state: 'failed' })
      expect(await store.get(traceIdFor('run-v'))).toEqual(old)
      expect(await store.position()).toEqual(position)
    }

    route.failRunReads(false)
    route.failWith(null)
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 0 })
    expect(await store.get(traceIdFor('run-v'))).toEqual(current)
  })

  test('a server holding only part of an older run leaves its summary as stored', async () => {
    const { folder, storeDir, store, old } = await outdated()
    const partial = fakeRoute()
    partial.add('span', 'run-v', sweptSpanDocument('run-v', 'sweep'))
    const report = await collectSummaries({ folder, storeDir, server: partial.server() })
    expect(report).toMatchObject({ summariesAdded: 0 })
    expect(await store.get(traceIdFor('run-v'))).toEqual(old)

    // Answered without a whole run, it is not asked for again while nothing new of it arrives.
    partial.requests.length = 0
    expect(await collectSummaries({ folder, storeDir, server: partial.server() })).toMatchObject({ runsRead: 0 })
    expect(partial.requests).toEqual([{ after: 1, run: null, authorization: 'Bearer good' }])
    expect(await store.get(traceIdFor('run-v'))).toEqual(old)

    // Its start arrives: it is read again whole and replaced at the current version.
    partial.add('started', 'run-v', startedDocument('run-v', 'w2'))
    partial.add('span', 'run-v', agentSpanDocument('run-v', 'w2'))
    expect(await collectSummaries({ folder, storeDir, server: partial.server() })).toMatchObject({
      runsRead: 1,
      summariesAdded: 0
    })
    const rebuilt = await store.get(traceIdFor('run-v'))
    expect(rebuilt?.summaryVersion).toBe(SUMMARY_VERSION)
    expect(rebuilt?.seats.map((seat) => seat.seat)).toEqual(['developer'])
    expect((await store.position())?.unavailable).toBeUndefined()
  })
})

/** One event of a batch, written under the batch's id as its run id. */
function batchDocument(
  batchId: string,
  writer: string,
  name: string,
  extra: ReturnType<typeof str>[] = [],
  seconds = 10
) {
  return {
    resourceLogs: [
      {
        resource: { attributes: [] },
        scopeLogs: [
          {
            logRecords: [
              {
                eventName: name,
                traceId: traceIdFor(batchId),
                spanId: 'a'.repeat(16),
                timeUnixNano: at(seconds),
                attributes: [
                  str(A.runId, batchId),
                  str(A.batchId, batchId),
                  str(A.batchTranche, 'demo-v1'),
                  ...extra,
                  ...stamp(writer)
                ]
              }
            ]
          }
        ]
      }
    ]
  }
}

const waitingOn = (check: string) => [str(A.batchTaskNumber, '1'), str(A.reason, `check ${check} is queued`)]

describe('batches', () => {
  async function namesOf(storeDir: string): Promise<string[]> {
    return (await createStatisticsStore(storeDir).batches()).flatMap((batch) => batch.heldBack.map((hold) => hold.name))
  }

  test('a batch in the folder is kept once, updated by a later event, and is no run', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'run-a', 'logs', startedDocument('run-a', 'w2'))
    writeFolderFile(folder, 'run-a', 'traces', runSpanDocument('run-a', 'w2'))
    writeFolderFile(folder, 'batch-a', 'logs', batchDocument('batch-a', 'b1', E.batchStarted))
    writeFolderFile(folder, 'batch-a', 'logs', batchDocument('batch-a', 'b2', E.batchTaskWaiting, waitingOn('one')), 1)

    const report = await collectSummaries({ folder, storeDir })
    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 1, unfinished: 0, noRunStart: 0 })
    const store = createStatisticsStore(storeDir)
    expect(await store.traceIds()).toEqual([traceIdFor('run-a')])
    expect(await namesOf(storeDir)).toEqual(['one'])

    writeFolderFile(folder, 'batch-a', 'logs', batchDocument('batch-a', 'b3', E.batchTaskWaiting, waitingOn('two')), 2)
    expect(await collectSummaries({ folder, storeDir })).toMatchObject({ runsRead: 0, noRunStart: 0 })
    expect(await store.batches()).toHaveLength(1)
    expect(await namesOf(storeDir)).toEqual(['one', 'two'])

    // The folder's cleaning removed an older file: what it said stays.
    rmSync(join(folder, 'batch-a~w1~000000000001.logs.jsonl'))
    writeFolderFile(
      folder,
      'batch-a',
      'logs',
      batchDocument('batch-a', 'b4', E.batchTaskWaiting, waitingOn('three')),
      3
    )
    await collectSummaries({ folder, storeDir })
    expect(await namesOf(storeDir)).toEqual(['one', 'two', 'three'])
  })

  test('a batch whose print was saved before batches were read is opened once more', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'batch-a', 'logs', batchDocument('batch-a', 'b5', E.batchStarted))
    const name = 'batch-a~w1~000000000000.logs.jsonl'
    const info = statSync(join(folder, name))
    const store = createStatisticsStore(storeDir)
    await store.saveFolderPrint(traceIdFor('batch-a'), [{ name, size: info.size, mtimeMs: info.mtimeMs }])

    await collectSummaries({ folder, storeDir })
    expect(await store.batches()).toHaveLength(1)
  })

  test('a batch on the server is read whole by its run filter and read again on its next event', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute({ pageSize: 1 })
    route.add('started', 'batch-s', batchDocument('batch-s', 's1', E.batchStarted))
    route.add('started', 'batch-s', batchDocument('batch-s', 's2', E.batchTaskWaiting, waitingOn('one')))

    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect(report).toMatchObject({ runsRead: 0, summariesAdded: 0, noRunStart: 0 })
    expect(route.requests.some((request) => request.run === 'batch-s')).toBe(true)
    expect(await namesOf(storeDir)).toEqual(['one'])

    route.add('started', 'batch-s', batchDocument('batch-s', 's3', E.batchCompleted, [], 90))
    await collectSummaries({ folder, storeDir, server: route.server() })
    const batches = await createStatisticsStore(storeDir).batches()
    expect(batches).toHaveLength(1)
    expect(batches[0]?.endedAt.known).toBe(true)
    expect(await createStatisticsStore(storeDir).traceIds()).toEqual([])
  })

  test('a batch in both sources is kept once, each event counted once', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    const refused = batchDocument('batch-b', 'r1', E.batchStartRefused, [str(A.reason, 'Task 1 (Issue #7): timeout')])
    writeFolderFile(folder, 'batch-b', 'logs', refused)
    route.add('started', 'batch-b', refused)

    await collectSummaries({ folder, storeDir, server: route.server() })
    const batches = await createStatisticsStore(storeDir).batches()
    expect(batches.map((batch) => batch.refusedStarts)).toEqual([{ timeout: { refusals: 1, tasks: ['1'] } }])
  })

  test('an unreadable stored batch summary is left out, and a later read replaces it', async () => {
    const { folder, storeDir } = dirs()
    mkdirSync(join(storeDir, 'batches'), { recursive: true })
    writeFileSync(join(storeDir, 'batches', `${traceIdFor('batch-a')}.json`), '{"facts":')
    const store = createStatisticsStore(storeDir)
    expect(await store.batches()).toEqual([])

    writeFolderFile(folder, 'batch-a', 'logs', batchDocument('batch-a', 'u1', E.batchStarted))
    await collectSummaries({ folder, storeDir })
    expect(await store.batches()).toHaveLength(1)
  })
})

describe('refused starts are collected', () => {
  function startDocument(runId: string, writer: string, build = false) {
    const document = commandDocument(runId, writer)
    const record = document.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!
    record.attributes = [
      str(A.action, build ? 'plan_build' : 'task_start'),
      str(A.target, build ? 'export-lists-v1' : 'issue:41'),
      str(A.result, 'refused'),
      str(A.errorType, build ? 'approval_held' : 'task_held'),
      ...stamp(writer)
    ]
    return document
  }
  test('a record of a build survives collection from both sources and reopening the store', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    const document = startDocument('build-a', 'ba', true)
    writeFolderFile(folder, 'build-a', 'logs', document)
    route.add('started', 'build-a', document)
    const collect = () => collectSummaries({ folder, storeDir, server: route.server() })
    const stored = () => createStatisticsStore(storeDir).starts()
    const report = await collect()
    expect([report.runsRead, report.summariesAdded, report.noRunStart]).toEqual([0, 0, 0])
    const kept = await stored()
    expect(kept).toMatchObject([
      { action: 'plan_build', target: 'export-lists-v1', result: 'refused', kind: 'approval_held' }
    ])
    await collect()
    expect(await stored()).toEqual(kept)
  })
  test('a record found in the folder and on the server is kept once, and a second collect adds nothing', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    const document = startDocument('start-a', 'sa')
    writeFolderFile(folder, 'start-a', 'logs', document)
    route.add('started', 'start-a', document)
    await collectSummaries({ folder, storeDir, server: route.server() })
    const store = createStatisticsStore(storeDir)
    const kept = await store.starts()
    expect(kept).toMatchObject([{ action: 'task_start', target: 'issue:41', result: 'refused', kind: 'task_held' }])
    await collectSummaries({ folder, storeDir, server: route.server() })
    expect(await store.starts()).toEqual(kept)
  })

  test('a record only the server holds is kept', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'start-b', startDocument('start-b', 'sb'))
    await collectSummaries({ folder, storeDir, server: route.server() })
    expect(await createStatisticsStore(storeDir).starts()).toHaveLength(1)
  })

  test('a folder with only such records gives no run summary', async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'start-c', 'logs', startDocument('start-c', 'sc'))
    const report = await collectSummaries({ folder, storeDir })
    expect([report.runsRead, report.summariesAdded, report.noRunStart]).toEqual([0, 0, 0])
    expect(await createStatisticsStore(storeDir).traceIds()).toEqual([])
  })

  test("a command's own end record is not kept", async () => {
    const { folder, storeDir } = dirs()
    writeFolderFile(folder, 'command-d', 'logs', commandDocument('command-d', 'sd'))
    await collectSummaries({ folder, storeDir })
    expect(await createStatisticsStore(storeDir).starts()).toEqual([])
  })
})

describe('judgements, proposals and decisions are collected', () => {
  const FINDING = { kind: 'pause', key: 'pause:usage-limit' }
  type Part = ReturnType<typeof str> | ReturnType<typeof num>

  function findingDocument(runId: string, writer: string, eventName: string, attributes: Part[]) {
    const document = commandDocument(runId, writer)
    const record = document.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!
    record.eventName = eventName as typeof record.eventName
    record.attributes = [...attributes, ...stamp(writer)]
    return document
  }
  const judgement = (runId: string, writer: string) =>
    findingDocument(runId, writer, E.findingJudged, [
      str(A.findingKind, FINDING.kind),
      str(A.findingKey, FINDING.key),
      str(A.findingAspect, 'state'),
      str(A.findingValue, 'fixed'),
      num(A.findingIssue, 41),
      str(A.proposalId, 'p-1'),
      str(A.actor, 'Ada'),
      str(A.reason, 'the change merged')
    ])
  const PROPOSAL = { id: 'p-1', finding: { ...FINDING, title: 'Runs pause' }, cause: 'x'.repeat(2000) }
  const proposal = (runId: string, writer: string) =>
    findingDocument(runId, writer, E.proposalStored, [
      str(A.proposalId, 'p-1'),
      str(A.proposalContent, JSON.stringify(PROPOSAL))
    ])
  const decision = (runId: string, writer: string) =>
    findingDocument(runId, writer, E.proposalDecided, [
      str(A.proposalId, 'p-1'),
      str(A.proposalDecision, 'accepted'),
      str(A.actor, 'Ada'),
      str(A.reason, 'sound'),
      str(A.proposalDate, '2026-12-29')
    ])

  test('one record in the folder and on the server is kept once, with no run summary and no run counted', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    const documents = { fa: proposal('fa', 'wfa'), fb: judgement('fb', 'wfb'), fc: decision('fc', 'wfc') }
    for (const [runId, document] of Object.entries(documents)) {
      writeFolderFile(folder, runId, 'logs', document)
      route.add('started', runId, document)
    }
    const collect = () => collectSummaries({ folder, storeDir, server: route.server() })
    const report = await collect()
    expect(report.server.state).toBe('read')
    expect([report.runsRead, report.summariesAdded, report.unfinished, report.noRunStart]).toEqual([0, 0, 0, 0])
    const store = createStatisticsStore(storeDir)
    expect(await store.traceIds()).toEqual([])
    const kept = await store.findingRecords()
    const at = new Date(40_000).toISOString()
    expect(kept).toEqual([
      { record: 'proposal', eventId: 'wfa:1', at, proposalId: 'p-1', finding: FINDING, proposal: PROPOSAL },
      {
        record: 'judgement',
        eventId: 'wfb:1',
        at,
        finding: FINDING,
        judged: 'state',
        value: 'fixed',
        issue: 41,
        proposalId: 'p-1',
        name: 'Ada',
        reason: 'the change merged'
      },
      {
        record: 'decision',
        eventId: 'wfc:1',
        at,
        proposalId: 'p-1',
        decision: 'accepted',
        name: 'Ada',
        reason: 'sound',
        date: '2026-12-29'
      }
    ])
    await collect()
    expect(await store.findingRecords()).toEqual(kept)
  })

  test('each source alone gives the same records and counts no run', async () => {
    const local = dirs()
    const remote = dirs()
    const route = fakeRoute()
    const document = judgement('fd', 'wfd')
    writeFolderFile(local.folder, 'fd', 'logs', document)
    route.add('started', 'fd', document)
    const reports = [await collectSummaries(local), await collectSummaries({ ...remote, server: route.server() })]
    for (const report of reports) expect([report.runsRead, report.noRunStart]).toEqual([0, 0])
    const kept = await createStatisticsStore(local.storeDir).findingRecords()
    expect(kept).toHaveLength(1)
    expect(await createStatisticsStore(remote.storeDir).findingRecords()).toEqual(kept)
  })

  test("a record written under a run's id is kept and changes nothing of the run", async () => {
    const plain = dirs()
    const mixed = dirs()
    for (const { folder } of [plain, mixed]) {
      writeFolderFile(folder, 'run-f', 'logs', startedDocument('run-f', 'wrf'))
      writeFolderFile(folder, 'run-f', 'traces', runSpanDocument('run-f', 'wrf'))
    }
    writeFolderFile(mixed.folder, 'run-f', 'logs', judgement('run-f', 'wff'))
    await collectSummaries(plain)
    await collectSummaries(mixed)
    const summaryOf = ({ storeDir }: typeof plain) => createStatisticsStore(storeDir).get(traceIdFor('run-f'))
    // The two folders differ in the stamps' sequence numbers alone, which no summary holds.
    expect(await summaryOf(mixed)).toEqual(await summaryOf(plain))
    expect(await createStatisticsStore(mixed.storeDir).findingRecords()).toHaveLength(1)
    const names = (await readRunRecords({ folder: mixed.folder }, 'run-f')).map((record) => record.name)
    expect(names).not.toContain(E.findingJudged)
  })

  test('a finished run is not read again for a record about a finding that arrives on a later page', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-g', startedDocument('run-g', 'wrg'))
    route.add('span', 'run-g', runSpanDocument('run-g', 'wrg'))
    await collectSummaries({ folder, storeDir, server: route.server() })
    route.add('started', 'run-g', judgement('run-g', 'wfg'))
    const report = await collectSummaries({ folder, storeDir, server: route.server() })
    expect([report.runsRead, report.noRunStart]).toEqual([0, 0])
    expect(await createStatisticsStore(storeDir).findingRecords()).toHaveLength(1)
  })

  test('a folder of records that exists and cannot be listed is an error, and a missing one is empty', async () => {
    const { storeDir } = dirs()
    const store = createStatisticsStore(storeDir)
    expect(await store.findingRecords()).toEqual([])
    mkdirSync(storeDir, { recursive: true })
    writeFileSync(join(storeDir, 'finding-records'), 'a file where the folder belongs')
    await expect(store.findingRecords()).rejects.toThrow()
  })

  test('a proposal whose content is not JSON is left out and stops nothing', async () => {
    const { folder, storeDir } = dirs()
    const parts = [str(A.proposalId, 'p-2'), str(A.proposalContent, '{"id":')]
    writeFolderFile(folder, 'fh', 'logs', findingDocument('fh', 'wfh', E.proposalStored, parts))
    const report = await collectSummaries({ folder, storeDir })
    expect([report.runsRead, report.noRunStart]).toEqual([0, 0])
    expect(await createStatisticsStore(storeDir).findingRecords()).toEqual([])
  })

  test('the newest record of one kind for one finding counts: by time, then by event id, and none is changed', async () => {
    const store = createStatisticsStore(dirs().storeDir)
    const at = (seconds: number): string => new Date(seconds * 1000).toISOString()
    const judged = (eventId: string, seconds: number, value: string, more: object = {}): FindingRecord => ({
      record: 'judgement',
      eventId,
      at: at(seconds),
      finding: FINDING,
      judged: 'valid',
      value,
      issue: null,
      proposalId: null,
      name: 'Ada',
      reason: 'seen',
      ...more
    })
    const decided = (eventId: string, seconds: number, proposalId: string): FindingRecord => ({
      record: 'decision',
      eventId,
      at: at(seconds),
      proposalId,
      decision: 'accepted',
      name: 'Ada',
      reason: 'sound',
      date: '2026-12-29'
    })
    const newest = async (kind: 'valid' | 'state' | 'proposal' | 'decision') =>
      (await store.newestFindingRecord(kind, FINDING))?.eventId
    expect(await store.newestFindingRecord('valid', FINDING)).toBeNull()
    await store.putFindingRecord(judged('b', 20, 'no'))
    await store.putFindingRecord(judged('z', 10, 'yes'))
    await store.putFindingRecord(judged('a', 20, 'yes'))
    expect(await newest('valid')).toBe('b')
    await store.putFindingRecord(judged('c', 20, 'yes'))
    expect(await newest('valid')).toBe('c')

    // Another kind, another finding and a decision on another finding's proposal never count.
    await store.putFindingRecord(judged('d', 30, 'fixed', { judged: 'state' }))
    await store.putFindingRecord(judged('e', 40, 'no', { finding: { ...FINDING, key: 'pause:other' } }))
    await store.putFindingRecord({
      record: 'proposal',
      eventId: 'f',
      at: at(50),
      proposalId: 'p-1',
      finding: FINDING,
      proposal: PROPOSAL
    })
    await store.putFindingRecord(decided('g', 60, 'p-1'))
    await store.putFindingRecord(decided('h', 70, 'p-9'))
    expect([await newest('valid'), await newest('state'), await newest('proposal'), await newest('decision')]).toEqual([
      'c',
      'd',
      'f',
      'g'
    ])

    await store.putFindingRecord(judged('c', 90, 'changed'))
    expect(await store.newestFindingRecord('valid', FINDING)).toMatchObject({ eventId: 'c', at: at(20), value: 'yes' })
    expect(await store.findingRecords()).toHaveLength(9)
  })
})

describe('a long Log is read in stretches', () => {
  type Route = ReturnType<typeof fakeRoute>

  /** A start of a task, written outside any run. */
  function taskStartDocument(runId: string, writer: string) {
    const document = commandDocument(runId, writer)
    document.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes = [
      str(A.action, 'task_start'),
      str(A.target, 'issue:41'),
      str(A.result, 'ok'),
      ...stamp(writer)
    ]
    return document
  }

  /** Records that say nothing: one stretch of them, when a page holds one record. */
  function fill(route: Route, count: number = STRETCH_PAGES): void {
    for (let i = 0; i < count; i++) route.add('started', 'filler', commandDocument('filler', 'fill'))
  }

  /** More than two stretches: a run and a batch that span them, records outside any run and runs with odd ends. */
  function longLog(route: Route): void {
    route.add('started', 'run-a', startedDocument('run-a', 'la'))
    route.add('started', 'batch-a', batchDocument('batch-a', 'lb', E.batchStarted))
    route.add('started', 'start-a', taskStartDocument('start-a', 'lc'))
    route.add('started', 'run-open', startedDocument('run-open', 'ld'))
    // Its start arrives two stretches after its first record; the other's never does.
    route.add('started', 'run-late', noiseDocument('run-late', 'le'))
    route.add('started', 'run-none', noiseDocument('run-none', 'lf'))
    fill(route)
    route.add('started', 'batch-a', batchDocument('batch-a', 'lg', E.batchTaskWaiting, waitingOn('one'), 50))
    route.add('started', 'run-none', noiseDocument('run-none', 'lh'))
    fill(route)
    route.add('span', 'run-a', runSpanDocument('run-a', 'li'))
    route.add('started', 'run-a', revertedDocument('run-a', 'lj'))
    route.add('started', 'run-open', noiseDocument('run-open', 'lk'))
    route.add('started', 'run-late', startedDocument('run-late', 'll'))
  }

  async function contents(storeDir: string) {
    const store = createStatisticsStore(storeDir)
    return {
      summaries: await Promise.all((await store.traceIds()).map((traceId) => store.get(traceId))),
      batches: await store.batches(),
      starts: await store.starts(),
      findings: await store.findingRecords(),
      position: await store.position()
    }
  }

  const pagesAsked = (route: Route) => route.requests.filter((request) => request.run === null)

  /** The server's fetch, with a step before each request of the unfiltered route. */
  function watching(route: Route, step: (after: number) => Promise<void> | void): CollectServer {
    return {
      ...route.server(),
      fetch: async (input, init) => {
        const url = new URL(input)
        if (!url.searchParams.has('run')) await step(Number(url.searchParams.get('after')))
        return route.fetch(input, init)
      }
    }
  }

  test('the store and the report are those of one unbroken read', async () => {
    // The same records, byte for byte, behind a route of one page and behind one of a record a page.
    const whole = fakeRoute()
    const paged = fakeRoute({ pageSize: 1 })
    longLog({
      ...whole,
      add(kind, runId, record) {
        whole.add(kind, runId, record)
        paged.add(kind, runId, record)
      }
    })
    const unbroken = dirs()
    const stretched = dirs()

    const one = await collectSummaries({ ...unbroken, server: whole.server() })
    const many = await collectSummaries({ ...stretched, server: paged.server() })

    expect(pagesAsked(paged).length).toBeGreaterThan(2 * STRETCH_PAGES)
    expect(many).toEqual(one)
    expect(one).toMatchObject({ runsRead: 3, summariesAdded: 3, unfinished: 2, noRunStart: 1 })
    const kept = await contents(stretched.storeDir)
    expect(kept).toEqual(await contents(unbroken.storeDir))
    expect(kept.position?.pending).toEqual(['run-late', 'run-open'])
    expect([kept.batches.length, kept.starts.length]).toEqual([1, 1])
    // Each was read whole once, though its records lie in several stretches.
    for (const runId of ['run-a', 'run-open', 'batch-a']) {
      expect(paged.requests.filter((request) => request.run === runId && request.after === 0)).toHaveLength(1)
    }
  })

  test('a failure in the second stretch keeps the first, and the next collect starts at its position', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute({ pageSize: 1 })
    longLog(route)
    let broken = true
    const server = watching(route, (after) => {
      if (broken && after > STRETCH_PAGES) throw new Error('connect ECONNREFUSED')
    })

    const failed = await collectSummaries({ folder, storeDir, server })

    expect(failed).toMatchObject({ runsRead: 2, summariesAdded: 2, server: { state: 'failed', kind: 'unreachable' } })
    const first = await contents(storeDir)
    expect(first.summaries).toHaveLength(2)
    expect(first.position).toMatchObject({ after: STRETCH_PAGES })

    broken = false
    route.requests.length = 0
    const retried = await collectSummaries({ folder, storeDir, server })
    expect(route.requests[0]).toMatchObject({ after: STRETCH_PAGES, run: null })
    expect(retried.server).toMatchObject({ state: 'read' })
    const unbroken = dirs()
    await collectSummaries({ ...unbroken, server: route.server() })
    const resumed = await contents(storeDir)
    const straight = await contents(unbroken.storeDir)
    expect(resumed).toEqual(straight)
  })

  test('the first stretch is stored before the first page of the second is asked for', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute({ pageSize: 1 })
    longLog(route)
    let atSecond: Awaited<ReturnType<typeof contents>> | null = null
    const server = watching(route, async (after) => {
      if (after === STRETCH_PAGES) atSecond = await contents(storeDir)
    })

    await collectSummaries({ folder, storeDir, server })

    const seen = atSecond as unknown as Awaited<ReturnType<typeof contents>>
    expect(seen.summaries).toHaveLength(2)
    expect(seen.batches).toHaveLength(1)
    expect(seen.starts).toHaveLength(1)
    expect(seen.position).toMatchObject({ after: STRETCH_PAGES, pending: ['run-open'] })
  })

  test('a server that never ends its pages fails at the limit of the whole collect', async () => {
    const { folder, storeDir } = dirs()
    const line = JSON.stringify({ record: commandDocument('endless', 'en') })
    let pages = 0
    const fetch: CollectFetch = async (input) => {
      const after = Number(new URL(input).searchParams.get('after'))
      pages += 1
      return new Response(`${line}\n`, { headers: { 'vinaya-log-next-after': String(after + 1) } })
    }

    const report = await collectSummaries({ folder, storeDir, server: { ...fakeRoute().server(), fetch } })

    expect(report.server).toMatchObject({ state: 'failed', kind: 'server-error' })
    expect(pages).toBe(MAX_PAGES)
    expect(await createStatisticsStore(storeDir).position()).toMatchObject({ after: MAX_PAGES })
  })

  test('a short Log makes the same requests as before', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute()
    route.add('started', 'run-a', startedDocument('run-a', 'sh'))
    route.add('span', 'run-a', runSpanDocument('run-a', 'sh'))

    await collectSummaries({ folder, storeDir, server: route.server() })

    expect(route.requests.map(({ after, run }) => [after, run])).toEqual([
      [0, null],
      [2, null],
      [0, 'run-a'],
      [2, 'run-a']
    ])
  })

  test.each(['whole', 'without its start'])('an older summary the server holds %s is read again once', async (held) => {
    const { folder, storeDir } = dirs()
    const before = fakeRoute()
    before.add('started', 'run-v', startedDocument('run-v', 'ov'))
    before.add('span', 'run-v', runSpanDocument('run-v', 'ov'))
    await collectSummaries({ folder, storeDir, server: before.server() })
    const store = createStatisticsStore(storeDir)
    const current = (await store.get(traceIdFor('run-v'))) as RunSummary
    await store.put({ ...current, summaryVersion: SUMMARY_VERSION - 1 }, { replaceFinished: true })

    // The server grew past the saved position, and records of the run lie in two later stretches.
    const route = fakeRoute({ pageSize: 1 })
    fill(route, 2)
    if (held === 'whole') route.add('started', 'run-v', startedDocument('run-v', 'ov'))
    route.add('span', 'run-v', runSpanDocument('run-v', 'ov'))
    fill(route)
    route.add('started', 'run-v', revertedDocument('run-v', 'ow'))
    fill(route)

    const report = await collectSummaries({ folder, storeDir, server: route.server() })

    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 0 })
    expect(route.requests.filter((request) => request.run === 'run-v' && request.after === 0)).toHaveLength(1)
    expect((await store.position())?.unavailable?.runs).toEqual(held === 'whole' ? undefined : ['run-v'])
  })

  test('records written after a run was read are read in their stretch, and the run is counted once', async () => {
    const { folder, storeDir } = dirs()
    const route = fakeRoute({ pageSize: 1 })
    route.add('started', 'run-a', startedDocument('run-a', 'ga'))
    fill(route)
    let grown = false
    const server = watching(route, (after) => {
      if (grown || after !== STRETCH_PAGES) return
      grown = true
      route.add('span', 'run-a', runSpanDocument('run-a', 'gb'))
    })

    const report = await collectSummaries({ folder, storeDir, server })

    expect(report).toMatchObject({ runsRead: 1, summariesAdded: 1, unfinished: 0 })
    const store = createStatisticsStore(storeDir)
    expect((await store.get(traceIdFor('run-a')))?.finished).toBe(true)
    expect(await store.position()).toMatchObject({ pending: [] })
  })

  test('a run that waits from another route stays on its own list through every stretch', async () => {
    const { folder, storeDir } = dirs()
    const store = createStatisticsStore(storeDir)
    await store.savePosition({ route: 'https://other.example/otlp/records', after: 9, pending: ['run-old'] })
    const route = fakeRoute({ pageSize: 1 })
    fill(route)
    fill(route)

    await collectSummaries({ folder, storeDir, server: route.server() })

    expect(await store.position()).toMatchObject({
      after: 2 * STRETCH_PAGES,
      pending: [],
      pendingFromOtherRoutes: ['run-old']
    })
  })
})

describe('a run with records of the Advisor', () => {
  test('gives the same summary, every field, as the run without them, tokens included', async () => {
    const record = (eventName: string, seconds: number, writerId: string) => ({
      eventName,
      traceId: traceIdFor('run-a'),
      spanId: 'a'.repeat(16),
      timeUnixNano: at(seconds),
      attributes: [
        num(A.adviceIssue, 12),
        num(A.roundNumber, 9),
        num(A.round, 9),
        str(A.adviceId, 'a-1'),
        str(A.codingAgent, 'claude'),
        str(A.requestModel, 'opus'),
        num(A.adviceInputTokens, 1000),
        num(A.adviceOutputTokens, 100),
        num(A.adviceCacheReadInputTokens, 10),
        num(A.adviceDurationMs, 5000),
        str(A.workFolder, 'elsewhere'),
        str(A.workflowName, 'other'),
        ...stamp(writerId)
      ]
    })
    const advice = {
      resourceLogs: [
        {
          resource: { attributes: [str(A.hostId, 'other-host'), str(A.flowId, 'other-flow')] },
          scopeLogs: [
            {
              logRecords: [E.adviceAsked, E.adviceNotAsked, E.adviceAnswered, E.adviceChecked, E.adviceDecided].map(
                (name, i) => record(name, 5000 + i * 100_000, i % 2 === 0 ? 'w-run' : 'w-command')
              )
            }
          ]
        }
      ]
    }
    const summaryOf = async (withAdvice: boolean): Promise<RunSummary | null> => {
      const { folder, storeDir } = dirs()
      const write = (kind: 'logs' | 'traces', name: string, documents: unknown[]) =>
        writeFileSync(
          join(folder, `run-a~${name}~000000000000.${kind}.jsonl`),
          documents.map((d) => `${JSON.stringify(d)}\n`).join('')
        )
      write('logs', 'w-run', [startedDocument('run-a', 'w-run'), noiseDocument('run-a', 'w-run')])
      write('traces', 'w-run', [runSpanDocument('run-a', 'w-run'), agentSpanDocument('run-a', 'w-run')])
      if (withAdvice) write('logs', 'w-command', [advice])
      await collectSummaries({ folder, storeDir })
      return createStatisticsStore(storeDir).get(traceIdFor('run-a'))
    }
    const without = await summaryOf(false)
    const withThem = await summaryOf(true)
    expect(without).not.toBeNull()
    expect(withThem).toEqual(without as RunSummary)
  })
})
