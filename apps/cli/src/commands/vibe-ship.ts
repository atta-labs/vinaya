import { type FindBun, refusedWithoutBun } from '../lib/require-bun.js'

const USAGE = [
  'Usage: vinaya vibe ship --agent <claude|codex> [--adds "<sentence>"]... [--source <path>]... [--approve <fingerprint>]',
  '   or: vinaya vibe ship --approve <fingerprint>'
].join('\n')

type VibeShipInput =
  | { agent: 'claude' | 'codex'; adds?: readonly string[]; approve?: string; sources?: readonly string[] }
  | { approve: string }

/**
 * Parses the arguments, a flag and its value at a time: `--agent` once, `--adds` once per sentence, `--source` once per
 * document the work was done from, `--approve` at most once. `null` for anything else, including `--adds` or
 * `--source` without `--agent`.
 */
export function parseVibeShipArgs(args: readonly string[]): VibeShipInput | null {
  let agent: 'claude' | 'codex' | undefined
  let approve: string | undefined
  const adds: string[] = []
  const sources: string[] = []
  if (args.length === 0 || args.length % 2 !== 0) return null
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    const value = args[i + 1] as string
    if (flag === '--agent' && agent === undefined && (value === 'claude' || value === 'codex')) agent = value
    else if (flag === '--approve' && approve === undefined && /^\S+$/.test(value)) approve = value
    else if (flag === '--adds' && value.trim() !== '' && !/[\r\n]/.test(value)) adds.push(value)
    else if (flag === '--source' && /^[^\r\n]+$/.test(value.trim())) sources.push(value.trim())
    else return null
  }
  if (agent === undefined) return adds.length + sources.length === 0 && approve !== undefined ? { approve } : null
  return {
    agent,
    ...(adds.length > 0 ? { adds } : {}),
    ...(approve !== undefined ? { approve } : {}),
    ...(sources.length > 0 ? { sources } : {})
  }
}

/**
 * Parse `--agent` (draft the branch's first Issue, or update its open pull request once the Issue is published, with
 * an outcome sentence per `--adds`) or `--approve` (continue the stop the branch recorded: the first ship's draft, or
 * an update's protected paths), then run the one vibe ship function.
 */
export async function vibeShipCommand(
  args: string[],
  runVibeShip: (
    input: VibeShipInput
  ) => Promise<{ kind: 'stopped' | 'opened' | 'updated' | 'refused'; message: string }>,
  findBun?: FindBun
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const input = parseVibeShipArgs(args)
  if (input === null) {
    console.error(USAGE)
    process.exitCode = 2
    return
  }

  if (refusedWithoutBun('vibe ship', findBun)) return
  const result = await runVibeShip(input)
  if (result.kind === 'refused') {
    console.error(result.message)
    process.exitCode = 3
  } else {
    process.stdout.write(`${result.message}\n`)
  }
}
