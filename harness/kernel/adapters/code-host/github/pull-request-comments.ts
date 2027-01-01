import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type EffectReconciler, markedCommentBody, sha256Hex } from '@harness/kernel/effects/effects'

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
