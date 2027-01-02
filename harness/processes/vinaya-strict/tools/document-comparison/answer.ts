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

/** A line without its heading, quote, list and checkbox markers, its white space joined. */
const bare = (line: string): string => joined(line.replace(/^\s*(?:(?:[#>*+-]+|\d+[.)])\s+)*(?:\[[ xX]\]\s+)?/, ''))

const bareLines = (text: string): string[] => text.split('\n').map(bare).filter(Boolean)

/** A document line this long is a statement of its own, not a heading or a stock phrase. */
const OWN_LINE_LENGTH = 20

/**
 * An edited copy of the approved document: the file still holds at least half of the document's statements,
 * and at least two, whatever was ticked, restated in a status line or corrected since.
 */
function isCopy(text: string, document: string): boolean {
  const own = bareLines(document).filter((line) => line.length >= OWN_LINE_LENGTH)
  const held = bareLines(text).join(' ')
  const found = own.filter((line) => held.includes(line)).length
  return found >= 2 && found * 2 >= own.length
}

/** Whether every line of the cited passage stands in the approved document. */
function fromDocument(place: Place, file: StagedFile, document: string): boolean {
  const passage = bareLines(
    file.text
      .split('\n')
      .slice(place.lineStart - 1, place.lineEnd)
      .join('\n')
  )
  const held = bareLines(document).join(' ')
  return passage.length > 0 && passage.every((line) => held.includes(line))
}

/** The runs of prose of a Markdown text: a paragraph, a heading, a list item or a table cell, each on one line. */
function blocks(text: string): string[] {
  const out: string[] = []
  let open: string[] = []
  const close = () => {
    if (open.length > 0) out.push(joined(open.join(' ')))
    open = []
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('|')) {
      close()
      out.push(...trimmed.split('|').map(joined))
      continue
    }
    if (trimmed === '' || /^([#>*+-]+|\d+[.)])\s/.test(trimmed)) close()
    if (trimmed !== '') open.push(bare(line))
    if (trimmed.startsWith('#')) close()
  }
  close()
  return out.filter(Boolean)
}

const SENTENCE_END = /[.!?]["'”’)\]*_`]*/.source
const ENDS_BEFORE = new RegExp(`(?<!\\b(?:e\\.g|i\\.e))${SENTENCE_END} $`)
const ENDS_QUOTE = new RegExp(`${SENTENCE_END}$`)
const ENDS_AFTER = new RegExp(`^${SENTENCE_END}( |$)`)

/** Whether `sentence` stands in the text as a whole sentence or block, never as a part cut out of one. */
function standsWhole(sentence: string, text: string): boolean {
  const quote = bare(sentence)
  if (quote === '') return false
  return blocks(text).some((block) => {
    for (let at = block.indexOf(quote); at !== -1; at = block.indexOf(quote, at + 1)) {
      const before = block.slice(0, at)
      const after = block.slice(at + quote.length)
      const starts = before === '' || ENDS_BEFORE.test(before)
      const ends = after === '' || ENDS_AFTER.test(after) || (ENDS_QUOTE.test(quote) && after.startsWith(' '))
      if (starts && ends) return true
    }
    return false
  })
}

/** Why a file of the commit cannot stand for code or a spec at all, or `null`. */
function neverProves(file: StagedFile, document: string): string | null {
  // Folded, because a file system that ignores case opens a file under any spelling.
  const path = file.path.toLowerCase()
  if (path.startsWith(`${INPUTS_FOLDER}/`)) return 'is a handed file'
  if (CHANGE_NOTE.test(path)) return 'is a change note'
  if (joined(file.text).includes(joined(document))) return 'is the approved document'
  if (isCopy(file.text, document)) return 'is a copy of the approved document'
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

function codeErrors(place: Place, binding: ComparisonBinding): string[] {
  const errors = placeErrors(place, binding)
  if (errors.length > 0) return errors
  const file = binding.readFile(posix.normalize(place.path))
  if (file === null) return [`${place.path} is not a file of the commit`]
  const never = neverProves(file, binding.document)
  if (never !== null) return [`${place.path} ${never}, not code`]
  const real = file.path.toLowerCase()
  if (TEST_FILE.test(real)) return [`${place.path} is a test file, not code`]
  if (MARKDOWN.test(real)) return [`${place.path} is a document, not code`]
  return []
}

/** Errors in the spec place of a built item: no spec, no such lines, or lines the approved document holds. */
function specErrors(place: Place, binding: ComparisonBinding): string[] {
  const spec = readSpec(place.path, binding)
  if (typeof spec === 'string') return [spec]
  const errors = placeErrors(place, binding)
  if (errors.length > 0) return errors
  return fromDocument(place, spec, binding.document)
    ? [`${place.path}:${place.lineStart}-${place.lineEnd} stands in the approved document, which is no spec`]
    : []
}

function proofErrors(answer: Comparison, binding: ComparisonBinding): string[] {
  const errors: string[] = []
  const at = (where: string, found: readonly string[]) => {
    for (const message of found) errors.push(`${where}: ${message}`)
  }
  for (const entry of answer.items) {
    const where = `item ${entry.item}`
    if (entry.code !== null) at(where, codeErrors(entry.code, binding))
    if (entry.spec !== null) at(where, specErrors(entry.spec, binding))
    if (entry.decision !== null && !binding.decisions.has(entry.decision)) {
      errors.push(`${where}: decision ${entry.decision} was not handed over`)
    }
  }
  for (const [i, claim] of answer.falseSentences.entries()) {
    const where = `falseSentences.${i}`
    const spec = readSpec(claim.spec, binding)
    if (typeof spec === 'string') at(where, [spec])
    else if (!standsWhole(claim.sentence, spec.text)) {
      errors.push(`${where}: the sentence does not stand whole in ${claim.spec}`)
    }
    at(where, codeErrors(claim.code, binding))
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
