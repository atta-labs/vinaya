/**
 * The question a command that needs Bun asks right after its arguments are read: is there a `bun` on the PATH? Asked
 * of the PATH and never of the running runtime, because the installed command line runs on Node.
 */

import {
  bunNeededSentence,
  type CommandThatNeedsBun
} from '@harness/workflow/loops/dev-review/run-control/bun-needed.js'
import { findBunOnPath } from '@harness/workflow/loops/dev-review/run-control/task-run-engine.js'

/** The path of the `bun` on the PATH, or null. A test replaces it. */
export type FindBun = () => string | null

/** True when the command must stop here: the one sentence is printed and the exit code set to 3. */
export function refusedWithoutBun(command: CommandThatNeedsBun, findBun: FindBun = () => findBunOnPath()): boolean {
  if (findBun() !== null) return false
  console.error(bunNeededSentence(command))
  process.exitCode = 3
  return true
}
