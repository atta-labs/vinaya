import { isEntryPoint } from '@harness/kernel/gates/checks/entry-point.js'
import { parseChangedLineRanges } from '@harness/kernel/connectors/git/changed-line-ranges'
/**
 * `vinaya review post` (fix/vinaya-review-post). A Reviewer submits
 * structured data — verdict, findings, role — and this command renders
 * `roles/reviewer.md`/`roles/security.md`'s exact bare-line template,
 * resolves the PR's real head itself, posts the comment, and refuses to
 * exit 0 unless its own post re-parses clean through the SAME
 * `extractCodeReviewVerdict`/`extractSecurityReviewVerdict` functions
 * `checkReviewGate` calls (`@attalabs/process-vinaya`'s `verdict-extraction.ts` —
 * reused, never re-implemented, so this command cannot silently drift from
 * what the merge gate actually checks).
 *
 * Why this exists: a Reviewer agent free-typing markdown into
 * `gh pr comment --body-file` can produce any shape, including a decorated
 * heading (`## Security Review — PASS`) the gate's line-anchored regex
 * cannot see at all — measured live, twice, with no pointer back to what was
 * wrong until CI went red minutes later. The fix is to remove the discretion
 * entirely: the caller supplies only per-field CONTENT (conformance prose,
 * a findings list, scan notes); every structural line (`VERDICT:`,
 * `Judged head:`) is rendered by this command's own code from validated
 * enum/sha inputs, never from a caller-supplied string.
 *
 * VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/verdict-extraction.ts contains:function firstFiveLines(comment: string): string {
 * VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/bin/review-post.ts contains:export function renderEscalationComment(input: EscalationInput): string {
 * VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/bin/review-post.ts contains:export function checkRenderedComment(body: string, expectation: RenderExpectation): RenderCheckResult {
 * Before any post reaches the forge, `checkRenderedComment` runs the exact
 * same extractors over the rendered text and refuses (exit `2`) unless
 * exactly the intended verdict comes back and the other role's extractor
 * finds nothing — a zero-network dry run of the same shape check
 * self-verification performs after posting. This check, not the render's
 * construction, is what actually makes free caller text (a finding,
 * `--scope`, `--summary`) safe: `verdict-extraction.ts` reads only a
 * comment's first FIVE lines (a ruling widened this window from three
 * lines to five), and `renderCodeReviewComment`/
 * `renderSecurityComment`'s caller fields never OPEN one of those lines —
 * they only trail a fixed, renderer-owned label already on the line. The
 * one field this does NOT hold for is `renderEscalationComment`'s
 * `--summary`: pre-cutover, it becomes line 5 outright, unprefixed, so a
 * summary whose own first line happened to read `VERDICT: APPROVE` would
 * extract as a real verdict through construction alone. That is exactly
 * the case this check exists to catch, mechanically, before any post — the
 * per-field guard layer that used to sit here is gone, replaced by this one
 * check at the shared boundary, not by a blanket "caller text never reaches
 * the window" guarantee that does not actually hold for every field.
 *
 * `--role code-reviewer` and `--role security` are the only two shapes —
 * mirroring `reviewer.md`/`security.md`'s templates exactly, including each
 * doc's own internal consistency rule (a finding at or above this
 * repository's policy threshold forces REQUEST CHANGES/FAIL — which
 * severities block is repository policy, resolved once via `resolveReviewPolicy` and never hardcoded
 * here; an unbacked "SECRETS: none found" is refused without
 * `--secrets-evidence-file`) — so this command catches the same category of
 * mistake at the source, not just the shape of the line.
 *
 * Findings file grammar: one finding per line, `SEVERITY|file:line|description`
 * — `|` is the delimiter because `file:line` already contains a colon.
 * Severity vocab is role-specific (`BLOCKER|MAJOR|MINOR` for code-reviewer,
 * `CRITICAL|HIGH|MEDIUM|LOW` for security) and findings are re-sorted by
 * severity regardless of input order, so the rendered "ordered by severity"
 * claim never depends on the caller having gotten the ordering right.
 *
 * Self-verification (the part that actually closes the gap): after posting,
 * this command re-fetches the PR's comments, filters them to the same author
 * set — the default branch's `principals` — that `checkReviewGate` itself
 * filters to (a verdict-author-verification fix — a
 * non-allowlisted "VERDICT:"-shaped comment must never count, in either
 * direction), and runs the survivors through the exact gate-side extractors.
 * A single fetch-and-check, deliberately with no retry loop — a retry here
 * would risk masking a genuine GitHub comment-propagation race as a
 * transient hiccup (`harness/processes/vinaya-strict/executing/developer/doctrine.md`'s stop-condition
 * discipline: report a real race precisely, never paper over it). Measured
 * during this task's own end-to-end run: an immediate re-fetch reliably saw
 * the just-posted comment, so no such race was ever observed here.
 *
 * "Self-verified: clean" proves format and head-binding only — `--verdict`
 * and each finding's severity remain caller-asserted, by the brief's explicit
 * scope. This command mechanizes the SHAPE of a verdict, never the judgment
 * behind it.
 */

import { execFileSync } from 'node:child_process'
import { ghApiGet } from '@harness/kernel/adapters/code-host/github/gh.js'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  briefHash,
  buildReviewInputManifest,
  compareManifest,
  type EchoedManifest,
  type ManifestBindingResult,
  manifestAsEchoed,
  type PauseBoundRuling,
  type ReviewInputManifest
} from '@harness/workflow/tools/task-contract/review-input-manifest'
import { readGateTaskBody, readGateTaskComments } from '../gate-task-read'
import { resolveFrozenPauseBoundRuling } from '../review-gate-input'
import {
  CODE_REVIEW_SEVERITY_ORDER,
  codeReviewBlockingSeverities,
  consequentialFindings,
  evaluateCodeReview,
  evaluateSecurityReview,
  type ReviewPolicy,
  SECURITY_SEVERITY_ORDER,
  securityBlockingSeverities
} from '@harness/workflow/tools/task-contract/review-policy'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict,
  parseFindingState,
  type VerdictExtraction
} from '@harness/workflow/tools/task-contract/verdict-extraction'
import {
  isIssueNotFoundError,
  type Objective,
  objectivesOf,
  objectivesVersion,
  resolveObjectivesSource
} from '@harness/workflow/tools/task-contract/objectives'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'
import { newestScopeRulingOrdinal } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import { resolveNewestFrozenBrief } from '@harness/workflow/tools/task-contract/brief-validation'
import type { ReviewGateComment } from '@harness/workflow/tools/review-gate'
import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue'
import { REGION_PREFIXES } from '@harness/workflow/tools/legacy-markers'
import {
  loadConfig,
  loadTrustAnchorConfig,
  loadTrustAnchorConfigStrict,
  resolveGateCutovers,
  resolveReviewPolicy
} from '@harness/workflow/integration/config/compose'
import { printJson } from '@harness/kernel/effects/envelope'
import { isForgeReadOversize, readIssueComments } from '@harness/kernel/adapters/code-host/github/forge-read'
import { rootCause } from '@harness/workflow/tools/task-contract/forge/task-tracker'
import {
  makeCheckError,
  refuse,
  resolvePrincipalsOrRefuse
} from '@harness/workflow/tools/task-contract/forge/forge-write'

// --- shared finding grammar ---------------------------------------------------

export type Finding = { severity: string; location: string; description: string }

export class FindingsParseError extends Error {}

// The full severity vocabulary each role's findings file may use — the
// canonical scale @attalabs/process-vinaya's evaluator itself orders against
// (`CODE_REVIEW_SEVERITY_ORDER`/`SECURITY_SEVERITY_ORDER`), reused here
// rather than a second local copy that could drift.
const CODE_REVIEW_SEVERITIES = CODE_REVIEW_SEVERITY_ORDER
const SECURITY_SEVERITIES = SECURITY_SEVERITY_ORDER

/**
 * Parses the `SEVERITY|file:line|description` findings-file grammar. Splits
 * on its first two `|` only — the
 * rest of the line is the description, exactly the same tolerance
 * `parseObjectivesFile` already gives evidence, so a description that itself
 * contains a `|` (an em-dash-separated aside, a piped shell example) no
 * longer breaks parsing. Throws `FindingsParseError` (never silently drops
 * or reinterprets a malformed line) naming the exact line and what was wrong
 * with it.
 */
export function parseFindingsFile(content: string, allowedSeverities: readonly string[]): Finding[] {
  const lines = content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  return lines.map((line, idx) => {
    const first = line.indexOf('|')
    const second = first === -1 ? -1 : line.indexOf('|', first + 1)
    if (first === -1 || second === -1) {
      // A `Search:` pattern reaching for regex alternation is the one way to
      // land here that has nothing to do with the grammar being misunderstood,
      // so it gets its own sentence rather than a bare field count.
      const alternationHint = /\bSearch:/.test(line)
        ? ' The `Search:` pattern cannot use `|` alternation — this file is `|`-delimited. Use a character class, or a shorter pattern matching the stem the copies share.'
        : ''
      throw new FindingsParseError(
        `findings file line ${idx + 1}: expected \`SEVERITY|file:line|description\` (at least 2 \`|\` delimiters): ${line}${alternationHint}`
      )
    }
    const severityRaw = line.slice(0, first).trim()
    const severity = severityRaw.toUpperCase()
    const location = line.slice(first + 1, second).trim()
    const description = line.slice(second + 1).trim()
    if (!allowedSeverities.includes(severity)) {
      throw new FindingsParseError(
        `findings file line ${idx + 1}: severity "${severityRaw}" is not one of ${allowedSeverities.join('|')}: ${line}`
      )
    }
    if (!location || !description) {
      throw new FindingsParseError(
        `findings file line ${idx + 1}: file:line and description must both be non-empty: ${line}`
      )
    }
    checkDocCorrectnessSearch(description, idx + 1)
    return { severity, location, description }
  })
}

/** The one finding class whose description carries a mandatory extra field. */
const DOC_CORRECTNESS_CLASS = 'doc-correctness'

/**
 * The class token a finding description opens with, per `roles/reviewer.md`'s
 * `F<n> <class>[ <state>]: <what is wrong>` grammar — `null` when the
 * description does not open with one. Deliberately does not validate the class
 * against a closed list: the grammar admits `other:<slug>`, and policing the
 * vocabulary is not this function's job. It answers exactly one question, for
 * the one class that carries an obligation.
 */
export function findingClass(description: string): string | null {
  const m = /^F\d+\s+([a-z][a-z-]*(?::[a-z][a-z0-9-]*)?)\b/.exec(description.trim())
  return m ? (m[1] as string) : null
}

/**
 * A `doc-correctness` finding must carry a `Search:` pattern, and that pattern
 * must carry no path filter.
 *
 * Why this is mechanical rather than trusted: a real BLOCKER finding
 * caught that the rule exists because one false sentence had five copies and
 * seven review rounds each fixed only the copy its finding happened to anchor.
 * A rule against that failure, enforced by nothing but the next reviewer's
 * attention, is the same shape as the defect — a claim in doctrine that no
 * code verifies. `roles/reviewer.md` calls a `Search:`-less doc-correctness
 * finding malformed; this is what makes that word true.
 *
 * **What this does NOT check, stated so the doctrine does not overclaim
 * again:** that the pattern actually matches the anchored line, that the
 * Reviewer really re-ran it at the new head, or that the Developer really
 * corrected every hit. Those are judgment, and they stay the Reviewer's.
 * What is mechanical is that the pattern exists, travels with the finding
 * onto every later round, and is repo-wide.
 */
export function checkDocCorrectnessSearch(description: string, lineNumber: number): void {
  if (findingClass(description) !== DOC_CORRECTNESS_CLASS) return

  const m = /\bSearch:\s*(\S.*)$/.exec(description)
  if (m === null) {
    throw new FindingsParseError(
      `findings file line ${lineNumber}: a \`${DOC_CORRECTNESS_CLASS}\` finding must end its description with \`Search: <pattern>\` — a repo-wide \`git grep -n -iE\` pattern matching the false claim wherever it is stated, not only at the anchored file:line. A false sentence is a text-duplication defect, not a location defect (roles/reviewer.md).`
    )
  }

  const pattern = (m[1] as string).trim()
  if (/(?:^|\s)--(?:\s|$)/.test(pattern)) {
    throw new FindingsParseError(
      `findings file line ${lineNumber}: the \`Search:\` pattern carries a path filter (\`--\`): ${pattern}. It must be repo-wide — path-filtering it is how a sibling copy of the same false claim survives the round that was supposed to end it.`
    )
  }
}

/** Re-orders by severity rank, stable within a rank — the rendered "ordered by severity" claim never depends on caller-supplied ordering. */
export function sortBySeverity(findings: readonly Finding[], order: readonly string[]): Finding[] {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => order.indexOf(a.f.severity) - order.indexOf(b.f.severity) || a.i - b.i)
    .map(({ f }) => f)
}

export function renderFindingsSection(findings: readonly Finding[]): string {
  if (findings.length === 0) return 'None.'
  return findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.location} — ${f.description}`).join('\n')
}

// --- objectives grammar ---------------------------------------------------

export type ObjectiveStatus = 'MET' | 'NOT MET'
export type ObjectiveResult = { id: string; status: ObjectiveStatus; evidence: string }

export class ObjectivesParseError extends Error {}

const OBJECTIVE_ID_ONLY = /^O\d+$/
const STRUCTURAL_MARKER_PATTERN =
  /^[ \t]*(?:\*{1,3}|_{1,3})?(?:VERDICT|Judged head|Objectives version|Ruling ordinal):/i

/**
 * `null` when `evidence` is safe to render as one objective's evidence field;
 * otherwise the refusal reason. A raw newline would break the "exactly one
 * line per objective" contract `renderObjectivesBlock` promises even without
 * producing a marker-shaped line; a leading `VERDICT:`/`Judged head:`/
 * `Objectives version:`-shaped prefix is refused too, on its own, as
 * confusing/dangerous content for an evidence field regardless of whether it
 * could actually inject a structural line (this file's `refuse anything that
 * looks structurally dangerous, don't just prove it's safe` discipline).
 */
export function invalidObjectiveEvidenceReason(evidence: string): string | null {
  if (evidence.includes('\n')) {
    return 'evidence contains a newline — each objective renders as exactly one line'
  }
  if (STRUCTURAL_MARKER_PATTERN.test(evidence)) {
    return "evidence looks like a VERDICT:/Judged head:/Objectives version:/Ruling ordinal: line, which would corrupt the rendered comment's structural markers"
  }
  return null
}

/**
 * Parses the `O<n>|MET|<evidence>` / `O<n>|NOT MET|<evidence>` objectives-file
 * grammar — `|`-delimited like the findings file, but evidence is the REST of
 * the line after the second `|` (an evidence sentence may itself contain a
 * `|`; only the id and status fields are rigid). Throws `ObjectivesParseError`
 * naming the exact line and what was wrong with it — never silently drops or
 * reinterprets a malformed line.
 */
export function parseObjectivesFile(content: string): ObjectiveResult[] {
  const lines = content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  return lines.map((line, idx) => {
    const first = line.indexOf('|')
    const second = first === -1 ? -1 : line.indexOf('|', first + 1)
    if (first === -1 || second === -1) {
      throw new ObjectivesParseError(
        `objectives file line ${idx + 1}: expected \`O<n>|MET|<evidence>\` or \`O<n>|NOT MET|<evidence>\` (at least 2 \`|\` delimiters): ${line}`
      )
    }
    const id = line.slice(0, first).trim()
    const statusRaw = line
      .slice(first + 1, second)
      .trim()
      .toUpperCase()
      .replace(/\s+/g, ' ')
    const evidence = line.slice(second + 1).trim()
    if (!OBJECTIVE_ID_ONLY.test(id)) {
      throw new ObjectivesParseError(
        `objectives file line ${idx + 1}: "${id}" is not a well-formed objective id — expected \`O<n>\`: ${line}`
      )
    }
    // Tolerant by leading word: a
    // reviewer writing `NOT MET (partial)` or `MET — see note` still parses,
    // anything after the leading MET/NOT MET word is ignored for the status
    // itself (it is not dropped; the caller's own line still carries it, and
    // most such qualifiers belong in the evidence field instead). Longer
    // alternative first so `NOT MET` is never mistaken for a bare `MET`.
    const statusMatch = /^(NOT MET|MET)\b/.exec(statusRaw)
    if (!statusMatch) {
      throw new ObjectivesParseError(
        `objectives file line ${idx + 1}: status "${statusRaw}" does not start with MET or NOT MET: ${line}`
      )
    }
    const status = statusMatch[1] as ObjectiveStatus
    if (!evidence) {
      throw new ObjectivesParseError(`objectives file line ${idx + 1}: evidence must be non-empty for ${id}: ${line}`)
    }
    const invalidReason = invalidObjectiveEvidenceReason(evidence)
    if (invalidReason) {
      throw new ObjectivesParseError(`objectives file line ${idx + 1}: ${invalidReason} (${id}): ${line}`)
    }
    return { id, status, evidence }
  })
}

/** Every id in `resolved` not covered by `results`, and every id in `results` not on `resolved` — `null` when the sets match exactly. */
export function checkObjectiveIdCoverage(
  resolved: readonly Objective[],
  results: readonly ObjectiveResult[]
): string | null {
  const resolvedIds = resolved.map((o) => o.id)
  const resultIds = results.map((r) => r.id)
  const missing = resolvedIds.filter((id) => !resultIds.includes(id))
  const extra = resultIds.filter((id) => !resolvedIds.includes(id))
  if (missing.length === 0 && extra.length === 0) return null
  const parts: string[] = []
  if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`)
  if (extra.length > 0) parts.push(`extra ${extra.join(', ')}`)
  return parts.join('; ')
}

/** Renders the `OBJECTIVES:` block — one `O<n>: MET | NOT MET — <evidence>` line per result, in canonical `O1, O2, …` order regardless of file order. */
export function renderObjectivesBlock(results: readonly ObjectiveResult[]): string {
  const sorted = [...results].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
  return ['OBJECTIVES:', ...sorted.map((r) => `${r.id}: ${r.status} — ${r.evidence}`)].join('\n')
}

function renderTokensLine(role: 'review' | 'security', roleLabel: 'Reviewer' | 'Security', input: TokensInput): string {
  return `Tokens: ${input.taskId}: ${role} — ${roleLabel} — ${input.model} — ${input.tokensIn}/${input.tokensOut}/${input.cost}`
}

/**
 * Records which role and session cast this verdict — a shared local `gh`
 * credential means the forge attributes the comment itself to the
 * Principal regardless, so this line is the only
 * place an agent-authored verdict is visibly agent-authored. It closes
 * nothing on its own; it makes the inheritance auditable.
 */
function renderCastByLine(roleLabel: 'Reviewer' | 'Security', sessionId: string): string {
  return `Cast by: ${roleLabel} (session ${sessionId})`
}

/**
 * `CLAUDE_CODE_SESSION_ID` is the same best-effort session identifier
 * `report-tokens.ts`'s transcript resolver already cross-checks (set in
 * every Claude Code Bash tool call — confirmed empirically, not documented
 * in the public hook schema) — reused here rather than inventing a second
 * identifier scheme. Falls back to a literal marker, never a fabricated
 * value, when unset (a different host, or no session concept at all).
 */
export function resolveSessionId(env: Record<string, string | undefined>): string {
  return env.CLAUDE_CODE_SESSION_ID ?? '(unknown)'
}

type TokensInput = {
  taskId: string
  model: string
  tokensIn: string
  tokensOut: string
  cost: string
  sessionId: string
}

// --- code-reviewer shape ------------------------------------------------------

export type CodeReviewVerdict = 'APPROVE' | 'REQUEST_CHANGES'

export type CodeReviewInput = TokensInput & {
  manifestVersion?: 2
  pauseBoundRuling?: import('@harness/workflow/tools/task-contract/review-input-manifest').PauseBoundRuling | null
  headSha: string
  verdict: CodeReviewVerdict
  briefConformance: string
  specConformance: string
  findings: readonly Finding[]
  scope: string
  /** Raw `git diff origin/main...HEAD --stat` (or equivalent) output backing the `SCOPE:` claim; null when not supplied. */
  scopeEvidence: string | null
  tests: string
  docs: string
  /** `null` when this PR's Issue predates `OBJECTIVES_SINCE_ISSUE` — no `Objectives version:` line renders at all. */
  objectivesVersion: string | null
  /** `null` alongside `objectivesVersion === null` — no `OBJECTIVES:` block renders. Non-null is always non-empty by construction (`objectivesOf` refuses an empty list). */
  objectiveResults: readonly ObjectiveResult[] | null
  /** The newest principal ruling ordinal on this PR at cast time — `0` when none, RENDERS UNCONDITIONALLY, never omitted the way `objectivesVersion` is pre-cutover. */
  rulingOrdinal: number
  /** The frozen brief's own hash at cast time — `null` when no frozen brief was resolvable for this PR. RENDERS UNCONDITIONALLY, as `(none)` when null — a non-hash placeholder the gate's extractor reads back as no binding at all. */
  briefHash: string | null
  /** The effective review policy's digest at cast time. Never null — a policy is always configured or defaulted. */
  policyDigest: string
  /** The base commit the candidate was judged against (O1) — `null` when none was resolvable. RENDERS UNCONDITIONALLY, as `(none)` when null — a non-hash placeholder the gate's extractor reads back as no base binding at all. */
  baseSha: string | null
}

const CODE_REVIEW_VERDICT_TEXT: Record<CodeReviewVerdict, string> = {
  APPROVE: 'APPROVE',
  REQUEST_CHANGES: 'REQUEST CHANGES'
}

/**
 * A finding's id and re-review state, read from its description through the
 * shared `parseFindingState` (`@attalabs/process-vinaya`) — the single definition of
 * the `F<n> <class>[ <state>]:` grammar this repo carries, reused here rather
 * than a second local copy (Traps to avoid). `id` is `null` when the
 * description carries no `F<n>` head at all (an id-less new finding is never a
 * re-review reference).
 */
function findingIdState(description: string): { id: string | null; state: string | null } {
  return parseFindingState(description)
}

/**
 * The command decides, not the caller. `REQUEST_CHANGES` iff a finding at or
 * above `policy.codeReviewThreshold` is present, decided by
 * `@attalabs/process-vinaya`'s pure evaluator (`evaluateCodeReview`) — no literal
 * `'BLOCKER'` decision here any more:
 * which severities block is repository policy, resolved once by the
 * caller and passed in. The severity vocabulary itself is unchanged — a
 * finding whose re-review state is `resolved` keeps its severity for the
 * record but never drives the verdict — a fix-claimed or reproduced blocking
 * finding still does. `consequentialFindings` (`@attalabs/process-vinaya`) is the
 * SAME filter the merge gate and the loop's publication self-check apply (O4),
 * so all three agree about which findings a verdict comment counts.
 */
export function deriveCodeReviewVerdict(findings: readonly Finding[], policy: ReviewPolicy): CodeReviewVerdict {
  const consequential = consequentialFindings(
    findings.map((f) => ({ ...f, state: findingIdState(f.description).state }))
  )
  return evaluateCodeReview(consequential, policy).outcome === 'blocked' ? 'REQUEST_CHANGES' : 'APPROVE'
}

/**
 * Renders `reviewer.md`'s exact bare template. `VERDICT:`/`Judged head:`/
 * `Objectives version:`/`Ruling ordinal:` are built from `input.verdict`/
 * `input.headSha`/`input.objectivesVersion`/`input.rulingOrdinal` through
 * this function's own literal strings — there is no code path by which a
 * caller-supplied string can land in any of those positions. `Objectives
 * version:` renders as line 5 (blank line 6) only when
 * `input.objectivesVersion` is non-null — a pre-cutover PR
 * renders exactly as before this task. `Ruling ordinal:` renders
 * UNCONDITIONALLY right after it (line 5, or line 7 when `Objectives
 * version:` also renders) — never omitted. The
 * `OBJECTIVES:` block (`renderObjectivesBlock`) renders
 * after `SPEC CONFORMANCE:`, only when `input.objectiveResults` is
 * non-null.
 */
export function renderCodeReviewComment(input: CodeReviewInput): string {
  const sorted = sortBySeverity(input.findings, CODE_REVIEW_SEVERITIES)
  const lines = [`VERDICT: ${CODE_REVIEW_VERDICT_TEXT[input.verdict]}`, '', `Judged head: ${input.headSha}`, '']
  if (input.objectivesVersion !== null) {
    lines.push(`Objectives version: ${input.objectivesVersion}`, '')
  }
  lines.push(`Ruling ordinal: ${input.rulingOrdinal}`, '')
  lines.push(`Brief hash: ${input.briefHash ?? '(none)'}`, '')
  lines.push(`Policy digest: ${input.policyDigest}`, '')
  // `Judged base:` renders LAST of the structural head lines (O1) —
  // appended here rather than beside `Judged head:` so it never shifts the
  // lines above out of the exact read windows their extractors pin. Worst
  // case (objectives present) it lands on line 13, inside `firstThirteenLines`.
  lines.push(`Judged base: ${input.baseSha ?? '(none)'}`, '')
  if (input.manifestVersion !== undefined) {
    lines.push(`Manifest version: ${input.manifestVersion}`, '')
    lines.push(
      `Pause-bound ruling: ${input.pauseBoundRuling ? `${input.pauseBoundRuling.rulingId}|${input.pauseBoundRuling.pauseId}|${input.pauseBoundRuling.contentDigest}` : '(none)'}`,
      ''
    )
  }
  if (input.scopeEvidence !== null) {
    // VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/verdict-extraction.ts contains:function firstFiveLines(comment: string): string {
    // Directly below the verdict block, per `reviewer.md`'s own evidence
    // rule — safe as free multi-line text now that the gate's extractors
    // read only a comment's first five lines (that same ruling,
    // widened when the objectives cutover landed).
    lines.push('```', input.scopeEvidence, '```', '')
  }
  lines.push(`BRIEF CONFORMANCE: ${input.briefConformance}`, `SPEC CONFORMANCE: ${input.specConformance}`)
  if (input.objectiveResults !== null) {
    lines.push('', renderObjectivesBlock(input.objectiveResults))
  }
  lines.push(
    '',
    'FINDINGS (ordered by severity):',
    renderFindingsSection(sorted),
    '',
    `SCOPE: ${input.scope}`,
    `TESTS: ${input.tests}`,
    `DOCS: ${input.docs}`,
    '',
    renderTokensLine('review', 'Reviewer', input),
    renderCastByLine('Reviewer', input.sessionId)
  )
  return lines.join('\n')
}

// --- security shape ------------------------------------------------------------

export type SecurityVerdict = 'PASS' | 'FAIL'

export type SecurityInput = TokensInput & {
  manifestVersion?: 2
  pauseBoundRuling?: import('@harness/workflow/tools/task-contract/review-input-manifest').PauseBoundRuling | null
  headSha: string
  verdict: SecurityVerdict
  findings: readonly Finding[]
  configScan: string
  /** The `SECRETS:` line's own text, e.g. `none found` or `listed above, redacted`. */
  secrets: string
  /** The required secret-scan check's cited result backing a `none found` claim; null when not supplied. */
  secretsEvidence: string | null
  /** `null` when this PR's Issue predates `OBJECTIVES_SINCE_ISSUE` — no `Objectives version:` line renders at all. */
  objectivesVersion: string | null
  /** `null` alongside `objectivesVersion === null` — no `OBJECTIVES:` block renders. */
  objectiveResults: readonly ObjectiveResult[] | null
  /** The newest principal ruling ordinal on this PR at cast time — `0` when none, RENDERS UNCONDITIONALLY, never omitted the way `objectivesVersion` is pre-cutover. */
  rulingOrdinal: number
  /** The frozen brief's own hash at cast time — `null` when no frozen brief was resolvable for this PR. RENDERS UNCONDITIONALLY, as `(none)` when null. */
  briefHash: string | null
  /** The effective review policy's digest at cast time. Never null. */
  policyDigest: string
  /** The base commit the candidate was judged against (O1) — `null` when none resolvable. RENDERS UNCONDITIONALLY, as `(none)` when null. */
  baseSha: string | null
}

/**
 * Same derivation for the security shape: `FAIL` iff a finding at or above
 * `policy.securityThreshold` is present, via `evaluateSecurityReview`. A
 * `resolved` finding keeps its severity for the record but never drives the
 * verdict, same as the code-review shape.
 */
export function deriveSecurityVerdict(findings: readonly Finding[], policy: ReviewPolicy): SecurityVerdict {
  const consequential = consequentialFindings(
    findings.map((f) => ({ ...f, state: findingIdState(f.description).state }))
  )
  return evaluateSecurityReview(consequential, policy).outcome === 'blocked' ? 'FAIL' : 'PASS'
}

/**
 * A `SECRETS:` summary without its leading label, case-insensitive. Only a label
 * at the very start is read off, once: a later occurrence is the summary's own text.
 */
export function stripSecretsLabel(value: string): string {
  return value.replace(/^\s*secrets\s*:\s*/i, '').trim()
}

function normalizedClaim(value: string): string {
  return stripSecretsLabel(value).toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ')
}

/** `security.md`'s "none found" claim, tolerant of `none-found`/extra whitespace/case and a leading `SECRETS:` label. */
export function isNoneFoundClaim(value: string): boolean {
  return normalizedClaim(value) === 'none found'
}

/** Whether a `SECRETS:` value opens with the clean claim, labelled or not, however it is trailed (`none found — no leaks`). */
export function opensNoneFoundClaim(value: string): boolean {
  return normalizedClaim(value).startsWith('none found')
}

/** The required CI check whose result backs a `SECRETS: none found` line — the one source of that evidence. */
export const SECRET_SCAN_CHECK = 'atta-labs/secret-scan'

/**
 * Whether the repository has a secret scan, the one place that decides it: the default branch's configuration
 * registers a check of that name. A pull request's own copy of the configuration is never read. Only a
 * configuration that was read and does not register the check answers `false`; a missing, unreadable or invalid
 * one keeps the scan demanded.
 */
export function secretScanRegistered(fetcher?: Parameters<typeof loadTrustAnchorConfigStrict>[0]): boolean {
  try {
    const config = loadTrustAnchorConfigStrict(fetcher)
    return config === null || Object.hasOwn(config.checks ?? {}, SECRET_SCAN_CHECK)
  } catch {
    return true
  }
}

/** `secretScanRegistered`, read at first need and kept: one reading serves every poll of one review. */
export function secretScanRegistration(read: () => boolean = () => secretScanRegistered()): () => boolean {
  let answer: boolean | undefined
  return () => {
    answer ??= read()
    return answer
  }
}

/** What the `SECRETS:` line says in a repository that registers no secret scan. */
export const NO_SECRET_SCAN = 'no secret scan is registered in this repository'

const NO_SECRET_SCAN_SENTENCE = new RegExp(NO_SECRET_SCAN, 'gi')

/**
 * The only mentions of a scan or a secret check that name no secret scan. Each is taken out of the words before
 * they are searched.
 */
const NOT_THE_SECRET_SCAN = [
  // The agent-configuration scan, which the security summary judges too.
  /\b(?:agent[\s-]*)?config(?:uration)?[\s-]*(?:security[\s-]*)?scan(?:ner)?\b/gi,
  // Code in the change that is about scanning.
  /\b(?:secrets?[\s_-]*)?scan(?:ner)?(?:'s)?[\s-]+(?:test[\s-]+)?(?:fixtures?|modules?|code|tests?|rules?|scripts?|files?|functions?|class(?:es)?)\b/gi,
  // The reviewer's own reading, told as a check made by hand.
  /\b(?:I|we)\s+(?:did|made|performed)\s+an?\s+(?:secrets?[\s-]+)?(?:check|scan)\b(?=[^.;]*\bby[\s-]hand\b)|\bmanual\s+(?:secrets?[\s-]+)?(?:check|scan)\b/gi,
  // "I scanned every changed line".
  /\b(?:I|we)\s+(?:(?:have|had|also|then|manually)\s+)?scanned\b/gi
]

/** A scan or scanner however worded, a secret check or detection, a leak detector, or the scanning tool. */
const NAMES_SECRET_SCAN =
  /\bscan(?:s|ned|ner|ners|ning)?\b|\bsecrets?[\s_-]*(?:checks?(?![\s-]+in\b)|detect(?:ion|or))\b|\bleak[\s-]*detect(?:ion|or)\b|\bgitleaks\b/i

/**
 * Whether `text` names a secret scan. Any mention counts, wherever its outcome stands, except those listed in
 * `NOT_THE_SECRET_SCAN`: an unlisted wording is replaced rather than recorded beside a repository with no scan.
 */
export function namesSecretScan(text: string): boolean {
  const rest = NOT_THE_SECRET_SCAN.reduce(
    (words, pattern) => words.replace(pattern, ' '),
    text.replace(NO_SECRET_SCAN_SENTENCE, ' ')
  )
  return NAMES_SECRET_SCAN.test(rest)
}

/**
 * The `SECRETS:` line where no secret scan is registered, for the loop, the vibe review and `review post` alike. The
 * reviewer's own words are kept beside the sentence; words that speak of a scan are replaced, since none ran.
 */
export function unregisteredSecretsLine(summary: string): string {
  const claim = stripSecretsLabel(summary)
  if (namesSecretScan(claim)) {
    const opening = opensNoneFoundClaim(claim) ? 'none found' : 'not reported clean'
    return `${opening} — ${NO_SECRET_SCAN}; the reviewer read the change`
  }
  return claim.search(NO_SECRET_SCAN_SENTENCE) === -1 ? `${claim} — ${NO_SECRET_SCAN}` : claim
}

/**
 * A git commit sha as it appears free in `gh pr checks`/`gh pr view` evidence:
 * 7–40 hex, word-bounded, AND carrying at least one hex LETTER (the `(?=…[a-f])`
 * lookahead), so a purely-decimal token in the same evidence — a check run id,
 * a line number, a duration — is never mistaken for a commit.
 */
const EVIDENCE_COMMIT_SHA = /\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi

/** Whether two shas name the same commit, tolerant of one being an abbreviation of the other (either a prefix of the other). */
function shaNamesSameCommit(a: string, b: string): boolean {
  const x = a.toLowerCase()
  const y = b.toLowerCase()
  return x.startsWith(y) || y.startsWith(x)
}

/**
 * Whether a `SECRETS:` line that opens with "none found" cites the required
 * secret-scan check's PASSING result on the judged head. The loop's security
 * verdict and `vinaya review post` both apply this one rule: a clean claim is
 * backed by that check's result, cited by name with a passing conclusion —
 * never by a scanner run or its pasted output. The conclusion is the first word
 * after the check's name; the rest of the line (a trailing note such as "found
 * no real token") never decides it. A check named beside a failing, missing,
 * skipped, pending or absent conclusion, or not named at all, backs nothing.
 *
 * When `judgedHead` is supplied (the `review post` command, which resolves
 * the PR's real head), the evidence must ALSO tie the passing result to THAT
 * head — it must name the judged head's sha (7–40 hex) and name no OTHER
 * commit: a scan result read on a different commit, or an evidence file that
 * names the check passing but ties it to no head at all, backs nothing. A
 * `null` judgedHead (the default, and the dispatched-loop path, whose head
 * binding is the verdict comment's own `Judged head:` line, not this evidence
 * file) skips the head check — the prior behaviour, unchanged.
 */
export function noneFoundClaimCitesScanCheck(
  claim: string,
  evidence: string | null,
  judgedHead: string | null = null
): boolean {
  if (!opensNoneFoundClaim(claim)) return true
  const text = `${claim}\n${evidence ?? ''}`
  const cited = text.split('\n').filter((line) => line.includes(SECRET_SCAN_CHECK))
  // Every line naming the check must show it passing: one passing line beside a failing one backs nothing.
  const passingCited = cited.length > 0 && cited.every((line) => scanCheckConclusionPasses(line))
  if (!passingCited) return false
  if (judgedHead === null) return true
  // The evidence must name the judged head and no foreign commit.
  const shas = text.match(EVIDENCE_COMMIT_SHA) ?? []
  const namesJudged = shas.some((sha) => shaNamesSameCommit(sha, judgedHead))
  const namesForeign = shas.some((sha) => !shaNamesSameCommit(sha, judgedHead))
  return namesJudged && !namesForeign
}

/** Whether the word right after each naming of the check on `line` is a passing conclusion. */
function scanCheckConclusionPasses(line: string): boolean {
  return line
    .split(SECRET_SCAN_CHECK)
    .slice(1)
    .every((after) => /^[\s:=\-–—|(`'"*]*(pass|passed|passing|success)\b/i.test(after))
}

// --- the required secret-scan check's result for a head ---------------------

const SCAN_CHECKS_JOB = 'vinaya check --all --diff-only'
const SCAN_CHECKS_STEP = 'Run checks'
const SCAN_REPO_API = 'repos/{owner}/{repo}'

/**
 * The secret-scan check's result on one head: passed (with the evidence), pending, failed, or not found — or
 * `unregistered`, when the repository has no such check and so no result to wait for.
 */
export type SecretScanResult =
  | { status: 'pass'; evidence: string }
  | { status: 'absent' | 'pending' | 'fail' | 'unregistered' }

type ScanWorkflowRun = {
  id: number
  run_attempt: number
  head_sha: string
  pull_requests: { number: number }[]
  status: string
}
type ScanWorkflowJob = { id: number; name: string; status: string; steps: { name: string; status: string }[] }

/** GitHub groups each downloaded log line by job and step. Read only the check runner's result line. */
export function secretScanStatusFromJobLog(log: string): SecretScanResult['status'] {
  const statuses = log.split('\n').flatMap((line) => {
    const [job, step, entry] = line.split('\t', 3)
    if (job !== SCAN_CHECKS_JOB || step !== SCAN_CHECKS_STEP || entry === undefined) return []
    const result = /^\S+ [✓·✗] atta-labs\/secret-scan: (pass|fail|error|timeout|skipped)\b/.exec(entry)
    return result ? [result[1]] : []
  })
  if (statuses.length === 0 || statuses.every((status) => status === 'skipped')) return 'absent'
  return statuses.length === 1 && statuses[0] === 'pass' ? 'pass' : 'fail'
}

/** Reads the secret-scan check's result for a pull request's head from its workflow run. */
export function readSecretScan(
  pr: number,
  branch: string,
  head: string,
  /** Whether the repository registers the check; a caller that polls passes one `secretScanRegistration`. */
  registered: () => boolean = () => secretScanRegistered()
): SecretScanResult {
  if (!registered()) return { status: 'unregistered' }
  // The named check is a step-level result in the managed workflow, not a
  // check run of its own. An overall job failure can coexist with a scan pass.
  const query = new URLSearchParams({ event: 'pull_request', branch, head_sha: head })
  const runs = ghApiGet<{ workflow_runs: ScanWorkflowRun[] }>(
    `${SCAN_REPO_API}/actions/workflows/vinaya-checks.yml/runs?${query}`
  ).workflow_runs
  const run = runs.find((item) => item.head_sha === head && item.pull_requests.some((pull) => pull.number === pr))
  if (!run) return { status: 'absent' }
  if (run.status !== 'completed') return { status: 'pending' }
  const jobs = ghApiGet<{ jobs: ScanWorkflowJob[] }>(
    `${SCAN_REPO_API}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`
  ).jobs
  const job = jobs.find((item) => item.name === SCAN_CHECKS_JOB)
  if (!job?.steps.some((step) => step.name === SCAN_CHECKS_STEP && step.status === 'completed')) {
    return { status: 'absent' }
  }
  if (job.status !== 'completed') return { status: 'pending' }
  const log = execFileSync('gh', ['run', 'view', '--job', String(job.id), '--log'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const status = secretScanStatusFromJobLog(log)
  return status === 'pass'
    ? { status, evidence: `${SECRET_SCAN_CHECK} passed on ${head} (Actions job ID ${job.id})` }
    : { status }
}

/** How a clean claim that cites no scan result is decided: the reader, the wait bound, and whether the scan cannot have run yet. */
export type SecretScanContext = {
  /** Reads the scan's result for the judged head. */
  read: () => SecretScanResult
  /** Whether the repository registers the scan, settled before anything else; absent, the scan is demanded. */
  registered?: () => boolean
  /** True before a pull request exists on a flow that reviews locally first: the scan has not run, by design. */
  notRunYet?: boolean
  /** Blocking sleep between reads of a pending scan; injectable so tests never wait. */
  sleep?: (ms: number) => void
  boundMs?: number
  intervalMs?: number
}

export const SECRET_SCAN_WAIT_BOUND_MS = 10 * 60 * 1000
export const SECRET_SCAN_WAIT_INTERVAL_MS = 15 * 1000

function blockingSleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Reads the scan, waiting within the bound while it is pending; a result still pending at the bound comes back pending. */
export function settleSecretScan(
  context: Pick<SecretScanContext, 'read' | 'sleep' | 'boundMs' | 'intervalMs'>
): SecretScanResult {
  const sleep = context.sleep ?? blockingSleep
  const bound = context.boundMs ?? SECRET_SCAN_WAIT_BOUND_MS
  const interval = context.intervalMs ?? SECRET_SCAN_WAIT_INTERVAL_MS
  let waited = 0
  let result = context.read()
  while (result.status === 'pending' && waited < bound) {
    sleep(interval)
    waited += interval
    result = context.read()
  }
  return result
}

/** What a clean-claim decision gives back: the text the comment's `SECRETS:` line carries, or the reason the claim is refused. */
export type CleanClaimDecision = { ok: true; secrets: string } | { ok: false; reason: string }

/**
 * The one decision for a security summary's secrets claim. A leading label is
 * read off once. Where the repository registers no scan, every claim is accepted
 * and its line says so. Otherwise a claim that is not clean passes through. A clean claim that
 * cites the passing scan result stands as written. An uncited one is decided
 * from the scan itself: before a pull request exists it is accepted with a note
 * that the scan has not run; otherwise the settled read must pass, and its
 * result is stated on the line. With no scan context an uncited claim is refused.
 */
export function decideCleanSecretsClaim(summary: string, scan: SecretScanContext | null): CleanClaimDecision {
  const claim = stripSecretsLabel(summary)
  if (scan?.registered?.() === false) return { ok: true, secrets: unregisteredSecretsLine(claim) }
  if (!opensNoneFoundClaim(claim) || noneFoundClaimCitesScanCheck(claim, null)) return { ok: true, secrets: claim }
  const refusal = `a clean secrets claim must cite a passing \`${SECRET_SCAN_CHECK}\` check result by name`
  if (scan === null) return { ok: false, reason: refusal }
  if (scan.notRunYet) return { ok: true, secrets: `${claim} — ${SECRET_SCAN_CHECK} has not run yet` }
  const result = settleSecretScan(scan)
  if (result.status === 'unregistered') return { ok: true, secrets: unregisteredSecretsLine(claim) }
  if (result.status === 'pass') return { ok: true, secrets: `${claim} — ${result.evidence}` }
  const state = result.status === 'fail' ? 'failing' : result.status
  return { ok: false, reason: `${refusal}; ${SECRET_SCAN_CHECK} is ${state} on the judged head` }
}

/**
 * Renders `security.md`'s exact bare template. Same no-caller-injection
 * guarantee as `renderCodeReviewComment` for `VERDICT:`/`Judged head:`/
 * `Objectives version:`/`Ruling ordinal:` — the last renders
 * UNCONDITIONALLY, right after the (conditional) `Objectives version:`
 * block. The `OBJECTIVES:` block
 * renders BEFORE `CONFIG SCAN:`, only when `input.objectiveResults`
 * is non-null. When
 * `secretsEvidence` is supplied, the cited check result is pasted in a
 * fenced block ABOVE the `SECRETS:` line, per `security.md`'s own rule that
 * the cited evidence must appear there to back the claim.
 */
export function renderSecurityComment(input: SecurityInput): string {
  const sorted = sortBySeverity(input.findings, SECURITY_SEVERITIES)
  const lines = [`VERDICT: ${input.verdict}`, '', `Judged head: ${input.headSha}`, '']
  if (input.objectivesVersion !== null) {
    lines.push(`Objectives version: ${input.objectivesVersion}`, '')
  }
  lines.push(`Ruling ordinal: ${input.rulingOrdinal}`, '')
  lines.push(`Brief hash: ${input.briefHash ?? '(none)'}`, '')
  lines.push(`Policy digest: ${input.policyDigest}`, '')
  // `Judged base:` last of the head lines — see the identical
  // note in `renderCodeReviewComment`.
  lines.push(`Judged base: ${input.baseSha ?? '(none)'}`, '')
  if (input.manifestVersion !== undefined) {
    lines.push(`Manifest version: ${input.manifestVersion}`, '')
    lines.push(
      `Pause-bound ruling: ${input.pauseBoundRuling ? `${input.pauseBoundRuling.rulingId}|${input.pauseBoundRuling.pauseId}|${input.pauseBoundRuling.contentDigest}` : '(none)'}`,
      ''
    )
  }
  lines.push('FINDINGS (ordered by severity):', renderFindingsSection(sorted), '')
  if (input.objectiveResults !== null) {
    lines.push(renderObjectivesBlock(input.objectiveResults), '')
  }
  lines.push(`CONFIG SCAN: ${input.configScan}`, '')
  if (input.secretsEvidence !== null) {
    lines.push('```', input.secretsEvidence, '```', '')
  }
  lines.push(
    `SECRETS: ${stripSecretsLabel(input.secrets)}`,
    '',
    renderTokensLine('security', 'Security', input),
    renderCastByLine('Security', input.sessionId)
  )
  return lines.join('\n')
}

// --- pre-render check ---------------------------------------------------------

/**
 * VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/verdict-extraction.ts contains:function firstFiveLines(comment: string): string {
 * VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/bin/review-post.ts contains:export function renderEscalationComment(input: EscalationInput): string {
 * VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/bin/review-post.ts contains:export function checkRenderedComment(body: string, expectation: RenderExpectation): RenderCheckResult {
 * A ruling set this window, later widened from three to five lines:
 * `renderCodeReviewComment`/
 * `renderSecurityComment`'s caller-supplied fields never OPEN one of the
 * first five lines — they only ever trail a fixed, renderer-owned label
 * already on that line. `renderEscalationComment`'s `summary` is the one
 * exception: pre-cutover, it IS line 5 outright, unprefixed. Construction
 * alone does not make every caller field safe, so no per-field injection
 * guard was rebuilt to cover that gap — one check at the render boundary
 * replaces the whole layer instead. Before any `gh` call, this runs the
 * SAME two extractors the merge gate calls over the text this command is
 * about to post, and refuses unless exactly the intended one returns the
 * intended value and the other returns none (an escalation: both return
 * none). A caller-supplied field that somehow still produced a stray
 * structural-looking line — including exactly the escalation-summary case
 * above — is caught here, mechanically, before it ever reaches the forge.
 */
export type RenderCheckResult = { ok: true } | { ok: false; reason: string }

export type RenderExpectation =
  | { kind: 'code-review'; verdict: CodeReviewVerdict }
  | { kind: 'security'; verdict: SecurityVerdict }
  | { kind: 'escalation' }

export function checkRenderedComment(body: string, expectation: RenderExpectation): RenderCheckResult {
  const code = extractCodeReviewVerdict([body])
  const security = extractSecurityReviewVerdict([body])

  if (expectation.kind === 'escalation') {
    if (code.danglingNote === null) {
      return {
        ok: false,
        reason: `the rendered comment re-parses as a code-review VERDICT ("${code.value}") through extractCodeReviewVerdict — an escalation must carry none.`
      }
    }
    if (security.danglingNote === null) {
      return {
        ok: false,
        reason: `the rendered comment re-parses as a security VERDICT ("${security.value}") through extractSecurityReviewVerdict — an escalation must carry none.`
      }
    }
    return { ok: true }
  }

  if (expectation.kind === 'code-review') {
    const expected = CODE_REVIEW_VERDICT_TEXT[expectation.verdict]
    if (code.danglingNote !== null || code.value !== expected) {
      return {
        ok: false,
        reason: `the rendered comment does not re-parse as VERDICT "${expected}" through extractCodeReviewVerdict (got "${code.value}").`
      }
    }
    if (security.danglingNote === null) {
      return {
        ok: false,
        reason: `the rendered comment also re-parses as a security VERDICT ("${security.value}") through extractSecurityReviewVerdict — cross-role contamination.`
      }
    }
    return { ok: true }
  }

  // security
  if (code.danglingNote === null) {
    return {
      ok: false,
      reason: `the rendered comment also re-parses as a code-review VERDICT ("${code.value}") through extractCodeReviewVerdict — cross-role contamination.`
    }
  }
  if (security.danglingNote !== null || security.value !== expectation.verdict) {
    return {
      ok: false,
      reason: `the rendered comment does not re-parse as VERDICT "${expectation.verdict}" through extractSecurityReviewVerdict (got "${security.value}").`
    }
  }
  return { ok: true }
}

/** A hard process guard, not a `CheckError` finding: plain stderr, exit `2`, before the post `gh` call. */
function refusePreRenderCheck(reason: string): never {
  process.stderr.write(`review post: REFUSED — ${reason}\nNothing was posted.\n`)
  process.exit(2)
}

function checkRenderedCommentOrRefuse(body: string, expectation: RenderExpectation): void {
  const result = checkRenderedComment(body, expectation)
  if (!result.ok) refusePreRenderCheck(result.reason)
}

// --- escalation ------------------------------------------------------------

export type EscalationClass = 'authority' | 'strategy' | 'product'

const ESCALATION_CLASSES: readonly EscalationClass[] = ['authority', 'strategy', 'product']

export function isEscalationClass(value: string): value is EscalationClass {
  return (ESCALATION_CLASSES as readonly string[]).includes(value)
}

export type EscalationInput = TokensInput & {
  manifestVersion?: 2
  pauseBoundRuling?: import('@harness/workflow/tools/task-contract/review-input-manifest').PauseBoundRuling | null
  headSha: string
  escalationClass: EscalationClass
  summary: string
  role: 'review' | 'security'
  roleLabel: 'Reviewer' | 'Security'
  /** Same resolution as the verdict shapes — an escalation carries the version line but never an `OBJECTIVES:` block. */
  objectivesVersion: string | null
  /** Same resolution as the verdict shapes — an escalation carries this line too, unconditionally, even though it carries no verdict at all. */
  rulingOrdinal: number
  /** Same resolution as the verdict shapes — an escalation carries these two lines too, unconditionally. */
  briefHash: string | null
  policyDigest: string
  /** Same resolution as the verdict shapes (O1) — an escalation carries this line too, unconditionally. */
  baseSha: string | null
}

/**
 * An escalation is its own review outcome, never a finding stuffed inside a
 * REQUEST CHANGES. Renders `ESCALATE: <class>` where a verdict comment
 * renders `VERDICT: <value>` — the merge-verdict workflow fires on the
 * substring `VERDICT` alone (`.github/workflows/vinaya-review-verdict.yml`),
 * and an escalation must never be mistaken for "a pass ran". `input.summary`
 * is free caller text, and it is NOT reliably kept out of the extractors'
 * five-line read window by construction alone: `Ruling ordinal:` now
 * renders unconditionally ahead of it, so
 * `input.summary`'s minimum position moved from line 5 to line 7 —
 * past `firstFiveLines`'s own window — but no fixed label precedes it here,
 * unlike `renderCodeReviewComment`'s `BRIEF CONFORMANCE:`, so a summary
 * whose own first line happened to read `VERDICT: APPROVE` is still a
 * caller-controlled line this render does not itself foreclose.
 * What actually makes this safe is `reviewPostCommand`'s mechanical
 * self-check, not line position: `checkRenderedComment` runs both
 * extractors over this exact rendered text before any `gh` call and refuses
 * to post an escalation that re-parses as either verdict — the refusal
 * path this collision would hit, not a silent false verdict reaching the
 * forge.
 */
export function renderEscalationComment(input: EscalationInput): string {
  const lines = [`ESCALATE: ${input.escalationClass}`, '', `Judged head: ${input.headSha}`, '']
  if (input.objectivesVersion !== null) {
    lines.push(`Objectives version: ${input.objectivesVersion}`, '')
  }
  lines.push(`Ruling ordinal: ${input.rulingOrdinal}`, '')
  lines.push(`Brief hash: ${input.briefHash ?? '(none)'}`, '')
  lines.push(`Policy digest: ${input.policyDigest}`, '')
  // `Judged base:` last of the head lines. It renders ahead of
  // the free-text `summary`, so — unlike the collision `summary` itself can
  // cause — this line is renderer-owned and never caller-controlled.
  lines.push(`Judged base: ${input.baseSha ?? '(none)'}`, '')
  lines.push(
    input.summary,
    '',
    renderTokensLine(input.role, input.roleLabel, input),
    renderCastByLine(input.roleLabel, input.sessionId)
  )
  return lines.join('\n')
}

// --- self-verification ---------------------------------------------------------

export type SelfVerifyResult = { ok: boolean; reason: string }

/**
 * True when `extraction.headSha` covers `headSha` — the identical binding
 * rule `review-gate.ts`'s `isBoundToHead` uses, so a comment this command
 * considers "clean" is exactly what the merge gate will also consider clean.
 */
function isBoundToHead(extraction: { headSha: string | null }, headSha: string): boolean {
  if (!extraction.headSha) return false
  return headSha.toLowerCase().startsWith(extraction.headSha.toLowerCase())
}

function checkExtraction(
  extraction: VerdictExtraction,
  expectedValue: string,
  headSha: string,
  expectedObjectivesVersion: string | null,
  expectedRulingOrdinal: number,
  currentManifest?: ReviewInputManifest
): SelfVerifyResult {
  if (extraction.danglingNote) {
    return {
      ok: false,
      reason: `no clean VERDICT was found on re-fetch (${extraction.danglingNote}) — the posted comment does not match the gate's line-anchored \`VERDICT:\` pattern.`
    }
  }
  if (extraction.value !== expectedValue) {
    return {
      ok: false,
      reason: `re-extraction found VERDICT "${extraction.value}", expected "${expectedValue}" — the posted comment's VERDICT line does not match what this command rendered.`
    }
  }
  if (!extraction.headSha) {
    return { ok: false, reason: 'the winning VERDICT comment carries no `Judged head:` line on re-fetch.' }
  }
  if (!isBoundToHead(extraction, headSha)) {
    return {
      ok: false,
      reason: `re-extraction found \`Judged head: ${extraction.headSha}\`, which does not cover the resolved head ${headSha}.`
    }
  }
  if (extraction.objectivesVersion !== expectedObjectivesVersion) {
    return {
      ok: false,
      reason: `re-extraction found objectives version ${extraction.objectivesVersion ?? 'none'}, expected ${expectedObjectivesVersion ?? 'none'} — the posted comment's Objectives version: line does not match what this command rendered.`
    }
  }
  if (extraction.rulingOrdinal !== expectedRulingOrdinal) {
    return {
      ok: false,
      reason: `re-extraction found ruling ordinal ${extraction.rulingOrdinal ?? 'none'}, expected ${expectedRulingOrdinal} — the posted comment's Ruling ordinal: line does not match what this command rendered.`
    }
  }
  if (currentManifest !== undefined) {
    // The merge gate's own comparison over every binding — head, base, brief,
    // objectives, ruling, pause-bound ruling, manifest version and policy —
    // against the manifest re-resolved after the write.
    const binding = compareManifest(extraction as EchoedManifest, currentManifest)
    if (!binding.bound) {
      return {
        ok: false,
        reason: `the posted comment does not bind the current review-input manifest: ${unboundFields(binding).join(', ')}.`
      }
    }
  }
  return { ok: true, reason: 'clean' }
}

/**
 * Same author filter `checkReviewGate` applies before calling either
 * extractor (a verdict-author-verification fix) — a non-allowlisted
 * "VERDICT:"-shaped comment must never count toward self-verification either,
 * or "self-verified: clean" would not be a faithful proxy for what the real
 * merge gate concludes at CI time. Exported so the driver's
 * publication self-check can apply the SAME filter rather
 * than re-deriving one — see that file's `publishRound` doc comment.
 */
export function principalBodies(
  comments: readonly ReviewGateComment[],
  principalAllowlist: readonly string[]
): string[] {
  return comments.filter((c) => isPrincipal(c.author, principalAllowlist as string[])).map((c) => c.body)
}

/**
 * The OTHER role's extractor must find nothing in THIS specific posted
 * comment — scoped to `postedBody` alone (exact match, same technique
 * `verifyPostedEscalation` uses), never the PR's whole comment history: an
 * earlier round's legitimate opposite-role verdict comment already sitting
 * on the PR must never fail THIS post's self-verification. A security post
 * that also re-parses as a code-review `APPROVE` is the failure this guards
 * — the render function has one structural `VERDICT:` line, but proving that
 * mechanically, through the same extractors the merge gate calls, is what
 * actually closes the gap a future render change could reopen.
 */
function checkNoCrossRoleVerdict(
  postedBody: string,
  crossExtract: (comments: string[]) => VerdictExtraction,
  crossRoleLabel: string
): SelfVerifyResult | null {
  const cross = crossExtract([postedBody])
  if (cross.danglingNote === null) {
    return {
      ok: false,
      reason: `the posted comment also re-parses as a ${crossRoleLabel} VERDICT ("${cross.value}") — cross-role contamination.`
    }
  }
  return null
}

export function verifyPostedCodeReview(
  comments: readonly ReviewGateComment[],
  verdict: CodeReviewVerdict,
  headSha: string,
  principalAllowlist: readonly string[],
  postedBody: string,
  objectivesVersion: string | null,
  rulingOrdinal: number,
  currentManifest?: ReviewInputManifest
): SelfVerifyResult {
  const own = checkExtraction(
    extractCodeReviewVerdict(principalBodies(comments, principalAllowlist)),
    CODE_REVIEW_VERDICT_TEXT[verdict],
    headSha,
    objectivesVersion,
    rulingOrdinal,
    currentManifest
  )
  if (!own.ok) return own
  return checkNoCrossRoleVerdict(postedBody, extractSecurityReviewVerdict, 'security') ?? own
}

export function verifyPostedSecurity(
  comments: readonly ReviewGateComment[],
  verdict: SecurityVerdict,
  headSha: string,
  principalAllowlist: readonly string[],
  postedBody: string,
  objectivesVersion: string | null,
  rulingOrdinal: number,
  currentManifest?: ReviewInputManifest
): SelfVerifyResult {
  const own = checkExtraction(
    extractSecurityReviewVerdict(principalBodies(comments, principalAllowlist)),
    verdict,
    headSha,
    objectivesVersion,
    rulingOrdinal,
    currentManifest
  )
  if (!own.ok) return own
  return checkNoCrossRoleVerdict(postedBody, extractCodeReviewVerdict, 'code-review') ?? own
}

/**
 * The escalation-side mirror of `verifyPostedCodeReview`/`verifyPostedSecurity`:
 * proves the ABSENCE of a verdict rather than the presence of one. Finds the
 * just-posted comment by exact body match (an escalation carries no
 * `VERDICT:` line for `checkExtraction`'s head-binding check to key off), and
 * asserts BOTH gate extractors read it as no verdict at all — the same
 * functions `checkReviewGate` calls, so a drift that made an escalation
 * accidentally parse as a real verdict would be caught here, not in CI.
 */
export function verifyPostedEscalation(comments: readonly ReviewGateComment[], postedBody: string): SelfVerifyResult {
  const match = comments.find((c) => c.body === postedBody)
  if (!match) {
    return { ok: false, reason: 'the posted escalation comment could not be found on re-fetch.' }
  }
  const codeExtraction = extractCodeReviewVerdict([match.body])
  const securityExtraction = extractSecurityReviewVerdict([match.body])
  if (codeExtraction.danglingNote === null || securityExtraction.danglingNote === null) {
    return {
      ok: false,
      reason:
        'the posted escalation re-parses as a real VERDICT through the gate extractors — it must not, or the merge gate could mistake it for a pass.'
    }
  }
  return { ok: true, reason: 'clean — no verdict extracted, as an escalation requires' }
}

// --- round-two (re-review) ---------------------------------------------------

const FINDING_ID_LINE = /^\d+\.\s+\[[A-Z]+\]\s+\S+\s+—\s+F(\d+)\b/gm
const JUDGED_HEAD_LINE = /^[ \t]*Judged head:\s*([0-9a-f]{7,40})\b/im
const OBJECTIVE_ID_LINE = /^O(\d+):\s*(?:MET|NOT MET)\b/gm

/**
 * Reads the prior round's finding ids, objective ids, and judged
 * head straight out of a verdict comment's own rendered text — the same text
 * `renderFindingsSection`/`renderObjectivesBlock` and
 * `renderCodeReviewComment`/`renderSecurityComment` produced, so this is
 * reading the format this file itself writes, not a second grammar.
 */
export function parsePriorFindingIds(commentBody: string): {
  ids: string[]
  objectiveIds: string[]
  judgedHead: string | null
} {
  const ids = [...commentBody.matchAll(FINDING_ID_LINE)].map((m) => `F${m[1]}`)
  const objectiveIds = [...commentBody.matchAll(OBJECTIVE_ID_LINE)].map((m) => `O${m[1]}`)
  const headMatch = commentBody.match(JUDGED_HEAD_LINE)
  return {
    ids: [...new Set(ids)],
    objectiveIds: [...new Set(objectiveIds)],
    judgedHead: headMatch ? (headMatch[1] as string).toLowerCase() : null
  }
}

/** Every prior id with no matching `F<n> <class> <state>:` description in the new findings file, in prior-list order. */
export function missingPriorIds(priorIds: readonly string[], findings: readonly Finding[]): string[] {
  const carried = new Set(
    findings
      .map((f) => findingIdState(f.description))
      .filter((p): p is { id: string; state: string } => p.id !== null && p.state !== null)
      .map((p) => p.id)
  )
  return priorIds.filter((id) => !carried.has(id))
}

/** `location` is `file:line` — the last `:` splits path from line, matching the grammar's own `file:line already contains a colon` rule. */
function parseLocation(location: string): { file: string; line: number } | null {
  const idx = location.lastIndexOf(':')
  if (idx === -1) return null
  const line = Number(location.slice(idx + 1))
  if (!Number.isFinite(line)) return null
  return { file: location.slice(0, idx), line }
}

/**
 * Every finding whose `file:line` falls outside every changed range for that
 * file. A location this cannot parse, or a file with no entry in
 * `changedRanges` at all, is treated as outside the delta — surfaced rather
 * than silently accepted, which is the safe direction for a check whose job
 * is to catch scope creep on a non-blocking finding.
 */
export function findingsOutsideDelta(
  findings: readonly Finding[],
  changedRanges: Readonly<Record<string, ReadonlyArray<readonly [number, number]>>>
): Finding[] {
  return findings.filter((f) => {
    const parsed = parseLocation(f.location)
    if (!parsed) return true
    const ranges = changedRanges[parsed.file]
    if (!ranges) return true
    return !ranges.some(([start, end]) => parsed.line >= start && parsed.line <= end)
  })
}

/**
 * The most recent principal-authored comment that parses clean through
 * `extract` (`extractCodeReviewVerdict`/`extractSecurityReviewVerdict`) — the
 * same selection those extractors already apply (the latest comment carrying
 * any matching line is chosen, then its first matching line is read; not
 * "the last matching line anywhere wins"), re-run here one body at a time so
 * this function also learns WHICH body won, not just what value it carried.
 * `null` when this is round one: no round-two checks apply.
 */
export function findPriorVerdictComment(
  principalBodies: readonly string[],
  extract: (comments: string[]) => VerdictExtraction
): string | null {
  for (let i = principalBodies.length - 1; i >= 0; i--) {
    const body = principalBodies[i] as string
    if (extract([body]).danglingNote === null) return body
  }
  return null
}

// --- CLI plumbing ----------------------------------------------------------

/**
 * Never consumes a token that itself looks like a flag (`--foo`) as the
 * PRECEDING flag's value — a misordered invocation (a nullary flag left
 * un-filtered before this call, or simply a missing value) sets that flag to
 * `''` instead, so a real `requireFlag` refusal fires loudly on the flag that
 * is actually missing, rather than silently swallowing the NEXT flag's name
 * and value (a review finding caught `--role` immediately before a
 * `--json`-like token used to eat the following `--verdict APPROVE` pair
 * whole with no error at all).
 */
export function parseFlags(args: string[]): Map<string, string> {
  const map = new Map<string, string>()
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    // `--` ends the options. `unknownFlags` stops scanning here, so if this did
    // not, an argument past the marker would silently override a real flag —
    // `--verdict X -- --verdict Y` posting `Y` with the refusal blind to it.
    if (a === '--') break
    if (!a.startsWith('--')) continue
    // `--flag=value` keyed on the whole token used to land in the map under a
    // name nothing reads, so the flag was accepted by the refusal check and
    // then silently dropped — `--findings-file=x` rendered `FINDINGS … None.`
    // and the BLOCKER-versus-APPROVE cross-check quietly became a no-op. The
    // `=` spelling is accepted elsewhere in this CLI, so it is parsed, not
    // refused.
    const eq = a.indexOf('=')
    if (eq > 2) {
      map.set(a.slice(0, eq), a.slice(eq + 1))
      continue
    }
    const value = args[i + 1]
    if (value === undefined || value.startsWith('--')) {
      map.set(a, '')
      continue
    }
    map.set(a, value)
    i++
  }
  return map
}

function refuseCmd(message: string, recovery: string): never {
  refuse([makeCheckError('review-post', message, recovery)])
}

/** The default branch's Principal list, or this command's refusal naming why it did not resolve. */
function principalsOrRefuse(): string[] {
  return resolvePrincipalsOrRefuse('review-post', 'vinaya-review-post ...')
}

function requireFlag(flags: Map<string, string>, name: string): string {
  const v = flags.get(name)
  if (v === undefined || v === '') {
    refuseCmd(`Missing required \`${name}\` flag.`, `Pass \`${name} <value>\`, then re-run \`vinaya-review-post ...\`.`)
  }
  return v
}

function requireTokenField(flags: Map<string, string>, name: string): string {
  const v = requireFlag(flags, name)
  if (v !== '-' && !/^\d+$/.test(v)) {
    refuseCmd(
      `\`${name} ${v}\` is neither a non-negative integer nor \`-\` (unknown).`,
      `Pass a whole number or \`-\` for ${name}.`
    )
  }
  return v
}

function readFindingsFile(path: string | undefined, allowedSeverities: readonly string[]): Finding[] {
  if (path === undefined) return []
  // `--findings-file=` and `--findings-file` with nothing after it both yield
  // `''`, which used to collapse onto "flag omitted" — so a caller who meant to
  // pass findings silently posted none, and the BLOCKER-versus-APPROVE and
  // CRITICAL/HIGH-versus-PASS cross-checks had nothing to fire on. Naming the
  // flag and passing no path is a mistake, not a choice.
  if (path.trim() === '') {
    refuseCmd(
      '`--findings-file` was given with no path.',
      'Pass the path to the findings file, or omit the flag entirely if there are no findings.'
    )
  }
  if (!path) return []
  let content: string
  try {
    content = readFileSync(path, 'utf8')
  } catch {
    refuseCmd(`Could not read findings file at ${path}.`, 'Check the path and re-run.')
  }
  try {
    return parseFindingsFile(content, allowedSeverities)
  } catch (err) {
    if (err instanceof FindingsParseError) {
      refuseCmd(err.message, 'Fix the malformed line in the findings file, then re-run.')
    }
    throw err
  }
}

function normalizeCodeReviewVerdict(raw: string): CodeReviewVerdict {
  const v = raw
    .trim()
    .toUpperCase()
    .replace(/[-\s]+/g, '_')
  if (v === 'APPROVE') return 'APPROVE'
  if (v === 'REQUEST_CHANGES') return 'REQUEST_CHANGES'
  refuseCmd(
    `\`--verdict ${raw}\` is not APPROVE or REQUEST_CHANGES.`,
    'Pass `--verdict APPROVE` or `--verdict REQUEST_CHANGES`.'
  )
}

function normalizeSecurityVerdict(raw: string): SecurityVerdict {
  const v = raw.trim().toUpperCase()
  if (v === 'PASS') return 'PASS'
  if (v === 'FAIL') return 'FAIL'
  refuseCmd(`\`--verdict ${raw}\` is not PASS or FAIL.`, 'Pass `--verdict PASS` or `--verdict FAIL`.')
}

function gh(args: string[]): string {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (err) {
    const stderr = (err as { stderr?: Buffer | string }).stderr
    throw new Error(String(stderr ?? (err as Error).message).trim() || 'gh command failed')
  }
}

function resolveHeadRefName(pr: string): string {
  let out: string
  try {
    out = gh(['pr', 'view', pr, '--json', 'headRefName', '-q', '.headRefName'])
  } catch (err) {
    refuseCmd(
      `Could not resolve PR ${pr}'s branch name via \`gh pr view --json headRefName\`: ${err instanceof Error ? err.message : String(err)}`,
      'Confirm `gh auth status` passes and the PR number is correct, then re-run.'
    )
  }
  if (!out) {
    refuseCmd(`\`gh pr view ${pr} --json headRefName\` returned no branch name.`, 'Confirm PR exists, then re-run.')
  }
  return out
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
    const out = gh(['api', `repos/{owner}/{repo}/git/ref/heads/${branch}`, '--jq', '.object.sha'])
    return out === '' ? null : out
  } catch {
    return null
  }
}

/**
 * The branch's true head — `git ls-remote origin refs/heads/<branch>`,
 * falling back to the forge's own ref API when git is unavailable — never
 * `gh pr view`'s `headRefOid`, which can lag a push (confirmed live: after a push
 * was pushed, `gh pr view` still reported the prior sha). `headRefOid` is
 * read only as a cross-check, logged when it disagrees with the resolved
 * true head — never used as the resolved value itself.
 */
function resolveHeadSha(pr: string): string {
  const branch = resolveHeadRefName(pr)
  const trueSha = shaFromLsRemote(branch) ?? shaFromGhApi(branch)
  if (!trueSha) {
    refuseCmd(
      `Could not resolve branch \`${branch}\`'s true head via \`git ls-remote\` or the forge's \`git/ref/heads\` API.`,
      'Confirm the branch exists on origin and `gh auth status` passes, then re-run.'
    )
  }
  let staleOid: string | null = null
  try {
    staleOid = gh(['pr', 'view', pr, '--json', 'headRefOid', '-q', '.headRefOid']) || null
  } catch {
    staleOid = null
  }
  if (staleOid && staleOid !== trueSha) {
    process.stderr.write(
      `Warning: \`gh pr view ${pr}\`'s headRefOid (${staleOid}) disagrees with the true head ${trueSha} resolved from \`${branch}\` — using the true head.\n`
    )
  }
  return trueSha
}

/**
 * The base commit the candidate is judged against — the PR's base branch
 * (`baseRefName`) resolved to its current tip, the same `origin/<base>` the
 * merge gate's `patchIdAt` diffs against. `null` (never a refusal) when the
 * base branch or its sha cannot be resolved — a hand-posted verdict then
 * renders `Judged base: (none)`, which the gate's extractor reads back as no
 * base binding, the same nullable treatment `resolveBriefHashForPr` gives a
 * missing brief. A base that genuinely cannot be resolved must not block a
 * reviewer from posting; the gate's own base resolution is what enforces the
 * binding at merge time.
 */
function resolveBaseShaForPr(pr: string): string | null {
  let baseBranch: string
  try {
    baseBranch = gh(['pr', 'view', pr, '--json', 'baseRefName', '-q', '.baseRefName'])
  } catch {
    return null
  }
  if (!baseBranch) return null
  return shaFromLsRemote(baseBranch) ?? shaFromGhApi(baseBranch)
}

// --- objectives resolution ------------------------------------------------

function fetchPrBody(pr: string): string {
  try {
    return gh(['pr', 'view', pr, '--json', 'body', '-q', '.body'])
  } catch (err) {
    refuseCmd(
      `Could not resolve PR ${pr}'s body via \`gh pr view --json body\`: ${err instanceof Error ? err.message : String(err)}`,
      'Confirm `gh auth status` passes and the PR number is correct, then re-run.'
    )
  }
}

export type ObjectivesResolution =
  | { kind: 'list'; objectives: readonly Objective[]; version: string }
  | { kind: 'skip' }

/**
 * Uses `@attalabs/process-vinaya`'s `resolveObjectivesSource` — the one function
 * `check-review-gate.ts`'s `resolveObjectivesVersion` also switches on
 * — to decide WHERE this PR's objectives come from:
 * `Closes #N`'s Issue when it resolves and is at/above `OBJECTIVES_SINCE_ISSUE`,
 * the PR body's own `## Objectives` section when the PR closes no Issue at
 * all, or neither. `{ kind: 'skip' }` is the non-refusing "nothing to judge
 * against" case — an Issue below the cutover, OR a PR closing no Issue with
 * no `## Objectives` section of its own (this second case
 * used to refuse; it now renders a verdict with no objectives block, exactly
 * the case the gate already treats as binding-skipped). Every OTHER
 * "nothing resolvable" case still refuses here, never returns a silently
 * empty list — an Issue at/above the cutover that does not resolve, or an
 * Issue/body `## Objectives` section that exists but does not parse.
 */
async function resolveObjectivesForPr(pr: string): Promise<ObjectivesResolution> {
  const prBody = fetchPrBody(pr)
  const { issue } = extractIssue(prBody, REGION_PREFIXES)
  // The Objectives cutover from the working-tree config — an absent
  // `gateCutovers.objectivesSinceIssue` resolves to `null` (no cutover: render
  // the objectives block for every Issue, from 1, O1); this repo restates its
  // own (O2). Working tree, not the trust anchor: this command RENDERS a
  // verdict (the reviewer's own act), it does not DECIDE merge — and it always
  // agrees with `review-gate`'s own trust-anchor read for the only cases that
  // matter (a repo with no key resolves both to no cutover; a high-numbered
  // Issue is graded either way). The one way they can diverge — a working-tree
  // cutover raised past the Issue — makes `review-gate` refuse the missing
  // block, never accept it, so the safe direction.
  const { objectivesSinceIssue } = resolveGateCutovers(loadConfig())
  const source = resolveObjectivesSource(prBody, issue, objectivesSinceIssue)

  if (source.kind === 'none') return { kind: 'skip' }

  if (source.kind === 'issue') {
    let issueBody: string
    try {
      issueBody = await readGateTaskBody(source.issue)
    } catch (err) {
      if (isIssueNotFoundError(err)) {
        refuseCmd(
          `Issue #${source.issue} does not resolve via \`gh issue view\` — no objectives to judge against.`,
          'Confirm the Issue exists, or fix `Closes #N` in the PR body, then re-run.'
        )
      }
      refuseCmd(
        `Could not fetch Issue #${source.issue}'s body via \`gh issue view\` to resolve its objectives — no objectives to judge against: ${err instanceof Error ? err.message : String(err)}`,
        'Confirm `gh auth status` passes, then re-run.'
      )
    }
    const parsed = objectivesOf(issueBody)
    if (!parsed.ok) {
      refuseCmd(
        `Issue #${source.issue}'s \`## Objectives\` section does not parse (${parsed.errors.join('; ')}) — no objectives to judge against.`,
        'Fix the Issue body, then re-run.'
      )
    }
    return { kind: 'list', objectives: parsed.objectives, version: objectivesVersion(parsed.objectives) }
  }

  // source.kind === 'body'
  const parsed = objectivesOf(prBody)
  if (!parsed.ok) {
    refuseCmd(
      `This PR body's own \`## Objectives\` section does not parse (${parsed.errors.join('; ')}) — no objectives to judge against.`,
      "Fix the PR body's Objectives section, then re-run."
    )
  }
  return { kind: 'list', objectives: parsed.objectives, version: objectivesVersion(parsed.objectives) }
}

/**
 * The newest principal ruling ordinal on `pr` —
 * `0` when the PR carries no ruling, never a refusal: unlike
 * `resolveObjectivesForPr`, there is no "nothing to judge against" case for
 * rulings, so this never throws on a legitimate PR with none.
 */
function resolveRulingOrdinalForPr(pr: string): number {
  let comments: ReviewGateComment[]
  try {
    comments = fetchComments(pr)
  } catch (err) {
    refuseCmd(
      `Could not fetch PR ${pr}'s comments via \`gh pr view --json comments\` to resolve the newest ruling ordinal: ${err instanceof Error ? err.message : String(err)}`,
      'Confirm `gh auth status` passes, then re-run.'
    )
  }
  return newestScopeRulingOrdinal(comments, principalsOrRefuse(), Number(pr))
}

/**
 * The frozen brief's own hash for the Issue `pr` closes, at the moment this
 * command runs — `null` in exactly TWO cases: the PR
 * closes no Issue (resolved before any fetch), or that Issue's real,
 * successfully-fetched comment list carries no principal-authored frozen
 * brief yet. Every OTHER case — the fetch itself throwing (network error,
 * `gh` auth failure, malformed JSON) — refuses via `refuseCmd`, the identical
 * treatment `resolveObjectivesForPr` already gives its own fetch failure.
 * Catching every exception into `null` would silently render
 * `Brief hash: (none)` on a transient `gh` hiccup instead of refusing the
 * post — inconsistent with every sibling resolver in
 * this file, even though the gate's own independent re-check later fails
 * closed on the resulting mismatch.
 */
export function resolveBriefHashForPr(pr: string, principalAllowlist: readonly string[]): string | null {
  const content = resolveFrozenBriefContentForPr(pr, principalAllowlist)
  return content === null ? null : briefHash(content)
}

/** The frozen brief's own text for the Issue `pr` closes — `null` in exactly the cases `resolveBriefHashForPr` documents; every fetch failure refuses. */
function resolveFrozenBriefContentForPr(pr: string, principalAllowlist: readonly string[]): string | null {
  const prBody = fetchPrBody(pr)
  const { issue } = extractIssue(prBody, REGION_PREFIXES)
  if (issue === null) return null
  let comments: Array<{ body: string; author: string | null }>
  try {
    comments = readIssueComments(issue, `Issue #${issue}`).map((c) => ({
      body: c.body,
      author: c.author?.login ?? null
    }))
  } catch (err) {
    refuseBriefRead(issue, err)
  }
  return frozenBriefContentOf(comments, principalAllowlist)
}

/** `resolveFrozenBriefContentForPr` with the task's comments read through the tracker: what this command posts from. */
async function readFrozenBriefContentForPr(pr: string, principalAllowlist: readonly string[]): Promise<string | null> {
  const prBody = fetchPrBody(pr)
  const { issue } = extractIssue(prBody, REGION_PREFIXES)
  if (issue === null) return null
  let comments: Array<{ body: string; author: string | null }>
  try {
    comments = await readGateTaskComments(issue)
  } catch (err) {
    refuseBriefRead(issue, rootCause(err), err)
  }
  return frozenBriefContentOf(comments, principalAllowlist)
}

function frozenBriefContentOf(
  comments: Array<{ body: string; author: string | null }>,
  principalAllowlist: readonly string[]
): string | null {
  const frozen = resolveNewestFrozenBrief(comments, principalAllowlist as string[])
  return frozen ? frozen.content : null
}

/** Refuses a failed read of the task's comments; `reported` is the failure as its reader raised it. */
function refuseBriefRead(issue: number, cause: unknown, reported: unknown = cause): never {
  if (isForgeReadOversize(cause)) {
    refuseCmd(`${cause.message} No frozen brief can be bound.`, "Trim the Issue's comments, then re-run.")
  }
  if (isIssueNotFoundError(reported)) {
    refuseCmd(
      `Issue #${issue} does not resolve via \`gh issue view\` — no frozen brief to bind against.`,
      'Confirm the Issue exists, or fix `Closes #N` in the PR body, then re-run.'
    )
  }
  refuseCmd(
    `Could not fetch Issue #${issue}'s comments via \`gh issue view\` to resolve its frozen-brief hash: ${reported instanceof Error ? reported.message : String(reported)}`,
    'Confirm `gh auth status` passes, then re-run.'
  )
}

function readObjectivesFile(path: string): ObjectiveResult[] {
  if (path.trim() === '') {
    refuseCmd('`--objectives-file` was given with no path.', 'Pass the path to the objectives file, then re-run.')
  }
  let content: string
  try {
    content = readFileSync(path, 'utf8')
  } catch {
    refuseCmd(`Could not read objectives file at ${path}.`, 'Check the path and re-run.')
  }
  try {
    return parseObjectivesFile(content)
  } catch (err) {
    if (err instanceof ObjectivesParseError) {
      refuseCmd(err.message, 'Fix the malformed line in the objectives file, then re-run.')
    }
    throw err
  }
}

/**
 * Resolves `--objectives-file` against `resolveObjectivesForPr`'s result and
 * runs every O1 refusal: the file required whenever objectives exist, its ids
 * covering the resolved list exactly, and (via the caller, once `verdict` is
 * known) an APPROVE/PASS never coexisting with a NOT MET. Returns the
 * `Objectives version:` string and the parsed results to render — both `null`
 * together on `{ kind: 'skip' }`.
 */
function resolveObjectiveResultsForCommand(
  resolution: ObjectivesResolution,
  objectivesFileRaw: string | undefined
): { objectivesVersion: string | null; objectiveResults: ObjectiveResult[] | null } {
  if (resolution.kind === 'skip') {
    if (objectivesFileRaw !== undefined) {
      refuseCmd(
        '`--objectives-file` was given, but no objectives to judge against exist for this PR (either its Issue predates the objectives cutover, or it closes no Issue and its body carries no `## Objectives` section).',
        'Drop `--objectives-file` for this PR, judge against a post-cutover Issue, or add a `## Objectives` section to the PR body.'
      )
    }
    return { objectivesVersion: null, objectiveResults: null }
  }

  if (objectivesFileRaw === undefined) {
    refuseCmd(
      'This PR has an objectives list to judge against, but no `--objectives-file` was given.',
      'Pass `--objectives-file <path>` with one `O<n>|MET|<evidence>` or `O<n>|NOT MET|<evidence>` line per objective, then re-run.'
    )
  }
  const objectiveResults = readObjectivesFile(objectivesFileRaw)
  const coverageProblem = checkObjectiveIdCoverage(resolution.objectives, objectiveResults)
  if (coverageProblem !== null) {
    refuseCmd(
      `\`--objectives-file\` does not cover the resolved objectives list exactly: ${coverageProblem}.`,
      'Add a line for every missing objective, drop any not on the list, then re-run.'
    )
  }
  return { objectivesVersion: resolution.version, objectiveResults }
}

/**
 * True for the clean half of either verdict enum. `CodeReviewVerdict` and
 * `SecurityVerdict` share no member, so one predicate can read either
 * without a caller having to say which enum it is holding — the single
 * "is this clean" check both call sites below share, instead of each
 * re-typing its own `verdict === 'APPROVE'` / `verdict === 'PASS'` literal
 * comparison (code review MINOR — a third clean-verdict label would have
 * needed updating in two places instead of one).
 */
function isCleanVerdict(verdict: CodeReviewVerdict | SecurityVerdict): boolean {
  return verdict === 'APPROVE' || verdict === 'PASS'
}

/** O1: `APPROVE`/`PASS` — a clean verdict — is refused together with any `NOT MET` objective. */
function refuseIfCleanVerdictHasNotMetObjective(
  isCleanVerdict: boolean,
  cleanLabel: string,
  objectiveResults: readonly ObjectiveResult[] | null
): void {
  if (!isCleanVerdict || objectiveResults === null) return
  const notMet = objectiveResults.filter((r) => r.status === 'NOT MET')
  if (notMet.length > 0) {
    refuseCmd(
      `Verdict resolves to ${cleanLabel} but the objectives file lists ${notMet.length > 1 ? 'NOT MET objectives' : 'a NOT MET objective'} (${notMet.map((r) => r.id).join(', ')}) — a clean verdict requires every objective MET.`,
      'Change the verdict to reflect the gap, or fix the objective and mark it MET, then re-run.'
    )
  }
}

/**
 * `--print-only`'s exit: the rendered, self-checked comment
 * already passed `checkRenderedComment` — the same gate a real post runs —
 * so there is nothing left to verify. Print it and return before
 * `postComment` ever runs; no forge write, no re-fetch to self-verify one.
 */
function printOnlyResult(json: boolean, role: string, headSha: string, body: string): void {
  if (json) {
    printJson({ posted: false, printOnly: true, role, headSha })
  } else {
    process.stdout.write(`${body}\n`)
  }
}

// --- the judged manifest snapshot ------------------------------------------------

const FULL_SHA = /^[0-9a-f]{40}$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const JUDGED_MANIFEST_KEYS = [
  'manifestVersion',
  'headSha',
  'baseSha',
  'briefHash',
  'objectivesVersion',
  'rulingOrdinal',
  'pauseBoundRuling',
  'policyDigest'
] as const

/** The binding names `compareManifest` reports as not holding, in its own field order. */
function unboundFields(binding: ManifestBindingResult): string[] {
  const names = [
    'head',
    'base',
    'briefHash',
    'objectivesVersion',
    'rulingOrdinal',
    'pauseBoundRuling',
    'manifestVersion',
    'policyDigest'
  ] as const
  return names.filter((name) => !binding[name])
}

/**
 * The review-input manifest of `pr` right now, built by the one
 * `buildReviewInputManifest` from the forge facts the merge gate reads: the
 * true head, the base tip, the frozen brief, the objectives version, the
 * newest ruling ordinal, the pause-bound ruling the newest driver round
 * froze, and the effective policy. Refuses — before anything is written —
 * when the head or the base cannot be resolved, or the pause-bound ruling
 * cannot be proven: a snapshot with a missing binding is never exported or
 * compared.
 */
async function resolveCurrentManifest(
  pr: string,
  policy: ReviewPolicy,
  principalAllowlist: readonly string[]
): Promise<ReviewInputManifest> {
  const headSha = resolveHeadSha(pr)
  const baseSha = resolveBaseShaForPr(pr)
  if (baseSha === null) {
    refuseCmd(
      `Could not resolve PR ${pr}'s base branch tip — a review-input manifest with no base cannot be exported or compared.`,
      'Confirm `gh auth status` passes and the base branch exists on origin, then re-run.'
    )
  }
  const resolution = await resolveObjectivesForPr(pr)
  const prNumber = Number(pr)
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    refuseCmd(`\`--pr ${pr}\` is not a pull request number.`, 'Pass the pull request number to `--pr`.')
  }
  const pauseBound = await resolveFrozenPauseBoundRuling(
    prNumber,
    fetchComments(pr),
    principalAllowlist,
    readGateTaskComments
  )
  if (!pauseBound.ok) refuseCmd(pauseBound.failure.message, pauseBound.failure.agentRecoveryPrompt)
  return buildReviewInputManifest({
    headSha,
    baseSha,
    briefContent: await readFrozenBriefContentForPr(pr, principalAllowlist),
    objectivesVersion: resolution.kind === 'list' ? resolution.version : null,
    rulingOrdinal: resolveRulingOrdinalForPr(pr),
    pauseBoundRuling: pauseBound.value,
    policy
  })
}

/**
 * Reads and validates the judged snapshot `--export-manifest` printed. Every
 * field is required and closed: an unknown key, a missing key, a version other
 * than 2, a head or base that is not a full sha, or a malformed digest is
 * refused here, before any forge contact — an older or hand-edited snapshot is
 * never completed from current values.
 */
export function parseJudgedManifest(text: string): ReviewInputManifest {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('the judged manifest is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('the judged manifest is not a JSON object')
  }
  const record = raw as Record<string, unknown>
  for (const key of JUDGED_MANIFEST_KEYS) {
    if (!Object.hasOwn(record, key)) throw new Error(`the judged manifest is missing \`${key}\``)
  }
  const unknown = Object.keys(record).filter((key) => !(JUDGED_MANIFEST_KEYS as readonly string[]).includes(key))
  if (unknown.length > 0) throw new Error(`the judged manifest carries unsupported field(s): ${unknown.join(', ')}`)
  if (record.manifestVersion !== 2) {
    throw new Error(`the judged manifest version ${JSON.stringify(record.manifestVersion)} is unsupported (only 2)`)
  }
  const sha = (key: 'headSha' | 'baseSha'): string => {
    const value = record[key]
    if (typeof value !== 'string' || !FULL_SHA.test(value))
      throw new Error(`\`${key}\` is not a full 40-hex commit sha`)
    return value
  }
  const nullableString = (key: 'briefHash' | 'objectivesVersion'): string | null => {
    const value = record[key]
    if (value !== null && (typeof value !== 'string' || value === '')) {
      throw new Error(`\`${key}\` is neither null nor a non-empty string`)
    }
    return value
  }
  const briefHashValue = nullableString('briefHash')
  if (briefHashValue !== null && !SHA256_HEX.test(briefHashValue))
    throw new Error('`briefHash` is not a sha256 hex digest')
  const rulingOrdinal = record.rulingOrdinal
  if (typeof rulingOrdinal !== 'number' || !Number.isInteger(rulingOrdinal) || rulingOrdinal < 0) {
    throw new Error('`rulingOrdinal` is not a non-negative integer')
  }
  const policyDigest = record.policyDigest
  if (typeof policyDigest !== 'string' || !SHA256_HEX.test(policyDigest)) {
    throw new Error('`policyDigest` is not a sha256 hex digest')
  }
  let pauseBoundRuling: PauseBoundRuling | null = null
  const pause = record.pauseBoundRuling
  if (pause !== null) {
    const p = pause as Record<string, unknown>
    if (
      typeof pause !== 'object' ||
      Array.isArray(pause) ||
      Object.keys(p).sort().join(',') !== 'contentDigest,pauseId,rulingId' ||
      typeof p.rulingId !== 'string' ||
      typeof p.pauseId !== 'string' ||
      !/^\S+$/.test(p.rulingId) ||
      !/^\S+$/.test(p.pauseId) ||
      typeof p.contentDigest !== 'string' ||
      !SHA256_HEX.test(p.contentDigest)
    ) {
      throw new Error('`pauseBoundRuling` is neither null nor a { rulingId, pauseId, contentDigest } record')
    }
    pauseBoundRuling = { rulingId: p.rulingId, pauseId: p.pauseId, contentDigest: p.contentDigest }
  }
  return {
    manifestVersion: 2,
    headSha: sha('headSha'),
    baseSha: sha('baseSha'),
    briefHash: briefHashValue,
    objectivesVersion: nullableString('objectivesVersion'),
    rulingOrdinal,
    pauseBoundRuling,
    policyDigest
  }
}

function readJudgedManifest(path: string): ReviewInputManifest {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return refuseCmd(
      `Could not read the judged manifest at ${path}.`,
      'Export it with `vinaya-review-post --export-manifest --pr <n>` before reviewing, save the output, and pass that file to `--manifest-file`.'
    )
  }
  try {
    return parseJudgedManifest(text)
  } catch (err) {
    return refuseCmd(
      `The judged manifest at ${path} is refused: ${err instanceof Error ? err.message : String(err)}.`,
      'Re-export it with `vinaya-review-post --export-manifest --pr <n>`, review that head, and pass the unedited file to `--manifest-file`.'
    )
  }
}

/**
 * Compares the judged snapshot with the manifest of `pr` right now through the
 * merge gate's own `compareManifest` — no patch-identity tolerance, so a head
 * that moved at all is drift — and, for the two fields `compareManifest` skips
 * when the current side is `null` (the frozen brief and the objectives
 * version), also requires exact equality. Refuses naming every binding that no
 * longer holds; returns the current manifest on a match.
 */
async function requireJudgedManifestCurrent(
  judged: ReviewInputManifest,
  pr: string,
  policy: ReviewPolicy,
  principalAllowlist: readonly string[]
): Promise<ReviewInputManifest> {
  const current = await resolveCurrentManifest(pr, policy, principalAllowlist)
  const binding = compareManifest(manifestAsEchoed(judged), current)
  const drift = unboundFields(binding)
  if (judged.briefHash !== current.briefHash && !drift.includes('briefHash')) drift.push('briefHash')
  if (judged.objectivesVersion !== current.objectivesVersion && !drift.includes('objectivesVersion')) {
    drift.push('objectivesVersion')
  }
  if (drift.length > 0) {
    refuseCmd(
      `The judged manifest no longer matches PR ${pr}: ${drift.join(', ')} changed since it was exported — nothing was posted.`,
      'Re-export the manifest with `vinaya-review-post --export-manifest --pr <n>`, review the current input, and post against the new file.'
    )
  }
  return current
}

function postComment(pr: string, body: string): string {
  const tmp = join(tmpdir(), `vinaya-review-post-${process.pid}-${Date.now()}.md`)
  writeFileSync(tmp, body)
  try {
    return gh(['pr', 'comment', pr, '--body-file', tmp]).trim()
  } catch (err) {
    refuseCmd(
      `Rendered comment failed to post via \`gh pr comment\`: ${err instanceof Error ? err.message : String(err)}`,
      'Check `gh auth status`/network, then re-run — nothing was posted.'
    )
  } finally {
    rmSync(tmp, { force: true })
  }
}

function fetchComments(pr: string): ReviewGateComment[] {
  const out = gh(['pr', 'view', pr, '--json', 'comments'])
  const parsed = JSON.parse(out) as { comments: { body: string; author?: { login?: string } | null }[] }
  return parsed.comments.map((c) => ({ body: c.body, author: c.author?.login ?? null }))
}

/**
 * `resolvedHead` is the PR's real head (`resolveHeadSha`'s own return value)
 * — never the local checkout's implicit `HEAD`, which can drift from it in
 * any worktree not freshly synced to the PR. Fetches `resolvedHead` from
 * `origin` first (by sha — GitHub serves a reachable commit sha directly, no
 * branch name needed) so the diff has both ends available regardless of
 * whether this worktree's local `HEAD` happens to match, then diffs
 * `judgedHead...resolvedHead`. Refuses, naming whichever sha is the problem,
 * if either end is not resolvable.
 */
function computeChangedRanges(
  pr: string,
  judgedHead: string,
  resolvedHead: string
): Record<string, Array<[number, number]>> {
  try {
    execFileSync('git', ['fetch', 'origin', resolvedHead], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (err) {
    refuseCmd(
      `Could not compute the round-two diff for PR ${pr}: \`git fetch origin ${resolvedHead}\` failed (${err instanceof Error ? err.message : String(err)}) — the PR's current head is not reachable from this worktree's origin remote.`,
      'Confirm the PR head is pushed to origin and reachable, then re-run.'
    )
  }
  let out: string
  try {
    out = execFileSync('git', ['diff', `${judgedHead}...${resolvedHead}`, '-U0'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (err) {
    refuseCmd(
      `Could not compute the round-two diff for PR ${pr}: \`git diff ${judgedHead}...${resolvedHead} -U0\` failed (${err instanceof Error ? err.message : String(err)}) — the previously judged head ${judgedHead} is likely not in this worktree's history.`,
      `Fetch the missing commit (e.g. \`git fetch origin ${judgedHead}\`) into this worktree, then re-run.`
    )
  }
  return parseChangedLineRanges(out)
}

/**
 * Every flag this command reads, plus the nullary ones stripped before the
 * pairwise scan. An argument starting with `--` that is not here is refused
 * (`rejectUnknownFlags`) rather than ignored.
 *
 * Silently ignoring was the old behaviour and it cost a real forge write: a
 * reviewer passed `--print-only` — a genuine flag on `vinaya waiver`, and a
 * reasonable guess here — intending a dry run, and this command posted the
 * verdict anyway. The failure direction is the wrong
 * one: the caller's intent was "do not post", and the outcome was a governance
 * verdict on a real PR, consumed by a blocking merge gate. `--print-only`
 * is now a real flag here too, closing that gap: it renders,
 * runs the exact same `checkRenderedComment` self-check a real post would,
 * prints the result, and returns — never calling `postComment`, never
 * re-fetching the forge to self-verify a write that never happened.
 *
 * Declaring the VALUE-taking flags separately also retires the `--json`
 * special case rather than adding a second one beside it. The scan consumes
 * the next token as a value, so a nullary flag left in it is misread as the
 * next flag's value and the flag after that vanishes — found live in review,
 * fixed then for `--json` alone. Knowing which flags take values fixes the
 * class.
 */
const VALUE_FLAGS = [
  '--brief-conformance',
  '--config-scan',
  '--cost',
  '--docs',
  '--escalate',
  '--findings-file',
  '--manifest-file',
  '--model',
  '--objectives-file',
  '--pr',
  '--role',
  '--scope',
  '--scope-evidence-file',
  '--secrets',
  '--secrets-evidence-file',
  '--spec-conformance',
  '--summary',
  '--task-id',
  '--tests',
  '--tokens-in',
  '--tokens-out',
  '--verdict'
] as const
const NULLARY_FLAGS = ['--export-manifest', '--json', '--print-only'] as const

/**
 * Exported so `review-post.test.ts` can re-derive this surface from the source
 * and prove the tables cover it. The first version of this table omitted
 * `--tokens-in`/`--tokens-out`, which made the command refuse the exact
 * invocation `roles/reviewer.md` prescribes AND that `requireTokenField`
 * demands two lines later — a refusal loop with no way out, in the one command
 * whose job is to post an honest verdict. A hand-kept list of a thing the file
 * already states is a second copy, and the second copy is the one that rots.
 */
export const FLAG_TABLES = { value: VALUE_FLAGS, nullary: NULLARY_FLAGS } as const

/**
 * Every unrecognised `--flag` in `args`, in order. PURE — it decides, it does
 * not exit, so the decision is unit-testable without a process boundary.
 */
export function unknownFlags(args: string[], known: readonly string[] = [...VALUE_FLAGS, ...NULLARY_FLAGS]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    // Position first, shape second. A token consumed as the VALUE of a known
    // value flag is never a flag, whatever it looks like — `--scope "- clean"`,
    // `--cost "-$1.20"` and `--tests "-.5% regression"` are all legitimate, and
    // a shape-only heuristic refused every one of them with no way to pass the
    // text at all.
    if (known.includes(a) && !NULLARY_FLAGS.includes(a as (typeof NULLARY_FLAGS)[number])) {
      // Skip the value exactly as `parseFlags` consumes it — and it declines a
      // `--`-prefixed token, so `--pr --bogus 178` still reports `--bogus`
      // rather than swallowing it as a value.
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith('--')) i++
      continue
    }
    // `--` is the POSIX end-of-options marker, not a flag named `--`. Refusing
    // it with a list of valid flags would explain nothing. `parseFlags` stops
    // at the same token, so the two agree about where the options end — an
    // earlier version of this comment asserted that agreement without it
    // holding, which let an argument past the marker override a real flag.
    if (a === '--') break
    // A single dash is the near-miss that motivated this: `-print-only` is one
    // keystroke from the spelling that shipped a verdict nobody asked for.
    const looksLikeFlag = a.startsWith('--') || (a.startsWith('-') && a.length > 1)
    if (!looksLikeFlag) continue
    const name = a.split('=')[0] as string
    if (!known.includes(name)) {
      out.push(name)
      continue
    }
    // `--json=true` reads as known, then `args.includes('--json')` is false and
    // the caller silently gets no JSON. A nullary flag takes no value.
    if (NULLARY_FLAGS.includes(name as (typeof NULLARY_FLAGS)[number]) && a.includes('=')) out.push(name)
  }
  return out
}

/** Refuses when `unknownFlags` finds any, naming all of them. */
export function rejectUnknownFlags(
  args: string[],
  known: readonly string[] = [...VALUE_FLAGS, ...NULLARY_FLAGS]
): void {
  // `unknownFlags` returns names only, never `--flag=value` — a refusal is
  // printed to stderr and lands in CI logs, and an argv value can be a token.
  const unknown = unknownFlags(args, known)
  if (unknown.length === 0) return
  refuseCmd(
    `unrecognised flag${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}.`,
    `\`vinaya-review-post\` accepts: ${[...known].sort().join(', ')}. If you meant to preview without posting, pass \`--print-only\` — see atta-labs/vinaya#184.`
  )
}

/** Every prior id named with a state, or the invocation is refused before either forge write below it runs. */
function checkRoundTwo(
  pr: string,
  resolvedHead: string,
  comments: readonly ReviewGateComment[],
  principalAllowlist: readonly string[],
  extract: (comments: string[]) => VerdictExtraction,
  findings: readonly Finding[],
  blockingSeverities: readonly string[],
  objectiveResults: readonly ObjectiveResult[] | null
): void {
  const priorBody = findPriorVerdictComment(principalBodies(comments, principalAllowlist), extract)
  if (priorBody === null) return // round one: no round-two checks apply.

  const { ids: priorIds, objectiveIds: priorObjectiveIds, judgedHead } = parsePriorFindingIds(priorBody)
  const missing = missingPriorIds(priorIds, findings)
  if (missing.length > 0) {
    refuseCmd(
      `This findings file drops prior finding${missing.length > 1 ? 's' : ''} ${missing.join(', ')} without a state — a re-review reports the state of every prior id (open, fix-claimed, reproduced, resolved) before listing anything new.`,
      `Add a line whose description begins \`${missing[0] as string} <class> <state>:\` for each id listed, then re-run.`
    )
  }

  // Every prior objective reappears in a re-review, the same rule
  // `missingPriorIds` already applies to findings — never dropped silently.
  const newObjectiveIds = new Set((objectiveResults ?? []).map((r) => r.id))
  const missingObjectives = priorObjectiveIds.filter((id) => !newObjectiveIds.has(id))
  if (missingObjectives.length > 0) {
    refuseCmd(
      `This objectives file drops prior objective${missingObjectives.length > 1 ? 's' : ''} ${missingObjectives.join(', ')} — a re-review restates every prior objective's MET/NOT MET status.`,
      `Add a line for ${missingObjectives[0] as string} to the objectives file, then re-run.`
    )
  }

  if (judgedHead === null) return // the prior comment carries no `Judged head:` line — cannot bound a delta.
  // A carried-forward id (any state) is the record of a prior finding, never new scope — the
  // delta filter below applies only to newly-raised, id-less non-blocking findings (round 6
  // A ruling on the comment-window finding demands every prior id restated, and restating one at
  // its true location must not then be refused by the very filter that demanded it).
  const newlyRaised = findings.filter((f) => {
    const id = findingIdState(f.description).id
    return id === null || !priorIds.includes(id)
  })
  const nonBlocking = newlyRaised.filter((f) => !blockingSeverities.includes(f.severity))
  const changedRanges = computeChangedRanges(pr, judgedHead, resolvedHead)
  const outside = findingsOutsideDelta(nonBlocking, changedRanges)
  if (outside.length > 0) {
    refuseCmd(
      `Non-blocking finding at ${(outside[0] as Finding).location} is outside the diff since the previously judged head ${judgedHead} — round two is delta-only for non-blocking severities.`,
      `Drop it from this round, or wait for the Principal to move it into scope at the next round; a finding at or above this repository's policy threshold (${blockingSeverities.join('/')}) is always accepted regardless of delta.`
    )
  }
}

export async function reviewPostCommand(args: string[]): Promise<void> {
  // Before anything is rendered or resolved: an unknown flag here means the
  // caller asked for something this command does not do, and posting anyway
  // is the one outcome that cannot be taken back.
  rejectUnknownFlags(args)
  const json = args.includes('--json')
  const printOnly = args.includes('--print-only')
  const exportManifest = args.includes('--export-manifest')
  const flags = parseFlags(args.filter((a) => !NULLARY_FLAGS.includes(a as (typeof NULLARY_FLAGS)[number])))

  // The judged snapshot a hand reviewer takes BEFORE reading the pull
  // request: one JSON `ReviewInputManifest`, built by the same builder the
  // loop's driver uses, printed and nothing else — no render, no forge write.
  if (exportManifest) {
    const extra = ['--role', '--verdict', '--escalate', '--manifest-file'].filter((f) => flags.has(f))
    if (printOnly || extra.length > 0) {
      refuseCmd(
        `\`--export-manifest\` was given together with ${printOnly ? '`--print-only`' : extra.map((f) => `\`${f}\``).join(', ')} — exporting the judged manifest is its own step.`,
        'Run `vinaya-review-post --export-manifest --pr <n>` alone, save its output, then post with `--manifest-file <path>`.'
      )
    }
    let exportPolicy: ReviewPolicy
    try {
      exportPolicy = resolveReviewPolicy(loadTrustAnchorConfig())
    } catch (err) {
      refuseCmd(
        err instanceof Error ? err.message : String(err),
        "Fix `reviewPolicy` in the default branch's `vinaya.config.json` to a known severity on each role's own scale, then re-run."
      )
    }
    const exportPr = requireFlag(flags, '--pr')
    const manifest = await resolveCurrentManifest(exportPr, exportPolicy, principalsOrRefuse())
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`)
    return
  }

  const role = flags.get('--role')
  if (role !== 'code-reviewer' && role !== 'security') {
    refuseCmd(
      `\`--role ${role ?? '(missing)'}\` is not \`code-reviewer\` or \`security\`.`,
      'Pass `--role code-reviewer` or `--role security`.'
    )
  }

  // Which severities block is repository policy —
  // resolved once, from the default branch, before any
  // derivation or contradiction check below reads it. `resolveReviewPolicy`
  // refuses (throws) on a present-but-unknown severity value; caught here so
  // that refusal reads as this command's own `refuseCmd` exit, not a raw
  // uncaught throw.
  let policy: ReviewPolicy
  try {
    policy = resolveReviewPolicy(loadTrustAnchorConfig())
  } catch (err) {
    refuseCmd(
      err instanceof Error ? err.message : String(err),
      "Fix `reviewPolicy` in the default branch's `vinaya.config.json` to a known severity on each role's own scale, then re-run."
    )
  }

  const pr = requireFlag(flags, '--pr')
  const taskId = requireFlag(flags, '--task-id')
  const model = requireFlag(flags, '--model')
  const tokensIn = requireTokenField(flags, '--tokens-in')
  const tokensOut = requireTokenField(flags, '--tokens-out')
  const cost = requireFlag(flags, '--cost')
  const sessionId = resolveSessionId(process.env)
  const tokens: TokensInput = { taskId, model, tokensIn, tokensOut, cost, sessionId }
  const roleLabel: 'Reviewer' | 'Security' = role === 'code-reviewer' ? 'Reviewer' : 'Security'
  const tokensRole: 'review' | 'security' = role === 'code-reviewer' ? 'review' : 'security'

  // Required for every post, read and validated before any forge contact: the
  // verdict echoes this judged snapshot, never values resolved at post time.
  // Called at the top of each path, after its own flag validation and before
  // that path's first forge contact.
  const loadJudged = (): {
    judgedManifest: ReviewInputManifest
    judgedEcho: { manifestVersion: 2; pauseBoundRuling: PauseBoundRuling | null }
  } => {
    const manifestFile = flags.get('--manifest-file')
    if (manifestFile === undefined || manifestFile === '') {
      refuseCmd(
        '`--manifest-file` is missing — a review is posted only against the judged manifest snapshot taken before it.',
        'Run `vinaya-review-post --export-manifest --pr <n>` before reviewing, save the output, review that input, then pass the file as `--manifest-file <path>`.'
      )
    }
    const judgedManifest = readJudgedManifest(manifestFile)
    return {
      judgedManifest,
      judgedEcho: { manifestVersion: 2, pauseBoundRuling: judgedManifest.pauseBoundRuling ?? null }
    }
  }

  const escalateRaw = flags.get('--escalate')
  const verdictRaw = flags.get('--verdict')

  // --- escalation: its own outcome, refused together with a verdict, before
  // any forge contact — never a finding stuffed inside a REQUEST CHANGES.
  if (escalateRaw !== undefined) {
    if (verdictRaw !== undefined) {
      refuseCmd(
        '`--escalate` was given together with `--verdict` — an escalation is its own review outcome, never posted alongside a verdict.',
        'Pass either `--escalate <class> --summary <text>` or `--verdict ...`, not both.'
      )
    }
    if (!isEscalationClass(escalateRaw)) {
      refuseCmd(
        `\`--escalate ${escalateRaw || '(empty)'}\` is not \`authority\`, \`strategy\`, or \`product\`.`,
        'Pass `--escalate authority`, `--escalate strategy`, or `--escalate product`.'
      )
    }
    if (flags.get('--objectives-file') !== undefined) {
      refuseCmd(
        '`--escalate` was given together with `--objectives-file` — an escalation carries no OBJECTIVES: block, only the version line.',
        'Drop `--objectives-file` from an escalation, or post a verdict instead if there are objectives to judge.'
      )
    }
    const summary = requireFlag(flags, '--summary')
    const allowedSeverities = role === 'code-reviewer' ? CODE_REVIEW_SEVERITIES : SECURITY_SEVERITIES
    const blockingSeverities: readonly string[] =
      role === 'code-reviewer' ? codeReviewBlockingSeverities(policy) : securityBlockingSeverities(policy)
    const findings = readFindingsFile(flags.get('--findings-file'), allowedSeverities)
    if (findings.some((f) => blockingSeverities.includes(f.severity))) {
      refuseCmd(
        `Findings include a ${blockingSeverities.join('/')} finding — that drives a verdict, not an escalation. An escalation carries no blocking finding.`,
        'Post the verdict instead (`--verdict ...`), or drop the blocking finding from the escalation.'
      )
    }
    const { judgedManifest } = loadJudged()
    await requireJudgedManifestCurrent(judgedManifest, pr, policy, principalsOrRefuse())
    const headSha = judgedManifest.headSha
    const body = renderEscalationComment({
      ...tokens,
      headSha,
      escalationClass: escalateRaw,
      summary,
      role: tokensRole,
      roleLabel,
      objectivesVersion: judgedManifest.objectivesVersion,
      rulingOrdinal: judgedManifest.rulingOrdinal,
      briefHash: judgedManifest.briefHash,
      policyDigest: judgedManifest.policyDigest,
      baseSha: judgedManifest.baseSha
    })
    checkRenderedCommentOrRefuse(body, { kind: 'escalation' })
    if (printOnly) {
      printOnlyResult(json, role, headSha, body)
      return
    }
    const url = postComment(pr, body)

    let comments: ReviewGateComment[]
    try {
      comments = fetchComments(pr)
    } catch (err) {
      refuseCmd(
        `Posted the escalation (${url}) but could not re-fetch PR ${pr}'s comments to self-verify: ${err instanceof Error ? err.message : String(err)}`,
        'Check `gh auth status`/network and manually confirm the posted comment carries no VERDICT line — this command could not verify it.'
      )
    }
    const result = verifyPostedEscalation(comments, body)
    if (!result.ok) {
      refuseCmd(
        `Posted escalation ${url}, but self-verification FAILED: ${result.reason}`,
        'Do not treat the post as valid — inspect the comment and this command for drift, fix, and re-run.'
      )
    }

    if (json) {
      printJson({ posted: true, url, role, headSha, escalationClass: escalateRaw, selfVerified: true })
    } else {
      process.stdout.write(`${body}\n\nPosted: ${url}\nSelf-verification: clean — no verdict extracted.\n`)
    }
    return
  }

  if (role === 'code-reviewer') {
    const findings = readFindingsFile(flags.get('--findings-file'), CODE_REVIEW_SEVERITIES)
    const derived = deriveCodeReviewVerdict(findings, policy)
    if (verdictRaw !== undefined) {
      const explicit = normalizeCodeReviewVerdict(verdictRaw)
      if (explicit !== derived) {
        refuseCmd(
          `\`--verdict ${verdictRaw}\` disagrees with the derived verdict \`${derived}\` — reviewer.md: the verdict is derived from the findings file, not hand-typed.`,
          `Pass \`--verdict ${derived}\`, omit \`--verdict\` and let it derive, or fix a finding's severity if the derivation is wrong.`
        )
      }
    }
    const verdict = derived

    const briefConformance = requireFlag(flags, '--brief-conformance')
    const specConformance = requireFlag(flags, '--spec-conformance')
    const scope = requireFlag(flags, '--scope')
    const tests = requireFlag(flags, '--tests')
    const docs = requireFlag(flags, '--docs')
    const scopeEvidenceFile = flags.get('--scope-evidence-file')
    let scopeEvidence: string | null = null
    if (scopeEvidenceFile) {
      try {
        scopeEvidence = readFileSync(scopeEvidenceFile, 'utf8')
      } catch {
        refuseCmd(`Could not read scope evidence file at ${scopeEvidenceFile}.`, 'Check the path and re-run.')
      }
    }

    const { judgedManifest, judgedEcho } = loadJudged()
    const principalAllowlist = principalsOrRefuse()

    // The judged snapshot is the only source of every binding this verdict
    // echoes; the live manifest is read once, here, to prove it is unchanged.
    await requireJudgedManifestCurrent(judgedManifest, pr, policy, principalAllowlist)
    const headSha = judgedManifest.headSha

    const objectivesResolution = await resolveObjectivesForPr(pr)
    const { objectivesVersion: resolvedObjectivesVersion, objectiveResults } = resolveObjectiveResultsForCommand(
      objectivesResolution,
      flags.get('--objectives-file')
    )
    refuseIfCleanVerdictHasNotMetObjective(isCleanVerdict(verdict), 'APPROVE', objectiveResults)
    const resolvedRulingOrdinal = judgedManifest.rulingOrdinal

    let comments: ReviewGateComment[]
    try {
      comments = fetchComments(pr)
    } catch (err) {
      refuseCmd(
        `Could not fetch PR ${pr}'s comments to check for a prior review round: ${err instanceof Error ? err.message : String(err)}`,
        'Check `gh auth status`/network, then re-run.'
      )
    }
    checkRoundTwo(
      pr,
      headSha,
      comments,
      principalAllowlist,
      extractCodeReviewVerdict,
      findings,
      codeReviewBlockingSeverities(policy),
      objectiveResults
    )

    const input: CodeReviewInput = {
      ...tokens,
      ...judgedEcho,
      headSha,
      verdict,
      briefConformance,
      specConformance,
      findings,
      scope,
      scopeEvidence,
      tests,
      docs,
      objectivesVersion: judgedManifest.objectivesVersion,
      objectiveResults,
      rulingOrdinal: resolvedRulingOrdinal,
      briefHash: judgedManifest.briefHash,
      policyDigest: judgedManifest.policyDigest,
      baseSha: judgedManifest.baseSha
    }
    const body = renderCodeReviewComment(input)
    checkRenderedCommentOrRefuse(body, { kind: 'code-review', verdict })
    if (printOnly) {
      printOnlyResult(json, role, headSha, body)
      return
    }
    const url = postComment(pr, body)

    let postComments: ReviewGateComment[]
    try {
      postComments = fetchComments(pr)
    } catch (err) {
      refuseCmd(
        `Posted the comment (${url}) but could not re-fetch PR ${pr}'s comments to self-verify: ${err instanceof Error ? err.message : String(err)}`,
        'Check `gh auth status`/network and manually confirm the posted comment parses cleanly — this command could not verify it.'
      )
    }
    const result = verifyPostedCodeReview(
      postComments,
      verdict,
      headSha,
      principalAllowlist,
      body,
      resolvedObjectivesVersion,
      resolvedRulingOrdinal,
      await resolveCurrentManifest(pr, policy, principalAllowlist)
    )
    if (!result.ok) {
      refuseCmd(
        `Posted comment ${url}, but self-verification FAILED on re-parse: ${result.reason}`,
        'The posted comment does not re-parse clean through the same extractCodeReviewVerdict/extractSecurityReviewVerdict functions the merge gate calls. Do not treat the post as valid — inspect the comment and this command for drift, fix, and re-run.'
      )
    }

    if (json) {
      printJson({ posted: true, url, role, headSha, selfVerified: true })
    } else {
      process.stdout.write(
        `${body}\n\nPosted: ${url}\nSelf-verification: clean — re-parsed VERDICT is bound to head ${headSha}.\n`
      )
    }
    return
  }

  // role === 'security'
  const findings = readFindingsFile(flags.get('--findings-file'), SECURITY_SEVERITIES)
  const derived = deriveSecurityVerdict(findings, policy)
  if (verdictRaw !== undefined) {
    const explicit = normalizeSecurityVerdict(verdictRaw)
    if (explicit !== derived) {
      refuseCmd(
        `\`--verdict ${verdictRaw}\` disagrees with the derived verdict \`${derived}\` — security.md: the verdict is derived from the findings file, not hand-typed.`,
        `Pass \`--verdict ${derived}\`, omit \`--verdict\` and let it derive, or fix a finding's severity if the derivation is wrong.`
      )
    }
  }
  const verdict = derived

  // Resolved up front: the `SECRETS: none found` evidence must tie its
  // passing scan-check result to this exact head, so the head is needed for the
  // `noneFoundClaimCitesScanCheck` gate below, not only for the rendered
  // `Judged head:` line further down.
  const { judgedManifest, judgedEcho } = loadJudged()
  const headSha = resolveHeadSha(pr)

  const configScan = requireFlag(flags, '--config-scan')
  const secrets = requireFlag(flags, '--secrets')
  const secretsEvidenceFile = flags.get('--secrets-evidence-file')
  const scanRegistered = secretScanRegistered()
  if (scanRegistered && opensNoneFoundClaim(secrets) && !secretsEvidenceFile) {
    refuseCmd(
      `\`--secrets\` normalizes to "none found" but no \`--secrets-evidence-file\` was given — security.md: "SECRETS: none found" must cite the result of the required \`${SECRET_SCAN_CHECK}\` check; without it the line is an unbacked self-attestation.`,
      `Pass \`--secrets-evidence-file <path>\` holding the \`${SECRET_SCAN_CHECK}\` check's result on the judged head ${headSha} (its name and conclusion, taken from the \`vinaya-check --all --diff-only\` CI job that runs it, beside that head's sha) — do not run a scanner or paste its output — or change \`--secrets\` to describe what was found instead.`
    )
  }
  let secretsEvidence: string | null = null
  if (secretsEvidenceFile) {
    try {
      secretsEvidence = readFileSync(secretsEvidenceFile, 'utf8')
    } catch {
      refuseCmd(`Could not read secrets evidence file at ${secretsEvidenceFile}.`, 'Check the path and re-run.')
    }
  }
  if (!scanRegistered && secretsEvidence !== null && namesSecretScan(secretsEvidence)) {
    refuseCmd(
      `\`--secrets-evidence-file\` names a secret scan, but ${NO_SECRET_SCAN} (its default branch's \`vinaya.config.json\` registers no \`${SECRET_SCAN_CHECK}\` check) — no scan result can back the line.`,
      'Drop `--secrets-evidence-file` and re-run; say in `--secrets` what your own read of the change found.'
    )
  }
  if (
    scanRegistered &&
    opensNoneFoundClaim(secrets) &&
    !noneFoundClaimCitesScanCheck(secrets, secretsEvidence, headSha)
  ) {
    refuseCmd(
      `\`--secrets-evidence-file\` does not show a passing \`${SECRET_SCAN_CHECK}\` check tied to the judged head ${headSha} — security.md: "SECRETS: none found" is backed by that required check's passing result on the head you judged, cited by name, and never beside a different commit.`,
      `Put the \`${SECRET_SCAN_CHECK}\` check's name and its passing conclusion in the evidence file beside the judged head sha ${headSha} — and no other commit's sha — then re-run.`
    )
  }
  const principalAllowlist = principalsOrRefuse()

  const objectivesResolution = await resolveObjectivesForPr(pr)
  const { objectivesVersion: resolvedObjectivesVersion, objectiveResults } = resolveObjectiveResultsForCommand(
    objectivesResolution,
    flags.get('--objectives-file')
  )
  refuseIfCleanVerdictHasNotMetObjective(isCleanVerdict(verdict), 'PASS', objectiveResults)
  const resolvedRulingOrdinal = judgedManifest.rulingOrdinal
  await requireJudgedManifestCurrent(judgedManifest, pr, policy, principalAllowlist)

  let comments: ReviewGateComment[]
  try {
    comments = fetchComments(pr)
  } catch (err) {
    refuseCmd(
      `Could not fetch PR ${pr}'s comments to check for a prior review round: ${err instanceof Error ? err.message : String(err)}`,
      'Check `gh auth status`/network, then re-run.'
    )
  }
  checkRoundTwo(
    pr,
    headSha,
    comments,
    principalAllowlist,
    extractSecurityReviewVerdict,
    findings,
    securityBlockingSeverities(policy),
    objectiveResults
  )

  const input: SecurityInput = {
    ...tokens,
    ...judgedEcho,
    headSha,
    verdict,
    findings,
    configScan,
    secrets: scanRegistered ? secrets : unregisteredSecretsLine(secrets),
    secretsEvidence,
    objectivesVersion: judgedManifest.objectivesVersion,
    objectiveResults,
    rulingOrdinal: resolvedRulingOrdinal,
    briefHash: judgedManifest.briefHash,
    policyDigest: judgedManifest.policyDigest,
    baseSha: judgedManifest.baseSha
  }
  const body = renderSecurityComment(input)
  checkRenderedCommentOrRefuse(body, { kind: 'security', verdict })
  if (printOnly) {
    printOnlyResult(json, role, headSha, body)
    return
  }
  const url = postComment(pr, body)

  let postComments: ReviewGateComment[]
  try {
    postComments = fetchComments(pr)
  } catch (err) {
    refuseCmd(
      `Posted the comment (${url}) but could not re-fetch PR ${pr}'s comments to self-verify: ${err instanceof Error ? err.message : String(err)}`,
      'Check `gh auth status`/network and manually confirm the posted comment parses cleanly — this command could not verify it.'
    )
  }
  const result = verifyPostedSecurity(
    postComments,
    verdict,
    headSha,
    principalAllowlist,
    body,
    resolvedObjectivesVersion,
    resolvedRulingOrdinal,
    await resolveCurrentManifest(pr, policy, principalAllowlist)
  )
  if (!result.ok) {
    refuseCmd(
      `Posted comment ${url}, but self-verification FAILED on re-parse: ${result.reason}`,
      'The posted comment does not re-parse clean through the same extractCodeReviewVerdict/extractSecurityReviewVerdict functions the merge gate calls. Do not treat the post as valid — inspect the comment and this command for drift, fix, and re-run.'
    )
  }

  if (json) {
    printJson({ posted: true, url, role, headSha, selfVerified: true })
  } else {
    process.stdout.write(
      `${body}\n\nPosted: ${url}\nSelf-verification: clean — re-parsed VERDICT is bound to head ${headSha}.\n`
    )
  }
}

// Run as a program (`vinaya-review-post`): started through the shared program entry.
if (isEntryPoint(import.meta.url, 'review-post')) {
  const { runProgram } = await import('@harness/workflow/tools/program-entry.js')
  await runProgram('review-post', async (argv: string[]) => {
    await reviewPostCommand(argv)
  })
}
