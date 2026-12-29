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
}

/** True when the command must stop here: the one sentence is printed and the exit code set to 3. */
export function refusedWithoutBun(command: string, bun: BunCheck): boolean {
  if (bun.find() !== null) return false
  console.error(bun.needed(command))
  process.exitCode = 3
  return true
}
