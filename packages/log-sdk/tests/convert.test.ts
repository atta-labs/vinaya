import { expect, test } from 'bun:test'
import {
  agentSpanIdFor,
  ATTRIBUTE_NAMES as A,
  convertEarlierEvents,
  EVENT_NAMES as E,
  LogEventSchema,
  type LogEvent,
  ALL_ATTRIBUTE_NAMES,
  ALL_EVENT_NAMES,
  EARLIER_EVENT_PREFIX,
  isSpanName,
  SPAN_NAMES as S,
  spanName,
  traceIdFor
} from '../src/index.js'

const fixtures = (await Bun.file(new URL('./fixtures/earlier-events.jsonl', import.meta.url)).text())
  .trim()
  .split('\n')
  .map((line) => LogEventSchema.parse(JSON.parse(line)))

const fieldOf = (event: LogEvent, key: string): string | undefined =>
  String((event as unknown as Record<string, unknown>)[key])
const processOf = (event: LogEvent) => (event.meta.schema === 4 ? event.meta.process.id : undefined)
const whereOf = (event: LogEvent) =>
  ({ hook: 'hook', cli: 'local', loop: 'local', ci: 'ci' })[event.meta.host as string]

/** The span or event name the Log SDK's own handle writes for what each earlier event records. */
const expected: Record<string, (event: LogEvent) => string> = {
  'dev_review_loop.loop_started': () => E.runStarted,
  'dev_review_loop.round_started': () => E.roundStarted,
  'dev_review_loop.gate_result_read': () => E.checkRead,
  'dev_review_loop.verdicts_read': () => E.reviewVerdicts,
  'dev_review_loop.findings_compared': () => E.findingsCompared,
  'dev_review_loop.stop_condition_met': () => E.stopRuleMet,
  'dev_review_loop.paused': () => E.pauseStarted,
  'dev_review_loop.resumed': () => S.pause,
  'dev_review_loop.cancelled': () => E.cancelled,
  'dev_review_loop.unpushed_work_resume': () => E.changeRecovered,
  'dev_review_loop.infrastructure_retry': () => E.retried,
  'dev_review_loop.driver_heartbeat': () => E.alive,
  'dev_review_loop.conflict_reentry': () => E.changeConflicted,
  'dev_review_loop.sent_back': () => E.roundSentBack,
  'dev_review_loop.storage_push': () => E.changeSaved,
  'dev_review_loop.local_checks_run': () => spanName(S.checks, 'local'),
  'dev_review_loop.ready_push': () => E.changePushed,
  'dev_review_loop.failed_tests_rerun': () => spanName(S.checks, 'rerun'),
  'dev_review_loop.pr_opened': () => E.changeOpened,
  'dev_review_loop.ci_result_read': () => spanName(S.checks, 'ci'),
  'dev_review_loop.phase_time': (e) => spanName(S.phase, fieldOf(e, 'phase')),
  'dev_review_loop.driver_exited': () => E.exited,
  'dev_review_loop.tool_judged': () => E.toolJudged,
  'dev_review_loop.round_ended': (e) => spanName(S.round, fieldOf(e, 'round')),
  'dev_review_loop.journal_finalized': (e) => spanName(S.run, processOf(e)),
  'dispatch.dispatched': () => E.agentStarted,
  'dispatch.outcome_received': (e) => spanName(S.agent, fieldOf(e, 'target_role')),
  'dispatch.dispatch_failed': (e) => spanName(S.agent, fieldOf(e, 'target_role')),
  'role_attempt.attempted': (e) => spanName(S.agent, e.subject.role),
  'usage.observed': () => 'vinaya.earlier.usage.observed',
  'forge_write.validated': () => E.forgeValidated,
  'forge_write.refused': () => E.forgeRefused,
  'forge_write.written': () => E.forgeWritten,
  'gate.checked': () => E.checkNotPassed,
  'gate.summary': (e) => spanName(S.checks, whereOf(e)),
  'operation.completed': () => E.commandCompleted,
  'handoff.raised': () => E.personAsked,
  'handoff.resolved': (e) => spanName(S.person, fieldOf(e, 'class')),
  'effect.attempted': () => E.actionVerified,
  'effect.observed': () => E.actionVerified,
  'effect.verified': () => E.actionVerified,
  'custom.recorded': () => 'team.shipped'
}

function records(events: readonly LogEvent[]) {
  const { traces, logs } = convertEarlierEvents(events)
  return {
    spans: traces.resourceSpans.flatMap((group) => group.scopeSpans.flatMap((scope) => scope.spans)),
    logs: logs.resourceLogs.flatMap((group) => group.scopeLogs.flatMap((scope) => scope.logRecords))
  }
}

test('each literal fixture converts to the expected record and carries its earlier identity', () => {
  for (const event of fixtures) {
    const pair = `${event.kind}.${event.event}`
    const name = expected[pair]?.(event)
    if (name === undefined) throw new Error(`Missing expected record for ${pair}`)
    const { spans, logs } = records([event])
    const emitted = [...spans, ...logs]
    expect(
      emitted.map((record) => ('name' in record ? record.name : record.eventName)),
      pair
    ).toEqual([name])
    expect(emitted[0]?.attributes).toContainEqual({
      key: A.eventId,
      value: { stringValue: `${event.meta.run_id}:${event.meta.seq}` }
    })
    expect(emitted[0]?.attributes).toContainEqual({
      key: A.provenance,
      value: { stringValue: event.kind === 'custom' ? 'reported' : 'governed' }
    })
  }
})

test('completed pairs keep both times and input tokens occur once per effect', () => {
  const { spans, logs } = records(fixtures)
  const run = spans.find((span) => span.name === S.run || span.name.startsWith(`${S.run} `))
  expect(run?.startTimeUnixNano).toBe('1785542400000000000')
  expect(run?.endTimeUnixNano).toBe('1785542422000000000')
  const dispatch = spans.find((span) => span.spanId === agentSpanIdFor('run-historical', 'e1'))
  expect(dispatch?.traceId).toBe(traceIdFor('run-historical'))
  expect(dispatch?.events?.[0]?.name).toBe(E.agentStarted)
  expect(dispatch?.startTimeUnixNano).toBe('1785542423000000000')
  expect(dispatch?.endTimeUnixNano).toBe('1785542424000000000')
  const failed = spans.find((span) => span.spanId === agentSpanIdFor('run-historical', 'e2'))
  expect(failed?.startTimeUnixNano).toBe(failed?.endTimeUnixNano)
  const tokenCounts = (events: readonly LogEvent[]) =>
    records(events).spans.flatMap((span) => span.attributes.filter((attribute) => attribute.key === A.usageInputTokens))
  const tokens = [{ key: A.usageInputTokens, value: { intValue: '100' } }]
  expect(tokenCounts(fixtures)).toEqual(tokens)
  const attempt = fixtures.find((event) => event.kind === 'role_attempt')!
  const outcome = fixtures.find((event) => event.event === 'outcome_received')!
  expect(tokenCounts([attempt, outcome])).toEqual(tokens)
  expect(records([attempt, outcome]).spans[0]?.attributes).toContainEqual(tokens[0]!)
  expect(logs.find((event) => event.eventName === 'vinaya.earlier.usage.observed')?.attributes).toContainEqual({
    key: 'vinaya.earlier.units',
    value: {
      kvlistValue: {
        values: [
          { key: 'input', value: { intValue: '100' } },
          { key: 'output', value: { intValue: '50' } },
          { key: 'cache', value: {} }
        ]
      }
    }
  })
  expect(logs.some((event) => event.eventName === E.agentStarted)).toBe(false)
  expect(JSON.stringify(convertEarlierEvents(fixtures))).toBe(JSON.stringify(convertEarlierEvents(fixtures)))
})

test('a pr_opened event with a url carries it as vinaya.change.link; without one it converts as before', () => {
  const opened = fixtures.find((e) => e.kind === 'dev_review_loop' && e.event === 'pr_opened')!
  const url = 'https://github.com/atta-labs/vinaya/pull/42'
  const withUrl = LogEventSchema.parse({ ...opened, url })
  const linkOf = (event: LogEvent) =>
    records([event]).logs[0]?.attributes.find((attribute) => attribute.key === A.changeLink)
  expect(linkOf(withUrl)).toEqual({ key: A.changeLink, value: { stringValue: url } })
  expect(linkOf(opened)).toBeUndefined()
})

test('an earlier pause and its resume become one vinaya.pause span', () => {
  const pause = fixtures.find((e) => e.event === 'paused')!
  const resume = fixtures.find((e) => e.event === 'resumed')!
  const { spans, logs } = records([pause, resume])
  expect(spans.map((s) => s.name)).toEqual([S.pause])
  expect(logs).toEqual([])
  const get = (key: string) => spans[0]?.attributes.find((a) => a.key === key)?.value
  expect(get(A.roundNumber)).toEqual({ intValue: '1' })
  expect(get(A.pauseWhy)).toEqual({ stringValue: 'escalation' })
  expect(get(A.pauseBy)).toEqual({ stringValue: 'person' })
  expect(spans[0]?.events?.[0]?.name).toBe(E.pauseStarted)
})

test('each earlier forge write is the forge event the handle writes for what happened', () => {
  const names = fixtures
    .filter((e) => e.kind === 'forge_write')
    .map((e) => `${e.event}:${records([e]).logs[0]?.eventName}`)
  expect(names.sort()).toEqual([
    `refused:${E.forgeRefused}`,
    `validated:${E.forgeValidated}`,
    `written:${E.forgeWritten}`
  ])
})

test('every converted name and attribute is one the handle writes', () => {
  const { spans, logs } = records(fixtures)
  for (const span of spans) {
    expect(isSpanName(span.name), span.name).toBe(true)
  }
  for (const log of logs) {
    const own = log.eventName.startsWith(EARLIER_EVENT_PREFIX) || log.eventName === 'team.shipped'
    expect(own || ALL_EVENT_NAMES.includes(log.eventName), log.eventName).toBe(true)
  }
  const catalogued = (key: string) => key.startsWith(EARLIER_EVENT_PREFIX) || ALL_ATTRIBUTE_NAMES.includes(key)
  for (const record of [...spans, ...logs]) {
    if ('eventName' in record && record.eventName === 'team.shipped') continue
    for (const attribute of record.attributes) expect(catalogued(attribute.key), attribute.key).toBe(true)
  }
})

test('writer stamps follow the header process id with a run id fallback', () => {
  const original = fixtures.find((event) => event.kind === 'custom')!
  const newer = (processId: string) =>
    LogEventSchema.parse({
      ...original,
      meta: {
        ...original.meta,
        schema: 2,
        event_id: `event-${processId}`,
        process_id: processId,
        actor_id: null,
        lineage: { run: 'different', attempt: null, parent: null },
        input_versions: { objectives_version: null, brief_hash: null, ruling_ordinal: null, policy_digest: null },
        provenance: 'unavailable'
      }
    })
  const { logs } = records([original, newer('one'), newer('two')])
  expect(logs.map((log) => log.attributes.find((attribute) => attribute.key === A.writerId)?.value)).toEqual([
    { stringValue: 'earlier:run-historical' },
    { stringValue: 'earlier:one' },
    { stringValue: 'earlier:two' }
  ])
  expect(logs.map((log) => log.traceId)).toEqual(Array(3).fill(traceIdFor(original.meta.run_id)))
})

test('a verdicts_read event with finding seats converts with finding_seats, and one without converts as before', () => {
  const verdict = fixtures.find((event) => event.event === 'verdicts_read')!
  const seatsOf = (findings: Record<string, unknown>[]): unknown => {
    const { logs } = convertEarlierEvents([LogEventSchema.parse({ ...verdict, findings })])
    const record = logs.resourceLogs[0]?.scopeLogs[0]?.logRecords.find((r) => r.eventName === E.reviewVerdicts)
    return record?.attributes.find((attribute) => attribute.key === A.findingSeats)?.value
  }
  const listOfStrings = (values: string[]) => ({
    arrayValue: { values: values.map((stringValue) => ({ stringValue })) }
  })
  expect(
    seatsOf([
      { id: 'F1', severity: 'MAJOR', seat: 'code-reviewer' },
      { id: 'F2', severity: 'MINOR', seat: 'security' }
    ])
  ).toEqual(listOfStrings(['code-reviewer', 'security']))
  expect(
    seatsOf([
      { id: 'F1', severity: 'MAJOR', seat: 'security' },
      { id: 'F2', severity: 'MINOR' }
    ])
  ).toEqual(listOfStrings(['security', '']))
  expect(seatsOf([{ id: 'F1', severity: 'MAJOR' }])).toBeUndefined()
})

const attributeValue = (attributes: { key: string; value: unknown }[] | undefined, key: string) =>
  attributes?.find((attribute) => attribute.key === key)?.value
const listOf = (values: string[]) => ({ arrayValue: { values: values.map((stringValue) => ({ stringValue })) } })

test('a paused event with a cause converts with the cause, and one without converts as before', () => {
  const pause = fixtures.find((e) => e.event === 'paused')!
  const resume = fixtures.find((e) => e.event === 'resumed')!
  const withCause = LogEventSchema.parse({ ...pause, cause: 'forge-timeout' })
  const spanOf = (event: LogEvent) => records([event, resume]).spans[0]
  expect(attributeValue(spanOf(withCause)?.attributes, A.pauseCause)).toEqual({ stringValue: 'forge-timeout' })
  expect(attributeValue(spanOf(withCause)?.attributes, A.pauseWhy)).toEqual({ stringValue: 'escalation' })
  expect(attributeValue(spanOf(withCause)?.events?.[0]?.attributes, A.pauseCause)).toEqual({
    stringValue: 'forge-timeout'
  })
  expect(spanOf(pause)?.attributes.some((a) => a.key === A.pauseCause)).toBe(false)
  expect(spanOf(pause)?.events?.[0]?.attributes.some((a) => a.key === A.pauseCause)).toBe(false)
  expect(() => LogEventSchema.parse({ ...pause, cause: 'invented' })).toThrow()
})

test('a resumed event with a ruling kind converts with the kind, and one without converts as before', () => {
  const pause = fixtures.find((e) => e.event === 'paused')!
  const resume = fixtures.find((e) => e.event === 'resumed')!
  const withKind = LogEventSchema.parse({ ...resume, ruling_kind: 'rerun' })
  const spanOf = (event: LogEvent) => records([pause, event]).spans[0]
  expect(attributeValue(spanOf(withKind)?.attributes, A.rulingKind)).toEqual({ stringValue: 'rerun' })
  expect(spanOf(resume)?.attributes.some((a) => a.key === A.rulingKind)).toBe(false)
})

test('a verdicts_read event with finding categories converts with them in order, and one without converts as before', () => {
  const verdict = fixtures.find((event) => event.event === 'verdicts_read')!
  const categoriesOf = (findings: Record<string, unknown>[]) => {
    const { logs } = records([LogEventSchema.parse({ ...verdict, findings })])
    return attributeValue(logs[0]?.attributes, A.findingCategories)
  }
  expect(
    categoriesOf([
      { id: 'F1', severity: 'MAJOR', category: 'scope' },
      { id: 'F2', severity: 'MINOR' },
      { id: 'F3', severity: 'MINOR', category: 'other' }
    ])
  ).toEqual(listOf(['scope', 'unknown', 'other']))
  expect(categoriesOf([{ id: 'F1', severity: 'MAJOR' }])).toBeUndefined()
  expect(categoriesOf([])).toBeUndefined()
  expect(() => categoriesOf([{ id: 'F1', severity: 'MAJOR', category: 'invented' }])).toThrow()
})

test('a tool_judged event converts to one vinaya.tool.judged record, with the refusal only when it was refused', () => {
  const judged = fixtures.find((event) => event.event === 'tool_judged')!
  const { logs, spans } = records([judged])
  expect(spans).toEqual([])
  expect(logs.map((log) => log.eventName)).toEqual([E.toolJudged])
  const attributes = logs[0]?.attributes
  expect(attributeValue(attributes, A.roundNumber)).toEqual({ intValue: '1' })
  expect(attributeValue(attributes, A.toolName)).toEqual({ stringValue: 'publish_changes' })
  expect(attributeValue(attributes, A.toolJudgedBy)).toEqual(listOf(['commit-header']))
  expect(attributeValue(attributes, A.toolRefusedBy)).toBeUndefined()
  expect(attributeValue(attributes, A.toolRefusalReason)).toBeUndefined()
  const refused = LogEventSchema.parse({
    ...judged,
    judged_by: ['commit-header', 'pr-body'],
    refused_by: 'commit-header',
    refusal_reason: 'multi-line'
  })
  const refusedAttributes = records([refused]).logs[0]?.attributes
  expect(attributeValue(refusedAttributes, A.toolJudgedBy)).toEqual(listOf(['commit-header', 'pr-body']))
  expect(attributeValue(refusedAttributes, A.toolRefusedBy)).toEqual({ stringValue: 'commit-header' })
  expect(attributeValue(refusedAttributes, A.toolRefusalReason)).toEqual({ stringValue: 'multi-line' })
})

test('an earlier line of a round sent back converts to the record the handle writes', () => {
  const event = fixtures.find((fixture) => fixture.event === 'sent_back')!
  const [converted] = records([event]).logs
  expect(converted?.eventName).toBe(E.roundSentBack)
  const values = Object.fromEntries(
    (converted?.attributes ?? []).map((attribute) => [attribute.key, JSON.stringify(attribute.value)])
  )
  expect(values[A.sendBackCause]).toBe('{"stringValue":"round-test"}')
  expect(values[A.roundNumber]).toBe('{"intValue":"1"}')
  expect(values[A.sendBackTestFiles]).toContain('a.test.ts')
  expect(values[A.sendBackTestChanged]).toContain('false')
  expect(values[A.sendBackTestPassed]).toContain('2')
  expect(values[A.sendBackTestsOmitted]).toBeUndefined()
})
