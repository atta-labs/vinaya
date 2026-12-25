import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  configProvider,
  type ConfigProvider,
  installConfigProvider,
  type ProvidedConfig
} from '@harness/kernel/config/loader/config-provider.js'
import {
  buildSelftestLine,
  LOG_SELFTEST_OPERATION,
  type LogSelftestDeps,
  logSelftestCommand,
  realLogSelftestDeps,
  runLogSelftest,
  type SelftestReadPage
} from './log-selftest.js'
import { schemaDigestFromStats } from '@harness/kernel/log/client/log-schema-digest.js'
import { logEventSchemaDigest } from '@harness/kernel/log/client/schema-digest'

// The self-test is proved against injected seams, not a live server: every
// FAIL reason and the one PASS are a decision over `resolveDestination` /
// `post` / `read`, so each is reproducible on Linux CI with no network. The
// real HTTP wiring (`realLogSelftestDeps`) is a thin `fetch` shell over these
// same seams.

const SECRET = 'super-secret-token-value-abc123'
const NONCE = 'nonce-fixed-1'
const DIGEST = 'sha256:aaaa'

/** A page holding one event whose id is `NONCE` — what a healthy read-back returns. */
function pageWithEvent(): SelftestReadPage {
  return {
    kind: 'accepted',
    status: 200,
    nextAfter: 6,
    events: [{ seq: 6, status: 'stored', event: { meta: { event_id: NONCE } } }]
  }
}

function deps(overrides: Partial<LogSelftestDeps> = {}): { deps: LogSelftestDeps; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  const base: LogSelftestDeps = {
    resolveDestination: async () => ({
      kind: 'server',
      url: 'https://logs.example.com/v1/repos/acme/widget/events',
      headers: { authorization: `Bearer ${SECRET}` }
    }),
    resolveServerSetting: async () => ({
      url: 'https://logs.example.com/v1/repos/acme/widget/events',
      headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' }
    }),
    readReadHeaders: () => ({ authorization: 'Bearer ${VINAYA_LOG_READ_TOKEN}' }),
    resolveHeaders: () => ({ authorization: `Bearer ${SECRET}` }),
    readLastSeq: async () => ({ kind: 'accepted', status: 200, lastSeq: 5, schemaDigest: DIGEST }),
    localSchemaDigest: () => DIGEST,
    post: async () => ({ kind: 'accepted', status: 200 }),
    read: async () => pageWithEvent(),
    buildLine: () => `{"meta":{"event_id":"${NONCE}"}}\n`,
    env: { VINAYA_LOG_TOKEN: SECRET, VINAYA_LOG_READ_TOKEN: SECRET },
    newNonce: () => NONCE,
    maxPages: 20,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t)
  }
  return { deps: { ...base, ...overrides }, out, err }
}

describe('vinaya log selftest — the end-to-end round-trip (O1)', () => {
  it('PASS when the marked event is sent and read back by its own id', async () => {
    const { deps: d } = deps()
    const result = await runLogSelftest(d)
    expect(result).toEqual({ pass: true })
  })

  it('exit 0 on PASS, and prints PASS on stdout', async () => {
    const { deps: d, out, err } = deps()
    const code = await logSelftestCommand([], d)
    expect(code).toBe(0)
    expect(out.join('')).toContain('PASS')
    expect(err.join('')).toBe('')
  })

  it('exit 1 on FAIL, and prints one reason on stderr', async () => {
    const {
      deps: d,
      out,
      err
    } = deps({
      resolveDestination: async () => ({ kind: 'none', reason: 'no server destination is configured for CI delivery' })
    })
    const code = await logSelftestCommand([], d)
    expect(code).toBe(1)
    expect(out.join('')).toBe('')
    expect(err.join('')).toContain('FAIL:')
    expect(err.join('')).toContain('no server destination is configured')
  })
})

describe('vinaya log selftest — each FAIL names the one reason that stopped it (O1)', () => {
  it("'none' destination reports its own reason", async () => {
    const { deps: d } = deps({
      resolveDestination: async () => ({ kind: 'none', reason: 'this job holds no delivery credential' })
    })
    expect(await runLogSelftest(d)).toEqual({ pass: false, reason: 'this job holds no delivery credential' })
  })

  it('a folder with no fallback reason means no server is configured', async () => {
    const { deps: d } = deps({ resolveDestination: async () => ({ kind: 'folder', folder: '/tmp/logs' }) })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) expect(result.reason).toContain('no log server is configured')
  })

  it('an anchor-unreadable fallback reports the default branch could not be read', async () => {
    const { deps: d } = deps({
      resolveDestination: async () => ({
        kind: 'folder',
        folder: '/tmp/logs',
        fallbackReason: { kind: 'anchor-unreadable', intendedUrl: 'https://logs.example.com/x' }
      })
    })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain("default branch's")
      expect(result.reason).toContain('could not be read')
    }
  })

  it('an anchor-mismatch fallback reports the working-tree url is not declared', async () => {
    const { deps: d } = deps({
      resolveDestination: async () => ({
        kind: 'folder',
        folder: '/tmp/logs',
        fallbackReason: { kind: 'anchor-mismatch', intendedUrl: 'https://logs.example.com/x' }
      })
    })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) expect(result.reason).toContain('does not declare it')
  })

  it('a missing ingest credential is named before any send, by variable, never by value', async () => {
    const { deps: d } = deps({ env: { VINAYA_LOG_READ_TOKEN: SECRET } }) // VINAYA_LOG_TOKEN unset
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain('no ingest credential')
      expect(result.reason).toContain('VINAYA_LOG_TOKEN')
      expect(result.reason).not.toContain(SECRET)
    }
  })

  it('O2: FAILs, naming the variable, when the ingest token is not set in the environment', async () => {
    const { deps: d } = deps({
      env: { VINAYA_LOG_READ_TOKEN: SECRET } // VINAYA_LOG_TOKEN unset in the environment
    })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain('no ingest credential')
      expect(result.reason).toContain('VINAYA_LOG_TOKEN')
    }
  })

  it('a missing readHeaders config is a distinct reason', async () => {
    const { deps: d } = deps({ readReadHeaders: () => undefined })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) expect(result.reason).toContain('no read credential is configured')
  })

  it('a configured-but-unset read credential is named by variable', async () => {
    const { deps: d } = deps({ env: { VINAYA_LOG_TOKEN: SECRET } }) // read token unset
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain('VINAYA_LOG_READ_TOKEN')
      expect(result.reason).not.toContain(SECRET)
    }
  })

  it('a server refusing the send is reported with its status', async () => {
    const { deps: d } = deps({ post: async () => ({ kind: 'status', status: 401 }) })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain('refused the test event')
      expect(result.reason).toContain('401')
    }
  })

  it('a server refusing the read credential is reported with its status', async () => {
    const { deps: d } = deps({ read: async () => ({ kind: 'status', status: 403 }) })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain('read route')
      expect(result.reason).toContain('403')
    }
  })

  it('the event delivered but not read back is its own reason', async () => {
    // The read is caught up (no new cursor) and the event is not on the page.
    const { deps: d } = deps({
      read: async (_url, _headers, after) => ({ kind: 'accepted', status: 200, nextAfter: after, events: [] })
    })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) expect(result.reason).toContain('could not be read back')
  })

  it('an unreachable server on the stats route is reported, not treated as found', async () => {
    const { deps: d } = deps({ readLastSeq: async () => ({ kind: 'network', detail: 'ECONNREFUSED' }) })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) expect(result.reason).toContain('could not be reached')
  })
})

describe('vinaya log selftest — a server behind the validator fails before anything is sent', () => {
  it('FAILs naming the redeploy command when the server reports a different digest, sending nothing', async () => {
    let posts = 0
    const { deps: d } = deps({
      readLastSeq: async () => ({ kind: 'accepted', status: 200, lastSeq: 5, schemaDigest: 'sha256:bbbb' }),
      post: async () => {
        posts++
        return { kind: 'accepted', status: 200 }
      }
    })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain('sha256:bbbb')
      expect(result.reason).toContain(DIGEST)
      expect(result.reason).toContain('bunx wrangler deploy')
    }
    expect(posts).toBe(0)
  })

  it('FAILs naming the redeploy command when the server reports no digest at all', async () => {
    const { deps: d } = deps({
      readLastSeq: async () => ({ kind: 'accepted', status: 200, lastSeq: 5, schemaDigest: null })
    })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain('reports no event-schema digest')
      expect(result.reason).toContain('bunx wrangler deploy')
    }
  })

  it('PASSes, printing the digest, when the server reports this CLI’s own digest', async () => {
    const { deps: d, out } = deps()
    expect(await logSelftestCommand([], d)).toBe(0)
    expect(out.join('')).toContain(DIGEST)
  })

  it('reads the digest off the stats body, and only a non-empty string counts', () => {
    expect(schemaDigestFromStats({ last_seq: 1, schema_digest: DIGEST })).toBe(DIGEST)
    expect(schemaDigestFromStats({ last_seq: 1 })).toBeNull()
    expect(schemaDigestFromStats({ schema_digest: '' })).toBeNull()
    expect(schemaDigestFromStats(null)).toBeNull()
  })

  it('compares against the digest the log package computes', () => {
    expect(realLogSelftestDeps().localSchemaDigest()).toBe(logEventSchemaDigest())
  })
})

describe('vinaya log selftest — read-back pages until it finds the event (Traps)', () => {
  it('walks `after=` forward across pages until the event appears', async () => {
    const seen: number[] = []
    const { deps: d } = deps({
      readLastSeq: async () => ({ kind: 'accepted', status: 200, lastSeq: 0, schemaDigest: DIGEST }),
      read: async (_url, _headers, after) => {
        seen.push(after)
        // Two empty-but-advancing pages, then the event on the third.
        if (after < 2) return { kind: 'accepted', status: 200, nextAfter: after + 1, events: [] }
        return pageWithEvent()
      }
    })
    const result = await runLogSelftest(d)
    expect(result).toEqual({ pass: true })
    expect(seen).toEqual([0, 1, 2])
  })

  it('stops at the page bound rather than looping forever', async () => {
    let calls = 0
    const { deps: d } = deps({
      maxPages: 3,
      readLastSeq: async () => ({ kind: 'accepted', status: 200, lastSeq: 0, schemaDigest: DIGEST }),
      read: async (_url, _headers, after) => {
        calls++
        return { kind: 'accepted', status: 200, nextAfter: after + 1, events: [] }
      }
    })
    const result = await runLogSelftest(d)
    expect(result.pass).toBe(false)
    expect(calls).toBe(3)
  })
})

describe('vinaya log selftest — never prints a credential (O2)', () => {
  it('no reason or output carries the token value, on PASS or FAIL', async () => {
    for (const override of [
      {},
      { post: async () => ({ kind: 'status' as const, status: 401 }) },
      { env: { VINAYA_LOG_READ_TOKEN: SECRET } }
    ]) {
      const { deps: d, out, err } = deps(override)
      await logSelftestCommand([], d)
      expect(out.join('')).not.toContain(SECRET)
      expect(err.join('')).not.toContain(SECRET)
    }
  })
})

describe('buildSelftestLine — a schema-valid marked event carrying its own id', () => {
  it('builds a redacted operation/completed line marked log.selftest, with the given event_id', () => {
    const line = buildSelftestLine('my-event-id', 'acme/widget', new Date('2026-01-02T03:04:05.000Z'), 'run-1')
    const parsed = JSON.parse(line) as {
      kind: string
      operation: string
      meta: { event_id: string; schema: number }
    }
    expect(parsed.kind).toBe('operation')
    expect(parsed.operation).toBe(LOG_SELFTEST_OPERATION)
    expect(parsed.meta.event_id).toBe('my-event-id')
    expect(parsed.meta.schema).toBe(4)
    expect(line.endsWith('\n')).toBe(true)
  })
})

describe('vinaya log selftest — the read credential goes only to an address its own config names', () => {
  const OLDER_URL = 'https://older.example.test/v1/repos/acme/widget/events'
  const READ_HEADERS = { authorization: 'Bearer ${LOG_SELFTEST_TEST_READ_TOKEN}' }
  const realFetch = globalThis.fetch
  const realCwd = process.cwd()
  const repo = process.env.VINAYA_REPO
  let provider: ConfigProvider
  let root: string
  let calls: { url: string; authorization: string | null }[]

  /** `local` is the working tree's `logs`; the default branch names the older server. */
  function selftestWith(local: unknown) {
    writeFileSync(join(root, 'vinaya.config.json'), JSON.stringify({ logs: local }))
    process.chdir(root)
    return runLogSelftest(realLogSelftestDeps())
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-log-selftest-'))
    // Its own repository root: default-branch settings are remembered per root, so no case reads another's.
    mkdirSync(join(root, '.git'))
    calls = []
    provider = configProvider()
    const anchor = { logs: { url: OLDER_URL } } as ProvidedConfig
    installConfigProvider({
      homeDir: provider.homeDir,
      loadConfig: () => provider.loadConfig(),
      loadTrustAnchorConfig: () => anchor,
      loadTrustAnchorConfigAsync: async () => anchor
    })
    process.env.VINAYA_REPO = 'acme/widget'
    process.env.LOG_SELFTEST_TEST_READ_TOKEN = SECRET
    globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
      calls.push({ url: String(input), authorization: init?.headers?.authorization ?? null })
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
    process.chdir(realCwd)
    if (repo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = repo
    delete process.env.LOG_SELFTEST_TEST_READ_TOKEN
    installConfigProvider(provider)
    rmSync(root, { recursive: true, force: true })
  })

  it('asks the default branch’s older server nothing when the working tree names only the collector', async () => {
    const result = await selftestWith({
      otlp: { url: 'https://collector.example.test' },
      readHeaders: READ_HEADERS
    })
    expect(calls).toEqual([])
    expect(result.pass).toBe(false)
    if (!result.pass) {
      expect(result.reason).toContain(`no read credential is configured for ${OLDER_URL}`)
      expect(result.reason).not.toContain(SECRET)
    }
  })

  it('still sends the credential to the older server when the working tree names both', async () => {
    await selftestWith({ url: OLDER_URL, readHeaders: READ_HEADERS })
    expect(calls[0]).toEqual({
      url: 'https://older.example.test/v1/repos/acme/widget/stats',
      authorization: `Bearer ${SECRET}`
    })
  })
})
