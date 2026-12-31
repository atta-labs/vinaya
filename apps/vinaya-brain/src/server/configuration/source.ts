import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  resolveLocalPacingOverride,
  type VinayaConfig,
  LOCAL_CONFIG_FILENAME,
  VinayaConfigSchema
} from '@harness/workflow/integration/config/compose.ts'
import { type LaunchRepository, readConfig, type RemoteIdentity } from '../repositories.ts'
import type { LocalLimits } from './readings.ts'

/**
 * Where the Configuration screen reads from. The team's configuration is the file on the repository's default branch,
 * which the team trusts: it is asked of GitHub as a public file, with no credential. When that cannot be read, the
 * project folder's own file answers, and the page says so.
 */

export const FETCH_TIMEOUT_MS = 5_000
export const MAX_FILE_BYTES = 512 * 1024
/** How long one answer of GitHub, a failed one too, is kept for a repository. */
export const KEEP_MS = 60_000

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export type TeamConfig = { source: 'github' | 'folder'; config: VinayaConfig | null }

export type SourceDeps = { fetch?: Fetch; now?: () => number }

export function teamFileUrl(remote: RemoteIdentity): string {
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

async function fetchTeamFile(remote: RemoteIdentity, fetcher: Fetch): Promise<VinayaConfig | null> {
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

/** A reader of the team's configuration that keeps GitHub's answers and shares a read in flight. */
export function createTeamConfigReader(deps: SourceDeps = {}) {
  const fetcher: Fetch = deps.fetch ?? ((url, init) => fetch(url, init))
  const now = deps.now ?? Date.now
  const kept = new Map<string, { read: Promise<VinayaConfig | null>; until: number }>()

  function fromGitHub(remote: RemoteIdentity): Promise<VinayaConfig | null> {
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

  /** `null` when neither GitHub nor the project folder gives a configuration that can be used. */
  return async (repository: LaunchRepository): Promise<TeamConfig | null> => {
    // a repository of another host has no page on GitHub: its name is not sent there
    if (repository.remote && repository.host === undefined) {
      const config = await fromGitHub(repository.remote)
      if (config) return { source: 'github', config }
    }
    // with no file of its own, `readConfig` would answer this computer's own file, which is not the team's
    if (!existsSync(join(repository.root, LOCAL_CONFIG_FILENAME))) return { source: 'folder', config: null }
    const folder = readConfig(repository.root)
    return folder.ok ? { source: 'folder', config: folder.config } : null
  }
}

export type LocalFile = { limits: LocalLimits | null; refused: boolean; ignored: number }

/** The limits this computer's own file sets at the repository root, and what of that file does not count. */
export function readLocalFile(root: string): LocalFile {
  try {
    const own = resolveLocalPacingOverride(root)
    return { limits: own, refused: false, ignored: own?.ignoredKeys.length ?? 0 }
  } catch {
    return { limits: null, refused: true, ignored: 0 }
  }
}
