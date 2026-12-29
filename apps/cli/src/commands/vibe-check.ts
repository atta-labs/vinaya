import { type FindBun, refusedWithoutBun } from '../lib/require-bun.js'

const USAGE = 'Usage: vinaya vibe check [--committed]'

/**
 * Parse `--committed` (judge the last commit alone), then run the lint, the
 * registered checks and the type check on a private copy of the branch and
 * print every finding. Exit 1 when a step failed, 2 on a usage error and 3
 * when the check could not run.
 */
export async function vibeCheckCommand(
  args: string[],
  runVibeCheck: (input: { cwd: string; committed: boolean }) => Promise<{ ok: boolean; text: string }>,
  findBun?: FindBun
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== '--committed')) {
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (refusedWithoutBun('vibe check', findBun)) return
  let result: { ok: boolean; text: string }
  try {
    result = await runVibeCheck({ cwd: process.cwd(), committed: args[0] === '--committed' })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 3
    return
  }
  process.stdout.write(`${result.text}\n`)
  if (!result.ok) process.exitCode = 1
}
