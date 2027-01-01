import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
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
