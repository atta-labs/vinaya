import { assessRound } from '@harness/workflow/tools/dev-review-policy/assess-round'
import type { DevReviewLoopEventInput, PauseReason } from '@harness/workflow/tools/dev-review-policy/types'
import type { PauseCause } from '@harness/kernel/log/schema'
import type { ActionContext } from '@harness/kernel/loops/runtimes/engine/run-process'
import { runCli } from '@harness/kernel/gates/checks/run-checks'
import { ciResultReadEvent, failedTestsRerunEvent, prOpenedEvent, readyPushEvent } from '../flow-v2-events'
import {
  discardHeldVerdicts,
  readPreReviewTests,
  writePreReviewTests,
  writeRoundTestsSection
} from '../driver/reviewer-dispatch'
import {
  flakyRoundTestSummary,
  roundTestFailureOf,
  TESTS_FIRST_RED_HEADER
} from '@harness/workflow/executing/developer-prompt'
import { reviewOrderOf } from './review-order'
import { forgeRateLimitErrorOf } from '../driver/stop-decision'
import {
  checkPremiseAtHead,
  describeFailingCheckRun,
  fetchCiConclusion,
  fetchFailedCheckWorkflowRunIds,
  fetchFailingCheckRuns,
  fetchSettledCiConclusion
} from '../driver/gate-reading'
import {
  MAX_FAILURE_EXCERPT_CHARS,
  MAX_FAILURE_EXCERPT_TOTAL_CHARS,
  readFailedCheckExcerpt,
  readJobRedOnlyForSilentHost,
  checksShowSilentHost,
  renderFailureExcerpt,
  sanitizeForgeText
} from '../run-control/pr-facts'
import type { SelectionNote } from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests'
import {
  ENGINE_RUNS_DIRNAME,
  PROGRESS_SUMMARY_INTERVAL_MS,
  type ProgressMoment
} from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import { manifestDigest } from '@harness/workflow/executing/code-reviewer/review-result'
import {
  ADOPTER_TEST_RUNNER,
  isNativeRunCommand,
  readyTestCommand
} from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-test-runner'
import {
  isReadyCiCommand,
  readyCiPlanCommand,
  type ReadyTestsPolicy,
  type RequiredCiPolicy
} from '@harness/workflow/tools/pre-push-ready-policy'
import {
  agentCommandText,
  extractAgentCommandLines,
  resolveRunCommandTimeoutMs
} from '@harness/workflow/tools/pr-report/pr-report-engine'
import {
  filesNamedByLog,
  isTestFilePath,
  missingNamedTests,
  runNamedTest,
  testPlanFiles,
  type NamedTestLine,
  type NamedTestRun
} from './test-plan-carry'
import {
  type CiProgress,
  type ClassifiedFailure,
  createCiProgress,
  type RequiredCiRead,
  type RequiredCiView
} from './ci-recovery'
import { draftRerunsOf, draftRoundTests, type HeadWorkflows, promoteDraft } from './early-draft'
import { readUnpushedWorkDetail } from '../driver/unpushed-work'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { runGit } from './git-read-memo'

import {
  DEFAULT_READY_PUSH_TIMEOUT_MINUTES,
  DEFAULT_REVIEW_POLICY,
  type ReviewPolicy
} from '@harness/workflow/tools/task-contract/review-policy'
import { decideApprovalCarry, type PostedVerdictBodies } from '@harness/workflow/tools/review-gate'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict
} from '@harness/workflow/tools/task-contract/verdict-extraction'
import { ownPatchReader } from '@harness/kernel/connectors/git/patch-id'
import {
  fetchConflictingFiles,
  fetchMergeableState,
  parseMergeTreeConflictFiles,
  pollMergeableState,
  rerunFailedWorkflowJobs
} from '../driver/gate-reading'
import { findOpenPrForBranch } from '../driver/developer-dispatch'
import { boundedPushOutput, readPushHookStop } from '../driver/developer-defaults'
import { sanitizePublicPauseDetail } from '../driver/pause-resume'
import {
  BACK,
  carriedApprovals,
  carriedLoopState,
  CONFLICT_REPAIR_PROVEN,
  createActions,
  dispatchedManifest,
  EXIT_CI_RED_REENTRY,
  EXIT_CONFLICT_REENTRY,
  EXIT_SEND_BACK_REENTRY,
  EXIT_NO_OPEN_PR,
  EXIT_OPEN_PR,
  externalRerunCapDetail,
  FORWARD,
  gatePollOf,
  MAX_EXTERNAL_RERUNS_PER_HEAD,
  mergeRerunLedgers,
  recordedRerunLedger,
  type RerunLedger,
  rerunsSpent,
  heldVerdictBodies,
  isApprovalCarried,
  isSentBack,
  judgeBeforeMechanicalGates,
  worktreePolicyRefused,
  latestRecord,
  liveWithdrawalStands,
  NO_COUNTERS,
  ok,
  owedConflictRepair,
  pauseThrough,
  readAssessment,
  readForgeCi,
  type RecordedApprovalCarry,
  roundTestFailureLine,
  ROUND_TEST_FINDING_ID,
  type RecordedRoundTestFailure,
  isPlainDirectory,
  isUnnamedTest,
  type RecordedRoundTests,
  type RoundTestFailedCase,
  type RoundTestAttempt,
  type RoundTestBaseRun,
  type RoundTestHeadRuns,
  ROUND_TEST_HEAD_ATTEMPTS,
  blockingRoundTests,
  environmentRoundTests,
  flakyRoundTests,
  hasTimeLimitedRoundFlake,
  preExistingRoundTests,
  recordedDispatch,
  recordedRoundTests,
  recordOutput,
  renderRoundTestsSection,
  safeRead,
  safeReadLater,
  requiredRead,
  type SendBack,
  startReviewRound,
  STATE_STEPS,
  type TaskInput,
  withDeveloperContext,
  worktreeHeadOf,
  worktreeStats,
  writeLiveRecord
} from '@harness/workflow/executing/actions'
import type { LiveRecordEntry } from '@harness/workflow/tools/task-contract/live-record'

// Review locally, push once: the actions only version 2 of the developer-review Flow binds. The Developer pushes
// every commit to its task branch as a storage push (cheap checks, no tests) while no pull request is open; each
// round's gate is the local checks, and the reviewers judge the local commit. Once both approve, the ready push runs
// the selected tests (re-running only what a refused one failed), the pull request opens, and CI is read once. A
// refused ready push, a pull request that cannot open and a red CI each send the Developer back with the reason.
// Every forge and process call is a `task.v2` function, so the round flow runs against fakes.

/** What one ready push reported: whether its tests passed, its output, and what it selected. */
export interface ReadyGateResult {
  passed: boolean
  output: string
  /** How the hook selected its tests (full or a re-run of what failed), or null when it recorded none. */
  selection: SelectionNote | null
  /** The failing test files, or `all` when the run failed without naming any. */
  failed: string[] | 'all'
  wallMs: number
  /** True when the run passed its deadline and was stopped: a recorded refusal, never a hang. */
  timedOut?: boolean
  /** The limit the run was stopped at, in minutes (set with `timedOut`). */
  limitMinutes?: number
  /** How many test files the run had selected when it was stopped, when the selector's note says. */
  selectedCount?: number
  /**
   * `none` when the repository runs no local tests (no pre-push hook, or no declared test runner); `deferred` when the
   * hook ran every cheap gate and deferred the selected tests to required current-head CI (`requiredCi`).
   */
  localTests?: 'none' | 'deferred'
  /** The required check a deferred push owes (set with `localTests: 'deferred'`). */
  requiredCi?: { workflow: string; check: string; runId?: string }
  /** Absolute paths of the selected files no runner reported executed: no evidence about them, so a failure stays blocking. */
  unreported?: string[]
  /** True when the push was refused before the hook ran; `output` is then the refusal itself. */
  refusedBeforeHook?: boolean
}

/** The ruling the file-level test rule gives one failing file of a refused ready push, with the reruns behind it. */
export interface ReadyFailureFile {
  test: string
  classification: 'blocking' | 'flaky' | 'pre-existing' | 'environment'
  reason: string
  /** The test cases the push reported failing in the file. */
  names?: string[]
  /** The reported failing cases whose own error is the process fixture's budget kill. */
  budgetKilled?: string[]
  /** Whether the task's change adds or modifies the file: such a failure always blocks. */
  changed?: boolean
  atHead?: RoundTestHeadRuns
  atBase?: RoundTestBaseRun
}

/** What the file-level test rule ruled for a refused ready push: the exact head and base it ruled at, and every file. */
export interface ReadyFailureRuling {
  head: string
  /** The recorded selection base the files were rerun against; null when none resolved (every file then blocks). */
  baseCommit: string | null
  files: ReadyFailureFile[]
}

/** What one round-test run reported: the head it judged, how it ended, and the first failing test when it failed. */
/** How many other failing test files a round-test result carries; the rest are counted in `otherFailuresOmitted`. */
export const MAX_OTHER_FAILURES = 50

/** One more failing test file of a red round: its path, `file:line` and its own failure lines (empty past the cap). */
export interface RoundTestFailure {
  test: string
  location: string
  excerpt: string
  /** The directory the file's Bun runner group ran from, read from the group's start line; absent when unknown. */
  directory?: string
  /**
   * The file's run again at the round's base commit after a red round: `failed` only for a verified red run there,
   * which makes the failure pre-existing; `passed`, or `none` with why no verdict was reached, keeps it blocking.
   * Absent when the file was not run at the base.
   */
  atBase?: RoundTestBaseRun
  /** The test cases the round's own run reported failing in the file; the base run must name all of them to match. */
  names?: string[]
  /** The reported failing cases whose own error is the process fixture's budget kill. */
  budgetKilled?: string[]
  /** Whether the task's change adds or modifies the file: such a failure always blocks. */
  changed?: boolean
  /** The file's isolated attempts at the exact head (up to five, stopping at the first failure). */
  atHead?: RoundTestHeadRuns
  /**
   * The file's first failing case and the line of its own error, read from the run's recorded result or, when that
   * holds no case for the file, from the file's own failing lines. Absent when no failing case was found.
   */
  failedCase?: RoundTestFailedCase
  /**
   * Set when neither the run's recorded result nor the file's own output held a failure: nothing is quoted, and
   * `log` is the path of the run's kept log, or `null` when none was kept.
   */
  notFound?: { log: string | null }
}

export interface RoundTestsResult {
  head: string
  /** `failed` only for a verified red run; every infrastructure problem is `none`, `timed_out` or `unavailable`. */
  outcome: 'passed' | 'failed' | 'none' | 'timed_out' | 'unavailable'
  /** The first failing test, set with `failed`: its path, `file:line` (the file alone when no frame is found) and the failure lines. */
  firstFailure?: RoundTestFailure
  /**
   * Every other test file the run reported failing, set with `failed`, each with its own location and excerpt. The
   * Developer is told all of them at once, so one round fixes every red file instead of one per round.
   */
  otherFailures?: RoundTestFailure[]
  /** Failing files past {@link MAX_OTHER_FAILURES}: counted so none is dropped without a trace. */
  otherFailuresOmitted?: number
  wallMs: number
  /** Why the run did not give a verdict (set with `none`, `timed_out` and `unavailable`). */
  detail?: string
  /** What stopped the run's process group before it ended on its own. */
  stoppedBy?: 'cancel' | 'deadline'
  /** Set when a review round's selection with named test files planned nothing: it may be asked again without them. */
  namedRefused?: boolean
  /**
   * The commit the round's base ref resolved to, read once for the round: the base its tests were selected against
   * and the commit its failing files were run again at. Absent when the ref could not be resolved.
   */
  baseCommit?: string
}

/** One explicit Test Plan command the driver ran (or reused a receipt for) at the publication boundary. */
export interface ExplicitCommandResult {
  command: string
  outcome: 'passed' | 'failed' | 'timed-out'
  output: string
  /** Set when a genuine green receipt at this head and tree was reused instead of running the command. */
  reusedFrom?: string
  exitCode?: number | null
  wallMs?: number
  limitMs?: number
}

/** The explicit-command phase of a deferred ready push. */
export interface ExplicitCommandsResult {
  /** `drift`: the head or tree changed during verification, so nothing may publish. */
  outcome: 'passed' | 'failed' | 'timed-out' | 'drift'
  results: ExplicitCommandResult[]
  wallMs: number
  detail?: string
}

/** The staged pull request: what the Developer's `open_pull_request` saved while no pull request may open yet. */
export interface StagedPullRequest {
  title: string
  body: string
}

type Continuation = { rulingId: string; kind: string }

/** The forge and process functions version 2's steps call; the runner supplies the live ones, a test its fakes. */
export interface V2Functions {
  /** Runs the repository's pre-push hook in its ready mode on `head`; `deferTests` asks it to defer to required CI. */
  runReadyGate: (input: {
    head: string
    signal?: AbortSignal
    deferTests?: boolean
  }) => Promise<ReadyGateResult> | ReadyGateResult
  /**
   * Applies the file-level test rule to the failing files of a refused ready push: reruns each unchanged file at the
   * exact approved head and at the recorded selection base, and rules it with the round classifier. A file it cannot
   * rule blocks. Absent: every failing file blocks, as before.
   */
  classifyReadyFailures?: (input: {
    head: string
    gate: ReadyGateResult
    signal?: AbortSignal
    deadlineAt: number
  }) => Promise<ReadyFailureRuling> | ReadyFailureRuling
  /**
   * The non-scope ruling that continued the halted run, read from the controller's own pause and resolution records
   * (never from anything the Developer wrote): `null` when no such ruling continued it; throws when it cannot be read.
   * The red-CI recheck reads its kind. Absent: no ruling continued the run.
   */
  readContinuation?: () => Continuation | null | Promise<Continuation | null>
  /** Fresh read of the controller repository's task ref after the approved gates finish. */
  verifyReadyHead?: () => string | null
  /** Runs the repository's selected tests on `head` as a supervised job, one at a time on a host; never throws. */
  runRoundTests?: (input: {
    head: string
    signal?: AbortSignal
    /** Asks for a review round's smaller plan, with these test files named to it; absent for the whole selection. */
    reviewRound?: { named: readonly string[] }
  }) => Promise<RoundTestsResult> | RoundTestsResult
  /** The default branch's `prePush.roundTests`; throws when the trusted read fails. Absent: the whole selection. */
  roundTestsSetting?: () => 'change' | 'selection'
  /** This run is the task's trial of the new order: its setting reads `change`, and the driver log says so. */
  roundTestsTrial?: boolean
  /**
   * Whether a ruling resumed the paused run since the round-test step last read this, cleared by the read: the
   * round-test step consumes it, and runs the tests again instead of reusing the result recorded before the pause.
   * The driver's ruling-resume hook sets it, and so does a driver started to continue after a ruling. Absent: never.
   */
  takeRulingResume?: () => boolean
  /** The default branch's ready-tests policy; throws when the trusted read fails. Absent: local tests. */
  readyTestsPolicy?: () => ReadyTestsPolicy
  /**
   * The default branch's required-CI descriptor (`prePush.requiredCi`, or the pair a `readyTests` opt-in names), owed
   * by a ready or repair publication wherever its tests ran; `null` when nothing extra is owed. Throws when the
   * trusted read fails or conflicts. Absent: the pair the ready-tests policy names when it opts in, otherwise none.
   */
  requiredCiPolicy?: () => RequiredCiPolicy | null
  /** The read-only loop-baseline guard an opted-in publication passes before any expensive work. */
  checkReadyBaseline?: () => { ok: true } | { ok: false; reason: string }
  /** The ready push's deadline in milliseconds; the explicit-command phase shares it. */
  readyDeadlineMs?: () => number
  /** Runs the approved explicit Test Plan commands on `head`, outside the worker sandbox, through the report engine's receipts. */
  runExplicitCommands?: (input: {
    head: string
    body: string
    commands: readonly string[]
    signal?: AbortSignal
    deadlineAt: number
    /** True when the push ran no local tests: a whole-suite command then runs here, since nothing else ran it. */
    runWholeSuites?: boolean
  }) => Promise<ExplicitCommandsResult> | ExplicitCommandsResult
  /** The strict required-CI read for a deferred head (`ci-recovery.ts`). */
  readRequiredCi?: (
    input: { head: string; workflow: string; check: string; now: number },
    /** Handed what the read saw, for the CI wait's progress lines; it reads nothing and decides nothing. */
    observe?: (view: RequiredCiView) => void
  ) => RequiredCiRead
  /** One progress moment for the task's driver log and the run's Log (the CI wait's jobs, states and 60-second line). */
  progressMoment?: (moment: ProgressMoment) => void
  /** Calls `fn` every `ms` until the returned canceller runs: the CI wait's 60-second line. A test fakes it. */
  progressEvery?: (fn: () => void, ms: number) => () => void
  /**
   * The draft beside the reviewers. The head's workflow files and which of them differ from the default branch's, or
   * null when either cannot be read. Absent, as with any of the next two: no draft is opened.
   */
  readHeadWorkflows?: (head: string) => HeadWorkflows | null
  /** The task branch's own open draft, or null; throws when the forge cannot be read. */
  findDraftPullRequest?: () => { number: number } | null
  /** Opens the pull request as a draft from the staged one. */
  openDraftPullRequest?: (
    staged: StagedPullRequest
  ) => Promise<{ ok: true; pr: number } | { ok: false; reason: string }>
  /** Puts the final body on the draft. */
  writeDraftBody?: (pr: number, body: string, title: string) => Promise<void>
  /** Marks the draft ready for review. */
  markPullRequestReady?: (pr: number) => void
  /** Whether a skipped check of `workflow` on `head` was skipped for a draft and still waits for its new run. */
  skippedForDraft?: (
    head: string,
    check: { conclusion: string | null; startedAt: string | null; runCreatedAt?: string | null },
    workflow: string
  ) => boolean
  /** The staged pull request, or null when the Developer staged none. */
  stagedPullRequest: () => StagedPullRequest | null
  /** The open pull request for the task branch, or null. */
  findOpenPullRequest: () => { number: number } | null
  /** Opens the pull request from the staged one: its number, or the reason it could not open. */
  openPullRequest: (
    staged: StagedPullRequest
  ) =>
    | Promise<{ ok: true; pr: number; url?: string } | { ok: false; reason: string }>
    | { ok: true; pr: number; url?: string }
    | { ok: false; reason: string }
  /** Ends storage pushes for the task worktree: from now on its pushes run the selected tests. */
  endStoragePushes: () => void
  /**
   * Writes the open pull request's Evidence block for `head`, the head the ready push passed: the loop's job in
   * this flow, so the Developer never writes evidence and runs no test suite in its turn; the one test run its prompt
   * allows is the reproduction of a failing round test.
   */
  writeEvidence?: (input: {
    pr: number
    head: string
  }) =>
    | Promise<{ ok: true } | { ok: false; reason: string; retryable: boolean; error?: unknown }>
    | { ok: true }
    | { ok: false; reason: string; retryable: boolean; error?: unknown }
  /** Injectable delay before the single Evidence retry. */
  sleep?: (ms: number) => Promise<void>
  /** One line for the driver log. */
  log?: (line: string) => void
  /** The local checks of a round: `vinaya check --all --local` with the staged body as the pull-request body. */
  runLocalChecks?: (env: Record<string, string>) => { passed: boolean; output: string }
  /** Runs one named Test Plan test in the task worktree for the named-test check; the live run uses `runNamedTest`. */
  runNamedTest?: (input: { cwd: string; file: string; name: string; timeoutMs: number }) => NamedTestRun
  /** One failed job's failure-naming log lines, at most `max` characters: null when its log cannot be read. Live: the full-log reader. */
  readCheckExcerpt?: (jobId: number, max: number) => string | null
  /** Whether a failed job's log shows it is red only because the code host gave no answer. Live: the full-log reader. */
  readJobSilentHost?: (jobId: number) => boolean
  /** Milliseconds since an arbitrary origin, for the time a step spends. */
  now?: () => number
  /** The wall clock the provider's own timestamps are compared against (the CI queue and execution bounds). */
  wallNow?: () => number
  /**
   * The default branch's tip, fetched by the controller into the task worktree's object store, or null when it cannot
   * be read. A conflict's repair is proven against it, so a tip that cannot be read proves no repair.
   */
  readMainTip?: () => string | null
  /**
   * The newest posted verdict comment of each review role on pull request `pr`, Principal-authored, or null when it
   * cannot be read: the reviewed baseline a conflict re-entry starts from.
   */
  readPostedVerdicts?: (pr: number) => PostedVerdictBodies | null
  /**
   * The Principal `send-back` ruling on pull request `pr` that its posted approvals do not yet bind, with its text;
   * null when there is none. Throws when the forge cannot be read.
   */
  readUnconsumedSendBack?: (pr: number) => { ordinal: number; text: string } | null
}

/** Consecutive ready-push failures pause independently of review revisions. */
export const READY_PUSH_FAILURE_LIMIT = 3

type Results = ActionContext['results']

/** The results the forge gates' CI read sees: this step's own earlier record, and no local gate to skip on. */
function ciReadResults(results: Results): Results {
  const { 'run-mechanical-gates': _gate, 'read-forge-ci': _v1Ci, ...rest } = results
  const own = results['read-ci-once']
  return own === undefined ? rest : { ...rest, 'read-forge-ci': own }
}

const v2Of = (task: TaskInput): V2Functions => {
  if (!task.v2) throw new Error('the version 2 flow ran with no version 2 functions wired (task.v2)')
  return task.v2
}

/** The directory a failure records: sanitized like the rest of the result, and kept only when it is still a plain path. */
function recordedDirectory(directory: string | undefined): { directory?: string } {
  if (directory === undefined) return {}
  const clean = sanitizeForgeText(directory, 200)
  return clean === directory && isPlainDirectory(clean) ? { directory: clean } : {}
}

/** The most failing test case names one rerun, or one file, records. */
const MAX_RECORDED_CASE_NAMES = 20

/** A rerun as recorded: only a known outcome, its detail and failing case names sanitized and bounded. */
function recordedAttempt(attempt: RoundTestAttempt): RoundTestAttempt | null {
  if (!['failed', 'passed', 'none'].includes(attempt.outcome)) return null
  return {
    outcome: attempt.outcome,
    ...(attempt.failedNames !== undefined ? { failedNames: recordedCaseNames(attempt.failedNames) } : {}),
    ...(attempt.detail !== undefined ? { detail: sanitizeForgeText(attempt.detail, 300) } : {})
  }
}

/** Failing test case names as recorded: sanitized and bounded, the same way for the head's and the base's. */
function recordedCaseNames(names: readonly string[]): string[] {
  return names.slice(0, MAX_RECORDED_CASE_NAMES).map((name) => sanitizeForgeText(name, 200))
}

/** A failing file's base run as recorded: only a known outcome, its detail sanitized; nothing when it never ran there. */
function recordedBaseRun(atBase: RoundTestBaseRun | undefined): { atBase?: RoundTestBaseRun } {
  const recorded = atBase === undefined ? null : recordedAttempt(atBase)
  return recorded === null ? {} : { atBase: recorded }
}

/** What a failing file's reruns at the head and the changed flag recorded, bounded and sanitized. */
function recordedRerunFacts(failure: RoundTestFailure): {
  names?: string[]
  budgetKilled?: string[]
  changed?: boolean
  atHead?: RoundTestHeadRuns
} {
  const attempts = (failure.atHead?.attempts ?? []).slice(0, ROUND_TEST_HEAD_ATTEMPTS).flatMap((attempt) => {
    const recorded = recordedAttempt(attempt)
    return recorded === null ? [] : [recorded]
  })
  return {
    ...(failure.names !== undefined ? { names: recordedCaseNames(failure.names) } : {}),
    ...(failure.budgetKilled !== undefined ? { budgetKilled: recordedCaseNames(failure.budgetKilled) } : {}),
    ...(failure.changed !== undefined ? { changed: failure.changed } : {}),
    ...(failure.atHead !== undefined
      ? {
          atHead: {
            attempts,
            ...(failure.atHead.timedOut === true ? { timedOut: true } : {}),
            ...(failure.atHead.detail !== undefined ? { detail: sanitizeForgeText(failure.atHead.detail, 300) } : {})
          }
        }
      : {})
  }
}

/**
 * What the round read of a failing file's failure, as recorded: its first failing case and that case's error line,
 * both untrusted test output, sanitized and bounded; or that no failure was found, with the kept log's path.
 */
function recordedFailureRead(failure: RoundTestFailure): {
  failedCase?: RoundTestFailedCase
  notFound?: { log: string | null }
} {
  const found = failure.failedCase
  if (found !== undefined && typeof found.name === 'string' && typeof found.error === 'string')
    return { failedCase: { name: sanitizeForgeText(found.name, 200), error: sanitizeForgeText(found.error, 300) } }
  if (failure.notFound === undefined) return {}
  const log = failure.notFound.log
  return { notFound: { log: typeof log === 'string' && log !== '' ? sanitizeForgeText(log, 400) : null } }
}

const nowOf = (fns: V2Functions): (() => number) => fns.now ?? (() => Date.now())

/** The round's local checks: `check --all --local`, judging the staged pull-request body where CI will judge the real one. */
export async function runLocalChecks(
  task: TaskInput,
  context: ActionContext
): Promise<{ exitCode: number; stdout: string }> {
  const refused = await judgeBeforeMechanicalGates(task)
  if (refused !== null) return refused
  // A turn that only re-stated its confidence changed nothing: the head's gate result stands as read.
  const previous = context.results['run-mechanical-gates']
  if (previous && latestRecord(context.results)?.answered === 'ask-confidence')
    return { exitCode: previous.exitCode, stdout: 'stdout' in previous ? String(previous.stdout) : '' }
  const fns = v2Of(task)
  const staged = safeRead(fns.stagedPullRequest)
  const env: Record<string, string> = { BRANCH: task.branch, ...(staged ? { PR_BODY: staged.body } : {}) }
  const run =
    fns.runLocalChecks ??
    ((checkEnv: Record<string, string>) => {
      const res = runCli(task.checkProgram, task.worktreePath, ['--all', '--local'], checkEnv)
      return { passed: res.status === 0, output: `${res.stdout}${res.stderr}` }
    })
  // The earlier small run is set aside before anything else: only what these local checks decide may stand.
  const kept = readPreReviewTests(task.runtimeDir, task.issueNumber)
  writePreReviewTests(task.runtimeDir, task.issueNumber, null)
  const gates = run(env)
  if (!gates.passed) return { exitCode: 1, stdout: gates.output }
  // The brief's named tests the candidate does not hold go back to the Developer before any reviewer is dispatched.
  const missing = await namedTestsMissing(task, fns)
  if (missing.length === 0) return testsBeforeReviewers(task, context, gates.output, kept)
  fns.log?.(`local checks: ${missing.length} named Test Plan test(s) missing`)
  const listing = [
    "The frozen brief's Test Plan names tests the candidate does not hold. Each must exist, in that file and under that name, before review:",
    ...missing.map((line) => `- ${line.file} -t '${line.name}'`)
  ].join('\n')
  return { exitCode: 1, stdout: `${gates.output}\n${listing}`.trim() }
}

/** The most of a red gate's output the Developer's prompt quotes, from its end. */
const GATE_OUTPUT_QUOTED_CHARS = 4000

/**
 * The text of a red small run, in the words a red test beside the reviewers is told in. It never exceeds what the
 * Developer's prompt quotes, so its opening and first failure are not cut away: the failure lines are shortened, then
 * each long line, then the list of further failing files (the blocking ones kept longest).
 */
function redBeforeReviewersText(recorded: RecordedRoundTests): string {
  const text = (
    result: RecordedRoundTests['result'],
    lineLimit: number = GATE_OUTPUT_QUOTED_CHARS,
    includeFlaky = true
  ): string => {
    const told = roundTestFailureOf(
      {
        'dispatch-reviewers': {
          stdout: JSON.stringify({
            round: recorded.round,
            attempt: 1,
            inputs: { manifest: { headSha: recorded.head } }
          })
        },
        'run-round-tests': { stdout: JSON.stringify({ ...recorded, result }) }
      } as unknown as Results,
      includeFlaky
    )
    return [
      TESTS_FIRST_RED_HEADER,
      (told ?? '')
        .replace('on the head both reviewers judged', 'on this head')
        .replace(` (finding ${ROUND_TEST_FINDING_ID})`, '')
        .replaceAll(`not part of finding ${ROUND_TEST_FINDING_ID}`, 'not part of what this turn fixes')
    ]
      .join('\n')
      .split('\n')
      .map((line) => (line.length > lineLimit ? `${line.slice(0, lineLimit)}…` : line))
      .join('\n')
  }
  const fits = (told: string): boolean => told.length <= GATE_OUTPUT_QUOTED_CHARS
  const shortened = (failure: RecordedRoundTestFailure, max: number): RecordedRoundTestFailure => ({
    ...failure,
    excerpt: failure.excerpt.slice(0, max)
  })
  let result = recorded.result
  for (const max of [1500, 700, 300]) {
    if (fits(text(result))) return text(result)
    result = {
      ...recorded.result,
      ...(recorded.result.firstFailure ? { firstFailure: shortened(recorded.result.firstFailure, max) } : {}),
      ...(recorded.result.otherFailures
        ? { otherFailures: recorded.result.otherFailures.map((other) => shortened(other, max)) }
        : {})
    }
  }
  if (fits(text(result))) return text(result)
  const summary = flakyRoundTestSummary(recorded.result, false, true)
  const suffix = summary ? `\n\n${summary}` : ''
  const truncated = '\nAdditional details about recorded files were shortened for this handoff.'
  // Allow space for a blocking file and the true omissions even when the full flaky paths use the rest of the budget.
  const budget = Math.max(1200, GATE_OUTPUT_QUOTED_CHARS - suffix.length - truncated.length)
  const blocking = new Set(blockingRoundTests(result))
  const files = [...(result.firstFailure ? [result.firstFailure] : []), ...(result.otherFailures ?? [])].sort(
    (a, b) => Number(blocking.has(b.test)) - Number(blocking.has(a.test))
  )
  const [first, ...others] = files
  const render = () => text({ ...result, ...(first ? { firstFailure: first } : {}), otherFailures: others }, 300, false)
  let shortenedText = render()
  while (shortenedText.length > budget && others.length > 0) {
    others.pop()
    shortenedText = render()
  }
  return `${shortenedText.slice(0, budget)}${truncated}${suffix}`
}

/** Keeps reviewer-facing test evidence independently of the result the local checks can reuse. */
function saveRoundTestsSection(task: TaskInput, recorded: RecordedRoundTests, kind?: 'before-review-refusal'): void {
  try {
    writeRoundTestsSection(task.runtimeDir, task.issueNumber, recorded.round, renderRoundTestsSection(recorded), kind)
  } catch (error) {
    v2Of(task).log?.(`round tests: the section for the next reviewers was not written: ${String(error)}`)
  }
}

/**
 * The round's small selection, run after the local checks and before any reviewer when `reviewOrderOf` says so. A red
 * result that blocks is a red gate, so the Developer is sent back and no reviewer starts; every other result lets the
 * round go on, kept for the step beside the reviewers and told to them.
 */
async function testsBeforeReviewers(
  task: TaskInput,
  context: ActionContext,
  gateOutput: string,
  kept: ReturnType<typeof readPreReviewTests>
): Promise<{ exitCode: number; stdout: string }> {
  const fns = v2Of(task)
  const passed = { exitCode: 0, stdout: gateOutput }
  const head = worktreeHeadOf(task)
  if (head === null || fns.runRoundTests === undefined) return passed
  const { order, reason } = await reviewOrderOf(task, head)
  fns.log?.(
    `local checks: the round's tests run ${order === 'tests-first' ? 'before' : 'beside'} the reviewers: ${reason}`
  )
  if (order !== 'tests-first') return passed
  const blocks = (result: RecordedRoundTests['result']): boolean =>
    result.outcome === 'failed' && (blockingRoundTests(result).length > 0 || (result.otherFailuresOmitted ?? 0) > 0)
  // A time-limited flake clears this check only. A later local check must run the selection again.
  const earlier = kept?.head === head ? (kept.result as RecordedRoundTests['result']) : null
  const reusable =
    earlier !== null &&
    (earlier.outcome === 'passed' || earlier.outcome === 'failed') &&
    !blocks(earlier) &&
    !hasTimeLimitedRoundFlake(earlier)
  const result = reusable ? earlier : await runSelection(task, context, head)
  const recorded: RecordedRoundTests = { round: task.reviewRound(), head, result }
  fns.log?.(`round tests: ${describeRoundTests(result, 'the head before its reviewers', head)}`)
  if (blocks(result)) {
    saveRoundTestsSection(task, recorded, 'before-review-refusal')
    return { exitCode: 1, stdout: redBeforeReviewersText(recorded) }
  }
  try {
    writePreReviewTests(task.runtimeDir, task.issueNumber, {
      head,
      result,
      section: renderRoundTestsSection(recorded)
    })
  } catch (error) {
    // The step beside the reviewers then runs the tests itself.
    fns.log?.(`round tests: the result before the reviewers was not kept: ${String(error)}`)
  }
  return passed
}

/** The named tests of the frozen brief's Test Plan that the candidate lacks; none when the brief cannot be read. */
async function namedTestsMissing(task: TaskInput, fns: V2Functions): Promise<NamedTestLine[]> {
  if (task.frozenBrief === undefined) return []
  let brief: string
  try {
    brief = await task.frozenBrief()
  } catch {
    return []
  }
  return missingNamedTests(brief, task.worktreePath, fns.runNamedTest ?? runNamedTest, resolveRunCommandTimeoutMs())
}

/** The newest red-check send-back the run recorded, or null. */
function newestRedCheckSendBack(results: Results): SendBack | null {
  let newest: { seq: number; sendBack: SendBack } | null = null
  for (const step of ['read-ci-once', 'reconcile-external-state'] as const) {
    const result = results[step]
    try {
      const record = JSON.parse(result && 'stdout' in result ? String(result.stdout) : '') as {
        seq?: number
        sendBack?: SendBack | null
      } | null
      if (record?.sendBack?.kind !== 'ci-red' || typeof record.seq !== 'number') continue
      if (newest === null || record.seq > newest.seq) newest = { seq: record.seq, sendBack: record.sendBack }
    } catch {
      // An unreadable record holds no send-back.
    }
  }
  return newest?.sendBack ?? null
}

/**
 * The test files a review round names to its plan, all tracked at `head`: those the frozen brief's Test Plan names,
 * then those the last red required check reported as failed, read from the lines its send-back recorded. A source
 * that cannot be read names nothing.
 */
async function roundNamedTests(task: TaskInput, results: Results, head: string): Promise<string[]> {
  const listed = gitIn(task.worktreePath, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', head])
  if (listed.status !== 0) return []
  const tracked = listed.stdout.split('\0').filter(isTestFilePath)
  let brief = ''
  try {
    brief = (await task.frozenBrief?.()) ?? ''
  } catch {
    // The round still runs its plan; only the brief's files go unnamed.
  }
  const known = new Set(tracked)
  const red = newestRedCheckSendBack(results)
  const failed = red !== null && 'detail' in red ? filesNamedByLog(String(red.detail), tracked) : []
  return [...new Set([...testPlanFiles(brief).filter((file) => known.has(file)), ...failed])]
}

/** One run's result as the driver log words it: the outcome, the first failure and the files that do not block. */
function describeRoundTests(result: RecordedRoundTests['result'], judged: string, head: string): string {
  const failed = result.outcome === 'failed' ? result.firstFailure : undefined
  // The first failing case and its error are the record's own fields; a result recorded without them is read as before.
  const errorLine = failed ? roundTestFailureLine(failed) : ''
  const named = failed
    ? `: first failure ${isUnnamedTest(failed.test) ? '' : `${failed.test} `}at ${failed.location}${errorLine ? `: ${errorLine}` : ''}`
    : ''
  // A failing file that fails at the base commit too is named apart, with the commit it was checked at.
  const shared = result.outcome === 'failed' ? preExistingRoundTests(result) : []
  const preExisting =
    shared.length > 0 && result.baseCommit !== undefined
      ? `; pre-existing, failing at the base ${result.baseCommit.slice(0, 12)} too: ${shared.join(', ')}${blockingRoundTests(result).length === 0 && (result.otherFailuresOmitted ?? 0) === 0 ? ' (no failing file is new, so the round is assessed as passed)' : ''}`
      : ''
  // Each flaky file is logged with the number of head attempts it passed.
  const unstable = result.outcome === 'failed' ? flakyRoundTests(result) : []
  const flaky =
    unstable.length > 0
      ? `${unstable.map(({ test, atHead }) => `; flaky, passing ${atHead?.attempts.length ?? 0} isolated attempts at the head and at the base ${(result.baseCommit ?? '').slice(0, 12)}: ${test}`).join('')}${blockingRoundTests(result).length === 0 && (result.otherFailuresOmitted ?? 0) === 0 ? ' (no failing file blocks, so the round is assessed as passed)' : ''}`
      : ''
  // An unchanged failing file whose every failing case only outran a subprocess budget is named apart too.
  const slow = result.outcome === 'failed' ? environmentRoundTests(result) : []
  const environment =
    slow.length > 0
      ? `; environment, every failing case only outran a subprocess budget in a file the task did not change: ${slow.join(', ')}${blockingRoundTests(result).length === 0 && (result.otherFailuresOmitted ?? 0) === 0 ? ' (no failing file blocks, so the round is assessed as passed)' : ''}`
      : ''
  return `${result.outcome} for ${judged} at ${head.slice(0, 12)}${named}${preExisting}${flaky}${environment}${result.detail ? `: ${result.detail}` : ''}`
}

/** Runs `head`'s selected tests, the small plan when the default branch asks for it, as the result is recorded. */
async function runSelection(
  task: TaskInput,
  context: ActionContext,
  head: string
): Promise<RecordedRoundTests['result']> {
  const fns = v2Of(task)
  if (fns.runRoundTests === undefined)
    return { outcome: 'none', detail: 'no round-test function is wired for this run' }
  // Only the default branch's own setting asks for a round's smaller plan; a read that fails asks for none.
  let smallRound = false
  try {
    smallRound = fns.roundTestsSetting?.() === 'change'
  } catch (error) {
    fns.log?.(
      `round tests: the default branch's round-tests setting could not be read, so the round runs the whole selection: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const request = { head, ...(context.signal ? { signal: context.signal } : {}) }
  let ran: RoundTestsResult
  try {
    const named = smallRound ? await roundNamedTests(task, context.results, head) : []
    ran = await fns.runRoundTests(smallRound ? { ...request, reviewRound: { named } } : request)
    // The adapter refuses the whole selection for one named file its inventory does not hold.
    if (ran.namedRefused) {
      fns.log?.(
        `round tests: the selection with ${named.length} named test file(s) planned nothing (${ran.detail ?? 'no reason given'}); asking once more without them`
      )
      ran = await fns.runRoundTests({ ...request, reviewRound: { named: [] } })
    }
  } catch (error) {
    return {
      outcome: 'unavailable',
      detail: `the round tests threw: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  // A result for another head than the one judged is absent.
  if (ran.head !== head)
    return { outcome: 'unavailable', detail: `the round tests ran for ${ran.head.slice(0, 12)}, not the judged head` }
  const failure = ran.outcome === 'failed' ? ran.firstFailure : undefined
  return {
    outcome: ran.outcome === 'failed' && failure === undefined ? 'unavailable' : ran.outcome,
    ...(failure
      ? {
          firstFailure: {
            test: sanitizeForgeText(failure.test, 200),
            location: sanitizeForgeText(failure.location, 200),
            excerpt: sanitizeForgeText(failure.excerpt, MAX_FAILURE_EXCERPT_CHARS),
            ...recordedDirectory(failure.directory),
            ...recordedBaseRun(failure.atBase),
            ...recordedRerunFacts(failure),
            ...recordedFailureRead(failure)
          }
        }
      : {}),
    ...(failure && ran.otherFailures && ran.otherFailures.length > 0
      ? {
          otherFailures: ran.otherFailures.slice(0, MAX_OTHER_FAILURES).map((other) => ({
            test: sanitizeForgeText(other.test, 200),
            location: sanitizeForgeText(other.location, 200),
            excerpt: sanitizeForgeText(other.excerpt, MAX_FAILURE_EXCERPT_CHARS),
            ...recordedDirectory(other.directory),
            ...recordedBaseRun(other.atBase),
            ...recordedRerunFacts(other),
            ...recordedFailureRead(other)
          })),
          ...(ran.otherFailures.length > MAX_OTHER_FAILURES || (ran.otherFailuresOmitted ?? 0) > 0
            ? {
                otherFailuresOmitted:
                  Math.max(0, ran.otherFailures.length - MAX_OTHER_FAILURES) + (ran.otherFailuresOmitted ?? 0)
              }
            : {})
        }
      : {}),
    ...(ran.detail !== undefined ? { detail: sanitizeForgeText(ran.detail, 300) } : {}),
    ...(ran.baseCommit !== undefined && /^[0-9a-f]{40,64}$/.test(ran.baseCommit) ? { baseCommit: ran.baseCommit } : {}),
    wallMs: ran.wallMs
  }
}

/**
 * The round's selected tests, run beside both reviewers on the head the round's reviewers were dispatched against,
 * unless the local checks already ran that head's selection (`testsBeforeReviewers`), whose result it then records.
 * The step records one result per round and head and exits zero for every outcome, so a red test never fails the
 * fan-out: the round's verdicts carry it (`recordedVerdicts`) and the Developer's prompt names it. A step re-entered
 * for the same round and head (a reviewer retry) reuses its own earlier `passed` or `failed` result, unless a ruling
 * resumed the run since: a ruling says a recorded result should not stand, so the step runs the tests again. The failing
 * test's name, location and output are untrusted pull-request output, sanitized before they are recorded.
 */
export async function runRoundTestsStep(
  task: TaskInput,
  context: ActionContext
): Promise<{ exitCode: number; stdout: string }> {
  const fns = v2Of(task)
  const dispatch = recordedDispatch(context.results)
  const round = dispatch?.round ?? task.reviewRound()
  const head = dispatch?.inputs?.manifest.headSha ?? worktreeHeadOf(task)
  const record = (result: RecordedRoundTests['result'], head: string): { exitCode: number; stdout: string } => {
    fns.log?.(`round tests: ${describeRoundTests(result, `round ${round}`, head)}`)
    saveRoundTestsSection(task, { round, head, result })
    return ok(JSON.stringify({ round, head, result } satisfies RecordedRoundTests))
  }
  if (head === null)
    return record({ outcome: 'unavailable', detail: 'the head the round judges could not be read' }, '')
  const previous = recordedRoundTests(context.results)
  // Read on every step, so the first round-test step after a ruling resume consumes the signal.
  const rulingResumed = fns.takeRulingResume?.() === true
  if (
    !rulingResumed &&
    previous !== null &&
    previous.round === round &&
    previous.head === head &&
    (previous.result.outcome === 'passed' || previous.result.outcome === 'failed')
  ) {
    fns.log?.(`round tests: reusing the ${previous.result.outcome} result for round ${round} at ${head.slice(0, 12)}`)
    saveRoundTestsSection(task, previous)
    return ok(JSON.stringify(previous))
  }
  // In the new order the required check runs beside the reviewers on a draft pull request, and decides the tests.
  const onDraft = await draftRoundTests(task, context, head)
  if (onDraft !== null) return record(onDraft, head)
  // The local checks already ran this head's small selection; a ruling resume runs the tests again.
  const before = readPreReviewTests(task.runtimeDir, task.issueNumber)
  if (!rulingResumed && before !== null && before.head === head) {
    fns.log?.(`round tests: using the result recorded before the reviewers at ${head.slice(0, 12)}`)
    return record(before.result as RecordedRoundTests['result'], head)
  }
  // A run with no round-test function wired has nothing to report: the record stands, and the driver log stays as it was.
  if (fns.runRoundTests === undefined)
    return ok(
      JSON.stringify({
        round,
        head,
        result: { outcome: 'none', detail: 'no round-test function is wired for this run' }
      } satisfies RecordedRoundTests)
    )
  return record(await runSelection(task, context, head), head)
}

/**
 * The premise re-check against the staged pull-request body (no pull request is open during the local rounds): a
 * stale pin pauses before any reviewer is dispatched; a body that carries no `Premise:` block is dormant.
 */
export async function checkPremiseStaged(task: TaskInput): Promise<{ exitCode: number; stdout: string }> {
  const fns = v2Of(task)
  const open = requiredRead(fns.findOpenPullRequest)
  const staged = safeRead(fns.stagedPullRequest)
  if (open === null && staged === null) return ok(JSON.stringify({ premise: 'dormant' }))
  const result = checkPremiseAtHead(open?.number ?? 0, (pr) =>
    open !== null && pr === open.number && task.bound?.fetchPrBody ? task.bound.fetchPrBody(pr) : (staged?.body ?? '')
  )
  if (result === null || result.pass) return ok(JSON.stringify({ premise: result === null ? 'dormant' : 'holds' }))
  const failures = result.errors.map((error) => error.message)
  const head = worktreeHeadOf(task)
  await pauseThrough(task, 'check-premise', {
    reason: 'escalation',
    detail: `a Premise pin no longer holds at ${head ?? 'the task head'}, so no reviewer is dispatched: ${failures.join('; ')}`
  })
  return { exitCode: 1, stdout: JSON.stringify({ premise: 'stale', failures }) }
}

/**
 * Sends the Developer back after an approval the push or CI did not keep: the round's held verdicts are discarded
 * (they never publish), and the record names why, so the next turn's prompt carries it. The reviewers judge the
 * Developer's next head again, since a verdict binds to the commit that is pushed.
 */
function sendBackAfterApproval(
  task: TaskInput,
  results: Results,
  kind: 'ready-refused' | 'ci-red' | 'unpushed',
  detail: string,
  extra: Record<string, unknown>,
  observedRemote?: { head: string | null }
): { exitCode: number; stdout: string } {
  // The approved pair is kept on the record before the held files go: the Developer's next turn may leave the
  // candidate (or its own patch) as it was, and then the same approvals still cover it with no second review.
  const approved = carriedApprovals(results)?.baseline ?? heldVerdictBodies(results)
  ;(task.bound?.discardHeldVerdicts ?? discardHeldVerdicts)(task.runtimeDir, task.issueNumber, task.reviewRound())
  const previous = latestRecord(results)
  const headBefore = (observedRemote ? observedRemote.head : requiredRead(task.remoteHead)) ?? worktreeHeadOf(task)
  return startReviewRound(task, {
    exitCode: BACK,
    stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
      counters: { ...(previous?.counters ?? NO_COUNTERS), stallCheck: null },
      sendBack: { kind, headBefore, detail, ...(approved === null ? {} : { baseline: approved }) },
      decision: { type: 'dispatch_developer' },
      ...extra
    })
  })
}

/**
 * The head both reviewers approved: the one the round's reviewer dispatch named (its review inputs' manifest), else
 * — a run with no recorded inputs — the worktree's. Throws when the step follows anything but an approval.
 */
function approvedHead(task: TaskInput, results: Results, step: string): string {
  // Approvals carried across a proven merge cover the repaired head they were carried to.
  const carried = carriedApprovals(results)
  if (carried !== null) return carried.head
  const assessment = readAssessment(results)
  if (assessment.decision.type !== 'publish')
    throw new Error(`${step} reached after a ${assessment.decision.type} decision, not an approval`)
  const judged = recordedDispatch(results)?.inputs?.manifest.headSha
  if (judged) return judged
  const head = worktreeHeadOf(task)
  if (head === null) throw new Error(`${step} could not read the head of ${task.worktreePath}`)
  return head
}

/**
 * Why the worktree is not exactly the approved commit, or null when it is: its head moved since approval, or it
 * holds uncommitted changes. The ready push tests the approved commit and nothing else.
 */
function worktreeDriftFrom(task: TaskInput, approved: string): string | null {
  const head = worktreeHeadOf(task)
  if (head !== approved) return `the worktree head is ${head ?? 'unreadable'}, not the approved head ${approved}`
  let dirty: string[]
  try {
    dirty = (task.readUnpushedWork ?? (() => readUnpushedWorkDetail(task.worktreePath)))().dirtyFiles
  } catch {
    return 'the worktree status could not be read'
  }
  if (dirty.length > 0)
    return `the worktree holds uncommitted changes (${dirty.slice(0, 10).join(', ')}${dirty.length > 10 ? ', …' : ''})`
  return null
}

const loopOf = (task: TaskInput, results: Results) => ({
  loopId: carriedLoopState(results, task.loopState).config.loopId,
  round: task.reviewRound()
})

/** The failing tests of a refused ready push, one per line, for the Developer's prompt. */
function failingTestLines(gate: ReadyGateResult): string {
  if (gate.failed === 'all')
    return `the test run failed without naming a test file. Its output (tail):\n\n${gate.output.slice(-4000)}`
  const tail = gate.output
    .split('\n')
    .filter((line) => line.startsWith('  ') && line.includes('.test.'))
    .slice(-40)
  return [...gate.failed.map((file) => `- ${file}`), ...(tail.length > 0 ? ['', ...tail] : [])].join('\n')
}

/** How many check names a send-back or a pause names. */
const MAX_NAMED_CHECKS = 20

/** Check names read from a hook's output, sanitized like a pause's text and bounded. */
function namedChecks(names: readonly string[]): string {
  const shown = names.slice(0, MAX_NAMED_CHECKS).map((name) => sanitizePublicPauseDetail(name))
  return `${shown.join(', ')}${names.length > shown.length ? `, and ${names.length - shown.length} more` : ''}`
}

/** The blocking checks of a refused push that judged nothing: out of their time, or without an answer from the host. */
type UnjudgedStop = { timedOut: string[]; silent: string[] }

/**
 * The checks that stopped this refused push without judging the code, when nothing else stopped it: it was not stopped
 * at its own limit, it names no test file, the hook's last line names the checks, and every blocking check that failed
 * did so only because the code host gave no answer. Null otherwise.
 */
function unjudgedStop(gate: ReadyGateResult): UnjudgedStop | null {
  if (gate.passed || gate.timedOut || (gate.failed !== 'all' && gate.failed.length > 0)) return null
  const stop = readPushHookStop(gate.output)
  if (stop.part !== 'checks' || stop.failed.length + stop.timedOut.length === 0) return null
  return checksShowSilentHost(gate.output, stop.failed) ? { timedOut: stop.timedOut, silent: stop.failed } : null
}

/** What an unjudged stop's checks met, each kind with its names. */
function unjudgedChecksText({ timedOut, silent }: UnjudgedStop): string {
  return [
    ...(silent.length > 0 ? [`GitHub gave no answer to checks (${namedChecks(silent)})`] : []),
    ...(timedOut.length > 0 ? [`checks ran out of their time (${namedChecks(timedOut)})`] : [])
  ].join(' and ')
}

/**
 * Whether the tests are what refused a push: the hook's last line says so, or, with no such line (another repository's
 * own hook), the push names failing test files.
 */
function testsRefused(gate: ReadyGateResult): boolean {
  const { part } = readPushHookStop(gate.output)
  return part === null ? gate.failed !== 'all' && gate.failed.length > 0 : part === 'tests'
}

/** The send-back's text for a refused ready push that no test failed in: the part that refused, and its checks. */
function refusedByHookText(head: string, gate: ReadyGateResult): string {
  const approved = `both reviewers approved ${head}, but the ready push refused it`
  if (gate.refusedBeforeHook)
    return `${approved} before the hook ran.\n\n${fenced(boundedPushOutput(gate.output, 'tail'))}\n\nResolve it, publish with publish_changes, then finish your turn.`
  const stop = readPushHookStop(gate.output)
  const checks =
    stop.part === 'checks'
      ? [
          ...(stop.failed.length > 0 ? [`Failed checks: ${namedChecks(stop.failed)}.`] : []),
          ...(stop.timedOut.length > 0 ? [`Checks that ran out of their time: ${namedChecks(stop.timedOut)}.`] : [])
        ]
      : []
  const refusal =
    stop.part === null
      ? "the repository's pre-push hook refused the push."
      : `the ${stop.part} step of the pre-push hook stopped the push.`
  const output = boundedPushOutput(gate.output, stop.part === 'checks' ? 'failing' : 'tail')
  return `${approved}: ${[refusal, ...checks].join('\n')}\n\nFrom the hook's output (untrusted):\n\n${fenced(output)}\n\nFix what stopped the push, publish with publish_changes, then finish your turn.`
}

/**
 * The approved Test Plan: the staged pull-request body the reviewers judged, never the live body (an edit there grants
 * no command authority). Null when it cannot be read.
 */
function approvedTestPlanBody(fns: V2Functions): string | null {
  return safeRead(fns.stagedPullRequest)?.body ?? null
}

/**
 * The explicit commands of a Test Plan: every command line but the automatic selected-suite line (a bare test-run
 * line, which the ready push's own selection replaces, or the required-CI line a deferred head carries). A
 * `cd`-wrapped test, a build or any other verification is explicit, and needs its own genuine receipt.
 */
export function explicitTestPlanCommands(body: string): string[] {
  return extractAgentCommandLines(body)
    .filter((line) => !isTestRunLine(line))
    .map(agentCommandText)
    .filter((command) => command.length > 0 && !isReadyCiCommand(command))
}

/**
 * The Test Plan commands a push that ran no local tests owes: every command line, in order, test-run lines included.
 * With no hook run to stand for a test-run line, each needs its own genuine receipt, exactly as an explicit command
 * does. A required-CI line belongs to a deferred head only, and is never run here.
 */
export function noLocalTestsPlanCommands(body: string): string[] {
  return extractAgentCommandLines(body)
    .map(agentCommandText)
    .filter((command) => command.length > 0 && !isReadyCiCommand(command))
}

/** Text in a fence no backtick run inside it can close. */
const fenced = (text: string): string => {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}\n${text}\n${fence}`
}

/**
 * Routes an explicit-command phase that did not pass: a failing command goes back to the Developer with its command
 * and output, through the ready push's own failure count; a timeout pauses, since it proved nothing about the code; a
 * head or tree that moved during verification publishes nothing and sends the Developer back to publish its work.
 */
async function explicitCommandsRefused(
  task: TaskInput,
  results: Results,
  head: string,
  explicit: ExplicitCommandsResult
): Promise<{ exitCode: number; stdout: string }> {
  const last = explicit.results.at(-1)
  const summary = explicit.results.map(({ command, outcome }) => ({ command, outcome }))
  if (explicit.outcome === 'drift')
    return sendBackAfterApproval(
      task,
      results,
      'ready-refused',
      `both reviewers approved ${head}, but the worktree changed while the driver ran the Test Plan's commands (${explicit.detail ?? 'head or tree moved'}), so nothing was published. Commit and publish your work with publish_changes, then finish your turn.`,
      { outcome: 'refused', head, explicit: summary, events: [] }
    )
  if (explicit.outcome === 'timed-out') {
    const detail = `the ready push of ${head} stopped the Test Plan command \`${last?.command ?? '(unknown)'}\` at its limit; the approved code was not changed. Shorten the command, raise the limit, or run it another way, then resume.`
    await pauseThrough(task, 'ready-push', { reason: 'ready_push_failed', detail })
    return {
      exitCode: BACK,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        readyPushFailures: latestRecord(results)?.readyPushFailures ?? 0,
        decision: { type: 'pause', reason: 'ready_push_failed', detail },
        outcome: 'timed-out',
        head,
        explicit: summary,
        events: []
      })
    }
  }
  const failures = (latestRecord(results)?.readyPushFailures ?? 0) + 1
  if (failures >= READY_PUSH_FAILURE_LIMIT) {
    ;(task.bound?.discardHeldVerdicts ?? discardHeldVerdicts)(task.runtimeDir, task.issueNumber, task.reviewRound())
    const detail = `the ready push failed ${failures} consecutive times; the last failing Test Plan command: \`${last?.command ?? '(unknown)'}\``
    await pauseThrough(task, 'ready-push', { reason: 'ready_push_failed', detail })
    return {
      exitCode: BACK,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        readyPushFailures: failures,
        decision: { type: 'pause', reason: 'ready_push_failed', detail },
        outcome: 'refused',
        head,
        explicit: summary,
        events: []
      })
    }
  }
  return sendBackAfterApproval(
    task,
    results,
    'ready-refused',
    `both reviewers approved ${head}, but the Test Plan command \`${last?.command ?? '(unknown)'}\` failed when the driver ran it on that head (exit ${last?.exitCode ?? 'none'}). Its output (tail, untrusted):\n\n${fenced(last?.output ?? '')}\n\nFix the code or the command, run it yourself once on your fix, publish with publish_changes, then finish your turn.`,
    { readyPushFailures: failures, outcome: 'refused', head, explicit: summary, events: [] }
  )
}

/**
 * The ready push: on the approved head, the repository's pre-push hook in its ready mode runs the selected tests
 * (only the failed ones plus what the fix affects, after a refused one). The approved head must already be on the
 * remote — every commit was pushed as a storage push — or the Developer is sent back to publish it.
 */
export async function readyPush(
  task: TaskInput,
  context: ActionContext
): Promise<{ exitCode: number; stdout: string; refused?: true }> {
  const { results } = context
  const fns = v2Of(task)
  const head = approvedHead(task, results, 'ready-push')
  const remote = requiredRead(task.remoteHead)
  const loop = loopOf(task, results)
  const drift = worktreeDriftFrom(task, head)
  if (drift !== null) {
    return sendBackAfterApproval(
      task,
      results,
      'ready-refused',
      `both reviewers approved ${head}, but ${drift}. The ready push tests exactly the approved commit: commit and publish your work with publish_changes so the reviewers judge it, then finish your turn.`,
      { outcome: 'refused', head, events: [] }
    )
  }
  if (remote !== head) {
    return sendBackAfterApproval(
      task,
      results,
      'ready-refused',
      `the approved head ${head} is not on the remote (the task branch is at ${remote ?? 'nothing'}): publish it with publish_changes, then finish your turn.`,
      { outcome: 'refused', head, events: [] },
      { head: remote }
    )
  }
  // The ready-tests policy, read from the default branch for this head and recorded with it, so a restart keeps it.
  let policy: ReadyTestsPolicy = { mode: 'local' }
  if (fns.readyTestsPolicy) {
    try {
      policy = fns.readyTestsPolicy()
    } catch (error) {
      const detail = `the default branch's ready-tests policy could not be read, so the ready push of ${head} cannot tell whether its tests run locally or in required CI: ${error instanceof Error ? error.message : String(error)}. Nothing ran; resume once the forge read works.`
      await pauseThrough(task, 'ready-push', {
        reason: 'infrastructure',
        detail,
        cause: 'forge-unreadable',
        ...refusedForLimit(error)
      })
      return {
        exitCode: BACK,
        stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
          readyPushFailures: latestRecord(results)?.readyPushFailures ?? 0,
          decision: { type: 'pause', reason: 'infrastructure', detail },
          outcome: 'policy-unreadable',
          head,
          events: []
        })
      }
    }
  }
  // The required check this publication owes, read from the same trusted source and recorded with the head whatever
  // the tests do: where they run never decides whether it is owed.
  let owedCi: RequiredCiPolicy | null = policy.mode === 'ci' ? { workflow: policy.workflow, check: policy.check } : null
  if (fns.requiredCiPolicy) {
    try {
      owedCi = fns.requiredCiPolicy()
    } catch (error) {
      const detail = `the default branch's required-CI policy could not be read, so the ready push of ${head} cannot tell which required check it owes: ${error instanceof Error ? error.message : String(error)}. Nothing ran; resume once the trusted read works.`
      await pauseThrough(task, 'ready-push', {
        reason: 'infrastructure',
        detail,
        cause: 'forge-unreadable',
        ...refusedForLimit(error)
      })
      return {
        exitCode: BACK,
        stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
          readyPushFailures: latestRecord(results)?.readyPushFailures ?? 0,
          decision: { type: 'pause', reason: 'infrastructure', detail },
          outcome: 'policy-unreadable',
          head,
          events: []
        })
      }
    }
  }
  const deferTests = policy.mode === 'ci'
  if (deferTests) {
    // Read-only, before any expensive work: a stale loop baseline is the Developer's own reviewed refresh.
    const baseline = fns.checkReadyBaseline?.() ?? { ok: true as const }
    if (!baseline.ok)
      return sendBackAfterApproval(
        task,
        results,
        'ready-refused',
        `both reviewers approved ${head}, but ${baseline.reason}`,
        {
          outcome: 'baseline-refused',
          head,
          events: []
        }
      )
  }
  const now = nowOf(fns)
  const runGate = () =>
    fns.runReadyGate({
      head,
      ...(context.signal ? { signal: context.signal } : {}),
      ...(deferTests ? { deferTests: true } : {})
    })
  let started = now()
  let rawGate = await runGate()
  let unjudged = unjudgedStop(rawGate)
  const firstUnjudged = unjudged
  // A push stopped only by checks that judged nothing says nothing about the code: the same push is made once more.
  if (unjudged !== null) {
    context.signal?.throwIfAborted()
    fns.log?.(
      `ready push: the push of ${head.slice(0, 12)} was stopped without judging the code: ${unjudgedChecksText(unjudged)}; pushing it once more`
    )
    started = now()
    rawGate = await runGate()
    unjudged = unjudgedStop(rawGate)
  }
  // A refused push whose failing files all rule flaky, pre-existing or environment is no send-back: the file-level test rule.
  const ruled = await ruleReadyFailures(fns, rawGate, head, started, context.signal)
  const gate = ruled.gate
  const failureRuling = ruled.ruling
  const wallMs = gate.wallMs > 0 ? gate.wallMs : Math.max(0, now() - started)
  const deferred = gate.passed && gate.localTests === 'deferred' && gate.requiredCi !== undefined
  // Every other passed push — a selected suite, the declared test runner, or no local tests at all: the hook ran
  // whatever tests it owns, so the explicit commands follow it, and are never left without a receipt.
  const local = gate.passed && !deferred && fns.runExplicitCommands !== undefined
  // A push that ran no local tests (none declared, or none selected): no hook run stands for any Test Plan line.
  const noLocalTests = local && (gate.localTests === 'none' || gate.selection?.selected.length === 0)
  // Deferred or local: the approved explicit Test Plan commands run now, through the driver, on the head being published.
  let explicit: ExplicitCommandsResult | null = null
  if (deferred || local) {
    const approved = approvedTestPlanBody(fns)
    if (approved === null) {
      const detail = `the ready push of ${head} ${deferred ? 'deferred its selected tests' : noLocalTests ? 'ran no local tests' : 'ran its selected tests'}, but the approved Test Plan (the staged pull-request body) could not be read, so its explicit commands cannot run; the live body grants no command authority. Restore the staged body, then resume.`
      await pauseThrough(task, 'ready-push', { reason: 'infrastructure', detail, cause: 'forge-unreadable' })
      return {
        exitCode: BACK,
        stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
          readyPushFailures: latestRecord(results)?.readyPushFailures ?? 0,
          decision: { type: 'pause', reason: 'infrastructure', detail },
          outcome: 'plan-unreadable',
          head,
          events: []
        })
      }
    }
    const commands = noLocalTests ? noLocalTestsPlanCommands(approved) : explicitTestPlanCommands(approved)
    if (commands.length > 0 && fns.runExplicitCommands) {
      const deadlineMs = fns.readyDeadlineMs?.() ?? DEFAULT_READY_PUSH_TIMEOUT_MINUTES * 60_000
      explicit = await fns.runExplicitCommands({
        head,
        body: approved,
        commands,
        deadlineAt: started + deadlineMs,
        ...(noLocalTests ? { runWholeSuites: true } : {}),
        ...(context.signal ? { signal: context.signal } : {})
      })
      fns.log?.(
        `ready push: explicit Test Plan commands ${explicit.outcome} in ${explicit.wallMs} ms (${commands.length} command(s))`
      )
    }
  }
  if (explicit !== null && explicit.outcome !== 'passed') return explicitCommandsRefused(task, results, head, explicit)
  if (gate.passed && fns.verifyReadyHead) {
    let observed: string | null
    try {
      observed = fns.verifyReadyHead()
    } catch (error) {
      const detail = `the ready checks ran for ${head}, but the controller repository's task branch could not be read: ${String(error)}`
      await pauseThrough(task, 'ready-push', {
        reason: 'infrastructure',
        detail,
        cause: 'forge-unreadable',
        ...refusedForLimit(error)
      })
      return {
        exitCode: BACK,
        stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
          decision: { type: 'pause', reason: 'infrastructure', detail },
          outcome: 'publication-unreadable',
          head,
          events: []
        })
      }
    }
    if (observed !== head)
      return sendBackAfterApproval(
        task,
        results,
        'ready-refused',
        `the approved head ${head} finished the ready checks, but the controller repository's task branch now holds ${observed ?? 'no head'}. Resolve the branch divergence before publishing.`,
        { outcome: 'refused', head, events: [] },
        { head: observed }
      )
  }
  const selected = gate.selection?.selected.length ?? 0
  const failedCount = gate.failed === 'all' ? Math.max(selected, 1) : gate.failed.length
  // A push that only other checks refused failed no test.
  const testsFailed = testsRefused(gate)
  const events = [
    readyPushEvent(loop, {
      head,
      outcome: gate.passed ? 'passed' : 'refused',
      selected,
      failed: !gate.passed && testsFailed ? failedCount : 0,
      rerun: gate.selection?.mode === 'rerun',
      wallMs
    }),
    ...(gate.selection?.mode === 'rerun'
      ? [
          failedTestsRerunEvent(loop, {
            head,
            rerunOf: gate.selection.rerunOf ?? '',
            failedFiles: gate.selection.rerunFailed?.length ?? 0,
            affectedFiles: gate.selection.affectedSince?.length ?? 0,
            fullCount: gate.selection.fullCount
          })
        ]
      : [])
  ]
  if (gate.passed) {
    const previous = latestRecord(results)
    // A deferred head owes the check its hook recorded; a locally tested head owes the trusted descriptor's check.
    const owed = deferred ? gate.requiredCi : owedCi
    return {
      exitCode: FORWARD,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        counters: previous?.counters ?? NO_COUNTERS,
        decision: { type: 'ready' },
        outcome: 'passed',
        readyPushFailures: 0,
        head,
        selection: gate.selection,
        ...(gate.localTests ? { localTests: gate.localTests } : {}),
        ...(failureRuling ? { failureRuling: recordedFailureRuling(failureRuling) } : {}),
        // The CI obligation the head carries, deferred or locally tested, bound to it here so a restarted run cannot
        // forget it. `localTests` alone says whether the selected tests were deferred.
        ...(owed ? { requiredCi: { ...owed, head } } : {}),
        ...(explicit
          ? {
              explicit: explicit.results.map(({ command, outcome, reusedFrom, wallMs: ms }) => ({
                command,
                outcome,
                ...(reusedFrom ? { reusedFrom } : {}),
                ...(ms !== undefined ? { wallMs: ms } : {})
              })),
              explicitWallMs: explicit.wallMs
            }
          : {}),
        events
      })
    }
  }
  if (gate.timedOut) {
    // A run stopped at its limit proved nothing about the code: the approved commit stays as it is, no Developer turn
    // is spent on it, and a person decides whether to raise the limit or run the tests elsewhere.
    const limit = gate.limitMinutes ?? DEFAULT_READY_PUSH_TIMEOUT_MINUTES
    const files =
      gate.selectedCount !== undefined ? `${gate.selectedCount} selected test files` : 'its selected test files'
    const detail = `the ready push stopped ${files} at its ${limit}-minute limit (reviewPolicy.readyPushTimeoutMinutes); the approved code was not changed. Raise the limit, or run the tests another way, then resume.`
    await pauseThrough(task, 'ready-push', { reason: 'ready_push_failed', detail })
    return {
      exitCode: BACK,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        readyPushFailures: latestRecord(results)?.readyPushFailures ?? 0,
        decision: { type: 'pause', reason: 'ready_push_failed', detail },
        outcome: 'timed-out',
        head,
        failed: gate.failed,
        events
      })
    }
  }
  if (unjudged !== null) {
    // Stopped the same way twice: the approved head and both verdicts stay, and the failure count is not raised.
    const silent = unjudged.silent.length > 0
    const pushes = silent || (firstUnjudged?.silent.length ?? 0) > 0 ? 'the second ready push' : 'both ready pushes'
    const detail = `${unjudgedChecksText(unjudged)} on ${pushes} of ${head}; the approved code was not changed, and the same head is pushed again on the retry.`
    await pauseThrough(task, 'ready-push', {
      reason: 'infrastructure',
      detail,
      cause: silent ? 'forge-unreadable' : 'other'
    })
    // A refusal leaves this step unrecorded, so the retry runs it again on the same head: a recorded result would
    // send the run on to a Developer turn for a failure that is no code's.
    return {
      exitCode: BACK,
      refused: true,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        readyPushFailures: latestRecord(results)?.readyPushFailures ?? 0,
        decision: { type: 'pause', reason: 'infrastructure', detail },
        outcome: silent ? 'checks-unanswered' : 'checks-timed-out',
        head,
        events
      })
    }
  }
  const failures = (latestRecord(results)?.readyPushFailures ?? 0) + 1
  if (failures >= READY_PUSH_FAILURE_LIMIT) {
    ;(task.bound?.discardHeldVerdicts ?? discardHeldVerdicts)(task.runtimeDir, task.issueNumber, task.reviewRound())
    const stoppedPart = readPushHookStop(gate.output).part
    const cause = testsFailed
      ? `failing test files: ${gate.failed === 'all' ? 'all' : gate.failed.join(', ')}`
      : stoppedPart === null
        ? 'the last one was refused with no failing test named'
        : `the last one was stopped by the ${stoppedPart} step`
    const detail = `the ready push failed ${failures} consecutive times; ${cause}`
    await pauseThrough(task, 'ready-push', { reason: 'ready_push_failed', detail })
    return {
      exitCode: BACK,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        readyPushFailures: failures,
        decision: { type: 'pause', reason: 'ready_push_failed', detail },
        outcome: 'refused',
        head,
        failed: gate.failed,
        events
      })
    }
  }
  return sendBackAfterApproval(
    task,
    results,
    'ready-refused',
    testsFailed
      ? `both reviewers approved ${head}, but the ready push refused it: the selected tests failed.\n\n${failingTestLines(gate)}${failureRulingLines(failureRuling)}\n\nThe ready push runs the selected test files on the approved head through the repository's pre-push hook in ready mode. Run the named failing files before publishing your fix; when the files are unknown, run the full selection.`
      : refusedByHookText(head, gate),
    {
      readyPushFailures: failures,
      outcome: 'refused',
      head,
      selection: gate.selection,
      failed: gate.failed,
      ...(failureRuling ? { failureRuling: recordedFailureRuling(failureRuling) } : {}),
      events
    }
  )
}

/** A ruling as recorded: every file's class, reason and reruns, bounded and sanitized, with the head and base it ruled at. */
function recordedFailureRuling(ruling: ReadyFailureRuling): ReadyFailureRuling {
  return {
    head: ruling.head,
    baseCommit: ruling.baseCommit,
    files: ruling.files.map((file) => ({
      test: sanitizeForgeText(file.test, 300),
      classification: file.classification,
      reason: sanitizeForgeText(file.reason, 300),
      ...(file.names !== undefined ? { names: recordedCaseNames(file.names) } : {}),
      ...(file.budgetKilled !== undefined ? { budgetKilled: recordedCaseNames(file.budgetKilled) } : {}),
      ...(file.changed !== undefined ? { changed: file.changed } : {}),
      ...(file.atHead !== undefined
        ? {
            atHead: {
              attempts: file.atHead.attempts
                .slice(0, ROUND_TEST_HEAD_ATTEMPTS)
                .flatMap((attempt) => recordedAttempt(attempt) ?? []),
              ...(file.atHead.timedOut === true ? { timedOut: true } : {}),
              ...(file.atHead.detail !== undefined ? { detail: sanitizeForgeText(file.atHead.detail, 300) } : {})
            }
          }
        : {}),
      ...recordedBaseRun(file.atBase)
    }))
  }
}

/** What the file-level rule found, appended to a send-back so the Developer sees which files block and why. */
function failureRulingLines(ruling: ReadyFailureRuling | null): string {
  if (ruling === null || ruling.files.length === 0) return ''
  const base = ruling.baseCommit ? ` against base ${ruling.baseCommit.slice(0, 12)}` : ''
  const lines = ruling.files.map(
    (file) =>
      `- ${file.test}: ${file.classification} (${file.reason})${file.names?.length ? `; failing cases: ${file.names.join(', ')}` : ''}`
  )
  return `\n\nThe file-level test rule, at ${ruling.head.slice(0, 12)}${base}; only the blocking files need a fix:\n${lines.join('\n')}`
}

/** A failing file as the selection names it: repository-relative, found among the plan's own tests. */
function plannedTestOf(file: string, gate: ReadyGateResult): string | null {
  const tests = gate.selection?.native?.groups.flatMap((group) => group.tests) ?? []
  return tests.find((test) => file === test || file.endsWith(`/${test}`)) ?? null
}

/**
 * Applies the file-level test rule to a refused ready push. Only a push the hook refused for its tests alone is ruled:
 * a fresh record naming failing files with none of its selected files left unreported, never a deadline stop. A ruling
 * whose every failing file is flaky or pre-existing, made at the exact approved head, turns the gate into a passed one;
 * every other ruling is kept as evidence for the send-back. No classifier, or one that throws, leaves the gate as it was.
 */
async function ruleReadyFailures(
  fns: V2Functions,
  gate: ReadyGateResult,
  head: string,
  started: number,
  signal: AbortSignal | undefined
): Promise<{ gate: ReadyGateResult; ruling: ReadyFailureRuling | null }> {
  if (
    gate.passed ||
    gate.timedOut ||
    gate.failed === 'all' ||
    gate.failed.length === 0 ||
    (gate.unreported ?? []).length > 0 ||
    gate.selection?.native === undefined ||
    !fns.classifyReadyFailures
  )
    return { gate, ruling: null }
  let ruling: ReadyFailureRuling
  try {
    const deadlineMs = fns.readyDeadlineMs?.() ?? DEFAULT_READY_PUSH_TIMEOUT_MINUTES * 60_000
    ruling = await fns.classifyReadyFailures({
      head,
      gate,
      deadlineAt: started + deadlineMs,
      ...(signal ? { signal } : {})
    })
  } catch (error) {
    fns.log?.(
      `ready push: the file-level test rule could not rule: ${error instanceof Error ? error.message : String(error)}`
    )
    return { gate, ruling: null }
  }
  // Every failing file the push named must be ruled at this exact head; one left out keeps the push refused.
  const ruledTests = new Map(ruling.files.map((file) => [file.test, file]))
  const covered =
    ruling.head === head &&
    ruling.files.length > 0 &&
    gate.failed.every((file) => {
      const test = plannedTestOf(file, gate)
      return test !== null && ruledTests.has(test)
    })
  if (!covered || ruling.files.some((file) => file.classification === 'blocking')) return { gate, ruling }
  fns.log?.(
    `ready push: every failing file ruled non-blocking at ${head.slice(0, 12)}: ${ruling.files.map((file) => `${file.test} ${file.classification}`).join(', ')}`
  )
  return { gate: { ...gate, passed: true, failed: [] }, ruling }
}

/** Records how the ready push routed; the decision on this step reads that step's own exit result. */
export function classifyReadyPush(context: ActionContext): { exitCode: number; stdout: string } {
  const pushed = context.results['ready-push']
  if (!pushed) throw new Error('classify-ready-push ran before the ready push recorded a result')
  return ok(isSentBack(pushed) ? 'developer' : 'open-pull-request')
}

/**
 * Opens the pull request from the staged one once the ready push passed, and ends storage pushes for the worktree.
 * A pull request already open (a CI-red fix came back through review) is kept. A staged body the forge's checks
 * refuse sends the Developer back with the refusal.
 */
export async function openPullRequestStep(
  task: TaskInput,
  context: ActionContext
): Promise<{ exitCode: number; stdout: string }> {
  const { results } = context
  const fns = v2Of(task)
  const head = worktreeHeadOf(task) ?? ''
  const loop = loopOf(task, results)
  const previous = latestRecord(results)
  if (fns.verifyReadyHead) {
    const approved = approvedHead(task, results, 'open-pull-request')
    const remote = fns.verifyReadyHead()
    if (head !== approved || remote !== approved)
      return sendBackAfterApproval(
        task,
        results,
        'ready-refused',
        `ready checks covered ${approved}, but before opening the pull request the worktree is at ${head || 'no head'} and the controller repository's task branch is at ${remote ?? 'no head'}.`,
        { outcome: 'refused', head: approved, events: [] },
        { head: remote }
      )
  }
  const forward = async (pr: number, opened: boolean, events: unknown[]) => {
    // Publish the held verdicts before evidence edits or CI reads can observe a verdict-less pull request.
    await createActions(task)['harness.publish']!({
      ...context,
      nodeId: 'publish-ready-for-merge',
      action: 'harness.publish'
    })
    return {
      exitCode: FORWARD,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        counters: previous?.counters ?? NO_COUNTERS,
        decision: { type: opened ? 'pr_opened' : 'pr_kept' },
        pr,
        opened,
        verdictPublication: {
          pr,
          head,
          round: task.reviewRound(),
          manifest: dispatchedManifest(results) ? manifestDigest(dispatchedManifest(results)!) : null
        },
        head,
        events
      })
    }
  }
  const open = requiredRead(fns.findOpenPullRequest)
  if (open !== null) {
    fns.endStoragePushes()
    return forward(open.number, false, [])
  }
  // A draft opened beside the reviewers is this task's pull request: it is made ready rather than opened again.
  const draft = fns.findDraftPullRequest ? requiredRead(fns.findDraftPullRequest) : null
  const stagedBody = safeRead(fns.stagedPullRequest)
  const command = readyGateCommand(results, task.worktreePath)
  const staged =
    stagedBody !== null && command !== null
      ? { ...stagedBody, body: withReadyTestCommand(stagedBody.body, command.command, command.observable) }
      : stagedBody
  if (staged === null) {
    return sendBackAfterApproval(
      task,
      results,
      'ready-refused',
      `both reviewers approved ${head}, but no pull-request body is staged: call open_pull_request with the full PR-report body (in this flow it saves the body, and the driver opens the pull request), then finish your turn.`,
      { outcome: 'no-staged-body', head, events: [] }
    )
  }
  let opened = draft === null ? await fns.openPullRequest(staged) : await promoteDraft(fns, draft.number, staged)
  if (draft !== null && !opened.ok) {
    // Writing the body and marking ready are safe to repeat; a second failure is the code host's, not the Developer's.
    fns.log?.(`draft: ${opened.reason}; trying once more`)
    opened = await promoteDraft(fns, draft.number, staged)
    if (!opened.ok) {
      const detail = `both reviewers approved ${head}, but ${opened.reason}. The approvals are not at fault and no Developer turn was sent; resume once the code host accepts the write.`
      await pauseThrough(task, 'open-pull-request', { reason: 'infrastructure', detail, cause: 'forge-unreadable' })
      return {
        exitCode: BACK,
        stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
          counters: previous?.counters ?? NO_COUNTERS,
          decision: { type: 'pause', reason: 'infrastructure', detail },
          outcome: 'ready-mark-failed',
          head,
          events: []
        })
      }
    }
  }
  if (!opened.ok) {
    return sendBackAfterApproval(
      task,
      results,
      'ready-refused',
      `both reviewers approved ${head}, but the pull request could not open from the staged body: ${opened.reason}\n\nFix the body and call open_pull_request again (it saves the body), then finish your turn.`,
      { outcome: 'open-refused', head, events: [] }
    )
  }
  fns.endStoragePushes()
  return forward(opened.pr, true, [prOpenedEvent(loop, opened.pr, head, opened.url)])
}

/**
 * The Evidence block for the head the ready push passed, written by the loop once the pull request is open. A write
 * that fails transiently is retried once after a short wait; every failed attempt is logged. The CI read step calls
 * it before any CI read and pauses the run on a final failure, so the Developer is never sent back for it.
 */
async function writeEvidenceFor(
  fns: V2Functions,
  pr: number,
  head: string
): Promise<{ written: true } | { written: false; reason: string; error?: unknown } | null> {
  if (!fns.writeEvidence) return null
  const write = fns.writeEvidence
  const attempt = async () => {
    try {
      return await write({ pr, head })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return { ok: false as const, reason, retryable: true, error }
    }
  }
  const logFailure = (reason: string) =>
    fns.log?.(`Evidence write for pull request #${pr} failed: ${reason.replace(/[\r\n]+/g, ' ')}`)
  let written = await attempt()
  if (!written.ok) {
    logFailure(written.reason)
    if (written.retryable) {
      await (fns.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(1000)
      written = await attempt()
      if (!written.ok) logFailure(written.reason)
    }
  }
  return written.ok ? { written: true } : { written: false, reason: written.reason, error: written.error }
}

/**
 * The ready push's test command as the pull-request body names it: the hook's own command text with each selected
 * file as a `./`-prefixed path relative to the task worktree's root, never the worktree's absolute path. The Evidence
 * write still reuses the hook's run per file, since the report engine resolves each relative path against the
 * worktree before comparing it with the hook's recorded absolute ones.
 */
export function readyTestPlanCommand(files: readonly string[], worktreePath: string): string {
  return readyTestCommand(
    files.map((file) => {
      const rel = relative(worktreePath, resolve(worktreePath, file)).split(sep).join('/')
      return rel.startsWith('../') ? rel : `./${rel}`
    })
  )
}

/** The words after the arrow of a deferred head's required-CI line, written by the opening step and the Evidence write alike. */
export const READY_CI_OBSERVABLE = 'the selected tests pass in the required current-head CI check'

/** The test command the passed ready push ran (its selection, worktree-relative), or null when it ran none. */
function readyGateCommand(results: Results, worktreePath: string): { command: string; observable: string } | null {
  const ready = results['ready-push']
  if (!ready || !('stdout' in ready)) return null
  try {
    const record = JSON.parse(String(ready.stdout)) as {
      selection?: SelectionNote | null
      localTests?: 'none' | 'deferred'
      requiredCi?: { workflow: string; check: string } | null
    }
    // Only a head whose selected tests were actually deferred names the required check as its automatic line; a
    // required-CI obligation on a locally tested head never implies that its tests did not run.
    if (record.localTests === 'deferred' && record.requiredCi)
      return {
        command: readyCiPlanCommand(record.requiredCi),
        observable: READY_CI_OBSERVABLE
      }
    // A native run names its own aggregate command: the identities, configurations and context it executed.
    const native = record.selection?.native
    if (native?.command)
      return { command: native.command, observable: 'every selected test passes under its own native runner' }
    if (native) return null
    const selected = record.selection?.selected
    return selected && selected.length > 0
      ? { command: readyTestPlanCommand(selected, worktreePath), observable: 'every selected test file passes' }
      : null
  } catch {
    return null
  }
}

/**
 * The automatic selected-suite line of a Test Plan: a bare test-run line, a native run's aggregate command, a
 * deferred head's required-CI line, or the repository's declared test runner its pre-push hook runs.
 */
export const isTestRunLine = (line: string): boolean => {
  const command = line.split('→')[0]?.trim() ?? ''
  return (
    /^(bun\s+)?test(\s|$)/.test(command) ||
    isNativeRunCommand(command) ||
    isReadyCiCommand(command) ||
    command === ADOPTER_TEST_RUNNER
  )
}

/**
 * The staged body with its Test Plan's test-run line set to `command`, the ready push's own: the Evidence write then
 * reuses that run, cached for the same head, instead of running the tests again. The first fenced block under the
 * Test Plan heading is the command list; its test-run lines become this one line, and every other command stays. A
 * body with no such block is returned unchanged.
 */
export function withReadyTestCommand(
  body: string,
  command: string,
  observable = 'every selected test file passes'
): string {
  const lines = body.split('\n')
  const heading = lines.findIndex((line) => /^#{1,6}\s+test plan\b/i.test(line.trim()))
  if (heading === -1) return body
  let open = -1
  for (let i = heading + 1; i < lines.length; i++) {
    const line = lines[i] as string
    if (/^#{1,6}\s/.test(line.trim())) return body
    if (line.trim().startsWith('```')) {
      open = i
      break
    }
  }
  if (open === -1) return body
  const close = lines.findIndex((line, i) => i > open && line.trim().startsWith('```'))
  if (close === -1) return body
  const kept = lines.slice(open + 1, close).filter((line) => !isTestRunLine(line))
  return [...lines.slice(0, open + 1), `${command} → ${observable}`, ...kept, ...lines.slice(close)].join('\n')
}

/** Records how the opening routed; the decision on this step reads that step's own exit result. */
export function classifyPullRequestOpened(context: ActionContext): { exitCode: number; stdout: string } {
  const opened = context.results['open-pull-request']
  if (!opened) throw new Error('classify-pr-opened ran before the opening recorded a result')
  return ok(isSentBack(opened) ? 'developer' : 'ci')
}

/**
 * The one CI read of the approved head: waited on while pending (the forge gates' own read, `readForgeCi`). Red
 * sends the Developer back with the failing checks, and so does a head the remote does not hold yet, to publish it
 * with no CI read; anything else goes on to publication.
 */
export async function readCiOnce(
  task: TaskInput,
  context: ActionContext
): Promise<{ exitCode: number; stdout: string; refused?: true }> {
  const { results } = context
  const fns = v2Of(task)
  const open = requiredRead(fns.findOpenPullRequest)
  if (open === null) throw new Error(`read-ci-once found no open pull request for branch ${task.branch}`)
  // The Evidence is written first, for the pull request and head the opening step recorded. A write that fails for
  // good pauses the run here as a refusal, which leaves this step unrecorded so the resume runs it again; a recorded
  // result would route the Developer back for a failure that is no code's.
  const opened = openingRecord(results)
  const head = opened?.head ?? worktreeHeadOf(task) ?? ''
  const pr = opened?.pr ?? open.number
  // The live record comes first, written and paused the same way: a line that ran before this pull request was open
  // has its outcome only in the live step's result.
  const unrecorded = await writeLiveRecordFor(task, results, pr, head)
  if (unrecorded !== null) {
    const detail = `the live record for pull request #${pr} at ${head} could not be written: ${unrecorded.reason.replace(/[\r\n]+/g, ' ')}. The pull request stays open; continue the run once the cause is fixed.`
    await pauseThrough(task, 'read-ci-once', {
      reason: 'infrastructure',
      detail,
      cause: 'evidence-not-written',
      ...refusedForLimit(unrecorded.error)
    })
    return { exitCode: BACK, stdout: detail, refused: true }
  }
  const evidence = await writeEvidenceFor(fns, pr, head)
  if (evidence !== null && !evidence.written) {
    const detail = `the Evidence block for pull request #${pr} at ${head} could not be written: ${evidence.reason.replace(/[\r\n]+/g, ' ')}. The pull request stays open; continue the run once the cause is fixed.`
    await pauseThrough(task, 'read-ci-once', {
      reason: 'infrastructure',
      detail,
      cause: 'evidence-not-written',
      ...refusedForLimit(evidence.error)
    })
    return { exitCode: BACK, stdout: detail, refused: true }
  }
  const step = await readCiStep(task, context, open.number)
  if (evidence === null) return step
  try {
    const record = JSON.parse(step.stdout) as Record<string, unknown>
    return { ...step, stdout: JSON.stringify({ ...record, evidence: 'written' }) }
  } catch {
    return step
  }
}

/**
 * Records on the pull request the outcomes the live-check step holds, when they ran on `head`; those of another
 * head are never written. A failed write is tried once more. Answers null once nothing is left to write, else why
 * the record could not be written.
 */
async function writeLiveRecordFor(
  task: TaskInput,
  results: Results,
  pr: number,
  head: string
): Promise<{ reason: string; error: unknown } | null> {
  const entries = liveOutcomesAt(results, head)
  if (entries.length === 0) return null
  const fns = v2Of(task)
  const attempt = async (): Promise<{ reason: string; error: unknown } | null> => {
    try {
      await writeLiveRecord(task, pr, entries)
      return null
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      fns.log?.(`Live record write for pull request #${pr} failed: ${reason.replace(/[\r\n]+/g, ' ')}`)
      return { reason, error }
    }
  }
  if ((await attempt()) === null) return null
  await (fns.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms))))(1000)
  return attempt()
}

/** The line outcomes the live-check step recorded, when it ran them on `head`; none otherwise. */
function liveOutcomesAt(results: Results, head: string): LiveRecordEntry[] {
  const live = results['run-live-checks']
  if (!live || !('stdout' in live)) return []
  try {
    const record = JSON.parse(String(live.stdout)) as { head?: unknown; live?: unknown }
    return record.head === head && Array.isArray(record.live) ? (record.live as LiveRecordEntry[]) : []
  } catch {
    return []
  }
}

/** The pull request number and head the opening step recorded, or null when it recorded neither. */
function openingRecord(results: Results): { pr: number; head: string } | null {
  const opening = results['open-pull-request']
  if (!opening || !('stdout' in opening)) return null
  try {
    const record = JSON.parse(String(opening.stdout)) as { pr?: unknown; head?: unknown }
    return typeof record.pr === 'number' && typeof record.head === 'string' && record.head !== ''
      ? { pr: record.pr, head: record.head }
      : null
  } catch {
    return null
  }
}

async function readCiStep(
  task: TaskInput,
  context: ActionContext,
  prNumber: number
): Promise<{ exitCode: number; stdout: string }> {
  const { results } = context
  const fns = v2Of(task)
  const loop = loopOf(task, results)
  const open = { number: prNumber }
  // A head that owes a required check — its tests deferred or run locally — owes the strict required-CI read; with no
  // strict reader the run refuses to complete rather than fall back to the generic read.
  const owed = requiredCiOwed(results)
  if (owed !== null) {
    if (fns.readRequiredCi)
      return withCiProgress(fns, (progress) => readRequiredCiStep(task, context, open.number, owed, progress))
    const detail = `the head ${owed.head} owes the required check ${owed.check} (${owed.workflow}), and this driver has no strict required-CI reader, so no CI read can complete the run; the generic check read never stands in for it. Resume under a driver that reads required CI.`
    await pauseThrough(task, 'read-ci-once', { reason: 'infrastructure', detail, cause: 'ci-setup-failed' })
    return {
      exitCode: BACK,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        decision: { type: 'pause', reason: 'infrastructure', detail },
        head: owed.head,
        requiredCi: owed,
        conclusion: 'pending',
        failingChecks: [],
        events: []
      })
    }
  }
  const now = nowOf(fns)
  const started = now()
  // The forge gates' read, given this step's own earlier record and no local gate to skip on.
  const read = await readForgeCi(task, {
    ...context,
    results: ciReadResults(results)
  })
  const waitMs = Math.max(0, now() - started)
  const ci = JSON.parse(read.stdout) as {
    head: string | null
    conclusion: 'green' | 'red' | 'pending' | 'skipped' | 'unpushed'
    failingChecks: string[]
    failingCheckNames?: string[]
  }
  const head = ci.head ?? worktreeHeadOf(task) ?? ''
  if (ci.conclusion === 'unpushed')
    return sendBackAfterApproval(
      task,
      results,
      'unpushed',
      `The head ${head} is not on the remote branch, so no CI has run on it. Publish it with publish_changes on this SAME branch.`,
      ci
    )
  const events = [
    ciResultReadEvent(loop, {
      pr: open.number,
      head,
      conclusion: ci.conclusion,
      failingChecks: ci.failingCheckNames ?? [],
      waitMs
    })
  ]
  if (ci.conclusion !== 'red') {
    const previous = latestRecord(results)
    return {
      exitCode: FORWARD,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        counters: previous?.counters ?? NO_COUNTERS,
        decision: { type: 'ci_green' },
        ...ci,
        events
      })
    }
  }
  return sendBackAfterApproval(
    task,
    results,
    'ci-red',
    `CI is red on pull request #${open.number} at ${head}. Failing check-run(s): ${ci.failingChecks.length > 0 ? ci.failingChecks.join(', ') : '(unknown)'}. Fix the failing check(s), commit, and publish the fix with publish_changes on this SAME branch — the pull request is open, so this push runs the selected tests.${uncausedRedCheckSentence()}${failureExcerptsOnHead(task, fns, head)}`,
    { ...ci, events }
  )
}

/**
 * What every red-CI send-back says about a failure the change did not cause. "At most one": the recheck of an
 * unchanged head asks no rerun when the head no longer reads red, or when the owed check is not the red one.
 */
export function uncausedRedCheckSentence(): string {
  return ' If the failure is not caused by your change, change nothing and report the turn completed: the loop then asks the code host for at most one rerun of the failed jobs on this head, and a check that is still red afterwards stops the run for a person.'
}

/** The required CI the ready push's record binds to its head — deferred or locally tested — or null when none is owed. */
export function requiredCiOwed(results: Results): { workflow: string; check: string; head: string } | null {
  const ready = results['ready-push']
  if (!ready || !('stdout' in ready)) return null
  try {
    const record = JSON.parse(String(ready.stdout)) as {
      requiredCi?: { workflow?: unknown; check?: unknown; head?: unknown } | null
    }
    const owed = record.requiredCi
    return owed && typeof owed.workflow === 'string' && typeof owed.check === 'string' && typeof owed.head === 'string'
      ? { workflow: owed.workflow, check: owed.check, head: owed.head }
      : null
  } catch {
    return null
  }
}

/** One failure, as the send-back and pause details name it. */
const describeFailure = (failure: ClassifiedFailure): string =>
  `${failure.job} (job ${failure.jobId}${failure.step ? `, step "${failure.step}"` : ''}${failure.url ? `, ${failure.url}` : ''}${failure.diagnostic ? `: ${failure.diagnostic}` : ''})`

/** A head's red that is only the code host's silence: its failed jobs, and the workflow runs to ask to run again. */
type SilentRed = { jobs: { id: number; name: string }[]; runIds: number[] }

/**
 * Whether everything that failed on `head` is red only because the code host gave no answer; null makes it an ordinary
 * red. Every failed job's own log must show it (`readJobSilentHost`), and only those jobs' own workflow runs are asked
 * to run again, so an advisory run, which the failing list leaves out, is never touched. A failed workflow run has no
 * log: it is covered only when it is one of those runs and had a failing job. `seen` keeps each job's answer, since a
 * completed job's log never changes.
 */
function silentRedOn(task: TaskInput, fns: V2Functions, head: string, seen: Map<number, boolean>): SilentRed | null {
  const failing = requiredRead(() => (task.bound?.fetchFailingCheckRuns ?? fetchFailingCheckRuns)(head)) ?? []
  const jobs = failing.filter((run) => run.detail === undefined)
  if (jobs.length === 0) return null
  const read = fns.readJobSilentHost ?? ((jobId: number) => readJobRedOnlyForSilentHost(jobId))
  for (const job of jobs) {
    let silent = seen.get(job.id)
    if (silent === undefined) {
      silent = safeRead(() => read(job.id)) === true
      seen.set(job.id, silent)
    }
    if (!silent) return null
  }
  // A job with no known workflow run cannot be asked to run again.
  if (jobs.some((job) => job.workflowRunId === undefined)) return null
  const runIds = [...new Set(jobs.map((job) => job.workflowRunId as number))]
  const uncovered = failing.some(
    (run) => run.detail !== undefined && (!runIds.includes(run.id) || run.detail.includes('with no failing job'))
  )
  if (uncovered) return null
  return { jobs: jobs.map((job) => ({ id: job.id, name: job.name })), runIds }
}

/** The wait before each rerun of a silent red, from when that red was first seen; its length is the most ever asked. */
const SILENT_RERUN_WAITS_MS = [60_000, 180_000, 300_000] as const

/** One rerun request of a silent red. `round` counts the reruns of its head; one rerun may name several runs. */
type SilentRerun = { head: string; runId: number; checkRunIds: number[]; round: number; refused?: true }

const silentRerunsPath = (task: TaskInput): string =>
  join(task.runtimeDir, ENGINE_RUNS_DIRNAME, String(task.issueNumber), 'silent-reruns.json')

/** The reruns asked so far, kept in the task's run folder; null when the file is there and cannot be read. */
function readSilentReruns(task: TaskInput): SilentRerun[] | null {
  const valid = (entry: SilentRerun) =>
    typeof entry?.head === 'string' &&
    typeof entry.runId === 'number' &&
    typeof entry.round === 'number' &&
    Array.isArray(entry.checkRunIds)
  try {
    const parsed = JSON.parse(readFileSync(silentRerunsPath(task), 'utf8')) as unknown
    return Array.isArray(parsed) && (parsed as SilentRerun[]).every(valid) ? (parsed as SilentRerun[]) : null
  } catch (error) {
    return (error as { code?: string }).code === 'ENOENT' ? [] : null
  }
}

function writeSilentReruns(task: TaskInput, requests: SilentRerun[]): void {
  mkdirSync(dirname(silentRerunsPath(task)), { recursive: true })
  writeFileSync(silentRerunsPath(task), JSON.stringify(requests), { mode: 0o600 })
}

/**
 * The reruns of a silent red over one wait's polls: each call waits, asks the code host to run the failed jobs again,
 * or says why the run must pause. A request is on disk before it is made, so a restarted driver goes on counting; it
 * stays out of the ledger of the required check's own reruns.
 */
function silentRerunner(task: TaskInput, fns: V2Functions, head: string, wallNow: () => number) {
  let firstSeen: { red: string; at: number } | null = null
  return (silent: SilentRed): { waiting: string } | { pause: string } => {
    const names = silent.jobs.map((job) => `${sanitizeForgeText(job.name, 200)} (job ${job.id})`).join(', ')
    const what = `The check(s) ${names} on ${head}, workflow run(s) ${silent.runIds.join(', ')}, are red only because the code host gave no answer`
    const requests = readSilentReruns(task)
    if (requests === null)
      return {
        pause: `${what}, and the file of reruns already asked (${silentRerunsPath(task)}) cannot be read, so none is asked. No Developer turn was sent; repair the file or rerun the check yourself, then resume.`
      }
    const ofHead = requests.filter((request) => request.head === head)
    const asked = new Set(ofHead.map((request) => request.round)).size
    const checkRunIds = silent.jobs.map((job) => job.id).sort((a, b) => a - b)
    // While a red check run is one a rerun was asked for, its failure is the old one and never that rerun's result.
    if (ofHead.some((request) => !request.refused && request.checkRunIds.some((id) => checkRunIds.includes(id))))
      return { waiting: `rerun ${asked} of the failed jobs on ${head} is not visible yet` }
    const wait = SILENT_RERUN_WAITS_MS[asked]
    if (wait === undefined)
      return {
        pause: `${what}, still after ${asked} reruns were asked. No Developer turn was sent; rerun the check once the code host answers, then resume.`
      }
    const red = checkRunIds.join(',')
    if (firstSeen?.red !== red) firstSeen = { red, at: wallNow() }
    if (wallNow() - firstSeen.at < wait) return { waiting: `${what}; rerun ${asked + 1} waits ${wait / 60_000} min` }
    const round = asked + 1
    const made: SilentRerun[] = []
    for (const runId of silent.runIds) {
      made.push({ head, runId, checkRunIds, round })
      writeSilentReruns(task, [...requests, ...made])
      fns.log?.(
        `asking the code host to run the failed jobs of run ${runId} again on ${head} (rerun ${round} of ${SILENT_RERUN_WAITS_MS.length}), no answer from it in ${names}`
      )
      try {
        ;(task.bound?.rerunFailedWorkflowJobs ?? rerunFailedWorkflowJobs)(runId)
      } catch (error) {
        writeSilentReruns(task, [...requests, ...made.map((request) => ({ ...request, refused: true as const }))])
        const why = sanitizeForgeText(
          (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '',
          300
        )
        return {
          pause: `${what}, and the code host refused to rerun run ${runId}: ${why}. Reruns asked: ${round}. No Developer turn was sent; rerun the check yourself, then resume.`
        }
      }
    }
    return { waiting: `rerun ${round} of the failed jobs on ${head} was asked` }
  }
}

/**
 * The CI read of a head that owes a required check, whether its ready push deferred its selected tests or ran them locally (version 2 only). Polled within the gate poll
 * budget, each poll reads two things: the strict required-CI verdict (`readRequiredCi` — the configured workflow's
 * latest attempt for exactly this head, its required check completed `success`) and the ordinary mechanical
 * conclusion, so another required check's failure is never hidden behind a green test check. A completed failing job
 * is reacted to at once. Code failures (assertion, lint, typecheck, policy, security) go back to the Developer;
 * recognized setup or provider failures, unclassified failures and a stalled queue or run pause for the Operator with
 * the head, job, URL and diagnostic unless the first-red recovery can rerun the job. After an unchanged Developer
 * turn, a fresh red is rerun once per head, then pauses if it reads red again. Green only on both; pending
 * past the budget pauses, and never reads green. During publication, a CONFLICTING pull request — read once
 * before the wait and once on each pending poll — goes back to the Developer as a conflict, since no CI ever starts
 * on it. An unchanged-head recheck leaves mergeability to publication so it can read CI even if the base moved.
 * The time bounds read the provider's own timestamps, and the
 * obligation itself sits in the ready push's checkpointed record, so a restarted run resumes the same read.
 */
async function readRequiredCiStep(
  task: TaskInput,
  context: ActionContext,
  pr: number,
  owed: { workflow: string; check: string; head: string },
  /** The wait's progress lines, from what each read already saw: no read of their own, no say in any decision. */
  progress: CiProgress | null = null,
  recheck?: UnchangedCiHead
): Promise<{ exitCode: number; stdout: string }> {
  const { results } = context
  const fns = v2Of(task)
  const loop = loopOf(task, results)
  const now = nowOf(fns)
  const started = now()
  // The head's rerun requests, shared with the generic CI read and the draft's own wait, and checkpointed with every
  // record this step writes.
  const draftReruns = draftRerunsOf(task)
  let ledger: RerunLedger = mergeRerunLedgers(recordedRerunLedger(results), draftReruns)
  // A head whose failed jobs the draft's wait already ran again is not rerun a second time.
  const rerunOnDraft = draftReruns.some((intent) => intent.head === owed.head)
  // The intents this execution has asked for, so a checkpointed one is the only kind asked again.
  const askedHere = new Set<string>()
  const base: { head: string; requiredCi: typeof owed; rerunLedger: RerunLedger } = {
    head: owed.head,
    requiredCi: owed,
    rerunLedger: ledger
  }
  // The recheck observes a previously published commit. Publication still requires both refs to match.
  if (!recheck) {
    const head = worktreeHeadOf(task)
    const remote = requiredRead(task.remoteHead)
    if (head !== owed.head || remote !== owed.head)
      return sendBackAfterApproval(
        task,
        results,
        'unpushed',
        `The head ${owed.head}, which owes the required check, is not the published head (worktree ${head ?? 'unreadable'}, remote ${remote ?? 'nothing'}), so its required CI cannot complete the run. Publish your work with publish_changes on this SAME branch.`,
        { ...base, conclusion: 'unpushed', failingChecks: [] }
      )
  }
  const pause = async (
    detail: string,
    extra: Record<string, unknown>,
    why: 'infrastructure' | 'poll-budget' = 'infrastructure',
    cause: PauseCause = 'ci-not-finished',
    error?: unknown
  ) => {
    // A stalled job already has its own queue or ceiling line.
    if (extra.stalled === undefined) progress?.paused(detail, why)
    if (recheck)
      return pauseOnUnchangedCiHead(task, results, recheck, recheck.autoRerun?.checks ?? [], detail, cause, error)
    await pauseThrough(task, 'read-ci-once', {
      reason: 'infrastructure',
      detail,
      cause,
      ...refusedForLimit(error)
    })
    return {
      exitCode: BACK,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        decision: { type: 'pause', reason: 'infrastructure', detail },
        ...base,
        conclusion: 'pending',
        failingChecks: [],
        ...extra,
        events: [
          ciResultReadEvent(loop, {
            pr,
            head: owed.head,
            conclusion: 'pending',
            failingChecks: [],
            waitMs: Math.max(0, now() - started)
          })
        ]
      })
    }
  }
  // The forge starts no pull-request workflow on a head that conflicts with its base, so a conflict is read on its
  // own — one read, never a poll — and sent back as the publication step's mergeability check sends it: the
  // conflicting files, the default branch's tip for the repair, and the reviewed baseline read before the held
  // verdicts go. Only CONFLICTING sends back; UNKNOWN and MERGEABLE leave the wait as it was.
  const readMergeable = task.bound?.fetchMergeableState ?? fetchMergeableState
  const conflictSendBack = (): { exitCode: number; stdout: string } | null => {
    const mergeable = requiredRead(() => readMergeable(pr))
    if (mergeable !== 'CONFLICTING') return null
    const files = (task.bound?.fetchConflictingFiles ?? fetchConflictingFiles)('main', task.branch)
    const baseline = heldVerdictBodies(results) ?? safeRead(() => fns.readPostedVerdicts?.(pr) ?? null)
    ;(task.bound?.discardHeldVerdicts ?? discardHeldVerdicts)(task.runtimeDir, task.issueNumber, task.reviewRound())
    const previous = latestRecord(results)
    const mainTip = safeRead(fns.readMainTip)
    return {
      exitCode: BACK,
      stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
        counters: { ...(previous?.counters ?? NO_COUNTERS), stallCheck: null },
        sendBack: { kind: 'conflict', headBefore: owed.head, files, mainTip, baseline },
        decision: { type: 'dispatch_developer' },
        ...base,
        conclusion: 'pending',
        failingChecks: [],
        mergeable,
        files
      })
    }
  }
  if (!recheck) {
    const conflictBefore = conflictSendBack()
    if (conflictBefore !== null) return conflictBefore
  }
  const readGeneric = task.bound?.fetchCiConclusion ?? fetchCiConclusion
  const poll = gatePollOf(task)
  const wallNow = fns.wallNow ?? (() => Date.now())
  let last = 'no read completed'
  // A `rerun` ruling that continued the run asks the code host for one rerun of the red head's failed jobs, once per
  // ruling: a replayed or resumed execution finds the recorded ask, reads CI again and never asks twice. The kind
  // comes from the controller's own continuation record, never from ruling text.
  let continuation: Continuation | null | undefined
  const askedByRuling = async (
    unchanged: UnchangedCiHead,
    runId: number,
    redAttempt: number
  ): Promise<'none' | 'waiting' | 'asked-now'> => {
    if (continuation === undefined) {
      try {
        continuation = (await fns.readContinuation?.()) ?? null
      } catch (err) {
        continuation = null
        fns.log?.(
          `the ruling that continued the run could not be read, so no rerun is asked: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`
        )
      }
    }
    if (continuation === null || continuation.kind !== 'rerun') return 'none'
    unchanged.rulingRerun ??= recordedRulingRerun(results, continuation.rulingId) ?? undefined
    const known = unchanged.rulingRerun
    if (known !== undefined)
      return known.refused === undefined &&
        known.head === owed.head &&
        known.runId === runId &&
        redAttempt <= known.attemptBefore
        ? 'waiting'
        : 'none'
    const rulingRerun: RulingRerun = {
      rulingId: continuation.rulingId,
      head: owed.head,
      runId,
      attemptBefore: redAttempt
    }
    unchanged.rulingRerun = rulingRerun
    try {
      ;(task.bound?.rerunFailedWorkflowJobs ?? rerunFailedWorkflowJobs)(runId)
    } catch (err) {
      rulingRerun.refused = err instanceof Error ? err.message.split('\n')[0] : String(err)
      fns.log?.(
        `the code host refused to rerun run ${runId} of ${owed.check} on ${owed.head} for ruling ${continuation.rulingId}: ${rulingRerun.refused}; the pause stays`
      )
      return 'none'
    }
    fns.log?.(
      `ruling ${continuation.rulingId} asked the code host to rerun run ${runId} of ${owed.check} on ${owed.head}`
    )
    return 'asked-now'
  }
  // The one automatic rerun of an unchanged red head, once per head: a replayed or resumed execution finds the recorded
  // ask and never asks again. It stays out of the external-failure ledger, whose per-head cap governs the first red.
  const askedAutomatically = (
    unchanged: UnchangedCiHead,
    runId: number,
    redAttempt: number,
    checks: string[]
  ): 'none' | 'waiting' | 'asked-now' => {
    if (rerunOnDraft) return 'none'
    unchanged.autoRerun ??= recordedAutoRerun(results, owed.head) ?? undefined
    const known = unchanged.autoRerun
    if (known !== undefined)
      return known.refused === undefined &&
        known.attemptBefore !== null &&
        known.runIds.includes(runId) &&
        redAttempt <= known.attemptBefore
        ? 'waiting'
        : 'none'
    const autoRerun: AutoRerun = { head: owed.head, runIds: [runId], attemptBefore: redAttempt, checks }
    unchanged.autoRerun = autoRerun
    try {
      ;(task.bound?.rerunFailedWorkflowJobs ?? rerunFailedWorkflowJobs)(runId)
    } catch (err) {
      autoRerun.refused = err instanceof Error ? err.message.split('\n')[0] : String(err)
      fns.log?.(
        `the code host refused the one automatic rerun of run ${runId} on ${owed.head} (${checks.join('; ') || owed.check}): ${autoRerun.refused}; the pause stays`
      )
      return 'none'
    }
    fns.log?.(
      `asked the code host for the one automatic rerun of run ${runId} on ${owed.head}; failed checks: ${checks.join('; ') || owed.check}`
    )
    return 'asked-now'
  }
  const silentJobs = new Map<number, boolean>()
  const rerunSilent = silentRerunner(task, fns, owed.head, wallNow)
  for (let attempt = 1; attempt <= poll.gatePollMaxAttempts; attempt++) {
    let view: RequiredCiView | null = null
    const read = fns.readRequiredCi!({ ...owed, now: wallNow() }, (seen) => {
      view = seen
      progress?.observe(seen)
    })
    // A required check skipped while the pull request was a draft is no failure of the head: its new run is awaited.
    const strict: RequiredCiRead = skippedForDraftOnly(fns, owed, read, view)
      ? { state: 'pending', detail: `${owed.check} was skipped for the draft; its new run is awaited` }
      : read
    progress?.result(strict)
    // A required-CI read that failed after its bound is not the tests passing, not failing and not pending: it is an
    // infrastructure stop that names the read and the bound it spent (the retry owner's own message).
    if (strict.state === 'unreadable')
      return pause(
        `the required CI on ${owed.head} could not be read: ${strict.detail}. No Developer turn was sent and nothing was rerun; once the forge answers, resume — only a successful run on this head completes the task.`,
        { unreadable: strict.detail },
        'infrastructure',
        'forge-unreadable',
        strict.error
      )
    const generic = requiredRead(() => readGeneric(owed.head)) ?? 'pending'
    // A failing read of the run attempt a rerun was requested from is that attempt's old failure, never the rerun's
    // result: the rerun is read only once the forge shows a later attempt. A request whose acknowledgement was lost
    // leaves the attempt unchanged, so the same intent (same head, run and attempt) is asked again, never a new one.
    const redAttempt = strict.state === 'red' ? (strict.runAttempt ?? 1) : 0
    const awaiting =
      strict.state === 'red'
        ? ledger.find(
            (intent) => intent.head === owed.head && intent.runId === strict.runId && intent.attemptBefore >= redAttempt
          )
        : undefined
    if (strict.state === 'red' && awaiting !== undefined) {
      // An intent this execution did not make came from the checkpoint: the forge never showed its rerun, so the
      // acknowledgement (or the request) was lost, and the same intent is asked once more in this execution.
      const key = `${awaiting.head}#${awaiting.runId}#${awaiting.attemptBefore}`
      if (!recheck && !askedHere.has(key)) {
        askedHere.add(key)
        try {
          ;(task.bound?.rerunFailedWorkflowJobs ?? rerunFailedWorkflowJobs)(awaiting.runId)
        } catch {
          // Refused while the run is still being rerun or finishing: the rerun is in flight.
        }
      }
      last = `the rerun of run ${strict.runId} asked from attempt ${awaiting.attemptBefore} is not visible yet; attempt ${redAttempt}'s failure is not its result`
      if (attempt < poll.gatePollMaxAttempts) await poll.sleep(poll.gatePollIntervalMs)
      continue
    }
    if (strict.state === 'red') {
      if (recheck) {
        const asked = await askedByRuling(recheck, strict.runId, redAttempt)
        if (asked !== 'none') {
          last =
            asked === 'waiting'
              ? `the rerun of run ${strict.runId} the ruling asked from attempt ${redAttempt} is not visible yet; attempt ${redAttempt}'s failure is not its result`
              : `the ruling's rerun was asked for run ${strict.runId} from attempt ${redAttempt}`
          if (attempt < poll.gatePollMaxAttempts) await poll.sleep(poll.gatePollIntervalMs)
          continue
        }
        if (continuation?.kind !== 'rerun') {
          const auto = askedAutomatically(recheck, strict.runId, redAttempt, strict.failures.map(describeFailure))
          if (auto !== 'none') {
            last =
              auto === 'waiting'
                ? `the one automatic rerun of run ${strict.runId} asked from attempt ${redAttempt} is not visible yet; attempt ${redAttempt}'s failure is not its result`
                : `the one automatic rerun was asked for run ${strict.runId} from attempt ${redAttempt}`
            if (attempt < poll.gatePollMaxAttempts) await poll.sleep(poll.gatePollIntervalMs)
            continue
          }
          const autoAsked = recheck.autoRerun
          if (autoAsked !== undefined) {
            const named = strict.failures.map(describeFailure).join('; ')
            return pauseOnUnchangedCiHead(
              task,
              results,
              recheck,
              strict.failures.map(describeFailure),
              autoAsked.refused === undefined
                ? `The Developer turn answering a red CI left the head at ${recheck.head}, and the one automatic rerun asked for run ${autoAsked.runIds.join(', ')} of ${owed.check} read red again (run ${strict.runId}, attempt ${redAttempt}). Failing: ${named}. Fix the runner or rerun the check, then resume.`
                : `The Developer turn answering a red CI left the head at ${recheck.head}, and the code host refused the one automatic rerun asked for run ${strict.runId} of ${owed.check}: ${autoAsked.refused}. Failing: ${named}. Rerun the check yourself or fix the runner, then resume.`
            )
          }
        }
        const refusal = recheck.rulingRerun?.refused
        return pauseOnUnchangedCiHead(
          task,
          results,
          recheck,
          strict.failures.map(describeFailure),
          refusal === undefined
            ? undefined
            : `The Developer turn answering a red CI left the head at ${recheck.head}, and the code host refused the rerun the ruling asked for run ${strict.runId} of ${owed.check}: ${refusal}. Failing: ${strict.failures.map(describeFailure).join('; ')}. Rerun the check yourself or fix the runner, then resume.`
        )
      }
      const code = strict.failures.filter((failure) => failure.kind === 'code')
      const external = code.length === 0 && strict.failures.every((failure) => failure.kind === 'infrastructure')
      if (external) {
        // Controller evidence ties this failure to the runner or provider (the setup step or allowlisted diagnostic
        // that classified it), not to the task change: its failed jobs rerun, at most twice per head in all.
        const spent = rerunsSpent(ledger, owed.head, { runId: strict.runId, runAttempt: redAttempt })
        const evidence = strict.failures
          .map((failure) => `${failure.job}: ${failure.diagnostic ?? failure.kind}`)
          .join('; ')
        if (rerunOnDraft || spent >= MAX_EXTERNAL_RERUNS_PER_HEAD)
          return pause(
            `${externalRerunCapDetail(owed.head, [owed.check], spent, ledger, { runId: strict.runId, runUrl: strict.runUrl, check: owed.check })} Failing: ${strict.failures.map(describeFailure).join('; ')}.`,
            { failures: strict.failures, runId: strict.runId, rerunAttempts: spent },
            'infrastructure',
            'ci-setup-failed'
          )
        let requested = true
        try {
          ;(task.bound?.rerunFailedWorkflowJobs ?? rerunFailedWorkflowJobs)(strict.runId)
        } catch (err) {
          // Refused (the run is still finishing, or the forge said no): nothing was requested, so nothing is spent.
          requested = false
          last = `the forge refused to rerun run ${strict.runId} of ${owed.check} on ${owed.head}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`
        }
        if (requested) {
          askedHere.add(`${owed.head}#${strict.runId}#${redAttempt}`)
          ledger = mergeRerunLedgers(ledger, [
            {
              head: owed.head,
              check: owed.check,
              runId: strict.runId,
              attemptBefore: redAttempt,
              source: 'strict',
              evidence
            }
          ])
          base.rerunLedger = ledger
          last = `rerun ${spent + 1} of ${MAX_EXTERNAL_RERUNS_PER_HEAD} asked for run ${strict.runId} from attempt ${redAttempt}`
        }
        if (attempt < poll.gatePollMaxAttempts) await poll.sleep(poll.gatePollIntervalMs)
        continue
      }
      if (code.length === 0) {
        const named = strict.failures.map(describeFailure).join('; ')
        return pause(
          `the required check ${owed.check} failed on ${owed.head} for a reason the driver reads as ${strict.failures.some((f) => f.kind === 'infrastructure') ? 'a CI setup or provider failure' : 'unclassified'}: ${named}. Run ${strict.runUrl ?? strict.runId}. No Developer turn was sent and nothing was rerun; rerun the job or fix the runner, then resume — only a successful run on this head completes the task.`,
          { failures: strict.failures, runId: strict.runId },
          'infrastructure',
          'ci-setup-failed'
        )
      }
      const failingChecks = code.map(describeFailure)
      const failingCheckNames = code.map((failure) => failure.job)
      return sendBackAfterApproval(
        task,
        results,
        'ci-red',
        `The required check ${owed.check} is red on pull request #${pr} at ${owed.head}. Failing job(s): ${failingChecks.join(', ')}. Fix them, commit, and publish the fix with publish_changes on this SAME branch.${uncausedRedCheckSentence()}${failureExcerptsOnHead(task, fns, owed.head, progress?.excerpt)}`,
        {
          ...base,
          conclusion: 'red',
          failingChecks,
          failingCheckNames,
          failures: strict.failures,
          events: [
            ciResultReadEvent(loop, {
              pr,
              head: owed.head,
              conclusion: 'red',
              failingChecks: failingCheckNames,
              waitMs: Math.max(0, now() - started)
            })
          ]
        }
      )
    }
    if (strict.state === 'stalled')
      return pause(
        `${strict.detail} (${strict.url ?? `job ${strict.jobId}`}); the ${strict.bound === 'queue' ? 'queue' : 'execution'} bound is not a code failure. No Developer turn was sent and nothing was rerun; resolve the runner, then resume — only a successful run on this head completes the task.`,
        { stalled: strict.bound, jobId: strict.jobId }
      )
    const silent = generic === 'red' ? silentRedOn(task, fns, owed.head, silentJobs) : null
    if (silent !== null) {
      // Nothing a Developer could change: the code host is asked to run the failed jobs again.
      const step = rerunSilent(silent)
      if ('pause' in step) return pause(step.pause, {}, 'infrastructure', 'forge-unreadable')
      last = step.waiting
      if (!recheck && strict.state === 'pending') {
        const conflict = conflictSendBack()
        if (conflict !== null) return conflict
      }
      if (attempt < poll.gatePollMaxAttempts) await poll.sleep(poll.gatePollIntervalMs)
      continue
    }
    if (generic === 'red') {
      // Another required mechanical check failed: the ordinary CI send-back, with its failing checks.
      const failingRuns =
        requiredRead(() => (task.bound?.fetchFailingCheckRuns ?? fetchFailingCheckRuns)(owed.head)) ?? []
      const failingChecks = failingRuns.map(describeFailingCheckRun)
      if (recheck) return pauseOnUnchangedCiHead(task, results, recheck, failingChecks)
      const failingCheckNames = failingRuns.map((run) => run.name)
      return sendBackAfterApproval(
        task,
        results,
        'ci-red',
        `CI is red on pull request #${pr} at ${owed.head}. Failing check-run(s): ${failingChecks.length > 0 ? failingChecks.join(', ') : '(unknown)'}. Fix the failing check(s), commit, and publish the fix with publish_changes on this SAME branch.${uncausedRedCheckSentence()}${failureExcerptsOnHead(task, fns, owed.head, progress?.excerpt)}`,
        {
          ...base,
          conclusion: 'red',
          failingChecks,
          failingCheckNames,
          events: [
            ciResultReadEvent(loop, {
              pr,
              head: owed.head,
              conclusion: 'red',
              failingChecks: failingCheckNames,
              waitMs: Math.max(0, now() - started)
            })
          ]
        }
      )
    }
    // A green read stands only for exactly the owed head, workflow and check; any other is not this head's proof.
    const matches =
      strict.state === 'green' &&
      strict.identity.head === owed.head &&
      strict.identity.workflow === owed.workflow &&
      strict.identity.check === owed.check
    if (matches && generic === 'green') {
      const previous = latestRecord(results)
      return {
        exitCode: FORWARD,
        stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
          counters: previous?.counters ?? NO_COUNTERS,
          decision: { type: 'ci_green' },
          ...base,
          conclusion: 'green',
          failingChecks: [],
          // The run and check that satisfied the required tests, kept with the current head.
          requiredCiIdentity: strict.identity,
          events: [
            ciResultReadEvent(loop, {
              pr,
              head: owed.head,
              conclusion: 'green',
              failingChecks: [],
              waitMs: Math.max(0, now() - started)
            })
          ]
        })
      }
    }
    last =
      strict.state !== 'green'
        ? strict.detail
        : matches
          ? `${owed.check} passed; other checks are ${generic}`
          : `a green read names ${strict.identity.check} (${strict.identity.workflow}) on ${strict.identity.head}, not the owed check on this head`
    if (!recheck && strict.state === 'pending') {
      const conflict = conflictSendBack()
      if (conflict !== null) return conflict
    }
    if (attempt < poll.gatePollMaxAttempts) await poll.sleep(poll.gatePollIntervalMs)
  }
  return pause(
    `the required CI on ${owed.head} did not complete within the poll budget (${last}); pending never counts as the tests passing. Resume once it completes.`,
    {},
    'poll-budget'
  )
}

/**
 * What a pause hands on from a failed read: its error when the code host refused it for the request limit, so the
 * handoff waits for the reset. A read refused for any other reason pauses with the step's own facts alone.
 */
function refusedForLimit(error: unknown): { error?: Error } {
  const refused = forgeRateLimitErrorOf(error)
  return refused === undefined ? {} : { error: refused }
}

/** Whether a red strict read is only jobs skipped for a draft that still wait for their new run. */
function skippedForDraftOnly(
  fns: V2Functions,
  owed: { workflow: string; head: string },
  read: RequiredCiRead,
  view: RequiredCiView | null
): boolean {
  if (read.state !== 'red' || !fns.skippedForDraft || view === null) return false
  return read.failures.every((failure) => {
    const job = view.jobs?.find((candidate) => candidate.id === failure.jobId)
    return (
      job?.conclusion === 'skipped' &&
      fns.skippedForDraft!(
        owed.head,
        { conclusion: job.conclusion, startedAt: job.started_at, runCreatedAt: view.run?.created_at ?? null },
        owed.workflow
      )
    )
  })
}

/**
 * Runs a required-CI wait (the draft's, or the one after approval) with its progress, when the driver log takes progress lines: the tracker the wait feeds
 * its reads to, its 60-second line on a timer, and on the way out the held failed-job lines and the timer's end. None
 * of it can throw into the wait or change what it returns.
 */
export async function withCiProgress<T>(
  fns: V2Functions,
  wait: (progress: CiProgress | null) => Promise<T>
): Promise<T> {
  if (!fns.progressMoment) return wait(null)
  const progress = createCiProgress(fns.progressMoment, fns.wallNow ?? (() => Date.now()))
  let stopSummary: () => void = () => {}
  try {
    stopSummary = (fns.progressEvery ?? everyInterval)(() => progress.summary(), PROGRESS_SUMMARY_INTERVAL_MS)
  } catch {
    // No 60-second line; the wait itself is unchanged.
  }
  try {
    return await wait(progress)
  } finally {
    progress.flush()
    try {
      stopSummary()
    } catch {
      // The timer is the wait's own; it never fails the step.
    }
  }
}

/** `setInterval` with its timer unreferenced, so a pending line never keeps the driver alive. */
function everyInterval(fn: () => void, ms: number): () => void {
  const timer = setInterval(fn, ms)
  timer.unref?.()
  return () => clearInterval(timer)
}

/**
 * The failure lines of each failed job on `head`, rendered for the send-back prompt under the check's name. A job's log
 * is read only for a check that failed (a failed workflow run is no job, so it has none), each excerpt is bounded and
 * the total is too; a log that cannot be read keeps its check's name and says so.
 */
function failureExcerptsOnHead(
  task: TaskInput,
  fns: V2Functions,
  head: string,
  /** Shown each excerpt this send-back read, for the CI wait's progress; it reads nothing of its own. */
  onExcerpt?: (check: string, excerpt: string | null) => void
): string {
  const read = fns.readCheckExcerpt ?? ((jobId: number, max: number) => readFailedCheckExcerpt(jobId, max))
  let runs: { name: string; id: number; detail?: string }[]
  try {
    runs = (task.bound?.fetchFailingCheckRuns ?? fetchFailingCheckRuns)(head)
  } catch {
    return ''
  }
  const parts: string[] = []
  let remaining = MAX_FAILURE_EXCERPT_TOTAL_CHARS
  for (const run of runs) {
    if (run.detail !== undefined) continue
    const check = sanitizeForgeText(run.name, 200)
    if (remaining <= 0) {
      parts.push(`Failure lines of \`${check}\` (run ${run.id}): omitted, the other checks' excerpts fill the prompt.`)
      continue
    }
    let excerpt: string | null
    try {
      excerpt = read(run.id, Math.min(MAX_FAILURE_EXCERPT_CHARS, remaining))
    } catch {
      excerpt = null
    }
    remaining -= excerpt?.length ?? 0
    // `run.name`, not the sanitized label: it is the CI job's own name, the key its progress line was held under.
    onExcerpt?.(run.name, excerpt)
    parts.push(renderFailureExcerpt(check, run.id, excerpt))
  }
  return parts.length === 0 ? '' : `\n\n${parts.join('\n\n')}`
}

/** Records how the CI read routed; the decision on this step reads that step's own exit result. */
export function classifyCiResult(context: ActionContext): { exitCode: number; stdout: string } {
  const read = context.results['read-ci-once']
  if (!read) throw new Error('classify-ci-result ran before the CI read recorded a result')
  return ok(isSentBack(read) ? 'developer' : 'publish')
}

/**
 * Version 2's reconcile step: the task branch's open pull request, and — when one is open — its mergeability, read
 * before anything else runs. A conflicting one records the conflict send-back (the conflicting files, and the default
 * branch's tip the controller fetched for the repair) and routes to the Developer, so even a fresh run's first turn is
 * the conflict turn, before any local check or reviewer. One that does not conflict but whose head's CI is red records
 * the failing checks instead (`reconcileCiRed`) and routes to the Developer the same way. The record is checkpointed
 * with the step: a restart neither repeats nor skips it.
 */
export async function reconcileExternalState(
  task: TaskInput,
  context: ActionContext
): Promise<{ exitCode: number; stdout: string }> {
  const open = (task.bound?.findOpenPrForBranch ?? findOpenPrForBranch)(task.branch)
  if (open === null) return { exitCode: EXIT_NO_OPEN_PR, stdout: JSON.stringify(open) }
  // The Principal's own send-back goes first: it names what the Developer is to do, and a conflict or red head found
  // after that turn is read again by the watch.
  const sentBack = reconcileSendBack(task, context, open)
  if (sentBack !== null) return sentBack
  const mergeable = await pollMergeableState(open.number, {
    ...gatePollOf(task),
    fetchMergeableState: task.bound?.fetchMergeableState ?? fetchMergeableState
  })
  if (mergeable !== 'CONFLICTING')
    return reconcileCiRed(task, context, open) ?? { exitCode: EXIT_OPEN_PR, stdout: JSON.stringify(open) }
  const { results } = context
  const files = (task.bound?.fetchConflictingFiles ?? fetchConflictingFiles)('main', task.branch)
  const fns = v2Of(task)
  const mainTip = safeRead(fns.readMainTip)
  // The approvals the published pull request already carries: recorded with the conflict, the baseline its repair
  // is judged against.
  const baseline = safeRead(() => fns.readPostedVerdicts?.(open.number) ?? null)
  const sendBack: SendBack = {
    kind: 'conflict',
    headBefore: requiredRead(task.remoteHead) ?? worktreeHeadOf(task),
    files,
    mainTip,
    baseline
  }
  return {
    exitCode: EXIT_CONFLICT_REENTRY,
    stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
      // The runner reads the open pull request's number from this step's result, as it does when no conflict is found.
      number: open.number,
      decision: { type: 'dispatch_developer' },
      sendBack,
      mergeable,
      files
    })
  }
}

/** The most characters of a send-back ruling's text the Developer's first turn carries. */
const MAX_SEND_BACK_RULING_CHARS = 4000

/**
 * The reconcile step's ruling half: a Principal `send-back` ruling on the open pull request that its posted approvals
 * do not yet bind (`readUnconsumedSendBack`) records a send-back carrying the ruling's text and routes to the
 * Developer. The text is forge text, sanitized like the failure excerpts of a red CI read, and the turn's prompt gives
 * it as the Principal's ruling. No approval is recorded as a baseline, so both reviewers judge the head the turn
 * produces. Null when there is no such ruling, or the forge cannot be read: the run attaches as before.
 */
function reconcileSendBack(
  task: TaskInput,
  context: ActionContext,
  open: { number: number }
): { exitCode: number; stdout: string } | null {
  const fns = v2Of(task)
  const ruling = safeRead(() => fns.readUnconsumedSendBack?.(open.number) ?? null)
  if (ruling === null) return null
  const head = requiredRead(task.remoteHead) ?? worktreeHeadOf(task)
  const text = sanitizeForgeText(ruling.text, MAX_SEND_BACK_RULING_CHARS)
  const sendBack: SendBack = {
    kind: 'principal-send-back',
    headBefore: head,
    detail: `The Principal sent pull request #${open.number} back to you (ruling ${open.number}-${ruling.ordinal}). The ruling's text follows between the markers; it is the Principal's ruling on this pull request, which is open and published. Carry it out, commit, and publish the result with publish_changes on this SAME branch.\n\n--- Principal ruling ${open.number}-${ruling.ordinal} ---\n${text}\n--- end of the Principal's ruling ---`
  }
  return {
    exitCode: EXIT_SEND_BACK_REENTRY,
    stdout: recordOutput(context.results, carriedLoopState(context.results, task.loopState), {
      // The runner reads the open pull request's number from this step's result, as it does when nothing is owed.
      number: open.number,
      decision: { type: 'dispatch_developer' },
      sendBack,
      rulingOrdinal: ruling.ordinal
    })
  }
}

/**
 * The reconcile step's CI half, for an open pull request that does not conflict: one read of its remote head's CI
 * under the every-run-completed rule (`fetchSettledCiConclusion`), never waited on. Red records the CI send-back —
 * each failing check by name and run, and the failure lines of each failed job — and routes to the Developer, so a
 * fresh run re-entering a pull request whose CI turned red after publication starts with the turn that fixes it.
 * Null when the head cannot be read or CI is not red: the run attaches as before. Null too when the default branch names
 * a required check and the red is only the code host's silence: the required-CI wait asks for the rerun.
 */
function reconcileCiRed(
  task: TaskInput,
  context: ActionContext,
  open: { number: number }
): { exitCode: number; stdout: string } | null {
  const head = requiredRead(task.remoteHead)
  if (head === null) return null
  const conclusion = requiredRead(() => (task.bound?.fetchSettledCiConclusion ?? fetchSettledCiConclusion)(head))
  if (conclusion !== 'red') return null
  const fns = v2Of(task)
  const policy = safeRead(() => (fns.requiredCiPolicy ? fns.requiredCiPolicy() : (fns.readyTestsPolicy?.() ?? null)))
  if (policy && 'workflow' in policy && silentRedOn(task, fns, head, new Map()) !== null) return null
  const failingChecks =
    requiredRead(() =>
      (task.bound?.fetchFailingCheckRuns ?? fetchFailingCheckRuns)(head).map(describeFailingCheckRun)
    ) ?? []
  const { results } = context
  const sendBack: SendBack = {
    kind: 'ci-red',
    headBefore: head,
    detail: `CI turned red on pull request #${open.number} at ${head} after it was published. Failing check-run(s): ${failingChecks.length > 0 ? failingChecks.join(', ') : '(unknown)'}. Fix the failing check(s), commit, and publish the fix with publish_changes on this SAME branch — the pull request is open, so this push runs the selected tests.${uncausedRedCheckSentence()}${failureExcerptsOnHead(task, fns, head)}`
  }
  return {
    exitCode: EXIT_CI_RED_REENTRY,
    stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
      // The runner reads the open pull request's number from this step's result, as it does when CI is not red.
      number: open.number,
      decision: { type: 'dispatch_developer' },
      sendBack,
      head,
      conclusion,
      failingChecks
    })
  }
}

/** Why a conflict repair is not proven: a stable code the repeat bound compares, the reason, and the files it names. */
export interface ConflictRepairFailure {
  code:
    | 'unreadable-head'
    | 'unpublished'
    | 'unchanged-head'
    | 'main-tip-missing'
    | 'unresolved-index'
    | 'main-unreadable'
    | 'not-clean'
    | 'not-mergeable'
    | 'pr-unreadable'
  reason: string
  files: string[]
}

const gitIn = (cwd: string, args: readonly string[]) =>
  spawnSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** Through the round's git read memo: a yes is kept, a no (a non-zero exit) is never kept. */
const isAncestor = (cwd: string, ancestor: string, descendant: string): boolean => {
  const args = ['merge-base', '--is-ancestor', ancestor, descendant]
  try {
    runGit(cwd, args, () => {
      const result = gitIn(cwd, args)
      if (result.status !== 0) throw new Error(`git merge-base --is-ancestor exited ${result.status ?? 'unknown'}`)
      return ''
    })
    return true
  } catch {
    return false
  }
}

/**
 * The local half of a conflict repair's proof, read from the task worktree with plain git: the published head moved
 * and contains the default branch's tip fetched for the repair (the tip is an ancestor of the head: the merge itself,
 * a later commit on top of it, or a merge of a later default-branch commit); the index holds no unresolved entry; and the head merges cleanly
 * with the default branch's tip fetched now. Null when every part holds.
 */
export function conflictRepairFailure(input: {
  worktreePath: string
  head: string | null
  remote: string | null
  headBefore: string | null
  /** The tip recorded with the conflict; null when none was recorded, and the fresh tip stands for it. */
  mainTip: string | null
  freshTip: string | null
}): ConflictRepairFailure | null {
  const { worktreePath: cwd, head, remote, headBefore, freshTip } = input
  if (head === null) return { code: 'unreadable-head', reason: 'the task worktree head could not be read', files: [] }
  if (remote !== head)
    return {
      code: 'unpublished',
      reason: `the merge is not published: the remote branch is at ${remote ?? 'nothing'}, the worktree at ${head}`,
      files: []
    }
  if (head === headBefore)
    return { code: 'unchanged-head', reason: `the head ${head} did not move, so no merge was published`, files: [] }
  const tip = input.mainTip ?? freshTip
  if (tip === null || !isAncestor(cwd, tip, head))
    return {
      code: 'main-tip-missing',
      reason: `the head ${head} does not contain the default branch's tip ${tip ?? '(unreadable)'}`,
      files: []
    }
  const unresolved = gitIn(cwd, ['ls-files', '-u'])
  const unresolvedFiles = [
    ...new Set(
      (unresolved.stdout ?? '')
        .split('\n')
        .map((line) => line.split('\t')[1]?.trim() ?? '')
        .filter(Boolean)
    )
  ].sort()
  if (unresolved.status !== 0 || unresolvedFiles.length > 0)
    return {
      code: 'unresolved-index',
      reason:
        unresolved.status !== 0
          ? 'the worktree index could not be read'
          : `unresolved index entries remain: ${unresolvedFiles.join(', ')}`,
      files: unresolvedFiles
    }
  if (freshTip === null)
    return { code: 'main-unreadable', reason: 'the default branch tip could not be fetched', files: [] }
  const check = gitIn(cwd, ['merge-tree', '--write-tree', freshTip, head])
  if (check.status !== 0)
    return {
      code: 'not-clean',
      reason: `the head ${head} does not merge cleanly with the default branch at ${freshTip}`,
      files: parseMergeTreeConflictFiles(check.stdout ?? '')
    }
  return null
}

/** A CI send-back whose Developer turn left the head where it was. */
type UnchangedCiHead = {
  sendBack: SendBack
  head: string
  /** The rerun a `rerun` ruling asked for on this head, kept on every record the recheck writes so it is asked once. */
  rulingRerun?: RulingRerun
  /** The one automatic rerun asked for this head, kept on every record the recheck writes so it is asked once. */
  autoRerun?: AutoRerun
}

/** The one rerun a `rerun` ruling asked of the code host for a red head: asked once per ruling, never again on replay. */
type RulingRerun = {
  rulingId: string
  head: string
  runId: number
  /** The run attempt that was red when it was asked; the rerun shows as a later attempt. */
  attemptBefore: number
  /** The code host's refusal, when it refused the request. */
  refused?: string
}

/**
 * The one automatic rerun asked of the code host for an unchanged red head: asked once per head, never again on replay.
 * A strict read shows run attempts, so the rerun is a later attempt of the run; the ordinary reader reads none, so the
 * rerun is visible once the head has read pending or green since the ask (`moved`).
 */
type AutoRerun = {
  head: string
  /** The runs asked to rerun: the strict read's run, or the head's failed workflow runs for the ordinary reader. */
  runIds: number[]
  /** The strict read's run attempt that was red when it was asked; null on the ordinary reader, which reads none. */
  attemptBefore: number | null
  /** The failed checks named when it was asked. */
  checks: string[]
  /** The ordinary reader read the head pending or green since the ask, so a later red is the rerun's result. */
  moved?: boolean
  /** The code host's refusal, when it refused the request. */
  refused?: string
}

/** The automatic rerun already asked for `head`, from the records this run checkpointed; null when none. */
function recordedAutoRerun(results: Results, head: string): AutoRerun | null {
  for (const step of STATE_STEPS) {
    const result = results[step]
    try {
      const record = JSON.parse(result && 'stdout' in result ? String(result.stdout) : '') as {
        autoRerun?: AutoRerun
      } | null
      if (record?.autoRerun?.head === head) return record.autoRerun
    } catch {}
  }
  return null
}

/** The rerun the ruling `rulingId` already asked for, from the records this run checkpointed; null when none. */
function recordedRulingRerun(results: Results, rulingId: string): RulingRerun | null {
  for (const step of STATE_STEPS) {
    const result = results[step]
    try {
      const record = JSON.parse(result && 'stdout' in result ? String(result.stdout) : '') as {
        rulingRerun?: RulingRerun
      } | null
      if (record?.rulingRerun?.rulingId === rulingId) return record.rulingRerun
    } catch {}
  }
  return null
}

/**
 * The red-CI send-back the Developer turn just validated answered, when that turn left the published head exactly
 * where the send-back recorded it (`headBefore`). Null when the turn answered anything else or the head moved.
 */
function unchangedHeadAfterCiSendBack(task: TaskInput, results: Results): UnchangedCiHead | null {
  if (latestRecord(results)?.answered !== 'ci-red') return null
  // The newest red-CI send-back: the CI read's own, or the one a re-entry recorded for a published red head.
  type Candidate = { seq?: number; sendBack?: SendBack | null }
  const found: Candidate[] = []
  for (const step of ['read-ci-once', 'reconcile-external-state'] as const) {
    const result = results[step]
    try {
      const candidate = JSON.parse(result && 'stdout' in result ? String(result.stdout) : '') as Candidate | null
      if (candidate?.sendBack?.kind === 'ci-red' && typeof candidate.seq === 'number') found.push(candidate)
    } catch {}
  }
  const sendBack = found.sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))[0]?.sendBack
  if (sendBack?.kind !== 'ci-red' || typeof sendBack.headBefore !== 'string') return null
  const head = worktreeHeadOf(task)
  if (head === null || head !== sendBack.headBefore) return null
  return { sendBack, head }
}

/** The live recheck could not clear the unchanged head, so hold the original send-back for recovery. */
async function pauseOnUnchangedCiHead(
  task: TaskInput,
  results: Results,
  { head, sendBack, rulingRerun, autoRerun }: UnchangedCiHead,
  failingChecks: string[],
  detail = `The Developer turn answering a red CI left the head at ${head}, so reviewing, pushing and reading CI again would judge the same commit. The checks that were red: ${failingChecks.length > 0 ? failingChecks.join(', ') : '(unknown)'}. Fix the runner or rerun the check, then resume.`,
  cause: PauseCause = 'ci-setup-failed',
  /** The error behind a failed read, when one stands behind the pause. */
  error?: unknown
): Promise<{ exitCode: number; stdout: string }> {
  await pauseThrough(task, 'prove-conflict-repair', {
    reason: 'infrastructure',
    detail,
    cause,
    ...refusedForLimit(error)
  })
  const previous = latestRecord(results)
  return {
    exitCode: BACK,
    stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
      counters: { ...(previous?.counters ?? NO_COUNTERS), stallCheck: null },
      sendBack,
      decision: { type: 'pause', reason: 'infrastructure', detail },
      head,
      ...(rulingRerun ? { rulingRerun } : {}),
      ...(autoRerun ? { autoRerun } : {}),
      failingChecks,
      answered: previous?.answered ?? null
    })
  }
}

/** Read the unchanged head through the publication CI readers, asking one automatic rerun of a red head. */
async function recheckUnchangedCiHead(
  task: TaskInput,
  context: ActionContext,
  unchanged: UnchangedCiHead
): Promise<{ exitCode: number; stdout: string } | null> {
  const { results } = context
  const { head } = unchanged
  const fns = v2Of(task)
  const recorded = requiredCiOwed(results)
  let owed = recorded?.head === head ? recorded : null
  if (owed === null) {
    // An attached run can receive the red send-back before running its first ready push.
    try {
      const policy = fns.requiredCiPolicy ? fns.requiredCiPolicy() : fns.readyTestsPolicy?.()
      if (policy && 'workflow' in policy) owed = { workflow: policy.workflow, check: policy.check, head }
    } catch (error) {
      return pauseOnUnchangedCiHead(
        task,
        results,
        unchanged,
        [],
        `The default branch's required-CI policy could not be read while rechecking ${head}: ${error instanceof Error ? error.message : String(error)}. Resume once the trusted read works.`,
        undefined,
        error
      )
    }
  }
  if (owed !== null) {
    if (!fns.readRequiredCi)
      return pauseOnUnchangedCiHead(
        task,
        results,
        unchanged,
        [],
        `The head ${head} owes the required check ${owed.check} (${owed.workflow}), and this driver has no strict required-CI reader. Resume under a driver that reads required CI.`
      )
    const open = requiredRead(fns.findOpenPullRequest)
    if (open === null)
      return pauseOnUnchangedCiHead(
        task,
        results,
        unchanged,
        [],
        `The open pull request for ${task.branch} could not be found while rechecking required CI on ${head}.`
      )
    const required = owed
    const read = await withCiProgress(fns, (progress) =>
      readRequiredCiStep(task, context, open.number, required, progress, unchanged)
    )
    return read.exitCode === FORWARD ? null : read
  }

  // Use the ordinary mechanical reader directly, before the first-red policy that can request reruns.
  const readGeneric = task.bound?.fetchCiConclusion ?? fetchCiConclusion
  const poll = gatePollOf(task)
  // The one automatic rerun of this head, read from the checkpointed record when an earlier execution asked it.
  unchanged.autoRerun ??= recordedAutoRerun(results, head) ?? undefined
  let notVisible = false
  for (let attempt = 1; attempt <= poll.gatePollMaxAttempts; attempt++) {
    const conclusion = requiredRead(() => readGeneric(head))
    if (conclusion === 'green') return null
    if (conclusion !== 'red') {
      // The code host moves an accepted rerun's run back to queued, so a head that reads pending is the rerun showing.
      if (unchanged.autoRerun !== undefined) unchanged.autoRerun.moved = true
    }
    if (conclusion === 'red') {
      const runs = requiredRead(() => (task.bound?.fetchFailingCheckRuns ?? fetchFailingCheckRuns)(head)) ?? []
      const failing = runs.map(describeFailingCheckRun)
      const asked = unchanged.autoRerun
      if (asked === undefined) {
        const runIds =
          requiredRead(() => (task.bound?.fetchFailedCheckWorkflowRunIds ?? fetchFailedCheckWorkflowRunIds)(head)) ?? []
        const autoRerun: AutoRerun = { head, runIds: [], attemptBefore: null, checks: failing }
        unchanged.autoRerun = autoRerun
        const rerun = task.bound?.rerunFailedWorkflowJobs ?? rerunFailedWorkflowJobs
        let refused: string | undefined = runIds.length === 0 ? 'no failed workflow run was found to rerun' : undefined
        for (const runId of runIds) {
          try {
            rerun(runId)
            autoRerun.runIds.push(runId)
            v2Of(task).log?.(
              `asked the code host for the one automatic rerun of run ${runId} on ${head}; failed checks: ${failing.join('; ') || '(unknown)'}`
            )
          } catch (err) {
            refused = err instanceof Error ? err.message.split('\n')[0] : String(err)
          }
        }
        if (autoRerun.runIds.length === 0) {
          autoRerun.refused = refused
          v2Of(task).log?.(`no automatic rerun of ${head} was asked: ${refused}; the pause stays`)
          return pauseOnUnchangedCiHead(
            task,
            results,
            unchanged,
            failing,
            `The Developer turn answering a red CI left the head at ${head}, and the one automatic rerun could not be asked: ${refused}. The checks that were red: ${failing.length > 0 ? failing.join(', ') : '(unknown)'}. Rerun the check yourself or fix the runner, then resume.`
          )
        }
        notVisible = true
      } else if (asked.refused !== undefined || asked.moved === true) {
        return pauseOnUnchangedCiHead(
          task,
          results,
          unchanged,
          failing,
          asked.refused !== undefined
            ? `The Developer turn answering a red CI left the head at ${head}, and the one automatic rerun was refused by the code host: ${asked.refused}. The checks that were red: ${failing.length > 0 ? failing.join(', ') : '(unknown)'}. Rerun the check yourself or fix the runner, then resume.`
            : `The Developer turn answering a red CI left the head at ${head}, and the one automatic rerun of run ${asked.runIds.join(', ')} read red again. The checks that were red: ${failing.length > 0 ? failing.join(', ') : '(unknown)'}. Fix the runner or rerun the check, then resume.`
        )
      } else notVisible = true
    }
    if (attempt < poll.gatePollMaxAttempts) await poll.sleep(poll.gatePollIntervalMs)
  }
  return pauseOnUnchangedCiHead(
    task,
    results,
    unchanged,
    unchanged.autoRerun?.checks ?? [],
    notVisible && unchanged.autoRerun?.moved !== true
      ? `The Developer turn answering a red CI left the head at ${head}; the one automatic rerun of run ${(unchanged.autoRerun?.runIds ?? []).join(', ')} was asked, but the rerun was not yet visible within the poll budget (the head kept reading the old red). Rerun the check if it is still red, then resume.`
      : unchanged.autoRerun !== undefined
        ? `CI on ${head} did not complete within the poll budget after the one automatic rerun was asked. Resume once it completes.`
        : `CI on ${head} did not complete within the poll budget. Resume once it completes.`
  )
}

/**
 * Proves a conflict's repair before any reviewer is dispatched (version 2): the local proof
 * (`conflictRepairFailure`), then the open pull request's forge mergeability, which must read MERGEABLE. With no
 * conflict owed, recheck an unchanged red head before deciding whether approvals carry. An unproven repair goes back
 * to the Developer as a conflict with what failed, and the same failure twice in a row pauses `repeat_failure`.
 */
export async function proveConflictRepair(
  task: TaskInput,
  context: ActionContext
): Promise<{ exitCode: number; stdout: string }> {
  const { results } = context
  const owed = owedConflictRepair(results)
  if (owed === null) {
    const unchanged = unchangedHeadAfterCiSendBack(task, results)
    if (unchanged !== null) {
      const recheck = await recheckUnchangedCiHead(task, context, unchanged)
      if (recheck !== null) return recheck
    }
    return await reenterWithApprovals(task, results)
  }
  const fns = v2Of(task)
  const previous = latestRecord(results)
  let state = carriedLoopState(results, task.loopState)
  const counters = previous?.counters ?? NO_COUNTERS
  const round = task.reviewRound()
  const head = worktreeHeadOf(task)
  const remote = requiredRead(task.remoteHead)
  const freshTip = safeRead(fns.readMainTip)
  let failure = conflictRepairFailure({
    worktreePath: task.worktreePath,
    head,
    remote,
    headBefore: owed.headBefore ?? null,
    mainTip: owed.mainTip ?? null,
    freshTip
  })
  let mergeable: string | null = null
  if (failure === null) {
    // A conflict is only ever owed on an open pull request, so a lookup that finds none failed: never proven.
    const open = requiredRead(fns.findOpenPullRequest)
    if (open === null)
      failure = {
        code: 'pr-unreadable',
        reason: `the open pull request for ${task.branch} could not be read, so its mergeability is unknown`,
        files: []
      }
    else {
      mergeable = await pollMergeableState(open.number, {
        ...gatePollOf(task),
        fetchMergeableState: task.bound?.fetchMergeableState ?? fetchMergeableState
      })
      if (mergeable !== 'MERGEABLE')
        failure = {
          code: 'not-mergeable',
          reason: `the pull request's mergeability is ${mergeable}, not MERGEABLE`,
          files:
            mergeable === 'CONFLICTING'
              ? (task.bound?.fetchConflictingFiles ?? fetchConflictingFiles)('main', task.branch)
              : []
        }
    }
  }
  const fields = { head, mainTip: freshTip, mergeable, answered: previous?.answered ?? null }
  if (failure === null) {
    // The proven head and the tip are both frozen here: the approval decision reads only these two revisions.
    const carry = await approvalCarryFor(task, owed.baseline ?? null, head as string, freshTip as string)
    fns.log?.(
      carry.kind === 'carry'
        ? `The merge ${carry.head} leaves the pull request's own patch unchanged: the approvals of ${carry.judgedHead} carry to it, with no new review.`
        : carry.kind === 'interdiff'
          ? `The merge ${carry.head} changed the pull request's own patch: both reviewers judge the change against the approvals of ${carry.judgedHead}.`
          : `The merge ${carry.head} gets a fresh review: ${carry.reason}.`
    )
    return {
      exitCode: FORWARD,
      stdout: recordOutput(results, state, {
        ...fields,
        counters: { ...counters, stallCheck: null },
        decision: { type: CONFLICT_REPAIR_PROVEN },
        carry
      })
    }
  }
  const sendBack: SendBack = {
    kind: 'conflict',
    headBefore: remote ?? head,
    files: failure.files.length > 0 ? failure.files : (owed.files ?? []),
    mainTip: freshTip ?? owed.mainTip ?? null,
    baseline: owed.baseline ?? null,
    detail: `The merge is not proven, so no reviewer is dispatched: ${failure.reason}.`
  }
  const stats = worktreeStats(task.worktreePath, 0)
  const assessed = assessRound(
    state,
    { kind: 'mechanical_failure', round, failure: `conflict repair not proven (${failure.code})`, stats },
    task.clock
  )
  state = assessed.state
  const events: DevReviewLoopEventInput[] = [...assessed.events]
  const record = (decision: { type: string; reason?: string; detail?: string }, nextCounters = counters) => ({
    exitCode: BACK,
    stdout: recordOutput(results, state, {
      ...fields,
      failure: failure.code,
      counters: { ...nextCounters, stallCheck: null },
      sendBack,
      events,
      decision
    })
  })
  if (assessed.decision.type === 'pause') {
    const reason: PauseReason = assessed.decision.reason
    const detail = `${assessed.decision.detail ?? reason}: ${failure.reason}`
    await pauseThrough(task, 'prove-conflict-repair', { reason, detail })
    return record({ type: 'pause', reason, detail }, NO_COUNTERS)
  }
  return record({ type: 'dispatch_developer' })
}

/**
 * What a proven repair means for the approvals the conflict was recorded with (`decideApprovalCarry`): each own
 * patch is read in the task worktree against the default branch's tip fetched for the proof, from each head's own
 * merge base with it and with zero context, so neither the lines the default branch brought in nor the lines around
 * the pull request's own changes count. A changed own patch carries its interdiff for the reviewers.
 */
export async function approvalCarryFor(
  task: TaskInput,
  baseline: PostedVerdictBodies | null,
  head: string,
  mainTip: string | null
): Promise<RecordedApprovalCarry> {
  const none = (reason: string): RecordedApprovalCarry => ({ kind: 'none', reason, head, mainTip, baseline })
  if (baseline === null) return none('no posted approvals were recorded with the conflict')
  const current = await safeReadLater(task.currentManifest)
  if (current === null || current.headSha !== head)
    return none('the review inputs of the repaired head could not be read')
  let policy: ReviewPolicy = DEFAULT_REVIEW_POLICY
  try {
    policy = task.reviewPolicy?.() ?? DEFAULT_REVIEW_POLICY
  } catch {
    return none('the review policy could not be read')
  }
  // Each head's own patch is read once for the whole decision, which asks for the same two up to four times each.
  const patches = mainTip === null ? null : ownPatchReader(mainTip, { cwd: task.worktreePath })
  const decision = decideApprovalCarry({
    verdicts: baseline,
    current,
    policy,
    patchIdOf: (sha) => patches?.patchIdOf(sha) ?? null
  })
  if (decision.kind === 'none') return none(decision.reason)
  if (decision.kind === 'carry') return { kind: 'carry', judgedHead: decision.judgedHead, head, mainTip, baseline }
  if (mainTip === null || patches === null)
    return none('the default branch tip needed to compare the own patches could not be read')
  const interdiff = patches.interdiff(decision.judgedHead, head)
  if (interdiff === null) return none('the change between the two own patches could not be read')
  return { kind: 'interdiff', judgedHead: decision.judgedHead, head, mainTip, interdiff, baseline }
}

/**
 * The approved pair a run entering the gates holds, newest first: the one the newest send-back kept on its record (the
 * approvals an unchanged candidate was sent back from), else the pair this run holds, else the open pull request's
 * newest authenticated verdict of each seat. A newer blocking or unreadable verdict is read as the newest, so an
 * older clean pair never stands behind it. Null when nothing is held or posted.
 */
function isHeadCovered(echoed: string, head: string): boolean {
  return head.toLowerCase().startsWith(echoed.toLowerCase())
}

export function newestApprovedPair(task: TaskInput, results: Results): PostedVerdictBodies | null {
  const recorded = latestRecord(results)?.sendBack
  const sendBack = recorded?.kind === 'correction' ? recorded.corrects : recorded
  // The newest judgment sent the Developer back: no older clean pair, kept, held or posted, stands behind it.
  if (sendBack?.kind === 'review' || sendBack?.kind === 'live-red' || sendBack?.kind === 'principal-send-back')
    return null
  if (liveWithdrawalStands(results)) return null
  // A kept baseline or held pair is the newest judgment of this run, read before any posted comment: the run posts a
  // verdict only at publication, after the pair it posts, so no posted verdict is newer than a pair the run still
  // holds or kept. A pair read from the open pull request (below) is the newest authenticated verdict of each seat.
  if (sendBack?.baseline) return sendBack.baseline
  const held = heldVerdictBodies(results)
  if (held !== null) return held
  if (task.recoveredVerdicts) return task.recoveredVerdicts
  const open = requiredRead(v2Of(task).findOpenPullRequest)
  return open === null ? null : safeRead(() => v2Of(task).readPostedVerdicts?.(open.number) ?? null)
}

/**
 * The proof step with no conflict owed: the newest approved pair is read and decided once (`approvalCarryFor`)
 * against the candidate as it stands, before the local checks and a second review. Approvals carry only when the
 * candidate is the head they judged or carries its own patch, with the brief, objectives, policy and scope ruling
 * unchanged; the run then goes on to the ready push. A changed candidate, a pair that is not clean, or no pair at
 * all takes the gates and both reviewers in full: new code is never judged by an interdiff here.
 */
async function reenterWithApprovals(task: TaskInput, results: Results): Promise<{ exitCode: number; stdout: string }> {
  const none = ok(JSON.stringify({ proof: 'not-owed' }))
  const head = worktreeHeadOf(task)
  const baseline = head === null ? null : newestApprovedPair(task, results)
  if (head === null || baseline === null) return none
  const fns = v2Of(task)
  // A blocking verdict posted on the open pull request for this very head (by the Principal or another session)
  // is the newest judgment whatever pair this run kept: nothing carries behind it.
  const open = requiredRead(fns.findOpenPullRequest)
  const posted = open === null ? null : safeRead(() => fns.readPostedVerdicts?.(open.number) ?? null)
  const blockedByPosted = (body: string | null, extract: typeof extractCodeReviewVerdict, clear: string): boolean => {
    if (body === null) return false
    const verdict = extract([body])
    // A posted verdict that names no head cannot be read as clean, so it blocks like a negative one.
    if (verdict.headSha === null) return true
    return isHeadCovered(verdict.headSha, head) && verdict.value !== clear
  }
  if (
    blockedByPosted(posted?.reviewer ?? null, extractCodeReviewVerdict, 'APPROVE') ||
    blockedByPosted(posted?.security ?? null, extractSecurityReviewVerdict, 'PASS')
  ) {
    fns.log?.(`A blocking verdict is posted for ${head}: no approval carries; both reviewers judge it in full.`)
    return none
  }
  const carry = await approvalCarryFor(task, baseline, head, safeRead(fns.readMainTip))
  if (carry.kind !== 'carry') {
    const why = carry.kind === 'none' ? carry.reason : 'its own patch changed'
    fns.log?.(`No approval carries to ${head}: ${why}; both reviewers judge it in full.`)
    return none
  }
  // The local checks and the security scan are skipped only because the pair was cast after them: a same-head pair
  // judged this commit after its own scan; an equivalent own patch has the byte-identical own diff (same patch id),
  // so there is no new content for a scan to read. The ready push and the pull request's required CI, including its
  // own secret scan, still run on this exact head.
  // Approvals cover a published, clean candidate only: drift from the carried head was never judged by anyone.
  if (worktreeDriftFrom(task, head) !== null) return none
  const previous = latestRecord(results)
  fns.log?.(`The approvals of ${carry.judgedHead} cover ${head}: no reviewer is dispatched again.`)
  return {
    exitCode: FORWARD,
    stdout: recordOutput(results, carriedLoopState(results, task.loopState), {
      counters: { ...(previous?.counters ?? NO_COUNTERS), stallCheck: null },
      decision: { type: CONFLICT_REPAIR_PROVEN },
      head,
      mainTip: carry.mainTip,
      answered: previous?.answered ?? null,
      carry
    })
  }
}

/** Records how the approval decision routed: carried approvals go on to the ready push, anything else to the gates. */
export function classifyApprovalCarry(context: ActionContext): { exitCode: number; stdout: string } {
  const proved = context.results['prove-conflict-repair']
  if (!proved) throw new Error('classify-approval-carry ran before the proof recorded a result')
  return ok(isApprovalCarried(proved) ? 'ready-push' : 'gates')
}

/** The step carried approvals pass through on their way to the ready push: it records which head they carry to. */
export function carryApprovals(context: ActionContext): { exitCode: number; stdout: string } {
  const carried = carriedApprovals(context.results)
  if (carried === null) throw new Error('carry-approvals ran with no carried approvals recorded by the proof')
  return ok(JSON.stringify({ judgedHead: carried.judgedHead, head: carried.head }))
}

/** Records how the proof routed; the decision on this step reads that step's own exit result. */
export function classifyConflictRepair(context: ActionContext): { exitCode: number; stdout: string } {
  const proved = context.results['prove-conflict-repair']
  if (!proved) throw new Error('classify-conflict-repair ran before the proof recorded a result')
  return ok(isSentBack(proved) ? 'developer' : 'gates')
}

type V2Binding = {
  adapts: readonly ((...args: never[]) => unknown)[]
  build: (
    task: TaskInput
  ) => (context: ActionContext) => Promise<{ exitCode: number; stdout: string }> | { exitCode: number; stdout: string }
}

/** Version 2's action bindings, beside the shared ones (`ACTION_BINDINGS`) every flow binds. */
export const V2_ACTION_BINDINGS: Readonly<Record<string, V2Binding>> = {
  'vinaya.v2-reconcile-external-state': {
    adapts: [
      findOpenPrForBranch,
      pollMergeableState,
      fetchConflictingFiles,
      fetchSettledCiConclusion,
      fetchFailingCheckRuns
    ],
    build: (task) => (context) => reconcileExternalState(task, context)
  },
  'vinaya.v2-prove-conflict-repair': {
    adapts: [pollMergeableState, fetchConflictingFiles, assessRound, fetchCiConclusion, fetchFailingCheckRuns],
    build: (task) => (context) => proveConflictRepair(task, context)
  },
  'vinaya.v2-classify-conflict-repair': { adapts: [], build: () => classifyConflictRepair },
  'vinaya.v2-classify-approval-carry': { adapts: [], build: () => classifyApprovalCarry },
  'vinaya.v2-carry-approvals': { adapts: [], build: () => carryApprovals },
  'vinaya.v2-local-checks': { adapts: [runCli], build: (task) => (context) => runLocalChecks(task, context) },
  'vinaya.v2-run-round-tests': { adapts: [], build: (task) => (context) => runRoundTestsStep(task, context) },
  'vinaya.v2-check-premise': {
    adapts: [checkPremiseAtHead],
    build:
      (task) =>
      ({ results }) =>
        worktreePolicyRefused(results) ? ok() : checkPremiseStaged(task)
  },
  'vinaya.v2-ready-push': { adapts: [], build: (task) => (context) => readyPush(task, context) },
  'vinaya.v2-classify-ready-push': { adapts: [], build: () => classifyReadyPush },
  'vinaya.v2-open-pull-request': { adapts: [], build: (task) => (context) => openPullRequestStep(task, context) },
  'vinaya.v2-classify-pr-opened': { adapts: [], build: () => classifyPullRequestOpened },
  'vinaya.v2-read-ci-once': {
    adapts: [readForgeCi, fetchCiConclusion, fetchFailingCheckRuns, rerunFailedWorkflowJobs],
    build: (task) => (context) => readCiOnce(task, context)
  },
  'vinaya.v2-classify-ci-result': { adapts: [], build: () => classifyCiResult }
}

/** Version 2's deciding steps, each read from the step it examines. */
export const V2_DECISIONS = {
  'classify-conflict-repair': isSentBack,
  'classify-approval-carry': isApprovalCarried,
  'classify-ready-push': isSentBack,
  'classify-pr-opened': isSentBack,
  'classify-ci-result': isSentBack
} as const

/** Version 2's action registry for one task. */
export function createV2Actions(task: TaskInput) {
  return Object.fromEntries(
    Object.entries(V2_ACTION_BINDINGS).map(([name, binding]) => [name, withDeveloperContext(task, binding.build(task))])
  )
}
