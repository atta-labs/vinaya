import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

/** The process definition the `process-version` generator writes. */
const PROCESS_FILE = 'harness/processes/vinaya-strict/process.yaml'

/** The scenario corpus whose recorded loop-file digests the `loop-scenario-baseline` generator refreshes. */
export const CORPUS_REL = 'harness/processes/vinaya-strict/fixtures/dev-review-engine-scenarios.json'

/** The package-compatibility snapshot the `package-compat-snapshot` generator writes. */
export const PACKAGE_SNAPSHOT_REL = 'scripts/package-compat/snapshot.json'

/** The recorded configuration golden the `config-golden` generator writes. */
export const CONFIG_GOLDEN_SNAPSHOT_REL =
  'harness/processes/vinaya-strict/integration/config/fixtures/config-golden/snapshot.json'

/** The program that renders the configuration golden over an extracted tree. */
export const CONFIG_GOLDEN_PROGRAM_REL = 'harness/processes/vinaya-strict/integration/config/config-golden.ts'

/** This module is every generator's shared code; a branch that edits it earns no exemption (see `verifyBranchGeneratedOutputs`). */
export const GENERATOR_CODE_PATHS: readonly string[] = [
  'harness/processes/vinaya-strict/tools/task-contract/generated-output.ts'
]

/**
 * The helper programs this module loads into its own process, as the default branch holds them. The Surface check
 * writes exactly these, read from a git object of the default branch, beside the verifier it loads from scratch, in
 * the same relative layout as the repository, so `repositoryRoot()` finds them there.
 */
export const TRUSTED_HELPER_SOURCES: readonly string[] = [
  'scripts/package-compat/facts.ts',
  'scripts/vinaya-checks/process-version-bump.ts'
]

/**
 * The code only one generator runs, beyond the shared module. A branch that edits any of it earns no exemption for
 * that generator's output, and the other generators keep theirs: a path, or a folder whose whole tree must match.
 * A registered output path never counts as code, so one generator's own committed output cannot withdraw another's
 * exemption.
 */
export const GENERATOR_OWN_CODE_PATHS: Readonly<Record<string, readonly string[]>> = {
  'managed-files': ['apps/cli/src', 'harness/processes/vinaya-strict/integration'],
  'process-version': ['scripts/vinaya-checks/process-version-bump.ts'],
  // The writer and the formatter rules its snapshot bytes are written by.
  'package-compat-snapshot': ['scripts/package-compat/facts.ts', 'biome.json'],
  // The renderer and everything its configuration module imports, plus the formatter rules the snapshot is written by.
  'config-golden': [
    CONFIG_GOLDEN_PROGRAM_REL,
    'harness/processes/vinaya-strict/integration/config/compose.ts',
    'harness/processes/vinaya-strict/integration/config/vinaya-config-section.ts',
    'harness/processes/vinaya-strict/integration/config/vinaya-config-fragment.ts',
    'harness/processes/vinaya-strict/integration/claude-command-emitter.ts',
    'harness/processes/vinaya-strict/integration/gemini-command-emitter.ts',
    'harness/processes/vinaya-strict/tools',
    'apps/cli/src/lib',
    'harness/kernel',
    'biome.json'
  ]
}

/**
 * Paths the managed-files generator never writes, whatever the configuration lists: the adopter's own content and
 * the vendor settings that hold permission allowlists.
 */
export const MANAGED_WRITES_FORBIDDEN: readonly string[] = [
  'vinaya.config.json',
  '.vinaya/doc-owners',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.codex/hooks.json'
]

function fileDigest(root: string, rel: string): string | null {
  const abs = join(root, rel)
  return existsSync(abs) ? createHash('sha256').update(readFileSync(abs)).digest('hex') : null
}

/** The corpus text with each listed loop module's digest replaced in place by its file's current digest under `root`. */
export function refreshLoopBaseline(corpusText: string, root: string): string {
  const start = corpusText.indexOf('"loopSurface": [')
  if (start < 0) throw new Error('corpus has no baseline.loopSurface')
  const end = corpusText.indexOf(']', start)
  const section = corpusText.slice(start, end)
  const refreshed = section.replace(
    /("path":\s*"([^"]+)",\s*"sha256":\s*")([0-9a-f]{64})(")/g,
    (whole, head: string, path: string, _old: string, tail: string) => {
      const digest = fileDigest(root, path)
      return digest === null ? whole : `${head}${digest}${tail}`
    }
  )
  return corpusText.slice(0, start) + refreshed + corpusText.slice(end)
}

/**
 * True when two corpus texts differ in more than their layout and the digests of `baseline.loopSurface`. The
 * generator writes only those digests: which files are listed, and everything outside the list, is written by hand.
 * An edited text that is not a corpus is no such edit.
 */
function corpusHandEdited(before: string, after: string): boolean {
  const content = (text: string): string => {
    const corpus = JSON.parse(text) as { baseline: { loopSurface: { sha256: string }[] } }
    for (const entry of corpus.baseline.loopSurface) entry.sha256 = ''
    return JSON.stringify(corpus)
  }
  try {
    return content(before) !== content(after)
  } catch {
    return false
  }
}

/**
 * Controller-generated output. A review-loop run's controller may commit the
 * output of a built-in deterministic generator as its own commit, and the
 * Surface checks accept that commit's paths only by rerunning the generator.
 *
 * Three facts decide authority, and a commit trailer is none of them:
 *  1. the exact paths and the generator identity come from the default
 *     branch's `vinaya.config.json` (`generatedOutputs`), never the branch's;
 *  2. the generator is built into this module, named by identity, with no
 *     command, glob or alias the configuration can supply;
 *  3. the commit's paths and bytes equal what the generator produces over the
 *     commit's parent tree, proven by running it.
 * The trailer only marks which commits to examine.
 */

/** The fixed trailer key the controller writes on its generated commit. */
export const GENERATED_OUTPUT_TRAILER = 'Vinaya-Generated-Output'

/** The commit header of the controller's generated commit. */
export const GENERATED_OUTPUT_HEADER = 'Chore(engine): Regenerate controller-generated outputs'

export type GeneratorId =
  | 'managed-files'
  | 'process-version'
  | 'package-compat-snapshot'
  | 'config-golden'
  | 'loop-scenario-baseline'

/**
 * The generator identities this controller knows, in the order the controller runs them: each one runs over the
 * tree the one before it committed, and the loop baseline runs last because it records digests of loop files the
 * others may have changed. Each has the one set of paths it may write; `configured` marks the one whose paths are
 * the default branch's own closed list (every file the installer owns), bounded by `MANAGED_WRITES_FORBIDDEN`.
 */
export const BUILT_IN_GENERATORS: Readonly<Record<GeneratorId, { outputs: readonly string[]; configured?: true }>> = {
  'managed-files': { outputs: [], configured: true },
  'process-version': { outputs: [PROCESS_FILE] },
  'package-compat-snapshot': { outputs: [PACKAGE_SNAPSHOT_REL] },
  'config-golden': { outputs: [CONFIG_GOLDEN_SNAPSHOT_REL] },
  'loop-scenario-baseline': { outputs: [CORPUS_REL] }
}

/** The identities in controller order. */
export const GENERATOR_ORDER = Object.keys(BUILT_IN_GENERATORS) as GeneratorId[]

export type GeneratedOutputsConfig = Partial<Record<GeneratorId, readonly string[]>>

export function isGeneratorId(value: string): value is GeneratorId {
  return Object.hasOwn(BUILT_IN_GENERATORS, value)
}

/** True for one exact repository-relative file path: no glob, `..`, `.`, empty segment, absolute or backslash form. */
export function isExactGeneratedOutputPath(path: string): boolean {
  if (path.length === 0 || path.startsWith('/') || path.endsWith('/')) return false
  if (/[\\*?[\]{}!\0\r\n]/.test(path)) return false
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

export type ParsedGeneratedOutputs = { ok: true; value: GeneratedOutputsConfig } | { ok: false; errors: string[] }

/** Parses the raw `generatedOutputs` value; an absent value is an empty, valid list. */
export function parseGeneratedOutputs(raw: unknown): ParsedGeneratedOutputs {
  if (raw === undefined) return { ok: true, value: {} }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { ok: false, errors: ['generatedOutputs must be an object keyed by generator identity'] }
  const value: GeneratedOutputsConfig = {}
  const errors: string[] = []
  for (const [id, paths] of Object.entries(raw)) {
    if (!isGeneratorId(id)) {
      errors.push(`unknown generator identity \`${id}\``)
      continue
    }
    if (!Array.isArray(paths) || paths.length === 0 || !paths.every((p) => typeof p === 'string')) {
      errors.push(`\`${id}\` must list at least one path`)
      continue
    }
    const bad = paths.filter((p: string) => !isExactGeneratedOutputPath(p))
    const configured = BUILT_IN_GENERATORS[id].configured === true
    const foreign = paths.filter(
      (p: string) =>
        isExactGeneratedOutputPath(p) &&
        (configured
          ? MANAGED_WRITES_FORBIDDEN.includes(p) || p === '.git' || p.startsWith('.git/')
          : !BUILT_IN_GENERATORS[id].outputs.includes(p))
    )
    if (bad.length > 0) errors.push(`\`${id}\` lists a non-exact path: ${bad.join(', ')}`)
    else if (foreign.length > 0) errors.push(`\`${id}\` lists a path the generator never writes: ${foreign.join(', ')}`)
    else value[id] = [...new Set(paths as string[])].sort()
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value }
}

/** The trusted configuration's list from the default branch's `vinaya.config.json` text; `null` when it cannot be established. */
export function trustedGeneratedOutputs(configText: string | null): ParsedGeneratedOutputs | null {
  if (configText === null) return null
  try {
    const parsed = JSON.parse(configText) as { generatedOutputs?: unknown }
    return parseGeneratedOutputs(parsed.generatedOutputs)
  } catch {
    return null
  }
}

// ── git access, injectable so tests drive a fake history ────────────────────

export type TreeEntry = { mode: string; oid: string }
export type HistoryCommit = { sha: string; parents: string[]; message: string }

export interface GeneratedOutputHistory {
  /** Commits reachable from `head` and not from `base`, oldest first. */
  listCommits(base: string, head: string): HistoryCommit[] | null
  /** The paths the commit changes against its parent, renames split into a delete and an add. */
  changedPaths(sha: string, parent: string): string[] | null
  entry(rev: string, path: string): TreeEntry | null
  bytes(rev: string, path: string): Buffer | null
  /** Every file path `rev` tracks, in git's own order, or `null` when it cannot be read. */
  trackedPaths?(rev: string): string[] | null
  /**
   * The mode and object id of every file `rev` tracks, by path, from one read: links stay, a submodule and a name that
   * is no valid UTF-8 are left out, and `null` means the list could not be read or holds an object id of no known length.
   */
  treeEntries?(rev: string): Map<string, TreeEntry> | null
}

/** Starts one git process in `cwd` and answers its output, or `null` when it fails; tests inject a counting stand-in. */
export type GitStarter = (args: string[], cwd: string) => Buffer | null

const startGit: GitStarter = (args, cwd) => {
  try {
    return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 })
  } catch {
    return null
  }
}

/** The files of an `ls-tree -r -z` listing: each entry splits at its first tab, because a name may hold a tab. */
function parseTreeEntries(listing: Buffer): Map<string, TreeEntry> | null {
  const entries = new Map<string, TreeEntry>()
  let at = 0
  while (at < listing.length) {
    const found = listing.indexOf(0, at)
    const end = found < 0 ? listing.length : found
    const item = listing.subarray(at, end)
    at = end + 1
    if (item.length === 0) continue
    const tab = item.indexOf(9)
    const head = tab < 0 ? null : /^(\d{6}) (\w+) ([0-9a-f]+)$/.exec(item.subarray(0, tab).toString('latin1'))
    if (head === null) return null
    const [, mode, type, oid] = head as unknown as [string, string, string, string]
    // A submodule is no file of the tree, so a file at its path stays reported.
    if (type !== 'blob') continue
    if (oid.length !== 40 && oid.length !== 64) return null
    const nameBytes = item.subarray(tab + 1)
    const name = nameBytes.toString('utf8')
    // A name that does not survive decoding and encoding again would match through replacement characters.
    if (!Buffer.from(name, 'utf8').equals(nameBytes)) continue
    entries.set(name, { mode, oid })
  }
  return entries
}

/** The object id git gives a blob of these bytes, computed here: `blob`, a space, the length, a zero byte, the raw bytes. */
function blobId(bytes: Buffer, idLength: number): string {
  return createHash(idLength === 64 ? 'sha256' : 'sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex')
}

export function createGitHistory(cwd: string, start: GitStarter = startGit): GeneratedOutputHistory {
  const run = (args: string[]): Buffer | null => start(args, cwd)
  return {
    listCommits(base, head) {
      const list = run(['rev-list', '--reverse', '--topo-order', `${base}..${head}`])
      if (list === null) return null
      const commits: HistoryCommit[] = []
      for (const sha of list.toString('utf8').split('\n').filter(Boolean)) {
        const raw = run(['cat-file', 'commit', sha])
        if (raw === null) return null
        const text = raw.toString('utf8')
        const split = text.indexOf('\n\n')
        const headers = (split < 0 ? text : text.slice(0, split)).split('\n')
        commits.push({
          sha,
          parents: headers.filter((l) => l.startsWith('parent ')).map((l) => l.slice(7)),
          message: split < 0 ? '' : text.slice(split + 2)
        })
      }
      return commits
    },
    changedPaths(sha, parent) {
      const out = run(['diff-tree', '-r', '--no-renames', '--name-only', '-z', parent, sha])
      return out === null ? null : out.toString('utf8').split('\0').filter(Boolean)
    },
    entry(rev, path) {
      const out = run(['ls-tree', '-z', rev, '--', path])
      if (out === null) return null
      const m = /^(\d+) \w+ ([0-9a-f]+)\t/.exec(out.toString('utf8'))
      return m ? { mode: m[1] as string, oid: m[2] as string } : null
    },
    bytes(rev, path) {
      return run(['cat-file', 'blob', `${rev}:${path}`])
    },
    trackedPaths(rev) {
      const out = run(['ls-tree', '-r', '-z', '--name-only', rev])
      return out === null ? null : out.toString('utf8').split('\0').filter(Boolean)
    },
    treeEntries(rev) {
      const out = run(['ls-tree', '-r', '-z', rev])
      return out === null ? null : parseTreeEntries(out)
    }
  }
}

// ── the generators ─────────────────────────────────────────────────────────

export type GeneratorRunResult = { ok: true; outputs: Map<string, Buffer> } | { ok: false; reason: string }

/** What the controller records about one generator run: whether its trigger fired, how long it took and its output digest. */
export type GeneratorObservation = {
  generator: GeneratorId
  /** False when the trigger found nothing to regenerate, so the generator did no work beyond deciding. */
  triggered: boolean
  /** The inputs that fired the trigger, or why it did not fire. */
  reason: string
  elapsedMs: number
  /** SHA-256 over the sorted output paths and bytes; the digest of no output when nothing was written. */
  outputDigest: string
  outputPaths: string[]
}

/**
 * What a generator needs beyond the pinned tree it reads: the default branch's merged tip, the paths the pinned tree
 * changes against it, the tree itself on disk for generators that run the repository's own programs, and a place to
 * say whether its trigger fired. `base` and `changedSinceBase` answer `null`/`[]` when no trusted base is known, and a
 * generator that needs one then writes nothing.
 */
export type GeneratorContext = {
  readBase: (path: string) => Buffer | null
  changedSinceBase: () => string[] | null
  /** Extracts the pinned tree into an empty folder, with the dependency folder linked in. */
  extractTree: (destination: string) => void
  /** Every path the pinned tree tracks, or `null` when git cannot say; the extracted tree holds no git folder to ask. */
  trackedPaths?: () => string[] | null
  /** The mode and object id of every file the pinned tree tracks, from one git read, or `null` when git cannot say. */
  pinnedEntries?: () => Map<string, TreeEntry> | null
  /** Replaces the `bun` program run over an extracted tree; tests inject a counting stand-in. */
  runProgram?: (cwd: string, args: string[], timeoutMs: number) => { ok: boolean; output: string }
  /** Said by the generator once it knows whether its trigger fired. */
  trigger: (triggered: boolean, reason: string) => void
}

const NO_CONTEXT: GeneratorContext = {
  readBase: () => null,
  changedSinceBase: () => null,
  extractTree: () => {
    throw new Error('no tree can be extracted without a repository')
  },
  trigger: () => {}
}

/** The merge-base of the trusted default-branch tip and the candidate, or `null` when git cannot say. */
export function mergeBaseOf(cwd: string, trustedRef: string, rev: string): string | null {
  try {
    return execFileSync('git', ['merge-base', trustedRef, rev], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return null
  }
}

/** A context over the repository at `cwd`: `rev` is the pinned tree a generator reads, `base` the merged default-branch commit. */
export function gitGeneratorContext(
  cwd: string,
  rev: string,
  base: string | null,
  history: GeneratedOutputHistory = createGitHistory(cwd)
): GeneratorContext {
  return {
    readBase: (path) => (base === null ? null : history.bytes(base, path)),
    changedSinceBase: () => (base === null ? null : history.changedPaths(rev, base)),
    trigger: () => {},
    trackedPaths: () => history.trackedPaths?.(rev) ?? null,
    pinnedEntries: () => history.treeEntries?.(rev) ?? null,
    extractTree: (destination) => {
      mkdirSync(destination, { recursive: true })
      const archive = execFileSync('git', ['archive', '--format=tar', rev], {
        cwd,
        maxBuffer: 1024 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      const untar = spawnSync('tar', ['-x', '-C', destination], { input: archive })
      if (untar.status !== 0) throw new Error(`the pinned tree could not be extracted: ${String(untar.stderr)}`)
      // The installed dependencies are copied (copy-on-write where the filesystem has it), never linked, so candidate
      // code cannot rewrite the controller's own dependencies. The run still holds the driver's account.
      if (existsSync(join(cwd, 'node_modules')) && !existsSync(join(destination, 'node_modules'))) {
        const flags = process.platform === 'darwin' ? ['-cR'] : ['-R', '--reflink=auto']
        const copy = spawnSync('cp', [...flags, join(cwd, 'node_modules'), join(destination, 'node_modules')])
        if (copy.status !== 0) throw new Error(`the dependencies could not be copied: ${String(copy.stderr)}`)
      }
    }
  }
}

/** Runs `bun` over an extracted tree, bounded by `timeoutMs`; the run's own output is the evidence of a failure. */
function runBun(cwd: string, args: string[], timeoutMs: number): { ok: boolean; output: string } {
  // The tree holds candidate code, so it runs with no credential: a minimal environment and a home inside the scratch folder.
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: dirname(cwd),
    TMPDIR: dirname(cwd),
    LANG: 'C'
  }
  const run = spawnSync('bun', args, {
    cwd,
    env: env as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024
  })
  return { ok: run.status === 0, output: `${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? String(run.error) : ''}` }
}

/** Bounds on the programs a generator runs over an extracted tree. */
export const MANAGED_FILES_TIMEOUT_MS = 5 * 60_000
export const PACKAGE_COMPAT_TIMEOUT_MS = 20 * 60_000
export const CONFIG_GOLDEN_TIMEOUT_MS = 5 * 60_000

/**
 * The time the registered Surface check may spend replaying generated commits: every generator runs twice per
 * proof, each bounded by its own program timeout, and five minutes cover extraction, process start and cleanup.
 */
export const GENERATED_OUTPUT_REPLAY_BUDGET_MS =
  2 * (MANAGED_FILES_TIMEOUT_MS + PACKAGE_COMPAT_TIMEOUT_MS + CONFIG_GOLDEN_TIMEOUT_MS) + 5 * 60_000

type PackageCompatFacts = {
  compatTrigger: (input: {
    snapshotText: string | null
    changed: readonly string[]
    readHead: (path: string) => string | null
    readBase: (path: string) => string | null
  }) => { triggered: boolean; reasons: string[] }
}

/** The repository's own program files this module's checkout carries; loaded only when a generator needs them. */
const repositoryRoot = (): string => join(import.meta.dir, '..', '..', '..', '..', '..')

function packageCompatFacts(): PackageCompatFacts {
  // Loaded on demand from the checkout the driver itself runs from, by a computed path so a build of the package,
  // which carries no scripts folder, never resolves it.
  return require(join(repositoryRoot(), 'scripts', 'package-compat', 'facts')) as PackageCompatFacts
}

function versionRule(): {
  withRequiredProcessVersion: (base: string, head: string, changed: readonly string[]) => string
} {
  return require(join(repositoryRoot(), 'scripts', 'vinaya-checks', 'process-version-bump'))
}

/** Files of the extracted tree a generator changed, read back as the generator's outputs. */
function readOutputs(tree: string, paths: readonly string[]): Map<string, Buffer> {
  return new Map(
    paths.map((path) => {
      if (!isExactGeneratedOutputPath(path))
        throw new Error(`the generator reported a path that is no exact repository path: ${path}`)
      if (!lstatSync(join(tree, path)).isFile()) throw new Error(`${path} is not a regular file in the generated tree`)
      // Every folder on the way must also resolve inside the tree, not only the final component.
      const inside = relative(realpathSync(tree), realpathSync(join(tree, path)))
      if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${path} resolves outside the generated tree`)
      return [path, readFileSync(join(tree, path))] as const
    })
  )
}

const WALK_SKIPPED = new Set(['node_modules', '.git'])

/** Every symlink of the extracted tree must stay inside it: a link out would let the program write or read the host. */
function assertNoEscapingLinks(tree: string): void {
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const abs = join(folder, entry.name)
      if (entry.isSymbolicLink()) {
        if (folder === tree && WALK_SKIPPED.has(entry.name)) continue
        const rel = relative(tree, resolve(dirname(abs), readlinkSync(abs)))
        if (isAbsolute(rel) || rel.startsWith('..'))
          throw new Error(`${relative(tree, abs)} is a link out of the pinned tree`)
      } else if (entry.isDirectory() && !(folder === tree && WALK_SKIPPED.has(entry.name))) walk(abs)
    }
  }
  walk(tree)
}

/**
 * The paths whose bytes the program changed, found by comparing the extracted tree with the pinned one, never from the
 * program's own report. The pinned tree's file list is read once; each file on disk is compared by the object id of its
 * raw bytes, computed here, and a deleted file, a link and a change of mode alone are not reported.
 */
function changedAgainstPinned(tree: string, context: GeneratorContext): string[] {
  const pinned = context.pinnedEntries?.() ?? null
  if (pinned === null) throw new Error('the file list of the pinned tree could not be read')
  const changed: string[] = []
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const abs = join(folder, entry.name)
      const rel = relative(tree, abs).split('\\').join('/')
      if (entry.isDirectory()) {
        if (!(folder === tree && WALK_SKIPPED.has(entry.name))) walk(abs)
      } else if (entry.isFile()) {
        const at = pinned.get(rel)
        if (at === undefined || blobId(readFileSync(abs), at.oid.length) !== at.oid) changed.push(rel)
      } else if (!entry.isSymbolicLink()) changed.push(rel)
    }
  }
  walk(tree)
  return changed.sort()
}

/** One generator's work over the pinned tree. `scratch` is the generator's own folder. */
export type GeneratorImpl = (
  readAt: (path: string) => Buffer | null,
  scratch: string,
  context: GeneratorContext
) => Map<string, Buffer>

/** The process version a governed edit needs, over the pinned `process.yaml`, the merged default branch's and the paths between. */
function processVersionOutputs(readAt: (path: string) => Buffer | null, context: GeneratorContext) {
  const head = readAt(PROCESS_FILE)
  const base = context.readBase(PROCESS_FILE)
  const changed = context.changedSinceBase()
  if (head === null || base === null || changed === null) {
    context.trigger(false, 'the process definition or the merged default branch could not be read')
    return new Map<string, Buffer>()
  }
  const headText = head.toString('utf8')
  const next = versionRule().withRequiredProcessVersion(base.toString('utf8'), headText, changed)
  context.trigger(
    next !== headText,
    next !== headText
      ? 'a governed file changed and the version did not rise above the merged default branch'
      : 'no governed file changed, or the version already rose'
  )
  return next === headText ? new Map<string, Buffer>() : new Map([[PROCESS_FILE, Buffer.from(next)]])
}

/** The configuration paths of a tree's tracked files: the only ones the golden renderer reads (same rule as the renderer's own). */
const isTrackedConfigFile = (path: string): boolean => /(^|\/)vinaya\.config[^/]*\.json$/.test(path)

/** The configuration golden, rendered by the tree's own renderer over the pinned tree's tracked configuration paths. */
function configGoldenOutputs(scratch: string, context: GeneratorContext) {
  const tracked = context.trackedPaths?.() ?? null
  if (tracked === null) {
    context.trigger(false, 'the tracked paths of the pinned tree could not be read')
    return new Map<string, Buffer>()
  }
  const configs = tracked.filter(isTrackedConfigFile).sort()
  context.trigger(true, `the golden is rendered over ${configs.length} tracked configuration files`)
  const tree = join(scratch, 'tree')
  context.extractTree(tree)
  assertNoEscapingLinks(tree)
  const args = [CONFIG_GOLDEN_PROGRAM_REL, '--root', tree]
  for (const path of configs) args.push('--tracked', path)
  const run = (context.runProgram ?? runBun)(tree, args, CONFIG_GOLDEN_TIMEOUT_MS)
  if (!run.ok) throw new Error(`the configuration golden writer failed: ${run.output.slice(-2000)}`)
  assertNoEscapingLinks(tree)
  const changed = changedAgainstPinned(tree, context)
  const stray = changed.filter((path) => path !== CONFIG_GOLDEN_SNAPSHOT_REL)
  if (stray.length > 0) throw new Error(`the configuration golden writer changed ${stray.join(', ')}`)
  return readOutputs(tree, [CONFIG_GOLDEN_SNAPSHOT_REL])
}

/** The package snapshot, regenerated by the package-compatibility program only when its inputs changed. */
function packageSnapshotOutputs(readAt: (path: string) => Buffer | null, scratch: string, context: GeneratorContext) {
  const changed = context.changedSinceBase()
  if (changed === null) {
    context.trigger(false, 'the merged default branch could not be read')
    return new Map<string, Buffer>()
  }
  const text = (bytes: Buffer | null): string | null => (bytes === null ? null : bytes.toString('utf8'))
  const decision = packageCompatFacts().compatTrigger({
    snapshotText: text(readAt(PACKAGE_SNAPSHOT_REL)),
    changed,
    readHead: (path) => text(readAt(path)),
    readBase: (path) => text(context.readBase(path))
  })
  context.trigger(
    decision.triggered,
    decision.triggered
      ? decision.reasons.slice(0, 5).join('; ')
      : 'no manifest field, published source or reviewed internal module changed'
  )
  if (!decision.triggered) return new Map<string, Buffer>()
  const tree = join(scratch, 'tree')
  context.extractTree(tree)
  assertNoEscapingLinks(tree)
  const run = (context.runProgram ?? runBun)(
    tree,
    ['scripts/package-compat/facts.ts', '--write'],
    PACKAGE_COMPAT_TIMEOUT_MS
  )
  if (!run.ok) throw new Error(`the package-compatibility writer failed: ${run.output.slice(-2000)}`)
  assertNoEscapingLinks(tree)
  return readOutputs(tree, [PACKAGE_SNAPSHOT_REL])
}

/** Every installer-owned file and managed block the repository's own installer would regenerate, run in the extracted tree. */
function managedFilesOutputs(readAt: (path: string) => Buffer | null, scratch: string, context: GeneratorContext) {
  const tree = join(scratch, 'tree')
  context.extractTree(tree)
  assertNoEscapingLinks(tree)
  const run = (context.runProgram ?? runBun)(
    tree,
    ['apps/cli/src/index.ts', 'upgrade', '--regenerate-managed', tree],
    MANAGED_FILES_TIMEOUT_MS
  )
  const line = run.output
    .split('\n')
    .reverse()
    .find((candidate) => candidate.startsWith('{'))
  let result: { ok: boolean; changed?: string[]; reason?: string }
  try {
    result = JSON.parse(line ?? '') as typeof result
  } catch {
    throw new Error(`the managed-file regeneration gave no result: ${run.output.slice(-2000)}`)
  }
  if (!result.ok) throw new Error(`the managed-file regeneration refused: ${result.reason ?? 'no reason given'}`)
  // The program's own list is no authority: the changed set is what differs from the pinned tree.
  assertNoEscapingLinks(tree)
  const changed = changedAgainstPinned(tree, context)
  const forbidden = changed.filter(
    (path) => MANAGED_WRITES_FORBIDDEN.includes(path) || path === '.git' || path.startsWith('.git/')
  )
  if (forbidden.length > 0)
    throw new Error(`the managed upgrade would write ${forbidden.join(', ')}, which no regeneration may`)
  context.trigger(changed.length > 0, changed.length > 0 ? changed.join(', ') : 'every managed file is current')
  return readOutputs(tree, changed)
}

function digestOf(outputs: ReadonlyMap<string, Buffer>): string {
  const hash = createHash('sha256')
  for (const path of [...outputs.keys()].sort()) {
    hash.update(`${path}\0`)
    hash.update(outputs.get(path) as Buffer)
    hash.update('\0')
  }
  return hash.digest('hex')
}

/**
 * Runs one built-in generator once, in a scratch directory, over the files
 * `readAt` reads from the pinned tree. Nothing under the worktree is touched
 * and nothing is read from it: the scratch directory is removed afterwards.
 */
export function runBuiltInGenerator(
  id: GeneratorId,
  readAt: (path: string) => Buffer | null,
  scratchParent: string = tmpdir(),
  /** Replaces the built-in body; tests inject a failing or nondeterministic generator. */
  impl?: GeneratorImpl,
  context: GeneratorContext = NO_CONTEXT,
  /** Told once per run what the trigger decided, how long the run took and the digest of its output. */
  onObservation?: (observation: GeneratorObservation) => void
): GeneratorRunResult {
  const scratch = mkdtempSync(join(scratchParent, 'vinaya-generated-output-'))
  const started = Date.now()
  let triggered = true
  let reason = 'always runs'
  const observing: GeneratorContext = {
    ...context,
    trigger: (fired, why) => {
      triggered = fired
      reason = why
    }
  }
  const observed = (outputs: Map<string, Buffer>): GeneratorRunResult => {
    onObservation?.({
      generator: id,
      triggered,
      reason,
      elapsedMs: Date.now() - started,
      outputDigest: digestOf(outputs),
      outputPaths: [...outputs.keys()].sort()
    })
    return { ok: true, outputs }
  }
  try {
    if (impl) return observed(impl(readAt, scratch, observing))
    if (id === 'managed-files') return observed(managedFilesOutputs(readAt, scratch, observing))
    if (id === 'process-version') return observed(processVersionOutputs(readAt, observing))
    if (id === 'package-compat-snapshot') return observed(packageSnapshotOutputs(readAt, scratch, observing))
    if (id === 'config-golden') return observed(configGoldenOutputs(scratch, observing))
    if (id === 'loop-scenario-baseline') {
      const corpus = readAt(CORPUS_REL)
      if (corpus === null) return { ok: false, reason: `\`${CORPUS_REL}\` is not in the pinned tree` }
      const text = corpus.toString('utf8')
      for (const m of text.matchAll(/"path":\s*"([^"]+)"/g)) {
        const path = m[1] as string
        if (!isExactGeneratedOutputPath(path)) continue
        const file = readAt(path)
        if (file === null) continue
        mkdirSync(dirname(join(scratch, path)), { recursive: true })
        writeFileSync(join(scratch, path), file)
      }
      return observed(new Map([[CORPUS_REL, Buffer.from(refreshLoopBaseline(text, scratch))]]))
    }
    return { ok: false, reason: `unknown generator \`${String(id)}\`` }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** Two isolated runs over the same pinned inputs: the same paths and bytes, or a named stop. */
export function proveDeterministicOutput(
  id: GeneratorId,
  readAt: (path: string) => Buffer | null,
  scratchParent?: string,
  impl?: GeneratorImpl,
  context?: GeneratorContext,
  /** The paths the default branch's configuration lists for the generator; the fixed outputs when it lists none. */
  configured?: readonly string[],
  /** Told what the first run's trigger decided, how long it took and its output digest. */
  onObservation?: (observation: GeneratorObservation) => void
): GeneratorRunResult {
  const first = runBuiltInGenerator(id, readAt, scratchParent, impl, context, onObservation)
  if (!first.ok) return first
  const second = runBuiltInGenerator(id, readAt, scratchParent, impl, context)
  if (!second.ok) return second
  const same =
    first.outputs.size === second.outputs.size &&
    [...first.outputs].every(([path, bytes]) => second.outputs.get(path)?.equals(bytes) === true)
  if (!same) return { ok: false, reason: `generator \`${id}\` produced different paths or bytes in two runs` }
  const allowed = BUILT_IN_GENERATORS[id].configured === true ? (configured ?? []) : BUILT_IN_GENERATORS[id].outputs
  const stray = [...first.outputs.keys()].filter((path) => !allowed.includes(path))
  if (stray.length > 0)
    return { ok: false, reason: `generator \`${id}\` wrote outside its outputs: ${stray.join(', ')}` }
  return first
}

// ── verification ───────────────────────────────────────────────────────────

/** What the controller recorded when it made a generated commit. */
export type GeneratedOutputEvidence = { sha: string; parent: string; generator: GeneratorId; paths: string[] }

export type GeneratedOutputRefusal = { sha: string; reason: string }

export type VerifiedGeneratedOutputs = {
  /** Paths whose entire difference from `base` is one verified generated commit. */
  exempt: Set<string>
  refusals: GeneratedOutputRefusal[]
}

/** The generator a commit message names in its last paragraph's trailer, else `null`. */
export function generatedCommitTrailer(message: string): string | null {
  const paragraphs = message.replace(/\s+$/, '').split(/\n\s*\n/)
  const last = paragraphs[paragraphs.length - 1] ?? ''
  const found = last
    .split('\n')
    .map((line) => new RegExp(`^${GENERATED_OUTPUT_TRAILER}: (\\S+)$`).exec(line)?.[1])
    .filter((v): v is string => v !== undefined)
  return found.length === 1 ? (found[0] as string) : null
}

/** `header` is the first line a project with its own commit format passes in: this module imports no local code. */
export function generatedCommitMessage(id: GeneratorId, header: string = GENERATED_OUTPUT_HEADER): string {
  return `${header}\n\n${GENERATED_OUTPUT_TRAILER}: ${id}\n`
}

export type VerifyGeneratedOutputsInput = {
  /** The merge base of the branch and the default branch. */
  base: string
  head: string
  /** The default branch's list, or `null` when it could not be established: no exemption then. */
  config: GeneratedOutputsConfig | null
  history: GeneratedOutputHistory
  /** Override the rerun (tests); the default reads the parent tree through `history`. */
  rerun?: (id: GeneratorId, parent: string) => GeneratorRunResult
  /** When set, every generated commit must also appear here, with its exact parent. */
  evidence?: readonly GeneratedOutputEvidence[]
  scratchParent?: string
  /** The context a generator reads beyond the parent tree: the default branch's merged tip over `parent`. */
  context?: (parent: string) => GeneratorContext
  /** Told how each generated commit's proof ended and how long it took. */
  onStep?: GeneratedOutputListener
}

/** A regular file at `path` in `sha`: mode 100644, or 100755 only where the parent already held it executable. */
function regularMode(history: GeneratedOutputHistory, sha: string, parent: string, path: string): boolean {
  const mode = history.entry(sha, path)?.mode
  return mode === '100644' || (mode === '100755' && history.entry(parent, path)?.mode === '100755')
}

type CommitProof =
  | { ok: true; id: GeneratorId; parent: string; changed: string[] }
  | { ok: false; reason: string; allowed?: readonly string[] }

/** Every structural proof of one generated commit, without the chain: trailer, config, parent, evidence, paths, modes and a rerun over the parent. */
function proveGeneratedCommit(input: {
  commit: HistoryCommit
  config: GeneratedOutputsConfig
  history: GeneratedOutputHistory
  rerun?: VerifyGeneratedOutputsInput['rerun']
  evidence?: readonly GeneratedOutputEvidence[]
  scratchParent?: string
  context?: VerifyGeneratedOutputsInput['context']
}): CommitProof {
  const { commit, history } = input
  const named = generatedCommitTrailer(commit.message)
  if (named === null) return { ok: false, reason: 'the commit carries no generated-output trailer' }
  if (!isGeneratorId(named)) return { ok: false, reason: `the trailer names an unknown generator \`${named}\`` }
  const id: GeneratorId = named
  const allowed = input.config[id]
  if (!allowed) return { ok: false, reason: `the default branch's configuration does not list generator \`${id}\`` }
  const fail = (reason: string): CommitProof => ({ ok: false, reason, allowed })
  if (commit.parents.length !== 1) return fail('a generated commit has exactly one parent')
  const parent = commit.parents[0] as string
  if (input.evidence !== undefined) {
    const match = input.evidence.find((e) => e.sha === commit.sha)
    if (!match || match.parent !== parent || match.generator !== id)
      return fail('the controller recorded no generated output for this commit and parent')
  }
  const changed = history.changedPaths(commit.sha, parent)
  if (changed === null || changed.length === 0)
    return fail(changed === null ? "the commit's paths could not be read" : 'the commit changes no path')
  const unknown = changed.filter((path) => !allowed.includes(path))
  if (unknown.length > 0) return fail(`the commit also changes paths no registered output lists: ${unknown.join(', ')}`)
  const notRegular = changed.find((path) => !regularMode(history, commit.sha, parent, path))
  if (notRegular !== undefined) return fail(`\`${notRegular}\` is not a regular file in the commit`)
  const run =
    input.rerun?.(id, parent) ??
    proveDeterministicOutput(
      id,
      (path) => history.bytes(parent, path),
      input.scratchParent,
      undefined,
      input.context?.(parent),
      allowed
    )
  if (!run.ok) return fail(`the generator rerun failed: ${run.reason}`)
  const differing = [...run.outputs]
    .filter(([path, bytes]) => history.bytes(parent, path)?.equals(bytes) !== true)
    .map(([path]) => path)
    .sort()
  if (differing.join('\0') !== [...changed].sort().join('\0'))
    return fail("the commit's paths differ from the generator's output over its parent")
  const wrong = changed.find(
    (path) => history.bytes(commit.sha, path)?.equals(run.outputs.get(path) as Buffer) !== true
  )
  if (wrong !== undefined) return fail(`\`${wrong}\` differs in bytes from the generator's output`)
  return { ok: true, id, parent, changed }
}

/**
 * The paths a chain of verified generated commits accounts for entirely. A
 * commit that carries the trailer but fails any proof earns nothing for the
 * paths it may write. Each path's lineage starts at its content at the merge
 * base; a generated commit extends it only when its parent holds exactly that
 * content, and the path is exempt only when the head holds the last generated
 * commit's content, so a second generated commit chains onto the first and any
 * other change before, between or after breaks the chain.
 */
export function verifyGeneratedOutputs(input: VerifyGeneratedOutputsInput): VerifiedGeneratedOutputs {
  const result: VerifiedGeneratedOutputs = { exempt: new Set(), refusals: [] }
  const { history } = input
  const refuse = (sha: string, reason: string) => result.refusals.push({ sha, reason })
  if (input.config === null || Object.keys(input.config).length === 0) return result
  const commits = history.listCommits(input.base, input.head)
  if (commits === null) {
    refuse(input.head, `the commits between ${input.base} and ${input.head} could not be read`)
    return result
  }
  const lineage = new Map<string, string | null>()
  const extended = new Set<string>()
  const tainted = new Set<string>()
  const lineageOf = (path: string): string | null =>
    lineage.has(path) ? (lineage.get(path) as string | null) : (history.entry(input.base, path)?.oid ?? null)
  for (const commit of commits) {
    if (generatedCommitTrailer(commit.message) === null) continue
    const proofStarted = Date.now()
    const proof = proveGeneratedCommit({
      commit,
      config: input.config,
      history,
      ...(input.rerun ? { rerun: input.rerun } : {}),
      ...(input.evidence ? { evidence: input.evidence } : {}),
      ...(input.scratchParent ? { scratchParent: input.scratchParent } : {}),
      ...(input.context ? { context: input.context } : {})
    })
    const proofEnded = (broke: string | null): void =>
      tell(input.onStep, {
        step: 'proof',
        generator: proof.ok ? proof.id : (generatedCommitTrailer(commit.message) ?? 'unknown'),
        sha: commit.sha,
        result: proof.ok && broke === null ? 'proven' : 'refused',
        detail: proof.ok ? broke : proof.reason,
        elapsedMs: Date.now() - proofStarted
      })
    if (!proof.ok) {
      proofEnded(null)
      refuse(commit.sha, proof.reason)
      for (const path of proof.allowed ?? Object.values(input.config).flat()) tainted.add(path as string)
      continue
    }
    let broke: string | null = null
    for (const path of proof.changed) {
      const atParent = history.entry(proof.parent, path)?.oid ?? null
      if (atParent !== lineageOf(path)) {
        broke ??= `\`${path}\` was changed before the generated commit`
        refuse(commit.sha, `\`${path}\` was changed before the generated commit`)
        tainted.add(path)
        continue
      }
      lineage.set(path, history.entry(commit.sha, path)?.oid ?? null)
      extended.add(path)
    }
    proofEnded(broke)
  }
  for (const path of extended) {
    if (tainted.has(path)) continue
    const atHead = history.entry(input.head, path)
    if (atHead !== null && (atHead.mode === '100644' || atHead.mode === '100755') && atHead.oid === lineageOf(path))
      result.exempt.add(path)
    else refuse(input.head, `\`${path}\` was changed after the generated commit`)
  }
  return result
}

// ── the controller's transaction ───────────────────────────────────────────

export type GeneratedCommitOutcome =
  | { ok: true; committed: GeneratedOutputEvidence | null }
  | { ok: false; reason: string }

/** How one generator's run ended: a new commit, output already current, nothing to do, or a refusal. */
export type GeneratorEnding = 'committed' | 'current' | 'nothing' | 'refused'

/**
 * One step of the regeneration or of a repeated proof, told to an optional listener. The listener only watches: it
 * never changes a commit, an exemption or a refusal, and a listener that throws is ignored where it is called.
 */
export type GeneratedOutputStep =
  | { step: 'start'; generators: GeneratorId[] }
  | {
      step: 'generator'
      generator: GeneratorId
      ending: GeneratorEnding
      /** The new commit for `committed`, the trigger's reason for `nothing`, the refusal for `refused`. */
      detail: string | null
      /** The whole time of both passes, their cleanup and the commit step. */
      elapsedMs: number
    }
  | {
      step: 'proof'
      /** The generator the commit's trailer names. */
      generator: string
      sha: string
      result: 'proven' | 'refused'
      /** The refusal for `refused`. */
      detail: string | null
      elapsedMs: number
    }

/** Told each step as it happens; written for a driver log, so it must be quick and synchronous. */
export type GeneratedOutputListener = (step: GeneratedOutputStep) => void

/** Tells the listener, ignoring whatever it throws: watching changes nothing. */
function tell(listener: GeneratedOutputListener | undefined, step: GeneratedOutputStep): void {
  if (listener === undefined) return
  try {
    listener(step)
  } catch {
    // A line that cannot be written changes no commit, exemption, refusal or push.
  }
}

export type ProduceGeneratedCommitInput = {
  worktree: string
  /** Told when the regeneration starts, how each generator ended and each repeated proof of a recorded tip commit. */
  onStep?: GeneratedOutputListener
  /** The pinned task commit the generators run over. */
  commit: string
  config: GeneratedOutputsConfig
  history?: GeneratedOutputHistory
  scratchParent?: string
  /** Replaces the built-in generator body; tests inject a failing or nondeterministic one. */
  impl?: GeneratorImpl
  /** What a generator reads beyond the tree it runs over, for the pinned commit it runs over; absent means no trusted base. */
  context?: (parent: string) => GeneratorContext
  /** Told, once per generator that ran, what its trigger decided, how long it took and its output digest. */
  recordObservation?: (observation: GeneratorObservation) => void
  /** Runs `git` in the worktree; injected so tests fake it. */
  git?: (args: string[]) => string
  writeFile?: (path: string, bytes: Buffer) => void
  /** Reads a worktree file; injected so tests fake it. */
  readFile?: (path: string) => Buffer | null
  /** The evidence already recorded; when given, an unrecorded but fully proven tip commit is recorded before anything else. */
  recorded?: () => readonly GeneratedOutputEvidence[]
  recordEvidence: (evidence: GeneratedOutputEvidence) => void
  /** The first line of the generated commit; absent means `GENERATED_OUTPUT_HEADER`. */
  header?: string
}

/** Why the commit just made is not the generator's output, or `null` when it holds exactly its bytes and changes the tree. */
function badGeneratedCommit(
  git: (args: string[]) => string,
  history: GeneratedOutputHistory,
  sha: string,
  parent: string,
  outputs: readonly (readonly [string, Buffer])[]
): string | null {
  try {
    if (git(['rev-parse', `${sha}^{tree}`]).trim() === git(['rev-parse', `${parent}^{tree}`]).trim())
      return 'changes no path'
    const wrong = outputs.find(([path, bytes]) => history.bytes(sha, path)?.equals(bytes) !== true)
    return wrong === undefined ? null : `holds bytes at \`${wrong[0]}\` that differ from the generator's output`
  } catch (err) {
    return `could not be checked: ${err instanceof Error ? err.message : String(err)}`
  }
}

/**
 * Takes the refused commit off the branch: the branch moves back to the parent with the index and worktree kept
 * (never a hard reset), and only the output paths are restored from the parent, so uncommitted work elsewhere survives.
 */
function removeGeneratedCommit(
  git: (args: string[]) => string,
  history: GeneratedOutputHistory,
  worktree: string,
  parent: string,
  paths: readonly string[]
): string | null {
  try {
    git(['reset', '--soft', parent])
    for (const path of paths) {
      if (history.entry(parent, path) !== null)
        git(['restore', `--source=${parent}`, '--staged', '--worktree', '--', path])
      else {
        git(['rm', '-q', '-f', '--cached', '--ignore-unmatch', '--', path])
        rmSync(join(worktree, path), { force: true })
      }
    }
    return null
  } catch (err) {
    // The branch or paths stay as they are; the next call sees them as dirty and refuses, preserving them.
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * Runs each registered generator twice in scratch, and commits changed
 * output as one separate commit with the fixed trailer. Idempotent: output
 * that already equals the tree makes no commit, so a rerun after a crash
 * never duplicates a committed effect; a half-written output is committed
 * again from the same proof, and a refused commit restores the paths with no
 * stash. Work the Developer left uncommitted at an output path is never
 * overwritten.
 */
export function produceGeneratedCommit(input: ProduceGeneratedCommitInput): GeneratedCommitOutcome {
  const history = input.history ?? createGitHistory(input.worktree)
  const git =
    input.git ??
    ((args: string[]) =>
      execFileSync('git', args, { cwd: input.worktree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  const write =
    input.writeFile ??
    ((path: string, bytes: Buffer) => {
      mkdirSync(dirname(join(input.worktree, path)), { recursive: true })
      writeFileSync(join(input.worktree, path), bytes)
    })
  tell(input.onStep, { step: 'start', generators: GENERATOR_ORDER.filter((id) => input.config[id]) })
  // A crash between the generated commit and its evidence leaves a valid commit with no record: record it
  // now from the same proof, so a restart neither duplicates the commit nor leaves it unauthorized.
  if (input.recorded) {
    const tip = history.listCommits(`${input.commit}~1`, input.commit)?.[0]
    if (tip && generatedCommitTrailer(tip.message) !== null && !input.recorded().some((e) => e.sha === tip.sha)) {
      const proofStarted = Date.now()
      const proof = proveGeneratedCommit({
        commit: tip,
        config: input.config,
        history,
        ...(input.scratchParent ? { scratchParent: input.scratchParent } : {}),
        ...(input.context ? { context: input.context } : {})
      })
      tell(input.onStep, {
        step: 'proof',
        generator: proof.ok ? proof.id : (generatedCommitTrailer(tip.message) ?? 'unknown'),
        sha: tip.sha,
        result: proof.ok ? 'proven' : 'refused',
        detail: proof.ok ? null : proof.reason,
        elapsedMs: Date.now() - proofStarted
      })
      if (proof.ok)
        input.recordEvidence({
          sha: tip.sha,
          parent: proof.parent,
          generator: proof.id,
          paths: [...proof.changed].sort()
        })
    }
  }
  let committed: GeneratedOutputEvidence | null = null
  let pinned = input.commit
  // The controller's own order, never the configuration's key order: each generator runs over the tree the one
  // before it committed.
  for (const id of GENERATOR_ORDER) {
    const paths = input.config[id]
    if (!paths) continue
    const parent = pinned
    const began = Date.now()
    let observed: GeneratorObservation | null = null
    const ended = (ending: GeneratorEnding, detail: string | null): void =>
      tell(input.onStep, { step: 'generator', generator: id, ending, detail, elapsedMs: Date.now() - began })
    const refused = (reason: string): GeneratedCommitOutcome => {
      ended('refused', reason)
      return { ok: false, reason }
    }
    const proof = proveDeterministicOutput(
      id,
      (path) => history.bytes(parent, path),
      input.scratchParent,
      input.impl,
      input.context?.(parent),
      paths,
      (observation) => {
        observed = observation
        input.recordObservation?.(observation)
      }
    )
    if (!proof.ok) return refused(proof.reason)
    const outside = [...proof.outputs.keys()].filter((path) => !paths.includes(path))
    if (outside.length > 0)
      return refused(
        `generator \`${id}\` writes ${outside.join(', ')}, which the default branch's configuration does not list`
      )
    const changed = [...proof.outputs].filter(([path, bytes]) => history.bytes(parent, path)?.equals(bytes) !== true)
    if (changed.length === 0) {
      const seen = observed as GeneratorObservation | null
      if (seen !== null && !seen.triggered) ended('nothing', seen.reason)
      else ended('current', null)
      continue
    }
    const changedPaths = changed.map(([path]) => path).sort()
    let dirty: string
    try {
      dirty = git(['status', '--porcelain', '-z', '--ignore-submodules=dirty', '--', ...changedPaths])
    } catch (err) {
      return refused(`the worktree status could not be read: ${err instanceof Error ? err.message : String(err)}`)
    }
    // A path a crash left already holding the generated bytes is committed
    // from the same proof; any other uncommitted content is the Developer's.
    const foreign = dirty
      .split('\0')
      .filter((entry) => entry.trim() !== '')
      .map((entry) => entry.slice(3))
      .filter((path) => {
        const mine = proof.outputs.get(path)
        const onDisk = (
          input.readFile ??
          ((p: string) => {
            try {
              return readFileSync(join(input.worktree, p))
            } catch {
              return null
            }
          })
        )(path)
        return mine === undefined || onDisk === null || !onDisk.equals(mine)
      })
    if (foreign.length > 0)
      return refused(
        `uncommitted changes at output path(s) ${foreign.join(', ')} are preserved; commit or discard them`
      )
    try {
      for (const [path, bytes] of changed) write(path, bytes)
      git(['add', '--', ...changedPaths])
      // The controller's own commit carries the controller's identity, so it never depends on a configured user, and
      // runs no repository hook: a hook that formats or rewrites staged files would change the generator's bytes. The
      // hooks folder is pointed at a path holding no hook for this one command only; the configuration is untouched.
      git([
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Vinaya Engine',
        '-c',
        'user.email=engine@vinaya.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--only',
        '-m',
        generatedCommitMessage(id, input.header),
        '--',
        ...changedPaths
      ])
    } catch (err) {
      try {
        git(['reset', '-q', 'HEAD', '--', ...changedPaths])
        git(['checkout', 'HEAD', '--', ...changedPaths])
      } catch {
        // The paths stay as written; the next call sees them as dirty and refuses, preserving them.
      }
      return refused(`the generated commit was refused: ${err instanceof Error ? err.message : String(err)}`)
    }
    const sha = git(['rev-parse', 'HEAD']).trim()
    const bad = badGeneratedCommit(git, history, sha, parent, changed)
    if (bad !== null) {
      const stuck = removeGeneratedCommit(git, history, input.worktree, parent, changedPaths)
      return refused(
        `generated-output refusal: the commit for generator \`${id}\` ${bad}${
          stuck === null ? '' : `; removing it failed and it stays on the branch: ${stuck}`
        }`
      )
    }
    committed = { sha, parent, generator: id, paths: changedPaths }
    pinned = sha
    input.recordEvidence(committed)
    ended('committed', sha)
  }
  return { ok: true, committed }
}

/** The header of the commit that puts a Developer's edit to generated output back; it carries no generated-output trailer. */
export const RESTORE_OUTPUTS_HEADER = 'Chore(engine): Put back edited controller-generated outputs'

export type RestoreGeneratedOutputsInput = {
  worktree: string
  /** The task branch's base: the merge base with the default branch's tip. */
  base: string
  /** The branch head the generators will run over. */
  head: string
  /** Every path the default branch's configuration declares as a generated output. */
  paths: readonly string[]
  history?: GeneratedOutputHistory
  git?: (args: string[]) => string
  /** `false` puts each path back in the worktree and the index and makes no commit: the caller's next commit holds it. */
  commit?: boolean
  /** The first line of the put-back commit; absent means `RESTORE_OUTPUTS_HEADER`. */
  header?: string
  /**
   * The controller's own record of the generated commits it made or proved. A path under the git hook folder takes
   * its content from a commit of this record or from the base, never from a commit known only by its trailer.
   */
  evidence?: readonly GeneratedOutputEvidence[]
}

export type RestoreGeneratedOutputsOutcome = { ok: true; restored: string[] } | { ok: false; reason: string }

/**
 * Drops a Developer's own edit to a declared generated output, committed or not, so the generator writes the path
 * from the content the generated commit's lineage starts at: the path's content at the base, or the content the
 * branch's last generated commit left there (a path the controller already regenerated is not a Developer edit).
 * The put-back is a new ordinary commit on the branch, never a history rewrite, and carries no generated-output
 * trailer, so it earns no exemption itself and the generated commit's verification is unchanged. A git hook runs at
 * the next commit or push, and anyone who commits can write a trailer, so a hook path is read only from a generated
 * commit the controller recorded.
 *
 * The scenario corpus is part hand-written: an edit that changes more than its digests and layout stays, the Surface judges it
 * like any other change, and the generator refreshes the digests over it.
 */
export function restoreGeneratedOutputs(input: RestoreGeneratedOutputsInput): RestoreGeneratedOutputsOutcome {
  const history = input.history ?? createGitHistory(input.worktree)
  const git =
    input.git ??
    ((args: string[]) =>
      execFileSync('git', args, { cwd: input.worktree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  const paths = [...new Set(input.paths)].sort()
  if (paths.length === 0) return { ok: true, restored: [] }
  const commits = history.listCommits(input.base, input.head)
  if (commits === null)
    return { ok: false, reason: `the commits between ${input.base} and ${input.head} could not be read` }
  // Written out here: this module is also loaded alone from scratch, with no local import beside it.
  const isGitHook = (path: string): boolean => path.toLowerCase().startsWith('.vinaya/hooks/')
  const recorded = (sha: string, path: string): boolean =>
    input.evidence?.some((entry) => entry.sha === sha && entry.paths.includes(path)) ?? false
  const sourceOf = (path: string): string => {
    for (const commit of [...commits].reverse()) {
      const parent = commit.parents[0]
      if (generatedCommitTrailer(commit.message) === null || parent === undefined) continue
      if (isGitHook(path) && !recorded(commit.sha, path)) continue
      if ((history.entry(commit.sha, path)?.oid ?? null) !== (history.entry(parent, path)?.oid ?? null))
        return commit.sha
    }
    return input.base
  }
  const listed = (out: string): boolean => out.split('\0').some((entry) => entry !== '')
  const restored: string[] = []
  try {
    for (const path of paths) {
      const source = sourceOf(path)
      // An index mark that tells git to skip the file would hide an edited hook from the comparison below.
      if (isGitHook(path) && listed(git(['ls-files', '-z', '--', path])))
        git(['update-index', '--no-assume-unchanged', '--no-skip-worktree', '--', path])
      const differs =
        listed(git(['diff', '--name-only', '-z', '--ignore-submodules=dirty', source, '--', path])) ||
        listed(git(['ls-files', '--others', '--exclude-standard', '-z', '--', path]))
      if (!differs) continue
      if (path === CORPUS_REL) {
        const before = history.bytes(source, path)
        const edited = join(input.worktree, path)
        if (
          before !== null &&
          existsSync(edited) &&
          corpusHandEdited(before.toString('utf8'), readFileSync(edited, 'utf8'))
        )
          continue
      }
      if (history.entry(source, path) !== null) {
        git(['restore', `--source=${source}`, '--staged', '--worktree', '--', path])
      } else {
        git(['rm', '-q', '-f', '--cached', '--ignore-unmatch', '--', path])
        rmSync(join(input.worktree, path), { force: true })
      }
      restored.push(path)
    }
    if (restored.length === 0 || input.commit === false) return { ok: true, restored }
    if (git(['status', '--porcelain', '-z', '--ignore-submodules=dirty', '--', ...restored]).trim() !== '') {
      // The controller's own identity and no repository hook, as for the generated commit itself.
      git([
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Vinaya Engine',
        '-c',
        'user.email=engine@vinaya.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--only',
        '-m',
        input.header ?? RESTORE_OUTPUTS_HEADER,
        '--',
        ...restored
      ])
    }
    return { ok: true, restored }
  } catch (err) {
    return {
      ok: false,
      reason: `a Developer edit at a generated output could not be put back: ${err instanceof Error ? err.message : String(err)}`
    }
  }
}

/** True when the first of `refs` that holds a `vinaya.config.json` lists `path` as an output of a built-in generator. */
export function trustedlyGenerated(cwd: string, refs: readonly string[], path: string): boolean {
  const history = createGitHistory(cwd)
  for (const ref of refs) {
    const text = history.bytes(ref, 'vinaya.config.json')
    if (text === null) continue
    const parsed = trustedGeneratedOutputs(text.toString('utf8'))
    return parsed !== null && parsed.ok && Object.values(parsed.value).some((paths) => paths?.includes(path))
  }
  return false
}

/** A program runner that never starts past `deadlineMs` and never runs beyond it; the refusal names the spent budget. */
function boundedProgram(
  run: NonNullable<GeneratorContext['runProgram']>,
  deadlineMs: number | undefined
): NonNullable<GeneratorContext['runProgram']> {
  if (deadlineMs === undefined) return run
  return (cwd, args, timeoutMs) => {
    const left = deadlineMs - Date.now()
    if (left <= 0) return { ok: false, output: 'the replay budget of the generated-output check is spent' }
    const result = run(cwd, args, Math.min(timeoutMs, left))
    return result.ok || Date.now() < deadlineMs
      ? result
      : { ok: false, output: `the replay budget of the generated-output check ran out: ${result.output.slice(-500)}` }
  }
}

/**
 * The verified generated paths of the branch checked out in `cwd`, measured
 * from its merge base with `baseRef` and judged by `baseRef`'s own
 * configuration. Any unreadable fact yields no exemption.
 */
export function verifyBranchGeneratedOutputs(input: {
  cwd: string
  baseRef: string
  head?: string
  evidence?: readonly GeneratedOutputEvidence[]
  scratchParent?: string
  /** Replaces the `bun` program a generator runs over an extracted tree; tests stand in for the installer and the package writer. */
  runProgram?: GeneratorContext['runProgram']
  /** The moment (epoch milliseconds) the replay must end by; a program started later, or running past it, is refused. */
  deadlineMs?: number
  /** Told how each generated commit's proof ended and how long it took. */
  onStep?: GeneratedOutputListener
}): VerifiedGeneratedOutputs {
  const none: VerifiedGeneratedOutputs = { exempt: new Set(), refusals: [] }
  const history = createGitHistory(input.cwd)
  const text = history.bytes(input.baseRef, 'vinaya.config.json')
  const parsed = trustedGeneratedOutputs(text === null ? null : text.toString('utf8'))
  if (parsed === null || !parsed.ok) return none
  const head = input.head ?? 'HEAD'
  // The generator that decides the exemption runs from this checkout; it is trusted only
  // when the branch left its code exactly as the default branch holds it. A registered output is generated, not
  // code, so it never counts as a change to code that lives in the same folder.
  const registered = new Set<string>(Object.values(parsed.value).flatMap((paths) => paths ?? []))
  const differing = history.changedPaths(head, input.baseRef)
  if (differing === null) return none
  const unchanged = (codePath: string): boolean =>
    !differing.some((path) => (path === codePath || path.startsWith(`${codePath}/`)) && !registered.has(path))
  if (!GENERATOR_CODE_PATHS.every(unchanged)) return none
  // Each generator also runs code only it uses; a branch that edited that earns no exemption for that
  // generator's output alone.
  const trusted: GeneratedOutputsConfig = {}
  for (const id of GENERATOR_ORDER) {
    const paths = parsed.value[id]
    if (paths && (GENERATOR_OWN_CODE_PATHS[id] ?? []).every(unchanged)) trusted[id] = paths
  }
  const mergeBase = mergeBaseOf(input.cwd, input.baseRef, head)
  if (mergeBase === null) return none
  return verifyGeneratedOutputs({
    base: mergeBase,
    head,
    config: trusted,
    history,
    context: (parent) => ({
      ...gitGeneratorContext(input.cwd, parent, mergeBase),
      ...(input.runProgram || input.deadlineMs !== undefined
        ? { runProgram: boundedProgram(input.runProgram ?? runBun, input.deadlineMs) }
        : {})
    }),
    ...(input.evidence ? { evidence: input.evidence } : {}),
    ...(input.scratchParent ? { scratchParent: input.scratchParent } : {}),
    ...(input.onStep ? { onStep: input.onStep } : {})
  })
}
