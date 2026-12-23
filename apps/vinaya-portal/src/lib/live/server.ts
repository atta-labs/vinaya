import 'server-only'
import { createLiveReading, type LiveReading, recordsFetch } from './log-reading'
import type { LiveFailure } from './wire'

/* The live routes' shared reading and shared answers. */

const KEY = Symbol.for('vinaya.portal.live-reading')
const store = globalThis as { [KEY]?: LiveReading }

/** The one reading of this server instance. Both routes hold the same one, though each is bundled on its own. */
export function liveReading(): LiveReading {
  store[KEY] ??= createLiveReading({ env: process.env, fetchImpl: recordsFetch })
  return store[KEY]
}

/** For the CDN: one answer serves everyone for two seconds, then is served on while the next one is fetched. */
const SHARED_CACHE = 'public, max-age=0, s-maxage=2, stale-while-revalidate=10'

export function liveAnswer(body: object): Response {
  return Response.json(body, { headers: { 'cache-control': SHARED_CACHE } })
}

/** A failure names its kind and when to ask again; nothing of the Log server or this server's settings. */
export function liveFailure(error: LiveFailure): Response {
  return Response.json(
    { error },
    { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': error === 'unreachable' ? '5' : '300' } }
  )
}

export function liveRefusal(status: 400 | 404, error: string): Response {
  return Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } })
}
