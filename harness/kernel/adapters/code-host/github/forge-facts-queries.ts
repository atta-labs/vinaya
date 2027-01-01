/**
 * The two combined requests that ask GitHub for several tasks at once: the
 * tasks under one label, and each task's Issue, branch and pull requests.
 * Each is one request. The callers read the answers; nothing here maps them.
 */

import { graphql } from '@octokit/graphql'

const client = (token: string) => graphql.defaults({ headers: { authorization: `bearer ${token}` } })

const LABEL_ISSUES_QUERY = `
  query TrancheIssues($owner: String!, $repo: String!, $label: String!) {
    repository(owner: $owner, name: $repo) {
      issues(first: 50, labels: [$label], states: [OPEN, CLOSED]) {
        nodes {
          number
          title
        }
      }
    }
  }
`

export type LabelIssuesResponse = {
  repository: {
    issues: { nodes: Array<{ number: number; title: string }> }
  } | null
}

export function queryIssuesByLabel(
  token: string,
  variables: { owner: string; repo: string; label: string }
): Promise<LabelIssuesResponse> {
  return client(token)<LabelIssuesResponse>(LABEL_ISSUES_QUERY, variables)
}

/** One task to read: its Issue number and the branch its work lives on. */
export type ForgeFactsRequest = { issue: number; branch: string }

export function queryForgeFacts(
  token: string,
  variables: { owner: string; repo: string },
  tasks: ForgeFactsRequest[]
): Promise<ForgeFactsResponse> {
  return client(token)<ForgeFactsResponse>(buildBatchQuery(tasks), variables)
}

/**
 * Build one batched GraphQL query with three aliased sub-queries per Issue:
 *   <alias>_issue   — issue.state, assignees count, labels, closing PR via timelineItems
 *   <alias>_ref     — ref existence for refs/heads/task/<tranche>/<id>
 *   <alias>_prs     — latest PR with that head branch (fallback when no closing PR)
 *
 * The issue sub-query includes timelineItems(CLOSED_EVENT) to surface the PR
 * that actually closed the issue — this is the primary source for prState/merged.
 * It queries `last: 1`, not `first: 1`: an issue closed once (e.g. manually,
 * `closer: null`), reopened, then closed again by a real merged PR has two
 * ClosedEvents, and only the last one reflects reality (confirmed live as a
 * real regression). The branch-based _prs query is kept as a fallback for
 * in-flight tasks whose PR is on the conventionally-named branch but the
 * issue is still open.
 *
 * The same ClosedEvent node also carries `actor { login }` — the GitHub user
 * who performed the close, independent of `closer` (which is null on a
 * manual close). This is the sole anchor for recognizing a hand-closed
 * dependency as a resolved one; fetched in
 * the same batched query rather than a second round-trip per task, same
 * discipline as every other fact here.
 *
 * Costs ~3 nodes per task. For 8 tasks that's ~24 nodes / 1 HTTP call;
 * comfortably under GitHub's per-hour points budget (default 5000).
 */
function buildBatchQuery(tasks: ForgeFactsRequest[]): string {
  const perTask = tasks
    .map((task) => {
      const a = forgeFactsAlias(task.issue)
      const branch = task.branch
      // String interpolation here is safe because aliases pass `forgeFactsAlias`
      // (alphanum + underscore only) and the branch is escaped via JSON.stringify.
      return `
    ${a}_issue: issue(number: ${task.issue}) {
      state
      stateReason
      closedAt
      assignees(first: 1) { totalCount }
      labels(first: 50) { nodes { name } }
      timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) {
        nodes {
          ... on ClosedEvent {
            actor { login }
            closer {
              ... on PullRequest {
                number
                url
                state
                reviewDecision
                mergedAt
              }
            }
          }
        }
      }
    }
    ${a}_ref: ref(qualifiedName: ${JSON.stringify(`refs/heads/${branch}`)}) {
      name
    }
    ${a}_prs: pullRequests(
      first: 1,
      headRefName: ${JSON.stringify(branch)},
      orderBy: { field: CREATED_AT, direction: DESC }
    ) {
      nodes { number url state reviewDecision mergedAt }
    }`
    })
    .join('')

  return `query ForgeFacts($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {${perTask}
  }
}`
}

/** Stable alias suffix by Issue number: `1065` → `i_1065`. An Issue number is
 * unique where a task number is not, so two tasks can never share an alias. */
export function forgeFactsAlias(issue: number): string {
  return `i_${issue}`
}

type PrCloserNode = {
  number: number
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  mergedAt: string | null
} | null

export type IssueNode = {
  state: 'OPEN' | 'CLOSED'
  /** GitHub's native close reason. `null` while the issue is open. */
  stateReason: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null
  closedAt: string | null
  assignees: { totalCount: number }
  labels: { nodes: Array<{ name: string }> }
  /**
   * Last CLOSED_EVENT (chronologically) — the PR (or commit) that actually
   * closed the issue, if any. Using `last: 1` (not `first: 1`) matters: an
   * issue can be closed, reopened, then closed again by a real merged PR —
   * `first: 1` would return the stale original ClosedEvent (e.g. `closer:
   * null` from a manual close) instead of the real one. GitHub's GraphQL
   * connections preserve chronological (ascending) order regardless of
   * `first`/`last`, so `last: 1`'s single result still lands at `nodes[0]`.
   */
  timelineItems: {
    nodes: Array<{ closer: PrCloserNode; actor: { login: string } | null }>
  }
} | null

export type RefNode = { name: string } | null

export type PrsNode = {
  nodes: Array<{
    number: number
    url: string
    state: 'OPEN' | 'CLOSED' | 'MERGED'
    reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
    mergedAt: string | null
  }>
}

export type ForgeFactsResponse = {
  repository:
    | (Record<string, IssueNode | RefNode | PrsNode> & {
        // The dynamic aliased fields land here; this index signature keeps the
        // type loose without resorting to `any`.
      })
    | null
}
