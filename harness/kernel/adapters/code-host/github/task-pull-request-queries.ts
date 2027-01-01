/**
 * The combined requests that ask GitHub for several tasks at once with what
 * hangs off each: the pull request that closed it, the pull requests that
 * mention it, or its title and labels. Each is one request.
 */

import { graphql } from '@octokit/graphql'

/** For each Issue, the pull request of its latest close, with its body and first comments. */
export function queryClosingPullRequests<T>(
  token: string,
  variables: { owner: string; repo: string },
  issueNums: number[]
): Promise<T> {
  const perIssue = issueNums
    .map(
      (n) => `
    i_${n}: issue(number: ${n}) {
      timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) {
        nodes {
          ... on ClosedEvent {
            closer {
              ... on PullRequest {
                number
                body
                comments(first: 50) {
                  nodes { body }
                }
              }
            }
          }
        }
      }
    }`
    )
    .join('')

  const query = `query Provenance($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {${perIssue}
  }
}`

  return graphql.defaults({ headers: { authorization: `bearer ${token}` } })<T>(query, variables)
}

/** For each Issue, every pull request that mentions it, with its body and first comments. */
export function queryCrossReferencingPullRequests<T>(
  token: string,
  variables: { owner: string; repo: string },
  issueNums: number[]
): Promise<T> {
  const perIssue = issueNums
    .map(
      (n) => `
    i_${n}: issue(number: ${n}) {
      timelineItems(first: 50, itemTypes: [CROSS_REFERENCED_EVENT]) {
        nodes {
          ... on CrossReferencedEvent {
            source {
              ... on PullRequest {
                number
                body
                comments(first: 50) { nodes { body } }
              }
            }
          }
        }
      }
    }`
    )
    .join('')

  const query = `query ProvenanceCrossRef($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {${perIssue}
  }
}`

  return graphql.defaults({ headers: { authorization: `bearer ${token}` } })<T>(query, variables)
}

/** Each Issue's title and labels, aliased by `issueAlias`. */
export function queryIssueTitles<T>(
  token: string,
  variables: { owner: string; repo: string },
  issueNumbers: number[]
): Promise<T> {
  return graphql.defaults({ headers: { authorization: `bearer ${token}` } })<T>(buildQuery(issueNumbers), variables)
}

/** Stable alias per issue number — `123` → `i_123`. Numbers only match
 * `\d+` (extracted via `checkClosesN`'s own `Closes #(\d+)` pattern), so no
 * sanitisation beyond the prefix is needed for a valid GraphQL alias. */
export function issueAlias(n: number): string {
  return `i_${n}`
}

function buildQuery(issueNumbers: number[]): string {
  const perIssue = issueNumbers
    .map(
      (n) => `
    ${issueAlias(n)}: issue(number: ${n}) {
      title
      labels(first: 50) { nodes { name } }
    }`
    )
    .join('')

  return `query TaskIssueRefs($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {${perIssue}
  }
}`
}
