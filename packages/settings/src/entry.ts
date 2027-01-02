import type { z } from 'zod'

// What a setting is. The package knows no setting of its own: a caller declares
// each one here and hands the catalogue to `openSettings`.

/** The copy of the team's file a setting is read from. */
export type Copy = 'checkout' | 'default-branch'

/**
 * What a developer's own file may do to a setting.
 *
 * - `nothing`: an own value is ignored.
 * - `choose`: a valid own value counts. Not for a process with a role or a CI
 *   job, and not from a linked worktree, unless `anywhere` is set.
 * - `tighten`: the own file may only move the setting to `careful`. Honoured
 *   wherever a command runs; a file or value that cannot be trusted counts as
 *   `careful`.
 * - `remove`: the own file may only keep fewer of the team's list items.
 *   Honoured like `tighten`; a file that cannot be trusted keeps none.
 */
export type OwnFilePolicy<T> =
  | { may: 'nothing' }
  | { may: 'choose'; anywhere?: boolean }
  | { may: 'tighten'; careful: T; looser: T }
  | { may: 'remove'; normalize?: (item: string) => string }

/**
 * `C` is the copy the setting is read from, kept in its type so that a protected
 * (`default-branch`) setting cannot be asked of an untrusted opening.
 */
export type Setting<T = unknown, C extends Copy = Copy> = {
  /** The dotted path of the setting inside a settings file. */
  name: string
  help: string
  group: string
  /** The valid values. */
  schema: z.ZodType<T, z.ZodTypeDef, unknown>
  /** The value when no file sets one; `undefined` when there is none. */
  default: T
  readFrom: C
  /**
   * What a caller running with nobody at it must do beyond `readFrom`, which an opening does not do for it:
   * `both-copies`: a value the checkout gives counts only when the default branch gives the same. `default-branch`:
   * take the default branch's. `default`: take the default. Absent, the entry records no such rule.
   */
  unattended?: 'both-copies' | 'default-branch' | 'default'
  /** Whether the machine-wide file may set it, or is ignored for it. */
  machineFile: 'may-set' | 'ignored'
  ownFile: OwnFilePolicy<T>
  writtenBy: 'team' | 'developer' | 'vinaya'
  /** Whether the value may be shown in public, such as in a pull request. */
  public: boolean
}

// One overload for each copy, so that naming `T` still keeps `readFrom` in the type.
export function defineSetting<T>(setting: Setting<T, 'checkout'>): Setting<T, 'checkout'>
export function defineSetting<T>(setting: Setting<T, 'default-branch'>): Setting<T, 'default-branch'>
export function defineSetting<T>(setting: Setting<T>): Setting<T> {
  return setting
}

export type CatalogueFiles = {
  /** The team's file, e.g. at the repository root. */
  teamFile: string
  /** The machine-wide file's name inside the `.vinaya` folder of the home directory. */
  machineFile: string
  /** A developer's own file, at the primary checkout's root. */
  ownFile: string
  /**
   * The name of the declared setting listing what the team locked: a locked
   * setting, or a group holding it, ignores every own file.
   */
  lockList?: string
}

export type Catalogue = {
  readonly files: CatalogueFiles
  readonly settings: ReadonlyMap<string, Setting>
}

const NAME = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*)*$/

/** The catalogue of `settings`. A name declared twice, and an entry that contradicts itself, are refused. */
export function createCatalogue(files: CatalogueFiles, settings: readonly Setting<any>[]): Catalogue {
  const byName = new Map<string, Setting>()
  for (const setting of settings) {
    const { name } = setting
    if (!NAME.test(name)) throw new Error(`setting "${name}": not a dotted setting name`)
    if (byName.has(name)) throw new Error(`setting "${name}" is declared twice`)
    if (!setting.help.trim() || !setting.group.trim()) {
      throw new Error(`setting "${name}": help and group must not be empty`)
    }
    if (setting.default !== undefined && !setting.schema.safeParse(setting.default).success) {
      throw new Error(`setting "${name}": its default is not one of its valid values`)
    }
    byName.set(name, setting)
  }
  if (files.lockList !== undefined) {
    const list = byName.get(files.lockList)
    if (!list) throw new Error(`lock list "${files.lockList}" is not a declared setting`)
    // A lock list a checkout or an own file could shorten would lock nothing.
    if (list.readFrom !== 'default-branch' || list.ownFile.may !== 'nothing') {
      throw new Error(`lock list "${files.lockList}" must be read from the default branch and take no own value`)
    }
  }
  return { files, settings: byName }
}
