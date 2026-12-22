/**
 * Premise-pinning grammar. Pure —
 * no `fs`; file content is injected via `fileReader` so the checker stays
 * testable and CWD-independent.
 *
 * A brief/PR body's `Premise:` block pins concrete, checkable facts about the
 * code surface at authoring time — e.g. "this function still exists", "this
 * constant is still absent". `verify-dispatch --premise <body-file>`
 * re-asserts every pin immediately before Step 0: a premise that no longer
 * holds means the surface moved since the brief was written, and the
 * Developer should stop and re-dig rather than execute against a stale
 * mental model (the exact failure of a past live-fire
 * run — two briefs described a target architecture a later, uncited migration
 * had already superseded).
 *
 * Deliberately minimal — exactly three assertion kinds. This is a pin
 * format, not a DSL; resist adding more.
 *
 * Two bullet forms read as one pin: the colon form `- <path> <kind>: <value>`
 * and the form a rendered brief shows, `` - `<path>` <kind> `<value>` `` (no
 * colon; path and value both wrapped in backticks). In either form one pair of
 * backticks wrapping the whole path, and one pair wrapping the whole value, is
 * set aside; backticks inside a value stay. `checkPremises` never strips: it
 * compares what the parser hands it, byte for byte.
 */

import { createHash } from 'node:crypto'
import { anchoredRegion } from '@harness/kernel/gates/checks/anchored-region'
import { REGION_PREFIXES } from '../legacy-markers'

export type PremiseAssertion =
  | { kind: 'contains'; path: string; value: string }
  | { kind: 'absent'; path: string; value: string }
  | { kind: 'sha256'; path: string; value: string }

const ASSERTION_KINDS = new Set(['contains', 'absent', 'sha256'])

/**
 * The one line a brief's `**Premise:**` block carries when every file its
 * Boundary names is new: a file that does not exist yet has no content to pin,
 * so the brief says so in place of a pin, and `checkPremiseCoverage` accepts
 * this exact line as the block's coverage.
 */
export const NEW_FILES_ONLY_PREMISE =
  '- (no pin — every file this task names is new, so no existing content can be pinned)'

/**
 * True for the header line in either serialization the rest of the brief
 * grammar uses (`brief-validation.ts`, `issue-validation.ts`): `**Premise:**`
 * bold-inline or `### Premise` heading. Strips `*`/`#` markup first rather
 * than trying to enumerate every marker placement — `**Premise:**` closes
 * its bold markers *after* the colon, `**Premise**:` closes them *before*.
 */
function isPremiseHeader(line: string): boolean {
  const stripped = line.replace(/[*#]/g, '').trim()
  return /^premise\s*:?$/i.test(stripped)
}

/** Colon form: `- <path> <kind>: <value>`. */
const PREMISE_LINE = /^[-*]\s*(\S+)\s+(contains|absent|sha256)\s*:\s*(.+)$/i
/** Brief form: `` - `<path>` <kind> `<value>` `` — no colon, path and value both in backticks. */
const PREMISE_LINE_BRIEF = /^[-*]\s*`([^`]+)`\s+(contains|absent|sha256)\s+`(.+)`$/i

/** Sets aside one pair of backticks wrapping the whole string; a string with nothing but backticks inside stays as written. */
function unwrapBackticks(s: string): string {
  if (s.length >= 3 && s.startsWith('`') && s.endsWith('`')) {
    const inner = s.slice(1, -1)
    if (/[^`]/.test(inner)) return inner
  }
  return s
}

/** One bullet line read as a pin, or `null` when it matches neither form. */
function parsePremiseLine(line: string): PremiseAssertion | null {
  const colon = line.match(PREMISE_LINE)
  const brief = colon ? null : line.match(PREMISE_LINE_BRIEF)
  const m = colon ?? brief
  if (!m) return null
  const kind = (m[2] as string).toLowerCase()
  if (!ASSERTION_KINDS.has(kind)) return null
  const path = unwrapBackticks(m[1] as string)
  const value = brief ? (m[3] as string).trim() : unwrapBackticks((m[3] as string).trim())
  return { kind, path, value } as PremiseAssertion
}

/**
 * Parse every bullet (either form, see the module comment) under the `Premise:` header.
 * Malformed bullets (wrong kind, missing colon) are silently skipped — this
 * mirrors `parsePremiseBlock`'s sibling parsers' presence-only philosophy;
 * the caller decides whether zero assertions is itself a failure
 * (`checkPremiseCoverage`). Stops the block at the first blank line or the
 * first non-bullet line after the header.
 *
 * When the body carries an `VINAYA:PREMISE` anchor pair (`anchored-region.ts`,
 * task 30), the block is parsed exclusively inside that pair — the pair must
 * contain the `**Premise:**` header line and its bullets; a premise-shaped
 * block anywhere else in the body is ignored. Bodies without the pair parse
 * exactly as before.
 */
export function parsePremiseBlock(prBody: string): PremiseAssertion[] {
  const searchIn = anchoredRegion(prBody, 'PREMISE', REGION_PREFIXES) ?? prBody
  const lines = searchIn.split(/\r?\n/)
  const assertions: PremiseAssertion[] = []
  let inBlock = false

  for (const raw of lines) {
    const line = raw.trim()
    if (!inBlock) {
      if (isPremiseHeader(line)) inBlock = true
      continue
    }
    if (line === '') break
    const pin = parsePremiseLine(line)
    if (!pin) break
    assertions.push(pin)
  }

  return assertions
}

/**
 * True when the `Premise:` block (inside its anchor pair when the body has
 * one) is exactly `NEW_FILES_ONLY_PREMISE`: the header line, then that line
 * as the block's first non-blank entry, and no parseable pin. The line counts
 * nowhere else in the body.
 */
export function declaresNewFilesOnly(prBody: string): boolean {
  const searchIn = anchoredRegion(prBody, 'PREMISE', REGION_PREFIXES) ?? prBody
  const lines = searchIn.split(/\r?\n/).map((l) => l.trim())
  const header = lines.findIndex(isPremiseHeader)
  if (header === -1) return false
  const first = lines.slice(header + 1).find((l) => l !== '')
  return first === NEW_FILES_ONLY_PREMISE && parsePremiseBlock(prBody).length === 0
}

/**
 * The `Premise:` block's own raw text (header line through its last bullet),
 * mirroring `parsePremiseBlock`'s exact same header/bullet/stop rules so the
 * two can never disagree about where the block ends. Returns `null` when no
 * header is found. Used by `brief-validation.ts`'s `checkNoUnpinnedCodeClaims`
 * to exclude the block's own bullets (a pin's path is a legitimate file
 * reference, not an unpinned prose claim) — reuses this parser's block
 * boundaries rather than a second one.
 */
export function premiseBlockText(prBody: string): string | null {
  const searchIn = anchoredRegion(prBody, 'PREMISE', REGION_PREFIXES) ?? prBody
  const lines = searchIn.split(/\r?\n/)
  let startIdx = -1
  let endIdxExclusive = lines.length

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).trim()
    if (startIdx === -1) {
      if (isPremiseHeader(line)) startIdx = i
      continue
    }
    if (line === '') {
      endIdxExclusive = i
      break
    }
    if (!parsePremiseLine(line)) {
      endIdxExclusive = i
      break
    }
  }

  if (startIdx === -1) return null
  return lines.slice(startIdx, endIdxExclusive).join('\n')
}

export type PremiseCheckResult = { pass: boolean; failures: string[] }

/**
 * Re-assert every parsed premise against the current file content, injected
 * via `fileReader` (returns `null` when the path does not exist). One
 * failure line per broken pin, naming the exact path/kind/value so the
 * Developer can see precisely what moved.
 */
export function checkPremises(
  assertions: PremiseAssertion[],
  fileReader: (path: string) => string | null
): PremiseCheckResult {
  const failures: string[] = []

  for (const a of assertions) {
    const content = fileReader(a.path)
    if (content === null) {
      failures.push(
        `premise-check: ${a.path} does not exist on disk (premise asserted \`${a.kind}: ${a.value}\`) — the surface moved since this brief was authored; re-dig before proceeding.`
      )
      continue
    }

    if (a.kind === 'contains' && !content.includes(a.value)) {
      failures.push(
        `premise-check: ${a.path} no longer contains "${a.value}" — the premise this brief pinned has moved; re-dig before proceeding.`
      )
    } else if (a.kind === 'absent' && content.includes(a.value)) {
      failures.push(
        `premise-check: ${a.path} now contains "${a.value}", but the brief pinned it absent — the premise has moved; re-dig before proceeding.`
      )
    } else if (a.kind === 'sha256') {
      const actual = createHash('sha256').update(content).digest('hex')
      if (actual !== a.value.toLowerCase()) {
        failures.push(
          `premise-check: ${a.path} sha256 mismatch (brief pinned ${a.value}, file is now ${actual}) — the file changed since this brief was authored; re-dig before proceeding.`
        )
      }
    }
  }

  return { pass: failures.length === 0, failures }
}
