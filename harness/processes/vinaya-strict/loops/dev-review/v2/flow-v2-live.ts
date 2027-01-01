import type { DevReviewLoopEventInput } from '@harness/workflow/tools/dev-review-policy/types'
import { spawn, spawnSync } from 'node:child_process'
import {
  accessSync,
  existsSync,
  constants as fsConstants,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'

import { toolchainHomeEnv } from '@harness/kernel/isolation/confinement'
import { type DevToolContext, devToolError } from '@harness/kernel/tools/dev-tools-server'
import type { DeveloperToolContext } from '../actions/developer-dev-tools-context.js'
import { forgeOutageRefusal } from '../actions/developer-dev-tools-context'
import { credentialRefusal } from '../actions/live-developer-context'
import type { ReviewInputManifest } from '@harness/workflow/tools/task-contract/review-input-manifest'
import { briefHash } from '@harness/workflow/tools/task-contract/review-input-manifest'
import { repairPlan, repairPreservesScope } from '@harness/workflow/tools/task-contract/plan-repair'

/**
 * The variables of this process that the ready push, the round tests and the second run of failed tests hand to the
 * project's own commands. Each run adds its own temporary folders and push settings; nothing else is taken over.
 */
function projectCommandBaseline(): NodeJS.ProcessEnv {
  const baseline: NodeJS.ProcessEnv = {}
  for (const key of ['PATH', 'LANG', 'HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'BUN_INSTALL_CACHE_DIR']) {
    if (process.env[key] !== undefined) baseline[key] = process.env[key]
  }
  return { ...baseline, ...toolchainHomeEnv() }
}

export type ToolPlanRepair = {
  tool: 'repair_plan'
  beforeHash: string
  afterHash: string
  objectivesVersion: string
}

/** Provenance is separate from the manifest: only an unbroken chain of tool writes qualifies. */
export function toolPlanRepairCovers(
  repairs: readonly ToolPlanRepair[],
  before: ReviewInputManifest,
  current: ReviewInputManifest
): boolean {
  if (before.objectivesVersion !== current.objectivesVersion || before.briefHash === null) return false
  let hash = before.briefHash
  for (const repair of repairs) {
    if (
      repair.tool === 'repair_plan' &&
      repair.beforeHash === hash &&
      repair.objectivesVersion === before.objectivesVersion
    )
      hash = repair.afterHash
    if (hash === current.briefHash) return true
  }
  return false
}

export type MidRunPlanState = {
  body: string
  title: string
  labels: string[]
  brief: string
  version: number
  url: string
  objectivesVersion: string
}

export type MidRunPlanRepairDeps = {
  read: () => MidRunPlanState | Promise<MidRunPlanState>
  collect: (body: string, state: MidRunPlanState) => Promise<Parameters<typeof repairPlan>[0]['findings']>
  importers: Parameters<typeof repairPlan>[0]['importers']
  renames: (body: string) => Parameters<typeof repairPlan>[0]['renames']
  render: (body: string, state: MidRunPlanState) => Promise<string>
  publish: (body: string, brief: string, state: MidRunPlanState, reasons: string[]) => void | Promise<void>
  record: (repair: ToolPlanRepair) => void
}

/** Calls the dispatch-time rules, then guards the rendered brief and the live write boundary. */
export async function repairDeveloperPlan(
  deps: MidRunPlanRepairDeps
): ReturnType<NonNullable<DevToolContext['repairPlan']>> {
  const state = await deps.read()
  const needsRuling = (output: string) => ({
    ok: false as const,
    error: devToolError(
      'policy_refusal',
      'human_decision',
      'not_started',
      'plan-repair',
      output,
      'Report the finding for a Principal ruling; do not edit objectives or widen Surface in:.'
    )
  })
  const findings = await deps.collect(state.body, state)
  if (!findings.some((f) => f.severity !== 'warning'))
    return { ok: true, result: { brief: state.brief, briefHash: briefHash(state.brief), reasons: [] } }
  const repaired = await repairPlan({
    body: state.body,
    findings,
    importers: deps.importers,
    renames: deps.renames(state.body),
    validate: (body) => deps.collect(body, state)
  })
  if (!repaired || !repairPreservesScope(state.body, repaired.body))
    return needsRuling(findings.map((f) => `[${f.check}] ${f.message}`).join('\n'))
  let brief: string
  try {
    brief = await deps.render(repaired.body, state)
  } catch (error) {
    return needsRuling(error instanceof Error ? error.message : String(error))
  }
  const objectives = (text: string) => text.match(/^## Objectives\s*\n[\s\S]*?(?=^## |$(?![\s\S]))/m)?.[0]
  const surface = (text: string) => text.match(/^\*\*Surface in:\*\*[^\n]+/m)?.[0]
  if (
    !objectives(state.brief) ||
    !surface(state.brief) ||
    objectives(state.brief) !== objectives(brief) ||
    surface(state.brief) !== surface(brief)
  )
    return needsRuling('Rendering the repair would change objectives or Surface in:.')
  const now = await deps.read()
  if (
    now.body !== state.body ||
    now.brief !== state.brief ||
    now.version !== state.version ||
    now.objectivesVersion !== state.objectivesVersion
  )
    return needsRuling('The plan or objectives changed during repair; no repair was published.')
  await deps.publish(repaired.body, brief, state, repaired.reasons)
  const written = await deps.read()
  if (written.brief !== brief || written.objectivesVersion !== state.objectivesVersion)
    return {
      ok: false,
      error: devToolError(
        'conflict',
        'human_decision',
        'uncertain',
        'plan-repair',
        'The published repair could not be confirmed against the live brief and objectives.',
        'Report the conflicting write; no brief-change exemption was recorded.'
      )
    }
  const hash = briefHash(brief)
  deps.record({
    tool: 'repair_plan',
    beforeHash: briefHash(state.brief),
    afterHash: hash,
    objectivesVersion: state.objectivesVersion
  })
  return { ok: true, result: { brief, briefHash: hash, reasons: repaired.reasons } }
}
import { storagePushEvent } from '../flow-v2-events'
import {
  FAILED_TESTS_RECORD,
  type FailedCase,
  type FailedFileCases,
  type FailedTestsRecord,
  gitPath,
  MAX_RECORDED_CASE_ERROR_CHARS,
  MAX_RECORDED_FAILED_CASES,
  parsePassingRecord,
  parseRecord,
  readJsonUnderGit,
  readLastPushResult,
  recordBoundToRun,
  removeUnderGit,
  SELECTION_NOTE,
  type SelectionNote
} from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests'
import {
  containmentLogLine,
  identityOf,
  registerProcess,
  selectContainmentBackend,
  stopRegistered
} from '@harness/kernel/conformance/unit/process-registry'
import {
  ADOPTER_TEST_RUNNER,
  NO_LOCAL_TESTS_MARKER,
  REPOSITORY_LOCAL_RUN
} from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-test-runner'
import { PUSH_MODE_MARKER, storageMarkerText } from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-mode-logic'
import {
  DEFERRAL_MARKER_TTL_MS,
  deferralMarkerText,
  READY_DEFERRAL_MARKER,
  readyCiPlanCommand,
  readDeferredTestsRecord,
  type ReadyTestsPolicy,
  type RequiredCiPolicy
} from '@harness/workflow/tools/pre-push-ready-policy'
import { createTestTempRun, removeTestTempRun, sweepAbandoned } from '@harness/kernel/conformance/unit/test-temp'
import { appendLoopLogLine, loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import { runRecorder } from '@harness/kernel/log/run-recorder'
import { programFile, progressObserverEntry } from '@harness/workflow/tools/programs'
import {
  appendProgressBytes,
  appendProgressRecord,
  beginProgressSession,
  type CommandProgressOutcome,
  copyCaptureTail,
  ENGINE_RUNS_DIRNAME,
  FINAL_DRAIN_BOUND_MS,
  isBunTestCommand,
  parseTestGroupLine,
  progressLine,
  type ProgressMoment,
  type ProgressRecord,
  scheduledFileNamed,
  type TestGroupStart
} from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import {
  BUDGET_KILL_ERROR,
  classifyReviewRoundTestFailure,
  classifyRoundTestFailure,
  isPlainDirectory,
  ROUND_TEST_FILE_BUDGET_MS,
  ROUND_TEST_HEAD_ATTEMPTS,
  type RoundTestAttempt,
  type RoundTestBaseRun,
  type RoundTestHeadRuns
} from '@harness/workflow/executing/actions'
import { JUNIT_REPORT_ENV } from '@harness/kernel/gates/ring0-hooks/pre-push/junit-store'
import {
  agentCommandEnv,
  agentCommandText,
  buildReport,
  commandRunsCheckAll,
  computeGroupA,
  computeGroupC,
  type DeferredGroupCDeps,
  defaultTestRunCache,
  extractAgentCommandLines,
  type GroupCCommandResult,
  lookupGreenRun,
  recordGreenTestRun,
  replaceEvidenceBlock,
  resolveRunCommandTimeoutMs,
  type TestRunCache,
  truncateAgentOutput
} from '@harness/workflow/tools/pr-report/pr-report-engine'
import { defaultReadDefaultBranchTip, withMonitorProgramOff } from '../driver/git-defaults'
import { dependencyInputsDigestOf, readInstalledInputs, recordInstalledInputs } from '../driver/developer-defaults'
import { readPostedReviewVerdicts, readUnconsumedSendBack } from '../review-gate-input'
import { detectVendoredVinaya } from '@harness/workflow/tools/self-host'
import { addEvidenceSection } from '@harness/workflow/tools/pr-report/evidence-section'
import { summaryOf, withoutSummary } from '@harness/workflow/tools/task-contract/issue-sections'
import { shownSummary, withSummarySection } from './pull-request-summary'
import { unmetPersonChecks } from './person-checks'
import {
  type ExplicitCommandsResult,
  explicitTestPlanCommands,
  isTestRunLine,
  MAX_OTHER_FAILURES,
  type ReadyFailureFile,
  type ReadyFailureRuling,
  type ReadyGateResult,
  READY_CI_OBSERVABLE,
  readyTestPlanCommand,
  type RoundTestFailure,
  type RoundTestsResult,
  type StagedPullRequest,
  type V2Functions,
  withReadyTestCommand
} from './v2-actions'
import { checkReadyBaseline } from './ready-baseline'
import { readRequiredCiLive } from './ci-recovery'
import { readHeadWorkflows } from './early-draft'
import { findOpenDraftPrForBranch } from '../driver/developer-dispatch'
import { awaitsRunAfterDraft } from '../driver/gate-reading'
import { CONTROL_FD, parseSupervisedCommandResult, RESULT_FD } from './supervised-command'
import { carriedPass, carryKey } from './test-plan-carry'
import { acquireRoundTestLock, type RoundTestLockOptions } from './round-test-lock'
import { readAvailableMemory } from '../run-control/free-memory'
import { formatGiB, runWaitWriter } from '../run-control/run-wait'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths'
import { extractFailureExcerpt, sanitizeForgeText } from '../run-control/pr-facts'

// The live wiring of review locally, push once (version 2 of the developer-review Flow) for the Engine runner: the
// staged pull request the Developer's `open_pull_request` saves, the storage-push marker its worktree's pre-push hook
// reads, the ready push (the hook run in its ready mode), and the opening of the pull request once both reviewers
// approved. Everything here is a thin shell over git, the hook and the Developer's own driver tools.

/** Where the run keeps the staged pull request: its run directory, never the repository. */
export const stagedPullRequestPath = (runDir: string): string => join(runDir, 'staged-pull-request.json')

/** One interval in which a run sat halted for a pause. */
export type HaltRecord = { startedAt: number; endedAt?: number }

/**
 * The run's halt records, kept in its run directory so a driver process that resumes the run reads back what the
 * process that paused it wrote. Run state, never a repository file.
 */
export function haltRecordStore(runDir: string): {
  read: () => HaltRecord[]
  open: (at: number) => void
  close: (at: number) => void
} {
  const path = join(runDir, 'halts.json')
  const validEnd = (end: unknown): boolean => end === undefined || (typeof end === 'number' && Number.isFinite(end))
  const read = (): HaltRecord[] => {
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as { halts?: unknown }
      if (!Array.isArray(value.halts)) return []
      return value.halts.filter(
        (halt): halt is HaltRecord =>
          typeof halt === 'object' &&
          halt !== null &&
          Number.isFinite((halt as HaltRecord).startedAt) &&
          validEnd((halt as HaltRecord).endedAt)
      )
    } catch {
      return []
    }
  }
  const write = (halts: HaltRecord[]): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify({ schemaVersion: 1, halts })}\n`, { mode: 0o600 })
  }
  return {
    read,
    open: (at) => {
      const halts = read()
      // A halt already open keeps its earlier start.
      if (halts.length > 0 && halts[halts.length - 1]?.endedAt === undefined) return
      write([...halts, { startedAt: at }])
    },
    close: (at) => {
      const halts = read()
      const last = halts[halts.length - 1]
      if (last === undefined || last.endedAt !== undefined) return
      write([...halts.slice(0, -1), { ...last, endedAt: Math.max(at, last.startedAt) }])
    }
  }
}

/** The staged pull request, read and written as one small file. */
export function stagedPullRequestStore(runDir: string): {
  read: () => StagedPullRequest | null
  write: (staged: StagedPullRequest) => void
  gateResultPath: string
  /** The run directory the store lives in: the reserved progress directory sits beneath it. */
  runDir: string
} {
  const path = stagedPullRequestPath(runDir)
  return {
    runDir,
    gateResultPath: join(runDir, 'ready-gate-result.json'),
    read: () => {
      try {
        const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<StagedPullRequest>
        return typeof value.title === 'string' && typeof value.body === 'string'
          ? { title: value.title, body: value.body }
          : null
      } catch {
        return null
      }
    },
    write: (staged) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `${JSON.stringify(staged)}\n`, { mode: 0o600 })
    }
  }
}

/**
 * Where a run's live progress goes: its run directory (`<runtimeDir>/engine-runs/<task>`, holding the reserved
 * progress directory), its task, and the task's driver log the progress observer appends to.
 */
export type ProgressContext = { runDir: string; task: number; logPath: string }

/** The progress context of an Engine run directory, or null when `runDir` is not one. */
export function progressContextOf(runDir: string): ProgressContext | null {
  const task = Number(basename(runDir))
  if (!Number.isInteger(task) || task <= 0 || basename(dirname(runDir)) !== ENGINE_RUNS_DIRNAME) return null
  return { runDir, task, logPath: loopLogPathFor(null, task, dirname(dirname(runDir))) }
}

/**
 * Writes one progress moment of this process: its line, timestamped like every other loop line, to the driver log, then
 * its record, with the same time, to the run's Log. Never throws.
 */
export function progressMomentWriter(context: ProgressContext): (moment: ProgressMoment) => void {
  return (moment) => {
    const at = Date.now()
    const line = progressLine(moment)
    if (line !== null) appendLoopLogLine(context.logPath, `${new Date(at).toISOString()}  ${line}`)
    runRecorder()
      .handle()
      ?.change.pushProgress({ ...moment, when: at })
  }
}

/**
 * Runs `work` inside one progress session: the progress directory and the worktree's mark, then the observer, all
 * best-effort. Whatever `work` does — returns, throws or is cancelled — the observer is stopped and the mark removed
 * afterwards; neither the start nor the stop can throw into `work` or change what it returns.
 */
async function withProgress<T>(
  context: ProgressContext | null | undefined,
  worktreePath: string,
  work: (dir: string | null) => Promise<T>
): Promise<T> {
  let session: { dir: string | null; end: () => Promise<void> } | null = null
  if (context) {
    try {
      session = await beginProgressSession({ ...context, worktreePath, observer: { entry: progressObserverEntry() } })
    } catch {
      session = null
    }
  }
  try {
    return await work(session?.dir ?? null)
  } finally {
    try {
      await session?.end()
    } catch {
      // Progress cleanup never changes the push it narrated.
    }
  }
}

/**
 * Marks the worktree's pushes as this run's storage pushes. The marker names the run, its task branch and its
 * process: the hook honours it only on that branch while that process is alive (and confirms no pull request is
 * open), so a marker a crashed or finished run left behind never touches a later push.
 */
export function beginStoragePushes(worktreePath: string, run: { runId: string; branch: string; pid?: number }): void {
  const path = gitPath(worktreePath, PUSH_MODE_MARKER)
  if (!path) return
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, storageMarkerText({ runId: run.runId, branch: run.branch, pid: run.pid ?? process.pid }))
}

/** Ends storage pushes for the worktree: its pushes run the selected tests again. */
export function endStoragePushes(worktreePath: string): void {
  const path = gitPath(worktreePath, PUSH_MODE_MARKER)
  if (path) rmSync(path, { force: true })
}

/**
 * Asks the worktree's pre-push hook to defer this one push's selected tests to required CI: a short-lived marker
 * naming the run, its task branch, this driver's own process identity, and either the approved head (`ready`) or the
 * run's open pull request (`repair`). The hook honours it only while all of those still hold and the default branch
 * opts in (`pre-push-ready-policy.ts`). Returns false when this process's identity cannot be read: no marker is
 * written, and the push runs its tests.
 */
export function beginReadyDeferral(
  worktreePath: string,
  marker:
    | { kind: 'ready'; runId: string; branch: string; head: string }
    | {
        kind: 'repair'
        runId: string
        branch: string
        pr: number
      },
  now: () => number = () => Date.now()
): boolean {
  const path = gitPath(worktreePath, READY_DEFERRAL_MARKER)
  const driver = identityOf(process.pid)
  if (!path || driver === null) return false
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    deferralMarkerText({ ...marker, driver, expiresAt: new Date(now() + DEFERRAL_MARKER_TTL_MS).toISOString() }),
    { mode: 0o600 }
  )
  return true
}

/** Removes the deferral marker: every publish removes it on its way out, and a starting run removes a stale one. */
export function endReadyDeferral(worktreePath: string): void {
  const path = gitPath(worktreePath, READY_DEFERRAL_MARKER)
  if (path) rmSync(path, { force: true })
}

/** The refusal of a title or body that may not be saved, so the Developer sees it in their own turn. */
const stagedCredentialRefusal = (reason: string) => ({
  ok: false as const,
  error: devToolError(
    'policy_refusal',
    'same_attempt',
    'not_started',
    'credential-scan',
    reason,
    'Remove the value and call the tool again; nothing was saved.'
  )
})

/** The refusal of a body whose Test plan does not carry the task's checks for a person as the task words them. */
const personCheckRefusal = (lines: string[]) => ({
  ok: false as const,
  error: devToolError(
    'policy_refusal',
    'same_attempt',
    'not_started',
    'person-checks',
    `the pull request text's Test Plan leaves out, or words differently, these checks of the task's Test plan:\n\n${lines.join('\n')}`,
    'Put each line into the Test Plan as written here, in place of your own wording of it, not beside it; a number may be put in backticks. Then call the tool again; nothing was saved or sent.'
  )
})

/**
 * The Developer's driver tools in version 2. While no pull request is open, `publish_changes` is a storage push
 * (the worktree is marked before it pushes, and each push that lands is reported), `open_pull_request` saves the
 * title and body instead of opening, and `update_pull_request_body` replaces the saved body; both save a body with
 * an Evidence section, adding the placeholder one to a body sent without it. Once a pull request is open, every tool
 * is the version 1 one. Every body the Developer sends, before or after the pull request is open, gets the task
 * Issue's `## Summary` when the text's checks take it, and no `## Summary` of the Developer's own either way.
 * Before any of that, a body that does not carry the task's checks for a person is refused.
 */
export function withV2DevTools(
  base: DeveloperToolContext,
  options: {
    worktreePath: string
    /** The run the storage marker belongs to. */
    runId: string
    store: ReturnType<typeof stagedPullRequestStore>
    findOpenPullRequest: () => { number: number } | null
    onStoragePush: (head: string) => void
    /**
     * The local checks the round's gate runs (`check --all --local`, the staged body as the pull-request body):
     * `run_checks` runs these while no pull request is open, since the checks that need one cannot pass yet.
     */
    runLocalChecks?: (env: Record<string, string>) => { passed: boolean; output: string }
    branch: string
    /**
     * The body checks the pull request's opening will run, run when the body is staged: a body they refuse is
     * refused now, in the Developer's own turn, rather than after both reviewers approved.
     */
    validateBody?: (
      title: string,
      body: string
    ) => Promise<{ ok: true } | { ok: false; reason: string; code?: string; outage?: boolean }>
    /**
     * The task Issue's body, whose `## Summary` the pull request body carries and whose checks for a person its
     * Test plan must hold; a read that throws adds no Summary and asks for no check.
     */
    readIssueBody?: () => string | Promise<string>
    /**
     * The trusted ready-tests policy (the default branch's `prePush.readyTests`): when it opts in, a publish on the
     * run's own open pull request is a driver-owned repair push, marked so the hook defers its selected tests to
     * required CI. A read that fails marks nothing, so the push runs its tests.
     */
    readyTestsPolicy?: () => ReadyTestsPolicy
    /** The read-only loop-baseline guard an opted-in repair push passes before any expensive hook work. */
    checkBaseline?: () => { ok: true } | { ok: false; reason: string }
    /** Where each push's live progress goes; the store's run directory when absent, none when null. */
    progress?: ProgressContext | null
    /** The ready push's test-run limit in milliseconds, which also bounds a repair push's explicit commands. */
    readyPushDeadlineMs?: () => number
    /** The clock the repair push's deadline is counted on. */
    now?: () => number
    /** A line for the driver's log. */
    log?: (line: string) => void
    /** Where the repair push's command receipts are read and recorded; the repository's own cache when absent. */
    commandCache?: TestRunCache
    /** The per-command limit of the repair push's command run; the report engine's own limit when absent. */
    commandTimeoutMs?: number
    /** The deadline timer of the repair push's command run, for a test that fakes the clock. */
    startDeadline?: (fire: () => void, ms: number) => () => void
  }
): DevToolContext {
  const clock = options.now ?? (() => Date.now())
  const openPr = (): { number: number } | null => {
    try {
      return options.findOpenPullRequest()
    } catch {
      return null
    }
  }
  const optedIn = (): boolean => {
    try {
      return options.readyTestsPolicy?.().mode === 'ci'
    } catch {
      return false
    }
  }
  const progress =
    options.progress !== undefined
      ? options.progress
      : options.store.runDir
        ? progressContextOf(options.store.runDir)
        : null
  /**
   * The approved Test Plan's explicit commands on the head a deferred repair push published, through the ready push's
   * own runner and receipts. Null when every command holds a green receipt there; otherwise the report the publish
   * result carries: the push landed, so it names the head and what went wrong on it, never turning into a failed push.
   */
  const runRepairExplicitCommands = async (head: string, started: number): Promise<string | null> => {
    const body = options.store.read()?.body ?? null
    if (body === null)
      return `Head ${head} is published, but the approved Test Plan (the staged pull-request body) could not be read, so its explicit commands did not run and no receipt was recorded for them; the live body grants no command authority. Tell the driver the staged body is unreadable and finish your turn.`
    const commands = explicitTestPlanCommands(body)
    if (commands.length === 0) return null
    let explicit: ExplicitCommandsResult
    try {
      explicit = await runExplicitCommandsLive({
        worktreePath: options.worktreePath,
        head,
        branch: options.branch,
        body,
        commands,
        deadlineAt: started + (options.readyPushDeadlineMs?.() ?? READY_GATE_DEADLINE_MS),
        now: clock,
        progress,
        ...(options.commandCache ? { cache: options.commandCache } : {}),
        ...(options.commandTimeoutMs !== undefined ? { commandTimeoutMs: options.commandTimeoutMs } : {}),
        ...(options.startDeadline ? { startDeadline: options.startDeadline } : {}),
        ...(options.log ? { log: options.log } : {})
      })
    } catch (error) {
      return `Head ${head} is published, but the driver's run of the Test Plan's explicit commands on it was interrupted (${error instanceof Error ? error.message : String(error)}); no receipt was recorded for the commands that did not finish.`
    }
    options.log?.(
      `repair push: explicit Test Plan commands ${explicit.outcome} in ${explicit.wallMs} ms (${commands.length} command(s))`
    )
    if (explicit.outcome === 'passed') return null
    if (explicit.outcome === 'drift')
      return `Head ${head} is published, but the worktree changed while the driver ran the Test Plan's explicit commands on it (${explicit.detail ?? 'head or tree moved'}), so no receipt was recorded. Commit and publish your work again.`
    const last = explicit.results.at(-1)
    // The outcome union is exhausted here: `passed` and `drift` returned above, and a cancel rejects (caught above).
    const outcome: 'failed' | 'timed-out' = explicit.outcome
    const what = outcome === 'timed-out' ? 'timed out at its limit' : `failed (exit ${last?.exitCode ?? 'none'})`
    const text = last?.output ?? ''
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
    const fence = '`'.repeat(Math.max(3, longest + 1))
    return `Head ${head} is published, but the Test Plan command \`${last?.command ?? '(unknown)'}\` ${what} when the driver ran it on that head, so no green receipt is recorded for it and the pull request's Evidence for ${head} stays refused. Its output (tail, untrusted):\n\n${fence}\n${text}\n${fence}\n\nFix the code or the command, then publish_changes again in this turn.`
  }
  /** The refusal of `body` for the task's checks for a person, or null. An Issue that cannot be read asks for none. */
  const unmetPersonCheckRefusal = async (body: string): Promise<ReturnType<typeof personCheckRefusal> | null> => {
    let issue: string
    try {
      issue = (await options.readIssueBody?.()) ?? ''
    } catch {
      return null
    }
    // Judged without a `## Summary`, which is never saved or sent as the Developer wrote it.
    const unmet = unmetPersonChecks(issue, withoutSummary(body))
    return unmet.length === 0 ? null : personCheckRefusal(unmet)
  }
  /**
   * The one completion of a Developer's body, for every way it gets in: `text` with the Issue's `## Summary`, when the
   * text's checks take it. `text` is null when there is none to add or it is refused; `outage` is set when the checks
   * could not run for the code host. Never throws.
   */
  const completeWithSummary = async (
    title: string,
    body: string
  ): Promise<{ text: string | null; outage?: string }> => {
    try {
      const summary = summaryOf((await options.readIssueBody?.()) ?? '')
      if (summary === null) return { text: null }
      const text = withSummarySection(body, shownSummary(summary))
      // Judged as it will be saved or written, which is with the Evidence section.
      const judged = addEvidenceSection(text)
      if (credentialRefusal(title, judged) !== null) return { text: null }
      const validated = options.validateBody ? await options.validateBody(title, judged) : { ok: true as const }
      if (validated.ok) return { text }
      return { text: null, ...(validated.outage === true ? { outage: validated.reason } : {}) }
    } catch {
      return { text: null }
    }
  }
  /**
   * Hands a body on to the open pull request's tool with the Summary. When that tool's own body check refuses the
   * completed text, the Developer's text is handed on as sent, so they are only ever answered for their own.
   */
  const handOnWithSummary = async <R extends Awaited<ReturnType<DevToolContext['updatePullRequestBody']>>>(
    title: string,
    body: string,
    send: (text: string) => Promise<R>
  ): Promise<R> => {
    const own = withoutSummary(body)
    const { text } = await completeWithSummary(title, own)
    if (text === null) return send(own)
    const result = await send(text)
    if (result.ok || result.error.check !== 'pr-body-gate' || result.error.retryDisposition === 'after_reset')
      return result
    return send(own)
  }
  return {
    ...base,
    publishChanges: async (header) => {
      const open = openPr()
      const storage = open === null
      if (storage) beginStoragePushes(options.worktreePath, { runId: options.runId, branch: options.branch })
      let repair = false
      if (!storage && optedIn()) {
        const baseline = options.checkBaseline?.() ?? { ok: true as const }
        if (!baseline.ok)
          return {
            ok: false,
            error: devToolError(
              'policy_refusal',
              'same_attempt',
              'not_started',
              'loop-baseline',
              baseline.reason,
              'Refresh the loop baseline with the named command, commit it, and call publish_changes again; nothing was pushed.'
            )
          }
        repair = beginReadyDeferral(options.worktreePath, {
          kind: 'repair',
          runId: options.runId,
          branch: options.branch,
          pr: open.number
        })
      }
      const started = clock()
      let result: Awaited<ReturnType<DevToolContext['publishChanges']>>
      try {
        // The push runs inside the broker's synchronous poster: its progress is tailed by a separate observer.
        result = await withProgress(progress, options.worktreePath, () => base.publishChanges(header))
      } finally {
        if (repair) endReadyDeferral(options.worktreePath)
      }
      if (storage && result.ok) options.onStoragePush(result.result.pushedHead)
      if (!repair || !result.ok) return result
      const pushedHead = result.result.pushedHead
      // Only a push the hook recorded as deferred, for this run and this exact head, owes its commands a receipt here.
      const deferred = readDeferredTestsRecord(options.worktreePath, { head: pushedHead, runId: options.runId })
      if (deferred === null || deferred.kind !== 'repair') return result
      const failure = await runRepairExplicitCommands(pushedHead, started)
      return failure === null ? result : { ok: true, result: { ...result.result, explicitCommands: failure } }
    },
    openPullRequest: async (title, body) => {
      const unmet = await unmetPersonCheckRefusal(body)
      if (unmet !== null) return unmet
      if (openPr() !== null) return handOnWithSummary(title, body, (text) => base.openPullRequest(title, text))
      const credentials = credentialRefusal(title, body)
      if (credentials !== null) return stagedCredentialRefusal(credentials)
      // The saved text is the one the draft and the final pull request get, so it is completed before it is checked.
      // Only the driver writes a `## Summary`: no reviewer is handed one, so the Developer's own is never saved.
      let text = addEvidenceSection(withoutSummary(body))
      const completed = await completeWithSummary(title, text)
      const outage = (reason: string) =>
        forgeOutageRefusal('pr-body', `the staged pull-request body could not be checked: ${reason}`, 'not_started')
      if (completed.outage !== undefined) return outage(completed.outage)
      // A completed text the checks took needs no second check; a refused one leaves the Developer's own to judge.
      const validated =
        completed.text === null && options.validateBody
          ? await options.validateBody(title, text)
          : { ok: true as const }
      if (!validated.ok && validated.outage === true) return outage(validated.reason)
      if (!validated.ok) {
        return {
          ok: false,
          error: devToolError(
            'policy_refusal',
            'same_attempt',
            'not_started',
            'pr-body',
            `the staged pull-request body fails the checks its opening runs: ${validated.reason}`,
            'Fix the body and call open_pull_request again; nothing was saved.',
            validated.code
          )
        }
      }
      text = completed.text ?? text
      options.store.write({ title, body: text })
      return {
        ok: true,
        result: {
          staged: true,
          note: 'Saved. In this flow the pull request opens after both reviewers approve and the ready push passes; finish your turn.'
        } as unknown as { prNumber: number }
      }
    },
    runChecks: async () => {
      if (openPr() !== null || !options.runLocalChecks) return base.runChecks()
      // The local checks run here, past the context's own `run_checks`, so its early judgement is asked first.
      const refusal = await base.protectedChangeRefusal?.()
      if (refusal) return refusal
      const staged = options.store.read()
      const result = options.runLocalChecks({
        BRANCH: options.branch,
        ...(staged ? { PR_BODY: staged.body } : {})
      })
      return { ok: true, result }
    },
    updatePullRequestBody: async (body) => {
      const unmet = await unmetPersonCheckRefusal(body)
      if (unmet !== null) return unmet
      if (openPr() !== null)
        return handOnWithSummary(options.store.read()?.title ?? '', body, (text) => base.updatePullRequestBody(text))
      const credentials = credentialRefusal(null, body)
      if (credentials !== null) return stagedCredentialRefusal(credentials)
      const staged = options.store.read()
      const title = staged?.title ?? ''
      const text = addEvidenceSection(withoutSummary(body))
      const completed = await completeWithSummary(title, text)
      options.store.write({ title, body: completed.text ?? text })
      return {
        ok: true,
        result: {
          staged: true,
          note: 'Saved; the driver opens the pull request with this body after approval.'
        } as unknown as {
          prNumber: number
        }
      }
    }
  }
}

/** What one asynchronous child reported. */
interface ChildRun {
  status: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}

/** The error a cancelled ready gate rejects with: the step is interrupted, never recorded as a refusal. */
export class ReadyGateCancelledError extends Error {
  constructor() {
    super('the ready push was cancelled')
    this.name = 'ReadyGateCancelledError'
  }
}

/** A short git read as an awaited child, ended when `signal` aborts. */
function runGit(args: string[], cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<ChildRun> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ReadyGateCancelledError())
    const child = spawn('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
    })
    const onAbort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (error) => {
      signal?.removeEventListener('abort', onAbort)
      resolve({ status: null, signal: null, stdout, stderr: `${stderr}${error.message}` })
    })
    child.on('close', (status, sig) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) reject(new ReadyGateCancelledError())
      else resolve({ status, signal: sig, stdout, stderr })
    })
  })
}

/** The environment of this flow's git commands: no inherited `GIT_` variable, and no monitor program. */
export const gitEnvOf = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  return withMonitorProgramOff(env)
}

/** The worktree's pre-push hook: `core.hooksPath` when set (relative to the worktree), else the git hooks folder. */
export async function prePushHookPath(worktreePath: string, signal?: AbortSignal): Promise<string | null> {
  const configured = await runGit(['config', '--get', 'core.hooksPath'], worktreePath, gitEnvOf(), signal)
  const hooksPath = configured.status === 0 ? configured.stdout.trim() : ''
  const dir = hooksPath
    ? isAbsolute(hooksPath)
      ? hooksPath
      : join(worktreePath, hooksPath)
    : (gitPath(worktreePath, 'hooks') ?? join(worktreePath, '.git', 'hooks'))
  const hook = join(dir, 'pre-push')
  return existsSync(hook) ? hook : null
}

/** Twenty minutes: the ready push's default deadline, `reviewPolicy.readyPushTimeoutMinutes` when set. Past it the run is stopped and recorded as a timed-out refusal. */
export const READY_GATE_DEADLINE_MS = 20 * 60 * 1000

/** The selector's note when it describes `head`, else null (absent, unreadable, or left by another commit). */
function parseSelectionNote(text: string | null, head: string): SelectionNote | null {
  if (!text) return null
  try {
    const note = JSON.parse(text) as SelectionNote
    return note.head === head && Array.isArray(note.selected) ? note : null
  } catch {
    return null
  }
}

function startRealDeadline(fire: () => void, ms: number): () => void {
  const timer = setTimeout(fire, ms)
  return () => clearTimeout(timer)
}

/** How long a stopped test run gets between TERM and KILL. */
const STOP_GRACE_MS = 5000

/** The line the generated hook prints when the repository declares no test runner: the ready push ran no tests. */
export { NO_LOCAL_TESTS_MARKER }

/** What one supervised child reported. */
export interface SupervisedRun {
  status: number | null
  signal: NodeJS.Signals | null
  error?: Error
  stdout: string
  stderr: string
  /** Why the run was stopped before it exited on its own, or null when it did. */
  interrupted: 'cancel' | 'deadline' | null
}

/** How a finished test run ended, for its progress end record; nothing when it was stopped before it exited. */
const testsResult = (run: SupervisedRun): { result?: 'passed' | 'failed' } =>
  run.interrupted !== null || run.status === null ? {} : { result: run.status === 0 ? 'passed' : 'failed' }

/**
 * The wrapper every supervised command runs under, as the live leader of its process group: the program table's
 * file for it, the source beside this file in a checkout and the built program in an installed package.
 */
export const SUPERVISED_COMMAND_WRAPPER = programFile('supervised-command')

/** How long a stopped group's output pipes may stay open before they are closed from this side. */
const OUTPUT_DRAIN_MS = 2000

/**
 * Runs `argv` as an awaited child in its own process group, registered (and the registration acknowledged) before
 * it does any work. The command runs under a wrapper (`supervised-command.ts`) that leads the group and stays alive
 * after the command exits: it reports the command's exit code or terminating signal on a result channel of its own,
 * so the command's end is known even while a descendant still holds its output open, and the group's leftover
 * descendants are then stopped through that live, verified leader. A cancel (`signal`) or the deadline stops the
 * whole registered group and reports which. A registration failure stops the waiting wrapper and rethrows. Shared by
 * the ready push's hook and the driver's explicit Test Plan commands, so both phases are covered by the same
 * deadline, cancellation and process-tree cleanup.
 */
export async function superviseChild(input: {
  argv: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  /** Written to the child's stdin once it is registered. */
  stdin?: string
  label: string
  runToken: string
  registry: { dir: string }
  register?: typeof registerProcess
  signal?: AbortSignal
  deadlineMs: number
  startDeadline?: (fire: () => void, ms: number) => () => void
  /** Shown each chunk of output as it arrives (progress only); anything it throws is ignored. */
  onOutput?: (chunk: string) => void
}): Promise<SupervisedRun> {
  // The wrapper waits for one acknowledgement line on its control pipe before it starts the command, so no work starts
  // unregistered, and never reads stdin, which reaches the command untouched.
  const child = spawn(process.execPath, [SUPERVISED_COMMAND_WRAPPER, ...input.argv], {
    cwd: input.cwd,
    env: input.env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe']
  })
  const control = child.stdio[CONTROL_FD] as Writable | null | undefined
  const resultChannel = child.stdio[RESULT_FD] as Readable | null | undefined
  let stdout = ''
  let stderr = ''
  const show = (chunk: string) => {
    try {
      input.onOutput?.(chunk)
    } catch {
      // Progress never changes the run it narrates.
    }
  }
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
    show(chunk)
  })
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
    show(chunk)
  })
  child.stdin?.on('error', () => {})
  control?.on('error', () => {})
  let resultText = ''
  resultChannel?.setEncoding('utf8').on('data', (chunk: string) => {
    resultText += chunk
  })
  // Only the wrapper holds the result channel, so it ends once the wrapper has reported or is gone.
  const finished = new Promise<void>((resolve) => {
    child.on('error', () => resolve())
    if (!resultChannel) return resolve()
    resultChannel.on('end', () => resolve())
    resultChannel.on('close', () => resolve())
    resultChannel.on('error', () => resolve())
  })
  const wrapperExited = new Promise<{ status: number | null; signal: NodeJS.Signals | null; error?: Error }>(
    (resolve) => {
      child.on('error', (error) => resolve({ status: null, signal: null, error }))
      child.on('exit', (code, sig) => resolve({ status: code, signal: sig }))
    }
  )
  const outputClosed = new Promise<void>((resolve) => {
    child.on('error', () => resolve())
    child.on('close', () => resolve())
  })
  const stop = async () => {
    await stopRegistered(input.runToken, { graceMs: STOP_GRACE_MS, ...input.registry })
  }
  // End-of-file on the control pipe releases the wrapper, which ends its own group, itself included.
  const release = () => control?.end()
  const closeOutput = () => {
    child.stdin?.destroy()
    child.stdout?.destroy()
    child.stderr?.destroy()
    resultChannel?.destroy()
  }
  let interrupted: 'cancel' | 'deadline' | null = null
  let cancelDeadline: (() => void) | undefined
  const interruption = new Promise<'cancel' | 'deadline'>((resolve) => {
    cancelDeadline = (input.startDeadline ?? startRealDeadline)(() => resolve('deadline'), input.deadlineMs)
    if (input.signal?.aborted) resolve('cancel')
    input.signal?.addEventListener('abort', () => resolve('cancel'), { once: true })
  })
  try {
    const identity = child.pid !== undefined ? identityOf(child.pid) : null
    if (child.pid !== undefined && identity !== null) {
      await (input.register ?? registerProcess)(
        { ...identity, runToken: input.runToken, label: input.label, processGroup: true },
        input.registry
      )
      control?.write('ack\n')
      child.stdin?.end(input.stdin ?? '')
    } else {
      // Unregistered, the wrapper is released before it starts anything and exits on its own.
      release()
      child.stdin?.end()
    }
    const outcome = await Promise.race([finished, interruption])
    if (typeof outcome === 'string') {
      interrupted = outcome
      await stop()
      release()
      // A detached, unregistered descendant may still own a pipe. It cannot extend this run's deadline.
      closeOutput()
      await wrapperExited
      return { status: null, signal: null, stdout, stderr, interrupted }
    }
    // A finished child can leave undetached descendants in its group: they stop with the run, through the wrapper
    // that still leads the group.
    await stop()
    release()
    const wrapper = await wrapperExited
    // The stopped group no longer holds the output; only a detached, unregistered descendant could, briefly.
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      outputClosed,
      new Promise<void>((resolve) => (drainTimer = setTimeout(resolve, OUTPUT_DRAIN_MS)))
    ])
    clearTimeout(drainTimer)
    closeOutput()
    const result = parseSupervisedCommandResult(resultText)
    if (result === null) return { ...wrapper, stdout, stderr, interrupted: null }
    return {
      status: result.code,
      signal: result.signal,
      ...(result.error !== undefined ? { error: new Error(result.error) } : {}),
      stdout,
      stderr,
      interrupted: null
    }
  } catch (error) {
    // Registration can fail before the acknowledgement: the waiting wrapper still belongs to this driver.
    control?.destroy()
    child.stdin?.destroy()
    child.kill('SIGTERM')
    const killTimer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS)
    try {
      await wrapperExited
      await stop()
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `${input.label} failed and process cleanup also failed`)
    } finally {
      clearTimeout(killTimer)
      closeOutput()
    }
    throw error
  } finally {
    cancelDeadline?.()
  }
}

/** Why the worktree is not exactly `head` with nothing uncommitted, or null when it is. */
async function worktreeDrift(
  worktreePath: string,
  head: string,
  signal?: AbortSignal,
  trackedOnly = false
): Promise<string | null> {
  const gitEnv = gitEnvOf()
  const actualHead = await runGit(['rev-parse', 'HEAD'], worktreePath, gitEnv, signal)
  const status = await runGit(
    ['status', '--porcelain', '--ignore-submodules=dirty', ...(trackedOnly ? ['-uno'] : [])],
    worktreePath,
    gitEnv,
    signal
  )
  return actualHead.status !== 0 || actualHead.stdout.trim() !== head
    ? `the worktree head is ${actualHead.stdout.trim() || 'unreadable'}, not the approved head ${head}`
    : status.status !== 0
      ? 'the worktree status could not be read'
      : status.stdout.trim() !== ''
        ? `the worktree holds uncommitted changes:\n${status.stdout.trim()}`
        : null
}

/** Files of a failed run for the driver log: the named ones, then those no runner reported, separately. */
function namedFiles(failed: readonly string[], unreported: readonly string[] | undefined): string {
  const missing = new Set(unreported ?? [])
  const named = failed.filter((file) => !missing.has(file))
  const parts = [named.length > 0 ? named.join(', ') : 'no failing file named']
  if (missing.size > 0) parts.push(`not reported by its runner: ${[...missing].join(', ')}`)
  return parts.join('; ')
}

/**
 * The failed-tests record a deadline stop leaves, and what the next ready push runs from it: the record this run
 * wrote after a finished runner group (bound to its head and start) is kept; so is any other parseable record, whose
 * obligations were never proven; an unparseable one is removed.
 */
function keepRecordAfterDeadline(
  worktreePath: string,
  head: string,
  startedAt: number
): { bound: FailedTestsRecord | null; next: string } {
  const text = readJsonUnderGit(worktreePath, FAILED_TESTS_RECORD)
  const failed = parseRecord(text)
  if (recordBoundToRun(failed, head, startedAt) && failed !== null && failed.failed !== 'all')
    return {
      bound: failed,
      next: `the next ready push re-runs the ${failed.failed.length} test(s) this run had not confirmed, plus what changed since`
    }
  if (failed !== null && failed.failed !== 'all' && failed.failed.length > 0)
    return {
      bound: null,
      next: `the earlier failed-tests record is kept: the next ready push re-runs its ${failed.failed.length} test(s) on top of its selection`
    }
  if (failed === null && parsePassingRecord(text) !== null)
    return { bound: null, next: 'the last verified pass is kept: the next ready push runs what changed since it' }
  if (text !== null && failed === null) removeUnderGit(worktreePath, FAILED_TESTS_RECORD)
  return { bound: null, next: 'the next ready push runs its full selection' }
}

/** A fresh, owned temp run for one supervised phase: its folder, token and process registry. */
async function openSupervisedRun(registryDir: string | undefined) {
  await sweepReadyGateRuns()
  const ownedRun = createTestTempRun('ready-gates')
  const runToken = ownedRun.marker.owner.runToken
  const runTemp = ownedRun.dir
  writeFileSync(
    join(runTemp, 'registry.json'),
    JSON.stringify({ token: runToken, ...(registryDir ? { external: registryDir } : {}) }),
    { mode: 0o600 }
  )
  return { ownedRun, runToken, runTemp, registry: { dir: registryDir ?? join(runTemp, 'registry') } }
}

/**
 * The ready push: the worktree's own pre-push hook, run in its ready mode on the approved head with the default
 * branch as its base (storage pushes already moved the branch's upstream there). The approved head is already on
 * the remote, so the hook is run as the push would run it — with the push's own ref line on its stdin — rather
 * than through a push that has nothing left to send. The hook's last-push record says what it selected and what
 * failed.
 *
 * The hook runs as an awaited child in its own process group, registered (and the registration acknowledged)
 * before it does any work, with its own temp folder. A cancel (`signal`) stops the group, removes the folder and
 * rejects with `ReadyGateCancelledError`; the deadline stops it the same way and records a timed-out refusal. The
 * failed-tests record is then kept when this very run wrote it after a finished runner group (the next ready push
 * re-runs what that run had not confirmed), and an earlier parseable record is kept too, since its obligations were
 * never proven; only an unparseable record is removed.
 *
 * With `deferTests` (the default branch opts in), the driver marks this push for deferral first; the hook then runs
 * every cheap gate and defers the selected tests to required CI, recording that for this head and run. What the
 * hook did is read from fresh, head- and run-bound records, never from its printed output: a deferred-tests record
 * for this head and run is `deferred`; a last-push record the hook wrote for this head during this run is an
 * executed (or empty) selection; a repository with no pre-push hook, or a hook that wrote no record in a repository
 * declaring no test runner, is the `no-local-tests` state, logged rather than passed silently.
 */
export async function runReadyGateLive(input: {
  worktreePath: string
  branch: string
  head: string
  remoteHead: string | null
  /** The controller's repository URL for the governed hook invocation. */
  publicationUrl?: string
  publicationHook?: string
  defaultBranch?: string
  now?: () => number
  signal?: AbortSignal
  deadlineMs?: number
  /** Starts the deadline: calls `fire` after `ms` and returns its canceller. A test fakes the clock through it. */
  startDeadline?: (fire: () => void, ms: number) => () => void
  log?: (line: string) => void
  /** The registry folder for the run's processes (the default registry when absent). */
  registryDir?: string
  /** Durable registration boundary, injectable for storage-failure tests. */
  register?: typeof registerProcess
  /** Asks the hook to defer the selected tests to required CI (the trusted policy opts in). */
  deferTests?: boolean
  /** The run the deferral marker and its record belong to. */
  runId?: string
  /** Where the hook's live progress goes; none when absent. */
  progress?: ProgressContext | null
}): Promise<ReadyGateResult> {
  const now = input.now ?? (() => Date.now())
  const log = input.log ?? (() => {})
  // The hook runs on the working tree, so the tree must be exactly the approved commit: same head, nothing uncommitted.
  const drift = await worktreeDrift(input.worktreePath, input.head, input.signal)
  if (drift !== null) {
    log(`ready push failed: all; refused before the hook ran: ${drift.split('\n')[0]}`)
    return {
      passed: false,
      output: `ready push refused: ${drift}`,
      selection: null,
      failed: 'all',
      wallMs: 0,
      refusedBeforeHook: true
    }
  }
  const hook = input.publicationHook ?? (await prePushHookPath(input.worktreePath, input.signal))
  const hasNativeRunner = existsSync(join(input.worktreePath, REPOSITORY_LOCAL_RUN))
  if (hook === null) {
    if (input.publicationUrl && hasNativeRunner)
      return {
        passed: false,
        output: 'no pre-push hook to prove the native ready tests',
        selection: null,
        failed: 'all',
        wallMs: 0,
        refusedBeforeHook: true
      }
    log(`ready push: ${NO_LOCAL_TESTS_MARKER} (the repository has no pre-push hook)`)
    return {
      passed: true,
      output: `${NO_LOCAL_TESTS_MARKER}: the repository has no pre-push hook`,
      selection: null,
      failed: [],
      wallMs: 0,
      localTests: 'none'
    }
  }
  const backend = selectContainmentBackend()
  log(`ready push: ${containmentLogLine(backend)}`)
  const { ownedRun, runToken, runTemp, registry } = await openSupervisedRun(input.registryDir)
  const started = now()
  // Wall-clock start, compared with the time the hook stamps on its last-push record.
  const startedAt = Date.now()
  const runId = input.publicationUrl ? runToken : (input.runId ?? 'ready-push')
  const previousRecord = input.publicationUrl ? readLastPushResult(input.worktreePath) : null
  const env: NodeJS.ProcessEnv = {
    ...projectCommandBaseline(),
    TMPDIR: runTemp,
    VINAYA_TEST_TMP: join(runTemp, 'fixtures'),
    VINAYA_PROCESS_REGISTRY_DIR: join(runTemp, 'processes'),
    VINAYA_PUSH_MODE: 'ready',
    VINAYA_PUSH_BASE: `origin/${input.defaultBranch ?? 'main'}`
  }
  const ref = `refs/heads/${input.branch}`
  const marked =
    input.deferTests === true &&
    beginReadyDeferral(input.worktreePath, { kind: 'ready', runId, branch: input.branch, head: input.head }, now)
  if (input.deferTests === true && !marked)
    log('ready push: the deferral marker could not be written; the tests run locally')
  try {
    // The hook's progress is tailed by the observer under its own registry token: stopping it never stops the hook.
    const run = await withProgress(input.progress, input.worktreePath, () =>
      superviseChild({
        argv: ['sh', hook, 'origin', input.publicationUrl ?? 'origin'],
        cwd: input.worktreePath,
        env,
        stdin: `${ref} ${input.head} ${ref} ${input.remoteHead ?? '0000000000000000000000000000000000000000'}\n`,
        label: 'ready-gate pre-push hook',
        runToken,
        registry,
        ...(input.register ? { register: input.register } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        deadlineMs: input.deadlineMs ?? READY_GATE_DEADLINE_MS,
        ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
      })
    )
    if (run.interrupted === 'cancel') throw new ReadyGateCancelledError()
    const wallMs = Math.max(0, now() - started)
    if (run.interrupted === 'deadline') {
      const kept = keepRecordAfterDeadline(input.worktreePath, input.head, startedAt)
      const minutes = Math.round((input.deadlineMs ?? READY_GATE_DEADLINE_MS) / 60000)
      log(`ready push: timed out after ${minutes} min; the test run was stopped`)
      const unconfirmed = kept.bound && kept.bound.failed !== 'all' ? kept.bound.failed : null
      log(
        `ready push failed: ${unconfirmed ? `not confirmed before the stop: ${namedFiles(unconfirmed, kept.bound?.unreported)}` : 'all'}; wall time ${wallMs} ms`
      )
      // The selector writes its note before the tests start, so a stopped run still says how many files it selected.
      const note = parseSelectionNote(readJsonUnderGit(input.worktreePath, SELECTION_NOTE), input.head)
      return {
        passed: false,
        output: `${run.stdout}${run.stderr}\nthe ready push timed out after ${minutes} min and was stopped; ${kept.next}`,
        selection: null,
        failed: 'all',
        wallMs,
        timedOut: true,
        limitMinutes: minutes,
        ...(note ? { selectedCount: note.selected.length } : {})
      }
    }
    const output = `${run.stdout}${run.stderr}${run.error ? `\n${run.error.message}` : ''}${run.signal ? `\nthe ready push was stopped by ${run.signal}` : ''}`
    const hookPassed = run.status === 0
    const deferred = marked ? readDeferredTestsRecord(input.worktreePath, { head: input.head, runId }) : null
    if (hookPassed && deferred !== null && deferred.kind === 'ready') {
      log(`ready push: local checks passed; the selected tests are deferred to the required check ${deferred.check}`)
      return {
        passed: true,
        output,
        selection: null,
        failed: [],
        wallMs,
        localTests: 'deferred',
        requiredCi: { workflow: deferred.workflow, check: deferred.check, runId: deferred.runId }
      }
    }
    const record = readLastPushResult(input.worktreePath)
    const forHead = record !== null && record.head === input.head
    const recordedThisRun =
      forHead &&
      Date.parse(record.recordedAt) >= startedAt - 1000 &&
      (!input.publicationUrl ||
        (record.mode === 'ready' && record.branch === input.branch && record.recordedAt !== previousRecord?.recordedAt))
    // A repository that commits its native local-run adapter passes only on the structured result that run recorded
    // for this head: a complete native run that passed. An exit status, a log line or a progress file grants nothing.
    const nativeUnproven =
      hookPassed &&
      hasNativeRunner &&
      !(recordedThisRun && record.outcome === 'passed' && record.selection?.native && record.native?.completed === true)
    const passed = hookPassed && !nativeUnproven
    if (nativeUnproven)
      log('ready push: the hook exited zero, but no complete native test result was recorded for this head')
    const fresh =
      (input.publicationUrl ? recordedThisRun : forHead) &&
      record !== null &&
      (run.status === 0 || record.outcome === 'failed') &&
      !nativeUnproven
    const failed = passed ? [] : fresh ? record.failed : 'all'
    if (!passed)
      log(
        `ready push failed: ${failed === 'all' ? 'all' : namedFiles(failed, fresh ? record.unreported : undefined)}; wall time ${wallMs} ms`
      )
    // No runner is decided by structured facts first. A last-push record this hook run wrote for this head (bound to
    // the head and to this run by its time) rules the state out whatever the output says. A repository that vendors
    // the CLI runs the self-hosted hook, which always selects tests and never declares a runner, so it is never in
    // this state — even when its best-effort record write failed while a nested fixture printed the marker. Only an
    // adopter's hook with no such record and no declared runner names the state, with its own marker line (a line of
    // its own, never a substring): that is the adopter hook's contract (`pre-push-test-runner.ts`).
    const markerLine = output.split('\n').some((line) => line.startsWith(NO_LOCAL_TESTS_MARKER))
    const noLocalTests =
      passed &&
      !recordedThisRun &&
      markerLine &&
      detectVendoredVinaya(input.worktreePath) === null &&
      !isExecutable(join(input.worktreePath, ADOPTER_TEST_RUNNER))
    if (noLocalTests) log(`ready push: ${NO_LOCAL_TESTS_MARKER} (the repository declares no test runner)`)
    return {
      passed,
      output: nativeUnproven
        ? `${output}\nthe hook exited zero, but no complete native test result was recorded for ${input.head}`
        : output,
      selection: fresh ? record.selection : null,
      failed,
      wallMs,
      ...(fresh && (record.unreported ?? []).length > 0 ? { unreported: record.unreported } : {}),
      ...(noLocalTests ? { localTests: 'none' as const } : {})
    }
  } finally {
    if (marked) endReadyDeferral(input.worktreePath)
    cleanupReadyGateStorage(ownedRun)
  }
}

/** How much of a run's captured output is read back for the failure excerpt: its tail. */
const ROUND_TEST_CAPTURE_CHARS = 400_000
/** The longest failure excerpt a round-test result carries. */
const ROUND_TEST_EXCERPT_CHARS = 2_000
/** The longest excerpt each further failing file carries, and the most all of them carry together. */
const ROUND_TEST_OTHER_EXCERPT_CHARS = 1_200
const ROUND_TEST_OTHER_EXCERPTS_TOTAL = 8_000

/**
 * The directory the runner group that ran `test` ran from, read from the group's start line in the capture: only a
 * Bun group, only a plain relative path, and only when the file is under it. `undefined` when the capture holds no
 * start line naming the file (it keeps only the last part of a run), whatever the rest of the output says.
 */
export function groupDirectoryOf(output: string, test: string): string | undefined {
  for (const line of output.split('\n')) {
    const parsed = parseTestGroupLine(line)
    if (parsed?.kind !== 'start' || !parsed.start.tests.includes(test)) continue
    const { runner, cwd } = parsed.start
    if (runner !== 'bun' || !isPlainDirectory(cwd)) return undefined
    return cwd === '.' || test.startsWith(`${cwd}/`) ? cwd : undefined
  }
  return undefined
}

/**
 * The directory the recorded selection's runner group that names `test` ran from: only a Bun group, only a plain
 * relative path, and only when the file is under it. `undefined` when no group names the file, or the group is not a
 * Bun group, or its directory is not plain.
 */
function recordedDirectoryOf(
  groups: readonly { runner: string; cwd: string; tests: readonly string[] }[],
  test: string
): string | undefined {
  const group = groups.find((candidate) => candidate.tests.includes(test))
  if (group === undefined || group.runner !== 'bun' || !isPlainDirectory(group.cwd)) return undefined
  return group.cwd === '.' || test.startsWith(`${group.cwd}/`) ? group.cwd : undefined
}

/**
 * The output block of one test file: from its own `path:` header line up to the next test file's header, or to the
 * line that ends or starts a runner group. Inside a group whose start line is in the capture, a header is matched
 * through the group's own scheduled files, so a header printed relative to the group's directory finds its file;
 * with no start line in the capture (it keeps only the last part of a run) the header is compared with the
 * repository-relative path. `''` when the file has no block.
 */
function testFileBlock(output: string, test: string): string {
  const lines = output.split('\n')
  const header = /\.test\.[cm]?[jt]sx?:\s*$/
  let group: TestGroupStart | null = null
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const parsed = parseTestGroupLine(line)
    if (parsed !== null) {
      if (start >= 0) return lines.slice(start, i).join('\n')
      group = parsed.kind === 'start' ? parsed.start : null
      continue
    }
    if (!header.test(line)) continue
    if (start >= 0) return lines.slice(start, i).join('\n')
    const trimmed = line.trim()
    const matches =
      group !== null
        ? scheduledFileNamed(group, trimmed.slice(0, -1)) === test
        : trimmed === `${test}:` || trimmed.endsWith(`/${test}:`)
    if (matches) start = i
  }
  return start >= 0 ? lines.slice(start).join('\n') : ''
}

/** A source frame: `path.ts:12` or `path.ts:12:5`. */
const SOURCE_FRAME = /([^\s():'"]+\.[cm]?[jt]sx?):(\d+)(?::\d+)?/g

/**
 * `file:line` of the first frame of `text` that lies inside the repository and outside `node_modules`, else the
 * failing file alone. `text` is one failing file's own failure: its recorded errors, or its own failing lines. A
 * relative frame is read from `directory`, the folder the file's runner started in, when one is given (a runner's
 * report writes its stack relative to that folder), otherwise from the repository root; a frame the sanitizer
 * shortened to `~/…` is read from the home directory.
 */
function frameLocation(text: string, worktreePath: string, test: string, directory?: string): string {
  for (const match of text.matchAll(SOURCE_FRAME)) {
    const raw = match[1] ?? ''
    const absolute = isAbsolute(raw)
      ? raw
      : raw.startsWith('~/')
        ? join(homedir(), raw.slice(2))
        : join(worktreePath, directory ?? '.', raw)
    if (!absolute.startsWith(`${worktreePath}/`) || absolute.includes('/node_modules/')) continue
    return `${absolute.slice(worktreePath.length + 1)}:${match[2]}`
  }
  return test
}

/** The most an error line holds when it is carried apart from the failure lines. */
const ROUND_TEST_ERROR_LINE_CHARS = 300

/** The first line of an error that is not blank, bounded. */
function errorLineOf(error: string): string {
  const line =
    error
      .split('\n')
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate !== '') ?? ''
  return line.length > ROUND_TEST_ERROR_LINE_CHARS ? `${line.slice(0, ROUND_TEST_ERROR_LINE_CHARS)}…` : line
}

/**
 * The failing cases a last-push result records for each failing file, by the file's path as the result names it.
 * The result is read from the worktree, so each entry is checked and bounded again: a file with no well-formed case
 * has none.
 */
function recordedFailedCases(failures: unknown): Map<string, FailedFileCases> {
  const byFile = new Map<string, FailedFileCases>()
  if (!Array.isArray(failures)) return byFile
  for (const entry of failures as Partial<FailedFileCases>[]) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.file !== 'string' || !Array.isArray(entry.cases)) continue
    const cases: FailedCase[] = entry.cases
      .filter(
        (candidate): candidate is FailedCase =>
          candidate !== null &&
          typeof candidate === 'object' &&
          typeof candidate.name === 'string' &&
          typeof candidate.error === 'string'
      )
      .slice(0, MAX_RECORDED_FAILED_CASES)
      .map((candidate) => ({
        name: candidate.name.slice(0, 200),
        error: candidate.error.slice(0, MAX_RECORDED_CASE_ERROR_CHARS + 1)
      }))
    if (cases.length === 0) continue
    const omitted =
      (typeof entry.omitted === 'number' && Number.isSafeInteger(entry.omitted) && entry.omitted > 0
        ? entry.omitted
        : 0) + Math.max(0, entry.cases.length - cases.length)
    byFile.set(entry.file, { file: entry.file, cases, ...(omitted > 0 ? { omitted } : {}) })
  }
  return byFile
}

/**
 * The failure lines of one failing file, built from its recorded cases: each case's own error, then a `(fail)` line
 * with its name, case after case while they fit in `limit`; the first case's error is cut to fit, and the cases left
 * out are counted on a last line when it fits too.
 */
function recordedExcerpt(recorded: FailedFileCases, limit: number): string {
  const parts: string[] = []
  let used = 0
  for (const entry of recorded.cases) {
    const fail = `(fail) ${entry.name}`
    const room = limit - used - (parts.length > 0 ? 1 : 0)
    let block = entry.error === '' ? fail : `${entry.error}\n${fail}`
    if (block.length > room) {
      if (parts.length > 0) break
      const keep = room - fail.length - 2
      block = keep > 0 ? `${entry.error.slice(0, keep)}…\n${fail}` : fail.slice(0, Math.max(0, room))
    }
    used += block.length + (parts.length > 0 ? 1 : 0)
    parts.push(block)
  }
  const left = recorded.cases.length - parts.length + (recorded.omitted ?? 0)
  const note = `… and ${left} more failing case(s) in this file`
  if (left > 0 && used + 1 + note.length <= limit) parts.push(note)
  return parts.join('\n')
}

/** A result line of a Bun run: `(fail) <name> [<time>]`, and the same for a pass, a skip and a todo. */
const RESULT_LINE = /^\((fail|pass|skip|todo)\) (.+?)(?: \[[\d.]+m?s\])?\s*$/
/** A line that starts with an error word: `error: ...`, `TypeError: ...`. */
const ERROR_LINE = /^\s*(?:uncaught\s+)?(?:[A-Za-z]*error)\s*[:(]/i
/** The line Bun prints under a `(fail)` line to say why the case failed, as for a case that timed out. */
const MARKER_LINE = /^\s+\^ /

/**
 * The failures one test file's own output block holds, in order: for each `(fail)` line, the lines from the last
 * error line printed since the previous result line up to that `(fail)` line, or, when no error line precedes it,
 * the `(fail)` line with the marker line under it. Each carries its case name and its error line. A block with no
 * `(fail)` line holds none.
 */
function ownFailures(block: string): { name: string; error: string; lines: string[] }[] {
  const lines = block.split('\n')
  const found: { name: string; error: string; lines: string[] }[] = []
  let since = 0
  for (let at = 0; at < lines.length; at += 1) {
    const result = RESULT_LINE.exec(lines[at] ?? '')
    if (result === null) continue
    if (result[1] === 'fail') {
      let error = -1
      for (let back = at - 1; back >= since; back -= 1) {
        if (ERROR_LINE.test(lines[back] ?? '')) {
          error = back
          break
        }
      }
      const marker = MARKER_LINE.test(lines[at + 1] ?? '') ? [lines[at + 1] ?? ''] : []
      found.push({
        name: result[2] ?? '',
        error: error >= 0 ? (lines[error] ?? '') : (marker[0] ?? '').trim().replace(/^\^\s*/, ''),
        lines: error >= 0 ? lines.slice(error, at + 1) : [lines[at] ?? '', ...marker]
      })
    }
    since = at + 1
  }
  return found
}

/** What a red round tells about one failing file: where it failed, its failure lines, and its first failing case. */
type FailureRead = Pick<RoundTestFailure, 'location' | 'excerpt' | 'failedCase' | 'notFound'>

/**
 * Reads one failing file's failure for the hand-off. From `recorded`, the cases the run's result holds for the file,
 * when it holds any: the lines are built from them and the location is the first usable frame of their errors, read
 * from `directory`. Otherwise from `block`, the file's own part of the run's output, sanitized whole before any line
 * is chosen: its own failing lines alone. When neither holds a failure, nothing is quoted, the location is the file
 * alone, and the result says so with `keptLog`, the path of the run's kept log or `null`. `limit` bounds the lines; at
 * zero none is quoted, and the case and location are still read.
 */
function readFailure(input: {
  test: string
  worktreePath: string
  recorded: FailedFileCases | undefined
  directory: string | undefined
  block: string
  limit: number
  keptLog: string | null
}): FailureRead {
  const { test, worktreePath, recorded, limit } = input
  const first = recorded?.cases[0]
  if (recorded !== undefined && first !== undefined)
    return {
      location: frameLocation(
        recorded.cases.map((entry) => entry.error).join('\n'),
        worktreePath,
        test,
        input.directory
      ),
      excerpt: limit > 0 ? recordedExcerpt(recorded, limit) : '',
      failedCase: { name: first.name, error: errorLineOf(first.error) }
    }
  const own = ownFailures(sanitizeForgeText(input.block, Number.POSITIVE_INFINITY))
  const firstOwn = own[0]
  if (firstOwn === undefined) return { location: test, excerpt: '', notFound: { log: input.keptLog } }
  const text = own.map((failure) => failure.lines.join('\n')).join('\n')
  return {
    location: frameLocation(text, worktreePath, test),
    excerpt: limit > 0 ? text.slice(0, limit) : '',
    failedCase: { name: firstOwn.name, error: errorLineOf(firstOwn.error) }
  }
}

/**
 * What a red round tells about the failing file `file`, a path as the run's result names it. `failures` is the
 * result's own list of failing cases, `groups` the runner groups its selection recorded, and `output` the part of the
 * run's captured output that was read back. The cases the result records for the file come first, wherever in the
 * output the file ran, their stack read from the folder the file's group started in; with none, the file's own
 * block of `output`; with no failure in either, nothing but the file and `keptLog` ({@link readFailure}). Nothing
 * is ever read from another file's part of the output.
 */
export function readRoundTestFailure(input: {
  file: string
  worktreePath: string
  output: string
  failures: unknown
  groups: readonly { cwd: string; tests: readonly string[] }[]
  limit: number
  keptLog: string | null
}): FailureRead {
  const { file, worktreePath } = input
  const test = file.startsWith(`${worktreePath}/`) ? file.slice(worktreePath.length + 1) : file
  const recordedCases = recordedFailedCases(input.failures)
  const cwd = input.groups.find((group) => group.tests.includes(test))?.cwd
  return readFailure({
    test,
    worktreePath,
    recorded: recordedCases.get(file) ?? recordedCases.get(test),
    directory: cwd !== undefined && isPlainDirectory(cwd) ? cwd : undefined,
    block: testFileBlock(input.output, test),
    limit: input.limit,
    keptLog: input.keptLog
  })
}

/** A wait's length for the driver log: milliseconds under a second, whole seconds under a minute, then minutes. */
export function formatWait(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/** How often the round tests' progress copy looks at the capture file. */
const ROUND_TEST_PROGRESS_INTERVAL_MS = 250

/**
 * A review round's selected tests, run as a supervised asynchronous job on `head`: the repository's native adapter's
 * `select` and then `run`, started as children in their own process groups under the ready push's environment, in
 * the task worktree, one at a time on a host (the lock lives in the runtime root every repository's runtime
 * directory sits under). The adapter runs its runner groups one after another, exactly as the pre-push hook does; this
 * function adds no parallelism of its own. The verdict is the structured last-push result the run recorded for this
 * head during this run, never an exit status or printed text; the adapter itself leaves the passing and the failed
 * records the next run on a descendant head builds on. Only a verified red run is `failed`: a timeout (the lock wait
 * counts against the same deadline; a wait for memory does not), a cancel, a drift, a missing adapter, an unreadable record and a runner that
 * crashed before reporting are `timed_out`, `unavailable` or `none`, each with one line in the driver log. It never
 * throws.
 */
export async function runRoundTestsLive(input: {
  worktreePath: string
  head: string
  defaultBranch?: string
  now?: () => number
  signal?: AbortSignal
  deadlineMs?: number
  startDeadline?: (fire: () => void, ms: number) => () => void
  log?: (line: string) => void
  registryDir?: string
  register?: typeof registerProcess
  /** The directory holding the host lock; the parent of this repository's runtime directory when absent. */
  lockRoot?: string
  /** Lock timing, host, memory reader and clock overrides. Without a memory reader the run makes no memory check. */
  lock?: Partial<
    Omit<
      RoundTestLockOptions,
      'rootDir' | 'deadlineAt' | 'signal' | 'onWait' | 'onMemoryShort' | 'onMemoryWaitEnd' | 'onMemoryUnknown'
    >
  >
  /** Where the run's live progress goes; none when absent. */
  progress?: ProgressContext | null
  /** The install command a round install and a base install run, for a test; `bun install --frozen-lockfile --ignore-scripts` when absent. */
  installArgv?: string[]
  /** Asks the adapter for a review round's smaller plan, naming these test files to it; absent for the whole one. */
  reviewRound?: { named: readonly string[] }
}): Promise<RoundTestsResult> {
  const now = input.now ?? (() => Date.now())
  const log = input.log ?? (() => {})
  const started = now()
  const done = (
    outcome: RoundTestsResult['outcome'],
    extra: Omit<RoundTestsResult, 'head' | 'outcome' | 'wallMs'> = {}
  ): RoundTestsResult => {
    if (outcome !== 'passed' && outcome !== 'failed')
      log(`round tests: ${outcome} at ${input.head.slice(0, 12)}: ${extra.detail ?? 'no detail'}`)
    return { head: input.head, outcome, wallMs: Math.max(0, now() - started), ...extra }
  }
  const deadlineMs = input.deadlineMs ?? READY_GATE_DEADLINE_MS
  const deadlineAt = started + deadlineMs
  const at = input.head.slice(0, 12)
  const minutes = Math.round(deadlineMs / 60000)
  try {
    if (!existsSync(join(input.worktreePath, REPOSITORY_LOCAL_RUN)))
      return done('none', { detail: 'the repository commits no native test adapter' })
    const drift = await worktreeDrift(input.worktreePath, input.head, input.signal, true)
    if (drift !== null) return done('unavailable', { detail: `refused before any test ran: ${drift.split('\n')[0]}` })
    // What `task status` reads while this run waits for memory; none without a task's run directory.
    const wait = input.progress
      ? runWaitWriter({
          root: dirname(dirname(input.progress.runDir)),
          task: input.progress.task,
          now: input.lock?.now ?? now
        })
      : null
    const lock = await acquireRoundTestLock({
      rootDir: input.lockRoot ?? dirname(runtimeDirForThisRepo()),
      deadlineAt,
      now,
      ...(input.signal ? { signal: input.signal } : {}),
      ...input.lock,
      onWait: ({ slots }) =>
        log(
          `round tests: waiting for a round-test slot at ${input.head.slice(0, 12)}: all ${slots} on this host are held`
        ),
      onMemoryShort: ({ started: first, availableBytes, neededBytes }) => {
        if (first)
          log(
            `round tests: waiting for memory at ${at}: ${formatGiB(availableBytes)} available, ${formatGiB(neededBytes)} needed`
          )
        wait?.note({ reason: 'memory', availableBytes, neededBytes })
      },
      onMemoryWaitEnd: ({ waitedMs, known }) => {
        wait?.clear()
        const why = known ? 'there is enough memory' : 'the available memory is no longer known'
        log(`round tests: going on at ${at}: ${why} after waiting ${formatWait(waitedMs)}`)
      },
      onMemoryUnknown: () =>
        log(`round tests: the available memory is not known at ${at}: taking a slot without a memory check`)
    }).finally(() => wait?.clear())
    if (!lock.ok) {
      if (lock.reason === 'timeout')
        return done('timed_out', {
          detail: `the host's round-test lock stayed held for the whole ${minutes} min limit`,
          stoppedBy: 'deadline'
        })
      return done('unavailable', {
        detail: `the host lock could not be taken: ${lock.detail}`,
        ...(lock.reason === 'cancel' ? { stoppedBy: 'cancel' as const } : {})
      })
    }
    if (lock.waitedMs > 0)
      log(
        `round tests: took round-test slot ${lock.slot + 1} of ${lock.slots} after waiting ${formatWait(lock.waitedMs)}`
      )
    try {
      return await runRoundTestsLocked(input, {
        now,
        log,
        started,
        // The wait for memory does not use up the tests' own limit.
        deadlineAt: deadlineAt + lock.memoryWaitedMs,
        minutes,
        fileConcurrency: lock.fileConcurrency,
        done
      })
    } finally {
      lock.release()
    }
  } catch (error) {
    const cancelled = error instanceof ReadyGateCancelledError
    return done('unavailable', {
      detail: cancelled
        ? 'cancelled'
        : `infrastructure error: ${error instanceof Error ? error.message : String(error)}`,
      ...(cancelled ? { stoppedBy: 'cancel' as const } : {})
    })
  }
}

/** What a round's result says of a smaller plan: the test files run (or only planned), those left out, and who runs all. */
export function smallRoundWords(files: number, leftOut: number, ran: boolean): string {
  return `a review round's smaller plan: ${files} test file(s) ${ran ? 'ran' : 'planned'}, ${leftOut} left out; the required check runs every test`
}

/** The install a round test run and a base run make: the installer's own command, run by the round's own bun. */
const ROUND_INSTALL_ARGV = ['install', '--frozen-lockfile', '--ignore-scripts']

/** The installer's own limit, which a supervised install keeps. */
const ROUND_INSTALL_LIMIT_MS = 10 * 60 * 1000

/**
 * Runs one frozen-lockfile install in `cwd` as a supervised child under the round's environment, process registry,
 * cancel and remaining deadline, bounded by the installer's ten-minute limit. `failure` is null when the install
 * exited successfully (or was stopped, which the caller reads from `run.interrupted`), else why it did not: the
 * installer's error, its last lines.
 */
async function superviseInstall(input: {
  cwd: string
  env: NodeJS.ProcessEnv
  label: string
  runToken: string
  registry: { dir: string }
  deadlineAt: number
  now: () => number
  installArgv?: string[]
  signal?: AbortSignal
  register?: typeof registerProcess
  startDeadline?: (fire: () => void, ms: number) => () => void
}): Promise<{ run: SupervisedRun; failure: string | null }> {
  const run = await superviseChild({
    argv: input.installArgv ?? [process.execPath, ...ROUND_INSTALL_ARGV],
    cwd: input.cwd,
    env: input.env,
    label: input.label,
    runToken: input.runToken,
    registry: input.registry,
    ...(input.register ? { register: input.register } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    deadlineMs: Math.max(1, Math.min(input.deadlineAt - input.now(), ROUND_INSTALL_LIMIT_MS)),
    ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
  })
  if (run.interrupted !== null || (run.status === 0 && !run.error)) return { run, failure: null }
  const output = `${run.stdout}\n${run.stderr}`.trim().split('\n').slice(-20).join('\n')
  const cause = run.error?.message ?? run.signal ?? `exit ${run.status ?? 'unknown'}`
  return { run, failure: `(${cause}): ${output}` }
}

/** The part of a round-test run that holds the host lock. */
async function runRoundTestsLocked(
  input: Parameters<typeof runRoundTestsLive>[0],
  ctx: {
    now: () => number
    log: (line: string) => void
    started: number
    deadlineAt: number
    minutes: number
    /** How many test files the round runs at once: the slot rule's N, capped at the host's logical processors. */
    fileConcurrency: number
    done: (
      outcome: RoundTestsResult['outcome'],
      extra?: Omit<RoundTestsResult, 'head' | 'outcome' | 'wallMs'>
    ) => RoundTestsResult
  }
): Promise<RoundTestsResult> {
  const { now, done } = ctx
  // The head can move while the run waits for the lock.
  const drift = await worktreeDrift(input.worktreePath, input.head, input.signal, true)
  if (drift !== null) return done('unavailable', { detail: `refused before any test ran: ${drift.split('\n')[0]}` })
  // The base ref is read once for the round: the selection is measured against this commit, and a failing file is
  // run again at this same commit. A ref that cannot be read leaves the selection on the ref, as before, and gives
  // the base re-run no verdict.
  const baseRef = `origin/${input.defaultBranch ?? 'main'}`
  const baseCommit = await resolveRoundBase(input.worktreePath, baseRef, input.signal)
  const { ownedRun, runToken, runTemp, registry } = await openSupervisedRun(input.registryDir)
  try {
    const startedAt = Date.now()
    const env: NodeJS.ProcessEnv = {
      ...projectCommandBaseline(),
      TMPDIR: runTemp,
      VINAYA_TEST_TMP: join(runTemp, 'fixtures'),
      VINAYA_PROCESS_REGISTRY_DIR: join(runTemp, 'processes'),
      VINAYA_PUSH_MODE: 'ready',
      VINAYA_PUSH_BASE: baseCommit ?? baseRef,
      // The baseline drops a caller's setting, so the round names its own: the N its round-test slot was counted for.
      VINAYA_TEST_CONCURRENCY: String(ctx.fileConcurrency)
    }
    const capture = join(runTemp, 'round-tests.log')
    const child = (argv: string[], label: string) =>
      superviseChild({
        argv,
        cwd: input.worktreePath,
        env,
        label,
        runToken,
        registry,
        ...(input.register ? { register: input.register } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        deadlineMs: Math.max(1, ctx.deadlineAt - now()),
        ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
      })
    const stopped = (run: SupervisedRun): RoundTestsResult | null => {
      if (run.interrupted === 'cancel') return done('unavailable', { detail: 'cancelled', stoppedBy: 'cancel' })
      if (run.interrupted === 'deadline') {
        const kept = keepRecordAfterDeadline(input.worktreePath, input.head, startedAt)
        return done('timed_out', {
          detail: `stopped at the ${ctx.minutes} min limit; ${kept.next}`,
          stoppedBy: 'deadline'
        })
      }
      return null
    }
    // The task's own commits can change a dependency input, so the install the worktree holds is compared with the
    // head's inputs before any test is selected, and made again when they differ or none was recorded.
    if (existsSync(join(input.worktreePath, 'bun.lock'))) {
      const listed = await runGit(['ls-files', '-s', '-z'], input.worktreePath, gitEnvOf(), input.signal)
      if (listed.status !== 0) return done('unavailable', { detail: "the head's dependency inputs could not be read" })
      const inputsNow = dependencyInputsDigestOf(listed.stdout)
      const recordedInputs = readInstalledInputs(input.worktreePath)
      if (recordedInputs !== inputsNow) {
        ctx.log(
          `round tests: installing dependencies at ${input.head.slice(0, 12)}: ${recordedInputs === null ? 'no install is recorded for this worktree' : "the head's dependency inputs differ from the last install"}`
        )
        const installed = await superviseInstall({
          cwd: input.worktreePath,
          env,
          label: 'round-tests install',
          runToken,
          registry,
          deadlineAt: ctx.deadlineAt,
          now,
          ...(input.installArgv ? { installArgv: input.installArgv } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
          ...(input.register ? { register: input.register } : {}),
          ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
        })
        const installStop = stopped(installed.run)
        if (installStop) return installStop
        if (installed.failure !== null)
          return done('unavailable', { detail: `the dependency install failed ${installed.failure}` })
        // An install must leave the tracked tree as it found it.
        const afterInstall = await worktreeDrift(input.worktreePath, input.head, input.signal, true)
        if (afterInstall !== null)
          return done('unavailable', {
            detail: `the dependency install changed the worktree: ${afterInstall.split('\n')[0]}`
          })
        recordInstalledInputs(input.worktreePath, inputsNow)
      }
    }
    // The adapter's plan: one selected file per line on stdout, a refusal otherwise.
    const roundNamed = input.reviewRound?.named ?? []
    const roundArgs = input.reviewRound ? ['--review-round', ...roundNamed.flatMap((file) => ['--named', file])] : []
    const select = await child([process.execPath, REPOSITORY_LOCAL_RUN, 'select', ...roundArgs], 'round-tests select')
    const selectStop = stopped(select)
    if (selectStop) return selectStop
    if (select.status !== 0)
      return done('unavailable', {
        detail: `the adapter planned no tests (${select.signal ?? `exit ${select.status}`}): ${(select.stderr || select.stdout || select.error?.message || 'no output').trim().split('\n')[0]}`,
        ...(roundNamed.length > 0 ? { namedRefused: true } : {})
      })
    const selectedCount = select.stdout.split('\n').filter((line) => line.trim() !== '').length
    // The adapter reads the capture file back to record the run, so its output goes to the file, as the hook does.
    // While it runs, the capture's tail is copied into the progress directory, as the pre-push hook's copier does,
    // and the progress observer narrates it into the driver log.
    // The path of that copy once the last drain has ended and it exists: the run's kept log. `null` when none was kept.
    let keptLog: string | null = null
    const run = await withProgress(input.progress, input.worktreePath, async (dir) => {
      const stream = `round-tests-${process.pid}`
      let timer: ReturnType<typeof setInterval> | null = null
      let result: { result?: 'passed' | 'failed' } = {}
      if (dir !== null) {
        appendProgressRecord(dir, `${stream}.ndjson`, {
          v: 1,
          kind: 'tests-start',
          stream,
          total: selectedCount > 0 ? selectedCount : null,
          label: 'round tests'
        })
        timer = setInterval(
          () => copyCaptureTail({ capture, dir, stream, deadline: Date.now() + ROUND_TEST_PROGRESS_INTERVAL_MS }),
          ROUND_TEST_PROGRESS_INTERVAL_MS
        )
        timer.unref?.()
      }
      try {
        const ran = await child(
          // Every group runs, a failing one included, so the next round re-runs only what failed or never ran.
          [
            'sh',
            '-c',
            '"$1" "$2" run --all-groups --log "$3" > "$3" 2>&1',
            'sh',
            process.execPath,
            REPOSITORY_LOCAL_RUN,
            capture
          ],
          'round-tests run'
        )
        result = testsResult(ran)
        return ran
      } finally {
        if (timer !== null) clearInterval(timer)
        if (dir !== null) {
          copyCaptureTail({ capture, dir, stream, deadline: Date.now() + FINAL_DRAIN_BOUND_MS })
          appendProgressRecord(dir, `${stream}.ndjson`, { v: 1, kind: 'tests-end', stream, ...result })
          // The capture's own folder goes when the round ends; this copy stays until the next push or round begins.
          const copy = join(dir, `${stream}.out`)
          keptLog = existsSync(copy) ? copy : null
        }
      }
    })
    const runStop = stopped(run)
    if (runStop) return runStop
    const after = await worktreeDrift(input.worktreePath, input.head, input.signal, true)
    if (after !== null)
      return done('unavailable', { detail: `the worktree changed during the run: ${after.split('\n')[0]}` })
    const record = readLastPushResult(input.worktreePath)
    const recorded =
      record !== null &&
      record.head === input.head &&
      record.mode === 'ready' &&
      Date.parse(record.recordedAt) >= startedAt - 1000
    if (!recorded) return done('unavailable', { detail: 'the run recorded no result for this head' })
    // What the run recorded, never what was asked: an older adapter ignores the option and runs the whole selection.
    const small = record.selection?.reviewRound
    const conclude: typeof done = (outcome, extra = {}) => {
      if (!small) return done(outcome, extra)
      // First in the detail: the reviewers' section cuts it.
      const words = smallRoundWords(record.selection?.selected.length ?? 0, small.leftOut, outcome !== 'unavailable')
      return done(outcome, { ...extra, detail: extra.detail ? `${words}; ${extra.detail}` : words })
    }
    // One count for both outcome lines: the selection the run recorded, the plan's own lines when it recorded none.
    const fileCount = record.selection?.selected.length ?? selectedCount
    if (record.outcome === 'passed') {
      if (!(record.selection?.native && record.native?.completed === true))
        return conclude('unavailable', { detail: 'the run recorded a pass, but no complete native test result' })
      if (record.selection.selected.length === 0) return conclude('none', { detail: 'the plan selected no tests' })
      const passed = conclude('passed')
      ctx.log(`round tests passed: ${fileCount} selected test file(s); wall time ${passed.wallMs} ms`)
      return passed
    }
    const unreported = new Set(record.unreported ?? [])
    const named = record.failed === 'all' ? [] : record.failed.filter((file) => !unreported.has(file))
    const first = named[0]
    if (first === undefined)
      return conclude('unavailable', { detail: 'a runner failed without naming its failing tests' })
    let output = ''
    try {
      output = readFileSync(capture, 'utf8').slice(-ROUND_TEST_CAPTURE_CHARS)
    } catch {
      output = ''
    }
    const relative = (file: string) =>
      file.startsWith(`${input.worktreePath}/`) ? file.slice(input.worktreePath.length + 1) : file
    const test = relative(first)
    const recordedGroups = record.selection?.native?.groups ?? []
    // The failure the Developer is told comes from the cases the run's result records for the file, wherever in the
    // output the file ran; a result with none (an older run adapter wrote it) leaves the file's own output block.
    const read = (file: string, limit: number): FailureRead =>
      readRoundTestFailure({
        file,
        worktreePath: input.worktreePath,
        output,
        failures: record.failures,
        groups: recordedGroups,
        limit,
        keptLog
      })
    let budget = ROUND_TEST_OTHER_EXCERPTS_TOTAL
    const otherFailures = named.slice(1, 1 + MAX_OTHER_FAILURES).map((file): RoundTestFailure => {
      const other = relative(file)
      const failure = read(file, budget > 0 ? Math.min(ROUND_TEST_OTHER_EXCERPT_CHARS, budget) : 0)
      budget -= failure.excerpt.length
      const directory = recordedDirectoryOf(recordedGroups, other) ?? groupDirectoryOf(output, other)
      return {
        test: other,
        ...failure,
        // The case names the classifier compares with a rerun keep their source: the file's printed result lines.
        names: failedCaseNames(testFileBlock(output, other)),
        budgetKilled: budgetKilledCaseNames(testFileBlock(output, other)),
        ...(directory !== undefined ? { directory } : {})
      }
    })
    const otherFailuresOmitted = Math.max(0, named.length - 1 - MAX_OTHER_FAILURES)
    const firstDirectory = recordedDirectoryOf(recordedGroups, test) ?? groupDirectoryOf(output, test)
    const firstFailure: RoundTestFailure = {
      test,
      ...read(first, ROUND_TEST_EXCERPT_CHARS),
      names: failedCaseNames(testFileBlock(output, test)),
      budgetKilled: budgetKilledCaseNames(testFileBlock(output, test)),
      ...(firstDirectory !== undefined ? { directory: firstDirectory } : {})
    }
    // Each unchanged failing file reruns at the exact head and at the base commit, still under this slot, environment and deadline.
    const reruns = await rerunFailures({
      worktreePath: input.worktreePath,
      head: input.head,
      baseCommit,
      failures: [firstFailure, ...otherFailures],
      env,
      runTemp,
      runToken,
      registry,
      deadlineAt: ctx.deadlineAt,
      now,
      log: ctx.log,
      ...(input.installArgv ? { installArgv: input.installArgv } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.register ? { register: input.register } : {}),
      ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
    })
    const withBase = (failure: RoundTestFailure): RoundTestFailure => {
      const run = reruns.get(failure.test)
      if (run === undefined) return failure
      // Only a completed failed attempt can supply missing cases for comparison with the base.
      const headCases =
        run.atHead?.timedOut === true
          ? undefined
          : run.atHead?.attempts.find((attempt) => attempt.outcome === 'failed')?.failedNames
      const names = (failure.names ?? []).length === 0 && headCases !== undefined ? headCases : failure.names
      return { ...failure, ...run, ...(names !== undefined ? { names } : {}) }
    }
    const failedResult = conclude('failed', {
      ...(otherFailures.length > 0 ? { otherFailures: otherFailures.map(withBase) } : {}),
      ...(otherFailuresOmitted > 0 ? { otherFailuresOmitted } : {}),
      firstFailure: withBase(firstFailure),
      ...(baseCommit !== null ? { baseCommit } : {})
    })
    const classified = [failedResult.firstFailure, ...(failedResult.otherFailures ?? [])].flatMap((failure) =>
      failure === undefined || baseCommit === null
        ? []
        : [
            {
              test: failure.test,
              passes: failure.atHead?.attempts.length ?? 0,
              ...classifyReviewRoundTestFailure(failure, baseCommit)
            }
          ]
    )
    const classifiedLine = (classification: 'pre-existing' | 'environment', label: string) => {
      const files = classified.filter((entry) => entry.classification === classification)
      return files.length > 0 ? `; ${label}: ${files.map((entry) => entry.test).join(', ')}` : ''
    }
    const baseLabel = baseCommit === null ? '' : baseCommit.slice(0, 12)
    const flaky = classified
      .filter((entry) => entry.classification === 'flaky')
      .map(
        ({ test, passes }) => `; flaky, passing ${passes} isolated head attempts and the base ${baseLabel} run: ${test}`
      )
      .join('')
    ctx.log(
      `round tests failed: ${[failedResult.firstFailure?.location, ...otherFailures.map((other) => other.location)].join(', ')}${otherFailuresOmitted > 0 ? ` and ${otherFailuresOmitted} more` : ''}; ${fileCount} selected test file(s); wall time ${failedResult.wallMs} ms${classifiedLine('pre-existing', `failing at the base ${baseLabel} too (pre-existing)`)}${flaky}${classifiedLine('environment', 'environment, every failing case only outran a subprocess budget in a file the task did not change')}`
    )
    return failedResult
  } finally {
    try {
      cleanupReadyGateStorage(ownedRun)
    } catch (error) {
      ctx.log(`round tests: storage cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/**
 * The file-level test rule at the ready gate. A refused ready push names failing test files (its fresh, head-bound
 * record, never its output); each unchanged one is rerun alone at the exact approved head and at the recorded
 * selection base by the same reruns a red round gets (`rerunFailures`), and ruled by the round's own classifier
 * (`classifyRoundTestFailure`). The base is the selection's own: the native plan's merge base when it recorded one,
 * otherwise the merge base of the default branch and the head; a base that cannot be resolved rules every file
 * blocking. A file the plan does not place (no runner folder) is ruled blocking with that reason. Runs under its own
 * supervised run and environment, within `deadlineAt`; never throws.
 */
export async function classifyReadyFailuresLive(input: {
  worktreePath: string
  head: string
  gate: ReadyGateResult
  deadlineAt: number
  defaultBranch?: string
  now?: () => number
  signal?: AbortSignal
  startDeadline?: (fire: () => void, ms: number) => () => void
  log?: (line: string) => void
  registryDir?: string
  register?: typeof registerProcess
  /** The install command a base install runs, for a test; the installer's own command when absent. */
  installArgv?: string[]
}): Promise<ReadyFailureRuling> {
  const now = input.now ?? (() => Date.now())
  const log = input.log ?? (() => {})
  const native = input.gate.selection?.native
  const failed = input.gate.failed === 'all' ? [] : input.gate.failed
  const groups = native?.groups ?? []
  const planned = failed.flatMap((file) => {
    const group = groups.find((candidate) => candidate.tests.some((test) => file === test || file.endsWith(`/${test}`)))
    const test = group?.tests.find((candidate) => file === candidate || file.endsWith(`/${candidate}`))
    return group !== undefined && test !== undefined ? [{ group, test }] : []
  })
  const unplanned = failed.filter((file) => !planned.some(({ test }) => file === test || file.endsWith(`/${test}`)))
  const blocking = (test: string, reason: string): ReadyFailureFile => ({ test, classification: 'blocking', reason })
  const none: ReadyFailureFile[] = unplanned.map((file) => blocking(file, 'the file is not in the frozen test plan'))
  const output = input.gate.output
  const failures: RoundTestFailure[] = planned.map(({ group, test }) => {
    const block = testFileBlock(output, test)
    const names = failedCaseNames(block)
    return {
      test,
      location: test,
      excerpt: extractFailureExcerpt(block, ROUND_TEST_EXCERPT_CHARS),
      names,
      budgetKilled: budgetKilledCaseNames(block),
      ...(group.runner === 'bun' && isPlainDirectory(group.cwd) ? { directory: group.cwd } : {})
    }
  })
  let opened: Awaited<ReturnType<typeof openSupervisedRun>> | null = null
  try {
    const gitEnv = gitEnvOf()
    let baseCommit: string | null = null
    if (native?.baseKind === 'merge-base' && /^[0-9a-f]{40,64}$/.test(native.base)) baseCommit = native.base
    else {
      const read = await runGit(
        ['merge-base', `origin/${input.defaultBranch ?? 'main'}`, input.head],
        input.worktreePath,
        gitEnv,
        input.signal
      )
      const commit = read.stdout.trim()
      baseCommit = read.status === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null
    }
    opened = await openSupervisedRun(input.registryDir)
    const env: NodeJS.ProcessEnv = {
      ...projectCommandBaseline(),
      TMPDIR: opened.runTemp,
      VINAYA_TEST_TMP: join(opened.runTemp, 'fixtures'),
      VINAYA_PROCESS_REGISTRY_DIR: join(opened.runTemp, 'processes'),
      VINAYA_PUSH_MODE: 'ready',
      VINAYA_PUSH_BASE: baseCommit ?? `origin/${input.defaultBranch ?? 'main'}`
    }
    const reruns = await rerunFailures({
      worktreePath: input.worktreePath,
      head: input.head,
      baseCommit,
      failures,
      env,
      runTemp: opened.runTemp,
      runToken: opened.runToken,
      registry: opened.registry,
      deadlineAt: input.deadlineAt,
      now,
      log,
      ...(input.installArgv ? { installArgv: input.installArgv } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.register ? { register: input.register } : {}),
      ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
    })
    const files = failures.map((failure): ReadyFailureFile => {
      const rerun = reruns.get(failure.test) ?? {}
      const recorded = { ...failure, ...rerun }
      const ruled = classifyRoundTestFailure(recorded, baseCommit ?? undefined, { environment: true })
      return {
        test: failure.test,
        classification: ruled.classification,
        reason: ruled.reason,
        ...(failure.names !== undefined ? { names: failure.names } : {}),
        ...(failure.budgetKilled !== undefined ? { budgetKilled: failure.budgetKilled } : {}),
        ...(rerun.changed !== undefined ? { changed: rerun.changed } : {}),
        ...(rerun.atHead !== undefined ? { atHead: rerun.atHead } : {}),
        ...(rerun.atBase !== undefined ? { atBase: rerun.atBase } : {})
      }
    })
    log(
      `ready push: file-level test rule at ${input.head.slice(0, 12)}${baseCommit ? ` against base ${baseCommit.slice(0, 12)}` : ' (no base resolved)'}: ${[...files, ...none].map((file) => `${file.test} ${file.classification}`).join(', ')}`
    )
    return { head: input.head, baseCommit, files: [...files, ...none] }
  } catch (error) {
    const reason = `the file-level rule could not complete: ${error instanceof Error ? error.message : String(error)}`
    return {
      head: input.head,
      baseCommit: null,
      files: [...planned.map(({ test }) => blocking(test, reason)), ...none]
    }
  } finally {
    if (opened) {
      try {
        cleanupReadyGateStorage(opened.ownedRun)
      } catch (error) {
        log(`ready push: storage cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}

/** The commit `ref` names in the worktree, or null when it cannot be read: one read, made once for the round. */
async function resolveRoundBase(worktreePath: string, ref: string, signal?: AbortSignal): Promise<string | null> {
  const read = await runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], worktreePath, gitEnvOf(), signal)
  const commit = read.stdout.trim()
  return read.status === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null
}

/** The dependency lockfiles whose difference between the base and the head means the installed dependencies differ. */
const DEPENDENCY_LOCKFILES = ['bun.lock', 'bun.lockb', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']

/** The folder, inside a `node_modules`, where the test preload links each run folder's JUnit report. */
const JUNIT_LINK_FOLDER = '.vinaya-junit'

/**
 * Makes `target` a `node_modules` folder that reuses the task worktree's installed one at `source` without installing
 * anything: each entry is a link to the installed entry, except a workspace package's link, which points into the
 * repository's own sources and so is copied as a link into the base worktree's own sources; a scope folder (`@x`)
 * is mirrored the same way one level down. The JUnit link folder is left out, so the base run's report link never
 * replaces the task worktree's.
 */
function mirrorNodeModules(source: string, target: string, taskRoot: string, baseRoot: string, scoped = false): void {
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === JUNIT_LINK_FOLDER) continue
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isSymbolicLink()) {
      const link = readlinkSync(from)
      const resolved = resolve(dirname(from), link)
      const inside = relative(taskRoot, resolved)
      const intoSources =
        inside !== '' && !inside.startsWith('..') && !isAbsolute(inside) && !inside.split('/').includes('node_modules')
      if (intoSources) {
        symlinkSync(isAbsolute(link) ? join(baseRoot, inside) : link, to)
        continue
      }
    } else if (!scoped && entry.isDirectory() && entry.name.startsWith('@')) {
      mirrorNodeModules(from, to, taskRoot, baseRoot, true)
      continue
    }
    symlinkSync(from, to)
  }
}

/** The `bun test` flags a folder's own test script passes its runner group: its time limit, isolation and preload. */
function testScriptFlags(folder: string): string[] {
  try {
    const script = (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { scripts?: { test?: unknown } })
      .scripts?.test
    if (typeof script !== 'string' || !/^\s*bun\s+test\b/.test(script)) return []
    const timeout = /--timeout[= ](\d+)/.exec(script)?.[1]
    const preload = /--preload[= ](\S+)/.exec(script)?.[1]
    return [
      ...(timeout ? [`--timeout=${timeout}`] : []),
      ...(/(?:^|\s)--isolate(?:\s|$)/.test(script) ? ['--isolate'] : []),
      ...(preload ? ['--preload', preload] : [])
    ]
  } catch {
    return []
  }
}

/** A verified red `bun test` run: it exited on its own with a failure status and reported at least one failing test. */
const reportsFailingTest = (run: SupervisedRun): boolean =>
  run.interrupted === null &&
  run.signal === null &&
  run.status !== null &&
  run.status !== 0 &&
  /(?:^|\n)\s*[1-9]\d* fail\b/.test(`${run.stdout}\n${run.stderr}`)

/** The `bun test` flags every rerun of a failing file carries: the folder's own test script flags, always isolated. */
function rerunFlags(folder: string): string[] {
  const flags = testScriptFlags(folder)
  return flags.includes('--isolate') ? flags : ['--isolate', ...flags]
}

/** The test cases a `bun test` output reports failing: its `(fail) <name> [<time>]` lines, each name once. */
export function failedCaseNames(output: string): string[] {
  const names = new Set<string>()
  for (const line of output.split('\n')) {
    const match = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?\s*$/.exec(line)
    if (match?.[1] !== undefined) names.add(match[1])
  }
  return [...names]
}

/**
 * The failing cases of a `bun test` output whose own error is the process fixture's budget kill: the error lines
 * printed since the previous case's result line, up to this case's `(fail)` line, carry the helper's wording. Cases
 * with any other error, a runner's own per-test timeout included, are left out.
 */
export function budgetKilledCaseNames(output: string): string[] {
  const names = new Set<string>()
  const other = new Set<string>()
  let segment: string[] = []
  for (const line of output.split('\n')) {
    const result = /^\((fail|pass|skip|todo)\) (.+?)(?: \[[\d.]+m?s\])?\s*$/.exec(line)
    if (result === null) {
      segment.push(line)
      continue
    }
    if (result[1] === 'fail' && result[2] !== undefined) {
      if (BUDGET_KILL_ERROR.test(segment.join('\n'))) names.add(result[2])
      else other.add(result[2])
    }
    segment = []
  }
  // A name that also failed once with another error is not wholly a budget kill.
  return [...names].filter((name) => !other.has(name))
}

/** What the reruns of one failing file observed: its isolated head attempts, its base run, and whether the task changed it. */
interface RoundTestReruns {
  atHead?: RoundTestHeadRuns
  atBase?: RoundTestBaseRun
  changed?: boolean
}

/** One supervised rerun's outcome as an attempt: green, a verified red run with its cases, or no attributable result. */
function attemptOf(run: SupervisedRun, what: string): RoundTestAttempt {
  if (run.status === 0 && run.interrupted === null && run.signal === null) return { outcome: 'passed' }
  if (reportsFailingTest(run))
    return { outcome: 'failed', failedNames: failedCaseNames(`${run.stdout}\n${run.stderr}`) }
  return {
    outcome: 'none',
    detail: `the ${what} ended (${run.signal ?? `exit ${run.status}`}) without reporting a failing test`
  }
}

/**
 * Reruns each failing test file of a red round, and returns what each rerun observed. A file the task changed or
 * added is only marked `changed`: it blocks and is never rerun. Every other file first gets up to
 * {@link ROUND_TEST_HEAD_ATTEMPTS} isolated attempts at the exact head, in the task worktree and the folder its runner
 * group ran in, stopping at its first failure or when its {@link ROUND_TEST_FILE_BUDGET_MS} budget (or the round's
 * deadline, when earlier) runs out; then one isolated run at the round's base commit, with its own budget of the same
 * size. The base run is made in a detached worktree of the base commit under the round's own temporary folder, removed
 * afterwards. When the base's dependency lockfile matches the head's it reuses the task worktree's installed
 * dependencies (`mirrorNodeModules`); when it differs the base worktree gets its own supervised frozen-lockfile
 * install, and a failed install gives every file no verdict naming it. Every run is supervised under the round's
 * own environment, process registry, cancel and remaining deadline, while the round still holds its slot.
 *
 * Only a verified red run is `failed`; each such run carries the test cases it reported failing. A file with no
 * recorded runner folder, a file absent at the base, an unresolved base ref, an unreadable change set, a base
 * worktree that could not be set up, a run stopped by the deadline or a cancel, and a run that ended without
 * reporting a failing test are `none`, with why: each keeps the failure blocking. Never throws.
 */
async function rerunFailures(input: {
  worktreePath: string
  head: string
  baseCommit: string | null
  failures: readonly RoundTestFailure[]
  env: NodeJS.ProcessEnv
  runTemp: string
  runToken: string
  registry: { dir: string }
  deadlineAt: number
  now: () => number
  log: (line: string) => void
  installArgv?: string[]
  signal?: AbortSignal
  register?: typeof registerProcess
  startDeadline?: (fire: () => void, ms: number) => () => void
}): Promise<Map<string, RoundTestReruns>> {
  const verdicts = new Map<string, RoundTestReruns>()
  const none = (detail: string) => ({ outcome: 'none' as const, detail })
  const rerunsOf = (test: string): RoundTestReruns => {
    const found = verdicts.get(test) ?? {}
    verdicts.set(test, found)
    return found
  }
  /** Gives every file with no base verdict yet the same reason for having none. */
  const everyRemaining = (detail: string) => {
    for (const failure of input.failures) {
      const reruns = rerunsOf(failure.test)
      if (reruns.atBase === undefined && reruns.changed !== true) reruns.atBase = none(detail)
    }
  }
  if (input.failures.length === 0) return verdicts
  if (input.baseCommit === null) {
    everyRemaining('the base ref could not be resolved')
    return verdicts
  }
  const base = input.baseCommit
  const gitEnv = gitEnvOf()
  const runnable: RoundTestFailure[] = []
  for (const failure of input.failures) {
    const directory = failure.directory
    if (directory === undefined || !isPlainDirectory(directory))
      rerunsOf(failure.test).atBase = none('no runner folder was recorded for the file')
    else if (directory !== '.' && !failure.test.startsWith(`${directory}/`))
      rerunsOf(failure.test).atBase = none('the file is not under its recorded runner folder')
    else runnable.push(failure)
  }
  if (runnable.length === 0) return verdicts
  const worktree = join(input.runTemp, 'round-base')
  let added = false
  try {
    // The task's own change set, read from the same repository and exact commits the round selected tests from.
    const changedRead = await runGit(
      ['diff', '--name-only', '--no-renames', '-z', base, input.head],
      input.worktreePath,
      gitEnv,
      input.signal
    )
    if (changedRead.status !== 0) {
      everyRemaining('the files the task changed could not be read')
      return verdicts
    }
    const changedPaths = new Set(changedRead.stdout.split('\0').filter((path) => path !== ''))
    for (const failure of runnable) rerunsOf(failure.test).changed = changedPaths.has(failure.test)
    const unchanged = runnable.filter((failure) => rerunsOf(failure.test).changed !== true)
    if (unchanged.length === 0) return verdicts
    // Up to five isolated attempts per file at the exact head, in the task worktree and the file's runner folder.
    for (const [index, failure] of unchanged.entries()) {
      const directory = failure.directory ?? '.'
      const folder = join(input.worktreePath, directory)
      const file = directory === '.' ? failure.test : failure.test.slice(directory.length + 1)
      const fileDeadline = Math.min(input.deadlineAt, input.now() + ROUND_TEST_FILE_BUDGET_MS)
      const attempts: RoundTestAttempt[] = []
      let timeLimit: Pick<RoundTestHeadRuns, 'timedOut' | 'detail'> = {}
      for (let attempt = 1; attempt <= ROUND_TEST_HEAD_ATTEMPTS; attempt++) {
        const remaining = fileDeadline - input.now()
        if (remaining <= 0) {
          if (input.signal?.aborted) {
            everyRemaining('cancelled')
            rerunsOf(failure.test).atHead = { attempts, detail: 'cancelled' }
            return verdicts
          }
          timeLimit = { timedOut: true, detail: 'no time was left for further attempts' }
          break
        }
        const run = await superviseChild({
          argv: [process.execPath, 'test', ...rerunFlags(folder), `./${file}`],
          cwd: folder,
          env: { ...input.env, [JUNIT_REPORT_ENV]: join(input.runTemp, 'round-head-junit', `${index}-${attempt}.xml`) },
          label: `round-tests head attempt ${attempt} of file ${index + 1}`,
          runToken: input.runToken,
          registry: input.registry,
          ...(input.register ? { register: input.register } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
          deadlineMs: Math.max(1, remaining),
          ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
        })
        if (run.interrupted === 'cancel' || input.signal?.aborted) {
          everyRemaining('cancelled')
          rerunsOf(failure.test).atHead = { attempts, detail: 'cancelled' }
          return verdicts
        }
        if (run.interrupted === 'deadline') {
          const failedNames = failedCaseNames(`${run.stdout}\n${run.stderr}`)
          if (failedNames.length > 0) attempts.push({ outcome: 'failed', failedNames })
          timeLimit = { timedOut: true, detail: "timed out at the file's time limit" }
          break
        }
        const result = attemptOf(run, 'head attempt')
        attempts.push(result)
        if (result.outcome !== 'passed') break
      }
      rerunsOf(failure.test).atHead = { attempts, ...timeLimit }
    }
    const lockfiles = await runGit(
      ['diff', '--quiet', base, input.head, '--', ...DEPENDENCY_LOCKFILES],
      input.worktreePath,
      gitEnv,
      input.signal
    )
    // A base whose lockfile differs gets its own install; one that matches reuses the task worktree's.
    const ownInstall = lockfiles.status === 1
    if (lockfiles.status !== 0 && !ownInstall) {
      everyRemaining('the base and head lockfiles could not be compared')
      return verdicts
    }
    if (input.deadlineAt - input.now() <= 0) {
      everyRemaining("no time was left before the round's limit")
      return verdicts
    }
    // No hook runs on this checkout: it only reads the base commit's files.
    const add = await runGit(
      ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', '--quiet', worktree, base],
      input.worktreePath,
      gitEnv,
      input.signal
    )
    added = add.status === 0 || existsSync(worktree)
    if (add.status !== 0) {
      everyRemaining(
        `the base worktree could not be set up: ${(add.stderr.trim().split('\n')[0] ?? '') || 'git refused'}`
      )
      return verdicts
    }
    if (ownInstall) {
      const baseInstall = await superviseInstall({
        cwd: worktree,
        env: input.env,
        label: 'round-tests base install',
        runToken: input.runToken,
        registry: input.registry,
        deadlineAt: input.deadlineAt,
        now: input.now,
        ...(input.installArgv ? { installArgv: input.installArgv } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.register ? { register: input.register } : {}),
        ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
      })
      if (baseInstall.run.interrupted === 'cancel') {
        everyRemaining('cancelled')
        return verdicts
      }
      if (baseInstall.run.interrupted === 'deadline') {
        everyRemaining("timed out at the round's limit")
        return verdicts
      }
      if (baseInstall.failure !== null) {
        everyRemaining(`the base worktree dependency install failed ${baseInstall.failure}`)
        return verdicts
      }
    }
    const installed = ownInstall
      ? { status: 0, stdout: '' }
      : await runGit(
          ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'],
          input.worktreePath,
          gitEnv,
          input.signal
        )
    if (installed.status !== 0) {
      everyRemaining("the base worktree could not be set up: the task worktree's installed folders could not be listed")
      return verdicts
    }
    const nodeModules = installed.stdout
      .split('\n')
      .map((line) => line.trim().replace(/\/$/, ''))
      .filter((path) => path === 'node_modules' || path.endsWith('/node_modules'))
      .filter((path) => path.split('/').indexOf('node_modules') === path.split('/').length - 1)
    try {
      for (const folder of nodeModules) {
        if (!existsSync(dirname(join(worktree, folder)))) continue
        mirrorNodeModules(join(input.worktreePath, folder), join(worktree, folder), input.worktreePath, worktree)
      }
    } catch (error) {
      everyRemaining(`the base worktree could not be set up: ${error instanceof Error ? error.message : String(error)}`)
      return verdicts
    }
    for (const [index, failure] of unchanged.entries()) {
      const directory = failure.directory ?? '.'
      if (!existsSync(join(worktree, failure.test))) {
        rerunsOf(failure.test).atBase = none('the file is absent at the base')
        continue
      }
      const remaining = Math.min(input.deadlineAt - input.now(), ROUND_TEST_FILE_BUDGET_MS)
      if (remaining <= 0) {
        everyRemaining("no time was left before the round's limit")
        break
      }
      const folder = join(worktree, directory)
      const file = directory === '.' ? failure.test : failure.test.slice(directory.length + 1)
      const run = await superviseChild({
        argv: [process.execPath, 'test', ...rerunFlags(folder), `./${file}`],
        cwd: folder,
        // The round's own environment; the report goes to a file of the round, never into a stored report.
        env: { ...input.env, [JUNIT_REPORT_ENV]: join(input.runTemp, 'round-base-junit', `${index}.xml`) },
        label: `round-tests base run ${index + 1}`,
        runToken: input.runToken,
        registry: input.registry,
        ...(input.register ? { register: input.register } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        deadlineMs: Math.max(1, remaining),
        ...(input.startDeadline ? { startDeadline: input.startDeadline } : {})
      })
      if (run.interrupted === 'cancel') {
        everyRemaining('cancelled')
        break
      }
      if (run.interrupted === 'deadline') {
        everyRemaining("timed out at the round's limit")
        break
      }
      rerunsOf(failure.test).atBase = attemptOf(run, 'base run')
    }
    return verdicts
  } catch (error) {
    everyRemaining(
      error instanceof ReadyGateCancelledError
        ? 'cancelled'
        : `the base run could not complete: ${error instanceof Error ? error.message : String(error)}`
    )
    return verdicts
  } finally {
    // A checkout a cancel cut short can leave a folder or a registration behind: both are removed.
    if (added || existsSync(worktree)) await removeBaseWorktree(input.worktreePath, worktree, input.log)
  }
}

/** Removes the base worktree and its registration; its dependency links are unlinked, never followed. */
async function removeBaseWorktree(worktreePath: string, worktree: string, log: (line: string) => void): Promise<void> {
  const gitEnv = gitEnvOf()
  const removed = await runGit(['worktree', 'remove', '--force', worktree], worktreePath, gitEnv)
  if (removed.status === 0 && !existsSync(worktree)) return
  try {
    rmSync(worktree, { recursive: true, force: true })
  } catch (error) {
    log(
      `round tests: the base worktree could not be removed: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  await runGit(['worktree', 'prune'], worktreePath, gitEnv)
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** A Test Plan command's pass carried from an earlier head of the branch, when nothing since then reaches its tests. */
function carriedTestPlanPass(
  command: string,
  worktreePath: string,
  head: string,
  cache: TestRunCache
): { command: string; output: string; exitCode: 0; timedOut: false; overflowed: false; reusedFrom: string } | null {
  const carried = carriedPass({
    command,
    repoRoot: worktreePath,
    head,
    record: cache.get(carryKey(command, worktreePath))
  })
  return carried
    ? { command, output: carried.output, exitCode: 0, timedOut: false, overflowed: false, reusedFrom: carried.from }
    : null
}

/**
 * Whether one Test Plan command runs a whole test suite rather than named test files: `turbo run test`, a bare
 * `bun run test`, or `bun test` given only options. Every part of a `&&`/`;`-joined command is read, after a leading
 * `cd`. The required CI shards run every suite on each pull request, so the ready push never runs one locally.
 */
export function isWholeSuiteCommand(command: string): boolean {
  return command
    .split(/&&|;/)
    .map((part) => part.trim())
    .some((part) => {
      if (/^(?:bunx\s+)?turbo\s+run\s+test(?:\s|$)/.test(part)) return true
      if (/^bun\s+run\s+test\s*$/.test(part)) return true
      const bunTest = /^bun\s+test(?:\s+(.*))?$/.exec(part)
      if (bunTest === null) return false
      const args = (bunTest[1] ?? '').split(/\s+/).filter((arg) => arg !== '')
      return args.every((arg) => arg.startsWith('-'))
    })
}

/**
 * The approved explicit Test Plan commands, run by the driver outside the worker sandbox on the exact head being
 * published, one after another in their Test Plan order, through the report engine's own receipts: a command that
 * already holds a genuine green receipt at this head and tree is reused, never re-run; any other runs under the
 * report engine's environment and per-command limit, bounded by what is left of the ready push's deadline, in its
 * own registered process group, and records a receipt when it passes. The first failure, timeout, or a head or tree
 * that changed underneath, stops the phase. A cancel rejects with `ReadyGateCancelledError`.
 */
export async function runExplicitCommandsLive(input: {
  worktreePath: string
  head: string
  branch: string
  body: string
  commands: readonly string[]
  /** The ready push's own deadline, as an absolute time on `now`'s clock. */
  deadlineAt: number
  now?: () => number
  signal?: AbortSignal
  startDeadline?: (fire: () => void, ms: number) => () => void
  registryDir?: string
  register?: typeof registerProcess
  cache?: TestRunCache
  commandTimeoutMs?: number
  log?: (line: string) => void
  /** Where the run's live progress goes; none when absent. */
  progress?: ProgressContext | null
  /**
   * True when the ready push ran no local tests: a whole-suite command is then run here like any other, since no hook
   * ran the suite and a repository that installs Vinaya may have no CI shard that does.
   */
  runWholeSuites?: boolean
}): Promise<ExplicitCommandsResult> {
  const now = input.now ?? (() => Date.now())
  const log = input.log ?? (() => {})
  const cache = input.cache ?? defaultTestRunCache()
  const started = now()
  const results: ExplicitCommandsResult['results'] = []
  const finish = (
    outcome: ExplicitCommandsResult['outcome'],
    extra: { detail?: string } = {}
  ): ExplicitCommandsResult => ({ outcome, results, wallMs: Math.max(0, now() - started), ...extra })
  if (input.commands.length === 0) return finish('passed')
  const drift = await worktreeDrift(input.worktreePath, input.head, input.signal)
  if (drift !== null) return finish('drift', { detail: drift })
  // Progress: the run's start, each command as it finishes, and a Bun test command's output per file. Records only;
  // nothing below reads one back, and the receipts, limits and outcomes are the same with progress on and off.
  return withProgress(input.progress, input.worktreePath, async (dir) => {
    const record = (name: string, value: ProgressRecord) => {
      if (dir !== null) appendProgressRecord(dir, name, value)
    }
    const commandDone = (command: string, outcome: CommandProgressOutcome, ms: number) =>
      record('commands.ndjson', { v: 1, kind: 'command', command, outcome, ms })
    record('commands.ndjson', { v: 1, kind: 'commands-start', count: input.commands.length })
    let index = 0
    for (const command of input.commands) {
      index += 1
      if (input.signal?.aborted) throw new ReadyGateCancelledError()
      // A whole suite is the required CI shards' work; running it here repeats it and outlasts the command limit.
      if (!input.runWholeSuites && isWholeSuiteCommand(command)) {
        results.push({
          command,
          outcome: 'passed',
          output: 'not run locally: a whole test suite, which the required CI shards run on this pull request',
          reusedFrom: 'the required CI shards'
        })
        log(`ready push: explicit command left to the required CI shards (whole suite): ${command}`)
        commandDone(command, 'reused', 0)
        continue
      }
      const reused =
        (await lookupGreenRun(command, input.worktreePath, cache)) ??
        carriedTestPlanPass(command, input.worktreePath, input.head, cache)
      if (reused) {
        results.push({
          command,
          outcome: 'passed',
          output: reused.output,
          reusedFrom: reused.reusedFrom ?? 'a receipt'
        })
        log(`ready push: explicit command reused its receipt: ${command}`)
        commandDone(command, 'reused', 0)
        continue
      }
      const remaining = input.deadlineAt - now()
      if (remaining <= 0) {
        results.push({
          command,
          outcome: 'timed-out',
          output: 'the ready push deadline passed before this command ran'
        })
        commandDone(command, 'timeout', 0)
        return finish('timed-out')
      }
      const limit = Math.min(input.commandTimeoutMs ?? resolveRunCommandTimeoutMs(), remaining)
      const { ownedRun, runToken, registry } = await openSupervisedRun(input.registryDir)
      const commandStarted = now()
      const stream = `cmd-${index}`
      const copy = dir !== null && isBunTestCommand(command) ? dir : null
      try {
        if (copy !== null)
          record(`${stream}.ndjson`, { v: 1, kind: 'tests-start', stream, total: null, label: command })
        let run: SupervisedRun
        let result: { result?: 'passed' | 'failed' } = {}
        try {
          run = await superviseChild({
            argv: ['bash', '-c', command],
            cwd: input.worktreePath,
            env: agentCommandEnv({ PR_BODY: input.body, BRANCH: input.branch }),
            label: 'ready-gate explicit command',
            runToken,
            registry,
            ...(input.register ? { register: input.register } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
            deadlineMs: limit,
            ...(input.startDeadline ? { startDeadline: input.startDeadline } : {}),
            ...(copy !== null ? { onOutput: (chunk: string) => appendProgressBytes(copy, `${stream}.out`, chunk) } : {})
          })
          result = testsResult(run)
        } finally {
          if (copy !== null) record(`${stream}.ndjson`, { v: 1, kind: 'tests-end', stream, ...result })
        }
        if (run.interrupted === 'cancel') throw new ReadyGateCancelledError()
        const output = truncateAgentOutput(`${run.stdout}${run.stderr}`.trim())
        const wallMs = Math.max(0, now() - commandStarted)
        if (run.interrupted === 'deadline') {
          results.push({ command, outcome: 'timed-out', output, wallMs, limitMs: limit })
          log(`ready push: explicit command timed out after ${limit} ms: ${command}`)
          commandDone(command, 'timeout', wallMs)
          return finish('timed-out')
        }
        if (run.status !== 0) {
          results.push({ command, outcome: 'failed', output, wallMs, exitCode: run.status })
          log(`ready push: explicit command failed (exit ${run.status ?? 'none'}): ${command}`)
          commandDone(command, 'fail', wallMs)
          return finish('failed')
        }
        // Only a genuine pass at this exact head and tree becomes a receipt.
        const after = await worktreeDrift(input.worktreePath, input.head, input.signal)
        if (after !== null) return finish('drift', { detail: after })
        await recordGreenTestRun(command, output, input.worktreePath, 'pr-report', cache)
        cache.set(carryKey(command, input.worktreePath), {
          output: truncateAgentOutput(output),
          head: input.head,
          exitCode: 0,
          timedOut: false,
          overflowed: false,
          recordedAt: new Date().toISOString(),
          source: 'pr-report'
        })
        results.push({ command, outcome: 'passed', output, wallMs })
        log(`ready push: explicit command passed in ${wallMs} ms: ${command}`)
        commandDone(command, 'pass', wallMs)
      } finally {
        cleanupReadyGateStorage(ownedRun)
      }
    }
    // A receipt is keyed on the worktree's state, git-ignored files included, and a later command may write ignored
    // files (a typecheck filling its build cache). Every command passed at this head with the tracked tree unchanged,
    // so each receipt is recorded once more against the state the Evidence write will read.
    const final = await worktreeDrift(input.worktreePath, input.head, input.signal)
    if (final !== null) return finish('drift', { detail: final })
    for (const result of results) {
      if (result.outcome !== 'passed') continue
      await recordGreenTestRun(result.command, result.output, input.worktreePath, 'pr-report', cache)
    }
    return finish('passed')
  })
}

function cleanupReadyGateStorage(run: Parameters<typeof removeTestTempRun>[0]): void {
  const report = removeTestTempRun(run)
  if (report.failed.length) throw new Error(`ready gate storage cleanup failed: ${JSON.stringify(report.failed)}`)
}

/** Reaps abandoned ready gates before removing their owned storage. */
export async function sweepReadyGateRuns(): Promise<void> {
  const report = await sweepAbandoned('ready-gates', {
    stop: (token, opts, directory) => {
      const metadata = join(directory, 'registry.json')
      const recorded = existsSync(metadata)
        ? (JSON.parse(readFileSync(metadata, 'utf8')) as { token: string; external?: string })
        : null
      if (recorded !== null && recorded.token !== token) throw new Error('ready gate registry ownership disagrees')
      return stopRegistered(token, { ...opts, dir: recorded?.external ?? join(directory, 'registry') })
    }
  })
  if (report.failed.length) throw new Error(`ready gate recovery cleanup failed: ${JSON.stringify(report.failed)}`)
}

/** The live functions of the draft beside the reviewers. */
function draftFunctions(
  drafts: NonNullable<Parameters<typeof liveV2Functions>[0]['drafts']>,
  input: { worktreePath: string; branch: string; remoteUrl?: string | null }
): Pick<
  V2Functions,
  'readHeadWorkflows' | 'findDraftPullRequest' | 'openDraftPullRequest' | 'writeDraftBody' | 'markPullRequestReady'
> {
  return {
    // Judged against the default branch's tip as the remote reports it now; with none read, nothing is judged.
    readHeadWorkflows: (head) => {
      const tip = readFetchedMainTip(input.worktreePath, input.remoteUrl ?? null)
      return tip === null ? null : readHeadWorkflows(input.worktreePath, head, tip)
    },
    findDraftPullRequest: () => findOpenDraftPrForBranch(input.branch),
    openDraftPullRequest: (staged) => drafts.open(staged.title, staged.body),
    writeDraftBody: (pr, body, title) => drafts.writeBody(pr, body, title),
    markPullRequestReady: (pr) => drafts.markReady(pr)
  }
}

/** Version 2's live functions for one task. */
export function liveV2Functions(input: {
  worktreePath: string
  branch: string
  store: ReturnType<typeof stagedPullRequestStore>
  findOpenPullRequest: () => { number: number } | null
  remoteHead: () => string | null
  verifyReadyHead?: () => string | null
  publicationHook?: string
  settlePublication?: (head: string) => Promise<void>
  /**
   * The Engine's one bounded owner of a forge read's retry. The strict required-CI read runs each of its own reads
   * through it and retries nothing itself, so its bound never multiplies with another.
   */
  retryRead?: <T>(read: () => T, name: string) => T
  /** The Developer's own `open_pull_request` (version 1's), which opens through the forge behind its body checks. */
  openWithDeveloperTool: (title: string, body: string) => ReturnType<DevToolContext['openPullRequest']>
  /** The driver's writes on the task's draft pull request; absent: no draft is opened. */
  drafts?: {
    open: (title: string, body: string) => Promise<{ ok: true; pr: number } | { ok: false; reason: string }>
    writeBody: (pr: number, body: string, title: string) => Promise<void>
    markReady: (pr: number) => void
  }
  /** Writes the open pull request's Evidence block for the head the ready push passed. */
  writeEvidence?: V2Functions['writeEvidence']
  /** The ready push's test-run limit in milliseconds, read from the review policy; `READY_GATE_DEADLINE_MS` when absent. */
  readyPushDeadlineMs?: () => number
  /** The ready push's deadline timer, for a test that fakes the clock. */
  startDeadline?: (fire: () => void, ms: number) => () => void
  /** A line for the driver's log: the containment backend, the no-local-tests state, a timeout, an Evidence failure. */
  log?: (line: string) => void
  /** The reader of the memory a round's tests wait for; the host's own report when absent. */
  availableMemory?: () => Promise<number | null>
  /** The repository's URL the default branch's tip is read and fetched from, or null when the run names none. */
  remoteUrl?: string | null
  /** The run the ready push's deferral marker and record belong to. */
  runId?: string
  /** The default branch's ready-tests policy; throws when the trusted read fails. */
  readyTestsPolicy?: () => ReadyTestsPolicy
  /** The default branch's required-CI descriptor, owed wherever the tests run; throws when the trusted read fails. */
  requiredCiPolicy?: () => RequiredCiPolicy | null
  /** The default branch's `prePush.roundTests`; throws when the trusted read fails. */
  roundTestsSetting?: () => 'change' | 'selection'
  /** This run is the task's trial of running the small selection before the reviewers. */
  roundTestsTrial?: boolean
  /** The repository root the loop baseline is read from (this repository's own scenario corpus). */
  baselineRoot?: string
  /** Told as the driver's run of the approved explicit Test Plan commands starts, when there is one to run. */
  onExplicitCommandsStart?: () => void
  /** Where the pushes', test runs' and CI wait's live progress goes; the store's run directory when absent, none when null. */
  progress?: ProgressContext | null
}): V2Functions {
  // A marker an earlier run (a crash, a stop) left in this worktree is never reused.
  endReadyDeferral(input.worktreePath)
  const progress =
    input.progress !== undefined ? input.progress : input.store.runDir ? progressContextOf(input.store.runDir) : null
  return {
    runReadyGate: async ({ head, signal, deferTests }) => {
      await input.settlePublication?.(head)
      const gate = await runReadyGateLive({
        worktreePath: input.worktreePath,
        branch: input.branch,
        head,
        remoteHead: input.remoteHead(),
        ...(input.verifyReadyHead && input.remoteUrl ? { publicationUrl: input.remoteUrl } : {}),
        ...(input.publicationHook ? { publicationHook: input.publicationHook } : {}),
        ...(signal ? { signal } : {}),
        ...(input.readyPushDeadlineMs ? { deadlineMs: input.readyPushDeadlineMs() } : {}),
        ...(input.startDeadline ? { startDeadline: input.startDeadline } : {}),
        ...(input.log ? { log: input.log } : {}),
        ...(deferTests ? { deferTests: true } : {}),
        ...(input.runId ? { runId: input.runId } : {}),
        progress
      })
      const path = input.store.gateResultPath
      mkdirSync(dirname(path), { recursive: true })
      const temporary = `${path}.${process.pid}.tmp`
      writeFileSync(temporary, JSON.stringify({ head, gate }), { mode: 0o600 })
      renameSync(temporary, path)
      return gate
    },
    classifyReadyFailures: ({ head, gate, signal, deadlineAt }) =>
      classifyReadyFailuresLive({
        worktreePath: input.worktreePath,
        head,
        gate,
        deadlineAt,
        ...(signal ? { signal } : {}),
        ...(input.startDeadline ? { startDeadline: input.startDeadline } : {}),
        ...(input.log ? { log: input.log } : {})
      }),
    ...(input.verifyReadyHead ? { verifyReadyHead: input.verifyReadyHead } : {}),
    runRoundTests: ({ head, signal, reviewRound }) =>
      runRoundTestsLive({
        worktreePath: input.worktreePath,
        head,
        ...(reviewRound ? { reviewRound } : {}),
        ...(signal ? { signal } : {}),
        ...(input.readyPushDeadlineMs ? { deadlineMs: input.readyPushDeadlineMs() } : {}),
        ...(input.startDeadline ? { startDeadline: input.startDeadline } : {}),
        ...(input.log ? { log: input.log } : {}),
        lock: { availableMemory: input.availableMemory ?? (() => readAvailableMemory()) },
        progress
      }),
    stagedPullRequest: input.store.read,
    findOpenPullRequest: input.findOpenPullRequest,
    openPullRequest: async (staged) => {
      const opened = await input.openWithDeveloperTool(staged.title, staged.body)
      if (opened.ok)
        return {
          ok: true,
          pr: opened.result.prNumber,
          ...(opened.result.url ? { url: opened.result.url } : {})
        }
      const error = opened.error as { message?: string; code?: string } | undefined
      return { ok: false, reason: error?.message ?? error?.code ?? JSON.stringify(opened.error) }
    },
    endStoragePushes: () => endStoragePushes(input.worktreePath),
    readMainTip: () => readFetchedMainTip(input.worktreePath, input.remoteUrl ?? null),
    // The approvals a conflict re-entry starts from: the Principal-authored verdicts the gate itself reads.
    readPostedVerdicts: (pr) => readPostedReviewVerdicts(pr),
    // The Principal's send-back the watch of a published pull request found, which a re-entry sends the Developer back with.
    readUnconsumedSendBack: (pr) => readUnconsumedSendBack(pr),
    ...(input.readyTestsPolicy ? { readyTestsPolicy: input.readyTestsPolicy } : {}),
    ...(input.requiredCiPolicy ? { requiredCiPolicy: input.requiredCiPolicy } : {}),
    ...(input.roundTestsSetting ? { roundTestsSetting: input.roundTestsSetting } : {}),
    ...(input.roundTestsTrial ? { roundTestsTrial: true } : {}),
    checkReadyBaseline: () => checkReadyBaseline(input.baselineRoot ?? input.worktreePath),
    ...(input.readyPushDeadlineMs ? { readyDeadlineMs: input.readyPushDeadlineMs } : {}),
    runExplicitCommands: ({ head, body, commands, signal, deadlineAt, runWholeSuites }) => {
      if (commands.length > 0) {
        try {
          input.onExplicitCommandsStart?.()
        } catch {
          // Narration never changes the run it narrates.
        }
      }
      return runExplicitCommandsLive({
        worktreePath: input.worktreePath,
        branch: input.branch,
        head,
        body,
        commands,
        deadlineAt,
        ...(runWholeSuites ? { runWholeSuites: true } : {}),
        ...(signal ? { signal } : {}),
        ...(input.startDeadline ? { startDeadline: input.startDeadline } : {}),
        ...(input.log ? { log: input.log } : {}),
        progress
      })
    },
    readRequiredCi: (request, observe) =>
      readRequiredCiLive(request, observe, input.retryRead ? { retry: input.retryRead } : {}),
    skippedForDraft: (head, check, workflow) => awaitsRunAfterDraft(head, check, workflow),
    ...(input.drafts ? draftFunctions(input.drafts, input) : {}),
    ...(progress ? { progressMoment: progressMomentWriter(progress) } : {}),
    ...(input.log ? { log: input.log } : {}),
    ...(input.writeEvidence ? { writeEvidence: input.writeEvidence } : {})
  }
}

/**
 * The default branch's tip as the remote reports it, made present in the task worktree's object store: fetched from
 * the driver-built `remoteUrl`, never through the worktree's own `origin`, and used only under the hash the remote
 * reported. Null when the tip cannot be read or fetched.
 */
export function readFetchedMainTip(worktreePath: string, remoteUrl: string | null): string | null {
  if (remoteUrl === null) return null
  const tip = defaultReadDefaultBranchTip(remoteUrl)
  if (tip === null) return null
  const present = () =>
    spawnSync('git', ['cat-file', '-e', `${tip}^{commit}`], { cwd: worktreePath, stdio: 'ignore' }).status === 0
  if (present()) return tip
  spawnSync('git', ['fetch', '-q', '--no-recurse-submodules', remoteUrl, 'refs/heads/main'], {
    cwd: worktreePath,
    stdio: 'ignore',
    timeout: 120_000
  })
  return present() ? tip : null
}

/** Composes evidence only from the completed gate record; never executes body commands. */
export async function readyGateEvidence(input: {
  body: string
  head: string
  resultPath: string
  worktreePath: string
  /** The one immutable comparison (a freshly verified default-branch tip) the whole report uses; absent, the local resolution applies. */
  base?: string
  /** Where the driver's receipts are read; the repository's own test-run cache when absent. */
  cache?: TestRunCache
  /** The deferred-head reads, for a test that injects them. */
  deferral?: DeferredGroupCDeps
}): Promise<string> {
  const record = JSON.parse(readFileSync(input.resultPath, 'utf8')) as { head: string; gate: ReadyGateResult }
  if (record.head !== input.head || record.gate?.passed !== true)
    throw new Error('no successful ready-gate result for the approved head')
  const groupA = await computeGroupA(input.worktreePath, input.base ? { base: input.base } : {})
  if (groupA.head !== input.head) throw new Error('worktree changed after the ready gate')
  const gate = record.gate
  // An open pull request's text may have no Evidence section: it gets one here, before either way below composes
  // from the text and writes into its block.
  const text = addEvidenceSection(input.body)
  if (gate.localTests === 'deferred') {
    // Deferred: the required-CI line reports pending and every other command reuses the receipt the driver recorded
    // at the publication boundary; the report engine refuses rather than execute anything. The deferred-tests record
    // must be this run's own: the one the ready push recorded for this head.
    const runId = gate.requiredCi?.runId
    const deferral: DeferredGroupCDeps = {
      ...(runId ? { readRecord: (at: string, head: string) => readDeferredTestsRecord(at, { head, runId }) } : {}),
      ...input.deferral
    }
    // The automatic line is set from the recorded gate result, as a locally tested head does: a body whose line was
    // lost, doubled, renamed or replaced by a bare test run gets the one line this head owes. A result naming no
    // check leaves the body as it is, so the engine's refusal answers.
    const body = gate.requiredCi
      ? withReadyTestCommand(text, readyCiPlanCommand(gate.requiredCi), READY_CI_OBSERVABLE)
      : text
    const report = await buildReport({
      cwd: input.worktreePath,
      body,
      groupA,
      gradedBodySource: 'push',
      gateRunner: () => ({ failed: false, outcomes: [{ name: 'ready-gate', status: 'pass', errors: [] }] }),
      groupC: await computeGroupC(body, input.worktreePath, {}, input.cache ?? defaultTestRunCache(), deferral)
    })
    return replaceEvidenceBlock(body, report.blockInner)
  }
  const none = gate.localTests === 'none' || gate.selection?.selected.length === 0
  // A push that ran local tests with no selection note ran the repository's declared test runner, whole and with no
  // arguments: that runner is the Test Plan's test line and its Group C heading.
  const adopter = !none && !gate.selection
  // A native run's entry is the receipt its hook recorded for its aggregate command at this head, tree and context —
  // the same recorded result `vinaya pr report` composes from — and a missing one refuses rather than re-running.
  const nativeCommand = none ? null : (gate.selection?.native?.command ?? null)
  const nativeEntry = nativeCommand
    ? await lookupGreenRun(nativeCommand, input.worktreePath, input.cache ?? defaultTestRunCache())
    : null
  if (nativeCommand && !nativeEntry)
    throw new Error(
      `the ready push of ${input.head} ran its native selected suite, but no receipt for \`${nativeCommand.split(' -- ')[0]}\` matches this head, tree and verification context; the suite is never re-run to compose Evidence.`
    )
  // The selected suite's entry is the persisted hook run, never a second run.
  const hookEntry: GroupCCommandResult = nativeEntry ?? {
    command: none
      ? 'no local tests'
      : gate.selection
        ? readyTestPlanCommand(gate.selection.selected, input.worktreePath)
        : ADOPTER_TEST_RUNNER,
    // The same tail every other Test Plan command keeps: a whole run's output would overflow the body.
    output: truncateAgentOutput(none ? `No local tests ran.\n${gate.output}` : gate.output),
    exitCode: 0,
    timedOut: false,
    overflowed: false,
    // The head sits in a code span: the note renders as prose, where the body gate refuses a bare digit.
    reusedFrom: `persisted ready-gate result at \`${input.head}\``
  }
  // A push whose tests ran locally writes its own command as the Test Plan's automatic line, so the Test Plan and the
  // Group C heading name the same run even when the pull request was already open and its body still carries an
  // earlier push's selection.
  const body = none
    ? text
    : withReadyTestCommand(
        text,
        hookEntry.command,
        adopter
          ? 'every test passes'
          : nativeEntry
            ? 'every selected test passes under its own native runner'
            : 'every selected test file passes'
      )
  const commands: GroupCCommandResult[] = []
  // One entry per Test Plan line, in order. A push that ran local tests stands its hook run for the automatic test
  // line and the driver's receipt for the rest; a push that ran none has no hook run to stand for any line, so every
  // line is the driver's receipt, test-run lines included, and a Test Plan with no command has no Group C entry.
  const cache = input.cache ?? defaultTestRunCache()
  const missing: string[] = []
  let hookPlaced = false
  for (const line of extractAgentCommandLines(body)) {
    if (!none && isTestRunLine(line)) {
      if (!hookPlaced) commands.push(hookEntry)
      hookPlaced = true
      continue
    }
    const command = agentCommandText(line)
    const reused = await lookupGreenRun(command, input.worktreePath, cache)
    if (reused) commands.push(commandRunsCheckAll(command) ? { ...reused, omittedEvidenceFresh: true } : reused)
    else missing.push(command)
  }
  if (missing.length > 0)
    throw new Error(
      `these Test Plan commands hold no green receipt at head ${input.head} and its tree: ${missing.map((m) => `\`${m}\``).join(', ')}. Only the driver runs Test Plan commands, at the ready push; a command added or changed in the live body gains no execution authority here.`
    )
  if (!none && !hookPlaced) commands.unshift(hookEntry)
  // A push that ran no local tests says so in Group B, with the hook's own marker line when it printed one.
  const marker = gate.output.split('\n').find((line) => line.startsWith(NO_LOCAL_TESTS_MARKER))
  const noLocalTestsNote = { severity: 'note', message: `No local tests ran.${marker ? ` ${marker}` : ''}` }
  const report = await buildReport({
    cwd: input.worktreePath,
    body,
    groupA,
    gradedBodySource: 'push',
    gateRunner: () => ({
      failed: false,
      outcomes: [{ name: 'ready-gate', status: 'pass', errors: none ? [noLocalTestsNote] : [] }]
    }),
    groupC: { commands }
  })
  return replaceEvidenceBlock(body, report.blockInner)
}

/** The `storage_push` Log event for one landed storage push. */
export function storagePushLogEvent(
  loopId: string,
  round: number,
  branch: string,
  head: string
): DevReviewLoopEventInput {
  return storagePushEvent({ loopId, round }, branch, head)
}
