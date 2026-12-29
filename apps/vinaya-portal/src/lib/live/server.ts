import 'server-only'
import { unstable_cache } from 'next/cache'
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external'
import { withExecuteRevalidates } from 'next/dist/server/revalidation-utils'
import { after } from 'next/server'
import {
  createLiveReading,
  FRESH_MS,
  type LiveReading,
  LOG_SERVER_VARIABLE,
  recordsBase,
  recordsFetch
} from './log-reading'
import type { LiveFailure, LivePictureReply } from './wire'

/* The live routes' shared reading and shared answers. */

const KEY = Symbol.for('vinaya.portal.live-reading')
const store = globalThis as { [KEY]?: LiveReading }

function keptPicture(base: string, revalidate: 1 | false, picture?: string): Promise<string> {
  // Next keys entries by callback source too. Only a save can replace the entry.
  return unstable_cache(
    async () => {
      if (picture === undefined) throw new Error('no kept Mission Control picture')
      return picture
    },
    ['live-mission-control', base],
    { revalidate }
  )()
}

async function saveKeptPicture(base: string, picture: string): Promise<void> {
  const request = workAsyncStorage.getStore()
  const cache = request?.incrementalCache
  const handler = cache?.cacheHandler
  if (!request || !cache || !handler) throw new Error('Mission Control data cache is unavailable')

  let written = false
  const observedHandler = {
    get: handler.get.bind(handler),
    async set(...args: Parameters<typeof handler.set>) {
      await handler.set(...args)
      written = true
    }
  }
  // Next may absorb a handler error or skip a write. Observe the write in its own cache context so a separate
  // request can replace the shared entry without affecting this server's acknowledgement.
  const incrementalCache: typeof cache = Object.create(cache, { cacheHandler: { value: observedHandler } })
  const writeContext = { ...request, incrementalCache, pendingRevalidates: {} }
  await workAsyncStorage.run(writeContext, () =>
    withExecuteRevalidates(writeContext, () => keptPicture(base, 1, picture))
  )
  if (!written) throw new Error('Mission Control picture was not kept')
}

function newLiveReading(): LiveReading {
  const base = recordsBase(process.env[LOG_SERVER_VARIABLE])
  return createLiveReading({
    env: process.env,
    fetchImpl: recordsFetch,
    keep: {
      load: () => keptPicture(base, false),
      save: (picture) => saveKeptPicture(base, picture)
    }
  })
}

/** The one reading of this server instance. Every live route holds the same one, though each is bundled on its own. */
export function liveReading(): LiveReading {
  store[KEY] ??= newLiveReading()
  const reading = store[KEY]
  // Any of the readers can start work that outlasts the response.
  after(() => reading.settled())
  return reading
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
