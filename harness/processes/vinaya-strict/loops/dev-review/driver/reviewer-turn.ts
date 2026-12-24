/**
 * One Reviewer or security turn: a fresh dispatch per attempt over its own
 * staged candidate inputs, and the verdict derived from the bound review result.
 */

import type { DispatchHandle, DispatchOpts, dispatchRole } from '../dispatch/dispatch.js'
import {
  classifyReviewOutcome,
  manifestDigest as reviewManifestDigest,
  type ReviewBinding,
  type ReviewResult,
  reviewBlockerNeedsRuling
} from '@harness/workflow/executing/code-reviewer/review-result.js'
import { withPromptFile } from './developer-dispatch.js'
import { noneFoundClaimCitesScanCheck, opensNoneFoundClaim, type SecretScanContext } from '../bin/review-post.js'
import {
  buildVerdictFromReview,
  renderReviewerDispatchPrompt,
  type ReviewerPromptFacts,
  ReviewerInfrastructureFailure,
  ReviewerResultRejected,
  type RoundVerdictParse
} from './reviewer-dispatch.js'
import type { reviewerCandidateInputPaths } from './reviewer-isolation.js'
import { assertDispatchOrEscalate } from './round-assess.js'

type ReviewerDispatchRole = 'code-reviewer' | 'security'

type ReviewerRoleInput = {
  role: 'reviewer' | 'security'
  task: number
  roundNum: number
  runId: string
  facts: ReviewerPromptFacts
  policy: ReviewerPromptFacts['policy']
  agent: Parameters<typeof dispatchRole>[1]
  dispatch: typeof dispatchRole
  dispatchOptions: Pick<DispatchOpts, 'effort' | 'roleLogPath' | 'pr'>
  securityScanEvidence?: string
  securityScanFact?: 'pass' | 'fail' | 'absent' | 'pending'
  /** How a clean secrets claim that cites no scan result is decided; see `decideCleanSecretsClaim`. */
  securityScan?: SecretScanContext
  onRejectedReview?: (review: ReviewResult) => void
  resolveDoctrine?: (role: 'reviewer' | 'security') => Promise<string | null>
  stageAttempt: (attempt: number) => {
    dir: string | null
    paths: ReturnType<typeof reviewerCandidateInputPaths> | null
  }
  beforeAttempt?: (
    role: ReviewerDispatchRole
  ) => Promise<{ bridge: NonNullable<DispatchOpts['devToolsBridge']>; close: () => Promise<void> } | null>
  afterAttempt?: (role: ReviewerDispatchRole, handle: DispatchHandle) => void
  /**
   * One paragraph appended to the end of each attempt's prompt, written from that attempt's staged input paths: what
   * the staged files hold when they are not the whole pull request. Absent, the prompt is exactly the shared one.
   */
  promptParagraph?: (paths: ReturnType<typeof reviewerCandidateInputPaths> | null) => string
  log?: (line: string) => void
}

/** Dispatch one role with fresh staging per attempt and derive its verdict from the bound result. */
export async function dispatchReviewerRole(
  input: ReviewerRoleInput
): Promise<{ verdict: RoundVerdictParse; review: ReviewResult }> {
  const { role, task, roundNum, facts, runId, agent, log } = input
  const dispatchRoleName: ReviewerDispatchRole = role === 'reviewer' ? 'code-reviewer' : 'security'
  // O1/O2: resolved once per role, before the attempt loop — the doctrine
  // does not change between a failed first attempt and its fresh retry.
  // A dep that throws (or is absent) leaves the doctrine block off rather
  // than failing the round, the pre-task behaviour.
  let roleDoctrine: string | null = null
  try {
    roleDoctrine = (await input.resolveDoctrine?.(role)) ?? null
  } catch {
    roleDoctrine = null
  }
  const lastMissing: string[] = []
  let lastRejection: ReviewerResultRejected | null = null
  // Captured so a `ReviewerInfrastructureFailure`
  // thrown after the loop can carry the LAST attempt's own real
  // effect_id/durationMs, rather than the caller inventing a fresh id
  // and timing it against the whole round.
  let lastHandle: DispatchHandle | null = null
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { dir: scratchDir, paths: candidateInputPaths } = input.stageAttempt(attempt)
    const basePrompt = renderReviewerDispatchPrompt(role, facts, roleDoctrine, candidateInputPaths)
    const sharedPrompt =
      role === 'security' && input.securityScanFact !== undefined
        ? `${basePrompt}\n\nThe CI line is the overall pull request CI status. For the secrets line, use the individual atta-labs/secret-scan status on the judged head (${input.securityScanFact}) independently of the overall CI status. Only cite a pass when the individual status is pass.`
        : basePrompt
    const prompt =
      input.promptParagraph === undefined
        ? sharedPrompt
        : `${sharedPrompt}\n\n${input.promptParagraph(candidateInputPaths)}`
    const sourceTools = await input.beforeAttempt?.(dispatchRoleName)
    let handle: DispatchHandle
    try {
      handle = await withPromptFile(prompt, (promptFile) =>
        input.dispatch(dispatchRoleName, agent, prompt, {
          ...input.dispatchOptions,
          task,
          round: roundNum,
          promptFile,
          inputVersions: {
            manifestVersion: facts.manifest.manifestVersion ?? 2,
            objectivesVersion: facts.manifest.objectivesVersion,
            briefHash: facts.manifest.briefHash,
            rulingOrdinal: facts.manifest.rulingOrdinal,
            policyDigest: facts.manifest.policyDigest,
            pauseBoundRuling: facts.manifest.pauseBoundRuling ?? null
          },
          ...(scratchDir ? { cwd: scratchDir } : {}),
          // O1/O3: a Reviewer
          // dispatched by this driver is unattended the same way the
          // Developer is. No `resumeId`, ever: a reviewer runs on a fresh
          // session, and `dispatchRole` refuses one that asks to resume.
          unattended: true,
          // The reviewer's one tool, `read_source`, when the round has required sources.
          ...(sourceTools ? { devToolsBridge: sourceTools.bridge } : {})
        })
      )
    } finally {
      await sourceTools?.close()
    }
    await assertDispatchOrEscalate(
      handle,
      agent,
      false,
      false,
      role === 'reviewer' ? 'the reviewer' : 'the security reviewer'
    )
    lastHandle = handle
    input.afterAttempt?.(dispatchRoleName, handle)
    // The controller's own binding: nothing in it is read from the agent.
    const binding: ReviewBinding = {
      role: dispatchRoleName === 'security' ? 'security-reviewer' : 'code-reviewer',
      headSha: facts.manifest.headSha,
      manifestDigest: reviewManifestDigest(facts.manifest),
      objectiveIds: facts.resolvedObjectives.map((objective) => objective.id),
      runId,
      round: roundNum,
      attempt
    }
    const output = handle.reviewOutput
    const outcome = classifyReviewOutcome(
      {
        cancelled: handle.failureReason === 'signal',
        // The dispatcher refuses a reviewer resume before spawning, so a
        // run that reached here started fresh; stated, not assumed.
        resumed: false,
        terminal: output?.terminal ?? null,
        // The provider's own error text first — the only place an
        // exhausted context shows — then the dispatcher's failure code.
        errors: [...(output?.errors ?? []), ...(handle.failureReason ? [handle.failureReason] : [])],
        hasResult: output !== undefined && output.raw !== null,
        raw: output?.raw
      },
      binding
    )
    let accepted: ReviewResult
    if (outcome.kind === 'review') {
      accepted = outcome.result
    } else {
      // Only a blocked result already bound to this role, head and
      // manifest is ever read; a crossed or stale one is no review above.
      const blocked = outcome.blocked
      if (blocked === undefined || !reviewBlockerNeedsRuling(blocked.blocker.kind)) {
        log?.(`review_not_accepted: round=${roundNum} attempt=${attempt} role=${role} reason=${outcome.reason}`)
        lastMissing.push(
          `attempt ${attempt} (session ${handle.resumeId ?? '(unknown)'}): no review (${outcome.reason}) — ${outcome.detail}`
        )
        lastRejection = null
        continue
      }
      // A blocked result is still no review; the controller decides its
      // blocker needs the Principal, so the role's round outcome is an
      // escalation — accepted only after the same binding check a review
      // passes.
      accepted = blocked
    }
    log?.(
      `review_bound: round=${roundNum} attempt=${attempt} role=${role} status=${accepted.status} head=${binding.headSha} manifest=${binding.manifestDigest}`
    )
    // O6: the SAME one-fresh-retry treatment a missing result gets — a
    // result that breaks a rule every review is held to is retried once,
    // as a fresh dispatch, before it becomes a pause.
    try {
      const evidence = input.securityScanEvidence
      const review =
        role === 'security' &&
        accepted.status === 'completed' &&
        evidence &&
        opensNoneFoundClaim(accepted.summary) &&
        noneFoundClaimCitesScanCheck(accepted.summary, null)
          ? { ...accepted, summary: `${accepted.summary} — ${evidence}` }
          : accepted
      const verdict = buildVerdictFromReview(
        role,
        review,
        agent,
        task,
        handle,
        facts.manifest,
        input.policy,
        facts.resolvedObjectives,
        facts.deferralContext ?? {},
        input.securityScan ?? null
      )
      return { verdict, review: accepted }
    } catch (err) {
      if (!(err instanceof ReviewerResultRejected)) throw err
      input.onRejectedReview?.(accepted)
      lastRejection = err
      lastMissing.push(`attempt ${attempt}: no review (rejected) — ${err.message}`)
    }
  }
  if (lastRejection) throw lastRejection
  throw new ReviewerInfrastructureFailure(
    role,
    lastMissing,
    lastHandle?.effectId ?? null,
    lastHandle?.durationMs ?? null
  )
}
