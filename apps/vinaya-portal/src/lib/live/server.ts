import 'server-only'
import { createLiveReading, FRESH_MS, type LiveReading, recordsFetch } from './log-reading'
import type { LiveFailure, LivePictureReply } from './wire'

/* The live routes' shared reading and shared answers. */

const KEY = Symbol.for('vinaya.portal.live-reading')
const store = globalThis as { [KEY]?: LiveReading }

/** The one reading of this server instance. Every live route holds the same one, though each is bundled on its own. */
export function liveReading(): LiveReading {
  store[KEY] ??= createLiveReading({ env: process.env, fetchImpl: recordsFetch })
  return store[KEY]
}

/** For the CDN: one answer serves everyone for `fresh` seconds, then is served on while the next one is fetched. */
export function liveAnswer(body: object, { fresh, stale } = { fresh: 2, stale: 10 }): Response {
  return Response.json(body, {
    headers: { 'cache-control': `public, max-age=0, s-maxage=${fresh}, stale-while-revalidate=${stale}` }
  })
}

/** A picture returned during a slow or failed refresh keeps the short shared lifetime. */
export function isCurrentPicture(picture: LivePictureReply, now: number): boolean {
  return picture.repositories[0].status.live && now - picture.readAt < FRESH_MS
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
