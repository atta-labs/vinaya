import {
  type ForgeReadContext,
  type ForgeRunner,
  ghRunner,
  normalizeRepository,
  readIssueBody,
  readIssueComments,
  runBounded
} from '@harness/kernel/adapters/code-host/github/forge-read'
import {
  type CommentRef,
  type Group,
  type Label,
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
  runner?: ForgeRunner
  /** The environment the snapshot rule reads. Defaults to the process's own. */
  env?: NodeJS.ProcessEnv
}

const PAGE_SIZE = 100

type RestIssue = {
  number: number
  title?: string | null
  body?: string | null
  state?: string
  state_reason?: string | null
  labels?: Array<string | { name?: string }> | null
  milestone?: { title?: string } | null
  assignees?: Array<{ login?: string }> | null
  pull_request?: unknown
}

type RestComment = {
  id?: number
  body?: string | null
  html_url?: string
  issue_url?: string
  user?: { login?: string } | null
}

type RestMilestone = { number: number; title: string; state: string }
type RestLabel = { name: string; color?: string | null; description?: string | null }

/** A request field: `raw` sends a number, `true`, `false` or `null` as itself instead of as text. */
type Field = { name: string; value: string; raw?: boolean }

function stderrOf(err: unknown): string {
  const stderr = (err as { stderr?: Buffer | string } | null)?.stderr
  return typeof stderr === 'string' ? stderr : (stderr?.toString() ?? '')
}

/** What went wrong, in words: the error's message with whatever `gh` printed to stderr. */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  const detail = stderrOf(err).trim()
  return detail && !message.includes(detail) ? `${message} (${detail})` : message
}

/** True only for an HTTP 404 answer — the one response that confirms a thing does not exist. */
function isNotFound(err: unknown): boolean {
  return /\(HTTP 404\)/.test(`${err instanceof Error ? err.message : ''}\n${stderrOf(err)}`)
}

function parseNumber(value: string): number | null {
  return /^[1-9]\d*$/.test(value) ? Number(value) : null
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
    title: row.title ?? '',
    body: row.body ? row.body : null,
    state: row.state,
    closeReason: closed ? closeReasonOf(row.state_reason) : null,
    labels: labelNames(row.labels),
    group: row.milestone?.title ?? null,
    assignees: (row.assignees ?? []).flatMap((a) => (a.login ? [a.login] : []))
  }
}

/** The comment's numeric id: GitHub writes it after `#issuecomment-` in the comment's own URL. */
function commentIdFromUrl(url: string): string {
  const id = /#issuecomment-(\d+)$/.exec(url)?.[1]
  if (!id) throw new Error(`the comment URL ${JSON.stringify(url)} carries no comment id`)
  return id
}

function toComment(row: { body: string; url: string; author: string | null }): TaskComment {
  return { ref: commentIdFromUrl(row.url), body: row.body, url: row.url, author: row.author }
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
  const runner = options.runner ?? ghRunner
  const context: ForgeReadContext = { repository, env: options.env }
  const base = `repos/${repository}`

  const getJson = <T>(path: string, subject: string, extra: string[] = []): T =>
    JSON.parse(runBounded(runner, ['api', path, ...extra], subject, 0)) as T

  const write = <T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, fields: Field[], subject: string): T => {
    const out = runBounded(runner, ['api', '-X', method, path, ...fieldArgs(fields)], subject, 0)
    return (out.trim() === '' ? null : JSON.parse(out)) as T
  }

  /** Every row of a list endpoint, page by page, held under the read ceiling. */
  const readPages = <T>(path: string, subject: string): T[] => {
    const rows: T[] = []
    let used = 0
    for (let page = 1; ; page++) {
      const out = runBounded(
        runner,
        ['api', `${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE_SIZE}&page=${page}`],
        subject,
        used
      )
      used += Buffer.byteLength(out, 'utf8')
      const batch = JSON.parse(out) as T[]
      if (!Array.isArray(batch)) throw new Error(`the response for ${subject} is not a list`)
      rows.push(...batch)
      if (batch.length < PAGE_SIZE) return rows
    }
  }

  const guarded = async <T>(operation: TrackerOperation, run: () => T): Promise<T> => {
    try {
      return run()
    } catch (err) {
      throw err instanceof TrackerError ? err : new TrackerError(operation, describe(err), { cause: err })
    }
  }

  const noTask = (operation: TrackerOperation, ref: TaskRef) => new TrackerError(operation, `no task ${ref}`)

  /** The Issue's row without its body, or `null` for a confirmed 404 or a pull request. */
  const readRow = (number: number): RestIssue | null => {
    try {
      const row = getJson<RestIssue>(`${base}/issues/${number}`, `Issue ${number}`, ['--jq', 'del(.body)'])
      return row.pull_request ? null : row
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  /** The Issue's whole row, body included, as the vendor holds it now. */
  const readFullRow = (number: number): RestIssue => getJson<RestIssue>(`${base}/issues/${number}`, `Issue ${number}`)

  const milestones = (): RestMilestone[] => readPages<RestMilestone>(`${base}/milestones?state=all`, 'the milestones')

  const milestoneNumber = (operation: TrackerOperation, title: string): number => {
    const found = milestones().find((m) => m.title === title)
    if (!found) throw new TrackerError(operation, `no group ${title}`)
    return found.number
  }

  return {
    getTask: (ref) =>
      guarded('getTask', () => {
        const number = parseNumber(ref)
        if (number === null) return null
        const row = readRow(number)
        if (row === null) return null
        const body = readIssueBody(number, `Issue ${number}`, runner, context)
        return toTask({ ...row, body })
      }),

    listTasks: (query: TaskQuery = {}) =>
      guarded('listTasks', () => {
        const wanted = query.labels ?? []
        const params = [`state=${query.state ?? 'open'}`]
        if (wanted.length > 0) params.push(`labels=${wanted.map(encodeURIComponent).join(',')}`)
        return readPages<RestIssue>(`${base}/issues?${params.join('&')}`, 'the Issues')
          .filter((row) => !row.pull_request)
          .map(toTask)
          .filter((task) => wanted.every((name) => task.labels.includes(name)))
      }),

    createTask: (task: NewTask) =>
      guarded('createTask', () => {
        const fields: Field[] = [{ name: 'title', value: task.title }]
        if (task.body) fields.push({ name: 'body', value: task.body })
        fields.push(...listFields('labels', task.labels ?? []), ...listFields('assignees', task.assignees ?? []))
        if (task.group != null) {
          fields.push({ name: 'milestone', value: String(milestoneNumber('createTask', task.group)), raw: true })
        }
        return toTask(write<RestIssue>('POST', `${base}/issues`, fields, 'the new Issue'))
      }),

    updateTask: (ref, update: TaskUpdate) =>
      guarded('updateTask', () => {
        const number = parseNumber(ref)
        const current = number === null ? null : readRow(number)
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
        if (update.group !== undefined) {
          patch.push({
            name: 'milestone',
            value: update.group === null ? 'null' : String(milestoneNumber('updateTask', update.group)),
            raw: true
          })
        }

        const have = labelNames(current.labels)
        const haveAssignees = (current.assignees ?? []).flatMap((a) => (a.login ? [a.login] : []))
        const addLabels = update.labels?.filter((name) => !have.includes(name)) ?? []
        const dropLabels = update.labels ? have.filter((name) => !update.labels?.includes(name)) : []
        const addAssignees = update.assignees?.filter((login) => !haveAssignees.includes(login)) ?? []
        const dropAssignees = update.assignees
          ? haveAssignees.filter((login) => !update.assignees?.includes(login))
          : []

        let latest: RestIssue | null = null
        if (patch.length > 0) latest = write<RestIssue>('PATCH', `${base}/issues/${number}`, patch, subject)
        if (addLabels.length > 0)
          write('POST', `${base}/issues/${number}/labels`, listFields('labels', addLabels), subject)
        for (const name of dropLabels) {
          write('DELETE', `${base}/issues/${number}/labels/${encodeURIComponent(name)}`, [], subject)
        }
        if (addAssignees.length > 0) {
          write('POST', `${base}/issues/${number}/assignees`, listFields('assignees', addAssignees), subject)
        }
        if (dropAssignees.length > 0) {
          write('DELETE', `${base}/issues/${number}/assignees`, listFields('assignees', dropAssignees), subject)
        }
        const changedLists = addLabels.length + dropLabels.length + addAssignees.length + dropAssignees.length > 0
        if (latest === null || changedLists) latest = readFullRow(number)
        return toTask(latest)
      }),

    listComments: (ref) =>
      guarded('listComments', () => {
        const number = parseNumber(ref)
        if (number === null) throw noTask('listComments', ref)
        try {
          return readIssueComments(number, `Issue ${number}`, runner, context).map((c) =>
            toComment({ body: c.body, url: c.url, author: c.author?.login ?? null })
          )
        } catch (err) {
          if (isNotFound(err)) throw noTask('listComments', ref)
          throw err
        }
      }),

    postComment: (ref, body) =>
      guarded('postComment', () => {
        const number = parseNumber(ref)
        if (number === null) throw noTask('postComment', ref)
        try {
          const row = write<RestComment>(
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
      guarded('editComment', () => {
        const number = parseNumber(ref)
        if (number === null) throw noTask('editComment', ref)
        const id = parseNumber(comment)
        const missing = new TrackerError('editComment', `no comment ${comment} on task ${ref}`)
        if (id === null) throw missing
        const path = `${base}/issues/comments/${id}`
        try {
          const found = getJson<RestComment>(path, `comment ${id}`)
          if (!found.issue_url?.endsWith(`/issues/${number}`)) throw missing
          return commentOf(write<RestComment>('PATCH', path, [{ name: 'body', value: body }], `comment ${id}`))
        } catch (err) {
          if (isNotFound(err)) throw missing
          throw err
        }
      }),

    listLabels: () => guarded('listLabels', () => readPages<RestLabel>(`${base}/labels`, 'the labels').map(toLabel)),

    ensureLabel: (label: NewLabel) =>
      guarded('ensureLabel', () => {
        const path = `${base}/labels/${encodeURIComponent(label.name)}`
        try {
          return toLabel(getJson<RestLabel>(path, `label ${label.name}`))
        } catch (err) {
          if (!isNotFound(err)) throw err
        }
        const fields: Field[] = [{ name: 'name', value: label.name }]
        if (label.color) fields.push({ name: 'color', value: label.color.replace(/^#/, '') })
        if (label.description) fields.push({ name: 'description', value: label.description })
        return toLabel(write<RestLabel>('POST', `${base}/labels`, fields, `label ${label.name}`))
      }),

    listGroups: () =>
      guarded('listGroups', () =>
        milestones().map((m): Group => ({ title: m.title, state: m.state === 'closed' ? 'closed' : 'open' }))
      ),

    authenticatedUser: () =>
      guarded('authenticatedUser', () => {
        const login = getJson<{ login?: string }>('user', 'the authenticated user').login
        if (!login) throw new Error('the response names no login')
        return login
      })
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
  return toComment({ body: row.body, url: row.html_url, author: row.user?.login ?? null })
}
