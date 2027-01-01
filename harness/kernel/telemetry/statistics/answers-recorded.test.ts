import { describe, expect, test } from 'bun:test'
import { QUESTIONS } from '../questions'
import {
  changeSizeBands,
  completionByModel,
  advisorUse,
  confidenceComparison,
  timeByRun,
  usageByUnitAndSeat
} from './answers-recorded'
import { ADVICE_RUNS } from './advice-runs.fixture'
import { STATISTICS_QUESTIONS } from './questions'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { known, type RoundSummary, type RunSummary, type SeatSummary, summarizeRun, unknown } from './summary'

const U = <T = never>(reason = 'not recorded') => unknown<T>(reason)

function seat(name: string, extra: Partial<SeatSummary> = {}): SeatSummary {
  return {
    seat: name,
    models: [],
    agentTimeMs: known(1000),
    intervals: [],
    unfinishedSpans: 0,
    inputTokens: known(10),
    outputTokens: known(20),
    cacheReadTokens: known(5),
    cost: known(0.5),
    costKinds: ['exact'],
    unknownUsageSpans: 0,
    unknownCostSpans: 0,
    unknownReasons: [],
    ...extra
  }
}

function round(number: number, extra: Partial<RoundSummary> = {}): RoundSummary {
  return {
    number,
    outcome: known('green'),
    filesChanged: known(2),
    linesAdded: known(30),
    linesRemoved: known(4),
    timeMs: known(100),
    verdicts: known({ a: 'approve', b: 'approve' }),
    findings: U(),
    confidence: known(80),
    extraTurnSpent: known(false),
    comparison: U(),
    ...extra
  }
}

function run(id: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    runId: known(id),
    traceId: `trace-${id}`,
    workRef: known('task-1'),
    startedAt: known('2026-01-01T00:00:00.000Z'),
    endedAt: known('2026-01-01T01:00:00.000Z'),
    finished: true,
    outcome: known('ok'),
    stopRule: known('approved'),
    rounds: known(1),
    totalMs: known(5000),
    timeToGreenMs: known(4000),
    pauses: 0,
    waitedMs: known(0),
    seats: [seat('s1', { models: ['m-cheap'] })],
    agentClockMs: known(900),
    roundSummaries: [round(1)],
    checks: U(),
    failedNames: U(),
    notPassed: [],
    checkTimeMs: U(),
    phaseTimeMs: U(),
    processName: U(),
    processVersion: U(),
    flowVersion: U(),
    processDigest: U(),
    pullRequestNumber: U(),
    pullRequestState: U(),
    reverts: 0,
    incidents: 0,
    ...extra
  }
}

describe('the map', () => {
  test('keeps the earlier map numbers and titles, and runs each question', () => {
    for (const id of ['q1', 'q3', 'q4', 'q10', 'confidence'] as const) {
      expect(STATISTICS_QUESTIONS[id].number).toBe(QUESTIONS[id].number)
      expect(STATISTICS_QUESTIONS[id].title).toBe(QUESTIONS[id].title)
      expect(STATISTICS_QUESTIONS[id].run([]).coverage.runsRead).toBe(0)
    }
  })
})

describe('coverage', () => {
  test('unfinished and unreferenced runs are counted in coverage only', () => {
    const answer = completionByModel([
      run('r1'),
      run('r2', { finished: false }),
      run('r3', { workRef: U('no work reference recorded') }),
      run('r4', { finished: false, workRef: U() })
    ])
    expect(answer.coverage).toEqual({
      runsRead: 4,
      runsUsed: 1,
      unfinishedLeftOut: 2,
      noWorkRefLeftOut: 1,
      unknowns: []
    })
    expect(answer.models[0]?.started).toEqual({ count: 1, runIds: ['r1'] })
  })

  test('a run with no run id is named by its trace id', () => {
    const answer = completionByModel([run('x', { runId: U() })])
    expect(answer.models[0]?.started.runIds).toEqual(['trace-x'])
  })
})

describe('Question 1', () => {
  test('counts started, green, paused, escalated, rounds and times per model, as recorded', () => {
    const answer = completionByModel([
      run('r1', { rounds: known(2), timeToGreenMs: known(9000), pauses: 1 }),
      run('r2', { rounds: known(1), timeToGreenMs: known(3000) }),
      run('r3', { stopRule: known('escalated'), timeToGreenMs: U() }),
      run('r4', { seats: [seat('s1', { models: ['agent-x', 'm-dear'] })], rounds: known(2), timeToGreenMs: U('none') })
    ])
    expect(answer.models.map((m) => m.model)).toEqual(['agent-x', 'm-cheap', 'm-dear'])
    const cheap = answer.models[1]
    expect(cheap?.started.count).toBe(3)
    expect(cheap?.green).toEqual({ count: 2, runIds: ['r1', 'r2'] })
    expect(cheap?.paused).toEqual({ count: 1, runIds: ['r1'] })
    expect(cheap?.escalated).toEqual({ count: 1, runIds: ['r3'] })
    expect(cheap?.roundsToGreen).toEqual([
      { round: 1, runs: 1, runIds: ['r2'] },
      { round: 2, runs: 1, runIds: ['r1'] }
    ])
    expect(cheap?.timeToGreenMs).toEqual({ values: known([3000, 9000]), runIds: ['r1', 'r2'] })
    const dear = answer.models[2]
    expect(dear?.timeToGreenMs.values).toEqual({ known: false, reason: 'no run recorded went green' })
    expect(answer.coverage.unknowns).toContainEqual({ figure: 'm-dear.timeToGreenMs, run r4', reason: 'none' })
  })

  test('a run whose seats name no model is an unknown, not a figure', () => {
    const answer = completionByModel([run('r1', { seats: [seat('s1')] })])
    expect(answer.models).toEqual([])
    expect(answer.coverage.unknowns).toEqual([{ figure: 'run r1', reason: 'no seat of the run names a model' }])
  })
})

describe('Question 3', () => {
  test('sums tokens and cost per work reference and seat across runs', () => {
    const answer = usageByUnitAndSeat([
      run('r1', { seats: [seat('s1', { models: ['m1'] }), seat('s2')] }),
      run('r2', { seats: [seat('s1', { models: ['m2'], cost: known(1.25) })] }),
      run('r3', { workRef: known('task-2') })
    ])
    expect(answer.units.map((u) => u.workRef)).toEqual(['task-1', 'task-2'])
    const s1 = answer.units[0]?.seats[0]
    expect(s1?.seat).toBe('s1')
    expect(s1?.runIds).toEqual(['r1', 'r2'])
    expect(s1?.models).toEqual(['m1', 'm2'])
    expect(s1?.inputTokens).toEqual(known(20))
    expect(s1?.outputTokens).toEqual(known(40))
    expect(s1?.cacheReadTokens).toEqual(known(10))
    expect(s1?.cost).toEqual(known(1.75))
    expect(s1?.unknownCostReasons).toEqual([])
    expect(answer.units[0]?.seats[1]?.runIds).toEqual(['r1'])
  })

  test('cost is unknown, never a partial sum, when any agent span reported none', () => {
    const partial = seat('s1', {
      cost: known(0.5),
      unknownCostSpans: 1,
      unknownReasons: ['not billed']
    })
    const none = seat('s1', {
      cost: U('no cost recorded'),
      unknownCostSpans: 2,
      unknownReasons: ['not billed', 'late']
    })
    const answer = usageByUnitAndSeat([run('r1', { seats: [partial] }), run('r2', { seats: [none] }), run('r3')])
    const s1 = answer.units[0]?.seats[0]
    expect(s1?.cost).toEqual({ known: false, reason: '2 of 3 runs record no complete cost' })
    expect(s1?.unknownCostSpans).toBe(3)
    expect(s1?.unknownCostReasons).toEqual([
      { reason: 'late', count: 1 },
      { reason: 'not billed', count: 2 }
    ])
    expect(s1?.inputTokens).toEqual(known(30))
    expect(answer.coverage.unknowns).toContainEqual({
      figure: 'unit task-1 seat s1.cost',
      reason: '2 of 3 runs record no complete cost'
    })
  })

  test('tokens are unknown when a span recorded no usage', () => {
    const answer = usageByUnitAndSeat([
      run('r1', { seats: [seat('s1', { inputTokens: U('no input tokens recorded'), unknownUsageSpans: 1 })] })
    ])
    expect(answer.units[0]?.seats[0]?.inputTokens.known).toBe(false)
    expect(answer.units[0]?.seats[0]?.outputTokens).toEqual({
      known: false,
      reason: '1 of 1 runs record no complete output tokens'
    })
  })

  test('a seat with known turns and one cut-off turn has known tokens and states one cut-off turn', () => {
    const answer = usageByUnitAndSeat([
      run('r1', { seats: [seat('s1', { usageLimitedSpans: 1, unknownCostSpans: 1, cost: known(0.5) })] }),
      run('r2')
    ])
    const s1 = answer.units[0]?.seats[0]
    expect(s1?.inputTokens).toEqual(known(20))
    expect(s1?.outputTokens).toEqual(known(40))
    expect(s1?.cacheReadTokens).toEqual(known(10))
    expect(s1?.usageLimitedSpans).toBe(1)
    // The cost rule is unchanged: the cut-off turn reported no cost, so the cost stays unknown.
    expect(s1?.cost.known).toBe(false)
    expect(answer.coverage.unknowns.map((u) => u.figure)).not.toContain('unit task-1 seat s1.input tokens')
  })

  test('a seat with one turn missing usage for another reason stays unknown, beside its cut-off turns', () => {
    const answer = usageByUnitAndSeat([
      run('r1', { seats: [seat('s1', { usageLimitedSpans: 2, unknownUsageSpans: 1 })] })
    ])
    const s1 = answer.units[0]?.seats[0]
    expect(s1?.inputTokens).toEqual({ known: false, reason: '1 of 1 runs record no complete input tokens' })
    expect(s1?.usageLimitedSpans).toBe(2)
  })

  test('from the records: one cut-off turn no longer makes the task tokens unknown; a crashed turn still does', () => {
    const T = 'b'.repeat(32)
    let n = 0
    const rec = (
      kind: OtelRecord['kind'],
      name: string,
      start: number,
      end: number,
      attributes: OtelRecord['attributes']
    ) =>
      ({
        kind,
        traceId: T,
        spanId: (++n).toString(16).padStart(16, '0'),
        parentSpanId: null,
        name,
        startTime: kind === 'span' ? `${start}000000000` : null,
        time: `${end}000000000`,
        attributes,
        resource: {},
        seq: null,
        writerId: null,
        eventId: null,
        provenance: 'governed',
        source: 'test'
      }) as OtelRecord
    const runRecords = (third: OtelRecord['attributes']) => [
      rec('started', E.runStarted, 100, 100, { [A.runId]: 'r-e2e', [A.workRef]: 'task-e2e' }),
      rec('span', S.run, 100, 400, { [A.runId]: 'r-e2e', [A.workRef]: 'task-e2e', [A.runOutcome]: 'ready' }),
      rec('span', `${S.agent} dev`, 110, 120, {
        [A.agentName]: 'dev',
        [A.usageInputTokens]: 7,
        [A.usageOutputTokens]: 3
      }),
      rec('span', `${S.agent} dev`, 120, 130, {
        [A.agentName]: 'dev',
        [A.usageInputTokens]: 5,
        [A.usageOutputTokens]: 1
      }),
      rec('span', `${S.agent} dev`, 130, 140, { [A.agentName]: 'dev', ...third })
    ]
    const cutOff = summarizeRun(runRecords({ [A.errorType]: 'usage_limit' })) as RunSummary
    const dev = usageByUnitAndSeat([cutOff]).units[0]?.seats[0]
    expect(dev?.inputTokens).toEqual(known(12))
    expect(dev?.outputTokens).toEqual(known(4))
    expect(dev?.usageLimitedSpans).toBe(1)
    const crashed = summarizeRun(runRecords({ [A.errorType]: 'crash' })) as RunSummary
    const devCrashed = usageByUnitAndSeat([crashed]).units[0]?.seats[0]
    expect(devCrashed?.inputTokens).toEqual({ known: false, reason: '1 of 1 runs record no complete input tokens' })
    expect(devCrashed?.usageLimitedSpans).toBe(0)
  })

  test('a seat summary with no cut-off count reads none', () => {
    const answer = usageByUnitAndSeat([run('r1')])
    expect(answer.units[0]?.seats[0]?.usageLimitedSpans).toBe(0)
  })
})

describe('Question 4', () => {
  test('answers per run with clock time apart from summed seat time', () => {
    const answer = timeByRun([
      run('r2', {
        seats: [seat('b', { agentTimeMs: known(700) }), seat('a', { agentTimeMs: U('no agent span ended') })],
        agentClockMs: known(800),
        waitedMs: known(250),
        totalMs: known(9000),
        checkTimeMs: known({
          local: { summedMs: 100, intervals: 2, unfinished: 0 },
          ci: { summedMs: 300, intervals: 1, unfinished: 1 }
        }),
        phaseTimeMs: known({ build: { summedMs: 40, intervals: 1, unfinished: 0 } })
      }),
      run('r1', { workRef: known('task-0') })
    ])
    expect(answer.runs.map((r) => r.runId)).toEqual(['r1', 'r2'])
    const r2 = answer.runs[1]
    expect(r2?.agentTimeMs).toEqual([
      { seat: 'a', timeMs: { known: false, reason: 'no agent span ended' } },
      { seat: 'b', timeMs: known(700) }
    ])
    expect(r2?.agentClockMs).toEqual(known(800))
    expect(r2?.checkTime).toEqual(
      known({
        summedMs: 400,
        intervals: 3,
        unfinished: 1,
        byPlace: [
          { key: 'ci', summedMs: 300, intervals: 1, unfinished: 1 },
          { key: 'local', summedMs: 100, intervals: 2, unfinished: 0 }
        ]
      })
    )
    expect(r2?.phaseTime).toEqual(known([{ key: 'build', summedMs: 40, intervals: 1, unfinished: 0 }]))
    expect(r2?.waitedMs).toEqual(known(250))
    expect(r2?.totalMs).toEqual(known(9000))
    expect(answer.coverage.unknowns).toContainEqual({ figure: 'run r2.agentTime.a', reason: 'no agent span ended' })
    expect(answer.coverage.unknowns).toContainEqual({ figure: 'run r1.checkTime', reason: 'not recorded' })
  })
})

describe('Question 10', () => {
  const sized = (id: string, files: number, extra: Partial<RunSummary> = {}): RunSummary =>
    run(id, { roundSummaries: [round(1, { filesChanged: known(files) })], ...extra })

  test('always states all three bands; thin bands state a count only', () => {
    const answer = changeSizeBands([
      sized('a', 1),
      sized('b', 3),
      sized('c', 4),
      sized('d', 11, { stopRule: known('max') })
    ])
    expect(answer.bands.map((b) => [b.band, b.sample, b.runs.count])).toEqual([
      ['at most 3', 'insufficient', 2],
      ['4 to 10', 'insufficient', 1],
      ['11 or more', 'insufficient', 0]
    ])
    expect(answer.bands[0]?.runs.runIds).toEqual(['a', 'b'])
  })

  test('a band of five states lines added and removed, rounds to green and times to green', () => {
    const runs = ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
      run(id, {
        rounds: known(i === 0 ? 2 : 1),
        timeToGreenMs: i === 4 ? U('no time') : known(5000 - i * 100),
        roundSummaries:
          i === 0
            ? [
                round(1, { filesChanged: known(30) }),
                round(2, { filesChanged: known(6), linesAdded: known(50), linesRemoved: known(0) })
              ]
            : [round(1, { filesChanged: known(6), linesAdded: known(10 + i), linesRemoved: known(i) })]
      })
    )
    const band = changeSizeBands(runs).bands[1]
    expect(band).toMatchObject({ band: '4 to 10', sample: 'sufficient', runs: { count: 5 } })
    if (band?.sample !== 'sufficient') throw new Error('band is thin')
    expect(band.linesAdded.values).toEqual(known([11, 12, 13, 14, 50]))
    expect(band.linesRemoved.values).toEqual(known([0, 1, 2, 3, 4]))
    expect(band.roundsToGreen).toEqual([
      { round: 1, runs: 4, runIds: ['b', 'c', 'd', 'e'] },
      { round: 2, runs: 1, runIds: ['a'] }
    ])
    expect(band.timeToGreenMs).toEqual({ values: known([4700, 4800, 4900, 5000]), runIds: ['a', 'b', 'c', 'd'] })
  })

  test('a green run whose round did not record files changed is an unknown and sits in no band', () => {
    const answer = changeSizeBands([
      run('a', { roundSummaries: [round(1, { filesChanged: U('no files changed recorded') })] }),
      run('b', { finished: false })
    ])
    expect(answer.bands.every((b) => b.runs.count === 0)).toBe(true)
    expect(answer.coverage.unknowns).toEqual([{ figure: 'run a.filesChanged', reason: 'no files changed recorded' }])
    expect(answer.coverage.unfinishedLeftOut).toBe(1)
  })
})

describe('a run that merged', () => {
  const merged = (id: string, extra: Partial<RunSummary> = {}): RunSummary =>
    run(id, { stopRule: U('no stop rule recorded'), pullRequestState: known('merged'), ...extra })

  test('counts green with no stop rule, and with a stop by a person as its last rule', () => {
    const [model] = completionByModel([merged('a'), merged('b', { stopRule: known('stopped_by_person') })]).models
    expect(model?.green).toEqual({ count: 2, runIds: ['a', 'b'] })
  })

  test('an approved run whose pull request closed unmerged stays green; neither approved nor merged is not', () => {
    const [model] = completionByModel([
      run('a', { pullRequestState: known('closed') }),
      run('b', { stopRule: U(), pullRequestState: known('closed') }),
      run('c', { stopRule: known('max'), pullRequestState: known('open') }),
      run('d', { stopRule: U() })
    ]).models
    expect(model?.green).toEqual({ count: 1, runIds: ['a'] })
  })

  test('with no rounds or time to green, is unknown with a reason in the figures by round and by time', () => {
    const answer = completionByModel([
      merged('a', { rounds: U('no round count recorded'), timeToGreenMs: U('no time to green recorded') })
    ])
    expect(answer.models[0]?.green.count).toBe(1)
    expect(answer.models[0]?.roundsToGreen).toEqual([])
    expect(answer.models[0]?.timeToGreenMs.values.known).toBe(false)
    expect(answer.coverage.unknowns).toEqual([
      { figure: 'm-cheap.roundsToGreen, run a', reason: 'no round count recorded' },
      { figure: 'm-cheap.timeToGreenMs, run a', reason: 'no time to green recorded' }
    ])
  })

  test('by change size, one with no rounds or no time to green is an unknown, never zero', () => {
    const answer = changeSizeBands([
      ...['a', 'b', 'c', 'd'].map((id) => merged(id, { roundSummaries: [round(1, { filesChanged: known(6) })] })),
      merged('e', {
        timeToGreenMs: U('no time to green recorded'),
        roundSummaries: [round(1, { filesChanged: known(6) })]
      }),
      merged('f', { rounds: U('no round count recorded') })
    ])
    const band = answer.bands[1]
    if (band?.sample !== 'sufficient') throw new Error('band is thin')
    expect(band.runs.runIds).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(band.timeToGreenMs).toEqual({ values: known([4000, 4000, 4000, 4000]), runIds: ['a', 'b', 'c', 'd'] })
    expect(answer.coverage.unknowns).toContainEqual({ figure: 'run f.greenRound', reason: 'no round count recorded' })
    expect(answer.coverage.unknowns).toContainEqual({
      figure: '4 to 10.timeToGreenMs, run e',
      reason: 'no time to green recorded'
    })
  })
})

describe('does the Advisor help', () => {
  const runs = [
    run('a', { advice: ADVICE_RUNS.a }),
    run('b', { advice: ADVICE_RUNS.b }),
    run('c', { advice: ADVICE_RUNS.c })
  ]
  const answer = advisorUse(runs)
  if (!answer.questions.known) throw new Error(answer.questions.reason)
  const questions = answer.questions.value
  const counts = <K extends string>(rows: readonly ({ count: number } & Record<K, string>)[], key: K) =>
    Object.fromEntries(rows.map((row) => [row[key], row.count]))

  test('counts the questions asked and those not asked by reason', () => {
    expect([questions.total.count, questions.asked.count, questions.notAsked.count]).toEqual([15, 13, 2])
    expect(counts(questions.notAskedByReason, 'reason')).toEqual({ daily_limit: 1, 'not recorded': 1 })
    expect(questions.asked.runIds).toEqual(['a', 'b', 'c'])
  })

  test('counts answers and checks by outcome', () => {
    expect(counts(questions.answersOfAsked, 'outcome')).toEqual({
      ruling: 9,
      person: 1,
      refused: 1,
      no_answer: 1,
      'not recorded': 1
    })
    expect(questions.checked.count).toBe(9)
    expect(counts(questions.checksByOutcome, 'outcome')).toEqual({ holds: 6, wrong: 1, not_proven: 1, unchecked: 1 })
  })

  test('counts ready answers by what a person did, those with no decision as such', () => {
    expect(questions.ready.count).toBe(6)
    expect(counts(questions.readyByDecision, 'decision')).toEqual({
      posted: 1,
      posted_changed: 1,
      other_ruling: 1,
      accepted: 1,
      dismissed: 1
    })
    expect(questions.readyWithoutDecision).toEqual({ count: 1, runIds: ['a'] })
  })

  test('adds time and tokens by agent and model, unknown where nothing was recorded', () => {
    expect(
      questions.use.map((u) => [
        u.session,
        u.agent,
        u.model,
        u.sessions,
        u.durationMs.known ? u.durationMs.value : null,
        u.inputTokens.known ? u.inputTokens.value : null,
        u.outputTokens.known ? u.outputTokens.value : null
      ])
    ).toEqual([
      ['advisor', 'claude', 'opus', 12, 720_000, 12_000, 2400],
      ['checker', 'codex', 'gpt', 8, 240_000, 3200, 800],
      ['checker', 'not recorded', 'not recorded', 1, null, null, null]
    ])
  })

  test('with no question recorded the figures are unknown, never zero', () => {
    expect(advisorUse([run('a')]).questions).toEqual(U('no question to the Advisor was recorded'))
  })
})

describe('the confidence comparison', () => {
  test('answers per run and round from round two, unknown where not recorded', () => {
    const answer = confidenceComparison([
      run('r1', {
        roundSummaries: [
          round(1),
          round(2, {
            confidence: known(60),
            extraTurnSpent: known(true),
            verdicts: known({ a: 'approve', b: 'changes' })
          }),
          round(3, {
            confidence: U('no confidence stated in the round'),
            extraTurnSpent: U('none'),
            verdicts: U('no verdicts')
          })
        ]
      }),
      run('r0', { roundSummaries: [round(2, { verdicts: known({}) })] })
    ])
    expect(answer.rounds.map((r) => [r.runId, r.round])).toEqual([
      ['r0', 2],
      ['r1', 2],
      ['r1', 3]
    ])
    expect(answer.rounds[1]).toMatchObject({
      confidence: known(60),
      extraTurnSpent: known(true),
      allApproved: known(false)
    })
    expect(answer.rounds[2]?.allApproved).toEqual({ known: false, reason: 'no verdicts' })
    expect(answer.rounds[0]?.allApproved).toEqual({ known: false, reason: 'the round recorded no seat verdicts' })
    expect(answer.coverage.unknowns).toContainEqual({
      figure: 'run r1.round 3.confidence',
      reason: 'no confidence stated in the round'
    })
  })
})
