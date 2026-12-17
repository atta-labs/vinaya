/**
 * Which severities block is repository policy. One pure evaluator behind every site that derives, accepts, or
 * judges a review verdict — `review post`'s derivation and its contradiction
 * check, the dev-review-loop's assessment of a round and its publication
 * self-check, and the merge gate — so no path applies a weaker rule than
 * another.
 *
 * Pure — no `fs`, no `fetch`, no `process.env`, no config read, no agent
 * call. The caller resolves the effective policy once (`resolveReviewPolicy`,
 * `harness/processes/vinaya-strict/integration/config/compose.ts`) and passes it in; this module never reads
 * config itself (Traps to avoid).
 *
 * One ordered scale per role, one threshold per scale — never booleans per
 * severity, never two copies of one threshold (Traps to avoid). A finding AT
 * OR ABOVE the threshold (i.e. at the threshold's own rank, or a more severe
 * rank preceding it on the scale) blocks; everything below it does not.
 */

import { DOCTRINE_MAP, doctrineRepoPath } from '../doctrine/doctrine-map'

export const CODE_REVIEW_SEVERITY_ORDER = ['BLOCKER', 'MAJOR', 'MINOR'] as const
export type CodeReviewSeverity = (typeof CODE_REVIEW_SEVERITY_ORDER)[number]

export const SECURITY_SEVERITY_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const
export type SecuritySeverity = (typeof SECURITY_SEVERITY_ORDER)[number]

/** The dev-review-loop's own round cap, default — replaces the `assess-round.ts` constant this once was; overridable via `reviewPolicy.maxRounds` in `vinaya.config.json`. */
export const DEFAULT_MAX_ROUNDS = 3

/**
 * The dev-review-loop's own wall-clock budget for one task, in minutes —
 * default, overridable via `reviewPolicy.maxTaskMinutes`. Three hours: long
 * enough that no honest multi-round task has ever needed more, short enough
 * that a loop nobody is watching cannot spend a night on one task.
 *
 * The round cap above bounds review ROUNDS, and nothing bounded the time
 * between them: a loop can spend hours pushing, rebasing and retrying without
 * the round number ever advancing, so the cap it would eventually hit is one
 * it never reaches. This budget bounds the whole task instead, whatever the
 * time went to.
 */
export const DEFAULT_MAX_TASK_MINUTES = 180

/**
 * How long the version-2 ready push's test run may take before it is stopped, in minutes — default, overridable via
 * `reviewPolicy.readyPushTimeoutMinutes`. A large core change can select over a hundred test files, which one
 * machine runs serially while CI shards the same work, so a repository or a machine that needs longer says so.
 */
export const DEFAULT_READY_PUSH_TIMEOUT_MINUTES = 20

/** An omitted policy means today's behaviour: code review at `BLOCKER`, security at `HIGH`, `DEFAULT_MAX_ROUNDS` rounds, `DEFAULT_MAX_TASK_MINUTES` minutes. */
export const DEFAULT_REVIEW_POLICY: ReviewPolicy = {
  codeReviewThreshold: 'BLOCKER',
  securityThreshold: 'HIGH',
  maxRounds: DEFAULT_MAX_ROUNDS,
  maxTaskMinutes: DEFAULT_MAX_TASK_MINUTES,
  readyPushTimeoutMinutes: DEFAULT_READY_PUSH_TIMEOUT_MINUTES
}

export type ReviewPolicy = {
  codeReviewThreshold: CodeReviewSeverity
  securityThreshold: SecuritySeverity
  /**
   * The dev-review-loop's own round cap — repository policy, not a hardcoded
   * constant. Resolved once per loop run, same trust class as the two
   * thresholds above. NOT part of `policyDigest` (`review-input-manifest.ts`):
   * a round cap bounds how long the loop runs, never whether a finding in an
   * already-cast verdict blocks, so changing it must not invalidate a verdict.
   */
  maxRounds: number
  /**
   * The dev-review-loop's own wall-clock budget for one task, in minutes,
   * measured from the loop's first recorded start for that task rather than
   * from any one driver process's own start. `0` turns the budget off —
   * the one value that disables a bound rather than tightening it, so a
   * repository that would rather bound only rounds can say so explicitly
   * instead of setting a number large enough to never fire.
   *
   * Same trust class and same resolution point as the fields above: read from
   * the default branch, resolved once per loop run. Like `maxRounds`, NOT part
   * of `policyDigest` (`review-input-manifest.ts`): the budget bounds how long
   * the loop runs, never whether a finding in an already-cast verdict blocks.
   */
  maxTaskMinutes: number
  /**
   * How long the version-2 ready push's test run may take, in minutes, before the run is stopped and paused for a
   * person. Same trust class and resolution point as the fields above: read from the default branch. Like them, NOT
   * part of `policyDigest` (`review-input-manifest.ts`): it bounds how long the loop runs, never whether a finding
   * in an already-cast verdict blocks. Absent reads as `DEFAULT_READY_PUSH_TIMEOUT_MINUTES`.
   */
  readyPushTimeoutMinutes?: number
}

/** The minimal shape the evaluator needs — every real finding type (review-post.ts's `Finding`, a gate-side severity-only extraction) satisfies it. `location` is optional so a caller with no location to report (an older extraction shape) still type-checks; such a finding is simply never prose-capped (O5, below). */
export type PolicyFinding = { severity: string; location?: string }

/**
 * A location shaped like a real file reference — a path ending in a
 * `.<ext>` segment, optionally followed by `:<line>` — the shape every
 * `findings.txt` location actually takes (`SEVERITY|file:line|description`).
 * `/\bcomment\b/i` alone matches `comment` as a plain substring, so a real
 * test file whose NAME happens to contain the word
 * (`harness/processes/vinaya-strict/tools/pull-request/bin/pr-create-brief-comment.test.ts`) would be
 * wrongly treated as "the finding's location is a comment" and capped to
 * `MINOR` — and a source or test file is never capped. Gating the comment
 * pattern on "does NOT also look like a real
 * file" closes this: a genuine PR/review-comment location the reviewer
 * writes (`PR comment`, `a review comment`, bare `comment`) never carries a
 * file extension, so it is unaffected.
 */
const FILE_SHAPED_LOCATION = /\.[a-zA-Z0-9]{1,10}(:\d+)?\s*$/

/**
 * `true` when `location` names the
 * PR body or a PR/review comment — prose surfaces this evaluator caps at
 * `MINOR` before counting a finding toward the blocking threshold, regardless
 * of the severity the reviewer actually reported. Each of these, gated on
 * `FILE_SHAPED_LOCATION` below: a real file
 * whose own name happens to contain one of these words or phrases —
 * `harness/processes/vinaya-strict/tools/pull-request/bin/pr-create-brief-comment.test.ts`, or any of the
 * repo's own `pr-body-*.md` fixtures — is a source or test file, never
 * prose, no matter which of these patterns its path text also matches. The
 * role-doctrine pattern (the doctrine map's role files under `harness/processes/vinaya-strict/`) is deliberately NOT in this group and is checked
 * separately, ungated: it IS a real file, and is still prose by this task's
 * own design (see `isProseLocation` below).
 */
const PROSE_LOCATION_PATTERNS = [/\bpr\s*body\b/i, /\bcomment\b/i] as const

/** A role doc IS a file, yet still counts as prose — the one deliberate exception the file-shape gate never applies to. */
const ROLE_FILE_LOCATION = new RegExp(
  `(^|\\/)(?:${DOCTRINE_MAP.filter((entry) => entry.key.startsWith('roles/'))
    .map((entry) => doctrineRepoPath(entry.key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})`,
  'i'
)

export function isProseLocation(location: string): boolean {
  if (ROLE_FILE_LOCATION.test(location)) return true
  return isBodyOrCommentLocation(location)
}

/** The PR body or a PR/review comment — the prose locations that are not repository files, unlike a role file. */
function isBodyOrCommentLocation(location: string): boolean {
  if (FILE_SHAPED_LOCATION.test(location)) return false
  // A path separator makes the location a repository path, however its last
  // segment is spelled: an extensionless `.../comment` is a file, not a comment.
  // A reference with spaces (`PR body: Test Plan/Evidence`) is still prose.
  if (location.includes('/') && !/\s/.test(location.trim())) return false
  return PROSE_LOCATION_PATTERNS.some((pattern) => pattern.test(location))
}

/** One whitespace-separated token that is a repository file path: a directory separator, or a bare file name with a known extension, optionally with `:line`. */
const REPOSITORY_PATH_TOKEN =
  /^[\w@.~-]*(?:\/[\w@.~+-]+){2,}(?::\d+)?$|^[\w@.~-]+\/[\w@~+-]+\.[\w]{1,10}(?::\d+)?$|^[\w@~-][\w@.~-]*\.(?:tsx?|jsx?|mjs|cjs|json|md|ya?ml|sh|toml|css|html|sql|txt)(?::\d+)?$/

/**
 * `true` when `evidence` cites a repository file path other than a role file
 * (a role file stays prose, so it never counts). Wrapping quotes, brackets
 * and trailing sentence punctuation are stripped from each token first. It
 * keeps a `NOT MET` objective that names a real file from being reclassified
 * as prose just because the same evidence also mentions the PR body or a
 * comment.
 */
export function evidenceNamesRepositoryPath(evidence: string): boolean {
  return evidence
    .split(/\s+/)
    .map((token) => token.replace(/^[("'`[]+/, '').replace(/[)"'`\],;.]+$/, ''))
    .some((token) => token.length > 0 && REPOSITORY_PATH_TOKEN.test(token) && !ROLE_FILE_LOCATION.test(token))
}

/** `true` when objective `evidence` names only prose (a PR body section, a comment or a role file) and no other repository file path anywhere. */
export function isProseOnlyEvidence(evidence: string): boolean {
  if (evidenceNamesRepositoryPath(evidence)) return false
  if (ROLE_FILE_LOCATION.test(evidence)) return true
  return PROSE_LOCATION_PATTERNS.some((pattern) => pattern.test(evidence))
}

/**
 * The severity every prose-located finding is evaluated at, regardless of
 * scale — literally `'MINOR'`, not "the bottom rung of whichever scale
 * applies": on the code-review scale this is the least severe rank; on the
 * security scale `'MINOR'` is not a member at all, so `blockingSeverities`'s
 * `Set` never contains it and a prose-located security finding never blocks
 * under any configured threshold. Exported so callers rendering a capped
 * finding's effective severity (never its own reported one) share this one
 * literal rather than a second copy of it.
 */
export const PROSE_CAP_SEVERITY = 'MINOR'

/** A finding that would block under the plain threshold but this round cannot act on — carried out of the evaluator so the summary and gate can report it (O4). */
export type DeferredFinding<F extends PolicyFinding> = { finding: F; reason: DeferralReason }

export type PolicyEvaluation<F extends PolicyFinding> = {
  outcome: 'clean' | 'blocked'
  /** The findings responsible for blocking — `[]` iff `outcome === 'clean'`. */
  blockingFindings: F[]
  /**
   * The findings that WOULD have blocked but were set aside this round by the
   * unchanged-line or out-of-Surface rule (O4). Always `[]` when no
   * `FindingDeferralContext` was supplied — every existing caller that passes
   * none sees exactly the outcome it did before this task, a deferral list
   * that is simply empty.
   */
  deferredFindings: DeferredFinding<F>[]
}

/**
 * Every severity on `scale` at or above `threshold`'s own rank — `scale`
 * ordered most-to-least severe, so this is the prefix of `scale` ending at
 * `threshold` inclusive. Throws if `threshold` is not on `scale`: an unknown
 * threshold value is a caller defect, never silently treated as "nothing
 * blocks" or "everything blocks."
 */
export function blockingSeverities(scale: readonly string[], threshold: string): string[] {
  const idx = scale.indexOf(threshold)
  if (idx === -1) {
    throw new Error(`blockingSeverities: threshold "${threshold}" is not one of ${scale.join(' > ')}`)
  }
  return scale.slice(0, idx + 1)
}

/** Why a finding that WOULD block under the plain threshold is set aside for this round instead — reported, never silently dropped (O4). */
export type DeferralReason = 'unchanged-line' | 'outside-surface'

/**
 * O4's human-readable prose for each `DeferralReason` — the one place the
 * machine reason is worded for a reader, so the round summary
 * (`render-summary.ts`) and the merge gate (`review-gate.ts`) name a deferral
 * identically rather than each spelling it their own way.
 */
export const DEFERRAL_REASON_TEXT: Record<DeferralReason, string> = {
  'unchanged-line': 'unchanged line',
  'outside-surface': 'outside the Surface'
}

/** A would-block finding set aside because a Principal ruling dismissed its region; carried on a classification, never on a recorded deferral. */
export const DISMISSED_DEFERRAL = 'dismissed' as const

/**
 * The single verdict `classifyFinding` returns:
 *   - `'blocking'` — at or above threshold, in the Surface, on a changed line
 *     (or the round-1/no-previous-head case where the unchanged-line rule does
 *     not apply), or a security finding at or above HIGH the unchanged-line
 *     rule never defers;
 *   - `'deferred'` — WOULD block, but this round cannot act on it: on a file
 *     outside the Surface the branch did not change (any round, O3) or on a line that did not change since the
 *     previous round's head (round 2 on, O2). `deferralReason` names which;
 *   - `'non_blocking'` — below threshold, or a prose-located finding capped to
 *     `PROSE_CAP_SEVERITY` (O5). Never deferred: it was never going to block,
 *     so there is nothing to report as set-aside.
 */
export type FindingPolicyOutcome = 'blocking' | 'deferred' | 'non_blocking'

export type FindingClassification = {
  outcome: FindingPolicyOutcome
  /** Set iff `outcome === 'deferred'`; `null` otherwise. */
  deferralReason: DeferralReason | typeof DISMISSED_DEFERRAL | null
  /** Set only for a `'dismissed'` deferral: the ruling and the concern it dismissed, worded for a reader. */
  deferralNote?: string
}

/** The ruling and concern of the dismissed region a finding's file lies in. */
export type DismissedHit = { ruling: string; concern: string }

/**
 * The round-dependent facts the deferral rules need, supplied by the caller
 * (never resolved here — this module stays pure, no `git`, no glob, no forge
 * read). Each predicate is OPTIONAL, and its absence is the "rule inactive"
 * case, not "rule fails":
 *
 *   - `changedLine` — active only from round 2 on, and only when the caller
 *     could recover the previous round's head: `changedLine(location)` is
 *     `true` when the finding's own line changed between the previous round's
 *     head and the current head (a file-level finding on a file that changed
 *     counts as changed — the caller's own predicate decides this, per the
 *     brief's own trap). Undefined means the unchanged-line rule (O2) is NOT
 *     applied at all — round 1 has no previous head, and a CI gate that cannot
 *     recover one treats every in-Surface finding as blocking rather than
 *     guessing. Never inferred here from a `false` return.
 *   - `inSurface` — `inSurface(location)` is `true` when the finding's file is
 *     covered by the task's `## Surface` `in:` list.
 *   - `changedFile` — `changedFile(location)` is `true` when the task branch
 *     changed the finding's file (its merge-base diff names it).
 *
 *     The out-of-Surface rule (O3) needs BOTH: it defers only a finding on a
 *     file the Surface does not cover AND the branch did not change. A changed
 *     file beyond the Surface is recorded in the pull request and reviewed
 *     like any change, so its finding counts at its reported severity. Either
 *     predicate undefined means this caller cannot tell, so the rule is not
 *     applied — never a silent "everything is out of Surface."
 */
export type FindingDeferralContext = {
  changedLine?: (location: string) => boolean
  inSurface?: (location: string) => boolean
  changedFile?: (location: string) => boolean
  /**
   * The dismiss-finding ruling region the finding's file lies in, or `null`. Matched on the file path alone, never on
   * the finding's wording. A would-block finding in a dismissed region is deferred in any round, a security finding
   * at or above HIGH included, because the Principal named that region.
   */
  dismissed?: (location: string) => DismissedHit | null
}

/** The file part of a finding location (`file:line`, `file:a-b`, or a bare path), without a leading `./`. */
function locationFilePath(location: string): string {
  return location
    .trim()
    .replace(/:\d+(?:-\d+)?$/, '')
    .replace(/^(\.\/)+/, '')
}

/** A `FindingDeferralContext.dismissed` predicate over regions: a file, or a folder whose files lie under it. */
export function makeDismissedPredicate(
  regions: readonly { path: string; concern: string; ruling: string }[]
): (location: string) => DismissedHit | null {
  return (location) => {
    const file = locationFilePath(location)
    // A location that climbs out with `..` names no file a region can be trusted to cover.
    if (file.split('/').includes('..')) return null
    for (const r of regions) {
      if (file === r.path || file.startsWith(`${r.path}/`)) return { ruling: r.ruling, concern: r.concern }
    }
    return null
  }
}

/**
 * A security finding at or above HIGH — the one exception to the
 * unchanged-line rule (O2): it blocks wherever it sits, even on a line the
 * round did not touch. Derived from the security scale so it is exactly
 * `CRITICAL` and `HIGH`; those two severities exist on no other scale, so
 * membership alone identifies a security finding of that rank without needing
 * to know which scale the caller passed. The out-of-Surface rule (O3) carries
 * NO such exception — a finding on an unchanged file outside the Surface never
 * blocks, security or not — so this is consulted only on the unchanged-line
 * path below.
 */
const SECURITY_HIGH_AND_ABOVE: readonly string[] = blockingSeverities(SECURITY_SEVERITY_ORDER, 'HIGH')

/**
 * The ONE function that decides whether a review finding blocks this round —
 * O1's single rule, behind the merge gate (`review-gate.ts`) and the loop's
 * own classifier (`reviewer-dispatch.ts`) alike, so neither keeps its own
 * copy. Pure, and total: it applies, in order,
 *
 *   1. the prose cap (O5) — a PR-body / comment / role-file location is
 *      evaluated at `PROSE_CAP_SEVERITY`, so it can never reach the threshold;
 *   2. the threshold — below it, `'non_blocking'` (never deferred: a finding
 *      that was never going to block is not "set aside", it simply passes);
 *   3. the out-of-Surface rule (O3) — a would-block finding whose file the
 *      Surface `in:` does not cover AND the task branch did not change is
 *      `'deferred'`, ANY round; a changed file beyond the Surface is reviewed
 *      like any change and blocks at its reported severity; a PR-body or
 *      comment location is no file, so neither this rule nor the next ever
 *      defers it;
 *   4. the unchanged-line rule (O2) — from round 2 on (`context.changedLine`
 *      present), a would-block finding on an unchanged line is `'deferred'`,
 *      EXCEPT a security finding at or above HIGH, which blocks anyway.
 *
 * The finding's own reported severity is never mutated — only how it counts
 * toward this round's block decision is (Traps to avoid: "retain reported
 * severity separately from the incoming prose cap").
 */
export function classifyFinding(
  finding: PolicyFinding,
  scale: readonly string[],
  threshold: string,
  context: FindingDeferralContext = {}
): FindingClassification {
  if (!scale.includes(finding.severity)) {
    throw new Error(`classifyFinding: severity "${finding.severity}" is not one of ${scale.join(' > ')}`)
  }
  const location = finding.location
  const effectiveSeverity = location !== undefined && isProseLocation(location) ? PROSE_CAP_SEVERITY : finding.severity
  const wouldBlock = blockingSeverities(scale, threshold).includes(effectiveSeverity)
  if (!wouldBlock) return { outcome: 'non_blocking', deferralReason: null }

  // A locatable would-block finding — every deferral rule below needs a
  // location to test. A finding carrying none (an older extraction shape with
  // no `file:line`) can be tested by neither rule, so it blocks, the
  // fail-closed default this task's own trap names for an unrecoverable case.
  // The PR body or a comment is no repository file either: no Surface glob
  // and no diff ever covers it, yet the Developer edits it directly, so
  // neither deferral rule applies to it — it is capped above, never set aside.
  const hasLocation = location !== undefined && location.length > 0 && !isBodyOrCommentLocation(location)

  // A region the Principal dismissed by ruling: deferred in any round, before every other rule.
  if (hasLocation && context.dismissed) {
    const hit = context.dismissed(location as string)
    if (hit !== null) {
      return {
        outcome: 'deferred',
        deferralReason: DISMISSED_DEFERRAL,
        deferralNote: `dismissed by ruling ${hit.ruling}: ${hit.concern}`
      }
    }
  }

  // O3 first: a finding on a file outside the Surface that the branch did not
  // change never blocks, in ANY round, with no security exception — so it is
  // decided before the unchanged-line rule. A file the branch changed is
  // reviewed whatever the Surface says.
  if (
    hasLocation &&
    context.inSurface &&
    context.changedFile &&
    !context.inSurface(location as string) &&
    !context.changedFile(location as string)
  ) {
    return { outcome: 'deferred', deferralReason: 'outside-surface' }
  }

  // O2: the unchanged-line rule, active only when the caller supplied a
  // changed-line predicate (round 2 on, previous head recovered). A security
  // finding at or above HIGH is the one exception and blocks regardless.
  if (hasLocation && context.changedLine && !SECURITY_HIGH_AND_ABOVE.includes(effectiveSeverity)) {
    if (!context.changedLine(location as string)) {
      return { outcome: 'deferred', deferralReason: 'unchanged-line' }
    }
  }

  return { outcome: 'blocking', deferralReason: null }
}

/**
 * The one pure evaluator. Takes validated findings and an effective
 * policy threshold on an ordered severity scale; returns the outcome and the
 * findings responsible for blocking. Throws if any finding's own severity is
 * not on `scale` — findings reaching this function are expected to already
 * be validated against the same scale (`parseFindingsFile`, a gate-side
 * extraction), so an unrecognized severity here is a caller defect, not a
 * value to silently ignore.
 */
export function evaluateReviewFindings<F extends PolicyFinding>(
  findings: readonly F[],
  scale: readonly string[],
  threshold: string,
  context: FindingDeferralContext = {}
): PolicyEvaluation<F> {
  const blockingFindings: F[] = []
  const deferredFindings: DeferredFinding<F>[] = []
  for (const f of findings) {
    // `classifyFinding` throws on an unrecognized severity (a caller defect),
    // applies the prose cap (O5), and — when `context` carries them — the
    // out-of-Surface (O3) and unchanged-line (O2) rules. With no context it
    // reduces to the plain prose-capped threshold check this function was.
    const c = classifyFinding(f, scale, threshold, context)
    if (c.outcome === 'blocking') blockingFindings.push(f)
    // A dismissed-region deferral is neither blocking nor listed: the Principal already recorded the dismissal.
    else if (c.outcome === 'deferred' && c.deferralReason !== DISMISSED_DEFERRAL)
      deferredFindings.push({ finding: f, reason: c.deferralReason as DeferralReason })
  }
  return { outcome: blockingFindings.length > 0 ? 'blocked' : 'clean', blockingFindings, deferredFindings }
}

/**
 * O4: the SINGLE definition of "does this finding count toward policy." A
 * finding is consequential — evaluated by `evaluateReviewFindings` and able to
 * block — unless the reviewer marked it `resolved`. Any other state (`open`,
 * `fix-claimed`, `reproduced`) and a finding carrying no state token at all
 * stay consequential and still block (O2, fail-closed): only an explicit
 * `resolved` clears a finding from the gate, so a reviewer cannot clear a real
 * blocker by relabelling it anything else. Imported by verdict derivation
 * (`deriveCodeReviewVerdict`/`deriveSecurityVerdict`), the merge gate
 * (`checkReviewGate`), and the loop's publication self-check (`publishRound`)
 * alike, so the three can never disagree about the same verdict comment. The
 * re-review-state grammar itself is parsed once, by `parseFindingState`
 * (`verdict-extraction.ts`); this rule only decides what a parsed state means
 * for policy.
 */
export function isConsequentialFinding(finding: { state?: string | null }): boolean {
  return finding.state !== 'resolved'
}

/** Every consequential finding (see `isConsequentialFinding`), preserving order and element type. */
export function consequentialFindings<F extends { state?: string | null }>(findings: readonly F[]): F[] {
  return findings.filter((f) => isConsequentialFinding(f))
}

/** `evaluateReviewFindings` fixed to the code-review scale and `policy.codeReviewThreshold`. `context` threads the deferral rules through; omitted, the evaluation is the plain prose-capped threshold check it was. */
export function evaluateCodeReview<F extends PolicyFinding>(
  findings: readonly F[],
  policy: ReviewPolicy,
  context: FindingDeferralContext = {}
): PolicyEvaluation<F> {
  return evaluateReviewFindings(findings, CODE_REVIEW_SEVERITY_ORDER, policy.codeReviewThreshold, context)
}

/** `evaluateReviewFindings` fixed to the security scale and `policy.securityThreshold`. `context` threads the deferral rules through; omitted, the evaluation is the plain prose-capped threshold check it was. */
export function evaluateSecurityReview<F extends PolicyFinding>(
  findings: readonly F[],
  policy: ReviewPolicy,
  context: FindingDeferralContext = {}
): PolicyEvaluation<F> {
  return evaluateReviewFindings(findings, SECURITY_SEVERITY_ORDER, policy.securityThreshold, context)
}

/** The code-review scale's blocking subset under `policy` — `blockingSeverities(CODE_REVIEW_SEVERITY_ORDER, policy.codeReviewThreshold)`. */
export function codeReviewBlockingSeverities(policy: ReviewPolicy): string[] {
  return blockingSeverities(CODE_REVIEW_SEVERITY_ORDER, policy.codeReviewThreshold)
}

/** The security scale's blocking subset under `policy` — `blockingSeverities(SECURITY_SEVERITY_ORDER, policy.securityThreshold)`. */
export function securityBlockingSeverities(policy: ReviewPolicy): string[] {
  return blockingSeverities(SECURITY_SEVERITY_ORDER, policy.securityThreshold)
}

/**
 * `true` when `value` is one of `scale`'s own members — the runtime check
 * behind O1's "an unknown severity or threshold value refuses at config
 * load, never falls back." Exported so `harness/processes/vinaya-strict/integration/config/compose.ts`'s
 * `resolveReviewPolicy` can validate a configured threshold against the
 * SAME scale this module evaluates against, rather than a second copy.
 */
export function isKnownSeverity(scale: readonly string[], value: string): boolean {
  return scale.includes(value)
}
