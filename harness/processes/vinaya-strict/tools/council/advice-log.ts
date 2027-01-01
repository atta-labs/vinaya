/**
 * The Log records of each use of the Advisor, and of each time it was not asked (`council.md`). They hold codes,
 * names and figures only, never a word of the question, the ruling or the check.
 *
 * A record belongs to the paused run the pause's stored escalation record names, and to its task; without that record
 * it is given the task alone. Writing one starts no sign of life for the run, and a record that cannot be written
 * changes nothing for its caller.
 */

import {
  type AdviceAnsweredRecord,
  type AdviceCheckedRecord,
  type AdviceScope,
  writeAdviceAnswered,
  writeAdviceAsked,
  writeAdviceChecked,
  writeAdviceNotAsked
} from '@harness/kernel/log/outside-log'
import {
  escalationIdFor,
  type PauseState,
  personQuestionKey,
  readEscalationRecord
} from '../../loops/dev-review/driver/pause-resume'

/** Why a question got no session. */
export type NotAskedCode =
  | 'limit'
  | 'not_set'
  | 'setting_unreadable'
  | 'person_only'
  | 'computer_paused'
  | 'facts_unreadable'
  | 'not_started'

/** Where the records go, and who says which run a pause belongs to. A test stands in for it. */
export interface AdviceLog {
  asked: typeof writeAdviceAsked
  notAsked: typeof writeAdviceNotAsked
  answered: typeof writeAdviceAnswered
  checked: typeof writeAdviceChecked
  /** The run the stored escalation record of the pause names, or `undefined` when there is none. */
  runOf: (task: number, escalationId: string) => string | undefined
}

export const liveAdviceLog: AdviceLog = {
  asked: writeAdviceAsked,
  notAsked: writeAdviceNotAsked,
  answered: writeAdviceAnswered,
  checked: writeAdviceChecked,
  runOf: (task, escalationId) => readEscalationRecord(task, escalationId)?.runId
}

/** What one session's record holds beside the pause and the advice. */
export type AnsweredFields = Omit<AdviceAnsweredRecord, 'round' | 'key' | 'adviceId'>
export type CheckedFields = Omit<AdviceCheckedRecord, 'round' | 'key' | 'adviceId'>

/** Hands `write` the pause's question and where it belongs. Nothing it meets reaches the caller. */
function record(
  log: AdviceLog,
  pause: PauseState,
  write: (question: { round: number; key: string }, scope: AdviceScope) => void
): void {
  try {
    const escalationId = pause.escalationId ?? escalationIdFor(pause.task, pause.round, pause.head)
    let runId: string | undefined
    try {
      runId = log.runOf(pause.task, escalationId)
    } catch {
      runId = undefined
    }
    write(
      { round: pause.round, key: personQuestionKey(escalationId) },
      { task: pause.task, ...(runId === undefined ? {} : { runId }) }
    )
  } catch {
    // A record is never a reason to change what its caller does.
  }
}

export function recordAdviceAsked(log: AdviceLog, pause: PauseState, adviceId: string): void {
  record(log, pause, (question, scope) => log.asked({ ...question, adviceId }, scope))
}

export function recordAdviceNotAsked(log: AdviceLog, pause: PauseState, reason: NotAskedCode): void {
  record(log, pause, (question, scope) => log.notAsked({ ...question, reason }, scope))
}

export function recordAdviceAnswered(
  log: AdviceLog,
  pause: PauseState,
  adviceId: string,
  fields: AnsweredFields
): void {
  record(log, pause, (question, scope) => log.answered({ ...fields, ...question, adviceId }, scope))
}

export function recordAdviceChecked(log: AdviceLog, pause: PauseState, adviceId: string, fields: CheckedFields): void {
  record(log, pause, (question, scope) => log.checked({ ...fields, ...question, adviceId }, scope))
}
