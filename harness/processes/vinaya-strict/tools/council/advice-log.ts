/**
 * The Log records of each use of the Advisor, of each time it was not asked, and of what a person then did with an
 * answer (`council.md`). They hold codes,
 * names and figures only, never a word of the question, the ruling or the check.
 *
 * A record belongs to the paused run the pause's stored escalation record names, and to its task; without that record
 * it is given the task alone. Writing one starts no sign of life for the run, and a record that cannot be written
 * changes nothing for its caller.
 */

import {
  type AdviceAnsweredRecord,
  type AdviceCheckedRecord,
  type AdviceDecidedRecord,
  type AdviceScope,
  writeAdviceAnswered,
  writeAdviceAsked,
  writeAdviceChecked,
  writeAdviceDecided,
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
  decided: typeof writeAdviceDecided
  /** The run the stored escalation record of the pause names, or `undefined` when there is none. */
  runOf: (task: number, escalationId: string) => string | undefined
}

export const liveAdviceLog: AdviceLog = {
  asked: writeAdviceAsked,
  notAsked: writeAdviceNotAsked,
  answered: writeAdviceAnswered,
  checked: writeAdviceChecked,
  decided: writeAdviceDecided,
  runOf: (task, escalationId) => readEscalationRecord(task, escalationId)?.runId
}

/** What one session's record holds beside the pause and the advice. */
export type AnsweredFields = Omit<AdviceAnsweredRecord, 'round' | 'key' | 'adviceId'>
export type CheckedFields = Omit<AdviceCheckedRecord, 'round' | 'key' | 'adviceId'>

/** One paused question: its task, round and the id of its escalation. */
export type AdviceQuestion = { task: number; round: number; escalationId: string }

const questionOf = ({ task, round, head, escalationId }: PauseState): AdviceQuestion => ({
  task,
  round,
  escalationId: escalationId ?? escalationIdFor(task, round, head)
})

/** Hands `write` the question and where it belongs. Nothing it meets reaches the caller. */
function record(
  log: AdviceLog,
  asked: () => AdviceQuestion,
  write: (question: { round: number; key: string }, scope: AdviceScope) => void
): void {
  try {
    const { task, round, escalationId } = asked()
    let runId: string | undefined
    try {
      runId = log.runOf(task, escalationId)
    } catch {
      runId = undefined
    }
    write({ round, key: personQuestionKey(escalationId) }, { task, ...(runId === undefined ? {} : { runId }) })
  } catch {
    // A record is never a reason to change what its caller does.
  }
}

export function recordAdviceAsked(log: AdviceLog, pause: PauseState, adviceId: string): void {
  record(
    log,
    () => questionOf(pause),
    (question, scope) => log.asked({ ...question, adviceId }, scope)
  )
}

export function recordAdviceNotAsked(log: AdviceLog, pause: PauseState, reason: NotAskedCode): void {
  record(
    log,
    () => questionOf(pause),
    (question, scope) => log.notAsked({ ...question, reason }, scope)
  )
}

export function recordAdviceAnswered(
  log: AdviceLog,
  pause: PauseState,
  adviceId: string,
  fields: AnsweredFields
): void {
  record(
    log,
    () => questionOf(pause),
    (question, scope) => log.answered({ ...fields, ...question, adviceId }, scope)
  )
}

export function recordAdviceChecked(log: AdviceLog, pause: PauseState, adviceId: string, fields: CheckedFields): void {
  record(
    log,
    () => questionOf(pause),
    (question, scope) => log.checked({ ...fields, ...question, adviceId }, scope)
  )
}

/** What a person did with an advice. The question is the kept outcome's, so it needs no pause that is still held. */
export function recordAdviceDecided(
  log: AdviceLog,
  question: AdviceQuestion,
  adviceId: string,
  fields: Pick<AdviceDecidedRecord, 'decision' | 'by' | 'rulingKind'>
): void {
  record(
    log,
    () => question,
    (held, scope) => log.decided({ ...fields, ...held, adviceId }, scope)
  )
}
