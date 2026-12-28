import 'server-only'
import type { Remember } from '@vinaya/statistics-reading'
import { unstable_cache } from 'next/cache'
import { recordsFetch } from './log-reading'
import { createLiveStatistics, type LiveStatistics } from './statistics-reading'

const KEY = Symbol.for('vinaya.portal.live-statistics')
const store = globalThis as { [KEY]?: LiveStatistics }

/**
 * Keeps what never changes about the Log in the site's shared data cache, for good: a server instance that starts later
 * takes it from there and asks the Log only for what is new.
 */
const remember: Remember = (key, make) => unstable_cache(make, ['live-statistics', key], { revalidate: false })()

/** The one Statistics reading of this server instance. */
export function liveStatistics(): LiveStatistics {
  store[KEY] ??= createLiveStatistics({ env: process.env, fetchImpl: recordsFetch, remember })
  return store[KEY]
}
