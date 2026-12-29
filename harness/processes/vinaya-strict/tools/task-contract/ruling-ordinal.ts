/**
 * The principal-authored ruling markers on a pull request or Issue, and the
 * ordinals read from them. One implementation, shared by every caller that
 * needs it — the loop's own `fetchRulings`, `check-review-gate.ts` and
 * `review-post.ts` — so the marker's parsing never drifts between the gate and
 * the hand-cast command the way `verdict-extraction.ts`'s own module comment
 * warns a duplicated pattern eventually would.
 *
 * Two ordinals are read here and must never be confused:
 *
 *  - the NEWEST ruling ordinal (`newestPrincipalRulingOrdinal`) is an event
 *    signal: a ruling was posted, so a paused run may continue. It is
 *    independent of any approval identity.
 *  - the APPROVAL-BINDING ordinal (`newestScopeRulingOrdinal`) is an approval
 *    input: only a ruling that moves scope (widen surface, change objectives,
 *    waive, or a legacy ruling that carries no kind) or sends the work back
 *    invalidates a verdict judged before it. A send-back widens no scope, so
 *    it moves this ordinal without being a scope ruling.
 *
 * Pure — no `fs`, no `fetch`. Every caller resolves the comments via `gh`
 * itself and passes them in.
 */

import { COMMENT_MARKER_PREFIX_CURRENT, COMMENT_MARKER_PREFIX_PATTERN } from '../legacy-markers'
import { isPrincipal } from './waiver-label'

/** The loop's paused-record marker family, in both spellings, for the ruling commands that read where a pause was raised. */
export { LOOP_PAUSED_MARKER } from '../legacy-markers'

/**
 * The closed vocabulary of Principal ruling kinds. A ruling names exactly one;
 * the ruling commands write it into the marker line, and no reader infers it
 * from the ruling's text.
 */
export const RULING_KINDS = [
  'continue',
  'fresh-run',
  'answer',
  'send-back',
  'rerun',
  'cancel',
  'dismiss-finding',
  'plan-form-fix',
  'widen-surface',
  'change-objectives',
  'waive'
] as const
export type RulingKind = (typeof RULING_KINDS)[number]

/**
 * The command that posts a ruling on a pull request or on a task Issue, as a person is told to run it. The one builder
 * for every message that names it. The kind and the file stay placeholders: whoever rules chooses them.
 */
export function rulingCommand(target: 'pr' | 'issue', ref: number): string {
  const command = target === 'pr' ? 'pr rule' : 'task rule'
  return `vinaya ${command} ${ref} --kind <kind> --file <ruling.md>`
}

/** The kinds that move the scope an approval was judged against; every other kind is operational. */
export const SCOPE_RULING_KINDS: readonly RulingKind[] = ['widen-surface', 'change-objectives', 'waive']

export function isRulingKind(value: string): value is RulingKind {
  return (RULING_KINDS as readonly string[]).includes(value)
}

/**
 * A ruling comment's marker, read once for every reader. `kind` is `'untyped'`
 * for a marker posted before kinds existed and `'malformed'` for a marker whose
 * kind is outside the closed vocabulary; both count as scope everywhere.
 */
export type ParsedRulingMarker = { ref: number; ordinal: number; kind: RulingKind | 'untyped' | 'malformed' }

const RULING_MARKER_LINE: RegExp = new RegExp(
  `^<!-- ${COMMENT_MARKER_PREFIX_PATTERN}:principal:ruling:(\\d+)-(\\d+)([^>]*?) -->$`
)
const KIND_SUFFIX = /^ kind=([A-Za-z0-9-]+)$/

/**
 * Parses one ruling marker line; `null` when the line is not a ruling marker. Any text between the ordinal and the
 * closing of the comment other than one ` kind=<kind>` makes the marker malformed, which reads as scope.
 */
export function parseRulingMarker(line: string): ParsedRulingMarker | null {
  const m = RULING_MARKER_LINE.exec(line.trim())
  if (!m) return null
  const ref = Number.parseInt(m[1] as string, 10)
  const ordinal = Number.parseInt(m[2] as string, 10)
  const suffix = m[3] ?? ''
  if (suffix === '') return { ref, ordinal, kind: 'untyped' }
  const raw = KIND_SUFFIX.exec(suffix)?.[1]
  return { ref, ordinal, kind: raw !== undefined && isRulingKind(raw) ? raw : 'malformed' }
}

/** True when a ruling of this kind moves approval scope: a scope kind, a legacy untyped ruling or a malformed one. */
export function isScopeRulingKind(kind: ParsedRulingMarker['kind']): boolean {
  return kind === 'untyped' || kind === 'malformed' || SCOPE_RULING_KINDS.includes(kind)
}

/**
 * True when a ruling of this kind invalidates a verdict judged before it: every scope kind, plus `send-back`, which
 * widens nothing but returns the work to its Developer. Distinct from `isScopeRulingKind`, which the out-of-Surface
 * guard reads and which a send-back must never satisfy.
 */
export function isApprovalBindingRulingKind(kind: ParsedRulingMarker['kind']): boolean {
  return isScopeRulingKind(kind) || kind === 'send-back'
}

/**
 * The marker line a principal ruling carries, built from the numbers it
 * encodes — `<ref>-<ordinal>`, where `ref` is the pull request or Issue the
 * ruling is about and `ordinal` is the strictly-increasing `k` every reader
 * compares — and its one kind when given. It lives beside `parseRulingMarker`
 * because the two cannot be allowed to disagree about which slot holds which
 * fact: a renderer that swapped them once emitted a marker that parsed as
 * ordinal `1` forever. Any caller that WRITES a marker a reader here will
 * parse builds it with this function.
 */
export function principalRulingMarker(ref: number, ordinal: number, kind?: RulingKind): string {
  const suffix = kind === undefined ? '' : ` kind=${kind}`
  return `<!-- ${COMMENT_MARKER_PREFIX_CURRENT}:principal:ruling:${ref}-${ordinal}${suffix} -->`
}

export type RulingComment = {
  body: string
  /** The comment author's GitHub login, or `null` when the caller could not resolve one. */
  author: string | null
}

type Scanned = { author: string; marker: ParsedRulingMarker }

/** Every principal-authored ruling marker among `comments`, optionally only those naming `ref`. */
function scanPrincipalRulings(
  comments: readonly RulingComment[],
  allowlist: readonly string[],
  ref: number | undefined
): Scanned[] {
  const found: Scanned[] = []
  for (const c of comments) {
    if (c.author === null || !isPrincipal(c.author, allowlist as string[])) continue
    const marker = parseRulingMarker(c.body.split('\n')[0] ?? '')
    if (marker === null) continue
    if (ref !== undefined && marker.ref !== ref) continue
    found.push({ author: c.author, marker })
  }
  return found
}

/**
 * `0` when no principal-authored ruling comment matches — never `null`: a
 * PR's ruling count is always a well-defined fact. `k` is read from the
 * marker's own `<ref>-<k>` and compared numerically, never by string order or
 * comment timestamp — the ruling command assigns `k` strictly increasing, so
 * the highest `k` among principal-authored matches is the newest ruling,
 * whatever its kind. When `ref` is given only markers naming that pull request
 * or Issue count.
 */
export function newestPrincipalRulingOrdinal(
  comments: readonly RulingComment[],
  allowlist: readonly string[],
  ref?: number
): number {
  let best = 0
  for (const s of scanPrincipalRulings(comments, allowlist, ref)) if (s.marker.ordinal > best) best = s.marker.ordinal
  return best
}

/**
 * The ordinal of the newest principal ruling a verdict must bind — `0` when
 * none qualifies. An operational ruling (continue, answer, rerun, …) never
 * moves it; a send-back, a widen-surface, change-objectives or waive ruling, a
 * legacy untyped ruling and a ruling with an unknown kind all do. This is the
 * ruling input a verdict binds to.
 */
export function newestScopeRulingOrdinal(
  comments: readonly RulingComment[],
  allowlist: readonly string[],
  ref?: number
): number {
  let best = 0
  for (const s of scanPrincipalRulings(comments, allowlist, ref)) {
    if (isApprovalBindingRulingKind(s.marker.kind) && s.marker.ordinal > best) best = s.marker.ordinal
  }
  return best
}

/**
 * The AUTHOR of the newest principal-authored ruling comment — `null` when
 * none matches. An authenticated resolution record names WHO authorized a
 * `--resume`/`--cancel`, not just that an authorization existed. Same scan,
 * same ordinal-wins rule, so the two functions can never disagree about which
 * ruling is newest.
 */
export function newestPrincipalRulingAuthor(
  comments: readonly RulingComment[],
  allowlist: readonly string[],
  ref?: number
): string | null {
  let best = 0
  let bestAuthor: string | null = null
  for (const s of scanPrincipalRulings(comments, allowlist, ref)) {
    if (s.marker.ordinal > best) {
      best = s.marker.ordinal
      bestAuthor = s.author
    }
  }
  return bestAuthor
}

/**
 * Where a ruling identity points. A resolution record names the ruling that
 * authenticated it as `<pr>-<k>` for a ruling on a pull request, or
 * `issue-<n>-<k>` for a ruling on the task Issue; either way the ruling
 * comment itself carries the marker `<ref>-<k>`. Any other value — a
 * self-recovery tag, or a superseding-brief reference — names no ruling, and
 * reads `null`.
 */
export function parseRulingIdentity(rulingId: string): { target: 'pr' | 'issue'; ref: number; ordinal: number } | null {
  const m = /^(issue-)?(\d+)-(\d+)$/.exec(rulingId)
  if (!m) return null
  const ref = Number.parseInt(m[2] as string, 10)
  const ordinal = Number.parseInt(m[3] as string, 10)
  if (ref <= 0 || ordinal <= 0) return null
  return { target: m[1] ? 'issue' : 'pr', ref, ordinal }
}

/**
 * The kind of the ONE principal-authored ruling a ruling identity names, matched on reference and ordinal exactly
 * as `principalRulingTextById` does. `null` when no principal comment, or more than one, carries that identity —
 * an ambiguous identity has no kind.
 */
export function principalRulingKindById(
  comments: readonly RulingComment[],
  allowlist: readonly string[],
  rulingId: string
): ParsedRulingMarker['kind'] | null {
  const identity = parseRulingIdentity(rulingId)
  if (identity === null) return null
  const matches = scanPrincipalRulings(comments, allowlist, identity.ref).filter(
    (s) => s.marker.ordinal === identity.ordinal
  )
  return matches.length === 1 ? (matches[0] as Scanned).marker.kind : null
}

/**
 * The text of the ONE principal-authored ruling a ruling identity names — the
 * comment body after its marker line, trimmed, the same text every ruling
 * reader hands a Developer. The caller passes the comments of the pull
 * request or Issue the identity names; the match is on BOTH the identity's
 * reference and its ordinal, so a ruling on another pull request or Issue that
 * happens to share the ordinal is never read. Never chosen by position, by
 * newest ordinal, or by being the only ruling present: `null` when no
 * principal comment carries that reference and ordinal, or when more than one
 * does (an ambiguous identity is not an identity).
 */
export function principalRulingTextById(
  comments: readonly RulingComment[],
  allowlist: readonly string[],
  rulingId: string
): string | null {
  const identity = parseRulingIdentity(rulingId)
  if (identity === null) return null
  const matches = comments.filter((c) => {
    if (c.author === null || !isPrincipal(c.author, allowlist as string[])) return false
    const marker = parseRulingMarker(c.body.split('\n')[0] ?? '')
    return marker !== null && marker.ref === identity.ref && marker.ordinal === identity.ordinal
  })
  if (matches.length !== 1) return null
  const body = (matches[0] as RulingComment).body
  const idx = body.indexOf('\n')
  return idx === -1 ? '' : body.slice(idx + 1).trim()
}

/** A region a `dismiss-finding` ruling names: a file or a folder of the repository, and the concern the Principal dismissed there. */
export type DismissedRegion = { path: string; concern: string }

/** A dismissed region with the identity (`<ref>-<ordinal>`) of the ruling that names it. */
export type RulingDismissedRegion = DismissedRegion & { ruling: string }

const DISMISSED_REGION_LINE = /^\s*Dismissed:\s*`([^`]+)`\s*[—–-]\s*(\S.*?)\s*$/

/** A region path as it is matched: no leading `./`, no trailing slash. */
export function normalizeRegionPath(path: string): string {
  return path
    .trim()
    .replace(/^(\.\/)+/, '')
    .replace(/\/+$/, '')
}

/**
 * The regions a ruling's text names — one per line shaped ``Dismissed: `<path>` — <concern>``. The one parser every
 * reader of a dismissal's regions uses. A line of any other shape names nothing, so a ruling with no such line names
 * no region.
 */
export function parseDismissedRegions(text: string): DismissedRegion[] {
  const regions: DismissedRegion[] = []
  for (const line of text.split('\n')) {
    const m = DISMISSED_REGION_LINE.exec(line)
    if (!m) continue
    const path = normalizeRegionPath(m[1] as string)
    if (path.length === 0) continue
    regions.push({ path, concern: m[2] as string })
  }
  return regions
}

/**
 * Every region named by a principal-authored `dismiss-finding` ruling among `comments` (the comments of one pull
 * request or Issue), in comment order. Only a marker of exactly that kind counts, and only from an author the
 * allowlist accepts; the region lines are read from the text after the marker line.
 */
export function dismissedRegionsOf(
  comments: readonly RulingComment[],
  allowlist: readonly string[]
): RulingDismissedRegion[] {
  const out: RulingDismissedRegion[] = []
  for (const c of comments) {
    if (c.author === null || !isPrincipal(c.author, allowlist as string[])) continue
    const marker = parseRulingMarker(c.body.split('\n')[0] ?? '')
    if (marker === null || marker.kind !== 'dismiss-finding') continue
    const idx = c.body.indexOf('\n')
    const text = idx === -1 ? '' : c.body.slice(idx + 1)
    for (const region of parseDismissedRegions(text)) out.push({ ...region, ruling: `${marker.ref}-${marker.ordinal}` })
  }
  return out
}
