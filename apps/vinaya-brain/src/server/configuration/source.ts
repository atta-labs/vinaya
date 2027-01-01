import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  findPersonalFile,
  isHardSetting,
  LOCAL_CHOICE_KEYS,
  LOCAL_CONFIG_FILENAME,
  LOCAL_NARROWING_KEYS,
  LOCAL_OVERRIDABLE_KEYS,
  LOCAL_STOP_KEYS,
  personalFileKeys,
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

const OWN_KEYS: readonly string[] = [
  ...LOCAL_OVERRIDABLE_KEYS,
  ...LOCAL_CHOICE_KEYS,
  ...LOCAL_STOP_KEYS,
  ...LOCAL_NARROWING_KEYS
]

/** The team's configuration as this computer's own file changes it, and what of that file does not count. */
export type OwnFile = {
  config: VinayaConfig | null
  /** A limit or a choice is not valid, so the factory may not start work. */
  refused: boolean
  /** A value that can only be stricter could not be trusted, so its strictest value counts. */
  strict: boolean
  /** How many settings in it are not used: the team's alone, locked by the team, or looser than the team's. */
  ignored: number
}

/**
 * What the own file at the repository root changes, asked of the same readers a run asks, so a locked setting, a looser
 * value and a file that cannot be trusted count here as they do there.
 */
export function readOwnFile(root: string, team: VinayaConfig | null): OwnFile {
  const hardSettings = resolveHardSettings(team)
  const packageServers = resolveAgentPackageServers(team)
  const locked = (key: string) => isHardSetting(key, hardSettings)
  const own = structuredClone(team ?? {}) as Record<string, unknown>
  // the keys that count, or that hold the mistake the note already tells of: every other key of the file is not used
  const settled = new Set<string>()
  const set = (key: string, value: unknown) => {
    const [group, name] = key.split('.') as [string, string?]
    own[group] = name === undefined ? value : { ...(own[group] as object | undefined), [name]: value }
    // a group given one bare value, such as `"planning": false`, is read as the value of its switches
    settled.add(key).add(group)
  }
  let refused = false
  let strict = false
  let ignored = 0
  const reading = (keys: readonly string[], read: () => void) => {
    try {
      read()
    } catch {
      refused = true
      for (const key of keys) if (!locked(key)) settled.add(key)
    }
  }

  reading(LOCAL_OVERRIDABLE_KEYS, () => {
    const limits = resolveLocalPacingOverride(root, { hardSettings, quiet: true })
    for (const key of LOCAL_OVERRIDABLE_KEYS) {
      const value = limits?.[key.split('.')[1] as 'maxRounds' | 'maxTaskMinutes' | 'readyPushTimeoutMinutes']
      if (value !== undefined) set(key, value)
    }
  })
  for (const key of LOCAL_CHOICE_KEYS) {
    // one at a time, so a bad value hides no other
    reading([key], () => {
      for (const value of Object.values(resolveLocalChoices([key], () => ({ hardSettings }), root, true) ?? {})) {
        set(key, key === 'planning.reviewModel' ? { ...team?.planning?.reviewModel, ...(value as object) } : value)
      }
    })
  }
  for (const key of LOCAL_STOP_KEYS) {
    const held = resolveLocalStop(key, hardSettings, root, true)
    if (held === null) continue
    set(key, false)
    // the reader's one reason that is no mistake
    if (!held.endsWith(`it sets ${key} to false`)) strict = true
  }
  for (const key of LOCAL_NARROWING_KEYS) {
    const found = resolveLocalNarrowing(key, { hardSettings, packageServers }, root, true)
    if (!found?.held) continue
    // a list that counts can still name a server the team's does not hold
    if (found.notUsed.length > 0) ignored += 1
    if (found.held.because !== null) strict = true
    if (key === 'scopeBoundary') set(key, 'refuse')
    else if (key === 'agentPackageServers') set(key, found.held.servers)
    else set(key, key === 'agentLocalPorts' ? false : undefined)
  }
  return { config: own as VinayaConfig, refused, strict, ignored: ignored + unusedIn(root, settled, locked) }
}

/** How many settings the file names that are not `settled`. A file that cannot be read names none. */
function unusedIn(root: string, settled: ReadonlySet<string>, locked: (key: string) => boolean): number {
  const file = findPersonalFile(root)
  if (!file) return 0
  let keys: string[]
  try {
    keys = personalFileKeys(file.path)
  } catch {
    return 0
  }
  const names = keys.map((key) => {
    const setting = OWN_KEYS.find((name) => key === name || key.startsWith(`${name}.`)) ?? key
    // one agent's review model can be locked alone, while the other's counts
    return locked(key) && !locked(setting) ? key : setting
  })
  return [...new Set(names)].filter((name) => !settled.has(name)).length
}
