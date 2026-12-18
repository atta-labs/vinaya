import {
  NEXT_HEADER,
  readOpeningDeclaration,
  SECTION_HEADER
} from '@harness/workflow/tools/task-contract/forge/parse-rationale-deps'

/**
 * Input to {@link amendRationaleDeps}. A field left `undefined` is untouched;
 * a field set to `[]` writes the explicit empty marker `—`. `date` is injected
 * by the caller (the bin/I-O layer), never generated in this pure function, so
 * the rewrite stays deterministic and testable.
 */
export type AmendDepsInput = {
  /** New `Depends-on` edge set. Omitted = leave that field's spans untouched. */
  dependsOn?: string[]
  /** New `Conflicts-with` edge set. `[]` = write the explicit empty marker `—`. */
  conflictsWith?: string[]
  /** The why — becomes the appended amendment paragraph's prose. */
  note: string
  /** `YYYY-MM-DD`, injected by the caller (bin), never generated here. */
  date: string
  /** Amendment author. Defaults to `Planner`. */
  actor?: string
}

type FieldKey = 'dependsOn' | 'conflictsWith'

const FIELD_META: Record<FieldKey, { label: string }> = {
  dependsOn: { label: 'Depends-on' },
  conflictsWith: { label: 'Conflicts-with' }
}

/** Canonical comma-joined value for a field's span: the ids, or `—` when empty. */
function canonicalValue(ids: string[]): string {
  return ids.length > 0 ? ids.join(', ') : '—'
}

/**
 * Rewrites the section's opening declaration — the labeled spans the reader
 * (`readOpeningDeclaration`, shared, never a second copy of the grammar) takes
 * the edges from — so each amended field carries `amended` ids and every other
 * declared field keeps its value as written. A field with no span yet is added
 * to the declaration, after the existing spans. When the section opens with
 * prose, the declaration is inserted in front of that prose, which stays
 * byte-for-byte as it was. A short `(amended <date> — see Amendment below)`
 * note follows the declaration so a reader of the field alone is pointed at
 * the amendment paragraph. A labeled span later in the prose is left untouched:
 * it declares nothing, and the write gate names it.
 */
function rewriteDeclaration(section: string, amended: Partial<Record<FieldKey, string[]>>, date: string): string {
  const { spans, end, contentStart } = readOpeningDeclaration(section)
  const values = new Map<FieldKey, string>()
  for (const span of spans) {
    if (!values.has(span.field)) values.set(span.field, span.value.trim())
  }
  for (const field of Object.keys(FIELD_META) as FieldKey[]) {
    const ids = amended[field]
    if (ids !== undefined) values.set(field, canonicalValue(ids))
  }
  const declaration = [...values.entries()]
    .map(([field, value]) => `\`${FIELD_META[field].label}: ${value}\``)
    .join('; ')
  const note = ` (amended ${date} — see Amendment below)`
  const lead = section.slice(0, contentStart)
  const rest = section.slice(spans.length > 0 ? end : contentStart)
  const joiner = spans.length > 0 || rest.trim() === '' ? '' : '. '
  return `${lead}${declaration}${note}${joiner}${rest}`
}

/**
 * Atomically rewrites an Issue body's structured `Dependency rationale` edge
 * set AND appends the matching `**Amendment (...)**` paragraph — the two halves
 * that several live incidents drifted apart because nothing forced them to
 * change together. Both happen in this one
 * function; there is no way to do one without the other — the Ring 0 shape
 * follows the rule that "the sanctioned path is
 * the only path".
 *
 * Deterministic and pure — `date` is injected. The amendment paragraph is
 * appended at the very END of the body, which keeps it structurally OUTSIDE the
 * parsed section by construction: its leading `**Amendment ...**` bold header
 * terminates the `parseRationaleDeps` section extractor (`NEXT_HEADER`), so the
 * `Depends-on`/`Conflicts-with` words and backtick spans inside the prose can
 * never pollute what the parser extracts.
 *
 * The caller (bin) gates every real invocation on a runtime round-trip check
 * (`parseRationaleDeps(result)` must deep-equal the requested sets) — never
 * trusting this rewrite by construction (this class of bug bit the Planner
 * more than once by trusting assumptions over verification).
 *
 * @throws if the body has no `**Dependency rationale**` section — a conforming
 *   task Issue always has one; the caller turns this into a refusal.
 */
export function amendRationaleDeps(body: string, input: AmendDepsInput): string {
  const start = body.match(SECTION_HEADER)
  if (!start || start.index === undefined) {
    throw new Error('amendRationaleDeps: no "**Dependency rationale**" section found in the Issue body')
  }
  const sectionStart = start.index + start[0].length
  const rest = body.slice(sectionStart)
  const next = rest.match(NEXT_HEADER)
  const sectionEnd = next && next.index !== undefined ? next.index : rest.length

  const before = body.slice(0, sectionStart)
  let section = rest.slice(0, sectionEnd)
  const after = rest.slice(sectionEnd)

  section = rewriteDeclaration(section, { dependsOn: input.dependsOn, conflictsWith: input.conflictsWith }, input.date)

  const actor = input.actor ?? 'Planner'
  const clauses: string[] = []
  if (input.dependsOn !== undefined) clauses.push(`Depends-on is now \`${canonicalValue(input.dependsOn)}\``)
  if (input.conflictsWith !== undefined)
    clauses.push(`Conflicts-with is now \`${canonicalValue(input.conflictsWith)}\``)

  const amendment =
    `**Amendment (${input.date}, ${actor}) — dependency edges updated via amend-deps.** ` +
    `${input.note} ${clauses.join('; ')}.`

  const rewrittenBody = before + section + after
  return `${rewrittenBody.replace(/\s*$/, '')}\n\n${amendment}\n`
}
