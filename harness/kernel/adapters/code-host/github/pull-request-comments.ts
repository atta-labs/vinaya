import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type AsyncForgeRunner,
  type ForgeComment,
  readIssueCommentsAsync
} from '@harness/kernel/adapters/code-host/github/forge-read'
import { type EffectReconciler, markedCommentBody, sha256Hex } from '@harness/kernel/effects/effects'

/** Posts the marked body and returns the URL printed by GitHub. */
export function postPullRequestComment(
  ref: string,
  marker: string,
  body: string,
  timeoutMs?: number,
  repository?: string
): string {
  const commentBody = markedCommentBody(marker, body)
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-marked-comment-'))
  const tmp = join(dir, 'comment.md')
  writeFileSync(tmp, commentBody, 'utf8')
  try {
    const out = execFileSync('gh', ['pr', 'comment', ref, ...repoArgs(repository), '--body-file', tmp], {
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

export function readPullRequestComments(
  ref: string,
  timeoutMs?: number,
  maxBuffer?: number,
  repository?: string
): PullRequestComment[] {
  const raw = execFileSync('gh', ['pr', 'view', ref, ...repoArgs(repository), '--json', 'comments'], {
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

/** One pull request's comments, with any further `fields` asked in the same request, as JSON. A failed request throws. */
export function viewPullRequestWithComments(ref: string, fields: readonly 'state'[] = []): string {
  return execFileSync('gh', ['pr', 'view', ref, '--json', ['comments', ...fields].join(',')], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

/** Every comment of one pull request, page by page under the read ceiling. A failed read throws. */
export function readPullRequestConversation(
  repository: string,
  pullRequest: number,
  runner: AsyncForgeRunner
): Promise<ForgeComment[]> {
  return readIssueCommentsAsync(pullRequest, `PR ${pullRequest}`, runner, { repository }, (rest) => rest())
}

function repoArgs(repository: string | undefined): string[] {
  return repository === undefined ? [] : ['-R', repository]
}

/** Update the viewer's marked report or post a fresh one. A failed read is reported before attempting the post. */
export function upsertPullRequestComment(
  repository: string,
  ref: string,
  marker: string,
  body: string,
  timeoutMs: number,
  onReadFailure: (error: unknown) => void
): void {
  let comments: PullRequestComment[] = []
  try {
    comments = readPullRequestComments(ref, timeoutMs, undefined, repository)
  } catch (error) {
    onReadFailure(error)
  }
  const id = comments
    .filter((comment) => comment.viewerDidAuthor === true && comment.body.startsWith(`${marker}\n`))
    .map((comment) => comment.url?.match(/#issuecomment-(\d+)$/)?.[1])
    .find((id) => id !== undefined)
  if (id === undefined) {
    postPullRequestComment(ref, marker, body, timeoutMs, repository)
    return
  }
  execFileSync('gh', ['api', `repos/${repository}/issues/comments/${id}`, '-X', 'PATCH', '-F', 'body=@-'], {
    input: markedCommentBody(marker, body),
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: timeoutMs
  })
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
