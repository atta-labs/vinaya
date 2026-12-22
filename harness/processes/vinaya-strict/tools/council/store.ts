/**
 * The proposals an investigation keeps, and the decisions taken on them.
 *
 * One proposal is one file under the repository's runtime folder, outside the repository, replaced whole and
 * atomically when a decision is added. Two investigations of one finding store two proposals: a proposal's id is
 * its own, never the finding's. A decision is `accepted` or `dismissed`, with a name, a reason and the date;
 * earlier decisions are kept and the last one counts. A proposal with none reads as `open`.
 */

import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureRunDir } from '@harness/kernel/run-paths'
import type { Finding, FindingsCoverage } from '@harness/kernel/telemetry/findings/findings'
import { z } from 'zod/v4'
import { CAUSE_KINDS, CHANGE_TYPES, CITATION_KINDS } from './answer'

export const PROPOSAL_SCHEMA_VERSION = 1
export const DECISIONS = ['accepted', 'dismissed'] as const
export type DecisionKind = (typeof DECISIONS)[number]
export type ProposalStatus = DecisionKind | 'open'

const PROPOSALS_FOLDER = 'council'
const PROPOSAL_ID = /^[0-9]{8}T[0-9]{9}Z-[0-9a-f]{8}$/

const DecisionSchema = z
  .object({
    decision: z.enum(DECISIONS),
    name: z.string().min(1),
    reason: z.string().min(1),
    date: z.string().min(1)
  })
  .strict()

const CitationSchema = z
  .object({
    kind: z.enum(CITATION_KINDS),
    runId: z.string().min(1).nullable(),
    recordId: z.string().min(1).nullable(),
    path: z.string().min(1).nullable(),
    lineStart: z.number().int().min(1).nullable(),
    lineEnd: z.number().int().min(1).nullable(),
    shows: z.string().min(1)
  })
  .strict()

const RunReadSchema = z
  .object({
    runId: z.string().min(1),
    startedAt: z.string().min(1).nullable(),
    records: z.number().int().min(0)
  })
  .strict()

/** The finding and its coverage are kept as they were: any plain object, read back whole. */
const plainObject = <T>() =>
  z.custom<T>((value) => typeof value === 'object' && value !== null && !Array.isArray(value))

export const ProposalSchema = z
  .object({
    schemaVersion: z.literal(PROPOSAL_SCHEMA_VERSION),
    id: z.string().regex(PROPOSAL_ID),
    finding: plainObject<Finding>(),
    coverage: plainObject<FindingsCoverage>(),
    runs: z
      .object({
        /** How many runs stand behind the finding. */
        behind: z.number().int().min(0),
        /** The runs whose records were handed over, newest first. */
        read: z.array(RunReadSchema),
        /** The newest runs whose records could not be read. */
        unreadable: z.array(z.string().min(1))
      })
      .strict(),
    established: z.boolean(),
    cause: z.string().min(1).nullable(),
    kind: z.enum(CAUSE_KINDS).nullable(),
    change: z
      .object({ type: z.enum(CHANGE_TYPES), description: z.string().min(1) })
      .strict()
      .nullable(),
    expectedEffect: z.string().min(1).nullable(),
    missingEvidence: z.string().min(1).nullable(),
    against: z.array(z.string().min(1)),
    citations: z.array(CitationSchema),
    agent: z.string().min(1),
    model: z.string().min(1).nullable(),
    commit: z.string().min(1),
    date: z.string().min(1),
    decisions: z.array(DecisionSchema)
  })
  .strict()

export type Proposal = z.infer<typeof ProposalSchema>
export type ProposalDecision = z.infer<typeof DecisionSchema>
/** What an investigation hands the store: a proposal before it has an id or a decision. */
export type NewProposal = Omit<Proposal, 'schemaVersion' | 'id' | 'decisions'>

/** The folder holding the proposals under `runtimeDir`. */
export function proposalsFolder(runtimeDir: string): string {
  return join(runtimeDir, PROPOSALS_FOLDER)
}

function proposalPath(runtimeDir: string, id: string): string {
  if (!PROPOSAL_ID.test(id)) throw new Error(`${JSON.stringify(id)} is not a proposal id`)
  return join(proposalsFolder(runtimeDir), `${id}.json`)
}

/** A new id: the time to the millisecond, then random characters, so two proposals never share one. */
function newProposalId(date: Date): string {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace('.', '')
  return `${stamp}-${randomBytes(4).toString('hex')}`
}

function writeWhole(runtimeDir: string, proposal: Proposal): void {
  const file = proposalPath(runtimeDir, proposal.id)
  ensureRunDir(proposalsFolder(runtimeDir), runtimeDir)
  const staging = `${file}.${process.pid}.tmp`
  writeFileSync(staging, `${JSON.stringify(proposal, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(staging, file)
}

/** Stores a proposal as its own file, with no decision, and returns it. */
export function storeProposal(runtimeDir: string, input: NewProposal, now: Date = new Date()): Proposal {
  const proposal: Proposal = {
    schemaVersion: PROPOSAL_SCHEMA_VERSION,
    id: newProposalId(now),
    ...input,
    decisions: []
  }
  writeWhole(runtimeDir, ProposalSchema.parse(proposal))
  return proposal
}

/** The stored proposal; a file that is missing or not a valid proposal is an error. */
export function readProposal(runtimeDir: string, id: string): Proposal {
  const text = readFileSync(proposalPath(runtimeDir, id), 'utf8')
  const parsed = ProposalSchema.safeParse(JSON.parse(text))
  if (!parsed.success) {
    throw new Error(`the stored proposal ${id} is not valid (${parsed.error.issues[0]?.message ?? 'unreadable'})`)
  }
  return parsed.data
}

/** The ids of the stored proposals, oldest first. */
export function listProposalIds(runtimeDir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(proposalsFolder(runtimeDir))
  } catch {
    return []
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .map((n) => n.slice(0, -'.json'.length))
    .filter((id) => PROPOSAL_ID.test(id))
    .sort()
}

/** The proposal's status: its last decision, or `open` when it has none. */
export function proposalStatus(proposal: Pick<Proposal, 'decisions'>): ProposalStatus {
  return proposal.decisions.at(-1)?.decision ?? 'open'
}

/** Adds one decision after the earlier ones, which are kept; the last one counts. Returns the proposal as stored. */
export function decideProposal(runtimeDir: string, id: string, decision: ProposalDecision): Proposal {
  const checked = DecisionSchema.parse(decision)
  const current = readProposal(runtimeDir, id)
  const next: Proposal = { ...current, decisions: [...current.decisions, checked] }
  writeWhole(runtimeDir, next)
  return next
}
