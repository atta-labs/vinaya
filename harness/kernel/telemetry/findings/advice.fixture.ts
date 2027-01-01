/** Made-up questions to the Advisor, as a run summary holds them, for the tests of the findings about it. */

import { type AdviceQuestion, type AdviceSession, type Figure, known, unknown } from '../statistics/summary'

const figure = (value: string | null): Figure<string> => (value === null ? unknown('not recorded') : known(value))

const session = (recorded: boolean): AdviceSession => ({
  recorded,
  agent: unknown('not recorded'),
  model: unknown('not recorded'),
  durationMs: unknown('not recorded'),
  inputTokens: unknown('not recorded'),
  outputTokens: unknown('not recorded'),
  cacheReadTokens: unknown('not recorded')
})

let keys = 0

/** One question asked; `null` leaves that record out. */
export const askedQuestion = (
  answer: string | null,
  check: string | null = null,
  decision: string | null = null
): AdviceQuestion => ({
  round: 1,
  key: `q${keys++}`,
  asked: true,
  notAskedReason: unknown('the Advisor was asked'),
  answer: figure(answer),
  check: figure(check),
  decision: figure(decision),
  advisor: session(answer !== null),
  checker: session(check !== null)
})

export const notAskedQuestion = (reason: string | null): AdviceQuestion => ({
  round: 1,
  key: `q${keys++}`,
  asked: false,
  notAskedReason: figure(reason),
  answer: unknown('the Advisor was not asked'),
  check: unknown('the Advisor was not asked'),
  decision: unknown('the Advisor was not asked'),
  advisor: session(false),
  checker: session(false)
})
