import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { createFolderSource, createReader, traceIdFor } from '../src/index.js'
import { harness } from './helpers.js'

test('all batch transitions round-trip through the record reader without starting an agent run', async () => {
  const batch = { tranche: 'reporting', batchId: 'batch-reporting-1' }
  const { handle, errors, logs } = harness({ runId: batch.batchId })
  const task = { ...batch, taskNumber: '01', issue: 42 }
  const otherTask = { ...batch, taskNumber: '2', issue: 73 }
  const tasks = [
    { taskNumber: task.taskNumber, issue: task.issue, outcome: 'merged', rulingCount: 0 },
    { taskNumber: otherTask.taskNumber, issue: otherTask.issue, outcome: 'paused', rulingCount: 3 }
  ] as const

  handle.batch.started(batch)
  handle.batch.taskDispatched(task)
  handle.batch.taskWaiting({ ...task, reason: 'waiting for dependency' })
  handle.batch.taskPaused({ ...otherTask, addressee: 'principal' })
  handle.batch.taskReadyToMerge(task)
  handle.batch.taskMerged(task)
  handle.batch.completed({ ...batch, tasks, wallMs: 1250 })
  handle.batch.startRefused({ ...batch, reason: 'already running' })
  await handle.flush()

  if (handle.settings === undefined) throw new Error('expected a configured Log handle')
  const folder = join(handle.settings.runtimeDir, 'logs', 'acme-widgets')
  const { records, gaps } = await createReader(createFolderSource({ folder, runId: batch.batchId })).readAll()
  expect(errors).toEqual([])
  expect(gaps).toEqual([])

  const taskFields = { 'vinaya.batch.task.number': '01', 'vinaya.batch.task.issue': 42 }
  const expected = [
    ['vinaya.batch.started', {}],
    ['vinaya.batch.task_dispatched', taskFields],
    ['vinaya.batch.task_waiting', { ...taskFields, 'vinaya.reason': 'waiting for dependency' }],
    [
      'vinaya.batch.task_paused',
      { 'vinaya.batch.task.number': '2', 'vinaya.batch.task.issue': 73, 'vinaya.batch.task.addressee': 'principal' }
    ],
    ['vinaya.batch.task_ready_to_merge', taskFields],
    ['vinaya.batch.task_merged', taskFields],
    [
      'vinaya.batch.completed',
      {
        'vinaya.batch.task_numbers': ['01', '2'],
        'vinaya.batch.task_issues': [42, 73],
        'vinaya.batch.task_outcomes': ['merged', 'paused'],
        'vinaya.batch.task_ruling_counts': [0, 3],
        'vinaya.batch.wall_ms': 1250
      }
    ],
    ['vinaya.batch.start_refused', { 'vinaya.reason': 'already running' }]
  ] as const

  expect(records).toHaveLength(expected.length)
  const written = logs.getFinishedLogRecords()
  for (const [index, [name, attrs]] of expected.entries()) {
    const record = records[index]
    expect(record).toMatchObject({
      kind: 'event',
      traceId: traceIdFor(batch.batchId),
      seq: index + 1,
      name,
      attributes: {
        'vinaya.run.id': batch.batchId,
        'vinaya.batch.tranche': 'reporting',
        'vinaya.batch.id': batch.batchId,
        ...attrs
      }
    })
    expect<unknown>(record?.attributes).toEqual(written[index]?.attributes)
  }
  await handle.shutdown()
})
