/**
 * `vinaya vibe ship` — carries a branch a person finished with one interactive
 * agent through the same planned-Issue, frozen-brief and pull-request path a
 * loop task takes, across two invocations:
 *
 * 1. `--agent <claude|codex>` refuses an unfit branch and a branch whose
 *    stored draft already records a published Issue, runs the steps of
 *    `vinaya vibe check --committed` on the commit to ship and refuses with
 *    every finding when one fails, then dispatches a Planner on that vendor with the Planner's tool server minus its approval
 *    and publish tools. The Planner writes only the short record of the
 *    finished change: a title, a few lines on what changed and why, and one to
 *    three outcome sentences. The command composes the light vibe Issue from
 *    that record and the branch's diff against the default branch — the
 *    Project line from eligible projects in the branch and default registries
 *    (the repository itself when both are empty), the
 *    Surface from their directories, the pinned files from the changed files,
 *    the vibe label and the head — and stores it through the Planner's tool
 *    server. No plan review judges it: a vibe Issue records a finished change,
 *    and the whole-draft check, then the pull request's own checks and code
 *    review, gate it. When the draft passes the whole-draft check with no
 *    blocking finding, the command stops and prints the draft's fingerprint,
 *    the Issue's title and body, and the command that continues.
 * 2. `--approve <fingerprint>`, run by a forge identity on the Principal
 *    allowlist, records the approval and publishes the Issue through the real
 *    planner operations, freezes its brief from a throwaway detached checkout
 *    at the remote default branch's tip, pushes the branch as
 *    `task/issue-<n>`, fills the pull request's evidence and opens it, marks
 *    the current session's Log run with the Issue and workflow `vibe`, then
 *    waits for the pull request's secret scan and runs the code and security
 *    review with the agent the draft was made with. Its one push carries a
 *    ship marker (`pre-push-ready-policy.ts`): when the default branch lets a
 *    ready push leave its tests to required CI, the push runs every check and
 *    the type check and leaves the selected tests to that check, and the Test
 *    plan and Evidence name it as pending on the pushed commit. Its last line
 *    says whether the required checks on that commit are green, red or still
 *    running; where the code host requires none, it says so of every reported
 *    check. Until the pull request is open, running it again ships the
 *    branch's last commit, as long as it descends from the commit of this
 *    ship already on the task branch; otherwise it finishes with that commit
 *    and says why. A commit the Issue does not describe yet first passes the
 *    fast checks, the protected-path stop and the Issue update program. A
 *    commit whose push returned success is not pushed again.
 * 3. `--agent <claude|codex>` again, once the branch's Issue is published and
 *    its pull request is open, updates that pull request instead of drafting:
 *    the fast checks, a stop with a fingerprint when the branch newly changes a
 *    protected administrative path (`--approve` continues it), the Issue
 *    brought level with the branch through the Issue update program with any
 *    `--adds` sentences as new outcomes, the push, the marked parts of the
 *    pull request text and its Evidence, then the review. Each step is decided
 *    from what the code host shows, so running the same command again
 *    finishes an update that stopped halfway.
 *
 * With `vibeAutoMerge` on in the default branch's configuration, a ship whose reviews are posted then waits for the
 * pushed commit's checks and merges the pull request through the batch's merge step (`vibe-merge.ts`); without the
 * key a person merges.
 *
 * No checkout of the person's is switched, fast-forwarded, stashed or required
 * to be clean for the brief: every step that needs another revision runs in a
 * throwaway worktree this module adds and removes.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ghApiGet } from '@harness/kernel/adapters/code-host/github/gh.js'
import {
  listPullRequestRestComments,
  type RestPullRequestComment
} from '@harness/kernel/adapters/code-host/github/pull-request-rest.js'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths.js'
import {
  loadTrustAnchorConfigStrict,
  readVibeAutoMergeSetting,
  resolveTrustedPrincipals
} from '@harness/workflow/integration/config/compose.js'
import { readDefaultBranch } from '@harness/workflow/integration/config/read-settings.js'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import {
  COMMIT_TYPE_STYLE,
  COMMIT_TYPES,
  correctedCommitMessage
} from '@harness/workflow/tools/task-contract/brief-validation.js'
import { label } from '@harness/workflow/tools/task-contract/forge/labels.js'
import { quietRepositoryTracker, type TrackerSource } from '@harness/workflow/tools/task-contract/forge/task-tracker.js'
import { projectFieldFromBody, unwrapValue } from '@harness/workflow/tools/task-contract/forge/list-tasks.js'
import { parseRegistry } from '@harness/workflow/tools/task-contract/parse-registry.js'
import { BACKTICKED_SPAN_RE, filePathOf } from '@harness/workflow/tools/task-contract/prose-facts.js'
import { summaryOf, SUMMARY_WORD_LIMIT } from '@harness/workflow/tools/task-contract/issue-sections.js'
import { splitPrBody } from '@harness/workflow/tools/task-contract/brief-validation.js'
import {
  completeBody,
  completeTaskBody,
  composePrBody,
  type LinkedTask,
  readLinkedTask,
  taskPreamble,
  unreadableTaskReason
} from '../v2/pull-request-summary.js'
import {
  boundaryAccount,
  checkSurfaceScope,
  MAX_LIGHT_OBJECTIVES,
  parseIssueSurface,
  parseIssueTestPlan
} from '@harness/workflow/tools/task-contract/issue-validation.js'
import { objectivesOf } from '@harness/workflow/tools/task-contract/objectives.js'
import { isProtectedAdminPath } from '@harness/workflow/tools/task-contract/protected-paths.js'
import { newestVerdictBodies } from '@harness/workflow/tools/review-gate.js'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label.js'
import { programFile } from '@harness/workflow/tools/programs.js'
import { formatVibeCheck, runVibeCheck, type VibeCheckReport } from '@harness/workflow/integration/vibe-check.js'
import { gitPath, writeJsonUnderGit } from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests.js'
import { identityOf, type ProcessIdentity } from '@harness/kernel/conformance/unit/process-registry.js'
import {
  type RequiredCiPolicy,
  readTrustedRequiredCiPolicy,
  DEFERRAL_MARKER_TTL_MS,
  type DeferredTestsRecord,
  deferralMarkerText,
  READY_DEFERRAL_MARKER,
  READY_TESTS_DEFERRED_RECORD,
  readDeferredTestsRecord,
  readyCiPlanCommand
} from '@harness/workflow/tools/pre-push-ready-policy.js'
import { readSecretScan, SECRET_SCAN_WAIT_BOUND_MS, SECRET_SCAN_WAIT_INTERVAL_MS } from '../bin/review-post.js'
import { dispatchRole, type PlannerSeatRegistration } from '../dispatch/dispatch.js'
import {
  defaultMergeStepDeps,
  fetchMergeChecks,
  fetchWorkflowRuns,
  type MergeChecks,
  namedCheckState,
  noCheckRequired,
  type BranchRequiredChecks,
  readBranchRequiredChecks,
  unreportedRequiredChecks,
  waitedFor
} from './batch-merge.js'
import { readAdvisoryWorkflows, type RestWorkflowRun } from '../driver/gate-reading.js'
import {
  approveAndPublish,
  callPlanner,
  DISPATCHED_SESSION_MARKERS,
  dispatchedPlannerSeat,
  dispatchPlanner,
  git,
  plannerDoctrineCommand,
  type PlannerSeatClient,
  readForgeLogin,
  refuse,
  refuseDispatchedSession,
  refuseUnlessPrincipal,
  replaceVibeIssueProject,
  startPlannerSeat,
  tryGit
} from './planner-seat.js'
import {
  conflictAnswer,
  conflictedBranch,
  conflictStatement,
  type MergeReading,
  readMergeReading,
  type VibeReviewResult,
  vinayaCommand
} from './vibe-review.js'
import { autoMergeShipped, type VibeMergeDeps, type VibeMergeResult, vibeAutoMergeDeclared } from './vibe-merge.js'
import { branchSinceMs, recordVibeWork, repositoryFolders } from './vibe-record.js'
import { type DispatchSpan, readSessionWork } from './vibe-session.js'

/** The workflow name a shipped session's Log run is marked with. */
export const VIBE_WORKFLOW = 'vibe'

/**
 * `--agent` drafts a branch's first Issue, or updates its open pull request once one is published; `adds` are the
 * outcome sentences an update adds, and `approve` on `--agent` continues an update that stopped on a protected path.
 * `--approve` alone continues whichever stop the branch recorded: the first ship's draft, or an update's.
 */
export type VibeShipInput =
  | { agent: 'claude' | 'codex'; adds?: readonly string[]; approve?: string; sources?: readonly string[] }
  | { approve: string }
export type VibeShipResult = { kind: 'stopped' | 'opened' | 'updated' | 'refused'; message: string }

/** A pull request as the code host shows it: its number, link, state, pushed commit and text. */
export type HostPullRequest = {
  number: number
  url: string
  state: 'open' | 'closed' | 'merged'
  head: string
  body: string
}

type ProgramRun = { status: number; stdout: string; stderr: string }

/**
 * What one shipped branch's first invocation recorded, read back by the
 * second. The second invocation adds each step it finished — the published
 * Issue, the frozen brief, the opened pull request — so running it again
 * after a failure resumes at the step that failed instead of repeating one.
 */
type ShipRecord = {
  draft: string
  branch: string
  head: string
  base: string
  defaultBranch: string
  /** The agent the draft was made with; the approving run reviews with it. */
  agent?: 'claude' | 'codex'
  issue?: number
  /** The commit last sent to the push: it is what the pull request ships only once it arrived. */
  shippedHead?: string
  /** The newest commit of this ship a push or the code host showed on the task branch. */
  arrivedHead?: string
  /** What a push that returned success recorded about its tests; `deferred` is null when it left none to CI. */
  finishedPush?: { head: string; deferred: DeferredTestsRecord | null }
  /** Only read, from a record written without `arrivedHead`: `shippedHead` arrived. */
  pushed?: boolean
  /** The commit the published Issue was last brought level with, when not `head`; empty while an update is unfinished. */
  levelHead?: string
  /** Each fingerprint a protected-path stop of this first ship printed. */
  stopFingerprints?: string[]
  brief?: string
  pullRequest?: string
  marked?: boolean
  /** When the checks of the commit to send ran and passed. */
  checks?: CheckTimes
  /** The document paths the person's agent named with `--source`. */
  sources?: string[]
}

/** When a run of the fast checks started and ended. */
type CheckTimes = { startMs: number; endMs: number }

export type VibeShipDeps = {
  /** The person's checkout the command runs in. */
  cwd: string
  /** The process environment the command runs under. */
  env: NodeJS.ProcessEnv
  /** The runtime folder the draft name's ship record is kept in. */
  runtimeDir: () => string
  remoteDefault: (cwd: string) => { branch: string; sha: string } | null
  /** The registered projects (name and path) at a commit of the repository at `cwd`. */
  projects: (cwd: string, commit: string) => Registry
  /** Starts the Planner's tool server, whose seat calls the real planner operations. */
  planner: (cwd: string) => PlannerSeatClient
  dispatch: typeof dispatchRole
  plannerSeat: () => PlannerSeatRegistration
  /** The command line that prints the Planner's doctrine, for the Planner's prompt. */
  doctrineCommand: () => string
  readActor: () => Promise<string | null>
  principals: () => string[]
  /** Installs the dependencies, from the lockfile as it stands, in a throwaway worktree the push and evidence run in. */
  install: (checkout: string) => ProgramRun
  /** Runs one of the process's programs (`task-brief`, `pr-report`, `pr`) from `cwd`. */
  runProgram: (name: string, args: readonly string[], cwd: string) => ProgramRun
  /** The repository the command runs in, as `owner/repo`; `undefined` when it cannot be read. */
  readRepository: () => string | undefined
  /** Writes the work of one ship to the Log as the Developer's round and returns the line that says what it wrote. */
  recordWork: typeof recordVibeWork
  /** Runs the Log's command that marks the current session's run. */
  markSession: (workRef: string, workflow: string, cwd: string) => ProgramRun
  /** Whether the secret scan has a workflow run for the pull request's head yet (`absent` until CI starts one). */
  scanState: (pr: number, branch: string, head: string) => Promise<'absent' | 'present'>
  /** One read of whether pull request `pr` merges with its base, as the code host answers it. */
  mergeReading: (pr: number) => MergeReading
  /** Waits `ms` milliseconds. */
  sleep: (ms: number) => Promise<void>
  /** Runs the code and security review `vinaya vibe review <pr> --agent <agent>` runs. */
  review: (pr: number, agent: 'claude' | 'codex') => Promise<VibeReviewResult>
  /** Runs the lint, the registered checks and the type check `vinaya vibe check --committed` runs, on the last commit at `cwd`. */
  vibeCheck: (cwd: string) => Promise<VibeCheckReport>
  /** How the code host's required checks of pull request `pr` stand on the pushed commit `head`, read once. */
  requiredChecks: (pr: number, head: string) => Promise<RequiredChecksState>
  /** This process's identity (pid and start time) for the ship marker, or `null` when it cannot be read. */
  processIdentity: () => ProcessIdentity | null
  /** The Issue's title and body as the tracker holds them, or `null` when it cannot be read. */
  readIssue: (issue: number) => Promise<{ title: string; body: string } | null>
  /** The newest pull request whose head is `branch`, read from the code host, or `null` when it has none. */
  pullRequestOf: (branch: string) => Promise<HostPullRequest | null>
  /** Whether both review verdicts posted on pull request `pr` after Issue `issue`'s newest frozen brief judged `head`. */
  reviewCovers: (pr: number, issue: number, head: string) => Promise<boolean>
  out: (line: string) => void
} & Pick<VibeMergeDeps, 'autoMergeSetting' | 'mergeStepDeps'>

/**
 * Where the checks of the pushed commit stand: never an error while they still run. `noneRequired` marks a commit on
 * which neither the code host nor the default branch's configuration requires a check, so every reported one counts.
 * `waitingOn` names what the base branch requires and has not reported; `listUnreadable` says why that could not be told.
 */
export type RequiredChecksState = (
  | { state: 'green' }
  | { state: 'red'; failed: string[] }
  | { state: 'running' }
  | { state: 'unreported' }
  | { state: 'not_passed'; check: string; found: string }
  | { state: 'unreadable'; reason: string }
  | { state: 'waiting' }
  | { state: 'unlisted' }
) & { noneRequired?: true; waitingOn?: string[]; listUnreadable?: string }

const PASSING_CONCLUSIONS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])

type NamedCheck = { check: string; state: string }

/** What a commit with no required check is judged on, beside its check runs and statuses. */
type ReportedRuns = { workflowRuns: readonly RestWorkflowRun[]; advisoryWorkflows: readonly string[] }

/**
 * Pure: the state of a commit on which the code host requires no check and no commit status. Every reported one
 * counts, read as the merge step reads such a commit: the newest run of each check name and of each workflow, less
 * what is unfinished in an advisory workflow. A failed workflow run with no failed check of its own is named too.
 */
function reportedChecksStateOf(
  checks: MergeChecks,
  named: NamedCheck | null,
  reported: ReportedRuns
): RequiredChecksState {
  const flag = named === null ? { noneRequired: true as const } : {}
  const counted = waitedFor({
    reading: { checks, workflowRuns: reported.workflowRuns },
    advisoryWorkflows: reported.advisoryWorkflows
  })
  const failedChecks = counted.checks.filter(
    (run) => run.status === 'COMPLETED' && !PASSING_CONCLUSIONS.has(run.conclusion ?? '')
  )
  const failedSuites = new Set<number | null | undefined>(
    failedChecks.map((run) => run.checkSuiteId).filter((suite) => suite !== null)
  )
  const failed = new Set([
    ...failedChecks.map((run) => run.name),
    ...checks.statuses.filter((s) => s.state === 'FAILURE' || s.state === 'ERROR').map((s) => s.context),
    ...counted.workflowRuns
      .filter(
        (run) =>
          run.status === 'completed' &&
          !PASSING_CONCLUSIONS.has((run.conclusion ?? '').toUpperCase()) &&
          !failedSuites.has(run.check_suite_id)
      )
      .map((run) => run.name ?? String(run.id))
  ])
  if (named && (named.state === 'failed' || named.state === 'cancelled')) failed.add(named.check)
  if (failed.size > 0) return { state: 'red', failed: [...failed], ...flag }
  if (named && named.state !== 'success') return { state: 'not_passed', check: named.check, found: named.state }
  if (counted.checks.length + checks.statuses.length + counted.workflowRuns.length === 0)
    return { state: 'unreported', ...flag }
  const unfinished =
    counted.checks.some((run) => run.status !== 'COMPLETED') ||
    checks.statuses.some((s) => s.state === 'PENDING' || s.state === 'EXPECTED') ||
    counted.workflowRuns.some((run) => run.status !== 'completed')
  return { state: unfinished ? 'running' : 'green', ...flag }
}

/**
 * Pure: the state of the required checks in one rollup read of the pull request, for the pushed commit `head`. Of
 * several runs of one check the latest started decides. Red when a required check or status failed, running while
 * one has not finished, green only when every required one passed. The check the default branch names (`named`, its
 * state read by the merge step's own judgement) is required too and counts only on success. When the code host
 * requires nothing on the commit, every reported check, status and workflow run (`reported`) is judged instead.
 */
export function requiredChecksStateOf(
  checks: MergeChecks | null,
  head: string,
  named: NamedCheck | null = null,
  reported: ReportedRuns = { workflowRuns: [], advisoryWorkflows: [] }
): RequiredChecksState {
  if (checks === null) return { state: 'unreadable', reason: "the pull request's checks could not be read" }
  if (checks.head !== head)
    return { state: 'unreadable', reason: `the pull request's head is ${checks.head ?? 'unknown'}, not ${head}` }
  if (noCheckRequired(checks)) return reportedChecksStateOf(checks, named, reported)
  const latest = new Map<string, (typeof checks.runs)[number]>()
  for (const run of checks.runs.filter((r) => r.required)) {
    const seen = latest.get(run.name)
    if (!seen || (run.startedAt ?? '') >= (seen.startedAt ?? '')) latest.set(run.name, run)
  }
  const runs = [...latest.values()]
  const statuses = checks.statuses.filter((s) => s.required)
  const failed = [
    ...runs.filter((r) => r.status === 'COMPLETED' && !PASSING_CONCLUSIONS.has(r.conclusion ?? '')).map((r) => r.name),
    ...statuses.filter((s) => s.state === 'FAILURE' || s.state === 'ERROR').map((s) => s.context)
  ]
  if (named && (named.state === 'failed' || named.state === 'cancelled') && !failed.includes(named.check))
    failed.push(named.check)
  if (failed.length > 0) return { state: 'red', failed }
  if (named && named.state !== 'success') return { state: 'not_passed', check: named.check, found: named.state }
  if (runs.length + statuses.length === 0) return { state: 'running' }
  const unfinished =
    runs.some((r) => r.status !== 'COMPLETED') || statuses.some((s) => s.state === 'PENDING' || s.state === 'EXPECTED')
  return unfinished ? { state: 'running' } : { state: 'green' }
}

/**
 * The state with what the base branch requires laid over it. A name that has not reported, or a list that cannot be
 * read, is never green; a red state stays red. Neither can say that nothing is required.
 */
function withBranchList(
  state: RequiredChecksState,
  checks: MergeChecks,
  list: BranchRequiredChecks
): RequiredChecksState {
  const { noneRequired: _, ...rest } = state
  if ('unreadable' in list) {
    const listUnreadable = list.unreadable
    return rest.state === 'green' ? { state: 'unlisted', listUnreadable } : { ...rest, listUnreadable }
  }
  const waitingOn = unreportedRequiredChecks(list.names, checks)
  if (waitingOn.length === 0) return state
  return rest.state === 'green' ? { state: 'waiting', waitingOn } : { ...rest, waitingOn }
}

/** The closing lines of a ship: how the checks on the pushed commit stand, and whether the pull request may merge. */
export function requiredChecksMessage(head: string, checks: RequiredChecksState): string {
  const on = `${checks.noneRequired ? 'Checks' : 'Required checks'} on ${head}`
  if (checks.state === 'green')
    return `${on}: green. Every ${checks.noneRequired ? 'reported' : 'required'} check passed.`
  const notReady = `The pull request is not ready to merge while its ${checks.noneRequired ? 'checks' : 'required checks'} are not green.`
  const { waitingOn, listUnreadable } = checks
  const waiting =
    waitingOn === undefined
      ? []
      : [
          `Waiting on ${waitingOn.join(', ')}, which the base branch requires and which ${waitingOn.length === 1 ? 'has' : 'have'} not reported.`
        ]
  const unlisted =
    listUnreadable === undefined
      ? []
      : [
          `Could not tell whether every required check reported: the base branch's list of required checks could not be read (${listUnreadable}).`
        ]
  const found =
    checks.state === 'red'
      ? [`red (${checks.failed.join(', ')} failed).`]
      : checks.state === 'not_passed'
        ? [`not passed (${checks.check} is ${checks.found}).`]
        : checks.state === 'running'
          ? ['still running.']
          : checks.state === 'unreported'
            ? ['no check has reported yet.']
            : checks.state === 'unreadable'
              ? [`could not be read (${checks.reason}).`]
              : []
  return `${on}: ${[...found, ...waiting, ...unlisted, notReady].join(' ')}`
}

/** The run name a ship's marker and the hook's deferred-tests record carry. */
export const shipRunId = (issue: number): string => `vibe-ship-${issue}`

/**
 * Writes the ship marker under the git directory of `checkout`: this process, its task branch, the exact commit it
 * pushes and a short expiry. The hook defers the push's selected tests to required CI only on it, and only when the
 * default branch opts in. Returns false when this process's identity cannot be read: no marker, the tests run locally.
 */
function beginShipDeferral(
  checkout: string,
  driver: ProcessIdentity | null,
  input: { branch: string; head: string; runId: string }
): boolean {
  const path = gitPath(checkout, READY_DEFERRAL_MARKER)
  if (!path || driver === null) return false
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    deferralMarkerText({
      kind: 'ship',
      ...input,
      driver,
      expiresAt: new Date(Date.now() + DEFERRAL_MARKER_TTL_MS).toISOString()
    }),
    { mode: 0o600 }
  )
  return true
}

function endShipDeferral(checkout: string): void {
  const path = gitPath(checkout, READY_DEFERRAL_MARKER)
  if (path) rmSync(path, { force: true })
}

/** One rollup read of the pull request's required checks, on the repository the command runs in. */
async function liveRequiredChecks(pr: number, head: string): Promise<RequiredChecksState> {
  const repository = LIVE.readRepository()
  const [owner, repo] = repository?.split('/') ?? []
  if (!owner || !repo) return { state: 'unreadable', reason: 'the repository could not be read' }
  return readRequiredChecks({ owner, repo }, pr, head)
}

/**
 * The checks of `head`: the required ones, the one the default branch's configuration names among them, or every
 * reported one when the code host requires none.
 */
export async function readRequiredChecks(
  repo: { owner: string; repo: string },
  pr: number,
  head: string,
  reads: {
    requiredCheck?: () => RequiredCiPolicy | null
    checks?: () => MergeChecks | null
    workflowRuns?: () => RestWorkflowRun[] | null
    advisoryWorkflows?: () => readonly string[]
    branchChecks?: (baseRef: string | undefined) => BranchRequiredChecks
  } = {}
): Promise<RequiredChecksState> {
  let required: RequiredCiPolicy | null
  try {
    required = (
      reads.requiredCheck ??
      (() => readTrustedRequiredCiPolicy(() => readDefaultBranch(loadTrustAnchorConfigStrict).settings))
    )()
  } catch (error) {
    return { state: 'unreadable', reason: error instanceof Error ? error.message : String(error) }
  }
  const checks = reads.checks ? reads.checks() : fetchMergeChecks(repo, pr)
  if (checks === null || checks.head !== head) return requiredChecksStateOf(checks, head)
  const list = reads.branchChecks ? reads.branchChecks(checks.baseRef) : readBranchRequiredChecks(repo, checks.baseRef)
  const judged = (state: RequiredChecksState): RequiredChecksState => withBranchList(state, checks, list)
  // With nothing required by the code host, a job that waits for another has no check run yet: its workflow run does.
  const nothingRequired = noCheckRequired(checks)
  if (required === null && !nothingRequired) return judged(requiredChecksStateOf(checks, head))
  const runs = reads.workflowRuns ? reads.workflowRuns() : fetchWorkflowRuns(repo, head)
  if (runs === null) {
    const flag = nothingRequired && required === null ? { noneRequired: true as const } : {}
    return judged({ state: 'unreadable', reason: 'the workflow runs on the commit could not be read', ...flag })
  }
  const named =
    required === null ? null : { check: required.check, state: namedCheckState(checks, runs, head, required) }
  const advisoryWorkflows = !nothingRequired
    ? []
    : reads.advisoryWorkflows
      ? reads.advisoryWorkflows()
      : readAdvisoryWorkflows(() => loadTrustAnchorConfigStrict())
  return judged(requiredChecksStateOf(checks, head, named, { workflowRuns: runs, advisoryWorkflows }))
}

function run(command: string, args: readonly string[], cwd: string): ProgramRun {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: process.env })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.error ? String(result.error.message) : (result.stderr ?? '')
  }
}

/**
 * The ship's install in `checkout`, the throwaway worktree it pushes from. A worktree with no `package.json` at its
 * root has nothing to install, so no program is started there.
 */
export function installShipDependencies(checkout: string, runInstall: typeof run = run): ProgramRun {
  if (!existsSync(join(checkout, 'package.json'))) return { status: 0, stdout: '', stderr: '' }
  return runInstall('bun', ['install', '--frozen-lockfile'], checkout)
}

/** Reads the registry in `commit`, following tracked links within that tree. */
export function readRegisteredProjects(cwd: string, commit: string): Registry {
  const registry = `${commit}:.vinaya/projects.md`
  const read = spawnSync('git', ['cat-file', '--batch', '--follow-symlinks'], {
    cwd,
    input: `${registry}\n`,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  if (read.status === 0) {
    const end = read.stdout.indexOf('\n')
    const header = read.stdout.slice(0, end)
    if (header === `${registry} missing`) return []
    if (/^[a-f0-9]+ blob \d+$/.test(header)) return parseRegistry(read.stdout.slice(end + 1, -1))
  }
  return refuse(`The registry \`.vinaya/projects.md\` at ${commit} could not be read as a file in that commit.`)
}

/**
 * The command that marks a session's Log run: the Log tool the repository
 * itself carries, run with `bun`, never whichever `vinaya-log` is first on `PATH`.
 */
export function liveMarkCommand(workRef: string, workflow: string): { command: string; args: string[] } {
  const root = dirname(fileURLToPath(import.meta.resolve('@attalabs/vinaya-log-sdk/package.json')))
  const source = join(root, 'src', 'bin', 'vinaya-log.ts')
  const entry = existsSync(source) ? source : join(root, 'dist', 'bin', 'vinaya-log.js')
  return { command: 'bun', args: [entry, 'mark', '--work', workRef, '--workflow', workflow] }
}

const LIVE: VibeShipDeps = {
  cwd: process.cwd(),
  env: process.env,
  runtimeDir: runtimeDirForThisRepo,
  remoteDefault: (cwd) => resolveRemoteDefaultBranch(cwd),
  projects: readRegisteredProjects,
  planner: (cwd) => startPlannerSeat(cwd, 'vinaya-vibe-ship'),
  dispatch: dispatchRole,
  plannerSeat: dispatchedPlannerSeat,
  doctrineCommand: plannerDoctrineCommand,
  readActor: () => readForgeLogin(),
  principals: () => resolveTrustedPrincipals(),
  // With `bun`, like the tool server: the brief preparation reaches the same SQLite-backed modules.
  install: (checkout) => installShipDependencies(checkout),
  runProgram: (name, args, cwd) => run('bun', [programFile(name), ...args], cwd),
  readRepository: () => {
    try {
      return (
        execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], {
          encoding: 'utf8'
        }).trim() || undefined
      )
    } catch {
      return undefined
    }
  },
  recordWork: recordVibeWork,
  markSession: (workRef, workflow, cwd) => {
    const mark = liveMarkCommand(workRef, workflow)
    return run(mark.command, mark.args, cwd)
  },
  scanState: async (pr, branch, head) => (readSecretScan(pr, branch, head).status === 'absent' ? 'absent' : 'present'),
  mergeReading: readMergeReading,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  review: async (pr, agent) => (await import('./vibe-review.js')).runVibeReview({ pr, agent }),
  vibeCheck: (cwd) => runVibeCheck({ cwd, committed: true }),
  requiredChecks: (pr, head) => liveRequiredChecks(pr, head),
  processIdentity: () => identityOf(process.pid),
  readIssue: (issue) => readShippedIssue(issue),
  pullRequestOf: async (branch) => livePullRequestOf(branch),
  reviewCovers: (pr, issue, head) => readReviewCovers(pr, issue, head),
  autoMergeSetting: () => readVibeAutoMergeSetting(loadTrustAnchorConfigStrict(), LIVE.cwd),
  mergeStepDeps: () => {
    const [owner, repo] = LIVE.readRepository()?.split('/') ?? []
    if (!owner || !repo) throw new Error('the repository could not be read')
    return defaultMergeStepDeps({ owner, repo }, undefined, LIVE.cwd, readVibeAutoMergeSetting)
  },
  out: (line) => process.stdout.write(`${line}\n`)
}

type GhPull = {
  number: number
  html_url: string
  state: string
  merged_at: string | null
  body: string | null
  head: { sha: string }
}

/** The newest pull request whose head is `branch` on the repository the command runs in, open ones first. */
async function livePullRequestOf(branch: string): Promise<HostPullRequest | null> {
  const repository = LIVE.readRepository()
  const owner = repository?.split('/')[0]
  if (repository === undefined || !owner) throw new Error('the repository could not be read')
  const pulls = ghApiGet<GhPull[]>(
    `repos/${repository}/pulls?state=all&per_page=20&head=${encodeURIComponent(`${owner}:${branch}`)}`
  )
  const pull = pulls.find((p) => p.state === 'open') ?? pulls[0]
  if (pull === undefined) return null
  return {
    number: pull.number,
    url: pull.html_url,
    state: pull.state === 'open' ? 'open' : pull.merged_at ? 'merged' : 'closed',
    head: pull.head.sha,
    body: pull.body ?? ''
  }
}

/** The Issue's title and body as the tracker holds them, or `null` when it cannot be read. */
export async function readShippedIssue(
  issue: number,
  source: TrackerSource = quietRepositoryTracker
): Promise<{ title: string; body: string } | null> {
  try {
    const task = await (await source()).getTask(String(issue))
    return task === null ? null : { title: task.title, body: task.body ?? '' }
  } catch {
    return null
  }
}

/** The opening line of a frozen brief comment, under the current or an earlier marker prefix. */
const FROZEN_BRIEF_LINE = /^<!--\s*[\w-]+:brief:v\d+\s*-->/

/** What `readReviewCovers` reads: the Issue from the tracker, the pull request from the code host. */
export type ReviewCoverReaders = {
  source: TrackerSource
  pullRequestComments: (pr: number) => Promise<RestPullRequestComment[]>
  principals: () => string[]
}

const LIVE_REVIEW_COVER_READERS: ReviewCoverReaders = {
  source: quietRepositoryTracker,
  pullRequestComments: async (pr) => {
    const repository = LIVE.readRepository()
    if (repository === undefined) throw new Error('the repository could not be read')
    return listPullRequestRestComments(repository, pr)
  },
  principals: () => resolveTrustedPrincipals()
}

/**
 * Whether the newest code-review and security verdicts a configured Principal posted on pull request `pr`, after the
 * newest frozen brief on Issue `issue`, both name `head`: then the review of this commit under this brief is done.
 * Rejects when either list of comments cannot be read, which the caller takes as not done.
 */
export async function readReviewCovers(
  pr: number,
  issue: number,
  head: string,
  readers: ReviewCoverReaders = LIVE_REVIEW_COVER_READERS
): Promise<boolean> {
  const issueComments = await (await readers.source()).listComments(String(issue))
  // Times are compared as times: the tracker and the code host may write them in different forms.
  const briefAt = issueComments
    .filter((c) => FROZEN_BRIEF_LINE.test(c.body.trimStart()))
    .map((c) => Date.parse(c.createdAt))
    .sort((a, b) => a - b)
    .at(-1)
  const prComments = await readers.pullRequestComments(pr)
  const after = prComments
    .filter((c) => briefAt === undefined || Date.parse(c.created_at) > briefAt)
    .map((c) => ({ author: c.user?.login ?? '', body: c.body ?? '' }))
  const verdicts = newestVerdictBodies(after, readers.principals())
  return verdicts.reviewer?.includes(head) === true && verdicts.security?.includes(head) === true
}

/** The draft a branch's Issue is stored under: `vibe-` and the branch name as a slug. */
export function vibeDraftName(branch: string): string {
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')
  return `vibe-${slug || 'branch'}`
}

type Fit = { branch: string; head: string; base: string; defaultBranch: string; remoteSha: string }

function refuseUnlessAhead(cwd: string, fit: Fit): void {
  const ahead = Number(git(cwd, ['rev-list', '--count', `${fit.remoteSha}..${fit.head}`]))
  if (!(ahead > 0)) {
    refuse(`The branch \`${fit.branch}\` has no commit ahead of the default branch \`${fit.defaultBranch}\`.`)
  }
}

/** The paths `head` changes since its own merge base with the default branch. */
function changedBy(cwd: string, remoteSha: string, head: string): string[] {
  const base = git(cwd, ['merge-base', remoteSha, head])
  return git(cwd, ['diff', '--name-only', '--no-renames', '-z', base, head, '--']).split('\0').filter(Boolean)
}

/** The commit the branch holds on the code host, or `null` when it has no such branch; throws when unread. */
function hostBranchHead(cwd: string, branch: string): string | null {
  const ref = `refs/heads/${branch}`
  const line = git(cwd, ['ls-remote', 'origin', ref])
    .split('\n')
    .find((l) => l.endsWith(`\t${ref}`))
  return line?.split('\t')[0] ?? null
}

/**
 * The branch the command ships: refused, with nothing written, on the default
 * branch or a detached HEAD, and — when the Planner is about to draft from it —
 * with uncommitted changes to tracked files. The approving run ships a commit,
 * never the files beside it, so it requires no clean tree. Whether the branch
 * must be ahead of the remote default branch is each caller's to judge.
 */
function fitBranch(deps: VibeShipDeps, requireClean: boolean): Fit {
  const remote = deps.remoteDefault(deps.cwd)
  if (!remote) refuse('The remote default branch could not be resolved (`git ls-remote origin HEAD` failed).')
  const { branch: defaultBranch, sha: remoteSha } = remote as { branch: string; sha: string }
  const branch = tryGit(deps.cwd, ['symbolic-ref', '--short', '-q', 'HEAD']) ?? ''
  if (branch === '') refuse('The checkout is on a detached HEAD: run `vinaya vibe ship` from the branch to ship.')
  if (branch === defaultBranch) {
    refuse(
      `The checkout is on the default branch \`${defaultBranch}\`: run \`vinaya vibe ship\` from the branch to ship.`
    )
  }
  const dirty = requireClean ? git(deps.cwd, ['status', '--porcelain', '--untracked-files=no']) : ''
  if (dirty !== '') refuse('The branch carries uncommitted changes to tracked files: commit them first.')
  if (tryGit(deps.cwd, ['cat-file', '-e', `${remoteSha}^{commit}`]) === null) {
    git(deps.cwd, ['fetch', '--no-tags', 'origin', defaultBranch])
  }
  const head = git(deps.cwd, ['rev-parse', 'HEAD'])
  const base = git(deps.cwd, ['merge-base', remoteSha, head])
  return { branch, head, base, defaultBranch, remoteSha }
}

function recordPath(deps: VibeShipDeps, draft: string): string {
  return join(deps.runtimeDir(), 'vibe-ship', `${draft}.json`)
}

type DraftTask = { title: string; body: string; labels: string[] }
type StoredDraft = { singleIssue?: boolean; head?: string; tasks: DraftTask[] }

/** The checks a vibe Issue's draft must pass before it is shown for approval or published. */
async function checkDraft(seat: PlannerSeatClient, draftName: string, changed: readonly string[]) {
  const read = await callPlanner(
    seat,
    'plan_draft_read',
    { tranche: draftName },
    `The Planner stored no draft named \`${draftName}\``
  )
  const draft = read.draft as StoredDraft
  const fingerprint = String(read.fingerprint)
  const problems: string[] = []
  if (draft.singleIssue !== true) problems.push('the draft is not marked as a single Issue')
  if (draft.tasks.length !== 1) problems.push('the draft does not hold exactly one task')
  const task = draft.tasks[0] as DraftTask
  if (task && !task.labels.includes(label('vibe')))
    problems.push(`the Issue does not carry the \`${label('vibe')}\` label`)
  const surface = task ? parseIssueSurface(task.body) : null
  if (surface && !surface.ok) problems.push(`the Issue's Surface does not parse: ${surface.errors.join('; ')}`)
  else if (surface?.ok) {
    const scope = checkSurfaceScope(changed, surface.value, [])
    if (!scope.ok) problems.push(`the Issue's Surface does not cover \`${scope.violation.path}\``)
  }
  // The light record carries no Test plan: the whole-draft check below judges what it does carry.
  if (problems.length > 0) refuse(`The drafted Issue is not a vibe Issue for this branch: ${problems.join('; ')}.`)
  // The whole-draft check, run at the stored draft's fingerprint, is the draft's only gate: it also records
  // the pass the planner tools read before they approve and publish a vibe draft.
  const whole = await callPlanner(
    seat,
    'plan_draft_check',
    { tranche: draftName },
    `The drafted Issue \`${draftName}\` has a blocking finding in its whole-draft check`
  )
  if (String(whole.fingerprint) !== fingerprint) {
    refuse(`The draft was checked at ${String(whole.fingerprint)}, its stored fingerprint is ${fingerprint}.`)
  }
  return { task, fingerprint, head: draft.head }
}

export type Registry = readonly { name: string; path: string }[]

/** The short record the Planner writes: its title, what changed and why, and its outcomes. */
export type ShortRecord = { title: string; summary: string; objectives: string[] }

/**
 * One line of the Planner's body as account text, or null for a line the command writes itself: a heading, the
 * Project line, a Data sources line, a Surface `in:`/`out:` line. A Boundary line keeps only its account — its marker, its pinned files and
 * its `Out:` clause go — since the command composes the Issue's one Boundary from the diff.
 */
function accountLine(line: string): string | null {
  const text = line.trim()
  if (
    text === '' ||
    /^#{1,6}\s/.test(text) ||
    /^\*\*Project:?\*\*/i.test(text) ||
    /^\*\*Data sources\*\*/i.test(text) ||
    /^(?:in|out)\s*:/i.test(text)
  ) {
    return null
  }
  const boundary = /^\*\*Boundary\*\*\s*[—–-]?\s*(.*)$/i.exec(text)
  if (!boundary) return text
  const account = (boundary[1] as string).split(/\b(?:Pinned files|Out)\s*:/i)[0]?.trim() ?? ''
  return account === '' ? null : account
}

/** Reads a stored task's title and body as the short record, or names what the Planner left out. */
export function readShortRecord(task: DraftTask | undefined): ShortRecord {
  if (!task) return refuse('The Planner stored a draft with no task.')
  const objectives: string[] = []
  const summary: string[] = []
  for (const line of task.body.split('\n')) {
    const outcome = /^O\d+\.\s+(\S.*)$/.exec(line.trim())
    if (outcome) {
      objectives.push((outcome[1] as string).trim())
      continue
    }
    const account = accountLine(line)
    if (account !== null) summary.push(account)
  }
  const problems: string[] = []
  if (task.title.trim() === '') problems.push('no title')
  if (summary.length === 0) problems.push('no lines on what changed and why')
  if (objectives.length < 1 || objectives.length > MAX_LIGHT_OBJECTIVES) {
    problems.push(`${objectives.length} outcome sentences (one to ${MAX_LIGHT_OBJECTIVES} are needed)`)
  }
  if (problems.length > 0) refuse(`The Planner's short record is incomplete: ${problems.join('; ')}.`)
  // The Planner may follow the project's commit messages; a title keeps Vinaya's form. A title no correction
  // reaches stays as written, for the whole-draft check to refuse.
  const written = task.title.trim()
  const title = COMMIT_TYPE_STYLE.test(written) ? written : (correctedCommitMessage(written) ?? written)
  return { title, summary: summary.join(' '), objectives }
}

/**
 * A repository's name on the code host (the part after the owner) as a project name: lower case, every character other
 * than a letter or a digit turned into a hyphen, none at either end. `null` when nothing is left or it is not read.
 */
function repositoryProjectName(repository: string | undefined): string | null {
  const name = repository?.split('/').at(-1) ?? ''
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '-')
      .replace(/^-+|-+$/g, '') || null
  )
}

/** The command that registers a project: run from the CLI's source where the repository carries it. */
function registerCommand(cwd: string): string {
  return `${vinayaCommand(cwd)} init product <name> --path <folder>`
}

/**
 * The draft and the frozen brief check project names against different trees. Use rows shared by both registries,
 * or the rows of the only populated registry. The repository name stands in only when both registries are empty.
 */
function shipProjects(deps: VibeShipDeps, fit: Fit, changed: readonly string[]): Registry {
  const branch = deps.projects(deps.cwd, fit.head)
  const defaults = deps.projects(deps.cwd, fit.remoteSha)
  if (branch.length === 0 && defaults.length === 0) {
    // Read only here: it costs a call to the code host.
    const name = repositoryProjectName(deps.readRepository())
    if (name === null) {
      return refuse(
        "No project is registered, and the repository's name could not be read from the code host to take its place."
      )
    }
    return [{ name, path: '.' }]
  }
  const shared = branch.filter((row) => defaults.some((other) => row.name === other.name && row.path === other.path))
  const registry = branch.length === 0 ? defaults : defaults.length === 0 ? branch : shared
  if (ownedProjects(registry, changed).length === 0) {
    const branchOnly = defaults.length > 0 ? ownedProjects(branch, changed) : []
    const registration =
      branchOnly.length > 0
        ? ` The branch registers ${branchOnly.map((name) => `\`${name}\``).join(', ')} for these paths without a matching registration on the default branch.`
        : ''
    const destination = defaults.length > 0 ? ' on the default branch first' : ''
    return refuse(
      `No registered project owns a changed path (${changed.map((path) => `\`${path}\``).join(', ')}).${registration} Register the folder with \`${registerCommand(deps.cwd)}\` and commit it${destination}, then run the command again.`
    )
  }
  return registry
}

/** The projects owning the changed paths: each path belongs to the project with the longest path prefix of it. */
function ownedProjects(registry: Registry, changed: readonly string[]): string[] {
  const rows = registry.map((row) => ({
    name: row.name.trim(),
    path: row.path.replace(/^\.\//, '').replace(/\/+$/, '')
  }))
  const owned = new Set<string>()
  for (const file of changed) {
    let best: { name: string; length: number } | null = null
    for (const row of rows) {
      const root = row.path === '.' || row.path === ''
      const covers = root || file === row.path || file.startsWith(`${row.path}/`)
      const length = root ? 0 : row.path.length
      if (covers && (best === null || length > best.length)) best = { name: row.name, length }
    }
    if (best) owned.add(best.name)
  }
  return [...owned].sort()
}

/** The Project line's value; `shipProjects` has already refused changed paths no project owns. */
const projectLine = (registry: Registry, changed: readonly string[]): string =>
  ownedProjects(registry, changed).join(', ')

/** The Project line as a pull request writes it: a name holding a digit in backticks, or its digit check refuses it. */
const pullRequestProjects = (line: string): string =>
  line
    .split(',')
    .map((name) => name.trim())
    .map((name) => (/\p{Nd}/u.test(name) ? `\`${unwrapValue(name)}\`` : name))
    .join(', ')

/**
 * The Surface `in:` globs of the changed paths: each one's directory, and `*` for a file at the repository root. A
 * folder whose name reads as a pattern (a route folder such as `[task]`) cannot be named or pinned, so its file is
 * covered by the nearest folder above that holds a changed file with a plain path.
 */
function surfaceGlobs(changed: readonly string[]): string[] {
  const isPattern = (path: string) => /[[*?{]/.test(path)
  const plain = changed.filter((file) => !isPattern(file))
  const named = (directory: string) => {
    if (!isPattern(directory)) return directory
    let above = directory
    while (above.includes('/') && (isPattern(above) || !plain.some((file) => file.startsWith(`${above}/`))))
      above = dirname(above)
    return above
  }
  return [...new Set(changed.map((file) => (file.includes('/') ? named(dirname(file)) : '*')))].sort()
}

/**
 * The account with the backticks taken off each name the whole-draft check reads as a file, and off each name with a
 * slash it does not (a folder). Spans are paired as the check pairs them, and the pass repeats until nothing changes,
 * since a name in double backticks is left in single ones by one pass.
 */
function plainFileNames(account: string): string {
  const next = account.replace(BACKTICKED_SPAN_RE, (span, name: string) =>
    filePathOf(name) !== null || /^[^\s]*\/[^\s]*$/.test(name) ? name : span
  )
  return next === account ? account : plainFileNames(next)
}

/**
 * The light vibe Issue's body, composed from the Planner's short record and the
 * branch diff: the Project line, the objectives, the Surface, and the Boundary
 * holding the record's account and the pinned files.
 */
export function composeVibeBody(input: {
  record: ShortRecord
  registry: Registry
  changed: readonly string[]
  /** The account is the published, approved one: it is kept as it is, since an update may not change it. */
  accountApproved?: boolean
  /** The published Issue's own `## Summary`, which an update keeps as it is; absent, the record's account is it. */
  issueSummary?: string | null
}): string {
  // The pinned files come from the diff alone: a name the Planner backticks in its account (an example, a
  // neighbour) is left as plain text, so the Boundary never pins a file the branch does not change.
  const folded = input.record.summary.replace(/\s+/g, ' ').trim()
  const account = input.accountApproved ? folded : plainFileNames(folded)
  const boundary = /[.!?]$/.test(account) ? account : `${account}.`
  // The approved short record is the summary a person reads; a published Issue's own is never rewritten.
  const summary = input.accountApproved ? (input.issueSummary ?? null) : folded.replace(/`/g, '')
  return [
    `**Project:** ${projectLine(input.registry, input.changed)}`,
    '',
    ...(summary === null ? [] : ['## Summary', '', summary, '']),
    '## Objectives',
    '',
    ...input.record.objectives.map((objective, i) => `O${i + 1}. ${objective}`),
    '',
    '## Surface',
    '',
    `in: ${surfaceGlobs(input.changed).join(', ')}`,
    'out: node_modules',
    '',
    `**Boundary** — ${boundary} Pinned files: ${input.changed.map((file) => `\`${file}\``).join(', ')}.`,
    ''
  ].join('\n')
}

/** Reads the Planner's short record and stores, under the same name, the light vibe draft composed from it and the diff. */
async function composeAndStore(
  seat: PlannerSeatClient,
  draftName: string,
  registry: Registry,
  changed: readonly string[],
  fit: Fit
): Promise<void> {
  const read = await callPlanner(
    seat,
    'plan_draft_read',
    { tranche: draftName },
    `The Planner stored no draft named \`${draftName}\``
  )
  const stored = read.draft as StoredDraft & Record<string, unknown>
  const record = readShortRecord(stored.tasks[0])
  const body = composeVibeBody({ record, registry, changed })
  await callPlanner(
    seat,
    'plan_draft_submit',
    {
      ...stored,
      revision: fit.remoteSha,
      head: fit.head,
      singleIssue: true,
      tasks: [{ number: 1, issue: null, title: record.title, body, labels: [label('vibe')] }],
      scope: []
    },
    `Storing the composed draft \`${draftName}\` was refused`
  )
}

/**
 * The published Issue the branch's earlier shipping recorded — in its ship
 * record, or in the draft stored under its name — or `null`. Read before the
 * Planner starts, so no later approving run publishes a second Issue.
 */
async function recordedIssue(deps: VibeShipDeps, draft: string): Promise<number | null> {
  const path = recordPath(deps, draft)
  if (existsSync(path)) {
    try {
      const issue = (JSON.parse(readFileSync(path, 'utf8')) as ShipRecord).issue
      if (typeof issue === 'number') return issue
    } catch {
      // An unreadable record names no Issue; the stored draft below still can.
    }
  }
  const seat = deps.planner(deps.cwd)
  try {
    const answer = await seat.call('plan_draft_read', { tranche: draft })
    if (!answer.ok) return null
    const stored = answer.result.draft as StoredDraft | undefined
    const issue = (stored?.tasks?.[0] as { issue?: number | null } | undefined)?.issue
    return typeof issue === 'number' ? issue : null
  } finally {
    seat.close()
  }
}

function plannerPrompt(deps: VibeShipDeps, fit: Fit, draft: string, changed: readonly string[], diff: string): string {
  return [
    `You are the Vinaya Planner. Run \`${deps.doctrineCommand()}\` and read its output first.`,
    '',
    `Write the short record of the finished branch \`${fit.branch}\`, from its diff against the default branch \`${fit.defaultBranch}\` below.`,
    `- Submit it with \`plan_draft_submit\` as a one-task draft marked \`singleIssue: true\`, stored under the name \`${draft}\`, with revision \`${fit.remoteSha}\` and head \`${fit.head}\` (the \`head\` field of the draft, the branch's head commit), and the \`${label('vibe')}\` label on its task.`,
    `- The task's title is \`Type(scope): Description\`, which names its type: one of ${COMMIT_TYPES.join(', ')}, with its capital first letter. The title keeps this form even when the project's commit messages have another one. Its body holds only a few lines on what changed and why, then one to three outcome sentences, each on its own line as \`O1. …\`, \`O2. …\`, \`O3. …\`, one per behavior the diff changes.`,
    `- The lines on what changed and why become the Issue's summary and open the pull request: plain sentences, at most \`${SUMMARY_WORD_LIMIT}\` words together, with no list, heading, code block or HTML comment. A longer or differently shaped account is refused.`,
    '- Write no Project, Surface, Boundary, Test plan or other section: the command fills them in from the diff, stores the finished draft and runs the whole-draft check.',
    '- Stop once the draft is submitted. You hold no approval or publish tool: the Principal approves and publishes by running the command again.',
    '',
    'Changed paths:',
    ...changed.map((path) => `- ${path}`),
    '',
    'Diff:',
    '```diff',
    diff,
    '```'
  ].join('\n')
}

/** Kept beside the ship record, not in it: a refused or replaced draft's Planner worked on the branch too. */
const plannerSpansPath = (deps: VibeShipDeps, draft: string): string =>
  join(deps.runtimeDir(), 'vibe-ship', `${draft}.planners.json`)

function plannerSpans(deps: VibeShipDeps, draft: string): DispatchSpan[] {
  try {
    return JSON.parse(readFileSync(plannerSpansPath(deps, draft), 'utf8')) as DispatchSpan[]
  } catch {
    return []
  }
}

function keepPlannerSpan(deps: VibeShipDeps, draft: string, span: DispatchSpan): void {
  const path = plannerSpansPath(deps, draft)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify([...plannerSpans(deps, draft), span])}\n`)
}

async function draftAndReview(
  deps: VibeShipDeps,
  agent: 'claude' | 'codex',
  sources: readonly string[] = []
): Promise<VibeShipResult> {
  const fit = fitBranch(deps, true)
  refuseUnlessAhead(deps.cwd, fit)
  // The caller found no published Issue for the branch: a branch that has one is updated, never drafted again.
  const draft = vibeDraftName(fit.branch)
  // The commit to ship is judged alone, before the Planner starts: an uncommitted file beside it is not shipped,
  // so it changes nothing in the answer.
  const checksFrom = Date.now()
  const fastChecks = await deps.vibeCheck(deps.cwd)
  const checks = { startMs: checksFrom, endMs: Date.now() }
  if (!fastChecks.ok) {
    refuse(
      `The commit to ship ${fit.head} fails its checks, so no Planner started. Every finding:\n${formatVibeCheck(fastChecks)}`
    )
  }
  deps.out(formatVibeCheck(fastChecks))
  const changed = git(deps.cwd, ['diff', '--name-only', '--no-renames', '-z', fit.base, fit.head, '--'])
    .split('\0')
    .filter(Boolean)
  // Settled before the Planner starts, so a ship with no project for its paths costs no Planner.
  const registry = shipProjects(deps, fit, changed)
  // An earlier ship record goes before the Planner starts: while it runs, no
  // record exists that an approving run could act on.
  rmSync(recordPath(deps, draft), { force: true })
  const diff = git(deps.cwd, ['diff', '--no-ext-diff', '--no-textconv', fit.base, fit.head, '--'])
  const prompt = plannerPrompt(deps, fit, draft, changed, diff)
  const dispatchedFrom = Date.now()
  try {
    await dispatchPlanner(deps, agent, prompt)
  } finally {
    keepPlannerSpan(deps, draft, { fromMs: dispatchedFrom, toMs: Date.now() })
  }
  const seat = deps.planner(deps.cwd)
  let checked: Awaited<ReturnType<typeof checkDraft>>
  try {
    await composeAndStore(seat, draft, registry, changed, fit)
    checked = await checkDraft(seat, draft, changed)
  } finally {
    seat.close()
  }
  const { task, fingerprint } = checked
  const record: ShipRecord = {
    draft,
    branch: fit.branch,
    head: fit.head,
    base: fit.remoteSha,
    defaultBranch: fit.defaultBranch,
    agent,
    checks,
    ...(sources.length > 0 ? { sources: [...sources] } : {})
  }
  const path = recordPath(deps, draft)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  return {
    kind: 'stopped',
    message: [
      `The draft \`${draft}\` passed the whole-draft check. Fingerprint: ${fingerprint}`,
      '',
      `Title: ${task.title}`,
      `Labels: ${task.labels.join(', ')}`,
      '',
      task.body,
      '',
      'To approve this Issue, publish it and open the pull request, run:',
      `  vinaya vibe ship --approve ${fingerprint}`
    ].join('\n')
  }
}

/** Adds a throwaway worktree with git hooks off and hands its cleanup to the caller. */
function addShipWorktree(cwd: string, addArgs: readonly string[]): { path: string; remove: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'vinaya-vibe-ship-'))
  const path = join(root, 'checkout')
  try {
    git(cwd, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', ...addArgs.slice(0, -1), path, ...addArgs.slice(-1)])
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
  return {
    path,
    remove: () => {
      tryGit(cwd, ['worktree', 'remove', '--force', path])
      rmSync(root, { recursive: true, force: true })
    }
  }
}

/** Runs synchronous work in a throwaway worktree and removes it afterwards. */
function withWorktree<T>(cwd: string, addArgs: readonly string[], work: (path: string) => T): T {
  const checkout = addShipWorktree(cwd, addArgs)
  try {
    return work(checkout.path)
  } finally {
    checkout.remove()
  }
}

/** The value of a brief header field (`**For:** …`), or `null`. */
function briefField(brief: string, field: string): string | null {
  const match = new RegExp(`^\\*\\*${field}:\\*\\*\\s*(.+)$`, 'm').exec(brief)
  return match?.[1]?.trim() ?? null
}

/** The pull request title the frozen brief's Deliverable names, else the Issue's own title. */
function pullRequestTitle(brief: string, issueTitle: string): string {
  const match = /PR title \(exact\): `(.+)`\s*$/m.exec(brief)
  return match?.[1] ?? issueTitle
}

/**
 * Every model the running Claude Code session's record names on its main conversation, in the order first seen:
 * the record is `<CLAUDE_CODE_SESSION_ID>.jsonl` in a project folder of the Claude Code configuration, and no
 * other session's file is read. Empty when there is no plain session id or no such record can be read.
 */
function sessionModels(env: NodeJS.ProcessEnv): string[] {
  const session = env.CLAUDE_CODE_SESSION_ID
  if (!session || !/^[A-Za-z0-9_-]+$/.test(session)) return []
  const projects = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'projects')
  const models = new Set<string>()
  try {
    for (const project of readdirSync(projects)) {
      const record = join(projects, project, `${session}.jsonl`)
      if (!existsSync(record)) continue
      for (const line of readFileSync(record, 'utf8').split('\n')) {
        const model = mainConversationModel(line)
        if (model !== null) models.add(model)
      }
    }
  } catch {
    // An unreadable record leaves the model not known; it never fails the ship.
    return []
  }
  return [...models]
}

/** The model of one record line holding a main-conversation assistant message, or `null`. */
function mainConversationModel(line: string): string | null {
  let entry: { type?: unknown; isSidechain?: unknown; message?: { model?: unknown } } | null
  try {
    entry = JSON.parse(line)
  } catch {
    return null
  }
  if (entry?.type !== 'assistant' || entry.isSidechain === true) return null
  const model = entry.message?.model
  // `<synthetic>` marks a message no model wrote; a name that would break its backticks is no model name either.
  return typeof model === 'string' && /^[^`<>\r\n]+$/.test(model) ? model : null
}

const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex' } as const

/** The `For` line's value: the agent, its models or that they are not known, and that a person worked with it. */
function vibeForLine(agent: 'claude' | 'codex' | undefined, models: readonly string[]): string {
  const name = agent === undefined ? 'a coding agent' : AGENT_NAMES[agent]
  return agent !== undefined && models.length > 0
    ? `${name} running ${models.map((model) => `\`${model}\``).join(', ')}, together with a person`
    : `${name}, model not known, together with a person`
}

/**
 * The pull request report body for a shipped branch, in the report template's
 * anchored form, with an empty Evidence block the report program fills.
 *
 * When the hook left a deferred-tests record for the pushed commit, the Test plan carries the one required-CI line
 * that names its check, which the report program reports as pending on that commit, never as passed. The line comes
 * from the record the push left, never from the setting: no record, no line.
 */
export function vibePullRequestBody(input: {
  issue: number
  brief: string
  /** The Project line from the registries of the commit to ship and the default branch. */
  project: string
  /** Whether the first pull request opens on a commit newer than the originally approved draft. */
  shippedAfterDraft?: boolean
  issueBody: string
  deferred?: DeferredTestsRecord | null
  /** The agent the draft was made with; the `For` line names it. */
  agent?: 'claude' | 'codex'
  /** The models the running session records; none when the model is not known. */
  models?: readonly string[]
}): string {
  const plan = parseIssueTestPlan(input.issueBody)
  const lines = [
    ...(plan.ok && plan.value.kind === 'commands' ? plan.value.lines : []),
    ...(input.deferred ? [readyCiPlanCommand(input.deferred)] : [])
  ]
  const testPlan = lines.length > 0 ? ['```', ...lines, '```'].join('\n') : 'Test Plan: unit-tests-only'
  const tier = briefField(input.brief, 'Tier') ?? '1'
  return [
    '<!-- VINAYA:CLOSES:START -->',
    `Closes #${input.issue}`,
    '<!-- VINAYA:CLOSES:END -->',
    '',
    `**For:** ${vibeForLine(input.agent, input.models ?? [])}`,
    '<!-- VINAYA:PROJECT:START -->',
    `**Project:** ${pullRequestProjects(input.project)}`,
    '<!-- VINAYA:PROJECT:END -->',
    '',
    '## Decisions',
    '',
    input.shippedAfterDraft
      ? 'The Issue was drafted from the original finished diff, checked as a whole and approved. This pull request includes later commits, and the Issue was brought up to date before it opened.'
      : 'The branch was finished before the Issue was written. The Issue was drafted from the finished diff, checked as a whole and approved before this pull request opened.',
    '',
    '## Test plan',
    '',
    '<!-- VINAYA:TEST-PLAN:START -->',
    testPlan,
    '<!-- VINAYA:TEST-PLAN:END -->',
    '',
    '## Evidence',
    '',
    '<!-- VINAYA:EVIDENCE:START -->',
    '<!-- VINAYA:EVIDENCE:END -->',
    '',
    '## Scope',
    '',
    "The change is the finished branch's diff, inside the Surface its Issue names.",
    '',
    '<!-- VINAYA:TIER:START -->',
    `**Tier:** ${tier}`,
    '<!-- VINAYA:TIER:END -->',
    ''
  ].join('\n')
}

function programFailure(name: string, result: ProgramRun): string {
  return `\`vinaya-${name}\` failed (exit ${result.status}): ${(result.stderr || result.stdout).trim()}`
}

function writeRecord(path: string, record: ShipRecord): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
}

/**
 * The default branch's tip now, where the Issue and its brief are checked. A commit that reached it mid-run stops the
 * ship only when it changes which projects own the changed paths.
 */
function currentDefault(deps: VibeShipDeps, fit: Fit): string {
  const tip = deps.remoteDefault(deps.cwd)
  if (!tip) throw new Error('The remote default branch could not be verified. Run the same ship command again.')
  const changedDefault = 'The default branch changed while selecting projects. Run the same ship command again.'
  if (tip.branch !== fit.defaultBranch) refuse(changedDefault)
  if (tip.sha === fit.remoteSha) return tip.sha
  if (tryGit(deps.cwd, ['cat-file', '-e', `${tip.sha}^{commit}`]) === null) {
    git(deps.cwd, ['fetch', '--no-tags', 'origin', fit.defaultBranch])
    // A registry read at an absent commit would answer as a registry that is not there.
    git(deps.cwd, ['cat-file', '-e', `${tip.sha}^{commit}`])
  }
  const changed = changedBy(deps.cwd, fit.remoteSha, fit.head)
  const selected = (remoteSha: string) => projectLine(shipProjects(deps, { ...fit, remoteSha }, changed), changed)
  if (selected(tip.sha) !== selected(fit.remoteSha)) refuse(changedDefault)
  return tip.sha
}

async function freezeFirstShipBrief(
  deps: VibeShipDeps,
  input: { n: number; fit: Fit; projectBody: string | null; after: (step: string) => string }
): Promise<string> {
  const { n, fit, projectBody, after } = input
  const checkout = addShipWorktree(deps.cwd, ['--detach', currentDefault(deps, fit)])
  try {
    if (projectBody !== null) {
      // The first brief must validate the corrected Issue. Edit only the Project line, which the plan review record
      // does not hash as a judged part. Use the normal Issue write gate in the same checkout as the brief.
      const seat = deps.planner(checkout.path)
      try {
        await callPlanner(
          seat,
          'task_issue_edit',
          { issue: n, body: projectBody },
          after('updating its Project line failed.')
        )
      } finally {
        seat.close()
      }
    }
    const frozen = deps.runProgram('task-brief', ['--issue', String(n)], checkout.path)
    if (frozen.status !== 0) refuse(after(`freezing its brief failed: ${programFailure('task-brief', frozen)}.`))
    return frozen.stdout
  } finally {
    checkout.remove()
  }
}

async function approveAndShip(deps: VibeShipDeps, fingerprint: string): Promise<VibeShipResult> {
  refuseDispatchedSession(deps.env)
  const fit = fitBranch(deps, false)
  const draft = vibeDraftName(fit.branch)
  const path = recordPath(deps, draft)
  if (!existsSync(path))
    refuse(`No checked draft is recorded for \`${fit.branch}\`: run \`vinaya vibe ship --agent <claude|codex>\` first.`)
  const record = JSON.parse(readFileSync(path, 'utf8')) as ShipRecord
  if (record.issue === undefined && record.head !== fit.head) {
    refuse(`The branch moved since its Issue was drafted (${record.head} then, ${fit.head} now): draft it again.`)
  }
  const resume = `run \`vinaya vibe ship --approve ${fingerprint}\` again to resume from this step.`
  const after = (step: string) => `Issue #${record.issue} is published; ${step} When it is fixed, ${resume}`
  const settle = () => settleShippedHead(deps, { record, path, fit, after })
  const { head: shippedHead, onHost, kept } = settle()
  if (kept !== undefined) deps.out(kept)
  const shipFit: Fit = { ...fit, head: shippedHead }
  await refuseUnlessPrincipal(deps, 'a vibe Issue')
  const changed = changedBy(deps.cwd, fit.remoteSha, shippedHead)
  const project =
    record.pullRequest === undefined ? projectLine(shipProjects(deps, shipFit, changed), changed) : undefined
  const seat = deps.planner(deps.cwd)
  let task: DraftTask
  try {
    // The draft is judged against its own commit's files: a later commit's new folder is the update program's to add.
    const checked = await checkDraft(seat, draft, changedBy(deps.cwd, fit.remoteSha, record.head))
    task = checked.task
    if (checked.head !== record.head) {
      refuse(
        `The stored draft's head (${checked.head ?? 'none'}) is not the head its ship record pins (${record.head}): draft it again.`
      )
    }
    if (fingerprint !== checked.fingerprint && !record.stopFingerprints?.includes(fingerprint)) {
      refuse(`The fingerprint ${fingerprint} is not the stored draft's (${checked.fingerprint}).`)
    }
    if (record.issue === undefined) {
      if (projectFieldFromBody(task.body).names.join(', ') !== project) {
        refuse('The projects for the changed paths have changed since the Issue was drafted: draft it again.')
      }
      currentDefault(deps, shipFit)
      const published = await approveAndPublish(seat, draft, fingerprint, 'the Issue', {
        out: deps.out,
        again: `vinaya vibe ship --approve ${fingerprint}`
      })
      const issue = published[0]?.issue
      if (typeof issue !== 'number') refuse('Publishing reported no Issue.')
      record.issue = issue
      writeRecord(path, record)
      // Only now is the task branch's name known: refused when the code host already holds it or cannot be read.
      settle()
    }
  } finally {
    seat.close()
  }
  const n = record.issue as number
  const later =
    record.pullRequest === undefined && shippedHead !== (record.levelHead ?? record.head)
      ? await prepareLaterCommit(deps, { record, path, n, fit: shipFit, changed, fingerprint })
      : null
  if (later?.kind === 'stopped') return later

  let projectBody: string | null = null
  if (project !== undefined && (record.brief === undefined || later === null)) {
    const current = await deps.readIssue(n)
    if (current === null) return refuse(after('the published Issue could not be read.'))
    const field = projectFieldFromBody(current.body)
    if (!field.declared || field.unreadable || field.unparsed.length > 0 || field.names.join(', ') !== project) {
      // Preserve the approved Issue while refreshing the line the registries determine.
      projectBody = replaceVibeIssueProject(current.body, project)
      if (projectBody === null) return refuse(after('the published Issue Project declaration could not be updated.'))
    }
  }
  if (record.brief === undefined) {
    record.brief = await freezeFirstShipBrief(deps, { n, fit: shipFit, projectBody, after })
    writeRecord(path, record)
  } else if (projectBody !== null) {
    const reason = 'Refresh project ownership from both registries before opening the pull request.'
    for (const line of updateIssue(deps, { n, body: projectBody, fit: shipFit, reason })) deps.out(line)
  }

  if (later !== null) {
    // Marked unfinished first: a stop before the next write leaves no commit counted as the one the Issue describes.
    record.levelHead = ''
    writeRecord(path, record)
    if (later.body === null) deps.out(`Issue #${n} already describes ${shippedHead}; its frozen brief stays.`)
    else for (const line of updateIssue(deps, { n, body: later.body, fit: shipFit })) deps.out(line)
    record.levelHead = shippedHead
    writeRecord(path, record)
  }

  if (project !== undefined) {
    if (record.shippedHead !== shippedHead) {
      record.shippedHead = shippedHead
      writeRecord(path, record)
    }
    const pushed = (deferred: DeferredTestsRecord | null) => {
      record.arrivedHead = shippedHead
      record.finishedPush = { head: shippedHead, deferred }
      writeRecord(path, record)
    }
    // Skipped only while the host holds the very commit whose finished push left its answer here: a second push of
    // it would hand the hook an empty list of commits, and an arrival with no saved answer is pushed again.
    const finished = onHost === shippedHead && record.finishedPush?.head === shippedHead ? record.finishedPush : null
    const brief = record.brief as string
    const { agent } = record
    // The Issue as published for the shipped commit: the pull request's summary is read from it.
    const linked = await deps.readIssue(n)
    if (linked === null) return refuse(after('the published Issue could not be read.'))
    const opened = openPullRequest(deps, {
      linked,
      n,
      fit: shipFit,
      brief,
      agent,
      project,
      draftHead: record.head,
      task,
      after,
      finished,
      pushed
    })
    record.pullRequest = /https?:\/\/\S+/.exec(opened)?.[0] ?? opened.trim()
    writeRecord(path, record)
  }
  const link = record.pullRequest
  if (link === undefined) return refuse(after('the pull request could not be opened.'))

  let marking = `This session's Log run is already marked with Issue #${n}.`
  if (record.marked !== true) {
    // The same work reference the review's run records, so the session and the review read as one Issue's work.
    const repository = deps.readRepository()
    const workRef = repository === undefined ? String(n) : `${repository}#${n}`
    const mark = deps.markSession(workRef, VIBE_WORKFLOW, deps.cwd)
    marking =
      mark.status === 0
        ? `Marked this session's Log run with Issue #${n} and workflow \`${VIBE_WORKFLOW}\`.`
        : `Marking this session's Log run failed; the Issue and pull request stay as they are: ${(mark.stderr || mark.stdout).trim()}`
    if (mark.status === 0) {
      record.marked = true
      writeRecord(path, record)
    }
  }
  // Before the review, so its turns land on the round this writes.
  const prNumber = Number(/\/pull\/(\d+)/.exec(link)?.[1])
  const recorded = await deps.recordWork({
    env: deps.env,
    cwd: deps.cwd,
    issue: n,
    repository: deps.readRepository(),
    pullRequest: prNumber > 0 ? prNumber : undefined,
    branch: fit.branch,
    head: shippedHead,
    base: git(deps.cwd, ['merge-base', fit.remoteSha, shippedHead]),
    ...(record.checks === undefined ? {} : { checks: record.checks }),
    dispatched: plannerSpans(deps, record.draft),
    sources: record.sources ?? []
  })
  const reviewing = await reviewPullRequest(deps, { record, link, branch: `task/issue-${n}`, head: shippedHead, path })
  const merge =
    prNumber > 0
      ? await mergeIfAutomatic(deps, {
          pr: prNumber,
          url: link,
          issue: n,
          head: shippedHead,
          branch: `task/issue-${n}`,
          reviewed: reviewing.posted,
          agent: record.agent
        })
      : null
  const closing = await closingLines(deps, { pr: prNumber, link, head: shippedHead, merge })
  return {
    kind: 'opened',
    message: [
      `Published Issue #${n} and opened ${link}`,
      ...(kept === undefined ? [] : [kept]),
      marking,
      recorded,
      reviewing.text,
      ...closing
    ].join('\n')
  }
}

/**
 * The commit this run of the first ship sends, and the commit the task branch holds. That is the branch's last
 * commit, unless a commit of this ship already arrived and the last one does not descend from it: then the arrived
 * one, with the line that says so (`kept`), because the ship never pushes with force. The code host's answer is the
 * truth about what arrived. Refused, with the record kept, when the task branch cannot be read or holds a commit
 * this ship never sent.
 */
function settleShippedHead(
  deps: VibeShipDeps,
  input: { record: ShipRecord; path: string; fit: Fit; after: (step: string) => string }
): { head: string; onHost: string | null; kept?: string } {
  const { record, path, fit, after } = input
  if (record.issue === undefined) {
    refuseUnlessAhead(deps.cwd, fit)
    return { head: fit.head, onHost: null }
  }
  if (record.pullRequest !== undefined) return { head: record.shippedHead ?? fit.head, onHost: null }
  const branch = `task/issue-${record.issue}`
  let onHost: string | null
  try {
    onHost = hostBranchHead(deps.cwd, branch)
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return refuse(after(`\`${branch}\` could not be read from the code host (${why}), so nothing was pushed.`))
  }
  const recorded = record.arrivedHead ?? (record.pushed === true ? record.shippedHead : undefined)
  if (onHost !== null && onHost !== record.shippedHead && onHost !== recorded) {
    refuse(after(`\`${branch}\` on the code host holds ${onHost}, which this ship did not record; nothing was pushed.`))
  }
  const arrived = onHost ?? recorded
  // Kept on its own before a later commit replaces the sent one, which the single flag could not survive.
  if (arrived !== undefined && (record.arrivedHead !== arrived || record.pushed !== undefined)) {
    record.arrivedHead = arrived
    delete record.pushed
    writeRecord(path, record)
  }
  if (arrived !== undefined) {
    if (fit.head === arrived) return { head: arrived, onHost }
    if (tryGit(deps.cwd, ['merge-base', '--is-ancestor', arrived, fit.head]) === null) {
      const kept = `Shipping ${arrived}, which this ship already sent to \`${branch}\`, not the last commit ${fit.head}: the last commit does not descend from it, and the ship never pushes with force.`
      return { head: arrived, onHost, kept }
    }
  } else if (tryGit(deps.cwd, ['merge-base', '--is-ancestor', record.head, fit.head]) === null) {
    refuse(
      `The branch no longer descends from the head its Issue was drafted at (${record.head}; now ${fit.head}): ship that head again from its branch.`
    )
  }
  refuseUnlessAhead(deps.cwd, fit)
  return { head: fit.head, onHost }
}

/**
 * Judges a commit the published Issue was not brought level with, writing nothing on the code host: the fast checks,
 * the stop on a newly changed protected path, and the new Issue body (`null` when the Issue already holds it).
 */
async function prepareLaterCommit(
  deps: VibeShipDeps,
  input: { record: ShipRecord; path: string; n: number; fit: Fit; changed: readonly string[]; fingerprint: string }
): Promise<{ kind: 'stopped'; message: string } | { kind: 'ready'; body: string | null }> {
  const { record, path, n, fit, changed, fingerprint } = input
  record.checks = await requireFastChecks(deps, fit.head)
  const { published, body, newlyProtected } = await levelledIssue(deps, { n, fit, changed, adds: [] })
  const printed = updateFingerprint(body, fit.head)
  if (newlyProtected.length > 0 && fingerprint !== printed) {
    record.stopFingerprints = [...new Set([...(record.stopFingerprints ?? []), printed])]
    writeRecord(path, record)
    return { kind: 'stopped', message: protectedPathStop(newlyProtected, printed, 'finish the ship') }
  }
  return { kind: 'ready', body: sameBody(published.body, body) ? null : body }
}

/** Runs the fast checks on the last commit, `head`, and refuses with every finding when one fails. */
async function requireFastChecks(deps: VibeShipDeps, head: string): Promise<CheckTimes> {
  const startMs = Date.now()
  // A ship that keeps an arrived commit judges that commit, not whatever the branch holds now.
  const elsewhere = git(deps.cwd, ['rev-parse', 'HEAD']) === head ? null : addShipWorktree(deps.cwd, ['--detach', head])
  let fastChecks: VibeCheckReport
  try {
    fastChecks = await deps.vibeCheck(elsewhere?.path ?? deps.cwd)
  } finally {
    elsewhere?.remove()
  }
  const times = { startMs, endMs: Date.now() }
  if (!fastChecks.ok) {
    refuse(
      `The commit ${head} fails its checks, so nothing was updated. Every finding:\n${formatVibeCheck(fastChecks)}`
    )
  }
  deps.out(formatVibeCheck(fastChecks))
  return times
}

const sameBody = (published: string, next: string): boolean => published.replace(/\r\n/g, '\n').trim() === next.trim()

/**
 * The names a vibe Issue's Boundary lists as pinned files, each backticked name whole, as `composeVibeBody` wrote it:
 * a name with no ending is a file here, which the shared reader of pinned files takes for a folder. Only the clause
 * from `Pinned files:` to `Out:` is read, so a path the account or the `Out:` clause names is not listed. A marker
 * straight after a backtick is the account quoting it.
 */
function listedFiles(body: string): string[] {
  const field = /^(?:\*\*Boundary\*\*|#{1,4}[ \t]+Boundary)[\s\S]*?(?=\n\s*(?:\*\*[A-Z]|#{1,4}\s)|(?![\s\S]))/m
  const boundary = field.exec(body)?.[0] ?? ''
  const starts = [...boundary.matchAll(/(?<!`)\bPinned files\s*:/gi)].map((m) => m.index + m[0].length)
  const first = starts[0]
  if (first === undefined) return []
  const out = [...boundary.matchAll(/(?<!`)\bOut\s*:/gi)].find((m) => m.index >= first)
  const end = out?.index ?? boundary.length
  const start = starts.filter((i) => i <= end).at(-1) as number
  return [...boundary.slice(start, end).matchAll(/`([^`\n]+)`/g)].map((m) => m[1] as string)
}

/**
 * The published Issue, its body brought level with the `changed` paths and any added outcomes, and each protected
 * administrative path among those paths that the published Issue does not pin.
 */
async function levelledIssue(
  deps: VibeShipDeps,
  input: { n: number; fit: Fit; changed: readonly string[]; adds: readonly string[] }
): Promise<{ published: { title: string; body: string }; body: string; newlyProtected: string[] }> {
  const { n, changed, adds } = input
  const issue = await deps.readIssue(n)
  if (issue === null) refuse(`Issue #${n} could not be read from the code host; nothing was updated.`)
  const published = issue as { title: string; body: string }
  const objectives = objectivesOf(published.body)
  if (!objectives.ok) refuse(`The outcome sentences of Issue #${n} do not parse: ${objectives.errors.join(' ')}`)
  const outcomes = updatedOutcomes(objectives.ok ? objectives.objectives.map((o) => o.text) : [], adds)
  const body = composeVibeBody({
    record: { title: published.title, summary: boundaryAccount(published.body), objectives: outcomes },
    registry: shipProjects(deps, input.fit, changed),
    changed,
    accountApproved: true,
    issueSummary: summaryOf(published.body)
  })
  const pinned = new Set(listedFiles(published.body))
  const newlyProtected = changed.filter((path) => isProtectedAdminPath(path) && !pinned.has(path))
  return { published, body, newlyProtected }
}

/** What a stop on newly changed protected paths prints: the paths, the fingerprint and the command that continues. */
function protectedPathStop(paths: readonly string[], fingerprint: string, goal: string): string {
  return [
    `The branch newly changes ${paths.length === 1 ? 'a protected administrative path' : 'protected administrative paths'}, so nothing was written:`,
    ...paths.map((path) => `- ${path}`),
    '',
    `Fingerprint: ${fingerprint}`,
    '',
    `To approve these paths and ${goal}, run:`,
    `  vinaya vibe ship --approve ${fingerprint}`
  ].join('\n')
}

/**
 * Waits, within the review's own bound, for the pull request head's secret
 * scan to have a workflow run, then runs the review with the agent the draft
 * was made with. The ship record goes only once the review is posted or no
 * agent is recorded; a refusal keeps it, so running `--approve` again retries.
 */
async function reviewPullRequest(
  deps: VibeShipDeps,
  input: { record: ShipRecord; link: string; branch: string; head: string; path: string }
): Promise<{ posted: boolean; text: string }> {
  const { record, link, branch, head, path } = input
  const pr = Number(/\/pull\/(\d+)/.exec(link)?.[1])
  const number = Number.isInteger(pr) && pr > 0 ? String(pr) : '<pr>'
  const command = (agent: string) => `vinaya vibe review ${number} --agent ${agent}`
  if (record.agent === undefined || number === '<pr>') {
    rmSync(path, { force: true })
    const text =
      record.agent === undefined
        ? `No agent is recorded for this draft, so no review ran. To review, run: ${command('<claude|codex>')}`
        : `The pull request number could not be read from ${link}, so no review ran. To review, run: ${command(record.agent)}`
    return { posted: false, text }
  }
  const reviewed = await scanThenReview(deps, {
    pr,
    branch,
    head,
    agent: record.agent,
    resume: `To resume the review, run: ${command(record.agent)}`
  })
  if (reviewed.posted) rmSync(path, { force: true })
  return reviewed
}

/** The `vibeAutoMerge` step of a ship; `null` while the key is off, and the ship then ends as without it. */
function mergeIfAutomatic(
  deps: VibeShipDeps,
  input: {
    pr: number
    url: string
    issue: number
    head: string
    branch: string
    reviewed: boolean
    agent: 'claude' | 'codex' | undefined
  }
): Promise<VibeMergeResult | null> {
  const { agent, ...shipped } = input
  return autoMergeShipped(
    {
      autoMergeSetting: deps.autoMergeSetting,
      mergeStepDeps: deps.mergeStepDeps,
      pullRequestOf: deps.pullRequestOf,
      conflictsWith: (pr, head) => conflictedBranch(() => deps.mergeReading(pr), head),
      sleep: deps.sleep,
      out: deps.out
    },
    { ...shipped, resume: `vinaya vibe ship --agent ${agent ?? '<claude|codex>'}` }
  )
}

/**
 * The closing lines of a ship: after the reviews, one read of the required checks on the pushed commit, since the code
 * host may let a person merge with red tests; a check still running is printed, never waited for here. A merged pull
 * request says only that it is merged.
 */
async function closingLines(
  deps: VibeShipDeps,
  input: { pr: number; link: string; head: string; merge: VibeMergeResult | null }
): Promise<string[]> {
  const { pr, link, head, merge } = input
  if (merge?.merged) return [merge.line]
  let checks: RequiredChecksState
  if (!(Number.isInteger(pr) && pr > 0)) checks = { state: 'unreadable', reason: `no pull request number in ${link}` }
  else {
    try {
      checks = await deps.requiredChecks(pr, head)
    } catch (error) {
      checks = { state: 'unreadable', reason: error instanceof Error ? error.message : String(error) }
    }
  }
  return [requiredChecksMessage(head, checks), ...conflictLines(deps, pr, head), ...(merge ? [merge.line] : [])]
}

/** Waits, within the review's own bound, for the secret scan of `head` to have a workflow run, then runs the review. */
async function scanThenReview(
  deps: VibeShipDeps,
  input: { pr: number; branch: string; head: string; agent: 'claude' | 'codex'; resume: string }
): Promise<{ posted: boolean; text: string }> {
  const { pr, branch, head, agent, resume } = input
  let waited = 0
  for (;;) {
    let state: 'absent' | 'present'
    try {
      state = await deps.scanState(pr, branch, head)
    } catch (error) {
      return {
        posted: false,
        text: `The secret scan could not be read (${error instanceof Error ? error.message : String(error)}); no review ran. ${resume}`
      }
    }
    if (state !== 'absent') break
    // No scan can start while the pull request conflicts, so there is nothing to wait for.
    const defaultBranch = conflictedBranch(() => deps.mergeReading(pr), head)
    if (defaultBranch !== null) {
      const answer = conflictAnswer(pr, defaultBranch, { command: vinayaCommand(deps.cwd), agent })
      return { posted: false, text: `No review ran for ${head}. ${answer}` }
    }
    if (waited >= SECRET_SCAN_WAIT_BOUND_MS) {
      return {
        posted: false,
        text: `The secret scan has not started for ${head} after waiting; no review ran. ${resume}`
      }
    }
    await deps.sleep(SECRET_SCAN_WAIT_INTERVAL_MS)
    waited += SECRET_SCAN_WAIT_INTERVAL_MS
  }
  const review = await deps.review(pr, agent)
  if (review.kind === 'posted') return { posted: true, text: `Review: ${review.message}` }
  const refused = `The review was refused: ${review.message}`
  return { posted: false, text: review.conflict ? refused : `${refused}\n${resume}` }
}

/** The closing line of a ship whose pull request conflicts at `head`; none where no conflict can be stated. */
function conflictLines(deps: VibeShipDeps, pr: number, head: string): string[] {
  if (!(Number.isInteger(pr) && pr > 0)) return []
  const defaultBranch = conflictedBranch(() => deps.mergeReading(pr), head)
  return defaultBranch === null ? [] : [conflictStatement(pr, defaultBranch)]
}

/**
 * Pushes the shipped head as `task/issue-<n>`, fills the report's evidence and
 * opens the pull request, from a throwaway worktree on a local branch of that
 * name. A local branch of that name the command did not create is refused and
 * left alone; the one it created is deleted afterwards.
 */
function openPullRequest(
  deps: VibeShipDeps,
  {
    n,
    fit,
    brief,
    agent,
    project,
    draftHead,
    task,
    after,
    finished,
    pushed,
    linked
  }: {
    /** The published Issue, whose summary the pull request opens with. */
    linked: LinkedTask
    n: number
    fit: Fit
    brief: string
    agent: 'claude' | 'codex' | undefined
    project: string
    draftHead: string
    task: DraftTask
    after: (step: string) => string
    /** The finished push of `fit.head` the task branch still holds, or null when this run has to push. */
    finished: NonNullable<ShipRecord['finishedPush']> | null
    /** Records that the push returned success and what it said about its tests, before any later step can fail. */
    pushed: (deferred: DeferredTestsRecord | null) => void
  }
): string {
  const branch = `task/issue-${n}`
  if (tryGit(deps.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) !== null) {
    refuse(after(`a local branch \`${branch}\` already exists here; delete or rename it.`))
  }
  try {
    return withWorktree(deps.cwd, ['-b', branch, fit.head], (checkout) => {
      // Its own install, never links to the checkout's: a linked workspace package resolves into the checkout,
      // so the push's test selection would read files outside the commit it tests.
      const install = deps.install(checkout)
      if (install.status !== 0)
        refuse(after(`installing its dependencies failed: ${programFailure('bun install', install)}.`))
      currentDefault(deps, fit)
      const runId = shipRunId(n)
      let deferred: DeferredTestsRecord | null
      if (finished !== null) {
        // The report program reads the answer from its own checkout's git directory: put the saved one back there.
        const saved = finished.deferred
        deferred = saved?.head === fit.head && saved.branch === branch && saved.runId === runId ? saved : null
        if (deferred !== null) writeJsonUnderGit(checkout, READY_TESTS_DEFERRED_RECORD, deferred)
      } else {
        // The ship marker asks the hook to leave the selected tests to required CI for this one push; it goes when
        // the push ends, however it ends. Whether the hook deferred is read from the record it left, never assumed.
        beginShipDeferral(checkout, deps.processIdentity(), { branch, head: fit.head, runId })
        try {
          git(checkout, ['push', 'origin', `${fit.head}:refs/heads/${branch}`])
        } catch (error) {
          refuse(after(`pushing \`${branch}\` failed: ${error instanceof Error ? error.message : String(error)}.`))
        } finally {
          endShipDeferral(checkout)
        }
        const left = readDeferredTestsRecord(checkout, { head: fit.head, runId })
        deferred = left?.kind === 'ship' && left.branch === branch ? left : null
        pushed(deferred)
      }
      const bodyFile = join(dirname(checkout), 'pull-request-body.md')
      const models =
        agent === 'claude'
          ? sessionModels(deps.env)
          : agent === 'codex'
            ? (readSessionWork(deps.env, {
                branch: fit.branch,
                roots: repositoryFolders(deps.cwd),
                sinceMs: branchSinceMs(deps.cwd, fit.branch, Date.now()),
                // Vinaya's own Planner worked on this branch too: its model is not the person's.
                dispatched: plannerSpans(deps, vibeDraftName(fit.branch)),
                untilMs: Date.now()
              }).find((work) => work.agent === 'codex')?.models ?? [])
            : []
      const completed = completeTaskBody(
        vibePullRequestBody({
          issue: n,
          brief,
          project,
          shippedAfterDraft: fit.head !== draftHead,
          issueBody: task.body,
          deferred,
          agent,
          models
        }),
        linked
      )
      if (!completed.ok) return refuse(after(`opening the pull request failed: ${completed.reason}.`))
      writeFileSync(bodyFile, completed.body)
      const report = deps.runProgram('pr-report', ['--write', bodyFile], checkout)
      if (report.status !== 0) refuse(after(`filling the evidence failed: ${programFailure('pr-report', report)}.`))
      const create = deps.runProgram(
        'pr',
        [
          'create',
          '--title',
          pullRequestTitle(brief, task.title),
          '--body-file',
          bodyFile,
          '--base',
          fit.defaultBranch,
          '--head',
          branch
        ],
        checkout
      )
      if (create.status !== 0) refuse(after(`opening the pull request failed: ${programFailure('pr', create)}.`))
      return create.stdout
    })
  } finally {
    // Only a branch this call created: the check above refused an existing one.
    tryGit(deps.cwd, ['branch', '-D', branch])
  }
}

// --- the update of a shipped branch ------------------------------------------

/**
 * What an update that stopped on a newly changed protected path recorded: the branch, the agent, the added sentences
 * and the fingerprint it printed. `--approve` alone continues the update only when this record holds its fingerprint.
 */
type UpdateRecord = {
  branch: string
  agent: 'claude' | 'codex'
  adds: string[]
  fingerprint: string
  sources?: string[]
}

function updateRecordPath(deps: VibeShipDeps, draft: string): string {
  return join(deps.runtimeDir(), 'vibe-ship', `${draft}.update.json`)
}

function readUpdateRecord(deps: VibeShipDeps, draft: string): UpdateRecord | null {
  try {
    return JSON.parse(readFileSync(updateRecordPath(deps, draft), 'utf8')) as UpdateRecord
  } catch {
    return null
  }
}

/** One sentence as it is compared: each run of whitespace folded to one space. */
const folded = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The outcome sentences of an update: the published ones, then each added sentence the Issue does not hold yet. */
export function updatedOutcomes(published: readonly string[], adds: readonly string[]): string[] {
  const outcomes = published.map(folded)
  const seen = new Set(outcomes)
  for (const sentence of adds.map(folded)) {
    if (sentence === '' || seen.has(sentence)) continue
    seen.add(sentence)
    outcomes.push(sentence)
  }
  return outcomes
}

/** The fingerprint an update that newly changes a protected path prints: the new Issue body and the commit it describes. */
export function updateFingerprint(issueBody: string, head: string): string {
  return createHash('sha256').update(`${head}\n${issueBody}`).digest('hex').slice(0, 24)
}

/** The parts of a vibe pull request's text an update rewrites; every other line stays as the person left it. */
const UPDATED_PARTS = ['CLOSES', 'PROJECT', 'TEST-PLAN', 'EVIDENCE'] as const

function markedPart(body: string, name: string): string | null {
  return new RegExp(`<!-- VINAYA:${name}:START -->[\\s\\S]*?<!-- VINAYA:${name}:END -->`).exec(body)?.[0] ?? null
}

/** Pure: the live pull request text with each updated marked part taken from `fresh`; a part the live text lacks stays absent. */
export function replaceMarkedParts(live: string, fresh: string): string {
  let body = live
  for (const name of UPDATED_PARTS) {
    const next = markedPart(fresh, name)
    const current = markedPart(body, name)
    if (next === null || current === null) continue
    body = body.replace(current, () => next)
  }
  return body
}

/** Whether the live pull request text already describes `head`: its Evidence names it and its Closes and Project parts are the fresh ones. */
function pullRequestTextCurrent(live: string, fresh: string, head: string): boolean {
  const evidence = markedPart(live, 'EVIDENCE') ?? ''
  const summary = (body: string) => splitPrBody(body).preamble?.replace(/\r\n/g, '\n') ?? null
  return (
    summary(live) === summary(fresh) &&
    new RegExp(`^Head: ${head}$`, 'm').test(evidence) &&
    markedPart(live, 'CLOSES') === markedPart(fresh, 'CLOSES') &&
    markedPart(live, 'PROJECT') === markedPart(fresh, 'PROJECT')
  )
}

/** The Issue a shipped branch published: from its ship record, else its stored draft, else a branch named for it. */
async function publishedIssueOf(deps: VibeShipDeps, branch: string, draft: string): Promise<number | null> {
  const recorded = await recordedIssue(deps, draft)
  if (recorded !== null) return recorded
  const named = /^task\/issue-(\d+)$/.exec(branch)
  return named ? Number(named[1]) : null
}

/**
 * Runs `work` in a throwaway worktree on the task branch at `head`, since the push hook and the report program read
 * the branch name from the checkout. When the person's own worktree is on that branch, git adds a second one only
 * with its force option, and the branch stays; otherwise the command creates the local branch and deletes it after.
 */
function withTaskWorktree<T>(
  deps: VibeShipDeps,
  input: { branch: string; head: string; current: string; after: (step: string) => string },
  work: (checkout: string) => T
): T {
  const { branch, head, current, after } = input
  if (current === branch) return withWorktree(deps.cwd, ['--force', branch], work)
  if (tryGit(deps.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) !== null) {
    refuse(after(`a local branch \`${branch}\` already exists here; delete or rename it.`))
  }
  try {
    return withWorktree(deps.cwd, ['-b', branch, head], work)
  } finally {
    // Only a branch this call created: the check above refused an existing one.
    tryGit(deps.cwd, ['branch', '-D', branch])
  }
}

type IssueUpdateOutcome =
  | { ok: true; written: false; message: string }
  | {
      ok: true
      written: true
      briefUrl: string
      recordUrl: string
      changes: { addedFolders: string[]; addedOutcomes: { id: string; text: string }[] }
      protectedPaths: string[]
    }
  | { ok: false; findings: { message: string }[] }

/** The one line of JSON the Issue update program prints last, or `null` when its output holds none. */
function issueUpdateOutcome(stdout: string): IssueUpdateOutcome | null {
  const line = stdout.trim().split('\n').at(-1) ?? ''
  try {
    const parsed = JSON.parse(line) as IssueUpdateOutcome
    return typeof parsed === 'object' && parsed !== null && 'ok' in parsed ? parsed : null
  } catch {
    return null
  }
}

/**
 * Brings the published Issue level with `body` through the Issue update program, run from a throwaway detached
 * checkout at the remote default branch's tip, and returns the lines that say what it changed.
 */
function updateIssue(deps: VibeShipDeps, input: { n: number; body: string; fit: Fit; reason?: string }): string[] {
  const { n, body, fit } = input
  const tip = currentDefault(deps, fit)
  const reason = input.reason ?? `The branch moved to ${fit.head}, shipped again with vinaya vibe ship.`
  const ran = withWorktree(deps.cwd, ['--detach', tip], (checkout) => {
    const bodyFile = join(dirname(checkout), 'issue-body.md')
    writeFileSync(bodyFile, body)
    return deps.runProgram(
      'task-brief',
      ['--issue', String(n), '--supersede', '--reason', reason, '--body-file', bodyFile],
      checkout
    )
  })
  const outcome = issueUpdateOutcome(ran.stdout)
  if (outcome === null) refuse(`Updating Issue #${n} failed: ${programFailure('task-brief', ran)}.`)
  const result = outcome as IssueUpdateOutcome
  if (!result.ok) {
    refuse(
      `Updating Issue #${n} was refused, so nothing more was written:\n${result.findings.map((f) => `- ${f.message}`).join('\n')}`
    )
  }
  if (!result.ok) return []
  if (!result.written) return [result.message]
  const lines = [`Updated Issue #${n} and superseded its frozen brief: ${result.briefUrl}`]
  if (result.changes.addedFolders.length > 0) {
    lines.push(
      `The Surface gains ${result.changes.addedFolders.map((f) => `\`${f}\``).join(', ')}; the record on the Issue names it: ${result.recordUrl}`
    )
  } else lines.push(`The record on the Issue: ${result.recordUrl}`)
  for (const outcome of result.changes.addedOutcomes) lines.push(`Added outcome ${outcome.id}. ${outcome.text}`)
  return lines
}

/**
 * Updates the open pull request of a branch whose vibe Issue is published, deciding each step from what the code
 * host shows, in an order where a stop is safe: the fast checks, a newly changed protected path, the Issue and its
 * brief, the push, the pull request text, the review. A step already done is skipped, so the same command finishes
 * an update that stopped halfway. No Planner starts and no second Issue or pull request is made.
 */
async function updateShippedBranch(
  deps: VibeShipDeps,
  input: { agent: 'claude' | 'codex'; adds: readonly string[]; approve?: string; sources?: readonly string[] },
  fit: Fit,
  draft: string,
  n: number
): Promise<VibeShipResult> {
  const marker = DISPATCHED_SESSION_MARKERS.find((name) => (deps.env[name] ?? '') !== '')
  if (marker !== undefined) {
    refuse(
      `Updating a shipped pull request is the Principal's own step and refuses inside a dispatched agent session (${marker} is set): run it from your own terminal.`
    )
  }
  const actor = await deps.readActor()
  if (!isPrincipal(actor, deps.principals())) {
    refuse(
      `Only a configured Principal can update a shipped vibe pull request (${actor ?? 'no forge identity'}): run the command signed in to the code host as one.`
    )
  }
  for (const sentence of input.adds) {
    if (folded(sentence) === '' || /[\r\n]/.test(sentence)) {
      refuse('Each `--adds` takes one outcome sentence on one line: give it once per new behavior.')
    }
  }
  const shipPath = recordPath(deps, draft)
  const ship = existsSync(shipPath) ? (JSON.parse(readFileSync(shipPath, 'utf8')) as ShipRecord) : null
  if (ship !== null && ship.issue === n && ship.pullRequest === undefined) {
    refuse(
      `Issue #${n} is published but its first ship has not opened the pull request yet: finish it with the \`vinaya vibe ship --approve <fingerprint>\` it printed.`
    )
  }

  const taskBranch = `task/issue-${n}`
  let pull: HostPullRequest | null
  try {
    pull = await deps.pullRequestOf(taskBranch)
  } catch (error) {
    return refuse(
      `The pull request of \`${taskBranch}\` could not be read from the code host (${error instanceof Error ? error.message : String(error)}); nothing was updated.`
    )
  }
  if (pull === null) {
    return refuse(
      `Issue #${n} has no pull request of \`${taskBranch}\` on the code host, so there is nothing to update: finish the first ship with the \`vinaya vibe ship --approve <fingerprint>\` it printed.`
    )
  }
  // A pull request `vibeAutoMerge` merged, shipped again with nothing new: done, not a refusal.
  if (pull.state === 'merged' && pull.head === fit.head && input.adds.length === 0 && vibeAutoMergeDeclared(deps)) {
    return {
      kind: 'updated',
      message: `Merged already: ${pull.url} of Issue #${n} carries ${fit.head}. Nothing to do.`
    }
  }
  if (pull.state !== 'open') {
    refuse(
      `The pull request ${pull.url} of Issue #${n} is ${pull.state}: an update changes only an open pull request. Ship further work from a new branch cut from the default branch.`
    )
  }
  if (tryGit(deps.cwd, ['cat-file', '-e', `${pull.head}^{commit}`]) === null) {
    tryGit(deps.cwd, ['fetch', '--no-tags', 'origin', taskBranch])
  }
  if (tryGit(deps.cwd, ['merge-base', '--is-ancestor', pull.head, fit.head]) === null) {
    refuse(
      `The branch \`${fit.branch}\` (at ${fit.head}) does not descend from the commit pull request ${pull.url} carries (${pull.head}), and an update never rewrites pushed history: bring that commit back under the branch, for example by merging \`origin/${taskBranch}\` into it, then run the command again.`
    )
  }

  // The commit is judged alone: an uncommitted file beside it is neither checked nor shipped.
  const localChecks = await requireFastChecks(deps, fit.head)
  const changed = git(deps.cwd, ['diff', '--name-only', '--no-renames', '-z', fit.base, fit.head, '--'])
    .split('\0')
    .filter(Boolean)
  const { published, body, newlyProtected } = await levelledIssue(deps, { n, fit, changed, adds: input.adds })

  const command = [
    `vinaya vibe ship --agent ${input.agent}`,
    ...input.adds.map((sentence) => `--adds ${JSON.stringify(sentence)}`)
  ].join(' ')
  const updatePath = updateRecordPath(deps, draft)
  if (newlyProtected.length > 0) {
    const fingerprint = updateFingerprint(body, fit.head)
    if (input.approve !== fingerprint) {
      const record: UpdateRecord = {
        branch: fit.branch,
        agent: input.agent,
        adds: [...input.adds],
        fingerprint,
        ...(input.sources?.length ? { sources: [...input.sources] } : {})
      }
      mkdirSync(dirname(updatePath), { recursive: true })
      writeFileSync(updatePath, `${JSON.stringify(record, null, 2)}\n`)
      const stale =
        input.approve === undefined
          ? []
          : [
              `The fingerprint ${input.approve} is not this update's: the branch or the Issue changed since it was printed.`
            ]
      return {
        kind: 'stopped',
        message: [...stale, protectedPathStop(newlyProtected, fingerprint, 'update the pull request')].join('\n')
      }
    }
  }

  const lines: string[] = []
  // Once the brief is replaced the earlier approval no longer covers the pull request, so a stop after this step
  // leaves nothing that could be merged by mistake.
  if (sameBody(published.body, body)) {
    lines.push(`Issue #${n} already describes the branch; its frozen brief stays.`)
  } else lines.push(...updateIssue(deps, { n, body, fit }))

  const after = (step: string) =>
    `Issue #${n} describes ${fit.head}; ${step} When it is fixed, run \`${command}\` again: the steps already done are skipped.`
  const current = tryGit(deps.cwd, ['symbolic-ref', '--short', '-q', 'HEAD']) ?? ''
  const tier = /\*\*Tier:\*\*\s*(\S+)/.exec(pull.body)?.[1] ?? '1'
  const project = /^\*\*Project:\*\*\s*(.+)$/m.exec(body)?.[1] ?? 'vinaya'
  // Read after the Issue update, so the summary is the one published for this commit.
  let linked: LinkedTask
  try {
    linked = await readLinkedTask(() => deps.readIssue(n))
  } catch (error) {
    return refuse(after(unreadableTaskReason(error)))
  }
  const preamble = taskPreamble(linked)
  const freshBody = (deferred: DeferredTestsRecord | null) =>
    composePrBody(
      vibePullRequestBody({
        issue: n,
        brief: `**Tier:** ${tier}\n`,
        project,
        issueBody: body,
        deferred
      }),
      preamble
    )
  const pushNeeded = pull.head !== fit.head
  if (pushNeeded || !pullRequestTextCurrent(pull.body, freshBody(null), fit.head)) {
    const livePull = pull
    withTaskWorktree(deps, { branch: taskBranch, head: fit.head, current, after }, (checkout) => {
      const install = deps.install(checkout)
      if (install.status !== 0) {
        refuse(after(`installing its dependencies failed: ${programFailure('bun install', install)}.`))
      }
      currentDefault(deps, fit)
      const runId = shipRunId(n)
      if (pushNeeded) {
        beginShipDeferral(checkout, deps.processIdentity(), { branch: taskBranch, head: fit.head, runId })
        try {
          git(checkout, ['push', 'origin', `${fit.head}:refs/heads/${taskBranch}`])
        } catch (error) {
          refuse(after(`pushing \`${taskBranch}\` failed: ${error instanceof Error ? error.message : String(error)}.`))
        } finally {
          endShipDeferral(checkout)
        }
        lines.push(`Pushed ${fit.head} to \`${taskBranch}\`.`)
      }
      const recorded = readDeferredTestsRecord(checkout, { head: fit.head, runId })
      const deferred = recorded?.kind === 'ship' && recorded.branch === taskBranch ? recorded : null
      const bodyFile = join(dirname(checkout), 'pull-request-body.md')
      const completed = completeBody(replaceMarkedParts(livePull.body, freshBody(deferred)), preamble)
      if (!completed.ok) refuse(after(`bringing the pull request text up to date failed: ${completed.reason}.`))
      else writeFileSync(bodyFile, completed.body)
      const report = deps.runProgram(
        'pr-report',
        ['--push', String(livePull.number), '--body-file', bodyFile],
        checkout
      )
      if (report.status !== 0) {
        refuse(after(`bringing the pull request text up to date failed: ${programFailure('pr-report', report)}.`))
      }
      lines.push(`Brought the text and Evidence of ${livePull.url} level with ${fit.head}.`)
    })
  } else lines.push(`The pull request ${pull.url} already carries ${fit.head} and its Evidence.`)

  lines.push(
    await deps.recordWork({
      env: deps.env,
      cwd: deps.cwd,
      issue: n,
      repository: deps.readRepository(),
      pullRequest: pull.number,
      branch: fit.branch,
      head: fit.head,
      base: fit.base,
      checks: localChecks,
      dispatched: plannerSpans(deps, vibeDraftName(fit.branch)),
      sources: input.sources ?? []
    })
  )

  let covered = false
  const merged = (reviewed: boolean) =>
    mergeIfAutomatic(deps, {
      pr: pull.number,
      url: pull.url,
      issue: n,
      head: fit.head,
      branch: taskBranch,
      reviewed,
      agent: input.agent
    })
  try {
    covered = await deps.reviewCovers(pull.number, n, fit.head)
  } catch {
    covered = false
  }
  if (covered) lines.push(`The reviews of ${fit.head} are already posted.`)
  else {
    const reviewed = await scanThenReview(deps, {
      pr: pull.number,
      branch: taskBranch,
      head: fit.head,
      agent: input.agent,
      resume: `To resume the review, run \`${command}\` again.`
    })
    lines.push(reviewed.text)
    if (!reviewed.posted) {
      const merge = await merged(false)
      const message = [
        `Updating ${pull.url}:`,
        ...lines,
        ...conflictLines(deps, pull.number, fit.head),
        ...(merge ? [merge.line] : [])
      ].join('\n')
      return { kind: 'updated', message }
    }
  }
  rmSync(updatePath, { force: true })
  rmSync(shipPath, { force: true })
  const merge = await merged(true)
  const closing = await closingLines(deps, { pr: pull.number, link: pull.url, head: fit.head, merge })
  return {
    kind: 'updated',
    message: [`Updated ${pull.url} to ${fit.head}:`, ...lines, ...closing].join('\n')
  }
}

/** `--agent`: the first ship of a branch with no published Issue, or the update of one that has its pull request. */
async function shipOrUpdate(
  deps: VibeShipDeps,
  input: { agent: 'claude' | 'codex'; adds?: readonly string[]; approve?: string; sources?: readonly string[] }
): Promise<VibeShipResult> {
  const fit = fitBranch(deps, false)
  refuseUnlessAhead(deps.cwd, fit)
  const draft = vibeDraftName(fit.branch)
  const n = await publishedIssueOf(deps, fit.branch, draft)
  if (n === null) {
    if ((input.adds?.length ?? 0) > 0 || input.approve !== undefined) {
      refuse(
        `\`--adds\` and \`--approve\` with \`--agent\` update a shipped branch, and \`${fit.branch}\` has no published Issue yet: run \`vinaya vibe ship --agent ${input.agent}\` alone to draft its first Issue.`
      )
    }
    return draftAndReview(deps, input.agent, input.sources)
  }
  return updateShippedBranch(
    deps,
    { agent: input.agent, adds: input.adds ?? [], approve: input.approve, sources: input.sources },
    fit,
    draft,
    n
  )
}

/** The update `--approve <fingerprint>` alone continues: one the branch recorded under exactly that fingerprint. */
function pendingUpdate(deps: VibeShipDeps, fingerprint: string): UpdateRecord | null {
  const branch = tryGit(deps.cwd, ['symbolic-ref', '--short', '-q', 'HEAD'])
  if (!branch) return null
  const record = readUpdateRecord(deps, vibeDraftName(branch))
  return record !== null && record.branch === branch && record.fingerprint === fingerprint ? record : null
}

/**
 * Runs one invocation of `vinaya vibe ship`: on `--agent`, the first ship's draft, or the update of a branch whose
 * Issue is published; on `--approve`, the update that recorded that fingerprint, else the first ship's approval.
 */
export async function runVibeShip(input: VibeShipInput, deps: VibeShipDeps = LIVE): Promise<VibeShipResult> {
  try {
    if ('agent' in input) return await shipOrUpdate(deps, input)
    const pending = pendingUpdate(deps, input.approve)
    if (pending !== null) {
      return await shipOrUpdate(deps, {
        agent: pending.agent,
        adds: pending.adds,
        approve: input.approve,
        sources: pending.sources
      })
    }
    return await approveAndShip(deps, input.approve)
  } catch (error) {
    return { kind: 'refused', message: error instanceof Error ? error.message : String(error) }
  }
}
