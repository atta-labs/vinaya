import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { draftFingerprint, type PlanDraft } from '@harness/workflow/tools/plan-draft/draft'
import { publishedIssueOf } from '@harness/workflow/tools/plan-draft/preview'
import { PLAN_REVIEW_QUESTION_VERSION } from '@harness/workflow/tools/plan-review/result'
import { readPlanDraft, writePlanDraft } from '@harness/workflow/tools/plan-draft/store'
import {
  emptyReviewState,
  planReviewStatus,
  taskHash,
  writeReviewState
} from '@harness/workflow/tools/plan-review/coordinator'
import {
  captureRefusal,
  checkDocumentationSourcesDeliverable,
  documentationEditMarkerPrefixes,
  makeCheckError,
  objectivesVersionMarkerPrefixes,
  refuse
} from '@harness/workflow/tools/task-contract/forge/forge-write'
import {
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
  readStoredPlanReviewStatusWithDrift,
  renderBrief
} from './planner-operations'

const finding = (check: string) => makeCheckError(check, `${check} message`, `${check} recovery`)

/** A forge whose every step passes; a test overrides the step it exercises. */
function stubForge(over: Partial<PlannerForge> = {}): PlannerForge & { calls: string[] } {
  const calls: string[] = []
  const forge: PlannerForge = {
    fetchLabels: () => ({ labels: ['vinaya/tranche:demo'] }),
    frozenSectionChange: () => [],
    validate: async () => ({ errors: [], blocking: false, renderSkipped: null }),
    ensureTrancheLabel: (slug) => {
      calls.push(`label:${slug}`)
      return []
    },
    milestoneArgs: (args) => ({ args: [...args, '--milestone', 'M'], notice: null }),
    ghWrite: (cmd, args) => {
      calls.push(`gh ${cmd.join(' ')} ${args.join(' ')}`)
      return { ok: true, url: 'https://example.test/issues/7' }
    },
    readIssue: () => {
      throw new Error('this test reads no Issue back')
    },
    listOpenIssuesWithLabel: () => [],
    ...over
  }
  return Object.assign(forge, { calls })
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

const createArgs = (file: string) => [
  '--title',
  '[demo] 1 — A task',
  '--label',
  'vinaya/tranche:demo',
  '--body-file',
  file
]

const plainArgs = (file: string) => ['--title', 'A backlog Issue', '--body-file', file]

describe('createIssue', () => {
  it('refuses a tranche-labelled create, naming plan_publish, and writes nothing', async () => {
    const forge = stubForge()
    const out = await withBody('body', (f) => createIssue({ ghArgs: createArgs(f) }, {}, forge))
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.findings.map((e) => e.check)).toEqual(['plan-publish-only'])
      expect(out.findings[0]?.message).toContain('plan_publish')
    }
    expect(forge.calls).toEqual([])
  })

  it('writes a create that carries no tranche label, as before', async () => {
    const forge = stubForge()
    const out = await withBody('body', (f) => createIssue({ ghArgs: plainArgs(f) }, {}, forge))
    expect(out).toMatchObject({ ok: true, written: true, url: 'https://example.test/issues/7' })
    expect(forge.calls[0]).toContain('gh issue create')
  })

  it('validate-only runs the gates and writes nothing', async () => {
    const forge = stubForge()
    const out = await withBody('body', (f) => createIssue({ ghArgs: createArgs(f), validateOnly: true }, {}, forge))
    expect(out).toMatchObject({ ok: true, written: false, url: '', renderSkipped: null })
    expect(forge.calls).toEqual([])
  })

  it('refuses with the gate findings and writes nothing', async () => {
    const forge = stubForge({
      validate: async () => ({ errors: [finding('brief-shape')], blocking: true, renderSkipped: null })
    })
    const out = await withBody('body', (f) => createIssue({ ghArgs: createArgs(f) }, {}, forge))
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings.map((e) => e.check)).toEqual(['brief-shape'])
    expect(forge.calls).toEqual([])
  })

  it('reports a warning without refusing', async () => {
    const warning = makeCheckError('depends-on', 'unmerged', 'wait', 'warning')
    const seen: string[] = []
    const forge = stubForge({ validate: async () => ({ errors: [warning], blocking: false, renderSkipped: null }) })
    const out = await withBody('body', (f) =>
      createIssue({ ghArgs: createArgs(f), validateOnly: true }, { warning: (e) => seen.push(e.check) }, forge)
    )
    expect(out.ok).toBe(true)
    expect(seen).toEqual(['depends-on'])
  })

  it('refuses an unreadable invocation (--body-file with no path) as a forge-args finding', async () => {
    const out = await createIssue({ ghArgs: ['--body-file'] }, {}, stubForge())
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('forge-args')
  })

  it('returns a failed gh write as a refusal carrying the raw error', async () => {
    const boom = new Error('gh exploded')
    const forge = stubForge({ ghWrite: () => ({ ok: false, errors: [finding('forge-write')], cause: boom }) })
    const out = await withBody('body', (f) => createIssue({ ghArgs: plainArgs(f) }, {}, forge))
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.forgeError).toBe(boom)
      expect(out.findings[0]?.check).toBe('forge-write')
    }
  })
})

describe('editIssue', () => {
  const edit = (f: string) => ['7', '--body-file', f]

  it('passes: writes and returns the link', async () => {
    const forge = stubForge()
    const out = await withBody('body', (f) => editIssue({ args: edit(f) }, {}, forge))
    expect(out).toMatchObject({ ok: true, written: true, url: 'https://example.test/issues/7' })
    expect(forge.calls.at(-1)).toContain('gh issue edit 7')
  })

  it('validate-only writes nothing', async () => {
    const forge = stubForge()
    const out = await withBody('body', (f) => editIssue({ args: edit(f), validateOnly: true }, {}, forge))
    expect(out).toMatchObject({ ok: true, written: false })
    expect(forge.calls).toEqual([])
  })

  it('refuses without a target Issue', async () => {
    const out = await editIssue({ args: ['--body-file', 'x'] }, {}, stubForge())
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('forge-args')
  })

  it('refuses a change to a frozen section before validating', async () => {
    const forge = stubForge({ frozenSectionChange: () => [finding('issue-frozen-brief')] })
    const out = await withBody('body', (f) => editIssue({ args: edit(f) }, {}, forge))
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.findings[0]?.check).toBe('issue-frozen-brief')
  })

  it('refuses when the label fetch fails', async () => {
    const forge = stubForge({ fetchLabels: () => ({ errors: [finding('forge-fetch')] }) })
    const out = await withBody('body', (f) => editIssue({ args: edit(f) }, {}, forge))
    expect(out.ok).toBe(false)
    expect(forge.calls).toEqual([])
  })

  it('returns a failed gh write as a refusal carrying the raw error', async () => {
    const boom = new Error('gh exploded')
    const forge = stubForge({ ghWrite: () => ({ ok: false, errors: [finding('forge-write')], cause: boom }) })
    const out = await withBody('body', (f) => editIssue({ args: edit(f) }, {}, forge))
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.forgeError).toBe(boom)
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
      fetchIssue: () => ({ number: 7, body: issueBody, title: '[demo] 1 — A task', labels: [], comments: [] }),
      supersede: (async () => ({ commentUrl: 'https://example.test/super' })) as never,
      postComment: (_kind, _ref, marker) => {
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
      fetchIssue: () => ({ number: 7, body: issueBody, title: '[demo] 1 — A task', labels: [], comments: [prior] })
    })
    deps.forgeStub.frozenSectionChange = (_ref, _body, _retry, skip) => {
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
    expect(deps.forgeStub.calls.at(-1)).toContain('gh issue edit 7')
  })

  it('refuses when the Principal gate refuses, before reading the Issue', async () => {
    let fetched = false
    const deps = stubDeps({
      requirePrincipal: () => refuse([finding('principal-only')]),
      fetchIssue: () => {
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
    const deps = stubDeps({ forge: stubForge({ fetchLabels: () => ({ errors: [finding('forge-fetch')] }) }) })
    const out = await editObjectives(addArgs, {}, deps)
    expect(out.ok).toBe(false)
    expect(deps.posted).toEqual([])
  })

  it('rethrows a failed gh write and posts no comment', async () => {
    const boom = new Error('gh exploded')
    const deps = stubDeps({
      forge: stubForge({ ghWrite: () => ({ ok: false, errors: [finding('forge-write')], cause: boom }) })
    })
    await expect(editObjectives(addArgs, {}, deps)).rejects.toBe(boom)
    expect(deps.posted).toEqual([])
  })

  /** A frozen brief on the Issue, so the edit supersedes it; and a forge that records each body it writes. */
  function frozenDeps(over: Partial<ObjectivesDeps> & { failRestore?: boolean } = {}) {
    const bodies: string[] = []
    const forge = stubForge({
      ghWrite: (_cmd, args) => {
        bodies.push(readFileSync(args[args.indexOf('--body-file') + 1] as string, 'utf8'))
        if (over.failRestore && bodies.length > 1)
          return { ok: false as const, errors: [finding('forge-write')], cause: undefined }
        return { ok: true as const, url: 'https://example.test/issues/7' }
      }
    })
    const deps = stubDeps({
      forge,
      fetchIssue: () => ({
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
    const deps = stubDeps({ postComment: () => refuse([finding('forge-comment')]) })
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
      ghWrite: (_cmd, args) => {
        bodies.push(readFileSync(args[args.indexOf('--body-file') + 1] as string, 'utf8'))
        if (over.failRestore && bodies.length > 1)
          return { ok: false as const, errors: [finding('forge-write')], cause: undefined }
        return { ok: true as const, url: 'https://example.test/issues/7' }
      }
    })
    const deps: ObjectivesDeps = {
      forge,
      requirePrincipal: () => {},
      resolvePrincipals: () => ['someone'],
      fetchIssue: () => ({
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
      postComment: (_kind, _ref, marker, body) => {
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
      fetchIssue: () => {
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
      ghWrite: (_cmd, args) => {
        const at = (flag: string) => args.indexOf(flag)
        const issue = {
          title: args[at('--title') + 1] as string,
          body: readFileSync(args[at('--body-file') + 1] as string, 'utf8'),
          labels: args.flatMap((a, i) => (a === '--label' ? [args[i + 1] as string] : []))
        }
        written.push(issue)
        live.set(100 + written.length, issue)
        return { ok: true as const, url: `https://example.test/issues/${100 + written.length}` }
      },
      readIssue: (n) => live.get(n) as { title: string; body: string; labels: string[] },
      listOpenIssuesWithLabel: () => [...live].map(([number, i]) => ({ number, ...i })),
      ...over
    })
    return { forge, written, gated, live }
  }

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
    expect(gated).toHaveLength(3)
    expect(gated[1]?.draftTasks).toEqual([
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
    const { forge, written } = recordingForge()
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

  it('writes nothing when a named task is not an approved task', async () => {
    const deps = setup([1, 2])
    const { forge, written } = recordingForge()
    const out = await publishApprovedTasks({ tranche: TRANCHE, tasks: [1, 3] }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.findings[0]?.message).toContain('task 3')
    expect(written).toEqual([])
    cleanup()
  })

  it('stops at a gate refusal and keeps the Issue numbers already recorded', async () => {
    const deps = setup()
    let calls = 0
    const { forge, written } = recordingForge({
      validate: async () => {
        calls += 1
        return calls === 2
          ? { errors: [finding('brief-shape')], blocking: true, renderSkipped: null }
          : { errors: [], blocking: false, renderSkipped: null }
      }
    })
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.findings[0]?.check).toBe('brief-shape')
    expect(out.published.map((t) => [t.task, t.issue])).toEqual([[1, 101]])
    expect(written).toHaveLength(1)
    const stored = readPlanDraft(dir, TRANCHE) as PlanDraft
    expect(stored.tasks.map((t) => t.issue)).toEqual([101, null, null])
    const status = planReviewStatus(deps, TRANCHE)
    expect(status.ok && status.status.approved).toBe(true)
    cleanup()
  })

  it('stops when the Issue number cannot be read from the link, after recording the earlier ones', async () => {
    const deps = setup()
    let n = 0
    const { forge } = recordingForge()
    const write = forge.ghWrite
    forge.ghWrite = (cmd, args, body) => {
      n += 1
      const done = write(cmd, args, body)
      return n === 1 || !done.ok ? done : { ok: true as const, url: 'https://example.test/nothing' }
    }
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.findings[0]?.message).toContain('could not be read')
    const stored = readPlanDraft(dir, TRANCHE) as PlanDraft
    expect(stored.tasks.map((t) => t.issue)).toEqual([101, null, null])
    cleanup()
  })

  it('stops at a written Issue whose read-back differs, names the task and what differs, and writes no later task', async () => {
    const deps = setup()
    const { forge, written } = recordingForge({
      readIssue: (n) => ({ title: '[demo] 1 — First', body: `edited ${n}`, labels: ['b'] })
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
    forge.readIssue = (n) => {
      const i = readBack(n)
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
      readIssue: () => {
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
      readIssue: () => {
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
      listOpenIssuesWithLabel: () => [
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
      listOpenIssuesWithLabel: () => [{ number: 40, title: '[demo] 9 — First', body: 'x', labels: [] }]
    })
    const out = await publishApprovedTasks({ tranche: TRANCHE, tasks: [1] }, {}, forge, dir, deps)
    expect(out.ok).toBe(true)
    expect(written).toHaveLength(1)
    cleanup()
  })

  it('stops when the open Issues cannot be listed, and writes nothing', async () => {
    const deps = setup()
    const { forge, written } = recordingForge({
      listOpenIssuesWithLabel: () => {
        throw new Error('gh down')
      }
    })
    const out = await publishApprovedTasks({ tranche: TRANCHE }, {}, forge, dir, deps)
    expect(out.ok).toBe(false)
    expect(written).toEqual([])
    cleanup()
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
    (d: PlanDraft, over: Record<number, { title?: string; body?: string } | 'unreadable'>) => (n: number) => {
      const task = d.tasks.find((t) => t.issue === n) as PlanDraft['tasks'][number]
      const o = over[task.number]
      if (o === 'unreadable') throw new Error('gh could not read the Issue')
      const expected = publishedIssueOf(d, task)
      return { title: o?.title ?? expected.title, body: o?.body ?? expected.body }
    }

  it('lists an edited Issue as drifted, naming what differs, an unchanged one as matching, an unreadable one as unread', () => {
    const d = draft()
    const out = publishedIssueDrift(d, live(d, { 1: { body: 'edited' }, 3: { title: 'renamed' }, 4: 'unreadable' }))
    expect(out.drifted).toEqual([
      { task: 1, issue: 11, differs: 'body' },
      { task: 3, issue: 13, differs: 'title' }
    ])
    expect(out.matching).toEqual([2])
    expect(out.unread.map((u) => [u.task, u.issue])).toEqual([[4, 14]])
  })

  it('names both when title and body differ, and ignores line endings', () => {
    const d = draft()
    const out = publishedIssueDrift(d, live(d, { 1: { body: 'one\r\ntwo' }, 2: { title: 'x', body: 'y' } }))
    expect(out.drifted).toEqual([{ task: 2, issue: 12, differs: 'both' }])
    expect(out.matching).toEqual([1, 3, 4])
  })

  it('is attached to the stored review status, which stays readable when an Issue is unreadable', () => {
    const d = draft()
    const dir = mkdtempSync(join(tmpdir(), 'plan-drift-'))
    writePlanDraft(dir, d)
    const deps = { runtimeDir: dir, readDraft: (t: string) => readPlanDraft(dir, t), roundLimit: 2 }
    const out = readStoredPlanReviewStatusWithDrift('demo', deps, live(d, { 2: 'unreadable', 3: { body: 'x' } }))
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.status.drift.drifted.map((x) => x.task)).toEqual([3])
      expect(out.status.drift.unread.map((x) => x.task)).toEqual([2])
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
      listOpenIssuesWithLabel: () => issues,
      readIssue: (n) => {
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

  it('stores a tranche’s open task Issues as a draft with each Issue number recorded and returns its fingerprint', () => {
    const d = fresh()
    const forge = forgeOf([issue(22, '[demo] 2 — Second'), issue(21, '[demo] 1 — First')])
    const out = draftPlanFromIssues({ tranche: 'demo' }, forge, d, () => REVISION)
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

  it('stores one Issue outside a tranche under issue-<n>, titled and labelled as the Issue is', () => {
    const d = fresh()
    const out = draftPlanFromIssues({ issue: 7 }, forgeOf([issue(7, 'A backlog fix', ['bug'])]), d, () => REVISION)
    expect(out).toMatchObject({ ok: true, tranche: 'issue-7', tasks: 1 })
    const stored = readPlanDraft(d, 'issue-7') as PlanDraft
    expect(stored.tasks[0]).toMatchObject({ number: 1, issue: 7, title: 'A backlog fix', labels: ['bug'] })
    cleanup()
  })

  it('refuses a tranche with no open task Issue and stores nothing', () => {
    const d = fresh()
    const out = draftPlanFromIssues({ tranche: 'demo' }, forgeOf([]), d, () => REVISION)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.errors[0]).toContain('no open task Issue')
    expect(readPlanDraft(d, 'demo')).toBeNull()
    cleanup()
  })

  it('refuses an Issue whose title is not a tranche task title, even a lone one, and stores nothing', () => {
    const d = fresh()
    const out = draftPlanFromIssues({ tranche: 'demo' }, forgeOf([issue(5, 'Not a task title')]), d, () => REVISION)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.errors[0]).toContain('Issue #5 is titled "Not a task title"')
    expect(readPlanDraft(d, 'demo')).toBeNull()
    cleanup()
  })

  it('refuses a tranche task Issue named by number alone', () => {
    const d = fresh()
    const out = draftPlanFromIssues({ issue: 5 }, forgeOf([issue(5, '[demo] 1 — First')]), d, () => REVISION)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.errors[0]).toContain('draft it by its tranche slug')
    cleanup()
  })

  it('reports a read failure as a failed read, never as an empty tranche or a missing Issue', () => {
    const d = fresh()
    const boom = () => {
      throw new Error('gh: HTTP 502')
    }
    const listed = draftPlanFromIssues(
      { tranche: 'demo' },
      forgeOf([], { listOpenIssuesWithLabel: boom }),
      d,
      () => REVISION
    )
    const read = draftPlanFromIssues({ issue: 7 }, forgeOf([], { readIssue: boom }), d, () => REVISION)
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

  it('refuses when the default branch’s commit cannot be read, and when the address is neither or both', () => {
    const d = fresh()
    const forge = forgeOf([issue(21, '[demo] 1 — First')])
    expect(draftPlanFromIssues({ tranche: 'demo' }, forge, d, () => null).ok).toBe(false)
    expect(draftPlanFromIssues({}, forge, d, () => REVISION).ok).toBe(false)
    expect(draftPlanFromIssues({ tranche: 'demo', issue: 1 }, forge, d, () => REVISION).ok).toBe(false)
    expect(readPlanDraft(d, 'demo')).toBeNull()
    cleanup()
  })

  it('goes through approval to publication with every task already published and nothing written', async () => {
    const d = fresh()
    const forge = forgeOf([issue(21, '[demo] 1 — First'), issue(22, '[demo] 2 — Second')])
    draftPlanFromIssues({ tranche: 'demo' }, forge, d, () => REVISION)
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

  it('compares each built task with its Issue’s own text, a standalone one without a tranche title or label', () => {
    const d = fresh()
    const standalone = issue(7, 'A backlog fix', ['bug'])
    draftPlanFromIssues({ issue: 7 }, forgeOf([standalone]), d, () => REVISION)
    const stored = readPlanDraft(d, 'issue-7') as PlanDraft
    expect(publishedIssueOf(stored, stored.tasks[0] as PlanDraft['tasks'][number])).toEqual({
      title: 'A backlog fix',
      body: standalone.body,
      labels: ['bug']
    })
    expect(publishedIssueDrift(stored, () => standalone).matching).toEqual([1])
    const tranche = [issue(21, '[demo] 1 — First'), issue(22, '[demo] 2 — Second')]
    draftPlanFromIssues({ tranche: 'demo' }, forgeOf(tranche), d, () => REVISION)
    const built = readPlanDraft(d, 'demo') as PlanDraft
    const read = (n: number) => tranche.find((i) => i.number === n) as (typeof tranche)[number]
    expect(publishedIssueDrift(built, read).matching).toEqual([1, 2])
    cleanup()
  })
})
