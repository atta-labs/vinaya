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

/**
 * The oldest Bun the commands of the list accept: the first with the `node:sqlite` module, which the Planner's tool
 * server and the runner's checkpoints need on `bun`.
 */
export const MINIMUM_BUN_VERSION = '1.4.0'

/**
 * Whether a version, as `bun --version` prints it, is below the minimum. The numbers are compared, and a suffix such as
 * `-canary.1` is not read. A form that is not three numbers is a version that cannot be read, so it is not too old.
 */
export function isBunTooOld(version: string): boolean {
  const found = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim())
  if (found === null) return false
  const minimum = MINIMUM_BUN_VERSION.split('.').map(Number)
  for (const [index, least] of minimum.entries()) {
    const part = Number(found[index + 1])
    if (part !== least) return part < least
  }
  return false
}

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

const UPDATE_BUN = `update it with \`bun upgrade\`, or ${INSTALL_BUN}`

/** The one sentence a command refuses with when the `bun` it found is older than the minimum. */
export function bunTooOldSentence(command: CommandThatNeedsBun, path: string, version: string): string {
  return `\`vinaya ${command}\` needs Bun ${MINIMUM_BUN_VERSION} or later, and \`${path}\` reports version ${version}, so nothing was started: ${UPDATE_BUN}`
}

const commandList = () => COMMANDS_THAT_NEED_BUN.map((command) => `\`vinaya ${command}\``).join(', ')

/** What `doctor` and `init` say when Bun is missing: the commands that need it, and where to get it. */
export function bunMissingNotice(): string {
  return `Bun is not on the PATH, and these commands need it: ${commandList()}. To run them, ${INSTALL_BUN}`
}

/** What `doctor` and `init` say of a Bun older than the minimum: the commands that will refuse, and how to update. */
export function bunTooOldNotice(version: string): string {
  return `Bun on the PATH reports version ${version}, older than the minimum ${MINIMUM_BUN_VERSION}, and these commands will refuse to run: ${commandList()}. To run them, ${UPDATE_BUN}`
}
