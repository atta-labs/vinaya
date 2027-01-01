import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type EffectReconciler, markedCommentBody, sha256Hex } from '@harness/kernel/effects/effects'
import { ghApiGet, ghApiGetAllPagesAsync, ghApiPost } from './gh'

/** Posts the marked body and returns the URL printed by GitHub. */
export function postPullRequestComment(ref: string, marker: string, body: string, timeoutMs?: number): string {
  const commentBody = markedCommentBody(marker, body)
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-marked-comment-'))
  const tmp = join(dir, 'comment.md')
  writeFileSync(tmp, commentBody, 'utf8')
  try {
    const out = execFileSync('gh', ['pr', 'comment', ref, '--body-file', tmp], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // A caller inside a tick bounds the wait: a `gh` that never answers throws instead of holding it. `env` is
      // passed with it for the reason `readPullRequestComments` gives.
      ...(timeoutMs === undefined ? {} : { timeout: timeoutMs, env: process.env })
    })
    return out.trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export type PullRequestComment = {
  body: string
  url?: string
  author?: { login?: string | null } | null
  viewerDidAuthor?: boolean
}

export function readPullRequestComments(ref: string, timeoutMs?: number, maxBuffer?: number): PullRequestComment[] {
  const raw = execFileSync('gh', ['pr', 'view', ref, '--json', 'comments'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
    timeout: timeoutMs,
    maxBuffer
  })
  const { comments } = JSON.parse(raw) as { comments: PullRequestComment[] }
  if (!Array.isArray(comments) || comments.some((comment) => typeof comment?.body !== 'string')) {
    throw new Error('expected an array of pull request comments')
  }
  return comments
}

/*
 * The REST comment and label-history reads and writes of a pull request. GitHub serves them at the same addresses as a
 * task's, so they are spelled here and nowhere else.
 */

const REPO_API = 'repos/{owner}/{repo}'

/** Posts a comment and returns its numeric id. */
export function postPullRequestCommentById(pr: number, body: string): number {
  return ghApiPost<{ id: number }>(`${REPO_API}/issues/${pr}/comments`, { body }).id
}

/** One comment, read back by its id. */
export function readPullRequestCommentById(id: number): { body: string; author: string | null } {
  const comment = ghApiGet<{ body: string; user: { login: string } | null }>(`${REPO_API}/issues/comments/${id}`)
  return { body: comment.body, author: comment.user?.login ?? null }
}

export type RestPullRequestComment = { body?: string | null; created_at: string; user?: { login?: string } | null }

/** Every comment of one pull request of `repository`, page by page. */
export function listPullRequestRestComments(repository: string, pr: number): Promise<RestPullRequestComment[]> {
  return ghApiGetAllPagesAsync<RestPullRequestComment>(`repos/${repository}/issues/${pr}/comments`)
}

export type TimelineLabeledEvent = { event: string; actor?: { login: string } | null; label?: { name: string } | null }

/** The pull request's timeline, which holds its label history. Throws when it cannot be read. */
export function readPullRequestTimeline(pr: number): TimelineLabeledEvent[] {
  const out = execFileSync('gh', ['api', `${REPO_API}/issues/${pr}/timeline`, '--paginate'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return JSON.parse(out) as TimelineLabeledEvent[]
}

/** A failed read proves nothing about a post. Only trusted authors can confirm it. */
export function reconcilePullRequestComment(
  ref: string,
  trustedAuthor: () => (login: string | null) => boolean,
  timeoutMs?: number
): EffectReconciler {
  return (identity) => {
    let comments: PullRequestComment[]
    try {
      comments = readPullRequestComments(ref, timeoutMs)
    } catch (error) {
      return { outcome: 'ambiguous', reason: `could not read pr ${ref}'s comments: ${String(error)}` }
    }
    const isTrusted = trustedAuthor()
    const match = comments.find(
      (comment) => isTrusted(comment.author?.login ?? null) && sha256Hex(comment.body) === identity.payloadDigest
    )
    return match === undefined ? { outcome: 'absent' } : { outcome: 'confirmed', url: match.url ?? '' }
  }
}
