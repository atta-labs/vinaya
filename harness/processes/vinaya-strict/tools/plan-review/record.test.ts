import { describe, expect, it } from 'bun:test'
import { COMMENT_MARKER_PREFIX } from '../legacy-markers'
import {
  bodyOutsideDocumentation,
  type IssueText,
  issueJudgedPartsHash,
  issueJudgedPartsHashOutsideConflicts,
  issueReviewedPartsHash,
  issueScopeHashes,
  issueTextHash,
  issueTextHashOutsideDocumentation,
  judgePlanReviewRecord,
  newestPlanReviewRecord,
  PLAN_REVIEW_RECORD_MARKER,
  type PlanReviewRecord,
  parsePlanReviewRecord,
  type RecordComment,
  refreshPlanReviewRecord,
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

describe('the judged-parts hashes', () => {
  const edges = (conflicts: string, depends = '—') =>
    text(1, { body: `**Dependency rationale** — \`Depends-on: ${depends}\`; \`Conflicts-with: ${conflicts}\`.` })

  it('keeps the hash a published record stores covering the conflict edges, unchanged in value', () => {
    expect(issueJudgedPartsHash(edges('#41'))).not.toBe(issueJudgedPartsHash(edges('—')))
    expect(issueJudgedPartsHash(edges('#41'))).toBe(
      'sha256:232424b2060c4245d7ef23dd2511e870e4010cc2188b4ca2e1c4acb5c651daa8'
    )
  })

  it('leaves only the conflict edges out of the draft hash', () => {
    const outside = issueJudgedPartsHashOutsideConflicts
    expect(outside(edges('#41'))).toBe(outside(edges('—')))
    expect(outside(edges('—', '2'))).not.toBe(outside(edges('—')))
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

  describe('a related task changed only inside its Documentation section', () => {
    const body = (n: number, documentation: string, objective = `Do task ${n}.`) =>
      [
        '## Objectives',
        '',
        `O1. ${objective}`,
        '',
        '## Documentation',
        '',
        documentation,
        '',
        '## Test plan',
        '',
        'unit-tests-only',
        ''
      ].join('\n')
    const withDocs = (over: Record<number, Partial<IssueText>> = {}) =>
      live({
        11: { body: body(11, '- `a/eleven.md` — what it governs (O1)') },
        12: { body: body(12, '- `a/old.md` — what it governs (O1)') },
        ...over
      })
    /** Task 11's record as publication now posts it, over the given texts. */
    const newRecord = (issues: Map<number, IssueText>): PlanReviewRecord => ({
      fingerprint: `sha256:${'a'.repeat(64)}`,
      questionVersion: QUESTIONS,
      taskHash: issueTextHash(issues.get(11) as IssueText),
      related: [
        {
          issue: 12,
          hash: issueTextHash(issues.get(12) as IssueText),
          outsideDocumentation: issueTextHashOutsideDocumentation(issues.get(12) as IssueText)
        }
      ]
    })
    const oldRecord = (issues: Map<number, IssueText>): PlanReviewRecord => ({
      ...newRecord(issues),
      related: [{ issue: 12, hash: issueTextHash(issues.get(12) as IssueText) }]
    })

    it('leaves a record that names its hash outside that section current', () => {
      const before = withDocs()
      const after = withDocs({ 12: { body: body(12, '- `a/new.md` — what it governs (O1)') } })
      expect(judge(11, [posted(newRecord(before))], after)).toEqual({ state: 'current' })
    })

    it('still stales the changed task’s own record', () => {
      const before = withDocs()
      const after = withDocs({ 11: { body: body(11, '- `a/moved.md` — what it governs (O1)') } })
      expect(judge(11, [posted(newRecord(before))], after)).toEqual({ state: 'stale', changed: [{ kind: 'task' }] })
    })

    it('stales the record on a change in any other section, the title or the labels', () => {
      const before = withDocs()
      for (const change of [
        { body: body(12, '- `a/old.md` — what it governs (O1)', 'Do something else.') },
        { body: `${body(12, '- `a/new.md` — what it governs (O1)')}\nA line after the sections.` },
        { title: 'retitled' },
        { labels: [] }
      ]) {
        expect(judge(11, [posted(newRecord(before))], withDocs({ 12: change }))).toEqual({
          state: 'stale',
          changed: [{ kind: 'related', issue: 12 }]
        })
      }
    })

    it('stales a record posted before records named that hash, as before', () => {
      const before = withDocs()
      const after = withDocs({ 12: { body: body(12, '- `a/new.md` — what it governs (O1)') } })
      expect(judge(11, [posted(oldRecord(before))], after)).toEqual({
        state: 'stale',
        changed: [{ kind: 'related', issue: 12 }]
      })
      expect(judge(11, [posted(oldRecord(before))], before)).toEqual({ state: 'current' })
    })

    it('reads the new line back, and a record without it reads as it did', () => {
      const issues = withDocs()
      const rendered = `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord(newRecord(issues))}\n`
      expect(rendered).toContain('Related outside Documentation: #12 sha256:')
      expect(parsePlanReviewRecord(rendered)).toEqual(newRecord(issues))
      const without = `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord(oldRecord(issues))}\n`
      expect(without).not.toContain('Related outside Documentation')
      expect(parsePlanReviewRecord(without)).toEqual(oldRecord(issues))
    })

    it('leaves out only the section the gate’s section reader reads, keeping its heading', () => {
      const b = body(12, '- `a/old.md` — what it governs (O1)')
      expect(bodyOutsideDocumentation(b)).toBe(bodyOutsideDocumentation(body(12, 'None')))
      expect(bodyOutsideDocumentation(b)).toContain('## Documentation')
      expect(bodyOutsideDocumentation(b)).toContain('## Test plan')
      expect(bodyOutsideDocumentation('no sections')).toBe('no sections')
    })
  })

  describe('an edit outside the parts the plan review judges', () => {
    const fence = '```'
    const body = (n: number, over: Partial<Record<string, string>> = {}) =>
      [
        '## Objectives',
        '',
        over.objective ?? `O1. A reader sees task ${n} on the page.`,
        '',
        '## Surface',
        '',
        'in: src',
        'out: docs',
        '',
        '## Test plan',
        '',
        fence,
        over.testPlan ?? `bun test src/t${n}.test.ts → it renders (O1)`,
        fence,
        '',
        '## Stop conditions',
        '',
        '- The page cannot render.',
        '',
        '## Rationale',
        '',
        `**Boundary** — ${over.prose ?? `Change page ${n}.`} Pinned files: \`src/t${n}.ts\`. Out: the guide.`,
        '',
        `**Dependency rationale** — ${over.edges ?? '`Depends-on: —` `Conflicts-with: —`'}`,
        '',
        `**Parts** — ${over.parts ?? 'Part 1 (O1): write it.'}`
      ].join('\n')
    const issuesWith = (over: Record<number, Partial<IssueText>> = {}) =>
      live({
        11: { body: body(11, { edges: '`Depends-on: #12` `Conflicts-with: —`' }) },
        12: { body: body(12) },
        ...over
      })
    /** Task 11's record as publication now posts it. */
    const judgedRecord = (issues: Map<number, IssueText>): PlanReviewRecord => ({
      fingerprint: `sha256:${'a'.repeat(64)}`,
      questionVersion: QUESTIONS,
      taskHash: issueTextHash(issues.get(11) as IssueText),
      taskJudged: issueJudgedPartsHash(issues.get(11) as IssueText),
      related: [
        {
          issue: 12,
          hash: issueTextHash(issues.get(12) as IssueText),
          outsideDocumentation: issueTextHashOutsideDocumentation(issues.get(12) as IssueText),
          judged: issueJudgedPartsHash(issues.get(12) as IssueText)
        }
      ]
    })
    const legacyRecord = (issues: Map<number, IssueText>): PlanReviewRecord => {
      const { taskJudged: _t, ...rest } = judgedRecord(issues)
      return { ...rest, related: rest.related.map(({ judged: _j, ...r }) => r) }
    }

    it('leaves the record current after a prose, Parts or title edit of the task or a related task', () => {
      const before = issuesWith()
      const record = posted(judgedRecord(before))
      const edits: Array<Record<number, Partial<IssueText>>> = [
        { 11: { body: body(11, { edges: '`Depends-on: #12` `Conflicts-with: —`', prose: 'Change page 11 now.' }) } },
        { 11: { ...before.get(11), title: '[demo] 11 — Task eleven' } },
        { 12: { body: body(12, { parts: 'Part 1 (O1): write it carefully.' }) } },
        { 12: { ...before.get(12), title: '[demo] 12 — Task twelve' } }
      ]
      for (const over of edits) {
        expect(judge(11, [record], issuesWith(over))).toEqual({ state: 'current' })
      }
    })

    it('stales the record on a judged-part edit of the task or a related task', () => {
      const before = issuesWith()
      const record = posted(judgedRecord(before))
      expect(
        judge(
          11,
          [record],
          issuesWith({
            11: { body: body(11, { edges: '`Depends-on: #12` `Conflicts-with: —`', objective: 'O1. Something else.' }) }
          })
        )
      ).toEqual({ state: 'stale', changed: [{ kind: 'task' }] })
      expect(judge(11, [record], issuesWith({ 11: { body: body(11) } }))).toEqual({
        state: 'stale',
        changed: [{ kind: 'task' }]
      })
      for (const change of [
        { body: body(12, { testPlan: 'bun test src/t12.test.ts → it renders and loads (O1)' }) },
        { body: body(12, { edges: '`Depends-on: —` `Conflicts-with: #13`' }) },
        { labels: [] }
      ]) {
        expect(judge(11, [record], issuesWith({ 12: change }))).toEqual({
          state: 'stale',
          changed: [{ kind: 'related', issue: 12 }]
        })
      }
    })

    it('judges a record posted without the judged-parts hashes as before', () => {
      const before = issuesWith()
      const prose = issuesWith({
        11: { body: body(11, { edges: '`Depends-on: #12` `Conflicts-with: —`', prose: 'Change page 11 now.' }) },
        12: { body: body(12, { parts: 'Part 1 (O1): write it carefully.' }) }
      })
      expect(judge(11, [posted(legacyRecord(before))], before)).toEqual({ state: 'current' })
      expect(judge(11, [posted(legacyRecord(before))], prose)).toEqual({
        state: 'stale',
        changed: [{ kind: 'task' }, { kind: 'related', issue: 12 }]
      })
    })

    it('reads the judged-parts lines back, and a record without them reads as it did', () => {
      const issues = issuesWith()
      const rendered = `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord(judgedRecord(issues))}\n`
      expect(rendered).toContain('Task judged parts: sha256:')
      expect(rendered).toContain('Related judged parts: #12 sha256:')
      expect(parsePlanReviewRecord(rendered)).toEqual(judgedRecord(issues))
      const without = `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord(legacyRecord(issues))}\n`
      expect(without).not.toContain('judged parts')
      expect(parsePlanReviewRecord(without)).toEqual(legacyRecord(issues))
    })
  })

  describe('a Surface or an edge edit', () => {
    const fence = '```'
    const body = (n: number, over: Partial<Record<string, string>> = {}) =>
      [
        '## Objectives',
        '',
        over.objective ?? `O1. A reader sees task ${n} on the page.`,
        '',
        '## Premises',
        '',
        over.premise ?? `- \`src/t${n}.ts\` exists`,
        '',
        '## Surface',
        '',
        over.surfaceIn ?? 'in: src',
        'out: docs',
        '',
        '## Test plan',
        '',
        fence,
        over.testPlan ?? `bun test src/t${n}.test.ts → it renders (O1)`,
        fence,
        '',
        '## Stop conditions',
        '',
        over.stop ?? '- The page cannot render.',
        '',
        '## Rationale',
        '',
        `**Boundary** — Change page ${n}. Pinned files: \`${over.pinned ?? `src/t${n}.ts`}\`. Out: ${over.out ?? 'the guide.'}`,
        '',
        `**Dependency rationale** — ${over.edges ?? '`Depends-on: —` `Conflicts-with: —`'}`
      ].join('\n')
    const EDGES_11 = '`Depends-on: #12` `Conflicts-with: —`'
    const issuesWith = (over: Record<number, Partial<IssueText>> = {}) =>
      live({
        11: { body: body(11, { edges: EDGES_11 }) },
        12: { body: body(12) },
        ...over
      })
    /** Task 11's record as publication now posts it. */
    const reviewedRecord = (issues: Map<number, IssueText>): PlanReviewRecord => {
      const own = issues.get(11) as IssueText
      const other = issues.get(12) as IssueText
      return {
        fingerprint: `sha256:${'a'.repeat(64)}`,
        questionVersion: QUESTIONS,
        taskHash: issueTextHash(own),
        taskJudged: issueJudgedPartsHash(own),
        taskReviewed: { parts: issueReviewedPartsHash(own), scope: issueScopeHashes(own) },
        related: [
          {
            issue: 12,
            hash: issueTextHash(other),
            outsideDocumentation: issueTextHashOutsideDocumentation(other),
            judged: issueJudgedPartsHash(other),
            reviewed: { parts: issueReviewedPartsHash(other), scope: issueScopeHashes(other) }
          }
        ]
      }
    }
    const withoutReviewed = (record: PlanReviewRecord): PlanReviewRecord => {
      const { taskReviewed: _t, ...rest } = record
      return { ...rest, related: rest.related.map(({ reviewed: _r, ...r }) => r) }
    }

    it('a Surface or edge change alone leaves the record current', () => {
      const before = issuesWith()
      const record = posted(reviewedRecord(before))
      expect(
        judge(11, [record], issuesWith({ 11: { body: body(11, { edges: EDGES_11, surfaceIn: 'in: src, lib' }) } }))
      ).toEqual({
        state: 'current',
        accepted: [{ issue: null, parts: ['Surface'] }]
      })
      expect(judge(11, [record], issuesWith({ 11: { body: body(11) } }))).toEqual({
        state: 'current',
        accepted: [{ issue: null, parts: ['Depends-on'] }]
      })
      expect(
        judge(
          11,
          [record],
          issuesWith({ 11: { body: body(11, { edges: '`Depends-on: #12` `Conflicts-with: #13`' }) } })
        )
      ).toEqual({ state: 'current', accepted: [{ issue: null, parts: ['Conflicts-with'] }] })
      expect(judge(11, [record], issuesWith({ 12: { body: body(12, { surfaceIn: 'in: src, lib' }) } }))).toEqual({
        state: 'current',
        accepted: [{ issue: 12, parts: ['Surface'] }]
      })
      expect(
        judge(11, [record], issuesWith({ 12: { body: body(12, { edges: '`Depends-on: —` `Conflicts-with: #13`' }) } }))
      ).toEqual({ state: 'current', accepted: [{ issue: 12, parts: ['Conflicts-with'] }] })
      expect(judge(11, [record], before)).toEqual({ state: 'current' })
    })

    it('an objective, premise, test plan, stop condition, pinned file or Out clause change still makes the record stale', () => {
      const before = issuesWith()
      const record = posted(reviewedRecord(before))
      const changes: Array<Partial<Record<string, string>>> = [
        { objective: 'O1. Something else.' },
        { premise: '- `src/other.ts` exists' },
        { testPlan: 'bun test src/other.test.ts → it renders (O1)' },
        { stop: '- The page cannot load.' },
        { pinned: 'src/other.ts' },
        { out: 'the manual.' }
      ]
      for (const change of changes) {
        expect(judge(11, [record], issuesWith({ 11: { body: body(11, { edges: EDGES_11, ...change }) } }))).toEqual({
          state: 'stale',
          changed: [{ kind: 'task' }]
        })
        expect(judge(11, [record], issuesWith({ 12: { body: body(12, change) } }))).toEqual({
          state: 'stale',
          changed: [{ kind: 'related', issue: 12 }]
        })
      }
      expect(judge(11, [record], issuesWith({ 11: { ...before.get(11), labels: [] } }))).toEqual({
        state: 'stale',
        changed: [{ kind: 'task' }]
      })
      expect(
        judge(11, [record], issuesWith({ 11: { body: body(11, { surfaceIn: 'in: lib', objective: 'O1. Other.' }) } }))
      ).toEqual({ state: 'stale', changed: [{ kind: 'task' }] })
    })

    it('a record without the reviewed parts hash is judged as before', () => {
      const before = issuesWith()
      const record = posted(withoutReviewed(reviewedRecord(before)))
      expect(judge(11, [record], before)).toEqual({ state: 'current' })
      expect(
        judge(11, [record], issuesWith({ 11: { body: body(11, { edges: EDGES_11, surfaceIn: 'in: lib' }) } }))
      ).toEqual({
        state: 'stale',
        changed: [{ kind: 'task' }]
      })
      expect(judge(11, [record], issuesWith({ 12: { body: body(12, { surfaceIn: 'in: lib' }) } }))).toEqual({
        state: 'stale',
        changed: [{ kind: 'related', issue: 12 }]
      })
    })

    it('reads the reviewed parts lines back, and a record without them reads as it did', () => {
      const issues = issuesWith()
      const rendered = `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord(reviewedRecord(issues))}\n`
      expect(rendered).toContain('Task reviewed parts: sha256:')
      expect(rendered).toContain('Related scope parts: #12 sha256:')
      expect(parsePlanReviewRecord(rendered)).toEqual(reviewedRecord(issues))
      const half = rendered.split('\n').filter((l) => !l.startsWith('Task scope parts'))
      expect(parsePlanReviewRecord(half.join('\n'))?.taskReviewed).toBeUndefined()
    })
  })

  describe('refreshPlanReviewRecord', () => {
    const repaired = text(11, { body: 'Body of task 11, repaired' })

    it('keeps the fingerprint and question version and restates every hash against the given texts', () => {
      const refreshed = refreshPlanReviewRecord(recordOf(11, [12]), repaired, live())
      expect(refreshed?.fingerprint).toBe(recordOf(11, [12]).fingerprint)
      expect(refreshed?.questionVersion).toBe(QUESTIONS)
      expect(refreshed?.taskHash).toBe(issueTextHash(repaired))
      const issues = live()
      issues.set(11, repaired)
      expect(judge(11, [posted(refreshed as PlanReviewRecord)], issues)).toEqual({ state: 'current' })
    })

    it('refuses to vouch for a related task whose text was not given', () => {
      expect(refreshPlanReviewRecord(recordOf(11, [12]), repaired, new Map())).toBeNull()
    })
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

describe('a record of a plan approved by the configuration', () => {
  const line = 'Approved by: configuration (planning.autoApprove), plan review round 3'
  const record = { ...recordOf(11, [12]), configurationRound: 3 }
  const body = (r: PlanReviewRecord) => `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord(r)}\n`

  it('names the key and the round, and is read back', () => {
    expect(renderPlanReviewRecord(record).split('\n')).toContain(line)
    expect(parsePlanReviewRecord(body(record))?.configurationRound).toBe(3)
  })

  it('keeps the line through a refresh', () => {
    const refreshed = refreshPlanReviewRecord(record, text(11), live())
    expect(refreshed?.configurationRound).toBe(3)
    expect(renderPlanReviewRecord(refreshed as PlanReviewRecord)).toContain(line)
  })

  it('without it is rendered as before', () => {
    const plain = recordOf(11, [12])
    expect(renderPlanReviewRecord(plain)).toBe(
      renderPlanReviewRecord(record)
        .split('\n')
        .filter((l) => l !== line)
        .join('\n')
    )
    expect(renderPlanReviewRecord(plain)).not.toContain('Approved by')
    expect(parsePlanReviewRecord(body(plain))).not.toHaveProperty('configurationRound')
  })
})
