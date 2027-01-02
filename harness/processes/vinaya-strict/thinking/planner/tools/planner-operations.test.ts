import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { lastJson, personalCheckout } from '@harness/workflow/tests/lib/personal-checkout'
import { draftFingerprint, type PlanDraft } from '@harness/workflow/tools/plan-draft/draft'
import { publishedIssueOf } from '@harness/workflow/tools/plan-draft/preview'
import { PLAN_REVIEW_QUESTION_VERSION } from '@harness/workflow/tools/plan-review/result'
import {
  type IssueText,
  issueJudgedPartsHash,
  issueReviewedPartsHash,
  issueScopeHashes,
  issueTextHash,
  issueTextHashOutsideDocumentation,
  judgePlanReviewRecord,
  PLAN_REVIEW_RECORD_MARKER,
  parsePlanReviewRecord,
  renderPlanReviewRecord
} from '@harness/workflow/tools/plan-review/record'
import {
  type ApprovedPlan,
  approvedPlanPath,
  readPlanDraft,
  takePlanLock,
  writePlanDraft
} from '@harness/workflow/tools/plan-draft/store'
import {
  applyRound,
  approvePlanReview,
  draftJudgedHash,
  draftJudgedHashOutsideConflicts,
  emptyReviewState,
  laterRoundScope,
  planReviewStatus,
  readReviewState,
  recordDraftCheck,
  taskHash,
  taskJudgedHash,
  taskJudgedHashOutsideConflicts,
  writeReviewState
} from '@harness/workflow/tools/plan-review/coordinator'
import {
  captureRefusal,
  checkDocumentationSourcesDeliverable,
  documentationEditMarkerPrefixes,
  makeCheckError,
  objectivesVersionMarkerPrefixes,
  refuse,
  validateTaskIssueOutcome
} from '@harness/workflow/tools/task-contract/forge/forge-write'
import {
  approveStoredPlanReview,
  configurationGate,
  type ConfigurationGate,
  type ObjectivesDeps,
  type PlannerForge,
  createIssue,
  draftPlanFromIssues,
  editDocumentation,
  editIssue,
  editObjectives,
  printIssueSurface,
  publishApprovedTasks,
  publishedIssueDrift,
  publishedRecords,
  readStoredPlanReviewStatusWithDrift,
  renderBrief,
  updateVibeIssue,
  planReviewAgentAndModel,
  realCoordinatorDeps,
  submitPlanDraft
} from './planner-operations'

const reviewedOf = (text: IssueText) => ({ parts: issueReviewedPartsHash(text), scope: issueScopeHashes(text) })

const finding = (check: string) => makeCheckError(check, `${check} message`, `${check} recovery`)

/** A forge whose every step passes; a test overrides the step it exercises. */
function stubForge(
  over: Partial<PlannerForge> = {}
): PlannerForge & { calls: string[]; posted: Array<{ issue: number; marker: string; body: string }> } {
  const calls: string[] = []
  const posted: Array<{ issue: number; marker: string; body: string }> = []
  const forge: PlannerForge = {
    readComments: async (issue) =>
      posted.filter((p) => p.issue === issue).map((p) => ({ body: `${p.marker}\n${p.body}\n`, author: 'maintainer' })),
    postComment: async (issue, marker, body) => {
      posted.push({ issue, marker, body })
      return `https://example.test/issues/${issue}#comment`
    },
    principals: () => ['maintainer'],
    fetchLabels: async () => ({ labels: ['vinaya/tranche:demo'] }),
    frozenSectionChange: async () => [],
    validate: async () => ({ errors: [], blocking: false, renderSkipped: null }),
    ensureTrancheLabel: async (slug) => {
      calls.push(`label:${slug}`)
      return []
    },
    findMilestone: async () => 'M',
    createTask: async () => {
      calls.push('create issue')
      return { number: 7, url: 'https://example.test/issues/7' }
    },
    updateTask: async (issue) => {
      calls.push(`edit issue ${issue}`)
      return { url: 'https://example.test/issues/7' }
    },
    listOpenIssues: async () => [],
    readIssue: async () => {
      throw new Error('this test reads no Issue back')
    },
    listOpenIssuesWithLabel: async () => [],
    listClosedIssuesWithLabel: async () => [],
    ...over
  }
  return Object.assign(forge, { calls, posted })
}

function withBody<T>(body: string, run: (bodyFile: string) => Promise<T> | T): Promise<T> | T {
  const dir = mkdtempSync(join(tmpdir(), 'planner-ops-'))
  const file = join(dir, 'body.md')
  writeFileSync(file, body, 'utf8')
  const done = () => rmSync(dir, { recursive: true, force: true })
  try {
    const out = run(file)
    if (out instanceof Promise) return out.finally(done)
    done()
    return out
  } catch (e) {
    done()
    throw e
  }
}

const taskInput = { title: '[demo] 1 — A task', labels: ['vinaya/tranche:demo'], body: 'body' }
const plainInput = { title: 'A backlog Issue', body: 'body' }

describe('createIssue', () => {
  it('refuses a tranche-labelled create, naming plan_publish, and writes nothing', async () => {
    const forge = stubForge()
    const out = await createIssue({ ...taskInput }, {}, forge)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.findings.map((e) => e.check)).toEqual(['plan-publish-only'])
      expect(out.findings[0]?.message).toContain('plan_publish')
    }
    expect(forge.calls).toEqual([])
  })

  it('refuses a single-Issue create too, naming plan_draft_submit and plan_publish, and writes nothing', async () => {
    const forge = stubForge()
    const out = await createIssue({ ...plainInput }, {}, forge)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.findings.map((e) => e.check)).toEqual(['plan-publish-only'])
      expect(out.findings[0]?.message).toContain('plan_publish')
      expect(out.findings[0]?.agent_recovery_prompt).toContain('plan_draft_submit')
    }
    expect(forge.calls).toEqual([])
  })

  it('still grades a single-Issue create on validate-only, writing nothing', async () => {
    const forge = stubForge()
    const out = await createIssue({ ...plainInput, validateOnly: true }, {}, forge)
    expect(out).toMatchObject({ ok: true, written: false })
    expect(forge.calls).toEqual([])
  })

  it('validate-only runs the gates and writes nothing', async () => {
    const forge = stubForge()
    const out = await createIssue({ ...taskInput, validateOnly: true }, {}, forge)
    expect(out).toMatchObject({ ok: true, written: false, url: '', renderSkipped: null })
    expect(forge.calls).toEqual([])
  })

  it('refuses with the gate findings and writes nothing', async () => {
    const forge = stubForge({
      validate: async () => ({ errors: [finding('brief-shape')], blocking: true, renderSkipped: null })
    })
    const out = await createIssue({ ...taskInput }, {}, forge)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings.map((e) => e.check)).toEqual(['brief-shape'])
    expect(forge.calls).toEqual([])
  })

  it('reports a warning without refusing', async () => {
    const warning = makeCheckError('depends-on', 'unmerged', 'wait', 'warning')
    const seen: string[] = []
    const forge = stubForge({ validate: async () => ({ errors: [warning], blocking: false, renderSkipped: null }) })
    const out = await createIssue({ ...taskInput, validateOnly: true }, { warning: (e) => seen.push(e.check) }, forge)
    expect(out.ok).toBe(true)
    expect(seen).toEqual(['depends-on'])
  })
})

describe('editIssue', () => {
  const edit = { issue: '7', body: 'body' }

  it('passes: writes and returns the link', async () => {
    const forge = stubForge()
    const out = await editIssue({ ...edit }, {}, forge)
    expect(out).toMatchObject({ ok: true, written: true, url: 'https://example.test/issues/7' })
    expect(forge.calls.at(-1)).toContain('edit issue 7')
  })

  it('validate-only writes nothing', async () => {
    const forge = stubForge()
    const out = await editIssue({ ...edit, validateOnly: true }, {}, forge)
    expect(out).toMatchObject({ ok: true, written: false })
    expect(forge.calls).toEqual([])
  })

  it('refuses without a target Issue', async () => {
    const out = await editIssue({ issue: '', body: 'x' }, {}, stubForge())
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('forge-args')
  })

  it('refuses a change to a frozen section before validating', async () => {
    const forge = stubForge({ frozenSectionChange: async () => [finding('issue-frozen-brief')] })
    const out = await editIssue({ ...edit }, {}, forge)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('issue-frozen-brief')
  })

  it('refuses when the label fetch fails', async () => {
    const forge = stubForge({ fetchLabels: async () => ({ errors: [finding('forge-fetch')] }) })
    const out = await editIssue({ ...edit }, {}, forge)
    expect(out.ok).toBe(false)
    expect(forge.calls).toEqual([])
  })

  it('returns a failed tracker write as a refusal carrying the raw error', async () => {
    const boom = new Error('tracker refused')
    const forge = stubForge({
      updateTask: async () => {
        throw boom
      }
    })
    const out = await editIssue({ ...edit }, {}, forge)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.forgeError).toMatchObject({ cause: boom })
  })
})

describe('editIssue and the review record', () => {
  const taskBody = (over: { premise?: string; docs?: string; surface?: string } = {}) =>
    [
      '## Objectives',
      '',
      'O1. Do the thing.',
      '',
      '## Premises',
      '',
      `- ${over.premise ?? '`a.ts` contains `x`'}`,
      '',
      '## Surface',
      '',
      `in: ${over.surface ?? 'src/a'}`,
      '',
      '## Documentation',
      '',
      `- ${over.docs ?? 'docs/a.md'}`
    ].join('\n')
  const textOf = (body: string): IssueText => ({ title: '[demo] 1 — A task', body, labels: ['vinaya/tranche:demo'] })
  const recordOf = (own: IssueText, related: Array<[number, IssueText]>): string =>
    `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord({
      fingerprint: 'fp',
      questionVersion: PLAN_REVIEW_QUESTION_VERSION,
      taskHash: issueTextHash(own),
      taskJudged: issueJudgedPartsHash(own),
      taskReviewed: reviewedOf(own),
      related: related.map(([issue, text]) => ({
        issue,
        hash: issueTextHash(text),
        outsideDocumentation: issueTextHashOutsideDocumentation(text),
        judged: issueJudgedPartsHash(text),
        reviewed: reviewedOf(text)
      }))
    })}`
  const live7 = textOf(taskBody())
  const live8 = textOf(taskBody({ premise: '`b.ts` contains `y`' }))
  /** Issues 7 and 8 name each other in their records. */
  const recordForge = (over: Partial<PlannerForge> = {}, withRecords = true) =>
    stubForge({
      readIssue: async (n) => ({ ...(n === 7 ? live7 : live8), labels: [...(n === 7 ? live7 : live8).labels] }),
      readComments: async (n) =>
        withRecords
          ? [
              {
                body: n === 7 ? recordOf(live7, [[8, live8]]) : recordOf(live8, [[7, live7]]),
                author: 'maintainer'
              }
            ]
          : [],
      ...over
    })
  const run = (body: string, validateOnly: boolean, forge: PlannerForge) =>
    editIssue({ issue: '7', body, validateOnly }, {}, forge)
  const staleWarnings = (out: Awaited<ReturnType<typeof editIssue>>) =>
    out.ok ? out.warnings.filter((w) => w.check === 'plan-review-record') : []

  for (const validateOnly of [false, true]) {
    it(`warns, naming the Issue, the change and the four tools, when a premise edit makes the record stale (validateOnly ${validateOnly})`, async () => {
      const forge = recordForge()
      const out = await run(taskBody({ premise: '`a.ts` contains `z`' }), validateOnly, forge)
      expect(out).toMatchObject({ ok: true, written: !validateOnly })
      const own = staleWarnings(out).filter((w) => w.message.includes('Issue #7 stale'))
      expect(own).toHaveLength(1)
      expect(own[0]?.severity).toBe('warning')
      expect(own[0]?.message).toContain("the task's own title, body or labels")
      expect(own[0]?.message).toContain('No new run of the task can start')
      for (const tool of ['plan_draft_from_issues', 'plan_review_start', 'plan_approve', 'plan_publish']) {
        expect(own[0]?.agent_recovery_prompt).toContain(tool)
      }
      expect(forge.calls.some((c) => c.startsWith('edit issue 7'))).toBe(!validateOnly)
    })
  }

  it('names a related task whose record names the edited Issue and would turn stale too', async () => {
    const out = await run(taskBody({ premise: '`a.ts` contains `z`' }), true, recordForge())
    expect(staleWarnings(out).some((w) => w.message.includes('related Issue #8 stale'))).toBe(true)
  })

  it('names the way without a review for a related record, and leaves the edited task’s own warning as it was', async () => {
    const out = await run(taskBody({ premise: '`a.ts` contains `z`' }), true, recordForge())
    const tools = '`plan_draft_from_issues`, `plan_review_start`, `plan_approve` and `plan_publish`'
    const recoveryOf = (needle: string) =>
      staleWarnings(out).find((w) => w.message.includes(needle))?.agent_recovery_prompt ?? ''
    expect(recoveryOf('Issue #7 stale')).toBe(`Bring it current again with ${tools}.`)
    const related = recoveryOf('related Issue #8 stale')
    expect(related.startsWith('Bring it current again with `plan_publish`')).toBe(true)
    expect(related).toContain('without a new review')
    expect(related).toContain("and that task's own Issue equals the text `plan_draft_preview` shows")
    expect(related).toContain(
      `or a task whose own Issue differs from that text, also by an edit that left its record current, bring it through a new review with ${tools}.`
    )
  })

  it('gives no such warning for a Documentation-only edit, a Surface-only edit, or an Issue with no record', async () => {
    expect(staleWarnings(await run(taskBody({ docs: 'docs/other.md' }), true, recordForge()))).toEqual([])
    expect(staleWarnings(await run(taskBody({ surface: 'src/a, src/b' }), true, recordForge()))).toEqual([])
    expect(
      staleWarnings(await run(taskBody({ premise: '`a.ts` contains `z`' }), true, recordForge({}, false)))
    ).toEqual([])
  })

  it('gives no such warning for an Issue that is not a task Issue', async () => {
    const out = await run('plain prose', true, recordForge({ fetchLabels: async () => ({ labels: [] }) }))
    expect(staleWarnings(out)).toEqual([])
  })

  it('writes the edit with a could-not-check warning when the comments cannot be read', async () => {
    const forge = recordForge({
      readComments: async () => {
        throw new Error('gh could not read the comments')
      }
    })
    const out = await run(taskBody({ premise: '`a.ts` contains `z`' }), false, forge)
    expect(out).toMatchObject({ ok: true, written: true })
    const warnings = staleWarnings(out)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.message).toContain('could not be checked')
    expect(forge.calls.some((c) => c.startsWith('edit issue 7'))).toBe(true)
  })

  it('writes the edit with a could-not-check warning when the principals cannot be read', async () => {
    const forge = recordForge({
      principals: () => {
        throw new Error('no principals')
      }
    })
    const out = await run(taskBody(), false, forge)
    expect(out).toMatchObject({ ok: true, written: true })
    expect(staleWarnings(out)[0]?.message).toContain('could not be checked')
  })
})

describe('printIssueSurface', () => {
  it('refuses with exit code 2 when no body is given', () => {
    const out = printIssueSurface([])
    expect(out).toEqual({
      ok: false,
      exitCode: 2,
      message: 'task_issue_surface: supply the draft Issue text in the `body` field.\n'
    })
  })

  it('refuses with exit code 2 when the Surface does not parse', async () => {
    const out = await withBody('no surface here', (f) => printIssueSurface(['--body-file', f]))
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.message).toContain('does not parse')
  })

  it('refuses a body file that cannot be read without ending the process', () => {
    const out = printIssueSurface(['--body-file', '/nonexistent/planner-ops-body.md'])
    expect(out).toMatchObject({ ok: false, exitCode: 2 })
  })
})

describe('renderBrief', () => {
  it('returns the missing facts as a refusal for a task that does not exist', async () => {
    const assemble = (async (trancheSlug: string) => ({
      ok: false,
      missing: [`tranche ${trancheSlug} does not exist on the forge`]
    })) as never
    const out = await renderBrief({ trancheSlug: 'no-such-tranche-planner-ops', taskId: '1' }, assemble)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.missing.length).toBeGreaterThan(0)
  })
})

describe('editObjectives', () => {
  it('returns an argument refusal as findings, never exiting', async () => {
    const out = await editObjectives(['7'])
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('forge-args')
  })

  it('refuses a missing --reason', async () => {
    const out = await editObjectives(['7', '--add', 'Do a thing.'])
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.message).toContain('--reason')
  })

  it('refuses --add without --part', async () => {
    const out = await editObjectives(['7', '--add', 'Do a thing.', '--reason', 'because'])
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('objectives-part-required')
  })
})

describe('editObjectives with a stubbed forge', () => {
  const issueBody = ['## Objectives', '', 'O1. First thing.', '', '## Parts', '', 'Part 1 (O1) — does it', ''].join(
    '\n'
  )

  function stubDeps(
    over: Partial<ObjectivesDeps> = {}
  ): ObjectivesDeps & { posted: string[]; forgeStub: ReturnType<typeof stubForge> } {
    const posted: string[] = []
    const forgeStub = stubForge()
    const deps: ObjectivesDeps = {
      forge: forgeStub,
      requirePrincipal: () => {},
      resolvePrincipals: () => ['someone'],
      fetchIssue: async () => ({ number: 7, body: issueBody, title: '[demo] 1 — A task', labels: [], comments: [] }),
      supersede: (async () => ({ commentUrl: 'https://example.test/super' })) as never,
      postComment: async (_ref, marker) => {
        posted.push(marker)
        return 'https://example.test/comment'
      },
      ...over
    }
    return Object.assign(deps, { posted, forgeStub })
  }

  const addArgs = ['7', '--add', 'Second thing.', '--part', 'Part 2 (O2) — does more', '--reason', 'because']

  it('skips the frozen-section check for its own write and posts the next comment on an Issue already carrying one', async () => {
    const skips: boolean[] = []
    const prior = {
      body: `${objectivesVersionMarkerPrefixes()[0]}1 -->\nVersion: old`,
      url: 'https://example.test/c/1',
      author: 'someone'
    }
    const deps = stubDeps({
      fetchIssue: async () => ({
        number: 7,
        body: issueBody,
        title: '[demo] 1 — A task',
        labels: [],
        comments: [prior]
      })
    })
    deps.forgeStub.frozenSectionChange = async (_ref, _body, _retry, skip) => {
      skips.push(skip === true)
      return skip === true ? [] : [finding('issue-objectives-edit')]
    }
    const out = await editObjectives(addArgs, {}, deps)
    expect(out).toMatchObject({ ok: true, url: 'https://example.test/comment' })
    expect(skips).toEqual([true])
    expect(deps.posted).toEqual([`${objectivesVersionMarkerPrefixes()[0]}2 -->`])
  })

  it('passes: writes the Issue, posts the audit comment and returns the link', async () => {
    const deps = stubDeps()
    const out = await editObjectives(addArgs, {}, deps)
    expect(out).toMatchObject({ ok: true, url: 'https://example.test/comment', supersedeUrl: null })
    expect(deps.posted).toHaveLength(1)
    expect(deps.forgeStub.calls.at(-1)).toContain('edit issue 7')
  })

  it('writes the frozen-section record through a tracker with the same bytes and URL', async () => {
    const tracker = createMemoryTracker({ reference: () => '7' })
    const { ref } = await tracker.createTask({ title: 'A task', body: issueBody })
    const deps = stubDeps({
      postComment: async (_ref, marker, body, number) =>
        postTaskComment(String(number), marker, body, async () => tracker)
    })
    const out = await editObjectives(addArgs, {}, deps)
    if (!out.ok) throw new Error('expected an objectives record')
    const comments = await tracker.listComments(ref)
    expect(comments.map((comment) => comment.body)).toEqual([
      [
        `${objectivesVersionMarkerPrefixes()[0]}1 -->`,
        'Previous:',
        'O1. First thing.',
        '',
        'Now:',
        'O1. First thing.',
        'O2. Second thing.',
        '',
        'Reason: because',
        `Version: ${out.version}`,
        ''
      ].join('\n')
    ])
    expect(out.url).toBe(comments[0]?.url)
  })

  it('refuses when the Principal gate refuses, before reading the Issue', async () => {
    let fetched = false
    const deps = stubDeps({
      requirePrincipal: () => refuse([finding('principal-only')]),
      fetchIssue: async () => {
        fetched = true
        throw new Error('unreachable')
      }
    })
    const out = await editObjectives(addArgs, {}, deps)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('principal-only')
    expect(fetched).toBe(false)
  })

  it('refuses with the label-fetch failure and posts nothing', async () => {
    const deps = stubDeps({ forge: stubForge({ fetchLabels: async () => ({ errors: [finding('forge-fetch')] }) }) })
    const out = await editObjectives(addArgs, {}, deps)
    expect(out.ok).toBe(false)
    expect(deps.posted).toEqual([])
  })

  it('rethrows a failed tracker write and posts no comment', async () => {
    const boom = new Error('tracker refused')
    const deps = stubDeps({
      forge: stubForge({
        updateTask: async () => {
          throw boom
        }
      })
    })
    await expect(editObjectives(addArgs, {}, deps)).rejects.toThrow(boom.message)
    expect(deps.posted).toEqual([])
  })

  /** A frozen brief on the Issue, so the edit supersedes it; and a forge that records each body it writes. */
  function frozenDeps(over: Partial<ObjectivesDeps> & { failRestore?: boolean } = {}) {
    const bodies: string[] = []
    const forge = stubForge({
      updateTask: async (_issue, { body }) => {
        bodies.push(body as string)
        if (over.failRestore && bodies.length > 1) throw new Error('forge-write message')
        return { url: 'https://example.test/issues/7' }
      }
    })
    const deps = stubDeps({
      forge,
      fetchIssue: async () => ({
        number: 7,
        body: issueBody,
        title: '[demo] 1 — A task',
        labels: ['vinaya/tranche:demo'],
        comments: [{ body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief', author: 'someone' }] as never
      }),
      supersede: (async () => {
        throw new Error('supersede refused')
      }) as never,
      ...over
    })
    return { deps, bodies }
  }

  it('puts the previous Issue body back and posts no comment when the supersede fails', async () => {
    const { deps, bodies } = frozenDeps()
    await expect(editObjectives(addArgs, {}, deps)).rejects.toThrow('supersede refused')
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toContain('O2. Second thing.')
    expect(bodies[1]).toBe(issueBody)
    expect(deps.posted).toEqual([])
  })

  it('names both failures when the restore after a failed supersede also fails', async () => {
    const { deps } = frozenDeps({ failRestore: true })
    await expect(editObjectives(addArgs, {}, deps)).rejects.toThrow(
      /supersede refused[\s\S]*Restoring Issue 7's previous body also failed/
    )
    expect(deps.posted).toEqual([])
  })

  it('returns a failed comment post as findings', async () => {
    const deps = stubDeps({ postComment: async () => refuse([finding('forge-comment')]) })
    const out = await editObjectives(addArgs, {}, deps)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('forge-comment')
  })
})

describe('editDocumentation with a stubbed forge', () => {
  const surface = ['## Surface', '', 'in: apps/cli/src/lib', 'out: apps/cli/src/commands'].join('\n')
  const issueBody = [
    '## Objectives',
    '',
    'O1. First thing.',
    '',
    surface,
    '',
    '## Parts',
    '',
    'Part 1 (O1) — does it',
    '',
    '## Documentation',
    '',
    '- `a/old.md` — what it governs (O1)',
    '',
    '## Test plan',
    '',
    'unit-tests-only',
    ''
  ].join('\n')
  const newSection = '- `a/new.md` — what it governs (O1)'
  const frozenComment = { body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief', url: 'u', author: 'someone' }

  /**
   * A frozen task Issue, a forge that records each body it writes and each
   * body the gate is run on, and a gate that refuses a Documentation line a
   * run could not match, with the write gate's own one-source rule.
   */
  function documentationDeps(over: Partial<ObjectivesDeps> & { failRestore?: boolean; comments?: unknown[] } = {}) {
    const bodies: string[] = []
    const gated: string[] = []
    const supersedes: unknown[] = []
    const posted: { marker: string; body: string }[] = []
    const forge = stubForge({
      validate: async (body) => {
        gated.push(body as string)
        const r = checkDocumentationSourcesDeliverable(body as string)
        return {
          errors: r.errors.map((m) => makeCheckError('issue-content', m, 'fix it')),
          blocking: r.status === 'fail',
          renderSkipped: null
        }
      },
      updateTask: async (_issue, { body }) => {
        bodies.push(body as string)
        if (over.failRestore && bodies.length > 1) throw new Error('forge-write message')
        return { url: 'https://example.test/issues/7' }
      }
    })
    const deps: ObjectivesDeps = {
      forge,
      requirePrincipal: () => {},
      resolvePrincipals: () => ['someone'],
      fetchIssue: async () => ({
        number: 7,
        body: issueBody,
        title: '[demo] 1 — A task',
        labels: ['vinaya/tranche:demo'],
        comments: (over.comments ?? [frozenComment]) as never
      }),
      supersede: (async (input: unknown) => {
        supersedes.push(input)
        return { commentUrl: 'https://example.test/brief-v2' }
      }) as never,
      postComment: async (_ref, marker, body) => {
        posted.push({ marker, body })
        return 'https://example.test/record'
      },
      ...over
    }
    return { deps, bodies, gated, supersedes, posted }
  }

  const input = (over: Partial<{ documentation: string; reason: string }> = {}) => ({
    issue: 7,
    documentation: newSection,
    reason: 'the source moved',
    ...over
  })
  const marker = `${documentationEditMarkerPrefixes()[0]}`

  it('writes the given section through the gate, leaves every other section, supersedes and posts one record', async () => {
    const { deps, bodies, gated, supersedes, posted } = documentationDeps()
    const out = await editDocumentation(input(), {}, deps)
    expect(out).toEqual({
      ok: true,
      briefUrl: 'https://example.test/brief-v2',
      recordUrl: 'https://example.test/record'
    })
    expect(bodies).toEqual([issueBody.replace('- `a/old.md` — what it governs (O1)', newSection)])
    expect(gated).toEqual(bodies)
    expect(supersedes).toEqual([{ tranche: 'demo', n: 1, supersede: { reason: 'the source moved' } }])
    expect(posted).toEqual([
      {
        marker: `${marker}1 -->`,
        body: [
          'Previous:',
          '- `a/old.md` — what it governs (O1)',
          '',
          'Now:',
          newSection,
          '',
          'Reason: the source moved'
        ].join('\n')
      }
    ])
    expect(marker).not.toBe(objectivesVersionMarkerPrefixes()[0])
  })

  it('accepts the section with its heading and numbers the record after an earlier one', async () => {
    const earlier = { body: `${marker}1 -->\nPrevious:`, url: 'r1', author: 'someone' }
    const { deps, bodies, posted } = documentationDeps({ comments: [frozenComment, earlier] })
    const out = await editDocumentation(input({ documentation: `## Documentation\n\n${newSection}\n` }), {}, deps)
    expect(out.ok).toBe(true)
    expect(bodies[0]).toContain(`## Documentation\n\n${newSection}\n\n## Test plan`)
    expect(posted[0]?.marker).toBe(`${marker}2 -->`)
  })

  it('checks the Principal before the Issue is read', async () => {
    let fetched = false
    const { deps, bodies, posted } = documentationDeps({
      requirePrincipal: () => refuse([finding('principal-only')]),
      fetchIssue: async () => {
        fetched = true
        throw new Error('unreachable')
      }
    })
    const out = await editDocumentation(input(), {}, deps)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('principal-only')
    expect(fetched).toBe(false)
    expect(bodies).toEqual([])
    expect(posted).toEqual([])
  })

  it('refuses an Issue with no frozen brief and names the ordinary Issue edit', async () => {
    const { deps, bodies, supersedes, posted } = documentationDeps({ comments: [] })
    const out = await editDocumentation(input(), {}, deps)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.findings[0]?.check).toBe('documentation-not-frozen')
      expect(out.findings[0]?.agent_recovery_prompt).toContain('task_issue_edit')
    }
    expect([bodies, supersedes, posted]).toEqual([[], [], []])
  })

  it('refuses an empty reason and a reason on two lines', async () => {
    for (const reason of ['  ', 'first line\nsecond line']) {
      const { deps, bodies, supersedes, posted } = documentationDeps()
      const out = await editDocumentation(input({ reason }), {}, deps)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.findings[0]?.check).toBe('forge-args')
      expect([bodies, supersedes, posted]).toEqual([[], [], []])
    }
  })

  it('refuses a section the write gate refuses: a line with two code-spanned paths', async () => {
    const { deps, bodies, gated, supersedes, posted } = documentationDeps()
    const out = await editDocumentation(
      input({ documentation: '- `a/one.md` and `a/two.md` — what they govern (O1)' }),
      {},
      deps
    )
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.message).toContain('own line')
    expect(gated).toHaveLength(1)
    expect([bodies, supersedes, posted]).toEqual([[], [], []])
  })

  it('refuses a section that would change another frozen section', async () => {
    const { deps, bodies, posted } = documentationDeps()
    const out = await editDocumentation(input({ documentation: `${newSection}\n## Surface\n\nin: x` }), {}, deps)
    expect(out.ok).toBe(false)
    expect([bodies, posted]).toEqual([[], []])
  })

  it('refuses a section that equals the one the Issue holds', async () => {
    const { deps, bodies, posted } = documentationDeps()
    const out = await editDocumentation(input({ documentation: '- `a/old.md` — what it governs (O1)' }), {}, deps)
    expect(out.ok).toBe(false)
    expect([bodies, posted]).toEqual([[], []])
  })

  it('puts the previous Issue body back and posts no record when the supersede fails', async () => {
    const { deps, bodies, posted } = documentationDeps({
      supersede: (async () => {
        throw new Error('supersede refused')
      }) as never
    })
    await expect(editDocumentation(input(), {}, deps)).rejects.toThrow('supersede refused')
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toContain(newSection)
    expect(bodies[1]).toBe(issueBody)
    expect(posted).toEqual([])
  })

  it('names both failures when the restore after a failed supersede also fails', async () => {
    const { deps, posted } = documentationDeps({
      failRestore: true,
      supersede: (async () => {
        throw new Error('supersede refused')
      }) as never
    })
    await expect(editDocumentation(input(), {}, deps)).rejects.toThrow(
      /supersede refused[\s\S]*Restoring Issue 7's previous body also failed[\s\S]*Documentation section/
    )
    expect(posted).toEqual([])
  })
})

describe('vibe update with a stubbed forge', () => {
  const A = 'apps/cli/src/lib/a.ts'
  const B = 'apps/cli/src/commands/b.ts'
  /** A published vibe body, as the vibe ship composes it. */
  const vibeBody = (
    o: {
      project?: string
      outcomes?: string[]
      in?: string
      out?: string
      account?: string
      files?: string[]
      tail?: string
    } = {}
  ) =>
    [
      `**Project:** ${o.project ?? 'cli'}`,
      '',
      '## Objectives',
      '',
      ...(o.outcomes ?? ['A lib reads the config.', 'The command prints it.']).map((t, i) => `O${i + 1}. ${t}`),
      '',
      '## Surface',
      '',
      `in: ${o.in ?? 'apps/cli/src/lib'}`,
      `out: ${o.out ?? 'node_modules'}`,
      '',
      `**Boundary** — ${o.account ?? 'The config is read once.'} Pinned files: ${(o.files ?? [A]).map((f) => `\`${f}\``).join(', ')}.`,
      ...(o.tail === undefined ? [] : ['', o.tail]),
      ''
    ].join('\n')
  const published = vibeBody()
  const grown = vibeBody({
    in: 'apps/cli/src/lib, apps/cli/src/commands',
    files: [A, B],
    outcomes: ['A lib reads the config.', 'The command prints it.', 'The command names a missing key.']
  })
  const frozenComment = { body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief', url: 'u', author: 'someone' }

  function vibeDeps(over: Partial<ObjectivesDeps> & { labels?: string[]; comments?: unknown[]; body?: string } = {}) {
    const bodies: string[] = []
    const supersedes: unknown[] = []
    const posted: { marker: string; body: string }[] = []
    const labels = over.labels ?? ['vinaya/vibe']
    const forge = stubForge({
      fetchLabels: async () => ({ labels }),
      updateTask: async (_issue, { body }) => {
        bodies.push(body as string)
        return { url: 'https://example.test/issues/9' }
      }
    })
    const deps: ObjectivesDeps = {
      forge,
      requirePrincipal: () => {},
      resolvePrincipals: () => ['someone'],
      fetchIssue: async () => ({
        number: 9,
        body: over.body ?? published,
        title: 'Feat(cli): The command prints the config',
        labels,
        comments: (over.comments ?? [frozenComment]) as never
      }),
      supersede: (async (input: unknown) => {
        supersedes.push(input)
        return { commentUrl: 'https://example.test/brief-v2' }
      }) as never,
      postComment: async (_ref, marker, body) => {
        posted.push({ marker, body })
        return 'https://example.test/record'
      },
      ...over
    }
    return { deps, bodies, supersedes, posted }
  }
  const input = (body: string, reason = 'the branch grew') => ({ issue: 9, body, reason })
  const marker = '<!-- vinaya:vibe-update:v'

  it('vibe update: an added folder, file and sentence give one Issue write, one superseding brief and one record', async () => {
    const { deps, bodies, supersedes, posted } = vibeDeps()
    const out = await updateVibeIssue(input(grown), {}, deps)
    expect(out).toEqual({
      ok: true,
      written: true,
      briefUrl: 'https://example.test/brief-v2',
      recordUrl: 'https://example.test/record',
      changes: {
        addedFolders: ['apps/cli/src/commands'],
        removedFolders: [],
        addedFiles: [B],
        removedFiles: [],
        addedOutcomes: [{ id: 'O3', text: 'The command names a missing key.' }],
        project: null
      },
      protectedPaths: []
    })
    expect(bodies).toEqual([grown])
    expect(supersedes).toEqual([{ issue: 9, supersede: { reason: 'the branch grew' } }])
    expect(posted).toEqual([
      {
        marker: `${marker}1 -->`,
        body: [
          'Added folders: `apps/cli/src/commands`',
          'Removed folders: none',
          `Added files: \`${B}\``,
          'Removed files: none',
          'Added outcomes:',
          'O3. The command names a missing key.',
          '',
          'Reason: the branch grew'
        ].join('\n')
      }
    ])
  })

  it('vibe update: numbers its record after earlier ones and records a changed Project line', async () => {
    const earlier = { body: `${marker}1 -->\nAdded folders: none`, url: 'r1', author: 'someone' }
    const { deps, posted } = vibeDeps({ comments: [frozenComment, earlier] })
    const out = await updateVibeIssue(input(vibeBody({ project: 'cli, vinaya' })), {}, deps)
    expect(out.ok && out.written).toBe(true)
    expect(posted[0]?.marker).toBe(`${marker}2 -->`)
    expect(posted[0]?.body).toContain('Project: **Project:** cli → **Project:** cli, vinaya')
  })

  it('vibe update restores the published body when posting the superseding brief fails', async () => {
    const { deps, bodies, posted } = vibeDeps({
      supersede: async () => {
        throw new Error('could not post the superseding brief')
      }
    })
    await expect(updateVibeIssue(input(grown), {}, deps)).rejects.toThrow('could not post the superseding brief')
    expect(bodies).toEqual([grown, published])
    expect(posted).toEqual([])
  })

  it('vibe update: records the changed declaration after a fenced Project example', async () => {
    const example = '~~~markdown\n**Project:** example\n~~~\n\n'
    const original = example + published.replace('**Project:** cli', 'Project:\ncli')
    const corrected = example + vibeBody({ project: 'vinaya' })
    const { deps, bodies, supersedes, posted } = vibeDeps({ body: original })
    const out = await updateVibeIssue(input(corrected), {}, deps)
    expect(out.ok && out.written).toBe(true)
    expect(bodies).toEqual([corrected])
    expect(supersedes).toHaveLength(1)
    expect(posted[0]?.body).toContain('Project: **Project:** cli → **Project:** vinaya')
  })

  it('vibe update: a removed folder and file are allowed and recorded', async () => {
    const two = vibeBody({ in: 'apps/cli/src/lib, apps/cli/src/commands', files: [A, B] })
    const { deps, posted } = vibeDeps({ body: two })
    const out = await updateVibeIssue(input(vibeBody({ files: [A] })), {}, deps)
    expect(out.ok && out.written && out.changes.removedFolders).toEqual(['apps/cli/src/commands'])
    expect(posted[0]?.body).toContain(`Removed files: \`${B}\``)
  })

  it('vibe update: a body equal to the published one writes nothing and says so', async () => {
    const { deps, bodies, supersedes, posted } = vibeDeps()
    const out = await updateVibeIssue(input(published.replace('in: ', 'in:  ')), {}, deps)
    expect(out.ok && !out.written && out.message).toContain('nothing was written')
    expect([bodies, supersedes, posted]).toEqual([[], [], []])
  })

  const refused: Array<[string, string, string]> = [
    [
      'a reworded sentence',
      vibeBody({ outcomes: ['A lib reads the whole config.', 'The command prints it.'] }),
      'vibe-update-outcome-changed'
    ],
    ['a dropped sentence', vibeBody({ outcomes: ['A lib reads the config.'] }), 'vibe-update-outcome-changed'],
    [
      'a moved sentence',
      vibeBody({ outcomes: ['The command prints it.', 'A lib reads the config.'] }),
      'vibe-update-outcome-changed'
    ],
    ['a changed account', vibeBody({ account: 'The config is read twice.' }), 'vibe-update-account-changed'],
    ['a changed out: line', vibeBody({ out: 'node_modules, dist' }), 'vibe-update-other-section'],
    ['another section added', vibeBody({ tail: '## Test plan\n\nunit-tests-only' }), 'vibe-update-other-section']
  ]
  for (const [what, body, check] of refused) {
    it(`vibe update: refuses ${what} and writes nothing`, async () => {
      const { deps, bodies, supersedes, posted } = vibeDeps()
      const out = await updateVibeIssue(input(body), {}, deps)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.findings[0]?.check).toBe(check)
      expect([bodies, supersedes, posted]).toEqual([[], [], []])
    })
  }

  it('vibe update: refuses a planned task, an Issue without a brief and a stranger, writing nothing', async () => {
    const cases: Array<[Parameters<typeof vibeDeps>[0], string]> = [
      [{ labels: ['vinaya/vibe', 'vinaya/tranche:demo'] }, 'vibe-update-not-vibe'],
      [{ labels: ['vinaya/tranche:demo'] }, 'vibe-update-not-vibe'],
      [{ comments: [] }, 'vibe-update-not-frozen'],
      [{ requirePrincipal: () => refuse([finding('principal-only')]) }, 'principal-only']
    ]
    for (const [over, check] of cases) {
      const { deps, bodies, supersedes, posted } = vibeDeps(over)
      const out = await updateVibeIssue(input(grown), {}, deps)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.findings[0]?.check).toBe(check)
      expect([bodies, supersedes, posted]).toEqual([[], [], []])
    }
  })

  it('vibe update: refuses an empty or two-line reason before any read', async () => {
    for (const reason of [' ', 'one\ntwo']) {
      const { deps, bodies } = vibeDeps({
        fetchIssue: async () => {
          throw new Error('unreachable')
        }
      })
      const out = await updateVibeIssue(input(grown, reason), {}, deps)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.findings[0]?.check).toBe('forge-args')
      expect(bodies).toEqual([])
    }
  })

  it('vibe update: a failed brief puts the published text back and posts no record', async () => {
    const { deps, bodies, posted } = vibeDeps({
      supersede: (async () => {
        throw new Error('supersede refused')
      }) as never
    })
    await expect(updateVibeIssue(input(grown), {}, deps)).rejects.toThrow('supersede refused')
    expect(bodies).toEqual([grown, published])
    expect(posted).toEqual([])
  })

  it('vibe update: names each protected administrative path the new Surface newly covers', async () => {
    const { deps } = vibeDeps()
    const out = await updateVibeIssue(
      input(vibeBody({ in: 'apps/cli/src/lib, .github/workflows', files: [A, '.github/workflows/ci.yml'] })),
      {},
      deps
    )
    expect(out.ok && out.written && out.protectedPaths).toEqual(['.github/', '.github/workflows/ci.yml'])
  })
})

describe('refusal capture is fail-closed', () => {
  it('turns a refusal deep in awaited work into findings, never a pass', async () => {
    const r = await captureRefusal(async () => {
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
      refuse([finding('deep')])
      return 'continued'
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0]?.check).toBe('deep')
  })

  it('rethrows an unrelated error rather than reporting a refusal', async () => {
    await expect(
      captureRefusal(() => {
        throw new Error('not a refusal')
      })
    ).rejects.toThrow('not a refusal')
  })
})

describe('printIssueSurface pass', () => {
  it('returns the forced set and its rendering for a parseable Surface', async () => {
    const body = '## Surface\n\nin: packages/ui/**\nout: —\n\n**Project:** vinaya\n'
    const out = await withBody(body, (f) => printIssueSurface(['--body-file', f]))
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.json).toBe(false)
      expect(out.text.length).toBeGreaterThan(0)
    }
    const asJson = await withBody(body, (f) => printIssueSurface(['--body-file', f, '--json']))
    expect(asJson.ok && asJson.json).toBe(true)
  })
})

describe('renderBrief with a stubbed assembler', () => {
  it('returns the rendered brief on a pass', async () => {
    const out = await renderBrief({ trancheSlug: 't', taskId: '1' }, (async () => ({
      ok: true,
      brief: 'BRIEF'
    })) as never)
    expect(out).toEqual({ ok: true, brief: 'BRIEF', waiting: [] })
  })

  it('asks the tranche assembly for a preview and returns the waiting reasons beside the brief', async () => {
    const seen: unknown[] = []
    const out = await renderBrief({ trancheSlug: 't', taskId: '2', globs: ['g'] }, (async (...args: unknown[]) => {
      seen.push(args)
      return { ok: true, brief: 'BRIEF', issue: 5, waiting: ['depends on 1'] }
    }) as never)
    expect(out).toEqual({ ok: true, brief: 'BRIEF', waiting: ['depends on 1'] })
    expect(seen).toEqual([['t', '2', ['g'], undefined, { preview: true }]])
  })

  it('renders a single Issue by its number alone through the Issue assembly, asking for a preview', async () => {
    const seen: unknown[] = []
    const out = await renderBrief(
      { issue: 42 },
      (async () => {
        throw new Error('the tranche assembly must not run')
      }) as never,
      (async (...args: unknown[]) => {
        seen.push(args)
        return { ok: true, brief: 'ISSUE BRIEF', issue: 42, waiting: [] }
      }) as never
    )
    expect(out).toEqual({ ok: true, brief: 'ISSUE BRIEF', waiting: [] })
    expect(seen).toEqual([[42, undefined, { preview: true }]])
  })

  it('returns the missing facts as a refusal', async () => {
    const out = await renderBrief({ trancheSlug: 't', taskId: '1' }, (async () => ({
      ok: false,
      missing: ['a', 'b']
    })) as never)
    expect(out).toEqual({ ok: false, missing: ['a', 'b'] })
  })

  it('lets an assembler failure (the forge) propagate', async () => {
    await expect(
      renderBrief({ trancheSlug: 't', taskId: '1' }, async () => {
        throw new Error('forge down')
      })
    ).rejects.toThrow('forge down')
  })
})

describe('publishApprovedTasks', () => {
  const REVISION = 'a'.repeat(40)
  const TRANCHE = 'demo'
  const rationale = (edges: string) => `Boundary.\n\n**Dependency rationale** — ${edges}\n\n**Next** — x`
  const plan = (): PlanDraft => ({
    schemaVersion: 1,
    tranche: TRANCHE,
    revision: REVISION,
    reviewQuestionVersion: 'q1',
    tasks: [
      { number: 1, issue: null, title: 'First', body: rationale('`Depends-on: —`'), labels: ['b'] },
      { number: 2, issue: null, title: 'Second', body: rationale('`Depends-on: 1`'), labels: [] },
      { number: 3, issue: null, title: 'Third', body: rationale('`Depends-on: 2`'), labels: [] }
    ],
    scope: [{ item: 'Alpha', disposition: { kind: 'delivered', task: 1 } }]
  })

  let dir = ''
  const setup = (
    approvedTasks: number[] = [1, 2, 3],
    stored: PlanDraft = plan(),
    principal: string | null = draftFingerprint(stored)
  ) => {
    dir = mkdtempSync(join(tmpdir(), 'plan-publish-'))
    writePlanDraft(dir, stored)
    const round = {
      round: 1,
      fingerprint: draftFingerprint(stored),
      agent: 'codex' as const,
      scope: null,
      review: {
        schemaVersion: 1 as const,
        draftFingerprint: draftFingerprint(stored),
        questionVersion: 'q1',
        revision: REVISION,
        summary: 'reviewed',
        answers: [],
        findings: [],
        confirmations: []
      },
      verdict: 'approved' as const,
      approvedTasks,
      taskHashes: Object.fromEntries(stored.tasks.map((t) => [String(t.number), taskHash(t)]))
    }
    writeReviewState(dir, {
      ...emptyReviewState(TRANCHE),
      rounds: [round],
      approvals: principal === null ? [] : [{ fingerprint: principal, afterRounds: 1 }]
    })
    return { runtimeDir: dir, readDraft: (t: string) => readPlanDraft(dir, t), roundLimit: 2 }
  }
  const cleanup = () => rmSync(dir, { recursive: true, force: true })

  it('refuses publication while a correction holds the tranche', async () => {
    const deps = setup()
    const { forge, written } = recordingForge()
    const release = takePlanLock(dir, TRANCHE, 'correction')
    if (!release) throw new Error('the test could not take the correction lock')
    try {
      const blocked = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(blocked).toMatchObject({ ok: false, busy: true })
      expect(written).toEqual([])
    } finally {
      release()
    }
    expect((await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)).ok).toBe(true)
    cleanup()
  })

  it('refuses approval while a draft write holds the tranche and permits a retry', async () => {
    const draft = plan()
    const deps = setup([1, 2, 3], draft, null)
    const input = { tranche: TRANCHE, fingerprint: draftFingerprint(draft) }
    try {
      const release = takePlanLock(dir, TRANCHE, 'write')
      if (!release) throw new Error('the test could not take the write lock')
      try {
        expect(await approveStoredPlanReview(input, deps)).toMatchObject({
          ok: false,
          findings: [{ recovery: 'Retry approval once the active operation ends.', busy: true }]
        })
      } finally {
        release()
      }
      expect((await approveStoredPlanReview(input, deps)).ok).toBe(true)
    } finally {
      cleanup()
    }
  })

  for (const change of ['principal approval', 'recorded Issue', 'forge-only Issue', 'different fingerprint'] as const) {
    it(`refuses a correction submission after ${change} arrived`, async () => {
      const original = plan()
      const deps = setup([1, 2, 3], original, null)
      const expected = draftFingerprint(original)
      const changed = { ...original, scopeDocument: 'A different scope.' }
      const revision = { ...original, scopeDocument: 'The Planner correction.' }
      if (change === 'principal approval') {
        expect((await approveStoredPlanReview({ tranche: TRANCHE, fingerprint: expected }, deps)).ok).toBe(true)
      } else if (change === 'recorded Issue') {
        writePlanDraft(dir, {
          ...original,
          tasks: original.tasks.map((task) => ({ ...task, issue: 10 + task.number }))
        })
      } else if (change === 'different fingerprint') {
        writePlanDraft(dir, changed)
      }
      const protectedDraft = readPlanDraft(dir, TRANCHE)
      try {
        expect((await submitPlanDraft(revision, dir, expected, async () => change === 'forge-only Issue')).ok).toBe(
          false
        )
        expect(readPlanDraft(dir, TRANCHE)).toEqual(protectedDraft)
      } finally {
        cleanup()
      }
    })
  }

  /** A forge that records each Issue written (title, body, labels) and each gate call, and numbers the Issues from 101. */
  function recordingForge(over: Partial<PlannerForge> = {}) {
    const written: { title: string; body: string; labels: string[] }[] = []
    const live = new Map<number, { title: string; body: string; labels: string[] }>()
    const gated: { draftTasks: unknown; body: string | null }[] = []
    const forge = stubForge({
      validate: async (body, _title, _labels, _retry, _n, _src, draftTasks) => {
        gated.push({ draftTasks, body })
        return { errors: [], blocking: false, renderSkipped: null }
      },
      createTask: async ({ title, body, labels }) => {
        const issue = { title, body: body ?? '', labels: labels ?? [] }
        written.push(issue)
        const number = 100 + written.length
        live.set(number, issue)
        return { number, url: `https://example.test/issues/${number}` }
      },
      readIssue: async (n) => live.get(n) as { title: string; body: string; labels: string[] },
      listOpenIssuesWithLabel: async () => [...live].map(([number, i]) => ({ number, ...i })),
      ...over
    })
    return { forge, written, gated, live }
  }

  describe('the summary of a task, through the real Issue gate', () => {
    const body = (summary: string | null) =>
      [
        '**Project:** cli',
        '',
        ...(summary === null ? [] : ['## Summary', '', summary, '']),
        '## Objectives',
        '',
        'O1. The reader of `src/a.ts` is told what it holds.',
        '',
        '## Documentation',
        '',
        'None.',
        '',
        '## Surface',
        '',
        'in: src',
        'out: —',
        '',
        '## Parts',
        '',
        'Part 1 (O1) — the reader is told what the file holds.',
        '',
        '## Test plan',
        '',
        '```',
        'bun test src/a.test.ts → passes: the reader is told what it holds (O1)',
        '```',
        '',
        '## Stop conditions',
        '',
        '- None.',
        '',
        "## Task Issue — Planner's rationale",
        '',
        "**Boundary** — In: `src/a.ts`, the fixture's own source. Out: nothing.",
        '',
        '**Sizing** — n/a, test fixture.',
        '',
        '**Project(s) + blast radius** — `Project: cli`. No shared-primitive fan-out.',
        '',
        '**Dependency rationale** — `Depends-on: —`; `Conflicts-with: —`.',
        '',
        '**Traps to avoid** — n/a.',
        '',
        '**Suggested agent-class** — fast — test fixture.',
        '',
        '**Stop-and-escalate** — n/a.',
        '',
        '**Docs to keep coherent** — no-doc-surface.'
      ].join('\n')
    const GOOD = 'The reader is now told what the file holds.'
    const LONG = Array.from({ length: 81 }, () => 'word').join(' ')
    const planned = (summary: string | null, single = false): PlanDraft => ({
      ...plan(),
      ...(single ? { singleIssue: true } : {}),
      tasks: [
        {
          number: 1,
          issue: null,
          title: single ? 'Fix(fixture): Tell the reader' : 'Tell the reader',
          body: body(summary),
          labels: []
        }
      ]
    })

    /** A checkout holding the pinned file, and a `gh` that names the Principal and lists nothing. */
    async function inCheckout(run: () => Promise<void>): Promise<void> {
      const tmp = mkdtempSync(join(tmpdir(), 'plan-summary-'))
      const repo = join(tmp, 'repo')
      const bin = join(tmp, 'bin')
      mkdirSync(join(repo, 'src'), { recursive: true })
      mkdirSync(bin)
      writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1\n')
      writeFileSync(join(repo, 'src', 'a.test.ts'), 'export {}\n')
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo })
      git('init', '-q', '-b', 'main')
      git('add', '.')
      git('-c', 'user.email=a@example.com', '-c', 'user.name=A', 'commit', '-q', '-m', 'seed')
      git('remote', 'add', 'origin', repo)
      const config = Buffer.from(JSON.stringify({ principals: ['maintainer'] })).toString('base64')
      writeFileSync(
        join(bin, 'gh'),
        [
          '#!/bin/sh',
          `if [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${config}'; exit 0; fi`,
          `if [ "$1 $2" = "repo view" ]; then echo 'test-owner/test-repo'; exit 0; fi`,
          `if [ "$2" = "list" ]; then echo '[]'; exit 0; fi`,
          `case "$2" in repos/*/issues\\?*) echo '[]'; exit 0 ;; esac`,
          'exit 1',
          ''
        ].join('\n'),
        { mode: 0o755 }
      )
      const saved = {
        cwd: process.cwd(),
        path: process.env.PATH,
        repo: process.env.VINAYA_REPO,
        github: process.env.GITHUB_REPOSITORY
      }
      process.env.PATH = `${bin}:${saved.path ?? ''}`
      process.env.VINAYA_REPO = 'test-owner/test-repo'
      process.env.GITHUB_REPOSITORY = 'test-owner/test-repo'
      process.chdir(repo)
      try {
        await run()
      } finally {
        process.chdir(saved.cwd)
        process.env.PATH = saved.path
        if (saved.repo === undefined) delete process.env.VINAYA_REPO
        else process.env.VINAYA_REPO = saved.repo
        if (saved.github === undefined) delete process.env.GITHUB_REPOSITORY
        else process.env.GITHUB_REPOSITORY = saved.github
        rmSync(tmp, { recursive: true, force: true })
      }
    }

    const realForge = (over: Partial<PlannerForge> = {}) =>
      recordingForge({ validate: validateTaskIssueOutcome, ...over })
    const summaryFinding = (findings: Array<{ message: string; agent_recovery_prompt: string }>) =>
      findings.find((f) => f.message.includes('issue-validation Summary'))

    it('refuses a create without a summary with writing guidance', async () => {
      await inCheckout(async () => {
        const { forge, written } = realForge()
        const out = await createIssue(
          { title: 'Fix(fixture): Tell the reader', body: body(null), labels: [], validateOnly: true },
          {},
          forge
        )
        expect(out.ok).toBe(false)
        if (!out.ok) {
          expect(summaryFinding(out.findings)?.agent_recovery_prompt).toContain('Add one `## Summary` section')
        }
        expect(written).toEqual([])
      })
    }, 60000)

    for (const single of [false, true]) {
      const kind = single ? 'single' : 'tranche'
      it(`writes no ${kind} Issue for an approved task without a summary`, async () => {
        await inCheckout(async () => {
          const draft = planned(null, single)
          const deps = setup([1], draft)
          const { forge, written } = realForge()
          try {
            const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
            expect(out.ok).toBe(false)
            if (!out.ok) {
              expect(summaryFinding(out.findings)?.agent_recovery_prompt).toContain('Add one `## Summary` section')
            }
            expect(written).toEqual([])
          } finally {
            cleanup()
          }
        })
      }, 60000)

      it(`publishes an approved ${kind} task with its summary intact`, async () => {
        await inCheckout(async () => {
          const draft = planned(GOOD, single)
          const deps = setup([1], draft)
          const { forge, written } = realForge()
          try {
            const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
            expect(out.ok).toBe(true)
            expect(written.map((w) => w.body)).toEqual([body(GOOD)])
          } finally {
            cleanup()
          }
        })
      }, 60000)
    }

    it('adopts the matching Issue an interrupted publication wrote, without a summary', async () => {
      await inCheckout(async () => {
        const draft = planned(null)
        const deps = setup([1], draft)
        const existing = publishedIssueOf(draft, draft.tasks[0] as PlanDraft['tasks'][number])
        const { forge, written } = realForge({
          listOpenIssuesWithLabel: async () => [{ number: 55, ...existing }],
          readIssue: async () => existing
        })
        try {
          const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
          expect(out.ok).toBe(true)
          if (out.ok) expect(out.tasks.map((t) => [t.issue, t.alreadyPublished])).toEqual([[55, true]])
          expect(written).toEqual([])
        } finally {
          cleanup()
        }
      })
    }, 60000)

    const edit = (summary: string | null, forge: PlannerForge) =>
      editIssue({ issue: '7', title: 'Fix(fixture): Tell the reader', body: body(summary) }, {}, forge)
    const editForge = () =>
      stubForge({
        validate: validateTaskIssueOutcome,
        fetchLabels: async () => ({ labels: [] }),
        readComments: async () => []
      })

    it('edits a published Issue that has no summary', async () => {
      await inCheckout(async () => {
        const forge = editForge()
        const out = await edit(null, forge)
        expect(out.ok ? [] : out.findings.map((f) => f.message)).toEqual([])
        expect(forge.calls).toContain('edit issue 7')
      })
    }, 60000)

    it('refuses an invalid summary supplied to a published Issue', async () => {
      await inCheckout(async () => {
        const forge = editForge()
        const out = await edit(LONG, forge)
        expect(out.ok).toBe(false)
        if (!out.ok) expect(summaryFinding(out.findings)?.message).toContain('has 81 words')
        expect(forge.calls).toEqual([])
      })
    }, 60000)
  })

  it('writes each approved task as its preview Issue in task order and records the numbers, keeping the approval', async () => {
    const deps = setup()
    const { forge, written, gated } = recordingForge()
    const before = plan()
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.tasks.map((t) => [t.task, t.issue, t.alreadyPublished])).toEqual([
      [1, 101, false],
      [2, 102, false],
      [3, 103, false]
    ])
    expect(out.tasks[0]?.url).toBe('https://example.test/issues/101')
    expect(written).toEqual(before.tasks.map((t) => publishedIssueOf(before, t)))
    // a bare `Depends-on: 1` reaches the gate with the draft's whole task list
    // three judged before the first write, then each again inside its write
    expect(gated).toHaveLength(6)
    expect(gated[1]?.draftTasks).toEqual([
      { id: '1', issue: null },
      { id: '2', issue: null },
      { id: '3', issue: null }
    ])
    expect(gated[4]?.draftTasks).toEqual([
      { id: '1', issue: 101 },
      { id: '2', issue: null },
      { id: '3', issue: null }
    ])
    const stored = readPlanDraft(dir, TRANCHE) as PlanDraft
    expect(stored.tasks.map((t) => t.issue)).toEqual([101, 102, 103])
    const status = planReviewStatus(deps, TRANCHE)
    expect(status.ok && status.status.approved).toBe(true)
    expect(status.ok && status.status.approvedTasks).toEqual([1, 2, 3])
    cleanup()
  })

  it('writes only the named approved tasks', async () => {
    const deps = setup()
    const { forge, written } = recordingForge()
    const out = await publishApprovedTasks({ tranche: TRANCHE, tasks: [3, 1] }, {}, forge, dir, deps)
    expect(out.ok && out.tasks.map((t) => t.task)).toEqual([1, 3])
    expect(written.map((w) => w.title)).toEqual(['[demo] 1 — First', '[demo] 3 — Third'])
    cleanup()
  })

  it('reports a task that already has an Issue number and never writes it a second time', async () => {
    const stored = plan()
    stored.tasks[0]!.issue = 55
    const deps = setup([1, 2, 3], stored)
    const { forge, written, live } = recordingForge()
    live.set(55, publishedIssueOf(stored, stored.tasks[0] as PlanDraft['tasks'][number]))
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.tasks[0]).toEqual({ task: 1, issue: 55, url: null, alreadyPublished: true })
    expect(written.map((w) => w.title)).toEqual(['[demo] 2 — Second', '[demo] 3 — Third'])
    cleanup()
  })

  it('writes nothing when no draft is stored', async () => {
    dir = mkdtempSync(join(tmpdir(), 'plan-publish-'))
    const { forge, written } = recordingForge()
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, {
      runtimeDir: dir,
      readDraft: (t) => readPlanDraft(dir, t),
      roundLimit: 2
    })
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('no draft is stored')
    expect(written).toEqual([])
    cleanup()
  })

  it('writes nothing when the stored draft’s current fingerprint is not approved', async () => {
    const deps = setup()
    const changed = plan()
    changed.tasks[1]!.title = 'Second, revised'
    writePlanDraft(dir, changed)
    const { forge, written } = recordingForge()
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('is not approved')
    expect(written).toEqual([])
    cleanup()
  })

  it('writes nothing when the Principal did not approve the reviewer-approved draft', async () => {
    const deps = setup([1, 2, 3], plan(), null)
    const { forge, written } = recordingForge()
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('the Principal has not approved')
    expect(written).toEqual([])
    cleanup()
  })

  it('writes nothing when the Principal approved an earlier fingerprint only', async () => {
    const deps = setup([1, 2, 3], plan(), `sha256:${'0'.repeat(64)}`)
    const { forge, written } = recordingForge()
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('earlier fingerprint does not apply')
    expect(written).toEqual([])
    cleanup()
  })

  it('publishes a draft whose approval carried across a prose edit once the Principal approved its new fingerprint, and not before', async () => {
    const deps = setup()
    // The round as the coordinator now stores it, with the hashes of the parts it judged.
    const state = readReviewState(dir, TRANCHE)
    const judged = plan()
    writeReviewState(dir, {
      ...state,
      rounds: state.rounds.map((r) => ({
        ...r,
        judgedHash: draftJudgedHash(judged),
        judgedTaskHashes: Object.fromEntries(judged.tasks.map((t) => [String(t.number), taskJudgedHash(t)]))
      }))
    })
    const edited = plan()
    edited.tasks[1]!.title = 'Second, revised'
    edited.tasks[1]!.body = edited.tasks[1]!.body.replace('Boundary.', 'Boundary, reworded.')
    writePlanDraft(dir, edited)
    const status = planReviewStatus(deps, TRANCHE)
    expect(status.ok && status.status.approved).toBe(true)
    expect(status.ok && status.status.stale).toBe(false)
    expect(status.ok && status.status.approvedTasks).toEqual([1, 2, 3])

    const { forge, written } = recordingForge()
    const before = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(before.ok).toBe(false)
    expect(!before.ok && before.findings[0]?.message).toContain('the Principal has not approved')
    expect(written).toEqual([])

    const approval = approvePlanReview(deps, { tranche: TRANCHE, fingerprint: draftFingerprint(edited) })
    expect(approval.ok).toBe(true)
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    expect(written.map((w) => w.title)).toEqual(['[demo] 1 — First', '[demo] 2 — Second, revised', '[demo] 3 — Third'])
    cleanup()
  })

  it('publishes a draft in which only conflict edges changed once the Principal approved its new fingerprint, with no further round', async () => {
    const deps = setup()
    // The round as the coordinator now stores it, with the hashes that leave conflict edges out.
    const state = readReviewState(dir, TRANCHE)
    const judged = plan()
    writeReviewState(dir, {
      ...state,
      rounds: state.rounds.map((r) => ({
        ...r,
        judgedHashOutsideConflicts: draftJudgedHashOutsideConflicts(judged),
        judgedTaskHashesOutsideConflicts: Object.fromEntries(
          judged.tasks.map((t) => [String(t.number), taskJudgedHashOutsideConflicts(t)])
        )
      }))
    })
    const edited = plan()
    edited.tasks[1]!.body = rationale('`Depends-on: 1` `Conflicts-with: 3`')
    writePlanDraft(dir, edited)

    const { forge, written } = recordingForge()
    const before = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(before.ok).toBe(false)
    expect(!before.ok && before.findings[0]?.message).toContain('the Principal has not approved')
    expect(written).toEqual([])

    expect(approvePlanReview(deps, { tranche: TRANCHE, fingerprint: draftFingerprint(edited) }).ok).toBe(true)
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    expect(written).toHaveLength(3)
    expect(written[1]?.body).toContain('Conflicts-with: 3')
    expect(readReviewState(dir, TRANCHE).rounds).toHaveLength(1)
    cleanup()
  })

  it('writes nothing when a named task is not an approved task', async () => {
    const deps = setup([1, 2])
    const { forge, written } = recordingForge()
    const out = await publishApprovedTasks({ tranche: TRANCHE, tasks: [1, 3] }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('task 3')
    expect(written).toEqual([])
    cleanup()
  })

  it('stops at a write the forge refuses and keeps the Issue numbers already recorded', async () => {
    const deps = setup()
    const { forge, written } = recordingForge()
    const write = forge.createTask
    forge.createTask = async (input) => {
      if (written.length === 1) throw new Error('tracker refused')
      return write(input)
    }
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.findings).toMatchObject([{ check: 'forge-write', message: 'The forge write failed: tracker refused' }])
    expect(out.published.map((t) => [t.task, t.issue])).toEqual([[1, 101]])
    const stored = readPlanDraft(dir, TRANCHE) as PlanDraft
    expect(stored.tasks.map((t) => t.issue)).toEqual([101, null, null])
    const status = planReviewStatus(deps, TRANCHE)
    expect(status.ok && status.status.approved).toBe(true)
    cleanup()
  })

  describe('judges every task before the first write', () => {
    const warning = makeCheckError('depends-on', 'unmerged', 'wait', 'warning')
    /** A gate that refuses the tasks titled `refused`, and warns on the first task. */
    const refusing = (refused: string[], seen: string[] = []): Partial<PlannerForge> => ({
      validate: async (_body, title) => {
        seen.push(title as string)
        const name = (title as string).split(' — ')[1] as string
        const errors = [
          ...(name === 'First' ? [warning] : []),
          ...(refused.includes(name) ? [finding(`refused-${name}`)] : [])
        ]
        return { errors, blocking: refused.includes(name), renderSkipped: null }
      }
    })

    it('writes nothing and names each refused task with its findings', async () => {
      const deps = setup()
      const { forge, written } = recordingForge(refusing(['Second', 'Third']))
      const reported: unknown[] = []
      const io = { warning: (w: unknown) => reported.push(w) }
      const out = await publishApprovedTasks({ tranche: TRANCHE }, io, forge, dir, deps)
      expect(out.ok).toBe(false)
      if (out.ok) return
      expect(written).toEqual([])
      expect(forge.posted).toEqual([])
      expect(out.published).toEqual([])
      expect((readPlanDraft(dir, TRANCHE) as PlanDraft).tasks.map((t) => t.issue)).toEqual([null, null, null])
      expect(out.findings[0]?.message).toContain('task 2, 3 of "demo", so nothing was written')
      expect(out.findings.slice(1)).toEqual([
        { ...finding('refused-Second'), message: 'task 2 of "demo": refused-Second message' },
        { ...finding('refused-Third'), message: 'task 3 of "demo": refused-Third message' }
      ])
      expect(out.warnings).toEqual([warning])
      expect(reported).toEqual([])
      cleanup()
    })

    it('writes the same Issues and records for an accepted plan, with one copy of a warning', async () => {
      const deps = setup()
      const { forge, written } = recordingForge(refusing([]))
      const reported: unknown[] = []
      const io = { warning: (w: unknown) => reported.push(w) }
      const out = await publishApprovedTasks({ tranche: TRANCHE }, io, forge, dir, deps)
      expect(out.ok).toBe(true)
      if (!out.ok) return
      expect(written).toEqual(plan().tasks.map((t) => publishedIssueOf(plan(), t)))
      expect(forge.posted.map((p) => p.issue)).toEqual([101, 102, 103])
      expect(out.warnings).toEqual([warning])
      expect(reported).toEqual([warning])
      cleanup()
    })

    it('takes over a task an interrupted publication wrote without judging it', async () => {
      const deps = setup()
      const seen: string[] = []
      const { forge, written, live } = recordingForge(refusing([], seen))
      live.set(55, publishedIssueOf(plan(), plan().tasks[0] as PlanDraft['tasks'][number]))
      let lists = 0
      const list = forge.listOpenIssuesWithLabel
      forge.listOpenIssuesWithLabel = (label) => {
        lists += 1
        return list(label)
      }
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok && out.tasks.map((t) => [t.task, t.alreadyPublished])).toEqual([
        [1, true],
        [2, false],
        [3, false]
      ])
      expect(written.map((w) => w.title)).toEqual(['[demo] 2 — Second', '[demo] 3 — Third'])
      expect(seen.filter((t) => t.endsWith('First'))).toEqual([])
      expect(seen).toHaveLength(4)
      expect(lists).toBe(1)
      cleanup()
    })

    it('runs the gate once for a plan with one task to write, and its refusal says nothing was written', async () => {
      const deps = setup()
      const seen: string[] = []
      const { forge, written } = recordingForge(refusing(['Second'], seen))
      const out = await publishApprovedTasks({ tranche: TRANCHE, tasks: [2] }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      if (out.ok) return
      expect(seen).toHaveLength(1)
      expect(written).toEqual([])
      expect(out.findings.map((f) => f.check)).toEqual(['plan-publish', 'refused-Second'])
      expect(out.findings[0]?.message).toContain('so nothing was written')
      expect(out.findings[1]?.message).toContain('task 2 of "demo": ')
      cleanup()
    })

    it('names the task, without saying nothing was written, when the gate inside a later write refuses', async () => {
      const deps = setup()
      let calls = 0
      const { forge, written } = recordingForge({
        validate: async () => {
          calls += 1
          const blocking = calls === 5
          return { errors: blocking ? [finding('brief-shape')] : [], blocking, renderSkipped: null }
        }
      })
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      if (out.ok) return
      expect(written).toHaveLength(1)
      expect(out.published.map((t) => [t.task, t.issue])).toEqual([[1, 101]])
      expect(out.findings).toEqual([{ ...finding('brief-shape'), message: 'task 2 of "demo": brief-shape message' }])
      cleanup()
    })
  })

  it('stops when the Issue reference is not numeric, after recording the earlier ones', async () => {
    const deps = setup()
    let n = 0
    const { forge } = recordingForge()
    const write = forge.createTask
    forge.createTask = async (input) => {
      n += 1
      const done = await write(input)
      return n === 1 ? done : { ...done, number: null }
    }
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.findings[0]?.message).toContain('numeric Issue reference')
    const stored = readPlanDraft(dir, TRANCHE) as PlanDraft
    expect(stored.tasks.map((t) => t.issue)).toEqual([101, null, null])
    cleanup()
  })

  it('stops at a written Issue whose read-back differs, names the task and what differs, and writes no later task', async () => {
    const deps = setup()
    const { forge, written } = recordingForge({
      readIssue: async (n) => ({ title: '[demo] 1 — First', body: `edited ${n}`, labels: ['b'] })
    })
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.findings[0]?.message).toContain('task 1')
    expect(out.findings[0]?.message).toContain('its body, labels differ')
    expect(written).toHaveLength(1)
    expect((readPlanDraft(dir, TRANCHE) as PlanDraft).tasks.map((t) => t.issue)).toEqual([null, null, null])
    cleanup()
  })

  it('compares labels as sets and ignores line endings in the read-back', async () => {
    const deps = setup()
    const { forge, written } = recordingForge()
    const readBack = forge.readIssue
    forge.readIssue = async (n) => {
      const i = await readBack(n)
      return { title: i.title, body: i.body.replace(/\n/g, '\r\n'), labels: [...i.labels].reverse() }
    }
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    expect(written).toHaveLength(3)
    cleanup()
  })

  it('stops when a written Issue cannot be read back', async () => {
    const deps = setup()
    const { forge, written } = recordingForge({
      readIssue: async () => {
        throw new Error('gh down')
      }
    })
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('could not be read back')
    expect(written).toHaveLength(1)
    cleanup()
  })

  it('finishes an interrupted publication: an Issue written but never recorded is recorded, not written again', async () => {
    const deps = setup()
    const first = recordingForge()
    let calls = 0
    const crashing: PlannerForge = {
      ...first.forge,
      readIssue: async () => {
        calls += 1
        throw new Error('process ended')
      }
    }
    const stopped = await publishApprovedTasks({ tranche: TRANCHE }, {}, crashing, dir, deps)
    expect(stopped.ok).toBe(false)
    expect(calls).toBe(1)
    expect(first.written).toHaveLength(1)

    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, first.forge, dir, deps)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.tasks.map((t) => [t.task, t.issue, t.alreadyPublished])).toEqual([
      [1, 101, true],
      [2, 102, false],
      [3, 103, false]
    ])
    expect(first.written.map((w) => w.title)).toEqual(['[demo] 1 — First', '[demo] 2 — Second', '[demo] 3 — Third'])
    expect((readPlanDraft(dir, TRANCHE) as PlanDraft).tasks.map((t) => t.issue)).toEqual([101, 102, 103])
    const status = planReviewStatus(deps, TRANCHE)
    expect(status.ok && status.status.approved).toBe(true)
    cleanup()
  })

  it('stops at an Issue already found for a task when it differs from the preview, and writes nothing', async () => {
    const deps = setup()
    const { forge, written } = recordingForge({
      listOpenIssuesWithLabel: async () => [
        { number: 40, title: '[demo] 2 — Second', body: 'other', labels: ['vinaya/tranche:demo'] }
      ]
    })
    const out = await publishApprovedTasks({ tranche: TRANCHE, tasks: [2] }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('Issue #40')
    expect(written).toEqual([])
    cleanup()
  })

  it('matches a found Issue by the task number in its title, never by the title text alone', async () => {
    const deps = setup()
    const { forge, written } = recordingForge({
      listOpenIssuesWithLabel: async () => [{ number: 40, title: '[demo] 9 — First', body: 'x', labels: [] }]
    })
    const out = await publishApprovedTasks({ tranche: TRANCHE, tasks: [1] }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    expect(written).toHaveLength(1)
    cleanup()
  })

  it('the posted record carries the reviewed parts hash', async () => {
    const deps = setup()
    const { forge, live } = recordingForge()
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    expect(forge.posted.every((p) => p.body.includes('Task reviewed parts: sha256:'))).toBe(true)
    expect(forge.posted.every((p) => p.body.includes('Task scope parts: sha256:'))).toBe(true)
    const records = forge.posted.map((p) => parsePlanReviewRecord(`${p.marker}\n${p.body}`))
    expect(records.map((r) => r?.taskReviewed)).toEqual(
      [101, 102, 103].map((n) => reviewedOf(live.get(n) as IssueText))
    )
    expect(records[1]?.related.map((r) => r.reviewed)).toEqual(
      [101, 103].map((n) => reviewedOf(live.get(n) as IssueText))
    )
    cleanup()
  })

  it('posts one review record per published task, naming its related tasks, and edits no Issue', async () => {
    const deps = setup()
    const { forge, live } = recordingForge()
    const before = plan()
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    expect(forge.posted.map((p) => p.issue)).toEqual([101, 102, 103])
    expect(forge.posted.every((p) => p.marker === '<!-- vinaya:plan-review:v1 -->')).toBe(true)
    // the comment is the only write after the three creations: every Issue still equals its preview
    for (const [i, t] of before.tasks.entries()) expect(live.get(101 + i)).toEqual(publishedIssueOf(before, t))
    const fingerprint = draftFingerprint(before)
    const hashOf = (n: number) => issueTextHash(live.get(n) as IssueText)
    const records = forge.posted.map((p) => parsePlanReviewRecord(`${p.marker}\n${p.body}`))
    expect(records.map((r) => r?.fingerprint)).toEqual([fingerprint, fingerprint, fingerprint])
    expect(records.map((r) => r?.questionVersion)).toEqual(['q1', 'q1', 'q1'])
    expect(records.map((r) => r?.taskHash)).toEqual([hashOf(101), hashOf(102), hashOf(103)])
    // task 2 depends on 1 and is depended on by 3; each side names the other, whole and outside its Documentation section
    const rel = (n: number) => ({
      issue: n,
      hash: hashOf(n),
      outsideDocumentation: issueTextHashOutsideDocumentation(live.get(n) as IssueText),
      judged: issueJudgedPartsHash(live.get(n) as IssueText),
      reviewed: reviewedOf(live.get(n) as IssueText)
    })
    expect(records.map((r) => r?.related)).toEqual([[rel(102)], [rel(101), rel(103)], [rel(102)]])
    expect(records.map((r) => r?.taskJudged)).toEqual(
      [101, 102, 103].map((n) => issueJudgedPartsHash(live.get(n) as IssueText))
    )
    expect(records.map((r) => r?.taskReviewed)).toEqual(
      [101, 102, 103].map((n) => reviewedOf(live.get(n) as IssueText))
    )
    // the records read as current against the live Issues
    for (const [i, p] of forge.posted.entries()) {
      const record = records[i] as NonNullable<(typeof records)[number]>
      expect(
        judgePlanReviewRecord({
          comments: [{ body: `${p.marker}\n${p.body}\n`, author: 'maintainer' }],
          principals: ['maintainer'],
          live: live.get(101 + i) as IssueText,
          related: new Map(record.related.map((r) => [r.issue, live.get(r.issue) as IssueText])),
          questionVersion: 'q1'
        })
      ).toEqual({ state: 'current' })
    }
    cleanup()
  })

  it('posts a record only where none is current: a second call posts nothing, and a lost record is posted again', async () => {
    const deps = setup()
    const { forge } = recordingForge()
    await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(forge.posted).toHaveLength(3)
    const again = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(again.ok).toBe(true)
    expect(forge.posted).toHaveLength(3)
    const lost = forge.posted.filter((p) => p.issue === 102)
    forge.posted.splice(forge.posted.indexOf(lost[0] as (typeof forge.posted)[number]), 1)
    await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(forge.posted.map((p) => p.issue)).toEqual([101, 103, 102])
    cleanup()
  })

  it('posts no record for a published task whose Issue differs from its preview, and says so', async () => {
    const deps = setup()
    const { forge, live } = recordingForge()
    await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    forge.posted.length = 0
    const task3 = live.get(103) as { title: string; body: string; labels: string[] }
    live.set(103, { ...task3, body: `${task3.body}\nedited` })
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.warnings.map((w) => w.message).join(' ')).toContain('Issue #103 of task 3 differs')
    expect(forge.posted.map((p) => p.issue)).toEqual([101, 102])
    cleanup()
  })

  /** Publishes the plan, then changes a judged part (the labels) of each named Issue. */
  const publishedThenChanged = async (...changed: number[]) => {
    const deps = setup()
    const { forge, live } = recordingForge()
    const first = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(first.ok && 'renewedRecords' in first).toBe(false)
    const before = forge.posted.length
    /** The records posted since the publication. */
    const posted = () => forge.posted.slice(before)
    for (const n of changed) {
      const issue = live.get(n) as { title: string; body: string; labels: string[] }
      live.set(n, { ...issue, labels: [...issue.labels, 'changed'] })
    }
    const publish = (d = deps) => publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, d)
    return { forge, posted, live, publish }
  }

  it('renews a record that only a related task’s text made stale, with no round and no approval added', async () => {
    const { posted, live, publish } = await publishedThenChanged(101)
    const before = readReviewState(dir, TRANCHE)
    const out = await publish()
    expect(out.ok && out.renewedRecords).toEqual([{ task: 2, issue: 102, changedRelated: [101] }])
    expect(posted().map((p) => p.issue)).toEqual([102])
    expect(readReviewState(dir, TRANCHE)).toEqual(before)
    const record = posted()[0] as ReturnType<typeof posted>[number]
    expect(
      judgePlanReviewRecord({
        comments: [{ body: `${record.marker}\n${record.body}\n`, author: 'maintainer' }],
        principals: ['maintainer'],
        live: live.get(102) as IssueText,
        related: new Map([101, 103].map((n) => [n, live.get(n) as IssueText])),
        questionVersion: 'q1'
      })
    ).toEqual({ state: 'current' })
    const again = await publish()
    expect(again.ok && 'renewedRecords' in again).toBe(false)
    expect(posted()).toHaveLength(1)
    cleanup()
  })

  it('renews a record for no Issue that differs from the approved text', async () => {
    const { posted, publish } = await publishedThenChanged(101, 102)
    const out = await publish()
    // task 2's own Issue changed beside its neighbour's: only task 3, which names Issue 102, is renewed
    expect(out.ok && out.renewedRecords).toEqual([{ task: 3, issue: 103, changedRelated: [102] }])
    expect(out.ok && out.withoutReviewRecord.map((w) => w.issue)).toEqual([101, 102])
    expect(posted().map((p) => p.issue)).toEqual([103])
    cleanup()
  })

  it('renews a record for no Issue whose own edit had left it current, while a related change made it stale', async () => {
    const { posted, live, publish } = await publishedThenChanged(101)
    // a title is no part the review judges: task 2's record stays current on its own text
    const own = live.get(102) as { title: string; body: string; labels: string[] }
    live.set(102, { ...own, title: `${own.title} again` })
    const out = await publish()
    expect(out.ok && 'renewedRecords' in out).toBe(false)
    expect(out.ok && out.withoutReviewRecord.map((w) => w.issue)).toEqual([101, 102])
    expect(posted()).toEqual([])
    cleanup()
  })

  it('renews a record and still names it when a later record cannot be posted', async () => {
    // Issue 102 changed: task 1 is renewed first, then posting task 3's record fails
    const { forge, publish } = await publishedThenChanged(102)
    const post = forge.postComment
    forge.postComment = (issue, marker, body) => {
      if (issue === 103) throw new Error('gh down')
      return post(issue, marker, body)
    }
    const out = await publish()
    expect(out.ok).toBe(false)
    expect(!out.ok && out.renewedRecords).toEqual([{ task: 1, issue: 101, changedRelated: [102] }])
    cleanup()
  })

  it('renews a record for no plan that is no longer approved', async () => {
    const { posted, publish } = await publishedThenChanged(101)
    const state = readReviewState(dir, TRANCHE)
    writeReviewState(dir, { ...state, approvals: [] })
    const out = await publish()
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('the Principal has not approved')
    expect(posted()).toEqual([])
    cleanup()
  })

  it('names in its own field each task with no review record, and leaves it empty for an ordinary warning', async () => {
    const deps = setup()
    const ordinary = makeCheckError('depends-on', 'unmerged', 'wait', 'warning')
    const { forge, live } = recordingForge({
      validate: async () => ({ errors: [ordinary], blocking: false, renderSkipped: null })
    })
    const clean = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(clean.ok && clean.warnings.length).toBeGreaterThan(0)
    expect(clean.ok && clean.withoutReviewRecord).toEqual([])
    forge.posted.length = 0
    const task3 = live.get(103) as { title: string; body: string; labels: string[] }
    live.set(103, { ...task3, body: `${task3.body}\nedited` })
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.withoutReviewRecord.map(({ task, issue }) => ({ task, issue }))).toEqual([{ task: 3, issue: 103 }])
      expect(out.warnings).toContain(out.withoutReviewRecord[0]!.finding)
    }
    cleanup()
  })

  it('stops, naming what, when a related task’s text, the comments or the principals cannot be read', async () => {
    const deps = setup()
    const { forge } = recordingForge()
    await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    forge.posted.length = 0
    const noRelated = await publishApprovedTasks(
      { tranche: TRANCHE },
      {},
      {
        ...forge,
        readIssue: async (n) => {
          if (n === 102) throw new Error('gh down')
          return forge.readIssue(n)
        }
      },
      dir,
      deps
    )
    expect(noRelated.ok).toBe(false)
    if (!noRelated.ok) expect(noRelated.findings[0]?.message).toContain('could not be read')
    const noPrincipals = await publishApprovedTasks(
      { tranche: TRANCHE },
      {},
      {
        ...forge,
        principals: () => {
          throw new Error('no principals')
        }
      },
      dir,
      deps
    )
    expect(noPrincipals.ok).toBe(false)
    if (!noPrincipals.ok) expect(noPrincipals.findings[0]?.message).toContain('trusted principals could not be read')
    expect(forge.posted).toEqual([])
    cleanup()
  })

  it('stops when the open Issues cannot be listed, and writes nothing', async () => {
    const deps = setup()
    const { forge, written } = recordingForge({
      listOpenIssuesWithLabel: async () => {
        throw new Error('gh down')
      }
    })
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(written).toEqual([])
    cleanup()
  })

  describe('the kept copy of an approved plan', () => {
    const MARK = 'A sentence only the document holds, never an Issue.'
    const documented = (): PlanDraft => ({
      ...plan(),
      scopeDocument: `# The document\n\n${MARK}\n`,
      scope: [
        { item: 'Alpha', disposition: { kind: 'delivered', task: 1 } },
        { item: 'Beta', disposition: { kind: 'left-out', reason: 'not now' } }
      ]
    })
    const keptPath = (draft: PlanDraft) => approvedPlanPath(dir, TRANCHE, draftFingerprint(draft))
    const kept = (draft: PlanDraft) => JSON.parse(readFileSync(keptPath(draft), 'utf8')) as ApprovedPlan
    const versions = () => readdirSync(join(keptPath(plan()), '..')).sort()

    it('holds the document, each item, the Issue numbers, the fingerprint and the time, for its owner only', async () => {
      const draft = documented()
      const deps = setup([1, 2, 3], draft)
      const { forge } = recordingForge()
      const heldAtFirstWrite: boolean[] = []
      const write = forge.createTask
      forge.createTask = async (input) => {
        heldAtFirstWrite.push(existsSync(keptPath(draft)))
        return write(input)
      }
      const started = Date.now()
      expect((await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)).ok).toBe(true)
      expect(heldAtFirstWrite[0]).toBe(true)
      const { keptAt, ...rest } = kept(draft)
      expect(rest).toEqual({
        schemaVersion: 1,
        tranche: TRANCHE,
        fingerprint: draftFingerprint(draft),
        document: draft.scopeDocument as string,
        scope: draft.scope,
        tasks: [
          { number: 1, title: 'First', issue: 101 },
          { number: 2, title: 'Second', issue: 102 },
          { number: 3, title: 'Third', issue: 103 }
        ]
      })
      expect(Date.parse(keptAt)).toBeGreaterThanOrEqual(started)
      expect(statSync(keptPath(draft)).mode & 0o777).toBe(0o600)
      cleanup()
    })

    it('adds a version for a corrected plan and leaves the first byte for byte', async () => {
      const first = documented()
      const deps = setup([1, 2, 3], first)
      const { forge } = recordingForge()
      expect((await publishApprovedTasks({ tranche: TRANCHE, tasks: [1] }, {}, forge, dir, deps)).ok).toBe(true)
      const before = readFileSync(keptPath(first), 'utf8')

      const { scopeDocument: _document, ...stored } = readPlanDraft(dir, TRANCHE) as PlanDraft
      const corrected: PlanDraft = {
        ...stored,
        scope: [{ item: 'Alpha', disposition: { kind: 'left-out', reason: 'finished' } }]
      }
      writePlanDraft(dir, corrected)
      const state = readReviewState(dir, TRANCHE)
      const fingerprint = draftFingerprint(corrected)
      writeReviewState(dir, {
        ...state,
        rounds: state.rounds.map((r) => ({
          ...r,
          fingerprint,
          taskHashes: Object.fromEntries(corrected.tasks.map((t) => [String(t.number), taskHash(t)]))
        })),
        approvals: [{ fingerprint, afterRounds: 1 }]
      })
      expect((await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)).ok).toBe(true)
      expect(versions()).toHaveLength(2)
      expect(readFileSync(keptPath(first), 'utf8')).toBe(before)
      expect(kept(corrected)).toMatchObject({ document: null, scope: corrected.scope })
      cleanup()
    })

    it('adds no version for the remaining tasks or the same plan again, and completes the numbers', async () => {
      const draft = documented()
      const deps = setup([1, 2, 3], draft)
      const { forge } = recordingForge()
      await publishApprovedTasks({ tranche: TRANCHE, tasks: [1] }, {}, forge, dir, deps)
      expect(kept(draft).tasks.map((t) => t.issue)).toEqual([101, null, null])
      const { keptAt } = kept(draft)
      expect((await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)).ok).toBe(true)
      expect(versions()).toHaveLength(1)
      expect(kept(draft).tasks.map((t) => t.issue)).toEqual([101, 102, 103])
      expect(kept(draft).keptAt).toBe(keptAt)
      // The same plan submitted again without its numbers clears none of them.
      writePlanDraft(dir, draft)
      const whole = readFileSync(keptPath(draft), 'utf8')
      expect((await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)).ok).toBe(true)
      expect(readFileSync(keptPath(draft), 'utf8')).toBe(whole)
      expect(versions()).toHaveLength(1)
      cleanup()
    })

    it('says a plan cut from no document had none, and keeps its list', async () => {
      const deps = setup()
      const { forge } = recordingForge()
      expect((await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)).ok).toBe(true)
      expect(kept(plan())).toMatchObject({ document: null, scope: plan().scope })
      cleanup()
    })

    it('keeps nothing for a plan of a single Issue', async () => {
      const single: PlanDraft = {
        ...documented(),
        tasks: [{ number: 1, issue: null, title: 'Fix one thing', body: rationale('`Depends-on: —`'), labels: [] }],
        scope: [{ item: 'Alpha', disposition: { kind: 'delivered', task: 1 } }],
        singleIssue: true
      }
      const deps = setup([1], single)
      const { forge, written } = recordingForge()
      expect((await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)).ok).toBe(true)
      expect(written).toHaveLength(1)
      expect(existsSync(join(keptPath(single), '..'))).toBe(false)
      cleanup()
    })

    it('keeps nothing for a draft built from one published Issue', async () => {
      const standalone: PlanDraft = {
        ...documented(),
        tranche: 'issue-55',
        tasks: [{ number: 1, issue: 55, title: 'Fix one thing', body: 'x', labels: [] }],
        scope: []
      }
      const deps = setup([1], standalone)
      // The review state is stored under the draft's own name.
      writeReviewState(dir, { ...readReviewState(dir, TRANCHE), tranche: standalone.tranche })
      const { forge, live } = recordingForge()
      live.set(55, publishedIssueOf(standalone, standalone.tasks[0] as PlanDraft['tasks'][number]))
      expect((await publishApprovedTasks({ tranche: 'issue-55' }, {}, forge, dir, deps)).ok).toBe(true)
      expect(existsSync(join(approvedPlanPath(dir, 'issue-55', draftFingerprint(standalone)), '..'))).toBe(false)
      cleanup()
    })

    it('stops before the first Issue, saying so, when the folder cannot be written', async () => {
      const draft = documented()
      const deps = setup([1, 2, 3], draft)
      const { forge, written } = recordingForge()
      // A file where the folder belongs: nothing can be written under it, whoever runs the test.
      writeFileSync(join(keptPath(draft), '..'), '')
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      expect(!out.ok && out.findings[0]?.message).toContain('could not be written on this computer, so no Issue')
      expect(written).toEqual([])
      expect(forge.posted).toEqual([])
      cleanup()
    })

    it('puts the document in no Issue, comment or printed result, also when the kept file is damaged', async () => {
      const draft = documented()
      const deps = setup([1, 2, 3], draft)
      const { forge, written } = recordingForge()
      const printed: unknown[] = []
      const io = { warning: (w: unknown) => printed.push(w), notice: (n: string) => printed.push(n) }
      printed.push(await publishApprovedTasks({ tranche: TRANCHE }, io, forge, dir, deps))
      writeFileSync(keptPath(draft), `{ ${MARK}`)
      const damaged = await publishApprovedTasks({ tranche: TRANCHE }, io, forge, dir, deps)
      expect(damaged.ok).toBe(false)
      printed.push(damaged)
      expect(JSON.stringify([written, forge.posted, printed])).not.toContain('only the document holds')
      cleanup()
    })
  })

  describe('when the configuration approves a plan', () => {
    const gate = (
      config: unknown = { planning: { autoApprove: true } },
      over: Partial<ConfigurationGate> = {}
    ): ConfigurationGate => ({
      loadTrustAnchor: () => config as ReturnType<ConfigurationGate['loadTrustAnchor']>,
      readActor: async () => 'maintainer',
      principals: () => ['maintainer'],
      env: {},
      // In no repository, so that no case reads this checkout's own personal file.
      personalFolder: tmpdir(),
      ...over
    })
    const fingerprint = draftFingerprint(plan())
    const approve = (deps: ReturnType<typeof setup>, g: ConfigurationGate) =>
      approveStoredPlanReview({ tranche: TRANCHE, fingerprint, by: 'configuration' }, deps, g)
    const publish = (deps: ReturnType<typeof setup>, forge: PlannerForge, g: ConfigurationGate) =>
      publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps, g)
    const unreadable = {
      loadTrustAnchor: () => {
        throw new Error('no network')
      }
    }

    it('stores the approval and publishes, and the record on each Issue carries the line', async () => {
      const deps = setup(undefined, plan(), null)
      const { forge, written } = recordingForge()
      expect((await approve(deps, gate())).ok).toBe(true)
      expect((await publish(deps, forge, gate())).ok).toBe(true)
      expect(written).toHaveLength(3)
      expect(forge.posted).toHaveLength(3)
      for (const p of forge.posted)
        expect(p.body).toContain('Approved by: configuration (planning.autoApprove), plan review round 1')
      cleanup()
    })

    it("refuses the configuration's approval for a personal false, and the Principal's then publishes", async () => {
      const deps = setup(undefined, plan(), null)
      const { forge, written } = recordingForge()
      const folder = mkdtempSync(join(tmpdir(), 'plan-personal-'))
      try {
        execFileSync('git', ['init', '-q', folder])
        const held = gate(undefined, { personalFolder: folder })
        // An approval the configuration gave before the line was added no longer publishes.
        expect((await approve(deps, gate())).ok).toBe(true)
        writeFileSync(join(folder, 'vinaya.config.local.json'), '{"planning":{"autoApprove":false}}')
        const refused = await approve(deps, held)
        expect(refused.ok).toBe(false)
        if (!refused.ok) expect(refused.findings[0]?.message).toContain('vinaya.config.local.json holds it')
        expect((await publish(deps, forge, held)).ok).toBe(false)
        expect(written).toEqual([])
        expect((await approveStoredPlanReview({ tranche: TRANCHE, fingerprint }, deps, held)).ok).toBe(true)
        expect((await publish(deps, forge, held)).ok).toBe(true)
        expect(written).toHaveLength(3)
      } finally {
        rmSync(folder, { recursive: true, force: true })
        cleanup()
      }
    })

    it('is refused with the key off, absent or unreadable, storing nothing', async () => {
      const deps = setup(undefined, plan(), null)
      for (const g of [gate({ planning: { autoApprove: false } }), gate({}), gate({}, unreadable)])
        expect((await approve(deps, g)).ok).toBe(false)
      expect(readReviewState(dir, TRANCHE).approvals).toEqual([])
      cleanup()
    })

    it("is refused when only the checkout's own configuration sets the key", async () => {
      const deps = setup(undefined, plan(), null)
      const checkout = mkdtempSync(join(tmpdir(), 'plan-checkout-'))
      writeFileSync(join(checkout, 'vinaya.config.json'), '{"planning":{"autoApprove":true}}')
      const before = process.cwd()
      try {
        process.chdir(checkout)
        // The tools' own gate, with only the code host's answer and who asks replaced.
        const real = configurationGate(() => Buffer.from('{}').toString('base64'))
        const { readActor, principals, env } = gate()
        const out = await approve(deps, { ...real, readActor, principals, env })
        expect(out.ok).toBe(false)
        if (!out.ok) expect(out.findings[0]?.message).toContain('is not on in')
      } finally {
        process.chdir(before)
        rmSync(checkout, { recursive: true, force: true })
      }
      expect(readReviewState(dir, TRANCHE).approvals).toEqual([])
      cleanup()
    })

    const barred: Array<[string, Partial<ConfigurationGate>]> = [
      ['a login that is not on the Principal list', { readActor: async () => 'someone' }],
      ['a dispatched session', { env: { VINAYA_ROLE: 'planner' } }]
    ]
    for (const [who, over] of barred) {
      it(`is refused to ${who}, storing nothing`, async () => {
        const deps = setup(undefined, plan(), null)
        expect((await approve(deps, gate(undefined, over))).ok).toBe(false)
        expect(readReviewState(dir, TRANCHE).approvals).toEqual([])
        cleanup()
      })

      it(`refuses ${who} a publication that has only the configuration's approval, writing no Issue`, async () => {
        const deps = setup(undefined, plan(), null)
        const { forge, written } = recordingForge()
        await approve(deps, gate())
        const out = await publish(deps, forge, gate(undefined, over))
        expect(out.ok).toBe(false)
        expect(written).toEqual([])
        cleanup()
      })
    }

    it('writes no Issue once the key is off, and goes on once the Principal approved too', async () => {
      const deps = setup(undefined, plan(), null)
      const { forge, written } = recordingForge()
      await approve(deps, gate())
      for (const g of [gate({}), gate({}, unreadable)]) {
        const out = await publish(deps, forge, g)
        expect(out.ok).toBe(false)
        if (!out.ok) expect(out.findings[0]?.message).toContain("only the configuration's approval")
      }
      expect(written).toEqual([])
      expect(approvePlanReview(deps, { tranche: TRANCHE, fingerprint }).ok).toBe(true)
      expect((await publish(deps, forge, gate({}))).ok).toBe(true)
      expect(written).toHaveLength(3)
      for (const p of forge.posted) expect(p.body).not.toContain('Approved by')
      cleanup()
    })
  })

  describe('a vibe draft', () => {
    const vibe = (over: Partial<PlanDraft> = {}): PlanDraft => ({
      schemaVersion: 1,
      tranche: TRANCHE,
      revision: REVISION,
      reviewQuestionVersion: 'q1',
      tasks: [
        { number: 1, issue: null, title: 'Fix one thing', body: rationale('`Depends-on: —`'), labels: ['vinaya/vibe'] }
      ],
      scope: [{ item: 'Alpha', disposition: { kind: 'delivered', task: 1 } }],
      singleIssue: true,
      head: 'b'.repeat(40),
      ...over
    })
    /** A stored vibe draft with no review round, the Principal's approval, and a whole-draft check pass when `checked`. */
    const setupVibe = (stored: PlanDraft, checked: boolean) => {
      dir = mkdtempSync(join(tmpdir(), 'plan-publish-'))
      writePlanDraft(dir, stored)
      writeReviewState(dir, {
        ...emptyReviewState(TRANCHE),
        approvals: [{ fingerprint: draftFingerprint(stored), afterRounds: 0 }]
      })
      if (checked) recordDraftCheck(dir, TRANCHE, draftFingerprint(stored))
      return { runtimeDir: dir, readDraft: (t: string) => readPlanDraft(dir, t), roundLimit: 2 }
    }

    it('is published with no review round once checked and approved, and posts a record the judge reads as current until the Issue is edited', async () => {
      const stored = vibe()
      const deps = setupVibe(stored, true)
      const { forge, written, live } = recordingForge()
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(true)
      expect(written).toHaveLength(1)
      expect(readReviewState(dir, TRANCHE).rounds).toEqual([])
      // the record is the one the first frozen brief of that Issue reads, naming the fingerprint the check passed at
      expect(forge.posted.map((p) => p.issue)).toEqual([101])
      const p = forge.posted[0] as (typeof forge.posted)[number]
      expect(p.body).toContain(draftFingerprint(stored))
      const judge = (text: IssueText) =>
        judgePlanReviewRecord({
          comments: [{ body: `${p.marker}\n${p.body}\n`, author: 'maintainer' }],
          principals: ['maintainer'],
          live: text,
          related: new Map(),
          questionVersion: 'q1'
        })
      const text = live.get(101) as IssueText
      expect(judge(text)).toEqual({ state: 'current' })
      expect(judge({ ...text, labels: [...text.labels, 'vinaya/edited'] }).state).toBe('stale')
      cleanup()
    })

    it('publishes nothing when the whole-draft check did not pass at its current fingerprint', async () => {
      const deps = setupVibe(vibe(), false)
      const { forge, written } = recordingForge()
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.findings[0]?.message).toContain('not checked as a whole')
      expect(written).toEqual([])
      cleanup()
    })

    it('is no vibe draft without a head: a round is required again', async () => {
      const { head: _head, ...noHead } = vibe()
      const deps = setupVibe(noHead, true)
      const { forge, written } = recordingForge()
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.findings[0]?.message).toContain('is not approved')
      expect(written).toEqual([])
      cleanup()
    })

    it('is no vibe draft without the label: a round is required again', async () => {
      const stored = vibe()
      const unlabeled = { ...stored, tasks: [{ ...(stored.tasks[0] as PlanDraft['tasks'][number]), labels: ['b'] }] }
      const deps = setupVibe(unlabeled, true)
      const { forge, written } = recordingForge()
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      expect(written).toEqual([])
      cleanup()
    })

    it('still needs the Principal approval', async () => {
      const deps = setupVibe(vibe(), true)
      writeReviewState(dir, emptyReviewState(TRANCHE))
      const { forge, written } = recordingForge()
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.findings[0]?.message).toContain('Principal has not approved')
      expect(written).toEqual([])
      cleanup()
    })
  })

  describe('a single-Issue draft', () => {
    const PAST = '2000-01-01T00:00:00.000Z'
    const NEXT = new Date(Date.now() + 3_600_000).toISOString()
    const single = (over: Partial<PlanDraft> = {}): PlanDraft => ({
      schemaVersion: 1,
      tranche: TRANCHE,
      revision: REVISION,
      reviewQuestionVersion: 'q1',
      tasks: [{ number: 1, issue: null, title: 'Fix one thing', body: rationale('`Depends-on: —`'), labels: ['b'] }],
      scope: [{ item: 'Alpha', disposition: { kind: 'delivered', task: 1 } }],
      singleIssue: true,
      ...over
    })
    const asListed =
      (live: Map<number, { title: string; body: string; labels: string[] }>, created: string) => async () =>
        [...live].map(([number, i]) => ({ number, ...i, createdAt: created }))

    it('is written as one Issue with its title as written, no tranche label and a current review record', async () => {
      const stored = single()
      const deps = setup([1], stored)
      const { forge, written, gated, live } = recordingForge()
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(true)
      expect(written).toEqual([{ title: 'Fix one thing', body: stored.tasks[0]?.body, labels: ['b'] }])
      expect(forge.calls.filter((c) => c.startsWith('label:'))).toEqual([])
      // a single Issue has no sibling tasks to resolve an edge against
      expect(gated[0]?.draftTasks).toBeUndefined()
      const after = readPlanDraft(dir, TRANCHE) as PlanDraft
      expect(after.tasks[0]?.issue).toBe(101)
      expect(after.publicationStartedAt).toBeDefined()
      expect(draftFingerprint(after)).toBe(draftFingerprint(stored))
      // the record is the one the first frozen brief of that Issue reads
      expect(forge.posted.map((p) => p.issue)).toEqual([101])
      const p = forge.posted[0] as (typeof forge.posted)[number]
      expect(
        judgePlanReviewRecord({
          comments: [{ body: `${p.marker}\n${p.body}\n`, author: 'maintainer' }],
          principals: ['maintainer'],
          live: live.get(101) as IssueText,
          related: new Map(),
          questionVersion: 'q1'
        })
      ).toEqual({ state: 'current' })
      cleanup()
    })

    it('finds the Issue an interrupted publication wrote instead of writing a second', async () => {
      const deps = setup([1], single())
      let down = true
      const first = recordingForge({
        readIssue: async (n) => {
          if (down) throw new Error('gh down')
          return live1.get(n) as { title: string; body: string; labels: string[] }
        }
      })
      const live1 = first.live
      first.forge.listOpenIssues = asListed(live1, NEXT)
      const stopped = await publishApprovedTasks({ tranche: TRANCHE }, {}, first.forge, dir, deps)
      expect(stopped.ok).toBe(false)
      expect(first.written).toHaveLength(1)
      down = false
      const again = await publishApprovedTasks({ tranche: TRANCHE }, {}, first.forge, dir, deps)
      expect(again.ok).toBe(true)
      expect(first.written).toHaveLength(1)
      expect(again.ok && again.tasks.map((t) => [t.task, t.issue, t.alreadyPublished])).toEqual([[1, 101, true]])
      expect(first.forge.posted.map((p) => p.issue)).toEqual([101])
      cleanup()
    })

    it('adopts only the Issue equal to the preview and created after the publication began', async () => {
      const stored = single({ publicationStartedAt: '2026-01-01T00:00:00.000Z' })
      const deps = setup([1], stored)
      const preview = publishedIssueOf(stored, stored.tasks[0] as PlanDraft['tasks'][number])
      const { forge, written, live } = recordingForge()
      live.set(50, { ...preview, body: `${preview.body}\nanother Issue with the same title` })
      live.set(60, { ...preview })
      live.set(70, { ...preview })
      const created = new Map([
        [50, NEXT],
        [60, NEXT],
        [70, PAST]
      ])
      forge.listOpenIssues = async () =>
        [...live].map(([number, i]) => ({ number, ...i, createdAt: created.get(number) as string }))
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok && out.tasks.map((t) => [t.task, t.issue, t.alreadyPublished])).toEqual([[1, 60, true]])
      expect(written).toEqual([])
      cleanup()
    })

    it('adopts an Issue created in the same second the publication began', async () => {
      const stored = single({ publicationStartedAt: '2026-01-01T12:00:00.900Z' })
      const deps = setup([1], stored)
      const preview = publishedIssueOf(stored, stored.tasks[0] as PlanDraft['tasks'][number])
      const { forge, written, live } = recordingForge()
      live.set(60, { ...preview })
      forge.listOpenIssues = asListed(live, '2026-01-01T12:00:00Z')
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok && out.tasks.map((t) => [t.issue, t.alreadyPublished])).toEqual([[60, true]])
      expect(written).toEqual([])
      cleanup()
    })

    it('recovers a matching Issue past the old list limit and within the clock allowance', async () => {
      const stored = single({ publicationStartedAt: '2026-01-01T12:00:00Z' })
      const deps = setup([1], stored)
      const preview = publishedIssueOf(stored, stored.tasks[0] as PlanDraft['tasks'][number])
      const { forge, written, live } = recordingForge()
      for (let number = 1; number <= 1000; number += 1) live.set(number, { ...preview, title: `Unrelated ${number}` })
      live.set(1001, preview)
      forge.listOpenIssues = asListed(live, '2026-01-01T11:58:01Z')
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok && out.tasks).toEqual([{ task: 1, issue: 1001, url: null, alreadyPublished: true }])
      expect(written).toEqual([])
      cleanup()
    })

    it('stops, naming a failed forge write with the findings it gave, and records no Issue', async () => {
      const deps = setup([1], single())
      const { forge } = recordingForge({
        createTask: async () => {
          throw new Error('tracker refused')
        }
      })
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      expect(!out.ok && out.findings[0]?.check).toBe('forge-write')
      expect((readPlanDraft(dir, TRANCHE) as PlanDraft).tasks[0]?.issue).toBeNull()
      cleanup()
    })

    it('never adopts an Issue that carries a tranche label', async () => {
      const stored = single({ publicationStartedAt: PAST })
      const deps = setup([1], stored)
      const preview = publishedIssueOf(stored, stored.tasks[0] as PlanDraft['tasks'][number])
      const { forge, written, live } = recordingForge()
      live.set(50, { ...preview, labels: [...preview.labels, 'vinaya/tranche:other'] })
      forge.listOpenIssues = asListed(live, NEXT)
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      // the tranche-labelled Issue is left alone and the single Issue is written as a new one
      expect(out.ok && out.tasks.map((t) => [t.issue, t.alreadyPublished])).toEqual([[101, false]])
      expect(written).toHaveLength(1)
      cleanup()
    })

    it('stops, naming both, when two Issues equal the preview and were created after the publication began', async () => {
      const stored = single({ publicationStartedAt: PAST })
      const deps = setup([1], stored)
      const preview = publishedIssueOf(stored, stored.tasks[0] as PlanDraft['tasks'][number])
      const { forge, written, live } = recordingForge()
      live.set(61, { ...preview })
      live.set(62, { ...preview })
      forge.listOpenIssues = asListed(live, NEXT)
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      const message = !out.ok ? (out.findings[0]?.message ?? '') : ''
      expect(message).toContain('#61')
      expect(message).toContain('#62')
      expect(written).toEqual([])
      cleanup()
    })

    it('stops, writing nothing, when an interrupted publication cannot list the open Issues', async () => {
      const deps = setup([1], single({ publicationStartedAt: PAST }))
      const { forge, written } = recordingForge()
      forge.listOpenIssues = async () => {
        throw new Error('gh down')
      }
      const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
      expect(out.ok).toBe(false)
      expect(written).toEqual([])
      cleanup()
    })
  })
})

describe('the review status drift of published tasks', () => {
  const REVISION = 'b'.repeat(40)
  const draft = (): PlanDraft => ({
    schemaVersion: 1,
    tranche: 'demo',
    revision: REVISION,
    reviewQuestionVersion: 'q1',
    tasks: [
      { number: 1, issue: 11, title: 'First', body: 'one\ntwo', labels: [] },
      { number: 2, issue: 12, title: 'Second', body: 'same', labels: [] },
      { number: 3, issue: 13, title: 'Third', body: 'third', labels: [] },
      { number: 4, issue: 14, title: 'Fourth', body: 'fourth', labels: [] },
      { number: 5, issue: null, title: 'Fifth', body: 'fifth', labels: [] }
    ],
    scope: []
  })
  const live =
    (d: PlanDraft, over: Record<number, { title?: string; body?: string } | 'unreadable'>) => async (n: number) => {
      const task = d.tasks.find((t) => t.issue === n) as PlanDraft['tasks'][number]
      const o = over[task.number]
      if (o === 'unreadable') throw new Error('gh could not read the Issue')
      const expected = publishedIssueOf(d, task)
      return { title: o?.title ?? expected.title, body: o?.body ?? expected.body }
    }

  it('lists an edited Issue as drifted, naming what differs, an unchanged one as matching, an unreadable one as unread', async () => {
    const d = draft()
    const out = await publishedIssueDrift(
      d,
      live(d, { 1: { body: 'edited' }, 3: { title: 'renamed' }, 4: 'unreadable' })
    )
    expect(out.drifted).toEqual([
      { task: 1, issue: 11, differs: 'body' },
      { task: 3, issue: 13, differs: 'title' }
    ])
    expect(out.matching).toEqual([2])
    expect(out.unread.map((u) => [u.task, u.issue])).toEqual([[4, 14]])
  })

  it('names both when title and body differ, and ignores line endings', async () => {
    const d = draft()
    const out = await publishedIssueDrift(d, live(d, { 1: { body: 'one\r\ntwo' }, 2: { title: 'x', body: 'y' } }))
    expect(out.drifted).toEqual([{ task: 2, issue: 12, differs: 'both' }])
    expect(out.matching).toEqual([1, 3, 4])
  })

  it('is attached to the stored review status, which stays readable when an Issue is unreadable', async () => {
    const d = draft()
    const dir = mkdtempSync(join(tmpdir(), 'plan-drift-'))
    writePlanDraft(dir, d)
    const deps = { runtimeDir: dir, readDraft: (t: string) => readPlanDraft(dir, t), roundLimit: 2 }
    const none = {
      readIssue: async () => {
        throw new Error('this test reads no record')
      },
      readComments: async () => [],
      principals: () => ['maintainer'],
      questionVersion: PLAN_REVIEW_QUESTION_VERSION
    }
    const out = await readStoredPlanReviewStatusWithDrift(
      'demo',
      deps,
      live(d, { 2: 'unreadable', 3: { body: 'x' } }),
      none
    )
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.status.drift.drifted.map((x) => x.task)).toEqual([3])
      expect(out.status.drift.unread.map((x) => x.task)).toEqual([2])
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('reports each published task’s review record as current, stale or missing against its live Issue', async () => {
    const d = draft()
    const dir = mkdtempSync(join(tmpdir(), 'plan-records-'))
    writePlanDraft(dir, d)
    const deps = { runtimeDir: dir, readDraft: (t: string) => readPlanDraft(dir, t), roundLimit: 2 }
    const texts = new Map<number, IssueText>(
      d.tasks.flatMap((t) => (t.issue === null ? [] : [[t.issue, publishedIssueOf(d, t)] as [number, IssueText]]))
    )
    const recordOn = (issue: number, related: number[]) => ({
      body: `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord({
        fingerprint: `sha256:${'f'.repeat(64)}`,
        questionVersion: PLAN_REVIEW_QUESTION_VERSION,
        taskHash: issueTextHash(texts.get(issue) as IssueText),
        related: related.map((r) => ({ issue: r, hash: issueTextHash(texts.get(r) as IssueText) }))
      })}\n`,
      author: 'maintainer'
    })
    // task 1 relates to 2; task 2 relates to 1; task 3 stands alone; task 4 has no record
    const comments: Record<number, Array<{ body: string; author: string | null }>> = {
      11: [recordOn(11, [12])],
      12: [recordOn(12, [11])],
      13: [recordOn(13, [])],
      14: []
    }
    const readers = (changed: Record<number, string> = {}, version = PLAN_REVIEW_QUESTION_VERSION) => ({
      readIssue: async (n: number) => {
        const t = texts.get(n) as IssueText
        return { title: t.title, body: changed[n] ?? t.body, labels: [...t.labels] }
      },
      readComments: async (n: number) => comments[n] ?? [],
      principals: () => ['maintainer'],
      questionVersion: version
    })
    const states = (out: Awaited<ReturnType<typeof readStoredPlanReviewStatusWithDrift>>) =>
      out.ok ? out.status.records.map((r) => [r.task, r.state]) : null
    const read = (r: ReturnType<typeof readers>) => readStoredPlanReviewStatusWithDrift('demo', deps, r.readIssue, r)

    expect(states(await read(readers()))).toEqual([
      [1, 'current'],
      [2, 'current'],
      [3, 'current'],
      [4, 'missing']
    ])
    // task 1 changes: its record and its relative's go stale; the unrelated task 3 stays current
    const changed = await read(readers({ 11: 'edited' }))
    expect(states(changed)).toEqual([
      [1, 'stale'],
      [2, 'stale'],
      [3, 'current'],
      [4, 'missing']
    ])
    if (changed.ok) expect(changed.status.records[1]?.changed).toEqual(['the text of related task #11'])
    // a new question version stales every record that exists
    expect(states(await read(readers({}, 'next')))).toEqual([
      [1, 'stale'],
      [2, 'stale'],
      [3, 'stale'],
      [4, 'missing']
    ])
    // an unreadable Issue is unread, never current
    const unread = await read({
      ...readers(),
      readComments: async (n: number) => {
        if (n === 13) throw new Error('gh down')
        return comments[n] ?? []
      }
    })
    expect(states(unread)?.[2]).toEqual([3, 'unread'])
    rmSync(dir, { recursive: true, force: true })
  })

  it('plan review status names a Surface or edge change accepted without review', async () => {
    const d = draft()
    const dir = mkdtempSync(join(tmpdir(), 'plan-accepted-'))
    writePlanDraft(dir, d)
    const deps = { runtimeDir: dir, readDraft: (t: string) => readPlanDraft(dir, t), roundLimit: 2 }
    const body = (surface: string, edges: string) =>
      [
        '## Objectives',
        '',
        'O1. A reader sees the page.',
        '',
        '## Surface',
        '',
        surface,
        'out: docs',
        '',
        '## Rationale',
        '',
        `**Dependency rationale** — ${edges}`
      ].join('\n')
    const base = new Map<number, IssueText>(
      [11, 12, 13, 14].map((n) => [
        n,
        { title: `[demo] ${n} — T`, body: body('in: src', '`Depends-on: —` `Conflicts-with: —`'), labels: [] }
      ])
    )
    const record = (issue: number, other: number) => ({
      body: `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord({
        fingerprint: `sha256:${'f'.repeat(64)}`,
        questionVersion: PLAN_REVIEW_QUESTION_VERSION,
        taskHash: issueTextHash(base.get(issue) as IssueText),
        taskJudged: issueJudgedPartsHash(base.get(issue) as IssueText),
        taskReviewed: reviewedOf(base.get(issue) as IssueText),
        related: [
          {
            issue: other,
            hash: issueTextHash(base.get(other) as IssueText),
            judged: issueJudgedPartsHash(base.get(other) as IssueText),
            reviewed: reviewedOf(base.get(other) as IssueText)
          }
        ]
      })}\n`,
      author: 'maintainer'
    })
    const comments: Record<number, Array<{ body: string; author: string | null }>> = {
      11: [record(11, 12)],
      12: [record(12, 11)]
    }
    const live = new Map(base)
    live.set(11, {
      ...(base.get(11) as IssueText),
      body: body('in: src, lib', '`Depends-on: —` `Conflicts-with: #12`')
    })
    const readers = {
      readIssue: async (n: number) => ({ ...(live.get(n) as IssueText), labels: [] }),
      readComments: async (n: number) => comments[n] ?? [],
      principals: () => ['maintainer'],
      questionVersion: PLAN_REVIEW_QUESTION_VERSION
    }
    const out = await readStoredPlanReviewStatusWithDrift('demo', deps, (n) => readers.readIssue(n), readers)
    expect(out.ok).toBe(true)
    if (out.ok) {
      const [first, second] = out.status.records
      expect([first?.state, second?.state]).toEqual(['current', 'current'])
      expect(first?.acceptedWithoutReview).toEqual([
        'the task: Surface, Conflicts-with changed since the review, accepted without review'
      ])
      expect(second?.acceptedWithoutReview).toEqual([
        'related task #11: Surface, Conflicts-with changed since the review, accepted without review'
      ])
      expect(first?.changed).toEqual([])
    }
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('draftPlanFromIssues', () => {
  const REVISION = 'c'.repeat(40)
  const issue = (number: number, title: string, labels: string[] = ['vinaya/tranche:demo']) => ({
    number,
    title,
    body: `Body of ${number}.`,
    labels
  })
  const forgeOf = (issues: ReturnType<typeof issue>[], over: Partial<PlannerForge> = {}) =>
    stubForge({
      listOpenIssuesWithLabel: async () => issues,
      readIssue: async (n) => {
        const found = issues.find((i) => i.number === n)
        if (found === undefined) throw new Error('not found')
        return found
      },
      ...over
    })
  let dir = ''
  const fresh = () => {
    dir = mkdtempSync(join(tmpdir(), 'plan-from-issues-'))
    return dir
  }
  const cleanup = () => rmSync(dir, { recursive: true, force: true })

  it('stores a tranche’s open task Issues as a draft with each Issue number recorded and returns its fingerprint', async () => {
    const d = fresh()
    const forge = forgeOf([issue(22, '[demo] 2 — Second'), issue(21, '[demo] 1 — First')])
    const out = await draftPlanFromIssues({ tranche: 'demo' }, forge, d, () => REVISION)
    const stored = readPlanDraft(d, 'demo') as PlanDraft
    expect(out).toEqual({ ok: true, tranche: 'demo', fingerprint: draftFingerprint(stored), tasks: 2 })
    expect(stored.revision).toBe(REVISION)
    expect(stored.reviewQuestionVersion).toBe(PLAN_REVIEW_QUESTION_VERSION)
    expect(stored.tasks.map((t) => [t.number, t.issue, t.title])).toEqual([
      [1, 21, 'First'],
      [2, 22, 'Second']
    ])
    expect(forge.calls).toEqual([])
    cleanup()
  })

  it('records a tranche’s closed tasks apart from its tasks, with the fingerprint the open tasks alone give', async () => {
    const d = fresh()
    const open = [issue(23, '[demo] 3 — Third')]
    const closed = [issue(21, '[demo] 1 — First'), issue(22, '[demo] 2 — Second'), issue(90, '[other] 1 — Elsewhere')]
    const withClosed = await draftPlanFromIssues(
      { tranche: 'demo' },
      forgeOf(open, { listClosedIssuesWithLabel: async () => closed }),
      d,
      () => REVISION
    )
    const stored = readPlanDraft(d, 'demo') as PlanDraft
    expect(stored.tasks.map((t) => t.number)).toEqual([3])
    expect(stored.closedTasks).toEqual([
      { number: 1, issue: 21 },
      { number: 2, issue: 22 }
    ])
    const d2 = fresh()
    const without = await draftPlanFromIssues({ tranche: 'demo' }, forgeOf(open), d2, () => REVISION)
    expect(withClosed).toEqual(without)
    expect(readPlanDraft(d2, 'demo')?.closedTasks).toBeUndefined()
    rmSync(d2, { recursive: true, force: true })
    cleanup()
  })

  it('refuses, storing nothing, when the closed Issues cannot be read', async () => {
    const d = fresh()
    const boom = async () => {
      throw new Error('gh: HTTP 502')
    }
    const out = await draftPlanFromIssues(
      { tranche: 'demo' },
      forgeOf([issue(23, '[demo] 3 — Third')], { listClosedIssuesWithLabel: boom }),
      d,
      () => REVISION
    )
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.errors[0]).toContain('closed Issues')
    expect(readPlanDraft(d, 'demo')).toBeNull()
    cleanup()
  })

  it('stores one Issue outside a tranche under issue-<n>, titled and labelled as the Issue is', async () => {
    const d = fresh()
    const out = await draftPlanFromIssues(
      { issue: 7 },
      forgeOf([issue(7, 'A backlog fix', ['bug'])]),
      d,
      () => REVISION
    )
    expect(out).toMatchObject({ ok: true, tranche: 'issue-7', tasks: 1 })
    const stored = readPlanDraft(d, 'issue-7') as PlanDraft
    expect(stored.tasks[0]).toMatchObject({ number: 1, issue: 7, title: 'A backlog fix', labels: ['bug'] })
    cleanup()
  })

  it('refuses a tranche with no open task Issue and stores nothing', async () => {
    const d = fresh()
    const out = await draftPlanFromIssues({ tranche: 'demo' }, forgeOf([]), d, () => REVISION)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.errors[0]).toContain('no open task Issue')
    expect(readPlanDraft(d, 'demo')).toBeNull()
    cleanup()
  })

  it('refuses an Issue whose title is not a tranche task title, even a lone one, and stores nothing', async () => {
    const d = fresh()
    const out = await draftPlanFromIssues(
      { tranche: 'demo' },
      forgeOf([issue(5, 'Not a task title')]),
      d,
      () => REVISION
    )
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.errors[0]).toContain('Issue #5 is titled "Not a task title"')
    expect(readPlanDraft(d, 'demo')).toBeNull()
    cleanup()
  })

  it('refuses a tranche task Issue named by number alone', async () => {
    const d = fresh()
    const out = await draftPlanFromIssues({ issue: 5 }, forgeOf([issue(5, '[demo] 1 — First')]), d, () => REVISION)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.errors[0]).toContain('draft it by its tranche slug')
    cleanup()
  })

  it('reports a read failure as a failed read, never as an empty tranche or a missing Issue', async () => {
    const d = fresh()
    const boom = async () => {
      throw new Error('gh: HTTP 502')
    }
    const listed = await draftPlanFromIssues(
      { tranche: 'demo' },
      forgeOf([], { listOpenIssuesWithLabel: boom }),
      d,
      () => REVISION
    )
    const read = await draftPlanFromIssues({ issue: 7 }, forgeOf([], { readIssue: boom }), d, () => REVISION)
    for (const out of [listed, read]) {
      expect(out.ok).toBe(false)
      if (!out.ok) {
        expect(out.errors[0]).toContain('failed read')
        expect(out.errors[0]).toContain('HTTP 502')
        expect(out.errors[0]).not.toContain('no open task Issue')
      }
    }
    expect(readPlanDraft(d, 'demo')).toBeNull()
    expect(readPlanDraft(d, 'issue-7')).toBeNull()
    cleanup()
  })

  it('refuses when the default branch’s commit cannot be read, and when the address is neither or both', async () => {
    const d = fresh()
    const forge = forgeOf([issue(21, '[demo] 1 — First')])
    expect((await draftPlanFromIssues({ tranche: 'demo' }, forge, d, () => null)).ok).toBe(false)
    expect((await draftPlanFromIssues({}, forge, d, () => REVISION)).ok).toBe(false)
    expect((await draftPlanFromIssues({ tranche: 'demo', issue: 1 }, forge, d, () => REVISION)).ok).toBe(false)
    expect(readPlanDraft(d, 'demo')).toBeNull()
    cleanup()
  })

  it('goes through approval to publication with every task already published and nothing written', async () => {
    const d = fresh()
    const forge = forgeOf([issue(21, '[demo] 1 — First'), issue(22, '[demo] 2 — Second')])
    await draftPlanFromIssues({ tranche: 'demo' }, forge, d, () => REVISION)
    const stored = readPlanDraft(d, 'demo') as PlanDraft
    const fingerprint = draftFingerprint(stored)
    writeReviewState(d, {
      ...emptyReviewState('demo'),
      rounds: [
        {
          round: 1,
          fingerprint,
          agent: 'codex',
          scope: null,
          review: {
            schemaVersion: 1,
            draftFingerprint: fingerprint,
            questionVersion: PLAN_REVIEW_QUESTION_VERSION,
            revision: REVISION,
            summary: 'reviewed',
            answers: [],
            findings: [],
            confirmations: []
          },
          verdict: 'approved',
          approvedTasks: [1, 2],
          taskHashes: Object.fromEntries(stored.tasks.map((t) => [String(t.number), taskHash(t)]))
        }
      ],
      approvals: [{ fingerprint, afterRounds: 1 }]
    })
    const deps = { runtimeDir: d, readDraft: (t: string) => readPlanDraft(d, t), roundLimit: 2 }
    const out = await publishApprovedTasks({ tranche: 'demo' }, {}, forge, d, deps)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.tasks.map((t) => [t.task, t.issue, t.alreadyPublished])).toEqual([
        [1, 21, true],
        [2, 22, true]
      ])
    }
    expect(forge.calls).toEqual([])
    cleanup()
  })

  it('keeps every record current across a Documentation correction on a started task, reviews it alone when a round runs, and lets it start anew', async () => {
    const d = fresh()
    const bodyOf = (edges: string, source: string) =>
      [
        'Boundary text.',
        '',
        `**Dependency rationale** — ${edges}`,
        '',
        '## Documentation',
        '',
        `- \`${source}\` — what it governs (O1)`,
        ''
      ].join('\n')
    const issues = [
      { ...issue(21, '[demo] 1 — First'), body: bodyOf('`Depends-on: —` `Conflicts-with: —`', 'a/old.md') },
      { ...issue(22, '[demo] 2 — Second'), body: bodyOf('`Depends-on: 1` `Conflicts-with: —`', 'a/two.md') },
      { ...issue(23, '[demo] 3 — Third'), body: bodyOf('`Depends-on: —` `Conflicts-with: —`', 'a/three.md') }
    ]
    const forge = forgeOf(issues)
    const deps = { runtimeDir: d, readDraft: (t: string) => readPlanDraft(d, t), roundLimit: 2 }
    const review = (fingerprint: string) => ({
      schemaVersion: 1 as const,
      draftFingerprint: fingerprint,
      questionVersion: PLAN_REVIEW_QUESTION_VERSION,
      revision: REVISION,
      summary: 'reviewed',
      answers: [],
      findings: [],
      confirmations: []
    })
    /** One approving round on the draft stored now, over `scope`, and the Principal's approval of it. */
    const approveRound = (scope: number[] | null) => {
      const stored = readPlanDraft(d, 'demo') as PlanDraft
      const fingerprint = draftFingerprint(stored)
      const state = readReviewState(d, 'demo')
      const applied = applyRound(
        state,
        stored,
        review(fingerprint) as never,
        'codex',
        scope === null ? null : { tasks: scope, openFindings: [] }
      )
      writeReviewState(d, {
        ...applied.state,
        approvals: [...applied.state.approvals, { fingerprint, afterRounds: applied.state.rounds.length }]
      })
    }
    const recordsOn = (n: number) => forge.posted.filter((p) => p.issue === n && p.marker === PLAN_REVIEW_RECORD_MARKER)
    const readers = {
      readIssue: forge.readIssue,
      readComments: forge.readComments,
      principals: forge.principals,
      questionVersion: PLAN_REVIEW_QUESTION_VERSION
    }
    const recordStates = async () =>
      (await publishedRecords(readPlanDraft(d, 'demo') as PlanDraft, readers)).map((r) => [r.task, r.state])

    // The plan is reviewed, approved and published: every task gets its record.
    await draftPlanFromIssues({ tranche: 'demo' }, forge, d, () => REVISION)
    approveRound(null)
    expect((await publishApprovedTasks({ tranche: 'demo' }, {}, forge, d, deps)).ok).toBe(true)
    expect([21, 22, 23].map((n) => recordsOn(n).length)).toEqual([1, 1, 1])
    expect(await recordStates()).toEqual([
      [1, 'current'],
      [2, 'current'],
      [3, 'current']
    ])

    // Task 1 started; the Principal replaces its Documentation source.
    const frozen = { body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nbrief', url: 'u', author: 'someone' }
    const supersedes: unknown[] = []
    const corrected = await editDocumentation(
      { issue: 21, documentation: '- `a/new.md` — what it governs (O1)', reason: 'the source moved' },
      {},
      {
        forge: {
          ...forge,
          updateTask: async (_issue, { body }) => {
            ;(issues[0] as { body: string }).body = body as string
            return { url: 'https://example.test/issues/21' }
          }
        },
        requirePrincipal: () => {},
        resolvePrincipals: () => ['someone'],
        fetchIssue: async () => ({ ...issues[0]!, comments: [frozen] as never }),
        supersede: (async (input: unknown) => {
          supersedes.push(input)
          return { commentUrl: 'https://example.test/brief-v2' }
        }) as never,
        postComment: async () => 'https://example.test/documentation-record'
      }
    )
    expect(corrected.ok).toBe(true)
    // The run already started continues under the superseding brief.
    expect(supersedes).toEqual([{ tranche: 'demo', n: 1, supersede: { reason: 'the source moved' } }])
    expect(issues[0]?.body).toContain('a/new.md')
    // The Documentation section is no part the plan review judges, so every record stays current.
    expect(await recordStates()).toEqual([
      [1, 'current'],
      [2, 'current'],
      [3, 'current']
    ])

    // A draft from the Issues is reviewed on the corrected task alone.
    await draftPlanFromIssues({ tranche: 'demo' }, forge, d, () => REVISION)
    const redrafted = readPlanDraft(d, 'demo') as PlanDraft
    expect(laterRoundScope(redrafted, readReviewState(d, 'demo')).tasks).toEqual([1])
    approveRound([1])

    // Publication posts no new record, since every record is still current.
    const republished = await publishApprovedTasks({ tranche: 'demo' }, {}, forge, d, deps)
    expect(republished.ok).toBe(true)
    expect([21, 22, 23].map((n) => recordsOn(n).length)).toEqual([1, 1, 1])
    expect(await recordStates()).toEqual([
      [1, 'current'],
      [2, 'current'],
      [3, 'current']
    ])
    // A new run of the corrected task passes the first-brief record check, which judges this record.
    expect(
      judgePlanReviewRecord({
        comments: await forge.readComments(21),
        principals: ['maintainer'],
        live: await forge.readIssue(21),
        related: new Map([[22, await forge.readIssue(22)]]),
        questionVersion: PLAN_REVIEW_QUESTION_VERSION
      })
    ).toEqual({ state: 'current' })
    cleanup()
  })

  it('compares each built task with its Issue’s own text, a standalone one without a tranche title or label', async () => {
    const d = fresh()
    const standalone = issue(7, 'A backlog fix', ['bug'])
    await draftPlanFromIssues({ issue: 7 }, forgeOf([standalone]), d, () => REVISION)
    const stored = readPlanDraft(d, 'issue-7') as PlanDraft
    expect(publishedIssueOf(stored, stored.tasks[0] as PlanDraft['tasks'][number])).toEqual({
      title: 'A backlog fix',
      body: standalone.body,
      labels: ['bug']
    })
    expect((await publishedIssueDrift(stored, async () => standalone)).matching).toEqual([1])
    const tranche = [issue(21, '[demo] 1 — First'), issue(22, '[demo] 2 — Second')]
    await draftPlanFromIssues({ tranche: 'demo' }, forgeOf(tranche), d, () => REVISION)
    const built = readPlanDraft(d, 'demo') as PlanDraft
    const read = async (n: number) => tranche.find((i) => i.number === n) as (typeof tranche)[number]
    expect((await publishedIssueDrift(built, read)).matching).toEqual([1, 2])
    cleanup()
  })
})

describe('the model of a plan review', () => {
  const both = { claude: 'claude-model', codex: 'codex-model' }

  it('is the one named for the reviewing agent, for each agent', () => {
    const config = { planning: { reviewModel: both } }
    expect(planReviewAgentAndModel(config, 'claude-code')).toEqual({ agent: 'claude-code', model: 'claude-model' })
    expect(planReviewAgentAndModel(config, 'codex')).toEqual({ agent: 'codex', model: 'codex-model' })
  })

  it("is the other agent's when the review is set to the other agent", () => {
    const config = { planning: { reviewAgent: 'different' as const, reviewModel: both } }
    expect(planReviewAgentAndModel(config, 'claude-code')).toEqual({ agent: 'codex', model: 'codex-model' })
    expect(planReviewAgentAndModel(config, 'codex')).toEqual({ agent: 'claude-code', model: 'claude-model' })
  })

  it('is absent when only the agent that does not review has a name', () => {
    const config = { planning: { reviewAgent: 'different' as const, reviewModel: { claude: 'claude-model' } } }
    expect(planReviewAgentAndModel(config, 'claude-code')).toEqual({ agent: 'codex' })
  })

  it('reaches the live dependencies from the configuration file', () => {
    const checkout = mkdtempSync(join(tmpdir(), 'plan-review-model-'))
    // Both agents get the same name, so the result does not rest on which agent runs this test.
    writeFileSync(
      join(checkout, 'vinaya.config.json'),
      JSON.stringify({ planning: { reviewModel: { claude: 'named-model', codex: 'named-model' } } })
    )
    const before = process.cwd()
    try {
      process.chdir(checkout)
      expect(realCoordinatorDeps(checkout).model).toBe('named-model')
    } finally {
      process.chdir(before)
      rmSync(checkout, { recursive: true, force: true })
    }
  })
})

describe("the personal model and limit of a plan's review", () => {
  const module = (path: string) => JSON.stringify(join(import.meta.dirname, path))
  const OPERATIONS = module('planner-operations')
  const TOOLS = module('planner-tools')
  const COORDINATOR = module('../../../tools/plan-review/coordinator')
  const STORE = module('../../../tools/plan-draft/store')
  const DRAFT = module('../../../tools/plan-draft/draft')
  const team = { planning: { reviewRoundLimit: 3, reviewModel: { claude: 'team-model', codex: 'team-model' } } }
  const personal = { planning: { reviewRoundLimit: 1, reviewModel: { claude: 'own-model', codex: 'own-model' } } }
  const draft: PlanDraft = {
    schemaVersion: 1,
    tranche: 'demo',
    revision: 'a'.repeat(40),
    reviewQuestionVersion: 'q1',
    tasks: [{ number: 1, issue: null, title: 'First', body: 'Boundary.', labels: [] }],
    scope: [{ item: 'Alpha', disposition: { kind: 'delivered', task: 1 } }]
  }
  /** Two rounds that left the same finding open: review stops at a limit of 1 and goes on at 3. */
  const SEED = `import { writePlanDraft } from ${STORE}
import { draftFingerprint } from ${DRAFT}
import { emptyReviewState, writeReviewState } from ${COORDINATOR}
const draft = ${JSON.stringify(draft)}
const dir = process.env.VINAYA_RUNTIME_DIR
writePlanDraft(dir, draft)
const fingerprint = draftFingerprint(draft)
const round = (n) => ({ round: n, fingerprint, agent: 'codex', scope: null, verdict: 'not_approved', approvedTasks: [], taskHashes: {},
  review: { schemaVersion: 1, draftFingerprint: fingerprint, questionVersion: 'q1', revision: draft.revision, summary: 's', answers: [], findings: [], confirmations: [] } })
writeReviewState(dir, { ...emptyReviewState('demo'), rounds: [round(1), round(2)], findings: [
  { id: 'f1', round: 1, question: 1, task: null, state: 'open', resolution: 'fix it', evidence: [], resolvedInRound: null }
] })
`
  /** The dependencies the review starts with, then its status, decision and approval, in this order. */
  const ASK = `import { approveStoredPlanReview, decideStoredPlanReview, readStoredPlanReviewStatus, realCoordinatorDeps } from ${OPERATIONS}
const deps = realCoordinatorDeps()
const status = readStoredPlanReviewStatus('demo')
const fingerprint = status.status.fingerprint
const approved = await approveStoredPlanReview({ tranche: 'demo', fingerprint })
const decided = decideStoredPlanReview({ tranche: 'demo', fingerprint, choice: 'allow_one_more' })
console.log(JSON.stringify({
  model: deps.model, limit: deps.roundLimit,
  status: [status.status.roundLimit, status.status.limitReached],
  approved: approved.ok, decided: decided.ok ? decided.status.roundLimit : decided.findings[0].message
}))
`

  it('counts for the review, its status, its decision and its approval, also with a role in a linked worktree', () => {
    const checkout = personalCheckout({ team, personal })
    try {
      const worktree = join(checkout.root, '..', 'worktree')
      execFileSync('git', ['worktree', 'add', '-q', worktree, '-b', 'side'], { cwd: checkout.root, stdio: 'ignore' })
      const own = { model: 'own-model', limit: 1, status: [1, true], approved: false, decided: 1 }
      for (const asked of [{}, { cwd: worktree, env: { VINAYA_ROLE: 'planner' } }]) {
        expect(checkout.run(SEED).status).toBe(0)
        expect(lastJson(checkout.run(ASK, asked))).toEqual(own)
      }
    } finally {
      checkout.cleanup()
    }
  }, 90_000)

  for (const [setting, value] of [
    ['planning.reviewRoundLimit', { planning: { reviewRoundLimit: 0 } }],
    ['planning.reviewModel', { planning: { reviewModel: { gemini: 'x' } } }]
  ] as const) {
    it(`ends the start of a review with a failed result when ${setting} is not valid`, () => {
      const checkout = personalCheckout({ team, personal: value })
      try {
        expect(checkout.run(SEED).status).toBe(0)
        const result = lastJson(
          checkout.run(`import { plannerToolHandlers } from ${TOOLS}
console.log(JSON.stringify(await plannerToolHandlers().plan_review_start({ tranche: 'demo' }, {})))
process.exit(0)
`)
        ) as { ok: boolean; error: { message: string } }
        expect(result.ok).toBe(false)
        expect(result.error.message).toContain(checkout.file)
        expect(result.error.message).toContain(`${setting} is not valid`)
        expect(existsSync(join(checkout.runtimeDir, 'locks'))).toBe(false)
      } finally {
        checkout.cleanup()
      }
    }, 60_000)
  }
})
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { postTaskComment } from '@harness/workflow/tools/task-contract/forge/task-tracker'
