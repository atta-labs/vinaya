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

/* One entry for each answer, which a later whole reading replaces. To a caller that finds the entry older than its
   `revalidate` seconds, the cache hands back the old value, runs the caller's callback behind it and stores what that
   returns: so a save asks with the shortest time there is, and a load with `false`, which never replaces. */
const REPLACE_AFTER_S = 1

function keptEntry(key: string, revalidate: number | false, value?: KeptReply): Promise<KeptReply> {
  // Next includes the callback's source in the key. Both paths must use this same function.
  return unstable_cache(
    async () => {
      if (value === undefined) throw new Error('nothing kept')
      return value
    },
    ['live-statistics-whole-v3', key],
    { revalidate }
  )()
}

export const keep: Keep = {
  async load(key, now) {
    const found = await keptEntry(key, false).catch(() => null)
    return found && now - found.at <= KEPT_MS ? found : null
  },
  async save(key, _now, kept) {
    await keptEntry(key, REPLACE_AFTER_S, kept)
  }
}

/** The one Statistics reading of this server instance. */
export function liveStatistics(): LiveStatistics {
  store[KEY] ??= createLiveStatistics({ env: process.env, fetchImpl: recordsFetch, remember, keep })
  return store[KEY]
}
