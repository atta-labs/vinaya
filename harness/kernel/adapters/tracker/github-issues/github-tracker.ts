import {
  type AsyncForgeRunner,
  type ForgeComment,
  type ForgeReadContext,
  forgeResponseBody,
  normalizeRepository,
  readIssueBodyFromSnapshot,
  readIssueCommentsAsync,
  runBoundedAsync,
  timedGhRunner
} from '@harness/kernel/adapters/code-host/github/forge-read'
import { ForgeSnapshotIssueNotFoundError } from '@harness/kernel/adapters/code-host/github/forge-snapshot'
import {
  execErrorText,
  formatResetUtc,
  isGithubRateLimitError,
  type RateLimitBudget
} from '@harness/kernel/adapters/code-host/github/github-rate-limit'
import {
  type CommentRef,
  type Group,
  type GroupUpdate,
  type Label,
  type LabelEvent,
  type LabelTaskCount,
  type NewLabel,
  type NewTask,
  type Task,
  type TaskCloseReason,
  type TaskComment,
  type TaskQuery,
  type TaskRef,
  type TaskUpdate,
  type Tracker,
  TrackerError,
  type TrackerOperation
} from '../tracker'

/**
 * The tracker contract on GitHub Issues, for one repository.
 *
 * A task is an Issue and its reference is the Issue number written in decimal;
 * a comment's reference is the comment's numeric id. A group is a milestone,
 * named by its title. Nothing GitHub-shaped leaves this file: callers see only
 * the types of `../tracker`.
 *
 * Every request names the repository it is for. A task's body and comments are
 * read through the shared bounded readers, so they keep the read ceiling, the
 * paging and the CI snapshot rule (a snapshot serves a read only for the
 * repository it was taken from). Every failure is a `TrackerError` naming the
 * operation; only a confirmed "not found" answer is ever read as absence.
 */

export type GitHubTrackerOptions = {
  /** `owner/name`. */
  repository: string
  /** Runs `gh`; tests pass a scripted one. Defaults to the real `gh`. */
  runner?: AsyncForgeRunner
  /** Deadline for each request, in milliseconds. */
  timeoutMs?: number
  /** The environment the snapshot rule reads. Defaults to the process's own. */
  env?: NodeJS.ProcessEnv
  /**
   * Told what `getTask` read when the number is a pull request, which `getTask` itself answers `null` for. It costs
   * no request of its own.
   */
  onPullRequest?: (pullRequest: Task) => void
}

const PAGE_SIZE = 100

/** The fields of an Issue row without its body and the nested objects no task carries. */
const ROWS_WITHOUT_BODY =
  '[.[] | {number, html_url, created_at, updated_at, title, state, state_reason, labels: [.labels[] | {name}], ' +
  'milestone: (.milestone | if . then {number, title} else null end), assignees: [.assignees[] | {login}], ' +
  'user: (.user | if . then {login} else null end), ' +
  'pull_request: (.pull_request != null)}]'
const DEFAULT_TIMEOUT_MS = 30_000
const MENTIONS_MAX_PAGES = 100

/**
 * A timeline page with everything no mention needs taken out before it is held: each event carries a whole Issue with
 * its repository and user objects. One entry stays per event, so a page's length still says whether another follows.
 */
const MENTION_ROWS =
  '[.[] | {event, source: (.source.issue as $i | if .event == "cross-referenced" and $i != null and ' +
  '$i.pull_request == null then {issue: ($i | {number, html_url, created_at, updated_at, title, body, state, ' +
  'state_reason, repository_url, labels: [.labels[] | {name}], ' +
  'milestone: (.milestone | if . then {number, title} else null end), assignees: [.assignees[] | {login}], ' +
  'user: (.user | if . then {login} else null end)})} else null end)}]'

type RestIssue = {
  number: number
  html_url: string
  created_at: string
  updated_at: string
  title?: string | null
  body?: string | null
  state?: string
  state_reason?: string | null
  labels?: Array<string | { name?: string }> | null
  milestone?: { title?: string; number?: number } | null
  assignees?: Array<{ login?: string }> | null
  user?: { login?: string } | null
  repository_url?: string
  pull_request?: unknown
}

type RestComment = {
  id?: number
  body?: string | null
  html_url?: string
  issue_url?: string
  created_at?: string
  user?: { login?: string } | null
}

type RestMilestone = {
  number: number
  title: string
  description: string | null
  state: Group['state']
  html_url: string
}
type RestLabel = { name: string; color?: string | null; description?: string | null }
type MentionEvent = { event?: string; source?: { issue?: RestIssue } | null }
type TimelineEvent = { event: string; label?: { name: string }; actor?: { login: string } | null; created_at?: string }
type IssueSearchPage = { items: RestIssue[]; incomplete_results: boolean; total_count: number }
type GraphqlLabelCount = { name: string; open: { totalCount: number }; all: { totalCount: number } }

/** A request field: `raw` sends a number, `true`, `false` or `null` as itself instead of as text. */
type Field = { name: string; value: string; raw?: boolean }

function stderrOf(err: unknown): string {
  const stderr = (err as { stderr?: Buffer | string } | null)?.stderr
  return typeof stderr === 'string' ? stderr : (stderr?.toString() ?? '')
}

/** What went wrong, in words: the error's message with whatever `gh` printed to stderr. */
function describe(err: unknown): string {
  // A missing `gh` reads as it did from the synchronous child: `spawnSync gh ENOENT`.
  const message = (err instanceof Error ? err.message : String(err)).replace(/^spawn (?=\S+ ENOENT$)/, 'spawnSync ')
  const detail = stderrOf(err).trim()
  return detail && !message.includes(detail) ? `${message} (${detail})` : message
}

/**
 * A failed `gh` call names its whole command line, which holds the body it was sending. The body is taken out, so it
 * reaches no error text and none of its words is read as the failure's cause.
 */
function withoutBody(err: unknown, fields: Field[]): unknown {
  const body = fields.find((f) => f.name === 'body')?.value
  if (!body || !(err instanceof Error)) return err
  const held = err as Error & { cmd?: string }
  const hide = (text: string) => text.split(`body=${body}`).join('body=(omitted)')
  held.message = hide(held.message)
  if (held.stack !== undefined) held.stack = hide(held.stack)
  if (held.cmd !== undefined) held.cmd = hide(held.cmd)
  return held
}

/** True only for an HTTP 404 answer — the one response that confirms a thing does not exist. */
function isNotFound(err: unknown): boolean {
  return !(err instanceof SyntaxError) && /\(HTTP 404\)/.test(execErrorText(err))
}

/** GitHub answers 410 for a deleted Issue. It answers 410 for a repository without Issues too, which is no absence. */
function isDeletedIssue(err: unknown): boolean {
  if (err instanceof SyntaxError) return false
  const text = execErrorText(err)
  return /\(HTTP 410\)/.test(text) && /issue was deleted/i.test(text)
}

function stdoutOf(err: unknown): string {
  const stdout = (err as { stdout?: Buffer | string } | null)?.stdout
  return stdout?.toString() ?? ''
}

/** True for a spent hourly budget. A secondary limit is throttling, which the other budget does not answer. */
function isSpentBudgetRefusal(err: unknown): boolean {
  if (err instanceof SyntaxError) return false
  const text = execErrorText(err)
  return isGithubRateLimitError(text) && !/secondary rate limit/i.test(text)
}

function budgetRefusal(budget: RateLimitBudget, err: unknown): string {
  const stdout = stdoutOf(err)
  const headers = stdout.slice(0, stdout.length - forgeResponseBody(stdout).length)
  const reset = Number(/^x-ratelimit-reset:[ \t]*(\d+)\s*$/im.exec(headers)?.[1])
  const when = reset > 0 && Number.isFinite(reset) ? `, resets at ${formatResetUtc(reset)}` : ''
  return `${budget}${when}: ${describe(err)}`
}

/** The two refusals are available to callers that already report GitHub's budget resets. */
export class GitHubTrackerBudgetsSpentError extends Error {
  constructor(
    readonly rest: unknown,
    readonly graphql: unknown
  ) {
    super(
      `both GitHub budgets refused the read (${budgetRefusal('REST', rest)}; ${budgetRefusal('GraphQL', graphql)})`,
      { cause: graphql }
    )
  }
}

/** A spent budget permits a second route. Legacy readers can opt in to a throttle fallback too. */
async function readThroughEitherBudget<T>(
  rest: () => Promise<T>,
  graphql: () => Promise<T>,
  fallbackOnThrottle = false
): Promise<T> {
  const allowsFallback = (err: unknown) =>
    fallbackOnThrottle
      ? !(err instanceof SyntaxError) && isGithubRateLimitError(execErrorText(err))
      : isSpentBudgetRefusal(err)
  try {
    return await rest()
  } catch (restError) {
    if (!allowsFallback(restError)) throw restError
    try {
      return await graphql()
    } catch (graphqlError) {
      if (!allowsFallback(graphqlError)) throw graphqlError
      throw new GitHubTrackerBudgetsSpentError(restError, graphqlError)
    }
  }
}

function parseNumber(value: string): number | null {
  return /^[1-9]\d*$/.test(value) ? Number(value) : null
}

/** A group reference is any digit string, sent as written, so GitHub answers for it, `0` included. */
function groupNumber(ref: string): string | null {
  return /^\d+$/.test(ref) ? ref : null
}

function closeReasonOf(reason: string | null | undefined): TaskCloseReason | null {
  const lowered = reason?.toLowerCase()
  return lowered === 'completed' || lowered === 'not_planned' ? lowered : null
}

function labelNames(labels: RestIssue['labels']): string[] {
  return (labels ?? []).flatMap((label) => {
    const name = typeof label === 'string' ? label : label.name
    return typeof name === 'string' ? [name] : []
  })
}

function toTask(row: RestIssue): Task {
  if (row.state !== 'open' && row.state !== 'closed') {
    throw new Error(`Issue ${row.number} has the state ${JSON.stringify(row.state)}, neither open nor closed.`)
  }
  const closed = row.state === 'closed'
  return {
    ref: String(row.number),
    url: addressOf(row.html_url),
    createdAt: timeOf(row.created_at),
    updatedAt: timeOf(row.updated_at),
    title: row.title ?? '',
    body: row.body ? row.body : null,
    state: row.state,
    closeReason: closed ? closeReasonOf(row.state_reason) : null,
    ...(closed && row.state_reason && closeReasonOf(row.state_reason) === null
      ? { otherCloseReason: row.state_reason.toLowerCase() }
      : {}),
    ...(row.user?.login ? { author: row.user.login } : {}),
    labels: labelNames(row.labels),
    group: row.milestone?.title ?? null,
    ...(row.milestone?.number === undefined ? {} : { groupRef: String(row.milestone.number) }),
    assignees: (row.assignees ?? []).flatMap((a) => (a.login ? [a.login] : []))
  }
}

type GraphqlPage<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }

type GraphqlComment = {
  body: string
  url: string
  createdAt: string
  author: { login: string; __typename?: string } | null
}

/** REST names a GitHub App's login `<name>[bot]`; GraphQL names it `<name>`. */
const restLogin = (author: { login: string; __typename?: string }): string =>
  author.__typename === 'Bot' ? `${author.login}[bot]` : author.login

function fromGraphqlComment({ body, url, createdAt, author }: GraphqlComment, useProviderLogin: boolean): ForgeComment {
  if (author === null) return { body, url, createdAt, author: null }
  return {
    body,
    url,
    createdAt,
    author: { login: useProviderLogin ? author.login : restLogin(author) }
  }
}

type GraphqlIssue = {
  __typename: 'Issue'
  number: number
  url: string
  createdAt: string
  updatedAt: string
  title: string
  body?: string
  state: string
  stateReason?: string | null
  labels: GraphqlPage<{ name: string }>
  milestone: { title: string; number?: number } | null
  assignees: { nodes: { login: string }[] }
  author?: { login: string; __typename?: string } | null
}

type GraphqlPullRequest = Omit<GraphqlIssue, '__typename' | 'state' | 'stateReason'> & {
  __typename: 'PullRequest'
  pullState: string
}

const GRAPHQL_PAGE = 'pageInfo { hasNextPage endCursor }'

function nextCursor(page: GraphqlPage<unknown>, previous: string | undefined): string | undefined {
  if (!page.pageInfo.hasNextPage) return undefined
  const cursor = page.pageInfo.endCursor
  if (!cursor || cursor === previous) throw new Error('GitHub did not advance the page cursor')
  return cursor
}

/** The comment's numeric id: GitHub writes it after `#issuecomment-` in the comment's own URL. */
function commentIdFromUrl(url: string): string {
  const id = /#issuecomment-(\d+)$/.exec(url)?.[1]
  if (!id) throw new Error(`the comment URL ${JSON.stringify(url)} carries no comment id`)
  return id
}

function addressOf(url: string | undefined): string {
  if (typeof url !== 'string' || !url) throw new Error('the response carries no URL')
  return url
}

function timeOf(time: string | undefined): string {
  if (typeof time !== 'string' || !Number.isFinite(Date.parse(time))) {
    throw new Error('the response carries no valid timestamp')
  }
  return time
}

function toComment(row: { body: string; url: string; author: string | null; createdAt?: string }): TaskComment {
  return {
    ref: commentIdFromUrl(row.url),
    body: row.body,
    url: row.url,
    author: row.author,
    createdAt: timeOf(row.createdAt)
  }
}

function toGroup(row: RestMilestone): Group {
  if (row.state !== 'open' && row.state !== 'closed') throw new Error('the milestone carries no valid state')
  return {
    ref: String(row.number),
    title: row.title,
    description: row.description || null,
    state: row.state,
    url: addressOf(row.html_url)
  }
}

function groupFields(group: GroupUpdate): Field[] {
  const fields: Field[] = []
  if (group.title !== undefined) fields.push({ name: 'title', value: group.title })
  if (group.description !== undefined) fields.push({ name: 'description', value: group.description ?? '' })
  if (group.state !== undefined) fields.push({ name: 'state', value: group.state })
  return fields
}

function fieldArgs(fields: Field[]): string[] {
  return fields.flatMap((f) => [f.raw ? '-F' : '-f', `${f.name}=${f.value}`])
}

const listFields = (name: string, values: string[]): Field[] => values.map((value) => ({ name: `${name}[]`, value }))

export function createGitHubTracker(options: GitHubTrackerOptions): Tracker {
  const repository = normalizeRepository(options.repository)
  if (repository === null) {
    throw new Error(
      `The GitHub tracker needs a repository written owner/name, not ${JSON.stringify(options.repository)}.`
    )
  }
  const runner = timedGhRunner(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.runner)
  const context: ForgeReadContext = { repository, env: options.env }
  const base = `repos/${repository}`

  const getJson = async <T>(path: string, subject: string, extra: string[] = []): Promise<T> =>
    JSON.parse(forgeResponseBody(await runBoundedAsync(runner, ['api', path, ...extra], subject, 0))) as T

  const write = async <T>(
    method: 'POST' | 'PATCH' | 'DELETE',
    path: string,
    fields: Field[],
    subject: string
  ): Promise<T> => {
    let out: string
    try {
      out = await runBoundedAsync(runner, ['api', '-X', method, path, ...fieldArgs(fields)], subject, 0)
    } catch (err) {
      throw withoutBody(err, fields)
    }
    return (out.trim() === '' ? null : JSON.parse(out)) as T
  }

  /**
   * Every row of a list endpoint, page by page until `enough`, held under the read ceiling. A response asked for
   * with `--include` says in its `Link` header whether another page exists, so a full last page costs no more.
   */
  const readPages = async <T>(
    path: string,
    subject: string,
    enough?: (rows: T[]) => boolean,
    extra: string[] = []
  ): Promise<T[]> => {
    const rows: T[] = []
    let used = 0
    for (let page = 1; ; page++) {
      const out = await runBoundedAsync(
        runner,
        ['api', `${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE_SIZE}&page=${page}`, ...extra],
        subject,
        used
      )
      const body = forgeResponseBody(out)
      const headers = out.slice(0, out.length - body.length)
      const noNextPage = headers !== '' && !/^link:.*rel="next"/im.test(headers)
      used += Buffer.byteLength(body, 'utf8')
      const batch = JSON.parse(body) as T[]
      if (!Array.isArray(batch)) throw new Error(`the response for ${subject} is not a list`)
      rows.push(...batch)
      if (batch.length < PAGE_SIZE || noNextPage || enough?.(rows)) return rows
    }
  }

  const guarded = async <T>(operation: TrackerOperation, run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (err) {
      throw err instanceof TrackerError ? err : new TrackerError(operation, describe(err), { cause: err })
    }
  }

  const noTask = (operation: TrackerOperation, ref: TaskRef) => new TrackerError(operation, `no task ${ref}`)

  /** The Issue's row, or `null` for a confirmed 404, a deleted Issue or a pull request. */
  const readRow = async (
    number: number,
    includeBody: boolean,
    headers = false,
    onPullRequest?: (row: RestIssue) => void
  ): Promise<RestIssue | null> => {
    try {
      const extra = includeBody ? [] : ['--jq', 'del(.body)']
      if (headers) extra.push('--include')
      const row = await getJson<RestIssue>(`${base}/issues/${number}`, `Issue ${number}`, extra)
      if (!row.pull_request) return row
      onPullRequest?.(row)
      return null
    } catch (err) {
      if (isNotFound(err) || isDeletedIssue(err)) return null
      throw err
    }
  }

  const [owner, name] = repository.split('/')

  /** Keep the whole GraphQL walk under the same ceiling as its REST counterpart. */
  const graphqlIssueReader = (number: number, includePullRequest = false) => {
    let used = 0
    return async <T>(fields: string, cursor?: string, pullRequestFields = fields): Promise<T | null> => {
      const args = [
        'api',
        'graphql',
        '--include',
        '-f',
        `query=query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
          repository(owner: $owner, name: $name) {
            issueOrPullRequest(number: $number) {
              __typename
              ... on Issue { ${fields} }
              ${includePullRequest ? `... on PullRequest { ${pullRequestFields} }` : ''}
            }
          }
        }`,
        '-f',
        `owner=${owner}`,
        '-f',
        `name=${name}`,
        '-F',
        `number=${number}`
      ]
      if (cursor !== undefined) args.push('-f', `cursor=${cursor}`)
      const subject = `Issue ${number}`
      let out: string
      try {
        out = await runBoundedAsync(runner, args, subject, used)
      } catch (err) {
        // gh exits nonzero on GraphQL errors and leaves the structured response on stdout.
        const response = forgeResponseBody(stdoutOf(err))
        if (!isSpentBudgetRefusal(err) && graphqlNotFound(response)) return null
        throw err
      }
      const body = forgeResponseBody(out)
      used += Buffer.byteLength(body, 'utf8')
      const response = JSON.parse(body) as {
        data: { repository: { issueOrPullRequest: (T & { __typename: string }) | null } | null }
        errors?: unknown[]
      }
      if (response.errors?.length) throw new Error(`GitHub returned GraphQL errors for ${subject}`)
      const node = response.data.repository?.issueOrPullRequest
      if (response.data.repository === null || node === null) return null
      if (node?.__typename === 'PullRequest') return includePullRequest ? node : null
      if (node?.__typename !== 'Issue') throw new Error(`GitHub returned no Issue row for ${subject}`)
      return node
    }
  }

  const readGraphqlRow = async (
    number: number,
    includeBody: boolean,
    onPullRequest?: (row: RestIssue) => void
  ): Promise<RestIssue | null> => {
    const read = graphqlIssueReader(number, onPullRequest !== undefined)
    const labelsField = `labels(first: ${PAGE_SIZE}, after: $cursor) { nodes { name } ${GRAPHQL_PAGE} }`
    const shared = `number title url createdAt updatedAt ${includeBody ? 'body' : ''} milestone { title number }
      author { login __typename } assignees(first: ${PAGE_SIZE}) { nodes { login } } ${labelsField}`
    // A pull request has no close reason, and its states are another type, so they are asked under another name.
    const row = await read<GraphqlIssue | GraphqlPullRequest>(
      `${shared} state stateReason`,
      undefined,
      `${shared} pullState: state`
    )
    if (row === null) return null
    const labels = [...row.labels.nodes]
    let cursor = nextCursor(row.labels, undefined)
    while (cursor !== undefined) {
      const page = await read<Pick<GraphqlIssue, 'labels'>>(labelsField, cursor)
      if (page === null) return null
      labels.push(...page.labels.nodes)
      cursor = nextCursor(page.labels, cursor)
    }
    const found = {
      number: row.number,
      html_url: row.url,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
      title: row.title,
      body: row.body,
      state: row.__typename === 'Issue' ? row.state.toLowerCase() : row.pullState === 'OPEN' ? 'open' : 'closed',
      state_reason: row.__typename === 'Issue' ? row.stateReason : null,
      labels,
      milestone: row.milestone,
      assignees: row.assignees.nodes,
      user: row.author ? { login: restLogin(row.author) } : null
    }
    if (row.__typename === 'Issue') return found
    onPullRequest?.(found)
    return null
  }

  const readGraphqlComments = async (number: number, useProviderLogin: boolean): Promise<ForgeComment[]> => {
    const read = graphqlIssueReader(number, true)
    const comments: ForgeComment[] = []
    let cursor: string | undefined
    do {
      const row = await read<{ comments: GraphqlPage<GraphqlComment> }>(
        `comments(first: ${PAGE_SIZE}, after: $cursor) { nodes { body url createdAt author { login __typename } } ${GRAPHQL_PAGE} }`,
        cursor
      )
      if (row === null) throw noTask('listComments', String(number))
      comments.push(...row.comments.nodes.map((comment) => fromGraphqlComment(comment, useProviderLogin)))
      cursor = nextCursor(row.comments, cursor)
    } while (cursor !== undefined)
    return comments
  }

  /** The Issue's whole row, body included, as the vendor holds it now. */
  const readFullRow = (number: number): Promise<RestIssue> =>
    getJson<RestIssue>(`${base}/issues/${number}`, `Issue ${number}`)

  const milestones = (): Promise<RestMilestone[]> =>
    readPages<RestMilestone>(`${base}/milestones?state=all`, 'the milestones')

  const readMilestone = async (number: string): Promise<RestMilestone | null> => {
    try {
      return await getJson<RestMilestone>(`${base}/milestones/${number}`, `milestone ${number}`)
    } catch (err) {
      if (!isNotFound(err)) throw err
      // The collection uses the same permission and returns an empty list when readable.
      const visible = await getJson<RestMilestone[]>(
        `${base}/milestones?state=all&per_page=1`,
        'milestone access'
      ).catch((accessError: unknown) => {
        throw new Error(describe(accessError), { cause: err })
      })
      if (!Array.isArray(visible)) throw new Error('the response for milestone access is not a list', { cause: err })
      // The first answer stands: the list only proves that access was not what the 404 meant.
      return null
    }
  }

  const milestoneNumber = async (operation: TrackerOperation, title: string): Promise<number> => {
    const found = (await milestones()).find((m) => m.title === title)
    if (!found) throw new TrackerError(operation, `no group ${title}`)
    return found.number
  }

  const searchIssues = async (
    query: TaskQuery,
    text: string,
    enough?: (rows: RestIssue[]) => boolean
  ): Promise<RestIssue[]> => {
    // Keep user text inside a quoted phrase, separate from the search qualifiers.
    const quote = (value: string) => JSON.stringify(value)
    const terms = [`repo:${repository}`, 'is:issue', 'in:title,body,comments', quote(text)]
    if (query.state !== 'all') terms.push(`is:${query.state ?? 'open'}`)
    if (query.group !== undefined) terms.push(`milestone:${quote(query.group)}`)
    for (const label of query.labels ?? []) terms.push(`label:${quote(label)}`)
    const path = `search/issues?q=${encodeURIComponent(terms.join(' '))}&per_page=${PAGE_SIZE}`
    const rows = new Map<number, RestIssue>()
    let used = 0
    for (let page = 1; ; page++) {
      const out = await runBoundedAsync(runner, ['api', `${path}&page=${page}`], 'the Issue search', used)
      used += Buffer.byteLength(out, 'utf8')
      const result = JSON.parse(out) as IssueSearchPage
      if (
        result.incomplete_results !== false ||
        !Number.isInteger(result.total_count) ||
        result.total_count > 1000 ||
        !Array.isArray(result.items)
      ) {
        throw new Error('GitHub returned an incomplete Issue search')
      }
      for (const row of result.items) rows.set(row.number, row)
      const last = result.items.length < PAGE_SIZE || page * PAGE_SIZE >= result.total_count
      if (last || enough?.([...rows.values()])) return [...rows.values()]
    }
  }

  const labelCounts = async (prefix: string) => {
    const counts: LabelTaskCount[] = []
    let cursor: string | undefined
    let used = 0
    do {
      const args = [
        'api',
        'graphql',
        '--include',
        '-f',
        `query=query($owner: String!, $name: String!, $prefix: String, $cursor: String) {
          repository(owner: $owner, name: $name) {
            labels(first: ${PAGE_SIZE}, after: $cursor, query: $prefix) {
              nodes { name open: issues(states: OPEN) { totalCount } all: issues { totalCount } }
              ${GRAPHQL_PAGE}
            }
          }
        }`,
        '-f',
        `owner=${owner}`,
        '-f',
        `name=${name}`
      ]
      if (prefix) args.push('-f', `prefix=${prefix}`)
      if (cursor !== undefined) args.push('-f', `cursor=${cursor}`)
      const out = await runBoundedAsync(runner, args, 'the label counts', used)
      const body = forgeResponseBody(out)
      used += Buffer.byteLength(body, 'utf8')
      const result = JSON.parse(body) as {
        data?: { repository?: { labels: GraphqlPage<GraphqlLabelCount> } | null }
        errors?: unknown[]
      }
      const page = result.data?.repository?.labels
      if (result.errors?.length || !page) throw new Error('GitHub returned no complete label counts')
      for (const label of page.nodes) {
        if (!label.name.startsWith(prefix)) continue
        const open = label.open.totalCount
        const total = label.all.totalCount
        if (!Number.isInteger(open) || !Number.isInteger(total) || open < 0 || total < open) {
          throw new Error(`GitHub returned invalid Issue counts for ${label.name}`)
        }
        counts.push({ name: label.name, open, total })
      }
      cursor = nextCursor(page, cursor)
    } while (cursor !== undefined)
    return counts
  }

  return {
    getTask: (ref) =>
      guarded('getTask', async () => {
        const number = parseNumber(ref)
        if (number === null) return null
        let captured: string | null
        try {
          captured = readIssueBodyFromSnapshot(number, context)
        } catch (err) {
          if (err instanceof ForgeSnapshotIssueNotFoundError) return null
          throw err
        }
        const includeBody = captured === null
        const { onPullRequest } = options
        const report =
          onPullRequest && ((found: RestIssue) => onPullRequest(toTask({ ...found, body: captured ?? found.body })))
        const row = await readThroughEitherBudget(
          () => readRow(number, includeBody, true, report),
          () => readGraphqlRow(number, includeBody, report)
        )
        if (row === null) return null
        return toTask({ ...row, body: captured ?? row.body })
      }),

    listTasks: (query: TaskQuery = {}) =>
      guarded('listTasks', async () => {
        const wanted = query.labels ?? []
        const state = query.state ?? 'open'
        const matching = (found: RestIssue[]) =>
          found
            .filter((row) => !row.pull_request)
            .map(toTask)
            .filter((task) => state === 'all' || task.state === state)
            .filter((task) => query.group === undefined || task.group === query.group)
            .filter((task) => query.groupRef === undefined || task.groupRef === query.groupRef)
            // GitHub ignores case in label names, so a row it returned for `Demo` may carry `demo`.
            .filter((task) => {
              const carried = new Set(task.labels.map((name) => name.toLowerCase()))
              return wanted.every((name) => carried.has(name.toLowerCase()))
            })
        const { limit } = query
        const enough = limit === undefined ? undefined : (found: RestIssue[]) => matching(found).length >= limit
        if (query.groupRef !== undefined && groupNumber(query.groupRef) === null) {
          throw new Error(`no group ${query.groupRef}`)
        }
        const rows = async () => {
          if (query.text) return searchIssues(query, query.text, enough)
          const params = [`state=${state}`]
          if (wanted.length > 0) params.push(`labels=${wanted.map(encodeURIComponent).join(',')}`)
          if (query.groupRef !== undefined) {
            params.push(`milestone=${query.groupRef}`)
          } else if (query.group !== undefined) {
            const milestone = (await milestones()).find((m) => m.title === query.group)
            if (!milestone) return []
            params.push(`milestone=${milestone.number}`)
          }
          const extra = query.omitBody ? ['--include', '--jq', ROWS_WITHOUT_BODY] : ['--include']
          return readPages<RestIssue>(`${base}/issues?${params.join('&')}`, 'the Issues', enough, extra)
        }
        const found = matching(await rows()).slice(0, limit)
        return query.omitBody ? found.map((task) => ({ ...task, body: null })) : found
      }),

    createTask: (task: NewTask) =>
      guarded('createTask', async () => {
        const fields: Field[] = [{ name: 'title', value: task.title }]
        if (task.body) fields.push({ name: 'body', value: task.body })
        fields.push(...listFields('labels', task.labels ?? []), ...listFields('assignees', task.assignees ?? []))
        if (task.group != null) {
          fields.push({ name: 'milestone', value: String(await milestoneNumber('createTask', task.group)), raw: true })
        }
        return toTask(await write<RestIssue>('POST', `${base}/issues`, fields, 'the new Issue'))
      }),

    updateTask: (ref, update: TaskUpdate) =>
      guarded('updateTask', async () => {
        const number = parseNumber(ref)
        const current = number === null ? null : await readRow(number, false)
        if (number === null || current === null) throw noTask('updateTask', ref)
        const subject = `Issue ${number}`

        const patch: Field[] = []
        if (update.title !== undefined) patch.push({ name: 'title', value: update.title })
        if (update.body !== undefined) patch.push({ name: 'body', value: update.body ?? '' })
        if (update.state !== undefined) {
          patch.push({ name: 'state', value: update.state })
          if (update.state === 'closed' && update.closeReason) {
            patch.push({ name: 'state_reason', value: update.closeReason })
          }
        }
        if (update.group !== undefined && update.groupRef !== undefined) {
          throw new Error('name the group by `group` or by `groupRef`, not both')
        }
        if (update.groupRef !== undefined) {
          if (groupNumber(update.groupRef) === null) throw new Error(`no group ${update.groupRef}`)
          patch.push({ name: 'milestone', value: update.groupRef, raw: true })
        }
        if (update.group !== undefined) {
          patch.push({
            name: 'milestone',
            value: update.group === null ? 'null' : String(await milestoneNumber('updateTask', update.group)),
            raw: true
          })
        }

        const have = labelNames(current.labels)
        const labelKey = (name: string) => name.toLowerCase()
        const existingLabels = new Set(have.map(labelKey))
        const removedLabels = new Set(update.removeLabels?.map(labelKey))
        const additions = new Map(update.addLabels?.map((name) => [labelKey(name), name]))
        const replacement =
          update.labels === undefined
            ? null
            : new Map(
                update.labels.filter((name) => !removedLabels.has(labelKey(name))).map((name) => [labelKey(name), name])
              )
        const wanted = replacement === null ? additions : new Map([...replacement, ...additions])
        const haveAssignees = (current.assignees ?? []).flatMap((a) => (a.login ? [a.login] : []))
        const addLabels = [...wanted].filter(([key]) => !existingLabels.has(key)).map(([, name]) => name)
        const dropLabels = have.filter((name) => {
          const key = labelKey(name)
          return !wanted.has(key) && (replacement !== null || removedLabels.has(key))
        })
        const addAssignees = update.assignees?.filter((login) => !haveAssignees.includes(login)) ?? []
        const dropAssignees = update.assignees
          ? haveAssignees.filter((login) => !update.assignees?.includes(login))
          : []

        let latest: RestIssue | null = null
        if (patch.length > 0) latest = await write<RestIssue>('PATCH', `${base}/issues/${number}`, patch, subject)
        if (addLabels.length > 0)
          await write('POST', `${base}/issues/${number}/labels`, listFields('labels', addLabels), subject)
        for (const name of dropLabels) {
          await write('DELETE', `${base}/issues/${number}/labels/${encodeURIComponent(name)}`, [], subject)
        }
        if (addAssignees.length > 0) {
          await write('POST', `${base}/issues/${number}/assignees`, listFields('assignees', addAssignees), subject)
        }
        if (dropAssignees.length > 0) {
          await write('DELETE', `${base}/issues/${number}/assignees`, listFields('assignees', dropAssignees), subject)
        }
        const changedLists = addLabels.length + dropLabels.length + addAssignees.length + dropAssignees.length > 0
        if (latest === null || changedLists) latest = await readFullRow(number)
        return toTask(latest)
      }),

    listComments: (ref, options) =>
      guarded('listComments', async () => {
        const number = parseNumber(ref)
        if (number === null) throw noTask('listComments', ref)
        try {
          const comments = await readIssueCommentsAsync(number, `Issue ${number}`, runner, context, (rest) =>
            readThroughEitherBudget(
              rest,
              () => readGraphqlComments(number, options?.author === 'provider'),
              options?.fallbackOnThrottle
            )
          )
          return comments.map((c) => toComment({ ...c, author: c.author?.login ?? null }))
        } catch (err) {
          if (isNotFound(err)) throw noTask('listComments', ref)
          throw err
        }
      }),

    postComment: (ref, body) =>
      guarded('postComment', async () => {
        const number = parseNumber(ref)
        if (number === null) throw noTask('postComment', ref)
        try {
          const row = await write<RestComment>(
            'POST',
            `${base}/issues/${number}/comments`,
            [{ name: 'body', value: body }],
            `Issue ${number}`
          )
          return commentOf(row)
        } catch (err) {
          if (isNotFound(err)) throw noTask('postComment', ref)
          throw err
        }
      }),

    editComment: (ref, comment: CommentRef, body) =>
      guarded('editComment', async () => {
        const number = parseNumber(ref)
        if (number === null) throw noTask('editComment', ref)
        const id = parseNumber(comment)
        const missing = new TrackerError('editComment', `no comment ${comment} on task ${ref}`)
        if (id === null) throw missing
        const path = `${base}/issues/comments/${id}`
        try {
          const found = await getJson<RestComment>(path, `comment ${id}`)
          if (!found.issue_url?.endsWith(`/issues/${number}`)) throw missing
          return commentOf(await write<RestComment>('PATCH', path, [{ name: 'body', value: body }], `comment ${id}`))
        } catch (err) {
          if (isNotFound(err)) throw missing
          throw err
        }
      }),

    listLabels: () =>
      guarded('listLabels', async () => (await readPages<RestLabel>(`${base}/labels`, 'the labels')).map(toLabel)),

    ensureLabel: (label: NewLabel) =>
      guarded('ensureLabel', async () => {
        const path = `${base}/labels/${encodeURIComponent(label.name)}`
        try {
          return toLabel(await getJson<RestLabel>(path, `label ${label.name}`))
        } catch (err) {
          if (!isNotFound(err)) throw err
        }
        const fields: Field[] = [{ name: 'name', value: label.name }]
        if (label.color) fields.push({ name: 'color', value: label.color.replace(/^#/, '') })
        if (label.description) fields.push({ name: 'description', value: label.description })
        return toLabel(await write<RestLabel>('POST', `${base}/labels`, fields, `label ${label.name}`))
      }),

    countTasksByLabel: (prefix) => guarded('countTasksByLabel', () => labelCounts(prefix)),

    listLabelEvents: (ref) =>
      guarded('listLabelEvents', async () => {
        const number = parseNumber(ref)
        if (number === null || (await readRow(number, false)) === null) throw noTask('listLabelEvents', ref)
        const events = await readPages<TimelineEvent>(`${base}/issues/${number}/timeline`, `Issue ${number} timeline`)
        return events.flatMap((event): LabelEvent[] => {
          if (typeof event.event !== 'string') throw new Error('a timeline entry carries no event type')
          if (event.event !== 'labeled') return []
          if (typeof event.label?.name !== 'string') throw new Error('a labeling event carries no label name')
          return [{ label: event.label.name, actor: event.actor?.login ?? null, at: event.created_at ?? null }]
        })
      }),

    listMentions: (ref) =>
      guarded('listMentions', async () => {
        const number = parseNumber(ref)
        if (number === null || (await readRow(number, false)) === null) throw noTask('listMentions', ref)
        const own = `/repos/${repository}`.toLowerCase()
        const tasks = new Map<number, Task>()
        const subject = `Issue ${number} timeline`
        for (let page = 1; page <= MENTIONS_MAX_PAGES; page++) {
          const path = `${base}/issues/${number}/timeline?per_page=${PAGE_SIZE}&page=${page}`
          // Each page is held under the ceiling by itself: a long history must not add up to a refused read.
          const out = await runBoundedAsync(runner, ['api', path, '--include', '--jq', MENTION_ROWS], subject, 0)
          const body = forgeResponseBody(out)
          const headers = out.slice(0, out.length - body.length)
          const batch = JSON.parse(body) as MentionEvent[]
          if (!Array.isArray(batch)) throw new Error(`the response for ${subject} is not a list`)
          for (const { event, source } of batch) {
            const row = event === 'cross-referenced' ? source?.issue : undefined
            if (!row || row.pull_request || row.number === number) continue
            if (!row.repository_url?.toLowerCase().endsWith(own)) continue
            tasks.set(row.number, toTask(row))
          }
          if (batch.length < PAGE_SIZE || (headers !== '' && !/^link:.*rel="next"/im.test(headers))) {
            return [...tasks.values()]
          }
        }
        throw new Error(`${subject} did not end within ${MENTIONS_MAX_PAGES} pages`)
      }),

    listGroups: () => guarded('listGroups', async () => (await milestones()).map(toGroup)),

    getGroup: (ref) =>
      guarded('getGroup', async () => {
        const number = groupNumber(ref)
        const row = number === null ? null : await readMilestone(number)
        return row === null ? null : toGroup(row)
      }),

    createGroup: ({ title, description }) =>
      guarded('createGroup', async () =>
        toGroup(
          await write<RestMilestone>(
            'POST',
            `${base}/milestones`,
            groupFields({ title, description }),
            'the new milestone'
          )
        )
      ),

    updateGroup: (ref, update) =>
      guarded('updateGroup', async () => {
        const number = groupNumber(ref)
        if (number === null) throw new Error(`no group ${ref}`)
        const fields = groupFields(update)
        const row =
          fields.length === 0
            ? await readMilestone(number)
            : await write<RestMilestone>('PATCH', `${base}/milestones/${number}`, fields, `milestone ${number}`)
        if (row === null) throw new Error(`no group ${ref}`)
        return toGroup(row)
      }),

    deleteGroup: (ref) =>
      guarded('deleteGroup', async () => {
        const number = groupNumber(ref)
        if (number === null) throw new Error(`no group ${ref}`)
        await write('DELETE', `${base}/milestones/${number}`, [], `milestone ${number}`)
      }),

    authenticatedUser: () =>
      guarded('authenticatedUser', async () => {
        const login = (await getJson<{ login?: string }>('user', 'the authenticated user')).login
        if (!login) throw new Error('the response names no login')
        return login
      })
  }
}

function graphqlNotFound(body: string): boolean {
  try {
    const { errors } = JSON.parse(body) as { errors?: Array<{ type?: string }> }
    return Array.isArray(errors) && errors.length > 0 && errors.every((error) => error.type === 'NOT_FOUND')
  } catch {
    return false
  }
}

function toLabel(row: RestLabel): Label {
  return { name: row.name, color: row.color ?? null, description: row.description ? row.description : null }
}

/** A comment as the vendor answered it: its body and URL are the vendor's own, never rebuilt. */
function commentOf(row: RestComment): TaskComment {
  if (typeof row.html_url !== 'string' || typeof row.body !== 'string') {
    throw new Error('the comment response carries no body or URL')
  }
  return toComment({ body: row.body, url: row.html_url, author: row.user?.login ?? null, createdAt: row.created_at })
}
