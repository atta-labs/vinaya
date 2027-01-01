import { describe, expect, test } from 'bun:test'
import type { JudgementFact, StartFact } from '../statistics/store'
import { type CheckJudged, known, type RunSummary, unknown } from '../statistics/summary'
import { askedQuestion } from './advice.fixture'
import { computeFindings, DEFAULT_THRESHOLDS, type Finding } from './findings'
import { findingStates, type FindingStatesInput, type Investigation, type JudgedFinding } from './state'

const U = <T = never>(reason = 'not recorded') => unknown<T>(reason)

/** The time of a run or a record: hours after the start of 2026. */
const at = (hours: number) => new Date(Date.UTC(2026, 0, 1) + hours * 3_600_000).toISOString()

let ids = 0

function run(hour: number, extra: Partial<RunSummary> = {}): RunSummary {
  const id = `r${ids++}`
  return {
    runId: known(id),
    traceId: `trace-${id}`,
    workRef: known(`task-${id}`),
    startedAt: known(at(hour)),
    endedAt: known(at(hour + 0.5)),
    finished: true,
    outcome: known('ok'),
    stopRule: known('approved'),
    rounds: known(2),
    totalMs: known(600000),
    timeToGreenMs: known(500000),
    pauses: 0,
    waitedMs: known(0),
    seats: [],
    agentClockMs: U(),
    roundSummaries: [],
    checks: U(),
    failedNames: U(),
    notPassed: [],
    checkTimeMs: U(),
    phaseTimeMs: U(),
    processName: U(),
    processVersion: known('1'),
    flowVersion: U(),
    processDigest: U(),
    pullRequestNumber: U(),
    pullRequestState: U(),
    reverts: 0,
    incidents: 0,
    ...extra
  }
}

const judged = (refusals: number): CheckJudged => ({
  toolCalls: known(10),
  toolRefused: known(refusals),
  refusalReasons: known<Record<string, number>>(refusals === 0 ? {} : { held: refusals }),
  checkRuns: known(4),
  notPassed: known(0)
})

/** A run that recorded the check, with or without a refusal of it. */
const hit = (hour: number, extra: Partial<RunSummary> = {}) =>
  run(hour, { checkJudged: known({ guard: judged(1) }), ...extra })
const clean = (hour: number, extra: Partial<RunSummary> = {}) =>
  run(hour, { checkJudged: known({ guard: judged(0) }), ...extra })
const many = (n: number, of: (hour: number) => RunSummary, from: number) =>
  Array.from({ length: n }, (_, i) => of(from + i))

/** The run of a linked task that records its merge; it records no check, so it is on neither side. */
const merge = (issue: number | string, hour: number) =>
  run(hour - 1, { workRef: known(String(issue)), mergedAt: known(at(hour)) })

const KEY = 'check-refusal:guard:held'
const ref = { kind: 'check-refusal', key: KEY }

let events = 0
const record = (hour: number, extra: Partial<JudgementFact>): JudgementFact => ({
  record: 'judgement',
  eventId: `e${String(events++).padStart(4, '0')}`,
  at: at(hour),
  finding: ref,
  judged: 'state',
  value: 'planned',
  issue: null,
  proposalId: null,
  name: 'Ada',
  reason: 'because',
  ...extra
})
const planned = (issue: number, hour = 5, extra: Partial<JudgementFact> = {}) => record(hour, { issue, ...extra })

const shownOf = (summaries: readonly RunSummary[], starts: readonly StartFact[] = []): readonly Finding[] =>
  computeFindings(summaries, {}, DEFAULT_THRESHOLDS, false, starts).findings

function judge(
  summaries: RunSummary[],
  extra: Partial<FindingStatesInput> & { key?: string } = {}
): JudgedFinding & { finding: Finding } {
  const { key = KEY, ...input } = extra
  const findings = input.findings ?? shownOf(summaries, input.starts)
  const states = findingStates({
    findings,
    summaries,
    starts: [],
    records: [],
    investigations: [],
    thresholds: DEFAULT_THRESHOLDS,
    ...input
  })
  const finding = findings.find((f) => f.key === key) as Finding
  return { ...(states.get(key) as JudgedFinding), finding }
}

/** Three of three runs refused before hour 10: the old rate is one, so five later runs are enough. */
const before = () => many(3, hit, 0)
const linked = () => [planned(41)]

describe('the state of a finding', () => {
  test('the number of expected affected runs stands beside the other thresholds', () => {
    expect(DEFAULT_THRESHOLDS.expectedRuns).toBe(5)
  })

  test('open: no task is linked and too little work ran since it was seen', () => {
    const result = judge([...before(), ...many(4, clean, 20)])
    expect(result.state).toMatchObject({ name: 'open', words: 'open', laterRuns: null })
    expect([result.valid, result.linkedTasks]).toEqual([null, []])
  })

  test('quiet: no task is linked and enough work ran since it was last seen', () => {
    const result = judge([...before(), ...many(5, clean, 20)])
    expect(result.state).toMatchObject({ name: 'quiet', since: at(2), laterRuns: 5 })
    expect(result.state.words).toBe('quiet: not seen since 2026-01-01; 5 later runs could have shown it')
  })

  test('enough work follows the old rate: at one in two, ten later runs', () => {
    const old = [...before(), ...many(3, clean, 3)]
    // The last refusal is at hour 2, so only the three runs up to it make the old rate.
    const mixed = [hit(0), clean(1), hit(2), clean(3), hit(4), clean(5)]
    expect(judge([...old, ...many(2, clean, 20)]).state.name).toBe('quiet')
    const records = linked()
    expect(judge([...mixed, merge(41, 10), ...many(8, clean, 20)], { records }).state.name).toBe('merged-too-early')
    expect(judge([...mixed, merge(41, 10), ...many(10, clean, 20)], { records }).state.name).toBe('fixed')
  })

  test('planned: a linked task is not merged, and the state says its merge is not recorded', () => {
    const result = judge([...before(), merge(41, 10), ...many(9, clean, 20)], {
      records: [planned(41), planned(42)]
    })
    expect(result.state).toMatchObject({
      name: 'planned',
      words: 'planned: the merge of task #42 is not recorded',
      mergeNotRecorded: [42]
    })
    expect(result.linkedTasks).toEqual([
      { issue: 41, proposalId: null, mergedAt: at(10) },
      { issue: 42, proposalId: null, mergedAt: null }
    ])
  })

  test('merged, too early to tell: silence alone is never called fixed', () => {
    const result = judge([...before(), merge(41, 10), ...many(4, clean, 20)], { records: linked() })
    expect(result.state).toMatchObject({ name: 'merged-too-early', since: at(10), laterRuns: 4 })
    expect(result.state.words).toBe(
      'merged, too early to tell: not seen since the task was merged on 2026-01-01; 4 later runs could have shown it'
    )
  })

  test('fixed: enough work ran since the last merge and the finding was not seen', () => {
    const result = judge([...before(), merge('o/r#41', 10), merge(42, 12), ...many(5, clean, 20)], {
      records: [planned(41), planned(42)]
    })
    expect(result.state).toMatchObject({ name: 'fixed', since: at(12), laterRuns: 5 })
    expect(result.state.words).toBe(
      'fixed: not seen since the task was merged on 2026-01-01; 5 later runs could have shown it'
    )
  })

  test('came back: a run started after the last merge shows it', () => {
    const again = hit(30)
    const result = judge([...before(), merge(41, 10), ...many(5, clean, 20), again], { records: linked() })
    expect(result.state).toMatchObject({ name: 'came-back', since: at(10) })
    expect(result.history.at(-1)).toEqual({ event: 'return', at: at(30), runId: again.traceId.slice('trace-'.length) })
  })

  test('a run that started before the merge and ended after it is on neither side', () => {
    const spanning = (of: typeof hit) => of(9, { endedAt: known(at(11)) })
    const records = linked()
    // As a refusal it is not a return; as a clean run it does not lower the old rate or count as later work.
    const seen = judge([...before(), spanning(hit), merge(41, 10), ...many(5, clean, 20)], { records })
    expect(seen.state).toMatchObject({ name: 'fixed', laterRuns: 5 })
    const quietOne = judge([...before(), spanning(clean), merge(41, 10), ...many(5, clean, 20)], { records })
    expect(quietOne.state).toMatchObject({ name: 'fixed', laterRuns: 5 })
  })

  test('a run that lacks the counted figure changes neither the old rate nor the number of later runs', () => {
    const lacking = [...many(20, run, 3), ...many(20, run, 40)]
    const result = judge([...before(), merge(41, 10), ...many(5, clean, 20), ...lacking], { records: linked() })
    expect(result.state).toMatchObject({ name: 'fixed', laterRuns: 5 })
    const short = judge([...before(), merge(41, 10), ...many(4, clean, 20), ...lacking], { records: linked() })
    expect(short.state).toMatchObject({ name: 'merged-too-early', laterRuns: 4 })
  })

  const review = (hour: number, blocking: number) => ({
    at: known(at(hour)),
    allApproved: blocking === 0,
    blocking,
    blockingKinds: Array.from({ length: blocking }, () => 'bug')
  })
  const reviewed = (hour: number, blocking: number, extra: Partial<RunSummary> = {}) =>
    run(hour, { reviews: [review(hour + 0.25, blocking)], ...extra })

  test('a later run that only supplies the next review of a send-back does not show the finding', () => {
    const task = { workRef: known('task-x') }
    const key = 'review-send-back:blocking-remarks'
    const sentBack = reviewed(0, 1, task)
    const approved = reviewed(20, 0, task)
    const result = judge([sentBack, approved, merge(41, 10)], { key, records: forKey('review-send-back', key) })
    expect(result.finding.runIds).toContain(approved.traceId.slice('trace-'.length))
    expect(result.state).toMatchObject({ name: 'merged-too-early', laterRuns: 1 })
    expect(result.history.map((entry) => entry.event)).not.toContain('return')
    // With no task, the silence is counted from the review that was sent back, so that later run counts.
    const unlinked = judge([sentBack, approved, ...many(4, (hour) => reviewed(hour, 0), 30)], { key })
    expect(unlinked.state).toMatchObject({ name: 'quiet', since: at(0.25), laterRuns: 5 })
  })

  test('a wait that ended after the merge is never fixed, though no later run shows it', () => {
    const change = (hour: number, number: number, mergedHour: number) =>
      run(hour, {
        pullRequestNumber: known(number),
        pullRequestState: known('merged'),
        publishedAt: known(at(hour + 0.5)),
        mergedAt: known(at(mergedHour))
      })
    const key = 'merge-wait:after-publication'
    const runs = [change(0, 1, 12), ...many(5, (hour) => change(hour, hour, hour + 0.5), 20), merge(41, 10)]
    const result = judge(runs, { key, records: forKey('merge-wait', key) })
    expect(result.finding.lastSeen).toBe(at(12))
    expect(result.state).toMatchObject({ name: 'open', words: 'open' })
  })

  test('dismissed comes before every other state, and a reopen ends the links', () => {
    const runs = [...before(), merge(41, 10), ...many(5, clean, 20), hit(30)]
    const dismiss = record(31, { value: 'dismissed', reason: 'not worth it' })
    expect(judge(runs, { records: [planned(41), dismiss] }).state.name).toBe('dismissed')
    const reopened = judge(runs, { records: [planned(41), dismiss, record(32, { value: 'reopened' })] })
    expect([reopened.state.name, reopened.linkedTasks]).toEqual(['open', []])
    expect(reopened.history.filter((entry) => entry.event === 'merge')).toEqual([
      { event: 'merge', at: at(10), issue: 41 }
    ])
  })

  test('the state is told from all runs, whatever runs made the finding shown', () => {
    const runs = [...before(), merge(41, 10), hit(20)]
    const period = computeFindings(runs, { from: at(15) }, { ...DEFAULT_THRESHOLDS, minRuns: 1, refusals: 1 }).findings
    expect(judge(runs, { findings: period, records: linked() }).state.name).toBe('came-back')
  })

  test('the history is oldest first: first seen, investigations, judgements, merge and return', () => {
    const investigations: Investigation[] = [
      { kind: 'check-refusal', key: KEY, proposalId: 'p2', at: at(4) },
      { kind: 'check-refusal', key: KEY, proposalId: 'p1', at: at(3) },
      { kind: 'check-refusal', key: 'check-refusal:other:x', proposalId: 'p3', at: at(3) }
    ]
    const mark = record(6, { judged: 'valid', value: 'real', reason: 'seen twice' })
    const result = judge([...before(), merge(41, 10), hit(20)], {
      records: [mark, planned(41)],
      investigations
    })
    expect(result.valid).toBe('real')
    expect(result.history.map((entry) => [entry.event, entry.at])).toEqual([
      ['first-seen', at(0)],
      ['investigation', at(3)],
      ['investigation', at(4)],
      ['judgement', at(5)],
      ['judgement', at(6)],
      ['merge', at(10)],
      ['return', at(20)]
    ])
    expect(result.history[4]).toMatchObject({ name: 'Ada', reason: 'seen twice', value: 'real' })
  })

  const forKey = (kind: string, key: string) => [
    planned(41, 5, { finding: { kind, key } }),
    record(6, { judged: 'valid', value: 'noise', finding: { kind, key } })
  ]

  test('a single-task finding is never fixed, came back or quiet, and keeps its mark, tasks and history', () => {
    const slow = run(0, { workRef: known('7'), rounds: known(9) })
    const key = 'task-over-threshold:7'
    const runs = [slow, ...many(30, clean, 20)]
    expect(judge(runs, { key }).state.name).toBe('open')
    const silent = judge([...runs, merge(41, 10)], { key, records: forKey('task-over-threshold', key) })
    expect(silent.state).toMatchObject({ name: 'merged-too-early', laterRuns: null })
    expect(silent.state.words).toContain('not seen since the task was merged on 2026-01-01')
    expect([silent.valid, silent.linkedTasks.length]).toEqual(['noise', 1])
    expect(silent.history.map((entry) => entry.event)).toEqual(['first-seen', 'judgement', 'judgement', 'merge'])
    const again = run(20, { workRef: known('7'), rounds: known(9) })
    const seen = judge([...runs, again, merge(41, 10)], { key, records: forKey('task-over-threshold', key) })
    expect(seen.state.name).toBe('open')
    const severe = run(0, { incidents: 1 })
    const severeKey = `severe-run:r${ids - 1}`
    expect(judge([severe, ...many(30, clean, 20)], { key: severeKey }).state.name).toBe('open')
  })

  test('a finding about the Advisor becomes planned, fixed and came back like another', () => {
    const key = 'advice-held-back:wrong'
    const held = (hour: number) => run(hour, { advice: [askedQuestion('ruling', 'wrong')] })
    const holds = (hour: number) => run(hour, { advice: [askedQuestion('ruling', 'holds')] })
    const records = forKey('advice-held-back', key)
    const stateOf = (runs: RunSummary[]) => judge(runs, { key, records }).state.name
    expect(stateOf(many(5, held, 0))).toBe('planned')
    const merged = [...many(3, held, 0), merge(41, 10)]
    expect(stateOf([...merged, ...many(2, holds, 20)])).toBe('merged-too-early')
    expect(stateOf([...merged, ...many(5, holds, 20)])).toBe('fixed')
    expect(stateOf([...merged, ...many(5, holds, 20), held(30)])).toBe('came-back')
    // A run with no record of the Advisor could not have shown it.
    expect(stateOf([...merged, ...many(9, clean, 20)])).toBe('merged-too-early')
  })

  test('a refused start and a stopped build are never fixed, came back or quiet', () => {
    const fact = (hour: number, action: StartFact['action']): StartFact => ({
      eventId: `start-${events++}`,
      at: at(hour),
      action,
      target: action === 'plan_build' ? 'plan' : 'issue:7',
      result: 'refused',
      kind: 'held'
    })
    for (const [action, kind] of [
      ['task_start', 'refused-start'],
      ['plan_build', 'stopped-build']
    ] as const) {
      const key = `${kind}:held`
      const runs = [...many(30, clean, 20), merge(41, 10)]
      const starts = [fact(0, action)]
      expect(judge(runs, { key, starts }).state.name).toBe('open')
      const records = forKey(kind, key)
      const silent = judge(runs, { key, starts, records })
      expect([silent.state.name, silent.valid, silent.linkedTasks.length]).toEqual(['merged-too-early', 'noise', 1])
      expect(judge(runs, { key, starts: [...starts, fact(20, action)], records }).state.name).toBe('open')
    }
  })
})
