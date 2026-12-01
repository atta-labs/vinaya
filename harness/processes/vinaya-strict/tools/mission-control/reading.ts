/**
 * Mission Control's reading: the Log's events in, one picture of every task
 * out (`./picture.ts`, rules in `./README.md`). Three pure functions and nothing
 * else move a picture: `reduce(picture, event)` reads one line of the earlier
 * Log, `reduceRecord(picture, event)` reads one record of the Log's
 * OpenTelemetry model, and `tick(picture, now)` lets time pass. None reads a
 * clock, the disk or the network, and nothing here imports a Node built-in
 * itself; the imports are the log SDK (record names, the record type and its
 * narration), the kernel Log's narration and the normaliser's row type.
 *
 * It reads only the Log. The line reading lets a task enter the picture with
 * its first `dev_review_loop` record; dispatch and handoff records then add to a
 * task already in it, and every other family is read past. The record reading
 * lets a task enter with any record of a run that names its task.
 */

import {
  ATTRIBUTE_NAMES as A,
  EVENT_NAMES as E,
  identityOf,
  type NarratableRecord,
  narrate as narrateRecord,
  type OtelRecord,
  SPAN_NAMES as S,
  type SeatNames
} from '@attalabs/vinaya-log-sdk'
import { narrate, reasonWaitsOn } from '@harness/kernel/log/client/narration'
import { lookupRole } from '@harness/kernel/log/roles'
import '../../integration/log/log-roles'
import type { DatasetRow } from '@harness/kernel/log/sync/row'
import {
  AMBER_AFTER_MS,
  CHANGE_LEAVES_AFTER_MS,
  type FeedLine,
  type FindingCounts,
  PERSON_NEEDED_PAUSE_CODES,
  type Picture,
  PRESUMED_DEAD_AFTER_MS,
  type PullRequestState,
  type ReadingEvent,
  type RecordEvent,
  type ReviewerOutcome,
  type ReviewerVerdict,
  type RoundPicture,
  type SeatState,
  TASK_STATES,
  type TaskPicture,
  type TaskState
} from './picture'

type Fields = Record<string, unknown>

const PRINCIPAL = 'the Principal'
const LOOP = 'the loop'
const NO_ONE = 'no one'

function whole(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function fieldsOf(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null
}

/** The event as it was recorded — header, family, name and body — which is the shape the narration reads. */
function recordOf(row: DatasetRow): Fields {
  return { meta: row.header.meta, subject: row.header.subject, kind: row.kind, event: row.event, ...row.payload }
}

// ---------------------------------------------------------------------------
// The state rules

type Standing = Pick<TaskPicture, 'state' | 'amber' | 'reason' | 'decision'>

/** The one state a task is in at `now`, from its signals and its last sign. `now` `null` (no tick yet) reads as no silence at all. */
export function standingOf(task: TaskPicture, now: number | null): Standing {
  const { pause, handoff, stop, endedReady, exit, change } = task.signals
  // The loop's own record that the pull request ended is the whole truth of the task: nothing after it competes.
  if (change) return { state: change.state, amber: false, reason: null, decision: null }
  if (handoff) return { state: 'needs_you', amber: false, reason: handoff.class, decision: null }
  if (pause) {
    const waitsOn =
      pause.code !== null && PERSON_NEEDED_PAUSE_CODES.includes(pause.code)
        ? 'person'
        : reasonWaitsOn(pause.code, pause.reason)
    const recorded = pause.code ?? pause.reason
    if (waitsOn === 'person') return { state: 'needs_you', amber: false, reason: recorded, decision: null }
    if (waitsOn === null) {
      return {
        state: 'needs_a_look',
        amber: false,
        reason: recorded,
        decision: exit?.lastDecision ?? recorded ?? 'paused'
      }
    }
  }
  if (stop) return { state: 'stopped_itself', amber: false, reason: stop.condition, decision: null }
  if (endedReady) return { state: 'ready_to_merge', amber: false, reason: null, decision: null }
  if (exit && exit.reason !== 'reexec') {
    // A driver that exited with nothing recorded that explains why: not
    // running, not silent, so a person reads its own last decision.
    return { state: 'needs_a_look', amber: false, reason: exit.reason, decision: exit.lastDecision }
  }
  const silence = now === null ? 0 : Math.max(0, now - task.lastSign)
  if (silence >= PRESUMED_DEAD_AFTER_MS) return { state: 'presumed_dead', amber: false, reason: null, decision: null }
  return { state: 'running', amber: silence >= AMBER_AFTER_MS, reason: null, decision: null }
}

function whoAndCommand(task: TaskPicture, state: TaskState): { whoActs: string; command: string | null } {
  const pr = task.pr
  switch (state) {
    case 'running':
      return { whoActs: LOOP, command: null }
    case 'ready_to_merge':
      return { whoActs: PRINCIPAL, command: pr === null ? null : `gh pr merge ${pr} --squash` }
    case 'merged':
    case 'closed':
      return { whoActs: NO_ONE, command: null }
    case 'presumed_dead':
      return { whoActs: PRINCIPAL, command: pr === null ? null : `vinaya dev-review-loop --resume ${pr}` }
    default:
      return { whoActs: PRINCIPAL, command: pr === null ? null : `vinaya pr rule ${pr} --file <ruling.md>` }
  }
}

function nowLineOf(task: TaskPicture, standing: Standing): string {
  const latest = task.feed.at(-1)?.text ?? null
  switch (standing.state) {
    case 'presumed_dead':
      return 'No sign of life for ten minutes or more, and no exit recorded.'
    case 'needs_a_look':
      return `Stopped for a reason this reading does not know: ${standing.decision}.`
    case 'running':
      return standing.amber ? 'No sign of life for five minutes or more.' : (latest ?? 'Running.')
    case 'needs_you':
      return latest ?? 'Waiting for a person.'
    case 'stopped_itself':
      return latest ?? `Stopped: ${standing.reason}.`
    case 'ready_to_merge':
      return latest ?? 'Ready to merge.'
    case 'merged':
      return latest ?? 'Merged.'
    case 'closed':
      return latest ?? 'Closed without merging.'
  }
}

/**
 * When the wait for a person began. A running task has none. A presumed-dead task's wait began when its silence
 * crossed the ten-minute line — the one rule the shared clock owns — and is unknown when no sign has a readable time.
 * Every other waiting state keeps the time of the event that opened the wait, or `null` when that time was unknown.
 */
function attentionOf(task: TaskPicture, state: TaskState): number | null {
  if (state === 'running' || state === 'merged' || state === 'closed') return null
  if (state === 'presumed_dead') return task.lastSign > 0 ? task.lastSign + PRESUMED_DEAD_AFTER_MS : null
  return task.signals.wait?.since ?? null
}

/**
 * Where the pull request stands: merged or closed as the loop's own record says, else in review, and approved once
 * the newest round's reviewers have every one approved. `null` while the task has no pull request.
 */
function prStateOf(task: TaskPicture): PullRequestState | null {
  if (task.signals.change) return task.signals.change.state
  if (task.pr === null) return null
  const newest = task.rounds.at(-1)
  const approved =
    newest !== undefined && newest.reviewers.length > 0 && newest.reviewers.every((r) => r.outcome === 'approve')
  return approved ? 'approved' : 'in_review'
}

/** The task with its state and everything worked out from the state brought up to `now`. */
function settle(task: TaskPicture, now: number | null): TaskPicture {
  const standing = standingOf(task, now)
  return {
    ...task,
    ...standing,
    ...whoAndCommand(task, standing.state),
    prState: prStateOf(task),
    attentionSince: attentionOf(task, standing.state),
    nowLine: nowLineOf(task, standing)
  }
}

/**
 * Opens, keeps or closes the task's wait after an event. The event's own standing is worked out with no silence, so
 * only events move a wait: one that leaves the task waiting keeps the wait it found (a heartbeat, a repeated pause or
 * a second handoff never restarts the age), one that opens it records its receipt time, one that clears it closes it.
 */
function withWait(task: TaskPicture, receivedAt: number): TaskPicture {
  const state = standingOf(task, null).state
  if (state === 'running' || state === 'merged' || state === 'closed') {
    return { ...task, signals: { ...task.signals, wait: null } }
  }
  if (task.signals.wait) return task
  return { ...task, signals: { ...task.signals, wait: { since: receivedAt > 0 ? receivedAt : null } } }
}

function ordered(tasks: TaskPicture[]): TaskPicture[] {
  return [...tasks].sort((a, b) => TASK_STATES.indexOf(a.state) - TASK_STATES.indexOf(b.state) || a.task - b.task)
}

// ---------------------------------------------------------------------------
// Reading one event into a task

function newTask(task: number, at: number): TaskPicture {
  return {
    task,
    title: null,
    state: 'running',
    amber: false,
    reason: null,
    decision: null,
    rounds: [],
    pr: null,
    prState: null,
    nowLine: 'Running.',
    lastSign: at,
    whoActs: LOOP,
    command: null,
    feed: [],
    tokens: {},
    model: null,
    models: {},
    attentionSince: null,
    machine: null,
    reviewerRoles: [],
    runSeats: [],
    loopIds: [],
    signals: { pause: null, handoff: null, stop: null, endedReady: false, exit: null, wait: null, change: null },
    gateReads: {}
  }
}

function emptyRound(n: number, runSeats: readonly string[] = []): RoundPicture {
  return {
    n,
    startedAt: null,
    endedAt: null,
    wallMs: null,
    outcome: null,
    checksGreen: null,
    agents: {},
    seats: runSeats.map((seat) => ({ seat, state: 'not_started' as const })),
    confidence: null,
    reviewers: [],
    findings: null
  }
}

/** The task with round `n` replaced by what `change` makes of it (an empty round when it is new); rounds stay in number order. */
function withRound(task: TaskPicture, n: number, change: (round: RoundPicture) => RoundPicture): TaskPicture {
  const existing = task.rounds.find((r) => r.n === n)
  const next = change(existing ?? emptyRound(n, task.runSeats))
  const rounds = existing ? task.rounds.map((r) => (r.n === n ? next : r)) : [...task.rounds, next]
  return { ...task, rounds: rounds.sort((a, b) => a.n - b.n) }
}

function countFindings(findings: unknown): FindingCounts {
  const counts: FindingCounts = { blocking: 0, nonBlocking: 0, unclassified: 0, severities: {} }
  if (!Array.isArray(findings)) return counts
  for (const entry of findings) {
    const finding = fieldsOf(entry)
    if (!finding) continue
    if (finding.policy_treatment === 'blocking') counts.blocking += 1
    else if (finding.policy_treatment === 'non_blocking') counts.nonBlocking += 1
    else counts.unclassified += 1
    const severity = text(finding.severity)
    if (severity) counts.severities[severity] = (counts.severities[severity] ?? 0) + 1
  }
  return counts
}

function upsertReviewer(reviewers: ReviewerVerdict[], verdict: ReviewerVerdict): ReviewerVerdict[] {
  const rest = reviewers.filter((r) => r.role !== verdict.role)
  return [...rest, verdict].sort((a, b) => a.role.localeCompare(b.role))
}

/** A reviewer's own verdict, from its own dispatch outcome: the record names the reviewer, so its findings are its own. */
function reviewerFromDispatch(round: RoundPicture, role: string, outcome: Fields): RoundPicture {
  const word = outcome.verdict
  const verdict: ReviewerOutcome = word === 'APPROVE' || word === 'PASS' ? 'approve' : 'changes_requested'
  const findings = countFindings(outcome.findings)
  return {
    ...round,
    reviewers: upsertReviewer(round.reviewers, {
      role,
      outcome: verdict,
      blocking: findings.blocking,
      findings,
      shared: false
    })
  }
}

/**
 * The round's verdicts as the loop read them. A reviewer whose own dispatch
 * already gave its findings keeps them. Otherwise a finding is credited to a
 * reviewer only when the record names that reviewer alone; with more than
 * one, every reviewer of the round shares the round's counts and one mark.
 * A listed reviewer's own `blockers` count is the record saying which
 * reviewer blocked, so it is that reviewer's blocking count.
 */
function verdictsRead(round: RoundPicture, record: Fields, policyReviewers: string[]): RoundPicture {
  const findings = Array.isArray(record.findings) ? countFindings(record.findings) : null
  const listed = Array.isArray(record.reviewers)
    ? record.reviewers
        .map(fieldsOf)
        .filter((r): r is Fields => r !== null && typeof r.role === 'string')
        .map((r) => ({
          role: r.role as string,
          outcome: (r.outcome === 'approve' || r.outcome === 'not_reviewed'
            ? r.outcome
            : 'changes_requested') as ReviewerOutcome,
          blocking: whole(r.blockers)
        }))
    : null
  const mark: ReviewerOutcome = record.all_approve === true ? 'approve' : 'changes_requested'
  const entries = listed ?? policyReviewers.map((role) => ({ role, outcome: mark, blocking: null as number | null }))
  const alone = entries.length === 1
  let reviewers = round.reviewers
  for (const entry of entries) {
    const own = reviewers.find((r) => r.role === entry.role && !r.shared)
    if (own) {
      reviewers = upsertReviewer(reviewers, {
        ...own,
        outcome: listed ? entry.outcome : own.outcome,
        blocking: own.blocking ?? entry.blocking
      })
      continue
    }
    reviewers = upsertReviewer(reviewers, {
      role: entry.role,
      outcome: entry.outcome,
      blocking: entry.blocking ?? (alone && findings ? findings.blocking : null),
      findings: alone ? findings : null,
      shared: !alone
    })
  }
  return { ...round, reviewers, findings }
}

function roundOf(record: Fields, row: DatasetRow): number | null {
  return whole(record.round) ?? row.round
}

const ROUND_OUTCOMES: readonly unknown[] = ['green', 'changes_requested', 'escalated']
const REVIEWER_OUTCOMES: readonly unknown[] = ['approve', 'changes_requested', 'not_reviewed']
/** The stop conditions the Log records. */
const STOP_CONDITIONS: readonly unknown[] = [
  'green',
  'max_rounds',
  'no_progress',
  'escalated',
  'principal_stop',
  'confidence',
  'reappearance',
  'repeat_finding',
  'repeat_failure',
  'time_budget'
]
/** The class the Log's escalation outcome requires; the narration prints it, so the board removes it from the words. */
const ESCALATION_STAND_IN = 'strategy'
/** The pause reason the narration has no wording for, standing in for a pause that names none. */
const UNWORDED_PAUSE_REASON = 'refreeze_needed'
const DRIVER_EXIT_REASONS: readonly unknown[] = ['finished', 'paused', 'reexec', 'error', 'signal']
/** The two three-value pause reasons the narration's table knows; any other reason is not shown. */
const PAUSE_REASONS: readonly unknown[] = ['escalation', 'principal_item']

/** A pause code or stop condition the narration's table knows, or a pause code the loop writes for a person. */
function knownCode(value: unknown): string | null {
  const code = text(value)
  if (code === null) return null
  return reasonWaitsOn(code) !== null || PERSON_NEEDED_PAUSE_CODES.includes(code) ? code : null
}

function knownRole(value: unknown): string | null {
  const role = text(value)
  return role !== null && lookupRole(role) ? role : null
}

/**
 * The only fields of a record the narration may read, copied one by one: whole numbers, flags, and words from a
 * closed vocabulary. Every other value — an escalation's class, a pause or stop reason the table does not know, an
 * error class, a role the Log does not know, any payload text — is left out, so the words a browser later shows are
 * generated from known facts and never carry a recorded string. `null` for a record the narration has no wording for.
 */
export function permittedRecord(record: Fields): Fields | null {
  const { kind, event } = record
  if (kind === 'dispatch') {
    if (event === 'dispatched') {
      return { kind, event, target_role: knownRole(record.target_role), round: whole(record.round) }
    }
    if (event === 'outcome_received') {
      const outcome = fieldsOf(record.outcome)
      return {
        kind,
        event,
        target_role: knownRole(record.target_role),
        outcome: outcome?.type === 'escalation' ? { type: 'escalation' } : { type: 'other' }
      }
    }
    return null
  }
  if (kind !== 'dev_review_loop') return null
  const base = { kind, event, loop_id: record.loop_id, round: whole(record.round) }
  switch (event) {
    case 'round_started':
      return base
    case 'gate_result_read':
      return { ...base, green: typeof record.green === 'boolean' ? record.green : null }
    case 'verdicts_read':
      return {
        ...base,
        blockers: whole(record.blockers),
        all_approve: record.all_approve === true,
        reviewers: Array.isArray(record.reviewers)
          ? record.reviewers
              .map(fieldsOf)
              .filter((r): r is Fields => r !== null)
              .map((r) => ({
                role: knownRole(r.role),
                outcome: REVIEWER_OUTCOMES.includes(r.outcome) ? r.outcome : null,
                blockers: whole(r.blockers)
              }))
          : []
      }
    case 'round_ended':
      return {
        ...base,
        wall_ms: typeof record.wall_ms === 'number' ? record.wall_ms : null,
        outcome: ROUND_OUTCOMES.includes(record.outcome) ? record.outcome : null
      }
    case 'paused':
      // A recorded code takes precedence over the three-value reason, as in the state rules; a code the table does
      // not know is not shown, and its reason is not read in its place.
      if (text(record.reason_code) !== null)
        return { ...base, reason_code: knownCode(record.reason_code), reason: null }
      return { ...base, reason_code: null, reason: PAUSE_REASONS.includes(record.reason) ? record.reason : null }
    case 'stop_condition_met':
      return { ...base, condition: record.condition === 'green' ? 'green' : knownCode(record.condition) }
    case 'driver_exited':
      return {
        ...base,
        reason: DRIVER_EXIT_REASONS.includes(record.reason) ? record.reason : null,
        exit_code: whole(record.exit_code)
      }
    case 'conflict_reentry':
      return { ...base, pr: whole(record.pr), attempt: whole(record.attempt), bound: whole(record.bound) }
    default:
      return null
  }
}

/**
 * The permitted record as the whole stored record the narration reads: each field the narration words is the
 * permitted value, and every field it never words is an empty stand-in, never a recorded value. `null` when a
 * field the wording needs was not recorded in a form the Log accepts.
 */
export function storedForm(permitted: Fields): Fields | null {
  const { kind, event } = permitted
  if (kind === 'dispatch') {
    const round = whole(permitted.round)
    const shared = {
      kind,
      event,
      model: '',
      effect_id: '',
      target_role: text(permitted.target_role) ?? 'unknown',
      ...(round === null ? {} : { round })
    }
    if (event === 'dispatched') return { ...shared, prompt_hash: '' }
    const escalated = fieldsOf(permitted.outcome)?.type === 'escalation'
    return {
      ...shared,
      outcome: escalated ? { type: 'escalation', class: ESCALATION_STAND_IN, comment_id: 0 } : { type: 'completed' },
      usage: null
    }
  }
  const round = whole(permitted.round)
  const base = { kind, event, loop_id: text(permitted.loop_id) ?? '' }
  const withRound = round === null ? null : { ...base, round }
  switch (event) {
    case 'round_started':
      return withRound && { ...withRound, base_head: '' }
    case 'gate_result_read':
      return withRound && typeof permitted.green === 'boolean'
        ? { ...withRound, head: '', green: permitted.green }
        : null
    case 'verdicts_read': {
      const blockers = whole(permitted.blockers)
      if (!withRound || blockers === null || blockers < 0) return null
      const reviewers = Array.isArray(permitted.reviewers) ? permitted.reviewers : []
      return {
        ...withRound,
        head: '',
        blockers,
        all_approve: permitted.all_approve === true,
        reviewers: reviewers
          .map(fieldsOf)
          .filter((r): r is Fields => r !== null && REVIEWER_OUTCOMES.includes(r.outcome))
          .map((r) => ({
            role: text(r.role) ?? 'unknown',
            outcome: r.outcome,
            blockers: Math.max(0, whole(r.blockers) ?? 0)
          }))
      }
    }
    case 'round_ended': {
      const wall = permitted.wall_ms
      if (!withRound || typeof wall !== 'number' || !(wall >= 0) || !ROUND_OUTCOMES.includes(permitted.outcome))
        return null
      return {
        ...withRound,
        base_head: '',
        head: '',
        files_changed: 0,
        insertions: 0,
        deletions: 0,
        wall_ms: wall,
        outcome: permitted.outcome
      }
    }
    case 'paused': {
      if (!withRound) return null
      const code = text(permitted.reason_code)
      if (code !== null) return { ...withRound, reason: 'escalation', reason_code: code }
      return {
        ...withRound,
        reason: PAUSE_REASONS.includes(permitted.reason) ? permitted.reason : UNWORDED_PAUSE_REASON
      }
    }
    case 'stop_condition_met':
      return withRound && STOP_CONDITIONS.includes(permitted.condition)
        ? { ...withRound, condition: permitted.condition }
        : null
    case 'driver_exited': {
      if (!DRIVER_EXIT_REASONS.includes(permitted.reason)) return null
      const exit = whole(permitted.exit_code)
      return {
        ...base,
        task: 0,
        reason: permitted.reason,
        last_decision: '',
        ...(exit === null ? {} : { exit_code: exit })
      }
    }
    case 'conflict_reentry': {
      const [pr, attempt, bound] = [whole(permitted.pr), whole(permitted.attempt), whole(permitted.bound)]
      if (pr === null || attempt === null || bound === null || pr < 1 || attempt < 1 || bound < 1) return null
      return { ...base, task: 0, pr, attempt, bound }
    }
    default:
      return null
  }
}

/** Whether the event itself is one a person has to answer, read from the same tables the state rules use. */
function personNeededBy(record: Fields): boolean {
  if (record.kind === 'dispatch') return fieldsOf(record.outcome)?.type === 'escalation'
  switch (record.event) {
    case 'round_ended':
      return record.outcome === 'escalated'
    case 'paused': {
      const code = text(record.reason_code)
      if (code !== null && PERSON_NEEDED_PAUSE_CODES.includes(code)) return true
      return reasonWaitsOn(code, text(record.reason)) === 'person'
    }
    case 'stop_condition_met':
      return reasonWaitsOn(text(record.condition)) === 'person'
    default:
      return false
  }
}

function addFeed(task: TaskPicture, record: Fields, row: DatasetRow, event: ReadingEvent): TaskPicture {
  const permitted = permittedRecord(record)
  if (!permitted) return task
  // A replayed event carries the identity it had: it is the same entry, never a second one.
  if (task.feed.some((f) => f.id === row.identity)) return task
  const round = whole(record.round)
  const read = round === null ? undefined : task.gateReads[String(round)]
  // A pause whose reason the table does not word carries the stand-in reason, which the narration would name; it is
  // shown as the bare pause instead, so no reason the table lacks reaches the words.
  const stored = storedForm(permitted)
  if (!stored) return task
  const barePause = stored.event === 'paused' && stored.reason === UNWORDED_PAUSE_REASON
  const worded = barePause ? { kind: 'paused' as const, text: 'Paused.' } : narrate(stored, read ? [read] : [])
  if (!worded) return task
  // The Log's escalation outcome needs a class, which the narration prints; the board never shows one.
  const line = { ...worded, text: worded.text.replace(` (${ESCALATION_STAND_IN})`, '') }
  const entry: FeedLine = {
    id: row.identity,
    position: event.position,
    at: event.receivedAt,
    kind: line.kind,
    text: line.text,
    personNeeded: personNeededBy(permitted),
    // The command as the task stood when this event was read: kept with the entry, never refreshed from a later one.
    command: whoAndCommand(task, standingOf(task, null).state).command
  }
  return { ...task, feed: [...task.feed, entry] }
}

function addTokens(task: TaskPicture, role: string, usage: unknown): TaskPicture {
  const before = task.tokens[role] ?? { input: null, output: null, unknownTurns: 0 }
  const known = fieldsOf(usage)
  const input = typeof known?.input === 'number' ? known.input : null
  const output = typeof known?.output === 'number' ? known.output : null
  const after =
    input === null || output === null
      ? { ...before, unknownTurns: before.unknownTurns + 1 }
      : { input: (before.input ?? 0) + input, output: (before.output ?? 0) + output, unknownTurns: before.unknownTurns }
  return { ...task, tokens: { ...task.tokens, [role]: after } }
}

function withPr(task: TaskPicture, pr: unknown): TaskPicture {
  const n = whole(pr)
  return n !== null && n > 0 ? { ...task, pr: n } : task
}

function readLoopRecord(task: TaskPicture, record: Fields, row: DatasetRow, event: ReadingEvent): TaskPicture {
  let next: TaskPicture = { ...task, signals: { ...task.signals } }
  const signals = next.signals
  const loopId = text(record.loop_id)
  if (loopId && !next.loopIds.includes(loopId)) next.loopIds = [...next.loopIds, loopId]
  const machine = text((row.header.meta as Fields).machine)
  if (machine) next.machine = machine
  if (record.event !== 'driver_exited') signals.exit = null
  const round = roundOf(record, row)

  switch (record.event) {
    case 'loop_started': {
      const title = text(record.title)
      if (title) next.title = title
      const policy = fieldsOf(record.policy)
      if (policy) {
        if (Array.isArray(policy.reviewers)) {
          next.reviewerRoles = policy.reviewers.filter((r): r is string => typeof r === 'string')
        }
        const models = fieldsOf(policy.models)
        if (models) {
          const named: Record<string, string> = {}
          for (const [role, model] of Object.entries(models)) if (typeof model === 'string') named[role] = model
          next.models = { ...named, ...next.models }
          next.model = next.models.developer ?? next.model
        }
      }
      break
    }
    case 'round_started':
      signals.pause = null
      signals.stop = null
      signals.endedReady = false
      if (round !== null) next = withRound(next, round, (r) => ({ ...r, startedAt: r.startedAt ?? event.receivedAt }))
      break
    case 'gate_result_read':
      if (round !== null) {
        next = {
          ...next,
          gateReads: {
            ...next.gateReads,
            // The whole stored record bar its free-text reason, with its confidence read as a whole number, so the narration reads it as the stored record it is.
            [String(round)]: {
              ...record,
              confidence_value: whole(record.confidence_value) ?? undefined,
              confidence_reason: undefined
            }
          }
        }
        const value = whole(record.confidence_value)
        const unavailable = record.confidence_unavailable === true
        next = withRound(next, round, (r) => ({
          ...r,
          checksGreen: typeof record.green === 'boolean' ? record.green : r.checksGreen,
          confidence:
            value !== null || unavailable
              ? { value, unavailable, extraTurnSpent: record.extra_turn_spent === true }
              : r.confidence
        }))
      }
      break
    case 'verdicts_read':
      if (round !== null) next = withRound(next, round, (r) => verdictsRead(r, record, next.reviewerRoles))
      break
    case 'round_ended':
      if (round !== null) {
        next = withRound(next, round, (r) => ({
          ...r,
          endedAt: event.receivedAt,
          wallMs: typeof record.wall_ms === 'number' ? record.wall_ms : r.wallMs,
          outcome:
            record.outcome === 'green' || record.outcome === 'changes_requested' || record.outcome === 'escalated'
              ? record.outcome
              : r.outcome
        }))
      }
      break
    case 'stop_condition_met': {
      const condition = text(record.condition)
      if (condition === 'green') signals.endedReady = true
      else if (condition) signals.stop = { condition }
      break
    }
    case 'journal_finalized':
      if (record.result === 'merged_ready') signals.endedReady = true
      break
    case 'paused':
      signals.pause = { code: text(record.reason_code), reason: text(record.reason) }
      break
    case 'resumed':
      signals.pause = null
      signals.stop = null
      break
    case 'cancelled':
      signals.pause = null
      signals.stop = { condition: 'cancelled' }
      break
    case 'conflict_reentry':
      signals.endedReady = false
      next = withPr(next, record.pr)
      break
    case 'driver_heartbeat':
    case 'pr_opened':
    case 'ci_result_read':
      next = withPr(next, record.pr)
      break
    case 'driver_exited': {
      const reason = text(record.reason) ?? 'unknown'
      signals.exit = { reason, lastDecision: typeof record.last_decision === 'string' ? record.last_decision : '' }
      if (reason === 'finished') signals.endedReady = true
      break
    }
    default:
      break
  }
  return next
}

function readDispatchRecord(task: TaskPicture, record: Fields, row: DatasetRow): TaskPicture {
  const role = text(record.target_role)
  if (!role) return task
  let next = task
  const model = text(record.model)
  if (model) {
    next = { ...next, models: { ...next.models, [role]: model } }
    if (role === 'developer') next = { ...next, model }
  }
  const round = roundOf(record, row)
  const setAgent = (state: RoundPicture['agents'][string]) => {
    if (round !== null) next = withRound(next, round, (r) => ({ ...r, agents: { ...r.agents, [role]: state } }))
  }
  if (record.event === 'dispatched') setAgent('working')
  else if (record.event === 'dispatch_failed') {
    setAgent('failed')
    next = addTokens(next, role, record.usage)
  } else if (record.event === 'outcome_received') {
    const outcome = fieldsOf(record.outcome)
    setAgent(outcome?.type === 'escalation' ? 'escalated' : 'done')
    next = addTokens(next, role, record.usage)
    if (outcome && (outcome.type === 'pr_opened' || outcome.type === 'round_pushed')) next = withPr(next, outcome.pr)
    if (outcome?.type === 'verdict' && round !== null) {
      next = withRound(next, round, (r) => reviewerFromDispatch(r, role, outcome))
    }
  }
  return next
}

function readHandoffRecord(task: TaskPicture, record: Fields): TaskPicture {
  const signals = { ...task.signals }
  if (record.event === 'raised') signals.handoff = { class: text(record.class) ?? 'handoff' }
  else if (record.event === 'resolved') signals.handoff = null
  return { ...task, signals }
}

/** The task a row belongs to: its Issue, else the task a loop record names, else the task its loop was started for. */
function taskOf(picture: Picture, row: DatasetRow, record: Fields): number | null {
  if (row.issue !== null) return row.issue
  const named = whole(record.task)
  if (named !== null) return named
  const loopId = text(record.loop_id)
  return loopId ? (picture.loops[loopId] ?? null) : null
}

// ---------------------------------------------------------------------------
// The two moves

/**
 * Reads one event into the picture. An event at a position already read
 * changes nothing but the repeat count; a line the normaliser could not read
 * is counted and skipped. State is worked out against the picture's own
 * `now`, which only `tick` moves.
 */
export function reduce(picture: Picture, event: ReadingEvent): Picture {
  if (picture.readThrough !== null && event.position <= picture.readThrough) {
    return { ...picture, repeated: picture.repeated + 1 }
  }
  const read: Picture = { ...picture, readThrough: event.position }
  if (event.line.type !== 'row') return { ...read, skipped: read.skipped + 1 }

  const row = event.line.row
  const family = row.kind
  if (family !== 'dev_review_loop' && family !== 'dispatch' && family !== 'handoff') return read
  const record = recordOf(row)
  const id = taskOf(read, row, record)
  if (id === null) return read
  const existing = read.tasks.find((t) => t.task === id)
  if (!existing && family !== 'dev_review_loop') return read

  let task = existing ?? newTask(id, event.receivedAt)
  task = { ...task, lastSign: Math.max(task.lastSign, event.receivedAt) }
  task = withPr(task, row.pr)
  if (family === 'dev_review_loop') task = readLoopRecord(task, record, row, event)
  else if (family === 'dispatch') task = readDispatchRecord(task, record, row)
  else task = readHandoffRecord(task, record)
  task = withWait(task, event.receivedAt)
  task = addFeed(task, record, row, event)

  const loopId = text(record.loop_id)
  const loops = loopId && read.loops[loopId] !== id ? { ...read.loops, [loopId]: id } : read.loops
  const others = read.tasks.filter((t) => t.task !== id)
  return { ...read, loops, tasks: ordered([...others, settle(task, read.now)]) }
}

/** Reads events in the order given; the same events in the same order always give the same picture. */
export function reduceAll(picture: Picture, events: Iterable<ReadingEvent>): Picture {
  let next = picture
  for (const event of events) next = reduce(next, event)
  return next
}

/**
 * Lets time pass: every task's state is worked out again at `now`, with no
 * event arriving. Returns the new picture and the tasks whose state or amber
 * warning changed. A `now` earlier than the picture's own changes nothing.
 */
export function tick(picture: Picture, now: number): { picture: Picture; changed: number[]; removed: number[] } {
  if (picture.now !== null && now < picture.now) return { picture, changed: [], removed: [] }
  const changed: number[] = []
  const removed: number[] = []
  const tasks: TaskPicture[] = []
  for (const task of picture.tasks) {
    if (hasLeft(task, now)) {
      removed.push(task.task)
      continue
    }
    const next = settle(task, now)
    if (next.state !== task.state || next.amber !== task.amber) changed.push(task.task)
    tasks.push(next)
  }
  const gone = new Set(removed)
  const loops = Object.fromEntries(Object.entries(picture.loops).filter(([, task]) => !gone.has(task)))
  return {
    picture: { ...picture, now, tasks: ordered(tasks), loops },
    changed: changed.sort((a, b) => a - b),
    removed: removed.sort((a, b) => a - b)
  }
}

/** Whether a merged or closed task has left the picture: an hour has passed since the loop's record of the end. */
function hasLeft(task: TaskPicture, now: number | null): boolean {
  const { change } = task.signals
  return change !== null && now !== null && now - change.at >= CHANGE_LEAVES_AFTER_MS
}

// ---------------------------------------------------------------------------
// The record reading: one record of the Log's OpenTelemetry model into a task

/** A word a record may carry into a picture: letters, digits and a few separators, bounded. Anything else is not shown. */
const SAFE_WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const safeWord = (value: unknown): string | null => (typeof value === 'string' && SAFE_WORD.test(value) ? value : null)

const DEVELOPER_SEAT = 'developer'

/** The stop rules the Log records, and the stop condition each one is on the board. */
const CONDITION_OF_RULE: Record<string, string> = {
  approved: 'green',
  round_limit: 'max_rounds',
  no_progress: 'no_progress',
  escalated: 'escalated',
  person_stop: 'principal_stop',
  confidence: 'confidence',
  fixed_finding_returned: 'reappearance',
  same_finding: 'repeat_finding',
  same_failure: 'repeat_failure',
  time_budget: 'time_budget'
}

/** How a run's exit is named on the board: the line reading's own words. */
const REASON_OF_EXIT_KIND: Record<string, string> = {
  finished: 'finished',
  paused: 'paused',
  restarted: 'reexec',
  error: 'error',
  signal: 'signal'
}

const VERDICT_WORDS: Record<string, ReviewerOutcome> = {
  approve: 'approve',
  APPROVE: 'approve',
  PASS: 'approve',
  not_reviewed: 'not_reviewed'
}

function nanosToMs(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null
  const ms = Number(BigInt(value) / 1_000_000n)
  return ms > 0 ? ms : null
}

function isSpanOf(record: OtelRecord, base: string): boolean {
  return record.kind === 'span' && (record.name === base || record.name.startsWith(`${base} `))
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** The task a record belongs to: the work reference it is stamped with, else the task its run was first seen on. */
function taskOfRecord(picture: Picture, record: OtelRecord): number | null {
  const ref = text(record.attributes[A.workRef])
  const match = ref === null ? null : /^#?(\d+)$/.exec(ref)
  if (match) return Number(match[1])
  return picture.loops[record.traceId] ?? null
}

function changeNumber(value: unknown): number | null {
  const raw = typeof value === 'number' ? String(value) : text(value)
  return raw !== null && /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : null
}

/** The round a record is about: the round number it names, else the round it was stamped in. */
function roundOfRecord(record: OtelRecord): number | null {
  const a = record.attributes
  return whole(a[A.roundNumber]) ?? whole(a[A.round])
}

function withSeat(round: RoundPicture, seat: string, state: SeatState): RoundPicture {
  const known = round.seats.some((s) => s.seat === seat)
  const seats = known
    ? round.seats.map((s) => (s.seat === seat ? { seat, state } : s))
    : [...round.seats, { seat, state }]
  return { ...round, seats }
}

/** A seat's state when its turn ended: an error is no word back, an escalation needs a person, anything else is done. */
function seatStateAfterTurn(record: OtelRecord): { seat: SeatState; agent: RoundPicture['agents'][string] } {
  if (record.attributes[A.errorType] !== undefined) return { seat: 'no_word', agent: 'failed' }
  if (record.attributes[A.agentOutcome] === 'escalation') return { seat: 'needs_you', agent: 'escalated' }
  return { seat: 'done', agent: 'done' }
}

function findingCountsOf(a: OtelRecord['attributes']): FindingCounts {
  const counts: FindingCounts = { blocking: 0, nonBlocking: 0, unclassified: 0, severities: {} }
  const blocking = list(a[A.findingBlocking])
  const severities = list(a[A.findingSeverities])
  const total = Math.max(blocking.length, severities.length, strings(a[A.findingIds]).length)
  for (let i = 0; i < total; i += 1) {
    const flag = blocking[i]
    if (flag === true) counts.blocking += 1
    else if (flag === false) counts.nonBlocking += 1
    else counts.unclassified += 1
    const severity = safeWord(severities[i])
    if (severity) counts.severities[severity] = (counts.severities[severity] ?? 0) + 1
  }
  return counts
}

/** The round's verdicts as the review record states them, one per seat; a lone seat owns the round's counts. */
function verdictsOfRecord(round: RoundPicture, record: OtelRecord): RoundPicture {
  const a = record.attributes
  const seats = strings(a[A.seats]).filter((seat) => safeWord(seat) !== null)
  const words = list(a[A.verdicts])
  const blockers = whole(a[A.blockingCount])
  const findings = findingCountsOf(a)
  const alone = seats.length === 1
  let next: RoundPicture = { ...round, findings }
  seats.forEach((role, index) => {
    const word = words[index]
    const outcome: ReviewerOutcome =
      typeof word === 'string' ? (VERDICT_WORDS[word] ?? 'changes_requested') : 'not_reviewed'
    next = {
      ...next,
      reviewers: upsertReviewer(next.reviewers, {
        role,
        outcome,
        blocking: alone ? blockers : null,
        findings: alone ? findings : null,
        shared: !alone
      })
    }
    next = withSeat(
      next,
      role,
      outcome === 'approve' ? 'done' : outcome === 'not_reviewed' ? 'no_word' : 'changes_requested'
    )
  })
  return next
}

function addUsage(task: TaskPicture, seat: string, a: OtelRecord['attributes']): TaskPicture {
  const input = a[A.usageInputTokens]
  const output = a[A.usageOutputTokens]
  if (typeof input === 'number' && typeof output === 'number') return addTokens(task, seat, { input, output })
  if (a[A.usageUnknownReason] !== undefined) return addTokens(task, seat, null)
  return task
}

/** Starts a task over on a run that is not the one it held: its signals, rounds and pull request begin again. */
function freshRun(task: TaskPicture): TaskPicture {
  return {
    ...task,
    rounds: [],
    pr: null,
    gateReads: {},
    signals: { pause: null, handoff: null, stop: null, endedReady: false, exit: null, wait: null, change: null }
  }
}

function readRunStarted(task: TaskPicture, record: OtelRecord): TaskPicture {
  const a = record.attributes
  const runSeats = strings(a[A.runSeats]).filter((seat) => safeWord(seat) !== null)
  const models: Record<string, string> = {}
  for (const entry of strings(a[A.runSeatModels])) {
    const at = entry.indexOf('=')
    const model = text(entry.slice(at + 1))
    const seat = safeWord(entry.slice(0, at))
    if (at > 0 && model && seat !== null) models[seat] = model
  }
  let next: TaskPicture = {
    ...task,
    runSeats,
    reviewerRoles: runSeats.filter((seat) => seat !== DEVELOPER_SEAT),
    models: { ...models, ...task.models }
  }
  next = { ...next, model: next.models[DEVELOPER_SEAT] ?? next.model }
  // Rounds read before the start (a window that began mid-run) take the run's seats too, as not started.
  const rounds = next.rounds.map((round) => {
    let r = round
    for (const seat of runSeats) if (!r.seats.some((s) => s.seat === seat)) r = withSeat(r, seat, 'not_started')
    return r
  })
  return { ...next, rounds }
}

function readOtelRecord(task: TaskPicture, record: OtelRecord, event: RecordEvent): TaskPicture {
  const a = record.attributes
  let next: TaskPicture = { ...task, signals: { ...task.signals } }
  const signals = next.signals

  const title = text(a[A.workTitle])
  if (title) next.title = title
  next = withPr(next, changeNumber(a[A.workChange]))
  const machine = text(record.resource[A.hostId])
  if (machine) next.machine = machine
  if (record.name !== E.exited) signals.exit = null
  const round = roundOfRecord(record)
  const seat = safeWord(a[A.agentName]) ?? safeWord(a[A.seat])

  if (record.name === E.runStarted) return readRunStarted(next, record)

  if (record.name === E.roundStarted) {
    signals.pause = null
    signals.stop = null
    signals.endedReady = false
    if (round !== null) next = withRound(next, round, (r) => ({ ...r, startedAt: r.startedAt ?? event.receivedAt }))
  } else if (isSpanOf(record, S.round)) {
    if (round !== null) {
      const startedAt = nanosToMs(record.startTime)
      const endedAt = nanosToMs(record.time)
      const outcome = a[A.roundOutcome]
      next = withRound(next, round, (r) => ({
        ...r,
        endedAt: event.receivedAt,
        wallMs: startedAt !== null && endedAt !== null && endedAt >= startedAt ? endedAt - startedAt : r.wallMs,
        outcome: outcome === 'green' || outcome === 'changes_requested' || outcome === 'escalated' ? outcome : r.outcome
      }))
    }
  } else if (record.name === E.agentStarted) {
    if (seat !== null) {
      const model = text(a[A.requestModel])
      if (model) {
        next = { ...next, models: { ...next.models, [seat]: model } }
        if (seat === DEVELOPER_SEAT) next = { ...next, model }
      }
      if (round !== null) {
        next = withRound(next, round, (r) =>
          withSeat({ ...r, agents: { ...r.agents, [seat]: 'working' } }, seat, 'working')
        )
      }
    }
  } else if (isSpanOf(record, S.agent)) {
    const role = seat ?? safeWord(record.name.slice(S.agent.length + 1))
    if (role !== null) {
      const model = text(a[A.responseModel]) ?? text(a[A.requestModel])
      if (model) {
        next = { ...next, models: { ...next.models, [role]: model } }
        if (role === DEVELOPER_SEAT) next = { ...next, model }
      }
      const after = seatStateAfterTurn(record)
      if (round !== null) {
        next = withRound(next, round, (r) => {
          // A reviewer's verdict, read before its turn ended, is its seat's state: a finished turn never overwrites it.
          const verdictRead = after.seat === 'done' && r.reviewers.some((v) => v.role === role)
          const state = verdictRead ? (r.seats.find((s) => s.seat === role)?.state ?? after.seat) : after.seat
          return withSeat({ ...r, agents: { ...r.agents, [role]: after.agent } }, role, state)
        })
      }
      next = addUsage(next, role, a)
    }
  } else if (record.name === E.checkRead) {
    if (round !== null) {
      next = withRound(next, round, (r) => ({
        ...r,
        checksGreen: typeof a[A.checksGreen] === 'boolean' ? (a[A.checksGreen] as boolean) : r.checksGreen
      }))
    }
  } else if (record.name === E.confidenceStated) {
    if (round !== null) {
      const value = whole(a[A.confidence])
      next = {
        ...next,
        gateReads: {
          ...next.gateReads,
          [String(round)]: {
            name: E.confidenceStated,
            round,
            confidence: value,
            afterExtraTurn: a[A.confidenceAfterExtraTurn] === true
          }
        }
      }
      next = withRound(next, round, (r) => ({
        ...r,
        confidence: { value, unavailable: value === null, extraTurnSpent: a[A.confidenceAfterExtraTurn] === true }
      }))
    }
  } else if (record.name === E.reviewVerdicts) {
    if (round !== null) next = withRound(next, round, (r) => verdictsOfRecord(r, record))
  } else if (record.name === E.pauseStarted) {
    // Only a reason the narration's table or the loop's own person-needed codes know is kept; free text is not.
    const recorded = text(a[A.pauseWhy])
    const why = recorded !== null && knownCode(recorded) !== null ? recorded : 'paused'
    signals.pause = { code: why, reason: why }
  } else if (isSpanOf(record, S.pause)) {
    signals.pause = null
  } else if (record.name === E.personAsked) {
    signals.handoff = { class: safeWord(a[A.questionKind]) ?? 'handoff' }
  } else if (isSpanOf(record, S.person)) {
    signals.handoff = null
  } else if (record.name === E.stopRuleMet) {
    const rule = text(a[A.rule])
    const condition = rule === null ? null : (CONDITION_OF_RULE[rule] ?? rule)
    if (condition === 'green') signals.endedReady = true
    else if (condition) signals.stop = { condition }
  } else if (record.name === E.cancelled) {
    signals.pause = null
    signals.stop = { condition: 'cancelled' }
  } else if (record.name === E.exited) {
    const kind = text(a[A.exitKind])
    const reason = kind === null ? 'unknown' : (REASON_OF_EXIT_KIND[kind] ?? kind)
    signals.exit = { reason, lastDecision: safeWord(a[A.errorType]) ?? reason }
    if (reason === 'finished') signals.endedReady = true
  } else if (isSpanOf(record, S.run)) {
    if (a[A.runOutcome] === 'ready') signals.endedReady = true
    else if (a[A.runOutcome] === 'stopped' && signals.stop === null && !signals.endedReady) {
      signals.stop = { condition: 'stopped' }
    }
  } else if (record.name === E.changeOpened) {
    next = withPr(next, changeNumber(a[A.change]))
  } else if (record.name === E.changeConflicted) {
    signals.endedReady = false
  } else if (record.name === E.changeMerged || record.name === E.changeClosed) {
    signals.change = {
      state: record.name === E.changeMerged ? 'merged' : 'closed',
      at: nanosToMs(record.time) ?? event.receivedAt
    }
  }
  return next
}

/** The records of a run's story: the round, the seats, the checks and the review, the pause and the stop, the change. */
const STORY_EVENTS: ReadonlySet<string> = new Set([
  E.runStarted,
  E.roundStarted,
  E.agentStarted,
  E.checkRead,
  E.reviewVerdicts,
  E.pauseStarted,
  E.stopRuleMet,
  E.exited,
  E.changeConflicted,
  E.changeOpened,
  E.changeMerged,
  E.changeClosed
])

const STOP_RULES: readonly string[] = Object.keys(CONDITION_OF_RULE)
const EXIT_KINDS: readonly string[] = Object.keys(REASON_OF_EXIT_KIND)

/**
 * The only parts of a record the narration may read, copied one by one: whole numbers, flags, and words from a closed
 * vocabulary or of a bounded safe shape. Every other attribute, any step's file or command, a finding, a reason's text
 * and a pause reason the narration's table does not know are left out, so the words a browser later shows are
 * generated from known facts and never carry a recorded string. `null` for a record that is not in the story.
 */
export function permittedNarratable(record: OtelRecord): NarratableRecord | null {
  const a = record.attributes
  const round = roundOfRecord(record)
  const keep = (attributes: Record<string, unknown>): NarratableRecord => ({
    kind: record.kind,
    name: record.name,
    startTime: record.startTime,
    time: record.time,
    attributes
  })
  const roundAttributes = round === null ? {} : { [A.roundNumber]: round }
  if (record.kind === 'span') {
    if (isSpanOf(record, S.round)) {
      const outcome = a[A.roundOutcome]
      return keep({
        ...roundAttributes,
        ...(outcome === 'green' || outcome === 'changes_requested' || outcome === 'escalated'
          ? { [A.roundOutcome]: outcome }
          : {})
      })
    }
    if (isSpanOf(record, S.agent)) {
      const seat = safeWord(a[A.agentName]) ?? safeWord(a[A.seat])
      return keep({
        ...(seat === null ? {} : { [A.agentName]: seat }),
        ...(a[A.errorType] === undefined ? {} : { [A.errorType]: safeWord(a[A.errorType]) ?? 'error' }),
        ...(a[A.agentOutcome] === 'escalation' ? { [A.agentOutcome]: 'escalation' } : {})
      })
    }
    if (isSpanOf(record, S.run)) {
      const outcome = a[A.runOutcome]
      return keep(outcome === 'ready' || outcome === 'stopped' ? { [A.runOutcome]: outcome } : {})
    }
    if (isSpanOf(record, S.pause)) {
      const by = a[A.pauseBy]
      return keep(by === 'person' || by === 'run' ? { [A.pauseBy]: by } : {})
    }
    return null
  }
  if (!STORY_EVENTS.has(record.name)) return null
  switch (record.name) {
    case E.roundStarted:
      return keep(roundAttributes)
    case E.agentStarted: {
      const seat = safeWord(a[A.agentName]) ?? safeWord(a[A.seat])
      return keep({ ...roundAttributes, ...(seat === null ? {} : { [A.agentName]: seat }) })
    }
    case E.checkRead:
      return keep({
        ...roundAttributes,
        ...(typeof a[A.checksGreen] === 'boolean' ? { [A.checksGreen]: a[A.checksGreen] } : {})
      })
    case E.reviewVerdicts: {
      const seats = strings(a[A.seats]).map((seat) => safeWord(seat) ?? '')
      const words = list(a[A.verdicts])
      return keep({
        ...roundAttributes,
        [A.seats]: seats,
        [A.verdicts]: seats.map((_, i) => {
          const word = words[i]
          return typeof word === 'string' ? (VERDICT_WORDS[word] ?? 'changes_requested') : ''
        }),
        ...(whole(a[A.blockingCount]) === null ? {} : { [A.blockingCount]: whole(a[A.blockingCount]) })
      })
    }
    case E.pauseStarted: {
      // A reason the narration's table does not know is not shown: the pause is told bare.
      const why = text(a[A.pauseWhy])
      const known = why !== null && (reasonWaitsOn(why) !== null || PERSON_NEEDED_PAUSE_CODES.includes(why))
      return keep({ ...roundAttributes, ...(known ? { [A.pauseWhy]: why } : {}) })
    }
    case E.stopRuleMet:
      return keep(
        typeof a[A.rule] === 'string' && STOP_RULES.includes(a[A.rule] as string) ? { [A.rule]: a[A.rule] } : {}
      )
    case E.exited: {
      const kind = a[A.exitKind]
      const code = whole(a[A.exitCode])
      const error = safeWord(a[A.errorType])
      return keep({
        ...(typeof kind === 'string' && EXIT_KINDS.includes(kind) ? { [A.exitKind]: kind } : {}),
        ...(code === null ? {} : { [A.exitCode]: code }),
        ...(error === null ? {} : { [A.errorType]: error })
      })
    }
    case E.changeConflicted: {
      const attempt = whole(a[A.changeReentry])
      const change = changeNumber(a[A.workChange])
      return keep({
        ...(attempt === null ? {} : { [A.changeReentry]: attempt }),
        ...(change === null ? {} : { [A.workChange]: change })
      })
    }
    case E.changeOpened:
    case E.changeMerged:
    case E.changeClosed: {
      const change = changeNumber(a[A.change]) ?? changeNumber(a[A.workChange])
      return keep(change === null ? {} : { [A.change]: String(change) })
    }
    default:
      return keep({})
  }
}

/** Whether the record's own event is one a person has to answer, read from the same tables the state rules use. */
function personNeededByRecord(record: OtelRecord, narratable: NarratableRecord): boolean {
  const a = narratable.attributes
  if (isSpanOf(record, S.agent)) return a[A.agentOutcome] === 'escalation'
  if (isSpanOf(record, S.round)) return a[A.roundOutcome] === 'escalated'
  if (record.name === E.pauseStarted) {
    const why = text(a[A.pauseWhy])
    return why !== null && (PERSON_NEEDED_PAUSE_CODES.includes(why) || reasonWaitsOn(why, why) === 'person')
  }
  if (record.name === E.stopRuleMet) {
    const rule = text(a[A.rule])
    return rule !== null && reasonWaitsOn(CONDITION_OF_RULE[rule] ?? rule) === 'person'
  }
  return false
}

function seatNamesOf(task: TaskPicture, narratable: NarratableRecord): SeatNames {
  const names: Record<string, { reading: string; reviews: boolean }> = {}
  const add = (seat: string | null) => {
    if (seat !== null) names[seat] = { reading: seat, reviews: seat !== DEVELOPER_SEAT && task.runSeats.includes(seat) }
  }
  for (const seat of task.runSeats) add(seat)
  add(safeWord(narratable.attributes[A.agentName]))
  for (const seat of strings(narratable.attributes[A.seats])) add(safeWord(seat))
  return names
}

function addStory(task: TaskPicture, record: OtelRecord, event: RecordEvent): TaskPicture {
  const narratable = permittedNarratable(record)
  if (narratable === null) return task
  const identity = identityOf(record)
  // A replayed record carries the identity it had: it is the same entry, never a second one.
  if (task.feed.some((f) => f.id === identity)) return task
  const round = roundOfRecord(record)
  const read = round === null ? undefined : task.gateReads[String(round)]
  // The round end states the round's confidence from the confidence record read before it.
  const earlier: NarratableRecord[] = read
    ? [
        {
          kind: 'event',
          name: E.confidenceStated,
          startTime: null,
          time: '0',
          attributes: {
            [A.roundNumber]: read.round,
            [A.confidence]: read.confidence,
            [A.confidenceAfterExtraTurn]: read.afterExtraTurn
          }
        }
      ]
    : []
  const line = narrateRecord(narratable, seatNamesOf(task, narratable), earlier)
  if (line === null) return task
  const entry: FeedLine = {
    id: identity,
    position: event.position,
    at: event.receivedAt,
    kind: line.kind,
    text: line.text,
    personNeeded: personNeededByRecord(record, narratable),
    // The command as the task stood when this record was read: kept with the entry, never refreshed from a later one.
    command: whoAndCommand(task, standingOf(task, null).state).command
  }
  return { ...task, feed: [...task.feed, entry] }
}

/** The records that follow a run's end and say nothing about the board: a revert and an incident. */
const READ_PAST: ReadonlySet<string> = new Set([E.changeReverted, E.changeIncident])

/**
 * Reads one record of the Log's OpenTelemetry model into the picture. A record at a position already read changes
 * nothing but the repeat count. Every record of a run moves its task's last sign, the two-minute sign of life
 * included; only `tick` moves silence into amber and presumed dead. State is worked out against the picture's own
 * `now`. A merged or closed task already an hour past its end record is not kept.
 */
export function reduceRecord(picture: Picture, event: RecordEvent): Picture {
  if (picture.readThrough !== null && event.position <= picture.readThrough) {
    return { ...picture, repeated: picture.repeated + 1 }
  }
  const read: Picture = { ...picture, readThrough: event.position }
  const { record } = event
  if (READ_PAST.has(record.name)) return read
  const id = taskOfRecord(read, record)
  if (id === null) return read

  let task = read.tasks.find((t) => t.task === id) ?? newTask(id, event.receivedAt)
  if (record.name === E.runStarted && task.loopIds.length > 0 && !task.loopIds.includes(record.traceId)) {
    task = freshRun(task)
  }
  task = { ...task, lastSign: Math.max(task.lastSign, event.receivedAt) }
  if (record.traceId !== '' && !task.loopIds.includes(record.traceId)) {
    task = { ...task, loopIds: [...task.loopIds, record.traceId] }
  }
  task = readOtelRecord(task, record, event)
  task = withWait(task, event.receivedAt)
  task = addStory(task, record, event)

  const loops =
    record.traceId !== '' && read.loops[record.traceId] !== id ? { ...read.loops, [record.traceId]: id } : read.loops
  const others = read.tasks.filter((t) => t.task !== id)
  const settled = settle(task, read.now)
  const kept = hasLeft(settled, read.now) ? others : [...others, settled]
  return { ...read, loops, tasks: ordered(kept) }
}

/** Reads records in the order given; the same records in the same order always give the same picture. */
export function reduceAllRecords(picture: Picture, events: Iterable<RecordEvent>): Picture {
  let next = picture
  for (const event of events) next = reduceRecord(next, event)
  return next
}
