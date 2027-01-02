import { thresholdsOf } from '@harness/kernel/telemetry/findings-live'
import { isHardSetting } from '@harness/workflow/integration/config/compose'
import type { TeamSettings } from '@harness/workflow/integration/config/read-settings'
import type { SettingEntry, SettingReading, SettingValue } from './answer'
import { type ShownFile, shownFile, shownValue } from './file'
import { CONFIGURATION_PARTS, NUMBER_UNITS, numberUnit, OWN_SETTINGS, shownByRow } from './settings'
import { valueWords } from './words'

/**
 * Turns one team's settings, each asked for by its name, into what the Configuration screen shows. Pure: whatever
 * depends on the computer (its mode, its own file, whether a log key is set) is an argument. Nothing here may return a
 * header, an environment value or a folder of this computer, so every free text passes one of the guards below.
 */

export type ReadingContext = {
  /** Where the page is served from: one computer, a team's server, or the public site. */
  mode: 'laptop' | 'team' | 'public'
  /** The settings this computer's own file changes, each by its name; `null` when there is none to speak of. */
  own: ReadonlyMap<string, unknown> | null
  /** Whether a key for the log server is set in the environment; never the key. */
  logKeys: boolean
}

export type Readings = {
  readings: Record<string, SettingReading>
  changedHere: number
  /** The team's file, with what the screen hides left out. */
  file: ShownFile
  entries: SettingEntry[]
  hidden: string[]
}

type Get = (name: string) => unknown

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
function reviewReadings(get: Get): Record<string, SettingReading> {
  const code = CODE_THRESHOLD_WORDS[get('reviewPolicy.codeReviewThreshold') as keyof typeof CODE_THRESHOLD_WORDS]
  const security =
    SECURITY_THRESHOLD_WORDS[get('reviewPolicy.securityThreshold') as keyof typeof SECURITY_THRESHOLD_WORDS]
  const [maxRounds, maxTaskMinutes, readyPush] = (
    ['maxRounds', 'maxTaskMinutes', 'readyPushTimeoutMinutes'] as const
  ).map((key) => get(`reviewPolicy.${key}`) as number)
  const whole = (value: number, least: number) => Number.isInteger(value) && value >= least
  if (!code || !security || !whole(maxRounds!, 1) || !whole(maxTaskMinutes!, 0) || !whole(readyPush!, 1)) return {}
  return {
    'reviewPolicy.codeReviewThreshold': { value: code },
    'reviewPolicy.securityThreshold': { value: security },
    'reviewPolicy.maxRounds': { value: digits(maxRounds!) },
    // a limit of 0 is one the factory does not apply; a word stands for it, with no unit
    'reviewPolicy.maxTaskMinutes': { value: maxTaskMinutes === 0 ? NO_LIMIT : digits(maxTaskMinutes! / 60) },
    'reviewPolicy.readyPushTimeoutMinutes': { value: digits(readyPush!) }
  }
}

const PROSE_PATHS = shownByRow('proseGates.paths').slice(1)
const BRIEF_SECTIONS = shownByRow('briefSchema').slice(1)

/** Every row of one set of settings, whoever wrote them. */
function readAll(get: Get, context: ReadingContext): Record<string, SettingReading> {
  const text = (name: string) => get(name) as string | undefined
  const number = (name: string) => get(name) as number
  const list = (name: string) => (get(name) ?? []) as readonly unknown[]
  const keys = (name: string) => Object.keys((get(name) ?? {}) as object).length

  const planModels = [text('planning.reviewModel.claude'), text('planning.reviewModel.codex')]
    .filter((model) => model !== undefined)
    .map(modelName)
  const automatic = get('council.automatic') as Record<string, number> & { model: string }
  const advisor = get('council.advisor') as { model: string; checkerModel: string; perDay: number }
  const findings = thresholdsOf({
    minRuns: number('findings.minRuns'),
    count: number('findings.count'),
    rounds: number('findings.rounds'),
    minutes: number('findings.minutes')
  })
  const checks = keys('checks')
  const proseRules = get('proseGates.rules') as
    | { custom?: unknown[]; defaults?: object; exempt?: unknown[] }
    | undefined
  const addedRules = proseRules?.custom?.length ?? 0
  const changedRules = Object.keys(proseRules?.defaults ?? {}).length + (proseRules?.exempt?.length ?? 0)
  const ownProsePaths = PROSE_PATHS.some((name) => get(name) !== undefined)
  const briefParts = BRIEF_SECTIONS.reduce((sum, name) => sum + list(name).length, 0)
  const agent = text('dispatch.agent')
  const command = get('securityScan.command') as string[] | undefined
  const collect = text('tokens.collect')
  const url = text('logs.url')
  const otlpUrl = text('logs.otlp.url')

  const entries: Entry[] = [
    ['planning.autoApprove', get('planning.autoApprove') === true],
    ['factoryMode', get('factoryMode') === true],
    ['vibeAutoMerge', get('vibeAutoMerge') === true],
    ['riskyChanges', (list('riskyChanges') as { name: string }[]).map(({ name }) => name).join(', ') || 'None'],
    ['hardSettings', (list('hardSettings') as string[]).map(settingName).join(', ') || 'None'],
    ['scopeBoundary', get('scopeBoundary') === 'record'],
    ['principals', list('principals').join(', ')],
    ['releaseActor', text('releaseActor')!],

    // With no agent named neither side is set, so words stand in for the two-sided control.
    ['dispatch.agent', agent ? agent === 'codex' : 'You choose at each start'],
    ['planning.reviewAgent', get('planning.reviewAgent') === 'different'],
    ['planning.reviewModel', planModels.join(', ')],
    ['roles', counted(keys('roles'), 'of your own', 'of your own', 'Vinaya’s own')],

    ['planning.reviewRoundLimit', digits(number('planning.reviewRoundLimit'))],
    ['planning.collisionThreshold', digits(number('planning.collisionThreshold'))],
    ['securityScan', command ? commandText(command) : ''],
    ['checks', counted(checks, 'added', 'added')],
    ['checks.options', counted(checks, 'check of your own', 'checks of your own', 'Vinaya’s own')],

    ['batch.maxCapacity', digits(number('batch.maxCapacity'))],
    ['dispatch.timeoutMs', hoursOf(number('dispatch.timeoutMs'))],
    ['dispatch.reviewerTimeoutMs', minutesOf(number('dispatch.reviewerTimeoutMs'))],
    ['report.commandTimeoutMs', minutesOf(number('report.commandTimeoutMs'))],

    ['agentLocalPorts', get('agentLocalPorts') === true],
    ['agentPackageServers', list('agentPackageServers').join(', ')],
    ['ci.setup', counted(get('ci.setup') ? 1 : 0, 'command', 'commands')],
    ['runtimeDir', folderText(text('runtimeDir'))],

    ['rings.ring1_forgeWriteInterception', get('rings.ring1_forgeWriteInterception') !== false],
    ['briefSchema', counted(briefParts, 'part', 'parts', 'Nothing')],
    ['rings.ring2_asyncAudits', get('rings.ring2_asyncAudits') !== false],
    ['commits', get('commits.pattern') !== undefined ? 'Your own' : 'Vinaya’s own'],
    ['prePush.alwaysRun', counted(list('prePush.alwaysRun').length, 'test', 'tests')],
    ['prePush.advisoryWorkflows', counted(list('prePush.advisoryWorkflows').length, 'check', 'checks')],
    [
      'proseGates.rules',
      addedRules > 0 ? `${addedRules} added` : changedRules > 0 ? `${changedRules} changed` : 'Vinaya’s own'
    ],
    ['proseGates.paths', ownProsePaths ? 'Your own' : 'Vinaya’s own'],
    ['decisionRecords.path', folderText(text('decisionRecords.path'))],
    ['blastRadius.extraDomains', counted(list('blastRadius.extraDomains').length, 'area', 'areas')],
    ['projects', counted(list('projects').length, 'name', 'names')],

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

    ['logs', get('logs') !== false],
    ['tokens.collect', collect ? commandText(collect.trim().split(/\s+/)) : ''],
    ['logs.events', counted(keys('logs.events'), 'kind', 'kinds')],
    ['logs.url', url !== undefined, [addressText(url)]],
    ['logs.otlp', otlpUrl !== undefined, [addressText(otlpUrl)]],
    [
      'keys-for-the-log-server',
      // the website's own environment says nothing of the team's computers
      context.mode === 'public' ? 'On each computer' : context.logKeys ? 'Present' : 'Not present'
    ],
    ['logs.keepDays', digits(number('logs.keepDays'))],
    ['logs.keepUnsentDays', digits(number('logs.keepUnsentDays')), [digits(number('logs.sendSeconds'))]],
    ['logs.folder', folderText(text('logs.folder'))],

    [
      'council.automatic',
      automatic !== undefined,
      automatic
        ? [modelName(automatic.model), digits(automatic.merges!), digits(automatic.perDay!), digits(automatic.minutes!)]
        : ['', '', '', '']
    ],
    ['council.maxRuns', digits(number('council.maxRuns'))],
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
    [
      'missionControl',
      silenceWords(number('missionControl.quietMinutes'), number('missionControl.presumedDeadMinutes'))
    ]
  ]

  const readings = reviewReadings(get)
  for (const [id, value, more] of entries) readings[id] = more ? { value, more } : { value }
  return readings
}

/** A value of any setting in words, for a setting the screen has no row of its own for. */
function entryValue(name: string, value: unknown): SettingValue {
  if (value === undefined || value === null) return ''
  if (typeof value === 'boolean') return value
  const shown = shownValue(value, name.split('.'))
  if (Array.isArray(shown)) {
    if (shown.every((each) => typeof each !== 'object')) return shown.join(', ') || 'None'
    return counted(shown.length, 'item', 'items')
  }
  if (typeof shown === 'object' && shown !== null) return counted(Object.keys(shown).length, 'entry', 'entries')
  return String(shown)
}

/** The shown file without what is not public; a group left empty goes with it. */
function publicFile(file: ShownFile, { catalogue }: TeamSettings): ShownFile {
  const names = [...catalogue.settings.values()]
  const walk = (value: Record<string, unknown>, path: readonly string[]): ShownFile =>
    Object.fromEntries(
      Object.entries(value).flatMap(([key, each]) => {
        const name = [...path, key].join('.')
        const group = typeof each === 'object' && each !== null && !Array.isArray(each)
        const holdsMore = names.some((setting) => setting.public && setting.name.startsWith(`${name}.`))
        if (group && holdsMore) {
          const kept = walk(each as Record<string, unknown>, [...path, key])
          return Object.keys(kept).length > 0 ? [[key, kept]] : []
        }
        // a key that no public entry names is not shown
        return catalogue.settings.get(name)?.public ? [[key, each]] : []
      })
    )
  return walk(file, [])
}

/** The team's settings, each one a developer's own file changes here shown as that file has it, beside the team's. */
export function readingsOf(team: TeamSettings, context: ReadingContext): Readings {
  const teamGet: Get = (name) => team.settings.get(name)
  const own = context.mode === 'laptop' ? context.own : null
  const readings = readAll(teamGet, context)
  const mine = own ? readAll((name) => (own.has(name) ? own.get(name) : teamGet(name)), context) : null
  const hardSettings = (teamGet('hardSettings') ?? []) as readonly string[]
  let changedHere = 0
  for (const { id, key, control, standard } of OWN_SETTINGS) {
    const held = readings[id]
    if (held === undefined) continue
    if (isHardSetting(key, hardSettings)) {
      readings[id] = { ...held, locked: true }
      continue
    }
    const changed = mine?.[id]
    if (changed === undefined || changed.value === held.value) continue
    changedHere += 1
    readings[id] = { ...changed, team: valueWords(control, held.value, standard) }
  }
  if (changedHere > 0) readings['vinaya.config.local.json'] = { value: `${changedHere} changed` }

  const list = [...team.catalogue.settings.values()].filter((setting) => context.mode !== 'public' || setting.public)
  const entries = list.map(({ name, help, default: fallback }): SettingEntry => {
    const chosen = own?.has(name) === true
    const words = entryValue(name, fallback)
    return {
      name,
      help,
      value: entryValue(name, chosen ? own.get(name) : teamGet(name)),
      source: chosen ? 'own' : team.settings.explain(name).source,
      standard: words === '' ? 'Not set' : typeof words === 'boolean' ? (words ? 'On' : 'Off') : words
    }
  })

  const file = shownFile(team.written)
  if (context.mode !== 'public') return { readings, changedHere, file, entries, hidden: [] }
  const secret = (name: string) => team.catalogue.settings.get(name)?.public === false
  const hidden = CONFIGURATION_PARTS.flatMap((part) => part.sections.flatMap((section) => section.settings))
    .map(({ id }) => id)
    .filter((id) => shownByRow(id).some(secret))
  for (const id of hidden) delete readings[id]
  return { readings, changedHere, file: publicFile(file, team), entries, hidden }
}
