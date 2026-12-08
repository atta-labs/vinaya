import { DEFAULT_STATISTICS_FILTERS, type StatisticsProcess } from '@vinaya/statistics'

/**
 * Studio never mixes repositories or workflows: every screen shows one repository and one workflow. These are the
 * rules that pick them, shared by the header's scope menu, Mission Control's list and the Statistics endpoint, so they
 * always agree on what a page shows.
 */

/**
 * The repository a page shows: `named` when the launch has it, else the first of `repositories` by `owner/repo`;
 * `null` only while no repository is known yet.
 */
export function chosenRepository(repositories: readonly string[], named: string | null): string | null {
  if (named !== null && repositories.includes(named)) return named
  return [...repositories].sort()[0] ?? null
}

/** The workflow a page shows: `named` when it names one, else Vinaya strict. */
export function chosenWorkflow(named: StatisticsProcess | null): StatisticsProcess {
  return named ?? DEFAULT_STATISTICS_FILTERS.process
}
