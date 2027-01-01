import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  isHardSetting,
  isLocalChoiceKey,
  isLocalNarrowingKey,
  LOCAL_CHOICE_KEYS,
  LOCAL_CONFIG_FILENAME,
  LOCAL_NARROWING_KEYS,
  LOCAL_OVERRIDABLE_KEYS,
  LOCAL_STOP_KEYS,
  resolveAgentPackageServers,
  resolveHardSettings,
  resolveLocalChoices,
  resolveLocalNarrowing,
  resolveLocalPacingOverride,
  resolveLocalStop,
  type VinayaConfig
} from '@harness/workflow/integration/config/compose.ts'
import { createGitHubConfigReader, type SourceDeps } from '@vinaya/configuration/reading'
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

const hasReader = (key: string): boolean =>
  (LOCAL_STOP_KEYS as readonly string[]).includes(key) || isLocalChoiceKey(key) || isLocalNarrowingKey(key)

/** The team's configuration as this computer's own file changes it, and what of that file does not count. */
export type OwnFile = { config: VinayaConfig | null; refused: boolean; ignored: number }

/**
 * What the own file at the repository root changes, asked of the same readers a run asks, so a locked setting, a looser
 * value and a file that cannot be trusted count here as they do there.
 */
export function readOwnFile(root: string, team: VinayaConfig | null): OwnFile {
  const hardSettings = resolveHardSettings(team)
  const packageServers = resolveAgentPackageServers(team)
  const own = structuredClone(team ?? {}) as Record<string, unknown>
  const set = (key: string, value: unknown) => {
    const [group, name] = key.split('.') as [string, string?]
    own[group] = name === undefined ? value : { ...(own[group] as object | undefined), [name]: value }
  }
  let refused = false
  let ignored = 0
  const reading = (read: () => void) => {
    try {
      read()
    } catch {
      refused = true
    }
  }

  reading(() => {
    const limits = resolveLocalPacingOverride(root, { hardSettings, quiet: true })
    // the limits' reader lists every other key of the file; only those no reader below takes count for nothing
    ignored += (limits?.ignoredKeys ?? []).filter((key) => !hasReader(key)).length
    for (const key of LOCAL_OVERRIDABLE_KEYS) {
      const value = limits?.[key.split('.')[1] as 'maxRounds' | 'maxTaskMinutes' | 'readyPushTimeoutMinutes']
      if (value !== undefined) set(key, value)
    }
  })
  for (const key of LOCAL_CHOICE_KEYS) {
    // one at a time, so a bad value hides no other
    reading(() => {
      for (const value of Object.values(resolveLocalChoices([key], () => ({ hardSettings }), root, true) ?? {})) {
        set(key, key === 'planning.reviewModel' ? { ...team?.planning?.reviewModel, ...(value as object) } : value)
      }
    })
  }
  for (const key of LOCAL_STOP_KEYS) {
    if (resolveLocalStop(key, hardSettings, root, true) !== null) set(key, false)
  }
  for (const key of LOCAL_NARROWING_KEYS) {
    const found = resolveLocalNarrowing(key, { hardSettings, packageServers }, root, true)
    if (!found) continue
    if (!isHardSetting(key, hardSettings)) ignored += found.notUsed.length
    if (!found.held) continue
    if (found.held.because !== null) refused = true
    if (key === 'scopeBoundary') set(key, 'refuse')
    else if (key === 'agentPackageServers') set(key, found.held.servers)
    else set(key, key === 'agentLocalPorts' ? false : undefined)
  }
  return { config: own as VinayaConfig, refused, ignored }
}
