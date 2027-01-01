/**
 * The read of one task through the tracker, shared by the start checks.
 *
 * A read has three outcomes, never two: the task was read, the tracker says it
 * does not exist (a missing task), or the read itself failed. A failed read
 * says nothing about whether the task exists, so a caller must not report it as
 * missing; it carries `gh`'s own standard error instead.
 *   - a task the tracker answers `null` for is missing, and is never retried;
 *   - a failure the driver's own classifier (`isGitHubConnectionFailure`)
 *     accepts is a connection failure, tried again after each of
 *     `RETRY_WAITS_MS`;
 *   - anything else is a failed read at once, with no wait.
 *
 * Only a successful read is remembered; a failed or missing one is asked of
 * the tracker again by the next read in the same process.
 *
 * A pull request number is not a task, but the start checks have always
 * answered for one. The answer is taken from the response the tracker itself
 * received, so it costs no second request.
 *
 * This module changes no working directory and runs nothing on import, so a
 * script that must not import another script can still call it.
 */

import {
  type AsyncForgeRunner,
  forgeResponseBody,
  timedGhRunner
} from '@harness/kernel/adapters/code-host/github/forge-read'
import { GitHubTrackerBudgetsSpentError } from '@harness/kernel/adapters/tracker/github-issues/github-tracker'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import { TrackerError } from '@harness/kernel/adapters/tracker/tracker'
import { isGitHubConnectionFailure } from '../loops/dev-review/driver/round-assess'

/** The waits before the first, second and third retry of a connection failure. */
export const RETRY_WAITS_MS: readonly number[] = [10_000, 30_000, 60_000]

/** The bound on one request, so a read that never answers ends as a failed read. */
const REQUEST_TIMEOUT_MS = 120_000

/** A task as the start checks read it: the state in upper case and the group as a numbered milestone. */
export type TaskIssue = {
  number: number
  state: 'OPEN' | 'CLOSED'
  body: string
  labels: Array<{ name: string }>
  milestone: { number: number; title: string } | null
}

export type TaskIssueRead =
  | { outcome: 'read'; issue: TaskIssue }
  | { outcome: 'missing' }
  /** `error` is `gh`'s standard error, verbatim and untrimmed. */
  | { outcome: 'failed'; error: string }

export type TaskIssueReadDeps = {
  /** Runs `gh` for the tracker; defaults to the real `gh`. */
  run?: AsyncForgeRunner
  /** Waits for the given milliseconds. */
  sleep?: (ms: number) => Promise<void>
  /** Successful reads, by repository and number. Defaults to one map per process. */
  cache?: Map<string, TaskIssue>
  /** The environment the tracker's saved-copy rule reads. Defaults to an empty one: every read is live. */
  env?: NodeJS.ProcessEnv
}

const processCache = new Map<string, TaskIssue>()

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

type PullRequestRow = {
  number: number
  state?: string
  body?: string | null
  labels?: Array<{ name?: string }> | null
  milestone?: { number?: number; title?: string } | null
  pull_request?: unknown
}

/** The repository `gh` itself was told to act on by `GH_REPO`, which may carry a host first; `null` when unset. */
export function ghNamedRepository(env: NodeJS.ProcessEnv = process.env): { owner: string; repo: string } | null {
  const [owner, repo] = (env.GH_REPO?.trim() ?? '').split('/').slice(-2)
  return owner && repo ? { owner, repo } : null
}

const stateOf = (state: string | undefined): TaskIssue['state'] => (state === 'open' ? 'OPEN' : 'CLOSED')

/**
 * One attempt, uncached: the task, or `null` when there is neither a task nor a
 * pull request of that number. A read that could not complete throws.
 */
export async function readTaskOnce(
  number: number,
  repository: string,
  deps: Pick<TaskIssueReadDeps, 'run' | 'env'> = {}
): Promise<TaskIssue | null> {
  const send = timedGhRunner(REQUEST_TIMEOUT_MS, deps.run)
  let pullRequest: PullRequestRow | null = null
  const tracker = resolveTracker(repository, {
    env: deps.env ?? {},
    timeoutMs: REQUEST_TIMEOUT_MS,
    runner: async (args, maxBuffer) => {
      const out = await send(args, maxBuffer)
      if (args[1] === `repos/${repository}/issues/${number}`) {
        const row = JSON.parse(forgeResponseBody(out)) as PullRequestRow | null
        if (row?.pull_request) pullRequest = row
      }
      return out
    }
  })
  const task = await tracker.getTask(String(number))
  if (task !== null) {
    return {
      number,
      state: stateOf(task.state),
      body: task.body ?? '',
      labels: task.labels.map((name) => ({ name })),
      milestone: task.group === null ? null : { number: Number(task.groupRef), title: task.group }
    }
  }
  // Assigned inside the runner above, which the type checker does not follow.
  const row = pullRequest as PullRequestRow | null
  if (row === null) return null
  const { milestone } = row
  return {
    number,
    state: stateOf(row.state),
    body: row.body ?? '',
    labels: (row.labels ?? []).flatMap((label) => (label.name ? [{ name: label.name }] : [])),
    milestone: milestone?.number === undefined ? null : { number: milestone.number, title: milestone.title ?? '' }
  }
}

/** The error behind a tracker failure, and the text of it: `gh`'s standard error when there is one. */
function failureOf(err: unknown): { cause: unknown; text: string } {
  const cause = err instanceof TrackerError ? (err.cause ?? err) : err
  // Two refused budgets read as one sentence naming both; neither alone says it.
  if (cause instanceof GitHubTrackerBudgetsSpentError) return { cause, text: cause.message }
  const stderr = (cause as { stderr?: unknown } | null)?.stderr
  const printed = stderr === undefined || stderr === null ? '' : String(stderr)
  const message = cause instanceof Error ? cause.message : String(cause)
  if (cause instanceof SyntaxError) return { cause, text: `gh printed output that is not JSON: ${message}` }
  return { cause, text: printed !== '' ? printed : message }
}

/**
 * Reads one task of `repository` (`owner/name`). `retry: false` makes one
 * attempt only, for a caller whose answer is not worth a wait.
 */
export async function readTaskIssue(
  number: number,
  repository: string,
  deps: TaskIssueReadDeps & { retry?: boolean } = {}
): Promise<TaskIssueRead> {
  const sleep = deps.sleep ?? wait
  const cache = deps.cache ?? processCache
  const key = `${repository}#${number}`
  const cached = cache.get(key)
  if (cached) return { outcome: 'read', issue: cached }

  const waits = deps.retry === false ? [] : RETRY_WAITS_MS
  for (let attempt = 0; ; attempt += 1) {
    try {
      const issue = await readTaskOnce(number, repository, deps)
      if (issue === null) return { outcome: 'missing' }
      cache.set(key, issue)
      return { outcome: 'read', issue }
    } catch (err) {
      const { text } = failureOf(err)
      const pause = waits[attempt]
      if (pause === undefined || !isGitHubConnectionFailure(new Error(text))) return { outcome: 'failed', error: text }
      await sleep(pause)
    }
  }
}
