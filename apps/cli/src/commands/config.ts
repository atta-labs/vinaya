/**
 * `vinaya config list` and `vinaya config get` — every setting with its value and where it comes from — and
 * `vinaya config set` and `unset`, which show the difference and ask before they write it. Argument parsing, the
 * question and rendering only: what the router hands in reads the settings, plans and writes a change, and redacts
 * what may hold a credential, so nothing printed here, as text or JSON, can carry one.
 */
import { printJson } from '@harness/kernel/effects/envelope.js'
import { closeStdin, promptYesNoAnswer } from '@harness/kernel/effects/prompt.js'

/** One setting as it is rendered: what may hold a credential is already replaced. */
export type SettingReport = {
  name: string
  group: string
  help: string
  /** `null` when unset. */
  value: unknown
  source: string
  file: string | null
  default: unknown
  changed: boolean
  readFrom: 'checkout' | 'default-branch'
  locked: boolean | null
  trusted: boolean
  ownNotUsed: readonly string[]
  machineNotUsed: string | null
}

export type SettingsReport = {
  defaultBranch: { read: boolean; reason: string | null }
  settings: SettingReport[]
}

/** Reads every setting as it counts in `folder`. */
export type SettingsReader = (folder: string) => Promise<SettingsReport>

const LIST_USAGE = 'Usage: vinaya config list [--changed] [--json]'
const GET_USAGE = 'Usage: vinaya config get <name> [--json]'

const NAME_WIDTH = 40

function refuse(message: string): never {
  console.error(message)
  process.exit(2)
}

/** Text from a settings file or an address never moves the terminal's cursor. */
const plain = (text: string): string => text.replace(/\p{Cc}/gu, ' ')

const shown = (value: unknown): string => (value === null ? '(not set)' : plain(JSON.stringify(value)))

const source = (setting: SettingReport): string => (setting.trusted ? setting.source : `${setting.source}, not trusted`)

function unreadNotice({ defaultBranch }: SettingsReport): string[] {
  if (defaultBranch.read) return []
  return [
    `The default branch could not be read: ${plain(defaultBranch.reason ?? 'unknown error')}`,
    "A setting marked 'not trusted' shows this checkout's own value, not the one that counts.",
    ''
  ]
}

function listLines(report: SettingsReport, settings: readonly SettingReport[]): string[] {
  const lines = unreadNotice(report)
  let group: string | null = null
  for (const setting of settings) {
    if (setting.group !== group) {
      if (group !== null) lines.push('')
      group = setting.group
      lines.push(group)
    }
    lines.push(`  ${setting.name.padEnd(NAME_WIDTH)} ${shown(setting.value)}  (${source(setting)})`)
  }
  if (settings.length === 0) lines.push('No setting differs from its default.')
  return lines
}

function getLines(report: SettingsReport, setting: SettingReport): string[] {
  const row = (label: string, text: string) => `  ${label.padEnd(20)}${text}`
  const from = setting.file === null ? '' : ` — ${plain(setting.file)}`
  const locked =
    setting.locked === null
      ? 'unknown — the default branch could not be read'
      : setting.locked
        ? 'yes, the team locked it (hardSettings)'
        : 'no'
  return [
    ...unreadNotice(report),
    setting.name,
    `  ${setting.help}`,
    '',
    row('group', setting.group),
    row('value', shown(setting.value)),
    row('source', `${source(setting)}${from}`),
    row('default', shown(setting.default)),
    row('read from', setting.readFrom === 'default-branch' ? 'the default branch' : 'this checkout'),
    row('locked', locked),
    row('own value not used', setting.ownNotUsed.length === 0 ? 'none' : plain(setting.ownNotUsed.join('; '))),
    ...(setting.machineNotUsed === null ? [] : [row('machine value', `not used: ${plain(setting.machineNotUsed)}`)])
  ]
}

function print(lines: readonly string[]): void {
  process.stdout.write(`${lines.join('\n')}\n`)
}

export async function configListCommand(args: string[], read: SettingsReader): Promise<void> {
  if (args.some((word) => word !== '--changed' && word !== '--json')) refuse(LIST_USAGE)
  const report = await read(process.cwd())
  const settings = args.includes('--changed') ? report.settings.filter((setting) => setting.changed) : report.settings
  if (args.includes('--json')) printJson({ defaultBranch: report.defaultBranch, settings })
  else print(listLines(report, settings))
}

export async function configGetCommand(args: string[], read: SettingsReader): Promise<void> {
  const names = args.filter((word) => word !== '--json')
  const [name] = names
  if (names.length !== 1 || name === undefined || name.startsWith('-')) refuse(GET_USAGE)
  const report = await read(process.cwd())
  const setting = report.settings.find((candidate) => candidate.name === name)
  if (!setting) refuse(`vinaya config get: "${plain(name)}" is not a setting. See \`vinaya config list\`.`)
  if (args.includes('--json')) printJson({ defaultBranch: report.defaultBranch, setting })
  else print(getLines(report, setting))
}

export type ChangeRequest = { name: string; file: 'team' | 'own'; text?: string }

export type ChangePlanned =
  | { ok: true; path: string; diff: string; notices: readonly string[]; apply: () => string | null }
  | { ok: false; reason: string }

/** Plans the change `request` asks for in `folder`; only the plan's `apply` writes. */
export type SettingChangePlanner = (folder: string, request: ChangeRequest) => Promise<ChangePlanned>

export type ConfirmDeps = {
  /** Whether a person is there to be asked. */
  isTerminal: () => boolean
  /** `null` when the input ends without an answer. */
  confirm: (question: string) => Promise<boolean | null>
}

const terminal: ConfirmDeps = {
  isTerminal: () => process.stdin.isTTY === true,
  confirm: (question) => promptYesNoAnswer(question, false).finally(closeStdin)
}

const SET_USAGE = 'Usage: vinaya config set <name> <value> [--own] [--yes] [--json]'
const UNSET_USAGE = 'Usage: vinaya config unset <name> [--own] [--yes] [--json]'

const CHANGE_FLAGS = ['--own', '--yes', '--json']

/** Exit code 2 for a refusal, 1 for a change nobody could confirm, and 0 otherwise, a "no" included. */
async function change(
  request: ChangeRequest,
  flags: readonly string[],
  plan: SettingChangePlanner,
  deps: ConfirmDeps
): Promise<void> {
  const json = flags.includes('--json')
  const planned = await plan(process.cwd(), request)
  const report = {
    name: request.name,
    file: request.file,
    path: planned.ok ? planned.path : null,
    diff: planned.ok ? planned.diff : '',
    notices: planned.ok ? planned.notices : []
  }
  const end = (written: boolean, reason: string | null, code: number, said: string): void => {
    if (json) printJson({ ...report, written, reason })
    else if (code === 0) print([said])
    else console.error(said)
    if (code !== 0) process.exitCode = code
  }
  const refused = (reason: string) => end(false, reason, 2, `vinaya config: refused — ${plain(reason)}`)
  const unasked = (reason: string) => end(false, reason, 1, reason)

  if (!planned.ok) return refused(planned.reason)
  if (planned.diff === '') return end(false, null, 0, `Nothing to change in ${plain(planned.path)}.`)
  if (!json) {
    // A tab and a line break are the file's layout; no other control character reaches the terminal.
    const diff = planned.diff.replace(/[^\P{Cc}\t\n]/gu, ' ')
    print([diff, ...planned.notices.map((notice) => `Note: ${plain(notice)}`)])
  }
  if (!flags.includes('--yes')) {
    if (json) return unasked('Nothing was written: --json asks no question. Add --yes to write the change.')
    if (!deps.isTerminal()) {
      return unasked('Nothing was written: there is no terminal to ask in. Add --yes to write the change.')
    }
    const answer = await deps.confirm('Write this change?')
    if (answer === null) return unasked('Nothing was written: nobody answered. --yes writes it without the question.')
    if (!answer) return end(false, null, 0, 'Nothing was written.')
  }
  const failed = planned.apply()
  if (failed !== null) return refused(failed)
  end(true, null, 0, `Written to ${plain(planned.path)}. Nothing was committed.`)
}

function changeWords(args: string[], count: number, usage: string): { words: string[]; flags: string[] } {
  const flags = args.filter((word) => CHANGE_FLAGS.includes(word))
  const words = args.filter((word) => !CHANGE_FLAGS.includes(word))
  if (words.length !== count || words[0]?.startsWith('-')) refuse(usage)
  return { words, flags }
}

const fileOf = (flags: readonly string[]) => (flags.includes('--own') ? 'own' : 'team')

export async function configSetCommand(
  args: string[],
  plan: SettingChangePlanner,
  deps: ConfirmDeps = terminal
): Promise<void> {
  const { words, flags } = changeWords(args, 2, SET_USAGE)
  const [name, text] = words as [string, string]
  await change({ name, text, file: fileOf(flags) }, flags, plan, deps)
}

export async function configUnsetCommand(
  args: string[],
  plan: SettingChangePlanner,
  deps: ConfirmDeps = terminal
): Promise<void> {
  const { words, flags } = changeWords(args, 1, UNSET_USAGE)
  const [name] = words as [string]
  await change({ name, file: fileOf(flags) }, flags, plan, deps)
}
