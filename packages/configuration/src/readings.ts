import { LOG_SETTINGS } from '@attalabs/vinaya-log-sdk/settings-catalogue'
import { COUNCIL_SETTINGS } from '@harness/kernel/config/catalogue'
import { thresholdsOf } from '@harness/kernel/telemetry/findings-live'
import {
  isHardSetting,
  resolveAgentLocalPorts,
  resolveAgentPackageServers,
  resolveCollisionThreshold,
  resolveFactoryMode,
  resolveVibeAutoMerge,
  resolvePlanAutoApprove,
  resolveReleaseActor,
  resolveReviewAgent,
  resolveReviewPolicy,
  resolveReviewRoundLimit,
  resolveScopeBoundary,
  type VinayaConfig
} from '@harness/workflow/integration/config/compose'
import {
  DEFAULT_MAX_ROUNDS,
  DEFAULT_READY_PUSH_TIMEOUT_MINUTES
} from '@harness/workflow/tools/task-contract/review-policy'
import { DEFAULT_SILENCE } from '@harness/workflow/tools/mission-control/picture'
import type { SettingReading, SettingValue } from './answer'
import { type ShownFile, shownFile } from './file'
import { CONFIGURATION_PARTS, NUMBER_UNITS, numberUnit, OWN_SETTINGS } from './settings'
import { valueWords } from './words'

/**
 * Turns one parsed configuration into what the Configuration screen shows. Pure: whatever depends on the computer
 * (its mode, its own file, whether a log key is set) is an argument. Nothing here may return a header, an
 * environment value or a folder of this computer, so every free text passes one of the guards below.
 */

/*
 * The defaults below are exported by modules that run the factory. Importing those into a web app pulls the whole
 * engine into its bundle and fails its build, so they are written again here; a test reads each source file and
 * fails when a value there changes. A setting with a catalogue entry takes its default from the entry instead.
 */
export const FACTORY_DEFAULTS = {
  dispatchTimeoutMs: 14_400_000,
  reviewerTimeoutMs: 1_200_000,
  commandTimeoutMs: 900_000,
  maxRuns: COUNCIL_SETTINGS.maxRuns.default,
  batchCapacity: 1,
  maxRounds: DEFAULT_MAX_ROUNDS,
  keepDays: LOG_SETTINGS.keepDays.default,
  keepUnsentDays: LOG_SETTINGS.keepUnsentDays.default,
  sendBoundMs: LOG_SETTINGS.sendSeconds.default * 1000
} as const

export type ReadingContext = {
  /** Where the page is served from: one computer, a team's server, or the public site. */
  mode: 'laptop' | 'team' | 'public'
  /** The team's configuration as this computer's own file changes it; `null` when it changes nothing. */
  own: VinayaConfig | null
  /** Whether a key for the log server is set in the environment; never the key. */
  logKeys: boolean
}

export type Readings = {
  readings: Record<string, SettingReading>
  changedHere: number
  /** The team's file, with what the screen hides left out. */
  file: ShownFile
}

/** A locked setting by its name on the screen; the name of a group of settings stays as the file writes it. */
const settingName = (key: string): string =>
  CONFIGURATION_PARTS.flatMap((part) => part.sections.flatMap((section) => section.settings)).find(
    (setting) => setting.id === key
  )?.name ?? key

const AT_EACH_START = 'At each start'
export const OWN_FOLDER = 'Your own folder'
const OWN_COMMAND = 'Your own command'
const NO_LIMIT = 'No limit'
const RUNS_ON = { laptop: 'On this computer', team: 'On a team server', public: 'On the Vinaya website' }

function digits(value: number): string {
  const rounded = Math.round(value * 100) / 100
  // Keep enough precision near one for the displayed number to select the right unit.
  return String(rounded === 1 ? value : rounded)
}
const minutesOf = (ms: number): string => digits(ms / 60_000)
const hoursOf = (ms: number): string => digits(ms / 3_600_000)

function silenceWords(quiet: number, dead: number): string {
  const unit = NUMBER_UNITS.minutes
  const quietValue = digits(quiet)
  const deadValue = digits(dead)
  const quietUnit = numberUnit(quietValue, unit)
  const deadUnit = numberUnit(deadValue, unit)
  if (quietUnit === unit.plural && deadUnit === unit.plural) return `${quietValue} and ${deadValue} ${unit.plural}`
  return `${quietValue} ${quietUnit} and ${deadValue} ${deadUnit}`
}

const counted = (count: number, one: string, many: string, none = 'None'): string =>
  count === 0 ? none : `${count} ${count === 1 ? one : many}`

export const isAbsolutePath = (text: string): boolean => /^(?:[/~\\]|[a-zA-Z]:[\\/])/.test(text)

const folderText = (folder: string | undefined): string =>
  folder === undefined ? '' : isAbsolutePath(folder) ? OWN_FOLDER : folder

/**
 * A command is known by its program's plain name alone. Any argument may name a folder of a computer or carry a
 * credential, in more shapes than can be listed, so none is ever shown: "…" says there are some.
 */
export function commandText(parts: readonly string[]): string {
  const [program = '', ...args] = parts
  if (!/^[a-z][a-z0-9._-]{0,23}$/i.test(program)) return OWN_COMMAND
  return args.length > 0 ? `${program} …` : program
}

/** A web address by its server alone: a user, a path, a query or a fragment may each carry a key. "…" stands for a path. */
export function addressText(url: string | undefined): string {
  if (url === undefined || !URL.canParse(url)) return ''
  const parsed = new URL(url)
  return /^https?:$/.test(parsed.protocol) ? `${parsed.origin}${parsed.pathname === '/' ? '' : '/…'}` : ''
}

/** `claude-sonnet-5-6` reads "Claude Sonnet 5.6"; any other id stays as it is. */
function modelName(id: string | undefined): string {
  if (id === undefined) return ''
  const claude = /^claude-(sonnet|opus|haiku|fable)-(\d+)(?:-(\d{1,2}))?$/.exec(id)
  if (claude === null) return id
  const [, family = '', major, minor] = claude
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ''}`
}

const CODE_THRESHOLD_WORDS = { BLOCKER: 'Only the worst', MAJOR: 'Serious and worse', MINOR: 'All, small ones too' }
const SECURITY_THRESHOLD_WORDS = {
  CRITICAL: 'Only critical',
  HIGH: 'High and worse',
  MEDIUM: 'Medium and worse',
  LOW: 'All'
}

type Entry = [id: string, value: SettingValue, more?: readonly SettingValue[]]

/** The review policy's settings; empty when the file holds a value the factory itself refuses. */
function reviewReadings(config: VinayaConfig): Record<string, SettingReading> {
  let policy: ReturnType<typeof resolveReviewPolicy>
  try {
    policy = resolveReviewPolicy(config)
  } catch {
    return {}
  }
  const { maxTaskMinutes, readyPushTimeoutMinutes } = policy
  return {
    'reviewPolicy.codeReviewThreshold': { value: CODE_THRESHOLD_WORDS[policy.codeReviewThreshold] },
    'reviewPolicy.securityThreshold': { value: SECURITY_THRESHOLD_WORDS[policy.securityThreshold] },
    'reviewPolicy.maxRounds': { value: digits(config.reviewPolicy?.maxRounds ?? FACTORY_DEFAULTS.maxRounds) },
    // a limit of 0 is one the factory does not apply; a word stands for it, with no unit
    'reviewPolicy.maxTaskMinutes': { value: maxTaskMinutes === 0 ? NO_LIMIT : digits(maxTaskMinutes / 60) },
    'reviewPolicy.readyPushTimeoutMinutes': {
      value: digits(readyPushTimeoutMinutes ?? DEFAULT_READY_PUSH_TIMEOUT_MINUTES)
    }
  }
}

/** Every setting of one configuration, whoever wrote it. */
function readAll(config: VinayaConfig, context: ReadingContext): Record<string, SettingReading> {
  const logs = config.logs || undefined

  const planModels = [config.planning?.reviewModel?.claude, config.planning?.reviewModel?.codex]
    .filter((model) => model !== undefined)
    .map(modelName)
  const automatic = config.council?.automatic
  const advisor = config.council?.advisor
  const findings = thresholdsOf(config.findings)
  const checks = Object.keys(config.checks ?? {}).length
  const prose = config.proseGates
  const proseRules = prose?.rules
  const addedRules = proseRules?.custom?.length ?? 0
  const changedRules = Object.keys(proseRules?.defaults ?? {}).length + (proseRules?.exempt?.length ?? 0)
  const ownProsePaths = Boolean(
    prose &&
      [
        prose.doctrineRoot,
        prose.readerFacingPrefix,
        prose.readerFacingSuffix,
        prose.legacySlugDir,
        prose.sourceComments,
        prose.specPaths,
        prose.productPaths,
        prose.published
      ].some((value) => value !== undefined)
  )
  const briefParts = [config.briefSchema?.pr, config.briefSchema?.issue, config.briefSchema?.milestone].reduce(
    (sum, schema) => sum + (schema?.sections.length ?? 0),
    0
  )
  const quiet = config.missionControl?.quietMinutes ?? DEFAULT_SILENCE.quietMs / 60_000
  const dead = config.missionControl?.presumedDeadMinutes ?? DEFAULT_SILENCE.deadMs / 60_000

  const entries: Entry[] = [
    ['planning.autoApprove', resolvePlanAutoApprove(config)],
    ['factoryMode', resolveFactoryMode(config)],
    ['vibeAutoMerge', resolveVibeAutoMerge(config)],
    ['riskyChanges', config.riskyChanges?.map(({ name }) => name).join(', ') || 'None'],
    ['hardSettings', (config.hardSettings ?? []).map(settingName).join(', ') || 'None'],
    ['scopeBoundary', resolveScopeBoundary(config) === 'record'],
    ['principals', (config.principals ?? []).join(', ')],
    ['releaseActor', resolveReleaseActor(config)],

    // With no agent named neither side is set, so words stand in for the two-sided control.
    ['dispatch.agent', config.dispatch?.agent ? config.dispatch.agent === 'codex' : 'You choose at each start'],
    ['planning.reviewAgent', resolveReviewAgent(config) === 'different'],
    ['planning.reviewModel', planModels.join(', ')],
    ['roles', counted(Object.keys(config.roles ?? {}).length, 'of your own', 'of your own', 'Vinaya’s own')],

    ['planning.reviewRoundLimit', digits(resolveReviewRoundLimit(config))],
    ['planning.collisionThreshold', digits(resolveCollisionThreshold(config))],
    ['securityScan', config.securityScan ? commandText(config.securityScan.command) : ''],
    ['checks', counted(checks, 'added', 'added')],
    ['checks.options', counted(checks, 'check of your own', 'checks of your own', 'Vinaya’s own')],

    ['batch.maxCapacity', digits(config.batch?.maxCapacity ?? FACTORY_DEFAULTS.batchCapacity)],
    ['dispatch.timeoutMs', hoursOf(config.dispatch?.timeoutMs ?? FACTORY_DEFAULTS.dispatchTimeoutMs)],
    ['dispatch.reviewerTimeoutMs', minutesOf(config.dispatch?.reviewerTimeoutMs ?? FACTORY_DEFAULTS.reviewerTimeoutMs)],
    ['report.commandTimeoutMs', minutesOf(config.report?.commandTimeoutMs ?? FACTORY_DEFAULTS.commandTimeoutMs)],

    ['agentLocalPorts', resolveAgentLocalPorts(config)],
    ['agentPackageServers', resolveAgentPackageServers(config).join(', ')],
    ['ci.setup', counted(config.ci ? 1 : 0, 'command', 'commands')],
    ['runtimeDir', folderText(config.runtimeDir)],

    ['rings.ring1_forgeWriteInterception', config.rings?.ring1_forgeWriteInterception !== false],
    ['briefSchema', counted(briefParts, 'part', 'parts', 'Nothing')],
    ['rings.ring2_asyncAudits', config.rings?.ring2_asyncAudits !== false],
    ['commits', config.commits ? 'Your own' : 'Vinaya’s own'],
    ['prePush.alwaysRun', counted(config.prePush?.alwaysRun?.length ?? 0, 'test', 'tests')],
    ['prePush.advisoryWorkflows', counted(config.prePush?.advisoryWorkflows?.length ?? 0, 'check', 'checks')],
    [
      'proseGates.rules',
      addedRules > 0 ? `${addedRules} added` : changedRules > 0 ? `${changedRules} changed` : 'Vinaya’s own'
    ],
    ['proseGates.paths', ownProsePaths ? 'Your own' : 'Vinaya’s own'],
    ['decisionRecords.path', folderText(config.decisionRecords?.path)],
    ['blastRadius.extraDomains', counted(config.blastRadius?.extraDomains?.length ?? 0, 'area', 'areas')],
    ['projects', counted(config.projects?.length ?? 0, 'name', 'names')],

    ['ai-for-one-start', AT_EACH_START],
    ['model-for-one-start', AT_EACH_START],
    ['how-hard-the-ai-thinks', AT_EACH_START],
    ['tasks-together-for-one-start', AT_EACH_START],
    ['ai-and-model-for-one-task', 'In the task'],
    ['size-of-the-model-for-one-task', 'In the task'],
    ['hold-one-task', 'A label'],
    ['let-one-change-skip-a-check', 'A label'],
    ['stop-all-new-work', 'A command'],
    ['vinaya.config.local.json', context.mode === 'laptop' ? 'None changed' : 'On each computer'],
    ['ai-tools-that-know-this-project', 'Set up one time'],

    ['logs', config.logs !== false],
    ['tokens.collect', config.tokens?.collect ? commandText(config.tokens.collect.trim().split(/\s+/)) : ''],
    ['logs.events', counted(Object.keys(logs?.events ?? {}).length, 'kind', 'kinds')],
    ['logs.url', logs?.url !== undefined, [addressText(logs?.url)]],
    ['logs.otlp', logs?.otlp !== undefined, [addressText(logs?.otlp?.url)]],
    [
      'keys-for-the-log-server',
      // the website's own environment says nothing of the team's computers
      context.mode === 'public' ? 'On each computer' : context.logKeys ? 'Present' : 'Not present'
    ],
    ['logs.keepDays', digits(logs?.keepDays ?? FACTORY_DEFAULTS.keepDays)],
    [
      'logs.keepUnsentDays',
      digits(logs?.keepUnsentDays ?? FACTORY_DEFAULTS.keepUnsentDays),
      [digits(logs?.sendSeconds ?? FACTORY_DEFAULTS.sendBoundMs / 1000)]
    ],
    ['logs.folder', folderText(logs?.folder)],

    [
      'council.automatic',
      automatic !== undefined,
      automatic
        ? [modelName(automatic.model), digits(automatic.merges), digits(automatic.perDay), digits(automatic.minutes)]
        : ['', '', '', '']
    ],
    ['council.maxRuns', digits(config.council?.maxRuns ?? FACTORY_DEFAULTS.maxRuns)],
    [
      'findings',
      digits(findings.refusals),
      [digits(findings.taskRounds), digits(findings.taskMinutes), digits(findings.minRuns)]
    ],
    [
      'council.advisor',
      advisor !== undefined,
      advisor ? [modelName(advisor.model), modelName(advisor.checkerModel), digits(advisor.perDay)] : ['', '', '']
    ],
    ['use-good-ideas-without-asking-me', false],
    ['where-this-website-runs', RUNS_ON[context.mode]],
    ['missionControl', silenceWords(quiet, dead)]
  ]

  const readings = reviewReadings(config)
  for (const [id, value, more] of entries) readings[id] = more ? { value, more } : { value }
  return readings
}

/** The team's settings, each one a developer's own file changes here shown as that file has it, beside the team's. */
export function readingsOf(parsed: VinayaConfig | null, context: ReadingContext): Readings {
  const config: VinayaConfig = parsed ?? {}
  const readings = readAll(config, context)
  const mine = context.mode === 'laptop' && context.own ? readAll(context.own, context) : null
  let changedHere = 0
  for (const { id, key, control, standard } of OWN_SETTINGS) {
    const team = readings[id]
    if (team === undefined) continue
    if (isHardSetting(key, config.hardSettings ?? [])) {
      readings[id] = { ...team, locked: true }
      continue
    }
    const own = mine?.[id]
    if (own === undefined || own.value === team.value) continue
    changedHere += 1
    readings[id] = { ...own, team: valueWords(control, team.value, standard) }
  }
  if (changedHere > 0) readings['vinaya.config.local.json'] = { value: `${changedHere} changed` }
  return { readings, changedHere, file: shownFile(config) }
}
