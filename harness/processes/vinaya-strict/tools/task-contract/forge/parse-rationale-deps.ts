export type ParsedRationaleDeps = {
  dependsOn: string[]
  conflictsWith: string[]
}

/**
 * The one grammar. These four constants ARE the "Dependency rationale"
 * grammar; `parseRationaleDeps` (reader) and `amendRationaleDeps` (writer, in
 * `amend-rationale-deps.ts`) are the only two functions allowed to read them —
 * never a second copy of the regexes. Exported so the writer shares this exact
 * grammar rather than duplicating it.
 */
export const SECTION_HEADER = /\*\*Dependency rationale\*\*/i
export const NEXT_HEADER = /\*\*[A-Z][^*]*\*\*/
export const FIELD_LABEL = /^(Depends-on|Conflicts-with)\s*:\s*(.*)$/i

/** A valid edge id: a bare task id (`1`, `2` — a whole number, never `2a`), a
 * bare Issue ref (`#NNN`), or a cross-tranche reference (`<slug> #NNN` /
 * `<slug> 25`).
 *
 * A trailing letter is deliberately NOT accepted. `vinaya task run` and `task
 * dispatch` refuse any non-numeric id, so a lettered edge (`7a`) names a task
 * the Operator can never start — the exact plan-the-gates-accept /
 * tool-refuses split this grammar used to permit. `findLetteredEdgeIds` reads
 * the same spans this token filters and names the offending id in a refusal at
 * authoring time, rather than letting a silently-dropped `7a` reach the forge.
 *
 * It filters the comma list INSIDE a labeled span — a value there that is not
 * id-shaped is dropped rather than declared. It is no longer what protects the
 * parse from unrelated prose elsewhere in the paragraph (a `` `vinaya check` ``
 * command-name mention, confirmed live in a real Issue body): a bare,
 * unlabeled span is not read at all any more, whatever its shape. */
export const ID_TOKEN = /^(?:[\w.-]+\s+)?#?\d+$/i

/** Splits a qualified id (`sample-hardening #NNN`) into its slug and
 * the bare remainder (`#NNN`); `null` slug for an already-bare id (`#NNN`,
 * `3`). Like `ID_TOKEN`, the number is whole — a trailing letter never
 * qualifies. */
const SLUG_QUALIFIED_ID = /^([\w.-]+)\s+(#?\d+)$/i

/** A comma-list token shaped like a task id but carrying a trailing letter
 * (`7a`, `2b`, `sample-foo 3c`, and their `#`-prefixed forms) — what a planner
 * reaches for on splitting one task in two, and precisely what
 * `ID_TOKEN`/`SLUG_QUALIFIED_ID` above no longer accept. Used only by
 * `findLetteredEdgeIds` to NAME the offending token in a refusal; the tolerant
 * reader drops it silently instead. */
const LETTERED_EDGE_ID = /^(?:[\w.-]+\s+)?#?\d+[a-z]+$/i

export type SlugQualifiedEdge = { slug: string; bareId: string }

/**
 * Splits a raw `Depends-on`/`Conflicts-with` edge string against
 * `SLUG_QUALIFIED_ID` — `null` for an edge with no slug qualifier (a bare
 * task id or a bare `#NNN`). Exported so every resolver of a cross-tranche
 * edge (`verify-dispatch.ts`'s `resolveDependsOn`/`resolveConflictsWith`,
 * `apps/cli`'s `edge-resolve.ts`) reuses this exact split instead of
 * re-deriving a second copy of the regex — one grammar, N consumers.
 * Does not change what the grammar accepts; only exposes the existing split.
 */
export function splitSlugQualifiedEdge(edge: string): SlugQualifiedEdge | null {
  const m = edge.trim().match(SLUG_QUALIFIED_ID)
  if (!m) return null
  return { slug: m[1] as string, bareId: m[2] as string }
}

/**
 * What one edge id names, read off its written form alone:
 *
 *   - `task` — a bare whole number (`3`): a task of the tranche the Issue
 *     belongs to, by its number in the tranche's task list.
 *   - `issue` — `#NNN`: a published forge Issue.
 *   - `other-tranche` — `<slug> 3` or `<slug> #NNN`: a task or Issue of
 *     another tranche, `viaIssue` telling which.
 *
 * `ownSlug`, when the reader knows its own tranche, makes `<ownSlug> 3` read
 * as `task` 3 — exactly as the bare `3` — while any other slug still reads as
 * another tranche's. The caller takes it from the draft's tranche or the
 * Issue's tranche label; it is never guessed from the text. `<ownSlug> #NNN`
 * is unchanged. Omitted, every slug-qualified edge reads as another tranche's.
 *
 * The id-normalizing helpers elsewhere strip both the slug and the `#`, so
 * task 5 and Issue #5 normalize identically; this is the one place that keeps
 * them apart. Reads only the grammar — it never decides whether the named
 * task or Issue exists. `null` for a token that is no edge id at all.
 */
export type EdgeRef =
  | { kind: 'task'; number: number }
  | { kind: 'issue'; number: number }
  | { kind: 'other-tranche'; slug: string; number: number; viaIssue: boolean }

export function classifyEdge(edge: string, ownSlug?: string | null): EdgeRef | null {
  const token = edge.trim()
  if (!ID_TOKEN.test(token)) return null
  const qualified = splitSlugQualifiedEdge(token)
  const bare = qualified?.bareId ?? token
  const viaIssue = bare.startsWith('#')
  const number = Number.parseInt(viaIssue ? bare.slice(1) : bare, 10)
  if (qualified) {
    if (!viaIssue && ownSlug !== undefined && ownSlug !== null && qualified.slug === ownSlug) {
      return { kind: 'task', number }
    }
    return { kind: 'other-tranche', slug: qualified.slug, number, viaIssue }
  }
  return viaIssue ? { kind: 'issue', number } : { kind: 'task', number }
}

function isEmptyMarker(s: string): boolean {
  const t = s.trim()
  return t === '' || t === '—' || t === '-' || t === '–'
}

/** Appends only ids not already present — a labeled span's own comma list can
 * legitimately repeat an id (`` `Depends-on: 1, 1` ``), and the repeat carries
 * no new edge. Fixed after a bare continuation span re-mentioning an
 * already-captured id still reached this list: the duplicate propagated all
 * the way to a React key collision in Vinaya Studio's task table. Removing
 * the bare-continuation-span path entirely — no bare span reaches an edge
 * list any more — leaves this guard needed only for the within-span repeat. */
function pushUnique(arr: string[], ids: string[]): void {
  for (const id of ids) {
    if (!arr.includes(id)) arr.push(id)
  }
}

function splitIds(raw: string): string[] {
  if (isEmptyMarker(raw)) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !isEmptyMarker(s) && ID_TOKEN.test(s))
}

/**
 * Resolves each id in ONE labeled span's comma-joined list: a bare id (no slug
 * of its own) inherits the slug qualifier of the id immediately before it,
 * then that inheritance resets — a plain bare id (same-tranche reference) must
 * not silently pick up a stale cross-tranche slug from several ids back.
 * Confirmed real shape: a real Issue body qualified its first id
 * (`sample-hardening #NNN`) and left the next one bare (`#MMM`) while
 * meaning the same slug — dropping the qualifier could misresolve `#MMM` as
 * this tranche's own issue instead of `sample-hardening`'s.
 *
 * Inheritance is scoped to a single span. It used to be carried
 * across spans by the caller, because bare continuation spans were parsed as
 * further values for the last-labeled field; they no longer are, so there is
 * no cross-span state left to carry. That same real body expressed the
 * sequence as separate spans and now declares only its labeled span's ids —
 * the qualified-then-bare shape survives here in its comma-joined form
 * (`` `Depends-on: sample-hardening #NNN, #MMM` ``), which is what
 * `amendRationaleDeps` writes.
 */
function resolveIds(raw: string): string[] {
  const ids = splitIds(raw)
  const resolved: string[] = []
  let lastSlug: string | null = null
  for (const id of ids) {
    const qualified = id.match(SLUG_QUALIFIED_ID)
    if (qualified) {
      lastSlug = qualified[1] ?? null
      resolved.push(id)
    } else if (lastSlug) {
      resolved.push(`${lastSlug} ${id}`)
      lastSlug = null
    } else {
      resolved.push(id)
    }
  }
  return resolved
}

/** Slices the "Dependency rationale" paragraph out of a full Issue body — up
 * to (not including) the next `**Bold Header**` marker, or end of body. Every
 * Vinaya Issue template section is a bold header at the start of its own
 * paragraph, never inline mid-sentence emphasis, so this boundary is safe. */
function extractSection(body: string): string {
  const start = body.match(SECTION_HEADER)
  if (!start || start.index === undefined) return ''
  const rest = body.slice(start.index + start[0].length)
  const next = rest.match(NEXT_HEADER)
  const end = next && next.index !== undefined ? next.index : rest.length
  return rest.slice(0, end)
}

/**
 * Parses `Depends-on`/`Conflicts-with` edges out of an Issue body's
 * "Dependency rationale" section. Edges come from a LABELED span only — a
 * single comma-joined backtick span carrying the field name, the topology
 * file's own cell convention and the form `amendRationaleDeps` writes:
 *
 *     `Depends-on: 1, 2`   `Conflicts-with: sample-hardening 25`
 *
 * Every other backtick span in the section is prose and contributes nothing.
 *
 * Narrowed after real usage exposed a gap. The reader previously scanned
 * spans left-to-right carrying forward whichever field was last labeled, so
 * a bare span was attributed to that field however far back the label sat.
 * That tolerated a multi-span writing convention — a labeled first span,
 * then bare continuation spans holding further values, with prose between
 * them (found in real bodies more than once; one of them added a slug
 * qualifier the bare span had to inherit). It also meant any id-shaped span
 * in the paragraph became a declared edge: one real body, whose fields both
 * read `—`, parsed as conflicting with the three task ids its prose merely
 * named. The multi-span convention is no longer read; those bodies declare
 * only their labeled span's ids, and a body needing more edges states them
 * in that span, comma-separated — which is what the one sanctioned writer
 * emits, so an `amend-deps` rewrite of such a body round-trips unchanged.
 *
 * Each field is still assigned by its FIRST labeled span only. A later labeled
 * span for an already-assigned field is a prose re-mention — e.g. an Amendment
 * citing a removed historical value in backticks for readability
 * (`` `Depends-on: 2` `` describing a dropped edge) — not a fresh
 * re-declaration, and is ignored rather than resetting or extending that
 * field. Fixed after a real case where, without this, the reader treated the
 * historical citation as a live edge, producing a self-referencing dependency
 * once the Issue was renumbered to that same task id.
 */
export function parseRationaleDeps(body: string): ParsedRationaleDeps {
  const section = extractSection(body)
  const dependsOn: string[] = []
  const conflictsWith: string[] = []
  const assignedFields = new Set<'dependsOn' | 'conflictsWith'>()

  const spanPattern = /`([^`]*)`/g
  let match: RegExpExecArray | null = spanPattern.exec(section)
  while (match !== null) {
    const content = (match[1] ?? '').trim()
    const labelMatch = content.match(FIELD_LABEL)
    if (labelMatch) {
      const field = labelMatch[1]?.toLowerCase() === 'conflicts-with' ? 'conflictsWith' : 'dependsOn'
      if (!assignedFields.has(field)) {
        assignedFields.add(field)
        const ids = resolveIds(labelMatch[2] ?? '')
        pushUnique(field === 'dependsOn' ? dependsOn : conflictsWith, ids)
      }
    }
    match = spanPattern.exec(section)
  }

  return { dependsOn, conflictsWith }
}

/**
 * Every lettered-id token (`7a`) declared in a `Depends-on`/`Conflicts-with`
 * comma list of a body's "Dependency rationale" section — the ids the tightened
 * `ID_TOKEN`/`SLUG_QUALIFIED_ID` grammar refuses. Reads the FIRST labeled span
 * per field, the same span `parseRationaleDeps` reads as the declared edges, so
 * a later prose re-mention (an Amendment citing a dropped `Depends-on: 2b` in
 * backticks) is not flagged. Empty when every declared edge id is a whole
 * number.
 *
 * This is the refusal's eyes: `parseRationaleDeps` stays tolerant and simply
 * omits a lettered id, so a plan-authoring gate (`checkEdgeIdsWholeNumbers`,
 * the process package) calls this to NAME the offending token instead of
 * letting the edge vanish unremarked. Order-preserving and de-duplicated within
 * a body, so a repeated `7a` is reported once.
 */
export function findLetteredEdgeIds(body: string): string[] {
  const section = extractSection(body)
  const found: string[] = []
  const assignedFields = new Set<'dependsOn' | 'conflictsWith'>()

  const spanPattern = /`([^`]*)`/g
  let match: RegExpExecArray | null = spanPattern.exec(section)
  while (match !== null) {
    const content = (match[1] ?? '').trim()
    const labelMatch = content.match(FIELD_LABEL)
    if (labelMatch) {
      const field = labelMatch[1]?.toLowerCase() === 'conflicts-with' ? 'conflictsWith' : 'dependsOn'
      if (!assignedFields.has(field)) {
        assignedFields.add(field)
        for (const raw of (labelMatch[2] ?? '').split(',')) {
          const token = raw.trim()
          if (token.length > 0 && !isEmptyMarker(token) && LETTERED_EDGE_ID.test(token) && !found.includes(token)) {
            found.push(token)
          }
        }
      }
    }
    match = spanPattern.exec(section)
  }
  return found
}

/**
 * Every `Depends-on`/`Conflicts-with` label written in plain text — outside a
 * backtick span — in a body's "Dependency rationale" section that is followed
 * by at least one edge id. `parseRationaleDeps` reads an edge only inside a
 * backtick span, so such a label is an edge the reader silently drops. Each
 * entry quotes the label and its ids as written (`Depends-on: #5`).
 *
 * A plain label whose value carries no edge id (`No Depends-on: it needs only
 * merged code`, `Depends-on: none`, `Depends-on: — Conflicts-with: —`) is
 * prose and is not reported. The value is read up to the first `.`, `;`, `—`,
 * `(` or end of line, then split on commas and filtered by `ID_TOKEN`. Labels
 * outside the section are never read. Pure: `parseRationaleDeps` itself stays
 * unchanged, so a plain mention never becomes a live edge.
 */
export function findPlainTextEdgeLabels(body: string): string[] {
  const prose = extractSection(body).replace(/`[^`]*`/g, ' ')
  const found: string[] = []
  const labelPattern = /(Depends-on|Conflicts-with)\s*:[ \t]*([^.;—(\n]*)/gi
  let match: RegExpExecArray | null = labelPattern.exec(prose)
  while (match !== null) {
    const value = (match[2] ?? '').trim()
    const hasId = value.split(',').some((s) => ID_TOKEN.test(s.trim()))
    if (hasId) found.push(`${match[1]}: ${value}`)
    match = labelPattern.exec(prose)
  }
  return found
}

/**
 * Thrown by `requireTrancheQualifiedEdges` for the bare edge ids that have
 * become ambiguous — `tokens` is every such id exactly as written (never
 * re-formatted, so the refusal quotes what the author actually typed), in the
 * order found, and `token` is the first of them. `tranches` is every tranche
 * label the Issue's Milestone carries, in the order given. One refusal names
 * every bare id, so one edit repairs them all.
 */
export class AmbiguousBareEdgeError extends Error {
  readonly token: string
  readonly tokens: string[]
  readonly tranches: string[]

  constructor(tokenOrTokens: string | readonly string[], tranches: string[]) {
    const tokens = typeof tokenOrTokens === 'string' ? [tokenOrTokens] : [...tokenOrTokens]
    const where = `its Milestone holds ${tranches.length} tranches (${tranches.join(', ')})`
    super(
      tokens.length === 1
        ? `Edge \`${tokens[0]}\` is a bare id, but ${where} — a bare id is ambiguous here. ` +
            `Qualify it as \`<slug> ${tokens[0]}\`, naming which one.`
        : `Edges ${tokens.map((t) => `\`${t}\``).join(', ')} are bare ids, but ${where} — a bare id is ambiguous here. ` +
            `Qualify each as \`<slug> <n>\`, naming which one: ${tokens.map((t) => `\`<slug> ${t}\``).join(', ')}.`
    )
    this.name = 'AmbiguousBareEdgeError'
    this.token = tokens[0] as string
    this.tokens = tokens
    this.tranches = tranches
  }
}

/** An unqualified task ordinal, which requires Milestone context to resolve. */
export function isBareTaskEdge(id: string): boolean {
  return /^\d+$/.test(id.trim())
}

/**
 * A bare task number (`1`, `2` — no `#`) resolves unambiguously against
 * "this tranche" only while its Issue's Milestone holds exactly one tranche.
 * Once a Milestone holds two or more (a real tranche's shared Milestone), the
 * same bare token could belong to any of them, and silently resolving it
 * against whichever tranche happens to be parsing it is a real
 * misattribution risk — a real Issue body already needed a slug qualifier
 * for exactly this reason (see `resolveIds`'s doc comment) once a second
 * tranche entered the picture.
 *
 * A bare `#NNN` is different: the hash sign makes it a forge Issue number,
 * globally unique by construction regardless of how many tranches its
 * Milestone holds — it is never ambiguous and is skipped here.
 *
 * Call after `parseRationaleDeps` with the Issue's own Milestone's full
 * tranche-label list; throws one `AmbiguousBareEdgeError` naming EVERY bare,
 * hash-less task number found once that list has two or more entries. A
 * single-tranche (or tranche-less) Milestone is the ordinary case and this
 * is a no-op for it — every id parsed today keeps resolving exactly as it
 * always has.
 */
export function requireTrancheQualifiedEdges(ids: readonly string[], milestoneTranches: readonly string[]): void {
  if (milestoneTranches.length < 2) return
  const bare: string[] = []
  for (const id of ids) {
    if (isBareTaskEdge(id) && !bare.includes(id)) bare.push(id)
  }
  if (bare.length > 0) throw new AmbiguousBareEdgeError(bare, [...milestoneTranches])
}
