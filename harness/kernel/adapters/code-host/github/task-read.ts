/**
 * What the read of one task needs from the code host beside the tracker.
 *
 * `GET repos/<owner>/<repo>/issues/<n>` answers "Not Found" both for a task that
 * does not exist and for a repository the token cannot see.
 * `assertTaskRepositoryReadable` tells them apart, and is sent only after such
 * an answer.
 *
 * A pull request number is not a task, and the tracker answers none for it. The
 * start checks answer for one, from the response the tracker's own request got:
 * `pullRequestCapture` wraps the runner that request goes through. It sends no
 * request of its own.
 */

import { type AsyncForgeRunner, forgeResponseBody, timedGhRunner } from './forge-read'

const MAX_BUFFER = 10 * 1024 * 1024

/** A "not found" for one task that could not be confirmed: the read failed, and `stderr` is the code host's own error. */
export class TaskRepositoryUnreadableError extends Error {
  readonly stderr: string

  constructor(repository: string, cause: unknown) {
    const printed = (cause as { stderr?: unknown } | null)?.stderr
    const own = printed ? String(printed) : cause instanceof Error ? cause.message : String(cause)
    super(`the tasks of ${repository} could not be read: ${own.trim()}`, { cause })
    this.name = 'TaskRepositoryUnreadableError'
    this.stderr = own
  }
}

/** One request. Returns when the token can list the tasks of `repository`; throws when it cannot, or no answer says so. */
export async function assertTaskRepositoryReadable(
  repository: string,
  timeoutMs: number,
  runner?: AsyncForgeRunner
): Promise<void> {
  try {
    const out = await timedGhRunner(timeoutMs, runner)(['api', `repos/${repository}/issues?per_page=1`], MAX_BUFFER)
    if (!Array.isArray(JSON.parse(forgeResponseBody(out))))
      throw new Error('gh answered with something other than a list')
  } catch (err) {
    throw new TaskRepositoryUnreadableError(repository, err)
  }
}

export type CapturedPullRequest = {
  open: boolean
  body: string
  labels: string[]
  milestone: { number: number; title: string } | null
}

/** Asked beside the Issue's fields when the read goes over GraphQL. A pull request's states are another type, hence the alias. */
const PULL_REQUEST_FIELDS =
  '... on PullRequest { body pullState: state milestone { number title } labels(first: 100) { nodes { name } } }'

type Row = {
  pull_request?: unknown
  state: string
  body?: string | null
  labels: Array<{ name: string }>
  milestone: { number: number; title: string } | null
}
type Node = Omit<Row, 'state' | 'labels'> & {
  __typename: string
  pullState: string
  labels: { nodes: Array<{ name: string }> }
}

const captured = (row: Omit<Row, 'state' | 'pull_request'>, open: boolean): CapturedPullRequest => ({
  open,
  body: row.body ?? '',
  labels: row.labels.map((label) => label.name),
  milestone: row.milestone && { number: row.milestone.number, title: row.milestone.title }
})

/** The runner for the read of task `number`, and the pull request it saw under that number, if it saw one. */
export function pullRequestCapture(
  repository: string,
  number: number,
  timeoutMs: number,
  runner?: AsyncForgeRunner
): { run: AsyncForgeRunner; seen: () => CapturedPullRequest | null } {
  const send = timedGhRunner(timeoutMs, runner)
  let pullRequest: CapturedPullRequest | null = null
  const run: AsyncForgeRunner = async (args, maxBuffer) => {
    const graphql = args[1] === 'graphql'
    const sent = graphql
      ? args.map((arg) =>
          arg.startsWith('query=') && arg.includes('issueOrPullRequest(')
            ? arg.replace('__typename', `__typename ${PULL_REQUEST_FIELDS}`)
            : arg
        )
      : args
    const out = await send(sent, maxBuffer)
    if (graphql) {
      const node = (
        JSON.parse(forgeResponseBody(out)) as {
          data?: { repository?: { issueOrPullRequest?: Node | null } | null }
        }
      ).data?.repository?.issueOrPullRequest
      if (node?.__typename === 'PullRequest') {
        pullRequest = captured({ ...node, labels: node.labels.nodes }, node.pullState === 'OPEN')
      }
    } else if (args[1] === `repos/${repository}/issues/${number}`) {
      const row = JSON.parse(forgeResponseBody(out)) as Row | null
      if (row?.pull_request) pullRequest = captured(row, row.state === 'open')
    }
    return out
  }
  return { run, seen: () => pullRequest }
}
