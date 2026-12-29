import 'server-only'
import type { Remember } from '@vinaya/statistics-reading'
import { unstable_cache } from 'next/cache'
import { recordsFetch } from './log-reading'
import { createLiveStatistics, KEPT_MS, type Keep, type KeptReply, type LiveStatistics } from './statistics-reading'

const KEY = Symbol.for('vinaya.portal.live-statistics')
const store = globalThis as { [KEY]?: LiveStatistics }

/**
 * Keeps what never changes about the Log in the site's shared data cache, for good: a server instance that starts later
 * takes it from there and asks the Log only for what is new.
 */
const remember: Remember = (key, make) => unstable_cache(make, ['live-statistics', key], { revalidate: false })()

/* Each interval takes the first whole reading saved in it. Short intervals keep recent answers closer to the last
   read. Wider intervals cover a day, including across an interval boundary, without extending the search. */
const RECENT_MS = 60_000
const HISTORY_MS = 2 * 60 * 60_000
const LOOK_BACK = 18
const HISTORY_ENTRIES = KEPT_MS / HISTORY_MS + 1
const WINDOWS = [
  { width: RECENT_MS, entries: LOOK_BACK - HISTORY_ENTRIES },
  { width: HISTORY_MS, entries: HISTORY_ENTRIES }
]

function keptAt(key: string, width: number, slot: number, value?: KeptReply): Promise<KeptReply> {
  // Next includes the callback's source in the key. Both paths must use this same function.
  return unstable_cache(
    async () => {
      if (value === undefined) throw new Error('nothing kept')
      return value
    },
    ['live-statistics-whole-v2', key, String(width), String(slot)],
    { revalidate: false }
  )()
}

export const keep: Keep = {
  async load(key, now) {
    const found = await Promise.all(
      WINDOWS.flatMap(({ width, entries }) =>
        Array.from({ length: entries }, (_, back) =>
          keptAt(key, width, Math.floor(now / width) - back).catch(() => null)
        )
      )
    )
    let newest: KeptReply | null = null
    for (const entry of found) {
      if (entry && now - entry.at <= KEPT_MS && (newest === null || entry.at > newest.at)) newest = entry
    }
    return newest
  },
  async save(key, now, kept) {
    await Promise.allSettled(WINDOWS.map(async ({ width }) => keptAt(key, width, Math.floor(now / width), kept)))
  }
}

/** The one Statistics reading of this server instance. */
export function liveStatistics(): LiveStatistics {
  store[KEY] ??= createLiveStatistics({ env: process.env, fetchImpl: recordsFetch, remember, keep })
  return store[KEY]
}
