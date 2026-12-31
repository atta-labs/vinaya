import { describe, expect, it } from 'bun:test'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { type GroupFixture, createTrancheTrackerMock, trackerGroups, trackerLabels } from '../../test-support/mock-gh'
import {
  findMilestoneForSlugAsync,
  hasExplicitMilestoneFlag,
  hasTrancheIntentsSection,
  indexTrancheMilestonesAsync,
  indexTrancheMilestonesForSlugAsync,
  intentGoalForSlug,
  intentLines,
  milestoneLifecycleFromTrancheLifecycles,
  releaseFromDescription,
  resolveMilestoneAttachTarget,
  tranchesAttachedToMilestone
} from './fetch-milestone'

const OWNER = 'daniboomerang'
const REPO = 'attalabs'
const SLUG = 'sample-tranche-v1'
const LABEL = `vinaya/tranche:${SLUG}`
const memory = (groups: GroupFixture[] = []) =>
  createMemoryTracker({
    groups: trackerGroups(groups),
    reference: (_kind, sequence) => String(sequence)
  })

describe('findMilestoneForSlugAsync', () => {
  const scenarios = [
    { milestone: 'open', states: [], expected: 'active' },
    { milestone: 'open', states: ['closed'], expected: 'active' },
    { milestone: 'closed', states: [], expected: 'complete' },
    { milestone: 'closed', states: ['closed'], expected: 'complete' },
    { milestone: 'closed', states: ['closed', 'open'], expected: 'active' },
    { milestone: null, states: [], expected: 'planned' },
    { milestone: null, states: ['closed'], expected: 'complete' },
    { milestone: null, states: ['open'], expected: 'active' }
  ] as const

  for (const { milestone, states, expected } of scenarios) {
    it(`reads ${expected} from a ${milestone ?? 'missing'} legacy Milestone and ${states.join(', ') || 'no'} Issues`, async () => {
      const tracker = memory(milestone ? [{ title: SLUG, description: 'Legacy goal.', state: milestone }] : [])
      for (const state of states) {
        const task = await tracker.createTask({ title: 'task', labels: [LABEL] })
        await tracker.updateTask(task.ref, { state })
      }
      expect(await findMilestoneForSlugAsync(OWNER, REPO, SLUG, tracker)).toEqual({
        goal: milestone ? 'Legacy goal.' : '',
        lifecycle: expected
      })
      const index = await indexTrancheMilestonesAsync(OWNER, REPO, {}, tracker)
      const scoped = await indexTrancheMilestonesForSlugAsync(OWNER, REPO, SLUG, tracker)
      expect(scoped.facts.get(SLUG)).toEqual(index.facts.get(SLUG))
      expect(scoped.active).toEqual(index.active)
      expect(scoped.archived).toEqual(index.archived)
      expect(scoped.legacySlugs).toEqual(index.legacySlugs)
    })
  }

  it('reads each tranche’s goal and lifecycle independently in a shared Milestone', async () => {
    const group = 'Shared goal'
    const tracker = memory([
      { title: group, description: `### Tranche intents\n- ${SLUG}: First.\n- other-v1: Second.`, state: 'open' }
    ])
    await tracker.createTask({ title: 'first', group, labels: [LABEL] })
    const second = await tracker.createTask({ title: 'second', group, labels: ['vinaya/tranche:other-v1'] })
    await tracker.updateTask(second.ref, { state: 'closed' })
    expect(await findMilestoneForSlugAsync(OWNER, REPO, SLUG, tracker)).toEqual({ goal: 'First.', lifecycle: 'active' })
    expect(await findMilestoneForSlugAsync(OWNER, REPO, 'other-v1', tracker)).toEqual({
      goal: 'Second.',
      lifecycle: 'complete'
    })
  })

  it('rejects an unavailable group or task read', async () => {
    for (const operation of ['listGroups', 'listTasks'] as const) {
      const tracker = createMemoryTracker({ faults: { [operation]: 'offline' } })
      await expect(findMilestoneForSlugAsync(OWNER, REPO, SLUG, tracker)).rejects.toThrow('offline')
    }
  })
})

describe('resolveMilestoneAttachTarget', () => {
  it('resolves an open legacy Milestone (title equals slug) by its own number + title', () => {
    const milestones = [{ number: 9, title: 'other-tranche-v1', description: '', state: 'open' as const }]
    expect(resolveMilestoneAttachTarget(milestones, 'other-tranche-v1')).toEqual({
      number: 9,
      title: 'other-tranche-v1'
    })
  })

  it('returns null for a CLOSED legacy Milestone with no successor — never itself a valid --milestone target', () => {
    const milestones = [{ number: 3, title: 'vinaya-cli-v1', description: '', state: 'closed' as const }]
    expect(resolveMilestoneAttachTarget(milestones, 'vinaya-cli-v1')).toBeNull()
  })

  it('falls through to the intent-declared successor when the legacy match is closed — the `vinaya milestone adopt` shape (milestone-model.md §4), and the exact gap this function exists to close', () => {
    const successorDescription = [
      'Ship the Engine.',
      '',
      '### Tranche intents',
      '- vinaya-agentic-interface-v1: Real agent spawn.'
    ].join('\n')
    const milestones = [
      { number: 7, title: 'vinaya-agentic-interface-v1', description: 'old goal', state: 'closed' as const },
      { number: 13, title: 'Engine', description: successorDescription, state: 'open' as const }
    ]
    expect(resolveMilestoneAttachTarget(milestones, 'vinaya-agentic-interface-v1')).toEqual({
      number: 13,
      title: 'Engine'
    })
  })

  it('resolves an intent-declared Milestone by ITS OWN title — the bug this function exists to fix, since gh resolves --milestone by title, not slug', () => {
    const description = [
      'Ship the Engine.',
      '',
      '### Tranche intents',
      '- engine-agent-spawn-v1: Real agent spawn.'
    ].join('\n')
    const milestones = [{ number: 64, title: 'Engine', description, state: 'open' as const }]
    expect(resolveMilestoneAttachTarget(milestones, 'engine-agent-spawn-v1')).toEqual({ number: 64, title: 'Engine' })
  })

  it('never matches a CLOSED intent-declaring Milestone', () => {
    const description = [
      'Ship the Engine.',
      '',
      '### Tranche intents',
      '- engine-agent-spawn-v1: Real agent spawn.'
    ].join('\n')
    const milestones = [{ number: 64, title: 'Engine', description, state: 'closed' as const }]
    expect(resolveMilestoneAttachTarget(milestones, 'engine-agent-spawn-v1')).toBeNull()
  })

  it('prefers the legacy exact-title match over an intent-declared match, when somehow both exist', () => {
    const description = ['Sprint goal.', '', '### Tranche intents', '- other-tranche-v1: unrelated intent line.'].join(
      '\n'
    )
    const milestones = [
      { number: 1, title: 'sprint-42', description, state: 'open' as const },
      { number: 9, title: 'other-tranche-v1', description: '', state: 'open' as const }
    ]
    expect(resolveMilestoneAttachTarget(milestones, 'other-tranche-v1')).toEqual({
      number: 9,
      title: 'other-tranche-v1'
    })
  })

  it('returns null when nothing — legacy or intent-declared — matches the slug at all', () => {
    const milestones = [{ number: 1, title: 'sprint-42', description: 'Just a sprint.', state: 'open' as const }]
    expect(resolveMilestoneAttachTarget(milestones, 'brand-new-tranche')).toBeNull()
  })

  it('picks the first OPEN intent-declaring Milestone when more than one somehow declares the same slug', () => {
    const desc = (s: string) => `### Tranche intents\n- ${s}: intent.`
    const milestones = [
      { number: 1, title: 'sprint-41', description: desc('engine-agent-spawn-v1'), state: 'open' as const },
      { number: 2, title: 'sprint-42', description: desc('engine-agent-spawn-v1'), state: 'open' as const }
    ]
    expect(resolveMilestoneAttachTarget(milestones, 'engine-agent-spawn-v1')).toEqual({ number: 1, title: 'sprint-41' })
  })
})

describe('hasExplicitMilestoneFlag', () => {
  it('is true for a bare --milestone flag', () => {
    expect(hasExplicitMilestoneFlag(['--title', 't', '--milestone', 'x'])).toBe(true)
  })

  it('is true for the -m short flag', () => {
    expect(hasExplicitMilestoneFlag(['-m', 'x'])).toBe(true)
  })

  it('is true for the --milestone=<value> inline-equals form', () => {
    expect(hasExplicitMilestoneFlag(['--milestone=x'])).toBe(true)
  })

  it('is false when no milestone flag is present', () => {
    expect(hasExplicitMilestoneFlag(['--title', 't'])).toBe(false)
  })
})

describe('releaseFromDescription', () => {
  it('returns null when no Release: field exists', () => {
    expect(releaseFromDescription('A milestone with no version.')).toBeNull()
  })

  it('reads a bold-inline Release: field', () => {
    expect(releaseFromDescription('The goal.\n\n**Release:** 1.2.0')).toBe('1.2.0')
  })

  it('reads a plain Release: field', () => {
    expect(releaseFromDescription('The goal.\n\nRelease: 1.2.0')).toBe('1.2.0')
  })

  it('returns null for a malformed version', () => {
    expect(releaseFromDescription('Release: whenever it ships')).toBeNull()
  })

  it('never matches inside a fenced code example', () => {
    const body = ['The goal.', '', '```', 'Release: 1.0.0', '```', ''].join('\n')
    expect(releaseFromDescription(body)).toBeNull()
  })
})

describe('intentGoalForSlug', () => {
  it('returns empty string when there is no Tranche intents section', () => {
    expect(intentGoalForSlug('Just a goal, no intents.', 'some-slug')).toBe('')
  })

  it('returns the matching intent line', () => {
    const description = ['Ship the milestone model.', '', '### Tranche intents', '- a-slug: Its intent text.'].join(
      '\n'
    )
    expect(intentGoalForSlug(description, 'a-slug')).toBe('Its intent text.')
  })

  it('returns empty string when the section exists but no line matches this slug', () => {
    const description = ['Goal.', '', '### Tranche intents', '- other-slug: unrelated.'].join('\n')
    expect(intentGoalForSlug(description, 'a-slug')).toBe('')
  })
})

describe('hasTrancheIntentsSection', () => {
  it('false when the description carries no intents heading at all', () => {
    expect(hasTrancheIntentsSection('Just a goal, no intents.')).toBe(false)
  })

  it('true for a section holding readable bullets', () => {
    expect(hasTrancheIntentsSection('Goal.\n\n### Tranche intents\n- one-v1: do a thing')).toBe(true)
  })

  it('true for a section whose every line is unreadable — a declaration this parser cannot read is still a declaration', () => {
    const description = ['Goal.', '', '### Tranche intents', '', 'TBD — slugs not chosen yet'].join('\n')
    expect(intentLines(description)).toEqual([])
    expect(hasTrancheIntentsSection(description)).toBe(true)
  })

  it('true for an empty section', () => {
    expect(hasTrancheIntentsSection('Goal.\n\n### Tranche intents\n\n## Next\n\nmore prose')).toBe(true)
  })

  it('false when the only intents heading is inside a fenced code block', () => {
    expect(hasTrancheIntentsSection('Goal.\n\n```md\n### Tranche intents\n- one-v1: a thing\n```\n')).toBe(false)
  })
})

describe('intentLines', () => {
  it('returns an empty array when there is no Tranche intents section', () => {
    expect(intentLines('Just a goal, no intents.')).toEqual([])
  })

  it('returns every bullet, in source order, lowercasing the slug', () => {
    const description = [
      'Ship the milestone model.',
      '',
      '### Tranche intents',
      '- plan-brief-v1: the brief is a function of the task Issue. (complete 2026-09-09)',
      '- Review-Validity-v1: a verdict binds to everything it judged.'
    ].join('\n')
    expect(intentLines(description)).toEqual([
      { slug: 'plan-brief-v1', goal: 'the brief is a function of the task Issue. (complete 2026-09-09)' },
      { slug: 'review-validity-v1', goal: 'a verdict binds to everything it judged.' }
    ])
  })

  it("skips a non-bullet line rather than refusing — malformed-body rejection is checkMilestoneShape's job, not this reader's", () => {
    const description = ['Goal.', '', '### Tranche intents', 'not a bullet at all', '- a-slug: real one.'].join('\n')
    expect(intentLines(description)).toEqual([{ slug: 'a-slug', goal: 'real one.' }])
  })

  it('returns an empty array when the section heading exists but declares no bullets', () => {
    const description = ['Goal.', '', '### Tranche intents', '', '## Next section', 'prose'].join('\n')
    expect(intentLines(description)).toEqual([])
  })

  it("stops at the next heading, matching intentGoalForSlug's own section boundary", () => {
    const description = [
      'Goal.',
      '',
      '### Tranche intents',
      '- a-slug: in section.',
      '',
      '## Not intents',
      '- b-slug: outside the section, must not be read.'
    ].join('\n')
    expect(intentLines(description)).toEqual([{ slug: 'a-slug', goal: 'in section.' }])
  })
})

describe('milestoneLifecycleFromTrancheLifecycles', () => {
  it('derives planned when the milestone holds zero tranches — the at-least-one guard, one altitude up', () => {
    expect(milestoneLifecycleFromTrancheLifecycles([])).toBe('planned')
  })

  it('derives planned when every declared tranche is itself still planned', () => {
    expect(milestoneLifecycleFromTrancheLifecycles(['planned', 'planned'])).toBe('planned')
  })

  it('derives active when any tranche is active', () => {
    expect(milestoneLifecycleFromTrancheLifecycles(['planned', 'active'])).toBe('active')
  })

  it('derives complete only when every tranche is complete', () => {
    expect(milestoneLifecycleFromTrancheLifecycles(['complete', 'complete'])).toBe('complete')
  })

  it('derives active for a mix of complete and planned — not yet fully done', () => {
    expect(milestoneLifecycleFromTrancheLifecycles(['complete', 'planned'])).toBe('active')
  })
})

describe('indexTrancheMilestonesAsync', () => {
  it.each([1, 100])('reads each repository set once with %i labels, then lists only active tranches', async (size) => {
    const tracker = createTrancheTrackerMock()
    const finished = 'finished-v1'
    const labels = [LABEL, ...Array.from({ length: size - 1 }, (_, i) => `vinaya/tranche:unused-${i}-v1`)]
    tracker.listGroups.mockResolvedValue(
      trackerGroups([
        { title: finished, state: 'open', description: 'Ready to archive' },
        { title: 'shipped-v1', state: 'closed', description: 'Done' },
        { title: 'improve-onboarding', state: 'open', description: 'Product goal' }
      ])
    )
    tracker.listLabels.mockResolvedValue(trackerLabels(labels.map((name) => ({ name }))))
    tracker.countTasksByLabel.mockResolvedValue(
      labels.map((name) => ({ name, open: Number(name === LABEL), total: Number(name === LABEL) }))
    )

    const every = await indexTrancheMilestonesAsync(OWNER, REPO, {}, tracker)
    expect([...every.issuesBySlug!.keys()]).toEqual([finished, SLUG])
    expect(every.active.map(({ slug }) => slug)).toEqual([finished, SLUG])
    expect(every.archived.map(({ slug }) => slug)).toEqual(['shipped-v1'])
    expect(tracker.listGroups).toHaveBeenCalledTimes(1)
    expect(tracker.listLabels).toHaveBeenCalledTimes(1)
    expect(tracker.countTasksByLabel).toHaveBeenCalledTimes(1)
    expect(tracker.listTasks.mock.calls).toEqual([
      [{ state: 'all', labels: [`vinaya/tranche:${finished}`] }],
      [{ state: 'all', labels: [LABEL] }]
    ])

    tracker.listTasks.mockClear()
    const finishedOnly = await indexTrancheMilestonesAsync(OWNER, REPO, { onlyFinishedTranches: true }, tracker)
    expect(finishedOnly.facts).toEqual(every.facts)
    expect([...finishedOnly.issuesBySlug!.keys()]).toEqual([finished])
    expect(finishedOnly.slugsWithOpenIssues).toEqual(new Set([SLUG]))
    expect(tracker.listTasks.mock.calls).toEqual([[{ state: 'all', labels: [`vinaya/tranche:${finished}`] }]])
    expect(tracker.listGroups).toHaveBeenCalledTimes(2)
    expect(tracker.listLabels).toHaveBeenCalledTimes(2)
    expect(tracker.countTasksByLabel).toHaveBeenCalledTimes(2)
  })

  it('rejects a label missing from the counts read', async () => {
    const tracker = createTrancheTrackerMock()
    tracker.listLabels.mockResolvedValue(trackerLabels([{ name: LABEL }]))
    await expect(indexTrancheMilestonesAsync(OWNER, REPO, {}, tracker)).rejects.toThrow(`no count for ${LABEL}`)
    expect(tracker.listTasks).not.toHaveBeenCalled()
  })

  it('retries only the failed read when asked and rejects if it fails again', async () => {
    const tracker = createTrancheTrackerMock()
    tracker.listLabels.mockResolvedValue(trackerLabels([{ name: LABEL }]))
    tracker.countTasksByLabel.mockResolvedValue([{ name: LABEL, open: 1, total: 1 }])
    tracker.listTasks.mockRejectedValueOnce(new Error('offline'))
    const index = await indexTrancheMilestonesAsync(OWNER, REPO, { retryFailedReads: true }, tracker)
    expect(index.active).toEqual([{ slug: SLUG, goal: '' }])
    expect(tracker.listTasks).toHaveBeenCalledTimes(2)
    expect(tracker.countTasksByLabel).toHaveBeenCalledTimes(1)
    tracker.countTasksByLabel.mockRejectedValue(new Error('counts offline'))
    await expect(indexTrancheMilestonesAsync(OWNER, REPO, { retryFailedReads: true }, tracker)).rejects.toThrow(
      'counts offline'
    )
    expect(tracker.countTasksByLabel).toHaveBeenCalledTimes(3)
    await expect(indexTrancheMilestonesAsync(OWNER, REPO, {}, tracker)).rejects.toThrow('counts offline')
    expect(tracker.countTasksByLabel).toHaveBeenCalledTimes(4)
  })
})

describe('indexTrancheMilestonesForSlugAsync', () => {
  it('lists only the selected label and names the other open legacy Milestones', async () => {
    const tracker = createTrancheTrackerMock()
    tracker.listGroups.mockResolvedValue(
      trackerGroups([
        { title: SLUG, description: 'Legacy goal', state: 'open' },
        { title: 'other-v2', description: null, state: 'open' },
        { title: 'closed-v1', description: null, state: 'closed' },
        { title: 'Product goal', description: null, state: 'open' }
      ])
    )
    const index = await indexTrancheMilestonesForSlugAsync(OWNER, REPO, SLUG, tracker)
    expect(index.otherOpenLegacySlugs).toEqual(['other-v2'])
    expect(index.active).toEqual([{ slug: SLUG, goal: 'Legacy goal' }])
    expect([...index.facts.keys()]).toEqual([SLUG])
    expect(tracker.listTasks.mock.calls).toEqual([[{ state: 'all', labels: [LABEL] }]])
    expect(tracker.countTasksByLabel).not.toHaveBeenCalled()
  })
})

describe('tranchesAttachedToMilestone', () => {
  it('reads all states by group and deduplicates tranche labels', async () => {
    const tracker = memory([{ title: 'Shared', state: 'open', description: null }])
    for (const labels of [[LABEL], [LABEL, 'vinaya/tranche:other-v1', 'vinaya/tier:1']]) {
      const task = await tracker.createTask({ title: 'task', group: 'Shared', labels })
      await tracker.updateTask(task.ref, { state: 'closed' })
    }
    await tracker.createTask({ title: 'outside', labels: ['vinaya/tranche:outside-v1'] })
    expect(await tranchesAttachedToMilestone(OWNER, REPO, 1, tracker)).toEqual([SLUG, 'other-v1'])
    await tracker.createGroup({ title: 'Empty' })
    expect(await tranchesAttachedToMilestone(OWNER, REPO, 2, tracker)).toEqual([])
    await expect(tranchesAttachedToMilestone(OWNER, REPO, 3, tracker)).rejects.toThrow('no group 3')
  })
})
