/**
 * The developer-dispatch-and-branch-polling concern the Engine's runner shares
 * — every forge read that resolves
 * WHAT the loop is working on and WHO said so with authority: the task
 * Issue's title/branch/objectives/rulings, principal-authored markers
 * (rulings, developer stops, objectives edits), and open-PR/branch lookup.
 */

import { execFile } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import type { Task, TaskCommentReadOptions, Tracker } from '@harness/kernel/adapters/tracker/tracker'
import {
  createGhRepository,
  createRepositoryTracker,
  rootCause,
  type TrackerSource
} from '@harness/workflow/tools/task-contract/forge/task-tracker'
import {
  normalizeOutcome,
  type NormalizedOutcome,
  type OutcomeSignals
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { COMMENT_MARKER_PREFIX_PATTERN } from '@harness/workflow/tools/legacy-markers'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'
import { issueBranchName, parseTaskBranchIdentity } from '@harness/workflow/tools/task-contract/task-branch-identity'
import {
  dismissedRegionsOf,
  type RulingDismissedRegion,
  newestPrincipalRulingAuthor,
  newestPrincipalRulingOrdinal,
  newestScopeRulingOrdinal,
  parseRulingIdentity,
  parseRulingMarker,
  principalRulingKindById,
  principalRulingTextById
} from '@harness/workflow/tools/task-contract/ruling-ordinal'
import { briefCliInvocation } from '@harness/workflow/tools/own-version'
import { type Objective, objectivesOf, objectivesVersion } from '@harness/workflow/tools/task-contract/objectives'
import { extractSourceRevision } from '@harness/workflow/tools/task-contract/brief-render'
import { resolveNewestFrozenBrief } from '@harness/workflow/tools/task-contract/brief-validation'
import type { ReviewPolicy } from '@harness/workflow/tools/task-contract/review-policy'
import { extractShortVersion } from '@harness/workflow/tools/docs/published-prose'
import { hasLabel } from '@harness/workflow/tools/task-contract/forge/labels'
import { projectsFromBody } from '@harness/workflow/tools/task-contract/forge/list-tasks'
import { type GateStep, resolveGateStep } from '@harness/workflow/checks/registry.js'
import { resolveDoctrineRoot } from '@harness/workflow/tools/doctrine/resolve-doctrine.js'
import { doctrineSource } from '@harness/workflow/tools/doctrine/doctrine-map.js'
import { buildRolePlan } from '@harness/workflow/integration/roles/plan.js'
import {
  configPath,
  resolveLocalPacingOverride,
  loadConfigChecked,
  loadTrustAnchorConfig,
  loadTrustAnchorConfigOrThrow,
  resolveHardSettings,
  resolveReviewPolicy,
  takeUnusableTrustAnchor,
  resolveTrustedPrincipals,
  type VinayaConfig
} from '@harness/workflow/integration/config/compose.js'
import {
  type LaunchRecord,
  matchesCapturedIdentity,
  type ParsedLaunch,
  type ProcessSnapshot
} from '../dispatch/dispatch.js'
import {
  describeInactiveControls,
  type EnforcementControl,
  enforcementControlsActive
} from '@harness/kernel/gates/enforcement-controls.js'
import { hookRoutingRepairLine, repairLocalGateControl } from '@harness/kernel/gates/local-gate-control.js'
import { appendDriverLine, loopLogPathFor } from '@harness/kernel/log/client/loop-log.js'
import { runPath } from '@harness/kernel/run-paths.js'
import { documentationSourcePath, parseIssueDocumentation } from '@harness/kernel/issue-documentation.js'
import type { TaskStartFacts } from '@harness/workflow/tools/dev-review-policy/types'
import { ghAttemptTimeoutMs, resolveParentBranch, retryTrackerAttempts, sh } from './gate-reading.js'
import { decideStop } from './stop-decision.js'
import {
  type RestComment,
  readRestCommentRows,
  isForgeReadOversize
} from '@harness/kernel/adapters/code-host/github/forge-read.js'
import {
  execErrorText,
  isGithubRateLimitError,
  type RateLimitReader,
  rateLimitMessage
} from '@harness/kernel/adapters/code-host/github/github-rate-limit.js'
import { GitHubTrackerBudgetsSpentError } from '@harness/kernel/adapters/tracker/github-issues/github-tracker'

/** A ruling marker line in either spelling — a ruling posted before the rename still reaches the Developer. */
const RULING_MARKER = {
  test: (line: string): boolean => parseRulingMarker(line) !== null
}

/**
 * `postMarkedComment('pr', ...)` composes a ruling comment as exactly
 * `${marker}\n${body}\n` (`forge-write.ts`) — ONE header line, not two. This
 * is deliberately its own one-line split, not `dispatch-task.ts`'s
 * `contentAfterTwoLines`: that function skips the marker line AND a second
 * `Brief hash:` header line that only the frozen-brief comment shape has
 * (`dispatchTask` composes `Brief hash: <hash>\n<brief>` as the body it
 * hands to `postMarkedComment`). Applying `contentAfterTwoLines` here would
 * silently drop every ruling's own first content line. See this PR's
 * Decisions section.
 */
function contentAfterOneLine(body: string): string {
  const idx = body.indexOf('\n')
  return idx === -1 ? '' : body.slice(idx + 1)
}

export type MarkerComment = {
  body: string
  author: string | null
  /** The comment's own address on the forge, when the read carried one — optional, so a hand-built fixture never has to invent a url it does not need. */
  url?: string | null
  /** When the comment was created (`createdAt` over GraphQL, `created_at` over REST), when the read carried it. */
  createdAt?: string | null
}

/**
 * `gh {pr,issue} view --json comments` returns `author.login` and `url` on
 * every comment by default — no extra field flag needed (confirmed against
 * `review-post.ts`'s own identical `c.author?.login ?? null` read, and
 * against `gh pr view --json comments`'s own key list).
 */
export function markerComments(raw: string): MarkerComment[] {
  const parsed = JSON.parse(raw) as {
    comments: { body: string; author?: { login?: string } | null; url?: string | null; createdAt?: string | null }[]
  }
  return parsed.comments.map((c) => ({
    body: c.body,
    author: c.author?.login ?? null,
    url: c.url ?? null,
    ...(typeof c.createdAt === 'string' ? { createdAt: c.createdAt } : {})
  }))
}

/** Both of GitHub's separately counted budgets refused one read: nothing can be read until the earlier reset. */
export class CodeHostBudgetsSpentError extends Error {
  constructor(subject: string, graphqlRefusal: string, restRefusal: string) {
    super(
      `${subject}: both GitHub budgets refuse the read (${graphqlRefusal}; ${restRefusal}) — nothing was written; try again after the earlier reset.`
    )
    this.name = 'CodeHostBudgetsSpentError'
  }
}

/** Is `err` GitHub refusing the call on a rate limit, as the kernel classifier reads `gh`'s own error text? */
function isRateLimitRefusal(err: unknown): boolean {
  return isGithubRateLimitError(execErrorText(err))
}

/**
 * One read made through whichever of GitHub's two budgets is not spent. `viaGraphql` and `viaRest` are the same
 * read through each API; `first` names the one tried first. Only a rate-limit refusal moves on to the other — any
 * other failure keeps failing as it did. Both refusing on a rate limit throws `CodeHostBudgetsSpentError`, naming
 * each reset.
 */
export function readThroughEitherBudget<T>(
  subject: string,
  reads: { viaGraphql: () => T; viaRest: () => T },
  first: 'GraphQL' | 'REST',
  rateLimitReader?: RateLimitReader
): T {
  const [primary, secondary] =
    first === 'GraphQL' ? [reads.viaGraphql, reads.viaRest] : [reads.viaRest, reads.viaGraphql]
  let refused: unknown
  try {
    return primary()
  } catch (err) {
    if (!isRateLimitRefusal(err)) throw err
    refused = err
  }
  try {
    return secondary()
  } catch (err) {
    if (!isRateLimitRefusal(err)) throw err
    const label = (budget: 'GraphQL' | 'REST', e: unknown): string =>
      rateLimitMessage(`${budget === 'GraphQL' ? 'GraphQL: ' : ''}${execErrorText(e)}`, rateLimitReader)
    const [graphqlErr, restErr] = first === 'GraphQL' ? [refused, err] : [err, refused]
    throw new CodeHostBudgetsSpentError(subject, label('GraphQL', graphqlErr), label('REST', restErr))
  }
}

function restRowToMarkerComment(row: RestComment): MarkerComment {
  return {
    body: row.body ?? '',
    author: row.user?.login ?? null,
    url: row.html_url ?? null,
    ...(typeof row.created_at === 'string' ? { createdAt: row.created_at } : {})
  }
}

/** The newest ruling ordinal as the pause saw it, and the newest now: a ruling is "after the pause" when the second is greater. */
export type RulingOrdinalsAround = { atPause: number; newest: number }

/**
 * Pure: the newest principal ruling ordinal among the comments created at or before `pausedAtMs`, and among all of
 * them. A comment whose creation time cannot be read counts as created at or before the pause, so it never resumes a
 * pause by being read later; a pause time that cannot be read leaves every comment at or before it.
 */
export function rulingOrdinalsAround(
  comments: readonly MarkerComment[],
  allowlist: readonly string[],
  ref: number,
  pausedAtMs: number
): RulingOrdinalsAround {
  const createdAfterPause = (c: MarkerComment): boolean => {
    if (!Number.isFinite(pausedAtMs) || typeof c.createdAt !== 'string') return false
    const created = Date.parse(c.createdAt)
    return Number.isFinite(created) && created > pausedAtMs
  }
  return {
    atPause: newestPrincipalRulingOrdinal(
      comments.filter((c) => !createdAfterPause(c)),
      allowlist,
      ref
    ),
    newest: newestPrincipalRulingOrdinal(comments, allowlist, ref)
  }
}

/** The conversation comments of a pull request or the task Issue with their creation times, through whichever budget is not spent. */
export async function readTimedComments(
  target: { pr: number } | { issue: number },
  source: TrackerSource = engineTrackerSource
): Promise<MarkerComment[]> {
  if ('issue' in target) return fetchPauseRulingComments(target.issue, 'fetchRulingOrdinalsAround', source)
  const number = target.pr
  const subject = `PR #${number}`
  return readThroughEitherBudget(
    `${subject}'s comments`,
    {
      viaGraphql: () => markerComments(sh('gh', ['pr', 'view', String(number), '--json', 'comments'])),
      viaRest: () => readRestCommentRows(number, subject).map(restRowToMarkerComment)
    },
    'REST'
  )
}

/** The ruling ordinals of a pull request or the task Issue around the time of a pause. */
export async function fetchRulingOrdinalsAround(
  target: { pr: number } | { issue: number },
  pausedAt: string,
  source: TrackerSource = engineTrackerSource
): Promise<RulingOrdinalsAround> {
  const number = 'pr' in target ? target.pr : target.issue
  return rulingOrdinalsAround(
    await readTimedComments(target, source),
    principalAllowlist(),
    number,
    Date.parse(pausedAt)
  )
}

/** A pull request's conversation comments, through the GraphQL budget or, when that refuses on a rate limit, the REST one. */
export function readPrComments(prNumber: number): MarkerComment[] {
  return readThroughEitherBudget(
    `PR #${prNumber}'s comments`,
    {
      viaGraphql: () => markerComments(sh('gh', ['pr', 'view', String(prNumber), '--json', 'comments'])),
      viaRest: () => readRestCommentRows(prNumber, `PR #${prNumber}`).map(restRowToMarkerComment)
    },
    'GraphQL'
  )
}

/** `readPrComments`, a failure worded by `caller`; a spent pair of budgets keeps its own error. */
function readPrCommentsOrThrow(prNumber: number, caller: string): MarkerComment[] {
  try {
    return readPrComments(prNumber)
  } catch (err) {
    if (err instanceof CodeHostBudgetsSpentError) throw err
    // The cause rides along so the connection-failure classifier reads the `gh` failure itself, not the rewrapped line.
    throw new Error(
      `${caller}: could not fetch PR #${prNumber}'s comments: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    )
  }
}

/**
 * `fetchRulings`/`fetchFrozenBrief` never trust a comment on its marker
 * regex alone, author unchecked — a non-principal PR/Issue commenter could
 * otherwise post a fake `vinaya:principal:ruling`- or `vinaya:brief:v1`-shaped
 * comment and have its content concatenated straight into the resumed
 * developer's prompt every round, in this fully unattended, commit-pushing
 * loop. Both require the matching comment's
 * author to resolve as a principal — the SAME `isPrincipal`/
 * `resolveTrustedPrincipals` machinery `review-post.ts`'s own
 * `principalBodies` already uses for exactly this kind of forge-read trust
 * boundary, reused rather than re-derived. A list that does not resolve
 * throws `PrincipalsUnresolvedError` to the caller — never an empty list,
 * which would read as "no rulings yet" rather than "misconfigured".
 */
export function principalAllowlist(): string[] {
  return resolveTrustedPrincipals()
}

/**
 * Which severities block is repository policy — resolved from the SAME
 * default-branch trust-anchor source `principalAllowlist()` already reads,
 * never from the PR's own checkout, so a change cannot lower its own threshold.
 * `resolveReviewPolicy` refuses (throws) on a present-but-unknown severity
 * value; a FAILED read falls back to the built-in defaults (the historic
 * `loadTrustAnchorConfig` behaviour every other caller still relies on —
 * `review status`, for one). The one caller that must NOT default on a failed
 * read is the dev-review-loop, which would then cast a verdict the gate
 * rejects; it uses `reviewPolicyForLoop` below instead.
 */
export function reviewPolicy(): ReviewPolicy {
  return resolveReviewPolicy(loadTrustAnchorConfig())
}

/**
 * The policy read is retried once (two attempts total) before the loop gives
 * up — a transient forge hiccup (a rate-limit window, a brief outage) often
 * clears on the very next attempt, and an in-process retry is cheaper than the
 * whole pause-and-resume cycle. The durable backoff past this is the
 * infrastructure pause itself, which `task run --issue <n>` resumes.
 */
const POLICY_READ_ATTEMPTS = 2

/**
 * `reviewPolicy` for the dev-review-loop ONLY: a FAILED read of the
 * default-branch trust-anchor source (the forge read threw or timed out) must
 * never resolve to the built-in defaults here. On `2026-10-01` a loop cast
 * APPROVE/PASS under the `BLOCKER` default after a GitHub API limit broke the
 * read, while this repository's `reviewPolicy` sets `MAJOR`; the merge gate,
 * which read the real policy, refused both verdicts on a policy-digest
 * mismatch, and a clean review could not merge. So a failed read is retried
 * (`POLICY_READ_ATTEMPTS`) and, if it still fails, this THROWS naming the
 * read's own error — the throw propagates to the driver's widened
 * setup-phase `try` (O6), which turns it into a decided `pause(infrastructure)`
 * naming that error, never an uncaught exit and never a dispatched reviewer, so
 * a later resume casts verdicts under the repository's real policy. A missing
 * config file, or one present without a `reviewPolicy`, is NOT a failed read:
 * `loadTrustAnchorConfigOrThrow` returns `null` for it and the loop runs under
 * the built-in defaults exactly as before. `resolveReviewPolicy` still refuses
 * (throws) a present-but-unknown severity value — a config defect, not a read
 * failure, so it is never retried: that throw propagates to the same setup
 * `try` on the first attempt. This is the ONLY caller with the fail-loud
 * behaviour; `reviewPolicy` above keeps the shared fail-to-defaults contract.
 *
 * The settings the team locks come from that same read: a personal value of one is not used. A file on the default
 * branch that cannot be used names no list, so then no personal value is used.
 *
 * `load` is injectable for tests only; production callers pass nothing.
 */
export function reviewPolicyForLoop(load: () => VinayaConfig | null = loadTrustAnchorConfigOrThrow): ReviewPolicy {
  takeUnusableTrustAnchor()
  const config = readTrustAnchorConfigWithRetry(load)
  const hardSettings = takeUnusableTrustAnchor() ? null : resolveHardSettings(config)
  const policy = resolveReviewPolicy(config)
  const local = resolveLocalPacingOverride(process.cwd(), { hardSettings })
  if (!local) return policy
  // Only the pacing fields move; the thresholds stay on the default branch's policy.
  return {
    ...policy,
    maxRounds: local.maxRounds ?? policy.maxRounds,
    maxTaskMinutes: local.maxTaskMinutes ?? policy.maxTaskMinutes,
    readyPushTimeoutMinutes: local.readyPushTimeoutMinutes ?? policy.readyPushTimeoutMinutes
  }
}

/**
 * The retried read behind `reviewPolicyForLoop`. Only the READ is retried; a
 * config that resolves to a value `resolveReviewPolicy` later rejects is a
 * defect, not a hiccup, and is handled by that function's caller, not here.
 * Throws naming the last read error once every attempt has failed.
 */
function readTrustAnchorConfigWithRetry(load: () => VinayaConfig | null): VinayaConfig | null {
  let lastErr: unknown
  for (let attempt = 1; attempt <= POLICY_READ_ATTEMPTS; attempt++) {
    try {
      return load()
    } catch (err) {
      lastErr = err
    }
  }
  throw new Error(
    `reviewPolicyForLoop: could not read the repository's review policy from the default branch after ${POLICY_READ_ATTEMPTS} attempts — not casting a verdict under the built-in default policy: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
  )
}

/** Pure: every ruling body (after its marker line), from principal-authored comments only — unit-testable with no `gh` call. */
export function filterPrincipalRulings(comments: readonly MarkerComment[], allowlist: readonly string[]): string[] {
  return comments
    .filter((c) => isPrincipal(c.author, allowlist as string[]))
    .filter((c) => RULING_MARKER.test(c.body.split('\n')[0] ?? ''))
    .map((c) => contentAfterOneLine(c.body).trim())
}

/** The Developer stop marker line in either spelling. */
const DEVELOPER_STOP_MARKER = new RegExp(`^<!-- ${COMMENT_MARKER_PREFIX_PATTERN}:developer:stop -->$`)

/**
 * O9: a developer that refuses to start (entry
 * gate) or hits a stop condition before ever pushing has nowhere to post
 * but the task Issue — no PR exists yet. `harness/processes/vinaya-strict/executing/developer/doctrine.md`
 * names this exact marker for that one case. Same trust boundary as
 * `filterPrincipalRulings`: a non-
 * principal Issue commenter could otherwise post a fake stop marker and
 * end an unattended loop early.
 */
export function filterDeveloperStops(comments: readonly MarkerComment[], allowlist: readonly string[]): string[] {
  return comments
    .filter((c) => isPrincipal(c.author, allowlist as string[]))
    .filter((c) => DEVELOPER_STOP_MARKER.test(c.body.split('\n')[0] ?? ''))
    .map((c) => contentAfterOneLine(c.body).trim())
}

const execFileAsync = promisify(execFile)

/**
 * The repository `gh` acts on, asked as the pull request commands resolve it (`gh repo view`, which honours
 * `gh repo set-default`), so the task is never read from or written to another repository than theirs.
 */
const engineRepository = createGhRepository(async (args) => {
  const { stdout } = await execFileAsync('gh', args, {
    encoding: 'utf8',
    timeout: ghAttemptTimeoutMs(),
    killSignal: 'SIGKILL'
  })
  return stdout
})

/** The tracker a run reads its task from: that of the repository `gh` acts on. */
export const engineTrackerSource: TrackerSource = createRepositoryTracker(engineRepository, (name) =>
  resolveTracker(name, { timeoutMs: ghAttemptTimeoutMs() })
)

/** One call on the tracker with the driver's read attempts; `attempts: 1` for a best-effort read. */
function readTracker<T>(source: TrackerSource, read: (tracker: Tracker) => Promise<T>, attempts?: number): Promise<T> {
  return retryTrackerAttempts(async () => read(await source()), attempts)
}

/** The task Issue as the tracker holds it; throws when the read fails or there is no such Issue, never an empty one. */
export async function readTask(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource,
  attempts?: number
): Promise<Task> {
  const task = await readTracker(source, (tracker) => tracker.getTask(String(issueNumber)), attempts)
  if (task === null) throw new Error(`there is no Issue #${issueNumber}`)
  return task
}

/**
 * The task Issue's comments through the tracker, oldest first. A read that fails throws, so it is never taken for an
 * Issue with no brief, no objectives, no stop or no ruling. One try: the callers that retry do so around it.
 */
export async function fetchTaskComments(
  issueNumber: number,
  caller: string,
  source: TrackerSource = engineTrackerSource,
  options?: TaskCommentReadOptions
): Promise<MarkerComment[]> {
  try {
    const comments = await readTracker(source, (tracker) => tracker.listComments(String(issueNumber), options), 1)
    return comments.map(({ body, author, url, createdAt }) => ({ body, author, url, createdAt }))
  } catch (err) {
    // The tracker has already tried both routes. Keep the cancel's existing refusal and reset wording.
    for (let failure = err; options !== undefined && failure instanceof Error; failure = failure.cause) {
      if (failure instanceof GitHubTrackerBudgetsSpentError) {
        // The refused response's own reset header; without one, the budget is asked as every other refusal asks it.
        const reset = (error: unknown, resource: 'core' | 'graphql'): RateLimitReader | undefined => {
          const stdout = (error as { stdout?: unknown }).stdout
          const headers = typeof stdout === 'string' ? stdout.split(/\r?\n\r?\n/, 1)[0] : undefined
          const at = Number(/^x-ratelimit-reset:[ \t]*(\d+)\s*$/im.exec(headers ?? '')?.[1])
          return Number.isFinite(at) ? () => JSON.stringify({ resources: { [resource]: { reset: at } } }) : undefined
        }
        throw new CodeHostBudgetsSpentError(
          `Issue #${issueNumber}'s comments`,
          rateLimitMessage(`GraphQL: ${execErrorText(failure.graphql)}`, reset(failure.graphql, 'graphql')),
          rateLimitMessage(execErrorText(failure.rest), reset(failure.rest, 'core'))
        )
      }
    }
    const root = rootCause(err)
    if (isForgeReadOversize(root)) throw new Error(`${caller}: ${root.message}`)
    throw new Error(
      `${caller}: could not fetch Issue #${issueNumber}'s comments: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    )
  }
}

/** Pauses use the same exact author spelling their readers used before the tracker move. */
function fetchPauseRulingComments(issueNumber: number, caller: string, source: TrackerSource = engineTrackerSource) {
  return fetchTaskComments(issueNumber, caller, source, { author: 'provider', fallbackOnThrottle: true })
}

/** The newest developer-stop comment and its stable identity on the task Issue. */
export async function fetchDeveloperStop(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<{ body: string; identity: string } | null> {
  const allowlist = principalAllowlist()
  const stops = (await fetchTaskComments(issueNumber, 'fetchDeveloperStop', source)).flatMap((comment, index) => {
    if (!isPrincipal(comment.author, allowlist as string[])) return []
    if (!DEVELOPER_STOP_MARKER.test(comment.body.split('\n')[0] ?? '')) return []
    return [
      {
        body: contentAfterOneLine(comment.body).trim(),
        identity: comment.url && comment.url.length > 0 ? comment.url : `comment-index:${index}`
      }
    ]
  })
  return stops.at(-1) ?? null
}

/**
 * Pure: the NEWEST principal-authored `vinaya:brief:v<k>` comment among
 * `comments`, or `null` — unit-testable with no `gh` call. task
 * 4 widened this from a `v1`-only lookup to
 * `@attalabs/process-vinaya`'s `resolveNewestFrozenBrief`, the single resolver
 * every frozen-brief reader (this loop, `resolveIssueObjectives` below, and
 * `check-brief-shape.ts`'s own Issue-comment read) now shares — a
 * supersession is an APPENDED comment, never an edit to the one it
 * replaces, so "the frozen brief" is always the highest version found here.
 */
export function findPrincipalFrozenBrief(
  comments: readonly MarkerComment[],
  allowlist: readonly string[]
): (MarkerComment & { version: number; content: string }) | null {
  return resolveNewestFrozenBrief(comments, allowlist)
}

/** Every ruling comment's body (after its marker line) on PR `prNumber`, in the forge's own comment order — principal-authored only. */
export function fetchRulings(prNumber: number): string[] {
  return filterPrincipalRulings(readPrCommentsOrThrow(prNumber, 'fetchRulings'), principalAllowlist())
}

/**
 * The text of the one principal ruling `rulingId` names — its ordinal
 * (`<pr>-<k>` or `issue-<n>-<k>`), read from the pull request or Issue that
 * identity names — never another ruling chosen by position, by newest
 * ordinal, or by being the only one present. `null` when no principal
 * comment, or more than one, carries that ordinal, or when `rulingId` names no
 * ruling at all.
 */
export async function fetchRulingText(
  rulingId: string,
  source: TrackerSource = engineTrackerSource
): Promise<string | null> {
  const comments = await fetchRulingComments(rulingId, 'fetchRulingText', source)
  return comments === null ? null : principalRulingTextById(comments, principalAllowlist(), rulingId)
}

/**
 * The kind of the one principal ruling `rulingId` names — read from the pull request or Issue that identity names,
 * by reference and ordinal, with the same refusals as `fetchRulingText`: `null` when the identity names no ruling or
 * matches none or several.
 */
export async function fetchRulingKind(
  rulingId: string,
  source: TrackerSource = engineTrackerSource
): Promise<ReturnType<typeof principalRulingKindById>> {
  const comments = await fetchRulingComments(rulingId, 'fetchRulingKind', source)
  return comments === null ? null : principalRulingKindById(comments, principalAllowlist(), rulingId)
}

/**
 * The conversation comments a ruling is bound against: the REST rows, or, when the REST budget refuses on a rate
 * limit, the GraphQL read of the same comments reshaped as REST rows — the same comment bodies and author logins,
 * so both paths hand the same principal allowlist the same comments.
 */
export async function readRulingCommentRows(
  number: number,
  target: 'pr' | 'issue',
  source: TrackerSource = engineTrackerSource
): Promise<RestComment[]> {
  if (target === 'issue') {
    return (await fetchPauseRulingComments(number, 'rulingNamesEscalation', source)).map((c) => ({
      body: c.body,
      user: c.author === null ? null : { login: c.author }
    }))
  }
  const subject = `PR #${number}`
  return readThroughEitherBudget(
    `${subject}'s comments`,
    {
      viaGraphql: () =>
        markerComments(sh('gh', ['pr', 'view', String(number), '--json', 'comments'])).map(
          (c): RestComment => ({ body: c.body, user: c.author === null ? null : { login: c.author } })
        ),
      viaRest: () => readRestCommentRows(number, subject)
    },
    'REST'
  )
}

/** Authenticates a ruling bound to one pause raised without an ordinal snapshot. */
export async function rulingNamesEscalation(
  rulingId: string,
  author: string,
  task: number,
  pr: number | null,
  escalationId: string,
  readComments: (
    number: number,
    target: 'pr' | 'issue'
  ) => RestComment[] | Promise<RestComment[]> = readRulingCommentRows,
  readAllowlist = principalAllowlist
): Promise<boolean> {
  const identity = parseRulingIdentity(rulingId)
  if (identity === null || identity.target !== (pr === null ? 'issue' : 'pr') || identity.ref !== (pr ?? task))
    return false
  const allowlist = readAllowlist()
  const comments = await readComments(identity.ref, identity.target)
  const matches = comments.filter((comment) => {
    const login = comment.user?.login
    const marker = parseRulingMarker(comment.body?.split('\n')[0] ?? '')
    return (
      login !== undefined &&
      isPrincipal(login, allowlist) &&
      marker?.ref === identity.ref &&
      marker.ordinal === identity.ordinal
    )
  })
  const match = matches[0]
  return (
    matches.length === 1 &&
    match?.user?.login === author &&
    match.body
      ?.split(/\r?\n/)
      .slice(1)
      .some((line) => line.trim() === `Escalation: ${escalationId}`) === true
  )
}

async function fetchRulingComments(
  rulingId: string,
  caller: string,
  source: TrackerSource
): Promise<MarkerComment[] | null> {
  const identity = parseRulingIdentity(rulingId)
  if (identity === null) return null
  if (identity.target === 'issue') return fetchPauseRulingComments(identity.ref, caller, source)
  try {
    return markerComments(sh('gh', ['pr', 'view', String(identity.ref), '--json', 'comments']))
  } catch (err) {
    throw new Error(
      `${caller}: could not fetch PR #${identity.ref}'s comments: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

/**
 * The newest principal ruling ordinal on PR `prNumber` — `0` when none.
 * A separate `gh pr view`
 * call from `fetchRulings`' own, the same tolerated-redundancy shape this
 * file's `fetchFrozenBrief`/`resolveIssueObjectives` pair already uses for
 * Issue comments — never a shared cache, so each call reflects the forge at
 * the moment it runs, which is exactly what O3's mid-round re-check needs.
 */
export function fetchNewestRulingOrdinal(prNumber: number): number {
  return newestPrincipalRulingOrdinal(
    readPrCommentsOrThrow(prNumber, 'fetchNewestRulingOrdinal'),
    principalAllowlist(),
    prNumber
  )
}

/**
 * The ordinal of the newest principal ruling on PR `prNumber` that moves approval scope — `0` when none does. The
 * ruling input a review binds to; `fetchNewestRulingOrdinal` stays the event signal that a ruling was posted.
 */
export function fetchNewestScopeRulingOrdinal(prNumber: number): number {
  let out: string
  try {
    out = sh('gh', ['pr', 'view', String(prNumber), '--json', 'comments'])
  } catch (err) {
    throw new Error(
      `fetchNewestScopeRulingOrdinal: could not fetch PR #${prNumber}'s comments: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    )
  }
  return newestScopeRulingOrdinal(markerComments(out), principalAllowlist(), prNumber)
}

/**
 * The GitHub login that authored PR `prNumber`'s newest principal ruling, or
 * `null` when none exists — O2's own need: a resolution record's
 * `authenticatedBy` field names WHO authorized a `--resume`/`--cancel`,
 * distinct from `fetchNewestRulingOrdinal`'s WHICH.
 */
export function fetchNewestRulingAuthor(prNumber: number): string | null {
  return newestPrincipalRulingAuthor(
    readPrCommentsOrThrow(prNumber, 'fetchNewestRulingAuthor'),
    principalAllowlist(),
    prNumber
  )
}

/** Principal ruling bodies on the task, in tracker comment order. */
export async function fetchIssueRulings(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<string[]> {
  return filterPrincipalRulings(
    await fetchPauseRulingComments(issueNumber, 'fetchIssueRulings', source),
    principalAllowlist()
  )
}

/**
 * The Principal rulings on Issue `issueNumber` posted AFTER its newest frozen
 * brief — what a Developer dispatch made before any pull request exists is
 * handed. A ruling answers the brief it was posted under, so one posted before
 * a superseding brief is left out. Which rulings count is decided by comment
 * order against the newest frozen brief comment, never by time stamps: the
 * Issue's comments are read once, and `resolveNewestFrozenBrief` and
 * `filterPrincipalRulings` (same allowlist, same parser as every other reader)
 * are composed over that one read. An Issue with no frozen brief yields every
 * ruling it carries.
 */
export async function fetchIssueRulingsAfterBrief(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<string[]> {
  return rulingsAfterNewestBrief(
    await fetchTaskComments(issueNumber, 'fetchIssueRulingsAfterBrief', source),
    principalAllowlist()
  )
}

/** Pure: the principal rulings among `comments` that follow the newest frozen brief comment, in comment order — every ruling when there is no brief. */
export function rulingsAfterNewestBrief(comments: readonly MarkerComment[], allowlist: readonly string[]): string[] {
  const brief = resolveNewestFrozenBrief(comments, allowlist)
  const briefIndex = brief === null ? -1 : comments.findIndex((c) => c.body === brief.body && c.author === brief.author)
  return filterPrincipalRulings(comments.slice(briefIndex + 1), allowlist)
}

/**
 * The regions the task Issue's `dismiss-finding` rulings posted after its newest frozen brief name — the rulings
 * `fetchIssueRulingsAfterBrief` hands a reviewer. Read through the same allowlist and marker parser as every other
 * ruling reader; a ruling of another kind or from a non-principal author names none.
 */
export async function fetchIssueDismissedRegions(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<RulingDismissedRegion[]> {
  const allowlist = principalAllowlist()
  const issueComments = await fetchTaskComments(issueNumber, 'fetchDismissedRegions', source)
  const brief = resolveNewestFrozenBrief(issueComments, allowlist)
  const briefIndex =
    brief === null ? -1 : issueComments.findIndex((c) => c.body === brief.body && c.author === brief.author)
  return dismissedRegionsOf(issueComments.slice(briefIndex + 1), allowlist)
}

/** The regions the `dismiss-finding` rulings on pull request `prNumber` name. */
export function fetchPrDismissedRegions(prNumber: number): RulingDismissedRegion[] {
  let out: string
  try {
    out = sh('gh', ['pr', 'view', String(prNumber), '--json', 'comments'])
  } catch (err) {
    throw new Error(
      `fetchDismissedRegions: could not fetch PR #${prNumber}'s comments: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  return dismissedRegionsOf(markerComments(out), principalAllowlist())
}

/** The task Issue's dismissed regions, then those of pull request `prNumber` when one is open. */
export async function fetchDismissedRegions(
  issueNumber: number,
  prNumber: number | null,
  source: TrackerSource = engineTrackerSource
): Promise<RulingDismissedRegion[]> {
  const regions = await fetchIssueDismissedRegions(issueNumber, source)
  return prNumber === null ? regions : [...regions, ...fetchPrDismissedRegions(prNumber)]
}

/** The newest principal ruling ordinal on the task Issue, read through the tracker — `0` when none. */
export async function fetchTaskRulingOrdinal(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<number> {
  return newestPrincipalRulingOrdinal(
    await fetchTaskComments(issueNumber, 'fetchNewestIssueRulingOrdinal', source),
    principalAllowlist(),
    issueNumber
  )
}

/** The newest principal ruling ordinal on Issue `issueNumber` — `0` when none. */
export async function fetchNewestIssueRulingOrdinal(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<number> {
  return newestPrincipalRulingOrdinal(
    await fetchPauseRulingComments(issueNumber, 'fetchNewestIssueRulingOrdinal', source),
    principalAllowlist(),
    issueNumber
  )
}

/** The author of the task's newest principal ruling, or `null` when none exists. */
export async function fetchNewestIssueRulingAuthor(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<string | null> {
  return newestPrincipalRulingAuthor(
    await fetchPauseRulingComments(issueNumber, 'fetchNewestIssueRulingAuthor', source),
    principalAllowlist(),
    issueNumber
  )
}

/**
 * The Issue's frozen brief comment's text — the NEWEST principal-authored
 * `vinaya:brief:v<k>` version, content already stripped of its header lines
 * (`resolveNewestFrozenBrief`'s own `.content`). Refuses (throws) rather
 * than inventing a brief when none
 * exists yet.
 */
export async function fetchFrozenBrief(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<string> {
  const comments = await fetchTaskComments(issueNumber, 'fetchFrozenBrief', source)
  const found = resolveNewestFrozenBrief(comments, principalAllowlist())
  if (!found) {
    throw new Error(
      `fetchFrozenBrief: Issue #${issueNumber} carries no principal-authored, frozen \`vinaya:brief:v<k>\` comment — \`vinaya-task-brief\` must post the brief before this loop can start.`
    )
  }
  return found.content
}

/** The sentinel `fetchSourceRevision` returns for a frozen brief posted before task 4 ever rendered a `**Revision:**` line — a real fact ("this brief predates the guarantee"), never a thrown refusal: an in-flight task's loop dispatched against an older brief must keep running after this task merges, not break on its very next reviewer round. */
export const NO_SOURCE_REVISION = '(none — pre-task-4 frozen brief)'

/**
 * The revision the frozen brief's facts were read at — read back out of
 * the brief text itself
 * (`extractSourceRevision`), never re-derived fresh from `git`: the loop
 * judges the developer's work against the facts the brief actually stated,
 * not a revision the tree has since moved past. `NO_SOURCE_REVISION` on a
 * pre-task-4 brief with no such line — every brief frozen from here on
 * always carries one (`renderBrief`'s own missing-fact refusal), so this is
 * a migration window, not a permanent case.
 */
export async function fetchSourceRevision(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<string> {
  return extractSourceRevision(await fetchFrozenBrief(issueNumber, source)) ?? NO_SOURCE_REVISION
}

/** A read of the task Issue's title; `once` asks for a single attempt with no retry backoff. */
export type IssueTitleRead = (issueNumber: number, options?: { once?: boolean }) => string

/** `once` makes a single attempt with no retry backoff — for a best-effort read whose failure only means no title is recorded. */
export function fetchIssueTitle(issueNumber: number, options: { once?: boolean } = {}): string {
  const out = sh('gh', ['issue', 'view', String(issueNumber), '--json', 'title'], options.once ? { attempts: 1 } : {})
  return (JSON.parse(out) as { title: string }).title
}

/** The one Issue read a fresh loop start makes: its title, address, labels, milestone and body. */
export type IssueStartRead = (issueNumber: number) => {
  title?: string | null
  url?: string | null
  labels?: { name: string }[] | null
  milestone?: { title?: string | null } | null
  body?: string | null
}

/** One attempt, no retry backoff: a failed read only means the run records none of these. */
export function fetchIssueStart(issueNumber: number): ReturnType<IssueStartRead> {
  const out = sh('gh', ['issue', 'view', String(issueNumber), '--json', 'title,url,labels,milestone,body'], {
    attempts: 1
  })
  return JSON.parse(out) as ReturnType<IssueStartRead>
}

/** The one Issue read a run starts with, through the tracker: one request, one attempt. */
export async function readTaskStart(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<ReturnType<IssueStartRead>> {
  const task = await readTask(issueNumber, source, 1)
  return {
    title: task.title,
    url: task.url,
    labels: task.labels.map((name) => ({ name })),
    milestone: task.group === null ? null : { title: task.group },
    body: task.body ?? ''
  }
}

/** The task Issue's title through the tracker; `once` asks for a single attempt. */
export async function readTaskTitle(
  issueNumber: number,
  options: { once?: boolean } = {},
  source: TrackerSource = engineTrackerSource
): Promise<string> {
  return (await readTask(issueNumber, source, options.once ? 1 : undefined)).title
}

export async function readTaskLabels(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<string[]> {
  return (await readTask(issueNumber, source)).labels
}

const TRANCHE_LABEL_PREFIX = 'vinaya/tranche:'

/**
 * What the run records about its task as it was when the run started, from one Issue read: the title, the tracker
 * `github`, the Issue's address, its tranche slug, its milestone's title, the paths its `## Documentation`
 * section lists and the project names its `**Project:**` field lists. A read that fails, or a field it lacks, leaves that field out; it never refuses the start.
 */
export function issueStartOrNone(
  issueNumber: number,
  read: IssueStartRead = fetchIssueStart
): { title?: string } & TaskStartFacts {
  return issueStartWithLabels(issueNumber, read).start
}

/**
 * `issueStartOrNone`, also returning the label names the same read gave, so a branch derivation reuses them instead
 * of reading the Issue again. `labels` is absent when the read failed or gave none, and the derivation then reads them.
 */
export function issueStartWithLabels(issueNumber: number, read: IssueStartRead = fetchIssueStart): IssueStart {
  try {
    return issueStartOf(read(issueNumber))
  } catch {
    return { start: {} }
  }
}

/** `issueStartWithLabels` for a read that answers later. */
export async function readIssueStartWithLabels(
  issueNumber: number,
  read: (n: number) => ReturnType<IssueStartRead> | Promise<ReturnType<IssueStartRead>> = readTaskStart
): Promise<IssueStart> {
  try {
    return issueStartOf(await read(issueNumber))
  } catch {
    return { start: {} }
  }
}

export type IssueStart = { start: { title?: string } & TaskStartFacts; labels?: string[] }

function issueStartOf(issue: ReturnType<IssueStartRead>): IssueStart {
  const out: { title?: string } & TaskStartFacts = {}
  if (typeof issue.title === 'string' && issue.title.length > 0) out.title = issue.title
  out.tracker = 'github'
  if (typeof issue.url === 'string' && issue.url.length > 0) out.url = issue.url
  const tranche = (issue.labels ?? []).find((l) => l.name.startsWith(TRANCHE_LABEL_PREFIX))
  const slug = tranche?.name.slice(TRANCHE_LABEL_PREFIX.length)
  if (slug) out.group = slug
  const milestone = issue.milestone?.title
  if (typeof milestone === 'string' && milestone.length > 0) out.milestone = milestone
  if (typeof issue.body === 'string') {
    const documentation = parseIssueDocumentation(issue.body)
    if (documentation.ok && documentation.value.kind === 'sources') {
      const sources = documentation.value.sources.map((s) => documentationSourcePath(s.source))
      if (sources.length > 0) out.sources = sources
    }
    const projects = projectsFromBody(issue.body)
    if (projects.length > 0) out.projects = projects
  }
  const labels = Array.isArray(issue.labels) ? issue.labels.map((l) => l.name) : undefined
  return { start: out, ...(labels === undefined ? {} : { labels }) }
}

/** A title read that answers now or later. */
export type AsyncTitleRead = (issueNumber: number, options?: { once?: boolean }) => string | Promise<string>
type AsyncLabelsRead = (issueNumber: number) => string[] | Promise<string[]>

/**
 * The lookups a branch derivation makes after a start read: the labels and title the start read already gave, and,
 * when that read failed, the labels read as the fallback and a title read only where the branch shape needs one.
 */
export function branchLookupsAfterStart<Title extends AsyncTitleRead, Labels extends AsyncLabelsRead>(
  startRead: { start: { title?: string }; labels?: string[] } | undefined,
  fetchTitle: Title,
  fetchLabels: Labels
): { fetchTitle: Title; fetchLabels: Labels } {
  if (startRead === undefined) return { fetchTitle, fetchLabels }
  const { start, labels } = startRead
  const title = start.title
  return {
    // An answer the start read already holds is given as it stands, so it suits a reader of either kind.
    fetchLabels: labels === undefined ? fetchLabels : ((() => labels) as AsyncLabelsRead as Labels),
    fetchTitle:
      title !== undefined
        ? ((() => title) as AsyncTitleRead as Title)
        : (((n, options) => {
            // A best-effort title read for a branch that needs none is not repeated after a failed start read.
            if (options?.once) throw new Error('the start read failed; no second title read')
            return fetchTitle(n, options)
          }) as AsyncTitleRead as Title)
  }
}

export function fetchIssueLabels(issueNumber: number): string[] {
  const out = sh('gh', ['issue', 'view', String(issueNumber), '--json', 'labels'])
  return (JSON.parse(out) as { labels: { name: string }[] }).labels.map((l) => l.name)
}

/**
 * The reviewer prompt's `OBJECTIVES:` fact is the Issue's objectives, never
 * `fetchFrozenBrief`'s ENTIRE brief text (every section — Context, Technical
 * dependencies, stop conditions, all of it), as the reviewer prompt's own
 * doc comment says. This reads the Issue's `## Objectives` section only,
 * directly off its body (never the frozen brief comment) — the current
 * objectives, nothing else, matching the facts-only contract
 * `renderReviewerDispatchPrompt` keeps by construction: the only prose that
 * reaches a reviewer is the facts it interpolates, and the banned-framing
 * lint it runs reads the driver's own fixed text, never those facts.
 */
/** Pure: the `## Objectives` section text out of a body, or `''` when there is none — unit-testable with no `gh` call. */
export function extractObjectivesSection(body: string): string {
  const lines = body.split('\n')
  const start = lines.findIndex((l) => /^##\s*objectives\s*$/i.test(l.trim()))
  if (start === -1) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^##\s/.test(l))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
}

/**
 * `<!-- vinaya:objectives:v<k> -->` — the marker `issue-objectives.ts`'s
 * `issueObjectivesEditCommand` posts on every edit-audit comment (`MARKER_PREFIX`
 * there). Duplicated here as a literal, not imported, the same way that
 * file's own `HEADING_RE` duplicates `objectives.ts`'s internal heading
 * regex (its own doc comment): the marker string is this module's public
 * surface (the shape every edit comment carries), never the command's
 * internals.
 */
const OBJECTIVES_EDIT_MARKER_RE = new RegExp(`^<!--\\s*${COMMENT_MARKER_PREFIX_PATTERN}:objectives:v(\\d+)\\s*-->$`)

/** Pure: the newest principal-authored `<!-- vinaya:objectives:v<k> -->` comment among `comments` — "newest" by marker index `k`, which `issueObjectivesEditCommand` assigns strictly increasing — or `null` when none exists. */
export function findLatestPrincipalObjectivesEdit(
  comments: readonly MarkerComment[],
  allowlist: readonly string[]
): MarkerComment | null {
  let best: { k: number; comment: MarkerComment } | null = null
  for (const c of comments) {
    if (!isPrincipal(c.author, allowlist as string[])) continue
    const m = OBJECTIVES_EDIT_MARKER_RE.exec((c.body.split('\n')[0] ?? '').trim())
    if (!m) continue
    const k = Number.parseInt(m[1] as string, 10)
    if (best === null || k > best.k) best = { k, comment: c }
  }
  return best?.comment ?? null
}

function parseObjectiveLines(raw: string): Objective[] | null {
  const parsed = objectivesOf(['## Objectives', '', raw].join('\n'))
  return parsed.ok ? parsed.objectives : null
}

export type ObjectivesEditParse = { previous: Objective[]; now: Objective[]; reason: string; version: string }

/**
 * Pure: parses an objectives-edit comment's body (the `Previous:`/`Now:`/
 * `Reason:`/`Version:` shape `issueObjectivesEditCommand` composes) into its
 * post-edit objectives list and the version it recorded — or `null` when the
 * body doesn't have that shape (defensive; every comment this driver ever
 * matches via `findLatestPrincipalObjectivesEdit` was posted by that command,
 * so this should not happen in practice).
 */
export function parseObjectivesEditComment(body: string): ObjectivesEditParse | null {
  const lines = body.split('\n')
  const previousIdx = lines.findIndex((l) => l.trim() === 'Previous:')
  const nowIdx = lines.findIndex((l) => l.trim() === 'Now:')
  const reasonLine = lines.find((l) => l.startsWith('Reason:'))
  const versionLine = lines.find((l) => l.startsWith('Version:'))
  if (previousIdx === -1 || nowIdx === -1 || nowIdx < previousIdx || !reasonLine || !versionLine) return null

  const previousBlock = lines
    .slice(previousIdx + 1, nowIdx)
    .join('\n')
    .trim()
  const nowRest = lines.slice(nowIdx + 1)
  const nowEnd = nowRest.findIndex((l) => l.trim() === '')
  const nowBlock = (nowEnd === -1 ? nowRest : nowRest.slice(0, nowEnd)).join('\n').trim()

  const previous = parseObjectiveLines(previousBlock)
  const now = parseObjectiveLines(nowBlock)
  if (!previous || !now) return null

  return {
    previous,
    now,
    reason: reasonLine.slice('Reason:'.length).trim(),
    version: versionLine.slice('Version:'.length).trim()
  }
}

/** The `Objective[]` diff `parseObjectivesEditComment` recorded, kept alongside the resolved text/version so a mid-round change can name what caused it. */
export type ObjectivesEditSource = { previous: Objective[]; now: Objective[]; reason: string }

export type ObjectivesResolution = {
  /** The `## Objectives` section text (`O<n>. <sentence>` lines, no heading) — same shape `extractObjectivesSection` returns. */
  text: string
  /** `null` exactly when `text` is empty — no `## Objectives` section resolvable from either source. */
  version: string | null
  /** Present only when `text`/`version` came from an objectives-edit comment, not the frozen brief. */
  edit: ObjectivesEditSource | null
  /** The parsed `id`/`text` list `text` resolves to — `[]` exactly when `text` is empty. task 4 threads this through to `buildVerdictFromReview`'s own `checkObjectiveIdCoverage` call, the same coverage rule `review post` already applies. */
  objectives: readonly Objective[]
}

/**
 * O1: the loop's one source of objectives, principal-gated end to end. The
 * newest principal-authored objectives-edit comment wins when one exists —
 * its `Version:` line is the authority (never recomputed here: it was
 * written by `issueObjectivesEditCommand` from the exact post-edit list it
 * had just spliced into the Issue body, the same input the merge gate's own
 * live-body re-read parses, so the two are identical by construction).
 * Otherwise, the principal-authored frozen brief's verbatim copy of the
 * Issue's `## Objectives` section (same trust boundary `fetchFrozenBrief`
 * already enforces), with the version computed from it via the same
 * `objectivesOf`/`objectivesVersion` pair the gate calls. Never the live
 * Issue body directly (Traps to avoid; that same security-review finding).
 *
 * One read of the Issue's comments serves both sources.
 */
export async function resolveIssueObjectives(
  issueNumber: number,
  source: TrackerSource = engineTrackerSource
): Promise<ObjectivesResolution> {
  const comments = await fetchTaskComments(issueNumber, 'resolveIssueObjectives', source)
  const allowlist = principalAllowlist()

  const latestEdit = findLatestPrincipalObjectivesEdit(comments, allowlist)
  if (latestEdit) {
    const parsed = parseObjectivesEditComment(latestEdit.body)
    if (parsed) {
      return {
        text: parsed.now.map((o) => `${o.id}. ${o.text}`).join('\n'),
        version: parsed.version,
        edit: { previous: parsed.previous, now: parsed.now, reason: parsed.reason },
        objectives: parsed.now
      }
    }
  }

  const brief = findPrincipalFrozenBrief(comments, allowlist)
  if (!brief) {
    throw new Error(
      `resolveIssueObjectives: Issue #${issueNumber} carries no principal-authored, frozen \`vinaya:brief:v1\` comment — \`vinaya-task-brief\` must post the brief before this loop can start.`
    )
  }
  const text = extractObjectivesSection(brief.content)
  if (text.length === 0) return { text: '', version: null, edit: null, objectives: [] }
  const parsedObjectives = objectivesOf(['## Objectives', '', text].join('\n'))
  return {
    text,
    version: parsedObjectives.ok ? objectivesVersion(parsedObjectives.objectives) : null,
    edit: null,
    objectives: parsedObjectives.ok ? parsedObjectives.objectives : []
  }
}

/**
 * O3: reconstructs the `task_objectives_edit` input an
 * edit-audit comment records, from the `previous`/`now` lists
 * `parseObjectivesEditComment` already parsed — add, drop or replace,
 * matching the library's edit operations. Used only to name, in a pause detail, the tool call
 * that superseded a round's dispatch-time objectives — never executed.
 */
export function describeObjectivesEdit(issueNumber: number, edit: ObjectivesEditSource): string {
  const { previous, now, reason } = edit
  const call = (input: Record<string, unknown>) =>
    `task_objectives_edit ${JSON.stringify({ issue: issueNumber, ...input, reason })}`
  const sameThrough = (n: number) =>
    previous.slice(0, n).every((o, i) => o.id === now[i]?.id && o.text === now[i]?.text)

  if (now.length === previous.length + 1 && sameThrough(previous.length)) {
    const added = now[now.length - 1] as Objective
    return call({ op: 'add', sentence: added.text })
  }
  if (now.length === previous.length - 1) {
    const missing = previous.find((p) => !now.some((n) => n.id === p.id))
    if (missing && now.every((n, i) => n.id === previous.filter((p) => p.id !== missing.id)[i]?.id)) {
      return call({ op: 'drop', id: missing.id })
    }
  }
  if (now.length === previous.length) {
    const changed = now.find((n, i) => previous[i]?.id === n.id && previous[i]?.text !== n.text)
    if (changed && now.every((n, i) => n.id === previous[i]?.id)) {
      return call({ op: 'replace', id: changed.id, sentence: changed.text })
    }
  }
  return `${call({})} — could not reconstruct the operation from the edit comment's Previous:/Now: diff`
}

const ISSUE_TITLE_SHAPE = /^\[([^\]]+)\]\s+(\d+)\s+[—-]/

/**
 * `task/<tranche>/<n>`, derived from the Issue's own `[<tranche>] <n> — …`
 * title — never guessed or configured separately. The LABEL decides which
 * shape applies, never the title: an Issue with no
 * `vinaya/tranche:*` label is a backlog Issue and derives `task/issue-<n>`
 * regardless of what its title happens to look like — a backlog Issue
 * titled coincidentally (or by copy-paste) like a tranche task's must never
 * be mistaken for one and polled on the wrong branch (found live: exactly
 * this shape of title on an unlabeled Issue). Only once the label is present
 * does the title's own shape matter: it must match, or this is a real defect
 * (a malformed tranche-task title on a labeled Issue), not a backlog Issue,
 * and still throws.
 */
export function developerBranchFor(
  issueNumber: number,
  fetchTitle: IssueTitleRead = fetchIssueTitle,
  fetchLabels: (n: number) => string[] = fetchIssueLabels
): string {
  return developerBranchAndTitleFor(issueNumber, fetchTitle, fetchLabels).branch
}

/**
 * The task Issue's title, or `undefined` when the read fails or gives an empty
 * title — for a loop start whose branch needs no title, so a title the Log
 * only records can never refuse the start. One attempt, no retry backoff: a
 * read that fails costs one call and records no title.
 */
export function issueTitleOrNone(
  issueNumber: number,
  fetchTitle: IssueTitleRead = fetchIssueTitle
): string | undefined {
  try {
    const title = fetchTitle(issueNumber, { once: true })
    return typeof title === 'string' && title.length > 0 ? title : undefined
  } catch {
    return undefined
  }
}

/**
 * `developerBranchFor`, also returning the task Issue's title — the one title
 * read a driver makes at loop start, so the loop records it in `loop_started`
 * without a second forge read. A tranche task's title is the one the branch
 * derivation reads; a backlog task's branch needs none, so its title is read
 * once here, and a read that fails leaves `title` absent rather than refusing.
 */
export function developerBranchAndTitleFor(
  issueNumber: number,
  fetchTitle: IssueTitleRead = fetchIssueTitle,
  fetchLabels: (n: number) => string[] = fetchIssueLabels
): { branch: string; title?: string } {
  const labels = fetchLabels(issueNumber)
  if (!hasLabel('tranche', labels)) {
    const title = issueTitleOrNone(issueNumber, fetchTitle)
    return { branch: issueBranchName(issueNumber), ...(title === undefined ? {} : { title }) }
  }
  return trancheBranchOf(issueNumber, fetchTitle(issueNumber))
}

function trancheBranchOf(issueNumber: number, title: string): { branch: string; title: string } {
  const m = ISSUE_TITLE_SHAPE.exec(title)
  if (m) return { branch: `task/${m[1]}/${m[2]}`, title }
  throw new Error(
    `developerBranchFor: Issue #${issueNumber}'s title \`${title}\` does not match the \`[<tranche>] <n> — …\` shape, but it carries a vinaya/tranche:* label — cannot derive the developer's branch.`
  )
}

/** `developerBranchAndTitleFor` with reads that answer later: the Engine's own start. */
export async function readDeveloperBranchAndTitle(
  issueNumber: number,
  fetchTitle: AsyncTitleRead = readTaskTitle,
  fetchLabels: AsyncLabelsRead = readTaskLabels
): Promise<{ branch: string; title?: string }> {
  const labels = await fetchLabels(issueNumber)
  if (hasLabel('tranche', labels)) return trancheBranchOf(issueNumber, await fetchTitle(issueNumber))
  let title: string | undefined
  try {
    const read = await fetchTitle(issueNumber, { once: true })
    if (typeof read === 'string' && read.length > 0) title = read
  } catch {}
  return { branch: issueBranchName(issueNumber), ...(title === undefined ? {} : { title }) }
}

/**
 * `git` for a step that creates, resets or catches up a task's worktree: no hook of that worktree runs, whether it is
 * committed, changed or untracked.
 */
function worktreeGit(args: string[]): string {
  return sh('git', ['-c', 'core.hooksPath=/dev/null', ...args])
}

/** The line that keeps the task worktrees out of git; the leading slash leaves a deeper folder of that name visible. */
const WORKTREES_IGNORE_RULE = '/.worktrees/'

/**
 * Makes git ignore the folder that holds the task worktrees, through the repository's own `info/exclude`, which every
 * linked worktree shares and no commit carries. A folder git already ignores gets no line. The line is appended, never
 * written over the file. A failure is logged and never stops the run.
 */
function ignoreWorktreesFolder(): void {
  try {
    try {
      // A path inside the folder: a rule ending in a slash matches only a folder, which may not exist yet.
      sh('git', ['check-ignore', '--quiet', '--no-index', '.worktrees/probe'])
      return
    } catch {
      // Not ignored, or git could not say: the file itself is read below.
    }
    const excludePath = resolve(sh('git', ['rev-parse', '--git-path', 'info/exclude']).trim())
    mkdirSync(dirname(excludePath), { recursive: true })
    const current = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : ''
    if (current.split(/\r?\n/).includes(WORKTREES_IGNORE_RULE)) return
    const lineEnd = current === '' || current.endsWith('\n') ? '' : '\n'
    appendFileSync(excludePath, `${lineEnd}${WORKTREES_IGNORE_RULE}\n`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`vinaya dev-review-loop: git could not be told to ignore .worktrees/: ${message}`)
  }
}

/**
 * O1: creates the task's own worktree at `.worktrees/<branch>`, on `<branch>`,
 * cut from `origin/main`'s tip — the loop's round-1 fresh-dispatch path calls
 * it once, before the first Developer dispatch, so the brief's own Step 0 can
 * simply ENTER the worktree rather than create it (`brief-render.ts`). Reuses
 * an existing worktree rather than recreating it (Traps to avoid). When the
 * caller found the branch carrying no commits beyond the default branch
 * (`branchHasTaskCommits: false`), that worktree and its remote branch are
 * moved to the default branch's current tip together
 * (`resetEmptyTaskWorktree`); otherwise the worktree is left as it is and only
 * reconciled with its remote branch.
 *
 * Then creates the remote branch with a commit-free REF push —
 * `origin/main:refs/heads/<branch>`, `--no-verify` — never `git -C
 * <worktree> push -u origin HEAD` (Principal ruling 1): a freshly created
 * worktree carries no `apps/cli/dist`, which the managed pre-push hook's own
 * dispatch-readiness/typecheck/test gate requires, so that push failed
 * outright on the Principal's own Mac. The ref push moves no commits (the
 * ref already equals `origin/main`) and `--no-verify` is safe precisely
 * because of that — there is no task-branch content yet for the gate to
 * judge; the Developer's own first later push still runs it for real.
 * `git branch -u` then sets the worktree's own upstream, so GitHub shows the
 * task in flight from its first minute rather than only after the
 * Developer's own first later push. Never force-pushed.
 *
 * Throws on any git failure (worktree creation, ref push, or upstream set);
 * the one caller catches it, logs, and continues — a failed push here is
 * never fatal, since the Developer's own first push creates the same branch
 * later; a failed worktree creation surfaces instead at the Developer's own
 * Step 0, which can no longer silently fall back to creating one itself.
 * Paired with `developerBranchFor` above — that names the branch, this is
 * what first makes the worktree and the remote branch exist.
 */
export function createTaskWorktree(branch: string, opts: { branchHasTaskCommits?: boolean } = {}): void {
  const worktreeDir = join('.worktrees', branch)
  const worktreeExisted = existsSync(worktreeDir)
  ignoreWorktreesFolder()
  // A branch already on origin is resumed at its pushed head, never replaced; a failed
  // remote read throws here, before anything is created or pushed.
  const remoteBranchExisted = !worktreeExisted && sh('git', ['ls-remote', '--heads', 'origin', branch]).trim() !== ''
  if (remoteBranchExisted) {
    createTaskWorktreeFromRemote(branch)
  } else if (!worktreeExisted) {
    worktreeGit(['worktree', 'add', worktreeDir, '-b', branch, '--no-track', 'origin/main'])
  }
  // Shared repository config: tasks started together contend for its lock, so a held lock is waited out.
  if (configValue('push.autoSetupRemote') !== 'true')
    retryOnConfigLock(() => sh('git', ['config', 'push.autoSetupRemote', 'true']))
  if (remoteBranchExisted) {
    // Fast-forward only: a branch with no task commits catches up to the default branch.
    if (opts.branchHasTaskCommits === false) resetEmptyTaskWorktree(branch, worktreeDir)
  } else if (!worktreeExisted) {
    worktreeGit(['push', '--no-verify', 'origin', `origin/main:refs/heads/${branch}`])
  } else if (opts.branchHasTaskCommits !== false || !resetEmptyTaskWorktree(branch, worktreeDir)) {
    reconcileExistingTaskWorktree(branch, worktreeDir)
  }
  retryOnConfigLock(() => worktreeGit(['-C', worktreeDir, 'branch', '-u', `origin/${branch}`]))
}

/** One repository config value, or null when it is unset. */
function configValue(key: string): string | null {
  try {
    return sh('git', ['config', '--get', key]).trim()
  } catch {
    return null
  }
}

const CONFIG_LOCK_ATTEMPTS = 5
const CONFIG_LOCK_RETRY_MS = 500

/** A config lock last changed longer ago than this is a killed run's leftover, far above any real config write. */
export const CONFIG_LOCK_STALE_MS = 10 * 60 * 1000

/** Where `retryOnConfigLock` finds the lock file, reads the clock and records a removal. */
export interface ConfigLockEnv {
  /** The repository's own config lock file. */
  lockPath: () => string
  /** This machine's clock, in milliseconds. */
  now: () => number
  /** Records one line in the Log. */
  log: (line: string) => void
}

const defaultConfigLockEnv: ConfigLockEnv = {
  lockPath: () => join(resolve(sh('git', ['rev-parse', '--git-common-dir']).trim()), 'config.lock'),
  now: () => Date.now(),
  log: (line) => console.error(`vinaya dev-review-loop: ${line}`)
}

/**
 * Runs a git config write, retrying while another process holds the repository config's lock.
 * When every retry still finds the lock and the lock file was last changed longer ago than
 * `CONFIG_LOCK_STALE_MS` (its own modification time against this machine's clock), the lock is
 * a killed run's leftover: it is removed once, one Log line names it and its age, and the write
 * is made once more. A younger lock is never removed.
 */
export function retryOnConfigLock<T>(
  write: () => T,
  sleep: (ms: number) => void = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  env: ConfigLockEnv = defaultConfigLockEnv
): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return write()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/could not lock config file/.test(message)) throw error
      if (attempt < CONFIG_LOCK_ATTEMPTS) {
        sleep(CONFIG_LOCK_RETRY_MS)
        continue
      }
      if (!removeStaleConfigLock(env)) throw error
      return write()
    }
  }
}

/** Removes the config lock when it is older than the stale age; true when it was removed. */
function removeStaleConfigLock(env: ConfigLockEnv): boolean {
  try {
    const lockPath = env.lockPath()
    const ageMs = env.now() - statSync(lockPath).mtimeMs
    if (ageMs <= CONFIG_LOCK_STALE_MS) return false
    rmSync(lockPath)
    env.log(`removed stale git config lock ${lockPath}, last changed ${Math.round(ageMs / 60000)} minutes ago`)
    return true
  } catch {
    return false
  }
}

/**
 * Creates the task's worktree at `.worktrees/<branch>` from the branch already
 * pushed to `origin`, at its pushed head — the continuation of a task whose
 * worktree lives on another machine. The branch is fetched, never reset,
 * rebased or pushed: a new local branch tracks `origin/<branch>`, and a local
 * branch that already exists is reused only when its head equals the remote
 * head, otherwise this throws naming both heads. A worktree that already exists
 * is left untouched. Throws on any git failure.
 */
export function createTaskWorktreeFromRemote(branch: string): void {
  const worktreeDir = join('.worktrees', branch)
  ignoreWorktreesFolder()
  if (existsSync(worktreeDir)) return
  worktreeGit([
    'fetch',
    '--quiet',
    '--no-recurse-submodules',
    'origin',
    `+refs/heads/${branch}:refs/remotes/origin/${branch}`
  ])
  const remoteHead = sh('git', ['rev-parse', `refs/remotes/origin/${branch}`]).trim()
  let localHead: string | null = null
  try {
    localHead = sh('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).trim() || null
  } catch {
    localHead = null
  }
  if (localHead === null) {
    worktreeGit(['worktree', 'add', '--track', '-b', branch, worktreeDir, `origin/${branch}`])
    return
  }
  if (localHead !== remoteHead) {
    throw new Error(
      `local branch ${branch} is at ${localHead} but origin/${branch} is at ${remoteHead}; reconcile them, then resume`
    )
  }
  worktreeGit(['worktree', 'add', worktreeDir, branch])
  retryOnConfigLock(() => worktreeGit(['-C', worktreeDir, 'branch', '-u', `origin/${branch}`]))
}

/** The start found a remote task branch its existing worktree cannot fast-forward to. */
export class TaskWorktreeDivergedError extends Error {
  constructor(
    readonly branch: string,
    readonly worktreeHead: string,
    readonly remoteHead: string
  ) {
    super(
      `task branch ${branch} on origin is at ${remoteHead}, which the existing worktree at ${worktreeHead} cannot fast-forward to`
    )
    this.name = 'TaskWorktreeDivergedError'
  }
}

/**
 * An existing worktree on a branch with no task commits is moved to the
 * default branch's freshly fetched tip, and the remote branch with it, so a
 * worktree a previous run left at an older tip never serves stale files to the
 * first turn. Both moves are fast-forwards — the worktree head and the remote
 * branch sit at or behind the tip — so nothing is discarded. `false`, moving
 * nothing, when the worktree's own head is not contained in the tip (local
 * commits no push carried) or its uncommitted changes block the fast-forward;
 * the caller then reconciles the worktree as it is.
 */
function resetEmptyTaskWorktree(branch: string, worktreeDir: string): boolean {
  worktreeGit(['-C', worktreeDir, 'fetch', '--quiet', '--no-recurse-submodules', 'origin', 'main'])
  const tip = sh('git', ['-C', worktreeDir, 'rev-parse', 'origin/main']).trim()
  const head = sh('git', ['-C', worktreeDir, 'rev-parse', 'HEAD']).trim()
  if (head !== tip) {
    try {
      sh('git', ['-C', worktreeDir, 'merge-base', '--is-ancestor', head, tip])
      worktreeGit(['-C', worktreeDir, 'merge', '--ff-only', '--quiet', tip])
    } catch {
      return false
    }
  }
  worktreeGit(['-C', worktreeDir, 'push', '--no-verify', 'origin', `${tip}:refs/heads/${branch}`])
  return true
}

/**
 * An existing worktree is reconciled with the remote task branch, never
 * overwritten: a missing remote branch is created at the worktree's own head, an
 * existing one is left where it is, and the worktree fast-forwards to it. A
 * remote tip the worktree cannot fast-forward to throws
 * `TaskWorktreeDivergedError`; the worktree's uncommitted work is never touched.
 */
function reconcileExistingTaskWorktree(branch: string, worktreeDir: string): void {
  const remoteListing = sh('git', ['ls-remote', '--heads', 'origin', branch]).trim()
  if (remoteListing === '') {
    worktreeGit(['-C', worktreeDir, 'push', '--no-verify', 'origin', `HEAD:refs/heads/${branch}`])
    return
  }
  worktreeGit(['-C', worktreeDir, 'fetch', '--quiet', '--no-recurse-submodules', 'origin', branch])
  const worktreeHead = sh('git', ['-C', worktreeDir, 'rev-parse', 'HEAD']).trim()
  const remoteHead = sh('git', ['-C', worktreeDir, 'rev-parse', `origin/${branch}`]).trim()
  try {
    worktreeGit(['-C', worktreeDir, 'merge', '--ff-only', `origin/${branch}`])
  } catch {
    // A remote branch the worktree is already ahead of needs no fast-forward.
    try {
      sh('git', ['-C', worktreeDir, 'merge-base', '--is-ancestor', remoteHead, worktreeHead])
    } catch {
      throw new TaskWorktreeDivergedError(branch, worktreeHead, remoteHead)
    }
  }
}

export type DispatchReadinessCheckResult = { ready: boolean; output: string }

function gateRunOutput(err: unknown): string {
  const stdout =
    typeof err === 'object' && err !== null && 'stdout' in err ? String((err as { stdout?: unknown }).stdout ?? '') : ''
  const stderr =
    typeof err === 'object' && err !== null && 'stderr' in err ? String((err as { stderr?: unknown }).stderr ?? '') : ''
  const combined = `${stdout}${stderr}`.trim()
  return combined.length > 0 ? combined : err instanceof Error ? err.message : String(err)
}

/**
 * Runs the task's dispatch-readiness gate from the driver's own unsandboxed
 * process, before the Developer's turn ever starts — never inside the
 * Developer's own sandbox, where a `gh` call either script makes (spawned by
 * a `bun` process, never typed directly, so `CLAUDE_SANDBOX_EXCLUDED_COMMANDS`'s
 * plain-`gh *` escape hatch never covers it) hits the denied forge-token file
 * (`isolation.md` §4a; found live, CI, Linux: `gh issue list --repo … --label
 * vinaya/tranche:…` and `gh-issue-view` both exit 1 under Claude's sandbox).
 * Runs both the portable `check-dispatch-readiness` bin and this repository's
 * own unabridged `verify-dispatch.ts` derivation (closing the shipped check's
 * prior-tranche-archival parity gap, `roles/developer.md`'s own "Known gap"
 * line) against the SAME `<tranche> <n>`/`--issue <n>` identity
 * `parseTaskBranchIdentity` reads off `branch` — the one parser every other
 * branch-keyed check in this repo already shares, never a second regex.
 *
 * `ready` is `false` the moment either command exits non-zero; `output`
 * concatenates both commands' own stdout+stderr, unredacted — staged to a
 * file only the driver and the Developer's own (already read-anywhere-but-
 * named-credentials) sandbox ever see, never posted to the forge. `runGate`
 * is `sh('bun', [script, ...args])` for a real run, injectable so a test can
 * assert the pass/fail/output composition without a live forge or `bun`.
 */
export function checkTaskDispatchReadiness(
  branch: string,
  runGate: (script: string, args: readonly string[]) => string = (script, args) => sh('bun', [script, ...args]),
  localGate: () => EnforcementControl = () =>
    repairLocalGateControl(process.cwd(), (change) => {
      const identity = parseTaskBranchIdentity(branch)
      const task = Number(process.env.VINAYA_TASK ?? (identity?.kind === 'issue' ? identity.issueNumber : Number.NaN))
      if (Number.isSafeInteger(task) && task > 0)
        appendDriverLine(loopLogPathFor(null, task), hookRoutingRepairLine(change))
    }).control,
  resolveStep: (step: GateStep) => string | null = (step) => resolveGateStep(step)
): DispatchReadinessCheckResult {
  const identity = parseTaskBranchIdentity(branch)
  if (identity === null) {
    return {
      ready: false,
      output: `branch '${branch}' matches neither task/<tranche>/<n> nor task/issue-<n> — cannot resolve this task's dispatch-readiness gate.`
    }
  }
  const gateArgs =
    identity.kind === 'tranche' ? [identity.tranche, identity.taskId] : ['--issue', String(identity.issueNumber)]
  const sections: string[] = []
  let ready = true
  const run = (step: GateStep, extraArgs: readonly string[] = []): void => {
    const script = resolveStep(step)
    if (script === null) {
      ready = false
      sections.push(
        `gate step '${step}' is missing — the installed @attalabs/vinaya package is incomplete; reinstall it before dispatching.`
      )
      return
    }
    const args = [...gateArgs, ...extraArgs]
    const label = `$ bun ${script} ${args.join(' ')}`
    try {
      sections.push(`${label}\n${runGate(script, args)}`.trim())
    } catch (err) {
      ready = false
      sections.push(`${label}\n${gateRunOutput(err)}`.trim())
    }
  }
  run('check-dispatch-readiness')
  // `--existing-work`: the driver created this worktree itself and runs this
  // gate before every Developer turn, so from the second turn on the branch
  // always carries commits ahead of main — expected work, never a leftover.
  run('verify-dispatch', ['--existing-work'])
  // The repository's local gate: local and cheap, no forge call. The same
  // predicate the doctor's ring-0 verdict reads, so the two cannot disagree.
  const controls = enforcementControlsActive([localGate()])
  if (!controls.active) ready = false
  sections.push(
    `enforcement controls\n${controls.active ? 'all required controls are active' : describeInactiveControls(controls)}`
  )
  return { ready, output: sections.join('\n\n') }
}

type PrRef = { number: number; branch: string }

/** One open pull request as `gh pr list --json number,headRefName,isCrossRepository,isDraft` reports it. */
export type OpenPrListing = {
  number: number
  headRefName: string
  isCrossRepository?: boolean
  baseRefName?: string
  isDraft?: boolean
}

/**
 * The task's own open pull request among `list`: its head is `branch` AND
 * lives in this repository. A fork can open a pull request from a head ref of
 * the same name — task branch names are predictable (`task/issue-<n>`) — and
 * matching on the name alone would let the loop attach to it, or bind a
 * paused task to it and resume unattended on someone else's diff. Real `gh`
 * always reports `isCrossRepository` once it is asked for; only an explicit
 * `true` is refused, so a listing that predates the field still reads as it
 * did.
 *
 * A draft is never returned: its task is still in review, so every caller acts
 * as for a task with no pull request yet. As above, only an explicit `true` is
 * a draft.
 */
export function ownRepoPrForBranch(list: readonly OpenPrListing[], branch: string, baseBranch?: string): PrRef | null {
  const found = list.find(
    (p) =>
      p.headRefName === branch &&
      p.isCrossRepository !== true &&
      p.isDraft !== true &&
      (baseBranch === undefined || p.baseRefName === baseBranch)
  )
  return found ? { number: found.number, branch } : null
}

/** `null` when no open PR from this repository carries `branch` as its head yet — polled, never treated as a final answer on one read. */
/**
 * `findOpenPrForBranch`, but a failed forge call throws with its own message instead of reading as "none open":
 * `null` means the forge answered and listed no open pull request for `branch`.
 */
export function findOpenPrForBranchStrict(branch: string, baseBranch?: string): PrRef | null {
  const out = sh('gh', [
    'pr',
    'list',
    '--head',
    branch,
    '--state',
    'open',
    '--json',
    'number,headRefName,isCrossRepository,baseRefName,isDraft'
  ])
  return ownRepoPrForBranch(JSON.parse(out) as OpenPrListing[], branch, baseBranch)
}

/**
 * The task's own open draft among `list`: the one search that returns a draft, and only a draft of this repository.
 */
export function ownRepoDraftForBranch(list: readonly OpenPrListing[], branch: string): PrRef | null {
  const found = list.find((p) => p.headRefName === branch && p.isCrossRepository !== true && p.isDraft === true)
  return found ? { number: found.number, branch } : null
}

/** The open draft of `branch` as the forge lists it; `null` when it lists none. A failed forge call throws. */
export function findOpenDraftPrForBranch(branch: string): PrRef | null {
  const out = sh('gh', [
    'pr',
    'list',
    '--head',
    branch,
    '--state',
    'open',
    '--json',
    'number,headRefName,isCrossRepository,isDraft'
  ])
  return ownRepoDraftForBranch(JSON.parse(out) as OpenPrListing[], branch)
}

/**
 * The open pull request on `branch` that a cancel may bind a pause to: from this repository and based on the default
 * branch, as the remote reports it. A failed read — of the default branch or of the listing — throws instead of
 * reading as "none open".
 */
export function findOpenDefaultBranchPrForBranch(branch: string): PrRef | null {
  return findOpenPrForBranchStrict(branch, resolveParentBranch())
}

export function findOpenPrForBranch(branch: string): PrRef | null {
  try {
    const out = sh('gh', [
      'pr',
      'list',
      '--head',
      branch,
      '--state',
      'open',
      '--json',
      'number,headRefName,isCrossRepository,isDraft'
    ])
    return ownRepoPrForBranch(JSON.parse(out) as OpenPrListing[], branch)
  } catch {
    return null
  }
}

export function withPromptFile<T>(prompt: string, fn: (promptFile: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-dev-review-loop-prompt-'))
  const promptFile = join(dir, 'prompt.md')
  writeFileSync(promptFile, prompt, 'utf8')
  try {
    return fn(promptFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// --- developer role doctrine, prepended to a fresh dispatch -------------------

/**
 * O1: the two `## …` sections of the developer role's REFERENCE document that
 * the Principal ruled are the developer's checklist — honoured on every fresh
 * (non-resumed) developer session. Unlike the reviewer's `## What you check`,
 * these live in `roles/developer/reference.md`, not in the role file the role
 * plan resolves (`roles/developer.md`), so `resolveDeveloperDoctrineText` reads
 * that reference document for the core role; an override carries them inline.
 */
export const DEVELOPER_CHECKLIST_HEADINGS = ['Stop conditions', 'Verification before reporting done'] as const

/**
 * Pure: the body of a `## <heading>` section of `body` — everything up to the
 * next `## ` heading, trimmed — or `''` when the heading is absent. Same shape
 * as `extractObjectivesSection`, but heading-parameterised for the two
 * developer checklist sections.
 */
export function extractDeveloperSection(body: string, heading: string): string {
  const lines = body.split('\n')
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`)
  if (start === -1) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^##\s/.test(l))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
}

/**
 * O1, pure: the developer doctrine a fresh dispatch is prepended — the short
 * version (its trailing `---` rule stripped, exactly as the reviewer injection
 * does) followed by whichever of the two `DEVELOPER_CHECKLIST_HEADINGS`
 * sections `checklistSource` actually carries. A section absent from
 * `checklistSource` is dropped, never fabricated — the same graceful degrade
 * `extractShortVersionAndChecklist` makes for the reviewer; a missing override
 * section is a Planner-level escalation, never an invented one. Returns `null`
 * when there is no short version at all (a body no validated role contract can
 * have — `validateRoleContract` requires that section), so `null` here only
 * ever names an unresolved role.
 */
export function assembleDeveloperDoctrine(shortVersion: string | null, checklistSource: string): string | null {
  if (shortVersion === null) return null
  const short = shortVersion.replace(/\n*-{3,}[ \t]*$/, '').trimEnd()
  if (short.trim().length === 0) return null
  const sections = DEVELOPER_CHECKLIST_HEADINGS.map((heading) => {
    const body = extractDeveloperSection(checklistSource, heading)
    return body.length === 0 ? null : `## ${heading}\n\n${body}`
  }).filter((section): section is string => section !== null)
  return sections.length === 0 ? short : `${short}\n\n${sections.join('\n\n')}`
}

/** The developer role's reference document (logical key `roles/developer/reference.md`, at the source path the doctrine map names) under the resolved doctrine root, or `null` when no bundled doctrine can be found or the file is unreadable — the same install-aware root `resolveDeveloperDoctrineText`'s own `buildRolePlan` resolves the short version through. */
function readDeveloperReferenceDoc(): string | null {
  const root = resolveDoctrineRoot()
  if (root === null) return null
  try {
    return readFileSync(join(root, doctrineSource('roles/developer/reference.md')), 'utf8')
  } catch {
    return null
  }
}

/**
 * O1: the developer's published doctrine — its short version plus its
 * `## Stop conditions` and `## Verification before reporting done` sections —
 * resolved through the SAME override-aware role plan `vinaya check --plan`
 * renders (`buildRolePlan`), so an adopter's `roles.developer` override supplies
 * its own body. The short version is the developer role file's own; the two
 * checklist sections live in the role's REFERENCE document for the core role (a
 * separate file the role plan does not carry) and in the override's own body
 * for an override. Returns `null` when no doctrine can be resolved (no bundled
 * doctrine, or the developer role absent from the plan) — the caller then
 * dispatches with the frozen brief alone, exactly the pre-task behaviour.
 */
export async function resolveDeveloperDoctrineText(): Promise<string | null> {
  const configResult = loadConfigChecked()
  const configFilePath = configResult.ok ? configPath() : configResult.path
  const plan = await buildRolePlan(
    configFilePath ? dirname(configFilePath) : null,
    configResult.ok ? configResult.config?.roles : undefined
  )
  if (!plan.available) return null
  const resolved = plan.resolved.find((entry) => entry.renderId === 'developer')
  if (resolved === undefined) return null
  // Core role: the two checklist sections live in the reference document, not
  // the role file the plan resolves. An override replaces the whole contract,
  // so its own body is the only place its sections can live.
  const checklistSource =
    resolved.state === 'default' ? (readDeveloperReferenceDoc() ?? resolved.contract.body) : resolved.contract.body
  return assembleDeveloperDoctrine(extractShortVersion(resolved.contract.body), checklistSource)
}

/**
 * O1/O2: wraps the resolved developer doctrine in a block prepended, OUTSIDE
 * the frozen brief, to a fresh (non-resumed) developer session. Names the
 * doctrine command — never a repository path an adopter's checkout lacks — for
 * the full reference beyond these two checklist sections. A caller that names no
 * invocation gets the published one, which works in any repository.
 */
export function renderDeveloperDoctrineBlock(
  doctrine: string,
  cliInvocation: string = briefCliInvocation(null, '')
): string {
  return [
    `YOUR ROLE DOCTRINE — the developer role's short version and its checklist (its Stop conditions and its Verification before reporting done), the same doctrine an interactive developer reads. Run \`${cliInvocation} doctrine --role developer --print\` for its full reference. This is your operating instruction; the frozen brief for this task follows it. A session the review loop dispatched gives no receipt (\`ACK: <token>\`): ignore any read-receipt rule in the doctrine below.`,
    doctrine.trim()
  ].join('\n\n')
}

/**
 * Dispatches the developer through `dispatchRole`, with the brief text read
 * from the Issue's frozen `vinaya:brief:v1` comment, waits for the PR the
 * developer opens, then runs rounds by calling `assessRound` with
 * observations read from the forge and from held reviewer outcomes, until
 * a `publish` or `pause` decision.
 */
/** `Closes #(\d+)` off a PR body — the same reference every dispatched PR body already carries (`roles/developer.md`) — the only way `--resume <pr>` can find the task a bare PR number belongs to. */
export function taskFromPrBody(body: string): number | null {
  const m = /Closes #(\d+)/i.exec(body)
  return m ? Number(m[1]) : null
}

export function fetchPrBody(pr: number): string {
  return readThroughEitherBudget(
    `PR #${pr}'s body`,
    {
      viaGraphql: () => {
        const out = sh('gh', ['pr', 'view', String(pr), '--json', 'body'])
        return (JSON.parse(out) as { body: string }).body
      },
      viaRest: () =>
        (JSON.parse(sh('gh', ['api', `repos/{owner}/{repo}/pulls/${pr}`])) as { body?: string | null }).body ?? ''
    },
    'GraphQL'
  )
}

// --- launch recovery (O3) --------------------------------------------------

/**
 * O3: the disposition recovery reaches for a prior launch, BEFORE the loop
 * continues.
 *
 *   - `none`     — no launch record exists (or it is corrupt and continuity is
 *                  not required): nothing to reconcile, dispatch fresh.
 *   - `live`     — a prior launch's own child process is still alive on this
 *                  host: it is still running, so the caller must NOT spawn a
 *                  second worker onto the same task — reconcile, never race.
 *   - `finished` — the launch is over and this worker's continuity is not
 *                  required (a reviewer, always dispatched fresh): proceed,
 *                  carrying the normalized outcome for the record.
 *   - `resume`   — the launch is over, this worker's continuity IS required,
 *                  and its exact vendor session is available: resume THAT
 *                  session, never a fresh one.
 *   - `fresh`    — continuity is required, no vendor session was ever
 *                  bound, and the launch has ended (`launchEnded`): no
 *                  session, and no turn state, ever existed to lose —
 *                  dispatch fresh, exactly like `none`, but carrying the
 *                  ended record and its outcome so the caller can narrate
 *                  what it recovered from (`freshDispatchLogLine`).
 *   - `pause`    — continuity is required and either the record is corrupt,
 *                  or no session was bound and the launch's process may
 *                  still be running (an orphan not yet reaped, or no child
 *                  pid on record while its dispatcher is still alive): pause
 *                  explicitly rather than start a second worker beside it.
 */
export type LaunchReconciliation =
  | { kind: 'none' }
  | { kind: 'live'; record: LaunchRecord }
  | { kind: 'finished'; record: LaunchRecord; outcome: NormalizedOutcome }
  | { kind: 'resume'; record: LaunchRecord; resumeId: string; outcome: NormalizedOutcome }
  | { kind: 'fresh'; record: LaunchRecord; outcome: NormalizedOutcome }
  | { kind: 'pause'; reason: 'infrastructure'; detail: string }

export type ReconcileLaunchDeps = {
  /** Is a process with this pid alive on this host? Injected so the pure reconciler stays testable without a real process. */
  isPidAlive: (pid: number) => boolean
  /** This machine's hostname — a launch recorded on a DIFFERENT host can never be probed for liveness here, so it is treated as not-live. */
  hostname: () => string
  /** O3: a live snapshot of `pid`'s current identity (parent pid, start time, command), or `null` when no process answers there at all. Injected so the pure reconciler stays testable without a real process — `classifyChildLiveness` is the pure logic that reads it. */
  getProcessSnapshot: (pid: number) => ProcessSnapshot | null
  /** Terminates an abandoned child by pid — the Engine's reap step (`bin/run-lifecycle.ts`) calls THIS, never `dispatch.ts`'s `terminateChildWithGrace` directly, so the reap step itself has a test seam: a test can inject a spy here and assert the orphan was actually reaped, without sending a real OS signal. */
  terminateChild: (pid: number) => void
  /** This controller's own process id. A launch whose recorded dispatcher is this very process, with no child pid on record, is not still running: the process that would be running it is the one now reconciling it. Injected so the pure reconciler stays testable; compared exactly, never against "some live pid". */
  selfPid: () => number
}

/**
 * O2/O3, pure: is `record.childPid` genuinely still this
 * launch's own child — and, if so, still parented to the driver that
 * spawned it?
 *
 *   - `'not-ours'`   — no process answers at that pid on this host, or one
 *                       does but its own identity (start time and/or
 *                       command, snapshotted the instant `spawn` returned
 *                       it) does not match the record's, OR a field the
 *                       record DID capture can no longer be read back at
 *                       all (a transient `ps` failure is never treated as
 *                       proof of identity):
 *                       a pid the OS has since recycled for an unrelated
 *                       process is never treated as this launch's child,
 *                       and is never touched (O3 — Traps: never rely on a
 *                       pid number alone).
 *   - `'orphaned'`    — the SAME process, confirmed by identity, is still
 *                       alive but no longer parented to the dispatcher that
 *                       spawned it (reparented to init, or that dispatcher
 *                       pid itself no longer answers): abandoned by a
 *                       driver that died without reaching its own shutdown
 *                       path (O1's gap) — ours to reap and take over, never
 *                       returned as `'live'` (O2).
 *   - `'live'`        — the same process, still parented to a dispatcher
 *                       that is itself still alive: a genuinely live
 *                       worker. The duplicate-worker guard's contract is
 *                       unchanged here — this is the one case a second
 *                       worker must still never race.
 */
export function classifyChildLiveness(
  record: LaunchRecord,
  deps: ReconcileLaunchDeps
): 'live' | 'orphaned' | 'not-ours' {
  if (record.childPid === null || record.host !== deps.hostname()) return 'not-ours'
  const snapshot = deps.getProcessSnapshot(record.childPid)
  if (snapshot === null) return 'not-ours'
  // `dispatch.ts`'s `matchesCapturedIdentity` is the ONE identity guard this
  // and the driver's own shutdown path share: a field this record DID capture at spawn
  // time must be re-confirmed now, not silently skipped, when the live
  // snapshot can't read it back — a transient `ps` read failure (a
  // permissions hiccup, a race) is not proof of identity and must never be
  // treated as one. A record that never captured identity at all (every
  // record written before this task) has nothing to re-confirm and falls
  // through to the ppid+liveness check below exactly as before.
  if (!matchesCapturedIdentity(record, snapshot)) return 'not-ours'
  if (snapshot.ppid === record.dispatcherPid && deps.isPidAlive(record.dispatcherPid)) return 'live'
  return 'orphaned'
}

export type ReconcileOpts = {
  /** Whether this worker's continuity is required — the developer's is; a reviewer's is NEVER (a reviewer is always dispatched fresh, never resumed because the developer resumes — Traps to avoid). */
  requireContinuity: boolean
  /** Whether the launch's required artifacts are observable now (its branch/PR exists) — fed to the outcome normalizer so a finished launch is classified truthfully rather than assumed incomplete. Defaults to `false` (unproven → not done). */
  artifactsPresent?: boolean
}

/**
 * The manner-of-death signals a launch record carries, mapped onto the
 * outcome normalizer's input (O2 ↔ O3). The launch record does not persist the
 * raw exit code (the manner-of-death flag is what the parent acts on), so
 * `exitCode` is `null` here — and the normalizer treats it as input only in
 * any case. `postconditionsMet` is folded onto the same coarse
 * `artifactsPresent` signal recovery has: recovery observes whether the work
 * left an artifact, not each declared postcondition separately.
 */
function outcomeSignalsFor(record: LaunchRecord, artifactsPresent: boolean): OutcomeSignals {
  return {
    exitCode: null,
    timedOut: record.failureReason === 'timeout',
    // O1: a driver-terminated child (`'signal'`) is a cancelled
    // attempt, never an infrastructure failure of its own making — the same
    // distinction `'crash'` (the child's own doing) already draws.
    cancelled: record.failureReason === 'signal',
    refused: record.failureReason === 'refused',
    infrastructure: record.failureReason === 'crash',
    artifactsPresent,
    postconditionsMet: artifactsPresent
  }
}

/**
 * Pure: has a launch that is not `'live'` provably ended — is no process of
 * its own left that a fresh session could race?
 *
 *   - A child pid on record is probed by identity (`classifyChildLiveness`):
 *     ended only when no process of this launch answers there
 *     (`'not-ours'`). An `'orphaned'` child is still alive until
 *     the Engine has reaped it, so it has not ended.
 *   - No child pid and a terminal record: the dispatcher reached its own
 *     failure or completion path, so nothing it launched is still running.
 *   - No child pid and a record still `'launched'` (a dispatcher stopped
 *     before it stamped the pid, or a runner that records no child pid at
 *     all): the dispatcher is the only probe left — ended once its pid no
 *     longer answers on this host. A launch recorded on another host can
 *     never be probed here and is read as ended, as `classifyChildLiveness`
 *     already reads it. A dispatcher pid that is this controller's own
 *     (`deps.selfPid()`, on this host) has ended too: that pid always
 *     answers, yet the controller now reconciling the launch is not running
 *     it, so reading it as alive would refuse to replace its own ended
 *     launch as if a second worker ran beside it.
 */
export function launchEnded(record: LaunchRecord, deps: ReconcileLaunchDeps): boolean {
  if (record.childPid !== null) return classifyChildLiveness(record, deps) === 'not-ours'
  if (record.status !== 'launched') return true
  if (record.host !== deps.hostname()) return true
  if (record.dispatcherPid === deps.selfPid()) return true
  return !deps.isPidAlive(record.dispatcherPid)
}

/** The run-log line a `fresh` disposition is narrated with — which attempt ended, how, and why — before a fresh developer session is dispatched. Shared by the dev-review loop and the Engine runner. */
export function freshDispatchLogLine(recon: { record: LaunchRecord; outcome: NormalizedOutcome }): string {
  return (
    `launch_ended_unbound: attempt=${recon.record.attempt} outcome=${recon.outcome.status} ` +
    `reason=${recon.record.failureReason ?? 'none'} — no vendor session was bound; dispatching a fresh developer session`
  )
}

/**
 * Pure (O3): reconcile a prior launch — live, finished, or uncertain — into
 * one disposition, from its parsed record plus injected pid-liveness. Never
 * reads disk or probes a process itself; the Engine's start (`bin/run-lifecycle.ts`) is the
 * disk-and-pid-reading wrapper. See `LaunchReconciliation` for the six
 * dispositions and when each is reached.
 */
export function reconcileLaunch(
  parsed: ParsedLaunch,
  opts: ReconcileOpts,
  deps: ReconcileLaunchDeps
): LaunchReconciliation {
  if (parsed.status === 'absent') return { kind: 'none' }
  if (parsed.status === 'corrupt') {
    // A corrupt record means a launch happened but its identity is unreadable
    // — for a continuity-required worker that is an explicit pause (we cannot
    // safely resume nor safely re-dispatch), never a silent fresh start.
    return opts.requireContinuity
      ? { kind: 'pause', reason: 'infrastructure', detail: `the prior launch record is corrupt (${parsed.reason})` }
      : { kind: 'none' }
  }

  const record = parsed.record
  const artifactsPresent = opts.artifactsPresent ?? false

  // Live: the recorded child is still running, on THIS host, confirmed by
  // identity, and still parented to the dispatcher that spawned it (O2/O3
  // — `classifyChildLiveness`). This is the "crash between spawn and
  // session binding → child found by identity" case: the launch record,
  // written before spawn and stamped with the child pid the instant spawn
  // returned, is what lets recovery find the still-live child rather than
  // spawning a duplicate. An `'orphaned'` child — alive, but reparented to
  // init because its own driver died without reaching its shutdown path —
  // falls through to the SAME finished/resume/pause path below as a `null`
  // childPid always did; the Engine's start reaps it before this
  // function is ever called, so by the time execution reaches here an
  // orphan already reads as gone.
  if (classifyChildLiveness(record, deps) === 'live') {
    return { kind: 'live', record }
  }

  const outcome = normalizeOutcome(outcomeSignalsFor(record, artifactsPresent))

  if (!opts.requireContinuity) return { kind: 'finished', record, outcome }

  // Continuity required (the developer). Resume the EXACT session when one was
  // bound — even from an interrupted attempt, now that the session survives an
  // interruption (O1).
  if (record.resumeId !== null) return { kind: 'resume', record, resumeId: record.resumeId, outcome }
  // No session was ever bound. `dispatchRole` binds it from the vendor
  // stream's first event, before the agent can act, so an unbound launch did
  // no turn work a fresh session could lose or repeat: once its process is
  // gone (a refusal before spawn, a signal before binding, an agent that
  // exited on a sign-in failure) it is dispatched fresh. A launch that ended
  // this way used to block its task forever behind a continuity rule with no
  // continuity to protect.
  // The stop-decision function's row decides it: an ended launch dispatches
  // fresh; any other keeps today's pause.
  const decision = decideStop({ kind: 'unbound_launch', attempt: record.attempt, ended: launchEnded(record, deps) })
  if (decision.type === 'dispatch_fresh') return { kind: 'fresh', record, outcome }
  if (decision.type !== 'pause') throw new Error(`reconcileLaunch: unexpected stop decision '${decision.type}'`)
  return { kind: 'pause', reason: 'infrastructure', detail: decision.detail }
}

/** A developer launch whose continuity is lost — a required session gone, or a prior launch still live (a second worker must never race the first); `pauseCauseOf` names its pause `agent-launch-failed`. */
export class LaunchContinuityLost extends Error {
  constructor(public readonly detail: string) {
    super(`cannot continue the developer's launch: ${detail}`)
    this.name = 'LaunchContinuityLost'
  }
}

/**
 * One stretch of a task's Developer turns on one model: the label it ran as
 * (the requested model, else the agent's name) and the first and last round it
 * dispatched in. The ordered list is the durable record the pull request's
 * `**For:**` line is rendered from.
 */
export type DeveloperModelRun = { model: string; firstRound: number; lastRound: number }

const DEVELOPER_MODELS_FILE = 'developer-models.json'

export function readDeveloperModelRuns(root: string, task: number): DeveloperModelRun[] {
  try {
    const parsed = JSON.parse(
      readFileSync(runPath(root, task, { area: 'task', file: DEVELOPER_MODELS_FILE }), 'utf8')
    ) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (run): run is DeveloperModelRun =>
        typeof run === 'object' &&
        run !== null &&
        typeof (run as DeveloperModelRun).model === 'string' &&
        Number.isInteger((run as DeveloperModelRun).firstRound) &&
        Number.isInteger((run as DeveloperModelRun).lastRound)
    )
  } catch {
    return []
  }
}

/**
 * The value of the pull request body's `**For:**` line naming every model that
 * ran the Developer turns with its rounds, e.g. ``claude-opus (rounds 1–2),
 * codex (round 3 on)``. Every digit sits in a backtick span, the way the body's
 * bare-digit check requires of a `For:` line.
 */
export function renderDeveloperModelsLine(runs: readonly DeveloperModelRun[]): string {
  const tick = (value: string | number): string => `\`${value}\``
  return runs
    .map((run, index) => {
      const isLast = index === runs.length - 1
      const rounds = isLast
        ? `round ${tick(run.firstRound)} on`
        : run.firstRound === run.lastRound
          ? `round ${tick(run.firstRound)}`
          : `rounds ${tick(run.firstRound)}–${tick(run.lastRound)}`
      return `${/\d/.test(run.model) ? tick(run.model) : run.model} (${rounds})`
    })
    .join(', ')
}

/**
 * `body` with the header block's own `**For:**` line replaced by the models
 * line — only a line before the first `##` heading, never the copy of the
 * brief further down. A body with no such line is returned unchanged.
 */
export function withDeveloperModelsLine(body: string, runs: readonly DeveloperModelRun[]): string {
  if (runs.length === 0) return body
  const headingAt = body.search(/^##\s/m)
  const header = headingAt === -1 ? body : body.slice(0, headingAt)
  const forLine = /^\*\*For:\*\*.*$/m
  if (!forLine.test(header)) return body
  return (
    header.replace(forLine, () => `**For:** ${renderDeveloperModelsLine(runs)}`) +
    (headingAt === -1 ? '' : body.slice(headingAt))
  )
}
