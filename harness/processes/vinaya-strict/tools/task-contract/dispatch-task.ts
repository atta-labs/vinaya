/**
 * `prepareTask` — renders the brief from the Issue and the tree
 * (`assembleAndRenderBrief`, `lib/brief-assembly.ts`), refuses on any gap,
 * and posts it as a frozen `vinaya:brief:v<k>` Issue comment. Starts no agent —
 * see its own doc comment.
 *
 * `dispatchTask` composes `prepareTask` with the existing developer-start
 * half: with `--agent` given, it starts the Developer through `dispatchRole`
 * (`./dispatch.js`, a static import — there is no fallback path; a build
 * that cannot reach `dispatchRole` fails to compile). `@deprecated` in favor
 * of `task brief` (`prepareTask` alone) and `task run` (the future
 * unattended loop).
 *
 * The frozen comment is never edited or deleted: a plain call refuses a
 * second post on the same Issue, naming
 * the existing frozen brief; `--supersede` is the one sanctioned way to
 * correct a wrong one — it APPENDS a new, higher-versioned comment naming
 * its predecessor and a reason, never touching the original. Every reader of
 * "the frozen brief" resolves the newest version (`@attalabs/process-vinaya`'s
 * `resolveNewestFrozenBrief`) — `dispatchTask` (below) and the review loop
 * (the driver's `fetchFrozenBrief`) share the same resolver.
 *
 * Order matters: the Issue write gate and deterministic repairs run after
 * checkout freshness but before rendering. The existing-comment check then
 * precedes the frozen post; a refused candidate is never written.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FROZEN_BRIEF_V1_MARKER, briefMarkerFor, resolveNewestFrozenBrief } from './brief-validation'
import { briefHash } from './review-input-manifest'
import { isPrincipal } from './waiver-label'
import { boundaryPinnedFiles, parseIssueSurface } from './issue-validation'
import { parseRationaleFields } from './brief-render'
import { decideIssueAssignment } from '@harness/kernel/adapters/tracker/github-issues/issue-assignment'
import {
  dispatchRole,
  isAgentClass,
  resolveClassModel,
  type AgentClass
} from '../../loops/dev-review/dispatch/dispatch.js'
import {
  assembleAndRenderBrief,
  assembleAndRenderBriefForIssue,
  readReviewRecord,
  realReviewRecordReaders,
  repeatUnanswered,
  reviewRecordReason,
  type ReviewRecordReaders,
  type ReviewRecordVerdict,
  type TrancheForgeReads
} from './brief-assembly.js'
import {
  PLAN_REVIEW_RECORD_MARKER,
  describeAcceptedChange,
  judgePlanReviewRecord,
  newestPlanReviewRecord,
  refreshPlanReviewRecord,
  renderPlanReviewRecord,
  type IssueText
} from '../plan-review/record'
import { resolveTrustedPrincipals } from '../../integration/config/compose.js'
import {
  collectTaskIssueErrors,
  makeCheckError,
  markedCommentBody,
  readPinnedFileImporters,
  refuse,
  runIssueChecks,
  type UnreadTaskList,
  validateRenderedBriefForIssue
} from './forge/forge-write.js'
import {
  readUnchangedRenames,
  repairPlan,
  repairPreservesScope,
  waitForDependencies,
  type DependencyWaitClock
} from './plan-repair'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import { isForgeReadOversize } from '@harness/kernel/adapters/code-host/github/forge-read.js'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import type { Tracker } from '@harness/kernel/adapters/tracker/tracker'
import { emitCheckError } from '@harness/kernel/gates/checks/contract'

export { FROZEN_BRIEF_V1_MARKER, contentAfterTwoLines } from './brief-validation'
export { briefHash } from './review-input-manifest'
export { readIssueAgentAndModel } from './forge/forge-write'
import { identifyVendorFromModelShape, isPlainModelName } from './agent-model'
import { readIssueAgentAndModel } from './forge/forge-write'

/**
 * The coding-agent vendor `--agent` names — distinct from `agent-vendors.ts`'s
 * `AgentVendor` (which vendor's install-time artifact format `vinaya init`
 * scaffolds: `.claude/commands/`, `.gemini/commands/`, `.agents/skills/`).
 * That type has no `codex` member and its `skills` member is meaningless
 * here — dispatch targets a coding-agent CLI session, not an install
 * artifact format, so this is a deliberately separate, same-shaped type
 * rather than a reuse that would silently accept `--agent skills`.
 */
export const DISPATCH_AGENTS = ['claude', 'codex'] as const
export type DispatchAgent = (typeof DISPATCH_AGENTS)[number]

export type DispatchTaskInput = { tranche: string; n: number; agent?: DispatchAgent; model?: string }
export type DispatchTaskResult = { posted: boolean; commentUrl: string | null; brief: string }

/** Thrown for every refusal — the CLI shim (`taskDispatchCommand`) lets it
 * propagate to `index.ts`'s own top-level catch, which prints and exits 1;
 * a direct caller (a test, `runTask` later) catches it like any `Error`. */
export class DispatchTaskError extends Error {}

/** A value a dependency may return at once or later: synchronous fixtures stay valid beside the asynchronous tracker-backed defaults. */
export type MaybePromise<T> = T | Promise<T>

type IssueComment = { body: string; url: string; author: string | null }

/** Supplies the tracker one call reads or writes through; production resolves the repository's own, tests hand one in. */
export type DispatchTrackerSource = () => Promise<Tracker>

/** The production source: the repository's tracker from `resolveTracker`, resolved on first use; a failed resolution is retried, never cached. */
export function repositoryTrackerSource(): DispatchTrackerSource {
  let pending: Promise<Tracker> | undefined
  return () => {
    if (pending === undefined) {
      const attempt = (async () => {
        const repo = await resolveRepo()
        if (repo === null) {
          throw new DispatchTaskError('could not resolve this repository (`owner/name`) to reach its tracker.')
        }
        return resolveTracker(`${repo.owner}/${repo.repo}`)
      })()
      pending = attempt
      attempt.catch(() => {
        if (pending === attempt) pending = undefined
      })
    }
    return pending
  }
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The innermost cause of a tracker failure, so a read-ceiling or parse diagnostic survives the tracker's own error. */
function rootCause(err: unknown): unknown {
  let current = err
  for (let depth = 0; depth < 5; depth++) {
    const cause = (current as { cause?: unknown } | null)?.cause
    if (cause === undefined || cause === null) break
    current = cause
  }
  return current
}

/** Names the tracker's task for an Issue number; the GitHub tracker's reference is that number in decimal. */
export type DispatchTaskRefFor = (issue: number) => string

const decimalTaskRef: DispatchTaskRefFor = (issue) => String(issue)

/** What dispatch asks of one tracker; each operation is one call on the tracker contract. A read that gets no answer is repeated (`repeatUnanswered`); a write is made once. */
export type DispatchTrackerOps = {
  fetchIssueComments: (n: number) => Promise<IssueComment[]>
  fetchIssueBody: (n: number) => Promise<string>
  fetchIssueLabels: (n: number) => Promise<string[]>
  /** The Issue's assignee logins, or `null` when they cannot be read. */
  fetchIssueAssignees: (n: number) => Promise<string[] | null>
  /** The tracker's authenticated login, or `null` when unresolvable. */
  currentLogin: () => Promise<string | null>
  addAssignee: (issue: number, login: string) => Promise<void>
  writeBody: (issue: number, body: string) => Promise<void>
  /** Posts `markedCommentBody(marker, body)` and returns the tracker's own comment URL; throws on failure. */
  postMarkedCommentOrThrow: (issue: number, marker: string, body: string) => Promise<string>
  /** The same post; a failure is the repository's hard refusal (emit the finding, exit 1). */
  postMarkedComment: (issue: number, marker: string, body: string) => Promise<string>
}

export function createDispatchTrackerOps(
  source: DispatchTrackerSource,
  taskRef: DispatchTaskRefFor = decimalTaskRef,
  wait?: (ms: number) => Promise<void>
): DispatchTrackerOps {
  // Resolving the tracker is part of each read, so it is repeated with it.
  const read = <T>(call: (tracker: Tracker) => Promise<T>): Promise<T> =>
    repeatUnanswered(async () => call(await source()), wait)
  const postOrThrow = async (issue: number, marker: string, body: string): Promise<string> => {
    const tracker = await source()
    return (await tracker.postComment(taskRef(issue), markedCommentBody(marker, body))).url
  }
  return {
    async fetchIssueComments(n) {
      try {
        const comments = await read((tracker) => tracker.listComments(taskRef(n)))
        return comments.map((c) => ({ body: c.body, url: c.url, author: c.author }))
      } catch (err) {
        const cause = rootCause(err)
        if (isForgeReadOversize(cause)) {
          throw new DispatchTaskError(
            `${cause.message} Cannot check for an existing brief — refusing rather than risking a duplicate.`
          )
        }
        if (cause instanceof SyntaxError) throw new DispatchTaskError(`could not parse Issue #${n}'s comments listing.`)
        throw new DispatchTaskError(
          `could not fetch Issue #${n}'s comments to check for an existing brief — refusing rather than risking a duplicate: ${errorMessage(err)}`
        )
      }
    },
    async fetchIssueBody(n) {
      try {
        const task = await read((tracker) => tracker.getTask(taskRef(n)))
        if (task === null) throw new Error(`no Issue #${n}`)
        return task.body ?? ''
      } catch (err) {
        throw new DispatchTaskError(
          `could not fetch Issue #${n}'s body to resolve its suggested agent-class or run its write gate: ${errorMessage(err)}`
        )
      }
    },
    async fetchIssueLabels(n) {
      try {
        const task = await read((tracker) => tracker.getTask(taskRef(n)))
        if (task === null) throw new Error(`no Issue #${n}`)
        return [...task.labels]
      } catch (err) {
        throw new DispatchTaskError(`could not fetch Issue #${n}'s labels to run its write gate: ${errorMessage(err)}`)
      }
    },
    async fetchIssueAssignees(n) {
      try {
        const task = await read((tracker) => tracker.getTask(taskRef(n)))
        return task === null ? null : task.assignees.filter(Boolean)
      } catch {
        return null
      }
    },
    async currentLogin() {
      try {
        const login = (await read((tracker) => tracker.authenticatedUser())).trim()
        return login || null
      } catch {
        return null
      }
    },
    async addAssignee(issue, login) {
      await (await source()).updateTask(taskRef(issue), { assignees: [login] })
    },
    async writeBody(issue, body) {
      await (await source()).updateTask(taskRef(issue), { body })
    },
    postMarkedCommentOrThrow: postOrThrow,
    async postMarkedComment(issue, marker, body) {
      try {
        return await postOrThrow(issue, marker, body)
      } catch (err) {
        return refuse([
          makeCheckError(
            'forge-comment',
            `Could not post comment on issue ${issue} (tracker): ${errorMessage(err)}`,
            'Check `gh auth status` and network, then retry.'
          )
        ])
      }
    }
  }
}

const defaultOps: DispatchTrackerOps = createDispatchTrackerOps(repositoryTrackerSource())

export function fetchIssueComments(n: number): Promise<IssueComment[]> {
  return defaultOps.fetchIssueComments(n)
}

/** Same allowlist machinery every principal-authored-comment reader in this codebase shares (the driver's identical `principalAllowlist`); throws `PrincipalsUnresolvedError` when no list resolves. */
function principalAllowlist(): string[] {
  return resolveTrustedPrincipals()
}

/**
 * O2 — grades `body` against the SAME Issue write gate `task_issue_create`/`issue
 * edit` already enforce (`forge-write.ts`'s `collectTaskIssueErrors`), so a
 * defect that gate would refuse (a bad title, a blast-radius violation, a
 * whole-suite Test plan line, a Surface glob that resolves to no tracked
 * file, …) is refused here too, before a brief ever freezes from `body`.
 * `milestoneSource: { kind: 'edit', issueRef }` mirrors `issueEditCommand`'s
 * own validate-only call: grading an EXISTING Issue's current (or
 * about-to-be-written) body against itself, never a create.
 *
 * A `severity: 'warning'` finding (an unmerged Depends-on, an open
 * Conflicts-with PR, a pinned-file overlap under the collision threshold) is
 * reported but never refuses on its own — the same split `validateTaskIssue`
 * itself applies; a real `error` finding throws, naming every finding,
 * warnings included. Warnings are EMITTED here rather than discarded: the
 * pinned-file collision gate's whole under-threshold half is a warning, and a
 * dispatch that swallowed it would tell the Operator nothing about the work
 * already in flight on these files.
 *
 * The collision comparison runs here against OPEN PULL REQUESTS ONLY
 * (`collisionScope`). At dispatch the other open task Issues are plans, not
 * edits — serializing against a plan that may never be dispatched costs a
 * whole task for nothing — while an open pull request is someone's branch
 * touching these files right now.
 *
 * A task list that cannot be read skips the brief render by default, as this
 * gate's scope does; a caller about to write `body` as new text passes
 * `onUnreadTaskList: 'refuse'`.
 */
export async function validateIssueWriteGate(
  body: string,
  labels: string[],
  issue: number,
  retryCommand: string,
  opts: { onUnreadTaskList?: UnreadTaskList; forgeReads?: Pick<TrancheForgeReads, 'tranche'> } = {}
): Promise<void> {
  const { forgeReads } = opts
  const { errors } = await collectTaskIssueErrors(
    body,
    null,
    labels,
    retryCommand,
    issue,
    { kind: 'edit', issueRef: String(issue) },
    forgeReads && {
      computeRenderedBriefErrors: (input) => validateRenderedBriefForIssue({ ...input, forgeReads }),
      runIssueChecks
    },
    'pull-requests',
    opts.onUnreadTaskList
  )
  const blocking = errors.filter((e) => e.severity !== 'warning')
  if (blocking.length === 0) {
    for (const e of errors) emitCheckError(e)
    return
  }
  throw new DispatchTaskError(
    `Issue #${issue}'s write gate refused — needs a ruling on the following findings, the same findings \`task_issue_edit\` would report:\n${errors
      .map((e) => `  - [${e.severity}] [${e.check}] ${e.message}`)
      .join('\n')}`
  )
}

/** The real, forge-reading default for `PrepareTaskDeps.runIssueWriteGate`/`PrepareIssueTaskDeps.runIssueWriteGate` — fetches Issue `issue`'s live body and labels, then grades them with `validateIssueWriteGate`. */
export async function runIssueWriteGate(
  issue: number,
  retryCommand: string,
  ops: DispatchTrackerOps = defaultOps,
  forgeReads?: Pick<TrancheForgeReads, 'tranche'>
): Promise<void> {
  const body = await ops.fetchIssueBody(issue)
  const labels = await ops.fetchIssueLabels(issue)
  await validateIssueWriteGate(body, labels, issue, retryCommand, { forgeReads })
}

export type DispatchRepairDeps = {
  collect: (body: string, labels: string[], issue: number, retryCommand: string) => Promise<CheckError[]>
  importers: typeof readPinnedFileImporters
  renames: (body: string) => ReturnType<typeof readUnchangedRenames>
  writeBody: (issue: number, body: string) => MaybePromise<void>
  postRepair: (issue: number, reasons: string[]) => MaybePromise<void>
  /** Keeps current review records current across a written repair; absent, a repair leaves every record as it was. */
  records?: RecordRefreshDeps
}

/** What keeping review records current across a repair needs from the forge. */
export type RecordRefreshDeps = {
  readers: ReviewRecordReaders
  /** Posts a review record comment (the text below its marker line) on Issue `issue` as the dispatching principal; throws on failure. */
  postRecord: (issue: number, body: string) => MaybePromise<void>
}

/** The tracker-backed record posting: a failure throws, and the refresh reports it as a stale record. */
function recordRefreshDepsFor(ops: DispatchTrackerOps): RecordRefreshDeps {
  return {
    readers: realReviewRecordReaders,
    postRecord: async (issue, body) => {
      await ops.postMarkedCommentOrThrow(issue, PLAN_REVIEW_RECORD_MARKER, body)
    }
  }
}

type PlannedRecordRefresh = { issue: number; body: string; note: string }

const normalizeEndings = (text: string): string => text.replace(/\r\n?/g, '\n')

/**
 * The review records a repair of Issue `issue` into `repairedBody` would keep
 * current, judged against the text as it is before the repair: the repaired
 * task's own record and the record of each task it names, each only when it is
 * current now. Reads only; a read that fails, or a record that is missing,
 * stale or names a task whose text could not be read, plans nothing for it.
 */
function planRecordRefreshes(
  issue: number,
  repairedBody: string,
  readers: ReviewRecordReaders
): { plans: PlannedRecordRefresh[] } | null {
  try {
    const principals = readers.principals()
    const before = readers.readIssue(issue)
    const after: IssueText = { title: before.title, body: repairedBody, labels: before.labels }
    const texts = new Map<number, IssueText>([[issue, before]])
    const textOf = (n: number): IssueText => {
      const known = texts.get(n)
      if (known !== undefined) return known
      const text = readers.readIssue(n)
      texts.set(n, text)
      return text
    }
    // A text as it will be once the repair is written: the repaired task's own is the repaired one.
    const afterTexts = (names: readonly number[]): Map<number, IssueText> =>
      new Map(names.map((n) => [n, n === issue ? after : textOf(n)]))
    const planFor = (n: number): PlannedRecordRefresh | null => {
      const comments = readers.readComments(n)
      const record = newestPlanReviewRecord(comments, principals)
      if (record === null) return null
      const names = record.related.map((r) => r.issue)
      const state = judgePlanReviewRecord({
        comments,
        principals,
        live: textOf(n),
        related: new Map(names.map((r) => [r, textOf(r)])),
        questionVersion: readers.questionVersion
      })
      if (state.state !== 'current') return null
      const refreshed = refreshPlanReviewRecord(record, n === issue ? after : textOf(n), afterTexts(names))
      if (refreshed === null) return null
      const accepted = (state.accepted ?? []).map(describeAcceptedChange)
      return {
        issue: n,
        body: renderPlanReviewRecord(refreshed),
        note:
          `the review record on Issue #${n} was refreshed against the repaired text` +
          (accepted.length > 0 ? ` (it had accepted without review: ${accepted.join('; ')})` : '')
      }
    }
    const own = planFor(issue)
    if (own === null) return { plans: [] }
    const plans = [own]
    const ownRecord = newestPlanReviewRecord(readers.readComments(issue), principals)
    for (const r of ownRecord?.related ?? []) {
      try {
        const rc = newestPlanReviewRecord(readers.readComments(r.issue), principals)
        if (rc === null || !rc.related.some((x) => x.issue === issue)) continue
        const plan = planFor(r.issue)
        if (plan !== null) plans.push(plan)
      } catch {
        // its record is left as it was: the start refuses on it as it does today
      }
    }
    return { plans }
  } catch {
    return null
  }
}

/**
 * Posts each planned record, only once the repaired body is live: the Issue is
 * read again and its body must equal the repaired one, so a record never
 * vouches for a text that was not the one repaired. Returns one line per record
 * posted or left stale, for the repair comment.
 */
async function postRecordRefreshes(
  issue: number,
  repairedBody: string,
  planned: { plans: PlannedRecordRefresh[] },
  deps: RecordRefreshDeps
): Promise<string[]> {
  if (planned.plans.length === 0) return []
  try {
    if (normalizeEndings(deps.readers.readIssue(issue).body).trimEnd() !== normalizeEndings(repairedBody).trimEnd()) {
      return [`no review record was refreshed: Issue #${issue} was not the repaired text when read back`]
    }
  } catch (err) {
    return [`no review record was refreshed: Issue #${issue} could not be read back: ${errorMessage(err)}`]
  }
  const lines: string[] = []
  for (const p of planned.plans) {
    try {
      await deps.postRecord(p.issue, p.body)
      lines.push(p.note)
    } catch (err) {
      lines.push(`the review record on Issue #${p.issue} could not be refreshed and stays stale: ${errorMessage(err)}`)
    }
  }
  return lines
}

/** The repair seams over one tracker: the gate collection and importer reads stay as they were; edits and comments go through the tracker. */
export function createRepairDeps(ops: DispatchTrackerOps): DispatchRepairDeps {
  return {
    collect: async (body, labels, issue, retry) =>
      (
        await collectTaskIssueErrors(
          body,
          null,
          labels,
          retry,
          issue,
          { kind: 'edit', issueRef: String(issue) },
          undefined,
          'pull-requests'
        )
      ).errors,
    importers: readPinnedFileImporters,
    renames: (body) => readUnchangedRenames(process.cwd(), boundaryPinnedFiles(body)),
    writeBody: (issue, body) => ops.writeBody(issue, body),
    records: recordRefreshDepsFor(ops),
    postRepair: async (issue, reasons) => {
      await ops.postMarkedComment(
        issue,
        '<!-- vinaya:plan-repair:v1 -->',
        `Dispatch repaired the Issue before creating a worktree:\n${reasons.map((r) => `- ${r}`).join('\n')}`
      )
    }
  }
}

/** The dispatch edit is validated through the same gate, atomically kept only on a passing candidate. */
export async function repairIssueAtDispatch(
  issue: number,
  body: string,
  labels: string[],
  retryCommand: string,
  deps: DispatchRepairDeps = createRepairDeps(defaultOps)
): Promise<string> {
  const findings = await deps.collect(body, labels, issue, retryCommand)
  if (!findings.some((e) => e.severity !== 'warning')) {
    for (const finding of findings) emitCheckError(finding)
    return body
  }
  const repaired = await repairPlan({
    body,
    findings,
    importers: deps.importers,
    renames: deps.renames(body),
    validate: (candidate) => deps.collect(candidate, labels, issue, retryCommand)
  })
  if (!repaired || !repairPreservesScope(body, repaired.body)) {
    throw new DispatchTaskError(
      `Issue #${issue}'s write gate refused — needs a ruling on:\n${findings.map((e) => `  - [${e.check}] ${e.message}`).join('\n')}`
    )
  }
  // Judged before the write: a record already stale stays a refusal, and only a current one is refreshed.
  const planned = deps.records ? planRecordRefreshes(issue, repaired.body, deps.records.readers) : null
  await deps.writeBody(issue, repaired.body)
  const refreshed =
    deps.records && planned ? await postRecordRefreshes(issue, repaired.body, planned, deps.records) : []
  await deps.postRepair(issue, [...repaired.reasons, ...refreshed])
  return repaired.body
}

/**
 * Strips a directory-level glob down to the bare path `globCoversPath`
 * itself compares — a trailing `/**`/`/*` and any trailing slash — so this
 * module's own ancestor/descendant checks agree with `globCoversPath` about
 * what "the same directory" means, without importing its private regex.
 */
function normalizeSurfaceGlob(glob: string): string {
  return glob.replace(/\/\*\*?$/, '').replace(/\/+$/, '')
}

/**
 * An `out:` glob equal to, or nested inside (covered by), an
 * added glob is dropped: the widen itself now subsumes it, so keeping it
 * would leave the newly-widened directory partly shadowed by an exclusion
 * the Planner's own edit just made redundant (Origin: a directory moved
 * from `out:` to `in:` stayed excluded because `out:` still named it
 * verbatim). An `out:` glob that is instead a genuine ANCESTOR of an added
 * glob is broader than what was added and still excludes it after the
 * widen — never silently dropped (Traps to avoid: a broader `out:` glob is
 * never removed just because a narrower path beneath it widened); reported
 * as `stillExcluded` so the caller can refuse naming both.
 */
function spliceOutGlobs(
  outGlobs: string[],
  addedGlobs: string[]
): { newOut: string[]; stillExcluded: { addedGlob: string; outGlob: string }[] } {
  const normalizedAdded = addedGlobs.map((g) => ({ raw: g, norm: normalizeSurfaceGlob(g) }))
  const newOut = outGlobs.filter((outGlob) => {
    const o = normalizeSurfaceGlob(outGlob)
    return !normalizedAdded.some(({ norm: a }) => o === a || o.startsWith(`${a}/`))
  })
  const stillExcluded: { addedGlob: string; outGlob: string }[] = []
  for (const { raw: addedGlob, norm: a } of normalizedAdded) {
    const outGlob = newOut.find((o) => a.startsWith(`${normalizeSurfaceGlob(o)}/`))
    if (outGlob) stillExcluded.push({ addedGlob, outGlob })
  }
  return { newOut, stillExcluded }
}

/**
 * Applies each `{match, newLine}` splice to `text`, in descending index
 * order — so replacing one matched line's range never shifts the offset a
 * still-pending splice was computed against. Shared by `widenSurfaceInLine`
 * below, which now moves both the `in:` and the `out:` line in one pass.
 */
function spliceLines(text: string, splices: { match: RegExpExecArray; newLine: string }[]): string {
  return [...splices]
    .sort((a, b) => b.match.index - a.match.index)
    .reduce(
      (acc, { match, newLine }) => acc.slice(0, match.index) + newLine + acc.slice(match.index + match[0].length),
      text
    )
}

/**
 * O3 — the same directory-level `## Surface` grammar `parseIssueSurface`
 * validates, spliced rather than re-parsed: only the `in:`/`out:` lines'
 * own text changes, so a caller comparing `oldBody`/`newBody` with
 * `frozenSectionsChanged` sees exactly one section move — never `##
 * Objectives`/`## Parts`/`## Documentation`, which this function never
 * touches. Widen-only for `in:`: `addedGlobs` are unioned onto whatever
 * `in:` already lists, never replacing or dropping an existing glob — a
 * Planner broadening a frozen Surface can never accidentally narrow it in
 * the same breath. `out:` is narrow-only, in the opposite direction: a
 * glob the widen itself subsumes is dropped from `out:`
 * (`spliceOutGlobs`, above); an `out:` glob broader than an added glob
 * still excludes it, and that refuses the whole widen rather than
 * proceeding with a Surface the pre-push scope check would still reject.
 */
export function widenSurfaceInLine(
  body: string,
  addedGlobs: string[]
): { newBody: string; newIn: string[]; newOut: string[] } {
  const surface = parseIssueSurface(body)
  if (!surface.ok) {
    throw new DispatchTaskError(`cannot widen \`## Surface\` — the section does not parse: ${surface.errors.join(' ')}`)
  }
  const headingMatch = /^##[ \t]*Surface[ \t]*$/im.exec(body)
  if (!headingMatch) {
    throw new DispatchTaskError('cannot widen `## Surface` — no `## Surface` heading found in the body.')
  }
  const afterHeadingStart = headingMatch.index + headingMatch[0].length
  const afterHeading = body.slice(afterHeadingStart)
  const nextHeading = /^##[ \t]/m.exec(afterHeading)
  const sectionEnd = nextHeading ? afterHeadingStart + nextHeading.index : body.length
  const section = body.slice(afterHeadingStart, sectionEnd)

  const inLineMatch = /^in:\s*(.+)$/im.exec(section)
  if (!inLineMatch) {
    throw new DispatchTaskError('cannot widen `## Surface` — no `in:` line found in the section.')
  }
  const outLineMatch = /^out:\s*(.+)$/im.exec(section)
  if (!outLineMatch) {
    throw new DispatchTaskError('cannot widen `## Surface` — no `out:` line found in the section.')
  }

  const newIn = [...new Set([...surface.value.in, ...addedGlobs])]
  const { newOut, stillExcluded } = spliceOutGlobs(surface.value.out, addedGlobs)
  if (stillExcluded.length > 0) {
    throw new DispatchTaskError(
      `cannot widen \`## Surface\` — ${stillExcluded
        .map((s) => `\`${s.addedGlob}\` still falls under the broader \`out:\` glob \`${s.outGlob}\``)
        .join('; ')}.`
    )
  }

  const newInLine = `in: ${newIn.join(', ')}`
  const newOutLine = `out: ${newOut.length > 0 ? newOut.join(', ') : '—'}`
  const newSection = spliceLines(section, [
    { match: inLineMatch, newLine: newInLine },
    { match: outLineMatch, newLine: newOutLine }
  ])
  const newBody = body.slice(0, afterHeadingStart) + newSection + body.slice(sectionEnd)
  return { newBody, newIn, newOut }
}

/**
 * Grades the body a widen WOULD write, and writes nothing: Issue `issue`'s
 * live body widened by `widenSurfaceInLine` (whose refusal — an added glob
 * still under a broader `out:` glob — propagates verbatim), then the same
 * write gate `widenSurface` runs before its own edit. A caller that must
 * refuse before any supersede posts runs this first, so a widening the gate
 * refuses leaves the Issue and its frozen briefs exactly as they were. It
 * grades a new text, so a task list that cannot be read refuses it.
 */
export async function gradeWidenedSurface(
  issue: number,
  addedGlobs: string[],
  retryCommand: string,
  ops: DispatchTrackerOps = defaultOps,
  forgeReads?: Pick<TrancheForgeReads, 'tranche'>
): Promise<void> {
  const body = await ops.fetchIssueBody(issue)
  const labels = await ops.fetchIssueLabels(issue)
  const { newBody } = widenSurfaceInLine(body, addedGlobs)
  await validateIssueWriteGate(newBody, labels, issue, retryCommand, { onUnreadTaskList: 'refuse', forgeReads })
}

/**
 * The real, forge-reading default for `PrepareTaskDeps.widenSurface`/
 * `PrepareIssueTaskDeps.widenSurface` — fetches Issue `issue`'s live body and
 * labels, widens `## Surface`'s `in:` list with `addedGlobs`
 * (`widenSurfaceInLine`), grades the WIDENED body through the same write
 * gate `runIssueWriteGate` runs (never the frozen-section-change refusal —
 * this is the sanctioned, versioned-by-supersede widen `## Surface` itself
 * has no other self-serve edit path for), then writes it.
 */
async function widenSurface(
  issue: number,
  addedGlobs: string[],
  retryCommand: string,
  ops: DispatchTrackerOps = defaultOps,
  forgeReads?: Pick<TrancheForgeReads, 'tranche'>
): Promise<void> {
  const body = await ops.fetchIssueBody(issue)
  const labels = await ops.fetchIssueLabels(issue)
  const { newBody } = widenSurfaceInLine(body, addedGlobs)
  await validateIssueWriteGate(newBody, labels, issue, retryCommand, { onUnreadTaskList: 'refuse', forgeReads })
  try {
    await ops.writeBody(issue, newBody)
  } catch (err) {
    if (err instanceof DispatchTaskError) throw err
    throw new DispatchTaskError(`could not write the widened \`## Surface\` to Issue #${issue}: ${errorMessage(err)}`)
  }
}

/**
 * Pulls the leading `high`/`mid`/`fast` word out of the Issue's own
 * "Suggested agent-class" rationale field (`**Suggested agent-class** —
 * mid — <reason>`, `harness/processes/vinaya-strict/thinking/planner/doctrine.md`) — `parseRationaleFields`
 * (`@attalabs/process-vinaya`) returns the whole labeled field, label included, so
 * this strips the label and keeps only the class word. `null` when the
 * field is absent, unparseable, or names a word outside the three-value
 * vocabulary — never a guess.
 */
export function extractAgentClass(rawRationaleField: string): AgentClass | null {
  const m = /agent-class\**\s*[—–-]\s*(\w+)/i.exec(rawRationaleField)
  const word = m?.[1]?.toLowerCase()
  return word !== undefined && isAgentClass(word) ? word : null
}

/**
 * O3 — the pure resolution core, exported so it is directly testable with no
 * forge I/O (a real review finding: every existing `dispatchTask` test fakes
 * this decision out entirely, so this real logic was never exercised). An
 * explicit `--model` always wins (never re-derived or overridden) — that
 * includes an "unacceptable" one: this function never refuses or sanitizes a
 * model by its shape, it only decides which value reaches `dispatchRole`;
 * the actual by-name refusal is `dispatchRole`'s own job (`dispatch.ts`'s
 * `identifyVendorFromModelShape`, O4), so an explicit value is passed through
 * completely unchanged, wrong-vendor-shaped or not, rather than laundered
 * into something that would slip past that check. Absent an explicit model,
 * `rawRationaleField` (the Issue's own already-fetched "Suggested
 * agent-class" text, or `undefined` when it couldn't be fetched/doesn't
 * exist) is parsed for its class and resolved through this vendor's own
 * class-to-model table (`resolveClassModel`). `undefined` when no explicit
 * model was given AND either the class can't be read or this vendor has no
 * verified mapping for it — `dispatchRole` then omits `--model` entirely,
 * the same as today, rather than inventing a value.
 */
export function resolveModelFromRationale(
  agent: DispatchAgent,
  rawRationaleField: string | undefined,
  explicitModel: string | undefined
): string | undefined {
  if (explicitModel !== undefined) return explicitModel
  const agentClass = rawRationaleField !== undefined ? extractAgentClass(rawRationaleField) : null
  if (agentClass === null) return undefined
  return resolveClassModel(agent, agentClass) ?? undefined
}

/** Where the model of one start comes from: the command line, the Issue's `**Model:**` line, its agent-class, or the agent's own default. */
export type ModelSource = 'command-line' | 'model-line' | 'agent-class' | 'agent-default'

/** An Issue's model line no start may use. Only an edit of the Issue clears it. */
export class ModelLineRefused extends DispatchTaskError {
  readonly startRefusalKind = 'task_not_ready'
}

/**
 * Refuses the header's model line when it is not a plain model name, or names a model of the other agent than
 * the header's own — the comparison the Issue write makes, repeated because the header reader does not make it.
 */
function refuseUnusableModelLine(issue: number, header: { agent: DispatchAgent; model?: string }): void {
  const { agent, model } = header
  if (model === undefined) return
  const line = `Issue #${issue}'s \`**Model:**\` line (${JSON.stringify(model)})`
  if (!isPlainModelName(model)) {
    throw new ModelLineRefused(
      `${line} names a model that is not a plain model name — correct or remove that line, then start again.`
    )
  }
  const vendor = identifyVendorFromModelShape(model)
  if (vendor !== null && vendor !== agent) {
    throw new ModelLineRefused(
      `${line} names a ${vendor} model for the \`${agent}\` agent — correct or remove that line, then start again.`
    )
  }
}

/**
 * The model one start runs on, and where it comes from: an explicit model, which reads no Issue; else the
 * `**Model:**` line of the Issue's header, when its `**Agent:**` line names the agent the run starts on; else the
 * suggested agent-class through this vendor's table (`resolveModelFromRationale`); else none, so the agent's own
 * default applies. The Issue is read once for both. `report` receives the source.
 *
 * Shared by `task dispatch` and `runTask`, so the two can never disagree.
 */
export async function resolveModelForDispatch(
  agent: DispatchAgent,
  issue: number,
  explicitModel: string | undefined,
  report?: (source: ModelSource) => void,
  ops: DispatchTrackerOps = defaultOps
): Promise<string | undefined> {
  if (explicitModel !== undefined) {
    report?.('command-line')
    return explicitModel
  }
  const body = await ops.fetchIssueBody(issue)
  const header = readIssueAgentAndModel(body)
  if (header !== null) refuseUnusableModelLine(issue, header)
  if (header?.agent === agent && header.model !== undefined) {
    report?.('model-line')
    return header.model
  }
  const model = resolveModelFromRationale(agent, parseRationaleFields(body).suggestedAgentClass, undefined)
  report?.(model === undefined ? 'agent-default' : 'agent-class')
  return model
}

/**
 * The NEWEST principal-authored frozen-brief comment on Issue `n`, or
 * `null` — `@attalabs/process-vinaya`'s `resolveNewestFrozenBrief`, never a
 * v1-only scan: a supersession is an
 * APPENDED comment, so the guard below (and `--supersede`'s own predecessor
 * lookup) must see the highest version posted, not the first.
 */
async function findExistingFrozenBrief(
  n: number,
  ops: DispatchTrackerOps = defaultOps,
  principals: () => string[] = principalAllowlist
): Promise<(IssueComment & { version: number }) | null> {
  return resolveNewestFrozenBrief(await ops.fetchIssueComments(n), principals())
}

/**
 * Writes `prompt` to a fresh temp file and calls `fn` with its path,
 * removing the file (and its directory) afterward regardless of outcome —
 * `dispatchRole`'s real `DispatchOpts.promptFile` is required even though
 * every vendor's own invocation reads the prompt from `prompt`/stdin, not
 * this file, today.
 */
async function withPromptFile<T>(prompt: string, fn: (promptFile: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-dispatch-prompt-'))
  const promptFile = join(dir, 'prompt.md')
  writeFileSync(promptFile, prompt, 'utf8')
  try {
    return await fn(promptFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export type DispatchAuthorization = { authorized: boolean; login: string | null }

/**
 * `process.md`'s own Phase 5 ("Who: Principal, or delegated Brief Author
 * within ratification-window scope") names dispatch itself as a Principal
 * action, not only the `--agent` session-start it can optionally trigger —
 * freezing a brief onto an Issue is the "todo → in-flight" transition, and
 * every automated dispatch already runs under the Principal's own `gh`
 * identity (the same posture every other write in this model takes), so
 * gating the whole command costs no real automation path. Found live
 * (security review, round `1`): the first cut gated only `--agent`, leaving
 * plain posting open to any actor with `gh` write access — precisely the
 * gap a real by-hand recovery once exploited, posting
 * a comment `dispatchTask` never authorized. Checked BEFORE anything
 * else — no render, no forge read, no post — mirroring
 * `refuseUnlessPrincipal`'s own fail-closed posture (`lib/forge-write.ts`,
 * `pr rule`/`task_objectives_edit`): an unresolvable identity refuses the
 * same as a disallowed one.
 */
export async function resolveDispatchAuthorization(
  ops: DispatchTrackerOps = defaultOps,
  principals: () => string[] = resolveTrustedPrincipals
): Promise<DispatchAuthorization> {
  const login = await ops.currentLogin()
  const allowlist = principals()
  return { authorized: login !== null && isPrincipal(login, allowlist), login }
}

export type IssueAssignmentDeps = {
  /** The Issue's current assignee logins, or `null` when they cannot be read. */
  fetchAssignees: (issue: number) => MaybePromise<string[] | null>
  /** The identity the tracker is authenticated as, or `null` when unresolvable. */
  currentLogin: () => MaybePromise<string | null>
  /** Adds `login` as an assignee; throws on failure. */
  addAssignee: (issue: number, login: string) => MaybePromise<void>
  warn: (message: string) => void
}

/** The assignment seams over one tracker; the warning-only policy stays in `assignIssueAtRunStart`. */
export function createIssueAssignmentDeps(ops: DispatchTrackerOps): IssueAssignmentDeps {
  return {
    fetchAssignees: (issue) => ops.fetchIssueAssignees(issue),
    currentLogin: () => ops.currentLogin(),
    addAssignee: (issue, login) => ops.addAssignee(issue, login),
    warn: (message) => console.error(message)
  }
}

/**
 * Assigns the task's Issue to the identity `gh` is authenticated as when a
 * task run starts and the Issue has no assignee yet — the dispatch-visibility
 * signal the Brain reads. Joins `prepareTask`'s Issue writes: by the time
 * `runTask` calls this, preparation has already refused a non-Principal
 * identity. An Issue with any assignee is left as it is. Never throws: a
 * failed read, an unresolvable identity or a failed write prints one warning
 * and the run continues, since a missing assignee blocks nothing.
 */
export async function assignIssueAtRunStart(
  issue: number,
  deps: IssueAssignmentDeps = createIssueAssignmentDeps(defaultOps)
): Promise<void> {
  try {
    const assignees = await deps.fetchAssignees(issue)
    const login = assignees !== null && assignees.length === 0 ? await deps.currentLogin() : null
    const decision = decideIssueAssignment({ issue, assignees, login })
    if (decision.action === 'skip') {
      if (decision.missingFact) deps.warn(`vinaya task run: warning — Issue not self-assigned. ${decision.reason}`)
      return
    }
    await deps.addAssignee(decision.issue, decision.login)
  } catch (err) {
    deps.warn(
      `vinaya task run: warning — could not assign Issue #${issue} to the authenticated identity (\`gh issue edit\`): ${errorMessage(err)}`
    )
  }
}

/**
 * Shared by `prepareTask` and `prepareIssueTask` — a `--supersede` reason
 * must be non-empty and single-line regardless of which path is preparing
 * the task, same authorization/corruption reasoning either way.
 *
 * The reason is spliced into a
 * SINGLE header line (`Supersedes: <url> — <reason>`) that every reader
 * (`frozenBriefContent`/`contentAfterNLines`) counts as exactly one of the
 * fixed three header lines for a v2+ comment. A `\n`/`\r` in the reason
 * would shift that count, corrupting `.content` for every reader of the
 * superseding version with no error surfaced anywhere.
 */
function validateSupersede(supersede: { reason: string } | undefined): void {
  if (!supersede) return
  if (supersede.reason.trim().length === 0) {
    throw new DispatchTaskError(
      '--supersede requires --reason <text> — a superseding brief must name why the prior one was wrong, same authorization as a first freeze, never a silent rewrite.'
    )
  }
  if (/[\r\n]/.test(supersede.reason)) {
    throw new DispatchTaskError(
      "--reason must be a single line — it becomes one line of the frozen comment header, and a newline in it would corrupt every reader's header-line count for this version."
    )
  }
}

/**
 * Admitting a new run — posting version 1 of a task's frozen brief — needs a
 * current review record: the task was reviewed and approved as part of a
 * published plan, and neither it nor a task it names changed since. A missing,
 * stale or unreadable record refuses, naming which, what changed when stale,
 * and the planner tools that bring the task back. Nothing is posted. A run
 * already started never reaches this: a superseding brief and every later
 * path continue it.
 */
function refuseWithoutCurrentRecord(verdict: ReviewRecordVerdict, subject: string): string[] {
  const reason = reviewRecordReason(verdict)
  if (reason !== null) throw new DispatchTaskError(`${subject} cannot start a new run: ${reason}`)
  return verdict.state === 'current' ? (verdict.accepted ?? []).map(describeAcceptedChange) : []
}

export type PrepareTaskInput = {
  tranche: string
  n: number
  /**
   * `vinaya task brief <tranche> <n> --supersede --reason <text>`
   * — posts a new, higher-versioned
   * frozen brief naming its predecessor and this reason, instead of
   * refusing on the existing one. Absent, `prepareTask` keeps its original
   * behavior: refuse when any frozen brief already exists.
   *
   * `surfaceIn`, given alongside `--surface-in <glob,...>`, widens the
   * Issue's `## Surface` `in:` list with these globs (union, never a
   * narrowing) before re-rendering and superseding — the one self-serve way
   * to broaden a frozen brief's Surface. Absent, superseding changes nothing
   * about `## Surface`.
   */
  supersede?: { reason: string; surfaceIn?: string[] }
}
export type PrepareTaskResult = {
  issue: number
  brief: string
  commentUrl: string
  version: number
  /** Each Surface or edge change the first brief's review record accepted without review; absent when none. */
  acceptedWithoutReview?: string[]
}

/**
 * Injection seam for `harness/processes/vinaya-strict/tests/lib/dispatch-task.test.ts`. `beforePost`
 * is an opaque hook, not an agent-shaped one — this type carries no
 * `DispatchAgent`, no model, nothing about starting a developer. `dispatchTask`
 * is the only caller that ever supplies it, closing over its own
 * `agent`/`model` to resolve and validate the model there; `prepareTask`
 * itself never learns what the hook does, which is what keeps it agent-free —
 * a preparation function that had to know about agents to keep `dispatchTask`
 * byte-identical would mean the seam belonged somewhere else entirely.
 */
export type PrepareTaskDeps = {
  repairIssue?: typeof repairIssueAtDispatch
  dependencyClock?: DependencyWaitClock
  assembleAndRenderBrief: typeof assembleAndRenderBrief
  findExistingFrozenBrief: (n: number) => MaybePromise<(IssueComment & { version: number }) | null>
  postMarkedComment: DispatchPostComment
  resolveDispatchAuthorization: () => MaybePromise<DispatchAuthorization>
  /** O2 — the same Issue write gate `task_issue_create`/`task_issue_edit` already run, over Issue `issue`'s live body, before any brief freezes from it. */
  runIssueWriteGate: (issue: number, retryCommand: string) => Promise<void>
  /** O3 — widens Issue `issue`'s `## Surface` `in:` list with `addedGlobs`, validated by `runIssueWriteGate`'s own gate, then written. */
  widenSurface: (issue: number, addedGlobs: string[], retryCommand: string) => Promise<void>
  /** The review record of Issue `issue`: read only when a first brief is about to post, never for a superseding one. */
  readReviewRecord: (issue: number) => MaybePromise<ReviewRecordVerdict>
  beforePost?: (issue: number) => void | Promise<void>
}

/** The comment-post seam: the tracker-backed default returns the tracker's own URL; a failed post is a hard refusal. */
export type DispatchPostComment = (kind: 'issue', ref: string, marker: string, body: string) => MaybePromise<string>

/** Every dispatch-owned tracker seam over one tracker: reads, edits, identity, comment lookup and the post. A test passes the in-memory tracker's ops here. */
export function createDispatchTrackerDeps(
  ops: DispatchTrackerOps,
  principals?: () => string[],
  forgeReads?: Pick<TrancheForgeReads, 'tranche'>
) {
  return {
    repairIssue: ((issue, body, labels, retryCommand, repairDeps) =>
      repairIssueAtDispatch(
        issue,
        body,
        labels,
        retryCommand,
        repairDeps ?? createRepairDeps(ops)
      )) as typeof repairIssueAtDispatch,
    findExistingFrozenBrief: (n: number) => findExistingFrozenBrief(n, ops, principals),
    postMarkedComment: ((_kind, ref, marker, body) =>
      ops.postMarkedComment(Number(ref), marker, body)) as DispatchPostComment,
    resolveDispatchAuthorization: () => resolveDispatchAuthorization(ops, principals),
    resolveModelForDispatch: (
      agent: DispatchAgent,
      issue: number,
      explicitModel: string | undefined,
      report?: (source: ModelSource) => void
    ) => resolveModelForDispatch(agent, issue, explicitModel, report, ops),
    runIssueWriteGate: (issue: number, retryCommand: string) => runIssueWriteGate(issue, retryCommand, ops, forgeReads),
    widenSurface: (issue: number, addedGlobs: string[], retryCommand: string) =>
      widenSurface(issue, addedGlobs, retryCommand, ops, forgeReads)
  }
}

const defaultTrackerDeps = createDispatchTrackerDeps(defaultOps)

const defaultPrepareTaskDeps: PrepareTaskDeps = {
  repairIssue: defaultTrackerDeps.repairIssue,
  assembleAndRenderBrief,
  findExistingFrozenBrief: defaultTrackerDeps.findExistingFrozenBrief,
  postMarkedComment: defaultTrackerDeps.postMarkedComment,
  resolveDispatchAuthorization: defaultTrackerDeps.resolveDispatchAuthorization,
  runIssueWriteGate: defaultTrackerDeps.runIssueWriteGate,
  widenSurface: defaultTrackerDeps.widenSurface,
  readReviewRecord
}

/**
 * O1 — the preparation half extracted from what used to be all of
 * `dispatchTask`: resolves the task's Issue, renders the brief, refuses on
 * any gap, and posts the brief as a frozen `vinaya:brief:v<k>` Issue comment —
 * `v1` on a first post, or `predecessor.version + 1` under `--supersede`.
 * Starts no agent under any circumstances — that is `dispatchTask`'s
 * developer-start job, composed from this function plus the
 * existing developer-start half below.
 *
 * `beforePost`, when given, runs after the existing-brief guard passes but
 * before the comment is posted — `dispatchTask` uses this to resolve and
 * validate `--agent`'s model BEFORE the frozen post exists, preserving the
 * ordering guarantee a real review finding established (a bad model must
 * never leave a permanently-dispatched task) without this function itself needing to know
 * why the hook exists.
 */
export async function prepareTask(
  input: PrepareTaskInput,
  deps: PrepareTaskDeps = defaultPrepareTaskDeps
): Promise<PrepareTaskResult> {
  const { tranche, n, supersede } = input

  // Authorization is checked before anything else — no render, no forge
  // read, no post.
  {
    const { authorized, login } = await deps.resolveDispatchAuthorization()
    if (!authorized) {
      throw new DispatchTaskError(
        login === null
          ? 'could not resolve the identity `gh` is authenticated as — preparing a task is Principal-only and refuses rather than proceeding with an unverified actor.'
          : `\`${login}\` is not on the Principal allowlist — preparing a task is Principal-only.`
      )
    }
  }

  validateSupersede(supersede)

  const retryCommand = `vinaya-task-brief ${tranche} ${n}`
  const beforeIssueRender =
    deps.repairIssue && !supersede?.surfaceIn?.length
      ? (issue: number, body: string, labels: string[]) => deps.repairIssue!(issue, body, labels, retryCommand)
      : undefined
  const result = await waitForDependencies(
    () =>
      deps.assembleAndRenderBrief(tranche, String(n), undefined, undefined, {
        beforeIssueRender,
        ...(supersede ? { preview: true } : {})
      }),
    (r) =>
      // A supersede (an objectives or Surface edit on a task already in flight)
      // renders as a preview: an unmerged dependency or an open conflicting task
      // only gates starting a task, never re-freezing its brief, so it is listed as
      // waiting instead of refusing, and the edit never waits on it.
      !supersede &&
      !r.ok &&
      !!r.dispatchBlockerDetails?.length &&
      r.dispatchBlockerDetails.every((b) => b.class === 'depends-on-not-merged') &&
      r.missing.every((m) => r.dispatchBlockerDetails!.some((b) => b.message === m)),
    deps.dependencyClock
  )
  if (!result.ok) {
    throw new DispatchTaskError(
      `cannot dispatch — brief_render refused; needs a ruling on:\n${result.missing.map((m) => `  - ${m}`).join('\n')}`
    )
  }

  // `result.issue` is the real forge Issue number the render step already
  // resolved from the task id — used for every forge read/write below,
  // never `n` (the task id) again. Reusing `n` as an Issue number here was
  // the live bug: dispatching task 3 posted its brief on Issue #3, an
  // unrelated merged Issue, because this code used to read `n` here.
  const issue = result.issue

  // O2 — the SAME Issue write gate `task_issue_create`/`task_issue_edit` already
  // enforce, run over this Issue's live body before any brief freezes from
  // it. Ahead of the existing-brief check: a defect the gate would refuse is
  // refused here regardless of whether this is a first dispatch or a
  // supersede.
  // A supersede that widens `## Surface` skips this pre-widen run: the widen
  // exists for a live body the gate refuses only for a Surface too narrow, and
  // `widenSurface` grades the widened body through the same gate before it
  // writes, so the widened body is what gets graded.
  if (!beforeIssueRender && !(supersede?.surfaceIn && supersede.surfaceIn.length > 0)) {
    await deps.runIssueWriteGate(issue, retryCommand)
  }

  const existing = await deps.findExistingFrozenBrief(issue)

  let marker: string
  let commentBody: string
  let version: number
  let brief = result.brief
  let accepted: string[] = []

  if (supersede) {
    if (!existing) {
      throw new DispatchTaskError(
        `Task ${n} in tranche \`${tranche}\` has no frozen brief yet — nothing to supersede. Run \`vinaya-task-brief ${tranche} ${n}\` without --supersede first.`
      )
    }
    // O3 — widening `## Surface` changes what the brief's own Technical
    // surface map section renders, so the brief rendered BEFORE the widen
    // (`result.brief`, above) is stale; re-render from the now-widened Issue
    // before this version's comment body is built.
    if (supersede.surfaceIn && supersede.surfaceIn.length > 0) {
      await deps.widenSurface(issue, supersede.surfaceIn, retryCommand)
      // A preview, like the render above: the widened brief is posted while a
      // dependency or conflicting task is still open.
      const reRendered = await deps.assembleAndRenderBrief(tranche, String(n), undefined, undefined, { preview: true })
      if (!reRendered.ok) {
        throw new DispatchTaskError(
          `\`## Surface\` widened, but the task no longer renders a valid brief afterward:\n${reRendered.missing.map((m) => `  - ${m}`).join('\n')}`
        )
      }
      brief = reRendered.brief
    }
    // The original v1 (and every prior version) is never edited or deleted —
    // only appended past. `Supersedes:` names the predecessor's own comment
    // URL and the reason, so history stays and the mistake stops being
    // authoritative (Traps to avoid).
    version = existing.version + 1
    marker = briefMarkerFor(version)
    commentBody = `Brief hash: ${briefHash(brief)}\nSupersedes: ${existing.url} — ${supersede.reason}\n${brief}`
  } else {
    if (existing) {
      throw new DispatchTaskError(`Task ${n} in tranche \`${tranche}\` is already dispatched — see ${existing.url}`)
    }
    accepted = refuseWithoutCurrentRecord(await deps.readReviewRecord(issue), `Task ${n} in tranche \`${tranche}\``)
    version = 1
    marker = FROZEN_BRIEF_V1_MARKER
    commentBody = `Brief hash: ${briefHash(brief)}\n${brief}`
  }

  if (deps.beforePost) {
    await deps.beforePost(issue)
  }

  const url = await deps.postMarkedComment('issue', String(issue), marker, commentBody)

  return { issue, brief, commentUrl: url, version, ...(accepted.length > 0 ? { acceptedWithoutReview: accepted } : {}) }
}

export type PrepareIssueTaskInput = {
  issue: number
  /** Same meaning as `PrepareTaskInput.supersede` — see that field's doc comment. */
  supersede?: { reason: string; surfaceIn?: string[] }
}

/** Same shape as `PrepareTaskDeps`, over `assembleAndRenderBriefForIssue` instead of the tranche-keyed renderer. */
export type PrepareIssueTaskDeps = {
  repairIssue?: typeof repairIssueAtDispatch
  dependencyClock?: DependencyWaitClock
  assembleAndRenderBriefForIssue: typeof assembleAndRenderBriefForIssue
  findExistingFrozenBrief: (n: number) => MaybePromise<(IssueComment & { version: number }) | null>
  postMarkedComment: DispatchPostComment
  resolveDispatchAuthorization: () => MaybePromise<DispatchAuthorization>
  runIssueWriteGate: (issue: number, retryCommand: string) => Promise<void>
  widenSurface: (issue: number, addedGlobs: string[], retryCommand: string) => Promise<void>
  /** Same meaning as `PrepareTaskDeps.readReviewRecord`. */
  readReviewRecord: (issue: number) => MaybePromise<ReviewRecordVerdict>
  beforePost?: (issue: number) => void | Promise<void>
}

const defaultPrepareIssueTaskDeps: PrepareIssueTaskDeps = {
  repairIssue: defaultTrackerDeps.repairIssue,
  assembleAndRenderBriefForIssue,
  findExistingFrozenBrief: defaultTrackerDeps.findExistingFrozenBrief,
  postMarkedComment: defaultTrackerDeps.postMarkedComment,
  resolveDispatchAuthorization: defaultTrackerDeps.resolveDispatchAuthorization,
  runIssueWriteGate: defaultTrackerDeps.runIssueWriteGate,
  widenSurface: defaultTrackerDeps.widenSurface,
  readReviewRecord
}

/**
 * `prepareTask`'s tranche-less twin — renders the
 * brief from a backlog Issue's own body (`assembleAndRenderBriefForIssue`)
 * and posts it as the same frozen `vinaya:brief:v<k>` Issue comment, with the
 * same authorization, existing-brief and supersede rules. Starts no agent,
 * same as `prepareTask`.
 */
export async function prepareIssueTask(
  input: PrepareIssueTaskInput,
  deps: PrepareIssueTaskDeps = defaultPrepareIssueTaskDeps
): Promise<PrepareTaskResult> {
  const { issue: n, supersede } = input

  {
    const { authorized, login } = await deps.resolveDispatchAuthorization()
    if (!authorized) {
      throw new DispatchTaskError(
        login === null
          ? 'could not resolve the identity `gh` is authenticated as — preparing a task is Principal-only and refuses rather than proceeding with an unverified actor.'
          : `\`${login}\` is not on the Principal allowlist — preparing a task is Principal-only.`
      )
    }
  }

  validateSupersede(supersede)

  const retryCommand = `vinaya-task-brief --issue ${n}`
  const beforeIssueRender =
    deps.repairIssue && !supersede?.surfaceIn?.length
      ? (issue: number, body: string, labels: string[]) => deps.repairIssue!(issue, body, labels, retryCommand)
      : undefined
  const result = await waitForDependencies(
    () =>
      deps.assembleAndRenderBriefForIssue(n, undefined, {
        beforeIssueRender,
        ...(supersede ? { preview: true } : {})
      }),
    (r) =>
      // A supersede (an objectives or Surface edit on a task already in flight)
      // renders as a preview: an unmerged dependency or an open conflicting task
      // only gates starting a task, never re-freezing its brief, so it is listed as
      // waiting instead of refusing, and the edit never waits on it.
      !supersede &&
      !r.ok &&
      !!r.dispatchBlockerDetails?.length &&
      r.dispatchBlockerDetails.every((b) => b.class === 'depends-on-not-merged') &&
      r.missing.every((m) => r.dispatchBlockerDetails!.some((b) => b.message === m)),
    deps.dependencyClock
  )
  if (!result.ok) {
    throw new DispatchTaskError(
      `cannot dispatch — brief_render refused; needs a ruling on:\n${result.missing.map((m) => `  - ${m}`).join('\n')}`
    )
  }
  const issue = result.issue

  // A supersede that widens `## Surface` skips this pre-widen run: the widen
  // exists for a live body the gate refuses only for a Surface too narrow, and
  // `widenSurface` grades the widened body through the same gate before it
  // writes, so the widened body is what gets graded.
  if (!beforeIssueRender && !(supersede?.surfaceIn && supersede.surfaceIn.length > 0)) {
    await deps.runIssueWriteGate(issue, retryCommand)
  }

  const existing = await deps.findExistingFrozenBrief(issue)

  let marker: string
  let commentBody: string
  let version: number
  let brief = result.brief
  let accepted: string[] = []

  if (supersede) {
    if (!existing) {
      throw new DispatchTaskError(
        `Issue #${n} has no frozen brief yet — nothing to supersede. Run \`vinaya-task-brief --issue ${n}\` without --supersede first.`
      )
    }
    if (supersede.surfaceIn && supersede.surfaceIn.length > 0) {
      await deps.widenSurface(issue, supersede.surfaceIn, retryCommand)
      // A preview, like the render above: the widened brief is posted while a
      // dependency or conflicting task is still open.
      const reRendered = await deps.assembleAndRenderBriefForIssue(n, undefined, { preview: true })
      if (!reRendered.ok) {
        throw new DispatchTaskError(
          `\`## Surface\` widened, but the task no longer renders a valid brief afterward:\n${reRendered.missing.map((m) => `  - ${m}`).join('\n')}`
        )
      }
      brief = reRendered.brief
    }
    version = existing.version + 1
    marker = briefMarkerFor(version)
    commentBody = `Brief hash: ${briefHash(brief)}\nSupersedes: ${existing.url} — ${supersede.reason}\n${brief}`
  } else {
    if (existing) {
      throw new DispatchTaskError(`Issue #${n} is already dispatched — see ${existing.url}`)
    }
    accepted = refuseWithoutCurrentRecord(await deps.readReviewRecord(issue), `Issue #${n}`)
    version = 1
    marker = FROZEN_BRIEF_V1_MARKER
    commentBody = `Brief hash: ${briefHash(brief)}\n${brief}`
  }

  if (deps.beforePost) {
    await deps.beforePost(issue)
  }

  const url = await deps.postMarkedComment('issue', String(issue), marker, commentBody)

  return { issue, brief, commentUrl: url, version, ...(accepted.length > 0 ? { acceptedWithoutReview: accepted } : {}) }
}

export type PrepareTaskOrIssueInput =
  | ({ tranche: string; n: number } & Pick<PrepareTaskInput, 'supersede'>)
  | ({ issue: number } & Pick<PrepareIssueTaskInput, 'supersede'>)

/**
 * `taskBriefCommand`'s one named lib function (`apps/cli/specs/surface.md`'s
 * one-lib-call-per-command rule, O1) — `prepareTask` and
 * `prepareIssueTask` each stay a real, independently-testable function, but
 * the command that can dispatch either shape calls through this single
 * chokepoint rather than two named lib calls.
 */
export async function prepareTaskOrIssue(input: PrepareTaskOrIssueInput): Promise<PrepareTaskResult> {
  return 'tranche' in input
    ? prepareTask({ tranche: input.tranche, n: input.n, supersede: input.supersede })
    : prepareIssueTask({ issue: input.issue, supersede: input.supersede })
}

/**
 * Injection seam for `harness/processes/vinaya-strict/tests/lib/dispatch-task.test.ts` — same
 * convention `commands/archive.ts`'s `ArchiveDeps` already uses in this
 * repo. `taskDispatchCommand` (the one real caller) never passes a second
 * argument, so `dispatchTask({ tranche, n, agent })` is the whole call site
 * the surface-index rule sees; a test substitutes fakes here instead of
 * hitting a real forge or mocking a module.
 */
export type DispatchTaskDeps = {
  repairIssue?: typeof repairIssueAtDispatch
  dependencyClock?: DependencyWaitClock
  assembleAndRenderBrief: typeof assembleAndRenderBrief
  findExistingFrozenBrief: (n: number) => MaybePromise<(IssueComment & { version: number }) | null>
  postMarkedComment: DispatchPostComment
  dispatchRole: typeof dispatchRole
  resolveDispatchAuthorization: () => MaybePromise<DispatchAuthorization>
  resolveModelForDispatch: (
    agent: DispatchAgent,
    issue: number,
    explicitModel: string | undefined
  ) => MaybePromise<string | undefined>
  runIssueWriteGate: (issue: number, retryCommand: string) => Promise<void>
  widenSurface: (issue: number, addedGlobs: string[], retryCommand: string) => Promise<void>
  /** Same meaning as `PrepareTaskDeps.readReviewRecord`. */
  readReviewRecord: (issue: number) => MaybePromise<ReviewRecordVerdict>
}

const defaultDeps: DispatchTaskDeps = {
  repairIssue: defaultTrackerDeps.repairIssue,
  assembleAndRenderBrief,
  findExistingFrozenBrief: defaultTrackerDeps.findExistingFrozenBrief,
  postMarkedComment: defaultTrackerDeps.postMarkedComment,
  dispatchRole,
  resolveDispatchAuthorization: defaultTrackerDeps.resolveDispatchAuthorization,
  resolveModelForDispatch: defaultTrackerDeps.resolveModelForDispatch,
  runIssueWriteGate: defaultTrackerDeps.runIssueWriteGate,
  widenSurface: defaultTrackerDeps.widenSurface,
  readReviewRecord
}

/**
 * O3 — `task dispatch`'s exact current behaviour,
 * rewritten as a thin composition of `prepareTask` (O1, above) plus the
 * existing developer-start half: renders and posts the frozen brief, then
 * starts the Developer through `dispatchRole` whenever `--agent` is given.
 * Dispatching at all — posting the brief, with or without `--agent` — is
 * Principal-only; see `resolveDispatchAuthorization`'s own doc comment.
 *
 * @deprecated in favor of `task brief` (preparation only) and `task run`
 * (preparation, then the full unattended loop) — kept for a documented
 * compatibility window while callers migrate.
 */
export async function dispatchTask(
  input: DispatchTaskInput,
  deps: DispatchTaskDeps = defaultDeps
): Promise<DispatchTaskResult> {
  const { tranche, n, agent, model } = input

  // A related review finding, not fixed here: resolved and
  // validated BEFORE the brief is posted, not after, via `prepareTask`'s
  // `beforePost` hook — `resolveModelForDispatch` can throw (a `gh issue
  // view` failure fetching this task's own rationale) and if that happened
  // after the frozen comment existed, the "already dispatched" guard keys on
  // its mere existence with no flag to override it: the task would become
  // permanently undispatchable. Resolving inside the hook means a bad model
  // refuses with nothing yet written to the forge — the same guarantee the
  // un-extracted function used to provide directly.
  let resolvedModel: string | undefined

  const prep = await prepareTask(
    { tranche, n },
    {
      repairIssue: deps.repairIssue,
      dependencyClock: deps.dependencyClock,
      assembleAndRenderBrief: deps.assembleAndRenderBrief,
      findExistingFrozenBrief: deps.findExistingFrozenBrief,
      postMarkedComment: deps.postMarkedComment,
      resolveDispatchAuthorization: deps.resolveDispatchAuthorization,
      runIssueWriteGate: deps.runIssueWriteGate,
      widenSurface: deps.widenSurface,
      readReviewRecord: deps.readReviewRecord,
      beforePost: agent
        ? async (issue) => {
            // An explicit `--model` always wins; absent that, the Issue's own
            // model line or agent-class (`resolveModelForDispatch`) —
            // `undefined` falls through to `dispatchRole`'s "no --model flag
            // added" behavior. A refused model line throws here, before the post.
            resolvedModel = await deps.resolveModelForDispatch(agent, issue, model)
          }
        : undefined
    }
  )

  if (agent) {
    // `prep.issue`, never `n` — `dispatchRole`'s own `task`
    // opt is the resolved forge Issue number end to end (`VINAYA_TASK`
    // parses to `subject.issue`, `harness/kernel/log/envelope.ts`;
    // its resume-record key is `issue<n>`, `dispatch.ts`'s own
    // `resumeRecordPathFor`) — the same live-bug shape the comment above
    // already fixed for posting now applies here too: two tranches'
    // task-N runs on different Issues must never share one record.
    await withPromptFile(prep.brief, (promptFile) =>
      deps.dispatchRole('developer', agent, prep.brief, {
        task: prep.issue,
        promptFile,
        model: resolvedModel,
        // This call is `vinaya task run`'s own unattended loop starting the
        // Developer — nobody is
        // watching each tool call, so it must run inside the proven boundary
        // (`DispatchOpts.unattended`'s own doc comment).
        unattended: true
      })
    )
  }

  return { posted: true, commentUrl: prep.commentUrl, brief: prep.brief }
}
