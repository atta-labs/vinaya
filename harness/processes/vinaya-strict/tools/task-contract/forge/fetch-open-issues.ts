/**
 * Open-issues-by-tranche-label fetch — the single implementation of the
 * "which Issues are still open under `vinaya/tranche:<slug>`?" fact.
 *
 * One implementation per fact (discipline); do not re-implement.
 *
 * Read-only, always. No writes, no labels, no comments.
 *
 * Lives with the forge-state modules, apart from the process's pure grammar
 * modules: those are zero-I/O and this module performs `@octokit/graphql`
 * I/O.
 *
 * Two readers share one query. `readOpenIssuesByLabel` tells its caller
 * whether the read itself failed — a request that throws, or a repository the
 * token cannot see — apart from a read that succeeded and found none.
 * `fetchOpenIssuesByLabel` keeps the fail-open contract its callers rely on:
 * a failed read is an empty map, never a throw, and a caller that passes it a
 * failure callback learns of the failed read beside that empty map.
 */

import { graphql } from '@octokit/graphql'
import { carriesNoResponseCode } from '@harness/workflow/loops/dev-review/driver/round-assess'
import type { ForgeIssue } from '../tranche-types'
import { trancheLabel } from './labels'

type LabeledIssuesResponse = {
  repository: Record<
    string,
    { nodes: Array<{ number: number; body: string; labels: { nodes: Array<{ name: string }> } }> } | null
  > | null
}

/**
 * The outcome of one read of a tranche's open Issues: the Issues by slug when
 * the forge answered, or a failed read with its reason. The reason is the
 * error's message only, never the request's headers, and is `null` when that
 * message holds the token's text. `noResponse` is present only on a request
 * that got no answer because the connection failed.
 */
export type OpenIssuesRead =
  | { ok: true; issues: Map<string, ForgeIssue[]> }
  | { ok: false; reason: string | null; noResponse?: true }

/** The error's message as a reason, or `null` when the message holds the token. */
function failureReason(err: unknown, token: string): string | null {
  const message = err instanceof Error ? err.message : String(err)
  if (token.length > 0 && message.includes(token)) return null
  return message
}

/**
 * Fetch open issues (number + body + labels) for each active tranche slug
 * in one batched query. Returns a Map from slug → ForgeIssue[].
 *
 * Fail-open: a request that throws, or a repository the token cannot see,
 * returns an empty map. A caller that must tell a failed read apart from a
 * read that found none passes `onFailedRead`, called once with the failure's
 * reason before the empty map is returned; the result itself is the same
 * either way.
 *
 * Carries `body`/`labels` alongside `number`: the orphan-task check only
 * needs the number, the rationale-completeness check needs the body to run
 * `checkIssueRationale` against. One batched query, no per-issue round-trips.
 */
export async function fetchOpenIssuesByLabel(
  slugs: string[],
  owner: string,
  repo: string,
  token: string,
  onFailedRead?: (reason: string | null) => void
): Promise<Map<string, ForgeIssue[]>> {
  const read = await readOpenIssuesByLabel(slugs, owner, repo, token)
  if (read.ok) return read.issues
  onFailedRead?.(read.reason)
  return new Map<string, ForgeIssue[]>()
}

/**
 * The same batched read as `fetchOpenIssuesByLabel`, reporting a failed read
 * instead of folding it into an empty map: a request that throws, or a
 * repository the token cannot see, is `{ ok: false, reason }`; a read that
 * found no Issue is `{ ok: true }` with an empty list for that slug. Never
 * throws and never retries.
 */
export async function readOpenIssuesByLabel(
  slugs: string[],
  owner: string,
  repo: string,
  token: string
): Promise<OpenIssuesRead> {
  const result = new Map<string, ForgeIssue[]>()
  if (slugs.length === 0) return { ok: true, issues: result }

  const client = graphql.defaults({ headers: { authorization: `bearer ${token}` } })

  // GraphQL alias: replace hyphens with underscores (hyphens are invalid in aliases)
  const toAlias = (slug: string) => `tranche_${slug.replace(/-/g, '_')}`

  const perSlug = slugs
    .map(
      (slug) => `
    ${toAlias(slug)}: issues(states: [OPEN], labels: [${JSON.stringify(trancheLabel(slug))}], first: 100) {
      nodes { number body labels(first: 20) { nodes { name } } }
    }`
    )
    .join('')

  const query = `query LabeledIssues($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {${perSlug}
  }
}`

  let response: LabeledIssuesResponse
  try {
    response = await client<LabeledIssuesResponse>(query, { owner, repo })
  } catch (err) {
    const reason = failureReason(err, token)
    return { ok: false, reason, ...(carriesNoResponseCode(err) ? { noResponse: true as const } : {}) }
  }

  if (!response.repository) {
    return { ok: false, reason: `the repository ${owner}/${repo} is not visible to the token` }
  }

  for (const slug of slugs) {
    const conn = response.repository[toAlias(slug)]
    const issues: ForgeIssue[] = (conn?.nodes ?? []).map((n) => ({
      number: n.number,
      body: n.body ?? '',
      labels: n.labels?.nodes?.map((l) => l.name) ?? []
    }))
    result.set(slug, issues)
  }

  return { ok: true, issues: result }
}
