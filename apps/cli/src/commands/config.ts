/**
 * `vinaya config list` and `vinaya config get` — every setting with its value and where it comes from. Argument
 * parsing and rendering only: `integration/config-command.ts` reads the settings and redacts what may hold a
 * credential, so nothing printed here, as text or JSON, can carry one.
 */
import { printJson } from '@harness/kernel/effects/envelope.js'
import {
  readVinayaSettings,
  type SettingReport,
  type VinayaSettingsReport
} from '@harness/workflow/integration/config-command.js'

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

function unreadNotice({ defaultBranch }: VinayaSettingsReport): string[] {
  if (defaultBranch.read) return []
  return [
    `The default branch could not be read: ${plain(defaultBranch.reason ?? 'unknown error')}`,
    "A setting marked 'not trusted' shows this checkout's own value, not the one that counts.",
    ''
  ]
}

function listLines(report: VinayaSettingsReport, settings: readonly SettingReport[]): string[] {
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

function getLines(report: VinayaSettingsReport, setting: SettingReport): string[] {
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

export async function configListCommand(args: string[]): Promise<void> {
  if (args.some((word) => word !== '--changed' && word !== '--json')) refuse(LIST_USAGE)
  const report = await readVinayaSettings(process.cwd())
  const settings = args.includes('--changed') ? report.settings.filter((setting) => setting.changed) : report.settings
  if (args.includes('--json')) printJson({ defaultBranch: report.defaultBranch, settings })
  else print(listLines(report, settings))
}

export async function configGetCommand(args: string[]): Promise<void> {
  const names = args.filter((word) => word !== '--json')
  const [name] = names
  if (names.length !== 1 || name === undefined || name.startsWith('-')) refuse(GET_USAGE)
  const report = await readVinayaSettings(process.cwd())
  const setting = report.settings.find((candidate) => candidate.name === name)
  if (!setting) refuse(`vinaya config get: "${plain(name)}" is not a setting. See \`vinaya config list\`.`)
  if (args.includes('--json')) printJson({ defaultBranch: report.defaultBranch, setting })
  else print(getLines(report, setting))
}
