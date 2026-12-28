import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '@attalabs/vinaya-log-sdk'
import { collectSummaries } from '@harness/kernel/telemetry/statistics/collect'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import { createLogRuns, type LogRunsOptions, type Remember, RUNS_STRETCH } from './index'

/* A Log server's runs read into memory, over a records route that answers from records the Log SDK's own writer wrote.
   The harness's collector, which keeps its store on disk, reads the same route: both must find the same runs. */

const scratch = mkdtempSync(join(tmpdir(), 'statistics-reading-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const RECORDS = 'https://log.example/v1/repos/acme/widgets/otlp/records'
const HEADERS = { authorization: 'Bearer read-value' }

type Stored = { seq: number; run: string; line: string }

/** One run's records as the route stores them; one not `ended` is still running. */
async function runOf(id: string, ended = true, merged = false): Promise<{ run: string; line: string }[]> {
  const root = join(scratch, id)
  mkdirSync(join(root, 'repo'), { recursive: true })
  const log = connect({
    runId: id,
    repository: 'acme/widgets',
    repoRoot: join(root, 'repo'),
    runtimeDir: join(root, 'runtime'),
    destination: { folder: join(root, 'logs') },
    workRef: '7'
  })
  log.run.started({ process: 'vinaya-strict', roundLimit: 5, seats: [{ seat: 'developer', model: 'opus' }] })
  log.round.started({ number: 1 })
  if (ended) log.run.ended({ outcome: 'ready', rounds: 1 })
  if (merged) log.change.merged({ by: 'someone' })
  await log.shutdown()
  const folder = join(root, 'logs', 'acme-widgets')
  return readdirSync(folder)
    .sort()
    .filter((file) => file.endsWith('.jsonl'))
    .flatMap((file) => readFileSync(join(folder, file), 'utf8').split('\n'))
    .filter((line) => line.trim() !== '')
    .map((line) => ({ run: id, line }))
}

/** A record that belongs to no run, to fill the Log up to a full stretch. */
const filler = { run: '', line: '{"resourceLogs":[]}' }

function route(records: { run: string; line: string }[]) {
  const state = { records, asked: [] as string[], status: 200, failNext: 0 }
  const stored = (): Stored[] => state.records.map((record, index) => ({ ...record, seq: index + 1 }))
  const fetchImpl: LogRunsOptions['fetchImpl'] = async (url, init) => {
    state.asked.push(url)
    expect(init.redirect).toBe('error')
    if (state.failNext > 0) {
      state.failNext -= 1
      throw new Error('timed out')
    }
    const query = new URL(url).searchParams
    const [after, limit, run] = [Number(query.get('after')), Number(query.get('limit')), query.get('run')]
    const page = stored()
      .filter((record) => record.seq > after && (run === null || record.run === run))
      .slice(0, limit)
    return new Response(page.map(({ seq, line }) => `{"seq":${seq},"kind":"log","record":${line}}\n`).join(''), {
      status: state.status,
      headers: {
        'vinaya-log-next-after': String(page.at(-1)?.seq ?? after),
        'vinaya-log-last-seq': String(state.records.length)
      }
    })
  }
  const open = (remember?: Remember, sinceMs?: LogRunsOptions['sinceMs']) =>
    createLogRuns({
      recordsUrl: RECORDS,
      headers: HEADERS,
      fetchImpl,
      ...(remember ? { remember } : {}),
      ...(sinceMs === undefined ? {} : { sinceMs })
    })
  return { state, open, fetchImpl }
}

const ids = (runs: ReturnType<typeof createLogRuns>) =>
  runs
    .summaries()
    .map((run) => (run.runId.known ? run.runId.value : null))
    .sort()

/** A memory that outlives a reading, as a site's data cache does. */
function memory(): { remember: Remember; keys: string[] } {
  const kept = new Map<string, string>()
  const keys: string[] = []
  return {
    keys,
    remember: async <T>(key: string, make: () => Promise<T>) => {
      const held = kept.get(key)
      if (held !== undefined) return JSON.parse(held) as T
      const value = await make()
      kept.set(key, JSON.stringify(value))
      keys.push(key)
      return value
    }
  }
}

describe('every run of a Log server, in memory', () => {
  test('is the same runs, summarized the same, as the collector keeps on disk', async () => {
    const { open, fetchImpl } = route([...(await runOf('same-1')), filler, ...(await runOf('same-2', false))])
    const runs = open()
    expect(runs.progress()).toBeNull()
    await runs.refresh()
    expect(runs.progress()).toEqual({ read: 2, total: 2 })

    const storeDir = join(scratch, 'store')
    await collectSummaries({
      folder: join(scratch, 'none'),
      storeDir,
      server: {
        recordsUrl: RECORDS,
        headers: HEADERS,
        fetch: async (url) => (await fetchImpl(url, { headers: HEADERS, redirect: 'error' })) as Response
      }
    })
    const store = createStatisticsStore(storeDir)
    const collected = await Promise.all((await store.traceIds()).map((id) => store.get(id)))
    const byTrace = [...runs.summaries()].sort((a, b) => (a.traceId < b.traceId ? -1 : 1))
    expect(JSON.parse(JSON.stringify(byTrace))).toEqual(collected as never)
    expect(byTrace.map((run) => run.finished).sort()).toEqual([false, true])
  })

  test('gives the merges the Log records with the work each names, once however often it is read', async () => {
    const { state, open } = route([...(await runOf('open-work')), ...(await runOf('merged-work', true, true))])
    const runs = open()
    await runs.refresh()
    expect(runs.merges()).toEqual([{ workRef: '7', atMs: expect.any(Number) }])
    state.records = [...state.records, ...(await runOf('more-work'))]
    await runs.refresh()
    expect(runs.merges()).toHaveLength(1)
  })

  test('is brought up to date by reading only what is new', async () => {
    const { state, open } = route(await runOf('first'))
    const runs = open()
    await runs.refresh()
    state.records = [...state.records, ...(await runOf('second'))]
    state.asked.length = 0
    await runs.refresh()
    expect(ids(runs)).toEqual(['first', 'second'])
    expect(state.asked.filter((url) => url.includes('run=first'))).toEqual([])
    state.asked.length = 0
    await runs.refresh()
    expect(state.asked).toHaveLength(1)
  })

  test('leaves out the runs that started before a given time, and never reads them whole', async () => {
    const older = await runOf('older')
    await new Promise((resolve) => setTimeout(resolve, 5))
    const since = Date.now()
    const { state, open } = route([...older, ...(await runOf('newer'))])
    const runs = open(undefined, since)
    await runs.refresh()
    expect(ids(runs)).toEqual(['newer'])
    expect(runs.progress()).toEqual({ read: 1, total: 1 })
    expect(state.asked.some((url) => url.includes('run=older'))).toBe(false)
  })

  test('does not read the Log from before the period, and gives every run inside it', async () => {
    const day = 24 * 60 * 60 * 1000
    // A record written ten days ago: the times a record carries are what place the start.
    const longAgo = (line: string) =>
      line.replace(
        /("(?:timeUnixNano|startTimeUnixNano|endTimeUnixNano|observedTimeUnixNano)":")(\d+)"/g,
        (_, key, nanos) => `${key}${BigInt(nanos) - BigInt(10 * day) * 1_000_000n}"`
      )
    const older = (await runOf('long-ago')).map(({ run, line }) => ({ run, line: longAgo(line) }))
    const old = older[0] as (typeof older)[number]
    const since = Date.now() - 2 * day
    const { state, open } = route([
      ...older,
      ...Array(2 * RUNS_STRETCH - older.length).fill(old),
      ...(await runOf('inside'))
    ])
    const runs = open(undefined, () => since)
    await runs.refresh()
    expect(state.asked.some((url) => url.includes('after=0&limit=1000') && !url.includes('run='))).toBe(false)
    expect(ids(runs)).toEqual(['inside'])
    const reach = runs.reach()
    expect(reach?.read).toBe(reach?.total as number)
  })

  test('is kept for a later reading once its stretch of the Log is full, and never before', async () => {
    const first = await runOf('settled')
    const { state, open } = route([...first, ...Array(RUNS_STRETCH - first.length).fill(filler)])
    state.records = [...state.records, ...(await runOf('recent'))]
    const { remember, keys } = memory()
    await open(remember).refresh()
    expect(keys).toHaveLength(2)
    expect(keys.some((key) => key.includes('recent'))).toBe(false)
    expect(keys.join()).not.toContain('read-value')

    state.asked.length = 0
    const later = open(remember)
    await later.refresh()
    expect(ids(later)).toEqual(['recent', 'settled'])
    expect(state.asked.every((url) => url.includes('run=recent') || !url.includes('run='))).toBe(true)
    expect(state.asked.some((url) => url.includes('after=0&') && !url.includes('run='))).toBe(true)
    expect(state.asked).toHaveLength(3)
  })
})

describe('a Log server that does not answer', () => {
  test('is asked again for a page that did not come', async () => {
    const { state, open } = route(await runOf('retried'))
    state.failNext = 2
    const runs = open()
    await runs.refresh()
    expect(ids(runs)).toEqual(['retried'])
  })

  test('fails the reading, keeps what was read, and is read on from there', async () => {
    const { state, open } = route(await runOf('kept'))
    const runs = open()
    await runs.refresh()
    state.records = [...state.records, ...(await runOf('after'))]
    state.status = 503
    await expect(runs.refresh()).rejects.toThrow('HTTP 503')
    expect(ids(runs)).toEqual(['kept'])
    state.status = 200
    await runs.refresh()
    expect(ids(runs)).toEqual(['after', 'kept'])
  })

  test('is asked once when it refuses the credential, whose value no error names', async () => {
    const { state, open } = route(await runOf('refused'))
    state.status = 401
    const error = await open()
      .refresh()
      .catch((caught: Error) => caught)
    expect(String(error)).toContain('refused')
    expect(String(error)).not.toContain('read-value')
    expect(state.asked).toHaveLength(1)
  })
})
