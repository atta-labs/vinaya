import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { runRealCodexPluginInstall } from './hooks-plugin.js'

/** The operator's Codex subscription login: `$CODEX_HOME/auth.json` when CODEX_HOME is set, else `~/.codex/auth.json`. */
export function operatorCodexAuthPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir()
): string {
  return join(env.CODEX_HOME || join(home, '.codex'), 'auth.json')
}

/** The directory that login is in: what a Codex program that reads it is given as its `CODEX_HOME`. */
export function codexLoginDirectory(env: Readonly<Record<string, string | undefined>>, home: string): string {
  return dirname(operatorCodexAuthPath(env, home))
}

/**
 * Copies the person's Codex subscription login into `codexHome`, the
 * generated directory an agent's CODEX_HOME names, as `auth.json` with mode
 * 0600. It is a copy, never a symlink, so nothing the agent writes reaches the
 * operator's own login. With no login to copy it throws, naming the path;
 * there is no API-key route.
 */
export function stageCodexAuth(
  codexHome: string,
  options: { env?: Readonly<Record<string, string | undefined>>; home?: string } = {}
): string {
  const source = operatorCodexAuthPath(options.env, options.home)
  if (!existsSync(source))
    throw new Error(
      `no Codex subscription login found at ${source}. Sign in as the operator with \`codex login\`, then run again (an API key is never used).`
    )
  mkdirSync(codexHome, { recursive: true, mode: 0o700 })
  // An existing directory keeps its mode under mkdirSync; the login copy's home is owner-only either way.
  chmodSync(codexHome, 0o700)
  const target = join(codexHome, 'auth.json')
  if (target === source) return target
  writeFileSync(target, readFileSync(source), { mode: 0o600 })
  chmodSync(target, 0o600)
  return target
}

const CODEX_AUTH_FILE_NAME = 'auth.json'

/**
 * The environment the Codex login resolver reads when a caller passes none:
 * empty, so the login is read from `.codex` under the caller's home and
 * never from a `CODEX_HOME` the process environment happens to carry.
 */
const NO_ENVIRONMENT: Readonly<Record<string, string | undefined>> = Object.freeze({})
/** The macOS Keychain service name Codex keeps its cached session under. */
export const CODEX_KEYCHAIN_SERVICE = 'Codex Auth'

function accessTokenFromCodexAuth(raw: string | null): string | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as { tokens?: { access_token?: unknown } }
    return typeof parsed.tokens?.access_token === 'string' && parsed.tokens.access_token.length > 0
      ? parsed.tokens.access_token
      : null
  } catch {
    return null
  }
}

/** The Keychain account Codex files a `CODEX_HOME`'s session under. */
export function codexKeychainAccount(codexHome: string): string {
  let canonical = codexHome
  try {
    canonical = realpathSync(codexHome)
  } catch {
    // Codex uses the unresolved path when CODEX_HOME does not exist yet.
  }
  return `cli|${createHash('sha256').update(canonical).digest('hex').slice(0, 16)}`
}

/** Trusted-controller-only read of Codex's macOS credential-store session. */
function readRealCodexKeychainCredential(codexHome: string): string | null {
  if (process.platform !== 'darwin') return null
  try {
    return execFileSync(
      '/usr/bin/security',
      ['find-generic-password', '-s', CODEX_KEYCHAIN_SERVICE, '-a', codexKeychainAccount(codexHome), '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000, maxBuffer: 1024 * 1024 }
    ).trim()
  } catch {
    return null
  }
}

/**
 * Resolves the operator's subscription access token for the Harbor Codex
 * recipe. Harbor uses it to bootstrap the container login. A confined host
 * dispatch copies the operator's auth.json into its staged CODEX_HOME.
 */
export function resolveCodexAccessToken(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  realHome: string,
  readFile: (path: string) => string | null = readRealOAuthCredentialFile,
  readKeychain: (codexHome: string) => string | null = readRealCodexKeychainCredential
): string | null {
  if (sourceEnv.CODEX_ACCESS_TOKEN) return sourceEnv.CODEX_ACCESS_TOKEN
  const codexHome = sourceEnv.CODEX_HOME ?? join(realHome, '.codex')
  return (
    accessTokenFromCodexAuth(readFile(join(codexHome, CODEX_AUTH_FILE_NAME))) ??
    accessTokenFromCodexAuth(readKeychain(codexHome))
  )
}

/** Reads a cached Codex login file for the token resolver and returns null on any I/O error. */
function readRealOAuthCredentialFile(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

export const CODEX_POLICY_RULES_FILE = 'vinaya-machine-state.rules'

/**
 * The machine-state execpolicy floor must ride EVERY Codex dispatch, the way
 * a Claude dispatch's `permissions.deny` rides `--settings` on every run —
 * not only inside the worker-isolation boundary. The Codex confinement
 * stages a run-scoped `CODEX_HOME` (with the rules) only when that boundary
 * runs (`opts.unattended && requireIsolation`); this stages the equivalent for
 * a Codex dispatch that runs WITHOUT it — an attended start (an unattended
 * Codex start requires the boundary and refuses where it is unavailable) — so the child discovers the same floor either way.
 *
 * The Codex home read here is the directory holding the login the kernel's
 * one Codex login resolver (`adapters/agents/codex/auth.ts`) returns for
 * the caller's `env` and `realHome`: the directory `CODEX_HOME` names in that
 * `env` when it is set, else `.codex` under `realHome`. The process
 * environment is never read here: with no `env` passed, the login is read
 * from `.codex` under `realHome`, so a caller staging from a made-up home
 * never reaches a real login. A caller staging from the real home passes its
 * own environment. Below, `~/.codex` stands for that directory.
 *
 * `targetDir` becomes a home that symlinks every entry of the operator's real
 * `~/.codex` (its `auth.json`, `config.toml`, plugins, sessions — so
 * authentication, configuration and `exec resume` behave exactly as an
 * unstaged run against `~/.codex` would) EXCEPT `rules`, which becomes a real
 * directory carrying the operator's own rules (symlinked through) plus this
 * run's machine-state floor. Most-restrictive-wins in Codex's own layering, so
 * a forbidding rule here only ever tightens.
 *
 * Returns `null` when that directory holds no login file to re-home from (with `CODEX_HOME` set, the login under `realHome` is never
 * read in its place) — a keychain-only login is keyed by the home PATH and cannot be re-pointed,
 * so the caller leaves `CODEX_HOME` alone and logs the floor as unstaged rather
 * than breaking authentication. Never writes the operator's real `~/.codex`;
 * it only reads it and symlinks into `targetDir`.
 *
 * Verified live against `codex-cli 0.152.1`: a SYMLINKED `auth.json`
 * authenticates identically to a real one (both reach the API with the token,
 * failing only on the token's own validity), and a `.rules` file under
 * `<CODEX_HOME>/rules/` is loaded at startup (a malformed one errors before the
 * turn).
 *
 * When the caller names `sandboxConfigToml`, `auth.json` and `config.toml`
 * are excluded from the generic symlink-through loop:
 *
 * - `auth.json` is copied into the staged home so a token refresh there
 *   cannot write back to the operator's own login file.
 * - `config.toml` is this run's OWN generated content (`sandboxConfigToml` —
 *   `buildCodexSandboxConfigToml`, below) instead of the operator's real
 *   file (symlinked through, pre-O1): a resumed `codex exec resume` accepts
 *   no `--sandbox` flag at all, so `sandbox_mode`/`sandbox_workspace_write.
 *   network_access`/`features.network_proxy` must come from the CODEX_HOME
 *   this call stages, read identically by a fresh start and a resumed one —
 *   symlinking the operator's own config.toml through would leave both
 *   reading whatever (or nothing) the operator happens to have configured,
 *   never this task's own policy.
 *
 * Omitted (every pre-O1 caller — an attended Codex dispatch, which this task
 * does not confine): both files are symlinked through exactly as before,
 * byte-for-byte the pre-existing behavior.
 */
export function stageCodexPolicyHome(input: {
  targetDir: string
  realHome: string
  execpolicyRules: string
  sandboxConfigToml?: string
  env?: Readonly<Record<string, string | undefined>>
}): { codexHome: string } | null {
  const loginPath = operatorCodexAuthPath(input.env ?? NO_ENVIRONMENT, input.realHome)
  const operatorHome = dirname(loginPath)
  if (!existsSync(loginPath)) return null
  try {
    mkdirSync(input.targetDir, { recursive: true, mode: 0o700 })
    // Idempotent across a resumed turn that reuses the same run-scoped path:
    // clear any prior contents before re-staging.
    for (const entry of readdirSync(input.targetDir)) {
      rmSync(join(input.targetDir, entry), { recursive: true, force: true })
    }
    if (input.sandboxConfigToml !== undefined) {
      // O4: a confined run's own CODEX_HOME holds ONLY these two files plus
      // the `rules` directory below — no OTHER entry of the operator's real
      // `~/.codex` (an installed plugin, a cached session, `instructions.md`)
      // is symlinked into it, so nothing this run writes under `targetDir`
      // can ever reach back into the operator's own `~/.codex` through a
      // shared inode. `auth.json` is a real COPY (O7's own reasoning, above);
      // `config.toml` is this run's own generated content, never the
      // operator's file.
      writeFileSync(join(input.targetDir, CODEX_AUTH_FILE_NAME), readFileSync(loginPath), { mode: 0o600 })
      writeFileSync(join(input.targetDir, 'config.toml'), input.sandboxConfigToml, { mode: 0o600 })
    } else {
      // Pre-O1, attended-only path (this task does not confine it, Boundary):
      // every operator `~/.codex` entry symlinked through unchanged,
      // `auth.json`/`config.toml` included — byte-for-byte the behavior
      // every caller before O1 already got.
      for (const entry of readdirSync(operatorHome)) {
        if (entry === 'rules') continue
        symlinkSync(join(operatorHome, entry), join(input.targetDir, entry))
      }
    }
    const scopedRules = join(input.targetDir, 'rules')
    mkdirSync(scopedRules, { recursive: true, mode: 0o700 })
    const operatorRules = join(operatorHome, 'rules')
    if (existsSync(operatorRules)) {
      for (const entry of readdirSync(operatorRules)) {
        if (entry === CODEX_POLICY_RULES_FILE) continue
        symlinkSync(join(operatorRules, entry), join(scopedRules, entry))
      }
    }
    writeFileSync(join(scopedRules, CODEX_POLICY_RULES_FILE), input.execpolicyRules, { mode: 0o600 })
    return { codexHome: input.targetDir }
  } catch {
    return null
  }
}

/**
 * Refreshes the login copy in an already-staged Codex home when the operator's
 * own login is newer than the copy, so a re-login by the
 * operator reaches the next dispatch of a task whose home was staged earlier.
 * Only modification times are compared; the file is copied as bytes and never
 * parsed. The copy is written to a sibling file and renamed over the staged
 * one, so the staged home never shares an inode with the operator's file or
 * with another home, and nothing is ever written back to the operator's home.
 * The login compared and copied is the file the kernel's one Codex login
 * resolver returns for the caller's `env` (none passed: an empty one) and
 * `realHome`, the same path `stageCodexPolicyHome` copies from: `auth.json` in the directory
 * `CODEX_HOME` names when it is set, else in `.codex` under `realHome`, never
 * both. Returns `true` when the copy was replaced.
 */
export function refreshStagedCodexLogin(input: {
  realHome: string
  codexHome: string
  env?: Readonly<Record<string, string | undefined>>
}): boolean {
  const loginPath = operatorCodexAuthPath(input.env ?? NO_ENVIRONMENT, input.realHome)
  const stagedAuthPath = join(input.codexHome, CODEX_AUTH_FILE_NAME)
  const tempPath = `${stagedAuthPath}.refresh-${process.pid}`
  try {
    if (statSync(loginPath).mtimeMs <= statSync(stagedAuthPath).mtimeMs) return false
    writeFileSync(tempPath, readFileSync(loginPath), { mode: 0o600 })
    renameSync(tempPath, stagedAuthPath)
    return true
  } catch {
    // The staged copy stays as it was; the next dispatch compares again. The
    // sibling is removed so no second copy of the login outlives the attempt.
    try {
      rmSync(tempPath, { force: true })
    } catch {}
    return false
  }
}

/**
 * The reuse decision for a task's persistent Codex home: when `codexHome`
 * already carries a staged login, refreshes that copy against the operator's
 * own login (`refreshStagedCodexLogin`) and returns `codexHome` for reuse;
 * `null` when nothing is staged there yet and a fresh stage is due. `env` is
 * passed through to the refresh unchanged.
 */
export function reuseStagedCodexHome(input: {
  realHome: string
  codexHome: string
  env?: Readonly<Record<string, string | undefined>>
}): string | null {
  if (!existsSync(join(input.codexHome, CODEX_AUTH_FILE_NAME))) return null
  refreshStagedCodexLogin(input)
  return input.codexHome
}

export type CodexAuthPreflightResult = { ok: true } | { ok: false; reason: string }

/**
 * Proves usability with a fixed, read-only, ephemeral vendor request outside
 * the adopter repository. A revoked or expired session refuses before the
 * developer loop, and the hard timeout keeps the preflight bounded.
 */
export function runRealCodexAuthPreflight(input: {
  binaryPath: string
  codexHome: string
  cwd: string
  realHome: string
}): CodexAuthPreflightResult {
  try {
    execFileSync(
      input.binaryPath,
      [
        'exec',
        '--ephemeral',
        '--sandbox',
        'read-only',
        '--ignore-user-config',
        '--ignore-rules',
        '--skip-git-repo-check',
        '--json',
        'Respond exactly OK without using tools.'
      ],
      {
        cwd: input.cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 45_000,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          LANG: process.env.LANG,
          HOME: input.realHome,
          TMPDIR: input.cwd,
          CODEX_HOME: input.codexHome
        }
      }
    )
    return { ok: true }
  } catch (error) {
    const e = error as { killed?: boolean; signal?: string; status?: number | null }
    if (e.killed || e.signal === 'SIGTERM') return { ok: false, reason: 'timed out after 45 seconds' }
    return { ok: false, reason: `Codex rejected the staged ChatGPT session (exit ${e.status ?? 'unknown'})` }
  }
}

export type CodexDispatchDeps = {
  runCodexAuthPreflight: (input: {
    binaryPath: string
    codexHome: string
    cwd: string
    realHome: string
  }) => CodexAuthPreflightResult
  runCodexPluginInstall: (input: {
    binaryPath: string
    codexHome: string
    marketplaceDir: string
  }) => { ok: true } | { ok: false; reason: string }
}

export const REAL_CODEX_DISPATCH_DEPS: CodexDispatchDeps = {
  runCodexAuthPreflight: runRealCodexAuthPreflight,
  runCodexPluginInstall: runRealCodexPluginInstall
}
