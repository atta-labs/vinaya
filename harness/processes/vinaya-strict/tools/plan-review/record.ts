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
 */

import { createHash } from 'node:crypto'
import { topLevelSectionText } from '@attalabs/harness/issue-documentation'
import { COMMENT_MARKER_PREFIX_CURRENT, COMMENT_MARKER_PREFIXES } from '../legacy-markers'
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

/** One related task as a record names it. */
export type RecordedRelated = {
  issue: number
  /** The hash of its whole text. */
  hash: string
  /** The hash of its text outside its `## Documentation` section; absent in a record posted before records carried it. */
  outsideDocumentation?: string
}

/** What a record states. */
export type PlanReviewRecord = {
  /** The plan fingerprint the review and the Principal approved. */
  fingerprint: string
  /** The review question version the plan was reviewed under. */
  questionVersion: string
  /** The hash of this task's own published text. */
  taskHash: string
  /** The Issue and hash of each task this one depends on or conflicts with, in Issue order. */
  related: ReadonlyArray<RecordedRelated>
}

/** The comment text of a record, below its marker line. */
export function renderPlanReviewRecord(record: PlanReviewRecord): string {
  const related = [...record.related].sort((a, b) => a.issue - b.issue)
  return [
    'Plan review record: this task was reviewed and approved as part of the plan below. It is stale once the task changes, or a task it names changes outside its Documentation section.',
    `Fingerprint: ${record.fingerprint}`,
    `Question version: ${record.questionVersion}`,
    `Task: ${record.taskHash}`,
    ...related.map((r) => `Related: #${r.issue} ${r.hash}`),
    ...related.flatMap((r) =>
      r.outsideDocumentation === undefined
        ? []
        : [`Related outside Documentation: #${r.issue} ${r.outsideDocumentation}`]
    )
  ].join('\n')
}

const HASH = /^sha256:[0-9a-f]{64}$/

/** A record read back from a comment body, or `null` when the body is not a well-formed record. */
export function parsePlanReviewRecord(body: string): PlanReviewRecord | null {
  const lines = normalizeLineEndings(body).split('\n')
  if (!RECORD_MARKER_LINES.includes((lines[0] ?? '').trim())) return null
  let fingerprint: string | null = null
  let questionVersion: string | null = null
  let taskHash: string | null = null
  const related: Array<{ issue: number; hash: string }> = []
  const outside = new Map<number, string>()
  for (const line of lines.slice(1)) {
    const field = /^(Fingerprint|Question version|Task): (\S+)$/.exec(line.trim())
    if (field !== null) {
      const value = field[2] as string
      if (field[1] === 'Fingerprint') fingerprint = value
      else if (field[1] === 'Question version') questionVersion = value
      else taskHash = value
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
  return {
    fingerprint,
    questionVersion,
    taskHash,
    related: related.map((r) => {
      const o = outside.get(r.issue)
      return o === undefined ? r : { ...r, outsideDocumentation: o }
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

export type RecordState = { state: 'current' } | { state: 'stale'; changed: RecordChange[] } | { state: 'missing' }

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

/**
 * Whether a task Issue's record still holds: `current`, `stale` naming what
 * changed, or `missing` when no trusted principal posted a well-formed record.
 * A related task changed only inside its `## Documentation` section leaves the
 * record current when the record names its hash outside that section; the
 * task's own text is always judged whole.
 */
export function judgePlanReviewRecord(input: JudgeInput): RecordState {
  const record = newestPlanReviewRecord(input.comments, input.principals)
  if (record === null) return { state: 'missing' }
  const changed: RecordChange[] = []
  if (record.questionVersion !== input.questionVersion) {
    changed.push({ kind: 'question-version', recorded: record.questionVersion, current: input.questionVersion })
  }
  if (record.taskHash !== issueTextHash(input.live)) changed.push({ kind: 'task' })
  for (const r of record.related) {
    const text = input.related.get(r.issue)
    if (text === undefined) changed.push({ kind: 'related-unread', issue: r.issue })
    else if (issueTextHash(text) !== r.hash && !sameOutsideDocumentation(r, text)) {
      changed.push({ kind: 'related', issue: r.issue })
    }
  }
  return changed.length === 0 ? { state: 'current' } : { state: 'stale', changed }
}
