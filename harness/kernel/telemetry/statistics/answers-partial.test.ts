import { describe, expect, test } from 'bun:test'
import { QUESTIONS } from '../questions'
import {
  catchesAndEscapes,
  checkOutcomes,
  changedResults,
  outcomesByInstructionVersion,
  repeatStops,
  strictnessBySeat
} from './answers-partial'
import { STATISTICS_QUESTIONS } from './questions'
import { known, type RoundSummary, type RunSummary, unknown } from './summary'

const U = <T = never>(reason = 'not recorded') => unknown<T>(reason)

function round(number: number, extra: Partial<RoundSummary> = {}): RoundSummary {
  return {
    number,
    outcome: known('green'),
    filesChanged: known(2),
    linesAdded: known(30),
    linesRemoved: known(4),
    timeMs: known(100),
    verdicts: U(),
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
    seats: [],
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

const notPassed = (name: string, result: string) => ({ name, version: 'v1', result, round: 1 })

describe('the map', () => {
  test('holds all twelve entries, the earlier eleven with their numbers and titles, and runs each over no summaries', () => {
    expect(Object.keys(STATISTICS_QUESTIONS)).toHaveLength(12)
    for (const id of Object.keys(STATISTICS_QUESTIONS) as (keyof typeof STATISTICS_QUESTIONS)[]) {
      expect(STATISTICS_QUESTIONS[id].run([]).coverage.runsRead).toBe(0)
      // The Advisor's question is asked of the Log alone: the earlier map does not hold it.
      if (id === 'advisor') continue
      expect(STATISTICS_QUESTIONS[id].number).toBe(QUESTIONS[id].number)
      // two questions are asked of the Log differently here than of a session's records
      if (id !== 'q7' && id !== 'q8') expect(STATISTICS_QUESTIONS[id].title).toBe(QUESTIONS[id].title)
    }
  })

  test('coverage leaves out unfinished and unreferenced runs', () => {
    const answer = changedResults([run('a'), run('b', { finished: false }), run('c', { workRef: U() })])
    expect(answer.coverage).toMatchObject({ runsRead: 3, runsUsed: 1, unfinishedLeftOut: 1, noWorkRefLeftOut: 1 })
  })
})

describe('Question 2', () => {
  const r1 = round(1, {
    verdicts: known({ a: 'changes_requested', b: 'approve' }),
    findings: known({
      total: 4,
      bySeverity: { high: 1, low: 3 },
      blocking: 2,
      notBlocking: 2,
      bySeat: { a: { total: 2, blocking: 2 }, b: { total: 1, blocking: 0 }, unrecorded: { total: 1, blocking: 0 } }
    })
  })
  const r2 = round(2, { verdicts: known({ a: 'approve', b: 'approve' }) })

  test('counts verdicts and findings per seat, a seatless finding apart, severity per seat unknown', () => {
    const answer = strictnessBySeat([run('r1', { roundSummaries: [r1, r2] })])
    const a = answer.seats.find((s) => s.seat === 'a')
    const b = answer.seats.find((s) => s.seat === 'b')
    expect(a).toMatchObject({ verdictsRead: 2, approved: 1, changesRequested: 1, runIds: ['r1'] })
    expect(a?.findingsByVerdict).toEqual([{ verdict: 'changes_requested', findings: { total: 2, blocking: 2 } }])
    expect(b?.findingsByVerdict).toEqual([{ verdict: 'approve', findings: { total: 1, blocking: 0 } }])
    expect(a?.findingsBySeverity.known).toBe(false)
    expect(answer.unknownSeat).toEqual({ runIds: ['r1'], findings: { total: 1, blocking: 0 } })
    expect(answer.roundFindingsBySeverity).toEqual({
      known: true,
      value: {
        bySeverity: [
          { severity: 'high', count: 1 },
          { severity: 'low', count: 3 }
        ],
        runIds: ['r1']
      }
    })
    expect(answer.coverage.unknowns.some((u) => u.reason.includes('per round, not per seat'))).toBe(true)
  })

  test('a round with no verdicts is an unknown and counts nothing', () => {
    const answer = strictnessBySeat([run('r1')])
    expect(answer.seats).toEqual([])
    expect(answer.roundFindingsBySeverity.known).toBe(false)
    expect(answer.coverage.unknowns.length).toBeGreaterThan(0)
  })
})

describe('Question 5', () => {
  test('counts failures by result, resolved ids and escapes as recorded', () => {
    const answer = catchesAndEscapes([
      run('r1', {
        failedNames: known(['lint']),
        notPassed: [notPassed('lint', 'fail'), notPassed('lint', 'timeout')],
        reverts: 1,
        roundSummaries: [round(1, { comparison: known({ open: [], resolved: ['f1', 'f2'], new: [], recurring: [] }) })]
      })
    ])
    expect(answer.checkFailures).toEqual({
      known: true,
      value: {
        total: 2,
        byResult: [
          { result: 'fail', count: 1 },
          { result: 'timeout', count: 1 }
        ],
        runIds: ['r1']
      }
    })
    expect(answer.findingsResolved).toEqual({ known: true, value: { count: 2, runIds: ['r1'] } })
    expect(answer.escapes).toEqual({ known: true, value: { reverts: 1, incidents: 0, runIds: ['r1'] } })
  })

  test('empty lists and no revert or incident read unknown with their reasons, never zero', () => {
    const answer = catchesAndEscapes([
      run('r1', {
        roundSummaries: [round(1, { comparison: known({ open: [], resolved: [], new: [], recurring: [] }) })]
      })
    ])
    expect(answer.findingsResolved).toEqual({
      known: false,
      reason: 'no findings comparison lists one, and a run of an older version could not list any'
    })
    expect(answer.escapes).toEqual({
      known: false,
      reason: 'nothing in the harness records a revert or an incident yet'
    })
    expect(answer.checkFailures.known).toBe(false)
  })
})

describe('Question 6', () => {
  test('counts failures per check and the totals, with correction time and false rejections unknown', () => {
    const counts = (ran: number) =>
      known({ ran: known(ran), passed: known(ran - 1), skipped: known(0), failed: known(1) })
    const answer = checkOutcomes([
      run('r1', { checks: counts(10), failedNames: known(['lint']), notPassed: [notPassed('lint', 'fail')] }),
      run('r2', {
        checks: counts(5),
        failedNames: known(['lint', 'types']),
        notPassed: [notPassed('lint', 'fail'), notPassed('lint', 'fail'), notPassed('types', 'fail')]
      })
    ])
    expect(answer.checks.map((c) => [c.check, c.failures])).toEqual([
      ['lint', known(3)],
      ['types', known(1)]
    ])
    expect(answer.ran).toEqual({ value: known(15), runIds: ['r1', 'r2'] })
    expect(answer.passed.value).toEqual(known(13))
    expect(answer.skipped.value).toEqual(known(0))
    expect(answer.correctionTimeMs).toEqual({ known: false, reason: "a check's pass is not recorded" })
    expect(answer.falseRejections).toEqual({ known: false, reason: 'no labels recorded' })
  })

  test('two runs failing the same CI check count as one check with two failures, listed as where ci apart from a local check', () => {
    const ciRun = (id: string) =>
      run(id, {
        failedNames: known(['Build, lint & typecheck']),
        ciFailedNames: ['Build, lint & typecheck'],
        notPassed: [notPassed('Build, lint & typecheck', 'fail')]
      })
    const answer = checkOutcomes([
      ciRun('r1'),
      ciRun('r2'),
      run('r3', { failedNames: known(['lint']), notPassed: [notPassed('lint', 'fail')] })
    ])
    const ci = answer.checks.filter((c) => c.check === 'Build, lint & typecheck')
    expect(ci).toHaveLength(1)
    expect(ci[0]).toMatchObject({ failures: known(2), where: ['ci'], runIds: ['r1', 'r2'] })
    expect(answer.checks.find((c) => c.check === 'lint')).toMatchObject({ failures: known(1), where: ['local'] })
    // A CI failure is never a review verdict: Question 2 reads none of it.
    expect(strictnessBySeat([ciRun('r1')]).seats).toEqual([])
  })

  test('a total no run recorded is unknown, and a name only a span gave has unknown failures', () => {
    const answer = checkOutcomes([run('r1', { failedNames: known(['lint']) })])
    expect(answer.ran.value.known).toBe(false)
    expect(answer.checks[0]?.failures.known).toBe(false)
  })
})

describe('Question 7', () => {
  const reading = (commit: string, atMs: number, ...failed: string[]) => ({ commit, atMs, failed })
  const changedOf = (...runs: RunSummary[]) => {
    const { changed } = changedResults(runs)
    if (!changed.known) throw new Error(changed.reason)
    return changed.value
  }

  test('counts a check that failed and later passed on one commit, once per commit across writers', () => {
    const value = changedOf(
      run('r1', { ciReadings: [reading('c1', 1, 'unit', 'lint'), reading('c1', 2, 'lint'), reading('c2', 3, 'unit')] }),
      run('r2', { ciReadings: [reading('c1', 1, 'unit', 'lint'), reading('c1', 2, 'lint')] })
    )
    expect(value).toMatchObject({ commits: 1, commitsRead: 2 })
    expect(value.checks).toEqual([{ check: 'unit', count: 1, runIds: ['r1', 'r2'] }])
  })

  test('unchanged results, a new failure and another commit are a known 0', () => {
    const value = changedOf(
      run('r1', {
        ciReadings: [reading('c1', 1), reading('c1', 2, 'unit'), reading('c2', 3, 'lint'), reading('c3', 4)]
      })
    )
    expect(value).toMatchObject({ commits: 0, commitsRead: 3, checks: [] })
  })

  test('leaves out the checks that read the pull request text', () => {
    const value = changedOf(
      run('r1', { ciReadings: [reading('c1', 1, 'Vinaya Checks', 'vinaya check --all --diff-only'), reading('c1', 2)] })
    )
    expect(value.commits).toBe(0)
  })

  test('reads unknown only when no CI result names its commit', () => {
    expect(changedResults([run('r1', { ciReadings: [] }), run('r2')]).changed).toEqual({
      known: false,
      reason: 'no CI result was recorded with its commit'
    })
  })
})

describe('Question 8', () => {
  test('counts the runs stopped by either repeat rule', () => {
    const answer = repeatStops([
      run('r1', { stopRule: known('same_finding') }),
      run('r2', { stopRule: known('fixed_finding_returned') }),
      run('r3', { stopRule: known('approved') }),
      run('r4', { stopRule: known('approved'), stopRulesMet: ['approved', 'same_finding'] })
    ])
    expect(answer.stops).toEqual({ count: 3, runIds: ['r1', 'r2', 'r4'] })
    expect(answer.byRule.map((r) => [r.rule, r.runs.count])).toEqual([
      ['same_finding', 2],
      ['fixed_finding_returned', 1]
    ])
  })

  test('counts repeated findings only over the runs that recorded identities', () => {
    const compared = (carried: string[], reopened: string[] = []) =>
      known({
        open: [],
        resolved: [],
        new: [],
        recurring: [],
        identities: { open: [], carried, new: [], resolved: [], reopened }
      })
    const answer = repeatStops([
      run('r1', {
        roundSummaries: [round(2, { comparison: compared(['a']) }), round(3, { comparison: compared(['a'], ['b']) })]
      }),
      run('r2', { roundSummaries: [round(2, { comparison: compared([]) })] }),
      run('r3', {
        roundSummaries: [round(2, { comparison: known({ open: [], resolved: [], new: [], recurring: [] }) })]
      })
    ])
    expect(answer.repeated).toEqual(known({ findings: 2, runsRecorded: 2, runIds: ['r1'] }))
  })

  test('with no identities recorded the repeats are unknown, never 0', () => {
    expect(repeatStops([run('r1')]).repeated.known).toBe(false)
  })

  test('no such stop is a known 0', () => {
    expect(repeatStops([run('r1')]).stops).toEqual({ count: 0, runIds: [] })
  })
})

describe('Question 9', () => {
  test('counts runs, escalations and green rounds per process version; objectives unknown', () => {
    const answer = outcomesByInstructionVersion([
      run('r1', { processVersion: known('p1'), flowVersion: known('f1'), rounds: known(2) }),
      run('r2', { processVersion: known('p1'), flowVersion: known('f2'), stopRule: known('escalated') }),
      run('r3', { processVersion: known('p2'), rounds: known(1) }),
      run('r4')
    ])
    expect(answer.versions.map((v) => v.version)).toEqual(['p1', 'p2'])
    const p1 = answer.versions[0]
    expect(p1?.flowVersions).toEqual(['f1', 'f2'])
    expect(p1?.runs).toEqual({ count: 2, runIds: ['r1', 'r2'] })
    expect(p1?.escalated).toEqual({ count: 1, runIds: ['r2'] })
    expect(p1?.roundsToGreen).toEqual([{ round: 2, runs: 1, runIds: ['r1'] }])
    expect(p1?.unmetObjectives).toEqual({ known: false, reason: 'verdicts record no objectives' })
    expect(answer.coverage.unknowns.some((u) => u.figure === 'run r4.processVersion')).toBe(true)
  })

  test('a run green only by its merge with unknown rounds is an unknown rounds-to-green figure', () => {
    const answer = outcomesByInstructionVersion([
      run('r1', {
        processVersion: known('p1'),
        stopRule: U('no stop rule recorded'),
        pullRequestState: known('merged'),
        rounds: U('no round count recorded')
      })
    ])
    expect(answer.versions[0]?.roundsToGreen).toEqual([])
    expect(answer.coverage.unknowns).toContainEqual({
      figure: 'version p1.roundsToGreen, run r1',
      reason: 'no round count recorded'
    })
  })
})
