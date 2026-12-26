import 'server-only'
import { unstable_cache } from 'next/cache'
import type { Evals } from './index'
import { readEvals } from './load'
import { type LiveResults, parseLive, withLive } from './parse'

/**
 * The results the page shows: the files of the repository with the runs that ended since, which a script adds to one
 * public file. The site only reads that file, without a key. A file that cannot be read or is wrong is refused whole,
 * and the page keeps the last good one.
 */

const PUBLIC_FILE = 'https://raw.githubusercontent.com/atta-labs/vinaya/evals-data/evals.json'

/** How long the page may show results before it looks for newer ones. */
const REVALIDATE_SECONDS = 300
const TIMEOUT_MS = 10_000

export interface ShownEvals extends Evals {
  /** When the public file was last read well, or null when these are only the repository's own runs. */
  readAt: string | null
}

/** There is no public file: nothing has been published to it yet, or its branch is gone. */
class NoPublicFile extends Error {}

async function readLive(address: string): Promise<{ live: LiveResults; readAt: string }> {
  const response = await fetch(address, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (response.status === 404) throw new NoPublicFile(`Eval data: there is no public file at ${address}`)
  if (!response.ok) throw new Error(`Eval data: the public file answered ${response.status}`)
  const evals = readEvals()
  const live = parseLive(await response.json(), 'the public file', evals.sets)
  // refused here, before it is kept, when it contradicts the repository
  withLive(evals, live)
  return { live, readAt: new Date().toISOString() }
}

// a read that throws is not kept: the cache goes on with the last one that did not
const lastGoodLive = unstable_cache(readLive, ['vinaya-portal-evals'], { revalidate: REVALIDATE_SECONDS })

export async function shownEvals(): Promise<ShownEvals> {
  const evals = readEvals()
  try {
    const { live, readAt } = await lastGoodLive(process.env.EVALS_DATA_URL ?? PUBLIC_FILE)
    return { ...withLive(evals, live), readAt }
  } catch (error) {
    // the page is whole without the file, so its absence is a warning; a file that is wrong or out of reach is an error
    if (error instanceof NoPublicFile) console.warn(`${error.message}; the page shows the repository’s own runs`)
    else console.error(error)
    return { ...evals, readAt: null }
  }
}
