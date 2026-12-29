import type { ServerResponse } from 'node:http'
import { findingCause, findingStatus, statusWords } from '@harness/kernel/telemetry/findings/status.ts'
import { thresholdsOf } from '@harness/kernel/telemetry/findings-live.ts'
import { statisticsStoreDir } from '@harness/kernel/telemetry/statistics/store.ts'
import { findingId, proposalStatus, readAllProposals } from '@harness/workflow/tools/council/store.ts'
import { filtersFromParams } from '@vinaya/statistics'
import { findingsOfRuns } from '@vinaya/statistics-reading'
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
} from '@vinaya/statistics'
import { chosenRepository } from '../../lib/scope.ts'
import type { RouteHandler } from '../host.ts'
import { type FindingsPlace, repositoryWireId, type BrainRepository } from '../repositories.ts'
import type { StatisticsService } from '../statistics/service.ts'

/**
 * The Findings and Proposals routes. The findings are computed from the read Statistics shares, by the same function
 * and limits the `vinaya findings` command uses. The proposals and their ids come from the files of the repository's
 * runtime folder and the records of its statistics store, joined by id. A repository is chosen as Statistics chooses it. Only `GET` is answered, and no answer holds a folder, a
 * server address, an error's text or a credential. The host's session, Host and Origin checks run before both.
 */

export type FindingsRouteDeps = {
  statistics: StatisticsService
  repositories: readonly BrainRepository[]
  /** The repository's runtime folder and findings limits; `null` when its configuration cannot be read. */
  placeOf: (repository: BrainRepository) => FindingsPlace | null
}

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

async function storedProposals(place: FindingsPlace | null): Promise<Stored> {
  const unknown = (reason: SourceState['reason']): Stored => ({
    proposals: null,
    unreadable: null,
    source: { source: 'proposals', state: 'not-read', reason }
  })
  if (place === null) return unknown('the configuration cannot be read')
  try {
    const { proposals, unreadable } = await readAllProposals(place.runtimeDir, statisticsStoreDir(place.runtimeDir))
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

const periodName = (value: string | null): FindingsPeriodName => FINDINGS_PERIODS.find((p) => p === value) ?? '7d'

/** A request the route answers, with the repository it names; `null` when it was already answered with a refusal. */
function chosen(
  deps: FindingsRouteDeps,
  req: Parameters<RouteHandler>[0],
  res: ServerResponse
): { query: URLSearchParams; repository: BrainRepository; id: string } | null {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET')
    answerJson(res, 405, { error: 'only GET is answered' })
    return null
  }
  const query = new URL(req.url ?? '/', 'http://brain.invalid').searchParams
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
    const computed = findingsOfRuns(read.summaries, name, thresholdsOf(place?.findings), read.starts)
    const stored = await storedProposals(place)
    const ofFinding = new Map<string, Proposal[]>()
    for (const proposal of stored.proposals ?? []) {
      const key = findingId(proposal.finding.kind, proposal.finding.key)
      ofFinding.set(key, [...(ofFinding.get(key) ?? []), proposal])
    }
    const answer: FindingsAnswer = {
      repository: request.id,
      readAt: new Date(read.readAt).toISOString(),
      ...computed,
      findings: computed.findings.map((finding) => {
        const held = ofFinding.get(findingId(finding.kind, finding.key)) ?? []
        const proposals = held.map(rowOf)
        const status = stored.proposals === null ? null : findingStatus(proposals[0])
        const cause = findingCause(held[0], stored.unreadable === 0)
        return { ...finding, status, statusWords: statusWords(status), cause, proposals }
      }),
      sources: [...read.states, stored.source],
      unreadableProposals: stored.unreadable
    }
    answerJson(res, 200, answer)
  }
}

export function createProposalsRoute(deps: FindingsRouteDeps): RouteHandler {
  return async (req, res) => {
    const request = chosen(deps, req, res)
    if (request === null) return
    // The read Statistics shares collects the records other machines wrote into the store. When it fails, what the
    // store already holds is still answered.
    await deps.statistics.read(request.id).catch(() => null)
    const stored = await storedProposals(deps.placeOf(request.repository))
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
