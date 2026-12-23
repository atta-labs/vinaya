import type { Confidence } from '@harness/workflow/tools/dev-review-policy/types'
import type { PauseReason } from '@harness/workflow/tools/dev-review-policy/types'
import type { DevReviewLoopEventInput } from '@harness/workflow/tools/dev-review-policy/types'

import { gh } from '@harness/workflow/tools/pr-report/pr-report-engine.js'

import { sanitizePublicPauseDetail } from './pause-resume.js'
import { obtainFreshReportBase } from '@harness/workflow/tools/pr-report/pr-report-engine.js'
import { buildReport } from '@harness/workflow/tools/pr-report/pr-report-engine.js'
import { runReportForOpenPr } from '@harness/workflow/tools/pr-report/pr-report-engine.js'
import type { AgentVendor } from '../../dispatch/dispatch.js'
import { terminateLaunchedChildOnShutdown as realTerminateLaunchedChildOnShutdown } from '../../dispatch/dispatch.js'

/**
 * O1/O3: `assessRound`'s own `'confidence'` pause (the process package, out
 * of this task's Surface — the guard itself is untouched) carries no
 * `detail` at all for either branch that reaches it (a re-asked turn that
 * never reported one; a reported value still under 50 after the loop's one
 * extra turn). The driver already read the exact `Confidence` value that
 * decided which branch fired — this only narrates that already-observed
 * fact, never a new one `assessRound` didn't already see.
 */
export function describeConfidencePauseDetail(confidence: Confidence): string {
  if (confidence === 'absent') {
    return 'no accepted turn result stated a confidence on the re-asked turn — the developer never reported one a second time'
  }
  const reasonSuffix = confidence.reason ? ` (${confidence.reason})` : ''
  return `confidence reported at ${confidence.value}${reasonSuffix}, below the required 50 threshold, after the loop's one extra turn was already used`
}

/**
 * O1/O3: the `'reappearance'`/`'escalation'` pauses
 * `assessVerdicts` decides (the process package, out of Surface) carry no
 * `detail` either, though the round's own `findings_compared` event (Boundary:
 * read here, never recomputed — the comparison itself stays entirely in
 * `assessRound`) already names exactly which finding ids reappeared, and the
 * driver already knows which role(s) returned `ESCALATE` from the same
 * verdicts it built `Observations` from. `max_rounds` is excluded: it
 * already carries its own `detail` from `assessRound` (`max rounds: <n>`),
 * so this is never called for it (see the `decision.detail === undefined`
 * guard at each call site) — and so, for the same reason, is
 * `'repeat_finding'`, whose own `detail` from `assessRound` names the
 * reviewer-qualified finding key(s) that stayed open two rounds running. `assessVerdicts` no longer decides a
 * `'no_progress'` pause at all — the driver's own attach-redelivery pause is
 * the only `'no_progress'` source now, and it builds its own `detail` inline
 * rather than here.
 */
export function deriveVerdictPauseDetail(
  reason: PauseReason,
  events: readonly DevReviewLoopEventInput[],
  reviewerEscalated: boolean,
  securityEscalated: boolean
): string | undefined {
  if (reason === 'escalation') {
    const roles = [reviewerEscalated ? 'reviewer' : null, securityEscalated ? 'security' : null].filter(
      (r): r is string => r !== null
    )
    return roles.length > 0 ? `${roles.join(' and ')} returned ESCALATE this round` : undefined
  }
  const findingsCompared = events.find(
    (e): e is Extract<DevReviewLoopEventInput, { event: 'findings_compared' }> => e.event === 'findings_compared'
  )
  if (!findingsCompared) return undefined
  if (reason === 'reappearance') {
    return findingsCompared.recurring.length > 0
      ? `finding${findingsCompared.recurring.length > 1 ? 's' : ''} ${findingsCompared.recurring.join(', ')} reappeared after being marked resolved in an earlier round`
      : undefined
  }
  return undefined
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * The redaction itself lives in `sanitizePublicPauseDetail`
 * (`dev-review-loop/pause-resume.js`), applied unconditionally INSIDE
 * `postPauseComment` — every pause reason's `detail` is sanitized there, not
 * only this file's own uncaught-error path. This wrapper survives only
 * because callers (and this file's own tests) still reach for the
 * `err: unknown` shape; it adds nothing `postPauseComment` doesn't already
 * re-apply.
 */
export function sanitizeUncaughtErrorForPublicPause(err: unknown): string {
  return sanitizePublicPauseDetail(err instanceof Error ? err.message : String(err))
}

/**
 * The gate poll budget is otherwise a fixed production constant (120 ×
 * 15s) — this env var pair exists only so a real subprocess test (never an
 * in-process call — see this file's test's own `GLOBAL_VINAYA_HOME`
 * contamination warning) can exercise O2's head-change-wait/bounded-stall
 * path in test time instead of the ~30 real minutes the production budget
 * would otherwise take. Unset in every real invocation, so production
 * behavior is unchanged.
 */
export function gatePollEnvOverride(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** The forge gates' poll limits: 120 polls 15 seconds apart, unless the environment overrides them (`gatePollEnvOverride`). */
export function gatePollLimits(): { gatePollMaxAttempts: number; gatePollIntervalMs: number } {
  return {
    gatePollMaxAttempts: gatePollEnvOverride('VINAYA_DEV_REVIEW_LOOP_GATE_POLL_MAX_ATTEMPTS', 120),
    gatePollIntervalMs: gatePollEnvOverride('VINAYA_DEV_REVIEW_LOOP_GATE_POLL_INTERVAL_MS', 15_000)
  }
}

/**
 * The real `runEvidenceReport`: fetches `prNumber`'s live
 * body, builds the report from `cwd` (the task worktree, never
 * `process.cwd()` — see `pr-report-engine.ts`'s module doc, "`cwd`"), then
 * pushes it via `runReportForOpenPr` — the exact engine function `vinaya pr
 * report --push` itself calls. Never throws — every failure mode (the
 * initial `gh pr view` fetch, `buildReport` itself, or the push) collapses to
 * `{ ok: false, reason }` so the caller can log-and-continue rather than
 * treat the loop's own evidence bookkeeping as a stop condition.
 *
 * Builds a local `envOverlay` object for `buildReport`'s Group B gate child
 * and passes `branch` straight into `runReportForOpenPr`, rather than
 * mutating this process's own `process.env.PR_BODY`/`PR_NUMBER`/`BRANCH` the
 * way a one-shot `vinaya pr report --push` CLI invocation safely does. This
 * function runs inside the driver's own long-lived process, concurrently
 * (via `Promise.all`) with `dispatchReviewer` calls that spawn their own
 * subprocesses reading this same process's `process.env` at spawn time — a
 * global mutation here would race those spawns and leak this PR's body/
 * number into a reviewer or security agent's environment, or have a check
 * that agent spawns grade the wrong body. Never touching the shared
 * `process.env` closes both hazards at once: nothing to race, and nothing
 * left over to restore afterward.
 */
export async function defaultRunEvidenceReport(
  prNumber: number,
  cwd: string,
  branch: string
): Promise<{ ok: true; gatesFailed: boolean } | { ok: false; reason: string }> {
  const pushPr = String(prNumber)
  let preEditBody: string
  try {
    preEditBody = await gh(['pr', 'view', pushPr, '--json', 'body', '-q', '.body'])
  } catch (err) {
    return {
      ok: false,
      reason: `could not fetch PR ${pushPr}'s live body: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  const envOverlay: NodeJS.ProcessEnv = { ...process.env, PR_BODY: preEditBody, PR_NUMBER: pushPr, BRANCH: branch }
  try {
    // A required fresh-base read failure reaches the catch below as an infrastructure failure, never a stale ref.
    const base = await obtainFreshReportBase(cwd, envOverlay)
    const result = await buildReport({
      body: preEditBody,
      gradedBodySource: 'push',
      cwd,
      envOverlay,
      ...(base ? { base } : {})
    })
    // Every non-`'ok'` kind carries a `message` and reaches here as an
    // ordinary return, never a process exit — including `'body-checks-refused'`:
    // a body-check refusal during this push is just one more
    // failure mode this ternary already collapses to `{ ok: false, reason }`.
    const outcome = await runReportForOpenPr(pushPr, preEditBody, result, { branch })
    return outcome.kind === 'ok'
      ? { ok: true, gatesFailed: outcome.gatesFailed }
      : { ok: false, reason: outcome.message }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Every role this driver ever
 * dispatches through `dispatchRole` — developer AND both reviewers, which
 * run concurrently — is a candidate for an in-flight launch a shutdown
 * signal could orphan. `terminateInFlightLaunchesOnShutdown`'s default
 * implementation checks all three unconditionally; a role with nothing in
 * flight reads its own launch record as not `'launched'` and is a no-op.
 */
export const IN_FLIGHT_SHUTDOWN_ROLES = ['developer', 'code-reviewer', 'security'] as const

/** `cancelPausedTask`'s shutdown of every in-flight launch: one role loop over `IN_FLIGHT_SHUTDOWN_ROLES`. */
export function defaultTerminateInFlightLaunchesOnShutdown(
  task: number,
  agent: AgentVendor,
  repo: { owner: string; repo: string } | null
): void {
  for (const role of IN_FLIGHT_SHUTDOWN_ROLES) realTerminateLaunchedChildOnShutdown(role, agent, repo, task)
}
