import { type AsyncForgeRunner, forgeResponseBody, timedGhRunner } from './forge-read'

/**
 * A task's number also answers for a pull request, and the tracker answers that there is no task there. This runner
 * serves the tracker's own requests and keeps the body of a pull request one of them returned, so a caller that reads
 * a pull request's body at a task's number sends no further request for it.
 */
export function taskAddressRunner(
  timeoutMs: number,
  live: AsyncForgeRunner = timedGhRunner(timeoutMs)
): { runner: AsyncForgeRunner; pullRequestBody: () => string | null } {
  let body: string | null = null
  return {
    runner: async (args, maxBuffer, signal) => {
      const out = await live(args, maxBuffer, signal)
      if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(args[1] ?? '')) {
        const row = JSON.parse(forgeResponseBody(out)) as { pull_request?: unknown; body?: string | null }
        if (row.pull_request) body = row.body ?? ''
      }
      return out
    },
    pullRequestBody: () => body
  }
}
