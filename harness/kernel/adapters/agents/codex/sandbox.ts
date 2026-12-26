import {
  checkLinuxSandboxTools,
  type ConfinementPlatformDeps,
  type ConfinementRequest
} from '@harness/kernel/isolation/confinement.js'
import {
  quoteProbeOutput,
  SANDBOX_PROBE_MARKER,
  SANDBOX_PROBE_TIMEOUT_MS,
  type SandboxProbeResult,
  type SandboxProbeRun
} from '@harness/kernel/isolation/sandbox-probe.js'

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

/**
 * The Codex probe's argv up to the command, as the conformance suite builds it
 * too. A config that names a permission profile has it passed as the override.
 * For the older settings, `codex sandbox` ignores the staged `sandbox_mode`
 * unless it also arrives as an override, so the staged value is passed that way.
 * `null` when the config names neither.
 */
export function codexSandboxProbeArgs(configToml: string): string[] | null {
  const profile = configToml.match(/^default_permissions = ("[^"]+")$/m)?.[1]
  if (profile !== undefined) return ['sandbox', '--config', `default_permissions=${profile}`]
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
