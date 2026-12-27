import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spanIdFor, traceIdFor } from '../src/contract/ids.js'
import { SEND_BACK_CAUSES } from '../src/contract/vocabulary.js'
import type { Timers } from '../src/index.js'
import { harness, spanNamed } from './helpers.js'

/** A clock and timers a test drives by hand, so no real time passes. */
function fakeTimers(): Timers & { advance(ms: number): void; pending(): number } {
  let now = 1_000_000
  let next = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = next++
      timers.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout(id) {
      timers.delete(id as number)
    },
    pending: () => timers.size,
    advance(ms) {
      const target = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
        if (due === undefined) break
        timers.delete(due[0])
        now = Math.max(now, due[1].at)
        due[1].fn()
      }
      now = target
    }
  }
}

const alive = (h: ReturnType<typeof harness>) =>
  h.logs.getFinishedLogRecords().filter((e) => e.eventName === 'vinaya.run.alive')

test('run, round and phase make spans with the right parentage', () => {
  const { handle, spans, errors } = harness()
  const run = handle.run.started({ process: 'acme' })
  const round = handle.round.started({ number: 1 })
  handle.phase.ended({ phase: 'review' })
  handle.round.ended()
  handle.run.ended()
  expect(errors).toEqual([])

  const [runSpan] = spanNamed(spans, 'invoke_workflow acme')
  const [roundSpan] = spanNamed(spans, 'vinaya.round 1')
  const [phaseSpan] = spanNamed(spans, 'vinaya.phase review')
  expect(runSpan?.spanContext().spanId).toBe(run.spanId)
  expect(run.spanId).toBe(spanIdFor('run-1', 'run'))
  expect(runSpan?.parentSpanContext).toBeUndefined()
  expect(roundSpan?.parentSpanContext?.spanId).toBe(run.spanId)
  expect(roundSpan?.spanContext().spanId).toBe(round.spanId)
  expect(phaseSpan?.parentSpanContext?.spanId).toBe(round.spanId)
  expect(runSpan?.attributes['gen_ai.operation.name']).toBe('invoke_workflow')
  expect(roundSpan?.attributes['vinaya.round.number']).toBe(1)
  expect(phaseSpan?.attributes['vinaya.phase.name']).toBe('review')
  for (const s of spans.getFinishedSpans()) expect(s.spanContext().traceId).toBe(traceIdFor('run-1'))
})

test('a run with no process is the bare workflow span', () => {
  const { handle, spans } = harness()
  handle.run.started()
  handle.run.ended()
  expect(spanNamed(spans, 'invoke_workflow')).toHaveLength(1)
})

test('every span start emits a started event with the span trace and span id', () => {
  const { handle, logs } = harness()
  const run = handle.run.started()
  const round = handle.round.started({ number: 2 })
  const events = logs.getFinishedLogRecords()
  expect(events.map((e) => e.eventName)).toEqual(['vinaya.run.started', 'vinaya.round.started'])
  for (const [e, ref] of [
    [events[0], run],
    [events[1], round]
  ] as const) {
    expect(e?.spanContext?.traceId).toBe(ref.traceId)
    expect(e?.spanContext?.spanId).toBe(ref.spanId)
  }
})

test('two handles given the same run id write into the same trace', () => {
  const a = harness()
  const b = harness()
  a.handle.run.started()
  b.handle.round.started({ number: 1 })
  a.handle.run.ended()
  b.handle.round.ended()
  expect(a.spans.getFinishedSpans()[0]?.spanContext().traceId).toBe(
    b.spans.getFinishedSpans()[0]?.spanContext().traceId
  )
  expect(a.handle.traceId).toBe(traceIdFor('run-1'))
})

test('single moments are events on the run span', () => {
  const { handle, logs } = harness()
  handle.run.started()
  handle.run.alive()
  handle.run.stageChanged({ from: 'develop', to: 'review' })
  handle.run.exited({ kind: 'finished', code: 3 })
  const events = logs.getFinishedLogRecords()
  expect(events.map((e) => e.eventName)).toEqual([
    'vinaya.run.started',
    'vinaya.run.alive',
    'vinaya.run.stage_changed',
    'vinaya.run.exited'
  ])
  expect(events[2]?.attributes['vinaya.stage.to']).toBe('review')
  expect(events[3]?.attributes['vinaya.exit.code']).toBe(3)
  expect(events[3]?.attributes['vinaya.exit.kind']).toBe('finished')
})

test('a pause and its resume are one vinaya.pause span under the run', () => {
  const { handle, spans, errors } = harness()
  const run = handle.run.started()
  handle.round.started({ number: 2 })
  handle.run.paused({ why: 'escalation', startTime: new Date(1_000) })
  handle.run.resumed({ by: 'person', endTime: new Date(5_000) })
  expect(errors).toEqual([])
  const pauses = spanNamed(spans, 'vinaya.pause')
  expect(pauses).toHaveLength(1)
  expect(pauses[0]?.parentSpanContext?.spanId).toBe(run.spanId)
  expect(pauses[0]?.attributes['vinaya.round.number']).toBe(2)
  expect(pauses[0]?.attributes['vinaya.pause.why']).toBe('escalation')
  expect(pauses[0]?.attributes['vinaya.pause.by']).toBe('person')
  expect(pauses[0]?.duration).toEqual([4, 0])
})

test('a verified pause cause is its own record beside the reported pause', () => {
  const { handle, logs, spans, errors } = harness()
  handle.run.started()
  const pause = handle.run.paused({ why: 'escalation', startTime: new Date(1_000) })
  handle.run.pauseVerified({ cause: 'flaky-test', verifier: 'operator', evidence: 'passed on rerun' })
  handle.run.resumed({ by: 'person', endTime: new Date(5_000) })
  expect(errors).toEqual([])
  const verified = logs.getFinishedLogRecords().filter((r) => r.eventName === 'vinaya.pause.verified')
  expect(verified).toHaveLength(1)
  expect(verified[0]?.attributes).toMatchObject({
    'vinaya.pause.cause': 'flaky-test',
    'vinaya.pause.verifier': 'operator',
    'vinaya.pause.evidence': 'passed on rerun'
  })
  expect(verified[0]?.spanContext?.spanId).toBe(pause.spanId)
  const started = logs.getFinishedLogRecords().filter((r) => r.eventName === 'vinaya.pause.started')
  expect(started).toHaveLength(1)
  expect(started[0]?.attributes['vinaya.pause.cause']).toBeUndefined()
  expect(spanNamed(spans, 'vinaya.pause')[0]?.attributes['vinaya.pause.why']).toBe('escalation')
})

test('a verified pause cause outside the list is refused, naming the list', () => {
  const { handle, logs, errors } = harness()
  handle.run.started()
  handle.run.pauseVerified({ cause: 'bogus' as never, verifier: 'operator' })
  expect(String((errors[0] as Error).message)).toContain('forge-timeout')
  expect(logs.getFinishedLogRecords().some((r) => r.eventName === 'vinaya.pause.verified')).toBe(false)
})

test('a pause resumed by a second handle is still one span, with the round and why', () => {
  const first = harness()
  const second = harness()
  const pause = first.handle.run.paused({ round: 2, why: 'escalation', startTime: new Date(1_000) })
  expect(spanNamed(first.spans, 'vinaya.pause')).toHaveLength(0)
  second.handle.run.resumed({
    pause,
    by: 'run',
    startTime: new Date(1_000),
    round: 2,
    why: 'escalation',
    endTime: new Date(3_000)
  })
  expect(first.errors).toEqual([])
  expect(second.errors).toEqual([])
  const [span] = spanNamed(second.spans, 'vinaya.pause')
  expect(span?.spanContext().spanId).toBe(pause.spanId)
  expect(span?.spanContext().traceId).toBe(traceIdFor('run-1'))
  expect(span?.attributes['vinaya.round.number']).toBe(2)
  expect(span?.attributes['vinaya.pause.why']).toBe('escalation')
  expect(span?.attributes['vinaya.pause.by']).toBe('run')
})

test('a pause with a cause carries it on its start record and its span; a resume writes the ruling kind', () => {
  const { handle, spans, logs, errors } = harness()
  handle.run.paused({ why: 'infrastructure', cause: 'forge-timeout', startTime: new Date(1_000) })
  handle.run.resumed({ by: 'person', rulingKind: 'continue', endTime: new Date(5_000) })
  expect(errors).toEqual([])
  const started = logs.getFinishedLogRecords().find((r) => r.eventName === 'vinaya.pause.started')
  expect(started?.attributes['vinaya.pause.cause']).toBe('forge-timeout')
  const [span] = spanNamed(spans, 'vinaya.pause')
  expect(span?.attributes['vinaya.pause.cause']).toBe('forge-timeout')
  expect(span?.attributes['vinaya.ruling.kind']).toBe('continue')
})

test('a pause with no cause, or a cause or ruling kind outside the lists, writes no such attribute and never throws', () => {
  const { handle, spans, logs, errors } = harness()
  handle.run.paused({ why: 'x', cause: 'not-a-cause' as never, startTime: new Date(1_000) })
  handle.run.resumed({ by: 'run', rulingKind: 'not-a-kind' as never, endTime: new Date(5_000) })
  handle.run.paused({ why: 'y', round: 2, startTime: new Date(6_000) })
  handle.run.resumed({ by: 'run', endTime: new Date(7_000) })
  expect(errors).toEqual([])
  const started = logs.getFinishedLogRecords().filter((r) => r.eventName === 'vinaya.pause.started')
  expect(started).toHaveLength(2)
  for (const r of started) expect('vinaya.pause.cause' in r.attributes).toBe(false)
  for (const span of spanNamed(spans, 'vinaya.pause')) {
    expect('vinaya.pause.cause' in span.attributes).toBe(false)
    expect('vinaya.ruling.kind' in span.attributes).toBe(false)
  }
})

test('a resume with no known start is refused and recorded nowhere', () => {
  const { handle, spans, errors } = harness()
  handle.run.resumed({ pause: { traceId: traceIdFor('run-1'), spanId: spanIdFor('run-1', 'pause') }, by: 'person' })
  expect(spanNamed(spans, 'vinaya.pause')).toHaveLength(0)
  expect(errors).toHaveLength(1)
})

const pauseStarts = (h: ReturnType<typeof harness>) =>
  h.logs.getFinishedLogRecords().filter((r) => r.eventName === 'vinaya.pause.started')

test('two pauses of one round are two spans with their own times and rulings', () => {
  const h = harness()
  h.handle.run.started()
  h.handle.round.started({ number: 2 })
  const first = h.handle.run.paused({ why: 'escalation', startTime: new Date(1_000) })
  h.handle.run.resumed({ by: 'person', rulingKind: 'continue', endTime: new Date(3_000) })
  const second = h.handle.run.paused({ why: 'escalation', startTime: new Date(10_000) })
  h.handle.run.resumed({ by: 'run', endTime: new Date(17_000) })
  expect(h.errors).toEqual([])
  expect(first.spanId).toBe(spanIdFor('run-1', 'pause:round:2'))
  expect(second.spanId).toBe(spanIdFor('run-1', 'pause:round:2:2'))
  const spans = spanNamed(h.spans, 'vinaya.pause')
  expect(spans.map((s) => s.spanContext().spanId)).toEqual([first.spanId, second.spanId])
  expect(spans.map((s) => s.duration)).toEqual([
    [2, 0],
    [7, 0]
  ])
  expect(spans.map((s) => s.attributes['vinaya.ruling.kind'])).toEqual(['continue', undefined])
  expect(spans.map((s) => s.attributes['vinaya.pause.by'])).toEqual(['person', 'run'])
})

test('two pauses of one round stay two when a second process resumes the second one', () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-two-pauses-'))
  try {
    const first = harness({ runtimeDir })
    first.handle.run.started({ startTime: new Date(500) })
    first.handle.run.paused({ round: 2, why: 'escalation', startTime: new Date(1_000) })
    first.handle.run.resumed({ by: 'person', rulingKind: 'continue', endTime: new Date(3_000) })
    const open = first.handle.run.paused({ round: 2, why: 'escalation', startTime: new Date(10_000) })

    const later = harness({ runtimeDir })
    later.handle.run.started()
    later.handle.run.resumed({ by: 'person', rulingKind: 'answer', endTime: new Date(12_000) })
    const third = later.handle.run.paused({ round: 2, why: 'escalation', startTime: new Date(20_000) })
    expect(first.errors).toEqual([])
    expect(later.errors).toEqual([])
    const [span] = spanNamed(later.spans, 'vinaya.pause')
    expect(span?.spanContext().spanId).toBe(open.spanId)
    expect(open.spanId).toBe(spanIdFor('run-1', 'pause:round:2:2'))
    expect(span?.startTime).toEqual([10, 0])
    expect(span?.endTime).toEqual([12, 0])
    expect(span?.attributes['vinaya.ruling.kind']).toBe('answer')
    expect(third.spanId).toBe(spanIdFor('run-1', 'pause:round:2:3'))
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})

test('two pauses of one round need an end between: the same pause written again stays one', () => {
  const h = harness()
  h.handle.run.started()
  const first = h.handle.run.paused({ round: 2, why: 'escalation', startTime: new Date(1_000) })
  const again = h.handle.run.paused({ round: 2, why: 'escalation', startTime: new Date(2_000) })
  expect(again).toEqual(first)
  expect(pauseStarts(h)).toHaveLength(1)
  h.handle.run.resumed({ by: 'person', endTime: new Date(5_000) })
  expect(h.errors).toEqual([])
  const spans = spanNamed(h.spans, 'vinaya.pause')
  expect(spans).toHaveLength(1)
  expect(spans[0]?.startTime).toEqual([1, 0])
})

test('a caller that names its own pause key keeps it', () => {
  const h = harness()
  h.handle.run.started()
  const first = h.handle.run.paused({ key: 'mine', startTime: new Date(1_000) })
  h.handle.run.resumed({ by: 'run', endTime: new Date(2_000) })
  const second = h.handle.run.paused({ key: 'mine', startTime: new Date(3_000) })
  expect(second.spanId).toBe(first.spanId)
  expect(first.spanId).toBe(spanIdFor('run-1', 'mine'))
})

test('alive is sent after two minutes with no record, and again every two minutes of silence', () => {
  const timers = fakeTimers()
  const h = harness({ timers })
  h.handle.run.started()
  h.handle.round.started({ number: 4 })
  h.handle.run.stageChanged({ to: 'review' })
  timers.advance(119_000)
  expect(alive(h)).toHaveLength(0)
  timers.advance(2_000)
  expect(alive(h)).toHaveLength(1)
  expect(alive(h)[0]?.attributes['vinaya.round.number']).toBe(4)
  expect(alive(h)[0]?.attributes['vinaya.phase.name']).toBe('review')
  timers.advance(120_000)
  expect(alive(h)).toHaveLength(2)
  expect(h.errors).toEqual([])
})

test('a busy run sends no alive', () => {
  const timers = fakeTimers()
  const h = harness({ timers })
  h.handle.run.started()
  for (let i = 0; i < 10; i++) {
    timers.advance(100_000)
    h.handle.run.stageChanged({ to: 'develop' })
  }
  expect(alive(h)).toHaveLength(0)
})

test('alive stops when the run ends, and when the handle shuts down', async () => {
  const ended = fakeTimers()
  const a = harness({ timers: ended })
  a.handle.run.started()
  a.handle.run.ended()
  expect(ended.pending()).toBe(0)
  ended.advance(600_000)
  expect(alive(a)).toHaveLength(0)

  const shut = fakeTimers()
  const b = harness({ timers: shut })
  b.handle.run.started()
  await b.handle.shutdown()
  expect(shut.pending()).toBe(0)
  shut.advance(600_000)
  expect(alive(b)).toHaveLength(0)
})

test('a handle that was never given a run sends no alive and holds no timer', () => {
  const timers = fakeTimers()
  const h = harness({ timers })
  h.handle.round.started({ number: 1 })
  expect(timers.pending()).toBe(0)
})

test('a round sent back is one record with the round, the cause and the failing test files', () => {
  const { handle, logs, errors } = harness()
  handle.round.started({ number: 2 })
  handle.round.sentBack({
    round: 2,
    cause: 'round-test',
    tests: Array.from({ length: 11 }, (_, i) => ({ file: `t${i}.test.ts`, runs: 2, passed: 1, failed: 1 })),
    testsOmitted: 3
  })
  handle.round.sentBack({ round: 2, cause: 'nonsense' as never })
  const [sent, outside, ...rest] = logs.getFinishedLogRecords().filter((l) => l.eventName === 'vinaya.round.sent_back')
  expect(rest).toEqual([])
  expect(sent?.attributes).toMatchObject({
    'vinaya.round.number': 2,
    'vinaya.send_back.cause': 'round-test',
    'vinaya.send_back.tests_omitted': 4
  })
  expect(sent?.attributes['vinaya.send_back.test_files']).toHaveLength(10)
  expect(sent?.attributes['vinaya.send_back.test_changed']).toContain('unknown')
  expect(outside?.attributes['vinaya.send_back.cause']).toBe('unknown')
  expect(outside?.attributes['vinaya.send_back.test_files']).toBeUndefined()
  expect(errors).toEqual([])
})

test('each cause of a round sent back is written as it is given', () => {
  const { handle, logs, errors } = harness()
  for (const cause of SEND_BACK_CAUSES) handle.round.sentBack({ round: 1, cause })
  expect(logs.getFinishedLogRecords().map((l) => l.attributes['vinaya.send_back.cause'])).toEqual([...SEND_BACK_CAUSES])
  expect(errors).toEqual([])
})
