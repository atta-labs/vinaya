/**
 * `vinaya task continue [--list]` — argv parsing only. What was cut off, and how it is started again, is
 * `run-control/task-continue.ts`'s.
 */

import { parseArgs } from 'node:util'
import { type FindBun, refusedWithoutBun } from '../lib/require-bun.js'

const USAGE = 'Usage: vinaya task continue [--list]'

export async function taskContinueCommand(
  args: string[],
  run: (input: { list: boolean }) => Promise<{ exitCode: number }>,
  findBun?: FindBun
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  let list: boolean
  try {
    list = parseArgs({ args, options: { list: { type: 'boolean' } } }).values.list === true
  } catch (error) {
    console.error(`vinaya task continue: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    process.exitCode = 2
    return
  }
  // `--list` starts nothing again, so it needs no Bun.
  if (!list && refusedWithoutBun('task continue', findBun)) return
  try {
    process.exitCode = (await run({ list })).exitCode
  } catch (error) {
    console.error(`vinaya task continue: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
