import type { LogHandle } from '@attalabs/vinaya-log-sdk/writer'
import { runRecorder } from './run-recorder.js'

/** One outside action, as the Log records it: the action, its target, and success, failure or uncertain. */
export type ActionRecord = Parameters<LogHandle['action']['verified']>[0]
/** One command that finished, as the Log records it: the command, its target, its result and the error kind when there is one. */
export type CommandRecord = Parameters<LogHandle['command']['completed']>[0]
/** One forge write the gate checked or made: the action and its target. */
export type ForgeRecord = Parameters<LogHandle['forge']['validated']>[0]
/** One forge write the gate refused: the action, its target and why. */
export type ForgeRefusalRecord = Parameters<LogHandle['forge']['refused']>[0]

/** Where a record belongs when the process works for more than one task: the task a task tool acts on. */
export type RecordScope = { task?: number; runId?: string; title?: string }

let warned = false

/** A Log that cannot be written gives one warning on stderr, never a different result for what it observes. */
function warnOnce(error: unknown): void {
  if (warned) return
  warned = true
  try {
    process.stderr.write(`vinaya: a record could not be written to the Log — ${String(error)}\n`)
  } catch {
    // A warning that cannot be written is not a failure of what it reports.
  }
}

/**
 * Runs one write through the process's own run handle and returns what it gives; recording off, or any failure to
 * write, ends quietly or with the one warning and gives `undefined`.
 */
function through<T>(scope: RecordScope | undefined, write: (log: LogHandle) => T): T | undefined {
  try {
    const handle = runRecorder().handle(
      scope?.runId,
      undefined,
      scope?.task === undefined ? undefined : String(scope.task),
      scope?.title
    )
    return handle === undefined ? undefined : write(handle)
  } catch (error) {
    warnOnce(error)
    return undefined
  }
}

/** One person the harness asks, as the Log records it: the kind, a key naming the question, why, the decision asked for and how to answer. */
export type PersonAskedRecord = Parameters<LogHandle['person']['asked']>[0]
/** One person's answer: the kind, the question's span id, the answer and who gave it. */
export type PersonAnsweredRecord = Parameters<LogHandle['person']['answered']>[0]

/** One person's judgement of a finding, as the Log records it: the finding, what was judged, the value, who and why. */
export type FindingJudgedRecord = Parameters<LogHandle['finding']['judged']>[0]
/** One stored proposal, as the Log records it: the whole proposal without its decisions. */
export type ProposalStoredRecord = Parameters<LogHandle['proposal']['stored']>[0]
/** One decision on a proposal, as the Log records it: the proposal's id, the decision, who, why and the date. */
export type ProposalDecidedRecord = Parameters<LogHandle['proposal']['decided']>[0]

/** Writes one outside action's final outcome. */
export function writeAction(record: ActionRecord, scope?: RecordScope): void {
  through(scope, (log) => log.action.verified(record))
}

/** Writes one command that finished. */
export function writeCommand(record: CommandRecord, scope?: RecordScope): void {
  through(scope, (log) => log.command.completed(record))
}

/** Writes a forge write the gate checked and found sound. */
export function writeForgeValidated(record: ForgeRecord, scope?: RecordScope): void {
  through(scope, (log) => log.forge.validated(record))
}

/** Writes a forge write the gate refused, with why as a short code. */
export function writeForgeRefused(record: ForgeRefusalRecord, scope?: RecordScope): void {
  through(scope, (log) => log.forge.refused(record))
}

/** Writes a forge write that was made. */
export function writeForgeWritten(record: ForgeRecord, scope?: RecordScope): void {
  through(scope, (log) => log.forge.written(record))
}

/** Writes a person being asked; the question stays open in the run's local copy until a process answers it. */
export function writePersonAsked(record: PersonAskedRecord, scope?: RecordScope): void {
  through(scope, (log) => log.person.asked(record))
}

/** Writes a person's answer, from whichever process resolves the question; the Log finds the question in the run's local copy. */
export function writePersonAnswered(record: PersonAnsweredRecord, scope?: RecordScope): void {
  through(scope, (log) => log.person.answered(record))
}

/** Writes a person's judgement of a finding, its texts whole. Returns the record's event id, or `undefined` when none was written. */
export function writeFindingJudged(record: FindingJudgedRecord, scope?: RecordScope): string | undefined {
  return through(scope, (log) => log.finding.judged(record))
}

/** Writes a proposal whole, without its decisions. Returns the record's event id, or `undefined` when none was written. */
export function writeProposalStored(record: ProposalStoredRecord, scope?: RecordScope): string | undefined {
  return through(scope, (log) => log.proposal.stored(record))
}

/** Writes a decision on a proposal, its texts whole. Returns the record's event id, or `undefined` when none was written. */
export function writeProposalDecided(record: ProposalDecidedRecord, scope?: RecordScope): string | undefined {
  return through(scope, (log) => log.proposal.decided(record))
}

/** The task a record of the Advisor belongs to, and the paused run when its caller knows it. */
export type AdviceScope = RecordScope & { task: number }

type AdviceHandle = LogHandle['advice']
/** One record of the Advisor as its caller gives it: the task's Issue comes from the scope. */
export type AdviceAskedRecord = Omit<Parameters<AdviceHandle['asked']>[0], 'issue'>
export type AdviceNotAskedRecord = Omit<Parameters<AdviceHandle['notAsked']>[0], 'issue'>
export type AdviceAnsweredRecord = Omit<Parameters<AdviceHandle['answered']>[0], 'issue'>
export type AdviceCheckedRecord = Omit<Parameters<AdviceHandle['checked']>[0], 'issue'>
export type AdviceDecidedRecord = Omit<Parameters<AdviceHandle['decided']>[0], 'issue'>

/** Writes that the Advisor was asked about a pause. */
export function writeAdviceAsked(record: AdviceAskedRecord, scope: AdviceScope): void {
  through(scope, (log) => log.advice.asked({ ...record, issue: scope.task }))
}

/** Writes that the Advisor was not asked about a pause. */
export function writeAdviceNotAsked(record: AdviceNotAskedRecord, scope: AdviceScope): void {
  through(scope, (log) => log.advice.notAsked({ ...record, issue: scope.task }))
}

/** Writes how the Advisor's answer ended. */
export function writeAdviceAnswered(record: AdviceAnsweredRecord, scope: AdviceScope): void {
  through(scope, (log) => log.advice.answered({ ...record, issue: scope.task }))
}

/** Writes what the check of the Advisor's answer found. */
export function writeAdviceChecked(record: AdviceCheckedRecord, scope: AdviceScope): void {
  through(scope, (log) => log.advice.checked({ ...record, issue: scope.task }))
}

/** Writes what was done with an advice. */
export function writeAdviceDecided(record: AdviceDecidedRecord, scope: AdviceScope): void {
  through(scope, (log) => log.advice.decided({ ...record, issue: scope.task }))
}
