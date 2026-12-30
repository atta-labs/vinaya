/**
 * The question a command that needs Bun asks right after its arguments are read: is there a `bun` on the PATH? The
 * answer is handed in by the program's entry, as the run functions are, so no command reads it for itself and a test
 * can replace it.
 */

export type BunCheck = {
  /** The path of the `bun` on the PATH, or null. */
  find(): string | null
  /** The one sentence a command refuses with. */
  needed(command: string): string
  /** What `doctor` and `init` say when there is none. */
  missingNotice(): string
  /** The one sentence a command refuses with when that `bun` is older than the minimum, or null. */
  oldRefusal?(command: string, path: string): string | null
  /** The version the `bun` at this path reports now, or null when it cannot be read. */
  version?(path: string): string | null
  /** What `doctor` and `init` say of a version older than the minimum, or null when it is accepted. */
  oldNotice?(version: string): string | null
}

/**
 * True when the command must stop here, without a `bun` or with one older than the minimum: the one sentence is
 * printed and the exit code set to 3.
 */
export function refusedWithoutBun(command: string, bun: BunCheck): boolean {
  const path = bun.find()
  const sentence = path === null ? bun.needed(command) : (bun.oldRefusal?.(command, path) ?? null)
  if (sentence === null) return false
  console.error(sentence)
  process.exitCode = 3
  return true
}
