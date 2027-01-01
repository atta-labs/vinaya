/**
 * Discovers the `{ owner, repo }` for the current Brain repository.
 *
 * Resolution order:
 *   1. `VINAYA_REPO` env (`owner/repo`).
 *   2. `git remote get-url origin`, parsed against common GitHub URL shapes.
 *
 * Returns `null` when discovery fails — callers degrade gracefully (no PR
 * fetch, no live status), matching the no-token contract of the rest of the
 * forge adapter (`fetchForgeFacts`). Never throws.
 *
 * Caching distinguishes *deterministic* from *transient* outcomes: a parsed
 * `VINAYA_REPO`, and any outcome of a git-remote lookup that *succeeded* (even a
 * parsed `null` from an unrecognizable URL — deterministic, same every call),
 * are cached for the process lifetime. A git-remote lookup that *throws*
 * (timeout, spawn failure) is NOT cached — it returns `null` and warns, and
 * the next call retries. Otherwise one transient failure during a dev-server
 * startup burst would poison the cache for the whole process, making the Brain
 * render "No active tranches" indistinguishably from truth.
 *
 * The warning is the caller's to ask for: a caller passing `{ quiet: true }`
 * prints nothing when its lookup fails, every other caller warns. It is
 * decided per call, not inside the shared in-flight lookup, so a default
 * caller that joins a quiet caller's lookup still warns once, and a quiet
 * caller that joins a default caller's lookup prints nothing itself. A failed
 * lookup is warned about once, however many default callers share it.
 *
 * SERVER-ONLY. Pulls `node:child_process` to invoke `git`.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const systemEnv = {
  ...process.env,
  PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':')
}

export type RepoRef = { owner: string; repo: string }

/** Interpret the repository and host selected by `gh repo view --json nameWithOwner,url`. */
export function parseRepositoryTarget(output: string): { repo: string; host: string } {
  const view = JSON.parse(output) as { nameWithOwner: string; url: string }
  return { repo: view.nameWithOwner, host: new URL(view.url).hostname }
}

/** The `git remote get-url origin` invocation, injectable for tests. */
export type ResolveRepoExec = () => Promise<{ stdout: string }>

const defaultExec: ResolveRepoExec = () =>
  execFileAsync('git', ['remote', 'get-url', 'origin'], { env: systemEnv, timeout: 5000 })

/** The repository of the current checkout, independent of an ambient forge override. */
export async function resolveOriginRepo(exec: ResolveRepoExec = defaultExec): Promise<RepoRef | null> {
  try {
    return parseGitRemoteUrl((await exec()).stdout.trim())
  } catch {
    return null
  }
}

/** How one call wants a failed lookup reported. */
export type ResolveRepoOptions = {
  /** Print nothing when the git-remote lookup fails; the caller still gets `null`. */
  quiet?: boolean
}

/** One git-remote lookup's outcome, shared by every call that joins it: the repository, the failure's message when the lookup threw, and whether a caller has warned about it yet. */
type LookupOutcome = { repo: RepoRef | null; failure?: string; warned?: boolean }

let cached: RepoRef | null | undefined
let inflight: Promise<LookupOutcome> | undefined

/** Clears the module-level cache. Test-only seam so both the cached and the
 * retry branches can be exercised deterministically. */
export function resetResolveRepoCache(): void {
  cached = undefined
  inflight = undefined
}

export async function resolveRepo(
  exec: ResolveRepoExec = defaultExec,
  options: ResolveRepoOptions = {}
): Promise<RepoRef | null> {
  if (cached !== undefined) return cached

  const fromEnv = process.env.VINAYA_REPO
  if (fromEnv) {
    const parsed = parseOwnerRepo(fromEnv)
    if (parsed) {
      cached = parsed
      return cached
    }
  }

  inflight ??= (async (): Promise<LookupOutcome> => {
    try {
      const { stdout } = await exec()
      // Exec succeeded — the result is deterministic (same remote URL every
      // call), so cache it even when the URL is unparseable (`null`).
      cached = parseGitRemoteUrl(stdout.trim())
      return { repo: cached }
    } catch (err) {
      // Transient failure (timeout, spawn error). Do NOT cache — retry next call.
      return { repo: null, failure: err instanceof Error ? err.message : String(err) }
    } finally {
      inflight = undefined
    }
  })()

  // Each call decides its own warning, so joining another caller's lookup
  // neither silences this call nor makes a quiet call print. One failed
  // lookup still warns at most once, however many default callers share it.
  const outcome = await inflight
  if (outcome.failure !== undefined && options.quiet !== true && !outcome.warned) {
    outcome.warned = true
    console.warn(`[resolve-repo] resolveRepo: git remote lookup failed (will retry): ${outcome.failure}`)
  }
  return outcome.repo
}

function parseGitRemoteUrl(url: string): RepoRef | null {
  // git@github.com:owner/repo.git
  const ssh = url.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/)
  if (ssh?.[1] && ssh[2]) return { owner: ssh[1], repo: ssh[2] }

  // https://github.com/owner/repo(.git)
  const https = url.match(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/)
  if (https?.[1] && https[2]) return { owner: https[1], repo: https[2] }

  return null
}

function parseOwnerRepo(value: string): RepoRef | null {
  const match = value.match(/^([^/]+)\/(.+)$/)
  if (!match?.[1] || !match[2]) return null
  return { owner: match[1], repo: match[2] }
}
