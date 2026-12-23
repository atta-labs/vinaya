import type { PauseCause } from '@attalabs/vinaya-log-sdk/contract'
import { LaunchContinuityLost } from '../loops/dev-review/standalone/dev-review-loop/developer-dispatch'
import {
  DispatchSignInRefused,
  DispatchUsageLimit,
  isGitHubConnectionFailure,
  isGitHubRateLimitError
} from '../loops/dev-review/standalone/dev-review-loop/round-assess'

/** The typed facts an infrastructure pause site holds; each one is a value the Engine already decided, never text. */
export interface PauseCauseFacts {
  /** The error behind the pause, when the site holds one. */
  error?: unknown
  /** True when the forge's rate limit refused a call the site made, as the site's own result states it. */
  forgeRateLimited?: boolean
  /** True when the code host did not answer a call the site made, as the site's own result states it. */
  forgeOutage?: boolean
  /** True when the default branch is red, as the CI read states it. */
  defaultBranchRed?: boolean
  /** The cause the pause site itself names; read only where no typed error or fact above names one. */
  siteCause?: PauseCause
}

const handoffCauses = new Map<string, PauseCause>()

/** Notes the cause a handoff named for the infrastructure pause that halts the run `loopId`, until its `paused` is written. */
export function noteHandoffCause(loopId: string, cause: PauseCause | undefined): void {
  if (cause === undefined) handoffCauses.delete(loopId)
  else handoffCauses.set(loopId, cause)
}

/** The cause noted for the run `loopId`, read once: the next infrastructure pause without a noted cause reads none. */
export function takeHandoffCause(loopId: string): PauseCause | undefined {
  const cause = handoffCauses.get(loopId)
  handoffCauses.delete(loopId)
  return cause
}

/**
 * Names the reported cause of an infrastructure pause from typed values alone: the error classes and predicates
 * `spendsInfrastructureRetry` reads, a red default branch, and a launch-continuity loss. Where none names a cause, the
 * cause the site itself hands on (`siteCause`) is the answer, and `unknown` when it hands none.
 * An infrastructure pause records its reported cause (`pauseCauseOf`).
 */
export function pauseCauseOf(facts: PauseCauseFacts): PauseCause {
  if (facts.defaultBranchRed === true) return 'ci-main-red'
  if (facts.forgeRateLimited === true) return 'forge-rate-limit'
  if (facts.forgeOutage === true) return 'forge-timeout'
  const { error } = facts
  if (error instanceof DispatchSignInRefused) return 'sign-in-refused'
  if (error instanceof DispatchUsageLimit) return 'usage-limit'
  if (isGitHubRateLimitError(error)) return 'forge-rate-limit'
  if (isGitHubConnectionFailure(error)) return 'forge-timeout'
  if (error instanceof LaunchContinuityLost) return 'agent-launch-failed'
  return facts.siteCause ?? 'unknown'
}
