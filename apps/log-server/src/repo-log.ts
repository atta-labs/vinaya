/**
 * `RepoLog` — one SQLite-backed Durable Object per repository: the store, the
 * reader, the stats reporter and the live hub for that repository's log
 * (`apps/log-server/specs/server.md` §§ 3–5).
 *
 * One object owns one repository, so every write to it is serialized: arrival
 * order is well defined and a reader's position is simply the row number. The
 * Worker has already checked the token before anything reaches here; this
 * class re-parses the path anyway (`route.ts`) rather than trusting that it
 * was the only caller.
 *
 * Identity and classification are never reimplemented here. `recordIdentity`
 * and `classifyStoredLine` come from the kernel's Log schema — the same
 * functions the sender's own storage contract uses, so the two sides can
 * never disagree about what counts as the same event, or about which lines
 * are valid.
 */

import { DurableObject } from 'cloudflare:workers'
import { classifyStoredLine, recordIdentity } from '@attalabs/harness/log/store'
import { logEventSchemaDigest } from '@attalabs/harness/log/client/schema-digest'
import { redact } from '@attalabs/harness/log/redact'
import {
  exportResponse,
  isJsonContentType,
  type OtlpRecord,
  type OtlpRefusal,
  type OtlpSignal,
  recordLine,
  runTraceId,
  splitExport
} from './otlp'
import { LIVE_SUBPROTOCOL, parseRoute, repoName, type Route } from './route'

export interface Env {
  REPO_LOG: DurableObjectNamespace<RepoLog>
  /** Write-only bearer token, accepted on the ingest route, the two OpenTelemetry ingest routes and the rejected route's replay alone. A Worker secret, never in the repository. */
  INGEST_TOKEN: string
  /** Read-only bearer token, accepted on the read, stats, rejected, live and OpenTelemetry records routes alone. A Worker secret, never in the repository. */
  READ_TOKEN: string
  /** Where a notice of each newly stored question to a person is POSTed, as plain text. A Worker secret, never in the repository; when unset nothing is sent. */
  NOTIFY_URL?: string
}

/** The name of the Log SDK's question-to-a-person event (the catalogue's `personAsked`); the contract entry the Worker reads does not export the catalogue. */
const PERSON_ASKED_EVENT = 'vinaya.person.asked'

/** The most characters of any one field a notice carries. */
const NOTICE_FIELD_MAX = 500

/** A line over this size is rejected rather than stored (spec § 3). */
export const MAX_LINE_BYTES = 1024 * 1024

/** A body over this size is `413` (spec § 5); the sender never posts more than 5 MiB. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024

/** How much of a rejected line is kept for diagnosis (spec § 4). */
const REJECTED_LINE_BYTES = 64 * 1024

/**
 * How many of the newest rejected rows the rejected route groups by reason,
 * and how many of them it returns whole (spec § 5, "Rejected"). The bound is
 * what keeps one call to a fixed number of row reads however large the table
 * has grown.
 */
export const REJECTED_GROUP_WINDOW = 1000
export const REJECTED_RECENT_MAX = 20
/** The most bytes of a rejected line a reason's `sample` carries (spec § 5, "Rejected"). */
export const REJECTED_SAMPLE_BYTES = 512

/**
 * One line's outcome on its way into `events` — the same decision for a line
 * an ingest received and for a rejected row a replay re-reads, so the two can
 * never classify the same bytes differently.
 */
type LineOutcome = { kind: 'stored'; message: string } | { kind: 'duplicate' } | { kind: 'rejected'; reason: string }

/** A trace id as the records route takes it: 32 lower-case hexadecimal digits (spec § 5, "Records"). */
const TRACE_ID = /^[0-9a-f]{32}$/

/** The read route's default and maximum page size (spec § 5). */
export const READ_LIMIT_MAX = 1000

/**
 * How far behind a live viewer may be and still be caught up over the socket
 * (spec § 5, "Live"). A viewer further behind than this is told to page with
 * the read route instead, so one connection can never replay an unbounded
 * stretch of the log down a socket.
 */
export const LIVE_CATCHUP_MAX = 1000

/**
 * The close code a resynchronising viewer is closed with: `1013`, "try again
 * later" — it reconnects after it has paged up to the position the resync
 * message named.
 */
const RESYNC_CLOSE_CODE = 1013

/**
 * `classifyStoredLine(raw, home)` rewrites absolute paths under `home` to
 * `~/…`. The server is not the machine that produced the event and has no
 * such directory, so it passes the empty string: every other redaction the
 * function applies (tokens, `Authorization: Bearer …`) still runs, and no
 * path rewriting happens here at all — the sender already redacted against
 * its own home before it posted.
 */
const NO_HOME = ''

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * A rejected line as one reason's sample: redacted with the sink's own
 * `redact` first, then cut to `REJECTED_SAMPLE_BYTES` — in that order, so a
 * secret the cut would split is already gone.
 */
function sampleLine(line: string | null): string | null {
  if (line === null) return null
  const bytes = encoder.encode(redact(line, NO_HOME))
  return bytes.byteLength <= REJECTED_SAMPLE_BYTES
    ? decoder.decode(bytes)
    : decoder.decode(bytes.subarray(0, REJECTED_SAMPLE_BYTES))
}

function byteLength(value: string): number {
  return encoder.encode(value).byteLength
}

function truncateToBytes(value: string, max: number): string {
  const bytes = encoder.encode(value)
  if (bytes.byteLength <= max) return value
  return decoder.decode(bytes.slice(0, max))
}

/** `meta.ts` of an already-parseable line, for the stats route's time range. `null` when it carries none. */
function timestampOf(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    const meta = (parsed as { meta?: unknown } | null)?.meta
    if (meta === null || typeof meta !== 'object') return null
    const ts = (meta as { ts?: unknown }).ts
    return typeof ts === 'string' ? ts : null
  } catch {
    return null
  }
}

/**
 * One stored event as both halves of the wire contract carry it: a read page's
 * NDJSON line, and a live message. `line` is already a JSON document, so the
 * envelope is assembled by concatenation rather than parsed and re-serialized
 * once per event.
 */
function envelope(seq: number, status: string, line: string): string {
  return `{"seq":${seq},"status":${JSON.stringify(status)},"event":${line}}`
}

/**
 * The upgrade answer for a live connection: the feed's protocol name alone.
 * The read token travelled in as a second subprotocol and is never echoed —
 * answering with the client's list would put it in the handshake response.
 */
function liveResponse(client: WebSocket): Response {
  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: { 'sec-websocket-protocol': LIVE_SUBPROTOCOL }
  })
}

function jsonError(status: 400 | 404 | 405 | 413 | 415, error: string): Response {
  return Response.json({ error }, { status })
}

/** A query parameter that must be a non-negative integer when present. */
function parseNonNegativeInteger(raw: string | null, fallback: number): number | 'invalid' {
  if (raw === null || raw === '') return fallback
  if (!/^\d+$/.test(raw)) return 'invalid'
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : 'invalid'
}

export class RepoLog extends DurableObject<Env> {
  private readonly sql: SqlStorage

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    // `seq` is a plain INTEGER PRIMARY KEY — the rowid alias — and never
    // AUTOINCREMENT: rows are never deleted here, so rowids are already
    // monotonic, and AUTOINCREMENT would cost one more row write per insert
    // against the free plan's daily allowance (spec § 2). The UNIQUE index on
    // `event_id` is the ONLY index: each additional one is another row
    // written per event.
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS events (
        seq         INTEGER PRIMARY KEY,
        event_id    TEXT NOT NULL UNIQUE,
        status      TEXT NOT NULL,
        ts          TEXT,
        received_at INTEGER NOT NULL,
        line        TEXT NOT NULL
      )`
    )
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS rejected (
        id          INTEGER PRIMARY KEY,
        received_at INTEGER NOT NULL,
        reason      TEXT NOT NULL,
        line        TEXT
      )`
    )
    // The OpenTelemetry records (spec § 4) share nothing with `events`: their
    // own table, their own sequence, their own refusal record. `seq` is a
    // plain rowid for the same reason `events.seq` is. Each record costs three
    // rows written — the row, the `record_id` identity index, and the
    // `trace_id` index that reads one run without a scan (spec § 2).
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS otlp_records (
        seq         INTEGER PRIMARY KEY,
        record_id   TEXT NOT NULL UNIQUE,
        kind        TEXT NOT NULL,
        trace_id    TEXT,
        received_at INTEGER NOT NULL,
        line        TEXT NOT NULL
      )`
    )
    this.sql.exec('CREATE INDEX IF NOT EXISTS otlp_records_trace_id ON otlp_records (trace_id)')
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS otlp_rejected (
        id          INTEGER PRIMARY KEY,
        received_at INTEGER NOT NULL,
        kind        TEXT NOT NULL,
        reason      TEXT NOT NULL,
        line        TEXT
      )`
    )
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const parsed = parseRoute(url, request.method)
    if (!parsed.ok) return jsonError(parsed.status, `no such route (${parsed.status})`)

    switch (parsed.route.kind) {
      case 'ingest':
        return await this.ingest(request)
      case 'read':
        return this.readPage(url)
      case 'stats':
        return this.stats(parsed.route)
      case 'rejected':
        return this.rejectedReport(parsed.route)
      case 'replay':
        return this.replayRejected()
      case 'live':
        return this.live(url)
      case 'otlp-traces':
        return await this.ingestOtlp(request, 'traces', repoName(parsed.route))
      case 'otlp-logs':
        return await this.ingestOtlp(request, 'logs', repoName(parsed.route))
      case 'otlp-records':
        return this.readOtlpRecords(url)
    }
  }

  /**
   * One OTLP/HTTP JSON export request (spec § 5, "OpenTelemetry"), stored in
   * one SQLite transaction: every record of a request answered `200` is
   * stored, a duplicate, or refused and kept in `otlp_rejected`, and a request
   * that throws stores none of them. One refused record never refuses the
   * request: the rest are stored and the export response's partial success
   * counts the refused ones.
   *
   * Only `otlp_records` and `otlp_rejected` are written. Nothing here touches
   * `events`, `rejected` or a live viewer.
   */
  private async ingestOtlp(request: Request, signal: OtlpSignal, repo: string): Promise<Response> {
    if (!isJsonContentType(request.headers.get('content-type'))) {
      return jsonError(415, 'the OpenTelemetry routes take OTLP JSON: content-type application/json')
    }
    const declared = request.headers.get('content-length')
    if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) {
      return jsonError(413, 'body over 8 MiB')
    }
    const bytes = await request.arrayBuffer()
    if (bytes.byteLength > MAX_BODY_BYTES) return jsonError(413, 'body over 8 MiB')

    let body: unknown
    try {
      body = JSON.parse(decoder.decode(bytes))
    } catch {
      return jsonError(400, 'the body is not JSON')
    }
    const split = splitExport(signal, body)
    if (!split.ok) return jsonError(split.status ?? 400, split.error)

    const receivedAt = Date.now()
    let stored = 0
    let duplicates = 0
    /** The notices this request's own new question rows become. */
    let notices: string[] = []
    this.ctx.storage.transactionSync(() => {
      // Reset inside the closure, as an events ingest does: a retried
      // transaction must not fold an abandoned attempt's counts in.
      stored = 0
      duplicates = 0
      notices = []
      for (const record of split.records) {
        if (this.storeOtlpRecord(record, receivedAt)) {
          stored += 1
          const notice = questionNotice(record, repo)
          if (notice !== null) notices.push(notice)
        } else duplicates += 1
      }
      for (const refusal of split.refused) this.recordOtlpRefusal(refusal, receivedAt)
    })

    // After the commit, never inside it, and only for rows this request inserted.
    this.notify(notices)

    return Response.json(exportResponse(signal, split.refused), {
      headers: {
        'vinaya-log-stored': String(stored),
        'vinaya-log-duplicates': String(duplicates),
        'vinaya-log-refused': String(split.refused.length)
      }
    })
  }

  /** Insert one record under its identity (spec § 3); `false` when that identity is already stored. */
  private storeOtlpRecord(record: OtlpRecord, receivedAt: number): boolean {
    const inserted = this.sql
      .exec(
        `INSERT OR IGNORE INTO otlp_records (record_id, kind, trace_id, received_at, line)
         VALUES (?, ?, ?, ?, ?) RETURNING seq`,
        record.recordId,
        record.kind,
        record.traceId,
        receivedAt,
        record.line
      )
      .toArray()
    return inserted.length > 0
  }

  private recordOtlpRefusal(refusal: OtlpRefusal, receivedAt: number): void {
    this.sql.exec(
      'INSERT INTO otlp_rejected (received_at, kind, reason, line) VALUES (?, ?, ?, ?)',
      receivedAt,
      refusal.kind,
      refusal.reason,
      truncateToBytes(refusal.line, REJECTED_LINE_BYTES)
    )
  }

  /**
   * A page of stored OpenTelemetry records after `after`, in arrival order,
   * at most `limit` (default and maximum `1000`), with the same paging rules
   * and `vinaya-log-next-after` header as the events read route. `run=<run
   * id>` keeps one run's records: those on the trace the Log SDK derives from
   * that run id, read through the `trace_id` index rather than a scan.
   * `trace=<trace id>` keeps one trace's records the same way, for a caller
   * that holds a record and not its run's id; it cannot be sent with `run`.
   * Every response also carries `vinaya-log-last-seq`, the newest stored
   * record's `seq` (`0` when none), whatever the parameters ask for.
   */
  private readOtlpRecords(url: URL): Response {
    const after = parseNonNegativeInteger(url.searchParams.get('after'), 0)
    if (after === 'invalid') return jsonError(400, 'after must be a non-negative integer')

    const requested = parseNonNegativeInteger(url.searchParams.get('limit'), READ_LIMIT_MAX)
    if (requested === 'invalid' || requested === 0) return jsonError(400, 'limit must be a positive integer')
    const limit = Math.min(requested, READ_LIMIT_MAX)

    const run = url.searchParams.get('run')
    if (run === '') return jsonError(400, 'run must be a run id when present')

    const trace = url.searchParams.get('trace')
    if (trace !== null && !TRACE_ID.test(trace)) {
      return jsonError(400, 'trace must be 32 lower-case hexadecimal digits when present')
    }
    if (trace !== null && run !== null) return jsonError(400, 'trace and run cannot be sent together')
    const oneTrace = trace ?? (run === null ? null : runTraceId(run))

    type Row = { seq: number; kind: string; received_at: number; line: string }
    const rows = (
      oneTrace === null
        ? this.sql.exec<Row>(
            'SELECT seq, kind, received_at, line FROM otlp_records WHERE seq > ? ORDER BY seq LIMIT ?',
            after,
            limit
          )
        : this.sql.exec<Row>(
            'SELECT seq, kind, received_at, line FROM otlp_records WHERE trace_id = ? AND seq > ? ORDER BY seq LIMIT ?',
            oneTrace,
            after,
            limit
          )
    ).toArray()

    const body = rows
      .map((row) => `${recordLine(Number(row.seq), row.kind, row.line, Number(row.received_at))}\n`)
      .join('')
    const last = rows[rows.length - 1]
    const nextAfter = last === undefined ? after : Number(last.seq)

    // The newest stored position, read as `MAX(rowid)` (`seq` is the rowid), one b-tree seek rather than a scan.
    const newest = this.sql.exec<{ seq: number | null }>('SELECT MAX(rowid) AS seq FROM otlp_records').one()

    return new Response(body, {
      headers: {
        'content-type': 'application/x-ndjson',
        'vinaya-log-next-after': String(nextAfter),
        'vinaya-log-last-seq': String(newest.seq === null ? 0 : Number(newest.seq))
      }
    })
  }

  /**
   * One ingest is one SQLite transaction (spec § 4): a request answered `200`
   * has every one of its lines durably stored, counted as a duplicate, or
   * recorded as rejected, and a request that throws stores none of them.
   *
   * Content never makes the server refuse the body (spec § 3) — a sender
   * whose queue holds one bad line must not be stuck behind it forever, so a
   * well-formed request is always `200` and the bad line is counted as
   * rejected.
   */
  private async ingest(request: Request): Promise<Response> {
    const declared = request.headers.get('content-length')
    if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) {
      return jsonError(413, 'body over 8 MiB')
    }

    // Read as bytes, not `.text()`: the size limit is a byte limit, and a
    // second pass over the decoded string to measure it would cost a full
    // extra encode of every batch.
    const bytes = await request.arrayBuffer()
    if (bytes.byteLength > MAX_BODY_BYTES) return jsonError(413, 'body over 8 MiB')

    const lines = decoder
      .decode(bytes)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)

    const receivedAt = Date.now()
    let accepted = 0
    let duplicates = 0
    let rejected = 0
    /** The messages this ingest's own new rows become, in `seq` order. */
    let stored: string[] = []

    this.ctx.storage.transactionSync(() => {
      // Reset inside the closure: a transaction the runtime retries must not
      // fold the abandoned attempt's counts into the one that commits.
      accepted = 0
      duplicates = 0
      rejected = 0
      stored = []

      for (const raw of lines) {
        const outcome = this.storeLine(raw, receivedAt)
        if (outcome.kind === 'rejected') {
          this.recordRejected(receivedAt, outcome.reason, raw)
          rejected += 1
        } else if (outcome.kind === 'duplicate') {
          duplicates += 1
        } else {
          accepted += 1
          stored.push(outcome.message)
        }
      }
    })

    // After the transaction commits, never inside it: a live viewer is told
    // about an event only once that event is durably stored, and only about
    // the rows this ingest actually inserted — never about its duplicates.
    this.broadcast(stored)

    return Response.json({ accepted, duplicates, rejected, last_seq: this.lastSeq() })
  }

  /**
   * Classify one line and, when it has an identity, insert it into `events`
   * (spec § 3). Never writes `rejected`: a caller decides what a refused line
   * becomes — an ingest records it, a replay leaves the row it came from
   * exactly as it is. Runs inside the caller's transaction.
   */
  private storeLine(raw: string, receivedAt: number): LineOutcome {
    const size = byteLength(raw)
    if (size > MAX_LINE_BYTES) return { kind: 'rejected', reason: `too_large:${size}` }

    const record = classifyStoredLine(raw, NO_HOME)
    if (record.status === 'invalid') return { kind: 'rejected', reason: `invalid:${record.reason}` }

    // Spec § 3: an event's identity is `recordIdentity`'s answer for the
    // object being stored — `event_id` for a `schema: 2` line, the
    // `run_id`/`seq` pair for a `schema: 1` one. A validated line is
    // identified from the validated event itself, so the stored row and
    // its identity can never be read off two different objects; a line
    // whose schema version this build does not know has only its raw
    // form, and `classifyStoredLine` already read the same function over
    // it.
    const identity = record.status === 'ok' ? recordIdentity(record.event) : record.identity
    if (identity === null) return { kind: 'rejected', reason: 'no_identity' }

    // `ok` stores the re-redacted line the read boundary produced;
    // `unknown_version` stores the line verbatim — a newer sender talking
    // to an older server loses nothing, and a line this build cannot
    // validate is also one it must not rewrite.
    const line = record.status === 'ok' ? record.postLine : record.raw
    const ts = record.status === 'ok' ? record.event.meta.ts : timestampOf(raw)

    // `RETURNING seq` yields a row only when the insert actually stored
    // one, so a resend of an already-stored identity is counted as a
    // duplicate rather than mistaken for a new event.
    const inserted = this.sql
      .exec(
        `INSERT OR IGNORE INTO events (event_id, status, ts, received_at, line)
         VALUES (?, ?, ?, ?, ?) RETURNING seq`,
        identity,
        record.status,
        ts,
        receivedAt,
        line
      )
      .toArray()

    const row = inserted[0] as { seq: number } | undefined
    if (row === undefined) return { kind: 'duplicate' }
    return { kind: 'stored', message: envelope(Number(row.seq), record.status, line) }
  }

  /**
   * Re-run the newest `REJECTED_GROUP_WINDOW` rejected rows through the same
   * per-line decision ingest makes (spec § 5, "Replay"), for the day the
   * server's validator catches up with a sender's: a row whose line validates
   * now becomes an ordinary event, identified by its `event_id` like any
   * other, so a line stored already — by an earlier replay, or resent by its
   * sender after the redeploy — is a duplicate and inserts nothing.
   *
   * **Nothing in `rejected` is deleted or updated, and no row is
   * renumbered.** § 4's never-delete rule is what lets the stats route read
   * both counts as `MAX(rowid)`; a replayed row stays as the record of what
   * was refused and when, and a second replay finds its event already stored.
   * The window is read by `id` descending exactly as the rejected report
   * reads it — a bounded read of the table's tail, never a scan — and walked
   * oldest first, so the replayed events keep the order they arrived in. Each
   * keeps the time the server first received it.
   *
   * One replay is one transaction, and its new rows reach live viewers only
   * after it commits, exactly as an ingest's do.
   */
  private replayRejected(): Response {
    let replayed = 0
    let duplicates = 0
    let stillRejected = 0
    let stored: string[] = []

    this.ctx.storage.transactionSync(() => {
      replayed = 0
      duplicates = 0
      stillRejected = 0
      stored = []

      const rows = this.sql
        .exec<{ id: number; received_at: number; line: string | null }>(
          'SELECT id, received_at, line FROM rejected ORDER BY id DESC LIMIT ?',
          REJECTED_GROUP_WINDOW
        )
        .toArray()
        .reverse()

      for (const row of rows) {
        // A row with no line kept, or one cut to its first 64 KiB, cannot be
        // the event it was: the first fails here, the second fails to parse.
        if (row.line === null) {
          stillRejected += 1
          continue
        }
        const outcome = this.storeLine(row.line, Number(row.received_at))
        if (outcome.kind === 'rejected') {
          stillRejected += 1
        } else if (outcome.kind === 'duplicate') {
          duplicates += 1
        } else {
          replayed += 1
          stored.push(outcome.message)
        }
      }
    })

    this.broadcast(stored)

    return Response.json({ replayed, duplicates, still_rejected: stillRejected, last_seq: this.lastSeq() })
  }

  private recordRejected(receivedAt: number, reason: string, raw: string): void {
    this.sql.exec(
      'INSERT INTO rejected (received_at, reason, line) VALUES (?, ?, ?)',
      receivedAt,
      reason,
      truncateToBytes(raw, REJECTED_LINE_BYTES)
    )
  }

  /**
   * A page of stored events after `after`, in `seq` order, at most `limit`
   * (default and maximum `1000`). `vinaya-log-next-after` carries the `seq`
   * to pass as `after` for the next page; an empty body means the reader is
   * caught up.
   */
  private readPage(url: URL): Response {
    const after = parseNonNegativeInteger(url.searchParams.get('after'), 0)
    if (after === 'invalid') return jsonError(400, 'after must be a non-negative integer')

    const requested = parseNonNegativeInteger(url.searchParams.get('limit'), READ_LIMIT_MAX)
    if (requested === 'invalid' || requested === 0) return jsonError(400, 'limit must be a positive integer')
    const limit = Math.min(requested, READ_LIMIT_MAX)

    const rows = this.sql
      .exec<{ seq: number; status: string; line: string }>(
        'SELECT seq, status, line FROM events WHERE seq > ? ORDER BY seq LIMIT ?',
        after,
        limit
      )
      .toArray()

    const body = rows.map((row) => `${envelope(Number(row.seq), row.status, row.line)}\n`).join('')
    const last = rows[rows.length - 1]
    const nextAfter = last === undefined ? after : Number(last.seq)

    return new Response(body, {
      headers: {
        'content-type': 'application/x-ndjson',
        'vinaya-log-next-after': String(nextAfter)
      }
    })
  }

  /**
   * What this repository holds, so the free plan's storage ceiling (spec § 2)
   * is visible long before it arrives.
   *
   * `events` and `rejected` are `MAX(rowid)`, not `COUNT(*)`: rows are never
   * deleted here — the same invariant that lets `seq` skip AUTOINCREMENT — so
   * the two are equal, and `MAX(rowid)` reads one row where `COUNT(*)` reads
   * every one of them. At eighteen months of the measured volume a counting
   * scan would be millions of row reads for one stats call, against a daily
   * read allowance of five million. A later change that deletes rows (the
   * archiving § 2 names as the planned answer to the storage ceiling) has to
   * replace this with real counters in the same change.
   *
   * `schema_digest` is the structural digest of the event validator this
   * build bundled (`logEventSchemaDigest`), the value the CLI compares with
   * its own to see a server deployed from a different schema.
   */
  private stats(route: Route): Response {
    const lastSeq = this.lastSeq()
    const oldest = this.sql.exec<{ ts: string | null }>('SELECT ts FROM events ORDER BY seq ASC LIMIT 1').toArray()[0]
    const newest = this.sql.exec<{ ts: string | null }>('SELECT ts FROM events ORDER BY seq DESC LIMIT 1').toArray()[0]
    const lastRejected = this.sql.exec<{ id: number }>('SELECT id FROM rejected ORDER BY id DESC LIMIT 1').toArray()[0]

    return Response.json({
      repo: repoName(route),
      events: lastSeq,
      rejected: lastRejected === undefined ? 0 : Number(lastRejected.id),
      bytes: this.sql.databaseSize,
      oldest_ts: oldest?.ts ?? null,
      newest_ts: newest?.ts ?? null,
      last_seq: lastSeq,
      schema_digest: logEventSchemaDigest()
    })
  }

  /**
   * Why lines were refused (spec § 5, "Rejected"): the newest
   * `REJECTED_GROUP_WINDOW` rejected rows counted by reason, and the newest
   * `REJECTED_RECENT_MAX` of them with the truncated line the table holds.
   *
   * A `too_large:<bytes>` reason carries the line's size, which would make
   * every oversized line its own group, so those group as `too_large`. The
   * window is a bounded read of the table's tail, never a scan of all of it:
   * reads are budgeted (spec § 2).
   */
  private rejectedReport(route: Route): Response {
    const samples = new Map<string, { received_at: number; line: string | null }>()
    for (const row of this.sql
      .exec<{ reason: string; received_at: number; line: string | null }>(
        `SELECT g.reason AS reason, r.received_at AS received_at, r.line AS line
           FROM (SELECT CASE WHEN reason LIKE 'too_large:%' THEN 'too_large' ELSE reason END AS reason, MAX(id) AS id
                   FROM (SELECT id, reason FROM rejected ORDER BY id DESC LIMIT ?)
                  GROUP BY 1) AS g
           JOIN rejected AS r ON r.id = g.id`,
        REJECTED_GROUP_WINDOW
      )
      .toArray()) {
      samples.set(row.reason, { received_at: Number(row.received_at), line: sampleLine(row.line) })
    }

    const reasons = this.sql
      .exec<{ reason: string; count: number }>(
        `SELECT CASE WHEN reason LIKE 'too_large:%' THEN 'too_large' ELSE reason END AS reason, COUNT(*) AS count
           FROM (SELECT reason FROM rejected ORDER BY id DESC LIMIT ?)
          GROUP BY 1
          ORDER BY count DESC, reason ASC`,
        REJECTED_GROUP_WINDOW
      )
      .toArray()
      .map((row) => ({ reason: row.reason, count: Number(row.count), sample: samples.get(row.reason) ?? null }))

    const recent = this.sql
      .exec<{ id: number; received_at: number; reason: string; line: string | null }>(
        'SELECT id, received_at, reason, line FROM rejected ORDER BY id DESC LIMIT ?',
        REJECTED_RECENT_MAX
      )
      .toArray()
      .map((row) => ({
        id: Number(row.id),
        received_at: Number(row.received_at),
        reason: row.reason,
        line: row.line
      }))

    return Response.json({
      repo: repoName(route),
      window: REJECTED_GROUP_WINDOW,
      reasons,
      recent
    })
  }

  /**
   * A live viewer (spec § 5, "Live"): every stored event after `after`, then
   * each new event the moment its ingest commits, in `seq` order, with no gap
   * and no repeat across the switch from catching up to live.
   *
   * **Everything here happens in one synchronous turn of the object, with no
   * `await` anywhere in it.** The object is single-threaded only for as long
   * as it does not yield: an `await` between reading the catch-up rows and
   * registering the socket would let an ingest commit in between, and that
   * event would be missed by both halves — the query had already run, and the
   * socket was not yet registered to be broadcast to. Nothing sent after
   * registration can repeat a replayed row either: the replay ends at the
   * stored head, and a broadcast only ever carries rows inserted after it.
   *
   * The socket is accepted with the hibernation API, so an idle viewer costs
   * nothing, and no viewer is kept in an instance field: `ctx.getWebSockets()`
   * is the only registry, and it survives the object being evicted from
   * memory while its sockets stay open.
   */
  private live(url: URL): Response {
    const after = parseNonNegativeInteger(url.searchParams.get('after'), 0)
    if (after === 'invalid') return jsonError(400, 'after must be a non-negative integer')

    const pair = new WebSocketPair()
    const client = pair[0] as WebSocket
    const server = pair[1] as WebSocket
    this.ctx.acceptWebSocket(server)

    // Further behind than one page: replaying it down the socket is unbounded
    // work for one connection, so the viewer is told where to page from with
    // the read route and closed. It reconnects once it has caught up.
    if (this.lastSeq() - after > LIVE_CATCHUP_MAX) {
      server.send(JSON.stringify({ type: 'resync', after }))
      server.close(RESYNC_CLOSE_CODE, 'page with the read route from the position in the resync message')
      return liveResponse(client)
    }

    const rows = this.sql
      .exec<{ seq: number; status: string; line: string }>(
        'SELECT seq, status, line FROM events WHERE seq > ? ORDER BY seq LIMIT ?',
        after,
        LIVE_CATCHUP_MAX
      )
      .toArray()
    for (const row of rows) server.send(envelope(Number(row.seq), row.status, row.line))

    return liveResponse(client)
  }

  /**
   * One message per event to every open viewer, in `seq` order.
   *
   * A send that throws is a viewer that has gone away between its last frame
   * and this one; it must never fail the ingest that is broadcasting, whose
   * events are already stored, so that socket is abandoned and the rest are
   * served.
   */
  private broadcast(lines: readonly string[]): void {
    if (lines.length === 0) return
    for (const socket of this.ctx.getWebSockets()) {
      try {
        for (const line of lines) socket.send(line)
      } catch {
        // A closed or closing socket. The runtime drops it from
        // `getWebSockets()` on its own; there is nothing to clean up here.
      }
    }
  }

  /**
   * One POST of plain text per newly stored question to a person, to the
   * address in the `NOTIFY_URL` secret (spec § 5, "Notice"). Nothing is sent
   * when the secret is unset. The send runs under `waitUntil`, so the ingest's
   * answer never waits for it, and a send that fails or is refused is dropped:
   * the records are already stored, and there is exactly one attempt.
   */
  private notify(notices: readonly string[]): void {
    const url = this.env.NOTIFY_URL
    if (url === undefined || url === '' || notices.length === 0) return
    for (const notice of notices) {
      try {
        this.ctx.waitUntil(
          (async () => {
            try {
              await fetch(url, {
                method: 'POST',
                headers: { 'content-type': 'text/plain; charset=utf-8' },
                body: notice
              })
            } catch {
              // A failed send changes nothing about the ingest.
            }
          })()
        )
      } catch {
        // Nothing else to do: the ingest's answer does not depend on the notice.
      }
    }
  }

  /**
   * A viewer never has to send anything to stay connected (spec § 5): the
   * runtime answers protocol pings itself, and an incoming message costs
   * twenty times an outgoing one, so anything a viewer does send is read and
   * ignored rather than answered.
   */
  override webSocketMessage(): void {}

  /**
   * Finish the closing handshake from this end. `1005` (no code in the peer's
   * frame) and `1006` (the connection dropped without one) cannot be sent
   * back, so those close normally instead.
   */
  override webSocketClose(socket: WebSocket, code: number): void {
    socket.close(code === 1005 || code === 1006 ? 1000 : code)
  }

  /** The highest stored `seq`, or `0` when nothing is stored — one row read, never a scan. */
  private lastSeq(): number {
    const row = this.sql.exec<{ seq: number }>('SELECT seq FROM events ORDER BY seq DESC LIMIT 1').toArray()[0]
    return row === undefined ? 0 : Number(row.seq)
  }
}

type OtlpJson = Record<string, unknown>

function asObject(value: unknown): OtlpJson | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as OtlpJson) : null
}

function firstOf(value: unknown): OtlpJson | null {
  return Array.isArray(value) ? asObject(value[0]) : null
}

/** The string attributes of an OTLP `attributes` array, by key. */
function stringAttributes(list: unknown): Map<string, string> {
  const found = new Map<string, string>()
  if (!Array.isArray(list)) return found
  for (const entry of list) {
    const item = asObject(entry)
    const value = asObject(item?.value)
    if (item !== null && typeof item.key === 'string' && typeof value?.stringValue === 'string') {
      found.set(item.key, value.stringValue)
    }
  }
  return found
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= NOTICE_FIELD_MAX ? flat : `${flat.slice(0, NOTICE_FIELD_MAX)}…`
}

function present(...values: (string | undefined)[]): string[] {
  return values.filter((part): part is string => part !== undefined && part.trim() !== '').map(oneLine)
}

/**
 * The plain-text notice for a stored record that is a question to a person,
 * or `null` for any other record. It carries the repository, the task, why the
 * person is asked and how to answer: the event's own redacted fields and
 * nothing else.
 */
function questionNotice(record: OtlpRecord, route: string): string | null {
  if (record.kind !== 'log') return null
  let document: unknown
  try {
    document = JSON.parse(record.line)
  } catch {
    return null
  }
  const group = firstOf(asObject(document)?.resourceLogs)
  const entry = firstOf(firstOf(group?.scopeLogs)?.logRecords)
  if (entry === null || entry.eventName !== PERSON_ASKED_EVENT) return null

  const resource = stringAttributes(asObject(group?.resource)?.attributes)
  const own = stringAttributes(entry.attributes)
  const repository = present(resource.get('vinaya.repository'))[0] ?? route
  const task = present(own.get('vinaya.work.ref'), own.get('vinaya.work.title'))
  const why = present(own.get('vinaya.person.decision'), own.get('vinaya.person.why'))
  const how = present(own.get('vinaya.person.how_to_answer'))

  return [
    `Repository: ${repository}`,
    `Task: ${task.length === 0 ? 'not named' : task.join(' - ')}`,
    `Why you are asked: ${why.length === 0 ? 'not stated' : why.join(' - ')}`,
    `How to answer: ${how.length === 0 ? 'not stated' : how[0]}`
  ].join('\n')
}
