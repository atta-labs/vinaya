import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, spanIdFor, type Timers } from '../src/index.js'
import { createFolderSource } from '../src/reader/folder-source.js'
import { harness } from './helpers.js'

const temp = mkdtempSync(join(tmpdir(), 'log-sdk-carried-on-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

/** A clock and timers a test drives by hand, so no real time passes. */
function fakeTimers(): Timers & { advance(ms: number): void } {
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

/** Two handles on one run id and one local copy folder: the first process, then a later one. */
function twoProcesses(runId: string) {
  const runtimeDir = mkdtempSync(join(temp, 'copy-'))
  const timers = fakeTimers()
  const first = harness({ runId, runtimeDir })
  const later = harness({ runId, runtimeDir, timers })
  const copy = async () => {
    const logs = join(runtimeDir, 'logs')
    const folder = join(logs, readdirSync(logs)[0] as string)
    return (await createFolderSource({ runId, folder }).read()).records
  }
  return { first, later, timers, copy }
}

const T0 = new Date(1_000)

test('a later process carries on the run', async () => {
  const { first, later, timers, copy } = twoProcesses('carried-run')
  first.handle.run.started({ process: 'acme', processVersion: '1', startTime: T0 })
  first.handle.run.stageChanged({ to: 'review' })
  first.handle.round.started({ number: 2, startingCommit: 'abc', startTime: new Date(2_000) })
  first.handle.run.paused({ round: 2, why: 'escalation', startTime: new Date(3_000) })
  const asked = first.handle.person.asked({
    kind: 'strategy',
    key: 'q',
    why: 'two_designs',
    decision: 'pick_one',
    howToAnswer: 'answer it',
    startTime: new Date(4_000)
  })
  expect(first.spans.getFinishedSpans()).toEqual([])

  const ref = later.handle.run.started({ process: 'acme' })
  expect(ref.spanId).toBe(spanIdFor('carried-run', 'run'))
  later.handle.round.ended({ outcome: 'approved', endTime: new Date(5_000) })
  later.handle.run.resumed({ by: 'person', endTime: new Date(6_000) })
  later.handle.person.answered({
    kind: 'strategy',
    spanId: asked.spanId,
    answer: 'option_a',
    by: 'principal',
    endTime: new Date(7_000)
  })
  timers.advance(120_000)
  later.handle.run.ended({ rounds: 2, outcome: 'ready', endTime: new Date(8_000) })
  expect(later.errors).toEqual([])
  expect(first.errors).toEqual([])

  const records = await copy()
  expect(records.filter((r) => r.name === E.runStarted)).toHaveLength(1)
  const spans = later.spans.getFinishedSpans()
  expect(spans.map((s) => s.name).sort()).toEqual([
    'invoke_workflow acme',
    'vinaya.pause',
    'vinaya.person strategy',
    'vinaya.round 2'
  ])
  const byName = (name: string) => spans.find((s) => s.name === name)
  const runSpan = byName('invoke_workflow acme')
  expect(runSpan?.spanContext().spanId).toBe(spanIdFor('carried-run', 'run'))
  expect(runSpan?.startTime).toEqual([1, 0])
  expect(runSpan?.endTime).toEqual([8, 0])
  expect(runSpan?.parentSpanContext).toBeUndefined()
  expect(runSpan?.attributes).toMatchObject({
    [A.processName]: 'acme',
    [A.processVersion]: '1',
    [A.runRounds]: 2,
    [A.runOutcome]: 'ready'
  })
  const round = byName('vinaya.round 2')
  expect(round?.startTime).toEqual([2, 0])
  expect(round?.endTime).toEqual([5, 0])
  expect(round?.parentSpanContext?.spanId).toBe(spanIdFor('carried-run', 'run'))
  expect(round?.attributes).toMatchObject({
    [A.roundNumber]: 2,
    [A.roundStartCommit]: 'abc',
    [A.roundOutcome]: 'approved'
  })
  const pause = byName('vinaya.pause')
  expect(pause?.startTime).toEqual([3, 0])
  expect(pause?.endTime).toEqual([6, 0])
  expect(pause?.attributes).toMatchObject({ [A.roundNumber]: 2, [A.pauseWhy]: 'escalation', [A.pauseBy]: 'person' })
  const person = byName('vinaya.person strategy')
  expect(person?.spanContext().spanId).toBe(asked.spanId)
  expect(person?.startTime).toEqual([4, 0])
  expect(person?.endTime).toEqual([7, 0])
  expect(person?.attributes).toMatchObject({
    [A.personWhy]: 'two_designs',
    [A.personDecision]: 'pick_one',
    [A.personHowToAnswer]: 'answer it',
    [A.personAnswer]: 'option_a',
    [A.answeredBy]: 'principal'
  })
  const events = later.logs.getFinishedLogRecords()
  expect(events.filter((e) => e.eventName === E.runStarted)).toEqual([])
  expect(events.filter((e) => e.eventName === E.alive)).toHaveLength(1)
})

test('a carried-on run keeps its round and stage', () => {
  const { first, later, timers } = twoProcesses('carried-moment')
  first.handle.run.started({ process: 'acme', startTime: T0 })
  first.handle.round.started({ number: 1, startTime: new Date(2_000) })
  first.handle.round.ended({ endTime: new Date(3_000) })
  first.handle.round.started({ number: 2, startTime: new Date(4_000) })
  first.handle.run.stageChanged({ from: 'develop', to: 'review' })
  first.handle.run.stageChanged({ from: 'review', to: 'ready_push' })

  later.handle.run.started({ process: 'acme' })
  later.handle.change.saved({ branch: 'b' })
  timers.advance(120_000)
  const saved = later.logs.getFinishedLogRecords().find((e) => e.eventName === E.changeSaved)
  expect(saved?.attributes[A.round]).toBe(2)
  const alive = later.logs.getFinishedLogRecords().filter((e) => e.eventName === E.alive)
  expect(alive).toHaveLength(1)
  expect(alive[0]?.attributes).toMatchObject({ [A.roundNumber]: 2, [A.phaseName]: 'ready_push' })

  // Its own round and stage calls change them.
  later.handle.round.started({ number: 3 })
  later.handle.run.stageChanged({ to: 'waiting_on_ci' })
  timers.advance(120_000)
  const next = later.logs.getFinishedLogRecords().filter((e) => e.eventName === E.alive)
  expect(next[1]?.attributes).toMatchObject({ [A.roundNumber]: 3, [A.phaseName]: 'waiting_on_ci' })
  expect(later.errors).toEqual([])
})

test('a span with no start anywhere reports through onError and writes nothing', () => {
  const { later } = twoProcesses('carried-none')
  later.handle.round.ended()
  later.handle.run.resumed({ by: 'run' })
  later.handle.person.answered({ kind: 'product', spanId: '1111111111111111', by: 'principal' })
  later.handle.run.ended()
  expect(later.errors).toHaveLength(4)
  expect(later.spans.getFinishedSpans()).toEqual([])
})

test('a carried-on run ends once and sends no alive afterwards', () => {
  const { first, later, timers } = twoProcesses('carried-end')
  first.handle.run.started({ process: 'acme', startTime: T0 })
  first.handle.round.started({ number: 1, startTime: new Date(2_000) })
  later.handle.run.started({ process: 'acme' })
  later.handle.round.ended({ endTime: new Date(3_000) })
  later.handle.round.ended({ endTime: new Date(3_500) })
  later.handle.run.ended({ endTime: new Date(4_000) })
  later.handle.run.ended({ endTime: new Date(4_500) })
  timers.advance(300_000)
  expect(
    later.spans
      .getFinishedSpans()
      .map((s) => s.name)
      .sort()
  ).toEqual(['invoke_workflow acme', 'vinaya.round 1'])
  expect(later.errors).toHaveLength(2)
  expect(later.logs.getFinishedLogRecords().filter((e) => e.eventName === E.alive)).toEqual([])
})

test('a handle that carries on stops its alive at shutdown', async () => {
  const { first, later, timers } = twoProcesses('carried-stop')
  first.handle.run.started({ process: 'acme', startTime: T0 })
  later.handle.run.started({ process: 'acme' })
  await later.handle.shutdown()
  timers.advance(300_000)
  expect(later.logs.getFinishedLogRecords().filter((e) => e.eventName === E.alive)).toEqual([])
})

test('a later process keeps the five start work fields', () => {
  const { first, later } = twoProcesses('carried-work-fields')
  const work = {
    ref: '9',
    tracker: 'github',
    url: 'https://github.com/acme/repo/issues/9',
    group: 'batch-a',
    milestone: 'Goal',
    sources: ['docs/a.md']
  }
  first.handle.run.started({ process: 'acme', work, startTime: T0 })
  later.handle.run.started({ process: 'acme', work })
  later.handle.run.alive()
  const alive = later.logs.getFinishedLogRecords().at(-1)
  for (const [k, v] of Object.entries(work)) {
    expect(alive?.attributes['vinaya.work.' + k]).toEqual(v)
  }
})

test('a carried-on leg that goes back to work without a resume ends the pause when it carried the run on', async () => {
  const { first, later, timers } = twoProcesses('carried-pause-moved-on')
  first.handle.run.started({ process: 'acme', startTime: T0 })
  first.handle.round.started({ number: 3, startTime: new Date(2_000) })
  first.handle.run.paused({ round: 3, why: 'infrastructure', startTime: new Date(3_000) })

  later.handle.run.started({ process: 'acme' })
  const carriedAt = timers.now()
  timers.advance(5_000)
  later.handle.run.stageChanged({ to: 'develop' })
  later.handle.run.ended({ outcome: 'ready', endTime: new Date(carriedAt + 60_000) })
  expect(later.errors).toEqual([])

  const pauses = later.spans.getFinishedSpans().filter((s) => s.name === 'vinaya.pause')
  expect(pauses).toHaveLength(1)
  expect(pauses[0]?.startTime).toEqual([3, 0])
  expect(pauses[0]?.endTime).toEqual([Math.floor(carriedAt / 1000), (carriedAt % 1000) * 1e6])
  expect(pauses[0]?.attributes).toMatchObject({
    [A.pauseBy]: 'run',
    [A.pauseWhy]: 'infrastructure',
    [A.roundNumber]: 3
  })
})

test('a pause cause and a ruling kind reach the span a later process ends, by resume, by moving on and by the run end', () => {
  // Resumed by the later process, with a ruling kind.
  const a = twoProcesses('carried-cause-resumed')
  a.first.handle.run.started({ process: 'acme', startTime: T0 })
  a.first.handle.run.paused({ why: 'infrastructure', cause: 'flaky-test', startTime: new Date(3_000) })
  a.later.handle.run.started({ process: 'acme' })
  a.later.handle.run.resumed({ by: 'person', rulingKind: 'rerun' })
  expect(a.later.errors).toEqual([])
  const [resumed] = a.later.spans.getFinishedSpans().filter((s) => s.name === 'vinaya.pause')
  expect(resumed?.attributes).toMatchObject({ [A.pauseCause]: 'flaky-test', [A.rulingKind]: 'rerun' })

  // Moved on without a resume: the cause is taken up from the copy.
  const b = twoProcesses('carried-cause-moved-on')
  b.first.handle.run.started({ process: 'acme', startTime: T0 })
  b.first.handle.run.paused({ why: 'infrastructure', cause: 'usage-limit', startTime: new Date(3_000) })
  b.later.handle.run.started({ process: 'acme' })
  b.later.handle.run.stageChanged({ to: 'develop' })
  b.later.handle.run.ended({ outcome: 'ready' })
  expect(b.later.errors).toEqual([])
  const [movedOn] = b.later.spans.getFinishedSpans().filter((s) => s.name === 'vinaya.pause')
  expect(movedOn?.attributes[A.pauseCause]).toBe('usage-limit')

  // Still open when the run ends in the same process that began it.
  const c = twoProcesses('carried-cause-run-end')
  c.first.handle.run.started({ process: 'acme', startTime: T0 })
  c.first.handle.run.paused({ why: 'infrastructure', cause: 'dirty-worktree', startTime: new Date(3_000) })
  c.first.handle.run.ended({ outcome: 'stopped' })
  const [ended] = c.first.spans.getFinishedSpans().filter((s) => s.name === 'vinaya.pause')
  expect(ended?.attributes[A.pauseCause]).toBe('dirty-worktree')
})

test('a resume after a carried-on leg moved on ends the pause once, with no error', () => {
  const { first, later } = twoProcesses('carried-pause-resumed-late')
  first.handle.run.started({ process: 'acme', startTime: T0 })
  first.handle.run.paused({ why: 'escalation', startTime: new Date(3_000) })

  later.handle.run.started({ process: 'acme' })
  later.handle.run.stageChanged({ to: 'develop' })
  later.handle.run.resumed({ by: 'person' })
  later.handle.run.ended({ outcome: 'stopped' })
  expect(later.errors).toEqual([])
  expect(later.spans.getFinishedSpans().filter((s) => s.name === 'vinaya.pause')).toHaveLength(1)
})

test('a cancel from another process ends the run with the pause and round it left open', () => {
  const { first, later } = twoProcesses('cancelled-while-paused')
  first.handle.run.started({ process: 'acme', startTime: T0 })
  first.handle.round.started({ number: 1, startTime: new Date(2_000) })
  first.handle.run.paused({ round: 1, why: 'infrastructure', startTime: new Date(3_000) })

  later.handle.run.cancelled({ round: 1, by: 'person' })
  later.handle.run.ended({ outcome: 'stopped', endTime: new Date(9_000) })
  expect(later.errors).toEqual([])

  const spans = later.spans.getFinishedSpans()
  const pause = spans.find((s) => s.name === 'vinaya.pause')
  expect(pause?.endTime).toEqual([9, 0])
  expect(pause?.attributes[A.pauseBy]).toBe('run')
  const round = spans.find((s) => s.name === 'vinaya.round 1')
  expect(round?.endTime).toEqual([9, 0])
  expect(round?.attributes[A.roundOutcome]).toBe('stopped')
  expect(spans.find((s) => s.name === 'invoke_workflow acme')?.attributes[A.runOutcome]).toBe('stopped')
})

test('a run that ends in its own process ends the round it left open as stopped', () => {
  const { first } = twoProcesses('own-round-open')
  first.handle.run.started({ process: 'acme', startTime: T0 })
  first.handle.round.started({ number: 2, startTime: new Date(2_000) })
  first.handle.run.ended({ outcome: 'stopped', endTime: new Date(4_000) })
  expect(first.errors).toEqual([])
  const round = first.spans.getFinishedSpans().find((s) => s.name === 'vinaya.round 2')
  expect(round?.endTime).toEqual([4, 0])
  expect(round?.attributes[A.roundOutcome]).toBe('stopped')
})

test('a span and its started event carry one start time, so an ended round never reads as open', async () => {
  const { first, copy } = twoProcesses('one-start-time')
  // A wall clock a millisecond on at every read, as a loaded machine's can be between two reads of one start.
  const wall = Date.now
  let tick = wall()
  Date.now = () => ++tick
  try {
    first.handle.run.started({ process: 'acme', processVersion: '1' })
    for (const number of [1, 2]) {
      first.handle.round.started({ number })
      first.handle.round.ended({ outcome: 'changes-requested' })
    }
    first.handle.run.ended({ outcome: 'ready' })
  } finally {
    Date.now = wall
  }
  await first.handle.shutdown()
  const records = await copy()
  const spans = records.filter((r) => r.kind === 'span')
  for (const started of records.filter((r) => r.kind === 'started')) {
    const span = spans.find((r) => r.spanId === started.spanId)
    expect(span?.startTime).toBe(started.time)
  }
  // Each round is ended once: the run's end found no round still open.
  const names = spans.map((r) => r.name)
  expect(names.filter((n) => n === 'vinaya.round 1')).toHaveLength(1)
  expect(names.filter((n) => n === 'vinaya.round 2')).toHaveLength(1)
})
