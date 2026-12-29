/**
 * The review coordinator: the rules that make a plan review count.
 *
 * A review counts only if it ran, ran on the exact plan, and ends. Those are
 * rules, so the harness holds them — neither the Planner nor the reviewer does.
 * The coordinator starts a round only on a draft checked as a whole at its
 * current fingerprint, runs one fresh round, validates the answer, derives the
 * verdict and stores the result with the draft's own state on this machine.
 *
 * What is stored survives a revision, a resubmission and a new chat, because it
 * lives in a file keyed by the tranche, never in a session:
 *
 * - the rounds spent, each with the fingerprint it judged, the hash of the
 *   parts it judged, its validated answer and its verdict. The count of rounds
 *   is the length of that list. A round's approval holds for its exact
 *   fingerprint and for any edit that leaves the judged parts unchanged, or
 *   changes among them only `Conflicts-with` edges
 *   (`draftJudgedHashOutsideConflicts`); any other change to a judged part
 *   makes it stale. A round that did not approve holds only for its exact
 *   fingerprint. Neither resets the count.
 * - every finding the reviewer made, `open` until a later round's valid
 *   confirmation with evidence resolves it, or a `note`, which never blocks.
 * - the Principal's decisions after review stopped for lack of progress, each
 *   for one fingerprint.
 * - the approvals, each for one exact fingerprint: the Principal's, and the
 *   configuration's (`planning.autoApprove`), marked as such with the round it
 *   rests on. Publication needs the reviewer's approval to hold for the current
 *   draft and one of the two approvals of its current fingerprint.
 *
 * Review stops when the limit's number of rounds in a row brought no progress,
 * never after a number of rounds in all (`reviewProgress`).
 *
 * A later round judges only what is left to judge: each finding still open, the
 * tasks whose text changed since the last round, and the tasks related to those
 * by a dependency or a conflict, in either direction — except for a task whose
 * only change is inside its `## Documentation` section, which no related task
 * reads, so it is judged alone. A task that did not change and was approved
 * keeps its approval, and so does one whose only judged change is to its
 * `Conflicts-with` edges, although a later round counts it as changed.
 */

import { createHash } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { ensureRunDir, runPath } from '@harness/kernel/run-paths'
import { label } from '../task-contract/forge/labels'
import type { DraftCheckReport } from '../plan-draft/check'
import { type DraftTask, draftFingerprint, type PlanDraft, resolveDraftEdges } from '../plan-draft/draft'
import { takePlanLock } from '../plan-draft/store'
import {
  type OpenFindingBrief,
  PLAN_REVIEW_AGENTS,
  type PlanReviewAgent,
  type PlanNoReviewReason,
  type PlanRoundOutcome,
  type RoundLauncher,
  runPlanReviewRound,
  type PlanUsageLimit
} from './launch'
import { bodyOutsideDocumentation, issueJudgedPartsHash, issueJudgedPartsHashOutsideConflicts } from './record'
import { type PlanReview, type PlanReviewScope, type PlanVerdict, StoredPlanReviewSchema } from './result'
import { z } from 'zod/v4'

export const REVIEW_STATE_SCHEMA_VERSION = 1
const STATE_FILE = 'review.json'
const CHECK_FILE = 'draft-check.json'

export const DECISION_CHOICES = ['allow_one_more', 'stop'] as const
export type DecisionChoice = (typeof DECISION_CHOICES)[number]

// --- stored state -----------------------------------------------------------------

const StoredFindingSchema = z
  .object({
    /** Given by the harness when the finding is stored; a confirmation names it. */
    id: z.string().min(1),
    round: z.number().int().min(1),
    question: z.number().int().min(1).max(6),
    task: z.number().int().min(1).nullable(),
    /** `open` and `resolved` are blocking findings; a `note` never blocks. */
    state: z.enum(['open', 'resolved', 'note']),
    resolution: z.string().min(1),
    /** Only a person can resolve it; absent on a finding that needs none and on one stored before the marker. */
    needsPerson: z.boolean().optional(),
    evidence: z.array(z.unknown()),
    /** The round whose valid confirmation resolved it. */
    resolvedInRound: z.number().int().min(1).nullable()
  })
  .strict()

const RoundSchema = z
  .object({
    round: z.number().int().min(1),
    fingerprint: z.string().min(1),
    agent: z.enum(PLAN_REVIEW_AGENTS),
    /** `null` for the first round, which judges the whole draft. */
    scope: z
      .object({ tasks: z.array(z.number().int()), openFindings: z.array(z.string()) })
      .strict()
      .nullable(),
    review: StoredPlanReviewSchema,
    verdict: z.enum(['approved', 'not_approved']),
    /** Tasks with no blocking finding open and a judgment (this round's or a carried one) of their current text. */
    approvedTasks: z.array(z.number().int()),
    /** The text fingerprint of each task as this round saw it, by task number. */
    taskHashes: z.record(z.string(), z.string()),
    /**
     * The fingerprint of each task's text outside its `## Documentation`
     * section, by task number. Absent in a round stored before rounds carried
     * it: a later round then brings in the related tasks of every changed task.
     */
    taskHashesOutsideDocumentation: z.record(z.string(), z.string()).optional(),
    /**
     * The hash of the parts of the whole draft the review judges
     * (`draftJudgedHash`). Absent in a round stored before rounds carried it:
     * such a round's approval then holds only for its exact fingerprint.
     */
    judgedHash: z.string().min(1).optional(),
    /** The hash of the parts of each task the review judges (`taskJudgedHash`), by task number; absent like `judgedHash`. */
    judgedTaskHashes: z.record(z.string(), z.string()).optional(),
    /**
     * `judgedHash` and `judgedTaskHashes` with the `Conflicts-with` edges left
     * out. Absent in a round stored before conflict edges were left out: a
     * change to an edge then ends its approval.
     */
    judgedHashOutsideConflicts: z.string().min(1).optional(),
    judgedTaskHashesOutsideConflicts: z.record(z.string(), z.string()).optional()
  })
  .strict()

const DecisionSchema = z
  .object({
    fingerprint: z.string().min(1),
    choice: z.enum(DECISION_CHOICES),
    /** The rounds spent when the decision was recorded. */
    afterRounds: z.number().int().min(0)
  })
  .strict()

const ApprovalSchema = z
  .object({
    fingerprint: z.string().min(1),
    /** The rounds spent when the approval was recorded; none for a vibe draft, which no round judges. */
    afterRounds: z.number().int().min(0),
    /** Present on an approval the configuration gave; an approval without it is the Principal's. */
    by: z.literal('configuration').optional(),
    /** The review round a configuration's approval rests on. */
    round: z.number().int().min(1).optional()
  })
  .strict()

const ReviewStateSchema = z
  .object({
    schemaVersion: z.literal(REVIEW_STATE_SCHEMA_VERSION),
    tranche: z.string().min(1),
    rounds: z.array(RoundSchema),
    findings: z.array(StoredFindingSchema),
    decisions: z.array(DecisionSchema),
    /** Absent in a state stored before approvals existed: it reads as none given, never as invalid. */
    approvals: z.array(ApprovalSchema).default([])
  })
  .strict()

export type StoredFinding = z.infer<typeof StoredFindingSchema>
export type RoundRecord = z.infer<typeof RoundSchema>
export type ReviewDecision = z.infer<typeof DecisionSchema>
export type PrincipalApproval = z.infer<typeof ApprovalSchema>
export type ReviewState = z.infer<typeof ReviewStateSchema>

export const emptyReviewState = (tranche: string): ReviewState => ({
  schemaVersion: REVIEW_STATE_SCHEMA_VERSION,
  tranche,
  rounds: [],
  findings: [],
  decisions: [],
  approvals: []
})

/** The one file holding the review state of `tranche`, beside its draft. */
export function reviewStatePath(runtimeDir: string, tranche: string): string {
  return runPath(runtimeDir, { plan: tranche }, { area: 'task', file: STATE_FILE })
}

/** The stored state of `tranche`; empty when none was stored. A stored file that is not valid state is an error, never an empty state: a reset would hand back spent rounds. */
export function readReviewState(runtimeDir: string, tranche: string): ReviewState {
  let text: string
  try {
    text = readFileSync(reviewStatePath(runtimeDir, tranche), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return emptyReviewState(tranche)
  }
  const parsed = ReviewStateSchema.safeParse(JSON.parse(text))
  if (!parsed.success) {
    throw new Error(
      `the stored review state of "${tranche}" is not valid (${parsed.error.issues[0]?.message ?? 'unreadable'}); it is not reset, because that would forget the rounds spent`
    )
  }
  return parsed.data
}

/** Replaces the stored state whole and atomically. */
export function writeReviewState(runtimeDir: string, state: ReviewState): void {
  const file = reviewStatePath(runtimeDir, state.tranche)
  ensureRunDir(runPath(runtimeDir, { plan: state.tranche }, { area: 'task' }), runtimeDir)
  const staging = `${file}.${process.pid}.tmp`
  writeFileSync(staging, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(staging, file)
}

// --- the whole-draft check, a vibe draft's only gate ---------------------------------

/**
 * A vibe draft: the single-Issue marker, a named head and the `vinaya/vibe`
 * label together. It records a finished change, so no review round judges it;
 * the whole-draft check at its fingerprint stands in for the round.
 */
export function isVibeDraft(draft: PlanDraft): boolean {
  return (
    draft.singleIssue === true &&
    draft.head !== undefined &&
    draft.tasks.length === 1 &&
    (draft.tasks[0]?.labels ?? []).includes(label('vibe'))
  )
}

/** The file holding the fingerprint of `tranche`'s draft that last passed the whole-draft check. */
export function draftCheckPath(runtimeDir: string, tranche: string): string {
  return runPath(runtimeDir, { plan: tranche }, { area: 'task', file: CHECK_FILE })
}

/** Records that the draft of `tranche` passed the whole-draft check at `fingerprint`, replacing an earlier record. */
export function recordDraftCheck(runtimeDir: string, tranche: string, fingerprint: string): void {
  const file = draftCheckPath(runtimeDir, tranche)
  ensureRunDir(runPath(runtimeDir, { plan: tranche }, { area: 'task' }), runtimeDir)
  const staging = `${file}.${process.pid}.tmp`
  writeFileSync(staging, `${JSON.stringify({ fingerprint }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(staging, file)
}

/** The fingerprint that last passed the whole-draft check, or `null` when none was recorded or the file is unreadable. */
export function readDraftCheck(runtimeDir: string, tranche: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(draftCheckPath(runtimeDir, tranche), 'utf8')) as { fingerprint?: unknown }
    return typeof parsed.fingerprint === 'string' ? parsed.fingerprint : null
  } catch {
    return null
  }
}

// --- the rules over state ---------------------------------------------------------

/** What a task's text is, for "did it change": its title, body and labels. The Issue number is a record of publication, not text. */
export function taskHash(task: DraftTask): string {
  const text = JSON.stringify({
    title: task.title.replace(/\r\n?/g, '\n'),
    body: task.body.replace(/\r\n?/g, '\n'),
    labels: [...task.labels].sort()
  })
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** A task's text fingerprint with its `## Documentation` section text left out, read by the Issue write gate's section reader. */
export function taskHashOutsideDocumentation(task: DraftTask): string {
  return taskHash({ ...task, body: bodyOutsideDocumentation(task.body) })
}

/** The hash of the parts of a task the review judges, read from its labels and body as `judgedParts` reads a published Issue. */
export function taskJudgedHash(task: DraftTask): string {
  return issueJudgedPartsHash({ title: task.title, body: task.body, labels: task.labels })
}

/** `taskJudgedHash` with the task's `Conflicts-with` edges left out. */
export function taskJudgedHashOutsideConflicts(task: DraftTask): string {
  return issueJudgedPartsHashOutsideConflicts({ title: task.title, body: task.body, labels: task.labels })
}

/**
 * The hash of the parts of a whole draft the review judges: each task's
 * judged parts by task number, the agreed scope and the document it was read
 * out of, the revision, the head, the review question version, the tranche and the single-Issue marker. An edit
 * that leaves it unchanged — to a task's title, rationale prose, Parts, Check
 * decisions or `## Documentation` section — gives the draft a new fingerprint
 * but nothing new for the review to judge.
 */
export function draftJudgedHash(draft: PlanDraft): string {
  return draftHashOver(draft, taskJudgedHash)
}

/** `draftJudgedHash` with every task's `Conflicts-with` edges left out. */
export function draftJudgedHashOutsideConflicts(draft: PlanDraft): string {
  return draftHashOver(draft, taskJudgedHashOutsideConflicts)
}

function draftHashOver(draft: PlanDraft, hashTask: (task: DraftTask) => string): string {
  const text = JSON.stringify({
    schemaVersion: draft.schemaVersion,
    tranche: draft.tranche,
    revision: draft.revision,
    head: draft.head ?? null,
    reviewQuestionVersion: draft.reviewQuestionVersion,
    singleIssue: draft.singleIssue === true,
    tasks: [...draft.tasks].sort((a, b) => a.number - b.number).map((t) => [t.number, hashTask(t)]),
    scope: [...draft.scope]
      .sort((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0))
      .map((s) => ({
        item: s.item.replace(/\r\n?/g, '\n'),
        disposition:
          s.disposition.kind === 'delivered'
            ? { kind: 'delivered', task: s.disposition.task }
            : { kind: 'left-out', reason: s.disposition.reason.replace(/\r\n?/g, '\n') }
      })),
    // Only when present: a draft with no document keeps the hash its stored rounds recorded.
    ...(draft.scopeDocument === undefined ? {} : { scopeDocument: draft.scopeDocument.replace(/\r\n?/g, '\n') })
  })
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`
}

const hashesOf = (draft: PlanDraft): Record<string, string> =>
  Object.fromEntries(draft.tasks.map((t) => [String(t.number), taskHash(t)]))

const hashesOutsideDocumentationOf = (draft: PlanDraft): Record<string, string> =>
  Object.fromEntries(draft.tasks.map((t) => [String(t.number), taskHashOutsideDocumentation(t)]))

const judgedHashesOf = (draft: PlanDraft): Record<string, string> =>
  Object.fromEntries(draft.tasks.map((t) => [String(t.number), taskJudgedHash(t)]))

const judgedHashesOutsideConflictsOf = (draft: PlanDraft): Record<string, string> =>
  Object.fromEntries(draft.tasks.map((t) => [String(t.number), taskJudgedHashOutsideConflicts(t)]))

/**
 * Whether a round's verdict applies to `draft`: the round judged its exact
 * fingerprint, or it approved and stored a hash of the judged parts, with or
 * without the `Conflicts-with` edges, and that still matches. A round that did
 * not approve applies only to its exact fingerprint, so any change to the plan
 * lets the next round start; so does a round stored before rounds carried
 * either hash.
 */
function roundApplies(round: RoundRecord, draft: PlanDraft, fingerprint: string): boolean {
  if (round.fingerprint === fingerprint) return true
  if (round.verdict !== 'approved') return false
  return (
    (round.judgedHash !== undefined && round.judgedHash === draftJudgedHash(draft)) ||
    (round.judgedHashOutsideConflicts !== undefined &&
      round.judgedHashOutsideConflicts === draftJudgedHashOutsideConflicts(draft))
  )
}

/**
 * The tasks of `round`'s approval that still hold: the task's text is
 * unchanged, or the round stored a hash of its judged parts, with or without
 * the `Conflicts-with` edges, and that still matches.
 */
function heldApprovals(round: RoundRecord | undefined, draft: PlanDraft): Set<number> {
  if (round === undefined) return new Set()
  const now = hashesOf(draft)
  const judged = round.judgedTaskHashes ?? {}
  const nowJudged = round.judgedTaskHashes === undefined ? {} : judgedHashesOf(draft)
  const outside = round.judgedTaskHashesOutsideConflicts ?? {}
  const nowOutside = round.judgedTaskHashesOutsideConflicts === undefined ? {} : judgedHashesOutsideConflictsOf(draft)
  return new Set(
    round.approvedTasks.filter((n) => {
      const key = String(n)
      const recorded = judged[key]
      const recordedOutside = outside[key]
      return (
        round.taskHashes[key] === now[key] ||
        (recorded !== undefined && recorded === nowJudged[key]) ||
        (recordedOutside !== undefined && recordedOutside === nowOutside[key])
      )
    })
  )
}

/**
 * What a round after the first judges: the tasks whose text changed since the
 * last round, and every task related by a `Depends-on` or a `Conflicts-with`
 * edge in either direction, resolved by the draft's own resolution of edges, to
 * one of them that changed outside its `## Documentation` section; and the ids
 * of the findings still open. A task whose only change is inside that section
 * is judged alone, because no related task reads it. A last round that stored
 * no fingerprint outside that section counts every change as one outside it.
 */
export function laterRoundScope(draft: PlanDraft, state: ReviewState): PlanReviewScope & { changed: number[] } {
  const last = state.rounds[state.rounds.length - 1]
  const now = hashesOf(draft)
  const nowOutside = hashesOutsideDocumentationOf(draft)
  const changed = new Set(
    draft.tasks
      .filter((t) => last === undefined || last.taskHashes[String(t.number)] !== now[String(t.number)])
      .map((t) => t.number)
  )
  const reachesRelated = new Set(
    [...changed].filter(
      (n) =>
        last?.taskHashesOutsideDocumentation === undefined ||
        last.taskHashesOutsideDocumentation[String(n)] !== nowOutside[String(n)]
    )
  )
  const known = new Set(draft.tasks.map((t) => t.number))
  const scope = new Set(changed)
  for (const e of resolveDraftEdges(draft)) {
    for (const n of [...e.dependsOnTasks, ...e.conflictsWithTasks]) {
      if (!known.has(n)) continue
      if (reachesRelated.has(e.task)) scope.add(n)
      if (reachesRelated.has(n)) scope.add(e.task)
    }
  }
  return {
    tasks: [...scope].sort((a, b) => a - b),
    openFindings: state.findings.filter((f) => f.state === 'open').map((f) => f.id),
    changed: [...changed].sort((a, b) => a - b)
  }
}

export type ReviewStatus = {
  tranche: string
  /** The fingerprint of the stored draft the status is for. */
  fingerprint: string
  roundsSpent: number
  /**
   * The number of all rounds at which review stops for this fingerprint if none of the next ones makes progress;
   * never under the rounds spent.
   */
  roundsAllowed: number
  /** The rounds in a row without progress at which review stops. */
  roundLimit: number
  /** `true` only when the latest round approved this exact fingerprint, or a draft whose judged parts, `Conflicts-with` edges aside, this draft still has. */
  approved: boolean
  /** The draft is a vibe draft: the whole-draft check gates it, never a review round. */
  vibe: boolean
  /** A vibe draft passed the whole-draft check at this exact fingerprint; always `false` for any other draft. */
  vibeChecked: boolean
  /** The Principal approved this exact fingerprint. It counts for publication only together with `approved`. */
  principalApproved: boolean
  /** The configuration approved this exact fingerprint and the newest round judged it; never counted as the Principal's. */
  configurationApproved: boolean
  /** The review round the configuration's approval of this fingerprint rests on, or `null` when it gave none. */
  configurationRound: number | null
  /** The Principal approved an earlier fingerprint only: that approval does not apply to this draft. */
  principalApprovalStale: boolean
  /**
   * Rounds exist, but the latest one's verdict does not apply to this draft: it judged a different fingerprint and
   * either did not approve it, or the judged parts differ beyond `Conflicts-with` edges.
   */
  stale: boolean
  lastVerdict: PlanVerdict | null
  /** Tasks approved in the latest round whose text, or whose judged parts `Conflicts-with` edges aside, are unchanged since. */
  approvedTasks: number[]
  openFindings: StoredFinding[]
  notes: StoredFinding[]
  resolvedFindings: StoredFinding[]
  stopped: boolean
  /** Review stopped for lack of progress, the draft not approved: only the Principal's decision lets review go on. */
  limitReached: boolean
  /** The next round's scope: absent before the first round, which judges the whole draft. */
  nextScope: (PlanReviewScope & { changed: number[] }) | null
  decisions: ReviewDecision[]
}

/**
 * The progress of the stored rounds since the last approving one, read from the
 * findings as stored. A round's count is the blocking findings open after it; a
 * count lower than every one before it is progress, and so is the first round
 * of all and the first one after an approval. `lowestOpen` is `null` when the
 * next round is such a first one.
 */
export function reviewProgress(state: ReviewState): { lowestOpen: number | null; roundsWithoutProgress: number } {
  let lowestOpen: number | null = null
  let roundsWithoutProgress = 0
  for (const { round, verdict } of state.rounds) {
    if (verdict === 'approved') {
      lowestOpen = null
      roundsWithoutProgress = 0
      continue
    }
    const open = state.findings.filter(
      (f) => f.state !== 'note' && f.round <= round && (f.resolvedInRound === null || f.resolvedInRound > round)
    ).length
    if (lowestOpen === null || open < lowestOpen) {
      lowestOpen = open
      roundsWithoutProgress = 0
    } else {
      roundsWithoutProgress++
    }
  }
  return { lowestOpen, roundsWithoutProgress }
}

export function reviewStatus(
  draft: PlanDraft,
  state: ReviewState,
  roundLimit: number,
  /** The fingerprint that last passed the whole-draft check, when one did. */
  checkedFingerprint: string | null = null
): ReviewStatus {
  const fingerprint = draftFingerprint(draft)
  const vibe = isVibeDraft(draft)
  const last = state.rounds[state.rounds.length - 1]
  const applies = last !== undefined && roundApplies(last, draft, fingerprint)
  const approved = applies && last?.verdict === 'approved'
  const principalApprovals = state.approvals.filter((a) => a.by === undefined)
  const principalApproved = principalApprovals.some((a) => a.fingerprint === fingerprint)
  // The configuration's approval rests on the newest round: a later round that judged another text ends it.
  const configuration =
    last?.fingerprint === fingerprint && last.verdict === 'approved'
      ? state.approvals.find((a) => a.by === 'configuration' && a.fingerprint === fingerprint)
      : undefined
  const stopped = state.decisions.some((d) => d.fingerprint === fingerprint && d.choice === 'stop')
  const allows = state.decisions.filter((d) => d.fingerprint === fingerprint && d.choice === 'allow_one_more')
  const roundsSpent = state.rounds.length
  const { lowestOpen, roundsWithoutProgress } = reviewProgress(state)
  // Before the first round and right after an approval the next round counts as progress, so it is one more.
  const allowedByProgress =
    roundsSpent + Math.max(0, roundLimit - roundsWithoutProgress) + (lowestOpen === null ? 1 : 0)
  // One decision allows exactly one round after the rounds spent when it was given; the
  // newest decision for this fingerprint can only raise the allowance to that.
  const newestAllow = allows[allows.length - 1]
  const roundsAllowed =
    newestAllow === undefined ? allowedByProgress : Math.max(allowedByProgress, newestAllow.afterRounds + 1)
  const held = heldApprovals(last, draft)
  return {
    tranche: draft.tranche,
    fingerprint,
    roundsSpent,
    roundsAllowed,
    roundLimit,
    approved,
    vibe,
    vibeChecked: vibe && checkedFingerprint === fingerprint,
    principalApproved,
    principalApprovalStale: !principalApproved && principalApprovals.length > 0,
    configurationApproved: configuration !== undefined,
    configurationRound: configuration?.round ?? null,
    stale: last !== undefined && !applies,
    lastVerdict: last?.verdict ?? null,
    approvedTasks: (last?.approvedTasks ?? []).filter((n) => held.has(n)),
    openFindings: state.findings.filter((f) => f.state === 'open'),
    notes: state.findings.filter((f) => f.state === 'note'),
    resolvedFindings: state.findings.filter((f) => f.state === 'resolved'),
    stopped,
    limitReached: roundsSpent >= roundsAllowed && !approved && !stopped,
    nextScope: roundsSpent === 0 ? null : laterRoundScope(draft, state),
    decisions: state.decisions
  }
}

/**
 * Applies one validated round to the stored state: confirmations resolve or keep
 * open the findings they name, the round's own findings are stored with fresh ids,
 * and the verdict is derived from what is open afterwards. No answer decides it.
 */
export function applyRound(
  state: ReviewState,
  draft: PlanDraft,
  review: PlanReview,
  agent: PlanReviewAgent,
  scope: PlanReviewScope | null
): { state: ReviewState; record: RoundRecord } {
  const round = state.rounds.length + 1
  const confirmed = new Map(review.confirmations.map((c) => [c.finding, c.status]))
  const findings: StoredFinding[] = state.findings.map((f) =>
    f.state === 'open' && confirmed.get(f.id) === 'resolved' ? { ...f, state: 'resolved', resolvedInRound: round } : f
  )
  for (const [i, f] of review.findings.entries()) {
    findings.push({
      id: `r${round}-f${i + 1}`,
      round,
      question: f.question,
      task: f.task,
      state: f.kind === 'blocking' ? 'open' : 'note',
      resolution: f.resolution,
      ...(f.needsPerson ? { needsPerson: true } : {}),
      evidence: f.evidence,
      resolvedInRound: null
    })
  }
  const open = findings.filter((f) => f.state === 'open')
  const hashes = hashesOf(draft)
  const last = state.rounds[state.rounds.length - 1]
  // A task is judged afresh when it is in scope, or when a finding about it was just confirmed resolved.
  const judged = new Set(scope === null ? draft.tasks.map((t) => t.number) : scope.tasks)
  for (const f of findings) if (f.resolvedInRound === round && f.task !== null) judged.add(f.task)
  const carried = heldApprovals(last, draft)
  const approvedTasks = draft.tasks
    .map((t) => t.number)
    .filter((n) => (judged.has(n) || carried.has(n)) && !open.some((f) => f.task === n))
  const record: RoundRecord = {
    round,
    fingerprint: draftFingerprint(draft),
    agent,
    scope: scope === null ? null : { tasks: [...scope.tasks], openFindings: [...scope.openFindings] },
    review,
    verdict: open.length === 0 ? 'approved' : 'not_approved',
    approvedTasks,
    taskHashes: hashes,
    taskHashesOutsideDocumentation: hashesOutsideDocumentationOf(draft),
    judgedHash: draftJudgedHash(draft),
    judgedTaskHashes: judgedHashesOf(draft),
    judgedHashOutsideConflicts: draftJudgedHashOutsideConflicts(draft),
    judgedTaskHashesOutsideConflicts: judgedHashesOutsideConflictsOf(draft)
  }
  return { state: { ...state, rounds: [...state.rounds, record], findings }, record }
}

// --- which agent reviews ------------------------------------------------------------

/** The agent a review runs on: the Planner's own for `same`, the other vendor for `different`. */
export function resolveReviewerAgent(setting: 'same' | 'different', planner: PlanReviewAgent): PlanReviewAgent {
  if (setting === 'same') return planner
  return planner === 'claude-code' ? 'codex' : 'claude-code'
}

// --- starting a round ---------------------------------------------------------------

/**
 * `busy`: another operation holds the plan, so the refusal says nothing about the plan itself. `usageLimit`: the
 * round produced no review because the reviewing agent reached its usage limit. `lostReview`: a round ran or was
 * to run and produced no review, and why.
 */
export type CoordinatorFinding = {
  check: string
  message: string
  recovery: string
  busy?: true
  usageLimit?: PlanUsageLimit
  lostReview?: PlanNoReviewReason
}

export type StartRefusal = 'no_draft' | 'unchecked' | 'stopped' | 'limit' | 'no_review' | 'draft_changed'

export type StartOutcome =
  | {
      ok: true
      round: number
      fingerprint: string
      agent: PlanReviewAgent
      verdict: PlanVerdict
      /** The findings this round made. */
      findings: StoredFinding[]
      /** Every blocking finding still open after the round. */
      openFindings: StoredFinding[]
      /** Findings this round resolved. */
      resolved: StoredFinding[]
      roundsSpent: number
      roundsAllowed: number
      scope: (PlanReviewScope & { changed: number[] }) | null
    }
  | { ok: false; reason: StartRefusal; findings: CoordinatorFinding[]; status?: ReviewStatus }

export type CoordinatorDeps = {
  runtimeDir: string
  readDraft: (tranche: string) => PlanDraft | null
  /** The whole-draft check; a round starts only when it ran on the current fingerprint and found nothing blocking. */
  check: (draft: PlanDraft) => Promise<DraftCheckReport>
  repoRoot: string
  roundLimit: number
  agent: PlanReviewAgent
  timeoutMs: number
  model?: string
  scratchParent?: string
  /** A fixture launcher stands in for the Engine offline. */
  launch?: RoundLauncher
}

const NO_DRAFT: CoordinatorFinding = {
  check: 'plan-review',
  message: 'no draft is stored for this tranche on this machine',
  recovery: 'Submit the draft with `plan_draft_submit` first.'
}

const describe = (f: StoredFinding): string =>
  `${f.id} (question ${f.question}, ${f.task === null ? 'the plan' : `task ${f.task}`}): ${f.resolution}`

function refuse(reason: StartRefusal, findings: CoordinatorFinding[], status?: ReviewStatus): StartOutcome {
  return { ok: false, reason, findings, ...(status === undefined ? {} : { status }) }
}

/** Starts, runs, validates and stores one review round — or refuses, naming why. */
export async function startPlanReview(deps: CoordinatorDeps, tranche: string): Promise<StartOutcome> {
  const draft = deps.readDraft(tranche)
  if (draft === null) return refuse('no_draft', [NO_DRAFT])
  const fingerprint = draftFingerprint(draft)

  const report = await deps.check(draft)
  if (report.fingerprint !== fingerprint) {
    return refuse('unchecked', [
      {
        check: 'plan-review',
        message: `the draft was checked at ${report.fingerprint}, its current fingerprint is ${fingerprint}`,
        recovery: 'Run `plan_draft_check` on the current draft, then start the round.'
      }
    ])
  }
  if (report.blocking) {
    return refuse('unchecked', [
      {
        check: 'plan-review',
        message: 'the draft has a blocking finding in its whole-draft check, so no review round starts',
        recovery: 'Run `plan_draft_check`, correct each blocking finding, submit the draft again, then start the round.'
      }
    ])
  }

  const state = readReviewState(deps.runtimeDir, tranche)
  const status = reviewStatus(draft, state, deps.roundLimit)
  if (status.stopped) {
    return refuse(
      'stopped',
      [
        {
          check: 'plan-review',
          message: 'the Principal stopped this plan at this fingerprint, so no round starts',
          recovery: 'Revise the plan and submit it again, then ask the Principal.'
        }
      ],
      status
    )
  }
  if (status.roundsSpent >= status.roundsAllowed) {
    const { lowestOpen, roundsWithoutProgress } = reviewProgress(state)
    return refuse(
      'limit',
      [
        {
          check: 'plan-review',
          message: `review has stopped for lack of progress: rounds in a row without progress: ${roundsWithoutProgress} (limit: ${status.roundLimit}); lowest count of open blocking findings reached: ${lowestOpen}; rounds spent: ${status.roundsSpent}`,
          recovery:
            'Show the Principal the open findings from `plan_review_status`; only the Principal can allow one more round or stop the plan, recorded with `plan_review_decide`.'
        },
        ...status.openFindings.map((f) => ({
          check: 'plan-review',
          message: `open: ${describe(f)}`,
          recovery: 'Resolve it in the plan, or leave it to the Principal.'
        }))
      ],
      status
    )
  }

  const later = state.rounds.length > 0
  const scope = later ? laterRoundScope(draft, state) : null
  const briefs: OpenFindingBrief[] = state.findings
    .filter((f) => f.state === 'open')
    .map((f) => ({ id: f.id, question: f.question, task: f.task, resolution: f.resolution }))
  const outcome: PlanRoundOutcome = await runPlanReviewRound(
    {
      agent: deps.agent,
      draft,
      repoRoot: deps.repoRoot,
      timeoutMs: deps.timeoutMs,
      ...(scope === null
        ? {}
        : { scope: { tasks: scope.tasks, openFindings: scope.openFindings }, openFindings: briefs }),
      ...(deps.model === undefined ? {} : { model: deps.model }),
      ...(deps.scratchParent === undefined ? {} : { scratchParent: deps.scratchParent })
    },
    deps.launch
  )
  if (outcome.kind === 'no_review') {
    return refuse(
      'no_review',
      [
        {
          check: 'plan-review',
          message: `the round on ${outcome.agent} produced no review (${outcome.reason}): ${outcome.detail}. It is not counted.`,
          lostReview: outcome.reason,
          ...(outcome.usageLimit === undefined
            ? { recovery: 'Start the round again.' }
            : { recovery: 'Start the round again once the usage limit resets.', usageLimit: outcome.usageLimit })
        }
      ],
      status
    )
  }

  const release = takePlanLock(deps.runtimeDir, tranche, 'write')
  if (!release) return refuse('draft_changed', [reviewWriteBusy(tranche, 'storing the round')])
  try {
    return storeReviewRound(deps, draft, state, outcome, scope)
  } finally {
    release()
  }
}

function reviewWriteBusy(tranche: string, operation: string): CoordinatorFinding {
  return {
    check: 'plan-review',
    message: `the plan "${tranche}" is being written by another operation`,
    busy: true,
    recovery: `Retry ${operation} once the active operation ends.`
  }
}

function storeReviewRound(
  deps: CoordinatorDeps,
  draft: PlanDraft,
  state: ReviewState,
  outcome: Extract<PlanRoundOutcome, { kind: 'review' }>,
  scope: ReturnType<typeof laterRoundScope> | null
): StartOutcome {
  const { tranche } = draft
  const fingerprint = draftFingerprint(draft)
  // Read the draft and state under the same lock that protects approvals and decisions.
  const current = deps.readDraft(tranche)
  if (current === null || draftFingerprint(current) !== fingerprint) {
    return refuse('draft_changed', [
      {
        check: 'plan-review',
        message: 'the stored draft changed while the round ran, so its result is not stored',
        recovery: 'Run `plan_draft_check`, then start the round on the current draft.'
      }
    ])
  }
  const fresh = readReviewState(deps.runtimeDir, tranche)
  if (fresh.rounds.length !== state.rounds.length) {
    return refuse('draft_changed', [
      {
        check: 'plan-review',
        message: 'another round was stored while this one ran, so this result is not stored',
        recovery: 'Read `plan_review_status`, then start a round if one is still allowed.'
      }
    ])
  }
  const applied = applyRound(
    fresh,
    draft,
    outcome.review,
    outcome.agent,
    scope === null ? null : { tasks: scope.tasks, openFindings: scope.openFindings }
  )
  writeReviewState(deps.runtimeDir, applied.state)
  const after = reviewStatus(draft, applied.state, deps.roundLimit)
  return {
    ok: true,
    round: applied.record.round,
    fingerprint,
    agent: outcome.agent,
    verdict: applied.record.verdict,
    findings: applied.state.findings.filter((f) => f.round === applied.record.round),
    openFindings: after.openFindings,
    resolved: applied.state.findings.filter((f) => f.resolvedInRound === applied.record.round),
    roundsSpent: after.roundsSpent,
    roundsAllowed: after.roundsAllowed,
    scope
  }
}

// --- reading the status ---------------------------------------------------------------

export type StatusOutcome = { ok: true; status: ReviewStatus } | { ok: false; findings: CoordinatorFinding[] }

export function planReviewStatus(
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'>,
  tranche: string
): StatusOutcome {
  const draft = deps.readDraft(tranche)
  if (draft === null) return { ok: false, findings: [NO_DRAFT] }
  return {
    ok: true,
    status: reviewStatus(
      draft,
      readReviewState(deps.runtimeDir, tranche),
      deps.roundLimit,
      readDraftCheck(deps.runtimeDir, tranche)
    )
  }
}

// --- the Principal's decision ------------------------------------------------------------

export type DecideOutcome =
  | { ok: true; status: ReviewStatus; decision: ReviewDecision }
  | { ok: false; findings: CoordinatorFinding[] }

/**
 * Records that a decision was given and for which plan — not who gave it; no
 * caller is checked. Refused unless review stopped for lack of progress for the
 * fingerprint it names, and that fingerprint is the stored draft's.
 */
export function decidePlanReview(
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'>,
  input: { tranche: string; fingerprint: string; choice: DecisionChoice }
): DecideOutcome {
  const release = takePlanLock(deps.runtimeDir, input.tranche, 'write')
  if (!release) return { ok: false, findings: [reviewWriteBusy(input.tranche, 'the decision')] }
  try {
    return decidePlanReviewLocked(deps, input)
  } finally {
    release()
  }
}

function decidePlanReviewLocked(
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'>,
  input: { tranche: string; fingerprint: string; choice: DecisionChoice }
): DecideOutcome {
  const draft = deps.readDraft(input.tranche)
  if (draft === null) return { ok: false, findings: [NO_DRAFT] }
  const refused = (message: string, recovery: string): DecideOutcome => ({
    ok: false,
    findings: [{ check: 'plan-review', message, recovery }]
  })
  const fingerprint = draftFingerprint(draft)
  if (input.fingerprint !== fingerprint) {
    return refused(
      `the decision names ${input.fingerprint}, the stored draft is ${fingerprint}`,
      'Read `plan_review_status` and give the decision for the current fingerprint.'
    )
  }
  const state = readReviewState(deps.runtimeDir, input.tranche)
  const status = reviewStatus(draft, state, deps.roundLimit)
  if (status.stopped) {
    return refused('the plan is already stopped at this fingerprint', 'Revise the plan and submit it again.')
  }
  if (!status.limitReached) {
    return refused(
      `the limit of rounds without progress is not reached for this fingerprint, so review has not stopped (rounds spent: ${status.roundsSpent}${status.approved ? ', and the plan is approved' : ''})`,
      status.approved ? 'No decision is needed.' : 'Start the next round with `plan_review_start`.'
    )
  }
  const decision: ReviewDecision = { fingerprint, choice: input.choice, afterRounds: status.roundsSpent }
  const next = { ...state, decisions: [...state.decisions, decision] }
  writeReviewState(deps.runtimeDir, next)
  return { ok: true, status: reviewStatus(draft, next, deps.roundLimit), decision }
}

// --- the Principal's approval --------------------------------------------------------------

export type ApproveOutcome =
  | { ok: true; status: ReviewStatus; approval: PrincipalApproval }
  | { ok: false; findings: CoordinatorFinding[] }

/**
 * Records that the Principal approved one fingerprint — not who gave it; no
 * caller is checked. Refused unless the fingerprint is the stored draft's and
 * the latest review round approved it — or, for a vibe draft, which no round
 * judges, the whole-draft check passed at it. Recording it again changes nothing.
 *
 * With `by`, the approval is the configuration's, and it asks more: the newest
 * round itself judged this fingerprint and approved it, and no blocking finding
 * is open, so a vibe draft never gets one. A Principal's approval that is there
 * already is returned and nothing is added. Whether the configuration allows it,
 * and for whom, is the caller's to judge.
 */
export function approvePlanReview(
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'>,
  input: { tranche: string; fingerprint: string; by?: 'configuration' }
): ApproveOutcome {
  const release = takePlanLock(deps.runtimeDir, input.tranche, 'write')
  if (!release) return { ok: false, findings: [reviewWriteBusy(input.tranche, 'approval')] }
  try {
    return approvePlanReviewLocked(deps, input)
  } finally {
    release()
  }
}

function approvePlanReviewLocked(
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'>,
  input: { tranche: string; fingerprint: string; by?: 'configuration' }
): ApproveOutcome {
  const draft = deps.readDraft(input.tranche)
  if (draft === null) return { ok: false, findings: [NO_DRAFT] }
  const refused = (message: string, recovery: string): ApproveOutcome => ({
    ok: false,
    findings: [{ check: 'plan-review', message, recovery }]
  })
  const fingerprint = draftFingerprint(draft)
  if (input.fingerprint !== fingerprint) {
    return refused(
      `the approval names ${input.fingerprint}, the stored draft is ${fingerprint}`,
      'Read `plan_review_status` and approve the current fingerprint.'
    )
  }
  const state = readReviewState(deps.runtimeDir, input.tranche)
  const checked = readDraftCheck(deps.runtimeDir, input.tranche)
  const status = reviewStatus(draft, state, deps.roundLimit, checked)
  if (status.vibe && !status.vibeChecked) {
    return refused(
      `the vibe draft was not checked as a whole at ${fingerprint}, so there is nothing for the Principal to approve`,
      'Run `plan_draft_check` on the current draft until it reports no blocking finding, then approve the current fingerprint.'
    )
  }
  if (!status.approved && !status.vibeChecked) {
    return refused(
      `the latest review round did not approve ${fingerprint}, so there is nothing for the Principal to approve`,
      'Review the draft with `plan_review_start` until `plan_review_status` reports its current fingerprint approved.'
    )
  }
  const given = state.approvals.filter((a) => a.fingerprint === fingerprint)
  const principals = given.find((a) => a.by === undefined)
  let approval: PrincipalApproval = { fingerprint, afterRounds: status.roundsSpent }
  let existing = principals
  if (input.by === 'configuration') {
    const newest = state.rounds[state.rounds.length - 1]
    if (status.vibe) {
      return refused(
        'no review round judges a vibe draft, so the configuration approves none',
        'Show the Principal the draft and record their approval with `plan_approve`.'
      )
    }
    if (newest?.fingerprint !== fingerprint || newest.verdict !== 'approved' || status.openFindings.length > 0) {
      return refused(
        `the newest review round did not itself judge and approve ${fingerprint}, so the configuration does not approve it`,
        'Show the Principal the reviewed plan and record their approval with `plan_approve`.'
      )
    }
    existing = principals ?? given.find((a) => a.by === 'configuration')
    approval = { ...approval, by: 'configuration', round: newest.round }
  }
  if (existing !== undefined) return { ok: true, status, approval: existing }
  const next = { ...state, approvals: [...state.approvals, approval] }
  writeReviewState(deps.runtimeDir, next)
  return { ok: true, status: reviewStatus(draft, next, deps.roundLimit, checked), approval }
}
