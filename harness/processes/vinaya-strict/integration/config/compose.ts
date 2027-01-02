import { CustomEventDeclarationsSchema } from '@harness/kernel/log/custom'
import { basename } from 'node:path'
import { z } from 'zod'
import { CHECK_SCHEMA_VERSION, emitCheckError } from '@harness/kernel/gates/checks/contract.js'
import { AGENT_VENDORS, type AgentVendor } from '@harness/kernel/adapters/agents/agent-vendors.js'
import {
  type ConfigLoadResult as KernelConfigLoadResult,
  createConfigLoader,
  gitCommonDir,
  InvalidConfigError,
  resolveCiTrustAnchorProbeRef as kernelResolveCiTrustAnchorProbeRef,
  type TrustAnchorFetcher,
  type TrustAnchorRead,
  trustAnchorRepo,
  trustAnchorRepoAsync
} from '@harness/kernel/config/loader/config-loader.js'
import { type ConfigProvider, installConfigProvider } from '@harness/kernel/config/loader/config-provider.js'
import {
  hookBlockPathRule,
  KERNEL_CHECK_ENTRY_FIELDS,
  KERNEL_CONFIG_REFINEMENTS,
  kernelConfigFragment,
  isSafeRepoRelPath,
  type LogsDestination,
  lintEnvDeclarations as kernelLintEnvDeclarations,
  MANAGED_MANIFEST_VERSION,
  managedManifestSchemas,
  resolveAgentVendors as kernelResolveAgentVendors,
  resolveLogsHeaderValues,
  resolveLogsSetting as kernelResolveLogsSetting,
  resolveRuntimeDirSetting as kernelResolveRuntimeDirSetting,
  resolveTaskRunner as kernelResolveTaskRunner,
  resolveTrustAnchorLogsDestination as kernelResolveTrustAnchorLogsDestination,
  resolveTrustAnchorRuntimeDir as kernelResolveTrustAnchorRuntimeDir,
  type TaskRunner
} from '@harness/kernel/config/schema/config-schema.js'
import { orderedShape } from '@harness/kernel/config/schema/process-config-section.js'
import {
  BRIEF_BUILTINS,
  type BriefBuiltin,
  type BriefSchema,
  type BriefSection,
  CANONICAL_HOOK_BLOCK_PREFIXES,
  createTrustedPrincipalsResolver,
  decisionRecordsPathIssue,
  findPersonalFile,
  getTokensCollectTrust,
  gitBlobHash,
  globalPrincipalsIgnoredWarning,
  globalReleaseActorIgnoredWarning,
  globalRolesIgnoredWarning,
  globalTokensCollectIgnoredWarning,
  isDefaultedAgentVendorPath,
  isHardSetting,
  LOCAL_OVERRIDABLE_KEYS,
  LOCAL_OVERRIDE_FILENAME,
  type LocalPacingOverride,
  personalFileKeys,
  resolveHardSettings as sectionResolveHardSettings,
  type TeamLocks,
  PRINCIPALS_FIX,
  type PrincipalsUnresolvedKind,
  PrincipalsUnresolvedError,
  type ProjectEntry,
  parseTokensCollectDeclaration,
  personalFileProblem,
  type RoleEntry,
  resolveCollisionThreshold as sectionResolveCollisionThreshold,
  resolveFactoryMode as sectionResolveFactoryMode,
  resolveVibeAutoMerge as sectionResolveVibeAutoMerge,
  resolvePlanAutoApprove as sectionResolvePlanAutoApprove,
  resolveGateCutovers as sectionResolveGateCutovers,
  resolveLocalPacingOverride,
  LOCAL_STOP_KEYS,
  type LocalStopKey,
  resolveLocalStop,
  isLocalChoiceKey,
  LOCAL_CHOICE_KEYS,
  type LocalChoiceKey,
  type LocalChoiceValues,
  resolveLocalChoices,
  isLocalNarrowingKey,
  LOCAL_NARROWING_KEYS,
  type LocalNarrowing,
  type LocalNarrowingKey,
  resolveLocalNarrowing,
  type TeamList,
  resolveReleaseActor as sectionResolveReleaseActor,
  resolveReviewAgent as sectionResolveReviewAgent,
  resolveReviewModel as sectionResolveReviewModel,
  resolveReviewRoundLimit as sectionResolveReviewRoundLimit,
  resolveRoundTests as sectionResolveRoundTests,
  resolveReviewPolicy as sectionResolveReviewPolicy,
  resolveAgentLocalPorts as sectionResolveAgentLocalPorts,
  resolveAgentPackageServers as sectionResolveAgentPackageServers,
  resolveScopeBoundary as sectionResolveScopeBoundary,
  resolveSecurityScanCommand as sectionResolveSecurityScanCommand,
  type TokensCollectDeclaration,
  type TokensCollectTrustEntry,
  type TokensCollectTrustStore,
  tokensCollectTrustKey,
  trustAnchorFallbackWarning,
  trustTokensCollectCommand,
  VINAYA_CHECK_ENTRY_FIELDS,
  VINAYA_CONFIG_FILENAME,
  VINAYA_CONFIG_SECTION,
  VINAYA_GLOBAL_CONFIG_FILENAME,
  VINAYA_GLOBAL_ONLY_KEYS,
  VINAYA_HOME
} from './vinaya-config-section.js'
import type { GateCutovers } from '../../tools/task-contract/gate-cutovers'
import type { ReviewPolicy } from '../../tools/task-contract/review-policy'

export { type RiskyChange, riskyPathMatcher } from './vinaya-config-section.js'

// The composition of the kernel's configuration keys with Vinaya's section
// into the one schema `vinaya.config.json` is validated against, and the one
// loader that reads it. `harness/processes/vinaya-strict/integration/config/compose.ts` re-exports what this
// module exports, under the names and types that module always had.
//
// The order below is the order the composed object schema reports a
// configuration's issues in. It is the order the keys were declared in when
// they were one schema, interleaving the two owners, so every refusal reads
// exactly as it did.

// One check entry's fields: the kernel's, with Vinaya's `principalOwed` after `ownWorkflow`.
const { validates, advisory, ...kernelCheckFieldsBeforeValidates } = KERNEL_CHECK_ENTRY_FIELDS
const CHECK_ENTRY_FIELDS = {
  ...kernelCheckFieldsBeforeValidates,
  ...VINAYA_CHECK_ENTRY_FIELDS,
  validates,
  advisory
}

const KERNEL_FRAGMENT = kernelConfigFragment({
  agentVendors: AGENT_VENDORS,
  hookBlockPrefixes: CANONICAL_HOOK_BLOCK_PREFIXES,
  logEvents: CustomEventDeclarationsSchema,
  checkEntryFields: CHECK_ENTRY_FIELDS
})

/** Every top-level key, kernel and Vinaya, in the order the composed schema declares them. */
export const CONFIG_KEY_ORDER = [
  'rings',
  'checks',
  'roles',
  'briefSchema',
  'managed',
  'principals',
  'releaseActor',
  'ci',
  'tokens',
  'blastRadius',
  'proseGates',
  'projects',
  'dispatch',
  'batch',
  'factoryMode',
  'vibeAutoMerge',
  'hardSettings',
  'riskyChanges',
  'scopeBoundary',
  'agentLocalPorts',
  'agentPackageServers',
  'reviewPolicy',
  'securityScan',
  'gateCutovers',
  'planning',
  'prePush',
  'report',
  'logPublish',
  'runtimeDir',
  'runner',
  'logs',
  'findings',
  'missionControl',
  'council',
  'decisionRecords',
  'generatedOutputs',
  'commits'
] as const

const VinayaConfigObjectSchema = z.object(
  orderedShape<typeof KERNEL_FRAGMENT & typeof VINAYA_CONFIG_SECTION.fragment>(
    CONFIG_KEY_ORDER,
    KERNEL_FRAGMENT,
    VINAYA_CONFIG_SECTION.fragment
  )
)

/**
 * Every setting's name as written in the file, group names included, taken from
 * the schema itself: objects (and each object of a union) are walked, anything
 * else is a setting with nothing to name inside it.
 */
function settingNames(schema: z.ZodTypeAny, prefix: string, names: Set<string>): Set<string> {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable)
    return settingNames(schema.unwrap(), prefix, names)
  if (schema instanceof z.ZodDefault) return settingNames(schema.removeDefault(), prefix, names)
  if (schema instanceof z.ZodEffects) return settingNames(schema.innerType(), prefix, names)
  if (schema instanceof z.ZodUnion) {
    for (const option of schema.options as z.ZodTypeAny[]) settingNames(option, prefix, names)
  }
  if (schema instanceof z.ZodObject) {
    for (const [key, value] of Object.entries(schema.shape as z.ZodRawShape)) {
      const name = prefix ? `${prefix}.${key}` : key
      names.add(name)
      settingNames(value, name, names)
    }
  }
  return names
}

const SETTING_NAMES = settingNames(VinayaConfigObjectSchema, '', new Set())

/** A misspelled lock would lock nothing, so a name that is no setting is refused. */
function hardSettingsNameSettings(config: { hardSettings?: string[] | undefined }, ctx: z.RefinementCtx): void {
  config.hardSettings?.forEach((name, index) => {
    if (SETTING_NAMES.has(name)) return
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['hardSettings', index],
      message: `"${name}" is not a setting — write its name as in the file, such as reviewPolicy.maxRounds`
    })
  })
}

/**
 * The configuration schema: the composed object, then every cross-key rule —
 * the kernel's, then Vinaya's — in one pass, so the issues they add keep one
 * order.
 */
export const VinayaConfigSchema = VinayaConfigObjectSchema.superRefine((config, ctx) => {
  for (const refine of KERNEL_CONFIG_REFINEMENTS) refine(config, ctx)
  for (const refine of VINAYA_CONFIG_SECTION.refinements) refine(config, ctx)
  hardSettingsNameSettings(config, ctx)
})

/** Every top-level key of the configuration, for introspection. */
export const VinayaConfigShape = VinayaConfigObjectSchema.shape

export type VinayaConfig = z.infer<typeof VinayaConfigSchema>

const CheckEntrySchema = VinayaConfigShape.checks.unwrap().valueSchema
export type CheckEntry = z.infer<typeof CheckEntrySchema>

const ManagedSchemas = managedManifestSchemas(AGENT_VENDORS, CANONICAL_HOOK_BLOCK_PREFIXES)
export type ManagedBlockRecord = z.infer<typeof ManagedSchemas.block>
export type ManagedManifest = z.infer<typeof ManagedSchemas.manifest>

const hookBlockPath = hookBlockPathRule(CANONICAL_HOOK_BLOCK_PREFIXES)

export function isCanonicalHookBlockPath(p: string): boolean {
  return hookBlockPath.isCanonical(p)
}

/** The persisted `--agents` selection as a set — every vendor when none was ever recorded. */
export function resolveAgentVendors(manifest: Pick<ManagedManifest, 'agents'> | null | undefined): Set<AgentVendor> {
  return kernelResolveAgentVendors(manifest, AGENT_VENDORS)
}

export const lintEnvDeclarations: (checks: Record<string, CheckEntry> | undefined) => string[] =
  kernelLintEnvDeclarations

// ── The machine-wide file's stripped keys, and the loader ──────────────────

export const GLOBAL_VINAYA_HOME = VINAYA_HOME
export const LOCAL_CONFIG_FILENAME = VINAYA_CONFIG_FILENAME

/** Shared with `vinaya doctor`'s permanent diagnostic so the load-time warning and the doctor finding say the same thing about one fact. */
export function globalChecksIgnoredWarning(path: string): string {
  return `${path}: "checks" registration in the global config is ignored — checks may only be registered from a repo-local vinaya.config.json.`
}

/**
 * `runtimeDir` is a folder, and the per-repository segment that keeps two
 * repositories' identically-numbered tasks apart is added only by
 * `defaultRuntimeDir`. Set machine-wide, every repository would share one
 * tree — one driver lock, one set of ownership epochs, one session file a
 * confined dispatch may read and write.
 */
export function globalRuntimeDirIgnoredWarning(path: string): string {
  return `${path}: "runtimeDir" in the global config is ignored — it carries no repository segment, so a machine-wide value would collapse every repository's task folders into one tree. Declare it from a repo-local vinaya.config.json.`
}

export {
  globalPrincipalsIgnoredWarning,
  globalReleaseActorIgnoredWarning,
  globalRolesIgnoredWarning,
  globalTokensCollectIgnoredWarning
}

/** A settings file that cannot be used: which file, and the setting and reason. */
export type BrokenSettings = { path: string; detail: string }

/** The words every broken-settings refusal carries; a pause is told apart by them. */
export const BROKEN_SETTINGS_PHRASE = 'is not a valid Vinaya configuration'

/** The one line every command, hook, check and health finding refuses a broken settings file with. */
export function brokenSettingsMessage({ path, detail }: BrokenSettings): string {
  return `${path} ${BROKEN_SETTINGS_PHRASE} (${detail.replace(/\s*[\r\n]+\s*/g, ' ')}) — fix the file; nothing runs on defaults in its place.`
}

/**
 * The same refusal for a place other people read, such as a pull request comment. A machine-wide or own file can hold
 * private values and a parser quotes what it could not read, so for those it names the file and the setting and never
 * the reason. The team's file is the repository's own, and its refusal is given whole.
 */
export function publicBrokenSettingsMessage({ path, detail }: BrokenSettings): string {
  if (basename(path) === 'vinaya.config.json') return brokenSettingsMessage({ path, detail })
  const setting = /^(?!unreadable:)([\w-]+(?:\.[\w-]+)*)(?: is not valid)?:/.exec(detail)?.[1]
  const where = setting === undefined ? '' : `setting \`${setting}\`; `
  return `${path} ${BROKEN_SETTINGS_PHRASE} (${where}the run's own output on this machine says why) — fix the file; nothing runs on defaults in its place.`
}

// Set only by a program that repairs or reports on the installation, which must run with a broken file.
let brokenSettingsAllowed = false

/** Lets this process read a broken file as absent — for the health report, upgrade and install, never for a run. */
export function allowBrokenSettings(allowed = true): void {
  brokenSettingsAllowed = allowed
}

/** The environment variable the pre-merge probe job sets to its checked-out pull-request ref. */
const CI_CONFIG_PROBE_REF_VARIABLE = 'VINAYA_CI_CONFIG_PROBE_REF'

const loader = createConfigLoader({
  schema: VinayaConfigSchema,
  localFileName: VINAYA_CONFIG_FILENAME,
  homeDir: VINAYA_HOME,
  globalFileName: VINAYA_GLOBAL_CONFIG_FILENAME,
  // The order each key is checked and stripped in, kernel and Vinaya keys interleaved.
  globalOnlyKeys: [
    {
      key: 'checks',
      present: (config) => Boolean(config.checks && Object.keys(config.checks).length > 0),
      warning: globalChecksIgnoredWarning
    },
    VINAYA_GLOBAL_ONLY_KEYS.roles,
    VINAYA_GLOBAL_ONLY_KEYS.principals,
    VINAYA_GLOBAL_ONLY_KEYS.releaseActor,
    VINAYA_GLOBAL_ONLY_KEYS.tokens,
    VINAYA_GLOBAL_ONLY_KEYS.commits,
    { key: 'runtimeDir', present: (config) => Boolean(config.runtimeDir), warning: globalRuntimeDirIgnoredWarning }
  ],
  invalidMessage: (path, detail) => brokenSettingsMessage({ path, detail }),
  toleratesInvalid: () => brokenSettingsAllowed,
  trustAnchorFallbackWarning,
  probeRefVariable: CI_CONFIG_PROBE_REF_VARIABLE
})

export const GLOBAL_CONFIG_PATH = loader.globalConfigPath

/**
 * The pre-merge probe ref, or `null` — the trust-anchor read's one CI-only seam,
 * named by `VINAYA_CI_CONFIG_PROBE_REF` (`resolveCiTrustAnchorProbeRef` in the
 * kernel loader holds the rule).
 */
export function resolveCiTrustAnchorProbeRef(env: NodeJS.ProcessEnv = process.env): string | null {
  return kernelResolveCiTrustAnchorProbeRef(env, CI_CONFIG_PROBE_REF_VARIABLE)
}

export type ConfigLoadResult = KernelConfigLoadResult<VinayaConfig>

/**
 * The active config file: the repo-local `vinaya.config.json` (walking up from
 * the cwd, never past the enclosing repository's root), else the global
 * `~/.vinaya/config.json`, else `null`.
 */
export const configPath: () => string | null = loader.configPath

/**
 * Every settings file that cannot be used from `cwd`: the team's `vinaya.config.json`, the machine-wide file and the
 * person's own file, in that order. A missing file is not broken. The team's list of locks is read from the default
 * branch only when the own file holds a bad value, which a lock would leave unused.
 */
export function findBrokenSettings(cwd: string = process.cwd()): BrokenSettings[] {
  const found: BrokenSettings[] = []
  const team = loader.findLocalConfig(cwd)
  for (const path of [team, loader.globalConfigPath]) {
    const detail = path === null ? null : loader.fileProblem(path)
    if (path !== null && detail !== null) found.push({ path, detail })
  }
  const own = personalFileProblem(() => teamListOnce(readTeamForChoices), cwd)
  if (own) found.push(own)
  return found
}

/** Throws `InvalidConfigError` for the first broken settings file; a program allowed to run with one passes. */
export function assertSettingsValid(cwd: string = process.cwd()): void {
  if (brokenSettingsAllowed) return
  const broken = findBrokenSettings(cwd)[0]
  if (broken) throw new InvalidConfigError(brokenSettingsMessage(broken), broken.path, broken.detail)
}

/**
 * Hierarchical config loader: the repo-local file, else the global one, else `null` when there is neither. Any broken
 * settings file throws, so no caller reads it as defaults. Inside a check the runner spawned (`VINAYA_CHECK_NAME` set)
 * standard error is the check-error channel, so there the refusal is one check-error line and the check fails.
 */
export function loadConfig(): VinayaConfig | null {
  try {
    assertSettingsValid()
    return loader.loadConfig()
  } catch (error) {
    const checkName = process.env.VINAYA_CHECK_NAME
    if (!(error instanceof InvalidConfigError) || !checkName) throw error
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: checkName,
      severity: 'error',
      message: error.message,
      agent_recovery_prompt: `Stop and report this: ${error.path} must be repaired by its owner before this check can run (${error.detail}).`,
      file: error.path
    })
    process.exit(1)
  }
}

/**
 * Same hierarchical resolution as `loadConfig()`, but a broken settings file goes back to the caller instead of
 * throwing — used by `check` and task runner selection, which word their own refusal.
 */
export function loadConfigChecked(scope?: 'repo-local'): ConfigLoadResult {
  const result = loader.loadConfigChecked(scope)
  // A caller that asks for the team's file alone is answered about it alone.
  if (!result.ok || scope === 'repo-local') return result
  const other = findBrokenSettings()[0]
  return other ? { ok: false, path: other.path, error: other.detail } : result
}

/**
 * Writes config to `<repoRoot or cwd>/vinaya.config.json` ('local') or
 * `~/.vinaya/config.json` ('global').
 */
export const writeConfig: (scope: 'local' | 'global', config: VinayaConfig, repoRoot?: string) => void =
  loader.writeConfig

/** The directory holding this repo's own repo-local `vinaya.config.json`, or `null`. */
export const repoLocalConfigDir: () => string | null = loader.repoLocalConfigDir

/**
 * The `ci.setup` command declared by the REPO-ROOT config, or `null` — never
 * the cwd-walking `loadConfig()`. Any read or parse failure is `null`, the same
 * output as an undeclared key.
 */
export function readRepoCiSetup(repoRoot: string): string | null {
  return loader.readRepoConfig(repoRoot)?.ci?.setup ?? null
}

/**
 * The `commits` format declared by the configuration of the working tree at `repoRoot` — the file its `commit-msg`
 * hook reads — or `null`. Any read or parse failure is `null`, the same output as an undeclared key.
 */
export function readRepoCommitFormat(repoRoot: string): { pattern: string; template: string } | null {
  return loader.readRepoConfig(repoRoot)?.commits ?? null
}

/**
 * The trust-anchor config — `vinaya.config.json` as it exists on the
 * repository's default branch per GitHub's own API, never the PR's checkout.
 * The ONLY sanctioned input to the resolvers of a trust-sensitive key
 * (`resolveReleaseActor`, `resolveReviewPolicy`). Every failure returns `null`.
 * `fetcher` is injectable for tests ONLY.
 */
export const loadTrustAnchorConfig: (
  fetcher?: TrustAnchorFetcher,
  options?: { quiet?: boolean }
) => VinayaConfig | null = loader.loadTrustAnchorConfig

/** `loadTrustAnchorConfig`, but a genuine forge-read failure other than a missing file is re-thrown. */
export const loadTrustAnchorConfigOrThrow: (fetcher?: TrustAnchorFetcher) => VinayaConfig | null =
  loader.loadTrustAnchorConfigOrThrow

/**
 * `loadTrustAnchorConfigOrThrow` for a caller that must not mistake a file it cannot use for one that says nothing:
 * `null` when the default branch has no configuration file; a file that is present but is not readable as JSON or
 * does not satisfy the schema throws, naming why. Prints nothing.
 */
export function loadTrustAnchorConfigStrict(
  fetcher: TrustAnchorFetcher = loader.fetchTrustAnchorConfig
): VinayaConfig | null {
  let content = ''
  // The loader's own read decides what a missing file and a failed read are; the content it saw is parsed here.
  loader.loadTrustAnchorConfigOrThrow(() => {
    content = fetcher()
    return ''
  })
  const problems: string[] = []
  const config = loader.parseTrustAnchorContent(content, (why) => problems.push(why))
  if (problems.includes('it did not satisfy the config schema')) {
    const parsed = VinayaConfigSchema.safeParse(JSON.parse(Buffer.from(content, 'base64').toString('utf8')))
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map(({ path }) => path.join('.') || '(root)'))]
      throw new Error(
        `the default branch's configuration cannot be used: it did not satisfy the config schema (${fields.join(', ')})`
      )
    }
  }
  if (problems.length > 0) throw new Error(`the default branch's configuration cannot be used: ${problems.join('; ')}`)
  return config
}

/** Whether the last `loadTrustAnchorConfigOrThrow` found a file it could not use, asked once. */
export const takeUnusableTrustAnchor: () => boolean = loader.takeUnusableTrustAnchor

/** The default branch's configuration, telling a failed read from a repository without one; never blocks. */
export const loadTrustAnchorConfigRead: (fetcher?: () => Promise<string>) => Promise<TrustAnchorRead<VinayaConfig>> =
  loader.loadTrustAnchorConfigRead

export const fetchDefaultTrustAnchorConfig: TrustAnchorFetcher = loader.fetchTrustAnchorConfig

/** A switch as it counts on this computer. `personal` says why the personal file holds off one the team has on. */
export type SwitchReading = { on: boolean; personal?: string }

/** The one place a switch's team value meets the personal file, which can only turn it off. */
function withPersonalStop(
  key: LocalStopKey,
  on: boolean,
  config: VinayaConfig | null,
  folder: string | undefined
): SwitchReading {
  const personal = resolveLocalStop(key, sectionResolveHardSettings(config), folder)
  return on && personal !== null ? { on: false, personal } : { on }
}

/**
 * `planning.autoApprove` as the default branch's configuration declares it, never the checkout's, which the personal
 * file of the repository at `folder` can turn off. A configuration that cannot be read leaves it off, with `unread`
 * naming why.
 */
export function readPlanAutoApprove(
  load: () => VinayaConfig | null = () => loadTrustAnchorConfigStrict(),
  folder?: string
): SwitchReading & { unread: string | null } {
  try {
    const config = load()
    const on = sectionResolvePlanAutoApprove(config)
    return { ...withPersonalStop('planning.autoApprove', on, config, folder), unread: null }
  } catch (error) {
    return { on: false, unread: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Factory mode as it counts on this computer: the default branch's `config`, which the personal file of the
 * repository at `folder` can turn off.
 */
export function readFactoryModeSetting(config: VinayaConfig | null, folder?: string): SwitchReading {
  return withPersonalStop('factoryMode', sectionResolveFactoryMode(config), config, folder)
}

/** `vibeAutoMerge` as it counts on this computer, read the way factory mode is. */
export function readVibeAutoMergeSetting(config: VinayaConfig | null, folder?: string): SwitchReading {
  return withPersonalStop('vibeAutoMerge', sectionResolveVibeAutoMerge(config), config, folder)
}

/** The one place the team's value of a setting a personal file can only make more careful meets that file. */
function personalCare(key: LocalNarrowingKey, config: VinayaConfig | null, folder: string | undefined) {
  const team = {
    hardSettings: sectionResolveHardSettings(config),
    packageServers: sectionResolveAgentPackageServers(config)
  }
  return resolveLocalNarrowing(key, team, folder)?.held ?? null
}

// The four readers below take the default branch's `config`, never the checkout's, and answer for this computer: the
// personal file of the repository at `folder` can only make each value more careful.

export function readScopeBoundarySetting(config: VinayaConfig | null, folder?: string): 'refuse' | 'record' {
  return personalCare('scopeBoundary', config, folder) ? 'refuse' : sectionResolveScopeBoundary(config)
}

export function readAgentLocalPortsSetting(config: VinayaConfig | null, folder?: string): boolean {
  return personalCare('agentLocalPorts', config, folder) ? false : sectionResolveAgentLocalPorts(config)
}

export function readAgentPackageServersSetting(config: VinayaConfig | null, folder?: string): string[] {
  return personalCare('agentPackageServers', config, folder)?.servers ?? sectionResolveAgentPackageServers(config)
}

/** Whether a run on this computer may start the council command of this setting by itself. */
export function readCouncilStartSetting(
  setting: 'automatic' | 'advisor',
  config: VinayaConfig | null,
  folder?: string
): boolean {
  if (config?.council?.[setting] === undefined) return false
  return personalCare(`council.${setting}`, config, folder) === null
}

const readTeamForChoices = (): VinayaConfig | null => loadTrustAnchorConfigStrict()

/** The team's list as each reader of the default branch gave it, so the code host is asked once a process. */
const teamLists = new WeakMap<() => VinayaConfig | null, TeamList>()

function teamListOnce(load: () => VinayaConfig | null): TeamList {
  let list = teamLists.get(load)
  if (!list) {
    try {
      list = { hardSettings: sectionResolveHardSettings(load()) }
    } catch (error) {
      list = { unread: error instanceof Error ? error.message : String(error) }
    }
    teamLists.set(load, list)
  }
  return list
}

/**
 * `config` with the personal values of `keys` laid over it, for the reader that starts something for the person who
 * wrote them (`resolveLocalChoices` holds the rules); `config` itself when none counts. Only such a reader calls
 * this: the loading of the configuration never does, so no personal value reaches a written file or a check.
 * `readTeam` reads the default branch's configuration, asked only when the file names one of `keys`.
 */
export function withPersonalSettings(
  config: VinayaConfig | null,
  keys: readonly LocalChoiceKey[],
  options: { folder?: string; readTeam?: () => VinayaConfig | null } = {}
): VinayaConfig | null {
  const own = resolveLocalChoices(keys, () => teamListOnce(options.readTeam ?? readTeamForChoices), options.folder)
  if (!own) return config
  const { agent, maxCapacity, reviewModel, reviewRoundLimit } = own
  const { timeoutMs, reviewerTimeoutMs, commandTimeoutMs, maxRuns } = own
  const result = { ...config } as VinayaConfig
  if (agent !== undefined) result.dispatch = { ...result.dispatch, agent }
  if (timeoutMs !== undefined) result.dispatch = { ...result.dispatch, timeoutMs }
  if (reviewerTimeoutMs !== undefined) result.dispatch = { ...result.dispatch, reviewerTimeoutMs }
  if (commandTimeoutMs !== undefined) result.report = { ...result.report, commandTimeoutMs }
  if (maxRuns !== undefined) result.council = { ...result.council, maxRuns }
  if (maxCapacity !== undefined) result.batch = { ...result.batch, maxCapacity }
  if (reviewModel !== undefined || reviewRoundLimit !== undefined) {
    result.planning = {
      ...result.planning,
      ...(reviewModel === undefined ? {} : { reviewModel: { ...result.planning?.reviewModel, ...reviewModel } }),
      ...(reviewRoundLimit === undefined ? {} : { reviewRoundLimit })
    }
  }
  return result
}

/** `loadTrustAnchorConfig` for a caller that must never block the event loop. */
export const loadTrustAnchorConfigAsync: (
  fetcher?: () => Promise<string>,
  options?: { quiet?: boolean }
) => Promise<VinayaConfig | null> = loader.loadTrustAnchorConfigAsync

/** The Principal list from the default branch's `principals`, with no fallback — see `createTrustedPrincipalsResolver`. */
export const resolveTrustedPrincipals: (fetcher?: TrustAnchorFetcher) => string[] = createTrustedPrincipalsResolver({
  fetch: loader.fetchTrustAnchorConfig,
  parse: loader.parseTrustAnchorContent
})

/** A malformed configuration must refuse a task start, even with a runner override. */
export function loadTaskRunner(override?: string): TaskRunner {
  const loaded = loadConfigChecked()
  if (!loaded.ok) throw new Error(`${loaded.path}: ${loaded.error}`)
  return resolveTaskRunner(override, loaded.config)
}

// ── Resolvers, under the types they always had ─────────────────────────────

export const resolveHardSettings: (config: VinayaConfig | null) => readonly string[] = sectionResolveHardSettings
export const resolveFactoryMode: (config: VinayaConfig | null) => boolean = sectionResolveFactoryMode
export const resolvePlanAutoApprove: (config: VinayaConfig | null) => boolean = sectionResolvePlanAutoApprove
export const resolveVibeAutoMerge: (config: VinayaConfig | null) => boolean = sectionResolveVibeAutoMerge
export const resolveAgentLocalPorts: (config: VinayaConfig | null) => boolean = sectionResolveAgentLocalPorts
export const resolveAgentPackageServers: (config: VinayaConfig | null) => string[] = sectionResolveAgentPackageServers
export const resolveScopeBoundary: (config: VinayaConfig | null) => 'refuse' | 'record' = sectionResolveScopeBoundary
export const resolveReleaseActor: (config: VinayaConfig | null) => string = sectionResolveReleaseActor
export const resolveReviewPolicy: (config: VinayaConfig | null) => ReviewPolicy = sectionResolveReviewPolicy
export const resolveSecurityScanCommand: (config: VinayaConfig | null) => readonly string[] | null =
  sectionResolveSecurityScanCommand
export const resolveGateCutovers: (config: VinayaConfig | null) => GateCutovers = sectionResolveGateCutovers
export const resolveCollisionThreshold: (config: VinayaConfig | null) => number = sectionResolveCollisionThreshold
export const resolveReviewRoundLimit: (config: VinayaConfig | null) => number = sectionResolveReviewRoundLimit
export const resolveRoundTests: (config: VinayaConfig | null) => 'change' | 'selection' = sectionResolveRoundTests
export const resolveReviewAgent: (config: VinayaConfig | null) => 'same' | 'different' = sectionResolveReviewAgent
export const resolveReviewModel: (
  config: VinayaConfig | null,
  reviewer: 'claude-code' | 'codex'
) => string | undefined = sectionResolveReviewModel
export const resolveRuntimeDirSetting: (config: VinayaConfig | null) => string | null = kernelResolveRuntimeDirSetting
export const resolveTrustAnchorRuntimeDir: (
  localRuntimeDir: string,
  trustAnchorConfig: VinayaConfig | null
) => string | null = kernelResolveTrustAnchorRuntimeDir
export const resolveLogsSetting: (config: VinayaConfig | null) => LogsDestination | null = kernelResolveLogsSetting
export const resolveTrustAnchorLogsDestination: (
  local: LogsDestination,
  trustAnchorConfig: VinayaConfig | null
) => LogsDestination | null = kernelResolveTrustAnchorLogsDestination
export const resolveTaskRunner: (override: string | undefined, config: VinayaConfig | null) => TaskRunner =
  kernelResolveTaskRunner

export {
  BRIEF_BUILTINS,
  decisionRecordsPathIssue,
  getTokensCollectTrust,
  gitBlobHash,
  gitCommonDir,
  isDefaultedAgentVendorPath,
  isSafeRepoRelPath,
  findPersonalFile,
  isHardSetting,
  LOCAL_OVERRIDABLE_KEYS,
  LOCAL_OVERRIDE_FILENAME,
  LOCAL_STOP_KEYS,
  resolveLocalStop,
  isLocalChoiceKey,
  LOCAL_CHOICE_KEYS,
  resolveLocalChoices,
  isLocalNarrowingKey,
  LOCAL_NARROWING_KEYS,
  resolveLocalNarrowing,
  personalFileKeys,
  MANAGED_MANIFEST_VERSION,
  PRINCIPALS_FIX,
  PrincipalsUnresolvedError,
  parseTokensCollectDeclaration,
  resolveLocalPacingOverride,
  resolveLogsHeaderValues,
  tokensCollectTrustKey,
  trustAnchorRepo,
  trustAnchorRepoAsync,
  trustTokensCollectCommand
}

export type {
  BriefBuiltin,
  BriefSchema,
  BriefSection,
  LocalChoiceKey,
  LocalChoiceValues,
  LocalNarrowing,
  LocalNarrowingKey,
  LocalPacingOverride,
  TeamList,
  TeamLocks,
  TrustAnchorRead,
  LogsDestination,
  PrincipalsUnresolvedKind,
  ProjectEntry,
  RoleEntry,
  TaskRunner,
  TokensCollectDeclaration,
  TokensCollectTrustEntry,
  TokensCollectTrustStore,
  TrustAnchorFetcher
}

// ── The provider kernel code reads through ─────────────────────────────────

// Kernel readers in a program that holds this composition return `VinayaConfig`.
declare module '@harness/kernel/config/loader/config-provider.js' {
  interface ComposedConfigRegistry {
    config: VinayaConfig
  }
}

/** Vinaya's composed loader, as the provider kernel code reads configuration through. */
export const vinayaConfigProvider: ConfigProvider = {
  homeDir: VINAYA_HOME,
  // The active file alone: log recording reads through this, and a broken second file must not move its records.
  loadConfig: () => loader.loadConfig(),
  loadTrustAnchorConfig: (options) => loadTrustAnchorConfig(undefined, options),
  loadTrustAnchorConfigAsync: (fetcher, options) => loadTrustAnchorConfigAsync(fetcher, options)
}

/**
 * Installs Vinaya's composed loader as the configuration provider. Each
 * composition root calls it before any command or run starts.
 */
export function installVinayaConfigProvider(): void {
  installConfigProvider(vinayaConfigProvider)
}

// Every program that composes Vinaya's configuration reads kernel
// configuration through it: a check program, a hook or a script the CLI
// spawns reaches this module through its own imports without passing through
// a composition root, and must not find the kernel's reads refused.
installVinayaConfigProvider()
