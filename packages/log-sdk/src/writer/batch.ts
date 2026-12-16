import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, type EventName } from '../contract/catalogue.js'
import { type Attrs, emitEvent, runSpanRef, type WriterCore } from './attributes.js'

export type BatchIdentity = { tranche: string; batchId: string }
export type BatchTask = BatchIdentity & { taskNumber: string; issue: number }
export type BatchTaskWaiting = BatchTask & { reason: string }
export type BatchTaskPaused = BatchTask & { addressee: string }
export type BatchStartRefused = BatchIdentity & { reason: string }
export type BatchCompleted = BatchIdentity & {
  tasks: readonly (Pick<BatchTask, 'taskNumber' | 'issue'> & { outcome: string; rulingCount: number })[]
  wallMs: number
}

function record(core: WriterCore, name: EventName, batch: BatchIdentity, attrs: Attrs = {}): void {
  emitEvent(
    core,
    name,
    { [A.runId]: core.runId, [A.batchTranche]: batch.tranche, [A.batchId]: batch.batchId, ...attrs },
    runSpanRef(core)
  )
}

function recordTask(core: WriterCore, name: EventName, task: BatchTask, attrs: Attrs = {}): void {
  record(core, name, task, { [A.batchTaskNumber]: task.taskNumber, [A.batchTaskIssue]: task.issue, ...attrs })
}

export function started(core: WriterCore, batch: BatchIdentity): void {
  record(core, E.batchStarted, batch)
}

export function taskDispatched(core: WriterCore, task: BatchTask): void {
  recordTask(core, E.batchTaskDispatched, task)
}

export function taskWaiting(core: WriterCore, task: BatchTaskWaiting): void {
  recordTask(core, E.batchTaskWaiting, task, { [A.reason]: task.reason })
}

export function taskPaused(core: WriterCore, task: BatchTaskPaused): void {
  recordTask(core, E.batchTaskPaused, task, { [A.batchTaskAddressee]: task.addressee })
}

export function taskReadyToMerge(core: WriterCore, task: BatchTask): void {
  recordTask(core, E.batchTaskReadyToMerge, task)
}

export function taskMerged(core: WriterCore, task: BatchTask): void {
  recordTask(core, E.batchTaskMerged, task)
}

export function completed(core: WriterCore, batch: BatchCompleted): void {
  record(core, E.batchCompleted, batch, {
    [A.batchTaskNumbers]: batch.tasks.map((task) => task.taskNumber),
    [A.batchTaskIssues]: batch.tasks.map((task) => task.issue),
    [A.batchTaskOutcomes]: batch.tasks.map((task) => task.outcome),
    [A.batchTaskRulingCounts]: batch.tasks.map((task) => task.rulingCount),
    [A.batchWallMs]: batch.wallMs
  })
}

export function startRefused(core: WriterCore, batch: BatchStartRefused): void {
  record(core, E.batchStartRefused, batch, { [A.reason]: batch.reason })
}
