#!/usr/bin/env bun
/**
 * atta-labs/ui-rules — a custom vinaya check that refuses UI code breaking the
 * portal's UI rules (`.claude/rules/ui-components.md` and
 * `.claude/rules/ui-theme-tokens.md`).
 *
 * Contract: emit one JSON line on stderr per finding via `emitCheckError`,
 * then exit 0 (pass) or 1 (findings). The RUNNER enforces the timeout. This
 * file is standalone (no import from the vinaya CLI's own source tree).
 *
 * The original rules scan added lines against the merge base, including staged
 * and unstaged edits, in web apps and shared UI and CMS packages.
 *
 * Findings:
 *   1. Tailwind palette classes             text-green-500, hover:bg-zinc-900
 *   2. Arbitrary colour values              bg-[#1a1610], text-[oklch(...)]
 *   3. Absolute colours                     text-white, bg-black/80
 *   4. Colour literals in a style           color: '#fff', fill="rgb(...)", a CSS hex
 *   5. CSS variable declarations            --x: 1px, '--x': v, setProperty('--x', v)
 *   6. Icon packages beyond lucide-react    react-icons, @heroicons/*, ...
 *   7. Raw interactive HTML elements        <button>, <a>, <input>, ... outside the component library
 *   8. A card or a table built by hand      `rounded-xl border bg-card`, <table>, role='row', gridTemplateColumns
 *   9–13. Arbitrary size, tracking, leading, radius and spacing utilities
 *         also compare added and removed lines and check changed-file counts.
 *
 * `var(--x)` is a use, never a declaration, and is not flagged.
 */

import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

type CheckError = {
  schema: 1
  check: string
  severity: 'error' | 'warning'
  message: string
  agent_recovery_prompt: string
  file?: string
  line?: number
}

export type Finding = {
  file: string
  line: number
  snippet: string
  rule: string
  ruleFile: string
  recovery?: string
}

export type AddedLine = { file: string; line: number; text: string }

const CHECK_NAME = 'atta-labs/ui-rules'
const THEME_RULES = '.claude/rules/ui-theme-tokens.md'
const COMPONENT_RULES = '.claude/rules/ui-components.md'
export const BASELINE_FILE = 'scripts/vinaya-checks/ui-rules.baseline.json'

function emitCheckError(error: CheckError): void {
  process.stderr.write(`${JSON.stringify(error)}\n`)
}

const COLOR_PROPS = [
  'text',
  'bg',
  'border',
  'ring',
  'from',
  'to',
  'via',
  'placeholder',
  'decoration',
  'outline',
  'caret',
  'fill',
  'stroke',
  'divide',
  'accent',
  'shadow'
].join('|')

const PALETTE = [
  'slate',
  'gray',
  'zinc',
  'neutral',
  'stone',
  'red',
  'orange',
  'amber',
  'yellow',
  'lime',
  'green',
  'emerald',
  'teal',
  'cyan',
  'sky',
  'blue',
  'indigo',
  'violet',
  'purple',
  'fuchsia',
  'pink',
  'rose'
].join('|')

const STYLE_COLOR_PROPS = [
  'color',
  'background',
  'backgroundColor',
  'backgroundImage',
  'borderColor',
  'borderTopColor',
  'borderRightColor',
  'borderBottomColor',
  'borderLeftColor',
  'outlineColor',
  'caretColor',
  'fill',
  'stroke',
  'stopColor',
  'floodColor',
  'textDecorationColor'
].join('|')

// The lookbehind rejects matches inside identifiers (`is-blue-team-500`) while
// still allowing a variant prefix (`hover:bg-red-500`).
const PALETTE_RE = new RegExp(`(?<![\\w-])(?:${COLOR_PROPS})-(?:${PALETTE})-\\d{2,3}(?:\\/\\d{1,3})?(?![\\w-])`, 'g')
const ARBITRARY_HEX_RE = new RegExp(`(?<![\\w-])(?:${COLOR_PROPS})-\\[#[0-9a-fA-F]{3,8}\\]`, 'g')
const ARBITRARY_FUNC_RE = new RegExp(`(?<![\\w-])(?:${COLOR_PROPS})-\\[(?:oklch|hsla?|rgba?)\\(`, 'g')
const ABSOLUTE_RE = new RegExp(`(?<![\\w-])(?:${COLOR_PROPS})-(?:white|black)(?:\\/\\d{1,3})?(?![\\w-])`, 'g')
// A colour-bearing style property or SVG attribute followed by a quoted literal.
const STYLE_LITERAL_RE = new RegExp(
  `(?:${STYLE_COLOR_PROPS})\\s*[:=]\\s*\\{?\\s*['"\`]\\s*(?:#[0-9a-fA-F]{3,8}|(?:oklch|hsla?|rgba?)\\()`,
  'g'
)
const CSS_HEX_RE = /(?<![\w&])#[0-9a-fA-F]{3,8}\b/g
const CSS_FUNC_RE = /\b(?:oklch|hsla?|rgba?)\s*\(/g

// `--x:` as a declaration: bare in a stylesheet or a Tailwind `[--x:v]`, or as a
// quoted object key. `var(--x)` has no colon after the name and never matches.
const VARIABLE_DECLARATION_RE = /(?<![\w-])--[a-zA-Z][\w-]*['"]?\s*:/g
const SET_PROPERTY_RE = /setProperty\(\s*['"`]--/g

const FORBIDDEN_ICON_PACKAGES = [
  /^react-icons(?:\/|$)/,
  /^@heroicons\//,
  /^@phosphor-icons\//,
  /^@tabler\//,
  /^@fortawesome\//,
  /^@radix-ui\/react-icons(?:\/|$)/,
  /^iconoir-react(?:\/|$)/
]
const IMPORT_SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"]([^'"]+)['"]/g

const RAW_ELEMENT_RE = /<(button|a|input|textarea|select|option|dialog|details|summary)(?=[\s>/]|$)/g

// A card drawn from classes: a radius, a border and the card's own fill in one class string.
const CARD_CLASS = (name: string) => String.raw`(?=[^'"\`]*(?<![\w:/-])${name}(?![\w/-]))`
const HAND_BUILT_CARD_RE = new RegExp(
  String.raw`['"\`]${CARD_CLASS('rounded-(?:md|lg|xl|2xl|3xl)')}${CARD_CLASS('border')}${CARD_CLASS('bg-card')}[^'"\`]*['"\`]`,
  'g'
)
const HAND_BUILT_TABLE_RE =
  /<(?:table|thead|tbody|tfoot|tr|th|td)(?=[\s>/]|$)|\brole=\{?['"](?:table|grid|rowgroup|row|columnheader|rowheader|cell|gridcell)['"]|\bgridTemplateColumns\b/g

const NUMBER = String.raw`[+-]?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?`
const LENGTH_UNIT =
  'px|cm|mm|q|in|pt|pc|r?em|r?ex|r?ch|r?cap|r?ic|r?lh|(?:[sld])?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max)'
const LENGTH = `${NUMBER}(?:${LENGTH_UNIT})`
const BASELINE_RULES = {
  'arbitrary font size': {
    pattern: new RegExp(
      String.raw`(?<![\w-])!?text-\[(?:length:[^\]\r\n]+|${LENGTH}|${NUMBER}%|(?:calc|min|max|clamp)\([^\]\r\n]+\))\]`,
      'gi'
    ),
    recovery: "Use the `size` prop on `Text` or `Heading`, such as `<Text size='sm'>`."
  },
  'arbitrary tracking': {
    pattern: /(?<![\w-])!?tracking-\[[^\]\r\n]+\]/g,
    recovery: "Use `<Text tracking='tight'>` or `variant='eyebrow'` for a label."
  },
  'arbitrary leading': {
    pattern: /(?<![\w-])!?leading-\[[^\]\r\n]+\]/g,
    recovery: "Use the `leading` prop on `Text` or `Heading`, such as `<Text leading='snug'>`."
  },
  'arbitrary radius': {
    pattern: /(?<![\w-])!?rounded(?:-[trblse]|-[tb][rl]|-[se][se])?-\[[^\]\r\n]+\]/g,
    recovery: 'Use a theme radius step such as `rounded-md`.'
  },
  'arbitrary spacing': {
    pattern: new RegExp(
      String.raw`(?<![\w-])!?-?(?:[pm](?:[xytrblse]|[bi][se])?|gap(?:-[xy])?|space-[xy])-\[${LENGTH}\]`,
      'gi'
    ),
    recovery: 'Use the spacing scale, for example `p-3`, `gap-2` or `space-x-2`.'
  }
}

const UI_EXTENSIONS = ['tsx', 'jsx', 'ts', 'js', 'mts', 'cts', 'mjs', 'cjs', 'css']
const UI_FILE_RE = new RegExp(`\\.(?:${UI_EXTENSIONS.join('|')})$`)
const JSX_FILE_RE = /\.(tsx|jsx)$/
const WEB_APP_RE = /^apps\/vinaya-[^/]+\//

// The packages every web app shares: the UI library and the CMS client with its
// theme renderer. Their added lines are scanned like a web app's.
// Git filters these paths before producing forced text patches. A rename to
// or from a different extension still appears as a deletion or addition.
const UI_PATHS = ['apps/vinaya-*', 'packages/ui', 'packages/cms'].flatMap((dir) =>
  UI_EXTENSIONS.map((ext) => `:(glob)${dir}/**/*.${ext}`)
)
const SHARED_PACKAGE_RE = /^packages\/(?:ui|cms)\//
const VARIANT_DIR_RE = /^packages\/ui\/src\/(?:components|styles)\//

// The component library, where Ariakit components are built from raw elements:
// the shared UI package. A web app's own chrome builds from the library.
const COMPONENT_LIBRARY_RES = [/^packages\/ui\//]

// Where `Card` and `Table` themselves are drawn. The library's screens beside it (Statistics, Findings, Mission
// Control) use them like any page. Tests may name the markup they look for.
const COMPONENTS_RE = /^packages\/ui\/src\/components\//
const TEST_RE = /\.test\.[jt]sx?$/

// Files allowed to hold colour literals and variable declarations, and files
// no rule applies to.
const EXEMPT_RES = [
  // The global stylesheet, whose `@theme` block maps the CMS theme's variables,
  // and a web app's own site stylesheet beside its chrome.
  /^packages\/ui\/src\/styles\/globals\.css$/,
  /^apps\/vinaya-[^/]+\/src\/ui\/styles\//,
  // The preview-theme helper, which writes the theme's variables at runtime.
  /^packages\/ui\/src\/lib\/preview-theme-utils\.[cm]?[jt]sx?$/,
  // Verbatim upstream pastes in the shared UI package, and vendored three.js
  // files, all of which root Biome ignores.
  /^packages\/ui\/(?:.*\/)?components\/table\/installed\.tsx$/,
  /^packages\/ui\/(?:.*\/)?libraries\/[^/]+\/installed\//,
  /^apps\/vinaya-[^/]+\/src\/app\/.*\/hero-canvas\/[^/]+\.js$/,
  /^apps\/vinaya-[^/]+\/src\/app\/.*\/canvas\/[^/]+\.js$/,
  /^apps\/vinaya-[^/]+\/src\/app\/.*\/fabric-wall\.js$/
]

function isUISource(file: string): boolean {
  return (WEB_APP_RE.test(file) || SHARED_PACKAGE_RE.test(file)) && UI_FILE_RE.test(file)
}

export function isScanned(file: string): boolean {
  return isUISource(file) && !EXEMPT_RES.some((re) => re.test(file))
}

function isCommentLine(trimmed: string): boolean {
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('{/*')
}

function collect(
  out: Finding[],
  file: string,
  line: number,
  text: string,
  re: RegExp,
  rule: string,
  ruleFile: string,
  recovery?: string
): void {
  re.lastIndex = 0
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    out.push({ file, line, snippet: m[0], rule, ruleFile, ...(recovery ? { recovery } : {}) })
  }
}

export function scanLine(file: string, line: number, text: string): Finding[] {
  const out: Finding[] = []
  if (!isScanned(file)) return out
  if (isCommentLine(text.trim())) return out

  const isCss = file.endsWith('.css')
  if (isCss) {
    collect(out, file, line, text, CSS_HEX_RE, 'colour literal in a stylesheet', THEME_RULES)
    collect(out, file, line, text, CSS_FUNC_RE, 'colour literal in a stylesheet', THEME_RULES)
    collect(out, file, line, text, VARIABLE_DECLARATION_RE, 'CSS variable declaration', THEME_RULES)
    return out
  }

  collect(out, file, line, text, PALETTE_RE, 'Tailwind palette colour class', THEME_RULES)
  collect(out, file, line, text, ARBITRARY_HEX_RE, 'arbitrary colour value', THEME_RULES)
  collect(out, file, line, text, ARBITRARY_FUNC_RE, 'arbitrary colour value', THEME_RULES)
  collect(out, file, line, text, ABSOLUTE_RE, 'absolute colour class', THEME_RULES)
  collect(out, file, line, text, STYLE_LITERAL_RE, 'colour literal in a style', THEME_RULES)
  collect(out, file, line, text, VARIABLE_DECLARATION_RE, 'CSS variable declaration', THEME_RULES)
  collect(out, file, line, text, SET_PROPERTY_RE, 'CSS variable declaration', THEME_RULES)

  IMPORT_SPECIFIER_RE.lastIndex = 0
  for (let m = IMPORT_SPECIFIER_RE.exec(text); m !== null; m = IMPORT_SPECIFIER_RE.exec(text)) {
    const specifier = m[1] ?? ''
    if (FORBIDDEN_ICON_PACKAGES.some((re) => re.test(specifier))) {
      out.push({ file, line, snippet: specifier, rule: 'icon package other than lucide-react', ruleFile: THEME_RULES })
    }
  }

  if (JSX_FILE_RE.test(file) && !COMPONENT_LIBRARY_RES.some((re) => re.test(file))) {
    collect(
      out,
      file,
      line,
      text,
      RAW_ELEMENT_RE,
      'raw interactive HTML element outside the component library',
      COMPONENT_RULES
    )
  }
  if (JSX_FILE_RE.test(file) && !COMPONENTS_RE.test(file) && !TEST_RE.test(file)) {
    collect(
      out,
      file,
      line,
      text,
      HAND_BUILT_CARD_RE,
      'card built by hand',
      COMPONENT_RULES,
      "Use `Card` from `@vinaya/ui` (`variant='link'` when the whole card opens something). It brings the border, the radius, the fill and the material a visitor picked; pass only layout classes."
    )
    collect(
      out,
      file,
      line,
      text,
      HAND_BUILT_TABLE_RE,
      'table built by hand',
      COMPONENT_RULES,
      'Use `Table` and its parts from `@vinaya/ui`, `TableDisclosureRow` for a row that opens, or `ComparisonTable`. For a layout that is not a table, use Tailwind `grid-cols-*` classes.'
    )
  }
  return out
}

function isBaselineScanned(file: string): boolean {
  return isUISource(file) && !VARIANT_DIR_RE.test(file)
}

function scanBaselineLine({ file, line, text }: AddedLine): Finding[] {
  let source = text.trimStart()
  while (source.startsWith('/*') || source.startsWith('{/*')) {
    const close = source.startsWith('{') ? /^\{\/\*.*?\*\/\s*\}/s : /^\/\*.*?\*\//s
    const comment = source.match(close)
    if (!comment) return []
    source = source.slice(comment[0].length).trimStart()
  }
  // A CSS universal selector starts with *, just like a doc-comment line.
  if (!file.endsWith('.css') && isCommentLine(source)) return []
  const out: Finding[] = []
  for (const [rule, { pattern, recovery }] of Object.entries(BASELINE_RULES)) {
    for (const match of source.matchAll(pattern)) {
      out.push({ file, line, snippet: match[0], rule, ruleFile: THEME_RULES, recovery })
    }
  }
  return out
}

type FileDiff = { file: string; renamedFrom?: string; added: AddedLine[]; removed: AddedLine[] }

// Git emits the NUL-delimited raw path records in patch order. Use these
// names directly, including paths Git quotes in the human-readable patch.
export function parseDiff(diff: string): FileDiff[] {
  if (!diff) return []
  const separator = diff.indexOf('\0\0')
  if (separator === -1) throw new Error('Git diff is missing the raw path records.')
  const records = diff.slice(0, separator).split('\0')
  const patches = `\n${diff.slice(separator + 2)}`.split('\ndiff --git ').slice(1)
  const files: FileDiff[] = []
  let patchIndex = 0
  for (let i = 0; i < records.length; ) {
    const status = records[i++]?.split(' ').at(-1)
    const previous = records[i++]
    const file = status?.startsWith('R') ? records[i++] : previous
    if (!file || !previous || !status) throw new Error('Git diff has an incomplete raw path record.')
    const entry: FileDiff = { file, added: [], removed: [] }
    if (file !== previous) entry.renamedFrom = previous
    // Git shows a file type change as a deletion followed by an addition.
    const patchCount = status === 'T' ? 2 : 1
    for (let n = 0; n < patchCount; n++) {
      const patch = patches[patchIndex++]
      if (patch === undefined) throw new Error('Git diff has a raw path record without a patch.')
      parseHunks(patch, entry)
    }
    files.push(entry)
  }
  if (patchIndex !== patches.length) throw new Error('Git diff has patches without raw path records.')
  return files
}

function parseHunks(patch: string, entry: FileDiff): void {
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const raw of patch.split('\n')) {
    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (raw.startsWith('+')) {
      entry.added.push({ file: entry.file, line: newLine++, text: raw.slice(1) })
    } else if (raw.startsWith('-')) {
      entry.removed.push({ file: entry.renamedFrom ?? entry.file, line: oldLine++, text: raw.slice(1) })
    } else if (raw.startsWith(' ')) {
      oldLine++
      newLine++
    }
  }
}

type Counts = Record<string, number>
export type Baseline = Record<string, Counts>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseBaseline(text: string): Baseline {
  const doc: unknown = JSON.parse(text)
  const baseline = isRecord(doc) ? doc.baseline : undefined
  if (
    !isRecord(baseline) ||
    !Object.entries(baseline).every(
      ([file, counts]) =>
        isBaselineScanned(file) &&
        file.split('/').every((part) => part !== '.' && part !== '..' && part !== '') &&
        isRecord(counts) &&
        Object.keys(counts).length > 0 &&
        Object.entries(counts).every(
          ([rule, count]) =>
            Object.hasOwn(BASELINE_RULES, rule) && typeof count === 'number' && Number.isSafeInteger(count) && count > 0
        )
    )
  ) {
    throw new Error(`${BASELINE_FILE} must contain a baseline object with positive counts by file and rule.`)
  }
  return baseline as Baseline
}

function currentLines(root: string, file: string): AddedLine[] {
  const path = join(root, file)
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return []
  const text = readFileSync(path, 'utf8')
  return text.split('\n').map((text, index) => ({ file, line: index + 1, text }))
}

function countViolations(findings: Finding[]): Counts {
  const counts: Counts = {}
  for (const { rule } of findings) counts[rule] = (counts[rule] ?? 0) + 1
  return counts
}

export function buildBaseline(root: string): Baseline {
  const paths = git(['ls-files', '-z', '--', ...UI_PATHS], root)
  if (paths === null) throw new Error('Git could not enumerate tracked UI files.')
  const files = paths.split('\0').filter(Boolean)
  const baseline: Baseline = {}
  for (const file of files.sort()) {
    if (!isBaselineScanned(file)) continue
    const counts = countViolations(currentLines(root, file).flatMap(scanBaselineLine))
    const rules = Object.keys(counts).sort()
    if (rules.length) baseline[file] = Object.fromEntries(rules.map((rule) => [rule, counts[rule]]))
  }
  return baseline
}

function unmatchedViolations(added: AddedLine[], removed: AddedLine[]): Finding[] {
  const removedCounts = new Map<string, number>()
  const key = (rule: string, text: string) => JSON.stringify([rule, text])
  for (const line of removed) {
    for (const { rule } of scanBaselineLine(line)) {
      const id = key(rule, line.text)
      removedCounts.set(id, (removedCounts.get(id) ?? 0) + 1)
    }
  }
  return added.flatMap((line) =>
    scanBaselineLine(line).filter(({ rule }) => {
      const id = key(rule, line.text)
      const count = removedCounts.get(id) ?? 0
      if (!count) return true
      removedCounts.set(id, count - 1)
      return false
    })
  )
}

function emitFinding(f: Finding): void {
  emitCheckError({
    schema: 1,
    check: CHECK_NAME,
    severity: 'error',
    message: `${f.rule}: \`${f.snippet}\``,
    agent_recovery_prompt:
      f.recovery ??
      `Rewrite this added line to follow ${f.ruleFile} (${f.rule}), then re-run this check. Only lines the branch adds are scanned, so existing code is not at fault.`,
    file: f.file,
    line: f.line
  })
}

function baselineAtMergeBase(root: string, base: string): Baseline | null {
  const entry = git(['ls-tree', '-z', base, '--', BASELINE_FILE], root)
  if (entry === '') return null
  if (!entry?.startsWith('100644 blob ') && !entry?.startsWith('100755 blob ')) {
    throw new Error(`Git could not resolve ${BASELINE_FILE} at the merge base.`)
  }
  const text = git(['show', `${base}:${BASELINE_FILE}`], root)
  if (text === null) throw new Error(`Git could not read ${BASELINE_FILE} at the merge base.`)
  return parseBaseline(text)
}

function checkBaseline(root: string, base: string, files: FileDiff[]): boolean {
  const baselinePath = join(root, BASELINE_FILE)
  if (!lstatSync(baselinePath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`${BASELINE_FILE} must be a regular file.`)
  }
  const baseline = parseBaseline(readFileSync(baselinePath, 'utf8'))
  const previous = baselineAtMergeBase(root, base)
  const changed = new Map<string, Counts>()
  let failed = false
  for (const { file, renamedFrom, added, removed } of files) {
    if (renamedFrom && isBaselineScanned(renamedFrom)) changed.set(renamedFrom, {})
    if (!isBaselineScanned(file)) continue
    const findings = currentLines(root, file).flatMap(scanBaselineLine)
    changed.set(file, countViolations(findings))
    // Debt is tied to a repository path. Preserve Git's rename-aware diff
    // for the original rules and treat debt at the destination as new.
    const unmatched = renamedFrom ? findings : unmatchedViolations(added, removed)
    for (const finding of unmatched) emitFinding(finding)
    failed ||= unmatched.length > 0
  }
  if (previous === null) {
    // On introduction, verify the baseline against the full tracked tree.
    // The added-line check above still applies to source edits in this branch.
    for (const [file, counts] of Object.entries(buildBaseline(root))) changed.set(file, counts)
    for (const file of Object.keys(baseline)) if (!changed.has(file)) changed.set(file, {})
  } else {
    for (const file of new Set([...Object.keys(previous), ...Object.keys(baseline)])) {
      for (const [rule, { recovery }] of Object.entries(BASELINE_RULES)) {
        const before = previous[file]?.[rule] ?? 0
        const after = baseline[file]?.[rule] ?? 0
        if (before === after) continue
        if (!changed.has(file)) changed.set(file, countViolations(currentLines(root, file).flatMap(scanBaselineLine)))
        if (after <= before) continue
        emitCheckError({
          schema: 1,
          check: CHECK_NAME,
          severity: 'error',
          file,
          message: `${rule}: the baseline count increased from ${before} to ${after}.`,
          agent_recovery_prompt: `${recovery} Restore the previous count or lower it with a cleanup.`
        })
        failed = true
      }
    }
  }

  for (const [file, counts] of changed) {
    for (const [rule, { recovery }] of Object.entries(BASELINE_RULES)) {
      const actual = counts[rule] ?? 0
      const expected = baseline[file]?.[rule] ?? 0
      if (actual === expected) continue
      emitCheckError({
        schema: 1,
        check: CHECK_NAME,
        severity: 'error',
        file,
        message: `${rule}: ${actual} occurrences in the file, ${expected} in the baseline.`,
        agent_recovery_prompt:
          actual > expected
            ? `${recovery} Remove the excess occurrences and re-run the check.`
            : `${recovery} Keep the cleanup and lower the count with bun scripts/vinaya-checks/ui-rules-baseline.ts.`
      })
      failed = true
    }
  }
  return !failed
}

function git(args: string[], cwd?: string): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    return null
  }
}

function resolveMergeBase(root: string): string | null {
  const explicit = process.env.BASE_SHA?.trim()
  for (const ref of [explicit, 'origin/main', 'main']) {
    if (!ref) continue
    const base = git(['merge-base', 'HEAD', ref], root)?.trim()
    if (base) return base
  }
  return null
}

function main(): void {
  try {
    const root = git(['rev-parse', '--show-toplevel'])?.trim()
    if (!root) throw new Error('Git could not resolve the repository root.')
    const base = resolveMergeBase(root)
    if (base === null) throw new Error('Could not resolve the merge base from BASE_SHA, origin/main or main.')
    const diff = git(
      [
        'diff',
        '--raw',
        '-z',
        '--patch',
        '--unified=0',
        '--text',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--find-renames',
        base,
        '--',
        ...UI_PATHS
      ],
      root
    )
    if (diff === null) throw new Error(`Git diff against ${base} failed.`)
    const files = parseDiff(diff)
    const findings = files.flatMap(({ added }) => added.flatMap(({ file, line, text }) => scanLine(file, line, text)))
    for (const finding of findings) emitFinding(finding)
    const baselinePassed = checkBaseline(root, base, files)
    process.exitCode = baselinePassed && findings.length === 0 ? 0 : 1
  } catch (error) {
    emitCheckError({
      schema: 1,
      check: CHECK_NAME,
      severity: 'error',
      message: (error as Error).message,
      agent_recovery_prompt: `Check the Git base and working tree, restore a valid ${BASELINE_FILE}, then re-run this check.`
    })
    process.exitCode = 1
  }
}

if (import.meta.main) main()
