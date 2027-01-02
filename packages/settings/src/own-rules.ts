import type { Catalogue, Setting } from './entry.js'
import type { OwnFile } from './own-file.js'
import { isObject, type Json, lookUp, type Resolved, SettingsError, validate } from './values.js'

// What a developer's own file may do to each setting, and what stops an opening
// in it. Finding the file is `own-file.ts`'s; nothing here touches a disk.

/** Environment variables whose presence means no person is choosing: an agent's session or a CI job. */
export const OWN_FILE_SUPPRESSED_BY = ['VINAYA_ROLE', 'GITHUB_ACTIONS'] as const

export type Env = Readonly<Record<string, string | undefined>>

/** The own file with its parsed object; `null` only for a file that cannot be trusted and is no JSON object. */
export type Own = OwnFile & { raw: Json | null }

/**
 * The settings the team locked; `null` when the opening did not read the default branch and so cannot know them. No
 * `choose` value counts then; a value that only makes a setting more careful still does.
 */
export type Locks = readonly string[] | null

const isLocked = (name: string, locks: Locks): boolean =>
  locks?.some((lock) => name === lock || name.startsWith(`${lock}.`)) ?? false

const LOCKED = 'the team locked it'
const LOCKS_UNREAD = "the team's list of locked settings is on the default branch, which this opening does not read"

/** Why a `choose` value of the own file does not count for this process, or `null` when it does. */
function whyNotChosen(own: Own, anywhere: boolean, env: Env): string | null {
  if (!anywhere) {
    const role = OWN_FILE_SUPPRESSED_BY.find((name) => env[name])
    if (role) return `${role} is set`
    if (own.linkedWorktree) return 'this command runs in a linked worktree'
  }
  return own.unusable ?? own.unasked
}

const isList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/**
 * Stops on a bad value in a trusted own file, whether or not it would count for this process. A value the team
 * locked is never used, so it stops nothing; neither does a setting an own file cannot set, or an unknown key.
 */
export function checkOwnValues(catalogue: Catalogue, own: Own, locks: Locks): void {
  const { path, raw } = own
  if (own.unusable !== null || raw === null) return
  for (const setting of catalogue.settings.values()) {
    const { name, ownFile: policy } = setting
    if (policy.may === 'nothing') continue
    const held = lookUp(raw, name)
    const group = name.split('.').slice(0, -1).join('.')
    if ('blockedBy' in held && !isLocked(group, locks)) {
      throw new SettingsError(path, [name], 'invalid value — its group is not an object')
    }
    if (isLocked(name, locks)) continue
    if (policy.may === 'choose') {
      if (held.found) validate(path, setting, held.value)
      continue
    }
    const dotted = name.includes('.') && Object.hasOwn(raw, name) ? [raw[name]] : []
    for (const value of held.found ? [...dotted, held.value] : dotted) {
      const ok = policy.may === 'remove' ? isList(value) : value === policy.careful || value === policy.looser
      if (!ok) throw new SettingsError(path, [name], 'invalid value — not one an own file can give it')
    }
  }
}

/** Every value the file gives `name`, as one dotted key or inside its group; a group that is no object is one. */
function cautiousValues(raw: Json, name: string): unknown[] {
  const dotted = name.includes('.') && Object.hasOwn(raw, name) ? [raw[name]] : []
  const held = lookUp(raw, name)
  if (held.found) return [...dotted, held.value]
  return 'blockedBy' in held ? [...dotted, held.blockedBy] : dotted
}

/** The team's answer for `setting` with the own file laid over it, as far as the entry allows. */
export function applyOwn(setting: Setting, team: Resolved, own: Own, locks: Locks, env: Env): Resolved {
  const { name, ownFile: policy } = setting
  const keep = (...why: string[]): Resolved => ({ ...team, ownNotUsed: why })
  const take = (value: unknown, ...why: string[]): Resolved => ({
    value,
    source: 'own',
    file: own.path,
    ownNotUsed: why
  })
  if (policy.may === 'nothing') {
    const named = own.raw !== null && cautiousValues(own.raw, name).length > 0
    return named ? keep('an own file cannot set it') : team
  }

  if (policy.may === 'choose') {
    const held = own.raw === null ? null : lookUp(own.raw, name)
    if (held !== null && !held.found) return team
    const why = whyNotChosen(own, policy.anywhere === true, env)
    if (why !== null || held === null) return keep(why ?? 'it cannot be read')
    if (locks === null) return keep(LOCKS_UNREAD)
    if (isLocked(name, locks)) return keep(LOCKED)
    let value: unknown = held.value
    const left: string[] = []
    // One key of a group value can be locked alone: it is left out before the rest is read.
    if (isObject(value)) {
      value = Object.fromEntries(
        Object.entries(value).filter(([key]) => {
          if (!isLocked(`${name}.${key}`, locks)) return true
          left.push(`${key}: ${LOCKED}`)
          return false
        })
      )
      if (left.length > 0 && Object.keys(value as Json).length === 0) return keep(...left)
    }
    const chosen = validate(own.path, setting, value)
    return take(isObject(chosen) && isObject(team.value) ? { ...team.value, ...chosen } : chosen, ...left)
  }

  const values = own.raw === null ? [] : cautiousValues(own.raw, name)
  if (isLocked(name, locks)) return values.length > 0 ? keep(LOCKED) : team
  if (own.unusable !== null) {
    const careful = policy.may === 'tighten' ? policy.careful : []
    return take(careful, `${own.unusable}, so the careful value counts`)
  }
  if (values.length === 0) return team

  // `checkOwnValues` has already stopped on any other value.
  if (policy.may === 'tighten') {
    return values.includes(policy.careful) ? take(policy.careful) : keep('an own file can only make it more careful')
  }
  const normalize = policy.normalize ?? ((item: string) => item)
  const listed = Array.isArray(team.value) ? (team.value as string[]).map(normalize) : []
  const lists = (values as string[][]).map((list) => new Set(list.map(normalize)))
  const added = [...new Set(lists.flatMap((list) => [...list]))].filter((item) => !listed.includes(item))
  const why = added.map((item) => `${item}: the team's list does not hold it, and an own file can only remove`)
  const kept = listed.filter((item) => lists.every((list) => list.has(item)))
  return kept.length === listed.length ? keep(...why) : take(kept, ...why)
}
