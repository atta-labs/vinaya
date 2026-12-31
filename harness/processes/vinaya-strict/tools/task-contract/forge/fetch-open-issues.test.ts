import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repositoryTrackerWithToken } from './task-tracker'
import { describe, expect, it } from 'bun:test'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { TrackerError } from '@harness/kernel/adapters/tracker/tracker'
import { createTrancheTrackerMock } from '../../test-support/mock-gh'
import { fetchOpenIssuesByLabel, readOpenIssuesByLabel } from './fetch-open-issues'

const SLUGS: [string, string] = ['vinaya-engine-v1', 'vinaya-cli-v1']
const TOKEN = 'fixture-token-value-123'
const read = (tracker?: ReturnType<typeof createMemoryTracker>) =>
  readOpenIssuesByLabel(SLUGS, 'acme', 'widgets', TOKEN, tracker)

describe('readOpenIssuesByLabel', () => {
  it('handles no slugs without contacting the tracker', async () => {
    const tracker = createTrancheTrackerMock()
    expect(await readOpenIssuesByLabel([], 'acme', 'widgets', '', tracker)).toEqual({ ok: true, issues: new Map() })
    expect(tracker.listTasks).not.toHaveBeenCalled()
  })

  it('keeps the no-credentials answer', async () => {
    expect(await readOpenIssuesByLabel(SLUGS, 'acme', 'widgets', '')).toEqual({ ok: false, reason: 'Bad credentials' })
  })

  it('reads open Issues per label, preserving their number, body and labels', async () => {
    const tracker = createMemoryTracker({ reference: (_kind, sequence) => String(sequence) })
    const labels = [`vinaya/tranche:${SLUGS[0]}`, 'vinaya/tier:1']
    const issue = await tracker.createTask({ title: 'Open task', body: 'Rationale', labels })
    const closed = await tracker.createTask({ title: 'Closed task', labels })
    await tracker.updateTask(closed.ref, { state: 'closed' })

    expect(await read(tracker)).toEqual({
      ok: true,
      issues: new Map([
        [SLUGS[0], [{ number: Number(issue.ref), body: 'Rationale', labels }]],
        [SLUGS[1], []]
      ])
    })
  })

  it('discards any earlier answers if a later slug’s read fails, and returns its reason', async () => {
    const tracker = createTrancheTrackerMock()
    tracker.listTasks.mockResolvedValueOnce([]).mockRejectedValueOnce(new TrackerError('listTasks', '502 Bad Gateway'))
    expect(await read(tracker)).toEqual({ ok: false, reason: 'listTasks: 502 Bad Gateway' })
    expect(tracker.listTasks).toHaveBeenCalledTimes(2)
  })

  it('marks a transport failure on the TrackerError cause, without retrying', async () => {
    const tracker = createTrancheTrackerMock()
    const cause = Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' })
    tracker.listTasks.mockRejectedValueOnce(new TrackerError('listTasks', 'read failed', { cause }))
    expect(await read(tracker)).toEqual({ ok: false, reason: 'listTasks: read failed', noResponse: true })
    expect(tracker.listTasks).toHaveBeenCalledTimes(1)
  })

  it('preserves authentication and repository refusals without marking a dropped connection', async () => {
    for (const why of ['Bad credentials (HTTP 401)', 'Not Found (HTTP 404)', 'API rate limit exceeded (HTTP 403)']) {
      const tracker = createMemoryTracker({ faults: { listTasks: why } })
      expect(await read(tracker)).toEqual({ ok: false, reason: `listTasks: ${why}` })
    }
  })

  it('omits a reason containing the token', async () => {
    const tracker = createMemoryTracker({ faults: { listTasks: `authorization failed for ${TOKEN}` } })
    expect(await read(tracker)).toEqual({ ok: false, reason: null })
  })
})

it('the compatibility wrapper reports the failure to callers supplying a callback', async () => {
  const tracker = createMemoryTracker({ faults: { listTasks: 'down' } })
  const reasons: Array<string | null> = []
  const answer = await fetchOpenIssuesByLabel(
    SLUGS,
    'acme',
    'widgets',
    TOKEN,
    (reason) => reasons.push(reason),
    tracker
  )
  expect(answer.size).toBe(0)
  expect(reasons).toEqual(['listTasks: down'])
})

it('keeps a caller-supplied token on github.com, whatever GH_HOST says', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'open-issues-gh-'))
  // A stand-in `gh` that answers one Issue whose title is the host it was told to reach.
  writeFileSync(
    join(bin, 'gh'),
    '#!/bin/sh\nprintf \'[{"number":1,"html_url":"u","created_at":"2026-01-01T00:00:00Z",' +
      '"updated_at":"2026-01-01T00:00:00Z","state":"open","body":"%s"}]\' "$GH_HOST"\n',
    { mode: 0o755 }
  )
  const saved = { PATH: process.env.PATH, GH_HOST: process.env.GH_HOST }
  process.env.PATH = `${bin}:${saved.PATH}`
  process.env.GH_HOST = 'elsewhere.example'
  try {
    const [task] = await repositoryTrackerWithToken('acme/widgets', TOKEN).listTasks()
    expect(task?.body).toBe('github.com')
  } finally {
    process.env.PATH = saved.PATH
    if (saved.GH_HOST === undefined) delete process.env.GH_HOST
    else process.env.GH_HOST = saved.GH_HOST
    rmSync(bin, { recursive: true, force: true })
  }
})
