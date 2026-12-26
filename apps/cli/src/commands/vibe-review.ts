const USAGE = 'Usage: vinaya vibe review <pr> --agent <claude|codex> [--full]'

/** Parse the pull request, vendor and `--full`, then run the review pair. */
export async function vibeReviewCommand(
  args: string[],
  runVibeReview: (input: {
    pr: number
    agent: 'claude' | 'codex'
    full: boolean
  }) => Promise<{ kind: 'posted' | 'refused'; message: string }>
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  // `--full` may stand anywhere after the pull request, once; the rest is `<pr> --agent <vendor>` as before.
  const fullCount = args.filter((arg) => arg === '--full').length
  const rest = args.filter((arg) => arg !== '--full')
  const [number, flag, agent] = rest
  const pr = Number(number)
  if (
    fullCount > 1 ||
    args[0] === '--full' ||
    rest.length !== 3 ||
    number === undefined ||
    !/^[1-9]\d*$/.test(number) ||
    !Number.isSafeInteger(pr) ||
    flag !== '--agent' ||
    (agent !== 'claude' && agent !== 'codex')
  ) {
    console.error(USAGE)
    process.exitCode = 2
    return
  }

  const result = await runVibeReview({ pr, agent, full: fullCount === 1 })
  if (result.kind === 'refused') {
    console.error(result.message)
    process.exitCode = 3
  } else {
    process.stdout.write(`${result.message}\n`)
  }
}
