import 'server-only'
import type { Remember } from '@vinaya/statistics-reading'
import { unstable_cache } from 'next/cache'
import { recordsFetch } from './log-reading'
import { createLiveStatistics, type Keep, type KeptReply, type LiveStatistics } from './statistics-reading'

const KEY = Symbol.for('vinaya.portal.live-statistics')
const store = globalThis as { [KEY]?: LiveStatistics }

/**
 * Keeps what never changes about the Log in the site's shared data cache, for good: a server instance that starts later
 * takes it from there and asks the Log only for what is new.
 */
const remember: Remember = (key, make) => unstable_cache(make, ['live-statistics', key], { revalidate: false })()

/* The data cache cannot be overwritten under one key without recomputing in the request, so the whole figures are
   written once per ten minutes under that stretch's own key, and a reader looks back over the last three hours. */
const STRETCH_MS = 10 * 60_000
const LOOK_BACK = 18

const keptAt = (key: string, stretch: number, make: () => Promise<KeptReply>) =>
  unstable_cache(make, ['live-statistics-whole', key, String(stretch)], { revalidate: false })()

const keep: Keep = {
  async load(key, now) {
    const stretch = Math.floor(now / STRETCH_MS)
    // A stretch nothing was written in throws, and a throw is not cached.
    const found = await Promise.all(
      Array.from({ length: LOOK_BACK }, (_, back) =>
        keptAt(key, stretch - back, () => Promise.reject(new Error('nothing kept'))).catch(() => null)
      )
    )
    return found.find((kept) => kept !== null) ?? null
  },
  async save(key, now, kept) {
    await keptAt(key, Math.floor(now / STRETCH_MS), () => Promise.resolve(kept))
  }
}

/** The one Statistics reading of this server instance. */
export function liveStatistics(): LiveStatistics {
  store[KEY] ??= createLiveStatistics({ env: process.env, fetchImpl: recordsFetch, remember, keep })
  return store[KEY]
}
