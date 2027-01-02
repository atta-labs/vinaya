/**
 * What the command line decides about a command's words before any command module loads: `--help` on any command,
 * an option a command does not know, and the removed commands that name their successor.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { commandHelp, isCommandName } from './output.js'

/** Commands that print their own usage for `--help`; every other one is answered from the command catalog. */
const OWN_HELP = new Set([
  'build',
  'pause',
  'brain',
  'vibe check',
  'vibe ship',
  'vibe review',
  'batch run',
  'batch status',
  'task continue'
])

const GROUPS = new Set(['batch', 'config', 'council', 'task', 'vibe', 'new', 'pr'])

/** Removed commands, each with the line that names what replaced it. */
export const REMOVED_COMMANDS: Record<string, string> = {
  studio: 'vinaya studio was renamed. Use `vinaya brain`.',
  quickstart: 'vinaya quickstart was removed. Use `vinaya init`.'
}

/**
 * How a command's own parser reads an option: a bare word (`flag`), the word after it (`next`), or `name=value`
 * in one word (`equals`). Only that shape passes: any other spelling would be silently ignored by the command.
 */
type OptionShape = 'flag' | 'next' | 'equals'

/** Options of the commands that would otherwise ignore one they do not know. */
export const OPTIONS: Record<string, Record<string, OptionShape>> = {
  version: { '--json': 'flag' },
  init: { '--dry-run': 'flag', '--yes': 'flag', '--diff': 'flag', '--agents': 'equals' },
  'init product': { '--dry-run': 'flag', '--yes': 'flag', '--path': 'next' },
  upgrade: { '--dry-run': 'flag', '--yes': 'flag', '--diff': 'flag', '--regenerate-managed': 'next' },
  eject: { '--dry-run': 'flag', '--yes': 'flag' },
  'config list': { '--changed': 'flag', '--json': 'flag' },
  'config get': { '--json': 'flag' },
  'config set': { '--own': 'flag', '--yes': 'flag', '--json': 'flag' },
  'config unset': { '--own': 'flag', '--yes': 'flag', '--json': 'flag' },
  doctor: { '--json': 'flag' },
  doctrine: { '--role': 'next', '--template': 'next', '--print': 'flag', '--json': 'flag' }
}

export type CommandName = { name: string; rest: string[] }

/** The catalog name the words start with (`batch run`, `doctor`), and the words after it. */
export function commandName(command: string, args: readonly string[]): CommandName {
  const two = `${command} ${args[0] ?? ''}`
  if (isCommandName(two)) return { name: two, rest: args.slice(1) }
  return { name: command, rest: [...args] }
}

export type Preflight =
  | { kind: 'run'; chdir?: string }
  | { kind: 'help'; text: string }
  | { kind: 'group-help'; group: string }
  | { kind: 'refuse'; message: string }

/** The folder holding `.git`, `cwd` or one above it; `null` outside a repository. */
function checkoutRoot(cwd: string): string | null {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return null
  }
}

export function preflight(command: string, args: readonly string[], cwd: string = process.cwd()): Preflight {
  const removed = REMOVED_COMMANDS[command]
  if (removed !== undefined) return { kind: 'refuse', message: removed }

  const { name, rest } = commandName(command, args)
  const asksHelp = rest.includes('--help') || rest.includes('-h')
  if (asksHelp) {
    // A command with its own usage prints it only when help is the one word after it, and its parser refuses the
    // rest. `brain` also reads help after its own subcommands.
    if (OWN_HELP.has(name) && (rest.length === 1 || name === 'brain')) return { kind: 'run' }
    if (GROUPS.has(name)) return { kind: 'group-help', group: name }
    const text = commandHelp(name)
    return text === null ? { kind: 'run' } : { kind: 'help', text }
  }

  // The scaffolds write their files under the current folder, so they run from the repository's root and nowhere else.
  let chdir: string | undefined
  if (command === 'new' && name !== 'new') {
    const root = checkoutRoot(cwd)
    if (root === null) {
      return { kind: 'refuse', message: `Error: not a git repository. Run \`vinaya ${name}\` from inside your repo.` }
    }
    chdir = root
  }

  const options = OPTIONS[name]
  if (options) {
    for (let i = 0; i < rest.length; i++) {
      const word = rest[i] as string
      if (!word.startsWith('-')) continue
      const equals = word.indexOf('=')
      const shape = options[equals === -1 ? word : word.slice(0, equals)]
      if (shape === undefined || (shape === 'equals') !== (equals !== -1)) {
        return { kind: 'refuse', message: `vinaya ${name}: unknown option ${word}. See \`vinaya ${name} --help\`.` }
      }
      if (shape === 'next') i++
    }
  }
  return chdir === undefined ? { kind: 'run' } : { kind: 'run', chdir }
}
