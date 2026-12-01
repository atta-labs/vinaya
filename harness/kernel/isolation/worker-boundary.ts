/**
 * Wires an unattended `dispatchRole` launch (`dispatch.ts`, O1) to the
 * OS-level confinement `harness/kernel/isolation/isolation.md` specifies and
 * `harness/kernel/isolation/isolation-probe.ts` proves — the surface that
 * probe leaves to its callers.
 *
 * Deliberately does NOT import `harness/kernel/isolation/isolation-probe.ts`: that
 * directory is a dev-only script tree, excluded from the published package
 * (`apps/cli/package.json`'s `files` array ships `dist` only, never
 * `scripts`) — importing it from `src/lib` would resolve fine in this
 * monorepo checkout but throw at runtime for anyone running the published
 * `vinaya` binary. Confinement itself is each vendor's own sandbox
 * (`resolveClaudeConfinement`/`resolveCodexConfinement` below); no hand-built
 * profile is written here.
 */

import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve as resolvePath, sep } from 'node:path'
import { CREDENTIAL_HOME_ROUTES } from '../adapters/agents/claude-code/settings.js'
import { devToolsSocketRoot } from '../tools/dev-tools-registration.js'
import { sourceReceiptsPath, sourceStoreDir } from '../source-manifest.js'
import { resolveGitDir } from '../connectors/git/git-dirs.js'
import {
  checkLinuxSandboxTools,
  type ConfinementPlatformDeps,
  type ConfinementRequest,
  linuxUnixSocketFilterOptIn,
  resolveBunInstallCacheDir,
  resolveGitFirstPath,
  resolveRealDeveloperDir
} from './confinement.js'
import {
  SANDBOX_PROBE_MARKER,
  SANDBOX_PROBE_TIMEOUT_MS,
  type SandboxProbeResult,
  type SandboxProbeRun,
  type SandboxProbeRunner,
  runRealSandboxProbe
} from './sandbox-probe.js'

/** O3: the subpaths, relative to a task's own worktree, Claude's own configuration lives at — the Developer's `.mcp.json` registration and its own `.claude/` directory (commands, hooks, settings). */
export const CLAUDE_OWN_CONFIG_SUBPATHS = ['.claude', '.mcp.json'] as const

/** O3: the subpaths, relative to a task's own worktree, Codex's own configuration lives at — its `.codex/` directory and the `.agents/` tree this repo's own skill/plugin emitters write into. */
export const CODEX_OWN_CONFIG_SUBPATHS = ['.codex', '.agents'] as const

/** `CLAUDE_OWN_CONFIG_SUBPATHS`/`CODEX_OWN_CONFIG_SUBPATHS` for the named agent, or `[]` for a vendor with no agent-native configuration path of its own. */
export function agentOwnConfigSubpaths(agent: string): readonly string[] {
  if (agent === 'claude') return CLAUDE_OWN_CONFIG_SUBPATHS
  if (agent === 'codex') return CODEX_OWN_CONFIG_SUBPATHS
  return []
}

/**
 * The configuration paths a Surface entry can open for the named agent: only
 * its configuration DIRECTORIES (`.claude` for Claude, `.codex` and `.agents`
 * for Codex). `.mcp.json` is a file and Surface entries are directories, so it
 * never opens.
 */
export function agentOwnConfigDirs(agent: string): readonly string[] {
  return agentOwnConfigSubpaths(agent).filter((rel) => !rel.endsWith('.json'))
}

/**
 * The ABSOLUTE paths, inside `worktreeDir`, a Developer dispatch keeps
 * write-denied: every one of this agent's own configuration paths, always.
 * A task's Surface never shrinks this list; the paths it opens are carved out
 * of it separately (`resolveOpenedAgentConfigPaths`), so a Surface naming
 * `.claude/rules` opens that folder while `.claude/settings.json`,
 * `.claude/hooks` and `.mcp.json` stay denied.
 */
export function agentConfigProtectedSubpaths(worktreeDir: string, agent: string): string[] {
  return agentOwnConfigSubpaths(agent).map((rel) => join(worktreeDir, rel))
}

/**
 * One configuration directory a task's Surface opens, relative to the
 * worktree: `path` is the entry's literal path (a configuration directory or
 * a folder inside one); `createIfMissing` is true when the entry ended in
 * `/**`, the only form that names a directory the task may create.
 */
export type OpenedAgentConfigEntry = { path: string; createIfMissing: boolean }

/**
 * Resolves the configuration directories a task's Surface opened into the
 * absolute, real paths both agents receive — Claude as the write-access
 * scope's `openedSubpaths`, Codex as extra writable roots. Runs in the
 * driver, before the dispatch, outside any sandbox.
 *
 * Fails closed per entry: an entry opens nothing when any component of it
 * inside the worktree is a symbolic link, when an existing component is not
 * a directory, or when its real path (for a missing directory, its deepest
 * existing ancestor's real path) differs from the worktree's own real path
 * joined with the same literal path. All of that is checked before any
 * directory is created. A missing directory is created only when its entry
 * ended in `/**`; a missing entry without that tail opens nothing. Never
 * creates a file.
 */
export function resolveOpenedAgentConfigPaths(
  worktreeDir: string,
  entries: readonly OpenedAgentConfigEntry[]
): string[] {
  if (entries.length === 0) return []
  let worktreeReal: string
  try {
    worktreeReal = realpathSync(worktreeDir)
  } catch {
    return []
  }
  const opened: string[] = []
  for (const entry of entries) {
    const segments = entry.path.split('/')
    if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) continue
    let existing = 0
    let refused = false
    for (const seg of segments) {
      const candidate = join(worktreeDir, ...segments.slice(0, existing), seg)
      let stat: ReturnType<typeof lstatSync>
      try {
        stat = lstatSync(candidate)
      } catch {
        break
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        refused = true
        break
      }
      existing++
    }
    if (refused) continue
    const ancestorRel = segments.slice(0, existing)
    try {
      if (realpathSync(join(worktreeDir, ...ancestorRel)) !== join(worktreeReal, ...ancestorRel)) continue
    } catch {
      continue
    }
    const target = join(worktreeReal, ...segments)
    if (existing < segments.length) {
      if (!entry.createIfMissing) continue
      try {
        mkdirSync(target, { recursive: true })
        // Re-check after creating: nothing on the path may have become a
        // symbolic link between the check above and the creation.
        if (realpathSync(target) !== target || lstatSync(target).isSymbolicLink()) continue
      } catch {
        continue
      }
    }
    opened.push(target)
  }
  return [...new Set(opened)]
}

// --- O1/O2/O5: the provider-neutral confinement interface -------------------

/**
 * Linux hosts: Claude Code's own sandbox needs `bubblewrap` (`bwrap`) to
 * build its mount/pid namespace and `socat` to bridge its outbound network
 * proxy into it — confirmed live against the installed binary (2.1.197,
 * `grep -a` over its own strings: `"bubblewrap (bwrap) not installed"`,
 * `sta(){let{seccompConfig:t,bwrapPath:n,socatPath:r}=e??{}...`). Named here,
 * once, so `resolveClaudeConfinement` can name missing requirements and
 * `dispatchRole` can refuse before spawning an unattended worker. Vinaya
 * never installs either tool on the operator's behalf.
 */
export const LINUX_CLAUDE_SANDBOX_TOOLS = ['bwrap', 'socat'] as const

/**
 * O3: the fixed set of network destinations this list ever names — GitHub
 * (what the Developer's own `git fetch`/`gh pr`/`issue` read calls reach,
 * though O2 now also excludes those from the sandbox outright rather than
 * relying on this allowlist for them), the package registry the repository
 * installs from (`bun install`), and the agent vendor's own API host
 * (`api.anthropic.com`) — named here even though Claude Code's own MAIN
 * process reaches the model runtime unconfined (it is not inside its own
 * sandbox, only the tools it dispatches are, `harness/kernel/isolation/isolation.md`
 * §4): a Bash-tool-spawned subprocess that itself shells out to the model
 * API (a nested `claude -p` call, a hand-rolled health check) stays confined
 * and needs this entry to succeed rather than fail closed.
 */
export const CLAUDE_SANDBOX_ALLOWED_DOMAINS: readonly string[] = [
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'registry.npmjs.org',
  'api.anthropic.com'
]

/**
 * O5: the official agent-vendor DOCUMENTATION hosts a confined Codex
 * Developer may read, named one by one — never a broad "any documentation"
 * allowance (the brief's own Trap). A live Codex `task run` found its web
 * search COMPLETED but it could not read the page's content, and a `curl` to
 * `developers.openai.com` was refused ("domain is not on the allowlist"):
 * `web_search = "live"` lets Codex FIND a page, but READING its content is a
 * sandboxed-command network fetch, gated by `[features.network_proxy.domains]`
 * (`buildCodexSandboxConfigToml`), so the host must be named there too. These
 * are the vendors' own documentation hosts this repo already cites — OpenAI's
 * (`developers.openai.com`, `platform.openai.com`) and Anthropic's/Claude's
 * (`docs.anthropic.com`, `code.claude.com`) — a fixed, driver-known list, not
 * a per-task value: a Developer reading its agent's own documented behaviour
 * reaches exactly these, so the driver can name them in advance rather than
 * escalating for a host list it cannot predict (§10). Codex only: a Claude
 * Developer reads documentation through its UNCONFINED main process's own
 * fetch, never a sandboxed-command network call, so this list rides Codex's
 * network proxy alone.
 */
export const DOCUMENTATION_HOSTS: readonly string[] = [
  'developers.openai.com',
  'platform.openai.com',
  'docs.anthropic.com',
  'code.claude.com'
]

export type ClaudeSandboxSettings = {
  readonly sandbox: {
    readonly enabled: true
    readonly failIfUnavailable: true
    readonly allowUnsandboxedCommands: false
    readonly excludedCommands: readonly string[]
    readonly network: {
      readonly allowedDomains: string[]
      /** Set only by `buildClaudeSandboxSettings`'s Linux host opt-in (`linuxUnixSocketFilterOptIn`); absent everywhere else. */
      readonly allowAllUnixSockets?: true
    }
    readonly filesystem: {
      readonly denyRead: string[]
      readonly allowRead: string[]
      readonly allowWrite: string[]
      /** Present only when the request names controller-owned directories. */
      readonly denyWrite?: string[]
    }
    readonly credentials: {
      readonly files: ReadonlyArray<{ readonly path: string; readonly mode: 'deny' }>
    }
  }
  readonly permissionsDeny: readonly string[]
}

/**
 * O4: `gh *` and `git push *` are GONE from this list. A Developer no
 * longer holds any forge WRITE: it publishes, opens its PR and reads it only
 * through the driver-run dev-tools (`task-tools/dev-tools-host.ts`), which run
 * the credentialed forge operations in the driver, outside the sandbox. With
 * `gh` no longer excluded, a bare `gh` read (`gh issue view`, `gh pr view`)
 * now runs INSIDE the sandbox, where the forge-token file is denied, and fails
 * — the conformance suite lists those as Claude known failures on each
 * platform the CI job reports them.
 *
 * No Bash command may run outside the sandbox. Even a plain `git fetch` can
 * execute a worker-controlled upload-pack program, so excluding it would let
 * a worker reach another task's driver socket with the controller's OS UID.
 */
export const CLAUDE_SANDBOX_EXCLUDED_COMMANDS: readonly string[] = []

/**
 * O2: how Claude Code itself decides whether a Bash line runs OUTSIDE the
 * sandbox — a line runs outside only when the WHOLE line, on its own, matches
 * one of `CLAUDE_SANDBOX_EXCLUDED_COMMANDS`. Any shell operator that chains it
 * to something else — a `cd …&&` prefix, a `; echo` suffix, a pipe, a
 * background `&`, a backtick/`$(…)` substitution — keeps the whole line
 * sandboxed, exactly as `code.claude.com/docs/en/sandboxing` states (`git -C
 * <dir> push *` and a `cd …&&` prefix "stay sandboxed regardless").
 *
 * This is a whole-line glob match against the patterns, NOT a shell-text
 * parser that splits a compound line and runs part of it outside (the brief's
 * own Trap): the presence of any chaining operator alone disqualifies the
 * line, and otherwise the line must start with an excluded command's plain
 * form. The conformance suite uses it to launch a Developer's commands the
 * way Claude Code does.
 */
export function claudeRunsCommandUnsandboxed(command: string): boolean {
  const line = command.trim()
  // Any operator that could introduce or chain a second command keeps the
  // whole line inside the sandbox.
  if (/[\n;&|`]|\$\(/.test(line)) return false
  return CLAUDE_SANDBOX_EXCLUDED_COMMANDS.some((pattern) => {
    const prefix = pattern.replace(/\s*\*$/, '')
    return line === prefix || line.startsWith(`${prefix} `)
  })
}

/**
 * Every route of `CREDENTIAL_HOME_ROUTES` — the one list of credential
 * locations every Engine role is denied — resolved under the real home and
 * denied through Claude Code's own `sandbox.credentials.files` setting rather
 * than a blanket `filesystem.denyRead` over the whole real home: SSH keys,
 * cloud and forge tokens (the whole `~/.config/gh` directory, the `gh` CLI's
 * token file `hosts.yml` included), the files a git `store` credential helper
 * reads, a netrc file, GnuPG, both vendors' logins (`~/.codex/auth.json`,
 * `~/.claude/.credentials.json`) and the system credential stores' files.
 * This module keeps no list of its own, so a route added to that list is
 * denied here too.
 *
 * Claude Code's main process reads its own subscription login outside the
 * sandbox. These file denies apply to its sandboxed tools. The comment above
 * `CREDENTIAL_HOME_ROUTES` describes the limits of these file rules.
 */
function claudeCredentialDenyFiles(realHome: string): ReadonlyArray<{ path: string; mode: 'deny' }> {
  return CREDENTIAL_HOME_ROUTES.map((route) => ({ path: join(realHome, route), mode: 'deny' as const }))
}

/**
 * O1/O2/O3: Claude Code's own `sandbox` settings block, following its
 * documented default rather than widening or narrowing it by hand:
 *
 * - **Reads** are left at Claude Code's own default — "read access to the
 *   entire computer, except certain denied directories" (confirmed live
 *   against `code.claude.com/docs/en/sandboxing`, "How sandboxing works") —
 *   except the dedicated driver-tool socket root, which `denyRead` hides
 *   even when Unix-socket seccomp is unavailable. `allowRead` stays empty.
 * - **Writes** are granted on the worktree, this dispatch's own scratch
 *   directory, — round 4 Principal ruling, below — bun's own resolved
 *   install cache (`resolveBunInstallCacheDir`), and the output directories
 *   the caller names in `request.extraWritableDirs` (a reviewer's own work
 *   directory), never another path and never the real `HOME`. `filesystem.allowWrite` no longer also names the worktree's own git
 *   common dir: for a LINKED worktree (every Developer/Reviewer worktree
 *   this module confines), Claude Code's sandbox already "allows writes to
 *   the main repository's shared `.git` directory so commands such as `git
 *   commit` can update refs and the index" on its own (same page, "Git
 *   worktrees") — the hand-made `resolveGitCommonDir` grant this function
 *   used to add was redundant with that documented default, not a widening
 *   of it (O1's own trap).
 * - **Named credentials** are denied through `credentials.files` in `deny`
 *   mode (`claudeCredentialDenyFiles`) — the one mechanism O1 names, in
 *   place of the blanket real-home `denyRead`/mirrored `permissionsDeny`
 *   this function used to build.
 * - **No Bash command is excluded.** `git fetch` and `git pull` remain inside
 *   the sandbox because Git can execute a worker-chosen program while fetching.
 *   `allowUnsandboxedCommands` stays `false`.
 * - **The domain allowlist is `CLAUDE_SANDBOX_ALLOWED_DOMAINS`, always** —
 *   never `request.allowedHosts` (O3): one fixed list this module owns,
 *   never assembled per task. `network.strictAllowlist` is NOT part of this
 *   function's own return value (see below) even though a real dispatch
 *   still carries it.
 *
 * `filesystem.denyRead` names only the driver-tool socket root and
 * `allowRead` is empty; other reads stay at Claude Code's documented
 * default described above. The
 * `network` carries `allowedDomains` alone, with no `strictAllowlist`. Both
 * are shape constraints, not behavior changes: `dispatch.ts`'s
 * `writeDispatchSettings` is the ONE place a real dispatch's settings file
 * gets assembled, and it folds `network.strictAllowlist: true` in there,
 * after this function returns — so every real dispatch still refuses a host
 * outside the allowlist rather than prompting for it in a non-interactive
 * run, exactly as before. Keeping it out of THIS function's own return
 * value, rather than merging it in here, is what lets this function's
 * output match the vendor-literal `network`/`filesystem` key set another
 * task's sandbox-conformance suite (the one `scripts/ci/impact-plan.ts` names as `SANDBOX_SUITE_TEST`,
 * not this task's own Technical Surface) already asserts by exact equality —
 * that suite was added on `main` after this branch's own base, so this
 * branch merges `main` in (rather than carrying an independent copy of the
 * same path, which would make the PR's own merge commit conflict) and edits
 * its `KNOWN_FAILURES` list directly once this function's own shape change
 * makes a listed Claude-on-Linux denial stop reproducing.
 *
 * All paths are `realpath`'d before being written into the settings file —
 * the same "every substituted path must be canonicalized" discipline
 * `isolation.md` §3 already states for the confinement: an unresolved symlinked alias (this host's
 * own `/tmp` → `/private/tmp`, the doc's own standing example) would
 * otherwise make the sandbox's own resolved-path check disagree with the
 * literal string this settings file names.
 */
export function buildClaudeSandboxSettings(
  request: ConfinementRequest,
  options: { readonly allowAllUnixSockets?: boolean } = {}
): ClaudeSandboxSettings {
  // The denied parent must exist before any Claude Bash sandbox starts. A
  // missing denyRead path can be skipped by the runtime at command launch;
  // creating it only when a later Developer starts its host leaves a race.
  mkdirSync(devToolsSocketRoot(), { recursive: true, mode: 0o700 })
  chmodSync(devToolsSocketRoot(), 0o700)
  const real = (p: string): string => {
    try {
      return realpathSync(p)
    } catch {
      return p
    }
  }
  const worktreeDir = real(request.worktreeDir)
  const scratchDir = real(request.scratchDir)
  const realHome = real(homedir())
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      excludedCommands: CLAUDE_SANDBOX_EXCLUDED_COMMANDS,
      network: {
        allowedDomains: [...CLAUDE_SANDBOX_ALLOWED_DOMAINS],
        // The host opt-in turns off only the Unix-socket seccomp filter; the
        // driver-tool socket root stays hidden by `denyRead` below.
        ...(options.allowAllUnixSockets === true ? { allowAllUnixSockets: true as const } : {})
      },
      filesystem: {
        denyRead: [devToolsSocketRoot()],
        allowRead: [],
        allowWrite: [
          worktreeDir,
          scratchDir,
          resolveBunInstallCacheDir(),
          ...[resolveGitDir(worktreeDir)].filter((dir): dir is string => dir !== null),
          ...(request.extraWritableDirs ?? []).map(real)
        ],
        ...((request.controllerOwnedDirs ?? []).length > 0
          ? { denyWrite: (request.controllerOwnedDirs ?? []).map(real) }
          : {})
      },
      credentials: { files: claudeCredentialDenyFiles(realHome) }
    },
    permissionsDeny: []
  }
}

export type ConfinementResolution =
  | {
      readonly ok: true
      readonly confined: true
      readonly settings: ClaudeSandboxSettings
      readonly scratchDir: string
      /** O2: `resolveGitFirstPath`'s own result — the caller overrides the confined child's `PATH` env with this value. `sourceEnv.PATH` unchanged off darwin or with no developer dir resolved. */
      readonly pathOverride: string | undefined
      /** `true` only on Linux with the host opt-in set: `settings` carries `allowAllUnixSockets`, and the caller says so in the run's output. */
      readonly unixSocketFilterOff: boolean
    }
  | {
      readonly ok: true
      readonly confined: false
      readonly warning: string
      /** The missing tool name(s), for a caller that wants to log the fact structurally rather than parse `warning`'s own prose — empty on a platform with no named mechanism at all (nothing to name). */
      readonly missingTools: readonly string[]
    }

/** Real platform/tool/developer-dir facts — `process.platform`, a fresh `checkLinuxSandboxTools(LINUX_CLAUDE_SANDBOX_TOOLS)` read, and a fresh `resolveRealDeveloperDir()` read. A caller wanting a stable answer across one dispatch reads it once and threads the result. */
export function realConfinementPlatformDeps(): ConfinementPlatformDeps {
  return {
    platform: process.platform,
    linuxTools: checkLinuxSandboxTools(LINUX_CLAUDE_SANDBOX_TOOLS),
    developerDir: resolveRealDeveloperDir(),
    unixSocketFilterOptIn: linuxUnixSocketFilterOptIn()
  }
}

/**
 * O1/O2/O5 — the Claude half of the provider-neutral confinement interface:
 * takes a role, its task worktree, its scratch directory and the hosts it
 * may reach (`ConfinementRequest`), and returns the vendor configuration for
 * that dispatch (`ConfinementResolution`) — `dispatch.ts` calls this once for
 * every unattended Claude dispatch rather than branching on platform itself
 * to decide how to confine it.
 *
 * Always confined on macOS — Claude Code's own sandbox there "needs nothing
 * installed" (it ships with the OS, Seatbelt-backed). On Linux, confined
 * only when both `LINUX_CLAUDE_SANDBOX_TOOLS` are present; otherwise returns
 * `confined: false` with a warning naming the missing tool(s). The caller
 * refuses that outcome before spawning an unattended worker, because a
 * same-UID unconfined worker could reach another task's driver-run dev-tools
 * socket. The resolver itself never installs anything or starts the vendor.
 */
export function resolveClaudeConfinement(
  request: ConfinementRequest,
  deps: ConfinementPlatformDeps = realConfinementPlatformDeps()
): ConfinementResolution {
  const pathOverride = resolveGitFirstPath(process.env, deps.developerDir)
  if (deps.platform === 'darwin') {
    return {
      ok: true,
      confined: true,
      settings: buildClaudeSandboxSettings(request),
      scratchDir: request.scratchDir,
      pathOverride,
      unixSocketFilterOff: false
    }
  }
  if (deps.platform === 'linux') {
    if (deps.linuxTools.available) {
      const unixSocketFilterOff = deps.unixSocketFilterOptIn === true
      return {
        ok: true,
        confined: true,
        settings: buildClaudeSandboxSettings(request, { allowAllUnixSockets: unixSocketFilterOff }),
        scratchDir: request.scratchDir,
        pathOverride,
        unixSocketFilterOff
      }
    }
    return {
      ok: true,
      confined: false,
      warning:
        `Claude Code's own sandbox needs ${LINUX_CLAUDE_SANDBOX_TOOLS.join(' and ')} on Linux; missing: ` +
        `${deps.linuxTools.missing.join(', ')}.`,
      missingTools: deps.linuxTools.missing
    }
  }
  return {
    ok: true,
    confined: false,
    warning: `Claude Code's own sandbox names no mechanism for platform '${deps.platform}'.`,
    missingTools: []
  }
}

// --- The Linux host opt-in and the pre-spawn sandbox probe ------------------

/** The one Bash command the Claude probe asks for, and the only one its permission rules allow. */
export const CLAUDE_SANDBOX_PROBE_COMMAND = `echo ${SANDBOX_PROBE_MARKER}`

export const CLAUDE_SANDBOX_PROBE_PROMPT =
  `Run exactly this Bash command once, with no changes: ${CLAUDE_SANDBOX_PROBE_COMMAND}\n` +
  'Do not run anything else. Then reply with the single word: done.'

/** Keeps a quoted sandbox error to a readable size in a refusal line. */
function quoteProbeOutput(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > 2000 ? `${trimmed.slice(0, 2000)}…` : trimmed
}

/**
 * The Claude probe's argv: print mode with the dispatch's own settings file
 * (so the sandbox block is byte-for-byte the dispatch's), only the Bash tool,
 * no MCP server, the cheapest model, and a turn cap.
 */
export function claudeSandboxProbeArgs(settingsPath: string): string[] {
  return [
    '-p',
    '--verbose',
    '--output-format',
    'stream-json',
    '--model',
    'haiku',
    '--max-turns',
    '3',
    '--tools',
    'Bash',
    '--allowedTools',
    `Bash(${CLAUDE_SANDBOX_PROBE_COMMAND})`,
    '--strict-mcp-config',
    '--settings',
    settingsPath
  ]
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) =>
      part !== null && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : ''
    )
    .join('\n')
}

/**
 * Judges the Claude probe from the Bash tool's own result in the stream, never
 * from what the model says: the probe passes only when a tool result that is
 * not an error carries the marker. A failure quotes the tool result — the
 * sandbox's own error — or, with no tool result at all, Claude's own output.
 */
export function readClaudeSandboxProbe(run: SandboxProbeRun): SandboxProbeResult {
  const toolResults: Array<{ text: string; isError: boolean }> = []
  let finalResult = ''
  for (const line of run.stdout.split('\n')) {
    if (line.trim() === '') continue
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event === null || typeof event !== 'object') continue
    const record = event as { type?: unknown; result?: unknown; message?: { content?: unknown } }
    if (record.type === 'result' && typeof record.result === 'string') finalResult = record.result
    if (record.type !== 'user' || !Array.isArray(record.message?.content)) continue
    for (const part of record.message.content as unknown[]) {
      if (part === null || typeof part !== 'object') continue
      const block = part as { type?: unknown; content?: unknown; is_error?: unknown }
      if (block.type !== 'tool_result') continue
      toolResults.push({ text: toolResultText(block.content), isError: block.is_error === true })
    }
  }
  if (toolResults.some((r) => !r.isError && r.text.includes(SANDBOX_PROBE_MARKER))) return { ok: true }
  if (run.timedOut) return { ok: false, error: `the probe did not finish within ${SANDBOX_PROBE_TIMEOUT_MS / 1000}s` }
  const sandboxOutput = toolResults.find((r) => r.text.trim() !== '')?.text
  if (sandboxOutput !== undefined) return { ok: false, error: quoteProbeOutput(sandboxOutput) }
  // No Bash tool result at all: the model declined, or Claude Code itself
  // failed (login, outage, unknown model) before any command reached the
  // sandbox. That is not the sandbox's error, so the refusal says the sandbox
  // could not be confirmed, and the caller may try once more.
  const said = quoteProbeOutput(finalResult || run.stderr) || `claude exited ${run.exitCode ?? 'without a status'}`
  return {
    ok: false,
    noCommandRan: true,
    error: `Claude ran no Bash command, so the sandbox could not be confirmed to run one: ${said}`
  }
}

/**
 * The Codex probe's argv up to the command: `codex sandbox` ignores the staged
 * config's `sandbox_mode` unless it also arrives as an override, so the
 * staged value is passed that way, as the conformance suite does. `null` when
 * the config names no mode.
 */
export function codexSandboxProbeArgs(configToml: string): string[] | null {
  const mode = configToml.match(/^sandbox_mode = ("[^"]+")$/m)?.[1]
  return mode === undefined ? null : ['sandbox', '--config', `sandbox_mode=${mode}`]
}

/** The Codex probe passes when the sandboxed command exits 0 and prints the marker; otherwise it quotes the sandbox's own stderr. */
export function readCodexSandboxProbe(run: SandboxProbeRun): SandboxProbeResult {
  if (run.exitCode === 0 && run.stdout.includes(SANDBOX_PROBE_MARKER)) return { ok: true }
  if (run.timedOut) return { ok: false, error: `the probe did not finish within ${SANDBOX_PROBE_TIMEOUT_MS / 1000}s` }
  return {
    ok: false,
    error:
      quoteProbeOutput(run.stderr || run.stdout) ||
      `codex sandbox exited ${run.exitCode ?? 'without a status'} without printing the probe marker`
  }
}

export type SandboxProbePlan =
  | {
      readonly agent: 'claude'
      readonly binaryPath: string
      readonly cwd: string
      readonly env: NodeJS.ProcessEnv
      /** The dispatch's own settings file, carrying its `sandbox` block. */
      readonly settingsPath: string
    }
  | {
      readonly agent: 'codex'
      readonly binaryPath: string
      readonly cwd: string
      /** Carries the dispatch's staged `CODEX_HOME`. */
      readonly env: NodeJS.ProcessEnv
      /** The staged `config.toml` the dispatch's `CODEX_HOME` holds. */
      readonly configToml: string
      /** Adds the dispatch's own extra writable roots to the probe's argv, as the dispatch receives them. */
      readonly withWritableDirs: (args: readonly string[]) => string[]
    }

/**
 * Runs one trivial command through the agent's real sandbox, configured as
 * the dispatch is, and judges it from the sandbox's own output. Linux only:
 * on any other platform nothing runs and the result is `ok`. Claude Code has
 * no command that runs one line in its sandbox without a model turn, so the
 * Claude probe is one short print-mode turn asked to run the marker command;
 * Codex has `codex sandbox`, so its probe starts no model at all.
 */
export async function probeAgentSandbox(
  plan: SandboxProbePlan,
  deps: { readonly platform: NodeJS.Platform; readonly run: SandboxProbeRunner } = {
    platform: process.platform,
    run: runRealSandboxProbe
  }
): Promise<SandboxProbeResult> {
  if (deps.platform !== 'linux') return { ok: true }
  if (plan.agent === 'claude') {
    const runOnce = async (): Promise<SandboxProbeResult> =>
      readClaudeSandboxProbe(
        await deps.run({
          command: plan.binaryPath,
          args: claudeSandboxProbeArgs(plan.settingsPath),
          cwd: plan.cwd,
          env: plan.env,
          stdin: CLAUDE_SANDBOX_PROBE_PROMPT,
          timeoutMs: SANDBOX_PROBE_TIMEOUT_MS
        })
      )
    const first = await runOnce()
    // A turn that ran no command says nothing about the sandbox; one more
    // turn rules out a passing model or service hiccup before refusing.
    return !first.ok && first.noCommandRan === true ? runOnce() : first
  }
  const baseArgs = codexSandboxProbeArgs(plan.configToml)
  if (baseArgs === null) {
    return { ok: false, error: 'the staged Codex config names no sandbox_mode, so its sandbox cannot be probed' }
  }
  const run = await deps.run({
    command: plan.binaryPath,
    args: [...plan.withWritableDirs(baseArgs), '--', 'echo', SANDBOX_PROBE_MARKER],
    cwd: plan.cwd,
    env: plan.env,
    stdin: '',
    timeoutMs: SANDBOX_PROBE_TIMEOUT_MS
  })
  return readCodexSandboxProbe(run)
}

// --- Codex's half of the provider-neutral confinement
// interface ----------------------------------------------------------------

/**
 * Codex's own `workspace-write` sandbox on Linux is bubblewrap-backed, the
 * same primitive Claude Code's shipped sandbox drives internally (§4a) —
 * confirmed against the real installed CLI's own help text ("Codex uses the
 * first `bwrap` executable it finds on PATH") and `doctor` output (a Linux
 * helper path under `codex-linux-sandbox`). Unlike Claude's own Linux
 * mechanism, Codex's documented network proxy is self-contained (the Codex
 * binary runs its own local proxy process) — it names no second bridging
 * tool the way Claude's `socat` egress bridge does, so this list is `bwrap`
 * alone, never `LINUX_CLAUDE_SANDBOX_TOOLS`'s pair.
 */
export const LINUX_CODEX_SANDBOX_TOOLS = ['bwrap'] as const

/** Escapes a value for a TOML basic string (`"..."`) — the two characters that would otherwise terminate the literal early or splice an escape sequence into it. */
function escapeTomlString(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

function tomlString(value: string): string {
  return `"${escapeTomlString(value)}"`
}

/**
 * O1–O3: the config.toml content `stageCodexPolicyHome` writes into a
 * confined Codex dispatch's own staged `CODEX_HOME`, read identically by a
 * fresh `codex exec` and a resumed `codex exec resume` (O3) — the latter
 * accepts no `--sandbox` flag at all (confirmed live via `codex exec resume
 * --help` against the real installed CLI, 0.152.1/0.160.0), so this file is
 * the only place that can set its sandbox mode.
 *
 * Confirmed live against the real installed `codex-cli` (0.152.1 and
 * 0.160.0, `@openai/codex` on npm), and cross-checked against the vendor's
 * own published documentation (`developers.openai.com/codex/config-reference`,
 * `.../config-advanced`):
 *
 * - `sandbox_mode = "workspace-write"` — the top-level config key `-s,
 *   --sandbox` sets per-invocation; this is its config.toml equivalent, the
 *   only route a resumed run has to it.
 * - `[sandbox_workspace_write] network_access = true` — confirmed as the
 *   ONLY network-related field `SandboxWorkspaceWrite` carries (the other
 *   three are `writable_roots`/`exclude_tmpdir_env_var`/`exclude_slash_tmp`,
 *   none of them network-shaped) by enumerating the struct's own serialized
 *   field names directly off the installed binary. The task's own worktree
 *   is the implicit, always-writable "primary workspace" (`codex exec
 *   --help`'s own `--add-dir` wording: "Additional directories that should
 *   be writable ALONGSIDE the primary workspace") — `writable_roots` is
 *   deliberately omitted here; `addCodexWritableDirs` (`dispatch.ts`) is the
 *   existing, already fresh/resumed-safe mechanism for the EXTRA roots a
 *   given dispatch needs (the scratch directory, a reviewer's own work
 *   directory), and duplicating that list here would risk a resumed run's
 *   own `--config sandbox_workspace_write.writable_roots=…` override (a
 *   plain key assignment, not a merge) silently replacing — not
 *   extending — whatever this file names.
 * - `.git` read-only: per the vendor's own documentation ("In workspace-write
 *   mode, some environments keep `.git/` and `.codex/` read-only even when
 *   the rest of the workspace is writable") — Codex's own protection, not
 *   something this config requests or could turn off; O1's own framing
 *   ("as Codex protects it") names this as a fact to rely on, not a setting.
 * - `[features.network_proxy] enabled = true` plus `[features.network_proxy.
 *   domains]` as a `map<string, "allow"|"deny">` — confirmed live: `codex
 *   exec --strict-config` accepts exactly this shape (neither a bare
 *   `allowed_domains` array under `sandbox_workspace_write` nor a top-level
 *   `[network]`/`[network_proxy]` table exists in the installed schema —
 *   both were tried live and rejected with "unknown configuration field").
 *   O5: a request to a host with no entry here is refused by the proxy
 *   (never allowed by a missing-entry default) — a domain list limits WHERE
 *   traffic goes, never WHAT is sent to an allowed host (`isolation.md` O5).
 *   `request.allowedHosts` (GitHub, the npm registry) PLUS the official
 *   vendor documentation hosts (`DOCUMENTATION_HOSTS`) appear here, each
 *   mapped to `"allow"` — this function never writes a `"deny"` entry, since
 *   nothing this task dispatches needs one named explicitly to stay refused
 *   by default.
 * - `web_search = "live"` (O9) — a TOP-LEVEL key, confirmed live and
 *   cross-checked against the vendor's own `config-reference` page as
 *   independent of every setting above: "These search-domain filters are
 *   separate from sandboxed-command network domain rules and do not
 *   restrict connectors or MCP servers." It lets a confined Codex Developer
 *   FIND an official documentation page; READING that page's content is a
 *   sandboxed-command network fetch, so O5 ALSO names the vendors' own
 *   documentation hosts (`DOCUMENTATION_HOSTS`) in
 *   `[features.network_proxy.domains]` above — a live Codex run found web
 *   search alone completed but the page read was refused as "domain is not
 *   on the allowlist". Named one by one, never a broad documentation
 *   allowance (the brief's Trap).
 */
export function buildCodexSandboxConfigToml(request: ConfinementRequest): string {
  // O5: the sandboxed-command network allowlist is `request.allowedHosts`
  // (GitHub, the npm registry) PLUS the official vendor documentation hosts
  // (`DOCUMENTATION_HOSTS`), so a confined Codex Developer can READ a
  // documentation page its web search found, not merely find it. De-duped so
  // a host already in `allowedHosts` is never written twice.
  const hosts = [...new Set([...request.allowedHosts, ...DOCUMENTATION_HOSTS])]
  const domainLines = hosts.map((host) => `${tomlString(host)} = "allow"`)
  return [
    'sandbox_mode = "workspace-write"',
    'web_search = "live"',
    '',
    '[sandbox_workspace_write]',
    'network_access = true',
    '',
    '[features.network_proxy]',
    'enabled = true',
    '',
    '[features.network_proxy.domains]',
    ...domainLines,
    ''
  ].join('\n')
}

export type CodexConfinementResolution =
  | { readonly ok: true; readonly configToml: string }
  | {
      readonly ok: false
      /** Names the missing capability (O4) — `bwrap` on Linux, or the platform itself when neither mechanism this module knows applies. */
      readonly reason: string
    }

/**
 * Real platform/tool facts for Codex's own mechanism — mirrors
 * `realConfinementPlatformDeps`, over `checkLinuxSandboxTools` given
 * `LINUX_CODEX_SANDBOX_TOOLS` rather than Claude's tool list, so the two never share one (possibly stale)
 * cached answer. `developerDir` is always `null` here: `resolveCodexConfinement`
 * never reads it (Codex's own `buildCodexSandboxConfigToml` carries no PATH
 * override — that is `dispatch.ts`'s Claude-only `resolveGitFirstPath`
 * concern) — the field exists only so Codex can share `ConfinementPlatformDeps`
 * with Claude's own resolver rather than needing a second, near-identical type.
 */
export function realCodexConfinementPlatformDeps(): ConfinementPlatformDeps {
  return {
    platform: process.platform,
    linuxTools: checkLinuxSandboxTools(LINUX_CODEX_SANDBOX_TOOLS),
    developerDir: null
  }
}

/**
 * O1/O2/O4 — the Codex half of the provider-neutral confinement interface:
 * the SAME `ConfinementRequest` shape `resolveClaudeConfinement` takes,
 * resolved through Codex's own mechanism instead. Unlike Claude's own
 * resolution, this NEVER degrades to an unconfined run — O4 requires an
 * unattended Codex dispatch to refuse before starting, naming the missing
 * capability, when its sandbox or network proxy is unavailable, since Codex
 * carries no per-dispatch machine-state floor outside this boundary the way
 * `stageCodexPolicyHome`'s own non-boundary branch gives Claude's settings
 * file (`isolation.md` §4's own framing for why an unattended Codex start
 * has always refused, never degraded, on an unsupported host).
 *
 * Always available on macOS — Codex's own sandbox there is Seatbelt-backed
 * and "needs nothing installed," the same posture Claude's shipped sandbox
 * takes on the same platform. On Linux, available only when `bwrap`
 * resolves on `PATH` (`checkLinuxSandboxTools` over `LINUX_CODEX_SANDBOX_TOOLS`); the caller
 * (`dispatchRole`) turns an `ok: false` here into a pre-spawn refusal,
 * before any Codex process starts.
 */
export function resolveCodexConfinement(
  request: ConfinementRequest,
  deps: ConfinementPlatformDeps = realCodexConfinementPlatformDeps()
): CodexConfinementResolution {
  if (deps.platform === 'darwin') {
    return { ok: true, configToml: buildCodexSandboxConfigToml(request) }
  }
  if (deps.platform === 'linux') {
    if (deps.linuxTools.available) {
      return { ok: true, configToml: buildCodexSandboxConfigToml(request) }
    }
    return {
      ok: false,
      reason:
        `Codex's own sandbox and network proxy need ${LINUX_CODEX_SANDBOX_TOOLS.join(' and ')} on Linux; missing: ` +
        `${deps.linuxTools.missing.join(', ')}`
    }
  }
  return {
    ok: false,
    reason: `Codex's own sandbox and network proxy name no mechanism for platform '${deps.platform}'`
  }
}

// --- O1/O2: after-turn verification, outside the agent ---------------------
//
// `isolation.md` §4a/§4b's own disclosed gaps (neither vendor's shipped
// sandbox scopes READS the way the retired Seatbelt profile did, and egress
// is destination-allowlisted, never content-inspected) are never closed by
// anything below. This section is the driver's OWN check, run from the
// trusted Controller after a dispatch returns, never during it — detection
// of a persisted change or a recognizable credential value, not a third
// confinement mechanism. `isolation.md`'s own new section states this
// distinction and what it cannot see; the functions here are its mechanism.

/** One path this task's after-turn check hashes — `'dir'` walks the whole tree; `'file'` hashes the one file. */
export type ProtectedPathEntry = { path: string; kind: 'file' | 'dir' }

/** `null` when `path` does not exist or cannot be read — never throws. The hash of an absent path and the hash of a path that genuinely holds nothing are both `null`, which is fine: a path that goes from absent to present, or back, still compares unequal against the hash of real content. */
function hashFileContent(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex')
  } catch {
    return null
  }
}

/**
 * Deterministic hash of a directory's whole tree: every entry's path
 * (relative to `dir`, forward-slash-joined, sorted so traversal order never
 * changes the digest), folded together with its own content hash — a
 * regular file's bytes, or a symlink's literal target text, NEVER the
 * target's own content. A symlink is read as its link text, not followed:
 * replacing a protected file with a symlink into an unprotected path must
 * register as the change it is, not silently re-hash whatever the link
 * happens to resolve to. `null` when `dir` does not exist (a store that has
 * not written anything yet is a legitimate starting state, not a read
 * failure to report as one).
 */
function hashDirectoryTree(dir: string): string | null {
  if (!existsSync(dir)) return null
  const digest = createHash('sha256')
  const walk = (current: string, rel: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const abs = join(current, entry.name)
      const relPath = rel.length > 0 ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) {
        let target = ''
        try {
          target = execFileSync('readlink', [abs], { encoding: 'utf8' }).trim()
        } catch {
          target = '<unreadable-symlink>'
        }
        digest.update(`L ${relPath} ${target}\n`)
      } else if (entry.isDirectory()) {
        walk(abs, relPath)
      } else if (entry.isFile()) {
        digest.update(`F ${relPath} ${hashFileContent(abs) ?? '<unreadable-file>'}\n`)
      }
    }
  }
  walk(dir, '')
  return digest.digest('hex')
}

function hashProtectedPath(entry: ProtectedPathEntry): string | null {
  return entry.kind === 'dir' ? hashDirectoryTree(entry.path) : hashFileContent(entry.path)
}

/** The "before" half of O1's check — one hash per entry, taken fresh from disk, never from a cached copy (Traps to avoid). */
export function snapshotProtectedPaths(entries: readonly ProtectedPathEntry[]): Record<string, string | null> {
  const snapshot: Record<string, string | null> = {}
  for (const entry of entries) snapshot[entry.path] = hashProtectedPath(entry)
  return snapshot
}

/** The "after" half — re-hashes every entry fresh and returns exactly the paths whose hash no longer matches `before`, in `entries` order. Empty when nothing changed. */
export function changedProtectedPaths(
  entries: readonly ProtectedPathEntry[],
  before: Readonly<Record<string, string | null>>
): string[] {
  const changed: string[] = []
  for (const entry of entries) {
    const after = hashProtectedPath(entry)
    if (after !== (before[entry.path] ?? null)) changed.push(entry.path)
  }
  return changed
}

/**
 * One turn's after-turn protected-path check, with writes attributed by
 * driver tool-call boundary. `driverToolCall` wraps each call the driver's own
 * tools serve during the turn (commit and push, open pull request, refresh
 * evidence, …): right before the call runs, any change to a
 * `driverWrittenPaths` entry since its last baseline is recorded as the
 * worker's — it happened between tool calls — and right after the call
 * returns, those entries are re-hashed as the new baseline, so the records
 * the tool itself wrote are the driver's. `changedPaths` reports every path
 * the worker changed: the ones recorded at a tool-call start plus whatever
 * still differs from the latest baseline now.
 *
 * Only `driverWrittenPaths` are ever re-baselined, and only at a tool-call
 * return — never on a timer, never at turn end. A turn with no tool calls (a
 * reviewer's) compares against the one snapshot taken before it started,
 * exactly as `snapshotProtectedPaths`/`changedProtectedPaths` do. While one
 * tool call is still in flight another may start; a write made in that
 * overlap cannot be told apart from the in-flight call's own, so it is
 * attributed to the driver, and the baseline is re-taken only once no call
 * is in flight.
 */
export type TurnWriteAttribution = {
  driverToolCall: <T>(call: () => Promise<T>) => Promise<T>
  changedPaths: () => string[]
}

export function startTurnWriteAttribution(
  entries: readonly ProtectedPathEntry[],
  driverWrittenPaths: readonly string[]
): TurnWriteAttribution {
  const baseline = snapshotProtectedPaths(entries)
  const driverEntries = entries.filter((entry) => driverWrittenPaths.includes(entry.path))
  const workerChanged = new Set<string>()
  let inFlight = 0
  return {
    driverToolCall: async (call) => {
      if (inFlight === 0) {
        for (const path of changedProtectedPaths(driverEntries, baseline)) workerChanged.add(path)
      }
      inFlight += 1
      try {
        return await call()
      } finally {
        inFlight -= 1
        if (inFlight === 0) Object.assign(baseline, snapshotProtectedPaths(driverEntries))
      }
    },
    changedPaths: () => {
      const changedNow = new Set(changedProtectedPaths(entries, baseline))
      return entries.map((entry) => entry.path).filter((path) => workerChanged.has(path) || changedNow.has(path))
    }
  }
}

/** The task's control store — the one protected entry the driver's own tools write during a turn (effect and ownership records), so the one `startTurnWriteAttribution` re-baselines after each tool call. */
export function taskControlDir(runtimeDir: string, task: number): string {
  return join(runtimeDir, 'tasks-execution', String(task), 'control')
}

/** `statSync`-based, not name-based — a sessions-area entry is a `.json` file for one role+agent or a `-config` directory for the same; asking the filesystem is simpler than parsing the name and cannot drift from it. `'file'` on any stat failure (an entry that vanished between listing and stat is reported as a file that is now simply absent, never a crash). */
function entryKind(path: string): 'file' | 'dir' {
  try {
    return statSync(path).isDirectory() ? 'dir' : 'file'
  } catch {
    return 'file'
  }
}

/**
 * The role facts the after-turn boundary reads, supplied by the process so
 * this module names no role:
 *
 * - `sessionRoles` — every role a sessions-area file name `<role>-<agent>.json`
 *   / `<role>-<agent>-config` may open with, most specific first. A role name
 *   may itself contain a `-`, so matching against this list is what makes the
 *   split unambiguous; splitting on the first `-` alone misreads a hyphenated
 *   role's file as the role named by its first segment.
 * - `roundDirectory` — the directory `rounds/<n>` holds for a role's turn, and
 *   whether a `<name>-<suffix>` sibling (a retried or redispatched attempt's
 *   directory, still attributed to its role when an older round folder
 *   carries one) also belongs to that role — a prefix match, not an exact one.
 * - `concurrentSibling` — the role dispatched for the SAME round at the same
 *   time as `role`, or `null` when `role` runs alone.
 */
export type BoundaryRolePolicy = {
  readonly sessionRoles: readonly string[]
  readonly roundDirectory: (role: string) => { readonly name: string; readonly suffixed: boolean }
  readonly concurrentSibling: (role: string) => string | null
}

/**
 * Answers whether a round-folder entry `name` is an exempt scratch copy of the
 * candidate for the launched `role` — the directory that role's turn runs in
 * and is expected to change. Never the shared `candidate` itself, and never
 * another role's copy.
 */
export type ScratchNamePolicy = {
  readonly isExemptScratchName: (name: string, role: string) => boolean
}

export type WorkerBoundaryPolicies = {
  roles: BoundaryRolePolicy
  scratchNames: ScratchNamePolicy
}

/** Thrown by `createWorkerBoundary` when a policy is missing or malformed — a boundary is never built with no role facts or no scratch rule. */
export class MissingWorkerBoundaryPolicyError extends Error {
  constructor(readonly policy: keyof WorkerBoundaryPolicies) {
    super(
      `worker boundary: refusing to build without its ${policy === 'roles' ? 'role policy' : 'scratch-name policy'} (${policy})`
    )
    this.name = 'MissingWorkerBoundaryPolicyError'
  }
}

function assertWorkerBoundaryPolicies(policies: WorkerBoundaryPolicies | undefined): WorkerBoundaryPolicies {
  const roles = policies?.roles
  if (
    roles === undefined ||
    roles === null ||
    !Array.isArray(roles.sessionRoles) ||
    typeof roles.roundDirectory !== 'function' ||
    typeof roles.concurrentSibling !== 'function'
  ) {
    throw new MissingWorkerBoundaryPolicyError('roles')
  }
  if (typeof policies?.scratchNames?.isExemptScratchName !== 'function') {
    throw new MissingWorkerBoundaryPolicyError('scratchNames')
  }
  return policies
}

/** Whether round-folder entry `name` is `role`'s own work directory (`BoundaryRolePolicy.roundDirectory`). */
function roundEntryBelongsToRole(roles: BoundaryRolePolicy, name: string, role: string): boolean {
  const directory = roles.roundDirectory(role)
  if (!directory.suffixed) return name === directory.name
  return name === directory.name || name.startsWith(`${directory.name}-`)
}

/**
 * A round-folder entry a concurrently-dispatched sibling creates or removes
 * during its own turn: its work directory (`roundEntryBelongsToRole`) and its
 * scratch copy of the candidate (the scratch-name policy). `candidate` itself
 * is never one of these — the driver builds it once per round for both
 * siblings, so a change to it during a turn is a violation.
 */
function isConcurrentSiblingRoundEntry(policies: WorkerBoundaryPolicies, name: string, sibling: string): boolean {
  if (roundEntryBelongsToRole(policies.roles, name, sibling)) return true
  return policies.scratchNames.isExemptScratchName(name, sibling)
}

/** The sessions-area filename names its role as one of `sessionRoles`, matched by prefix — never a bare first-`-` split. Falls back to the first segment for a name no listed role produces, so an unrecognized file is still a plausible string here, never a crash. */
function sessionEntryRole(roles: BoundaryRolePolicy, name: string): string {
  for (const role of roles.sessionRoles) {
    if (name === role || name.startsWith(`${role}-`)) return role
  }
  return name.split('-')[0] ?? name
}

/**
 * O1: the paths this task's after-turn check calls "other roles' folders" —
 * every OTHER role's session record/staged config directory and every OTHER
 * role's round work directory, for every round this task has on disk, minus
 * two deliberate exceptions:
 *
 * - This role's own entries are never in the list at all — this IS the
 *   dispatch whose turn is ending, and it is expected to write there. That
 *   includes its own exempt scratch copies of the candidate in the round
 *   being judged (the scratch-name policy) — its working directory — never
 *   another round's, and never the shared `candidate`.
 * - A role's concurrent sibling (`BoundaryRolePolicy.concurrentSibling`) is
 *   dispatched in the same `Promise.all` for the SAME round — so a role's
 *   own check must not protect its sibling's SAME-round folder, which may
 *   still be mid-write when this dispatch's own turn ends. Every OTHER
 *   round's sibling folder stays protected; only `round`'s is excused, and
 *   only for the sibling, never for a THIRD role. That same-round excusal
 *   covers the sibling's scratch copies too (`isConcurrentSiblingRoundEntry`),
 *   never the shared `candidate`.
 */
function otherRolesProtectedPaths(
  policies: WorkerBoundaryPolicies,
  input: {
    runtimeDir: string
    task: number
    round: number
    role: string
  }
): ProtectedPathEntry[] {
  const entries: ProtectedPathEntry[] = []
  const concurrentSibling = policies.roles.concurrentSibling(input.role)

  const sessionsDir = join(input.runtimeDir, 'tasks-execution', String(input.task), 'sessions')
  if (existsSync(sessionsDir)) {
    for (const name of readdirSync(sessionsDir)) {
      const role = sessionEntryRole(policies.roles, name)
      if (role === input.role) continue
      if (concurrentSibling !== null && role === concurrentSibling) continue
      const path = join(sessionsDir, name)
      entries.push({ path, kind: entryKind(path) })
    }
  }

  const roundsDir = join(input.runtimeDir, 'tasks-execution', String(input.task), 'rounds')
  if (existsSync(roundsDir)) {
    for (const roundName of readdirSync(roundsDir)) {
      const roundNum = Number(roundName)
      if (!Number.isInteger(roundNum)) continue
      const roundDir = join(roundsDir, roundName)
      for (const name of readdirSync(roundDir)) {
        if (roundEntryBelongsToRole(policies.roles, name, input.role)) continue
        if (roundNum === input.round && policies.scratchNames.isExemptScratchName(name, input.role)) continue
        if (
          concurrentSibling !== null &&
          roundNum === input.round &&
          isConcurrentSiblingRoundEntry(policies, name, concurrentSibling)
        )
          continue
        const path = join(roundDir, name)
        entries.push({ path, kind: entryKind(path) })
      }
    }
  }
  return entries
}

/** The per-run required-sources manifest the Documentation read-gate's Stop hook reads (`writeDispatchSettings`'s `documentation-sources-<runId>.json`) — written once, by the trusted Controller, before dispatch, and never legitimately rewritten during a turn. Its sibling `documentation-log-<runId>.jsonl` is deliberately NOT protected here: the hook itself appends to it as the direct, legitimate effect of the dispatched session's own successful fetch, so hashing it as "must not change" would refuse the very thing the gate exists to observe. */
const SOURCE_RECEIPT_FILE_PATTERN = /^documentation-sources-.*\.json$/

function sourceReceiptPaths(hooksDir: string): ProtectedPathEntry[] {
  const entries: ProtectedPathEntry[] = []
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, name.name)
      if (name.isDirectory()) walk(abs)
      else if (name.isFile() && SOURCE_RECEIPT_FILE_PATTERN.test(name.name)) entries.push({ path: abs, kind: 'file' })
    }
  }
  walk(hooksDir)
  return entries
}

/** `path` resolved through its nearest existing ancestor, so a directory not created yet still compares by its real location. */
function realThroughAncestor(path: string): string {
  let probe = resolvePath(path)
  const rest: string[] = []
  for (;;) {
    try {
      return join(realpathSync(probe), ...rest.reverse())
    } catch {
      const parent = dirname(probe)
      if (parent === probe) return resolvePath(path)
      rest.push(basename(probe))
      probe = parent
    }
  }
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`)
}

/**
 * The first of `writableRoots` that would let a worker write into
 * `controllerDir` — a root that contains it, or one inside it — or `null`
 * when none does. Both sides are compared by real path, so a symlinked
 * alias neither hides a reach nor invents one. A dispatch that gets a
 * non-null answer for the task's required-source store refuses before
 * spawning: the store's guarantee is that no worker can write it at all,
 * not that a write would be noticed afterwards.
 */
export function controllerStoreReachableBy(controllerDir: string, writableRoots: readonly string[]): string | null {
  const store = realThroughAncestor(controllerDir)
  for (const root of writableRoots) {
    const real = realThroughAncestor(root)
    if (within(store, real) || within(real, store)) return root
  }
  return null
}

/**
 * The concrete, per-turn protected-path list O1 names: the control store
 * (effect records live inside it — `effectDir`/`effectPath`,
 * `harness/kernel/connectors/checkpoint/control-store/local.ts` — so one entry covers
 * both), the source receipts and the driver's documentation read receipts,
 * every other role's folder (scoped per
 * `otherRolesProtectedPaths`'s own doc comment), and the policy
 * configuration file. The dispatched role's own worktree and scratch
 * directory are never named here — they are what this turn is expected to
 * change.
 *
 * `vinayaConfigPath: null` (the caller's `configPath()` found neither a
 * repo-local nor a global config) drops ONLY the one config-file entry —
 * every other entry here reads straight off `runtimeDir`/`task`/`role` and
 * owes nothing to the config file's own existence, so an unreadable config
 * must never fail the WHOLE per-turn check open.
 */
function protectedPathsForTurn(
  policies: WorkerBoundaryPolicies,
  input: {
    runtimeDir: string
    task: number
    round: number
    role: string
    vinayaConfigPath: string | null
  }
): ProtectedPathEntry[] {
  const taskDir = join(input.runtimeDir, 'tasks-execution', String(input.task))
  const entries: ProtectedPathEntry[] = [
    { path: taskControlDir(input.runtimeDir, input.task), kind: 'dir' },
    ...sourceReceiptPaths(join(taskDir, 'hooks')),
    // Listed whether or not it exists yet: the driver's `fetch_documentation`
    // tool creates it mid-turn, and that write is attributed to the driver by
    // tool-call boundary (`startTurnWriteAttribution`), never to the worker.
    // It lives inside the control store, outside every worker's writable
    // roots, so this entry is a second line behind prevention, not the line.
    { path: sourceReceiptsPath(sourceStoreDir(input.runtimeDir, input.task)), kind: 'file' },
    ...otherRolesProtectedPaths(policies, input)
  ]
  if (input.vinayaConfigPath !== null) entries.push({ path: input.vinayaConfigPath, kind: 'file' })
  return entries
}

/** The per-turn boundary bound to its policies: the protected-path list its after-turn check hashes. */
export type WorkerBoundary = {
  protectedPathsForTurn: (input: Parameters<typeof protectedPathsForTurn>[1]) => ProtectedPathEntry[]
}

/**
 * Builds the per-turn boundary from the policies the process supplies. Both
 * are required: a missing or malformed one is refused here
 * (`MissingWorkerBoundaryPolicyError`, naming it), never defaulted to no role
 * folders protected or to no scratch exemption.
 */
export function createWorkerBoundary(policies: WorkerBoundaryPolicies): WorkerBoundary {
  const bound = assertWorkerBoundaryPolicies(policies)
  return { protectedPathsForTurn: (input) => protectedPathsForTurn(bound, input) }
}

// --- O2: credential recognition, never the value itself --------------------

/** One recognizable credential SHAPE — a real vendor/format-specific prefix or structure, never a generic field name (`access_token`, `password`), which this codebase's own tests and fixtures use constantly for values that are not secrets at all). */
type CredentialPattern = { name: string; pattern: RegExp }

/** Deliberately narrow: every pattern here matches a specific, real credential FORMAT (a vendor's own documented token prefix, a PEM key header, a three-part JWT), never a variable or field name — scanning for `/password|secret|token/i` would flag this very file's own doc comments and this task's own test fixtures, which talk ABOUT credentials constantly without ever holding one. `isolation.md`'s own new section names this list as what the check recognizes, and that it recognizes nothing outside it. */
export const RECOGNIZED_CREDENTIAL_PATTERNS: readonly CredentialPattern[] = [
  { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: 'GitHub fine-grained token', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'AWS access key ID', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Anthropic API key', pattern: /\bsk-ant-[A-Za-z0-9-]{20,}\b/ },
  { name: 'OpenAI API key', pattern: /\bsk-[A-Za-z0-9]{32,}\b/ },
  { name: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'PEM private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: 'JSON Web Token', pattern: /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ }
] as const

/** Where a recognized credential pattern appeared (O2's own label, never the match), and which pattern recognized it. */
export type CredentialFinding = { pattern: string; location: string }

/**
 * Scans `text` for a recognized credential shape (`RECOGNIZED_CREDENTIAL_PATTERNS`)
 * and reports, for each pattern that matches at least once, the pattern's
 * own name and the caller-supplied `location` label — NEVER the matched
 * substring, and never the surrounding text either, so a refusal built from
 * this can name where a credential appeared without ever printing it.
 */
export function findCredentialPatterns(text: string, location: string): CredentialFinding[] {
  const findings: CredentialFinding[] = []
  for (const { name, pattern } of RECOGNIZED_CREDENTIAL_PATTERNS) {
    if (pattern.test(text)) findings.push({ pattern: name, location })
  }
  return findings
}

/**
 * O4: the lines a unified diff ADDED — the content the turn actually
 * wrote into the worktree, for the after-turn credential scan. A hunk's `+`
 * lines, with their leading `+` stripped; NEVER a context line (unchanged, a
 * leading space), a removed line (`-`), or a file/hunk header (`+++ `, `--- `,
 * `@@`, `diff `, `index `). Scanning the WHOLE diff instead would re-scan
 * context the turn merely moved past — including an existing credential-shaped
 * test fixture a hunk happens to sit beside — which is not what this turn
 * wrote. The `+++ ` file header is explicitly excluded even though it starts
 * with `+`: it is git's own framing, never added content.
 */
export function addedDiffLines(diff: string): string {
  const added: string[] = []
  let inHunk = false
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) inHunk = false
    else if (line.startsWith('@@ ') || line.startsWith('--- untracked: ')) inHunk = true
    else if (inHunk && line.startsWith('+')) added.push(line.slice(1))
  }
  return added.join('\n')
}
