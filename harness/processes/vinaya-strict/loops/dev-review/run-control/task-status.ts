/**
 * `vinaya task status` — the reader (`commands/task-status.ts` does argv
 * parsing and rendering only). One read-only pass over the forge (open task
 * Issues carrying a frozen `vinaya:brief:v<k>` comment (or its retired spelling), the open pull request
 * per branch) and the outbox (`<outboxRoot>/dev-review-loop/<task>/`'s
 * driver pid record, pause record, and publish effect markers) — never a
 * `ps` scan (Traps to avoid), never a re-parse of posted verdict comments to
 * decide `published` (same).
 *
 * The driver pid record (merged as `a52619e9`) and the pause/
 * effect-marker shapes both live as private state in
 * the driver — this file re-reads those exact same on-disk paths
 * and JSON shapes rather than exporting new surface from that file (out of
 * this task's Surface).
 *
 * Each row also carries WHERE the run is, not only that it is running: the
 * round and phase from the loop's own control record, how long it has been in
 * that phase (measured from that record's own timestamp), the newest
 * confidence any record still carries, and what the same phase has typically
 * taken on this repository's recently merged tasks (`task-status-history.ts`
 * — history, never a forecast). Every one of those is `null` when no record
 * carries it; none of them is ever estimated.
 */

import { describeHostPause, type HostPause, hostPauseFolder, readHostPause } from './host-pause.js'
import { type CutOffDeps, findCutOffBatches, lockedRuns, readLock, stillRunning } from './cut-off-work.js'
import { liveStartTime } from '@harness/workflow/bin/run-lifecycle.js'
import { processStartedAfterRecord } from './process-start.js'
import { describeHoldAuthor, TASK_HELD_PHRASE, type TaskHeld, taskHoldFromLabels } from './task-hold.js'
import { isPublishedSummaryComment } from '@harness/workflow/tools/dev-review-policy/journal-reconstruction'
import { parseSummaryConfidenceRows } from '@harness/workflow/tools/dev-review-policy/render-summary'
import type { PauseReason } from '@harness/workflow/tools/dev-review-policy/types'
import { FROZEN_BRIEF_MARKER, markerSpellings } from '@harness/workflow/tools/legacy-markers'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { hostname } from 'node:os'
import {
  DEFAULT_PAGE_LIMIT,
  type TaskConfidence,
  type TaskNextAction,
  type TaskPhaseHistory
} from '@harness/kernel/tools/catalog/task-tools'
import {
  defaultControlStoreDeps,
  readEffects,
  readLoopState
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'

import { resolveNewestFrozenBrief } from '@harness/workflow/tools/task-contract/brief-validation'
import { taskPhaseLabel } from '@harness/workflow/tools/task-phase-history'
import { resolveTaskIssueRef } from '@harness/workflow/tools/task-contract/forge/list-tasks'
import { trancheLabel } from '@harness/workflow/tools/task-contract/forge/labels'
import {
  readWithinStatusLimit,
  statusTrackerSource,
  type TrackerSource
} from '@harness/workflow/tools/task-contract/forge/task-tracker'
import { resolveTrustedPrincipals } from '@harness/workflow/integration/config/compose.js'
import { REMOVED_RUNNER } from '@harness/kernel/config/schema/config-schema.js'
import {
  type EngineRunReading,
  type RecordedRunner,
  readEngineRun,
  readTaskRunner,
  removedRunnerRefusalText
} from './task-run-engine.js'
import { describeRunWait, liveRoomWait } from './run-wait.js'
import { noPushResumeCommandFor } from '../driver/pause-resume.js'
import {
  fetchIssueRulings,
  fetchNewestIssueRulingOrdinal,
  fetchRulingKind,
  findOpenPrForBranch,
  type OpenPrListing,
  ownRepoPrForBranch
} from '../driver/developer-dispatch.js'
import { runtimeDir } from '../driver/reviewer-dispatch.js'
import {
  DRIVER_LOCK_FILENAME,
  isSafeRepoSegment,
  resolveRepoSync as resolveRunRepoSync,
  runPath,
  runtimeDirForThisRepo,
  tasksExecutionRoot
} from '@harness/kernel/run-paths.js'
import { loopLogPathFor, loopsRoot, type LoopLogRepo } from '@harness/kernel/log/client/loop-log.js'
import {
  newestStage,
  OVER_TYPICAL_MARK,
  parseDriverLogLine,
  PAUSED_STAGE_ACTOR,
  STAGES
} from '@harness/workflow/tools/follow-view.js'
import { confidenceFromRecords, readTurnResultRecords } from '../driver/turn-result.js'
import {
  phaseHistoryLookup,
  prCommentReaderForOneStatusRead,
  type PhaseHistoryLookup,
  type PrCommentReader
} from './task-status-history.js'
import { findRecordedControllerRun } from './task-run-background.js'
import {
  claimIsPastReporting,
  defaultPauseDisposition,
  claimIsStale,
  claimLaunchIsAlive,
  readStartClaims,
  resolvePauseDisposition,
  pauseRuledCancel,
  defaultPauseRulingDeps,
  type PauseDisposition,
  type PauseRulingDeps,
  type StartRecord
} from './start.js'
import { readTaskPrFacts, sanitizeForgeText, type TaskPrFacts, type TaskPrRead } from './pr-facts.js'
import { getProcessSnapshot, type ProcessSnapshot } from '../dispatch/dispatch.js'
import { describeUsageLimitPause } from '../driver/round-assess.js'

/**
 * The ceiling on one synchronous `gh` or `git` call this file makes — the SAME
 * bounds `task-status-history.ts` raises for its own, and for the same reason:
 * the long-lived task-tool server chains every request through one promise, so a
 * `gh` that hangs here would hold every other task's queued call behind it. A
 * batched answer also passes `execFileSync`'s own 1 MiB default, which is why
 * the buffer is raised rather than left to throw. The reads of tasks and their
 * comments go through the tracker, under the same twenty seconds
 * (`readWithinStatusLimit`).
 */
const GH_READ_TIMEOUT_MS = 20_000
const MAX_GH_OUTPUT_BYTES = 64 * 1024 * 1024

function sh(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_GH_OUTPUT_BYTES,
    timeout: GH_READ_TIMEOUT_MS
  }).trim()
}

function readIfExists(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

// --- task list (forge) -------------------------------------------------

/**
 * A tranche-labeled Issue carries its identity in its own
 * title/label (`resolveTaskIssueRef`); a backlog Issue (no `vinaya/tranche:*`
 * label at all) carries none — it is identified by its Issue number alone,
 * the same identity `developerBranchFor`'s own `task/issue-<n>` branch and
 * the outbox's `<outboxRoot>/dev-review-loop/<n>/` directory already key by.
 * Never derived from the title for a backlog Issue (Traps to avoid) — only
 * the label decides which variant applies, same rule `developerBranchFor`
 * itself already enforces.
 */
type TaskRef = (
  | { kind: 'tranche'; tranche: string; id: string; issue: number }
  | { kind: 'backlog'; issue: number }
) & {
  /** The Issue's label names, as the list read gave them. */
  labels?: string[]
}

/**
 * The open task Issues a status read is about, each tagged by which identity it
 * carries (`resolveTaskIssueRef`'s tranche shape, or backlog when that
 * resolution fails), newest first as the tracker lists them. A named Issue is
 * read on its own and a named tranche task through its plan's label; a listing
 * reads every open Issue, to the last page. A backlog tag here is not yet a
 * claim that the Issue is a real dispatched task — `gatherTaskStatusList`
 * narrows that with a cheap, local pre-filter before it reads the comments.
 */
async function listOpenTaskIssues(selector: TaskStatusSelector, source: TrackerSource): Promise<TaskRef[]> {
  const issues = await readWithinStatusLimit(source, async (tracker) => {
    if (selector !== null && 'issue' in selector) {
      const task = await tracker.getTask(String(selector.issue))
      return task === null || task.state !== 'open' ? [] : [task]
    }
    // `backlog` names no plan: its rows are found in the whole list.
    const labels = selector === null || selector.tranche === 'backlog' ? [] : [trancheLabel(selector.tranche)]
    return tracker.listTasks({ state: 'open', omitBody: true, ...(labels.length > 0 ? { labels } : {}) })
  })
  return issues.map((issue): TaskRef => {
    const number = Number(issue.ref)
    const labels = [...issue.labels]
    const ref = resolveTaskIssueRef(issue.title, labels)
    return ref
      ? { kind: 'tranche', tranche: ref.trancheSlug, id: ref.taskId, issue: number, labels }
      : { kind: 'backlog', issue: number, labels }
  })
}

/** The branch this ref's developer worked on — `task/<tranche>/<id>` for a tranche task, `task/issue-<n>` for a backlog one — the same two shapes `developerBranchFor` derives, mirrored here rather than reached for (that function is `async`-shaped around a live label/title fetch this file already has in hand). */
function branchForRef(ref: TaskRef): string {
  return ref.kind === 'tranche' ? `task/${ref.tranche}/${ref.id}` : `task/issue-${ref.issue}`
}

/**
 * A cheap, local, network-free pre-filter: a backlog Issue only
 * ever becomes a candidate row when the loop has already written it an
 * outbox directory (`<outboxRoot>/dev-review-loop/<n>/`) — the driver lock,
 * pause record, or verdict files a real dispatched run leaves behind (Traps
 * to avoid: never derive a backlog task's identity from its title). Without
 * this, every open backlog Issue in the repo — bug reports and feature
 * requests included — would cost one `gh issue view --json comments` call
 * just to learn it carries no frozen brief. A tranche-labeled Issue carries
 * no such gate: its identity is already real, the same as before this task.
 */
function hasOutboxDir(root: string, task: number): boolean {
  try {
    readdirSync(taskOutboxDir(root, task))
    return true
  } catch {
    return false
  }
}

/**
 * The phrases behind `listBriefCandidateIssues`: every spelling of the
 * frozen-brief marker, so a brief posted before the rename is still found. The
 * tracker searches one phrase at a time.
 */
export const BRIEF_CANDIDATE_PHRASES: readonly string[] = markerSpellings(FROZEN_BRIEF_MARKER)

/**
 * The open Issues that mention a frozen brief's marker — one search for each
 * spelling, however many Issues there are, so a listing finds the planned backlog
 * tasks without reading the comments of every open Issue. A candidate list, not a
 * claim: the phrase can also sit in an ordinary comment, so a row is shown only
 * once `hasFrozenBrief` has read that Issue's own brief. A failed search finds
 * nothing — the listing then shows what the outbox accounts for, as it did before.
 */
async function listBriefCandidateIssues(source: TrackerSource): Promise<Set<number>> {
  const searches = await Promise.allSettled(
    BRIEF_CANDIDATE_PHRASES.map((text) =>
      readWithinStatusLimit(source, (tracker) => tracker.listTasks({ state: 'open', text, omitBody: true }))
    )
  )
  return new Set(
    searches.flatMap((search) => (search.status === 'fulfilled' ? search.value.map((task) => Number(task.ref)) : []))
  )
}

type RawComment = { body: string; author?: { login?: string } | null }

async function fetchIssueComments(
  issue: number,
  source: TrackerSource,
  stop?: AbortSignal
): Promise<{ body: string; author: string | null }[]> {
  const comments = await readWithinStatusLimit(source, (tracker) => tracker.listComments(String(issue)), stop)
  return comments.map(({ body, author }) => ({ body, author }))
}

/** Computed once per command invocation and threaded through — not re-fetched per task, which would cost one redundant forge round trip per open task Issue. Throws `PrincipalsUnresolvedError` when no list resolves, never an empty list: an empty list trusts nobody and would read every task as having no frozen brief. */
function principalAllowlist(): string[] {
  return resolveTrustedPrincipals()
}

/** True iff the Issue carries a principal-authored, frozen `vinaya:brief:v<k>` comment (either spelling) — the same resolver the driver's own `fetchFrozenBrief` uses, read here for its presence rather than its content. */
async function hasFrozenBrief(issue: number, allowlist: readonly string[], reads: ForgeReads): Promise<boolean> {
  return resolveNewestFrozenBrief(await reads.comments(issue), allowlist as string[]) !== null
}

/** The open pull request on this ref's developer branch, or `null` — `findOpenPrForBranch` unchanged, `branchForRef` deriving the tranche or backlog branch name the same way every other reader in this codebase derives it. */
function findPrForRef(ref: TaskRef): { number: number } | null {
  const pr = findOpenPrForBranch(branchForRef(ref))
  return pr ? { number: pr.number } : null
}

/** The two forge facts a row is built from, however they were read. */
type ForgeReads = {
  comments: (issue: number) => Promise<{ body: string; author: string | null }[]>
  openPr: (ref: TaskRef) => { number: number } | null
}

function readsPerTask(source: TrackerSource): ForgeReads {
  return { comments: (issue) => fetchIssueComments(issue, source), openPr: findPrForRef }
}

/** How many comment reads of one task run beside each other when a listing falls back to them. */
const COMMENT_READS_AT_ONCE = 4

/**
 * Reads these Issues' comments, a few at a time; each keeps its own answer or failure for its row. A failed read of
 * an Issue in `endsStatus` is one no listing survives, so it stops the reads still running, starts no other and
 * rejects here: a tracker that hangs holds the listing for one read's time, however many tasks are left to read.
 */
async function readCommentsAFewAtATime(
  issues: readonly number[],
  endsStatus: ReadonlySet<number>,
  source: TrackerSource
): Promise<Map<number, Promise<{ body: string; author: string | null }[]>>> {
  const answers = new Map<number, Promise<{ body: string; author: string | null }[]>>()
  const stop = new AbortController()
  let next = 0
  const worker = async () => {
    while (next < issues.length && !stop.signal.aborted) {
      const issue = issues[next++] as number
      const answer = fetchIssueComments(issue, source, stop.signal)
      answers.set(issue, answer)
      // The row that awaits this answer reports its failure, unless that failure ends the listing here.
      await answer.catch((error: unknown) => {
        if (endsStatus.has(issue)) stop.abort(error)
      })
    }
  }
  await Promise.all(Array.from({ length: Math.min(COMMENT_READS_AT_ONCE, issues.length) }, worker))
  stop.signal.throwIfAborted()
  return answers
}

/** Tasks in one request: each brings up to 100 comments, and the answer has to arrive within one read's timeout. */
const TASKS_PER_REQUEST = 50

type BatchedRepository = Record<string, unknown>
type BatchedComments = { comments?: { totalCount: number; nodes: RawComment[] } } | null | undefined
type BatchedPulls = { pageInfo: { hasNextPage: boolean }; nodes: OpenPrListing[] } | undefined

/**
 * One GraphQL request for these tasks: the newest comments of each Issue (`i<n>`) and the open pull requests of its
 * branch (`p<n>`, in the order and number `gh pr list --head` asks for them). `{owner}` and `{repo}` are filled by
 * `gh` itself, so this asks the same repository the reads per task ask.
 */
function requestTaskFacts(refs: readonly TaskRef[]): BatchedRepository {
  const fields = refs.map(
    ({ issue }) =>
      `i${issue}: issue(number: ${issue}) { comments(last: 100) { totalCount nodes { body author { login } } } }
p${issue}: pullRequests(headRefName: $b${issue}, states: OPEN, first: 30, orderBy: {field: CREATED_AT, direction: DESC}) { pageInfo { hasNextPage } nodes { number headRefName isCrossRepository isDraft } }`
  )
  const variables = refs.map(({ issue }) => `, $b${issue}: String!`).join('')
  const query = `query($owner: String!, $name: String!${variables}) { repository(owner: $owner, name: $name) {
${fields.join('\n')}
} }`
  const raw = sh('gh', [
    'api',
    'graphql',
    '-f',
    `query=${query}`,
    '-F',
    'owner={owner}',
    '-F',
    'name={repo}',
    ...refs.flatMap((ref) => ['-f', `b${ref.issue}=${branchForRef(ref)}`])
  ])
  return (JSON.parse(raw) as { data: { repository: BatchedRepository } }).data.repository
}

/**
 * The listing's forge facts, asked for once. What the answer does not hold whole — an Issue with more comments than
 * came back (an older one can hold the brief), a pull request list that may be cut short — is read per task, and a
 * failed request leaves every task to those reads. The comment reads among them run a few at a time, and one of a
 * task in `endsStatus` that fails ends them all.
 */
async function batchedReadsFor(
  refs: readonly TaskRef[],
  endsStatus: ReadonlySet<number>,
  source: TrackerSource
): Promise<ForgeReads> {
  const answered: BatchedRepository = {}
  let failed = false
  try {
    for (let at = 0; at < refs.length; at += TASKS_PER_REQUEST) {
      Object.assign(answered, requestTaskFacts(refs.slice(at, at + TASKS_PER_REQUEST)))
    }
  } catch {
    failed = true
  }
  const held = (issue: number) => {
    const found = failed ? undefined : (answered[`i${issue}`] as BatchedComments)?.comments
    return found && found.totalCount <= found.nodes.length ? found : null
  }
  const perTask = await readCommentsAFewAtATime(
    refs.map((ref) => ref.issue).filter((issue) => held(issue) === null),
    endsStatus,
    source
  )
  return {
    comments: async (issue) => {
      const found = held(issue)
      if (found === null) return perTask.get(issue) ?? fetchIssueComments(issue, source)
      return found.nodes.map((c) => ({ body: c.body, author: c.author?.login ?? null }))
    },
    openPr: (ref) => {
      const found = failed ? undefined : (answered[`p${ref.issue}`] as BatchedPulls)
      if (!found || found.pageInfo.hasNextPage) return findPrForRef(ref)
      const pr = ownRepoPrForBranch(found.nodes, branchForRef(ref))
      return pr ? { number: pr.number } : null
    }
  }
}

// --- outbox reads --------------------------------------------------------

function taskOutboxDir(root: string, task: number): string {
  return runPath(root, task, { area: 'task' })
}

type DriverLock = { pid: number; startedAt: string }

export function readDriverLock(root: string, task: number): DriverLock | null {
  const raw = readIfExists(runPath(root, task, { area: 'task', file: DRIVER_LOCK_FILENAME }))
  if (!raw) return null
  try {
    return JSON.parse(raw) as DriverLock
  } catch {
    return null
  }
}

/** Same signal-0 liveness idiom the driver's own `isDriverPidAlive` uses — sends no real signal, throws iff the pid is gone. */
function isDriverPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// --- The role log's own `driver_exited` trace ------------------------------

/**
 * The `{owner,repo}` `loopLogPathFor` needs, resolved synchronously and
 * locally rather than via the forge-state modules' own `resolveRepo`
 * which `deriveLoopState`, a synchronous reader of local records, cannot
 * await). Same resolution order and same
 * URL shapes `resolve-repo.ts` parses — `VINAYA_REPO` first, then `git remote
 * get-url origin` — duplicated in miniature rather than shared, since the
 * shared version is the one thing here that can't be reused without an
 * out-of-surface ripple.
 */
function resolveRepoSync(): LoopLogRepo {
  const fromEnv = process.env.VINAYA_REPO
  if (fromEnv) {
    const m = /^([^/]+)\/(.+)$/.exec(fromEnv)
    if (m?.[1] && m[2]) return { owner: m[1], repo: m[2] }
  }
  let url: string
  try {
    url = sh('git', ['remote', 'get-url', 'origin'])
  } catch {
    return null
  }
  const ssh = /^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/.exec(url)
  if (ssh?.[1] && ssh[2]) return { owner: ssh[1], repo: ssh[2] }
  const https = /^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(url)
  if (https?.[1] && https[2]) return { owner: https[1], repo: https[2] }
  return null
}

/**
 * `deriveLoopState`'s own doc comment says it "take[s] an explicit `root`"
 * so tests never touch the real `~/.vinaya` tree — the role log lives under
 * a DIFFERENT root (`loopsRoot()`, a sibling of `outboxRoot()`) and is keyed
 * by repo, not by the outbox's own `root`, so it needs its own explicit
 * lookup rather than being derived from `root` alone. Threaded as one
 * parameter (never resolved internally by `deriveLoopState`/
 * `readLastDriverExited` themselves) so a caller — production
 * (`buildRow`, resolving the real repo once per invocation) or a test
 * (pointing straight at a temp dir, `repo: null`) — decides once, explicitly,
 * instead of a hidden default silently shelling out to real `git` on every
 * call a test never asked for.
 */
export type LoopLogLookup = { repo: LoopLogRepo; loopsRoot: string }

export type DriverExitReason = 'reexec' | 'error' | 'signal'
export type DriverExitTrace = { reason: DriverExitReason; lastDecision: string }

// A rendered role line is `<time>  <mark> Loop   <words>`; anchoring on that shape keeps agent prose that merely contains "Loop driver_exited" from reading as a driver exit.
const DRIVER_EXITED_LINE =
  /^(?:\[dev-review-loop\]\s+|\S+\s+[>+x~#▸✓✕◌◆] Loop\s+)driver_exited: reason=(reexec|error|signal) last_decision=(.*)$/

/**
 * The LAST `driver_exited` line in the task's role log — `dev-review-
 * loop.ts`'s own `recordDriverExited` appends one per unrecorded exit, never
 * more than one per run, so the last line in the file is always the most
 * recent run's own trace, whether or not a later run has since taken over
 * the (dead) lock. `null` when the log doesn't exist or never carries one.
 */
function readLastDriverExited(issue: number, loopLog: LoopLogLookup): DriverExitTrace | null {
  const raw = readIfExists(loopLogPathFor(loopLog.repo, issue, loopLog.loopsRoot))
  if (!raw) return null
  let found: DriverExitTrace | null = null
  for (const line of raw.split('\n')) {
    const m = DRIVER_EXITED_LINE.exec(line)
    if (m) found = { reason: m[1] as DriverExitReason, lastDecision: m[2] as string }
  }
  return found
}

type PauseState = {
  task: number
  round: number
  head: string
  branch: string
  /** `null` for a pause recorded before any pull request existed — kept in step with `dev-review-loop/pause-resume.ts`'s own `PauseState`, the record this parses. */
  prNumber: number | null
  reason: PauseReason
  detail?: string
  pausedAt: string
  agent?: string
  model?: string
  effort?: string
}

/** This file's own narrow copy of the pause read (its header's split between forge-touching entry points and pure outbox reads), including the shared reader's non-positive-sentinel normalization — a record already on disk can carry `-1` for "no pull request", and a second reader that disagreed about that value is how the sentinel survived being fixed in one place. */
function readPauseState(root: string, task: number): PauseState | null {
  const raw = readIfExists(runPath(root, task, { area: 'control', file: 'pause-state.json' }))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as PauseState
    const pr = parsed.prNumber
    return typeof pr === 'number' && pr <= 0 ? { ...parsed, prNumber: null } : parsed
  } catch {
    return null
  }
}

/**
 * The highest round for which BOTH the reviewer and security verdict effect
 * records read `status: 'verified'` — `publishRound`'s own two-post contract,
 * read back through the control store's own `readEffect` (Traps to avoid:
 * never glob file names — the effect layout already moved once, from a flat
 * `control/effect-<key>.json` to the store's own `control/effect/<key>.json`;
 * and never read PR comments to decide `published`). `null` when no round has
 * published cleanly.
 *
 * The control store advances a published verdict effect to `verified` — the
 * one status this reads as published. A `verified` write is the record the
 * `EffectExecutor` leaves once the comment's own return value was recorded or
 * a recovery reconciled it against the remote (`EffectRecordSchema`). A
 * `started` verdict effect is a post whose confirmation was interrupted — the
 * write was persisted but never verified — and is NOT yet published;
 * `uncertain` is a recovery that could not reconcile at all, likewise not
 * published. Only `verified` counts.
 *
 * The single reader shared by `deriveLoopState` here and the task-tools read
 * module (`task-tools/read.ts` imports this rather than keeping a second
 * copy). Rounds are bounded above by the durable `loop_state` record's own
 * `round` — the driver writes it at every transition, `publish` included
 * (`persistCurrentLoopState('publish')` runs right after `publishRound`), so
 * it is never below a round that actually published — and each round is read
 * through `readEffects`. No `loop_state` record
 * means no run ever persisted state for this task, so nothing has published.
 */
export function newestPublishedRound(root: string, task: number): number | null {
  return newestPublication(root, task)?.round ?? null
}

/** A round's verified publication and when it landed. */
export type Publication = { round: number; recordedAt: string }

/**
 * The newest verified publication. Version 2 keys each approved head's verdicts `<round>-<head>-<kind>`, since it
 * may publish more than one head in a round; both key shapes are read, and a round's reviewer and security verdicts
 * must share one head to count.
 */
export function newestPublication(root: string, task: number): Publication | null {
  const deps = defaultControlStoreDeps(() => tasksExecutionRoot(root))
  const loopState = readLoopState(deps, task)
  if (loopState.status !== 'ok') return null
  const bound = loopState.value.round
  return newestVerifiedPair(deps, task, (round) => round <= bound)
}

/**
 * The newest round whose reviewer and security verdict effects are both verified for one head, among the rounds
 * `admits` accepts. Both key shapes are read.
 */
function newestVerifiedPair(
  deps: ReturnType<typeof defaultControlStoreDeps>,
  task: number,
  admits: (round: number) => boolean
): Publication | null {
  const verified = new Map<string, string>()
  for (const record of readEffects(deps, task))
    if (record.status === 'ok' && record.value.status === 'verified')
      verified.set(record.value.key, record.value.recordedAt)
  let newest: Publication | null = null
  for (const [key, reviewerAt] of verified) {
    const match = /^(\d+)(-[0-9a-f]+)?-reviewer-verdict$/.exec(key)
    if (!match) continue
    const round = Number(match[1])
    const securityAt = verified.get(`${match[1]}${match[2] ?? ''}-security-verdict`)
    if (securityAt === undefined || !admits(round)) continue
    const recordedAt = reviewerAt > securityAt ? reviewerAt : securityAt
    if (newest === null || round > newest.round || (round === newest.round && recordedAt > newest.recordedAt))
      newest = { round, recordedAt }
  }
  return newest
}

/**
 * The publication of an Engine run that is watching its pull request for merge. The Engine writes no `loop_state`
 * record, so its round comes from the newest stage record of its driver log: it counts only when that record is the
 * waiting-for-merge stage with no ending after it, and only that round's verdict pair, both verified for one head,
 * is read. A run between publishing and that stage (still reading required checks, or sent back to the Developer)
 * has no publication here.
 *
 * A round that a conflict repair left with its own patch unchanged carries its earlier approvals instead of
 * posting new ones (`carried-<judged head>-<seat>-verdict`, no round in the key). Failing a round-keyed pair, such a
 * carried pair counts when both seats are verified for one judged head and no verified branch push was recorded
 * after the later of the two: the carried approvals are posted after the repaired head was pushed, so a later push
 * starts a new round. The judged head is never compared with the pushed head, which differ after a repair; the merge
 * step binds every verdict to the pull request's head itself.
 */
export function newestEnginePublication(root: string, task: number): Publication | null {
  const stage = readEngineStage(root, task)
  if (stage === null || stage.ended || stage.recordedPhase !== 'waiting_merge') return null
  const deps = defaultControlStoreDeps(() => tasksExecutionRoot(root))
  return newestVerifiedPair(deps, task, (round) => round === stage.round) ?? newestCarriedPair(deps, task, stage.round)
}

/** The newest carried approval pair (both seats verified for one judged head) with no verified branch push recorded after it, answered at `round`. */
function newestCarriedPair(
  deps: ReturnType<typeof defaultControlStoreDeps>,
  task: number,
  round: number
): Publication | null {
  const carried = new Map<string, string>()
  let newestPush: string | null = null
  for (const record of readEffects(deps, task)) {
    if (record.status !== 'ok' || record.value.status !== 'verified') continue
    const { key, recordedAt } = record.value
    if (/^(?:branch-push|branch-lease-push)-[0-9a-f]{40}$/.test(key)) {
      if (newestPush === null || recordedAt > newestPush) newestPush = recordedAt
    } else if (/^carried-[0-9a-f]{40}-(?:reviewer|security)-verdict$/.test(key)) carried.set(key, recordedAt)
  }
  let newest: Publication | null = null
  for (const [key, reviewerAt] of carried) {
    const match = /^carried-([0-9a-f]{40})-reviewer-verdict$/.exec(key)
    if (!match) continue
    const securityAt = carried.get(`carried-${match[1]}-security-verdict`)
    if (securityAt === undefined) continue
    const recordedAt = reviewerAt > securityAt ? reviewerAt : securityAt
    if (newestPush !== null && newestPush > recordedAt) continue
    if (newest === null || recordedAt > newest.recordedAt) newest = { round, recordedAt }
  }
  return newest
}

/**
 * A pause is history once a publication follows it: a later round published, or its own round published after it
 * paused. Version 2 publishes before reading CI, so a pause later in that same round still holds.
 */
export function pauseSuperseded(pause: { round: number; pausedAt: string }, publication: Publication | null): boolean {
  if (publication === null) return false
  return (
    pause.round < publication.round || (pause.round === publication.round && pause.pausedAt <= publication.recordedAt)
  )
}

/**
 * A pause is also over once its run finished: the task's driver log records, written after the pause, the driver's
 * exit with reason `finished` or its pull request's merge. Only those two endings count — an exit that paused, an error
 * exit, a cancel and a stage line leave the pause live — and the times are compared, so an older run's finish never
 * hides a newer pause. The pause record is never rewritten (it carries the retry budget); this reads the log once.
 * An unreadable log, or a pause time that does not parse, is no finish.
 */
export function runFinishedAfterPause(root: string, task: number, pausedAt: string): boolean {
  const pausedMs = Date.parse(pausedAt)
  if (Number.isNaN(pausedMs)) return false
  const raw = readIfExists(loopLogPathFor(null, task, root))
  if (!raw) return false
  for (const text of raw.split('\n')) {
    const line = parseDriverLogLine(text)
    if (line.kind !== 'runner' || line.at <= pausedMs) continue
    if (
      line.text.startsWith('driver exited (finished,') ||
      /^PR #\d+ was merged; ending$/.test(line.text) ||
      line.text === 'the pull request was merged while the run was halted; ending'
    ) {
      return true
    }
  }
  return false
}

/** Whether the pause on record is history: a later publication (see {@link pauseSuperseded}) or a run that finished after it. */
export function pauseOver(
  root: string,
  task: number,
  pause: { round: number; pausedAt: string },
  publication: Publication | null
): boolean {
  return pauseSuperseded(pause, publication) || runFinishedAfterPause(root, task, pause.pausedAt)
}

// --- a start that was accepted, before its driver is confirmed --------------

/**
 * What a start claim says about a task no driver lock accounts for yet.
 *
 * `task_start` answers as soon as the process it launched is alive, and keeps
 * its claim; the run's own driver lock appears only after `task run` has
 * rendered and posted the frozen brief and run its start-of-run sweep — forge-
 * bound steps that routinely take tens of seconds. Reading nothing in that
 * window and reporting `no driver` told a caller its successful start had not
 * happened, and the obvious next thing to do about that is start the task
 * again.
 *
 * `startedAt` is the claim's own accepted-at timestamp, `requestId` the start
 * request it belongs to — the same identity `task_start` returned to whoever
 * asked for the start, so a reader can tie the two together.
 */
export type StartClaimState =
  | { kind: 'starting'; requestId: string; startedAt: string }
  | { kind: 'start_did_not_come_up'; requestId: string; startedAt: string }

/** This task's tranche address, for matching a claim written against an ordinal — `null` for a task addressed only by its Issue number. */
export type TaskAddress = { tranche: string; id: string } | null

export type StartClaimDeps = {
  /** The claims this machine holds, through the start handler's own store (`task-tools/start.ts`'s `readStartClaims`) — never a second listing of the control directory. */
  claims: (root: string) => StartRecord[]
  /** Is the process a claim's own launch spawned still running? The one liveness signal that exists BEFORE a driver lock does. */
  isPidAlive: (pid: number) => boolean
  /** A live re-read of that pid's own identity, compared against the one the claim captured — see `task-tools/start.ts`'s `claimLaunchIsAlive`. */
  snapshot: (pid: number) => ProcessSnapshot | null
  now: () => string
}

export const defaultStartClaimDeps: StartClaimDeps = {
  claims: readStartClaims,
  isPidAlive: isDriverPidAlive,
  snapshot: getProcessSnapshot,
  now: () => new Date().toISOString()
}

/**
 * The most a claim's own strings may say in a status cell.
 *
 * `requestId` and `startedAt` come off a file on disk and are rendered into
 * `renderTaskStatusTable`'s padded markdown rows and into the `task_status`
 * state string — the exact string the Operator doctrine keys its single action
 * off.
 * Replacing only the non-printable characters is not enough: the whole
 * printable range includes the punctuation the state phrases themselves are
 * built from, so a `requestId` reading `abc) — running (pid 4242` would render
 * `starting (start request abc) — running (pid 4242)` and name a state the
 * machine is not in. So `requestId` is narrowed to the alphabet its real
 * values use — a hex identity — everything else becomes `?`, and the length is
 * bounded.
 *
 * `startedAt` is not narrowed but RE-RENDERED, from the instant it names
 * rather than from the characters it carries (`displayClaimTimestamp`): a
 * string built out of a parsed number can carry nothing to escape from, and —
 * the reason this is not merely another way to be safe — an alphabet silently
 * changed the VALUE. `2026-09-27 12:00:00Z` is a time `Date.parse` accepts and
 * that alphabet turned into `2026-09-27?12:00:00Z`, which parses to nothing;
 * `deriveLoopState` then compared that against the driver lock, failed to read
 * it, and let an old dead lock suppress a live claim — the `no driver` this
 * state exists to remove, reappearing for exactly one timestamp shape.
 *
 * This is display-side only. The store's parser rejects a `requestId` that
 * could name a path (see `start.ts`'s `isSafeRequestId`) but still accepts any
 * `startedAt`: an odd claim is still a claim, and refusing to READ one would
 * cost the accurate reading this whole state exists to give.
 */
const CLAIM_FIELD_DISPLAY_MAX = 64

/** Hex digests and the `-`/`_` a hand-written or older identity may carry — never a space, a bracket or a dash-like punctuation the state phrases use. */
const REQUEST_ID_DISPLAY_ALPHABET = /[^A-Za-z0-9._-]/g

function displaySafeClaimField(value: string, alphabet: RegExp): string {
  const narrowed = value.replace(alphabet, '?')
  return narrowed.length > CLAIM_FIELD_DISPLAY_MAX ? `${narrowed.slice(0, CLAIM_FIELD_DISPLAY_MAX)}…` : narrowed
}

/**
 * A claim's accepted-at as the canonical spelling of the instant it names —
 * the same instant every window predicate ages it by, so what a reader is
 * shown and what the machine decided on are one time, however the claim
 * happened to spell it. See {@link CLAIM_FIELD_DISPLAY_MAX}'s own note.
 *
 * Unreachable through `readStartClaim`, which answers `null` for a claim whose
 * time does not parse (`claimIsPastReporting`), but total anyway: a renderer
 * that cannot be handed an arbitrary string is one no later caller has to
 * remember to sanitize for.
 */
function displayClaimTimestamp(value: string): string {
  const at = Date.parse(value)
  return Number.isFinite(at) ? new Date(at).toISOString() : 'an unreadable time'
}

/**
 * A claim names a task the way the call that wrote it addressed one: a
 * standalone target carries the Issue number itself, a tranche target carries
 * the ordinal it was started by. Matching the ordinal needs this task's own
 * address, which the caller already holds — resolving it here would be a forge
 * read inside a reader whose whole contract is that it makes none.
 */
function claimMatchesTask(record: StartRecord, task: number, address: TaskAddress): boolean {
  const target = record.target
  if ('issue' in target) return target.issue === task
  return address !== null && target.tranche === address.tranche && target.id === address.id
}

/**
 * The newest start claim for this task, read as a state — or `null` when no
 * claim names it at all, which is the one case that is genuinely `no_driver`.
 *
 * A claim still inside the start handler's own stale-claim window is a start
 * coming up (`starting`), and so is one past that window whose launched process
 * is still alive: that is a preparation outlasting any fixed wait, exactly the
 * reading `task_start`'s own supersede path takes of the same record (its
 * `claimIsStale` and its `claimLaunchIsAlive`, shared rather than re-derived,
 * so both places mean one window and one liveness test). A claim past the
 * window whose process is gone, with no driver lock to show for it, is a start
 * that did not come up — reported as that, naming its request, rather than as
 * the absence it looks like.
 *
 * TWO kinds of claim say nothing about a start at all, and both read `null`
 * here — the caller's `no_driver`, exactly as before this state existed:
 *
 *   - A claim whose launch was CONFIRMED. That outcome means the run's own
 *     driver lock appeared and named a live pid, so the run this claim started
 *     did come up. Whatever became of it afterwards is the business of the
 *     records that run wrote, never of the claim.
 *   - A claim past `START_CLAIM_REPORTING_WINDOW_MS`. A successful start never
 *     releases its claim, so the file outlives its run by hours; past that
 *     bound it cannot tell a launch that never came up from a run that came up,
 *     worked, and left nothing behind. Asserting the first about the second is
 *     the same false report — with the sign flipped — that `no driver` was.
 *
 * `exceptRequestId` drops one claim from the reading: the caller's OWN. A
 * writer that asks this question asks it about OTHER starts — `task_start`
 * writes its claim before it reads any state, so without this it would find
 * the claim it wrote a moment ago and refuse its own launch as a duplicate of
 * itself. A pure reader passes none, and sees every claim.
 */
export function readStartClaim(
  root: string,
  task: number,
  address: TaskAddress,
  deps: StartClaimDeps = defaultStartClaimDeps,
  exceptRequestId?: string
): StartClaimState | null {
  let newest: { record: StartRecord; at: number } | null = null
  for (const record of deps.claims(root)) {
    if (record.requestId === exceptRequestId) continue
    if (!claimMatchesTask(record, task, address)) continue
    const parsed = Date.parse(record.startedAt)
    // A record whose own timestamp does not parse sorts oldest, so it never
    // outranks a claim that carries a readable time — and if it is the only
    // one, `claimIsPastReporting` answers for it below: a claim with no
    // measurable age says nothing about the present.
    const at = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY
    if (newest === null || at >= newest.at) newest = { record, at }
  }
  if (newest === null) return null
  const record = newest.record
  if (record.confirmedAt !== undefined) return null
  if (claimIsPastReporting(record, deps.now)) return null
  const alive = claimLaunchIsAlive(record, deps.isPidAlive, deps.snapshot)
  const kind = !claimIsStale(record, deps.now) || alive ? 'starting' : 'start_did_not_come_up'
  return {
    kind,
    requestId: displaySafeClaimField(record.requestId, REQUEST_ID_DISPLAY_ALPHABET),
    startedAt: displayClaimTimestamp(record.startedAt)
  }
}

export type TaskLoopState =
  | { kind: 'running'; pid: number; startedAt: string }
  | { kind: 'paused'; reason: PauseReason; detail?: string; round: number }
  | { kind: 'published'; round: number }
  | { kind: 'exited'; reason: DriverExitReason; lastDecision: string }
  // O4: an open task Issue whose brief is not frozen yet — planned, never
  // started. Distinct from `no_driver` (a brief WAS frozen, but nothing runs):
  // `buildRow` sets it without reading the outbox at all, since a run freezes
  // the brief in preparation before it ever writes a driver lock, so no frozen
  // brief means no run has begun. `deriveLoopState` itself never returns it.
  | { kind: 'not_started' }
  // A start this machine accepted, before its driver lock exists — the two
  // readings above are the only records that can say so, and they are consulted
  // last, where nothing else carries a fact about this task at all.
  | StartClaimState
  | { kind: 'no_driver' }

/**
 * `pause-state.json` is written on every pause but never cleared on resume
 * (today's outbox shape — a future consolidated control store is expected to
 * change this) — so it can still be sitting on disk naming an old round
 * after that same task later resumed and published cleanly. A published
 * round at or past the paused round means that pause was resumed past;
 * `published` (derived from the effect markers alone) wins over a stale
 * `paused` reading in that case.
 *
 * A DEAD driver lock is itself the signal that the last run
 * exited abnormally — every normal exit path (a decided `pause`, a
 * `publish`, or a clean `no_driver`-since-never-run) either clears the lock
 * (the outer `finally`) or never wrote one crediting the current run. So a
 * lock naming a dead pid, checked BEFORE the published/paused reading below,
 * means the last run's own `driver_exited` role-log trace — if one exists —
 * is more informative than a possibly much older pause/publish record.
 *
 * But a FRESH start claim — one accepted strictly after that dead lock was
 * written — is newer still, and outranks the exit trace: it belongs to a run
 * started AFTER the one that exited, a start coming up whose own driver lock has
 * not appeared yet, not the run that wrote the trace. Reporting a start the
 * Operator had just accepted as `exited` sent it to start the task again, and
 * the run already coming up then had a second developer put on its branch — the
 * exact failure this precedence closes. Freshness is measured the SAME way,
 * against the same lock, whether the claim overrides the exit trace here or is
 * the last-resort reading below (`claimPostdatesLock`), so "outranks the exit
 * record" and "outranks the empty fallback" can never come to mean two
 * different comparisons; and a start that REPLACED an earlier failed one for
 * this task changes nothing, since `readStartClaim` reads the newest claim, so
 * it is the replacement's own accepted-at that is compared, never the one it
 * replaced.
 *
 * A start claim is otherwise the LEAST authoritative signal here: a live driver
 * still reads `running` whatever a claim says, and a pause or a published round
 * still wins over it, because each is backed by a record of something that
 * actually happened to a run while a claim only says a start was accepted. So a
 * claim decides only two things — it overrides the previous run's exit trace
 * when it is fresh, and it is the one reading left where nothing else describes
 * the task at all. `startClaim` is a thunk read ONCE and only after a live
 * driver is ruled out, so a running task pays nothing for the claim directory
 * listing.
 */
export function deriveLoopState(
  root: string,
  task: number,
  loopLog: LoopLogLookup = { repo: resolveRepoSync(), loopsRoot: loopsRoot() },
  startClaim: () => StartClaimState | null = () => readStartClaim(root, task, null)
): TaskLoopState {
  const lock = readDriverLock(root, task)
  if (lock && isDriverPidAlive(lock.pid)) return { kind: 'running', pid: lock.pid, startedAt: lock.startedAt }
  // Falls through here in the brief window between a `--background` start
  // (`task-run-background.ts`) acknowledging controller ownership and its
  // detached child reaching its OWN `driver.pid.json` write above — or after
  // that child's own lock is somehow cleared while it is genuinely still
  // running. `findRecordedControllerRun` never overrides a live legacy
  // lock (checked first, unchanged) and never claims 'running' for a
  // controller this host cannot itself verify (O2's "task status attaches
  // by run identity").
  const controller = findRecordedControllerRun(task)
  if (controller) return { kind: 'running', pid: controller.pid, startedAt: controller.startedAt }

  // The start claim, read once now that a live driver is ruled out (a running
  // task returned above and never pays for it) and consulted on two paths
  // below. It is FRESH when it postdates this task's most recent driver lock —
  // or when there is no lock at all: such a claim was accepted after the run
  // that wrote the lock, so it speaks for a start still coming up, not for that
  // earlier run. A lock the claim does NOT postdate is this start's own driver,
  // or a later one — the driver appeared and the claim stops speaking. An
  // unreadable timestamp on either side is not fresh: a comparison that cannot
  // be made is not evidence for the louder reading. The claim's `startedAt` is
  // the canonical spelling of the instant its record carries
  // (`displayClaimTimestamp`), never a narrowed rendering of the characters, so
  // this compares two records' times, not two display strings, whatever shape
  // the claim on disk spelled its own time in.
  const claim = startClaim()
  const freshClaim: StartClaimState | null =
    claim !== null && (lock === null || claimPostdatesLock(claim.startedAt, lock.startedAt)) ? claim : null

  if (lock) {
    const trace = readLastDriverExited(task, loopLog)
    if (trace) {
      // A fresh start outranks the previous run's exit trace — see this
      // function's own header for why, and for why a replaced earlier failed
      // start does not change which time is compared.
      if (freshClaim !== null) return freshClaim
      return { kind: 'exited', reason: trace.reason, lastDecision: trace.lastDecision }
    }
  }

  const publication = newestPublication(root, task)
  const pause = readPauseState(root, task)
  if (pause && !pauseOver(root, task, pause, publication)) {
    return { kind: 'paused', reason: pause.reason, detail: pause.detail, round: pause.round }
  }
  if (publication !== null) return { kind: 'published', round: publication.round }
  // The last-resort reading: on the one path that otherwise ends in
  // `no_driver`, a fresh start claim is the only record that says anything about
  // this task at all.
  return freshClaim ?? { kind: 'no_driver' }
}

/** Was this claim accepted strictly after that driver lock was written? `false` whenever either timestamp does not parse — see {@link deriveLoopState}. */
function claimPostdatesLock(claimStartedAt: string, lockStartedAt: string): boolean {
  const claimAt = Date.parse(claimStartedAt)
  const lockAt = Date.parse(lockStartedAt)
  return Number.isFinite(claimAt) && Number.isFinite(lockAt) && claimAt > lockAt
}

/**
 * The command that continues a paused task, with or without a pull request: `vinaya task run` for the task, in the
 * address form its branch takes, with the agent, model and effort its pause holds — the same command its pause
 * comment printed.
 */
export function continueCommandFor(
  task: { issue: number; branch: string },
  pause?: { agent?: string; model?: string; effort?: string } | null
): string {
  return noPushResumeCommandFor(task.issue, task.branch, pause?.agent, pause?.model, pause?.effort)
}

// --- O2: last round's verdict lines ---------------------------------------

export type RoundVerdictLines = { round: number; reviewer: string | null; security: string | null }

function firstLine(text: string): string {
  return (text.split('\n')[0] ?? '').trim()
}

/**
 * The last round this task's folder carries a verdict file for —
 * `rounds/<n>/reviewer.md` / `rounds/<n>/security.md`, whichever is highest —
 * read regardless of whether that round has since published: `publishRound`
 * only ever reads these files, it never moves or deletes them, so held and
 * published verdicts are the same file, told apart only by
 * `deriveLoopState`'s own published/paused reading.
 */
export function lastRoundVerdictLines(root: string, task: number): RoundVerdictLines | null {
  let entries: string[]
  try {
    entries = readdirSync(runPath(root, task, { area: 'rounds' }))
  } catch {
    return null
  }
  let round: number | null = null
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue
    const n = Number(name)
    const hasVerdict =
      readIfExists(runPath(root, task, { area: 'round', round: n, file: 'reviewer.md' })) !== null ||
      readIfExists(runPath(root, task, { area: 'round', round: n, file: 'security.md' })) !== null
    if (hasVerdict && (round === null || n > round)) round = n
  }
  if (round === null) return null
  const reviewerText = readIfExists(runPath(root, task, { area: 'round', round, file: 'reviewer.md' }))
  const securityText = readIfExists(runPath(root, task, { area: 'round', round, file: 'security.md' }))
  return {
    round,
    reviewer: reviewerText ? firstLine(reviewerText) : null,
    security: securityText ? firstLine(securityText) : null
  }
}

// --- where the run is: round, phase, time in phase -------------------------

/**
 * The loop's own control record, read as a place rather than a state word:
 * which round, which phase (as a reader sees it — `taskPhaseLabel`, one-to-one
 * with the phase the loop recorded), the recorded phase itself (what the
 * history lookup compares against), and how long the run has been there.
 *
 * "How long" is measured from the record's OWN `recordedAt` — the driver
 * writes it at every transition — never from a lock's start time, a file's
 * mtime, or any other wall-clock stand-in for when the phase began. `null`
 * when no `loop_state` record exists: no run ever persisted state for this
 * task, so there is no phase to report.
 */
export type LoopPhaseReading = {
  round: number
  recordedPhase: string
  phase: string
  /** `null` when the record's own timestamp does not parse — an unrecorded fact, reported as one rather than as a zero the record never carried. */
  minutesInPhase: number | null
}

export function readLoopPhase(root: string, task: number, now: () => Date = () => new Date()): LoopPhaseReading | null {
  const deps = defaultControlStoreDeps(() => tasksExecutionRoot(root))
  const record = readLoopState(deps, task)
  if (record.status !== 'ok') return null
  const recordedAtMs = Date.parse(record.value.recordedAt)
  return {
    round: record.value.round,
    recordedPhase: record.value.phase,
    phase: taskPhaseLabel(record.value.phase),
    // A clock that reads behind the record (a machine whose time moved, a
    // record written by another host) reports zero, never a negative age. A
    // timestamp that does not parse at all reports NOTHING: the record's
    // `isoTimestamp` is only a non-empty string, so a corrupted or hand-edited
    // record reaches here, and inventing `0m` for it would state an age no
    // record carries.
    minutesInPhase: Number.isFinite(recordedAtMs)
      ? Math.max(0, Math.round((now().getTime() - recordedAtMs) / 60_000))
      : null
  }
}

/**
 * An Engine run's place, read from its driver log's newest stage-change line — the version-2 driver writes no
 * `loop_state` record, so this is where its round and stage live. Minutes in stage run from that line's own time.
 * `ended` is true when the run's ending record (its exit line, a cancel, a new process's start) followed the line.
 * `null` when the log holds no stage-change line, or cannot be read.
 */
export function readEngineStage(
  root: string,
  task: number,
  now: () => Date = () => new Date()
): (LoopPhaseReading & { ended: boolean; paused: boolean }) | null {
  let text: string
  try {
    text = readFileSync(loopLogPathFor(null, task, root), 'utf8')
  } catch {
    return null
  }
  const newest = newestStage(text.split('\n'))
  if (newest === null) return null
  return {
    round: newest.round,
    recordedPhase: newest.stage,
    phase: STAGES[newest.stage],
    minutesInPhase: Math.max(0, Math.round((now().getTime() - newest.at) / 60_000)),
    ended: newest.ended,
    paused: PAUSED_STAGE_ACTOR[newest.stage] !== undefined
  }
}

// --- the newest confidence on record ---------------------------------------

/**
 * The newest round whose confidence is on record, from the two records that
 * carry one:
 *
 *   - the round's accepted Developer turn results (`turn-result-<attempt>.json`,
 *     under that round's own Developer folder, written once by the driver):
 *     the newest accepted one's confidence, when it is `completed`, and
 *   - the run's published marker, which records every round's
 *     confidence at publish.
 *
 * A round whose newest accepted result states no confidence (`blocked`,
 * `needs_ruling`), or that holds no accepted result at all, is skipped — this
 * never carries an older round's figure forward under a newer round's number,
 * and never makes one up.
 */
function readStatedConfidence(root: string, task: number): TaskConfidence | null {
  let entries: string[]
  try {
    entries = readdirSync(runPath(root, task, { area: 'rounds' }))
  } catch {
    return null
  }
  const rounds = entries
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .sort((a, b) => b - a)
  for (const round of rounds) {
    const confidence = confidenceFromRecords(readTurnResultRecords(root, task, round))
    if (confidence === 'absent') continue
    return { round, percent: confidence.value, source: 'stated' }
  }
  return null
}

/**
 * The highest round a run's own published summary recorded a confidence FOR —
 * principal-authored comments only, the same trust boundary every other forge
 * read here applies. Pure over the comments it is handed, so the rule below is
 * unit-testable without a forge.
 *
 * A row the loop never asked for a confidence at all is SKIPPED rather than
 * reported: round 1 is never asked, so its own summary cell is the table's
 * not-asked glyph, and reporting that as a confidence would tell a reader the
 * developer skipped a statement nothing ever requested.
 */
export function confidenceFromSummaryComments(
  comments: readonly { body: string; author: string | null }[],
  allowlist: readonly string[]
): TaskConfidence | null {
  let newest: TaskConfidence | null = null
  for (const comment of comments) {
    if (!isPrincipal(comment.author, allowlist as string[])) continue
    if (!isPublishedSummaryComment(comment.body)) continue
    for (const row of parseSummaryConfidenceRows(comment.body)) {
      if (!row.asked) continue
      if (newest === null || row.round >= newest.round) {
        newest = { round: row.round, percent: row.percent, source: 'published-summary' }
      }
    }
  }
  return newest
}

/**
 * The forge half of the read above, through ONE status read's own comment
 * reader (`task-status-history.ts`'s `prCommentReaderForOneStatusRead`):
 * remembered per pull request across reads, and capped within a single read, so
 * a listing with many published tasks cannot spawn an unbounded number of
 * synchronous subprocesses and an Operator polling `task_status` re-pays
 * nothing. `null` — no confidence — when the read failed or the budget is
 * spent.
 */
function publishedSummaryConfidence(
  prNumber: number,
  allowlist: readonly string[],
  readComments: SummaryCommentReader
): LastConfidence {
  const answer = readComments(prNumber)
  if (answer.kind === 'unread') return { kind: 'unread' }
  if (answer.kind === 'failed') return { kind: 'none' }
  const confidence = confidenceFromSummaryComments(answer.comments, allowlist)
  return confidence === null ? { kind: 'none' } : { kind: 'confidence', confidence }
}

/**
 * What the confidence column knows about a row. `none` is a real absence — no
 * record carries a figure — while `unread` is an UNKNOWN: a bound stopped this
 * status read from asking at all, and reporting that as an absence would be the
 * one invented fact every other cell in this table avoids.
 */
export type LastConfidence = { kind: 'confidence'; confidence: TaskConfidence } | { kind: 'none' } | { kind: 'unread' }

/**
 * What this column needs of a comment reader: a body and an author, and the
 * same three answers `PrCommentReader` gives (read, failed, or never asked).
 *
 * Narrower than `PrCommentReader` on purpose. That reader's own comments carry a
 * `createdAt` the history read needs and this one never looks at, and a reader
 * built out of comments a pull request's OWN facts read already fetched has no
 * `createdAt` to offer — so typing this column's dependency by what it actually
 * reads is what lets one forge read serve both columns
 * (`buildRow`). `prCommentReaderForOneStatusRead` still satisfies it unchanged.
 */
export type SummaryCommentReader = (
  pr: number
) =>
  | { kind: 'read'; comments: readonly { body: string; author: string | null }[] }
  | { kind: 'failed' }
  | { kind: 'unread' }

/**
 * The stated figure wins over the summary when both exist: the round's
 * accepted turn results are written as each turn ends, so they are never older
 * than the summary written at publish. The summary is read only for a
 * run that has PUBLISHED — the one state in which a summary exists at all —
 * so an in-flight row costs no extra forge call for this field.
 */
export function readLastConfidence(
  root: string,
  task: number,
  published: { prNumber: number; allowlist: readonly string[]; readComments: SummaryCommentReader } | null
): LastConfidence {
  const stated = readStatedConfidence(root, task)
  if (stated !== null) return { kind: 'confidence', confidence: stated }
  if (published === null) return { kind: 'none' }
  return publishedSummaryConfidence(published.prNumber, published.allowlist, published.readComments)
}

// --- rendering -------------------------------------------------------------

export type TaskStatusRow = {
  tranche: string
  id: string
  issue: number
  pr: { number: number } | null
  state: TaskLoopState
  /** The loop's own recorded round, or `null` when no control record exists for this task. */
  round: number | null
  /** The phase a reader sees, and the phase the loop recorded — both `null` with no control record. */
  phase: string | null
  recordedPhase: string | null
  minutesInPhase: number | null
  /** `false` when no driver is running: the phase is the last one the run RECORDED, not a place it is in now, and `minutesInPhase` is time since that record. `null` with no control record at all. */
  phaseIsCurrent: boolean | null
  lastConfidence: TaskConfidence | null
  /** `true` when a bound stopped this row's confidence from being READ at all — an unknown, not the absence `lastConfidence: null` reports. */
  lastConfidenceUnread: boolean
  /** What this phase has typically taken on this repository's recently merged tasks — history, never a forecast; `null` for a phase with no comparable history or too few past intervals. */
  phaseHistory: TaskPhaseHistory | null
  /**
   * What this row's own pull request reports on its head — `null` both for a
   * row with no pull request and for a read that failed, told apart by `pr`
   * itself: a row with a pull request and no facts is an unread pull request,
   * which the table says rather than showing an absence the forge never
   * reported.
   */
  prFacts: TaskPrFacts | null
  /**
   * For a paused row, what that pause is waiting for — the SAME reading
   * `task_start`'s own gate takes of the same two records
   * (`defaultPauseDisposition`), so the next action this table names and the
   * tool that would move the run can never disagree. `null` for every row that
   * is not paused.
   */
  pauseDisposition: PauseDisposition | null
  /** Set on a `ruled` pause whose newest ruling is of the kind `cancel`: no start continues it. */
  ruledCancel?: true
  /** The runner the task's run belongs to: the Engine, unless its record names the removed runner; absent, the Engine. */
  runner?: RecordedRunner
  /** For an Engine run, its run directory, checkpoint and driver lock, read by path; null for a run of the removed runner. */
  engine?: EngineRunReading | null
}

/** For a task whose record names the removed runner, the refusal start, resume and switch give it; otherwise empty. */
export function removedRunnerNote(row: Pick<TaskStatusRow, 'issue' | 'runner'>): string {
  return row.runner === REMOVED_RUNNER
    ? ` · ${removedRunnerRefusalText({ code: 'recorded_on_removed_runner', task: row.issue })}`
    : ''
}

/** The runner a task's run belongs to, and for an Engine run what its own run directory holds. */
export function runnerReadingFor(issue: number, root: string): Pick<TaskStatusRow, 'runner' | 'engine'> {
  const runner = readTaskRunner(issue, root)
  return { runner, engine: runner === 'vinaya-engine' ? readEngineRun(issue, root) : null }
}

/** The state cell's note for an Engine run: whether its checkpoint is there to continue from and who holds its lock. */
export function engineRunNote(engine: EngineRunReading | null | undefined): string {
  if (!engine) return ''
  const lock = engine.lock === null ? 'no lock' : `lock pid ${engine.lock.pid}${engine.lock.alive ? '' : ' (dead)'}`
  return ` · Engine run, ${engine.checkpoint ? 'checkpoint kept' : 'no checkpoint'}, ${lock}`
}

/**
 * Whether the phase the control record names is where the run actually IS.
 *
 * A live driver is in its phase. A `paused` run is too — it waits there for a
 * person — but ONLY when the two records agree: `pause-state.json` is written at
 * every pause and never cleared on resume, so a task that paused at round 1, was
 * resumed, and then died mid-round still derives `paused` off that stale record
 * while `loop_state` reads the round it actually reached and the phase it was
 * working in. Reporting that phase as current would assert developing is
 * happening while no driver exists — the exact misstatement the marking exists
 * to prevent — so a pause whose own recorded phase is not `pause` is treated
 * like any other stopped run.
 *
 * Everything else is a phase nothing is in any more: a published run is
 * finished, and `no_driver`/`exited` mean the driver vanished mid-flight.
 */
export function phaseIsCurrentFor(state: TaskLoopState, recordedPhase: string): boolean {
  if (state.kind === 'running') return true
  return state.kind === 'paused' && recordedPhase === 'pause'
}

/** What a running row's run is waiting for, as both the table and the status tool say it; otherwise empty. */
export function runWaitNote(row: Pick<TaskStatusRow, 'state' | 'engine'>): string {
  const wait = row.engine?.wait
  // A start that waits for room shows whatever the row reads: it holds no lock yet.
  return wait && (wait.reason === 'room' || row.state.kind === 'running') ? `, ${describeRunWait(wait)}` : ''
}

function renderStateText(
  state: TaskLoopState,
  disposition: PauseDisposition | null = null,
  ruledCancel = false
): string {
  switch (state.kind) {
    case 'running':
      return `running (pid ${state.pid})`
    case 'paused': {
      // O3: a paused row says what the pause is waiting for, read off the same
      // disposition the `next` column is. A run a ruling has already authorized
      // reads `ruled, start continues it` (and `next` is `start`), one still
      // owed a ruling reads `needs ruling` (and `next` is `rule`) — never
      // `exited`. Every other disposition keeps the bare reason, as before.
      const usageLimit = describeUsageLimitPause(state.detail)
      if (usageLimit !== null) return `paused — ${usageLimit}`
      const base = `paused (${state.reason})`
      if (disposition === 'awaiting_ruling') return `${base} — needs ruling`
      if (ruledCancel) return `${base} — ruled cancel, cancel ends it`
      if (disposition === 'ruled') return `${base} — ruled, start continues it`
      return base
    }
    case 'published':
      return 'published'
    case 'exited':
      return `exited (${state.reason}) — last decision: ${state.lastDecision}`
    case 'not_started':
      return 'not started'
    case 'starting':
      return `starting (start request ${state.requestId})`
    case 'start_did_not_come_up':
      return `start did not come up (start request ${state.requestId}, accepted ${state.startedAt})`
    case 'no_driver':
      return 'no driver'
  }
}

// --- the one thing to do about this row next --------------------------------

/**
 * Every run state, mapped to what the Principal does about it next — the SAME
 * mapping `harness/processes/vinaya-strict/executing/operator/doctrine.md`'s own state-to-action table gives, one
 * row per state, read off that table's `Next` column by a test rather than
 * kept in step by hand. It is a `Record` over the state kinds deliberately: a
 * state added to `TaskLoopState` without a next action beside it is a
 * typecheck error, not a row that silently renders nothing.
 *
 * `by_pause_disposition` is not an action — it is the one state whose answer
 * depends on what the pause is waiting for, resolved through
 * {@link NEXT_ACTION_BY_PAUSE_DISPOSITION} below, exactly as the doctrine's
 * own paused row resolves it.
 */
export const NEXT_ACTION_BY_STATE_KIND: Record<TaskLoopState['kind'], TaskNextAction | 'by_pause_disposition'> = {
  not_started: 'start',
  // A start already accepted needs nothing done about it: the doctrine's action
  // here is to read again, and the wait is bounded by the claim itself.
  starting: 'wait',
  start_did_not_come_up: 'start',
  running: 'wait',
  paused: 'by_pause_disposition',
  // A published round is the loop's own last act; what follows is the review
  // gate's answer, and the merge rule below is what turns this into `merge`.
  published: 'wait',
  exited: 'start',
  no_driver: 'start'
}

/**
 * A pause is not one situation, and its four dispositions route to four
 * different seats — the same four the doctrine's paused row already names, in
 * the same order, with the same tools behind them: a decision the Principal
 * owes (`task_resume` authenticates it), a decision already taken as resume or
 * a hiccup the loop resumes itself (`task_start` continues it), a decision
 * already taken as CANCEL (no continuation may reverse it), and a record this
 * host cannot read at all — a defect to report, never a state to act on.
 */
export const NEXT_ACTION_BY_PAUSE_DISPOSITION: Record<PauseDisposition, TaskNextAction> = {
  awaiting_ruling: 'rule',
  // A ruling is already posted that postdates this pause — `task_start`
  // continues it (by handing it to `task_resume`), so the action is `start`,
  // not another `rule`.
  ruled: 'start',
  resolved_resume: 'start',
  self_resuming: 'start',
  resolved_cancel: 'cancel',
  unreadable: 'investigate',
  // A pause record that reads as no hold at all (a round already published
  // past) leaves the continuation to `task_start`, which is what the state's
  // own doctrine row names.
  none: 'start'
}

/**
 * The one code-review verdict value that counts as clean here — `APPROVE`,
 * and nothing else.
 *
 * `LGTM` is a value the extractor's own pattern accepts, and it was in this set
 * until a review pointed out that the merge gate does not: `checkReviewGate`
 * treats only `APPROVE` as clean, so a row whose newest verdict read `LGTM`
 * would have named `merge` for a head the gate itself refuses. This set is
 * narrower than the extractor's vocabulary on purpose, and the direction of the
 * difference is the safe one.
 */
const CLEAN_CODE_REVIEW = new Set(['APPROVE'])

/**
 * Is this row's own head ready to merge? The review gate green AND both
 * verdicts on that head clean — never a re-derivation of the gate's own rule
 * (`checkReviewGate` reads labels, ruling ordinals and an input manifest this
 * reader never fetches), and never a verdict bound to some earlier head
 * (`taskPrFactsFrom` has already dropped those).
 *
 * The gate's own conclusion is the authority; the two verdict values are read
 * beside it so the cell a reader is shown and the action beside it rest on the
 * same facts, rather than on a green word whose reason is somewhere else.
 */
function headIsReadyToMerge(facts: TaskPrFacts | null): boolean {
  if (facts === null || facts.gate !== 'green') return false
  return CLEAN_CODE_REVIEW.has(facts.codeReview ?? '') && facts.security === 'PASS'
}

/**
 * Is a driver still working this task? Merge-readiness never overrides these
 * two states, because a live run can push another commit seconds from now: the
 * gate went green on the head this read saw, and telling the Principal to merge
 * races the very loop that is still working. `wait` is the truthful answer for
 * both, and the next read says `merge` once the run stops.
 */
function driverIsLive(state: TaskLoopState): boolean {
  return state.kind === 'running' || state.kind === 'starting'
}

/**
 * The one action the `Next` column names for a row.
 *
 * Merge-readiness wins over the state's own action, because it is the newer
 * fact: a run that has published and whose gate is green needs a merge, not
 * another read. Three answers it never overrides. Two are decisions already
 * made or unreadable: a pause resolved as CANCEL — telling the Principal to
 * merge what they already cancelled would reverse their own decision — and a
 * record this host could not read, where every reading is suspect and the only
 * honest instruction is to look. The third is a driver still working the task
 * (see {@link driverIsLive}), where the head this read judged is not the head
 * the run will finish on.
 */
export function nextActionFor(row: TaskStatusRow): TaskNextAction {
  // A posted `cancel` is a decision taken: neither a start nor a merge reverses it.
  if (row.ruledCancel) return 'cancel'
  const fromState = NEXT_ACTION_BY_STATE_KIND[row.state.kind]
  const action =
    fromState === 'by_pause_disposition'
      ? // A paused row whose disposition was not read is one a decision is owed
        // on, as far as this table can tell — the doctrine's own default for the
        // paused row, and the seat a reader is safest sent to.
        NEXT_ACTION_BY_PAUSE_DISPOSITION[row.pauseDisposition ?? 'awaiting_ruling']
      : fromState
  if (action === 'cancel' || action === 'investigate' || driverIsLive(row.state)) return action
  return headIsReadyToMerge(row.prFacts) ? 'merge' : action
}

/**
 * One table, one row per task — the same columns whether one task is named or
 * every open one is listed, and the same table `task_status` returns in its own
 * `table` field, rendered by this one function so the tool and the command can
 * never print different columns for the same records. A fact with no record
 * reads `—`: an empty cell is a recorded absence, never a zero or a guess.
 *
 * Markdown, and padded: the pipes make it a table wherever an Operator pastes
 * it as returned, and the padding keeps it readable in a terminal, so one
 * rendering serves both readers.
 *
 * The typical-time column is labelled as history in the header AND carries its
 * own sample count per row, so a reader can never mistake it for a forecast of
 * when this run leaves this phase. `renderTaskStatusHistoryNote` is the one
 * sentence that says so in words.
 *
 * The five pull-request columns are a SUMMARY of the head, not a diagnosis of
 * it: one word for CI, the newest verdict on that head from each reviewer, and
 * the review gate's own conclusion. Why a check failed is `task_pr_read`'s
 * answer, and a `red` word here is the reason to reach for it.
 */
const TABLE_HEADERS = [
  'task',
  'issue',
  'pr',
  'state',
  'round',
  'phase',
  'in phase',
  'confidence',
  'typical (history)',
  'head',
  'ci',
  'code review',
  'security',
  'gate',
  'next'
] as const

/** An absent cell. One glyph for every "no record carries this" case, so a reader learns it once. */
const NO_VALUE = '—'

/** A read this status read attempted and could not complete — an unknown, never the absence `NO_VALUE` states. */
const NOT_READ = 'not read'

/**
 * A `stated` figure is the developer's OWN statement, from the round's newest
 * accepted turn result, whether or not that round's review has completed — so
 * the cell says so: read as a completed round's outcome it would overstate what
 * happened. A `published-summary` figure is a completed round's own recorded
 * confidence and needs no qualifier.
 *
 * A round with no accepted result stating a confidence never reaches this cell
 * as `stated` at all, so `absent` never blames a developer for a statement
 * nothing recorded.
 */
function confidenceCell(confidence: TaskConfidence | null, unread: boolean): string {
  // A read this status read never made is not an absence: saying `—` here would
  // tell a reader no record carries a figure when nothing looked.
  if (unread) return NOT_READ
  if (confidence === null) return NO_VALUE
  const qualifier = confidence.source === 'stated' ? `round ${confidence.round}, stated` : `round ${confidence.round}`
  if (confidence.percent === null) return `absent (${qualifier})`
  return `${confidence.percent}% (${qualifier})`
}

/** The phase a run RECORDED, marked when no driver is running it any more — the state cell already says the driver is gone, and this stops the phase cell from asserting a place the run is still in. */
function phaseCell(row: TaskStatusRow): string {
  if (row.phase === null) return NO_VALUE
  return row.phaseIsCurrent === false ? `${row.phase} (last recorded)` : row.phase
}

function historyCell(history: TaskPhaseHistory | null): string {
  if (history === null) return NO_VALUE
  return `${history.typicalPhaseMinutes}m (n=${history.typicalPhaseSamples})`
}

// The mark on a phase that has already run past twice what the same phase typically took here
// (`OVER_TYPICAL_MARK`, shared with the follow view's over-typical line). A phase with no typical time never carries
// it — there is nothing to be twice OF, and a mark with no comparison behind it would be a judgement this table never
// makes.

/**
 * Has this phase run past twice its own typical time? History compared against
 * history: both sides are recorded facts, and the comparison is still not a
 * forecast — it says where this run sits against what already merged, never
 * when it will finish.
 */
export function phaseIsPastTwiceTypical(row: TaskStatusRow): boolean {
  if (row.phaseHistory === null || row.minutesInPhase === null) return false
  return row.minutesInPhase > 2 * row.phaseHistory.typicalPhaseMinutes
}

function inPhaseCell(row: TaskStatusRow): string {
  if (row.minutesInPhase === null) return NO_VALUE
  return phaseIsPastTwiceTypical(row) ? `${row.minutesInPhase}m ${OVER_TYPICAL_MARK}` : `${row.minutesInPhase}m`
}

/**
 * How many characters of a head sha the table shows. A row is one line and a
 * pull request's head is the one fact on it a reader carries to another tool,
 * so it is abbreviated the way git itself abbreviates — never truncated to
 * something no command would resolve.
 */
const HEAD_DISPLAY_CHARS = 7

/** The pull-request columns, in the header's own order: head, CI, code review, security, gate. */
function prCells(row: TaskStatusRow): string[] {
  // A row with no pull request has nothing to report here, and a read that
  // failed has nothing it MANAGED to report — two different cells, because a
  // dash would claim the forge answered.
  if (row.pr === null) return [NO_VALUE, NO_VALUE, NO_VALUE, NO_VALUE, NO_VALUE]
  const facts = row.prFacts
  if (facts === null) return [NOT_READ, NOT_READ, NOT_READ, NOT_READ, NOT_READ]
  return [
    facts.head === null ? NO_VALUE : facts.head.slice(0, HEAD_DISPLAY_CHARS),
    facts.ci,
    facts.codeReview === null ? NO_VALUE : facts.codeReview.toLowerCase(),
    facts.security === null ? NO_VALUE : facts.security.toLowerCase(),
    facts.gate === null ? NO_VALUE : facts.gate
  ]
}

/**
 * The state cell, already safe to render. A start that waits for room keeps its note whole under its own, larger cap:
 * the note ends with the process a person ends to stop the wait.
 */
function stateCell(row: TaskStatusRow): string {
  const state = renderStateText(row.state, row.pauseDisposition, row.ruledCancel)
  const rest = `${engineRunNote(row.engine)}${removedRunnerNote(row)}`
  if (row.engine?.wait?.reason !== 'room') return cellSafe(`${state}${runWaitNote(row)}${rest}`)
  const wait = cellSafe(describeRunWait(row.engine.wait), ROOM_WAIT_DISPLAY_MAX)
  return `${cellSafe(state)}, ${wait} ${cellSafe(rest)}`
}

/** Every cell of one row, each already safe to render. */
function cellsFor(row: TaskStatusRow): string[] {
  const before = [`[${row.tranche}] ${row.id}`, `#${row.issue}`, row.pr ? `#${row.pr.number}` : NO_VALUE]
  const after = [
    row.round === null ? NO_VALUE : String(row.round),
    phaseCell(row),
    inPhaseCell(row),
    confidenceCell(row.lastConfidence, row.lastConfidenceUnread),
    historyCell(row.phaseHistory),
    ...prCells(row),
    nextActionFor(row)
  ]
  return [...before.map((cell) => cellSafe(cell)), stateCell(row), ...after.map((cell) => cellSafe(cell))]
}

/** The sentence that keeps the typical-time column honest in words as well as in its header — printed only when at least one row actually carries a figure. */
export function renderTaskStatusHistoryNote(): string {
  return "typical (history) = median time this phase took on this repository's recently merged tasks, with the number of past rounds behind it — history, not a prediction of when this run finishes."
}

/**
 * What one read of this table was: when it was taken, on which machine, and how
 * many tasks it listed. Every claim in the rows above is as old as this line
 * says and no newer — which is the whole reason it is printed: a table pasted
 * into an answer carries its own read time with it, so nobody has to ask
 * whether they are looking at a fresh reading or an earlier one.
 *
 * The count is of the rows this table carries. A listing it lists every open
 * task in; a single-task read, the one row asked for.
 */
export function renderTaskStatusFooter(rowCount: number, at: Date, host: string): string {
  const tasks = rowCount === 1 ? '1 task' : `${rowCount} tasks`
  return `read ${at.toISOString()} (UTC) on ${host} — ${tasks} listed`
}

/** What the renderer needs that is not a row — injectable so a test asserts a fixed footer rather than the wall clock and this machine's own name. */
export type TaskStatusTableDeps = {
  now: () => Date
  host: () => string
  hostPause?: () => HostPause | null
  cutOffWork?: () => CutOffWork | null
}

export const defaultTaskStatusTableDeps: TaskStatusTableDeps = {
  now: () => new Date(),
  host: () => hostname(),
  hostPause: () => readHostPause(),
  cutOffWork: () => countCutOffWork()
}

/**
 * The most one cell may say. The longest phrase this table renders is a start
 * that did not come up — a bounded request identity, a timestamp and their
 * labels — comfortably inside this, so no legitimate cell is ever shortened;
 * what it bounds is a value off a forge label or a record on disk, which is a
 * LABEL and never prose. The same reasoning `MAX_CHECK_NAME_CHARS` applies to a
 * check's own name in `task_pr_read`.
 */
const CELL_DISPLAY_MAX = 200

/** The most the note of a start that waits for room may say: two amounts, a folder path and the process. */
const ROOM_WAIT_DISPLAY_MAX = 1000

/**
 * Every cell's one exit before it is rendered, because a cell's value is not
 * this renderer's to trust and the table is relayed VERBATIM into the
 * Principal's view.
 *
 * Most cells come from a closed vocabulary, but some do not: the tranche slug is
 * whatever the forge label carried (`findTrancheSlug` slices the label prefix and
 * validates nothing at read time) and a state phrase can carry a pause reason or
 * a last-decision word off a record on disk. That is UNAUTHORED text in the same
 * sense `task_pr_read`'s own trust boundary means it — nobody to allowlist — so
 * it leaves through the same neutralization that boundary prescribes, and then
 * through the two characters that break a markdown table:
 *
 * 1. `sanitizeForgeText` — strip terminal colouring, redact secrets through this
 *    codebase's single `redact()` chokepoint, defang the two grammars that carry
 *    authority here (a Vinaya control comment's `<!--` opener, a line-anchored
 *    `VERDICT:` label), and cap. Without the defang, a label beginning `<!--`
 *    swallowed every cell and row after it in any markdown or HTML renderer —
 *    hiding columns from a reader while the Operator believed it had relayed the
 *    table intact — and the same cell could carry a control-comment shape into
 *    the Operator's own context.
 * 2. EVERY remaining `<` becomes `&lt;`, not just the comment opener. The opener
 *    is only the loudest of a family: `<span hidden>`, `<div
 *    style="display:none">`, `<style>` and `<script>` all fit inside a forge
 *    label's own length limit, and each hides the cells and rows after it in any
 *    renderer that honours raw HTML — the same harm, reached by a different tag.
 *    No legitimate cell this table renders contains an angle bracket, so this
 *    costs nothing a reader wanted.
 * 3. A vertical bar is ESCAPED (`\|`, which markdown renders as the bar itself)
 *    rather than dropped, so the value still reads as itself; one unescaped bar
 *    silently adds a column and the header stops naming what the row carries.
 * 4. A newline or carriage return becomes a space: no escape keeps a line break
 *    inside one cell, and a cell that ends its own row is the same defect.
 *
 * `&` is left alone deliberately: escaping it AFTER step 1 would turn that step's
 * own `&lt;!--` into visible `&amp;lt;!--`, and a bare ampersand renders as
 * itself in every reader this table reaches.
 */
function cellSafe(value: string, max: number = CELL_DISPLAY_MAX): string {
  return sanitizeForgeText(value, max)
    .replaceAll('<', '&lt;')
    .replaceAll('|', '\\|')
    .replaceAll(/[\r\n]+/g, ' ')
}

/** The lines the table carries while this computer is paused, the record's texts cleaned like cells; none otherwise. */
export function hostPauseTableLines(pause: HostPause | null = readHostPause()): string[] {
  if (pause === null) return []
  const said = describeHostPause(pause, cellSafe)
  return ['', `${said.charAt(0).toUpperCase()}${said.slice(1)}.`]
}

/** How much work `vinaya task continue` would look at. */
export type CutOffWork = { runs: number; batches: number }

export type CutOffWorkDeps = Omit<CutOffDeps, 'repo'> & {
  /** `null` when this checkout names no repository: its batches cannot be found. */
  repo: CutOffDeps['repo'] | null
  hostPause: () => HostPause | null
  disposition: (issue: number) => PauseDisposition
}

export function defaultCutOffWorkDeps(runtimeDir: string = runtimeDirForThisRepo()): CutOffWorkDeps {
  const origin = resolveRunRepoSync()
  const repo = origin && { owner: origin.owner.toLowerCase(), repo: origin.repo.toLowerCase() }
  return {
    runtimeDir,
    repo: repo && isSafeRepoSegment(repo.owner) && isSafeRepoSegment(repo.repo) ? repo : null,
    snapshot: getProcessSnapshot,
    startTime: liveStartTime,
    isPidAlive: isDriverPidAlive,
    startedAfterRecord: processStartedAfterRecord,
    hostPause: () => readHostPause(hostPauseFolder(runtimeDir)),
    disposition: (issue) => defaultPauseDisposition(issue, runtimeDir)
  }
}

/**
 * The runs and batches cut off on this computer that `vinaya task continue` would start again, as far as local records
 * say. A pause holds what it leaves: everything on a paused computer, and a run waiting for a ruling, cancelled or with
 * an unreadable pause. A run a cut off batch dispatched counts with its batch. What cannot be read is left out: a
 * status never fails over it.
 */
export function countCutOffWork(deps: CutOffWorkDeps = defaultCutOffWorkDeps()): CutOffWork {
  const work = { runs: 0, batches: 0 }
  try {
    if (deps.hostPause() !== null) return work
    const claimed = new Set<number>()
    const { repo } = deps
    for (const batch of repo === null ? [] : findCutOffBatches({ ...deps, repo })) {
      if (batch.kind !== 'cut_off') continue
      for (const issue of batch.claimed) claimed.add(issue)
      if (batch.record !== null) work.batches += 1
    }
    for (const issue of lockedRuns(deps.runtimeDir)) {
      if (claimed.has(issue)) continue
      try {
        // The readings of `cut-off-work.ts` use no repository for a run.
        const run = { ...deps, repo: repo ?? { owner: '', repo: '' } }
        const lock = readLock(issue, run)
        if (lock === null || stillRunning(issue, lock, run) !== null) continue
        const held = deps.disposition(issue)
        if (held === 'awaiting_ruling' || held === 'resolved_cancel' || held === 'unreadable') continue
        work.runs += 1
      } catch {
        // Left out of the count.
      }
    }
  } catch {
    // The folders themselves cannot be read: what was counted so far stands.
  }
  return work
}

/** The line that names the command which starts cut off work again; none when nothing was cut off. */
export function cutOffWorkTableLines(work: CutOffWork | null): string[] {
  if (work === null || work.runs + work.batches === 0) return []
  const counted = (count: number, one: string, many: string): string[] =>
    count === 0 ? [] : [`${count} ${count === 1 ? one : many}`]
  const said = [...counted(work.runs, 'run', 'runs'), ...counted(work.batches, 'batch', 'batches')].join(' and ')
  const them = work.runs + work.batches === 1 ? 'it' : 'them'
  return ['', `Cut off on this computer: ${said}. \`vinaya task continue\` starts ${them} again.`]
}

/** One open task whose Issue carries the blocked label. */
export type HeldTaskLine = TaskStatusIdentity & { hold: TaskHeld }

/** The table's lines about labelled tasks, one for each; none without any. */
export function heldTaskTableLines(held: readonly HeldTaskLine[]): string[] {
  if (held.length === 0) return []
  return [
    '',
    ...held.map(
      ({ tranche, id, issue, hold }) =>
        `Task ${cellSafe(tranche)} ${cellSafe(id)} (Issue #${issue}) ${TASK_HELD_PHRASE}, ${describeHoldAuthor(hold, cellSafe)}.`
    )
  ]
}

/** The table as lines: a header row, a markdown separator, then one row per task, every column padded to its widest cell, and one footer line last. */
export function renderTaskStatusTable(
  rows: readonly TaskStatusRow[],
  deps: TaskStatusTableDeps = defaultTaskStatusTableDeps,
  held: readonly HeldTaskLine[] = []
): string[] {
  // Escaped BEFORE the widths are measured, so a cell that grew by an escape
  // still pads to the column it is in.
  const body = rows.map((row) => cellsFor(row))
  const widths = TABLE_HEADERS.map((header, column) =>
    Math.max(header.length, ...body.map((cells) => (cells[column] as string).length))
  )
  const renderCells = (cells: readonly string[]): string =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column] as number)).join(' | ')} |`
  const separator = `| ${widths.map((width) => '-'.repeat(Math.max(3, width))).join(' | ')} |`
  const lines = [renderCells(TABLE_HEADERS), separator, ...body.map(renderCells)]
  if (rows.some((row) => row.phaseHistory !== null)) lines.push('', renderTaskStatusHistoryNote())
  lines.push(...heldTaskTableLines(held))
  lines.push(...hostPauseTableLines(deps.hostPause?.() ?? null))
  lines.push(...cutOffWorkTableLines(deps.cutOffWork?.() ?? null))
  lines.push('', renderTaskStatusFooter(rows.length, deps.now(), deps.host()))
  return lines
}

/** The ruling reads of a paused row, each through the tracker under the status read limit. */
function statusRulingDeps(source: TrackerSource): PauseRulingDeps {
  return {
    ...defaultPauseRulingDeps,
    fetchIssueRulings: (issue) =>
      readWithinStatusLimit(source, (tracker) => fetchIssueRulings(issue, async () => tracker)),
    fetchNewestIssueRulingOrdinal: (issue) =>
      readWithinStatusLimit(source, (tracker) => fetchNewestIssueRulingOrdinal(issue, async () => tracker)),
    fetchRulingKind: (rulingId) =>
      readWithinStatusLimit(source, (tracker) => fetchRulingKind(rulingId, async () => tracker))
  }
}

/**
 * A backlog ref renders through the SAME row shape as a tranche one —
 * `tranche` reads `backlog`, `id` reads the Issue number, everything else (PR
 * lookup, loop state) already generalizes over `TaskRef`'s two kinds via
 * `branchForRef`.
 *
 * O4: an open task Issue whose brief is not frozen yet is a PLANNED task, never
 * started — it gets a `not_started` row rather than being omitted (before this
 * task, returning `null` here made `task status` drop it and `task_status`
 * answer "no open task matches" for an open task, which an Operator read as the
 * tranche being finished). Only a frozen task reads the outbox for its real
 * loop state and open PR; a planned one has neither yet.
 *
 * Round, phase, time in phase, confidence and typical time are read for a
 * started task only: a planned one has no control record, no statement and no
 * phase to compare against history.
 */
/**
 * One claim listing for one status read, however many rows it has.
 *
 * `readStartClaims` lists and parses the whole unscoped control folder, and a
 * claim for a start that worked is never released — so that folder only grows,
 * and reading it once per row made a listing of N tasks pay N full scans of it.
 * The deps object built here is threaded through every row of the same read
 * instead, so the folder is listed at most once, and only if some row actually
 * reaches the claim (the thunk is still a thunk).
 */
export function claimDepsForOneRead(): StartClaimDeps {
  let cached: StartRecord[] | null = null
  return {
    ...defaultStartClaimDeps,
    claims: (root) => {
      cached ??= defaultStartClaimDeps.claims(root)
      return cached
    }
  }
}

/**
 * How many pull requests ONE status read will read facts for: the catalog's own
 * `DEFAULT_PAGE_LIMIT`, the size of the page `task_status` returns when a caller
 * names no limit — so a default-sized answer never carries a column nothing read.
 *
 * It IS a ceiling, and it exists for the reason a review named: these reads are
 * synchronous `gh` calls, and the long-lived task-tool server chains every request through
 * one promise, so an unbounded number of them would hold every other task's
 * queued call behind a listing of a busy repository, and a `gh` that hangs would
 * hold it behind one subprocess (bounded in turn by
 * `GH_STATUS_READ_TIMEOUT_MS`).
 *
 * It is deliberately HIGHER than the confidence column's own
 * `SUMMARY_CONFIDENCE_READS_PER_STATUS_READ`, which it was first borrowed from,
 * for two reasons. That reader asks about PUBLISHED rows only, while this one
 * asks about every row with a pull request — strictly more. And recovering a
 * truncated row costs MORE than reading it up front: reading it by name is one
 * Issue read plus one pull-request read, where the listing would have spent one.
 * A bound that makes the ordinary listing pay twice over is not a saving.
 *
 * Past the budget the remaining rows read `not read` — the word this table
 * already uses for a read nothing made — and the answer for the row an Operator
 * is actually acting on is to read that task by NAME. That is one row and always
 * inside the budget, but only because the reader FILTERS BEFORE IT BUILDS
 * (`gatherTaskStatusList`'s own selector): a named read that filtered afterwards
 * would have spent every slot in listing order first and then reported the named
 * row's own columns as unread, which is the promise this paragraph made before
 * that filter existed. The remedy itself is the same one the doctrine already
 * gives for a task missing from a listing.
 */
export const PR_FACTS_READS_PER_STATUS_READ = DEFAULT_PAGE_LIMIT

/**
 * The pull-request facts reader every row of ONE status read shares — one forge
 * read per pull request, made only for a row that actually has one, bounded at
 * {@link PR_FACTS_READS_PER_STATUS_READ} per read, and never remembered between
 * reads (see `readTaskPrFacts` on why a CI word must not be cached). Threaded as
 * a parameter so a test drives every column off fixtures with no `gh` on `PATH`.
 *
 * `null` covers both a read that failed and a read the budget stopped this
 * status read from making. The row renders both the same way — `not read`, an
 * unknown rather than an absence — and the confidence column falls back to its
 * own bounded, remembered reader in either case, so no fact is lost that the
 * older shape would have had.
 */
export type PrFactsReader = (pr: number) => TaskPrRead | null

export function prFactsReaderFor(
  allowlist: readonly string[],
  budget: number = PR_FACTS_READS_PER_STATUS_READ,
  /** The one forge read behind this reader — injectable so a test drives the budget and the memoization with no `gh` on `PATH`. */
  read: (pr: number, allowlist: readonly string[]) => TaskPrRead | null = readTaskPrFacts
): PrFactsReader {
  // Within ONE read only — the closure dies with the read, so nothing is
  // remembered across reads. It exists because two rows could name the same
  // pull request, and because `gatherSingleTaskStatus` and `gatherTaskStatusList`
  // must never pay twice for one row.
  const answered = new Map<number, TaskPrRead | null>()
  let reads = 0
  return (pr: number) => {
    const remembered = answered.get(pr)
    if (remembered !== undefined) return remembered
    if (reads >= budget) return null
    reads += 1
    const answer = read(pr, allowlist)
    answered.set(pr, answer)
    return answer
  }
}

/**
 * Whether a read fills the pull-request COLUMNS at all.
 *
 * `'skip'` is for a caller that wants a row's identity and its pull-request
 * NUMBER and nothing else — the two ref resolutions behind
 * `task_escalation_read`, `task_resume`, `task_cancel` and `task_pr_read`, which
 * read `issue` and `pr` off the row and discard the rest. Before this existed
 * every one of those paid a `gh pr view` per invocation whose whole payload was
 * thrown away, and `task_pr_read` then re-fetched the same comments and the same
 * rollup itself — a spare synchronous subprocess in front of every queued call on
 * the shared task-tool server, for four tools that never paid it before.
 *
 * A row from a `'skip'` read carries `prFacts: null`, which renders as `not
 * read`: true of it, and the reason such a read never renders a table.
 */
export type PrFactsReadMode = 'read' | 'skip'

/** The facts reader for a `'skip'` read — it makes no forge call and answers nothing, for every row. */
const noPrFactsRead: PrFactsReader = () => null

/** A reader over comments THIS read already has in hand — the second column served by the first column's own forge read, with no call of its own. */
function commentsAlreadyRead(comments: readonly { body: string; author: string | null }[]): SummaryCommentReader {
  return () => ({ kind: 'read', comments })
}

/** The three identity fields a row carries, derived from a ref the same way for every caller — `buildRow`'s own row and the selector that decides which refs are worth building at all. */
function rowIdentityFor(ref: TaskRef): TaskStatusIdentity {
  return {
    tranche: ref.kind === 'tranche' ? ref.tranche : 'backlog',
    id: ref.kind === 'tranche' ? ref.id : String(ref.issue),
    issue: ref.issue
  }
}

async function buildRow(
  ref: TaskRef,
  allowlist: readonly string[],
  history: PhaseHistoryLookup,
  readComments: PrCommentReader,
  claimDeps: StartClaimDeps,
  readPrFacts: PrFactsReader,
  source: TrackerSource,
  reads: ForgeReads = readsPerTask(source)
): Promise<{ row: TaskStatusRow; briefFrozen: boolean }> {
  const started = await hasFrozenBrief(ref.issue, allowlist, reads)
  const root = runtimeDir()
  const base = rowIdentityFor(ref)
  // A claim written against a tranche ordinal is matched by that ordinal — the
  // address this row already carries — so a start is never missed for want of a
  // forge read inside the outbox reader.
  const startClaim = () =>
    readStartClaim(root, ref.issue, ref.kind === 'tranche' ? { tranche: ref.tranche, id: ref.id } : null, claimDeps)
  if (!started) {
    // A start this machine has already accepted makes this task started,
    // whatever the forge says about its brief: `task run` renders and posts the
    // frozen brief inside its own preparation, so a launch that has not reached
    // that step yet would otherwise read as a task nobody had started. The
    // BRIEF is still not frozen, though, which is what the view reports
    // separately — see `TaskStatusListView.briefFrozenIssues`.
    return {
      briefFrozen: false,
      row: {
        ...base,
        pr: null,
        state: startClaim() ?? { kind: 'not_started' },
        round: null,
        phase: null,
        recordedPhase: null,
        minutesInPhase: null,
        phaseIsCurrent: null,
        lastConfidence: null,
        lastConfidenceUnread: false,
        phaseHistory: null,
        // A task whose brief is not frozen yet has no branch on the remote, so
        // no pull request to read and no pause to be waiting on either.
        prFacts: null,
        // A task whose brief is not frozen yet has no branch on the remote, so
        // no pull request to read and no pause to be waiting on either.
        pauseDisposition: null,
        ...(liveRoomWait(root, ref.issue) ? runnerReadingFor(ref.issue, root) : {})
      }
    }
  }
  const pr = reads.openPr(ref)
  const derived = deriveLoopState(root, ref.issue, undefined, startClaim)
  // O3: a pause holds the run whatever its driver did. `task run`'s watching
  // driver keeps its lock through a pause, so a pause whose driver was then
  // killed derives `exited` while its record still holds the run —
  // `deriveLoopState` reads the dead lock's exit trace before it looks at the
  // pause. So the row reads the SAME disposition `task_start` reads
  // (`resolvePauseDisposition`, ruling-aware), and when it names a live hold it
  // reports `paused` off the pause record rather than the `exited`/`no_driver`
  // the derivation alone would show — never `exited` for a run a pause still
  // holds. A live driver (`running`) and a start coming up (`starting`) are
  // already the truth and never a pause; a published round means the pause was
  // superseded, which the disposition reads as `none`.
  const disposition: PauseDisposition | null =
    derived.kind === 'running' || derived.kind === 'starting'
      ? null
      : await resolvePauseDisposition(ref.issue, root, statusRulingDeps(source))
  const held = disposition !== null && disposition !== 'none' ? readPauseState(root, ref.issue) : null
  const state: TaskLoopState =
    held !== null && derived.kind !== 'paused'
      ? { kind: 'paused', reason: held.reason, detail: held.detail, round: held.round }
      : derived
  const runnerReading = runnerReadingFor(ref.issue, root)
  // An Engine run records no `loop_state`: its round and stage are its driver log's newest stage-change line.
  const recordedPhase = readLoopPhase(root, ref.issue)
  const engineStage =
    runnerReading.runner === 'vinaya-engine' && recordedPhase === null ? readEngineStage(root, ref.issue) : null
  const phase = engineStage ?? recordedPhase
  // One read per pull request, and none at all for a row without one.
  const prRead = pr ? readPrFacts(pr.number) : null
  const confidence = readLastConfidence(
    root,
    ref.issue,
    state.kind === 'published' && pr
      ? {
          prNumber: pr.number,
          allowlist,
          // The facts read already fetched this pull request's comments, and the
          // summary this column wants is in them — so a published row costs ONE
          // forge read for both columns rather than two for the same payload.
          // Its own bounded, remembered reader is the fallback for a facts read
          // that failed or that the budget stopped.
          readComments: prRead ? commentsAlreadyRead(prRead.comments) : readComments
        }
      : null
  )
  // A stage line is current while a driver runs it and its run has not ended, or while a pause holds a paused stage.
  const phaseIsCurrent =
    engineStage !== null
      ? !engineStage.ended && (state.kind === 'running' || (state.kind === 'paused' && engineStage.paused))
      : phase === null
        ? null
        : phaseIsCurrentFor(state, phase.recordedPhase)
  return {
    briefFrozen: true,
    row: {
      ...base,
      pr,
      state,
      round: phase?.round ?? null,
      phase: phase?.phase ?? null,
      recordedPhase: phase?.recordedPhase ?? null,
      minutesInPhase: phase?.minutesInPhase ?? null,
      phaseIsCurrent,
      lastConfidence: confidence.kind === 'confidence' ? confidence.confidence : null,
      lastConfidenceUnread: confidence.kind === 'unread',
      // A typical time answers "how long does THIS phase usually take" — a
      // question only a run actually in that phase is asking. A stopped run's
      // last recorded phase gets none, which is also what keeps the forge read
      // out of a listing where nothing is in flight.
      // An Engine stage has no standalone phase class to compare against; the follow view gives its typical length.
      phaseHistory:
        engineStage === null && phase !== null && phaseIsCurrent === true ? history(phase.recordedPhase) : null,
      prFacts: prRead === null ? null : prRead.facts,
      // The disposition is what a PAUSE is waiting for — carried only for a row
      // that reads `paused` (whether derived so or recovered from a killed
      // pause above), and already computed, never read twice.
      pauseDisposition: state.kind === 'paused' ? disposition : null,
      ...(state.kind === 'paused' &&
      disposition === 'ruled' &&
      (await pauseRuledCancel(ref.issue, root, statusRulingDeps(source)))
        ? { ruledCancel: true as const }
        : {}),
      ...runnerReading
    }
  }
}

// --- command-facing entry points --------------------------------------

/** A row's own identity, the three fields every selector matches against. */
export type TaskStatusIdentity = { tranche: string; id: string; issue: number }

/**
 * Which task a status read is about: one named task, or (`null`) every open one.
 *
 * Structurally the same two shapes the task tools address a task by, so a caller
 * hands its own ref straight in rather than translating it.
 */
export type TaskStatusSelector = { tranche: string; id: string } | { issue: number } | null

/**
 * Does this identity answer that selector? The ONE rule every caller matches by
 * — the gather, which uses it to decide which refs are worth building, and the
 * task tools, which use it to pick the rows a call matched. An `{ issue }` ref
 * matches by Issue number alone, so a tranche task addressed by its own Issue
 * number still resolves; a `{ tranche, id }` ref matches a tranche row only,
 * since a backlog row's `tranche` is the literal `backlog`.
 */
export function taskStatusIdentityMatches(selector: NonNullable<TaskStatusSelector>, row: TaskStatusIdentity): boolean {
  return 'issue' in selector ? row.issue === selector.issue : row.tranche === selector.tranche && row.id === selector.id
}

/** The rows and the table rendered from them — returned together so the command prints what this reader rendered rather than calling a second boundary function of its own (`apps/cli/specs/surface.md`'s one-command-one-function discipline). */
export type TaskStatusListView = {
  rows: TaskStatusRow[]
  table: string[]
  /**
   * The table's lines about the whole computer on their own — a pause, or work cut off — for a listing with no row to
   * print a table for; empty without either.
   */
  pauseLines: string[]
  /**
   * The Issues whose brief `task run`'s own preparation has already frozen.
   *
   * The fact behind "this task has been prepared or has a run", which
   * `resolveIssueForRef` gates `task_escalation_read`/`task_resume`/
   * `task_cancel` on. It rides on the VIEW rather than on `TaskStatusRow`
   * because `commands/task-status.ts` serializes a row verbatim into the
   * public `--json` envelope — a new row field would be a change to that
   * schema — while it destructures this view. And it cannot be inferred from
   * `state` any more: a planned task with an accepted start reads `starting`,
   * and so does a PREPARED one whose driver has not written its lock yet —
   * the same kind, opposite answers.
   */
  briefFrozenIssues: ReadonlySet<number>
}

/**
 * O1/O3, the entire read for the list form — the ONE function
 * `commands/task-status.ts` calls for it (`apps/cli/specs/surface.md`'s
 * one-command-one-function discipline; every smaller piece above stays
 * unexported and reachable only from here or `gatherSingleTaskStatus`,
 * same file, so it costs no extra boundary call there).
 *
 * The history read is made once for the whole list, lazily and at most once:
 * `phaseHistoryLookup` (`task-status-history.ts`) reads the forge only when a
 * row's phase actually has a history class, and caches a successful read for a
 * bounded lifetime — so a listing of ten tasks pays for it once, and a listing
 * in which nothing is in a comparable phase pays nothing at all.
 */
export async function gatherTaskStatusList(
  selector: TaskStatusSelector = null,
  prFacts: PrFactsReadMode = 'read',
  source: TrackerSource = statusTrackerSource
): Promise<TaskStatusListView> {
  const allowlist = principalAllowlist()
  const root = runtimeDir()
  const history = phaseHistoryLookup(allowlist)
  const readComments = prCommentReaderForOneStatusRead()
  const claimDeps = claimDepsForOneRead()
  const readPrFacts = prFacts === 'read' ? prFactsReaderFor(allowlist) : noPrFactsRead
  const rows: TaskStatusRow[] = []
  const held: HeldTaskLine[] = []
  const briefFrozenIssues = new Set<number>()
  let briefCandidates: Set<number> | null = null
  const candidates: { ref: TaskRef; unstartedBacklog: boolean }[] = []
  for (const ref of await listOpenTaskIssues(selector, source)) {
    // A named read builds ONLY the row it named — before any per-row read is
    // made, so the pull-request budget is spent on that row rather than on
    // whatever happened to list ahead of it. Filtering the rows AFTER building
    // them made the read-it-by-name remedy this file's own budget note promises
    // untrue: a named task listing sixth or later still read `not read` in every
    // pull-request column, with no way for an Operator to get them at all. It
    // also drops the forge cost of a named read from one Issue read per open task
    // to one.
    if (selector !== null && !taskStatusIdentityMatches(selector, rowIdentityFor(ref))) continue
    // A backlog ref is a candidate when the loop has already written it an
    // outbox directory (`hasOutboxDir`), when it was NAMED (the one read the
    // row costs anyway), or — in a full listing — when the one brief query
    // found it. A tranche-labeled ref carries no such gate: O4 lists every open
    // tranche task Issue, a not-yet-frozen (planned) one as `not started`.
    const unstartedBacklog = ref.kind === 'backlog' && !hasOutboxDir(root, ref.issue)
    if (unstartedBacklog && selector === null) {
      briefCandidates ??= await listBriefCandidateIssues(source)
      if (!briefCandidates.has(ref.issue)) continue
    }
    candidates.push({ ref, unstartedBacklog })
  }
  // A named read keeps to the reads of its one row.
  const reads =
    selector === null
      ? await batchedReadsFor(
          candidates.map((c) => c.ref),
          // Only a search hit's own failure leaves the listing standing.
          new Set(candidates.filter((c) => !c.unstartedBacklog).map((c) => c.ref.issue)),
          source
        )
      : readsPerTask(source)
  for (const { ref, unstartedBacklog } of candidates) {
    let built: Awaited<ReturnType<typeof buildRow>>
    try {
      built = await buildRow(ref, allowlist, history, readComments, claimDeps, readPrFacts, source, reads)
    } catch (error) {
      // A search hit is only a candidate: one whose own read fails is not a
      // task this listing can show, and must not take the other rows with it.
      // A task the caller named is never dropped that way.
      if (unstartedBacklog && selector === null) continue
      throw error
    }
    // A backlog Issue with no frozen brief and no run is not a task: left out.
    if (unstartedBacklog && !built.briefFrozen) continue
    // Frozen but with no outbox directory and no start claim: nothing has run,
    // which is `not started`, not the `no driver` a vanished run reads as.
    if (unstartedBacklog && built.row.state.kind === 'no_driver') built.row.state = { kind: 'not_started' }
    rows.push(built.row)
    if (built.briefFrozen) briefFrozenIssues.add(built.row.issue)
    // A read that only resolves an Issue number prints no table, so it asks no timeline.
    const line = prFacts === 'read' ? await heldTaskLine(ref, built.row, source) : null
    if (line !== null) held.push(line)
  }
  // Read once for both places it is printed; a read that only resolves an Issue number prints neither.
  const cutOff = prFacts === 'read' ? countCutOffWork() : null
  const table = renderTaskStatusTable(rows, { ...defaultTaskStatusTableDeps, cutOffWork: () => cutOff }, held)
  return { rows, table, pauseLines: [...hostPauseTableLines(), ...cutOffWorkTableLines(cutOff)], briefFrozenIssues }
}

export type SingleTaskStatus =
  | { kind: 'not_found' }
  // Retained for `commands/task-status.ts` (out of this task's Surface) — no
  // longer produced: O4 gives a planned task with no frozen brief the same
  // not-started `ok` row the list form does, rather than this refusal.
  | { kind: 'no_brief' }
  | {
      kind: 'ok'
      row: TaskStatusRow
      /** The same table the list form prints, one row wide — rendered here, for the same reason `TaskStatusListView` carries it. */
      table: string[]
      verdictLines: RoundVerdictLines | null
      resumeCommand: string | null
    }

async function heldTaskLine(ref: TaskRef, row: TaskStatusRow, source: TrackerSource): Promise<HeldTaskLine | null> {
  const hold = await taskHoldFromLabels(ref.issue, ref.labels ?? [], (issue) =>
    readWithinStatusLimit(source, (tracker) => tracker.listLabelEvents(String(issue)))
  )
  return hold === null ? null : { tranche: row.tranche, id: row.id, issue: row.issue, hold }
}

/** O2's entire read for the single-task form — the ONE function `commands/task-status.ts` calls for it, same discipline as `gatherTaskStatusList`. O4: a planned task with no frozen brief reads as a `not_started` `ok` row here too, never the retired `no_brief` refusal. */
export async function gatherSingleTaskStatus(
  tranche: string,
  id: string,
  source: TrackerSource = statusTrackerSource
): Promise<SingleTaskStatus> {
  const ref = (await listOpenTaskIssues({ tranche, id }, source)).find(
    (r) => r.kind === 'tranche' && r.tranche === tranche && r.id === id
  )
  if (!ref) return { kind: 'not_found' }

  const allowlist = principalAllowlist()
  const { row } = await buildRow(
    ref,
    allowlist,
    phaseHistoryLookup(allowlist),
    prCommentReaderForOneStatusRead(),
    claimDepsForOneRead(),
    prFactsReaderFor(allowlist),
    source
  )

  const root = runtimeDir()
  const verdictLines = lastRoundVerdictLines(root, ref.issue)
  const pause = readPauseState(root, ref.issue)
  // A paused task continues through `vinaya task run`; a task its record says ran on the removed runner has no
  // continue command, and its row says why.
  const resumeCommand =
    row.state.kind === 'paused' && row.pr && row.runner !== REMOVED_RUNNER
      ? continueCommandFor(
          {
            issue: ref.issue,
            branch:
              pause?.branch ?? (ref.kind === 'tranche' ? `task/${ref.tranche}/${ref.id}` : `task/issue-${ref.issue}`)
          },
          pause
        )
      : null
  const line = await heldTaskLine(ref, row, source)
  const table = renderTaskStatusTable([row], defaultTaskStatusTableDeps, line === null ? [] : [line])
  return { kind: 'ok', row, table, verdictLines, resumeCommand }
}
