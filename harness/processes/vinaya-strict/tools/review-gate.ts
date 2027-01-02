/**
 * Required pre-merge review gate. Blocks a
 * PR from merging unless a clean code-reviewer `APPROVE` verdict
 * AND a clean security-review `PASS` verdict both exist on the PR — the same
 * `extractCodeReviewVerdict`/`extractSecurityReviewVerdict` detection
 * (`verdict-extraction.ts`) the post-merge Archivist automation already runs,
 * now gated pre-merge and blocking instead of post-merge and advisory-only.
 *
 * Verdict comments are ONLY counted when their author is on the same
 * Principal list the waiver actor-check trusts (a security finding):
 * body-shape alone is never sufficient on a public repo. Unverified
 * comments are ignored, not fatal.
 *
 * A verified `vinaya/waiver:review` label (the exact actor-verification pattern,
 * `isWaiverLabelActorVerified` reused directly and parameterized by label —
 * see `waiver-label.ts`) lets a principal explicitly skip the requirement for
 * one PR. Label presence alone is never sufficient — only an actor-verified
 * label waives the gate, mirroring exactly.
 *
 * Reviewed-commit binding. A clean
 * verdict is no longer sufficient on its own — it must also cover the PR's
 * CURRENT head. Design record (the four questions this fix had to answer,
 * argued in full in the closing PR's body):
 *
 * 1. Commit sha, not tree hash. `headSha` is `gh pr view --json headRefOid`
 *    verbatim — one API call, no second fetch of a commit object's tree.
 *    Matches the Issue's own proposed fix shape and the hand-typed
 *    convention reviewers were already using ("Judged head: <sha>", never a
 *    tree hash). Cost accepted: a rebase or an empty amend that leaves the
 *    tree byte-identical still invalidates every verdict — no free pass for
 *    "the code didn't really change." That is the explicit trade for a
 *    single mental model ("a verdict covers an exact commit") over a cheaper
 *    but subtler one (two different code states could share a tree).
 * 2. Every push that changes `headRefOid` invalidates unconditionally — a
 *    rebase with an identical tree, a merge commit resolving a conflict
 *    elsewhere, and a genuine content-changing amend all produce a new sha
 *    and therefore a new required verdict. Only a push that does NOT change
 *    `headRefOid` at all (a body-only PR-description edit; a force-push that
 *    reproduces the exact same commit object) leaves an existing binding
 *    intact, because there is nothing for it to have gone stale against.
 * 3. `headSha` is REQUIRED on `ReviewGateInput`, not optional. An optional
 *    field that silently skips the binding check when absent is fail-open —
 *    exactly the defect class this task exists to close. Every caller
 *    (`bin/verify-review-gate.ts`, `harness/processes/vinaya-strict/checks/bin/check-review-gate.ts`)
 *    must supply it; the type system enforces that, not a runtime default.
 * 4. Fail-closed for the transition. The moment this merges, every verdict
 *    already posted on an open PR is unbound (it carries no `Judged head:`
 *    line) and the gate stops honouring it — expensive, and correct: an
 *    unbound verdict is exactly the property this task closes. The sanctioned
 *    escape for a PR already far along in review is the existing
 *    `vinaya/waiver:review` actor-verified label, applied by a principal, the
 *    same mechanism that already exists for any other one-off skip.
 *
 * Ruling-freshness binding. A
 * verdict is also bound to the newest PRINCIPAL RULING on the PR at cast
 * time, the same shape as the objectives-version binding above but with
 * `0` (never `null`) standing in for "nothing to bind against yet" — a
 * ruling's existence on a PR is never ambiguous the way an Issue's
 * objectives-cutover status is, so there is no "skip this binding" input
 * value here. `input.rulingOrdinal` is the caller-resolved newest ordinal
 * (`isBoundToRulings`, below); a verdict cast against an older ordinal, or
 * carrying no `Ruling ordinal:` line at all on a PR that now has one,
 * reads as unbound — a ruling posted after approval turns a previously
 * clean gate red until reviewers re-cast against it.
 *
 * This gate answers one question — are the required review verdicts present,
 * clean, and bound to what is being merged — and nothing else. It reads no
 * other check's result and no Test Plan tick-state; each of those is its own
 * check, owned elsewhere.
 *
 * Pure — no `fs`, no `fetch`, no `process.env`. The CLI shim
 * (`bin/verify-review-gate.ts`) resolves the PR's comments/labels/label-actor/
 * head sha via `gh` and calls `checkReviewGate`.
 */

import { isPrincipal, isWaiverLabelActorVerified, WAIVER_LABEL_REVIEW } from './task-contract/waiver-label'
import { DEFAULT_RELEASE_ACTOR } from './task-contract/release-actor'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict,
  type VerdictExtraction
} from './task-contract/verdict-extraction'
import {
  consequentialFindings,
  DEFAULT_REVIEW_POLICY,
  DEFERRAL_REASON_TEXT,
  type DeferredFinding,
  evaluateCodeReview,
  evaluateSecurityReview,
  type FindingDeferralContext,
  type PolicyFinding,
  type ReviewPolicy
} from './task-contract/review-policy'
import {
  compareManifest,
  isBoundToHead,
  policyDigest as computePolicyDigest,
  type EchoedManifest,
  type ReviewInputManifest
} from './task-contract/review-input-manifest'
import { type Objective, objectivesVersion } from './task-contract/objectives'

export type ReviewGateVerdict = 'pass' | 'fail'

export type ReviewGateResult = {
  verdict: ReviewGateVerdict
  reason: string
  waived: boolean
}

export type ReviewGateComment = {
  body: string
  /** The comment author's GitHub login, or `null` when the caller could not resolve one. */
  author: string | null
}

export type ReviewGateInput = {
  manifestVersion?: 2
  /** Every comment on the PR, with its author. */
  comments: ReviewGateComment[]
  /** Every label currently applied to the PR. */
  labels: string[]
  /** Actor of the most recent `vinaya/waiver:review` labeling timeline event, or `null` when none exists. */
  waiverLabelActor: string | null
  /**
   * The PR's current head commit sha (`gh pr view --json headRefOid`),
   * resolved from GitHub — never from local git, an env var, or the PR's own
   * checkout, all three of which a `pull_request`-triggered workflow's
   * PR-editable YAML could steer. REQUIRED, not optional: an omitted
   * head would have to mean either skip-the-binding-check (fail-open, the
   * exact defect this field exists to close) or unconditional-fail, and a
   * required field makes that choice a compile error instead of a runtime
   * default. Every verdict must cover this value to count as clean.
   */
  headSha: string
  /**
   * The Principal list for this evaluation — the repository's own
   * `vinaya.config.json` `principals` field, resolved by the caller before
   * calling in (never read from here; this stays pure). REQUIRED, with no
   * built-in fallback: a hardcoded Principal made the gate structurally
   * unpassable on any adopter repo — found live on a real client repo's
   * first dispatched task, the reviewer/security verdicts it already had
   * counted for nobody — so a caller that supplies no list is a compile
   * error, not a silent default.
   */
  principalAllowlist: string[]
  /**
   * The PATCH IDENTITY of a commit — `git diff <base>...<sha> | git patch-id
   * --stable`, truncated — or `null` when git cannot answer for that sha
   * (an unreachable commit after a force-push, a shallow clone, no git at
   * all). Supplied by the caller because this module is pure; omitted
   * entirely, the gate behaves exactly as before.
   *
   * Why a second binding at all: a verdict was judged, the branch merged
   * `origin/main` to clear a stale base, and the verdict died — for a merge
   * commit that changed not one line of the PR's own patch. Re-reviewing
   * an identical patch is a round spent proving nothing. Patch identity is
   * what a reviewer actually judged; the head sha is only its address.
   *
   * Two known limits, stated rather than papered over.
   *
   * A base that moved under an identical patch can carry a semantic conflict
   * the earlier review could not have seen, and this binding will still
   * hold. That is the same limit GitHub's own stale-review rule has, and CI
   * at the new head — a required check in its own right, never read from
   * here — is the guard for it.
   *
   * `git patch-id --stable` ignores whitespace, so a push that changes only
   * whitespace produces the same patch identity and KEEPS the verdict. That
   * is deliberate for reformatting, but it is not free: whitespace is
   * semantic in some languages and some string literals, so a push that is
   * whitespace-only to git can still change behaviour. Any change to
   * non-whitespace content produces a different identity and correctly drops
   * the verdict; only the whitespace-only case survives unreviewed.
   */
  patchIdOf?: (sha: string) => string | null
  /**
   * The current `objectivesVersion` of the list the PR is judged against
   * — the Issue's `objectivesOf`
   * build, or the PR body's own `## Objectives` section below the cutover,
   * resolved by the caller (never here; this stays pure). `null` means the
   * objectives binding is SKIPPED entirely — a pre-cutover Issue, no Issue at
   * all, or no objectives section resolvable — so the pre-cutover PR stock
   * keeps passing exactly as it did before this field existed. A non-null
   * value requires every clean verdict's own `extraction.objectivesVersion`
   * to equal it; a mismatch (including a verdict with no version line at
   * all) reads as unbound, the same fail-closed shape as a stale head.
   */
  objectivesVersion: string | null
  /**
   * The newest principal ruling ordinal on this PR — `0` when the PR carries no ruling at all, NEVER
   * `null`: unlike `objectivesVersion`, there is no "skip this binding"
   * case here — a PR either has rulings or it doesn't, and `0` says so.
   * Resolved by the caller (never here; this stays pure) by counting
   * principal-authored `<!-- vinaya:principal:ruling:<pr>-<k> -->` comments.
   * A verdict's own `extraction.rulingOrdinal` binds only when it equals
   * this value exactly — `null` (pre-cutover stock, no `Ruling ordinal:`
   * line at all) binds only when this value is `0`, the same "the PR truly
   * had nothing to see" case `isBoundToObjectives`'s `null`-current-version
   * skip covers for objectives, but expressed as equality rather than an
   * unconditional skip, since a ruling's existence is never ambiguous.
   */
  rulingOrdinal: number
  /** Ruling that authenticated the resumed pause preceding this review round. */
  pauseBoundRuling?: import('./task-contract/review-input-manifest').PauseBoundRuling | null
  /**
   * Which severities block is repository policy — resolved by the caller from the DEFAULT BRANCH's
   * `vinaya.config.json` (`resolveReviewPolicy(loadTrustAnchorConfig())`),
   * never from here (this stays pure) and never from the PR's own checkout,
   * so a change cannot lower its own threshold. Defaults to
   * `DEFAULT_REVIEW_POLICY` (`BLOCKER`/`HIGH`) when omitted — every existing
   * caller that predates this field is unaffected.
   */
  policy?: ReviewPolicy
  /**
   * The frozen brief's own hash at evaluation time — resolved by the caller (never here; this stays
   * pure) from the linked Issue's newest principal-authored frozen brief.
   * Optional, defaulting to `null` (skip the binding) when omitted — every
   * existing caller that predates this field is unaffected, the same
   * optional-with-fallback shape `patchIdOf`/`policy` already use above.
   * `null` (explicit, or via omission) means no frozen brief is resolvable
   * for this PR — nothing to bind against, so every verdict passes this
   * check unconditionally, the same "skip" meaning `objectivesVersion: null`
   * already carries.
   */
  briefHash?: string | null
  /**
   * The base commit the PR's candidate is judged against at evaluation time
   * (O1) — resolved by the caller (never
   * here; this stays pure) from the PR's base branch tip, the same
   * `origin/<baseRefName>` `patchIdOf` already diffs against. Optional,
   * defaulting to `null` (skip the base binding) when omitted — every existing
   * caller and every fixture that predates base identity is unaffected, the
   * same optional-with-fallback shape `patchIdOf`/`policy`/`briefHash` already
   * use. Bounded, not an always-checked equality: a base move under an exact
   * head sha invalidates, while a proven patch-identity rebase tolerates it —
   * see `compareManifest`'s own base rule.
   */
  baseSha?: string | null
  /**
   * O2/O3: the round's deferral rules, the SAME `FindingDeferralContext`
   * `classifyFinding` reads — resolved by the CALLER (this module stays pure,
   * no `git`, no glob, no forge read). The CI adapter builds it from the
   * previous round's head recovered off the loop's own published round markers
   * (the changed-line diff) and the task's `## Surface`. Optional, and its
   * absence is deliberately the fail-closed default the brief's own trap
   * names: with no context every in-Surface finding blocks exactly as it did
   * before this task — a gate that could not recover a previous round's head,
   * or a caller predating this field, never guesses a deferral. A supplied
   * context sets aside the findings the round could not act on and names each
   * in the gate's own output (O4).
   */
  deferralContext?: FindingDeferralContext
}

/** O4: one deferred finding as the gate's output names it — its original severity, its `file:line`, and why it was set aside, worded through the shared `DEFERRAL_REASON_TEXT`. */
function renderGateDeferred(deferred: readonly DeferredFinding<PolicyFinding>[]): string {
  if (deferred.length === 0) return ''
  const items = deferred
    .map((d) => {
      const where = d.finding.location && d.finding.location.length > 0 ? d.finding.location : '(no location)'
      return `${d.finding.severity} ${where} (${DEFERRAL_REASON_TEXT[d.reason]})`
    })
    .join('; ')
  return ` ${deferred.length} finding(s) deferred, not blocking this round: ${items}.`
}

/**
 * Branch names are contributor-controlled metadata, so none can exempt an
 * authority check. The former `plan/*` exemption assumed those branches
 * contained topology docs only; a contributor could put code on a branch
 * with that prefix and make the adapter exit before it fetched the PR. Keep
 * this exported predicate for API compatibility, but fail closed for every
 * branch. A future plan-only exemption would need server-derived changed-file
 * validation, not a name prefix.
 */
export function isReviewGateExemptBranch(_branch: string): boolean {
  return false
}

/**
 * `pass` when either (a) `vinaya/waiver:review` is present and actor-verified against
 * `input.principalAllowlist`, or (b) both verdicts are clean AND bound — code-reviewer
 * `APPROVE` (not `REQUEST_CHANGES`, not missing, not unclear) covering the PR's
 * current `headSha` — by that sha, or by an equal patch identity when
 * `patchIdOf` is supplied — and security-review `PASS` (not `FAIL`, not
 * missing, not unclear) covering it too, both also bound to the current
 * objectives version and the current newest ruling ordinal. `fail`
 * otherwise, naming exactly which verdict(s) are not clean or not bound to
 * the current head.
 *
 * Reviews and nothing else. No other check's result, and no Test Plan
 * tick-state, is an input here or may become one: every merge condition is
 * its own independent check, so that all green means mergeable, and a gate
 * that re-reported a sibling check's red answered a question it does not
 * own. Adding such an input back is a deliberate regression a dedicated
 * architecture test refuses.
 *
 * A verdict's own `VERDICT:` text is not, by itself, sufficient for "clean":
 * the comment's own FINDINGS block
 * is re-evaluated against `input.policy` (`evaluateCodeReview`/
 * `evaluateSecurityReview`, the process package's pure evaluator), and an
 * `APPROVE`/`PASS` beside a finding at or above the threshold reads as not
 * clean here regardless — a reviewer's own clean-sounding verdict never
 * overrides the evaluator.
 */
export function checkReviewGate(input: ReviewGateInput): ReviewGateResult {
  const { principalAllowlist } = input
  const waived = isWaiverLabelActorVerified({
    label: WAIVER_LABEL_REVIEW,
    labels: input.labels,
    labelActor: input.waiverLabelActor,
    principalAllowlist
  })
  if (waived) {
    return {
      verdict: 'pass',
      reason: `\`${WAIVER_LABEL_REVIEW}\` label is actor-verified — review requirement waived for this PR.`,
      waived: true
    }
  }

  // Verdict-AUTHOR verification (a security finding): on a public
  // repo any GitHub account can post a `VERDICT: APPROVE`-shaped comment, and
  // most-recent-clear-hit-wins extraction would let a forged later APPROVE
  // override a real earlier REQUEST CHANGES. Only comments whose author is on
  // the same Principal list the waiver's actor check already trusts
  // participate in verdict extraction; everything else — unknown authors and
  // unresolvable (`null`) ones alike — is IGNORED, never fatal, so a drive-by
  // comment cannot brick evaluation, only fail to count. Dispatched reviewer
  // agents post under the principal's own `gh` identity, so the legitimate
  // flow is unchanged.
  const verified = input.comments.filter((c) => isPrincipal(c.author, principalAllowlist))
  // Count only VERDICT-shaped ignored comments — deployment bots and ordinary
  // chat are also non-allowlisted, and counting them would imply forgery
  // where there is only noise (a review finding).
  const ignoredCount = input.comments.filter(
    (c) => !isPrincipal(c.author, principalAllowlist) && c.body.includes('VERDICT')
  ).length
  const verifiedBodies = verified.map((c) => c.body)

  const codeReview = extractCodeReviewVerdict(verifiedBodies)
  const security = extractSecurityReviewVerdict(verifiedBodies)
  const policy = input.policy ?? DEFAULT_REVIEW_POLICY
  // O3: a reviewer's own APPROVE/PASS never overrides the evaluator — clean
  // requires BOTH a clean text value AND the evaluator finding nothing at or
  // above policy in the comment's own FINDINGS block. A finding the text
  // claims to be clean beside is read as not clean here, regardless of what
  // the VERDICT: line says.
  //
  // `findingSeverities` is a bare regex extraction over a hand-typed
  // principal comment (`verdict-extraction.ts`'s `FINDING_SEVERITY_LINE`),
  // not validated output — `evaluateReviewFindings` throws on any token
  // outside the role's own scale. Every other refusal in this function
  // returns a named `fail` result; an uncaught throw here would crash the
  // check-run instead, on nothing worse than a typo in a manually-posted
  // comment. Caught and failed closed the same way.
  //
  // O1/O4: only CONSEQUENTIAL findings are evaluated — a finding the reviewer
  // marked `resolved` keeps its severity in the record but no longer blocks,
  // the SAME `consequentialFindings` filter `deriveCodeReviewVerdict` applies
  // before it derives APPROVE/PASS, so an APPROVE whose only blocking findings
  // are `resolved` passes the gate exactly as it made derivation approve. A
  // finding at or above the threshold in any other state — `open`,
  // `fix-claimed`, `reproduced`, or no state token — is untouched by the
  // filter and still blocks (O2).
  let codeReviewPolicyEvaluation: ReturnType<typeof evaluateCodeReview>
  let securityPolicyEvaluation: ReturnType<typeof evaluateSecurityReview>
  try {
    // O2/O3: the deferral context threads through unchanged when omitted — the
    // evaluation is then the plain prose-capped threshold check it was.
    codeReviewPolicyEvaluation = evaluateCodeReview(
      consequentialFindings(codeReview.findingSeverities),
      policy,
      input.deferralContext
    )
    securityPolicyEvaluation = evaluateSecurityReview(
      consequentialFindings(security.findingSeverities),
      policy,
      input.deferralContext
    )
  } catch (err) {
    return {
      verdict: 'fail',
      reason: `a verdict comment carries a finding severity this repository's policy does not recognize: ${err instanceof Error ? err.message : String(err)}`,
      waived: false
    }
  }
  const codeReviewTextClean = codeReview.value === 'APPROVE'
  const securityTextClean = security.value === 'PASS'
  const codeReviewPolicyClean = codeReviewPolicyEvaluation.outcome === 'clean'
  const securityPolicyClean = securityPolicyEvaluation.outcome === 'clean'
  const codeReviewClean = codeReviewTextClean && codeReviewPolicyClean
  const securityClean = securityTextClean && securityPolicyClean
  // task 4: ONE comparison — the same `compareManifest` the
  // loop's own publication self-check calls — behind every binding below,
  // rather than four separate hand-rolled predicates. `current` is this
  // evaluation's own manifest; each verdict's own echoed fields (read by
  // `extractCodeReviewVerdict`/`extractSecurityReviewVerdict` above) are
  // compared against it, never trusted as provenance on their own. Built
  // directly (not via `buildReviewInputManifest`, which hashes a caller
  // brief string) since the caller already resolved `briefHash` itself and
  // this module stays pure — no hashing of forge content here.
  const currentManifest: ReviewInputManifest = {
    ...(input.manifestVersion === undefined ? {} : { manifestVersion: input.manifestVersion }),
    headSha: input.headSha,
    baseSha: input.baseSha ?? null,
    briefHash: input.briefHash ?? null,
    objectivesVersion: input.objectivesVersion,
    rulingOrdinal: input.rulingOrdinal,
    pauseBoundRuling: input.pauseBoundRuling ?? null,
    policyDigest: computePolicyDigest(policy)
  }
  const codeReviewEchoed: EchoedManifest = {
    manifestVersion: codeReview.manifestVersion,
    headSha: codeReview.headSha,
    baseSha: codeReview.baseSha,
    briefHash: codeReview.briefHash,
    objectivesVersion: codeReview.objectivesVersion,
    rulingOrdinal: codeReview.rulingOrdinal,
    pauseBoundRuling: codeReview.pauseBoundRuling,
    policyDigest: codeReview.policyDigest
  }
  const securityEchoed: EchoedManifest = {
    manifestVersion: security.manifestVersion,
    headSha: security.headSha,
    baseSha: security.baseSha,
    briefHash: security.briefHash,
    objectivesVersion: security.objectivesVersion,
    rulingOrdinal: security.rulingOrdinal,
    pauseBoundRuling: security.pauseBoundRuling,
    policyDigest: security.policyDigest
  }
  const codeReviewBinding = compareManifest(codeReviewEchoed, currentManifest, input.patchIdOf)
  const securityBinding = compareManifest(securityEchoed, currentManifest, input.patchIdOf)
  const codeReviewBound = codeReviewBinding.head
  const securityBound = securityBinding.head
  const codeReviewObjectivesBound = codeReviewBinding.objectivesVersion
  const securityObjectivesBound = securityBinding.objectivesVersion
  const codeReviewRulingsBound = codeReviewBinding.rulingOrdinal
  const securityRulingsBound = securityBinding.rulingOrdinal

  // O4: every finding the deferral rules set aside this round, named in the
  // gate's own output whether it passes or fails — the deferred blockers are
  // exactly why an APPROVE beside them is still clean.
  const deferredNote = renderGateDeferred([
    ...codeReviewPolicyEvaluation.deferredFindings,
    ...securityPolicyEvaluation.deferredFindings
  ])

  if (codeReviewClean && codeReviewBinding.bound && securityClean && securityBinding.bound) {
    return {
      verdict: 'pass',
      reason: `code-reviewer verdict is a clean APPROVE and security-review verdict is a clean PASS, both covering head ${input.headSha}.${deferredNote}`,
      waived: false
    }
  }

  const problems: string[] = []
  if (!codeReviewTextClean) {
    problems.push(`code-reviewer verdict is not a clean APPROVE (found: ${codeReview.value})`)
  } else if (!codeReviewPolicyClean) {
    problems.push(
      `code-reviewer verdict says APPROVE but carries a finding (${codeReviewPolicyEvaluation.blockingFindings.map((f) => f.severity).join(', ')}) at or above this repository's code-review policy threshold (${policy.codeReviewThreshold}) — a reviewer's own APPROVE never overrides policy`
    )
  } else if (!codeReviewBound) {
    problems.push(
      `the newest code-review verdict covers ${codeReview.headSha ?? 'no recorded commit'}, head is ${input.headSha}`
    )
  } else if (!codeReviewBinding.base) {
    problems.push(
      `the newest code-review verdict was cast against base ${codeReview.baseSha ?? 'no recorded base'}, the PR's base is now ${currentManifest.baseSha ?? 'unresolved'} (a base-only change under an unchanged candidate — same patch text on a new base is not automatically equivalent)`
    )
  } else if (!codeReviewObjectivesBound) {
    problems.push(
      `the newest code-review verdict was cast against objectives version ${codeReview.objectivesVersion ?? 'none'}, the Issue's list is now ${input.objectivesVersion}`
    )
  } else if (!codeReviewRulingsBound) {
    problems.push(
      `the newest code-review verdict was cast against ruling ordinal ${codeReview.rulingOrdinal ?? 'none'}, a newer ruling (ruling ${input.rulingOrdinal}) is now posted on this PR`
    )
  } else if (!codeReviewBinding.briefHash) {
    problems.push(
      `the newest code-review verdict was cast against brief hash ${codeReview.briefHash ?? 'none'}, the frozen brief's current hash is ${currentManifest.briefHash ?? 'none'}`
    )
  } else if (!codeReviewBinding.policyDigest) {
    problems.push(
      `the newest code-review verdict was cast against review policy digest ${codeReview.policyDigest ?? 'none'}, this repository's current policy digest is ${currentManifest.policyDigest}`
    )
  } else if (!codeReviewBinding.manifestVersion) {
    problems.push(
      `the newest code-review verdict echoes manifest version ${codeReview.manifestVersion ?? 'none'}, the frozen review-input manifest is version ${currentManifest.manifestVersion ?? 'unversioned'}`
    )
  } else if (!codeReviewBinding.pauseBoundRuling) {
    problems.push(
      `the newest code-review verdict echoes pauseBoundRuling ${renderBinding(codeReview.pauseBoundRuling)}, the frozen review-input manifest binds ${renderBinding(currentManifest.pauseBoundRuling)}`
    )
  }
  if (!securityTextClean) {
    problems.push(`security-review verdict is not a clean PASS (found: ${security.value})`)
  } else if (!securityPolicyClean) {
    problems.push(
      `security-review verdict says PASS but carries a finding (${securityPolicyEvaluation.blockingFindings.map((f) => f.severity).join(', ')}) at or above this repository's security policy threshold (${policy.securityThreshold}) — a reviewer's own PASS never overrides policy`
    )
  } else if (!securityBound) {
    problems.push(
      `the newest security-review verdict covers ${security.headSha ?? 'no recorded commit'}, head is ${input.headSha}`
    )
  } else if (!securityBinding.base) {
    problems.push(
      `the newest security-review verdict was cast against base ${security.baseSha ?? 'no recorded base'}, the PR's base is now ${currentManifest.baseSha ?? 'unresolved'} (a base-only change under an unchanged candidate — same patch text on a new base is not automatically equivalent)`
    )
  } else if (!securityObjectivesBound) {
    problems.push(
      `the newest security-review verdict was cast against objectives version ${security.objectivesVersion ?? 'none'}, the Issue's list is now ${input.objectivesVersion}`
    )
  } else if (!securityRulingsBound) {
    problems.push(
      `the newest security-review verdict was cast against ruling ordinal ${security.rulingOrdinal ?? 'none'}, a newer ruling (ruling ${input.rulingOrdinal}) is now posted on this PR`
    )
  } else if (!securityBinding.briefHash) {
    problems.push(
      `the newest security-review verdict was cast against brief hash ${security.briefHash ?? 'none'}, the frozen brief's current hash is ${currentManifest.briefHash ?? 'none'}`
    )
  } else if (!securityBinding.policyDigest) {
    problems.push(
      `the newest security-review verdict was cast against review policy digest ${security.policyDigest ?? 'none'}, this repository's current policy digest is ${currentManifest.policyDigest}`
    )
  } else if (!securityBinding.manifestVersion) {
    problems.push(
      `the newest security-review verdict echoes manifest version ${security.manifestVersion ?? 'none'}, the frozen review-input manifest is version ${currentManifest.manifestVersion ?? 'unversioned'}`
    )
  } else if (!securityBinding.pauseBoundRuling) {
    problems.push(
      `the newest security-review verdict echoes pauseBoundRuling ${renderBinding(security.pauseBoundRuling)}, the frozen review-input manifest binds ${renderBinding(currentManifest.pauseBoundRuling)}`
    )
  }
  const ignoredNote =
    ignoredCount > 0
      ? ` ${ignoredCount} verdict-shaped comment(s) from authors outside the principal allowlist were ignored.`
      : ''

  return {
    verdict: 'fail',
    reason: `${problems.join('; ')}. A principal can apply an actor-verified \`${WAIVER_LABEL_REVIEW}\` label to skip this requirement, or post the missing/clean verdict comment(s).${ignoredNote}${deferredNote} A pull request made by hand gets its two reviews with \`vinaya vibe ship\`.`,
    waived: false
  }
}

/** The newest verdict comment of each review role, as posted; `null` for a role with none. */
export type PostedVerdictBodies = { reviewer: string | null; security: string | null }

/**
 * The newest principal-authored verdict comment of each role — the same
 * comment `checkReviewGate` reads each role's verdict from (the newest
 * candidate, clear or not), kept whole so the reviewers of a changed repair
 * can read the approvals and findings it carried.
 */
export function newestVerdictBodies(
  comments: readonly ReviewGateComment[],
  principalAllowlist: readonly string[]
): PostedVerdictBodies {
  const verified = comments.filter((c) => isPrincipal(c.author, principalAllowlist as string[])).map((c) => c.body)
  const newest = (extract: (bodies: string[]) => VerdictExtraction): string | null => {
    for (let i = verified.length - 1; i >= 0; i--) {
      const body = verified[i] as string
      if (extract([body]).danglingNote?.startsWith('no ') !== true) return body
    }
    return null
  }
  return { reviewer: newest(extractCodeReviewVerdict), security: newest(extractSecurityReviewVerdict) }
}

/**
 * Whether a pull request's posted approvals cover a repaired head: `carry` when
 * both still bind it — the head they judged itself (every other identity unchanged), or a repaired head (the same `compareManifest` the gate reads, with every
 * non-head field — brief, objectives, ruling, pause binding, manifest version,
 * policy — unchanged, and the pull request's own patch at the judged head and
 * at the repaired head carrying one patch identity); `interdiff` when every
 * non-head field still binds but the own patch changed, so only the change
 * between the two own patches needs judging; `none` otherwise, with why —
 * no approval pair, one that is not clean under policy, two verdicts that
 * judged different heads, a moved non-head field, or own patches git could
 * not compare (a missing object, an ambiguous merge base).
 *
 * Pure: the caller supplies `patchIdOf`, read from frozen git objects. The CI
 * gate never reads this decision — it recomputes the same binding itself.
 */
export type ApprovalCarryDecision =
  | { kind: 'carry'; judgedHead: string }
  | { kind: 'interdiff'; judgedHead: string }
  | { kind: 'none'; reason: string }

export function decideApprovalCarry(input: {
  verdicts: PostedVerdictBodies
  current: ReviewInputManifest
  policy: ReviewPolicy
  patchIdOf: (sha: string) => string | null
}): ApprovalCarryDecision {
  const { verdicts, current, policy } = input
  if (verdicts.reviewer === null || verdicts.security === null)
    return { kind: 'none', reason: 'no code-review and security-review verdict pair is posted' }
  const codeReview = extractCodeReviewVerdict([verdicts.reviewer])
  const security = extractSecurityReviewVerdict([verdicts.security])
  if (codeReview.value !== 'APPROVE' || security.value !== 'PASS')
    return {
      kind: 'none',
      reason: `the newest verdicts are ${codeReview.value} and ${security.value}, not APPROVE and PASS`
    }
  try {
    const code = evaluateCodeReview(consequentialFindings(codeReview.findingSeverities), policy)
    const sec = evaluateSecurityReview(consequentialFindings(security.findingSeverities), policy)
    if (code.outcome !== 'clean' || sec.outcome !== 'clean')
      return { kind: 'none', reason: 'an approval carries a finding at or above the review policy threshold' }
  } catch (err) {
    return {
      kind: 'none',
      reason: `a verdict's findings do not evaluate: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  const judgedHead = codeReview.headSha
  if (judgedHead === null || security.headSha === null || !isBoundToHead(security, judgedHead))
    return { kind: 'none', reason: 'the two verdicts do not name one judged head' }
  // The verdicts judged this very head: they cover it only when every identity — head, base, brief, objectives,
  // ruling, scope-ruling binding, manifest version and policy — still binds; a matching sha alone proves nothing.
  const sameHead = isBoundToHead(codeReview, current.headSha)
  const echoed = (v: VerdictExtraction): EchoedManifest => ({
    manifestVersion: v.manifestVersion,
    headSha: v.headSha,
    baseSha: v.baseSha,
    briefHash: v.briefHash,
    objectivesVersion: v.objectivesVersion,
    rulingOrdinal: v.rulingOrdinal,
    ...(v.pauseBoundRuling === undefined ? {} : { pauseBoundRuling: v.pauseBoundRuling }),
    policyDigest: v.policyDigest
  })
  const bindings = [codeReview, security].map((v) => compareManifest(echoed(v), current, input.patchIdOf))
  const moved = (
    ['briefHash', 'objectivesVersion', 'rulingOrdinal', 'pauseBoundRuling', 'manifestVersion', 'policyDigest'] as const
  ).filter((field) => bindings.some((binding) => !binding[field]))
  if (moved.length > 0)
    return { kind: 'none', reason: `the review inputs moved since the approvals: ${moved.join(', ')}` }
  if (sameHead) {
    if (bindings.every((binding) => binding.bound)) return { kind: 'carry', judgedHead }
    return { kind: 'none', reason: `the verdicts judged ${current.headSha}, but its review inputs moved since` }
  }
  const judged = input.patchIdOf(judgedHead)
  const repaired = input.patchIdOf(current.headSha)
  if (judged === null || repaired === null)
    return { kind: 'none', reason: 'the own patches at the judged and the repaired head could not be compared' }
  if (judged === repaired && bindings.every((binding) => binding.bound)) return { kind: 'carry', judgedHead }
  return { kind: 'interdiff', judgedHead }
}

/**
 * What a vibe review judges: `change` — only the change between the pull request's own patch at the commit both
 * approvals name (`judgedHead`) and its own patch at the current head, with those approvals; `whole` — the whole pull
 * request, with why.
 *
 * `interdiff` is `null` when the two own patches carry the same lines: the code is unchanged and only the outcomes
 * the approvals never judged (`newObjectiveIds`) are new. `judgedObjectives` is how many of today's outcomes, from the
 * first, the approvals judged word for word and in order.
 */
export type VibeReviewScope =
  | {
      kind: 'change'
      judgedHead: string
      interdiff: string | null
      judgedObjectives: number
      newObjectiveIds: string[]
    }
  | { kind: 'whole'; reason: string }

/** A full commit id, as every rendered verdict writes its judged head. */
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/**
 * Whether a vibe review may judge only the change since the newest approval pair, or must judge the whole pull
 * request. A vibe review is its only caller: the review loop keeps `decideApprovalCarry` above, which never judges
 * new work by its change, and the merge gate reads neither decision.
 *
 * `change` only when every condition holds, in this order; the first that fails is the `whole` reason:
 * no `full` request; a code-review and a security-review verdict, `APPROVE` and `PASS`, clean under today's `policy`;
 * both naming one full commit, which is not the current head and from which the current head descends
 * (`isAncestor`); the scope ruling, its pause binding, the manifest version and the policy unchanged, compared by the
 * same `compareManifest` the gate reads; both naming one brief whose hash is among `frozenBriefHashes`, the briefs a
 * configured Principal froze on the Issue; both naming one outcomes version that is `objectivesVersion` of the first
 * `k ≥ 1` of today's `objectives`, today's whole list matching the current manifest; and both own patches readable.
 *
 * Pure: the caller supplies `isAncestor`, `patchIdOf` and `interdiff`, read from git against the base the manifest
 * froze (`ownPatchReader`). `null` from any of them is a whole review, never "no change": `interdiff` is read only
 * after both patches are, so its `null` there means the two own patches carry the same lines.
 */
export function decideVibeReviewScope(input: {
  full: boolean
  verdicts: PostedVerdictBodies
  current: ReviewInputManifest
  policy: ReviewPolicy
  objectives: readonly Objective[]
  frozenBriefHashes: readonly string[] | null
  isAncestor: (ancestor: string, head: string) => boolean | null
  patchIdOf: (sha: string) => string | null
  interdiff: (before: string, after: string) => string | null
}): VibeReviewScope {
  const whole = (reason: string): VibeReviewScope => ({ kind: 'whole', reason })
  const { verdicts, current, policy } = input
  if (input.full) return whole('a whole review was asked for with --full')
  if (verdicts.reviewer === null || verdicts.security === null)
    return whole('no code-review and security-review verdict pair is posted')
  const codeReview = extractCodeReviewVerdict([verdicts.reviewer])
  const security = extractSecurityReviewVerdict([verdicts.security])
  if (codeReview.value !== 'APPROVE' || security.value !== 'PASS')
    return whole(`the newest verdicts are ${codeReview.value} and ${security.value}, not APPROVE and PASS`)
  try {
    const code = evaluateCodeReview(consequentialFindings(codeReview.findingSeverities), policy)
    const sec = evaluateSecurityReview(consequentialFindings(security.findingSeverities), policy)
    if (code.outcome !== 'clean' || sec.outcome !== 'clean')
      return whole("an approval carries a finding at or above today's review policy threshold")
  } catch (err) {
    return whole(`a verdict's findings do not evaluate: ${err instanceof Error ? err.message : String(err)}`)
  }
  const judgedHead = codeReview.headSha
  if (judgedHead === null || judgedHead !== security.headSha || !FULL_COMMIT.test(judgedHead))
    return whole('the two approvals do not name one full commit')
  if (judgedHead === current.headSha) return whole(`the approvals already name the current head ${judgedHead}`)
  const descends = input.isAncestor(judgedHead, current.headSha)
  if (descends === null) return whole(`whether ${current.headSha} descends from ${judgedHead} could not be read`)
  if (!descends) return whole(`${current.headSha} does not descend from the approved commit ${judgedHead}`)
  const echoed = (v: VerdictExtraction): EchoedManifest => ({
    manifestVersion: v.manifestVersion,
    headSha: v.headSha,
    baseSha: v.baseSha,
    briefHash: v.briefHash,
    objectivesVersion: v.objectivesVersion,
    rulingOrdinal: v.rulingOrdinal,
    ...(v.pauseBoundRuling === undefined ? {} : { pauseBoundRuling: v.pauseBoundRuling }),
    policyDigest: v.policyDigest
  })
  const bindings = [codeReview, security].map((v) => compareManifest(echoed(v), current))
  const moved = (['rulingOrdinal', 'pauseBoundRuling', 'manifestVersion', 'policyDigest'] as const).filter((field) =>
    bindings.some((binding) => !binding[field])
  )
  if (moved.length > 0) return whole(`the review inputs moved since the approvals: ${moved.join(', ')}`)
  if (input.frozenBriefHashes === null) return whole("the Issue's frozen briefs could not be read")
  const brief = codeReview.briefHash
  if (brief === null || brief !== security.briefHash) return whole('the two approvals do not name one brief')
  if (!input.frozenBriefHashes.includes(brief))
    return whole(`the approvals name brief ${brief}, which no configured Principal froze on this Issue`)
  const approved = codeReview.objectivesVersion
  if (approved === null || approved !== security.objectivesVersion)
    return whole('the two approvals do not name one outcomes version')
  if (current.objectivesVersion === null || objectivesVersion([...input.objectives]) !== current.objectivesVersion)
    return whole("today's outcomes do not match the review input")
  let judgedObjectives = 0
  for (let k = 1; k <= input.objectives.length && judgedObjectives === 0; k++) {
    if (objectivesVersion(input.objectives.slice(0, k)) === approved) judgedObjectives = k
  }
  if (judgedObjectives === 0)
    return whole('an outcome the approvals judged is no longer there word for word and in the same order')
  if (input.patchIdOf(judgedHead) === null || input.patchIdOf(current.headSha) === null)
    return whole(`the own patches at ${judgedHead} and at ${current.headSha} could not both be read`)
  return {
    kind: 'change',
    judgedHead,
    interdiff: input.interdiff(judgedHead, current.headSha),
    judgedObjectives,
    newObjectiveIds: input.objectives.slice(judgedObjectives).map((objective) => objective.id)
  }
}

/** A ruling binding as the gate's failure text names it: `<ruling>|<pause>|<digest>`, `(none)`, or `(absent)` when no slot was echoed at all. */
function renderBinding(
  binding: import('./task-contract/review-input-manifest').PauseBoundRuling | null | undefined
): string {
  if (binding === undefined) return '(absent)'
  return binding === null ? '(none)' : `${binding.rulingId}|${binding.pauseId}|${binding.contentDigest}`
}

/**
 * Exported so a caller can cheaply pre-check the branch BEFORE paying for
 * whatever it takes to resolve `expectedAuthor` — resolving that value is a
 * network round-trip (`resolveReleaseActor(loadTrustAnchorConfig())`) that
 * must not run on every ordinary PR just because it is one of three
 * arguments to `isChangesetsReleasePr`. Found live in code review:
 * evaluating it inline as a function argument runs it unconditionally,
 * regardless of branch, since JS evaluates arguments eagerly.
 */
export const CHANGESET_RELEASE_BRANCH = 'changeset-release/main'

/**
 * The stock Changesets flow's default identity — a release PR opened by
 * `changesets/action` using the ambient `GITHUB_TOKEN` shows this as its
 * author. Only a SANE DEFAULT for adopters who haven't configured
 * `releaseActor` — never assume it matches any specific repo's real setup.
 * A repo that opens release PRs with a custom PAT (this repo's own
 * `RELEASE_TOKEN`, `.github/workflows/release.yml`) has a DIFFERENT real PR
 * author (the token's owner) and must set `releaseActor` in its
 * `vinaya.config.json`.
 */
export { DEFAULT_RELEASE_ACTOR }

/**
 * True only for the Changesets release PR. `branch` and `author` must both
 * match — `branch` alone is not a trust boundary, an attacker can push a
 * branch literally called `changeset-release/main`. `expectedAuthor` is
 * caller-resolved, never hardcoded here — this ships in the published
 * `@attalabs/vinaya` package, and hardcoding any one identity would be
 * correct for at most one adopter's release-token setup. Callers resolve it
 * via `resolveReleaseActor(loadTrustAnchorConfig())`, falling back to
 * `DEFAULT_RELEASE_ACTOR`.
 *
 * This predicate is pure and trust-agnostic about ITS OWN inputs — the
 * caller is entirely responsible for where `branch`/`author` come from.
 * `check-body-bare-digits.ts` is the one caller, and only reachable in
 * production from `vinaya-body-checks.yml`'s `pull_request_target` job:
 * `branch`/`author` there come from a live `gh pr view <PR_NUMBER>` fetch,
 * with `PR_NUMBER` itself sourced from `github.event.pull_request.number` —
 * an expression evaluated from the workflow file on the DEFAULT BRANCH, a
 * pull request cannot edit that file to substitute a different literal
 * (the same `pull_request_target` boundary `vinaya-review.yml` already
 * uses). Found live: the identical exemption on a plain
 * `pull_request` trigger let an attacker redirect `PR_NUMBER`/`BRANCH` to
 * any already-approved PR by the configured release actor — verified no
 * env-var or git-state signal inside that trigger type is a safe anchor,
 * which is why this predicate never runs there again.
 */
export function isChangesetsReleasePr(branch: string, author: string | null, expectedAuthor: string): boolean {
  return branch === CHANGESET_RELEASE_BRANCH && author === expectedAuthor
}
