import { sh } from '../driver/gate-reading'
import {
  ciJobMoment,
  ciStateMoment,
  ciSummaryMoment,
  firstFailingTest,
  type ProgressMoment
} from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'

// The required-CI read of a version-2 run whose ready push deferred its selected tests: the strict current-head test
// verdict, and the recovery classification of a failure. Only the configured workflow's run for the approved head
// counts, resolved to its latest attempt; its required check must be that attempt's own job, completed `success`.
// A completed failing job is read at once, while other jobs still run. A failure is classified from trusted job and
// step metadata plus a small explicit diagnostic allowlist: a setup step, a provider API-budget exhaustion or a
// recorded sandbox setup diagnostic is an Operator pause candidate; a lint, typecheck, test, policy or security step is
// a code failure the Developer repairs; anything else pauses with what was read. Reads only: nothing here reruns a job
// or writes to the provider. Every time bound reads the provider's own timestamps, so a restarted run keeps it.

/** A queued job with no runner pauses for the Operator after this long, counted from when it became eligible. */
export const QUEUE_BOUND_MS = 10 * 60 * 1000

/** A running mandatory job pauses for the Operator after this long: elapsed time is never read as a code defect. */
export const EXECUTION_CEILING_MS = 20 * 60 * 1000

/** One workflow run for a head, as the REST runs list reports it. */
export interface CiWorkflowRun {
  id: number
  path: string | null
  head_sha: string
  run_attempt: number | null
  status: string
  conclusion: string | null
  html_url: string | null
  created_at: string | null
  run_started_at: string | null
}

/** One job of a workflow run attempt, as the REST jobs list reports it (the fields this read uses). */
export interface CiJob {
  id: number
  run_id: number
  run_attempt?: number | null
  head_sha: string
  name: string
  status: string
  conclusion: string | null
  created_at: string | null
  started_at: string | null
  completed_at: string | null
  html_url: string | null
  runner_id: number | null
  steps?: { name: string; number: number; status: string; conclusion: string | null }[]
}

/** The run, attempt and check that satisfied the required tests. */
export interface RequiredCiIdentity {
  head: string
  workflow: string
  check: string
  runId: number
  runAttempt: number
  checkRunId: number
  url: string | null
}

/** One classified failing job. */
export interface ClassifiedFailure {
  job: string
  jobId: number
  url: string | null
  step: string | null
  kind: 'code' | 'infrastructure' | 'unknown'
  /** What decided `infrastructure`: the failed setup step, or the matched allowlisted diagnostic. */
  diagnostic?: string
}

export type RequiredCiRead =
  | { state: 'green'; identity: RequiredCiIdentity }
  | { state: 'pending'; detail: string }
  | { state: 'red'; runId: number; runAttempt?: number; runUrl: string | null; failures: ClassifiedFailure[] }
  | { state: 'stalled'; bound: 'queue' | 'execution'; job: string; jobId: number; url: string | null; detail: string }
  | { state: 'unreadable'; detail: string; error?: unknown }

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'startup_failure', 'action_required'])

/** Steps that make the machine ready for the suites: their failure is setup, not code. */
const SETUP_STEP = [
  /^Set up job$/,
  /^Run actions\/checkout/,
  /^Run oven-sh\/setup-bun/,
  /^Restore Bun install cache$/,
  /^Install dependencies$/,
  /^Install the Linux sandbox tools$/,
  /^Install the checks' own tools?$/,
  // Repairs or refuses the runner's own resolver: its failure says the machine cannot run the sandbox suite.
  /^Point the runner at its usual resolver$/,
  /^Complete job$/,
  /^Post /
]

/** Steps that run the repository's own code: lint, typecheck, build, tests, policy and security checks. */
const CODE_STEP = [
  /^Lint and format$/,
  /^Typecheck$/,
  /^Build /,
  /^Test/,
  /^Check the test inventory/,
  /^Run the suite under both sandboxes$/,
  /^vinaya doctor/,
  /^Detect docs-only diff$/,
  /^Arm this checkout's git hooks routing$/,
  /^Every mandatory job succeeded/
]

/** The workflow-authored step that reports a job's provider API budget after a failure. */
export const BUDGET_STEP = "Report this job's GitHub token budget"

/** Provider API-budget exhaustion, as the budget step reports it or the provider words it. */
export const PROVIDER_BUDGET_DIAGNOSTICS = [
  /^vinaya-budget: exhausted=(core|graphql)\b/m,
  /API rate limit exceeded for /,
  /You have exceeded a secondary rate limit/
]

/** The sandbox setup diagnostics recorded from real runs: the namespace or mount could not be created. */
export const SANDBOX_SETUP_DIAGNOSTICS = [
  /^bwrap: No permissions to create new namespace/m,
  /^bwrap: setting up uid map: Permission denied/m,
  /^bwrap: Can't mount proc on \/newroot\/proc/m,
  /^bwrap: Failed to mount tmpfs/m,
  /^bwrap: Can't remount readonly on .*/m,
  /^bwrap: Can't mount tmpfs on .*/m,
  /^sandbox-exec: sandbox_apply: Operation not permitted/m
]

/** The step whose log may carry a sandbox setup diagnostic: the sandbox suite itself, never a test log elsewhere. */
const SANDBOX_STEP = /^Run the suite under both sandboxes$/

const at = (value: string | null | undefined): number => (value ? Date.parse(value) : Number.NaN)

/** The aggregate's build job, every mandatory test and sandbox job's dependency. */
const BUILD_JOB = /^Build, lint & typecheck$/

/** The mandatory test jobs the execution ceiling bounds (one per shard or package set). */
const MANDATORY_TEST_JOB = /^Test \(/

/** The jobs the required check needs: the build, the test jobs, Linux sandbox conformance, and the check itself. */
const isMandatoryJob = (name: string, check: string): boolean =>
  name === check || BUILD_JOB.test(name) || MANDATORY_TEST_JOB.test(name) || name === 'Sandbox conformance (Linux)'

/** The install step, and the diagnostic that names its failure a code defect: a lockfile the change left stale. */
const INSTALL_STEP = /^Install dependencies$/
const STALE_LOCKFILE = /lockfile had changes, but lockfile is frozen/

/**
 * Pure: the newest run of `workflow` for `head`. The newest run wins first — the latest created, then the highest
 * id — so an older run that was rerun never outranks a newer run of the same workflow for the head; within one run
 * id (a rerun keeps its id and raises its attempt) the latest attempt wins.
 */
export function latestWorkflowRun(
  runs: readonly CiWorkflowRun[],
  workflow: string,
  head: string
): CiWorkflowRun | null {
  const own = runs.filter((run) => run.path === workflow && run.head_sha === head)
  if (own.length === 0) return null
  const rank = (run: CiWorkflowRun) => [at(run.created_at), run.id, run.run_attempt ?? 1]
  return own.reduce((best, run) => {
    const a = rank(run)
    const b = rank(best)
    for (let i = 0; i < a.length; i++) {
      const x = Number.isFinite(a[i]) ? (a[i] as number) : -1
      const y = Number.isFinite(b[i]) ? (b[i] as number) : -1
      if (x !== y) return x > y ? run : best
    }
    return best
  })
}

/** Pure: one failing job's class from its failed step and the logs read for it (`stepLog`, `budgetLog`). */
export function classifyFailedJob(
  job: CiJob,
  logs: { stepLog?: string | null; budgetLog?: string | null } = {}
): ClassifiedFailure {
  const failedStep = (job.steps ?? []).find((step) => step.conclusion !== null && FAILED.has(step.conclusion)) ?? null
  const base = { job: job.name, jobId: job.id, url: job.html_url, step: failedStep?.name ?? null }
  const budget = logs.budgetLog
    ? PROVIDER_BUDGET_DIAGNOSTICS.map((pattern) => logs.budgetLog?.match(pattern)?.[0]).find(Boolean)
    : undefined
  if (budget) return { ...base, kind: 'infrastructure', diagnostic: budget.trim() }
  if (failedStep === null) return { ...base, kind: 'unknown' }
  // A frozen-lockfile install refusing a stale lockfile is the change's own defect, not the runner's.
  if (INSTALL_STEP.test(failedStep.name) && logs.stepLog && STALE_LOCKFILE.test(logs.stepLog))
    return { ...base, kind: 'code' }
  if (SETUP_STEP.some((pattern) => pattern.test(failedStep.name)))
    return { ...base, kind: 'infrastructure', diagnostic: `the setup step "${failedStep.name}" failed` }
  if (SANDBOX_STEP.test(failedStep.name) && logs.stepLog) {
    const sandbox = SANDBOX_SETUP_DIAGNOSTICS.map((pattern) => logs.stepLog?.match(pattern)?.[0]).find(Boolean)
    if (sandbox) return { ...base, kind: 'infrastructure', diagnostic: sandbox.trim() }
  }
  if (failedStep.conclusion === 'cancelled' || failedStep.conclusion === 'timed_out')
    return { ...base, kind: 'unknown' }
  if (CODE_STEP.some((pattern) => pattern.test(failedStep.name))) return { ...base, kind: 'code' }
  return { ...base, kind: 'unknown' }
}

/**
 * Pure: the strict required-CI read from the configured workflow's latest run attempt for `head` and that attempt's
 * jobs. Green only when the attempt's job named `check` completed `success`, the run itself completed, and no job of
 * the attempt failed. A completed failing job reads red at once, while others still run (the required check's own job
 * is classified only when it is the attempt's one failure). A required check that completed with any conclusion but
 * success — skipped and neutral included — reads red, since it never counts as the tests passing; one that completed
 * success while the run is not yet completed reads pending until the run completes. A mandatory job queued with no
 * runner reads `stalled` once it waited `QUEUE_BOUND_MS` from when it became eligible — its creation or its
 * dependencies' completion, whichever is later, never while a dependency has not completed; a running mandatory test
 * job reads `stalled` past `EXECUTION_CEILING_MS`. Everything else is pending: no run, a queued or running attempt, or a
 * required check not yet completed.
 */
export function judgeRequiredCi(input: {
  head: string
  workflow: string
  check: string
  run: CiWorkflowRun | null
  jobs: readonly CiJob[] | null
  now: number
  classify: (job: CiJob) => ClassifiedFailure
}): RequiredCiRead {
  const { run, head } = input
  if (run === null) return { state: 'pending', detail: `no ${input.workflow} run exists for ${head} yet` }
  if (input.jobs === null) return { state: 'unreadable', detail: `the jobs of run ${run.id} could not be read` }
  const attempt = run.run_attempt ?? 1
  const jobs = input.jobs.filter((job) => job.head_sha === head && job.run_id === run.id)
  const failedJobs = jobs.filter(
    (job) => job.status === 'completed' && job.conclusion !== null && FAILED.has(job.conclusion)
  )
  const upstream = failedJobs.filter((job) => job.name !== input.check)
  const toClassify = upstream.length > 0 ? upstream : failedJobs
  if (toClassify.length > 0)
    return {
      state: 'red',
      runId: run.id,
      runAttempt: attempt,
      runUrl: run.html_url,
      failures: toClassify.map(input.classify)
    }
  const required = jobs.find((job) => job.name === input.check)
  if (required?.status === 'completed' && required.conclusion === 'success' && run.status === 'completed')
    return {
      state: 'green',
      identity: {
        head,
        workflow: input.workflow,
        check: input.check,
        runId: run.id,
        runAttempt: attempt,
        checkRunId: required.id,
        url: required.html_url
      }
    }
  // The provider reports a run's jobs completed shortly before the run's own status turns `completed`, so a required
  // check that passed on a run still finishing waits for the run rather than reading red.
  if (required?.status === 'completed' && required.conclusion === 'success')
    return {
      state: 'pending',
      detail: `${input.check} completed success; run ${run.id} attempt ${attempt} of ${input.workflow} is ${run.status}, not yet completed`
    }
  if (required?.status === 'completed')
    return {
      state: 'red',
      runId: run.id,
      runAttempt: attempt,
      runUrl: run.html_url,
      failures: [
        {
          job: required.name,
          jobId: required.id,
          url: required.html_url,
          step: null,
          kind: 'unknown',
          diagnostic: `the required check completed ${required.conclusion ?? 'with no conclusion'}, which never counts as the tests passing`
        }
      ]
    }
  const running = jobs.filter((job) => job.status === 'in_progress')
  // The execution ceiling bounds the running mandatory test jobs only, never the build or an optional job.
  for (const job of running.filter((candidate) => MANDATORY_TEST_JOB.test(candidate.name))) {
    const started = at(job.started_at)
    if (Number.isFinite(started) && input.now - started >= EXECUTION_CEILING_MS)
      return {
        state: 'stalled',
        bound: 'execution',
        job: job.name,
        jobId: job.id,
        url: job.html_url,
        detail: `the job ${job.name} has run for over ${EXECUTION_CEILING_MS / 60000} minutes on ${head}`
      }
  }
  {
    // A mandatory job is eligible once its dependencies completed: the test and sandbox jobs need the build, the
    // required check needs every other job of the attempt. Its queue timer starts at the later of its creation and
    // the last of those dependencies to complete, and never while one of them has not completed.
    const build = jobs.find((job) => BUILD_JOB.test(job.name))
    for (const job of jobs) {
      if (job.status !== 'queued' || job.runner_id !== null || !isMandatoryJob(job.name, input.check)) continue
      const dependencies =
        job.name === input.check
          ? jobs.filter((other) => other !== job && isMandatoryJob(other.name, input.check))
          : BUILD_JOB.test(job.name) || build === undefined
            ? []
            : [build]
      if (dependencies.some((dependency) => dependency.status !== 'completed')) continue
      const eligible = Math.max(
        at(job.created_at),
        ...dependencies.map((d) => at(d.completed_at)).filter(Number.isFinite)
      )
      if (Number.isFinite(eligible) && input.now - eligible >= QUEUE_BOUND_MS)
        return {
          state: 'stalled',
          bound: 'queue',
          job: job.name,
          jobId: job.id,
          url: job.html_url,
          detail: `the job ${job.name} has waited over ${QUEUE_BOUND_MS / 60000} minutes for a runner on ${head} (no runner assigned)`
        }
    }
  }
  return {
    state: 'pending',
    detail: `run ${run.id} attempt ${attempt} of ${input.workflow} is ${run.status}; ${input.check} is ${required ? required.status : 'not started'}`
  }
}

function ghLines<T>(args: string[], gh: (args: string[]) => string = (a) => sh('gh', a)): T[] {
  return gh(args)
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T)
}

/** The provider's per-line timestamp prefix: an ISO time with optional fractional seconds, then one space. */
const LOG_LINE_TIMESTAMP = /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z ?/
/** The line that opens a step's own output: its group header, or the cleanup line that opens the post steps. */
const STEP_OPENER = /^(?:##\[group\]Run |Post job cleanup\.)/

/**
 * Pure: one step's own lines from a job's whole log, each with its timestamp prefix removed. Step times are whole
 * seconds and the next step often starts in the second this one completes, so a step is delimited by its opening
 * marker — the first `##[group]Run ` line (the first `Post job cleanup.` line for a post step) stamped at or after
 * the step's `started_at` second — and ends before the next such marker, or after its `completed_at` second. A line
 * with no timestamp belongs to the step of the nearest timestamped line before it. Null when the step has no times
 * or the log holds no opening marker for it.
 */
export function sliceStepLog(
  jobLog: string,
  step: { name: string; started_at?: string | null; completed_at?: string | null }
): string | null {
  const second = (value: string | null | undefined): string | null =>
    value && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(value) ? value.slice(0, 19) : null
  const started = second(step.started_at)
  const completed = second(step.completed_at)
  if (started === null || completed === null) return null
  const isPost = /^Post /.test(step.name)
  const kept: string[] = []
  let inside = false
  let seenStamp = false
  for (const line of jobLog.split(/\r?\n/)) {
    const match = LOG_LINE_TIMESTAMP.exec(line)
    const body = match ? line.slice(match[0].length) : line
    if (match) {
      seenStamp = true
      const stamp = match[1] as string
      if (inside && stamp > completed) break
      if (STEP_OPENER.test(body)) {
        const opensThisStep = isPost ? body.startsWith('Post job cleanup.') : body.startsWith('##[group]Run ')
        if (inside) break
        if (opensThisStep && stamp >= started && stamp <= completed) inside = true
      }
    } else if (!seenStamp) continue
    if (inside) kept.push(body)
  }
  return kept.length === 0 ? null : kept.join('\n')
}

/**
 * A step's own log text, or null when it cannot be read. The per-step log endpoint is not served for a completed
 * job, so this reads the job's step times and its whole log, then slices out the step.
 */
export function readStepLog(
  jobId: number,
  step: number,
  gh: (args: string[]) => string = (args) => sh('gh', args)
): string | null {
  try {
    const record = JSON.parse(gh(['api', `repos/{owner}/{repo}/actions/jobs/${jobId}`])) as {
      steps?: { name: string; number: number; started_at?: string | null; completed_at?: string | null }[]
    }
    const found = (record.steps ?? []).find((candidate) => candidate.number === step)
    if (!found) return null
    const endpoint = `repos/{owner}/{repo}/actions/jobs/${jobId}/logs`
    let raw: string
    try {
      raw = gh(['api', endpoint, '--allow-escape-sequences'])
    } catch {
      raw = gh(['api', endpoint])
    }
    return sliceStepLog(raw, found)
  } catch {
    return null
  }
}

/** Classifies a failing job, reading only the failed step's log and the budget step's log. */
export function classifyFailedJobLive(job: CiJob, readLog: typeof readStepLog = readStepLog): ClassifiedFailure {
  const failedStep = (job.steps ?? []).find((step) => step.conclusion !== null && FAILED.has(step.conclusion))
  const budgetStep = (job.steps ?? []).find((step) => step.name === BUDGET_STEP && step.conclusion === 'success')
  return classifyFailedJob(job, {
    stepLog:
      failedStep && (SANDBOX_STEP.test(failedStep.name) || INSTALL_STEP.test(failedStep.name))
        ? readLog(job.id, failedStep.number)
        : null,
    budgetLog: budgetStep ? readLog(job.id, budgetStep.number) : null
  })
}

/** What one strict read saw: the head's latest run of the workflow and that attempt's jobs, as read. */
export interface RequiredCiView {
  run: CiWorkflowRun | null
  jobs: readonly CiJob[] | null
}

/**
 * The live strict read: the runs list for the head, then the latest attempt's jobs. A failed read is `unreadable`.
 * `observe` is handed what the read saw, after the reads and before the verdict, inside a try/catch: it reads
 * nothing of its own and can change no verdict. `forge` replaces the `gh` reads for a test.
 */
export function readRequiredCiLive(
  request: {
    head: string
    workflow: string
    check: string
    now: number
  },
  observe?: (view: RequiredCiView) => void,
  forge: {
    gh?: (args: string[]) => string
    readLog?: typeof readStepLog
    /**
     * The one owner of the read retry: runs one named read, retrying a connection failure within the Engine's bound and
     * throwing the failure, naming the read and the bound it spent, once that is gone. Absent, a read is made once.
     */
    retry?: <T>(read: () => T, name: string) => T
  } = {}
): RequiredCiRead {
  const retried = <T>(name: string, read: () => T): T => (forge.retry ? forge.retry(read, name) : read())
  let runs: CiWorkflowRun[]
  try {
    runs = retried('the workflow runs list', () =>
      ghLines<CiWorkflowRun>(
        [
          'api',
          `repos/{owner}/{repo}/actions/runs?head_sha=${request.head}&per_page=100`,
          '--paginate',
          '--jq',
          '.workflow_runs[] | {id, path, head_sha, run_attempt, status, conclusion, html_url, created_at, run_started_at}'
        ],
        forge.gh
      )
    )
  } catch (error) {
    return {
      state: 'unreadable',
      detail: `the workflow runs could not be read: ${error instanceof Error ? error.message : String(error)}`,
      error
    }
  }
  const run = latestWorkflowRun(runs, request.workflow, request.head)
  let jobs: CiJob[] | null = null
  let jobsFailure: { error: unknown } | null = null
  if (run !== null) {
    try {
      jobs = retried('the run attempt jobs list', () =>
        ghLines<CiJob>(
          [
            'api',
            `repos/{owner}/{repo}/actions/runs/${run.id}/attempts/${run.run_attempt ?? 1}/jobs?per_page=100`,
            '--paginate',
            '--jq',
            '.jobs[] | {id, run_id, run_attempt, head_sha, name, status, conclusion, created_at, started_at, completed_at, html_url, runner_id, steps: [.steps[]? | {name, number, status, conclusion}]}'
          ],
          forge.gh
        )
      )
    } catch (error) {
      jobs = null
      jobsFailure = { error }
    }
  }
  if (observe) {
    try {
      observe({ run, jobs })
    } catch {
      // Progress never changes the read it narrates.
    }
  }
  const judged = judgeRequiredCi({
    ...request,
    run,
    jobs,
    classify: (job) => classifyFailedJobLive(job, forge.readLog ?? readStepLog)
  })
  // An unreadable verdict says which read failed and what it spent, never only that the jobs were unavailable.
  if (judged.state !== 'unreadable' || jobsFailure === null) return judged
  const { error } = jobsFailure
  return {
    state: 'unreadable',
    detail: `${judged.detail}: ${error instanceof Error ? error.message : String(error)}`,
    error
  }
}

/**
 * The CI wait's progress: turns what each strict read already saw into moments, each a driver-log line and a record of
 * the run's Log — one per job as it completes, the states the read reaches (a job queued without a runner, the first
 * red job, a pause for an infrastructure failure, the execution ceiling) and the 60-second one. It reads nothing from the forge: a failed
 * test job's first failing file and test come only from the job-log excerpts the code-red send-back already read
 * (`excerpt`), so a failed job's line is held until the poll that saw it ends (`flush`). Every method swallows its
 * own failures, so nothing here can change a CI decision.
 */
export interface CiProgress {
  /** The opening line of a wait on a draft pull request. */
  waiting: (check: string, pr: number) => void
  observe: (view: RequiredCiView) => void
  result: (read: RequiredCiRead) => void
  /** A pause: an infrastructure failure, or a wait still pending when the poll budget ran out. */
  paused: (detail: string, why?: 'infrastructure' | 'poll-budget') => void
  excerpt: (check: string, text: string | null) => void
  flush: () => void
  /** The 60-second line, from what the last read saw. */
  summary: () => void
}

export function createCiProgress(write: (moment: ProgressMoment) => void, now: () => number): CiProgress {
  const started = now()
  const emitted = new Set<number>()
  const held = new Map<number, CiJob>()
  const firstFailures = new Map<string, { file: string | null; test: string }>()
  let jobs: CiJob[] = []
  let red = false
  let noRun = false
  const emit = (moment: ProgressMoment) => {
    try {
      write(moment)
    } catch {
      // A moment that cannot be written is dropped.
    }
  }
  const safe =
    <A extends unknown[]>(fn: (...args: A) => void) =>
    (...args: A): void => {
      try {
        fn(...args)
      } catch {
        // Progress never changes the read it narrates.
      }
    }
  const failed = (job: CiJob) => job.status === 'completed' && job.conclusion !== null && FAILED.has(job.conclusion)
  const duration = (job: CiJob): number | null => {
    const ms = at(job.completed_at) - at(job.started_at)
    return Number.isFinite(ms) && ms >= 0 ? ms : null
  }
  return {
    waiting: safe((check: string, pr: number) => {
      emit(ciStateMoment({ kind: 'draft-wait', check, pr }))
    }),
    observe: safe((view: RequiredCiView) => {
      noRun = view.run === null
      if (noRun) jobs = []
      if (view.run === null || view.jobs === null) return
      const run = view.run
      jobs = view.jobs.filter((job) => job.run_id === run.id && job.head_sha === run.head_sha)
      for (const job of jobs) {
        if (job.status !== 'completed' || emitted.has(job.id)) continue
        emitted.add(job.id)
        if (failed(job)) held.set(job.id, job)
        else emit(ciJobMoment({ name: job.name, ok: true, ms: duration(job), conclusion: job.conclusion }))
      }
    }),
    result: safe((read: RequiredCiRead) => {
      if (read.state === 'red' && !red) {
        red = true
        emit(ciStateMoment({ kind: 'first-red', job: read.failures[0]?.job ?? 'unknown job' }))
      }
      if (read.state === 'stalled')
        emit(
          read.bound === 'queue'
            ? ciStateMoment({ kind: 'queued-without-runner', job: read.job, minutes: QUEUE_BOUND_MS / 60000 })
            : ciStateMoment({ kind: 'execution-ceiling', detail: read.detail })
        )
    }),
    paused: safe((detail: string, why: 'infrastructure' | 'poll-budget' = 'infrastructure') => {
      const bounded = detail.length > 300 ? `${detail.slice(0, 300)}…` : detail
      emit(ciStateMoment({ kind: why === 'poll-budget' ? 'poll-budget' : 'infrastructure-pause', detail: bounded }))
    }),
    excerpt: safe((check: string, text: string | null) => {
      const first = text ? firstFailingTest(text) : null
      if (first) firstFailures.set(check, first)
    }),
    flush: safe(() => {
      for (const job of held.values())
        emit(
          ciJobMoment({
            name: job.name,
            ok: false,
            ms: duration(job),
            firstFailure: firstFailures.get(job.name) ?? null
          })
        )
      held.clear()
    }),
    summary: safe(() => {
      emit(
        ciSummaryMoment({
          done: jobs.filter((job) => job.status === 'completed').length,
          total: jobs.length,
          failed: jobs.filter(failed).length,
          elapsedMs: Math.max(0, now() - started),
          running: jobs.filter((job) => job.status === 'in_progress').map((job) => job.name),
          noRun
        })
      )
    })
  }
}
