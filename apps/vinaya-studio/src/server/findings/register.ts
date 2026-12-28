import { FINDINGS_ROUTE, PROPOSALS_ROUTE } from '../../lib/findings/types.ts'
import type { StudioComposition } from '../host.ts'
import { findingsPlaceOf } from '../repositories.ts'
import type { StatisticsService } from '../statistics/service.ts'
import { createFindingsRoute, createProposalsRoute } from './route.ts'

/**
 * Registers the Findings and Proposals routes on the host, so its access checks run before them. `statistics` is the
 * service the Statistics route reads through: one read of the Log serves both while it is kept.
 */
export function registerFindings(
  composition: Pick<StudioComposition, 'route' | 'repositories'>,
  statistics: StatisticsService
): void {
  const deps = {
    statistics,
    repositories: composition.repositories,
    placeOf: (repository: (typeof composition.repositories)[number]) => findingsPlaceOf(repository)
  }
  composition.route(FINDINGS_ROUTE, createFindingsRoute(deps))
  composition.route(PROPOSALS_ROUTE, createProposalsRoute(deps))
}
