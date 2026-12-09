import { runVibeReview } from '@harness/workflow/loops/dev-review/run-control/vibe-review.js'

const USAGE = 'Usage: vinaya vibe review <pr> --agent <claude|codex>'

/** Parse the pull request and reviewer vendor, then run the review pair. */
export async function vibeReviewCommand(args: string[]): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(USAGE)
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
    console.log(result.message)
  }
}
