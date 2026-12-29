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

const GROUPS = new Set(['batch', 'council', 'task', 'vibe', 'new', 'pr'])

/** Removed commands, each with the line that names what replaced it. */
export const REMOVED_COMMANDS: Record<string, string> = {
  studio: 'vinaya studio was renamed. Use `vinaya brain`.',
  quickstart: 'vinaya quickstart was removed. Use `vinaya init`.'
}

/** Options of the commands that would otherwise ignore one they do not know; `true` takes a value. */
const OPTIONS: Record<string, Record<string, boolean>> = {
  version: { '--json': false },
  init: { '--dry-run': false, '--yes': false, '--agents': true },
  'init product': { '--dry-run': false, '--yes': false, '--path': true },
  upgrade: { '--dry-run': false, '--yes': false },
  eject: { '--dry-run': false, '--yes': false },
  doctor: { '--json': false },
  doctrine: { '--role': true, '--template': true, '--print': false, '--json': false }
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
    if (OWN_HELP.has(name)) return { kind: 'run' }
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
      const [flag] = word.split('=')
      if (!(flag! in options)) {
        return { kind: 'refuse', message: `vinaya ${name}: unknown option ${word}. See \`vinaya ${name} --help\`.` }
      }
      if (options[flag!] && !word.includes('=')) i++
    }
  }
  return chdir === undefined ? { kind: 'run' } : { kind: 'run', chdir }
}
