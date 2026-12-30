import type { TimeInput } from '@opentelemetry/api'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../contract/catalogue.js'
import { spanIdFor, traceIdFor } from '../contract/ids.js'
import { emitEvent, runSpanRef, type WriterCore } from './attributes.js'

/** An event that happens after the run, linked to its trace by the run id. */
type Independent = { runId?: string; when?: TimeInput }

export type ChangeSaved = { branch?: string; commit?: string }
export type ChangePushed = { result: 'passed' | 'refused'; picked?: number; failed?: number; ms?: number }
const pushMoments = [
  'started',
  'file_done',
  'file_failed',
  'progress',
  'ended',
  'check_done',
  'commands_started',
  'command_done',
  'ci_job_done',
  'ci_state',
  'ci_progress'
] as const
/** One moment of a change's tests, checks, explicit commands or CI wait, with only the fields that moment knows. */
export type ChangePushProgress = {
  moment: (typeof pushMoments)[number]
  /** When it happened; now when absent. */
  when?: TimeInput
  pushId?: string
  /** Which test run a test moment belongs to: a push's selected tests, a round's tests or an explicit command's. */
  testRun?: 'selected' | 'round' | 'command'
  /** Files of a test run, or jobs of a CI wait. */
  total?: number
  done?: number
  failed?: number
  file?: string
  /** How a file, a check, a command, a CI job or a test run ended, in one word. */
  result?: string
  /** The name of the first failing test, or the first error's text. */
  firstFailure?: string
  /** How long it took; for `ci_progress`, the time since the wait began. */
  ms?: number
  averageMs?: number
  leftMs?: number
  check?: string
  command?: string
  commands?: number
  job?: string
  ciState?: string
  queuedMinutes?: number
  detail?: string
  /** The pull request a CI wait is on. */
  change?: string
  running?: readonly string[]
  runningCount?: number
}
export type ChangeOpened = { change: string; commit?: string; link?: string }
export type ChangeConflicted = { reentry?: number }
export type ChangeMerged = Independent & { by?: string }
/** The change was closed without merging. */
export type ChangeClosed = Independent & { by?: string }
export type ChangeReverted = Independent & { reason?: string }
export type ChangeIncident = Independent & { severity?: string; link?: string }

function onRun(core: WriterCore, name: string, attrs: Record<string, string | number | undefined>): void {
  emitEvent(core, name, { ...attrs, [A.runId]: core.runId }, runSpanRef(core))
}

/** Linked to the run the caller names, else to this handle's own run. */
function afterRun(core: WriterCore, name: string, d: Independent, attrs: Record<string, string | undefined>): void {
  const runId = d.runId ?? core.runId
  const ref = { traceId: traceIdFor(runId), spanId: spanIdFor(runId, 'run') }
  emitEvent(core, name, { ...attrs, [A.runId]: runId }, ref, d.when)
}

export function saved(core: WriterCore, d: ChangeSaved = {}): void {
  onRun(core, E.changeSaved, { [A.branch]: d.branch, [A.commit]: d.commit })
}

export function pushed(core: WriterCore, d: ChangePushed): void {
  onRun(core, E.changePushed, {
    [A.result]: d.result,
    [A.changeTestsPicked]: d.picked,
    [A.changeTestsFailed]: d.failed,
    [A.changePushMs]: d.ms
  })
}

/** One progress moment on the run. A CI wait's counts are of jobs, every other moment's of test files. */
export function pushProgress(core: WriterCore, d: ChangePushProgress): void {
  if (!pushMoments.includes(d.moment)) throw new Error('unknown push progress moment')
  const counts =
    d.moment === 'ci_progress'
      ? { [A.changeJobsTotal]: d.total, [A.changeJobsDone]: d.done, [A.changeJobsFailed]: d.failed }
      : { [A.changeTestsPicked]: d.total, [A.changeTestsDone]: d.done, [A.changeTestsFailed]: d.failed }
  emitEvent(
    core,
    E.changePushProgress,
    {
      [A.changePushMoment]: d.moment,
      [A.changePushId]: d.pushId,
      [A.changeTestRun]: d.testRun,
      ...counts,
      [A.changeTestFile]: d.file,
      [A.result]: d.result,
      [A.changeFirstFailure]: d.firstFailure,
      [A.changePushMs]: d.ms,
      [A.changeAverageMs]: d.averageMs,
      [A.changeLeftMs]: d.leftMs,
      [A.checkName]: d.check,
      [A.changeCommand]: d.command,
      [A.changeCommands]: d.commands,
      [A.changeCiJob]: d.job,
      [A.changeCiState]: d.ciState,
      [A.changeQueuedMinutes]: d.queuedMinutes,
      [A.reason]: d.detail,
      [A.change]: d.change,
      [A.changeJobsRunning]: d.running === undefined ? undefined : [...d.running],
      [A.changeJobsRunningCount]: d.runningCount,
      [A.runId]: core.runId
    },
    runSpanRef(core),
    d.when
  )
}

/** The change is named from here on: every later record carries it as the work's change. */
export function opened(core: WriterCore, d: ChangeOpened): void {
  core.work.change = d.change
  if (d.commit !== undefined) core.work.commit = d.commit
  onRun(core, E.changeOpened, { [A.change]: d.change, [A.commit]: d.commit, [A.changeLink]: d.link })
}

export function conflicted(core: WriterCore, d: ChangeConflicted = {}): void {
  onRun(core, E.changeConflicted, { [A.changeReentry]: d.reentry })
}

export function recovered(core: WriterCore): void {
  onRun(core, E.changeRecovered, {})
}

export function merged(core: WriterCore, d: ChangeMerged = {}): void {
  afterRun(core, E.changeMerged, d, { [A.actor]: d.by })
}

export function reverted(core: WriterCore, d: ChangeReverted = {}): void {
  afterRun(core, E.changeReverted, d, { [A.reason]: d.reason })
}

export function closed(core: WriterCore, d: ChangeClosed = {}): void {
  afterRun(core, E.changeClosed, d, { [A.actor]: d.by })
}

export function incident(core: WriterCore, d: ChangeIncident = {}): void {
  afterRun(core, E.changeIncident, d, { [A.severity]: d.severity, [A.changeLink]: d.link })
}
