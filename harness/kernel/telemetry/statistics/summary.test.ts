import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { connect } from '@attalabs/vinaya-log-sdk/writer'
import { readRunRecords } from './collect'
import { known, stretchesOf, SUMMARY_VERSION, summarizeRun } from './summary'

const TRACE = 'a'.repeat(32)
const SEC = 1_000_000_000n
const at = (seconds: number): string => (BigInt(seconds) * SEC).toString()

let counter = 0
const id = (): string => (++counter).toString(16).padStart(16, '0')

type Attrs = OtelRecord['attributes']

function span(
  name: string,
  start: number,
  end: number,
  attributes: Attrs = {},
  parent: string | null = null,
  spanId = id()
): OtelRecord {
  return {
    kind: 'span',
    traceId: TRACE,
    spanId,
    parentSpanId: parent,
    name,
    startTime: end === 0 ? at(0) : at(start),
    time: end === 0 ? '0' : at(end),
    attributes,
    resource: { [A.flowVersion]: 'flow-3', [A.processDigest]: 'sha256:abc' },
    seq: null,
    writerId: null,
    eventId: null,
    provenance: 'governed',
    source: 'test'
  }
}

function event(
  name: string,
  time: number,
  attributes: Attrs = {},
  kind: 'event' | 'started' = 'event',
  spanId = id()
): OtelRecord {
  return { ...span(name, 0, time, attributes, null, spanId), kind, startTime: null, time: at(time) }
}

const writer = (record: OtelRecord, writerId: string): OtelRecord => ({ ...record, writerId })

const RUN = 'run0000000000001'

function baseRun(extra: Attrs = {}) {
  return [
    event(
      E.runStarted,
      100,
      {
        [A.runId]: 'run-1',
        [A.workRef]: 'task-9',
        [A.processName]: 'vinaya',
        [A.processVersion]: 'p-2',
        [A.runSeats]: ['seat-a', 'seat-b'],
        [A.runSeatModels]: ['seat-a=model-x']
      },
      'started',
      RUN
    ),
    span(
      `${S.run} flow`,
      100,
      400,
      {
        [A.runId]: 'run-1',
        [A.workRef]: 'task-9',
        [A.runRounds]: 2,
        [A.runTotalMs]: 300_000,
        [A.runTimeToGreenMs]: 250_000,
        [A.runOutcome]: 'ready',
        ...extra
      },
      null,
      RUN
    )
  ]
}

describe('summarizeRun: the run', () => {
  test('a finished run states its identity, times, outcome, stop rule, rounds and waits', () => {
    const pause = span(S.pause, 150, 180, {}, RUN)
    const pauseStart = event(E.pauseStarted, 150, {}, 'started', pause.spanId)
    const records = [...baseRun(), event(E.stopRuleMet, 390, { [A.rule]: 'approved' }), pause, pauseStart]
    const summary = summarizeRun(records)
    expect(summary).not.toBeNull()
    expect(summary?.runId).toEqual({ known: true, value: 'run-1' })
    expect(summary?.traceId).toBe(TRACE)
    expect(summary?.workRef).toEqual({ known: true, value: 'task-9' })
    expect(summary?.startedAt).toEqual({ known: true, value: new Date(100_000).toISOString() })
    expect(summary?.endedAt).toEqual({ known: true, value: new Date(400_000).toISOString() })
    expect(summary?.finished).toBe(true)
    expect(summary?.outcome).toEqual({ known: true, value: 'ready' })
    expect(summary?.stopRule).toEqual({ known: true, value: 'approved' })
    expect(summary?.rounds).toEqual({ known: true, value: 2 })
    expect(summary?.totalMs).toEqual({ known: true, value: 300_000 })
    expect(summary?.timeToGreenMs).toEqual({ known: true, value: 250_000 })
    expect(summary?.pauses).toBe(1)
    expect(summary?.waitedMs).toEqual({ known: true, value: 30_000 })
    expect(summary?.processName).toEqual({ known: true, value: 'vinaya' })
    expect(summary?.processVersion).toEqual({ known: true, value: 'p-2' })
    expect(summary?.flowVersion).toEqual({ known: true, value: 'flow-3' })
    expect(summary?.processDigest).toEqual({ known: true, value: 'sha256:abc' })
  })

  test('names the error of the last exit, and nothing when it names none', () => {
    expect(summarizeRun(baseRun())?.exitError).toBeUndefined()
    const exits = [
      ...baseRun(),
      event(E.exited, 395, { [A.errorType]: 'review_failed' }),
      event(E.exited, 380, { [A.errorType]: 'earlier' })
    ]
    expect(summarizeRun(exits)?.exitError).toBe('review_failed')
  })

  test('the workflow is the latest name any record carries, else the flow id, else vinaya-loop, else session', () => {
    const marked = [...baseRun(), event(E.stopRuleMet, 390, { [A.workflowName]: 'vibe' })]
    expect(summarizeRun(marked)?.workflow).toBe('vibe')
    const remarked = [
      ...marked,
      event(E.stopRuleMet, 380, { [A.workflowName]: 'earlier' }),
      event(E.stopRuleMet, 395, { [A.workflowName]: 'later' })
    ]
    expect(summarizeRun(remarked)?.workflow).toBe('later')

    const flowed = baseRun().map((r) => ({ ...r, resource: { ...r.resource, [A.flowId]: 'vibe' } }))
    expect(summarizeRun(flowed)?.workflow).toBe('vibe')
    expect(summarizeRun(baseRun())?.workflow).toBe('vinaya-loop')

    const hooked = baseRun().map((r) => ({ ...r, provenance: 'reported' as const }))
    expect(summarizeRun(hooked)?.workflow).toBe('session')
  })

  test('records with no run start give no summary', () => {
    expect(summarizeRun([])).toBeNull()
    expect(summarizeRun([event(E.stopRuleMet, 5, { [A.rule]: 'approved' }), span(`${S.round} 1`, 1, 2)])).toBeNull()
  })

  test('a run whose span has not ended is unfinished and its ended figures are unknown', () => {
    const summary = summarizeRun([baseRun()[0] as OtelRecord])
    expect(summary?.finished).toBe(false)
    expect(summary?.endedAt.known).toBe(false)
    for (const figure of [summary?.outcome, summary?.totalMs, summary?.timeToGreenMs, summary?.rounds]) {
      expect(figure?.known).toBe(false)
      expect(figure && !figure.known ? figure.reason : '').not.toBe('')
    }
    expect(summary?.stopRule).toEqual({ known: false, reason: 'no stop rule recorded' })
  })

  test('a run span with an unset end time is unfinished too', () => {
    const [start, run] = baseRun() as [OtelRecord, OtelRecord]
    const summary = summarizeRun([start, { ...run, time: '0' }])
    expect(summary?.finished).toBe(false)
  })

  test('absent figures read unknown with a reason, never zero', () => {
    const summary = summarizeRun([event(E.runStarted, 1, {}, 'started', RUN), span(S.run, 1, 5, {}, null, RUN)])
    expect(summary?.runId.known).toBe(false)
    expect(summary?.workRef.known).toBe(false)
    expect(summary?.outcome).toEqual({ known: false, reason: 'no run outcome recorded' })
    expect(summary?.timeToGreenMs).toEqual({ known: false, reason: 'no time to green recorded' })
    expect(summary?.rounds).toEqual({ known: false, reason: 'no round count recorded' })
    expect(summary?.checks.known).toBe(false)
    expect(summary?.pullRequestNumber.known).toBe(false)
    expect(summary?.pullRequestState.known).toBe(false)
    expect(summary?.seats).toEqual([])
    expect(summary?.agentClockMs.known).toBe(false)
  })

  test('two runs of one work reference are two summaries keyed by trace', () => {
    const first = summarizeRun(baseRun())
    const second = summarizeRun(baseRun().map((r) => ({ ...r, traceId: 'b'.repeat(32) })))
    expect(first?.workRef).toEqual(second?.workRef)
    expect(first?.traceId).not.toBe(second?.traceId)
  })

  test('an open pause makes the time waited unknown', () => {
    const open = event(E.pauseStarted, 150, {}, 'started')
    const summary = summarizeRun([...baseRun(), open])
    expect(summary?.pauses).toBe(1)
    expect(summary?.waitedMs.known).toBe(false)
  })

  test('a later round-one start leaves the carried run at three rounds and both times cover the whole run', () => {
    const [start, run] = baseRun({ [A.runRounds]: 1, [A.runTotalMs]: 180_000, [A.runTimeToGreenMs]: 180_000 }) as [
      OtelRecord,
      OtelRecord
    ]
    const records = [
      start,
      run,
      writer(event(E.roundStarted, 110, { [A.roundNumber]: 1 }, 'started', 'round-1'), 'first'),
      writer(span(S.round, 110, 140, { [A.roundNumber]: 1 }, null, 'round-1'), 'first'),
      writer(event(E.roundStarted, 150, { [A.roundNumber]: 2 }, 'started', 'round-2'), 'first'),
      writer(span(S.round, 150, 180, { [A.roundNumber]: 2 }, null, 'round-2'), 'first'),
      writer(event(E.roundStarted, 190, { [A.roundNumber]: 3 }, 'started', 'round-3'), 'first'),
      writer(event(E.exited, 200, { [A.exitKind]: 'signal' }), 'first'),
      writer(event(E.roundStarted, 210, { [A.roundNumber]: 1 }, 'started', 'round-1'), 'second'),
      writer(event(E.stopRuleMet, 300, { [A.rule]: 'approved' }), 'second'),
      writer(event(E.exited, 400, { [A.exitKind]: 'finished' }), 'second')
    ]
    const summary = summarizeRun(records)
    expect(summary?.rounds).toEqual({ known: true, value: 3 })
    expect(summary?.totalMs).toEqual({ known: true, value: 300_000 })
    expect(summary?.timeToGreenMs).toEqual({ known: true, value: 200_000 })
  })

  test("a carried run's time to green ends at its own approval, not the one a later forge sync writes", () => {
    const [start, run] = baseRun({ [A.runTimeToGreenMs]: 90_000 }) as [OtelRecord, OtelRecord]
    const records = [
      start,
      run,
      writer(event(E.exited, 200, { [A.exitKind]: 'paused' }), 'first'),
      writer(event(E.stopRuleMet, 300, { [A.rule]: 'approved' }), 'second'),
      writer(event(E.exited, 400, { [A.exitKind]: 'finished' }), 'second'),
      writer(event(E.changeMerged, 259_200, {}), 'sync'),
      writer(event(E.stopRuleMet, 259_200, { [A.rule]: 'approved' }), 'sync')
    ]
    expect(summarizeRun(records)?.timeToGreenMs).toEqual({ known: true, value: 200_000 })
  })

  test('a resumed process opening round one and continuing round three leaves the run at three rounds', () => {
    const [start, run] = baseRun({ [A.runRounds]: 3 }) as [OtelRecord, OtelRecord]
    const records = [
      start,
      run,
      writer(event(E.roundStarted, 110, { [A.roundNumber]: 1 }, 'started', 'round-1'), 'first'),
      writer(span(S.round, 110, 140, { [A.roundNumber]: 1 }, null, 'round-1'), 'first'),
      writer(event(E.roundStarted, 150, { [A.roundNumber]: 2 }, 'started', 'round-2'), 'first'),
      writer(span(S.round, 150, 180, { [A.roundNumber]: 2 }, null, 'round-2'), 'first'),
      writer(event(E.roundStarted, 190, { [A.roundNumber]: 3 }, 'started', 'round-3'), 'first'),
      writer(event(E.exited, 200, { [A.exitKind]: 'paused' }), 'first'),
      writer(event(E.roundStarted, 210, { [A.roundNumber]: 1 }, 'started', 'round-1'), 'second'),
      writer(event(E.roundStarted, 250, { [A.roundNumber]: 3 }, 'started', 'round-3'), 'second'),
      writer(span(S.round, 190, 290, { [A.roundNumber]: 3 }, null, 'round-3'), 'second'),
      writer(event(E.stopRuleMet, 300, { [A.rule]: 'approved' }), 'second'),
      writer(event(E.exited, 400, { [A.exitKind]: 'finished' }), 'second')
    ]
    expect(summarizeRun(records)?.rounds).toEqual({ known: true, value: 3 })
  })

  test('a pause after round two and repeated starts on resume leave the run at two rounds', () => {
    const records = [
      ...baseRun({ [A.runRounds]: 4 }),
      writer(event(E.roundStarted, 110, { [A.roundNumber]: 1 }, 'started', 'round-1'), 'first'),
      writer(span(S.round, 110, 140, { [A.roundNumber]: 1 }, null, 'round-1'), 'first'),
      writer(event(E.roundStarted, 150, { [A.roundNumber]: 2 }, 'started', 'round-2'), 'first'),
      writer(span(S.round, 150, 180, { [A.roundNumber]: 2 }, null, 'round-2'), 'first'),
      writer(event(E.exited, 200, { [A.exitKind]: 'paused' }), 'first'),
      writer(event(E.roundStarted, 210, { [A.roundNumber]: 1 }, 'started', 'round-1'), 'second'),
      writer(event(E.roundStarted, 220, { [A.roundNumber]: 2 }, 'started', 'round-2'), 'second'),
      writer(event(E.roundStarted, 260, { [A.roundNumber]: 2 }, 'started', 'round-2'), 'second'),
      writer(event(E.roundStarted, 300, { [A.roundNumber]: 2 }, 'started', 'round-2'), 'second'),
      writer(event(E.exited, 400, { [A.exitKind]: 'finished' }), 'second')
    ]
    expect(summarizeRun(records)?.rounds).toEqual({ known: true, value: 2 })
  })

  test('a run naming no round keeps its recorded count with one process or two', () => {
    const records = [...baseRun(), event(E.stopRuleMet, 390, { [A.rule]: 'approved' }), event(E.exited, 400, {})]
    const summary = summarizeRun(records)
    expect(summary?.rounds).toEqual({ known: true, value: 2 })
    expect(summary?.totalMs).toEqual({ known: true, value: 300_000 })
    expect(summary?.timeToGreenMs).toEqual({ known: true, value: 250_000 })
    const carried = [...records, writer(event(E.exited, 200, { [A.exitKind]: 'paused' }), 'first')]
    expect(summarizeRun(carried)?.rounds).toEqual({ known: true, value: 2 })
  })

  test('a run whose recorded count is 4 and whose records name rounds 1 and 2 reads 2 rounds', () => {
    // Recorded before the fix: the runner counted every round ending, and a ready push sent round 2 back twice.
    const records = [
      ...baseRun({ [A.runRounds]: 4 }),
      event(E.roundStarted, 110, { [A.roundNumber]: 1 }, 'started', 'round-1'),
      span(S.round, 110, 140, { [A.roundNumber]: 1 }, null, 'round-1'),
      event(E.roundStarted, 150, { [A.roundNumber]: 2 }, 'started', 'round-2'),
      span(S.round, 150, 380, { [A.roundNumber]: 2 }, null, 'round-2'),
      event(E.checkRead, 370, { [A.round]: 2 }),
      event(E.exited, 400, {})
    ]
    expect(summarizeRun(records)?.rounds).toEqual({ known: true, value: 2 })
    const carried = [...records, { ...event(E.exited, 200, {}), writerId: 'first' }]
    expect(summarizeRun(carried)?.rounds).toEqual({ known: true, value: 2 })
  })

  test('a check naming round four sets the count when the run only started rounds one through three', () => {
    const records = [
      ...baseRun({ [A.runRounds]: 3 }),
      event(E.roundStarted, 110, { [A.roundNumber]: 1 }, 'started'),
      event(E.roundStarted, 150, { [A.roundNumber]: 2 }, 'started'),
      event(E.roundStarted, 190, { [A.roundNumber]: 3 }, 'started'),
      event(E.checkRead, 200, { [A.round]: 4 })
    ]
    expect(summarizeRun(records)?.rounds).toEqual({ known: true, value: 4 })
  })

  test('the summary version is raised past the version that read the recorded round count', () => {
    expect(SUMMARY_VERSION).toBeGreaterThan(1)
  })

  test('the summary version is raised past the version that counted cut-off turns as missing usage', () => {
    expect(SUMMARY_VERSION).toBeGreaterThan(2)
  })

  test('a run whose records carry project names reads them back', () => {
    const summary = summarizeRun(baseRun({ [A.workProjects]: ['cli', 'ui'], [A.workFolder]: 'apps/cli' }))
    expect(summary?.projects).toEqual({ known: true, value: ['cli', 'ui'] })
    expect(summary?.folder).toEqual({ known: true, value: 'apps/cli' })
  })

  test('a run with only a folder reads the folder and no project', () => {
    const summary = summarizeRun(baseRun({ [A.workFolder]: '.' }))
    expect(summary?.folder).toEqual({ known: true, value: '.' })
    expect(summary?.projects?.known).toBe(false)
  })

  test('a run with neither reads both unknown with a reason', () => {
    const summary = summarizeRun(baseRun())
    expect(summary?.projects).toEqual({ known: false, reason: 'no project recorded' })
    expect(summary?.folder).toEqual({ known: false, reason: 'no folder recorded' })
  })

  test('the summary version is raised past the version that carried no project or folder', () => {
    expect(SUMMARY_VERSION).toBeGreaterThan(4)
  })

  test('a total time missing from the run span is derived from its own start and end', () => {
    const [start, run] = baseRun() as [OtelRecord, OtelRecord]
    const { [A.runTotalMs]: _drop, ...attrs } = run.attributes
    const summary = summarizeRun([start, { ...run, attributes: attrs }])
    expect(summary?.totalMs).toEqual({ known: true, value: 300_000 })
  })
})

describe('summarizeRun: the evidence of pauses, rulings, finding categories and judged checks', () => {
  const resource = { [A.hostId]: 'host-1', [A.settingsDigest]: 'sha256:set' }
  const withResource = (records: OtelRecord[]): OtelRecord[] =>
    records.map((r) => (r.name === E.runStarted ? { ...r, resource: { ...r.resource, ...resource } } : r))

  const evidence = (): OtelRecord[] => {
    const first = span(S.pause, 150, 160, { [A.pauseBy]: 'person', [A.rulingKind]: 'send_back' }, RUN)
    const second = span(S.pause, 200, 210, { [A.pauseBy]: 'person' }, RUN)
    return [
      ...withResource(baseRun({ [A.workGroup]: 'ignored-on-span' })).map((r) =>
        r.kind === 'started' ? { ...r, attributes: { ...r.attributes, [A.workGroup]: 'tranche-x' } } : r
      ),
      first,
      event(
        E.pauseStarted,
        150,
        { [A.pauseWhy]: 'needs ruling', [A.pauseCause]: 'reported-a' },
        'started',
        first.spanId
      ),
      event(E.pauseVerified, 155, { [A.pauseCause]: 'verified-a' }, 'event', first.spanId),
      second,
      event(E.pauseStarted, 200, {}, 'started', second.spanId),
      event(E.reviewVerdicts, 120, {
        [A.findingSeverities]: ['major', 'minor'],
        [A.findingCategories]: ['correctness', 'unknown']
      }),
      event(E.toolJudged, 130, {
        [A.toolJudgedBy]: ['commit-header', 'pr-body'],
        [A.toolRefusedBy]: 'pr-body',
        [A.toolRefusalReason]: 'bare-digits'
      }),
      event(E.toolJudged, 131, { [A.toolJudgedBy]: ['commit-header'] }),
      span(S.checks, 140, 141, { [A.checksRan]: 2, [A.checksRanNames]: ['commit-header', 'pr-body'] }),
      event(E.checkNotPassed, 141, { [A.checkName]: 'pr-body', [A.result]: 'fail' })
    ]
  }

  test('a run with the new records summarizes to their values', () => {
    const summary = summarizeRun(evidence())
    expect(summary?.workGroup).toEqual({ known: true, value: 'tranche-x' })
    expect(summary?.hostId).toEqual({ known: true, value: 'host-1' })
    expect(summary?.settingsDigest).toEqual({ known: true, value: 'sha256:set' })
    expect(summary?.pauseEntries).toMatchObject({
      known: true,
      value: [
        {
          why: 'needs ruling',
          cause: 'reported-a',
          verifiedCause: 'verified-a',
          ruling: { known: true, value: 'send_back' }
        },
        { why: 'unknown', cause: 'unrecorded', verifiedCause: null, ruling: { known: true, value: 'unknown' } }
      ]
    })
    expect(summary?.rulingKinds).toEqual({ known: true, value: ['send_back', 'unknown'] })
    expect(summary?.findingCategories).toEqual({ known: true, value: ['correctness', 'unknown'] })
    const judged = summary?.checkJudged
    expect(judged?.known).toBe(true)
    if (judged?.known) {
      expect(judged.value['pr-body']).toEqual({
        toolCalls: { known: true, value: 1 },
        toolRefused: { known: true, value: 1 },
        refusalReasons: { known: true, value: { 'bare-digits': 1 } },
        checkRuns: { known: true, value: 1 },
        notPassed: { known: true, value: 1 },
        writeRuns: { known: true, value: 0 },
        writeRefused: { known: true, value: 0 }
      })
      expect(judged.value['commit-header']?.toolCalls).toEqual({ known: true, value: 2 })
      expect(judged.value['commit-header']?.toolRefused).toEqual({ known: true, value: 0 })
    }
  })

  test('the same run without them reads each as unknown, never zero', () => {
    const summary = summarizeRun(baseRun())
    expect(summary?.workGroup?.known).toBe(false)
    expect(summary?.hostId?.known).toBe(false)
    expect(summary?.settingsDigest?.known).toBe(false)
    expect(summary?.pauseEntries?.known).toBe(false)
    expect(summary?.rulingKinds?.known).toBe(false)
    expect(summary?.findingCategories?.known).toBe(false)
    expect(summary?.checkJudged?.known).toBe(false)
  })

  test('a run with check runs but no judged-tool event reads the tool figures unknown', () => {
    const records = [...baseRun(), span(S.checks, 140, 141, { [A.checksRan]: 1, [A.checksRanNames]: ['pr-body'] })]
    const judged = summarizeRun(records)?.checkJudged
    expect(judged?.known).toBe(true)
    if (judged?.known) {
      expect(judged.value['pr-body']?.toolCalls.known).toBe(false)
      expect(judged.value['pr-body']?.toolRefused.known).toBe(false)
      expect(judged.value['pr-body']?.refusalReasons.known).toBe(false)
      expect(judged.value['pr-body']?.checkRuns).toEqual({ known: true, value: 1 })
    }
  })

  test('a write-path refusal and a gate failure of one check split into writeRefused, notPassed and checkRuns', () => {
    const records = [
      ...baseRun(),
      span(S.checks, 140, 141, { [A.checkWhere]: 'write', [A.checksRan]: 1, [A.checksRanNames]: ['premise'] }),
      event(E.checkNotPassed, 141, { [A.checkName]: 'premise', [A.result]: 'fail', [A.checkWhere]: 'write' }),
      span(S.checks, 150, 151, { [A.checkWhere]: 'local', [A.checksRan]: 1, [A.checksRanNames]: ['premise'] }),
      event(E.checkNotPassed, 151, { [A.checkName]: 'premise', [A.result]: 'fail', [A.checkWhere]: 'local' })
    ]
    const summary = summarizeRun(records)
    const judged = summary?.checkJudged
    expect(judged?.known).toBe(true)
    if (judged?.known) {
      expect(judged.value.premise?.writeRefused).toEqual({ known: true, value: 1 })
      expect(judged.value.premise?.writeRuns).toEqual({ known: true, value: 1 })
      expect(judged.value.premise?.notPassed).toEqual({ known: true, value: 1 })
      expect(judged.value.premise?.checkRuns).toEqual({ known: true, value: 1 })
    }
    expect(summary?.notPassed.map((n) => n.where)).toEqual(['write', 'local'])
  })

  test('records with no where on any event count as not write', () => {
    const records = [
      ...baseRun(),
      span(S.checks, 140, 141, { [A.checksRan]: 1, [A.checksRanNames]: ['premise'] }),
      event(E.checkNotPassed, 141, { [A.checkName]: 'premise', [A.result]: 'fail' })
    ]
    const judged = summarizeRun(records)?.checkJudged
    if (judged?.known) {
      expect(judged.value.premise?.notPassed).toEqual({ known: true, value: 1 })
      expect(judged.value.premise?.checkRuns).toEqual({ known: true, value: 1 })
      expect(judged.value.premise?.writeRefused).toEqual({ known: true, value: 0 })
    } else throw new Error('expected judged')
  })

  test('keeps each CI result with the commit it was read on, in time order, and no other span', () => {
    const ci = (time: number, commit: string | undefined, failed: string[]) =>
      span(S.checks, time, time + 1, {
        [A.checkWhere]: 'ci',
        [A.failedNames]: failed,
        ...(commit === undefined ? {} : { [A.workCommit]: commit })
      })
    const summary = summarizeRun([
      ...baseRun(),
      ci(130, 'c1', []),
      ci(110, 'c1', ['unit', 'unit']),
      ci(120, undefined, ['lint'])
    ]) as NonNullable<ReturnType<typeof summarizeRun>>
    expect(summary.ciReadings?.map((r) => [r.commit, r.failed])).toEqual([
      ['c1', ['unit']],
      ['c1', []]
    ])
  })

  test('a counted record adds its number to the judged calls and to its reason, and one with no number counts one', () => {
    const guard = { [A.toolJudgedBy]: ['command-guard'] }
    const refused = { ...guard, [A.toolRefusedBy]: 'command-guard', [A.toolRefusalReason]: 'hook-bypass' }
    const records = [
      ...baseRun(),
      event(E.toolJudged, 130, { ...guard, [A.checksRan]: 7 }),
      event(E.toolJudged, 131, { ...refused, [A.checksRan]: 3 }),
      event(E.toolJudged, 132, refused)
    ]
    const judged = summarizeRun(records)?.checkJudged
    if (!judged?.known) throw new Error('expected judged')
    expect(judged.value['command-guard']?.toolCalls).toEqual({ known: true, value: 11 })
    expect(judged.value['command-guard']?.toolRefused).toEqual({ known: true, value: 4 })
    expect(judged.value['command-guard']?.refusalReasons).toEqual({ known: true, value: { 'hook-bypass': 4 } })
  })

  test('the summary version is past 20, so a summary stored without the questions of the Advisor is read again', () => {
    expect(SUMMARY_VERSION).toBeGreaterThan(20)
  })
})

describe('reviews of a run', () => {
  const iso = (seconds: number) => known(new Date(seconds * 1000).toISOString())
  const seats = ['code-reviewer', 'security']
  const verdict = (time: number, attrs: Attrs = {}) =>
    event(E.reviewVerdicts, time, {
      [A.roundNumber]: 1,
      [A.seats]: seats,
      [A.verdicts]: ['approve', 'approve'],
      ...attrs
    })

  test('ordered by verdict time independently of the round span', () => {
    const summary = summarizeRun([...baseRun(), verdict(190), verdict(160)])
    expect(summary?.reviews?.map(({ at }) => at)).toEqual([iso(160), iso(190)])
  })

  test('records only the kinds of blocking remarks and preserves repeated kinds', () => {
    const summary = summarizeRun([
      ...baseRun(),
      verdict(160, {
        [A.verdicts]: ['changes_requested', 'approve'],
        [A.findingBlocking]: [true, false, true],
        [A.findingCategories]: ['correctness', 'security', 'correctness']
      })
    ])
    expect(summary?.reviews).toEqual([
      {
        at: iso(160),
        allApproved: false,
        blocking: 2,
        blockingKinds: ['correctness', 'correctness']
      }
    ])
  })

  test('separate seats make one review at the second verdict time', () => {
    const code = verdict(150, { [A.seats]: ['code-reviewer'], [A.verdicts]: ['approve'] })
    const security = verdict(160, { [A.seats]: ['security'], [A.verdicts]: ['approve'] })
    expect(summarizeRun([...baseRun(), security, code, code])?.reviews).toEqual([
      {
        at: iso(160),
        allApproved: true,
        blocking: 0,
        blockingKinds: []
      }
    ])
  })

  test('pairs distinct recorded seat names without requiring a particular process role', () => {
    const first = verdict(150, { [A.seats]: ['quality'], [A.verdicts]: ['approve'] })
    const repeated = verdict(155, { [A.seats]: ['quality'], [A.verdicts]: ['approve'] })
    const second = verdict(160, { [A.seats]: ['correctness'], [A.verdicts]: ['approve'] })
    const summary = summarizeRun([...baseRun(), first, repeated, second])
    expect(summary?.reviews).toEqual([{ at: iso(160), allApproved: true, blocking: 0, blockingKinds: [] }])
    expect(summary?.securityVerdicts).toEqual([])
  })

  test('a lone security verdict is kept for security even when the review is incomplete', () => {
    const summary = summarizeRun([
      ...baseRun(),
      verdict(150, {
        [A.seats]: ['security'],
        [A.verdicts]: ['changes_requested'],
        [A.blockingCount]: 1
      })
    ])
    expect(summary?.reviews).toEqual([])
    expect(summary?.securityVerdicts).toEqual([{ at: iso(150), approved: false, blocking: 1 }])
  })

  test('a seat that returned no verdict neither completes a review nor clears a security blocker', () => {
    const summary = summarizeRun([
      ...baseRun(),
      verdict(150, {
        [A.verdicts]: ['approve', 'changes_requested'],
        [A.findingBlocking]: [true],
        [A.findingSeats]: ['security']
      }),
      verdict(160, { [A.roundNumber]: 2, [A.verdicts]: ['approve', 'not_reviewed'] })
    ])
    expect(summary?.reviews?.map(({ at }) => at)).toEqual([iso(150)])
    expect(summary?.securityVerdicts).toEqual([{ at: iso(150), approved: false, blocking: 1 }])
  })

  test('reads the pause start and the approval, publication end and merge', () => {
    const summary = summarizeRun([
      ...baseRun(),
      event(E.pauseStarted, 175, {}, 'started'),
      event(E.stopRuleMet, 220, { [A.rule]: 'approved' }),
      span(S.phase, 230, 240, { [A.phaseStep]: 'ready-push' }, RUN),
      span(S.phase, 240, 250, { [A.phaseStep]: 'publish-ready-for-merge' }, RUN),
      event(E.changeMerged, 420)
    ])
    expect(summary?.pauseEntries).toMatchObject({ known: true, value: [{ startedAt: iso(175) }] })
    expect(summary?.approvedAt).toEqual(iso(220))
    expect(summary?.publishedAt).toEqual(iso(250))
    expect(summary?.mergedAt).toEqual(iso(420))
  })

  test('unrecorded times stay unknown and a forge sync approval supplies no time', () => {
    const summary = summarizeRun([
      ...baseRun(),
      verdict(0),
      writer(event(E.stopRuleMet, 220, { [A.rule]: 'approved' }), 'forge-sync'),
      span(S.phase, 0, 0, { [A.phaseStep]: 'publish-ready-for-merge' }, RUN),
      event(E.changeMerged, 0)
    ])
    expect(summary?.reviews?.[0]?.at.known).toBe(false)
    expect(summary?.approvedAt?.known).toBe(false)
    expect(summary?.publishedAt?.known).toBe(false)
    expect(summary?.mergedAt?.known).toBe(false)
  })

  test('the real Log reader preserves two complete reviews of the same round', async () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'statistics-reviews-'))
    const runId = 'reviewed-twice'
    try {
      const log = connect({ runId, repository: 'acme/widgets', repoRoot: join(runtimeDir, 'checkout'), runtimeDir })
      log.run.started({ process: 'vinaya' })
      for (const blocking of [1, 0]) {
        log.round.started({ number: 1 })
        log.review.verdicts({
          seats: [
            { seat: 'code-reviewer', verdict: blocking ? 'changes_requested' : 'approve' },
            { seat: 'security', verdict: 'approve' }
          ],
          blockingCount: blocking,
          findings: blocking
            ? [
                {
                  id: 'F1',
                  seat: 'code-reviewer',
                  severity: 'major',
                  place: 'one.ts',
                  category: 'correctness',
                  blocking: true
                }
              ]
            : []
        })
        log.round.ended({ outcome: blocking ? 'changes_requested' : 'approved' })
      }
      log.run.ended({ outcome: 'ready' })
      await log.shutdown()
      const logs = join(runtimeDir, 'logs')
      const folder = join(logs, readdirSync(logs)[0] as string)
      const records = await readRunRecords({ folder }, runId)
      const summary = summarizeRun(records)
      expect(summary?.roundSummaries).toHaveLength(1)
      expect(summary?.reviews?.map(({ blocking, allApproved }) => [blocking, allApproved])).toEqual([
        [1, false],
        [0, true]
      ])
      expect(summary?.reviews?.every(({ at }) => at.known)).toBe(true)
    } finally {
      rmSync(runtimeDir, { recursive: true, force: true })
    }
  })
})

describe('summarizeRun: each pause of a run', () => {
  const start = (time: number, attrs: Attrs = {}, spanId = 'pause-1') =>
    event(E.pauseStarted, time, { [A.roundNumber]: 2, [A.pauseWhy]: 'escalation', ...attrs }, 'started', spanId)
  const ended = (from: number, to: number, attrs: Attrs = {}, spanId = 'pause-1') =>
    span(S.pause, from, to, attrs, RUN, spanId)
  const entriesOf = (records: OtelRecord[]) => {
    const entries = summarizeRun([...baseRun(), ...records])?.pauseEntries
    if (!entries?.known) throw new Error('expected pause entries')
    return entries.value
  }
  const noEnd = { known: false, reason: 'no end of the pause recorded' } as const
  const endedAt = (seconds: number, by: string) => ({
    known: true as const,
    value: { at: new Date(seconds * 1000).toISOString(), by }
  })

  test('old records with three starts under one id give three pauses, one with the surviving end and ruling', () => {
    const records = [
      start(150),
      start(200),
      start(300),
      ended(200, 230, { [A.pauseBy]: 'person', [A.rulingKind]: 'continue' })
    ]
    const summary = summarizeRun([...baseRun(), ...records])
    expect(summary?.pauses).toBe(3)
    expect(summary?.waitedMs).toEqual({ known: true, value: 30_000 })
    expect(entriesOf(records).map((e) => [e.end, e.ruling, e.raisedAgain])).toEqual([
      [noEnd, noEnd, false],
      [endedAt(230, 'person'), { known: true, value: 'continue' }, false],
      [noEnd, noEnd, false]
    ])
  })

  test('starts under one id with no end at all leave the time waited unknown', () => {
    const summary = summarizeRun([...baseRun(), start(150), start(200)])
    expect(summary?.pauses).toBe(2)
    expect(summary?.waitedMs).toEqual({ known: false, reason: '2 pause(s) not ended' })
  })

  test('a start read from two sources is one', () => {
    const one = { ...start(150), eventId: 'writer:1' }
    const records = [one, { ...one, source: 'server' }, ended(150, 160)]
    expect(summarizeRun([...baseRun(), ...records])?.pauses).toBe(1)
  })

  test('a missing cause reads unrecorded and a recorded unknown reads unknown', () => {
    const records = [start(150, {}, 'a'), start(200, { [A.pauseCause]: 'unknown' }, 'b')]
    expect(entriesOf(records).map((e) => e.cause)).toEqual(['unrecorded', 'unknown'])
  })

  test('a pause raised again after the run ended it is marked, one after a person is not', () => {
    const records = [
      start(150, {}, 'a'),
      ended(150, 160, { [A.pauseBy]: 'run' }, 'a'),
      start(170, {}, 'b'),
      ended(170, 180, { [A.pauseBy]: 'person' }, 'b'),
      start(190, {}, 'c'),
      ended(190, 195, { [A.pauseBy]: 'run' }, 'c'),
      // Another cause, and another round, are not the same pause come back.
      start(200, { [A.pauseCause]: 'other' }, 'd'),
      ended(200, 205, { [A.pauseBy]: 'run' }, 'd'),
      start(210, { [A.roundNumber]: 3 }, 'e'),
      start(220, {}, 'f')
    ]
    expect(entriesOf(records).map((e) => e.raisedAgain)).toEqual([false, true, false, false, false, true])
    expect(entriesOf(records)[1]?.ruling).toEqual({ known: true, value: 'unknown' })
    expect(entriesOf(records)[0]?.ruling).toEqual({ known: true, value: null })
  })
})

describe('summarizeRun: seats', () => {
  const agent = (seat: string, start: number, end: number, attrs: Attrs = {}) =>
    span(`${S.agent} ${seat}`, start, end, { [A.agentName]: seat, ...attrs }, RUN)

  test('a short name asked for reads as the exact model another turn reported for it', () => {
    const turn = (seat: string, from: number, attrs: Attrs) => agent(seat, from, from + 10, attrs)
    const records = [
      ...baseRun(),
      turn('seat-a', 110, { [A.requestModel]: 'short', [A.responseModel]: 'exact-short-1' }),
      turn('seat-b', 130, { [A.requestModel]: 'short' }),
      turn('seat-b', 150, { [A.requestModel]: 'other' })
    ]
    const summary = summarizeRun(records)
    expect(summary?.seats.find((s) => s.seat === 'seat-b')?.models).toEqual(['exact-short-1', 'other'])
  })

  test('a run a test file wrote names the file, and any other run names none', () => {
    const wrote = (name: string) =>
      summarizeRun(baseRun().map((r) => ({ ...r, resource: { ...r.resource, [A.serviceName]: name } })))?.testFile
    expect(wrote('run-engine.test.ts')).toBe('run-engine.test.ts')
    expect(wrote('vinaya')).toBeUndefined()
    expect(wrote('latest.ts')).toBeUndefined()
  })

  test('an input recorded without its cache read has it added back, and one that includes it is kept', () => {
    const turn = (from: number, input: number, cache: number) =>
      agent('seat-a', from, from + 10, {
        [A.usageInputTokens]: input,
        [A.usageOutputTokens]: 1,
        [A.usageCacheReadInputTokens]: cache
      })
    const records = [...baseRun(), turn(110, 5, 100), turn(130, 120, 100), turn(150, 7, 0)]
    const seat = summarizeRun(records)?.seats.find((s) => s.seat === 'seat-a')
    expect(seat?.inputTokens).toEqual({ known: true, value: 105 + 120 + 7 })
    expect(seat?.cacheReadTokens).toEqual({ known: true, value: 200 })
  })

  test('a seat sums its agent time, tokens and cost, and lists its models and intervals', () => {
    const records = [
      ...baseRun(),
      agent('seat-a', 110, 130, {
        [A.requestModel]: 'model-y',
        [A.usageInputTokens]: 10,
        [A.usageOutputTokens]: 5,
        [A.usageCacheReadInputTokens]: 2,
        [A.usageCost]: 0.5,
        [A.usageCostKind]: 'exact'
      }),
      agent('seat-a', 120, 150, {
        [A.requestModel]: 'model-x',
        [A.usageInputTokens]: 1,
        [A.usageOutputTokens]: 1,
        [A.usageCacheReadInputTokens]: 0,
        [A.usageCost]: 0.25,
        [A.usageCostKind]: 'estimated'
      }),
      agent('seat-b', 200, 210)
    ]
    const summary = summarizeRun(records)
    const a = summary?.seats.find((s) => s.seat === 'seat-a')
    expect(a?.models).toEqual(['model-x', 'model-y'])
    expect(a?.agentTimeMs).toEqual({ known: true, value: 50_000 })
    expect(a?.intervals).toEqual([
      { startMs: 110_000, endMs: 130_000 },
      { startMs: 120_000, endMs: 150_000 }
    ])
    expect(a?.inputTokens).toEqual({ known: true, value: 11 })
    expect(a?.outputTokens).toEqual({ known: true, value: 6 })
    expect(a?.cacheReadTokens).toEqual({ known: true, value: 2 })
    expect(a?.cost).toEqual({ known: true, value: 0.75 })
    expect(a?.costKinds).toEqual(['estimated', 'exact'])
    expect(a?.unknownUsageSpans).toBe(0)
    // Summed per seat the time is 50s + 10s; on the clock, 110..150 and 200..210 is 50s.
    expect(summary?.agentClockMs).toEqual({ known: true, value: 50_000 })
  })

  test('a seat counts the response model, never the coding agent the run start named, and keeps aliases apart', () => {
    const named = (seatModel: string) =>
      baseRun().map((r) =>
        r.attributes?.[A.runSeatModels] === undefined
          ? r
          : { ...r, attributes: { ...r.attributes, [A.runSeatModels]: [`seat-a=${seatModel}`] } }
      )
    const seatA = (records: ReturnType<typeof baseRun>) =>
      summarizeRun(records)?.seats.find((s) => s.seat === 'seat-a')?.models
    // Response model wins over the request model and the run start's vendor name.
    expect(
      seatA([
        ...named('claude'),
        agent('seat-a', 110, 120, {
          [A.codingAgent]: 'claude',
          [A.requestModel]: 'sonnet',
          [A.responseModel]: 'claude-sonnet-5-5'
        })
      ])
    ).toEqual(['claude-sonnet-5-5'])
    // No model on the span: the run's coding agent is not a model.
    expect(seatA([...named('claude'), agent('seat-a', 110, 120, { [A.codingAgent]: 'claude' })])).toEqual([])
    // No agent span: the run-start value stays as recorded.
    expect(seatA(named('claude'))).toEqual(['claude'])
    // Aliases stay two values.
    expect(
      seatA([
        ...named('claude'),
        agent('seat-a', 110, 120, { [A.codingAgent]: 'claude', [A.responseModel]: 'claude-sonnet-5-5' }),
        agent('seat-a', 120, 130, { [A.codingAgent]: 'claude', [A.responseModel]: 'sonnet' })
      ])
    ).toEqual(['claude-sonnet-5-5', 'sonnet'])
    // A turn that reported no model counts under the one it was asked for, beside what the other turns reported.
    expect(
      seatA([
        ...named('claude'),
        agent('seat-a', 110, 120, { [A.requestModel]: 'model-x' }),
        agent('seat-a', 120, 130, { [A.requestModel]: 'sonnet', [A.responseModel]: 'claude-sonnet-5-5' })
      ])
    ).toEqual(['claude-sonnet-5-5', 'model-x'])
    // Asked for one name and reported as two exact models, the turn that reported none keeps the name.
    expect(
      seatA([
        ...named('claude'),
        agent('seat-a', 110, 120, { [A.requestModel]: 'sonnet', [A.responseModel]: 'claude-sonnet-5-5' }),
        agent('seat-a', 120, 130, { [A.requestModel]: 'sonnet', [A.responseModel]: 'claude-sonnet-5-6' }),
        agent('seat-a', 130, 140, { [A.requestModel]: 'sonnet' })
      ])
    ).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5-6', 'sonnet'])
    // One turn that used two models reports both in one value.
    expect(seatA([...named('claude'), agent('seat-a', 110, 120, { [A.responseModel]: 'model-x,model-y' })])).toEqual([
      'model-x',
      'model-y'
    ])
  })

  test('a seat with no usage reads unknown, with a count and each distinct reason', () => {
    const records = [
      ...baseRun(),
      agent('seat-b', 110, 120, { [A.usageUnknownReason]: 'not_reported' }),
      agent('seat-b', 120, 130, { [A.usageUnknownReason]: 'not_reported' }),
      agent('seat-b', 130, 140, {
        [A.usageInputTokens]: 3,
        [A.usageOutputTokens]: 1,
        [A.usageCostUnknownReason]: 'no_price'
      })
    ]
    const b = summarizeRun(records)?.seats.find((s) => s.seat === 'seat-b')
    expect(b?.unknownUsageSpans).toBe(2)
    expect(b?.unknownCostSpans).toBe(3)
    expect(b?.unknownReasons).toEqual(['no_price', 'not_reported'])
    expect(b?.inputTokens).toEqual({ known: true, value: 3 })
    expect(b?.cacheReadTokens.known).toBe(false)
    expect(b?.cost.known).toBe(false)
  })

  test('an agent span with error type usage_limit and no usage counts as cut off, not as missing usage', () => {
    const reason = 'codex emitted no parseable `turn.completed` event carrying a usage pair'
    const records = [
      ...baseRun(),
      agent('seat-a', 110, 120, { [A.usageInputTokens]: 4, [A.usageOutputTokens]: 2, [A.usageCost]: 0.1 }),
      agent('seat-a', 120, 130, { [A.errorType]: 'usage_limit', [A.usageUnknownReason]: reason }),
      // A Claude turn cut off the same way counts too: the error decides, never the coding agent.
      agent('seat-a', 130, 140, { [A.errorType]: 'usage_limit', [A.codingAgent]: 'claude' }),
      // Any other missing usage, even a crash, still counts as unknown usage.
      agent('seat-b', 110, 120, { [A.errorType]: 'crash' }),
      // A cut-off turn that did report usage is counted like any other.
      agent('seat-b', 120, 130, { [A.errorType]: 'usage_limit', [A.usageInputTokens]: 3, [A.usageOutputTokens]: 1 })
    ]
    const summary = summarizeRun(records)
    const a = summary?.seats.find((s) => s.seat === 'seat-a')
    expect(a?.usageLimitedSpans).toBe(2)
    expect(a?.unknownUsageSpans).toBe(0)
    expect(a?.inputTokens).toEqual({ known: true, value: 4 })
    expect(a?.outputTokens).toEqual({ known: true, value: 2 })
    // The cost rule is unchanged: a cut-off turn with no cost leaves the cost incomplete.
    expect(a?.unknownCostSpans).toBe(2)
    const b = summary?.seats.find((s) => s.seat === 'seat-b')
    expect(b?.usageLimitedSpans).toBe(0)
    expect(b?.unknownUsageSpans).toBe(1)
    expect(b?.inputTokens).toEqual({ known: true, value: 3 })
  })

  test('a seat whose only turns were cut off reads its tokens unknown, saying they were never reported', () => {
    const records = [...baseRun(), agent('seat-a', 110, 120, { [A.errorType]: 'usage_limit' })]
    const a = summarizeRun(records)?.seats.find((s) => s.seat === 'seat-a')
    expect(a?.usageLimitedSpans).toBe(1)
    expect(a?.unknownUsageSpans).toBe(0)
    expect(a?.inputTokens).toEqual({
      known: false,
      reason: 'no input tokens recorded; 1 agent span(s) cut off by a usage limit never reported theirs'
    })
  })

  test('a seat the run named with no agent span reads unknown, and a usage event fills a span another writer started', () => {
    const late = agent('seat-b', 110, 120)
    const usage = event(
      E.usageRecorded,
      125,
      { [A.usageInputTokens]: 7, [A.usageOutputTokens]: 2, [A.usageCost]: 1 },
      'event',
      late.spanId
    )
    const summary = summarizeRun([...baseRun(), late, usage])
    const a = summary?.seats.find((s) => s.seat === 'seat-a')
    expect(a?.agentTimeMs).toEqual({ known: false, reason: 'no agent span for the seat' })
    expect(a?.models).toEqual(['model-x'])
    expect(summary?.seats.find((s) => s.seat === 'seat-b')?.inputTokens).toEqual({ known: true, value: 7 })
  })

  test('an agent span that has not ended is counted apart from the time', () => {
    const open = event(E.agentStarted, 110, { [A.agentName]: 'seat-a' }, 'started')
    const a = summarizeRun([...baseRun(), open])?.seats.find((s) => s.seat === 'seat-a')
    expect(a?.unfinishedSpans).toBe(1)
    expect(a?.agentTimeMs.known).toBe(false)
  })
})

describe('summarizeRun: rounds', () => {
  const round = (n: number, start: number, end: number, attrs: Attrs = {}, spanId = id()) =>
    span(`${S.round} ${n}`, start, end, { [A.roundNumber]: n, ...attrs }, RUN, spanId)

  test('a round states its size, time, verdicts, findings, confidence and comparison', () => {
    const r1 = round(1, 110, 170, {
      [A.roundOutcome]: 'changes_requested',
      [A.roundFilesChanged]: 3,
      [A.roundLinesAdded]: 40,
      [A.roundLinesRemoved]: 8
    })
    const verdicts = event(
      E.reviewVerdicts,
      160,
      {
        [A.seats]: ['seat-a', 'seat-b'],
        [A.verdicts]: ['approve', 'changes'],
        [A.blockingCount]: 2,
        [A.findingIds]: ['f1', 'f2', 'f3'],
        [A.findingSeverities]: ['major', 'minor', 'major'],
        [A.findingSeats]: ['seat-b', 'seat-b', ''],
        [A.findingPlaces]: ['x.ts:1', 'y.ts:2', 'z.ts:3'],
        [A.findingBlocking]: [true, false, true]
      },
      'event',
      r1.spanId
    )
    const compared = event(
      E.findingsCompared,
      161,
      {
        [A.findingsOpen]: ['f1'],
        [A.findingsResolved]: ['f0'],
        [A.findingsNew]: ['f2', 'f3'],
        [A.findingsRecurring]: []
      },
      'event',
      r1.spanId
    )
    const first = event(
      E.confidenceStated,
      165,
      { [A.confidence]: 60, [A.confidenceAfterExtraTurn]: false },
      'event',
      r1.spanId
    )
    const second = event(
      E.confidenceStated,
      168,
      { [A.confidence]: 80, [A.confidenceAfterExtraTurn]: true },
      'event',
      r1.spanId
    )
    const summary = summarizeRun([...baseRun(), r1, verdicts, compared, first, second])
    const one = summary?.roundSummaries[0]
    expect(one?.number).toBe(1)
    expect(one?.outcome).toEqual({ known: true, value: 'changes_requested' })
    expect(one?.filesChanged).toEqual({ known: true, value: 3 })
    expect(one?.linesAdded).toEqual({ known: true, value: 40 })
    expect(one?.linesRemoved).toEqual({ known: true, value: 8 })
    expect(one?.timeMs).toEqual({ known: true, value: 60_000 })
    expect(one?.verdicts).toEqual({ known: true, value: { 'seat-a': 'approve', 'seat-b': 'changes' } })
    expect(one?.findings).toEqual({
      known: true,
      value: {
        total: 3,
        bySeverity: { major: 2, minor: 1 },
        blocking: 2,
        notBlocking: 1,
        bySeat: { 'seat-b': { total: 2, blocking: 1 }, unrecorded: { total: 1, blocking: 1 } }
      }
    })
    expect(one?.confidence).toEqual({ known: true, value: 80 })
    expect(one?.extraTurnSpent).toEqual({ known: true, value: true })
    expect(one?.comparison).toEqual({
      known: true,
      value: { open: ['f1'], resolved: ['f0'], new: ['f2', 'f3'], recurring: [] }
    })
  })

  test('seats that report in separate events each keep their own latest verdict and findings', () => {
    const r1 = round(1, 110, 170)
    const verdict = (time: number, seat: string, given: string, severities: string[]) =>
      event(
        E.reviewVerdicts,
        time,
        {
          [A.seats]: [seat],
          [A.verdicts]: [given],
          [A.findingSeverities]: severities,
          [A.findingSeats]: severities.map(() => seat),
          [A.findingBlocking]: severities.map((severity) => severity === 'Important')
        },
        'event',
        r1.spanId
      )
    const reviewer = verdict(120, 'code-reviewer', 'changes_requested', ['Important', 'Minor'])
    const verifier = verdict(150, 'verifier', 'changes_requested', [])
    // The verifier reports again: its later verdict replaces its earlier one, the reviewer's stays.
    const verifierAgain = verdict(160, 'verifier', 'approve', [])
    const one = summarizeRun([...baseRun(), r1, reviewer, verifier, verifierAgain])?.roundSummaries[0]
    expect(one?.verdicts).toEqual({ known: true, value: { 'code-reviewer': 'changes_requested', verifier: 'approve' } })
    expect(one?.findings).toEqual({
      known: true,
      value: {
        total: 2,
        bySeverity: { Important: 1, Minor: 1 },
        blocking: 1,
        notBlocking: 1,
        bySeat: { 'code-reviewer': { total: 2, blocking: 1 } }
      }
    })
  })

  test('a seat that reports again drops its earlier findings, though another seat in that event stays', () => {
    const r1 = round(1, 110, 170)
    const both = event(
      E.reviewVerdicts,
      120,
      {
        [A.seats]: ['code-reviewer', 'security'],
        [A.verdicts]: ['changes_requested', 'approve'],
        [A.findingSeverities]: ['Important', 'Important', 'Minor'],
        [A.findingSeats]: ['code-reviewer', 'code-reviewer', 'security'],
        [A.findingBlocking]: [true, true, false]
      },
      'event',
      r1.spanId
    )
    const again = event(
      E.reviewVerdicts,
      150,
      {
        [A.seats]: ['code-reviewer'],
        [A.verdicts]: ['approve'],
        [A.findingSeverities]: [],
        [A.findingSeats]: [],
        [A.findingBlocking]: []
      },
      'event',
      r1.spanId
    )
    const one = summarizeRun([...baseRun(), r1, both, again])?.roundSummaries[0]
    expect(one?.verdicts).toEqual({ known: true, value: { 'code-reviewer': 'approve', security: 'approve' } })
    expect(one?.findings).toEqual({
      known: true,
      value: {
        total: 1,
        bySeverity: { Minor: 1 },
        blocking: 0,
        notBlocking: 1,
        bySeat: { security: { total: 1, blocking: 0 } }
      }
    })
  })

  test('a round lists one finding category per counted finding, unknown where missing or unrecorded', () => {
    const r1 = round(1, 110, 170)
    const both = event(
      E.reviewVerdicts,
      120,
      {
        [A.seats]: ['code-reviewer', 'security'],
        [A.verdicts]: ['changes_requested', 'approve'],
        [A.findingSeverities]: ['Important', 'Important', 'Minor'],
        [A.findingSeats]: ['code-reviewer', 'code-reviewer', 'security'],
        [A.findingCategories]: ['correctness', '', 'security']
      },
      'event',
      r1.spanId
    )
    const again = event(
      E.reviewVerdicts,
      150,
      {
        [A.seats]: ['code-reviewer'],
        [A.verdicts]: ['approve'],
        [A.findingSeverities]: [],
        [A.findingSeats]: []
      },
      'event',
      r1.spanId
    )
    // The code-reviewer's findings are replaced by its later verdict; only the security finding is counted.
    const replaced = summarizeRun([...baseRun(), r1, both, again])?.roundSummaries[0]
    expect(replaced?.findingCategories).toEqual({ known: true, value: ['security'] })
    const kept = summarizeRun([...baseRun(), r1, both])?.roundSummaries[0]
    expect(kept?.findingCategories).toEqual({ known: true, value: ['correctness', 'unknown', 'security'] })
    const none = event(
      E.reviewVerdicts,
      120,
      { [A.seats]: ['security'], [A.verdicts]: ['approve'] },
      'event',
      r1.spanId
    )
    expect(summarizeRun([...baseRun(), r1, none])?.roundSummaries[0]?.findingCategories?.known).toBe(false)
  })

  test('a round with nothing recorded reads unknown figure by figure', () => {
    const only = event(E.roundStarted, 110, { [A.roundNumber]: 2 }, 'started')
    const two = summarizeRun([...baseRun(), only])?.roundSummaries[0]
    expect(two?.number).toBe(2)
    for (const figure of [
      two?.outcome,
      two?.filesChanged,
      two?.timeMs,
      two?.verdicts,
      two?.findings,
      two?.confidence,
      two?.extraTurnSpent,
      two?.comparison
    ]) {
      expect(figure?.known).toBe(false)
    }
  })

  test('summary keeps no finding text, place or reason', () => {
    const r = round(1, 110, 120)
    const verdicts = event(
      E.reviewVerdicts,
      115,
      {
        [A.seats]: ['seat-a'],
        [A.verdicts]: ['ok'],
        [A.findingSeverities]: ['minor'],
        [A.findingPlaces]: ['secret/place.ts:9'],
        [A.findingBlocking]: [false]
      },
      'event',
      r.spanId
    )
    const said = event(
      E.confidenceStated,
      116,
      { [A.confidence]: 5, [A.confidenceReason]: 'private words' },
      'event',
      r.spanId
    )
    expect(JSON.stringify(summarizeRun([...baseRun(), r, verdicts, said]))).not.toMatch(/secret|private words/)
  })
})

describe('summarizeRun: checks, phases and the change', () => {
  test('check spans total their counts, times and failed names; not-passed events name each result', () => {
    const ran = span(
      `${S.checks} local`,
      110,
      120,
      {
        [A.checkWhere]: 'local',
        [A.checksRan]: 10,
        [A.checksPassed]: 8,
        [A.checksFailed]: 1,
        [A.checksSkipped]: 1,
        [A.failedNames]: ['lint']
      },
      RUN
    )
    const ci = span(`${S.checks} ci`, 130, 190, { [A.checkWhere]: 'ci', [A.result]: 'red' }, RUN)
    const second = span(
      `${S.checks} push`,
      200,
      205,
      {
        [A.checkWhere]: 'push',
        [A.checksRan]: 5,
        [A.checksPassed]: 5,
        [A.checksFailed]: 0,
        [A.checksSkipped]: 0,
        [A.failedNames]: []
      },
      RUN
    )
    const notPassed = event(E.checkNotPassed, 121, {
      [A.checkName]: 'lint',
      [A.checkVersion]: '2',
      [A.result]: 'failed',
      [A.round]: 1
    })
    const phase = span(`${S.phase} review`, 140, 160, { [A.phaseName]: 'review' }, RUN)
    const summary = summarizeRun([...baseRun(), ran, ci, second, notPassed, phase])
    expect(summary?.checks).toEqual({
      known: true,
      value: {
        ran: { known: true, value: 15 },
        passed: { known: true, value: 13 },
        skipped: { known: true, value: 1 },
        failed: { known: true, value: 1 }
      }
    })
    expect(summary?.failedNames).toEqual({ known: true, value: ['lint'] })
    expect(summary?.notPassed).toEqual([{ name: 'lint', version: '2', result: 'failed', round: 1, where: null }])
    expect(summary?.checkTimeMs).toEqual({
      known: true,
      value: {
        local: { summedMs: 10_000, intervals: 1, unfinished: 0 },
        ci: { summedMs: 60_000, intervals: 1, unfinished: 0 },
        push: { summedMs: 5_000, intervals: 1, unfinished: 0 }
      }
    })
    expect(summary?.phaseTimeMs).toEqual({
      known: true,
      value: { review: { summedMs: 20_000, intervals: 1, unfinished: 0 } }
    })
  })

  test('a check total no counted span carries reads unknown, not zero', () => {
    const only = span(`${S.checks} local`, 110, 120, { [A.checkWhere]: 'local', [A.checksRan]: 4 }, RUN)
    const checks = summarizeRun([...baseRun(), only])?.checks
    expect(checks?.known && checks.value.ran).toEqual({ known: true, value: 4 })
    expect(checks?.known && checks.value.passed.known).toBe(false)
    expect(checks?.known && checks.value.failed.known).toBe(false)
  })

  test('a record-derived key such as __proto__ never reaches Object.prototype', () => {
    const r = span(`${S.round} 1`, 110, 120, { [A.roundNumber]: 1 }, RUN)
    const verdicts = event(
      E.reviewVerdicts,
      115,
      {
        [A.seats]: ['__proto__'],
        [A.verdicts]: ['ok'],
        [A.findingSeverities]: ['__proto__'],
        [A.findingSeats]: ['__proto__'],
        [A.findingBlocking]: [true]
      },
      'event',
      r.spanId
    )
    const phase = span(`${S.phase} x`, 130, 140, { [A.phaseName]: '__proto__' }, RUN)
    summarizeRun([...baseRun(), r, verdicts, phase])
    expect(({} as Record<string, unknown>).total).toBeUndefined()
    expect(({} as Record<string, unknown>).summedMs).toBeUndefined()
  })

  test('the pull request number and state follow the opened, merged and closed events', () => {
    const opened = event(E.changeOpened, 300, { [A.change]: '#412' })
    expect(summarizeRun([...baseRun(), opened])?.pullRequestState).toEqual({ known: true, value: 'open' })
    const merged = event(E.changeMerged, 500, { [A.runId]: 'run-1' })
    const summary = summarizeRun([...baseRun(), opened, merged])
    expect(summary?.pullRequestNumber).toEqual({ known: true, value: 412 })
    expect(summary?.pullRequestState).toEqual({ known: true, value: 'merged' })
    const closed = event(E.changeClosed, 600)
    expect(summarizeRun([...baseRun(), opened, merged, closed])?.pullRequestState).toEqual({
      known: true,
      value: 'closed'
    })
  })

  test('reverts and incidents are counted from their events', () => {
    const records = [
      ...baseRun(),
      event(E.changeReverted, 700),
      event(E.changeIncident, 710),
      event(E.changeIncident, 720)
    ]
    const summary = summarizeRun(records)
    expect(summary?.reverts).toBe(1)
    expect(summary?.incidents).toBe(2)
  })
})

describe('summarizeRun: a stretch without records', () => {
  const MINUTE = 60
  /** A run that starts at minute 1 and writes a record at each minute given, by one process. */
  const written = (minutes: number[], extra: OtelRecord[] = []): OtelRecord[] => [
    writer(event(E.runStarted, MINUTE, { [A.runId]: 'run-1' }, 'started', RUN), 'runner'),
    ...minutes.map((minute) => writer(event(E.alive, minute * MINUTE), 'runner')),
    ...extra
  ]
  const stretches = (records: OtelRecord[]) => summarizeRun(records)?.stretches
  const between = (from: number, to: number) => ({ startMs: from * 60_000, endMs: to * 60_000 })

  test('eleven minutes between two records give one stretch with its start and end', () => {
    expect(stretches(written([2, 13, 14]))).toEqual(known([between(2, 13)]))
  })

  test('nine minutes give none', () => {
    expect(stretches(written([2, 11]))).toEqual(known([]))
  })

  test('signs of life every two minutes give none', () => {
    expect(stretches(written([3, 5, 7, 9, 11, 13, 15, 17, 19, 21]))).toEqual(known([]))
  })

  test('records in a wrong order give the same result', () => {
    const records = written([2, 13, 14, 30])
    expect(stretches([...records].reverse())).toEqual(stretches(records))
    expect(stretches(records)).toEqual(known([between(2, 13), between(14, 30)]))
  })

  test('the time after the last record is no stretch', () => {
    const open = written([2])
    const ended = written([2], [writer(span(S.run, MINUTE, 3 * MINUTE, {}, null, RUN), 'runner')])
    expect(stretches(open)).toEqual(known([]))
    expect(stretches(ended)).toEqual(known([]))
  })

  test('a span shows the run writing at its start and at its end', () => {
    const turn = writer(span(`${S.agent} developer`, 11 * MINUTE, 19 * MINUTE), 'runner')
    expect(stretches(written([2, 27], [turn]))).toEqual(known([]))
  })

  test('a chat session without a sign of life reads unknown, however long it was quiet', () => {
    const session = [
      event(E.runStarted, MINUTE, {}, 'started', RUN),
      event(E.stepStarted, 2 * MINUTE),
      event(E.stepStarted, 600 * MINUTE)
    ]
    expect(stretches(session)).toEqual({ known: false, reason: expect.any(String) })
  })

  test('a merge and a check written hours later give none', () => {
    const later = (writerId: string) => [
      writer(event(E.changeMerged, 300 * MINUTE), writerId),
      writer(span(S.checks, 301 * MINUTE, 302 * MINUTE), writerId),
      writer(event(E.stopRuleMet, 303 * MINUTE, { [A.rule]: 'approved' }), writerId)
    ]
    expect(stretches(written([2, 3], later('sync')))).toEqual(known([]))
    expect(stretches(written([2, 3], later('runner')))).toEqual(known([]))
  })

  test('a record after the run end gives none', () => {
    const end = writer(span(S.run, MINUTE, 4 * MINUTE, {}, null, RUN), 'runner')
    expect(stretches(written([2, 3], [end, writer(event(E.exited, 90 * MINUTE), 'runner')]))).toEqual(known([]))
  })
})

describe('summarizeRun: a round closed with changes and carried on', () => {
  const closed = (): OtelRecord[] => [
    ...baseRun(),
    event(E.roundStarted, 10, { [A.roundNumber]: 1 }, 'started', 'round-1'),
    span(S.round, 10, 20, { [A.roundNumber]: 1, [A.roundOutcome]: 'changes_requested' }, null, 'round-1')
  ]
  const approvals = (seconds: number): OtelRecord =>
    event(E.reviewVerdicts, seconds, { [A.roundNumber]: 1, [A.seats]: ['security'], [A.verdicts]: ['approve'] })
  const turnAfter = span(`${S.agent} security`, 30, 40, { [A.roundNumber]: 1 })
  const first = (records: OtelRecord[]) => summarizeRun(records)?.roundSummaries[0]

  test('takes the newest close, over the whole round', () => {
    const round = first([
      ...closed(),
      span(S.round, 25, 50, { [A.roundNumber]: 1, [A.roundOutcome]: 'green' }, null, 'round-1')
    ])
    expect(round?.outcome).toEqual({ known: true, value: 'green' })
    expect(round?.timeMs).toEqual({ known: true, value: 40_000 })
  })

  test('has no result while reopened', () => {
    expect(first([...closed(), turnAfter])?.outcome.known).toBe(false)
  })

  test('is green once the run records it ended ready with every verdict passing', () => {
    const round = first([...closed(), turnAfter, approvals(41), event(E.stopRuleMet, 45, { [A.rule]: 'approved' })])
    expect(round?.outcome).toEqual({ known: true, value: 'green' })
    expect(round?.timeMs).toEqual({ known: true, value: 30_000 })
  })
})

describe('summarizeRun: a record of the Advisor is no work of the run', () => {
  const MINUTE = 60
  /** A run with a sign of life and no end, writing at minutes 2, 3 and 30. */
  const open: OtelRecord[] = [
    writer(event(E.runStarted, MINUTE, { [A.runId]: 'run-1' }, 'started', RUN), 'runner'),
    ...[2, 3, 30].map((minute) => writer(event(E.alive, minute * MINUTE, { [A.roundNumber]: 1 }), 'runner'))
  ]
  const advice = (minute: number, writerId: string, attributes: Attrs = {}) =>
    writer(event(E.adviceDecided, minute * MINUTE, attributes), writerId)
  const without = summarizeRun(open)

  test.each([
    ['after the last record, by the run writer', 50, 'runner'],
    ['after the last record, by another writer', 50, 'command'],
    ['in the middle of a silence, by the run writer', 17, 'runner'],
    ['in the middle of a silence, by another writer', 17, 'command']
  ])('%s leaves the stretches as they are', (_what, minute, writerId) => {
    expect(without?.stretches).toEqual(known([{ startMs: 180_000, endMs: 1_800_000 }]))
    expect(summarizeRun([...open, advice(minute, writerId)])?.stretches).toEqual(without?.stretches)
    expect(stretchesOf([...open, advice(minute, writerId)])).toEqual(
      without?.stretches as ReturnType<typeof stretchesOf>
    )
  })

  test('one that names a higher round leaves the rounds as they are', () => {
    const higher = advice(20, 'command', { [A.roundNumber]: 9, [A.round]: 9 })
    expect(summarizeRun([...open, higher])).toEqual(without)
  })
})

describe('summarizeRun: the questions of the Advisor', () => {
  const record = (name: string, time: number, key: string, extra: Attrs = {}) =>
    event(name, time, { [A.adviceIssue]: 9, [A.roundNumber]: 1, [A.questionKey]: key, ...extra })
  const turn = (name: string, time: number, key: string, outcome: string, extra: Attrs = {}) =>
    record(name, time, key, { [A.adviceId]: `advice-${key}`, [A.adviceOutcome]: outcome, ...extra })
  const decided = (time: number, key: string, decision: string) =>
    record(E.adviceDecided, time, key, { [A.adviceId]: `advice-${key}`, [A.adviceDecision]: decision })
  const questionsOf = (records: OtelRecord[]) => summarizeRun([...baseRun(), ...records])?.advice ?? []

  const spent: Attrs = {
    [A.codingAgent]: 'claude',
    [A.requestModel]: 'opus',
    [A.adviceDurationMs]: 5000,
    [A.adviceInputTokens]: 1000,
    [A.adviceOutputTokens]: 100,
    [A.adviceCacheReadInputTokens]: 10
  }
  const full = [
    record(E.adviceAsked, 200, 'k1', { [A.adviceId]: 'advice-k1' }),
    turn(E.adviceAnswered, 210, 'k1', 'ruling', spent),
    turn(E.adviceChecked, 220, 'k1', 'holds', { ...spent, [A.codingAgent]: 'codex', [A.requestModel]: 'gpt' }),
    // Given out of time order: the newest counts, not the last read.
    decided(240, 'k1', 'dismissed'),
    decided(230, 'k1', 'posted')
  ]

  test('a question asked, answered, checked and decided twice holds the newest decision and both sessions', () => {
    const [question, ...more] = questionsOf(full)
    expect(more).toEqual([])
    expect(question).toMatchObject({
      round: 1,
      key: 'k1',
      asked: true,
      answer: known('ruling'),
      check: known('holds'),
      decision: known('dismissed')
    })
    expect(question?.advisor).toEqual({
      recorded: true,
      agent: known('claude'),
      model: known('opus'),
      durationMs: known(5000),
      inputTokens: known(1000),
      outputTokens: known(100),
      cacheReadTokens: known(10)
    })
    expect(question?.checker).toMatchObject({ agent: known('codex'), model: known('gpt') })
  })

  test('one not asked holds its reason, and says nothing once the question is asked', () => {
    const notAsked = record(E.adviceNotAsked, 190, 'k1', { [A.reason]: 'daily_limit' })
    const [question] = questionsOf([notAsked])
    expect(question).toMatchObject({ asked: false, notAskedReason: known('daily_limit') })
    expect(question?.answer.known).toBe(false)
    expect(question?.advisor.recorded).toBe(false)
    const joined = questionsOf([notAsked, ...full])
    expect(joined).toHaveLength(1)
    expect(joined[0]?.asked).toBe(true)
  })

  test('one without an answer reads its answer, check and decision unknown', () => {
    const [question] = questionsOf([record(E.adviceAsked, 200, 'k2', { [A.adviceId]: 'advice-k2' })])
    expect(question).toMatchObject({
      asked: true,
      answer: { known: false, reason: 'no answer recorded' },
      check: { known: false, reason: 'no check recorded' },
      decision: { known: false, reason: 'no decision recorded' }
    })
  })

  test('an agent, model, duration or token count a record does not hold stays unknown', () => {
    const [question] = questionsOf([turn(E.adviceAnswered, 210, 'k3', 'person')])
    const advisor = question?.advisor
    expect(advisor?.recorded).toBe(true)
    expect(
      [
        advisor?.agent,
        advisor?.model,
        advisor?.durationMs,
        advisor?.inputTokens,
        advisor?.outputTokens,
        advisor?.cacheReadTokens
      ].map((figure) => figure?.known)
    ).toEqual([false, false, false, false, false, false])
  })

  test('a record read twice counts once', () => {
    const notAsked = record(E.adviceNotAsked, 190, 'k4')
    expect(questionsOf([...full, ...full, notAsked, notAsked])).toEqual(questionsOf([...full, notAsked]))
    expect(questionsOf([notAsked, notAsked])).toHaveLength(1)
  })

  test('the seats, tokens, time and pauses are the same with and without the records', () => {
    const pause = span(S.pause, 150, 180, {}, RUN)
    const run = [
      ...baseRun(),
      event(E.pauseStarted, 150, {}, 'started', pause.spanId),
      pause,
      span(`${S.agent} seat-a`, 110, 140, { [A.agentName]: 'seat-a', [A.usageInputTokens]: 7 }, RUN)
    ]
    const without = summarizeRun(run)
    const { advice, ...rest } = summarizeRun([...run, ...full]) ?? {}
    expect(advice).toHaveLength(1)
    expect(without?.advice).toBeUndefined()
    expect(rest).toEqual({ ...without })
  })
})
