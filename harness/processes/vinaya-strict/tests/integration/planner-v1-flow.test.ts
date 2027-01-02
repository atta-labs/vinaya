/**
 * A plan goes from a draft to a started task, and the brief the Developer
 * receives is the brief the preview showed.
 *
 * Every step is the real planner operation or the real start function, driven
 * through its injected dependencies: the forge is an in-memory stub, the
 * reviewer is a stub that answers from the coordinator's own review shape, and
 * the code the briefs render from is a small git fixture. Nothing reaches a
 * real forge, the network or an agent.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout, beforeAll, afterAll } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import type { NewTask } from '@harness/kernel/adapters/tracker/tracker'
import {
  type PlannerForge,
  type LiveIssue,
  checkStoredPlanDraft,
  draftPlanFromIssues,
  editIssue,
  makePlannerForge,
  approveStoredPlanReview,
  previewStoredPlanDraft,
  publishApprovedTasks,
  readStoredPlanDraft,
  readStoredPlanReviewStatus,
  readStoredPlanReviewStatusWithDrift,
  startStoredPlanReview,
  submitPlanDraft
} from '@harness/workflow/thinking/planner/tools/planner-operations'
import { checkDraft } from '@harness/workflow/tools/plan-draft/check'
import { draftFingerprint, type PlanDraft } from '@harness/workflow/tools/plan-draft/draft'
import type { DraftPreview } from '@harness/workflow/tools/plan-draft/preview'
import { publishedIssueOf } from '@harness/workflow/tools/plan-draft/preview'
import { readPlanDraft } from '@harness/workflow/tools/plan-draft/store'
import type { CoordinatorDeps } from '@harness/workflow/tools/plan-review/coordinator'
import type { RoundLauncher } from '@harness/workflow/tools/plan-review/launch'
import { PLAN_REVIEW_QUESTION_VERSION, type PlanReview } from '@harness/workflow/tools/plan-review/result'
import type { EdgeFactsSubset } from '@harness/workflow/tools/edge-resolve.js'
import {
  assembleAndRenderBrief,
  assembleAndRenderBriefForIssue,
  readReviewRecord,
  type TrancheForgeReads
} from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { UNPUBLISHED_ISSUE_PLACEHOLDER } from '@harness/workflow/tools/task-contract/brief-render'
import { resolveNewestFrozenBrief } from '@harness/workflow/tools/task-contract/brief-validation'
import {
  DispatchTaskError,
  type PrepareIssueTaskDeps,
  type PrepareTaskDeps,
  prepareIssueTask,
  prepareTask
} from '@harness/workflow/tools/task-contract/dispatch-task'
import { markedCommentBody } from '@harness/workflow/tools/task-contract/forge/forge-write.js'
import { trancheLabel } from '@harness/workflow/tools/task-contract/forge/labels'
import { tasksFromIssues } from '@harness/workflow/tools/task-contract/forge/list-tasks'

const sh = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

// --- the code the briefs render from -----------------------------------------------

/** A `gh` on `PATH` that answers only the Principal read the render's trust anchor needs, and an empty forge for every list. */
function serveEmptyForge(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'planner-flow-gh-'))
  const config = Buffer.from(JSON.stringify({ principals: ['maintainer'] })).toString('base64')
  writeFileSync(
    join(dir, 'gh'),
    [
      '#!/bin/sh',
      `if [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${config}'; exit 0; fi`,
      `if [ "$2" = "list" ]; then echo '[]'; exit 0; fi`,
      // The open Issues, as the tracker lists them.
      `case "$2" in repos/*/issues\\?*) echo '[]'; exit 0 ;; esac`,
      'exit 1',
      ''
    ].join('\n')
  )
  execFileSync('chmod', ['+x', join(dir, 'gh')])
  const path = process.env.PATH
  process.env.PATH = `${dir}:${path ?? ''}`
  return () => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  }
}

type Fixture = { revision: string; runtimeDir: string; cleanup: () => void }

/** A clone of a one-commit repository whose default branch is `main`, made the working directory. */
function makeFixture(): Fixture {
  const tmp = mkdtempSync(join(tmpdir(), 'planner-flow-'))
  const remote = join(tmp, 'remote')
  const local = join(tmp, 'local')
  for (const part of ['a', 'b', 'c', 'd']) mkdirSync(join(remote, 'src', part), { recursive: true })
  sh(tmp, ['init', '-q', '-b', 'main', remote])
  sh(remote, ['config', 'user.email', 'a@example.com'])
  sh(remote, ['config', 'user.name', 'A'])
  for (const part of ['a', 'b', 'c', 'd']) {
    writeFileSync(join(remote, 'src', part, 'index.ts'), `export const ${part} = 1\n`)
    writeFileSync(join(remote, 'src', part, 'index.test.ts'), 'export {}\n')
  }
  sh(remote, ['add', '.'])
  sh(remote, ['commit', '-q', '-m', 'seed'])
  sh(tmp, ['clone', '-q', remote, local])
  sh(local, ['config', 'user.email', 'a@example.com'])
  sh(local, ['config', 'user.name', 'A'])
  const before = process.cwd()
  const repo = process.env.VINAYA_REPO
  const github = process.env.GITHUB_REPOSITORY
  const restoreGh = serveEmptyForge()
  process.chdir(local)
  process.env.VINAYA_REPO = 'test-owner/test-repo'
  process.env.GITHUB_REPOSITORY = 'test-owner/test-repo'
  const runtimeDir = join(tmp, 'runtime')
  mkdirSync(runtimeDir)
  return {
    revision: sh(local, ['rev-parse', 'HEAD']),
    runtimeDir,
    cleanup: () => {
      process.chdir(before)
      restoreGh()
      if (github === undefined) delete process.env.GITHUB_REPOSITORY
      else process.env.GITHUB_REPOSITORY = github
      if (repo === undefined) delete process.env.VINAYA_REPO
      else process.env.VINAYA_REPO = repo
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}

// --- the plans -----------------------------------------------------------------------

/** A task body that renders: one objective, one pinned file the Surface covers, and the edge a test gives it. */
function taskBody(o: { file: string; depends?: string; summary?: false }): string {
  return [
    '**Project:** cli',
    '',
    ...(o.summary === false ? [] : ['## Summary', '', `You can now learn what part ${o.file} holds.`, '']),
    '## Objectives',
    '',
    `O1. The reader of \`src/${o.file}/index.ts\` is told what it holds.`,
    '',
    '## Documentation',
    '',
    'None.',
    '',
    '## Surface',
    '',
    `in: src/${o.file}`,
    'out: —',
    '',
    '## Parts',
    '',
    `Part 1 (O1) — the reader of \`src/${o.file}/index.ts\` is told what it holds.`,
    '',
    '## Test plan',
    '',
    '```',
    `bun test src/${o.file}/index.test.ts → passes: the reader is told what it holds (O1)`,
    '```',
    '',
    '## Stop conditions',
    '',
    '- None.',
    '',
    "## Task Issue — Planner's rationale",
    '',
    `**Boundary** — In: \`src/${o.file}/index.ts\`, the fixture's own committed source. Out: nothing.`,
    '',
    '**Sizing** — n/a, test fixture.',
    '',
    '**Project(s) + blast radius** — `Project: cli`. No shared-primitive fan-out.',
    '',
    `**Dependency rationale** — \`Depends-on: ${o.depends ?? '—'}\`; \`Conflicts-with: —\`.`,
    '',
    '**Traps to avoid** — n/a.',
    '',
    '**Suggested agent-class** — fast — test fixture.',
    '',
    '**Stop-and-escalate** — n/a.',
    '',
    '**Docs to keep coherent** — no-doc-surface.',
    '',
    `**Data sources** — O1: reads \`src/${o.file}/index.ts\`; writes \`src/${o.file}/index.ts\`.`
  ].join('\n')
}

const planOf = (tranche: string, revision: string, tasks: Array<{ file: string; depends?: string }>): PlanDraft => ({
  schemaVersion: 1,
  tranche,
  revision,
  reviewQuestionVersion: PLAN_REVIEW_QUESTION_VERSION,
  tasks: tasks.map((t, i) => ({
    number: i + 1,
    issue: null,
    title: `The reader of part ${t.file} is told what it holds`,
    body: taskBody(t),
    labels: []
  })),
  scope: tasks.map((t, i) => ({
    item: `A reader of part ${t.file} is told what it holds`,
    disposition: { kind: 'delivered' as const, task: i + 1 }
  }))
})

// --- the stub forge ------------------------------------------------------------------

type StoredIssue = LiveIssue & { number: number; comments: Array<{ body: string; author: string | null }> }

const PRINCIPAL = 'maintainer'
const issueUrl = (n: number) => `https://github.com/test-owner/test-repo/issues/${n}`

/** An in-memory forge: Issues with their comments, numbered from 101, and a hook to break a write after the Issue exists. */
function makeStubForge() {
  const issues = new Map<number, StoredIssue>()
  let next = 101
  const created: number[] = []
  /** `merged` holds the Issues whose task's pull request has merged. */
  const state = { breakWriteNumber: null as number | null, writes: 0, merged: new Set<number>() }

  const add = (issue: LiveIssue): number => {
    const number = next++
    issues.set(number, { ...issue, number, comments: [] })
    return number
  }
  const read = (n: number): StoredIssue => {
    const found = issues.get(n)
    if (found === undefined) throw new Error(`no Issue ${n}`)
    return found
  }

  const forge: PlannerForge = {
    readIssue: async (n) => {
      const { title, body, labels } = read(n)
      return { title, body, labels: [...labels] }
    },
    listOpenIssuesWithLabel: async (label) =>
      [...issues.values()]
        .filter((i) => i.labels.includes(label))
        .map(({ number, title, body, labels }) => ({ number, title, body, labels: [...labels] })),
    listClosedIssuesWithLabel: async () => [],
    listOpenIssues: async () =>
      [...issues.values()].map((issue) => ({ ...issue, createdAt: new Date().toISOString() })),
    readComments: async (n) => read(n).comments.map((c) => ({ ...c })),
    postComment: async (n, marker, body) => {
      read(n).comments.push({ body: markedCommentBody(marker, body).trimEnd(), author: PRINCIPAL })
      return `${issueUrl(n)}#comment-${read(n).comments.length}`
    },
    principals: () => [PRINCIPAL],
    fetchLabels: async () => ({ labels: [] }),
    frozenSectionChange: async () => [],
    validate: async () => ({ errors: [], blocking: false, renderSkipped: null }),
    ensureTrancheLabel: async () => [],
    findMilestone: async () => null,
    updateTask: async () => {
      throw new Error('this fixture does not edit through the Planner')
    },
    createTask: async ({ title, body, labels }) => {
      const number = add({ title, body: body ?? '', labels: labels ?? [] })
      created.push(number)
      state.writes += 1
      if (state.breakWriteNumber === state.writes) {
        state.breakWriteNumber = null
        // The connection drops after the forge made the Issue and before its link came back.
        throw new Error('connection lost after the Issue was made')
      }
      return { number, url: issueUrl(number) }
    }
  }
  return { forge, issues, add, created, state, read }
}
type StubForge = ReturnType<typeof makeStubForge>

// --- the stub reviewer -----------------------------------------------------------------

const codeEvidence = (revision: string): PlanReview['answers'][number]['evidence'][number] => ({
  kind: 'code',
  path: 'src/a/index.ts',
  revision,
  lineStart: 1,
  lineEnd: 1,
  passage: null
})

/** The seat answers every question of every task as satisfied, with evidence the validation can check, and finds nothing. */
function stubReviewer(readDraft: () => PlanDraft): RoundLauncher {
  let sessions = 0
  return async () => {
    sessions += 1
    const draft = readDraft()
    const evidence = [codeEvidence(draft.revision)]
    const answers: PlanReview['answers'] = draft.tasks.flatMap((t) =>
      ([1, 2, 3, 4, 5] as const).map((question) => ({ question, task: t.number, answer: 'ok', evidence }))
    )
    answers.push({ question: 6, task: null, answer: 'ok', evidence })
    const planReview: PlanReview = {
      schemaVersion: 1,
      draftFingerprint: draftFingerprint(draft),
      questionVersion: draft.reviewQuestionVersion,
      revision: draft.revision,
      summary: 'reviewed',
      answers,
      findings: [],
      confirmations: []
    }
    return {
      cancelled: false,
      terminal: null,
      errors: [],
      hasResult: true,
      raw: { planReview },
      sessionId: `reviewer-${sessions}`
    }
  }
}

// --- the operations, as the Planner calls them -----------------------------------------

type Ctx = { fx: Fixture; stub: StubForge; coordinator: (tranche: string) => CoordinatorDeps }

function contextOf(fx: Fixture, stub: StubForge): Ctx {
  return {
    fx,
    stub,
    coordinator: (tranche) => ({
      runtimeDir: fx.runtimeDir,
      readDraft: (t) => readPlanDraft(fx.runtimeDir, t),
      check: (draft) => checkDraft(draft),
      repoRoot: process.cwd(),
      roundLimit: 2,
      agent: 'codex',
      timeoutMs: 5000,
      launch: stubReviewer(() => readPlanDraft(fx.runtimeDir, tranche) as PlanDraft)
    })
  }
}

/** `plan_draft_check`, `plan_draft_preview`, `plan_review_start` and `plan_approve` on a stored draft: each must succeed and the review must approve. */
async function checkReviewAndApprove(ctx: Ctx, tranche: string) {
  const stored = readStoredPlanDraft(tranche, ctx.fx.runtimeDir)
  if (!stored.ok) throw new Error(stored.message)

  const checked = await checkStoredPlanDraft(tranche, ctx.fx.runtimeDir)
  expect(checked).toMatchObject({ ok: true, report: { blocking: false } })

  const previewed = await previewStoredPlanDraft(tranche, undefined, ctx.fx.runtimeDir)
  expect(previewed.ok && previewed.preview.ok).toBe(true)

  const started = await startStoredPlanReview(tranche, ctx.coordinator(tranche))
  expect(started.ok && started.verdict).toBe('approved')
  const approved = await approveStoredPlanReview({ tranche, fingerprint: stored.fingerprint }, ctx.coordinator(tranche))
  expect(approved.ok).toBe(true)
  const status = readStoredPlanReviewStatus(tranche, ctx.coordinator(tranche))
  expect(status.ok && status.status.approved && status.status.principalApproved).toBe(true)
  return { previewBefore: previewed.ok ? previewed.preview : null, fingerprint: stored.fingerprint }
}

const publish = (ctx: Ctx, tranche: string) =>
  publishApprovedTasks({ tranche }, {}, ctx.stub.forge, ctx.fx.runtimeDir, ctx.coordinator(tranche))

// --- the start, as the Developer's brief is posted ---------------------------------------

const ticking = () => {
  let now = 0
  return { now: () => (now += 60 * 60_000), sleep: async () => {} }
}

const issueText = (stub: StubForge, n: number) => {
  const { title, body, labels } = stub.read(n)
  return { title, body, labels: [...labels] }
}

const recordReaders = (stub: StubForge) => ({
  readIssue: (n: number) => issueText(stub, n),
  readComments: stub.forge.readComments,
  principals: stub.forge.principals,
  questionVersion: PLAN_REVIEW_QUESTION_VERSION
})

const postedComment = (stub: StubForge, _kind: 'issue' | 'pr', ref: string, marker: string, body: string): string => {
  const issue = stub.read(Number(ref))
  issue.comments.push({ body: markedCommentBody(marker, body).trimEnd(), author: PRINCIPAL })
  return `${issueUrl(issue.number)}#comment-${issue.comments.length}`
}

const existingBrief = (stub: StubForge, n: number) => {
  const comments = stub.read(n).comments.map((c, i) => ({ ...c, url: `${issueUrl(n)}#comment-${i + 1}` }))
  return resolveNewestFrozenBrief(comments, [PRINCIPAL])
}

/** What the tranche start path reads from the forge, answered from the stub forge's Issues: the renderer itself is the real one. */
function stubForgeReads(stub: StubForge): TrancheForgeReads {
  const labeled = (slug: string) => stub.forge.listOpenIssuesWithLabel(trancheLabel(slug))
  return {
    tranche: async (slug) => ({
      tasks: tasksFromIssues(
        (await labeled(slug)).map((i) => ({
          number: i.number,
          title: i.title,
          body: i.body,
          state: 'OPEN' as const,
          labels: i.labels.map((name) => ({ name })),
          milestone: null
        }))
      )
    }),
    openIssues: async (slug) => ({
      ok: true,
      issues: new Map([[slug, (await labeled(slug)).map(({ number, body, labels }) => ({ number, body, labels }))]])
    }),
    taskFacts: async (_slug, tasks) => {
      const facts = new Map<string, EdgeFactsSubset>()
      for (const t of tasks) {
        if (t.issue !== null && stub.state.merged.has(t.issue)) {
          facts.set(t.id, { prState: 'merged', issueState: 'closed', stateReason: 'completed' })
        }
      }
      return facts
    }
  }
}

/** The real tranche start path's renderer, reading the stub forge beneath it. */
function renderTrancheTask(stub: StubForge): typeof assembleAndRenderBrief {
  return (slug, taskId, globs, body, opts) =>
    assembleAndRenderBrief(slug, taskId, globs, body, { ...opts, forgeReads: stubForgeReads(stub) })
}

function prepareTaskDeps(stub: StubForge): PrepareTaskDeps {
  return {
    dependencyClock: ticking(),
    assembleAndRenderBrief: renderTrancheTask(stub),
    findExistingFrozenBrief: (n) => existingBrief(stub, n),
    postMarkedComment: (kind, ref, marker, body) => postedComment(stub, kind, ref, marker, body),
    resolveDispatchAuthorization: () => ({ authorized: true, login: PRINCIPAL }),
    runIssueWriteGate: async () => {},
    widenSurface: async () => {
      throw new Error('this flow widens no Surface')
    },
    readReviewRecord: (issue) => readReviewRecord(issue, recordReaders(stub))
  }
}

function prepareIssueTaskDeps(stub: StubForge): PrepareIssueTaskDeps {
  const { assembleAndRenderBrief: _tranche, ...shared } = prepareTaskDeps(stub)
  return {
    ...shared,
    assembleAndRenderBriefForIssue: (n, _override, opts) =>
      assembleAndRenderBriefForIssue(n, issueText(stub, n), { ...opts, skipFreshness: true })
  }
}

/** The task's Issue number, read from the stored draft after publication. */
const issueOfTask = (ctx: Ctx, tranche: string, task: number): number => {
  const issue = readPlanDraft(ctx.fx.runtimeDir, tranche)?.tasks.find((t) => t.number === task)?.issue
  if (issue === null || issue === undefined) throw new Error(`task ${task} of ${tranche} has no Issue number`)
  return issue
}

/** The brief a task previewed before publication, as it reads once its Issue number is known. */
function withIssueNumber(previewBefore: DraftPreview | null, task: number, issue: number): string {
  const brief = previewBefore?.tasks.find((t) => t.task === task)?.brief
  if (typeof brief !== 'string') throw new Error(`task ${task} had no brief before publication`)
  expect(brief).toContain(`Closes #${UNPUBLISHED_ISSUE_PLACEHOLDER}`)
  expect(brief).not.toContain(`#${issue}`)
  return brief.replaceAll(`#${UNPUBLISHED_ISSUE_PLACEHOLDER}`, `#${issue}`)
}

/** Starts one task through the real tranche start path and checks the brief it froze is the one previewed before publication, with only the Issue number filled in. */
async function startAndCompare(ctx: Ctx, tranche: string, task: number, previewBefore: DraftPreview | null) {
  const issue = issueOfTask(ctx, tranche, task)
  const brief = withIssueNumber(previewBefore, task, issue)

  const result = await prepareTask({ tranche, n: task }, prepareTaskDeps(ctx.stub))
  expect(result.issue).toBe(issue)
  expect(result.version).toBe(1)
  const posted = existingBrief(ctx.stub, issue)
  expect(posted?.version).toBe(1)
  expect(posted?.content).toBe(brief)
  expect(result.brief).toBe(brief)
  return { issue, brief }
}

/** The preview of a published task that can start shows the brief its start froze. */
async function previewAfterPublication(ctx: Ctx, tranche: string, task: number, frozen: string) {
  const previewed = await previewStoredPlanDraft(tranche, task, ctx.fx.runtimeDir)
  if (!previewed.ok) throw new Error(previewed.message)
  const preview = previewed.preview.tasks[0]
  expect(preview?.findings).toEqual([])
  expect(preview?.brief).toBe(frozen)
}

// --- the flow ---------------------------------------------------------------------------

// Each step stages a clone of the fixture, so a whole flow takes longer than the default.
setDefaultTimeout(120_000)

// The gate reads the repository `gh` acts on; the stand-in commands here answer for this one.
const savedGhRepo = process.env.GH_REPO
beforeAll(() => {
  process.env.GH_REPO = 'test-owner/test-repo'
})
afterAll(() => {
  if (savedGhRepo === undefined) delete process.env.GH_REPO
  else process.env.GH_REPO = savedGhRepo
})

describe('a plan from a draft to a started task', () => {
  let fx: Fixture
  let stub: StubForge
  let ctx: Ctx

  beforeEach(() => {
    fx = makeFixture()
    stub = makeStubForge()
    ctx = contextOf(fx, stub)
  }, 120_000)
  afterEach(() => fx.cleanup(), 120_000)

  it('drafts, approves, publishes and edits on the in-memory tracker without invoking gh', async () => {
    const tranche = 'memory-plan'
    const dir = mkdtempSync(join(fx.runtimeDir, 'refuse-gh-'))
    const calls = join(dir, 'calls')
    writeFileSync(join(dir, 'gh'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$PLANNER_TEST_CALLS"\nexit 1\n', { mode: 0o755 })
    const path = process.env.PATH
    process.env.PATH = `${dir}:${path ?? ''}`
    process.env.PLANNER_TEST_CALLS = calls
    try {
      const tracker = createMemoryTracker({
        reference: (_kind, sequence) => String(sequence),
        user: PRINCIPAL,
        labels: [{ name: 'edited' }],
        groups: [
          {
            title: 'Memory milestone',
            description: `### Tranche intents\n- ${tranche}: Preserve the plan text`,
            state: 'open'
          }
        ]
      })
      const creates: NewTask[] = []
      const source = async () => ({
        ...tracker,
        createTask: async (input: NewTask) => {
          creates.push(input)
          return tracker.createTask(input)
        }
      })
      const forge: PlannerForge = {
        ...makePlannerForge(source),
        principals: () => [PRINCIPAL],
        validate: async () => ({ errors: [], blocking: false, renderSkipped: null }),
        frozenSectionChange: async () => [],
        fetchLabels: async (issue) => ({ labels: (await tracker.getTask(issue))?.labels ?? [] })
      }
      const plan = planOf(tranche, fx.revision, [{ file: 'a' }])
      const draft = await submitPlanDraft(plan, fx.runtimeDir, undefined, async () => false)
      if (!draft.ok) throw new Error(draft.errors.join('\n'))
      const deps: CoordinatorDeps = {
        ...ctx.coordinator(tranche),
        check: (stored) =>
          checkDraft(stored, {
            milestoneSource: null,
            readPeers: () => ({ ok: true, value: { peers: [], open: [], capHit: false } }),
            gate: { computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }) }
          })
      }
      const review = await startStoredPlanReview(tranche, deps)
      expect(review).toMatchObject({ ok: true, verdict: 'approved' })
      expect((await approveStoredPlanReview({ tranche, fingerprint: draft.fingerprint }, deps)).ok).toBe(true)
      const published = await publishApprovedTasks({ tranche }, {}, forge, fx.runtimeDir, deps)
      const live = await tracker.getTask('1')
      const stored = deps.readDraft(tranche) as PlanDraft
      const expected = publishedIssueOf(stored, stored.tasks[0]!)
      expect(creates).toEqual([{ ...expected, group: 'Memory milestone' }])
      expect(live).toMatchObject(creates[0]!)
      expect(published).toMatchObject({
        ok: true,
        tasks: [{ task: 1, issue: 1, url: live?.url, alreadyPublished: false }],
        withoutReviewRecord: []
      })
      const readers = { ...forge, questionVersion: PLAN_REVIEW_QUESTION_VERSION }
      expect(await readReviewRecord(1, readers)).toEqual({ state: 'current' })
      // A label the tracker does not hold is refused, not created, on a create and on an edit.
      const unknown = { ok: false, findings: [{ message: expect.stringContaining("'misspelled' not found") }] }
      await expect(forge.createTask({ title: 'Another', labels: ['misspelled'] })).rejects.toThrow(
        "'misspelled' not found"
      )
      expect(await editIssue({ issue: '1', addLabels: ['misspelled'] }, {}, forge)).toMatchObject(unknown)
      expect(await tracker.listTasks({ state: 'all' })).toHaveLength(1)
      expect((await tracker.listLabels()).map((l) => l.name)).not.toContain('misspelled')
      // An explicit Milestone is matched regardless of case.
      expect(await forge.createTask({ title: 'Cased', group: 'memory MILESTONE' })).toMatchObject({ number: 2 })
      expect((await tracker.getTask('2'))?.group).toBe('Memory milestone')
      await tracker.updateTask('2', { state: 'closed' })
      const newTitle = `${expected.title} (edited)`
      expect(await editIssue({ issue: '1', title: newTitle, addLabels: ['edited'] }, {}, forge)).toMatchObject({
        ok: true,
        written: true,
        url: live?.url
      })
      expect(await tracker.getTask('1')).toMatchObject({
        ...expected,
        title: newTitle,
        labels: [...expected.labels, 'edited'],
        group: 'Memory milestone'
      })
      const status = await readStoredPlanReviewStatusWithDrift(tranche, deps, forge.readIssue, readers)
      expect(status).toMatchObject({
        ok: true,
        status: { drift: { drifted: [{ task: 1, issue: 1, differs: 'title' }] }, records: [{ state: 'stale' }] }
      })
      expect(await draftPlanFromIssues({ tranche }, forge, fx.runtimeDir, () => fx.revision)).toMatchObject({
        ok: true,
        tasks: 1
      })
      expect(existsSync(calls)).toBe(false)
    } finally {
      process.env.PATH = path
      delete process.env.PLANNER_TEST_CALLS
    }
  })

  it('hands the Developer the brief the preview showed for a one-task plan', async () => {
    const plan = planOf('solo-plan', fx.revision, [{ file: 'a' }])
    expect(await submitPlanDraft(plan, fx.runtimeDir)).toMatchObject({ ok: true, tasks: 1 })
    const { previewBefore } = await checkReviewAndApprove(ctx, 'solo-plan')

    const published = await publish(ctx, 'solo-plan')
    expect(published.ok).toBe(true)
    expect(stub.created).toHaveLength(1)

    const { brief } = await startAndCompare(ctx, 'solo-plan', 1, previewBefore)
    expect(brief).toContain('\n**Goal:** The reader of part a is told what it holds\n')
    expect(brief).toContain('\n**Project:** cli\n')
    expect(brief).toContain('- PR title (exact): `[solo-plan] 1 — The reader of part a is told what it holds`')
    expect(brief).toContain('\nCloses #101\n')
    await previewAfterPublication(ctx, 'solo-plan', 1, brief)
  })

  it('hands the Developer the brief the preview showed for each task of a three-task plan, the task that waited once its dependency merges', async () => {
    const plan = planOf('trio-plan', fx.revision, [{ file: 'a' }, { file: 'b', depends: '1' }, { file: 'c' }])
    expect(await submitPlanDraft(plan, fx.runtimeDir)).toMatchObject({ ok: true, tasks: 3 })
    const { previewBefore } = await checkReviewAndApprove(ctx, 'trio-plan')
    // Before publication, the task that depends on an unmerged task previews in full and says it waits.
    expect(previewBefore?.tasks.map((t) => t.waiting.length > 0)).toEqual([false, true, false])

    const published = await publish(ctx, 'trio-plan')
    expect(published.ok && published.tasks.map((t) => t.issue)).toEqual([101, 102, 103])

    const first = await startAndCompare(ctx, 'trio-plan', 1, previewBefore)
    await previewAfterPublication(ctx, 'trio-plan', 1, first.brief)
    const third = await startAndCompare(ctx, 'trio-plan', 3, previewBefore)
    await previewAfterPublication(ctx, 'trio-plan', 3, third.brief)
    // The task that waits has no brief posted.
    expect(existingBrief(stub, 102)).toBeNull()

    // Once its dependency merges it starts, and freezes the brief it previewed before publication.
    stub.state.merged.add(101)
    const second = await startAndCompare(ctx, 'trio-plan', 2, previewBefore)
    expect(second.brief).toContain('`Depends-on: 1`')
  })

  it('leaves one Issue per task when a publication is interrupted after an Issue is written and before its number is recorded', async () => {
    const plan = planOf('trio-plan', fx.revision, [{ file: 'a' }, { file: 'b', depends: '1' }, { file: 'c' }])
    await submitPlanDraft(plan, fx.runtimeDir)
    await checkReviewAndApprove(ctx, 'trio-plan')

    // The second Issue is made on the forge, then the connection drops before its link comes back.
    stub.state.breakWriteNumber = 2
    const interrupted = await publish(ctx, 'trio-plan')
    expect(interrupted.ok).toBe(false)
    expect(!interrupted.ok && interrupted.findings[0]?.message).toContain('connection lost')
    expect(stub.issues.size).toBe(2)
    expect(readPlanDraft(fx.runtimeDir, 'trio-plan')?.tasks.map((t) => t.issue)).toEqual([101, null, null])

    const again = await publish(ctx, 'trio-plan')
    expect(again.ok).toBe(true)
    const titles = [...stub.issues.values()].map((i) => i.title)
    expect(titles).toHaveLength(3)
    expect(new Set(titles).size).toBe(3)
    expect(readPlanDraft(fx.runtimeDir, 'trio-plan')?.tasks.map((t) => t.issue)).toEqual([101, 102, 103])
    // The Issue written before the interruption was recognised, not written again.
    expect(again.ok && again.tasks.map((t) => [t.task, t.issue, t.alreadyPublished])).toEqual([
      [1, 101, true],
      [2, 102, true],
      [3, 103, false]
    ])
    // Every task carries a current review record, so each can start.
    for (const issue of [101, 102, 103])
      expect(await readReviewRecord(issue, recordReaders(stub))).toEqual({ state: 'current' })
  })

  it('starts an Issue written without a draft only after it is reviewed, approved and published, and never edits it', async () => {
    const written = stub.add({
      title: 'Fix(fixture): The reader of part a is told what it holds',
      // Written before a summary was asked of a new task.
      body: taskBody({ file: 'a', summary: false }),
      labels: []
    })
    const before = issueText(stub, written)

    // Without a record the first frozen brief is refused and nothing is posted.
    await expect(prepareIssueTask({ issue: written }, prepareIssueTaskDeps(stub))).rejects.toThrow(DispatchTaskError)
    await expect(prepareIssueTask({ issue: written }, prepareIssueTaskDeps(stub))).rejects.toThrow(
      /has no review record/
    )
    expect(stub.read(written).comments).toEqual([])

    const tranche = `issue-${written}`
    const drafted = await draftPlanFromIssues({ issue: written }, stub.forge, fx.runtimeDir, () => fx.revision)
    expect(drafted).toMatchObject({ ok: true, tasks: 1 })
    await checkReviewAndApprove(ctx, tranche)
    const published = await publish(ctx, tranche)
    expect(published.ok && published.tasks).toEqual([{ task: 1, issue: written, url: null, alreadyPublished: true }])
    expect(stub.created).toEqual([])

    const started = await prepareIssueTask({ issue: written }, prepareIssueTaskDeps(stub))
    expect(started.version).toBe(1)
    expect(existingBrief(stub, written)?.version).toBe(1)
    // Only comments were added to the Issue: its title, body and labels are what they were.
    expect(issueText(stub, written)).toEqual(before)
  })

  it('does not refuse the superseding brief of a started task for its record, though a task not started is refused', async () => {
    const plan = planOf('pair-plan', fx.revision, [{ file: 'a' }, { file: 'b' }])
    await submitPlanDraft(plan, fx.runtimeDir)
    const { previewBefore } = await checkReviewAndApprove(ctx, 'pair-plan')
    expect((await publish(ctx, 'pair-plan')).ok).toBe(true)
    await startAndCompare(ctx, 'pair-plan', 1, previewBefore)

    // Both Issues are edited after review, so neither has a current record.
    for (const issue of [101, 102]) {
      const live = stub.read(issue)
      live.body = live.body.replace('is told what it holds', 'is told what it holds, and where')
      expect((await readReviewRecord(issue, recordReaders(stub))).state).toBe('stale')
    }

    // The task not started is refused for it, and nothing is posted.
    await expect(prepareTask({ tranche: 'pair-plan', n: 2 }, prepareTaskDeps(stub))).rejects.toThrow(
      /cannot start a new run: the task's review record is stale/
    )
    expect(existingBrief(stub, 102)).toBeNull()

    // The task started is continued: its superseding brief posts as version 2.
    const superseded = await prepareTask(
      { tranche: 'pair-plan', n: 1, supersede: { reason: 'the objective names where the reader is told' } },
      prepareTaskDeps(stub)
    )
    expect(superseded.version).toBe(2)
    expect(existingBrief(stub, 101)?.version).toBe(2)
    expect(existingBrief(stub, 101)?.content).toContain('and where')
  })
})
