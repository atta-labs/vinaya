/**
 * The comparer's answer: the one structured value its session ends with, and the checks that decide whether it
 * is a finished comparison.
 *
 * Each item of the list of what was asked gets exactly one answer. Nothing the agent writes proves itself: a
 * place in the code or in a spec must exist in the commit, a decision must be one that was handed over, a
 * sentence called false must stand in the spec it names, and a quoted extra item must stand in the document.
 * A line range proves only that a place exists, so each place carries one sentence of what it shows.
 *
 * One schema serves both vendors, so it is written to the strictest common shape: one root key, every unused
 * field a required `null`.
 */

import { posix } from 'node:path'
import { z } from 'zod/v4'
import { type Citation, citationErrors } from '../council/answer'
import { countLines, type StagedFile } from '../read-only-session/stage'

/** The one schema version this module produces and accepts. */
export const COMPARISON_SCHEMA_VERSION = 1

/** The folder of the copy that holds the handed files: none of them is code or a spec of the commit. */
export const INPUTS_FOLDER = 'comparison-inputs'

export const ITEM_ANSWERS = ['built', 'built-not-in-spec', 'changed-on-purpose', 'missing', 'not-sure'] as const
export type ItemAnswerKind = (typeof ITEM_ANSWERS)[number]

const PlaceSchema = z
  .object({
    path: z.string().min(1),
    lineStart: z.number().int().min(1),
    lineEnd: z.number().int().min(1),
    /** One sentence of what the place shows. */
    shows: z.string().min(1)
  })
  .strict()

const ItemAnswerSchema = z
  .object({
    /** The id of the item in the list. */
    item: z.string().min(1),
    answer: z.enum(ITEM_ANSWERS),
    code: PlaceSchema.nullable(),
    spec: PlaceSchema.nullable(),
    /** `changed-on-purpose`: the id of a handed decision. */
    decision: z.string().min(1).nullable(),
    /** `missing`: where it was looked for; `not-sure`: what could not be seen. */
    reason: z.string().min(1).nullable()
  })
  .strict()

const FalseSentenceSchema = z
  .object({
    /** The spec that holds the sentence. */
    spec: z.string().min(1),
    sentence: z.string().min(1),
    /** The place in the code that contradicts it. */
    code: PlaceSchema
  })
  .strict()

export const ComparisonSchema = z
  .object({
    schemaVersion: z.literal(COMPARISON_SCHEMA_VERSION),
    items: z.array(ItemAnswerSchema),
    falseSentences: z.array(FalseSentenceSchema),
    /** Items the document asks for and the list does not hold, each quoted from the document. */
    extraItems: z.array(z.object({ quote: z.string().min(1) }).strict())
  })
  .strict()

/** The structured output the provider is asked for: the answer under one root key. */
export const ComparisonOutputSchema = z.object({ comparison: ComparisonSchema }).strict()

export type Place = z.infer<typeof PlaceSchema>
export type ItemAnswer = z.infer<typeof ItemAnswerSchema>
export type Comparison = z.infer<typeof ComparisonSchema>

/** The JSON Schema handed to the vendor CLI. `$schema` is dropped: neither CLI needs it. */
export function comparisonJsonSchema(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(ComparisonOutputSchema, { target: 'draft-7' }) as Record<
    string,
    unknown
  >
  return rest
}

/** What the session was handed: the only things an answer may name. */
export interface ComparisonBinding {
  /** The ids of the items of the list. */
  readonly items: readonly string[]
  /** The ids of the handed decisions. */
  readonly decisions: ReadonlySet<string>
  /** The approved document. */
  readonly document: string
  /** A file of the copy, or `null` when the path is not one. */
  readonly readFile: (path: string) => StagedFile | null
}

/** Why an answer is not a finished comparison. */
export type ComparisonRefusal = 'malformed' | 'incomplete' | 'incoherent' | 'unverified'

export type ComparisonValidation =
  | { ok: true; comparison: Comparison }
  | { ok: false; reason: ComparisonRefusal; errors: string[] }

/** White space joined, so a sentence that a file wraps over two lines still stands in it. */
const joined = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Items without an answer, with more than one, and answers for an item the list does not hold. */
function itemErrors(answer: Comparison, items: readonly string[]): string[] {
  const count = new Map<string, number>()
  for (const { item } of answer.items) count.set(item, (count.get(item) ?? 0) + 1)
  const errors: string[] = []
  for (const item of items) {
    const answers = count.get(item) ?? 0
    if (answers === 0) errors.push(`item ${item} has no answer`)
    if (answers > 1) errors.push(`item ${item} has ${answers} answers`)
  }
  const listed = new Set(items)
  for (const item of count.keys()) if (!listed.has(item)) errors.push(`item ${item} is not in the list`)
  return errors
}

const FIELDS = ['code', 'spec', 'decision', 'reason'] as const

/** The fields each answer carries; every other one is `null`. */
const CARRIES: Record<ItemAnswerKind, readonly (typeof FIELDS)[number][]> = {
  built: ['code', 'spec'],
  'built-not-in-spec': ['code'],
  'changed-on-purpose': ['decision'],
  missing: ['reason'],
  'not-sure': ['reason']
}

function fieldErrors(answer: Comparison): string[] {
  const errors: string[] = []
  for (const entry of answer.items) {
    const carries = CARRIES[entry.answer]
    for (const field of FIELDS) {
      const value = entry[field]
      if (carries.includes(field)) {
        if (value === null || (typeof value === 'string' && value.trim() === '')) {
          errors.push(`item ${entry.item}: "${entry.answer}" needs ${field}`)
        } else if (typeof value === 'object' && value.shows.trim() === '') {
          errors.push(`item ${entry.item}: the ${field} place says nothing of what it shows`)
        }
      } else if (value !== null) {
        errors.push(`item ${entry.item}: "${entry.answer}" carries no ${field}`)
      }
    }
  }
  for (const [i, { code }] of answer.falseSentences.entries()) {
    if (code.shows.trim() === '') errors.push(`falseSentences.${i}: the place says nothing of what it shows`)
  }
  return errors
}

const CHANGE_NOTE = /(^|\/)\.changeset\/|(^|\/)changelog(\.[^/]*)?$/
const TEST_FILE = /(^|\/)(tests?|__tests__|__fixtures__|fixtures|evals)\/|\.test\.[^/]+$/
const MARKDOWN = /\.mdx?$/

/** Why a file of the commit cannot stand for code or a spec at all, or `null`. */
function neverProves(file: StagedFile, document: string): string | null {
  // Folded, because a file system that ignores case opens a file under any spelling.
  const path = file.path.toLowerCase()
  if (path.startsWith(`${INPUTS_FOLDER}/`)) return 'is a handed file'
  if (CHANGE_NOTE.test(path)) return 'is a change note'
  if (joined(file.text).includes(joined(document))) return 'is the approved document'
  return null
}

/** The spec at `path`, or why that path is no spec of the commit. */
function readSpec(path: string, binding: ComparisonBinding): StagedFile | string {
  const normal = posix.normalize(path)
  const file = normal.startsWith('/') || path.split(/[\\/]/).includes('..') ? null : binding.readFile(normal)
  if (file === null) return `${path} is not a file of the commit`
  const never = neverProves(file, binding.document)
  if (never !== null) return `${path} ${never}, which is no spec`
  const real = file.path.toLowerCase()
  if (TEST_FILE.test(real)) return `${path} is a test file, which is no spec`
  if (!MARKDOWN.test(real)) return `${path} is not a document, so it is no spec`
  return file
}

/** Errors in one place: a file or a line range that is not there. */
function placeErrors(place: Place, binding: ComparisonBinding): string[] {
  const citation: Citation = { kind: 'code', runId: null, recordId: null, ...place }
  const errors = citationErrors(citation, {
    handed: new Map(),
    handedFolders: [INPUTS_FOLDER],
    lineCount: (path) => {
      const file = binding.readFile(path)
      return file === null ? null : countLines(file.text)
    }
  })
  if (errors.length > 0) return errors
  const file = binding.readFile(posix.normalize(place.path))
  // The citation check lets line 1 stand for an empty file; an empty file shows nothing here.
  return file === null || file.text === '' ? [`${place.path} holds no line`] : []
}

function codeErrors(place: Place, specPath: string | null, binding: ComparisonBinding): string[] {
  const errors = placeErrors(place, binding)
  if (errors.length > 0) return errors
  const file = binding.readFile(posix.normalize(place.path))
  if (file === null) return [`${place.path} is not a file of the commit`]
  const never = neverProves(file, binding.document)
  if (never !== null) return [`${place.path} ${never}, not code`]
  if (specPath !== null && binding.readFile(posix.normalize(specPath))?.path === file.path) {
    return [`${place.path} is the spec itself, not the code it describes`]
  }
  return []
}

function proofErrors(answer: Comparison, binding: ComparisonBinding): string[] {
  const errors: string[] = []
  const at = (where: string, found: readonly string[]) => {
    for (const message of found) errors.push(`${where}: ${message}`)
  }
  for (const entry of answer.items) {
    const where = `item ${entry.item}`
    if (entry.code !== null) at(where, codeErrors(entry.code, entry.spec?.path ?? null, binding))
    if (entry.spec !== null) {
      const spec = readSpec(entry.spec.path, binding)
      at(where, typeof spec === 'string' ? [spec] : placeErrors(entry.spec, binding))
    }
    if (entry.decision !== null && !binding.decisions.has(entry.decision)) {
      errors.push(`${where}: decision ${entry.decision} was not handed over`)
    }
  }
  for (const [i, claim] of answer.falseSentences.entries()) {
    const where = `falseSentences.${i}`
    const spec = readSpec(claim.spec, binding)
    if (typeof spec === 'string') at(where, [spec])
    else if (joined(claim.sentence) === '' || !joined(spec.text).includes(joined(claim.sentence))) {
      errors.push(`${where}: the sentence does not stand in ${claim.spec}`)
    }
    at(where, codeErrors(claim.code, claim.spec, binding))
  }
  const document = joined(binding.document)
  for (const [i, { quote }] of answer.extraItems.entries()) {
    if (joined(quote) === '' || !document.includes(joined(quote))) {
      errors.push(`extraItems.${i}: the quote does not stand in the document`)
    }
  }
  return errors
}

/**
 * The whole acceptance check, in order: the shape, one answer for each item, the fields each answer carries,
 * then every place, decision and quote. Only `ok: true` is a finished comparison.
 */
export function validateComparison(value: unknown, binding: ComparisonBinding): ComparisonValidation {
  const parsed = ComparisonOutputSchema.safeParse(value)
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'malformed',
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    }
  }
  const comparison = parsed.data.comparison
  const incomplete = itemErrors(comparison, binding.items)
  if (incomplete.length > 0) return { ok: false, reason: 'incomplete', errors: incomplete }
  const incoherent = fieldErrors(comparison)
  if (incoherent.length > 0) return { ok: false, reason: 'incoherent', errors: incoherent }
  const unverified = proofErrors(comparison, binding)
  if (unverified.length > 0) return { ok: false, reason: 'unverified', errors: unverified }
  return { ok: true, comparison }
}
