/**
 * The gate-reading concern — every forge/git read about a head's mechanical readiness:
 * mechanical CI conclusion, mergeability (and the conflict prompt that names
 * a conflict's files), the premise re-check at the head, and a
 * developer's own worktree head — read by the Engine Flow's
 * forge-gate steps, each passing its own values explicitly. Reads only, save one forge write: rerunning a
 * failed workflow run's failed jobs (`rerunFailedWorkflowJobs`), made beside
 * the check-run reader that names the run.
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { PRINCIPAL_TEST_PLAN_WAIT_CHECK_RUN_NAME } from '../principal-test-plan-wait-check-name.js'
import {
  BODY_CHECKS_WORKFLOW_PATH,
  CHECKS_WORKFLOW_PATH,
  REVIEW_VERDICT_WORKFLOW_PATH,
  REVIEW_WORKFLOW_PATH
} from '@harness/kernel/gates/ring1-ci/workflows/managed-workflow-paths.js'
import {
  REVIEW_GATE_CHECK_RUN_NAME,
  REVIEW_GATE_WORKFLOW_NAME
} from '@harness/workflow/tools/review-gate-check-name.js'
import { reassertPrBodyPremise } from '@harness/workflow/tools/premise-reassert-logic.js'
import type { PremiseReassertResult } from '@harness/workflow/tools/premise-reassert-logic.js'
import { loadTrustAnchorConfig } from '@harness/workflow/integration/config/compose.js'
import { pollUntil } from './round-assess.js'
import { clearGitReadMemo, runGit } from '../v2/git-read-memo.js'

/** Env-overridable, same idiom the driver's own `gatePollEnvOverride` uses — a fixture needs sub-millisecond backoff, real usage needs real spacing between retries. */
function shEnvOverride(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/**
 * `execFileSync`'s own default `maxBuffer` (1 MiB) is what broke
 * `fetchFrozenBrief`'s `gh issue view --json comments` read once a task
 * Issue's own log-dump comments passed it: one measured at 1,597,599 bytes,
 * and the loop exited
 * unable to read the very brief it needed to dispatch. Every `gh` read this
 * module makes (`fetchFrozenBrief`, `fetchIssueComments`,
 * `resolveIssueObjectives`, `fetchRulings` — all in `developer-dispatch.ts`,
 * all funneled through this one `sh()`) goes through the SAME 1 MiB ceiling,
 * so it is bounded here, once, generously (64 MiB) rather than left
 * unbounded: an Issue/PR's comment payload is adopter-influenced content,
 * not something this process should buffer with no ceiling at all.
 */
const MAX_GH_OUTPUT_BYTES = 64 * 1024 * 1024

/** Blocking, in-process sleep — `sh()` is itself fully synchronous (`execFileSync`), so an `async` backoff here would require threading a Promise through every one of this module's exported, synchronous read functions. */
function sleepSyncMs(ms: number): void {
  if (ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** The time one `gh` attempt may take before it is stopped: well above a slow read, well below the ruling watch's forge wait ceiling. */
export const GH_ATTEMPT_TIMEOUT_MS = 60_000

/** `attempts` replaces the retry count for a `gh` read that is best-effort, so a failure costs one call and no backoff. */
function sh(cmd: string, args: string[], options: { attempts?: number } = {}): string {
  if (cmd !== 'gh') {
    const run = (): string =>
      execFileSync(cmd, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: MAX_GH_OUTPUT_BYTES
      }).trim()
    // Git runs in this process's own cwd here (no `cwd` option), so the memo keys it on that directory.
    return cmd === 'git' ? runGit(undefined, args, run) : run()
  }
  // O5: every `gh` READ this driver makes retries this many times, total,
  // before a transient forge hiccup counts as a real failure — never
  // applied to `git` (this module's other `sh()` caller), and never to a
  // write (those never go through `sh()` — see `publication.ts`'s own
  // direct `execFileSync`). Read per call, not once at module load, so a
  // fixture can override it without needing a fresh module instance.
  const attempts = options.attempts ?? shEnvOverride('VINAYA_DEV_REVIEW_LOOP_GH_RETRY_ATTEMPTS', 3)
  const backoffMs = shEnvOverride('VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS', 500)
  // Per attempt, so every attempt ends in bounded time; an unset or zero value takes the default.
  const timeoutMs =
    shEnvOverride('VINAYA_DEV_REVIEW_LOOP_GH_ATTEMPT_TIMEOUT_MS', GH_ATTEMPT_TIMEOUT_MS) || GH_ATTEMPT_TIMEOUT_MS
  let lastErr: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return execFileSync(cmd, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: MAX_GH_OUTPUT_BYTES,
        timeout: timeoutMs,
        killSignal: 'SIGKILL'
      }).trim()
    } catch (err) {
      // A stopped attempt is a plain failed read: no connection failure, no rate limit.
      lastErr =
        (err as { code?: unknown } | null)?.code === 'ETIMEDOUT'
          ? new Error(`gh ${args.slice(0, 2).join(' ')} gave no answer within ${timeoutMs} ms and was stopped`)
          : err
      if (attempt < attempts) sleepSyncMs(backoffMs * attempt)
    }
  }
  throw lastErr
}

/** The time one tracker request may take: the same limit a `gh` attempt of `sh()` has. */
export function ghAttemptTimeoutMs(): number {
  return shEnvOverride('VINAYA_DEV_REVIEW_LOOP_GH_ATTEMPT_TIMEOUT_MS', GH_ATTEMPT_TIMEOUT_MS) || GH_ATTEMPT_TIMEOUT_MS
}

/**
 * One tracker read with the attempts and backoff `sh()` gives every `gh` read, waiting on a timer so the process
 * answers its signals between attempts. `attempts` replaces the count for a best-effort read.
 */
export async function retryTrackerAttempts<T>(read: () => Promise<T>, attempts?: number): Promise<T> {
  const total = attempts ?? shEnvOverride('VINAYA_DEV_REVIEW_LOOP_GH_RETRY_ATTEMPTS', 3)
  const backoffMs = shEnvOverride('VINAYA_DEV_REVIEW_LOOP_GH_RETRY_BACKOFF_MS', 500)
  let lastErr: unknown
  for (let attempt = 1; attempt <= total; attempt++) {
    try {
      return await read()
    } catch (err) {
      lastErr = err
      if (attempt < total) await new Promise((resolve) => setTimeout(resolve, backoffMs * attempt))
    }
  }
  throw lastErr
}

/**
 * The name of the parent of every task branch in both runners: the
 * repository's default branch, as the remote reports its `HEAD`
 * (`git ls-remote --symref origin HEAD`). Neither runner resolves another
 * parent; the branch's head is then read through `resolveHead` like any
 * branch's. Throws when the remote names no default branch.
 */
export function resolveParentBranch(): string {
  const out = sh('git', ['ls-remote', '--symref', 'origin', 'HEAD'])
  const match = /^ref:\s+refs\/heads\/(\S+)\s+HEAD$/m.exec(out)
  if (match?.[1] === undefined) throw new Error('resolveParentBranch: origin reports no default branch for HEAD.')
  return match[1]
}

/**
 * `read` (the remote's default branch name; `resolveParentBranch` unless a caller supplies its own) resolved at its
 * first use and reused by every later call, so one run asks the remote for the name once. A failed resolution is not
 * kept: the next call asks again. The name only — the branch's head is still read fresh each time it is needed.
 */
export function parentBranchOncePerRun(read: () => string = resolveParentBranch): () => string {
  let name: string | null = null
  return () => {
    if (name === null) name = read()
    return name
  }
}

/**
 * The branch's true head via `git ls-remote` only — `gh pr view
 * headRefOid` is refused by name (Traps to avoid; a real fix moved both gates
 * off it because it can lag a push). Throws, never returns a placeholder,
 * on a genuine resolution failure — a caller with nothing to fall back to
 * should not be handed an empty string.
 */
export class RemoteBranchAbsentError extends Error {}

export function resolveHead(branch: string): string {
  let out: string
  try {
    out = sh('git', ['ls-remote', 'origin', `refs/heads/${branch}`])
  } catch (err) {
    throw new Error(
      `resolveHead: \`git ls-remote origin refs/heads/${branch}\` failed: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  const sha = out.split(/\s+/)[0] ?? ''
  if (!sha)
    throw new RemoteBranchAbsentError(
      `resolveHead: branch \`${branch}\` has no head on \`origin\` (empty ls-remote output).`
    )
  return sha
}

/**
 * How a forge read treats a failed call. By default a failed read answers as the standalone loop always has (not
 * resolved yet, an empty list, none open); `strict` throws the failure instead, so the Engine's bounded read retry
 * sees it and an unreadable fact is never taken for an answer.
 */
export interface ForgeReadOpts {
  strict?: boolean
}

/** One check run for a head, as the REST check-runs list reports it. */
export type RestCheckRun = {
  id: number
  name: string
  status: string
  conclusion: string | null
  started_at: string
  /** The check suite the run belongs to — for an Actions job, the suite of its workflow run. */
  check_suite_id?: number | null
}

/**
 * Every mechanical check-run GitHub reports for `headSha`, deduped to the
 * latest run per name, EXCLUDING `REVIEW_GATE_CHECK_RUN_NAME` and
 * `PRINCIPAL_TEST_PLAN_WAIT_CHECK_RUN_NAME` — the same exclusion
 * `check-review-gate.ts` already applies to its own name, imported from the
 * one shared constant rather than a second hardcoded name (Traps to avoid).
 * Both are excluded entirely, in every status, but for two different
 * reasons: a review gate that hasn't posted a verdict yet (no check-run
 * conclusion, or one still `in_progress`) must never read as pending CI
 * either — it is not CI at all; the principal-test-plan-wait check IS a real
 * mechanical check-run, but its own red is the Principal's own wait, not a
 * failure the Developer can fix by pushing — its own job is what actually
 * holds the merge open while it stays red. No other red check may be
 * excluded this way. `null` on a genuine fetch failure, read by
 * both callers below as `'pending'` (a transient hiccup reads the same as
 * "not resolved yet", never as red).
 */
function fetchMechanicalCheckRuns(headSha: string, opts: ForgeReadOpts = {}): RestCheckRun[] | null {
  let out: string
  try {
    out = sh('gh', [
      'api',
      `repos/{owner}/{repo}/commits/${headSha}/check-runs`,
      '--paginate',
      '--jq',
      '.check_runs[] | {id, name, status, conclusion, started_at, check_suite_id: .check_suite.id}'
    ])
  } catch (err) {
    if (opts.strict) throw err
    return null
  }
  const runs: RestCheckRun[] = out
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as RestCheckRun)

  // O3: the newest `started_at` wins, not the highest `id` — a check
  // re-run (the same name, requested again after an earlier failure) is
  // what this dedupe exists for, and GitHub's own run ids are an
  // implementation detail this driver never relied on being monotonic
  // with re-run order. Ties (an identical timestamp) keep whichever run
  // this loop saw first — real re-runs a Principal or CI triggers by hand
  // are always seconds apart, never truly simultaneous.
  const latestByName = new Map<string, RestCheckRun>()
  for (const run of runs) {
    const seen = latestByName.get(run.name)
    if (!seen || Date.parse(run.started_at) > Date.parse(seen.started_at)) latestByName.set(run.name, run)
  }
  return withDraftSkipsPending(
    headSha,
    Array.from(latestByName.values()).filter(
      (r) => r.name !== REVIEW_GATE_CHECK_RUN_NAME && r.name !== PRINCIPAL_TEST_PLAN_WAIT_CHECK_RUN_NAME
    )
  )
}

// --- checks skipped for a draft ----------------------------------------------

/**
 * Whether a check was skipped while its pull request was a draft: its conclusion is skipped and it started at or
 * before the newest change to ready (`readyAt`), or its start cannot be read. With no such change (`null`) none was.
 * A job whose workflow run was created before that change (`runCreatedAt`) was skipped as a draft's too, however late
 * the job itself is stamped. The one comparison the driver and the merge step of a batch both make.
 */
export function isSkippedForDraft(
  check: { conclusion: string | null; startedAt: string | null; runCreatedAt?: string | null },
  readyAt: string | null
): boolean {
  if (readyAt === null || check.conclusion?.toLowerCase() !== 'skipped') return false
  const started = Date.parse(check.startedAt ?? '')
  const ready = Date.parse(readyAt)
  // Strictly before: a run the change itself starts may carry that same second.
  if (Date.parse(check.runCreatedAt ?? '') < ready) return true
  return !Number.isFinite(started) || !Number.isFinite(ready) || started <= ready
}

/**
 * Whether a skipped check of this workflow is waited for after a draft: the change to ready starts it, or a job of it
 * may have been skipped only for the draft and then stays unpassed, because the file reads the draft flag or calls a
 * reusable workflow, whose own conditions are not read here.
 */
export function mayBeSkippedForDraft(workflowText: string): boolean {
  if (startsOnChangeToReady(workflowText)) return true
  if (/pull_request\s*(\.\s*draft\b|\[\s*['"]draft['"]\s*\])/.test(workflowText)) return true
  const { jobs } = parseYaml(workflowText) as { jobs?: Record<string, { uses?: unknown } | null> }
  return Object.values(jobs ?? {}).some((job) => job?.uses !== undefined)
}

/**
 * Whether the change to ready starts this workflow, so that a check of it skipped for a draft gets a new run. A
 * workflow that does not start then has no new run to wait for: its skipped jobs were skipped by their own
 * conditions. A file that cannot be read as a workflow counts as starting, so its check is waited for.
 */
export function startsOnChangeToReady(workflowText: string): boolean {
  let workflow: unknown
  try {
    workflow = parseYaml(workflowText)
  } catch {
    return true
  }
  if (typeof workflow !== 'object' || workflow === null) return true
  const map = workflow as Record<string, unknown>
  const on = map.on ?? map.true
  if (on === undefined) return true
  if (typeof on !== 'object' || on === null || Array.isArray(on)) return false
  return ['pull_request', 'pull_request_target'].some((event) => {
    const types = (on as Record<string, { types?: unknown } | null>)[event]?.types
    return types === 'ready_for_review' || (Array.isArray(types) && types.includes('ready_for_review'))
  })
}

const READY_FOR_REVIEW_QUERY = `query($owner: String!, $repo: String!, $oid: GitObjectID!) {
  repository(owner: $owner, name: $repo) {
    object(oid: $oid) { ... on Commit { associatedPullRequests(first: 20) { nodes {
      isCrossRepository
      timelineItems(last: 1, itemTypes: [READY_FOR_REVIEW_EVENT]) { nodes { ... on ReadyForReviewEvent { createdAt } } }
    } } } }
  }
}`

/**
 * The moment of the newest change to ready of the pull request holding `headSha`, read from its timeline on the code
 * host; `null` when it never was a draft made ready. Throws when it cannot be read.
 */
export function fetchReadyForReviewAt(headSha: string): string | null {
  const out = sh('gh', [
    'api',
    'graphql',
    '-f',
    `query=${READY_FOR_REVIEW_QUERY}`,
    '-F',
    'owner={owner}',
    '-F',
    'repo={repo}',
    '-f',
    `oid=${headSha}`
  ])
  const nodes = (
    JSON.parse(out) as {
      data?: {
        repository?: {
          object?: {
            associatedPullRequests?: {
              nodes?: { isCrossRepository?: boolean; timelineItems?: { nodes?: { createdAt?: unknown }[] } }[]
            }
          } | null
        }
      }
    }
  ).data?.repository?.object?.associatedPullRequests?.nodes
  if (!Array.isArray(nodes)) throw new Error(`no timeline could be read for ${headSha}`)
  let newest: string | null = null
  for (const pr of nodes) {
    if (pr.isCrossRepository === true) continue
    const events = pr.timelineItems?.nodes
    if (!Array.isArray(events)) throw new Error(`no timeline could be read for ${headSha}`)
    for (const event of events) {
      if (typeof event.createdAt !== 'string') continue
      if (newest === null || Date.parse(event.createdAt) > Date.parse(newest)) newest = event.createdAt
    }
  }
  return newest
}

/** A workflow file's text at `headSha` as the code host holds it; null when it cannot be read. */
function fetchWorkflowText(headSha: string, path: string): string | null {
  try {
    const content = sh('gh', ['api', `repos/{owner}/{repo}/contents/${path}?ref=${headSha}`, '--jq', '.content'])
    return content.trim() === '' ? null : Buffer.from(content, 'base64').toString('utf8')
  } catch {
    return null
  }
}

/**
 * Whether a skipped check of `workflowPath` on `headSha` still waits for its new run: it was skipped for the draft,
 * or the moment of the change to ready cannot be read (the next read asks again). Never true for a check of a workflow
 * that could not have skipped it for the draft.
 */
export function awaitsRunAfterDraft(
  headSha: string,
  check: { conclusion: string | null; startedAt: string | null; runCreatedAt?: string | null },
  workflowPath: string | null
): boolean {
  if (check.conclusion?.toLowerCase() !== 'skipped') return false
  if (workflowPath !== null) {
    const text = fetchWorkflowText(headSha, workflowPath)
    if (text !== null && !mayBeSkippedForDraft(text)) return false
  }
  try {
    return isSkippedForDraft(check, fetchReadyForReviewAt(headSha))
  } catch {
    return true
  }
}

/** The check runs with each one still waiting after a draft read as not completed. Reads nothing when none is skipped. */
function withDraftSkipsPending(headSha: string, runs: RestCheckRun[]): RestCheckRun[] {
  if (!runs.some((run) => run.conclusion === 'skipped')) return runs
  const workflowRuns = fetchWorkflowRuns(headSha) ?? []
  return runs.map((run) => {
    if (run.conclusion !== 'skipped') return run
    const owner = workflowRuns.find(
      (w) => typeof run.check_suite_id === 'number' && w.check_suite_id === run.check_suite_id
    )
    const waits = awaitsRunAfterDraft(
      headSha,
      { conclusion: run.conclusion, startedAt: run.started_at, runCreatedAt: owner?.created_at ?? null },
      owner?.path ?? null
    )
    return waits ? { ...run, status: 'queued', conclusion: null } : run
  })
}

/** One GitHub Actions workflow run for a head, as the REST runs list reports it. */
export type RestWorkflowRun = {
  id: number
  name: string | null
  /** The workflow file, e.g. `.github/workflows/vinaya-review.yml` — stable, unlike `name`, which GitHub reports as the run's own run name when the workflow sets one. */
  path?: string | null
  workflow_id: number | null
  /** The check suite the run owns — the same id each of its jobs' check runs carries as `check_suite_id`. */
  check_suite_id?: number | null
  status: string
  conclusion: string | null
  created_at: string | null
  run_started_at: string | null
  /** The code host's attempt number, starting at one. */
  run_attempt?: number | null
}

/**
 * The workflows whose own runs are NOT mechanical CI — the same exclusions the
 * check-run reader applies by check name, applied here by workflow: the review
 * gate (a gate that has not posted a verdict yet is not CI), its on-verdict
 * twin, and the body-checks workflow that hosts the principal-test-plan wait
 * (its red is the Principal's own wait; its other jobs still count, as
 * check-runs). Names are the `name:` of the managed workflows `artifacts.ts`
 * generates. A run is matched by its workflow file first
 * (`NON_CI_WORKFLOW_PATHS`): the managed review and body-check workflows set a
 * per-pull-request run name, and GitHub reports that run name as the run's
 * `name`, so a name alone never matches them.
 */
export const NON_CI_WORKFLOW_PATHS: readonly string[] = [
  REVIEW_WORKFLOW_PATH,
  REVIEW_VERDICT_WORKFLOW_PATH,
  BODY_CHECKS_WORKFLOW_PATH
]

export const NON_CI_WORKFLOW_NAMES: readonly string[] = [
  REVIEW_GATE_WORKFLOW_NAME,
  'Vinaya Review Gate (on verdict)',
  'Vinaya Body Checks'
]

/** The workflow-run conclusions that make a head red, whatever its jobs say. */
export const FAILED_WORKFLOW_CONCLUSIONS: readonly string[] = ['failure', 'startup_failure', 'timed_out', 'cancelled']

/**
 * Pure: the newest run of each mechanical workflow — `run_started_at` (falling
 * back to `created_at`) decides, ties keeping the first seen, so a re-run that
 * succeeded supersedes the failure it re-ran. The review-gate, on-verdict and
 * body-checks workflows are dropped.
 */
export function latestMechanicalWorkflowRuns(runs: readonly RestWorkflowRun[]): RestWorkflowRun[] {
  const startedAt = (r: RestWorkflowRun): number => Date.parse(r.run_started_at ?? r.created_at ?? '')
  const latest = new Map<string, RestWorkflowRun>()
  for (const run of runs) {
    if (run.path != null && NON_CI_WORKFLOW_PATHS.includes(run.path)) continue
    if (run.name !== null && NON_CI_WORKFLOW_NAMES.includes(run.name)) continue
    const key = run.workflow_id !== null ? `id:${run.workflow_id}` : `name:${run.name ?? run.id}`
    const seen = latest.get(key)
    if (!seen) {
      latest.set(key, run)
      continue
    }
    const at = startedAt(run)
    const seenAt = startedAt(seen)
    if (Number.isFinite(at) && (!Number.isFinite(seenAt) || at > seenAt)) latest.set(key, run)
  }
  return [...latest.values()]
}

/** Pure: `'pending'` while any newest workflow run has not completed, else `'red'` when one ended in a failed conclusion, else `'ok'`. The same precedence the check-run reader uses — a head whose runs have not finished has not failed yet. */
export function judgeWorkflowRuns(runs: readonly RestWorkflowRun[]): 'pending' | 'red' | 'ok' {
  const latest = latestMechanicalWorkflowRuns(runs)
  if (latest.some((r) => r.status !== 'completed')) return 'pending'
  return latest.some((r) => r.conclusion !== null && FAILED_WORKFLOW_CONCLUSIONS.includes(r.conclusion)) ? 'red' : 'ok'
}

/** Pure: the newest mechanical workflow runs that completed in a failed conclusion. */
export function failedWorkflowRuns(runs: readonly RestWorkflowRun[]): RestWorkflowRun[] {
  return latestMechanicalWorkflowRuns(runs).filter(
    (r) => r.status === 'completed' && r.conclusion !== null && FAILED_WORKFLOW_CONCLUSIONS.includes(r.conclusion)
  )
}

/**
 * Every GitHub Actions workflow run for `headSha` (the REST runs list filtered
 * by head commit). `null` on a genuine fetch failure, read by every caller as
 * not-resolved-yet — a failed read of the runs never reads as green or red.
 */
export function fetchWorkflowRuns(headSha: string, opts: ForgeReadOpts = {}): RestWorkflowRun[] | null {
  let out: string
  try {
    out = sh('gh', [
      'api',
      `repos/{owner}/{repo}/actions/runs?head_sha=${headSha}&per_page=100`,
      '--paginate',
      '--jq',
      '.workflow_runs[] | {id, name, path, workflow_id, check_suite_id, status, conclusion, created_at, run_started_at}'
    ])
    return out
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as RestWorkflowRun)
  } catch (err) {
    if (opts.strict) throw err
    return null
  }
}

/**
 * The workflows that run on a pull-request `edited` event — the managed checks
 * workflow, the review workflow (whose jobs include `evidence-fresh`) and the
 * body-checks workflow. A body edit re-runs them against a body that may still
 * be on its way, so a failure of one of their jobs is read only once every run
 * on the head has completed, never early.
 */
export const EDITED_EVENT_WORKFLOW_PATHS: readonly string[] = [
  CHECKS_WORKFLOW_PATH,
  REVIEW_WORKFLOW_PATH,
  BODY_CHECKS_WORKFLOW_PATH
]

/** A check-run conclusion that is not a failure. */
function isPassingConclusion(conclusion: string | null): boolean {
  return conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped'
}

/**
 * Pure: the newest check runs that already completed in a failure an early red
 * reads — neither passing nor `cancelled` (a run its own workflow's newer run
 * cancelled is read only once everything completes) — and that belong to no
 * workflow running on an `edited` event (`EDITED_EVENT_WORKFLOW_PATHS`),
 * matched by check suite. A check run whose suite no listed workflow run owns
 * (one an app posts) counts. A queued or in-progress run is never in it.
 */
export function earlyRedCheckRuns(
  latestCheckRuns: readonly RestCheckRun[],
  workflowRuns: readonly RestWorkflowRun[]
): RestCheckRun[] {
  const editedSuites = new Set<number>()
  for (const run of workflowRuns) {
    if (typeof run.check_suite_id !== 'number') continue
    if (run.path != null && EDITED_EVENT_WORKFLOW_PATHS.includes(run.path)) editedSuites.add(run.check_suite_id)
  }
  return latestCheckRuns.filter(
    (r) =>
      r.status === 'completed' &&
      !isPassingConclusion(r.conclusion) &&
      r.conclusion !== 'cancelled' &&
      !(typeof r.check_suite_id === 'number' && editedSuites.has(r.check_suite_id))
  )
}

/**
 * The advisory workflow files the default branch's config declares (`prePush.advisoryWorkflows`). Empty when the key
 * is absent or the trusted read fails: a head is then read as it always was, never more leniently.
 */
export function readAdvisoryWorkflows(
  load: () => { prePush?: { advisoryWorkflows?: readonly string[] } } | null = () =>
    loadTrustAnchorConfig(undefined, { quiet: true })
): readonly string[] {
  try {
    return load()?.prePush?.advisoryWorkflows ?? []
  } catch {
    return []
  }
}

/**
 * Pure: the check runs and workflow runs left once every advisory workflow's own are dropped. A workflow run is
 * advisory by its workflow file; a check run is advisory when its check suite belongs to an advisory workflow run,
 * never by its display name — the check-run read carries no workflow path. A check run whose suite no listed workflow
 * run owns (one an app posts) stays.
 */
export function withoutAdvisoryWorkflows<C extends RestCheckRun>(
  checkRuns: readonly C[],
  workflowRuns: readonly RestWorkflowRun[],
  advisory: readonly string[]
): { checkRuns: C[]; workflowRuns: RestWorkflowRun[] } {
  if (advisory.length === 0) return { checkRuns: [...checkRuns], workflowRuns: [...workflowRuns] }
  const isAdvisory = (run: RestWorkflowRun): boolean => run.path != null && advisory.includes(run.path)
  const suites = new Set<number>()
  for (const run of workflowRuns)
    if (isAdvisory(run) && typeof run.check_suite_id === 'number') suites.add(run.check_suite_id)
  return {
    checkRuns: checkRuns.filter((r) => !(typeof r.check_suite_id === 'number' && suites.has(r.check_suite_id))),
    workflowRuns: workflowRuns.filter((r) => !isAdvisory(r))
  }
}

/** The head's newest mechanical check runs and workflow runs with the advisory workflows' own dropped; null when either read fails. */
function fetchGatedRuns(
  headSha: string,
  opts: ForgeReadOpts = {}
): { checkRuns: RestCheckRun[]; workflowRuns: RestWorkflowRun[] } | null {
  const latest = fetchMechanicalCheckRuns(headSha, opts)
  const workflowRuns = fetchWorkflowRuns(headSha, opts)
  if (latest === null || workflowRuns === null) return null
  return withoutAdvisoryWorkflows(latest, workflowRuns, readAdvisoryWorkflows())
}

/**
 * Pure: a head's mechanical CI conclusion from its newest-per-name check runs
 * and its workflow runs. Settled (`earlyRed: false`), it is the
 * every-run-completed rule: `'pending'` while any check run or newest workflow
 * run has not completed or nothing has reported, else `'red'` when a workflow
 * run failed or a check run did not pass, else `'green'`. With `earlyRed`, a
 * head the settled rule still reads pending reads `'red'` as soon as
 * `earlyRedCheckRuns` names a run; a head whose completed runs all passed stays
 * pending.
 */
export function judgeCiConclusion(
  latestCheckRuns: readonly RestCheckRun[],
  workflowRuns: readonly RestWorkflowRun[],
  opts: { earlyRed: boolean }
): 'green' | 'red' | 'pending' {
  const workflows = judgeWorkflowRuns(workflowRuns)
  if (workflows === 'pending' || latestCheckRuns.some((r) => r.status !== 'completed')) {
    return opts.earlyRed && earlyRedCheckRuns(latestCheckRuns, workflowRuns).length > 0 ? 'red' : 'pending'
  }
  if (workflows === 'red') return 'red'
  if (latestCheckRuns.length === 0) return 'pending'
  return latestCheckRuns.every((r) => isPassingConclusion(r.conclusion)) ? 'green' : 'red'
}

/**
 * The mechanical gate's own conclusion for `headSha` — never the review
 * gate's own check-run (excluded by `fetchMechanicalCheckRuns`), so a head
 * with green CI and no verdicts yet reads as green, never red. A workflow run
 * that ended `failure`, `startup_failure`, `timed_out` or `cancelled` (newest
 * run per workflow) reads red even when every check-run that exists passed —
 * a run can fail having created only some of its jobs. Red as soon as the
 * newest run of a mechanical check outside the `edited`-event workflows has
 * completed in a failure (`earlyRedCheckRuns`), even while other runs are
 * still queued or in progress, so a poll over it stops on that failure.
 * Otherwise `'pending'` when any latest-per-name mechanical run or newest
 * workflow run has not completed, either fetch fails, or nothing has reported
 * at all yet — the driver is expected to poll this, not treat one `'pending'`
 * read as final.
 */
export function fetchCiConclusion(headSha: string, opts: ForgeReadOpts = {}): 'green' | 'red' | 'pending' {
  const runs = fetchGatedRuns(headSha, opts)
  if (runs === null) return 'pending'
  return judgeCiConclusion(runs.checkRuns, runs.workflowRuns, { earlyRed: true })
}

/**
 * `headSha`'s conclusion under the every-run-completed rule alone, with no
 * early red: `'red'` only once every mechanical run on the head has completed
 * and one failed. The published watch reads this one, so a body edit's re-run
 * of an `edited`-event workflow is never reacted to before it finishes.
 */
export function fetchSettledCiConclusion(headSha: string, opts: ForgeReadOpts = {}): 'green' | 'red' | 'pending' {
  const runs = fetchGatedRuns(headSha, opts)
  if (runs === null) return 'pending'
  return judgeCiConclusion(runs.checkRuns, runs.workflowRuns, { earlyRed: false })
}

/** One completed, non-passing mechanical check-run — the identity a pause built from it can be audited against. A failed workflow run carries `detail`, its whole display form: it is no job, so no job log is read for it. */
export type FailingCheckRun = {
  name: string
  id: number
  startedAt: string | null
  detail?: string
  /** The workflow file of the workflow run that owns this check run's check suite, when the runs list names one. */
  workflowPath?: string
  /** That owning workflow run's id, under the same condition. */
  workflowRunId?: number
}

/** Pure: true only when the list is not empty and every entry is a check run owned by the body-checks workflow; a failed workflow run entry or a check run with no owning workflow is not a body check. */
export function onlyBodyChecksFail(failing: readonly FailingCheckRun[]): boolean {
  return (
    failing.length > 0 && failing.every((r) => r.detail === undefined && r.workflowPath === BODY_CHECKS_WORKFLOW_PATH)
  )
}

/** The jobs of one workflow run, `null` when the read fails. */
function fetchWorkflowRunJobConclusions(runId: number, opts: ForgeReadOpts = {}): (string | null)[] | null {
  try {
    const out = sh('gh', [
      'api',
      `repos/{owner}/{repo}/actions/runs/${runId}/jobs`,
      '--paginate',
      '--jq',
      '.jobs[] | .conclusion // "null"'
    ])
    return out
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map((l) => (l === 'null' ? null : l))
  } catch (err) {
    if (opts.strict) throw err
    return null
  }
}

/**
 * Every completed, non-passing mechanical check-run for `headSha` — never
 * the review gate's own (same exclusion as `fetchCiConclusion`) — followed by
 * every newest workflow run that ended in a failed conclusion, named by
 * workflow, run id and conclusion, and saying when it created no failing job.
 * Already deduped to the newest run per check name
 * (`fetchMechanicalCheckRuns`'s own O3) and per workflow, so a failure a later
 * run has superseded with a pass is never in this list. Used to tell the
 * developer exactly what to fix, and to name the run a pause was built from,
 * instead of a bare "CI is red." Empty when the fetch fails or nothing has
 * failed yet (a still-`pending` run names nothing — there is nothing to fix
 * until it resolves).
 */
export function fetchFailingCheckRuns(headSha: string, opts: ForgeReadOpts = {}): FailingCheckRun[] {
  const checkRuns = fetchMechanicalCheckRuns(headSha, opts)
  if (checkRuns === null) return []
  const workflowRuns = fetchWorkflowRuns(headSha, opts)
  const advisory = readAdvisoryWorkflows()
  // Without the workflow runs an advisory check cannot be told apart: only then is the check-run list read unfiltered.
  const latest =
    workflowRuns === null ? checkRuns : withoutAdvisoryWorkflows(checkRuns, workflowRuns, advisory).checkRuns
  const failingChecks = latest
    .filter((r) => r.status === 'completed')
    .filter((r) => r.conclusion !== 'success' && r.conclusion !== 'neutral' && r.conclusion !== 'skipped')
    .map((r): FailingCheckRun => {
      const entry: FailingCheckRun = { name: r.name, id: r.id, startedAt: r.started_at ?? null }
      const owner =
        typeof r.check_suite_id === 'number' && workflowRuns !== null
          ? workflowRuns.find((w) => w.check_suite_id === r.check_suite_id && w.path != null)
          : undefined
      if (owner?.path != null) {
        entry.workflowPath = owner.path
        entry.workflowRunId = owner.id
      }
      return entry
    })
  if (workflowRuns === null) return failingChecks
  const failingWorkflows = failedWorkflowRuns(
    withoutAdvisoryWorkflows(latest, workflowRuns, advisory).workflowRuns
  ).map((r): FailingCheckRun => {
    const name = r.name ?? `workflow ${r.workflow_id ?? r.id}`
    const jobs = fetchWorkflowRunJobConclusions(r.id, opts)
    const hasFailingJob = jobs?.some((c) => c !== null && FAILED_WORKFLOW_CONCLUSIONS.includes(c)) ?? true
    const detail = `workflow ${name} run ${r.id} ended ${r.conclusion}${
      hasFailingJob ? '' : ' with no failing job — its jobs were not all created'
    }`
    return { name, id: r.id, startedAt: r.run_started_at ?? r.created_at, detail }
  })
  return [...failingChecks, ...failingWorkflows]
}

/**
 * The workflow runs behind `headSha`'s failed mechanical check runs — the same
 * newest-per-name, review-gate-excluded runs `fetchFailingCheckRuns` names.
 * Each failed check run's own record carries its check suite, and the runs list
 * filtered by that suite names the one workflow run it belongs to. Deduped, in
 * first-seen order; empty when nothing failed, a read fails, or a failed check
 * run belongs to no workflow run (a check posted by an app, not Actions).
 */
export function fetchFailedCheckWorkflowRunIds(headSha: string, opts: ForgeReadOpts = {}): number[] {
  const latest = fetchMechanicalCheckRuns(headSha, opts)
  if (latest === null) return []
  const suites = new Set<number>()
  for (const run of latest) {
    if (run.status !== 'completed') continue
    if (run.conclusion === 'success' || run.conclusion === 'neutral' || run.conclusion === 'skipped') continue
    if (typeof run.check_suite_id === 'number') suites.add(run.check_suite_id)
  }
  const runIds: number[] = []
  for (const suite of suites) {
    let out: string
    try {
      out = sh('gh', [
        'api',
        `repos/{owner}/{repo}/actions/runs?check_suite_id=${suite}`,
        '--jq',
        '.workflow_runs[].id'
      ])
    } catch (err) {
      if (opts.strict) throw err
      continue
    }
    for (const line of out.split('\n')) {
      const id = Number(line.trim())
      if (line.trim().length > 0 && Number.isInteger(id) && !runIds.includes(id)) runIds.push(id)
    }
  }
  return runIds
}

/**
 * Reruns the failed jobs of workflow run `runId` — one forge write, made under
 * the driver's own forge identity. Never retried: a second request for a run
 * already rerunning is refused by the forge, so a failure throws to the caller.
 */
export function rerunFailedWorkflowJobs(runId: number): void {
  execFileSync('gh', ['api', '-X', 'POST', `repos/{owner}/{repo}/actions/runs/${runId}/rerun-failed-jobs`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

/** O3: the display form a pause detail (or a gate-red retry prompt) names a failing run by — the check name plus its run id, so the SAME name appearing again in a later, superseded run is never mistaken for the one a pause was actually built from. */
export function describeFailingCheckRun(run: FailingCheckRun): string {
  if (run.detail !== undefined) return run.detail
  return run.startedAt ? `${run.name} (run ${run.id}, started ${run.startedAt})` : `${run.name} (run ${run.id})`
}

// --- mergeability ------------------------------------------------

/** The forge's own three-value answer (GitHub's `mergeable` GraphQL field, read via `gh pr view --json mergeable`) — `UNKNOWN` is the forge still computing it, never read as clean and never as conflicting; the caller polls. */
export type MergeableState = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'

export function fetchMergeableState(prNumber: number): MergeableState {
  let out: string
  try {
    out = sh('gh', ['pr', 'view', String(prNumber), '--json', 'mergeable'])
  } catch (err) {
    throw new Error(
      `fetchMergeableState: could not fetch PR #${prNumber}'s mergeable state: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  const parsed = JSON.parse(out) as { mergeable?: string }
  return parsed.mergeable === 'MERGEABLE' || parsed.mergeable === 'CONFLICTING' ? parsed.mergeable : 'UNKNOWN'
}

/** The gate poll budget both runners read a forge answer within: the attempts, the spacing between them, and the sleep that spaces them. */
export interface GatePoll {
  gatePollMaxAttempts: number
  gatePollIntervalMs: number
  sleep: (ms: number) => Promise<void>
}

/** O4/O5/O7: the forge's own mergeable state, polled off `UNKNOWN` within the existing gate poll budget — never read as clean and never as conflicting. A budget exhaustion is treated as `CONFLICTING`, never as clean: this gates a reviewer dispatch or a publish, and silently proceeding on an unresolved answer is the one failure mode O4/O5 exist to prevent. */
export async function pollMergeableState(
  prNumber: number,
  d: GatePoll & { fetchMergeableState: (prNumber: number) => MergeableState }
): Promise<MergeableState> {
  return await pollUntil(
    () => {
      const m = d.fetchMergeableState(prNumber)
      return m === 'UNKNOWN' ? null : m
    },
    d.gatePollMaxAttempts,
    d.gatePollIntervalMs,
    d.sleep,
    () => `mergeability for PR #${prNumber} never resolved off UNKNOWN within the poll budget.`
  ).catch(() => 'CONFLICTING' as const)
}

/**
 * issue-711 O4: the forge's own three-value pull-request state (`gh pr view
 * --json state`) — `OPEN` covers every in-progress state a pause can be
 * watched through; `MERGED`/`CLOSED` are the two forge-side terminal facts
 * a watch of a published pull request polls for, alongside
 * a `--cancel` resolution, to decide the driver has genuinely ended rather
 * than merely paused. Never a re-derivation of `MergeableState`, above — a
 * mergeable head can still belong to an open, unpublished pull request.
 */
export type PrOpenState = 'OPEN' | 'MERGED' | 'CLOSED'

export function fetchPrState(prNumber: number): PrOpenState {
  let out: string
  try {
    out = sh('gh', ['pr', 'view', String(prNumber), '--json', 'state'])
  } catch (err) {
    throw new Error(
      `fetchPrState: could not fetch PR #${prNumber}'s state: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  const parsed = JSON.parse(out) as { state?: string }
  return parsed.state === 'MERGED' || parsed.state === 'CLOSED' ? parsed.state : 'OPEN'
}

// --- the published pull request's watch ---------------------------------------

/**
 * How many times one watching driver re-enters a published pull request that
 * fell into conflict with the default branch. Past it the driver pauses for a
 * person instead (`repeat_failure`), so a base that keeps moving under the
 * same files never loops the Developer unattended. Shared by both runners.
 */
export const MAX_AUTOMATIC_CONFLICT_REENTRIES = 3

/** What one watch tick over a published pull request read: an end, a conflict or a red head to re-enter, or nothing yet. */
export type PublishedPullRequestRead = 'merged' | 'closed' | 'conflicting' | 'red' | 'watching'

/**
 * One watch tick over a published pull request: its state first (merged or
 * closed ends the watch), then its forge mergeability (`fetchMergeableState`),
 * then — for a watcher that reads it — its head's CI conclusion under the
 * every-run-completed rule (`fetchHeadCiConclusion`), where red reports
 * `red`. `UNKNOWN` — the forge still computing mergeability — is never read
 * as conflicting or as clean, and pending CI is never read as red: the tick
 * reports `watching`, and the next tick reads them again.
 */
export function readPublishedPullRequest(
  prNumber: number,
  d: {
    fetchPrState: (prNumber: number) => PrOpenState
    fetchMergeableState: (prNumber: number) => MergeableState
    fetchHeadCiConclusion?: (prNumber: number) => 'green' | 'red' | 'pending'
  }
): PublishedPullRequestRead {
  const state = d.fetchPrState(prNumber)
  if (state === 'MERGED') return 'merged'
  if (state === 'CLOSED') return 'closed'
  if (d.fetchMergeableState(prNumber) === 'CONFLICTING') return 'conflicting'
  return d.fetchHeadCiConclusion?.(prNumber) === 'red' ? 'red' : 'watching'
}

/** The pause detail a spent conflict re-entry bound leaves: what happened, and that a person decides. */
export function conflictReentryBoundDetail(prNumber: number, bound: number): string {
  return `PR #${prNumber} fell into conflict with the default branch again after it was published, and this driver has already re-entered it automatically ${bound} time${bound === 1 ? '' : 's'} (the bound) — a person decides whether to resolve it again, or how`
}

/** The pause detail a red head leaves once the re-entry bound it shares with conflicts is spent. */
export function ciRedReentryBoundDetail(prNumber: number, bound: number): string {
  return `PR #${prNumber}'s CI turned red after it was published, and this driver has already re-entered it automatically ${bound} time${bound === 1 ? '' : 's'} (the bound it shares with conflict re-entries) — a person decides whether to fix it again, or how`
}

/** The pause detail a Principal's send-back leaves once the re-entry bound it shares with conflicts and red heads is spent. */
export function sendBackReentryBoundDetail(prNumber: number, bound: number): string {
  return `PR #${prNumber} was sent back by a Principal ruling after it was published, and this driver has already re-entered it automatically ${bound} time${bound === 1 ? '' : 's'} (the bound it shares with conflict and red CI re-entries) — a person decides whether to send it back again, or how`
}

/**
 * Pure: `git merge-tree --write-tree`'s own `CONFLICT (...): ... in <path>`
 * lines — unit-testable with no git call. Sorted and de-duplicated so a
 * conflict git reports on more than one internal pass still names each file
 * once.
 */
export function parseMergeTreeConflictFiles(mergeTreeOutput: string): string[] {
  const files = new Set<string>()
  for (const line of mergeTreeOutput.split('\n')) {
    const m = /^CONFLICT \([^)]*\):.* in (.+)$/.exec(line.trim())
    if (m?.[1]) files.add(m[1].trim())
  }
  return [...files].sort()
}

/**
 * O4/O6: the conflicting file(s) GitHub's own `mergeable: CONFLICTING`
 * doesn't name directly — computed locally with `git merge-tree
 * --write-tree` (git ≥ 2.38) against the same two refs the forge just
 * judged, rather than a second, possibly-disagreeing merge algorithm. A
 * best-effort `git fetch` first: this driver's own checkout may not have
 * `headBranch`'s newest commits locally yet.
 */
export function fetchConflictingFiles(baseBranch: string, headBranch: string): string[] {
  try {
    execFileSync('git', ['fetch', '--quiet', '--no-recurse-submodules', 'origin', baseBranch, headBranch], {
      stdio: ['ignore', 'ignore', 'ignore']
    })
  } catch {
    // Best-effort — the refs may already be current locally.
  } finally {
    // The fetch moves remote-tracking refs: no memoized read may answer from before it.
    clearGitReadMemo('git fetch')
  }
  try {
    execFileSync('git', ['merge-tree', '--write-tree', `origin/${baseBranch}`, `origin/${headBranch}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return []
  } catch (err) {
    const stdout = (err as { stdout?: string }).stdout ?? ''
    return parseMergeTreeConflictFiles(stdout)
  }
}

/** O4/O6: the loop's own conflict prompt — names the conflicting file(s) so the developer does not have to re-derive mergeability itself. `publishingInstruction` is the publishing-instruction clause every Developer prompt ends with; `target` is the commit to merge, `origin/main` unless the driver fetched a tip for the repair. */
export function renderConflictPrompt(
  files: readonly string[],
  publishingInstruction: string,
  target = 'origin/main'
): string {
  const fileList = files.length > 0 ? files.map((f) => `- ${f}`).join('\n') : '(no specific file could be determined)'
  return [
    'This branch is behind the base in a way that conflicts — it cannot merge as-is.',
    `Start a merge without committing it: run \`git merge --no-commit ${target}\` from this worktree, resolve the conflicting file(s) below, then ${publishingInstruction} The publish_changes tool makes the merge commit, so do not run git commit or rebase yourself. Conflicting file(s):`,
    fileList
  ].join('\n\n')
}

// --- premise ------------------------------------------------

/**
 * The dispatch gate's premise re-assertion against `pr`'s LIVE
 * body — `null` on any failure to even fetch it (an ordinary forge-read
 * hiccup, one this driver never exits over) OR when the body carries no
 * `Premise:` block at all; both are dormant, never a reason to treat the
 * premise itself as failed. Wrapped here, not inside
 * `reassertPrBodyPremise` itself, because that function's own contract
 * is pure-ish (a supplied body in, a verdict out) — the live
 * `fetchPrBody` round-trip is this call site's own addition, and its
 * failure mode belongs here.
 */
export function checkPremiseAtHead(
  pr: number,
  fetchPrBody: (prNumber: number) => string
): PremiseReassertResult | null {
  let body: string
  try {
    body = fetchPrBody(pr)
  } catch {
    return null
  }
  return reassertPrBodyPremise(body)
}

// --- worktree head ---------------------------------------------------

/** `null` when the worktree doesn't exist locally, or `git -C <path> rev-parse HEAD` otherwise fails — a fact this driver may simply not have (it runs from the repo root, not necessarily the same machine/checkout as the developer's own worktree). */
export function readWorktreeHead(worktreePath: string): string | null {
  if (!existsSync(worktreePath)) return null
  try {
    return sh('git', ['-C', worktreePath, 'rev-parse', 'HEAD'])
  } catch {
    return null
  }
}

export { sh }
