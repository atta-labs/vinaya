import { describe, expect, test } from 'bun:test'
import {
  type BatchRunReading,
  type BatchSnapshot,
  type BatchTaskSnapshot,
  decideBatch,
  NO_RUN,
  type TaskDisposition
} from './batch-eligibility'
import { classifyEnding } from './batch-controller'

function task(id: string, overrides: Partial<BatchTaskSnapshot> = {}): BatchTaskSnapshot {
  return { id, dependsOn: [], conflictsWith: [], pullRequest: 'none', cancelled: false, run: NO_RUN, ...overrides }
}

function run(overrides: Partial<BatchRunReading>): BatchRunReading {
  return { ...NO_RUN, recorded: true, ...overrides }
}

function kinds(snapshot: BatchSnapshot): Record<string, TaskDisposition> {
  return Object.fromEntries(decideBatch(snapshot).map(({ id, disposition }) => [id, disposition]))
}

describe('batch eligibility', () => {
  test('independent tasks fill capacity two in ascending task number', () => {
    const result = kinds({ capacity: 2, tasks: [task('10'), task('3'), task('2')] })
    expect(result['2']).toEqual({ kind: 'ready' })
    expect(result['3']).toEqual({ kind: 'ready' })
    expect(result['10']).toEqual({ kind: 'waiting_capacity', inUse: 2, capacity: 2 })
    expect(decideBatch({ capacity: 2, tasks: [task('10'), task('3'), task('2')] }).map((d) => d.id)).toEqual([
      '2',
      '3',
      '10'
    ])
  })

  test('a running task holds a slot', () => {
    const result = kinds({
      capacity: 1,
      tasks: [task('1', { run: run({ driverLive: true }) }), task('2')]
    })
    expect(result['1']).toEqual({ kind: 'running' })
    expect(result['2']).toEqual({ kind: 'waiting_capacity', inUse: 1, capacity: 1 })
  })

  test('a dependency waits until its pull request reads merged', () => {
    const waiting = kinds({
      capacity: 2,
      tasks: [task('1', { pullRequest: 'open', run: run({ publishedRound: 1 }) }), task('2', { dependsOn: ['1'] })]
    })
    expect(waiting['2']).toEqual({ kind: 'waiting_dependency', unmerged: ['1'] })
    const merged = kinds({
      capacity: 2,
      tasks: [task('1', { pullRequest: 'merged' }), task('2', { dependsOn: ['1'] })]
    })
    expect(merged['1']).toEqual({ kind: 'merged' })
    expect(merged['2']).toEqual({ kind: 'ready' })
  })

  test('a published run alone does not satisfy a dependency, and an unknown dependency waits', () => {
    const result = kinds({
      capacity: 3,
      tasks: [task('1', { run: run({ publishedRound: 2 }) }), task('2', { dependsOn: ['1', '9'] })]
    })
    expect(result['2']).toEqual({ kind: 'waiting_dependency', unmerged: ['1', '9'] })
  })

  test('a hand-closed dependency counts as merged', () => {
    const result = kinds({
      capacity: 2,
      tasks: [task('1', { handClosedMerged: true }), task('2', { dependsOn: ['1'] })]
    })
    expect(result['2']).toEqual({ kind: 'ready' })
  })

  test('a conflicting sibling with an open pull request waits', () => {
    const result = kinds({
      capacity: 3,
      tasks: [task('1', { pullRequest: 'open' }), task('2', { conflictsWith: ['1'] })]
    })
    expect(result['1']).toEqual({ kind: 'published' })
    expect(result['2']).toEqual({ kind: 'waiting_conflict', siblings: ['1'] })
  })

  test('a conflict declared on either side blocks, and a run on this host counts', () => {
    const result = kinds({
      capacity: 3,
      tasks: [task('1', { conflictsWith: ['2'] }), task('2', { run: run({ driverLive: true }) })]
    })
    expect(result['1']).toEqual({ kind: 'waiting_conflict', siblings: ['2'] })
  })

  test('two conflicting candidates start one at a time', () => {
    const result = kinds({ capacity: 3, tasks: [task('1', { conflictsWith: ['2'] }), task('2')] })
    expect(result['1']).toEqual({ kind: 'ready' })
    expect(result['2']).toEqual({ kind: 'waiting_conflict', siblings: ['1'] })
  })

  test('a merged conflicting sibling no longer blocks', () => {
    const result = kinds({
      capacity: 2,
      tasks: [
        task('1', { pullRequest: 'merged', run: run({ publishedRound: 1 }) }),
        task('2', { conflictsWith: ['1'] })
      ]
    })
    expect(result['2']).toEqual({ kind: 'ready' })
  })

  test('a stopped task holds its slot and its conflict, and never counts as ready', () => {
    const stopped = run({ stopped: true })
    const result = kinds({
      capacity: 1,
      tasks: [task('1', { run: stopped }), task('2', { conflictsWith: ['1'] }), task('3')]
    })
    expect(result['1']).toEqual({ kind: 'stopped' })
    expect(result['2']).toEqual({ kind: 'waiting_conflict', siblings: ['1'] })
    expect(result['3']).toEqual({ kind: 'waiting_capacity', inUse: 1, capacity: 1 })
  })

  test('a stopped run reads as before beside a pause, a published round, a merge, a cancel or an open pull request', () => {
    const pause = { reason: 'escalation' as const, detail: 'needs a ruling', disposition: 'awaiting_ruling' as const }
    const result = kinds({
      capacity: 5,
      tasks: [
        task('1', { run: run({ stopped: true, pause }) }),
        task('2', { run: run({ stopped: true, publishedRound: 1 }) }),
        task('3', { pullRequest: 'merged', run: run({ stopped: true }) }),
        task('4', { cancelled: true, run: run({ stopped: true }) }),
        task('5', { pullRequest: 'open', run: run({ stopped: true }) })
      ]
    })
    expect(result['1']).toMatchObject({ kind: 'paused', addressee: 'principal' })
    expect(result['2']).toEqual({ kind: 'published' })
    expect(result['3']).toEqual({ kind: 'merged' })
    expect(result['4']).toEqual({ kind: 'cancelled' })
    expect(result['5']).toEqual({ kind: 'running' })
  })

  test('a paused task names its addressee, frees its slot and still blocks conflicting siblings', () => {
    const paused = run({
      pause: { reason: 'escalation', detail: 'needs a ruling', disposition: 'awaiting_ruling' }
    })
    const result = kinds({
      capacity: 1,
      tasks: [task('1', { run: paused }), task('2', { conflictsWith: ['1'] }), task('3')]
    })
    expect(result['1']).toEqual({
      kind: 'paused',
      reason: 'escalation',
      detail: 'needs a ruling',
      addressee: 'principal'
    })
    expect(result['2']).toEqual({ kind: 'waiting_conflict', siblings: ['1'] })
    expect(result['3']).toEqual({ kind: 'ready' })
  })

  test('a pause already ruled on is for the operator, and a cancel resolution reads cancelled', () => {
    const ruled = kinds({
      capacity: 1,
      tasks: [task('1', { run: run({ pause: { reason: 'max_rounds', disposition: 'ruled' } }) })]
    })
    expect(ruled['1']).toMatchObject({ kind: 'paused', addressee: 'operator' })
    const cancelled = kinds({
      capacity: 1,
      tasks: [
        task('1', { run: run({ pause: { reason: 'max_rounds', disposition: 'resolved_cancel' } }) }),
        task('2', { conflictsWith: ['1'] })
      ]
    })
    expect(cancelled['1']).toEqual({ kind: 'cancelled' })
    expect(cancelled['2']).toEqual({ kind: 'ready' })
  })

  test('a published task with a live driver reads published and holds no slot', () => {
    const result = kinds({
      capacity: 1,
      tasks: [task('1', { pullRequest: 'open', run: run({ driverLive: true, publishedRound: 1 }) }), task('2')]
    })
    expect(result['1']).toEqual({ kind: 'published' })
    expect(result['2']).toEqual({ kind: 'ready' })
  })

  test('a cancelled task is never started and an Issue-closed task is not inferred merged', () => {
    const result = kinds({ capacity: 2, tasks: [task('1', { cancelled: true }), task('2', { pullRequest: 'closed' })] })
    expect(result['1']).toEqual({ kind: 'cancelled' })
    expect(result['2']).toEqual({ kind: 'ready' })
  })

  test('an identical snapshot yields identical dispositions whatever the input order', () => {
    const tasks = [
      task('4', { dependsOn: ['1'] }),
      task('1', { conflictsWith: ['2'] }),
      task('2'),
      task('3', { run: run({ driverLive: true }) })
    ]
    const first = decideBatch({ capacity: 2, tasks })
    expect(decideBatch({ capacity: 2, tasks })).toEqual(first)
    expect(decideBatch({ capacity: 2, tasks: [...tasks].reverse() })).toEqual(first)
  })
})

describe('a task answered after its slot was given away', () => {
  test('an answered task over the capacity reads running, and no other starts until the count is below it', () => {
    const alive = run({ driverLive: true })
    const waiting = run({ driverLive: true, pause: { reason: 'escalation', disposition: 'awaiting_ruling' } })
    const given = kinds({ capacity: 1, tasks: [task('1', { run: waiting }), task('2'), task('3')] })
    expect(given['1']).toMatchObject({ kind: 'paused', driverLive: true })
    expect(given['2']).toEqual({ kind: 'ready' })

    const answered = kinds({ capacity: 1, tasks: [task('1', { run: alive }), task('2', { run: alive }), task('3')] })
    expect(answered['1']).toEqual({ kind: 'running' })
    expect(answered['2']).toEqual({ kind: 'running' })
    expect(answered['3']).toEqual({ kind: 'waiting_capacity', inUse: 2, capacity: 1 })

    const oneDone = kinds({
      capacity: 1,
      tasks: [task('1', { run: alive }), task('2', { pullRequest: 'merged' }), task('3')]
    })
    expect(oneDone['3']).toEqual({ kind: 'waiting_capacity', inUse: 1, capacity: 1 })

    const bothDone = kinds({
      capacity: 1,
      tasks: [task('1', { pullRequest: 'merged' }), task('2', { pullRequest: 'merged' }), task('3')]
    })
    expect(bothDone['3']).toEqual({ kind: 'ready' })
  })
})

describe('eligibility on a paused computer', () => {
  test('a paused computer holds each task that would start, after dependencies and conflicts, taking no slot', () => {
    const result = kinds({
      capacity: 1,
      hostPause: 'this computer is paused by ada',
      tasks: [task('1'), task('2'), task('3', { dependsOn: ['1'] }), task('4', { conflictsWith: ['1'] })]
    })
    const held = { kind: 'held' as const, reason: 'this computer is paused by ada' }
    expect(result['1']).toEqual(held)
    expect(result['2']).toEqual(held)
    expect(result['3']).toEqual({ kind: 'waiting_dependency', unmerged: ['1'] })
    expect(result['4']).toEqual({ kind: 'waiting_conflict', siblings: ['1'] })
  })

  test('a batch on a paused computer that ends on a cancelled dependency still ends', () => {
    const decisions = decideBatch({
      capacity: 1,
      hostPause: 'this computer is paused by ada',
      tasks: [task('1', { cancelled: true }), task('2', { dependsOn: ['1'] })]
    })
    expect(classifyEnding(decisions)).toBe('cancelled')
    expect(classifyEnding(decideBatch({ capacity: 1, hostPause: 'p', tasks: [task('1')] }))).toBeNull()
  })
})

describe('a labelled task', () => {
  test('hold label: it reads held, takes no place and does not block a conflicting task', () => {
    const read = kinds({
      capacity: 1,
      tasks: [
        task('1', { labelHold: 'the label', conflictsWith: ['2'] }),
        task('2', { conflictsWith: ['1'] }),
        task('3', { labelHold: 'the label', run: run({ recorded: true, stopped: true }) }),
        task('4', { labelHold: 'the label', dependsOn: ['1'] })
      ]
    })
    expect(read['1']).toEqual({ kind: 'held', reason: 'the label' })
    expect(read['2']).toEqual({ kind: 'ready' })
    expect(read['3']).toEqual({ kind: 'held', reason: 'the label' })
    expect(read['4']).toEqual({ kind: 'waiting_dependency', unmerged: ['1'] })
  })

  test('hold label: a released stopped run waits while a conflicting sibling is in flight, and for capacity', () => {
    const released = task('1', { conflictsWith: ['2'], run: run({ recorded: true, stopped: true }) })
    const sibling = task('2', { conflictsWith: ['1'], run: run({ recorded: true, driverLive: true }) })
    expect(kinds({ capacity: 2, tasks: [released, sibling] })['1']).toEqual({
      kind: 'waiting_conflict',
      siblings: ['2']
    })
    const unrelated = task('3', { run: run({ recorded: true, driverLive: true }) })
    expect(kinds({ capacity: 1, tasks: [released, unrelated] })['1']).toEqual({
      kind: 'waiting_capacity',
      inUse: 1,
      capacity: 1
    })
    // A stopped run that waits takes no slot, so an unrelated task still starts.
    const published = task('2', { conflictsWith: ['1'], pullRequest: 'open' })
    expect(kinds({ capacity: 1, tasks: [released, published, task('3')] })['3']).toEqual({ kind: 'ready' })
    // Two conflicting stopped runs: one is continued, never both and never neither.
    const both = kinds({
      capacity: 2,
      tasks: [released, task('2', { conflictsWith: ['1'], run: run({ recorded: true, stopped: true }) })]
    })
    expect(both['1']).toEqual({ kind: 'stopped' })
    expect(both['2']).toEqual({ kind: 'waiting_conflict', siblings: ['1'] })
  })

  test('hold label: a run that is going and a published one read as without the label', () => {
    const read = kinds({
      capacity: 3,
      tasks: [
        task('1', { labelHold: 'l', run: run({ recorded: true, driverLive: true }) }),
        task('2', { labelHold: 'l', pullRequest: 'open' })
      ]
    })
    expect(read['1']).toEqual({ kind: 'running' })
    expect(read['2']).toEqual({ kind: 'published' })
  })
})

describe('too little room', () => {
  const GB = 1_000_000_000
  const GIB = 1024 ** 3
  const room = (disk: number, memory = 20 * GIB, recentStarts = 0) => ({
    reading: {
      disk: { free: { bytes: disk, folder: '/repo' }, unread: [] },
      memory: { availableBytes: memory, totalBytes: 36 * GIB }
    },
    recentStarts
  })

  test('too little room holds every ready task, with both amounts when both are short', () => {
    const result = kinds({ capacity: 2, room: room(GB, GIB), tasks: [task('1'), task('2')] })
    for (const id of ['1', '2']) {
      expect(result[id]).toEqual({
        kind: 'held',
        reason:
          'too little room: disk space: 1 GB available at /repo, 5 GB needed; memory: 1 GB available, 6.1 GB needed',
        short: ['disk', 'memory']
      })
    }
  })

  test('too little room is decided start by start and takes no place', () => {
    const result = kinds({ capacity: 2, room: room(6 * GB), tasks: [task('1'), task('2'), task('3')] })
    expect(result['1']).toEqual({ kind: 'ready' })
    expect(result['2']).toMatchObject({ kind: 'held', short: ['disk'] })
    expect(result['3']).toMatchObject({ kind: 'held' })
    expect(kinds({ capacity: 2, room: room(6 * GB, 20 * GIB, 1), tasks: [task('1')] })['1']).toMatchObject({
      kind: 'held'
    })
  })

  test('too little room comes after dependencies and conflicts, and a pause is shown before it', () => {
    const tasks = [task('1', { pullRequest: 'open' }), task('2', { dependsOn: ['1'] }), task('3')]
    expect(kinds({ capacity: 2, room: room(GB), tasks })['2']).toMatchObject({ kind: 'waiting_dependency' })
    const paused = kinds({ capacity: 2, room: room(GB), hostPause: 'this computer is paused', tasks })
    expect(paused['3']).toEqual({ kind: 'held', reason: 'this computer is paused' })
  })

  test('too little room holds a stopped run, and the batch does not end', () => {
    const snapshot = { capacity: 1, room: room(GB), tasks: [task('1', { run: run({ stopped: true }) })] }
    expect(kinds(snapshot)['1']).toMatchObject({ kind: 'held', short: ['disk'] })
    expect(classifyEnding(decideBatch(snapshot))).toBeNull()
  })
})
