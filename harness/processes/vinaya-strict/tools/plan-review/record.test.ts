import { describe, expect, it } from 'bun:test'
import { COMMENT_MARKER_PREFIX } from '../legacy-markers'
import {
  type IssueText,
  issueTextHash,
  judgePlanReviewRecord,
  newestPlanReviewRecord,
  PLAN_REVIEW_RECORD_MARKER,
  type PlanReviewRecord,
  parsePlanReviewRecord,
  type RecordComment,
  renderPlanReviewRecord
} from './record'

const PRINCIPALS = ['maintainer']
const QUESTIONS = '1'

const text = (n: number, over: Partial<IssueText> = {}): IssueText => ({
  title: `[demo] ${n} — Task ${n}`,
  body: `Body of task ${n}`,
  labels: ['vinaya/tranche:demo'],
  ...over
})

/** Three tasks: 11 relates to 12; 13 is unrelated to both. */
const live = (over: Record<number, Partial<IssueText>> = {}) =>
  new Map<number, IssueText>([11, 12, 13].map((n) => [n, text(n, over[n])]))

const recordOf = (task: number, related: number[], version = QUESTIONS): PlanReviewRecord => ({
  fingerprint: `sha256:${'a'.repeat(64)}`,
  questionVersion: version,
  taskHash: issueTextHash(text(task)),
  related: related.map((n) => ({ issue: n, hash: issueTextHash(text(n)) }))
})

const posted = (
  record: PlanReviewRecord,
  author: string | null = 'maintainer',
  marker = PLAN_REVIEW_RECORD_MARKER
) => ({
  body: `${marker}\n${renderPlanReviewRecord(record)}\n`,
  author
})

function judge(task: number, comments: RecordComment[], issues = live(), version = QUESTIONS) {
  const related = new Map(issues)
  related.delete(task)
  return judgePlanReviewRecord({
    comments,
    principals: PRINCIPALS,
    live: issues.get(task) as IssueText,
    related,
    questionVersion: version
  })
}

describe('issueTextHash', () => {
  it('ignores line endings and label order, and sees title, body and labels', () => {
    const base = text(1, { body: 'a\nb', labels: ['x', 'y'] })
    expect(issueTextHash({ ...base, body: 'a\r\nb', labels: ['y', 'x'] })).toBe(issueTextHash(base))
    expect(issueTextHash({ ...base, title: 'other' })).not.toBe(issueTextHash(base))
    expect(issueTextHash({ ...base, body: 'a\nc' })).not.toBe(issueTextHash(base))
    expect(issueTextHash({ ...base, labels: ['x'] })).not.toBe(issueTextHash(base))
  })
})

describe('the record text', () => {
  it('reads back what it rendered, under either marker prefix', () => {
    const record = recordOf(11, [13, 12])
    const body = `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord(record)}\n`
    expect(parsePlanReviewRecord(body)).toEqual({
      ...record,
      related: [...record.related].sort((a, b) => a.issue - b.issue)
    })
    expect(parsePlanReviewRecord(body.replace('vinaya:', `${COMMENT_MARKER_PREFIX.old}:`))).not.toBeNull()
    expect(parsePlanReviewRecord(body.replace('plan-review:v1', 'plan-review:v2'))).toBeNull()
  })
})

describe('judgePlanReviewRecord', () => {
  it('reads current when the task and its related tasks are as recorded', () => {
    expect(judge(11, [posted(recordOf(11, [12]))])).toEqual({ state: 'current' })
  })

  it('reads stale, naming the task, when its own title, body or labels changed', () => {
    for (const change of [{ title: 'x' }, { body: 'x' }, { labels: [] }]) {
      expect(judge(11, [posted(recordOf(11, [12]))], live({ 11: change }))).toEqual({
        state: 'stale',
        changed: [{ kind: 'task' }]
      })
    }
  })

  it('reads stale, naming the related task, when a related task changed', () => {
    expect(judge(11, [posted(recordOf(11, [12]))], live({ 12: { body: 'changed' } }))).toEqual({
      state: 'stale',
      changed: [{ kind: 'related', issue: 12 }]
    })
  })

  it("leaves an unrelated task's record current when a sibling changed, and stales both sides of a change", () => {
    const issues = live({ 12: { body: 'changed' } })
    expect(judge(13, [posted(recordOf(13, []))], issues)).toEqual({ state: 'current' })
    expect(judge(12, [posted(recordOf(12, [11]))], issues).state).toBe('stale')
    expect(judge(11, [posted(recordOf(11, [12]))], issues).state).toBe('stale')
  })

  it('reads every record stale under a new question version', () => {
    for (const task of [11, 12, 13]) {
      expect(judge(task, [posted(recordOf(task, []))], live(), '2')).toEqual({
        state: 'stale',
        changed: [{ kind: 'question-version', recorded: '1', current: '2' }]
      })
    }
  })

  it('reads a related task whose text was not available as stale, never as current', () => {
    const issues = live()
    const out = judgePlanReviewRecord({
      comments: [posted(recordOf(11, [12]))],
      principals: PRINCIPALS,
      live: issues.get(11) as IssueText,
      related: new Map(),
      questionVersion: QUESTIONS
    })
    expect(out).toEqual({ state: 'stale', changed: [{ kind: 'related-unread', issue: 12 }] })
  })

  it('reads missing for no record, a record by an untrusted author, an unauthored one and a malformed one', () => {
    expect(judge(11, [])).toEqual({ state: 'missing' })
    expect(judge(11, [{ body: 'a note', author: 'maintainer' }])).toEqual({ state: 'missing' })
    expect(judge(11, [posted(recordOf(11, [12]), 'stranger')])).toEqual({ state: 'missing' })
    expect(judge(11, [posted(recordOf(11, [12]), null)])).toEqual({ state: 'missing' })
    expect(judge(11, [{ body: `${PLAN_REVIEW_RECORD_MARKER}\nnothing here`, author: 'maintainer' }])).toEqual({
      state: 'missing'
    })
  })

  it('lets the newest trusted record win and ignores a newer untrusted one', () => {
    const old = posted(recordOf(11, [12]))
    const fresh = posted({ ...recordOf(11, [12]), taskHash: issueTextHash(text(11, { body: 'new' })) })
    const issues = live({ 11: { body: 'new' } })
    expect(judge(11, [old, fresh], issues)).toEqual({ state: 'current' })
    expect(judge(11, [fresh, old], issues).state).toBe('stale')
    expect(judge(11, [old, posted(recordOf(11, []), 'stranger')])).toEqual({ state: 'current' })
  })

  it('reads a record posted under the retired prefix', () => {
    const retired = posted(
      recordOf(11, [12]),
      'maintainer',
      PLAN_REVIEW_RECORD_MARKER.replace('vinaya:', `${COMMENT_MARKER_PREFIX.old}:`)
    )
    expect(judge(11, [retired])).toEqual({ state: 'current' })
    expect(newestPlanReviewRecord([retired], PRINCIPALS)?.questionVersion).toBe(QUESTIONS)
  })
})
