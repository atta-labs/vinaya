// The package's `main` is a UMD file that asks for its own parts at run time, which a bundle no longer has: name the
// ES module files, so that any bundle carries them.
import { getLocation, type ParseError, parse as parseJsonc } from 'jsonc-parser/lib/esm/main.js'
import type { Catalogue, Setting } from './entry.js'

// A settings file's text turned into the values it gives the declared settings.
// Nothing here touches a disk.

export type Source = 'team' | 'machine' | 'own' | 'default'

/** A setting's value and where it came from, before the account is named after the setting. */
export type Resolved = { value: unknown; source: Source; file: string | null; ownNotUsed: string[] }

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

export type Json = Record<string, unknown>

export const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)

/** One settings file as read: its name and the value of every declared setting it sets. */
export type Layer = { file: string; values: ReadonlyMap<string, unknown> }

function lineAndColumn(text: string, offset: number): string {
  const before = text.slice(0, offset).split('\n')
  return `line ${before.length}, column ${(before.at(-1)?.length ?? 0) + 1}`
}

/** The text as a JSON object; anything else stops with the setting at fault where one can be told. */
export function parseObject(file: string, text: string, names: readonly string[]): Json {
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

export type Held = { found: false } | { found: true; value: unknown } | { found: false; blockedBy: unknown }

/** The value at a dotted name, through objects only; `blockedBy` is a value standing where a group should. */
export function lookUp(raw: Json, name: string): Held {
  let held: unknown = raw
  for (const part of name.split('.')) {
    if (!isObject(held)) return { found: false, blockedBy: held }
    if (!Object.hasOwn(held, part)) return { found: false }
    held = held[part]
  }
  return { found: true, value: held }
}

export function validate(file: string, setting: Setting, value: unknown): unknown {
  const parsed = setting.schema.safeParse(value)
  if (parsed.success) return parsed.data
  const reason = parsed.error.issues.map((issue) => [...issue.path, issue.message].join(': ')).join('; ')
  throw new SettingsError(file, [setting.name], `invalid value — ${reason}`)
}

/**
 * Whether a group holding `name` is a setting itself. Its own schema then says what may stand there, such as `false`
 * for a group turned off, and the settings inside it are simply not set.
 */
function hasDeclaredGroup(catalogue: Catalogue, name: string): boolean {
  const parts = name.split('.')
  return parts.slice(1).some((_, index) => catalogue.settings.has(parts.slice(0, index + 1).join('.')))
}

export function readLayer(file: string, text: string, catalogue: Catalogue): Layer {
  const raw = parseObject(file, text, [...catalogue.settings.keys()])
  const values = new Map<string, unknown>()
  for (const setting of catalogue.settings.values()) {
    const held = lookUp(raw, setting.name)
    if (held.found) values.set(setting.name, validate(file, setting, held.value))
    else if ('blockedBy' in held && !hasDeclaredGroup(catalogue, setting.name)) {
      throw new SettingsError(file, [setting.name], 'invalid value — its group is not an object')
    }
  }
  return { file, values }
}
