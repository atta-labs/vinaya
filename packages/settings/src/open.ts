import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { getLocation, type ParseError, parse as parseJsonc } from 'jsonc-parser'
import type { Catalogue, Setting } from './entry.js'
import { findOwnFile, OWN_FILE_SUPPRESSED_BY, type OwnFile } from './own-file.js'

// The one way settings are read: every file is read and checked once, then each
// declared setting gets its value and the account of where it came from.

/** The default branch's copy of the team's file, as the caller read it. */
export type DefaultBranchRead =
  | { kind: 'text'; text: string }
  | { kind: 'missing' }
  | { kind: 'unreadable'; reason: string }

export type OpenOptions = {
  folder: string
  /** The home directory holding `.vinaya`; the user's own by default. */
  home?: string
  env?: Readonly<Record<string, string | undefined>>
  /** Required when a declared setting is read from the default branch. */
  defaultBranch?: () => DefaultBranchRead
}

export type Source = 'team' | 'machine' | 'own' | 'default'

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

export type Settings = {
  get<T>(setting: Setting<T>): T
  get(name: string): unknown
  explain<T>(setting: Setting<T>): Explanation<T>
  explain(name: string): Explanation
}

/** Why opening stopped: the file, the settings it bears on, and the reason. */
export class SettingsError extends Error {
  constructor(
    readonly file: string,
    readonly settings: readonly string[],
    readonly reason: string
  ) {
    super(`${file}: ${settings.join(', ')}: ${reason}`)
    this.name = 'SettingsError'
  }
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)

/** One settings file as read: its name and the value of every declared setting it sets. */
type Layer = { file: string; values: ReadonlyMap<string, unknown> }

function lineAndColumn(text: string, offset: number): string {
  const before = text.slice(0, offset).split('\n')
  return `line ${before.length}, column ${(before.at(-1)?.length ?? 0) + 1}`
}

/** The text as a JSON object; anything else stops with the setting at fault where one can be told. */
function parseObject(file: string, text: string, names: readonly string[]): Json {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    const errors: ParseError[] = []
    parseJsonc(text, errors, { disallowComments: true, allowTrailingComma: false })
    const offset = errors[0]?.offset
    let settings = names
    let where = ''
    if (offset !== undefined) {
      where = ` at ${lineAndColumn(text, offset)}`
      const at = getLocation(text, offset).path.join('.')
      const named = names.filter((name) => at === name || at.startsWith(`${name}.`))
      if (named.length > 0) settings = named
    }
    throw new SettingsError(file, settings, `not valid JSON${where} — ${(err as Error).message}`)
  }
  if (!isObject(raw)) throw new SettingsError(file, names, 'it must be a JSON object')
  return raw
}

type Held = { found: false } | { found: true; value: unknown } | { found: false; blockedBy: unknown }

/** The value at a dotted name, through objects only; `blockedBy` is a value standing where a group should. */
function lookUp(raw: Json, name: string): Held {
  let held: unknown = raw
  for (const part of name.split('.')) {
    if (!isObject(held)) return { found: false, blockedBy: held }
    if (!Object.hasOwn(held, part)) return { found: false }
    held = held[part]
  }
  return { found: true, value: held }
}

function validate(file: string, setting: Setting, value: unknown): unknown {
  const parsed = setting.schema.safeParse(value)
  if (parsed.success) return parsed.data
  const reason = parsed.error.issues.map((issue) => [...issue.path, issue.message].join(': ')).join('; ')
  throw new SettingsError(file, [setting.name], `invalid value — ${reason}`)
}

function readLayer(file: string, text: string, catalogue: Catalogue): Layer {
  const raw = parseObject(file, text, [...catalogue.settings.keys()])
  const values = new Map<string, unknown>()
  for (const setting of catalogue.settings.values()) {
    const held = lookUp(raw, setting.name)
    if (held.found) values.set(setting.name, validate(file, setting, held.value))
    else if ('blockedBy' in held) {
      throw new SettingsError(file, [setting.name], 'invalid value — its group is not an object')
    }
  }
  return { file, values }
}

/** The layer of the file at `path`, or `null` only when there is no file there. */
function readFileLayer(path: string, catalogue: Catalogue): Layer | null {
  let text: string
  try {
    statSync(path)
    text = readFileSync(path, 'utf-8')
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw new SettingsError(path, [...catalogue.settings.keys()], `cannot be read (${code ?? 'unknown error'})`)
  }
  return readLayer(path, text, catalogue)
}

/** Walks up from `folder`, never past the enclosing repository's root. */
function readTeamFile(folder: string, catalogue: Catalogue): Layer | null {
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    const layer = readFileLayer(join(dir, catalogue.files.teamFile), catalogue)
    if (layer) return layer
    if (existsSync(join(dir, '.git')) || dir === dirname(dir)) return null
  }
}

function readDefaultBranch(catalogue: Catalogue, options: OpenOptions): Layer | null {
  const names = [...catalogue.settings.values()].filter((s) => s.readFrom === 'default-branch').map((s) => s.name)
  if (names.length === 0) return null
  const file = `${catalogue.files.teamFile} on the default branch`
  if (!options.defaultBranch) throw new SettingsError(file, names, 'no reader of the default branch was given')
  let read: DefaultBranchRead
  try {
    read = options.defaultBranch()
  } catch (err) {
    read = { kind: 'unreadable', reason: (err as Error).message }
  }
  if (read.kind === 'unreadable') throw new SettingsError(file, names, `cannot be read — ${read.reason}`)
  return read.kind === 'missing' ? null : readLayer(file, read.text, catalogue)
}

/** The own file with its parsed object; `null` only for a file that cannot be trusted and is no JSON object. */
type Own = OwnFile & { raw: Json | null }

/** Why a `choose` value of the own file does not count for this process, or `null` when it does. */
function whyNotChosen(own: Own, anywhere: boolean, env: NonNullable<OpenOptions['env']>): string | null {
  if (!anywhere) {
    const role = OWN_FILE_SUPPRESSED_BY.find((name) => env[name])
    if (role) return `${role} is set`
    if (own.linkedWorktree) return 'this command runs in a linked worktree'
  }
  return own.unusable ?? own.unasked
}

/** A file that would be trusted and cannot be read or is no JSON object stops the opening, wherever it runs. */
function readOwnFile(catalogue: Catalogue, folder: string): Own | null {
  const found = findOwnFile(folder, catalogue.files.ownFile)
  if (!found) return null
  const names = [...catalogue.settings.keys()]
  if (found.unreadable !== null) throw new SettingsError(found.path, names, found.unreadable)
  let raw: Json | null = null
  if (found.text !== null) {
    try {
      raw = parseObject(found.path, found.text, names)
    } catch (err) {
      if (found.unusable === null) throw err
    }
  }
  return { ...found, raw }
}

const isList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/**
 * Stops on a bad value in a trusted own file, whether or not it would count for this process. A value the team
 * locked is never used, so it stops nothing; neither does a setting an own file cannot set, or an unknown key.
 */
function checkOwnValues(catalogue: Catalogue, own: Own, locks: readonly string[]): void {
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

type Resolved = { value: unknown; source: Source; file: string | null; ownNotUsed: string[] }

const isLocked = (name: string, locks: readonly string[]): boolean =>
  locks.some((lock) => name === lock || name.startsWith(`${lock}.`))

const LOCKED = 'the team locked it'

function applyOwn(
  setting: Setting,
  team: Resolved,
  own: Own,
  locks: readonly string[],
  env: NonNullable<OpenOptions['env']>
): Resolved {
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

/**
 * Reads every file once for `options.folder` and resolves each declared
 * setting. Throws `SettingsError` for a file that cannot be read, is not JSON or
 * holds an invalid value; a missing file or setting gives the default. The
 * result is a snapshot: open again to see a later change.
 */
export function openSettings(catalogue: Catalogue, options: OpenOptions): Settings {
  const env = options.env ?? process.env
  const machinePath = join(options.home ?? homedir(), '.vinaya', catalogue.files.machineFile)
  const checkout = readTeamFile(options.folder, catalogue)
  // The machine-wide file is always checked, and stands in only for a missing team's file.
  const machineWide = readFileLayer(machinePath, catalogue)
  const machine = checkout ? null : machineWide
  const defaultBranch = readDefaultBranch(catalogue, options)
  const own = readOwnFile(catalogue, options.folder)

  const resolved = new Map<string, Explanation>()
  const resolveSetting = (setting: Setting, locks: readonly string[]): Explanation => {
    const { name } = setting
    const fromBranch = setting.readFrom === 'default-branch'
    const layer = fromBranch ? defaultBranch : (checkout ?? machine)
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
  const listed = lockList === undefined ? [] : resolveSetting(catalogue.settings.get(lockList) as Setting, []).value
  const locks = (listed ?? []) as readonly string[]
  if (own) checkOwnValues(catalogue, own, locks)
  for (const setting of catalogue.settings.values()) {
    resolved.set(setting.name, resolveSetting(setting, locks))
  }

  const explain = (setting: Setting<unknown> | string): Explanation => {
    const name = typeof setting === 'string' ? setting : setting.name
    const explanation = resolved.get(name)
    if (!explanation) throw new Error(`setting "${name}" is not declared`)
    return explanation
  }
  return {
    get: (setting: Setting<unknown> | string) => explain(setting).value,
    explain
  } as Settings
}
