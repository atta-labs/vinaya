import { afterEach, describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FINDINGS_ROUTE, PROPOSALS_ROUTE } from '../../lib/findings/types.ts'
import { createStudioHost, type NextFactory, type StudioHost } from '../host.ts'
import { BOOTSTRAP_ROUTE, createLaunchSecret } from '../session.ts'
import { createStatisticsService, type StatisticsServiceDeps } from '../statistics/service.ts'
import { registerFindings } from './register.ts'
import { type Checkout, checkout } from './test-store.ts'

const hosts: StudioHost[] = []
const made: Checkout[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.close()))
  for (const one of made.splice(0)) one.remove()
})

const next: NextFactory = () => ({ prepare: async () => {}, getRequestHandler: () => (_req, res) => void res.end() })

const FOLDER = '/private/folder/of/a-person'
const ADDRESS = 'https://log.internal.example/records'
const CREDENTIAL = 'credential-value-123'
const failure = `EACCES ${FOLDER} at ${ADDRESS} with ${CREDENTIAL}`

async function start(collect: NonNullable<StatisticsServiceDeps['collect']>, one = checkout()) {
  made.push(one)
  const secret = createLaunchSecret()
  const host = createStudioHost({
    dir: '.',
    hostname: '127.0.0.1',
    port: 0,
    dev: false,
    next,
    session: { secret },
    repositories: [one.repository],
    compose: (composition) =>
      registerFindings(
        composition,
        createStatisticsService({
          repositories: composition.repositories,
          placeOf: () => one.place,
          env: {},
          fetch: async () => new Response(''),
          now: composition.clock,
          collect
        })
      )
  })
  hosts.push(host)
  const base = `http://127.0.0.1:${await host.listen()}`
  const exchange = await fetch(`${base}${BOOTSTRAP_ROUTE}?token=${secret}`, { redirect: 'manual' })
  const cookie = (exchange.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  return { base, cookie, one }
}

const throwing = async (): Promise<never> => {
  throw new Error(failure)
}

describe('the registered routes', () => {
  test('answer with the session, are refused without it, and refuse a POST', async () => {
    const { base, cookie } = await start(throwing)
    for (const route of [FINDINGS_ROUTE, PROPOSALS_ROUTE]) {
      const answered = await fetch(`${base}${route}`, { headers: { cookie } })
      expect(answered.status).toBe(200)
      expect(answered.headers.get('cache-control')).toBe('no-store')
      expect((await answered.json()).repository).toBe('acme/one')
      expect((await fetch(`${base}${route}`)).ok).toBe(false)
      expect((await fetch(`${base}${route}`, { headers: { cookie, origin: 'http://evil.example' } })).ok).toBe(false)
      const posted = await fetch(`${base}${route}`, { method: 'POST', headers: { cookie, origin: base } })
      expect(posted.status).toBe(405)
    }
  })

  test('add no folder, address or credential to an answer, whatever the reading fails with', async () => {
    const failed = async () => ({
      runsRead: 0,
      summariesAdded: 0,
      unfinished: 0,
      noRunStart: 0,
      server: { state: 'failed' as const, kind: 'unreachable' as const, message: failure }
    })
    const unreadable = checkout()
    writeFileSync(join(unreadable.repoRoot, 'vinaya.config.json'), `{ "${CREDENTIAL}": `)
    for (const { base, cookie, one } of [await start(throwing), await start(failed), await start(failed, unreadable)]) {
      for (const route of [FINDINGS_ROUTE, PROPOSALS_ROUTE]) {
        const text = await (await fetch(`${base}${route}`, { headers: { cookie } })).text()
        expect(text).toContain('sources')
        for (const secret of [FOLDER, ADDRESS, CREDENTIAL, one.root]) expect(text).not.toContain(secret)
      }
    }
  })
})
