import { afterAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FORGE_READ_CEILING_BYTES,
  FORGE_RESPONSE_HEADER_ALLOWANCE_BYTES,
  type ForgeRunner,
  readIssueBody,
  readIssueComments
} from '@harness/kernel/adapters/code-host/github/forge-read'
import { spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture.js'
import { TrackerError, type Tracker } from '../tracker'
import { runTrackerConformance } from '../tracker-conformance'
import { createGitHubTracker } from './github-tracker'

const REPO = 'acme/widgets'
const CREATED = '2026-10-18T09:00:00Z'
const UPDATED = '2026-10-18T10:00:00Z'

type FakeIssue = {
  number: number
  title: string
  body: string | null
  state: 'open' | 'closed'
  reason: string | null
  labels: string[]
  milestone: number | null
  assignees: string[]
  pull?: boolean
  createdAt?: string
  updatedAt?: string
  user?: string
}
type FakeComment = { id: number; issue: number; body: string; user: string; createdAt?: string }
type FakeMilestone = { number: number; title: string; state: 'open' | 'closed'; description?: string | null }
type FakeEvent = { event: string; label: { name: string }; actor: { login: string }; created_at: string }

export type Scripted = {
  runner: ForgeRunner
  calls: Array<{ args: string[]; maxBuffer: number }>
  issues: FakeIssue[]
  comments: FakeComment[]
  /** The requests of one kind, as `METHOD path`. */
  requests: () => string[]
}

type ScriptOptions = {
  repository?: string
  user?: string
  milestones?: FakeMilestone[]
  issues?: FakeIssue[]
  comments?: FakeComment[]
  now?: () => string
  /** Throws for the matching request instead of answering it. */
  fail?: (args: string[]) => Error | undefined
}

function httpError(status: number, text: string): Error {
  const message = `gh: ${text} (HTTP ${status})`
  return Object.assign(new Error(`Command failed: gh api\n${message}`), { stderr: message })
}

/** A stateful stand-in for the GitHub REST API behind `gh`, answering only requests that name its repository. */
export function scriptedGitHub(options: ScriptOptions = {}): Scripted {
  const repository = options.repository ?? REPO
  const milestones = options.milestones ?? []
  const labels = new Map<string, { name: string; color: string; description: string | null }>()
  const issues = options.issues ?? []
  const comments = options.comments ?? []
  const histories = new Map<number, FakeEvent[]>()
  const calls: Scripted['calls'] = []
  const now = options.now ?? (() => UPDATED)
  let nextIssue = Math.max(0, ...issues.map((i) => i.number)) + 1
  let nextComment = Math.max(1000, ...comments.map((c) => c.id)) + 1
  let nextMilestone = Math.max(0, ...milestones.map((m) => m.number)) + 1

  const ensureLabel = (name: string) => {
    if (!labels.has(name)) labels.set(name, { name, color: 'ededed', description: null })
  }
  for (const issue of issues) for (const name of issue.labels) ensureLabel(name)

  const record = (issue: FakeIssue, event: string, name: string) => {
    const events = histories.get(issue.number) ?? []
    events.push({ event, label: { name }, actor: { login: options.user ?? 'tester' }, created_at: now() })
    histories.set(issue.number, events)
  }
  const milestoneRow = (m: FakeMilestone) => ({
    ...m,
    description: m.description ?? null,
    html_url: `https://github.com/${repository}/milestone/${m.number}`
  })
  const issueRow = (i: FakeIssue) => {
    const milestone = milestones.find((m) => m.number === i.milestone)
    return {
      number: i.number,
      html_url: `https://github.com/${repository}/issues/${i.number}`,
      created_at: i.createdAt ?? CREATED,
      updated_at: i.updatedAt ?? UPDATED,
      title: i.title,
      body: i.body,
      state: i.state,
      state_reason: i.state === 'closed' ? i.reason : i.reason === null ? null : 'reopened',
      labels: i.labels.map((name) => ({ name })),
      milestone: milestone ? { title: milestone.title, number: milestone.number } : null,
      assignees: i.assignees.map((login) => ({ login })),
      user: { login: i.user ?? options.user ?? 'tester' },
      repository_url: `https://api.github.com/repos/${repository}`,
      ...(i.pull ? { pull_request: {} } : {})
    }
  }
  const commentRow = (c: FakeComment) => ({
    id: c.id,
    body: c.body,
    html_url: `https://github.com/${repository}/issues/${c.issue}#issuecomment-${c.id}`,
    issue_url: `https://api.github.com/repos/${repository}/issues/${c.issue}`,
    created_at: c.createdAt ?? CREATED,
    user: { login: c.user }
  })
  const page = <T>(rows: T[], query: URLSearchParams): T[] => {
    const per = Number(query.get('per_page') ?? 30)
    const at = Number(query.get('page') ?? 1)
    return rows.slice((at - 1) * per, at * per)
  }
  const issue = (n: string): FakeIssue => {
    const found = issues.find((i) => i.number === Number(n))
    if (!found) throw httpError(404, 'Not Found')
    return found
  }

  const answer = (args: string[]): unknown => {
    if (args[0] === 'issue') {
      const at = args.indexOf('--repo')
      if (at === -1 || args[at + 1] !== repository) throw new Error(`issue view without ${repository}: ${args}`)
      const found = issues.find((i) => i.number === Number(args[2]))
      if (!found)
        throw Object.assign(new Error('Could not resolve to an Issue'), { stderr: 'GraphQL: Could not resolve' })
      return { body: found.body }
    }
    let method = 'GET'
    let jq: string | undefined
    const fields: Record<string, string | string[] | null | number> = {}
    const rest: string[] = []
    for (let i = 1; i < args.length; i++) {
      const arg = args[i] as string
      if (arg === '-X') method = args[++i] as string
      else if (arg === '--jq') jq = args[++i]
      else if (arg === '-f' || arg === '-F') {
        const text = args[++i] as string
        const cut = text.indexOf('=')
        const name = text.slice(0, cut)
        const raw = arg === '-F'
        const value = text.slice(cut + 1)
        if (name.endsWith('[]')) {
          const list = (fields[name.slice(0, -2)] as string[] | undefined) ?? []
          fields[name.slice(0, -2)] = [...list, value]
        } else fields[name] = raw ? (value === 'null' ? null : Number(value)) : value
      } else rest.push(arg)
    }
    const [endpoint = '', queryText = ''] = (rest[0] ?? '').split('?')
    const query = new URLSearchParams(queryText)
    if (endpoint.includes('{owner}')) throw new Error(`unscoped request ${endpoint}`)
    if (endpoint === 'user') return { login: options.user ?? 'tester' }
    if (endpoint === 'graphql') {
      if (`${fields.owner}/${fields.name}` !== repository || !String(fields.query).includes('issues(states: OPEN)')) {
        throw new Error('unexpected GraphQL query')
      }
      const match = String(fields.prefix ?? '').toLowerCase()
      const found = [...labels.values()].filter(
        (label) => label.name.toLowerCase().includes(match) || label.description?.toLowerCase().includes(match)
      )
      const offset = Number(fields.cursor ?? 0)
      const nodes = found.slice(offset, offset + 100).map(({ name }) => {
        const tagged = issues.filter((i) => !i.pull && i.labels.includes(name))
        return {
          name,
          open: { totalCount: tagged.filter((i) => i.state === 'open').length },
          all: { totalCount: tagged.length }
        }
      })
      const hasNextPage = offset + 100 < found.length
      return {
        data: {
          repository: {
            labels: { nodes, pageInfo: { hasNextPage, endCursor: hasNextPage ? String(offset + 100) : null } }
          }
        }
      }
    }
    if (endpoint === 'search/issues') {
      const q = query.get('q') ?? ''
      expect(q).toContain(`repo:${repository} is:issue in:title,body,comments`)
      const phrase = JSON.parse(q.match(/in:title,body,comments ("(?:[^"\\]|\\.)*")/)?.[1] ?? '""').toLowerCase()
      // Deliberately return unfiltered state, group and labels to exercise the adapter's checks.
      const found = issues.filter((i) =>
        [i.title, i.body, ...comments.filter((c) => c.issue === i.number).map((c) => c.body)].some((text) =>
          text?.toLowerCase().includes(phrase)
        )
      )
      return { items: page(found, query).map(issueRow), incomplete_results: false, total_count: found.length }
    }
    const prefix = `repos/${repository}/`
    if (!endpoint.startsWith(prefix)) throw new Error(`request for another repository: ${endpoint}`)
    const path = endpoint.slice(prefix.length)
    const key = `${method} ${path}`
    let m: RegExpExecArray | null

    if (key === 'GET issues') {
      const state = query.get('state') ?? 'open'
      const wanted = (query.get('labels') ?? '').split(',').filter(Boolean)
      const rows = issues
        .filter((i) => state === 'all' || i.state === state)
        .filter((i) => !query.has('milestone') || i.milestone === Number(query.get('milestone')))
        .filter((i) => wanted.every((w) => i.labels.includes(decodeURIComponent(w))))
      return page(rows, query).map(issueRow)
    }
    if (key === 'POST issues') {
      const at = now()
      const made: FakeIssue = {
        number: nextIssue++,
        createdAt: at,
        updatedAt: at,
        title: String(fields.title),
        body: typeof fields.body === 'string' ? fields.body : null,
        state: 'open',
        reason: null,
        labels: (fields.labels as string[] | undefined) ?? [],
        milestone: typeof fields.milestone === 'number' ? fields.milestone : null,
        assignees: (fields.assignees as string[] | undefined) ?? []
      }
      for (const name of made.labels) {
        ensureLabel(name)
        record(made, 'labeled', name)
      }
      issues.push(made)
      return issueRow(made)
    }
    m = /^issues\/(\d+)$/.exec(path)
    if (m && method === 'GET') {
      const row: Record<string, unknown> = issueRow(issue(m[1] as string))
      if (jq === 'del(.body)') delete row.body
      return row
    }
    if (m && method === 'PATCH') {
      const target = issue(m[1] as string)
      if (typeof fields.title === 'string') target.title = fields.title
      if (typeof fields.body === 'string') target.body = fields.body === '' ? null : fields.body
      if (fields.state === 'open') {
        target.state = 'open'
        target.reason = target.reason === null ? null : 'reopened'
      }
      if (fields.state === 'closed') {
        target.state = 'closed'
        target.reason = typeof fields.state_reason === 'string' ? fields.state_reason : 'completed'
      }
      if ('milestone' in fields) {
        if (fields.milestone !== null && !milestones.some((x) => x.number === fields.milestone)) {
          throw httpError(422, 'Validation Failed')
        }
        target.milestone = fields.milestone as number | null
      }
      target.updatedAt = now()
      return issueRow(target)
    }
    m = /^issues\/(\d+)\/labels$/.exec(path)
    if (m && method === 'POST') {
      const target = issue(m[1] as string)
      for (const name of (fields.labels as string[]) ?? []) {
        ensureLabel(name)
        if (!target.labels.includes(name)) {
          target.labels.push(name)
          record(target, 'labeled', name)
        }
      }
      return target.labels.map((name) => ({ name }))
    }
    m = /^issues\/(\d+)\/labels\/(.+)$/.exec(path)
    if (m && method === 'DELETE') {
      const target = issue(m[1] as string)
      const name = decodeURIComponent(m[2] as string)
      if (!target.labels.includes(name)) throw httpError(404, 'Label does not exist')
      target.labels = target.labels.filter((l) => l !== name)
      record(target, 'unlabeled', name)
      return target.labels.map((l) => ({ name: l }))
    }
    m = /^issues\/(\d+)\/assignees$/.exec(path)
    if (m && (method === 'POST' || method === 'DELETE')) {
      const target = issue(m[1] as string)
      const logins = (fields.assignees as string[]) ?? []
      target.assignees =
        method === 'POST'
          ? [...target.assignees, ...logins.filter((l) => !target.assignees.includes(l))]
          : target.assignees.filter((l) => !logins.includes(l))
      return issueRow(target)
    }
    m = /^issues\/(\d+)\/comments$/.exec(path)
    if (m && method === 'GET') {
      issue(m[1] as string)
      return page(
        comments.filter((c) => c.issue === Number(m?.[1])),
        query
      ).map(commentRow)
    }
    if (m && method === 'POST') {
      const made: FakeComment = {
        id: nextComment++,
        issue: issue(m[1] as string).number,
        body: String(fields.body),
        createdAt: now(),
        user: options.user ?? 'tester'
      }
      comments.push(made)
      return commentRow(made)
    }
    m = /^issues\/comments\/(\d+)$/.exec(path)
    if (m) {
      const found = comments.find((c) => c.id === Number(m?.[1]))
      if (!found) throw httpError(404, 'Not Found')
      if (method === 'PATCH') found.body = String(fields.body)
      return commentRow(found)
    }
    m = /^issues\/(\d+)\/timeline$/.exec(path)
    if (m && method === 'GET') {
      // GitHub records a mention in a body or a comment as a `cross-referenced` event on the mentioned Issue.
      const number = issue(m[1] as string).number
      const mention = new RegExp(`#${number}(?!\\w)`)
      const mentions = issues
        .filter((i) =>
          [i.body ?? '', ...comments.filter((c) => c.issue === i.number).map((c) => c.body)].some((text) =>
            mention.test(text)
          )
        )
        .map((i) => ({ event: 'cross-referenced', source: { issue: issueRow(i) } }))
      return page<unknown>([...(histories.get(number) ?? []), ...mentions], query)
    }
    if (key === 'GET milestones') {
      return page(
        milestones.filter((x) => (query.get('state') === 'all' ? true : x.state === 'open')),
        query
      ).map(milestoneRow)
    }
    if (key === 'POST milestones') {
      if (milestones.some((m) => m.title === fields.title)) throw httpError(422, 'Duplicate milestone title')
      const made: FakeMilestone = {
        number: nextMilestone++,
        title: String(fields.title),
        description: String(fields.description ?? ''),
        state: fields.state === 'closed' ? 'closed' : 'open'
      }
      milestones.push(made)
      return milestoneRow(made)
    }
    m = /^milestones\/(\d+)$/.exec(path)
    if (m) {
      const at = milestones.findIndex((milestone) => milestone.number === Number(m?.[1]))
      const found = milestones[at]
      if (!found) throw httpError(404, 'Not Found')
      if (method === 'PATCH') {
        if (typeof fields.title === 'string') {
          if (milestones.some((other) => other !== found && other.title === fields.title)) {
            throw httpError(422, 'Duplicate milestone title')
          }
          found.title = fields.title
        }
        if (typeof fields.description === 'string') found.description = fields.description
        if (fields.state === 'open' || fields.state === 'closed') found.state = fields.state
      }
      if (method === 'DELETE') {
        milestones.splice(at, 1)
        for (const i of issues) if (i.milestone === found.number) i.milestone = null
        return null
      }
      return milestoneRow(found)
    }
    if (key === 'GET labels') return page([...labels.values()], query)
    m = /^labels\/(.+)$/.exec(path)
    if (m && method === 'GET') {
      const found = labels.get(decodeURIComponent(m[1] as string))
      if (!found) throw httpError(404, 'Not Found')
      return found
    }
    if (key === 'POST labels') {
      const name = String(fields.name)
      const made = {
        name,
        color: typeof fields.color === 'string' ? fields.color : 'ededed',
        description: typeof fields.description === 'string' ? fields.description : null
      }
      labels.set(name, made)
      return made
    }
    throw new Error(`the scripted GitHub has no answer for ${key}`)
  }

  const runner: ForgeRunner = (args, maxBuffer) => {
    calls.push({ args, maxBuffer })
    const refused = options.fail?.(args)
    if (refused) throw refused
    return JSON.stringify(answer(args))
  }
  const requests = () =>
    calls.map(({ args }) => {
      if (args[0] === 'issue') return `ISSUE ${args.join(' ')}`
      const at = args.indexOf('-X')
      return `${at === -1 ? 'GET' : args[at + 1]} ${args.find((a, i) => i > 0 && !a.startsWith('-') && args[i - 1] !== '-X' && args[i - 1] !== '--jq')}`
    })
  return { runner, calls, issues, comments, requests }
}

const issue = (over: Partial<FakeIssue> & { number: number }): FakeIssue => ({
  title: `Issue ${over.number}`,
  body: null,
  state: 'open',
  reason: null,
  labels: [],
  milestone: null,
  assignees: [],
  ...over
})

const tracker = (script: Scripted, env: NodeJS.ProcessEnv = {}): Tracker =>
  createGitHubTracker({ repository: REPO, runner: script.runner, env })

// The same cases the in-memory tracker passes, run over the scripted GitHub.
runTrackerConformance('GitHub Issues tracker', (now) =>
  tracker(scriptedGitHub({ now, milestones: [{ number: 3, title: 'Group one', state: 'open' }] }))
)
runTrackerConformance('GitHub Issues tracker with no milestones', (now) => tracker(scriptedGitHub({ now })))

describe('GitHub Issues tracker requests', () => {
  it('asks no page past a full one whose Link header names no next page', async () => {
    const script = scriptedGitHub({ issues: Array.from({ length: 200 }, (_, i) => issue({ number: i + 1 })) })
    const linked = async (args: string[], maxBuffer: number) => {
      const next = args[1]?.endsWith('&page=1') ? 'link: <https://api.github.com/x?page=2>; rel="next"\r\n' : ''
      return `HTTP/2.0 200 OK\r\ndate: today\r\n${next}\r\n${script.runner(args, maxBuffer)}`
    }
    expect(await createGitHubTracker({ repository: REPO, runner: linked }).listTasks()).toHaveLength(200)
    expect(script.requests()).toHaveLength(2)
  })

  it('moves a task by the number of one of two groups that share a title, reading no group list', async () => {
    const script = scriptedGitHub({
      issues: [issue({ number: 1, milestone: 3 })],
      milestones: [
        { number: 3, title: 'twin', state: 'open' },
        { number: 4, title: 'twin', state: 'open' }
      ]
    })
    expect((await tracker(script).updateTask('1', { groupRef: '4' })).groupRef).toBe('4')
    expect(script.requests()).toEqual(['GET repos/acme/widgets/issues/1', 'PATCH repos/acme/widgets/issues/1'])
  })

  it('drops what no mention needs in the timeline request itself, and keeps only this repository’s tasks', async () => {
    const row = (number: number, over: object = {}) => ({
      event: 'cross-referenced',
      source: {
        issue: {
          number,
          html_url: `https://github.com/${REPO}/issues/${number}`,
          created_at: CREATED,
          updated_at: UPDATED,
          title: `Issue ${number}`,
          body: 'See #1',
          state: 'closed',
          state_reason: 'duplicate',
          repository_url: `https://api.github.com/repos/${REPO}`,
          user: { login: 'ada' },
          labels: [],
          ...over
        }
      }
    })
    const calls: string[][] = []
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      runner: (args) => {
        calls.push(args)
        if (!args[1]?.includes('/timeline')) return JSON.stringify({ number: 1 })
        return JSON.stringify([
          row(2),
          row(2),
          row(3, { repository_url: 'https://api.github.com/repos/acme/other' }),
          row(4, { pull_request: {} }),
          { event: 'commented' }
        ])
      }
    })
    expect(await t.listMentions('1')).toMatchObject([
      { ref: '2', author: 'ada', closeReason: null, otherCloseReason: 'duplicate' }
    ])
    const timeline = calls[1] as string[]
    const filter = timeline[timeline.indexOf('--jq') + 1] as string
    const raw = [
      { event: 'commented', body: 'long', actor: {} },
      { ...row(2, { repository: { name: 'widgets' }, assignees: [] }), actor: {} }
    ]
    const jq = spawnSyncBudgeted('jq', ['-c', filter], { input: JSON.stringify(raw), encoding: 'utf8' })
    expect(jq.status, jq.stderr).toBe(0)
    const kept = JSON.parse(jq.stdout)
    expect(kept).toHaveLength(2)
    expect(kept[0]).toEqual({ event: 'commented', source: null })
    expect(kept[1].source.issue).toMatchObject({ number: 2, body: 'See #1', user: { login: 'ada' } })
    expect(kept[1].source.issue).not.toHaveProperty('repository')
  })

  it('lists the group of a reference, not the first group of its title', async () => {
    const script = scriptedGitHub({
      milestones: [
        { number: 3, title: 'Twin', state: 'closed' },
        { number: 4, title: 'Twin', state: 'open' }
      ],
      issues: [issue({ number: 1, milestone: 3 }), issue({ number: 2, milestone: 4 })]
    })
    const found = await tracker(script).listTasks({ groupRef: '4' })
    expect(found.map((task) => [task.ref, task.groupRef])).toEqual([['2', '4']])
    expect(script.requests()).toEqual([`GET repos/${REPO}/issues?state=open&milestone=4&per_page=100&page=1`])
  })

  it('creates a task with one request carrying its title, body, labels, assignees and milestone', async () => {
    const script = scriptedGitHub({ milestones: [{ number: 3, title: 'Group one', state: 'open' }] })
    const made = await tracker(script).createTask({
      title: 'T',
      body: 'B',
      labels: ['a', 'b'],
      assignees: ['me'],
      group: 'Group one'
    })
    expect(made).toMatchObject({ ref: '1', title: 'T', body: 'B', group: 'Group one', assignees: ['me'] })
    expect(script.requests()).toEqual([
      `GET repos/${REPO}/milestones?state=all&per_page=100&page=1`,
      `POST repos/${REPO}/issues`
    ])
    const post = script.calls[1]?.args.join(' ')
    expect(post).toContain('-f title=T -f body=B -f labels[]=a -f labels[]=b -f assignees[]=me -F milestone=3')
  })

  it('leaves the body it was sending out of a failed write', async () => {
    const failing = createGitHubTracker({
      repository: REPO,
      runner: async (args) => {
        throw new Error(`Command failed: gh ${args.join(' ')}`)
      }
    })
    const posting = failing.postComment('5', 'a long private pause body')
    await expect(posting).rejects.toThrow('body=(omitted)')
    await expect(posting).rejects.not.toThrow('a long private pause body')
  })

  it('updates title and body in one request, and clears a body with an empty one', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 5, body: 'old' })] })
    const changed = await tracker(script).updateTask('5', { title: 'New', body: null })
    expect(changed).toMatchObject({ title: 'New', body: null })
    expect(script.calls.at(-1)?.args).toEqual([
      'api',
      '-X',
      'PATCH',
      `repos/${REPO}/issues/5`,
      '-f',
      'title=New',
      '-f',
      'body='
    ])
  })

  it('adds and removes only the labels that differ', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 5, labels: ['keep', 'drop'] })] })
    const changed = await tracker(script).updateTask('5', { labels: ['keep', 'new'] })
    expect(changed.labels).toEqual(['keep', 'new'])
    expect(script.requests().filter((r) => r.includes('/labels'))).toEqual([
      `POST repos/${REPO}/issues/5/labels`,
      `DELETE repos/${REPO}/issues/5/labels/drop`
    ])
  })

  it('keeps a label and an assignee added between the Issue read and the patch', async () => {
    const row = issue({ number: 5, labels: ['Keep', 'Drop'] })
    const script = scriptedGitHub({
      issues: [row],
      fail: (args) => {
        if (args.includes('PATCH')) {
          row.labels.push('concurrent')
          row.assignees.push('new-person')
        }
        return undefined
      }
    })
    const changed = await tracker(script).updateTask('5', {
      body: 'New body',
      addLabels: ['keep', 'added'],
      removeLabels: ['drop']
    })
    expect(changed).toMatchObject({
      body: 'New body',
      labels: ['Keep', 'concurrent', 'added'],
      assignees: ['new-person']
    })
    expect(script.requests().filter((request) => request.includes('/labels'))).toEqual([
      `POST repos/${REPO}/issues/5/labels`,
      `DELETE repos/${REPO}/issues/5/labels/Drop`
    ])
  })

  it('adds and removes only the assignees that differ', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 5, assignees: ['x', 'y'] })] })
    const changed = await tracker(script).updateTask('5', { assignees: ['y', 'z'] })
    expect(changed.assignees).toEqual(['y', 'z'])
    expect(script.requests().filter((r) => r.includes('/assignees'))).toEqual([
      `POST repos/${REPO}/issues/5/assignees`,
      `DELETE repos/${REPO}/issues/5/assignees`
    ])
    expect(script.calls.find((c) => c.args.includes('DELETE'))?.args.slice(-2)).toEqual(['-f', 'assignees[]=x'])
  })

  it('closes with a vendor reason and reopens without one', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 5 })] })
    const t = tracker(script)
    const closed = await t.updateTask('5', { state: 'closed', closeReason: 'not_planned' })
    expect(closed).toMatchObject({ state: 'closed', closeReason: 'not_planned' })
    expect(script.calls.at(-1)?.args).toEqual([
      'api',
      '-X',
      'PATCH',
      `repos/${REPO}/issues/5`,
      '-f',
      'state=closed',
      '-f',
      'state_reason=not_planned'
    ])
    const reopened = await t.updateTask('5', { state: 'open', closeReason: 'completed' })
    expect(reopened).toMatchObject({ state: 'open', closeReason: null })
    expect(script.calls.at(-1)?.args.join(' ')).toBe(`api -X PATCH repos/${REPO}/issues/5 -f state=open`)
  })

  it('maps a close without a reason to what the vendor records', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 5 })] })
    const closed = await tracker(script).updateTask('5', { state: 'closed' })
    expect(closed).toMatchObject({ state: 'closed', closeReason: 'completed' })
  })

  it('attaches a group by milestone number and detaches it with null', async () => {
    const script = scriptedGitHub({
      milestones: [{ number: 4, title: 'Group one', state: 'open' }],
      issues: [issue({ number: 5 })]
    })
    const t = tracker(script)
    expect((await t.updateTask('5', { group: 'Group one' })).group).toBe('Group one')
    expect(script.calls.at(-1)?.args.slice(-2)).toEqual(['-F', 'milestone=4'])
    expect((await t.updateTask('5', { group: null })).group).toBeNull()
    expect(script.calls.at(-1)?.args.slice(-2)).toEqual(['-F', 'milestone=null'])
  })

  it('refuses an unlisted group before it writes anything', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 5, title: 'Keep' })] })
    const error = await tracker(script)
      .updateTask('5', { title: 'Lost', group: 'nope' })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TrackerError)
    expect(script.issues[0]?.title).toBe('Keep')
    expect(script.requests().some((r) => r.startsWith('PATCH'))).toBe(false)
  })

  it('lists tasks with the state and labels in the request, skipping pull requests', async () => {
    const script = scriptedGitHub({
      issues: [
        issue({ number: 1, labels: ['red'] }),
        issue({ number: 2, labels: ['red'], pull: true }),
        issue({ number: 3 })
      ]
    })
    const tasks = await tracker(script).listTasks({ labels: ['red'], state: 'all' })
    expect(tasks.map((t) => t.ref)).toEqual(['1'])
    expect(script.requests()).toEqual([`GET repos/${REPO}/issues?state=all&labels=red&per_page=100&page=1`])
  })

  it('walks every page of a list', async () => {
    const many = Array.from({ length: 205 }, (_, i) => issue({ number: i + 1 }))
    const script = scriptedGitHub({ issues: many })
    expect(await tracker(script).listTasks()).toHaveLength(205)
    expect(script.requests()).toHaveLength(3)
  })

  it('ensures a label with its colour and description once, and leaves an existing one alone', async () => {
    const script = scriptedGitHub()
    const t = tracker(script)
    const made = await t.ensureLabel({ name: 'a b', color: '#ff0000', description: 'D' })
    expect(made).toEqual({ name: 'a b', color: 'ff0000', description: 'D' })
    expect(script.requests()).toEqual([`GET repos/${REPO}/labels/a%20b`, `POST repos/${REPO}/labels`])
    const again = await t.ensureLabel({ name: 'a b', color: '000000' })
    expect(again.color).toBe('ff0000')
    expect(script.requests().filter((r) => r.startsWith('POST'))).toHaveLength(1)
  })

  it('lists groups from every milestone, open and closed', async () => {
    const script = scriptedGitHub({
      milestones: [
        { number: 1, title: 'One', state: 'open' },
        { number: 2, title: 'Two', state: 'closed' }
      ]
    })
    expect(await tracker(script).listGroups()).toEqual([
      { ref: '1', title: 'One', state: 'open', description: null, url: `https://github.com/${REPO}/milestone/1` },
      { ref: '2', title: 'Two', state: 'closed', description: null, url: `https://github.com/${REPO}/milestone/2` }
    ])
  })

  it('names the authenticated login from the vendor', async () => {
    expect(await tracker(scriptedGitHub({ user: 'octo' })).authenticatedUser()).toBe('octo')
  })

  it('sends every request to the one repository, with no default-repository placeholder', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 1, body: 'x' })], comments: [] })
    const t = tracker(script)
    await t.getTask('1')
    await t.listComments('1')
    await t.postComment('1', 'hi')
    await t.updateTask('1', { title: 'n' })
    for (const { args } of script.calls) {
      expect(args.join(' ')).not.toContain('{owner}')
      expect(args.join(' ')).toContain(REPO)
    }
  })

  it('refuses a repository that is not owner/name', () => {
    expect(() => createGitHubTracker({ repository: 'widgets' })).toThrow('owner/name')
  })
})

describe('GitHub Issues tracker reads', () => {
  it('confirms a milestone 404 against the collection and rejects when access is lost', async () => {
    let canRead = true
    const script = scriptedGitHub({
      milestones: [{ number: 1, title: 'A group', state: 'open' }],
      fail: (args) => (!canRead && args[1]?.includes('/milestones') ? httpError(404, 'Not Found') : undefined)
    })
    const t = tracker(script)
    expect(await t.getGroup('1')).toMatchObject({ title: 'A group' })
    expect(await t.getGroup('2')).toBeNull()
    canRead = false
    await expect(t.getGroup('1')).rejects.toMatchObject({
      operation: 'getGroup',
      message: expect.stringContaining('HTTP 404')
    })
    expect(script.requests().slice(-2)).toEqual([
      `GET repos/${REPO}/milestones/1`,
      `GET repos/${REPO}/milestones?state=all&per_page=1`
    ])
  })

  it('pages phrase search, and excludes pull requests from group lists, search and counts', async () => {
    const matching = Array.from({ length: 101 }, (_, index) =>
      issue({ number: index + 1, milestone: 1, title: 'Matching phrase', labels: ['tag'], pull: index === 0 })
    )
    const script = scriptedGitHub({
      milestones: [{ number: 1, title: 'A group', state: 'open' }],
      issues: matching
    })
    const t = tracker(script)
    const expected = matching.slice(1).map((row) => String(row.number))
    expect((await t.listTasks({ group: 'A group' })).map((task) => task.ref)).toEqual(expected)
    expect((await t.listTasks({ group: 'A group', text: 'Matching phrase' })).map((task) => task.ref)).toEqual(expected)
    expect(script.requests().filter((request) => request.startsWith('GET search/issues'))).toHaveLength(2)
    expect(await t.countTasksByLabel('tag')).toEqual([{ name: 'tag', open: 100, total: 100 }])
    await expect(t.listLabelEvents('1')).rejects.toMatchObject({ operation: 'listLabelEvents' })
  })

  it('pages GraphQL counts, filters names and never reads individual tasks', async () => {
    const script = scriptedGitHub({
      issues: [issue({ number: 1, labels: Array.from({ length: 101 }, (_, index) => `tag-${index}`) })]
    })
    const t = tracker(script)
    await t.ensureLabel({ name: 'other', description: 'tag-' })
    const before = script.calls.length
    const counts = await t.countTasksByLabel('tag-')
    expect(counts).toHaveLength(101)
    expect(counts).toContainEqual({ name: 'tag-100', open: 1, total: 1 })
    expect(script.requests().slice(before)).toEqual(['GET graphql', 'GET graphql'])
    expect(script.calls.at(-1)?.args).toContain('cursor=100')
  })

  it('rejects a refused group read, search, count or label history', async () => {
    const refuse = httpError(403, 'API rate limit exceeded')
    const t = tracker(
      scriptedGitHub({
        issues: [issue({ number: 1 })],
        fail: (args) =>
          args.some((arg) => /milestones\/1|search\/issues|graphql|\/timeline/.test(arg)) ? refuse : undefined
      })
    )
    await expect(t.getGroup('1')).rejects.toMatchObject({ operation: 'getGroup' })
    await expect(t.listTasks({ text: 'phrase' })).rejects.toMatchObject({ operation: 'listTasks' })
    await expect(t.countTasksByLabel('tag')).rejects.toMatchObject({ operation: 'countTasksByLabel' })
    await expect(t.listLabelEvents('1')).rejects.toMatchObject({ operation: 'listLabelEvents' })
  })

  it('rejects a later search or count page instead of returning partial data', async () => {
    const t = tracker(
      scriptedGitHub({
        issues: Array.from({ length: 101 }, (_, index) =>
          issue({ number: index + 1, title: 'Matching phrase', labels: [`tag-${index}`] })
        ),
        fail: (args) =>
          args.some((arg) => arg.endsWith('&page=2') || arg === 'cursor=100')
            ? httpError(503, 'Unavailable')
            : undefined
      })
    )
    await expect(t.listTasks({ text: 'Matching phrase' })).rejects.toMatchObject({ operation: 'listTasks' })
    await expect(t.countTasksByLabel('tag-')).rejects.toMatchObject({ operation: 'countTasksByLabel' })
  })

  it('pages a task timeline and keeps nullable fields on labeling events', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 1 })] })
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      runner: (args, maxBuffer) => {
        if (args[1]?.includes('/timeline')) {
          return JSON.stringify(
            args[1].endsWith('&page=1')
              ? Array.from({ length: 100 }, () => ({ event: 'unlabeled' }))
              : [{ event: 'labeled', label: { name: 'tag' }, actor: null }]
          )
        }
        return script.runner(args, maxBuffer)
      }
    })
    expect(await t.listLabelEvents('1')).toEqual([{ label: 'tag', actor: null, at: null }])
  })

  it('answers absent for a confirmed 404 and for a pull request, never for another failure', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 2, pull: true })] })
    const t = tracker(script)
    expect(await t.getTask('999')).toBeNull()
    expect(await t.getTask('2')).toBeNull()
    for (const [status, text] of [
      [401, 'Bad credentials'],
      [403, 'API rate limit exceeded'],
      [500, 'Server Error']
    ] as const) {
      const failing = tracker(scriptedGitHub({ fail: () => httpError(status, text) }))
      const error = await failing.getTask('1').catch((e: unknown) => e)
      expect(error).toBeInstanceOf(TrackerError)
      expect((error as TrackerError).operation).toBe('getTask')
      expect((error as TrackerError).message).toContain(`HTTP ${status}`)
    }
  })

  it('answers absent for a deleted Issue, never for a repository with Issues turned off', async () => {
    const deleted = tracker(scriptedGitHub({ fail: () => httpError(410, 'This issue was deleted') }))
    expect(await deleted.getTask('1')).toBeNull()
    const off = tracker(scriptedGitHub({ fail: () => httpError(410, 'Issues are disabled for this repo') }))
    await expect(off.getTask('1')).rejects.toThrow('HTTP 410')
  })

  it('throws, never lists nothing, when a list cannot be read or parsed', async () => {
    const down = await tracker(scriptedGitHub({ fail: () => new Error('network down') }))
      .listTasks()
      .catch((e: unknown) => e)
    expect(down).toBeInstanceOf(TrackerError)
    expect((down as TrackerError).operation).toBe('listTasks')
    const garbled: ForgeRunner = () => 'not json'
    const parse = await createGitHubTracker({ repository: REPO, runner: garbled, env: {} })
      .listLabels()
      .catch((e: unknown) => e)
    expect(parse).toBeInstanceOf(TrackerError)
    expect((parse as TrackerError).operation).toBe('listLabels')
  })

  it('reads the body and task in one bounded REST request, scoped to the repository', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 1, body: 'text\n' })] })
    const task = await createGitHubTracker({
      repository: REPO,
      env: {},
      runner: (args, maxBuffer) =>
        `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${script.runner(args, maxBuffer)}`
    }).getTask('1')
    expect(task?.body).toBe('text\n')
    expect(script.calls.map((c) => c.args)).toEqual([['api', `repos/${REPO}/issues/1`, '--include']])
    expect(
      script.calls.every((c) => c.maxBuffer === FORGE_READ_CEILING_BYTES + FORGE_RESPONSE_HEADER_ALLOWANCE_BYTES)
    ).toBe(true)
  })

  it('keeps a comment body byte for byte and the URL the vendor gave', async () => {
    const script = scriptedGitHub({ issues: [issue({ number: 1 })] })
    const t = tracker(script)
    const sent = '  keep\n\n  spacing \r\n\n'
    const posted = await t.postComment('1', sent)
    expect(posted.body).toBe(sent)
    expect(posted.url).toBe(`https://github.com/${REPO}/issues/1#issuecomment-${posted.ref}`)
    const [listed] = await t.listComments('1')
    expect(listed).toEqual({ ref: posted.ref, body: sent, url: posted.url, author: 'tester', createdAt: UPDATED })
    const edited = await t.editComment('1', posted.ref, 'edited\n')
    expect(edited).toMatchObject({ ref: posted.ref, body: 'edited\n', url: posted.url })
  })

  it('refuses to edit a comment that belongs to another task', async () => {
    const script = scriptedGitHub({
      issues: [issue({ number: 1 }), issue({ number: 2 })],
      comments: [{ id: 50, issue: 2, body: 'theirs', user: 'a' }]
    })
    const error = await tracker(script)
      .editComment('1', '50', 'x')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TrackerError)
    expect(script.comments[0]?.body).toBe('theirs')
  })

  it('pages comments, each once, in order', async () => {
    const comments = Array.from({ length: 250 }, (_, i) => ({ id: 2000 + i, issue: 1, body: `c${i}`, user: 'a' }))
    const script = scriptedGitHub({ issues: [issue({ number: 1 })], comments })
    const listed = await tracker(script).listComments('1')
    expect(listed.map((c) => c.body)).toEqual(comments.map((c) => c.body))
    expect(script.requests()).toEqual(
      [1, 2, 3].map((p) => `GET repos/${REPO}/issues/1/comments?per_page=100&page=${p}`)
    )
  })

  it('keeps the read ceiling and its explanation when a read overflows', async () => {
    const overflow = Object.assign(new Error('spawnSync gh ENOBUFS'), { code: 'ENOBUFS' })
    const script = scriptedGitHub({
      issues: [issue({ number: 1 })],
      fail: (args) => (args.some((a) => a.includes('/comments')) ? overflow : undefined)
    })
    const error = await tracker(script)
      .listComments('1')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TrackerError)
    expect((error as TrackerError).operation).toBe('listComments')
    expect((error as TrackerError).message).toContain('read ceiling (FORGE_READ_CEILING_BYTES)')
    expect(script.calls.at(-1)?.maxBuffer).toBe(FORGE_READ_CEILING_BYTES + FORGE_RESPONSE_HEADER_ALLOWANCE_BYTES)
  })

  it('reads a comment of a task that does not exist as a failure, not as an empty list', async () => {
    const script = scriptedGitHub()
    const error = await tracker(script)
      .listComments('999')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TrackerError)
    expect((error as TrackerError).operation).toBe('listComments')
  })
})

describe('GitHub Issues tracker request deadlines', () => {
  it('lets a timer fire while a request waits', async () => {
    let fired = false
    setTimeout(() => {
      fired = true
    }, 0)
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      runner: async () => {
        await Bun.sleep(15)
        expect(fired).toBe(true)
        return '{"login":"tester"}'
      }
    })
    expect(await t.authenticatedUser()).toBe('tester')
  })

  it('aborts the signal of an injected runner at the deadline', async () => {
    let stopped: AbortSignal | undefined
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      timeoutMs: 15,
      runner: (_args, _maxBuffer, signal) => {
        stopped = signal
        return new Promise<string>(() => {})
      }
    })
    await expect(t.authenticatedUser()).rejects.toMatchObject({ operation: 'authenticatedUser' })
    expect(stopped?.aborted).toBe(true)
  })

  it('reports a missing gh as before and keeps the child error as the cause', async () => {
    const missing = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      runner: async () => {
        throw missing
      }
    })
    const error = (await t.authenticatedUser().catch((err: unknown) => err)) as TrackerError
    expect(error.message).toContain('spawnSync gh ENOENT')
    expect(error.cause).toBe(missing)
  })

  it('names the operation when a request never answers and sends a timed-out write once', async () => {
    const calls: string[][] = []
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      timeoutMs: 15,
      runner: (args) => {
        calls.push(args)
        return new Promise<string>(() => {})
      }
    })
    for (const [operation, run] of [
      ['getTask', () => t.getTask('1')],
      ['postComment', () => t.postComment('1', 'sent once')]
    ] as const) {
      const err = await run().catch((error: unknown) => error)
      expect(err).toBeInstanceOf(TrackerError)
      expect(err).toMatchObject({ operation, message: expect.stringContaining('timed out after 15 ms') })
    }
    expect(calls.map((args) => args.includes('-X'))).toEqual([false, true])
  })
})

describe('GitHub Issues tracker budget fallback', () => {
  const page = <T>(nodes: T[], cursor: string | null = null) => ({
    nodes,
    pageInfo: { hasNextPage: cursor !== null, endCursor: cursor }
  })
  const graphql = (fields: object) =>
    JSON.stringify({ data: { repository: { issueOrPullRequest: { __typename: 'Issue', ...fields } } } })
  const limited = httpError(403, 'API rate limit exceeded')

  it('returns the same task through the GraphQL budget when REST refuses', async () => {
    const rest = scriptedGitHub({
      issues: [
        issue({
          number: 1,
          title: 'done',
          body: 'text\n',
          state: 'closed',
          reason: 'completed',
          labels: ['bug', 'review'],
          assignees: ['ada'],
          milestone: 5
        })
      ],
      milestones: [{ number: 5, title: 'Group', state: 'closed' }]
    })
    const expected = await tracker(rest).getTask('1')
    const calls: string[][] = []
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      runner: (args) => {
        calls.push(args)
        if (args[1] !== 'graphql') throw limited
        if (args.includes('cursor=next')) return graphql({ labels: page([{ name: 'review' }]) })
        return graphql({
          number: 1,
          url: `https://github.com/${REPO}/issues/1`,
          createdAt: CREATED,
          updatedAt: UPDATED,
          title: 'done',
          body: 'text\n',
          state: 'CLOSED',
          stateReason: 'COMPLETED',
          labels: page([{ name: 'bug' }], 'next'),
          milestone: { title: 'Group', number: 5 },
          assignees: { nodes: [{ login: 'ada' }] },
          author: { login: 'tester', __typename: 'User' }
        })
      }
    })
    expect(expected?.labels).toEqual(['bug', 'review'])
    expect(await t.getTask('1')).toEqual(expected)
    expect(calls.map((args) => args[1])).toEqual([`repos/${REPO}/issues/1`, 'graphql', 'graphql'])
    expect(calls[1]).toEqual(expect.arrayContaining(['owner=acme', 'name=widgets', 'number=1', '--include']))
  })

  it('starts the GraphQL comment walk at the first page when the REST budget runs out mid-read', async () => {
    const comment = (id: number) => ({
      body: `c${id}`,
      url: `https://github.com/${REPO}/issues/1#issuecomment-${id}`,
      createdAt: CREATED,
      author: { login: 'ada' }
    })
    const rows = Array.from({ length: 101 }, (_, i) => comment(i + 1))
    const restPage = rows
      .slice(0, 100)
      .map((row) => ({ body: row.body, html_url: row.url, user: row.author, created_at: row.createdAt }))
    const calls: Array<{ args: string[]; maxBuffer: number }> = []
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      runner: (args, maxBuffer) => {
        calls.push({ args, maxBuffer })
        if (args[1]?.endsWith('&page=1')) return JSON.stringify(restPage)
        if (args[1] !== 'graphql') throw limited
        return graphql({
          comments: args.includes('cursor=next') ? page(rows.slice(100)) : page(rows.slice(0, 100), 'next')
        })
      }
    })
    expect(await t.listComments('1')).toEqual(
      rows.map((row, i) => ({
        ref: String(i + 1),
        body: row.body,
        url: row.url,
        createdAt: row.createdAt,
        author: 'ada'
      }))
    )
    expect(calls.map(({ args }) => args[1])).toEqual([
      `repos/${REPO}/issues/1/comments?per_page=100&page=1`,
      `repos/${REPO}/issues/1/comments?per_page=100&page=2`,
      'graphql',
      'graphql'
    ])
    const whole = FORGE_READ_CEILING_BYTES + FORGE_RESPONSE_HEADER_ALLOWANCE_BYTES
    expect(calls[1]?.maxBuffer).toBe(whole - Buffer.byteLength(JSON.stringify(restPage)))
    expect(calls[2]?.maxBuffer).toBe(whole)
    expect(calls[3]?.maxBuffer).toBeLessThan(whole)
  })

  it('gives a GitHub App comment the same author through either budget', async () => {
    const url = `https://github.com/${REPO}/issues/1#issuecomment-1`
    const read = (runner: ForgeRunner) => createGitHubTracker({ repository: REPO, env: {}, runner }).listComments('1')
    const viaRest = await read(() =>
      JSON.stringify([
        { body: 'b', html_url: url, created_at: CREATED, user: { login: 'github-actions[bot]', type: 'Bot' } }
      ])
    )
    const graphqlReader: ForgeRunner = (args) => {
      if (args[1] !== 'graphql') throw limited
      expect(args.join(' ')).toContain('author { login __typename }')
      return graphql({
        comments: page([{ body: 'b', url, createdAt: CREATED, author: { login: 'github-actions', __typename: 'Bot' } }])
      })
    }
    const viaGraphql = await read(graphqlReader)
    expect(viaGraphql).toEqual(viaRest)
    expect(viaGraphql[0]?.author).toBe('github-actions[bot]')
    const provider = await createGitHubTracker({ repository: REPO, env: {}, runner: graphqlReader }).listComments('1', {
      author: 'provider'
    })
    expect(provider[0]?.author).toBe('github-actions')
  })

  it('keeps a secondary throttle off the other budget and never calls it a spent one', async () => {
    const throttled = httpError(403, 'You have exceeded a secondary rate limit')
    for (const first of [throttled, limited]) {
      const calls: string[][] = []
      const t = createGitHubTracker({
        repository: REPO,
        env: {},
        runner: (args) => {
          calls.push(args)
          throw args[1] === 'graphql' ? throttled : first
        }
      })
      for (const call of [() => t.getTask('1'), () => t.listComments('1')]) {
        const error = (await call().catch((err: unknown) => err)) as TrackerError
        expect(error.message).toContain('secondary rate limit')
        expect(error.message).not.toContain('both GitHub budgets')
      }
      expect(calls).toHaveLength(first === throttled ? 2 : 4)
    }
  })

  it('names both spent budgets and preserves the reset from each refusal', async () => {
    const rest = Object.assign(httpError(403, 'API rate limit exceeded'), {
      stdout: 'HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Reset: 1700000000\r\n\r\n{}'
    })
    const graph = Object.assign(new Error('GraphQL: API rate limit exceeded'), {
      stderr: 'GraphQL: API rate limit exceeded',
      stdout: 'HTTP/2.0 200 OK\nX-Ratelimit-Reset: 1700003600\n\n{}'
    })
    let requests = 0
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      runner: (args) => {
        requests++
        throw args[1] === 'graphql' ? graph : rest
      }
    })
    for (const call of [() => t.getTask('1'), () => t.listComments('1')]) {
      const error = await call().catch((err: unknown) => err)
      expect(error).toBeInstanceOf(TrackerError)
      expect((error as TrackerError).message).toContain('REST, resets at 22:13 UTC')
      expect((error as TrackerError).message).toContain('GraphQL, resets at 23:13 UTC')
    }
    expect(requests).toBe(4)
  })

  it('keeps a confirmed missing GitHub Issue distinct from a failure on the other budget', async () => {
    const missing = Object.assign(new Error('GraphQL: Could not resolve to an Issue or PullRequest'), {
      stdout: JSON.stringify({ data: { repository: { issueOrPullRequest: null } }, errors: [{ type: 'NOT_FOUND' }] })
    })
    const t = createGitHubTracker({
      repository: REPO,
      env: {},
      runner: (args) => {
        throw args[1] === 'graphql' ? missing : limited
      }
    })
    expect(await t.getTask('999')).toBeNull()
    await expect(t.listComments('999')).rejects.toMatchObject({ operation: 'listComments' })
  })
})

describe('GitHub Issues tracker and the CI snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'github-tracker-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  const snapshot = (name: string, files: Record<string, unknown>): string => {
    const dir = join(root, name)
    mkdirSync(dir)
    for (const [file, value] of Object.entries(files)) writeFileSync(join(dir, file), JSON.stringify(value))
    return dir
  }
  const complete = {
    'pull.json': { number: 9, state: 'OPEN', title: 'p', body: 'Closes #7', author: null, labels: [] },
    'pull-comments.json': { number: 9, comments: [] },
    'issue.json': { number: 7, state: 'OPEN', title: 't', body: 'snapshot body', author: null, labels: [] },
    'issue-comments.json': {
      number: 7,
      comments: [
        {
          body: 'snap\n',
          url: `https://github.com/${REPO}/issues/7#issuecomment-70`,
          author: { login: 'someone' },
          createdAt: UPDATED
        }
      ]
    }
  }
  const seeded = () =>
    scriptedGitHub({
      issues: [issue({ number: 7, body: 'live body' }), issue({ number: 8, body: 'live eight' })],
      comments: [{ id: 80, issue: 7, body: 'live comment', user: 'live' }]
    })
  const ci = (dir: string, repository?: string): NodeJS.ProcessEnv => ({
    GITHUB_ACTIONS: 'true',
    VINAYA_FORGE_SNAPSHOT_DIR: dir,
    ...(repository ? { GITHUB_REPOSITORY: repository } : {})
  })

  it('serves a body and comments from the snapshot of the same repository, in any letter case', async () => {
    const script = seeded()
    const t = tracker(script, ci(snapshot('same', complete), 'Acme/Widgets'))
    expect((await t.getTask('7'))?.body).toBe('snapshot body')
    expect(await t.listComments('7')).toEqual([
      {
        ref: '70',
        body: 'snap\n',
        url: `https://github.com/${REPO}/issues/7#issuecomment-70`,
        author: 'someone',
        createdAt: UPDATED
      }
    ])
    expect(script.requests()).toEqual([`GET repos/${REPO}/issues/7`])
  })

  it('reads comments live when an older snapshot lacks the posted time', async () => {
    const script = seeded()
    const old = {
      ...complete,
      'issue-comments.json': {
        number: 7,
        comments: complete['issue-comments.json'].comments.map(({ createdAt: _time, ...comment }) => comment)
      }
    }
    const t = tracker(script, ci(snapshot('legacy', old), REPO))
    expect(await t.listComments('7')).toMatchObject([{ body: 'live comment', createdAt: CREATED }])
    expect(script.requests()).toEqual([`GET repos/${REPO}/issues/7/comments?per_page=100&page=1`])
  })

  it('reads live for a number the snapshot was not written for', async () => {
    const script = seeded()
    const t = tracker(script, ci(snapshot('other-number', complete), REPO))
    expect((await t.getTask('8'))?.body).toBe('live eight')
  })

  it('reads live, not from the snapshot, when the snapshot is of another repository', async () => {
    const script = seeded()
    const t = tracker(script, ci(snapshot('other-repo', complete), 'elsewhere/place'))
    expect((await t.getTask('7'))?.body).toBe('live body')
    expect((await t.listComments('7')).map((c) => c.body)).toEqual(['live comment'])
  })

  it('fails when a snapshot is configured and its repository is unknown', async () => {
    const t = tracker(seeded(), ci(snapshot('unknown', complete)))
    for (const call of [() => t.getTask('7'), () => t.listComments('7')]) {
      const error = await call().catch((e: unknown) => e)
      expect(error).toBeInstanceOf(TrackerError)
      expect((error as TrackerError).message).toContain('GITHUB_REPOSITORY')
    }
  })

  it('fails on an incomplete snapshot instead of falling back to the forge', async () => {
    const script = seeded()
    const t = tracker(script, ci(snapshot('incomplete', { 'issue.json': complete['issue.json'] }), REPO))
    const error = await t.getTask('7').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TrackerError)
    expect((error as TrackerError).message).toContain('pull.json')
    expect(script.requests()).toEqual([])
  })

  it('uses the captured absence and refuses a missing task comment read without asking either budget', async () => {
    const script = seeded()
    const t = tracker(
      script,
      ci(snapshot('absent', { ...complete, 'issue.json': { number: 7, notFound: true } }), REPO)
    )
    expect(await t.getTask('7')).toBeNull()
    await expect(t.listComments('7')).rejects.toMatchObject({ operation: 'listComments' })
    expect(script.requests()).toEqual([])
  })

  it('ignores the snapshot outside CI', async () => {
    const t = tracker(seeded(), { VINAYA_FORGE_SNAPSHOT_DIR: snapshot('local', complete), GITHUB_REPOSITORY: REPO })
    expect((await t.getTask('7'))?.body).toBe('live body')
  })
})

describe('the shared readers keep their default behaviour', () => {
  it('sends an unscoped body read exactly as before', () => {
    const calls: string[][] = []
    const runner: ForgeRunner = (args) => {
      calls.push(args)
      return JSON.stringify({ body: 'b' })
    }
    expect(readIssueBody(3, 'Issue 3', runner)).toBe('b')
    expect(calls).toEqual([['issue', 'view', '3', '--json', 'body']])
  })

  it('sends an unscoped comment read through the default-repository placeholder as before', () => {
    const calls: string[][] = []
    const runner: ForgeRunner = (args) => {
      calls.push(args)
      return '[]'
    }
    expect(readIssueComments(3, 'Issue 3', runner)).toEqual([])
    expect(calls).toEqual([['api', 'repos/{owner}/{repo}/issues/3/comments?per_page=100&page=1']])
  })

  it('points both readers at a named repository', () => {
    const calls: string[][] = []
    const runner: ForgeRunner = (args) => {
      calls.push(args)
      return args[0] === 'issue' ? JSON.stringify({ body: 'b' }) : '[]'
    }
    readIssueBody(3, 'Issue 3', runner, { repository: REPO, env: {} })
    readIssueComments(3, 'Issue 3', runner, { repository: REPO, env: {} })
    expect(calls).toEqual([
      ['issue', 'view', '3', '--json', 'body', '--repo', REPO],
      ['api', `repos/${REPO}/issues/3/comments?per_page=100&page=1`]
    ])
  })
})
