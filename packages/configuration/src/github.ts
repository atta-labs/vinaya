import {
  LOCAL_CONFIG_FILENAME,
  type VinayaConfig,
  VinayaConfigSchema
} from '@harness/workflow/integration/config/compose'

/**
 * The team's configuration is the file on the repository's default branch, which the team trusts. It is asked of GitHub
 * as a public file, with no credential.
 */

export const FETCH_TIMEOUT_MS = 5_000
export const MAX_FILE_BYTES = 512 * 1024
/** How long one answer of GitHub, a failed one too, is kept for a repository. */
export const KEEP_MS = 60_000

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export type SourceDeps = { fetch?: Fetch; now?: () => number }

type GitHubRepository = { owner: string; repo: string }

function teamFileUrl(remote: GitHubRepository): string {
  const owner = encodeURIComponent(remote.owner)
  const repo = encodeURIComponent(remote.repo)
  return `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/${LOCAL_CONFIG_FILENAME}`
}

async function boundedText(response: Response): Promise<string | null> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks).toString('utf-8')
    size += value.byteLength
    if (size > MAX_FILE_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
}

async function fetchTeamFile(remote: GitHubRepository, fetcher: Fetch): Promise<VinayaConfig | null> {
  try {
    const response = await fetcher(teamFileUrl(remote), {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
    if (!response.ok) return null
    const text = await boundedText(response)
    if (text === null) return null
    const parsed = VinayaConfigSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** A reader of the team's configuration that keeps GitHub's answers and shares a read in flight; `null` when it cannot be used. */
export function createGitHubConfigReader(deps: SourceDeps = {}) {
  const fetcher: Fetch = deps.fetch ?? ((url, init) => fetch(url, init))
  const now = deps.now ?? Date.now
  const kept = new Map<string, { read: Promise<VinayaConfig | null>; until: number }>()

  return (remote: GitHubRepository): Promise<VinayaConfig | null> => {
    const key = `${remote.owner}/${remote.repo}`
    const held = kept.get(key)
    if (held && now() < held.until) return held.read
    const entry = { read: fetchTeamFile(remote, fetcher), until: Number.POSITIVE_INFINITY }
    kept.set(key, entry)
    void entry.read.then(() => {
      entry.until = now() + KEEP_MS
    })
    return entry.read
  }
}
