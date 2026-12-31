import { describe, expect, it } from 'bun:test'
import type { GhIssue } from '@harness/kernel/adapters/code-host/github/gh'
import { createTrancheTrackerMock, trackerGroups, trackerLabels, trackerTask } from './test-support/mock-gh'

const { defaultPriorTrancheArchivalDeps, resolvePriorTrancheArchival } = await import('./prior-tranche-archival')
type PriorTrancheArchivalDeps = import('./prior-tranche-archival').PriorTrancheArchivalDeps
type PriorTrancheArchivalFact = import('./prior-tranche-archival').PriorTrancheArchivalFact
type ActiveTrancheIssues = import('./prior-tranche-archival').ActiveTrancheIssues

const REPO = { owner: 'atta-labs', repo: 'vinaya' }

const taskIssue = (slug: string, n: number, state: 'OPEN' | 'CLOSED', project = 'cli'): GhIssue => ({
  number: 100 + n,
  title: `[${slug}] ${n} — Task ${n}`,
  body: `**Project:** ${project}`,
  state,
  labels: [{ name: `vinaya/tranche:${slug}` }],
  milestone: null
})

/** An active tranche whose every task Issue is closed — kept active by an open Milestone titled with its slug. */
const allClosed = (slug = 'prior-tranche-v1', project = 'cli'): ActiveTrancheIssues => ({
  slug,
  issues: [taskIssue(slug, 1, 'CLOSED', project), taskIssue(slug, 2, 'CLOSED', project)]
})

const noWait = async () => {}

const deps = (tranches: ActiveTrancheIssues[] = [allClosed()]): PriorTrancheArchivalDeps => ({
  activeTranches: async () => tranches,
  sleep: noWait
})

const unarchived = (slug: string): PriorTrancheArchivalFact => ({
  project: 'cli',
  priorTrancheSlug: slug,
  archived: false
})

describe('resolvePriorTrancheArchival — a failed read is unknown, never "no prior tranche"', () => {
  it('a failed active-tranche read fails closed with no fact', async () => {
    const result = await resolvePriorTrancheArchival(['cli'], 'x', REPO, {
      activeTranches: async () => {
        throw new Error('milestones unreachable')
      },
      sleep: noWait
    })
    expect(result.infraFailure).toContain('severity:infra')
    expect(result.infraFailure).toContain('active tranches')
    expect(result.infraFailure).toContain('milestones unreachable')
    expect(result.facts).toEqual([])
  })

  it('the failure message does not name the verifier', async () => {
    const result = await resolvePriorTrancheArchival(['cli'], 'x', REPO, {
      activeTranches: async () => {
        throw new Error('gh exploded')
      },
      sleep: noWait
    })
    expect(result.infraFailure).not.toContain('verify-dispatch')
  })
})

describe('resolvePriorTrancheArchival — answers when every read succeeds', () => {
  it('a prior tranche with every Issue closed yields the archival fact', async () => {
    const result = await resolvePriorTrancheArchival(['cli'], 'x', REPO, deps())
    expect(result).toEqual({ facts: [unarchived('prior-tranche-v1')], infraFailure: null })
  })

  it('a prior tranche with open Issues is no block and no failure', async () => {
    const slug = 'prior-tranche-v1'
    const result = await resolvePriorTrancheArchival(
      ['cli'],
      'x',
      REPO,
      deps([{ slug, issues: [taskIssue(slug, 1, 'CLOSED'), taskIssue(slug, 2, 'OPEN')] }])
    )
    expect(result).toEqual({ facts: [{ project: 'cli', priorTrancheSlug: null, archived: false }], infraFailure: null })
  })

  it('a prior tranche touching another project is skipped', async () => {
    const result = await resolvePriorTrancheArchival(['sources'], 'x', REPO, deps())
    expect(result.facts).toEqual([{ project: 'sources', priorTrancheSlug: null, archived: false }])
  })

  it('each project gets the first matching candidate', async () => {
    const result = await resolvePriorTrancheArchival(
      ['cli', 'sources'],
      'x',
      REPO,
      deps([allClosed('first-v1', 'sources'), allClosed('second-v1', 'cli')])
    )
    expect(result).toEqual({
      facts: [unarchived('second-v1'), { project: 'sources', priorTrancheSlug: 'first-v1', archived: false }],
      infraFailure: null
    })
  })

  it('no projects reads nothing and returns no fact', async () => {
    const result = await resolvePriorTrancheArchival([], 'x', REPO, {
      activeTranches: async () => {
        throw new Error('must not be read')
      },
      sleep: noWait
    })
    expect(result).toEqual({ facts: [], infraFailure: null })
  })
})

describe('resolvePriorTrancheArchival — a blocker is confirmed by one more reading after a wait', () => {
  const slug = 'prior-tranche-v1'
  const stale = allClosed(slug)
  const archivedNow: ActiveTrancheIssues[] = []

  function sequence(readings: ActiveTrancheIssues[][]) {
    const waits: number[] = []
    let reads = 0
    const d: PriorTrancheArchivalDeps = {
      activeTranches: async () => readings[Math.min(reads++, readings.length - 1)]!,
      sleep: async (ms) => {
        waits.push(ms)
      }
    }
    return { d, waits, reads: () => reads }
  }

  it('a stale first reading followed by a clean one yields no blocker after exactly one wait of fifteen seconds', async () => {
    const s = sequence([[stale], archivedNow])
    const result = await resolvePriorTrancheArchival(['cli'], 'x', REPO, s.d)
    expect(result).toEqual({ facts: [{ project: 'cli', priorTrancheSlug: null, archived: false }], infraFailure: null })
    expect(s.waits).toEqual([15_000])
    expect(s.reads()).toBe(2)
  })

  it('a blocker read twice is returned after two reads and one wait', async () => {
    const s = sequence([[stale], [stale]])
    const result = await resolvePriorTrancheArchival(['cli'], 'x', REPO, s.d)
    expect(result).toEqual({ facts: [unarchived(slug)], infraFailure: null })
    expect(s.waits).toEqual([15_000])
    expect(s.reads()).toBe(2)
  })

  it('a clean first reading reads once and never waits', async () => {
    const s = sequence([archivedNow])
    const result = await resolvePriorTrancheArchival(['cli'], 'x', REPO, s.d)
    expect(result.facts).toEqual([{ project: 'cli', priorTrancheSlug: null, archived: false }])
    expect(s.waits).toEqual([])
    expect(s.reads()).toBe(1)
  })

  it('a failed first read is the infrastructure failure with no wait and no second read', async () => {
    const waits: number[] = []
    let reads = 0
    const result = await resolvePriorTrancheArchival(['cli'], 'x', REPO, {
      activeTranches: async () => {
        reads++
        throw new Error('reset')
      },
      sleep: async (ms) => {
        waits.push(ms)
      }
    })
    expect(result.infraFailure).toContain('severity:infra')
    expect(result.facts).toEqual([])
    expect(waits).toEqual([])
    expect(reads).toBe(1)
  })

  it('a second reading that fails is the infrastructure failure, never a pass', async () => {
    let reads = 0
    const result = await resolvePriorTrancheArchival(['cli'], 'x', REPO, {
      activeTranches: async () => {
        if (reads++ === 0) return [stale]
        throw new Error('reset')
      },
      sleep: noWait
    })
    expect(result.infraFailure).toContain('severity:infra')
    expect(result.facts).toEqual([])
  })
})

describe('the default read lists each tranche label once per reading and retries a failed read once', () => {
  const tracker = createTrancheTrackerMock()
  const noWaitDeps = (): PriorTrancheArchivalDeps => ({ ...defaultPriorTrancheArchivalDeps(tracker), sleep: noWait })

  const MILESTONES = [
    { number: 1, title: 'prior-tranche-v1', description: 'Prior.', state: 'open' },
    { number: 2, title: 'other-tranche-v1', description: 'Other.', state: 'open' },
    { number: 3, title: 'own-tranche-v1', description: 'Own.', state: 'open' }
  ]
  const LABELS = [{ name: 'vinaya/tranche:label-only-v1' }, { name: 'vinaya/tranche:planned-v1' }]
  const ISSUES: Record<string, GhIssue[]> = {
    'vinaya/tranche:prior-tranche-v1': allClosed('prior-tranche-v1').issues,
    'vinaya/tranche:other-tranche-v1': allClosed('other-tranche-v1', 'sources').issues,
    'vinaya/tranche:own-tranche-v1': [taskIssue('own-tranche-v1', 1, 'OPEN')],
    'vinaya/tranche:label-only-v1': [taskIssue('label-only-v1', 1, 'OPEN')],
    'vinaya/tranche:planned-v1': []
  }

  function mockForge(failOnceFor: string | null = null) {
    tracker.listGroups.mockClear()
    tracker.listGroups.mockResolvedValue(trackerGroups(MILESTONES))
    tracker.listLabels.mockClear()
    tracker.listLabels.mockResolvedValue(trackerLabels(LABELS))
    tracker.countTasksByLabel.mockResolvedValue(
      LABELS.map(({ name }) => ({
        name,
        open: ISSUES[name]?.filter((issue) => issue.state === 'OPEN').length ?? 0,
        total: ISSUES[name]?.length ?? 0
      }))
    )
    tracker.listTasks.mockReset()
    let failed = false
    tracker.listTasks.mockImplementation(async ({ labels = [] } = {}) => {
      const label = labels[0] ?? ''
      if (label === failOnceFor && !failed) {
        failed = true
        throw new Error('read: connection reset by peer')
      }
      return (ISSUES[label] ?? []).map(trackerTask)
    })
  }

  const readsPerLabel = (): Map<string, number> => {
    const counts = new Map<string, number>()
    for (const [query] of tracker.listTasks.mock.calls) {
      const label = query?.labels?.[0] ?? ''
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    return counts
  }

  it('reads every finished tranche label once per reading, candidates included, and no other', async () => {
    mockForge()
    const result = await resolvePriorTrancheArchival(['cli', 'sources', 'vinaya'], 'own-tranche-v1', REPO, noWaitDeps())
    expect(result).toEqual({
      facts: [
        unarchived('prior-tranche-v1'),
        { project: 'sources', priorTrancheSlug: 'other-tranche-v1', archived: false },
        { project: 'vinaya', priorTrancheSlug: null, archived: false }
      ],
      infraFailure: null
    })
    const counts = readsPerLabel()
    expect([...counts.keys()].sort()).toEqual(
      Object.keys(ISSUES)
        .filter((label) => label !== 'vinaya/tranche:planned-v1' && label !== 'vinaya/tranche:label-only-v1')
        .sort()
    )
    for (const count of counts.values()) expect(count).toBe(2)
    expect(tracker.listGroups).toHaveBeenCalledTimes(2)
    expect(tracker.listLabels).toHaveBeenCalledTimes(2)
  })

  it('a label read that fails once is retried once and the resolution still answers', async () => {
    mockForge('vinaya/tranche:prior-tranche-v1')
    const result = await resolvePriorTrancheArchival(['cli'], 'own-tranche-v1', REPO, noWaitDeps())
    expect(result).toEqual({ facts: [unarchived('prior-tranche-v1')], infraFailure: null })
    expect(readsPerLabel().get('vinaya/tranche:prior-tranche-v1')).toBe(3)
  })

  it('a label read that fails twice is the infrastructure failure, never a pass', async () => {
    mockForge()
    tracker.countTasksByLabel.mockResolvedValueOnce([
      { name: 'vinaya/tranche:label-only-v1', open: 1, total: 1 },
      { name: 'vinaya/tranche:planned-v1', open: 0, total: 0 }
    ])
    tracker.listTasks.mockImplementation(async ({ labels = [] } = {}) => {
      const label = labels[0] ?? ''
      if (label === 'vinaya/tranche:prior-tranche-v1') throw new Error('read: connection reset by peer')
      return (ISSUES[label] ?? []).map(trackerTask)
    })
    const result = await resolvePriorTrancheArchival(['cli'], 'own-tranche-v1', REPO, noWaitDeps())
    expect(result.facts).toEqual([])
    expect(result.infraFailure).toContain('severity:infra')
    expect(result.infraFailure).toContain('could not read the active tranches')
    expect(readsPerLabel().get('vinaya/tranche:prior-tranche-v1')).toBe(2)
  })

  it('the default deps hand back each finished candidate with the Issues the index read for it', async () => {
    mockForge()
    const tranches = await defaultPriorTrancheArchivalDeps(tracker).activeTranches('own-tranche-v1', REPO)
    expect(tranches.map((t) => t.slug).sort()).toEqual(['other-tranche-v1', 'prior-tranche-v1'])
    for (const t of tranches) {
      const expected = ISSUES[`vinaya/tranche:${t.slug}`]
      if (!expected) throw new Error(`unexpected tranche ${t.slug}`)
      expect(t.issues).toEqual(expected.map((issue) => ({ ...issue, stateReason: null })))
    }
  })
})

describe('the default read lists only finished tranches', () => {
  const tracker = createTrancheTrackerMock()
  const noWaitDeps = (): PriorTrancheArchivalDeps => ({ ...defaultPriorTrancheArchivalDeps(tracker), sleep: noWait })
  const RUNNING = ['running-one-v1', 'running-two-v1', 'running-three-v1']
  const FINISHED = 'finished-tranche-v1'

  /** Every tranche here is kept active by an open Milestone titled with its slug and carries its own label. */
  function mockForge(slugs: string[], failing: string | null = null) {
    tracker.listLabels.mockResolvedValue(trackerLabels(slugs.map((slug) => ({ name: `vinaya/tranche:${slug}` }))))
    tracker.listGroups.mockResolvedValue(
      trackerGroups(slugs.map((slug, n) => ({ number: n + 1, title: slug, description: 'Goal.', state: 'open' })))
    )
    const counts = slugs.map((slug) => ({
      name: `vinaya/tranche:${slug}`,
      open: slug === FINISHED ? 0 : 1,
      total: 2
    }))
    // One answer for the first reading and one for the reading that confirms a blocker.
    tracker.countTasksByLabel.mockResolvedValueOnce(counts)
    if (slugs.includes(FINISHED) && failing === null) tracker.countTasksByLabel.mockResolvedValueOnce(counts)
    tracker.listTasks.mockReset()
    tracker.listTasks.mockImplementation(async ({ labels = [] } = {}) => {
      const label = labels[0] ?? ''
      if (label === `vinaya/tranche:${failing}`) throw new Error('read: connection reset by peer')
      return label === `vinaya/tranche:${FINISHED}` ? allClosed(FINISHED).issues.map(trackerTask) : []
    })
  }

  const listed = () => tracker.listTasks.mock.calls.map(([query]) => query?.labels?.[0])

  it('reads no Issue list when every active tranche has an open Issue', async () => {
    mockForge(RUNNING)
    const result = await resolvePriorTrancheArchival(['cli'], 'own-tranche-v1', REPO, noWaitDeps())
    expect(result).toEqual({ facts: [{ project: 'cli', priorTrancheSlug: null, archived: false }], infraFailure: null })
    expect(listed()).toEqual([])
  })

  it('finds a finished tranche beside running ones and lists only its label', async () => {
    mockForge([...RUNNING, FINISHED])
    const result = await resolvePriorTrancheArchival(['cli'], 'own-tranche-v1', REPO, noWaitDeps())
    expect(result).toEqual({ facts: [unarchived(FINISHED)], infraFailure: null })
    // Once for the first reading, once for the reading that confirms it.
    expect(listed()).toEqual([`vinaya/tranche:${FINISHED}`, `vinaya/tranche:${FINISHED}`])
  })

  it('a finished tranche’s list that fails twice is the infrastructure failure', async () => {
    mockForge([...RUNNING, FINISHED], FINISHED)
    const result = await resolvePriorTrancheArchival(['cli'], 'own-tranche-v1', REPO, noWaitDeps())
    expect(result.facts).toEqual([])
    expect(result.infraFailure).toContain('severity:infra')
    expect(listed()).toEqual([`vinaya/tranche:${FINISHED}`, `vinaya/tranche:${FINISHED}`])
  })
})
