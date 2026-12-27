import { expect, test } from 'bun:test'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../src/index.js'
import { harness } from './helpers.js'

test('checks are measured by location and report individual results', () => {
  const { handle, spans, logs, errors } = harness()
  for (const where of ['hook', 'local', 'push', 'ci'] as const) {
    handle.checks.ran({
      where,
      ran: 2,
      passed: 1,
      failed: 1,
      skipped: 3,
      failedNames: ['lint'],
      ranNames: ['lint', 'types'],
      startTime: new Date(1_000),
      endTime: new Date(3_000)
    })
    const span = spans.getFinishedSpans().at(-1)
    expect(span?.name).toBe(`vinaya.checks ${where}`)
    expect(span?.duration).toEqual([2, 0])
    expect(span?.attributes).toMatchObject({
      [A.checkWhere]: where,
      [A.checksRan]: 2,
      [A.checksPassed]: 1,
      [A.checksFailed]: 1,
      [A.checksSkipped]: 3,
      [A.failedNames]: ['lint'],
      [A.checksRanNames]: ['lint', 'types']
    })
  }
  handle.checks.notPassed({ name: 'lint', version: '4', result: 'failed' })
  handle.checks.read({ round: 2, green: false })
  expect(errors).toEqual([])
  const records = logs.getFinishedLogRecords().slice(-2)
  expect(records.map((r) => [r.eventName, r.attributes[A.checkName], r.attributes[A.result]])).toEqual([
    [E.checkNotPassed, 'lint', 'failed'],
    [E.checkRead, undefined, undefined]
  ])
  expect(records[0]?.attributes[A.checkVersion]).toBe('4')
  expect(records[1]?.attributes).toMatchObject({ [A.roundNumber]: 2, [A.checksGreen]: false })
})

test('a judged call is one event with its refusal only when refused', () => {
  const { handle, logs, errors } = harness()
  handle.checks.judged({ round: 2, tool: 'publish_changes', judgedBy: ['commit-header', 'surface-scope'] })
  handle.checks.judged({
    round: 2,
    tool: 'open_pull_request',
    judgedBy: ['pr-body'],
    refusedBy: 'pr-body',
    refusalReason: 'bare-digits'
  })
  expect(errors).toEqual([])
  const [allowed, refused] = logs.getFinishedLogRecords()
  expect(allowed?.eventName).toBe(E.toolJudged)
  expect(allowed?.attributes).toMatchObject({
    [A.roundNumber]: 2,
    [A.toolName]: 'publish_changes',
    [A.toolJudgedBy]: ['commit-header', 'surface-scope']
  })
  expect(A.toolRefusedBy in (allowed?.attributes ?? {})).toBe(false)
  expect(A.toolRefusalReason in (allowed?.attributes ?? {})).toBe(false)
  expect(refused?.attributes).toMatchObject({ [A.toolRefusedBy]: 'pr-body', [A.toolRefusalReason]: 'bare-digits' })
})

test('a not-passed event carries where only when given, and a write run is its own where', () => {
  const { handle, spans, logs, errors } = harness()
  handle.checks.ran({ where: 'write', ran: 1, passed: 0, failed: 1, skipped: 0, failedNames: ['premise'] })
  expect(spans.getFinishedSpans().at(-1)?.name).toBe('vinaya.checks write')
  handle.checks.notPassed({ name: 'premise', result: 'fail', where: 'write' })
  handle.checks.notPassed({ name: 'premise', result: 'fail' })
  expect(errors).toEqual([])
  const [withWhere, without] = logs.getFinishedLogRecords().slice(-2)
  expect(withWhere?.attributes[A.checkWhere]).toBe('write')
  expect(A.checkWhere in (without?.attributes ?? {})).toBe(false)
})

test('local, ci and rerun checks are their own spans', () => {
  const { handle, spans, errors } = harness()
  handle.checks.local({ passed: false })
  handle.checks.ci({ result: 'pending', waitMs: 50 })
  handle.checks.rerun({ failed: 1, affected: 2, total: 3 })
  expect(errors).toEqual([])
  const [local, ci, rerun] = spans.getFinishedSpans()
  expect([local?.name, ci?.name, rerun?.name]).toEqual([
    'vinaya.checks local',
    'vinaya.checks ci',
    'vinaya.checks rerun'
  ])
  expect(local?.attributes[A.result]).toBe('failed')
  expect(ci?.attributes[A.result]).toBe('pending')
  expect(ci?.attributes[A.waitMs]).toBe(50)
  expect(A.failedNames in (ci?.attributes ?? {})).toBe(false)
  expect(rerun?.attributes).toMatchObject({ [A.rerunFailed]: 1, [A.rerunAffected]: 2, [A.rerunTotal]: 3 })
})

test('a judged record that stands for a count of calls names the number', () => {
  const { handle, logs, errors } = harness()
  handle.checks.judged({ round: 1, tool: 'Bash', judgedBy: ['command-guard'], calls: 4 })
  expect(errors).toEqual([])
  expect(logs.getFinishedLogRecords()[0]?.attributes[A.checksRan]).toBe(4)
})

test('a judged record that names an agent launch sits under its span', () => {
  const { handle, logs, errors } = harness()
  const agent = { traceId: '1'.repeat(32), spanId: '2'.repeat(16) }
  handle.checks.judged({ round: 1, tool: 'Bash', judgedBy: ['command-guard'], agent })
  expect(errors).toEqual([])
  expect(logs.getFinishedLogRecords()[0]?.spanContext?.spanId).toBe(agent.spanId)
})
