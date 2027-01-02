import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { BatchScope } from '@harness/kernel/run-paths'
import type { TrustAnchorFetcher } from '@harness/kernel/config/loader/config-loader.js'
import {
  fetchDefaultTrustAnchorConfig,
  loadTrustAnchorConfig,
  resolveCiTrustAnchorProbeRef,
  readFactoryModeSetting,
  loadTrustAnchorConfigStrict,
  resolveReleaseActor,
  resolveTrustedPrincipals,
  type RiskyChange,
  riskyPathMatcher,
  type VinayaConfig
} from '@harness/workflow/integration/config/compose'
import { readDefaultBranch } from '@harness/workflow/integration/config/read-settings'
import { fetchFromOrigin, ownPatchIdAt } from '@harness/kernel/connectors/git/patch-id.js'
import { classifyBranchProtectionError } from '@harness/kernel/connectors/git/detect.js'
import { type RequiredCiPolicy, readTrustedRequiredCiPolicy } from '@harness/workflow/tools/pre-push-ready-policy'
import {
  CHANGESET_RELEASE_BRANCH,
  isChangesetsReleasePr,
  newestVerdictBodies
} from '@harness/workflow/tools/review-gate'
import {
  BODY_CHECKS_WORKFLOW_PATH,
  REVIEW_WORKFLOW_PATH
} from '@harness/kernel/gates/ring1-ci/workflows/managed-workflow-paths.js'
import { REVIEW_GATE_CHECK_RUN_NAME } from '@harness/workflow/tools/review-gate-check-name.js'
import { recordForgeWritten } from '@harness/workflow/tools/task-contract/forge/forge-write'
import { parseRulingMarker } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'
import { unconsumedSendBackOf } from '../review-gate-input'
import { markerComments } from '../driver/developer-dispatch.js'
import { PRINCIPAL_TEST_PLAN_WAIT_CHECK_RUN_NAME } from '../principal-test-plan-wait-check-name.js'
import { evaluateTestPlanGate } from '@harness/workflow/checks/test-plan-gate'
import { readLiveRecord } from '@harness/workflow/tools/task-contract/live-record'
import type { BatchTask } from './batch-record'
import { describeHostPause, type HostPause, readHostPause } from './host-pause'
import { createMergeWaitNotice, defaultMergeWaitNoticeDeps, type MergeWaitNotice } from './merge-wait-notice'
import {
  FAILED_WORKFLOW_CONCLUSIONS,
  isSkippedForDraft,
  latestMechanicalWorkflowRuns,
  mayBeSkippedForDraft,
  type RestWorkflowRun
} from '../driver/gate-reading.js'
import { type PrComment, readTaskPrFacts, sanitizeForgeText, type TaskPrFacts } from './pr-facts'

/**
 * The batch's merge step: whether a published task's pull request may be merged now, and the merge itself.
 *
 * The decision is a pure function of one reading of the pull request. The step around it reads factory mode
 * and the named required check from the default branch's configuration, reads the pull request, decides, and
 * merges only when factory mode is on and every condition holds. A reading that cannot be made or a state that is not yet settled is a wait
 * for the next tick, never a merge.
 */

/** One check run on the head, as the merge judgement reads it. */
export type MergeCheckRun = {
  name: string
  /** Whether the code host requires this check for this pull request. */
  required: boolean
  /** The check run's status word, upper case: `QUEUED`, `IN_PROGRESS`, `COMPLETED` and the others. */
  status: string
  /** The conclusion word, upper case, or `null` while it has none. */
  conclusion: string | null
  /** How many steps the check run ran. */
  stepCount: number
  /** The check suite the run belongs to, matched to a workflow run's own suite. */
  checkSuiteId: number | null
  startedAt: string | null
  /** Set on a skipped check whose workflow could not have skipped it for the draft. */
  noNewRun?: true
  /** When a skipped check's workflow run was created, where the run list names it. */
  runCreatedAt?: string
}

/** One commit status on the head, as the merge judgement reads it. */
export type MergeCommitStatus = {
  context: string
  required: boolean
  /** `SUCCESS`, `PENDING`, `EXPECTED`, `ERROR` or `FAILURE`. */
  state: string
}

/** The head's check runs and commit statuses with the code host's own required flag on each, from one paginated rollup read. */
export type MergeChecks = {
  /** The commit the rollup was read for. */
  head: string | null
  /** The pull request's own base branch, where the read names it. */
  baseRef?: string
  runs: MergeCheckRun[]
  statuses: MergeCommitStatus[]
  /** The newest change to ready of the pull request; absent when it never was a draft made ready. */
  readyForReview?: { at: string } | 'unreadable'
  /** Runs set aside: of a replaced workflow run, with a current result that cannot be told. */
  untold?: MergeCheckRun[]
}

/** The checks and statuses the base branch requires, by name; `unreadable` with why they could not be told. */
export type BranchRequiredChecks = { names: string[] } | { unreadable: string }

/** What one read of a task's pull request says. */
export type MergeReading = {
  number: number
  /** Whether the pull request is a draft, which this step never merges. */
  isDraft?: boolean
  /** The pull request's head branch. */
  branch: string
  /** The pull request's own base branch. */
  baseRef?: string
  author: string | null
  /** The head the forge's pull request view reports; it can lag a push. */
  head: string | null
  /** The forge's mergeable word: `MERGEABLE`, `CONFLICTING` or `UNKNOWN`. */
  mergeable: string
  /** The forge's merge state word: `CLEAN`, `DIRTY`, `BLOCKED`, `UNSTABLE`, `BEHIND`, `HAS_HOOKS` or `UNKNOWN`. */
  mergeState: string
  /** The checks and the newest verdicts, each bound to `head`. */
  facts: TaskPrFacts
  /** The head's checks and commit statuses with whether the code host requires each; the merge judges checks from this, not from `facts.ci`. */
  checks: MergeChecks
  /** The head's workflow runs; `null` when they could not be read. */
  workflowRuns: RestWorkflowRun[] | null
  /** A Principal send-back ruling the posted approvals do not yet bind. */
  unconsumedSendBack: boolean
  /** A Principal ruling of any kind posted after the newest approval of either review role. */
  rulingAfterPublication: boolean
  /** The pull request's description, read for the open items it shows. */
  body?: string
}

/** The required check the default branch's configuration names; `null` when it names none; `unreadable` with why. */
export type RequiredCheckReading = RequiredCiPolicy | null | { unreadable: string }

export type MergeInput = {
  reading: MergeReading
  /** The head the run published: the tip of the task's branch on the remote. */
  publishedHead: string
  expectedBranch: string
  factoryMode: boolean
  requiredCheck: RequiredCheckReading
  /** What the pull request's base branch requires, reported on the head or not. */
  branchChecks: BranchRequiredChecks
  /** Whether this is the changesets release pull request. */
  isReleasePr: boolean
  /** The present time, in milliseconds. */
  now: number
  /** The workflow files the default branch's configuration lists as advisory. */
  advisoryWorkflows?: readonly string[]
}

/**
 * What a run that ended with its pull request open still has to do on it, as one reading of that pull request says:
 * work `left`, naming it; `none`, when a run would only wait; or `unknown`, when the reading cannot tell yet.
 */
export type RunWork = { kind: 'left'; reason: string } | { kind: 'none' } | { kind: 'unknown' }

/** Commit statuses the code host does not require that were failing or in error; the decision let them through and names each. */
export type MergeWarnings = { warnings?: string[] }

/**
 * What the notice to a person needs beside a wait's reasons, from the same reading. A wait carries it only with factory
 * mode on, both reviews and the review gate approving `head`, and no work of the run's own left.
 */
export type MergeWaitFacts = {
  head: string
  /** A check or a workflow run on the head has not finished, or a required check has not reported. */
  unfinished: boolean
  /** Something of the reading could not be told yet, so its reasons may pass by the next one. */
  unsettled?: true
}

type MergeWaiting = {
  kind: 'waiting'
  reasons: string[]
  checksGreen?: true
  work?: RunWork
  notice?: MergeWaitFacts
} & MergeWarnings

export type RiskyTouch = { name: string; file: string; person: string }
type CheckedBase = { ref: string; oid: string }
/** The default-branch configuration an inspection read: its blob, and whether it listed any part. */
type ReadPolicy = { revision: string; listed: boolean }
const CHANGED_FILES_UNREADABLE = 'the changed files of the published head could not be read; read again next tick'
type ReadyToMerge = {
  kind: 'ready_to_merge'
  head: string
  riskyTouches?: RiskyTouch[]
  /** Why the personal file holds the merge, with factory mode on for the team. */
  personalHold?: string
} & MergeWarnings

export type MergeDecision =
  | ({ kind: 'merge'; head: string; checkedBase?: CheckedBase; policy?: ReadPolicy } & MergeWarnings)
  | ReadyToMerge
  | (MergeWaiting & { rerunId?: number })
  | { kind: 'never'; reason: string }

const PASSING_CONCLUSIONS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])

/** Whether the run's own check suite holds a run of its name that provably started later. */
function isSuperseded(run: MergeCheckRun, runs: readonly MergeCheckRun[]): boolean {
  if (run.checkSuiteId === null) return false
  return runs.some(
    (other) =>
      other.checkSuiteId === run.checkSuiteId &&
      other.name === run.name &&
      Date.parse(other.startedAt ?? '') > Date.parse(run.startedAt ?? '')
  )
}

/**
 * The newest run per check name by start time, ties and unreadable times keeping the first seen, as the shared fact
 * reader does. A run superseded within its own suite is left out first, so it never wins through a third run whose
 * start cannot be read.
 */
function newestRunPerName(runs: readonly MergeCheckRun[]): MergeCheckRun[] {
  const latest = new Map<string, MergeCheckRun>()
  for (const run of runs.filter((candidate) => !isSuperseded(candidate, runs))) {
    const seen = latest.get(run.name)
    if (seen === undefined) {
      latest.set(run.name, run)
      continue
    }
    const at = Date.parse(run.startedAt ?? '')
    const seenAt = Date.parse(seen.startedAt ?? '')
    if (Number.isFinite(at) && Number.isFinite(seenAt)) {
      if (at > seenAt) latest.set(run.name, run)
    } else if (passed(seen) && !passed(run)) {
      // Start times that cannot be compared never let a passing run hide a run that did not pass.
      latest.set(run.name, run)
    }
  }
  return [...latest.values()]
}

function passed(run: MergeCheckRun): boolean {
  return run.status === 'COMPLETED' && run.conclusion !== null && PASSING_CONCLUSIONS.has(run.conclusion)
}

/** A check the merge tolerates though it did not pass: not required, and still queued or running, or cancelled without a step run. */
function toleratedWhileNotPassing(run: MergeCheckRun): boolean {
  if (run.required) return false
  if (run.status !== 'COMPLETED') return true
  return run.conclusion === 'CANCELLED' && run.stepCount === 0
}

/** Whether a check was skipped while the pull request was a draft, so that its new run is still to come. */
function awaitsNewRun(checks: MergeChecks, run: MergeCheckRun): boolean {
  if (run.conclusion !== 'SKIPPED' || run.noNewRun || checks.readyForReview === undefined) return false
  return checks.readyForReview === 'unreadable' || isSkippedForDraft(run, checks.readyForReview.at)
}

/**
 * Why the head's checks do not allow a merge; empty when they do. Every check and commit status the code host requires
 * must have completed passing. A check it does not require may be not passing only while queued or running, or when
 * cancelled without a step run; a commit status it does not require never blocks. A failed workflow run blocks,
 * unless it has a check on the head and every non-passing check of it is tolerated, matched by check suite. A check
 * skipped while the pull request was a draft has not passed, required or not: its new run must pass.
 */
export function mergeChecksBlockers(
  checks: MergeChecks,
  workflowRuns: readonly RestWorkflowRun[] | null,
  publishedHead: string,
  ambiguousChecks?: ReadonlySet<string>
): string[] {
  const blockers: string[] = []
  if (checks.head !== publishedHead) {
    blockers.push(`the checks were read for head ${checks.head ?? 'none'}, not the published head ${publishedHead}`)
  }
  const runs = newestRunPerName(checks.runs)
  if (runs.length === 0) blockers.push('no check run is reported on the head')
  const skippedForDraft = new Set(checks.runs.filter((run) => awaitsNewRun(checks, run)).map((run) => run.name))
  for (const run of runs) {
    if (ambiguousChecks?.has(run.name)) continue
    if (awaitsNewRun(checks, run)) {
      blockers.push(
        checks.readyForReview === 'unreadable'
          ? `check ${run.name} is skipped and the moment of the change to ready could not be read; read again next tick`
          : `check ${run.name} was skipped while the pull request was a draft; waiting for its new run`
      )
      continue
    }
    // The new run of such a check is never tolerated while it has not passed.
    if (passed(run) || (!skippedForDraft.has(run.name) && toleratedWhileNotPassing(run))) continue
    const state = run.status === 'COMPLETED' ? `completed ${run.conclusion ?? 'without a conclusion'}` : run.status
    blockers.push(`${run.required ? 'required ' : ''}check ${run.name} is ${state.toLowerCase()}`)
  }
  for (const status of checks.statuses) {
    if (status.state === 'SUCCESS' || !status.required) continue
    blockers.push(`required commit status ${status.context} is ${status.state.toLowerCase()}`)
  }
  if (workflowRuns === null) {
    blockers.push('the workflow runs on the head could not be read; read again next tick')
    return blockers
  }
  for (const run of latestMechanicalWorkflowRuns(workflowRuns)) {
    if (run.status !== 'completed' || run.conclusion === null || !FAILED_WORKFLOW_CONCLUSIONS.includes(run.conclusion))
      continue
    const own =
      typeof run.check_suite_id === 'number' ? runs.filter((check) => check.checkSuiteId === run.check_suite_id) : []
    const excused = own.length > 0 && own.every((check) => passed(check) || toleratedWhileNotPassing(check))
    if (!excused) blockers.push(`workflow run ${run.name ?? run.id} ended ${run.conclusion}`)
  }
  return blockers
}

const FAILING_CHECK_CONCLUSIONS = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED'])

/**
 * How the named required check stands on `head`: `success`, or the word for why it does not count (`missing`,
 * `queued`, `running`, `skipped`, `neutral`, `cancelled`, `failed`, or the code host's own conclusion). Only the
 * check of that name in the check suite of the newest run of the named workflow counts: another workflow may have a
 * check of the same name, and an older run of this one may still be green. A success while that run has not completed
 * reads `queued` or `running`, since a re-run keeps its suite.
 */
export function namedCheckState(
  checks: MergeChecks,
  workflowRuns: readonly RestWorkflowRun[],
  head: string,
  required: RequiredCiPolicy
): string {
  if (checks.head !== head) return 'missing'
  const startedAt = (run: RestWorkflowRun): number => Date.parse(run.run_started_at ?? run.created_at ?? '') || 0
  const untold = new Set(checks.untold?.filter((run) => run.name === required.check).map((run) => run.checkSuiteId))
  const newest = workflowRuns
    .filter((run) => run.path === required.workflow && !untold.has(run.check_suite_id ?? null))
    .sort((a, b) => startedAt(b) - startedAt(a) || Number(b.id) - Number(a.id))[0]
  if (newest === undefined || typeof newest.check_suite_id !== 'number') return 'missing'
  const [check] = newestRunPerName(
    checks.runs.filter((run) => run.name === required.check && run.checkSuiteId === newest.check_suite_id)
  )
  if (check === undefined) return 'missing'
  if (check.status !== 'COMPLETED') return check.status === 'IN_PROGRESS' ? 'running' : 'queued'
  if (check.conclusion !== 'SUCCESS') {
    if (check.conclusion === null) return 'completed without a conclusion'
    return FAILING_CHECK_CONCLUSIONS.has(check.conclusion) ? 'failed' : check.conclusion.toLowerCase()
  }
  if (newest.status !== 'completed') return newest.status === 'in_progress' ? 'running' : 'queued'
  return 'success'
}

/**
 * Why the named required check does not allow a merge, whether or not the code host requires it; empty when it
 * succeeded or none is named. It stays out of `mergeChecksBlockers`, so a missing check is never work for the run.
 */
function requiredCheckBlockers({ reading, publishedHead, requiredCheck }: MergeInput): string[] {
  if (requiredCheck === null) return []
  if ('unreadable' in requiredCheck) {
    return [
      `the required check could not be read from the default branch's configuration (${requiredCheck.unreadable}); read again next tick`
    ]
  }
  const state =
    reading.workflowRuns === null
      ? 'unknown'
      : namedCheckState(reading.checks, reading.workflowRuns, publishedHead, requiredCheck)
  if (state === 'success') return []
  return [`the required check ${requiredCheck.check} of ${requiredCheck.workflow} is ${state}`]
}

/**
 * The names among `required` that no check run and no commit status of the head carries. The code host's own answer
 * marks only what was reported, so an absent check is seen from the branch's list alone. A run set aside was reported.
 */
export function unreportedRequiredChecks(
  required: readonly string[],
  { runs, statuses, untold = [] }: MergeChecks
): string[] {
  const reported = new Set([...[...runs, ...untold].map((run) => run.name), ...statuses.map((s) => s.context)])
  return required.filter((name) => !reported.has(name))
}

/**
 * Why the base branch's list does not allow a merge; empty when every name on it has reported. Like the named check's
 * reasons it stays out of `mergeChecksBlockers`, so a missing check is never work for the run.
 */
function branchCheckBlockers({ reading, branchChecks }: MergeInput): string[] {
  if ('unreadable' in branchChecks) {
    return [
      `the base branch's list of required checks could not be read (${branchChecks.unreadable}); read again next tick`
    ]
  }
  return unreportedRequiredChecks(branchChecks.names, reading.checks).map(
    (name) => `the base branch requires ${name}, which has not reported on the head`
  )
}

/** How long after the newest workflow run was created a check may still be about to report. */
const LATE_CHECK_WAIT_MS = 2 * 60_000

const PASSING_RUN_CONCLUSIONS = new Set(['success', 'neutral', 'skipped'])

/**
 * Whether the code host requires no check and no commit status on the head, as in a repository without a branch rule.
 * A run set aside still says what the code host requires.
 */
export function noCheckRequired({ runs, statuses, untold = [] }: MergeChecks): boolean {
  return ![...runs, ...untold, ...statuses].some((item) => item.required)
}

/**
 * The newest check run of each name and the newest run of each workflow, less what is unfinished in an advisory
 * workflow. A check belongs to a workflow by its check suite.
 */
export function waitedFor({
  reading,
  advisoryWorkflows = []
}: {
  reading: { checks: MergeChecks; workflowRuns: readonly RestWorkflowRun[] | null }
  advisoryWorkflows?: readonly string[]
}): {
  checks: MergeCheckRun[]
  workflowRuns: RestWorkflowRun[]
} {
  const all = reading.workflowRuns ?? []
  const isAdvisory = (run: RestWorkflowRun): boolean => Boolean(run.path) && advisoryWorkflows.includes(run.path ?? '')
  const advisorySuites = new Set(all.filter(isAdvisory).map((run) => run.check_suite_id))
  return {
    checks: newestRunPerName(reading.checks.runs).filter(
      (check) => check.status === 'COMPLETED' || check.checkSuiteId === null || !advisorySuites.has(check.checkSuiteId)
    ),
    workflowRuns: latestMechanicalWorkflowRuns(all).filter((run) => run.status === 'completed' || !isAdvisory(run))
  }
}

/**
 * Why a head with no required check does not allow a merge: everything reported must have finished and passed, and
 * the newest workflow run must be old enough for a late check to have reported. Empty as soon as one check or status
 * is required. Like the named check's reasons it stays out of `mergeChecksBlockers`, so it is never work for the run.
 */
function noCheckRequiredBlockers(input: MergeInput): string[] {
  const { reading, now } = input
  if (!noCheckRequired(reading.checks)) return []
  const counted = waitedFor(input)
  const blockers: string[] = []
  for (const run of counted.checks) {
    if (passed(run)) continue
    const state = run.status === 'COMPLETED' ? `completed ${run.conclusion ?? 'without a conclusion'}` : run.status
    blockers.push(`check ${run.name} is ${state.toLowerCase()}`)
  }
  for (const status of reading.checks.statuses) {
    if (status.state !== 'SUCCESS') blockers.push(`commit status ${status.context} is ${status.state.toLowerCase()}`)
  }
  for (const run of counted.workflowRuns) {
    const name = run.name ?? run.id
    if (run.status !== 'completed') blockers.push(`workflow run ${name} is ${run.status}`)
    else if (run.conclusion === null || !PASSING_RUN_CONCLUSIONS.has(run.conclusion))
      blockers.push(`workflow run ${name} ended ${run.conclusion ?? 'without a conclusion'}`)
  }
  // Every run counts here, Vinaya's own included: any of them shows that the head's workflows have only just started.
  const created = (reading.workflowRuns ?? []).map((run) => Date.parse(run.created_at ?? ''))
  if (created.some((at) => !Number.isFinite(at))) {
    blockers.push('the creation time of a workflow run on the head could not be read; read again next tick')
  } else if (created.some((at) => now - at < LATE_CHECK_WAIT_MS)) {
    blockers.push(
      'the newest workflow run on the head was created less than two minutes ago; waiting for checks that report late'
    )
  }
  return blockers
}

/** The commit statuses the code host does not require that are failing or in error, each named as a warning. */
export function mergeCommitStatusWarnings(checks: MergeChecks): string[] {
  return checks.statuses
    .filter((status) => !status.required && (status.state === 'FAILURE' || status.state === 'ERROR'))
    .map((status) => `commit status ${status.context} is ${status.state.toLowerCase()} and not required`)
}

/** The body's text as one log line holds it: no control character reaches a terminal. */
function printable(text: string): string {
  return text.replace(/\p{Cc}/gu, ' ').trim()
}

/**
 * The open items the pull request's body shows, read with the parsers the merge check uses: each unticked
 * `[principal]` item due before merge, each unticked `[live]` line, and each `[live]` line recorded only at a head
 * other than `head`, named with both heads.
 */
function openBodyItems(body: string, branch: string, head: string): string[] {
  const record = readLiveRecord(body)
  const current = new Set(record.filter((entry) => entry.head === head).map((entry) => entry.command))
  // The one line an ambiguous record reads as names no command and no head, so it is never stale.
  const stale = record.filter((entry) => entry.command !== '' && !current.has(entry.command))
  const staleLines = new Set(stale.map((entry) => entry.line))
  const unticked = evaluateTestPlanGate(body, branch)
    .messages.map((message) => message.trim())
    .filter((line) => /^[-*]\s+\[\s\]/.test(line) && !staleLines.has(line))
    .map((line) => line.replace(/^[-*]\s+\[\s\]\s*/, '').replaceAll('**', ''))
  return [
    ...unticked.map((item) => `unticked ${item}`),
    ...stale.map(
      (entry) => `[live] \`${entry.command}\` was recorded at head ${entry.head}, not the current head ${head}`
    )
  ].map(printable)
}

/** The checks' blockers, with the red Principal wait naming what the pull request's body still holds open. */
function namingOpenItems(blockers: string[], reading: MergeReading, head: string): string[] {
  const wait = blockers.findIndex((blocker) =>
    blocker.includes(`check ${PRINCIPAL_TEST_PLAN_WAIT_CHECK_RUN_NAME} is completed `)
  )
  if (wait === -1) return blockers
  const items = openBodyItems(reading.body ?? '', reading.branch, head)
  if (items.length === 0) return blockers
  return blockers.map((blocker, at) => (at === wait ? `${blocker} (open: ${items.join(', ')})` : blocker))
}

function sameWorkflow(a: RestWorkflowRun, b: RestWorkflowRun): boolean {
  return (
    (Boolean(a.path) && a.path === b.path) || (typeof a.workflow_id === 'number' && a.workflow_id === b.workflow_id)
  )
}

/** The code host counts the highest run ID, regardless of when an attempt began. */
function newestWorkflowRunsById(runs: readonly RestWorkflowRun[]): RestWorkflowRun[] {
  return runs.filter((run) => !runs.some((other) => Number(other.id) > Number(run.id) && sameWorkflow(run, other)))
}

function checksBySuite(runs: readonly MergeCheckRun[]): Map<number, MergeCheckRun[]> {
  const suites = new Map<number, MergeCheckRun[]>()
  for (const run of runs) {
    if (run.checkSuiteId === null) continue
    const suite = suites.get(run.checkSuiteId)
    if (suite) suite.push(run)
    else suites.set(run.checkSuiteId, [run])
  }
  return suites
}

type AmbiguousChecks = {
  /** Names with no known current result in a suite the code host may still count. */
  names: ReadonlySet<string>
  /** The runs with no known current result in the suite of a replaced workflow run. */
  untold: ReadonlySet<MergeCheckRun>
}

/**
 * Reruns retain their suite. When the runs of one name that nothing there provably follows disagree, the data cannot
 * tell which is current. In the suite of a workflow run that a higher run ID replaced, that says nothing of the check.
 */
function ambiguousChecksOf(
  checks: readonly MergeCheckRun[],
  workflowRuns: readonly RestWorkflowRun[] | null
): AmbiguousChecks {
  const newest = new Set(newestWorkflowRunsById(workflowRuns ?? []))
  const replaced = new Set((workflowRuns ?? []).filter((run) => !newest.has(run)).map((run) => run.check_suite_id))
  const result = (run: MergeCheckRun): string => (passed(run) ? 'passed' : `${run.status} ${run.conclusion}`)
  const names = new Set<string>()
  const untold = new Set<MergeCheckRun>()
  for (const [id, suite] of checksBySuite(checks)) {
    const possible = suite.filter((run) => !isSuperseded(run, suite))
    for (const name of new Set(possible.map((run) => run.name))) {
      if (new Set(possible.filter((run) => run.name === name).map(result)).size < 2) continue
      if (!replaced.has(id)) names.add(name)
      else for (const run of suite) if (run.name === name) untold.add(run)
    }
  }
  return { names, untold }
}

/** The reading both judgements use: without the results of replaced workflow runs that cannot be told. */
function withoutUntold(reading: MergeReading): MergeReading {
  const { untold } = ambiguousChecksOf(reading.checks.runs, reading.workflowRuns)
  if (untold.size === 0) return reading
  const checks = {
    ...reading.checks,
    runs: reading.checks.runs.filter((run) => !untold.has(run)),
    untold: [...untold]
  }
  const gateSuites = new Set(
    reading.workflowRuns?.filter((run) => run.path === REVIEW_WORKFLOW_PATH).map((run) => run.check_suite_id)
  )
  const isGate = (run: MergeCheckRun): boolean =>
    run.name === REVIEW_GATE_CHECK_RUN_NAME && gateSuites.has(run.checkSuiteId)
  if (reading.facts.gate === 'green' || !checks.untold.some(isGate)) return { ...reading, checks }
  // The gate's word was read with the runs set aside: read it again from the others.
  const [gate] = newestRunPerName(checks.runs.filter(isGate))
  const word = gate === undefined ? null : passed(gate) ? 'green' : gate.status === 'COMPLETED' ? 'red' : 'running'
  return { ...reading, checks, facts: { ...reading.facts, gate: word } }
}

/** Name checks in the workflow runs that can explain the block, falling back to other suites when needed. */
function blockedReasons(
  checks: MergeChecks,
  workflowRuns: readonly RestWorkflowRun[] | null,
  ambiguousNames: ReadonlySet<string>
): string[] {
  const judged = new Map(newestRunPerName(checks.runs).map((run) => [run.name, run.checkSuiteId]))
  const newest = new Set(newestWorkflowRunsById(workflowRuns ?? []))
  const bySuite = checksBySuite(checks.runs)
  const current: string[] = []
  const other: string[] = []
  const currentChecks = [
    ...[...bySuite.values()].flatMap(newestRunPerName),
    ...checks.runs.filter((check) => check.checkSuiteId === null)
  ]
  for (const run of currentChecks) {
    if (!run.required || passed(run) || ambiguousNames.has(run.name)) continue
    const state = run.status === 'COMPLETED' ? (run.conclusion ?? 'completed without a conclusion') : run.status
    const owner =
      run.checkSuiteId === null ? undefined : workflowRuns?.find((w) => w.check_suite_id === run.checkSuiteId)
    const where = owner === undefined ? '' : `, workflow run ${owner.id}`
    if (owner && (owner.path || typeof owner.workflow_id === 'number') && newest.has(owner)) {
      current.push(`required check ${run.name} is ${state.toLowerCase()} in newest workflow run ${owner.id}`)
    } else if (run.checkSuiteId !== judged.get(run.name)) {
      other.push(
        `required check ${run.name} also has a run in another check suite that is ${state.toLowerCase()}${where}`
      )
    } else if (owner !== undefined) {
      other.push(`required check ${run.name} is ${state.toLowerCase()} in workflow run ${owner.id}`)
    }
  }
  const seen = current.length > 0 ? current : other
  // Sorted, so the order the code host lists the runs in never changes the reason.
  return [...new Set(seen)].sort()
}

/** The conditions themselves, without diagnostics about the host's merge state. */
function mergeConditions(input: MergeInput, ambiguousChecks?: ReadonlySet<string>): string[] {
  const { reading, publishedHead, expectedBranch } = input
  const blockers: string[] = []
  if (reading.branch !== expectedBranch)
    blockers.push(`the pull request head branch is ${reading.branch}, not ${expectedBranch}`)
  if (reading.isDraft === true) blockers.push('the pull request is a draft, which is never merged')
  if (reading.head !== publishedHead) {
    blockers.push(`the pull request reports head ${reading.head ?? 'none'}, not the published head ${publishedHead}`)
  }
  if (reading.mergeable === 'UNKNOWN' || reading.mergeState === 'UNKNOWN') {
    blockers.push('the code host has not settled whether it is mergeable; read again next tick')
  } else if (
    reading.mergeable !== 'MERGEABLE' ||
    (reading.mergeState !== 'CLEAN' && reading.mergeState !== 'UNSTABLE')
  ) {
    blockers.push(
      `the code host reports ${reading.mergeable} and ${reading.mergeState}, not MERGEABLE and CLEAN or UNSTABLE`
    )
  }
  blockers.push(...mergeChecksBlockers(reading.checks, reading.workflowRuns, publishedHead, ambiguousChecks))
  const required = input.requiredCheck
  if (required === null || 'unreadable' in required || !ambiguousChecks?.has(required.check)) {
    blockers.push(...requiredCheckBlockers(input))
  }
  blockers.push(...branchCheckBlockers(input))
  blockers.push(...noCheckRequiredBlockers(input).filter((reason) => !blockers.includes(reason)))
  if (reading.facts.gate !== 'green' && !ambiguousChecks?.has(REVIEW_GATE_CHECK_RUN_NAME)) {
    blockers.push(`the review gate on the head is ${reading.facts.gate ?? 'absent'}`)
  }
  if (reading.facts.codeReview !== 'APPROVE') {
    blockers.push(`no code review approval on the head (${reading.facts.codeReview ?? 'none'})`)
  }
  if (reading.facts.security !== 'PASS')
    blockers.push(`no security review pass on the head (${reading.facts.security ?? 'none'})`)
  if (reading.unconsumedSendBack) blockers.push('a send-back ruling is not consumed yet')
  if (reading.rulingAfterPublication) blockers.push('a Principal ruling is newer than the publication')
  return blockers
}

/** Why a pull request is not mergeable yet, in the order the conditions are listed; empty when every condition holds. */
export function mergeBlockers(input: MergeInput): string[] {
  const { reading, publishedHead } = input
  if (
    !(
      reading.mergeable === 'MERGEABLE' &&
      reading.mergeState === 'BLOCKED' &&
      reading.head === publishedHead &&
      reading.checks.head === publishedHead
    )
  )
    return namingOpenItems(mergeConditions(input), reading, publishedHead)
  const { names } = ambiguousChecksOf(reading.checks.runs, reading.workflowRuns)
  const blockers = mergeConditions(input, names)
  const reasons = blockedReasons(reading.checks, reading.workflowRuns, names)
  if (names.size > 0) blockers.push('the current result of a check could not be determined')
  if (reasons.length === 0 && blockers.length === 1) {
    blockers.push("no check explains the block; a person has to look at the repository's rules")
  }
  blockers.push(...reasons)
  return namingOpenItems(blockers, reading, publishedHead)
}

/** Change only the cancelled answers that this attempt could replace. */
function withPassingRun(reading: MergeReading, owner: RestWorkflowRun, runs: RestWorkflowRun[]): MergeReading {
  const isCancelledCheck = (check: MergeCheckRun): boolean =>
    check.checkSuiteId === owner.check_suite_id && check.status === 'COMPLETED' && check.conclusion === 'CANCELLED'
  // The fact reader selects the gate from its own workflow before it dedupes by start time.
  const gateSuites = new Set(runs.filter((run) => run.path === REVIEW_WORKFLOW_PATH).map((run) => run.check_suite_id))
  const [gate] = newestRunPerName(
    reading.checks.runs.filter(
      (check) =>
        check.name === REVIEW_GATE_CHECK_RUN_NAME && check.checkSuiteId !== null && gateSuites.has(check.checkSuiteId)
    )
  )
  return {
    ...reading,
    checks: {
      ...reading.checks,
      runs: reading.checks.runs.map((check) => (isCancelledCheck(check) ? { ...check, conclusion: 'SUCCESS' } : check))
    },
    workflowRuns: runs.map((run) => (run === owner ? { ...run, conclusion: 'success' } : run)),
    facts:
      gate && reading.facts.gate === 'red' && isCancelledCheck(gate)
        ? { ...reading.facts, gate: 'green' }
        : reading.facts
  }
}

type CancelledRunRecovery = { id: number; canRerun: boolean; notice?: MergeWaitFacts }

/** A later-started retry of an older run can hide a required check in the run the host counts. */
function newestRunsHaveOtherHolds(
  candidate: RestWorkflowRun,
  input: MergeInput,
  requiredBySuite: ReadonlyMap<number, MergeCheckRun[]>,
  newest: readonly RestWorkflowRun[],
  runs: readonly RestWorkflowRun[]
): boolean {
  return newest.some((run) => {
    const required = requiredBySuite.get(run.check_suite_id ?? -1) ?? []
    const reported = new Set(required.map((check) => check.name))
    // A workflow can fail before it creates jobs. A required check in an older suite cannot stand in for it.
    const missingRequired = runs.some(
      (older) =>
        older !== run &&
        sameWorkflow(run, older) &&
        // A run set aside still shows that the workflow has the job.
        [
          ...(requiredBySuite.get(older.check_suite_id ?? -1) ?? []),
          ...(input.reading.checks.untold ?? []).filter(
            (check) => check.required && check.checkSuiteId === older.check_suite_id
          )
        ].some((check) => !reported.has(check.name))
    )
    const configured = input.requiredCheck
    const missingConfigured =
      configured !== null &&
      !('unreadable' in configured) &&
      run.path === configured.workflow &&
      namedCheckState(input.reading.checks, [run], input.publishedHead, configured) === 'missing'
    if (run !== candidate && (missingRequired || missingConfigured)) return true
    return required.some(
      (check) =>
        !passed(check) &&
        // More than one cancelled workflow may need recovery. Recover those one at a time.
        !(
          run.status === 'completed' &&
          run.conclusion === 'cancelled' &&
          check.status === 'COMPLETED' &&
          check.conclusion === 'CANCELLED'
        )
    )
  })
}

/** Every run that could belong to this workflow must be identifiable, finished and no newer. */
function canRerunNewest(owner: RestWorkflowRun, runs: readonly RestWorkflowRun[]): boolean {
  return !runs.some((run) => {
    if (run === owner) return false
    const sameId = typeof owner.workflow_id === 'number' && run.workflow_id === owner.workflow_id
    if (!run.path) return sameId || run.workflow_id == null || owner.workflow_id == null
    if (!sameWorkflow(owner, run)) return false
    return run.status !== 'completed' || Number(run.id) > Number(owner.id)
  })
}

/** Test whether passing one cancelled run would leave only the code host's merge state in the way. */
function cancelledRunRecovery(input: MergeInput): CancelledRunRecovery | undefined {
  const { reading, publishedHead } = input
  const runs = reading.workflowRuns
  if (
    reading.mergeable !== 'MERGEABLE' ||
    reading.mergeState !== 'BLOCKED' ||
    reading.facts.head !== publishedHead ||
    runs === null
  )
    return undefined

  if (ambiguousChecksOf(reading.checks.runs, runs).names.size > 0) return undefined
  const requiredBySuite = checksBySuite(reading.checks.runs.filter((check) => check.required))
  for (const [id, suite] of requiredBySuite) requiredBySuite.set(id, newestRunPerName(suite))
  const newest = newestWorkflowRunsById(runs).sort((a, b) => Number(b.id) - Number(a.id))
  let blocked: CancelledRunRecovery | undefined
  for (const run of newest) {
    if (
      !run.path ||
      run.status !== 'completed' ||
      run.conclusion !== 'cancelled' ||
      typeof run.check_suite_id !== 'number' ||
      !requiredBySuite
        .get(run.check_suite_id)
        ?.some((check) => check.status === 'COMPLETED' && check.conclusion === 'CANCELLED')
    )
      continue
    if (newestRunsHaveOtherHolds(run, input, requiredBySuite, newest, runs)) continue
    const configured = input.requiredCheck
    // Missing only: a configured check that another run of the workflow reports as anything else still holds.
    const ownConfiguredJobMissing =
      configured !== null &&
      !('unreadable' in configured) &&
      run.path === configured.workflow &&
      !reading.checks.runs.some(
        (check) => check.checkSuiteId === run.check_suite_id && check.name === configured.check
      ) &&
      namedCheckState(reading.checks, runs, publishedHead, configured) === 'missing'
    const passing = {
      ...input,
      reading: withPassingRun(reading, run, runs),
      requiredCheck: ownConfiguredJobMissing ? null : configured,
      // The rerun is often what creates a check the branch requires, and it merges nothing.
      branchChecks: { names: [] }
    }
    if (mergeConditions(passing).length !== 1) continue
    const attempt = run.run_attempt
    const knownAttempt = typeof attempt === 'number' && Number.isInteger(attempt) && attempt >= 1
    const settled = canRerunNewest(run, runs)
    const canRerun = input.factoryMode && knownAttempt && attempt < 3 && settled
    const notice =
      knownAttempt && settled
        ? waitFactsOf({ ...passing, branchChecks: input.branchChecks }, { kind: 'none' })
        : undefined
    const recovery = { id: run.id, canRerun, ...(notice ? { notice } : {}) }
    if (canRerun) return recovery
    blocked ??= recovery
  }
  return blocked
}

/** How a run's work reads when the head's checks are red. */
export const RED_CHECKS_WORK = 'the checks on the head are red'

/**
 * Why the head's checks are red the way the runner's own watch reads it: every run on the head has completed and one
 * failed. A check of the body-checks workflow never counts, and a check the merge tolerates is not red. `null` while
 * a run is still going, when no check is reported, or when none failed.
 */
function redChecksReason(reading: MergeReading, publishedHead: string): string | null {
  const workflowRuns = reading.workflowRuns ?? []
  const bodySuites = new Set(
    workflowRuns
      .filter((run) => run.path === BODY_CHECKS_WORKFLOW_PATH && typeof run.check_suite_id === 'number')
      .map((run) => run.check_suite_id)
  )
  // A check still awaiting its new run after a draft is a wait, never red: the finished run is not started again.
  const runs = reading.checks.runs.filter(
    (run) => !awaitsNewRun(reading.checks, run) && (run.checkSuiteId === null || !bodySuites.has(run.checkSuiteId))
  )
  if (runs.length === 0) return null
  const running =
    runs.some((run) => run.status !== 'COMPLETED') ||
    reading.checks.statuses.some(
      (status) => status.required && (status.state === 'PENDING' || status.state === 'EXPECTED')
    ) ||
    latestMechanicalWorkflowRuns(workflowRuns).some((run) => run.status !== 'completed')
  if (running) return null
  const blockers = mergeChecksBlockers({ ...reading.checks, runs }, workflowRuns, publishedHead)
  return blockers.length > 0 ? blockers.join('; ') : null
}

/**
 * What a run that ended with its pull request open still has to do on it, from the same reading the decision judges.
 * The review comes before the checks: a review not finished is work even while checks run. A reading that does not
 * describe the published head, or cannot be completed, says `unknown`, and so does a ruling newer than the approvals.
 */
export function runWorkOf({ reading, publishedHead, expectedBranch }: MergeInput): RunWork {
  const left = (reason: string): RunWork => ({ kind: 'left', reason })
  if (
    reading.branch !== expectedBranch ||
    reading.head !== publishedHead ||
    reading.facts.head !== publishedHead ||
    reading.checks.head !== publishedHead
  )
    return { kind: 'unknown' }
  const { facts } = reading
  if (facts.gate !== 'green' || facts.codeReview !== 'APPROVE' || facts.security !== 'PASS')
    return left('a review of the head is not finished')
  if (reading.unconsumedSendBack) return left('a send-back ruling has no answer')
  if (reading.rulingAfterPublication) return { kind: 'unknown' }
  if (reading.mergeable === 'CONFLICTING') return left('the pull request conflicts with the default branch')
  if (reading.workflowRuns === null) return { kind: 'unknown' }
  const red = redChecksReason(reading, publishedHead)
  if (red !== null) return left(`${RED_CHECKS_WORK}: ${red}`)
  return reading.mergeable === 'UNKNOWN' || reading.mergeState === 'UNKNOWN' ? { kind: 'unknown' } : { kind: 'none' }
}

/** Whether something on the head is still to finish or to report. */
function headUnfinished(input: MergeInput): boolean {
  const { reading, publishedHead, requiredCheck } = input
  const { checks } = reading
  const workflowRuns = reading.workflowRuns ?? []
  // With no check required, every pending status counts, and an advisory workflow's unfinished work does not.
  const nothingRequired = noCheckRequired(checks)
  const counted = nothingRequired
    ? waitedFor(input)
    : { checks: checks.runs, workflowRuns: latestMechanicalWorkflowRuns(workflowRuns) }
  if (checks.runs.length === 0) return true
  const { branchChecks } = input
  if ('names' in branchChecks && unreportedRequiredChecks(branchChecks.names, checks).length > 0) return true
  if (counted.checks.some((run) => run.status !== 'COMPLETED')) return true
  if (newestRunPerName(checks.runs).some((run) => awaitsNewRun(checks, run))) return true
  if (
    checks.statuses.some(
      (status) => (nothingRequired || status.required) && ['PENDING', 'EXPECTED'].includes(status.state)
    )
  )
    return true
  if (counted.workflowRuns.some((run) => run.status !== 'completed')) return true
  if (requiredCheck === null || 'unreadable' in requiredCheck) return false
  return ['missing', 'queued', 'running'].includes(namedCheckState(checks, workflowRuns, publishedHead, requiredCheck))
}

/** The facts for the notice to a person; `undefined` whenever nobody is to be told. */
function waitFactsOf(input: MergeInput, work: RunWork): MergeWaitFacts | undefined {
  const { reading, publishedHead } = input
  const { facts } = reading
  if (!input.factoryMode || work.kind === 'left' || reading.workflowRuns === null) return undefined
  if (reading.head !== publishedHead || facts.head !== publishedHead) return undefined
  if (facts.gate !== 'green' || facts.codeReview !== 'APPROVE' || facts.security !== 'PASS') return undefined
  const unsettled =
    reading.mergeable === 'UNKNOWN' ||
    reading.mergeState === 'UNKNOWN' ||
    reading.checks.readyForReview === 'unreadable' ||
    (input.requiredCheck !== null && 'unreadable' in input.requiredCheck) ||
    'unreadable' in input.branchChecks
  return { head: publishedHead, unfinished: headUnfinished(input), ...(unsettled ? { unsettled } : {}) }
}

/** The merge decision. The release pull request is never merged; factory mode off shows a clean task as ready to merge. */
export function decideMerge(read: MergeInput): MergeDecision {
  const input = { ...read, reading: withoutUntold(read.reading) }
  if (input.isReleasePr)
    return { kind: 'never', reason: 'the changesets release pull request is never merged by a batch' }
  const blockers = mergeBlockers(input)
  // With no check required a failing status holds the merge, so none is named as let through.
  const warnings = noCheckRequired(input.reading.checks) ? [] : mergeCommitStatusWarnings(input.reading.checks)
  const carried = warnings.length > 0 ? { warnings } : {}
  if (blockers.length > 0) {
    const work = runWorkOf(input)
    const recovery = cancelledRunRecovery(input)
    const notice = waitFactsOf(input, work) ?? recovery?.notice
    const rerun = recovery?.canRerun ? { rerunId: recovery.id } : {}
    return { kind: 'waiting', reasons: blockers, work, ...(notice ? { notice } : {}), ...carried, ...rerun }
  }
  return { kind: input.factoryMode ? 'merge' : 'ready_to_merge', head: input.publishedHead, ...carried }
}

// --- reading the pull request ---------------------------------------------------

/** The ruling kinds that only resume, continue or answer the run: they change neither what the approvals judged nor whether the task should merge. */
const OPERATIONAL_RULING_KINDS: readonly string[] = ['rerun', 'continue', 'answer']

/**
 * Whether a Principal ruling comment follows the newest approval comment of either review role. Comments are in posting order.
 * A ruling of kind `rerun`, `continue` or `answer` does not count; every other kind, and an untyped or malformed marker, does.
 */
export function rulingFollowsPublication(comments: readonly PrComment[], principals: readonly string[]): boolean {
  const verified = comments.filter((comment) => isPrincipal(comment.author, principals as string[]))
  const posted = newestVerdictBodies(comments, principals)
  const indexOf = (body: string | null): number => (body === null ? -1 : verified.map((c) => c.body).lastIndexOf(body))
  const publication = Math.max(indexOf(posted.reviewer), indexOf(posted.security))
  const ruling = verified
    .map((c) => {
      const marker = parseRulingMarker(c.body.split('\n')[0] ?? '')
      return marker !== null && !OPERATIONAL_RULING_KINDS.includes(marker.kind)
    })
    .lastIndexOf(true)
  return ruling > publication
}

/** The first fetch of a repository's history takes far longer than any other read. */
const FETCH_TIMEOUT_MS = 2 * 60_000

/**
 * One bare repository for each remote and filter, outside every worktree and kept while this process runs: only the
 * first fetch brings the whole history, a later one only what is new.
 */
const ownDiffRepos = new Map<string, string>()
process.on('exit', () => {
  for (const dir of ownDiffRepos.values()) rmSync(dir, { recursive: true, force: true })
})

/** Compare only objects fetched from the pinned repository, never the checkout's. */
function readOwnDiff<T>(
  remoteUrl: string,
  baseRef: string,
  head: string,
  blobs: boolean,
  read: (git: (args: string[], input?: Buffer) => Buffer, baseOid: string, mergeBase: string) => T
): T | null {
  const key = `${blobs ? 'blobs' : 'trees'} ${remoteUrl}`
  let cwd = ownDiffRepos.get(key)
  let fetched = false
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  const git = (args: string[], input?: Buffer, timeout = READ_TIMEOUT_MS) =>
    execFileSync(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=!gh auth git-credential', ...args],
      {
        cwd,
        env: {
          ...env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_NO_REPLACE_OBJECTS: '1',
          GIT_ALLOW_PROTOCOL: 'https:file'
        },
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        input,
        maxBuffer: READ_MAX_BUFFER,
        timeout
      }
    )
  const branch = `refs/heads/${baseRef}`
  const base = 'refs/vinaya/base'
  try {
    if (!/^[a-f0-9]{40}$/i.test(head)) return null
    if (cwd === undefined || !existsSync(join(cwd, 'HEAD'))) {
      cwd = mkdtempSync(join(tmpdir(), 'vinaya-merge-paths-'))
      ownDiffRepos.set(key, cwd)
      git(['init', '--bare', '--template=', '--quiet'])
    }
    git(['check-ref-format', branch])
    git(
      [
        'fetch',
        '--quiet',
        '--no-auto-maintenance',
        '--no-tags',
        '--no-write-fetch-head',
        ...(blobs ? [] : ['--filter=blob:none']),
        '--',
        remoteUrl,
        `+${branch}:${base}`,
        head
      ],
      undefined,
      FETCH_TIMEOUT_MS
    )
    fetched = true
    const baseOid = git(['rev-parse', '--verify', base]).toString().trim()
    const bases = git(['merge-base', '--all', baseOid, head]).toString().trim().split('\n')
    if (bases.length !== 1 || !bases[0]) return null
    return read(git, baseOid, bases[0])
  } catch {
    return null
  } finally {
    // A fetch that was stopped can leave a lock behind: the next read starts from an empty repository.
    if (!fetched && cwd !== undefined) {
      ownDiffRepos.delete(key)
      rmSync(cwd, { recursive: true, force: true })
    }
  }
}

/** Read the same own diff as the patch comparison, retaining old paths of moves and deletions. */
export function readChangedFiles(
  remoteUrl: string,
  baseRef: string,
  head: string
): { baseOid: string; files: string[] } | null {
  return readOwnDiff(remoteUrl, baseRef, head, false, (git, baseOid, mergeBase) => {
    const diff = git([
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      '--no-relative',
      '--ignore-submodules=none',
      mergeBase,
      head,
      '--'
    ])
    const files = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(diff).split('\0').filter(Boolean)
    return { baseOid, files }
  })
}

function riskyTouchesOf(list: readonly RiskyChange[], files: readonly string[]): RiskyTouch[] {
  const configChanged = files.includes('vinaya.config.json')
  return list.flatMap(({ name, paths, person }) => {
    const matchers = paths.map(riskyPathMatcher)
    const file = configChanged ? 'vinaya.config.json' : files.find((path) => matchers.some((matches) => matches(path)))
    return file === undefined ? [] : [{ name, file, person }]
  })
}

type PrView = {
  number?: number
  headRefName?: string
  baseRefName?: string
  headRefOid?: string | null
  mergeable?: string
  mergeStateStatus?: string
  author?: { login?: string } | null
  body?: string | null
  isDraft?: boolean
}

const PR_FIELDS =
  'number,headRefName,baseRefName,headRefOid,mergeable,mergeStateStatus,author,statusCheckRollup,comments,body,isDraft'
const READ_TIMEOUT_MS = 20_000
const READ_MAX_BUFFER = 64 * 1024 * 1024

/** One `gh pr view` of the pull request: the checks, verdicts and rulings through the shared fact reader. `null` when it cannot be read. */
export function readMergeReading(
  repo: BatchScope['repo'],
  pr: number,
  principals: readonly string[],
  fetchPayload: (pr: number) => string = (number) =>
    execFileSync('gh', ['pr', 'view', String(number), '--repo', `${repo.owner}/${repo.repo}`, '--json', PR_FIELDS], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: READ_MAX_BUFFER,
      timeout: READ_TIMEOUT_MS
    }).trim(),
  fetchRuns: (head: string) => RestWorkflowRun[] | null = (head) => fetchWorkflowRuns(repo, head),
  fetchChecks: (pr: number) => MergeChecks | null = (number) => fetchMergeChecks(repo, number),
  ownPatchId?: (baseRef: string, sha: string) => string | null,
  fetchWorkflowText: (head: string, path: string) => string | null = (head, path) => readWorkflowText(repo, head, path),
  fromCheckout: () => boolean = () => false
): MergeReading | null {
  let raw = ''
  let workflowRuns: RestWorkflowRun[] | null = null
  // With no listed part, a carried verdict is read as it always was: from the controller's checkout, where a commit
  // already there still counts when its fetch fails. A list asks for the pinned repository's own objects only.
  function ownPatchIdAgainstOrigin(baseRef: string, sha: string): string | null {
    if (fromCheckout()) {
      const base = `origin/${baseRef}`
      return ownPatchIdAt(base, sha, { fetch: (rev) => fetchFromOrigin(rev === base ? baseRef : rev) })
    }
    return readOwnDiff(`https://github.com/${repo.owner}/${repo.repo}.git`, baseRef, sha, true, (git, _, mergeBase) => {
      const diff = git(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', mergeBase, sha, '--'])
      return git(['patch-id', '--stable'], diff).toString().trim().split(/\s+/)[0] || null
    })
  }
  // The verdicts bind to the head the review gate's way: the exact head, or an equal own patch against the pull
  // request's base. The base branch name comes from the same payload; a payload that names none reads no patch.
  // Each head's identity is read once per reading: both verdict roles ask for the same heads.
  const patchIds = new Map<string, string | null>()
  const patchIdOf = (sha: string): string | null => {
    if (patchIds.has(sha)) return patchIds.get(sha) ?? null
    let baseRef: unknown
    try {
      baseRef = (JSON.parse(raw) as PrView).baseRefName
    } catch {
      return null
    }
    const id =
      typeof baseRef === 'string' && baseRef !== '' ? (ownPatchId ?? ownPatchIdAgainstOrigin)(baseRef, sha) : null
    patchIds.set(sha, id)
    return id
  }
  const read = readTaskPrFacts(
    pr,
    principals,
    (number) => {
      raw = fetchPayload(number)
      return raw
    },
    (head) => {
      workflowRuns = head === null ? null : fetchRuns(head)
      return workflowRuns
    },
    patchIdOf
  )
  if (read === null) return null
  const checks = fetchChecks(pr)
  if (checks === null) return null
  let view: PrView
  try {
    view = JSON.parse(raw) as PrView
  } catch {
    return null
  }
  const comments = markerComments(raw)
  const posted = newestVerdictBodies(comments, principals)
  return {
    number: pr,
    branch: view.headRefName ?? '',
    ...(typeof view.baseRefName === 'string' && view.baseRefName !== '' ? { baseRef: view.baseRefName } : {}),
    author: view.author?.login ?? null,
    head: view.headRefOid ?? null,
    mergeable: view.mergeable ?? 'UNKNOWN',
    mergeState: view.mergeStateStatus ?? 'UNKNOWN',
    ...(view.isDraft === true ? { isDraft: true } : {}),
    facts: read.facts,
    checks: markChecksWithNoNewRun(checks, workflowRuns, fetchWorkflowText),
    workflowRuns: workflowRuns as RestWorkflowRun[] | null,
    unconsumedSendBack: unconsumedSendBackOf(comments, principals, pr, posted) !== null,
    rulingAfterPublication: rulingFollowsPublication(comments, principals),
    body: view.body ?? ''
  }
}

/**
 * Marks each skipped check, of a pull request once a draft, with its workflow run's creation time, and as owing no new
 * run when its workflow could not have skipped it for the draft. A workflow file that cannot be read is not marked so,
 * and its check is waited for.
 */
function markChecksWithNoNewRun(
  checks: MergeChecks,
  workflowRuns: readonly RestWorkflowRun[] | null,
  fetchWorkflowText: (head: string, path: string) => string | null
): MergeChecks {
  const head = checks.head
  if (checks.readyForReview === undefined || head === null) return checks
  const waits = new Map<string, boolean>()
  const waitedFor = (path: string): boolean => {
    let known = waits.get(path)
    if (known === undefined) {
      const text = fetchWorkflowText(head, path)
      known = text === null || mayBeSkippedForDraft(text)
      waits.set(path, known)
    }
    return known
  }
  return {
    ...checks,
    runs: checks.runs.map((run) => {
      if (run.conclusion !== 'SKIPPED' || run.checkSuiteId === null) return run
      const owner = workflowRuns?.find((w) => w.check_suite_id === run.checkSuiteId)
      if (!owner) return run
      const dated = owner.created_at ? { ...run, runCreatedAt: owner.created_at } : run
      return owner.path && !waitedFor(owner.path) ? { ...dated, noNewRun: true as const } : dated
    })
  }
}

function readWorkflowText(repo: BatchScope['repo'], head: string, path: string): string | null {
  try {
    const content = execFileSync(
      'gh',
      ['api', `repos/${repo.owner}/${repo.repo}/contents/${path}?ref=${head}`, '--jq', '.content'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: READ_MAX_BUFFER, timeout: READ_TIMEOUT_MS }
    )
    return content.trim() === '' ? null : Buffer.from(content, 'base64').toString('utf8')
  } catch {
    return null
  }
}

const CHECKS_QUERY = `query($owner: String!, $repo: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      baseRefName
      timelineItems(last: 1, itemTypes: [READY_FOR_REVIEW_EVENT]) { nodes { ... on ReadyForReviewEvent { createdAt } } }
      commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          __typename
          ... on CheckRun { name status conclusion startedAt isRequired(pullRequestNumber: $pr) steps(first: 1) { totalCount } checkSuite { databaseId } }
          ... on StatusContext { context state isRequired(pullRequestNumber: $pr) }
        }
      } } } } }
    }
  }
}`

/** More pages than this is a read this step does not trust: it waits. */
const MAX_CHECK_PAGES = 10

type RollupPage = {
  data?: {
    repository?: {
      pullRequest?: {
        baseRefName?: unknown
        timelineItems?: { nodes?: { createdAt?: unknown }[] }
        commits?: {
          nodes?: {
            commit?: {
              oid?: unknown
              statusCheckRollup?: {
                contexts?: {
                  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
                  nodes?: unknown[]
                }
              } | null
            }
          }[]
        }
      } | null
    } | null
  }
}

/** The change to ready the query's timeline holds; `unreadable` when the answer carries none that can be read. */
function readyForReviewOf(timeline: { nodes?: { createdAt?: unknown }[] } | undefined): {
  readyForReview?: MergeChecks['readyForReview']
} {
  if (!Array.isArray(timeline?.nodes)) return { readyForReview: 'unreadable' }
  const newest = timeline.nodes.at(-1)
  if (newest === undefined) return {}
  return { readyForReview: typeof newest.createdAt === 'string' ? { at: newest.createdAt } : 'unreadable' }
}

/** One check node of the rollup as a check run, or `null` when a field the judgement needs is missing or of the wrong kind. */
function parseCheckNode(node: Record<string, unknown>): MergeCheckRun | null {
  const steps = node.steps as { totalCount?: unknown } | null | undefined
  const suite = node.checkSuite as { databaseId?: unknown } | null | undefined
  const { name, status, isRequired, conclusion, startedAt } = node
  if (
    typeof name !== 'string' ||
    typeof status !== 'string' ||
    typeof isRequired !== 'boolean' ||
    typeof steps?.totalCount !== 'number' ||
    !(conclusion === null || typeof conclusion === 'string') ||
    !(startedAt === null || typeof startedAt === 'string')
  )
    return null
  return {
    name,
    required: isRequired,
    status: status.toUpperCase(),
    conclusion: conclusion === null ? null : conclusion.toUpperCase(),
    stepCount: steps.totalCount,
    checkSuiteId: typeof suite?.databaseId === 'number' ? suite.databaseId : null,
    startedAt
  }
}

/**
 * The head's check runs and commit statuses with the code host's required flag for this pull request, read page by
 * page. `null` when any page cannot be read or parsed, or more pages remain than this step reads.
 */
export function fetchMergeChecks(
  repo: BatchScope['repo'],
  pr: number,
  readPage: (args: string[]) => string = (args) =>
    execFileSync('gh', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: READ_MAX_BUFFER,
      timeout: READ_TIMEOUT_MS
    })
): MergeChecks | null {
  if (!Number.isInteger(pr) || pr <= 0) return null
  try {
    let after: string | null = null
    const runs: MergeCheckRun[] = []
    const statuses: MergeCommitStatus[] = []
    for (let page = 0; page < MAX_CHECK_PAGES; page++) {
      const args = ['api', 'graphql', '-f', `query=${CHECKS_QUERY}`, '-f', `owner=${repo.owner}`]
      args.push('-f', `repo=${repo.repo}`, '-F', `pr=${pr}`)
      if (after !== null) args.push('-f', `after=${after}`)
      const parsed = JSON.parse(readPage(args)) as RollupPage
      const commit = parsed.data?.repository?.pullRequest?.commits?.nodes?.[0]?.commit
      if (!commit || typeof commit.oid !== 'string') return null
      const oid = commit.oid
      const ready = readyForReviewOf(parsed.data?.repository?.pullRequest?.timelineItems)
      const baseRefName = parsed.data?.repository?.pullRequest?.baseRefName
      const base = typeof baseRefName === 'string' && baseRefName !== '' ? { baseRef: baseRefName } : {}
      const read = (): MergeChecks => ({ head: oid, runs, statuses, ...base, ...ready })
      const contexts = commit.statusCheckRollup?.contexts
      if (!contexts) return read()
      for (const raw of contexts.nodes ?? []) {
        if (raw === null || typeof raw !== 'object') return null
        const node = raw as Record<string, unknown>
        if (node.__typename === 'CheckRun') {
          const run = parseCheckNode(node)
          if (run === null) return null
          runs.push(run)
        } else if (node.__typename === 'StatusContext') {
          const { context, state, isRequired } = node
          if (typeof context !== 'string' || typeof state !== 'string' || typeof isRequired !== 'boolean') return null
          statuses.push({ context, required: isRequired, state: state.toUpperCase() })
        } else {
          return null
        }
      }
      if (contexts.pageInfo?.hasNextPage !== true) return read()
      if (!contexts.pageInfo.endCursor) return null
      after = contexts.pageInfo.endCursor
    }
    return null
  } catch {
    return null
  }
}

export function fetchWorkflowRuns(
  repo: BatchScope['repo'],
  head: string,
  read: (args: string[]) => string = (args) =>
    execFileSync('gh', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: READ_MAX_BUFFER,
      timeout: READ_TIMEOUT_MS
    })
): RestWorkflowRun[] | null {
  if (!/^[0-9a-f]{40}$/i.test(head)) return null
  try {
    const out = read([
      'api',
      `repos/${repo.owner}/${repo.repo}/actions/runs?head_sha=${head}&per_page=100`,
      '--paginate',
      '--jq',
      '.workflow_runs[] | {id, name, path, workflow_id, check_suite_id, status, conclusion, created_at, run_started_at, run_attempt}'
    ])
    return out
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line))
  } catch {
    return null
  }
}

// --- what the base branch requires ---------------------------------------------------

/**
 * One answer of the code host about a branch; `null` when it says the repository's plan cannot require anything, a
 * private repository without a paid plan. Throws on every other refusal.
 */
function readBranchAnswer(args: string[]): string | null {
  try {
    return execFileSync('gh', ['api', '--hostname', 'github.com', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
      maxBuffer: READ_MAX_BUFFER,
      timeout: READ_TIMEOUT_MS
    })
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
    if (classifyBranchProtectionError(stderr) === 'plan-required') return null
    throw new Error(stderr.split('\n')[0] || (error instanceof Error ? error.message : String(error)))
  }
}

type BranchRecord = {
  protected?: unknown
  protection?: { required_status_checks?: { contexts?: unknown[]; checks?: { context?: unknown }[] } }
}

/**
 * The names `baseRef` requires, joined from both kinds of rule the code host keeps: rulesets, every page of the rules
 * address, and classic protection, in the branch's own record. Neither read needs administrator rights.
 */
export function readBranchRequiredChecks(repo: BatchScope['repo'], baseRef: string | undefined): BranchRequiredChecks {
  if (!baseRef) return { unreadable: "the pull request's base branch could not be told" }
  const slug = `repos/${repo.owner}/${repo.repo}`
  const branch = baseRef.split('/').map(encodeURIComponent).join('/')
  try {
    const rules = readBranchAnswer([
      `${slug}/rules/branches/${branch}?per_page=100`,
      '--paginate',
      '--jq',
      '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context | @json'
    ])
    const names: unknown[] = (rules ?? '')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line))
    const answer = readBranchAnswer([`${slug}/branches/${branch}`])
    if (answer !== null) {
      const record = JSON.parse(answer) as BranchRecord
      if (typeof record.protected !== 'boolean') throw new Error("the branch's record could not be understood")
      const classic = record.protection?.required_status_checks
      names.push(...(classic?.contexts ?? []), ...(classic?.checks ?? []).map((check) => check.context))
    }
    if (!names.every((name): name is string => typeof name === 'string')) {
      throw new Error('a required check without a name was listed')
    }
    return { names: [...new Set(names)] }
  } catch (error) {
    return { unreadable: error instanceof Error ? error.message : String(error) }
  }
}

// --- the merge ---------------------------------------------------------------------

const execFileAsync = promisify(execFile)

/** Squash-merges the pull request, naming the head so the code host refuses a head that moved after the read. */
export async function mergePullRequest(repo: BatchScope['repo'], pr: number, head: string): Promise<void> {
  await execFileAsync(
    'gh',
    ['pr', 'merge', String(pr), '--repo', `${repo.owner}/${repo.repo}`, '--squash', '--match-head-commit', head],
    { timeout: READ_TIMEOUT_MS }
  )
}

/** Rerun the whole workflow at its original head. */
export async function rerunWorkflow(
  repo: BatchScope['repo'],
  id: number,
  run: (args: string[], options: { timeout: number }) => Promise<unknown> = (args, options) =>
    execFileAsync('gh', args, options)
): Promise<void> {
  await run(['run', 'rerun', String(id), '--repo', `${repo.owner}/${repo.repo}`], { timeout: READ_TIMEOUT_MS })
}

export type MergeStepOutcome =
  | ({ kind: 'merged'; head: string; recordError?: string } & MergeWarnings)
  | ReadyToMerge
  | MergeWaiting
  | { kind: 'never'; reason: string }
  | { kind: 'refused'; message: string }

export type MergeStepDeps = {
  repo: BatchScope['repo']
  /** The pause of this computer, read right before a merge or rerun. */
  hostPause?: () => HostPause | null
  /** Factory mode from the default branch's configuration. Off when the read fails. */
  readFactoryMode: () => boolean
  /** Why the personal file held factory mode off at the last `readFactoryMode`, or `null`. */
  readPersonalHold?: () => string | null
  /** The required check the default branch's configuration names, or `null`. Throws when it cannot be read. */
  readRequiredCheck: () => RequiredCiPolicy | null
  /** What the pull request's base branch requires, by name. */
  readBranchRequiredChecks: (baseRef: string | undefined) => BranchRequiredChecks
  /** The advisory workflow files of the default branch's configuration; none when absent or when the read fails. */
  readAdvisoryWorkflows?: () => readonly string[]
  /** Read from the same default-branch configuration as the named check. */
  readRiskyChanges?: () => readonly RiskyChange[]
  readChangedFiles?: (baseRef: string, head: string) => { baseOid: string; files: readonly string[] } | null
  readPrBase?: (pr: number) => CheckedBase | null
  readPolicyRevision?: () => string | undefined
  readMergeBinding?: (pr: number) => { policy: string; listed: boolean; base: CheckedBase | null } | null
  /** The present time, in milliseconds. */
  now?: () => number
  readPrincipals: () => readonly string[]
  readReading: (pr: number, principals: readonly string[], fromCheckout?: () => boolean) => MergeReading | null
  readPublishedHead: (branch: string) => string | null
  /** Reads the workflow list again after the other rerun checks, immediately before the final pause check. */
  readWorkflowRuns?: (head: string) => RestWorkflowRun[] | null
  /** Whether the branch and author name the changesets release pull request. */
  isReleasePr: (branch: string, author: string | null) => boolean
  merge: (pr: number, head: string) => Promise<void>
  rerun?: (id: number) => Promise<void>
  /** Records one merge as a forge write. */
  recordWrite: (write: { action: string; target: string }) => void
  /** Tells a person of an approved change that does not merge; handed every outcome of the step. Absent: nobody is told. */
  notice?: MergeWaitNotice
}

/** The default branch's configuration, and the pull request's base branch with that branch's present tip. */
const MERGE_BINDING_QUERY =
  'query($owner:String!,$repo:String!,$pr:Int!){repository(owner:$owner,name:$repo){object(expression:"HEAD:vinaya.config.json"){oid ... on Blob{text}} pullRequest(number:$pr){baseRefName baseRef{target{oid}}}}}'

/** Whether this configuration text lists any part. A text that cannot be read may list one. */
function listsParts(text: string | undefined): boolean {
  try {
    const list: unknown = JSON.parse(text ?? '').riskyChanges
    return list !== undefined && !(Array.isArray(list) && list.length === 0)
  } catch {
    return true
  }
}

export function defaultMergeStepDeps(
  repo: BatchScope['repo'],
  trustAnchor?: TrustAnchorFetcher,
  personalFolder?: string,
  /** The switch the merge step merges under; `vinaya vibe ship` passes its own. */
  readSetting: typeof readFactoryModeSetting = readFactoryModeSetting
): MergeStepDeps {
  const slug = `${repo.owner}/${repo.repo}`
  const api = (path: string, query: string): string =>
    execFileSync('gh', ['api', '--hostname', 'github.com', `repos/${slug}/${path}`, '--jq', query], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
      timeout: READ_TIMEOUT_MS
    }).trim()
  const probe = resolveCiTrustAnchorProbeRef() !== null
  const configPath = 'contents/vinaya.config.json'
  const fetchConfig = trustAnchor ?? (probe ? fetchDefaultTrustAnchorConfig : () => api(configPath, '.content'))
  type ConfigRead = (ReturnType<typeof readDefaultBranch> & { revision?: string }) | { error: unknown }
  const readConfig = (): ConfigRead => {
    try {
      if (trustAnchor || probe) return readDefaultBranch(loadTrustAnchorConfigStrict, fetchConfig)
      let revision: string | undefined
      const read = readDefaultBranch(loadTrustAnchorConfigStrict, () => {
        const [oid, content] = api(configPath, '[.sha, (.content | gsub("\\n"; ""))] | @tsv').split('\t')
        if (!oid || !/^[a-f0-9]{40}$/i.test(oid) || !content)
          throw new Error('could not identify the default-branch configuration')
        revision = oid
        return content
      })
      return { ...read, ...(revision === undefined ? {} : { revision }) }
    } catch (error) {
      return { error }
    }
  }
  // The named check releases the configuration held for this inspection.
  let held: ConfigRead | null = null
  // One read of the policy revision and of the base branch's live tip: the pull request's own `base.sha` can lag
  // the branch, so it says nothing about what the changed files were compared against.
  const readBinding = (pr: number): { policy: string | null; listed: boolean; base: CheckedBase | null } | null => {
    try {
      const raw = execFileSync(
        'gh',
        [
          'api',
          '--hostname',
          'github.com',
          'graphql',
          '-f',
          `query=${MERGE_BINDING_QUERY}`,
          '-f',
          `owner=${repo.owner}`,
          '-f',
          `repo=${repo.repo}`,
          '-F',
          `pr=${pr}`
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: process.env, timeout: READ_TIMEOUT_MS }
      )
      const { data, errors } = JSON.parse(raw) as {
        errors?: unknown
        data?: {
          repository?: {
            object?: { oid?: string; text?: string } | null
            pullRequest?: { baseRefName?: string; baseRef?: { target?: { oid?: string } } | null } | null
          }
        }
      }
      if (errors || !data?.repository) return null
      const sha = (value: string | undefined) => (value && /^[a-f0-9]{40}$/i.test(value) ? value : null)
      const ref = data.repository.pullRequest?.baseRefName
      const oid = sha(data.repository.pullRequest?.baseRef?.target?.oid)
      return {
        policy: sha(data.repository.object?.oid),
        listed: listsParts(data.repository.object?.text),
        base: ref && oid ? { ref, oid } : null
      }
    } catch {
      return null
    }
  }
  let personalHold: string | null = null
  return {
    repo,
    readFactoryMode: () => {
      held = readConfig()
      personalHold = null
      if (!('config' in held)) return false
      const setting = readSetting(held.config, personalFolder)
      personalHold = setting.personal ?? null
      return setting.on
    },
    readPersonalHold: () => personalHold,
    readRequiredCheck: () => {
      const read = held ?? readConfig()
      held = null
      return readTrustedRequiredCiPolicy(() => {
        if ('error' in read) throw read.error
        return read.settings
      })
    },
    readBranchRequiredChecks: (baseRef) => readBranchRequiredChecks(repo, baseRef),
    readAdvisoryWorkflows: () => {
      held ??= readConfig()
      return 'config' in held ? (held.config?.prePush?.advisoryWorkflows ?? []) : []
    },
    readRiskyChanges: () => {
      held ??= readConfig()
      return 'config' in held ? (held.config?.riskyChanges ?? []) : []
    },
    readChangedFiles: (base, head) => readChangedFiles(`https://github.com/${slug}.git`, base, head),
    readPrBase: (pr) => readBinding(pr)?.base ?? null,
    readPolicyRevision: () => (held && 'config' in held ? held.revision : undefined),
    readMergeBinding: (pr) => {
      const read = readBinding(pr)
      return read?.policy ? { policy: read.policy, listed: read.listed, base: read.base } : null
    },
    readPrincipals: () => resolveTrustedPrincipals(fetchConfig),
    readReading: (pr, principals, fromCheckout) =>
      readMergeReading(repo, pr, principals, undefined, undefined, undefined, undefined, undefined, fromCheckout),
    readPublishedHead: (branch) => {
      try {
        const oid = api(`git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, '.object.sha')
        return /^[a-f0-9]{40}$/i.test(oid) ? oid : null
      } catch {
        return null
      }
    },
    readWorkflowRuns: (head) => fetchWorkflowRuns(repo, head),
    // The release actor is resolved only for the release branch: resolving it is a network read.
    isReleasePr: (branch, author) =>
      branch === CHANGESET_RELEASE_BRANCH &&
      isChangesetsReleasePr(branch, author, resolveReleaseActor(loadTrustAnchorConfig(fetchConfig))),
    hostPause: () => readHostPause(),
    merge: (pr, head) => mergePullRequest(repo, pr, head),
    rerun: (id) => rerunWorkflow(repo, id),
    recordWrite: recordForgeWritten,
    notice: createMergeWaitNotice(defaultMergeWaitNoticeDeps(repo))
  }
}

type InspectionSeen = {
  principals?: readonly string[]
  readRisk?: () => RiskyTouch[] | null
  beforeOrdinaryNotice?: () => string | null
}

/**
 * What changed since the inspection read it. With no listed part then, only a configuration that now lists one
 * holds the merge, so a repository without the key reads as it always did.
 */
function bindingProblem(
  deps: MergeStepDeps,
  pr: number,
  policy: ReadPolicy | undefined,
  base?: CheckedBase
): string | null {
  const binding = policy === undefined ? undefined : deps.readMergeBinding?.(pr)
  if (policy !== undefined) {
    if (!binding && policy.listed)
      return 'the default-branch configuration revision could not be read; read again next tick'
    if (binding && binding.policy !== policy.revision && (policy.listed || binding.listed))
      return 'the default-branch configuration changed during inspection; read again next tick'
  }
  if (!base) return null
  const current = binding ? binding.base : deps.readPrBase?.(pr)
  if (!current) return 'the pull request base could not be read; read again next tick'
  return current.ref === base.ref && current.oid === base.oid
    ? null
    : 'the pull request base changed after the path comparison; read again next tick'
}

/** Read the current published head and decide whether it can merge, without writing to the forge. */
export function inspectMerge(
  deps: MergeStepDeps,
  tranche: string,
  task: Pick<BatchTask, 'id'>,
  pr: number,
  factoryMode: boolean | (() => boolean),
  expectedHeadBranch?: string,
  readWorkflowRuns?: MergeStepDeps['readWorkflowRuns'],
  observed?: InspectionSeen
): MergeDecision {
  const expectedBranch = expectedHeadBranch ?? `task/${tranche}/${task.id}`
  const principals = deps.readPrincipals()
  if (observed) observed.principals = principals
  // Asked only when the reading meets a carried verdict: factory mode off, or no listed part.
  const fromCheckout = () =>
    factoryMode === false ||
    (deps.readRiskyChanges?.() ?? []).length === 0 ||
    (typeof factoryMode === 'function' && !factoryMode())
  let reading = deps.readReading(pr, principals, fromCheckout)
  if (reading === null) {
    return {
      kind: 'waiting',
      reasons: ['the pull request could not be read; read again next tick'],
      work: { kind: 'unknown' }
    }
  }
  const isReleasePr = deps.isReleasePr(reading.branch, reading.author)
  const publishedHead = deps.readPublishedHead(expectedBranch)
  if (publishedHead === null && !isReleasePr) {
    return {
      kind: 'waiting',
      reasons: ['the published head could not be read from the remote; read again next tick'],
      work: { kind: 'unknown' }
    }
  }
  const factoryEnabled = typeof factoryMode === 'function' ? factoryMode() : factoryMode
  // Before the named check, which lets go of the configuration read.
  const advisoryWorkflows = deps.readAdvisoryWorkflows?.() ?? []
  const riskyChanges = factoryEnabled ? (deps.readRiskyChanges?.() ?? []) : []
  const revision = factoryEnabled ? deps.readPolicyRevision?.() : undefined
  const policy = revision === undefined ? undefined : { revision, listed: riskyChanges.length > 0 }
  if (observed && policy !== undefined) observed.beforeOrdinaryNotice = () => bindingProblem(deps, pr, policy)
  let requiredCheck: RequiredCheckReading
  try {
    requiredCheck = deps.readRequiredCheck()
  } catch (error) {
    requiredCheck = { unreadable: error instanceof Error ? error.message : String(error) }
  }
  if (readWorkflowRuns && factoryEnabled && publishedHead !== null && reading.head === publishedHead) {
    reading = { ...reading, workflowRuns: readWorkflowRuns(publishedHead) }
  }
  const input: MergeInput = {
    reading,
    publishedHead: publishedHead ?? '',
    expectedBranch,
    factoryMode: factoryEnabled,
    requiredCheck,
    branchChecks: deps.readBranchRequiredChecks(reading.baseRef),
    isReleasePr,
    now: (deps.now ?? Date.now)(),
    advisoryWorkflows
  }
  const chosen = decideMerge(input)
  const personalHold = chosen.kind === 'ready_to_merge' ? (deps.readPersonalHold?.() ?? null) : null
  const decision =
    chosen.kind === 'merge' && policy !== undefined
      ? { ...chosen, policy }
      : chosen.kind === 'ready_to_merge' && personalHold !== null
        ? { ...chosen, personalHold }
        : chosen
  if (riskyChanges.length > 0 && publishedHead !== null && reading.head === publishedHead) {
    const baseRef = reading.baseRef
    const changed = () => (baseRef === undefined ? null : (deps.readChangedFiles?.(baseRef, publishedHead) ?? null))
    if (decision.kind === 'merge') {
      const diff = changed()
      if (diff === null || baseRef === undefined) {
        return {
          kind: 'waiting',
          reasons: [CHANGED_FILES_UNREADABLE],
          checksGreen: true,
          work: { kind: 'none' },
          ...(decision.warnings ? { warnings: decision.warnings } : {})
        }
      }
      const riskyTouches = riskyTouchesOf(riskyChanges, diff.files)
      if (riskyTouches.length > 0) return { ...decision, kind: 'ready_to_merge', riskyTouches }
      return { ...decision, checkedBase: { ref: baseRef, oid: diff.baseOid } }
    }
    if (decision.kind === 'waiting' && decision.notice && observed) {
      observed.readRisk = () => {
        const diff = changed()
        if (diff === null || baseRef === undefined) return null
        observed.beforeOrdinaryNotice = () => bindingProblem(deps, pr, policy, { ref: baseRef, oid: diff.baseOid })
        return riskyTouchesOf(riskyChanges, diff.files)
      }
    }
  }
  return decision.kind === 'waiting' &&
    reading.head === publishedHead &&
    reading.facts.head === publishedHead &&
    mergeChecksBlockers(withoutUntold(reading).checks, reading.workflowRuns, publishedHead ?? '').length === 0 &&
    requiredCheckBlockers(input).length === 0 &&
    branchCheckBlockers({ ...input, reading: withoutUntold(reading) }).length === 0 &&
    noCheckRequiredBlockers({ ...input, reading: withoutUntold(reading) }).length === 0
    ? { ...decision, checksGreen: true }
    : decision
}

/** What the step saw beside its outcome, for the notice. */
type StepSeen = { factoryMode: boolean; refusedHead?: string; inspection: InspectionSeen }

/** One merge step for a published task whose pull request is open. Never throws: a failure is a refusal read again next tick. */
export async function stepMerge(
  deps: MergeStepDeps,
  tranche: string,
  task: Pick<BatchTask, 'id'> & Partial<Pick<BatchTask, 'issue'>>,
  pr: number,
  expectedHeadBranch?: string
): Promise<MergeStepOutcome> {
  const seen: StepSeen = { factoryMode: false, inspection: {} }
  const outcome = await mergeOnce(deps, tranche, task, pr, seen, expectedHeadBranch)
  // A notice can discover a failed path read while preparing to post about another wait.
  try {
    if (deps.notice) {
      const held = !seen.factoryMode || (outcome.kind !== 'merged' && (deps.hostPause?.() ?? null) !== null)
      const refused = seen.refusedHead === undefined ? {} : { refusedHead: seen.refusedHead }
      const result = deps.notice({
        task,
        pr,
        outcome,
        held,
        ...refused,
        ...seen.inspection,
        beforeOrdinaryNotice: () => seen.inspection.beforeOrdinaryNotice?.() ?? null
      })
      if (result && outcome.kind === 'waiting') {
        return {
          ...outcome,
          reasons: [
            ...outcome.reasons,
            result === 'changed_files_unreadable' ? CHANGED_FILES_UNREADABLE : result.reason
          ]
        }
      }
    }
  } catch (error) {
    process.stderr.write(
      `vinaya: pull request ${pr}: the merge notice failed: ${error instanceof Error ? error.message : String(error)}\n`
    )
  }
  return outcome
}

async function mergeOnce(
  deps: MergeStepDeps,
  tranche: string,
  task: Pick<BatchTask, 'id'>,
  pr: number,
  seen: StepSeen,
  expectedHeadBranch?: string
): Promise<MergeStepOutcome> {
  try {
    seen.factoryMode = deps.readFactoryMode()
    const decision = inspectMerge(
      deps,
      tranche,
      task,
      pr,
      seen.factoryMode,
      expectedHeadBranch,
      undefined,
      seen.inspection
    )
    if (decision.kind === 'waiting') {
      const { rerunId, ...waiting } = decision
      if (rerunId === undefined || !deps.rerun || !deps.readWorkflowRuns || (deps.hostPause?.() ?? null) !== null)
        return waiting
      // Reconfirm the same candidate on the current head and config before the write.
      let refreshed: MergeDecision
      const observed: InspectionSeen = {}
      try {
        refreshed = inspectMerge(
          deps,
          tranche,
          task,
          pr,
          () => {
            seen.factoryMode = deps.readFactoryMode()
            return seen.factoryMode
          },
          expectedHeadBranch,
          deps.readWorkflowRuns,
          observed
        )
      } catch {
        seen.factoryMode = false
        return waiting
      }
      if (refreshed.kind === 'ready_to_merge' && refreshed.riskyTouches) {
        seen.inspection = observed
        return refreshed
      }
      if (refreshed.kind !== 'waiting') return waiting
      seen.inspection = observed
      const { rerunId: confirmedId, ...current } = refreshed
      if (confirmedId !== rerunId || (deps.hostPause?.() ?? null) !== null) return current
      let reason: string
      try {
        await deps.rerun(rerunId)
        reason = `started workflow run ${rerunId} again`
      } catch {
        reason = `the code host refused to start workflow run ${rerunId} again`
      }
      return { ...current, reasons: [...current.reasons, reason] }
    }
    if (decision.kind !== 'merge') return decision
    const carried = decision.warnings === undefined ? {} : { warnings: decision.warnings }
    // Read after the inspection and again after any final forge read.
    const pause = deps.hostPause?.() ?? null
    if (pause !== null) {
      return {
        kind: 'waiting',
        reasons: [describeHostPause(pause)],
        checksGreen: true,
        work: { kind: 'none' },
        ...carried
      }
    }
    if (decision.checkedBase || decision.policy !== undefined) {
      const problem = bindingProblem(deps, pr, decision.policy, decision.checkedBase)
      const latePause = deps.hostPause?.() ?? null
      const reason = latePause !== null ? describeHostPause(latePause) : problem
      if (reason !== null)
        return { kind: 'waiting', reasons: [reason], checksGreen: true, work: { kind: 'none' }, ...carried }
    }
    try {
      await deps.merge(pr, decision.head)
    } catch (error) {
      seen.refusedHead = decision.head
      seen.inspection.beforeOrdinaryNotice = () => bindingProblem(deps, pr, decision.policy, decision.checkedBase)
      throw error
    }
    // The merge has landed: a failure to record it never turns the outcome back into a refusal.
    try {
      deps.recordWrite({ action: 'pr merge', target: `${deps.repo.owner}/${deps.repo.repo}#${pr}` })
    } catch (error) {
      return {
        kind: 'merged',
        head: decision.head,
        recordError: error instanceof Error ? error.message : String(error),
        ...carried
      }
    }
    return { kind: 'merged', head: decision.head, ...carried }
  } catch (error) {
    return { kind: 'refused', message: error instanceof Error ? error.message : String(error) }
  }
}

export function describeMergeOutcome(outcome: MergeStepOutcome): string {
  const line = describeOutcomeWithoutWarnings(outcome)
  const warnings = 'warnings' in outcome ? outcome.warnings : undefined
  return warnings !== undefined && warnings.length > 0 ? `${line}; warning: ${warnings.join('; ')}` : line
}

export function describePersonalWait(hold: string): string {
  return `${hold}, waiting for a person to merge`
}

export function describeRiskyWait(touches: readonly RiskyTouch[]): string {
  const plain = (text: string) => sanitizeForgeText(text, 500).replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
  return `waiting for a person to merge: ${touches
    .map(({ name, file, person }) => `${plain(name)} (${plain(file)}) — @${person}`)
    .join('; ')}`
}

function describeOutcomeWithoutWarnings(outcome: MergeStepOutcome): string {
  switch (outcome.kind) {
    case 'merged':
      return `merged at ${outcome.head}${outcome.recordError ? `; the forge write was not recorded: ${outcome.recordError}` : ''}`
    case 'ready_to_merge':
      if (outcome.riskyTouches) return `ready to merge: ${describeRiskyWait(outcome.riskyTouches)}`
      return outcome.personalHold !== undefined
        ? `ready to merge: ${describePersonalWait(outcome.personalHold)}`
        : 'ready to merge: factory mode is off, waiting for a person to merge'
    case 'waiting':
      return `not mergeable yet: ${outcome.reasons.join('; ')}`
    case 'never':
      return outcome.reason
    case 'refused':
      return `merge refused: ${outcome.message}`
  }
}
