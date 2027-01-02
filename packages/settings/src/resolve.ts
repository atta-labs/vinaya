import type { Catalogue, Setting } from './entry.js'
import { applyOwn, checkOwnValues, type Env, type Locks, type Own } from './own-rules.js'
import { type Layer, type Resolved, SettingsError, type Source } from './values.js'

// Gives each declared setting its value from the files an opening has read,
// wherever it read them from. Nothing here touches a disk.

export type Explanation<T = unknown> = {
  name: string
  value: T
  source: Source
  /** The file the value came from; `null` for a default. */
  file: string | null
  /** Why something a developer's own file holds, or may hold, was not used. Empty when nothing was left out. */
  ownNotUsed: readonly string[]
  /** Why the machine-wide file's value was not used, or `null`. */
  machineNotUsed: string | null
}

// `get` and `explain` are properties, not methods: a method's parameter is checked both ways, and an untrusted
// opening would pass where a trusted one is asked for.

/** What a trusted opening gives: every declared setting. */
export type Settings = {
  get: {
    <T>(setting: Setting<T>): T
    (name: string): unknown
  }
  explain: {
    <T>(setting: Setting<T>): Explanation<T>
    (name: string): Explanation
  }
}

/** What an opening that does not read the default branch gives: `checkout` settings only. */
export type UntrustedSettings = {
  get: {
    <T>(setting: Setting<T, 'checkout'>): T
    (name: string): unknown
  }
  explain: {
    <T>(setting: Setting<T, 'checkout'>): Explanation<T>
    (name: string): Explanation
  }
}

/** The files as read; `null` for one that is not there. */
export type Layers = {
  checkout: Layer | null
  machineWide: Layer | null
  own: Own | null
}

export const defaultBranchFile = (catalogue: Catalogue): string => `${catalogue.files.teamFile} on the default branch`

/** `branch` is `undefined` for an untrusted opening, and `null` for a default branch with no file. */
export function resolveSettings(
  catalogue: Catalogue,
  { checkout, machineWide, own }: Layers,
  branch: Layer | null | undefined,
  env: Env
): Settings {
  const trusted = branch !== undefined
  const machine = checkout ? null : machineWide
  const resolved = new Map<string, Explanation>()
  const resolveSetting = (setting: Setting, locks: Locks): Explanation => {
    const { name } = setting
    const fromBranch = setting.readFrom === 'default-branch'
    const layer = fromBranch ? (branch ?? null) : (checkout ?? machine)
    const isMachine = !fromBranch && layer !== null && layer === machine
    const stripped = isMachine && setting.machineFile === 'ignored' && layer.values.has(name)
    let team: Resolved = { value: structuredClone(setting.default), source: 'default', file: null, ownNotUsed: [] }
    if (layer?.values.has(name) && !stripped) {
      team = { value: layer.values.get(name), source: isMachine ? 'machine' : 'team', file: layer.file, ownNotUsed: [] }
    }
    return {
      name,
      ...(own ? applyOwn(setting, team, own, locks, env) : team),
      machineNotUsed: stripped ? `the machine-wide file ${layer.file} may not set it` : null
    }
  }

  const { lockList } = catalogue.files
  let locks: Locks = []
  if (lockList !== undefined) {
    const list = catalogue.settings.get(lockList) as Setting
    locks = trusted ? ((resolveSetting(list, []).value ?? []) as readonly string[]) : null
  }
  if (own) checkOwnValues(catalogue, own, locks)
  for (const setting of catalogue.settings.values()) {
    if (trusted || setting.readFrom === 'checkout') resolved.set(setting.name, resolveSetting(setting, locks))
  }

  const explain = (setting: Setting<unknown> | string): Explanation => {
    const name = typeof setting === 'string' ? setting : setting.name
    const explanation = resolved.get(name)
    if (explanation) return explanation
    if (!catalogue.settings.has(name)) throw new Error(`setting "${name}" is not declared`)
    throw new SettingsError(defaultBranchFile(catalogue), [name], 'only a trusted opening reads it')
  }
  return {
    get: (setting: Setting<unknown> | string) => explain(setting).value,
    explain
  } as Settings
}
