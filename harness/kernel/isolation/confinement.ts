/**
 * The vendor-neutral inputs to a confined launch: the request and the
 * platform facts a vendor's confinement resolver reads, the Linux sandbox tool
 * check, the active Apple tools directory and the git-first `PATH` built from it,
 * bun's install cache, the Linux Unix-socket opt-in, the container boundary
 * rule, and the worker environment allowlist and builder. Nothing here names a
 * vendor's sandbox configuration; each vendor's own builder and resolver live
 * in that vendor's adapter (`harness/kernel/adapters/agents/claude-code/sandbox.ts`,
 * `harness/kernel/adapters/agents/codex/sandbox.ts`).
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { devToolsSocketRoot } from '../tools/dev-tools-registration.js'

/**
 * The variables that say where a language is installed. Each names a folder, not a secret, and is read from the
 * process that runs the task. Every list of variables that a task run hands to project commands reads this one; a
 * later language is one more name here.
 */
export const TOOLCHAIN_HOME_ENV_KEYS = ['JAVA_HOME'] as const

/** `sourceEnv`'s own `TOOLCHAIN_HOME_ENV_KEYS` values; a name that is not set there is absent. */
export function toolchainHomeEnv(
  sourceEnv: Readonly<Record<string, string | undefined>> = process.env
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of TOOLCHAIN_HOME_ENV_KEYS) {
    const value = sourceEnv[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

/** The same allowlist discipline `harness/kernel/gates/checks/runner.ts`'s `buildCheckEnv` already applies to a custom check's child — named here again, deliberately, rather than imported: this list is small enough that naming it twice costs less than making the isolation module depend on the check runner. `harness/kernel/isolation/isolation.md` §2 documents this precedent as the pattern this module extends to the Worker/Reviewer dispatch path. */
export const WORKER_ENV_ALLOWLIST_KEYS = [
  'PATH',
  'LANG',
  'HOME',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'TMPDIR',
  // Account names, not secrets — any process running as this user resolves
  // them. Claude Code's own Keychain lookup needs both, and without them
  // `claude -p` prints "Not logged in" even where a login exists.
  'USER',
  'LOGNAME',
  ...TOOLCHAIN_HOME_ENV_KEYS
] as const

/**
 * Builds a confined child's environment from an explicit allowlist —
 * `sourceEnv`'s own `WORKER_ENV_ALLOWLIST_KEYS` values, plus every entry in
 * `attribution` (dispatch's own `VINAYA_RUN_ID`/`VINAYA_ROLE`/`VINAYA_TASK`/
 * `VINAYA_ROUND` — the "scoped broker channel" a worker needs to
 * authenticate itself to `broker.ts`'s `authenticateWorkerInvocation`, see
 * that module's own doc) — NEVER `{ ...sourceEnv }`. This is the same
 * discipline `buildCheckEnv` already applies; `isolation.md` §1's Broker row
 * states the requirement generally: "every value the Broker hands through is
 * named, not spread." A value in `attribution` always wins over the same key
 * read from `sourceEnv`'s allowlist (there is no overlap today —
 * `VINAYA_*` names are not in `WORKER_ENV_ALLOWLIST_KEYS` — but a future
 * caller should not have to reason about which side wins).
 *
 * On the host, Claude Code's main process reads its own subscription login
 * outside the sandbox it applies to tool commands. Confined Codex dispatches
 * use the login copy in their staged `CODEX_HOME`. The launch environment
 * carries no credential value for either host route.
 */
export function buildWorkerEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  attribution: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const key of WORKER_ENV_ALLOWLIST_KEYS) {
    if (sourceEnv[key] !== undefined) env[key] = sourceEnv[key]
  }
  return { ...env, ...attribution }
}

/** The host facts container mode's boundary rule reads; a test passes fakes. */
export interface ContainerBoundaryProbe {
  platform(): NodeJS.Platform
  /** Whether `/.dockerenv`, the marker Docker writes into every container's root, exists. */
  dockerEnvPresent(): boolean
  /** Every directory under the driver-run dev-tools socket root (`devToolsSocketRoot`). */
  socketDirectories(): string[]
}

export const REAL_CONTAINER_BOUNDARY_PROBE: ContainerBoundaryProbe = {
  platform: () => process.platform,
  dockerEnvPresent: () => existsSync('/.dockerenv'),
  socketDirectories: () => {
    try {
      return readdirSync(devToolsSocketRoot()).map((name) => join(devToolsSocketRoot(), name))
    } catch {
      return []
    }
  }
}

/**
 * Why the container is not this dispatch's boundary, or `null` when it is.
 * An unattended Claude dispatch is refused unconfined so that its worker
 * cannot reach another task's driver-run socket; a container holding one task
 * has no such socket, so the container itself confines the worker. That holds
 * only when every condition does: the trial entry set container mode on the
 * dispatch (an environment variable never sets it), the process runs on
 * Linux with `/.dockerenv` present, and no driver-run socket directory exists
 * other than this dispatch's own (`ownSocketDir`, `null` when it has none).
 */
export function containerBoundaryRefusal(
  input: { containerMode: boolean; ownSocketDir: string | null },
  probe: ContainerBoundaryProbe = REAL_CONTAINER_BOUNDARY_PROBE
): string | null {
  if (!input.containerMode) return 'container mode was not set by the trial entry'
  const platform = probe.platform()
  if (platform !== 'linux') return `container mode needs Linux, and this process runs on ${platform}`
  if (!probe.dockerEnvPresent()) return 'container mode needs /.dockerenv, which is absent'
  const others = probe.socketDirectories().filter((dir) => dir !== input.ownSocketDir)
  if (others.length > 0)
    return `another driver-run socket directory exists (${others.join(', ')}), so this dispatch is not the only task in the container`
  return null
}

/**
 * O1: the active Apple developer directory behind macOS's Command Line Tools
 * shims. `/usr/bin/git` (and every other `/usr/bin` developer-tool stub) is a
 * thin `xcrun` shim that dlopen's `/Library/Developer/CommandLineTools/usr/lib/libxcrun.dylib`
 * and re-execs the real tool from UNDER this directory — so a confined role
 * granted `/usr/bin` exec but not this directory crashes before `git` ever
 * runs with "xcrun: error: unable to load libxcrun (… file system sandbox
 * blocked open())". Resolved fresh from `xcode-select -p` at every launch
 * (never one hardcoded path — a host may point it at full Xcode or at the
 * Command Line Tools), `realpath`'d, and returned only when it actually
 * exists. `null` off darwin, or when `xcode-select` is absent, errors, or
 * names a missing path — the profile then simply grants nothing extra, the
 * same best-effort posture every other optional grant in this module takes.
 */
export function resolveRealDeveloperDir(): string | null {
  if (process.platform !== 'darwin') return null
  try {
    const out = execFileSync('xcode-select', ['-p'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return out.length > 0 && existsSync(out) ? realpathSync(out) : null
  } catch {
    return null
  }
}

/**
 * O2: `<developerDir>/usr/bin` — the directory `resolveRealDeveloperDir`'s
 * own doc comment names as where the REAL `git` (and every other `/usr/bin`
 * developer-tool stub's real target) actually lives on the declared
 * supported host. `null` when there is no developer dir to derive one from.
 */
function developerBinDir(developerDir: string | null): string | null {
  return developerDir ? join(developerDir, 'usr', 'bin') : null
}

/**
 * O2: both vendor adapters' confined child can already read+exec
 * `developerDir` (Claude's native sandbox leaves reads open everywhere
 * except the named credential files) — but that alone does not make a bare `git` invocation
 * USE the real binary there: PATH
 * order decides which `git` a plain exec resolves, and the real host's
 * ambient PATH still lists `/usr/bin` (the `xcrun` shim) ahead of it. The
 * shim itself still execs fine under either grant, but on first use it
 * `dlopen`s `libxcrun.dylib` and writes an `xcrun` cache under the user's
 * real temp folder — a write outside the worktree/scratch directory either
 * confinement grants, found live on 2026-10-01 and again on 2026-10-03 (this
 * task's own Boundary). Prepending `developerBinDir(developerDir)` to
 * `sourceEnv.PATH` makes a bare `git` resolve the real binary FIRST, so the
 * shim is never reached at all. `undefined`/unchanged when there is nothing
 * to prepend (off darwin, or `xcode-select` unresolved) — the same
 * best-effort posture every other optional grant in this module already
 * takes for a missing `git`/`bun`/developer dir.
 */
export function resolveGitFirstPath(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  developerDir: string | null
): string | undefined {
  const bin = developerBinDir(developerDir)
  if (!bin) return sourceEnv.PATH
  return sourceEnv.PATH ? `${bin}:${sourceEnv.PATH}` : bin
}

/**
 * Principal ruling (round 4): a live Mac probe found `bun install
 * --frozen-lockfile` failing under BOTH agents' sandboxes with "bun is
 * unable to write files to tempdir: EPERM" — `bun install` writes its
 * package cache under the operator's real home (`bun pm cache`), a path
 * neither `buildClaudeSandboxSettings`'s `allowWrite` nor
 * `addCodexWritableDirs`'s roots ever named. Resolved live, so this never grants a guessed path on a host where the
 * cache actually lives somewhere `bun pm cache` itself would report
 * differently (`BUN_INSTALL`, a non-default XDG layout). Falls back to
 * bun's own documented default (`~/.bun/install/cache`) only when the
 * command itself is unavailable — never `null`: every writable-root caller
 * here needs a path to add, not an absence to skip.
 */
export function resolveBunInstallCacheDir(): string {
  try {
    const out = execFileSync('bun', ['pm', 'cache'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (out.length > 0) return realpathSync(out)
  } catch {
    // Falls through to the documented default below.
  }
  const fallback = join(homedir(), '.bun', 'install', 'cache')
  try {
    return realpathSync(fallback)
  } catch {
    return fallback
  }
}

export type LinuxSandboxToolDeps = {
  /** `true` when `bin` resolves on `PATH` — the real implementation shells out to `which`; injectable so the missing-tool fallback is provable without uninstalling anything on the test host. */
  commandExists: (bin: string) => boolean
}

function realCommandExists(bin: string): boolean {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export const REAL_LINUX_SANDBOX_TOOL_DEPS: LinuxSandboxToolDeps = { commandExists: realCommandExists }

export type LinuxSandboxToolCheck = {
  readonly available: boolean
  readonly missing: readonly string[]
}

/** Which of `tools` this host is missing, if any — `available` is `true` only when none is. Each vendor's own sandbox names its own tool list and passes it. Never installs anything; a missing tool is reported, not remedied (Principal ruling, 2026-10-02). */
export function checkLinuxSandboxTools(
  tools: readonly string[],
  deps: LinuxSandboxToolDeps = REAL_LINUX_SANDBOX_TOOL_DEPS
): LinuxSandboxToolCheck {
  const missing = tools.filter((tool) => !deps.commandExists(tool))
  return { available: missing.length === 0, missing }
}

export type ConfinementRequest = {
  readonly role: string
  /** A plain string, never `AgentVendor` — that type lives in `dispatch.ts`, which imports this module, and importing it back here would cycle. */
  readonly agent: string
  readonly worktreeDir: string
  readonly scratchDir: string
  readonly allowedHosts: readonly string[]
  /**
   * Directories outside the worktree this dispatch was told to write into —
   * a reviewer's own output directory (`dispatch.ts`'s `extraWritableDirs`).
   * Granted to the sandbox's commands as well as to its file tools, so the
   * directory the reviewer's prompt names is writable whichever tool writes
   * it. Absent or empty adds nothing.
   */
  readonly extraWritableDirs?: readonly string[]
  /**
   * Controller-owned directories no command of this dispatch may write — the
   * task's required-source store among them. Claude's sandbox names them in
   * `filesystem.denyWrite`, which holds inside any wider write grant; Codex
   * has no write-deny list, so the dispatch instead refuses when one of its
   * writable roots would reach them (`controllerStoreReachableBy`).
   */
  readonly controllerOwnedDirs?: readonly string[]
}

export type ConfinementPlatformDeps = {
  readonly platform: NodeJS.Platform
  readonly linuxTools: LinuxSandboxToolCheck
  /** O2: the active Apple developer directory (`resolveRealDeveloperDir`) — injectable so a non-Mac test host can assert the PATH-prepend/read-grant behavior without a real `xcode-select`. `null` off darwin or when unresolved, exactly like every other optional grant in this module. */
  readonly developerDir: string | null
  /** `linuxUnixSocketFilterOptIn`'s answer for this host. Omitted reads as `false`. */
  readonly unixSocketFilterOptIn?: boolean
}

/**
 * The host-level switch that lets Claude Code run on a Linux host whose
 * kernel refuses the sandbox's Unix-socket seccomp step. Read from the
 * driver's own process environment, never from repository configuration, so
 * one host's trade-off never reaches another machine through a commit.
 */
export const LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV = 'VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS'

/**
 * Every env file Bun could load into `process.env` from the working directory
 * on its own, so a committed one could otherwise set the opt-in: `.env`,
 * `.env.local`, and the per-mode pair for each mode Bun picks from `NODE_ENV`
 * (including `development`, its choice when `NODE_ENV` is unset, and `test`
 * under its test runner), plus any other `.env*` file the directory holds.
 * Wider than what one run loads, never narrower.
 */
function bunAutoloadedEnvFiles(env: NodeJS.ProcessEnv, listed: readonly string[]): string[] {
  const modes = new Set(['development', 'production', 'test', ...(env.NODE_ENV ? [env.NODE_ENV] : [])])
  const named = ['.env', '.env.local', ...[...modes].flatMap((mode) => [`.env.${mode}`, `.env.${mode}.local`])]
  return [...new Set([...named, ...listed.filter((name) => /^\.env(\..+)?$/.test(name))])]
}

export type UnixSocketOptInDeps = {
  readonly env: NodeJS.ProcessEnv
  readonly platform: NodeJS.Platform
  readonly cwd: string
  /** The file's text, or `null` when it does not exist or cannot be read. */
  readonly readFile: (path: string) => string | null
  /** The directory's entry names, `[]` when it cannot be listed. Omitted lists the real directory. */
  readonly listDir?: (dir: string) => string[]
}

function listDirOrEmpty(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function readFileOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/**
 * `true` only on Linux, only when the variable is exactly `1`, and only when
 * no env file Bun would load from the working directory names it — a
 * repository's own `.env` never turns the filter off. Never `true` on macOS.
 */
export function linuxUnixSocketFilterOptIn(
  deps: UnixSocketOptInDeps = {
    env: process.env,
    platform: process.platform,
    cwd: process.cwd(),
    readFile: readFileOrNull
  }
): boolean {
  if (deps.platform !== 'linux') return false
  if (deps.env[LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV] !== '1') return false
  const assignment = new RegExp(`^\\s*(?:export\\s+)?${LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV}\\s*=`, 'm')
  const files = bunAutoloadedEnvFiles(deps.env, (deps.listDir ?? listDirOrEmpty)(deps.cwd))
  return !files.some((file) => assignment.test(deps.readFile(join(deps.cwd, file)) ?? ''))
}
