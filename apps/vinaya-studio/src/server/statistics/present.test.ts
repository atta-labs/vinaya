import { describe, expect, test } from 'bun:test'
import {
  known,
  type RoundSummary,
  type RunSummary,
  type SeatSummary,
  unknown
} from '@harness/kernel/telemetry/statistics/summary.ts'
import { STATISTICS_ANSWER_IDS, type StatisticsFilters } from '@vinaya/statistics'
import {
  durationWords,
  filterRuns,
  median,
  parseProjectRegistry,
  presentStatisticsDetail,
  projectsOfRun,
  presentRun,
  presentStatisticsPicture,
  processOfRun,
  tokenWords
} from './present.ts'

const U = <T = never>(reason = 'not recorded') => unknown<T>(reason)
const NOW = Date.parse('2026-12-07T00:00:00.000Z')
const DAY = 86_400_000
const ALL: StatisticsFilters = { repository: null, period: 'all', process: 'vinaya-strict' }
const READ = {
  repositoryOf: () => 'atta-labs/vinaya',
  sources: [{ name: "this machine's copy", reached: true, detail: 'read' }]
}

function seat(name: string, extra: Partial<SeatSummary> = {}): SeatSummary {
  return {
    seat: name,
    models: [],
    agentTimeMs: known(1000),
    intervals: [],
    unfinishedSpans: 0,
    inputTokens: known(100),
    outputTokens: known(200),
    cacheReadTokens: known(700),
    cost: U('no cost recorded'),
    costKinds: [],
    unknownUsageSpans: 0,
    unknownCostSpans: 1,
    unknownReasons: ['no cost recorded'],
    ...extra
  }
}

function round(number: number, extra: Partial<RoundSummary> = {}): RoundSummary {
  return {
    number,
    outcome: known('green'),
    filesChanged: known(5),
    linesAdded: known(30),
    linesRemoved: known(4),
    timeMs: known(100),
    verdicts: known({ 'code-reviewer': 'approve', security: 'approve' }),
    findings: U(),
    confidence: known(90),
    extraTurnSpent: known(false),
    comparison: U(),
    ...extra
  }
}

function run(id: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    runId: known(id),
    traceId: `trace-${id}`,
    workRef: known('2535'),
    startedAt: known(new Date(NOW - DAY).toISOString()),
    endedAt: known(new Date(NOW - DAY + 60_000).toISOString()),
    finished: true,
    outcome: known('ok'),
    stopRule: known('approved'),
    rounds: known(1),
    totalMs: known(600_000),
    timeToGreenMs: known(540_000),
    pauses: 0,
    waitedMs: known(0),
    seats: [seat('developer', { models: ['sonnet'] }), seat('code-reviewer', { models: ['sonnet'] })],
    agentClockMs: known(300_000),
    roundSummaries: [round(1)],
    checks: U(),
    failedNames: U(),
    notPassed: [],
    checkTimeMs: known({ local: { summedMs: 120_000, intervals: 1, unfinished: 0 } }),
    phaseTimeMs: U(),
    processName: known('vinaya'),
    processVersion: known('0.5.23'),
    flowVersion: known('v2'),
    processDigest: U(),
    pullRequestNumber: U(),
    pullRequestState: U(),
    reverts: 0,
    incidents: 0,
    ...extra
  }
}

describe('words', () => {
  test('durations, tokens and the median read as recorded figures', () => {
    expect(durationWords(41_000)).toBe('41s')
    expect(durationWords(980_000)).toBe('16m 20s')
    expect(durationWords(7_500_000)).toBe('2h 05m')
    expect(tokenWords(940)).toBe('940')
    expect(tokenWords(12_400)).toBe('12K')
    expect(tokenWords(1_900_000)).toBe('1.9M')
    expect(tokenWords(1_569_000_000)).toBe('1.6B')
    expect(median([])).toBeNull()
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 3, 2])).toBe(2)
  })
})

describe('the filters', () => {
  test('a period keeps runs started inside it and drops a run with no start', () => {
    const runs = [
      run('recent'),
      run('old', { startedAt: known(new Date(NOW - 40 * DAY).toISOString()) }),
      run('no-start', { startedAt: U() })
    ]
    expect(filterRuns(runs, { ...ALL, period: '30d' }, NOW).map((r) => r.traceId)).toEqual(['trace-recent'])
    expect(filterRuns(runs, ALL, NOW)).toHaveLength(3)
  })

  test('a process is read from the run start; a hook run names its host, which no chip matches', () => {
    expect(processOfRun(run('v'))).toBe('vinaya-strict')
    expect(processOfRun(run('h', { processName: known('claude-code'), processVersion: U() }))).toBeNull()
    expect(processOfRun(run('s', { processName: known('superpowers') }))).toBe('superpowers')
    // A summary stored before the process name was kept has no such figure: its version marks a Vinaya run.
    const { processName: _dropped, ...older } = run('old')
    expect(processOfRun(older as RunSummary)).toBe('vinaya-strict')
    const runs = [run('v'), run('h', { processName: known('claude-code'), processVersion: U() })]
    expect(filterRuns(runs, { ...ALL, process: 'vinaya-strict' }, NOW)).toHaveLength(1)
    expect(filterRuns(runs, { ...ALL, process: 'gsd' }, NOW)).toHaveLength(0)
  })
})

describe('the project filter', () => {
  const REGISTRY = parseProjectRegistry(
    [
      '| Project | Path | Specs |',
      '|---|---|---|',
      '| cli | `apps/cli` | x |',
      '| vinaya | `.` | x |',
      '| studio | `apps/vinaya-studio` | x |'
    ].join('\n')
  )
  const folderOf = (value: string) => ({ folder: known(value) })

  test('a run with a recorded name counts under that project', () => {
    const named = run('named', { projects: known(['ui']), ...folderOf('apps/cli') })
    expect(projectsOfRun(named, REGISTRY)).toEqual(known(['ui']))
    expect(filterRuns([named], { ...ALL, project: 'ui' }, NOW, REGISTRY)).toHaveLength(1)
    expect(filterRuns([named], { ...ALL, project: 'cli' }, NOW, REGISTRY)).toHaveLength(0)
  })

  test('a folder counts under the row whose path is its longest whole-segment prefix', () => {
    expect(projectsOfRun(run('a', folderOf('apps/cli/src')), REGISTRY)).toEqual(known(['cli']))
    expect(projectsOfRun(run('b', folderOf('apps/vinaya-studio')), REGISTRY)).toEqual(known(['studio']))
    expect(projectsOfRun(run('c', folderOf('packages/x')), REGISTRY)).toEqual(known(['vinaya']))
    expect(projectsOfRun(run('d', folderOf('.')), REGISTRY)).toEqual(known(['vinaya']))
  })

  test('apps/cli-tools does not match apps/cli', () => {
    expect(projectsOfRun(run('e', folderOf('apps/cli-tools')), REGISTRY)).toEqual(known(['vinaya']))
    const rows = REGISTRY.filter((row) => row.project !== 'vinaya')
    expect(projectsOfRun(run('e', folderOf('apps/cli-tools')), rows).known).toBe(false)
  })

  test('All projects keeps runs whose project is unknown', () => {
    const unknownProject = run('u')
    expect(projectsOfRun(unknownProject, REGISTRY).known).toBe(false)
    expect(filterRuns([unknownProject], ALL, NOW, REGISTRY)).toHaveLength(1)
    expect(filterRuns([unknownProject], { ...ALL, project: 'cli' }, NOW, REGISTRY)).toHaveLength(0)
  })

  test('the picture lists the projects of the period and keeps the choice', () => {
    const runs = [run('a', folderOf('apps/cli')), run('b', { projects: known(['ui']) }), run('c')]
    const picture = presentStatisticsPicture(runs, { ...ALL, project: 'cli' }, NOW, { ...READ, registry: REGISTRY })
    if (picture.kind === 'reading') throw new Error('expected answers')
    expect(picture.projects).toEqual(['cli', 'ui'])
    expect(picture.filters.project).toBe('cli')
  })
})

describe('the picture', () => {
  test('a Log with no used run is the empty state, with any unreached source named', () => {
    const picture = presentStatisticsPicture([run('u', { finished: false })], ALL, NOW, {
      ...READ,
      sources: [{ name: 'Log server', reached: false, detail: 'not reached · timed out' }]
    })
    expect(picture.kind).toBe('empty')
    expect(picture.kind === 'empty' ? picture.gap?.title : null).toBe('Log server not reached.')
  })

  test('every answer is drawn, in screen order, with its coverage', () => {
    const runs = [
      run('a'),
      run('b', { stopRule: known('escalated'), rounds: known(3), timeToGreenMs: U() }),
      run('c', { finished: false }),
      run('d', { workRef: U() })
    ]
    const picture = presentStatisticsPicture(runs, ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    expect(picture.answers.map((a) => a.id)).toEqual([...STATISTICS_ANSWER_IDS])
    expect(picture.answers.map((a) => a.number)).toEqual([
      'Q1',
      'Q2',
      'Q3',
      'Q4',
      'Q5',
      'Q6',
      'Q7',
      'Q8',
      'Q9',
      'Q10',
      'Q11'
    ])
    expect(picture.coverage).toEqual({ read: 4, used: 2, unfinished: 1, noWorkReference: 1 })
    expect(picture.gap).toBeNull()
    const q1 = picture.answers[0]
    expect(q1?.figure).toBe('1/2')
    expect(q1?.bars[0]).toMatchObject({ label: 'sonnet', value: '1 of 2 green · 1 escalated', tone: 'warning' })
  })

  test('a figure the Log cannot give reads unknown, never zero', () => {
    const picture = presentStatisticsPicture([run('a')], ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    const byId = Object.fromEntries(picture.answers.map((a) => [a.id, a]))
    expect(byId.q7?.figure).toBeNull()
    expect(byId.q7?.unknowns[0]?.what).toBe('Determinism')
    expect(byId.q3?.unknowns[0]).toEqual({
      what: 'Cost in money for 2 seats',
      why: 'their agents report tokens, not price'
    })
    expect(byId.q5?.bars.find((b) => b.label === 'escapes: reverts')?.state).toBe('unknown')
    expect(picture.counts.find((c) => c.label === 'ESCAPES')?.value).toBe('?')
  })

  test('the catches headline never adds an unknown part as zero: it names the known part alone', () => {
    const failed = run('a', {
      failedNames: known(['lint']),
      notPassed: [{ name: 'lint', version: 'v1', result: 'fail', round: 1 }]
    })
    const picture = presentStatisticsPicture([failed], ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    const q5 = picture.answers.find((a) => a.id === 'q5')
    expect(q5?.figure).toBe('1')
    expect(q5?.figureLabel).toBe('check failures; findings resolved unknown')
    expect(q5?.bars.find((b) => b.label === 'findings resolved')?.state).toBe('unknown')
  })

  test('a seat bar adds only the tasks the seat recorded in full, and names the ones it left out', () => {
    const partial = run('a', {
      seats: [
        seat('developer', { models: ['sonnet'] }),
        seat('code-reviewer', { models: ['sonnet'], cacheReadTokens: U('no cache-read count recorded') }),
        seat('security', { models: ['sonnet'], inputTokens: U('no input count recorded') })
      ]
    })
    const whole = run('b', { workRef: known('2536') })
    const picture = presentStatisticsPicture([partial, whole], ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    const q3 = picture.answers.find((a) => a.id === 'q3')
    expect(q3?.bars.map((b) => [b.label, b.value, b.state])).toEqual([
      ['developer', '2K', 'known'],
      ['code-reviewer', '1K · 1 left out', 'known'],
      ['security', 'unknown', 'unknown']
    ])
    expect(q3?.bars[1]?.share).toBeCloseTo(1 / 3)
    expect(q3?.unknowns[0]?.what).toBe('Tokens of 2 seats on tasks')
  })

  test('tokens count input, output and cache reads; time is the median run', () => {
    const picture = presentStatisticsPicture([run('a'), run('b', { workRef: known('2536') })], ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    const q3 = picture.answers.find((a) => a.id === 'q3')
    expect(q3?.figure).toBe('2K')
    expect(q3?.coverage).toBe('2 runs · 2 of 2 tasks recorded every seat')
    const q4 = picture.answers.find((a) => a.id === 'q4')
    expect(q4?.figure).toBe('10m 00s')
    expect(q4?.bars.map((b) => `${b.label} ${b.value}`)).toEqual([
      'agents working 5m 00s',
      'checks 2m 00s',
      'waiting 0s'
    ])
  })

  test('a change-size band of fewer than five runs shows its count, hatched, and the card says why', () => {
    const picture = presentStatisticsPicture([run('a')], ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    const q10 = picture.answers.find((a) => a.id === 'q10')
    expect(q10?.figure).toBeNull()
    expect(q10?.bars.map((b) => b.state)).toEqual(['too-few', 'too-few', 'too-few'])
    expect(q10?.bars[1]?.value).toBe('1 run · too few')
    expect(q10?.note?.lead).toBe('Too few runs')
  })
})

describe('one answer opened', () => {
  test('Q1 lists each model with its rounds and the runs behind it', () => {
    const runs = [run('a'), run('b', { rounds: known(2), workRef: known('Task 1') })]
    const detail = presentStatisticsDetail('q1', runs, ALL, NOW, READ)
    expect(detail?.keyLabel).toBe('MODEL')
    const row = detail?.rows[0]
    expect(row?.key).toBe('sonnet')
    expect(row?.runCount).toBe(2)
    expect(row?.cells[4]).toEqual({ kind: 'rounds', counts: [1, 1, 0] })
    expect(row?.runs.map((r) => [r.title, r.reference, r.taskNumber, r.process, r.repository])).toEqual([
      ['Task #2535', '#2535', 2535, 'vinaya strict 0.5.23', 'atta-labs/vinaya'],
      ['Task 1', 'run b', null, 'vinaya strict 0.5.23', 'atta-labs/vinaya']
    ])
  })

  test('an opened answer names a source it could not read, as the board does', () => {
    const detail = presentStatisticsDetail('q1', [run('a')], ALL, NOW, {
      ...READ,
      sources: [...READ.sources, { name: 'Log server', reached: false, detail: 'not read · set READ_TOKEN' }]
    })
    expect(detail?.gap?.title).toBe('Log server not reached.')
    expect(presentStatisticsDetail('q1', [run('a')], ALL, NOW, READ)?.gap).toBeNull()
  })

  test('an answer with no used run opens on nothing', () => {
    expect(presentStatisticsDetail('q2', [], ALL, NOW, READ)).toBeNull()
  })
})

describe('unknown figures', () => {
  test('a per-model or per-run figure is named without the model or the run id', () => {
    const picture = presentStatisticsPicture(
      [run('a', { timeToGreenMs: unknown('no time to green recorded') })],
      ALL,
      NOW,
      READ
    )
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    expect(picture.answers[0]?.unknowns).toEqual([{ what: 'Time to green', why: 'no time to green recorded' }])
  })

  const noFindings = known({ total: 0, bySeverity: {}, blocking: 0, notBlocking: 0, bySeat: {} })
  const noVerdicts = (number: number) =>
    round(number, { verdicts: U('no review verdicts recorded for the round'), findings: noFindings })
  const q2Unknowns = (runs: RunSummary[]) => {
    const picture = presentStatisticsPicture(runs, ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    return picture.answers.find((a) => a.id === 'q2')?.unknowns.map((u) => u.what)
  }

  test('a gap counts the runs it touches, never the rounds, and names no count for a single run', () => {
    expect(q2Unknowns([run('a', { roundSummaries: [noVerdicts(1), noVerdicts(2)] })])).toContain('Round verdicts')
    expect(
      q2Unknowns([
        run('a', { roundSummaries: [noVerdicts(1), noVerdicts(2)] }),
        run('b', { roundSummaries: [noVerdicts(1)] })
      ])
    ).toContain('Round verdicts · 2 runs')
  })

  test("a seat's gap is counted in seats, not runs", () => {
    const withFindings = round(1, {
      findings: known({
        total: 2,
        bySeverity: { minor: 2 },
        blocking: 0,
        notBlocking: 2,
        bySeat: { 'code-reviewer': { total: 1, blocking: 0 }, security: { total: 1, blocking: 0 } }
      })
    })
    expect(q2Unknowns([run('a', { roundSummaries: [withFindings] })])).toContain('Findings by severity · 2 seats')
  })

  test('one figure missing for reasons that carry their own numbers is one gap, not one per number', () => {
    const paused = (id: string, open: number) =>
      run(id, { pauses: open, waitedMs: unknown(`${open} pause(s) not ended`) })
    const picture = presentStatisticsPicture([paused('a', 1), paused('b', 2), paused('c', 3)], ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error(picture.kind)
    const q4 = picture.answers.find((a) => a.id === 'q4')?.unknowns.map((u) => u.what) ?? []
    expect(q4.filter((w) => w.startsWith('Waited'))).toEqual(['Waited · 3 runs'])
  })

  test('the strip counts each reason once, however many runs it touches', () => {
    const many = ['a', 'b', 'c', 'd'].map((id) => run(id, { timeToGreenMs: unknown('no time to green recorded') }))
    const one = presentStatisticsPicture([many[0] as RunSummary], ALL, NOW, READ)
    const four = presentStatisticsPicture(many, ALL, NOW, READ)
    if (one.kind !== 'answers' || four.kind !== 'answers') throw new Error('no answers')
    const strip = (p: typeof one) => p.counts.find((c) => c.label === 'REASONS UNKNOWN')?.value
    expect(strip(four)).toBe(strip(one))
    expect(four.counts.some((c) => c.label === 'FIGURES UNKNOWN')).toBe(false)
  })

  test('a figure missing for two different reasons shows each reason, and the strip counts both', () => {
    const missing = run('a', { timeToGreenMs: unknown('no time to green recorded') })
    const twice = [missing, run('b', { timeToGreenMs: unknown('no time to green recorded') })]
    const other = run('c', { timeToGreenMs: unknown('the run has not ended') })
    const one = presentStatisticsPicture(twice, ALL, NOW, READ)
    const two = presentStatisticsPicture([...twice, other], ALL, NOW, READ)
    if (one.kind !== 'answers' || two.kind !== 'answers') throw new Error('no answers')
    const q1 = two.answers.find((a) => a.id === 'q1')?.unknowns ?? []
    expect(q1.filter((u) => u.what.startsWith('Time to green'))).toEqual([
      { what: 'Time to green · 2 runs', why: 'no time to green recorded' },
      { what: 'Time to green', why: 'the run has not ended' }
    ])
    const strip = (p: typeof one) => Number(p.counts.find((c) => c.label === 'REASONS UNKNOWN')?.value)
    expect(strip(two)).toBe(strip(one) + 1)
  })
})

describe('a run that merged', () => {
  test('with no stop rule, is counted green in the headline and its row reads green', () => {
    const merged = run('a', { stopRule: U('no stop rule recorded'), pullRequestState: known('merged'), pauses: 1 })
    const picture = presentStatisticsPicture([merged], ALL, NOW, READ)
    if (picture.kind !== 'answers') throw new Error('empty picture')
    expect(picture.answers[0]?.figure).toBe('1/1')
    expect(presentRun(merged, 'a', 'acme/widgets').state).toBe('green')
  })
})

describe('a run the sweep closed', () => {
  test('its row says the sweep ended it and why; a run its runner ended says nothing of the kind', () => {
    const swept = presentRun(run('a', { sweptBecause: 'pull request merged' }), 'a', 'acme/widgets')
    expect(swept.sweptBecause).toBe('pull request merged')
    expect('sweptBecause' in presentRun(run('b'), 'b', 'acme/widgets')).toBe(false)
  })

  test('a paused run the sweep closed shows as stopped, never paused; one its runner left paused stays paused', () => {
    const swept = presentRun(
      run('a', { pauses: 1, stopRule: U(), sweptBecause: 'pull request merged' }),
      'a',
      'acme/widgets'
    )
    expect(swept.state).toBe('stopped')
    expect(presentRun(run('b', { pauses: 1, stopRule: U() }), 'b', 'acme/widgets').state).toBe('paused')
  })
})
