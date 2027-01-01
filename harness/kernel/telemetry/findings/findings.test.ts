import { describe, expect, test } from 'bun:test'
import {
  type CheckJudged,
  known,
  type PauseEntry,
  type ReviewSummary,
  type RunSummary,
  type SendBackSummary,
  unknown
} from '../statistics/summary'
import {
  computeFindings,
  DEFAULT_THRESHOLDS,
  type Finding,
  type FindingsExposure,
  type FindingsThresholds
} from './findings'
import { askedQuestion, notAskedQuestion } from './advice.fixture'
import type { StartFact } from '../statistics/store'

const U = <T = never>(reason = 'not recorded') => unknown<T>(reason)

function run(id: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    runId: known(id),
    traceId: `trace-${id}`,
    workRef: known(`task-${id}`),
    startedAt: known('2026-01-01T00:00:00.000Z'),
    endedAt: known('2026-01-01T01:00:00.000Z'),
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

const judged = (extra: Partial<CheckJudged> = {}): CheckJudged => ({
  toolCalls: known(10),
  toolRefused: known(0),
  refusalReasons: known({}),
  checkRuns: known(4),
  notPassed: known(0),
  writeRuns: known(0),
  writeRefused: known(0),
  ...extra
})

const thresholds: FindingsThresholds = { ...DEFAULT_THRESHOLDS, minRuns: 2 }

function findingsOf(result: ReturnType<typeof computeFindings>): readonly Finding[] {
  if (result.status !== 'findings') throw new Error('expected findings')
  return result.findings
}

describe('lost time', () => {
  const date = (minutes: number) => new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString()
  const review = (minutes: number, blockingKinds: string[] = []): ReviewSummary => ({
    at: known(date(minutes)),
    allApproved: blockingKinds.length === 0,
    blocking: blockingKinds.length,
    blockingKinds
  })
  const pause = (start: number, end: number | null, extra: Partial<PauseEntry> = {}): PauseEntry => ({
    why: 'infrastructure',
    cause: 'evidence missing',
    verifiedCause: null,
    startedAt: known(date(start)),
    end: end === null ? U() : known({ at: date(end), by: 'run' }),
    ...extra
  })
  const merged = (id: string, start: number | null, end: number | null, extra: Partial<RunSummary> = {}) =>
    run(id, {
      pullRequestState: known('merged'),
      approvedAt: known(date(1)),
      publishedAt: start === null ? U() : known(date(start)),
      mergedAt: end === null ? U() : known(date(end)),
      ...extra
    })
  const resultOf = (...runs: RunSummary[]) => computeFindings(runs, {}, { ...thresholds, minRuns: 1 })
  const losses = (...runs: RunSummary[]) => resultOf(...runs).findings.filter((finding) => finding.loss !== undefined)
  const time = (finding: Finding | undefined) => finding?.cost.minutes
  const blocked = (minutes: number) => ({ at: known(date(minutes)), approved: false, blocking: 2 })
  const approved = (minutes: number) => ({ at: known(date(minutes)), approved: true, blocking: 0 })

  test('reviewer send-back uses the whole gap, with count, tasks and occurrence time', () => {
    const [finding] = losses(run('a', { reviews: [review(2, ['correctness']), review(27)] }))
    expect(finding).toMatchObject({
      key: 'review-send-back:blocking-remarks',
      count: 1,
      tasks: ['task-a'],
      lastSeen: date(2),
      cost: { minutes: known(25) }
    })
    expect(finding?.detail).toContain('Blocking review remarks sent rounds back.')
  })

  test('a new review of an approved round counts without relying on round numbers', () => {
    const [finding] = losses(run('a', { rounds: known(1), reviews: [review(3), review(33)] }))
    expect(finding).toMatchObject({
      key: 'approved-send-back:cause-unrecorded',
      count: 1,
      cost: { minutes: known(30) }
    })
    expect(finding?.detail).toContain('cause was not recorded')
  })

  const sentBackAt = (minutes: number, cause: string, extra: Partial<SendBackSummary> = {}): SendBackSummary => ({
    at: known(date(minutes)),
    round: 1,
    cause,
    tests: [],
    testsOmitted: 0,
    ...extra
  })
  const flaky = { file: 'a.test.ts', changed: false, runs: 2, passed: 2, failed: 0 }

  test('each recorded cause after both approvals is its own loss with its minutes', () => {
    const causes = [
      'review-remark',
      'round-test',
      'local-checks',
      'refused-push',
      'red-ci',
      'conflict',
      'live-check',
      'person-decision',
      'no-result',
      'other',
      'unknown'
    ]
    const found = losses(
      ...causes.map((cause, i) =>
        run(cause, { reviews: [review(0), review(20 + i)], sendBacks: [sentBackAt(1, cause)] })
      )
    )
    expect(Object.fromEntries(found.map((finding) => [finding.key, time(finding)]))).toEqual(
      Object.fromEntries(causes.map((cause, i) => [`approved-send-back:${cause}`, known(20 + i)]))
    )
    expect(found.find((finding) => finding.key === 'approved-send-back:red-ci')?.detail).toBe(
      'Rounds were sent back after both review seats approved: a check on the code host failed.'
    )
  })

  test('a cause with no name of its own, or outside the list, reads in its own words', () => {
    const detailOf = (cause: string) => {
      const [finding] = losses(run('a', { reviews: [review(0), review(30)], sendBacks: [sentBackAt(1, cause)] }))
      return [finding?.key, finding?.detail.split(': ')[1]]
    }
    expect(detailOf('other')).toEqual(['approved-send-back:other', 'a cause outside the named ones.'])
    for (const cause of ['unknown', 'constructor', 'toString', 'false-alarm', 'something-new'])
      expect(detailOf(cause)).toEqual(['approved-send-back:unknown', 'the cause is not known.'])
  })

  test('one round number sent back twice gives each cause its own minutes', () => {
    const found = losses(
      run('a', {
        reviews: [review(0), review(15), review(40)],
        sendBacks: [sentBackAt(1, 'red-ci'), sentBackAt(16, 'conflict')]
      })
    )
    expect(Object.fromEntries(found.map((finding) => [finding.key, time(finding)]))).toEqual({
      'approved-send-back:red-ci': known(15),
      'approved-send-back:conflict': known(25)
    })
  })

  test('the first record after a review is its cause, not a later one of the repair', () => {
    const [finding, ...rest] = losses(
      run('a', {
        reviews: [review(0), review(30)],
        sendBacks: [sentBackAt(5, 'no-result'), sentBackAt(1, 'refused-push')]
      })
    )
    expect(rest).toEqual([])
    expect(finding).toMatchObject({ key: 'approved-send-back:refused-push', cost: { minutes: known(30) } })
  })

  test('a red test that passed every time alone, in an unchanged file, is a false alarm only with all of the proof', () => {
    const keyOf = (extra: Partial<SendBackSummary>) =>
      losses(
        run('a', {
          reviews: [review(0, ['failed test']), review(30)],
          sendBacks: [sentBackAt(1, 'round-test', { tests: [flaky], ...extra })]
        })
      ).map((finding) => finding.key)
    expect(keyOf({})).toEqual(['approved-send-back:false-alarm'])
    for (const missing of [
      { tests: [] },
      { tests: [{ ...flaky, runs: 0, passed: 0 }] },
      { tests: [{ ...flaky, passed: 1, failed: 1 }] },
      { tests: [{ ...flaky, changed: true }] },
      { tests: [{ ...flaky, changed: null }] },
      { tests: [flaky, { ...flaky, changed: true }] },
      { testsOmitted: 1 }
    ])
      expect(keyOf(missing)).toEqual(['approved-send-back:round-test'])
  })

  test('a round without a record keeps the line that says its cause is not recorded', () => {
    const [finding] = losses(run('a', { reviews: [review(0), review(30)], sendBacks: [sentBackAt(31, 'conflict')] }))
    expect(finding?.key).toBe('approved-send-back:cause-unrecorded')
    expect(finding?.detail).toBe('Rounds were sent back after both review seats approved. The cause was not recorded.')
  })

  test('one review gives no loss', () => {
    expect(losses(run('a', { reviews: [review(3)] }))).toEqual([])
  })

  test('a verdict without either approval or blockers gives no send-back', () => {
    expect(losses(run('a', { reviews: [{ ...review(1), allApproved: false }, review(30)] }))).toEqual([])
  })

  test('reviews in separate runs of one task join in time order', () => {
    const [finding] = losses(
      run('b', { workRef: known('shared'), reviews: [review(40)] }),
      run('a', { workRef: known('shared'), reviews: [review(10, ['security'])] })
    )
    expect(finding).toMatchObject({ count: 1, tasks: ['shared'], runIds: ['a', 'b'], cost: { minutes: known(30) } })
  })

  test('runs without work references do not borrow a review from another run', () => {
    expect(
      losses(run('a', { workRef: U(), reviews: [review(1)] }), run('b', { workRef: U(), reviews: [review(30)] }))
    ).toEqual([])
  })

  test('pause intervals are clipped to each gap and overlapping intervals subtract once', () => {
    const findings = losses(
      run('a', {
        reviews: [review(10, ['a']), review(35, ['b']), review(60)],
        pauses: 3,
        pauseEntries: known([pause(8, 14), pause(30, 40), pause(33, 43)])
      })
    )
    expect(time(findings.find((finding) => finding.kind === 'review-send-back'))).toEqual(known(33))
  })

  test('a stop raised six times is one occurrence from the first start to the last end', () => {
    const [finding] = losses(
      run('a', {
        pauses: 7,
        pauseEntries: known(
          Array.from({ length: 7 }, (_, index) => pause(index * 10, index * 10 + 9, { raisedAgain: index > 0 }))
        )
      })
    )
    expect(finding).toMatchObject({ count: 1, tasks: ['task-a'], lastSeen: date(0), cost: { minutes: known(69) } })
  })

  test('the latest verified cause names a repeated stop', () => {
    const [finding] = losses(
      run('a', {
        pauses: 2,
        pauseEntries: known([
          pause(5, 10, { verifiedCause: 'reported wrong' }),
          pause(10, 40, { raisedAgain: true, verifiedCause: 'evidence unwritten' })
        ])
      })
    )
    expect(finding?.key).toBe('stop-time:evidence unwritten')
    expect(time(finding)).toEqual(known(35))
  })

  test('independent stops of the same cause count separately and share overlapping time once', () => {
    const [finding] = losses(run('a', { pauses: 2, pauseEntries: known([pause(5, 20), pause(15, 30)]) }))
    expect(finding).toMatchObject({ count: 2, cost: { minutes: known(25) } })
  })

  test('six minutes of known loss falls below the ten-minute total threshold', () => {
    expect(losses(run('a', { reviews: [review(10), review(16)] }))).toEqual([])
  })

  test('a stop missing its end counts as unknown', () => {
    const [finding] = losses(run('a', { pauses: 1, pauseEntries: known([pause(11, null)]) }))
    expect(finding).toMatchObject({ count: 1, cost: { minutes: { known: false } }, loss: { missingTimes: 1 } })
  })

  test('an open repeat leaves its entire chain unknown', () => {
    const [finding] = losses(
      run('a', { pauses: 2, pauseEntries: known([pause(5, 25), pause(30, null, { raisedAgain: true })]) })
    )
    expect(finding).toMatchObject({ count: 1, loss: { knownMinutes: 0, missingTimes: 1 } })
  })

  test('a possible overlap with an undated pause leaves the gap unknown', () => {
    const findings = losses(
      run('a', { reviews: [review(10), review(40)], pauses: 1, pauseEntries: known([pause(15, null)]) })
    )
    expect(findings.find(({ kind }) => kind === 'approved-send-back')?.loss).toMatchObject({ missingTimes: 1 })
  })

  test('an undated verdict counts without a guessed gap', () => {
    const [finding] = losses(run('a', { reviews: [{ ...review(15), at: U() }, review(40)] }))
    expect(finding).toMatchObject({ count: 1, lastSeen: null, loss: { missingTimes: 1 } })
  })

  test('a merge taking four minutes is excluded and one taking twenty uses publication, not approval', () => {
    const [finding] = losses(merged('a', 10, 14), merged('b', 20, 40))
    expect(finding).toMatchObject({ count: 1, tasks: ['task-b'], lastSeen: date(40), cost: { minutes: known(20) } })
  })

  test('duplicate merge facts across runs of a task count once and can use an earlier run’s publication', () => {
    const same = { workRef: known('same'), pullRequestNumber: known(13) }
    const [finding] = losses(merged('a', 20, 40, same), merged('b', null, 40, same))
    expect(finding).toMatchObject({ count: 1, tasks: ['same'], cost: { minutes: known(20) } })
  })

  test('an ended merge without a publication time is unknown and an open change contributes nothing', () => {
    const [finding] = losses(merged('a', null, 40), merged('b', 20, null, { pullRequestState: known('open') }))
    expect(finding).toMatchObject({ count: 1, tasks: ['task-a'], loss: { missingTimes: 1 } })
  })

  test('the reviewer finding counts the blocking kinds across the send-backs', () => {
    const [finding] = losses(
      run('a', { reviews: [review(2, ['correctness', 'security']), review(16, ['correctness']), review(30)] })
    )
    expect(finding).toMatchObject({ count: 2, loss: { blockingKinds: { correctness: 2, security: 1 } } })
  })

  test('the night’s losses of 339, 229 and 69 minutes come before a more widespread refusal', () => {
    const refused = known({ check: judged({ toolRefused: known(3), refusalReasons: known({ denied: 3 }) }) })
    const findings = resultOf(
      run('a', { reviews: [review(1, ['correctness']), review(340)], checkJudged: refused }),
      run('b', { reviews: [review(1), review(230)], checkJudged: refused }),
      run('c', { pauses: 1, pauseEntries: known([pause(1, 70)]), checkJudged: refused })
    ).findings
    expect(findings.slice(0, 3).map(time)).toEqual([known(339), known(229), known(69)])
    expect(findings[3]?.kind).toBe('check-refusal')
    expect(findings[3]?.cost.minutes.known).toBe(false)
  })

  test('security corrected before merge is work done, not damage', () => {
    const result = resultOf(merged('a', 20, 24, { securityVerdicts: [blocked(1), approved(15)] }))
    expect(result.findings.some(({ kind }) => kind === 'severe-run')).toBe(false)
    expect(result.security).toEqual({ stoppedTasks: 1, lastApprovedTasks: 1 })
  })

  test('merging under a blocking security verdict is damage even if a later verdict approves', () => {
    const result = resultOf(merged('a', 20, 24, { securityVerdicts: [blocked(1), approved(30)] }))
    expect(result.findings[0]).toMatchObject({ kind: 'severe-run', count: 2 })
  })

  test('a loss is quiet since it was last seen, counting the later runs that could have shown it', () => {
    const later = (id: string, extra: Partial<RunSummary> = {}) => run(id, { startedAt: known(date(100)), ...extra })
    const found = losses(
      run('a', { reviews: [review(5), review(30)], pauses: 1, pauseEntries: known([pause(40, 60)]) }),
      merged('b', 10, 40),
      later('c', { reviews: [review(110)] }),
      later('d')
    )
    const quiet = Object.fromEntries(found.map((finding) => [finding.kind, finding.quiet]))
    expect(quiet).toEqual({
      'approved-send-back': { since: date(5), laterRuns: 1 },
      'stop-time': { since: date(40), laterRuns: 2 },
      'merge-wait': { since: date(40), laterRuns: 0 }
    })
  })

  test('an undated blocking verdict of an earlier run is damage when a later run merged the change', () => {
    const task = { workRef: known('same'), pullRequestNumber: known(3) }
    const older = run('a', { ...task, securityVerdicts: [{ at: U<string>(), approved: false, blocking: 1 }] })
    const merge = merged('b', 20, 24, { ...task, startedAt: known(date(10)) })
    expect(resultOf(older, merge).findings[0]).toMatchObject({ kind: 'severe-run', count: 1 })
    const afterwards = run('c', {
      ...task,
      startedAt: known(date(50)),
      securityVerdicts: [{ at: U<string>(), approved: true, blocking: 0 }]
    })
    expect(resultOf(older, merge, afterwards).findings[0]).toMatchObject({ kind: 'severe-run', count: 1 })
  })

  test('a seat that returned no verdict in an older summary neither clears a blocker nor ends a review', () => {
    const round = (number: number, security: string, blocking: number): RunSummary['roundSummaries'][number] => ({
      confidence: U(),
      extraTurnSpent: U(),
      comparison: U(),
      number,
      outcome: U<string>(),
      filesChanged: U<number>(),
      linesAdded: U<number>(),
      linesRemoved: U<number>(),
      timeMs: U<number>(),
      verdicts: known({ code: 'approve', security }),
      findings: known({
        total: blocking,
        bySeverity: {},
        blocking,
        notBlocking: 0,
        bySeat: Object.fromEntries(blocking > 0 ? [['security', { total: blocking, blocking }]] : [])
      })
    })
    const result = resultOf(
      merged('a', 20, 24, { roundSummaries: [round(1, 'request_changes', 1), round(2, 'not_reviewed', 0)] })
    )
    expect(result.findings[0]).toMatchObject({ kind: 'severe-run', count: 1 })
    expect(result.findings.some(({ kind }) => kind === 'review-send-back')).toBe(false)
  })

  test('a security verdict on another change of the task is no damage for this merge', () => {
    const task = { workRef: known('same') }
    const other = run('a', { ...task, pullRequestNumber: known(1), securityVerdicts: [blocked(5)] })
    const unnumbered = run('b', { ...task, securityVerdicts: [blocked(6)] })
    const change = merged('c', 20, 24, { ...task, pullRequestNumber: known(2) })
    expect(resultOf(other, unnumbered, change).findings.some(({ kind }) => kind === 'severe-run')).toBe(false)
  })

  test('a pause with no entry is a stop with its time unknown', () => {
    const [finding] = losses(run('a', { pauses: 2, pauseEntries: known([pause(1, 30)]) }))
    expect(finding?.key).toBe('stop-time:evidence missing')
    expect(losses(run('b', { pauses: 1 }))[0]).toMatchObject({ key: 'stop-time:unrecorded', loss: { missingTimes: 1 } })
  })

  test('a stop whose cause was not recorded or is not known says so, and never names it as a cause', () => {
    const detail = (cause: string) =>
      losses(run('a', { pauses: 1, pauseEntries: known([{ ...pause(1, 30), cause }]) }))[0]?.detail
    expect(detail('unrecorded')).toBe('Work stopped, and the reason was not recorded.')
    expect(detail('unknown')).toBe('Work stopped, and the reason is not known.')
    expect(detail('usage-limit')).toBe('Work stopped for usage-limit.')
  })

  test('an older summary counts its send-back from its rounds, with the time unknown', () => {
    const round = (number: number, blocking: number): RunSummary['roundSummaries'][number] => ({
      confidence: U(),
      extraTurnSpent: U(),
      comparison: U(),
      number,
      outcome: U<string>(),
      filesChanged: U<number>(),
      linesAdded: U<number>(),
      linesRemoved: U<number>(),
      timeMs: U<number>(),
      verdicts: known({ code: blocking > 0 ? 'request_changes' : 'approve', security: 'approve' }),
      findings: known({ total: blocking, bySeverity: {}, blocking, notBlocking: 0, bySeat: {} })
    })
    const [finding] = losses(run('a', { roundSummaries: [round(2, 0), round(1, 1)] }))
    expect(finding).toMatchObject({ key: 'review-send-back:blocking-remarks', loss: { missingTimes: 1 } })
  })

  test('an approved end stands for the approval only in a summary with no approval time field', () => {
    const times: Partial<RunSummary> = {
      publishedAt: undefined,
      mergedAt: undefined,
      pullRequestState: known('merged')
    }
    const [older] = losses(run('a', times))
    expect(older).toMatchObject({ key: 'merge-wait:after-publication', loss: { missingTimes: 1 } })
    expect(losses(run('b', { ...times, approvedAt: U() }))).toEqual([])
  })
})

describe('computeFindings', () => {
  test('repeated refusals carry refusals per judged call and the run ids', () => {
    const refused = (id: string, calls: number, n: number) =>
      run(id, {
        checkJudged: known({
          'no-push': judged({
            toolCalls: known(calls),
            toolRefused: known(n),
            refusalReasons: known({ 'branch protected': n })
          })
        })
      })
    const out = findingsOf(computeFindings([refused('a', 10, 2), refused('b', 30, 2), run('c')], {}, thresholds))
    const finding = out.find((f) => f.kind === 'check-refusal')
    expect(finding?.count).toBe(4)
    expect(finding?.denominator).toEqual(known(40))
    expect(finding?.rate).toBeCloseTo(0.1)
    expect(finding?.runIds).toEqual(['a', 'b'])
    expect(finding?.threshold).toEqual({ name: 'refusals', value: 3 })
  })

  test('a refusal count whose runs recorded no judged calls carries no rate', () => {
    const r = (id: string) =>
      run(id, {
        checkJudged: known({
          'no-push': judged({
            toolCalls: U(),
            toolRefused: known(2),
            refusalReasons: known({ x: 2 })
          })
        })
      })
    const finding = findingsOf(computeFindings([r('a'), r('b')], {}, thresholds)).find(
      (f) => f.kind === 'check-refusal'
    )
    expect(finding?.count).toBe(4)
    expect(finding?.denominator.known).toBe(false)
    expect(finding?.rate).toBeNull()
  })

  test('repeated pauses carry pauses per round and the reported and verified causes', () => {
    const entry = (verifiedCause: string | null) => ({ why: 'review', cause: 'scope', verifiedCause })
    const r = (id: string, rounds: number) =>
      run(id, {
        pauses: 2,
        rounds: known(rounds),
        pauseEntries: known([entry('scope'), entry(null)])
      })
    const finding = findingsOf(computeFindings([r('a', 2), r('b', 6)], {}, thresholds)).find((f) => f.kind === 'pause')
    expect(finding?.count).toBe(4)
    expect(finding?.denominator).toEqual(known(8))
    expect(finding?.rate).toBe(0.5)
    expect(finding?.causes).toEqual({ reported: 'scope', verified: { scope: 2 }, unverified: 2 })
  })

  test('pauses with no recorded cause are listed as unknown under their why, and an unknown why gives none', () => {
    const r = (id: string) =>
      run(id, {
        pauses: 3,
        pauseEntries: known([
          { why: 'review', cause: 'unknown', verifiedCause: 'scope', ruling: known('widen_surface') },
          { why: 'unknown', cause: 'scope', verifiedCause: null, ruling: known('amend_brief') },
          { why: 'unknown', cause: 'unknown', verifiedCause: null, ruling: known('amend_brief') }
        ])
      })
    const result = findingsOf(computeFindings([r('a'), r('b'), r('c')], {}, thresholds))
    const pauses = result.filter((f) => f.kind === 'pause')
    expect(pauses.map((f) => f.key)).toEqual(['pause:review:unknown'])
    expect(pauses[0]?.count).toBe(3)
    expect(pauses[0]?.causes).toEqual({ reported: 'unknown', verified: { scope: 3 }, unverified: 0 })
    expect(result.filter((f) => f.kind === 'ruling').map((f) => f.key)).toEqual(['ruling:amend_brief:scope'])
  })

  test('the same ruling kind on the same cause counts across tasks only', () => {
    const r = (id: string, task: string) =>
      run(id, {
        workRef: known(task),
        pauses: 2,
        pauseEntries: known([
          { why: 'a', cause: 'scope', verifiedCause: null, ruling: known('widen_surface') },
          { why: 'b', cause: 'other', verifiedCause: null, ruling: known('amend_brief') }
        ])
      })
    const result = findingsOf(computeFindings([r('a', 't1'), r('b', 't2'), r('c', 't3')], {}, thresholds))
    const rulings = result.filter((f) => f.kind === 'ruling')
    expect(rulings.map((f) => f.key)).toEqual(['ruling:amend_brief:other', 'ruling:widen_surface:scope'])
    expect(rulings[0]?.tasks).toEqual(['t1', 't2', 't3'])
    expect(rulings[0]?.rate).toBe(1)
    const oneTask = findingsOf(computeFindings([r('a', 't1'), r('b', 't1'), r('c', 't1')], {}, thresholds))
    expect(oneTask.filter((f) => f.kind === 'ruling')).toEqual([])
  })

  test('a chain of repeats counts once and states its repeats', () => {
    const entry = (raisedAgain: boolean, verifiedCause: string | null = null) => ({
      why: 'review',
      cause: 'scope',
      verifiedCause,
      raisedAgain
    })
    const r = (id: string) =>
      run(id, { pauses: 3, pauseEntries: known([entry(false), entry(true, 'scope'), entry(true)]) })
    const finding = findingsOf(computeFindings([r('a'), r('b'), r('c')], {}, thresholds)).find(
      (f) => f.kind === 'pause'
    )
    expect(finding?.count).toBe(3)
    expect(finding?.raisedAgain).toBe(6)
    expect(finding?.detail).toBe(
      '3 pause(s) with why review and reported cause scope in 3 run(s), raised again 6 time(s)'
    )
    expect(finding?.causes).toEqual({ reported: 'scope', verified: { scope: 3 }, unverified: 0 })
    // Two runs hold two chains, under the threshold, however often each was raised again.
    const two = findingsOf(computeFindings([r('a'), r('b')], {}, thresholds))
    expect(two.filter((f) => f.kind === 'pause')).toEqual([])
  })

  test('a run with two pauses and one ruling gives the ruling of the right pause', () => {
    const r = (id: string) =>
      run(id, {
        pauses: 2,
        pauseEntries: known([
          { why: 'a', cause: 'scope', verifiedCause: null, ruling: U<string | null>() },
          { why: 'b', cause: 'other', verifiedCause: null, ruling: known('amend_brief') }
        ]),
        rulingKinds: known(['amend_brief'])
      })
    const rulings = findingsOf(computeFindings([r('a'), r('b'), r('c')], {}, thresholds)).filter(
      (f) => f.kind === 'ruling'
    )
    expect(rulings.map((f) => f.key)).toEqual(['ruling:amend_brief:other'])
    expect(rulings[0]?.denominator).toEqual(known(3))
  })

  test('a cause recorded as unknown and a cause never recorded are two findings', () => {
    const r = (id: string) =>
      run(id, {
        pauses: 2,
        pauseEntries: known([
          { why: 'review', cause: 'unknown', verifiedCause: null },
          { why: 'review', cause: 'unrecorded', verifiedCause: null }
        ])
      })
    const pauses = findingsOf(computeFindings([r('a'), r('b'), r('c')], {}, thresholds)).filter(
      (f) => f.kind === 'pause'
    )
    expect(pauses.map((f) => f.key)).toEqual(['pause:review:unknown', 'pause:review:unrecorded'])
  })

  test('a check not passing carries failures per run of the check', () => {
    const r = (id: string) =>
      run(id, { checkJudged: known({ lint: judged({ notPassed: known(1), checkRuns: known(2) }) }) })
    const finding = findingsOf(computeFindings([r('a'), r('b'), r('c')], {}, thresholds)).find(
      (f) => f.kind === 'check-not-passing'
    )
    expect(finding?.count).toBe(3)
    expect(finding?.denominator).toEqual(known(6))
    expect(finding?.rate).toBe(0.5)
  })

  test('write-path refusals are a write-refusal finding, never a check-not-passing one, and their runs hold the cost', () => {
    const r = (id: string) =>
      run(id, {
        rounds: known(3),
        checkJudged: known({
          premise: judged({ notPassed: known(0), checkRuns: known(0), writeRefused: known(2), writeRuns: known(4) })
        })
      })
    const out = findingsOf(computeFindings([r('a'), r('b'), run('c')], {}, thresholds))
    expect(out.filter((f) => f.kind === 'check-not-passing')).toEqual([])
    const finding = out.find((f) => f.kind === 'write-refusal')
    expect(finding?.key).toBe('write-refusal:premise')
    expect(finding?.count).toBe(4)
    expect(finding?.denominator).toEqual(known(8))
    expect(finding?.rate).toBe(0.5)
    expect(finding?.threshold).toEqual({ name: 'writeRefusals', value: 3 })
    expect(finding?.runIds).toEqual(['a', 'b'])
    expect(finding?.cost.rounds).toEqual(known(6))
  })

  test('a finding category open across rounds counts rounds, per round that recorded findings', () => {
    const round = (number: number, categories: string[] | null) =>
      ({
        number,
        outcome: U(),
        filesChanged: U(),
        linesAdded: U(),
        linesRemoved: U(),
        timeMs: U(),
        verdicts: U(),
        findings: U(),
        findingCategories: categories === null ? U() : known(categories),
        confidence: U(),
        extraTurnSpent: U(),
        comparison: U()
      }) satisfies RunSummary['roundSummaries'][number]
    const open = (id: string) =>
      run(id, {
        roundSummaries: [round(1, ['correctness', 'unknown']), round(2, ['correctness']), round(3, ['style'])]
      })
    const once = run('c', { roundSummaries: [round(1, ['correctness']), round(2, null)] })
    const out = findingsOf(computeFindings([open('a'), open('b'), once], {}, thresholds))
    const finding = out.find((f) => f.kind === 'finding-category')
    expect(finding?.key).toBe('finding-category:correctness')
    expect(finding?.count).toBe(4)
    expect(finding?.runIds).toEqual(['a', 'b'])
    expect(finding?.denominator).toEqual(known(7))
    expect(finding?.rate).toBeCloseTo(4 / 7)
    expect(out.some((f) => f.key === 'finding-category:style')).toBe(false)
  })

  test('a finding category with no round recording categories is count free of any rate', () => {
    const r = (id: string) => run(id, { roundSummaries: [] })
    expect(
      findingsOf(computeFindings([r('a'), r('b')], {}, thresholds)).some((f) => f.kind === 'finding-category')
    ).toBe(false)
  })

  test('tasks over the round or time threshold are counted by work reference', () => {
    const out = findingsOf(
      computeFindings(
        [
          run('a', { workRef: known('t1'), rounds: known(7) }),
          run('b', { workRef: known('t1'), rounds: known(1) }),
          run('c')
        ],
        {},
        thresholds
      )
    ).filter((f) => f.kind === 'task-over-threshold')
    expect(out).toHaveLength(1)
    expect(out[0]?.key).toBe('task-over-threshold:t1')
    expect(out[0]?.count).toBe(8)
    expect(out[0]?.runIds).toEqual(['a', 'b'])
    const time = findingsOf(
      computeFindings([run('a', { totalMs: known(200 * 60000) }), run('b')], {}, thresholds)
    ).filter((f) => f.kind === 'task-over-threshold')
    expect(time[0]?.threshold).toEqual({ name: 'taskMinutes', value: 120 })
  })

  const roundWith = (
    number: number,
    bySeat: Record<string, { total: number; blocking: number }> | null
  ): RunSummary['roundSummaries'][number] => {
    const seats = Object.values(bySeat ?? {})
    const total = seats.reduce((n, s) => n + s.total, 0)
    const blocking = seats.reduce((n, s) => n + s.blocking, 0)
    return {
      number,
      outcome: U(),
      filesChanged: U(),
      linesAdded: U(),
      linesRemoved: U(),
      timeMs: U(),
      verdicts: U(),
      findings:
        bySeat === null
          ? U()
          : known({ total, bySeverity: { high: total }, blocking, notBlocking: total - blocking, bySeat }),
      confidence: U(),
      extraTurnSpent: U(),
      comparison: U()
    }
  }
  const severeOf = (...runs: RunSummary[]) =>
    findingsOf(computeFindings([...runs, run('y'), run('z')], {}, thresholds)).filter((f) => f.kind === 'severe-run')

  test('a revert, an incident or a merge with outstanding security blockers is listed below every threshold', () => {
    const blocking = run('c', {
      pullRequestState: known('merged'),
      securityVerdicts: [{ at: U(), approved: false, blocking: 1 }]
    })
    const out = severeOf(run('a', { reverts: 1 }), run('b', { incidents: 1 }), blocking, run('d'))
    expect(out.map((f) => f.runIds[0])).toEqual(['a', 'b', 'c'])
    expect(out[0]?.threshold).toBeNull()
    expect(out[2]?.count).toBe(1)
    expect(out[2]?.detail).toBe('run c: merged with 1 blocking security finding(s) in the last verdict')
  })

  test('earlier security blockers alone add no damage to a revert', () => {
    const out = severeOf(
      run('a', {
        reverts: 1,
        roundSummaries: [
          roundWith(1, { security: { total: 2, blocking: 1 }, 'code-reviewer': { total: 3, blocking: 3 } }),
          roundWith(2, null),
          roundWith(3, { security: { total: 1, blocking: 1 } })
        ]
      })
    )
    expect(out).toHaveLength(1)
    expect(out[0]?.count).toBe(1)
    expect(out[0]?.detail).toBe('run a: 1 revert(s)')
    expect(severeOf(run('b', { roundSummaries: [roundWith(1, null)] }))).toEqual([])
  })

  test('a blocking finding of the code reviewer alone does not make a run severe, whatever its category', () => {
    const r = run('a', {
      findingCategories: known(['security']),
      roundSummaries: [roundWith(1, { 'code-reviewer': { total: 1, blocking: 1 } })]
    })
    expect(severeOf(r)).toEqual([])
  })

  test('a security finding that does not block does not make a run severe, even beside a blocking code finding', () => {
    const r = run('a', {
      findingCategories: known(['security', 'correctness']),
      roundSummaries: [
        roundWith(1, { security: { total: 1, blocking: 0 }, 'code-reviewer': { total: 1, blocking: 1 } })
      ]
    })
    expect(severeOf(r)).toEqual([])
  })

  test('an older summary can report a security stop and its later approval without verdict times', () => {
    const old = run('old', {
      roundSummaries: [
        roundWith(1, { security: { total: 1, blocking: 1 } }),
        { ...roundWith(2, null), verdicts: known({ security: 'approve' }) }
      ]
    })
    expect(computeFindings([old], {}, thresholds).security).toEqual({ stoppedTasks: 1, lastApprovedTasks: 1 })
  })

  test('too few kept runs return not enough data', () => {
    const result = computeFindings([run('a')], {}, { ...DEFAULT_THRESHOLDS, minRuns: 2 })
    expect(result.status).toBe('not-enough-data')
    expect(result.coverage.runsKept).toBe(1)
  })

  test('two process versions stay apart under the version filter', () => {
    const r = (id: string, version: string) => run(id, { processVersion: known(version), reverts: 1 })
    const all = [r('a', '1'), r('b', '1'), r('c', '2'), run('d', { processVersion: U() })]
    const one = computeFindings(all, { processVersion: '1' }, thresholds)
    expect(findingsOf(one).map((f) => f.runIds[0])).toEqual(['a', 'b'])
    expect(one.coverage.runsRead).toBe(4)
    expect(one.coverage.runsKept).toBe(2)
    expect(computeFindings(all, { processVersion: '2' }, thresholds).findings.map((f) => f.runIds[0])).toEqual(['c'])
  })

  test('filters read the project, model, host, tranche and time window', () => {
    const r = (id: string, at: string, extra: Partial<RunSummary> = {}) =>
      run(id, {
        startedAt: known(at),
        projects: known(['vinaya']),
        hostId: known('mac'),
        workGroup: known('tranche-a'),
        seats: [
          {
            seat: 'dev',
            models: ['m1'],
            agentTimeMs: U(),
            intervals: [],
            unfinishedSpans: 0,
            inputTokens: U(),
            outputTokens: U(),
            cacheReadTokens: U(),
            cost: U(),
            costKinds: [],
            unknownUsageSpans: 0,
            unknownCostSpans: 0,
            unknownReasons: []
          }
        ],
        ...extra
      })
    const all = [
      r('a', '2026-01-02T00:00:00.000Z'),
      r('b', '2026-02-01T00:00:00.000Z'),
      r('c', '2026-03-01T00:00:00.000Z', { hostId: known('vps') })
    ]
    const kept = (filter: Parameters<typeof computeFindings>[1]) =>
      computeFindings(all, filter, { ...thresholds, minRuns: 0 }).coverage.runsKept
    expect(kept({ project: 'vinaya', model: 'm1', tranche: 'tranche-a' })).toBe(3)
    expect(kept({ host: 'mac' })).toBe(2)
    expect(kept({ model: 'other' })).toBe(0)
    expect(kept({ from: '2026-01-15T00:00:00.000Z', to: '2026-02-15T00:00:00.000Z' })).toBe(1)
  })

  test('coverage counts runs lacking each field and never infers one', () => {
    const result = computeFindings([run('a'), run('b', { workRef: U(), projects: known(['p']) })], {}, thresholds)
    expect(result.coverage.unknown.workRef).toBe(1)
    expect(result.coverage.unknown.projects).toBe(1)
    expect(result.coverage.unknown.checkJudged).toBe(2)
    expect(result.coverage.unknown.hostId).toBe(2)
    expect(result.coverage.firstStart).toBe('2026-01-01T00:00:00.000Z')
    expect(result.coverage.lastStart).toBe('2026-01-01T00:00:00.000Z')
  })

  test('a count that falls while its rate rises states no improvement or worsening', () => {
    const r = (id: string, refused: number, calls: number) =>
      run(id, {
        checkJudged: known({
          c: judged({ toolCalls: known(calls), toolRefused: known(refused), refusalReasons: known({ why: refused }) })
        })
      })
    const before = findingsOf(computeFindings([r('a', 6, 100), r('b', 0, 1)], {}, thresholds))[0]
    const after = findingsOf(computeFindings([r('a', 4, 10), r('b', 0, 1)], {}, thresholds))[0]
    expect((after?.count ?? 0) < (before?.count ?? 0)).toBe(true)
    expect((after?.rate ?? 0) > (before?.rate ?? 0)).toBe(true)
    for (const f of [before, after]) {
      expect(JSON.stringify(f)).not.toMatch(/improv|wors|better|regress|cause|fix/i)
    }
  })

  test('unknown cost figures stay unknown and runs missing the figure are named', () => {
    const r = (id: string, extra: Partial<RunSummary> = {}) => run(id, { reverts: 1, ...extra })
    const finding = findingsOf(
      computeFindings([r('a'), r('b', { rounds: U(), totalMs: U(), stopRule: U() })], {}, thresholds)
    )
    const second = finding.find((f) => f.runIds[0] === 'b')
    expect(second?.cost.rounds.known).toBe(false)
    expect(second?.cost.minutes.known).toBe(false)
    expect(second?.cost.stops.known).toBe(false)
    const first = finding.find((f) => f.runIds[0] === 'a')
    expect(first?.cost).toMatchObject({ rounds: known(2), stops: known(0), minutes: { known: false } })
  })

  test('the same input twice, in any order, gives the same output', () => {
    const r = (id: string) =>
      run(id, {
        reverts: id === 'a' ? 1 : 0,
        rounds: known(9),
        checkJudged: known({ lint: judged({ notPassed: known(2), checkRuns: known(3) }) }),
        findingCategories: known(['x', 'x'])
      })
    const runs = [r('a'), r('b'), r('c')]
    const first = computeFindings(runs, {}, thresholds)
    expect(computeFindings(runs, {}, thresholds)).toEqual(first)
    expect(computeFindings([...runs].reverse(), {}, thresholds)).toEqual(first)
  })

  const failed = (notPassed: number, checkRuns: number) =>
    judged({ notPassed: known(notPassed), checkRuns: known(checkRuns) })
  const notPassingOf = (...runs: RunSummary[]) =>
    findingsOf(computeFindings(runs, {}, thresholds)).filter((f) => f.kind === 'check-not-passing')

  test('two names of one check are one finding and one failed result counts once', () => {
    const r = (id: string) =>
      run(id, {
        checkJudged: known({ fresh: failed(1, 4), 'vinaya check fresh': failed(1, 1), other: failed(0, 4) })
      })
    const out = notPassingOf(r('a'), r('b'), r('c'))
    expect(out.map((f) => f.key)).toEqual(['check-not-passing:fresh'])
    expect(out[0]?.count).toBe(3)
    expect(out[0]?.denominator).toEqual(known(12))
    expect(out[0]?.names).toEqual(['fresh', 'vinaya check fresh'])
  })

  test('the shards of one test job join, and a job that runs other checks keeps its own name', () => {
    const r = (id: string) =>
      run(id, {
        checkJudged: known({
          'Test (apps/cli, shard 1)': failed(1, 0),
          'Test (apps/cli, shard 3)': failed(1, 0),
          'vinaya check --all --diff-only': failed(1, 0)
        })
      })
    const out = notPassingOf(r('a'), r('b'), r('c'))
    expect(out.map((f) => [f.key, f.count])).toEqual([
      ['check-not-passing:Test (apps/cli)', 6],
      ['check-not-passing:vinaya check --all --diff-only', 3]
    ])
    expect(out[0]?.names).toEqual(['Test (apps/cli, shard 1)', 'Test (apps/cli, shard 3)'])
    expect(out[1] !== undefined && 'names' in out[1]).toBe(false)
  })

  test('a joined rate never passes one', () => {
    const both = (id: string) => run(id, { checkJudged: known({ fresh: failed(1, 1) }) })
    const commandOnly = (id: string) => run(id, { checkJudged: known({ 'vinaya check fresh': failed(5, 0) }) })
    const [finding] = notPassingOf(both('a'), commandOnly('b'))
    expect(finding?.count).toBe(6)
    expect(finding?.rate).toBe(1)
    expect(finding?.runsOutsideRate).toBe(1)
  })

  test('severe runs come first, then the share of tasks hit, then findings with no task, then slow tasks', () => {
    const both = (id: string, extra: Partial<RunSummary> = {}) =>
      run(id, { checkJudged: known({ wide: failed(1, 2), narrow: failed(id === 'a' ? 9 : 0, 9) }), ...extra })
    const untasked = (id: string) => run(id, { workRef: U(), checkJudged: known({ adrift: failed(9, 9) }) })
    const out = findingsOf(
      computeFindings(
        [both('a', { rounds: known(9) }), both('b'), both('c', { reverts: 1 }), untasked('d')],
        {},
        thresholds
      )
    )
    expect(out.map((f) => f.key)).toEqual([
      'severe-run:c',
      'check-not-passing:wide',
      'check-not-passing:narrow',
      'check-not-passing:adrift',
      'task-over-threshold:task-a'
    ])
    expect([out[1]?.tasks.length, out[1]?.keptTasks]).toEqual([3, 3])
    expect([out[3]?.tasks.length, out[3]?.keptTasks, out[3]?.runsWithoutTask]).toEqual([0, 3, 1])
  })

  test('quiet counts only the later runs that hold the figure', () => {
    const at = (day: number) => known(`2026-01-0${day}T00:00:00.000Z`)
    const r = (id: string, day: number, notPassed: number, checkRuns: number) =>
      run(id, { startedAt: at(day), checkJudged: known({ lint: failed(notPassed, checkRuns) }) })
    const [finding] = notPassingOf(
      r('before', 1, 0, 2),
      r('a', 2, 2, 2),
      r('newest', 3, 1, 2),
      r('later', 4, 0, 2),
      r('never-ran', 5, 0, 0),
      run('no-figure', { startedAt: at(6) })
    )
    expect(finding?.quiet).toEqual({ since: '2026-01-03T00:00:00.000Z', laterRuns: 1 })
    const [unstarted] = notPassingOf(run('a', { startedAt: U(), checkJudged: known({ lint: failed(3, 3) }) }), run('b'))
    expect(unstarted?.quiet).toEqual({ since: null, laterRuns: null })
  })

  test('joined names give the same output in any order', () => {
    const runs = ['a', 'b', 'c'].map((id) =>
      run(id, {
        checkJudged: known({
          'vinaya check lint': failed(1, 1),
          'Test (shard 2)': failed(1, 1),
          lint: failed(1, 3),
          'Test (shard 1)': failed(1, 1)
        })
      })
    )
    const first = computeFindings(runs, {}, thresholds)
    expect(computeFindings(runs, {}, thresholds)).toEqual(first)
    expect(computeFindings([...runs].reverse(), {}, thresholds)).toEqual(first)
  })
})

const minute = (minutes: number) => new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString()
const stretch = (from: number, to: number) => ({ startMs: Date.parse(minute(from)), endMs: Date.parse(minute(to)) })
const outage = (start: number, end: number | null, extra: Partial<PauseEntry> = {}): PauseEntry => ({
  why: 'infrastructure',
  cause: 'unknown',
  verifiedCause: null,
  startedAt: known(minute(start)),
  end: end === null ? U() : known({ at: minute(end), by: 'run' }),
  ...extra
})
const allFindings = (runs: RunSummary[]) => computeFindings(runs, {}, { ...thresholds, minRuns: 1 }).findings
const byKey = (runs: RunSummary[], prefix: string) => allFindings(runs).filter((f) => f.key.startsWith(prefix))

describe('runs that stood still', () => {
  const still = (id: string, from: number, to: number, extra: Partial<RunSummary> = {}) =>
    run(id, { hostId: known('host'), stretches: known([stretch(from, to)]), ...extra })
  const found = (...runs: RunSummary[]) =>
    Object.fromEntries(byKey(runs, 'stood-still').map((f) => [f.key, [f.count, f.loss?.knownMinutes, f.tasks.length]]))

  test('four tasks on one host silent together are one moment, its clock time counted once', () => {
    const runs = [still('a', 0, 60), still('b', 1, 61), still('c', 2, 58), still('d', 0, 60)]
    expect(found(...runs)).toEqual({ 'stood-still:together': [1, 61, 4] })
    const [finding] = byKey(runs, 'stood-still')
    expect(finding?.detail).toContain('1 moment(s)')
    expect(finding?.detail).toContain('do not say why')
  })

  test('one task alone is the other finding, apart from the common moments', () => {
    expect(found(still('a', 0, 30), still('b', 0, 30), still('c', 200, 215))).toEqual({
      'stood-still:together': [1, 30, 2],
      'stood-still:alone': [1, 15, 1]
    })
  })

  test('two runs of one task are alone, their shared minutes counted once', () => {
    const second = still('a2', 0, 30, { workRef: known('task-a') })
    expect(found(still('a', 0, 30), second)).toEqual({ 'stood-still:alone': [2, 30, 1] })
  })

  test('two hosts, an unknown host or an overlap under five minutes give no common moment', () => {
    for (const other of [
      still('b', 0, 30, { hostId: known('other') }),
      still('b', 0, 30, { hostId: U() }),
      still('b', 26, 56)
    ])
      expect(found(still('a', 0, 30), other)).toEqual({ 'stood-still:alone': [2, 60, 2] })
  })

  test('a stretch inside a stop gives nothing, and one half inside counts its other half', () => {
    const stopped = (from: number, to: number) => ({ pauses: 1, pauseEntries: known([outage(from, to)]) })
    expect(found(still('a', 10, 40, stopped(0, 50)))).toEqual({})
    expect(found(still('a', 10, 40, stopped(25, 90)))).toEqual({ 'stood-still:alone': [1, 15, 1] })
    expect(found(still('a', 10, 40, stopped(19, 90)))).toEqual({})
  })

  test('a stretch that may lie in a stop with no recorded end is a missing time', () => {
    const open = { pauses: 1, pauseEntries: known([outage(0, null)]) }
    const [finding] = byKey([still('a', 10, 40, open)], 'stood-still')
    expect(finding?.loss).toEqual({ knownMinutes: 0, missingTimes: 1 })
    expect(finding?.cost.minutes.known).toBe(false)
  })

  test('a summary without the field, or with unknown stretches, is unknown', () => {
    const runs = [run('a'), run('b', { stretches: U() })]
    expect(byKey(runs, 'stood-still')).toEqual([])
    expect(computeFindings(runs).coverage.unknown.stretches).toBe(2)
  })
})

describe('stops at one moment', () => {
  const stopped = (id: string, start: number, extra: Partial<PauseEntry> = {}, more: Partial<RunSummary> = {}) =>
    run(id, {
      hostId: known('host'),
      pauses: 1,
      pauseEntries: known([outage(start, start + 30, extra)]),
      ...more
    })
  const moments = (...runs: RunSummary[]) => byKey(runs, 'stops-at-once')

  test('three tasks stopped within five minutes are one moment with its tasks and causes', () => {
    const [finding] = moments(
      stopped('a', 0, { cause: 'forge-unreadable' }),
      stopped('b', 3),
      stopped('c', 5, { cause: 'provider' })
    )
    expect(finding).toMatchObject({ count: 1, tasks: ['task-a', 'task-b', 'task-c'], loss: { knownMinutes: 35 } })
    expect(finding?.detail).toContain('1 moment(s)')
    expect(finding?.detail).toContain('causes forge-unreadable, provider, unknown')
  })

  test('six minutes apart give none', () => {
    expect(moments(stopped('a', 0), stopped('b', 6))).toEqual([])
  })

  test('stops that wait for a decision give none', () => {
    const waiting = { why: 'principal_item' }
    expect(moments(stopped('a', 0, waiting), stopped('b', 0, waiting), stopped('c', 0, waiting))).toEqual([])
  })

  test('an infrastructure stop with the cause unknown counts', () => {
    expect(moments(stopped('a', 0), stopped('b', 1))[0]?.count).toBe(1)
  })

  test('two stops of one task give none', () => {
    const twice = { workRef: known('task-a') }
    expect(moments(stopped('a', 0), stopped('a2', 1, {}, twice))).toEqual([])
  })

  test('two tasks on different hosts, or of an unrecorded host, give none', () => {
    for (const hostId of [known('other'), U<string>()])
      expect(moments(stopped('a', 0), stopped('b', 0, {}, { hostId }))).toEqual([])
  })

  test('two moments are counted, and a stop with no end is a missing time', () => {
    const [finding] = moments(stopped('a', 0), stopped('b', 1), stopped('c', 100), stopped('d', 100, { end: U() }))
    expect(finding).toMatchObject({ count: 2, loss: { knownMinutes: 31, missingTimes: 1 } })
  })

  test('the findings on each cause are as before', () => {
    const [finding] = byKey([stopped('a', 0), stopped('b', 1)], 'stop-time')
    // Each task's stop counts its own thirty minutes, as before.
    expect(finding).toMatchObject({ key: 'stop-time:unknown', count: 2, loss: { knownMinutes: 60 } })
  })
})

describe('slow publication', () => {
  const published = (end: number, extra: Partial<RunSummary> = {}) =>
    run('a', { approvedAt: known(minute(0)), publishedAt: known(minute(end)), ...extra })
  const slow = (...runs: RunSummary[]) => byKey(runs, 'slow-publication')

  test('81 minutes from approval to publication are a finding with 81 minutes', () => {
    expect(slow(published(81))[0]).toMatchObject({ count: 1, tasks: ['task-a'], cost: { minutes: known(81) } })
  })

  test('eleven minutes, or exactly thirty, give none', () => {
    expect(slow(published(11))).toEqual([])
    expect(slow(published(30))).toEqual([])
  })

  test('the minutes of a stop and of a stretch in between are taken away', () => {
    const extra = {
      pauses: 1,
      pauseEntries: known([outage(10, 30)]),
      stretches: known([stretch(20, 50)])
    }
    expect(slow(published(81, extra))[0]?.loss?.knownMinutes).toBe(41)
    expect(slow(published(70, extra))).toEqual([])
  })

  test('an approval of another run of the change counts, and one after the publication does not', () => {
    const change = { pullRequestNumber: known(7), workRef: known('task-a') }
    const approval = run('approval', { ...change, approvedAt: known(minute(0)) })
    const publication = run('publication', { ...change, publishedAt: known(minute(45)) })
    expect(slow(approval, publication)[0]?.loss?.knownMinutes).toBe(45)
    expect(slow(published(45, { approvedAt: known(minute(50)) }))).toEqual([])
  })
})

describe('refused starts', () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString()
  let count = 0
  const fact = (minutes: number, target: string, extra: Partial<StartFact> = {}): StartFact => ({
    eventId: `start-${count++}`,
    at: at(minutes),
    action: 'task_start',
    target,
    result: 'refused',
    kind: 'task_held',
    ...extra
  })
  const went = (minutes: number, target: string) => fact(minutes, target, { result: 'ok', kind: null })
  const refusedOf = (starts: StartFact[], filter = {}) =>
    computeFindings([], filter, DEFAULT_THRESHOLDS, false, starts).findings.filter((f) => f.kind === 'refused-start')

  test('one refusal is listed with its kind, its task and the minutes until the start', () => {
    const [finding] = refusedOf([fact(0, 'issue:41'), went(7, 'issue:41')])
    expect(finding).toMatchObject({
      key: 'refused-start:task_held',
      count: 1,
      tasks: ['41'],
      firstSeen: at(0),
      lastSeen: at(0),
      loss: { knownMinutes: 7, missingTimes: 0 }
    })
  })

  test('three refusals before one start count the minutes once', () => {
    const [finding] = refusedOf([fact(0, 'issue:41'), fact(2, 'issue:41'), fact(4, 'issue:41'), went(10, 'issue:41')])
    expect([finding?.count, finding?.loss?.knownMinutes]).toEqual([3, 10])
  })

  test('a refusal that names the plan and number is ended by a start that also names the Issue', () => {
    const [finding] = refusedOf([fact(0, 'task:plan/2'), went(5, 'task:plan/2 issue:41')])
    expect([finding?.tasks, finding?.loss]).toEqual([['41'], { knownMinutes: 5, missingTimes: 0 }])
  })

  test('a task that did not start and a refused batch are missing times, never zero', () => {
    const [finding] = refusedOf([fact(0, 'issue:41'), fact(1, 'plan', { action: 'batch_start' })])
    expect(finding?.loss).toEqual({ knownMinutes: 0, missingTimes: 2 })
    expect(finding?.cost.minutes.known).toBe(false)
    expect(finding?.detail).toContain('batch plan')
  })

  test('every refusal still waiting for its start is a missing time, never more than the count', () => {
    const [finding] = refusedOf([fact(0, 'issue:41'), fact(2, 'issue:41'), fact(4, 'issue:41')])
    expect([finding?.count, finding?.loss?.missingTimes]).toEqual([3, 3])
  })

  test('a filter on a model leaves them out, and without starts the result is as before', () => {
    expect(refusedOf([fact(0, 'issue:41')], { model: 'm' })).toEqual([])
    const runs = [run('a'), run('b')]
    expect(computeFindings(runs, {}, DEFAULT_THRESHOLDS, false, [])).toEqual(computeFindings(runs))
  })

  const build = (minutes: number, kind: string | null, target = 'plan') =>
    fact(minutes, target, { action: 'plan_build', result: kind === null ? 'ok' : 'refused', kind })
  const read = (starts: StartFact[], filter = {}) =>
    computeFindings([], filter, DEFAULT_THRESHOLDS, false, starts).findings

  test('stopped builds group by kind and measure each wait from its first stop until a build goes on', () => {
    const stop = build(0, 'check_findings')
    const findings = read([
      stop,
      build(2, 'check_findings'),
      build(3, 'person_needed'),
      build(7, null),
      build(8, 'check_findings'),
      build(10, null),
      stop
    ])
    expect(findings).toMatchObject([
      {
        kind: 'stopped-build',
        key: 'stopped-build:check_findings',
        tasks: ['plan'],
        count: 3,
        loss: { knownMinutes: 9, missingTimes: 0 }
      },
      {
        kind: 'stopped-build',
        key: 'stopped-build:person_needed',
        tasks: ['plan'],
        count: 1,
        loss: { knownMinutes: 4, missingTimes: 0 }
      }
    ])
  })

  test('stopped builds give a missing time for each stop still waiting and name all affected plans', () => {
    const [finding] = read([build(0, 'approval_held'), build(1, 'approval_held', 'another'), build(3, null)])
    expect(finding).toMatchObject({
      tasks: ['another', 'plan'],
      loss: { knownMinutes: 3, missingTimes: 1 },
      cost: { minutes: { known: false } }
    })
  })

  test('stopped builds and refused batches of the same name wait separately', () => {
    const findings = read([
      build(0, 'batch_not_started'),
      fact(1, 'plan', { action: 'batch_start' }),
      fact(2, 'plan', { action: 'batch_start', result: 'ok', kind: null }),
      build(9, null)
    ])
    expect(findings).toMatchObject([
      { key: 'stopped-build:batch_not_started', loss: { knownMinutes: 9, missingTimes: 0 } },
      { key: 'refused-start:task_held', loss: { knownMinutes: 1, missingTimes: 0 } }
    ])
  })

  test('stopped builds can be resolved beyond the window and are excluded by a run filter', () => {
    const starts = [build(0, 'approval_held'), build(15, null)]
    expect(read(starts, { since: at(0), until: at(10) })[0]?.loss).toEqual({ knownMinutes: 15, missingTimes: 0 })
    expect(read(starts, { model: 'm' })).toEqual([])
  })
})

describe('when the Advisor does not help', () => {
  const advised = (id: string, ...advice: ReturnType<typeof askedQuestion>[]) => run(id, { advice })
  const times = <T>(n: number, of: () => T): T[] => Array.from({ length: n }, of)
  const about = (runs: RunSummary[]) =>
    computeFindings(runs, {}, thresholds).findings.filter((f) => f.kind.startsWith('advice-'))
  const figures = (runs: RunSummary[]) =>
    Object.fromEntries(about(runs).map((f) => [f.key, [f.count, f.denominator.known ? f.denominator.value : null]]))

  test('each of the four kinds has its key, count, denominator and tasks', () => {
    const questions = () => [
      askedQuestion('ruling', 'wrong'),
      askedQuestion('ruling', 'holds', 'dismissed'),
      notAskedQuestion('host_paused'),
      askedQuestion('no_answer'),
      askedQuestion('ruling', 'unchecked')
    ]
    const found = about([advised('a', ...questions()), advised('b', ...questions()), advised('c', ...questions())])
    expect(found.map((f) => [f.key, f.count, f.denominator, f.per, f.tasks.length])).toEqual([
      ['advice-held-back:unchecked', 3, known(9), 'checked answer', 3],
      ['advice-held-back:wrong', 3, known(9), 'checked answer', 3],
      ['advice-not-followed:dismissed', 3, known(3), 'ready answer with a recorded decision', 3],
      ['advice-not-asked:host_paused', 3, known(15), 'question', 3],
      ['advice-no-answer:advisor', 3, known(12), 'session of that kind', 3],
      ['advice-no-answer:checker', 3, known(9), 'session of that kind', 3]
    ])
    expect(found[0]).toMatchObject({ threshold: { name: 'advice', value: 3 }, rate: 1 / 3 })
    expect(found[0]?.cost.minutes.known).toBe(false)
    expect(found[0]?.loss).toBeUndefined()
    expect(found[0]?.causes).toBeUndefined()
  })

  test('two cases, and three in one task, give no finding', () => {
    const held = () => askedQuestion('ruling', 'wrong')
    expect(about([advised('a', held()), advised('b', held()), advised('c')])).toEqual([])
    expect(about([advised('a', held(), held(), held()), advised('b')])).toEqual([])
    const one = { workRef: known('41'), advice: [held()] }
    expect(about([run('a', one), run('b', one), run('c', one)])).toEqual([])
  })

  test('a summary without the part is outside the denominator', () => {
    const held = () => askedQuestion('ruling', 'wrong')
    const [found] = about([advised('a', held(), held()), advised('b', held()), run('old')])
    expect([found?.count, found?.denominator, found?.runsOutsideRate]).toEqual([3, known(3), 0])
    const exposure: FindingsExposure = new Map()
    computeFindings(
      [advised('a', held(), held()), advised('b', held()), run('old')],
      {},
      thresholds,
      false,
      [],
      exposure
    )
    expect(exposure.get('advice-held-back:wrong')?.couldShow.map((r) => r.traceId)).toEqual(['trace-a', 'trace-b'])
  })

  test('a changed, replaced or dismissed decision is not followed, and no decision counts on neither side', () => {
    const ready = (decision: string | null) => askedQuestion('ruling', 'holds', decision)
    const all = () =>
      ['posted', 'accepted', 'posted_changed', 'other_ruling', 'dismissed', null].map((decision) => ready(decision))
    // A held-back answer is not ready, whatever was decided on it.
    const notReady = () => askedQuestion('ruling', 'wrong', 'dismissed')
    const found = figures([advised('a', ...all(), notReady()), advised('b', ...all()), advised('c', ...all())])
    expect(Object.entries(found).filter(([key]) => key.startsWith('advice-not-followed'))).toEqual([
      ['advice-not-followed:dismissed', [3, 15]],
      ['advice-not-followed:other_ruling', [3, 15]],
      ['advice-not-followed:posted_changed', [3, 15]]
    ])
  })

  test('the newest decision of a question changed later is the one counted', () => {
    // A summary holds one entry for a question, with its newest decision.
    const runs = (decision: string) =>
      ['a', 'b', 'c'].map((id) => advised(id, askedQuestion('ruling', 'holds', decision)))
    expect(figures(runs('dismissed'))).toEqual({ 'advice-not-followed:dismissed': [3, 3] })
    expect(figures(runs('accepted'))).toEqual({})
  })

  test('ten questions with the Advisor not set and ten that only a person may decide give no finding', () => {
    const chosen = ['not_set', 'person_only', 'switched_off', 'daily_limit', null]
    const runs = ['a', 'b'].map((id) =>
      advised(id, ...chosen.flatMap((reason) => times(5, () => notAskedQuestion(reason))))
    )
    expect(about(runs)).toEqual([])
  })
})

describe('the runs that could have shown a finding', () => {
  test('are reported beside the findings, whose order and figures do not change', () => {
    const failing = (id: string) =>
      run(id, { rounds: known(9), checkJudged: known({ g: judged({ notPassed: known(3) }) }) })
    const runs = [failing('a'), failing('b'), run('c', { checkJudged: known({ g: judged() }) }), run('d')]
    const exposure: FindingsExposure = new Map()
    const exposed = computeFindings(runs, {}, thresholds, false, [], exposure)
    expect(exposed).toEqual(computeFindings(runs, {}, thresholds))
    expect(exposure.get('check-not-passing:g')?.couldShow.map((r) => r.traceId)).toEqual([
      'trace-a',
      'trace-b',
      'trace-c'
    ])
  })
})
