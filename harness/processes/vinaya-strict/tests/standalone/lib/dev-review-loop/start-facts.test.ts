/**
 * The standalone loop's fresh start reads its task Issue once and records the task as it was then in `loop_started`;
 * a failed start read records none of it and is not followed by a second read for the title alone.
 */

import {
  branchLookupsAfterStart,
  developerBranchAndTitleFor,
  fetchIssueLabels,
  issueStartWithLabels
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop/developer-dispatch.js'
import { BRANCH, FAKE_GH_START_READ, TASK } from './driver-test-support.js'
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanupWorlds, makeInProcessDeps, makeWorld, runLoopInProcess } from '../dev-review-loop-harness.js'

afterEach(cleanupWorlds)

describe('the fake gh answers the start read as the same Issue its other answers describe', () => {
  it('derives the branch the fixtures expect from the one start read alone', () => {
    const read = issueStartWithLabels(TASK, () => JSON.parse(FAKE_GH_START_READ))
    const lookups = branchLookupsAfterStart(
      read,
      () => 'unused',
      () => {
        throw new Error('the labels read must not run after a successful start read')
      }
    )
    expect(developerBranchAndTitleFor(TASK, lookups.fetchTitle, lookups.fetchLabels).branch).toBe(BRANCH)
  })
})

const loopStarted = (events: Array<Record<string, unknown>>) => events.find((e) => e.event === 'loop_started')

describe('the standalone start records the task as it was when the run started', () => {
  it('records the five fields from the one Issue read', async () => {
    const world = makeWorld()
    const reads: number[] = []
    await runLoopInProcess(world, undefined, {
      fetchIssueStart: (n) => {
        reads.push(n)
        return {
          title: 'A task',
          url: 'https://github.com/acme/repo/issues/7',
          labels: [{ name: 'vinaya/tranche:studio-v1' }],
          milestone: { title: 'Studio' },
          body: '**Project:** log-sdk, vinaya\n\n## Documentation\n\n- `docs/a.md` — governs: x\n- `docs/b.md` — governs: y\n'
        }
      }
    })
    expect(reads).toEqual([world.task])
    expect(loopStarted(world.runEvents)).toMatchObject({
      title: 'A task',
      tracker: 'github',
      url: 'https://github.com/acme/repo/issues/7',
      group: 'studio-v1',
      milestone: 'Studio',
      sources: ['docs/a.md', 'docs/b.md'],
      projects: ['log-sdk', 'vinaya']
    })
  })

  it('records none when the start read fails, and reads the title no second time', async () => {
    const world = makeWorld()
    let titleReads = 0
    const base = makeInProcessDeps(world)
    await runLoopInProcess(world, undefined, {
      fetchIssueStart: () => {
        throw new Error('could not reach the forge')
      },
      fetchIssueTitle: (n) => {
        titleReads += 1
        return base.fetchIssueTitle?.(n) ?? ''
      }
    })
    const started = loopStarted(world.runEvents)
    expect(started).toBeDefined()
    for (const key of ['title', 'tracker', 'url', 'group', 'milestone', 'sources', 'projects']) {
      expect(started && key in started).toBe(false)
    }
    expect(titleReads).toBe(0)
  })

  it('derives the branch from the labels the one start read gave, reading the Issue once', async () => {
    const world = makeWorld()
    let starts = 0
    const labelReads = 0
    let seenLabels: string[] = []
    await runLoopInProcess(world, undefined, {
      fetchIssueStart: () => {
        starts += 1
        return { title: '[studio-v1] 3 \u2014 A task', url: 'u', labels: [{ name: 'vinaya/tranche:studio-v1' }] }
      },
      developerBranchFor: (n, fetchTitle, fetchLabels) => {
        seenLabels = fetchLabels?.(n) ?? []
        fetchTitle?.(n)
        return world.branch
      }
    })
    void labelReads
    expect(starts).toBe(1)
    expect(seenLabels).toEqual(['vinaya/tranche:studio-v1'])
  })

  it('falls back to the labels read only when the start read failed', async () => {
    const world = makeWorld()
    let seen: unknown
    await runLoopInProcess(world, undefined, {
      fetchIssueStart: () => {
        throw new Error('could not reach the forge')
      },
      developerBranchFor: (_n, _t, fetchLabels) => {
        seen = fetchLabels
        return world.branch
      }
    })
    // Only the fallback hands the derivation the Issue labels read itself.
    expect(seen).toBe(fetchIssueLabels)
  })
})
