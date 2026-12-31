import { expect, it } from 'bun:test'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import {
  findMilestoneForSlugAsync,
  indexTrancheMilestonesAsync,
  listActiveTrancheSlugsAsync,
  listArchivedTrancheSlugsAsync
} from './fetch-milestone'

const OWNER = 'daniboomerang'
const REPO = 'attalabs'
const LEGACY = 'onboarding-v1'
const TARGET = 'Flows become files'
const GOAL = 'Ship the onboarding flow.'

for (const state of ['open', 'closed'] as const) {
  it(`reads the new lifecycle across every reader after adopting ${state} Issues`, async () => {
    const tracker = createMemoryTracker({ reference: (_kind, sequence) => String(sequence) })
    const legacy = await tracker.createGroup({ title: LEGACY, description: GOAL })
    await tracker.createGroup({ title: TARGET, description: 'Delivery bucket.' })
    const tasks = await Promise.all(
      [1, 2].map((n) =>
        tracker.createTask({
          title: `[${LEGACY}] ${n} — Onboard`,
          labels: [`vinaya/tranche:${LEGACY}`],
          group: LEGACY
        })
      )
    )
    expect(await findMilestoneForSlugAsync(OWNER, REPO, LEGACY, tracker)).toEqual({ goal: GOAL, lifecycle: 'active' })

    for (const task of tasks) await tracker.updateTask(task.ref, { group: TARGET, state })
    await tracker.updateGroup(legacy.ref, { state: 'closed' })

    const lifecycle = state === 'open' ? 'active' : 'complete'
    const ref = { slug: LEGACY, goal: GOAL }
    const facts = await findMilestoneForSlugAsync(OWNER, REPO, LEGACY, tracker)
    const index = await indexTrancheMilestonesAsync(OWNER, REPO, {}, tracker)
    expect(facts).toEqual({ goal: GOAL, lifecycle })
    expect(index.facts.get(LEGACY)).toEqual(facts)
    expect(index.legacySlugs.has(LEGACY)).toBe(true)
    expect(await listActiveTrancheSlugsAsync(OWNER, REPO, tracker)).toEqual(state === 'open' ? [ref] : [])
    expect(await listArchivedTrancheSlugsAsync(OWNER, REPO, tracker)).toEqual(state === 'closed' ? [ref] : [])
  })
}
