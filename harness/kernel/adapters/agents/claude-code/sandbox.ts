import { chmodSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveGitDir } from '@harness/kernel/connectors/git/git-dirs.js'
import {
  checkLinuxSandboxTools,
  type ConfinementPlatformDeps,
  type ConfinementRequest,
  linuxUnixSocketFilterOptIn,
  resolveBunInstallCacheDir,
  resolveGitFirstPath,
  resolveRealDeveloperDir
} from '@harness/kernel/isolation/confinement.js'
import {
  quoteProbeOutput,
  SANDBOX_PROBE_MARKER,
  SANDBOX_PROBE_TIMEOUT_MS,
  type SandboxProbeResult,
  type SandboxProbeRun
} from '@harness/kernel/isolation/sandbox-probe.js'
import { devToolsSocketRoot } from '@harness/kernel/tools/dev-tools-registration.js'
import { CREDENTIAL_HOME_ROUTES } from './settings.js'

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
