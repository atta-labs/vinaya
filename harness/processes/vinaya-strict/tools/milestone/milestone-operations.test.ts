import { describe, expect, it, mock } from 'bun:test'
import { createGitHubTracker } from '@harness/kernel/adapters/tracker/github-issues/github-tracker'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { type Task, type Tracker, TrackerError, type TrackerOperation } from '@harness/kernel/adapters/tracker/tracker'
import {
  adoptMilestone,
  closeMilestone,
  createMilestone,
  deleteMilestone,
  editMilestone,
  milestoneStatus,
  realMilestoneForge,
  type MilestoneForge,
  type Refused
} from './milestone-operations'

const label = 'vinaya/tranche:slice'
const goal = 'Ship the goal.'
const intents = `${goal}\n\n### Tranche intents\n- slice: Deliver the slice.`
const repo = 'owner/repo'

function offline<T>(run: () => Promise<T>): Promise<T> {
  const originalPath = process.env.PATH
  process.env.PATH = ''
  return run().finally(() => {
    if (originalPath === undefined) delete process.env.PATH
    else process.env.PATH = originalPath
  })
}

function fixture(overrides: Partial<MilestoneForge> = {}, faults: Partial<Record<TrackerOperation, string>> = {}) {
  const tracker = createMemoryTracker({ reference: (_kind, sequence) => String(sequence), faults })
  return { tracker, forge: forgeFor(tracker, overrides) }
}

function forgeFor(tracker: Tracker, overrides: Partial<MilestoneForge> = {}): MilestoneForge {
  const attachedIssues = async (number: string): Promise<Task[]> => {
    const group = await tracker.getGroup(number)
    return group ? tracker.listTasks({ group: group.title, state: 'all' }) : []
  }
  return {
    ...realMilestoneForge,
    tracker: async () => tracker,
    resolveRepo: async () => ({ owner: 'owner', repo: 'repo' }),
    labelExists: async (_repository, name) => (await tracker.listLabels()).some((entry) => entry.name === name),
    readItemCount: async (_repository, number) => (await attachedIssues(number)).length,
    listItems: async (_repository, number) => ({
      status: 'ok',
      items: (await attachedIssues(number)).map((issue) => ({
        number: Number(issue.ref),
        kind: 'issue',
        state: issue.state,
        title: issue.title
      }))
    }),
    findMilestoneFacts: async () => ({ goal, lifecycle: 'complete' }),
    deriveLifecycle: async () => 'complete',
    ...overrides
  }
}

function findings(result: { ok: true } | Refused) {
  if (result.ok) throw new Error('expected a refusal')
  return result.findings
}

it('creates, edits, reads, adopts, closes and deletes without a gh command', () =>
  offline(async () => {
    const { tracker, forge } = fixture()
    expect(await createMilestone({ title: 'Product', body: goal, validateOnly: false }, forge)).toEqual({
      ok: true,
      written: true,
      number: 1,
      url: 'memory://1'
    })
    expect(await editMilestone({ number: '01', body: intents, validateOnly: false }, forge)).toEqual({
      ok: true,
      written: true,
      number: 1,
      url: 'memory://1'
    })
    const legacy = await tracker.createGroup({ title: 'slice' })
    const empty = await tracker.createGroup({ title: 'Empty' })
    const completed = await tracker.createTask({ title: 'Done', labels: [label], group: 'slice' })
    const dropped = await tracker.createTask({ title: 'Dropped', labels: [label], group: 'slice' })
    await tracker.updateTask(completed.ref, { state: 'closed', closeReason: 'completed' })
    await tracker.updateTask(dropped.ref, { state: 'closed', closeReason: 'not_planned' })
    expect(await milestoneStatus({ number: '1' }, forge)).toEqual({
      ok: true,
      milestone: { number: 1, title: 'Product', state: 'open' },
      tranches: [{ slug: 'slice', lifecycle: 'complete', issues: 2, counts: { merged: 1, open: 0, notPlanned: 1 } }]
    })
    const adoption = { target: 'Product', slugs: ['slice'], validateOnly: false }
    const adopted = {
      ok: true as const,
      written: true as const,
      target: 'Product',
      adopted: [{ slug: 'slice', issueCount: 2, closedMilestone: 2 }]
    }
    expect(await adoptMilestone({ ...adoption, validateOnly: true }, forge)).toEqual({ ok: true, written: false })
    expect(await tracker.getTask(completed.ref)).toMatchObject({ group: 'slice' })
    expect(await adoptMilestone(adoption, forge)).toEqual(adopted)
    expect(await adoptMilestone(adoption, forge)).toEqual(adopted)
    expect(await tracker.getGroup(legacy.ref)).toMatchObject({ state: 'closed' })
    expect(await tracker.getTask(completed.ref)).toMatchObject({ group: 'Product', state: 'closed' })
    expect(await closeMilestone({ slug: 'slice', validateOnly: true }, forge)).toEqual({
      ok: true,
      written: false,
      number: 1,
      title: 'Product'
    })
    expect(await tracker.getGroup('1')).toMatchObject({ state: 'open' })
    expect(await closeMilestone({ slug: 'slice', validateOnly: false }, forge)).toEqual({
      ok: true,
      written: true,
      number: 1,
      url: 'memory://1'
    })
    expect(await tracker.getGroup('1')).toMatchObject({ state: 'closed', description: intents })
    expect(findings(await deleteMilestone({ number: '1' }, forge))[0]?.message).toBe(
      'Milestone #1 has 2 attached item(s) and must not be deleted: #1 (issue, closed) Done; #2 (issue, closed) Dropped.'
    )
    expect(await deleteMilestone({ number: empty.ref }, forge)).toEqual({ ok: true, deleted: true, number: 3 })
    expect(await tracker.getGroup(empty.ref)).toBeNull()
  }))

it('validates create and edit before resolving a tracker', async () => {
  const tracker = mock(async (): Promise<never> => {
    throw new Error('must not resolve')
  })
  const { forge } = fixture({ tracker })
  expect(await createMilestone({ title: 'Product', body: goal, validateOnly: true }, forge)).toEqual({
    ok: true,
    written: false
  })
  expect(await editMilestone({ number: '1', body: goal, validateOnly: true }, forge)).toEqual({
    ok: true,
    written: false
  })
  expect(
    findings(await createMilestone({ title: 'Product', body: 'Release: invalid', validateOnly: false }, forge))[0]
      ?.check
  ).toBe('milestone-shape')
  expect(findings(await editMilestone({ number: '../1', body: goal, validateOnly: false }, forge))[0]?.check).toBe(
    'forge-args'
  )
  expect(tracker).not.toHaveBeenCalled()
})

it('distinguishes a missing label from a failed read and gathers the batch before writing', async () => {
  const { tracker, forge } = fixture()
  await tracker.createGroup({ title: 'Product' })
  const issue = await tracker.createTask({ title: 'Ready', labels: [label] })
  const input = { target: 'Product', slugs: ['slice', 'missing'], validateOnly: false }
  expect(findings(await adoptMilestone(input, forge))[0]?.check).toBe('milestone-adopt')
  const failed: MilestoneForge = {
    ...forge,
    labelExists: async (_repository, name) => {
      if (name === label) return true
      throw new Error('HTTP 500')
    }
  }
  expect(findings(await adoptMilestone(input, failed))[0]?.message).toBe(
    "could not fetch the label 'vinaya/tranche:missing' from the forge: HTTP 500"
  )
  expect(await tracker.getTask(issue.ref)).toMatchObject({ group: null })
})

it('halts adoption after a failed write and permits an identical retry', async () => {
  const { tracker, forge } = fixture()
  await tracker.createGroup({ title: 'Product' })
  const legacy = await tracker.createGroup({ title: 'slice' })
  await tracker.createTask({ title: 'First', labels: [label], group: 'slice' })
  const second = await tracker.createTask({ title: 'Second', labels: [label], group: 'slice' })
  const failed = {
    ...forge,
    tracker: async () => ({
      ...tracker,
      updateTask: async (ref: string, update: Parameters<Tracker['updateTask']>[1]) => {
        if (ref === second.ref) throw new Error('HTTP 500')
        return tracker.updateTask(ref, update)
      }
    })
  }
  const input = { target: 'Product', slugs: ['slice'], validateOnly: false }
  expect(await adoptMilestone(input, failed)).toEqual({
    ok: false,
    findings: [],
    partialWrite:
      'failed to attach Issue #2 (tranche `slice`) to Milestone "Product": HTTP 500. Slugs already adopted this run: (none).'
  })
  expect(await tracker.getGroup(legacy.ref)).toMatchObject({ state: 'open' })
  expect(await adoptMilestone(input, forge)).toMatchObject({ ok: true, written: true })
  expect(await tracker.getTask(second.ref)).toMatchObject({ group: 'Product' })
})

it('refuses close when attachment or declared-tranche verification fails', async () => {
  const { tracker, forge } = fixture({ deriveLifecycle: async () => 'planned' })
  const group = await tracker.createGroup({ title: 'Product', description: `${intents}\n- later: Later work.` })
  const issue = await tracker.createTask({ title: 'Ready', labels: [label] })
  const input = { slug: 'slice', validateOnly: true }
  expect(findings(await closeMilestone(input, forge))[0]?.message).toBe(
    'Issue(s) #1 carry `vinaya/tranche:slice` but are not attached to Milestone "Product".'
  )
  await tracker.updateTask(issue.ref, { group: 'Product', state: 'closed' })
  expect(findings(await closeMilestone(input, forge))[0]?.message).toContain('Milestone "Product" must stay open')
  expect(await tracker.getGroup(group.ref)).toMatchObject({ state: 'open' })
})

it('reports a rejected tracker list and closes and deletes nothing', async () => {
  const { tracker, forge } = fixture({}, { listTasks: 'connection lost' })
  const group = await tracker.createGroup({ title: 'slice' })
  const close = await closeMilestone({ slug: 'slice', validateOnly: false }, forge)
  expect(findings(close)[0]).toMatchObject({
    check: 'forge-fetch',
    message: expect.stringContaining('connection lost')
  })
  const remove = await deleteMilestone({ number: group.ref }, forge)
  expect(findings(remove)[0]).toMatchObject({
    check: 'forge-fetch',
    message: expect.stringContaining('connection lost')
  })
  expect(await tracker.getGroup(group.ref)).toMatchObject({ state: 'open' })
})

it('lists the attached pull request in the deletion refusal without deleting', async () => {
  const { tracker, forge } = fixture({
    readItemCount: async () => 1,
    listItems: async () => ({
      status: 'ok',
      items: [{ kind: 'pull request', number: 42, state: 'closed', title: 'Merged' }]
    })
  })
  const group = await tracker.createGroup({ title: 'Product' })
  expect(findings(await deleteMilestone({ number: group.ref }, forge))[0]?.message).toBe(
    'Milestone #1 has 1 attached item(s) and must not be deleted: #42 (pull request, closed) Merged.'
  )
  expect(await tracker.getGroup(group.ref)).not.toBeNull()
})

it('refuses deletion when the code host listing and combined count disagree', async () => {
  const { tracker, forge } = fixture({ readItemCount: async () => 1 })
  const group = await tracker.createGroup({ title: 'Product' })
  expect(findings(await deleteMilestone({ number: group.ref }, forge))[0]?.message).toBe(
    'Milestone #1 counts 1 attached item(s) the listing did not return, so nothing proves it is empty.'
  )
  expect(await tracker.getGroup(group.ref)).not.toBeNull()
})

it('keeps the existing forge diagnostics when a group write fails', async () => {
  const fail = (operation: TrackerOperation) => {
    const detail = Object.assign(new Error('gh command failed'), { stderr: 'gh: Server Error (HTTP 500)\n' })
    return new TrackerError(operation, 'gh command failed (gh: Server Error (HTTP 500))', { cause: detail })
  }
  const { tracker, forge } = fixture()
  const group = await tracker.createGroup({ title: 'slice', description: goal })
  const failed: MilestoneForge = {
    ...forge,
    tracker: async () => ({
      ...tracker,
      createGroup: async () => {
        throw fail('createGroup')
      },
      updateGroup: async () => {
        throw fail('updateGroup')
      },
      deleteGroup: async () => {
        throw fail('deleteGroup')
      }
    })
  }
  const results = [
    [
      await createMilestone({ title: 'New', body: goal, validateOnly: false }, failed),
      'gh api repos/owner/repo/milestones'
    ],
    [
      await editMilestone({ number: group.ref, body: intents, validateOnly: false }, failed),
      'gh api repos/owner/repo/milestones/1'
    ],
    [await closeMilestone({ slug: 'slice', validateOnly: false }, failed), 'gh api repos/owner/repo/milestones/1'],
    [await deleteMilestone({ number: group.ref }, failed), 'gh api -X DELETE repos/owner/repo/milestones/1']
  ] as const
  for (const [result, command] of results) {
    expect(findings(result)[0]).toMatchObject({
      check: 'forge-fetch',
      message: `\`${command}\` failed: gh: Server Error (HTTP 500)`
    })
  }
  expect(await tracker.listGroups()).toEqual([group])
})

it('reads no Issue page beyond the old list limit, so a later failure changes nothing', async () => {
  const pages: string[] = []
  const issue = (number: number) => ({
    number,
    html_url: `https://github.com/owner/repo/issues/${number}`,
    created_at: '2026-10-18T09:00:00Z',
    updated_at: '2026-10-18T09:00:00Z',
    title: 'Task',
    state: 'open',
    labels: [{ name: label }]
  })
  const tracker = createGitHubTracker({
    repository: repo,
    runner: async (args) => {
      const path = args[1] ?? ''
      if (path.endsWith('milestones/7')) {
        return JSON.stringify({
          number: 7,
          title: 'Product',
          description: intents,
          state: 'open',
          html_url: 'https://github.com/owner/repo/milestone/7'
        })
      }
      const page = Number(/&page=(\d+)/.exec(path)?.[1])
      pages.push(String(page))
      if (page > 2) throw new Error('HTTP 500')
      return JSON.stringify(Array.from({ length: 100 }, (_, i) => issue((page - 1) * 100 + i + 1)))
    }
  })
  expect(await milestoneStatus({ number: '7' }, forgeFor(tracker))).toMatchObject({
    ok: true,
    tranches: [{ issues: 200 }]
  })
  expect(pages).toEqual(['1', '2'])
})

it('matches a tranche label as GitHub does, whatever the case of the slug', async () => {
  const milestone = {
    number: 7,
    title: 'Product',
    description: intents,
    state: 'open',
    html_url: 'https://github.com/owner/repo/milestone/7'
  }
  const tracker = createGitHubTracker({
    repository: repo,
    runner: async (args) => {
      const path = args[1] ?? ''
      if (path.endsWith('milestones/7')) return JSON.stringify(milestone)
      if (path.includes('/milestones?')) return JSON.stringify([milestone])
      return JSON.stringify([
        {
          number: 1,
          html_url: 'https://github.com/owner/repo/issues/1',
          created_at: '2026-10-18T09:00:00Z',
          updated_at: '2026-10-18T09:00:00Z',
          title: 'Task',
          state: 'open',
          labels: [{ name: 'vinaya/tranche:Slice' }]
        }
      ])
    }
  })
  const forge = forgeFor(tracker, { labelExists: async () => true })
  expect(await milestoneStatus({ number: '7' }, forge)).toMatchObject({
    ok: true,
    tranches: [{ slug: 'slice', issues: 1, counts: { open: 1 } }]
  })
  expect(await adoptMilestone({ target: 'Product', slugs: ['SLICE'], validateOnly: true }, forge)).toEqual({
    ok: true,
    written: false
  })
})

it('sends an all-zero number to GitHub and reports what it answers', async () => {
  const paths: string[] = []
  const tracker = createGitHubTracker({
    repository: repo,
    runner: async (args) => {
      paths.push(args.find((arg) => arg.startsWith('repos/')) ?? '')
      throw Object.assign(new Error('gh command failed'), { stderr: 'gh: Server Error (HTTP 500)' })
    }
  })
  const forge = forgeFor(tracker)
  for (const number of ['0', '000']) {
    expect(findings(await editMilestone({ number, body: goal, validateOnly: false }, forge))[0]?.message).toBe(
      `\`gh api repos/owner/repo/milestones/${number}\` failed: gh: Server Error (HTTP 500)`
    )
    for (const result of [await milestoneStatus({ number }, forge), await deleteMilestone({ number }, forge)]) {
      expect(findings(result)[0]?.message).toBe(
        `could not fetch Milestone #${number} from the forge: gh: Server Error (HTTP 500)`
      )
    }
  }
  expect(paths).toEqual(Array.from({ length: 6 }, () => 'repos/owner/repo/milestones/0'))
})

describe('milestone read refusals through the GitHub tracker', () => {
  for (const [first, collection] of [
    [404, null],
    [404, 'listed'],
    [404, 404],
    [404, 500],
    [404, 403],
    [502, null]
  ] as const) {
    it(`preserves the tool refusals for HTTP ${first}, then ${collection ?? 'readable collection'}`, async () => {
      const calls: string[][] = []
      const tracker = createGitHubTracker({
        repository: repo,
        runner: async (args) => {
          calls.push(args)
          const listing = args[1]?.includes('per_page=1')
          const status = listing ? collection : first
          if (status === null) return '[]'
          // The milestone appears in the list although its own read just said 404.
          if (status === 'listed') return JSON.stringify([{ number: 7, title: 'Late', state: 'open' }])
          const stderr = `gh: API request failed (HTTP ${status})`
          throw Object.assign(new Error('gh command failed'), { stderr })
        }
      })
      const check = mock(async (): Promise<never> => {
        throw new Error('must not inspect attachments')
      })
      const forge = forgeFor(tracker, { readItemCount: check })
      const status = findings(await milestoneStatus({ number: '7' }, forge))[0]
      const deletion = findings(await deleteMilestone({ number: '7' }, forge))[0]
      if (first === 404) {
        expect(status).toMatchObject({
          check: 'milestone-status',
          message: 'Milestone #7 is not an open-or-closed Milestone in owner/repo.',
          agent_recovery_prompt:
            'Confirm the number with `gh api repos/owner/repo/milestones`, then re-run `milestone_status`.'
        })
        expect(deletion).toMatchObject({
          check: 'milestone-delete',
          message: 'Milestone #7 does not exist in owner/repo, so there is nothing to delete.',
          agent_recovery_prompt:
            'Confirm the number with `gh api repos/owner/repo/milestones?state=all`, then re-run the Milestone delete operation.'
        })
      } else {
        for (const finding of [status, deletion]) {
          expect(finding).toMatchObject({
            check: 'forge-fetch',
            message: 'could not fetch Milestone #7 from the forge: gh: API request failed (HTTP 502)'
          })
        }
      }
      expect(check).not.toHaveBeenCalled()
      expect(calls).toHaveLength(first === 404 ? 4 : 2)
      expect(calls.every((args) => args.length === 2 && args[0] === 'api')).toBe(true)
    })
  }
})
