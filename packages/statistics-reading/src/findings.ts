import { computeFindings, type FindingsThresholds } from '@harness/kernel/telemetry/findings/findings'
import type { StartFact } from '@harness/kernel/telemetry/statistics/store'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import type { FindingsAnswer, FindingsPeriodName } from '@vinaya/statistics'

/** The figures of a findings answer that come from the runs alone; the server adds the sources and what it stores. */
export type FindingsOfRuns = Omit<
  FindingsAnswer,
  'repository' | 'readAt' | 'findings' | 'sources' | 'unreadableProposals'
> & {
  readonly findings: ReturnType<typeof computeFindings>['findings']
}

const DAY_MS = 86_400_000

/** The newest run start, which the seven and the thirty days both end at; `null` when no run recorded one. */
function newestStart(summaries: readonly RunSummary[]): number | null {
  let newest: number | null = null
  for (const run of summaries) {
    const at = run.startedAt.known ? Date.parse(run.startedAt.value) : Number.NaN
    if (Number.isFinite(at) && (newest === null || at > newest)) newest = at
  }
  return newest
}

/** The findings of `name`'s period over `summaries`, by the function and the limits `vinaya findings` uses. */
export function findingsOfRuns(
  summaries: readonly RunSummary[],
  name: FindingsPeriodName,
  thresholds: FindingsThresholds,
  starts: readonly StartFact[] = []
): FindingsOfRuns {
  const newest = newestStart(summaries)
  // The thirty days are the command's `--since`; seven days is its default, and all runs its `--all`.
  const since = name === '30d' && newest !== null ? new Date(newest - 30 * DAY_MS).toISOString() : null
  const result = computeFindings(
    summaries,
    since === null ? {} : { from: since },
    thresholds,
    name !== 'all' && since === null,
    starts
  )
  const { runsKept } = result.coverage
  return {
    period: {
      name,
      from: result.period.from,
      to: name === 'all' || newest === null ? null : new Date(newest).toISOString(),
      unknownStartExcluded: result.period.unknownStartExcluded
    },
    status: result.status,
    runsRead: result.coverage.runsRead,
    runsKept,
    tooFew:
      runsKept < thresholds.minRuns
        ? { runsKept, minRuns: thresholds.minRuns, missing: thresholds.minRuns - runsKept }
        : null,
    thresholds,
    unknown: result.coverage.unknown,
    security: result.security,
    refusals: result.refusals,
    findings: result.findings
  }
}
