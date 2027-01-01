import { describe, expect, it } from 'bun:test'
import { createTrancheTrackerMock, trackerGroups, trackerTask } from '../../test-support/mock-gh'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { deriveTrancheFromForge, readTrancheSnapshot, trancheFromIssues } from './derive-from-forge'

const tracker = createTrancheTrackerMock()

const OWNER = 'atta-labs'
const REPO = 'vinaya'
const SLUG = 'sample-tranche-v1'

const MILESTONES = [{ title: SLUG, description: 'Harden the seams.', state: 'open' }]

const ISSUES = [
  {
    number: 51,
    title: `[${SLUG}] 8 — A1 evaluation`,
    body: '**Project:** vinaya\n\n**Dependency rationale** — no `depends-on`.',
    state: 'OPEN' as const,
    labels: [{ name: `vinaya/tranche:${SLUG}` }],
    milestone: { title: SLUG }
  },
  {
    number: 52,
    title: `[${SLUG}] 9 — Stop verify-coherence failing on machine load`,
    body: '**Project:** vinaya\n\n**Dependency rationale** — no `depends-on`.',
    state: 'OPEN' as const,
    labels: [{ name: `vinaya/tranche:${SLUG}` }],
    milestone: { title: SLUG }
  }
]

/**
 * The invariant the repo-wide sweep in `verify-coherence.ts` rests on: composing
 * a tranche from already-fetched halves must produce exactly what the fetching
 * entry point produces. If these two ever diverge, the sweep's speed-up would be
 * bought with a changed verdict — the one thing task 9 was forbidden to do.
 */
describe('trancheFromIssues', () => {
  it('produces exactly what deriveTrancheFromForge produces for the same forge data', async () => {
    tracker.listGroups.mockResolvedValueOnce(trackerGroups(MILESTONES))
    tracker.listTasks.mockResolvedValueOnce(ISSUES.map(trackerTask))

    const fetched = await deriveTrancheFromForge(OWNER, REPO, SLUG, undefined, tracker)
    const composed = trancheFromIssues(SLUG, ISSUES, { goal: 'Harden the seams.', lifecycle: 'active' })

    expect(composed).toEqual(fetched)
  })

  it('issues no forge call of its own', () => {
    tracker.listGroups.mockClear()
    tracker.listTasks.mockClear()

    trancheFromIssues(SLUG, ISSUES, { goal: 'Harden the seams.', lifecycle: 'active' })

    expect(tracker.listGroups).not.toHaveBeenCalled()
    expect(tracker.listTasks).not.toHaveBeenCalled()
  })

  it('degrades exactly as the fetching path does when no Milestone exists for the slug', async () => {
    tracker.listGroups.mockResolvedValueOnce([])
    tracker.listTasks.mockResolvedValueOnce(ISSUES.map(trackerTask))

    const fetched = await deriveTrancheFromForge(OWNER, REPO, SLUG, undefined, tracker)
    const composed = trancheFromIssues(SLUG, ISSUES, undefined)

    expect(composed).toEqual(fetched)
    expect(composed.goal).toBe('')
    expect(composed.lifecycle).toBe('active')
  })

  it('treats a null Milestone (an index miss) the same as an absent one', () => {
    expect(trancheFromIssues(SLUG, ISSUES, null)).toEqual(trancheFromIssues(SLUG, ISSUES, undefined))
  })

  it('always reports an empty backlog — the `## Backlog` section has no forge equivalent', () => {
    expect(trancheFromIssues(SLUG, ISSUES, null).backlog).toEqual([])
  })
})

it('a failed Issue read rejects even with known Milestone facts', async () => {
  tracker.listTasks.mockRejectedValueOnce(new Error('Issue list unavailable'))
  await expect(deriveTrancheFromForge(OWNER, REPO, SLUG, { goal: '', lifecycle: 'active' }, tracker)).rejects.toThrow(
    'Issue list unavailable'
  )
})

it('a batch snapshot includes the complete label list beyond the former cap', async () => {
  const source = createMemoryTracker({ reference: (_kind, sequence) => String(sequence) })
  for (let id = 1; id <= 201; id++) {
    await source.createTask({ title: `[${SLUG}] ${id} — Task`, labels: [`vinaya/tranche:${SLUG}`] })
  }
  const snapshot = await readTrancheSnapshot(OWNER, REPO, SLUG, undefined, source)
  expect(snapshot.tranche.tasks).toHaveLength(201)
  expect(snapshot.openIssues.get(201)?.title).toContain('201 — Task')
})
