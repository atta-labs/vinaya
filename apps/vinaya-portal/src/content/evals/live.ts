import 'server-only'
import { unstable_cache } from 'next/cache'
import { readEvals } from './load'
import { type ShownEvals, readPublicFile, shownWith } from './public-file'

/**
 * The results the page shows: the files of the repository with the runs that ended since, which a script adds to one
 * public file. The site only reads that file, without a key. When it cannot be read or is wrong, the page keeps the
 * last good read.
 */

export type { ShownEvals }

const PUBLIC_FILE = 'https://raw.githubusercontent.com/atta-labs/vinaya/evals-data/evals.json'

/** How long the page may show results before it looks for newer ones. */
const REVALIDATE_SECONDS = 300

// a read that throws is not kept: the cache goes on with the last one that did not
const lastGoodRead = unstable_cache(
  (address: string) => readPublicFile(address, readEvals()),
  ['vinaya-portal-evals'],
  { revalidate: REVALIDATE_SECONDS }
)

export async function shownEvals(): Promise<ShownEvals> {
  // an address that is set but empty, as in a copied .env.example, is no address
  return shownWith(readEvals(), () => lastGoodRead(process.env.EVALS_DATA_URL || PUBLIC_FILE))
}
