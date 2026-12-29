import { describe, expect, test } from 'bun:test'
import type { FindingRecord, JudgementFact } from '../statistics/store'
import { judgementsOf } from './judgements'

const FINDING = { kind: 'stop-time', key: 'stop-time:status' }

let n = 0
function record(day: number, extra: Partial<JudgementFact>): JudgementFact {
  n += 1
  return {
    record: 'judgement',
    eventId: `w:${String(n).padStart(3, '0')}`,
    at: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    finding: FINDING,
    judged: 'state',
    value: 'planned',
    issue: null,
    proposalId: null,
    name: 'Ada',
    reason: 'because',
    ...extra
  }
}
const plan = (day: number, issue: number, proposalId: string | null = null) => record(day, { issue, proposalId })
const state = (day: number, value: string) => record(day, { value })
const mark = (day: number, value: string) => record(day, { judged: 'valid', value })

describe('judgementsOf', () => {
  test('nothing judged', () => {
    expect(judgementsOf([], FINDING)).toEqual({ valid: null, state: null, dismissed: false, links: [] })
  })

  test('several tasks are linked, each with its proposal, and a repeated link counts once', () => {
    const records = [plan(1, 10), plan(2, 11, 'p-1'), plan(3, 10), plan(4, 11, 'p-2')]
    expect(judgementsOf(records, FINDING).links).toEqual([
      { issue: 10, proposalId: null },
      { issue: 11, proposalId: 'p-1' },
      { issue: 11, proposalId: 'p-2' }
    ])
  })

  test('a dismissal dismisses and keeps the links; a reopen ends the earlier links and not the valid mark', () => {
    const records = [mark(1, 'real'), plan(2, 10), state(3, 'dismissed')]
    const dismissed = judgementsOf(records, FINDING)
    expect(dismissed.dismissed).toBe(true)
    expect(dismissed.links).toEqual([{ issue: 10, proposalId: null }])

    const reopened = judgementsOf([...records, state(4, 'reopened')], FINDING)
    expect([reopened.dismissed, reopened.links, reopened.valid?.value]).toEqual([false, [], 'real'])

    const again = judgementsOf([...records, state(4, 'reopened'), plan(5, 12)], FINDING)
    expect(again.links).toEqual([{ issue: 12, proposalId: null }])
  })

  test('the newest record counts by time, then event id, separately for valid and for state', () => {
    const older = mark(5, 'noise')
    const newer = mark(5, 'real')
    const dismissal = state(1, 'dismissed')
    // Given newest first: the order of the list decides nothing.
    const read = judgementsOf([newer, older, dismissal], FINDING)
    expect([read.valid?.value, read.state?.value, read.dismissed]).toEqual(['real', 'dismissed', true])
  })

  test('records of another finding and of other sorts are left out', () => {
    const other: FindingRecord[] = [
      record(1, { finding: { kind: 'stop-time', key: 'stop-time:other' }, value: 'dismissed' }),
      record(1, { finding: { kind: 'pause', key: FINDING.key }, issue: 3 }),
      {
        record: 'decision',
        eventId: 'd:1',
        at: '2026-12-01T00:00:00.000Z',
        proposalId: 'p-1',
        decision: 'dismissed',
        name: 'Ada',
        reason: 'no',
        date: 'd'
      }
    ]
    expect(judgementsOf(other, FINDING)).toEqual({ valid: null, state: null, dismissed: false, links: [] })
  })
})
