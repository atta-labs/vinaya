import { afterAll, describe, expect, it, mock } from 'bun:test'
import type { FetchLike } from '@vinaya/mission-control-reading'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '@attalabs/vinaya-log-sdk'
import { createLiveReading, FRESH_MS, LOG_SERVER_VARIABLE, READ_TOKEN_VARIABLE, recordsBase } from './log-reading'
import * as publicTerminal from './public-terminal'
import { parseLivePicture, parseLiveTerminal } from './wire'

/* The live page's reading of the Log, over a records route that answers from records the Log SDK's own writer wrote. */

const TOKEN = 'read-token-value-5c21'
const RECORDS = 'https://log.example/v1/repos/atta-labs/vinaya/otlp/records'
const HOUR = 60 * 60_000

const scratch = mkdtempSync(join(tmpdir(), 'portal-live-'))
const terminalSwitch = { ...publicTerminal }
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
  mock.module('@/lib/live/public-terminal', () => terminalSwitch)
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

function harness(env: Record<string, string | undefined> = { [READ_TOKEN_VARIABLE]: TOKEN }) {
  const asked: Asked[] = []
  const state = { now: Date.now(), status: 200, asked }
  const fetchImpl: FetchLike = async (url, init) => {
    asked.push({ url, headers: init.headers })
    if (state.status === 0) throw new Error(`connect refused at ${url}`)
    const query = new URL(url).searchParams
    const after = Number(query.get('after'))
    const page = records.slice(after, after + Number(query.get('limit')))
    return new Response(page.map((record) => `{"record":${record}}\n`).join(''), {
      status: state.status,
      headers: { 'vinaya-log-next-after': String(after + page.length), 'vinaya-log-last-seq': String(records.length) }
    })
  }
  const reading = createLiveReading({
    env: { [LOG_SERVER_VARIABLE]: 'https://log.example', ...env },
    fetchImpl,
    clock: () => state.now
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
  async function routes(answer: () => Response) {
    mock.module('server-only', () => ({}))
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
