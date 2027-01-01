import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLAN_DRAFTS_DIRNAME } from '@harness/kernel/run-paths'
import { readStoredPlanDraft, submitPlanDraft } from '../../thinking/planner/tools/planner-operations'
import {
  canonicalDraft,
  draftFingerprint,
  draftFromIssues,
  parsePlanDraft,
  resolveDraftEdges,
  type PlanDraft
} from './draft'
import { draftFilePath, readPlanDraft, writePlanDraft } from './store'

const REVISION = 'a'.repeat(40)

const rationale = (edges: string) => `**Dependency rationale** — ${edges}\n\n**Next** — x`

function draft(over: Partial<PlanDraft> = {}): PlanDraft {
  return {
    schemaVersion: 1,
    tranche: 'sample-plan',
    revision: REVISION,
    reviewQuestionVersion: 'q1',
    tasks: [
      {
        number: 1,
        issue: null,
        title: 'First',
        body: rationale('`Depends-on: —` `Conflicts-with: —`'),
        labels: ['b', 'a']
      },
      {
        number: 2,
        issue: null,
        title: 'Second',
        body: rationale('`Depends-on: 1, #2291` `Conflicts-with: 3`'),
        labels: ['a']
      },
      { number: 3, issue: null, title: 'Third', body: rationale('`Depends-on: 1`'), labels: [] }
    ],
    scope: [
      { item: 'Alpha', disposition: { kind: 'delivered', task: 1 } },
      { item: 'Beta', disposition: { kind: 'left-out', reason: 'later' } }
    ],
    ...over
  }
}

const clone = (d: PlanDraft): PlanDraft => JSON.parse(JSON.stringify(d)) as PlanDraft

describe('draftFingerprint', () => {
  it('gives the same fingerprint for the same draft', () => {
    expect(draftFingerprint(draft())).toBe(draftFingerprint(draft()))
    expect(draftFingerprint(draft())).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('does not change with key order, task order, label order, scope order or line endings', () => {
    const base = draft()
    const reordered = clone(base)
    reordered.tasks.reverse()
    reordered.scope.reverse()
    for (const t of reordered.tasks) t.labels.reverse()
    const keyShuffled = JSON.parse(
      JSON.stringify(reordered, [
        'scope',
        'tasks',
        'labels',
        'body',
        'title',
        'issue',
        'number',
        'item',
        'disposition',
        'kind',
        'task',
        'reason',
        'reviewQuestionVersion',
        'revision',
        'tranche',
        'schemaVersion'
      ])
    ) as PlanDraft
    expect(draftFingerprint(keyShuffled)).toBe(draftFingerprint(base))

    const crlf = clone(base)
    crlf.tasks[0]!.body = crlf.tasks[0]!.body.replace(/\n/g, '\r\n')
    expect(draftFingerprint(crlf)).toBe(draftFingerprint(base))
  })

  it('does not change when a task records the Issue it was published as', () => {
    const base = draft()
    const published = clone(base)
    published.tasks[0]!.issue = 41
    published.tasks[2]!.issue = 43
    expect(draftFingerprint(published)).toBe(draftFingerprint(base))
    expect(canonicalDraft(published)).toBe(canonicalDraft(base))
  })

  it('changes with one character of a task body, title or label', () => {
    const base = draftFingerprint(draft())
    const body = clone(draft())
    body.tasks[2]!.body += '.'
    const title = clone(draft())
    title.tasks[0]!.title = 'Firsts'
    const labels = clone(draft())
    labels.tasks[1]!.labels = ['b']
    for (const changed of [body, title, labels]) expect(draftFingerprint(changed)).not.toBe(base)
  })

  it('changes with the task list, the scope, the revision and the review question version', () => {
    const base = draftFingerprint(draft())
    const fewer = clone(draft())
    fewer.tasks = fewer.tasks.slice(0, 2)
    fewer.scope = [fewer.scope[1]!]
    const renumbered = clone(draft())
    renumbered.tasks[2]!.number = 4
    const scope = clone(draft())
    scope.scope[1] = { item: 'Beta', disposition: { kind: 'delivered', task: 2 } }
    const revision = clone(draft())
    revision.revision = 'b'.repeat(40)
    const question = clone(draft())
    question.reviewQuestionVersion = 'q2'
    for (const changed of [fewer, renumbered, scope, revision, question]) {
      expect(draftFingerprint(changed)).not.toBe(base)
    }
  })

  it('stores the document a plan was cut from and changes with it, and a draft with none keeps its fingerprint', () => {
    const base = draftFingerprint(draft())
    const cut = draft({ scopeDocument: 'Alpha, then Beta.\n' })
    expect(parsePlanDraft(cut).ok).toBe(true)
    expect(draftFingerprint(cut)).not.toBe(base)
    expect(draftFingerprint(draft({ scopeDocument: 'Alpha, then Beta.\r\n' }))).toBe(draftFingerprint(cut))
    expect(draftFingerprint(draft({ scopeDocument: 'Alpha.' }))).not.toBe(draftFingerprint(cut))
    expect(canonicalDraft(draft())).not.toContain('scopeDocument')
  })

  it('stores a head and changes with it, and a draft with no head keeps its fingerprint', () => {
    const base = draftFingerprint(draft())
    const headed = draft({ head: 'c'.repeat(40) })
    expect(parsePlanDraft(headed).ok).toBe(true)
    expect(draftFingerprint(headed)).not.toBe(base)
    expect(draftFingerprint(draft({ head: 'd'.repeat(40) }))).not.toBe(draftFingerprint(headed))
    expect(draftFingerprint(draft({ head: undefined }))).toBe(base)
    expect(canonicalDraft(draft())).not.toContain('"head"')
    expect(parsePlanDraft({ ...draft(), head: 'short' }).ok).toBe(false)
  })

  it('serializes in one fixed order', () => {
    expect(canonicalDraft(draft())).toBe(canonicalDraft(clone(draft())))
    expect(canonicalDraft(draft()).startsWith('{"reviewQuestionVersion":"q1","revision":')).toBe(true)
  })
})

describe('parsePlanDraft', () => {
  it('accepts a whole draft', () => {
    expect(parsePlanDraft(draft()).ok).toBe(true)
  })

  it('refuses a duplicate task number, an unheld delivering task, a short revision and an unknown key', () => {
    const dup = clone(draft())
    dup.tasks[1]!.number = 1
    expect(parsePlanDraft(dup).ok).toBe(false)
    const missing = clone(draft())
    missing.scope[0] = { item: 'Alpha', disposition: { kind: 'delivered', task: 9 } }
    expect(parsePlanDraft(missing).ok).toBe(false)
    expect(parsePlanDraft({ ...draft(), revision: 'abc' }).ok).toBe(false)
    expect(parsePlanDraft({ ...draft(), extra: 1 }).ok).toBe(false)
    expect(parsePlanDraft('nope').ok).toBe(false)
  })
})

describe('a single-Issue draft', () => {
  const one = (over: Partial<PlanDraft> = {}): PlanDraft => ({
    ...draft(),
    tasks: [{ number: 1, issue: null, title: 'Fix one thing', body: rationale('`Depends-on: —`'), labels: ['a'] }],
    scope: [{ item: 'Alpha', disposition: { kind: 'delivered', task: 1 } }],
    singleIssue: true,
    ...over
  })

  it('parses with one task, and refuses two, a tranche title and a tranche label', () => {
    expect(parsePlanDraft(one()).ok).toBe(true)
    expect(parsePlanDraft(one({ tasks: draft().tasks })).ok).toBe(false)
    const titled = one()
    titled.tasks[0]!.title = '[sample-plan] 1 — Fix one thing'
    expect(parsePlanDraft(titled).ok).toBe(false)
    const labelled = one()
    labelled.tasks[0]!.labels = ['vinaya/tranche:sample-plan']
    expect(parsePlanDraft(labelled).ok).toBe(false)
  })

  it('changes the fingerprint with the mark, and leaves it unchanged by the recorded start of publication', () => {
    const marked = one()
    const { singleIssue: _mark, ...unmarked } = marked
    expect(draftFingerprint(marked)).not.toBe(draftFingerprint(unmarked as PlanDraft))
    expect(draftFingerprint({ ...marked, publicationStartedAt: '2026-01-01T00:00:00.000Z' })).toBe(
      draftFingerprint(marked)
    )
  })

  it('leaves the fingerprint of a draft without the mark as it was', () => {
    expect(canonicalDraft(draft())).not.toContain('singleIssue')
  })
})

describe('draftFromIssues', () => {
  const issue = (number: number, title: string, body = 'Body') => ({ number, title, body, labels: ['x'] })

  it("builds a draft from a tranche's task Issues, keeping each Issue number beside its task number", () => {
    const r = draftFromIssues({
      tranche: 'sample-plan',
      revision: REVISION,
      reviewQuestionVersion: 'q1',
      issues: [
        issue(2302, '[sample-plan] 2 — Second', rationale('`Depends-on: 1`')),
        issue(2301, '[sample-plan] 1 — First')
      ]
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.draft.tasks.map((t) => [t.number, t.issue, t.title])).toEqual([
      [1, 2301, 'First'],
      [2, 2302, 'Second']
    ])
    expect(readbackEqual(r.draft)).toBe(true)
  })

  it('builds a one-task draft from one standalone Issue', () => {
    const r = draftFromIssues({
      tranche: 'solo',
      revision: REVISION,
      reviewQuestionVersion: 'q1',
      issues: [issue(77, 'A plain title')]
    })
    expect(r.ok).toBe(true)
    if (r.ok)
      expect(r.draft.tasks).toEqual([{ number: 1, issue: 77, title: 'A plain title', body: 'Body', labels: ['x'] }])
  })

  it('refuses an Issue of another tranche or with a lettered task id', () => {
    const base = { tranche: 'sample-plan', revision: REVISION, reviewQuestionVersion: 'q1' }
    expect(draftFromIssues({ ...base, issues: [issue(1, '[other] 1 — A'), issue(2, '[sample-plan] 2 — B')] }).ok).toBe(
      false
    )
    expect(
      draftFromIssues({ ...base, issues: [issue(1, '[sample-plan] 7a — A'), issue(2, '[sample-plan] 2 — B')] }).ok
    ).toBe(false)
  })
})

function readbackEqual(d: PlanDraft): boolean {
  const again = parsePlanDraft(JSON.parse(JSON.stringify(d)))
  return again.ok && draftFingerprint(again.draft) === draftFingerprint(d)
}

describe('resolveDraftEdges', () => {
  it('resolves bare numbers inside the draft and keeps `#<n>` a published Issue', () => {
    const edges = resolveDraftEdges(draft())
    const second = edges.find((e) => e.task === 2)!
    expect(second.dependsOnTasks).toEqual([1])
    expect(second.dependsOnIssues).toEqual([2291])
    expect(second.conflictsWithTasks).toEqual([3])
    expect(second.unknownTasks).toEqual([])
  })

  it('never reads task 5 and Issue #5 as the same edge', () => {
    const d = clone(draft())
    d.tasks[0]!.body = rationale('`Depends-on: 5, #5`')
    const first = resolveDraftEdges(d).find((e) => e.task === 1)!
    expect(first.dependsOnTasks).toEqual([5])
    expect(first.dependsOnIssues).toEqual([5])
    expect(first.unknownTasks).toEqual([5])
  })

  it('reads `<own-slug> <n>` as a task of the draft, exactly as the bare number, and keeps another slug apart', () => {
    const d = clone(draft())
    d.tasks[0]!.body = rationale('`Depends-on: sample-plan 2, other-plan 4` `Conflicts-with: sample-plan 9`')
    const bare = clone(draft())
    bare.tasks[0]!.body = rationale('`Depends-on: 2, other-plan 4` `Conflicts-with: 9`')
    const first = resolveDraftEdges(d).find((e) => e.task === 1)!
    expect(first).toEqual(resolveDraftEdges(bare).find((e) => e.task === 1)!)
    expect(first.dependsOnTasks).toEqual([2])
    expect(first.conflictsWithTasks).toEqual([9])
    expect(first.unknownTasks).toEqual([9])
    expect(first.otherTranche).toEqual(['other-plan 4'])
  })

  it('sets a cross-tranche edge apart', () => {
    const d = clone(draft())
    d.tasks[0]!.body = rationale('`Depends-on: other-plan 4`')
    expect(resolveDraftEdges(d).find((e) => e.task === 1)!.otherTranche).toEqual(['other-plan 4'])
  })
})

describe('closed tasks of a draft', () => {
  const closed = { closedTasks: [{ number: 7, issue: 70 }] }
  const withEdge = (edge: string): PlanDraft =>
    draft({
      ...closed,
      tasks: [{ number: 1, issue: null, title: 'First', body: rationale(`\`Depends-on: ${edge}\``), labels: [] }]
    })

  it('resolves a bare number and an own-slug number naming a closed task without an unknown task', () => {
    for (const edge of ['7', 'sample-plan 7']) {
      const edges = resolveDraftEdges(withEdge(edge))[0]!
      expect(edges.dependsOnTasks).toEqual([7])
      expect(edges.unknownTasks).toEqual([])
    }
  })

  it('still names a number with no Issue, open or closed, as a task the draft does not hold', () => {
    expect(resolveDraftEdges(withEdge('8'))[0]!.unknownTasks).toEqual([8])
    const hand = withEdge('7')
    delete hand.closedTasks
    expect(resolveDraftEdges(hand)[0]!.unknownTasks).toEqual([7])
  })

  it('leaves the fingerprint as the draft without them gives it, and parses a draft without the field', () => {
    const base = draft()
    expect(draftFingerprint(draft(closed))).toBe(draftFingerprint(base))
    expect(parsePlanDraft(base).ok).toBe(true)
    expect(parsePlanDraft(draft(closed)).ok).toBe(true)
  })

  it('refuses a closed task whose number an open task already holds', () => {
    expect(parsePlanDraft(draft({ closedTasks: [{ number: 1, issue: 70 }] })).ok).toBe(false)
  })

  it('builds the closed tasks from closed Issues of the same tranche only, never as tasks', () => {
    const issue = (number: number, title: string) => ({ number, title, body: 'x', labels: [] })
    const built = draftFromIssues({
      tranche: 'sample-plan',
      revision: REVISION,
      reviewQuestionVersion: 'q1',
      issues: [issue(12, '[sample-plan] 2 — Open')],
      closedIssues: [issue(11, '[sample-plan] 1 — Done'), issue(90, '[other] 1 — Elsewhere'), issue(91, 'No title')]
    })
    expect(built.ok).toBe(true)
    if (built.ok) {
      expect(built.draft.tasks.map((t) => t.number)).toEqual([2])
      expect(built.draft.closedTasks).toEqual([{ number: 1, issue: 11 }])
    }
  })
})

describe('the draft store', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'plan-draft-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps one draft per tranche slug and replaces it on resubmission', () => {
    const first = draft()
    writePlanDraft(dir, first)
    expect(readPlanDraft(dir, 'sample-plan')).toEqual(first)

    const second = clone(first)
    second.reviewQuestionVersion = 'q2'
    writePlanDraft(dir, second)
    expect(readPlanDraft(dir, 'sample-plan')?.reviewQuestionVersion).toBe('q2')

    writePlanDraft(dir, draft({ tranche: 'other-plan' }))
    expect(readPlanDraft(dir, 'sample-plan')?.reviewQuestionVersion).toBe('q2')
    expect(readPlanDraft(dir, 'other-plan')?.reviewQuestionVersion).toBe('q1')
    expect(readPlanDraft(dir, 'absent')).toBeNull()
  })

  it('stores under the run folder in a plan scope, with fixed key order', () => {
    const file = writePlanDraft(dir, draft())
    expect(file).toBe(draftFilePath(dir, 'sample-plan'))
    expect(file).toBe(join(dir, PLAN_DRAFTS_DIRNAME, 'sample-plan', 'draft.json'))
    const text = readFileSync(file, 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    expect(Object.keys(JSON.parse(text))).toEqual([
      'reviewQuestionVersion',
      'revision',
      'schemaVersion',
      'scope',
      'tasks',
      'tranche'
    ])
    expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false)
  })

  it('refuses a slug that is not a safe path segment', () => {
    expect(() => draftFilePath(dir, '../escape')).toThrow()
  })

  it('submits and reads back through the planner operations, fingerprint included', async () => {
    const out = await submitPlanDraft(draft(), dir)
    expect(out).toEqual({ ok: true, tranche: 'sample-plan', fingerprint: draftFingerprint(draft()), tasks: 3 })
    const read = readStoredPlanDraft('sample-plan', dir)
    expect(read.ok && read.fingerprint).toBe(draftFingerprint(draft()))
    expect(readStoredPlanDraft('nothing', dir).ok).toBe(false)
    expect(readStoredPlanDraft('../x', dir).ok).toBe(false)
    expect((await submitPlanDraft({ tranche: 'x' }, dir)).ok).toBe(false)
  })
})
