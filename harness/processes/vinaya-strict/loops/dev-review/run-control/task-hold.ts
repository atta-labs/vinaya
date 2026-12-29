/**
 * The hold one task's Issue carries: the blocked label. While an Issue has it, no task run of that task starts; a run
 * already going, and the merge of its pull request, are not touched. Vinaya only reads the label — the people who may
 * label Issues on the code host set and remove it.
 *
 * Beside {@link ./host-pause.ts}, the hold of the whole computer: every start reads both at the same places.
 */

import { execFileSync } from 'node:child_process'
import { repeatUnansweredSync } from '@harness/workflow/tools/task-contract/brief-assembly'
import { hasLabel, label, matchesLabel } from '@harness/workflow/tools/task-contract/forge/labels'

/** The words every refusal and every held task carries. */
export const TASK_HELD_PHRASE = `carries the label \`${label('blocked')}\``

/** The words every refusal carries when the labels could not be read. */
export const TASK_HOLD_UNKNOWN_PHRASE = `so whether it carries \`${label('blocked')}\` is unknown`

/** The bound on one read of the code host. */
const READ_TIMEOUT_MS = 60_000

/** An Issue with the label. Who set it and when are `null` when the Issue's timeline could not be read. */
export type TaskHeld = { kind: 'held'; setBy: string | null; setAt: string | null }

/** `unreadable` is a failed read of the labels: never taken for an Issue without the label. */
export type TaskHold = TaskHeld | { kind: 'unreadable'; detail: string }

export type LabeledEvent = { label: string; actor: string | null; at: string | null }

export type TaskHoldReaders = {
  /** The Issue's label names. Throws when they cannot be read. */
  labels: (issue: number) => string[]
  /** The Issue's labelling events, oldest first. Throws when the timeline cannot be read. */
  labeledEvents: (issue: number) => LabeledEvent[]
}

const gh = (args: string[]): string =>
  execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: READ_TIMEOUT_MS })

export const liveTaskHoldReaders: TaskHoldReaders = {
  labels: (issue) => {
    const answer = JSON.parse(gh(['issue', 'view', String(issue), '--json', 'labels'])) as {
      labels: Array<{ name: string }>
    }
    return answer.labels.map((l) => l.name)
  },
  labeledEvents: (issue) =>
    gh([
      'api',
      `repos/{owner}/{repo}/issues/${issue}/timeline`,
      '--paginate',
      '--jq',
      '.[] | select(.event == "labeled") | {label: .label.name, actor: .actor.login, at: .created_at}'
    ])
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as LabeledEvent)
}

const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()

const errorText = (error: unknown): string => oneLine(error instanceof Error ? error.message : String(error))

/**
 * The hold of an Issue whose labels were already read, or `null` without the label. The timeline is read only when the
 * label is there, for its newest setting; a timeline that cannot be read never turns the hold off.
 */
export function taskHoldFromLabels(
  issue: number,
  labels: readonly string[],
  readEvents: TaskHoldReaders['labeledEvents'] = liveTaskHoldReaders.labeledEvents
): TaskHeld | null {
  if (!hasLabel('blocked', labels)) return null
  try {
    const newest = readEvents(issue)
      .filter((event) => matchesLabel('blocked', event.label))
      .at(-1)
    return { kind: 'held', setBy: newest?.actor ?? null, setAt: newest?.at ?? null }
  } catch {
    return { kind: 'held', setBy: null, setAt: null }
  }
}

/** The hold of one Issue, read from the code host, or `null` without the label. A label read that gets no answer is repeated first. */
export function readTaskHold(
  issue: number,
  readers: TaskHoldReaders = liveTaskHoldReaders,
  wait?: (ms: number) => void
): TaskHold | null {
  let labels: string[]
  try {
    labels = repeatUnansweredSync(() => readers.labels(issue), wait)
  } catch (error) {
    return { kind: 'unreadable', detail: errorText(error) }
  }
  return taskHoldFromLabels(issue, labels, readers.labeledEvents)
}

/** Who set the label and when, as far as the timeline told. */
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
export function taskHoldStartRefusal(
  findIssue: () => number | null,
  readHold: (issue: number) => TaskHold | null
): TaskHoldRefusal | null {
  let issue: number | null
  try {
    issue = findIssue()
  } catch (error) {
    return {
      blocked: false,
      message: `the task's Issue could not be read (${errorText(error)}), ${TASK_HOLD_UNKNOWN_PHRASE}; nothing is started.`
    }
  }
  if (issue === null) return null
  const hold = readHold(issue)
  return hold === null ? null : { blocked: hold.kind === 'held', message: taskHoldRefusalText(issue, hold) }
}
