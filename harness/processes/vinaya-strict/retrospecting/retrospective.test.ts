import { describe, expect, it } from 'bun:test'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import { retrospectiveLines, retrospectiveOf } from './retrospective'

const k = <T>(value: T) => ({ known: true as const, value })

function run(
  issue: number,
  rounds: number | null,
  extra: Record<string, unknown> = {},
  times: [string, string] = ['2026-12-01T00:00:00.000Z', '2026-12-01T01:00:00.000Z']
): RunSummary {
  return {
    runId: k(`run-${issue}-${rounds}`),
    traceId: `trace-${issue}-${rounds}`,
    workRef: k(String(issue)),
    startedAt: k(times[0]),
    endedAt: k(times[1]),
    rounds: rounds === null ? { known: false, reason: 'none' } : k(rounds),
    checks: k({ ran: k(1), passed: k(1), skipped: k(0), failed: k(0) }),
    notPassed: [],
    ...extra
  } as unknown as RunSummary
}

const judged = (calls: number, refused: number) => ({
  toolCalls: k(calls),
  toolRefused: k(refused),
  refusalReasons: k({}),
  checkRuns: k(1),
  notPassed: k(0)
})

const TASKS = [
  { number: 10, issue: 100 },
  { number: 11, issue: 101 }
]

describe('retrospectiveOf', () => {
  it('counts rounds per task, pauses, resumes, refusal rate, checks not passed and elapsed time from run summaries', () => {
    const summaries = [
      run(100, 2, {
        pauseEntries: k([
          { why: 'finding', cause: 'recurring', verifiedCause: null },
          { why: 'gate', cause: 'flaky', verifiedCause: null }
        ]),
        rulingKinds: k(['proceed_as_briefed']),
        checkJudged: k({ 'surface-scope': judged(10, 2) }),
        notPassed: [{ name: 'doc-coverage', version: null, result: 'fail', round: 1 }]
      }),
      run(100, 1, { checkJudged: k({ 'surface-scope': judged(10, 1) }) }, [
        '2026-12-01T02:00:00.000Z',
        '2026-12-01T05:00:00.000Z'
      ]),
      run(101, 4, { pauseEntries: k([{ why: 'finding', cause: 'recurring', verifiedCause: null }]) })
    ]
    const retro = retrospectiveOf({ slug: 't', taskPrs: TASKS, log: { readable: true, summaries } })

    expect(retro.perTask.map((t) => (t.rounds.known ? t.rounds.value : null))).toEqual([3, 4])
    expect(retro.pauses).toEqual({ known: true, value: { 'finding / recurring': 2, 'gate / flaky': 1 } })
    expect(retro.resumes).toEqual({ known: true, value: { proceed_as_briefed: 1 } })
    const refusals = retro.refusals
    expect(refusals.known && refusals.value['surface-scope']).toEqual({
      refused: 3,
      judged: 20,
      rate: { known: true, value: 0.15 }
    })
    expect(retro.notPassed).toEqual({ known: true, value: { 'doc-coverage': 1 } })
    expect(retro.elapsedMs).toEqual({ known: true, value: 5 * 3_600_000 })
    expect(retro.coverage.tasksWithRuns).toBe(2)
    expect(retro.coverage.tasks).toBe(2)
    expect(retro.coverage.runs).toBe(3)
    expect(retro.coverage.runsWithPauses).toBe(2)
    expect(retro.coverage.runsWithRulings).toBe(1)
  })

  it('counts every pause entry, a repeat and a lost end included, and keeps unrecorded apart from unknown', () => {
    const entry = (cause: string, raisedAgain: boolean) => ({
      why: 'escalation',
      cause,
      verifiedCause: null,
      end: { known: false, reason: 'no end of the pause recorded' },
      ruling: { known: false, reason: 'no end of the pause recorded' },
      raisedAgain
    })
    const summaries = [
      run(100, 1, {
        pauseEntries: k([entry('unrecorded', false), entry('unrecorded', true), entry('unknown', false)])
      })
    ]
    const retro = retrospectiveOf({ slug: 't', taskPrs: TASKS, log: { readable: true, summaries } })
    expect(retro.pauses).toEqual({
      known: true,
      value: { 'escalation / unknown': 1, 'escalation / unrecorded': 2 }
    })
  })

  it('reads rounds unknown for a task with no run, and states coverage one of two', () => {
    const retro = retrospectiveOf({
      slug: 't',
      taskPrs: TASKS,
      log: { readable: true, summaries: [run(100, 2)] }
    })
    expect(retro.perTask[1]?.rounds.known).toBe(false)
    expect(retro.coverage.tasksWithRuns).toBe(1)
    expect(retro.pauses.known).toBe(false)
    expect(retrospectiveLines(retro).join('\n')).toContain('1 of 2 tasks have a run summary')
  })

  it('ignores runs of other work', () => {
    const retro = retrospectiveOf({
      slug: 't',
      taskPrs: TASKS,
      log: { readable: true, summaries: [run(999, 7)] }
    })
    expect(retro.coverage.runs).toBe(0)
    expect(retro.elapsedMs).toEqual({ known: false, reason: 'the Log holds no run of this tranche' })
  })

  it('reads every figure unknown, never zero, when no Log was readable', () => {
    const retro = retrospectiveOf({ slug: 't', taskPrs: TASKS, log: { readable: false, summaries: [] } })
    for (const figure of [retro.pauses, retro.resumes, retro.refusals, retro.notPassed, retro.elapsedMs]) {
      expect(figure).toEqual({ known: false, reason: 'no Log was readable' })
    }
    expect(retro.perTask.every((t) => !t.rounds.known)).toBe(true)
    expect(retro.coverage.tasksWithRuns).toBe(0)
  })

  it('reads a check that judged nothing as an unknown rate', () => {
    const retro = retrospectiveOf({
      slug: 't',
      taskPrs: TASKS,
      log: { readable: true, summaries: [run(100, 1, { checkJudged: k({ idle: judged(0, 0) }) })] }
    })
    expect(retro.refusals.known && retro.refusals.value.idle?.rate.known).toBe(false)
  })
})
