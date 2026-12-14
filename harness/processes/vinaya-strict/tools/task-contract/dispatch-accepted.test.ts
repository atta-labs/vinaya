import { describe, expect, it } from 'bun:test'
import { type PrepareIssueTaskDeps, type PrepareTaskDeps, prepareIssueTask, prepareTask } from './dispatch-task.js'

const URL = 'https://github.com/acme/widget/issues/427#issuecomment-1'

function taskDeps(readReviewRecord: PrepareTaskDeps['readReviewRecord']): PrepareTaskDeps {
  return {
    assembleAndRenderBrief: (async () => ({
      ok: true,
      brief: 'BRIEF',
      issue: 427
    })) as unknown as PrepareTaskDeps['assembleAndRenderBrief'],
    findExistingFrozenBrief: () => null,
    postMarkedComment: () => URL,
    resolveDispatchAuthorization: () => ({ authorized: true, login: 'a-principal' }),
    runIssueWriteGate: async () => {},
    widenSurface: (async () => {}) as PrepareTaskDeps['widenSurface'],
    readReviewRecord
  }
}

function issueDeps(readReviewRecord: PrepareIssueTaskDeps['readReviewRecord']): PrepareIssueTaskDeps {
  return {
    ...taskDeps(readReviewRecord),
    assembleAndRenderBriefForIssue: (async () => ({
      ok: true,
      brief: 'BRIEF',
      issue: 427
    })) as unknown as PrepareIssueTaskDeps['assembleAndRenderBriefForIssue']
  } as unknown as PrepareIssueTaskDeps
}

describe('the first brief reports a review record kept current by a Surface or edge edit', () => {
  const accepted = [
    { issue: null, parts: ['Surface' as const, 'Conflicts-with' as const] },
    { issue: 12, parts: ['Depends-on' as const] }
  ]

  it('names each accepted change on a tranche task', async () => {
    const result = await prepareTask(
      { tranche: 't', n: 1 },
      taskDeps(() => ({ state: 'current', accepted }))
    )
    expect(result.acceptedWithoutReview).toEqual([
      'the task: Surface, Conflicts-with changed since the review, accepted without review',
      'related task #12: Depends-on changed since the review, accepted without review'
    ])
  })

  it('names each accepted change on a backlog Issue', async () => {
    const result = await prepareIssueTask(
      { issue: 427 },
      issueDeps(() => ({ state: 'current', accepted }))
    )
    expect(result.acceptedWithoutReview).toHaveLength(2)
  })

  it('reports nothing when the record is current with no accepted change', async () => {
    const result = await prepareTask(
      { tranche: 't', n: 1 },
      taskDeps(() => ({ state: 'current' }))
    )
    expect('acceptedWithoutReview' in result).toBe(false)
  })
})
