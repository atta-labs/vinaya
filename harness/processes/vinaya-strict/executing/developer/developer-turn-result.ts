/**
 * The Developer's turn result — the one structured value a Developer turn ends
 * with, delivered as each CLI's native structured final output (Claude Code
 * `--json-schema`, Codex `--output-schema`) rather than parsed out of prose.
 *
 * Versioned (`schemaVersion`) and discriminated by `status`:
 *
 *  - `completed` — `summary`, `confidence` (a whole percent),
 *    `confidenceExplanation`, `addressedFindingIds`, `sourceUses`, and the
 *    optional `reportedChecks`;
 *  - `blocked` — `summary`, a typed `blocker`, optional `sourceUses`;
 *  - `needs_ruling` — `summary`, a typed `rulingRequest`, optional `sourceUses`.
 *
 * `completed` also reports `assumptions`, a bounded list of what the turn took
 * as true without proof. Engine flow v2 requires it (an empty list says "none");
 * a result recorded before the field existed decodes with it absent, and an
 * absent list is never read as an attested empty one.
 *
 * Confidence exists only on `completed`. `sourceUses` is required on
 * `completed` when the brief names required sources, and is optional
 * diagnostic context on the other two.
 *
 * One schema serves both vendors, so it is written to the strictest common
 * shape: OpenAI structured outputs (which Codex's `--output-schema` uses)
 * refuse a root that is not a plain object and refuse an optional property, so
 * the union sits under one root key, `turnResult`, and every "optional" field
 * is a required, nullable one. The same zod value generates the JSON Schema
 * the CLIs receive and validates what comes back, so the two can never drift.
 *
 * Validation runs in two steps. `parseDeveloperTurnResult` is the shape check
 * (the schema the provider was given); `validateDeveloperTurnResult` adds the
 * semantic check against the turn's own context — a finding id the round never
 * raised, a ruling request naming no decision the Principal may take, a
 * required source left unreported — which a schema cannot express.
 */

import { redact } from '@harness/kernel/log/redact'
import { CONFIDENCE_REASON_MAX_LENGTH } from '@harness/kernel/log/schema'
import { z } from 'zod/v4'

/** The one schema version this module produces and accepts. */
export const DEVELOPER_TURN_RESULT_SCHEMA_VERSION = 1

/** What stopped a `blocked` turn — the Developer doctrine's own stop conditions, typed. */
export const BLOCKER_KINDS = [
  'dependency_unmerged',
  'conflict_open',
  'preflight_failed',
  'premise_stale',
  'brief_contradicts_code',
  'test_failure',
  'destructive_unauthorized',
  'tooling_unavailable'
] as const

/** The most assumptions one completed turn reports, and the longest one. */
export const ASSUMPTIONS_MAX_COUNT = 8
export const ASSUMPTION_MAX_LENGTH = 400

/** The longest file path a contest cites. */
export const CONTEST_FILE_MAX_LENGTH = 400

const schemaVersion = z.literal(DEVELOPER_TURN_RESULT_SCHEMA_VERSION)
const assumptionList = z.array(z.string().min(1).max(ASSUMPTION_MAX_LENGTH)).max(ASSUMPTIONS_MAX_COUNT)
const summary = z.string().min(1)

const SourceUseSchema = z
  .object({
    /** The required source exactly as the brief names it (a URL or an in-repo path). */
    source: z.string().min(1),
    /** What the source decided in this turn's work. */
    use: z.string().min(1)
  })
  .strict()

/**
 * A contest of one handed-over finding: its id and the exact file and line of the candidate code the Developer
 * cites. No prose field exists on purpose — the fresh reviewer for the finding receives the finding and the cited
 * code, never the Developer's justification.
 */
const ContestedFindingSchema = z
  .object({
    findingId: z.string().min(1),
    /** A repository-relative path in the judged candidate. */
    file: z.string().min(1).max(CONTEST_FILE_MAX_LENGTH),
    /** A 1-based line of that file at the judged commit. */
    line: z.number().int().min(1)
  })
  .strict()

export type ContestedFinding = z.infer<typeof ContestedFindingSchema>

const ReportedCheckSchema = z
  .object({
    command: z.string().min(1),
    outcome: z.enum(['pass', 'fail'])
  })
  .strict()

export type DeveloperTurnSchemaContext = Pick<
  DeveloperTurnContext,
  'knownFindingIds' | 'requiredSources' | 'requireAssumptions' | 'allowContests'
>

/**
 * Builds the provider schema from the same handoff and Documentation manifest
 * the controller will later judge. `max` rather than a schema `contains`
 * constraint is intentional: both vendors accept enum/length constraints,
 * while the controller retains the coverage check for a duplicate source.
 */
function developerTurnResultSchema(context: DeveloperTurnSchemaContext) {
  const sourceUses =
    context.requiredSources.length === 0
      ? z.array(SourceUseSchema).length(0)
      : z
          .array(SourceUseSchema.extend({ source: z.enum(context.requiredSources as [string, ...string[]]) }))
          .length(context.requiredSources.length)
  const addressedFindingIds = z
    .array(
      context.knownFindingIds.length === 0
        ? z.string().min(1)
        : z.enum(context.knownFindingIds as [string, ...string[]])
    )
    .max(context.knownFindingIds.length)

  // The same handoff ids bound a contest as bound an addressed finding; both vendors receive the same shape.
  const contestedFindings = z
    .array(
      ContestedFindingSchema.extend({
        findingId:
          context.knownFindingIds.length === 0
            ? z.string().min(1)
            : z.enum(context.knownFindingIds as [string, ...string[]])
      })
    )
    .max(context.knownFindingIds.length)

  const CompletedSchema = z
    .object({
      schemaVersion,
      status: z.literal('completed'),
      summary,
      confidence: z.number().int().min(0).max(100),
      confidenceExplanation: z.string().min(1).max(CONFIDENCE_REASON_MAX_LENGTH),
      addressedFindingIds,
      sourceUses,
      reportedChecks: z.array(ReportedCheckSchema).nullable(),
      // Required, possibly empty, only where the turn's context asks for it (Engine flow v2).
      ...(context.requireAssumptions === true ? { assumptions: assumptionList } : {}),
      ...(context.allowContests === true ? { contestedFindings } : {})
    })
    .strict()

  const BlockedSchema = z
    .object({
      schemaVersion,
      status: z.literal('blocked'),
      summary,
      blocker: z
        .object({
          kind: z.enum(BLOCKER_KINDS),
          detail: z.string().min(1)
        })
        .strict(),
      sourceUses: z.array(SourceUseSchema).nullable()
    })
    .strict()

  const NeedsRulingSchema = z
    .object({
      schemaVersion,
      status: z.literal('needs_ruling'),
      summary,
      rulingRequest: z
        .object({
          question: z.string().min(1),
          /** The decisions the Developer asks the Principal to choose between — each must be one the turn permits. */
          decisions: z.array(z.string().min(1))
        })
        .strict(),
      sourceUses: z.array(SourceUseSchema).nullable()
    })
    .strict()

  /** The discriminated union itself — the value a turn reports. */
  return z.discriminatedUnion('status', [CompletedSchema, BlockedSchema, NeedsRulingSchema])
}

/** The unconstrained type schema, used only for TypeScript inference. */
export const DeveloperTurnResultSchema = z.discriminatedUnion('status', [
  z
    .object({
      schemaVersion,
      status: z.literal('completed'),
      summary,
      confidence: z.number().int().min(0).max(100),
      confidenceExplanation: z.string().min(1).max(CONFIDENCE_REASON_MAX_LENGTH),
      addressedFindingIds: z.array(z.string().min(1)),
      sourceUses: z.array(SourceUseSchema).nullable(),
      reportedChecks: z.array(ReportedCheckSchema).nullable(),
      /** Absent on a result recorded before the field existed: a legacy result, never an attested empty list. */
      assumptions: assumptionList.optional(),
      /** Absent outside Engine flow v2 and on a result recorded before the field existed: no contest. */
      contestedFindings: z.array(ContestedFindingSchema).optional()
    })
    .strict(),
  z
    .object({
      schemaVersion,
      status: z.literal('blocked'),
      summary,
      blocker: z.object({ kind: z.enum(BLOCKER_KINDS), detail: z.string().min(1) }).strict(),
      sourceUses: z.array(SourceUseSchema).nullable()
    })
    .strict(),
  z
    .object({
      schemaVersion,
      status: z.literal('needs_ruling'),
      summary,
      rulingRequest: z.object({ question: z.string().min(1), decisions: z.array(z.string().min(1)) }).strict(),
      sourceUses: z.array(SourceUseSchema).nullable()
    })
    .strict()
])

/** The structured output the provider is asked for: the union under one root key (see the module comment). */
export const DeveloperTurnOutputSchema = z.object({ turnResult: DeveloperTurnResultSchema }).strict()

export type DeveloperTurnResult = z.infer<typeof DeveloperTurnResultSchema>
export type DeveloperTurnOutput = z.infer<typeof DeveloperTurnOutputSchema>

/**
 * The JSON Schema handed to the vendor CLI — generated from the same zod value
 * that validates the reply. `$schema` is dropped: neither CLI needs it, and a
 * provider that rejects unknown root keywords would refuse the whole schema.
 */
export function developerTurnResultJsonSchema(context: DeveloperTurnSchemaContext): Record<string, unknown> {
  const output = z.object({ turnResult: developerTurnResultSchema(context) }).strict()
  const { $schema: _dropped, ...schema } = z.toJSONSchema(output, { target: 'draft-7' }) as Record<string, unknown>
  return schema
}

/** What the semantic check needs from the turn it judges. */
export type DeveloperTurnContext = {
  /** Every finding id the round handed the Developer — `addressedFindingIds` may name only these. */
  readonly knownFindingIds: readonly string[]
  /** The brief's required documentation sources — a `completed` turn must report a use for each. */
  readonly requiredSources: readonly string[]
  /** The decisions a ruling request may ask the Principal for. */
  readonly permissibleDecisions: readonly string[]
  /** Engine flow v2: a `completed` turn must report `assumptions`, an explicit empty list when it made none. */
  readonly requireAssumptions?: boolean
  /** Engine flow v2: a `completed` turn reports `contestedFindings`, the handed-over findings it disputes. */
  readonly allowContests?: boolean
}

export type TurnResultValidation =
  | { ok: true; result: DeveloperTurnResult }
  | { ok: false; stage: 'schema' | 'semantic'; errors: string[] }

/**
 * Providers receive the narrower per-turn schema, while this shape check
 * accepts the shared representation so semantic diagnostics can name the
 * missing sources or unexpected findings rather than a generic array bound.
 */
export function parseDeveloperTurnResult(value: unknown, _context: DeveloperTurnSchemaContext): TurnResultValidation {
  const parsed = DeveloperTurnOutputSchema.safeParse(value)
  if (!parsed.success) {
    return {
      ok: false,
      stage: 'schema',
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    }
  }
  return { ok: true, result: parsed.data.turnResult }
}

/**
 * The contest rules a schema cannot express: contests exist only where the flow allows them, each names a finding
 * the round actually handed over, a finding is contested once, and a finding is either contested or addressed — a
 * contest never also claims the fix. Whether the cited file and line resolve at the judged commit is the
 * controller's own read, never the result's word (`judgeTurn`).
 */
function contestErrors(
  contested: readonly ContestedFinding[] | undefined,
  addressed: readonly string[],
  context: DeveloperTurnContext
): string[] {
  const list = contested ?? []
  if (list.length === 0) return []
  if (context.allowContests !== true) return ['contestedFindings: this flow takes no contest of a finding']
  const errors: string[] = []
  const known = new Set(context.knownFindingIds)
  const seen = new Set<string>()
  for (const contest of list) {
    if (!known.has(contest.findingId))
      errors.push(
        `contestedFindings: unknown finding id ${JSON.stringify(contest.findingId)}; valid finding ids: ${context.knownFindingIds.map((value) => JSON.stringify(value)).join(', ') || '(none)'}`
      )
    if (seen.has(contest.findingId))
      errors.push(`contestedFindings: finding ${JSON.stringify(contest.findingId)} is contested twice`)
    seen.add(contest.findingId)
    if (addressed.includes(contest.findingId))
      errors.push(`contestedFindings: finding ${JSON.stringify(contest.findingId)} is also listed as addressed`)
    if (!isRepositoryRelativePath(contest.file))
      errors.push(
        `contestedFindings: file ${JSON.stringify(contest.file)} is not a repository-relative path inside the candidate`
      )
  }
  return errors
}

/** A path inside the repository: relative, with no empty, `.` or `..` segment, no backslash and no NUL. */
export function isRepositoryRelativePath(file: string): boolean {
  if (file.startsWith('/') || file.includes(String.fromCharCode(92)) || file.includes(String.fromCharCode(0)))
    return false
  return file.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/** The semantic rules a schema cannot express, checked against the turn's own context. */
export function semanticErrors(result: DeveloperTurnResult, context: DeveloperTurnContext): string[] {
  const errors: string[] = []
  if (result.status === 'completed') {
    const known = new Set(context.knownFindingIds)
    if (result.addressedFindingIds.length > context.knownFindingIds.length) {
      errors.push(
        `addressedFindingIds: expected at most ${context.knownFindingIds.length} finding ids; valid finding ids: ${context.knownFindingIds.map((value) => JSON.stringify(value)).join(', ') || '(none)'}`
      )
    }
    for (const id of result.addressedFindingIds) {
      if (!known.has(id))
        errors.push(
          `addressedFindingIds: unknown finding id ${JSON.stringify(id)}; valid finding ids: ${context.knownFindingIds.map((value) => JSON.stringify(value)).join(', ') || '(none)'}`
        )
    }
    if (result.confidenceExplanation.length > CONFIDENCE_REASON_MAX_LENGTH) {
      errors.push(`confidenceExplanation: longer than ${CONFIDENCE_REASON_MAX_LENGTH} characters`)
    }
    errors.push(...contestErrors(result.contestedFindings, result.addressedFindingIds, context))
    if (context.requireAssumptions === true && result.assumptions === undefined)
      errors.push('assumptions: required — report every assumption this turn made, or an empty list when it made none')
    const reportedUses = result.sourceUses ?? []
    if (context.requiredSources.length === 0) {
      if (result.sourceUses === null || reportedUses.length > 0)
        errors.push('sourceUses: expected an empty list because this turn has no required sources')
    } else {
      if (reportedUses.length !== context.requiredSources.length) {
        errors.push(
          `sourceUses: expected exactly ${context.requiredSources.length} uses for sources: ${context.requiredSources.map((value) => JSON.stringify(value)).join(', ')}`
        )
      }
      const required = new Set(context.requiredSources)
      for (const use of reportedUses) {
        if (!required.has(use.source))
          errors.push(
            `sourceUses: unexpected source ${JSON.stringify(use.source)}; expected sources: ${context.requiredSources.map((value) => JSON.stringify(value)).join(', ')}`
          )
      }
      const reported = new Set(reportedUses.map((u) => u.source))
      for (const source of context.requiredSources) {
        if (!reported.has(source))
          errors.push(
            `sourceUses: no use reported for required source ${JSON.stringify(source)}; expected sources: ${context.requiredSources.map((value) => JSON.stringify(value)).join(', ')}`
          )
      }
    }
  }
  if (result.status === 'needs_ruling') {
    const permissible = new Set(context.permissibleDecisions)
    if (!result.rulingRequest.decisions.some((d) => permissible.has(d))) {
      errors.push('rulingRequest.decisions: names no permissible decision')
    } else if (!result.rulingRequest.decisions.some((d) => permissible.has(d) && !NON_SCOPE_DECISIONS.includes(d))) {
      // A question the brief already answers: no scope decision is open, so the Developer decides it.
      errors.push(IN_BRIEF_QUESTION_FAILURE)
    }
    for (const d of result.rulingRequest.decisions) {
      if (!permissible.has(d))
        errors.push(`rulingRequest.decisions: ${JSON.stringify(d)} is not a permissible decision`)
    }
  }
  return errors
}

/** The ruling decisions that change what the task may touch or do: the only ones a Developer question may ask for. */
export const SCOPE_DECISIONS = ['amend_brief', 'widen_surface', 'supersede_task'] as const

/** The permitted decisions that settle no scope: proceeding as briefed, or stopping, leaves nothing for a ruling to widen. */
const NON_SCOPE_DECISIONS: readonly string[] = ['proceed_as_briefed', 'stop_task']

/** The typed refusal an in-brief question gets, as the correction instruction the Developer reads. */
export const IN_BRIEF_QUESTION_FAILURE =
  'rulingRequest.decisions: in-brief question — the brief already settles it. Decide it yourself, record the choice as an assumption, and finish the work; ask only to amend_brief, widen_surface or supersede_task'

/** A backticked token in a Developer's own words that reads as a repository path or glob: relative, no `..`. */
const NAMED_REPOSITORY_PATH = /^[A-Za-z0-9._@*-][A-Za-z0-9._@*/-]*$/

/**
 * The backticked repository paths a Developer's ruling request names in its question and summary, in order and
 * without repeats — possibly none. Pure: a tracked file's folder mapping is the widen continuation's own concern.
 */
export function rulingRequestPaths(question: string, summary: string): string[] {
  const named = [...`${question}\n${summary}`.matchAll(/`([^`\s]+)`/g)]
    .map((m) => m[1] as string)
    .filter((t) => t.includes('/') && !t.includes('..') && NAMED_REPOSITORY_PATH.test(t))
  return [...new Set(named)]
}

/** Whether a ruling request offers `widen_surface`, whatever other decisions it offers. */
export const offersWidenSurface = (decisions: readonly string[]): boolean => decisions.includes('widen_surface')

/** The correction a widen-only request for paths that need no ruling gets, as the instruction the Developer reads. */
export const WIDEN_NOT_NEEDED_FAILURE =
  "rulingRequest.decisions: widen_surface needs no ruling — a path outside the Surface that is not protected is edited with no question. Edit and publish it; the driver records it in the pull request body's beyond-Surface block for the reviewers. If an objective itself must change, ask again with amend_brief or supersede_task alone, without widen_surface. Ask only when a protected administrative path the Surface does not cover is needed, and name that path in backticks"

/** Whether a rejection's failures are the widen-not-needed correction. */
export const isWidenNotNeededRejection = (failures: readonly string[]): boolean =>
  failures.includes(WIDEN_NOT_NEEDED_FAILURE)

/** Whether a rejection's failures are the in-brief question refusal. */
export const isInBriefQuestionRejection = (failures: readonly string[]): boolean =>
  failures.includes(IN_BRIEF_QUESTION_FAILURE)

// --- the bounded refusal ledger -------------------------------------------------

/**
 * One ordered line of the ledger: an outcome the controller counts (a tool call's result, or a refused in-brief
 * question), or the mark that a Developer prompt held a ruling, which is neither a refusal nor a success.
 */
export type RefusalReceipt = {
  /** The identity a receipt is stored under once; a second receipt with the same id is a replay and counts nothing. */
  id: string
  kind: 'tool_success' | 'tool_refusal' | 'question_refusal' | 'ruling'
  tool?: string
  check?: string
  /** The refusal's retry disposition when the tool named one (`human_decision` is a finding only the Principal can rule on). */
  disposition?: string
  /** Why the check refused, from its own reason list, when the refusal named one; a line stored without it reads as no reason. */
  reason?: string
  /** The review round the Developer was in when the outcome was observed. */
  round?: number
  /** The refusal's error class, which tells a code host outage (`dependency_unavailable`) from a rate limit. */
  errorClass?: string
  /** The run the refusal happened in: the file is one for a task, over several runs of it. */
  runId?: string
  /**
   * What the refusal told the Developer, as `keptRefusalMessage` keeps it. It stays in this file on this machine:
   * no Log event, pause detail or stored proposal carries it.
   */
  message?: string
}

/**
 * The reason of the one publication refusal that names paths outside the Surface, which the ruling that continued the
 * run does not widen: only a `widen-surface` ruling lets those paths publish.
 */
export const OUTSIDE_SURFACE_UNRULED_REASON = 'outside-surface-unruled'

/**
 * Whether the newest publication or ruling line of the ledger is a publication refused for such paths, so that a
 * request to widen the Surface is one the Principal must answer. Lines of other tools and of refused questions decide
 * nothing.
 */
export function publicationAwaitsWidenRuling(receipts: readonly RefusalReceipt[]): boolean {
  const newest = [...receipts].reverse().find((r) => r.kind === 'ruling' || r.tool === 'publish_changes')
  return newest?.kind === 'tool_refusal' && newest.reason === OUTSIDE_SURFACE_UNRULED_REASON
}

/** The most characters of a refusal's message the ledger keeps. */
export const KEPT_REFUSAL_MESSAGE_LIMIT = 2000

/**
 * The message of a refusal as the ledger keeps it: secrets, addresses with credentials and the home folder's path
 * taken out, then cut. `undefined` when there is nothing to keep or the redaction fails — never the raw text.
 */
export function keptRefusalMessage(message: string, home: string): string | undefined {
  try {
    // The shared redaction reads http addresses; an address of any other scheme loses its credentials here.
    let clean = redact(message, home).replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s"'`<>]+@/gi, '$1<redacted>@')
    // It also shortens the home folder only after some characters; what it left behind goes too.
    const folder = home.replace(/[/\\]+$/, '')
    if (folder !== '') clean = clean.split(folder).join('~')
    return clean === '' ? undefined : clean.slice(0, KEPT_REFUSAL_MESSAGE_LIMIT)
  } catch {
    return undefined
  }
}

/** The retry disposition of a refusal the code host's rate limit caused; it waits for the reset. */
export const AFTER_RESET_DISPOSITION = 'after_reset'

/** The round's refusals in order: a successful call and a ruling's line are none. */
const roundRefusals = (receipts: readonly RefusalReceipt[], round: number): RefusalReceipt[] =>
  receipts.filter((r) => r.round === round && r.kind !== 'tool_success' && r.kind !== 'ruling')

/** Whether the round's newest refusal is one the code host's rate limit caused. */
export function newestRoundRefusalWaitsForReset(receipts: readonly RefusalReceipt[], round: number): boolean {
  const refusals = roundRefusals(receipts, round)
  // The hook's output can quote text the Developer wrote, so the waits in one round are bounded: past the cap the
  // claim is no longer taken for the code host's limit and falls back to the refusal bound.
  if (refusals.filter((r) => r.disposition === AFTER_RESET_DISPOSITION).length > MAX_RATE_LIMIT_WAITS_PER_ROUND)
    return false
  return refusals.at(-1)?.disposition === AFTER_RESET_DISPOSITION
}

/** The rate-limit refusals one review round takes before its blocker claim stops routing to the self-resuming wait. */
export const MAX_RATE_LIMIT_WAITS_PER_ROUND = 20

/** The error class of a refusal the code host's outage caused: it waits for the host and is told apart from a rate limit. */
export const OUTAGE_ERROR_CLASS = 'dependency_unavailable'

/** Whether the round's newest refusal is one a code host outage caused, within the round's wait bound. */
export function newestRoundRefusalIsOutage(receipts: readonly RefusalReceipt[], round: number): boolean {
  if (!newestRoundRefusalWaitsForReset(receipts, round)) return false
  const newest = roundRefusals(receipts, round).at(-1)
  return newest?.errorClass === OUTAGE_ERROR_CLASS
}

/**
 * Whether the round has met more waits for the code host than its bound and its newest refusal is one of them: the
 * blocked turn then pauses for a ruling as an ordinary escalation, never as an unsupported claim.
 */
export function roundWaitsSpent(receipts: readonly RefusalReceipt[], round: number): boolean {
  const refusals = roundRefusals(receipts, round)
  return (
    refusals.filter((r) => r.disposition === AFTER_RESET_DISPOSITION).length > MAX_RATE_LIMIT_WAITS_PER_ROUND &&
    refusals.at(-1)?.disposition === AFTER_RESET_DISPOSITION
  )
}

const PRE_PUSH_HOOK_CHECK = 'pre-push-hook'
const COMMIT_GATE_CHECKS: ReadonlySet<string> = new Set(['commit-header', 'commit-hook'])

export const CONSECUTIVE_REFUSAL_LIMIT = 3
export const TOTAL_REFUSAL_LIMIT = 20

export type RefusalTally = { consecutive: number; total: number; capped: boolean; cause: string | null }

/** Counts an ordered receipt list once per id: a success or a ruling's line resets the consecutive count only, never the total. */
export function tallyRefusals(receipts: readonly RefusalReceipt[]): RefusalTally {
  const seen = new Set<string>()
  let consecutive = 0
  let total = 0
  // Commit-gate refusals inside the current run of consecutive refusals.
  let commitGateRefusals = 0
  for (const receipt of receipts) {
    if (seen.has(receipt.id)) continue
    seen.add(receipt.id)
    // A refusal that waits for the code host's rate limit to reset is the host's, not the Developer's: it is neither
    // a refusal nor a success, so it counts nothing and resets nothing. A publish refused at its push hook got past
    // its commit gates, so the commit-gate refusals of the current run leave the consecutive count (the total keeps
    // them); this holds whatever the hook's output says, since reaching the hook proves the commit passed.
    if (receipt.disposition === AFTER_RESET_DISPOSITION) {
      if (receipt.tool === 'publish_changes' && receipt.check === PRE_PUSH_HOOK_CHECK) {
        consecutive -= commitGateRefusals
        commitGateRefusals = 0
      }
      continue
    }
    if (receipt.kind === 'tool_success' || receipt.kind === 'ruling') {
      consecutive = 0
      commitGateRefusals = 0
    } else {
      consecutive += 1
      total += 1
      if (receipt.tool === 'publish_changes' && receipt.check !== undefined && COMMIT_GATE_CHECKS.has(receipt.check))
        commitGateRefusals += 1
    }
  }
  const cause =
    consecutive >= CONSECUTIVE_REFUSAL_LIMIT
      ? `${consecutive} consecutive refusals (limit ${CONSECUTIVE_REFUSAL_LIMIT})`
      : total >= TOTAL_REFUSAL_LIMIT
        ? `${total} refusals in the task (limit ${TOTAL_REFUSAL_LIMIT})`
        : null
  return { consecutive, total, capped: cause !== null, cause }
}

// --- blocker routing -------------------------------------------------------------

/** What the controller itself observed about a claimed blocker; never the Developer's own words. */
export type BlockerObservation = 'confirmed' | 'unsupported' | 'unknown'

/** The words that mark a blocker failure as an unsupported claim, not a malformed result. */
export const UNSUPPORTED_BLOCKER_MARK = "is not supported by the controller's own observation"

export type BlockerRoute =
  | { route: 'pause' }
  | { route: 'recover' }
  | { route: 'rate_limit' }
  | { route: 'forge_outage' }
  | { route: 'refuse'; failure: string }

/**
 * Where a reported blocker goes. Dependency, conflict, preflight and test claims stand only on the controller's own
 * observation; a premise or brief claim is repaired by form first; destructive authorization reaches the Principal;
 * tooling unavailable reaches the Principal only once the refusal cap is spent.
 */
export function routeBlocker(
  kind: (typeof BLOCKER_KINDS)[number],
  observation: BlockerObservation,
  facts: { capped: boolean; repairTried: boolean; rateLimited?: boolean; outage?: boolean; waitsSpent?: boolean }
): BlockerRoute {
  const unsupported = (why: string): BlockerRoute => ({
    route: 'refuse',
    failure: `blocker.kind: ${kind} ${UNSUPPORTED_BLOCKER_MARK} — ${why}`
  })
  switch (kind) {
    case 'destructive_unauthorized':
      return { route: 'pause' }
    case 'tooling_unavailable':
      // The code host's rate limit is waited out by the driver, never a stop for the Principal.
      if (!facts.capped && facts.rateLimited === true)
        return facts.outage === true ? { route: 'forge_outage' } : { route: 'rate_limit' }
      // The round's waits for the code host are spent: an ordinary escalation, neither a refusal nor the refusal bound.
      if (!facts.capped && facts.waitsSpent === true) return { route: 'pause' }
      return facts.capped
        ? { route: 'pause' }
        : unsupported('retry the tool; the stop is for the Principal only once repeated refusals reach their cap')
    case 'premise_stale':
    case 'brief_contradicts_code':
      return facts.repairTried
        ? { route: 'pause' }
        : unsupported('call repair_plan first; report only the finding it returns as a human decision')
    case 'test_failure':
      return observation === 'unsupported'
        ? unsupported(
            'no recorded round test blocks this head; fix the failing test in the code or the test. When this turn answers a red required check whose failure your change did not cause, change nothing and report the turn completed'
          )
        : { route: 'pause' }
    default:
      if (observation === 'unsupported')
        return unsupported('the forge and worktree show it does not hold; continue the work')
      // A confirmed claim takes the bounded infrastructure recovery: the run re-checks readiness when it resumes.
      return observation === 'confirmed' ? { route: 'recover' } : { route: 'pause' }
  }
}

/** The driver's whole acceptance check: the shape, then the semantics. Only an `ok: true` result is ever accepted. */
export function validateDeveloperTurnResult(value: unknown, context: DeveloperTurnContext): TurnResultValidation {
  const parsed = parseDeveloperTurnResult(value, context)
  if (!parsed.ok) return parsed
  const errors = semanticErrors(parsed.result, context)
  return errors.length > 0 ? { ok: false, stage: 'semantic', errors } : parsed
}
