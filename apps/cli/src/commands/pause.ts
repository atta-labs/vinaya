import { parseArgs } from 'node:util'

const USAGE = [
  'Usage: vinaya pause [--reason <text>]',
  '   or: vinaya pause --lift',
  '',
  'The pause and the lift are for every project on this computer, not only this one.'
].join('\n')

type PauseInput = { lift: boolean; reason?: string | undefined }

/** `--reason` or `--lift`, never both, and nothing else; `null` for anything else. */
export function parsePauseArgs(args: readonly string[]): PauseInput | null {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: { reason: { type: 'string' }, lift: { type: 'boolean' } }
    })
    if (values.lift === true && values.reason !== undefined) return null
    return { lift: values.lift === true, ...(values.reason === undefined ? {} : { reason: values.reason }) }
  } catch {
    return null
  }
}

export async function pauseCommand(
  args: string[],
  runPause: (input: PauseInput) => Promise<{ ok: boolean; message: string }>
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(USAGE)
    return
  }
  const input = parsePauseArgs(args)
  if (input === null) {
    console.error(`vinaya pause: unrecognized arguments.\n${USAGE}`)
    process.exitCode = 2
    return
  }
  try {
    const result = await runPause(input)
    if (result.ok) {
      console.log(result.message)
      return
    }
    console.error(`vinaya pause: ${result.message}`)
  } catch (error) {
    console.error(`vinaya pause: ${error instanceof Error ? error.message : String(error)}`)
  }
  process.exitCode = 1
}
