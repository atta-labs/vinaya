import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { type WebSocket, WebSocketServer } from 'ws'
import { TERMINAL_ROUTE } from '../lib/mission-control/protocol.ts'
import { LIVE_HELLO, LIVE_ROUTE } from './mission-control/live-protocol.ts'
import type { PictureService } from './mission-control/picture-service.ts'
import { terminalPage } from './mission-control/projection.ts'
import { type RepositoryView, repositoryViews, repositoryWireId, type StudioRepository } from './repositories.ts'
import {
  BOOTSTRAP_ROUTE,
  createSessionGuard,
  createTeamGuard,
  type SessionDecision,
  type TeamGuard
} from './session.ts'

/**
 * Studio's one local application server. It owns the HTTP listener, answers WebSocket upgrades on the application
 * route itself, and hands everything else to Next through Next's public custom-server API. This file runs under Node as
 * shipped, so it imports no Bun API. Importing it starts nothing: a listener exists only after `listen()`.
 */

export { LIVE_HELLO, LIVE_ROUTE }

/** The minimal live task-list endpoint of this tranche. It carries no repository data. */
export const TASK_LIST_ROUTE = '/api/mission-control/tasks'

/** The repositories this launch observes and the state of each one's Log source. It carries no credential. */
export const REPOSITORIES_ROUTE = '/api/mission-control/repositories'

export { TERMINAL_ROUTE }

/** What the terminal endpoint reads: the shared picture service's snapshot of one repository. */
export type TerminalSource = Pick<PictureService, 'snapshot'>

function answerJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

const WHOLE = /^\d{1,15}$/

/**
 * The terminal endpoint: one task's terminal lines after a cursor, read from the shared picture service. The host's
 * session, Host and Origin checks run before it, as for every application route. A repository is named by its `owner`
 * and `repo`, never its path or its place in the launch list; an unknown repository or task is not found, and with no
 * service every task is unknown. Only `GET` is answered.
 */
export function createTerminalRoute(
  service: TerminalSource | null,
  repositories: readonly Pick<StudioRepository, 'root' | 'remote'>[]
): RouteHandler {
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET')
      answerJson(res, 405, { error: 'only GET is answered' })
      return
    }
    const query = new URL(req.url ?? '/', 'http://studio.invalid').searchParams
    const owner = query.get('owner') ?? ''
    const repo = query.get('repo') ?? ''
    const task = query.get('task') ?? ''
    const after = query.get('after') ?? '0'
    if (!WHOLE.test(task) || !WHOLE.test(after)) {
      answerJson(res, 400, { error: 'name a task number and a whole-number cursor' })
      return
    }
    const id = `${owner}/${repo}`
    const root = repositories.find((r) => repositoryWireId(r) === id)?.root
    const snapshot = root === undefined || service === null ? null : service.snapshot(root)
    const found = snapshot?.picture.tasks.find((t) => t.task === Number(task))
    if (root === undefined || found === undefined) {
      answerJson(res, 404, { error: 'no such task in this repository' })
      return
    }
    answerJson(res, 200, terminalPage(found, Number(after), root))
  }
}

/** How long `close()` waits for connections to end before it destroys them. */
export const CLOSE_GRACE_MS = 3_000

type NextApp = {
  prepare(): Promise<void>
  getRequestHandler(): (req: IncomingMessage, res: ServerResponse) => Promise<void> | void
  close?: () => Promise<void>
}

export type NextFactory = (options: {
  dev: boolean
  dir: string
  hostname: string
  port: number
  httpServer: Server
}) => NextApp | Promise<NextApp>

export type RouteHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
export type SocketHandler = (socket: WebSocket, req: IncomingMessage) => void

export type StudioComposition = {
  /** Registers an application HTTP route, matched on the exact path. */
  route(path: string, handler: RouteHandler): void
  /** Registers an application WebSocket route, matched on the exact path. */
  socket(path: string, handler: SocketHandler): void
  /** The host's clock. */
  clock: () => number
  /** The repositories the launcher selected, each with its resolved Log source. Server-side only. */
  repositories: readonly StudioRepository[]
}

export type StudioHostOptions = {
  /** The Next project folder: the app's source in a checkout, the packaged app folder when installed. */
  dir: string
  hostname: string
  port: number
  dev: boolean
  /** The one-time session. Absent only for a programmatic host, which then answers loopback requests without one. */
  session?: { secret: string; ttlMs?: number }
  /**
   * Team mode, instead of the one-time session: the host names the team's proxy forwards to this loopback server. No
   * secret, bootstrap route or cookie exists; every request and upgrade passes the team guard's Host and Origin rules.
   */
  team?: { hostNames: readonly string[] }
  /** The repositories the launcher selected, already resolved. */
  repositories?: readonly StudioRepository[]
  /** Programmatic only: the clock subsequent tasks read. */
  clock?: () => number
  /** Programmatic only: where subsequent tasks register their routes. */
  compose?: (composition: StudioComposition) => void
  /** Programmatic only: replaces Next, for a test. */
  next?: NextFactory
}

export type StudioHost = {
  server: Server
  /** Starts Next, then the listener; resolves with the port actually bound. */
  listen(): Promise<number>
  /** Ends every connection and the listener within `CLOSE_GRACE_MS`. */
  close(): Promise<void>
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

function hostnameOf(value: string): string {
  return value.startsWith('[') ? value.slice(0, value.indexOf(']') + 1) : (value.split(':')[0]?.toLowerCase() ?? '')
}

/**
 * True when a request is addressed to this loopback server and, when a browser names an Origin, comes from a page
 * served by it. A page on another site, or a rebinding name that resolves to loopback, is refused before any
 * application handler runs.
 */
export function isLocalRequest(req: IncomingMessage): boolean {
  const host = req.headers.host
  if (!host || !LOOPBACK_HOSTS.has(hostnameOf(host))) return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function pathOf(req: IncomingMessage): string {
  const raw = req.url ?? '/'
  const q = raw.indexOf('?')
  return q === -1 ? raw : raw.slice(0, q)
}

// Held in a constant so a bundler (the test selector's, the host bundle's) does not follow Next's server internals;
// the packed bundle traces `next` explicitly instead.
const NEXT_SPECIFIER = 'next'

async function loadNext(): Promise<NextFactory> {
  const mod = (await import(NEXT_SPECIFIER)) as { default: NextFactory }
  return mod.default
}

export function createStudioHost(options: StudioHostOptions): StudioHost {
  const routes = new Map<string, RouteHandler>()
  const sockets = new Map<string, SocketHandler>()
  const clock = options.clock ?? Date.now
  const repositories = options.repositories ?? []
  let boundPort = options.port
  if (options.session && options.team)
    throw new Error('a Studio host takes the one-time session or team mode, not both')
  const session = options.session
    ? createSessionGuard({
        secret: options.session.secret,
        ttlMs: options.session.ttlMs,
        clock,
        expectedHost: () =>
          `${options.hostname.includes(':') ? `[${options.hostname}]` : options.hostname}:${boundPort}`
      })
    : null
  const team = options.team ? createTeamGuard({ hostNames: options.team.hostNames }) : null
  // Either guard decides every request and upgrade before any route, page or Next upgrade.
  const guard: TeamGuard | null = session ?? team
  const wss = new WebSocketServer({ noServer: true })
  // Next attaches its own upgrade listener (development hot reload) to whatever `httpServer` it is given. It is given
  // this private emitter, never the real listener, so Next can never answer an application upgrade; the host forwards
  // only the upgrades that are not its own.
  const nextUpgrades = new EventEmitter() as Server
  let handle: ((req: IncomingMessage, res: ServerResponse) => Promise<void> | void) | null = null
  let app: NextApp | null = null

  const composition: StudioComposition = {
    route: (path, handler) => void routes.set(path, handler),
    socket: (path, handler) => void sockets.set(path, handler),
    clock,
    repositories
  }
  composition.socket(LIVE_ROUTE, (socket) => socket.send(LIVE_HELLO))
  composition.route(TASK_LIST_ROUTE, (_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ tasks: [] }))
  })
  composition.route(REPOSITORIES_ROUTE, (_req, res) => {
    const views: RepositoryView[] = repositoryViews(repositories)
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify({ repositories: views }))
  })
  // With no picture service every task is unknown; Studio's own start registers the endpoint over its service.
  composition.route(TERMINAL_ROUTE, createTerminalRoute(null, repositories))
  options.compose?.(composition)

  function refuseRequest(res: ServerResponse, decision: Extract<SessionDecision, { ok: false }>): void {
    res.statusCode = decision.status
    res.setHeader('cache-control', 'no-store')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('content-type', 'text/plain; charset=utf-8')
    res.end(team ? 'This Studio does not answer this request.\n' : 'Open Studio with `vinaya studio`.\n')
  }

  const server = createServer((req, res) => {
    if (guard) {
      if (session && pathOf(req) === BOOTSTRAP_ROUTE) {
        session.exchange(req, res)
        return
      }
      const decision = guard.authorizeHttp(req)
      if (!decision.ok) {
        refuseRequest(res, decision)
        return
      }
      // Team mode has no bootstrap link: its route is not served, and never reaches Next.
      if (team && pathOf(req) === BOOTSTRAP_ROUTE) {
        res.statusCode = 404
        res.setHeader('cache-control', 'no-store')
        res.end()
        return
      }
    }
    const route = routes.get(pathOf(req))
    if (!guard && route && !isLocalRequest(req)) {
      res.statusCode = 403
      res.end()
      return
    }
    const run = route ? route(req, res) : handle?.(req, res)
    Promise.resolve(run).catch(() => {
      if (!res.headersSent) res.statusCode = 500
      res.end()
    })
  })

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (guard) {
      // Every upgrade, the application's and Next's hot reload alike, needs the guard's Origin: with the one-time
      // session, the cookie and the exact local Origin; in team mode, `https://` and one of the team's host names.
      const decision = guard.authorizeUpgrade(req)
      if (!decision.ok) {
        socket.end(`HTTP/1.1 ${decision.status} Refused\r\nConnection: close\r\n\r\n`)
        return
      }
    }
    const handler = sockets.get(pathOf(req))
    if (handler) {
      if (!guard && !isLocalRequest(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => handler(ws, req))
      return
    }
    if (nextUpgrades.listenerCount('upgrade') > 0) {
      nextUpgrades.emit('upgrade', req, socket, head)
      return
    }
    socket.destroy()
  })

  return {
    server,
    async listen() {
      const factory = options.next ?? (await loadNext())
      app = await factory({
        dev: options.dev,
        dir: options.dir,
        hostname: options.hostname,
        port: options.port,
        httpServer: nextUpgrades
      })
      await app.prepare()
      handle = app.getRequestHandler()
      return await new Promise<number>((resolve, reject) => {
        server.once('error', reject)
        server.listen(options.port, options.hostname, () => {
          server.off('error', reject)
          const address = server.address()
          boundPort = typeof address === 'object' && address ? address.port : options.port
          session?.arm()
          resolve(boundPort)
        })
      })
    },
    async close() {
      session?.invalidate()
      for (const client of wss.clients) client.close(1001)
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      const timer = setTimeout(() => {
        for (const client of wss.clients) client.terminate()
        server.closeAllConnections()
      }, CLOSE_GRACE_MS)
      try {
        await closed
        await app?.close?.()
      } finally {
        clearTimeout(timer)
        wss.close()
      }
    }
  }
}
