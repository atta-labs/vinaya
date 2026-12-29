import { COMMANDS } from '@harness/workflow/integration/commands.js'

const NAME_COLUMN_WIDTH = 28
const PLANNED_MARKER = '[planned — not yet implemented] '

function row(indent: string, name: string, description: string): string {
  const padded = name.length >= NAME_COLUMN_WIDTH ? `${name} ` : name.padEnd(NAME_COLUMN_WIDTH)
  return `${indent}${padded}${description}`
}

/** Whether the catalog lists a command of exactly this name. */
export function isCommandName(name: string): boolean {
  return COMMANDS.some((command) => command.name === name)
}

/** One command's usage from the catalog, or `null` for a name it does not list. */
export function commandHelp(name: string): string | null {
  const command = COMMANDS.find((candidate) => candidate.name === name)
  if (!command) return null
  const lines = [`vinaya ${command.name} — ${command.description}`, '', 'USAGE', `  vinaya ${command.name} [options]`]
  if (command.flags?.length) {
    lines.push('', 'OPTIONS')
    for (const flag of command.flags) lines.push(row('  ', flag.flag, flag.description))
  }
  // The arguments a command takes are told only in these paragraphs.
  for (const paragraph of command.details ?? []) lines.push('', paragraph)
  return `${lines.join('\n')}\n`
}

export function printGroupHelp(group: string): void {
  const lines = [
    `vinaya ${group} — subcommands`,
    '',
    'USAGE',
    `  vinaya ${group} <subcommand> [options]`,
    '',
    'SUBCOMMANDS'
  ]
  for (const command of COMMANDS) {
    if (!command.name.startsWith(`${group} `)) continue
    const marker = command.status === 'planned' ? PLANNED_MARKER : ''
    lines.push(row('  ', command.name, `${marker}${command.description}`))
  }
  process.stdout.write(`${lines.join('\n')}\n`)
}

export function printHelp(): void {
  const lines = ['vinaya — Vinaya CLI', '', 'USAGE', '  vinaya <command> [options]', '', 'COMMANDS']

  for (const command of COMMANDS) {
    if (command.hidden) continue
    const marker = command.status === 'planned' ? PLANNED_MARKER : ''
    lines.push(row('  ', command.name, `${marker}${command.description}`))
    for (const flag of command.flags ?? []) {
      lines.push(row('    ', flag.flag, `${marker}${flag.description}`))
    }
  }

  lines.push('', "Run 'vinaya version' to check what's installed.")
  process.stdout.write(`${lines.join('\n')}\n`)
}
