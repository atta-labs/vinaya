#!/usr/bin/env bun

/**
 * Core check: reader-resolvable-prose. Thin adapter over
 * `@attalabs/process-vinaya`'s `checkReaderResolvableProse` — the two mechanizable
 * classes (unresolvable references, undefined coined vocabulary) from
 * a three-class analysis of unresolvable prose. Class 3 (register/slop) stays with the
 * review role; it is not deterministic and is not attempted here.
 *
 * De-hardcoded: the doctrine root, reader-facing page
 * globs, and legacy-slug corpus location all come from
 * `vinaya.config.json`'s `proseGates` key, read by catalogue name — the
 * cwd-walking resolver every other repo-local, non-trust config value uses.
 * Absent config falls back to this repo's own historical shape
 * (`doctrineRoot: 'harness/processes/vinaya-strict'`, dormant reader-facing sweep — no public web
 * app in this repo — `legacySlugDir` derived from `doctrineRoot`), so an install
 * with no `proseGates` set behaves exactly as it did before this key
 * existed.
 *
 * **No `REPO_ROOT`/`process.chdir()` — a real behavior fix, not cosmetic.**
 * The predecessor of this bin computed its own package's file-system
 * location and `chdir`'d there, which only ever happened to be this
 * monorepo's own root because the check had never run anywhere else. Once
 * bundled and installed into an adopter's `node_modules`, that walk lands
 * inside the installed package, not the adopter's repo — every other
 * registered check (`check-doc-coverage.ts` et al.) instead reads paths
 * relative to `process.cwd()`, which the runner leaves as the caller's own
 * repo root. This bin now does the same.
 *
 * Reads `<doctrineRoot>/glossary.md` for the term list and
 * `<legacySlugDir>` for the legacy-slug list — the only I/O in this check,
 * per the process package's zero-I/O pure-rule charter (the rule itself takes file
 * paths + contents + term/slug lists and returns findings).
 *
 * **Report-only, except one blocking class.** The `ships` and
 * `reader-facing` classes stay the original rollout precedent
 * (`harness/processes/vinaya-strict/doctrine/enforcement.md`'s G1/G2 report-only period): findings print as
 * `warning` severity and never fail the exit code — a blocking check on day
 * one would fail every open PR that already carries some of this backlog,
 * and the report-only period is what lets that backlog surface and get
 * cleaned up before the gate turns strict. The `product` class — a
 * tranche-slug citation under `proseGates.productPaths` (default `PRODUCT_SLUG_SCOPE`: CLI source, the CLI and
 * sources READMEs, the workflows, `.vinaya`) — is the one exception: its
 * finding is `blocking: true`, prints as `severity: 'error'`, and this run
 * exits `1` if any reportable finding is blocking. It runs at the pre-push
 * hook (`check --all --local`) over the diff and refuses the push, and again
 * in CI, blocking, over the same diff. Orthogonal exception: a
 * genuinely unresolvable doctrine root is not a backlog finding — `main()`
 * exits non-`0`/non-`1` for that case, so it reads as a distinct
 * `status: 'error'`, never a clean pass.
 *
 * scope: full — the SWEEP is the whole doctrine tree and the whole
 * reader-facing surface (when configured), never the PR's own diff; the
 * evaluator has to read every doctrine file to resolve a cross-file
 * reference correctly. But which findings get REPORTED is now diff-scoped
 * (`resolveChangedFiles`, lib/diff-evidence.ts) — full sweep, without that,
 * meant every PR reprinted this package's entire shipped-doctrine backlog
 * regardless of what it touched (found live on a real PR
 * that changed one `the process package` test file and nothing under
 * `harness/processes/vinaya-strict/`). A real new coined-term/unresolvable-reference finding in a
 * file the PR actually changed still surfaces.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  checkReaderResolvableProse,
  checkSourceComments,
  DEFAULT_SPEC_PATHS,
  isExceptedProductFile,
  matchesExceptionPath,
  normalizeSpecPath,
  parseGlossaryTerms,
  PRODUCT_SLUG_SCOPE,
  type ProductException,
  type ProseFinding,
  type ProseSourceFile,
  specGrandfatherPaths
} from '../../tools/reader-resolvable-prose'
import { DECISION_RECORD_CITATION_ID, resolveProseRules, rulesOfGroup } from '../../tools/prose-rules'
import { hasDoctrineEntry, resolveDoctrineRoot } from '../../tools/doctrine/resolve-doctrine'
import { DOCTRINE_MAP, DOCTRINE_TREE } from '../../tools/doctrine/doctrine-map'
import type { VinayaConfig } from '../../integration/config/compose'
import { checkedCheckoutSettings } from '../../integration/config/read-settings'
import { CHECK_SCHEMA_VERSION, emitCheckError } from '@harness/kernel/gates/checks/contract'
import { findingsInThisDiff, repoRoot } from '@harness/kernel/connectors/git/diff-evidence'

const CHECK_NAME = 'reader-resolvable-prose'

/**
 * Loaded with its validation surfaced, never swallowed: a malformed
 * `proseGates.rules` entry refuses the run (`main()` below) instead of
 * silently meaning "the defaults, no custom rule".
 */
const CONFIG = checkedCheckoutSettings()
type ProseGates = NonNullable<VinayaConfig['proseGates']>

/** The setting `proseGates.<key>`; `undefined` when the configuration did not load. */
function proseSetting<T>(key: string): T | undefined {
  return CONFIG.ok ? (CONFIG.settings.get(`proseGates.${key}`) as T | undefined) : undefined
}

/**
 * `<doctrineRoot>/**` when `proseGates.doctrineRoot` is unset.
 *
 * `resolveDoctrineRoot()`'s own default resolves relative to wherever ITS
 * OWN calling module physically sits on disk (`packageRoot(import.meta.url)`,
 * evaluated in `doctrine.ts`'s scope) — the right anchor for `vinaya doctrine`
 * (a command resolving its OWN package's bundled copy), but the wrong one
 * here: this check sweeps the repo actually UNDER CHECK, and whether that
 * repo's checkout happens to sit under an ancestor directory literally named
 * `node_modules` (a nested/linked checkout, a worktree under a differently-
 * shaped path) flips `resolveDoctrineRoot`'s internal fallback-candidate gate
 * with no relation to whether this repo's own `harness/processes/vinaya-strict/` exists
 * (reproduced live: the same commit, checked out one directory deeper
 * under a `node_modules`-named ancestor, silently swept zero files instead
 * of its real backlog).
 *
 * So the first-choice anchor here is `repoRoot()` (`git rev-parse
 * --show-toplevel`) — deterministic regardless of checkout shape, and
 * already the anchor `resolveChangedFiles()` below uses for the same reason.
 * Only when THAT doesn't resolve to a real doctrine root (a `vinaya init`
 * adopter with no repo-local `harness/processes/vinaya-strict/` of their own — settled
 * by experiment) does this fall back to `resolveDoctrineRoot()`'s package-
 * relative "my own shipped copy" resolution, which is genuinely the right
 * target for that case: the doctrine prose this check sweeps is the same
 * shipped text for every install. `null` when NEITHER resolves — a
 * genuinely unresolvable root, reported by `main()` as its own distinct
 * outcome, never silently as a clean zero-finding pass (the bare `'harness/processes/vinaya-strict'`
 * literal this constant previously fell back to was itself the bug: a
 * cwd-relative guess that only ever worked by coincidence).
 */
function resolveCheckDoctrineRoot(): string | null {
  const doctrineRoot = proseSetting<string>('doctrineRoot')
  if (doctrineRoot !== undefined) return doctrineRoot
  const root = repoRoot()
  if (root !== null) {
    const candidate = join(root, DOCTRINE_TREE)
    if (hasDoctrineEntry(candidate)) return candidate
  }
  return resolveDoctrineRoot()
}

const DOCTRINE_ROOT = resolveCheckDoctrineRoot()

/**
 * BOTH must be configured for the reader-facing sweep to run at all — same
 * "explicit no-op, not a silent gap" discipline the predecessor bin used for
 * `READER_FACING_ROOT: null`. This repo itself sets neither (no public site
 * here to sweep), so `check --all` in this repo stays dormant on this half
 * exactly as before.
 */
const READER_FACING_PREFIX = proseSetting<string>('readerFacingPrefix') ?? null
const READER_FACING_SUFFIX = proseSetting<string>('readerFacingSuffix') ?? null
const READER_FACING_ACTIVE = READER_FACING_PREFIX !== null && READER_FACING_SUFFIX !== null

/**
 * `<doctrineRoot>/tranches/completed` when unset — mirrors the doctrine
 * root's own default. `null` only when `DOCTRINE_ROOT` itself is (the
 * genuinely-unresolvable case), in which case `main()` reports that distinct
 * outcome and returns before this would ever be read.
 */
const LEGACY_SLUG_DIR =
  proseSetting<string>('legacySlugDir') ?? (DOCTRINE_ROOT === null ? null : `${DOCTRINE_ROOT}/tranches/completed`)

/** `undefined` globs — the default — leaves the class dormant, same discipline as `READER_FACING_ACTIVE` above. */
const SOURCE_COMMENTS_GLOBS = proseSetting<string[]>('sourceComments.globs') ?? []
const SOURCE_COMMENTS_ALLOWLIST = proseSetting<string[]>('sourceComments.allowlist') ?? []
const SOURCE_COMMENTS_SEVERITY: 'warning' | 'error' =
  proseSetting<'warning' | 'error'>('sourceComments.severity') ?? 'warning'

/** Exact repo-relative spec paths skipped entirely by the spec class (below) — a default path as readily as a per-product one — same "declared, not silent" discipline every other exemption list in this file already uses. */
const SPEC_GRANDFATHER = proseSetting<ProseGates['specGrandfather']>('specGrandfather') ?? []

/** The product class's file set: `proseGates.productPaths`, or `PRODUCT_SLUG_SCOPE` when unset. */
const PRODUCT_PATHS: readonly string[] = proseSetting<string[]>('productPaths') ?? PRODUCT_SLUG_SCOPE

/** What the product class alone leaves unread or accepts. */
const PRODUCT_EXCEPTIONS = proseSetting<ProductException[]>('productExceptions') ?? []

/**
 * `decisionRecords.path`, when set: the repository's decision-record folder.
 * It joins the spec class below, and switches on the decision-record
 * citation rule, which reads every scope but the folder itself.
 */
const DECISION_RECORDS_PATH = CONFIG.ok
  ? (CONFIG.settings.get('decisionRecords.path') as string | undefined)
  : undefined
const DECISION_RECORDS_PATHS: readonly string[] = DECISION_RECORDS_PATH === undefined ? [] : [DECISION_RECORDS_PATH]

/**
 * The spec class's whole file set beyond `apps/<app>/specs/**`: the
 * defaults every repository gets (`DEFAULT_SPEC_PATHS` — a root spec, a root
 * context document, the decision records under `docs/adr/`) plus whatever
 * `proseGates.specPaths` adds, plus the `decisionRecords.path` folder. Each
 * entry appears once, so a decision-record folder that is also the default
 * `docs/adr` is read once. Configured entries ADD to the defaults rather
 * than replacing them, so a repository naming one extra document does not
 * silently stop reading its own root spec; an entry naming a path that does
 * not exist contributes nothing, the same dormancy `collect` already applies
 * to a missing directory. Entries are normalized to one spelling here, so a
 * hand-written `docs/adr/` or `./docs/adr` names the same folder the collector
 * walks and the classifier matches — unnormalized the two disagreed, and such
 * an entry was swept but never classified, checking nothing at all.
 */
const SPEC_PATHS = [
  ...new Set(
    [...DEFAULT_SPEC_PATHS, ...(proseSetting<string[]>('specPaths') ?? []), ...DECISION_RECORDS_PATHS].map(
      normalizeSpecPath
    )
  )
]

/**
 * `path`'s location relative to `root`, in the normalized spelling the
 * spec-class predicate compares against — or `null` when it resolves outside
 * `root` at all.
 *
 * This class reads the repository under check and nothing else. A configured
 * entry is hand-written text, so one reaching upward (`../notes.md`, an
 * absolute path) would otherwise have been stat-ed, read and quoted in a
 * finding — this repository's files are the only ones any of that is true of.
 * A folder entry outside the root was worse than a leaked read: the old
 * relative path came from slicing the root's own length off an unrelated
 * absolute path, which yields a truncated name whose read either throws
 * uncaught out of the check or, if that name happens to exist, reports a
 * DIFFERENT file's text under it. Resolving first and refusing what lands
 * outside closes both, and every caller below takes its relative paths from
 * here rather than slicing.
 */
function containedRelativePath(root: string, path: string): string | null {
  const abs = resolve(root, path)
  const lexical = relative(resolve(root), abs)
  if (escapesRoot(lexical)) return null
  // A path that stays inside the root when read as text can still leave it
  // when read as a directory entry — a symlink pointing away reaches the same
  // outside file, so an entry that EXISTS is judged again on where it really
  // lands. Only an existing one: a missing path resolves to itself, which
  // under a symlinked checkout would then read as an escape, and a missing
  // path contributes nothing regardless.
  if (existsSync(abs) && escapesRoot(relative(realPathOrSelf(resolve(root)), realPathOrSelf(abs)))) return null
  return normalizeSpecPath(lexical)
}

/** A relative path that leaves its base: empty (the base itself), upward, or absolute. */
function escapesRoot(rel: string): boolean {
  return rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel)
}

/** `realpathSync`, degrading to the path itself when it cannot be resolved — the caller only consults it for a path it has already seen exist. */
function realPathOrSelf(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** Recursively collects repo-relative paths under `dir`. Missing/unreadable `dir` degrades to `[]`, never throws — the same dormancy discipline `legacySlugs()` below documents. */
function collect(dir: string, out: string[] = []): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    const full = join(dir, name)
    let isDir: boolean
    try {
      isDir = statSync(full).isDirectory()
    } catch {
      continue
    }
    if (isDir) {
      if (name === 'node_modules' || name === '.next' || name === '.turbo') continue
      collect(full, out)
    } else {
      out.push(full)
    }
  }
  return out
}

function readAll(paths: string[]): ProseSourceFile[] {
  return paths.map((p) => ({ path: p, content: readFileSync(p, 'utf8') }))
}

const PRODUCT_SCOPE_EXTENSIONS = new Set(['.ts', '.tsx', '.yml', '.md'])

/**
 * Every file under (or equal to) each `PRODUCT_PATHS` prefix, filtered
 * to `.ts`/`.tsx`/`.yml`/`.md`, using the same directory skips `collect`
 * already applies. Returned repo-relative to `root` — `classifyProseFile`'s
 * `product` match is a literal-prefix compare against `PRODUCT_PATHS`'s
 * own repo-relative strings, so these paths must stay in that coordinate
 * system even where `shipsPaths` above may be absolute (`DOCTRINE_ROOT`
 * resolves via `repoRoot()` on this repo).
 */
function collectProductScopeFiles(root: string): string[] {
  return PRODUCT_PATHS.flatMap((prefix) => filesAt(root, prefix, PRODUCT_SCOPE_EXTENSIONS))
}

/** The files with one of `extensions` that one configured entry names: the file itself, or everything under the folder. */
function filesAt(root: string, prefix: string, extensions: ReadonlySet<string>): string[] {
  let isDir: boolean
  try {
    isDir = statSync(join(root, prefix)).isDirectory()
  } catch {
    return []
  }
  if (!isDir) return extensions.has(extname(prefix)) ? [prefix] : []
  return collect(join(root, prefix))
    .map((f) => f.slice(root.length + 1))
    .filter((rel) => extensions.has(extname(rel)))
}

function readProductFiles(root: string, relPaths: string[]): ProseSourceFile[] {
  return relPaths.map((rel) => ({ path: rel, content: readFileSync(join(root, rel), 'utf8') }))
}

/** The markdown files one contained spec entry names: the file itself, or everything under the folder. */
function specFilesAt(root: string, rel: string): string[] {
  const abs = join(root, rel)
  let isDir: boolean
  try {
    isDir = statSync(abs).isDirectory()
  } catch {
    return []
  }
  if (!isDir) return rel.endsWith('.md') ? [rel] : []
  const out: string[] = []
  for (const f of collect(abs)) {
    const child = containedRelativePath(root, f)
    if (child?.endsWith('.md')) out.push(child)
  }
  return out
}

/**
 * The spec class's file set: every `apps/<app>/specs/**\/*.md` file, across
 * EVERY app directory (never hardcoded to `apps/cli`, since the same
 * exemption gap applies wherever a future app grows its own `specs/`), PLUS
 * every `.md` file at — or under — each `specPaths` entry (the defaults every
 * repository gets, plus whatever `proseGates.specPaths` adds). Returned
 * repo-relative to `root` — the same coordinate system the spec-class
 * predicate (`@attalabs/process-vinaya`) compares against, and de-duplicated, since
 * a configured entry may name a path the `apps/` walk already found.
 *
 * A repo with no `apps/` directory at all (an adopter whose product tree
 * lives elsewhere) contributes nothing from that half — and is exactly the
 * shape the defaults exist for: its root spec is the only spec it has. A
 * missing default or configured path degrades to `[]`, never a thrown error —
 * the same dormancy discipline `collect` itself already uses for a missing
 * directory.
 */
function collectSpecFiles(root: string, specPaths: readonly string[]): string[] {
  const out: string[] = []
  for (const entry of specPaths) {
    const rel = containedRelativePath(root, entry)
    if (rel === null) {
      // stdout, not stderr — same reasoning as the summary line in `main()`.
      console.log(
        `${CHECK_NAME}: ignoring spec path "${entry}" — it resolves outside the repository under check, and this class only ever reads this repository's own files.`
      )
      continue
    }
    out.push(...specFilesAt(root, rel))
  }
  const appsDir = join(root, 'apps')
  let appNames: string[]
  try {
    appNames = readdirSync(appsDir).filter((name) => {
      try {
        return statSync(join(appsDir, name)).isDirectory()
      } catch {
        return false
      }
    })
  } catch {
    return [...new Set(out)]
  }
  for (const app of appNames) {
    const specsDir = join(appsDir, app, 'specs')
    let isDir: boolean
    try {
      isDir = statSync(specsDir).isDirectory()
    } catch {
      continue
    }
    if (!isDir) continue
    for (const f of collect(specsDir)) {
      const rel = f.slice(root.length + 1)
      if (rel.endsWith('.md')) out.push(rel)
    }
  }
  return [...new Set(out)]
}

/**
 * The source-comment class's file set — entirely config-driven, with no
 * default set the way the product class has. Each `proseGates.sourceComments.globs`
 * entry is a repo-relative directory (or file) root, swept recursively for
 * `.ts` files the same way `collectProductScopeFiles` sweeps its own
 * list — "globs" names the config field,
 * not a shell glob syntax this function implements.
 */
function collectSourceCommentFiles(root: string, globs: readonly string[]): string[] {
  return globs.flatMap((prefix) => filesAt(root, prefix, SOURCE_COMMENT_EXTENSIONS))
}

const SOURCE_COMMENT_EXTENSIONS = new Set(['.ts'])

/**
 * Every entry a project wrote that matches nothing, as the key and the entry.
 * The built-in default paths are never reported: they match nothing in most
 * repositories. An exception is judged against the files the product paths
 * hold, and a text against what the product rules cite in them. A spec entry
 * outside the repository is left to the message `collectSpecFiles` gives it.
 */
function deadEntries(
  root: string,
  productRelPaths: readonly string[],
  sourceCommentRelPaths: readonly string[],
  citedInProduct: ReadonlySet<string>
): { key: string; entry: string }[] {
  const dead: { key: string; entry: string }[] = []
  const judge = (key: string, entries: readonly string[], matches: (entry: string) => boolean): void => {
    for (const entry of new Set(entries)) if (!matches(entry)) dead.push({ key: `proseGates.${key}`, entry })
  }
  judge('productPaths', proseSetting<string[]>('productPaths') ?? [], (entry) =>
    Boolean(filesAt(root, entry, PRODUCT_SCOPE_EXTENSIONS).length)
  )
  judge(
    'productExceptions',
    PRODUCT_EXCEPTIONS.flatMap((exception) => exception.path ?? []),
    (entry) => productRelPaths.some((path) => matchesExceptionPath(path, entry))
  )
  judge(
    'productExceptions',
    PRODUCT_EXCEPTIONS.flatMap((exception) => exception.text ?? []),
    (entry) => citedInProduct.has(entry)
  )
  judge('sourceComments.globs', SOURCE_COMMENTS_GLOBS, (entry) =>
    Boolean(filesAt(root, entry, SOURCE_COMMENT_EXTENSIONS).length)
  )
  judge('sourceComments.allowlist', SOURCE_COMMENTS_ALLOWLIST, (entry) => sourceCommentRelPaths.includes(entry))
  judge('specPaths', proseSetting<string[]>('specPaths') ?? [], (entry) => {
    const rel = containedRelativePath(root, normalizeSpecPath(entry))
    return rel === null || specFilesAt(root, rel).length > 0
  })
  return dead
}

/**
 * Legacy-slug list, derived from `<legacySlugDir>`'s `*.md` filenames.
 * Distinguishes "directory absent, class dormant" from "directory present,
 * empty" so the dormancy is visible in the check's own output rather than
 * indistinguishable from a real, exercised pass.
 *
 * `existsSync` is the common-case short-circuit; `readdirSync` is still
 * wrapped so an unexpected read failure (permissions, a TOCTOU race between
 * the two calls) degrades to dormant with a warning rather than throwing
 * uncaught out of `main()` — a read failure here is not a backlog finding
 * and not the genuinely-unresolvable-root case either, so it must not turn
 * into an uncaught exception that would exit non-`0` for the wrong reason.
 */
function legacySlugs(legacySlugDir: string): { slugs: string[]; dormant: boolean } {
  if (!existsSync(legacySlugDir)) return { slugs: [], dormant: true }
  try {
    const slugs = readdirSync(legacySlugDir)
      .filter((f) => f.endsWith('.md') && !f.endsWith('.tokens.md'))
      .map((f) => f.slice(0, -3))
      .filter((slug) => !/-v[0-9]+$/.test(slug))
    return { slugs, dormant: false }
  } catch (err) {
    // stdout, not stderr — same reasoning as the summary line in `main()`.
    console.log(
      `${CHECK_NAME}: could not read ${legacySlugDir} (${err instanceof Error ? err.message : String(err)}) — legacy-slug class treated as dormant.`
    )
    return { slugs: [], dormant: true }
  }
}

/** The recovery prompt for a custom rule's finding — the rule is the repository's own, so it names where the rule lives. */
const CUSTOM_RULE_RECOVERY =
  "This text matches one of this repository's own writing rules (proseGates.rules.custom in vinaya.config.json); " +
  'the finding names the rule and what it means. Rewrite the text so it no longer matches, or, where the rule ' +
  "should not read this file, add the path to that rule's exempt list."

const DECISION_RECORD_RECOVERY =
  'This text cites a decision record by its number (decision-record-citation, on while decisionRecords.path is ' +
  'set in vinaya.config.json). A number tells a reader nothing without the folder in front of them: state the ' +
  'decision itself in this sentence instead. Only a record inside the decision-record folder may name another ' +
  'record, such as the one it supersedes.'

function main(): void {
  if (!CONFIG.ok) {
    console.log(`${CHECK_NAME}: configuration refused — sweep did not run.`)
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: 'error',
      message: `${CONFIG.path}: ${CONFIG.error}`,
      agent_recovery_prompt:
        'Fix the vinaya.config.json keys named above; every refused key is named with the reason. This check does ' +
        'not fall back to its defaults while the configuration is malformed.'
    })
    process.exit(2)
  }

  // Genuinely unresolvable — no `harness/processes/vinaya-strict` found relative to the repo under
  // check (`repoRoot()/harness/processes/vinaya-strict`), and no bundled copy found relative to this
  // package's own install either. Report this as its OWN distinct outcome:
  // `severity: 'error'` (never `'warning'`, which the reportable-findings
  // loop below uses) and a non-{0,1} exit code, so the runner's own generic
  // exit-code mapping (`runner.ts`: 0 → pass, 1 → fail, else → error) marks
  // this run `status: 'error'` — never `'pass'` with zero findings, which
  // would be structurally indistinguishable from "swept the real tree and
  // found nothing" (the exact failure this class exists to close). This is
  // orthogonal to the check's own report-only exit-0 policy
  // for the PROSE-FINDINGS class below, which is unchanged.
  if (DOCTRINE_ROOT === null) {
    console.log(`${CHECK_NAME}: doctrine root unresolvable — sweep did not run.`)
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: 'error',
      message:
        'doctrine root unresolvable: no doctrine map source paths found under harness/processes/vinaya-strict at the repo root under check, and no bundled vinaya-strict/ copy found ' +
        "relative to this package's own install.",
      agent_recovery_prompt:
        'Set proseGates.doctrineRoot in vinaya.config.json to the doctrine tree this repo actually uses, or ' +
        "confirm the doctrine map's source paths exist under harness/processes/vinaya-strict/ at the repo root (or that this package's own bundled vinaya-strict/ is present)."
    })
    process.exit(2)
  }

  const shipsPrefix = `${DOCTRINE_ROOT}/`
  const shipsPaths =
    proseSetting<string>('doctrineRoot') !== undefined
      ? collect(DOCTRINE_ROOT).filter((p) => p.endsWith('.md'))
      : DOCTRINE_MAP.map((entry) => join(DOCTRINE_ROOT, entry.source)).filter((p) => existsSync(p))
  const readerFacingPaths =
    READER_FACING_ACTIVE && READER_FACING_SUFFIX !== null
      ? collect(READER_FACING_PREFIX as string).filter((p) => p.endsWith(READER_FACING_SUFFIX))
      : []

  const productRoot = repoRoot() ?? process.cwd()
  const rules = resolveProseRules(proseSetting<ProseGates['rules']>('rules'), {
    sourceCommentSeverity: SOURCE_COMMENTS_SEVERITY,
    repoRoot: productRoot,
    decisionRecordsPath: DECISION_RECORDS_PATH
  })
  const customIds = new Set(
    rulesOfGroup(rules, 'reader-resolvable')
      .filter((rule) => rule.custom)
      .map((rule) => rule.id)
  )
  const isCustom = (finding: ProseFinding): boolean => customIds.has(finding.rule)
  const productRelPaths = collectProductScopeFiles(productRoot)
  const productFiles = readProductFiles(productRoot, productRelPaths)

  const sourceCommentRelPaths = collectSourceCommentFiles(productRoot, SOURCE_COMMENTS_GLOBS)
  const sourceCommentFiles = readProductFiles(productRoot, sourceCommentRelPaths)

  const specRelPaths = collectSpecFiles(productRoot, SPEC_PATHS)
  const specFiles = readProductFiles(productRoot, specRelPaths)

  const files = [...readAll([...shipsPaths, ...readerFacingPaths]), ...productFiles, ...specFiles]
  const glossaryPath = join(DOCTRINE_ROOT, 'glossary.md')
  const glossaryTerms = existsSync(glossaryPath) ? parseGlossaryTerms(readFileSync(glossaryPath, 'utf8')) : []
  const legacySlugDir = LEGACY_SLUG_DIR ?? `${DOCTRINE_ROOT}/tranches/completed`
  const { slugs, dormant: legacySlugsDormant } = legacySlugs(legacySlugDir)

  const readerFacingPrefix =
    READER_FACING_ACTIVE && READER_FACING_PREFIX !== null ? `${READER_FACING_PREFIX}/` : '/no-reader-facing-surface'
  const readerFacingSuffix = READER_FACING_ACTIVE && READER_FACING_SUFFIX !== null ? READER_FACING_SUFFIX : '/page.tsx'

  const citedInProduct = new Set<string>()
  const findings = checkReaderResolvableProse(
    files,
    glossaryTerms,
    readerFacingPrefix,
    readerFacingSuffix,
    slugs,
    shipsPrefix,
    SPEC_GRANDFATHER,
    SPEC_PATHS,
    {
      rules,
      productPaths: PRODUCT_PATHS,
      productExceptions: PRODUCT_EXCEPTIONS,
      onProductCitation: (cited) => citedInProduct.add(cited)
    }
  )

  // `resolveChangedFiles()` returns absolute paths, resolved against the
  // real repo root (`git rev-parse --show-toplevel`), never an assumed
  // `process.cwd()` (a MAJOR review finding: a check bin invoked from
  // any other cwd silently matched nothing under the old cwd-relative
  // comparison). `finding.file` is usually already absolute — it comes from
  // `collect(DOCTRINE_ROOT)`, walked from an absolute `repoRoot()`- or
  // `resolveDoctrineRoot()`-derived path — but `DOCTRINE_ROOT` can also be a
  // relative `proseGates.doctrineRoot` config value. Anchor
  // to the SAME real repo root `resolveChangedFiles()` used, not a second,
  // independent `process.cwd()` assumption (a MINOR review finding:
  // the two absolute-path shapes were each internally consistent but could
  // still diverge from each other outside the common invocation shape) —
  // falling back to `process.cwd()` only if this process is somehow outside
  // any git worktree at all, which `resolveChangedFiles()` itself already
  // degrades to `null` for.
  //
  // `null` (no diff boundary could be established at all — a bare/single-
  // commit repo with no `origin` remote, or a shallow clone/orphan history
  // with no merge base, a BLOCKER review finding) reports every
  // finding unfiltered, same as before diff-scoping existed — indeterminate
  // must never collapse into "confirmed clean." Only an ACTUAL
  // resolved-but-empty diff suppresses findings.
  // Line-scoped, not merely file-scoped: a finding prints only when
  // its own line falls inside a changed hunk of a file this diff touched.
  // `findingsInThisDiff` owns both halves — one hunk parser for the whole
  // repo, and the same "indeterminate reports everything" rule
  // `resolveChangedFiles` already established. Full-sweep mode (no diff
  // boundary resolvable at all) is unchanged.
  const reportable = findingsInThisDiff(findings)

  // The array form exempts a whole file, so it can never notice that file
  // gaining a citation; one warning per entry names the form that can.
  if (Array.isArray(SPEC_GRANDFATHER)) {
    for (const path of SPEC_GRANDFATHER as readonly string[]) {
      emitCheckError({
        schema: CHECK_SCHEMA_VERSION,
        check: CHECK_NAME,
        severity: 'warning',
        message:
          `proseGates.specGrandfather entry "${path}" exempts the whole file: it can gain any number of ` +
          'citations and still pass. Use the object form, mapping the path to its current finding count.',
        file: path,
        agent_recovery_prompt:
          'Replace the array in proseGates.specGrandfather with an object mapping each listed path to the most ' +
          'spec-class findings that file may carry, e.g. { "harness/processes/vinaya-strict/loops/dev-review/loop.md": 12 }, so the file can no ' +
          'longer gain a citation and its number only goes down.'
      })
    }
  }

  // Outside the diff filter for the same reason: a dead entry sits on no line of any change.
  for (const { key, entry } of deadEntries(productRoot, productRelPaths, sourceCommentRelPaths, citedInProduct)) {
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: 'warning',
      message: `${key} entry "${entry}" matches nothing`,
      agent_recovery_prompt: `Correct the entry of ${key} in vinaya.config.json so that it names what it is meant to, or remove it.`
    })
  }

  const sourceCommentFindings = checkSourceComments(sourceCommentFiles, SOURCE_COMMENTS_ALLOWLIST, { rules })
  const reportableSourceComments = findingsInThisDiff(sourceCommentFindings)

  // stdout only — this check's stderr is the CheckError JSON channel
  // (`contract.ts`'s `emitCheckError`); a plain-text line there would make
  // the runner treat this human-readable summary as malformed output and
  // report `status: 'error'` regardless of exit code.
  console.log(
    `${CHECK_NAME}: doctrine root "${DOCTRINE_ROOT}"; reader-facing class ${READER_FACING_ACTIVE ? 'ran' : 'dormant — proseGates.readerFacingPrefix/readerFacingSuffix not both set'}; ` +
      `legacy-slug class ${legacySlugsDormant ? `dormant — ${legacySlugDir} is absent` : `ran (${slugs.length} slug(s))`}; ` +
      `product class ran (${productRelPaths.filter((path) => !isExceptedProductFile(path, PRODUCT_EXCEPTIONS, PRODUCT_PATHS)).length} file(s) swept); ` +
      `spec class ran (${specRelPaths.length} file(s) swept, ${specGrandfatherPaths(SPEC_GRANDFATHER).length} grandfathered); ` +
      `source-comment class ${SOURCE_COMMENTS_GLOBS.length === 0 ? 'dormant — proseGates.sourceComments.globs not set' : `ran (${sourceCommentRelPaths.length} file(s) swept, severity: ${SOURCE_COMMENTS_SEVERITY})`}; ` +
      `${rulesOfGroup(rules, 'reader-resolvable').length} rule(s) (${customIds.size} custom); ` +
      `${findings.length + sourceCommentFindings.length} finding(s) swept, ${reportable.length + reportableSourceComments.length} in this diff`
  )

  let hasBlocking = false
  for (const finding of reportable) {
    if (finding.blocking) hasBlocking = true
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: finding.blocking ? 'error' : 'warning',
      message: `${finding.file}:${finding.line}: ${finding.message}`,
      file: finding.file,
      line: finding.line,
      agent_recovery_prompt: isCustom(finding)
        ? CUSTOM_RULE_RECOVERY
        : finding.rule === DECISION_RECORD_CITATION_ID
          ? DECISION_RECORD_RECOVERY
          : finding.message.includes('coined term')
            ? 'This page uses Vinaya-internal vocabulary a first-time reader cannot resolve. Either define the term ' +
              'inline (the same "Term — one-sentence definition" shape the glossary uses) at its first use on this page, ' +
              'or link to the glossary. Do not simply delete the word if the sentence needs it.'
            : // A product-code finding names itself in its own message; every
              // other blocking finding is a spec-class one. Keyed on the message
              // rather than on the path, since a spec-class file is no longer
              // always under a `specs/` folder — a root spec, a root context
              // document and a decision record are all read by default now.
              finding.blocking && !finding.message.includes('in product code')
              ? 'This spec cites a tranche, a task number, an Issue/PR number, or names a document outside this ' +
                'repository as its authority — a reader with no forge to resolve it against (a fork, an export, someone ' +
                'reading this spec after the Issue is closed) gets nothing from the citation, and a copied task number ' +
                'goes stale the moment the plan is renumbered. Rewrite the sentence to state the fact ' +
                'plainly instead. If this spec is pre-existing backlog, list its path in ' +
                '`proseGates.specGrandfather` with its current finding count rather than fixing it as a drive-by in an ' +
                'unrelated PR — a listed file that gains a citation exceeds its count and fails.'
              : finding.blocking
                ? 'This product-code file cites an internal tranche slug a reader outside this repo cannot resolve ' +
                  '(the reader-resolvable-prose product class). Remove the citation or rewrite the comment/doc to state ' +
                  'the fact plainly instead of pointing at the tranche that did it. This finding blocks the push and CI.'
                : 'This doctrine or page cites a forge number or an internal tranche slug the reader has no tracker to ' +
                  'resolve. Rewrite the sentence to state the fact plainly instead of pointing at the citation — say ' +
                  'what was learned/decided, not where it was logged.'
    })
  }

  for (const finding of reportableSourceComments) {
    // The finding's own severity: `proseGates.sourceComments.severity` is
    // the scope's default, and a rule's own `severity` for the scope
    // overrides it.
    const blocking = finding.blocking
    if (blocking) hasBlocking = true
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: blocking ? 'error' : 'warning',
      message: `${finding.file}:${finding.line}: ${finding.message}`,
      file: finding.file,
      line: finding.line,
      agent_recovery_prompt: isCustom(finding)
        ? CUSTOM_RULE_RECOVERY
        : finding.rule === DECISION_RECORD_CITATION_ID
          ? DECISION_RECORD_RECOVERY
          : 'This source comment cites a tranche name or a forge number a reader outside this repo cannot resolve. ' +
            'Rewrite the comment to state the fact it pointed at, or, for a comment that deliberately pins historical ' +
            'content (a test fixture), add its file path to proseGates.sourceComments.allowlist in vinaya.config.json.'
    })
  }

  // Report-only for `ships`/`reader-facing` findings — that backlog surfaces
  // and gets cleaned up before the gate turns strict (mirrors the G1/G2
  // rollout in `harness/processes/vinaya-strict/doctrine/enforcement.md`). The `product` class is always
  // blocking; the source-comment class is blocking only once
  // `proseGates.sourceComments.severity` is set to `'error'`.
  process.exit(hasBlocking ? 1 : 0)
}

main()
