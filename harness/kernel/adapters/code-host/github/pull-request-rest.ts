import { execFileSync } from 'node:child_process'
import { ghApiGet, ghApiGetAllPagesAsync, ghApiPost } from './gh'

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
