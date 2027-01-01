import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { execErrorText, isGithubRateLimitError } from '@harness/kernel/adapters/code-host/github/github-rate-limit'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { GitHubTrackerBudgetsSpentError } from '@harness/kernel/adapters/tracker/github-issues/github-tracker'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import { type AsyncEffectReconciler, markedCommentBody, sha256Hex } from '@harness/kernel/effects/identity'
import type { TaskRef, Tracker } from '@harness/kernel/adapters/tracker/tracker'
import { isPrincipal } from '../waiver-label'

/** Share the first construction for each repository and retry rejected attempts. */
export function createRepositoryTracker(resolve = resolveRepo, make = resolveTracker) {
  const trackers = new Map<string, Promise<Tracker>>()
  return async (repository?: string): Promise<Tracker> => {
    if (repository === undefined) {
      const repo = await resolve()
      if (repo === null) throw new Error('could not resolve this repository (`owner/name`) to reach its tracker.')
      repository = `${repo.owner}/${repo.repo}`
    }
    const cached = trackers.get(repository)
    if (cached !== undefined) return cached
    const attempt = Promise.resolve(repository).then((name) => make(name))
    trackers.set(repository, attempt)
    try {
      return await attempt
    } catch (error) {
      trackers.delete(repository)
      throw error
    }
  }
}

export const repositoryTracker = createRepositoryTracker()

/** Reaches the tracker of one repository; without a name, this one. */
export type TrackerSource = (repository?: string) => Promise<Tracker>

/**
 * The repository `gh` itself acts on: `GH_REPO`, else what `gh` picks from this
 * checkout's remotes. Throws `gh`'s own failure, so a read that got no answer
 * is recognised as one. An answer is kept for each directory.
 */
export function createGhRepository(run: (args: string[]) => Promise<string> = runGh) {
  const known = new Map<string, { owner: string; repo: string }>()
  return async (): Promise<{ owner: string; repo: string }> => {
    const named = process.env.GH_REPO?.trim()
    const directory = process.cwd()
    const cached = named ? undefined : known.get(directory)
    if (cached !== undefined) return cached
    const text = named || (await askRepository(run)).trim()
    // `GH_REPO` may carry a host before the owner.
    const [owner, repo] = text.split('/').slice(-2)
    if (!owner || !repo) throw new Error(`\`${text}\` names no repository (\`owner/name\`).`)
    if (!named) known.set(directory, { owner, repo })
    return { owner, repo }
  }
}

/**
 * `gh repo view` spends the GraphQL budget. When that refuses on a rate limit,
 * REST names the same repository: `gh` fills `{owner}/{repo}` from the checkout
 * without asking GitHub. Both refusing is the tracker's own spent-budgets error.
 */
async function askRepository(run: (args: string[]) => Promise<string>): Promise<string> {
  try {
    return await run(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'])
  } catch (graphql) {
    if (!isGithubRateLimitError(execErrorText(graphql))) throw graphql
    try {
      return await run(['api', 'repos/{owner}/{repo}', '--jq', '.full_name'])
    } catch (rest) {
      if (!isGithubRateLimitError(execErrorText(rest))) throw rest
      throw new GitHubTrackerBudgetsSpentError(rest, graphql)
    }
  }
}

async function runGh(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('gh', args, { encoding: 'utf8' })
  return stdout
}

/**
 * The tracker of the repository `gh` acts on, for a read or write that sits
 * beside a `gh` command: the Issue the gate judges is then the one the command
 * writes. A repository lookup that fails prints nothing of its own.
 */
export const quietRepositoryTracker: TrackerSource = createRepositoryTracker(createGhRepository())

/** The bound on one request a start makes of the tracker. */
const START_READ_TIMEOUT_MS = 60_000

/**
 * The tracker a start asks about its task: that of the repository `gh` acts on. Every call is bounded, the
 * repository lookup too, and waits without blocking, so the process answers its signals.
 */
export const startTrackerSource: TrackerSource = createRepositoryTracker(
  createGhRepository(async (args) => {
    const { stdout } = await execFileAsync('gh', args, {
      encoding: 'utf8',
      timeout: START_READ_TIMEOUT_MS,
      killSignal: 'SIGKILL'
    })
    return stdout
  }),
  (name) => resolveTracker(name, { timeoutMs: START_READ_TIMEOUT_MS })
)

/** The bound on one read a status makes of the tracker, all its pages together. */
export const STATUS_READ_TIMEOUT_MS = 20_000

/** The running status read's own abort signal, so a request it started is stopped when the read's time is up. */
const statusRead = new AsyncLocalStorage<AbortSignal>()

/** Runs one `gh` request of a status read, stopped by its own deadline or by that of the whole read. */
async function statusGh(args: string[], maxBuffer?: number, signal?: AbortSignal): Promise<string> {
  const signals = [signal, statusRead.getStore()].filter((s): s is AbortSignal => s !== undefined)
  const request = execFileAsync('gh', args, {
    encoding: 'utf8',
    killSignal: 'SIGKILL',
    timeout: STATUS_READ_TIMEOUT_MS,
    ...(maxBuffer === undefined ? {} : { maxBuffer }),
    ...(signals.length === 0 ? {} : { signal: AbortSignal.any(signals) })
  })
  request.child.stdin?.end()
  return (await request).stdout
}

/**
 * The tracker a status reads: that of the repository `gh` acts on, each request bounded by the status read limit.
 * `gh` replaces the requests, so a test runs the real tracker over scripted answers.
 */
export function createStatusTrackerSource(
  gh: (args: string[], maxBuffer?: number, signal?: AbortSignal) => Promise<string> = statusGh
): TrackerSource {
  return createRepositoryTracker(
    createGhRepository((args) => gh(args)),
    (name) => resolveTracker(name, { timeoutMs: STATUS_READ_TIMEOUT_MS, runner: gh })
  )
}

export const statusTrackerSource: TrackerSource = createStatusTrackerSource()

/**
 * One read of the tracker, the repository lookup and every page included, under one time limit. A read that is not
 * complete in time rejects, and the request it is waiting on is stopped. `stop` ends the read the same way before
 * its time is up, for a read whose answer can no longer be used.
 */
export async function readWithinStatusLimit<T>(
  source: TrackerSource,
  read: (tracker: Tracker) => Promise<T>,
  stop?: AbortSignal
): Promise<T> {
  stop?.throwIfAborted()
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`the tracker did not answer within ${STATUS_READ_TIMEOUT_MS / 1000} seconds`))
      abort.abort()
    }, STATUS_READ_TIMEOUT_MS)
  })
  let onStop: (() => void) | undefined
  const stopped = new Promise<never>((_resolve, reject) => {
    onStop = () => {
      reject(stop?.reason)
      abort.abort()
    }
    stop?.addEventListener('abort', onStop, { once: true })
  })
  try {
    return await Promise.race([statusRead.run(abort.signal, async () => read(await source())), deadline, stopped])
  } finally {
    clearTimeout(timer)
    if (onStop) stop?.removeEventListener('abort', onStop)
  }
}

const ISSUE_REF = /^#?(\d+)$/
const ISSUE_URL_REF = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)(?:[/?#].*)?$/i

/**
 * The tracker's task for an Issue as a command names it — a number, `#<n>` or
 * the Issue's address — and the repository an address names. Throws for any
 * other spelling, which no read can answer.
 */
export function taskAddressOf(issueRef: string): { ref: TaskRef; repository?: string } {
  const text = issueRef.trim()
  const bare = ISSUE_REF.exec(text)?.[1]
  if (bare !== undefined) return { ref: bare }
  const [, repository, ref] = ISSUE_URL_REF.exec(text) ?? []
  if (repository !== undefined && ref !== undefined) return { ref, repository }
  throw new Error(`\`${issueRef}\` names no Issue: give its number or its address.`)
}

/** The error a tracker failure was made from, at the end of its `cause` chain. */
export function rootCause(err: unknown): unknown {
  let current = err
  while (current instanceof Error && current.cause !== undefined) current = current.cause
  return current
}

const execFileAsync = promisify(execFile)

/** Keep caller-supplied credentials local to this reader's GitHub requests. */
export function repositoryTrackerWithToken(repository: string, token: string): Tracker {
  return resolveTracker(repository, {
    runner: async (args, maxBuffer, signal) => {
      const { stdout } = await execFileAsync('gh', args, {
        encoding: 'utf8',
        // The token is a github.com one: a `GH_HOST` set for other work must not receive it.
        env: { ...process.env, GH_HOST: 'github.com', GH_TOKEN: token },
        killSignal: 'SIGKILL',
        maxBuffer,
        signal
      })
      return stdout
    }
  })
}

const ISSUE_ADDRESS = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/\d+(?:[/?#]|$)/i

/**
 * Appends the exact marked body through the repository's tracker. `source` given
 * as a string is the Issue's address as a caller holds or read it: the comment
 * goes to the repository that address names, else to this repository.
 */
export async function postTaskComment(
  ref: TaskRef,
  marker: string,
  body: string,
  source: string | (() => Promise<Tracker>) = repositoryTracker
): Promise<string> {
  const tracker =
    typeof source === 'function' ? await source() : await repositoryTracker(ISSUE_ADDRESS.exec(source)?.[1])
  return (await tracker.postComment(ref, markedCommentBody(marker, body))).url
}

export function reconcileTaskComment(
  ref: TaskRef,
  trustedPrincipals: () => Promise<string[]>,
  source: () => Promise<Tracker> = repositoryTracker
): AsyncEffectReconciler {
  return async (identity) => {
    try {
      const tracker = await source()
      const comments = await tracker.listComments(ref)
      const principals = await trustedPrincipals()
      const match = comments.find(
        (comment) => isPrincipal(comment.author, principals) && sha256Hex(comment.body) === identity.payloadDigest
      )
      return match === undefined ? { outcome: 'absent' } : { outcome: 'confirmed', url: match.url }
    } catch (error) {
      return { outcome: 'ambiguous', reason: String(error) }
    }
  }
}
