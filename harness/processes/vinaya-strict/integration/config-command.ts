/**
 * What `vinaya config` reads: every setting of `vinaya.config.json` with its value, source, default, lock and own
 * values left out, with every value that may hold a credential already replaced. Reading only reads. A change is
 * planned here and written only when the plan's `apply` is called, in the working copy, with nothing committed.
 */
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import {
  applyChange,
  type ChangeFile,
  type ChangeRequest,
  type Explanation,
  openTrustedSettings,
  planChange,
  openTrustedSettingsSync,
  type Setting,
  SettingsError,
  type Source
} from '@attalabs/vinaya-settings'
import { openTrustedSettingsText } from '@attalabs/vinaya-settings/text'
import { VINAYA_CATALOGUE } from './config/catalogue-all.js'
import { fetchDefaultTrustAnchorConfigAsync, findTeamConfigFile, VinayaConfigSchema } from './config/compose.js'
import { openVinayaSettings } from './config/settings.js'

export type SettingReport = {
  name: string
  group: string
  help: string
  /** `null` when unset. */
  value: unknown
  source: Source
  /** The file the value came from; `null` for a default. */
  file: string | null
  default: unknown
  /** Whether the value differs from the default, judged before anything is redacted. */
  changed: boolean
  readFrom: 'checkout' | 'default-branch'
  /** Whether the team locked it against personal files; `null` when the default branch could not be read. */
  locked: boolean | null
  /** `false` for a setting of the default branch shown from this checkout, because that branch could not be read. */
  trusted: boolean
  ownNotUsed: readonly string[]
  machineNotUsed: string | null
}

export type VinayaSettingsReport = {
  defaultBranch: { read: boolean; reason: string | null }
  /** In the catalogue's order, the settings of one group together. */
  settings: SettingReport[]
}

export const REDACTED = '<redacted>'

/** The headers of the Log, and the literal values a check's environment declares. */
function holdsCredential(path: readonly string[], value: unknown): boolean {
  const [first, second, third, fourth] = path
  if (first === 'logs' && (second === 'headers' || second === 'readHeaders')) return path.length === 3
  if (first === 'logs' && second === 'otlp' && third === 'headers') return path.length === 4
  return first === 'checks' && third === 'env' && fourth !== undefined && path.length === 4 && typeof value === 'string'
}

/** An address without the user, password and query it may carry a credential in. */
function redactAddress(address: string): string {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return REDACTED
  }
  if (!url.username && !url.password && !url.search) return address
  const query = url.search ? `?${REDACTED}` : ''
  return `${url.protocol}//${url.host}${url.pathname}${query}`
}

function redact(path: readonly string[], value: unknown): unknown {
  if (value === undefined || value === null) return null
  if (holdsCredential(path, value)) return REDACTED
  const dotted = path.join('.')
  if ((dotted === 'logs.url' || dotted === 'logs.otlp.url') && typeof value === 'string') return redactAddress(value)
  if (typeof value !== 'object' || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, redact([...path, key], child)]))
}

/** A reason without the parser's or the schema's own words, which can quote what the file holds. */
function safeReason(error: SettingsError): string {
  const { reason, settings } = error
  if (reason.startsWith('not valid JSON')) return reason.split(' — ')[0] as string
  if (reason.startsWith('invalid value')) return `invalid value of ${settings.join(', ')}`
  return reason
}

const onDefaultBranch = (error: unknown): error is SettingsError =>
  error instanceof SettingsError && error.file === `${VINAYA_CATALOGUE.files.teamFile} on the default branch`

type Reading = {
  explain: (setting: Setting) => Explanation
  locks: readonly string[] | null
  unread: string | null
}

const LOCKS_UNREAD = "the team's list of locked settings is on the default branch, which could not be read"

/**
 * What stands in when the default branch cannot be read: the untrusted opening for the checkout's settings, and for
 * the others this checkout's team file read in the default branch's place. An own value that chooses is not used
 * there, since the locks are not known; one that only makes a setting more careful is.
 */
function readLocally(folder: string, reason: string): Reading {
  const checkout = openVinayaSettings({ folder })
  const teamFile = findTeamConfigFile(folder)
  const team = teamFile === null ? null : readFileSync(teamFile, 'utf-8')
  const lockList = VINAYA_CATALOGUE.files.lockList as string
  // The checkout's list of locks is not the team's, so the stand-in the own file is laid over carries none.
  const unlocked = team === null ? null : JSON.stringify({ ...JSON.parse(team), [lockList]: undefined })
  const withOwn = openTrustedSettingsSync(VINAYA_CATALOGUE, {
    folder,
    fetchDefaultBranch: () => {
      if (unlocked === null) throw new Error('not found')
      return Buffer.from(unlocked, 'utf-8').toString('base64')
    }
  })
  const teamOnly = openTrustedSettingsText(VINAYA_CATALOGUE, { team, defaultBranch: team })
  const explain = (setting: Setting): Explanation => {
    if (setting.readFrom === 'checkout') return checkout.explain(setting.name)
    let held = withOwn.explain(setting.name)
    if (setting.name === lockList) {
      held = { ...teamOnly.explain(setting.name), ownNotUsed: held.ownNotUsed }
    } else if (held.source === 'own' && setting.ownFile.may === 'choose') {
      held = { ...teamOnly.explain(setting.name), ownNotUsed: [LOCKS_UNREAD] }
    }
    return held.source === 'team' ? { ...held, file: teamFile } : held
  }
  return { explain, locks: null, unread: reason }
}

async function read(folder: string): Promise<Reading> {
  try {
    const trusted = await openTrustedSettings(VINAYA_CATALOGUE, {
      folder,
      fetchDefaultBranch: fetchDefaultTrustAnchorConfigAsync
    })
    const locks = trusted.get('hardSettings') as readonly string[]
    return { explain: (setting) => trusted.explain(setting.name), locks, unread: null }
  } catch (error) {
    if (onDefaultBranch(error)) return readLocally(folder, safeReason(error))
    // A file of this computer: the command fails, without quoting it.
    if (error instanceof SettingsError) throw new Error(`${error.file}: ${safeReason(error)}`)
    throw error
  }
}

/** Every setting as it counts in `folder`. The default branch is read once; when it cannot be, the report says so. */
export async function readVinayaSettings(folder: string): Promise<VinayaSettingsReport> {
  const { explain, locks, unread } = await read(folder)
  const groups = new Map<string, SettingReport[]>()
  for (const setting of VINAYA_CATALOGUE.settings.values()) {
    const { name, group, help, readFrom } = setting
    const held = explain(setting)
    const path = name.split('.')
    const report: SettingReport = {
      name,
      group,
      help,
      value: redact(path, held.value),
      source: held.source,
      file: held.file,
      default: redact(path, setting.default),
      changed: !isDeepStrictEqual(held.value, setting.default),
      readFrom,
      locked: locks === null ? null : locks.some((lock) => name === lock || name.startsWith(`${lock}.`)),
      trusted: unread === null || readFrom === 'checkout',
      ownNotUsed: held.ownNotUsed,
      machineNotUsed: held.machineNotUsed
    }
    groups.set(group, [...(groups.get(group) ?? []), report])
  }
  return { defaultBranch: { read: unread === null, reason: unread }, settings: [...groups.values()].flat() }
}

/** A change a person asked for: `text` is the value as typed, and its absence removes the setting. */
export type SettingChangeRequest = { name: string; file: 'team' | 'own'; text?: string }

export type PlannedSettingChange =
  | {
      ok: true
      path: string
      /** The lines removed and added, with credentials replaced; empty when there is nothing to change. */
      diff: string
      notices: readonly string[]
      /** Writes the change; `null` once written, else why nothing was. */
      apply: () => string | null
    }
  | { ok: false; reason: string }

/** The value typed: JSON where the setting accepts it, else the words themselves. */
function typedValue(setting: Setting, text: string): unknown {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return text
  }
  return !setting.schema.safeParse(parsed).success && setting.schema.safeParse(text).success ? text : parsed
}

/** The rules that join two keys, which the catalogue's entries do not hold. An own file is only part of one. */
function wholeFileProblem(file: ChangeFile, content: Record<string, unknown>): string | null {
  if (file === 'own') return null
  const parsed = VinayaConfigSchema.safeParse(content)
  if (parsed.success) return null
  return parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')
}

/** A library refusal without a parser's words, and without naming every setting a whole file bears on. */
const shortReason = (reason: string): string =>
  reason
    .replace(/(not valid JSON(?: at line \d+, column \d+)?) — .*$/s, '$1')
    .replace(/: [\w.-]+(?:, [\w.-]+){3,}: /, ': ')

/** Each string of a file's text that may hold a credential, with what is shown in its place. */
function credentialsIn(text: string | null, found: Map<string, string>): void {
  const walk = (path: readonly string[], value: unknown): void => {
    if (typeof value === 'string') {
      const dotted = path.join('.')
      if (holdsCredential(path, value)) found.set(value, REDACTED)
      else if (dotted === 'logs.url' || dotted === 'logs.otlp.url') {
        const shown = redactAddress(value)
        if (shown !== value) found.set(value, shown)
      }
    } else if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) walk([...path, key], child)
    }
  }
  if (text !== null) walk([], JSON.parse(text))
}

/** The difference as it is shown: a line can carry a credential of a setting beside the one that changes. */
function redactDiff(diff: string, before: string | null, after: string | null): string {
  const found = new Map<string, string>()
  credentialsIn(before, found)
  credentialsIn(after, found)
  return diff.replace(/"(?:[^"\\\n]|\\.)*"/g, (literal) => {
    let held: string
    try {
      held = JSON.parse(literal)
    } catch {
      return literal
    }
    const shown = found.get(held)
    return shown === undefined ? literal : JSON.stringify(shown)
  })
}

/** The default branch's copy read once, with a limit on the wait, for the library's synchronous ask. */
async function defaultBranchCopy(): Promise<() => string> {
  try {
    const content = await fetchDefaultTrustAnchorConfigAsync()
    return () => content
  } catch (error) {
    return () => {
      throw error
    }
  }
}

/** A linked file is written through to what it points at, so the person is told which file that is. */
function linkNotices(path: string): string[] {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return []
  return [`${path} is a link: the file written is ${realpathSync(path)}`]
}

/** The change `request` asks for in the files of `folder`, or why it is refused. Writes nothing. */
export async function planVinayaSettingChange(
  folder: string,
  { name, file, text }: SettingChangeRequest
): Promise<PlannedSettingChange> {
  // Before anything is read or asked for: the library refuses it too, but only once it is planning.
  if (process.env.VINAYA_ROLE) return { ok: false, reason: `${name}: an agent never changes a setting` }
  const setting = VINAYA_CATALOGUE.settings.get(name)
  if (!setting) return { ok: false, reason: `${name}: no such setting` }
  const request: ChangeRequest =
    text === undefined ? { name, file, remove: true } : { name, file, value: typedValue(setting, text) }
  const planned = planChange(VINAYA_CATALOGUE, request, {
    folder,
    // Only an own value is measured against what the team says.
    ...(file === 'own' ? { fetchDefaultBranch: await defaultBranchCopy() } : {}),
    checkFile: wholeFileProblem
  })
  if (!planned.ok) return { ok: false, reason: shortReason(planned.reason) }
  const { plan } = planned
  return {
    ok: true,
    path: plan.path,
    diff: redactDiff(plan.diff, plan.before, plan.after),
    notices: [...linkNotices(plan.path), ...plan.notices],
    apply: () => {
      try {
        const applied = applyChange(plan)
        return applied.ok ? null : applied.reason
      } catch (error) {
        return `${plan.path}: it could not be written — ${(error as Error).message}`
      }
    }
  }
}
