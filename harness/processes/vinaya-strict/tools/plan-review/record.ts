/**
 * The review record a published task carries.
 *
 * Review and approval of a plan are stored on the Planner's machine, so a
 * session on another host cannot tell whether a task it starts was reviewed and
 * approved, or changed afterwards. Publication therefore posts one comment on
 * each task's Issue, marked `vinaya:plan-review:v1`, naming the approved
 * fingerprint, the review question version, the hash of the task's own
 * published text and the hash of the published text of each task it depends on
 * or conflicts with.
 *
 * Every hash is computed from an Issue as the forge returns it — title, body
 * and labels, line endings normalized and labels sorted — so the reader needs
 * no draft: the record, the live Issue and the live related Issues are enough.
 * The reader is pure. A change to a task's text makes its own record stale and
 * the record of each task that names it stale; a task that neither changed nor
 * names a changed one stays current. A change of the review question version
 * makes every record stale.
 *
 * A record also names, for each related task, the hash of its text outside its
 * `## Documentation` section. That section is read only from the task's own
 * Issue — by its own brief, its own source check and its own run — never by a
 * related task, so a related task whose text differs only inside it leaves the
 * record current. A record without that line judges a related task by its whole
 * text, exactly as before the line existed.
 *
 * A record also names the hash of the parts the plan review judges
 * (`judgedParts`), for the task and for each related task. An edit to an Issue
 * that leaves those parts unchanged — its rationale prose, its Parts, its Check
 * decisions — leaves the record current, because the review did not judge what
 * changed. A record without those lines is judged exactly as before they
 * existed.
 *
 * A record also names the hash of those parts without the Surface and the
 * `Depends-on` and `Conflicts-with` edges, and the hash of each of those three,
 * for the task and for each related task. A task whose text differs in nothing
 * but them leaves the record current, because the Issue write gate and the
 * dispatch edge gates judge them against the live Issue when a run starts; the
 * differing parts are reported as accepted without review. A record without
 * those lines is judged exactly as before they existed.
 */

import { createHash } from 'node:crypto'
import { topLevelSectionText } from '@attalabs/harness/issue-documentation'
import { COMMENT_MARKER_PREFIX_CURRENT, COMMENT_MARKER_PREFIXES } from '../legacy-markers'
import { parseRationaleDeps } from '../task-contract/forge/parse-rationale-deps'
import { boundaryOutText, boundaryPinnedFiles, parseIssueSurface } from '../task-contract/issue-validation'
import { objectivesOf, objectivesVersion } from '../task-contract/objectives'
import { locateTestPlanSection } from '../task-contract/test-plan-section'
import { isPrincipal } from '../task-contract/waiver-label'

/** The record's marker family and version, under any comment-marker prefix. */
const RECORD_FAMILY = 'plan-review:v1'

/** The marker line a record is posted under: always the current prefix. */
export const PLAN_REVIEW_RECORD_MARKER = `<!-- ${COMMENT_MARKER_PREFIX_CURRENT}:${RECORD_FAMILY} -->`

/** Every marker line the reader accepts, the current prefix first. */
const RECORD_MARKER_LINES: readonly string[] = COMMENT_MARKER_PREFIXES.map((p) => `<!-- ${p}:${RECORD_FAMILY} -->`)

/** An Issue's text as the forge returns it. */
export type IssueText = { title: string; body: string; labels: readonly string[] }

const normalizeLineEndings = (text: string): string => text.replace(/\r\n?/g, '\n')

/** `sha256:<hex>` of an Issue's title, body and labels: line endings are `\n`, labels are a sorted set. */
export function issueTextHash(text: IssueText): string {
  const canonical = JSON.stringify({
    title: normalizeLineEndings(text.title),
    body: normalizeLineEndings(text.body),
    labels: [...new Set(text.labels.map(normalizeLineEndings))].sort()
  })
  return `sha256:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`
}

const DOCUMENTATION_HEADING_RE = /^##[ \t]*Documentation[ \t]*$/im

/**
 * An Issue body with the text of its `## Documentation` section left out and
 * the heading kept: the section is the one `topLevelSectionText` reads, the
 * reader the Issue write gate uses. A body with no such section is returned
 * whole.
 */
export function bodyOutsideDocumentation(body: string): string {
  const normalized = normalizeLineEndings(body)
  const section = topLevelSectionText(normalized, 'Documentation')
  const heading = DOCUMENTATION_HEADING_RE.exec(normalized)
  if (section === null || heading === null) return normalized
  const start = heading.index + heading[0].length
  return normalized.slice(0, start) + normalized.slice(start + section.length)
}

/** `issueTextHash` of an Issue with its `## Documentation` section text left out: the title, the labels and every other line count. */
export function issueTextHashOutsideDocumentation(text: IssueText): string {
  return issueTextHash({ ...text, body: bodyOutsideDocumentation(text.body) })
}

/** Each line of a section, trimmed, blank lines dropped: the reading the section's own parser applies to its lines. */
const sectionLines = (section: string | null): string[] | null =>
  section === null
    ? null
    : section
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0)

/**
 * The parts of a task the plan review judges, each read by the parser the
 * Issue write gate reads it with: the labels, the Objectives (by their
 * reflow-tolerant version), the Premises, the Surface, the Test plan, the Stop
 * conditions, the `Depends-on` and `Conflicts-with` edges, and the Boundary's
 * pinned files and its `Out:` clause. The title, the rationale prose, the
 * Parts, the Check decisions and the `## Documentation` section are left out.
 * A section its parser refuses is kept as its trimmed lines, so a change to it
 * still counts.
 */
export function judgedParts(text: IssueText): Record<string, unknown> {
  const body = normalizeLineEndings(text.body)
  const objectives = objectivesOf(body)
  const surface = parseIssueSurface(body)
  const testPlan = locateTestPlanSection(body)
  const edges = parseRationaleDeps(body)
  const sortedEdges = (xs: readonly string[]) => [...new Set(xs.map((x) => x.trim()))].sort()
  return {
    labels: [...new Set(text.labels.map(normalizeLineEndings))].sort(),
    objectives: objectives.ok
      ? objectivesVersion(objectives.objectives)
      : sectionLines(topLevelSectionText(body, 'Objectives')),
    premises: sectionLines(topLevelSectionText(body, 'Premises')),
    surface: surface.ok ? surface.value : sectionLines(topLevelSectionText(body, 'Surface')),
    testPlan: testPlan.found ? sectionLines(normalizeLineEndings(testPlan.section)) : null,
    stopConditions: sectionLines(topLevelSectionText(body, 'Stop conditions')),
    dependsOn: sortedEdges(edges.dependsOn),
    conflictsWith: sortedEdges(edges.conflictsWith),
    pinnedFiles: [...new Set(boundaryPinnedFiles(body))].sort(),
    boundaryOut: boundaryOutText(body).trim().replace(/\s+/g, ' ')
  }
}

/** `sha256:<hex>` of the parts of a task the plan review judges (`judgedParts`): an edit outside them leaves it unchanged. */
export function issueJudgedPartsHash(text: IssueText): string {
  return `sha256:${createHash('sha256')
    .update(JSON.stringify(judgedParts(text)), 'utf8')
    .digest('hex')}`
}

/**
 * `sha256:<hex>` of the parts of a task the plan review judges, without its
 * `Conflicts-with` edges: an edit to those alone leaves it unchanged. A plan
 * draft's approval is read from this hash; a published Issue's record is not.
 */
export function issueJudgedPartsHashOutsideConflicts(text: IssueText): string {
  const parts = judgedParts(text)
  delete parts.conflictsWith
  return sha256Of(parts)
}

/** The judged parts that name a task's scope: its Surface and its two edge lists. */
const SCOPE_PARTS = [
  ['surface', 'Surface'],
  ['dependsOn', 'Depends-on'],
  ['conflictsWith', 'Conflicts-with']
] as const

/** A scope part's name as a report spells it. */
export type ScopePart = (typeof SCOPE_PARTS)[number][1]

/** The hash of each scope part of a task, in `SCOPE_PARTS` order. */
export type ScopeHashes = readonly [string, string, string]

const sha256Of = (value: unknown): string =>
  `sha256:${createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')}`

/**
 * The parts of a task the plan review judges, without its Surface and its
 * edges: an edit to those alone leaves this hash unchanged. The Issue write gate
 * and the dispatch edge gates judge the Surface and the edges at dispatch.
 */
export function issueReviewedPartsHash(text: IssueText): string {
  const parts = judgedParts(text)
  for (const [key] of SCOPE_PARTS) delete parts[key]
  return sha256Of(parts)
}

/** The hash of a task's Surface, of its `Depends-on` edges and of its `Conflicts-with` edges, each read as `judgedParts` reads it. */
export function issueScopeHashes(text: IssueText): ScopeHashes {
  const parts = judgedParts(text)
  return [sha256Of(parts.surface), sha256Of(parts.dependsOn), sha256Of(parts.conflictsWith)]
}

/** The recorded reviewed-parts hash of a task and the hash of each of its scope parts; a record carries both or neither. */
export type RecordedReviewed = { parts: string; scope: ScopeHashes }

/** One related task as a record names it. */
export type RecordedRelated = {
  issue: number
  /** The hash of its whole text. */
  hash: string
  /** The hash of its text outside its `## Documentation` section; absent in a record posted before records carried it. */
  outsideDocumentation?: string
  /** The hash of the parts the plan review judges; absent in a record posted before records carried it. */
  judged?: string
  /** The hash of the parts the plan review judges without the Surface and the edges, and of those; absent in a record posted before records carried it. */
  reviewed?: RecordedReviewed
}

/** What a record states. */
export type PlanReviewRecord = {
  /** The plan fingerprint approved by the review and by the Principal or the configuration. */
  fingerprint: string
  /** The review question version the plan was reviewed under. */
  questionVersion: string
  /** The review round the configuration's approval rests on; absent when the Principal approved the plan. */
  configurationRound?: number
  /** The hash of this task's own published text. */
  taskHash: string
  /** The hash of the parts of this task the plan review judges; absent in a record posted before records carried it. */
  taskJudged?: string
  /** The reviewed-parts hash and the scope hashes of this task; absent in a record posted before records carried them. */
  taskReviewed?: RecordedReviewed
  /** The Issue and hash of each task this one depends on or conflicts with, in Issue order. */
  related: ReadonlyArray<RecordedRelated>
}

/**
 * `record` restated against the texts now live: the same fingerprint and review
 * question version, with the hash of the task's own text and of each related
 * task it names recomputed the way `plan_publish` computes them. `null` when a
 * related task the record names has no text in `related`, so a refresh never
 * vouches for a text it could not read.
 */
export function refreshPlanReviewRecord(
  record: PlanReviewRecord,
  own: IssueText,
  related: ReadonlyMap<number, IssueText>
): PlanReviewRecord | null {
  const refreshed: RecordedRelated[] = []
  for (const r of record.related) {
    const text = related.get(r.issue)
    if (text === undefined) return null
    refreshed.push({
      issue: r.issue,
      hash: issueTextHash(text),
      outsideDocumentation: issueTextHashOutsideDocumentation(text),
      judged: issueJudgedPartsHash(text),
      reviewed: { parts: issueReviewedPartsHash(text), scope: issueScopeHashes(text) }
    })
  }
  return {
    fingerprint: record.fingerprint,
    questionVersion: record.questionVersion,
    ...(record.configurationRound === undefined ? {} : { configurationRound: record.configurationRound }),
    taskHash: issueTextHash(own),
    taskJudged: issueJudgedPartsHash(own),
    taskReviewed: { parts: issueReviewedPartsHash(own), scope: issueScopeHashes(own) },
    related: refreshed
  }
}

/** The comment text of a record, below its marker line. */
export function renderPlanReviewRecord(record: PlanReviewRecord): string {
  const related = [...record.related].sort((a, b) => a.issue - b.issue)
  return [
    'Plan review record: this task was reviewed and approved as part of the plan below. It is stale once the task changes, or a task it names changes outside its Documentation section.',
    `Fingerprint: ${record.fingerprint}`,
    `Question version: ${record.questionVersion}`,
    ...(record.configurationRound === undefined
      ? []
      : [`Approved by: configuration (planning.autoApprove), plan review round ${record.configurationRound}`]),
    `Task: ${record.taskHash}`,
    ...(record.taskJudged === undefined ? [] : [`Task judged parts: ${record.taskJudged}`]),
    ...related.map((r) => `Related: #${r.issue} ${r.hash}`),
    ...related.flatMap((r) =>
      r.outsideDocumentation === undefined
        ? []
        : [`Related outside Documentation: #${r.issue} ${r.outsideDocumentation}`]
    ),
    ...related.flatMap((r) => (r.judged === undefined ? [] : [`Related judged parts: #${r.issue} ${r.judged}`])),
    ...(record.taskReviewed === undefined
      ? []
      : [
          `Task reviewed parts: ${record.taskReviewed.parts}`,
          `Task scope parts: ${record.taskReviewed.scope.join(' ')}`
        ]),
    ...related.flatMap((r) =>
      r.reviewed === undefined
        ? []
        : [
            `Related reviewed parts: #${r.issue} ${r.reviewed.parts}`,
            `Related scope parts: #${r.issue} ${r.reviewed.scope.join(' ')}`
          ]
    )
  ].join('\n')
}

const HASH = /^sha256:[0-9a-f]{64}$/
const HASH_SOURCE = 'sha256:[0-9a-f]{64}'
const SCOPE_LINE = new RegExp(`^(${HASH_SOURCE}) (${HASH_SOURCE}) (${HASH_SOURCE})$`)

/** A reviewed-parts hash and its scope hashes, or `undefined` unless both are well formed. */
function recordedReviewed(parts: string | undefined, scope: string | undefined): RecordedReviewed | undefined {
  if (parts === undefined || scope === undefined || !HASH.test(parts)) return undefined
  const m = SCOPE_LINE.exec(scope)
  return m === null ? undefined : { parts, scope: [m[1] as string, m[2] as string, m[3] as string] }
}

/** A record read back from a comment body, or `null` when the body is not a well-formed record. */
export function parsePlanReviewRecord(body: string): PlanReviewRecord | null {
  const lines = normalizeLineEndings(body).split('\n')
  if (!RECORD_MARKER_LINES.includes((lines[0] ?? '').trim())) return null
  let fingerprint: string | null = null
  let questionVersion: string | null = null
  let configurationRound: number | undefined
  let taskHash: string | null = null
  let taskJudged: string | null = null
  let taskReviewedParts: string | undefined
  let taskScopeParts: string | undefined
  const related: Array<{ issue: number; hash: string }> = []
  const outside = new Map<number, string>()
  const judged = new Map<number, string>()
  const reviewedParts = new Map<number, string>()
  const scopeParts = new Map<number, string>()
  for (const line of lines.slice(1)) {
    const approvedBy = /^Approved by: configuration \(planning\.autoApprove\), plan review round (\d+)$/.exec(
      line.trim()
    )
    if (approvedBy !== null) {
      configurationRound = Number(approvedBy[1])
      continue
    }
    const own = /^Task (reviewed|scope) parts: (.+)$/.exec(line.trim())
    if (own !== null) {
      if (own[1] === 'reviewed') taskReviewedParts = (own[2] as string).trim()
      else taskScopeParts = (own[2] as string).trim()
      continue
    }
    const rel2 = /^Related (reviewed|scope) parts: #(\d+) (.+)$/.exec(line.trim())
    if (rel2 !== null) {
      ;(rel2[1] === 'reviewed' ? reviewedParts : scopeParts).set(Number(rel2[2]), (rel2[3] as string).trim())
      continue
    }
    const field = /^(Fingerprint|Question version|Task|Task judged parts): (\S+)$/.exec(line.trim())
    if (field !== null) {
      const value = field[2] as string
      if (field[1] === 'Fingerprint') fingerprint = value
      else if (field[1] === 'Question version') questionVersion = value
      else if (field[1] === 'Task') taskHash = value
      else if (HASH.test(value)) taskJudged = value
      continue
    }
    const jud = /^Related judged parts: #(\d+) (sha256:[0-9a-f]{64})$/.exec(line.trim())
    if (jud !== null) {
      judged.set(Number(jud[1]), jud[2] as string)
      continue
    }
    const rel = /^Related: #(\d+) (sha256:[0-9a-f]{64})$/.exec(line.trim())
    if (rel !== null) {
      related.push({ issue: Number(rel[1]), hash: rel[2] as string })
      continue
    }
    const out = /^Related outside Documentation: #(\d+) (sha256:[0-9a-f]{64})$/.exec(line.trim())
    if (out !== null) outside.set(Number(out[1]), out[2] as string)
  }
  if (fingerprint === null || questionVersion === null || taskHash === null || !HASH.test(taskHash)) return null
  const taskReviewed = recordedReviewed(taskReviewedParts, taskScopeParts)
  return {
    fingerprint,
    questionVersion,
    ...(configurationRound === undefined ? {} : { configurationRound }),
    taskHash,
    ...(taskJudged === null ? {} : { taskJudged }),
    ...(taskReviewed === undefined ? {} : { taskReviewed }),
    related: related.map((r) => {
      const o = outside.get(r.issue)
      const j = judged.get(r.issue)
      const reviewed = recordedReviewed(reviewedParts.get(r.issue), scopeParts.get(r.issue))
      return {
        ...r,
        ...(o === undefined ? {} : { outsideDocumentation: o }),
        ...(j === undefined ? {} : { judged: j }),
        ...(reviewed === undefined ? {} : { reviewed })
      }
    })
  }
}

/** A comment as the reader takes it: its body and its author's login, `null` when the forge reports none. */
export type RecordComment = { body: string; author: string | null }

/**
 * The newest record on an Issue, in the order the comments are given
 * (oldest first): a comment posted by a trusted principal whose first line is
 * the record marker, in either prefix spelling. A comment by anyone else never
 * counts. The newest one wins, and a newest one that is not well formed reads as
 * no record at all rather than falling back to an older one.
 */
export function newestPlanReviewRecord(
  comments: readonly RecordComment[],
  principals: readonly string[]
): PlanReviewRecord | null {
  let newest: RecordComment | null = null
  for (const c of comments) {
    if (!isPrincipal(c.author, [...principals])) continue
    if (!RECORD_MARKER_LINES.includes((normalizeLineEndings(c.body).split('\n')[0] ?? '').trim())) continue
    newest = c
  }
  return newest === null ? null : parsePlanReviewRecord(newest.body)
}

/** What changed since a record was posted. */
export type RecordChange =
  | { kind: 'question-version'; recorded: string; current: string }
  | { kind: 'task' }
  | { kind: 'related'; issue: number }
  | { kind: 'related-unread'; issue: number }

/** A Surface or edge change a record is current despite: of the task itself (`issue` null) or of a related task. */
export type AcceptedChange = { issue: number | null; parts: ScopePart[] }

export type RecordState =
  | { state: 'current'; accepted?: AcceptedChange[] }
  | { state: 'stale'; changed: RecordChange[] }
  | { state: 'missing' }

/** One line naming an accepted change, for a report. */
export function describeAcceptedChange(change: AcceptedChange): string {
  const subject = change.issue === null ? 'the task' : `related task #${change.issue}`
  return `${subject}: ${change.parts.join(', ')} changed since the review, accepted without review`
}

/** One line naming a change, for a report. */
export function describeRecordChange(change: RecordChange): string {
  switch (change.kind) {
    case 'question-version':
      return `the review question version is ${change.current}, the record names ${change.recorded}`
    case 'task':
      return "the task's own title, body or labels"
    case 'related':
      return `the text of related task #${change.issue}`
    case 'related-unread':
      return `related task #${change.issue}, whose text was not available to compare`
  }
}

export type JudgeInput = {
  /** The task Issue's comments, oldest first. */
  comments: readonly RecordComment[]
  /** The trusted principals' logins. */
  principals: readonly string[]
  /** The task Issue's live text. */
  live: IssueText
  /** The live text of the related tasks, by Issue number; a related task absent here reads as unread. */
  related: ReadonlyMap<number, IssueText>
  /** The review question version now in force. */
  questionVersion: string
}

/** A related task whose recorded hash outside its Documentation section still holds; never true for a record without that hash. */
const sameOutsideDocumentation = (r: RecordedRelated, text: IssueText): boolean =>
  r.outsideDocumentation !== undefined && issueTextHashOutsideDocumentation(text) === r.outsideDocumentation

/** A recorded judged-parts hash that still holds for `text`; never true for a record without one. */
const sameJudgedParts = (recorded: string | undefined, text: IssueText): boolean =>
  recorded !== undefined && issueJudgedPartsHash(text) === recorded

/**
 * A task whose text differs from the record in no part but its Surface and its
 * edges: the scope parts that differ, or `null` when the record carries no
 * reviewed-parts hash or any other reviewed part differs.
 */
function scopeOnlyChange(recorded: RecordedReviewed | undefined, text: IssueText): ScopePart[] | null {
  if (recorded === undefined || issueReviewedPartsHash(text) !== recorded.parts) return null
  const now = issueScopeHashes(text)
  return SCOPE_PARTS.flatMap(([, name], i) => (now[i] === recorded.scope[i] ? [] : [name]))
}

/**
 * Whether a task Issue's record still holds: `current`, `stale` naming what
 * changed, or `missing` when no trusted principal posted a well-formed record.
 * A related task changed only inside its `## Documentation` section leaves the
 * record current when the record names its hash outside that section. The task
 * or a related task changed only outside the parts the plan review judges
 * leaves the record current when the record names the hash of those parts; a
 * record without that hash judges the task's own text whole, as before. The
 * task or a related task changed in no reviewed part but its Surface and its
 * `Depends-on` and `Conflicts-with` edges leaves the record current when the
 * record names the hash of the reviewed parts without them; the scope parts
 * that differ come back as `accepted`.
 */
export function judgePlanReviewRecord(input: JudgeInput): RecordState {
  const record = newestPlanReviewRecord(input.comments, input.principals)
  if (record === null) return { state: 'missing' }
  const changed: RecordChange[] = []
  const accepted: AcceptedChange[] = []
  if (record.questionVersion !== input.questionVersion) {
    changed.push({ kind: 'question-version', recorded: record.questionVersion, current: input.questionVersion })
  }
  if (record.taskHash !== issueTextHash(input.live) && !sameJudgedParts(record.taskJudged, input.live)) {
    const parts = scopeOnlyChange(record.taskReviewed, input.live)
    if (parts === null) changed.push({ kind: 'task' })
    else accepted.push({ issue: null, parts })
  }
  for (const r of record.related) {
    const text = input.related.get(r.issue)
    if (text === undefined) changed.push({ kind: 'related-unread', issue: r.issue })
    else if (issueTextHash(text) !== r.hash && !sameOutsideDocumentation(r, text) && !sameJudgedParts(r.judged, text)) {
      const parts = scopeOnlyChange(r.reviewed, text)
      if (parts === null) changed.push({ kind: 'related', issue: r.issue })
      else accepted.push({ issue: r.issue, parts })
    }
  }
  if (changed.length > 0) return { state: 'stale', changed }
  return accepted.length === 0 ? { state: 'current' } : { state: 'current', accepted }
}
