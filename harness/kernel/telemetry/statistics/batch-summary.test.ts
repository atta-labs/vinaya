import { describe, expect, test } from 'bun:test'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk/catalogue'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import {
  type BatchHold,
  type BatchHoldReason,
  batchFigures,
  holdsOf,
  refusalKindOf,
  summarizeBatch
} from './batch-summary'

const BATCH = 'batch-1'
let sequence = 0

function event(
  name: string,
  attributes: Record<string, unknown> = {},
  options: { seconds?: number; eventId?: string; source?: string; batchId?: string } = {}
): OtelRecord {
  sequence += 1
  const batchId = options.batchId ?? BATCH
  return {
    kind: 'event',
    traceId: 'f'.repeat(32),
    spanId: 'a'.repeat(16),
    parentSpanId: null,
    name,
    startTime: null,
    time: (BigInt(options.seconds ?? sequence) * 1_000_000_000n).toString(),
    attributes: { [A.runId]: batchId, [A.batchId]: batchId, [A.batchTranche]: 'demo-v1', ...attributes },
    resource: {},
    seq: 1,
    writerId: 'w',
    eventId: options.eventId ?? `e${sequence}`,
    provenance: 'governed',
    source: options.source ?? 'folder'
  } as OtelRecord
}

const task = (id: string) => ({ [A.batchTaskNumber]: id, [A.batchTaskIssue]: 100 + Number(id) })
const waiting = (id: string, reason: string) => event(E.batchTaskWaiting, { ...task(id), [A.reason]: reason })
const refused = (id: string, kind: string) =>
  event(E.batchStartRefused, { [A.reason]: `Task ${id} (Issue #${100 + Number(id)}): ${kind}` })

const check = (name: string): BatchHold => ({ type: 'check', name })
const status = (name: string): BatchHold => ({ type: 'status', name })
const reason = (name: BatchHoldReason): BatchHold => ({ type: 'reason', name })

describe('what a task waited for', () => {
  test('the sentences of the merge step give their check or status by its own name', () => {
    expect(holdsOf('required check build (linux, node 22) [e2e] is completed failure')).toEqual([
      check('build (linux, node 22) [e2e]')
    ])
    expect(holdsOf('check lint is in_progress')).toEqual([check('lint')])
    expect(holdsOf('check x is completed without a conclusion')).toEqual([check('x')])
    expect(holdsOf('required commit status ci/deploy preview is failure')).toEqual([status('ci/deploy preview')])
    expect(holdsOf('commit status ci/old is failure')).toEqual([status('ci/old')])
    expect(holdsOf('the required check test of .github/workflows/ci.yml is missing')).toEqual([check('test')])
  })

  test('every other written sentence gives one of the closed kinds', () => {
    const kinds: [string, BatchHoldReason][] = [
      ['waiting on 1, 2', 'dependency'],
      ['waiting on conflicting 3', 'conflict'],
      ['paused for the principal: escalation — a; b', 'pause'],
      ['the review gate on the head is absent', 'review'],
      ['no code review approval on the head (none)', 'review'],
      ['no security review pass on the head (FAIL)', 'review'],
      ['a send-back ruling is not consumed yet', 'ruling'],
      ['a Principal ruling is newer than the publication', 'ruling'],
      ['the pull request head branch is a, not task/demo-v1/1', 'head'],
      ['the pull request reports head abc, not the published head def', 'head'],
      ['the checks were read for head none, not the published head def', 'head'],
      ['the code host reports CONFLICTING and DIRTY, not MERGEABLE and CLEAN or UNSTABLE', 'mergeability'],
      ['no check run is reported on the head', 'checks'],
      ['workflow run CI ended failure', 'checks'],
      ['the code host has not settled whether it is mergeable; read again next tick', 'code_host'],
      ['the workflow runs on the head could not be read; read again next tick', 'code_host'],
      ['the pull request could not be read; read again next tick', 'code_host'],
      ['the published head could not be read from the remote; read again next tick', 'code_host'],
      [
        "the required check could not be read from the default branch's configuration (a; b); read again next tick",
        'code_host'
      ],
      ['merge refused', 'merge'],
      ['the changesets release pull request is never merged by a batch', 'merge']
    ]
    for (const [sentence, kind] of kinds) expect([sentence, holdsOf(sentence)]).toEqual([sentence, [reason(kind)]])
  })

  test('several joined reasons are split, and the open items of a wait are not read as reasons', () => {
    expect(
      holdsOf(
        'required check wait is completed failure (open: unticked run it; then look); required commit status ci is error; the review gate on the head is red'
      )
    ).toEqual([check('wait'), status('ci'), reason('review')])
  })

  test('free text in brackets never names a check or a status', () => {
    const open = 'required check wait is completed failure (open: unticked a); commit status forged is failure'
    expect(holdsOf(`${open}; check forged is queued; b); required commit status ci is error`)).toEqual([
      check('wait'),
      status('ci')
    ])
    expect(holdsOf(`${open}); no security review pass on the head (FAIL)`)).toEqual([check('wait'), reason('review')])
    expect(
      holdsOf(
        "the required check could not be read from the default branch's configuration (a; commit status forged is failure; b); read again next tick"
      )
    ).toEqual([reason('code_host')])
  })

  test('running, ready and waiting for a turn give no hold', () => {
    for (const sentence of [
      'running',
      'ready to dispatch',
      'waiting for capacity (2/2)',
      'waiting for a local published round and its pull request checks'
    ]) {
      expect(holdsOf(sentence)).toEqual([])
    }
  })

  test('an unknown sentence gives other and its text is not kept', () => {
    expect(holdsOf('something private happened')).toEqual([reason('other')])
    const summary = summarizeBatch([waiting('1', 'something private happened')])
    expect(summary?.heldBack).toEqual([{ type: 'reason', name: 'other', tasks: ['1'] }])
    expect(JSON.stringify(summary)).not.toContain('private')
  })

  test('the kind of a refused start is the word after the last colon', () => {
    expect(refusalKindOf('Task 1 (Issue #101): precondition')).toBe('precondition')
    expect(refusalKindOf('Task 1 (Issue #101): a: uncertain_effect')).toBe('uncertain_effect')
    expect(refusalKindOf('batch start refused')).toBe('other')
    expect(refusalKindOf('Task 1: surprising')).toBe('other')
  })
})

describe('one batch summary', () => {
  test('holds the tranche, times, outcomes, rulings, refusals and holds', () => {
    const summary = summarizeBatch([
      event(E.batchStarted, {}, { seconds: 1 }),
      refused('2', 'precondition'),
      refused('2', 'precondition'),
      refused('3', 'precondition'),
      waiting('1', 'required commit status ci is failure'),
      waiting('2', 'required commit status ci is failure'),
      event(E.batchTaskPaused, { ...task('1'), [A.batchTaskAddressee]: 'principal' }),
      event(
        E.batchCompleted,
        {
          [A.batchTaskNumbers]: ['1', '2'],
          [A.batchTaskIssues]: [101, 102],
          [A.batchTaskOutcomes]: ['merged', 'cancelled'],
          [A.batchTaskRulingCounts]: [2, 0]
        },
        { seconds: 500 }
      )
    ])
    expect(summary?.tranche).toEqual({ known: true, value: 'demo-v1' })
    expect(summary?.startedAt).toEqual({ known: true, value: '1970-01-01T00:00:01.000Z' })
    expect(summary?.endedAt).toEqual({ known: true, value: '1970-01-01T00:08:20.000Z' })
    expect(summary?.tasks.map((t) => [t.task, t.outcome, t.rulings])).toEqual([
      ['1', { known: true, value: 'merged' }, { known: true, value: 2 }],
      ['2', { known: true, value: 'cancelled' }, { known: true, value: 0 }],
      [
        '3',
        { known: false, reason: 'no batch completion recorded' },
        { known: false, reason: 'no batch completion recorded' }
      ]
    ])
    expect(summary?.refusedStarts).toEqual({ precondition: { refusals: 3, tasks: ['2', '3'] } })
    expect(summary?.heldBack).toEqual([
      { type: 'status', name: 'ci', tasks: ['1', '2'] },
      { type: 'reason', name: 'pause', tasks: ['1'] }
    ])
  })

  test('an event from two sources counts once', () => {
    const one = refused('1', 'timeout')
    const summary = summarizeBatch([one, { ...one, source: 'log server' }])
    expect(summary?.refusedStarts).toEqual({ timeout: { refusals: 1, tasks: ['1'] } })
    expect(summary?.startedAt.known).toBe(false)
    expect(summary?.endedAt.known).toBe(false)
  })

  test('records with no batch event give no summary', () => {
    expect(summarizeBatch([])).toBeNull()
    expect(summarizeBatch([event(E.commandCompleted)])).toBeNull()
  })

  test('the figures over batches count a task once per tranche, most tasks first', () => {
    const of = (batchId: string, records: OtelRecord[]) => {
      const summary = summarizeBatch(records)
      if (!summary) throw new Error(batchId)
      return summary
    }
    const figures = batchFigures([
      of('a', [waiting('1', 'check b is queued'), waiting('1', 'check a is queued'), refused('1', 'timeout')]),
      of('b', [waiting('1', 'check a is queued'), waiting('2', 'check b is queued'), refused('1', 'timeout')])
    ])
    expect(figures.heldBack).toEqual([
      { type: 'check', name: 'b', tasks: 2 },
      { type: 'check', name: 'a', tasks: 1 }
    ])
    expect(figures.refusedStarts).toEqual({ timeout: { refusals: 2, tasks: 1 } })
    expect(figures).toMatchObject({ batches: 2, ended: 0 })
  })
})
