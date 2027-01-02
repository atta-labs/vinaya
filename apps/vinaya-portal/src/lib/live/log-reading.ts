import { randomUUID } from 'node:crypto'
import { applyTrust, createLineReader, createOrdering, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import {
  createPictureService,
  createServerFeed,
  type FetchLike,
  openingPosition,
  type PictureService,
  type RepositorySnapshot,
  repositoryView,
  taskView,
  terminalPage
} from '@vinaya/mission-control-reading'
import { LOG_SETTINGS } from '@attalabs/vinaya-log-sdk/settings-catalogue'
import { createCatalogue, openSettingsText } from '@attalabs/vinaya-settings/text'
import config from '@repository-config'
import {
  LIVE_REPOSITORY,
  LIVE_REPOSITORY_ID,
  type LiveFailure,
  type LivePictureReply,
  type LiveTerminalReply,
  parseLivePicture
} from './wire'
import { withoutHomeName, withoutHomeNames } from './home-name'

/* The live page's one way to the Log. It holds a single Mission Control picture of a single repository per server
   instance, read with the Brain's own reading, and brings it up to date when a request finds it old. It keeps no timer, so
   it runs in a function that sleeps between requests. The repository and the records route are fixed in this file. */

/** The environment variable that holds the Log's read token, as the repository's own configuration names it. */
export const READ_TOKEN_VARIABLE = 'VINAYA_LOG_READ_TOKEN'
/** Optional: the origin of another Log server. Only its origin is used, never a path. */
export const LOG_SERVER_VARIABLE = 'VINAYA_LOG_SERVER_URL'

/** A picture read less than this long ago is served as it is: however many visitors ask, the Log is read once in it. */
export const FRESH_MS = 3_000
/** The longest one request waits for the Log; the reading itself goes on for the next request. */
export const WAIT_MS = 25_000
const KEEP_EVERY_MS = 5 * 60_000
const KEPT_MS = 24 * 60 * 60_000
/** The longest one page of records may take. */
const REQUEST_MS = 10_000
/** Records an opening reads back, and the step its start is aligned to, so server instances start at the same place. */
export const STRETCH = 5_000
export const ALIGN = 2_500
/** Extra reads an opening makes, at most, for records held back behind a missing one. */
const SETTLING_READS = 6
/** Tasks that left the board, still shown as finished work. */
export const FINISHED_KEPT = 6

/** The zone the server names times in. Its own machine's zone means nothing to a visitor; the page reads its own. */
const SERVER_TIME_ZONE = 'UTC'

export type LiveReading = {
  picture(): Promise<LivePictureReply | LiveFailure>
  missionControl(): Promise<LivePictureReply | LiveFailure | { kept: string }>
  terminal(task: number, after: number): Promise<LiveTerminalReply | 'not-found' | LiveFailure>
  settled(): Promise<void>
}

type KeepPicture = {
  load(): Promise<unknown>
  save(picture: string): Promise<void>
}

export type LiveReadingOptions = {
  env: Record<string, string | undefined>
  fetchImpl: FetchLike
  clock?: () => number
  waitMs?: number
  keep?: KeepPicture
}

/** The one setting this page reads of the repository's file, which is built into it. */
const LOG_SERVER = LOG_SETTINGS.otlpUrl.name
const LOG_SERVER_SETTINGS = createCatalogue({ teamFile: 'vinaya.config.json', machineFile: '', ownFile: '' }, [
  LOG_SETTINGS.otlpUrl
])

/** The records route of the one repository, on the configured Log server or on another one named by its origin. */
export function recordsBase(serverUrl: string | undefined, team: string = JSON.stringify(config)): string {
  const { origin } = new URL(serverUrl || (openSettingsText(LOG_SERVER_SETTINGS, { team }).get(LOG_SERVER) as string))
  return `${origin}/v1/repos/${LIVE_REPOSITORY.owner}/${LIVE_REPOSITORY.repo}/otlp`
}

type Reading = {
  id: string
  service: PictureService
  hasBufferedRecords(): boolean
  lostBufferedRecords(): boolean
  /** The next answer from the Log fixes where the read that asks for it ends. */
  beginRead(): void
  /** When the Log was last read to its newest record; 0 before the first time. */
  readAt: number
  /** Where the latest read ends: the Log's newest position as its first answer stated it. */
  head: number
  /** The position the records route read through on its last page. */
  position: number | null
}

export function createLiveReading({
  env,
  fetchImpl,
  clock = Date.now,
  waitMs = WAIT_MS,
  keep
}: LiveReadingOptions): LiveReading {
  const base = recordsBase(env[LOG_SERVER_VARIABLE])
  let current: Reading | null = null
  let triedAt = Number.NEGATIVE_INFINITY
  let busy: Promise<void> | null = null
  let reopening: Promise<void> | null = null
  let keeping: Promise<void> | null = null
  let savedAt = Number.NEGATIVE_INFINITY

  function newReading(): Reading {
    const ordering = createOrdering()
    const decoder = createLineReader('the Log server')
    let probe = true
    let buffered = 0
    let lostBuffered = false
    let end: number | null = null

    // The shared feed consumes the page and drops the duplicate count. Use the SDK's ordering on the same input
    // to account for its buffer without changing the feed or the picture shown by its consumers.
    function accountForPage(body: string): void {
      const records: OtelRecord[] = []
      for (const line of body.split('\n')) {
        if (line.trim() === '') continue
        let document: unknown
        try {
          document = (JSON.parse(line) as { record?: unknown }).record
        } catch {
          continue
        }
        const decoded = typeof document === 'string' ? decoder.readLine(document) : null
        if (decoded?.problem) continue
        const found = decoded ? decoded.records : decoder.readDocument(document)
        for (const record of found ?? []) records.push(applyTrust(record, { foreign: false }))
      }
      const { ready, duplicates } = ordering.push(records)
      buffered += records.length - ready.length - duplicates
    }

    function accountForFailure(): void {
      // The SDK advances ordering on an empty batch, but the feed discards the update from a failed page.
      const before = buffered
      accountForPage('')
      if (buffered < before) lostBuffered = true
    }

    const recordsOnly: FetchLike = async (url, init) => {
      // The reading asks for nothing but this repository's records; anything else never leaves this server.
      if (!url.startsWith(`${base}/records?`)) throw new Error('not the records route')
      // One run's earlier records, asked for by its trace, say nothing of how far the Log has been followed.
      if (new URL(url).searchParams.has('trace')) return fetchImpl(url, init)
      const isProbe = probe
      probe = false
      try {
        const after = Number(new URL(url).searchParams.get('after'))
        // A growing Log always has another page: past this read's end, the answer is an empty page made here.
        const response =
          !isProbe && end !== null && after >= end
            ? new Response('', { headers: { 'vinaya-log-next-after': String(after) } })
            : await fetchImpl(url, init)
        const stated = response.headers.get('vinaya-log-last-seq')
        if (end === null && stated !== null && /^\d+$/.test(stated)) reading.head = end = Number(stated)
        if (isProbe) return response
        if (!response.ok) {
          accountForFailure()
          return response
        }
        const body = await response.text()
        const next = response.headers.get('vinaya-log-next-after')
        reading.position = next !== null && /^\d+$/.test(next) ? Number(next) : null
        if (reading.position === null) accountForFailure()
        else accountForPage(body)
        return { ok: response.ok, status: response.status, headers: response.headers, text: async () => body }
      } catch (error) {
        if (!isProbe) accountForFailure()
        throw error
      }
    }
    const readHeaders = { authorization: `Bearer \${${READ_TOKEN_VARIABLE}}` }
    const feed = createServerFeed({
      url: base,
      readHeaders,
      env,
      fetchImpl: recordsOnly,
      stretch: STRETCH,
      align: ALIGN
    })
    const service = createPictureService({
      repositories: [
        {
          root: LIVE_REPOSITORY_ID,
          remote: LIVE_REPOSITORY,
          source: { ok: true, spec: { kind: 'server', url: base, readHeaders } }
        }
      ],
      clock,
      keepLeft: FINISHED_KEPT,
      timers: { setInterval: () => null, clearInterval: () => {} },
      createSource: () => feed
    })
    const reading: Reading = {
      id: randomUUID(),
      service,
      hasBufferedRecords: () => buffered > 0,
      lostBufferedRecords: () => lostBuffered,
      beginRead: () => {
        end = null
      },
      readAt: 0,
      head: 0,
      position: null
    }
    return reading
  }

  const snapshotOf = (reading: Reading): RepositorySnapshot | null => reading.service.snapshot(LIVE_REPOSITORY_ID)

  function pictureOf(reading: Reading): LivePictureReply | 'unreachable' {
    const snapshot = snapshotOf(reading)
    if (!snapshot) return 'unreachable'
    const view = repositoryView(LIVE_REPOSITORY_ID, snapshot, SERVER_TIME_ZONE)
    return {
      v: 1,
      type: 'snapshot',
      generation: 1,
      // A source failure's own words name this server's settings: the page is told only that the Log is not followed.
      repositories: [withoutHomeNames({ ...view, status: { ...view.status, reason: null } })],
      finished: withoutHomeNames((snapshot.left ?? []).map((task) => taskView(task, SERVER_TIME_ZONE))),
      readAt: reading.readAt
    }
  }

  function isWhole(reading: Reading): boolean {
    // The cursor can reach the head while the SDK is still holding records behind a missing writer sequence.
    return (
      reading.position !== null &&
      reading.position >= reading.head &&
      !reading.hasBufferedRecords() &&
      !reading.lostBufferedRecords()
    )
  }

  function keepWhole(reading: Reading): void {
    if (!keep || keeping || clock() - savedAt < KEEP_EVERY_MS || !isWhole(reading)) return
    const picture = pictureOf(reading)
    if (typeof picture === 'string') return
    keeping = keep
      .save(JSON.stringify(picture))
      .then(() => {
        savedAt = clock()
      })
      .catch(() => {})
      .finally(() => {
        keeping = null
      })
  }

  function openingNeedsPoll(reading: Reading): boolean {
    if (snapshotOf(reading)?.status.connection === 'unavailable') return false
    return reading.hasBufferedRecords() || (reading.position !== null && reading.position < reading.head)
  }

  /** Reads what is new, lets the clock pass, and notes whether the Log was read to its end. */
  async function follow(reading: Reading): Promise<boolean> {
    const poll = () => {
      reading.beginRead()
      return reading.service.poll()
    }
    // Starting is one read, the opening and the follow the service runs straight after it: both end where the probe said.
    reading.beginRead()
    await reading.service.start()
    if (reading.readAt > 0) await poll()
    else {
      // The reader gives a missing record a few reads to arrive before it hands on what follows it. A first picture
      // waits for those, or it would show a task as it stood before them.
      for (let read = 0; read < SETTLING_READS && openingNeedsPoll(reading); read += 1) await poll()
    }
    const live = snapshotOf(reading)?.status.live === true
    // Silence is only judged on a Log that was read: unread, a working task must not turn quiet or dead.
    if (live) {
      reading.service.tick()
      reading.readAt = clock()
    }
    return live
  }

  /** Whether a server that opened now would start later in the Log than this reading did. */
  function isOutgrown(reading: Reading): boolean {
    const snapshot = snapshotOf(reading)
    if (snapshot?.status.connection === 'stopped') return true
    return openingPosition(reading.head, STRETCH, ALIGN) > Number(snapshot?.coverage.startPosition ?? 0)
  }

  async function refresh(): Promise<void> {
    const reading = current ?? newReading()
    const live = await follow(reading)
    // An opening that failed is not kept: the next request opens again.
    if (live) {
      current ??= reading
      if (current === reading) keepWhole(reading)
    }
    if (!current || reopening) return
    const recovering = current.lostBufferedRecords()
    if (!recovering && !isOutgrown(current)) return
    // An empty poll cannot recover discarded records. Reopen from the Log while the current reading keeps answering.
    const successor = newReading()
    reopening = follow(successor)
      .then((opened) => {
        if (opened && (!recovering || isWhole(successor))) {
          current = successor
          keepWhole(successor)
        }
      })
      .catch(() => {})
      .finally(() => {
        reopening = null
      })
  }

  function startRefresh(): void {
    if (busy === null && clock() - triedAt >= FRESH_MS) {
      busy = refresh()
        // A failure is stated by the reading's age and by the absence of a reading, never by the upstream's words.
        .catch(() => {})
        .finally(() => {
          triedAt = clock()
          busy = null
        })
    }
  }

  async function waitForRefresh(kept?: Promise<string | null>): Promise<string | null> {
    const refresh = busy
    if (!refresh && !kept) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs)
    })
    const read = refresh ? refresh.then(() => null) : deadline
    const freshPicture = read.then(() => (current === null && kept ? kept : null))
    try {
      return await Promise.race([freshPicture, deadline, kept?.then((picture) => picture ?? read) ?? read])
    } finally {
      clearTimeout(timer)
    }
  }

  async function fresh(): Promise<Reading | LiveFailure> {
    if (!env[READ_TOKEN_VARIABLE]) return 'not-configured'
    startRefresh()
    await waitForRefresh()
    return current ?? 'unreachable'
  }

  async function picture(): Promise<LivePictureReply | LiveFailure> {
    const reading = await fresh()
    return typeof reading === 'string' ? reading : pictureOf(reading)
  }

  async function loadKept(): Promise<string | null> {
    const kept = await keep?.load().catch(() => null)
    if (typeof kept !== 'string') return null
    const parsed = parseLivePicture(kept)
    return parsed?.repository.status.live && Number.isFinite(parsed.readAt) && clock() - parsed.readAt <= KEPT_MS
      ? kept
      : null
  }

  return {
    picture,
    async missionControl() {
      if (!env[READ_TOKEN_VARIABLE]) return 'not-configured'
      if (!keep || current !== null) return picture()
      startRefresh()
      const kept = await waitForRefresh(loadKept())
      if (!env[READ_TOKEN_VARIABLE]) return 'not-configured'
      if (current !== null) return pictureOf(current)
      return kept === null ? 'unreachable' : { kept }
    },
    async settled() {
      await busy
      await reopening
      await keeping
    },
    async terminal(task, after) {
      const reading = await fresh()
      if (typeof reading === 'string') return reading
      const snapshot = snapshotOf(reading)
      const found = [...(snapshot?.picture.tasks ?? []), ...(snapshot?.left ?? [])].find((t) => t.task === task)
      if (!found) return 'not-found'
      const page = terminalPage(found, after, '')
      return {
        ...page,
        lines: page.lines.map((line) => ({
          ...line,
          words: withoutHomeName(line.words),
          detail: line.detail === null ? null : withoutHomeName(line.detail)
        })),
        reading: reading.id
      }
    }
  }
}

/** The platform's fetch, never cached and never waiting on one page longer than its bound. */
export const recordsFetch: FetchLike = (url, init) =>
  fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(REQUEST_MS) })
