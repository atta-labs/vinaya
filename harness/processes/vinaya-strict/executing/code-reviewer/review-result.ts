/**
 * The reviewer's result — the one structured value a reviewer session ends
 * with, delivered as each CLI's native structured final output (Claude Code
 * `--json-schema`, Codex `--output-schema`) rather than three result files.
 *
 * Versioned (`schemaVersion`) and discriminated by `status`:
 *
 *  - `completed` — `role`, the `headSha` and `manifestDigest` the review is
 *    bound to, `summary`, `findings` (a role-specific `severity`, a `file`, an
 *    optional `line`, `description` and `continues`) and `objectiveResults`;
 *  - `blocked` — `role`, the same two bindings, `summary` and a typed `blocker`.
 *
 * There is no `needs_ruling` status: a reviewer never asks for a ruling.
 *
 * One schema serves both vendors, so it is written to the strictest common
 * shape (see `developer-turn-result.ts`): the union sits under one root key,
 * `reviewResult`, and every "optional" field is a required, nullable one. The
 * same zod value generates the JSON Schema the CLIs receive and validates what
 * comes back, so the two can never drift. The schema handed to a provider is
 * built for ONE role (`reviewResultJsonSchema(role)`): its `role` is that
 * role's literal and its severities are that role's scale.
 *
 * Nothing the agent writes decides anything about who it is. `role` is a
 * claim, validated against the controller's own `ReviewBinding`; so are
 * `headSha` and `manifestDigest`. Validation runs in two steps:
 * `parseReviewResult` is the shape check, `semanticErrors` the check against
 * the binding. `classifyReviewOutcome` turns a whole run — result or not —
 * into either a review or "no review"; only a review can ever count, and a
 * missing, malformed, stale, blocked, cancelled, context-exhausted,
 * provider-errored or resumed run is never approval.
 */

import { createHash } from 'node:crypto'
import { CODE_REVIEW_SEVERITY_ORDER, SECURITY_SEVERITY_ORDER } from '../../tools/task-contract/review-policy'
import type { ReviewInputManifest } from '../../tools/task-contract/review-input-manifest'
import { z } from 'zod/v4'

/** The one schema version this module produces and accepts. */
export const REVIEW_RESULT_SCHEMA_VERSION = 1

export const REVIEWER_ROLES = ['code-reviewer', 'security-reviewer'] as const
export type ReviewerRole = (typeof REVIEWER_ROLES)[number]

/** Each role's own severity scale — the scales the review policy already orders against. */
export const REVIEWER_SEVERITIES: Record<ReviewerRole, readonly string[]> = {
  'code-reviewer': CODE_REVIEW_SEVERITY_ORDER,
  'security-reviewer': SECURITY_SEVERITY_ORDER
}

/** Each role's closed list of finding categories, following that role's own doctrine check list, plus `other`. */
export const REVIEWER_CATEGORIES: Record<ReviewerRole, readonly [string, ...string[]]> = {
  'code-reviewer': [
    'brief-conformance',
    'spec-conformance',
    'scope',
    'test-honesty',
    'correctness',
    'doc-correctness',
    'blast-radius',
    'prose',
    'other'
  ],
  'security-reviewer': [
    'secret-leak',
    'crypto-handling',
    'auth',
    'agent-tooling',
    'injection',
    'dependency-risk',
    'other'
  ]
}

/** What a finding without a category is read as. */
export const UNCATEGORIZED_FINDING = 'unknown'

const ALL_CATEGORIES = [
  ...new Set([...REVIEWER_CATEGORIES['code-reviewer'], ...REVIEWER_CATEGORIES['security-reviewer']])
] as [string, ...string[]]

const ALL_SEVERITIES = [...CODE_REVIEW_SEVERITY_ORDER, ...SECURITY_SEVERITY_ORDER] as [string, ...string[]]

/** What stopped a `blocked` review, typed. */
export const REVIEW_BLOCKER_KINDS = [
  'input_missing',
  'input_unreadable',
  'diff_unavailable',
  'tooling_unavailable',
  'scope_unclear'
] as const

export const OBJECTIVE_STATUSES = ['MET', 'NOT MET'] as const

const schemaVersion = z.literal(REVIEW_RESULT_SCHEMA_VERSION)
const summary = z.string().min(1)

const FindingSchema = (severity: z.ZodType<string>, category: z.ZodType<string>, wire = false) =>
  z
    .object({
      severity,
      /**
       * The file the finding is about — required: a finding that names no file cannot be acted on. Strict structured
       * outputs make every field present, so a model with no file sends `""`: the semantic check refuses it as `rejected`.
       */
      file: z.string(),
      /** `null` when the finding is about the file as a whole. */
      line: z.number().int().min(1).nullable(),
      description: z.string().min(1).nullable(),
      /**
       * The identity of an open finding from the staged prior-findings input that this finding continues, or `null`
       * when it continues none. Strict structured outputs make every field present, so absence is `null` on the wire;
       * a stored or older result that omits the field is read as `null` (`withFindingDefaults`). It is only a hint:
       * the Engine honours it for an open identity in the same file and ignores any other string, so any string is
       * accepted here and a wrong one never rejects the review.
       */
      // The wire form is required; the reading form is typed optional so stored results without it still type-check.
      /**
       * What the finding is about, from the role's closed list. Required on the wire; a stored or older result that
       * omits it is read as `unknown` (`withFindingDefaults`), so the reading form accepts that value too.
       */
      // The wire form is required; the reading form is typed optional so stored results without it still type-check.
      category: (wire ? category : category.optional()) as z.ZodOptional<z.ZodType<string>>,
      continues: (wire ? z.string().nullable() : z.string().nullable().optional()) as z.ZodOptional<
        z.ZodNullable<z.ZodString>
      >
    })
    .strict()

const ObjectiveResultSchema = z
  .object({
    id: z.string().min(1),
    status: z.enum(OBJECTIVE_STATUSES),
    evidence: z.string().min(1)
  })
  .strict()

const BlockerSchema = z.object({ kind: z.enum(REVIEW_BLOCKER_KINDS), detail: z.string().min(1) }).strict()

function variantSchemas(
  role: z.ZodType<string>,
  severity: z.ZodType<string>,
  category: z.ZodType<string>,
  wire = false
) {
  const bound = { schemaVersion, role, headSha: z.string().min(1), manifestDigest: z.string().min(1), summary }
  return [
    z
      .object({
        ...bound,
        status: z.literal('completed'),
        findings: z.array(FindingSchema(severity, category, wire)),
        objectiveResults: z.array(ObjectiveResultSchema)
      })
      .strict(),
    z.object({ ...bound, status: z.literal('blocked'), blocker: BlockerSchema }).strict()
  ] as const
}

/** The shape check's own schema: either role, any role's severity — which role and scale applies is the controller's call. */
export const ReviewResultSchema = z.discriminatedUnion('status', [
  ...variantSchemas(
    z.enum(REVIEWER_ROLES),
    z.enum(ALL_SEVERITIES),
    z.enum([...ALL_CATEGORIES, UNCATEGORIZED_FINDING] as [string, ...string[]])
  )
])

/** The structured output the provider is asked for, for either role: the union under one root key. */
export const ReviewOutputSchema = z.object({ reviewResult: ReviewResultSchema }).strict()

export type ReviewResult = z.infer<typeof ReviewResultSchema>
export type CompletedReview = Extract<ReviewResult, { status: 'completed' }>
export type BlockedReview = Extract<ReviewResult, { status: 'blocked' }>

function roleOutputSchema(role: ReviewerRole, wire = false) {
  return z
    .object({
      reviewResult: z.discriminatedUnion('status', [
        ...variantSchemas(
          z.literal(role),
          z.enum(REVIEWER_SEVERITIES[role] as [string, ...string[]]),
          z.enum(REVIEWER_CATEGORIES[role]),
          wire
        )
      ])
    })
    .strict()
}

/** The schema as the provider receives it: `continues` is required and nullable and `category` is required, since strict outputs need every property. */
function wireOutputSchema(role?: ReviewerRole) {
  if (role !== undefined) return roleOutputSchema(role, true)
  return z
    .object({
      reviewResult: z.discriminatedUnion('status', [
        ...variantSchemas(z.enum(REVIEWER_ROLES), z.enum(ALL_SEVERITIES), z.enum(ALL_CATEGORIES), true)
      ])
    })
    .strict()
}

/**
 * The JSON Schema handed to the vendor CLI. With a `role` it is that role's:
 * its literal `role` and its severity scale. Without one it admits either
 * role, which is how the proof lets a model attempt a role or severity the
 * controller must then refuse. `$schema` is dropped: neither CLI needs it.
 */
export function reviewResultJsonSchema(role?: ReviewerRole): Record<string, unknown> {
  const schema = wireOutputSchema(role)
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>
  return rest
}

/** What the controller knows about one reviewer's dispatch — never read from the agent. */
export type ReviewBinding = {
  readonly role: ReviewerRole
  /** The round's judged head. */
  readonly headSha: string
  /** `manifestDigest` of the one review-input manifest both reviewers were dispatched against. */
  readonly manifestDigest: string
  /** The objective ids the frozen brief carries. */
  readonly objectiveIds: readonly string[]
  /**
   * The run, round and attempt this dispatch belongs to. The result carries
   * none of them: it is read from this dispatch's own process, so the
   * controller attaches them to the accepted review itself.
   */
  readonly runId?: string
  readonly round?: number
  readonly attempt?: number
}

/** The digest the controller binds a review to: SHA-256 over the manifest's fields in a fixed key order. */
export function manifestDigest(manifest: ReviewInputManifest): string {
  const ordered = {
    manifestVersion: manifest.manifestVersion ?? 2,
    headSha: manifest.headSha,
    baseSha: manifest.baseSha,
    briefHash: manifest.briefHash,
    objectivesVersion: manifest.objectivesVersion,
    rulingOrdinal: manifest.rulingOrdinal,
    pauseBoundRuling: manifest.pauseBoundRuling ?? null,
    policyDigest: manifest.policyDigest
  }
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex')
}

export type ReviewValidation =
  | { ok: true; result: ReviewResult }
  | { ok: false; stage: 'schema' | 'semantic'; errors: string[] }

/**
 * Reads a result written before findings carried `continues` or `category`: a finding that omits `continues`
 * continues nothing, and one that omits `category` is read as `unknown`.
 * Anything that is not the expected container shape is returned as it came, for the schema check to refuse.
 */
function withFindingDefaults(value: unknown): unknown {
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
  if (!isRecord(value) || !isRecord(value.reviewResult)) return value
  const result = value.reviewResult
  if (!Array.isArray(result.findings)) return value
  const findings = result.findings.map((f: unknown) => {
    if (!isRecord(f)) return f
    return {
      ...f,
      ...('continues' in f ? {} : { continues: null }),
      ...('category' in f ? {} : { category: UNCATEGORIZED_FINDING })
    }
  })
  return { ...value, reviewResult: { ...result, findings } }
}

/** The shape check alone: does `value` match the schema the provider was given? Returns the unwrapped result. */
export function parseReviewResult(value: unknown): ReviewValidation {
  const parsed = ReviewOutputSchema.safeParse(withFindingDefaults(value))
  if (!parsed.success) {
    return {
      ok: false,
      stage: 'schema',
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    }
  }
  // A category on the other role's list is a schema violation, like a severity off the role's own scale.
  const result = parsed.data.reviewResult
  if (result.status === 'completed') {
    const list: readonly string[] = REVIEWER_CATEGORIES[result.role as ReviewerRole]
    const allowed = [...list, UNCATEGORIZED_FINDING]
    const errors = result.findings.flatMap((f, i) =>
      f.category === undefined || allowed.includes(f.category)
        ? []
        : [
            `reviewResult.findings.${i}.category: ${JSON.stringify(f.category)} is not on the ${result.role} list (${list.join('|')})`
          ]
    )
    if (errors.length > 0) return { ok: false, stage: 'schema', errors }
  }
  return { ok: true, result }
}

/** Errors that make a result belong to another review than this one — a stale or crossed result. */
export function bindingErrors(result: ReviewResult, binding: ReviewBinding): string[] {
  const errors: string[] = []
  if (result.role !== binding.role) {
    errors.push(`role: the result names ${result.role} but this dispatch is ${binding.role}`)
  }
  if (result.headSha !== binding.headSha) {
    errors.push(`headSha: the result is bound to ${result.headSha}, the judged head is ${binding.headSha}`)
  }
  if (result.manifestDigest !== binding.manifestDigest) {
    errors.push('manifestDigest: the result is bound to a different review-input manifest')
  }
  return errors
}

/** The rules a schema cannot express, checked against the controller's own binding. */
export function semanticErrors(result: ReviewResult, binding: ReviewBinding): string[] {
  const errors = bindingErrors(result, binding)
  if (result.status !== 'completed') return errors
  const severities = REVIEWER_SEVERITIES[binding.role]
  for (const [i, finding] of result.findings.entries()) {
    if (!severities.includes(finding.severity)) {
      errors.push(
        `findings.${i}.severity: ${JSON.stringify(finding.severity)} is not on the ${binding.role} scale (${severities.join('|')})`
      )
    }
    if (finding.file.trim().length === 0) errors.push(`findings.${i}.file: a finding must name a file`)
  }
  const known = new Set(binding.objectiveIds)
  for (const objective of result.objectiveResults) {
    if (!known.has(objective.id)) {
      errors.push(`objectiveResults: unknown objective id ${JSON.stringify(objective.id)} (not in the brief)`)
    }
  }
  return errors
}

/** The controller's whole acceptance check: the shape, then the semantics. Only `ok: true` is ever a review. */
export function validateReviewResult(value: unknown, binding: ReviewBinding): ReviewValidation {
  const parsed = parseReviewResult(value)
  if (!parsed.ok) return parsed
  const errors = semanticErrors(parsed.result, binding)
  return errors.length > 0 ? { ok: false, stage: 'semantic', errors } : parsed
}

/** Why a run produced no review. */
export type NoReviewReason =
  | 'missing'
  | 'malformed'
  | 'stale'
  | 'role_mismatch'
  | 'rejected'
  | 'blocked'
  | 'cancelled'
  | 'context_exhausted'
  | 'provider_error'
  | 'duplicate'
  | 'resumed'

export type ReviewOutcome =
  /** An accepted review, carrying the controller's own binding it was accepted under. */
  | { kind: 'review'; result: CompletedReview; binding: ReviewBinding }
  /** No review. `blocked` carries the result only once it is bound to this dispatch's role, head and manifest. */
  | { kind: 'no_review'; reason: NoReviewReason; detail: string; blocked?: BlockedReview }

/** What a finished reviewer run showed at the adapter boundary. */
export type ReviewRunFacts = {
  /** The run was killed before it finished. */
  cancelled: boolean
  /** The run continued an earlier provider session instead of starting a fresh one. */
  resumed?: boolean
  /** The stream's own terminal outcome, when it reported one (`success`, `turn.failed`, …). */
  terminal: string | null
  /** Error text the stream or the process reported. */
  errors: readonly string[]
  /** Whether the stream carried a structured result at all. */
  hasResult: boolean
  /** The value read, before any validation. */
  raw: unknown
}

const CONTEXT_EXHAUSTED = /context (window|length)|prompt is too long|too many tokens|maximum context|token limit/i
const TERMINAL_FAILURE = /error|failed/i

/**
 * One run's outcome. Everything but a completed, schema-valid, bound,
 * semantically valid result is "no review" — the order below says which
 * reason wins when several apply, and none of them is approval.
 */
export function classifyReviewOutcome(facts: ReviewRunFacts, binding: ReviewBinding): ReviewOutcome {
  const noReview = (reason: NoReviewReason, detail: string): ReviewOutcome => ({ kind: 'no_review', reason, detail })
  const errorText = facts.errors.join(' | ')
  if (facts.resumed === true) return noReview('resumed', 'a reviewer runs only on a fresh session, never a resumed one')
  if (facts.cancelled) return noReview('cancelled', 'the run was cancelled before it finished')
  if (CONTEXT_EXHAUSTED.test(errorText)) return noReview('context_exhausted', errorText)
  if (!facts.hasResult) {
    const failed = (facts.terminal !== null && TERMINAL_FAILURE.test(facts.terminal)) || errorText.length > 0
    return failed
      ? noReview('provider_error', `${facts.terminal ?? 'the run'} ended with no result: ${errorText}`)
      : noReview('missing', 'the stream carried no structured result')
  }
  const parsed = parseReviewResult(facts.raw)
  if (!parsed.ok) return noReview('malformed', parsed.errors.join('; '))
  // A blocked result is held to the same binding as a completed one: one
  // naming the other role, another head or another manifest is refused as
  // crossed or stale before its blocker is read at all.
  const unbound = bindingErrors(parsed.result, binding)
  if (parsed.result.status === 'blocked') {
    if (unbound.length === 0) {
      const detail = `${parsed.result.blocker.kind}: ${parsed.result.blocker.detail}`
      return { kind: 'no_review', reason: 'blocked', detail, blocked: parsed.result }
    }
    return noReview(parsed.result.role !== binding.role ? 'role_mismatch' : 'stale', unbound.join('; '))
  }
  const errors = semanticErrors(parsed.result, binding)
  if (errors.length === 0) return { kind: 'review', result: parsed.result, binding }
  if (parsed.result.role !== binding.role) return noReview('role_mismatch', errors.join('; '))
  if (unbound.length > 0) return noReview('stale', errors.join('; '))
  return noReview('rejected', errors.join('; '))
}

/**
 * Whether a `blocked` result asks a question only the Principal can answer.
 * A blocked result is never a review; the controller alone decides what
 * follows it. An unclear scope is a ruling question, so the round pauses for
 * the Principal; every other blocker is an input or tooling failure, which a
 * fresh dispatch may not hit again.
 */
export function reviewBlockerNeedsRuling(kind: (typeof REVIEW_BLOCKER_KINDS)[number]): boolean {
  return kind === 'scope_unclear'
}

/**
 * One round's collection of reviews: each role holds at most one accepted
 * review, and a second offered for the same role is refused, never merged.
 */
export class RoundReviews {
  private readonly accepted = new Map<ReviewerRole, CompletedReview>()

  /** Offers a role's outcome; returns what the round recorded for it. */
  offer(role: ReviewerRole, outcome: ReviewOutcome): ReviewOutcome {
    if (outcome.kind !== 'review') return outcome
    if (this.accepted.has(role)) {
      return { kind: 'no_review', reason: 'duplicate', detail: `${role} already has an accepted review this round` }
    }
    this.accepted.set(role, outcome.result)
    return outcome
  }

  get(role: ReviewerRole): CompletedReview | undefined {
    return this.accepted.get(role)
  }

  get size(): number {
    return this.accepted.size
  }
}
