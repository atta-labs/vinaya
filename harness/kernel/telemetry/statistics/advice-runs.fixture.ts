/**
 * The questions of three runs, with every answer outcome, check outcome, not-asked reason and decision, for the tests
 * of the Advisor's answer and of its words: one fixture, so both count the same questions.
 */

import { type AdviceQuestion, type AdviceSession, type Figure, known, unknown } from './summary'

const figure = <T>(value: T | null): Figure<T> => (value === null ? unknown('not recorded') : known(value))

const session = (
  agent: string | null,
  model: string | null,
  figures: readonly [number, number, number, number] | null
): AdviceSession => ({
  recorded: true,
  agent: figure(agent),
  model: figure(model),
  durationMs: figure(figures?.[0] ?? null),
  inputTokens: figure(figures?.[1] ?? null),
  outputTokens: figure(figures?.[2] ?? null),
  cacheReadTokens: figure(figures?.[3] ?? null)
})

const none: AdviceSession = { ...session(null, null, null), recorded: false }
const advisor = session('claude', 'opus', [60_000, 1000, 200, 500])
const checker = session('codex', 'gpt', [30_000, 400, 100, 0])

/** One asked question; `null` leaves that record out. */
const asked = (
  key: string,
  answer: string | null,
  check: string | null = null,
  decision: string | null = null,
  checkSession: AdviceSession = checker
): AdviceQuestion => ({
  round: 1,
  key,
  asked: true,
  notAskedReason: unknown('the Advisor was asked'),
  answer: figure(answer),
  check: figure(check),
  decision: figure(decision),
  advisor: answer === null ? none : advisor,
  checker: check === null ? none : checkSession
})

const notAsked = (key: string, reason: string | null): AdviceQuestion => ({
  round: 1,
  key,
  asked: false,
  notAskedReason: figure(reason),
  answer: unknown('the Advisor was not asked'),
  check: unknown('the Advisor was not asked'),
  decision: unknown('the Advisor was not asked'),
  advisor: none,
  checker: none
})

export const ADVICE_RUNS: Readonly<Record<'a' | 'b' | 'c', readonly AdviceQuestion[]>> = {
  a: [asked('q1', 'ruling', 'holds', 'posted'), asked('q2', 'ruling', 'holds'), notAsked('q3', 'daily_limit')],
  b: [
    asked('q4', 'ruling', 'holds', 'posted_changed'),
    asked('q5', 'ruling', 'holds', 'other_ruling'),
    asked('q6', 'ruling', 'holds', 'accepted'),
    asked('q7', 'ruling', 'holds', 'dismissed'),
    notAsked('q8', null)
  ],
  c: [
    asked('q9', 'person'),
    asked('q10', 'refused'),
    asked('q11', 'no_answer'),
    asked('q12', 'ruling', 'wrong'),
    asked('q13', 'ruling', 'not_proven'),
    asked('q14', 'ruling', 'unchecked', null, session(null, null, null)),
    asked('q15', null)
  ]
}
