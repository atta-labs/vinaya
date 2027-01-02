import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
// The package's `main` is a UMD file that asks for its own parts at run time, which a bundle no longer has: name the
// ES module files, so that any bundle carries them.
import { applyEdits, findNodeAtLocation, type Node, parseTree } from 'jsonc-parser/lib/esm/main.js'
import type { Catalogue, Setting } from './entry.js'
import { machineFilePath, type OpenOptions } from './open.js'
import { isIgnoredByGit, isTrackedByGit, ownFileRoot } from './own-file.js'
import { checkOwnValues, type Locks } from './own-rules.js'
import type { Settings } from './resolve.js'
import { type DefaultBranchFetch, openTeamSettings } from './trusted.js'
import { isObject, type Json, parseObject, readLayer, SettingsError, validate } from './values.js'

// The one way a setting is changed: plan it, then apply the plan. Planning reads and writes nothing; applying swaps
// the whole file in one step. Only the text of the changed setting is edited, never the file re-serialised.

export type ChangeFile = 'team' | 'own' | 'machine'

export type ChangeRequest = { name: string; file: ChangeFile } & ({ value: unknown } | { remove: true })

export type ChangeOptions = OpenOptions & {
  /** The default branch's copy, which holds the lock list; needed to set a value in the own file. */
  fetchDefaultBranch?: DefaultBranchFetch
  /** States that a Vinaya command is asking, which alone may change a setting written by `vinaya`. */
  vinayaCommand?: boolean
  /** The caller's rules for a whole file, such as keys nobody declared: why it is invalid, or `null`. */
  checkFile?: (file: ChangeFile, content: Record<string, unknown>) => string | null
}

export type ChangePlan = {
  name: string
  file: ChangeFile
  path: string
  /** The file's text when it was planned; `null` when there was no file. */
  before: string | null
  /** The text applying writes; the same as `before` when there is nothing to change. */
  after: string | null
  /** The exact lines removed (`-`) and added (`+`); empty when there is nothing to change. */
  diff: string
  /** What the person should know about this change. */
  notices: readonly string[]
}

export type Planned = { ok: true; plan: ChangePlan } | { ok: false; reason: string }

export type Applied = { ok: true; notices: readonly string[] } | { ok: false; reason: string }

export type ApplyHooks = {
  /** Runs once the new text is written beside the file and before it is swapped in. */
  beforeSwap?: () => void
}

class Refusal extends Error {}

// A declaration, so that a bare call narrows what follows it.
function refuse(reason: string): never {
  throw new Refusal(reason)
}

// ── Reading the target ─────────────────────────────────────────────────────

/** The text of the file at `path`, or `null` only when there is none. */
function readTarget(path: string): string | null {
  try {
    if (!statSync(path).isFile()) return refuse(`${path}: it is not a regular file`)
    return readFileSync(path, 'utf-8')
  } catch (err) {
    if (err instanceof Refusal) throw err
    const { code } = err as NodeJS.ErrnoException
    if (code === 'ENOENT' && isLink(path)) return refuse(`${path}: it is a link to no file`)
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    return refuse(`${path}: it cannot be read (${code ?? 'unknown error'})`)
  }
}

const exists = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined

const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true

/** The team's file the openings read, or where one would be created: the repository's root, else `folder`. */
function teamPath(folder: string, fileName: string): string {
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    const path = join(dir, fileName)
    if (exists(path)) return path
    if (exists(join(dir, '.git'))) return path
    if (dir === dirname(dir)) return join(resolve(folder), fileName)
  }
}

function ownPath(folder: string, fileName: string): { path: string; root: string } {
  const root = ownFileRoot(folder)
  if (root === null) return refuse('there is no place for an own file: no repository with a primary checkout')
  const path = join(root, fileName)
  if (isLink(path)) return refuse(`${path}: it is a link, which is not trusted`)
  if (isTrackedByGit(root, fileName)) return refuse(`${path}: git tracks it, or could not say that it does not`)
  return { path, root }
}

// ── Editing the text ───────────────────────────────────────────────────────

const inline = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`
  if (!isObject(value)) return JSON.stringify(value)
  const pairs = Object.entries(value).map(([key, held]) => `${JSON.stringify(key)}: ${inline(held)}`)
  return pairs.length > 0 ? `{ ${pairs.join(', ')} }` : '{}'
}

type Style = { eol: string; unit: string }

const styleOf = (text: string): Style => ({
  eol: text.includes('\r\n') ? '\r\n' : '\n',
  unit: /\n([ \t]+)\S/.exec(text)?.[1] ?? '  '
})

const render = (value: unknown, multiline: boolean, indent: string, { eol, unit }: Style): string =>
  multiline && value !== null && typeof value === 'object' && Object.keys(value).length > 0
    ? JSON.stringify(value, null, unit).split('\n').join(`${eol}${indent}`)
    : inline(value)

const indentAt = (text: string, offset: number): string =>
  /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', offset - 1) + 1))?.[0] ?? ''

const spansLines = (text: string, node: Node): boolean =>
  text.slice(node.offset, node.offset + node.length).includes('\n')

const splice = (text: string, offset: number, end: number, content: string): string =>
  applyEdits(text, [{ offset, length: end - offset, content }])

const keyOf = (property: Node): unknown => property.children?.[0]?.value

/** The property `key` of an object node; a key held twice is refused, since readers take the last one. */
function propertyOf(object: Node, key: string, name: string): Node | undefined {
  const held = (object.children ?? []).filter((property) => keyOf(property) === key)
  if (held.length > 1) return refuse(`${name}: the file names "${key}" twice; remove one by hand first`)
  return held[0]
}

const rootOf = (text: string): Node => parseTree(text) ?? refuse('the file holds no JSON object')

/** The text with the value at `path` set, its missing groups added after the last member of the deepest one. */
function setAt(text: string, path: readonly string[], value: unknown, name: string): string {
  const style = styleOf(text)
  let object = rootOf(text)
  let outer: Node | null = null
  for (const [index, key] of path.entries()) {
    const held = propertyOf(object, key, name)?.children?.[1]
    if (index === path.length - 1 && held) {
      if (JSON.stringify(findValue(text, path)) === JSON.stringify(value)) return text
      const container = (held.type === 'object' || held.type === 'array') && (held.children?.length ?? 0) > 0
      const multiline = spansLines(text, container ? held : object)
      const content = render(value, multiline, indentAt(text, held.offset), style)
      return splice(text, held.offset, held.offset + held.length, content)
    }
    if (held) {
      if (held.type !== 'object') return refuse(`${name}: invalid value — its group is not an object`)
      outer = object
      object = held
      continue
    }
    const nested = path.slice(index + 1).reduceRight<unknown>((inner, part) => ({ [part]: inner }), value)
    const members = object.children ?? []
    const last = members.at(-1)
    const multiline = last || !outer ? spansLines(text, object) || (!outer && !last) : spansLines(text, outer)
    const indent = last && multiline ? indentAt(text, last.offset) : indentAt(text, object.offset) + style.unit
    const property = `${JSON.stringify(key)}: ${render(nested, multiline, indent, style)}`
    if (last) {
      const end = last.offset + last.length
      return splice(text, end, end, multiline ? `,${style.eol}${indent}${property}` : `, ${property}`)
    }
    const content = multiline
      ? `${style.eol}${indent}${property}${style.eol}${indentAt(text, object.offset)}`
      : ` ${property} `
    return splice(text, object.offset + 1, object.offset + object.length - 1, content)
  }
  return text
}

function findValue(text: string, path: readonly string[]): unknown {
  const node = findNodeAtLocation(rootOf(text), [...path])
  return node ? JSON.parse(text.slice(node.offset, node.offset + node.length)) : undefined
}

/** The text without the property at `path`, or unchanged when it holds none. An emptied group stays. */
function removeAt(text: string, path: readonly string[], name: string): string {
  let object = rootOf(text)
  for (const [index, key] of path.entries()) {
    const property = propertyOf(object, key, name)
    if (!property) return text
    const held = property.children?.[1]
    if (index < path.length - 1) {
      if (held?.type !== 'object') return refuse(`${name}: invalid value — its group is not an object`)
      object = held
      continue
    }
    const members = object.children ?? []
    const at = members.findIndex((member) => member.offset === property.offset)
    const next = members[at + 1]
    const previous = members[at - 1]
    if (previous) return splice(text, previous.offset + previous.length, property.offset + property.length, '')
    if (next) return splice(text, property.offset, next.offset, '')
    return splice(text, object.offset + 1, object.offset + object.length - 1, '')
  }
  return text
}

/** Where the text holds `setting`: its path, and in an own file the dotted key a stop or a removal also counts. */
function placesOf(setting: Setting, file: ChangeFile, content: Json): string[][] {
  const { name, ownFile } = setting
  const path = name.split('.')
  const counts = file === 'own' && (ownFile.may === 'tighten' || ownFile.may === 'remove')
  if (!counts || path.length === 1 || !Object.hasOwn(content, name)) return [path]
  let held: unknown = content
  for (const part of path) held = isObject(held) ? held[part] : undefined
  return held === undefined ? [[name]] : [path, [name]]
}

// ── The difference ─────────────────────────────────────────────────────────

const linesOf = (text: string | null): string[] => (text ? text.split(/(?<=\n)/) : [])

/** The removed and added lines, in hunks headed by the first line number of each side. */
function diffOf(path: string, before: string | null, after: string | null): string {
  if (before === after) return ''
  const a = linesOf(before)
  const b = linesOf(after)
  // Longest common run of lines, so that an unchanged line is never shown.
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!)
    }
  }
  const out = [`--- ${before === null ? '/dev/null' : path}`, `+++ ${path}`]
  const show = (sign: string, line: string) => out.push(`${sign}${line.replace(/\r?\n$/, '')}`)
  let i = 0
  let j = 0
  let open = false
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++
      j++
      open = false
      continue
    }
    if (!open) out.push(`@@ -${i + 1} +${j + 1} @@`)
    open = true
    if (j >= b.length || (i < a.length && common[i + 1]![j]! >= common[i]![j + 1]!)) show('-', a[i++]!)
    else show('+', b[j++]!)
  }
  return out.join('\n')
}

// ── What a change may do ───────────────────────────────────────────────────

const isList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/** What the team says, read once for a plan; `null` when the caller gave no way to read the default branch. */
type Team = () => Settings | null

function teamOf(catalogue: Catalogue, options: ChangeOptions): Team {
  const { fetchDefaultBranch } = options
  let answers: Settings | null | undefined
  return () => {
    if (answers === undefined) {
      answers = fetchDefaultBranch ? openTeamSettings(catalogue, { ...options, fetchDefaultBranch }) : null
    }
    return answers
  }
}

function locksOf(catalogue: Catalogue, team: Settings | null): Locks {
  const { lockList } = catalogue.files
  if (lockList === undefined) return []
  return team ? ((team.get(lockList) ?? []) as readonly string[]) : null
}

/** Refuses a value an own file may not give: one it cannot set, one the team locked, or a less careful one. */
function checkOwnChange(
  catalogue: Catalogue,
  setting: Setting,
  value: unknown,
  options: ChangeOptions,
  readTeam: Team
): void {
  const { name, ownFile: policy } = setting
  if (policy.may === 'nothing') refuse(`${name}: only the team can set it; an own file cannot`)
  const team = readTeam()
  const locks = locksOf(catalogue, team)
  if (locks === null) {
    refuse(`${name}: the team's list of locked settings is on the default branch, which was not read`)
  }
  const keys = isObject(value) ? Object.keys(value).map((key) => `${name}.${key}`) : []
  const locked = [name, ...keys].find((held) => locks.some((lock) => held === lock || held.startsWith(`${lock}.`)))
  if (locked) refuse(`${locked}: the team locked it`)

  if (policy.may === 'tighten' && value !== policy.careful) {
    refuse(`${name}: an own file can only make it more careful`)
  }
  if (policy.may === 'remove') {
    if (!isList(value)) refuse(`${name}: invalid value — an own file gives it a list of names`)
    if (!team && setting.readFrom === 'default-branch') {
      refuse(`${name}: the team's list is on the default branch, which was not read`)
    }
    const answers = team ?? openTeamSettings(catalogue, { ...options, fetchDefaultBranch: noDefaultBranch })
    const normalize = policy.normalize ?? ((item: string) => item)
    const listed = ((answers.get(name) ?? []) as string[]).map(normalize)
    const added = value.filter((item) => !listed.includes(normalize(item)))
    if (added.length > 0) {
      refuse(`${name}: an own file can only remove, and the team's list does not hold ${added.join(', ')}`)
    }
  }
}

// A `checkout` setting's team value needs no default branch.
const noDefaultBranch: DefaultBranchFetch = () => {
  throw new Error('404')
}

/** Refuses a new text the readers, or the caller's own rules, would not accept as a whole. */
function checkWholeFile(
  catalogue: Catalogue,
  file: ChangeFile,
  path: string,
  after: string,
  options: ChangeOptions,
  readTeam: Team
): void {
  const raw = parseObject(path, after, [...catalogue.settings.keys()])
  if (file === 'own') {
    // Removing needs no default branch; with it, a bad value the team locked stops nothing, as when reading.
    let locks: Locks = null
    try {
      locks = locksOf(catalogue, readTeam())
    } catch (err) {
      if (!(err instanceof SettingsError)) throw err
    }
    const own = { path, raw, unusable: null, unreadable: null, unasked: null, linkedWorktree: false, text: after }
    checkOwnValues(catalogue, own, locks)
  } else {
    readLayer(path, after, catalogue)
  }
  const why = options.checkFile?.(file, raw) ?? null
  if (why !== null) refuse(`${path}: the new file would be invalid — ${why}`)
}

/** The value as the file would hold it, refused when it is not one of the setting's valid values. */
function writtenValue(path: string, setting: Setting, value: unknown): unknown {
  const text = JSON.stringify(value)
  if (text === undefined) return refuse(`${setting.name}: invalid value — it cannot be written as JSON`)
  const written: unknown = JSON.parse(text)
  validate(path, setting, written)
  return written
}

function noticesOf(
  catalogue: Catalogue,
  setting: Setting,
  file: ChangeFile,
  creating: boolean,
  ownRoot: string | null,
  options: ChangeOptions
): string[] {
  const notices: string[] = []
  if (ownRoot !== null && creating) {
    const { ownFile } = catalogue.files
    const ignored = isIgnoredByGit(ownRoot, ownFile)
    if (ignored === false) {
      notices.push(`git does not ignore ${ownFile}: add it to .gitignore so that it is not committed`)
    }
    if (ignored === null) notices.push(`git could not say whether it ignores ${ownFile}`)
  }
  if (file === 'team' && setting.readFrom === 'default-branch') {
    notices.push(`${setting.name} is protected: this change counts only once it is on the default branch`)
  }
  if (file === 'team' && creating && exists(machineFilePath(catalogue, options.home))) {
    notices.push('there was no team file: once it exists, the machine-wide file no longer gives any value')
  }
  return notices
}

// ── The two steps ──────────────────────────────────────────────────────────

function plan(catalogue: Catalogue, request: ChangeRequest, options: ChangeOptions): ChangePlan {
  const { name, file } = request
  const setting = catalogue.settings.get(name) ?? refuse(`${name}: no such setting`)
  if ((options.env ?? process.env).VINAYA_ROLE) return refuse(`${name}: an agent never changes a setting`)
  if (setting.writtenBy === 'vinaya' && !options.vinayaCommand) {
    return refuse(`${name}: only a Vinaya command writes it`)
  }
  const removing = 'remove' in request
  if (file === 'machine' && !removing && setting.machineFile === 'ignored') {
    return refuse(`${name}: the machine-wide file may not set it`)
  }

  let path: string
  let ownRoot: string | null = null
  if (file === 'own') ({ path, root: ownRoot } = ownPath(options.folder, catalogue.files.ownFile))
  else if (file === 'team') path = teamPath(options.folder, catalogue.files.teamFile)
  else path = machineFilePath(catalogue, options.home)

  const before = readTarget(path)
  const unchanged = { name, file, path, before, after: before, diff: '', notices: [] }
  // Removing from a file that is not there creates none.
  if (removing && before === null) return unchanged

  const team = teamOf(catalogue, options)
  let value: unknown
  if (!removing) {
    value = writtenValue(path, setting, request.value)
    if (file === 'own') checkOwnChange(catalogue, setting, value, options, team)
  }

  const start = before ?? '{}\n'
  const content = parseObject(path, start, [name])
  let after = start
  for (const place of placesOf(setting, file, content)) {
    after = removing ? removeAt(after, place, name) : setAt(after, place, value, name)
  }
  if (after === before) return unchanged

  checkWholeFile(catalogue, file, path, after, options, team)
  const notices = noticesOf(catalogue, setting, file, before === null, ownRoot, options)
  return { name, file, path, before, after, diff: diffOf(path, before, after), notices }
}

const reasonOf = (err: unknown): string => {
  if (err instanceof Refusal || err instanceof SettingsError) return err.message
  // A file-system failure, such as a folder that cannot be searched.
  if (err instanceof Error && typeof (err as NodeJS.ErrnoException).code === 'string') return err.message
  throw err
}

/**
 * The change `request` asks for, as the exact difference it would make, or why it is refused. Writes nothing. A
 * removal returns the setting to what the other files and the default give.
 */
export function planChange(catalogue: Catalogue, request: ChangeRequest, options: ChangeOptions): Planned {
  try {
    return { ok: true, plan: plan(catalogue, request, options) }
  } catch (err) {
    return { ok: false, reason: reasonOf(err) }
  }
}

/** Writes `text` beside `path` and renames it over: a write that stops leaves the old file whole. */
function swapIn(path: string, text: string, hooks: ApplyHooks): void {
  const old = statSync(path, { throwIfNoEntry: false })
  // The team's file may be a link: the file it points to is replaced, and the link stays.
  const target = old ? realpathSync(path) : path
  mkdirSync(dirname(target), { recursive: true })
  const temporary = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    const handle = openSync(temporary, 'wx')
    try {
      writeFileSync(handle, text, 'utf-8')
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
    if (old) chmodSync(temporary, old.mode)
    hooks.beforeSwap?.()
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/**
 * Writes a planned change, unless the file changed since it was planned. A failed write throws and leaves the old
 * file as it was.
 */
export function applyChange({ file, path, before, after, notices }: ChangePlan, hooks: ApplyHooks = {}): Applied {
  try {
    if (file === 'own' && isLink(path)) return { ok: false, reason: `${path}: it is a link, which is not trusted` }
    if (readTarget(path) !== before) return { ok: false, reason: `${path}: it changed since this change was planned` }
  } catch (err) {
    return { ok: false, reason: reasonOf(err) }
  }
  if (after !== null && after !== before) swapIn(path, after, hooks)
  return { ok: true, notices }
}
