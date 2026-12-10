import { afterEach, describe, expect, test } from 'bun:test'
import { request } from 'node:http'
import { WebSocket } from 'ws'
import { createStudioHost, LIVE_HELLO, LIVE_ROUTE, type NextFactory, type StudioHost, TASK_LIST_ROUTE } from './host.ts'
import { BOOTSTRAP_ROUTE, bootstrapUrl, createLaunchSecret, createTeamGuard, isWellFormedHostName } from './session.ts'

const hosts: StudioHost[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.close()))
})

const fakeNext: NextFactory = () => ({
  prepare: async () => {},
  getRequestHandler: () => (req, res) => {
    res.end(`page:${req.url}`)
  }
})

async function start(options: { ttlMs?: number; clock?: () => number } = {}) {
  const secret = createLaunchSecret()
  const host = createStudioHost({
    dir: '.',
    hostname: '127.0.0.1',
    port: 0,
    dev: false,
    next: fakeNext,
    clock: options.clock,
    session: { secret, ttlMs: options.ttlMs }
  })
  hosts.push(host)
  const port = await host.listen()
  return { host, port, secret, origin: `http://127.0.0.1:${port}` }
}

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function send(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } },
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

/** Exchanges the launch secret and returns the cookie a browser would then send. */
async function signIn(port: number, secret: string): Promise<string> {
  const reply = await send(port, `${BOOTSTRAP_ROUTE}?token=${secret}`)
  expect(reply.status).toBe(303)
  const cookie = String(reply.headers['set-cookie']).split(';')[0] as string
  expect(cookie).toContain('=')
  return cookie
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

describe('the bootstrap exchange', () => {
  test('a valid link sets an HttpOnly same-site cookie and redirects to the clean address, uncached and unreferred', async () => {
    const { port, secret } = await start()
    const reply = await send(port, `${BOOTSTRAP_ROUTE}?token=${secret}`)
    expect(reply.status).toBe(303)
    expect(reply.headers.location).toBe('/')
    expect(String(reply.headers['set-cookie'])).toMatch(/HttpOnly/)
    expect(String(reply.headers['set-cookie'])).toMatch(/SameSite=Strict/)
    expect(String(reply.headers['set-cookie'])).not.toContain(secret)
    expect(reply.headers['cache-control']).toBe('no-store')
    expect(reply.headers['referrer-policy']).toBe('no-referrer')
    expect(reply.body).not.toContain(secret)
  })

  test('the link works once: reuse is refused and the session it made keeps working', async () => {
    const { port, secret } = await start()
    const cookie = await signIn(port, secret)
    expect((await send(port, `${BOOTSTRAP_ROUTE}?token=${secret}`)).status).toBe(403)
    expect((await send(port, TASK_LIST_ROUTE, { cookie })).status).toBe(200)
  })

  test('a wrong, malformed, missing or oversized token is refused and does not burn the real one', async () => {
    const { port, secret } = await start()
    for (const path of [
      `${BOOTSTRAP_ROUTE}?token=${createLaunchSecret()}`,
      `${BOOTSTRAP_ROUTE}?token=short`,
      `${BOOTSTRAP_ROUTE}?token=${'A'.repeat(500)}`,
      BOOTSTRAP_ROUTE
    ]) {
      const reply = await send(port, path)
      expect([400, 403]).toContain(reply.status)
      expect(reply.headers['set-cookie']).toBeUndefined()
    }
    expect((await send(port, `${BOOTSTRAP_ROUTE}?token=${secret}`)).status).toBe(303)
  })

  test('an expired link is refused', async () => {
    let now = 1_000
    const { port, secret } = await start({ ttlMs: 60_000, clock: () => now })
    now += 60_001
    const reply = await send(port, `${BOOTSTRAP_ROUTE}?token=${secret}`)
    expect(reply.status).toBe(403)
    expect(reply.headers['set-cookie']).toBeUndefined()
  })

  test('only a GET from this server exchanges: another method, Host, Origin or cross-site fetch is refused', async () => {
    const { port, secret } = await start()
    const path = `${BOOTSTRAP_ROUTE}?token=${secret}`
    expect((await send(port, path, {}, 'POST')).status).toBe(405)
    expect((await send(port, path, { host: 'evil.example' })).status).toBe(403)
    expect((await send(port, path, { origin: 'http://evil.example' })).status).toBe(403)
    expect((await send(port, path, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await send(port, path)).status).toBe(303)
  })

  test('the launcher link carries the secret on the bootstrap route only', () => {
    expect(bootstrapUrl('http://127.0.0.1:1', 'S')).toBe(`http://127.0.0.1:1${BOOTSTRAP_ROUTE}?token=S`)
  })
})

describe('protected requests', () => {
  test('no cookie reads nothing: neither a page nor task data', async () => {
    const { port } = await start()
    for (const path of ['/', TASK_LIST_ROUTE, '/_next/static/x.js']) {
      const reply = await send(port, path)
      expect(reply.status).toBe(401)
      expect(reply.body).not.toContain('page:')
      expect(reply.body).not.toContain('tasks')
    }
  })

  test('a forged cookie reads nothing', async () => {
    const { port, secret } = await start()
    const cookie = await signIn(port, secret)
    const name = cookie.split('=')[0]
    expect((await send(port, TASK_LIST_ROUTE, { cookie: `${name}=${'x'.repeat(43)}` })).status).toBe(401)
  })

  test('the session opens pages and data, and a safe GET needs no Origin', async () => {
    const { port, secret } = await start()
    const cookie = await signIn(port, secret)
    expect(await send(port, '/', { cookie })).toMatchObject({ status: 200, body: 'page:/' })
    expect((await send(port, TASK_LIST_ROUTE, { cookie })).status).toBe(200)
    expect((await send(port, '/', { cookie, 'sec-fetch-site': 'none' })).status).toBe(200)
  })

  test('a wrong Host, a mismatched or null Origin and a cross-site fetch are refused even with the cookie', async () => {
    const { port, secret, origin } = await start()
    const cookie = await signIn(port, secret)
    expect((await send(port, TASK_LIST_ROUTE, { cookie, host: 'localhost.evil.example' })).status).toBe(403)
    expect((await send(port, TASK_LIST_ROUTE, { cookie, host: `localhost:${port}` })).status).toBe(403)
    expect((await send(port, TASK_LIST_ROUTE, { cookie, origin: 'http://evil.example' })).status).toBe(403)
    expect((await send(port, TASK_LIST_ROUTE, { cookie, origin: 'null' })).status).toBe(403)
    expect((await send(port, TASK_LIST_ROUTE, { cookie, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await send(port, TASK_LIST_ROUTE, { cookie, origin })).status).toBe(200)
  })

  test('a state-changing request must name this server as its Origin', async () => {
    const { port, secret, origin } = await start()
    const cookie = await signIn(port, secret)
    expect((await send(port, '/', { cookie }, 'POST')).status).toBe(403)
    expect((await send(port, '/', { cookie, origin }, 'POST')).status).toBe(200)
  })

  test('closing Studio ends the session', async () => {
    const { host, port, secret } = await start()
    const cookie = await signIn(port, secret)
    expect((await send(port, TASK_LIST_ROUTE, { cookie })).status).toBe(200)
    await host.close()
    await expect(send(port, TASK_LIST_ROUTE, { cookie })).rejects.toBeDefined()
  })
})

describe('application upgrades', () => {
  test('the cookie and the exact local Origin open the application socket', async () => {
    const { port, secret, origin } = await start()
    const cookie = await signIn(port, secret)
    const ws = new WebSocket(`ws://127.0.0.1:${port}${LIVE_ROUTE}`, { headers: { cookie, origin } })
    const first = await new Promise<string>((resolve, reject) => {
      ws.once('message', (d) => resolve(d.toString()))
      ws.once('error', reject)
    })
    ws.close()
    expect(first).toBe(LIVE_HELLO)
  })

  test('no cookie, no Origin, or a hostile, null or wrong Origin is refused', async () => {
    const { port, secret, origin } = await start()
    const cookie = await signIn(port, secret)
    const url = `ws://127.0.0.1:${port}${LIVE_ROUTE}`
    expect(await upgrade(url, { origin })).toBe(401)
    expect(await upgrade(url, { cookie })).toBe(403)
    expect(await upgrade(url, { cookie, origin: 'http://evil.example' })).toBe(403)
    expect(await upgrade(url, { cookie, origin: 'null' })).toBe(403)
    expect(await upgrade(url, { cookie, origin: `http://localhost:${port}` })).toBe(403)
  })
})

describe('team mode', () => {
  const NAME = 'studio.team.example'
  const OTHER = 'brain.team.example:8443'
  const ORIGIN = `https://${NAME}`

  async function startTeam(hostNames: string[] = [NAME, OTHER]) {
    const host = createStudioHost({
      dir: '.',
      hostname: '127.0.0.1',
      port: 0,
      dev: false,
      next: fakeNext,
      team: { hostNames }
    })
    hosts.push(host)
    return { port: await host.listen() }
  }

  test('a given Host with its own https Origin, or none, reads pages and data with no cookie', async () => {
    const { port } = await startTeam()
    const page = await send(port, '/', { host: NAME })
    expect(page).toMatchObject({ status: 200, body: 'page:/' })
    expect(page.headers['set-cookie']).toBeUndefined()
    expect((await send(port, TASK_LIST_ROUTE, { host: NAME, origin: ORIGIN })).status).toBe(200)
    expect((await send(port, TASK_LIST_ROUTE, { host: OTHER, origin: `https://${OTHER}` })).status).toBe(200)
    expect((await send(port, TASK_LIST_ROUTE, { host: NAME, 'sec-fetch-site': 'same-origin' })).status).toBe(200)
  })

  test('the Host is compared lower-cased', async () => {
    const { port } = await startTeam()
    expect((await send(port, TASK_LIST_ROUTE, { host: 'Studio.Team.Example', origin: ORIGIN })).status).toBe(200)
  })

  test('a Host that is not given, an http or other Origin and a cross-site request are refused', async () => {
    const { port } = await startTeam()
    const refused: Record<string, string>[] = [
      {},
      { host: `127.0.0.1:${port}` },
      { host: 'evil.example' },
      { host: `${NAME}:443` },
      { host: 'brain.team.example' },
      { host: NAME, origin: `http://${NAME}` },
      { host: NAME, origin: 'https://evil.example' },
      { host: NAME, origin: `https://${OTHER}` },
      { host: NAME, origin: 'null' },
      { host: NAME, 'sec-fetch-site': 'cross-site' }
    ]
    for (const headers of refused) {
      const reply = await send(port, TASK_LIST_ROUTE, headers)
      expect(reply.status).toBe(403)
      expect(reply.body).not.toContain('tasks')
    }
  })

  test('a state-changing request must name the https Origin of its Host', async () => {
    const { port } = await startTeam()
    expect((await send(port, '/', { host: NAME }, 'POST')).status).toBe(403)
    expect((await send(port, '/', { host: NAME, origin: `http://${NAME}` }, 'POST')).status).toBe(403)
    expect((await send(port, '/', { host: NAME, origin: ORIGIN }, 'POST')).status).toBe(200)
  })

  test('identity headers grant nothing: a refused request stays refused', async () => {
    const { port } = await startTeam()
    const identity = { 'cf-access-authenticated-user-email': 'someone@team.example', 'cf-access-jwt-assertion': 'x' }
    expect((await send(port, TASK_LIST_ROUTE, { ...identity, host: 'evil.example' })).status).toBe(403)
  })

  test('no bootstrap link exists: the route is not served and sets no cookie', async () => {
    const { port } = await startTeam()
    const reply = await send(port, `${BOOTSTRAP_ROUTE}?token=${createLaunchSecret()}`, { host: NAME })
    expect(reply.status).toBe(404)
    expect(reply.headers['set-cookie']).toBeUndefined()
    expect(reply.body).not.toContain('page:')
  })

  test('an application upgrade needs the https Origin of a given Host, and no cookie', async () => {
    const { port } = await startTeam()
    const url = `ws://127.0.0.1:${port}${LIVE_ROUTE}`
    expect(await upgrade(url, { host: NAME, origin: ORIGIN })).toBe('open')
    expect(await upgrade(url, { host: NAME })).toBe(403)
    expect(await upgrade(url, { host: NAME, origin: `http://${NAME}` })).toBe(403)
    expect(await upgrade(url, { host: NAME, origin: 'https://evil.example' })).toBe(403)
    expect(await upgrade(url, { host: 'evil.example', origin: 'https://evil.example' })).toBe(403)
    expect(await upgrade(url, { host: NAME, origin: ORIGIN, 'sec-fetch-site': 'cross-site' })).toBe(403)
  })

  test('the guard refuses no host name or a malformed one', () => {
    expect(() => createTeamGuard({ hostNames: [] })).toThrow('at least one host name')
    expect(() => createTeamGuard({ hostNames: ['Studio.Example'] })).toThrow('Studio.Example')
  })

  test('a host name is a lower-case DNS name with an optional port', () => {
    for (const good of ['studio.example', 'a', 'brain-1.team.example:8443', 'localhost:3008']) {
      expect(isWellFormedHostName(good)).toBe(true)
    }
    for (const bad of [
      '',
      'Studio.example',
      'https://studio.example',
      'studio.example/',
      'studio.example:',
      'studio.example:0',
      'studio.example:70000',
      '-studio.example',
      'studio-.example',
      'studio..example',
      '[::1]:3008',
      'studio example',
      `${'a'.repeat(64)}.example`,
      7
    ]) {
      expect(isWellFormedHostName(bad)).toBe(false)
    }
  })
})
