import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { TaskToolErrorSchema } from '@harness/kernel/tools/catalog/task-tools'
import { makeCheckError } from '@harness/workflow/tools/task-contract/forge/forge-write'
import { parsePlanDraft } from '@harness/workflow/tools/plan-draft/draft'
import {
  PLANNER_TOOL_ENTRIES,
  PLANNER_TOOL_NAMES,
  plannerToolHandlers,
  type PlannerOperations,
  realPlannerOperations
} from './planner-tools'

const finding = (check: string) => makeCheckError(check, `${check} message`, `${check} recovery`)

/** Operations that record what they were called with and answer what a test says. */
function stubOps(
  over: Partial<PlannerOperations> = {}
): PlannerOperations & { calls: { op: string; arg: unknown; body?: string }[] } {
  const calls: { op: string; arg: unknown; body?: string }[] = []
  const bodyOf = (args: string[]) => {
    const i = args.indexOf('--body-file')
    return i >= 0 ? readFileSync(args[i + 1] as string, 'utf8') : undefined
  }
  const ops: PlannerOperations = {
    createIssue: async (input) => {
      calls.push({ op: 'create', arg: input, body: bodyOf(input.ghArgs) })
      return {
        ok: true,
        written: !input.validateOnly,
        url: input.validateOnly ? '' : 'https://example.test/issues/7',
        renderSkipped: null,
        warnings: []
      }
    },
    editIssue: async (input) => {
      calls.push({ op: 'edit', arg: input, body: bodyOf(input.args) })
      return {
        ok: true,
        written: !input.validateOnly,
        url: input.validateOnly ? '' : 'https://example.test/issues/9',
        renderSkipped: null,
        warnings: []
      }
    },
    editObjectives: async (args) => {
      calls.push({ op: 'objectives', arg: args })
      return { ok: true, version: 'v2', url: 'https://example.test/issues/9#c', supersedeUrl: null }
    },
    editDocumentation: async (input) => {
      calls.push({ op: 'documentation', arg: input })
      return { ok: true, briefUrl: 'https://example.test/issues/9#brief', recordUrl: 'https://example.test/issues/9#r' }
    },
    printIssueSurface: (args) => {
      calls.push({ op: 'surface', arg: args, body: bodyOf(args) })
      return { ok: true, set: { forced: [] } as never, json: false, text: 'surface text' }
    },
    renderBrief: async (input) => {
      calls.push({ op: 'brief', arg: input })
      return { ok: true, brief: '# brief', waiting: [] }
    },
    submitPlanDraft: (input) => {
      calls.push({ op: 'draft-submit', arg: input })
      return { ok: true, tranche: 'sample-plan', fingerprint: 'sha256:abc', tasks: 1 }
    },
    draftPlanFromIssues: (input) => {
      calls.push({ op: 'draft-from-issues', arg: input })
      return { ok: true, tranche: input.tranche ?? `issue-${input.issue}`, fingerprint: 'sha256:def', tasks: 1 }
    },
    readPlanDraft: (tranche) => {
      calls.push({ op: 'draft-read', arg: tranche })
      return { ok: false, message: `no draft is stored for tranche "${tranche}" on this machine` }
    },
    checkPlanDraft: async (tranche) => {
      calls.push({ op: 'draft-check', arg: tranche })
      return { ok: false, message: `no draft is stored for tranche "${tranche}" on this machine` }
    },
    previewPlanDraft: async (tranche, task) => {
      calls.push({ op: 'draft-preview', arg: { tranche, task } })
      return { ok: false, message: `no draft is stored for tranche "${tranche}" on this machine` }
    },
    startPlanReview: async (tranche) => {
      calls.push({ op: 'review-start', arg: tranche })
      return {
        ok: false,
        reason: 'no_draft',
        findings: [{ check: 'plan-review', message: 'no draft is stored', recovery: 'Submit the draft first.' }]
      }
    },
    planReviewStatus: (tranche) => {
      calls.push({ op: 'review-status', arg: tranche })
      return {
        ok: false,
        findings: [{ check: 'plan-review', message: 'no draft is stored', recovery: 'Submit the draft first.' }]
      }
    },
    decidePlanReview: (input) => {
      calls.push({ op: 'review-decide', arg: input })
      return {
        ok: false,
        findings: [{ check: 'plan-review', message: 'the round limit is not reached', recovery: 'Start a round.' }]
      }
    },
    approvePlanReview: (input) => {
      calls.push({ op: 'review-approve', arg: input })
      return {
        ok: false,
        findings: [{ check: 'plan-review', message: 'the latest review round did not approve', recovery: 'Review.' }]
      }
    },
    publishPlan: async (input) => {
      calls.push({ op: 'publish', arg: input })
      return {
        ok: false,
        findings: [makeCheckError('plan-publish', 'the draft is not approved', 'Review it first.')],
        warnings: [],
        published: []
      }
    },
    ...over
  }
  return Object.assign(ops, { calls })
}

const call = (ops: PlannerOperations, name: (typeof PLANNER_TOOL_NAMES)[number], input: unknown) =>
  plannerToolHandlers(ops)[name](input, { caller: null })

const refusalFindings = (r: Awaited<ReturnType<typeof call>>) => {
  if (r.ok) throw new Error('expected a refusal')
  expect(TaskToolErrorSchema.safeParse(r.error).success).toBe(true)
  expect(r.error.kind).toBe('validation')
  return JSON.parse(r.error.detail as string) as { check: string; message: string; recovery: string }[]
}

it('says in a refusal that another operation holds the plan', async () => {
  const ops = stubOps({
    publishPlan: async () => ({
      ok: false,
      findings: [makeCheckError('plan-publish', 'the plan is being written', 'Retry.')],
      warnings: [],
      published: [],
      busy: true
    })
  })
  const r = await call(ops, 'plan_publish', { tranche: 'sample-plan' })
  expect(refusalFindings(r)).toMatchObject([{ message: 'the plan is being written', busy: true }])
})

const DRAFT = {
  schemaVersion: 1,
  tranche: 'sample-plan',
  revision: 'a'.repeat(40),
  reviewQuestionVersion: 'q1',
  tasks: [{ number: 1, issue: null, title: 'First', body: 'Body', labels: ['vinaya/tranche:sample-plan'] }],
  scope: [{ item: 'Everything', disposition: { kind: 'delivered', task: 1 } }]
}

describe('the plan draft tools', () => {
  it('binds each correction submission to the last draft the correcting seat wrote', async () => {
    const fingerprints: (string | undefined)[] = []
    const ops = stubOps({
      submitPlanDraft: (_draft, expected) => {
        fingerprints.push(expected)
        return { ok: true, tranche: DRAFT.tranche, fingerprint: 'sha256:next', tasks: 1 }
      }
    })
    const handlers = plannerToolHandlers(ops, { tranche: DRAFT.tranche, fingerprint: 'sha256:original' })
    const submit = (input: unknown) => handlers.plan_draft_submit(input, { caller: null })
    expect((await submit({ ...DRAFT, tranche: 'other-plan' })).ok).toBe(false)
    expect((await handlers.plan_draft_from_issues({ tranche: DRAFT.tranche }, { caller: null })).ok).toBe(false)
    expect((await submit({ ...DRAFT, expectedFingerprint: 'sha256:override' })).ok).toBe(true)
    expect((await submit(DRAFT)).ok).toBe(true)
    expect(fingerprints).toEqual(['sha256:original', 'sha256:next'])
  })

  it('plan_draft_submit hands a whole draft to the store and returns its fingerprint', async () => {
    const ops = stubOps()
    const r = await call(ops, 'plan_draft_submit', DRAFT)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.result).toEqual({ tranche: 'sample-plan', fingerprint: 'sha256:abc', tasks: 1 })
    expect(ops.calls.map((c) => c.op)).toEqual(['draft-submit'])
  })

  it('plan_draft_submit accepts a one-task draft marked as a single Issue and refuses the mark on two tasks', async () => {
    const single = { ...DRAFT, singleIssue: true, tasks: [{ ...DRAFT.tasks[0], labels: [] }] }
    const ops = stubOps({
      submitPlanDraft: (input) => {
        const parsed = parsePlanDraft(input)
        return parsed.ok
          ? { ok: true, tranche: parsed.draft.tranche, fingerprint: 'sha256:abc', tasks: parsed.draft.tasks.length }
          : { ok: false, errors: parsed.errors }
      }
    })
    expect((await call(ops, 'plan_draft_submit', single)).ok).toBe(true)
    const two = { ...single, tasks: [...single.tasks, { ...single.tasks[0], number: 2 }] }
    expect((await call(ops, 'plan_draft_submit', two)).ok).toBe(false)
  })

  it('task_issue_create refuses a body with no tranche label, naming the draft path, while validate-only still grades it', async () => {
    const created = refusalFindings(await call(realPlannerOperations, 'task_issue_create', { title: 'T', body: 'B' }))
    expect(created.map((f) => f.check)).toEqual(['plan-publish-only'])
    expect(created[0]?.message).toContain('plan_publish')
    expect(created[0]?.recovery).toContain('plan_draft_submit')
    // (the finding is read back from the tool's JSON detail, where it is `recovery`)
    // `task_issue_validate` reaches the library as a validate-only create, which the library still grades
    const ops = stubOps()
    expect((await call(ops, 'task_issue_validate', { mode: 'create', body: 'B' })).ok).toBe(true)
    expect(ops.calls[0]).toMatchObject({ op: 'create', arg: { validateOnly: true } })
  })

  it('plan_draft_submit refuses a malformed draft before it reaches the store', async () => {
    const ops = stubOps()
    const r = await call(ops, 'plan_draft_submit', { ...DRAFT, revision: 'main' })
    expect(r.ok).toBe(false)
    expect(refusalFindings(r)[0]?.check).toBe('tool-input')
    expect(ops.calls).toEqual([])
  })

  it('plan_draft_submit refuses a scope item delivered by a task the draft lacks', async () => {
    const r = await call(stubOps(), 'plan_draft_submit', {
      ...DRAFT,
      scope: [{ item: 'X', disposition: { kind: 'delivered', task: 9 } }]
    })
    expect(r.ok).toBe(false)
  })

  it('plan_draft_from_issues is listed and served, for a tranche or one Issue, and returns the fingerprint', async () => {
    expect(PLANNER_TOOL_NAMES).toContain('plan_draft_from_issues')
    expect(PLANNER_TOOL_ENTRIES.map((e) => e.name)).toContain('plan_draft_from_issues')
    const ops = stubOps()
    const byTranche = await call(ops, 'plan_draft_from_issues', { tranche: 'sample-plan' })
    const byIssue = await call(ops, 'plan_draft_from_issues', { issue: 12 })
    expect(byTranche.ok && byTranche.result).toEqual({ tranche: 'sample-plan', fingerprint: 'sha256:def', tasks: 1 })
    expect(byIssue.ok && byIssue.result).toEqual({ tranche: 'issue-12', fingerprint: 'sha256:def', tasks: 1 })
    expect(ops.calls.map((c) => c.arg)).toEqual([{ tranche: 'sample-plan' }, { issue: 12 }])
  })

  it('plan_draft_from_issues refuses both addresses and neither before reaching the forge', async () => {
    const ops = stubOps()
    for (const input of [{}, { tranche: 'sample-plan', issue: 12 }]) {
      const r = await call(ops, 'plan_draft_from_issues', input)
      expect(r.ok).toBe(false)
      expect(refusalFindings(r)[0]?.check).toBe('tool-input')
    }
    expect(ops.calls).toEqual([])
  })

  it('plan_draft_from_issues returns each reason the operation refused with', async () => {
    const r = await call(
      stubOps({ draftPlanFromIssues: () => ({ ok: false, errors: ['Issue #9 could not be read'] }) }),
      'plan_draft_from_issues',
      { issue: 9 }
    )
    expect(r.ok).toBe(false)
    expect(refusalFindings(r)[0]).toMatchObject({ check: 'plan-draft', message: 'Issue #9 could not be read' })
  })

  it('plan_draft_read returns the stored draft and its fingerprint, and refuses an absent one', async () => {
    const present = await call(
      stubOps({ readPlanDraft: () => ({ ok: true, draft: DRAFT as never, fingerprint: 'sha256:abc' }) }),
      'plan_draft_read',
      { tranche: 'sample-plan' }
    )
    expect(present.ok).toBe(true)
    if (present.ok) expect(present.result).toEqual({ draft: DRAFT, fingerprint: 'sha256:abc' })
    const absent = await call(stubOps(), 'plan_draft_read', { tranche: 'sample-plan' })
    expect(absent.ok).toBe(false)
    expect(refusalFindings(absent)[0]?.check).toBe('plan-draft')
  })
})

describe('the plan draft check and preview tools', () => {
  const blocking = finding('plan-draft-collision')
  const warning = makeCheckError('plan-draft-collision', 'only a warning', 'no action', 'warning')

  it('are on the Planner seat', () => {
    expect(PLANNER_TOOL_NAMES).toContain('plan_draft_check')
    expect(PLANNER_TOOL_NAMES).toContain('plan_draft_preview')
    expect(PLANNER_TOOL_ENTRIES.map((e) => e.name)).toContain('plan_draft_check')
    expect(PLANNER_TOOL_ENTRIES.map((e) => e.name)).toContain('plan_draft_preview')
  })

  it('plan_draft_check refuses a blocking finding as validation errors carrying check, message and recovery', async () => {
    const r = await call(
      stubOps({
        checkPlanDraft: async () => ({
          ok: true,
          report: {
            fingerprint: 'sha256:abc',
            tasks: [{ task: 2, findings: [blocking] }],
            cross: [finding('plan-draft-cycle')],
            coverage: [finding('plan-draft-scope')],
            blocking: true
          }
        })
      }),
      'plan_draft_check',
      { tranche: 'sample-plan' }
    )
    const findings = refusalFindings(r)
    expect(findings.map((f) => f.check)).toEqual(['plan-draft-collision', 'plan-draft-cycle', 'plan-draft-scope'])
    expect(findings[0]?.message).toBe('task 2: plan-draft-collision message')
    expect(findings.every((f) => f.recovery.length > 0)).toBe(true)
  })

  it('plan_draft_check succeeds with the warnings when nothing blocks', async () => {
    const r = await call(
      stubOps({
        checkPlanDraft: async () => ({
          ok: true,
          report: {
            fingerprint: 'sha256:abc',
            tasks: [{ task: 1, findings: [warning] }],
            cross: [],
            coverage: [],
            blocking: false
          }
        })
      }),
      'plan_draft_check',
      { tranche: 'sample-plan' }
    )
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect((r.result as { fingerprint: string }).fingerprint).toBe('sha256:abc')
      expect((r.result as { warnings: unknown[] }).warnings).toHaveLength(1)
    }
  })

  it('reports a check that could not run as infrastructure without findings', async () => {
    const reason = 'Could not read repository label `vinaya/tier:1`: forge read timed out'
    const answer = await call(
      stubOps({
        checkPlanDraft: async () => {
          throw new Error(reason)
        }
      }),
      'plan_draft_check',
      { tranche: 'sample-plan' }
    )
    expect(answer).toEqual({ ok: false, error: { kind: 'infrastructure', message: reason } })
  })

  it('plan_draft_check refuses an absent draft, naming the check and the fix', async () => {
    const f = refusalFindings(await call(stubOps(), 'plan_draft_check', { tranche: 'sample-plan' }))
    expect(f[0]?.check).toBe('plan-draft')
    expect(f[0]?.recovery).toContain('plan_draft_submit')
  })

  it('plan_draft_preview returns each task’s exact Issue and brief with its waiting reasons', async () => {
    const ops = stubOps({
      previewPlanDraft: async () => ({
        ok: true,
        preview: {
          fingerprint: 'sha256:abc',
          revision: 'a'.repeat(40),
          findings: [],
          ok: true,
          tasks: [
            {
              task: 2,
              issue: { title: '[sample-plan] 2 — Second', body: 'Body', labels: ['vinaya/tranche:sample-plan'] },
              brief: '# brief',
              waiting: ['dependency 1 has not merged'],
              findings: []
            }
          ]
        }
      })
    })
    const r = await call(ops, 'plan_draft_preview', { tranche: 'sample-plan', task: 2 })
    expect(r.ok).toBe(true)
    if (r.ok) {
      const result = r.result as { tasks: { task: number; brief: string; waiting: string[] }[] }
      expect(result.tasks[0]).toMatchObject({ task: 2, brief: '# brief', waiting: ['dependency 1 has not merged'] })
    }
  })

  it('plan_draft_preview refuses a task that cannot render as validation errors', async () => {
    const r = await call(
      stubOps({
        previewPlanDraft: async () => ({
          ok: true,
          preview: {
            fingerprint: 'sha256:abc',
            revision: 'a'.repeat(40),
            findings: [],
            ok: false,
            tasks: [
              {
                task: 1,
                issue: { title: 't', body: 'b', labels: [] },
                brief: null,
                waiting: [],
                findings: [finding('plan-draft-preview')]
              }
            ]
          }
        })
      }),
      'plan_draft_preview',
      { tranche: 'sample-plan' }
    )
    expect(refusalFindings(r)[0]).toEqual({
      check: 'plan-draft-preview',
      message: 'plan-draft-preview message',
      recovery: 'plan-draft-preview recovery'
    })
  })

  it('refuse input that names no tranche', async () => {
    expect(refusalFindings(await call(stubOps(), 'plan_draft_preview', { task: 1 }))[0]?.check).toBe('tool-input')
    expect(refusalFindings(await call(stubOps(), 'plan_draft_check', {}))[0]?.check).toBe('tool-input')
  })
})

describe('the plan review tools', () => {
  const STATUS = {
    tranche: 'sample-plan',
    fingerprint: 'sha256:abc',
    roundsSpent: 2,
    roundsAllowed: 2,
    roundLimit: 2,
    approved: false,
    principalApproved: false,
    principalApprovalStale: false,
    stale: false,
    lastVerdict: 'not_approved',
    approvedTasks: [],
    openFindings: [],
    notes: [],
    resolvedFindings: [],
    stopped: false,
    limitReached: true,
    nextScope: null,
    decisions: []
  }

  it('are on the Planner seat', () => {
    for (const name of ['plan_review_start', 'plan_review_status', 'plan_review_decide', 'plan_approve'] as const) {
      expect(PLANNER_TOOL_NAMES).toContain(name)
    }
  })

  it('list and serve plan_publish, which returns each task’s number, Issue and link', async () => {
    expect(PLANNER_TOOL_NAMES).toContain('plan_publish')
    expect(PLANNER_TOOL_ENTRIES.map((e) => e.name)).toContain('plan_publish')
    const ops = stubOps({
      publishPlan: async () => ({
        ok: true,
        tasks: [{ task: 1, issue: 41, url: 'https://example.test/issues/41', alreadyPublished: false }],
        warnings: [],
        withoutReviewRecord: []
      })
    })
    const r = await call(ops, 'plan_publish', { tranche: 'sample-plan', tasks: [1] })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.result).toEqual({
        tasks: [{ task: 1, issue: 41, url: 'https://example.test/issues/41', alreadyPublished: false }],
        warnings: [],
        withoutReviewRecord: []
      })
    }
  })

  it('plan_publish carries the renewed records as declared, and has no such field when none was renewed', async () => {
    const answer = async (renewedRecords?: { task: number; issue: number; changedRelated: number[] }[]) => {
      const ops = stubOps({
        publishPlan: async () => ({
          ok: true,
          tasks: [],
          warnings: [],
          withoutReviewRecord: [],
          ...(renewedRecords === undefined ? {} : { renewedRecords })
        })
      })
      const r = await call(ops, 'plan_publish', { tranche: 'sample-plan' })
      if (!r.ok) throw new Error('expected success')
      return r.result as Record<string, unknown>
    }
    type Shape = { properties: Record<string, unknown>; required: string[] }
    const schema = PLANNER_TOOL_ENTRIES.find((e) => e.name === 'plan_publish')?.outputSchema as unknown as Shape
    const declared = schema.properties.renewedRecords as { items: Shape }
    const renewed = [{ task: 2, issue: 42, changedRelated: [41] }]

    const result = await answer(renewed)
    expect(result.renewedRecords).toEqual(renewed)
    expect(Object.keys(result).filter((k) => !(k in schema.properties))).toEqual([])
    expect(Object.keys(renewed[0] as object)).toEqual(declared.items.required)
    expect(Object.keys(declared.items.properties)).toEqual(declared.items.required)
    expect(schema.required).not.toContain('renewedRecords')
    expect('renewedRecords' in (await answer())).toBe(false)
  })

  it('plan_publish names the renewed records of a refused publication', async () => {
    const ops = stubOps({
      publishPlan: async () => ({
        ok: false,
        findings: [finding('plan-publish')],
        warnings: [],
        published: [],
        renewedRecords: [{ task: 2, issue: 42, changedRelated: [41, 43] }]
      })
    })
    const findings = refusalFindings(await call(ops, 'plan_publish', { tranche: 'sample-plan' }))
    expect(findings.map((f) => f.message)).toEqual([
      'plan-publish message',
      'review records renewed before the refusal: task 2 on Issue #42, after a change to #41, #43'
    ])
  })

  it('plan_publish succeeds for a task with no review record, and names it in a field of its own', async () => {
    const differing = finding('plan-publish')
    const ops = stubOps({
      publishPlan: async () => ({
        ok: true,
        tasks: [{ task: 1, issue: 41, url: null, alreadyPublished: true }],
        warnings: [differing],
        withoutReviewRecord: [{ task: 1, issue: 41, finding: differing }]
      })
    })
    const r = await call(ops, 'plan_publish', { tranche: 'sample-plan' })
    const expected = { check: 'plan-publish', message: 'plan-publish message', recovery: 'plan-publish recovery' }
    expect(r.ok && r.result).toMatchObject({
      warnings: [expected],
      withoutReviewRecord: [{ task: 1, issue: 41, ...expected }]
    })
  })

  it('plan_publish refuses with the findings, and names the Issues written before a refusal', async () => {
    expect(refusalFindings(await call(stubOps(), 'plan_publish', { tranche: 'sample-plan' }))[0]?.check).toBe(
      'plan-publish'
    )
    const half = stubOps({
      publishPlan: async () => ({
        ok: false,
        findings: [finding('brief-shape')],
        warnings: [],
        published: [{ task: 1, issue: 41, url: 'https://example.test/issues/41', alreadyPublished: false }]
      })
    })
    const findings = refusalFindings(await call(half, 'plan_publish', { tranche: 'sample-plan' }))
    expect(findings.map((f) => f.check)).toEqual(['brief-shape', 'plan-publish'])
    expect(findings[1]?.message).toContain('task 1 as Issue #41')
    expect(refusalFindings(await call(stubOps(), 'plan_publish', { tasks: [1] }))[0]?.check).toBe('tool-input')
  })

  it('plan_review_start returns the round, its verdict and its findings', async () => {
    const ops = stubOps({
      startPlanReview: async () => ({
        ok: true,
        round: 1,
        fingerprint: 'sha256:abc',
        agent: 'codex',
        verdict: 'not_approved',
        findings: [],
        openFindings: [],
        resolved: [],
        roundsSpent: 1,
        roundsAllowed: 2,
        scope: null
      })
    })
    const r = await call(ops, 'plan_review_start', { tranche: 'sample-plan' })
    expect(r.ok).toBe(true)
    if (r.ok) expect((r.result as { verdict: string; round: number }).verdict).toBe('not_approved')
  })

  it('plan_review_start refuses as validation errors, one finding each', async () => {
    const r = await call(stubOps(), 'plan_review_start', { tranche: 'sample-plan' })
    expect(r.ok).toBe(false)
    expect(refusalFindings(r)[0]?.check).toBe('plan-review')
  })

  it('plan_review_start carries a usage limit as fields of its finding', async () => {
    const usageLimit = { agent: 'claude' as const, resetAtMs: 1_900_000_000_000 }
    const r = await call(
      stubOps({
        startPlanReview: async () => ({
          ok: false,
          reason: 'no_review',
          findings: [{ check: 'plan-review', message: 'no review', recovery: 'Wait.', usageLimit }]
        })
      }),
      'plan_review_start',
      { tranche: 'sample-plan' }
    )
    expect((refusalFindings(r)[0] as { usageLimit?: unknown }).usageLimit).toEqual(usageLimit)
  })

  it('plan_review_start carries the reason of a lost review as a field of its finding', async () => {
    const r = await call(
      stubOps({
        startPlanReview: async () => ({
          ok: false,
          reason: 'no_review',
          findings: [{ check: 'plan-review', message: 'no review', recovery: 'Again.', lostReview: 'malformed' }]
        })
      }),
      'plan_review_start',
      { tranche: 'sample-plan' }
    )
    expect((refusalFindings(r)[0] as { lostReview?: unknown }).lostReview).toBe('malformed')
  })

  it('plan_review_status returns the drift of the published tasks, and a status without it stays valid', async () => {
    const drift = {
      matching: [1],
      drifted: [{ task: 2, issue: 12, differs: 'both' }],
      unread: [{ task: 3, issue: 13, reason: 'unreadable' }]
    }
    const withDrift = await call(
      stubOps({ planReviewStatus: () => ({ ok: true, status: { ...STATUS, drift } as never }) }),
      'plan_review_status',
      { tranche: 'sample-plan' }
    )
    expect(withDrift.ok).toBe(true)
    if (withDrift.ok) expect(withDrift.result).toEqual({ status: { ...STATUS, drift } })
    const decided = await call(
      stubOps({
        decidePlanReview: () => ({ ok: true, status: STATUS as never, decision: { choice: 'stop' } as never })
      }),
      'plan_review_decide',
      { tranche: 'sample-plan', fingerprint: 'sha256:abc', choice: 'stop' }
    )
    expect(decided.ok).toBe(true)
  })

  it('plan_review_status returns the status and refuses an absent draft', async () => {
    const present = await call(
      stubOps({ planReviewStatus: () => ({ ok: true, status: STATUS as never }) }),
      'plan_review_status',
      { tranche: 'sample-plan' }
    )
    expect(present.ok).toBe(true)
    if (present.ok) expect(present.result).toEqual({ status: STATUS })
    expect(refusalFindings(await call(stubOps(), 'plan_review_status', { tranche: 'sample-plan' }))[0]?.check).toBe(
      'plan-review'
    )
  })

  it('plan_review_decide records a decision against the fingerprint it names', async () => {
    const ops = stubOps({
      decidePlanReview: (input) => ({
        ok: true,
        status: STATUS as never,
        decision: { fingerprint: input.fingerprint, choice: input.choice, afterRounds: 2 }
      })
    })
    const r = await call(ops, 'plan_review_decide', {
      tranche: 'sample-plan',
      fingerprint: 'sha256:abc',
      choice: 'allow_one_more'
    })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect((r.result as { decision: unknown }).decision).toEqual({
        fingerprint: 'sha256:abc',
        choice: 'allow_one_more',
        afterRounds: 2
      })
    }
  })

  it('list and serve plan_approve, which records the approval and refuses what the review did not approve', async () => {
    expect(PLANNER_TOOL_NAMES).toContain('plan_approve')
    expect(PLANNER_TOOL_ENTRIES.map((e) => e.name)).toContain('plan_approve')
    const ok = await call(
      stubOps({
        approvePlanReview: (input) => ({
          ok: true,
          status: STATUS as never,
          approval: { fingerprint: input.fingerprint, afterRounds: 1 }
        })
      }),
      'plan_approve',
      { tranche: 'sample-plan', fingerprint: 'sha256:abc' }
    )
    expect(ok.ok).toBe(true)
    if (ok.ok)
      expect((ok.result as { approval: unknown }).approval).toEqual({ fingerprint: 'sha256:abc', afterRounds: 1 })
    const refused = await call(stubOps(), 'plan_approve', { tranche: 'sample-plan', fingerprint: 'sha256:abc' })
    expect(refusalFindings(refused)[0]?.message).toContain('did not approve')
    expect(refusalFindings(await call(stubOps(), 'plan_approve', { tranche: 'sample-plan' }))[0]?.check).toBe(
      'tool-input'
    )
  })

  it('plan_review_decide refuses, as a validation error, a decision the limit does not call for', async () => {
    const ops = stubOps()
    const r = await call(ops, 'plan_review_decide', {
      tranche: 'sample-plan',
      fingerprint: 'sha256:abc',
      choice: 'stop'
    })
    expect(refusalFindings(r)[0]?.message).toContain('not reached')
    expect(ops.calls.map((c) => c.op)).toEqual(['review-decide'])
  })

  it('refuse input without a tranche, a fingerprint or a known choice', async () => {
    expect(refusalFindings(await call(stubOps(), 'plan_review_start', {}))[0]?.check).toBe('tool-input')
    expect(
      refusalFindings(await call(stubOps(), 'plan_review_decide', { tranche: 'sample-plan', choice: 'stop' }))[0]?.check
    ).toBe('tool-input')
    expect(
      refusalFindings(
        await call(stubOps(), 'plan_review_decide', { tranche: 'a', fingerprint: 'sha256:abc', choice: 'approve' })
      )[0]?.check
    ).toBe('tool-input')
  })
})

describe('plan_approve by the configuration', () => {
  const input = { tranche: 'sample-plan', fingerprint: 'sha256:abc' }

  it('passes `by` on to the operation and refuses any other value', async () => {
    const ops = stubOps()
    await call(ops, 'plan_approve', { ...input, by: 'configuration' })
    expect(ops.calls).toEqual([{ op: 'review-approve', arg: { ...input, by: 'configuration' } }])
    for (const by of ['principal', '', null]) {
      expect(refusalFindings(await call(ops, 'plan_approve', { ...input, by }))[0]?.check).toBe('tool-input')
    }
    expect(ops.calls).toHaveLength(1)
  })

  it('reaches the operation as before without it, and returns a status that carries `configurationApproved`', async () => {
    const ops = stubOps()
    await call(ops, 'plan_approve', input)
    expect(ops.calls).toEqual([{ op: 'review-approve', arg: input }])
    expect(Object.keys(ops.calls[0]?.arg as object)).toEqual(['tranche', 'fingerprint'])
    const ok = await call(
      stubOps({
        approvePlanReview: () => ({
          ok: true,
          status: { configurationApproved: true, principalApproved: false } as never,
          approval: { ...input, afterRounds: 1 } as never
        })
      }),
      'plan_approve',
      input
    )
    expect(ok.ok && (ok.result as { status: unknown }).status).toMatchObject({ configurationApproved: true })
    const entry = PLANNER_TOOL_ENTRIES.find((e) => e.name === 'plan_approve')
    expect(JSON.stringify(entry)).toContain('configurationApproved')
  })
})

describe('the Planner tool entries', () => {
  it('are each tool of the seat, each with an input and an output schema', () => {
    expect(PLANNER_TOOL_ENTRIES.map((e) => e.name)).toEqual([...PLANNER_TOOL_NAMES])
    for (const entry of PLANNER_TOOL_ENTRIES) {
      expect(entry.inputSchema.type).toBe('object')
      expect(entry.outputSchema?.type).toBe('object')
    }
  })

  it('list the Documentation correction with a description and its schemas', () => {
    const entry = PLANNER_TOOL_ENTRIES.find((e) => e.name === 'task_documentation_edit')
    expect(entry?.description).toContain('Principal only')
    expect(entry?.description).toContain('`## Documentation`')
    expect(entry?.inputSchema.required).toEqual(['issue', 'documentation', 'reason'])
    expect(entry?.outputSchema?.required).toEqual(['briefUrl', 'recordUrl'])
  })

  it('describe the Issue writers without a retired command word', () => {
    for (const name of ['task_issue_create', 'task_issue_edit']) {
      const description = PLANNER_TOOL_ENTRIES.find((e) => e.name === name)?.description ?? ''
      expect(description).not.toBe('')
      for (const word of ['issue', 'brief', 'milestone']) expect(description).not.toContain(`vinaya ${word}`)
    }
  })
})

describe('success returns the library’s outcome', () => {
  it('task_issue_create returns the written Issue’s link and hands the library the body as a file', async () => {
    const ops = stubOps()
    const r = await call(ops, 'task_issue_create', { title: 'T', body: '## Objectives\nO1.', labels: ['a', 'b'] })
    expect(r).toEqual({
      ok: true,
      result: { written: true, url: 'https://example.test/issues/7', renderSkipped: null, warnings: [] }
    })
    expect(ops.calls[0]?.body).toBe('## Objectives\nO1.')
    const ghArgs = ((ops.calls[0] as { arg: unknown }).arg as { ghArgs: string[] }).ghArgs
    expect(ghArgs).toContain('--title')
    expect(ghArgs.filter((a) => a === '--label')).toHaveLength(2)
  })
  it('task_issue_edit passes the Issue first and returns the link', async () => {
    const ops = stubOps()
    const r = await call(ops, 'task_issue_edit', { issue: 9, body: 'B', addLabels: ['x'] })
    expect(r).toMatchObject({ ok: true, result: { written: true, url: 'https://example.test/issues/9' } })
    expect(((ops.calls[0] as { arg: unknown }).arg as { args: string[] }).args[0]).toBe('9')
    expect(ops.calls[0]?.body).toBe('B')
  })
  it('task_issue_validate runs validate-only for create and for edit and writes nothing', async () => {
    const ops = stubOps()
    const c = await call(ops, 'task_issue_validate', { mode: 'create', body: 'B' })
    const e = await call(ops, 'task_issue_validate', { mode: 'edit', issue: 9, body: 'B' })
    expect(c).toMatchObject({ ok: true, result: { written: false, url: '' } })
    expect(e).toMatchObject({ ok: true, result: { written: false, url: '' } })
    expect(ops.calls.map((x) => (x.arg as { validateOnly?: boolean }).validateOnly)).toEqual([true, true])
  })
  it('task_issue_surface returns the library’s text', async () => {
    expect(await call(stubOps(), 'task_issue_surface', { body: 'B' })).toMatchObject({
      ok: true,
      result: { text: 'surface text' }
    })
  })
  it('task_objectives_edit builds the library’s arguments from the operation', async () => {
    const ops = stubOps()
    const r = await call(ops, 'task_objectives_edit', {
      op: 'replace',
      issue: 9,
      id: 'O2',
      sentence: 'S',
      reason: 'why'
    })
    expect(r).toMatchObject({ ok: true, result: { version: 'v2', supersedeUrl: null } })
    expect(ops.calls[0]?.arg).toEqual(['9', '--replace', 'O2', 'S', '--reason', 'why'])
    await call(ops, 'task_objectives_edit', { op: 'add', issue: 9, sentence: 'S', reason: 'why', part: 'P' })
    expect(ops.calls[1]?.arg).toEqual(['9', '--add', 'S', '--part', 'P', '--reason', 'why'])
  })
  it('task_documentation_edit passes the Issue, the section and the reason, and returns both comments', async () => {
    const ops = stubOps()
    const r = await call(ops, 'task_documentation_edit', {
      issue: 9,
      documentation: '- `a/one.md` — what it governs (O1)',
      reason: 'the source moved'
    })
    expect(r).toEqual({
      ok: true,
      result: { briefUrl: 'https://example.test/issues/9#brief', recordUrl: 'https://example.test/issues/9#r' }
    })
    expect(ops.calls).toEqual([
      {
        op: 'documentation',
        arg: { issue: 9, documentation: '- `a/one.md` — what it governs (O1)', reason: 'the source moved' }
      }
    ])
  })
  it('task_documentation_edit refuses an input with no reason before the operation runs', async () => {
    const ops = stubOps()
    const r = await call(ops, 'task_documentation_edit', { issue: 9, documentation: 'None' })
    expect(refusalFindings(r)[0]?.check).toBe('tool-input')
    expect(ops.calls).toEqual([])
  })
  it('task_documentation_edit returns the operation’s refusal with every finding', async () => {
    const ops = stubOps({
      editDocumentation: async () => ({ ok: false, findings: [finding('first-check'), finding('second-check')] })
    })
    const r = await call(ops, 'task_documentation_edit', { issue: 9, documentation: 'None', reason: 'r' })
    expect(refusalFindings(r).map((f) => f.check)).toEqual(['first-check', 'second-check'])
  })
  it('brief_render returns the rendered text', async () => {
    const ops = stubOps()
    expect(await call(ops, 'brief_render', { tranche: 't', id: '3' })).toEqual({
      ok: true,
      result: { brief: '# brief', waiting: [] }
    })
    expect(ops.calls[0]?.arg).toEqual({ trancheSlug: 't', taskId: '3' })
  })
  it('brief_render returns the brief with the reasons the task cannot start yet', async () => {
    const ops = stubOps({
      renderBrief: async () => ({ ok: true, brief: '# brief', waiting: ['depends on task 1'] })
    })
    expect(await call(ops, 'brief_render', { tranche: 't', id: '3' })).toEqual({
      ok: true,
      result: { brief: '# brief', waiting: ['depends on task 1'] }
    })
  })
  it('brief_render with an Issue number alone returns that Issue’s brief', async () => {
    const ops = stubOps()
    expect(await call(ops, 'brief_render', { issue: 12 })).toEqual({
      ok: true,
      result: { brief: '# brief', waiting: [] }
    })
    expect(ops.calls[0]?.arg).toEqual({ issue: 12 })
  })
  it('brief_render refuses an Issue number given with a tranche and task id, and an address with neither', async () => {
    const ops = stubOps()
    expect((await call(ops, 'brief_render', { issue: 12, tranche: 't', id: '3' })).ok).toBe(false)
    expect((await call(ops, 'brief_render', { tranche: 't' })).ok).toBe(false)
    expect((await call(ops, 'brief_render', {})).ok).toBe(false)
    expect(ops.calls).toEqual([])
  })
})

describe('refusal keeps every finding’s check name and recovery text', () => {
  const findings = [finding('first-check'), finding('second-check')]

  it('an Issue write refusal: message is the first finding, detail is every finding', async () => {
    const ops = stubOps({ createIssue: async () => ({ ok: false, findings, warnings: [] }) })
    const r = await call(ops, 'task_issue_create', { title: 'T', body: 'B' })
    expect(!r.ok && r.error.message).toBe('first-check message')
    expect(refusalFindings(r)).toEqual([
      { check: 'first-check', message: 'first-check message', recovery: 'first-check recovery' },
      { check: 'second-check', message: 'second-check message', recovery: 'second-check recovery' }
    ])
  })
  it('the edit, validate and objectives tools refuse the same way', async () => {
    const ops = stubOps({
      editIssue: async () => ({ ok: false, findings, warnings: [] }),
      createIssue: async () => ({ ok: false, findings, warnings: [] }),
      editObjectives: async () => ({ ok: false, findings })
    })
    const results = [
      await call(ops, 'task_issue_edit', { issue: 1, title: 'T' }),
      await call(ops, 'task_issue_validate', { mode: 'create', body: 'B' }),
      await call(ops, 'task_issue_validate', { mode: 'edit', issue: 1, body: 'B' }),
      await call(ops, 'task_objectives_edit', { op: 'drop', issue: 1, id: 'O1', reason: 'r' })
    ]
    for (const r of results) expect(refusalFindings(r).map((f) => f.check)).toEqual(['first-check', 'second-check'])
  })
  it('a surface refusal and a brief refusal carry a check name and recovery text', async () => {
    const ops = stubOps({
      printIssueSurface: () => ({ ok: false, exitCode: 2, message: 'issue surface: no parse\n' }),
      renderBrief: async () => ({ ok: false, missing: ['Boundary', 'Parts'] })
    })
    const s = refusalFindings(await call(ops, 'task_issue_surface', { body: 'B' }))
    expect(s[0]).toMatchObject({ check: 'issue-surface', message: 'issue surface: no parse' })
    expect(s[0]?.recovery.length).toBeGreaterThan(0)
    const b = refusalFindings(await call(ops, 'brief_render', { tranche: 't', id: '3' }))
    expect(b.map((f) => f.check)).toEqual(['brief-render', 'brief-render'])
    expect(b[1]?.message).toContain('Parts')
  })
  it('a malformed input is refused in the same encoding, before any library call', async () => {
    const ops = stubOps()
    const r = await call(ops, 'task_issue_create', { title: '' })
    expect(refusalFindings(r)[0]?.check).toBe('tool-input')
    expect((await call(ops, 'task_issue_edit', { issue: 3 })).ok).toBe(false)
    expect((await call(ops, 'task_issue_validate', { mode: 'edit', body: 'B' })).ok).toBe(false)
    expect(ops.calls).toEqual([])
  })
})

describe('no tool ends the server', () => {
  it('a library that throws is an infrastructure error, not an escape', async () => {
    const ops = stubOps({
      createIssue: async () => {
        throw new Error('boom')
      }
    })
    const r = await call(ops, 'task_issue_create', { title: 'T', body: 'B' })
    expect(r).toEqual({ ok: false, error: { kind: 'infrastructure', message: 'boom' } })
  })
})
