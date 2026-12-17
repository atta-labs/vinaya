/**
 * `RepoLog`'s own behaviour — ingest, deduplication, classification, paging
 * and stats (`apps/log-server/specs/server.md` §§ 3–5).
 *
 * Every request goes through `SELF`: the real Worker, in the real Workers
 * runtime, in front of a real SQLite-backed Durable Object created from this
 * package's own `wrangler.jsonc`. Nothing here stands in for the runtime, so
 * what these tests prove is what a deployed copy does.
 *
 * Each test asks `freshRepo()` for a repository name no other test uses, and
 * so gets an empty log: one repository is one object, which is the product's
 * own isolation boundary rather than a testing device (`vitest.config.ts`
 * explains why the pool's own per-test storage isolation is off).
 */

import { env, runInDurableObject, SELF } from 'cloudflare:test'
import { logEventSchemaDigest } from '@attalabs/harness/log/client/schema-digest'
import { describe, expect, it } from 'vitest'
import type { Env, RepoLog } from './repo-log'

const INGEST = 'ingest-token-for-tests'
const READ = 'read-token-for-tests'
const BASE = 'https://log.example.com'

let repoCounter = 0

/** A repository name no earlier test has used, and therefore an empty log. */
function freshRepo(): string {
  repoCounter += 1
  return `atta-labs/repo-${repoCounter}`
}

/** A valid `schema: 2` header — the shape the sender's own storage contract produces. */
function metaV2(repo: string, seq: number, eventId: string, ts = '2026-09-14T00:00:00.000Z'): Record<string, unknown> {
  return {
    schema: 2,
    ts,
    run_id: 'run-1',
    seq,
    repo,
    vinaya: '0.32.0',
    doctrine: 'doctrine@deadbeef',
    host: 'cli',
    machine: 'cafebabe',
    event_id: eventId,
    process_id: 'proc-1',
    actor_id: 'developer',
    lineage: { run: null, attempt: null, parent: null },
    input_versions: { objectives_version: null, brief_hash: null, ruling_ordinal: null, policy_digest: null },
    provenance: 'env_correlated'
  }
}

/** A valid `forge_write` `refused` event — `reason` is the free-text field a secret can land in. */
function forgeWrite(meta: Record<string, unknown>, reason: string): Record<string, unknown> {
  return {
    meta,
    subject: { issue: 725, role: 'developer' },
    kind: 'forge_write',
    event: 'refused',
    payload: {},
    op: 'issue.comment',
    target: { issue: 725 },
    reason
  }
}

/** One well-formed event line for `repo`, identified `e-<n>`. */
function line(repo: string, n: number, reason = 'ok', ts?: string): string {
  return JSON.stringify(forgeWrite(metaV2(repo, n, `e-${n}`, ts), reason))
}

function deferredFindingLine(repo: string): string {
  return JSON.stringify({
    meta: metaV2(repo, 1, 'deferred-finding'),
    subject: { issue: 725, role: 'developer' },
    kind: 'dev_review_loop',
    event: 'verdicts_read',
    payload: {},
    loop_id: 'loop-1',
    round: 2,
    head: 'sha1',
    all_approve: true,
    blockers: 0,
    findings: [
      {
        id: 'F1',
        severity: 'BLOCKER',
        location: 'apps/cli/src/fix.ts:10',
        deferral_reason: 'unchanged-line',
        description: 'redacted finding text'
      }
    ]
  })
}

function url(repo: string, path: string): string {
  return `${BASE}/v1/repos/${repo}/${path}`
}

async function post(repo: string, body: string): Promise<Response> {
  return await SELF.fetch(url(repo, 'events'), {
    method: 'POST',
    headers: { authorization: `Bearer ${INGEST}`, 'content-type': 'application/x-ndjson' },
    body
  })
}

async function read(repo: string, query = ''): Promise<Response> {
  return await SELF.fetch(`${url(repo, 'events')}${query}`, { headers: { authorization: `Bearer ${READ}` } })
}

async function stats(repo: string): Promise<Response> {
  return await SELF.fetch(url(repo, 'stats'), { headers: { authorization: `Bearer ${READ}` } })
}

type PageRow = { seq: number; status: string; event: { meta: { event_id?: string }; reason?: string } }

/**
 * The NDJSON a read page returned, one parsed envelope per line. Decoded from
 * the raw bytes rather than through `.text()`, which the runtime warns about
 * once per call for any content type it does not recognise as text.
 */
async function pageBody(response: Response): Promise<string> {
  return new TextDecoder().decode(await response.arrayBuffer())
}

async function pageLines(response: Response): Promise<PageRow[]> {
  const text = await pageBody(response)
  if (text === '') return []
  return text
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as PageRow)
}

describe('ingest stores each new event exactly once, in arrival order', () => {
  it('accepts a review event carrying optional deferred-finding fields', async () => {
    const repo = freshRepo()
    expect(await (await post(repo, deferredFindingLine(repo))).json()).toEqual({
      accepted: 1,
      duplicates: 0,
      rejected: 0,
      last_seq: 1
    })
    expect((await pageLines(await read(repo)))[0]?.status).toBe('ok')
  })

  it('stores a batch, and stores nothing new when the same batch is resent', async () => {
    const repo = freshRepo()
    const batch = [line(repo, 1), line(repo, 2)].join('\n')

    const first = await post(repo, batch)
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ accepted: 2, duplicates: 0, rejected: 0, last_seq: 2 })

    const resend = await post(repo, batch)
    expect(resend.status).toBe(200)
    expect(await resend.json()).toEqual({ accepted: 0, duplicates: 2, rejected: 0, last_seq: 2 })

    expect((await pageLines(await read(repo))).map((row) => row.seq)).toEqual([1, 2])
  })

  it('counts a mixed batch as the duplicates and the new events it actually holds', async () => {
    const repo = freshRepo()
    await post(repo, [line(repo, 1), line(repo, 2)].join('\n'))

    const mixed = await post(repo, [line(repo, 2), line(repo, 3)].join('\n'))
    expect(await mixed.json()).toEqual({ accepted: 1, duplicates: 1, rejected: 0, last_seq: 3 })

    expect((await pageLines(await read(repo))).map((row) => row.seq)).toEqual([1, 2, 3])
  })

  it('keeps arrival order, not the order of the events own sequence numbers', async () => {
    const repo = freshRepo()
    await post(repo, line(repo, 9))
    await post(repo, line(repo, 4))
    await post(repo, line(repo, 7))

    const page = await pageLines(await read(repo))
    expect(page.map((row) => row.event.meta.event_id)).toEqual(['e-9', 'e-4', 'e-7'])
  })

  it('ignores blank lines, so a body ending in a newline is not a line of its own', async () => {
    const repo = freshRepo()
    const response = await post(repo, `${line(repo, 1)}\n\n${line(repo, 2)}\n`)
    expect(await response.json()).toEqual({ accepted: 2, duplicates: 0, rejected: 0, last_seq: 2 })
  })

  it('keeps one repositorys log separate from anothers', async () => {
    const one = freshRepo()
    const other = freshRepo()
    await post(one, [line(one, 1), line(one, 2)].join('\n'))
    await post(other, line(other, 1))

    expect((await pageLines(await read(one))).length).toBe(2)
    expect((await pageLines(await read(other))).length).toBe(1)
  })

  it('reaches one log whatever the case of the repository in the path', async () => {
    const repo = freshRepo()
    await post(repo.toUpperCase(), line(repo, 1))

    const resend = await post(repo, line(repo, 1))
    expect(await resend.json()).toEqual({ accepted: 0, duplicates: 1, rejected: 0, last_seq: 1 })
  })
})

describe('no lines content makes the server refuse a request', () => {
  it('stores a line whose schema version it does not know, verbatim and marked as such', async () => {
    const repo = freshRepo()
    const future = JSON.stringify(forgeWrite({ ...metaV2(repo, 1, 'e-future'), schema: 99 }, 'from a newer sender'))

    const response = await post(repo, future)
    expect(await response.json()).toEqual({ accepted: 1, duplicates: 0, rejected: 0, last_seq: 1 })

    const [row] = await pageLines(await read(repo))
    expect(row?.status).toBe('unknown_version')
    expect(row?.event).toEqual(JSON.parse(future))
  })

  it('answers 200 and counts the bad line, so one bad line never blocks a senders queue', async () => {
    const repo = freshRepo()
    const response = await post(repo, [line(repo, 1), 'not json at all', line(repo, 2)].join('\n'))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accepted: 2, duplicates: 0, rejected: 1, last_seq: 2 })
    expect((await pageLines(await read(repo))).map((row) => row.seq)).toEqual([1, 2])
  })

  it('rejects a line with no readable identity rather than storing it', async () => {
    const repo = freshRepo()
    const identityless = JSON.stringify({ meta: { schema: 99, ts: '2026-09-14T00:00:00.000Z' }, kind: 'gate' })

    const response = await post(repo, identityless)
    expect(await response.json()).toEqual({ accepted: 0, duplicates: 0, rejected: 1, last_seq: 0 })
    expect(await pageLines(await read(repo))).toEqual([])
  })

  it('rejects a line over 1 MiB rather than storing it', async () => {
    const repo = freshRepo()
    const oversized = JSON.stringify(forgeWrite(metaV2(repo, 1, 'e-big'), 'x'.repeat(1024 * 1024 + 1)))
    expect(oversized.length).toBeGreaterThan(1024 * 1024)

    const response = await post(repo, [oversized, line(repo, 2)].join('\n'))
    expect(await response.json()).toEqual({ accepted: 1, duplicates: 0, rejected: 1, last_seq: 1 })

    const page = await pageLines(await read(repo))
    expect(page.map((row) => row.event.meta.event_id)).toEqual(['e-2'])
  })

  it('answers 413 for a body over 8 MiB, storing nothing', async () => {
    const repo = freshRepo()
    const response = await post(repo, 'x'.repeat(8 * 1024 * 1024 + 1))

    expect(response.status).toBe(413)
    expect(await pageLines(await read(repo))).toEqual([])
  })

  it('redacts again on arrival, so a secret the sender missed is not what gets stored', async () => {
    const repo = freshRepo()
    await post(repo, line(repo, 1, 'failed with gho_abcdefghijklmnopqrstuvwxyz0123456789'))

    const [row] = await pageLines(await read(repo))
    expect(row?.event.reason).toBe('failed with <redacted>')
  })

  it('stores the good events in a batch that also carries a duplicate', async () => {
    const repo = freshRepo()
    await post(repo, line(repo, 1))

    const response = await post(repo, [line(repo, 1), line(repo, 2)].join('\n'))
    expect(await response.json()).toEqual({ accepted: 1, duplicates: 1, rejected: 0, last_seq: 2 })
  })
})

describe('reading a page back from any position', () => {
  it('returns events after a position, in order, with the position to continue from', async () => {
    const repo = freshRepo()
    await post(repo, [line(repo, 1), line(repo, 2), line(repo, 3)].join('\n'))

    const first = await read(repo, '?after=0&limit=2')
    expect(first.headers.get('content-type')).toBe('application/x-ndjson')
    expect(first.headers.get('vinaya-log-next-after')).toBe('2')
    expect((await pageLines(first)).map((row) => row.seq)).toEqual([1, 2])

    const second = await read(repo, '?after=2&limit=2')
    expect(second.headers.get('vinaya-log-next-after')).toBe('3')
    expect((await pageLines(second)).map((row) => row.seq)).toEqual([3])

    const caughtUp = await read(repo, '?after=3')
    expect(await pageBody(caughtUp)).toBe('')
    expect(caughtUp.headers.get('vinaya-log-next-after')).toBe('3')
  })

  it('serves at most 1,000 lines, whatever limit is asked for', async () => {
    const repo = freshRepo()
    const batch: string[] = []
    for (let n = 1; n <= 1005; n += 1) batch.push(line(repo, n))
    await post(repo, batch.join('\n'))

    const capped = await read(repo, '?limit=5000')
    expect((await pageLines(capped)).length).toBe(1000)
    expect(capped.headers.get('vinaya-log-next-after')).toBe('1000')

    expect((await pageLines(await read(repo))).length).toBe(1000)
  })

  it('refuses a position or a limit that is not a positive whole number', async () => {
    const repo = freshRepo()
    expect((await read(repo, '?after=-1')).status).toBe(400)
    expect((await read(repo, '?after=abc')).status).toBe(400)
    expect((await read(repo, '?limit=0')).status).toBe(400)
    expect((await read(repo, '?limit=2.5')).status).toBe(400)
  })
})

describe('stats make the storage ceiling visible before it is reached', () => {
  it('reports what this repository holds', async () => {
    const repo = freshRepo()
    const first = line(repo, 1, 'ok', '2026-09-14T00:00:00.000Z')
    const second = line(repo, 2, 'ok', '2026-09-15T00:00:00.000Z')
    await post(repo, [first, second].join('\n'))
    await post(repo, 'not json at all')

    const body = (await (await stats(repo)).json()) as Record<string, unknown>
    expect(body.repo).toBe(repo)
    expect(body.events).toBe(2)
    expect(body.rejected).toBe(1)
    expect(body.last_seq).toBe(2)
    expect(body.oldest_ts).toBe('2026-09-14T00:00:00.000Z')
    expect(body.newest_ts).toBe('2026-09-15T00:00:00.000Z')
    expect(body.bytes).toBeGreaterThan(0)
  })

  it('carries the digest of the event validator the server bundled', async () => {
    const repo = freshRepo()
    const body = (await (await stats(repo)).json()) as Record<string, unknown>
    expect(body.schema_digest).toBe(logEventSchemaDigest())
    expect(body.schema_digest).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('reports an empty log without inventing a time range', async () => {
    const repo = freshRepo()
    const body = (await (await stats(repo)).json()) as Record<string, unknown>
    expect(body).toMatchObject({ repo, events: 0, rejected: 0, last_seq: 0, oldest_ts: null, newest_ts: null })
  })
})

async function rejected(repo: string): Promise<Response> {
  return await SELF.fetch(url(repo, 'rejected'), { headers: { authorization: `Bearer ${READ}` } })
}

type RejectedReport = {
  repo: string
  window: number
  reasons: { reason: string; count: number; sample: { received_at: number; line: string | null } | null }[]
  recent: { id: number; received_at: number; reason: string; line: string | null }[]
}

describe('the rejected route shows why lines were refused', () => {
  it('groups the reasons and returns the newest lines', async () => {
    const repo = freshRepo()
    await post(repo, ['not json', 'still not json', JSON.stringify({ no: 'identity' }), line(repo, 1)].join('\n'))

    const body = (await (await rejected(repo)).json()) as RejectedReport
    expect(body.repo).toBe(repo)
    expect(body.reasons.reduce((n, r) => n + r.count, 0)).toBe(3)
    expect(body.reasons.every((r) => r.count >= 1)).toBe(true)
    expect(body.recent.map((r) => r.line)).toEqual([JSON.stringify({ no: 'identity' }), 'still not json', 'not json'])
    expect(body.recent[0]?.reason).toBe('invalid:no readable meta.schema')
    expect(body.recent[0]?.id).toBeGreaterThan(body.recent[1]?.id as number)
  })

  it('returns at most twenty lines and leaves the stats count as it was', async () => {
    const repo = freshRepo()
    await post(repo, Array.from({ length: 25 }, (_, i) => `bad ${i}`).join('\n'))

    const body = (await (await rejected(repo)).json()) as RejectedReport
    expect(body.recent.length).toBe(20)
    expect(body.recent[0]?.line).toBe('bad 24')
    expect(body.reasons.reduce((n, r) => n + r.count, 0)).toBe(25)
    expect(((await (await stats(repo)).json()) as Record<string, unknown>).rejected).toBe(25)
  })

  it('groups oversized lines as one reason and keeps the stored size in the recent list', async () => {
    const repo = freshRepo()
    await post(repo, ['x'.repeat(1024 * 1024 + 1), 'y'.repeat(1024 * 1024 + 2)].join('\n'))

    const body = (await (await rejected(repo)).json()) as RejectedReport
    expect(body.reasons.map((r) => [r.reason, r.count])).toEqual([['too_large', 2]])
    expect(body.recent[0]?.reason).toBe(`too_large:${1024 * 1024 + 2}`)
    expect((body.recent[0]?.line ?? '').length).toBeLessThanOrEqual(64 * 1024)
  })

  it('gives each reason one redacted sample, capped in bytes, with its receive time', async () => {
    const repo = freshRepo()
    const secret = `Authorization: Bearer ${'a'.repeat(30)}`
    await post(repo, ['first bad', 'second bad'].join('\n'))

    const body = (await (await rejected(repo)).json()) as RejectedReport
    expect(body.reasons[0]?.count).toBe(2)
    expect(body.reasons[0]?.sample?.line).toBe('second bad')
    expect(body.reasons[0]?.sample?.received_at).toBeGreaterThan(0)

    const repo2 = freshRepo()
    await post(repo2, `${secret} ${'z'.repeat(2000)}`)
    const sample = ((await (await rejected(repo2)).json()) as RejectedReport).reasons[0]?.sample?.line ?? ''
    expect(sample).not.toContain('a'.repeat(30))
    expect(sample).toContain('<redacted>')
    expect(new TextEncoder().encode(sample).byteLength).toBeLessThanOrEqual(512)
  })

  it('reports an empty table as empty', async () => {
    const repo = freshRepo()
    expect(await (await rejected(repo)).json()).toEqual({ repo, window: 1000, reasons: [], recent: [] })
  })
})

async function replay(repo: string, token: string | null = INGEST): Promise<Response> {
  const headers: Record<string, string> = token === null ? {} : { authorization: `Bearer ${token}` }
  return await SELF.fetch(url(repo, 'rejected'), { method: 'POST', headers })
}

/**
 * Put rows straight into a repository's `rejected` table, as an older build of
 * the validator would have left them: the server under test bundles today's
 * validator, so a line it accepts today can only reach `rejected` this way.
 */
async function seedRejected(repo: string, lines: (string | null)[]): Promise<void> {
  const namespace = repoLogs()
  await runInDurableObject(namespace.get(namespace.idFromName(repo)), (_instance, state) => {
    for (const seeded of lines) {
      state.storage.sql.exec(
        'INSERT INTO rejected (received_at, reason, line) VALUES (?, ?, ?)',
        1_700_000_000_000,
        'invalid:Unrecognized key(s) in object',
        seeded
      )
    }
  })
}

type ReplayReport = { replayed: number; duplicates: number; still_rejected: number; last_seq: number }

describe('a rejected row is replayed once the validator accepts its line', () => {
  it('stores a now-valid row once, by its event_id, and counts it a duplicate on a second replay', async () => {
    const repo = freshRepo()
    await post(repo, line(repo, 1))
    await seedRejected(repo, [line(repo, 2), 'still not json'])
    const before = (await (await stats(repo)).json()) as Record<string, unknown>
    expect(before.rejected).toBe(2)

    const first = await replay(repo)
    expect(first.status).toBe(200)
    expect((await first.json()) as ReplayReport).toEqual({ replayed: 1, duplicates: 0, still_rejected: 1, last_seq: 2 })

    const rows = await pageLines(await read(repo))
    expect(rows.map((row) => [row.seq, row.event.meta.event_id])).toEqual([
      [1, 'e-1'],
      [2, 'e-2']
    ])

    const second = (await (await replay(repo)).json()) as ReplayReport
    expect(second).toEqual({ replayed: 0, duplicates: 1, still_rejected: 1, last_seq: 2 })
    expect((await pageLines(await read(repo))).length).toBe(2)

    const after = (await (await stats(repo)).json()) as Record<string, unknown>
    expect(after.rejected).toBe(2)
    expect(after.events).toBe(2)
    const report = (await (await rejected(repo)).json()) as RejectedReport
    expect(report.recent.map((r) => r.line)).toEqual(['still not json', line(repo, 2)])
  })

  it('counts a row an ingest already stored as a duplicate, never a second event', async () => {
    const repo = freshRepo()
    await post(repo, line(repo, 1))
    await seedRejected(repo, [line(repo, 1), null])

    expect((await (await replay(repo)).json()) as ReplayReport).toEqual({
      replayed: 0,
      duplicates: 1,
      still_rejected: 1,
      last_seq: 1
    })
  })

  it('refuses the read token and no token, exactly as ingest does', async () => {
    const repo = freshRepo()
    await seedRejected(repo, [line(repo, 1)])
    expect((await replay(repo, READ)).status).toBe(401)
    expect((await replay(repo, null)).status).toBe(401)
    expect((await replay(repo, 'not-the-token')).status).toBe(401)
    expect(((await (await stats(repo)).json()) as Record<string, unknown>).events).toBe(0)
  })
})

/** A live viewer's socket, with everything it has been sent and how it was closed. */
type Viewer = {
  socket: WebSocket
  messages: string[]
  closed: { code: number; reason: string } | null
}

type LiveEvent = { seq: number; status: string; event: { meta: { event_id?: string } } }

type Resync = { type: string; after: number }

/**
 * A live connection to `repo`, opened the way a viewer opens one: a WebSocket
 * upgrade carrying the feed's protocol and the read token as a second one.
 * Every message and the close frame are collected from the moment the socket
 * is accepted, so a replay the server sent during the handshake is not missed.
 */
async function openLive(repo: string, query = ''): Promise<Viewer> {
  const response = await SELF.fetch(`${url(repo, 'live')}${query}`, {
    headers: { upgrade: 'websocket', 'sec-websocket-protocol': `vinaya-log.v1, bearer.${READ}` }
  })
  expect(response.status).toBe(101)
  expect(response.headers.get('sec-websocket-protocol')).toBe('vinaya-log.v1')

  const socket = response.webSocket
  if (socket === null) throw new Error('the live route answered 101 without a socket')

  const viewer: Viewer = { socket, messages: [], closed: null }
  socket.accept()
  socket.addEventListener('message', (event) => {
    viewer.messages.push(String(event.data))
  })
  socket.addEventListener('close', (event) => {
    viewer.closed = { code: event.code, reason: event.reason }
  })
  return viewer
}

/** Wait until `viewer` has been sent at least `count` messages, or fail rather than hang. */
async function messages(viewer: Viewer, count: number): Promise<string[]> {
  const deadline = Date.now() + 5000
  while (viewer.messages.length < count && Date.now() < deadline) await settle()
  expect(viewer.messages.length).toBeGreaterThanOrEqual(count)
  return viewer.messages
}

/** Let every message already in flight arrive, so "nothing more was sent" is a real assertion. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25))
}

function liveEvents(viewer: Viewer): LiveEvent[] {
  return viewer.messages.map((message) => JSON.parse(message) as LiveEvent)
}

/** A batch of `count` well-formed events for `repo`, identified `e-1` … `e-<count>`. */
function batchOf(repo: string, count: number, from = 1): string {
  const lines: string[] = []
  for (let n = from; n < from + count; n += 1) lines.push(line(repo, n))
  return lines.join('\n')
}

describe('a live viewer receives each event the moment it is stored', () => {
  it('replays what is already stored after a position, then sends each new event as it commits', async () => {
    const repo = freshRepo()
    await post(repo, batchOf(repo, 2))

    const viewer = await openLive(repo, '?after=0')
    await messages(viewer, 2)
    await post(repo, line(repo, 3))
    await messages(viewer, 3)
    await settle()

    expect(liveEvents(viewer).map((message) => message.seq)).toEqual([1, 2, 3])
    expect(liveEvents(viewer).map((message) => message.event.meta.event_id)).toEqual(['e-1', 'e-2', 'e-3'])
    expect(liveEvents(viewer)[0]?.status).toBe('ok')
    expect(viewer.closed).toBeNull()
  })

  it('starts from the position the viewer asked for, not from the head', async () => {
    const repo = freshRepo()
    await post(repo, batchOf(repo, 3))

    const viewer = await openLive(repo, '?after=2')
    await messages(viewer, 1)
    await settle()

    expect(liveEvents(viewer).map((message) => message.seq)).toEqual([3])
  })

  it('misses no event and repeats none when an ingest commits while a viewer is connecting', async () => {
    const repo = freshRepo()
    await post(repo, batchOf(repo, 5))

    // Both requests are in flight together: the connection's catch-up query
    // and the ingest's commit race inside the one object, which is the switch
    // from catching up to live that must neither drop an event nor send one
    // twice.
    const connecting = openLive(repo, '?after=0')
    const ingesting = post(repo, batchOf(repo, 2, 6))
    const viewer = await connecting
    await ingesting

    await messages(viewer, 7)
    await settle()

    const seen = liveEvents(viewer).map((message) => message.seq)
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('says nothing to a viewer when an ingest stores only duplicates', async () => {
    const repo = freshRepo()
    await post(repo, batchOf(repo, 2))

    const viewer = await openLive(repo, '?after=2')
    await settle()
    expect(viewer.messages).toEqual([])

    const resend = await post(repo, batchOf(repo, 2))
    expect(await resend.json()).toEqual({ accepted: 0, duplicates: 2, rejected: 0, last_seq: 2 })
    await settle()
    expect(viewer.messages).toEqual([])

    await post(repo, [line(repo, 2), line(repo, 3)].join('\n'))
    await messages(viewer, 1)
    await settle()
    expect(liveEvents(viewer).map((message) => message.seq)).toEqual([3])
  })

  it('sends a viewer only its own repositorys events', async () => {
    const repo = freshRepo()
    const other = freshRepo()

    const viewer = await openLive(repo)
    await post(other, batchOf(other, 2))
    await settle()

    expect(viewer.messages).toEqual([])
  })

  it('refuses a position that is not a whole number rather than opening a socket', async () => {
    const repo = freshRepo()
    const response = await SELF.fetch(`${url(repo, 'live')}?after=-1`, {
      headers: { upgrade: 'websocket', 'sec-websocket-protocol': `vinaya-log.v1, bearer.${READ}` }
    })

    expect(response.status).toBe(400)
    expect(response.webSocket).toBeNull()
  })
})

describe('a viewer too far behind is told where to page from instead of being replayed', () => {
  it('sends one resync naming the position to page from, and closes', async () => {
    const repo = freshRepo()
    await post(repo, batchOf(repo, 1001))

    const viewer = await openLive(repo, '?after=0')
    await messages(viewer, 1)
    await settle()

    expect(viewer.messages.length).toBe(1)
    expect(JSON.parse(viewer.messages[0] as string) as Resync).toEqual({ type: 'resync', after: 0 })
    expect(viewer.closed?.code).toBe(1013)
  })

  it('catches a viewer up over the socket when it is exactly one page behind', async () => {
    const repo = freshRepo()
    await post(repo, batchOf(repo, 1001))

    const viewer = await openLive(repo, '?after=1')
    await messages(viewer, 1000)
    await settle()

    const seen = liveEvents(viewer).map((message) => message.seq)
    expect(seen.length).toBe(1000)
    expect(seen[0]).toBe(2)
    expect(seen[999]).toBe(1001)
    expect(viewer.closed).toBeNull()
  })
})

/** Whether `value` is, or holds, a WebSocket — the thing an evicted object would lose. */
function holdsSocket(value: unknown): boolean {
  if (value instanceof WebSocket) return true
  if (Array.isArray(value)) return value.some(holdsSocket)
  if (value instanceof Set) return [...value].some(holdsSocket)
  if (value instanceof Map) return [...value.values()].some(holdsSocket)
  return false
}

/**
 * The namespace the Worker forwards to. The pool hands tests the bindings from
 * `vitest.config.ts` untyped, so it is read through this package's own `Env`
 * rather than re-declared.
 */
function repoLogs(): DurableObjectNamespace<RepoLog> {
  return (env as unknown as Env).REPO_LOG
}

describe('an idle viewer costs nothing', () => {
  it('keeps every socket in the runtimes own registry and none of its own', async () => {
    const repo = freshRepo()
    const viewer = await openLive(repo)
    const namespace = repoLogs()
    // A repository name a test builds is already lower-cased, which is the form
    // the Worker derives the object's name in.
    const stub = namespace.get(namespace.idFromName(repo))

    await runInDurableObject(stub, (instance, state) => {
      // Only a socket accepted with `ctx.acceptWebSocket` appears here. One
      // held with `ws.accept()` instead would be invisible to this list — and
      // would keep the object awake and billed for as long as it stayed open.
      expect(state.getWebSockets().length).toBe(1)

      // And nothing an eviction would discard: no field of the object's own
      // references a socket, directly or through a collection.
      for (const held of Object.values(instance as unknown as Record<string, unknown>)) {
        expect(holdsSocket(held)).toBe(false)
      }
    })

    // Idle, having sent nothing — a viewer never has to — and still served by
    // the next ingest.
    await post(repo, batchOf(repo, 1))
    await messages(viewer, 1)
    expect(liveEvents(viewer).map((message) => message.seq)).toEqual([1])
    expect(viewer.closed).toBeNull()
  })

  it('reads and ignores anything a viewer does send, and keeps serving it', async () => {
    const repo = freshRepo()
    const viewer = await openLive(repo)

    viewer.socket.send('a viewer has nothing to say')
    await settle()
    expect(viewer.messages).toEqual([])
    expect(viewer.closed).toBeNull()

    await post(repo, batchOf(repo, 1))
    await messages(viewer, 1)
    expect(liveEvents(viewer).map((message) => message.seq)).toEqual([1])
  })
})

const NOTICE_ADDRESS = 'https://notify.example.com/topic'

/** One OTLP logs export holding a single record named `eventName` with string attributes. */
function otlpLogs(repo: string, eventName: string, attributes: Record<string, string>): string {
  return JSON.stringify({
    resourceLogs: [
      {
        resource: { attributes: [{ key: 'vinaya.repository', value: { stringValue: repo } }] },
        scopeLogs: [
          {
            scope: { name: 'test' },
            logRecords: [
              {
                timeUnixNano: '1795744520250000000',
                eventName,
                body: {},
                attributes: Object.entries(attributes).map(([key, value]) => ({ key, value: { stringValue: value } }))
              }
            ]
          }
        ]
      }
    ]
  })
}

const QUESTION = {
  'vinaya.work.ref': 'task 12',
  'vinaya.work.title': 'Send each question once',
  'vinaya.person.why': 'review_round_cap',
  'vinaya.person.how_to_answer': 'Post a ruling on the pull request.',
  'vinaya.event.id': 'q-1'
}

async function postOtlpLogs(repo: string, body: string): Promise<Response> {
  return await SELF.fetch(`${BASE}/v1/repos/${repo}/otlp/v1/logs`, {
    method: 'POST',
    headers: { authorization: `Bearer ${INGEST}`, 'content-type': 'application/json' },
    body
  })
}

type Sent = { url: string; body: string; type: string | null }

/** Point a repository's object at `address` (or none) and record every POST sent to the notice address, until `finish`. */
async function withNotifyAddress(
  repo: string,
  address: string | undefined,
  send: (request: Sent) => Promise<Response> | Response
): Promise<{ sent: Sent[]; finish: () => void }> {
  const namespace = repoLogs()
  await runInDurableObject(namespace.get(namespace.idFromName(repo)), (instance) => {
    const holder = instance as unknown as { env: Env }
    holder.env = { ...holder.env, NOTIFY_URL: address }
  })
  const sent: Sent[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = input instanceof Request ? input.url : String(input)
    if (!target.startsWith(NOTICE_ADDRESS)) return await original(input, init)
    const entry = { url: target, body: String(init?.body ?? ''), type: new Headers(init?.headers).get('content-type') }
    sent.push(entry)
    return await send(entry)
  }) as typeof fetch
  return {
    sent,
    finish: () => {
      globalThis.fetch = original
    }
  }
}

describe('each stored question to a person is sent once to the notification address', () => {
  it('sends one plain-text notice for a new question, none for a resend or another event', async () => {
    const repo = freshRepo()
    const notice = await withNotifyAddress(repo, NOTICE_ADDRESS, () => new Response('ok'))
    try {
      const question = otlpLogs(repo, 'vinaya.person.asked', QUESTION)
      expect((await postOtlpLogs(repo, question)).status).toBe(200)
      const resent = await postOtlpLogs(repo, question)
      expect(resent.headers.get('vinaya-log-duplicates')).toBe('1')
      await postOtlpLogs(repo, otlpLogs(repo, 'vinaya.run.alive', { 'vinaya.event.id': 'other-1' }))
      await settle()

      expect(notice.sent).toHaveLength(1)
      expect(notice.sent[0]?.type).toContain('text/plain')
      expect(notice.sent[0]?.body).toBe(
        [
          `Repository: ${repo}`,
          'Task: task 12 - Send each question once',
          'Why you are asked: review_round_cap',
          'How to answer: Post a ruling on the pull request.'
        ].join('\n')
      )
    } finally {
      notice.finish()
    }
  })

  it('sends nothing for an events ingest, and nothing when no address is set', async () => {
    const repo = freshRepo()
    const unset = await withNotifyAddress(repo, undefined, () => new Response('ok'))
    try {
      await postOtlpLogs(repo, otlpLogs(repo, 'vinaya.person.asked', QUESTION))
      await post(repo, batchOf(repo, 2))
      await settle()
      expect(unset.sent).toEqual([])
    } finally {
      unset.finish()
    }
  })

  it('answers and stores the same when the send throws or is refused', async () => {
    for (const failing of [
      () => {
        throw new Error('unreachable')
      },
      () => new Response('no', { status: 500 })
    ]) {
      const repo = freshRepo()
      const notice = await withNotifyAddress(repo, NOTICE_ADDRESS, failing)
      try {
        const response = await postOtlpLogs(repo, otlpLogs(repo, 'vinaya.person.asked', QUESTION))
        await settle()
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({})
        expect(response.headers.get('vinaya-log-stored')).toBe('1')
        expect(response.headers.get('vinaya-log-duplicates')).toBe('0')
        expect(notice.sent).toHaveLength(1)
        const records = await SELF.fetch(`${BASE}/v1/repos/${repo}/otlp/records`, {
          headers: { authorization: `Bearer ${READ}` }
        })
        expect((await records.text()).trim().split('\n')).toHaveLength(1)
      } finally {
        notice.finish()
      }
    }
  })
})
