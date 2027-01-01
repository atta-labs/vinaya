/**
 * The two reads a gate makes of its task — the description and the comments — for the review gate, review posting and
 * the changed-path check. Each is answered from the run's forge snapshot when that holds it, with no request, and
 * otherwise through the tracker contract.
 *
 * Both throw on a read that did not complete, never answer it as empty. A task the tracker confirms absent throws an
 * error `isIssueNotFoundError` recognizes.
 */
import { execFileSync } from 'node:child_process'
import { snapshotComments, snapshotIssue } from '@harness/kernel/adapters/code-host/github/forge-snapshot'
import { taskAddressRunner } from '@harness/kernel/adapters/code-host/github/task-address'
import { resolveTracker, type ResolveTrackerOptions } from '@harness/kernel/adapters/tracker/resolve-tracker'
import type { TaskComment } from '@harness/kernel/adapters/tracker/tracker'
import { createGhRepository } from '../../tools/task-contract/forge/task-tracker'

/** The bound on each request these reads make of the tracker. */
const READ_TIMEOUT_MS = 60_000

const GITHUB_REMOTE =
  /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https?:\/\/(?:[^@/]+@)?github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

/**
 * The repository `gh` acts on as a checkout with a single remote says it, or `null` when only `gh` can. The default
 * `gh repo set-default` records on the remote wins over the remote's own address: `base` there means that address.
 */
function remoteRepository(): string | null {
  try {
    const remotes = git(['remote']).split('\n').filter(Boolean)
    if (remotes.length !== 1) return null
    const chosen = git(['config', '--default', '', '--get', `remote.${remotes[0]}.gh-resolved`])
    if (chosen !== '' && chosen !== 'base') return /^[^/]+\/[^/]+$/.test(chosen) ? chosen : null
    const found = GITHUB_REMOTE.exec(git(['remote', 'get-url', remotes[0] as string]))
    return found ? `${found[1]}/${found[2]}` : null
  } catch {
    return null
  }
}

const askGh = createGhRepository()

/**
 * The repository the task is read from: the one `gh` acts on. `GH_REPO` names it; a checkout with a single GitHub
 * remote says it without a request, by the default recorded on that remote or else its address; any other checkout
 * asks `gh`.
 */
async function taskRepository(): Promise<string> {
  const local = process.env.GH_REPO?.trim() ? null : remoteRepository()
  if (local !== null) return local
  const { owner, repo } = await askGh()
  return `${owner}/${repo}`
}

/** The snapshot was already asked, so the tracker is told of none and reads live. */
async function trackerFor(options: ResolveTrackerOptions) {
  return resolveTracker(await taskRepository(), { timeoutMs: READ_TIMEOUT_MS, env: {}, ...options })
}

function noSuchTask(issue: number, cause?: unknown): Error {
  return new Error(`Could not resolve to an issue or pull request with the number of ${issue}.`, { cause })
}

/** The task's description; the description of the pull request when the number is one. */
export async function readGateTaskBody(issue: number): Promise<string> {
  const saved = snapshotIssue(issue)
  if (saved !== null) return saved.body
  const address = taskAddressRunner(READ_TIMEOUT_MS)
  const task = await (await trackerFor({ runner: address.runner })).getTask(String(issue))
  if (task !== null) return task.body ?? ''
  const pullRequest = address.pullRequestBody()
  if (pullRequest !== null) return pullRequest
  throw noSuchTask(issue)
}

/**
 * The task's comments, oldest first, each author spelled as the code host's REST listing spells it: an app's login
 * ends in `[bot]`.
 */
export async function readGateTaskComments(issue: number): Promise<{ body: string; author: string | null }[]> {
  const saved = snapshotComments(issue)
  if (saved !== null) return saved.map((c) => ({ body: c.body, author: c.author?.login ?? null }))
  const tracker = await trackerFor({})
  let comments: TaskComment[]
  try {
    comments = await tracker.listComments(String(issue))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/no task \d+$/.test(message) || /issue was deleted/i.test(message)) throw noSuchTask(issue, err)
    throw err
  }
  return comments.map(({ body, author }) => ({ body, author }))
}
