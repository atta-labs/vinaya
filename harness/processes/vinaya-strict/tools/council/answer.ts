/**
 * The investigator's answer — the one structured value its session ends with, delivered as each CLI's native
 * structured final output.
 *
 * The answer either establishes a cause or does not. An established cause carries at least one citation, one
 * kind, exactly one change and one expected effect. A cause not established carries no change and names the
 * evidence that is missing. Any mix of the two is refused. Nothing the agent writes proves itself: every
 * citation is checked against what the session was handed. A record citation names a run and a record that
 * were handed over; a code citation names a line range inside a file of the commit, never one of the handed
 * record files.
 *
 * One schema serves both vendors, so it is written to the strictest common shape: one root key, every unused
 * field a required `null`.
 */

import { posix } from 'node:path'
import { z } from 'zod/v4'

/** The one schema version this module produces and accepts. */
export const INVESTIGATION_SCHEMA_VERSION = 1

/** What kind of cause an established cause is: the team's own tuning, or a defect of Vinaya. */
export const CAUSE_KINDS = ['team-tuning', 'vinaya-defect'] as const
export type CauseKind = (typeof CAUSE_KINDS)[number]

/** What the one proposed change is. */
export const CHANGE_TYPES = ['instructions', 'check', 'setting', 'role', 'workflow', 'report-to-vinaya'] as const
export type ChangeType = (typeof CHANGE_TYPES)[number]

export const CITATION_KINDS = ['record', 'code'] as const

/**
 * One citation. The two kinds share one shape: the fields a kind does not use are `null`, and the check
 * refuses a kind missing its own.
 */
export const CitationSchema = z
  .object({
    kind: z.enum(CITATION_KINDS),
    /** `record`: the run the record belongs to. */
    runId: z.string().min(1).nullable(),
    /** `record`: the record's event id, or its span id when it carries no event id. */
    recordId: z.string().min(1).nullable(),
    /** `code`: the file, inside the copy of the commit. */
    path: z.string().min(1).nullable(),
    /** `code`: the first line of the range. */
    lineStart: z.number().int().min(1).nullable(),
    /** `code`: the last line of the range. */
    lineEnd: z.number().int().min(1).nullable(),
    /** What this citation shows. */
    shows: z.string().min(1)
  })
  .strict()

const ChangeSchema = z
  .object({
    type: z.enum(CHANGE_TYPES),
    /** What exactly is changed. */
    description: z.string().min(1)
  })
  .strict()

export const InvestigationSchema = z
  .object({
    schemaVersion: z.literal(INVESTIGATION_SCHEMA_VERSION),
    /** Whether the evidence establishes the cause. */
    established: z.boolean(),
    /** The cause; for a cause not established, the best reading of it or `null`. */
    cause: z.string().min(1).nullable(),
    kind: z.enum(CAUSE_KINDS).nullable(),
    change: ChangeSchema.nullable(),
    expectedEffect: z.string().min(1).nullable(),
    /** A cause not established: the evidence that is missing. */
    missingEvidence: z.string().min(1).nullable(),
    /** What speaks against the cause; empty when nothing does. */
    against: z.array(z.string().min(1)),
    citations: z.array(CitationSchema)
  })
  .strict()

/** The structured output the provider is asked for: the answer under one root key. */
export const InvestigationOutputSchema = z.object({ investigation: InvestigationSchema }).strict()

export type Citation = z.infer<typeof CitationSchema>
export type Change = z.infer<typeof ChangeSchema>
export type Investigation = z.infer<typeof InvestigationSchema>

/** The JSON Schema handed to the vendor CLI. `$schema` is dropped: neither CLI needs it. */
export function investigationJsonSchema(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(InvestigationOutputSchema, { target: 'draft-7' }) as Record<
    string,
    unknown
  >
  return rest
}

/** What the session was handed: the only things a citation may name. */
export type InvestigationBinding = {
  /** The records handed over, by run id, each record by its id (event id, else span id). */
  readonly handed: ReadonlyMap<string, ReadonlySet<string>>
  /** The folders of the copy that hold handed files (records, messages, history); a code citation never points into one. */
  readonly handedFolders: readonly string[]
  /** The number of lines of a file of the commit, or `null` when the path is not a file of it. */
  readonly lineCount: (path: string) => number | null
}

/** Why an answer is not accepted. */
export type InvestigationRefusal = 'malformed' | 'incoherent' | 'unverified'

export type InvestigationValidation =
  | { ok: true; investigation: Investigation }
  | { ok: false; reason: InvestigationRefusal; errors: string[] }

/** The shape check alone. Returns the unwrapped answer. */
export function parseInvestigation(value: unknown): InvestigationValidation {
  const parsed = InvestigationOutputSchema.safeParse(value)
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'malformed',
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    }
  }
  return { ok: true, investigation: parsed.data.investigation }
}

/** Errors in how the answer holds together: an established cause is whole, a cause not established is bare. */
export function coherenceErrors(answer: Investigation): string[] {
  const errors: string[] = []
  if (answer.established) {
    if (answer.cause === null) errors.push('an established cause states the cause')
    if (answer.kind === null) errors.push('an established cause names its kind')
    if (answer.change === null) errors.push('an established cause carries exactly one change')
    if (answer.expectedEffect === null) errors.push('an established cause carries its expected effect')
    if (answer.missingEvidence !== null) errors.push('an established cause names no missing evidence')
    if (answer.citations.length === 0) errors.push('an established cause carries at least one citation')
  } else {
    if (answer.change !== null) errors.push('a cause not established carries no change')
    if (answer.kind !== null) errors.push('a cause not established carries no kind')
    if (answer.expectedEffect !== null) errors.push('a cause not established carries no expected effect')
    if (answer.missingEvidence === null) errors.push('a cause not established names the evidence that is missing')
  }
  return errors
}

/** The path inside the copy a code citation names, normalized; `null` when it is not a path inside the copy. */
function insidePath(path: string): string | null {
  if (path.startsWith('/') || path.includes('\0') || path.split(/[\\/]/).includes('..')) return null
  const normal = posix.normalize(path)
  return normal === '.' || normal.startsWith('../') ? null : normal
}

/** Errors in one citation: a record or a location that was not handed over, or is not there. */
export function citationErrors(citation: Citation, binding: InvestigationBinding): string[] {
  switch (citation.kind) {
    case 'record': {
      if (citation.runId === null || citation.recordId === null) return ['a record citation names a run and a record']
      if (citation.path !== null || citation.lineStart !== null || citation.lineEnd !== null) {
        return ['a record citation names no file and no line range']
      }
      const records = binding.handed.get(citation.runId)
      if (records === undefined) return [`run ${citation.runId} was not handed to the session`]
      if (!records.has(citation.recordId)) {
        return [`record ${citation.recordId} is not one of the records handed over for run ${citation.runId}`]
      }
      return []
    }
    case 'code': {
      if (citation.path === null || citation.lineStart === null || citation.lineEnd === null) {
        return ['a code citation names a file and a line range']
      }
      if (citation.runId !== null || citation.recordId !== null) return ['a code citation names no run and no record']
      if (citation.lineEnd < citation.lineStart) {
        return [`${citation.path}:${citation.lineStart}-${citation.lineEnd} is not a line range`]
      }
      const path = insidePath(citation.path)
      if (path === null) return [`${citation.path} is not a path inside the commit`]
      // Folded, because a file system that ignores case opens a handed file under any spelling.
      const folded = path.toLowerCase()
      if (binding.handedFolders.some((folder) => folded === folder || folded.startsWith(`${folder}/`))) {
        return [`${citation.path} is a handed file, not code of the commit`]
      }
      const lines = binding.lineCount(path)
      if (lines === null) return [`${citation.path} is not a file of the commit`]
      // An empty file has no line, so it is cited as line 1 to 1.
      if (citation.lineEnd > Math.max(lines, 1))
        return [`${citation.path}:${citation.lineEnd} is past the file's ${lines} lines`]
      return []
    }
  }
}

/** Errors in every citation the answer carries. */
export function citationSetErrors(answer: Investigation, binding: InvestigationBinding): string[] {
  const errors: string[] = []
  for (const [i, c] of answer.citations.entries()) {
    for (const message of citationErrors(c, binding)) errors.push(`citations.${i}: ${message}`)
  }
  return errors
}

/**
 * The whole acceptance check, in order: the shape, how the answer holds together, then every citation.
 * Only `ok: true` is an answer to keep.
 */
export function validateInvestigation(value: unknown, binding: InvestigationBinding): InvestigationValidation {
  const parsed = parseInvestigation(value)
  if (!parsed.ok) return parsed
  const incoherent = coherenceErrors(parsed.investigation)
  if (incoherent.length > 0) return { ok: false, reason: 'incoherent', errors: incoherent }
  const unverified = citationSetErrors(parsed.investigation, binding)
  if (unverified.length > 0) return { ok: false, reason: 'unverified', errors: unverified }
  return parsed
}
