import type { Evals } from './index'
import { type LiveResults, parseLive, withLive } from './parse'

/**
 * Reads the public file of the runs that ended since the site was built, and puts them with the repository's own.
 * A wrong file is refused whole; a run that is only newer than this site is left out by itself. `live.ts` keeps the
 * last good read.
 */

const TIMEOUT_MS = 10_000

export interface ShownEvals extends Evals {
  /** When the public file was last read well, or null when these are only the repository's own runs. */
  readAt: string | null
}

export interface GoodRead {
  live: LiveResults
  readAt: string
}

/** There is no public file: nothing has been published to it yet, or its branch is gone. */
class NoPublicFile extends Error {}

export async function readPublicFile(address: string, evals: Evals): Promise<GoodRead> {
  const response = await fetch(address, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (response.status === 404) {
    // only the place: a query or a sign-in in the address may be a secret
    const { origin, pathname } = new URL(address)
    throw new NoPublicFile(`Eval data: there is no public file at ${origin}${pathname}`)
  }
  if (!response.ok) throw new Error(`Eval data: the public file answered ${response.status}`)
  const live = parseLive(await response.json(), 'the public file', evals.sets, (reason) =>
    console.warn(`${reason}; the page leaves that run out`)
  )
  // refused here, before it is kept, when it contradicts the repository
  withLive(evals, live)
  return { live, readAt: new Date().toISOString() }
}

/** The repository's runs with those of the last good read, or alone when there is none. */
export async function shownWith(evals: Evals, lastGood: () => Promise<GoodRead>): Promise<ShownEvals> {
  try {
    const { live, readAt } = await lastGood()
    return { ...withLive(evals, live), readAt }
  } catch (error) {
    // the page is whole without the file, so its absence is a warning; a file that is wrong or out of reach is an error
    if (error instanceof NoPublicFile) console.warn(`${error.message}; the page shows the repository’s own runs`)
    else console.error(error)
    return { ...evals, readAt: null }
  }
}
