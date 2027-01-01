/** The code host's pull requests: the open ones with the files each changes, and one by its number. */

import { execFileSync } from 'node:child_process'

/** One open pull request, exactly as `gh pr list --json number,files,closingIssuesReferences,headRefName,body,author` returns it. */
export type OpenPullRow = {
  number: number
  files: Array<{ path: string }>
  closingIssuesReferences: Array<{ number: number }>
  headRefName: string
  body: string
  author: { login: string } | null
}

/**
 * At most `limit` open pull requests. Throws when the listing cannot be made,
 * and a `SyntaxError` when its answer is not JSON, so a failed read is never an
 * empty list.
 */
export function listOpenPullRequests(limit: number): OpenPullRow[] {
  const out = execFileSync(
    'gh',
    [
      'pr',
      'list',
      '--state',
      'open',
      '--json',
      'number,files,closingIssuesReferences,headRefName,body,author',
      '--limit',
      String(limit)
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  )
  return JSON.parse(out) as OpenPullRow[]
}

export type PullRequestFacts = { title: string; body: string; labels: string[]; milestone: string | null }

/**
 * The pull request of that number, or `null` when the code host says there is
 * none. Any other failure throws. Without `repository`, `gh` picks it.
 */
export function readPullRequest(number: string, repository?: string): PullRequestFacts | null {
  const args = ['pr', 'view', number, '--json', 'title,body,labels,milestone']
  if (repository !== undefined) args.push('--repo', repository)
  let out: string
  try {
    out = execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? '')
    if (/Could not resolve to a PullRequest|no pull requests found/i.test(stderr)) return null
    throw err
  }
  const row = JSON.parse(out) as {
    title?: string
    body?: string
    labels?: Array<{ name: string }>
    milestone?: { title?: string } | null
  }
  return {
    title: row.title ?? '',
    body: row.body ?? '',
    labels: (row.labels ?? []).map((label) => label.name),
    milestone: row.milestone?.title ?? null
  }
}
