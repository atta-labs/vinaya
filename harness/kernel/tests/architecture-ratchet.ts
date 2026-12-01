import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, posix, relative, sep } from 'node:path'
import { type PathAliasTable, resolveAliasedSpecifier } from '@attalabs/test-selection'
import { BASE_CONFIG_PATH, parseAliasTable, readAliasTable } from '@harness/kernel/imports/alias-table.js'
import { compareLongImportsToBase } from './long-import-ratchet.js'

// The counted ratchet. The kernel side of the repository — every scope root
// below, outside any process — is meant to name no process and no role. Today
// it still does; this module counts each such name, and each import of a
// process, file by file, so a committed baseline can hold the count to what
// it is and let it only shrink. The retired package and folder names are
// refused across the whole tree by the repository's retired-token guard, so
// this module no longer counts them.
//
// Run as a command:
//   bun harness/kernel/tests/architecture-ratchet.ts --write              rewrites the baseline from the current tree
//   bun harness/kernel/tests/architecture-ratchet.ts --compare-base <rev>  refuses growth against the base commit's baseline

export const REPOSITORY_ROOT = join(import.meta.dir, '..', '..', '..')
const toRepositoryPath = (absolute: string, root: string): string => relative(root, absolute).split(sep).join('/')

/** Where the baseline lives, repository-relative; a base without it is read from the fallback path. */
export const BASELINE_PATH = toRepositoryPath(join(import.meta.dir, 'architecture-baseline.json'), REPOSITORY_ROOT)
export const BASELINE_FALLBACK_PATH = ['harness', 'tests', 'architecture-baseline.json'].join('/')
/** Old path → new owner path, for each ownership transfer that keeps a forwarding entry at the old path. */
export const OWNERSHIP_MAP_PATH = toRepositoryPath(join(import.meta.dir, 'ownership-map.json'), REPOSITORY_ROOT)
export const SPLIT_MAP_PATH = toRepositoryPath(join(import.meta.dir, 'split-map.json'), REPOSITORY_ROOT)

export const WRITE_COMMAND = 'bun harness/kernel/tests/architecture-ratchet.ts --write'
export const COMPARE_COMMAND = 'bun harness/kernel/tests/architecture-ratchet.ts --compare-base <base>'
const REMEDY = `Rewrite the baseline with \`${WRITE_COMMAND}\`; check it against the base with \`${COMPARE_COMMAND}\`.`

// ── The scope walk ──────────────────────────────────────────────────────────

export const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', '.turbo'])

export function* sourceFiles(folder: string): Generator<string> {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) yield* sourceFiles(join(folder, entry.name))
    } else if (SOURCE_FILE.test(entry.name)) {
      yield join(folder, entry.name)
    }
  }
}

/** The roots the ratchet scans. A root that no longer exists is skipped. */
export const SCOPE_ROOTS = ['harness', 'apps/cli/src']
const EXCLUDED_ROOTS = ['harness/processes']

/** Whether a repository-relative source file is counted: inside a scope root, outside a process, and not a test or fixture. */
export function isScanned(path: string): boolean {
  if (!SOURCE_FILE.test(path) || path.endsWith('.test.ts')) return false
  if (!SCOPE_ROOTS.some((root) => path.startsWith(`${root}/`))) return false
  if (EXCLUDED_ROOTS.some((root) => path.startsWith(`${root}/`))) return false
  const folders = path.split('/').slice(0, -1)
  return !folders.includes('tests') && !folders.includes('fixtures')
}

/** Every scanned file under `root`, repository-relative and sorted. */
export function scannedFiles(root: string): string[] {
  const files: string[] = []
  for (const scope of SCOPE_ROOTS) {
    const folder = join(root, scope)
    if (!existsSync(folder) || !statSync(folder).isDirectory()) continue
    for (const file of sourceFiles(folder)) {
      const path = toRepositoryPath(file, root)
      if (isScanned(path)) files.push(path)
    }
  }
  return files.sort()
}

// ── The token list and the matching rule ───────────────────────────────────

/** Process names: each matches as a plain substring; overlapping matches count once. */
export const PROCESS_TOKENS = ['processes/vinaya', 'process-vinaya', 'vinaya-strict']

/** Role names: each matches case-insensitively, as a whole word, optionally plural. */
export const ROLE_TOKENS = [
  'developer',
  'code-reviewer',
  'security-reviewer',
  'reviewer',
  'operator',
  'planner',
  'architect',
  'archivist',
  'tranche-archivist',
  'principal',
  'controller',
  'execution-planner'
]

const caseless = (token: string): string =>
  [...token]
    .map((c) => (/[a-z]/.test(c) ? `[${c}${c.toUpperCase()}]` : c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')))
    .join('')

// The character before is not a letter, digit, `_` or `-`; the token, optionally
// followed by one `s`, is followed by a character that is not a lowercase letter,
// digit, `_` or `-`. So `code-reviewer` is one match, never also `reviewer`;
// `developers`, `developerTurn` and `DeveloperTurnResult` match; `developed` does not.
export const ROLE_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_-])(?:${[...ROLE_TOKENS]
    .sort((a, b) => b.length - a.length)
    .map(caseless)
    .join('|')})s?(?![a-z0-9_-])`,
  'g'
)

// A module specifier inside `from '…'`, `import '…'`, `import('…')` or `require('…')`.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g

/**
 * Whether a specifier names a process. An aliased specifier is judged by the path it resolves to, never by its own
 * text: `@harness/workflow/…` has no `processes` segment and still names one. `aliases` is the repository's alias
 * table; with none, no specifier is an alias.
 */
const namesAProcess = (specifier: string, aliases: PathAliasTable = []): boolean =>
  specifier.startsWith('@attalabs/process-') ||
  (resolveAliasedSpecifier(specifier, aliases) ?? specifier).split('/').includes('processes')

export function importsOfAProcess(source: string, aliases: PathAliasTable = []): string[] {
  const offending: string[] = []
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[2] ?? ''
    if (namesAProcess(specifier, aliases)) offending.push(specifier)
  }
  return offending
}

/**
 * The specifiers of `source` that reach into an application (`apps/`), by a relative path or an alias whose target
 * resolves into one — the harness is generic machinery and depends on no product's code.
 */
export function importsOfAnApp(source: string, aliases: PathAliasTable = []): string[] {
  const offending: string[] = []
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[2] ?? ''
    const aliased = resolveAliasedSpecifier(specifier, aliases)
    const path = aliased ?? specifier
    if ((specifier.startsWith('.') || aliased !== null) && path.split('/').includes('apps')) offending.push(specifier)
  }
  return offending
}

const isCountedImport = (specifier: string, aliases: PathAliasTable = []): boolean => namesAProcess(specifier, aliases)

type Span = { start: number; end: number }
type Unit = Span & { kind: 'import' | 'process' | 'role' }
const within = (inner: Span, outer: Span): boolean => inner.start >= outer.start && inner.end <= outer.end
const overlaps = (a: Span, b: Span): boolean => a.start < b.end && b.start < a.end

/**
 * Every counted occurrence in `source`, with its span. An import counts once per
 * specifier, and the names inside a counted specifier are not counted again.
 * Text inside an `excluded` span (a pure forwarding statement) counts nothing.
 */
export function countedUnits(source: string, excluded: Span[] = [], aliases: PathAliasTable = []): Unit[] {
  const units: Unit[] = []
  const importSpans: Span[] = []
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[2] ?? ''
    if (!isCountedImport(specifier, aliases)) continue
    const end = (match.index ?? 0) + match[0].length - 1
    const span = { start: end - specifier.length, end }
    if (excluded.some((e) => within(span, e))) continue
    importSpans.push(span)
    units.push({ ...span, kind: 'import' })
  }
  const skipped = (span: Span): boolean => [...importSpans, ...excluded].some((s) => overlaps(span, s))

  const processMatches: Span[] = []
  for (const token of PROCESS_TOKENS) {
    for (let at = source.indexOf(token); at !== -1; at = source.indexOf(token, at + 1)) {
      processMatches.push({ start: at, end: at + token.length })
    }
  }
  processMatches.sort((a, b) => a.start - b.start || b.end - a.end)
  const groups: Span[] = []
  for (const m of processMatches) {
    const group = groups.at(-1)
    if (group && m.start < group.end) group.end = Math.max(group.end, m.end)
    else groups.push({ ...m })
  }
  for (const g of groups) if (!skipped(g)) units.push({ ...g, kind: 'process' })

  for (const match of source.matchAll(ROLE_PATTERN)) {
    const span = { start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }
    if (!skipped(span)) units.push({ ...span, kind: 'role' })
  }
  return units.sort((a, b) => a.start - b.start)
}

export const countSource = (source: string, excluded: Span[] = [], aliases: PathAliasTable = []): number =>
  countedUnits(source, excluded, aliases).length

// ── Paths: resolving a specifier or path string to a file in a tree ─────────

/** What a tree holds, so both the head working tree and a base commit can be asked the same question. */
export type Tree = { isFile(path: string): boolean; isDirectory(path: string): boolean }

export function workingTree(root: string): Tree {
  return {
    isFile: (path) => existsSync(join(root, path)) && statSync(join(root, path)).isFile(),
    isDirectory: (path) => existsSync(join(root, path)) && statSync(join(root, path)).isDirectory()
  }
}

function committedTree(root: string, rev: string): Tree {
  const files = new Set(git(root, ['ls-tree', '-r', '--name-only', rev]).split('\n').filter(Boolean))
  const folders = new Set<string>()
  for (const file of files) {
    const parts = file.split('/')
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'))
  }
  return { isFile: (path) => files.has(path), isDirectory: (path) => folders.has(path) }
}

const PATH_LIKE = /^[\w@.\-/]+$/

/**
 * The file or folder a path string names, read from `file`'s folder or the
 * nearest ancestor folder where it exists — a path joined to a package root
 * resolves as well as a relative import does. Unresolved strings give `null`.
 */
export function resolvePath(text: string, file: string, tree: Tree, nearestOnly = false): string | null {
  if (!text.includes('/') || !PATH_LIKE.test(text) || text.startsWith('@') || text.startsWith('node:')) return null
  const folders = file.split('/').slice(0, -1)
  const last = nearestOnly ? folders.length : 0
  for (let depth = folders.length; depth >= last; depth--) {
    const joined = posix.normalize(posix.join(folders.slice(0, depth).join('/') || '.', text))
    if (joined.startsWith('..')) continue
    const candidates = [joined, joined.replace(/\.(m|c)?js$/, '.$1ts'), `${joined}.ts`, `${joined}/index.ts`]
    for (const candidate of candidates) {
      if (tree.isFile(candidate) || tree.isDirectory(candidate)) return candidate
    }
  }
  return null
}

type Located = { target: string; contribution: number }

// The path a documentation claim anchor names, unquoted: `VINAYA:CLAIM: <path> contains|absent|sha256:…`, read from the
// repository root the way the claim check reads it.
const CLAIM_ANCHOR_PATH = /VINAYA:CLAIM:\s*(\S+)\s+(?:contains|absent|sha256)\s*:/gi

/** The spans of a source file's comments, line and block, leaving strings alone. */
function commentSpans(source: string): Span[] {
  const spans: Span[] = []
  let i = 0
  while (i < source.length) {
    const c = source[i] ?? ''
    const next = source[i + 1] ?? ''
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < source.length && source[j] !== c) j += source[j] === '\\' ? 2 : 1
      i = j + 1
    } else if (c === '/' && next === '/') {
      const j = source.indexOf('\n', i)
      const end = j === -1 ? source.length : j
      spans.push({ start: i, end })
      i = end
    } else if (c === '/' && next === '*') {
      const j = source.indexOf('*/', i + 2)
      const end = j === -1 ? source.length : j + 2
      spans.push({ start: i, end })
      i = end
    } else {
      i++
    }
  }
  return spans
}

// A repository path written in a comment: slash-separated segments, no spaces.
const COMMENT_PATH = /[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)+/g

/**
 * Each string literal, each claim anchor's path and each path written in a comment that names a file or a package, with
 * how many counted units it carries. A claim anchor's or a comment's path is located like a quoted path string, so
 * re-pointing it to a moved file is a relocation.
 */
function locatedStrings(
  source: string,
  file: string,
  tree: Tree,
  units: Unit[],
  aliases: PathAliasTable = []
): Located[] {
  const located: Located[] = []
  const quoted = new Set<number>()
  for (const match of source.matchAll(/(['"`])([^'"`\n]*)\1/g)) {
    const text = match[2] ?? ''
    const span = { start: (match.index ?? 0) + 1, end: (match.index ?? 0) + 1 + text.length }
    quoted.add(span.start)
    const target =
      (isCountedImport(text, aliases) || /^@attalabs\/[^/]+$/.test(text)) && !text.startsWith('.')
        ? text
        : resolvePath(text, file, tree)
    if (target === null) continue
    located.push({ target, contribution: units.filter((u) => within(u, span)).length })
  }
  for (const match of source.matchAll(CLAIM_ANCHOR_PATH)) {
    const text = match[1] ?? ''
    const start = (match.index ?? 0) + match[0].indexOf(text)
    quoted.add(start)
    const span = { start, end: start + text.length }
    const target = resolvePath(text, 'repository-root', tree)
    if (target === null) continue
    located.push({ target, contribution: units.filter((u) => within(u, span)).length })
  }
  for (const comment of commentSpans(source)) {
    for (const match of source.slice(comment.start, comment.end).matchAll(COMMENT_PATH)) {
      const text = (match[0] ?? '').replace(/[.-]+$/, '')
      const start = comment.start + (match.index ?? 0)
      if (quoted.has(start)) continue
      const target = resolvePath(text, file, tree)
      if (target === null) continue
      const span = { start, end: start + text.length }
      located.push({ target, contribution: units.filter((u) => within(u, span)).length })
    }
  }
  return located
}

// ── The ownership map and pure forwarding ───────────────────────────────────

export type OwnershipMap = Record<string, string>

export function readOwnershipMap(root: string): OwnershipMap {
  const path = join(root, OWNERSHIP_MAP_PATH)
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as OwnershipMap) : {}
}

/** `source` with every comment blanked to spaces, so offsets still line up; strings are left intact. */
function withoutComments(source: string): string {
  let out = ''
  let i = 0
  while (i < source.length) {
    const c = source[i] ?? ''
    const next = source[i + 1] ?? ''
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < source.length && source[j] !== c) j += source[j] === '\\' ? 2 : 1
      out += source.slice(i, j + 1)
      i = j + 1
    } else if (c === '/' && next === '/') {
      const j = source.indexOf('\n', i)
      const end = j === -1 ? source.length : j
      out += ' '.repeat(end - i)
      i = end
    } else if (c === '/' && next === '*') {
      const j = source.indexOf('*/', i + 2)
      const end = j === -1 ? source.length : j + 2
      out += source.slice(i, end).replace(/[^\n]/g, ' ')
      i = end
    } else {
      out += c
      i++
    }
  }
  return out
}

const FORWARDING = /export\s*(?:\*(?:\s*as\s+[\w$]+)?|(?:type\s+)?\{[^}]*\})\s*from\s*(['"])([^'"\n]+)\1\s*;?/g

/**
 * The forwarding statements of a file that is only `export * from` or
 * `export { … } from` statements of its mapped owner, or a refusal naming why it is not.
 */
export function forwardingSpans(
  source: string,
  file: string,
  owner: string,
  tree: Tree
): { spans: Span[] } | { refusal: string } {
  const code = withoutComments(source)
  const spans: Span[] = []
  let rest = code
  for (const match of code.matchAll(FORWARDING)) {
    const target = resolvePath(match[2] ?? '', file, tree)
    if (target !== owner) {
      return { refusal: `${file} forwards to ${match[2]}, not to its mapped owner ${owner}` }
    }
    const start = match.index ?? 0
    spans.push({ start, end: start + match[0].length })
    rest = rest.slice(0, start) + ' '.repeat(match[0].length) + rest.slice(start + match[0].length)
  }
  if (spans.length === 0) return { refusal: `${file} holds no forwarding statement to its mapped owner ${owner}` }
  if (rest.trim() !== '')
    return { refusal: `${file} holds code beyond forwarding statements to its mapped owner ${owner}` }
  return { spans }
}

/** A map entry whose old file exists but is not pure forwarding of its owner is refused. */
export function ownershipRefusals(map: OwnershipMap, read: (path: string) => string | null, tree: Tree): string[] {
  const refusals: string[] = []
  for (const [old, owner] of Object.entries(map)) {
    const source = read(old)
    if (source === null) continue
    const result = forwardingSpans(source, old, owner, tree)
    if ('refusal' in result) refusals.push(`ownership map entry refused: ${result.refusal}. ${REMEDY}`)
  }
  return refusals
}

function excludedSpans(path: string, source: string, map: OwnershipMap, tree: Tree): Span[] {
  const owner = map[path]
  if (owner === undefined) return []
  const result = forwardingSpans(source, path, owner, tree)
  return 'spans' in result ? result.spans : []
}

const isProcessPath = (path: string): boolean => path.startsWith('processes/') || path.startsWith('harness/processes/')

/**
 * Imports by a file under `harness/`, outside a process, that reach a process
 * through an old path the ownership map forwards to its owner: the boundary the
 * import check guards still holds when a dependency moves behind a forwarding entry.
 */
export function importsThroughForwarding(root: string, map: OwnershipMap = readOwnershipMap(root)): string[] {
  const tree = workingTree(root)
  const offending: string[] = []
  const aliases = readAliasTable(root)
  const harness = join(root, 'harness')
  if (!existsSync(harness)) return offending
  for (const absolute of sourceFiles(harness)) {
    const file = toRepositoryPath(absolute, root)
    if (isProcessPath(file)) continue
    for (const match of readFileSync(absolute, 'utf8').matchAll(SPECIFIER)) {
      const specifier = match[2] ?? ''
      const aliased = resolveAliasedSpecifier(specifier, aliases)
      if (!specifier.startsWith('.') && aliased === null) continue
      let target =
        aliased === null ? resolvePath(specifier, file, tree, true) : resolvePath(aliased, 'repository-root', tree)
      const seen = new Set<string>()
      while (target !== null && map[target] !== undefined && !seen.has(target)) {
        seen.add(target)
        target = map[target] ?? null
      }
      if (target !== null && seen.size > 0 && isProcessPath(target)) {
        offending.push(`${file} imports ${specifier}, which forwards to ${target}`)
      }
    }
  }
  return offending
}

// ── Counting a tree and the baseline ────────────────────────────────────────

export type Baseline = Record<string, number>

/** Each scanned file's count, for files that count above zero, keyed by repository-relative path. */
export function countTree(root: string, map: OwnershipMap = readOwnershipMap(root)): Baseline {
  const tree = workingTree(root)
  const aliases = readAliasTable(root)
  const counts: Baseline = {}
  for (const path of scannedFiles(root)) {
    const source = readFileSync(join(root, path), 'utf8')
    const count = countSource(source, excludedSpans(path, source, map, tree), aliases)
    if (count > 0) counts[path] = count
  }
  return counts
}

export const total = (baseline: Baseline): number => Object.values(baseline).reduce((sum, n) => sum + n, 0)

export function serializeBaseline(baseline: Baseline): string {
  const sorted: Baseline = {}
  for (const path of Object.keys(baseline).sort()) sorted[path] = baseline[path] ?? 0
  return `${JSON.stringify(sorted, null, 2)}\n`
}

export function writeBaseline(root: string = REPOSITORY_ROOT): Baseline {
  const counts = countTree(root)
  writeFileSync(join(root, BASELINE_PATH), serializeBaseline(counts))
  return counts
}

export function readBaseline(root: string = REPOSITORY_ROOT): Baseline {
  const path = join(root, BASELINE_PATH)
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Baseline) : {}
}

/** Each file whose count differs from its baseline entry, above or below; an absent entry is zero. */
export function compareWithBaseline(counts: Baseline, baseline: Baseline): string[] {
  const failures: string[] = []
  for (const path of [...new Set([...Object.keys(counts), ...Object.keys(baseline)])].sort()) {
    const count = counts[path] ?? 0
    const entry = baseline[path] ?? 0
    if (count > entry) {
      const why = path in baseline ? 'above its baseline entry' : 'and has no baseline entry'
      failures.push(`${path}: counts ${count}, baseline ${entry} — ${why}. ${REMEDY}`)
    } else if (count < entry) {
      failures.push(
        `${path}: counts ${count}, baseline ${entry} — below its baseline entry; lower the entry in this change. ${REMEDY}`
      )
    }
  }
  return failures
}

// ── The base comparison ─────────────────────────────────────────────────────

export function git(root: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 1 << 28
  })
}

export function gitShow(root: string, rev: string, path: string): string | null {
  try {
    return git(root, ['show', `${rev}:${path}`])
  } catch {
    return null
  }
}

type Renames = {
  /** New path → old path. */
  from: Map<string, string>
  /** Old path → new path. */
  to: Map<string, string>
  /** Files the change adds and git pairs with no base file. */
  added: Set<string>
  /** Base paths the change modifies, renames away or deletes. */
  touched: Set<string>
}

/**
 * New path → old path, and old path → new path, between the base and HEAD: git's rename detection, then optionally a base file
 * the change deletes paired with a head file it adds under the same file name when each is the only one of that name
 * (a move that rewrote too much of the file for git to see it as the same file).
 */
export function renames(root: string, base: string, { sameNameFallback = true } = {}): Renames {
  const from = new Map<string, string>()
  const to = new Map<string, string>()
  const added = new Set<string>()
  const touched = new Set<string>()
  const deleted = new Set<string>()
  const fields = git(root, ['diff', '--find-renames', '--name-status', '-z', base, 'HEAD']).split('\0')
  for (let i = 0; i < fields.length; ) {
    const status = fields[i++]
    const old = fields[i++]
    if (!status || !old) continue
    if (status.startsWith('R')) {
      const renamed = fields[i++]
      if (!renamed) continue
      from.set(renamed, old)
      to.set(old, renamed)
      touched.add(old)
    } else if (status === 'A') added.add(old)
    else if (status === 'D') {
      deleted.add(old)
      touched.add(old)
    } else if (status === 'M') touched.add(old)
  }
  if (!sameNameFallback) return { from, to, added, touched }

  const named = (paths: Set<string>): Map<string, string[]> => {
    const byName = new Map<string, string[]>()
    for (const path of paths)
      byName.set(path.split('/').at(-1) ?? path, [...(byName.get(path.split('/').at(-1) ?? path) ?? []), path])
    return byName
  }
  const deletedByName = named(deleted)
  const addedByName = named(added)
  for (const [name, gone] of deletedByName) {
    const arrived = addedByName.get(name)
    if (gone.length !== 1 || arrived?.length !== 1) continue
    const [old] = gone
    const [renamed] = arrived
    if (old === undefined || renamed === undefined) continue
    from.set(renamed, old)
    to.set(old, renamed)
    added.delete(renamed)
  }
  return { from, to, added, touched }
}

type Split = { old: string; paths: string[]; allowance: number; effective: number }

type SplitMap = { entries: Record<string, unknown>; duplicates: Set<string> }

/** The split map committed at `rev`, or null when the file there is not a regular JSON object file. */
function readSplitMap(root: string, rev: string): SplitMap | null {
  const entry = git(root, ['ls-tree', rev, '--', SPLIT_MAP_PATH])
  if (entry === '') return { entries: {}, duplicates: new Set() }
  if (!/^100(?:644|755) blob /.test(entry)) return null
  try {
    const source = git(root, ['show', `${rev}:${SPLIT_MAP_PATH}`])
    const parsed: unknown = JSON.parse(source)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null

    // The text is valid JSON. Match strings as whole tokens so punctuation inside them cannot change the depth.
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    let depth = 0
    for (const [token, quoted, colon] of source.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}[\]]/g)) {
      if (token === '{' || token === '[') depth++
      else if (token === '}' || token === ']') depth--
      else if (depth === 1 && quoted !== undefined && colon !== undefined) {
        const path = JSON.parse(quoted) as string
        if (seen.has(path)) duplicates.add(path)
        seen.add(path)
      }
    }
    return { entries: parsed as Record<string, unknown>, duplicates }
  } catch {
    return null
  }
}

// Keep paths on one log line, including paths containing Unicode line separators.
function quoteSplitPath(path: string): string {
  return JSON.stringify(path).replace(
    /[^\x20-\x7e]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

const displaySplitPath = (path: string): string => (/[^\w@./-]/.test(path) ? quoteSplitPath(path) : path)

/** Whether the base split map holds an entry for `old` with exactly these destinations, in the same order. */
function carriedFromBase(baseSplitMap: SplitMap | null, old: string, destinations: unknown): boolean {
  if (baseSplitMap === null || !Object.hasOwn(baseSplitMap.entries, old)) return false
  return JSON.stringify(baseSplitMap.entries[old]) === JSON.stringify(destinations)
}

function splitGroups(
  splitMap: SplitMap | null,
  baseSplitMap: SplitMap | null,
  baseBaseline: Baseline,
  headFiles: string[],
  baseTree: Tree,
  changes: Renames,
  ownership: OwnershipMap
): { byPath: Map<string, Split>; groups: Split[]; refusals: string[] } {
  const byPath = new Map<string, Split>()
  const groups: Split[] = []
  const refusals: string[] = []
  if (splitMap === null) {
    refusals.push(
      `${SPLIT_MAP_PATH} refused. Commit a regular JSON file with an object mapping old paths to arrays of destination paths.`
    )
    return { byPath, groups, refusals }
  }
  for (const path of splitMap.duplicates) {
    refusals.push(
      `split map entry refused for ${quoteSplitPath(path)} — the old path is repeated. Combine its destinations into one entry.`
    )
  }
  if (refusals.length > 0) return { byPath, groups, refusals }

  const scanned = new Set(headFiles)
  const owned = new Set([...Object.keys(ownership), ...Object.values(ownership)])
  for (const [old, destinations] of Object.entries(splitMap.entries)) {
    // An entry identical in the base split map was declared by an earlier change. Its files are not pooled:
    // each is compared against its own base entry, like any file outside a split.
    if (carriedFromBase(baseSplitMap, old, destinations)) continue
    const refuse = (reason: string): void => {
      refusals.push(`split map entry refused for ${quoteSplitPath(old)} — ${reason}`)
    }
    if (
      !Array.isArray(destinations) ||
      destinations.length === 0 ||
      !destinations.every((path): path is string => typeof path === 'string' && path !== '')
    ) {
      refuse('use a nonempty array of repository-relative destination paths.')
      continue
    }
    if (!Object.hasOwn(baseBaseline, old)) refuse('the old file has no base entry. Use an old path with a base entry.')
    if (destinations.includes(old)) refuse('the old file is also a destination. Remove it from the destinations.')
    const missing = destinations.find((path) => !scanned.has(path))
    if (missing !== undefined)
      refuse(`${displaySplitPath(missing)} is outside the head scan. List only scanned destination files.`)
    if (!destinations.some((path) => !baseTree.isFile(path) && (changes.added.has(path) || changes.from.has(path)))) {
      refuse('no destination was added by this change. Remove the stale entry.')
    }

    const paths = [...new Set([old, ...destinations])]
    const allowance = paths.reduce((sum, path) => sum + (baseBaseline[path] ?? 0), 0)
    const split = { old, paths, allowance, effective: 0 }
    groups.push(split)
    for (const path of paths) {
      const label = displaySplitPath(path)
      if (owned.has(path)) refuse(`${label} is in the ownership map. Keep the path in only one map.`)
      const other = byPath.get(path)
      if (other === undefined) byPath.set(path, split)
      else
        refuse(
          `${label} also belongs to the entry for ${displaySplitPath(other.old)}. List the path in only one split entry.`
        )
    }
  }
  return { byPath, groups, refusals }
}

/** The workspace folder a package scope names, so an import of the package reads as an import of that folder. */
function packageFolder(target: string, folders: ReadonlyMap<string, string> = new Map()): string | null {
  const match = /^(@attalabs\/[^/]+)/.exec(target)
  if (!match) return null
  return folders.get(match[1] as string) ?? `packages/${(match[1] as string).slice('@attalabs/'.length)}`
}

/** Each workspace package under `packages/` at `rev`, by its declared name: a package's folder need not carry its name. */
function packageFolders(root: string, rev: string): Map<string, string> {
  const folders = new Map<string, string>()
  let listing = ''
  try {
    listing = git(root, ['ls-tree', '-r', '--name-only', rev, '--', 'packages'])
  } catch {
    return folders
  }
  for (const file of listing.split('\n')) {
    const match = /^(packages\/[^/]+)\/package\.json$/.exec(file)
    if (!match) continue
    try {
      const name = (JSON.parse(gitShow(root, rev, file) ?? '{}') as { name?: string }).name
      if (typeof name === 'string') folders.set(name, match[1] as string)
    } catch {}
  }
  return folders
}

type Sources = { base(path: string): string | null; head(path: string): string | null }

/** The distinctive lines of a source: trimmed, long enough not to be a brace or a bare keyword. */
const significantLines = (source: string): string[] =>
  source
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 12)

/**
 * Whether a head import target is a file the change moved or added out of the base import's target: a moved file whose
 * base path is that target (or lies under it), or an added file with a line that the change took out of a base file
 * that is the target (or lies under it) — a line the base file held and its head version no longer holds.
 */
function derivedFrom(
  headTarget: string,
  baseTarget: string,
  env: { changes: Renames; baseTree: Tree; sources: Sources; folders?: ReadonlyMap<string, string> }
): boolean {
  const { changes, baseTree, sources } = env
  const folder = packageFolder(baseTarget, env.folders)
  // A base file that only forwarded to the head target (a forwarding module the change deleted): the head import
  // reaches directly what the base import reached through it.
  if (
    baseTree.isFile(baseTarget) &&
    forwardsTo(baseTarget, changes.from.get(headTarget) ?? headTarget, baseTree, sources)
  )
    return true
  const inside = (path: string): boolean =>
    path === baseTarget || path.startsWith(`${baseTarget}/`) || (folder !== null && path.startsWith(`${folder}/`))
  const origin = changes.from.get(headTarget)
  if (origin !== undefined) {
    if (inside(origin)) return true
    const packageEntry = (scope: string): string | null => {
      const dir = packageFolder(scope, env.folders)
      if (dir === null) return null
      try {
        const manifest = JSON.parse(sources.base(`${dir}/package.json`) ?? '{}') as {
          main?: string
          exports?: Record<string, string>
        }
        const entry = manifest.exports?.['.'] ?? manifest.main ?? './src/index.ts'
        return typeof entry === 'string' ? resolvePath(entry, `${dir}/package.json`, baseTree, true) : null
      } catch {
        return null
      }
    }
    // A relative barrel import owns only the modules it actually re-exported at the base, not its whole folder.
    const seen = new Set<string>()
    const reexportsOrigin = (file: string): boolean => {
      if (file === origin) return true
      if (seen.has(file) || !baseTree.isFile(file)) return false
      seen.add(file)
      for (const match of withoutComments(sources.base(file) ?? '').matchAll(FORWARDING)) {
        const target = resolvePath(match[2] ?? '', file, baseTree, true) ?? packageEntry(match[2] ?? '')
        if (target !== null && reexportsOrigin(target)) return true
      }
      return false
    }
    return reexportsOrigin(packageEntry(baseTarget) ?? baseTarget)
  }
  if (baseTree.isFile(headTarget) || !changes.added.has(headTarget)) return false
  const arrived = significantLines(sources.head(headTarget) ?? '')
  return [...changes.touched].filter(inside).some((file) => {
    const had = new Set(significantLines(sources.base(file) ?? ''))
    const has = new Set(significantLines(sources.head(mapTarget(file, changes.to)) ?? ''))
    return arrived.some((line) => had.has(line) && !has.has(line))
  })
}

/** Whether the base file `file` is only forwarding statements that reach `target`, directly or through another such file. */
function forwardsTo(file: string, target: string, tree: Tree, sources: Sources, seen = new Set<string>()): boolean {
  if (seen.has(file)) return false
  seen.add(file)
  const code = withoutComments(sources.base(file) ?? '')
  const statements = [...code.matchAll(FORWARDING)]
  if (statements.length === 0) return false
  let rest = code
  for (const match of statements) rest = rest.replace(match[0], '')
  if (rest.trim() !== '') return false
  return statements.some((match) => {
    const next = resolvePath(match[2] ?? '', file, tree, true)
    return next !== null && (next === target || forwardsTo(next, target, tree, sources, seen))
  })
}

/** A base-side target, carried through the renames to where it lives at the head. */
function mapTarget(target: string, to: Map<string, string>): string {
  const renamed = to.get(target)
  if (renamed !== undefined) return renamed
  for (const [old, now] of to) {
    if (!old.startsWith(`${target}/`)) continue
    const suffix = old.slice(target.length)
    if (now.endsWith(suffix)) return now.slice(0, now.length - suffix.length)
  }
  return target
}

export type BaseComparison = { notice: string | null; failures: string[]; baseTotal: number; headTotal: number }

type RelocationInput = {
  source: string
  path: string
  baseSource: string
  basePath: string
  units: Unit[]
  baseUnits: Unit[]
}

/**
 * The adjustment to a file's head count for what the change only relocated, so moving code is never adding it:
 * an import specifier, quoted path, claim anchor path or comment path that named a file the change moves and now names
 * its new place counts what the base one counted (through git's renames and the same-name renames); and one counted
 * import that became several, each of a file the change moves or adds out of the base import's target, counts as the
 * one base import.
 */
function relocatedUnits(
  input: RelocationInput,
  env: {
    headTree: Tree
    baseTree: Tree
    changes: Renames
    sources: Sources
    folders?: ReadonlyMap<string, string>
    aliases?: PathAliasTable
    baseAliases?: PathAliasTable
  }
): number {
  const { headTree, baseTree, changes } = env
  const pending = locatedStrings(input.baseSource, input.basePath, baseTree, input.baseUnits, env.baseAliases).map(
    (l) => ({
      ...l,
      mapped: mapTarget(l.target, changes.to),
      taken: false
    })
  )
  let adjustment = 0
  const unmatched: Located[] = []
  for (const located of locatedStrings(input.source, input.path, headTree, input.units, env.aliases)) {
    const match = pending.find((p) => !p.taken && p.mapped === located.target)
    if (match === undefined) {
      unmatched.push(located)
      continue
    }
    match.taken = true
    adjustment += match.contribution - located.contribution
  }
  for (const located of unmatched) {
    if (located.contribution === 0) continue
    const origin = pending.find((p) => derivedFrom(located.target, p.target, env))
    if (origin === undefined) continue
    if (!origin.taken) {
      origin.taken = true
      adjustment += origin.contribution
    }
    adjustment -= located.contribution
  }
  return adjustment
}

/**
 * Compares the head tree's counts with the base commit's committed baseline.
 * Fails when a file counts above the base entry of the same file or of the file
 * it was renamed from, when a file with no base entry counts above zero, or when
 * the head total is above the base total. A relocated import or path string
 * keeps its base count, and an owner inherits the base entry of each old path
 * the ownership map forwards to it. A declared split compares its files together
 * against their own base entries. A base with no baseline passes with a notice.
 */
export function compareBase(root: string, base: string): BaseComparison {
  const baseBaselineText = gitShow(root, base, BASELINE_PATH) ?? gitShow(root, base, BASELINE_FALLBACK_PATH)
  if (baseBaselineText === null) {
    return {
      notice: `architecture ratchet: the base ${base} has no baseline at ${[...new Set([BASELINE_PATH, BASELINE_FALLBACK_PATH])].join(' or ')} — nothing to compare; this change's baseline becomes the first.`,
      failures: [],
      baseTotal: 0,
      headTotal: 0
    }
  }
  const baseBaseline = JSON.parse(baseBaselineText) as Baseline
  const headTree = workingTree(root)
  const baseTree = committedTree(root, base)
  const map = readOwnershipMap(root)
  const baseMapText = gitShow(root, base, OWNERSHIP_MAP_PATH)
  const baseMap = baseMapText === null ? {} : (JSON.parse(baseMapText) as OwnershipMap)
  // Each side is read with its own alias table: the base commit may declare none.
  const aliases = readAliasTable(root)
  const baseAliases = parseAliasTable(gitShow(root, base, BASE_CONFIG_PATH) ?? '')
  const changes = renames(root, base)
  const folders = packageFolders(root, base)
  const { from, to } = changes
  const readHead = (path: string): string | null =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null
  const sources: Sources = { base: (path) => gitShow(root, base, path), head: readHead }

  const headFiles = scannedFiles(root)
  // The base split map is read only to recognise an entry carried unchanged from it.
  const [headSplitMap, baseSplitMap] = [readSplitMap(root, 'HEAD'), readSplitMap(root, base)]
  const splits = splitGroups(headSplitMap, baseSplitMap, baseBaseline, headFiles, baseTree, changes, map)
  const failures = [...ownershipRefusals(map, readHead, headTree), ...splits.refusals]
  if (failures.length > 0) return { notice: null, failures, baseTotal: total(baseBaseline), headTotal: 0 }

  const inherited = new Map<string, number>()
  const pooledTransfers = new Map<string, { amount: number; split: Split; renamed: string }>()
  for (const [old, owner] of Object.entries(map)) {
    const origin = from.get(old) ?? old
    const amount = baseBaseline[origin] ?? 0
    inherited.set(owner, (inherited.get(owner) ?? 0) + amount)
    const split = splits.byPath.get(origin)
    if (split !== undefined && amount > 0) {
      pooledTransfers.set(owner, { amount: (pooledTransfers.get(owner)?.amount ?? 0) + amount, split, renamed: old })
    }
  }

  let headTotal = 0
  // What a file moved from a path the ratchet does not scan brings with it: counted nowhere in the base baseline.
  let carriedIn = 0
  for (const path of headFiles) {
    const split = splits.byPath.get(path)
    const source = readHead(path) ?? ''
    const units = countedUnits(source, excludedSpans(path, source, map, headTree), aliases)
    const basePath = baseTree.isFile(path) ? path : from.get(path)
    let effective = units.length
    let allowance = (basePath === undefined ? 0 : (baseBaseline[basePath] ?? 0)) + (inherited.get(path) ?? 0)
    if (basePath !== undefined) {
      const baseSource = gitShow(root, base, basePath) ?? ''
      const baseUnits = countedUnits(baseSource, excludedSpans(basePath, baseSource, baseMap, baseTree), baseAliases)
      if (split === undefined && basePath !== path && !isScanned(basePath)) {
        allowance += baseUnits.length
        carriedIn += baseUnits.length
      }
      if (units.length > 0)
        effective += relocatedUnits(
          { source, path, baseSource, basePath, units, baseUnits },
          { headTree, baseTree, changes, sources, folders, aliases, baseAliases }
        )
    }
    headTotal += effective
    if (split !== undefined) {
      split.effective += effective
      continue
    }
    const renameSplit = basePath !== undefined && basePath !== path ? splits.byPath.get(basePath) : undefined
    const pooledRename = renameSplit !== undefined && basePath !== undefined ? (baseBaseline[basePath] ?? 0) : 0
    const transfer = pooledTransfers.get(path)
    const unpooledAllowance = allowance - pooledRename - (transfer?.amount ?? 0)
    if (effective > 0 && effective > unpooledAllowance && effective <= allowance) {
      if (transfer !== undefined) {
        failures.push(
          `split map entry refused for ${quoteSplitPath(transfer.split.old)} — ownership-map transfer from ${displaySplitPath(transfer.renamed)} to ${displaySplitPath(path)} needs a pooled base entry. Remove the split declaration or the conflicting ownership-map entry.`
        )
      } else if (renameSplit !== undefined) {
        failures.push(
          `split map entry refused for ${quoteSplitPath(renameSplit.old)} — a pooled base entry is needed by rename destination ${displaySplitPath(path)}. Include the rename destination in this split or remove the declaration.`
        )
      }
    }
    if (effective > allowance) {
      const why =
        basePath === undefined
          ? 'a file with no base entry counts above zero'
          : basePath === path
            ? 'above its base entry'
            : `above the base entry of ${basePath}, which it was renamed from`
      failures.push(`${path}: counts ${effective}, base ${allowance} — ${why}. ${REMEDY}`)
    }
  }
  for (const { old, paths, effective, allowance } of splits.groups) {
    if (effective > allowance) {
      failures.push(
        `split of ${displaySplitPath(old)} (${paths.map(displaySplitPath).join(', ')}): combined count ${effective}, combined base entries ${allowance} — above the pooled base entries. ${REMEDY}`
      )
    }
  }
  const baseTotal = total(baseBaseline) + carriedIn
  if (headTotal > baseTotal) {
    failures.push(`total: counts ${headTotal}, base ${baseTotal} — the head total is above the base total. ${REMEDY}`)
  }
  return { notice: null, failures, baseTotal, headTotal }
}

// ── The command ─────────────────────────────────────────────────────────────

const say = (line: string): void => void process.stdout.write(`${line}\n`)
const complain = (line: string): void => void process.stderr.write(`${line}\n`)

function main(argv: string[]): number {
  if (argv[0] === '--write') {
    const counts = writeBaseline()
    say(
      `architecture ratchet: wrote ${BASELINE_PATH} — total ${total(counts)} across ${Object.keys(counts).length} files.`
    )
    return 0
  }
  if (argv[0] === '--compare-base' && argv[1]) {
    const base = argv[1]
    try {
      git(REPOSITORY_ROOT, ['rev-parse', '--verify', `${base}^{commit}`])
    } catch {
      complain(`architecture ratchet: the base cannot be read — \`git rev-parse --verify ${base}^{commit}\` failed.`)
      return 2
    }
    const result = compareBase(REPOSITORY_ROOT, base)
    const longImports = compareLongImportsToBase(REPOSITORY_ROOT, base)
    if (result.notice) say(result.notice)
    for (const failure of result.failures) complain(failure)
    if (!result.notice && result.failures.length === 0)
      say(`architecture ratchet: head total ${result.headTotal}, base total ${result.baseTotal} — no growth.`)
    if (longImports.notice) say(longImports.notice)
    for (const failure of longImports.failures) complain(failure)
    if (longImports.failures.length > 0 || result.failures.length > 0) return 1
    return 0
  }
  complain(`usage: ${WRITE_COMMAND}\n       ${COMPARE_COMMAND}`)
  return 2
}

if (import.meta.main) process.exit(main(process.argv.slice(2)))
