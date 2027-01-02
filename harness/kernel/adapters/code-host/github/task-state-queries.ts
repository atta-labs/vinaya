/**
 * The combined requests made through `gh` that ask for several tasks at once,
 * or for tasks with their pull requests. Each is one request; the callers read
 * the answers.
 */

import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

type Repo = { owner: string; repo: string }

/** The state of every Issue named, in one request. Returns `''` when the request fails. */
export function queryIssueStates(numbers: number[], repo: Repo): string {
  try {
    return execFileSync(
      'gh',
      [
        'api',
        'graphql',
        '-f',
        `query=${buildBatchIssueStateQuery(numbers)}`,
        '-F',
        `owner=${repo.owner}`,
        '-F',
        `repo=${repo.repo}`
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim()
  } catch {
    return ''
  }
}

function buildBatchIssueStateQuery(numbers: number[]): string {
  const perIssue = numbers.map((n) => `i_${n}: issue(number: ${n}) { state }`).join('\n    ')
  return `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) {\n    ${perIssue}\n  } }`
}

/**
 * For each Issue, the pull requests on its branch (`b_<n>`) and those it names
 * as closing it (`c_<n>`). The 16 MB buffer holds a long list of Issues.
 * Returns `null` on any failure.
 */
export async function queryBacklogPullRequests<T>(
  issues: Array<{ number: number; branch: string }>,
  repo: Repo
): Promise<T | null> {
  try {
    const { stdout } = await execFileAsync(
      'gh',
      [
        'api',
        'graphql',
        '-f',
        `query=${buildBacklogPrQuery(issues)}`,
        '-F',
        `owner=${repo.owner}`,
        '-F',
        `repo=${repo.repo}`
      ],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    )
    return JSON.parse(stdout) as T
  } catch {
    return null
  }
}

function buildBacklogPrQuery(issues: Array<{ number: number; branch: string }>): string {
  const fields = 'number headRefName state mergedAt'
  const perIssue = issues
    .map(
      ({ number: n, branch }) =>
        `b_${n}: pullRequests(headRefName: ${JSON.stringify(branch)}, first: 5, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ${fields} } }\n    ` +
        `c_${n}: issue(number: ${n}) { closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { ${fields} } } }`
    )
    .join('\n    ')
  return `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) {\n    ${perIssue}\n  } }`
}

const IN_FLIGHT_QUERY =
  'query($owner: String!, $repo: String!, $n: Int!) { repository(owner: $owner, name: $repo) { defaultBranchRef { name } issue(number: $n) { closedByPullRequestsReferences(first: 20) { nodes { state baseRefName } } } } }'

/** The default branch and the pull requests that close one Issue. A failed request throws. */
export async function queryClosingPullRequestStates(num: number, repo: Repo): Promise<string> {
  const { stdout } = await execFileAsync(
    'gh',
    [
      'api',
      'graphql',
      '-f',
      `query=${IN_FLIGHT_QUERY}`,
      '-f',
      `owner=${repo.owner}`,
      '-f',
      `repo=${repo.repo}`,
      '-F',
      `n=${num}`
    ],
    { encoding: 'utf8' }
  )
  return stdout
}

/** One Issue's comments and the pull requests that close it, as JSON, in one request. A failed request throws. */
export function viewTaskCommentsWithClosingPullRequests(ref: string): string {
  return execFileSync('gh', ['issue', 'view', ref, '--json', 'comments,closedByPullRequestsReferences'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

/** One Issue's comments and its address, as JSON. A failed request throws. */
export function viewTaskCommentsWithAddress(ref: string): string {
  return execFileSync('gh', ['issue', 'view', ref, '--json', 'comments,url'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

/** One Issue's state, close reason, title, labels and closing pull requests, in one request. */
export async function viewIssueWithClosingPullRequests(num: number, repo: Repo): Promise<string> {
  const { stdout } = await execFileAsync(
    'gh',
    [
      'issue',
      'view',
      String(num),
      '-R',
      `${repo.owner}/${repo.repo}`,
      '--json',
      'state,stateReason,title,labels,closedByPullRequestsReferences'
    ],
    { encoding: 'utf8' }
  )
  return stdout
}
