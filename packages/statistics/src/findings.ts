/**
 * What the Findings and Proposals endpoints answer, and the Brain's addresses of them. The Brain and the public site share
 * the screens drawn from these, so this file imports types only and nothing that needs Node. Every text inside an answer is data a record or an
 * investigation held, never markup.
 */

import type {
  Finding,
  FindingCost,
  FindingsCoverage,
  FindingsResult,
  FindingsThresholds
} from '@harness/kernel/telemetry/findings/findings.ts'
import type { ValidValue } from '@harness/kernel/telemetry/findings/judgements.ts'
import type { FindingState, HistoryEntry, LinkedTask } from '@harness/kernel/telemetry/findings/state.ts'
import type { FindingCause, FindingStatus } from '@harness/kernel/telemetry/findings/status.ts'
import type { Proposal } from '@harness/workflow/tools/council/store.ts'

export const FINDINGS_ROUTE = '/api/findings'
export const PROPOSALS_ROUTE = '/api/proposals'

export const FINDINGS_PERIODS = ['7d', '30d', 'all'] as const
export type FindingsPeriodName = (typeof FINDINGS_PERIODS)[number]

export type { Finding, FindingCause, FindingCost, FindingStatus, FindingsThresholds, Proposal }
export type { HistoryEntry, LinkedTask }

/** Why a source was not read, in fixed words: never an error's text, a folder or an address. */
export type NotReadReason =
  | 'not reached'
  | 'the read credential is not set'
  | 'the read credential was refused'
  | 'the server answered with an error'
  | 'the store could not be written'
  | 'the configuration is unreadable or turns the Log off'
  | 'the configuration cannot be read'
  | 'the folder cannot be listed'

export type SourceState = {
  readonly source: 'local-copy' | 'log-server' | 'proposals'
  readonly state: 'read' | 'not-read'
  readonly reason?: NotReadReason
}

export type ProposalDecisionState = 'open' | 'accepted' | 'dismissed'

/** A stored proposal as a finding names it. */
export type FindingProposal = {
  readonly id: string
  readonly date: string
  readonly decision: ProposalDecisionState
  readonly established: boolean
}

export type FindingAnswer = Finding & {
  /** `null` when the proposals could not be read. */
  readonly status: FindingStatus | null
  readonly statusWords: string
  /** From the newest stored proposal; absent from a server that reads no proposals. */
  readonly cause?: FindingCause
  /** The stored proposals of this finding, newest first. */
  readonly proposals: readonly FindingProposal[]
  /*
   * What people judged and what later runs showed. All are absent from a server that reads no judgements. When the
   * stored judgements cannot be read, `valid` and the state's name are `unknown` and the two lists are `null`.
   */
  /** The newest mark of real or noise; `null` when nobody judged it. */
  readonly valid?: ValidValue | 'unknown' | null
  /** Judged over every recorded run, whatever the period. */
  readonly state?: FindingState | { readonly name: 'unknown'; readonly words: string }
  readonly linkedTasks?: readonly LinkedTask[] | null
  /** Oldest first. */
  readonly history?: readonly HistoryEntry[] | null
  /** `false` when a stored proposal could not be read, so the history may lack an investigation. */
  readonly investigationsRead?: boolean
}

export type FindingsAnswer = {
  readonly repository: string
  /** When the server finished reading the runs these figures come from. */
  readonly readAt: string
  readonly period: {
    readonly name: FindingsPeriodName
    /** The first and last start the period covers; both `null` for all runs, or when no run recorded a start. */
    readonly from: string | null
    readonly to: string | null
    readonly unknownStartExcluded: number
  }
  readonly status: FindingsResult['status']
  readonly runsRead: number
  readonly runsKept: number
  /** Present when fewer runs are kept than the recurring counts need. */
  readonly tooFew: { readonly runsKept: number; readonly minRuns: number; readonly missing: number } | null
  readonly thresholds: FindingsThresholds
  /** Per evidence field, the kept runs that lack it. */
  readonly unknown: FindingsCoverage['unknown']
  readonly security: FindingsResult['security']
  readonly refusals: FindingsResult['refusals']
  readonly findings: readonly FindingAnswer[]
  readonly sources: readonly SourceState[]
  /** Proposal files that could not be read; `null` when the proposals are unknown. */
  readonly unreadableProposals: number | null
}

/** In the order the list answers them: waiting for a decision, found no cause, decided. */
export const PROPOSAL_GROUPS = ['waiting', 'no-cause', 'decided'] as const
export type ProposalGroup = (typeof PROPOSAL_GROUPS)[number]

export type ProposalRow = FindingProposal & {
  readonly group: ProposalGroup
  readonly finding: Pick<Finding, 'kind' | 'key' | 'detail' | 'count'>
  readonly cause: string | null
  readonly causeKind: Proposal['kind']
  readonly change: Proposal['change']
  readonly expectedEffect: string | null
  readonly missingEvidence: string | null
  readonly agent: string
  readonly model: string | null
  /** The decision that counts, the last one; `null` while open. */
  readonly decided: Proposal['decisions'][number] | null
}

export type ProposalsAnswer = {
  readonly repository: string
  /** `null` when the proposals are unknown: an empty list would say there are none. */
  readonly proposals: readonly ProposalRow[] | null
  readonly sources: readonly SourceState[]
  readonly unreadableProposals: number | null
}

export type ProposalAnswer = {
  readonly repository: string
  readonly proposal: Proposal & { readonly group: ProposalGroup; readonly decision: ProposalDecisionState }
  readonly sources: readonly SourceState[]
  readonly unreadableProposals: number
}
