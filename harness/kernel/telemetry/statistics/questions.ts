/**
 * The map of statistics questions over run summaries
 * (`harness/kernel/telemetry/statistics.md`, "The questions"): one entry per
 * question, under its number. Numbers and titles are read from the earlier
 * map (`../questions/index.ts`), so the two maps keep one wording. A question
 * added later is one more entry.
 */

import { QUESTIONS } from '../questions'
import {
  changeSizeBands,
  completionByModel,
  confidenceComparison,
  timeByRun,
  usageByUnitAndSeat
} from './answers-recorded'
import type { RunSummary } from './summary'

export type StatisticsQuestion<Answer> = {
  /** The question's number; `null` for the confidence comparison, which the ten do not number. */
  readonly number: number | null
  readonly title: string
  /** A pure function over run summaries: no I/O, no clock. */
  readonly run: (summaries: readonly RunSummary[]) => Answer
}

export const STATISTICS_QUESTIONS = {
  q1: { number: QUESTIONS.q1.number, title: QUESTIONS.q1.title, run: completionByModel },
  q3: { number: QUESTIONS.q3.number, title: QUESTIONS.q3.title, run: usageByUnitAndSeat },
  q4: { number: QUESTIONS.q4.number, title: QUESTIONS.q4.title, run: timeByRun },
  q10: { number: QUESTIONS.q10.number, title: QUESTIONS.q10.title, run: changeSizeBands },
  confidence: { number: QUESTIONS.confidence.number, title: QUESTIONS.confidence.title, run: confidenceComparison }
} satisfies Record<`q${number}` | 'confidence', StatisticsQuestion<unknown>>

export type StatisticsQuestionId = keyof typeof STATISTICS_QUESTIONS
