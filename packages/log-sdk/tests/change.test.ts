import { expect, test } from 'bun:test'
import {
  ATTRIBUTE_NAMES as A,
  type ChangePushProgress,
  checkRecordContract,
  CUSTOM_TEXT_MAX_LENGTH,
  EVENT_NAMES as E,
  type OtelRecord,
  spanIdFor,
  traceIdFor
} from '../src/index.js'
import { harness } from './helpers.js'

test('change moments carry their fields and final events correlate only with an explicit run', () => {
  const { handle, logs, errors } = harness()
  handle.change.saved({ branch: 'topic', commit: 'abc' })
  handle.change.pushed({ result: 'passed', picked: 4, failed: 0, ms: 90 })
  handle.change.opened({ change: 'pr-1', commit: 'abc' })
  handle.change.conflicted({ reentry: 1 })
  handle.change.recovered()
  handle.change.merged({ runId: 'earlier-run', by: 'operator', when: new Date(2_000) })
  handle.change.reverted({ reason: 'policy' })
  handle.change.incident({ severity: 'high', link: 'https://example.test/i/1' })
  expect(errors).toEqual([])
  const records = logs.getFinishedLogRecords()
  expect(records.map((r) => r.eventName)).toEqual(
    ['saved', 'pushed', 'opened', 'conflicted', 'recovered', 'merged', 'reverted', 'incident'].map(
      (kind) => `vinaya.change.${kind}`
    )
  )
  expect(records[0]?.attributes).toMatchObject({ [A.branch]: 'topic', [A.commit]: 'abc' })
  expect(records[1]?.attributes).toMatchObject({
    [A.result]: 'passed',
    [A.changeTestsPicked]: 4,
    [A.changeTestsFailed]: 0,
    [A.changePushMs]: 90
  })
  expect(records[2]?.attributes).toMatchObject({ [A.change]: 'pr-1', [A.commit]: 'abc' })
  expect(records[3]?.attributes[A.changeReentry]).toBe(1)
  expect(records[5]?.attributes[A.actor]).toBe('operator')
  expect(records[5]?.hrTime[0]).toBe(2)
  expect(records[6]?.attributes[A.reason]).toBe('policy')
  expect(records[7]?.attributes).toMatchObject({ [A.severity]: 'high', [A.changeLink]: 'https://example.test/i/1' })
  expect(records[5]?.spanContext?.traceId).toBe(traceIdFor('earlier-run'))
  expect(records[5]?.attributes[A.runId]).toBe('earlier-run')
  expect(records[6]?.spanContext?.traceId).toBe(traceIdFor('run-1'))
  expect(records[7]?.spanContext?.traceId).toBe(traceIdFor('run-1'))
})

test('opened writes the web address as vinaya.change.link only when given', () => {
  const { handle, logs, errors } = harness()
  handle.change.opened({ change: '7', commit: 'abc', link: 'https://github.com/o/r/pull/7' })
  handle.change.opened({ change: '8', commit: 'def' })
  expect(errors).toEqual([])
  const [withLink, without] = logs.getFinishedLogRecords()
  expect(withLink?.eventName).toBe(E.changeOpened)
  expect(withLink?.attributes[A.changeLink]).toBe('https://github.com/o/r/pull/7')
  expect(without?.attributes).not.toHaveProperty(A.changeLink)
})

test('merged, reverted, incident and closed link to the handle run unless a run is given', () => {
  const { handle, logs, errors } = harness({ runId: 'change-run' })
  handle.change.merged({ by: 'operator' })
  handle.change.reverted({ reason: 'policy' })
  handle.change.incident({ severity: 'high' })
  handle.change.closed({ by: 'operator', when: new Date(3_000) })
  handle.change.closed({ runId: 'other-run' })
  expect(errors).toEqual([])
  const records = logs.getFinishedLogRecords()
  expect(records.map((r) => r.eventName)).toEqual(
    ['merged', 'reverted', 'incident', 'closed', 'closed'].map((kind) => `vinaya.change.${kind}`)
  )
  for (const own of records.slice(0, 4)) {
    expect(own.spanContext?.traceId).toBe(traceIdFor('change-run'))
    expect(own.spanContext?.spanId).toBe(spanIdFor('change-run', 'run'))
    expect(own.attributes[A.runId]).toBe('change-run')
  }
  expect(records[3]?.attributes[A.actor]).toBe('operator')
  expect(records[3]?.hrTime[0]).toBe(3)
  expect(records[4]?.spanContext?.traceId).toBe(traceIdFor('other-run'))
  expect(records[4]?.attributes[A.runId]).toBe('other-run')
})

test('push test progress attaches bounded, contract-checked moments to the run', () => {
  const { handle, logs, errors } = harness()
  const moments: ChangePushProgress[] = [
    { moment: 'started', total: 4 },
    { moment: 'file_failed', total: 4, done: 1, failed: 1, file: 'x'.repeat(600) },
    { moment: 'progress', total: 4, done: 2, failed: 1 },
    { moment: 'ended', total: 4, done: 4, failed: 1, result: 'failed', ms: 2500 }
  ]
  for (const moment of moments) handle.change.pushProgress({ ...moment, pushId: 'a-push' })
  handle.change.pushProgress({ moment: 'unexpected' as ChangePushProgress['moment'] })
  expect(errors).toHaveLength(1)
  const records = logs.getFinishedLogRecords()
  expect(records.map((r) => r.attributes[A.changePushMoment])).toEqual(moments.map((m) => m.moment))
  for (const record of records) {
    expect(record.eventName).toBe(E.changePushProgress)
    expect(record.spanContext?.traceId).toBe(traceIdFor('run-1'))
    expect(record.spanContext?.spanId).toBe(spanIdFor('run-1', 'run'))
    expect(record.attributes[A.changePushId]).toBe('a-push')
    expect(
      checkRecordContract({
        kind: 'event',
        name: E.changePushProgress,
        attributes: record.attributes as OtelRecord['attributes'],
        resource: {}
      })
    ).toBeNull()
  }
  expect(records[0]?.attributes[A.changeTestsPicked]).toBe(4)
  expect(records[0]?.attributes[A.changeTestsDone]).toBeUndefined()
  expect(records[1]?.attributes[A.changeTestFile]).toBe(`${'x'.repeat(CUSTOM_TEXT_MAX_LENGTH - 1)}…`)
  expect(records[2]?.attributes[A.changeTestsDone]).toBe(2)
  expect(records[2]?.attributes[A.changeTestsFailed]).toBe(1)
  expect(records[3]?.attributes[A.changePushMs]).toBe(2500)
  expect(records[3]?.attributes[A.result]).toBe('failed')
})
