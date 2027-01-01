import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  LOCAL_CONFIG_FILENAME,
  resolveLocalPacingOverride,
  type VinayaConfig
} from '@harness/workflow/integration/config/compose.ts'
import { createGitHubConfigReader, type LocalLimits, type SourceDeps } from '@vinaya/configuration/reading'
import { type LaunchRepository, readConfig } from '../repositories.ts'

/**
 * Where the Configuration screen reads from: the team's file on GitHub and, when that cannot be read, the project
 * folder's own file; the page says which.
 */

export type TeamConfig = { source: 'github' | 'folder'; config: VinayaConfig | null }

export function createTeamConfigReader(deps: SourceDeps = {}) {
  const fromGitHub = createGitHubConfigReader(deps)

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

/**
 * The limits this computer's own file sets at the repository root, and what of that file does not count. A limit the
 * team locks (`hardSettings`) is the team's, whatever the file says.
 */
export function readLocalFile(root: string, hardSettings: readonly string[]): LocalFile {
  try {
    const own = resolveLocalPacingOverride(root, { hardSettings, quiet: true })
    return { limits: own, refused: false, ignored: own?.ignoredKeys.length ?? 0 }
  } catch {
    return { limits: null, refused: true, ignored: 0 }
  }
}
