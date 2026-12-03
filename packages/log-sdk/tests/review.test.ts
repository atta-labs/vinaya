import { expect, test } from 'bun:test'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../src/index.js'
import { harness } from './helpers.js'

test('verdicts write each finding seat parallel to the finding ids, empty where unknown', () => {
  const { handle, logs } = harness()
  handle.review.verdicts({
    seats: [],
    blockingCount: 0,
    findings: [
      { id: 'f1', severity: 'high', place: 'a.ts:1', blocking: true, seat: 'code-reviewer' },
      { id: 'f2', severity: 'low', place: 'b.ts:2', blocking: false }
    ]
  })
  const [verdicts] = logs.getFinishedLogRecords()
  expect(verdicts?.attributes[A.findingSeats]).toEqual(['code-reviewer', ''])
})

test('review events carry identities, verdicts and counts without review text', () => {
  const { handle, logs } = harness()
  const finding = { id: 'f1', severity: 'high', place: 'example.ts:3', blocking: true, text: 'private finding' }
  const seat = { seat: 'code', verdict: 'revise', reasoning: 'private reasoning' }
  handle.review.verdicts({ seats: [seat], blockingCount: 1, findings: [finding] })
  handle.review.findingsCompared({ open: ['f1'], resolved: ['f2'], new: ['f3'], recurring: ['f4'] })
  const [verdicts, comparison] = logs.getFinishedLogRecords()
  expect(verdicts?.eventName).toBe(E.reviewVerdicts)
  expect(verdicts?.attributes).toMatchObject({
    [A.seats]: ['code'],
    [A.verdicts]: ['revise'],
    [A.blockingCount]: 1,
    [A.findingIds]: ['f1'],
    [A.findingSeverities]: ['high'],
    [A.findingPlaces]: ['example.ts:3'],
    [A.findingBlocking]: [true]
  })
  expect(JSON.stringify(verdicts?.attributes)).not.toContain('private')
  expect(comparison?.eventName).toBe(E.findingsCompared)
  expect(comparison?.attributes).toMatchObject({
    [A.findingsOpen]: ['f1'],
    [A.findingsResolved]: ['f2'],
    [A.findingsNew]: ['f3'],
    [A.findingsRecurring]: ['f4']
  })
})
