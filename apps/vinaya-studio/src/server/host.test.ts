import { afterEach, describe, expect, test } from 'bun:test'
import type { EventEmitter } from 'node:events'
import { type IncomingMessage, request, type ServerResponse } from 'node:http'
import { WebSocket } from 'ws'
import type { TaskPicture, TerminalEntry } from '@harness/workflow/tools/mission-control/picture.ts'
import { emptyRecordMemory } from '@harness/workflow/tools/record-lines.ts'
import { parseTerminalPage, TERMINAL_PAGE_MAX } from '../lib/mission-control/protocol.ts'
import {
  createStudioHost,
  createTerminalRoute,
  LIVE_HELLO,
  LIVE_ROUTE,
  type NextFactory,
  type StudioHost,
  TASK_LIST_ROUTE,
  TERMINAL_ROUTE
} from './host'
import type { RepositorySnapshot } from './mission-control/picture-service.ts'
import { BOOTSTRAP_ROUTE, createLaunchSecret } from './session.ts'

const hosts: StudioHost[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.close()))
})

/** A stand-in for Next: pages answer "page:<path>", and it listens for upgrades on the emitter it was given. */
function fakeNext(seen: { hmr: string[] }): NextFactory {
  return ({ httpServer }) => {
    ;(httpServer as unknown as EventEmitter).on('upgrade', (req: IncomingMessage, socket: { destroy(): void }) => {
      seen.hmr.push(req.url ?? '')
      socket.destroy()
    })
    return {
      prepare: async () => {},
      getRequestHandler: () => (req: IncomingMessage, res: ServerResponse) => {
        res.end(`page:${req.url}`)
      }
    }
  }
}

async function start(extra: Partial<Parameters<typeof createStudioHost>[0]> = {}) {
  const seen = { hmr: [] as string[] }
  const host = createStudioHost({
    dir: '.',
    hostname: '127.0.0.1',
    port: 0,
    dev: false,
    next: fakeNext(seen),
    ...extra
  })
  hosts.push(host)
  const port = await host.listen()
  return { host, port, seen }
}

function opened(url: string): Promise<{ ws: WebSocket; first: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.once('message', (data) => resolve({ ws, first: data.toString() }))
    ws.once('error', reject)
  })
}

describe('createStudioHost', () => {
  test('importing starts no listener; a page request reaches Next', async () => {
    const { port } = await start()
    const res = await fetch(`http://127.0.0.1:${port}/some/page`)
    expect(await res.text()).toBe('page:/some/page')
  })

  test('the application upgrade is answered by the host and never reaches Next', async () => {
    const { port, seen } = await start()
    const { ws, first } = await opened(`ws://127.0.0.1:${port}${LIVE_ROUTE}`)
    expect(first).toBe(LIVE_HELLO)
    expect(seen.hmr).toEqual([])
    ws.close()
  })

  test('an upgrade on any other path is delegated to Next', async () => {
    const { port, seen } = await start()
    const ws = new WebSocket(`ws://127.0.0.1:${port}/_next/webpack-hmr`)
    await new Promise((resolve) => ws.once('error', resolve))
    expect(seen.hmr).toEqual(['/_next/webpack-hmr'])
  })

  test('the task-list endpoint carries no repository data', async () => {
    const { port } = await start()
    const res = await fetch(`http://127.0.0.1:${port}${TASK_LIST_ROUTE}`)
    expect(await res.json()).toEqual({ tasks: [] })
  })

  test('compose registers routes and receives the injected clock', async () => {
    const { port } = await start({
      clock: () => 42,
      compose: (c) => c.route('/api/now', (_req, res) => void res.end(String(c.clock())))
    })
    expect(await (await fetch(`http://127.0.0.1:${port}/api/now`)).text()).toBe('42')
  })

  test('an application upgrade from another origin, or to another host name, is refused', async () => {
    const { port } = await start()
    const foreign = new WebSocket(`ws://127.0.0.1:${port}${LIVE_ROUTE}`, { origin: 'http://evil.example' })
    await new Promise((resolve) => foreign.once('error', resolve))
    const rebound = new WebSocket(`ws://127.0.0.1:${port}${LIVE_ROUTE}`, { headers: { host: `evil.example:${port}` } })
    await new Promise((resolve) => rebound.once('error', resolve))
    const same = await opened(`ws://127.0.0.1:${port}${LIVE_ROUTE}`)
    expect(same.first).toBe(LIVE_HELLO)
    same.ws.close()
  })

  test('an application HTTP route refuses a foreign origin and a non-loopback host name', async () => {
    const { port } = await start()
    const url = `http://127.0.0.1:${port}${TASK_LIST_ROUTE}`
    expect((await fetch(url, { headers: { origin: 'http://evil.example' } })).status).toBe(403)
    expect((await fetch(url, { headers: { origin: `http://127.0.0.1:${port}` } })).status).toBe(200)
  })

  test('with no picture service, the terminal endpoint knows no task', async () => {
    const { port } = await start({ repositories: [] })
    const res = await fetch(`http://127.0.0.1:${port}${TERMINAL_ROUTE}?owner=acme&repo=widgets&task=7`)
    expect(res.status).toBe(404)
  })

  test('close ends open sockets and the listener within the grace', async () => {
    const { host, port } = await start()
    const { ws } = await opened(`ws://127.0.0.1:${port}${LIVE_ROUTE}`)
    const closed = new Promise((resolve) => ws.once('close', resolve))
    const started = Date.now()
    await host.close()
    await closed
    expect(Date.now() - started).toBeLessThan(4_000)
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow()
  })
})

describe('createStudioHost in team mode', () => {
  const NAME = 'studio.team.example'
  const ORIGIN = `https://${NAME}`

  function reply(
    port: number,
    path: string,
    headers: Record<string, string>
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
        let body = ''
        res.on('data', (d) => (body += d))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.on('error', reject)
      req.end()
    })
  }

  function upgrade(url: string, headers: Record<string, string>): Promise<'open' | number> {
    return new Promise((resolve) => {
      const ws = new WebSocket(url, { headers })
      ws.once('message', () => {
        ws.close()
        resolve('open')
      })
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
      ws.once('error', () => resolve(0))
    })
  }

  test('a route and a page are reached only under the team rules', async () => {
    const { port } = await start({
      team: { hostNames: [NAME] },
      compose: (c) => c.route('/api/now', (_req, res) => void res.end('now'))
    })
    expect(await reply(port, '/api/now', { host: NAME, origin: ORIGIN })).toEqual({ status: 200, body: 'now' })
    expect(await reply(port, '/some/page', { host: NAME })).toEqual({ status: 200, body: 'page:/some/page' })
    expect((await reply(port, '/api/now', { host: `127.0.0.1:${port}` })).status).toBe(403)
    expect((await reply(port, '/some/page', { host: NAME, origin: `http://${NAME}` })).status).toBe(403)
    expect((await reply(port, '/some/page', { host: 'evil.example' })).body).not.toContain('page:')
  })

  test('the bootstrap route is not served and never reaches Next', async () => {
    const { port } = await start({ team: { hostNames: [NAME] } })
    const answer = await reply(port, `${BOOTSTRAP_ROUTE}?token=${createLaunchSecret()}`, { host: NAME })
    expect(answer.status).toBe(404)
    expect(answer.body).not.toContain('page:')
  })

  test('the application upgrade opens only under the team rules', async () => {
    const { port, seen } = await start({ team: { hostNames: [NAME] } })
    const url = `ws://127.0.0.1:${port}${LIVE_ROUTE}`
    expect(await upgrade(url, { host: NAME, origin: ORIGIN })).toBe('open')
    expect(await upgrade(url, { host: NAME })).toBe(403)
    expect(await upgrade(url, { host: NAME, origin: 'https://evil.example' })).toBe(403)
    expect(seen.hmr).toEqual([])
  })

  test("Next's development reload upgrade is refused with a foreign or missing Origin, and reached with the team's", async () => {
    const { port, seen } = await start({ team: { hostNames: [NAME] } })
    const url = `ws://127.0.0.1:${port}/_next/webpack-hmr`
    expect(await upgrade(url, { host: NAME, origin: 'https://evil.example' })).toBe(403)
    expect(await upgrade(url, { host: NAME, origin: `http://${NAME}` })).toBe(403)
    expect(await upgrade(url, { host: NAME })).toBe(403)
    expect(seen.hmr).toEqual([])
    await upgrade(url, { host: NAME, origin: ORIGIN })
    expect(seen.hmr).toEqual(['/_next/webpack-hmr'])
  })

  test('a host takes the one-time session or team mode, never both', () => {
    expect(() =>
      createStudioHost({
        dir: '.',
        hostname: '127.0.0.1',
        port: 0,
        dev: false,
        session: { secret: createLaunchSecret() },
        team: { hostNames: [NAME] }
      })
    ).toThrow('not both')
  })
})

describe('the terminal endpoint', () => {
  const ROOT = '/Users/someone/repos/widgets'

  function terminalTask(task: number, count: number, leftOut = 0): TaskPicture {
    const terminal: TerminalEntry[] = Array.from({ length: count }, (_, i) => ({
      n: leftOut + i + 1,
      recordName: 'vinaya.step.started',
      position: leftOut + i + 1,
      at: 1_000 + i,
      mark: 'working',
      seat: 'Developer',
      round: 1,
      words: `Reading ${ROOT}/src/file-${leftOut + i + 1}.ts`,
      detail: null
    }))
    return {
      task,
      title: null,
      state: 'running',
      amber: false,
      reason: null,
      decision: null,
      rounds: [],
      pr: null,
      prUrl: null,
      prState: null,
      prStateSince: null,
      nowLine: 'Running.',
      lastSign: 1,
      whoActs: 'the loop',
      command: null,
      feed: [],
      tokens: {},
      model: null,
      models: {},
      attentionSince: null,
      machine: null,
      reviewerRoles: [],
      runSeats: [],
      loopIds: [],
      signals: { pause: null, handoff: null, stop: null, endedReady: false, exit: null, wait: null, change: null },
      gateReads: {},
      terminal,
      terminalLeftOut: leftOut,
      terminalMemory: emptyRecordMemory(),
      terminalStage: null
    }
  }

  function service(tasks: TaskPicture[]) {
    const snapshot = { repository: ROOT, picture: { tasks } } as unknown as RepositorySnapshot
    return { snapshot: (root: string) => (root === ROOT ? snapshot : null) }
  }

  async function startWithSession(
    tasks: TaskPicture[],
    repositories: { root: string; remote: { owner: string; repo: string } | null }[] = [
      { root: ROOT, remote: { owner: 'acme', repo: 'widgets' } }
    ]
  ) {
    const secret = createLaunchSecret()
    const host = createStudioHost({
      dir: '.',
      hostname: '127.0.0.1',
      port: 0,
      dev: false,
      next: fakeNext({ hmr: [] }),
      session: { secret },
      compose: (c) => c.route(TERMINAL_ROUTE, createTerminalRoute(service(tasks), repositories))
    })
    hosts.push(host)
    const port = await host.listen()
    const signIn = await send(port, `${BOOTSTRAP_ROUTE}?token=${secret}`)
    const cookie = String(signIn.headers['set-cookie']).split(';')[0] as string
    return { port, cookie }
  }

  type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string }

  function send(port: number, path: string, headers: Record<string, string> = {}): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, path, method: 'GET', headers: { host: `127.0.0.1:${port}`, ...headers } },
        (res) => {
          let body = ''
          res.on('data', (d) => (body += d))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
        }
      )
      req.on('error', reject)
      req.end()
    })
  }

  test('pages one task’s lines after a cursor, at most 500 a page, with the next cursor', async () => {
    const { port, cookie } = await startWithSession([terminalTask(7, 1_200)])
    const at = (after: number) =>
      send(port, `${TERMINAL_ROUTE}?owner=acme&repo=widgets&task=7&after=${after}`, { cookie })
    const first = parseTerminalPage((await at(0)).body)
    expect(first?.lines).toHaveLength(TERMINAL_PAGE_MAX)
    expect(first?.lines[0]?.n).toBe(1)
    expect(first).toMatchObject({ next: 500, more: true, leftOut: 0 })
    const last = parseTerminalPage((await at(1_000)).body)
    expect(last?.lines.map((l) => l.n)).toEqual(Array.from({ length: 200 }, (_, i) => 1_001 + i))
    expect(last).toMatchObject({ next: 1_200, more: false })
    const none = parseTerminalPage((await at(1_200)).body)
    expect(none).toEqual({ lines: [], next: 1_200, more: false, leftOut: 0 })
    // The repository's own folder never reaches the page: a step's file reads relative to it.
    expect(last?.lines[0]?.words).toBe('Reading src/file-1001.ts')
    expect((await at(0)).body).not.toContain(ROOT)
  })

  test('lines the task’s bound dropped are declared left out, never answered as complete', async () => {
    const { port, cookie } = await startWithSession([terminalTask(7, 10, 40)])
    const page = parseTerminalPage(
      (await send(port, `${TERMINAL_ROUTE}?owner=acme&repo=widgets&task=7`, { cookie })).body
    )
    expect(page).toMatchObject({ leftOut: 40, next: 50, more: false })
    expect(page?.lines[0]?.n).toBe(41)
  })

  test('refuses a request with no session, a foreign Origin or a foreign Host', async () => {
    const { port, cookie } = await startWithSession([terminalTask(7, 3)])
    const path = `${TERMINAL_ROUTE}?owner=acme&repo=widgets&task=7`
    expect((await send(port, path)).status).toBe(401)
    expect((await send(port, path, { cookie, origin: 'http://evil.example' })).status).toBe(403)
    expect((await send(port, path, { cookie, host: `evil.example:${port}` })).status).toBe(403)
    const ok = await send(port, path, { cookie, origin: `http://127.0.0.1:${port}` })
    expect(ok.status).toBe(200)
    expect(ok.headers['cache-control']).toBe('no-store')
  })

  test('an unknown repository or task is not found, and a malformed address is refused', async () => {
    const { port, cookie } = await startWithSession([terminalTask(7, 3)])
    const status = async (query: string) => (await send(port, `${TERMINAL_ROUTE}?${query}`, { cookie })).status
    expect(await status('owner=acme&repo=widgets&task=8')).toBe(404)
    expect(await status('owner=acme&repo=other&task=7')).toBe(404)
    expect(await status('owner=other&repo=widgets&task=7')).toBe(404)
    expect(await status('repository=r1&task=7')).toBe(404)
    expect(await status('owner=r1&repo=&task=7')).toBe(404)
    expect(await status('owner=..&repo=%2Fetc&task=7')).toBe(404)
    expect(await status('owner=acme&repo=widgets&task=7&after=-1')).toBe(400)
    expect(await status('owner=acme&repo=widgets&task=7')).toBe(200)
  })

  test('a repository is found by its name whatever the launch order, and one with no remote is never found', async () => {
    const other = { root: '/elsewhere', remote: { owner: 'acme', repo: 'gadgets' } }
    const mine = { root: ROOT, remote: { owner: 'acme', repo: 'widgets' } }
    for (const order of [
      [other, mine],
      [mine, other]
    ]) {
      const { port, cookie } = await startWithSession([terminalTask(7, 3)], order)
      const status = async (query: string) => (await send(port, `${TERMINAL_ROUTE}?${query}`, { cookie })).status
      expect(await status('owner=acme&repo=widgets&task=7')).toBe(200)
      expect(await status('owner=acme&repo=gadgets&task=7')).toBe(404)
    }
    const bare = await startWithSession([terminalTask(7, 3)], [{ root: ROOT, remote: null }])
    const res = await send(bare.port, `${TERMINAL_ROUTE}?owner=null&repo=null&task=7`, { cookie: bare.cookie })
    expect(res.status).toBe(404)
  })
})
