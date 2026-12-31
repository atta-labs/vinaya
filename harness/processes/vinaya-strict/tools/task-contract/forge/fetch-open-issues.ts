import {
  carriesNoResponseCode,
  isGitHubConnectionFailure
} from '@harness/workflow/loops/dev-review/driver/round-assess'
import { type Tracker, TrackerError } from '@harness/kernel/adapters/tracker/tracker'
import type { ForgeIssue } from '../tranche-types'
import { trancheLabel } from './labels'
import { repositoryTrackerWithToken } from './task-tracker'

/**
 * The outcome of one read of a tranche's open Issues: the Issues by slug when
 * the forge answered, or a failed read with its reason. The reason is the
 * error's message only, never the request's headers, and is `null` when that
 * message holds the token's text. `noResponse` is present only on a request
 * that got no answer because the connection failed.
 */
export type OpenIssuesRead =
  | { ok: true; issues: Map<string, ForgeIssue[]> }
  | { ok: false; reason: string | null; noResponse?: true }

/** The error's message as a reason, or `null` when the message holds the token. */
function failureReason(err: unknown, token: string): string | null {
  const message = err instanceof Error ? err.message : String(err)
  if (token.length > 0 && message.includes(token)) return null
  return message
}

/**
 * Read open Issues (number, body and labels) by tranche slug.
 *
 * Fail-open: a request that throws, or a repository the token cannot see,
 * returns an empty map. A caller that needs the reason for a failed read passes `onFailedRead`, called once with the failure's
 * reason before the empty map is returned; the result itself is the same
 * either way.
 *
 * Carries `body`/`labels` alongside `number`: the orphan-task check only
 * needs the number, the rationale-completeness check needs the body to run
 * `checkIssueRationale` against.
 */
export async function fetchOpenIssuesByLabel(
  slugs: string[],
  owner: string,
  repo: string,
  token: string,
  onFailedRead?: (reason: string | null) => void,
  tracker?: Tracker
): Promise<Map<string, ForgeIssue[]>> {
  const read = await readOpenIssuesByLabel(slugs, owner, repo, token, tracker)
  if (read.ok) return read.issues
  onFailedRead?.(read.reason)
  return new Map<string, ForgeIssue[]>()
}

/**
 * The same tracker read as `fetchOpenIssuesByLabel`, reporting a failed read
 * instead of folding it into an empty map: a request that throws, or a
 * repository the token cannot see, is `{ ok: false, reason }`; a read that
 * found no Issue is `{ ok: true }` with an empty list for that slug. Never
 * throws and never retries.
 */
export async function readOpenIssuesByLabel(
  slugs: string[],
  owner: string,
  repo: string,
  token: string,
  tracker?: Tracker
): Promise<OpenIssuesRead> {
  const result = new Map<string, ForgeIssue[]>()
  if (slugs.length === 0) return { ok: true, issues: result }

  if (tracker === undefined && token.length === 0) return { ok: false, reason: 'Bad credentials' }

  try {
    const source = tracker ?? repositoryTrackerWithToken(`${owner}/${repo}`, token)
    for (const slug of new Set(slugs)) {
      const tasks = await source.listTasks({ state: 'open', labels: [trancheLabel(slug)] })
      result.set(
        slug,
        tasks.map((task) => ({ number: Number(task.ref), body: task.body ?? '', labels: task.labels }))
      )
    }
    return { ok: true, issues: result }
  } catch (err) {
    const cause = err instanceof TrackerError ? err.cause : err
    const noResponse = carriesNoResponseCode(cause) || isGitHubConnectionFailure(cause)
    return { ok: false, reason: failureReason(err, token), ...(noResponse ? { noResponse: true as const } : {}) }
  }
}
