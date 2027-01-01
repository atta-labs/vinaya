/**
 * The `task_status` and `task_escalation_read` handlers named in the
 * catalog's own `handlerBinding` (`harness/kernel/tools/catalog/task-tools.ts`).
 * Both validate their input against the catalog's own schema first, then
 * compose two sources: `task-status.ts`'s forge-touching reader (task
 * identity, PR number, frozen-brief presence — "the status reader" O2
 * names) and `read.ts`'s pure outbox reads (the timestamped, fresh/stale/
 * unknown observations). Neither handler writes anything or starts a
 * process.
 *
 * `task_start` (`start.ts`), `task_resume` (`resume.ts`) and `task_cancel`
 * (`cancel.ts`) are real handlers of their own, each in its own module —
 * this file also exports `resolveIssueForRef`, the SAME `TaskToolRef`
 * resolution `task_status`/`task_escalation_read` use, so those two mutating
 * handlers resolve a `{ tranche, id }` ref through the identical forge read
 * rather than a second, divergent implementation. It also exports
 * `readTaskIssueFacts` — the state-and-labels read `task_start` refuses a
 * standalone `{ issue }` target on — and
 * `resolveOpenTaskIssueForRef` — the start-side variant `task_start` uses to
 * resolve a PLANNED task whose brief is not frozen yet, over the open
 * tranche-labeled Issues the way `task run` preparation does; see that
 * function's own comment for why the two resolutions read differently. And
 * it exports `resolveRowForRef` — the whole status row behind a ref, which
 * `pr-read.ts`'s `task_pr_read` resolves its pull request from.
 */

import { execFileSync } from 'node:child_process'
import {
  DEFAULT_PAGE_LIMIT,
  TaskEscalationReadInputSchema,
  TaskStatusInputSchema,
  taskToolError,
  type TaskEscalationReadResult,
  type TaskStatusResult,
  type TaskToolError,
  type TaskToolRef
} from '@harness/kernel/tools/catalog/task-tools'
import { repeatUnansweredSync } from '@harness/workflow/tools/task-contract/brief-assembly'
import { findTrancheSlug } from '@harness/workflow/tools/task-contract/forge/labels'
import { resolveTaskIssueRef } from '@harness/workflow/tools/task-contract/forge/list-tasks'
import { runtimeDir } from '../driver/reviewer-dispatch.js'
import {
  gatherTaskStatusList,
  runWaitNote,
  taskStatusIdentityMatches,
  type TaskStatusRow,
  type TaskStatusSelector
} from './task-status.js'
import { classifyStateFreshness, describeTaskLoopState, paginate, readEscalationPacket, whereTheRunIs } from './read.js'

export type TaskToolCallResult<T> = { ok: true; result: T } | { ok: false; error: TaskToolError }

function ok<T>(result: T): TaskToolCallResult<T> {
  return { ok: true, result }
}

function fail<T>(error: TaskToolError): TaskToolCallResult<T> {
  return { ok: false, error }
}

/** The ONE matching rule, shared with the reader that decides which rows to build at all (`task-status.ts`'s `taskStatusIdentityMatches`) — so a ref can never select a different row here than the row the gather built for it. */
function refMatchesRow(ref: TaskToolRef, row: TaskStatusRow): boolean {
  return taskStatusIdentityMatches(ref, row)
}

/** How a ref reads in a refusal message: an Issue number, or a bracketed tranche slug and ordinal. Exported so `start.ts` names a target the same way this file's own refusals do, rather than formatting one of its own. */
export function describeTaskRef(ref: TaskToolRef): string {
  return 'issue' in ref ? `Issue #${ref.issue}` : `[${ref.tranche}] ${ref.id}`
}

// --- task_status -------------------------------------------------------------

/** The `state` phrase one `task_status` item carries: the run's state, and what a running run waits for. */
export function statusToolState(row: Pick<TaskStatusRow, 'state' | 'engine'>): string {
  return `${describeTaskLoopState(row.state)}${runWaitNote(row)}`
}

/**
 * `task-status.ts`'s own forge-touching entry point, called once per handler
 * invocation — the identical cost `vinaya task status` already pays for the same
 * information.
 *
 * A ref is passed STRAIGHT THROUGH to the reader rather than filtered out of a
 * full listing afterwards: the reader's per-row budgets (the pull-request facts
 * read, the confidence read) are spent in listing order, so a named read that
 * filtered after the fact could spend every slot on rows the caller never asked
 * about and then report the named row's own columns as unread.
 */
async function currentTaskStatusRows(selector: TaskStatusSelector = null): Promise<TaskStatusRow[]> {
  // `'skip'`: every caller of this function reads a row's Issue and its
  // pull-request NUMBER and nothing else, so the pull-request columns' own forge
  // read would be one `gh pr view` per invocation whose payload is discarded.
  return (await gatherTaskStatusList(selector, 'skip')).rows
}

export async function taskStatusHandler(input: unknown): Promise<TaskToolCallResult<TaskStatusResult>> {
  const parsed = TaskStatusInputSchema.safeParse(input)
  if (!parsed.success) return fail(taskToolError('validation', parsed.error.issues[0]?.message ?? 'invalid input'))
  const { task, cursor, limit } = parsed.data

  // The one read this handler makes — its rows AND the table rendered from them.
  // `task_status` is the one caller that wants the pull-request columns, so it is
  // the one that asks for them.
  const view = await gatherTaskStatusList(task ?? null, 'read')
  // `view.rows` already carries only what `task` selected (the reader filtered
  // before building), and this keeps the same rule as the one predicate either
  // side of that boundary applies.
  const matching = task ? view.rows.filter((row) => refMatchesRow(task, row)) : view.rows
  if (task && matching.length === 0) {
    return fail(taskToolError('precondition', `no open task matches ${describeTaskRef(task)}`))
  }

  const page = paginate(matching, cursor, limit ?? DEFAULT_PAGE_LIMIT)
  const observedAt = new Date().toISOString()
  const items = page.items.map((row) => ({
    task: row.tranche === 'backlog' ? { issue: row.issue } : { tranche: row.tranche, id: row.id },
    issue: row.issue,
    pr: row.pr ? row.pr.number : null,
    state: statusToolState(row),
    // Where the run is, straight off the same row the CLI table renders —
    // structured, so an Operator presents its own table rather than parsing
    // this one's state phrase (`whereTheRunIs`).
    ...whereTheRunIs(row),
    observedAt,
    freshness: classifyStateFreshness(row.state)
  }))

  // The reader's OWN table, not a second rendering of the same rows: it already
  // built one from these rows with the command's own renderer, over every MATCHED
  // row rather than the page above (a call with no `task` shows every open task in
  // the repository, whatever `limit` does to the structured items beside it).
  // Re-rendering took a second `now()` and `hostname()` for a footer already
  // computed, and threw the reader's own away.
  return ok({ items, nextCursor: page.nextCursor, table: view.table.join('\n') })
}

// --- task_escalation_read ------------------------------------------------

/**
 * `{ issue }` needs no forge call at all — the outbox is keyed by Issue
 * number directly. `{ tranche, id }` is resolved through the same rows
 * `task_status` reads, so a tranche-shaped ref that names no open task fails
 * the same way in every tool. Exported (not just used by
 * `task_escalation_read` below) so `resume.ts`/`cancel.ts` resolve a
 * `TaskToolRef` through this identical read rather than a second,
 * divergent implementation.
 *
 * A `not_started` row (a planned task whose brief `task run`'s preparation has
 * not frozen yet — now LISTED by `task_status` rather than omitted) is
 * deliberately not resolvable here: this resolver serves
 * `task_escalation_read`/`task_resume`/`task_cancel`, which only ever act on a
 * task that has already been prepared or has a run, and a planned task has
 * neither pause nor escalation to read. Only `task_start` acts on a planned
 * Issue, through its own `resolveOpenTaskIssueForRef` below — so a planned task
 * appears in the status list yet still fails these three the same "no open task
 * matches" way it always has.
 *
 * The gate is the view's own `briefFrozenIssues`, not a state kind. Once a
 * planned task with an accepted start reads `starting` rather than
 * `not_started`, no state kind means "prepared" any more — a PREPARED task
 * whose driver has not written its lock yet reads `starting` too, and it has a
 * pause and an escalation to read like any other prepared task. Gating on the
 * kinds instead would answer "no open task matches" for a task that is open,
 * listed and readable, purely because a start was in flight. The frozen-brief
 * set is the fact the invariant is actually about, and the reader already knows
 * it (see `TaskStatusListView.briefFrozenIssues` on why it rides on the view
 * rather than on each row).
 */
export async function resolveIssueForRef(ref: TaskToolRef): Promise<number | null> {
  if ('issue' in ref) return ref.issue
  // `'skip'` for the same reason `currentTaskStatusRows` skips: this resolution
  // reads an Issue number and the frozen-brief set, never a column.
  const { rows, briefFrozenIssues } = await gatherTaskStatusList(ref, 'skip')
  const row = rows.find((r) => r.tranche === ref.tranche && r.id === ref.id && briefFrozenIssues.has(r.issue))
  return row ? row.issue : null
}

/**
 * The whole status row behind a `TaskToolRef`, not just its Issue — the same
 * rows `task_status` reports, matched by the same two ref shapes, so a ref
 * that names no open task resolves to `null` here exactly as it does
 * everywhere else. Exported for `pr-read.ts`, which needs the row's PULL
 * REQUEST as well as its Issue: `task_pr_read` resolves the pull request it
 * reads from the selected task's own branch, and this row is where that
 * branch's open pull request is already recorded (`task-status.ts`'s
 * `findPrForRef`).
 *
 * Deliberately NOT what `resolveIssueForRef` above is built on: that function
 * short-circuits an `{ issue }` ref to its own number with no forge call at
 * all, which is what lets `task_escalation_read` answer a bare Issue straight
 * out of the outbox. A pull request cannot be read out of the outbox, so this
 * one always reads the rows.
 */
export async function resolveRowForRef(ref: TaskToolRef): Promise<TaskStatusRow | null> {
  return (await currentTaskStatusRows(ref)).find((row) => refMatchesRow(ref, row)) ?? null
}

// --- start-side resolution: open tranche-labeled Issues, frozen or not -------

/** Generous, not a bound — the same ceiling `task-status.ts`'s own open-Issue read uses; every repo this shipped against carries far fewer than this many simultaneously open task Issues. */
const OPEN_ISSUE_LIST_LIMIT = 200

type RawTaskIssue = { number: number; title: string; labels: Array<{ name: string }> }

/** Runs one `gh` read and returns its stdout; a failure carries `gh`'s stderr. */
export type GhRead = (args: string[]) => string

const runGh: GhRead = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/**
 * `{ tranche, id }` → Issue over EVERY open tranche-labeled Issue, whether or
 * not its brief has been frozen yet — the SAME resolution `vinaya task run
 * <tranche> <n>` preparation performs to find the Issue for an ordinal (an
 * open Issue labeled `vinaya/tranche:<slug>` whose title's ordinal matches
 * `<n>`), reusing the identical title/label parser (`resolveTaskIssueRef`,
 * the forge-state modules) rather than a second regex.
 *
 * This lives BESIDE `resolveIssueForRef` deliberately, and reads differently:
 * `resolveIssueForRef` resolves through the task-status list but skips its
 * `not_started` rows (a task with no frozen brief — now LISTED by `task_status`
 * as not started, but still not resolvable by that reader) — the reading
 * `task_status`/`task_escalation_read`/`task_resume`/`task_cancel` intend, since
 * those only ever act on a task that has already been prepared or has a run.
 * `task_start` is the one tool
 * that starts a task from a PLANNED Issue whose brief `task run`'s own
 * preparation has not frozen yet — so it must resolve over the pre-freeze
 * list, exactly as preparation does, or it could never confirm a launch it is
 * about to make. Changing `resolveIssueForRef` to do this instead would widen
 * what every other tool lists — so the two stay separate.
 *
 * `null` when no open tranche-labeled Issue resolves to this `{ tranche, id }`.
 * A raw `{ issue }` ref needs no forge read at all — it names its own Issue.
 */
export function resolveOpenTaskIssueForRef(
  ref: TaskToolRef,
  run: GhRead = runGh,
  wait?: (ms: number) => void
): number | null {
  if ('issue' in ref) return ref.issue
  const args = ['issue', 'list', '--state', 'open', '--json', 'number,title,labels']
  const raw = repeatUnansweredSync(() => run([...args, '--limit', String(OPEN_ISSUE_LIST_LIMIT)]), wait).trim()
  const issues = JSON.parse(raw) as RawTaskIssue[]
  for (const issue of issues) {
    const resolved = resolveTaskIssueRef(
      issue.title,
      issue.labels.map((l) => l.name)
    )
    if (resolved && resolved.trancheSlug === ref.tranche && resolved.taskId === ref.id) return issue.number
  }
  return null
}

/**
 * What the forge says about one Issue number, for a caller that was HANDED the
 * number rather than resolving it: whether it is still open, and the tranche it
 * belongs to (`null` for a standalone task Issue — the case `task_start`'s
 * `{ issue }` form accepts). `not_found` and `unreadable` are kept apart because
 * they mean opposite things to a caller: the first is a refusal the caller can
 * fix by naming a real Issue, the second is a forge read that failed and may
 * succeed on retry, and collapsing them would report a transient outage as a
 * bad input.
 */
export type TaskIssueFacts =
  | { kind: 'issue'; open: boolean; tranche: string | null }
  | { kind: 'not_found' }
  | { kind: 'unreadable'; detail: string }

/** GitHub's own words when the number names nothing — matched (case-insensitively) rather than trusting the exit code, which is the same for a missing Issue and a failed network call. */
const ISSUE_NOT_FOUND_PATTERNS = ['could not resolve to an issue', 'not found', 'no issue found']

/**
 * One `gh issue view` read — state and labels only. The tranche is read from
 * the LABEL alone (`findTrancheSlug`), never from the title: the label is what
 * decides a task's identity everywhere else in this codebase
 * (`task-status.ts`'s own `TaskRef`, `developerBranchFor`'s branch shape), and a
 * title that happens to look like `[slug] 3` on an unlabeled Issue must not
 * turn it into a tranche task.
 */
export function readTaskIssueFacts(issue: number, run: GhRead = runGh, wait?: (ms: number) => void): TaskIssueFacts {
  let raw: string
  try {
    raw = repeatUnansweredSync(() => run(['issue', 'view', String(issue), '--json', 'state,labels']), wait)
  } catch (err) {
    const detail = errorOutputOf(err)
    const haystack = detail.toLowerCase()
    if (ISSUE_NOT_FOUND_PATTERNS.some((pattern) => haystack.includes(pattern))) return { kind: 'not_found' }
    return { kind: 'unreadable', detail }
  }
  try {
    const parsed = JSON.parse(raw) as { state: string; labels: Array<{ name: string }> }
    return {
      kind: 'issue',
      open: parsed.state.toUpperCase() === 'OPEN',
      tranche: findTrancheSlug(parsed.labels.map((l) => l.name))
    }
  } catch (err) {
    return { kind: 'unreadable', detail: `could not parse gh issue view output: ${(err as Error).message}` }
  }
}

/** `execFileSync`'s own thrown error carries the child's stderr on `.stderr`; a plain `message` is the fallback for a spawn that never ran. */
function errorOutputOf(err: unknown): string {
  const stderr = (err as { stderr?: Buffer | string } | null)?.stderr
  const text = typeof stderr === 'string' ? stderr : stderr instanceof Buffer ? stderr.toString('utf8') : ''
  return (text.trim() || (err instanceof Error ? err.message : String(err))).trim()
}

export async function taskEscalationReadHandler(input: unknown): Promise<TaskToolCallResult<TaskEscalationReadResult>> {
  const parsed = TaskEscalationReadInputSchema.safeParse(input)
  if (!parsed.success) return fail(taskToolError('validation', parsed.error.issues[0]?.message ?? 'invalid input'))
  const { task, cursor, limit } = parsed.data

  const issue = await resolveIssueForRef(task)
  if (issue === null) return fail(taskToolError('precondition', `no open task matches ${describeTaskRef(task)}`))

  // A task with no pause record ever written is not an error (the catalog's
  // own boundary note) — it answers with an empty, unknown-freshness page.
  const packet = readEscalationPacket(runtimeDir(), issue)
  const items = packet ? [packet] : []
  const page = paginate(items, cursor, limit ?? DEFAULT_PAGE_LIMIT)
  return ok({
    items: page.items,
    nextCursor: page.nextCursor,
    observedAt: packet?.observedAt ?? new Date().toISOString(),
    freshness: packet?.freshness ?? 'unknown'
  })
}

// `task_start` (`start.ts`), `task_resume` (`resume.ts`) and `task_cancel`
// (`cancel.ts`) are real, caller-context-aware handlers of their own — see
// each module's header for why they live apart from the two pure reads
// above.
