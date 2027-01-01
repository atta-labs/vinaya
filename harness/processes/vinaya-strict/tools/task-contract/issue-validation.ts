import { execFileSync } from 'node:child_process'
import type { GeneratedArtifactSources } from './generated-artifacts'
/**
 * Planner→Brief Issue-rationale grammar. Pure — no `fs`, no `fetch`,
 * no `process.env`. The local gate (`harness/processes/vinaya-strict/thinking/planner/tools/open-issue.ts`, the sanctioned way to
 * create an Issue; no hook refuses a raw `gh issue create`) calls
 * `checkIssueRationale` before any task Issue can reach the forge.
 *
 * A task Issue's body must carry every producer field of the
 * planner-to-brief contract — the eight Planner's
 * rationale fields. makes cutting the Issue with its rationale the
 * canonical plan act; an Issue without the full rationale forces the Brief
 * Author to re-derive the Planner's dig cold, the exact loss the contract
 * exists to prevent. Presence-only, like `brief-validation.ts`: content
 * quality stays a judgment call; existence does not.
 *
 * Applies to task Issues only (label `vinaya/tranche:<slug>`) — the caller decides
 * applicability from the labels; this module only checks the body.
 */

import {
  classifyEdge,
  findLabeledSpansAfterOpening,
  findLetteredEdgeIds,
  findPlainTextEdgeLabels,
  parseRationaleDeps,
  SECTION_HEADER,
  splitSlugQualifiedEdge
} from './forge/parse-rationale-deps'
import { hasLabel, LABELS } from './forge/labels'
import { projectFieldFromBody, projectsFromBody } from './forge/list-tasks'
import { EVENT_NAMES } from '@attalabs/vinaya-log-sdk/catalogue'
import { maskCode } from '@harness/kernel/adapters/code-host/github/strip-code'
import { anchoredRegion, anchoredRegionBounds, stripCode } from '@harness/kernel/gates/checks/anchored-region'
import { REGION_PREFIX_CURRENT, REGION_PREFIXES } from '../legacy-markers'
import { checkTestPlan, extractFencedBlocks } from './brief-validation'
import { type ClaimBinding, type ClaimVoice, evaluateClaimBindings } from '../doc-claim'
import { DOC_OWNERS_PATH, isUrlPointer, parseDocOwners, pointerToPath } from '../doc-owners'
import { globToRegex } from '@harness/kernel/gates/glob-to-regex'
import { globsOverlap } from './derive-section7'
import { DOCTRINE_PATH_PATTERN_SOURCE } from '../doctrine/doctrine-map'
import { objectivesOf, objectivesVersion } from './objectives'
import { isPrincipal } from './waiver-label'
import {
  DOCUMENTATION_SOURCE_SCHEME_RE,
  documentationSourcePath,
  type IssueDocumentation,
  type IssueDocumentationSource,
  type ParsedIssueSection,
  parseIssueDocumentation,
  topLevelSectionText
} from '@attalabs/harness/issue-documentation'
import { normalizeTouchedPath } from '@attalabs/harness/tools/host/touched-path'
import { isProtectedAdminPath, isProtectedFolder } from './protected-paths'
import { isValidCitedFilePath } from '../quoted-command'
import { locateTestPlanSection } from './test-plan-section'
import { stripObjectiveIdSpans } from './test-plan-proof'

export type IssueSectionResult = { status: 'pass' | 'fail'; errors: string[] }

/**
 * Tolerant field detector: accepts the two live rationale styles —
 * `**Field** — …` bold-inline (e.g. Issue #NNN) and `### Field` headings
 * (e.g. Issue #MMM). Case-insensitive.
 */
function hasRationaleField(body: string, labelPattern: string): boolean {
  // `labelPattern` is grouped. Ungrouped, its own top-level `|` (present in
  // several RATIONALE_FIELDS entries, e.g. `Dependency rationale|Depends[- ]on`)
  // splits the WHOLE alternation instead of just the label — turning the
  // second half into a bare, unanchored match with no prefix requirement at
  // all. Found live: "Depends on" matching mid-sentence prose with no `**`/
  // heading marker anywhere near it, misreporting old Issues that never had
  // this field as "malformed" instead of "missing".
  const re = new RegExp(`(?:\\*\\*|^#{1,4}\\s+)\\s*(?:${labelPattern})`, 'im')
  return re.test(body)
}

/** The eight producer fields of the planner-brief contract, with tolerant label patterns. */
const RATIONALE_FIELDS: Array<{ name: string; pattern: string }> = [
  { name: 'Boundary', pattern: 'Boundary' },
  { name: 'Sizing', pattern: 'Sizing' },
  { name: 'Project(s) + blast radius', pattern: 'Project\\(s\\)|Project(?:s)?\\s*\\+|blast radius' },
  { name: 'Dependency rationale', pattern: 'Dependency rationale|Depends[- ]on' },
  { name: 'Traps to avoid', pattern: 'Traps' },
  { name: 'Suggested agent-class', pattern: '(?:Suggested\\s+)?agent-class' },
  { name: 'Stop-and-escalate', pattern: 'Stop-and-escalate' },
  { name: 'Docs to keep coherent', pattern: 'Docs to keep coherent|§7' }
]

const DEPENDENCY_RATIONALE_FIELD_NAME = 'Dependency rationale'

/**
 * The three fields a single-fix Issue — one with no tranche label — may omit.
 * Each is tranche prose no gate checks and the render does not need: sizing
 * against sibling tasks, a blast-radius narrative (the blast-radius gate reads
 * the `**Project:**` field and the Surface instead), and the edges to siblings
 * a single fix does not have. Every other field stays required: the render
 * reads the Boundary, the Traps, the Suggested agent-class and the
 * Stop-and-escalate, and `checkRationaleNamesDocs` reads Docs to keep coherent.
 */
const SINGLE_FIX_OPTIONAL_FIELDS: ReadonlySet<string> = new Set([
  'Sizing',
  'Project(s) + blast radius',
  DEPENDENCY_RATIONALE_FIELD_NAME
])

export type IssueRationaleOptions = {
  /**
   * The Issue is a single fix — its labels carry no `vinaya/tranche:<slug>`.
   * The caller decides from the labels, exactly as it decides whether the
   * check applies at all. Defaults to `false`: the full eight-field form.
   */
  singleFix?: boolean
  /**
   * The Issue is a light vibe record (`isVibeSingleIssue`): only the Boundary
   * is required, and any other field present is not graded.
   */
  light?: boolean
}

/**
 * Every one of the eight Planner's-rationale fields must be present in a task
 * Issue's body. One error line per missing field, mirroring
 * `checkBriefSections`'s error style. With `singleFix`, the three fields in
 * `SINGLE_FIX_OPTIONAL_FIELDS` may be absent; one that is present is still
 * graded, so a single-fix Issue that declares edges declares them in the form
 * amend-deps can edit.
 *
 * `Dependency rationale` carries a second, stricter requirement the other
 * seven fields do not: `amendRationaleDeps` (the forge-state modules, the ONLY
 * sanctioned way to edit `Depends-on`/`Conflicts-with`) locates this section
 * by the exact anchor `SECTION_HEADER` — `**Dependency rationale**` with the
 * bold closing immediately after the label. A body written
 * `**Dependency rationale:** …` (colon inside the bold) satisfies the tolerant
 * detector above but not `SECTION_HEADER`, so it passes here and then throws
 * on the only sanctioned edit path. Importing `SECTION_HEADER` rather than a
 * second hand-written regex keeps this one grammar.
 */
export function checkIssueRationale(body: string, options: IssueRationaleOptions = {}): IssueSectionResult {
  const singleFix = options.singleFix === true
  const errors: string[] = []
  if (options.light === true) {
    const boundary = RATIONALE_FIELDS.find((f) => f.name === 'Boundary')
    if (boundary !== undefined && !hasRationaleField(body, boundary.pattern)) {
      errors.push(
        'issue-validation Boundary: rationale field not found in the Issue body — a light vibe Issue carries its Boundary, a free-text line naming the files it pins; every other rationale field is optional.'
      )
    }
    return { status: errors.length > 0 ? 'fail' : 'pass', errors }
  }
  for (const f of RATIONALE_FIELDS) {
    if (!hasRationaleField(body, f.pattern)) {
      if (singleFix && SINGLE_FIX_OPTIONAL_FIELDS.has(f.name)) continue
      errors.push(
        singleFix
          ? `issue-validation ${f.name}: rationale field not found in the Issue body — a single-fix Issue carries every Planner's-rationale field except Sizing, Project(s) + blast radius and Dependency rationale (harness/processes/vinaya-strict/artifacts/templates/issue-rationale-template.md).`
          : `issue-validation ${f.name}: rationale field not found in the Issue body — every task Issue carries the full Planner's rationale.`
      )
      continue
    }
    if (f.name === DEPENDENCY_RATIONALE_FIELD_NAME && !SECTION_HEADER.test(body)) {
      errors.push(
        `issue-validation ${f.name}: rationale field found, but not in the form amend-deps requires — ` +
          'write `**Dependency rationale** — …`, not `**Dependency rationale:** …`. ' +
          '`amendRationaleDeps` (the only sanctioned way to edit Depends-on/Conflicts-with) locates this ' +
          'section by the exact anchor `**Dependency rationale**`; a colon inside the bold breaks that match ' +
          'and the Issue becomes unamendable.'
      )
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * **A `Depends-on`/`Conflicts-with` edge names a whole-number task id.** A
 * lettered id (`7a`, `2b`) clears no gate downstream — `vinaya task run` and
 * `task dispatch` refuse any non-numeric id — so a plan naming one in an edge
 * builds a dependency the Operator can never start, the exact split that let a
 * new adopter's `2a`/`2b` plan pass every gate and then stall. The edge grammar
 * (`parse-rationale-deps.ts`'s `ID_TOKEN`/`SLUG_QUALIFIED_ID`) no longer accepts
 * a lettered id; this NAMES the offending token at authoring time rather than
 * silently dropping it. `findLetteredEdgeIds` reads the same declared-edge spans
 * `parseRationaleDeps` does, so this can never disagree with what the parser
 * treats as an edge. One error line per lettered id.
 */
export function checkEdgeIdsWholeNumbers(body: string): IssueSectionResult {
  const lettered = findLetteredEdgeIds(body)
  if (lettered.length === 0) return { status: 'pass', errors: [] }
  return {
    status: 'fail',
    errors: lettered.map(
      (id) =>
        `issue-validation edge id: \`${id}\` in a \`Depends-on\`/\`Conflicts-with\` edge is not a whole number — task ids are whole numbers (\`1\`, \`2\`), never lettered (\`2a\`). \`vinaya task run\` and \`task dispatch\` refuse a non-numeric id, so a plan naming one names a task that cannot be started.`
    )
  }
}

/**
 * **A `Depends-on`/`Conflicts-with` edge is written inside backticks.** The edge
 * reader reads a label only inside a backtick span, so a plain-text
 * `Depends-on: #5.` is dropped and the brief renders `Depends-on: —`.
 * `findPlainTextEdgeLabels` names each such label with ids; prose labels with
 * no id pass. One error line per label.
 */
export function checkEdgesInBackticks(body: string): IssueSectionResult {
  const plain = findPlainTextEdgeLabels(body)
  if (plain.length === 0) return { status: 'pass', errors: [] }
  return {
    status: 'fail',
    errors: plain.map(
      (label) =>
        `issue-validation edge backticks: \`${label}\` is written outside backticks — an edge is read only inside backticks, as \`Depends-on: #5\`, so this one is silently dropped and the task would start without it. Wrap it in a backtick span.`
    )
  }
}

/**
 * **A `Depends-on`/`Conflicts-with` edge is declared in the opening declaration
 * of the Dependency rationale.** The edge reader takes edges only from the
 * labeled backtick spans that open the field, before any other text, so a
 * labeled span written later in the prose declares no edge. A sentence that
 * quotes another task's edge that way would be read as a live edge under a
 * looser reader; here it is named and refused instead of being dropped
 * silently. One error line per span.
 */
export function checkEdgeSpansOpenTheField(body: string): IssueSectionResult {
  const late = findLabeledSpansAfterOpening(body)
  if (late.length === 0) return { status: 'pass', errors: [] }
  return {
    status: 'fail',
    errors: late.map(
      (span) =>
        `issue-validation edge declaration: \`${span}\` is a labeled span written after prose in the Dependency rationale — an edge is read only from the labeled spans that open the field, so this one declares nothing. Move it to the opening declaration (\`**Dependency rationale** — \`Depends-on: 1\`; \`Conflicts-with: —\`. Why: …\`), or write it without backticks.`
    )
  }
}

/**
 * This repository's own historical Objectives cutover (a real incident: a
 * merged PR left two brief Parts undelivered and nothing named what the work
 * had to do in a form a machine could compare). Every task Issue at or above
 * this number already carries the section by hand.
 *
 * **This is now the DEFAULT parameter value of `checkIssueObjectives`, not the
 * value the gate reads.** The cutover is an optional `vinaya.config.json` key
 * (`gateCutovers.objectivesSinceIssue`, resolved by `resolveGateCutovers` in
 * `harness/processes/vinaya-strict/integration/config/compose.ts`) passed into this gate as `sinceIssue`; an
 * absent key resolves to `null` (NO cutover — the gate applies from Issue 1,
 * O1), never to this constant. This repository restates this number as its own
 * `gateCutovers.objectivesSinceIssue` so its behaviour is unchanged (O2). The
 * constant stays exported as the parameter default so a caller that does not
 * resolve config (a test, an authoring path) keeps this repo's behaviour. Same
 * shape as `BRIEF_RULES_SINCE_PR` (`brief-validation.ts`).
 */
export const OBJECTIVES_SINCE_ISSUE = 404

/**
 * **The Objectives gate.** A task Issue numbered at or above `sinceIssue` must
 * carry a well-formed `## Objectives` section (`objectives.ts`'s
 * `objectivesOf`) — one numbered, observable-outcome sentence per line,
 * contiguous from `O1`. Below the cutover, an Issue passes unconditionally.
 *
 * `sinceIssue` is the resolved cutover: a number (grandfather Issues below it),
 * or `null` for NO cutover — the gate then applies to every Issue, from 1 (a
 * repository that declares no `gateCutovers`, O1). It defaults to
 * `OBJECTIVES_SINCE_ISSUE` (this repo's historical value) only for a caller
 * that does not resolve config; every enforcement path passes the resolved
 * value, which is `null` when the key is absent.
 *
 * `issueNumber === null` (not yet known — an Issue being created has no
 * number until the write completes) is NOT exempted: fail-closed, the same
 * posture `partitionBriefErrorsByRollout` (`brief-validation.ts`) takes for
 * an unparseable PR number. Every Issue this repo can newly mint is already
 * far past the cutover, so this never blocks a legitimate create; what it
 * refuses is guessing an unknown number is old enough to skip.
 */
export function checkIssueObjectives(
  body: string,
  issueNumber: number | null,
  sinceIssue: number | null = OBJECTIVES_SINCE_ISSUE
): IssueSectionResult {
  if (sinceIssue !== null && issueNumber !== null && issueNumber < sinceIssue) return { status: 'pass', errors: [] }
  const result = objectivesOf(body)
  if (result.ok) return { status: 'pass', errors: [] }
  return { status: 'fail', errors: result.errors.map((e) => `issue-validation objectives: ${e}`) }
}

// ---------------------------------------------------------------------------
// Judgment sections as data. Four more
// task-Issue sections, each parsed by its own pure function: `## Surface`,
// `## Parts`, `## Test plan`, `## Stop conditions`. `brief-render.ts` reads
// their parsed values to fill a brief's §4/§6/§9/§10 mechanically, so `vinaya
// brief_render` needs no hand edit to become dispatchable. Gated by
// `BRIEF_SECTIONS_SINCE_ISSUE`, the same cutover-by-Issue-number shape as
// `OBJECTIVES_SINCE_ISSUE` above — an Issue below the cutover legitimately
// carries none of the four, and `checkIssueBriefSections` passes it
// unconditionally; `issueNumber === null` is NOT exempted (fail-closed, same
// posture `checkIssueObjectives` takes for a not-yet-created Issue).
// ---------------------------------------------------------------------------

/**
 * True iff `text` contains a backticked span with a `/` inside it — the same
 * bare-path signal `objectives.ts`'s private `hasBacktickedPath` detects for
 * an Objectives line, duplicated here (that helper is not exported, and
 * `objectives.ts` is out of this task's surface) for `## Parts` lines, which
 * carry the identical "never a path" rule. Linear-scan, not a two-wildcard
 * regex, for the same ReDoS reason that function's own doc comment records.
 */
function partHasBacktickedPath(text: string): boolean {
  let i = 0
  while (i < text.length) {
    const start = text.indexOf('`', i)
    if (start === -1) return false
    const end = text.indexOf('`', start + 1)
    if (end === -1) return false
    if (text.slice(start + 1, end).includes('/')) return true
    i = end + 1
  }
  return false
}

/** How many non-path words a Parts line's outcome needs outside its backticked spans to count as a real sentence — same threshold and rationale as `objectives.ts`'s `MIN_WORDS_OUTSIDE_BACKTICKS`. */
const PART_MIN_WORDS_OUTSIDE_BACKTICKS = 3

function stripPartBackticks(text: string): string {
  return text.replace(/`[^`\n]*`/g, ' ')
}

function partWordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /[a-z]/i.test(w)).length
}

/**
 * A `## Surface` `in:`/`out:` entry — directory-level only, per the grammar's
 * own rule. A trailing `/**`/`/*` glob suffix is stripped before the
 * extension check, so `packages/core/**` reads as a directory.
 *
 * A dot-prefixed directory (`.claude`, `.github`) must read as a directory,
 * not a file: its last path segment's only `.` sits at index 0, which is a
 * name, not an extension. A real file's dot sits after at least one other
 * character (`foo.ts`, `.env.local`'s trailing `.local`). Only the latter
 * counts as "looks like a file path".
 */
function looksLikeFilePath(entry: string): boolean {
  const stripped = entry.replace(/\/\*\*?$/, '')
  const lastSegment = stripped.split('/').pop() ?? stripped
  const extMatch = /\.[A-Za-z0-9]{1,6}$/.exec(lastSegment)
  return extMatch !== null && extMatch.index > 0
}

function splitGlobList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

export type IssueSurface = { in: string[]; out: string[] }
export type IssuePart = { n: number; objectiveIds: number[]; text: string }
/**
 * A `## Test plan`'s three kinds of check: `lines`, the fenced commands the
 * Developer runs; `principal`, the items only a person can judge; and
 * `live`, the commands that need real signed-in agent sessions and that the
 * review loop runs itself, on its own host, only on a head both reviewers
 * approved.
 */
export type IssueTestPlan =
  | { kind: 'unit-tests-only' }
  | { kind: 'commands'; lines: string[]; principal: string[]; live: string[] }

/**
 * `## Surface` — a directory-level `in:` glob list (what this task touches)
 * and `out:` glob list (what it explicitly does not), each comma-separated.
 * Refuses a file path in either list — Surface entries are directory-level,
 * never a specific file (the Planner's own §4 maps globs to files at
 * render time).
 */
export function parseIssueSurface(body: string): ParsedIssueSection<IssueSurface> {
  const section = topLevelSectionText(body, 'Surface')
  if (section === null) return { ok: false, errors: ['no `## Surface` heading found in the body.'] }

  const inLine = /^in:\s*(.+)$/im.exec(section)
  const outLine = /^out:\s*(.+)$/im.exec(section)
  const errors: string[] = []
  if (!inLine) errors.push('`## Surface` has no `in:` line.')
  if (!outLine) errors.push('`## Surface` has no `out:` line.')
  if (errors.length > 0) return { ok: false, errors }

  const inGlobs = splitGlobList((inLine as RegExpExecArray)[1] as string)
  const outGlobs = splitGlobList((outLine as RegExpExecArray)[1] as string)
  for (const g of [...inGlobs, ...outGlobs]) {
    if (looksLikeFilePath(g)) {
      errors.push(
        `\`${g}\` in \`## Surface\` looks like a file path — Surface entries are directory-level globs, never file paths.`
      )
    }
  }
  if (inGlobs.length === 0) errors.push("`## Surface`'s `in:` line resolved to zero globs.")
  if (errors.length > 0) return { ok: false, errors }

  return { ok: true, value: { in: inGlobs, out: outGlobs } }
}

/**
 * A directory-level glob/path from one field "covers" a directory-level
 * domain/path from another when either contains the other as a path prefix
 * — shared by O4 (does a `## Surface` `in:` glob touch a shared collision
 * domain?) and O6 (does a `## Surface` glob contain a doc pointer?). Both
 * sides are stripped of a trailing `/**`/`/*` and any trailing slash first.
 *
 * **The root glob `*` names the repository-root files.** A bare `*` covers
 * every tracked path with no `/` (`README.md`, `LICENSE`) — and ONLY those.
 * It never admits a nested path, so the common `in: *, out: apps` shape still
 * excludes `apps/...`, and `*` in an `out:` list excludes only root-level
 * files. Without this case a bare `*` covered nothing real — no legal glob
 * admitted a repository-root file, so a Boundary pinning `README.md` could not
 * validate and its brief rendered an empty file list. Only `*` is the
 * root glob; `.` keeps its existing prefix behaviour unchanged.
 */
export function globCoversPath(glob: string, path: string): boolean {
  const g = glob.replace(/\/\*\*?$/, '').replace(/\/+$/, '')
  const p = path.replace(/\/+$/, '')
  if (g === '*') return !p.includes('/')
  return g === p || g.startsWith(`${p}/`) || p.startsWith(`${g}/`)
}

/**
 * Whether an `in:` glob names a protected path. A folder that holds agent settings is named only by an entry for
 * that folder itself or one above it: an entry for something inside it never allows replacing the whole folder.
 */
export function surfaceNamesProtectedPath(surfaceIn: readonly string[], normalizedPath: string): boolean {
  if (!isProtectedFolder(normalizedPath)) return surfaceIn.some((glob) => globCoversPath(glob, normalizedPath))
  return surfaceIn.some((glob) => {
    const folder = glob.replace(/\/\*\*?$/, '').replace(/\/+$/, '')
    return normalizedPath === folder || normalizedPath.startsWith(`${folder}/`)
  })
}

/**
 * **O1 — a declared Surface glob must resolve.** Every `## Surface` `in:`
 * glob must either match a real tracked file or contain a file pinned by the
 * Boundary. The latter permits a task to create a new directory while still
 * refusing a typo'd or otherwise empty Surface entry. `resolvesToFile` is
 * injected — this module stays pure, no `git`/`fs` — and the caller
 * (`forge-write.ts`) passes the SAME `expandGlob` predicate
 * `brief-assembly.ts` uses alongside `boundaryPinnedFiles`, so the gate and
 * both render paths share this resolution rule.
 *
 * A backtick-wrapped glob (`` `packages/foo/**` ``) is not stripped or
 * specially refused here: the literal backticks are part of the string
 * handed to `resolvesToFile`, which can never match a real tracked path, so
 * this check catches it the same way it catches a typo'd directory — naming
 * the glob exactly as written, backticks included.
 *
 * `out:` entries are not checked — declaring something out of scope that
 * does not yet exist (a directory not yet created) is a legitimate
 * exclusion, not a defect.
 */
export function surfaceEntryResolves(
  entry: string,
  resolvesToFile: (glob: string) => boolean,
  pinnedFiles: readonly string[]
): boolean {
  if (resolvesToFile(entry)) return true
  const directory = entry.replace(/\/\*\*?$/, '').replace(/\/+$/, '')
  return pinnedFiles.some((path) => path.startsWith(`${directory}/`))
}

export function checkSurfaceGlobsResolve(body: string, resolvesToFile: (glob: string) => boolean): IssueSectionResult {
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }
  const pinnedFiles = boundaryPinnedFiles(body)
  const errors: string[] = []
  for (const glob of surface.value.in) {
    if (!surfaceEntryResolves(glob, resolvesToFile, pinnedFiles)) {
      errors.push(
        `issue-validation Surface: \`${glob}\` in \`## Surface\`'s \`in:\` list matches no tracked file — a Surface that cannot resolve cannot render a brief's file list.`
      )
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * One changed path the task's `## Surface` does not cover: it crosses an
 * `out:` glob (`glob` names it — the stronger signal, decided first), or it
 * matches no `in:` glob (`glob` is `null`).
 */
export type BeyondSurfacePath = (
  | { path: string; reason: 'out'; glob: string }
  | { path: string; reason: 'in'; glob: null }
) & {
  /** The identity of the non-scope ruling after which the path was published; the block's line marks it. */
  afterRuling?: string
}

/**
 * Every path in `changedPaths` the Surface does not cover, in input order —
 * the one measurement the review loop's publication records in the pull
 * request body and the `surface-scope` check compares that record against.
 * An `in:` list with no globs covers everything, so only `out:` crossings
 * count then. Uses the SAME `globCoversPath` every other Surface reader here
 * uses. Pure.
 */
export function beyondSurfacePaths(
  changedPaths: readonly string[],
  surface: Pick<IssueSurface, 'in' | 'out'>
): BeyondSurfacePath[] {
  const beyond: BeyondSurfacePath[] = []
  for (const path of changedPaths) {
    const glob = surface.out.find((g) => globCoversPath(g, path))
    if (glob !== undefined) beyond.push({ path, reason: 'out', glob })
    else if (surface.in.length > 0 && !surface.in.some((g) => globCoversPath(g, path)))
      beyond.push({ path, reason: 'in', glob: null })
  }
  return beyond
}

/** The block's lead line, written only when the block lists a path. */
const BEYOND_SURFACE_LEAD =
  '**Beyond the Surface** — recorded by the review-loop driver on every body write; never edit it:'

/** One recorded path's line — the path first, in a code span, so the reader below can recover it and the body's bare-digit rule never sees a digit in it. */
function beyondSurfaceLine(entry: BeyondSurfacePath): string {
  const base =
    entry.reason === 'out'
      ? `- \`${entry.path}\` crosses the \`out:\` glob \`${entry.glob}\``
      : `- \`${entry.path}\` matches no \`in:\` glob`
  // The ruling identity holds digits, so it sits in its own code span.
  return entry.afterRuling === undefined ? base : `${base}, added after the ruling \`${entry.afterRuling}\``
}

/** The whole marked block — the `VINAYA:BEYOND-SURFACE` pair around the lead line and one line per entry, or around nothing when there is none. */
export function renderBeyondSurfaceBlock(entries: readonly BeyondSurfacePath[]): string {
  const inner = entries.length === 0 ? '' : `${[BEYOND_SURFACE_LEAD, ...entries.map(beyondSurfaceLine)].join('\n')}\n`
  return `<!-- ${REGION_PREFIX_CURRENT}:BEYOND-SURFACE:START -->\n${inner}<!-- ${REGION_PREFIX_CURRENT}:BEYOND-SURFACE:END -->`
}

/**
 * `body` with its `VINAYA:BEYOND-SURFACE` block rewritten to list `entries` —
 * only that marked region is replaced, whatever it held. A body with no such
 * block gets one in its `## Scope` section, just before the `VINAYA:TIER` pair
 * when that pair sits there, else at the section's end; a body with no
 * `## Scope` section gets one appended. Pure.
 */
export function withBeyondSurfaceBlock(body: string, entries: readonly BeyondSurfacePath[]): string {
  const block = renderBeyondSurfaceBlock(entries)
  const existing = anchoredRegionBounds(body, 'BEYOND-SURFACE', REGION_PREFIXES)
  if (existing) return body.slice(0, existing.outerStart) + block + body.slice(existing.outerEnd)
  const masked = maskCode(body)
  const scope = /^##[ \t]+Scope[ \t]*$/m.exec(masked)
  if (!scope) return `${body.replace(/\s*$/, '')}\n\n## Scope\n\n${block}\n`
  const sectionStart = scope.index + scope[0].length
  const nextHeading = /^##?[ \t]/m.exec(masked.slice(sectionStart))
  const sectionEnd = nextHeading ? sectionStart + nextHeading.index : body.length
  const tier = anchoredRegionBounds(body, 'TIER', REGION_PREFIXES)
  if (tier && tier.outerStart >= sectionStart && tier.outerStart < sectionEnd) {
    return `${body.slice(0, tier.outerStart)}${block}\n\n${body.slice(tier.outerStart)}`
  }
  const before = body.slice(0, sectionEnd).replace(/\s*$/, '')
  const after = body.slice(sectionEnd)
  return `${before}\n\n${block}\n${after.length > 0 ? `\n${after}` : ''}`
}

/**
 * The paths the body's `VINAYA:BEYOND-SURFACE` block lists, or `[]` when the
 * body carries no such block — an absent record lists nothing.
 */
export function recordedBeyondSurfacePaths(body: string): string[] {
  const region = anchoredRegion(body, 'BEYOND-SURFACE', REGION_PREFIXES)
  if (region === null) return []
  const paths: string[] = []
  for (const line of region.split(/\r?\n/)) {
    const m = /^\s*-\s+`([^`]+)`/.exec(line)
    if (m?.[1]) paths.push(m[1])
  }
  return paths
}

/** A changed path that is a protected administrative path no `in:` glob of the Surface covers. */
export type ProtectedPathViolation = { path: string; reason: 'protected' }

export type SurfaceScopeResult =
  | { ok: true }
  | { ok: false; violation: BeyondSurfacePath }
  | { ok: false; violation: ProtectedPathViolation }

/**
 * **A task-branch PR's changed files outside its Issue's Surface must be
 * recorded, never hidden.** `changedFiles` is the branch's own diff;
 * `recorded` is the pull request body's `VINAYA:BEYOND-SURFACE` list. Passes
 * when every changed path beyond the Surface (`beyondSurfacePaths`) is
 * recorded; otherwise fails naming the FIRST changed path that is beyond the
 * Surface and not recorded, with the `out:` glob it crosses or the `in:` list
 * it misses.
 *
 * Decided first, and never excused by the record: a changed path that, once
 * normalized, is a protected administrative path and is covered by no `in:`
 * glob. An empty `in:` list covers no protected path — the broker's rule —
 * unlike `beyondSurfacePaths`, where an empty `in:` covers everything. The
 * `out:` globs play no part, as in the broker.
 *
 * Pure: the caller (a check-bin adapter) resolves every input.
 */
export function checkSurfaceScope(
  changedFiles: readonly string[],
  surface: Pick<IssueSurface, 'in' | 'out'>,
  recorded: readonly string[],
  /** Paths a verified controller-generated commit accounts for entirely (`verifyGeneratedOutputs`); they get no exemption otherwise. */
  generated: ReadonlySet<string> = new Set()
): SurfaceScopeResult {
  if (generated.size > 0) changedFiles = changedFiles.filter((path) => !generated.has(path))
  for (const path of changedFiles) {
    if (!isProtectedAdminPath(path)) continue
    const normalized = normalizeTouchedPath(path)
    if (!surfaceNamesProtectedPath(surface.in, normalized)) {
      return { ok: false, violation: { path, reason: 'protected' } }
    }
  }
  const listed = new Set(recorded)
  const violation = beyondSurfacePaths(changedFiles, surface).find((entry) => !listed.has(entry.path))
  return violation ? { ok: false, violation } : { ok: true }
}

/** One `Part <n> (<refs>) — <outcome>` line, anywhere in the `## Parts` section. */
const ISSUE_PART_LINE_RE = /^Part\s+(\d+)\s*\(([^)]*)\)\s*[-—–]\s*(.*)$/i

/**
 * `## Parts` — numbered `Part <n> (O<k>[, O<j>]) — <outcome>` lines, the same
 * citation grammar `brief-validation.ts`'s `PART_CITATION_RE` reads out of a
 * brief's own §6. An outcome names outcomes and symbols, never a file path
 * (refused the same way `objectives.ts` refuses a bare-path objective).
 */
export function parseIssueParts(body: string): ParsedIssueSection<IssuePart[]> {
  const section = topLevelSectionText(body, 'Parts')
  if (section === null) return { ok: false, errors: ['no `## Parts` heading found in the body.'] }

  const lines = section
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  const parts: IssuePart[] = []
  const errors: string[] = []
  for (const line of lines) {
    const m = ISSUE_PART_LINE_RE.exec(line)
    if (!m) {
      errors.push(`"${line}" is not a well-formed Parts line — expected \`Part <n> (<refs>) — <outcome>\`.`)
      continue
    }
    const n = Number.parseInt(m[1] as string, 10)
    const refs = m[2] as string
    const text = (m[3] as string).trim()
    if (text.length === 0) {
      errors.push(`Part ${n} has no outcome text after the dash — every Part states one observable outcome.`)
      continue
    }
    if (partHasBacktickedPath(text) && partWordCount(stripPartBackticks(text)) < PART_MIN_WORDS_OUTSIDE_BACKTICKS) {
      errors.push(`Part ${n} is little more than a file path — a Part names an outcome and symbols, never a bare path.`)
      continue
    }
    const objectiveIds = [...refs.matchAll(/O(\d+)/g)].map((r) => Number.parseInt(r[1] as string, 10))
    parts.push({ n, objectiveIds, text })
  }

  if (parts.length === 0) {
    errors.push('the `## Parts` section has no well-formed `Part <n> (<refs>) — <outcome>` lines.')
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: parts }
}

/**
 * **O2 — a `## Parts` citation must name a real Objective.** `Part <n>
 * (O<k>, …)` cites objective ids the Issue's own `## Objectives` section
 * defines — reusing `objectivesOf` (the one Objectives parser every other
 * consumer reads, `objectives.ts`'s own doc comment) rather than a second
 * hand-rolled id set, so this can never disagree with what the Objectives
 * gate itself accepts.
 *
 * Passes trivially when either section is malformed — `checkIssueParts`'s
 * own shape errors and `checkIssueObjectives`'s own errors already cover
 * that; this function only ever reports a citation of an id that is
 * genuinely absent from an otherwise well-formed Objectives list.
 */
export function checkPartsCiteDefinedObjectives(body: string): IssueSectionResult {
  const parts = parseIssueParts(body)
  const objectives = objectivesOf(body)
  if (!parts.ok || !objectives.ok) return { status: 'pass', errors: [] }
  const definedIds = new Set(objectives.objectives.map((o) => Number.parseInt(o.id.slice(1), 10)))
  const errors: string[] = []
  for (const part of parts.value) {
    for (const objectiveId of part.objectiveIds) {
      if (!definedIds.has(objectiveId)) {
        errors.push(
          `issue-validation Parts: Part ${part.n} cites O${objectiveId}, which the Issue's own \`## Objectives\` section does not define.`
        )
      }
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

const ISSUE_PRINCIPAL_LINE_RE = /^-\s*\[[ xX]\]\s*\*{2}\[principal\]\*{2}(.*)$/gim
/** The item text after the tag; reads the mark as the merge-side Test plan gate does (any letter case, right after the tag). */
const ISSUE_AFTER_MERGE_ITEM_RE = /^After merge:/i
/** `- **[live]** <command>` — never a checkbox: a machine judges it, so there is no box for anyone to tick. */
const ISSUE_LIVE_LINE_RE = /^-\s*\*{2}\[live\]\*{2}(.*)$/gim
const UNIT_TESTS_ONLY_SENTINEL_RE = /(?:\*\*)?Test plan(?:\*\*)?\s*:\s*(?:\*\*)?\s*unit-tests-only/i

/**
 * `bunx turbo test` never takes a single-file argument at
 * all (it runs a whole package's suite by construction), so any form of it
 * is whole-suite. `bun test` and `vitest run` are whole-suite only when no
 * argument in the line names an actual test file — a bare invocation or a
 * directory argument still runs everything under it.
 */
const TURBO_TEST_RE = /\bbunx\s+turbo\s+test\b/i
const BUN_TEST_RE = /\bbun\s+test\b/i
const VITEST_RUN_RE = /\bvitest\s+run\b/i
/** A path read as a test file — the repository's `*.test.*` and `*.spec.*` reading, shared with the disclaimed-test mark in `task_issue_surface`'s report. */
export const TEST_FILE_ARG_RE = /[^\s'"]+\.(?:test|spec)\.[jt]sx?\b/i

/** Same length, quoted regions blanked — so an index found in the result still points at the real character in the original string. */
export function maskQuoted(s: string): string {
  return s.replace(/'[^']*'/g, (m) => 'x'.repeat(m.length)).replace(/"[^"]*"/g, (m) => 'x'.repeat(m.length))
}

/**
 * A shell comment (an unquoted `#` to end of line) can plant a real test-file
 * path AFTER the runner invocation it never actually reaches — the invoked
 * command is still the bare part before the `#`. Found live (security
 * review): `bun test # apps/cli/tests/foo.test.ts` satisfied
 * `TEST_FILE_ARG_RE` by matching the commented-out path, though the line it
 * names still runs the whole suite.
 */
export function stripLineComment(s: string): string {
  const idx = maskQuoted(s).indexOf('#')
  return idx === -1 ? s : s.slice(0, idx)
}

/**
 * Splits on an unquoted `;`, `&&`, or `||` — a chained line can smuggle a
 * real test-file path into a SECOND statement while the FIRST one, the
 * runner invocation itself, still has no argument. Found live (security
 * review): `bun test; echo apps/cli/tests/foo.test.ts` satisfied
 * `TEST_FILE_ARG_RE` against the whole line, though the `bun test` statement
 * that actually runs still has no file argument.
 */
export function commandStatements(command: string): string[] {
  const masked = maskQuoted(command)
  const statements: string[] = []
  let last = 0
  const re = /;|&&|\|\|/g
  let m: RegExpExecArray | null
  // biome-ignore lint/suspicious/noAssignInExpressions: standard exec-loop idiom
  while ((m = re.exec(masked)) !== null) {
    statements.push(command.slice(last, m.index))
    last = m.index + m[0].length
  }
  statements.push(command.slice(last))
  return statements
}

/**
 * A Test plan line naming a test runner with no test-file argument can run
 * the whole suite once dispatched — the developer role's pre-push hook
 * already runs the affected suite on its own (`roles/developer.md`), so a
 * Planner's Test plan line exists to name the file(s) THIS task's own Part
 * proves, never to re-authorize the whole thing. A line that isn't a
 * recognized test-runner invocation at all (a `vinaya check` command, an
 * arbitrary CLI call) is never whole-suite by this definition. Judged one
 * statement at a time (see `commandStatements`/`stripLineComment`) so a
 * trailing chained command or comment can never smuggle in a test-file
 * argument the runner invocation itself never receives.
 */
function isWholeSuiteTestPlanLine(line: string): boolean {
  for (const raw of commandStatements(line)) {
    const stmt = stripLineComment(raw)
    if (TURBO_TEST_RE.test(stmt)) return true
    if ((BUN_TEST_RE.test(stmt) || VITEST_RUN_RE.test(stmt)) && !TEST_FILE_ARG_RE.test(stmt)) return true
  }
  return false
}

/** A `[live]` item's command: the item's text without its objective-id code span, one enclosing code span removed. */
function liveCommand(text: string): string {
  const trimmed = stripObjectiveIdSpans(text)
  const span = /^(`+)(.+)\1$/.exec(trimmed)
  return span ? (span[2] as string).trim() : trimmed
}

function liveItemsIn(region: string): string[] {
  return [...region.matchAll(ISSUE_LIVE_LINE_RE)].map((m) => liveCommand(m[1] ?? '')).filter(Boolean)
}

/**
 * The `[live]` commands of a body's Test plan section — an Issue's
 * `## Test plan` or a rendered brief's `## 9. Test Plan` — in order, `[]`
 * when it has none. Reads those items alone, so the review loop's live check
 * never depends on how the rest of the plan parses.
 */
export function parseLiveTestPlanItems(body: string): string[] {
  const located = locateTestPlanSection(body)
  return located.found ? liveItemsIn(located.section) : []
}

/**
 * `## Test plan` — reuses `checkTestPlan`/`extractFencedBlocks`
 * (`brief-validation.ts`) rather than a second parser: the `unit-tests-only`
 * sentinel, or a fenced command list plus optional `**[principal]**` and
 * `**[live]**` items.
 * The two forms are mutually exclusive, same rule `checkTestPlanExclusivity`
 * applies to a PR body's Test Plan.
 */
export function parseIssueTestPlan(body: string): ParsedIssueSection<IssueTestPlan> {
  const located = locateTestPlanSection(body)
  if (!located.found) return { ok: false, errors: ['no `## Test plan` section found in the body.'] }

  const presence = checkTestPlan(body)
  if (presence.status === 'fail') return { ok: false, errors: presence.errors }

  const region = located.section
  const hasSentinel = UNIT_TESTS_ONLY_SENTINEL_RE.test(region)
  const blocks = extractFencedBlocks(region)

  if (hasSentinel && blocks.length > 0) {
    return {
      ok: false,
      errors: [
        '`## Test plan` carries both the `unit-tests-only` sentinel and a fenced command list — the two are mutually exclusive, same exclusivity rule as the PR body Test Plan.'
      ]
    }
  }
  if (hasSentinel) return { ok: true, value: { kind: 'unit-tests-only' } }

  const lines = blocks.flatMap((b) =>
    b.content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
  )

  const wholeSuiteLines = lines.filter(isWholeSuiteTestPlanLine)
  if (wholeSuiteLines.length > 0) {
    return {
      ok: false,
      errors: wholeSuiteLines.map(
        (line) =>
          `\`${line}\` runs a test runner with no test-file argument — a \`## Test plan\` line must name one or more \`*.test.*\`/\`*.spec.*\` files (e.g. \`bun test apps/cli/tests/lib/dev-review-loop.test.ts\`) or a \`vinaya-check\` command; a bare \`bun test\`, \`bun test\` on a directory, any \`bunx turbo test\` form, or \`vitest run\` on a package can run the whole suite, which the pre-push hook already covers on its own.`
      )
    }
  }

  const principal = [...region.matchAll(ISSUE_PRINCIPAL_LINE_RE)].map((m) => (m[1] ?? '').trim()).filter(Boolean)
  const unmarked = principal.filter((item) => !ISSUE_AFTER_MERGE_ITEM_RE.test(item))
  if (unmarked.length > 0) {
    return {
      ok: false,
      errors: unmarked.map(
        (item) =>
          `\`## Test plan\` \`**[principal]**\` item \`${item}\` does not begin \`After merge:\` — an unmarked person's item holds the merge until someone ticks it. Make it an agent-runnable fenced line, or begin the item with \`After merge:\` so it is checked once the change has merged.`
      )
    }
  }
  const live = liveItemsIn(region)
  if (lines.length === 0 && principal.length === 0 && live.length === 0) {
    return {
      ok: false,
      errors: [
        '`## Test plan` carries neither the `unit-tests-only` sentinel, a fenced command list, a `**[principal]**` item, nor a `**[live]**` item.'
      ]
    }
  }
  return { ok: true, value: { kind: 'commands', lines, principal, live } }
}

/**
 * The foreign binaries a dispatched Developer cannot run, as the leading
 * tokens of a command statement: no forge credential for `gh`, no push, no
 * shell outside the sandbox. The reference describes this CLI only, so these
 * stay typed; every operation of the CLI itself is judged by the `needs` its
 * command declares in the command reference (`developerUnrunnableCommand`).
 */
const DEVELOPER_UNRUNNABLE_FOREIGN_PREFIXES: readonly (readonly string[])[] = [
  ['gh', 'pr', 'merge'],
  ['gh', 'pr', 'review'],
  ['git', 'push'],
  ['ssh']
]

/** The two spellings the CLI is invoked with: repository source, and the installed binary. */
export const CLI_INVOCATION_PREFIXES: readonly (readonly string[])[] = [['bun', 'apps/cli/src/index.ts'], ['vinaya']]

/** What each declared need means for the Developer, named in the refusal. */
const DEVELOPER_LACKS: Record<string, string> = {
  forge: 'a forge credential',
  'default-branch': 'a default-branch checkout',
  'operator-seat': "the Operator's seat"
}

/** `NAME=value` — an environment assignment before the command itself, never the command. */
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

/**
 * The command this statement runs when the reference declares it needs
 * something the Developer lacks, with the need named, or `null`. The
 * longest declared command name that prefixes the tokens after the CLI
 * invocation wins, so `task_objectives_edit` is never read as `issue`.
 */
function developerUnrunnableCommand(
  tokens: string[],
  reference: CommandReferenceFacts
): { name: string; lacks: string } | null {
  const invocation = CLI_INVOCATION_PREFIXES.find((p) => p.every((token, i) => tokens[i] === token))
  if (invocation === undefined) return null
  const rest = tokens.slice(invocation.length)
  let best: CommandReferenceEntry | null = null
  for (const command of reference.commands) {
    const words = command.name.split(' ')
    if (!words.every((w, i) => rest[i] === w)) continue
    if (best === null || words.length > best.name.split(' ').length) best = command
  }
  if (best === null || best.needs.length === 0) return null
  return { name: best.name, lacks: best.needs.map((n) => DEVELOPER_LACKS[n] ?? n).join(' and ') }
}

/** The prefix this statement starts with, or `null` — leading env assignments skipped, tokens compared exactly. */
function developerUnrunnablePrefix(
  statement: string,
  reference: CommandReferenceFacts
): { name: string; lacks: string | null } | null {
  const tokens = statement.trim().split(/\s+/).filter(Boolean)
  while (tokens.length > 0 && ENV_ASSIGNMENT_RE.test(tokens[0] as string)) tokens.shift()
  for (const prefix of DEVELOPER_UNRUNNABLE_FOREIGN_PREFIXES) {
    if (prefix.every((token, i) => tokens[i] === token)) return { name: prefix.join(' '), lacks: null }
  }
  return developerUnrunnableCommand(tokens, reference)
}

/**
 * **A Test plan line is one the dispatched Developer can run.** Reads the
 * fenced command lines of `## Test plan` and judges each one statement at a
 * time — `commandStatements`/`stripLineComment`, the same split the
 * whole-suite rule uses, plus an unquoted `|` so a piped command is judged
 * too — by its leading tokens against `DEVELOPER_UNRUNNABLE_PREFIXES`. Prose
 * outside the fence is never judged. Passes when the section is absent or
 * carries the `unit-tests-only` sentinel; `parseIssueTestPlan` reports those
 * shapes.
 */
export function checkTestPlanDeveloperRunnable(body: string, reference: CommandReferenceFacts): IssueSectionResult {
  const located = locateTestPlanSection(body)
  if (!located.found) return { status: 'pass', errors: [] }
  const lines = extractFencedBlocks(located.section).flatMap((b) =>
    b.content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
  )
  const errors: string[] = []
  for (const line of lines) {
    const statements = commandStatements(line).flatMap((raw) => {
      const stmt = stripLineComment(raw)
      const masked = maskQuoted(stmt)
      const pieces: string[] = []
      let last = 0
      for (let i = 0; i < masked.length; i++) {
        if (masked[i] === '|') {
          pieces.push(stmt.slice(last, i))
          last = i + 1
        }
      }
      pieces.push(stmt.slice(last))
      return pieces
    })
    const hit = statements.map((st) => developerUnrunnablePrefix(st, reference)).find((p) => p !== null)
    if (hit !== undefined && hit !== null) {
      const why =
        hit.lacks === null
          ? 'it holds no forge credential and no shell outside its sandbox'
          : `the command reference declares it needs ${hit.lacks}, which the Developer does not hold`
      errors.push(
        `issue-validation Test plan/developer-runnable: \`${line}\` runs \`${hit.name}\`, which the dispatched Developer cannot run — ${why}. Put it under a \`**[principal]**\` item that begins \`After merge:\`; a line the Developer cannot run can only block the task.`
      )
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/** `## Stop conditions` — a bullet list, each item the outcome-agnostic condition under which the executing agent must stop and escalate. */
export function parseIssueStopConditions(body: string): ParsedIssueSection<string[]> {
  const section = topLevelSectionText(body, 'Stop conditions')
  if (section === null) return { ok: false, errors: ['no `## Stop conditions` heading found in the body.'] }
  const items = [...section.matchAll(/^[-*]\s+(.+)$/gm)].map((m) => (m[1] as string).trim()).filter(Boolean)
  if (items.length === 0) {
    return { ok: false, errors: ['the `## Stop conditions` section has no bullet-list items.'] }
  }
  return { ok: true, value: items }
}

/**
 * **O3 — the Documentation obligation is graded, not assumed.** When
 * `## Documentation` names at least one real source (`kind: 'sources'`, the
 * `None` sentinel is exempt — nothing to grade), at least one of those
 * sources must cite a real `## Objectives` id via the trailing `(O<n>)`
 * grammar `parseIssueDocumentation` accepts. This is what lets the Reviewer's
 * ordinary `O<n>: MET | NOT MET` grading (already run on every task) cover
 * whether the cited source's mechanism/version was actually incorporated,
 * rather than leaving the obligation to compete on salience alone with
 * nothing checking it. The review-gate stays the
 * backstop that catches a wrong `MET`; this check only proves a graded home
 * for the obligation exists at all.
 *
 * Passes trivially when Documentation or Objectives fails to parse —
 * `checkIssueBriefSections`'s own Documentation branch and
 * `checkIssueObjectives` already report that; this function only ever
 * reports a genuinely uncited, well-formed Documentation section.
 */
export function checkDocumentationCitesObjective(body: string): IssueSectionResult {
  const documentation = parseIssueDocumentation(body)
  if (!documentation.ok || documentation.value.kind === 'none') return { status: 'pass', errors: [] }
  const objectives = objectivesOf(body)
  if (!objectives.ok) return { status: 'pass', errors: [] }
  const definedIds = new Set(objectives.objectives.map((o) => Number.parseInt(o.id.slice(1), 10)))
  const cited = documentation.value.sources.some((s) => s.objectiveIds.some((id) => definedIds.has(id)))
  if (cited) return { status: 'pass', errors: [] }
  return {
    status: 'fail',
    errors: [
      "issue-validation Documentation: `## Documentation` names a real source but none cites a defined `## Objectives` id — add `(O<n>)` to at least one source line so the Reviewer's ordinary Objectives grading covers whether its mechanism/version was actually incorporated."
    ]
  }
}

/**
 * One `## Premises` line — a fact about the code the plan rests on, written
 * so a machine can re-assert it instead of a reader having to trust it.
 *
 * The section exists because prose could not carry the weight. A real task
 * rationale stated a cancellation signal was "already wired, currently
 * inert"; nothing fed it, and the task ran about 20 hours through five review
 * rounds and two Principal rulings before the gap closed. The same session
 * showed the other half: a task that needs code a SIBLING task will write had
 * no way to say so except prose. `afterIssue` is that second case — the
 * premise is not true yet, names the Issue that makes it true, and is checked
 * at dispatch rather than at plan time.
 */
export type IssuePremise = {
  /** Repository-relative path the premise asserts about. */
  path: string
  /** The literal text that path must contain. */
  text: string
  /** The Issue number of an `after #<n>:` prefix — `null` for a premise that must hold now. */
  afterIssue: number | null
  /**
   * The tranche task number of an `after task <n>:` prefix — `null` for any
   * other premise. The same deferral as `afterIssue`, for a plan not yet
   * published: the task that makes the fact true has no Issue number yet, only
   * its place in the tranche. A premise carries one prefix or none, so
   * `afterIssue` and `afterTask` are never both set.
   */
  afterTask: number | null
  /** The premise's own line, verbatim, so a refusal quotes what the Planner wrote. */
  line: string
}

/**
 * One premise line: `` `<path>` contains `<text>` ``, optionally prefixed
 * `after #<n>:` (a published Issue) or `after task <n>:` (a task of the
 * tranche), optionally bulleted. The text capture is greedy to the LAST
 * backtick on the line, so a literal containing backticks survives — the same
 * reason `doc-claim.ts` reads its value off the original line rather than a
 * masked one. The `#` form reads exactly as it always did; `task <n>` is a
 * different prefix, never a spelling of it.
 */
const ISSUE_PREMISE_LINE_RE =
  /^[-*]?[ \t]*(?:after[ \t]+(?:#(\d+)|task[ \t]+(\d+))[ \t]*:[ \t]*)?`([^`\n]+)`[ \t]+contains[ \t]+`(.+)`$/i

/**
 * Parses the optional `## Premises` section. An Issue without the heading has
 * no premises and parses clean — the section is never required on its own
 * (`checkBoundaryClaimsNeedPremise` is the one thing that can demand it, and
 * only for a Boundary that asserts something already exists).
 *
 * A heading with no well-formed line is an error, not an empty list: an empty
 * section reads as "checked, nothing to check" to every later reader, which is
 * exactly the silence the section exists to remove.
 */
export function parseIssuePremises(body: string): ParsedIssueSection<IssuePremise[]> {
  const section = topLevelSectionText(body, 'Premises')
  if (section === null) return { ok: true, value: [] }

  const errors: string[] = []
  const premises: IssuePremise[] = []

  for (const raw of section.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    const m = ISSUE_PREMISE_LINE_RE.exec(line)
    if (!m) {
      errors.push(
        `\`${line}\` is not a premise — write one premise per line as \`<path>\` contains \`<text>\`, optionally prefixed \`after #<n>:\` (or \`after task <n>:\` in a plan not yet published) when a task that has not merged yet is what makes it true.`
      )
      continue
    }
    const [, afterRaw, afterTaskRaw, path, text] = m
    if (!isValidCitedFilePath(path as string)) {
      errors.push(
        `\`${line}\` names \`${path}\`, which is not a repository-relative path inside the repository (absolute paths and \`..\` traversal are refused).`
      )
      continue
    }
    premises.push({
      path: path as string,
      text: text as string,
      afterIssue: afterRaw === undefined ? null : Number.parseInt(afterRaw, 10),
      afterTask: afterTaskRaw === undefined ? null : Number.parseInt(afterTaskRaw, 10),
      line
    })
  }

  if (errors.length === 0 && premises.length === 0) {
    errors.push(
      'the `## Premises` section carries no premise line — delete the heading, or write the premise the plan actually rests on.'
    )
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: premises }
}

/**
 * How a premise refusal addresses the Planner. Passed to `doc-claim.ts`'s
 * `evaluateClaimBindings` so the predicate — "does this file contain this
 * text" — has exactly one implementation across doc claims, brief premise
 * pins and this section; only the sentence the author reads back differs.
 */
const ISSUE_PREMISE_VOICE: ClaimVoice = {
  locate: (binding) => `premise ${binding.line}`,
  staleRemediation: () =>
    'Write the premise the code actually holds, or — when a task that has not merged yet is what makes it true — prefix it `after #<n>:` and declare `Depends-on` on that Issue. Never assert it in prose instead.'
}

/** A premise, as the shared claim evaluator consumes it. `line` is the premise's 1-based position in the section, which is how `ISSUE_PREMISE_VOICE` names it. */
function premiseBinding(premise: IssuePremise, index: number): ClaimBinding {
  return {
    file: '## Premises',
    line: index + 1,
    assertion: { kind: 'contains', path: premise.path, value: premise.text }
  }
}

/**
 * One message per premise in `premises` that `fileReader` does not bear out —
 * empty when every one holds. `index` is each premise's position in the whole
 * section, not in this list, so a refusal names the same premise number the
 * Planner counts down the section.
 *
 * The shared half of the plan-time gate (O1) and the dispatch gate (O3): the
 * two differ only in WHICH premises they hand over (plan time omits the
 * deferred ones, dispatch checks them all) and what they read from (the
 * checkout, then the default branch) — never in what the check itself means.
 */
export function checkPremisesHold(
  premises: ReadonlyArray<{ premise: IssuePremise; index: number }>,
  fileReader: (path: string) => string | null
): string[] {
  const bindings = premises.map(({ premise, index }) => premiseBinding(premise, index))
  return evaluateClaimBindings(bindings, fileReader, ISSUE_PREMISE_VOICE).map((f) => f.message)
}

/**
 * **O1 — every premise without an `after #<n>:` prefix holds right now.**
 * Evaluated against the checkout the Planner is cutting the Issue from,
 * through `doc-claim.ts`'s own evaluation (`evaluateClaimBindings`) rather
 * than a second matcher, so a premise and a doc claim can never disagree
 * about what "contains" means.
 *
 * `fileReader` returns `null` for a path that does not exist — injected, so
 * this module stays free of `fs` like the rest of the grammar.
 */
export function checkIssuePremises(body: string, fileReader: (path: string) => string | null): IssueSectionResult {
  const parsed = parseIssuePremises(body)
  if (!parsed.ok) {
    return { status: 'fail', errors: parsed.errors.map((e) => `issue-validation Premises: ${e}`) }
  }

  const dueNow = parsed.value
    .map((premise, index) => ({ premise, index }))
    .filter(({ premise }) => premise.afterIssue === null && premise.afterTask === null)

  const errors = checkPremisesHold(dueNow, fileReader).map((m) => `issue-validation Premises: ${m}`)
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * **O2 — an `after #<n>:` premise is a deferred fact, and a deferred fact
 * needs a declared edge.** Without one the Issue would dispatch before the
 * task that makes the premise true has merged, and the deferral would buy
 * nothing but a later failure. Matched on the Issue number's digits, so a
 * `Depends-on` written `#<n>` and one written `<n>` both satisfy it — the two
 * forms `parseRationaleDeps` already emits.
 */
export function checkPremiseDependencyDeclared(body: string, ownSlug?: string | null): IssueSectionResult {
  const parsed = parseIssuePremises(body)
  if (!parsed.ok) return { status: 'pass', errors: [] }

  const declared = new Set(
    parseRationaleDeps(body).dependsOn.map((edge) => (splitSlugQualifiedEdge(edge)?.bareId ?? edge).replace(/^#/, ''))
  )

  // `after task <n>:` is satisfied only by a task of this tranche — a bare
  // number, or the tranche's own slug before it when `ownSlug` is given:
  // `#<n>` names an Issue, and an Issue number is never a task number.
  const declaredTasks = new Set(
    parseRationaleDeps(body)
      .dependsOn.map((edge) => classifyEdge(edge, ownSlug))
      .flatMap((ref) => (ref?.kind === 'task' ? [ref.number] : []))
  )

  const errors = [
    ...parsed.value
      .filter((premise) => premise.afterIssue !== null && !declared.has(String(premise.afterIssue)))
      .map(
        (premise) =>
          `issue-validation Premises: \`${premise.line}\` defers to #${premise.afterIssue}, but the Dependency rationale declares no \`Depends-on\` on it — a premise another task has to make true is a dependency, not a note.`
      ),
    ...parsed.value
      .filter((premise) => premise.afterTask !== null && !declaredTasks.has(premise.afterTask))
      .map(
        (premise) =>
          `issue-validation Premises: \`${premise.line}\` defers to task ${premise.afterTask}, but the Dependency rationale declares no \`Depends-on: ${premise.afterTask}\` — a premise another task has to make true is a dependency, not a note.`
      )
  ]

  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * The words a Boundary uses when it asserts the current state of the code
 * rather than describing the task. Whole words only — `wiredness` is not a
 * claim, and `alreadyish` is not a word. Matched in the Boundary field alone:
 * checking every prose field for claims is a different, much larger rule
 * (`doc-claim.ts`'s marker discipline is the one that scales), and this one is
 * deliberately narrow to the field whose false claims cost the 20 hours.
 */
const BOUNDARY_EXISTING_STATE_RE = /\b(already|currently|wired)\b/i

/**
 * **O4 — a Boundary that says something already exists must pin it.** The
 * refusal is not "do not write this"; it is "write it as a premise too". A
 * Planner who genuinely looked has the pin to hand, and the pin is what makes
 * the next reader's trust cheap.
 *
 * `inlineSpans: 'keep'` is load-bearing, not tidiness. `stripCode`'s DEFAULT
 * mode blanks inline backtick spans, and a Boundary states this kind of claim
 * in exactly that shape — "the signal is `already wired`, inert" — so the
 * default would strip the trigger words out of the very sentence the gate
 * exists to catch and pass the Issue with no premise at all. Fenced and
 * indented blocks are still removed: a trigger word
 * inside a worked example is not a claim about this task's surface, which is
 * the one exemption this check does want.
 */
export function checkBoundaryClaimsNeedPremise(body: string): IssueSectionResult {
  const boundary = rationaleFieldText(stripCode(body, { inlineSpans: 'keep' }), 'Boundary')
  const trigger = BOUNDARY_EXISTING_STATE_RE.exec(boundary)
  if (!trigger) return { status: 'pass', errors: [] }

  // A malformed section is `checkIssuePremises`' finding, not this one's —
  // reporting "carries no `## Premises` section" about a section that plainly
  // exists would send the Planner looking for the wrong defect.
  const parsed = parseIssuePremises(body)
  if (!parsed.ok || parsed.value.length > 0) return { status: 'pass', errors: [] }

  return {
    status: 'fail',
    errors: [
      `issue-validation Premises: the Boundary says "${trigger[1]}" — it states something about the code as it stands — but the Issue carries no \`## Premises\` section. Add one premise per such claim, written \`<path>\` contains \`<text>\`, so the next reader checks it instead of trusting it.`
    ]
  }
}

/**
 * This repository's own historical brief-sections cutover — the first Issue
 * this tranche cut, from which the four judgment sections became mandatory.
 * Now the DEFAULT parameter value of `checkIssueBriefSections`, not the value
 * the gate reads: the cutover is `vinaya.config.json`'s optional
 * `gateCutovers.briefSectionsSinceIssue` (absent → `null` → gate from Issue 1,
 * O1), restated as this repo's own value (O2). Same shape as
 * `OBJECTIVES_SINCE_ISSUE`.
 */
export const BRIEF_SECTIONS_SINCE_ISSUE = 426

/**
 * This repository's own historical `## Documentation` cutover — one past that
 * requirement's own Issue (the highest Issue number in existence when it was
 * authored), so no open or historical Issue was invalidated by the new
 * requirement. Now the DEFAULT parameter value of `checkIssueBriefSections`'s
 * `sinceDocumentation`, not the value the gate reads: the cutover is
 * `vinaya.config.json`'s optional `gateCutovers.documentationSinceIssue`
 * (absent → `null` → gate from Issue 1, O1), restated as this repo's own value
 * (O2). Never grandfathered further back than this: unlike
 * `BRIEF_SECTIONS_SINCE_ISSUE`'s 426, there is no stock of Issues that already
 * carry a literal `## Documentation` heading by hand to preserve.
 */
export const DOCUMENTATION_SINCE_ISSUE = 626

/**
 * **The brief-sections gate.** A task Issue numbered at or above
 * `sinceBriefSections` must carry all four of `## Surface`, `## Parts`,
 * `## Test plan`, `## Stop conditions`, each well-formed per its own parser
 * above. Below the cutover, an Issue passes unconditionally.
 *
 * `sinceBriefSections`/`sinceDocumentation` are the resolved cutovers: a number
 * (grandfather Issues below it), or `null` for NO cutover — the gate then
 * applies to every Issue, from 1 (a repository that declares no `gateCutovers`,
 * O1). They default to this repo's historical constants only for a caller that
 * does not resolve config; every enforcement path passes the resolved values,
 * which are `null` when the key is absent. `issueNumber === null` is NOT
 * exempted — fail-closed, the same posture `checkIssueObjectives` takes.
 *
 * A fifth section, `## Documentation`, is folded into this same gate rather
 * than a new builtin — it is graded on its own, later cutover
 * (`sinceDocumentation`), since no pre-existing Issue ever carried it and
 * requiring it retroactively on a `task_issue_edit` would refuse a body no author
 * had reason to write that way.
 */
export function checkIssueBriefSections(
  body: string,
  issueNumber: number | null,
  sinceBriefSections: number | null = BRIEF_SECTIONS_SINCE_ISSUE,
  sinceDocumentation: number | null = DOCUMENTATION_SINCE_ISSUE,
  options: { light?: boolean } = {}
): IssueSectionResult {
  if (options.light === true) {
    // A light vibe record carries its Surface and one to three objectives; Parts, Test plan, Stop conditions and Documentation are not asked of it.
    // The limit of three holds while the record has no Issue number yet: an update of a published record may
    // add outcome sentences past it.
    const lightErrors: string[] = []
    const lightSurface = parseIssueSurface(body)
    if (!lightSurface.ok) lightErrors.push(...lightSurface.errors.map((e) => `issue-validation Surface: ${e}`))
    const lightObjectives = objectivesOf(body)
    if (issueNumber === null && lightObjectives.ok && lightObjectives.objectives.length > MAX_LIGHT_OBJECTIVES) {
      lightErrors.push(
        `issue-validation objectives: a light vibe Issue carries one to ${MAX_LIGHT_OBJECTIVES} objectives, found ${lightObjectives.objectives.length}.`
      )
    }
    return { status: lightErrors.length > 0 ? 'fail' : 'pass', errors: lightErrors }
  }
  if (sinceBriefSections !== null && issueNumber !== null && issueNumber < sinceBriefSections) {
    return { status: 'pass', errors: [] }
  }

  const errors: string[] = []
  const surface = parseIssueSurface(body)
  if (!surface.ok) errors.push(...surface.errors.map((e) => `issue-validation Surface: ${e}`))
  const parts = parseIssueParts(body)
  if (!parts.ok) errors.push(...parts.errors.map((e) => `issue-validation Parts: ${e}`))
  const testPlan = parseIssueTestPlan(body)
  if (!testPlan.ok) errors.push(...testPlan.errors.map((e) => `issue-validation Test plan: ${e}`))
  const stopConditions = parseIssueStopConditions(body)
  if (!stopConditions.ok) errors.push(...stopConditions.errors.map((e) => `issue-validation Stop conditions: ${e}`))

  if (sinceDocumentation === null || issueNumber === null || issueNumber >= sinceDocumentation) {
    const documentation = parseIssueDocumentation(body)
    if (!documentation.ok) errors.push(...documentation.errors.map((e) => `issue-validation Documentation: ${e}`))
    else errors.push(...checkDocumentationCitesObjective(body).errors)
  }

  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/** The most objectives a light vibe record carries. */
export const MAX_LIGHT_OBJECTIVES = 3

/**
 * true for the one label set that takes the light path: the vibe label with no
 * tranche label. Every gate and the brief render read the light subset from this
 * single answer, so a tranche task never reaches it however it is labeled.
 */
export function isVibeSingleIssue(labels: string[]): boolean {
  return hasLabel('vibe', labels) && !hasLabel('tranche', labels)
}

/** true when any label marks this as a task Issue (the rationale contract applies). */
export function isTaskIssueLabelSet(labels: string[]): boolean {
  return hasLabel('tranche', labels)
}

/** The literal `## Objectives` heading — independent of whether the section that follows it actually parses (a malformed one is still evidence of task-shape, and is `checkIssueObjectives`'s own concern, not this detector's). */
const OBJECTIVES_HEADING_RE = /^##[ \t]*Objectives[ \t]*$/im

/**
 * **O1 — is this body task-Issue-shaped at all?** The
 * Issue create and edit gates (`forge-write.ts`'s `collectTaskIssueErrors`, behind
 * the `task_issue_create`/`task_issue_edit` commands) widen brief-schema
 * validation with this beyond `isTaskIssueLabelSet`: a body that carries the
 * Planner's judgment sections but no `vinaya/tranche:*` label — a backlog
 * Issue — would otherwise read, to every check gated behind
 * `isTaskIssueLabelSet` alone, as "not a task Issue" and sail through
 * unvalidated.
 *
 * Two signals, either sufficient: a real `## Objectives` heading, or any ONE
 * of the eight Planner's-rationale fields (`hasRationaleField` — the same
 * tolerant bold-inline-or-heading detector `checkIssueRationale` itself
 * checks all eight with). Reusing that detector, rather than a third
 * "does this look like a rationale section" heuristic, is deliberate: a body
 * this function calls task-shaped is, by construction, exactly the set of
 * bodies `checkIssueRationale` would go on to grade — a real Issue can carry
 * its rationale under a heading `checkIssueRationale` never requires to be
 * literally "## Planner's rationale" (`apps/cli/tests/fixtures/forge/issue-valid.md`
 * uses "## Task Issue — Planner rationale"), so gating on that literal
 * heading text alone under-detects.
 */
export function isTaskIssueBodyShaped(body: string): boolean {
  const text = stripCode(body)
  if (OBJECTIVES_HEADING_RE.test(text)) return true
  return RATIONALE_FIELDS.some((f) => hasRationaleField(text, f.pattern))
}

/**
 * task 17, O2 — the Milestone-attach rule's validating half. The auto-attach
 * ACTION (`resolveMilestoneAttachOutcome`/`resolveMilestoneTitleForCreate` in
 * `forge-write.ts`) mutates argv best-effort; this is the check that proves
 * the attach actually landed — a task Issue's live Milestone must equal the
 * target its tranche label resolves to, once that target is known at all.
 * Dormant (`pass`) whenever the caller could not resolve one side or the
 * other — a Milestone this process cannot determine has no known target to
 * compare against, the same seam-is-dormant-when-absent posture
 * `forge-write.ts` already uses for `docOwnersContent`/`sharedPackages`.
 */
export function checkMilestoneAttach(
  labels: string[],
  currentMilestoneTitle: string | null,
  resolvedMilestoneTitle: string | null
): IssueSectionResult {
  if (!isTaskIssueLabelSet(labels)) return { status: 'pass', errors: [] }
  if (resolvedMilestoneTitle === null) return { status: 'pass', errors: [] }
  if (currentMilestoneTitle === resolvedMilestoneTitle) return { status: 'pass', errors: [] }
  return {
    status: 'fail',
    errors: [
      `issue-validation milestone attach: this task Issue's tranche label resolves to Milestone "${resolvedMilestoneTitle}", but its live Milestone is ${currentMilestoneTitle === null ? 'unset' : `"${currentMilestoneTitle}"`} — attach it to "${resolvedMilestoneTitle}".`
    ]
  }
}

/** Every `vinaya/type:*` label id, in `labels.ts` order — the source of truth this check reads, never a second list. */
const TYPE_LABEL_IDS = LABELS.filter((l) => l.category === 'type').map((l) => l.id)

/**
 * **The task-type axis.** A task Issue must carry exactly one `vinaya/type:*`
 * label — the same commit-type vocabulary `developer.md`'s commit conventions
 * declare, applied to the Issue instead of the commit. Zero means the task
 * was never classified; two or more means two classifications compete and
 * nothing downstream can pick between them.
 *
 * Non-task Issues (no tranche label) pass trivially, the same way every
 * sibling content check treats them — the rationale contract, and everything
 * built on it, applies to task Issues only.
 *
 * **Caller must invoke this at Issue CREATION only, never on `edit`.** The
 * label is mandatory forward from this axis's own merge, not retroactively —
 * a task Issue cut before the merge legitimately carries none, and
 * `open-issue.ts` is the only sanctioned edit path for ANY Issue body, so
 * calling this on every edit would refuse an unrelated edit (a typo fix, a
 * dependency bump) to any pre-existing Issue for lacking a label nothing
 * ever asked it to carry — a forced backfill through the back door. This
 * function itself is pure and stateless (it cannot see create vs. edit); the
 * gating lives in the caller (`open-issue.ts`'s `isEdit` branch).
 */
export function checkIssueType(_body: string, labels: string[]): IssueSectionResult {
  if (!isTaskIssueLabelSet(labels)) return { status: 'pass', errors: [] }
  const present = TYPE_LABEL_IDS.filter((id) => labels.includes(id))
  if (present.length === 1) return { status: 'pass', errors: [] }
  const found = present.length === 0 ? 'none of them' : `${present.length} of them (${present.join(', ')})`
  return {
    status: 'fail',
    errors: [
      `issue-validation task type: a task Issue must carry exactly one \`vinaya/type:*\` label, and this one carries ${found}. Valid ids: ${TYPE_LABEL_IDS.join(', ')}.`
    ]
  }
}

// ---------------------------------------------------------------------------
// Content checks (A/B/D block, C warns)
//
// `checkIssueRationale` above checks the eight fields are PRESENT and
// well-formed. It never checks what they SAY against the surface the task
// touches — and three real task Issues passed
// it while being wrong in three distinct ways: a `packages/ui` edit declared
// `Project: vinaya` only (blast radius under-declared, so the review fans out
// through one product's lens instead of every consumer's); a `## References`
// block copied brief-time content into the Issue, where it goes stale before
// work starts; and nothing forced the rationale to name the docs/skills it
// touches, because no other check observes what the Planner read before a forge
// write. The checks below are those three failures turned into
// deterministic functions on the surface they happened on.
//
// EVERY ONE OF THEM READS BLOCK-STRIPPED TEXT, via the single exported
// `stripCode` — never a second regex. A rationale that quotes
// `## References`, `Premise:`, or a `packages/ui` path inside a **fence** is
// documenting, not leaking, and must not trip anything; GitHub's own parsers
// ignore code the same way.
//
// They differ on **inline spans**, and the split is not cosmetic:
//
//   - B looks for brief-shaped *headings*, which never live in a span, so it
//     takes the full default strip.
//   - A/C/D look for *paths*, and prose writes paths in backticks by
//     convention — a real task declares its own surface as "edits `packages/ui`". Run
//     span-blind, A matches nothing on the very Issues it was built from and
//     ships as a gate that always passes, which is worse than no gate. So they
//     read `PATH_TEXT`: fences and indented blocks gone, spans intact.
//
// Accepted cost: brief content that leaks *entirely inside* a fence is
// invisible to B. Same trade every code-aware gate here makes; the alternative
// is the fence-blind false-positive machine a real fix removed.
// ---------------------------------------------------------------------------

/**
 * Block-stripped, span-preserving body text — the reading every path-shaped
 * check uses. See the note above for why paths cannot be scanned span-blind.
 */
const PATH_TEXT = (body: string): string => stripCode(body, { inlineSpans: 'keep' })

/** A registry row reduced to what the blast-radius check needs — `parseRegistry` output is assignable. */
export type ProjectPath = { name: string; path: string }

/**
 * A C0 or C1 control character — `ESC` (and therefore every ANSI/OSC terminal
 * escape), `BEL`, and the rest.
 *
 * Tested by code point rather than by a character-class regex on purpose: a
 * regex spelling this range is itself a lint violation
 * (`noControlCharactersInRegex`), and the rule is right — the readable way to
 * say "control character" is to name the code points.
 */
function isControlCodePoint(codePoint: number): boolean {
  return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)
}

/**
 * Characters that change how the rest of a line *renders* without printing
 * anything themselves — the Trojan-Source class.
 *
 * Stripping C0/C1 closes ANSI and OSC, but it is not the whole of "a hostile
 * value cannot repaint or hide the failure being reported": a bidi override
 * (U+202E) reverses the rendered name in the operator's terminal, and a
 * zero-width character (U+200B) splits a name so it reads as a registered one.
 * Same untrusted sources, same goal, so they are dropped by the same pass.
 *
 *   U+200B–200F  zero width space/joiners, LRM/RLM
 *   U+202A–202E  bidi embedding and override
 *   U+2066–2069  bidi isolates
 *   U+FEFF       byte-order mark used as a zero-width no-break space
 */
function isDisplayControlCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x200b && codePoint <= 0x200f) ||
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2066 && codePoint <= 0x2069) ||
    codePoint === 0xfeff
  )
}

/**
 * How many residue values one error message will name before summarising the
 * rest. `field.unparsed` is one entry per comma-separated segment, so a single
 * body of repeated `%,` pairs yields tens of thousands of them; uncapped they
 * render into one enormous string that lands in `CheckFailure.reason` and in a
 * blocking gate's `--json` output. Naming the first few is what an author needs
 * to find the line; the count carries the rest.
 */
const MESSAGE_VALUE_COUNT_MAX = 5

/** Renders a residue list for an error message: the first few values, then a count. */
function residueForMessage(values: string[]): string {
  const shown = values.slice(0, MESSAGE_VALUE_COUNT_MAX).map((v) => `\`${forMessage(v)}\``)
  const rest = values.length - shown.length
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ')
}

/** How much of one untrusted value an error message will carry before eliding. */
const MESSAGE_VALUE_MAX = 64

/**
 * Renders an untrusted string into an error message.
 *
 * **Neither side of this gate's message is validated at its source.** Registered
 * names come from `parseRegistry`, which by design "is forgiving" and applies no
 * shape check at all — a name is whatever text sat in a markdown table cell. The
 * declared side is a task Issue's body. Vinaya ships inside the published
 * `@attalabs/vinaya` tarball and runs against *guest* repos, so both are attacker-
 * reachable: a hostile `.vinaya/projects.md` row (or Issue body) carrying `ESC`
 * renders ANSI/OSC sequences straight through a Vinaya error into the operator's
 * terminal, where they can repaint or hide the very failure being reported.
 *
 * Sanitising here rather than at `parseRegistry` is deliberate: the registry's
 * tolerance is load-bearing (a typo'd row must not crash the Brain), and a name that
 * is merely *odd* must still resolve for exact-match purposes. The constraint
 * belongs where the value crosses into a rendered message, which is here.
 *
 * Strips control characters, collapses whitespace to single spaces (so a value
 * cannot span lines and forge a second error line), and elides past
 * `MESSAGE_VALUE_MAX`. Everything a well-formed project name is made of survives
 * untouched — this is sanitation, not redaction.
 */
function forMessage(value: string): string {
  // Whitespace collapses FIRST, so a newline or tab becomes a space rather than
  // vanishing and welding two words together — and a multi-line value cannot
  // forge what looks like a second error line.
  const kept: string[] = []
  for (const ch of value.replace(/\s+/g, ' ')) {
    const codePoint = ch.codePointAt(0) ?? 0
    if (isControlCodePoint(codePoint) || isDisplayControlCodePoint(codePoint)) continue
    kept.push(ch)
  }
  // Elide by CODE POINT, not by UTF-16 index. `slice` on a string counts code
  // units, so a cut landing inside an astral character emits a lone surrogate —
  // a malformed string, from the function whose job is to make this value safe.
  const cleaned = kept.join('').trim()
  if (cleaned.length === 0) return '(unprintable)'
  const points = Array.from(cleaned)
  return points.length > MESSAGE_VALUE_MAX ? `${points.slice(0, MESSAGE_VALUE_MAX).join('')}…` : cleaned
}

/**
 * The projects a task Issue declares — its body's `**Project:**` field, and
 * only that. Project is a **field, not a label** (doctrine): a real migration dropped the
 * `project:*` labels outright, and the forge-state `list-tasks.ts`
 * derives a task's project from the same field, so the two agree by
 * construction. `labels` stays in the signature because callers pass it and
 * the applicability question (`isTaskIssueLabelSet`) is label-shaped.
 */
export function declaredProjects(body: string, _labels: string[]): string[] {
  const field = /(?:\*\*)?Project(?:\(s\))?(?:\*\*)?\s*:\s*(?:\*\*)?\s*([^\n]+)/i.exec(PATH_TEXT(body))
  const fromBody = (field?.[1] ?? '')
    .split(/[,/]/)
    // Trim the markup and sentence punctuation a field value carries in prose —
    // the value is routinely written as "`Project: vinaya`." (backticked, with
    // the sentence's full stop inside the span, which `PATH_TEXT` preserves).
    .map((s) => s.replace(/\*\*/g, '').replace(/[`.;]/g, '').trim())
    // The field's value may trail into prose ("vinaya. **BUT edits …**"); keep
    // the bare-name shapes a registry row can actually carry.
    .filter((s) => /^[a-z0-9][a-z0-9-]*$/i.test(s))
  return [...new Set(fromBody.filter((s) => s.length > 0))]
}

/**
 * **Every declared project resolves against the registry.** `planner.md` states
 * this as a hard gate — *"Unregistered project or a `Project:` that doesn't
 * resolve against `projects.md` → refuse"* — and until this function nothing
 * mechanized it. Found live on 2026-08-12 on a draft plan declaring
 * `Project: core, types, vinaya`; `types` has no registry row and
 * the plan passed every gate.
 *
 * `.vinaya/projects.md` is the sole authority for valid names ("A `Project:`
 * value is valid iff every name in it is a row above"), so this check only asks
 * membership — never whether the *right* projects were chosen, which stays a
 * review judgment like the rest of this module.
 *
 * **It calls `projectsFromBody` — the same function, not a matching regex.**
 * The forge-state `list-tasks.ts` is the repo's authority for what a
 * task's project *is*: it is what fills `Task.projects`, and therefore what
 * drives the board, dispatch, and doc fan-out. A gate that decides a project is
 * unregistered must be reading the identical name the derivation resolved, or
 * the two can disagree about what the task even declares — so this shares the
 * parser by construction rather than by agreement. That is the same discipline
 * `parseRationaleDeps`/`SECTION_HEADER` already enforce for dependency edges,
 * and the import direction is the existing one (the process tools import the forge-state
 * modules, as in `archive-task.ts`); nothing new is layered.
 *
 * **Never parse the `Project(s) + blast radius` prose heading here.** That
 * heading is narrative that happens to mention project names alongside file
 * paths; `PROJECT_FIELD` excludes it deliberately ("nothing there puts a `:`
 * straight after the name"). Reading it makes the gate blind to the real
 * declaration and invents projects out of the paths sharing the line. Equally,
 * do not add a second regex that "also handles" the footer field — two parsers
 * that agree today is exactly how the gate and the derivation drift apart.
 *
 * Matching is **exact, case-sensitive**. Every downstream consumer of a
 * project name compares it literally — `verify-dispatch`'s
 * `t.projects.includes(project)`, the board link, the doc fan-out — so
 * case-folding here would pass `Project: Vinaya` while the whole rest of the
 * system resolves it to nothing. Refusing it is the honest answer; the message
 * names the row it differs from only in case, so the fix is obvious.
 *
 * A body with no `**Project:**` line **passes**. Whether the field exists is
 * already `checkIssueRationale`'s job (`Project(s) + blast radius` is one of the
 * eight required fields); duplicating it here would put one failure behind two
 * gates with two different messages. This check answers only "do the declared
 * names resolve".
 *
 * **A declared value that resolves to no name FAILS** — the distinction the
 * parser's old bare `string[]` could not express. Every value used to be filtered
 * through the slug shape and dropped without trace, so `**Project:** notaproject.`
 * (trailing full stop) and a fully backticked or bolded value each arrived here as
 * an empty list, identical to a body that declares nothing. The gate cannot refuse
 * a name it never receives, so it passed **vacuously** on exactly the bodies it
 * exists to catch. `projectFieldFromBody` now separates "no field" (still a pass)
 * from "a field present that resolves to nothing" (a fail, naming the residue when
 * there is one and calling the field empty when there is not) and from "a field
 * this reader could not see" (an unterminated fence — also a fail, see above).
 *
 * **What the corpus does and does not say.** Measured across every task Issue
 * in this repo's forge: zero carry any of those shapes, so this closed a
 * fail-open without turning a single live body red. That is a statement about
 * bodies that exist, not a proof that none can slip past — a constructed body
 * can carry a shape the live corpus happens not to.
 *
 * **A `Project:` line inside CODE — a balanced fence, or a ≥4-column-indented
 * block after a blank line — is an example, not a declaration, and is not
 * read**, by the same rule `stripCode` already applies to every other
 * code-aware gate in this file. This is deliberate, not a gap: it matches how
 * the forge itself renders the line, so refusing to read it is refusing to read
 * what GitHub also treats as code. Only an UNTERMINATED fence differs — it has
 * no natural end, so `stripCode` blanks everything after it including the
 * body's foot, and that swallowed region fails closed rather than reading as
 * absent (see `hasUnterminatedFence` above). An indented block has no
 * equivalent unterminated state — it always ends, either at a dedent or at the
 * body's own end — so it stays a pass like any other example; pinned by test
 * (`list-tasks.test.ts`) so the difference is a recorded decision, not a silent
 * surprise.
 *
 * A known remaining gap of a DIFFERENT class, out of scope here because it is
 * the field's grammar rather than its code-blindness: a `Project:` line inside
 * an HTML comment still outranks the real declaration, since a comment is not
 * code and `stripCode` correctly leaves it.
 *
 * **What reaches the message is constrained** (`forMessage`). Both the declared
 * value and the registered names are untrusted — `parseRegistry` validates
 * nothing, and Vinaya runs against guest repos — so neither is rendered raw.
 *
 * Dormant when `registeredNames` is empty (no `.vinaya/projects.md` on disk) —
 * the same seam-is-dormant-when-absent shape `checkBlastRadiusScope` and
 * `doc-owners` use. A single-project repo has no registry by design, and a
 * check with no source of truth must not invent one. Both bin callers warn when
 * they hand over an empty registry, so the dormancy is never silent.
 */
export function checkProjectsRegistered(
  body: string,
  _labels: string[],
  registeredNames: string[]
): IssueSectionResult {
  if (registeredNames.length === 0) return { status: 'pass', errors: [] }
  const field = projectFieldFromBody(body)
  if (!field.declared) return { status: 'pass', errors: [] }
  const known = new Set(registeredNames.map((n) => n.trim()))
  const registeredList = [...registeredNames].map(forMessage).join(', ')
  const errors: string[] = []

  // An unterminated fence ran to end of body and swallowed the region the field
  // lives in, so the value below is what the RAW body says and cannot be trusted
  // — inside a swallowed region a quoted example and a real declaration are
  // indistinguishable. Fail closed and point at the malformed fence: accusing
  // the name of not being a project would be wrong (it may be a perfectly good
  // registered one) and would send the author to fix the wrong line.
  if (field.unreadable) {
    return {
      status: 'fail',
      errors: [
        `issue-validation project registry: the body has an unterminated code fence, so its \`**Project:**\` field could not be read reliably — the fence runs to end of body (CommonMark, and how the forge renders it), swallowing everything after it including the foot field where the declaration lives by convention. Read from the raw body the field says ${residueForMessage(field.unparsed) || '(nothing)'}, but a line inside a swallowed region may be a quoted example rather than a real declaration, so this gate refuses rather than guessing which. Balance the fences — every opening run of backticks or tildes needs a closing run at least as long — and the field reads normally.`
      ]
    }
  }

  const unregistered = field.names.filter((p) => !known.has(p))
  if (unregistered.length > 0) {
    // A name differing from a real row only in case is the likeliest typo, and the
    // least obvious from the registered list alone — call it out by name.
    const caseHints = unregistered
      .map((p) => {
        const row = [...known].find((k) => k.toLowerCase() === p.toLowerCase())
        return row ? `\`${forMessage(p)}\` differs from the registered \`${forMessage(row)}\` only in case` : null
      })
      .filter((h): h is string => h !== null)
    errors.push(
      `issue-validation project registry: the \`**Project:**\` field declares ${unregistered.map(forMessage).join(', ')} — no such row in \`.vinaya/projects.md\`, which is the authority for valid project names (registered: ${registeredList}). Fix the name, or register the project with \`vinaya init product <name> --path <folder>\` first; an unregistered project has no specs to read and no per-project state to update.${caseHints.length > 0 ? ` Note: ${caseHints.join('; ')} — project names are matched exactly, because every downstream consumer compares them literally.` : ''} This reads the same field \`projectsFromBody\` derives the task's project from, so a name here that is not a row is a task that resolves to a project that does not exist.`
    )
  }

  // The fail-open this check was blind to. A value the parser cannot turn into a
  // name never reached the loop above, so the gate had nothing to refuse and
  // passed — on a body that declares a project as loudly as any other. Silence
  // here is indistinguishable from "this task declares no project", and the two
  // mean opposite things: one is a deliberate omission, the other is a
  // declaration nothing in the system can resolve.
  //
  // Keyed on "declared and resolved to NOTHING", not on the residue: an empty
  // `**Project:**` line yields no name and no residue either, and is the same
  // vacuous pass one shape further along. The residue is named when there is
  // one, because it is the whole of the fix — but its absence is not a pass.
  if (field.names.length === 0) {
    const residue = field.unparsed.length > 0 ? ` — ${residueForMessage(field.unparsed)}` : ' — the field is empty'
    errors.push(
      `issue-validation project registry: the \`**Project:**\` field is present but resolves to no project name${residue} (registered: ${registeredList}). A project name is a slug (\`[a-z0-9][a-z0-9-]*\`, matched exactly); prose, a parenthetical, or a sentence in this field resolves to no project at all, and this gate cannot check a name it never receives — which is how a declaration like this used to pass. Write the registered name on its own, or register the project with \`vinaya init product <name> --path <folder>\` first. If the task genuinely touches no registered project, omit the field rather than explaining its absence inside it — \`checkIssueRationale\` already requires the \`Project(s) + blast radius\` narrative field for that.`
    )
  } else if (field.unparsed.length > 0) {
    errors.push(
      `issue-validation project registry: the \`**Project:**\` field declares a value that is not a project name — ${residueForMessage(field.unparsed)} (registered: ${registeredList}). The rest of the field parsed, so this is a name the gate silently could not check rather than a field it could not read at all. A project name is a slug (\`[a-z0-9][a-z0-9-]*\`, matched exactly); write it on its own, or drop it if it names no project.`
    )
  }

  return errors.length > 0 ? { status: 'fail', errors } : { status: 'pass', errors: [] }
}

/**
 * Does the text name a path that puts this task **inside** the collision
 * domain `path`? Matches the domain as a whole path token — `packages/ui` hits
 * `packages/ui/topbar/index.tsx` and a bare `packages/ui`, never
 * `packages/ui-next`.
 *
 * **A cited document is not a touched domain.** Every rationale points at docs
 * for provenance — "the registry row in `.vinaya/projects.md`",
 * "per `packages/ui/README.md`" — and counting those as edits fails correct
 * plans wholesale (it fired on three real tasks for a projects.md
 * citation none of them edits). So an occurrence whose full path token ends in
 * a doc extension does not count; a bare domain reference, or any non-doc path
 * under it, does. Citing `packages/ui/README.md` *and* editing
 * `packages/ui/topbar/index.tsx` still counts — the check looks for any one
 * qualifying occurrence, not the first.
 */
const DOC_EXTENSION_RE = /\.(?:md|mdx|txt)$/i

function namesPath(text: string, path: string): boolean {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const occurrences = new RegExp(`(?:^|[^\\w./-])(${escaped}(?:/[\\w.@-]+)*)(?![\\w-])`, 'gm')
  for (const m of text.matchAll(occurrences)) {
    if (!DOC_EXTENSION_RE.test(m[1] as string)) return true
  }
  return false
}

/** An explicit, deliberate acknowledgment that the task's reach crosses products. */
const BLAST_RADIUS_ACK_RE = /(?:\*\*)?blast-radius-ack(?:\*\*)?\s*[:—–-]/i

/**
 * **A — blast radius under-declared.** If the rationale names a path under a
 * collision domain that none of the declared projects owns, the task reaches
 * further than its `Project:` set admits. `projects.md` makes that set the
 * review fan-out ("more projects = more review lenses = proportionally more
 * rigor"), so a shared-primitive change carrying one product's label is
 * reviewed through one lens and under-governs the regression its own prose
 * usually admits in the same breath (a real task: "**BUT edits `packages/ui`** … any
 * topbar change is seen by every product").
 *
 * Two ways to satisfy it, both deliberate: list the other consumers in the
 * project field (the fan-out actually widens), or write a `blast-radius-ack:`
 * line (the reach is acknowledged and the Planner has decided one lens is
 * enough). Silence is the only failure.
 *
 * **The multi-project bypass counts registry-validated names only.** A name
 * with no row in `.vinaya/projects.md` resolves to no specs, no state and no
 * reviewer, so it widens nothing — counting it lets a fictional name buy the
 * benefit of the doubt this bypass exists to give real ones. Found live on a
 * draft plan declaring three projects, one of which had no registry row: it
 * cleared the bypass, and the check never ran on a genuinely shared edit.
 * `checkProjectsRegistered` refuses that name in its own right; this function
 * merely declines to be fooled by it, so the two stay independent.
 *
 * **Ownership, not mere listing.** A domain that IS a declared project's own
 * registered path is owned by it — `Project: core` editing
 * `packages/core` declares its blast radius exactly, and must not be
 * failed. Without this, the check would block the legitimately single-project
 * shared edit, which is a gate that blocks valid work.
 *
 * **The declared set is read through `projectsFromBody`** — the same parser
 * `checkProjectsRegistered` and the forge-state `list-tasks.ts` use,
 * shared by construction rather than by agreement. It reads the line-anchored
 * project field and only that. The previous body-wide read took the first
 * field-shaped token *anywhere* in the body, which is routinely prose in Sizing
 * or Boundary rather than the declaration: prose carries file paths, and a path
 * fragment parses as an invented project name (a real blast-radius line
 * yielded a project called `src`). Two parsers for one field is how the gate and
 * the derivation come to disagree about what a task even declares — so do not
 * add a second regex here, nor a pre-clean step that makes one "usually" agree.
 *
 * Dormant when `sharedPackages` is empty. As of `open-issue.ts`'s
 * `readSharedPackages`, that only happens on a repo with no `packages/*`
 * workspace member, none of the built-in cross-cutting defaults present, and
 * no `vinaya.config.json` `blastRadius.extraDomains` — a genuinely edge-case
 * repo, not the common "adopter never wrote the file" case this dormancy
 * used to hide. This function itself stays source-blind —
 * it takes the resolved list, never reads disk — the same
 * seam-is-dormant-when-absent shape `doc-owners` uses. The check cannot be
 * deterministic without its source of truth, and inventing one inline is worse
 * than not running.
 *
 * **O4 — above the brief-sections cutover, this decides from `## Surface`
 * alone.** A task Issue's own `Boundary`/`Project(s) + blast radius` prose
 * can name a shared package precisely IN ORDER TO EXCLUDE it ("does not
 * touch `packages/ui`") — a negation the text scan below cannot tell apart
 * from a real touch-claim, and a heuristic in a blocking gate is wrong in
 * both directions. `## Surface`'s `in:` glob list is parsed structure with
 * no negation to misread: at or above the brief-sections cutover, where
 * every task Issue carries one, a shared domain is "named" iff a declared
 * `in:` glob covers it (`globCoversPath`) — never by scanning prose for the
 * domain's name. Below the cutover, an Issue legitimately carries no
 * `## Surface` at all, so the original prose scan is unchanged. The cutover is
 * the resolved `sinceBriefSections` (`gateCutovers.briefSectionsSinceIssue`,
 * an absent key → `null` → NO cutover, so `## Surface` decides from Issue 1,
 * O1); it defaults to `BRIEF_SECTIONS_SINCE_ISSUE` only for a caller that does
 * not resolve config.
 * `issueNumber` follows the same posture as every other cutover-gated rule
 * here: `null` (not yet known, e.g. `task_issue_create`) is treated as newer than
 * every cutover, so a new Issue's `## Surface` is judged at creation exactly
 * as it is on `task_issue_edit` and at dispatch. Only a number below the cutover
 * keeps the prose scan.
 */
export function checkBlastRadiusScope(
  body: string,
  _labels: string[],
  sharedPackages: string[],
  projectPaths: ProjectPath[],
  issueNumber: number | null = null,
  sinceBriefSections: number | null = BRIEF_SECTIONS_SINCE_ISSUE
): IssueSectionResult {
  if (sharedPackages.length === 0) return { status: 'pass', errors: [] }
  const decideFromSurface = issueNumber === null || sinceBriefSections === null || issueNumber >= sinceBriefSections
  let named: string[]
  if (decideFromSurface) {
    const surface = parseIssueSurface(body)
    const surfaceIn = surface.ok ? surface.value.in : []
    named = sharedPackages.filter((d) => surfaceIn.some((glob) => globCoversPath(glob, d)))
  } else {
    // Scoped to the two fields that declare the task's OWN surface. Scanning
    // the whole body fails correct plans in bulk: a rationale names packages
    // for many reasons that are not edits — a dependency it imports unchanged
    // (real tasks name `packages/core` because Vinaya's CLI imports it), a
    // trap to avoid, an Origin note. A full-body scan flagged 46 of 166
    // historical task Issues, nearly all of them correctly-scoped work.
    // Boundary and Project(s) + blast radius are where a task states what it
    // touches, so that is where a touch-claim is load-bearing enough to
    // block on.
    const text = [
      rationaleFieldText(PATH_TEXT(body), 'Boundary'),
      rationaleFieldText(PATH_TEXT(body), 'Project\\(s\\)|Project(?:s)?\\s*\\+|blast radius')
    ].join('\n')
    named = sharedPackages.filter((d) => namesPath(text, d))
  }
  if (named.length === 0) return { status: 'pass', errors: [] }

  // Registry-validated, not merely declared. The bypass below widens the review
  // fan-out on the Planner's word that a second project reviews the change — a
  // name with no row in `.vinaya/projects.md` buys no lens, so it cannot buy the
  // bypass either. Found live on a draft plan declaring three names, one of them
  // fictional: it cleared the bypass and this check never ran.
  const registered = new Set(projectPaths.map((p) => p.name.trim()))
  const declared = projectsFromBody(body)
  const projects = declared.filter((p) => registered.has(p))
  const ownedPaths = projectPaths.filter((p) => projects.includes(p.name)).map((p) => p.path.replace(/\/+$/, ''))
  const unowned = named.filter((d) => !ownedPaths.some((owned) => d === owned || d.startsWith(`${owned}/`)))
  if (unowned.length === 0) return { status: 'pass', errors: [] }
  if (projects.length > 1) return { status: 'pass', errors: [] }
  // The ack is looked for in the WHOLE body, not the scoped surface fields — it
  // is a deliberate statement about the task, and a Planner may reasonably put
  // it under Stop-and-escalate or Traps rather than inside Boundary.
  if (BLAST_RADIUS_ACK_RE.test(PATH_TEXT(body))) return { status: 'pass', errors: [] }

  // Name the dropped names. Without this the message reads "a single project"
  // at an author looking at three, and the real fix (register the name, or use
  // the registered one) is invisible from here.
  const unregistered = declared.filter((p) => !registered.has(p))
  return {
    status: 'fail',
    errors: [
      `issue-validation blast radius: the rationale names ${unowned.join(', ')} — a shared collision domain no declared project (${projects.join(', ') || 'none'}) owns — but declares a single registered project and no \`blast-radius-ack:\` line.${unregistered.length > 0 ? ` Not counted: ${unregistered.join(', ')} — no row in \`.vinaya/projects.md\`, so it adds no review lens.` : ''} Project(s) drives the review fan-out (.vinaya/projects.md); list every consumer in the blast radius, or add \`blast-radius-ack: <why one lens is enough>\`.`
    ]
  }
}

/**
 * Headings/fields that belong to a **brief**, never to an Issue. Brief-authoring
 * is explicit that a brief is never put in the task's forge Issue — it would go
 * stale before work starts, and then two artifacts disagree about the same task
 * with nothing to arbitrate them.
 */
const BRIEF_MARKERS: Array<{ name: string; pattern: RegExp }> = [
  { name: '## References', pattern: /(?:^#{1,6}\s*|\*\*)\s*References\b/im },
  { name: 'Technical surface map', pattern: /(?:^#{1,6}\s*|\*\*)\s*Technical surface map\b/im },
  { name: 'Premise', pattern: /(?:^#{1,6}\s*|\*\*)\s*Premise(?:\*\*)?\s*[:—–]/im },
  { name: 'Step 0', pattern: /(?:^#{1,6}\s*|\*\*)\s*Step 0\b/im },
  // Heading form removed: `## Test plan` is
  // now an Issue-native section since `BRIEF_SECTIONS_SINCE_ISSUE`, parsed by
  // `parseIssueTestPlan` above — a heading is not a marker any more. The bold
  // inline form (`**Test Plan:** …`) is unaffected and still catches a brief's
  // own Test Plan field pasted verbatim into an Issue.
  { name: 'Test Plan', pattern: /\*\*\s*Test Plan\b/im }
]

/**
 * **B — brief content in the Issue.** Fails when the code-stripped body carries
 * a brief-shaped heading. The Issue is the Planner's durable rationale; the
 * brief is the Planner's just-in-time execution context, dispatched against
 * the surface as it exists at dispatch. Copying the second into the first
 * creates a stale copy nobody re-reads and nobody updates.
 */
export function checkNoBriefContent(body: string): IssueSectionResult {
  const text = stripCode(body)
  const errors = BRIEF_MARKERS.filter((m) => m.pattern.test(text)).map(
    (m) =>
      `issue-validation brief content: the Issue body carries a brief-shaped "${m.name}" section. Brief-time content (surface pointers, skills-to-read, premise, test plan) belongs in the brief, not the Issue — it goes stale before work starts. Move it to the brief.`
  )
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * Slices one rationale field's prose: from its label to the next bold/heading
 * field or the end. Tolerates both live styles, exactly like
 * `hasRationaleField`.
 */
function rationaleFieldText(text: string, labelPattern: string): string {
  // `labelPattern` is grouped. Ungrouped, its own `|` splits the WHOLE regex
  // instead of just the label — `Docs to keep coherent|§7` compiled as
  // "(**|#) Docs to keep coherent" OR "§7[^\n]*…", so the Docs branch matched
  // the bare label and captured nothing, and D silently graded every Issue on
  // its Traps field alone (a real task failed on exactly this).
  // The terminator is `(?![\s\S])` — a real end-of-INPUT assertion — not `$`.
  // The `m` flag is required for the `^#{1,4}` heading form, and under `m` a
  // `$` matches end-of-LINE, so the lazy body satisfied the lookahead
  // immediately and every heading-style field (`### §7`) sliced to its
  // own label with zero content. D then saw an empty field and failed Issues
  // that name their docs perfectly well, one line further down.
  const re = new RegExp(
    `(?:\\*\\*|^#{1,4}\\s+)\\s*(?:${labelPattern})[^\\n]*\\n?([\\s\\S]*?)(?=\\n\\s*(?:\\*\\*[A-Z]|#{1,4}\\s)|(?![\\s\\S]))`,
    'im'
  )
  const m = re.exec(text)
  return m ? m[0] : ''
}

/**
 * Concrete doc surfaces — the artifact of having actually read the surface, not
 * a paraphrase of it.
 *
 * Deliberately generous about *shape*, strict about *concreteness*. A first,
 * narrower version (only the doctrine tree's `…`, `.claude/skills/…`, `apps/<x>/CLAUDE.md`,
 * `apps/<x>/specs/…`) failed 66 of 166 historical task Issues, and the samples
 * were not agents skipping the read — they were real docs written in shapes the
 * pattern did not enumerate: `.claude/rules/ui-patterns.md` (rules, not
 * skills), a bare `docs-index.md`, `packages/<x>/README.md`. Each omission would
 * have blocked a correct plan. So: any repo-rooted `.md`/`.mdx` path, any
 * `.claude/**` doc, and the handful of bare filenames that are unambiguous
 * repo-level documents. What it still refuses is the actual failure — a field
 * that names no document at all.
 */
const DOC_PATH_RE = new RegExp(
  `(?:${DOCTRINE_PATH_PATTERN_SOURCE}|(?:apps|packages|specs|docs|tools|\\.claude|\\.github)\\/[\\w./@-]*\\.(?:md|mdx)|\\.claude\\/(?:skills|rules)\\/[\\w./-]+|\\b(?:docs-index|decisions|projects|state-machine|enforcement|process|README|CLAUDE)\\.md\\b|\\b[\\w-]+-(?:spec|decisions|backlog)\\.md\\b)`,
  'i'
)

/** `DOC_PATH_RE`, globally — same grammar, used to enumerate every doc pointer in a field rather than only testing presence of one. */
const DOC_PATH_RE_GLOBAL = new RegExp(DOC_PATH_RE.source, 'gi')

/** A repository-rooted Markdown path token (`.md` or `.mdx`) in prose, whatever its folder — tested against the tracked tree, never accepted by shape alone. */
const MARKDOWN_PATH_TOKEN_RE_GLOBAL = /(?<![\w./@-])[\w.@-]+(?:\/[\w.@-]+)*\.(?:md|mdx)(?![\w-])/gi

/**
 * Every document a field names: each match of the historical pattern, plus every
 * Markdown path token that is a tracked file. Without a tracked file list only the
 * historical pattern applies.
 */
function docPointersIn(scope: string, trackedFiles: readonly string[] | undefined): string[] {
  const found = new Set<string>([...scope.matchAll(DOC_PATH_RE_GLOBAL)].map((m) => m[0]))
  if (trackedFiles && trackedFiles.length > 0) {
    const tracked = new Set(trackedFiles)
    for (const m of scope.matchAll(MARKDOWN_PATH_TOKEN_RE_GLOBAL)) if (tracked.has(m[0])) found.add(m[0])
  }
  return [...found]
}

/**
 * The doc-less-surface exemption, shaped after `brief-validation`'s
 * `Test Plan: unit-tests-only` sentinel: an explicit, greppable opt-out a human
 * chose, never an empty field that merely looks like one. "Docs to keep
 * coherent: none" is what an agent writes when it did not look; the sentinel is
 * what a Planner writes when it looked and there was nothing.
 */
const NO_DOC_SURFACE_RE = /(?:\*\*)?\s*no-doc-surface/i

/**
 * **D — no read-obligation signal.** The root cause of A and B both: nothing
 * forced the Planner to read the docs and skills governing the surface it was
 * planning, because no other check observes what the Planner read before cutting
 * an Issue. Requiring a concrete doc path in `Docs to keep coherent`
 * / `Traps to avoid` makes the read leave an artifact — you cannot name
 * `.claude/skills/ui-library-system/SKILL.md` as the design anchor without
 * having gone looking for it.
 *
 * Presence-only, like the rest of this module: whether the named doc is the
 * *right* one stays a judgment call for review. That it exists at all does not.
 */
export function checkRationaleNamesDocs(body: string, trackedFiles?: readonly string[]): IssueSectionResult {
  const text = PATH_TEXT(body)
  const scope = [rationaleFieldText(text, 'Docs to keep coherent|§7'), rationaleFieldText(text, 'Traps')].join('\n')
  if (NO_DOC_SURFACE_RE.test(scope)) return { status: 'pass', errors: [] }
  if (DOC_PATH_RE.test(scope)) return { status: 'pass', errors: [] }
  if (docPointersIn(scope, trackedFiles).length > 0) return { status: 'pass', errors: [] }
  return {
    status: 'fail',
    errors: [
      'issue-validation docs read: neither "Docs to keep coherent" nor "Traps to avoid" names a concrete doc path — any repository-rooted .md or .mdx file in the tracked tree (harness/kernel/…, harness/processes/vinaya-strict/…, .claude/skills/…, apps/*/CLAUDE.md, apps/*/specs/…), or a path the historical doc patterns accept. Naming one is the artifact of having read the surface being planned — no other check observes what you read before the forge write, so this field is the only read-obligation signal. For a genuinely doc-less surface, write the explicit `no-doc-surface` sentinel.'
    ]
  }
}

/**
 * **O6 — a "Docs to keep coherent" pointer must not fall inside this task's
 * own declared `out:` surface.** A doc a task claims to keep coherent, but
 * that its own `## Surface` explicitly excludes (an `out:` glob), is a
 * contradiction: the task disclaims touching that doc's directory in the
 * same breath it claims to keep the doc itself coherent. This gate catches
 * that contradiction at authoring time, before it ever reaches a brief.
 *
 * **The premise this gate rests on is narrower than it once was: absence
 * from `in:` is not checked here, because nothing at pull-request time
 * enforces it either.** A pointer's own file is never itself a `## Surface`
 * entry — Surface globs are directory-level only (`parseIssueSurface`'s own
 * rule) — so a doc pointer can sit outside every `in:` glob while still
 * being a single-file edit `checkSurfaceScope` (the pull-request-time gate
 * this authoring-time check exists to anticipate) would never catch: that
 * gate refuses a changed file only against `out:`, and never consults `in:`
 * at all. Refusing "outside `in:`" here bought no real enforcement — it only
 * forced a Planner to widen a surface around a single doc pointer to satisfy
 * a check the pull-request gate was never going to make anyway, which is
 * what rendered an unusable, over-wide brief. So a pointer the surface
 * simply does not enclose is now accepted; a pointer the surface explicitly
 * excludes still is not.
 *
 * At or above the brief-sections cutover only — below it an Issue
 * legitimately carries no `## Surface` to compare against, same cutover
 * every other Surface-aware check in this module uses. The cutover is the
 * resolved `sinceBriefSections` (`gateCutovers.briefSectionsSinceIssue`, an
 * absent key → `null` → NO cutover, so this gate applies from Issue 1 wherever
 * `## Surface` is itself required from Issue 1, O1); it defaults to
 * `BRIEF_SECTIONS_SINCE_ISSUE` only for a caller that does not resolve config.
 * Passes trivially when the Surface itself doesn't parse
 * (`checkIssueBriefSections` already reports that malformation) or the docs
 * field carries the `no-doc-surface` sentinel (nothing to compare).
 */
export function checkDocsWithinSurface(
  body: string,
  issueNumber: number | null,
  sinceBriefSections: number | null = BRIEF_SECTIONS_SINCE_ISSUE,
  trackedFiles?: readonly string[]
): IssueSectionResult {
  if (sinceBriefSections !== null && issueNumber !== null && issueNumber < sinceBriefSections)
    return { status: 'pass', errors: [] }
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }

  const text = PATH_TEXT(body)
  const scope = rationaleFieldText(text, 'Docs to keep coherent|§7')
  if (NO_DOC_SURFACE_RE.test(scope)) return { status: 'pass', errors: [] }

  const pointers = docPointersIn(scope, trackedFiles)
  const errors: string[] = []
  for (const pointer of pointers) {
    const excludingGlob = surface.value.out.find((glob) => globCoversPath(glob, pointer))
    if (excludingGlob) {
      errors.push(
        `issue-validation Docs to keep coherent: \`${pointer}\` falls inside \`## Surface\`'s \`out:\` glob \`${excludingGlob}\` — this task's own declared surface explicitly excludes the doc it claims to keep coherent.`
      )
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * A backticked repo-path token — at least two `/`-separated segments, so a bare identifier or filename in backticks
 * (`` `log()` ``, `` `foo.ts` ``) never matches. A whole segment may be wrapped in parentheses, as a Next.js route
 * group is, such as (site). Never a URL (filtered by the caller).
 */
const RATIONALE_PATH_RE_GLOBAL = /`((?:\([\w.@-]+\)|[\w.@-]+)(?:\/(?:\([\w.@-]+\)|[\w.@-]+))+)`/g

/** How many leading `/`-separated segments two paths/globs share — the "nearest" ranking O4's message uses. A trailing `/**`/`/*` is stripped from the glob side first so `packages/core/**` compares as `packages/core`. */
function sharedLeadingSegments(path: string, glob: string): number {
  const pathSegs = path.split('/')
  const globSegs = glob.replace(/\/\*\*?$/, '').split('/')
  let n = 0
  while (n < pathSegs.length && n < globSegs.length && pathSegs[n] === globSegs[n]) n++
  return n
}

/** The `in:` glob sharing the most leading path segments with `path` — ties broken by first occurrence. `inGlobs` is never empty when called (a well-formed `## Surface` always parses at least one `in:` glob). */
function nearestInGlob(path: string, inGlobs: string[]): string {
  let best = inGlobs[0] as string
  let bestScore = -1
  for (const glob of inGlobs) {
    const score = sharedLeadingSegments(path, glob)
    if (score > bestScore) {
      bestScore = score
      best = glob
    }
  }
  return best
}

/**
 * **O4 — a Boundary path must fall inside the task's
 * own declared Surface.** The Boundary field is where a Planner names what a
 * task touches (and, in the same breath, what it deliberately excludes —
 * `checkBlastRadiusScope`'s own doc comment records Boundary prose naming a
 * path precisely IN ORDER TO EXCLUDE it). A path Boundary names as touched
 * that no `in:` glob covers is a rationale/Surface disagreement the
 * Developer would otherwise discover only after Step 0; naming the nearest
 * `in:` entry (`nearestInGlob`) makes the fix — widen that glob, or correct
 * the path — obvious without a second round trip.
 *
 * A path covered by `out:` is not flagged: Boundary naming a path to
 * disclaim it (the negation case above) is legitimate and already accounted
 * for by the Surface's own `out:` declaration — refusing it here would
 * misread a negation as an omission, the exact failure mode
 * `checkBlastRadiusScope`'s O4 (a different, file-scoped check) moved off
 * prose-scanning to avoid.
 *
 * Scoped to the Boundary field only, not the whole Planner's rationale
 * section: "Docs to keep coherent"/"Traps to avoid" have their own,
 * deliberately narrower doc-pointer check (`checkDocsWithinSurface`, above)
 * that stopped enforcing `in:`-coverage for doc pointers specifically,
 * because nothing at PR time enforces it either and doing so produced an
 * unusably over-wide brief (see that function's own doc comment). Reusing
 * this net over those fields would silently re-introduce the regression that
 * decision undid; Boundary is where "what this task touches" is actually
 * declared.
 *
 * At or above the brief-sections cutover only — below it an Issue
 * legitimately carries no `## Surface` to compare against. The cutover is the
 * resolved `sinceBriefSections` (`gateCutovers.briefSectionsSinceIssue`, an
 * absent key → `null` → NO cutover, so this gate applies from Issue 1 wherever
 * `## Surface` is itself required from Issue 1, O1); it defaults to
 * `BRIEF_SECTIONS_SINCE_ISSUE` only for a caller that does not resolve config.
 */
export function checkRationaleSurfaceCoverage(
  body: string,
  issueNumber: number | null,
  sinceBriefSections: number | null = BRIEF_SECTIONS_SINCE_ISSUE
): IssueSectionResult {
  if (sinceBriefSections !== null && issueNumber !== null && issueNumber < sinceBriefSections)
    return { status: 'pass', errors: [] }
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }

  const text = PATH_TEXT(body)
  const scope = rationaleFieldText(text, 'Boundary').replace(BOUNDARY_OUT_RE, '')
  const paths = [...new Set([...scope.matchAll(RATIONALE_PATH_RE_GLOBAL)].map((m) => m[1] as string))].filter(
    (p) => !/^https?:\/\//i.test(p)
  )

  const errors: string[] = []
  for (const path of paths) {
    if (surface.value.in.some((g) => globCoversPath(g, path))) continue
    if (surface.value.out.some((g) => globCoversPath(g, path))) continue
    const nearest = nearestInGlob(path, surface.value.in)
    errors.push(
      `issue-validation Boundary: \`${path}\` is named in the Boundary rationale, but no \`## Surface\` \`in:\` glob covers it — nearest is \`${nearest}\`. Widen an \`in:\` directory glob to cover it (\`## Surface\` lists directories, never a file path), or correct the path if it was mistyped.`
    )
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * **O1/O2 — a task Issue's `## Surface` `out:` list must not exclude a
 * document `.vinaya/doc-owners` binds to a path the same Issue's `in:` list
 * covers.** A binding whose code-glob overlaps an `in:` glob (`globsOverlap`,
 * `derive-section7.ts` — the same matcher `deriveSection7` uses to relate
 * Surface globs to doc-owners bindings) commits this task to keeping its
 * pointer coherent; if that pointer also falls inside an `out:` glob
 * (`globCoversPath`, this module's own Surface-vs-path matcher —
 * `checkDocsWithinSurface` above uses the same one), the task cannot satisfy
 * both `doc-coverage` (C5) and `surface-scope` at once, and the
 * Developer discovers the contradiction only at the first commit. Refusing
 * here catches it at authoring time instead.
 *
 * No second glob matcher is introduced: `globsOverlap` and `globCoversPath`
 * are the two the product already has, reused verbatim.
 *
 * A URL pointer is never a repo path an `out:` glob could cover, so it is
 * skipped (`isUrlPointer`) — this gate is about the tree, not external docs.
 * Absence of a binding for any `in:` path, or a bound pointer that simply
 * isn't excluded, both pass: only an explicit `out:` exclusion of a
 * bound pointer is a contradiction.
 *
 * `docOwnersContent === null` (repo has no manifest) or a `## Surface` that
 * doesn't parse both pass trivially — nothing to compare, and
 * `checkIssueBriefSections` already reports a malformed Surface.
 */
export function checkSurfaceExcludesBoundDoc(body: string, docOwnersContent: string | null): IssueSectionResult {
  if (docOwnersContent === null) return { status: 'pass', errors: [] }
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }

  const { bindings } = parseDocOwners(docOwnersContent)
  if (bindings.length === 0) return { status: 'pass', errors: [] }

  const errors: string[] = []
  for (const binding of bindings) {
    if (isUrlPointer(binding.pointer)) continue
    const inGlob = surface.value.in.find((g) => globsOverlap(binding.glob, g))
    if (!inGlob) continue
    const pointerPath = pointerToPath(binding.pointer)
    const outGlob = surface.value.out.find((g) => globCoversPath(g, pointerPath))
    if (!outGlob) continue
    errors.push(
      `issue-validation Surface: \`${inGlob}\` in \`## Surface\`'s \`in:\` list matches ${DOC_OWNERS_PATH}:${binding.lineNum} (glob \`${binding.glob}\` → ${binding.pointer}), but \`${outGlob}\` in \`## Surface\`'s \`out:\` list excludes ${binding.pointer} — this task's own surface cannot satisfy doc-coverage and surface-scope at once.`
    )
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * **A `Doc-ack` instruction needs a pointer outside the repository.** The
 * doc-coverage check (`evaluateC5`, `doc-owners.ts`) accepts a `Doc-ack:` line
 * only for a binding whose pointer is a URL; a pointer to a document in the
 * repository is satisfied only by changing that document. An Issue that
 * mentions `Doc-ack` while every binding its Boundary's pinned files fire
 * points inside the repository, with at least one such binding, therefore sends
 * the Developer to a clearance the check refuses. The pinned files come from
 * `boundaryPinnedFiles` and are matched to binding globs with `globToRegex`,
 * the matcher `evaluateC5` uses; Surface globs are never matched.
 *
 * Dormant when the manifest is absent, the Issue never mentions `Doc-ack`,
 * no pinned file fires a binding, or any fired binding points at a URL.
 */
export function checkDocAckNeedsExternalPointer(body: string, docOwnersContent: string | null): IssueSectionResult {
  if (docOwnersContent === null) return { status: 'pass', errors: [] }
  if (!/Doc-ack/.test(body)) return { status: 'pass', errors: [] }

  const { bindings } = parseDocOwners(docOwnersContent)
  if (bindings.length === 0) return { status: 'pass', errors: [] }

  const pinned = [...new Set(boundaryPinnedFiles(body))]
  const fired: { file: string; binding: (typeof bindings)[number] }[] = []
  for (const binding of bindings) {
    const re = globToRegex(binding.glob)
    for (const file of pinned) if (re.test(file)) fired.push({ file, binding })
  }
  if (fired.length === 0 || fired.some((f) => isUrlPointer(f.binding.pointer))) return { status: 'pass', errors: [] }

  const errors = fired.map(
    ({ file, binding }) =>
      `issue-validation Doc-ack: the Issue mentions \`Doc-ack\`, but pinned file \`${file}\` matches ${DOC_OWNERS_PATH}:${binding.lineNum} (glob \`${binding.glob}\` → ${binding.pointer}), a document inside the repository. A \`Doc-ack:\` line acknowledges only a document outside the repository; this pointer is satisfied only by changing ${pointerToPath(binding.pointer)}.`
  )
  return { status: 'fail', errors }
}

/** One open task Issue, reduced to what the conflict-completeness warning needs. */
export type TaskIssueFacts = {
  /** How the Issue is referred to in a `Conflicts-with` edge — its number, or its task id. */
  ref: string
  body: string
  /** Already-parsed `Conflicts-with` ids (`parseRationaleDeps`) — never re-parsed here. */
  conflictsWith: string[]
}

/**
 * True when either side's declared edges name the other — `#NNN`, `NNN` and
 * a bare task id all count, and so does a slug-qualified edge (`<slug> #NNN`,
 * `<slug> NNN`): `splitSlugQualifiedEdge` (the forge-state modules, the
 * same split the dispatch gate's own edge resolver uses) reduces it to its
 * bare id first, one direction only — a bare id is never treated as
 * naming a qualified one back. Structural on `{ ref, conflictsWith }` so
 * both `TaskIssueFacts` and `TaskFileFacts` satisfy it without a cast.
 */
function normalizeEdgeId(s: string): string {
  const qualified = splitSlugQualifiedEdge(s)
  return (qualified ? qualified.bareId : s).replace(/^#/, '').trim()
}

export function edgesNameEachOther(
  a: { ref: string; conflictsWith: string[] },
  b: { ref: string; conflictsWith: string[] }
): boolean {
  return (
    a.conflictsWith.map(normalizeEdgeId).includes(normalizeEdgeId(b.ref)) ||
    b.conflictsWith.map(normalizeEdgeId).includes(normalizeEdgeId(a.ref))
  )
}

/**
 * **C — conflict completeness. WARN-ONLY, by construction.** Two open task
 * Issues naming the same collision domain and declaring no mutual
 * `Conflicts-with` edge are *probably* a missed serialization — but an Issue
 * does not declare a precise file surface, so "names the same domain" is a
 * hint, not a fact. Failing on a hint would make the gate refuse correct plans,
 * so this prints and never blocks. It is also why Vinaya's conflict rule is
 * declared-and-static in the first place: a real answer needs a live
 * task→changed-files map, the mutable state the model eliminates
 * (`tranche-model.md` §5).
 */
export function checkConflictCompleteness(
  subject: TaskIssueFacts,
  siblings: TaskIssueFacts[],
  sharedPackages: string[]
): string[] {
  if (sharedPackages.length === 0) return []
  const domainsOf = (facts: TaskIssueFacts) => {
    const text = PATH_TEXT(facts.body)
    return sharedPackages.filter((d) => namesPath(text, d))
  }
  const mine = domainsOf(subject)
  if (mine.length === 0) return []
  const warnings: string[] = []
  for (const sibling of siblings) {
    if (sibling.ref === subject.ref) continue
    const shared = domainsOf(sibling).filter((d) => mine.includes(d))
    if (shared.length === 0) continue
    if (edgesNameEachOther(subject, sibling)) continue
    warnings.push(
      `issue-validation conflict completeness: this Issue and ${sibling.ref} both name ${shared.join(', ')} but neither declares the other in Conflicts-with. If they can run in parallel, say so; otherwise declare the edge (harness/processes/vinaya-strict/doctrine/tranche-model.md §5).`
    )
  }
  return warnings
}

// ---------------------------------------------------------------------------
// File-level collision — the one rule that decides whether two tasks must
// declare a `Conflicts-with` edge, on every path: the whole-draft check, the
// Issue write gate and the coherence sweep. `checkConflictCompleteness` above
// grades whole PACKAGES and only warns, and a comparison of `## Surface`
// folders answers a different question too. Neither answers the question a
// Planner actually has — how many of the same FILES will two tasks in flight
// edit — and the cost of getting it wrong is asymmetric: three tasks planned
// around the same status and log code ran in parallel and each merge forced
// the others to merge again and rerun a slow hook, hours lost, while
// serializing a task that shares one or two files costs forty minutes to save
// a merge conflict worth minutes. So the answer is a count, not a boolean: a
// large overlap must be declared, a small one runs in parallel with the
// overlap named in the output.
// ---------------------------------------------------------------------------

/** One open task Issue or open pull request, reduced to the files it will touch. */
export type TaskFileFacts = {
  /** How this peer is named in a `Conflicts-with` edge — a task Issue's number, or, for an open pull request, the number of the Issue it closes. */
  ref: string
  /** How this peer is named in a message — its own kind and number, e.g. a task Issue's, or a pull request's plus the task Issue it closes. */
  label: string
  /** The files this peer will touch: a task Issue's own Boundary pinned files, or an open pull request's changed files. */
  files: string[]
  /** Already-parsed `Conflicts-with` ids (`parseRationaleDeps`) — `[]` for a peer whose own Issue body the caller did not read (an open pull request graded at dispatch, where only pull requests are fetched). */
  conflictsWith: string[]
  /** The tranche this peer's task Issue belongs to, when known — only a peer sharing the subject's tranche can be named by its task number. */
  tranche?: string
  /** This peer's task number within its tranche (the id its title carries), when known. */
  taskId?: string
}

/**
 * Whether either side's `Conflicts-with` names the other by the task number
 * its tranche gives it. Both sides must carry the same tranche: a bare number
 * written on a task of one tranche never names a task of another tranche, nor
 * one with no tranche at all.
 */
function edgesNameEachOtherByTaskNumber(
  a: { conflictsWith: string[]; tranche?: string; taskId?: string },
  b: { conflictsWith: string[]; tranche?: string; taskId?: string }
): boolean {
  if (a.tranche === undefined || a.tranche !== b.tranche) return false
  const names = (edges: string[], id: string | undefined) =>
    id !== undefined && edges.map(normalizeEdgeId).includes(normalizeEdgeId(id))
  return names(a.conflictsWith, b.taskId) || names(b.conflictsWith, a.taskId)
}

/**
 * A refusal is a blocking finding; a warning is reported and never blocks.
 * Both name the peer and every shared file, so the two outputs differ only in
 * severity and in what the reader is asked to do about it.
 */
export type FileCollisionResult = { refusals: string[]; warnings: string[] }

export { DEFAULT_COLLISION_THRESHOLD } from './collision-threshold'

/**
 * **A task sharing `threshold` or more files with another open task must
 * declare a `Conflicts-with` edge on it; a smaller overlap is only a
 * warning.** `subject.files` and each peer's `files` are already-resolved
 * repo-relative paths (the caller resolves a task Issue's Boundary
 * `Pinned files:` through `extractBoundaryFilePaths`/`resolveBoundaryPaths` —
 * the same extraction and resolution the brief renderer itself uses to build
 * §4 — and an open pull request's through the forge's own changed-file list),
 * so the comparison here is set intersection, never a second path parser.
 *
 * `edgesNameEachOther` is the same one-sided-is-enough bypass
 * `checkConflictCompleteness` already applies: the
 * edge only needs to be declared once for both tasks to serialize against it.
 * An open pull request whose own Issue body the caller did not read carries no
 * `conflictsWith` of its own, so only the subject's own declaration exempts
 * that pair — which is exactly what the rule asks of the Issue being written.
 *
 * `threshold` of `0` turns the refusal off entirely: every overlap is reported
 * as a warning instead, and nothing blocks. Pure over its inputs — no forge,
 * no `fs` — same discipline as every other predicate in this module.
 */
export function checkFileCollisions(
  subject: { ref: string; files: string[]; conflictsWith: string[]; tranche?: string; taskId?: string },
  peers: TaskFileFacts[],
  threshold: number
): FileCollisionResult {
  const mine = new Set(subject.files)
  if (mine.size === 0) return { refusals: [], warnings: [] }

  const subjectRef = subject.ref === '' ? null : normalizeEdgeId(subject.ref)
  const refusals: string[] = []
  const warnings: string[] = []
  for (const peer of peers) {
    if (subjectRef !== null && normalizeEdgeId(peer.ref) === subjectRef) continue
    const shared = [...new Set(peer.files)].filter((f) => mine.has(f)).sort()
    if (shared.length === 0) continue
    if (edgesNameEachOther(subject, peer) || edgesNameEachOtherByTaskNumber(subject, peer)) continue
    const list = shared.map((f) => `\`${f}\``).join(', ')
    if (threshold > 0 && shared.length >= threshold) {
      refusals.push(
        `issue-validation file collision: this task and ${peer.label} both touch ${shared.length} of the same files (${list}) — at or above the collision threshold of ${threshold}, and neither declares the other in \`Conflicts-with\`.`
      )
      continue
    }
    warnings.push(
      threshold === 0
        ? `issue-validation file collision: this task and ${peer.label} both touch ${list} — \`planning.collisionThreshold\` is 0, so the refusal is off and this overlap is reported only.`
        : `issue-validation file collision: this task and ${peer.label} both touch ${list} — under the collision threshold of ${threshold}, so the two run in parallel and whichever merges second resolves the conflict.`
    )
  }
  return { refusals, warnings }
}

// ---------------------------------------------------------------------------
// Three predicates closing the gap between what a task Issue's
// Objectives/Parts/Test-plan lines CLAIM and what its own Boundary/Surface
// `out:` and rationale actually authorize. Wired into `apps/cli`'s
// `validateIssueContent` (the pre-write brief-render gate) and into
// `open-issue.ts`'s content gate — never a second copy of either.
// ---------------------------------------------------------------------------

/**
 * The Boundary field's own `Out:` sub-clause — everything from its `Out:`
 * marker to the field's end. Scanned separately from the field's `In:` half:
 * a path Boundary names under `In:` is a legitimate touch-claim (exactly
 * what `checkRationaleSurfaceCoverage`'s O4 already grades against
 * `## Surface`'s `in:` list), never an exclusion, and must never trip this
 * rule. Exported so the plan review's judged-parts hash reads the same clause.
 */
const BOUNDARY_OUT_RE = /\bOut\s*:\s*([\s\S]*)$/im

export function boundaryOutText(body: string): string {
  const boundary = rationaleFieldText(PATH_TEXT(body), 'Boundary')
  const m = BOUNDARY_OUT_RE.exec(boundary)
  return m ? (m[1] as string) : ''
}

/** Every backticked, `/`-shaped repo-path token in `text` — the same token shape `checkRationaleSurfaceCoverage` reads out of Boundary, reused rather than a second matcher. Never a URL. */
function namedPathsIn(text: string): string[] {
  return [...new Set([...text.matchAll(RATIONALE_PATH_RE_GLOBAL)].map((m) => m[1] as string))].filter(
    (p) => !/^https?:\/\//i.test(p)
  )
}

/** A bare (unbackticked), `/`-shaped repo-path token — at least two `/`-separated segments, same shape as `RATIONALE_PATH_RE_GLOBAL`'s capture, minus the backtick requirement. */
const BARE_PATH_RE_GLOBAL = /\b[\w.@-]+(?:\/[\w.@-]+)+\b/g

/**
 * Every path-shaped token in a Test plan COMMAND line — never backtick-only:
 * a fenced `[agent]` command list is already inside a code block, so its own
 * paths are written bare (`bun test apps/cli/tests`), not re-wrapped in
 * backticks. Prose fields (Objectives/Parts) keep the backtick-only
 * `namedPathsIn` above — a bare two-segment slash token in ordinary prose
 * ("either/or") is not a path claim, but inside a command line it always is.
 */
function namedPathsInCommandLine(text: string): string[] {
  return [...new Set([...text.matchAll(BARE_PATH_RE_GLOBAL)].map((m) => m[0]))].filter((p) => !/^https?:\/\//i.test(p))
}

/**
 * **The Boundary and the Objectives agree by construction.** An objective,
 * a Part, or a Test plan line that names a
 * file, directory, package, or subsystem the Boundary's `Out:` clause or the
 * Surface's `out:` list names is refused, quoting both the offending line
 * and the excluding one — this task cannot both disclaim a path and require
 * work inside it in the same breath.
 *
 * `excludes` checks the Surface's own `out:` globs first (`globCoversPath`,
 * this module's Surface-vs-path matcher, reused verbatim) and falls back to
 * a backticked path named in the Boundary's `Out:` sub-clause — two sources
 * of "excluded", never two matchers.
 */
export function checkObjectivesRespectBoundary(body: string): IssueSectionResult {
  const surface = parseIssueSurface(body)
  const outGlobs = surface.ok ? surface.value.out : []
  const boundaryOutPaths = namedPathsIn(boundaryOutText(body))
  if (outGlobs.length === 0 && boundaryOutPaths.length === 0) return { status: 'pass', errors: [] }

  // `globCoversPath` also matches a path that is a PARENT of the excluded one;
  // a prose claim over a parent folder still claims work inside the excluded
  // path. A command run from a parent folder does not, so the Test plan check
  // uses the narrower equal-or-inside test.
  const insideOrEqual = (excluded: string, path: string): boolean => {
    const g = excluded.replace(/\/\*\*?$/, '').replace(/\/+$/, '')
    const p = path.replace(/\/+$/, '')
    return globCoversPath(excluded, path) && (g === '*' || p === g || p.startsWith(`${g}/`))
  }
  const excludesBy = (match: (excluded: string, path: string) => boolean, path: string): string | null => {
    const glob = outGlobs.find((g) => match(g, path))
    if (glob) return `the Surface's \`out:\` glob \`${glob}\``
    const boundaryPath = boundaryOutPaths.find((p) => match(p, path))
    return boundaryPath ? `the Boundary's \`Out:\` clause naming \`${boundaryPath}\`` : null
  }
  const excludes = (path: string): string | null => excludesBy(globCoversPath, path)

  const errors: string[] = []

  const objectives = objectivesOf(body)
  if (objectives.ok) {
    for (const o of objectives.objectives) {
      for (const path of namedPathsIn(o.text)) {
        const excluder = excludes(path)
        if (excluder) {
          errors.push(
            `issue-validation Objectives/Boundary: ${o.id} ("${o.text}") names \`${path}\`, which ${excluder} excludes.`
          )
        }
      }
    }
  }

  const parts = parseIssueParts(body)
  if (parts.ok) {
    for (const part of parts.value) {
      for (const path of namedPathsIn(part.text)) {
        const excluder = excludes(path)
        if (excluder) {
          errors.push(
            `issue-validation Parts/Boundary: Part ${part.n} ("${part.text}") names \`${path}\`, which ${excluder} excludes.`
          )
        }
      }
    }
  }

  const testPlan = parseIssueTestPlan(body)
  if (testPlan.ok && testPlan.value.kind === 'commands') {
    for (const line of [...testPlan.value.lines, ...testPlan.value.principal, ...testPlan.value.live]) {
      for (const path of namedPathsInCommandLine(line)) {
        const excluder = excludesBy(insideOrEqual, path)
        if (excluder) {
          errors.push(`issue-validation Test plan/Boundary: "${line}" names \`${path}\`, which ${excluder} excludes.`)
        }
      }
    }
  }

  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * **The rationale belongs to this task.** A Traps, Stop-and-escalate, or
 * Boundary sentence that names another task's slug-and-number as the OWNER
 * of work this task's own objectives require is refused. Scoped to those
 * three fields only — `Dependency rationale` is where a task reference
 * legitimately belongs (ordering, never ownership), so scanning it here
 * would misread every `Depends-on`/`Conflicts-with` line as a violation.
 *
 * "Assigns ownership" is a lexical heuristic, same posture as
 * `BLAST_RADIUS_ACK_RE`/`NO_DOC_SURFACE_RE` elsewhere in this module: an
 * ownership-shaped verb phrase in the same sentence as a task reference
 * (`#<n>`, or the `<slug> <n>` shape `Dependency rationale`'s own edges
 * already use). Merely MENTIONING another task trips nothing — a Traps
 * sentence that names a primitive another task ships (e.g. "call the
 * primitive the dependency ships") carries a task reference with no
 * ownership verb anywhere near it, and stays green.
 */
const OWNERSHIP_VERB_RE =
  /\b(?:is\s+owned\s+by|owned\s+by|owns|is\s+handled\s+by|handled\s+by|is\s+done\s+by|done\s+by|is\s+implemented\s+by|implemented\s+by|is\s+delivered\s+by|delivered\s+by|is\s+(?:the\s+)?responsibility\s+of|is\s+left\s+to|left\s+to|is\s+deferred\s+to|deferred\s+to|belongs\s+to)\b/i
const TASK_REF_RE = /#\d+|\b[a-z][a-z0-9]*(?:-[a-z0-9]+)*-v\d+\s+\d+\b/i
const SENTENCE_RE = /[^.\n]+[.\n]?/g

export function checkNoForeignTaskOwnership(body: string): IssueSectionResult {
  const text = PATH_TEXT(body)
  const fields: Array<[string, string]> = [
    ['Traps to avoid', rationaleFieldText(text, 'Traps')],
    ['Stop-and-escalate', rationaleFieldText(text, 'Stop-and-escalate')],
    ['Boundary', rationaleFieldText(text, 'Boundary')]
  ]
  const errors: string[] = []
  for (const [name, fieldText] of fields) {
    if (!fieldText) continue
    for (const match of fieldText.match(SENTENCE_RE) ?? []) {
      const sentence = match.trim()
      if (sentence.length === 0) continue
      if (OWNERSHIP_VERB_RE.test(sentence) && TASK_REF_RE.test(sentence)) {
        errors.push(
          `issue-validation ${name}: "${sentence}" assigns ownership of work to another task — the rationale belongs to THIS task; depend on the other task instead (\`Dependency rationale\`), or fold the work back into this task's own Objectives/Parts.`
        )
      }
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * One prose field split into sentences: each line, then each `.`/`!`/`?`
 * followed by whitespace. A dot with no space after it — `issue-validation.ts`,
 * `checks.timeoutMs` — never ends a sentence, so a backticked path or dotted
 * value stays inside the sentence that names it.
 */
function proseSentences(text: string): string[] {
  return text
    .split('\n')
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/**
 * The closed list of phrasings that forbid an edit or tell the Developer to
 * stop on one. Exact, case-insensitive, whitespace-tolerant — never a
 * classifier: a sentence trips this rule only by carrying one of these
 * phrases verbatim. Extending the list is a code change, reviewed like any
 * other, never a heuristic that drifts.
 */
const SURFACE_PROHIBITION_PHRASES: ReadonlyArray<{ phrase: string; re: RegExp }> = [
  { phrase: 'do not edit', re: /\bdo\s+not\s+edit\b/i },
  { phrase: 'do not change', re: /\bdo\s+not\s+change\b/i },
  { phrase: 'do not touch', re: /\bdo\s+not\s+touch\b/i },
  { phrase: 'never edit', re: /\bnever\s+edit\b/i },
  { phrase: 'stop if', re: /\bstop\s+if\b/i },
  { phrase: 'escalate if … cannot', re: /\bescalate\s+if\b.*\bcannot\b/i }
]

/** A pinned file's module name — its basename up to the first `.` (`issue-validation.test.ts` → `issue-validation`). */
function moduleNameOf(file: string): string {
  const base = file.slice(file.lastIndexOf('/') + 1)
  const dot = base.indexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/** Does `sentence` name `module` as `<module> module` (the name optionally backticked)? Whole token only. */
function namesModule(sentence: string, module: string): boolean {
  const escaped = module.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w./-])\`?${escaped}\`?\\s+module\\b`, 'i').test(sentence)
}

/**
 * **A task's prose never forbids a beyond-Surface edit.** The shipped rule is
 * that a change to a path no Surface `in:` glob covers, or one an `out:` glob
 * covers, is published anyway: the review-loop driver records it in the pull
 * request body's beyond-Surface block and the reviewers judge it like any
 * change. A `Traps to avoid`, `Stop-and-escalate` or `## Stop conditions`
 * sentence that says "do not edit" such a path, or "stop if" it needs a
 * change, overrides that rule from inside the brief — and a dispatched task
 * once paused for a ruling it never needed on exactly that sentence.
 *
 * Lexical, and closed: a sentence is refused only when it carries one of
 * `SURFACE_PROHIBITION_PHRASES` AND names, in the same sentence, a backticked
 * repository path — or `<module> module` for a Boundary-pinned file — that
 * `beyondSurfacePaths` (the same measurement the publication records) puts
 * outside the Surface. Code is never parsed; a sentence about a path an `in:`
 * glob covers passes. Dormant when `## Surface` does not parse — its own gate
 * reports that.
 */
export function checkProseAllowsBeyondSurfaceEdit(body: string): IssueSectionResult {
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }

  const text = PATH_TEXT(body)
  const fields: Array<[string, string]> = [
    ['Traps to avoid', rationaleFieldText(text, 'Traps')],
    ['Stop-and-escalate', rationaleFieldText(text, 'Stop-and-escalate')],
    ['Stop conditions', topLevelSectionText(text, 'Stop conditions') ?? '']
  ]
  const outsideModules = beyondSurfacePaths(boundaryPinnedFiles(body), surface.value).map((entry) => ({
    module: moduleNameOf(entry.path),
    entry
  }))

  const errors: string[] = []
  for (const [name, fieldText] of fields) {
    for (const sentence of proseSentences(fieldText)) {
      const prohibition = SURFACE_PROHIBITION_PHRASES.find((p) => p.re.test(sentence))
      if (!prohibition) continue
      const beyond = beyondSurfacePaths(namedPathsIn(sentence), surface.value)
      for (const { module, entry } of outsideModules) {
        if (namesModule(sentence, module) && !beyond.some((b) => b.path === entry.path)) beyond.push(entry)
      }
      for (const entry of beyond) {
        const why =
          entry.reason === 'out'
            ? `the Surface's \`out:\` glob \`${entry.glob}\` covers`
            : 'no Surface `in:` glob covers'
        errors.push(
          `issue-validation ${name}: "${sentence}" says "${prohibition.phrase}" about \`${entry.path}\`, which ${why} — but a change beyond the Surface is never refused: it is published, and the review-loop driver records it in the pull request body's beyond-Surface block for the reviewers to judge. Rewrite the sentence so it no longer forbids, or stops on, that change.`
        )
      }
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/** A bare identifier — `camelCase`, `snake_case`, `kebab-case`, `a.dotted.member` — never a flag, a path or a command line. */
const CROSS_TASK_IDENTIFIER_RE = /^[A-Za-z_$][\w$]*(?:[.-][A-Za-z_$][\w$]*)*$/
/** A quoted string literal with no whitespace, quote or backslash inside it. */
const CROSS_TASK_STRING_LITERAL_RE = /^(['"])([^'"`\s\\]+)\1$/

/**
 * The words a sentence uses when THIS task creates the value it names. A
 * closed list, matched as whole words: a sentence carrying one is the task
 * stating what it introduces, never what it relies on.
 */
const CREATES_VALUE_RE = /\b(?:add|adds|create|creates|introduce|introduces|define|defines|declare|declares|new)\b/i

/**
 * The value one backticked span names, when it reads as an identifier or a
 * string literal — the literal's contents for a quoted span — or `null` for a
 * path (`/`), a filename (a file-extension last segment), a command (any
 * whitespace) or a flag.
 */
function crossTaskValueOf(span: string): string | null {
  const literal = CROSS_TASK_STRING_LITERAL_RE.exec(span)
  if (!literal && !CROSS_TASK_IDENTIFIER_RE.test(span)) return null
  const value = literal ? (literal[2] as string) : span
  if (value.length < 2 || value.includes('/')) return null
  const segments = value.split('.')
  if (segments.length > 1 && FILE_EXTENSIONS.has((segments[segments.length - 1] as string).toLowerCase())) return null
  return value
}

/**
 * **A value another task creates is pinned by a premise.** A task that
 * declares `Depends-on` and names, in its Objectives or its Traps, a
 * backticked identifier or string literal that no file of the default branch
 * contains is relying on a task it depends on to create it. That reliance is
 * a fact about another task's output, so it is written as one: a premise
 * `after #<n>: `<path>` contains `<value>`` on a task this Issue declares in
 * `Depends-on`, checked at dispatch. A later task once relied on component
 * kinds an earlier task never created, and nothing refused it before dispatch.
 *
 * Mechanical throughout, no judgment of what the prose means: the value must
 * be a backticked span `crossTaskValueOf` reads as an identifier or literal,
 * `existsInTree` (the gate's injected tracked-tree probe) must find it in no
 * file, and its sentence must carry none of `CREATES_VALUE_RE`'s words — a
 * sentence saying this task adds the value is the task's own introduction.
 * Dormant for an Issue that declares no `Depends-on`: with no task to rely on,
 * a value missing from the tree is this task's own to create.
 */
export function checkCrossTaskValuesPinned(
  body: string,
  existsInTree: (token: string) => boolean,
  ownSlug?: string | null
): IssueSectionResult {
  const dependsOn = parseRationaleDeps(body).dependsOn
  if (dependsOn.length === 0) return { status: 'pass', errors: [] }
  const declared = new Set(dependsOn.map((edge) => (splitSlugQualifiedEdge(edge)?.bareId ?? edge).replace(/^#/, '')))
  const premises = parseIssuePremises(body)
  const declaredTasks = new Set(
    dependsOn.flatMap((edge) => {
      const ref = classifyEdge(edge, ownSlug)
      return ref?.kind === 'task' ? [String(ref.number)] : []
    })
  )
  const pinned = (premises.ok ? premises.value : []).filter(
    (p) =>
      (p.afterIssue !== null && declared.has(String(p.afterIssue))) ||
      (p.afterTask !== null && declaredTasks.has(String(p.afterTask)))
  )

  const sources: Array<{ where: string; text: string }> = []
  const objectives = objectivesOf(body)
  if (objectives.ok) for (const o of objectives.objectives) sources.push({ where: o.id, text: o.text })
  sources.push({ where: 'Traps to avoid', text: rationaleFieldText(PATH_TEXT(body), 'Traps') })

  const errors: string[] = []
  const reported = new Set<string>()
  for (const { where, text } of sources) {
    for (const sentence of proseSentences(text)) {
      if (CREATES_VALUE_RE.test(sentence.replace(/`[^`\n]*`/g, ' '))) continue
      for (const span of backtickedSpans(sentence)) {
        const value = crossTaskValueOf(span)
        if (value === null || reported.has(value)) continue
        if (pinned.some((p) => p.text.includes(value))) continue
        if (existsInTree(value)) continue
        reported.add(value)
        errors.push(
          `issue-validation Premises/cross-task value: ${where} relies on \`${value}\`, which no file of the default branch contains and no sentence of this Issue says it creates — so a task it depends on (\`Depends-on: ${dependsOn.join(', ')}\`) must. Pin it in \`## Premises\` as \`after #<n>: \`<path>\` contains \`${value}\`\` on the \`Depends-on\` task that creates it, or state in the same sentence that this task adds it.`
        )
      }
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * **Parts and Objectives agree by construction, the other half.** A Part
 * citing an objective `## Objectives` does not define is already refused by
 * `checkPartsCiteDefinedObjectives`, above; this predicate closes the other
 * two defects: an objective no Part cites at all, and Parts numbered out of
 * sequence (not contiguous from 1, in document order).
 *
 * Passes trivially when either section fails to parse — `parseIssueParts`/
 * `objectivesOf`'s own callers already report a malformed section; this
 * predicate only grades an otherwise well-formed pair.
 *
 * The sequence check stops at the first divergence rather than reporting
 * every downstream index (unlike this module's usual "every violation, not
 * only the first" convention): one wrong Part number cascades into every
 * later index also failing "equals its own position", which is one root
 * cause, not several independent ones — reporting all of them would just be
 * noise around the single number that needs fixing.
 */
export function checkPartsCoverageAndSequence(body: string): IssueSectionResult {
  const parts = parseIssueParts(body)
  const objectives = objectivesOf(body)
  if (!parts.ok || !objectives.ok) return { status: 'pass', errors: [] }

  const errors: string[] = []

  const citedIds = new Set(parts.value.flatMap((p) => p.objectiveIds))
  for (const o of objectives.objectives) {
    const id = Number.parseInt(o.id.slice(1), 10)
    if (!citedIds.has(id)) {
      errors.push(
        `issue-validation Parts coverage: ${o.id} ("${o.text}") is not cited by any \`## Parts\` line — every objective must be cited by at least one Part.`
      )
    }
  }

  const numbers = parts.value.map((p) => p.n)
  for (let i = 0; i < numbers.length; i++) {
    const expected = i + 1
    if (numbers[i] !== expected) {
      errors.push(
        `issue-validation Parts sequence: \`## Parts\` line ${i + 1} is numbered Part ${numbers[i]}, expected Part ${expected} — Parts must be numbered contiguously from 1, in document order.`
      )
      break
    }
  }

  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

// ---------------------------------------------------------------------------
// The forced-companion Surface rules. A task Issue whose Objectives or Parts
// introduce a CLI flag, a command, or a configuration key is forced to edit
// the reference that documents it; a task whose Boundary pins a file other
// tracked sources import is forced to touch at least one of those importers.
// When the `## Surface` `in:` list does not reach the forced file, the
// Developer cannot make the change the Issue asks for without leaving its
// declared surface, and every review round repeats the same finding. Each
// rule below decides that from the Issue text plus facts the caller resolves
// from the tree, and names the exact glob to add.
//
// Pure, like everything else in this module: the reference entries and the
// importer lists are gathered by `apps/cli` (`forge-write.ts`) and passed in.
// Only `## Objectives`, `## Parts` and the Boundary field are read — a
// sentence elsewhere in the body that mentions a flag in passing can never
// trip these.
// ---------------------------------------------------------------------------

/** One command as the command reference records it — its name (`task_issue_create`) and the flags it documents. */
export type CommandReferenceEntry = {
  name: string
  flags: string[]
  /** What the command needs beyond the Developer's sandbox (`forge`, `default-branch`, `operator-seat`); empty ⇒ runnable by the Developer. */
  needs: readonly string[]
}

/**
 * The command reference as the caller resolved it. `file` is the tracked file
 * that holds it, and `null` when this repository ships none — the rule then
 * goes dormant, the same seam-is-dormant-when-absent posture
 * `docOwnersContent`/`sharedPackages` already use, because an adopter whose
 * tree carries no command reference cannot be asked to widen a Surface to
 * reach one.
 */
export type CommandReferenceFacts = {
  file: string | null
  /** The CLI binary an invocation is written with — `vinaya` here, whatever the adopter ships elsewhere. */
  binary: string
  commands: CommandReferenceEntry[]
  /**
   * The reference's own adopter-facing prose (every description and detail
   * paragraph, joined). A flag documented only in a paragraph — never as its
   * own row — is still documented: the reference is what an adopter reads, not
   * a row table, and refusing on a flag it already explains would refuse an
   * Issue that introduces nothing.
   */
  text: string
}

/**
 * The configuration reference and the configuration schema, as the caller
 * resolved them. `files` holds both tracked files (the reference the prose
 * lives in, and the schema that validates the shape); empty ⇒ dormant, same
 * reason as above. `keys` is every dotted key the reference already carries.
 */
export type ConfigReferenceFacts = {
  files: string[]
  keys: string[]
  /**
   * The reference's own prose and examples, joined — same reason
   * `CommandReferenceFacts.text` exists. A nested key the reference explains
   * inside its parent's row (`logs.url`, documented in `logs`'s own semantics
   * and example) is already documented, and an Issue quoting it introduces
   * nothing.
   */
  text: string
}

/** The tracked source files that import one Boundary-pinned file, as the caller resolved them. */
export type PinnedFileImporters = { file: string; importers: string[] }

/** The directory a file sits in — the `## Surface` `in:` entry that would cover it, since Surface lists directories, never files. */
function directoryGlobFor(file: string): string {
  const cut = file.lastIndexOf('/')
  return cut === -1 ? '*' : file.slice(0, cut)
}

/** Every backticked span in `text`, backticks stripped. The only text these rules read a token out of — free prose is never matched. */
export function backtickedSpans(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] as string)
}

/**
 * The Objectives' and Parts' own outcome text, in document order — the two
 * sections a task states what it introduces in. Parsed with the same
 * `objectivesOf`/`parseIssueParts` every other rule here uses; a section that
 * does not parse contributes nothing rather than failing the write (its own
 * grammar gate already refuses it, and two refusals for one defect is noise).
 */
export function introducedText(body: string): Array<{ where: string; text: string }> {
  const out: Array<{ where: string; text: string }> = []
  const objectives = objectivesOf(body)
  if (objectives.ok) for (const o of objectives.objectives) out.push({ where: o.id, text: o.text })
  const parts = parseIssueParts(body)
  if (parts.ok) for (const p of parts.value) out.push({ where: `Part ${p.n}`, text: p.text })
  return out
}

/** A flag as written in a reference row (`--parallel[=n]`, `--path <path>`) reduced to its name alone. */
function flagName(raw: string): string {
  return (/^--[A-Za-z0-9][\w-]*/.exec(raw.trim())?.[0] ?? raw.trim()).toLowerCase()
}

/** Every `--flag` written inside one backticked span, deduped. `(?<![\w-])` keeps `foo--bar` and an em-dash-ish run out. */
function flagsIn(span: string): string[] {
  return [...new Set([...span.matchAll(/(?<![\w-])--[A-Za-z0-9][\w-]*/g)].map((m) => m[0].toLowerCase()))]
}

/**
 * The command-name token run a backticked invocation opens with — the words
 * after the binary, stopping at the first token that is not a bare word (a
 * flag, a `<placeholder>`, a path). `null` when the span is not an invocation
 * of this binary at all.
 *
 * The BINARY's case is folded: a CLI name written `Vinaya` at the start of a
 * sentence is the same invocation as `vinaya`. Compared exactly, one capital
 * letter would make the span parse as no invocation at all — an Issue could
 * introduce a wholly undocumented command, Surface never reaching the command
 * reference, by capitalising it.
 *
 * The COMMAND WORDS must still be lower-case as written, and that is not an
 * oversight. A capitalised word run after the binary is how a proper name is
 * written, not a command: measured over this repository's own task Issues,
 * `Vinaya Body Checks` and `Vinaya Checks` are the names of CI workflows, and
 * folding their case read both as introduced commands and refused an Issue
 * that introduces nothing. Nothing mechanical separates `Vinaya Issue Archive`
 * from `Vinaya Body Checks`, so the line is drawn where the evidence is: the
 * binary may be capitalised, the command may not.
 */
export function invokedCommandTokens(span: string, binary: string): string[] | null {
  const words = span.trim().split(/\s+/)
  if ((words[0] ?? '').toLowerCase() !== binary.toLowerCase()) return null
  const tokens: string[] = []
  for (const w of words.slice(1)) {
    if (!/^[a-z][a-z0-9-]*$/.test(w)) break
    tokens.push(w)
  }
  return tokens
}

/**
 * Resolves a token run against the reference: the longest prefix that is a
 * documented command name, and whether the run introduces a command the
 * reference does not carry.
 *
 * A leaf command followed by more words is an ARGUMENT, not a new
 * subcommand — `vinaya check dispatch-readiness` names the check to run, and
 * reading it as an introduced command would refuse every Issue that quotes a
 * check by name. A run under a documented NAMESPACE (a name some documented
 * command extends, e.g. `issue` in `task_issue_create`) whose full form is
 * undocumented is a real introduction, and so is a run whose very first word
 * the reference has never heard of.
 */
export function resolveCommand(
  tokens: string[],
  names: Set<string>
): { known: string | null; introduced: string | null } {
  if (tokens.length === 0) return { known: null, introduced: null }
  const full = tokens.join(' ')
  if (names.has(full)) return { known: full, introduced: null }

  let known: string | null = null
  for (let n = tokens.length - 1; n >= 1; n--) {
    const prefix = tokens.slice(0, n).join(' ')
    if (names.has(prefix)) {
      known = prefix
      break
    }
  }
  if (known === null) return { known: null, introduced: full }
  const isNamespace = [...names].some((n) => n.startsWith(`${known} `))
  return { known, introduced: isNamespace ? full : null }
}

/**
 * **A flag or command an Issue introduces requires the command reference in
 * its Surface.** A backticked `--flag`, or a backticked invocation naming a
 * command the reference does not carry, commits this task to writing a
 * reference row for it; a `## Surface` whose `in:` list does not reach the
 * reference file forbids exactly that edit. Observed cost: a task adding a
 * flag with the reference's own package in `out:` had the missing row raised
 * two review rounds running.
 *
 * `existsInTree` is what separates INTRODUCES from merely quotes, **for a flag
 * only**: a flag the tracked tree already carries somewhere is shipped
 * already, so this Issue is not the one that has to document it, however stale
 * the reference's own row may be. Without that seam the rule refused an Issue
 * for quoting `vinaya task run --issue` — a flag shipped long before, whose
 * reference row was never updated by the task that added it. The reference gap
 * is real and belongs to a task of its own; it is not this Issue's forced edit.
 * A flag token is safe to ask the tree about because `--name` is a shape
 * ordinary prose and ordinary code do not otherwise write.
 *
 * **A command is NOT asked of the tree, and must not be.** A command's own
 * name is an ordinary English word (`rename`, `archive`, `status`), and the
 * only thing the tree can answer is whether that word appears somewhere — it
 * does, in unrelated identifiers, comments and standard-library calls, for
 * essentially every word a command could be called. Probing it excused nearly
 * every introduced command as "already shipped" and left this half of the rule
 * doing nothing. The command reference needs no such backstop: it is the
 * registry the router is itself tested against (`apps/cli`'s own
 * registry/switch agreement suite), so a command absent from it is absent from
 * the product, and absence there is the whole question.
 *
 * A flag is graded against EVERY flag the reference documents, never against
 * the resolved command's own row alone: "not already in the command
 * reference" is a statement about the reference, and a row that omits a flag
 * the CLI already accepts elsewhere is a documentation gap for that row's own
 * task to close, not a reason to refuse this one. The resolved command is
 * still named in the message, so the row to write is obvious.
 */
export function checkIntroducedCommandsCovered(
  body: string,
  reference: CommandReferenceFacts,
  existsInTree: (token: string) => boolean
): IssueSectionResult {
  if (reference.file === null) return { status: 'pass', errors: [] }
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }
  const covered = surface.value.in.some((g) => globCoversPath(g, reference.file as string))
  if (covered) return { status: 'pass', errors: [] }

  const names = new Set(reference.commands.map((c) => c.name.toLowerCase()))
  const everyFlag = new Set(reference.commands.flatMap((c) => c.flags.map(flagName)))
  const glob = directoryGlobFor(reference.file)
  const errors: string[] = []
  const reported = new Set<string>()

  for (const { where, text } of introducedText(body)) {
    for (const span of backtickedSpans(text)) {
      const tokens = invokedCommandTokens(span, reference.binary)
      const resolved = tokens === null ? { known: null, introduced: null } : resolveCommand(tokens, names)
      if (
        resolved.introduced !== null &&
        !documentedInProse(`${reference.binary} ${resolved.introduced}`, reference.text, true) &&
        !reported.has(`cmd:${resolved.introduced}`)
      ) {
        reported.add(`cmd:${resolved.introduced}`)
        errors.push(
          `issue-validation Surface/command reference: ${where} introduces the command \`${reference.binary} ${resolved.introduced}\`, which \`${reference.file}\` does not carry — but no \`## Surface\` \`in:\` glob covers that file. Add \`${glob}\` to \`in:\`, or drop the command from this task.`
        )
      }
      for (const flag of flagsIn(span)) {
        if (everyFlag.has(flag) || documentedInProse(flag, reference.text) || existsInTree(flag)) continue
        if (reported.has(`flag:${flag}`)) continue
        reported.add(`flag:${flag}`)
        const owner = resolved.known === null ? '' : ` of \`${reference.binary} ${resolved.known}\``
        errors.push(
          `issue-validation Surface/command reference: ${where} introduces the flag \`${flag}\`${owner}, which \`${reference.file}\` does not carry — but no \`## Surface\` \`in:\` glob covers that file. Add \`${glob}\` to \`in:\`, or drop the flag from this task.`
        )
      }
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * Does the reference's own prose spell this token out verbatim, as a whole
 * token? A flag or key explained in a paragraph is documented.
 *
 * `ignoreCase` is set only for a command name, whose own words this module
 * lower-cases before comparing anything (`invokedCommandTokens`) — without it a
 * reference paragraph writing the command at the start of a sentence would not
 * match the folded name. A flag and a configuration key stay case-sensitive:
 * both are identifiers whose case is part of them (`reviewPolicy.maxRounds`),
 * and folding those would excuse a token the reference does not carry.
 */
function documentedInProse(token: string, text: string, ignoreCase = false): boolean {
  if (text === '') return false
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w.-])`, ignoreCase ? 'i' : '').test(text)
}

/** A dotted token whose last segment is one of these is a filename, never a configuration key. */
const FILE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'md',
  'mdx',
  'yml',
  'yaml',
  'txt',
  'sh',
  'lock',
  'toml',
  'ndjson',
  'html',
  'css'
])

/**
 * Is this backticked token a configuration key the reference already knows?
 *
 * "Already known" is deliberately wider than exact equality: a key under a
 * `Record<string, …>` container is written with its instance name in prose
 * (`checks.doc-coverage.timeoutMs`) while the reference documents the entry
 * shape once (`checks.timeoutMs`). Matching on the FIRST and LAST segment
 * absorbs that instance segment, so quoting a real key with a real check name
 * in it is never read as an introduction.
 */
function isDocumentedConfigKey(token: string, keys: string[]): boolean {
  const segments = token.split('.')
  const first = segments[0] as string
  const last = segments[segments.length - 1] as string
  return keys.some((k) => {
    const ks = k.split('.')
    return ks[0] === first && ks[ks.length - 1] === last
  })
}

/**
 * Every backticked token in `text` shaped like a configuration key: two or
 * more dotted segments, no path separator, and a last segment that is not a
 * file extension.
 *
 * Shape is the whole of it — the candidate set depends on nothing the Planner
 * says ABOUT the token, only on the token. An earlier version asked the first
 * segment to be an already-documented top-level key, which made a brand-new
 * top-level key invisible; a second version accepted an undocumented root when
 * the line also said the words "configuration key", which made the rule a
 * convention a Planner could simply not use, and made "two new configuration
 * keys" read differently from "a new configuration key". Neither is the
 * mechanical refusal this gate owes.
 *
 * Precision comes from the caller instead, and from facts rather than prose: a
 * candidate is excused when the reference already documents it, or when the
 * tracked tree already spells it out. Between them those two absorb every
 * dotted token an Issue writes about code that exists — a property path, a
 * package name, an existing key with a stale row — and what is left is a dotted
 * token naming something this repository has never had, which is what
 * "introduces" means. Measured over this repository's whole task-Issue stock at
 * the time of writing, the rule refuses none of them.
 *
 * Which dotted names are read as configuration keys: every backticked dotted
 * token of that shape EXCEPT one whose first segment is the Log's own
 * namespace. Every Log event name, and the Log's own attribute names, sit
 * under that namespace, and the configuration has no top-level key there, so
 * such a token names a Log event or attribute, never a configuration key. The
 * namespace is read from the first segment the catalogue's event names share,
 * never from a second copy of the string, and the exemption keys on the token
 * alone, never on the words around it. Names in the standard OpenTelemetry
 * namespaces the catalogue also uses (such as `gen_ai`) are not exempt and are
 * read as before.
 */
const LOG_NAMESPACE: string = (() => {
  const firsts = new Set(Object.values(EVENT_NAMES).map((n) => n.split('.')[0] as string))
  if (firsts.size !== 1) throw new Error('Log event names no longer share one namespace')
  return [...firsts][0] as string
})()

function configKeyCandidates(text: string): string[] {
  const out: string[] = []
  for (const span of backtickedSpans(text)) {
    for (const m of span.matchAll(/(?<![\w./-])[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_<>-]+)+(?![\w./-])/g)) {
      const token = m[0]
      const segments = token.split('.')
      if (FILE_EXTENSIONS.has((segments[segments.length - 1] as string).toLowerCase())) continue
      if (segments[0] === LOG_NAMESPACE) continue
      out.push(token)
    }
  }
  return [...new Set(out)]
}

/**
 * **A configuration key an Issue introduces requires the configuration
 * reference AND the configuration schema in its Surface.** A new key is two
 * forced edits, never one: the schema that accepts it, and the adopter-facing
 * reference that documents it — this repository even proves the pairing with
 * a coverage test, so a schema key with no reference row fails CI. An Issue
 * that introduces a key while its Surface reaches neither file is refused
 * naming both missing globs.
 *
 * `existsInTree` carries the same meaning it does for a flag, above: a key the
 * tree already spells out is shipped, not introduced.
 */
export function checkIntroducedConfigKeysCovered(
  body: string,
  reference: ConfigReferenceFacts,
  existsInTree: (token: string) => boolean
): IssueSectionResult {
  if (reference.files.length === 0) return { status: 'pass', errors: [] }
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }

  const missing = reference.files.filter((f) => !surface.value.in.some((g) => globCoversPath(g, f)))
  if (missing.length === 0) return { status: 'pass', errors: [] }
  const globs = [...new Set(missing.map(directoryGlobFor))]

  const errors: string[] = []
  const reported = new Set<string>()
  for (const { where, text } of introducedText(body)) {
    for (const key of configKeyCandidates(text)) {
      if (isDocumentedConfigKey(key, reference.keys) || documentedInProse(key, reference.text)) continue
      if (existsInTree(key)) continue
      if (reported.has(key)) continue
      reported.add(key)
      errors.push(
        `issue-validation Surface/configuration reference: ${where} introduces the configuration key \`${key}\`, which ${missing.map((f) => `\`${f}\``).join(' and ')} ${missing.length === 1 ? 'does' : 'do'} not carry — but no \`## Surface\` \`in:\` glob covers ${missing.length === 1 ? 'it' : 'them'}. Add ${globs.map((g) => `\`${g}\``).join(' and ')} to \`in:\`, or drop the key from this task.`
      )
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/** The repository configuration file a task may pin. */
export const REPOSITORY_CONFIG_FILE = 'vinaya.config.json'

/**
 * A task whose Boundary pins both a source file of the configuration schema
 * and the repository configuration file itself. The Engine validates the task
 * branch's configuration with the default branch's schema code, so a key the
 * branch's schema adds and its configuration uses is refused at every local
 * check and push until the schema change has merged. Pure over the body and
 * the schema file list; paths compare exactly, never by basename.
 */
export function checkSchemaAndConfigSplit(body: string, schemaFiles: readonly string[]): IssueSectionResult {
  const pinned = boundaryPinnedFiles(body)
  if (!pinned.includes(REPOSITORY_CONFIG_FILE)) return { status: 'pass', errors: [] }
  const schemaPinned = schemaFiles.filter((f) => pinned.includes(f))
  if (schemaPinned.length === 0) return { status: 'pass', errors: [] }
  return {
    status: 'fail',
    errors: [
      `issue-validation Boundary/schema and its use: the Boundary pins the configuration schema file ${schemaPinned.map((f) => `\`${f}\``).join(' and ')} together with \`${REPOSITORY_CONFIG_FILE}\`. The Engine's local checks validate the task branch's configuration with the default branch's schema, so a key this task adds to the schema and uses in the configuration is refused at every push. Split the work: the schema and the code that reads the key in one task, and the configuration that uses it in a follow-up task that depends on the first.`
    ]
  }
}

/**
 * The files a task's Boundary PINS — every backticked, file-shaped path in
 * the Boundary field, minus the ones its own `Out:` clause names (a path
 * disclaimed there is the opposite of a pin). Exported because the caller
 * needs the same list to resolve each file's importers from the tree, and two
 * parsers for "what did the Boundary pin" would drift.
 */
/**
 * The Boundary's account: its prose without the field's label and before its
 * `Pinned files:` and `Out:` clauses, with each run of whitespace folded to
 * one space. Read with the same field reader as `boundaryPinnedFiles`, so the
 * two split one Boundary the same way.
 */
export function boundaryAccount(body: string): string {
  const boundary = rationaleFieldText(PATH_TEXT(body), 'Boundary').replace(
    /^\s*(?:\*\*Boundary\*\*|#{1,4}\s+Boundary)\s*[—–:-]?\s*/i,
    ''
  )
  const starts = [boundary.search(/\bPinned files\s*:/i), boundary.search(/\bOut\s*:/i)].filter((i) => i !== -1)
  const prose = starts.length === 0 ? boundary : boundary.slice(0, Math.min(...starts))
  return prose.replace(/\s+/g, ' ').trim()
}

export function boundaryPinnedFiles(body: string): string[] {
  const boundary = rationaleFieldText(PATH_TEXT(body), 'Boundary')
  const excluded = new Set(namedPathsIn(boundaryOutText(body)))
  const named = [...namedPathsIn(boundary), ...rootFilesPinnedIn(boundary)]
  return [...new Set(named)].filter((p) => looksLikeFilePath(p) && !excluded.has(p))
}

/**
 * A backticked file name with no directory, as a repository-root file is
 * written (`README.md`, `package.json`). The extension must be a file kind a
 * repository root holds, so a dotted identifier (`process.env`, `path.join`)
 * is never read as a file.
 */
const ROOT_FILE_RE_GLOBAL =
  /`([\w.@-]+\.(?:md|mdx|txt|json|jsonc|ts|tsx|js|jsx|mjs|cjs|mts|cts|yml|yaml|toml|lock|html|css|scss|sh|py|rb|go|rs|xml|ini|cfg|conf))`/g

/**
 * The repository-root files a Boundary's `Pinned files:` clause names. A file
 * with no directory has no `/`, so the path reader above never sees it; it is
 * read only inside that clause (up to `Out:`), where a bare file name always
 * means a root file, never a basename mentioned in passing elsewhere.
 */
function rootFilesPinnedIn(boundary: string): string[] {
  const start = boundary.search(/\bPinned files\s*:/i)
  if (start === -1) return []
  const clause = boundary.slice(start)
  const out = BOUNDARY_OUT_RE.exec(clause)
  const pinned = out ? clause.slice(0, out.index) : clause
  return [...pinned.matchAll(ROOT_FILE_RE_GLOBAL)].map((m) => m[1] as string)
}

/** One declaration per writer, irrespective of how many files it emits. */
export type GeneratedFilesDeclaration = { writer: string; mode: 'regenerates' | 'output unchanged' }

function generatedFilesLines(body: string): string[] {
  const normalized = body.replaceAll('\r\n', '\n')
  const visible = maskCode(normalized).split('\n')
  return normalized.split('\n').filter((_, i) => visible[i]?.startsWith('Generated-files: '))
}

export function parseGeneratedFilesDeclarations(body: string): GeneratedFilesDeclaration[] {
  return [
    ...generatedFilesLines(body)
      .join('\n')
      .matchAll(/^Generated-files: `([^`\n]+)` — (regenerates|output unchanged)[ \t]*$/gm)
  ].map((m) => ({
    writer: m[1] as string,
    mode: m[2] as GeneratedFilesDeclaration['mode']
  }))
}

/** Pinned writers and direct sources require an explicit, authoritative output decision. */
export function checkGeneratedArtifactsCovered(
  body: string,
  artifacts: GeneratedArtifactSources[]
): IssueSectionResult {
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }
  const pins = new Set(boundaryPinnedFiles(body))
  const declarations = parseGeneratedFilesDeclarations(body)
  const writers = new Set(artifacts.filter((a) => a.sources.some((s) => pins.has(s))).map((a) => a.writer))
  const errors: string[] = []
  const unchanged = new Set<string>()
  for (const writer of writers) {
    const declared = declarations.filter((d) => d.writer === writer)
    const lines = generatedFilesLines(body).filter((line) => line.startsWith(`Generated-files: \`${writer}\``))
    if (declared.length !== 1 || lines.length !== 1) {
      errors.push(
        `issue-validation generated files: the Boundary pins writer \`${writer}\` or a direct source. Declare exactly one line: Generated-files: \`${writer}\` — regenerates (run \`vinaya upgrade\` and commit its files), or Generated-files: \`${writer}\` — output unchanged (keep its files untouched and confirm the drift check stays green).`
      )
    } else if (declared[0]?.mode === 'output unchanged') unchanged.add(writer)
  }
  for (const artifact of artifacts) {
    if (unchanged.has(artifact.writer)) continue
    const pinnedSources = artifact.sources.filter((source) => pins.has(source))
    const excluded = surface.value.out.filter((glob) => globCoversPath(glob, artifact.path))
    const admitted = surface.value.in.some((glob) => globCoversPath(glob, artifact.path))
    if (pinnedSources.length === 0 || (admitted && excluded.length === 0)) continue
    errors.push(
      `issue-validation Surface/generated artifact: the Boundary pins ${pinnedSources.map((path) => `\`${path}\``).join(', ')}, a source of generated file \`${artifact.path}\`, but its \`## Surface\` does not reach it. ${excluded.length > 0 ? `Remove ${excluded.map((glob) => `\`${glob}\``).join(', ')} from \`out:\`. ` : ''}Add \`${directoryGlobFor(artifact.path)}\` to \`in:\` and regenerate \`${artifact.path}\` with \`vinaya upgrade\`.`
    )
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/**
 * What a task decided about one importer of a pinned file: an `in:` glob
 * reaches it (`by` is that glob), the Boundary's `Out:` clause names it or its
 * directory (`by` is the named path), or neither (`fix` is the directory glob
 * that would reach it).
 */
export type PinnedImporterDecision =
  | { importer: string; state: 'reached'; by: string }
  | { importer: string; state: 'disclaimed'; by: string }
  | { importer: string; state: 'uncovered'; fix: string }

/** One pinned file and the decision made about each of its importers. */
export type PinnedFileDecisions = { file: string; importers: PinnedImporterDecision[] }

/**
 * Decides every importer of every pinned file against the body's `## Surface`
 * `in:` globs and its Boundary's `Out:` clause — the one function both the
 * write gate (`checkPinnedFileImportersCovered`) and the planning report
 * (`surfaceForcedSet`) read, so the report can never call an importer covered
 * where the gate calls it uncovered. `null` when `## Surface` does not parse.
 *
 * Only those two count. A `## Surface` `out:` glob claims a directory is
 * untouched, which is exactly what a forced call-site edit contradicts, so it
 * never excuses an importer; the Boundary's `Out:` clause is the sentence a
 * Planner writes on purpose to leave one out.
 */
export function decidePinnedFileImporters(
  body: string,
  importers: PinnedFileImporters[]
): PinnedFileDecisions[] | null {
  const surface = parseIssueSurface(body)
  if (!surface.ok) return null
  const disclaimed = namedPathsIn(boundaryOutText(body))
  return importers.map(({ file, importers: found }) => ({
    file,
    importers: found.map((importer): PinnedImporterDecision => {
      const glob = surface.value.in.find((g) => globCoversPath(g, importer))
      if (glob !== undefined) return { importer, state: 'reached', by: glob }
      const named = disclaimed.find((d) => globCoversPath(d, importer))
      if (named !== undefined) return { importer, state: 'disclaimed', by: named }
      return { importer, state: 'uncovered', fix: directoryGlobFor(importer) }
    })
  }))
}

/**
 * **Every importer of a pinned file is in the Surface, or deliberately out of
 * it.** Changing a file other tracked sources import almost always forces a
 * change at the call site; a Surface that reaches the pinned file and leaves
 * one of its importers undecided is the shape that pauses a task at publish,
 * because the caller — or the inventory test that lists the changed thing —
 * that had to change sat outside it.
 *
 * Each importer is decided by `decidePinnedFileImporters`: reached by an `in:`
 * glob, or named (itself or its directory) in the Boundary's `Out:` clause.
 * Refused when ANY importer is neither — one covered importer no longer
 * speaks for the others, since a call site in one directory says nothing
 * about a test in another.
 *
 * `liveBody` is the text of the Issue as it stands, given for an edit only. An
 * importer that text also leaves uncovered, under a file it already pins, is a
 * warning instead of a refusal; without it the rule judges as it always did.
 */
export function checkPinnedFileImportersCovered(
  body: string,
  importers: PinnedFileImporters[],
  liveBody?: string | null
): IssueSectionResult & { warnings?: string[] } {
  if (importers.length === 0) return { status: 'pass', errors: [] }
  const decided = decidePinnedFileImporters(body, importers)
  if (decided === null) return { status: 'pass', errors: [] }

  // An edit of an Issue that already exists judges only what the edit changes: an importer the
  // live text also leaves uncovered, under a file the live text already pins, is named in a
  // warning. Compared per file, so an importer of a newly pinned file is never excused by an
  // older pin; no live text, or one whose Surface does not parse, excuses nothing.
  const livePinned = typeof liveBody === 'string' ? new Set(boundaryPinnedFiles(liveBody)) : new Set<string>()
  const liveDecided =
    typeof liveBody === 'string' && livePinned.size > 0
      ? decidePinnedFileImporters(
          liveBody,
          importers.filter((i) => livePinned.has(i.file))
        )
      : null
  const liveUncovered = (file: string, importer: string): boolean =>
    liveDecided
      ?.find((f) => f.file === file)
      ?.importers.some((d) => d.importer === importer && d.state === 'uncovered') ?? false

  const errors: string[] = []
  const warnings: string[] = []
  for (const { file, importers: decisions } of decided) {
    const uncovered = decisions.filter(
      (d): d is Extract<PinnedImporterDecision, { state: 'uncovered' }> => d.state === 'uncovered'
    )
    const excused = uncovered.filter((d) => liveUncovered(file, d.importer))
    const refused = uncovered.filter((d) => !excused.includes(d))
    if (excused.length > 0) {
      warnings.push(
        `issue-validation Surface/importers: the Boundary pins \`${file}\`, and ${excused.length === 1 ? 'its importer' : 'its importers'} ${excused.map((d) => `\`${d.importer}\``).join(', ')} ${excused.length === 1 ? 'is' : 'are'} neither reached by a \`## Surface\` \`in:\` glob nor named in the Boundary's \`Out:\` clause, and the Issue as it stands leaves ${excused.length === 1 ? 'it' : 'them'} uncovered too, so this edit is not refused for ${excused.length === 1 ? 'it' : 'them'}.`
      )
    }
    if (refused.length === 0) continue
    errors.push(
      `issue-validation Surface/importers: the Boundary pins \`${file}\`, and ${refused.length === 1 ? 'its importer' : 'its importers'} ${refused.map((d) => `\`${d.importer}\` (add \`${d.fix}\` to \`in:\`)`).join(', ')} ${refused.length === 1 ? 'is' : 'are'} neither reached by a \`## Surface\` \`in:\` glob nor named in the Boundary's \`Out:\` clause. Add the named glob to \`in:\`, or name the importer (or its directory) in the Boundary's \`Out:\` clause to exclude it deliberately (a \`## Surface\` \`out:\` glob is not that statement — it claims the directory is untouched, which a forced call-site edit contradicts). Call \`task_issue_surface\` with the draft Issue text in its \`body\` field to report every importer and its decision.`
    )
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors, ...(warnings.length > 0 ? { warnings } : {}) }
}
/** One registered check whose declared file scope covers a pinned file, and the scope entry that does. */
export type PinnedFileCheck = { check: string; covers: string }

/** A pinned file, the checks whose declared scope covers it, and the checks that declare no scope (so no scope can be resolved for them). */
export type PinnedFileChecks = { file: string; checks: PinnedFileCheck[]; unresolved: string[] }

/** A pinned file's covering check and whether the Issue carries a decision for it. */
export type PinnedCheckDecision = { check: string; covers: string; decided: boolean }

/** One pinned file and the decision state of each check that covers it. */
export type PinnedFileCheckDecisions = { file: string; checks: PinnedCheckDecision[]; unresolved: string[] }

/** One check decision found in a body: the check's name, where the match starts, and its text to the end of that line. */
export type CheckDecision = { check: string; index: number; text: string }

/**
 * Finds every check decision in `body` for the given check names. A decision
 * names the check in backticks and follows it with `:` or a dash (a hyphen, an
 * en dash or an em dash) and a sentence of at least three words saying how the
 * change satisfies it. A bare mention in a list of names is not a decision.
 * The match may run past the end of a line, because the space before the
 * separator and the spaces between the words may be line breaks; the returned
 * `text` stops at the end of the line the name is on. The Issue write gate's
 * decision rule and the brief's check decisions read this one function, so they
 * cannot disagree.
 */
export function findCheckDecisions(body: string, checks: readonly string[]): CheckDecision[] {
  const found: CheckDecision[] = []
  for (const check of checks) {
    const escaped = check.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`\`${escaped}\`\\s*(?::|—|–|-)\\s*\\S+(?:\\s+\\S+){2}`, 'g')
    for (const m of body.matchAll(re)) {
      const index = m.index ?? 0
      const eol = body.indexOf('\n', index)
      found.push({ check, index, text: body.slice(index, eol === -1 ? body.length : eol).trimEnd() })
    }
  }
  return found.sort((a, b) => a.index - b.index)
}

function hasCheckDecision(body: string, check: string): boolean {
  return findCheckDecisions(body, [check]).length > 0
}

/**
 * The text of the brief's check decisions section for an Issue body: the whole
 * text of each level-two section headed `Check decisions` or `Covering checks`,
 * then each decision found anywhere else in the body, once. `null` when the
 * Issue carries neither.
 */
export function checkDecisionsText(body: string, checks: readonly string[]): string | null {
  const headings = [...maskCode(body).matchAll(/^##[ \t]+(\S.*?)[ \t]*#*[ \t]*$/gm)]
  const ranges: Array<{ start: number; end: number }> = []
  const parts: string[] = []
  headings.forEach((m, i) => {
    const name = m[1]!
      .trim()
      .replace(/[:\s]+$/, '')
      .toLowerCase()
    if (name !== 'check decisions' && name !== 'covering checks') return
    const at = m.index ?? 0
    const end = i + 1 < headings.length ? (headings[i + 1]!.index ?? body.length) : body.length
    ranges.push({ start: at, end })
    const text = body.slice(at + m[0].length, end).trim()
    if (text !== '') parts.push(text)
  })
  for (const d of findCheckDecisions(body, checks)) {
    if (ranges.some((r) => d.index >= r.start && d.index < r.end)) continue
    parts.push(d.text)
  }
  return parts.length > 0 ? parts.join('\n\n') : null
}

/** Decides, for every pinned file, whether each check covering it carries a decision in the body. */
export function decidePinnedFileChecks(body: string, pinned: PinnedFileChecks[]): PinnedFileCheckDecisions[] {
  return pinned.map(({ file, checks, unresolved }) => ({
    file,
    unresolved,
    checks: checks.map((c) => ({ ...c, decided: hasCheckDecision(body, c.check) }))
  }))
}

/**
 * **Every check whose declared scope covers a pinned file has a decision in
 * the Issue.** A check that fires at push on a file the Issue pins pauses the
 * task there unless the Planner already decided how the change satisfies it;
 * the report lists the covering checks, and this refuses the Issue until each
 * carries a decision naming the check and how the change satisfies it. A
 * check that declares no scope is reported as not resolvable and never
 * refused. Dormant when `## Surface` does not parse or no pinned file has a
 * covering check.
 */
export function checkPinnedFileChecksDecided(body: string, pinned: PinnedFileChecks[]): IssueSectionResult {
  if (pinned.length === 0 || !parseIssueSurface(body).ok) return { status: 'pass', errors: [] }
  const errors: string[] = []
  for (const { file, checks } of decidePinnedFileChecks(body, pinned)) {
    const undecided = checks.filter((c) => !c.decided)
    if (undecided.length === 0) continue
    errors.push(
      `issue-validation Surface/checks: the Boundary pins \`${file}\`, and ${undecided.length === 1 ? 'the check' : 'the checks'} ${undecided.map((c) => `\`${c.check}\` (scope \`${c.covers}\`)`).join(', ')} cover${undecided.length === 1 ? 's' : ''} it with no decision in the Issue. For each, add a line naming the check in backticks, then a colon and how the change satisfies it (for example \`${undecided[0]?.check}\`: <how the change satisfies it>). Call \`task_issue_surface\` with the draft Issue text in its \`body\` field to list every covering check.`
    )
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/** The CI shard directory a new CLI test file must be listed in, and one file in it for the Surface-coverage test. */
const CI_SHARD_DIR = 'apps/cli/tests/ci-shards'
const CI_SHARD_PROBE = `${CI_SHARD_DIR}/shard-1.txt`

/** The loop invariant map's fixture and spec, which the map's own architecture test requires every loop module and test file to be mapped in. */
const LOOP_INVARIANT_FIXTURE = 'harness/processes/vinaya-strict/fixtures/dev-review-architecture-invariants.json'
const LOOP_INVARIANT_SPEC = 'harness/processes/vinaya-strict/loops/dev-review/dev-review-invariants.md'

/** A CLI test file — a `*.test.ts` under `apps/cli`, never under `node_modules` or `dist` (`isCliTestFile`'s own rule). */
function isCliTestPath(path: string): boolean {
  if (!path.startsWith('apps/cli/') || !path.endsWith('.test.ts')) return false
  const segments = path.split('/')
  return !segments.includes('node_modules') && !segments.includes('dist')
}

/** A review-loop driver module or loop test file, located the way the invariant map's own test discovers them (by directory listing). */
function isLoopSurfacePath(path: string): boolean {
  if (!path.endsWith('.ts')) return false
  if (path === 'apps/cli/src/lib/dev-review-loop.ts') return true
  const direct = (dir: string): boolean => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/')
  if (
    direct('apps/cli/src/lib/dev-review-loop') ||
    direct('harness/processes/vinaya-strict/loops/dev-review/driver') ||
    direct('harness/processes/vinaya-strict/tests/driver') ||
    direct('harness/processes/vinaya-strict/tools/dev-review-policy')
  )
    return true
  if (direct('apps/cli/tests/lib/dev-review-loop')) return true
  return direct('apps/cli/tests/lib') && path.slice('apps/cli/tests/lib/'.length).startsWith('dev-review-loop')
}

/** The Boundary-pinned files that are not tracked yet, restricted to those `matches` selects. */
function newPinnedFiles(body: string, tracked: string[], matches: (path: string) => boolean): string[] {
  const trackedSet = new Set(tracked)
  return boundaryPinnedFiles(body).filter((p) => matches(p) && !trackedSet.has(p))
}

/**
 * **A new CLI test file requires the CI shard directory in the Surface.** The
 * shard directory lists every CLI test file exactly once, so the Developer who
 * adds a test file must add one line there; a Surface that excludes the
 * directory forbids the only change that clears the push. The new file is read
 * from the Boundary's pinned-file list against the tracked tree, never from
 * prose. Dormant when the tracked tree could not be listed.
 */
export function checkNewTestFilesCoverShards(body: string, tracked: string[]): IssueSectionResult {
  if (tracked.length === 0) return { status: 'pass', errors: [] }
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }
  if (surface.value.in.some((g) => globCoversPath(g, CI_SHARD_PROBE))) return { status: 'pass', errors: [] }
  const created = newPinnedFiles(body, tracked, isCliTestPath)
  if (created.length === 0) return { status: 'pass', errors: [] }
  return {
    status: 'fail',
    errors: [
      `issue-validation Surface/CI shards: the Boundary pins ${created.map((f) => `\`${f}\``).join(', ')}, which does not exist yet — every CLI test file must be listed in a CI shard file, but no \`## Surface\` \`in:\` glob covers \`${CI_SHARD_DIR}\`. Add \`${CI_SHARD_DIR}\` to \`in:\`, or pin an existing test file instead.`
    ]
  }
}

/**
 * **A new loop module or loop test file requires the loop invariant map in
 * the Surface.** The map's architecture test refuses a loop module or test
 * file that is neither mapped to an invariant nor excluded with a reason, in
 * the same change that adds it — and that edit lands in the map's fixture and
 * its spec. Same pinned-file and tracked-tree reading as the shard rule.
 */
export function checkNewLoopFilesCoverInvariantMap(body: string, tracked: string[]): IssueSectionResult {
  if (tracked.length === 0) return { status: 'pass', errors: [] }
  const surface = parseIssueSurface(body)
  if (!surface.ok) return { status: 'pass', errors: [] }
  const created = newPinnedFiles(body, tracked, isLoopSurfacePath)
  if (created.length === 0) return { status: 'pass', errors: [] }
  const missing = [LOOP_INVARIANT_FIXTURE, LOOP_INVARIANT_SPEC].filter(
    (f) => !surface.value.in.some((g) => globCoversPath(g, f))
  )
  if (missing.length === 0) return { status: 'pass', errors: [] }
  const globs = [...new Set(missing.map(directoryGlobFor))]
  return {
    status: 'fail',
    errors: [
      `issue-validation Surface/loop invariant map: the Boundary pins ${created.map((f) => `\`${f}\``).join(', ')}, a review-loop file that does not exist yet — the loop invariant map must map or exclude it in the same change, but no \`## Surface\` \`in:\` glob covers ${missing.map((f) => `\`${f}\``).join(' or ')}. Add ${globs.map((g) => `\`${g}\``).join(' and ')} to \`in:\`.`
    ]
  }
}

/** One `O<n>` entry of a Data sources field: the files it names, each in backticks. */
export type DataSourcesEntry = { id: string; files: string[] }

const DATA_SOURCES_LABEL = 'Data sources'
const DATA_SOURCES_ENTRY_RE_GLOBAL = /(?<![\w`/.-])O(\d+)\s*(?::|—|–)/g

/**
 * The Data sources field of a task Issue body: `present` when the field is
 * written at all, and one entry per `O<n>:` (or `O<n> —`) marker in it, with
 * each file the entry names in backticks. A backticked token with no file
 * extension (a command, a symbol) is not a file and is not read.
 */
export function parseDataSources(body: string): { present: boolean; entries: DataSourcesEntry[] } {
  const text = PATH_TEXT(body)
  if (!hasRationaleField(text, DATA_SOURCES_LABEL)) return { present: false, entries: [] }
  const field = rationaleFieldText(text, DATA_SOURCES_LABEL)
  const markers = [...field.matchAll(DATA_SOURCES_ENTRY_RE_GLOBAL)]
  const entries = markers.map((m, i) => {
    const end = markers[i + 1]?.index ?? field.length
    const chunk = field.slice((m.index ?? 0) + m[0].length, end)
    const files = [...new Set([...chunk.matchAll(/`([^`\n]+)`/g)].map((t) => (t[1] as string).trim()))].filter(
      (t) => !/\s/.test(t) && !/^https?:\/\//i.test(t) && looksLikeFilePath(t)
    )
    return { id: `O${m[1]}`, files }
  })
  return { present: true, entries }
}

/**
 * **A Data sources entry names real, in-Surface files for an objective this
 * Issue defines.** The field is optional here (the whole-draft check requires
 * it for a new task). When written, each entry must cite an objective the
 * `## Objectives` section defines and name at least one file; every named file
 * lies under a `## Surface` `in:` glob and either is in the tracked tree or is
 * pinned by the Boundary (a file the task creates). The text and the tree are
 * all it reads — whether an entry is true stays the Plan reviewer's judgment.
 * The existence rule is dormant when the tracked tree could not be listed.
 */
export function checkDataSources(body: string, tracked: readonly string[] = []): IssueSectionResult {
  const { present, entries } = parseDataSources(body)
  if (!present) return { status: 'pass', errors: [] }
  const errors: string[] = []
  const objectives = objectivesOf(body)
  const defined = objectives.ok ? new Set(objectives.objectives.map((o) => o.id)) : null
  const surface = parseIssueSurface(body)
  const trackedSet = new Set(tracked)
  const pinned = new Set(boundaryPinnedFiles(body))
  for (const entry of entries) {
    if (defined !== null && !defined.has(entry.id)) {
      errors.push(
        `issue-validation Data sources: the field has an entry for ${entry.id}, which \`## Objectives\` does not define.`
      )
      continue
    }
    if (entry.files.length === 0) {
      errors.push(`issue-validation Data sources: the ${entry.id} entry names no file in backticks.`)
    }
    for (const file of entry.files) {
      if (surface.ok && !surface.value.in.some((g) => globCoversPath(g, file))) {
        errors.push(
          `issue-validation Data sources: ${entry.id} names \`${file}\`, which no \`## Surface\` \`in:\` glob covers.`
        )
      }
      if (trackedSet.size > 0 && !trackedSet.has(file) && !pinned.has(file)) {
        errors.push(
          `issue-validation Data sources: ${entry.id} names \`${file}\`, which is not in the tracked tree at the checked revision and is not a file the Boundary pins.`
        )
      }
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

/** The objectives a body defines that its Data sources field has no entry for, and whether the field is written at all. */
export function objectivesWithoutDataSources(body: string): { fieldPresent: boolean; missing: string[] } {
  const { present, entries } = parseDataSources(body)
  const objectives = objectivesOf(body)
  const ids = objectives.ok ? objectives.objectives.map((o) => o.id) : []
  const named = new Set(entries.map((e) => e.id))
  return { fieldPresent: present, missing: ids.filter((id) => !named.has(id)) }
}

/** A forced companion file and whether an `in:` glob already reaches it. */
export type ForcedCompanion = { path: string; reached: boolean }

/** What a draft Issue's Boundary pins force on its Surface — the Planner's `task_issue_surface` report. */
export type SurfaceForcedSet = {
  /** Every importer of every pinned file, decided by `decidePinnedFileImporters` — the write gate's own reading. */
  importers: PinnedFileDecisions[]
  /** The CI shard requirement, present only when a pinned CLI test file is new. */
  ciShards: { newFiles: string[]; companion: ForcedCompanion; fix: string } | null
  /** The loop invariant map requirement, present only when a pinned loop file is new. */
  loopInvariantMap: { newFiles: string[]; companions: ForcedCompanion[]; fix: string[] } | null
  /** Every check whose declared scope covers a pinned file, with whether the Issue decides it — the write gate's own reading. */
  checks: PinnedFileCheckDecisions[]
}

/**
 * Everything a draft Issue's Boundary pins force, computed from the same
 * functions the write gate refuses with: `decidePinnedFileImporters` for the
 * importers, and the new-file readings of `checkNewTestFilesCoverShards` and
 * `checkNewLoopFilesCoverInvariantMap` for the shard list and the loop map.
 * Writes nothing; `null` when `## Surface` does not parse. With no tracked
 * tree the new-file companions are unknown and reported absent, exactly as
 * the two rules go dormant.
 */
export function surfaceForcedSet(
  body: string,
  importers: PinnedFileImporters[],
  tracked: string[],
  checks: PinnedFileChecks[] = []
): SurfaceForcedSet | null {
  const surface = parseIssueSurface(body)
  const decided = decidePinnedFileImporters(body, importers)
  if (!surface.ok || decided === null) return null
  const reached = (path: string): ForcedCompanion => ({
    path,
    reached: surface.value.in.some((g) => globCoversPath(g, path))
  })

  const newTests = tracked.length === 0 ? [] : newPinnedFiles(body, tracked, isCliTestPath)
  const newLoop = tracked.length === 0 ? [] : newPinnedFiles(body, tracked, isLoopSurfacePath)
  const loopCompanions = [LOOP_INVARIANT_FIXTURE, LOOP_INVARIANT_SPEC].map(reached)
  return {
    importers: decided,
    checks: decidePinnedFileChecks(body, checks),
    ciShards:
      newTests.length === 0 ? null : { newFiles: newTests, companion: reached(CI_SHARD_PROBE), fix: CI_SHARD_DIR },
    loopInvariantMap:
      newLoop.length === 0
        ? null
        : {
            newFiles: newLoop,
            companions: loopCompanions,
            fix: [...new Set(loopCompanions.filter((c) => !c.reached).map((c) => directoryGlobFor(c.path)))]
          }
  }
}

/**
 * Is this URL host a loopback, link-local, private-range or otherwise
 * non-public address? A Documentation source is public documentation; probing
 * an internal address from the Planner's machine is never the intent, so the
 * probe refuses such a host instead of fetching it. A bare IPv4 literal is
 * judged by its range, an IPv6 literal by its prefix, a name by the
 * loopback/internal suffixes.
 */
export function isNonPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    )
  }
  if (h.includes(':')) return h === '::1' || h === '::' || /^(fc|fd|fe[89ab])/.test(h) || h.startsWith('::ffff:')
  return false
}

/** What an unauthenticated fetch of a Documentation URL came to. */
export type DocumentationProbe =
  | { kind: 'readable' }
  | { kind: 'unreadable'; detail: string }
  | { kind: 'unknown'; reason?: 'rate-limited' }

const DOCUMENTATION_URL_RE = /https?:\/\/[^\s<>()`'"\]]+/g

/** Every URL a Documentation source names, trailing punctuation dropped, deduplicated. */
export function documentationUrls(body: string): string[] {
  const documentation = parseIssueDocumentation(body)
  if (!documentation.ok || documentation.value.kind === 'none') return []
  const urls = new Set<string>()
  for (const { source } of documentation.value.sources) {
    for (const m of source.matchAll(DOCUMENTATION_URL_RE)) urls.add(m[0].replace(/[.,;:!?]+$/, ''))
  }
  return [...urls]
}

/** Every URL anywhere in the body, trailing punctuation dropped, deduplicated. */
export function bodyUrls(body: string): string[] {
  const urls = new Set<string>()
  for (const m of body.matchAll(DOCUMENTATION_URL_RE)) urls.add(m[0].replace(/[.,;:!?]+$/, ''))
  return [...urls]
}

/** This repository's web address from its `origin` remote, or `undefined` when it cannot be read. */
export function readOwnRepoUrl(): string | undefined {
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    const m = /^(?:https?:\/\/(?:[^@/]+@)?|git@|ssh:\/\/git@)([^/:]+)[/:](.+?)(?:\.git)?\/?$/.exec(remote)
    return m ? `https://${m[1]}/${m[2]}` : undefined
  } catch {
    return undefined
  }
}

/**
 * Is this URL one of this repository's own Issues or pull requests? Those are
 * references to planning records, not sources, so they need not be listed in
 * `## Documentation`. `ownRepoUrl` is the repository's web address
 * (`https://<host>/<owner>/<repo>`), read from the `origin` remote by default;
 * when it cannot be read, nothing is exempt.
 */
function isOwnPlanningRecord(url: string, ownRepoUrl: string | undefined): boolean {
  if (ownRepoUrl === undefined) return false
  const prefix = ownRepoUrl.replace(/\/+$/, '').toLowerCase()
  return new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(issues|pull)/\\d+(?:[/?#]|$)`, 'i').test(url)
}

/**
 * **Every link a task gives is required reading, and is publicly readable on
 * its own host.** A link outside `## Documentation` that the section does not
 * also list is refused: the Developer is told to read every link, so each one
 * belongs there. Every link in the body is probed, not only the Documentation
 * ones: a sandboxed Developer fetches it unauthenticated, and a page behind a
 * login — or one that answers from another host — is empty to it. This
 * repository's own Issue and pull-request links are exempt from the listing
 * rule but still probed. `probe` is injected (this module makes no request);
 * it answers `unknown` for a timeout or an offline machine, which is a warning
 * and never a refusal so planning offline still works. No host is special-cased.
 */
export function checkDocumentationReadable(
  body: string,
  probe: (url: string) => DocumentationProbe,
  ownRepoUrl: string | undefined = readOwnRepoUrl()
): IssueSectionResult & { warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const listed = new Set(documentationUrls(body))
  for (const url of bodyUrls(body)) {
    if (!listed.has(url) && !isOwnPlanningRecord(url, ownRepoUrl)) {
      errors.push(
        `issue-validation Documentation/listed: \`${url}\` is a link outside \`## Documentation\` — every link a task gives the Developer is required reading and belongs in that section. List it there with the mechanism it governs, or remove it.`
      )
    }
    const result = probe(url)
    if (result.kind === 'unreadable') {
      errors.push(
        `issue-validation Documentation/readable: \`${url}\` is not publicly readable (${result.detail}) — an unauthenticated fetch must answer with a success status on its own host. Put that knowledge in an in-repository spec and cite the spec instead.`
      )
    } else if (result.kind === 'unknown' && result.reason === 'rate-limited') {
      warnings.push(
        `issue-validation Documentation/readable: \`${url}\` answered with a rate limit, so its public readability was not checked now. It is re-checked on the next gate run; confirm by hand that it answers an unauthenticated fetch if the limit persists.`
      )
    } else if (result.kind === 'unknown') {
      warnings.push(
        `issue-validation Documentation/readable: \`${url}\` could not be reached in time, so its public readability was not checked. Confirm by hand that it answers an unauthenticated fetch, or cite an in-repository spec instead.`
      )
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors, warnings }
}

/**
 * **An in-repository Documentation source exists in the checkout.** A source
 * carrying a URL scheme belongs to `checkDocumentationReadable` and is never
 * probed here; any other source is a repository path — its first inline code
 * span when it has one, else the whole source, with a `#fragment` dropped —
 * read through the injected `readFile` (this module reads no `fs`), and
 * refused when the read answers `null`. Passes on the `None` sentinel and on
 * a section that does not parse; `parseIssueDocumentation` reports that.
 */
export function checkDocumentationPathsExist(
  body: string,
  readFile: (path: string) => string | null
): IssueSectionResult {
  const documentation = parseIssueDocumentation(body)
  if (!documentation.ok || documentation.value.kind === 'none') return { status: 'pass', errors: [] }
  const errors: string[] = []
  for (const { source } of documentation.value.sources) {
    if (DOCUMENTATION_SOURCE_SCHEME_RE.test(source)) continue
    const path = documentationSourcePath(source)
    if (path.length === 0) continue
    if (readFile(path) === null) {
      errors.push(
        `issue-validation Documentation/exists: \`${path}\` is an in-repository Documentation source the checkout does not contain — a source without a URL scheme is read as a repository file path, and the Developer is told to read it.`
      )
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

// ---------------------------------------------------------------------------
// O3 — an edit that changes
// `## Objectives`, `## Surface`, or `## Parts` on a task Issue whose brief is
// already frozen is refused. Design: compare the LIVE Issue body before and
// after the edit (never the frozen comment's own rendered text — the brief
// render is lossy for `## Surface`'s `in:` glob list and interleaves
// `## Parts` with computed file groupings, so it cannot serve as the
// comparison target). The frozen
// comment's existence is the gate condition and is named in the refusal
// message; the pre-edit live body is the comparison basis.
// ---------------------------------------------------------------------------

export type FrozenSection = 'Objectives' | 'Surface' | 'Parts' | 'Documentation'

/** True when two `## Surface` sections carry the same `in:`/`out:` glob sets, order-insensitive. */
function surfacesEqual(a: IssueSurface, b: IssueSurface): boolean {
  const norm = (globs: string[]) => [...globs].sort().join(' ')
  return norm(a.in) === norm(b.in) && norm(a.out) === norm(b.out)
}

/**
 * True when two `## Documentation` sections carry the same sources, in the
 * same order (a round-2 HIGH security-review finding) — order-significant
 * like `## Parts`, since a source's own position has no independent meaning
 * to render but a reordering is still an edit a Planner made, not a no-op.
 * `{ kind: 'none' }` only ever equals another `{ kind: 'none' }`.
 */
function documentationEqual(a: IssueDocumentation, b: IssueDocumentation): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'none') return true
  const bSources = (b as { kind: 'sources'; sources: IssueDocumentationSource[] }).sources
  if (a.sources.length !== bSources.length) return false
  return a.sources.every((s, i) => {
    const t = bSources[i] as IssueDocumentationSource
    return (
      s.source === t.source &&
      s.mechanism === t.mechanism &&
      s.objectiveIds.length === t.objectiveIds.length &&
      s.objectiveIds.every((id, j) => id === t.objectiveIds[j])
    )
  })
}

/** True when two `## Parts` lists carry the same `{n, objectiveIds, text}` tuples, in the same order — a Part's own order is significant (it drives §6's rendering), unlike a Surface glob set. */
function partsEqual(a: IssuePart[], b: IssuePart[]): boolean {
  if (a.length !== b.length) return false
  return a.every((p, i) => {
    const q = b[i] as IssuePart
    return (
      p.n === q.n &&
      p.text === q.text &&
      p.objectiveIds.length === q.objectiveIds.length &&
      p.objectiveIds.every((id, j) => id === q.objectiveIds[j])
    )
  })
}

/**
 * **O3 — which of `## Objectives`/`## Surface`/`## Parts` changed between
 * `oldBody` and `newBody`.** Pure comparison; the caller decides whether the
 * Issue's brief is actually frozen (this function runs unconditionally, the
 * gate is applying it only when a frozen comment exists) and builds the
 * refusal message (naming the frozen comment and `task_objectives_edit`).
 *
 * A section that fails to parse on ONE side but not the other counts as
 * changed (a well-formed section that stopped parsing, or vice versa, is
 * exactly a change this gate exists to catch). A section that fails to parse
 * on BOTH sides is not reported here — that Issue predates a cutover or is
 * otherwise malformed on its own terms, a fact `checkIssueObjectives`/
 * `checkIssueBriefSections` already report; this function only compares
 * shapes it can actually read on both sides.
 */
export function frozenSectionsChanged(oldBody: string, newBody: string): FrozenSection[] {
  const changed: FrozenSection[] = []

  const oldObjectives = objectivesOf(oldBody)
  const newObjectives = objectivesOf(newBody)
  if (oldObjectives.ok && newObjectives.ok) {
    if (objectivesVersion(oldObjectives.objectives) !== objectivesVersion(newObjectives.objectives)) {
      changed.push('Objectives')
    }
  } else if (oldObjectives.ok !== newObjectives.ok) {
    changed.push('Objectives')
  }

  const oldSurface = parseIssueSurface(oldBody)
  const newSurface = parseIssueSurface(newBody)
  if (oldSurface.ok && newSurface.ok) {
    if (!surfacesEqual(oldSurface.value, newSurface.value)) changed.push('Surface')
  } else if (oldSurface.ok !== newSurface.ok) {
    changed.push('Surface')
  }

  const oldParts = parseIssueParts(oldBody)
  const newParts = parseIssueParts(newBody)
  if (oldParts.ok && newParts.ok) {
    if (!partsEqual(oldParts.value, newParts.value)) changed.push('Parts')
  } else if (oldParts.ok !== newParts.ok) {
    changed.push('Parts')
  }

  const oldDocumentation = parseIssueDocumentation(oldBody)
  const newDocumentation = parseIssueDocumentation(newBody)
  if (oldDocumentation.ok && newDocumentation.ok) {
    if (!documentationEqual(oldDocumentation.value, newDocumentation.value)) changed.push('Documentation')
  } else if (oldDocumentation.ok !== newDocumentation.ok) {
    changed.push('Documentation')
  }

  return changed
}

/** A comment as the objectives-edit decision reads it: its body and its author login (`null` for a deleted account). */
export type ObjectivesEditCandidate = { body: string; author: string | null }

/**
 * The `Version:` line of the newest principal-authored objectives-edit comment,
 * or `null` when the Issue carries none. `markerPrefixes` are the opening of
 * the objectives-version marker in every spelling (the writer owns them);
 * `comments` are in posting order, so the last match is the newest, the same
 * comment the review loop takes a task's objectives from. A matching comment
 * with no readable `Version:` line yields an empty string, which no body
 * version equals.
 */
export function newestObjectivesEditVersion(
  comments: readonly ObjectivesEditCandidate[],
  allowlist: readonly string[],
  markerPrefixes: readonly string[]
): string | null {
  let newest: string | null = null
  for (const c of comments) {
    if (!isPrincipal(c.author, allowlist as string[])) continue
    const firstLine = c.body.split('\n')[0] ?? ''
    if (!markerPrefixes.some((p) => firstLine.startsWith(p))) continue
    newest = /^Version:[ \t]*(\S+)[ \t]*$/m.exec(c.body)?.[1] ?? ''
  }
  return newest
}

/**
 * Decides whether an edit of a not-yet-frozen task Issue may change
 * `## Objectives` once the Issue carries a principal objectives-edit comment.
 * The loop takes objectives from that comment and the review gate from the
 * body, so a plain body edit that moves them apart is refused; the sanctioned
 * path is `task_objectives_edit`, which writes both. Returns the refusal
 * message, or `null` when the edit may proceed: no edit comment, `## Objectives`
 * unchanged, the current body's `## Objectives` unparsable (a by-hand repair),
 * or the new body's objectives equal to the newest comment's `Version:`.
 */
export function objectivesEditCommentRefusal(
  oldBody: string,
  newBody: string,
  comments: readonly ObjectivesEditCandidate[],
  allowlist: readonly string[],
  markerPrefixes: readonly string[]
): string | null {
  const recorded = newestObjectivesEditVersion(comments, allowlist, markerPrefixes)
  if (recorded === null) return null
  if (!objectivesOf(oldBody).ok) return null
  if (!frozenSectionsChanged(oldBody, newBody).includes('Objectives')) return null
  const next = objectivesOf(newBody)
  if (next.ok && objectivesVersion(next.objectives) === recorded) return null
  return "This task Issue carries an objectives-edit comment, and the loop takes the task's objectives from it. This edit changes `## Objectives`, which would leave the Issue body and that comment on different versions. Use `task_objectives_edit` to change objectives; it writes the body and the comment together."
}
