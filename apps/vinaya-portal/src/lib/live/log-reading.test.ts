// First: Next's storage takes AsyncLocalStorage when the first import that needs it loads.
import 'next/dist/server/node-environment-baseline'
import { afterAll, describe, expect, it, mock } from 'bun:test'
import type { FetchLike } from '@vinaya/mission-control-reading'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '@attalabs/vinaya-log-sdk'
import { readOtlpDocument } from '@attalabs/vinaya-log-sdk/reader'
import {
  ALIGN,
  createLiveReading,
  FRESH_MS,
  type LiveReadingOptions,
  LOG_SERVER_VARIABLE,
  READ_TOKEN_VARIABLE,
  recordsBase,
  STRETCH
} from './log-reading'
import * as publicTerminal from './public-terminal'
import { parseLivePicture, parseLiveTerminal } from './wire'

/* The live page's reading of the Log, over a records route that answers from records the Log SDK's own writer wrote. */

const TOKEN = 'read-token-value-5c21'
const RECORDS = 'https://log.example/v1/repos/atta-labs/vinaya/otlp/records'
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

const scratch = mkdtempSync(join(tmpdir(), 'portal-live-'))
const terminalSwitch = { ...publicTerminal }
const nextServerExports = { ...(await import('next/server')) }
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
  mock.module('@/lib/live/public-terminal', () => terminalSwitch)
  mock.module('next/server', () => nextServerExports)
})

/** One finished task and one running task, as a records route stores them. */
async function storedRecords(): Promise<string[]> {
  const out: string[] = []
  for (const task of [41, 42]) {
    const root = join(scratch, String(task))
    mkdirSync(join(root, 'repo'), { recursive: true })
    const log = connect({
      runId: `run-${task}`,
      repository: 'atta-labs/vinaya',
      repoRoot: join(root, 'repo'),
      runtimeDir: join(root, 'runtime'),
      destination: { folder: join(root, 'logs') },
      workRef: String(task)
    })
    log.run.started({
      process: 'vinaya-strict',
      roundLimit: 5,
      work: { title: `Task ${task}` },
      seats: [{ seat: 'developer' }]
    })
    log.round.started({ number: 1 })
    if (task === 41) log.change.merged()
    await log.shutdown()
    const folder = join(root, 'logs', 'atta-labs-vinaya')
    for (const file of readdirSync(folder).sort()) {
      if (file.endsWith('.jsonl')) out.push(...readFileSync(join(folder, file), 'utf8').split('\n').filter(Boolean))
    }
  }
  return out
}

const records = await storedRecords()

type Asked = { url: string; headers: Record<string, string> }

function harness(
  env: Record<string, string | undefined> = { [READ_TOKEN_VARIABLE]: TOKEN },
  keep?: LiveReadingOptions['keep']
) {
  const asked: Asked[] = []
  const state = {
    now: Date.now(),
    status: 200,
    refuseProbe: false,
    hold: Promise.resolve(),
    head: records.length,
    records
  }
  const fetchImpl: FetchLike = async (url, init) => {
    asked.push({ url, headers: init.headers })
    await state.hold
    if (state.status === 0) throw new Error(`connect refused at ${url}`)
    const query = new URL(url).searchParams
    if (state.refuseProbe && query.get('limit') === '1') return new Response('', { status: 503 })
    const after = Number(query.get('after'))
    const page = state.records.slice(after, after + Number(query.get('limit')))
    return new Response(page.map((record) => `{"record":${record}}\n`).join(''), {
      status: state.status,
      headers: { 'vinaya-log-next-after': String(after + page.length), 'vinaya-log-last-seq': String(state.head) }
    })
  }
  const reading = createLiveReading({
    env: { [LOG_SERVER_VARIABLE]: 'https://log.example', ...env },
    fetchImpl,
    clock: () => state.now,
    keep
  })
  return { state, reading, asked }
}

describe('what the live page may read', () => {
  it('is the records route of the one repository, with the read token and nothing else', async () => {
    const { reading, asked } = harness()
    await reading.picture()
    await reading.terminal(42, 0)
    expect(asked.length).toBeGreaterThan(0)
    for (const { url, headers } of asked) {
      expect(url.split('?')[0]).toBe(RECORDS)
      expect(headers).toEqual({ authorization: `Bearer ${TOKEN}` })
    }
  })

  it('stays that repository whatever path the configured server address carries', () => {
    for (const address of [
      'https://log.example',
      'https://log.example/v1/repos/other/private/otlp',
      'https://log.example/v1/repos/atta-labs/vinaya/rejected?x=1'
    ]) {
      expect(recordsBase(address)).toBe('https://log.example/v1/repos/atta-labs/vinaya/otlp')
    }
    expect(new URL(recordsBase(undefined)).pathname).toBe('/v1/repos/atta-labs/vinaya/otlp')
  })
})

describe('the picture', () => {
  it('holds the tasks on the board, the finished ones that left it, and the time the Log was read', async () => {
    const { reading, state } = harness()
    state.now += 2 * HOUR
    const reply = await reading.picture()
    const picture = parseLivePicture(JSON.stringify(reply))
    expect(picture?.repository.id).toBe('atta-labs/vinaya')
    expect(picture?.repository.tasks.map((task) => [task.task, task.title])).toEqual([[42, 'Task 42']])
    expect(picture?.finished.map((task) => [task.task, task.state])).toEqual([[41, 'merged']])
    expect(picture?.readAt).toBe(state.now)
  })

  it('is read from the Log once for everyone who asks at the same time or soon after', async () => {
    const { reading, asked, state } = harness()
    await Promise.all([reading.picture(), reading.picture(), reading.terminal(42, 0)])
    const opened = asked.length
    await reading.picture()
    state.now += FRESH_MS - 1
    await reading.picture()
    expect(asked.length).toBe(opened)
    state.now += 1
    await Promise.all([reading.picture(), reading.picture()])
    expect(asked.length).toBe(opened + 1)
  })

  it('keeps the last picture and its age when the Log stops answering, and says it is not live', async () => {
    const { reading, state } = harness()
    const readAt = state.now
    await reading.picture()
    for (const status of [500, 0, 401]) {
      state.status = status
      state.now += FRESH_MS
      const text = JSON.stringify(await reading.picture())
      const picture = parseLivePicture(text)
      expect(picture?.repository.status).toEqual({ live: false, connection: 'reconnecting', reason: null })
      expect(picture?.readAt).toBe(readAt)
      for (const secret of [TOKEN, READ_TOKEN_VARIABLE, 'log.example']) expect(text).not.toContain(secret)
    }
    state.status = 200
    state.now += FRESH_MS
    expect(await reading.picture()).toMatchObject({ readAt: state.now, repositories: [{ status: { live: true } }] })
  })
})

describe('when there is no picture', () => {
  it('without the read token, nothing is asked of the Log', async () => {
    const { reading, asked } = harness({})
    expect(await reading.picture()).toBe('not-configured')
    expect(await reading.terminal(42, 0)).toBe('not-configured')
    expect(asked).toEqual([])
  })

  it('a Log that cannot be opened is asked again only after a pause, and opens once it answers', async () => {
    const { reading, state, asked } = harness()
    state.status = 503
    expect(await reading.picture()).toBe('unreachable')
    const tried = asked.length
    expect(await reading.picture()).toBe('unreachable')
    expect(asked.length).toBe(tried)
    state.status = 200
    state.now += FRESH_MS
    expect(await reading.picture()).toHaveProperty('readAt', state.now)
  })

  it('a request does not wait for a slow Log longer than its bound', async () => {
    const reading = createLiveReading({
      env: { [READ_TOKEN_VARIABLE]: TOKEN },
      fetchImpl: () => new Promise(() => {}),
      waitMs: 5
    })
    expect(await reading.picture()).toBe('unreachable')
  })
})

describe('kept pictures', () => {
  async function savedPicture(readAt: number) {
    const { reading, state } = harness()
    state.now = readAt
    return JSON.stringify(await reading.picture())
  }

  it('answers with the kept picture at its original time while the Log is held, then answers from the Log', async () => {
    const now = Date.now()
    const kept = await savedPicture(now - DAY)
    const hold = Promise.withResolvers<void>()
    const { reading, state, asked } = harness(undefined, { load: async () => kept, save: async () => {} })
    state.now = now
    state.hold = hold.promise
    expect(await reading.missionControl()).toEqual({ kept })
    expect(parseLivePicture(kept)?.readAt).toBe(now - DAY)
    expect(asked.length).toBeGreaterThan(0)
    hold.resolve()
    await reading.settled()
    expect(await reading.missionControl()).toHaveProperty('readAt', now)
  })

  it('waits for the Log when a kept picture is too old, unreadable, or the cache fails', async () => {
    const now = Date.now()
    const expired = await savedPicture(now - DAY - 1)
    const incompatible = JSON.stringify({ ...JSON.parse(await savedPicture(now)), v: 2 })
    for (const load of [
      async () => expired,
      async () => incompatible,
      async () => {
        throw new Error('cache failed')
      }
    ]) {
      const hold = Promise.withResolvers<void>()
      const { reading, state } = harness(undefined, { load, save: async () => {} })
      state.now = now
      state.hold = hold.promise
      const reply = reading.missionControl()
      const ended = mock(() => {})
      void reply.then(ended)
      await Bun.sleep(0)
      expect(ended).not.toHaveBeenCalled()
      hold.resolve()
      expect(await reply).toHaveProperty('readAt', now)
      await reading.settled()
    }
  })

  it('returns the completed Log read while the kept picture lookup is still pending', async () => {
    const now = Date.now()
    const kept = await savedPicture(now - HOUR)
    const cache = Promise.withResolvers<string>()
    const { reading, state } = harness(undefined, { load: () => cache.promise, save: async () => {} })
    state.now = now
    try {
      expect(await reading.missionControl()).toHaveProperty('readAt', now)
    } finally {
      cache.resolve(kept)
    }
  })

  it('bounds the wait while both the kept picture lookup and the Log read are pending', async () => {
    const cache = Promise.withResolvers<null>()
    const log = Promise.withResolvers<Response>()
    const reading = createLiveReading({
      env: { [READ_TOKEN_VARIABLE]: TOKEN },
      fetchImpl: () => log.promise,
      waitMs: 5,
      keep: { load: () => cache.promise, save: async () => {} }
    })
    try {
      expect(await reading.missionControl()).toBe('unreachable')
    } finally {
      cache.reject(new Error('late cache failure'))
      log.resolve(new Response('', { status: 503 }))
      await reading.settled()
    }
  })

  it('serves a kept picture when the Log fails while the cache lookup is pending', async () => {
    const now = Date.now()
    const kept = await savedPicture(now - HOUR)
    const cache = Promise.withResolvers<string>()
    const { reading, state } = harness(undefined, { load: () => cache.promise, save: async () => {} })
    state.status = 503
    const reply = reading.missionControl()
    await reading.settled()
    cache.resolve(kept)
    expect(await reply).toEqual({ kept })
  })

  it('does not look for a kept picture without the read credential', async () => {
    const load = mock(async () => null)
    const save = mock(async () => {})
    const { reading, asked } = harness({}, { load, save })
    expect(await reading.missionControl()).toBe('not-configured')
    expect(load).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(asked).toEqual([])
  })

  it('tries a failed kept picture write again and counts five minutes from a successful write completing', async () => {
    const write = Promise.withResolvers<void>()
    const save = mock(async (_picture: string) => {})
    save.mockRejectedValueOnce(new Error('cache failed')).mockImplementationOnce(() => write.promise)
    const { reading, state } = harness(undefined, { load: async () => null, save })
    await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(1)
    state.now += FRESH_MS
    const readAt = state.now
    expect(await reading.picture()).toHaveProperty('readAt', readAt)
    expect(save).toHaveBeenCalledTimes(2)
    state.now += 5 * 60_000
    await reading.picture()
    expect(save).toHaveBeenCalledTimes(2)
    write.resolve()
    await reading.settled()
    expect(parseLivePicture(save.mock.calls[1]?.[0] ?? '')?.readAt).toBe(readAt)
    state.now += 5 * 60_000 - 1
    await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(2)
    state.now += FRESH_MS
    await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(3)
  })

  it('leaves the kept picture alone after a failed read or a read that did not reach the Log head', async () => {
    const save = mock(async () => {})
    const { reading, state } = harness(undefined, { load: async () => null, save })
    state.status = 503
    expect(await reading.picture()).toBe('unreachable')
    await reading.settled()
    state.now += FRESH_MS
    state.status = 200
    state.head += 1
    await reading.picture()
    await reading.settled()
    expect(save).not.toHaveBeenCalled()
  })

  it('saves a kept picture when the Log includes a duplicate event under a different scope', async () => {
    const event = records.find((line) => readOtlpDocument(JSON.parse(line), 'test Log')?.[0]?.eventId)
    if (!event) throw new Error('expected an event with an identity')

    // The records route stores the scoped document, while the SDK orders and deduplicates by event identity.
    const copy = JSON.parse(event) as { resourceLogs: Array<{ scopeLogs: Array<{ scope: { name: string } }> }> }
    const scope = copy.resourceLogs[0]?.scopeLogs[0]?.scope
    if (!scope) throw new Error('expected an event scope')
    scope.name = 'another instrumentation scope'
    const duplicate = JSON.stringify(copy)

    const save = mock(async (_picture: string) => {})
    const { reading, state, asked } = harness(undefined, { load: async () => null, save })
    state.records = [...records, duplicate]
    state.head = state.records.length
    const first = await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledWith(JSON.stringify(first))
    expect(asked).toHaveLength(2)

    state.now += 5 * 60_000
    const second = await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith(JSON.stringify(second))
  })

  it('saves a kept picture of a growing Log at the end it had, and reads what arrived after it next', async () => {
    const page = 1_000
    const fill = (lines: string[]) => [
      ...lines,
      ...Array.from({ length: page - lines.length }, () => lines[0] as string)
    ]
    const before = fill(records.filter((line) => line.includes('run-41')))
    const after = fill(records.filter((line) => line.includes('run-42')))
    const log = [...before]
    let growth = 4
    const asked: string[] = []
    let now = Date.now()
    const save = mock(async (_picture: string) => {})
    const reading = createLiveReading({
      env: { [LOG_SERVER_VARIABLE]: 'https://log.example', [READ_TOKEN_VARIABLE]: TOKEN },
      clock: () => now,
      keep: { load: async () => null, save },
      // The Log gains a full page before every request after the probe, a limited number of times.
      fetchImpl: async (url) => {
        if (asked.push(url) > 1 && growth > 0) {
          growth -= 1
          log.push(...after)
        }
        const query = new URL(url).searchParams
        const from = Number(query.get('after'))
        const lines = log.slice(from, from + Number(query.get('limit')))
        return new Response(lines.map((record) => `{"record":${record}}\n`).join(''), {
          headers: { 'vinaya-log-next-after': String(from + lines.length), 'vinaya-log-last-seq': String(log.length) }
        })
      }
    })
    const tasksOf = (text: string) => parseLivePicture(text)?.repository.tasks.map((task) => task.task)

    await reading.picture()
    await reading.settled()
    expect(asked).toHaveLength(1 + before.length / page)
    expect(save).toHaveBeenCalledTimes(1)
    expect(tasksOf(save.mock.calls[0]?.[0] ?? '')).toEqual([41])

    now += 5 * 60_000
    const next = JSON.stringify(await reading.picture())
    await reading.settled()
    expect(tasksOf(next)?.sort()).toEqual([41, 42])
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith(next)
  })

  it('waits to save a kept picture until a warm read applies records behind a missing writer sequence', async () => {
    const writer = records
      .map((line) => ({ line, record: readOtlpDocument(JSON.parse(line), 'test Log')?.[0] }))
      .filter(({ record }) => record?.writerId)
    const first = writer[0]
    const [start, missing, later] = writer
      .filter(({ record }) => record?.writerId === first?.record?.writerId)
      .sort((a, b) => (a.record?.seq ?? 0) - (b.record?.seq ?? 0))
    if (!start || !missing || !later) throw new Error('expected three records from one writer')

    const save = mock(async (_picture: string) => {})
    const { reading, state } = harness(undefined, { load: async () => null, save })
    state.records = [start.line]
    state.head = state.records.length
    await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(1)

    state.now += 5 * 60_000
    // A duplicate in the same page must not hide the record waiting on the missing sequence.
    state.records.push(start.line, later.line)
    state.head = state.records.length
    expect(await reading.picture()).toMatchObject({ repositories: [{ status: { live: true } }] })
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(1)

    state.now += FRESH_MS
    state.records.push(missing.line)
    state.head = state.records.length
    await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('rereads a buffered record released on a failed poll before saving a kept picture', async () => {
    const writerRecords = records.map((line) => ({ line, record: readOtlpDocument(JSON.parse(line), 'test Log')?.[0] }))
    const merged = writerRecords.find(({ record }) => record?.name === 'vinaya.change.merged')
    const seq = merged?.record?.seq
    if (!merged || typeof seq !== 'number') throw new Error('expected a sequenced merge record')
    const latest = Math.max(...writerRecords.map(({ record }) => record?.seq ?? 0))
    const delayedMerge = merged.line.replace(/("vinaya\.seq","value":\{"intValue":"?)\d+/, `$1${latest + 2}`)
    expect(readOtlpDocument(JSON.parse(delayedMerge), 'test Log')?.[0]?.seq).toBe(latest + 2)

    const save = mock(async (_picture: string) => {})
    const { reading, state, asked } = harness(undefined, { load: async () => null, save })
    state.records = records.filter((line) => line !== merged.line)
    state.head = state.records.length
    await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(1)

    state.now += 5 * 60_000
    state.records.push(delayedMerge)
    state.head = state.records.length
    await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(1)

    state.now += FRESH_MS
    state.status = 503
    await reading.picture()
    await reading.settled()

    state.now += FRESH_MS
    state.status = 200
    state.refuseProbe = true
    const sinceFailure = asked.length
    const incomplete = await reading.picture()
    await reading.settled()
    expect(new URL(asked[sinceFailure]?.url ?? '').searchParams.get('after')).toBe(String(state.head))
    expect(incomplete).toMatchObject({ repositories: [{ status: { live: true } }], finished: [] })
    const beforeRecovery = parseLivePicture(JSON.stringify(incomplete))
    expect(beforeRecovery?.repository.tasks).not.toContainEqual(expect.objectContaining({ task: 41, state: 'merged' }))
    expect(save).toHaveBeenCalledTimes(1)

    state.now += FRESH_MS
    state.refuseProbe = false
    await reading.picture()
    await reading.settled()
    expect(save).toHaveBeenCalledTimes(2)
    const recovered = parseLivePicture(save.mock.lastCall?.[0] ?? '')
    expect([...(recovered?.repository.tasks ?? []), ...(recovered?.finished ?? [])]).toContainEqual(
      expect.objectContaining({ task: 41, state: 'merged' })
    )
    expect(await reading.terminal(41, 0)).toMatchObject({
      lines: expect.arrayContaining([expect.objectContaining({ recordName: 'vinaya.change.merged' })])
    })
  })
})

describe('a task that started before the newest records', () => {
  /** One run of two rounds, as a records route stores it, in the order it was written. */
  async function longRun(): Promise<string[]> {
    const root = join(scratch, '43')
    mkdirSync(join(root, 'repo'), { recursive: true })
    const log = connect({
      runId: 'run-43',
      repository: 'atta-labs/vinaya',
      repoRoot: join(root, 'repo'),
      runtimeDir: join(root, 'runtime'),
      destination: { folder: join(root, 'logs') },
      workRef: '43'
    })
    log.run.started({ process: 'vinaya-strict', roundLimit: 5, work: { title: 'Task 43' } })
    log.round.started({ number: 1 })
    log.round.started({ number: 2 })
    log.run.alive()
    await log.shutdown()
    const folder = join(root, 'logs', 'atta-labs-vinaya')
    const sequence = (line: string) => Number(/"vinaya\.seq","value":\{"intValue":"?(\d+)/.exec(line)?.[1])
    return readdirSync(folder)
      .filter((file) => file.endsWith('.jsonl'))
      .flatMap((file) => readFileSync(join(folder, file), 'utf8').split('\n').filter(Boolean))
      .sort((a, b) => sequence(a) - sequence(b))
  }

  /** A Log longer than the opening: the run's first records, thousands of another run's, then its last one. */
  async function longLog() {
    const run = await longRun()
    const between = Array.from({ length: STRETCH + ALIGN }, (_, i) => records[i % records.length] as string)
    return [...run.slice(0, -1), ...between, ...run.slice(-1)]
  }

  async function opened(failTraced: boolean) {
    const log = await longLog()
    const save = mock(async (_picture: string) => {})
    const traced: Asked[] = []
    const reading = createLiveReading({
      env: { [LOG_SERVER_VARIABLE]: 'https://log.example', [READ_TOKEN_VARIABLE]: TOKEN },
      keep: { load: async () => null, save },
      fetchImpl: async (url, init) => {
        const query = new URL(url).searchParams
        const trace = query.get('trace')
        if (trace !== null) {
          traced.push({ url, headers: init.headers })
          if (failTraced) throw new Error('socket hang up')
        }
        const after = Number(query.get('after'))
        const page = log
          .map((record, i) => ({ record, seq: i + 1 }))
          .filter((line) => line.seq > after && (trace === null || line.record.includes(`"traceId":"${trace}"`)))
          .slice(0, Number(query.get('limit')))
        return new Response(page.map((line) => `{"seq":${line.seq},"record":${line.record}}\n`).join(''), {
          headers: {
            'vinaya-log-next-after': String(page.at(-1)?.seq ?? after),
            'vinaya-log-last-seq': String(log.length)
          }
        })
      }
    })
    const picture = parseLivePicture(JSON.stringify(await reading.picture()))
    await reading.settled()
    return { picture, save, traced }
  }

  it('is public with its start and both rounds, and the picture is saved as a whole one', async () => {
    const { picture, save, traced } = await opened(false)
    const task = picture?.repository.tasks.find((t) => t.task === 43)
    expect(task?.startedAt).not.toBeNull()
    expect(task?.rounds.map((round) => round.n)).toEqual([1, 2])
    expect(save).toHaveBeenCalledTimes(1)
    expect(traced.length).toBeGreaterThan(0)
    for (const { url, headers } of traced) {
      expect(url.split('?')[0]).toBe(RECORDS)
      expect(headers).toEqual({ authorization: `Bearer ${TOKEN}` })
    }
  })

  it('whose earlier records cannot be read leaves the picture saved all the same', async () => {
    const { picture, save, traced } = await opened(true)
    expect(traced.length).toBeGreaterThan(0)
    expect(picture?.repository.tasks.find((t) => t.task === 43)?.startedAt).toBeNull()
    expect(picture?.repository.coverage.limits.map((limit) => limit.kind)).toContain('earlier-records-missing')
    expect(save).toHaveBeenCalledTimes(1)
  })
})

describe('the terminal', () => {
  it('pages a task on the board and a finished one, and does not find any other', async () => {
    const { reading, state } = harness()
    state.now += 2 * HOUR
    for (const task of [41, 42]) {
      const page = parseLiveTerminal(JSON.stringify(await reading.terminal(task, 0)))
      expect(page?.lines.length).toBeGreaterThan(0)
      expect(page?.reading).not.toBe('')
      expect(await reading.terminal(task, page?.next ?? 0)).toMatchObject({ lines: [], more: false })
    }
    expect(await reading.terminal(7, 0)).toBe('not-found')
  })
})

describe('the routes', () => {
  /** The routes over a stubbed platform fetch, as a deployment runs them. */
  async function routes(answer: () => Response | Promise<Response>) {
    mock.module('server-only', () => ({}))
    const background = mock((_task: () => Promise<void>) => {})
    mock.module('next/server', () => ({ ...nextServerExports, after: background }))
    // The terminal route is judged open: closed, it answers nothing whatever it is asked.
    mock.module('@/lib/live/public-terminal', () => ({ TERMINAL_IS_PUBLIC: true }))
    const asked: string[] = []
    const real = globalThis.fetch
    globalThis.fetch = (async (url: string) => {
      asked.push(url)
      return answer()
    }) as unknown as typeof fetch
    process.env[READ_TOKEN_VARIABLE] = TOKEN
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('vinaya.portal.live-reading')]
    const picture = await import('@/app/api/live/mission-control/route')
    const status = await import('@/app/api/live/status/route')
    const terminal = await import('@/app/api/live/terminal/route')
    return {
      asked,
      background,
      picture,
      status,
      terminal,
      restore() {
        globalThis.fetch = real
        delete process.env[READ_TOKEN_VARIABLE]
      }
    }
  }

  const empty = () => new Response('', { headers: { 'vinaya-log-next-after': '0', 'vinaya-log-last-seq': '0' } })

  it('serves a kept picture with no-store and holds after work through the Log read and the cache replacement', async () => {
    const next = 'next/dist/server'
    const { IncrementalCache } = await import(`${next}/lib/incremental-cache`)
    const { workAsyncStorage } = await import(`${next}/app-render/work-async-storage.external`)
    const now = Date.now
    const first = now() - HOUR
    let tick = first
    const entries = new Map<string, { value: unknown; at: number }>()
    let written = Promise.resolve()
    const writing = Promise.withResolvers<void>()
    let writes = 0
    let rejectRead = false
    let rejectReadAfterWrite = false
    let rejectWrite = false
    let competingValue: unknown
    class Store {
      async get(key: string) {
        if (rejectRead) throw new Error('cache read failed')
        const entry = entries.get(key)
        return entry ? { value: entry.value, lastModified: now() - (tick - entry.at) } : null
      }
      async set(key: string, value: unknown) {
        if (entries.has(key)) writing.resolve()
        await written
        writes += 1
        if (rejectWrite) throw new Error('cache write failed')
        entries.set(key, { value: competingValue ?? value, at: tick })
        rejectRead = rejectReadAfterWrite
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
    const request = <T>(work: () => Promise<T>): Promise<T> =>
      workAsyncStorage.run({ route: '/api/live/mission-control', incrementalCache }, work)

    const log = Promise.withResolvers<void>()
    const write = Promise.withResolvers<void>()
    let received = Promise.resolve()
    const route = await routes(async () => {
      await received
      return new Response(records.map((record) => `{"record":${record}}\n`).join(''), {
        headers: { 'vinaya-log-next-after': String(records.length), 'vinaya-log-last-seq': String(records.length) }
      })
    })
    const liveStore = globalThis as Record<symbol, unknown>
    const key = Symbol.for('vinaya.portal.live-reading')
    Date.now = () => tick
    try {
      const readAndSettle = () =>
        request(async () => {
          expect(await (await route.picture.GET()).json()).toHaveProperty('readAt', tick)
          await route.background.mock.lastCall?.[0]()
        })
      await request(async () => {
        expect(await (await route.picture.GET()).json()).toHaveProperty('readAt', first)
        await route.background.mock.calls[0]?.[0]()
      })
      delete liveStore[key]
      tick += HOUR
      received = log.promise
      written = write.promise
      rejectReadAfterWrite = true

      let refreshedAt = tick
      await request(async () => {
        const requestedAt = tick
        const response = await route.picture.GET()
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toHaveProperty('readAt', first)
        const ended = mock(() => {})
        const task = route.background.mock.calls[1]?.[0]
        expect(task).toBeFunction()
        const background = task?.().then(ended)
        const status = route.status.GET()
        const terminal = route.terminal.GET(new Request('https://site.example/api/live/terminal?task=42'))
        const otherAnswers = mock(() => {})
        void Promise.all([status, terminal]).then(otherAnswers)
        await Bun.sleep(0)
        expect(ended).not.toHaveBeenCalled()
        expect(otherAnswers).not.toHaveBeenCalled()

        // Several records pages can finish within their own timeouts and still take longer than a minute together.
        tick += 150_000
        refreshedAt = tick
        log.resolve()
        await writing.promise
        expect(ended).not.toHaveBeenCalled()
        expect(await (await route.picture.GET()).json()).toHaveProperty('readAt', tick)
        expect((await (await status).json()).state).not.toBe('down')
        expect((await terminal).status).toBe(200)
        tick += 15_000
        expect(tick - requestedAt).toBeLessThan(route.picture.maxDuration * 1_000)
        write.resolve()
        await background
        expect(ended).toHaveBeenCalledTimes(1)
      })

      tick += FRESH_MS
      await readAndSettle()
      expect(writes).toBe(2)
      rejectRead = false
      rejectReadAfterWrite = false
      delete liveStore[key]
      const restart = Promise.withResolvers<void>()
      received = restart.promise
      await request(async () => {
        const restarted = await route.picture.GET()
        expect(restarted.headers.get('cache-control')).toBe('no-store')
        expect(await restarted.json()).toHaveProperty('readAt', refreshedAt)
        restart.resolve()
        await route.background.mock.lastCall?.[0]()
      })
      // The restarted instance has its own interval. A handler rejection must leave it free to retry.
      tick += 5 * 60_000
      const beforeFailure = writes
      rejectWrite = true
      await readAndSettle()
      expect(writes).toBe(beforeFailure + 1)

      tick += FRESH_MS
      rejectWrite = false
      competingValue = entries.values().next().value?.value
      expect(competingValue).toBeDefined()
      await readAndSettle()
      expect(writes).toBe(beforeFailure + 2)

      tick += FRESH_MS
      await readAndSettle()
      expect(writes).toBe(beforeFailure + 2)
    } finally {
      log.resolve()
      write.resolve()
      delete liveStore[key]
      Date.now = now
      route.restore()
    }
  })

  it('answer GET only', async () => {
    const { picture, terminal, restore } = await routes(empty)
    restore()
    const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
    for (const route of [picture, terminal])
      expect(Object.keys(route).filter((key) => methods.includes(key))).toEqual(['GET'])
  })

  it('cannot be made to read another repository or another route of the Log server', async () => {
    const { asked, terminal, restore } = await routes(empty)
    try {
      for (const query of [
        'task=1&owner=other&repo=private',
        'task=1&repository=other/private',
        'task=1&url=https://log.example/v1/repos/other/private/rejected',
        'task=1&after=0&path=../../rejected&run=x'
      ]) {
        const response = await terminal.GET(new Request(`https://site.example/api/live/terminal?${query}`))
        expect(response.status).toBe(404)
      }
      for (const query of [
        '',
        'task=../../rejected',
        'task=-1',
        'task=1&after=-1',
        'task=1&after=1e9',
        'task=1234567890123456'
      ]) {
        const response = await terminal.GET(new Request(`https://site.example/api/live/terminal?${query}`))
        expect(response.status).toBe(400)
      }
      expect(asked.length).toBeGreaterThan(0)
      for (const url of asked) expect(new URL(url).pathname).toBe('/v1/repos/atta-labs/vinaya/otlp/records')
    } finally {
      restore()
    }
  })

  it('share an answer through the CDN, and never a failure, which says nothing of the upstream', async () => {
    let logStatus = 200
    const good = await routes(
      () =>
        new Response(records.map((record) => `{"record":${record}}\n`).join(''), {
          status: logStatus,
          headers: { 'vinaya-log-next-after': String(records.length), 'vinaya-log-last-seq': String(records.length) }
        })
    )
    const now = Date.now
    const first = now()
    let tick = first
    Date.now = () => tick
    try {
      const short = 'public, max-age=0, s-maxage=2, stale-while-revalidate=10'
      const answered = await good.picture.GET()
      expect(answered.status).toBe(200)
      expect(answered.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=2, stale-while-revalidate=86400')
      const terminal = await good.terminal.GET(new Request('https://site.example/api/live/terminal?task=42'))
      expect(terminal.status).toBe(200)
      expect(terminal.headers.get('cache-control')).toBe(short)
      expect((await good.status.GET()).headers.get('cache-control')).toBe(
        'public, max-age=0, s-maxage=20, stale-while-revalidate=60'
      )
      logStatus = 503
      tick += FRESH_MS
      const previous = await good.picture.GET()
      expect(previous.status).toBe(200)
      expect(previous.headers.get('cache-control')).toBe(short)
      expect(await previous.json()).toMatchObject({ readAt: first, repositories: [{ status: { live: false } }] })
      delete process.env[READ_TOKEN_VARIABLE]
      const closed = await good.picture.GET()
      expect(closed.headers.get('cache-control')).toBe('no-store')
      expect(await closed.json()).toEqual({ error: 'not-configured' })
    } finally {
      Date.now = now
      good.restore()
    }

    const bad = await routes(() => new Response(`refused ${TOKEN}`, { status: 401 }))
    const refused = await bad.picture.GET()
    bad.restore()
    expect(refused.status).toBe(503)
    expect(refused.headers.get('cache-control')).toBe('no-store')
    expect(await refused.json()).toEqual({ error: 'unreachable' })
  })
})
