/**
 * What a statistics picture was built for: one repository, a period of run start times, and one process (the
 * workflow the runs belong to). Repositories and workflows are never mixed: the repository is the header's choice; the
 * period and the process are the board's own.
 */

export const STATISTICS_PERIODS = ['7d', '30d', '90d', 'all'] as const
export type StatisticsPeriod = (typeof STATISTICS_PERIODS)[number]

export const STATISTICS_PERIOD_LABELS: Record<StatisticsPeriod, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  all: 'All time'
}

/** How far back each period reaches, in milliseconds; `null` reaches every run. */
export const STATISTICS_PERIOD_SPAN_MS: Record<StatisticsPeriod, number | null> = {
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  '90d': 90 * 86_400_000,
  all: null
}

export const STATISTICS_PROCESSES = ['vinaya-strict', 'superpowers', 'gsd'] as const
export type StatisticsProcess = (typeof STATISTICS_PROCESSES)[number]

export const STATISTICS_PROCESS_LABELS: Record<StatisticsProcess, string> = {
  'vinaya-strict': 'Vinaya strict',
  superpowers: 'Superpowers',
  gsd: 'GSD'
}

export type StatisticsFilters = {
  /** The chosen repository's `owner/repo`; `null` until a reader names the one it read. */
  readonly repository: string | null
  readonly period: StatisticsPeriod
  readonly process: StatisticsProcess
  /** The one project whose runs are counted; absent or `null` is "All projects", which keeps every run. */
  readonly project?: string | null
}

export const DEFAULT_STATISTICS_FILTERS: StatisticsFilters = {
  repository: null,
  period: '30d',
  process: 'vinaya-strict'
}

/** How many runs each process holds in one repository and period: what the process chips show beside each name. */
export type StatisticsProcessRuns = Readonly<Record<StatisticsProcess, number>>

/** The page-address search parameters that keep the board's own filters. */
export const STATISTICS_PERIOD_PARAM = 'period'
export const STATISTICS_PROCESS_PARAM = 'process'
export const STATISTICS_PROJECT_PARAM = 'project'

function isPeriod(value: string | null | undefined): value is StatisticsPeriod {
  return value !== null && value !== undefined && (STATISTICS_PERIODS as readonly string[]).includes(value)
}

function isProcess(value: string | null | undefined): value is StatisticsProcess {
  return value !== null && value !== undefined && (STATISTICS_PROCESSES as readonly string[]).includes(value)
}

/** Whether `value` names a process. */
export function isStatisticsProcess(value: string | null | undefined): value is StatisticsProcess {
  return isProcess(value)
}

/** The filters a page address names; an unknown or missing value falls back to the default. */
export function filtersFromParams(params: {
  repository?: string | null
  period?: string | null
  process?: string | null
  project?: string | null
}): StatisticsFilters {
  return {
    repository: params.repository ? params.repository : null,
    period: isPeriod(params.period) ? params.period : DEFAULT_STATISTICS_FILTERS.period,
    process: isProcess(params.process) ? params.process : DEFAULT_STATISTICS_FILTERS.process,
    ...(params.project ? { project: params.project } : {})
  }
}

/** The search parameters that carry `filters`, leaving out each one still at its default. */
export function paramsFromFilters(filters: StatisticsFilters): Record<string, string> {
  const params: Record<string, string> = {}
  if (filters.repository) params.repository = filters.repository
  if (filters.period !== DEFAULT_STATISTICS_FILTERS.period) params[STATISTICS_PERIOD_PARAM] = filters.period
  if (filters.process !== DEFAULT_STATISTICS_FILTERS.process) params[STATISTICS_PROCESS_PARAM] = filters.process
  if (filters.project) params[STATISTICS_PROJECT_PARAM] = filters.project
  return params
}
