/**
 * Which commands need Bun on the PATH, and what each says without it: the one list and the one wording that the
 * command line's refusals, the Engine's own refusal, `doctor` and `init` read. It imports nothing, so any of them
 * can.
 */

/**
 * The Bun version Vinaya is tested with. A constant, because the published package does not carry the repository's
 * root manifest; a test compares it with that manifest's `packageManager`.
 */
export const TESTED_BUN_VERSION = '1.4.4'

export const COMMANDS_THAT_NEED_BUN = [
  'build',
  'batch run',
  'task run',
  'task continue',
  'task switch',
  'vibe ship',
  'vibe check'
] as const

export type CommandThatNeedsBun = (typeof COMMANDS_THAT_NEED_BUN)[number]

const INSTALL_BUN = `install Bun (Vinaya is tested with version ${TESTED_BUN_VERSION}) from https://bun.sh and put it on the PATH.`

/** The one sentence a command refuses with. */
export function bunNeededSentence(command: CommandThatNeedsBun): string {
  return `\`vinaya ${command}\` needs Bun, and Bun is not on the PATH, so nothing was started: ${INSTALL_BUN}`
}

/** What `doctor` and `init` say when Bun is missing: the commands that need it, and where to get it. */
export function bunMissingNotice(): string {
  const commands = COMMANDS_THAT_NEED_BUN.map((command) => `\`vinaya ${command}\``).join(', ')
  return `Bun is not on the PATH, and these commands need it: ${commands}. To run them, ${INSTALL_BUN}`
}
