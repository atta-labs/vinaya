import answers from './demo-answers.json'
import type { StatisticsFilters } from './filters'
import type { StatisticsAnswerDetail, StatisticsAnswerId, StatisticsPicture } from './picture'

/**
 * The demo's Statistics: the real answers to a made-up Log. The Log holds the runs the Mission Control mock plays
 * (`MOCK_RUNS` in `@vinaya/mission-control`) and the weeks of finished runs before them; it was written with the Log
 * SDK, read by the harness's collector and answered by the Brain's own translation, so nothing here is a figure anyone
 * typed. A landing page shows it beside the Mission Control mock, and the two agree. `demo-answers.json` is generated
 * by the Brain's `scripts/demo-statistics.ts`: run that again when the mock's runs change.
 */

type Shown = Omit<Extract<StatisticsPicture, { kind: 'answers' }>, 'filters'>

const PICTURES = answers.pictures as unknown as Readonly<Record<string, Shown | undefined>>
/** The questions the fixed answers hold: all but the one they were taken without. */
type Held = Exclude<StatisticsAnswerId, 'advisor'>

const DETAILS = answers.details as unknown as Readonly<Partial<Record<StatisticsAnswerId, StatisticsAnswerDetail>>>

/** The demo's picture under `filters`, always of `atta-labs/vinaya`, the repository the Mission Control mock names. */
export function demoStatisticsPicture(filters: StatisticsFilters): StatisticsPicture {
  const shown = PICTURES[`${filters.period}|${filters.process}`] ?? (PICTURES['30d|vinaya-strict'] as Shown)
  return { ...shown, filters: { ...filters, repository: 'atta-labs/vinaya' } }
}

/**
 * Every answer opened, over the last 30 days of Vinaya strict runs, with the first runs behind each row. `null` for a
 * question the fixed answers were taken without.
 */
export function demoStatisticsDetail(id: Held): StatisticsAnswerDetail
export function demoStatisticsDetail(id: StatisticsAnswerId): StatisticsAnswerDetail | null
export function demoStatisticsDetail(id: StatisticsAnswerId): StatisticsAnswerDetail | null {
  return DETAILS[id] ?? null
}
