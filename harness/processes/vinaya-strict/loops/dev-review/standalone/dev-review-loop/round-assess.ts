/**
 * `dev-review-loop`'s round-assessment-glue concern — the generic wait/detect/route helpers a round uses
 * around `@attalabs/process-vinaya`'s `assessRound` (the ENTIRE policy; this
 * module never re-implements a stop condition or a round-outcome decision):
 * the round marker comment, diff-stat parsing, dispatch/resume escalation,
 * polling, durable-log-line waiting, and completion-event routing. Moved
 * out of `harness/processes/vinaya-strict/loops/dev-review/standalone/dev-review-loop.ts` verbatim; `dev-review-loop.ts`
 * stays the composition root, re-exporting every name below under the same
 * path it always had.
 */

import type {
  Decision,
  DevReviewLoopEventInput,
  LoopState,
  RoundStats
} from '@harness/workflow/tools/dev-review-policy/types'
import { readFileSync } from 'node:fs'
import { CODE_TOKEN_PATTERN, type PauseCause } from '@harness/kernel/log/schema'
import {
  defaultControlStoreDeps,
  readLoopState,
  writeLoopState,
  type LoopBudgets,
  type LoopStateRecord,
  type ParsedRecord,
  type RoundHeadIdentity
} from '@harness/kernel/connectors/checkpoint/control-store/index'

import type { PauseBoundRuling } from '@harness/workflow/tools/task-contract/review-input-manifest'
import type { AgentVendor, DispatchHandle, SandboxProbeRefusal, UsageLimit } from '../../dispatch/dispatch.js'
import { controlStoreRoot } from '@harness/kernel/effects/effects.js'
import { isControlCharacter } from './turn-result.js'
import { COMMENT_MARKER_PREFIX_CURRENT } from '@harness/workflow/tools/legacy-markers'

// --- round marker comment ---------------------------------------------------

/** The round marker itself, `<!-- vinaya:developer:round-<n> -->` — `review-status.ts`'s `parseDeveloperRoundMarker` matches it, or its retired spelling, anywhere in a comment body; posted first by `postMarkedComment` (`dev-review-loop.ts`'s `postDeveloperRoundComment`), the same convention every other driver-posted marked comment in this file already uses. */
export function developerRoundMarker(roundNum: number): string {
  return `<!-- ${COMMENT_MARKER_PREFIX_CURRENT}:developer:round-${roundNum} -->`
}

/** The `Pause-bound ruling:` value every driver-rendered comment carries: `<ruling>|<pause>|<digest>`, or `(none)`. */
export function renderPauseBoundRuling(binding: PauseBoundRuling | null): string {
  return binding ? `${binding.rulingId}|${binding.pauseId}|${binding.contentDigest}` : '(none)'
}

/**
 * The BODY half of the round marker comment the driver posts in the
 * Developer's place — `postMarkedComment` prepends
 * `developerRoundMarker(roundNum)` ahead of this, so the full posted comment
 * reads marker, then `Head: <sha>`, then (only when there is something to
 * cite) a `FINDING_IDS:` line carrying the round's accepted turn results'
 * `addressedFindingIds`, then (only when the Developer reported any) its
 * `reportedChecks` — labelled as the agent's own account, context and never
 * evidence. When the caller passes the frozen manifest's ruling slot, a
 * `Pause-bound ruling:` line follows `Head:`. An empty `findingIds` list — round 1's first review — omits the
 * `FINDING_IDS:` line entirely: there is nothing to cite.
 */
export function renderDeveloperRoundComment(
  head: string,
  findingIds: readonly string[],
  reportedChecks: readonly { command: string; outcome: 'pass' | 'fail' }[] = [],
  pauseBoundRuling?: PauseBoundRuling | null
): string {
  const lines = [`Head: ${head}`]
  // The frozen manifest's ruling slot, recorded before any reviewer runs: the
  // review gate compares each verdict's echo against this line, never against
  // the verdicts themselves (`resolveFrozenPauseBoundRuling`).
  if (pauseBoundRuling !== undefined) lines.push(`Pause-bound ruling: ${renderPauseBoundRuling(pauseBoundRuling)}`)
  if (findingIds.length > 0) lines.push(`FINDING_IDS: ${findingIds.join(',')}`)
  if (reportedChecks.length > 0) {
    lines.push('', 'Checks the Developer reports running (agent-reported context, not evidence):')
    for (const check of reportedChecks) lines.push(`- \`${defangReportedCommand(check.command)}\` — ${check.outcome}`)
  }
  return lines.join('\n')
}

/**
 * A reported command as the driver's comment may carry it. The controller
 * already refuses a command with a newline or control character; this is the
 * second layer, applied to whatever reaches the renderer: every control
 * character becomes a space, so the command stays one line inside its code
 * span; a backtick becomes a quote, so it cannot close that span; an HTML
 * comment opener is escaped, so no `<!-- vinaya:… -->` marker parser can match
 * it; and a `VERDICT:` label is split from its colon, the same defanging
 * forge text gets (`task-tools/pr-facts.ts`), so no verdict extractor reads it.
 */
export function defangReportedCommand(command: string): string {
  return [...command]
    .map((char) => (isControlCharacter(char) ? ' ' : char))
    .join('')
    .replaceAll('`', "'")
    .replaceAll('<!--', '&lt;!--')
    .replace(/VERDICT:/gi, (m) => `${m.slice(0, -1)} :`)
}

export function parseShortstat(stat: string): { filesChanged: number; insertions: number; deletions: number } {
  const m = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(stat)
  if (!m) return { filesChanged: 0, insertions: 0, deletions: 0 }
  return { filesChanged: Number(m[1] ?? 0), insertions: Number(m[2] ?? 0), deletions: Number(m[3] ?? 0) }
}

/** Thrown when a round's resume attempt fails for a vendor whose previous round succeeded — Section 10's own stop-and-escalate, never a fallback to a fresh session. */
export class DevReviewLoopResumeError extends Error {}

/**
 * Thrown when the vendor refuses the dispatch because nobody is signed in
 * — the one dispatch failure that is a credential fact about this host, not
 * a fault of the task, the round, or the worker: no session was ever
 * started, so nothing was lost and there is nothing to diagnose beyond
 * signing in again. The loop pauses on it like any other thrown driver-path
 * failure, but never spends a unit of the infrastructure-retry budget on it
 * (`spendsInfrastructureRetry`), so a host that stays signed out pauses as
 * often as it must without ever forcing a Principal ruling to resume.
 */
export class DispatchSignInRefused extends Error {
  constructor(
    public readonly vendor: AgentVendor,
    subject: string
  ) {
    super(
      `devReviewLoop: ${subject} could not sign in — ${vendor} refused the dispatch (authentication-failed) ` +
        `before any session started, so no work was lost. Sign ${vendor} in on this host; the next run or ` +
        '`--resume` starts a fresh session.'
    )
    this.name = 'DispatchSignInRefused'
  }
}

/**
 * Thrown when the agent's subscription usage limit ended a dispatch: a stop
 * condition with a known cause and, usually, a reset time — never a crash.
 * The loop pauses on it, spends no infrastructure retry, and the watching
 * driver resumes after the reset (`usageLimitPauseDetail`).
 */
export class DispatchUsageLimit extends Error {
  constructor(
    public readonly limit: UsageLimit,
    public readonly subject: string
  ) {
    super(`devReviewLoop: ${subject} stopped — ${limit.agent}'s usage limit was reached: ${limit.message}`)
    this.name = 'DispatchUsageLimit'
  }
}

/**
 * Thrown when the dispatch was refused before the agent started because the
 * agent's own sandbox could not run the probe command on this host — a
 * capability refusal, never a transient: nothing on the host changes by
 * itself, so retrying the round cannot succeed. The loop pauses on it with
 * `sandbox_refused`, addressed to the Operator, whose packet carries the
 * probe's own error and the host remedy; it spends no infrastructure retry,
 * and the watching driver never resumes it by itself.
 */
export class DispatchSandboxRefused extends Error {
  constructor(
    public readonly refusal: SandboxProbeRefusal,
    subject: string
  ) {
    super(
      `devReviewLoop: ${subject} was not started — ${refusal.agent}'s sandbox could not run a probe command on this ` +
        'host, so the dispatch was refused before any session started and no work was lost. Repair the host, then ' +
        `start the task again. The probe's own error: ${refusal.error}`
    )
    this.name = 'DispatchSandboxRefused'
  }
}

/**
 * Does this round-ending error spend a unit of the loop's
 * infrastructure-retry budget? Everything does, except a sign-in refusal,
 * a sandbox capability refusal (its own `sandbox_refused` pause, outside
 * the automatic-recovery set) and a GitHub rate limit (the loop already
 * waited it out in place, or pauses for the reset): that budget bounds how often a task may be resumed past a recoverable
 * hiccup with no genuine round in between, and a host with no credentials
 * never produced a round to bound — counting it would exhaust the budget
 * and demand a Principal ruling for a failure a `claude`/`codex`
 * login fixes. Keyed on the sign-in cause alone, never on "a pause that
 * came through this code path", so every other infrastructure loop keeps
 * its bound. A connection failure to GitHub (`isGitHubConnectionFailure`)
 * spends none either: no retry fixes a host that cannot reach GitHub, and
 * the loop waits for the connection to return instead.
 */
export function spendsInfrastructureRetry(err: unknown): boolean {
  return (
    !(err instanceof DispatchSignInRefused) &&
    !(err instanceof DispatchUsageLimit) &&
    !(err instanceof DispatchSandboxRefused) &&
    !isGitHubRateLimitError(err) &&
    !isGitHubConnectionFailure(err)
  )
}

/**
 * The error codes a request carries when no response came back at all: the
 * name did not resolve, the connection was refused, reset or never opened,
 * or it timed out. Node's own codes, undici's, and Bun's fetch names.
 */
const NO_RESPONSE_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'ConnectionRefused',
  'ConnectionClosed',
  'FailedToOpenSocket'
])

/** What a transport failure's own cause says when no response came back — the tail of a Go `url.Error` (`gh`) or of git's `unable to access` line. */
const NO_RESPONSE_CAUSE =
  /dial tcp|i\/o timeout|connection refused|connection reset|no such host|network is unreachable|TLS handshake timeout|Client\.Timeout exceeded|server misbehaving|^EOF$|could not resolve host|failed to connect|couldn't connect to server|connection timed out|no route to host|operation timed out|resolving timed out/i

const GITHUB_HOST = /github/i

/**
 * The host a single stderr line says the request never reached, read only
 * from the line's own structured cause — `gh`'s DNS report (`error
 * connecting to <host>`), a Go `url.Error` (`<Method> "<url>": <cause>`),
 * git's `fatal: unable to access '<url>': <cause>`, or an SSH remote's
 * `ssh: Could not resolve hostname <host>:` / `ssh: connect to host <host>
 * port <n>: <cause>` — and `null` for any other
 * line, however it is worded.
 */
function unreachedHostOfLine(line: string): string | null {
  const ghDns = /^error connecting to (\S+)$/.exec(line)
  if (ghDns) return ghDns[1] as string
  // An SSH remote: `ssh` names the host it could not resolve or connect to.
  const sshDns = /^ssh: Could not resolve hostname ([^:\s]+):/.exec(line)
  if (sshDns) return sshDns[1] as string
  const sshConnect = /^ssh: connect to host (\S+) port \d+: (.+)$/.exec(line)
  if (sshConnect) return NO_RESPONSE_CAUSE.test((sshConnect[2] as string).trim()) ? (sshConnect[1] as string) : null
  const urlError =
    /^(?:Get|Post|Put|Patch|Delete|Head) "(https?:\/\/[^"]+)": (.+)$/.exec(line) ??
    /^fatal: unable to access '(https?:\/\/[^']+)': (.+)$/.exec(line)
  if (!urlError || !NO_RESPONSE_CAUSE.test((urlError[2] as string).trim())) return null
  try {
    return new URL(urlError[1] as string).hostname
  } catch {
    return null
  }
}

/**
 * A step that kept failing to connect to GitHub while GitHub answered the
 * loop's own reachability check each time — so the host CAN reach GitHub, and
 * the failure is the step's own. It pauses as an ordinary infrastructure
 * failure and spends the budget like one.
 */
export class GitHubKeptAnswering extends Error {
  constructor(original: unknown) {
    super(
      `GitHub answered the reachability check, but this step's request kept failing: ${
        original instanceof Error ? original.message : String(original)
      }`
    )
    this.name = 'GitHubKeptAnswering'
  }
}

/**
 * Is this error a connection failure to GitHub — the host could not reach
 * GitHub at all, so no response came back? Decided from the error's own
 * cause, never from its message as a whole: a system error code on the error
 * or anywhere on its `cause` chain naming a GitHub host, or a captured
 * `gh`/git stderr line whose transport cause says no response arrived. A
 * response GitHub did send — a server error, a malformed body, a refusal —
 * carries none of these, and is not one. `GitHubKeptAnswering` is never one:
 * GitHub answered the loop's reachability check while the step kept failing.
 */
export function isGitHubConnectionFailure(err: unknown): boolean {
  let current: unknown = err
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (current instanceof GitHubKeptAnswering) return false
    const fields = current as {
      code?: unknown
      hostname?: unknown
      host?: unknown
      path?: unknown
      url?: unknown
      stderr?: unknown
    }
    if (typeof fields.code === 'string' && NO_RESPONSE_CODES.has(fields.code)) {
      const where = [fields.hostname, fields.host, fields.path, fields.url].find((v) => typeof v === 'string')
      if (typeof where === 'string' && GITHUB_HOST.test(where)) return true
    }
    // A `gh` failure reaches the loop either as the process error, with its
    // stderr captured, or as `gh()`'s own error, whose message IS that stderr
    // (`pr-report-engine.ts`). Each line is read for its own cause alone.
    const stderr = fields.stderr === undefined ? '' : String(fields.stderr)
    for (const line of `${stderr}\n${current.message}`.split('\n')) {
      const host = unreachedHostOfLine(line.trim())
      if (host !== null && GITHUB_HOST.test(host)) return true
    }
    current = (current as { cause?: unknown }).cause
  }
  return false
}

/** The shapes `gh` and git print for an answered server error: `gh: <text> (HTTP 503)`, `HTTP 503: <text> (<url>)`, `The requested URL returned error: 503`. */
const SERVER_ERROR_LINES = [
  /(?:^|[\s:;])gh: [^\n]*\(HTTP 5\d\d\)(?=\s|$|[.;,—-])/,
  /(?:^|[\s:;])HTTP 5\d\d: [^\n]*\(https?:\/\/[^\s)]+\)/,
  /(?:^|[\s:;])The requested URL returned error: 5\d\d\b/
]

/**
 * Does this text show that the code host was not reached or answered with a server (5xx) status? Read from whole
 * lines in the shapes `gh` and git print and from the connection lines `isGitHubConnectionFailure` knows, each
 * also when a caller put its own words before it on the same line. A sentence that only mentions a status, a
 * rate limit and any other HTTP status are not an outage. `isGitHubConnectionFailure` itself leaves an answered
 * 5xx out on purpose, because it also decides the retries of the batch and the standalone loop.
 */
export function isGitHubOutageText(text: string): boolean {
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (SERVER_ERROR_LINES.some((shape) => shape.test(line))) return true
    const candidates = [line]
    for (const separator of [': ', '; ', ' — ']) {
      let at = line.indexOf(separator)
      while (at >= 0) {
        candidates.push(line.slice(at + separator.length).trim())
        at = line.indexOf(separator, at + 1)
      }
    }
    if (candidates.some((candidate) => isGitHubConnectionFailure(new Error(candidate)))) return true
  }
  return false
}

/**
 * Whether a refused pull request body is only the code host's outage: every error belongs to the group `body-check`
 * (whose message a driver-run check wrote, never the Developer's own words) and its own message shows an outage.
 * Judged on the errors, before they are joined into one text, so a real finding never hides behind an outage.
 */
export function bodyErrorsAreOutage(errors: readonly { group?: string; message: string }[]): boolean {
  return errors.length > 0 && errors.every((e) => e.group === 'body-check' && isGitHubOutageText(e.message))
}

/** The pause detail for a run whose Developer was refused only because the code host did not answer. */
export const FORGE_OUTAGE_PAUSE_DETAIL =
  'GitHub did not answer: the code host could not be reached or answered with a server error. No ruling is needed — the run waits five minutes and continues once it answers'

/** Does this pause detail say the code host did not answer, so the pause waits and resumes with no ruling? */
export function isForgeOutagePauseDetail(detail: string | undefined): boolean {
  return detail?.startsWith('GitHub did not answer:') === true
}

/** Does this pause detail say the pause waits by itself and resumes with no ruling: a rate limit or a code host that did not answer? */
export function isSelfResumingPauseDetail(detail: string | undefined): boolean {
  return isRateLimitPauseDetail(detail) || isForgeOutagePauseDetail(detail)
}

/** How often the loop checks whether GitHub is reachable again while it waits out a connection failure. */
export const GITHUB_REACHABILITY_INTERVAL_MS = 30_000

/** How many times in a row one round re-runs a step that failed to connect while GitHub answered the very first reachability check, before it pauses. */
export const MAX_ANSWERED_CONNECTION_RETRIES = 2

/** The rate-limit wording GitHub's REST and GraphQL APIs use, primary and secondary — nothing that merely mentions GitHub matches. */
const GITHUB_RATE_LIMIT_WORDING = /api rate limit (?:already )?exceeded|secondary rate limit|rate limit exceeded/i

/**
 * Is this error GitHub refusing a read or write because a rate limit — the
 * primary hourly one or a secondary one — is spent? Matches on the
 * rate-limit wording alone, in the error's message or its captured stderr;
 * every other uncaught error keeps the ordinary infrastructure path.
 */
export function isGitHubRateLimitError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err instanceof RateLimitWaitsSpent) return true
  const stderr = (err as { stderr?: unknown }).stderr
  return GITHUB_RATE_LIMIT_WORDING.test(`${err.message}\n${stderr === undefined ? '' : String(stderr)}`)
}

/** How many rate-limit waits in a row, with no round progress between them, the loop makes before it pauses. */
export const MAX_CONSECUTIVE_RATE_LIMIT_WAITS = 2

/** How many times the watching driver resumes one round by itself after a rate-limit pause; past this the pause stays and a plain resume clears it. */
export const MAX_AUTOMATIC_RATE_LIMIT_RESUMES = 2

/** The wait when GitHub reports no reset time (a secondary limit does not): a few minutes. */
export const RATE_LIMIT_FALLBACK_WAIT_MS = 5 * 60 * 1000

/** Slack added past the reported reset, so the first re-read lands after the window has actually rolled over. */
const RATE_LIMIT_RESET_SLACK_MS = 5_000

/**
 * The pause detail for a rate limit the loop will not wait out again, saying
 * what actually happened: how many waits really ran before the pause. It names
 * the cause and what clears it.
 */
export function rateLimitPauseDetail(waitsRun: number, resetEpochSeconds: number | null = null): string {
  const what =
    waitsRun === 0
      ? 'GitHub refused a request at a step the loop cannot safely repeat, so it did not wait'
      : `the loop waited for the limit to reset ${waitsRun === 1 ? 'once' : `${waitsRun} times`} and was still refused`
  const reset = resetEpochSeconds === null ? '' : `; the reset it last read is epoch ${resetEpochSeconds}`
  return `GitHub rate limit: ${what}${reset}. No ruling is needed — a plain resume continues once the limit has reset`
}

/** The Engine records the spent budget and its reset for the post-halt watch. */
export function engineRateLimitPauseDetail(budget: 'GraphQL' | 'REST', resetEpochSeconds: number | null): string {
  const reset =
    resetEpochSeconds === null ? ' and reported no reset' : `; the reset it last read is epoch ${resetEpochSeconds}`
  return `GitHub rate limit: GitHub refused a ${budget} request${reset}. The driver waits and resumes without a ruling`
}

/** Does this pause detail say the pause is a GitHub rate limit, so its comment must not ask for a ruling? */
export function isRateLimitPauseDetail(detail: string | undefined): boolean {
  return detail?.startsWith('GitHub rate limit:') === true
}

/** The reset (epoch seconds) a rate-limit pause detail recorded, or `null` when it recorded none — what the watching driver sleeps to before it resumes. */
export function rateLimitResetFromDetail(detail: string | undefined): number | null {
  if (!isRateLimitPauseDetail(detail)) return null
  const m = /^GitHub rate limit: [^.]*?; the reset it last read is epoch (\d+)\./.exec(detail ?? '')
  return m ? Number(m[1]) : null
}

/**
 * The line every CI job's failure-only budget step prints: the job token's
 * own REST (`core`) and GraphQL budgets, read through `gh api rate_limit`
 * (which spends neither), and which one is spent. Its wording never matches
 * `GITHUB_RATE_LIMIT_WORDING`, so the marker alone never makes a failure
 * read as a rate limit — only its `exhausted=` value does. Matched anywhere
 * in a line: a job log prefixes each line with a timestamp, and the step's
 * own echoed script never carries digits where this pattern needs them.
 */
const BUDGET_MARKER =
  /vinaya-budget: exhausted=(core|graphql|none) core_remaining=(\d+) core_reset=(\d+) graphql_remaining=(\d+) graphql_reset=(\d+)/g

/** One job's own token budgets, as its failure-only budget step printed them. */
export type BudgetMarker = {
  exhausted: 'core' | 'graphql' | 'none'
  core: { remaining: number; reset: number }
  graphql: { remaining: number; reset: number }
}

/** The last budget marker line in a job's log tail, or `null` when the tail carries none (the step did not run, or its line scrolled out). */
export function parseBudgetMarker(logTail: string | null): BudgetMarker | null {
  if (logTail === null) return null
  let last: RegExpExecArray | null = null
  for (const m of logTail.matchAll(BUDGET_MARKER)) last = m
  if (last === null) return null
  return {
    exhausted: last[1] as BudgetMarker['exhausted'],
    core: { remaining: Number(last[2]), reset: Number(last[3]) },
    graphql: { remaining: Number(last[4]), reset: Number(last[5]) }
  }
}

/**
 * The line an aggregate job prints when a job it `needs` did not succeed — its
 * only failure is that upstream result. Matched with the result word itself,
 * so the job log's echo of the step's own script (`$result`) never counts.
 */
const UPSTREAM_NEEDS_MARKER = /vinaya-needs: a required job ended [a-z_]+/

/** The GraphQL API's own rate-limit wording, as `gh` prints it — names which budget a refusal spent. */
const GRAPHQL_RATE_LIMIT_LINE = 'GraphQL: API rate limit'

/** Did this failed job fail on a GitHub rate limit: its log tail carries the rate-limit wording, or its budget marker names a spent budget? */
export function isRateLimitedJobLog(logTail: string | null): boolean {
  if (logTail === null) return false
  if (GITHUB_RATE_LIMIT_WORDING.test(logTail)) return true
  return (parseBudgetMarker(logTail)?.exhausted ?? 'none') !== 'none'
}

/**
 * The reset (epoch seconds) a rate-limited job's own marker names: the
 * GraphQL budget's when the tail carries GraphQL's rate-limit line, otherwise
 * the budget the marker says is spent. `null` when the tail has no marker or
 * names no spent budget — the caller then waits the fixed fallback, never the
 * loop host's own reset (a different token, with a different reset).
 */
export function jobRateLimitReset(logTail: string | null): number | null {
  const marker = parseBudgetMarker(logTail)
  if (marker === null) return null
  if (logTail?.includes(GRAPHQL_RATE_LIMIT_LINE)) return marker.graphql.reset
  if (marker.exhausted === 'none') return null
  return marker[marker.exhausted].reset
}

/**
 * A red gate that is a rate limit and nothing else: every failed job in it is
 * rate-limited (`isRateLimitedJobLog`), or is an aggregate job whose only
 * failure is an upstream `needs` result, and at least one is rate-limited. A
 * failed workflow-run entry is no job and has no log, so the jobs it holds
 * cover it. Returns the reset to wait for — the latest any rate-limited job's
 * marker names, `null` when none names one — or `null` itself when the red
 * holds any other failure, which then goes to the Developer as it stands.
 */
export function assessRateLimitedRed(
  failureLogs: readonly { logTail: string | null }[]
): { resetEpochSeconds: number | null } | null {
  let limited = 0
  let reset: number | null = null
  for (const log of failureLogs) {
    if (isRateLimitedJobLog(log.logTail)) {
      limited += 1
      const jobReset = jobRateLimitReset(log.logTail)
      if (jobReset !== null && (reset === null || jobReset > reset)) reset = jobReset
      continue
    }
    if (log.logTail !== null && UPSTREAM_NEEDS_MARKER.test(log.logTail)) continue
    return null
  }
  return limited > 0 ? { resetEpochSeconds: reset } : null
}

/**
 * A GitHub rate limit that reached the loop through a red check or a blocked
 * Developer turn and was still spent past the loop's rate-limit wait budget.
 * Read as a GitHub rate limit (`isGitHubRateLimitError`), so it ends the
 * round in the same no-ruling rate-limit pause a refused `gh` read does,
 * carrying the reset it last read.
 */
export class RateLimitWaitsSpent extends Error {
  constructor(
    readonly resetEpochSeconds: number | null,
    what: string
  ) {
    super(`${what} was still refused by its GitHub budget after every wait`)
    this.name = 'RateLimitWaitsSpent'
  }
}

/**
 * How long to wait for a rate limit to reset: until the reported reset
 * (epoch seconds, from `gh api rate_limit`, which does not count against the
 * limit) plus a little slack, or the fixed fallback when none is reported or
 * the reported time has already passed (the limit that fired is a different
 * one, a secondary limit).
 */
export function rateLimitWaitMs(resetEpochSeconds: number | null, nowMs: number): number {
  if (resetEpochSeconds === null) return RATE_LIMIT_FALLBACK_WAIT_MS
  const untilReset = resetEpochSeconds * 1000 - nowMs
  return untilReset > 0 ? untilReset + RATE_LIMIT_RESET_SLACK_MS : RATE_LIMIT_FALLBACK_WAIT_MS
}

/** The Engine honours a recorded deadline even when the watch starts after the reset. */
export function engineRateLimitWaitMs(resetEpochSeconds: number | null, nowMs: number): number {
  if (resetEpochSeconds === null) return RATE_LIMIT_FALLBACK_WAIT_MS
  return Math.max(0, resetEpochSeconds * 1000 + RATE_LIMIT_RESET_SLACK_MS - nowMs)
}

/**
 * Ruling 986-1: the developer dispatch-success history one `devReviewLoop` run
 * keeps so a resume failure can be classified correctly. Two independent
 * facts, from the SAME latched state so they can never drift:
 *
 * - `hasSucceeded` — whether ANY developer dispatch has succeeded this run.
 *   Gates whether a resume failure is the "worked, now won't resume"
 *   stop-and-escalate at all (`assertDispatchOrEscalate`'s
 *   `previousDispatchSucceededForVendor`), rather than a plain first-dispatch
 *   failure.
 * - `succeededBeforeRound(round)` — whether a dispatch in a round STRICTLY
 *   EARLIER than `round` succeeded. This is the "worked last round, broke now"
 *   product escalation; it must NOT be confused with a same-round follow-up
 *   resume failing after this round's own earlier dispatch succeeded.
 *
 * The round is LATCHED to the FIRST success and never overwritten: a
 * most-recent-success tracker would move to the current round
 * when round ≥2's own main resume succeeds, after which that round's
 * same-round `COMMIT_AND_PUSH` resume failing would wrongly read as a
 * first-resume failure even though an earlier round genuinely succeeded.
 */
export class DeveloperDispatchHistory {
  private firstSuccessRound: number | null = null

  /** Records a successful developer dispatch in `round`. Latches the FIRST such round; a later success never moves it. */
  recordSuccess(round: number): void {
    if (this.firstSuccessRound === null) this.firstSuccessRound = round
  }

  /** True once any developer dispatch has succeeded this run. */
  get hasSucceeded(): boolean {
    return this.firstSuccessRound !== null
  }

  /** True when a dispatch in a round strictly earlier than `round` succeeded. */
  succeededBeforeRound(round: number): boolean {
    return this.firstSuccessRound !== null && this.firstSuccessRound < round
  }
}

export async function assertDispatchOrEscalate(
  handle: DispatchHandle,
  vendor: AgentVendor,
  isResume: boolean,
  previousDispatchSucceededForVendor: boolean,
  subject: string,
  // Ruling 986-1: whether the earlier success that makes this a
  // stop-and-escalate was in a PREVIOUS round, not this same one. False when
  // the only prior success was this round's own fresh dispatch — e.g. round
  // 1's fresh developer dispatch succeeds, then the same round's resume to
  // push/open the PR fails. The escalation is identical either way (a session
  // that worked will not resume; never fall back to a fresh one), but the
  // message must not claim "after succeeding last round" when there is no
  // last round. Defaulted so the reviewer call sites (never a resume) need
  // not pass it.
  succeededInEarlierRound = false
): Promise<void> {
  if (!handle.failureReason) return
  // Checked BEFORE the resume stop-and-escalate below: a vendor that cannot
  // sign in refuses identically whether this round was the first or the
  // tenth, so a credential failure on a resumed round is never read as the
  // "this session worked last round and broke now" product escalation.
  if (handle.failureReason === 'authentication-failed') throw new DispatchSignInRefused(vendor, subject)
  // Likewise a usage limit: it ends a first dispatch and a resumed one the same way, and the session stays resumable.
  if (handle.failureReason === 'usage-limit' && handle.usageLimit)
    throw new DispatchUsageLimit(handle.usageLimit, subject)
  // And a sandbox the host cannot run: carried typed from the probe result,
  // never matched from the refusal's text.
  if (handle.failureReason === 'refused' && handle.sandboxProbeRefusal)
    throw new DispatchSandboxRefused(handle.sandboxProbeRefusal, subject)
  if (isResume && previousDispatchSucceededForVendor) {
    const sinceClause = succeededInEarlierRound
      ? 'after succeeding last round'
      : "on the session's first resume — its own fresh dispatch earlier this round succeeded, but the resume did not"
    throw new DevReviewLoopResumeError(
      `devReviewLoop: ${vendor}'s resume failed this round (${handle.failureReason}) ${sinceClause} — ` +
        `stop-and-escalate severity:product, vendor: ${vendor}. Never falling back to a fresh developer session (Principal ruling, 2026-09-04).`
    )
  }
  throw new Error(`devReviewLoop: dispatching ${vendor} failed (${handle.failureReason}).`)
}

/**
 * `timeoutMessage` may be a plain string or a thunk — the thunk form
 * is evaluated ONLY on the timeout path, never on
 * every attempt: a message that itself reads the forge (branch/local/remote
 * head, PR existence) must not cost an extra round of shell calls on the
 * common, poll-succeeds-immediately path.
 */
export async function pollUntil<T>(
  fn: () => T | null,
  maxAttempts: number,
  intervalMs: number,
  sleep: (ms: number) => Promise<void>,
  timeoutMessage: string | (() => string)
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const result = fn()
    if (result !== null) return result
    await sleep(intervalMs)
  }
  throw new Error(typeof timeoutMessage === 'function' ? timeoutMessage() : timeoutMessage)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const aKeys = Object.keys(a as Record<string, unknown>)
  const bKeys = Object.keys(b as Record<string, unknown>)
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

export function sizeOfSafe(path: string): number {
  try {
    return readFileSync(path).byteLength
  } catch {
    return 0
  }
}

/**
 * True when a line APPENDED SINCE `priorSize` (never the whole file — a
 * prior round can log the identical shape, e.g. another `round_started`)
 * carries `meta.run_id === runId` and, stripped of `meta`/`subject`, deep-
 * equals `event`. Mirrors `dispatch.ts`'s private `hasOwnDispatchLine`,
 * matched on the event's own shape instead of an `effect_id` — `DevReviewLoopEvent`
 * carries none.
 */
function hasOwnLoopLine(path: string, priorSize: number, runId: string, event: DevReviewLoopEventInput): boolean {
  let buf: Buffer
  try {
    buf = readFileSync(path)
  } catch {
    return false
  }
  if (buf.byteLength <= priorSize) return false
  for (const raw of buf.subarray(priorSize).toString('utf8').split('\n')) {
    if (!raw) continue
    try {
      const obj = JSON.parse(raw) as { meta?: { run_id?: unknown }; [k: string]: unknown }
      if (obj.meta?.run_id !== runId) continue
      const { meta: _meta, subject: _subject, ...rest } = obj
      if (deepEqual(rest, event)) return true
    } catch {
      // not a JSON line — never trusted blindly
    }
  }
  return false
}

/**
 * The loop events that stand for a run's lifecycle. The process writes each through the run's Log handle, with the
 * function that stands for it, and writes no earlier-format line for it; the loop still builds and reads the events
 * as data.
 */
const RUN_LIFECYCLE_EVENTS: ReadonlySet<string> = new Set([
  'loop_started',
  'journal_finalized',
  'paused',
  'resumed',
  'cancelled',
  'infrastructure_retry',
  'stop_condition_met',
  'driver_exited'
])

/**
 * The loop events that stand for a round, its review, its gate read or the change. The process writes each through
 * the run's Log handle (`log.round.*`, `log.phase.ended`, `log.review.*`, `log.checks.read`, `log.checks.local`,
 * `log.checks.rerun`, `log.checks.ci`, `log.agent.confidenceStated`, `log.change.*`) and writes no earlier-format
 * line for it; the loop still builds and reads the events as data.
 */
const ROUND_AND_CHANGE_EVENTS: ReadonlySet<string> = new Set([
  'round_started',
  'round_ended',
  'phase_time',
  'verdicts_read',
  'findings_compared',
  'gate_result_read',
  'tool_judged',
  'storage_push',
  'ready_push',
  'local_checks_run',
  'failed_tests_rerun',
  'ci_result_read',
  'pr_opened',
  'conflict_reentry',
  'unpushed_work_resume'
])

/** Whether `event` is a run lifecycle event: one the process writes through the run's Log handle. */
export function isRunLifecycleEvent(event: { kind?: unknown; event?: unknown }): boolean {
  return event.kind === 'dev_review_loop' && typeof event.event === 'string' && RUN_LIFECYCLE_EVENTS.has(event.event)
}

/** Whether `event` is a round, review, gate-read or change event: one the process writes through the run's Log handle. */
export function isRoundOrChangeEvent(event: { kind?: unknown; event?: unknown }): boolean {
  return event.kind === 'dev_review_loop' && typeof event.event === 'string' && ROUND_AND_CHANGE_EVENTS.has(event.event)
}

/** Whether `event` is one the process writes through the run's Log handle, so no earlier-format line lands for it. */
export function isHandleEvent(event: { kind?: unknown; event?: unknown }): boolean {
  return isRunLifecycleEvent(event) || isRoundOrChangeEvent(event)
}

/**
 * `log()` is fire-and-forget (`log-sink.ts`'s own `.then()` chain, no
 * returned promise) — a caller that fires the next `log()` call right after
 * can race a still-pending write, exactly `dispatch.ts`'s own
 * `waitForDispatchLine` doc comment describes for its equivalent hazard, and
 * this driver logs SEVERAL events per round, back to back. Not merely
 * theoretical: observed live authoring this task, two `log()` calls in the
 * same synchronous loop landed OUT OF ORDER in the outbox — `resolveRepo()`
 * only caches a DETERMINISTIC outcome (`resolve-repo.ts`'s own doc comment);
 * on an unresolvable repo (this task's own test fixtures; no git remote) it
 * caches NOTHING, so every `log()` call races an independent, uncached async
 * resolution. Waiting for a raw line COUNT to reach N after firing N calls
 * does not fix this — it can be satisfied by N lines in the WRONG order.
 * `logEvents` (below) awaits THIS, per event, before firing the next
 * `log()` call, so no two of this driver's own writes are ever in flight at
 * once — order follows call order because nothing races.
 */
export async function waitForOwnLoopLine(
  path: string,
  priorSize: number,
  runId: string,
  event: DevReviewLoopEventInput,
  sleep: (ms: number) => Promise<void>,
  timeoutMs = 5000
): Promise<void> {
  // A run, round, review or change event is written through the run's Log handle: no line lands, so none is waited for.
  if (isHandleEvent(event)) return
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (hasOwnLoopLine(path, priorSize, runId, event)) return
    await sleep(5)
  }
  // Best-effort durability wait, not a correctness gate — `log()` itself
  // never throws, and a timeout here is already `log()`'s own silently-
  // warned failure mode (an unwritable outbox, an unresolvable repo, or a
  // schema violation `log()` refused and warned about instead of writing).
}

export function routeCompletionEvents(
  events: readonly DevReviewLoopEventInput[],
  decisionType: Decision['type']
): { toLogNow: DevReviewLoopEventInput[]; toDeferUntilPublish: DevReviewLoopEventInput[] } {
  if (decisionType !== 'publish') return { toLogNow: [...events], toDeferUntilPublish: [] }
  return {
    toLogNow: events.filter((e) => e.event !== 'journal_finalized'),
    toDeferUntilPublish: events.filter((e) => e.event === 'journal_finalized')
  }
}

/**
 * The bound on consecutive
 * gate-red developer turns that produce no push on one head — small and
 * strict, since the failure mode this bounds (a real incident: five re-dispatches in
 * two minutes on one head) is a developer making no progress at all, not
 * one that needs several genuine attempts. Driver-owned rather than a
 * the process package constant: this module's own declared Surface
 * puts `packages` out of scope.
 */
export const MAX_GATE_STALLED_TURNS = 2

/**
 * O2: the bound on this task's own cumulative
 * `'infrastructure'`/`'stale_driver'` pause count — never reset by a
 * restart, unlike `MAX_GATE_STALLED_TURNS` (a per-episode, in-memory
 * counter already bounded within one process's own round loop). Small: the
 * failure mode this bounds is a task that keeps hitting the driver's own
 * recoverable-hiccup class of pause and getting `--resume`d past it forever,
 * never a genuine review round that needs many honest attempts.
 */
export const MAX_INFRASTRUCTURE_RETRIES = 5

// --- authoritative loop-state recovery -------------------------------------

/** The durable facts a Developer continuation packet is built from — `LoopStateRecordSchema.developerHandoff`. */
export type DeveloperHandoff = {
  findings: { id: string; description: string }[]
  failingChecks: string[]
}

/**
 * The snapshot `persistLoopState` writes and `loadLoopState`/
 * `recoverLoopState` (`pause-resume.ts`) read back — phase, round, budgets,
 * held-result and delivered-findings identity, the exact fields
 * `LoopStateRecordSchema` (`@attalabs/process-vinaya`) carries minus its own
 * `version`/`kind`/`task`/`recordedAt` (supplied by the write wrapper).
 */
export type LoopStateSnapshot = {
  round: number
  /** Mirrors `Decision['type']` — a plain string so this module needn't import the process package's `Decision` type just to re-narrow it. */
  phase: string
  pauseReason?: string
  budgets: LoopBudgets
  heldResult: RoundHeadIdentity | null
  deliveredFindings: RoundHeadIdentity | null
  /** The loop's two repeat detectors, so a re-exec or an attach continues counting rather than starting over — see `LoopStateRecordSchema.repeatMemory`. */
  repeatMemory: {
    blockingFindings: string[]
    lastFailure: { signature: string; message: string; developerAttemptedSince?: boolean } | null
  }
  publicationExpectedBase: string | null
  /** The newest review's unresolved findings and the newest gate read's failing checks — see `LoopStateRecordSchema.developerHandoff`. */
  developerHandoff?: DeveloperHandoff
  /** When the loop first started on this task, ISO-8601 — written by the first driver to persist state for it and carried forward unchanged by every later one, so the task's wall-clock budget measures from one fixed instant across restarts. */
  taskStartedAt: string
  /** Milliseconds recorded against each phase so far, including the phase this write is entering — accumulated across restarts, and narration only (the budget is decided on elapsed time). */
  phaseMs: Record<string, number>
}

/**
 * Persists `snapshot` as this task's authoritative control-store loop-state
 * record. Best-effort, like `persistManifestRecord` (`reviewer-dispatch.ts`):
 * a write failure never fails a round the way the loop's own paperwork must
 * never cost one (`loop.md`, O1) — the driver's own in-memory `round`/
 * budget variables are what actually govern THIS process's own run; this
 * write only makes that state recoverable by a LATER attach/resume.
 */
export function persistLoopState(task: number, snapshot: LoopStateSnapshot, now: () => Date = () => new Date()): void {
  try {
    const deps = defaultControlStoreDeps(controlStoreRoot)
    writeLoopState(deps, task, {
      round: snapshot.round,
      phase: snapshot.phase,
      pauseReason: snapshot.pauseReason ?? null,
      budgets: snapshot.budgets,
      heldResult: snapshot.heldResult,
      deliveredFindings: snapshot.deliveredFindings,
      repeatMemory: snapshot.repeatMemory,
      publicationExpectedBase: snapshot.publicationExpectedBase,
      ...(snapshot.developerHandoff ? { developerHandoff: snapshot.developerHandoff } : {}),
      taskStartedAt: snapshot.taskStartedAt,
      phaseMs: snapshot.phaseMs,
      recordedAt: now().toISOString()
    })
  } catch {
    // Never thrown past this call — see this function's own doc comment.
  }
}

/**
 * Reads this task's control-store loop-state record — `'absent'` for a task
 * that never persisted one (a fresh task, or one that predates this
 * mechanism); `'corrupt'` surfaced honestly, never silently read as absent
 * (O3: a caller must be able to tell "nothing to recover" apart from
 * "something recorded but untrustworthy" — the latter is never license to
 * reset budgets or authorize progression).
 */
export function loadLoopState(task: number): ParsedRecord<LoopStateRecord> {
  const deps = defaultControlStoreDeps(controlStoreRoot)
  return readLoopState(deps, task)
}

/**
 * `stop_condition_met`/`paused`/`round_ended`/`journal_finalized` for a
 * pause the DRIVER decides itself — O2's gate-stalled bound and O5's
 * reviewer-infrastructure failure, neither of which corresponds to an
 * `Observations` kind `assessRound` accepts (adding one would edit
 * the process package, out of this module's declared Surface;
 * `Decision`/`PauseReason` themselves are unchanged). Reuses
 * `stop_condition_met`'s existing, otherwise-unused `'principal_stop'`
 * condition and `paused`'s existing generic `'principal_item'` reason —
 * the SAME schema enum members every policy-decided bounded pause already
 * reuses for confidence/reappearance/no_progress/max_rounds — never a new
 * schema value, so these events validate and land in the outbox exactly
 * like a policy-decided pause's do, so this pause never skips the log.
 * `state` is read only for its
 * running totals; it is never written back, since the loop returns
 * immediately after this — a resume starts a fresh `LoopState` regardless
 * (`initialLoopState`, called fresh in the `--resume` path above).
 */
export function driverDecidedPauseEvents(
  loopId: string,
  state: LoopState,
  round: number,
  stats: RoundStats,
  reasonCode: string,
  cause?: PauseCause
): DevReviewLoopEventInput[] {
  const envelope = { kind: 'dev_review_loop' as const, payload: {} }
  return [
    { ...envelope, loop_id: loopId, event: 'stop_condition_met', round, condition: 'principal_stop' },
    {
      ...envelope,
      loop_id: loopId,
      event: 'paused',
      round,
      reason: 'principal_item',
      reason_code: CODE_TOKEN_PATTERN.test(reasonCode) ? reasonCode : 'unknown',
      ...(cause === undefined ? {} : { cause })
    },
    {
      ...envelope,
      loop_id: loopId,
      event: 'round_ended',
      round,
      base_head: stats.baseHead,
      head: stats.head,
      files_changed: stats.filesChanged,
      insertions: stats.insertions,
      deletions: stats.deletions,
      wall_ms: stats.wallMs,
      outcome: 'changes_requested'
    },
    {
      ...envelope,
      loop_id: loopId,
      event: 'journal_finalized',
      rounds: state.rounds.length + 1,
      total_wall_ms: state.totalWallMs + stats.wallMs,
      time_to_green_ms: null,
      files_changed_total: state.totalFilesChanged + stats.filesChanged,
      final_head: stats.head,
      result: 'stopped'
    }
  ]
}

/**
 * `paused`/`journal_finalized` for a genuinely UNCAUGHT error — the
 * `finally`-adjacent catch wrapping the whole round loop in
 * `dev-review-loop.ts`.
 * Deliberately NOT `driverDecidedPauseEvents`: that helper also logs its
 * own `round_ended` with a hardcoded `outcome: 'changes_requested'` and
 * bumps `journal_finalized.rounds` by one, both correct only when the
 * CURRENT round never reached its own real `round_ended` at all. An
 * uncaught error can just as easily strike AFTER a genuine `round_ended`
 * already logged a real outcome (a crash between `round_ended` and the
 * (deferred) `journal_finalized` — precisely `publishRound` throwing after
 * a green round, the shape O9's `journalFinalized` signal exists to
 * detect) — reusing `driverDecidedPauseEvents` there would silently
 * overwrite that real, already-true outcome with a fabricated one and
 * double-count the round. This helper never touches `round_ended` at all:
 * it closes the journal with whatever `state.rounds` ALREADY holds,
 * honest about a run that ended with no clean decision either way.
 */
export function driverCrashEvents(
  loopId: string,
  state: LoopState,
  round: number,
  head: string
): DevReviewLoopEventInput[] {
  const envelope = { kind: 'dev_review_loop' as const, payload: {} }
  return [
    { ...envelope, loop_id: loopId, event: 'paused', round, reason: 'principal_item', reason_code: 'infrastructure' },
    {
      ...envelope,
      loop_id: loopId,
      event: 'journal_finalized',
      rounds: state.rounds.length,
      total_wall_ms: state.totalWallMs,
      time_to_green_ms: null,
      files_changed_total: state.totalFilesChanged,
      final_head: head,
      result: 'stopped'
    }
  ]
}

/**
 * The class of a thrown value, for `driver_exited.error_class`: the error's
 * own string `code` when it has one, else its constructor name — never its
 * message or stack, which can carry a path or a secret. A value that is not
 * a short token (letters, digits, dot, dash, underscore, 64 at most) reads
 * `unknown`, so no path or message text can reach the record.
 */
export function errorClassOf(err: unknown): string {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined
  const name = typeof err === 'object' && err !== null ? err.constructor?.name : undefined
  const candidate = typeof code === 'string' && code !== '' ? code : name
  return typeof candidate === 'string' && CODE_TOKEN_PATTERN.test(candidate) ? candidate : 'unknown'
}

// --- agent usage limit --------------------------------------------------------

/** The longest reset the watching driver waits out by itself; a later reset leaves the pause for the Principal. */
export const MAX_USAGE_LIMIT_AUTO_WAIT_MS = 6 * 60 * 60 * 1000

/** The prefix a usage-limit pause detail starts with — the one marker the watcher and the status reads tell it by. */
const USAGE_LIMIT_PAUSE_PREFIX = 'Usage limit:'

/** The reset time as a reader in this machine's time zone sees it, with the zone named. */
function localResetText(resetAtMs: number): string {
  const d = new Date(resetAtMs)
  const offsetMin = -d.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMin)
  const zone = `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (${zone})`
}

/**
 * The pause detail for an agent's usage limit: names the agent, that its
 * usage limit was reached, the reset in local time (and as an ISO instant the
 * watcher reads back), the vendor's full message, and whether the watching
 * driver resumes by itself — only when the reset is at most six hours away.
 */
export function usageLimitPauseDetail(limit: UsageLimit, nowMs: number, options: { engine?: boolean } = {}): string {
  const reset =
    limit.resetAtMs === null
      ? 'no reset time was given'
      : `resets ${localResetText(limit.resetAtMs)}, at ${new Date(limit.resetAtMs).toISOString()}`
  // The Engine waits out any given reset, however far; only a missing one leaves the pause for a ruling or a cancel.
  const waitsOut =
    limit.resetAtMs !== null && (options.engine === true || limit.resetAtMs - nowMs <= MAX_USAGE_LIMIT_AUTO_WAIT_MS)
  const noResume =
    limit.resetAtMs === null && options.engine === true
      ? 'no reset time was given, so the driver does not resume by itself'
      : 'the reset is not within six hours, so the driver does not resume by itself'
  const automatic = waitsOut ? 'the watching driver resumes by itself after the reset' : noResume
  return `${USAGE_LIMIT_PAUSE_PREFIX} ${limit.agent}'s usage limit was reached; ${reset}; ${automatic}. Vendor message: ${limit.message}`
}

/** Does this pause detail say the pause is an agent's usage limit? */
export function isUsageLimitPauseDetail(detail: string | undefined): boolean {
  return detail?.startsWith(USAGE_LIMIT_PAUSE_PREFIX) === true
}

/** The reset instant (epoch ms) a usage-limit pause detail carries, or `null` when it named none. */
export function usageLimitResetFromDetail(detail: string | undefined): number | null {
  if (!isUsageLimitPauseDetail(detail)) return null
  const m = /, at (\d{4}-\d{2}-\d{2}T[\d:.]+Z);/.exec(detail ?? '')
  if (!m) return null
  const t = Date.parse(m[1] as string)
  return Number.isNaN(t) ? null : t
}

/** The agent whose usage limit a usage-limit pause detail names, or `null` when it is no such detail or names none. */
export function usageLimitAgentFromDetail(detail: string | undefined): string | null {
  if (!isUsageLimitPauseDetail(detail)) return null
  return /^Usage limit: (\S+?)'s usage limit/.exec(detail ?? '')?.[1] ?? null
}

/**
 * How long the watching driver waits before resuming a usage-limit pause:
 * until the reset plus the same slack a GitHub rate limit gets. `null` when
 * the reset is missing or more than six hours away — the pause stays for the Principal.
 */
export function usageLimitWaitMs(resetAtMs: number | null, nowMs: number): number | null {
  if (resetAtMs === null) return null
  const until = resetAtMs - nowMs
  if (until > MAX_USAGE_LIMIT_AUTO_WAIT_MS) return null
  return Math.max(0, until) + RATE_LIMIT_RESET_SLACK_MS
}

/**
 * How long the Engine waits before resuming a usage-limit pause: until the reset plus the same slack, however far
 * away the reset is. `null` only when the reset is missing, so the pause stays for a ruling or a cancel.
 */
export function engineUsageLimitWaitMs(resetAtMs: number | null, nowMs: number): number | null {
  if (resetAtMs === null) return null
  return Math.max(0, resetAtMs - nowMs) + RATE_LIMIT_RESET_SLACK_MS
}

/**
 * How a status read shows a usage-limit pause: `usage limit (<agent>), resets
 * <local time>` (or `no reset time given`), never the pause's infrastructure
 * reason. `null` when the detail is not a usage-limit pause.
 */
export function describeUsageLimitPause(detail: string | undefined): string | null {
  if (!isUsageLimitPauseDetail(detail)) return null
  const agent = /^Usage limit: (\S+?)'s usage limit/.exec(detail ?? '')?.[1] ?? 'agent'
  const reset = /; resets (.+?), at \d{4}-/.exec(detail ?? '')?.[1]
  return `usage limit (${agent}), ${reset ? `resets ${reset}` : 'no reset time given'}`
}
