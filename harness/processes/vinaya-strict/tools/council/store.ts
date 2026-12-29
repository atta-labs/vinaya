/**
 * The proposals an investigation keeps, and the decisions taken on them.
 *
 * One proposal is one file under the repository's runtime folder, outside the repository, replaced whole and
 * atomically when a decision is added. Two investigations of one finding store two proposals: a proposal's id is
 * its own, never the finding's. A decision is `accepted` or `dismissed`, with a name, a reason and the date;
 * earlier decisions are kept and the last one counts. A proposal with none reads as `open`.
 *
 * The statistics store holds the records of proposals and decisions, this machine's and those collected from the Log.
 * A reader joins the two by id (`readAllProposals`).
 *
 * Beside the proposals' folder, and never in it, are the record of the investigations `vinaya council next` started
 * and the lock that lets only one of those commands run.
 */

import { randomBytes } from 'node:crypto'
import { linkSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureRunDir } from '@harness/kernel/run-paths'
import type { Finding, FindingsCoverage } from '@harness/kernel/telemetry/findings/findings'
import { createStatisticsStore, type FindingRecord } from '@harness/kernel/telemetry/statistics/store'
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

const proposalIdsOf = (names: readonly string[]): string[] =>
  names
    .filter((n) => n.endsWith('.json'))
    .map((n) => n.slice(0, -'.json'.length))
    .filter((id) => PROPOSAL_ID.test(id))
    .sort()

/** The ids of the stored proposals, oldest first. */
export function listProposalIds(runtimeDir: string): string[] {
  try {
    return proposalIdsOf(readdirSync(proposalsFolder(runtimeDir)))
  } catch {
    return []
  }
}

/**
 * Every stored proposal that can be read, newest first, with the ids of the files that cannot. A folder that does not
 * exist holds none; one that exists and cannot be listed is an error, so it is never taken for an empty one.
 */
export function readStoredProposals(runtimeDir: string): { proposals: Proposal[]; unreadable: string[] } {
  let names: string[]
  try {
    names = readdirSync(proposalsFolder(runtimeDir))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    names = []
  }
  const proposals: Proposal[] = []
  const unreadable: string[] = []
  // Ids sort by time, so the reversed list is newest first.
  for (const id of proposalIdsOf(names).reverse()) {
    try {
      proposals.push(readProposal(runtimeDir, id))
    } catch {
      unreadable.push(id)
    }
  }
  return { proposals, unreadable }
}

/** A decision as one string: two records or files that hold the same one give the same string. */
export const decisionId = (proposalId: string, { decision, name, date }: ProposalDecision): string =>
  JSON.stringify([proposalId, decision, name, date])

/** Proposals newest first, and the ids of those that are held but cannot be read. */
export type JoinedProposals = { proposals: Proposal[]; unreadable: string[] }

const newestFirst = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0)

/**
 * The proposals of the files and of the store's records, joined by id: each appears once, with the decisions of both,
 * each once. The file's text is taken when there is one, since a record's text is redacted on its way to the Log. A
 * decision on a proposal that neither holds belongs to none.
 */
export function joinProposals(files: JoinedProposals, records: readonly FindingRecord[]): JoinedProposals {
  const held = new Map(files.proposals.map((proposal) => [proposal.id, proposal]))
  const unreadable = new Set(files.unreadable)
  for (const record of records) {
    if (record.record !== 'proposal' || held.has(record.proposalId)) continue
    const parsed = ProposalSchema.safeParse({ ...record.proposal, decisions: [] })
    if (parsed.success && parsed.data.id === record.proposalId) {
      held.set(record.proposalId, parsed.data)
      unreadable.delete(record.proposalId)
    } else unreadable.add(record.proposalId)
  }
  const seen = new Set([...held.values()].flatMap((p) => p.decisions.map((d) => decisionId(p.id, d))))
  const added = new Map<string, ProposalDecision[]>()
  for (const record of records) {
    if (record.record !== 'decision' || !held.has(record.proposalId)) continue
    const { decision, name, reason, date } = record
    const parsed = DecisionSchema.safeParse({ decision, name, reason, date })
    if (!parsed.success || seen.has(decisionId(record.proposalId, parsed.data))) continue
    seen.add(decisionId(record.proposalId, parsed.data))
    added.set(record.proposalId, [...(added.get(record.proposalId) ?? []), parsed.data])
  }
  for (const [id, decisions] of added) {
    const proposal = held.get(id) as Proposal
    // The last decision counts, so they are put in the order they were taken.
    const all = [...proposal.decisions, ...decisions].sort((a, b) => newestFirst(b.date, a.date))
    held.set(id, { ...proposal, decisions: all })
  }
  return {
    proposals: [...held.values()].sort((a, b) => newestFirst(a.id, b.id)),
    unreadable: [...unreadable].sort(newestFirst)
  }
}

/** The store's records of findings; a store that cannot be read is an error that says so, never an empty one. */
export async function readStoreRecords(storeDir: string): Promise<FindingRecord[]> {
  try {
    return await createStatisticsStore(storeDir).findingRecords()
  } catch (error) {
    throw new Error(
      `the statistics store could not be read — ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/** Every proposal of the files under `runtimeDir` and of the store in `storeDir`, joined. */
export async function readAllProposals(runtimeDir: string, storeDir: string): Promise<JoinedProposals> {
  return joinProposals(readStoredProposals(runtimeDir), await readStoreRecords(storeDir))
}

/** The newest stored proposal of a finding: its id, its decision and what it says of the cause. */
export type NewestProposal = {
  id: string
  decision: ProposalStatus
  established: boolean
  cause: string | null
  missingEvidence: string | null
}

/** The newest proposal of each finding, with how many held proposals could not be read. */
export type NewestProposals = Map<string, NewestProposal> & { readonly unreadable: number }

/**
 * The newest proposal of each finding, by `findingId`, from the files and the store; one that cannot be read is left
 * out and counted in `unreadable`. A folder or a store that exists and cannot be listed is an error.
 */
export async function newestProposals(runtimeDir: string, storeDir: string): Promise<NewestProposals> {
  const newest = new Map<string, NewestProposal>()
  const { proposals, unreadable } = await readAllProposals(runtimeDir, storeDir)
  for (const proposal of proposals) {
    const key = findingId(proposal.finding.kind, proposal.finding.key)
    if (newest.has(key)) continue
    const { id, established, cause, missingEvidence } = proposal
    newest.set(key, { id, decision: proposalStatus(proposal), established, cause, missingEvidence })
  }
  return Object.assign(newest, { unreadable: unreadable.length })
}

/** When the newest proposal of each finding was stored, by `findingId`; a proposal that cannot be read is left out. */
export async function newestProposalTimes(runtimeDir: string, storeDir: string): Promise<Map<string, number>> {
  const newest = new Map<string, number>()
  for (const { finding, date } of (await readAllProposals(runtimeDir, storeDir)).proposals) {
    const at = Date.parse(date)
    const key = findingId(finding.kind, finding.key)
    if (Number.isFinite(at) && at > (newest.get(key) ?? Number.NEGATIVE_INFINITY)) newest.set(key, at)
  }
  return newest
}

/** One finding by its kind and key, as one string. */
export const findingId = (kind: string, key: string): string => `${kind}\u0000${key}`

// ── The record of automatic starts ──────────────────────────────────────────

/** Beside the proposals' folder, never in it. */
const STARTS_FILE = 'council-starts.json'
/** Starts older than this say nothing to the daily limit or to the seven days a finding is counted over. */
const STARTS_KEPT_MS = 8 * 86_400_000

const StartSchema = z
  .object({
    /** When the command began to read the records for this start. */
    at: z.string().datetime(),
    kind: z.string().min(1),
    key: z.string().min(1),
    /** `started` until the investigation ends, and for good when its process was killed. */
    outcome: z.string().min(1)
  })
  .strict()

export type Start = z.infer<typeof StartSchema>

/** Every recorded start, oldest first; none when no record was written. A record that cannot be read is an error. */
export function readStarts(runtimeDir: string): Start[] {
  let text: string
  try {
    text = readFileSync(join(runtimeDir, STARTS_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  try {
    return z.array(StartSchema).parse(JSON.parse(text))
  } catch {
    throw new Error(`the record of starts ${join(runtimeDir, STARTS_FILE)} is not valid, so no limit can be told`)
  }
}

function writeStarts(runtimeDir: string, starts: readonly Start[]): void {
  ensureRunDir(runtimeDir, runtimeDir)
  const file = join(runtimeDir, STARTS_FILE)
  const staging = `${file}.${process.pid}.tmp`
  writeFileSync(staging, `${JSON.stringify(starts, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(staging, file)
}

/** Adds one start, dropping the old ones; the newest of the earlier ones is always kept. */
export function recordStart(runtimeDir: string, start: Start): void {
  const earlier = readStarts(runtimeDir)
  const since = Date.parse(start.at) - STARTS_KEPT_MS
  const kept = earlier.filter((s, i) => i === earlier.length - 1 || Date.parse(s.at) > since)
  writeStarts(runtimeDir, [...kept, StartSchema.parse(start)])
}

/** Writes what came of the start recorded at `at` for `key`. */
export function recordStartOutcome(runtimeDir: string, at: string, key: string, outcome: string): void {
  writeStarts(
    runtimeDir,
    readStarts(runtimeDir).map((s) => (s.at === at && s.key === key ? { ...s, outcome } : s))
  )
}

// ── The lock of the automatic start ─────────────────────────────────────────

/** A process as the lock names it: its id and, when it can be read, the time it started. */
export type LockOwner = { pid: number; startedAt: string | null }

export type LockProcesses = {
  self: () => LockOwner
  /** Whether the process that wrote `owner` still runs. */
  alive: (owner: LockOwner) => boolean
}

const LOCK_FOLDER = 'council-lock'
const LOCK_NAME = /^([0-9]+)\.json$/

const lockNumbers = (folder: string): number[] =>
  readdirSync(folder)
    .flatMap((name) => {
      const match = LOCK_NAME.exec(name)
      return match ? [Number(match[1])] : []
    })
    .sort((a, b) => a - b)

/** The owner a lock file names; `null` when it was released or cannot be read. */
function lockOwner(file: string): LockOwner | null {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as Partial<LockOwner>
    if (typeof value.pid !== 'number') return null
    return { pid: value.pid, startedAt: typeof value.startedAt === 'string' ? value.startedAt : null }
  } catch {
    return null
  }
}

/**
 * Takes the lock and returns the function that releases it, or `null` while a running process holds it. The lock is
 * the file with the highest number: a new holder creates the next number, which only one process can, so a lock whose
 * process is gone is taken over without any file being removed under another holder. A release empties the file.
 */
export function takeStartLock(runtimeDir: string, processes: LockProcesses): (() => void) | null {
  const folder = join(runtimeDir, LOCK_FOLDER)
  ensureRunDir(folder, runtimeDir)
  const file = (n: number): string => join(folder, `${n}.json`)
  const top = lockNumbers(folder).at(-1) ?? 0
  const holder = top === 0 ? null : lockOwner(file(top))
  if (holder !== null && processes.alive(holder)) return null

  const mine = top + 1
  const staging = join(folder, `${process.pid}-${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(staging, `${JSON.stringify(processes.self())}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    // A link never replaces a file, and the file it makes is already whole.
    linkSync(staging, file(mine))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null
    throw error
  } finally {
    rmSync(staging, { force: true })
  }
  if ((lockNumbers(folder).at(-1) ?? 0) > mine) {
    rmSync(file(mine), { force: true })
    return null
  }
  for (const n of lockNumbers(folder)) if (n < mine) rmSync(file(n), { force: true })
  return () => writeFileSync(file(mine), '{}\n', { encoding: 'utf8', mode: 0o600 })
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
