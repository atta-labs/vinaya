import type { StatisticsAnswerId } from './picture'

/**
 * How a page lays its answers out: the view, the kind of work, the topic on show and the answer picked in the list. None
 * of it changes what is read from the Log, so a change here never asks for a new picture.
 */

export const STATISTICS_VIEWS = ['overview', 'line', 'list'] as const
export type StatisticsView = (typeof STATISTICS_VIEWS)[number]

export const STATISTICS_KINDS = ['loop', 'vibe'] as const
export type StatisticsKind = (typeof STATISTICS_KINDS)[number]

export type StatisticsGroup = {
  readonly id: string
  readonly title: string
  readonly line: string
  readonly answers: readonly StatisticsAnswerId[]
}

/** The answers by what they ask about. */
export const STATISTICS_TOPICS: readonly StatisticsGroup[] = [
  { id: 'outcome', title: 'Outcome', line: 'Do runs finish, and in how many rounds?', answers: ['q1', 'q10', 'q9'] },
  { id: 'reviews', title: 'Reviews', line: 'What do the reviewers send back?', answers: ['q2', 'confidence', 'q8'] },
  { id: 'checks', title: 'Checks', line: 'What do the checks catch?', answers: ['q6', 'q5', 'q7'] },
  { id: 'time', title: 'Time and cost', line: 'What does a finished task take?', answers: ['q4', 'q3'] }
]

/** The answers by the step of a round they tell about, in the order a change passes the steps. */
export const STATISTICS_STATIONS: readonly StatisticsGroup[] = [
  { id: 'agents', title: 'Agents', line: 'They write the change', answers: ['q4', 'q3', 'q9'] },
  { id: 'checks', title: 'Checks', line: 'They run on every round', answers: ['q6', 'q5', 'q7'] },
  { id: 'reviewers', title: 'Reviewers', line: 'They approve or send it back', answers: ['q2', 'confidence', 'q8'] },
  { id: 'green', title: 'Green', line: 'The run is done', answers: ['q1', 'q10'] }
]

export type StatisticsShown = {
  readonly view: StatisticsView
  readonly kind: StatisticsKind
  /** The one topic shown; `null` shows every topic. */
  readonly topic: string | null
  /** The answer or card open beside the list; `null` opens the first one. */
  readonly picked: string | null
}

export const DEFAULT_STATISTICS_SHOWN: StatisticsShown = { view: 'overview', kind: 'loop', topic: null, picked: null }

/** The page-address search parameters that keep how the answers are laid out. */
export const STATISTICS_SHOWN_PARAMS = ['view', 'kind', 'topic', 'question'] as const

export function shownFromParams(get: (name: string) => string | null): StatisticsShown {
  const view = STATISTICS_VIEWS.find((each) => each === get('view')) ?? DEFAULT_STATISTICS_SHOWN.view
  const kind = STATISTICS_KINDS.find((each) => each === get('kind')) ?? DEFAULT_STATISTICS_SHOWN.kind
  const topic = STATISTICS_TOPICS.find((each) => each.id === get('topic'))?.id ?? null
  return { view, kind, topic, picked: get('question') || null }
}

/** The search parameters that carry `shown`, leaving out each one still at its default. */
export function paramsFromShown({ view, kind, topic, picked }: StatisticsShown): Record<string, string> {
  const params: Record<string, string> = {}
  if (view !== DEFAULT_STATISTICS_SHOWN.view) params.view = view
  if (kind !== DEFAULT_STATISTICS_SHOWN.kind) params.kind = kind
  if (topic) params.topic = topic
  if (picked) params.question = picked
  return params
}
