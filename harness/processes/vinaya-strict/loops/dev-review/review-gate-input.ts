/**
 * The review gate's own input assembly — the one place a `ReviewGateInput` is
 * built for a real pull request, shared by every caller that needs the gate's
 * verdict.
 *
 * Two callers today, and the reason this is shared rather than copied: the
 * `review-gate` check (`checks/bin/check-review-gate.ts`, the thin adapter that
 * emits the check contract) and the dev-review-loop driver's own
 * "is this review concluded?" read (`dev-review-loop/journal-history.ts`). The
 * gate re-resolves repository policy and the principal allowlist from the
 * DEFAULT BRANCH's trust anchor (`loadTrustAnchorConfig`) and the branch's TRUE
 * head from the remote (`git ls-remote`, never `gh pr view`'s own `headRefOid`,
 * which can lag a push) — a second, hand-built copy of this assembly that read
 * the pull request's own checkout would let a change lower the threshold it is
 * judged against, so there is exactly one copy and both callers pass through
 * it. For the same reason the loop calls this and `checkReviewGate` in-process
 * rather than shelling out to `vinaya check review-gate`: a command never calls
 * a command.
 *
 * Failures are RETURNED, never thrown and never `process.exit`ed, because the
 * two callers owe different things on the same failure. The check must fail
 * closed — an unresolvable head, base, policy, objectives version or frozen
 * brief hash is a red `severity:infra` check, since each of those silently
 * `null`ed is a binding disarmed (the findings that established this are on the
 * individual resolvers below). The driver must degrade — its question is
 * whether a review has concluded, and a forge read that fails answers "not
 * concluded, keep going", never "crash the driver". `message` and
 * `agentRecoveryPrompt` therefore carry the check's own wording, and the check
 * is the caller that emits them.
 *
 * In CI the pull request, the task Issue's body and comments, and every
 * comment read of either come from the run's forge snapshot
 * (`forge-snapshot.ts`), written by a default-branch step of the same trusted
 * workflow; the driver's host has no `GITHUB_ACTIONS`, so its reads stay live.
 */

import type { ReviewGateFact } from '../../tools/dev-review-policy/journal-reconstruction'
import { execFileSync } from 'node:child_process'
import {
  briefHash,
  pauseBoundRulingDigest,
  type PauseBoundRuling
} from '../../tools/task-contract/review-input-manifest'
import {
  extractCodeReviewVerdict,
  extractPauseBoundRuling,
  extractSecurityReviewVerdict
} from '../../tools/task-contract/verdict-extraction'
import {
  isIssueNotFoundError,
  objectivesOf,
  objectivesVersion,
  resolveObjectivesSource
} from '../../tools/task-contract/objectives'
import { isPrincipal, isWaiverLabelActorVerified, WAIVER_LABEL_REVIEW } from '../../tools/task-contract/waiver-label'
import {
  newestScopeRulingOrdinal,
  parseRulingIdentity,
  principalRulingKindById,
  principalRulingTextById,
  type RulingComment
} from '../../tools/task-contract/ruling-ordinal'
import { parseDeveloperRoundMarker } from '../../tools/task-contract/review-status'
import { resolveNewestFrozenBrief } from '../../tools/task-contract/brief-validation'

import {
  checkReviewGate,
  newestVerdictBodies,
  type PostedVerdictBodies,
  type ReviewGateInput
} from '../../tools/review-gate'
import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue'
import { REGION_PREFIXES } from '../../tools/legacy-markers'
import {
  loadTrustAnchorConfig,
  PRINCIPALS_FIX,
  PrincipalsUnresolvedError,
  resolveGateCutovers,
  resolveReviewPolicy,
  resolveTrustedPrincipals
} from '../../integration/config/compose.js'
import {
  incompleteForgeSnapshot,
  snapshotComments,
  snapshotIssue,
  snapshotPullRequest
} from '@harness/kernel/adapters/code-host/github/forge-snapshot.js'
import { fetchFromOrigin, ownPatchIdAt } from '@harness/kernel/connectors/git/patch-id.js'

export type PrView = {
  number: number
  comments: { body: string; author?: { login?: string } | null }[]
  labels: { name: string }[]
  headRefName: string
  headRefOid: string
  baseRefName: string
  body: string
}

/** One unresolvable input fact, in the `review-gate` check's own words — the check emits it; the driver reads it as "the gate could not be evaluated". */
export type ReviewGateInputFailure = {
  message: string
  agentRecoveryPrompt: string
}

export type ReviewGateInputAssembly =
  | { ok: true; input: ReviewGateInput }
  | { ok: false; failure: ReviewGateInputFailure }

function failure(message: string, agentRecoveryPrompt: string): { ok: false; failure: ReviewGateInputFailure } {
  return { ok: false, failure: { message, agentRecoveryPrompt } }
}

function fetchPr(prNumber: number): PrView | null {
  const fromSnapshot = snapshotPullRequest(prNumber)
  if (fromSnapshot !== null) {
    const comments = snapshotComments(prNumber)
    return comments === null ? null : { ...fromSnapshot, comments }
  }
  try {
    const out = execFileSync(
      'gh',
      ['pr', 'view', String(prNumber), '--json', 'number,comments,labels,headRefName,headRefOid,baseRefName,body'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    return JSON.parse(out) as PrView
  } catch {
    return null
  }
}

/** `gh issue view <n> --json body --jq .body` — mirrors `verify-brief.ts`'s `fetchIssueBodyForObjectives`; the run's forge snapshot in CI. */
function fetchIssueBodyForObjectives(issueNumber: number): string {
  const fromSnapshot = snapshotIssue(issueNumber)
  if (fromSnapshot !== null) return fromSnapshot.body
  return execFileSync('gh', ['issue', 'view', String(issueNumber), '--json', 'body', '--jq', '.body'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function fetchIssueCommentsForBrief(issueNumber: number): { body: string; author: string | null }[] {
  const fromSnapshot = snapshotComments(issueNumber)
  if (fromSnapshot !== null) return fromSnapshot.map((c) => ({ body: c.body, author: c.author?.login ?? null }))
  const out = execFileSync('gh', ['issue', 'view', String(issueNumber), '--json', 'comments'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const parsed = JSON.parse(out) as { comments: Array<{ body: string; author?: { login?: string } | null }> }
  return parsed.comments.map((c) => ({ body: c.body, author: c.author?.login ?? null }))
}

type Resolved<T> = { ok: true; value: T } | { ok: false; failure: ReviewGateInputFailure }

/**
 * The pause-bound ruling the newest review round was frozen with — never read
 * from the verdicts being judged. Before any reviewer runs, the loop posts
 * its round comment (`<!-- vinaya:developer:round-<n> -->`) carrying the frozen
 * manifest's `Pause-bound ruling:` line, which the loop itself took from the
 * resolution its resume consumed. This reads that line from the
 * latest principal-authored round comment with the highest round number, then
 * proves a non-empty binding against the forge: the one principal ruling
 * comment carrying the named ruling ordinal on the named pull request or Issue must exist, and its text must
 * hash to the recorded digest. Each verdict's own echo is then compared
 * against the value returned here, so two verdicts agreeing on a binding
 * other than the frozen one both fail.
 *
 * `null` (no ruling bound) only when the pull request carries no round
 * comment at all — a review cast by hand, outside the loop. Fails closed
 * when the newest round comment carries no binding line or when the named
 * ruling cannot be proven.
 */
export function resolveFrozenPauseBoundRuling(
  prNumber: number,
  comments: readonly { body: string; author: string | null }[],
  principalAllowlist: readonly string[],
  readIssueComments: (issueNumber: number) => { body: string; author: string | null }[]
): Resolved<PauseBoundRuling | null> {
  let newestRound = 0
  let recorded: PauseBoundRuling | null | undefined
  for (const comment of comments) {
    if (!isPrincipal(comment.author, principalAllowlist as string[])) continue
    const round = parseDeveloperRoundMarker(comment.body)
    if (round === null || round < newestRound) continue
    if (round > newestRound) {
      newestRound = round
    }
    recorded = extractPauseBoundRuling(comment.body)
  }
  if (newestRound === 0) return { ok: true, value: null }
  if (recorded === undefined) {
    return failure(
      `review-gate severity:infra — PR #${prNumber}'s round ${newestRound} comment does not record one frozen \`Pause-bound ruling:\` binding, so the verdicts' ruling binding cannot be checked against it.`,
      'Let the review loop run a fresh review round on this pull request (its round comment records the binding), then re-run `vinaya-check review-gate`.'
    )
  }
  if (recorded === null) return { ok: true, value: null }
  const identity = parseRulingIdentity(recorded.rulingId)
  if (identity === null) {
    return failure(
      `review-gate severity:infra — PR #${prNumber}'s round ${newestRound} comment binds ruling \`${recorded.rulingId}\`, which names no ruling marker.`,
      'Let the review loop run a fresh review round on this pull request, then re-run `vinaya-check review-gate`.'
    )
  }
  let rulingComments: readonly { body: string; author: string | null }[] = comments
  if (identity.target === 'issue') {
    try {
      rulingComments = readIssueComments(identity.ref)
    } catch (err) {
      return failure(
        `review-gate severity:infra — could not fetch Issue #${identity.ref}'s comments to prove ruling \`${recorded.rulingId}\`: ${(err as Error).message}`,
        'Confirm `gh auth status` passes and the Issue exists, then re-run `vinaya-check review-gate`.'
      )
    }
  }
  const text = principalRulingTextById(rulingComments, principalAllowlist, recorded.rulingId)
  if (text === null || pauseBoundRulingDigest(text) !== recorded.contentDigest) {
    return failure(
      `review-gate severity:infra — PR #${prNumber}'s round ${newestRound} comment binds ruling \`${recorded.rulingId}\`, but ${text === null ? 'no single principal ruling comment carries that ruling identity' : "that ruling's text does not hash to the recorded content digest"}.`,
      'A Principal ruling comment must never be edited or deleted once a round binds it; restore it, or let the review loop run a fresh round, then re-run `vinaya-check review-gate`.'
    )
  }
  return { ok: true, value: recorded }
}

/**
 * The frozen brief's own hash this PR is judged against — `null` in
 * exactly TWO cases: the PR closes no Issue (`extractIssue`,
 * resolved before any fetch), or that Issue's real, successfully-fetched
 * comment list carries no principal-authored frozen brief yet
 * (`resolveNewestFrozenBrief` returning `null` on genuine data, not on an
 * error). Every OTHER case — the fetch itself throwing (network error, `gh`
 * auth failure, malformed JSON) — is a returned failure the check fails
 * closed on (`severity:infra`, exit `1`), the identical fail-closed treatment
 * `resolveObjectivesVersion` already gives its own fetch failure, and for
 * the identical reason: `isBoundToBriefHash` treats a `null` current hash
 * as "skip the binding", so catching every exception into `null` would
 * collapse "the fetch failed" and "no brief was ever posted" into the same
 * permissive skip, letting a transient
 * `gh` hiccup at merge time silently disarm the whole brief-hash freshness
 * check, passing a PR whose frozen brief was actually superseded. Never
 * invoked when `waived` is `true`, so the waiver's own escape hatch stays
 * reachable even though this fails closed.
 */
function resolveBriefHash(pr: PrView, principalAllowlist: readonly string[]): Resolved<string | null> {
  const { issue } = extractIssue(pr.body, REGION_PREFIXES)
  if (issue === null) return { ok: true, value: null }
  let comments: { body: string; author: string | null }[]
  try {
    comments = fetchIssueCommentsForBrief(issue)
  } catch (err) {
    if (isIssueNotFoundError(err)) {
      return failure(
        `review-gate severity:infra — Issue #${issue} does not resolve via \`gh issue view\` — cannot verify the brief-hash binding for a PR whose linked Issue no longer exists.`,
        `Restore Issue #${issue}, fix \`Closes #N\` to name a real Issue, or have a principal apply the \`vinaya/waiver:review\` label, then re-run \`vinaya-check review-gate\`.`
      )
    }
    return failure(
      `review-gate severity:infra — could not fetch Issue #${issue}'s comments via \`gh issue view\` to resolve its frozen-brief hash: ${(err as Error).message}`,
      'Confirm `gh auth status` passes and the Issue number is correct, then re-run `vinaya-check review-gate`.'
    )
  }
  const frozen = resolveNewestFrozenBrief(comments, principalAllowlist as string[])
  return { ok: true, value: frozen ? briefHash(frozen.content) : null }
}

/**
 * The current `objectivesVersion` this PR is judged against.
 * `null` is returned in exactly ONE case: this PR was never subject to the
 * objectives obligation at all — an Issue genuinely below
 * `OBJECTIVES_SINCE_ISSUE` (checked first, unconditionally, before any fetch
 * — see below), or no Issue at all with no `## Objectives` section in the
 * body either. `checkReviewGate` reads that `null` as "skip the objectives
 * binding entirely", which is only safe when nothing was ever there to bind.
 *
 * Every OTHER case — an Issue at/above the cutover that no longer resolves,
 * a fetch failure, or objectives text that exists but no longer PARSES
 * (Issue's or body's) — is a returned failure the check fails closed on
 * (`severity:infra`, exit `1`). A security review found the prior version
 * returning a silent `null` for the first two of those: falling through to
 * the body's own section (or straight to `null`) whenever the linked Issue
 * came back "not found", and swallowing a parse failure into `null` in both
 * the Issue and body branches. Since `isBoundToObjectives` treats a `null`
 * current version as an unconditional match, that silent `null` let anyone
 * who can edit or delete the LINKED ISSUE (not necessarily anyone with PR
 * push access) disarm the objectives-version binding for an
 * already-cast verdict after the fact — exactly the staleness the binding
 * exists to catch. `vinaya review post`'s `resolveObjectivesForPr` already
 * refuses to POST a new verdict in every one of these identical cases
 * (`no objectives to judge against`); this resolver refuses to COUNT an
 * existing one clean for the same cases, closing the gap rather than
 * mirroring it. The two resolvers' Issue-vs-cutover branch order is
 * identical too — the prior version's missing early pre-cutover return let
 * it fall through to the body's own section for a pre-cutover Issue, which
 * could resolve a non-null version `review post` never rendered a matching
 * line for, permanently failing the gate on an otherwise-legitimate PR (the
 * same review's MEDIUM finding).
 *
 * Never invoked when an actor-verified `vinaya/waiver:review` label is
 * present, precisely so this fail-closed path cannot make the waiver's own
 * escape hatch unreachable for exactly the case the waiver exists to rescue:
 * a linked Issue that got deleted or renumbered.
 */
function resolveObjectivesVersion(pr: PrView, objectivesSinceIssue: number | null): Resolved<string | null> {
  const { issue } = extractIssue(pr.body, REGION_PREFIXES)
  const source = resolveObjectivesSource(pr.body, issue, objectivesSinceIssue)

  if (source.kind === 'none') return { ok: true, value: null }

  if (source.kind === 'issue') {
    let issueBody: string
    try {
      issueBody = fetchIssueBodyForObjectives(source.issue)
    } catch (err) {
      if (isIssueNotFoundError(err)) {
        return failure(
          `review-gate severity:infra — Issue #${source.issue} does not resolve via \`gh issue view\` — cannot verify the objectives-version binding for a PR whose linked Issue is at/above the objectives cutover.`,
          `Restore Issue #${source.issue}, fix \`Closes #N\` to name a real Issue, or have a principal apply the \`vinaya/waiver:review\` label, then re-run \`vinaya-check review-gate\`.`
        )
      }
      return failure(
        `review-gate severity:infra — could not fetch Issue #${source.issue}'s body via \`gh issue view\` to resolve its objectives version: ${(err as Error).message}`,
        'Confirm `gh auth status` passes and the Issue number is correct, then re-run `vinaya-check review-gate`.'
      )
    }
    const parsed = objectivesOf(issueBody)
    if (!parsed.ok) {
      return failure(
        `review-gate severity:infra — Issue #${source.issue}'s \`## Objectives\` section does not parse (${parsed.errors.join('; ')}) — cannot verify the objectives-version binding.`,
        `Fix Issue #${source.issue}'s \`## Objectives\` section, or have a principal apply the \`vinaya/waiver:review\` label, then re-run \`vinaya-check review-gate\`.`
      )
    }
    return { ok: true, value: objectivesVersion(parsed.objectives) }
  }

  // source.kind === 'body'
  const own = objectivesOf(pr.body)
  if (!own.ok) {
    return failure(
      `review-gate severity:infra — this PR body's own \`## Objectives\` section does not parse (${own.errors.join('; ')}) — cannot verify the objectives-version binding.`,
      "Fix the PR body's `## Objectives` section, or have a principal apply the `vinaya/waiver:review` label, then re-run `vinaya-check review-gate`."
    )
  }
  return { ok: true, value: objectivesVersion(own.objectives) }
}

function shaFromLsRemote(branch: string): string | null {
  try {
    const out = execFileSync('git', ['ls-remote', 'origin', `refs/heads/${branch}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
    const sha = out.split(/\s+/)[0] ?? ''
    return sha === '' ? null : sha
  } catch {
    return null
  }
}

function shaFromGhApi(branch: string): string | null {
  try {
    const out = execFileSync('gh', ['api', `repos/{owner}/{repo}/git/ref/heads/${branch}`, '--jq', '.object.sha'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
    return out === '' ? null : out
  } catch {
    return null
  }
}

/**
 * The base commit the PR's candidate is judged against — the PR's base
 * branch (`baseRefName`) resolved to its
 * current tip via the same `git ls-remote`/forge-ref path `resolveTrueHeadSha`
 * uses for the head. `null` on a genuine resolution failure, which the
 * assembly below turns into a returned failure — never a fallback to a
 * stale or attacker-suppliable value, the same fail-safe direction the head
 * resolution takes. The base branch NAME comes from `gh pr view`'s
 * `baseRefName` (server-side PR metadata), and only its tip sha is resolved
 * here, so a PR cannot steer this at a base it does not actually target.
 */
function resolveBaseSha(pr: PrView): string | null {
  return shaFromLsRemote(pr.baseRefName) ?? shaFromGhApi(pr.baseRefName)
}

/**
 * The branch's true head — `git ls-remote`, falling back to the forge's own
 * ref API when git is unavailable. `null` on a genuine resolution failure
 * (never a fallback to `pr.headRefOid`, which can lag a push). Logs to
 * stderr, never fails on its own, when `pr.headRefOid` disagrees with the
 * resolved true head.
 */
function resolveTrueHeadSha(pr: PrView): string | null {
  const trueSha = shaFromLsRemote(pr.headRefName) ?? shaFromGhApi(pr.headRefName)
  if (trueSha && pr.headRefOid && trueSha !== pr.headRefOid) {
    process.stderr.write(
      `Warning: PR #${pr.number}'s headRefOid (${pr.headRefOid}) disagrees with the true head ${trueSha} resolved from \`${pr.headRefName}\` — using the true head.\n`
    )
  }
  return trueSha
}

/**
 * The Principal list from the default branch's trust anchor — the one read
 * every caller in this module goes through. Throws `PrincipalsUnresolvedError`
 * when it cannot be read or names no Principal.
 */
function trustedPrincipals(): string[] {
  return resolveTrustedPrincipals()
}

type TimelineLabeledEvent = { event: string; actor?: { login: string } | null; label?: { name: string } | null }

function fetchWaiverLabelActor(prNumber: number, label: string): string | null {
  try {
    const out = execFileSync('gh', ['api', `repos/{owner}/{repo}/issues/${prNumber}/timeline`, '--paginate'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const events = JSON.parse(out) as TimelineLabeledEvent[]
    const matches = events.filter((e) => e.event === 'labeled' && e.label?.name === label)
    const last = matches[matches.length - 1]
    return last?.actor?.login ?? null
  } catch {
    return null
  }
}

/**
 * Every fact `checkReviewGate` judges PR `prNumber` on, assembled in the one
 * order the resolvers' own fail-closed guards depend on: the PR read, the
 * waiver label's actor, the true head, the base tip, the default-branch trust
 * anchor (the Principal list, refusing when it does not resolve, then the
 * policy), then — only when the waiver is NOT
 * actor-verified — the objectives version and the frozen brief hash.
 *
 * The waiver pre-check sits in front of those last two deliberately: both fail
 * closed, and calling either unconditionally would make a `gh` hiccup able to
 * block an actor-verified waiver's own escape hatch. Do not move either
 * resolver ahead of it.
 */
export function assembleReviewGateInput(prNumber: number): ReviewGateInputAssembly {
  // Given an incomplete forge snapshot the gate fails closed before any read
  // could fall back to the forge.
  const incomplete = incompleteForgeSnapshot()
  if (incomplete !== null) {
    return failure(
      `review-gate severity:infra — ${incomplete}`,
      'Re-run the whole workflow run so its pull request read step writes the snapshot again (its own log names the failed read), then re-run `vinaya-check review-gate`.'
    )
  }
  const pr = fetchPr(prNumber)
  if (!pr) {
    return failure(
      `review-gate severity:infra — could not fetch PR #${prNumber} via \`gh\`.`,
      'Confirm `gh auth status` passes and PR_NUMBER is correct, then re-run `vinaya-check review-gate`.'
    )
  }

  const labels = pr.labels.map((l) => l.name)
  const waiverLabelActor = labels.includes(WAIVER_LABEL_REVIEW)
    ? fetchWaiverLabelActor(prNumber, WAIVER_LABEL_REVIEW)
    : null

  const headSha = resolveTrueHeadSha(pr)
  if (!headSha) {
    return failure(
      `review-gate severity:infra — could not resolve PR #${prNumber}'s true head via \`git ls-remote\` or the forge's \`git/ref/heads\` API.`,
      'Confirm the branch still exists on origin and `gh auth status` passes, then re-run `vinaya-check review-gate`.'
    )
  }

  // The base branch NAME (`pr.baseRefName`) always exists for a real PR —
  // unlike `resolveBriefHash`/`resolveObjectivesVersion`'s `null`, which can
  // be a genuine "nothing to bind against" fact (no linked Issue, no frozen
  // brief posted yet), `resolveBaseSha` returning `null` here is ALWAYS a
  // resolution failure (both `git ls-remote` and the forge's ref API
  // failed), never a legitimate base-less case. Passing that failure through
  // as `baseSha: null` would make `compareManifest`'s own "nothing to bind
  // against" skip (`isBoundToBase`) silently revert the gate to base-blind
  // behavior on a transient `gh`/`git` hiccup — the same base-blind fallback
  // `resolveObjectivesVersion` already refuses. Fails closed the same way the
  // head resolution above does.
  const baseSha = resolveBaseSha(pr)
  if (!baseSha) {
    return failure(
      `review-gate severity:infra — could not resolve PR #${prNumber}'s base branch \`${pr.baseRefName}\`'s tip via \`git ls-remote\` or the forge's \`git/ref/heads\` API.`,
      'Confirm the base branch still exists on origin and `gh auth status` passes, then re-run `vinaya-check review-gate`.'
    )
  }

  // `principals` comes from GitHub's API (default-branch, server-side state),
  // never local git / the PR's checkout / any env var. The generated authority
  // workflows likewise execute only their explicit default-branch checkout;
  // PR metadata is input data, never the source of the gate implementation or
  // its trust anchors. See `loadTrustAnchorConfig` in lib/config.ts for the
  // three failed attempts that established the config half of this boundary.
  // The list has no built-in fallback: a repository that names no Principal,
  // or whose list cannot be read, cannot have a verdict or a waiver trusted,
  // so the gate fails closed here, before the waiver is checked.
  let principalAllowlist: string[]
  try {
    principalAllowlist = trustedPrincipals()
  } catch (err) {
    if (!(err instanceof PrincipalsUnresolvedError)) throw err
    return failure(
      `review-gate severity:infra — ${err.message}`,
      err.kind === 'not-configured'
        ? `Ask a Principal to ${PRINCIPALS_FIX}, then re-run \`vinaya-check review-gate\`.`
        : "Confirm `gh auth status` passes (in CI, that the job's token is not empty) and the forge is reachable, then re-run `vinaya-check review-gate`."
    )
  }
  const trustAnchorConfig = loadTrustAnchorConfig()

  // Which severities block is repository policy — resolved from the SAME
  // default-branch trust-anchor read as `principals`, never from the PR's own
  // checkout, so a change cannot lower its own threshold. `resolveReviewPolicy`
  // refuses (throws) on a present-but-unknown severity value — returned here as
  // an infra-severity failure, the same shape every other unresolvable
  // trust-anchor fact in this file already uses.
  let reviewPolicy: ReturnType<typeof resolveReviewPolicy>
  try {
    reviewPolicy = resolveReviewPolicy(trustAnchorConfig)
  } catch (err) {
    return failure(
      `review-gate severity:infra — ${err instanceof Error ? err.message : String(err)}`,
      "Fix `reviewPolicy` in the default branch's `vinaya.config.json` to a known severity on each role's own scale, then re-run `vinaya-check review-gate`."
    )
  }

  const waived = isWaiverLabelActorVerified({
    label: WAIVER_LABEL_REVIEW,
    labels,
    labelActor: waiverLabelActor,
    principalAllowlist
  })

  const comments = pr.comments.map((c) => ({ body: c.body, author: c.author?.login ?? null }))
  const resolvedPauseBoundRuling = waived
    ? ({ ok: true, value: null } as const)
    : resolveFrozenPauseBoundRuling(prNumber, comments, principalAllowlist, fetchIssueCommentsForBrief)
  if (!resolvedPauseBoundRuling.ok) return resolvedPauseBoundRuling

  // The Objectives cutover comes from the SAME default-branch trust anchor as
  // `principals`/`reviewPolicy` above, never the PR's own checkout, so a PR
  // cannot opt its own review out of objectives grading by editing the key. An
  // absent key resolves to `null` — objectives grading applies to every Issue,
  // from 1 (O1).
  const { objectivesSinceIssue } = resolveGateCutovers(trustAnchorConfig)
  const resolvedObjectivesVersion = waived
    ? ({ ok: true, value: null } as const)
    : resolveObjectivesVersion(pr, objectivesSinceIssue)
  if (!resolvedObjectivesVersion.ok) return resolvedObjectivesVersion

  const resolvedBriefHash = waived ? ({ ok: true, value: null } as const) : resolveBriefHash(pr, principalAllowlist)
  if (!resolvedBriefHash.ok) return resolvedBriefHash

  return {
    ok: true,
    input: {
      manifestVersion: 2,
      pauseBoundRuling: resolvedPauseBoundRuling.value,
      comments,
      labels,
      waiverLabelActor,
      principalAllowlist,
      headSha,
      // A verdict judged a PATCH; the head sha is only its address. A merge
      // from `main` or a rebase that leaves the pull request's own changed
      // lines untouched must not void a review that already read exactly
      // those changes. Recomputed here from the git objects themselves — the
      // base tip frozen above and each verdict's judged head, fetched from
      // origin — never from anything the driver recorded or posted.
      patchIdOf: (sha: string) => ownPatchIdAt(baseSha, sha, { fetch: fetchFromOrigin }),
      // The base identity the verdict is bound to — the PR's base branch tip,
      // resolved the same fail-safe way as the head. A base-only change under
      // an unchanged candidate invalidates; an equivalent rebase (patchIdOf
      // above proving the diff identical) still keeps.
      baseSha,
      objectivesVersion: resolvedObjectivesVersion.value,
      // The newest principal ruling ordinal on this PR — a pure count over the
      // comments already fetched above, so unlike `resolveObjectivesVersion`
      // this never fetches anything and never fails closed; it is computed
      // unconditionally, even under a waiver, since it can never itself be the
      // reason a resolution fails.
      rulingOrdinal: newestScopeRulingOrdinal(comments, principalAllowlist, prNumber),
      policy: reviewPolicy,
      briefHash: resolvedBriefHash.value
    }
  }
}

/**
 * The newest posted verdict comment of each review role on PR `prNumber`,
 * counted only when a Principal on the default branch's trusted list authored
 * it — the comments the gate itself reads (`newestVerdictBodies`). `null` when
 * the pull request or the trusted list cannot be read: no approval is carried
 * on a read that failed.
 */
export function readPostedReviewVerdicts(prNumber: number): PostedVerdictBodies | null {
  const pr = fetchPr(prNumber)
  if (pr === null) return null
  let principals: string[]
  try {
    principals = trustedPrincipals()
  } catch {
    return null
  }
  return newestVerdictBodies(
    pr.comments.map((c) => ({ body: c.body, author: c.author?.login ?? null })),
    principals
  )
}

/** A Principal `send-back` ruling the posted approvals do not yet bind: its ordinal and its text after the marker line. */
export type UnconsumedSendBack = { ordinal: number; text: string }

/**
 * The ruling ordinal a pair of posted approvals binds: the lower of the two verdicts' `Ruling ordinal:` lines, `0` for a
 * verdict that carries none or a role with no verdict at all.
 */
export function approvalsBoundOrdinal(posted: PostedVerdictBodies): number {
  const bound = (body: string | null, extract: typeof extractCodeReviewVerdict): number =>
    body === null ? 0 : (extract([body]).rulingOrdinal ?? 0)
  return Math.min(
    bound(posted.reviewer, extractCodeReviewVerdict),
    bound(posted.security, extractSecurityReviewVerdict)
  )
}

/**
 * Pure: the Principal `send-back` ruling on pull request `prNumber` that its posted approvals do not yet bind. The
 * approval-binding ordinal (`newestScopeRulingOrdinal`) is compared with the ordinal the approvals bind; when it is
 * newer, the ruling it names must be a send-back, read from its marker only (`principalRulingKindById`) and only from a
 * principal-authored comment. Any other kind at that ordinal, an ambiguous identity or an unreadable text is not a
 * send-back to act on: `null`.
 */
export function unconsumedSendBackOf(
  comments: readonly RulingComment[],
  principals: readonly string[],
  prNumber: number,
  posted: PostedVerdictBodies
): UnconsumedSendBack | null {
  const ordinal = newestScopeRulingOrdinal(comments, principals, prNumber)
  if (ordinal <= approvalsBoundOrdinal(posted)) return null
  const identity = `${prNumber}-${ordinal}`
  if (principalRulingKindById(comments, principals, identity) !== 'send-back') return null
  const text = principalRulingTextById(comments, principals, identity)
  return text === null ? null : { ordinal, text }
}

/**
 * The live read behind `unconsumedSendBackOf`: pull request `prNumber`'s comments and the Principal list from the
 * default branch's trust anchor. Throws when either cannot be read, so a caller never takes an unreadable forge for
 * "no send-back".
 */
export function readUnconsumedSendBack(prNumber: number): UnconsumedSendBack | null {
  const pr = fetchPr(prNumber)
  if (pr === null) throw new Error(`could not read pull request #${prNumber}'s comments`)
  const principals = trustedPrincipals()
  const comments = pr.comments.map((c) => ({ body: c.body, author: c.author?.login ?? null }))
  return unconsumedSendBackOf(comments, principals, prNumber, newestVerdictBodies(comments, principals))
}

/**
 * The review gate's verdict on PR `prNumber`'s CURRENT state — the driver's own
 * question, answered in-process (never by shelling out to `vinaya check
 * review-gate`) through the same assembly the check itself uses.
 *
 * `'unknown'` for every unevaluable case, each narrated once to stderr: an
 * unresolvable input fact (the assembly's own failure), or a thrown evaluation.
 * `'unknown'` is deliberately NOT `'fail'` — see `ReviewGateFact`'s own doc for
 * why the absence of an answer must not reopen a published review, and for why
 * the merge gate is unaffected either way (it fails closed on these same
 * facts). Never throws: this is a recovery aid, not a gate.
 */
export function reviewGateFactForCurrentState(prNumber: number): ReviewGateFact {
  try {
    const assembly = assembleReviewGateInput(prNumber)
    if (!assembly.ok) {
      process.stderr.write(
        `Note: PR #${prNumber}'s review gate could not be evaluated (${assembly.failure.message}) — reading the gate as unknown, which never reopens a published review.\n`
      )
      return 'unknown'
    }
    return checkReviewGate(assembly.input).verdict === 'pass' ? 'pass' : 'fail'
  } catch (err) {
    process.stderr.write(
      `Note: PR #${prNumber}'s review gate could not be evaluated (${err instanceof Error ? err.message : String(err)}) — reading the gate as unknown, which never reopens a published review.\n`
    )
    return 'unknown'
  }
}
