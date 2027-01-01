import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** One Issue a stand-in `gh` answers the tracker about. Without `comments`, a read of them is not answered. */
export type StubIssue = {
  number: number
  title: string
  labels?: Array<string | { name: string }>
  state?: 'open' | 'closed'
  comments?: Array<{ body: string; author: { login: string } }>
}

const AT = '2026-01-01T00:00:00Z'

function row(repository: string, issue: StubIssue) {
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state ?? 'open',
    labels: (issue.labels ?? []).map((label) => (typeof label === 'string' ? { name: label } : label)),
    html_url: `https://github.com/${repository}/issues/${issue.number}`,
    created_at: AT,
    updated_at: AT
  }
}

/**
 * The shell lines by which a stand-in `gh` answers the GitHub tracker's own requests about these Issues: the repository
 * lookup, the list, the search, one Issue and its comments. Answers are files under `dir`. Every other request falls
 * through to the lines after these.
 */
export function trackerGhCases(
  dir: string,
  repository: string,
  issues: readonly StubIssue[],
  searchHits: readonly number[] = []
): string {
  mkdirSync(dir, { recursive: true })
  const answer = (name: string, value: unknown): string => {
    const path = join(dir, name)
    writeFileSync(path, JSON.stringify(value))
    return `cat '${path}'; exit 0`
  }
  const listed = issues.filter((issue) => (issue.state ?? 'open') === 'open').map((issue) => row(repository, issue))
  const hits = listed.filter((issue) => searchHits.includes(issue.number))
  const cases = [
    `  "repo view"*) echo '${repository}'; exit 0 ;;`,
    `  "api repos/${repository}/issues?"*) ${answer('tracker-list.json', listed)} ;;`,
    `  "api search/issues?"*) ${answer('tracker-search.json', { items: hits, incomplete_results: false, total_count: hits.length })} ;;`
  ]
  for (const issue of issues) {
    cases.push(
      `  "api repos/${repository}/issues/${issue.number} "*) ${answer(`tracker-issue-${issue.number}.json`, row(repository, issue))} ;;`
    )
    if (issue.comments === undefined) continue
    const comments = issue.comments.map((comment, index) => {
      const id = issue.number * 1000 + index + 1
      return {
        id,
        body: comment.body,
        user: { login: comment.author.login },
        html_url: `https://github.com/${repository}/issues/${issue.number}#issuecomment-${id}`,
        created_at: AT
      }
    })
    cases.push(
      `  "api repos/${repository}/issues/${issue.number}/comments?"*) ${answer(`tracker-comments-${issue.number}.json`, comments)} ;;`
    )
  }
  return `case "$*" in\n${cases.join('\n')}\nesac`
}
