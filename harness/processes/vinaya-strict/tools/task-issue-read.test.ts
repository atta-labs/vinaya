import { describe, expect, it } from 'bun:test'
import { ghNamedRepository, readTaskIssue, RETRY_WAITS_MS, type TaskIssue } from './task-issue-read'

const ROW = {
  number: 7,
  state: 'open',
  title: 't',
  body: 'b',
  labels: [{ name: 'bug' }],
  milestone: { number: 4, title: 'Group' },
  html_url: 'https://github.com/o/r/issues/7',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z'
}
const ISSUE: TaskIssue = {
  number: 7,
  state: 'OPEN',
  body: 'b',
  labels: [{ name: 'bug' }],
  milestone: { number: 4, title: 'Group' }
}
const CONNECTION = 'Get "https://api.github.com/repos/o/r/issues/7": dial tcp: lookup api.github.com: i/o timeout\n'
const MISSING = 'gh: Not Found (HTTP 404)\n'

/** A failed `gh` call as `execFile` raises it: a message, and what `gh` printed on its error stream. */
const failed = (stderr: string) => Object.assign(new Error('Command failed: gh api'), { stderr })

/** A fake `gh` under the real GitHub tracker, answering each call from the script in order. */
function setup(answers: Array<string | Error>) {
  const calls: string[][] = []
  const waits: number[] = []
  const cache = new Map<string, TaskIssue>()
  const run = async (args: string[]) => {
    const answer = answers[Math.min(calls.length, answers.length - 1)] as string | Error
    calls.push(args)
    if (answer instanceof Error) throw answer
    return answer
  }
  return { calls, waits, deps: { run, sleep: async (ms: number) => void waits.push(ms), cache } }
}

describe('readTaskIssue', () => {
  it('reads state, description, labels and group with one request', async () => {
    const t = setup([JSON.stringify(ROW)])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'read', issue: ISSUE })
    expect(t.calls).toEqual([['api', 'repos/o/r/issues/7', '--include']])
  })

  it('answers in upper case for a closed task, and with no group or description when it has neither', async () => {
    const t = setup([JSON.stringify({ ...ROW, state: 'closed', body: null, milestone: null })])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({
      outcome: 'read',
      issue: { ...ISSUE, state: 'CLOSED', body: '', milestone: null }
    })
  })

  it('answers for a pull request number from the same single request', async () => {
    const t = setup([JSON.stringify({ ...ROW, state: 'closed', pull_request: {} })])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'read', issue: { ...ISSUE, state: 'CLOSED' } })
    expect(t.calls).toHaveLength(1)
  })

  it('answers for a pull request number also when only the GraphQL budget is left', async () => {
    const spent = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)\n'
    const pullRequest = {
      __typename: 'PullRequest',
      body: 'b',
      pullState: 'MERGED',
      milestone: { number: 4, title: 'Group' },
      labels: { nodes: [{ name: 'bug' }] }
    }
    const answer = JSON.stringify({ data: { repository: { issueOrPullRequest: pullRequest } } })
    const t = setup([failed(spent), answer])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'read', issue: { ...ISSUE, state: 'CLOSED' } })
    expect(t.calls).toHaveLength(2)
    const query = t.calls[1]?.find((arg) => arg.startsWith('query=')) ?? ''
    expect(query).toContain('... on PullRequest {')
    expect(query).toContain('pullState: state')
  })

  it('reads after a dropped connection is answered', async () => {
    const t = setup([failed(CONNECTION), JSON.stringify(ROW)])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'read', issue: ISSUE })
    expect(t.waits).toEqual([10_000])
    expect(t.calls).toHaveLength(2)
  })

  it('fails after the three waits when the connection failure persists, keeping gh stderr verbatim', async () => {
    const t = setup([failed(CONNECTION)])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'failed', error: CONNECTION })
    expect(t.waits).toEqual([...RETRY_WAITS_MS])
    expect(t.waits).toEqual([10_000, 30_000, 60_000])
    expect(t.calls).toHaveLength(4)
  })

  it('fails at once, with no wait, on any other failure', async () => {
    const text = 'gh: Bad credentials (HTTP 401)\n'
    const t = setup([failed(text)])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'failed', error: text })
    expect(t.waits).toEqual([])
    expect(t.calls).toHaveLength(1)
  })

  it('fails at once on a bare timeout line that names no GitHub host', async () => {
    const t = setup([failed('dial tcp: i/o timeout')])
    expect((await readTaskIssue(7, 'o/r', t.deps)).outcome).toBe('failed')
    expect(t.waits).toEqual([])
  })

  it('reports a task as missing once the repository is shown readable: two requests, no wait', async () => {
    const t = setup([failed(MISSING), '[]'])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'missing' })
    expect(t.waits).toEqual([])
    expect(t.calls).toEqual([
      ['api', 'repos/o/r/issues/7', '--include'],
      ['api', 'repos/o/r/issues?per_page=1']
    ])
  })

  it('fails, with the host error, when the repository cannot be seen: two requests, never missing', async () => {
    const t = setup([failed(MISSING), failed(MISSING)])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'failed', error: MISSING })
    expect(t.waits).toEqual([])
    expect(t.calls).toHaveLength(2)
  })

  it('fails when the further request is refused', async () => {
    const refused = 'gh: Resource not accessible by personal access token (HTTP 403)\n'
    const t = setup([failed(MISSING), failed(refused)])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'failed', error: refused })
  })

  it('tries the whole read again when the further request loses its connection', async () => {
    const t = setup([failed(MISSING), failed(CONNECTION), failed(MISSING), '[]'])
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'missing' })
    expect(t.waits).toEqual([10_000])
    expect(t.calls).toHaveLength(4)
  })

  it('fails when gh prints output that is not JSON', async () => {
    const t = setup(['not json'])
    const read = await readTaskIssue(7, 'o/r', t.deps)
    expect(read.outcome).toBe('failed')
    expect(read.outcome === 'failed' && read.error).toStartWith('gh printed output that is not JSON: ')
  })

  it('does not remember a failed or a missing read: the next one asks again', async () => {
    const t = setup([failed('gh: Bad credentials (HTTP 401)'), failed(MISSING), '[]', JSON.stringify(ROW)])
    expect((await readTaskIssue(7, 'o/r', t.deps)).outcome).toBe('failed')
    expect((await readTaskIssue(7, 'o/r', t.deps)).outcome).toBe('missing')
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'read', issue: ISSUE })
    expect(t.calls).toHaveLength(4)
  })

  it('remembers a successful read', async () => {
    const t = setup([JSON.stringify(ROW)])
    await readTaskIssue(7, 'o/r', t.deps)
    expect(await readTaskIssue(7, 'o/r', t.deps)).toEqual({ outcome: 'read', issue: ISSUE })
    expect(t.calls).toHaveLength(1)
  })

  it('makes one attempt only when retry is off', async () => {
    const t = setup([failed(CONNECTION)])
    expect((await readTaskIssue(7, 'o/r', { ...t.deps, retry: false })).outcome).toBe('failed')
    expect(t.waits).toEqual([])
    expect(t.calls).toHaveLength(1)
  })
})

describe('ghNamedRepository', () => {
  it('hands a host named in GH_REPO on to gh, over one already set', () => {
    const env: NodeJS.ProcessEnv = { GH_REPO: 'github.example.com/o/r', GH_HOST: 'github.com' }
    expect(ghNamedRepository(env)).toEqual({ owner: 'o', repo: 'r' })
    expect(env.GH_HOST).toBe('github.example.com')
  })

  it('leaves the host alone when GH_REPO names none', () => {
    const env: NodeJS.ProcessEnv = { GH_REPO: 'o/r' }
    expect(ghNamedRepository(env)).toEqual({ owner: 'o', repo: 'r' })
    expect(env.GH_HOST).toBeUndefined()
  })
})
