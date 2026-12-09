const USAGE = 'Usage: vinaya vibe review <pr> --agent <claude|codex>'

/** Parse the pull request and vendor, then run the review pair. */
export async function vibeReviewCommand(
  args: string[],
  runVibeReview: (input: {
    pr: number
    agent: 'claude' | 'codex'
  }) => Promise<{ kind: 'posted' | 'refused'; message: string }>
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const [number, flag, agent] = args
  const pr = Number(number)
  if (
    args.length !== 3 ||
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

  const result = await runVibeReview({ pr, agent })
  if (result.kind === 'refused') {
    console.error(result.message)
    process.exitCode = 3
  } else {
    process.stdout.write(`${result.message}\n`)
  }
}
