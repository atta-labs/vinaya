/**
 * The map of statistics questions over run summaries
 * (`harness/kernel/telemetry/statistics.md`, "The questions"): one entry per
 * question, under its number. Numbers and titles are read from the earlier
 * map (`../questions/index.ts`), so the two maps keep one wording. A question
 * added later is one more entry.
 */

import { QUESTIONS } from '../questions'
import {
  advisorUse,
  changeSizeBands,
  completionByModel,
  confidenceComparison,
  timeByRun,
  usageByUnitAndSeat
} from './answers-recorded'
import {
  catchesAndEscapes,
  checkOutcomes,
  changedResults,
  outcomesByInstructionVersion,
  repeatStops,
  strictnessBySeat
} from './answers-partial'
import type { RunSummary } from './summary'

export type StatisticsQuestion<Answer> = {
  /** The question's number; `null` for the confidence comparison and the Advisor's, which the ten do not number. */
  readonly number: number | null
  readonly title: string
  /** A pure function over run summaries: no I/O, no clock. */
  readonly run: (summaries: readonly RunSummary[]) => Answer
}

export const STATISTICS_QUESTIONS = {
  q1: { number: QUESTIONS.q1.number, title: QUESTIONS.q1.title, run: completionByModel },
  q2: { number: QUESTIONS.q2.number, title: QUESTIONS.q2.title, run: strictnessBySeat },
  q3: { number: QUESTIONS.q3.number, title: QUESTIONS.q3.title, run: usageByUnitAndSeat },
  q4: { number: QUESTIONS.q4.number, title: QUESTIONS.q4.title, run: timeByRun },
  q5: { number: QUESTIONS.q5.number, title: QUESTIONS.q5.title, run: catchesAndEscapes },
  q6: { number: QUESTIONS.q6.number, title: QUESTIONS.q6.title, run: checkOutcomes },
  q7: { number: QUESTIONS.q7.number, title: 'Which checks fail, then pass on the same code?', run: changedResults },
  q8: { number: QUESTIONS.q8.number, title: 'Which runs stop on a finding that was not fixed?', run: repeatStops },
  q9: { number: QUESTIONS.q9.number, title: QUESTIONS.q9.title, run: outcomesByInstructionVersion },
  q10: { number: QUESTIONS.q10.number, title: QUESTIONS.q10.title, run: changeSizeBands },
  confidence: { number: QUESTIONS.confidence.number, title: QUESTIONS.confidence.title, run: confidenceComparison },
  advisor: { number: null, title: 'Does the Advisor help?', run: advisorUse }
} satisfies Record<`q${number}` | 'confidence' | 'advisor', StatisticsQuestion<unknown>>

export type StatisticsQuestionId = keyof typeof STATISTICS_QUESTIONS

/** The workflow a summary stored before the field existed is counted under. */
export const UNRECORDED_WORKFLOW = 'unrecorded'

/** Run summaries grouped by workflow, in name order; a summary with none is under `unrecorded`. */
export function groupByWorkflow(summaries: readonly RunSummary[]): Map<string, RunSummary[]> {
  const groups = new Map<string, RunSummary[]>()
  for (const summary of summaries) {
    const name = summary.workflow ?? UNRECORDED_WORKFLOW
    groups.set(name, [...(groups.get(name) ?? []), summary])
  }
  return new Map([...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}
