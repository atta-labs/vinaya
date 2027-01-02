import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  findPersonalFile,
  isHardSetting,
  LOCAL_CHOICE_KEYS,
  LOCAL_NARROWING_KEYS,
  LOCAL_OVERRIDABLE_KEYS,
  LOCAL_STOP_KEYS,
  personalFileKeys,
  resolveLocalChoices,
  resolveLocalNarrowing,
  resolveLocalPacingOverride,
  resolveLocalStop
} from '@harness/workflow/integration/config/compose.ts'
import { createGitHubConfigReader, type SourceDeps, type TeamSettings } from '@vinaya/configuration/reading'
import { openRootSettings } from '../../../../../harness/processes/vinaya-strict/integration/config/read-settings.ts'
import type { LaunchRepository } from '../repositories.ts'

/**
 * Where the Configuration screen reads from: the team's file on GitHub and, when that cannot be read, the project
 * folder's own file; the page says which.
 */

export type TeamConfig = { source: 'github' | 'folder'; team: TeamSettings }

export function createTeamConfigReader(deps: SourceDeps = {}) {
  const fromGitHub = createGitHubConfigReader(deps)

  /** `null` when neither GitHub nor the project folder gives a configuration that can be used. */
  return async (repository: LaunchRepository): Promise<TeamConfig | null> => {
    // a repository of another host has no page on GitHub: its name is not sent there
    if (repository.remote && repository.host === undefined) {
      const team = await fromGitHub(repository.remote)
      if (team) return { source: 'github', team }
    }
    // the folder's own file alone: this computer's machine-wide file is not the team's
    const folder = openRootSettings(repository.root)
    return folder.ok ? { source: 'folder', team: folder.team } : null
  }
}

const OWN_KEYS: readonly string[] = [
  ...LOCAL_OVERRIDABLE_KEYS,
  ...LOCAL_CHOICE_KEYS,
  ...LOCAL_STOP_KEYS,
  ...LOCAL_NARROWING_KEYS
]

/** What this computer's own file changes, setting by setting, and what of that file does not count. */
export type OwnFile = {
  /** The value this computer uses in place of the team's, by the setting's name. */
  values: ReadonlyMap<string, unknown>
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
export function readOwnFile(root: string, team: TeamSettings): OwnFile {
  const hardSettings = team.settings.get('hardSettings') as readonly string[]
  const packageServers = team.settings.get('agentPackageServers') as string[]
  const locked = (key: string) => isHardSetting(key, hardSettings)
  const values = new Map<string, unknown>()
  // the keys that count, or that hold the mistake the note already tells of: every other key of the file is not used
  const settled = new Set<string>()
  const set = (key: string, value: unknown) => {
    // each model of a pair is a setting of its own
    if (key === 'planning.reviewModel') {
      for (const [agent, model] of Object.entries(value as object)) values.set(`${key}.${agent}`, model)
    } else values.set(key, value)
    // a group given one bare value, such as `"planning": false`, is read as the value of its switches
    settled.add(key).add(key.split('.')[0]!)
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
        set(key, value)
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
  return { values, refused, strict, ignored: ignored + unusedIn(root, settled, locked) }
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
