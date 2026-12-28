import type { ServerResponse } from 'node:http'
import { computeFindings } from '@harness/kernel/telemetry/findings/findings.ts'
import { findingStatus, statusWords } from '@harness/kernel/telemetry/findings/status.ts'
import { thresholdsOf } from '@harness/kernel/telemetry/findings-live.ts'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary.ts'
import { findingId, proposalStatus, readStoredProposals } from '@harness/workflow/tools/council/store.ts'
import { filtersFromParams } from '@vinaya/statistics'
import {
  FINDINGS_PERIODS,
  type FindingProposal,
  type FindingsAnswer,
  type FindingsPeriodName,
  PROPOSAL_GROUPS,
  type Proposal,
  type ProposalAnswer,
  type ProposalGroup,
  type ProposalRow,
  type ProposalsAnswer,
  type SourceState
} from '../../lib/findings/types.ts'
import { chosenRepository } from '../../lib/scope.ts'
import type { RouteHandler } from '../host.ts'
import { type FindingsPlace, repositoryWireId, type StudioRepository } from '../repositories.ts'
import type { StatisticsService } from '../statistics/service.ts'

/**
 * The Findings and Proposals routes. The findings are computed from the read Statistics shares, by the same function
 * and limits the `vinaya findings` command uses. The proposals are files of the repository's runtime folder on this
 * machine. A repository is chosen as Statistics chooses it. Only `GET` is answered, and no answer holds a folder, a
 * server address, an error's text or a credential. The host's session, Host and Origin checks run before both.
 */

export type FindingsRouteDeps = {
  statistics: StatisticsService
  repositories: readonly StudioRepository[]
  /** The repository's runtime folder and findings limits; `null` when its configuration cannot be read. */
  placeOf: (repository: StudioRepository) => FindingsPlace | null
}

const DAY_MS = 86_400_000

function answerJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

type Stored = {
  /** Newest first; `null` when the proposals are unknown. */
  proposals: Proposal[] | null
  unreadable: number | null
  source: SourceState
}

function storedProposals(place: FindingsPlace | null): Stored {
  const unknown = (reason: SourceState['reason']): Stored => ({
    proposals: null,
    unreadable: null,
    source: { source: 'proposals', state: 'not-read', reason }
  })
  if (place === null) return unknown('the configuration cannot be read')
  try {
    const { proposals, unreadable } = readStoredProposals(place.runtimeDir)
    return { proposals, unreadable: unreadable.length, source: { source: 'proposals', state: 'read' } }
  } catch {
    return unknown('the folder cannot be listed')
  }
}

const rowOf = (proposal: Proposal): FindingProposal => ({
  id: proposal.id,
  date: proposal.date,
  decision: proposalStatus(proposal),
  established: proposal.established
})

function groupOf(proposal: Proposal): ProposalGroup {
  if (proposalStatus(proposal) !== 'open') return 'decided'
  return proposal.established ? 'waiting' : 'no-cause'
}

function listRow(proposal: Proposal): ProposalRow {
  const { kind, key, detail, count } = proposal.finding
  return {
    ...rowOf(proposal),
    group: groupOf(proposal),
    finding: { kind, key, detail, count },
    cause: proposal.cause,
    causeKind: proposal.kind,
    change: proposal.change,
    expectedEffect: proposal.expectedEffect,
    missingEvidence: proposal.missingEvidence,
    agent: proposal.agent,
    model: proposal.model,
    decided: proposal.decisions.at(-1) ?? null
  }
}

const startOf = (run: RunSummary): number => (run.startedAt.known ? Date.parse(run.startedAt.value) : Number.NaN)

/** The newest run start, which the seven and the thirty days both end at; `null` when no run recorded one. */
function newestStart(summaries: readonly RunSummary[]): number | null {
  let newest: number | null = null
  for (const run of summaries) {
    const at = startOf(run)
    if (Number.isFinite(at) && (newest === null || at > newest)) newest = at
  }
  return newest
}

const periodName = (value: string | null): FindingsPeriodName => FINDINGS_PERIODS.find((p) => p === value) ?? '7d'

/** A request the route answers, with the repository it names; `null` when it was already answered with a refusal. */
function chosen(
  deps: FindingsRouteDeps,
  req: Parameters<RouteHandler>[0],
  res: ServerResponse
): { query: URLSearchParams; repository: StudioRepository; id: string } | null {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET')
    answerJson(res, 405, { error: 'only GET is answered' })
    return null
  }
  const query = new URL(req.url ?? '/', 'http://studio.invalid').searchParams
  const named = filtersFromParams({ repository: query.get('repository') })
  const id = chosenRepository(deps.statistics.repositories(), named.repository)
  const repository = deps.repositories.find((r) => repositoryWireId(r) === id)
  if (id === null || repository === undefined) {
    answerJson(res, 404, { error: 'no repository in this launch' })
    return null
  }
  return { query, repository, id }
}

export function createFindingsRoute(deps: FindingsRouteDeps): RouteHandler {
  return async (req, res) => {
    const request = chosen(deps, req, res)
    if (request === null) return
    const read = await deps.statistics.read(request.id)
    if (read === null) {
      answerJson(res, 404, { error: 'no repository in this launch' })
      return
    }
    const place = deps.placeOf(request.repository)
    const name = periodName(request.query.get('period'))
    const newest = newestStart(read.summaries)
    const thresholds = thresholdsOf(place?.findings)
    // The thirty days are the command's `--since`; seven days is its default, and all runs its `--all`.
    const since = name === '30d' && newest !== null ? new Date(newest - 30 * DAY_MS).toISOString() : null
    const result = computeFindings(
      read.summaries,
      since === null ? {} : { from: since },
      thresholds,
      name !== 'all' && since === null,
      read.starts
    )
    const stored = storedProposals(place)
    const logServerRead = read.states.some((s) => s.source === 'log-server' && s.state === 'read')
    const ofFinding = new Map<string, Proposal[]>()
    for (const proposal of stored.proposals ?? []) {
      const key = findingId(proposal.finding.kind, proposal.finding.key)
      ofFinding.set(key, [...(ofFinding.get(key) ?? []), proposal])
    }
    const { runsKept } = result.coverage
    const answer: FindingsAnswer = {
      repository: request.id,
      readAt: new Date(read.readAt).toISOString(),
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
      findings: result.findings.map((finding) => {
        const proposals = (ofFinding.get(findingId(finding.kind, finding.key)) ?? []).map(rowOf)
        const status = stored.proposals === null ? null : findingStatus(proposals[0])
        return { ...finding, status, statusWords: statusWords(status, logServerRead), proposals }
      }),
      sources: [...read.states, stored.source],
      unreadableProposals: stored.unreadable
    }
    answerJson(res, 200, answer)
  }
}

export function createProposalsRoute(deps: FindingsRouteDeps): RouteHandler {
  return (req, res) => {
    const request = chosen(deps, req, res)
    if (request === null) return
    const stored = storedProposals(deps.placeOf(request.repository))
    const id = request.query.get('id')
    if (id === null) {
      const rows = stored.proposals?.map(listRow) ?? null
      // The sort is stable, so each group keeps the store's order, newest first.
      rows?.sort((a, b) => PROPOSAL_GROUPS.indexOf(a.group) - PROPOSAL_GROUPS.indexOf(b.group))
      const answer: ProposalsAnswer = {
        repository: request.id,
        proposals: rows,
        sources: [stored.source],
        unreadableProposals: stored.unreadable
      }
      answerJson(res, 200, answer)
      return
    }
    // The id is only compared with the ids the store read: a request never names a path.
    const proposal = stored.proposals?.find((p) => p.id === id)
    if (stored.proposals === null || stored.unreadable === null) {
      answerJson(res, 503, { error: 'the proposals could not be read', sources: [stored.source] })
      return
    }
    if (proposal === undefined) {
      answerJson(res, 404, { error: 'no such proposal' })
      return
    }
    const answer: ProposalAnswer = {
      repository: request.id,
      proposal: { ...proposal, group: groupOf(proposal), decision: proposalStatus(proposal) },
      sources: [stored.source],
      unreadableProposals: stored.unreadable
    }
    answerJson(res, 200, answer)
  }
}
