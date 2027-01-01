/** The code host's open pull requests, with the files each one changes. */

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
