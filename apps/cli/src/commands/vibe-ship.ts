const USAGE = 'Usage: vinaya vibe ship --agent <claude|codex>\n   or: vinaya vibe ship --approve <fingerprint>'

type VibeShipInput = { agent: 'claude' | 'codex' } | { approve: string }

/**
 * Parse `--agent` (draft and review the branch's Issue) or `--approve`
 * (approve that draft's fingerprint, publish the Issue and open the pull
 * request), then run the one vibe ship function.
 */
export async function vibeShipCommand(
  args: string[],
  runVibeShip: (input: VibeShipInput) => Promise<{ kind: 'stopped' | 'opened' | 'refused'; message: string }>
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const [flag, value] = args
  let input: VibeShipInput | null = null
  if (args.length === 2 && flag === '--agent' && (value === 'claude' || value === 'codex')) input = { agent: value }
  if (args.length === 2 && flag === '--approve' && value !== undefined && /^\S+$/.test(value))
    input = { approve: value }
  if (input === null) {
    console.error(USAGE)
    process.exitCode = 2
    return
  }

  const result = await runVibeShip(input)
  if (result.kind === 'refused') {
    console.error(result.message)
    process.exitCode = 3
  } else {
    process.stdout.write(`${result.message}\n`)
  }
}
