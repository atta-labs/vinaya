import type { DevReviewLoopEventInput, PauseReason } from '../tools/dev-review-policy/types'
import { randomUUID } from 'node:crypto'
import type { PauseCause } from '@harness/kernel/log/schema'
import type { WordsToKeep } from './run-words'
import { noteHandoffCause, pauseCauseOf } from './pause-cause'
import type { EscalationRecord } from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  rateLimitBudget,
  readRateLimitReset,
  type RateLimitReader
} from '@harness/kernel/adapters/code-host/github/github-rate-limit'
import {
  bindPauseToPullRequest,
  noPushResumeCommandFor,
  postIssuePauseComment,
  postPauseComment,
  readPauseState,
  writeEscalationRecord,
  writePauseState,
  type AcceptedNeedsRuling,
  type PauseCommentPostResult,
  type PauseState
} from '../loops/dev-review/driver/pause-resume'
import {
  engineRateLimitPauseDetail,
  isForgeOutagePauseDetail,
  isRateLimitPauseDetail,
  MAX_INFRASTRUCTURE_RETRIES,
  spendsInfrastructureRetry
} from '../loops/dev-review/driver/round-assess'
import { forgeRateLimitErrorOf } from '../loops/dev-review/driver/stop-decision'

// The one place a pause on the Engine path is made durable. Every action whose
// decision is `pause`, and every error that reaches the runner uncaught, comes
// here: the escalation record, then the pause record, then the one pause
// comment, then the run control's halt. The writers are the standalone
// loop's own, imported rather than copied, so a reader of either path finds
// the same records.

/** The input versions an escalation record binds its ruling to. */
export interface InputVersions {
  briefHash: string | null
  objectivesVersion: string | null
  rulingOrdinal: number
  policyDigest: string
}

/**
 * A pause raised because a review input moved while the reviewers ran: the objectives, the newest ruling, the frozen
 * brief or the review policy. The Engine's version 2 flow continues these by itself, on the inputs as they read now.
 */
export function isInputChangePause(reason: PauseReason): boolean {
  return (
    reason === 'objectives_changed' ||
    reason === 'ruling_posted' ||
    reason === 'brief_superseded' ||
    reason === 'policy_changed'
  )
}

/** What the handoff needs to know about the run it pauses. */
export interface HandoffRun {
  task: number
  branch: string
  /** Where run files go; the pause record lives under it. */
  runtimeDir: string
  runId: string
  agent: string
  model?: string
  /** The reasoning effort the run launches its agents at; the pause record and the resume command carry it. */
  effort?: string
  /** The review round the run is in now. */
  round: () => number
  /** The head the run's work stands at now. */
  head: () => string
  /** The run's checkpoint generation, when it can be named; absent, the accepted result carries none. */
  generation?: () => number | null
  /** The pull request open for the branch, or null while none is. */
  prNumber: (detail: string) => number | null
  /** The input versions read when the pause is raised; may throw, in which case no escalation record is written. */
  versions: () => InputVersions | Promise<InputVersions>
  /** Halts the run through its run control. */
  halt: (reason: string) => void
  /** Keeps the words of a stop on this machine; absent, none are kept. */
  keepWords?: (words: WordsToKeep) => void
  /** True when the run continues a moved review input by itself, so such a pause spends one automatic recovery. */
  inputRecovery?: boolean
}

/** The functions the handoff calls; a run that must not reach the forge replaces them. */
export interface HandoffDeps {
  writeEscalationRecord: typeof writeEscalationRecord
  writePauseState: typeof writePauseState
  readPauseState: typeof readPauseState
  postPauseComment: typeof postPauseComment
  postIssuePauseComment: typeof postIssuePauseComment
  bindPauseToPullRequest: typeof bindPauseToPullRequest
  /** Writes one Log event. */
  log: (event: DevReviewLoopEventInput) => void
  /** Answers the limit's reset for a refused request; absent, the code host is asked. */
  rateLimitReader?: RateLimitReader
  /** Reports a line to the run's own output; absent, standard error. */
  report?: (line: string) => void
  /** The restarts the supervisor has spent on the task; absent, none. */
  readRestarts?: (runtimeDir: string, task: number) => number | null
  /** Waits between attempts; absent, a blocking sleep. */
  sleepSync?: (ms: number) => void
}

const ESCALATION_RECORD_ATTEMPTS = 3
const ESCALATION_RECORD_RETRY_MS = 2000
const defaultReport = (line: string) => process.stderr.write(`${line}\n`)
const defaultSleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export const liveHandoffDeps = (log: HandoffDeps['log']): HandoffDeps => ({
  writeEscalationRecord,
  writePauseState,
  readPauseState,
  postPauseComment,
  postIssuePauseComment,
  bindPauseToPullRequest,
  log
})

export interface PauseRequest {
  reason: PauseReason
  detail: string
  /** The error behind an infrastructure pause; whether it spends the retry budget is read from it. */
  error?: unknown
  /** The reported cause of an infrastructure pause, as the deciding site named it; absent for any other reason. */
  cause?: PauseCause
  /** The Developer's evidence the escalation record carries. */
  evidence?: string
  /** A refusal's own words, for this computer's driver log alone: the handoff never stores, posts or logs them. */
  localWords?: string
  /** `detail` with the agent's cleaned words in it, for the stop comment alone; nothing reads a cause from it. */
  publicDetail?: string
  /** The Developer's accepted `needs_ruling` result this pause answers; the pause record binds it to its own identity. */
  acceptedResult?: AcceptedRulingRequest
  /** True when the run ends on this pause with nothing watching it, so no automatic retry follows. */
  notRetried?: boolean
}

/** What the controller accepted of a `needs_ruling` result: typed data only, never the agent's raw output. */
export interface AcceptedRulingRequest {
  question: string
  decisions: readonly string[]
  summary: string
}

export interface HandoffResult {
  /** The escalation record's own id; absent when no record could be written. */
  escalationId?: string
  /** Whether the pause comment landed. */
  commentPosted: boolean
  /** The infrastructure retries this task has spent, this pause included. */
  infrastructureRetries: number
  /** True once the budget is spent: the pause no longer grants a bare, ruling-free resume. */
  retryBudgetSpent: boolean
  /** True when this call found the run already handed off and wrote nothing. */
  repeated: boolean
}

export interface Handoff {
  /** Makes the pause durable, tells the forge once and halts the run. Never throws. */
  pause: (request: PauseRequest) => Promise<HandoffResult>
  /**
   * Binds a pause raised before any pull request existed to `pr`, the open pull
   * request on the run's own branch. Returns the bound record, or null when no
   * such pause is held.
   */
  bindToPullRequest: (pr: number) => PauseState | null
}

/** The Log event for a pause comment that took more than one attempt or never landed; null for the ordinary first-try post. */
export function commentRetryEvent(
  loopId: string,
  round: number,
  result: PauseCommentPostResult
): DevReviewLoopEventInput | null {
  if (result.posted && result.attempts <= 1) return null
  return {
    kind: 'dev_review_loop',
    payload: {},
    loop_id: loopId,
    event: 'infrastructure_retry',
    round,
    failure_kind: 'pause_comment_post',
    attempts: result.attempts,
    outcome: result.posted ? 'recovered' : 'exhausted'
  } as DevReviewLoopEventInput
}

/** The detail of the pause that waits for the request limit's reset, from the refusal's own message. */
function rateLimitWaitDetail(message: string, read?: RateLimitReader): string {
  // The retry wrapper and GitHub CLI command errors can put their own context before the forge's text.
  const graphql = /(?:^|\n|: )\s*(GraphQL:.*)/.exec(message)?.[1]
  const budget = rateLimitBudget(graphql ?? message)
  const reset = /secondary rate limit/i.test(message) ? null : readRateLimitReset(budget, read)
  return engineRateLimitPauseDetail(budget, reset)
}

/**
 * The one place a refused request becomes a wait for its reset: an infrastructure pause whose error is the code
 * host's request limit takes the waiting detail, whichever step raised it. An error made of the pause's own words is
 * no typed fact and changes nothing.
 */
function waitingForRateLimit(request: PauseRequest, deps: HandoffDeps): PauseRequest {
  if (request.reason !== 'infrastructure') return request
  const refused = forgeRateLimitErrorOf(request.error)
  if (refused === undefined || refused.message === request.detail) return request
  ;(deps.report ?? defaultReport)(
    `this pause waits for the request limit's reset; what the step said: ${request.detail}`
  )
  const { publicDetail: _publicDetail, ...rest } = request
  return { ...rest, error: refused, detail: rateLimitWaitDetail(refused.message, deps.rateLimitReader) }
}

export function createHandoff(run: HandoffRun, loopId: string, deps: HandoffDeps): Handoff {
  // `pending` is the pause still running; `done` is the one that reached the halt. A pause that failed before it
  // leaves neither, so the next call tries again.
  let pending: Promise<HandoffResult> | undefined
  let done: HandoffResult | undefined
  async function pause(raised: PauseRequest): Promise<HandoffResult> {
    const request = waitingForRateLimit(raised, deps)
    const round = run.round()
    const head = run.head()
    try {
      run.keepWords?.({
        id: `stop:${randomUUID()}`,
        round,
        type: 'stop',
        kind: request.reason,
        text: request.detail
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ;(deps.report ?? defaultReport)(`the words of this stop could not be kept: ${message}`)
    }
    // The run-ended `paused` reads the cause noted here, so a pause the handoff halts names the cause its site holds.
    const cause =
      request.reason === 'infrastructure'
        ? pauseCauseOf({ error: request.error, ...(request.cause === undefined ? {} : { siteCause: request.cause }) })
        : undefined
    noteHandoffCause(loopId, cause)
    const pr = run.prNumber(request.detail)
    let generation: number | null = null
    try {
      generation = run.generation?.() ?? null
    } catch {
      generation = null
    }
    // The budget a prior pause already spent is read back, so it carries across runs.
    // The supervisor's restarts draw on the same budget, so the larger of the two counts is the one carried on.
    const prior = Math.max(
      deps.readPauseState(run.runtimeDir, run.task)?.infrastructureRetries ?? 0,
      deps.readRestarts?.(run.runtimeDir, run.task) ?? 0
    )
    // A clean infrastructure pause and a stale-driver stop each spend one retry; an infrastructure pause that
    // carries an error spends one only when the error is a kind the budget bounds.
    const spends =
      request.reason === 'stale_driver' ||
      (run.inputRecovery === true && isInputChangePause(request.reason)) ||
      (request.reason === 'infrastructure' &&
        !isForgeOutagePauseDetail(request.detail) &&
        (request.error === undefined || spendsInfrastructureRetry(request.error)))
    const infrastructureRetries = spends ? prior + 1 : prior
    // The run retries an infrastructure pause by itself while the budget holds, whether or not this pause spent one.
    // A usage limit and a refused sign-in are still asked about: a person can act on them while the run waits.
    const retriedByItself =
      request.reason === 'infrastructure' &&
      request.notRetried !== true &&
      infrastructureRetries < MAX_INFRASTRUCTURE_RETRIES &&
      cause !== 'usage-limit' &&
      cause !== 'sign-in-refused'
    let escalation: EscalationRecord | null = null
    let rulingOrdinal: number | undefined
    const automaticRateLimit = isRateLimitPauseDetail(request.detail) || isForgeOutagePauseDetail(request.detail)
    // The records come first, escalation then pause, before anything is posted. A ruling resolves only an
    // escalation that has its record, and the versions it binds are forge reads, so a failed attempt is retried
    // before the pause goes ahead without one, and the failure is reported rather than dropped.
    for (let attempt = 1; escalation === null && attempt <= ESCALATION_RECORD_ATTEMPTS; attempt++) {
      try {
        const versions = automaticRateLimit
          ? { briefHash: null, objectivesVersion: null, rulingOrdinal: 0, policyDigest: 'unknown' }
          : await run.versions()
        rulingOrdinal = versions.rulingOrdinal
        escalation = deps.writeEscalationRecord({
          task: run.task,
          round,
          head,
          branch: run.branch,
          pr,
          runId: run.runId,
          agent: run.agent,
          reason: request.reason,
          detail: request.detail,
          evidence: request.evidence,
          automaticRateLimit,
          ...(retriedByItself ? { retriedByItself } : {}),
          ...versions
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ;(deps.report ?? defaultReport)(
          `the escalation record for this pause could not be written (attempt ${attempt} of ${ESCALATION_RECORD_ATTEMPTS}): ${message}`
        )
        if (attempt < ESCALATION_RECORD_ATTEMPTS) (deps.sleepSync ?? defaultSleepSync)(ESCALATION_RECORD_RETRY_MS)
      }
    }
    let commentPosted = false
    const accepted: AcceptedNeedsRuling | null =
      request.acceptedResult === undefined
        ? null
        : {
            status: 'needs_ruling',
            task: run.task,
            round,
            head,
            ...(generation === null ? {} : { generation }),
            ...(escalation ? { escalationId: escalation.escalationId } : {}),
            question: request.acceptedResult.question,
            decisions: [...request.acceptedResult.decisions],
            summary: request.acceptedResult.summary
          }
    try {
      deps.writePauseState(run.runtimeDir, {
        task: run.task,
        round,
        head,
        branch: run.branch,
        prNumber: pr,
        reason: request.reason,
        detail: request.detail,
        pausedAt: new Date().toISOString(),
        agent: run.agent,
        ...(run.model ? { model: run.model } : {}),
        ...(run.effort ? { effort: run.effort } : {}),
        escalationId: escalation?.escalationId,
        infrastructureRetries,
        ...(accepted ? { acceptedResult: accepted } : {})
      })
      // A run continues through `task run`, with or without a pull request.
      const invocation = {
        agent: run.agent,
        ...(run.model ? { model: run.model } : {}),
        ...(run.effort ? { effort: run.effort } : {}),
        ...(request.notRetried ? { notRetried: true } : {}),
        ...(run.inputRecovery === true && isInputChangePause(request.reason) ? { inputRecovery: true } : {}),
        resumeCommand: noPushResumeCommandFor(run.task, run.branch, run.agent, run.model, run.effort)
      }
      const commentDetail =
        automaticRateLimit && escalation !== null
          ? `${request.detail}. To cancel by Principal ruling, include a line reading Escalation: ${escalation.escalationId}`
          : request.detail
      const posted =
        pr === null
          ? await deps.postIssuePauseComment(
              run.task,
              run.branch,
              round,
              request.reason,
              commentDetail,
              invocation,
              escalation?.rulingOrdinal ?? rulingOrdinal,
              request.publicDetail
            )
          : deps.postPauseComment(
              run.task,
              round,
              head,
              pr,
              request.reason,
              commentDetail,
              invocation,
              request.publicDetail
            )
      commentPosted = posted.posted
      const retried = commentRetryEvent(loopId, round, posted)
      if (retried !== null) deps.log(retried)
    } catch {
      // The pause record is authoritative; a failed write or post never undoes the halt.
    }
    const result = {
      ...(escalation ? { escalationId: escalation.escalationId } : {}),
      commentPosted,
      infrastructureRetries,
      retryBudgetSpent: infrastructureRetries >= MAX_INFRASTRUCTURE_RETRIES,
      repeated: false
    }
    done = result
    run.halt(request.reason)
    return result
  }
  return {
    pause: async (request) => {
      if (done !== undefined) return { ...done, repeated: true }
      if (pending !== undefined) return { ...(await pending), repeated: true }
      pending = pause(request)
      try {
        return await pending
      } finally {
        pending = undefined
      }
    },
    bindToPullRequest: (pr) => {
      const held = deps.readPauseState(run.runtimeDir, run.task)
      if (held === null || held.prNumber !== null || held.branch !== run.branch) return null
      return deps.bindPauseToPullRequest(run.runtimeDir, held, pr)
    }
  }
}
