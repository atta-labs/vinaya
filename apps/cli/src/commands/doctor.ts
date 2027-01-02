// `vinaya doctor` — diagnose the full installation. Reads the records `init`
// wrote (see lib/artifacts.ts, lib/ops.ts) and reports drift against them.
//
// Contract: doctor NEVER mutates. Every code path in this file is
// read-only — no fs write, no `gh` write, no forge mutation. The one
// exception is the agent-sandbox probe's throwaway settings directory under
// the OS temp directory, removed before its finding is reported. It exists
// precisely because a doctor that "fixes" silently destroys the support
// story; `vinaya upgrade` is the only sanctioned path back to a clean state.

import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import type { CheckSpec } from '@harness/kernel/gates/checks/contract.js'
import { installedCheckRegistry } from '@harness/kernel/gates/checks/registry'
import {
  bareKeyRejectedDiagnostic,
  overriddenReplacesCoreDiagnostic,
  reasonRequiredDiagnostic,
  resolveChecks
} from '@harness/kernel/gates/checks/resolver.js'
import {
  deriveBuiltinCrossCuttingDefaults,
  deriveWorkspacePackageDomains,
  LEGACY_PACKAGES_FILE,
  parsePnpmWorkspaceYaml
} from '@harness/workflow/tools/task-contract/blast-radius-domains'
import { parseRegistry } from '@harness/workflow/tools/task-contract/parse-registry'
import {
  classifyDocOwnersManifest,
  DOC_OWNERS_PATH,
  isUrlPointer,
  parseDocOwners,
  pointerToPath
} from '@harness/workflow/tools/doc-owners'
import { isCodeFile } from '@harness/workflow/tools/file-classify'
import { globToRegex } from '@harness/kernel/gates/glob-to-regex'
import { hardenedMeteringDeps } from '@harness/kernel/adapters/agents/claude-code/metering-io-guard'
import {
  type MeteringCapability,
  resolveMeteringCapability
} from '@harness/kernel/adapters/agents/claude-code/claude-code-transcript'
import {
  buildInitOps,
  CHECKS_FOLDER_PLACEHOLDER_PATH,
  CODEOWNERS_LINE,
  CLAUDE_POINTER_PATH,
  CONFIG_PATH,
  DOCTRINE_POINTER_PATH,
  DOCTRINE_POINTER_PATHS,
  GEMINI_SETTINGS_PATH,
  type HookDir,
  type InitContext,
  RETIRED_DOCTRINE_POINTER_PATH,
  REVIEW_WORKFLOW_PATH,
  ROLES_FOLDER_PLACEHOLDER_PATH,
  starterConfig,
  TRACKED_HOOK_DIR,
  GATE_TRIGGER_EVENT,
  GATE_TRIGGER_HEADING,
  GATE_TRIGGER_WORKFLOW_PATHS,
  type GitHubRead,
  readGateTriggerPolicy,
  readRepositoryIsPublic
} from '@harness/workflow/integration/artifacts.js'
import { ghApiGetAsync } from '@harness/kernel/adapters/code-host/github/gh.js'
import { CLAUDE_COMMAND_PATH } from '@harness/workflow/integration/claude-command-emitter.js'
import {
  CLAUDE_SETTINGS_PATH,
  CODEX_HOOKS_PATH,
  holdsLogSdkSource
} from '@harness/workflow/integration/claude-stop-hook-emitter.js'
import { inspectCommandHook } from '@attalabs/vinaya-log-sdk/hooks'
import { GEMINI_COMMAND_PATH } from '@harness/workflow/integration/gemini-command-emitter.js'
import { type DoctrineSource, resolveDoctrineRootInfo } from '@harness/workflow/tools/doctrine/resolve-doctrine.js'
import { detectVendoredVinaya } from '@harness/workflow/tools/self-host.js'
import {
  type BriefSection,
  GLOBAL_CONFIG_PATH,
  resolveLocalPacingOverride,
  findPersonalFile,
  isHardSetting,
  LOCAL_OVERRIDABLE_KEYS,
  LOCAL_CHOICE_KEYS,
  isLocalChoiceKey,
  resolveLocalChoices,
  LOCAL_STOP_KEYS,
  resolveLocalStop,
  isLocalNarrowingKey,
  LOCAL_NARROWING_KEYS,
  resolveLocalNarrowing,
  resolveAgentPackageServers,
  loadTrustAnchorConfigRead,
  personalFileKeys,
  resolveHardSettings,
  type TrustAnchorRead,
  globalChecksIgnoredWarning,
  isDefaultedAgentVendorPath,
  type ManagedManifest,
  loadConfig,
  loadTrustAnchorConfigAsync,
  type LogsDestination,
  readRepoCiSetup,
  resolveAgentVendors,
  resolveLogsHeaderValues,
  resolveLogsSetting,
  riskyPathMatcher,
  type VinayaConfig,
  VinayaConfigSchema,
  lintEnvDeclarations,
  allowBrokenSettings,
  brokenSettingsMessage,
  findBrokenSettings
} from '@harness/workflow/integration/config/compose.js'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import {
  describeFolderFallback,
  type FolderFallbackRecord,
  LOG_CONTEXT_LOOKUP_DEADLINE_MS,
  LOG_DESTINATION_ANCHOR_DEADLINE_MS,
  logsCredentialMissing,
  readFolderFallbackState,
  type ResolvedLogDestination,
  resolveLogDestinationFrom,
  withDeadline
} from '@harness/kernel/log/log-sink.js'
import {
  localSchemaDigest,
  schemaDigestFromStats,
  schemaDigestMismatch
} from '@harness/kernel/log/client/log-schema-digest.js'
import { resolveLogsReadHeadersFor } from '@harness/kernel/config/schema/config-schema.js'
import { statsUrlFrom } from '@harness/kernel/log/client/log-sync-server-source.js'
import { resolveOtlpAddress } from '@harness/kernel/log/otlp-address.js'
import { defaultBranchSettingsFrom, settingsFrom } from '@harness/kernel/config/loader/config-provider.js'
import { isUnattendedProcess, repoRootSync, runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'
import {
  branchProtectionConfigured,
  type BranchProtectionState,
  detectGitRepo,
  ghAuthStatus,
  type GhAuthStatus,
  foreignRawHooks,
  hookDirFromManifest,
  readCoreHooksPath,
  type RepoInfo,
  resolveHookDir
} from '@harness/kernel/connectors/git/detect.js'
import { localGateControl } from '@harness/kernel/gates/local-gate-control.js'
import { printJson } from '@harness/kernel/effects/envelope.js'
import { planGhPathFix } from '@harness/kernel/adapters/code-host/github/gh-path.js'
import { checksMissingEnvDeclaration, envDeclarationWarning } from '@harness/kernel/gates/checks/env-lint.js'
import { PROJECTS_REGISTRY_PATH } from '@harness/workflow/artifacts/registry-write.js'
import {
  type HookMergeOp,
  hookMergeLinkRefusal,
  inspectGitHook,
  isGitHook,
  managedBlockEncoding,
  refusedGitHooks,
  markerLines,
  renderBlock,
  resolveManagedBlockPath
} from '@harness/kernel/gates/ops.js'
import { packageRoot } from '../lib/package-root.js'
import { planHookRouting, UNTRACKED_HOOKS_WARNING } from './upgrade.js'
import { probeClaudeSandboxOnHost } from '@harness/workflow/loops/dev-review/dispatch/dispatch.js'
import { realConfinementPlatformDeps } from '@harness/kernel/adapters/agents/claude-code/sandbox.js'
import {
  type ConfinementPlatformDeps,
  LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV
} from '@harness/kernel/isolation/confinement.js'
import { runRealSandboxProbe, type SandboxProbeRunner } from '@harness/kernel/isolation/sandbox-probe.js'
import type { BunCheck } from '../lib/require-bun.js'

export type DoctorDeps = {
  detectRepo: () => Promise<RepoInfo | null>
  ghAuthStatus: () => Promise<GhAuthStatus>
  branchProtectionConfigured: (owner: string, repo: string) => Promise<BranchProtectionState>
  /** The GitHub reads behind the `gate-trigger` finding: the repository's visibility and its Actions policies. Throws, or resolves to nothing, when a read was not answered. */
  readGitHub: GitHubRead
  hookDirFor: (repoRoot: string) => HookDir
  readHooksPath: (repoRoot: string) => Promise<string | null>
  nodeVersion: () => string
  bunVersion: () => string | null
  /** What to say when there is no Bun. Omitted, nothing is said: only `realDeps` reads the real host. */
  bunMissingNotice?: (() => string) | undefined
  /** What to say of a version older than the minimum, or null when it is accepted. Omitted, every version is. */
  bunOldNotice?: ((version: string) => string | null) | undefined
  packageVersion: () => string
  meteringCapability: () => MeteringCapability
  /** Where this machine's log events go, and which variables its credential is named by — see `LogDestinationTarget`. */
  resolveLogDestination: () => Promise<LogDestinationTarget>
  /** Does the destination accept this machine's credential — answered without storing an event. */
  probeLogServer: (url: string, headers: Record<string, string> | undefined) => Promise<LogServerProbe>
  /** The destination server's event-schema digest, read from its stats route with this host's read credential — or why it was not read. Optional and injected like the fallback reader below; an omitted entry reports the digest as not checked, so a fixture never reaches the network for it. */
  readLogServerDigest?: (url: string) => Promise<LogServerDigestRead>
  /** This CLI's own event-schema digest. Omitted, `localSchemaDigest` — the log package's own. */
  localSchemaDigest?: () => string
  /** O3: the last time an unattended run fell back to the local folder although a server was configured — read from the machine-local state file the sink records it in, so the cause survives a launch path that keeps no standard error. `null` when none is recorded. Optional and injected so the check is provable with a fixture; an omitted entry falls back to the real per-repository reader, so every existing `DoctorDeps` constructor keeps compiling unchanged. */
  readLastLogFallback?: () => Promise<FolderFallbackRecord | null>
  /** The host facts and runner the dispatch's own sandbox probe uses. Omitted, no probe runs and no finding is reported: only `realDeps` reads the real host, so a test fixture never starts an agent. */
  agentSandboxProbe?: AgentSandboxProbeDeps
  /** The OpenTelemetry address this host resolves, through the sender's own rule, and the variables its credential is read from — see `OtlpAddressTarget`. Omitted, no `[logs-otlp]` finding is reported: only `realDeps` reads the host's settings. */
  resolveOtlpTarget?: () => Promise<OtlpAddressTarget>
  /** The default branch's configuration, for the settings the team locks. Omitted, the real read, made only when there is a personal file. */
  readDefaultBranchConfig?: () => Promise<TrustAnchorRead<VinayaConfig>>
}

/**
 * What the `[logs-otlp]` finding reports: whether this host resolves an OpenTelemetry address, and the `${VAR}` names
 * its `logs.otlp.headers` read the credential from. The resolved header values are never carried here, so no
 * credential can reach the report.
 */
export type OtlpAddressTarget = {
  address: { kind: 'address'; url: string } | { kind: 'none'; reason: string }
  credentialVars: string[]
}

/**
 * The pure half of the `[logs-otlp]` finding's resolution: the address through `resolveOtlpAddress`, the same rule
 * every send of a local copy goes through, and the variables named by the `logs.otlp.headers` of the settings that
 * rule reads — the default branch's when the process is unattended or on CI, the working tree's otherwise.
 */
export function otlpAddressTargetFrom(input: {
  localConfig: VinayaConfig | null
  trustAnchorConfig: VinayaConfig | null
  unattended: boolean
  env: NodeJS.ProcessEnv
}): OtlpAddressTarget {
  const decision = resolveOtlpAddress({
    localSettings: settingsFrom(input.localConfig),
    trustAnchorSettings: defaultBranchSettingsFrom(input.trustAnchorConfig),
    unattended: input.unattended,
    env: input.env
  })
  const anchored = input.unattended || Boolean(input.env.GITHUB_ACTIONS || input.env.CI)
  const logs = (anchored ? input.trustAnchorConfig : input.localConfig)?.logs
  const headers = logs ? logs.otlp?.headers : undefined
  const names = new Set<string>()
  for (const value of Object.values(headers ?? {})) {
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) names.add(match[1] as string)
  }
  return {
    address: decision.kind === 'address' ? { kind: 'address', url: decision.url } : decision,
    credentialVars: [...names]
  }
}

/** The I/O half: this host's settings, read the way the sender's own address decision reads them. */
export async function resolveOtlpTargetForDoctor(): Promise<OtlpAddressTarget> {
  const localConfig = loadConfig()
  const unattended = isUnattendedProcess(process.env)
  const anchored = unattended || Boolean(process.env.GITHUB_ACTIONS || process.env.CI)
  const trustAnchorConfig = anchored
    ? await withDeadline(
        loadTrustAnchorConfigAsync(undefined, { quiet: true }),
        LOG_DESTINATION_ANCHOR_DEADLINE_MS,
        null
      )
    : null
  return otlpAddressTargetFrom({ localConfig, trustAnchorConfig, unattended, env: process.env })
}

/** What the `agent-sandbox` finding reads from the host — each swapped by a test to prove the finding's outcomes without a Linux host or a real agent. */
export type AgentSandboxProbeDeps = {
  /** The platform, the sandbox tools and the Unix-socket opt-in, exactly as a dispatch reads them. */
  confinementPlatform: () => ConfinementPlatformDeps
  /** The absolute path of the `claude` binary on `PATH`, or `null` when there is none. */
  claudeBinary: () => string | null
  run: SandboxProbeRunner
}

function readVersion(): string {
  const pkg = JSON.parse(readFileSync(join(packageRoot(import.meta.url), 'package.json'), 'utf-8'))
  return pkg.version
}

/**
 * The `${VAR_NAME}` names any of these `logs` settings reference in a header
 * value, deduplicated. Exported for its own test: this is what "naming the
 * environment variable to fix" resolves to, so it is proved directly rather
 * than only through a fixture that hands the answer in.
 */
export function credentialVarNames(settings: ReadonlyArray<LogsDestination | null>): string[] {
  const names = new Set<string>()
  for (const setting of settings) {
    if (!setting || !('url' in setting)) continue
    for (const value of Object.values(setting.headers ?? {})) {
      for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) names.add(match[1] as string)
    }
  }
  return [...names]
}

/**
 * The pure half of the resolution below — the destination through the sink's
 * OWN decision function (`resolveLogDestinationFrom`, never a second reading
 * of `logs`), plus the variable names its credential is referenced by.
 *
 * Those names are the UNION of what the working tree's and the trust anchor's
 * own `logs.headers` reference, rather than a re-decision of which of the two
 * won: that precedence lives in the sink's decision function alone, and a
 * second copy of it here is exactly the drift this function avoids. Both
 * copies normally name the same variable, and naming one variable too many is
 * a strictly better failure than naming the wrong one. They are resolved for
 * EVERY destination kind, including `none`: a CI job holding no delivery
 * credential is the incident shape this whole check exists for, and it is the
 * case where naming the variable helps most.
 */
export function logDestinationTargetFrom(input: {
  localConfig: VinayaConfig | null
  trustAnchorConfig: VinayaConfig | null
  unattended: boolean
  env: NodeJS.ProcessEnv
  defaultFolder: string
  repoRoot?: string | null
}): LogDestinationTarget {
  return {
    destination: resolveLogDestinationFrom({
      ...input,
      localSettings: settingsFrom(input.localConfig),
      trustAnchorSettings: defaultBranchSettingsFrom(input.trustAnchorConfig)
    }),
    credentialVars: credentialVarNames([
      resolveLogsSetting(input.localConfig),
      resolveLogsSetting(input.trustAnchorConfig)
    ])
  }
}

/**
 * The destination the log sink itself would resolve for this process — the
 * I/O half: the configs, the repository identity, the default folder.
 *
 * Two things are deliberately taken from the sink rather than reimplemented,
 * because a doctor that reports a destination the sink would not use is worse
 * than no finding at all. The repository identity comes from the same
 * `resolveRepo` the sink's own default dep uses — which prefers `VINAYA_REPO`
 * over the origin remote, the shape every dispatched role's child runs in, so
 * the default folder cannot differ between the two. And the trust-anchor read
 * is bounded by the same deadline the sink bounds it with: past it the sink
 * degrades to a null anchor and its own fallback destination, so doctor has to
 * degrade identically or it reports an anchored server the sink abandoned —
 * and that read spawns a child process whose exit the pinned Bun can lose, so
 * unbounded it would hang doctor rather than merely disagree with it.
 *
 * A run on a CI host is classified unattended whatever `VINAYA_UNATTENDED`
 * says. Without that, a pull request's own working-tree `logs` value is
 * honoured verbatim, and this check would then POST that job's environment —
 * its own credentials among it — to a host the pull request under review
 * chose for itself. The trust-anchor gate exists to stop exactly that
 * redirection for delivery; a diagnostic that reaches the network must not be
 * the one caller that opts out of it. `GITHUB_ACTIONS` is the same signal the
 * sink's own host derivation reads.
 *
 * Exported so a per-call-site proof can invoke this exact wiring.
 */
export async function resolveLogDestinationForDoctor(): Promise<LogDestinationTarget> {
  const localConfig = loadConfig()
  const unattended = isUnattendedProcess(process.env) || Boolean(process.env.GITHUB_ACTIONS)
  // The trust-anchor read is bounded by the SAME deadline the sink bounds it
  // with (`LOG_DESTINATION_ANCHOR_DEADLINE_MS`, longer than the per-event
  // `LOG_CONTEXT_LOOKUP_DEADLINE_MS` the repo read below uses): past it the
  // sink degrades to a null anchor and its folder fallback, so doctor must
  // degrade identically or it would report a folder the sink no longer uses —
  // on a Mac, exactly the destination the deadline fix teaches the sink to
  // deliver to.
  const trustAnchorConfig = unattended
    ? await withDeadline(
        loadTrustAnchorConfigAsync(undefined, { quiet: true }),
        LOG_DESTINATION_ANCHOR_DEADLINE_MS,
        null
      )
    : null
  // Bounded for the same reason the anchor read above is, and by the same
  // deadline: the sink wraps this identical lookup too, and a git child whose
  // exit is lost must degrade the command, never hang it.
  const repo = await withDeadline(resolveRepo(), LOG_CONTEXT_LOOKUP_DEADLINE_MS, null)
  return logDestinationTargetFrom({
    localConfig,
    trustAnchorConfig,
    unattended,
    env: process.env,
    defaultFolder: join(await runtimeDirForRepoAsync(repo), 'logs'),
    repoRoot: repoRootSync()
  })
}

/**
 * One POST of an EMPTY body to the destination's own ingest route: it
 * authenticates this machine and stores nothing (see this check's own section
 * below).
 *
 * Only a `2xx` is an acceptance. `401`/`403` is the credential being refused;
 * every other status is the destination refusing the delivery for some other
 * reason, and is reported as such rather than as health — a `404` from a
 * mistyped path is produced before the token is ever checked, a `500` is what
 * a server whose own ingest secret is unset answers, and either discards
 * every event exactly as silently as the `401` this check was written after.
 * A throw is the network, not the destination — an offline machine loses
 * nothing, since its events wait in the local retry queue.
 *
 * Exported so a per-call-site proof can invoke this exact wiring.
 */
export async function probeLogDestinationServer(
  url: string,
  headers: Record<string, string> | undefined
): Promise<LogServerProbe> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...(headers ?? {}), 'content-type': 'application/x-ndjson' },
      body: '',
      signal: AbortSignal.timeout(LOG_DESTINATION_PROBE_TIMEOUT_MS)
    })
    // Never read, only released: the answer this check needs is the status,
    // and an unconsumed body can hold a socket open past the command.
    await response.body?.cancel().catch(() => {})
    const status = response.status
    if (status === 401 || status === 403) return { kind: 'credential-rejected', status }
    if (status >= 200 && status < 300) return { kind: 'accepted', status }
    return { kind: 'refused', status }
  } catch (err) {
    return { kind: 'unreachable', detail: firstLine(err) }
  }
}

/**
 * The destination's `schema_digest`, read from its stats route — only when
 * this host holds the read credential (`logs.readHeaders`, set beside this
 * same `logs.url`, every `${VAR}` it references set). The stats route takes
 * the read token alone, and a host that holds only the ingest credential is
 * the common case: it is never sent a
 * request it cannot authenticate, and the finding says the digest went
 * unchecked instead. A refusal or a network failure is `unread`, never a
 * mismatch — the answer that would decide it never arrived.
 *
 * Exported so a per-call-site proof can invoke this exact wiring.
 */
export async function readLogServerDigestReal(url: string): Promise<LogServerDigestRead> {
  const raw = resolveLogsReadHeadersFor(url, loadConfig())
  if (raw === undefined) return { kind: 'no-read-credential' }
  const variables = credentialVarNames([{ url, headers: raw }])
  if (logsCredentialMissing(raw, process.env)) {
    return { kind: 'read-variable-unset', variables: variables.filter((name) => !process.env[name]) }
  }
  try {
    const response = await fetch(statsUrlFrom(url), {
      method: 'GET',
      headers: { ...(resolveLogsHeaderValues(raw, process.env) ?? {}) },
      signal: AbortSignal.timeout(LOG_DESTINATION_PROBE_TIMEOUT_MS)
    })
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 401 || response.status === 403) {
        return { kind: 'read-refused', status: response.status, variables }
      }
      return { kind: 'unread', detail: `the stats route answered HTTP ${response.status}` }
    }
    return { kind: 'read', digest: schemaDigestFromStats(await response.json()) }
  } catch (err) {
    return { kind: 'unread', detail: firstLine(err) }
  }
}

/** The version the `bun` on the PATH reports, whatever runtime this command runs on; null when there is none. */
function readPathBunVersion(check: BunCheck): string | null {
  const bun = check.find()
  if (bun === null) return null
  return check.version?.(bun) ?? `found at ${bun}, but it did not report a version`
}

/** How long doctor waits for one GitHub read before it reports the answer as not read. */
const GITHUB_READ_DEADLINE_MS = 15_000

/** Exported so a per-call-site hardening proof can invoke this exact wiring, not a reimplementation of it. */
export function realDeps(check?: BunCheck): DoctorDeps {
  return {
    detectRepo: detectGitRepo,
    ghAuthStatus,
    branchProtectionConfigured,
    readGitHub: (path) => withDeadline<unknown>(ghApiGetAsync(path), GITHUB_READ_DEADLINE_MS, undefined),
    hookDirFor: resolveHookDir,
    readHooksPath: readCoreHooksPath,
    nodeVersion: () => process.version,
    bunVersion: () => (check ? readPathBunVersion(check) : null),
    bunMissingNotice: check ? () => check.missingNotice() : undefined,
    bunOldNotice: check ? (version) => check.oldNotice?.(version) ?? null : undefined,
    packageVersion: readVersion,
    meteringCapability: () => resolveMeteringCapability(hardenedMeteringDeps()),
    resolveLogDestination: resolveLogDestinationForDoctor,
    probeLogServer: probeLogDestinationServer,
    readLastLogFallback: readLastLogFallbackReal,
    readLogServerDigest: readLogServerDigestReal,
    localSchemaDigest,
    resolveOtlpTarget: resolveOtlpTargetForDoctor,
    agentSandboxProbe: {
      confinementPlatform: realConfinementPlatformDeps,
      claudeBinary: () => executableOnPath('claude'),
      run: runRealSandboxProbe
    }
  }
}

/** A pure `PATH` scan for an executable file, never a subprocess spawn — the same discipline as `diagnoseVinayaOnPath`. */
function executableOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // not here
    }
  }
  return null
}

/** The real per-repository read of the O3 fallback state file — the default when a `DoctorDeps` omits its own `readLastLogFallback`. Bounded like every other forge read doctor makes. */
async function readLastLogFallbackReal(): Promise<FolderFallbackRecord | null> {
  return readFolderFallbackState(await withDeadline(resolveRepo(), LOG_CONTEXT_LOOKUP_DEADLINE_MS, null))
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------
export type Severity = 'ok' | 'info' | 'warn' | 'error'
export type Finding = { check: string; severity: Severity; message: string }

const ok = (check: string, message: string): Finding => ({ check, severity: 'ok', message })
const info = (check: string, message: string): Finding => ({ check, severity: 'info', message })
const warn = (check: string, message: string): Finding => ({ check, severity: 'warn', message })
const error = (check: string, message: string): Finding => ({ check, severity: 'error', message })

// ---------------------------------------------------------------------------
// vinaya.config.json — read without the cwd-walking loadConfig(), same reason
// init.ts/eject.ts avoid it: doctor must diagnose <repoRoot>'s own file, never
// an ancestor repo's config.
// ---------------------------------------------------------------------------
type ConfigRead = { kind: 'missing' } | { kind: 'invalid'; error: string } | { kind: 'ok'; config: VinayaConfig }

function readConfig(repoRoot: string): ConfigRead {
  const p = join(repoRoot, CONFIG_PATH)
  if (!existsSync(p)) return { kind: 'missing' }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(p, 'utf-8'))
  } catch (err) {
    return { kind: 'invalid', error: `invalid JSON: ${(err as Error).message}` }
  }
  const parsed = VinayaConfigSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      kind: 'invalid',
      error: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    }
  }
  return { kind: 'ok', config: parsed.data }
}

function labelForPath(path: string): string {
  if (path === CONFIG_PATH) return 'config'
  if (path === DOCTRINE_POINTER_PATH || path === CLAUDE_POINTER_PATH) return 'doctrine-pointer'
  if (path === GEMINI_SETTINGS_PATH) return 'gemini-settings'
  if (path.startsWith('.agents/skills/')) return 'agent-skills'
  if (path === CLAUDE_COMMAND_PATH) return 'claude-command'
  if (path === CLAUDE_SETTINGS_PATH) return 'claude-stop-hook'
  if (path === CODEX_HOOKS_PATH) return 'codex-log-hooks'
  if (path === GEMINI_COMMAND_PATH) return 'gemini-command'
  if (path === CHECKS_FOLDER_PLACEHOLDER_PATH || path === ROLES_FOLDER_PLACEHOLDER_PATH) return 'scaffold-folders'
  return 'workflows'
}

// ---------------------------------------------------------------------------
// Checks 1/2/3/4 — hooks, workflows, config, AGENTS.md — one pass over the
// SAME op list `vinaya init` builds (lib/artifacts.ts), classified against
// disk + the manifest instead of applied.
// ---------------------------------------------------------------------------
function unclearHookMessage(path: string): string {
  return `${path} has unclear Vinaya marker lines — remove the extra marker lines by hand.`
}

function diagnoseInstall(
  repoRoot: string,
  ctx: InitContext,
  manifest: ManagedManifest
): { findings: Finding[]; hasDrift: boolean } {
  const findings: Finding[] = []
  let hasDrift = false
  const ownedFiles = new Set(manifest.files)
  const blockKey = (path: string, marker: string) => `${path}::${marker}`
  const ownedBlocks = new Set(manifest.blocks.map((b) => blockKey(b.path, b.marker)))

  for (const op of buildInitOps(ctx)) {
    if (op.kind === 'create-file') {
      const check = labelForPath(op.path)
      const abs = join(repoRoot, op.path)
      const exists = existsSync(abs)
      const owned = ownedFiles.has(op.path) || isDefaultedAgentVendorPath(op.path, manifest)

      if (!exists) {
        findings.push(
          owned
            ? error(check, `${op.path} is recorded as vinaya-managed but missing on disk — run \`vinaya upgrade\`.`)
            : DOCTRINE_POINTER_PATHS.includes(op.path)
              ? error(check, `${op.path} is not installed — run \`vinaya upgrade\`.`)
              : error(check, `${op.path} is not installed — run \`vinaya init\`.`)
        )
        continue
      }

      const content = readFileSync(abs, 'utf-8')
      if (!owned) {
        findings.push(
          content === op.content
            ? warn(check, `${op.path} has vinaya's own content but isn't recorded in the manifest.`)
            : info(check, `${op.path} exists but is foreign content — not vinaya-managed, left untouched.`)
        )
        continue
      }

      if (op.path === CONFIG_PATH || op.path === DOC_OWNERS_PATH) {
        // vinaya.config.json's semantic content (rings/checks/briefSchema)
        // and .vinaya/doc-owners' bindings are BOTH adopter-owned from day
        // one — doctor never diffs either byte-for-byte. Found live: without
        // this exemption, any real binding added after install reads as
        // "drift" from the pristine empty starter, and doctor's own warning
        // recommends `vinaya upgrade` — which (before this fix) would
        // silently regenerate the file back to empty, destroying the
        // binding. Same fix shape, same reasoning, as CONFIG_PATH.
        findings.push(ok(check, `${op.path} present and vinaya-managed.`))
        continue
      }

      if (content === op.content) {
        findings.push(ok(check, `${op.path} matches the installed package's generated content.`))
      } else {
        hasDrift = true
        findings.push(
          warn(check, `${op.path} has drifted from the installed package's generated content — run \`vinaya upgrade\`.`)
        )
      }
    } else if (op.kind === 'managed-block') {
      const check = 'hooks'
      const abs = resolveManagedBlockPath(repoRoot, op.path)
      const owned = ownedBlocks.has(blockKey(op.path, op.marker))

      if (!existsSync(abs)) {
        findings.push(
          owned
            ? error(
                check,
                `${op.path} is missing — likely a fresh clone (raw git hooks aren't tracked by git). Run \`vinaya upgrade\` to restore it.`
              )
            : info(check, `${op.path} is not installed.`)
        )
        continue
      }

      const content = readFileSync(abs, managedBlockEncoding(op.marker, op.comment))
      const hookState = isGitHook(op.marker, op.comment) ? inspectGitHook(op, content).state : undefined
      if (hookState === 'non-shell') {
        findings.push(error(check, `${op.path} is not a shell script.`))
        continue
      }
      if (hookState === 'unclear') {
        findings.push(error(check, unclearHookMessage(op.path)))
        continue
      }
      const { begin, end } = markerLines(op.marker, op.comment)
      const hasMarkers =
        hookState === undefined ? content.includes(begin) && content.includes(end) : hookState !== 'missing'

      if (!hasMarkers) {
        findings.push(
          owned
            ? error(check, `${op.path}'s vinaya-managed block is missing or corrupted — run \`vinaya upgrade\`.`)
            : info(check, `${op.path} exists with no vinaya-managed block.`)
        )
        continue
      }

      if (hookState === 'legacy-shared') {
        hasDrift = true
        findings.push(error(check, `${op.path} has an unsafe shared hook layout — run \`vinaya upgrade\`.`))
      } else if (!owned) {
        findings.push(warn(check, `${op.path} has a vinaya-managed block that isn't recorded in the manifest.`))
      } else if (hookState === 'current' || (hookState === undefined && content.includes(renderBlock(op)))) {
        findings.push(ok(check, `${op.path}'s managed block matches the installed package's generator.`))
      } else {
        hasDrift = true
        findings.push(
          warn(
            check,
            `${op.path}'s managed block has drifted from the installed package's generator — run \`vinaya upgrade\`.`
          )
        )
      }

      if (op.mode !== undefined && (statSync(abs).mode & 0o111) === 0) {
        findings.push(error(check, `${op.path} is not executable.`))
      }
    } else if (op.kind === 'hook-merge') {
      const result = diagnoseHookMerge(repoRoot, op)
      findings.push(...result.findings)
      if (result.hasDrift) hasDrift = true
    }
  }

  // The pointer's former name: nothing generates it, so the op pass above
  // never sees it — a manifest still recording it is an install `upgrade`
  // has not yet moved to `AGENTS.md`.
  if (ownedFiles.has(RETIRED_DOCTRINE_POINTER_PATH)) {
    hasDrift = true
    findings.push(
      warn(
        'doctrine-pointer',
        `${RETIRED_DOCTRINE_POINTER_PATH} is retired — no agent tool reads it; run \`vinaya upgrade\` to replace it with ${DOCTRINE_POINTER_PATH}.`
      )
    )
  }

  return { findings, hasDrift }
}

/**
 * A settings or hooks file the hooks are merged into (a Claude Code settings
 * file, a Codex hooks file), checked hook by hook and event by event through
 * the Log SDK's own reading of it: each hook this command line installs must
 * be there once, in the exact command it would write — a Log hook in another
 * version or launch shape is drift, named with the event and the command
 * found. A file `upgrade` creates (`createOnUpgrade`) is an error when
 * missing, like any other install artifact; one only `init` creates was
 * simply never installed, and is reported with the command that installs it.
 */
function diagnoseHookMerge(repoRoot: string, op: HookMergeOp): { findings: Finding[]; hasDrift: boolean } {
  const check = labelForPath(op.path)
  const abs = join(repoRoot, op.path)
  // A symbolic link on the path is refused by `init` and `upgrade` alike, so
  // doctor reports that refusal rather than reading through the link.
  const linkRefusal = hookMergeLinkRefusal(op, repoRoot)
  if (linkRefusal !== undefined) return { findings: [warn(check, `${linkRefusal}.`)], hasDrift: true }
  if (!existsSync(abs)) {
    return op.createOnUpgrade
      ? { findings: [error(check, `${op.path} is not installed — run \`vinaya upgrade\`.`)], hasDrift: true }
      : { findings: [info(check, `${op.path} is not installed — run \`vinaya init\` to install it.`)], hasDrift: false }
  }
  const text = readFileSync(abs, 'utf-8')
  const findings: Finding[] = []
  for (const hook of op.hooks) {
    const inspected = inspectCommandHook(text, hook, op.path)
    if (!inspected.ok) return { findings: [warn(check, inspected.message)], hasDrift: true }
    for (const state of inspected.events) {
      if (state.state === 'missing') {
        findings.push(
          warn(check, `${op.path} has no \`${hook.command}\` hook for ${state.event} — run \`vinaya upgrade\`.`)
        )
      } else if (state.state === 'duplicate') {
        findings.push(
          warn(
            check,
            `${op.path} holds the \`${hook.command}\` hook ${state.count} times for ${state.event}, so it would ` +
              'record each event more than once — run `vinaya upgrade` to keep one.'
          )
        )
      } else if (state.state === 'other' && state.found === hook.command) {
        findings.push(
          warn(
            check,
            `${op.path} runs \`${hook.command}\` for ${state.event} with other settings than this command line ` +
              'installs — run `vinaya upgrade`.'
          )
        )
      } else if (state.state === 'other') {
        findings.push(
          warn(
            check,
            `${op.path} runs \`${state.found}\` for ${state.event}, not the \`${hook.command}\` this command line ` +
              'installs (another version or launch shape) — run `vinaya upgrade`.'
          )
        )
      }
    }
  }
  if (findings.length > 0) return { findings, hasDrift: true }
  return { findings: [ok(check, `${op.path} carries every hook the installed package installs.`)], hasDrift: false }
}

// ---------------------------------------------------------------------------
// Hook routing — does ring 0 actually FIRE in this working copy?
// `diagnoseInstall` above answers "are the hook files present and current";
// this answers the orthogonal question of whether git is wired to run them.
// A tracked-hooks install is exactly where the two diverge: the files survive
// every clone (they are committed), but `core.hooksPath` is per-clone git
// config that git cannot version — a fresh clone has current hook files and
// zero enforcement until the one arming command is run. Legacy `.git/hooks`
// installs get the inverse warning: wired here, absent everywhere else.
// ---------------------------------------------------------------------------
async function diagnoseHookRouting(
  repoRoot: string,
  hookDir: HookDir,
  readHooksPath: (repoRoot: string) => Promise<string | null>,
  manifest: ManagedManifest
): Promise<Finding[]> {
  if (hookDir === TRACKED_HOOK_DIR) {
    const value = await readHooksPath(repoRoot)
    // The same predicate the dispatch readiness reads, so the two cannot
    // disagree: routing, the directory, and the required hooks being runnable.
    const gate = localGateControl(repoRoot, hookDir, value)
    if (gate.active) {
      return [ok('hooks', `core.hooksPath routes git at the tracked ${TRACKED_HOOK_DIR} directory — ring 0 is armed.`)]
    }
    if (value === TRACKED_HOOK_DIR) return [error('hooks', `${gate.detail} ${gate.remedy}`)]
    // Never hand the user an arming command that would silently disable
    // their own hooks: arming makes git ignore `.git/hooks` entirely, and
    // this machine may hold active raw hooks the migrating machine could not
    // see (raw hooks never travel with a clone). Same `foreignRawHooks` list
    // `upgrade`'s arm guard refuses on, so the two surfaces cannot disagree.
    const foreign = foreignRawHooks(repoRoot)
    if (foreign.length > 0) {
      return [
        error(
          'hooks',
          `ring 0 is INERT in this working copy — hooks are tracked at ${TRACKED_HOOK_DIR} but core.hooksPath is ` +
            `${value ? `set to '${value}'` : 'not set'}, AND arming it would silently disable ` +
            `${foreign.map((f) => `.git/hooks/${f}`).join(', ')} (active raw hook${foreign.length === 1 ? '' : 's'} ` +
            'vinaya does not manage — git runs ONLY the core.hooksPath directory once it is set). Move ' +
            `${foreign.length === 1 ? 'it' : 'them'} into ${TRACKED_HOOK_DIR}/ (and commit) or remove ` +
            `${foreign.length === 1 ? 'it' : 'them'} first, then run \`git config core.hooksPath ${TRACKED_HOOK_DIR}\`.`
        )
      ]
    }
    return [
      error(
        'hooks',
        `ring 0 is INERT in this working copy — hooks are tracked at ${TRACKED_HOOK_DIR} but core.hooksPath is ` +
          `${value ? `set to '${value}'` : 'not set'} (git config is never cloned). ` +
          `Run \`git config core.hooksPath ${TRACKED_HOOK_DIR}\` once per clone (or \`vinaya upgrade\`) to arm them.`
      )
    ]
  }
  if (hookDir === '.git/hooks') {
    // Same predicate dispatch refuses on: a legacy install whose hooks are
    // missing or not executable is inert here, not merely untracked.
    const value = await readHooksPath(repoRoot)
    const gate = localGateControl(repoRoot, hookDir, value)
    if (!gate.active) return [error('hooks', `${gate.detail} ${gate.remedy}`)]
    const clones = `${UNTRACKED_HOOKS_WARNING} — teammates, fresh clones and their worktrees have no hooks until`
    // The question `upgrade` itself asks before it moves the hooks, so the advice cannot name a move it refuses.
    const { blockedReason } = planHookRouting(repoRoot, manifest, hookDir, value)
    if (blockedReason === null) {
      return [
        warn(
          'hooks',
          `${clones} they run \`vinaya init\` or \`vinaya upgrade\`. ` +
            `Run \`vinaya upgrade\` to migrate hooks to the tracked ${TRACKED_HOOK_DIR} directory.`
        )
      ]
    }
    // Without the recorded selection, `init` installs for every agent and writes that into the clone's configuration.
    const agents = [...resolveAgentVendors(manifest)].sort().join(',') || 'none'
    // Neither way works with a hook in another language: `init` refuses it, and `upgrade` adds no block to it.
    const notShell = refusedGitHooks(repoRoot, hookDir)
      .filter((hook) => hook.reason === 'non-shell')
      .map((hook) => hook.path)
    const first =
      notShell.length === 0
        ? ''
        : `Before either way, replace ${notShell.join(', ')} with a shell script that calls your program, kept ` +
          'under another name: neither way works with a hook that is not a shell script. '
    return [
      warn(
        'hooks',
        `${clones} they are installed there. \`vinaya upgrade\` will not move them to the tracked ` +
          `${TRACKED_HOOK_DIR} directory: ${blockedReason}. ${first}Either move your own hooks, and each hook file holding ` +
          `your own lines (the whole file, not the lines alone), from .git/hooks into ${TRACKED_HOOK_DIR}/, run ` +
          '`vinaya upgrade`, and commit the files it names; or keep this layout, and in each ' +
          `fresh clone install your project's own hooks first and run \`vinaya init --agents=${agents}\` after that. ` +
          `The order matters: in a clone with no active hook, init points git at ${TRACKED_HOOK_DIR}/, and hooks ` +
          'installed in .git/hooks later never run.'
      )
    ]
  }
  // `.husky` — the adopter's own hook manager owns per-clone wiring (its
  // `prepare` script); vinaya has nothing to diagnose beyond file presence.
  return []
}

// ---------------------------------------------------------------------------
// Check 7 — custom checks: every `checks` entry's `run` path exists.
// Registration shape itself is already enforced by the schema parse that
// produced `config` (loud failure surfaces at the top level, see runDoctor).
// ---------------------------------------------------------------------------
function diagnoseCustomChecks(repoRoot: string, config: VinayaConfig): Finding[] {
  const findings: Finding[] = []
  for (const [name, entry] of Object.entries(config.checks ?? {})) {
    const scriptAbs = join(repoRoot, entry.run)
    findings.push(
      existsSync(scriptAbs)
        ? ok('checks', `custom check '${name}' → ${entry.run}`)
        : error('checks', `custom check '${name}' points at a missing script: ${entry.run}`)
    )
  }
  return findings
}

// ---------------------------------------------------------------------------
// doc-owners health — repo-wide, not diff-scoped. C5 (`evaluateC5`,
// harness/processes/vinaya-strict/tools/doc-owners.ts:234) only ever tests a binding's glob
// against the CURRENT PR'S changed files; a binding whose glob matches zero
// files ANYWHERE in the repo (the code it names was deleted or renamed
// wholesale) never fires on any diff, ever again, and is structurally
// indistinguishable to C5 from a healthy binding nothing happened to touch.
// This walks every tracked file once per `doctor` run instead, so a dead
// binding surfaces even though no diff would ever trigger it. Mirrors the
// dangling-pointer check `evaluateC5` already does (lines 278-284), but
// unconditionally — not gated on the glob having fired first.
//
// Scope, precisely: this answers ONLY "does this glob match anything that
// exists right now" against a single repo snapshot. It does NOT reason about
// diff history or which globs are technically alive but practically never
// touched by a typical PR — that is a different, harder question this
// diagnostic deliberately does not attempt.
// ---------------------------------------------------------------------------
function listTrackedFiles(repoRoot: string): string[] {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0')
      .filter(Boolean)
  } catch {
    return []
  }
}

function diagnoseRiskyChanges(repoRoot: string, config: VinayaConfig | null): Finding[] {
  const list = config?.riskyChanges ?? []
  if (list.length === 0) return []
  const files = listTrackedFiles(repoRoot)
  return list.flatMap(({ name, paths }) =>
    paths.flatMap((path) =>
      files.some(riskyPathMatcher(path))
        ? []
        : [
            warn(
              'riskyChanges',
              `${JSON.stringify(name)} lists ${JSON.stringify(path)}, which matches no tracked file.`
            )
          ]
    )
  )
}

function diagnoseDocOwnersHealth(repoRoot: string): Finding[] {
  const path = join(repoRoot, DOC_OWNERS_PATH)
  const content = existsSync(path) ? readFileSync(path, 'utf-8') : null
  const state = classifyDocOwnersManifest(content)
  if (state === 'absent' || state === 'empty') return []

  // `parseDocOwners`'s own malformed-line `errors` are C5's job on the
  // `vinaya check`/`vinaya pr report` path today — surfacing a second copy
  // here would be scope creep this diagnostic doesn't take on.
  const { bindings } = parseDocOwners(content as string)
  if (bindings.length === 0) return []

  // `isCodeFile` is load-bearing here, not optional: `evaluateC5` only ever
  // tests a binding's glob against `changed.filter(isCodeFile)`, so a binding
  // whose glob matches only non-code files is exactly as unfireable, from
  // C5's point of view, as one matching nothing at all. Skipping this filter
  // would report "healthy" on a binding just as dead as the one a real
  // regression measured.
  const codeFiles = listTrackedFiles(repoRoot).filter(isCodeFile)

  const findings: Finding[] = []
  for (const b of bindings) {
    let flagged = false

    const re = globToRegex(b.glob)
    if (!codeFiles.some((f) => re.test(f))) {
      flagged = true
      findings.push(
        warn(
          'doc-owners',
          `${DOC_OWNERS_PATH}:${b.lineNum} binds glob '${b.glob}', which matches none of the ${codeFiles.length} ` +
            'tracked code file(s) in this repo — the code it names may have been deleted, renamed, or never ' +
            "existed. Repoint the binding to the code's new location, or remove it."
        )
      )
    }

    // Independent of the glob-match check above — a binding can be flagged
    // for either reason, both, or neither.
    if (!isUrlPointer(b.pointer)) {
      const pointerPath = join(repoRoot, pointerToPath(b.pointer))
      if (!existsSync(pointerPath)) {
        flagged = true
        findings.push(
          warn(
            'doc-owners',
            `${DOC_OWNERS_PATH}:${b.lineNum} points to ${b.pointer}, which does not exist on disk. Repoint the ` +
              'binding, or add the missing doc.'
          )
        )
      }
    }

    if (!flagged) {
      findings.push(ok('doc-owners', `${DOC_OWNERS_PATH}:${b.lineNum} — '${b.glob}' → ${b.pointer} is live.`))
    }
  }

  return findings
}

// ---------------------------------------------------------------------------
// blast-radius diagnostic — permanent, unconditioned on install state:
// `checkBlastRadiusScope` (the Vinaya process's `issue-validation.ts`, run
// from `harness/processes/vinaya-strict/thinking/planner/tools/open-issue.ts`) now derives its `packages/*`
// collision domains live from `package.json` `workspaces` and ships a
// built-in cross-cutting default set (lockfile/monorepo-config/CI/git-hooks
// presence-checks) — see `blast-radius-domains.ts`. The legacy static
// packages file is additive, not required, and this diagnostic is what
// tells an adopter that: an absent file gets an `info` confirming the check
// is live and not dormant; a present file gets a `warn` naming it deprecated
// and listing exactly which of its entries (if any) aren't already covered by
// derivation + defaults + `vinaya.config.json`'s `blastRadius.extraDomains` —
// the adopter's migration checklist before deleting it.
// ---------------------------------------------------------------------------

/**
 * Same shape as `open-issue.ts`'s `readWorkspaces` — repeated here rather
 * than shared because doctor's repoRoot is a diagnosed target, not
 * the Vinaya repository's own checkout. Reads BOTH `package.json`'s `workspaces` array
 * and `pnpm-workspace.yaml`'s `packages:` list: pnpm does not honor a
 * `workspaces` key in `package.json` at all, so a pnpm adopter's real
 * workspace glob lives only in the YAML file.
 */
function readWorkspacesForDoctor(repoRoot: string): string[] {
  const fromPackageJson = (): string[] => {
    try {
      const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf-8')) as { workspaces?: unknown }
      return Array.isArray(pkg.workspaces) ? pkg.workspaces.filter((w): w is string => typeof w === 'string') : []
    } catch {
      return []
    }
  }
  const fromPnpmWorkspaceYaml = (): string[] => {
    try {
      return parsePnpmWorkspaceYaml(readFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'utf-8'))
    } catch {
      return []
    }
  }
  return [...fromPackageJson(), ...fromPnpmWorkspaceYaml()]
}

function listChildDirsForDoctor(dir: string, repoRoot: string): string[] {
  try {
    return readdirSync(join(repoRoot, dir), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch {
    return []
  }
}

function diagnoseBlastRadiusDeprecation(repoRoot: string, config: VinayaConfig | null): Finding[] {
  const derived = deriveWorkspacePackageDomains(readWorkspacesForDoctor(repoRoot), (dir) =>
    listChildDirsForDoctor(dir, repoRoot)
  )
  const defaults = deriveBuiltinCrossCuttingDefaults((p) => existsSync(join(repoRoot, p)))
  const covered = new Set([...derived, ...defaults])
  const configExtra = new Set(config?.blastRadius?.extraDomains ?? [])

  const legacyPath = join(repoRoot, LEGACY_PACKAGES_FILE)
  if (!existsSync(legacyPath)) {
    return [
      info(
        'blast-radius',
        `checkBlastRadiusScope is active via live derivation (${derived.length} packages/* domain(s)) + built-in defaults (${defaults.length} present) — no ${LEGACY_PACKAGES_FILE}, and the check is not dormant.`
      )
    ]
  }

  const legacyEntries = readFileSync(legacyPath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
  const uncovered = legacyEntries.filter((e) => !covered.has(e) && !configExtra.has(e))

  const migrationNote =
    uncovered.length === 0
      ? 'every entry is already covered by live derivation, the built-in defaults, or vinaya.config.json blastRadius.extraDomains — the file can be deleted.'
      : `migrate ${uncovered.length} entr${uncovered.length === 1 ? 'y' : 'ies'} not yet covered before deleting it: ${uncovered.join(', ')}.`

  return [
    warn(
      'blast-radius',
      `${LEGACY_PACKAGES_FILE} is deprecated — checkBlastRadiusScope now derives packages/* domains live and ships built-in cross-cutting defaults. Declare anything beyond those in vinaya.config.json's blastRadius.extraDomains instead. ${migrationNote}`
    )
  ]
}

// ---------------------------------------------------------------------------
// brief-schema divergence — REPORT, never mutate.
//
// `briefSchema` is adopter-owned, so `upgrade` correctly never rewrites it.
// Before this diagnostic, nothing else looked at it either, and the two
// facts got conflated: ownership means vinaya must not OVERWRITE the key, not
// that vinaya cannot REPORT on it. A builtin deleted to work around a vinaya
// defect therefore stayed deleted and stayed invisible — no command surfaced
// it, no later upgrade repaired it. Found live on `siot-david-marino/poc-executor`,
// where `closesN` was dropped to get an upgrade PR open at all, merged in that
// state, and left `closes-n` silently unenforced on every task branch.
//
// `info` severity, deliberately: an adopter running without a builtin is
// exercising legitimate configuration and must not be failed into a shape they
// rejected. The goal is to make the divergence visible once, not to restore the
// default. `briefSchema.ack` is how a considered choice goes quiet while an
// accidental one keeps surfacing.
//
// Only ABSENCE relative to `starterConfig()` is reported. Extra sections — a
// second builtin, or an adopter's own heading/field/phrase matcher — are
// additions, not weakenings, and naming them would be exactly the nagging this
// is built to avoid. Custom matcher forms are ignored entirely: they carry no
// `builtin` key, so they can neither satisfy nor contradict a shipped default.
// ---------------------------------------------------------------------------
const BRIEF_KIND_LABEL: Record<'pr' | 'issue', string> = {
  pr: 'PR bodies',
  issue: 'task Issue bodies'
}

/** The `builtin` names in a section list, in declaration order. Non-builtin matcher forms yield nothing. */
function builtinsIn(sections: BriefSection[] | undefined): string[] {
  return (sections ?? []).flatMap((s) => ('builtin' in s ? [s.builtin] : []))
}

export function diagnoseBriefSchemaDrift(config: VinayaConfig | null): Finding[] {
  // A missing/invalid config is already an `error` finding from the caller;
  // re-reporting every builtin as absent there would bury it in noise.
  if (!config) return []

  const shipped = starterConfig().briefSchema
  const acked = new Set<string>(config.briefSchema?.ack ?? [])
  const findings: Finding[] = []

  for (const kind of ['pr', 'issue'] as const) {
    const expected = builtinsIn(shipped?.[kind]?.sections)
    if (expected.length === 0) continue

    // `undefined` sections and `[]` sections are the same weakening here —
    // an absent `briefSchema.pr` block means `forge-write.ts` validates a PR
    // body against an empty section set, which is the gate being off, not the
    // gate being adopter-shaped. Both paths land on the same missing list.
    const present = new Set(builtinsIn(config.briefSchema?.[kind]?.sections))
    const missing = expected.filter((b) => !present.has(b) && !acked.has(b))
    if (missing.length === 0) continue

    findings.push(
      info(
        'brief-schema',
        `briefSchema.${kind} is missing ${missing.length} builtin${missing.length === 1 ? '' : 's'} the shipped default declares for ${BRIEF_KIND_LABEL[kind]}: ${missing.join(', ')}. ` +
          'This is adopter-owned config — `vinaya upgrade` will never restore it, and nothing else reports it. ' +
          'If the omission is deliberate, list those names in `briefSchema.ack` to silence this; if it was a workaround for a vinaya defect, check whether that defect is fixed and the builtin can come back.'
      )
    )
  }

  return findings
}

// ---------------------------------------------------------------------------
// env-loss diagnostics — permanent (not warn-phase-only like `vinaya
// check`'s equivalent print): a check reading `process.env`/`Bun.env`/
// `Deno.env` directly with no `env` declaration, across BOTH the core
// registry and this repo's own `vinaya.config.json` custom checks. Shares
// the exact same grep heuristic `vinaya check` uses (`lib/env-lint.ts`) so
// the two surfaces can't drift apart. `info` severity — this never fails
// `vinaya doctor`'s exit code, matching the "not a wall of noise" scope:
// the heuristic only fires on checks that genuinely have no declaration,
// which core checks won't, since each was audited for one.
// ---------------------------------------------------------------------------
function diagnoseEnvDeclarations(repoRoot: string, config: VinayaConfig | null): Finding[] {
  // The RESOLVED set, not the pre-flip `[...core, ...custom]` concat: after
  // the execution flip an overriding entry's core counterpart never runs, so
  // linting it would diagnose a spec that cannot execute (a review
  // finding). Paths are re-rooted for config-sourced specs only — a core
  // spec's `run` is already absolute.
  const resolved = resolveChecks(installedCheckRegistry(), settingsFrom(config)).resolved
  const specs: CheckSpec[] = resolved.map((entry) =>
    entry.source === 'config' ? { ...entry.spec, run: join(repoRoot, entry.spec.run) } : entry.spec
  )
  const missing = checksMissingEnvDeclaration(specs)
  const findings = missing.map((name) => info('env', envDeclarationWarning(name)))

  // Load-time lint over literal-string `env` forms (a stray `"true"`/
  // `"false"`, a high-entropy literal that reads like a leaked secret) —
  // `warn`, not `info`: unlike the missing-declaration case above, this
  // flags a declaration that IS present but looks like a mistake.
  for (const message of lintEnvDeclarations(config?.checks)) {
    findings.push(warn('env', message))
  }

  return findings
}

// ---------------------------------------------------------------------------
// checks-classification diagnostics — the resolver's own two classes: an
// `overridden` core ID (the config entry REPLACES the core check) and a
// bare, un-namespaced key matching no core ID (REJECTED — `vinaya check`
// refuses the whole run).
//
// These began as `vinaya check`'s grace-period warnings ahead of the
// execution flip. The flip removed them from check output — where a refused
// run now prints a refusal instead — and they live on HERE, permanently.
// That persistence is load-bearing, not vestigial: a rejected config runs
// nothing, so this is the only surface left that explains why, and the
// bare-key class is `error` rather than `warn` because it is now fatal to
// every `vinaya check` invocation. Reuses the resolver's own message
// strings (`checks/resolver.js`) so the diagnostic can never describe a
// classification the resolver no longer makes — the same discipline the env
// diagnostic keeps between this file and `check.ts` via `lib/env-lint.ts`.
// ---------------------------------------------------------------------------
function diagnoseCheckClassification(config: VinayaConfig | null): Finding[] {
  const classification = resolveChecks(installedCheckRegistry(), settingsFrom(config))
  const findings: Finding[] = []
  for (const entry of classification.resolved) {
    if (entry.state === 'overridden')
      findings.push(warn('checks', overriddenReplacesCoreDiagnostic(entry.name, entry.reason)))
  }
  for (const failure of classification.failures) {
    findings.push(
      error(
        'checks',
        failure.kind === 'missing-reason'
          ? reasonRequiredDiagnostic(failure.key)
          : bareKeyRejectedDiagnostic(failure.key)
      )
    )
  }
  return findings
}

// `readConfig(repoRoot)` above reads `<repoRoot>/vinaya.config.json` directly
// and never touches the global path, so doctor cannot observe "the global
// config declared `checks`" from its own config read. Read
// `GLOBAL_CONFIG_PATH` separately here — a parse failure is `info`, not
// `error`: doctor is diagnosing the LOCAL repo, and a broken global file is
// a softer signal than a broken local one.
function diagnoseGlobalConfigChecks(): Finding[] {
  if (!existsSync(GLOBAL_CONFIG_PATH)) return []
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(GLOBAL_CONFIG_PATH, 'utf-8'))
  } catch (err) {
    return [info('checks', `${GLOBAL_CONFIG_PATH} is invalid JSON — ${(err as Error).message}`)]
  }
  const parsed = VinayaConfigSchema.safeParse(raw)
  if (!parsed.success) return []
  if (!parsed.data.checks || Object.keys(parsed.data.checks).length === 0) return []
  return [warn('checks', globalChecksIgnoredWarning(GLOBAL_CONFIG_PATH))]
}

// ---------------------------------------------------------------------------
// Token-metering capability probe — surfaces only the incapable verdict, at
// `info`: the expected default is `capable`, which is not a fact worth a
// line. Reuses `resolveMeteringCapability` from the Claude Code adapter rather
// than re-deriving "can this host meter itself" from `process.env` directly
// — declaring capability by host identity is the exact false positive the
// probe exists to remove.
// ---------------------------------------------------------------------------
/**
 * The personal choices beside the limits, each asked of the reader a start asks, one setting at a time so that a bad
 * one hides no other. `keys` are the file's own dotted keys.
 */
function localChoiceReport(
  cwd: string,
  keys: readonly string[],
  hardSettings: readonly string[],
  linkedWorktree: boolean
): { inUse: string[]; notUsed: string[]; invalid: boolean } {
  const inUse: string[] = []
  const notUsed: string[] = []
  let invalid = false
  for (const key of LOCAL_CHOICE_KEYS) {
    const set = keys.filter((name) => name === key || name.startsWith(`${key}.`))
    if (set.length === 0) continue
    try {
      const values = resolveLocalChoices([key], () => ({ hardSettings }), cwd, true)
      const value = values?.[key.split('.')[1] as keyof typeof values]
      if (typeof value === 'object') {
        for (const [agent, model] of Object.entries(value)) inUse.push(`${key}.${agent}=${model}`)
      } else if (value !== undefined) inUse.push(`${key}=${value}`)
      const locked = set.filter((name) => isHardSetting(name, hardSettings))
      for (const name of locked) notUsed.push(`${name} (locked by the team)`)
      if (value === undefined && locked.length === 0) {
        notUsed.push(`${key} (${linkedWorktree ? 'this command runs in a linked worktree' : 'not set'})`)
      }
    } catch (error) {
      invalid = true
      notUsed.push(`${key} (${(error as Error).message})`)
    }
  }
  return { inUse, notUsed, invalid }
}

/** The settings a personal file can only make more careful, each asked of the reader a run asks. */
function localNarrowingReport(
  cwd: string,
  config: Parameters<typeof resolveHardSettings>[0]
): { inUse: string[]; notUsed: string[] } {
  const team = { hardSettings: resolveHardSettings(config), packageServers: resolveAgentPackageServers(config) }
  const inUse: string[] = []
  const notUsed: string[] = []
  for (const key of LOCAL_NARROWING_KEYS) {
    const found = resolveLocalNarrowing(key, team, cwd, true)
    if (!found) continue
    notUsed.push(...found.notUsed)
    if (!found.held) continue
    const { because, servers } = found.held
    const value =
      key === 'scopeBoundary' ? 'refuse' : key === 'agentPackageServers' ? servers.join(', ') || 'none' : 'false'
    inUse.push(`${key}=${value}${because ? ` (${because})` : ''}`)
  }
  return { inUse, notUsed }
}

/**
 * Lists each personal value in use and each one not used, with its reason, through the same resolvers the loop uses.
 * The team's locked settings are read from the default branch, and only when there is a personal file to judge; a
 * read that fails leaves no value shown as in use. A stop the file holds is named wherever it holds.
 */
export async function diagnoseLocalOverride(
  cwd: string = process.cwd(),
  readDefaultBranch: DoctorDeps['readDefaultBranchConfig'] = loadTrustAnchorConfigRead
): Promise<Finding[]> {
  const stops = (hard: readonly string[]) =>
    LOCAL_STOP_KEYS.flatMap((key) => {
      const reason = resolveLocalStop(key, hard, cwd, true)
      return reason === null ? [] : [{ key, reason }]
    })
  const readBranch = () => (readDefaultBranch ?? loadTrustAnchorConfigRead)()
  /** What holds wherever a command runs, once the team's locks are read, as sentences to add to a finding. */
  const heldEverywhere = async (): Promise<string> => {
    const any = localNarrowingReport(cwd, null)
    if (stops([]).length === 0 && any.inUse.length === 0 && any.notUsed.length === 0) return ''
    const read = await readBranch()
    const config = read.kind === 'config' ? read.config : null
    const held = stops(resolveHardSettings(config))
      .map(({ key, reason }) => ` ${key} is off here: ${reason}.`)
      .join('')
    const { inUse, notUsed } = localNarrowingReport(cwd, config)
    if (inUse.length === 0 && notUsed.length === 0) return held
    return `${held} Made more careful here: ${inUse.join(', ') || 'nothing'}. Not used: ${notUsed.join('; ') || 'nothing'}.`
  }
  try {
    const found = findPersonalFile(cwd)
    if (!found) {
      const held = await heldEverywhere()
      return held ? [warn('local-override', held.trim())] : []
    }
    const { path } = found
    // A stop holds where the limits do not, so then only the limits are called unused.
    const unused = (held: string) => (held ? `The limits in ${path} are not used` : `${path} is not used`)
    if (found.linkedWorktree) {
      const held = await heldEverywhere()
      // The plan review's choices count here too. A file that cannot be parsed names none.
      let own: string[] = []
      try {
        own = personalFileKeys(path).filter((key) => key.startsWith('planning.review'))
      } catch {}
      let choices = ''
      let invalid = false
      if (own.length > 0 && !found.tracked) {
        const read = await readBranch()
        if (read.kind !== 'unreadable') {
          const hard = resolveHardSettings(read.kind === 'config' ? read.config : null)
          const report = localChoiceReport(cwd, own, hard, true)
          invalid = report.invalid
          choices = ` In use for a plan's review: ${report.inUse.join(', ') || 'nothing'}. Not used: ${report.notUsed.join('; ') || 'nothing'}.`
        }
      }
      const line = `${unused(held || choices)}: this command runs in a linked worktree.${choices}${held}`
      return [(invalid ? warn : info)('local-override', line)]
    }
    if (found.tracked) {
      const listed = personalFileKeys(path)
        .filter((key) => !isLocalNarrowingKey(key))
        .map((key) => `${key} (a file git tracks)`)
        .join('; ')
      const held = await heldEverywhere()
      return [info('local-override', `${unused(held)}: git tracks it. Not used: ${listed || 'nothing'}.${held}`)]
    }
    const keys = personalFileKeys(path)
    const read = await readBranch()
    if (read.kind === 'unreadable') {
      return [
        warn(
          'local-override',
          `The team's list of locked settings could not be read from the default branch (${read.reason}), so no value of ${path} is shown as in use.`
        )
      ]
    }
    const config = read.kind === 'config' ? read.config : null
    const hardSettings = resolveHardSettings(config)
    const local = resolveLocalPacingOverride(cwd, { hardSettings, quiet: true })
    if (!local) return []
    const held = stops(hardSettings).map(({ key }) => key as string)
    const choices = localChoiceReport(cwd, keys, hardSettings, false)
    const inUse = [
      ...choices.inUse,
      ...LOCAL_OVERRIDABLE_KEYS.flatMap((key) => {
        const value = local[key.slice('reviewPolicy.'.length) as 'maxRounds']
        return value === undefined ? [] : [`${key}=${value}`]
      }),
      ...held.map((key) => `${key}=false`)
    ]
    const narrowing = localNarrowingReport(cwd, config)
    inUse.push(...narrowing.inUse)
    const notUsed = keys.flatMap((key) => {
      if (isLocalChoiceKey(key) || isLocalNarrowingKey(key)) return []
      if (isHardSetting(key, hardSettings)) return [`${key} (locked by the team)`]
      if ((LOCAL_STOP_KEYS as readonly string[]).includes(key)) {
        return held.includes(key) ? [] : [`${key} (a personal file can only add a stop)`]
      }
      return local.ignoredKeys.includes(key) ? [`${key} (not a setting that can be personal)`] : []
    })
    notUsed.push(...choices.notUsed, ...narrowing.notUsed)
    return [
      (choices.invalid ? warn : info)(
        'local-override',
        `${path} — in use for local runs: ${inUse.join(', ') || 'nothing'}. Not used: ${notUsed.join('; ') || 'nothing'}.`
      )
    ]
  } catch (err) {
    const message = (err as Error).message
    return [warn('local-override', `${message}${await heldEverywhere().catch(() => '')}`)]
  }
}

function diagnoseTokenMetering(deps: DoctorDeps): Finding[] {
  const capability = deps.meteringCapability()
  if (capability.capable) return []
  return [
    info(
      'tokens',
      `Token-metering capability probe: incapable (${capability.reason}) — ${capability.detail} Real per-turn ` +
        'token figures cannot currently be collected via `vinaya-tokens`. Report them by whatever means your ' +
        'host offers, or supply them directly with `vinaya-tokens --in <n> --out <n>`.'
    )
  ]
}

// ---------------------------------------------------------------------------
// gh reachability — is the GitHub CLI binary FINDABLE at all, before
// `diagnoseEnvironment` below asks whether it is AUTHENTICATED. The CLI's
// entry path (`apps/cli/src/index.ts`'s `ensureGhOnPath`) already appended a
// standard install folder to this process's PATH if one held `gh`, so by the
// time doctor runs `gh` is reachable whenever it could be made so — this
// re-evaluates that same decision (`planGhPathFix`, read-only, never mutating)
// and, when `gh` is STILL not findable, names both that it is missing and the
// standard locations that were searched (O2). Every forge read
// (config, review, dispatch — 23 call sites) invokes `gh` by name, so a `gh`
// nothing can find is a real gap, reported at `warn`; a reachable one is a
// quiet `info` naming where it resolved.
// ---------------------------------------------------------------------------
function diagnoseGhReachable(): Finding[] {
  const plan = planGhPathFix(process.env)
  if (plan.kind === 'not-found') {
    return [
      warn(
        'gh',
        'the GitHub CLI `gh` is not on PATH and was not found at any standard install location ' +
          `(${plan.searched.join(', ')}). Every forge read — config, review, dispatch — invokes \`gh\` by name, so ` +
          'each will fail "command not found" until it is installed or its folder is added to PATH.'
      )
    ]
  }
  // `already-on-path` or `added`: reachable. By the time doctor runs the
  // entry-path fix has already amended PATH, so `added` collapses into
  // `already-on-path` here — both name the folder `gh` resolves from.
  return [info('gh', `\`gh\` resolves at ${plan.dir}.`)]
}

// ---------------------------------------------------------------------------
// Check 5 — environment (gh auth + scope, Node/Bun, package-vs-artifact skew)
// ---------------------------------------------------------------------------
async function diagnoseEnvironment(deps: DoctorDeps, hasDrift: boolean): Promise<Finding[]> {
  const findings: Finding[] = []
  const auth = await deps.ghAuthStatus()
  const detail = auth.detail.replace(/\s*\n+\s*/g, '; ')
  findings.push(
    auth.authenticated ? info('environment', `gh: authenticated (${detail})`) : warn('environment', `gh: ${detail}`)
  )
  findings.push(info('environment', `node: ${deps.nodeVersion()}`))
  // A missing Bun is `info`: a pipeline may run doctor on Node alone, so it never makes it unhealthy. A Bun older
  // than the minimum is a warning: it is there to be used, and the commands that need it will refuse it.
  const bun = deps.bunVersion()
  const oldBun = bun === null ? null : (deps.bunOldNotice?.(bun) ?? null)
  const bunLine = bun === null ? deps.bunMissingNotice?.() : `bun: ${bun}`
  if (oldBun) findings.push(warn('environment', oldBun))
  else if (bunLine) findings.push(info('environment', bunLine))

  const version = deps.packageVersion()
  findings.push(
    hasDrift
      ? warn(
          'environment',
          `vinaya@${version} — installed artifacts have drifted from this version's generator. Run \`vinaya upgrade\`.`
        )
      : info('environment', `vinaya@${version} — installed artifacts match this version's generator.`)
  )
  return findings
}

// ---------------------------------------------------------------------------
// Check 6 — branch protection, report-only, never applied.
// ---------------------------------------------------------------------------
async function diagnoseBranchProtection(deps: DoctorDeps, owner: string, repo: string): Promise<Finding> {
  const configured = await deps.branchProtectionConfigured(owner, repo)
  if (configured === true) return info('branch-protection', 'main branch protection is configured.')
  if (configured === false) {
    return info(
      'branch-protection',
      "main branch protection is not configured — vinaya never applies it; see `vinaya init`'s printed recommendation."
    )
  }
  if (configured === 'plan-required') {
    return info(
      'branch-protection',
      'main branch protection could not be checked — GitHub reports this repository needs a paid plan ' +
        '(GitHub Pro, or make the repo public) to query branch protection on a private repo.'
    )
  }
  return info(
    'branch-protection',
    'main branch protection could not be determined (no gh auth, no remote, or a permission gap).'
  )
}

// ---------------------------------------------------------------------------
// Whether the review gate can start on a public repository, report-only. An
// unread answer is `info`, never `ok` and never a warning: the read needs
// administration rights, which a CI job's own token does not hold.
// ---------------------------------------------------------------------------
async function diagnoseGateTrigger(deps: DoctorDeps, repo: RepoInfo, config: VinayaConfig | null): Promise<Finding[]> {
  const installed =
    config?.managed?.files.includes(REVIEW_WORKFLOW_PATH) && existsSync(join(repo.repoRoot, REVIEW_WORKFLOW_PATH))
  if (!installed) return []
  const isPublic = await readRepositoryIsPublic(deps.readGitHub, repo.owner, repo.repo)
  if (isPublic === false) return []
  const reading = isPublic === true ? await readGateTriggerPolicy(deps.readGitHub, repo.owner, repo.repo) : 'unknown'
  const files = GATE_TRIGGER_WORKFLOW_PATHS.join(' and ')
  const pointer = `\`vinaya init --dry-run --diff\` prints what to do under "${GATE_TRIGGER_HEADING}".`
  if (reading === 'allowed') {
    return [
      ok(
        'gate-trigger',
        `${GATE_TRIGGER_EVENT} is allowed by the Actions policies for ${files}, so the review gate can start.`
      )
    ]
  }
  if (reading === 'blocked') {
    return [
      warn(
        'gate-trigger',
        'the review gate cannot start: this repository is public and no active Actions policy allows ' +
          `${GATE_TRIGGER_EVENT} for ${files}, so no pull request that requires the gate can merge. ${pointer}`
      )
    ]
  }
  return [
    info(
      'gate-trigger',
      `whether the review gate can start could not be checked — reading the repository's visibility and ` +
        `Actions policies needs \`gh\` signed in with administration rights. On a public repository ${pointer}`
    )
  ]
}

// ---------------------------------------------------------------------------
// Check 9 — CODEOWNERS coverage of .github/workflows/**, report-only, local
// file read only — never applied, and never a fallback identity: the SAME
// class of mistake `principals`' hardcoded default already made once
// (review-gate.ts's own module comment) would be worse here, since a wrong
// login written into a committed, GitHub-visible file is harder to miss and
// undo than an internal fallback. This reports whether the ADOPTER'S own
// coverage line exists and prints the line `init` prints, with its placeholder
// for the login; it never writes one.
// ---------------------------------------------------------------------------
/**
 * True only when `pattern` IS the workflows directory itself (however the
 * trailing glob/slash is spelled) — never merely a path that mentions it.
 * `/.github/workflows/deploy.yml` names one file inside the directory and
 * must NOT count: found live in code review — a bare substring
 * check (`line.includes('.github/workflows/')`) reported full coverage for
 * exactly that narrower pattern, a false positive on this diagnostic's own
 * reason for existing (protecting `vinaya-review.yml`, not one file in it).
 */
function coversWorkflowsDir(pattern: string): boolean {
  const bare = pattern.replace(/\*+$/, '').replace(/\/+$/, '')
  return bare === '.github/workflows' || bare === '/.github/workflows'
}

/** Where GitHub looks for a code owners file, in its own order: it reads the first one it finds and no other. */
const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const

// Names the file GitHub already reads: a new `.github/CODEOWNERS` would take over from one kept elsewhere.
const codeownersAdvice = (file: string): string =>
  `To cover them, add this line to ${file} with your own login: \`${CODEOWNERS_LINE}\`. ` +
  "Using it is your team's own choice."

function diagnoseCodeowners(repoRoot: string): Finding {
  const file = CODEOWNERS_PATHS.find((candidate) => existsSync(join(repoRoot, candidate)))
  if (file === undefined) {
    return info(
      'codeowners',
      `no ${CODEOWNERS_PATHS.join(', ')} — vinaya's workflow files have no required-review protection. ` +
        codeownersAdvice(CODEOWNERS_PATHS[0])
    )
  }
  let body: string
  try {
    body = readFileSync(join(repoRoot, file), 'utf-8')
  } catch (err) {
    // Present but unreadable (permissions, a broken symlink) — degrade to a
    // finding, same pattern diagnoseCustomChecks/diagnoseTestCi already use
    // for a bad file, never let one bad file abort the whole doctor run.
    return warn('codeowners', `${file} exists but could not be read: ${(err as Error).message}`)
  }
  const covered = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .some((line) => coversWorkflowsDir(line.split(/\s+/)[0] ?? ''))
  return covered
    ? info('codeowners', `${file} covers .github/workflows/**.`)
    : warn(
        'codeowners',
        `${file} exists but has no entry covering .github/workflows/** — workflow file edits can merge unreviewed. ` +
          codeownersAdvice(file)
      )
}

// ---------------------------------------------------------------------------
// vinaya-on-PATH — report-only, `info` not `warn` (same reasoning as
// principals below — see that comment for why `healthy`/exit-code stay
// unaffected). Every agent-native entry point `init` scaffolds
// (`.claude/commands/vinaya.md`, `.gemini/commands/vinaya.toml`,
// `.agents/skills/vinaya-*/SKILL.md`) invokes a bare `vinaya doctrine`, and
// `vinaya init` never installs itself anywhere — see `PRINCIPALS_NOTE`'s
// sibling note in lib/artifacts.ts (printed once, at install time) for why
// the invocation shape stays bare rather than switching to a pinned `npx`
// (claude-command-emitter.ts's `allowed-tools` permission-matcher needs the
// short literal prefix). This is that note's permanent, doctor-side
// counterpart — only meaningful when at least one such vendor was actually
// selected at init.
//
// A pure PATH scan, never a subprocess spawn: `vinaya doctor` never mutates
// AND never blocks — an `execFileSync('vinaya', …)` here would hang this
// diagnostic on whatever a real `vinaya` binary does on its own (network,
// stdin), for a question ("does a file named vinaya sit in a PATH dir")
// answerable by `existsSync` alone.
// ---------------------------------------------------------------------------
function diagnoseVinayaOnPath(agents: ReadonlySet<string>): Finding[] {
  if (agents.size === 0) return []
  const names = process.platform === 'win32' ? ['vinaya.cmd', 'vinaya.exe', 'vinaya.bat'] : ['vinaya']
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const onPath = dirs.some((dir) => names.some((name) => existsSync(join(dir, name))))
  return [
    onPath
      ? ok('vinaya-on-path', '`vinaya` resolves on PATH — agent-native commands will work.')
      : info(
          'vinaya-on-path',
          '`vinaya` is not resolvable on PATH — `/vinaya <role>` and the .agents/skills/vinaya-*/SKILL.md files ' +
            'installed here will fail "command not found" on first use. Run `npm install -g @attalabs/vinaya`.'
        )
  ]
}

// ---------------------------------------------------------------------------
// principals — report-only. `info`, matching CODEOWNERS/branch-protection
// above, not `warn`: an unset `principals` is a real, high-consequence gap
// (there is no built-in Principal — `resolveTrustedPrincipals` in
// lib/config.ts refuses whenever the field is absent from the default
// branch, so every Principal-deciding gate and command refuses, and
// `vinaya init` never sets it itself — see `PRINCIPALS_NOTE`,
// lib/artifacts.ts, for why not), but `warn`/`error` flip `healthy` to false
// and doctor's exit code to 1 for EVERY existing adopter that hasn't set
// this, whether or not review-gate applies to them — the same blast-radius
// reasoning CODEOWNERS/branch-protection already made this way. Found live:
// a first-time adopter's PR had two clean human verdicts land and both
// silently ignored, with nothing in `init`'s output warning this was
// coming — `doctor` is the only other surface that can catch it before it
// happens again.
// ---------------------------------------------------------------------------
function diagnosePrincipals(config: VinayaConfig): Finding {
  if (config.principals && config.principals.length > 0) {
    return info('principals', `review-gate trusts ${config.principals.length} declared principal(s).`)
  }
  return info(
    'principals',
    'vinaya.config.json has no "principals" — there is no built-in Principal, so every gate and command that ' +
      'decides who counts as a Principal (review-gate, the waiver-label actor check, the Principal-only commands) ' +
      'refuses until you add `"principals": ["<your-github-login>", ...]` to vinaya.config.json on the default branch.'
  )
}

// ---------------------------------------------------------------------------
// Projects coherence — `.vinaya/projects.md` (the registry) and
// `vinaya.config.json`'s `projects` array are two independent, coexisting
// homes for the same declared fact — `init product` writes
// both, but either can drift: hand-edited, one file reverted, or written by
// an older package version that only knew one of the two. `info` severity,
// always: an adopter who keeps only the registry (the common case — no
// shipped surface in THIS repo reads `projects` yet) is not broken, and
// neither is one who only ever populates the config side. This purely
// reports the drift; it never picks a side or writes anything.
//
// The Issue's original text also named a third shape — a `project:<name>`
// label with no config entry — inherited from before `init product` stopped
// creating that label (the label is retired outright, replaced by the
// registry row as the non-config source of truth). No label exists to check
// against any more, so that third shape has no live analogue here; the two
// shapes below (registry-only, config-only) are what remain.
// ---------------------------------------------------------------------------
function diagnoseProjectsCoherence(repoRoot: string, config: VinayaConfig | null): Finding[] {
  const registryAbs = join(repoRoot, PROJECTS_REGISTRY_PATH)
  const registryNames = existsSync(registryAbs)
    ? new Set(parseRegistry(readFileSync(registryAbs, 'utf-8')).map((p) => p.name))
    : new Set<string>()
  const configNames = new Set((config?.projects ?? []).map((p) => p.name))

  if (registryNames.size === 0 && configNames.size === 0) return []

  const registryOnly = [...registryNames].filter((n) => !configNames.has(n)).sort()
  const configOnly = [...configNames].filter((n) => !registryNames.has(n)).sort()

  const findings: Finding[] = []
  if (registryOnly.length > 0) {
    findings.push(
      info(
        'projects',
        `${PROJECTS_REGISTRY_PATH} declares ${registryOnly.join(', ')} with no matching vinaya.config.json "projects" entry.`
      )
    )
  }
  if (configOnly.length > 0) {
    findings.push(
      info(
        'projects',
        `vinaya.config.json "projects" declares ${configOnly.join(', ')} with no matching ${PROJECTS_REGISTRY_PATH} row.`
      )
    )
  }
  return findings
}

// ---------------------------------------------------------------------------
// Check 8 — test CI, report-only, a heuristic. Vinaya requires a Test Plan on
// every PR and enforces it as a blocking gate but never checks whether
// anything actually runs the adopter's tests — this names that asymmetry.
// Narrow by design: a short literal-substring list, not a fuzzy matcher, and
// silent whenever there's nothing to check against (no package.json, no
// `scripts.test`) — inventing an opinion about a test runner this repo can't
// see is worse than staying silent (a Python/Rust/Go repo may have neither).
// Scans EVERY file under .github/workflows/, not only the four vinaya-
// generated ones — a hand-written CI workflow (this repo's own `ci.yml`) is
// exactly where the real invocation lives, and scanning only the generated
// four would false-positive against vinaya's own repo. Report-only like
// `diagnoseBranchProtection`: vinaya cannot know the adopter's test command
// and will not generate one (a wrong guess written into CI is worse than
// silence).
// ---------------------------------------------------------------------------
const TEST_INVOCATION_SUBSTRINGS = ['npm test', 'npm run test', 'bun test', 'bunx turbo test']

function diagnoseTestCi(repoRoot: string): Finding[] {
  let pkg: unknown
  try {
    pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf-8'))
  } catch {
    return []
  }
  const testScript = (pkg as { scripts?: Record<string, unknown> })?.scripts?.test
  if (typeof testScript !== 'string' || testScript.trim() === '') return []

  const workflowsDir = join(repoRoot, '.github/workflows')
  const files = existsSync(workflowsDir)
    ? readdirSync(workflowsDir).filter((name) => statSync(join(workflowsDir, name)).isFile())
    : []

  const invoked = files.some((name) => {
    const content = readFileSync(join(workflowsDir, name), 'utf-8')
    return TEST_INVOCATION_SUBSTRINGS.some((s) => content.includes(s))
  })
  if (invoked) return []

  return [
    warn(
      'test-ci',
      "no workflow under .github/workflows/ appears to invoke this repo's `package.json` test script — " +
        'vinaya requires a Test Plan on every PR and enforces it as a blocking gate, but nothing here verifies that tests actually run.'
    )
  ]
}

// ---------------------------------------------------------------------------
// Check 13 — the log destination: does it actually work from this machine?
//
// Every other check here reads a file. This one asks the only question a file
// cannot answer: whether the events this installation produces are being
// accepted where they are sent. A server that rejects every event with `401`
// looks exactly like a healthy one from the config's side — the events queue
// locally, the run never slows or fails (`harness/kernel/log/log.md`,
// "Fail-open, always"), and a CI job's queue dies with its runner. That is a
// whole day of telemetry lost with nothing on any surface saying so, which
// happened once, and is why this check exists.
//
// It never stores an event, and doctor's never-mutates contract holds: the
// probe POSTs an EMPTY body to the same ingest route the sink delivers to.
// The route authenticates before it reads anything, and a body with no lines
// stores no rows (`apps/log-server/specs/server.md` § 5, "Blank lines are
// ignored", and § 4, "One ingest is one SQLite transaction") — so the answer
// distinguishes a credential the destination accepts from one it refuses
// while leaving the log itself untouched.
// ---------------------------------------------------------------------------

/**
 * What the destination answered a probe with — never its body, never a header
 * it was sent. `accepted` is a `2xx` and nothing else: a status that is
 * neither an acceptance nor a refused credential is its own outcome
 * (`refused`), because a destination answering it discards every event just as
 * silently as one refusing the credential.
 */
export type LogServerProbe =
  | { kind: 'accepted'; status: number }
  | { kind: 'credential-rejected'; status: number }
  | { kind: 'refused'; status: number }
  | { kind: 'unreachable'; detail: string }

/**
 * The destination's event-schema digest as this host could read it: `read`
 * (`digest` is `null` when the stats response carries none), `unread` (the
 * read credential is held but the stats route did not answer with a body),
 * or `no-read-credential` (the host holds no read credential, so nothing was
 * asked).
 */
export type LogServerDigestRead =
  | { kind: 'read'; digest: string | null }
  | { kind: 'unread'; detail: string }
  | { kind: 'read-refused'; status: number; variables: string[] }
  | { kind: 'read-variable-unset'; variables: string[] }
  | { kind: 'no-read-credential' }

/**
 * The destination this machine's events go to, resolved through the log
 * sink's own decision, plus the environment variables its credential is
 * referenced from — the one thing the resolved value cannot carry, because
 * `${VAR}` references are already substituted for their values by then
 * (`resolveLogsHeaderValues`, `lib/config.ts`) and doctor must name the
 * variable to fix without ever printing what is in it.
 */
export type LogDestinationTarget = {
  destination: ResolvedLogDestination
  credentialVars: readonly string[]
}

/** The longest doctor waits on the destination — it stays a fast, offline-safe command. */
export const LOG_DESTINATION_PROBE_TIMEOUT_MS = 3000

/**
 * Can the folder be delivered into — answered WITHOUT writing anything, since
 * doctor never mutates. The sink creates the folder itself
 * (`mkdirSync(dir, { recursive: true })`), so an absent one is deliverable
 * exactly when its nearest existing ancestor is a writable directory.
 */
function folderDeliverable(folder: string): { ok: true; probed: string } | { ok: false; detail: string } {
  let probed = folder
  while (!existsSync(probed)) {
    const parent = dirname(probed)
    if (parent === probed) break
    probed = parent
  }
  try {
    if (!statSync(probed).isDirectory()) return { ok: false, detail: `${probed} exists and is not a directory` }
    accessSync(probed, constants.W_OK)
    return { ok: true, probed }
  } catch (err) {
    return { ok: false, detail: firstLine(err) }
  }
}

function firstLine(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.split('\n')[0]?.trim() || 'no detail'
}

/**
 * `text` with every value that could authenticate this machine removed. Three
 * shapes, because a header value is not the only spelling a credential
 * reaches a message in:
 *
 *   - the resolved header value itself (`Bearer abc123`),
 *   - the credential inside it, without the scheme word that precedes it
 *     (`abc123` alone — what a destination's own error text is far more likely
 *     to quote back than the whole header),
 *   - the value of each variable the headers reference, read from `env`, which
 *     covers a header whose credential is only PART of its value and so
 *     matches neither of the two above.
 *
 * A fetch failure's message is the destination's to compose, not ours, so
 * nothing it returns is printed until those are out of it — the same posture
 * `redact()` takes on the event itself. Exported for its own test.
 */
export function withoutCredentialValues(
  text: string,
  headers: Record<string, string> | undefined,
  credentialVars: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env
): string {
  const secrets = new Set<string>()
  for (const value of Object.values(headers ?? {})) {
    if (value.length === 0) continue
    secrets.add(value)
    const schemed = /^\S+\s+(.+)$/.exec(value)
    if (schemed?.[1]) secrets.add(schemed[1])
  }
  for (const name of credentialVars) {
    const value = env[name]
    // A one- or two-character value is not a credential worth substring-
    // replacing, and replacing it would corrupt unrelated text.
    if (value && value.length > 2) secrets.add(value)
  }
  let out = text
  for (const secret of secrets) out = out.split(secret).join('<redacted>')
  return out
}

/**
 * The destination's URL as it is safe to print. `logs.url` is a bare URL in
 * the schema, so it can carry a credential of its own — in userinfo
 * (`https://ingest:SECRET@host/`, which `fetch` turns into an authorization
 * header, making it genuinely the credential) or in a query parameter — and
 * this string is printed on every run, into CI job output and into `--json`
 * that gets pasted into an Issue. Userinfo and any credential-shaped query
 * value are replaced; everything else is left readable, since the host and
 * path are what make the finding actionable. A URL this cannot parse is not
 * printed at all rather than printed hopefully.
 */
export function urlForDisplay(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return '<unparseable logs.url>'
  }
  if (parsed.username !== '' || parsed.password !== '') {
    parsed.username = '<redacted>'
    parsed.password = ''
  }
  for (const key of [...parsed.searchParams.keys()]) {
    if (/token|secret|key|auth|sig|pass|credential/i.test(key)) parsed.searchParams.set(key, '<redacted>')
  }
  return parsed.toString()
}

/**
 * O4: where each credential a `logs.headers` value references was found — the
 * environment, or nowhere — reported through the EXACT source delivery uses
 * (`resolveLogsHeaderValues` substitutes each `${VAR}` from the environment),
 * so the two can never disagree about where the value comes from. The value
 * itself is never read into the report: only the environment variable's
 * presence is inspected. `info` always — this line reports a fact; the
 * destination probe above already reddens the command when a credential is
 * actually refused. `null` when no `${VAR}` is referenced at all.
 *
 * A variable that is SET in the environment (`!== undefined`, even to the empty
 * string) is where the value comes from; anything else is not set.
 */
function logCredentialSourceFinding(credentialVars: readonly string[], env: NodeJS.ProcessEnv): Finding | null {
  if (credentialVars.length === 0) return null
  const parts = credentialVars.map((name) =>
    env[name] !== undefined ? `${name}: found in the environment` : `${name}: not set in the environment`
  )
  // A distinct `[log-credential]` line, beside the `[logs]` destination finding
  // rather than folded into it, so the source is reported on every destination
  // kind — including a healthy server, where the destination line is `ok`.
  return info(
    'log-credential',
    `where the log credential was found — ${parts.join('; ')} (the value itself is never read into this report).`
  )
}

/**
 * The `[logs-otlp]` finding, beside `[logs]`: whether this host resolves an OpenTelemetry address for its run's
 * records, and when it does, which environment variable the credential is read from and whether it is set. Only the
 * variable's presence is inspected; its value is never read into the report. No address is `info` — the records stay
 * in the local copy, which is a sanctioned outcome — and an address whose credential variable is unset is `warn`,
 * because every send is then refused and retried until it is set. In a CI job (`GITHUB_ACTIONS` or `CI` set, the test
 * the address rule applies) an unset credential is `info`: a job that holds no log secret is a sanctioned outcome.
 */
async function diagnoseOtlpAddress(deps: DoctorDeps): Promise<Finding[]> {
  if (deps.resolveOtlpTarget === undefined) return []
  const { address, credentialVars } = await deps.resolveOtlpTarget()
  const missing = credentialVars.filter((name) => !process.env[name])
  const named = credentialVars
    .map((name) => (missing.includes(name) ? `${name}, which is not set` : `${name}, which is set`))
    .join('; ')
  const never = '(the value itself is never read into this report)'
  if (address.kind === 'none') {
    const none = `no OpenTelemetry address resolves on this host — ${address.reason}. This host's run records stay in its local copy.`
    // An address refused only for its unset credential is fixed by setting that variable, so it is named and warned of.
    // A CI job that holds no log secret — a fork's pull request, a release pull request a bot opens — is a sanctioned
    // outcome, as the `[logs]` finding reports it: the same CI test the address rule applies makes it information.
    if (missing.length > 0) {
      if (process.env.GITHUB_ACTIONS || process.env.CI) {
        return [
          info(
            'logs-otlp',
            `${none} Its credential is read from ${named} ${never}; a CI job that holds no log credential keeps its records local.`
          )
        ]
      }
      return [
        warn(
          'logs-otlp',
          `${none} Its credential is read from ${named} ${never}. Set ${missing.join(', ')} to the ingest credential to send them.`
        )
      ]
    }
    return [info('logs-otlp', none)]
  }
  const where = `this host's run records are sent to the OpenTelemetry address ${urlForDisplay(address.url)}`
  if (credentialVars.length === 0) {
    return [ok('logs-otlp', `${where}; its headers read no credential from the environment.`)]
  }
  if (missing.length > 0) {
    return [
      warn(
        'logs-otlp',
        `${where}; its credential is read from ${named} ${never}. Set ${missing.join(', ')} to the ingest credential — until then every send is refused and the records wait in the local copy.`
      )
    ]
  }
  return [ok('logs-otlp', `${where}; its credential is read from ${named} ${never}.`)]
}

async function diagnoseLogDestination(deps: DoctorDeps): Promise<Finding[]> {
  const { destination, credentialVars } = await deps.resolveLogDestination()
  const source = logCredentialSourceFinding(credentialVars, process.env)
  const withSource = (findings: Finding[]): Finding[] => (source ? [...findings, source] : findings)
  const fix =
    credentialVars.length > 0
      ? `Set ${credentialVars.join(', ')} to a credential the server accepts`
      : 'Give `logs.headers` in vinaya.config.json a credential the server accepts, referenced by variable name rather than written out'

  if (destination.kind === 'none') {
    // Both reasons that land here are sanctioned outcomes, neither a failure
    // (`harness/kernel/log/log.md` § CI delivery) — reported so the absence is
    // visible, never as a finding that reddens the command. The variable is
    // named anyway: "a job holds no delivery credential" IS the incident
    // shape, and the name is the one thing that makes it fixable.
    const named = credentialVars.length > 0 ? ` ${fix} where this host can read it.` : ''
    return withSource([info('logs', `no log event is recorded on this host — ${destination.reason}.${named}`)])
  }

  if (destination.kind === 'folder') {
    const deliverable = folderDeliverable(destination.folder)
    if (!deliverable.ok) {
      return withSource([
        error(
          'logs',
          `log events go to the folder ${destination.folder}, which cannot be written — ${deliverable.detail}. ` +
            'Every event is dropped, with one warning per process, until it can be.'
        )
      ])
    }
    const writable =
      `log events go to the folder ${destination.folder}, and it is writable` +
      `${deliverable.probed === destination.folder ? '' : ` (its nearest existing parent ${deliverable.probed} is)`}.`
    // O2: when a `logs.url` server WAS configured but is not being used, report
    // the SAME reason the sink's own one-line warning names — through the SAME
    // `describeFolderFallback`, so doctor and the sink can never disagree about
    // why. `anchor-unreadable` is `info` (transient/offline — nothing is lost,
    // the folder holds it and `vinaya log send` delivers it later, the same
    // reasoning the `unreachable` server case is `info` for); `anchor-mismatch`
    // is `warn` (a standing configuration divergence the operator must fix).
    if (destination.fallbackReason) {
      const message = `${writable} But it ${describeFolderFallback(destination.fallbackReason)}.`
      return withSource([
        destination.fallbackReason.kind === 'anchor-mismatch' ? warn('logs', message) : info('logs', message)
      ])
    }
    return withSource([ok('logs', writable)])
  }

  const probe = await deps.probeLogServer(destination.url, destination.headers)
  const where = urlForDisplay(destination.url)
  const clean = (text: string): string => withoutCredentialValues(text, destination.headers, credentialVars)

  if (probe.kind === 'credential-rejected') {
    return withSource([
      error(
        'logs',
        `the log server at ${where} is reachable but REFUSED this machine's credential ` +
          `(HTTP ${probe.status}). ${fix} — until then every event queues locally and a CI job's queue dies with ` +
          'its runner. Nothing was stored by this check.'
      )
    ])
  }
  if (probe.kind === 'refused') {
    return withSource([
      error(
        'logs',
        `the log server at ${where} answered HTTP ${probe.status}, which is not an acceptance — it is refusing ` +
          "delivery, so every event queues locally and a CI job's queue dies with its runner. A wrong path in " +
          '`logs.url` answers `404` before any credential is read, and a server missing its own ingest secret ' +
          "answers `500`; check the URL against the destination's ingest route and the destination's own " +
          'configuration. Nothing was stored by this check.'
      )
    ])
  }
  if (probe.kind === 'unreachable') {
    // `info`, not `warn`: doctor's health rule counts anything above `info` as
    // a failing run, and an offline machine must not fail this command — its
    // events are not lost, they wait in the local retry queue for the next
    // run. The line still says plainly that nothing answered.
    return withSource([
      info(
        'logs',
        `the log server at ${where} could not be reached (${clean(probe.detail)}) — this machine may simply be ` +
          'offline, which loses nothing: events stay in the local retry queue and deliver on the next run. ' +
          'Reported rather than failed for that reason; re-run this where the destination is reachable to have it ' +
          'checked for real.'
      )
    ])
  }
  const accepted =
    `the log server at ${where} is reachable and accepts this machine's credential ` +
    `(HTTP ${probe.status}). Nothing was stored by this check — the probe carries no event.`
  const digest = deps.readLogServerDigest ? await deps.readLogServerDigest(destination.url) : null
  if (digest === null || digest.kind === 'no-read-credential') {
    return withSource([
      ok(
        'logs',
        `${accepted} Its event-schema digest was not checked: this host holds no read credential ` +
          '(`logs.readHeaders`, set beside that same `logs.url`) for the stats route.'
      )
    ])
  }
  if (digest.kind === 'read-refused' || digest.kind === 'read-variable-unset') {
    const names = digest.variables.length > 0 ? digest.variables.join(', ') : '`logs.readHeaders`'
    const cause =
      digest.kind === 'read-refused'
        ? `the log server REFUSED this machine's read credential (HTTP ${digest.status}) — set ${names} to the server's read token`
        : `\`logs.readHeaders\` references ${names}, which is not set in this environment — set it to the server's read token`
    return withSource([
      warn(
        'logs',
        `${accepted} But ${cause}. Until then Statistics, Mission Control and the start-of-run sweep cannot read ` +
          'the Log server, and its event-schema digest was not checked (the value is never shown).'
      )
    ])
  }
  if (digest.kind === 'unread') {
    return withSource([ok('logs', `${accepted} Its event-schema digest was not checked: ${clean(digest.detail)}.`)])
  }
  const mismatch = schemaDigestMismatch(where, digest.digest, (deps.localSchemaDigest ?? localSchemaDigest)())
  if (mismatch !== null) return withSource([warn('logs', `${accepted} But ${mismatch}`)])
  return withSource([ok('logs', `${accepted} It validates with this CLI's event schema (${digest.digest}).`)])
}

/**
 * O3: the last folder fallback this machine recorded for this repository —
 * "last fallback: <time>, <reason>". A historical fact, not a live probe: the
 * `[logs]` finding above already reports where events go NOW, and this line
 * survives a launch path that discarded the sink's one-per-process standard
 * error line, which is exactly how the Mac reroute went unseen (`apps/cli/
 * specs/log.md` § Durable fallback reasons). `info` always — the reroute may
 * be long past and already fixed; the record is kept so it is not invisible.
 */
async function diagnoseLastLogFallback(deps: DoctorDeps): Promise<Finding[]> {
  const record = await (deps.readLastLogFallback ?? readLastLogFallbackReal)()
  if (record === null) return []
  return [info('logs-fallback', `last fallback: ${record.at}, ${record.reason}`)]
}

// ---------------------------------------------------------------------------
// agent-sandbox — report-only. On Linux, runs the dispatch's own pre-spawn
// sandbox probe (`probeClaudeSandboxOnHost`, which runs `probeAgentSandbox`
// against a settings file the dispatch's own writer puts in a throwaway
// directory), so `doctor` says before any task is launched whether a
// dispatched Claude agent could run a command on this host. Any other platform: the probe does not apply, and says so.
// The throwaway directory is removed before the finding is returned.
// ---------------------------------------------------------------------------
async function diagnoseAgentSandbox(deps: DoctorDeps, repoRoot: string): Promise<Finding[]> {
  const probeDeps = deps.agentSandboxProbe
  if (probeDeps === undefined) return []
  const platform = probeDeps.confinementPlatform()
  if (platform.platform !== 'linux') {
    return [
      info(
        'agent-sandbox',
        `the dispatch's sandbox probe applies only on Linux — on ${platform.platform} it does not apply and did not run.`
      )
    ]
  }
  const binaryPath = probeDeps.claudeBinary()
  if (binaryPath === null) {
    return [
      info('agent-sandbox', "`claude` is not on PATH, so the dispatch's sandbox probe could not run on this host.")
    ]
  }
  const outcome = await probeClaudeSandboxOnHost({ repoRoot, binaryPath, platform, run: probeDeps.run })
  if (outcome.kind === 'unconfined') {
    return [error('agent-sandbox', `a dispatched Claude agent would be refused on this host — ${outcome.warning}`)]
  }
  if (outcome.kind === 'settings-unwritten') {
    return [
      warn('agent-sandbox', "the dispatch's settings file could not be written, so the sandbox probe did not run.")
    ]
  }
  const filterNote = outcome.unixSocketFilterOff
    ? ` (the sandbox's Unix-socket filter is off: ${LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV}=1)`
    : ''
  if (outcome.result.ok) {
    return [ok('agent-sandbox', `a dispatched Claude agent ran a command in its sandbox on this host${filterNote}.`)]
  }
  const probeError = outcome.result.error
  const remedy =
    !outcome.unixSocketFilterOff && /seccomp/i.test(probeError)
      ? ` The kernel refuses the sandbox's Unix-socket seccomp step: the host's owner may set ` +
        `${LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV}=1 in the driver's own environment, which turns off only that filter.`
      : ''
  return [
    error(
      'agent-sandbox',
      `a dispatched Claude agent could not run a command in its sandbox on this host${filterNote}, ` +
        `so every Claude dispatch here is refused — ${probeError}${remedy}`
    )
  ]
}

// ---------------------------------------------------------------------------
// Report rendering
// ---------------------------------------------------------------------------
function symbolFor(severity: Severity): string {
  switch (severity) {
    case 'ok':
      return '✓'
    case 'info':
      return '·'
    case 'warn':
      return '⚠'
    case 'error':
      return '✗'
  }
}

function printReport(
  findings: Finding[],
  healthy: boolean,
  doctrineInfo: { root: string; source: DoctrineSource } | null
): void {
  process.stdout.write('vinaya doctor\n\n')
  if (doctrineInfo) {
    process.stdout.write(`doctrine: ${doctrineInfo.root} (${doctrineInfo.source})\n\n`)
  }
  for (const f of findings) {
    process.stdout.write(`${symbolFor(f.severity)} [${f.check}] ${f.message}\n`)
  }
  process.stdout.write(
    `\n${healthy ? 'Healthy — no findings.' : 'Findings above. vinaya doctor never mutates — nothing was changed.'}\n`
  )
}

// ---------------------------------------------------------------------------
// vinaya doctor
// ---------------------------------------------------------------------------
/** What the local findings need from the host: only how the hook folder is chosen and how the hooks path is read. */
export type LocalFindingDeps = Pick<DoctorDeps, 'hookDirFor' | 'readHooksPath'>

type FindingStep =
  | { local: true; run: () => Finding[] | Promise<Finding[]> }
  | { local: false; run: (deps: DoctorDeps) => Finding[] | Promise<Finding[]> }

/**
 * Every group of findings, in the order doctor prints them. A group marked `local` reads this repository's files and
 * its git settings alone; the rest ask the host, the forge or the log server. One list serves both the report and
 * the local read, so the two cannot drift.
 */
function doctorSteps(repo: RepoInfo, localDeps: LocalFindingDeps): FindingStep[] {
  const configRead = readConfig(repo.repoRoot)
  const config = configRead.kind === 'ok' ? configRead.config : null
  let hasDrift = false
  let agents: ReadonlySet<string> | null = null

  return [
    {
      local: true,
      run: () => findBrokenSettings(repo.repoRoot).map((broken) => error('config', brokenSettingsMessage(broken)))
    },
    {
      local: true,
      run: async () => {
        const findings: Finding[] = []
        if (configRead.kind === 'invalid') {
          // Reported below, with every other broken settings file.
        } else if (configRead.kind === 'missing' || !configRead.config.managed) {
          findings.push(error('install', 'vinaya is not initialized in this repo — run `vinaya init`.'))
          for (const { path, reason } of refusedGitHooks(repo.repoRoot, localDeps.hookDirFor(repo.repoRoot))) {
            findings.push(
              error('hooks', reason === 'unclear' ? unclearHookMessage(path) : `${path} is not a shell script.`)
            )
          }
        } else {
          const manifest = configRead.config.managed
          const hookDir = hookDirFromManifest(manifest, localDeps.hookDirFor(repo.repoRoot))
          const ctx: InitContext = {
            owner: repo.owner,
            repo: repo.repo,
            hookDir,
            selfHost: detectVendoredVinaya(repo.repoRoot),
            holdsLogSdkSource: holdsLogSdkSource(repo.repoRoot),
            ciSetup: readRepoCiSetup(repo.repoRoot),
            // Read back, never re-derived: a vendor the adopter deliberately
            // excluded via `--agents` must not be reported as "not installed".
            agents: resolveAgentVendors(manifest)
          }
          agents = ctx.agents
          const install = diagnoseInstall(repo.repoRoot, ctx, manifest)
          findings.push(...install.findings)
          hasDrift = install.hasDrift
          findings.push(...(await diagnoseHookRouting(repo.repoRoot, hookDir, localDeps.readHooksPath, manifest)))
          findings.push(...diagnoseCustomChecks(repo.repoRoot, configRead.config))
          findings.push(...diagnoseDocOwnersHealth(repo.repoRoot))
          findings.push(diagnosePrincipals(configRead.config))
        }
        return findings
      }
    },
    { local: false, run: () => (agents ? diagnoseVinayaOnPath(agents) : []) },
    { local: true, run: () => diagnoseProjectsCoherence(repo.repoRoot, config) },
    { local: true, run: () => diagnoseRiskyChanges(repo.repoRoot, config) },
    { local: true, run: () => diagnoseBlastRadiusDeprecation(repo.repoRoot, config) },
    { local: true, run: () => diagnoseBriefSchemaDrift(config) },
    { local: true, run: () => diagnoseEnvDeclarations(repo.repoRoot, config) },
    { local: true, run: () => diagnoseCheckClassification(config) },
    { local: false, run: () => diagnoseGlobalConfigChecks() },
    { local: false, run: (d) => diagnoseLocalOverride(process.cwd(), d.readDefaultBranchConfig) },
    { local: false, run: (d) => diagnoseTokenMetering(d) },
    { local: false, run: () => diagnoseGhReachable() },
    { local: false, run: (d) => diagnoseEnvironment(d, hasDrift) },
    {
      local: false,
      run: async (deps) => {
        const findings: Finding[] = []
        findings.push(await diagnoseBranchProtection(deps, repo.owner, repo.repo))
        return findings
      }
    },
    { local: false, run: (d) => diagnoseGateTrigger(d, repo, config) },
    { local: true, run: () => [diagnoseCodeowners(repo.repoRoot)] },
    { local: true, run: () => diagnoseTestCi(repo.repoRoot) },
    { local: false, run: (d) => diagnoseLogDestination(d) },
    { local: false, run: (d) => diagnoseOtlpAddress(d) },
    { local: false, run: (d) => diagnoseLastLogFallback(d) },
    { local: false, run: (d) => diagnoseAgentSandbox(d, repo.repoRoot) }
  ]
}

/**
 * The findings about the installation that this repository's files and its git settings alone decide, in doctor's
 * order. No forge, log server or host probe is asked, so none of their results can appear here. `vinaya upgrade`
 * reads them before and after its writes.
 */
export async function readLocalFindings(repo: RepoInfo, deps: LocalFindingDeps): Promise<Finding[]> {
  const findings: Finding[] = []
  for (const step of doctorSteps(repo, deps)) {
    if (step.local) findings.push(...(await step.run()))
  }
  return findings
}

export async function runDoctor(args: string[], deps: DoctorDeps): Promise<number> {
  const jsonOutput = args.includes('--json')

  const repo = await deps.detectRepo()
  if (!repo) {
    console.error('Error: not a git repository. Run `vinaya doctor` from inside your repo.')
    return 1
  }

  const doctrineInfo = resolveDoctrineRootInfo(undefined, repo.repoRoot)

  const findings: Finding[] = []
  for (const step of doctorSteps(repo, deps)) {
    findings.push(...(await (step.local ? step.run() : step.run(deps))))
  }

  const healthy = findings.every((f) => f.severity === 'ok' || f.severity === 'info')

  if (jsonOutput) {
    printJson({ healthy, findings, doctrineInfo })
  } else {
    printReport(findings, healthy, doctrineInfo)
  }

  return healthy ? 0 : 1
}

export async function doctorCommand(args: string[], bun: BunCheck): Promise<void> {
  allowBrokenSettings()
  process.exit(await runDoctor(args, realDeps(bun)))
}

import type { SurfaceExemption } from '@harness/workflow/tools/pr-report/surface-exemption'

export const SURFACE_EXEMPTIONS: Record<string, SurfaceExemption> = {
  doctor: { date: '2026-09-05', callsToday: 51, retiresVia: 'sharedCommandShell' }
}
