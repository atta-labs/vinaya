import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { z } from 'zod'
import type { GlobalOnlyKey } from '../schema/process-config-section.js'

// Reading the configuration file: the repository-local file found by walking
// up from the working directory, the machine-wide file, the local override
// file, and the trust-anchor read of the repository's default-branch copy.
// Generic over the composed schema — the process's composition creates one
// loader for its schema and names its own files and messages.

const execFileAsync = promisify(execFile)

/** Plumbing (`git rev-parse`/`git hash-object`) is expected instant; a hang past this is a stuck or hostile `git`, never a slow legitimate answer. */
export const GIT_IDENTITY_TIMEOUT_MS = 5_000

/** A test seam for the trust-anchor read: returns the file's content base64-encoded, as the forge contents API does. */
export type TrustAnchorFetcher = () => string

/** How long the asynchronous trust-anchor fetch may take before its child is killed. */
export const TRUST_ANCHOR_FETCH_TIMEOUT_MS = 10_000

/** The default branch's configuration as read: parsed, absent, or not to be had, with why. */
export type TrustAnchorRead<Config> =
  | { kind: 'config'; config: Config }
  | { kind: 'missing' }
  | { kind: 'unreadable'; reason: string }

export type ConfigLoadResult<Config> = { ok: true; config: Config | null } | { ok: false; path: string; error: string }

/** A configuration file that exists and cannot be used. It is never read as an absent file, which takes the defaults. */
export class InvalidConfigError extends Error {
  constructor(
    message: string,
    readonly path: string,
    readonly detail: string
  ) {
    super(message)
    this.name = 'InvalidConfigError'
  }
}

/** Everything that varies from one process's configuration to another's. */
export type ConfigLoaderOptions<Schema extends z.ZodTypeAny> = {
  schema: Schema
  /** The repository-local file's name, e.g. at the repository root. */
  localFileName: string
  /** The machine-wide home folder; the machine-wide file is `globalFileName` inside it. */
  homeDir: string
  globalFileName: string
  /** Keys stripped from the machine-wide file, in the order they are checked. */
  globalOnlyKeys: readonly GlobalOnlyKey<z.infer<Schema>>[]
  /** The one line an invalid file is refused with. */
  invalidMessage(path: string, detail: string): string
  /** Whether this process may read an invalid file as absent — only a program that repairs or reports on it. */
  toleratesInvalid?(): boolean
  /** The line a swallowed trust-anchor read failure prints, `why` naming the failure. */
  trustAnchorFallbackWarning(why: string): string
  /** The environment variable naming the pre-merge probe ref (`resolveCiTrustAnchorProbeRef`). */
  probeRefVariable: string
}

/** The first line of an error's message — what a warning quotes, so a multi-line `execFileSync` dump never floods the log. */
export function firstLine(err: unknown): string {
  return (err as Error)?.message?.split('\n')[0] ?? 'unknown error'
}

/**
 * Is this failure "the file is not on the default branch"? It inspects the
 * whole error and its `stderr`, never only the first line: `execFileSync`'s
 * message line 1 is "Command failed: <command>", and the forge's 404 text sits
 * below it.
 */
export function isMissingFileError(err: unknown): boolean {
  const stderr = (err as { stderr?: Buffer | string })?.stderr
  const haystack = [
    (err as Error)?.message ?? '',
    typeof stderr === 'string' ? stderr : (stderr?.toString() ?? '')
  ].join('\n')
  return /\b404\b|not found/i.test(haystack)
}

/**
 * Why a fetch failed, in one line: the forge client's own first stderr line
 * when it wrote one, else the message's first line.
 */
export function fetchFailureReason(err: unknown): string {
  const stderr = (err as { stderr?: Buffer | string })?.stderr
  const text = (typeof stderr === 'string' ? stderr : (stderr?.toString() ?? '')).trim()
  return text.split('\n')[0]?.trim() || firstLine(err)
}

/** What both trust-anchor fetchers throw when no repository identity resolves. */
export const NO_TRUST_ANCHOR_REPO_MESSAGE = 'could not resolve repo identity for the trust-anchor read'

function trustAnchorRepoFromRunner(): string | null {
  const fromRunner = process.env.GITHUB_REPOSITORY?.trim()
  return fromRunner ? wellFormedRepoSlug(fromRunner) : null
}

/**
 * Repository identity for the trust-anchor read. Order is load-bearing: the
 * Actions runner's own `GITHUB_REPOSITORY` first, the `origin` remote only as
 * a local fallback. The content is read from the forge's server-side state;
 * only this identity comes from the job's own environment.
 */
export function trustAnchorRepo(): string | null {
  const fromRunner = trustAnchorRepoFromRunner()
  if (fromRunner) return fromRunner
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return repoSlugFromRemoteUrl(url)
  } catch {
    return null
  }
}

/** `trustAnchorRepo`, without ever blocking the event loop — the `origin` fallback runs as an async child. */
export async function trustAnchorRepoAsync(): Promise<string | null> {
  const fromRunner = trustAnchorRepoFromRunner()
  if (fromRunner) return fromRunner
  try {
    const { stdout } = await execFileAsync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf-8',
      // The child dies with the deadline, not only the promise: a hung git left
      // running would hold the event loop open and delay the process's exit.
      timeout: 10_000,
      killSignal: 'SIGKILL'
    })
    return repoSlugFromRemoteUrl(stdout)
  } catch {
    return null
  }
}

/**
 * The pre-merge probe ref, or `null`. Inside one continuous-integration job —
 * the probe variable (`probeRefVariable`, named by the process) set,
 * `GITHUB_ACTIONS === 'true'` and no forge credential present — both
 * trust-anchor fetchers read the file from this local ref instead of the
 * default branch, so the pull request's configuration stands in for the
 * default branch's. The three facts coincide nowhere else: a run that decides
 * merge authority always carries a credential.
 */
export function resolveCiTrustAnchorProbeRef(env: NodeJS.ProcessEnv, probeRefVariable: string): string | null {
  const ref = env[probeRefVariable]?.trim()
  if (!ref) return null
  if (env.GITHUB_ACTIONS !== 'true') return null
  if ((env.GH_TOKEN ?? '').length > 0 || (env.GITHUB_TOKEN ?? '').length > 0) return null
  return ref
}

/**
 * This repository's git common directory — the one directory every worktree
 * of a repository shares — canonicalized so two paths to it compare equal.
 * `null` on any failure, which callers treat as "identity unknown".
 */
export function gitCommonDir(cwd: string = process.cwd()): string | null {
  try {
    const raw = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_IDENTITY_TIMEOUT_MS
    }).trim()
    if (!raw) return null
    return realpathSync(resolve(cwd, raw))
  } catch {
    return null
  }
}

function gitAbsoluteDir(cwd: string): string | null {
  try {
    const raw = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_IDENTITY_TIMEOUT_MS
    }).trim()
    return raw ? realpathSync(raw) : null
  } catch {
    return null
  }
}

function flattenKeys(value: unknown, prefix: string, out: string[]): void {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flattenKeys(v, prefix ? `${prefix}.${k}` : k, out)
  } else if (prefix) {
    out.push(prefix)
  }
}

/** Where a local override file lies, and whether the command looking for it runs in a linked worktree. */
export type LocalOverrideLocation = { path: string; root: string; linkedWorktree: boolean }

/**
 * Finds a local override file, or `null` when there is none to speak of: a
 * suppressing environment variable is set, the repository has no primary
 * working tree, or the file is missing or a symlink. The file is looked up at
 * the primary checkout's root (the parent of the git common directory), never
 * by walking up. A linked worktree finds it too, and says so.
 */
export function locateLocalOverrideFile(
  options: Pick<LocalOverrideOptions, 'fileName' | 'suppressedBy'>,
  cwd: string = process.cwd()
): LocalOverrideLocation | null {
  if (options.suppressedBy.some((name) => process.env[name])) return null
  const common = gitCommonDir(cwd)
  if (!common || basename(common) !== '.git') return null
  const root = dirname(common)
  const path = join(root, options.fileName)
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(path)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return null
  // A linked worktree has its own git dir, distinct from the shared common dir.
  return { path, root, linkedWorktree: gitAbsoluteDir(cwd) !== common }
}

/**
 * Whether git tracks `fileName` at `root`, in any spelling of its case. Only
 * git's own "no such path" answer means untracked: any other failure counts as
 * tracked, so a question left unanswered never lets the file in.
 */
export function isTrackedByGit(root: string, fileName: string): boolean {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', `:(top,icase)${fileName}`], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_IDENTITY_TIMEOUT_MS
    })
    return true
  } catch (err) {
    return (err as { status?: number }).status !== 1
  }
}

/** A personal file that can only add a stop: its object, or why nothing in it can be trusted. */
export type StopFile = { path: string } & ({ raw: Record<string, unknown> } | { unusable: string })

/**
 * The git common directory as the folders themselves record it, for when git cannot be asked: `null` outside a
 * repository. A record that cannot be read throws.
 */
function commonDirOnDisk(cwd: string): string | null {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const dotGit = join(dir, '.git')
    if (!existsSync(dotGit)) {
      if (dir === dirname(dir)) return null
      continue
    }
    if (lstatSync(dotGit).isDirectory()) return realpathSync(dotGit)
    // A linked worktree or a separate git folder: a `gitdir:` line, and for a worktree a `commondir` beside it.
    const gitDir = resolve(
      dir,
      readFileSync(dotGit, 'utf-8')
        .replace(/^gitdir:/, '')
        .trim()
    )
    const shared = join(gitDir, 'commondir')
    return realpathSync(existsSync(shared) ? resolve(gitDir, readFileSync(shared, 'utf-8').trim()) : gitDir)
  }
}

/**
 * The primary checkout's root as the folders themselves record it, spawning nothing: `null` outside a repository, in
 * one without a primary working tree, or when the record cannot be read.
 */
export function primaryRootOnDisk(cwd: string = process.cwd()): string | null {
  try {
    const common = commonDirOnDisk(cwd)
    return common !== null && basename(common) === '.git' ? dirname(common) : null
  } catch {
    return null
  }
}

/**
 * Reads the file at the primary checkout's root for a caller whose every doubt is a stop, or `null` when there is no
 * file and no place for one (no repository, or one without a primary checkout). No environment variable and no linked
 * worktree turns it off. A file that cannot be read, is no JSON object, is a link or is tracked by git is `unusable`.
 */
export function readStopFile(fileName: string, cwd: string = process.cwd()): StopFile | null {
  let common: string | null
  try {
    common = gitCommonDir(cwd) ?? commonDirOnDisk(cwd)
  } catch {
    return { path: fileName, unusable: 'the primary checkout could not be found' }
  }
  if (common === null) return null
  if (basename(common) !== '.git') return null
  const root = dirname(common)
  const path = join(root, fileName)
  let text: string
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return { path, unusable: 'it is a link' }
    if (!stat.isFile()) return { path, unusable: 'it is not a regular file' }
    if (isTrackedByGit(root, fileName)) return { path, unusable: 'git tracks it, or could not say that it does not' }
    text = readFileSync(path, 'utf-8')
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    return { path, unusable: `it cannot be read (${code ?? 'unknown error'})` }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { path, unusable: 'it is not valid JSON' }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { path, unusable: 'it is not a JSON object' }
  return { path, raw: raw as Record<string, unknown> }
}

/** A local override file's object and every dotted key in it. Invalid JSON or a non-object throws. */
export function parseLocalOverrideFile(
  fileName: string,
  path: string
): { raw: Record<string, unknown>; keys: string[] } {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'))
  } catch (err) {
    throw new Error(`${fileName}: invalid JSON — ${(err as Error).message}`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${fileName}: must be a JSON object — fix the file, this never falls back to a default.`)
  }
  const keys: string[] = []
  flattenKeys(raw, '', keys)
  return { raw: raw as Record<string, unknown>, keys }
}

/** A local override file that was honoured: its path, its parsed object, and the dotted keys outside the allowlist. */
export type LocalOverrideFile = { path: string; raw: Record<string, unknown>; ignoredKeys: string[] }

export type LocalOverrideOptions = {
  fileName: string
  /** The only dotted keys the file may set; any other is ignored with one warning. */
  overridableKeys: readonly string[]
  /** Environment variables whose presence turns the override off for this process. */
  suppressedBy: readonly string[]
}

const emittedLocalOverrideWarnings = new Set<string>()

/**
 * Reads a local override file, or returns `null` when none is honoured: none
 * is found (`locateLocalOverrideFile`), or the working directory is inside a
 * linked worktree. Invalid JSON or a non-object throws; keys outside the
 * allowlist are ignored with one warning naming them, except those `silenced`
 * claims, which the caller reports in its own words. Validating the allowed
 * values is the caller's.
 */
export function readLocalOverrideFile(
  options: LocalOverrideOptions,
  cwd: string = process.cwd(),
  silenced: (key: string) => boolean = () => false,
  quiet = false
): LocalOverrideFile | null {
  const found = locateLocalOverrideFile(options, cwd)
  if (!found || found.linkedWorktree) return null
  const { path } = found
  const { raw, keys } = parseLocalOverrideFile(options.fileName, path)
  const ignoredKeys = keys.filter((k) => !options.overridableKeys.includes(k))
  const named = ignoredKeys.filter((k) => !silenced(k))
  if (named.length > 0 && !quiet) {
    const message = `${path} may only set ${options.overridableKeys.join(', ')} — ignoring ${named.join(', ')}`
    if (!emittedLocalOverrideWarnings.has(message)) {
      emittedLocalOverrideWarnings.add(message)
      console.error(`⚠ ${message}`)
    }
  }
  return { path, raw, ignoredKeys }
}

/** `path: message` per failing key, joined by `; ` — the detail both loaders report. */
export function schemaIssueDetail(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
}

/**
 * Replaces the file at `path` in one step: the text is written beside it and renamed over, so a write that stops
 * halfway leaves the old file whole. A linked file stays a link, and an existing file keeps its mode.
 */
function replaceFile(path: string, text: string): void {
  const old = statSync(path, { throwIfNoEntry: false })
  const target = old ? realpathSync(path) : path
  const temporary = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(temporary, text, { encoding: 'utf-8', flag: 'wx', flush: true })
    if (old) chmodSync(temporary, old.mode)
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/** One process's configuration loader, bound to its schema and its files. */
export function createConfigLoader<Schema extends z.ZodTypeAny>(options: ConfigLoaderOptions<Schema>) {
  type Config = z.infer<Schema>
  const { schema, localFileName, homeDir } = options
  const globalConfigPath = join(homeDir, options.globalFileName)

  /**
   * Walk up from the working directory looking for the local file; `null` if
   * none. The walk never crosses the enclosing repository's own root (`.git`
   * is a folder in a primary checkout, a gitlink file in a linked worktree), so
   * a file planted in a world-writable ancestor never registers commands for a
   * repository below it. Outside any repository it reaches the filesystem root.
   */
  function findLocalConfig(cwd: string = process.cwd()): string | null {
    let dir = resolve(cwd)
    while (true) {
      const candidate = join(dir, localFileName)
      if (existsSync(candidate)) return candidate
      if (existsSync(join(dir, '.git'))) return null
      const parent = dirname(dir)
      if (parent === dir) return null
      dir = parent
    }
  }

  /** The active file: the repository-local one, else the machine-wide one, else `null`. */
  function configPath(): string | null {
    const local = findLocalConfig()
    if (local) return local
    if (existsSync(globalConfigPath)) return globalConfigPath
    return null
  }

  /** The folder holding the repository-local file, or `null` when none resolves. */
  function repoLocalConfigDir(): string | null {
    const local = findLocalConfig()
    return local ? dirname(local) : null
  }

  // Each distinct warning prints at most once per process, however many load
  // sites one command reaches.
  const emittedGlobalKeyWarnings = new Set<string>()
  function warnGlobalKeyIgnoredOnce(message: string): void {
    if (emittedGlobalKeyWarnings.has(message)) return
    emittedGlobalKeyWarnings.add(message)
    console.error(`⚠ ${message}`)
  }

  /** Strips every global-only key the machine-wide file set, each with its warning; a repository-local file is returned unchanged. */
  function stripGlobalOnlyKeys(config: Config, path: string): Config {
    if (path !== globalConfigPath) return config
    let result = config
    for (const rule of options.globalOnlyKeys) {
      if (rule.present(result)) {
        warnGlobalKeyIgnoredOnce(rule.warning(path))
        result = { ...result, [rule.key]: undefined }
      }
    }
    return result
  }

  /** The file at `path`, parsed and validated, or why it cannot be used. */
  function readFileAt(path: string): { ok: true; config: Config } | { ok: false; error: string } {
    let text: string
    try {
      text = readFileSync(path, 'utf-8')
    } catch (err) {
      return { ok: false, error: `unreadable: ${(err as Error).message}` }
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (err) {
      return { ok: false, error: `invalid JSON: ${(err as Error).message}` }
    }
    const parsed = schema.safeParse(raw)
    return parsed.success ? { ok: true, config: parsed.data } : { ok: false, error: schemaIssueDetail(parsed.error) }
  }

  /** Why the file at `path` cannot be used, or `null` when it can, or when there is none. */
  function fileProblem(path: string): string | null {
    if (!existsSync(path)) return null
    const read = readFileAt(path)
    return read.ok ? null : read.error
  }

  /**
   * The active file, parsed — `null` when there is none. An invalid one throws `InvalidConfigError`, so no caller
   * takes it for an absent file; a process that tolerates it (`toleratesInvalid`) reads `null`.
   */
  function loadConfig(): Config | null {
    const path = configPath()
    if (!path) return null
    const read = readFileAt(path)
    if (read.ok) return stripGlobalOnlyKeys(read.config, path)
    if (options.toleratesInvalid?.()) return null
    throw new InvalidConfigError(options.invalidMessage(path, read.error), path, read.error)
  }

  /** `loadConfig`'s resolution, returning a parse or validation failure to the caller instead of throwing it. */
  function loadConfigChecked(scope?: 'repo-local'): ConfigLoadResult<Config> {
    const path = scope === 'repo-local' ? findLocalConfig() : configPath()
    if (!path) return { ok: true, config: null }
    const read = readFileAt(path)
    return read.ok
      ? { ok: true, config: stripGlobalOnlyKeys(read.config, path) }
      : { ok: false, path, error: read.error }
  }

  /** The repository-root file's parsed value at `repoRoot`, or `null` on any read or parse failure — never the walking lookup. */
  function readRepoConfig(repoRoot: string): Config | null {
    const p = join(repoRoot, localFileName)
    if (!existsSync(p)) return null
    try {
      return schema.parse(JSON.parse(readFileSync(p, 'utf-8')))
    } catch {
      return null
    }
  }

  /** Writes the configuration to `<repoRoot or cwd>/<localFileName>` or to the machine-wide file. */
  function writeConfig(scope: 'local' | 'global', config: Config, repoRoot?: string): void {
    let targetPath: string
    if (scope === 'local') {
      const base = repoRoot ?? process.cwd()
      targetPath = join(base, localFileName)
    } else {
      if (!existsSync(homeDir)) {
        mkdirSync(homeDir, { recursive: true })
      }
      targetPath = globalConfigPath
    }
    replaceFile(targetPath, JSON.stringify(config, null, 2))
  }

  // ── The trust-anchor read ────────────────────────────────────────────────

  /** The repository's own file at `ref`, base64-encoded as the forge contents API returns it. `git show` reads a committed blob, never the working tree. */
  function readTrustAnchorConfigAtRef(ref: string): string {
    const raw = execFileSync('git', ['show', `${ref}:${localFileName}`], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10_000
    })
    return Buffer.from(raw, 'utf-8').toString('base64')
  }

  /**
   * Reads the file from the repository's default branch through the forge API,
   * with no `ref`, so the forge picks the default branch from server-side
   * settings. A local copy's bytes are returned only when the forge answers
   * that they are the file it holds (`readDefaultBranchFile`, below); the
   * pre-merge
   * probe is the one read of local git without that answer, inert outside its
   * one job.
   */
  function fetchTrustAnchorConfig(): string {
    const probeRef = resolveCiTrustAnchorProbeRef(process.env, options.probeRefVariable)
    if (probeRef) return readTrustAnchorConfigAtRef(probeRef)
    const repo = trustAnchorRepo()
    if (!repo) throw new Error(NO_TRUST_ANCHOR_REPO_MESSAGE)
    return readDefaultBranchFile(repo, localFileName)
  }

  /**
   * `fetchTrustAnchorConfig`'s async twin — the same read, as an async child
   * that never blocks the event loop, ended after
   * `TRUST_ANCHOR_FETCH_TIMEOUT_MS`.
   */
  async function fetchTrustAnchorConfigAsync(): Promise<string> {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Reject first, so the deadline's words are the failure and not the killed child's.
        reject(new Error(`the read did not answer within ${TRUST_ANCHOR_FETCH_TIMEOUT_MS / 1000} seconds`))
        // Kills the running child with `SIGKILL`, so a hung or unauthenticated client is not left holding the event
        // loop open, and starts no other.
        abort.abort()
      }, TRUST_ANCHOR_FETCH_TIMEOUT_MS)
    })
    const read = async (): Promise<string> => {
      const probeRef = resolveCiTrustAnchorProbeRef(process.env, options.probeRefVariable)
      if (probeRef) {
        const { stdout } = await execFileAsync('git', ['show', `${probeRef}:${localFileName}`], {
          encoding: 'utf-8',
          env: process.env,
          signal: abort.signal,
          killSignal: 'SIGKILL'
        })
        return Buffer.from(stdout, 'utf-8').toString('base64')
      }
      const repo = await trustAnchorRepoAsync()
      if (!repo) throw new Error(NO_TRUST_ANCHOR_REPO_MESSAGE)
      return readDefaultBranchFileAsync(repo, localFileName, { signal: abort.signal })
    }
    try {
      return await Promise.race([read(), expired])
    } finally {
      clearTimeout(timer)
    }
  }

  // The fallback line goes to standard output, never standard error: a check's
  // standard error is its check-error channel, where a plain line reads as a
  // malformed check.
  function warnTrustAnchorFallback(why: string): void {
    process.stdout.write(options.trustAnchorFallbackWarning(why))
  }

  // A missing file is silent: a default branch with no file yet is an ordinary state.
  function trustAnchorFetchFailed(err: unknown, warn: (why: string) => void = warnTrustAnchorFallback): null {
    if (!isMissingFileError(err)) warn(firstLine(err))
    return null
  }

  /** Base64 file content to a parsed configuration, or `null` — empty, unreadable as JSON, or outside the schema — with `warn` naming why. */
  function parseTrustAnchorContent(
    content: string,
    warn: (why: string) => void = warnTrustAnchorFallback
  ): Config | null {
    const base64 = content.trim()
    if (!base64) return null
    try {
      const raw = Buffer.from(base64, 'base64').toString('utf-8')
      const parsed = schema.safeParse(JSON.parse(raw))
      if (parsed.success) return parsed.data
      warn('it did not satisfy the config schema')
      return null
    } catch {
      warn('it was not readable as JSON')
      return null
    }
  }

  /**
   * The default branch's file per the forge's own API, never the checkout.
   * Every failure returns `null`, which each resolver turns into its own
   * built-in default — never into trusting unreviewed content. `fetcher` is
   * injectable for tests only.
   */
  function loadTrustAnchorConfig(
    fetcher: TrustAnchorFetcher = fetchTrustAnchorConfig,
    loadOptions: { quiet?: boolean } = {}
  ): Config | null {
    const warn = loadOptions.quiet ? () => {} : warnTrustAnchorFallback
    let base64: string
    try {
      base64 = fetcher()
    } catch (err) {
      return trustAnchorFetchFailed(err, warn)
    }
    return parseTrustAnchorContent(base64, warn)
  }

  // Set when the last `loadTrustAnchorConfigOrThrow` found a file it could not use; read and cleared by
  // `takeUnusableTrustAnchor`.
  let unusableTrustAnchor = false

  /**
   * `loadTrustAnchorConfig`, but a genuine read failure — anything other than
   * the file being absent — is thrown rather than swallowed into defaults. A
   * missing file, or a present one that parses to no usable value, is `null`;
   * the second is told apart through `takeUnusableTrustAnchor`.
   */
  function loadTrustAnchorConfigOrThrow(fetcher: TrustAnchorFetcher = fetchTrustAnchorConfig): Config | null {
    unusableTrustAnchor = false
    let base64: string
    try {
      base64 = fetcher()
    } catch (err) {
      if (isMissingFileError(err)) return null
      throw new Error(`could not read the trust-anchor config from the default branch: ${firstLine(err)}`)
    }
    return parseTrustAnchorContent(base64, (why) => {
      unusableTrustAnchor = true
      warnTrustAnchorFallback(why)
    })
  }

  /** Whether the last throwing read found a file it could not use, asked once. */
  function takeUnusableTrustAnchor(): boolean {
    const unusable = unusableTrustAnchor
    unusableTrustAnchor = false
    return unusable
  }

  /**
   * The default branch's file, telling a failed read from a repository without
   * the file, for a caller that must not take one for the other. Parsed by the
   * same rules as the other readers; prints nothing.
   */
  async function loadTrustAnchorConfigRead(
    fetcher: () => Promise<string> = fetchTrustAnchorConfigAsync
  ): Promise<TrustAnchorRead<Config>> {
    let base64: string
    try {
      base64 = await fetcher()
    } catch (err) {
      // A client that could not be started answered nothing, though its message may say "not found".
      const started = (err as { code?: unknown }).code !== 'ENOENT'
      if (started && isMissingFileError(err)) return { kind: 'missing' }
      return { kind: 'unreadable', reason: fetchFailureReason(err) }
    }
    let unusable = ''
    const config = parseTrustAnchorContent(base64, (why) => {
      unusable = why
    })
    if (unusable) return { kind: 'unreadable', reason: unusable }
    return config === null ? { kind: 'missing' } : { kind: 'config', config }
  }

  /** `loadTrustAnchorConfig` for a caller that must never block the event loop. Same fetch, same fallbacks, same warnings. */
  async function loadTrustAnchorConfigAsync(
    fetcher: () => Promise<string> = fetchTrustAnchorConfigAsync,
    loadOptions: { quiet?: boolean } = {}
  ): Promise<Config | null> {
    const warn = loadOptions.quiet ? () => {} : warnTrustAnchorFallback
    let base64: string
    try {
      base64 = await fetcher()
    } catch (err) {
      return trustAnchorFetchFailed(err, warn)
    }
    return parseTrustAnchorContent(base64, warn)
  }

  return {
    homeDir,
    globalConfigPath,
    localFileName,
    configPath,
    findLocalConfig,
    fileProblem,
    repoLocalConfigDir,
    loadConfig,
    loadConfigChecked,
    readRepoConfig,
    writeConfig,
    fetchTrustAnchorConfig,
    fetchTrustAnchorConfigAsync,
    parseTrustAnchorContent,
    loadTrustAnchorConfig,
    loadTrustAnchorConfigOrThrow,
    takeUnusableTrustAnchor,
    loadTrustAnchorConfigRead,
    loadTrustAnchorConfigAsync
  }
}

export type ConfigLoader<Config> = {
  homeDir: string
  globalConfigPath: string
  localFileName: string
  configPath(): string | null
  findLocalConfig(cwd?: string): string | null
  fileProblem(path: string): string | null
  repoLocalConfigDir(): string | null
  loadConfig(): Config | null
  loadConfigChecked(scope?: 'repo-local'): ConfigLoadResult<Config>
  readRepoConfig(repoRoot: string): Config | null
  writeConfig(scope: 'local' | 'global', config: Config, repoRoot?: string): void
  fetchTrustAnchorConfig: TrustAnchorFetcher
  /** `fetchTrustAnchorConfig` for a caller that can wait; rejects where that one throws. */
  fetchTrustAnchorConfigAsync: () => Promise<string>
  parseTrustAnchorContent(content: string, warn?: (why: string) => void): Config | null
  loadTrustAnchorConfig(fetcher?: TrustAnchorFetcher, options?: { quiet?: boolean }): Config | null
  loadTrustAnchorConfigOrThrow(fetcher?: TrustAnchorFetcher): Config | null
  takeUnusableTrustAnchor(): boolean
  loadTrustAnchorConfigRead(fetcher?: () => Promise<string>): Promise<TrustAnchorRead<Config>>
  loadTrustAnchorConfigAsync(fetcher?: () => Promise<string>, options?: { quiet?: boolean }): Promise<Config | null>
}

// Reading one file of the repository's default branch without downloading what
// this computer already holds. The forge is always asked; the local copy only
// names what to ask about. Its git blob fingerprint, computed from the very
// bytes that would be returned, goes out as `If-None-Match`, and the copy is
// used only when the answer is 304 with that same fingerprint.

/** How long one local git question may take; one that does not answer means "no copy". */
const GIT_TIMEOUT_MS = 5_000

const MAX_ANSWER_BYTES = 4 * 1024 * 1024

export type DefaultBranchReadOptions = {
  /** The folder of the repository asked about; the working directory when absent. */
  cwd?: string
}

/** One child process the read asks its driver for. `git` output is taken as bytes, the forge client's as text. */
type Step = { program: 'git' | 'gh'; args: string[] }

type Steps<Result> = Generator<Step, Result, Buffer | string>

/** `owner/name`, or `null` for any other shape — a crafted remote must not land on another contents endpoint. */
export function wellFormedRepoSlug(slug: string): string | null {
  return /^[^/\s]+\/[^/\s]+$/.test(slug) ? slug : null
}

/** The repository a GitHub remote URL names, or `null`. */
export function repoSlugFromRemoteUrl(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/)
  return m?.[1] && m[2] ? wellFormedRepoSlug(`${m[1]}/${m[2]}`) : null
}

/** Git's own fingerprint of a file's content, which the forge sends as that file's `ETag`. */
function blobFingerprint(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

function* git(...args: string[]): Steps<Buffer> {
  return (yield { program: 'git', args }) as Buffer
}

/**
 * The one local copy to ask about: the file at `refs/remotes/origin/HEAD`, else
 * the one in the checkout's root. `null` when there is none, when `repo` is not
 * the folder's `origin`, or when git cannot say.
 */
function* localCopy(repo: string, path: string, cwd: string): Steps<Buffer | null> {
  try {
    const origin = repoSlugFromRemoteUrl((yield* git('remote', 'get-url', 'origin')).toString('utf-8'))
    if (origin?.toLowerCase() !== repo.toLowerCase()) return null
    try {
      return yield* git('show', `refs/remotes/origin/HEAD:${path}`)
    } catch {
      const root = (yield* git('rev-parse', '--show-toplevel')).toString('utf-8').replace(/\r?\n$/, '')
      if (!root) return null
      const file = join(root, path)
      // A regular file only: reading a pipe or a device could block.
      return statSync(file).isFile() ? readFileSync(file) : null
    }
  } catch {
    return null
  }
}

type Answer = { status: number; etag: string | null; body: string }

/** What `gh api --include` printed — status line, headers, an empty line, the body — or `null` for anything else. */
function parseAnswer(output: unknown): Answer | null {
  const text = typeof output === 'string' ? output : Buffer.isBuffer(output) ? output.toString('utf-8') : ''
  const end = text.match(/\r?\n\r?\n/)
  const head = (end ? text.slice(0, end.index) : text).split(/\r?\n/)
  const status = head[0]?.match(/^HTTP\/[\d.]+ (\d{3})\b/)?.[1]
  if (!status) return null
  const etag = head.map((line) => line.match(/^etag:\s*(?:W\/)?"([^"]*)"\s*$/i)?.[1]).find(Boolean) ?? null
  return { status: Number(status), etag, body: end ? text.slice((end.index ?? 0) + end[0].length) : '' }
}

function isUnchanged(answer: Answer | null, fingerprint: string): boolean {
  return answer?.status === 304 && answer.etag === fingerprint
}

/** The base64 `content` of a whole-file answer, or `null` when the body holds none. */
function contentOf(body: string): string | null {
  try {
    const content = (JSON.parse(body) as { content?: unknown } | null)?.content
    return typeof content === 'string' && content !== '' ? content : null
  } catch {
    return null
  }
}

/** The whole read, for both drivers: the conditional request when there is a copy, else the plain one. */
function* defaultBranchFile(repo: string, path: string, cwd: string): Steps<string> {
  const endpoint = `repos/${repo}/contents/${path}`
  const copy = yield* localCopy(repo, path, cwd)
  if (copy !== null) {
    const fingerprint = blobFingerprint(copy)
    try {
      const args = ['api', endpoint, '--include', '-H', `If-None-Match: "${fingerprint}"`]
      const answer = parseAnswer(yield { program: 'gh', args })
      if (isUnchanged(answer, fingerprint)) return copy.toString('base64')
      const content = answer?.status === 200 ? contentOf(answer.body) : null
      if (content !== null) return content
    } catch (err) {
      // The client ends with an error on a 304; its answer is still on the error.
      if (isUnchanged(parseAnswer((err as { stdout?: unknown }).stdout), fingerprint)) return copy.toString('base64')
    }
  }
  // Every other answer: the plain request, so each result and failure reads as the forge client words it.
  return (yield { program: 'gh', args: ['api', endpoint, '--jq', '.content'] }) as string
}

/**
 * The file `path` of `repo`'s default branch, base64-encoded as the forge
 * contents API gives it; throws as the forge client does. `timeout` bounds the
 * whole read, whose child is then killed.
 */
export function readDefaultBranchFile(
  repo: string,
  path: string,
  options: DefaultBranchReadOptions & { timeout?: number } = {}
): string {
  const cwd = options.cwd ?? process.cwd()
  const deadline = options.timeout === undefined ? null : Date.now() + options.timeout
  const steps = defaultBranchFile(repo, path, cwd)
  let failure: unknown
  let next = steps.next()
  while (!next.done) {
    const { program, args } = next.value
    const left = deadline === null ? null : deadline - Date.now()
    if (left !== null && left <= 0) throw failure ?? new Error(`spawnSync ${program} ETIMEDOUT`)
    let output: Buffer | string
    try {
      output =
        program === 'git'
          ? execFileSync('git', args, {
              cwd,
              stdio: ['ignore', 'pipe', 'pipe'],
              timeout: Math.min(GIT_TIMEOUT_MS, left ?? GIT_TIMEOUT_MS),
              killSignal: 'SIGKILL',
              env: process.env
            })
          : execFileSync('gh', args, {
              encoding: 'utf-8',
              stdio: ['ignore', 'pipe', 'pipe'],
              maxBuffer: MAX_ANSWER_BYTES,
              env: process.env,
              ...(left === null ? {} : { timeout: left, killSignal: 'SIGKILL' as const })
            })
    } catch (err) {
      failure = err
      next = steps.throw(err)
      continue
    }
    next = steps.next(output)
  }
  return next.value
}

/**
 * `readDefaultBranchFile` without ever blocking on a child process. Aborting
 * `signal` kills the running child and starts no other.
 */
export async function readDefaultBranchFileAsync(
  repo: string,
  path: string,
  options: DefaultBranchReadOptions & { signal?: AbortSignal } = {}
): Promise<string> {
  const cwd = options.cwd ?? process.cwd()
  const { signal } = options
  const steps = defaultBranchFile(repo, path, cwd)
  let next = steps.next()
  while (!next.done) {
    const { program, args } = next.value
    signal?.throwIfAborted()
    let output: Buffer | string
    try {
      const shared = { signal, killSignal: 'SIGKILL' as const, env: process.env }
      output =
        program === 'git'
          ? (await execFileAsync('git', args, { ...shared, cwd, encoding: 'buffer', timeout: GIT_TIMEOUT_MS })).stdout
          : (await execFileAsync('gh', args, { ...shared, encoding: 'utf-8', maxBuffer: MAX_ANSWER_BYTES })).stdout
    } catch (err) {
      next = steps.throw(err)
      continue
    }
    next = steps.next(output)
  }
  return next.value
}
