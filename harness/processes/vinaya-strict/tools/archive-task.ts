import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue'
/**
 * Post-merge Archivist provenance assembly. Pure — no `fs`, no `fetch`, no `process.env`. The CLI shim
 * (`bin/archive-task.ts`) resolves the merged PR via `gh`, gathers
 * `MergedPrFacts`, and calls these functions.
 *
 * The cardinal constraint (`harness/processes/vinaya-strict/retrospecting/archivist/doctrine.md`): ASSEMBLE, never
 * author. Every provenance field is copied from a fact the merge already
 * froze — the PR body, PR metadata, or PR comments. A field whose source
 * fact is absent becomes a DANGLING entry, never an inferred or defaulted
 * value. Field/heading shapes below mirror the live provenance comments
 * posted by hand on real PRs.
 */

import { hasLabel } from './task-contract/forge/labels'
import { PROVENANCE_HEADING, PROVENANCE_HEADINGS, REGION_PREFIXES } from './legacy-markers'
import { type AnchorField, anchoredRegion, stripCode } from '@harness/kernel/gates/checks/anchored-region'
import { prHeaderRegion } from './task-contract/brief-validation'
import { readTierFromPrBody } from './task-contract/pr-tier'
import { parseTaskBranchIdentity } from './task-contract/task-branch-identity'
import { extractCodeReviewVerdict, extractSecurityReviewVerdict } from './task-contract/verdict-extraction'

export type MergedPrFacts = {
  number: number
  headRefName: string
  body: string
  mergedAt: string
  mergeSha: string
  comments: string[]
  /**
   * The task Issue's frozen `vinaya:brief:v1` comment URL (`dispatchTask`) —
   * the brief's permanent home now that it no
   * longer lives in this PR body at all. `null` when the CLI shim
   * (`bin/archive-task.ts`) could not resolve one — no Issue to close, no
   * `vinaya:brief:v1` comment on it (a pre-cutover task, or one dispatched by
   * hand), or the lookup itself failed — never defaulted to a guess.
   * Optional so a caller assembling `MergedPrFacts` without this task's
   * change still type-checks; `buildProvenanceBlock` treats an absent field
   * exactly like an explicit `null`.
   */
  briefCommentUrl?: string | null
}

/**
 * null when headRefName is not task/<tranche>/<taskId> or task/issue-<n>.
 *
 * This is ONE of two independent eligibility signals for provenance —
 * the branch-name pattern — not the only one. A PR that closes a
 * tranche-labeled Issue from a non-`task/*` branch (e.g. a small ad-hoc
 * `fix/*` cleanup that finally attaches `Closes #N` to a task whose real
 * work already shipped elsewhere) is EQUALLY eligible: the CLI shim
 * (`bin/archive-task.ts`) additionally checks the closed Issue's own
 * `vinaya/tranche:*` label via `gh issue view --json labels` and proceeds if
 * either signal is present. `buildProvenanceBlock` already tolerates a
 * `null` ref (falls back to a branch-name task label), so this function's
 * only remaining job is the branch-name half of that OR — it is no longer
 * the sole gate. (Confirmed gap: a task whose Issue carried a
 * `vinaya/tranche:*` label was closed by a `fix/*`-branch PR;
 * branch-name-only detection silently skipped provenance forever.)
 *
 * `tranche: null` for a backlog Issue's `task/issue-<n>` branch —
 * `taskId` is the Issue number itself, so this signal alone
 * makes a backlog task's PR eligible for provenance, with no
 * `vinaya/tranche:*` label needed at all.
 */
export function taskRefFromBranch(branch: string): { tranche: string | null; taskId: string } | null {
  const ref = parseTaskBranchIdentity(branch)
  if (!ref) return null
  return ref.kind === 'issue'
    ? { tranche: null, taskId: String(ref.issueNumber) }
    : { tranche: ref.tranche, taskId: ref.taskId }
}

/**
 * The eligibility decision itself, pulled out as a pure function so it's
 * testable without mocking `gh` — the CLI shim (`bin/archive-task.ts`) does
 * only the I/O (resolve `ref`, fetch the closed Issue's labels) and hands
 * both facts here. True when EITHER signal holds: a real task-branch `ref`,
 * or the closed Issue's own labels carry an `vinaya/tranche:*` tag.
 */
export function isEligibleForProvenance(
  ref: { tranche: string | null; taskId: string } | null,
  issueLabels: string[]
): boolean {
  if (ref !== null) return true
  return hasLabel('tranche', issueLabels)
}

/**
 * true when any comment already carries the provenance heading at the start of
 * a line (idempotency, scoped to this PR). A comment that only quotes the
 * heading inside a sentence — a ruling explaining a missing close-out — is not
 * a provenance block, so it must not make the post skip.
 */
export function hasProvenance(comments: string[]): boolean {
  return comments.some((c) =>
    c.split('\n').some((line) => PROVENANCE_HEADINGS.some((heading) => line.trimEnd().startsWith(heading)))
  )
}

/**
 * Tolerant field reader: accepts `Field:` and `**Field:**`, line-anchored,
 * searched ONLY in the header region (shared with `brief-validation.ts`'s
 * gate — gate and archivist read the same region, so a body that passes the
 * gate can't produce a DANGLING field here). Whole-body scanning is the
 * regression from a real first live run, where a prose sentence *about* the
 * `Ticket:` field in a later section was extracted as the field's value.
 *
 * When `anchor` is given and the body carries that anchor pair
 * (`anchored-region.ts`, task 30), the pair replaces the header region as the
 * one place the field is read from — same recognition the gate side
 * (`checkProjectField`) uses, preserving gate/archivist parity.
 */
function extractField(body: string, labelPattern: string, anchor?: AnchorField): string | null {
  const anchored = anchor !== undefined ? anchoredRegion(body, anchor, REGION_PREFIXES) : null
  const region = anchored ?? prHeaderRegion(body)
  const re = new RegExp(`^(?:\\*\\*)?\\s*${labelPattern}\\s*(?:\\*\\*)?\\s*:\\s*(?:\\*\\*)?\\s*([^\\n·]+)`, 'im')
  const m = region.match(re)
  if (!m) return null
  const value = (m[1] as string).trim()
  return value.length > 0 ? value : null
}

/** Assemble the block purely from frozen facts; absent facts become DANGLING entries. */
export function buildProvenanceBlock(facts: MergedPrFacts): {
  block: string
  issue: number | null
  dangling: string[]
} {
  const ref = taskRefFromBranch(facts.headRefName)
  const dangling: string[] = []

  const { issue, extraIssues, outsideHeader } = extractIssue(facts.body, REGION_PREFIXES)
  if (issue === null) {
    dangling.push('no `Closes #N` found in PR body — Issue field is DANGLING, no Issue will be closed')
  }
  if (outsideHeader) {
    dangling.push(
      `\`Closes #${issue}\` was found outside the PR body's header block — the canonical form places it before the first \`##\` heading`
    )
  }
  if (extraIssues.length > 0) {
    dangling.push(
      `PR body references additional Issues (${extraIssues.map((n) => `#${n}`).join(', ')}) beyond the first — closing only #${issue}, the rest are flagged, not closed`
    )
  }

  const tier = readTierFromPrBody(facts.body)
  if (tier === null) dangling.push('no `Tier:` field found in PR body — Tier field is DANGLING')

  if (issue !== null && (facts.briefCommentUrl ?? null) === null) {
    dangling.push(`no \`vinaya:brief:v1\` comment resolved for Issue #${issue} — Brief field is DANGLING`)
  }

  const project = extractField(facts.body, 'Project(?:\\(s\\))?', 'PROJECT')
  if (!project) dangling.push('no `Project:` field found in PR body — Project(s) field is DANGLING')

  const forField = extractField(facts.body, 'For')
  if (!forField) dangling.push('no `For:` field found in PR body — Model/agent field is DANGLING')

  const codeReview = extractCodeReviewVerdict(facts.comments)
  if (codeReview.danglingNote) dangling.push(codeReview.danglingNote)

  const security = extractSecurityReviewVerdict(facts.comments)
  if (security.danglingNote) dangling.push(security.danglingNote)

  const ticket = extractField(facts.body, 'Ticket') ?? 'none'

  const taskLabel = ref
    ? ref.tranche !== null
      ? `task ${ref.taskId} (tranche ${ref.tranche})`
      : `task (backlog Issue #${ref.taskId})`
    : `task (branch ${facts.headRefName})`

  const lines = [
    `${PROVENANCE_HEADING.current} — ${taskLabel}`,
    `- Issue:        ${issue !== null ? `#${issue}  (closed by merge)` : 'DANGLING — no Closes #N in PR body'}`,
    `- Tier:         ${tier !== null ? tier : 'DANGLING — no Tier field in PR body'}`,
    `- Brief:        ${facts.briefCommentUrl ?? 'DANGLING — no vinaya:brief:v1 comment resolved for this task'}`,
    `- Project(s):   ${project ?? 'DANGLING — no Project field in PR body'}`,
    `- Model/agent:  ${forField ?? 'DANGLING — no For field in PR body'}`,
    `- Code review:  ${codeReview.value}`,
    `- Security:     ${security.value}`,
    `- Ticket:       ${ticket}`,
    `- Merged:       ${facts.mergeSha} at ${facts.mergedAt}`
  ]

  if (dangling.length > 0) {
    lines.push('', `DANGLING: ${dangling.join('; ')}`)
  }

  return { block: lines.join('\n'), issue, dangling }
}
