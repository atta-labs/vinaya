/**
 * The hold one task's Issue carries: the blocked label. While an Issue has it, no task run of that task starts; a run
 * already going, and the merge of its pull request, are not touched. Vinaya only reads the label — the people who may
 * label Issues on the code host set and remove it.
 *
 * Beside {@link ./host-pause.ts}, the hold of the whole computer: every start reads both at the same places.
 */

import type { LabelEvent } from '@harness/kernel/adapters/tracker/tracker'
import { repeatUnanswered } from '@harness/workflow/tools/task-contract/brief-assembly'
import { hasLabel, label, matchesLabel } from '@harness/workflow/tools/task-contract/forge/labels'
import { startTrackerSource, type TrackerSource } from '@harness/workflow/tools/task-contract/forge/task-tracker'

/** The words every refusal and every held task carries. */
export const TASK_HELD_PHRASE = `carries the label \`${label('blocked')}\``

/** The words every refusal carries when the labels could not be read. */
export const TASK_HOLD_UNKNOWN_PHRASE = `so whether it carries \`${label('blocked')}\` is unknown`

/** An Issue with the label. Who set it and when are `null` when the Issue's label history could not be read. */
export type TaskHeld = { kind: 'held'; setBy: string | null; setAt: string | null }

/** `unreadable` is a failed read of the labels: never taken for an Issue without the label. */
export type TaskHold = TaskHeld | { kind: 'unreadable'; detail: string }

export type TaskHoldReaders = {
  /** The Issue's label names. Throws when they cannot be read, and when there is no such Issue. */
  labels: (issue: number) => string[] | Promise<string[]>
  /** The Issue's label additions, oldest first. Throws when the history cannot be read. */
  labeledEvents: (issue: number) => LabelEvent[] | Promise<LabelEvent[]>
}

/** The two reads of a hold, through the tracker contract. */
export function trackerTaskHoldReaders(source: TrackerSource = startTrackerSource): TaskHoldReaders {
  return {
    labels: async (issue) => {
      const task = await (await source()).getTask(String(issue))
      // An absent Issue is never one without the label.
      if (task === null) throw new Error(`there is no Issue #${issue}`)
      return task.labels
    },
    labeledEvents: async (issue) => (await source()).listLabelEvents(String(issue))
  }
}

export const liveTaskHoldReaders: TaskHoldReaders = trackerTaskHoldReaders()

const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()

const errorText = (error: unknown): string => oneLine(error instanceof Error ? error.message : String(error))

/**
 * The hold of an Issue whose labels were already read, or `null` without the label. The label history is read only when
 * the label is there, for its newest setting; a history that cannot be read never turns the hold off.
 */
export async function taskHoldFromLabels(
  issue: number,
  labels: readonly string[],
  readEvents: TaskHoldReaders['labeledEvents'] = liveTaskHoldReaders.labeledEvents
): Promise<TaskHeld | null> {
  if (!hasLabel('blocked', labels)) return null
  try {
    const newest = (await readEvents(issue)).filter((event) => matchesLabel('blocked', event.label)).at(-1)
    return { kind: 'held', setBy: newest?.actor ?? null, setAt: newest?.at ?? null }
  } catch {
    return { kind: 'held', setBy: null, setAt: null }
  }
}

/** The hold of one Issue, read from the tracker, or `null` without the label. A label read that gets no answer is repeated first. */
export async function readTaskHold(
  issue: number,
  readers: TaskHoldReaders = liveTaskHoldReaders,
  wait?: (ms: number) => Promise<void>
): Promise<TaskHold | null> {
  let labels: string[]
  try {
    labels = await repeatUnanswered(async () => readers.labels(issue), wait)
  } catch (error) {
    return { kind: 'unreadable', detail: errorText(error) }
  }
  return taskHoldFromLabels(issue, labels, readers.labeledEvents)
}

/** Who set the label and when, as far as the label history told. */
export function describeHoldAuthor(hold: TaskHeld, clean: (text: string) => string = oneLine): string {
  if (hold.setBy === null && hold.setAt === null) return 'who set it and when could not be read'
  const by = hold.setBy === null ? 'set by an author that could not be read' : `set by ${clean(hold.setBy)}`
  return hold.setAt === null ? `${by}, at a time that could not be read` : `${by} at ${clean(hold.setAt)}`
}

/** The refusal of a start. */
export function taskHoldRefusalText(issue: number, hold: TaskHold): string {
  if (hold.kind === 'unreadable') {
    return `the labels of Issue #${issue} could not be read (${hold.detail}), ${TASK_HOLD_UNKNOWN_PHRASE}; nothing is started.`
  }
  return `Issue #${issue} ${TASK_HELD_PHRASE}, ${describeHoldAuthor(hold)}; the task can start once the label is gone.`
}

/** A start's refusal: `blocked` separates a labelled Issue from a read that failed. */
export type TaskHoldRefusal = { blocked: boolean; message: string }

/**
 * The refusal of a start whose task's Issue is still to be found, or `null` when it may start. `findIssue` only reads;
 * when it finds no Issue the start goes on to its own refusal.
 */
export async function taskHoldStartRefusal(
  findIssue: () => number | null | Promise<number | null>,
  readHold: (issue: number) => TaskHold | null | Promise<TaskHold | null>
): Promise<TaskHoldRefusal | null> {
  let issue: number | null
  try {
    issue = await findIssue()
  } catch (error) {
    return {
      blocked: false,
      message: `the task's Issue could not be read (${errorText(error)}), ${TASK_HOLD_UNKNOWN_PHRASE}; nothing is started.`
    }
  }
  if (issue === null) return null
  const hold = await readHold(issue)
  return hold === null ? null : { blocked: hold.kind === 'held', message: taskHoldRefusalText(issue, hold) }
}
