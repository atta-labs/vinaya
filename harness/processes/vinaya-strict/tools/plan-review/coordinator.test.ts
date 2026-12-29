import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  DEFAULT_REVIEW_AGENT,
  DEFAULT_REVIEW_ROUND_LIMIT,
  resolveReviewAgent,
  resolveReviewRoundLimit
} from '../../integration/config/vinaya-config-section'
import type { DraftCheckReport } from '../plan-draft/check'
import { draftFingerprint, type PlanDraft } from '../plan-draft/draft'
import { readPlanDraft, writePlanDraft } from '../plan-draft/store'
import {
  approvePlanReview,
  type CoordinatorDeps,
  decidePlanReview,
  laterRoundScope,
  planReviewStatus,
  readReviewState,
  recordDraftCheck,
  resolveReviewerAgent,
  reviewStatePath,
  startPlanReview
} from './coordinator'
import type { RoundLauncher, RoundSession } from './launch'
import { PLAN_REVIEW_QUESTION_VERSION, type PlanReview } from './result'

let repo: string
let revision: string
let runtimeDir: string

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', repo, ...args], {
    encoding: 'utf8'
  }).trim()

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'plan-coordinator-repo-'))
  git('init', '-q')
  writeFileSync(join(repo, 'a.ts'), 'one\ntwo\nthree\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  revision = git('rev-parse', 'HEAD')
})
afterAll(() => rmSync(repo, { recursive: true, force: true }))

beforeEach(() => {
  runtimeDir = mkdtempSync(join(tmpdir(), 'plan-coordinator-run-'))
})

const rationale = (edges: string) => `Boundary text.\n\n**Dependency rationale** — ${edges}\n\n**Next** — x`

const makeDraft = (over: { task1?: string } = {}): PlanDraft => ({
  schemaVersion: 1,
  tranche: 'demo-v1',
  revision,
  reviewQuestionVersion: PLAN_REVIEW_QUESTION_VERSION,
  tasks: [
    {
      number: 1,
      issue: null,
      title: 'First',
      body: over.task1 ?? rationale('`Depends-on: —` `Conflicts-with: —`'),
      labels: []
    },
    { number: 2, issue: null, title: 'Second', body: rationale('`Depends-on: 1` `Conflicts-with: —`'), labels: [] },
    { number: 3, issue: null, title: 'Third', body: rationale('`Depends-on: —` `Conflicts-with: —`'), labels: [] }
  ],
  scope: [
    { item: 'A reader sees the first part', disposition: { kind: 'delivered', task: 1 } },
    { item: 'A reader sees the second part', disposition: { kind: 'delivered', task: 2 } },
    { item: 'A reader sees the third part', disposition: { kind: 'delivered', task: 3 } }
  ]
})

const code = (): PlanReview['answers'][number]['evidence'][number] => ({
  kind: 'code',
  path: 'a.ts',
  revision,
  lineStart: 1,
  lineEnd: 2,
  passage: null
})
const scopeEvidence = (): PlanReview['answers'][number]['evidence'][number] => ({
  kind: 'scope',
  path: null,
  revision: null,
  lineStart: null,
  lineEnd: null,
  passage: 'A reader sees the first part'
})

type Plan = {
  tasks?: number[]
  findings?: PlanReview['findings']
  confirmations?: { finding: string; status: 'resolved' | 'open' }[]
}

const blocking = (task: number, question: 1 | 2 | 3 | 4 | 5 = 1): PlanReview['findings'][number] => ({
  question,
  task,
  kind: 'blocking',
  evidence: [code()],
  resolution: `Fix task ${task}.`,
  needsPerson: false
})

/** What the fixture seat answers, the answer built for whatever the draft and the plan's scope say. */
function answerFor(draft: PlanDraft, plan: Plan): { planReview: PlanReview } {
  const tasks = plan.tasks ?? draft.tasks.map((t) => t.number)
  const answers: PlanReview['answers'] = tasks.flatMap((task) =>
    ([1, 2, 3, 4, 5] as const).map((question) => ({ question, task, answer: 'ok', evidence: [code()] }))
  )
  answers.push({ question: 6, task: null, answer: 'ok', evidence: [scopeEvidence()] })
  return {
    planReview: {
      schemaVersion: 1,
      draftFingerprint: draftFingerprint(draft),
      questionVersion: draft.reviewQuestionVersion,
      revision: draft.revision,
      summary: 'reviewed',
      answers,
      findings: plan.findings ?? [],
      confirmations: (plan.confirmations ?? []).map((c) => ({ ...c, evidence: [code()] }))
    }
  }
}

function harness(over: Partial<CoordinatorDeps> = {}) {
  const sessions: RoundSession[] = []
  let plan: Plan = {}
  const launch: RoundLauncher = async (session) => {
    sessions.push(session)
    const draft = readPlanDraft(runtimeDir, 'demo-v1') as PlanDraft
    return {
      cancelled: false,
      terminal: null,
      errors: [],
      hasResult: true,
      raw: answerFor(draft, plan),
      sessionId: `s${sessions.length}`
    }
  }
  const checked = async (d: PlanDraft): Promise<DraftCheckReport> => ({
    fingerprint: draftFingerprint(d),
    tasks: [],
    cross: [],
    coverage: [],
    blocking: false
  })
  // A new session: the dependencies are built afresh each time, and nothing but the stored files is shared.
  const deps = (): CoordinatorDeps => ({
    runtimeDir,
    readDraft: (tranche) => readPlanDraft(runtimeDir, tranche),
    check: checked,
    repoRoot: repo,
    roundLimit: 2,
    agent: 'codex',
    timeoutMs: 5000,
    launch,
    ...over
  })
  return {
    sessions,
    deps,
    answer: (next: Plan) => {
      plan = next
    },
    start: () => startPlanReview(deps(), 'demo-v1'),
    status: () => planReviewStatus(deps(), 'demo-v1')
  }
}

const statusOf = (h: ReturnType<typeof harness>) => {
  const outcome = h.status()
  if (!outcome.ok) throw new Error('expected a status')
  return outcome.status
}

describe('starting a round', () => {
  test('serializes the final review state read and write with Principal approval', async () => {
    const draft = makeDraft()
    writePlanDraft(runtimeDir, draft)
    const h = harness()
    expect((await h.start()).ok).toBe(true)
    const input = { tranche: draft.tranche, fingerprint: draftFingerprint(draft) }
    const approve = () => approvePlanReview(h.deps(), input)
    h.answer({ tasks: [] })
    const launch = h.deps().launch as RoundLauncher
    let reads = 0
    const next = harness({
      launch: async (session) => {
        // Approval can proceed while the reviewer is running.
        expect(approve().ok).toBe(true)
        return launch(session)
      },
      readDraft: (tranche) => {
        if (++reads === 2) {
          // A contender in the final read/write window must retry.
          expect(approve()).toMatchObject({
            ok: false,
            findings: [{ recovery: 'Retry approval once the active operation ends.' }]
          })
        }
        return readPlanDraft(runtimeDir, tranche)
      }
    })
    const result = await next.start()
    expect(result.ok, JSON.stringify(result)).toBe(true)
    expect(reads).toBe(2)
    expect(statusOf(next)).toMatchObject({ roundsSpent: 2, principalApproved: true })
    expect(approve().ok).toBe(true)
  })

  test('is refused when no draft is stored', async () => {
    const h = harness()
    const outcome = await h.start()
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toBe('no_draft')
    expect(h.sessions).toHaveLength(0)
  })

  test('is refused on a draft whose check has a blocking finding, and starts no session', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness({
      check: async (d) => ({ fingerprint: draftFingerprint(d), tasks: [], cross: [], coverage: [], blocking: true })
    })
    const outcome = await h.start()
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toBe('unchecked')
    expect(h.sessions).toHaveLength(0)
    expect(statusOf(h).roundsSpent).toBe(0)
  })

  test('is refused when the check was made on another fingerprint', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness({
      check: async () => ({ fingerprint: 'sha256:other', tasks: [], cross: [], coverage: [], blocking: false })
    })
    const outcome = await h.start()
    expect(outcome.ok).toBe(false)
    expect(h.sessions).toHaveLength(0)
  })

  test('runs one round, derives the verdict and stores the findings with ids', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ findings: [blocking(3), { ...blocking(1), kind: 'note' }] })
    const outcome = await h.start()
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.round).toBe(1)
    expect(outcome.verdict).toBe('not_approved')
    expect(outcome.agent).toBe('codex')
    expect(outcome.findings.map((f) => [f.id, f.state])).toEqual([
      ['r1-f1', 'open'],
      ['r1-f2', 'note']
    ])
    expect(h.sessions).toHaveLength(1)
  })

  test('a round whose answer is not a review is refused and not counted', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ tasks: [1, 2] })
    const outcome = await h.start()
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toBe('no_review')
    expect(statusOf(h).roundsSpent).toBe(0)
  })

  test('the refusal of a lost review carries its reason in a field, and spends no round', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ tasks: [1, 2] })
    const outcome = await h.start()
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.findings[0]?.lostReview).toBe('incomplete')
    expect(statusOf(h).roundsSpent).toBe(0)
  })

  test('a round at a usage limit is refused with the agent and the reset, and stores no round', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness({
      launch: async () => ({
        cancelled: false,
        terminal: 'turn.failed',
        errors: [],
        hasResult: false,
        raw: null,
        sessionId: null,
        usageLimit: { agent: 'codex', message: 'You hit your usage limit.', resetAtMs: 1_900_000_000_000 }
      })
    })
    const outcome = await h.start()
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toBe('no_review')
    expect(outcome.findings[0]?.usageLimit).toEqual({ agent: 'codex', resetAtMs: 1_900_000_000_000 })
    expect(statusOf(h).roundsSpent).toBe(0)
  })

  test('a draft that changed while the round ran gets no stored result', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    const inner = h.deps().launch as RoundLauncher
    const h2 = harness({
      launch: async (session) => {
        const facts = await inner(session)
        writePlanDraft(runtimeDir, makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` changed') }))
        return facts
      }
    })
    const outcome = await h2.start()
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toBe('draft_changed')
    expect(statusOf(h2).roundsSpent).toBe(0)
  })
})

describe('stored state', () => {
  test('a new session reads the stored result and findings back', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const first = harness()
    first.answer({ findings: [blocking(3)] })
    await first.start()
    const second = harness() // a new chat: nothing shared but the files
    const status = statusOf(second)
    expect(status.roundsSpent).toBe(1)
    expect(status.lastVerdict).toBe('not_approved')
    expect(status.openFindings.map((f) => f.id)).toEqual(['r1-f1'])
    const state = readReviewState(runtimeDir, 'demo-v1')
    expect(state.rounds[0]?.fingerprint).toBe(draftFingerprint(makeDraft()))
    expect(state.rounds[0]?.review.answers.length).toBeGreaterThan(0)
  })

  test('a stored file that is not valid state is an error, never an empty state', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await h.start()
    writeFileSync(reviewStatePath(runtimeDir, 'demo-v1'), '{"rounds": "gone"}')
    expect(() => readReviewState(runtimeDir, 'demo-v1')).toThrow()
  })
})

describe("the Principal's approval of a vibe draft", () => {
  const vibeDraft = (over: Partial<PlanDraft> = {}): PlanDraft => {
    const base = makeDraft()
    return {
      ...base,
      tasks: [{ ...(base.tasks[0] as PlanDraft['tasks'][number]), labels: ['vinaya/vibe'] }],
      scope: [{ item: 'A reader sees the first part', disposition: { kind: 'delivered', task: 1 } }],
      singleIssue: true,
      head: revision,
      ...over
    }
  }
  const input = (draft: PlanDraft) => ({ tranche: 'demo-v1', fingerprint: draftFingerprint(draft) })

  test('is recorded with no round once the whole-draft check passed at the current fingerprint', () => {
    const draft = vibeDraft()
    writePlanDraft(runtimeDir, draft)
    recordDraftCheck(runtimeDir, 'demo-v1', draftFingerprint(draft))
    const outcome = approvePlanReview(harness().deps(), input(draft))
    expect(outcome.ok).toBe(true)
    const state = readReviewState(runtimeDir, 'demo-v1')
    expect(state.rounds).toEqual([])
    expect(state.approvals).toEqual([{ fingerprint: draftFingerprint(draft), afterRounds: 0 }])
    expect(statusOf(harness()).principalApproved).toBe(true)
  })

  test('is refused when the check passed at an earlier fingerprint only', () => {
    const draft = vibeDraft()
    writePlanDraft(runtimeDir, draft)
    recordDraftCheck(runtimeDir, 'demo-v1', 'sha256:earlier')
    const outcome = approvePlanReview(harness().deps(), input(draft))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.findings[0]?.message).toContain('not checked as a whole')
    expect(readReviewState(runtimeDir, 'demo-v1').approvals).toEqual([])
  })

  test('a draft without a head, the label or the single-Issue marker still needs an approving round', () => {
    const labeled = vibeDraft()
    const { head: _head, ...noHead } = labeled
    const { singleIssue: _marker, ...noMarker } = labeled
    const noLabel = { ...labeled, tasks: [{ ...(labeled.tasks[0] as PlanDraft['tasks'][number]), labels: [] }] }
    for (const draft of [noHead, noMarker, noLabel] as PlanDraft[]) {
      writePlanDraft(runtimeDir, draft)
      recordDraftCheck(runtimeDir, 'demo-v1', draftFingerprint(draft))
      const outcome = approvePlanReview(harness().deps(), input(draft))
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) expect(outcome.findings[0]?.message).toContain('did not approve')
    }
  })
})

describe("the Principal's approval", () => {
  const input = (fingerprint: string) => ({ tranche: 'demo-v1', fingerprint })

  test('is recorded for the current fingerprint of a draft the latest round approved', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await h.start()
    const fingerprint = draftFingerprint(makeDraft())
    expect(statusOf(h).principalApproved).toBe(false)
    const outcome = approvePlanReview(h.deps(), input(fingerprint))
    expect(outcome.ok).toBe(true)
    expect(statusOf(harness()).principalApproved).toBe(true)
    expect(readReviewState(runtimeDir, 'demo-v1').approvals).toEqual([{ fingerprint, afterRounds: 1 }])
    // A second approval of the same fingerprint stores nothing more.
    approvePlanReview(h.deps(), input(fingerprint))
    expect(readReviewState(runtimeDir, 'demo-v1').approvals).toHaveLength(1)
  })

  test('is refused with no draft, another fingerprint, or a round that did not approve', async () => {
    const none = approvePlanReview(harness().deps(), input('sha256:x'))
    expect(none.ok).toBe(false)
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    const unreviewed = approvePlanReview(h.deps(), input(draftFingerprint(makeDraft())))
    expect(unreviewed.ok).toBe(false)
    if (!unreviewed.ok) expect(unreviewed.findings[0]?.message).toContain('did not approve')
    h.answer({ findings: [blocking(3)] })
    await h.start()
    expect(approvePlanReview(h.deps(), input(draftFingerprint(makeDraft()))).ok).toBe(false)
    const other = approvePlanReview(h.deps(), input('sha256:other'))
    expect(other.ok).toBe(false)
    if (!other.ok) expect(other.findings[0]?.message).toContain('the stored draft is')
    expect(readReviewState(runtimeDir, 'demo-v1').approvals).toEqual([])
  })

  test('given for an earlier fingerprint is reported as not applying to the changed draft', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await h.start()
    approvePlanReview(h.deps(), input(draftFingerprint(makeDraft())))
    writePlanDraft(runtimeDir, makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') }))
    const status = statusOf(h)
    // A prose edit carries the review's approval, never the Principal's.
    expect(status.approved).toBe(true)
    expect(status.principalApproved).toBe(false)
    expect(status.principalApprovalStale).toBe(true)
  })

  test('a state file stored before approvals existed still reads, with none given', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    await harness().start()
    const file = reviewStatePath(runtimeDir, 'demo-v1')
    const old = JSON.parse(readFileSync(file, 'utf8'))
    old.approvals = undefined
    writeFileSync(file, JSON.stringify(old))
    expect(readReviewState(runtimeDir, 'demo-v1').approvals).toEqual([])
  })
})

describe('a changed draft', () => {
  test('an earlier approval does not apply to it, a round is needed again, and the count stays', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await h.start()
    expect(statusOf(h).approved).toBe(true)
    writePlanDraft(
      runtimeDir,
      makeDraft({ task1: `${rationale('`Depends-on: —` `Conflicts-with: —`')}\n\n## Stop conditions\n\n- revised` })
    )
    const status = statusOf(h)
    expect(status.approved).toBe(false)
    expect(status.stale).toBe(true)
    expect(status.roundsSpent).toBe(1)
    expect(status.approvedTasks).toEqual([2, 3])
  })

  test('recording the Issue a task was published as keeps the approval and every task approved', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await h.start()
    const before = statusOf(h)
    const published = makeDraft()
    published.tasks[0]!.issue = 41
    published.tasks[1]!.issue = 42
    writePlanDraft(runtimeDir, published)
    const after = statusOf(h)
    expect(after.approved).toBe(true)
    expect(after.stale).toBe(false)
    expect(after.fingerprint).toBe(before.fingerprint)
    expect(after.approvedTasks).toEqual([1, 2, 3])
    expect(after.nextScope?.changed).toEqual([])
  })

  test('a draft submitted again unchanged keeps its approval', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await h.start()
    writePlanDraft(runtimeDir, makeDraft())
    expect(statusOf(h).approved).toBe(true)
  })
})

describe('a later round', () => {
  test('judges exactly the open findings, the changed tasks and their relatives in both directions', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ findings: [blocking(3)] })
    await h.start()
    // task 1 changes; task 2 depends on it (a relative); task 3 is untouched but carries the open finding
    const revised = makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') })
    writePlanDraft(runtimeDir, revised)
    const scope = laterRoundScope(revised, readReviewState(runtimeDir, 'demo-v1'))
    expect(scope.tasks).toEqual([1, 2])
    expect(scope.changed).toEqual([1])
    expect(scope.openFindings).toEqual(['r1-f1'])

    h.answer({ tasks: [1, 2], confirmations: [{ finding: 'r1-f1', status: 'resolved' }] })
    const outcome = await h.start()
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.round).toBe(2)
    expect(outcome.resolved.map((f) => f.id)).toEqual(['r1-f1'])
    expect(outcome.verdict).toBe('approved')
    const prompt = h.sessions[1]?.prompt ?? ''
    expect(prompt).toContain('This is a later round')
    expect(prompt).toContain('r1-f1')
    expect(statusOf(h).approvedTasks).toEqual([1, 2, 3])
  })

  test('a relative is found from the other side: a changed dependency pulls in its dependents, a changed dependent its dependencies', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await h.start()
    const revised = makeDraft()
    revised.tasks[1] = { ...revised.tasks[1]!, body: `${revised.tasks[1]!.body} revised` }
    expect(laterRoundScope(revised, readReviewState(runtimeDir, 'demo-v1')).tasks).toEqual([1, 2])
  })

  describe('after a change only inside a task’s Documentation section', () => {
    const withDocumentation = (source: string, edgeNote = '') =>
      `${rationale(`\`Depends-on: —\` \`Conflicts-with: —\`${edgeNote}`)}\n\n## Documentation\n\n- \`${source}\` — what it governs (O1)\n`

    test('judges that task alone, its relatives keep their approval, and the round counts', async () => {
      writePlanDraft(runtimeDir, makeDraft({ task1: withDocumentation('a/old.md') }))
      const h = harness()
      await h.start()
      const corrected = makeDraft({ task1: withDocumentation('a/new.md') })
      writePlanDraft(runtimeDir, corrected)
      const scope = laterRoundScope(corrected, readReviewState(runtimeDir, 'demo-v1'))
      expect(scope.tasks).toEqual([1])
      expect(scope.changed).toEqual([1])
      // The section is no part the review judges, so the approval carries without a round; a round run anyway judges that task alone.
      expect(statusOf(h).approved).toBe(true)
      expect(statusOf(h).approvedTasks).toEqual([1, 2, 3])

      h.answer({ tasks: [1] })
      const outcome = await h.start()
      expect(outcome.ok && outcome.verdict).toBe('approved')
      expect(h.sessions[1]?.prompt ?? '').toContain('This is a later round')
      expect(statusOf(h).approvedTasks).toEqual([1, 2, 3])
      expect(statusOf(h).roundsSpent).toBe(2)
    })

    test('any other change still brings in its relatives', async () => {
      writePlanDraft(runtimeDir, makeDraft({ task1: withDocumentation('a/old.md') }))
      const h = harness()
      await h.start()
      const both = makeDraft({ task1: withDocumentation('a/new.md', ' revised') })
      expect(laterRoundScope(both, readReviewState(runtimeDir, 'demo-v1')).tasks).toEqual([1, 2])
      const retitled = makeDraft({ task1: withDocumentation('a/old.md') })
      retitled.tasks[0] = { ...retitled.tasks[0]!, title: 'First, retitled' }
      expect(laterRoundScope(retitled, readReviewState(runtimeDir, 'demo-v1')).tasks).toEqual([1, 2])
    })

    test('a last round stored before rounds carried the fingerprint outside the section brings in the relatives', async () => {
      writePlanDraft(runtimeDir, makeDraft({ task1: withDocumentation('a/old.md') }))
      const h = harness()
      await h.start()
      const file = reviewStatePath(runtimeDir, 'demo-v1')
      const stored = JSON.parse(readFileSync(file, 'utf8'))
      for (const round of stored.rounds) delete round.taskHashesOutsideDocumentation
      writeFileSync(file, JSON.stringify(stored))
      const corrected = makeDraft({ task1: withDocumentation('a/new.md') })
      expect(laterRoundScope(corrected, readReviewState(runtimeDir, 'demo-v1')).tasks).toEqual([1, 2])
    })
  })

  test('an answer outside the scope, or missing a confirmation, is not a review', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ findings: [blocking(3)] })
    await h.start()
    writePlanDraft(runtimeDir, makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') }))

    h.answer({ tasks: [1, 2, 3], confirmations: [{ finding: 'r1-f1', status: 'resolved' }] })
    const wide = await h.start()
    expect(wide.ok).toBe(false)
    if (!wide.ok) expect(wide.findings[0]?.message).toContain('not in this round')

    h.answer({ tasks: [1, 2] })
    const unconfirmed = await h.start()
    expect(unconfirmed.ok).toBe(false)
    if (!unconfirmed.ok) expect(unconfirmed.findings[0]?.message).toContain('is not confirmed')
    expect(statusOf(h).roundsSpent).toBe(1)
  })

  test('a finding confirmed still open stays open, and only a valid confirmation resolves one', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ findings: [blocking(3)] })
    await h.start()
    h.answer({ tasks: [], confirmations: [{ finding: 'r1-f1', status: 'open' }] })
    const outcome = await h.start()
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.verdict).toBe('not_approved')
    expect(outcome.openFindings.map((f) => f.id)).toEqual(['r1-f1'])
    expect(statusOf(h).approvedTasks).toEqual([1, 2])
  })

  test('a note never blocks and is not asked to be confirmed', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ findings: [{ ...blocking(1), kind: 'note' }] })
    const outcome = await h.start()
    expect(outcome.ok && outcome.verdict).toBe('approved')
    expect(statusOf(h).notes.map((f) => f.id)).toEqual(['r1-f1'])
    expect(statusOf(h).nextScope?.openFindings).toEqual([])
  })
})

describe('the round limit', () => {
  async function spendStuck(h: ReturnType<typeof harness>) {
    h.answer({ findings: [blocking(3)] })
    await h.start()
    h.answer({ tasks: [], confirmations: [{ finding: 'r1-f1', status: 'open' }] })
    await h.start()
    await h.start()
  }

  test('refuses a fourth round and shows the open findings', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await spendStuck(h)
    const status = statusOf(h)
    expect(status.limitReached).toBe(true)
    expect(status.openFindings.map((f) => f.id)).toEqual(['r1-f1'])
    const sessions = h.sessions.length
    const fourth = await h.start()
    expect(fourth.ok).toBe(false)
    if (!fourth.ok) {
      expect(fourth.reason).toBe('limit')
      expect(fourth.findings.map((f) => f.message).join('\n')).toContain('r1-f1')
    }
    expect(h.sessions).toHaveLength(sessions)
  })

  test('is not reset by a revision, a resubmission or a new chat', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    await spendStuck(harness())
    writePlanDraft(runtimeDir, makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') }))
    const fresh = harness()
    const outcome = await fresh.start()
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toBe('limit')
    expect(statusOf(fresh).roundsSpent).toBe(3)
  })

  test('is a setting', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness({ roundLimit: 3 })
    await spendStuck(h)
    h.answer({ tasks: [], confirmations: [{ finding: 'r1-f1', status: 'open' }] })
    const fourth = await h.start()
    expect(fourth.ok).toBe(true)
  })

  test('a decision is refused before the limit, for another fingerprint, and records no caller', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ findings: [blocking(3)] })
    await h.start()
    const fingerprint = draftFingerprint(makeDraft())
    const early = decidePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint, choice: 'allow_one_more' })
    expect(early.ok).toBe(false)
    if (!early.ok) expect(early.findings[0]?.message).toContain('not reached')

    h.answer({ tasks: [], confirmations: [{ finding: 'r1-f1', status: 'open' }] })
    await h.start()
    await h.start()
    const wrong = decidePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint: 'sha256:other', choice: 'stop' })
    expect(wrong.ok).toBe(false)
    const given = decidePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint, choice: 'allow_one_more' })
    expect(given.ok).toBe(true)
    if (given.ok) expect(Object.keys(given.decision).sort()).toEqual(['afterRounds', 'choice', 'fingerprint'])
  })

  test('one more round is allowed for that fingerprint only, and then review stops again', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await spendStuck(h)
    const fingerprint = draftFingerprint(makeDraft())
    decidePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint, choice: 'allow_one_more' })
    expect(statusOf(h).limitReached).toBe(false)
    h.answer({ tasks: [], confirmations: [{ finding: 'r1-f1', status: 'open' }] })
    expect((await h.start()).ok).toBe(true)
    const fifth = await h.start()
    expect(fifth.ok).toBe(false)
    if (!fifth.ok) expect(fifth.reason).toBe('limit')
  })

  test('an allowance given for one fingerprint does not carry to a revised draft', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await spendStuck(h)
    decidePlanReview(h.deps(), {
      tranche: 'demo-v1',
      fingerprint: draftFingerprint(makeDraft()),
      choice: 'allow_one_more'
    })
    writePlanDraft(runtimeDir, makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') }))
    const outcome = await h.start()
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toBe('limit')
  })

  describe('one decision allows exactly one round after the rounds spent', () => {
    const still = { tasks: [], confirmations: [{ finding: 'r1-f1', status: 'open' as const }] }
    const allow = (h: ReturnType<typeof harness>, fingerprint: string) =>
      decidePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint, choice: 'allow_one_more' })

    async function spendFive(h: ReturnType<typeof harness>) {
      await spendStuck(h)
      const fingerprint = draftFingerprint(makeDraft())
      for (let i = 0; i < 2; i++) {
        allow(h, fingerprint)
        h.answer(still)
        await h.start()
      }
      expect(statusOf(h).roundsSpent).toBe(5)
      expect(statusOf(h).limitReached).toBe(true)
    }

    test('5 spent with a limit of 2 allows 6 after one decision, and the next round runs', async () => {
      writePlanDraft(runtimeDir, makeDraft())
      const h = harness()
      await spendFive(h)
      allow(h, draftFingerprint(makeDraft()))
      expect(statusOf(h).roundsAllowed).toBe(6)
      h.answer(still)
      expect((await h.start()).ok).toBe(true)
      expect(statusOf(h).limitReached).toBe(true)
    })

    test('an edited fingerprint at 5 spent reports the limit reached and allows 6 after one decision', async () => {
      writePlanDraft(runtimeDir, makeDraft())
      const h = harness()
      await spendFive(h)
      writePlanDraft(runtimeDir, makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') }))
      const edited = statusOf(h)
      expect(edited.roundsSpent).toBe(5)
      expect(edited.roundsAllowed).toBe(5)
      expect(edited.limitReached).toBe(true)
      expect(allow(h, edited.fingerprint).ok).toBe(true)
      expect(statusOf(h).roundsAllowed).toBe(6)
      expect(statusOf(h).limitReached).toBe(false)
    })

    test('a second decision at the same rounds spent is refused and does not stack', async () => {
      writePlanDraft(runtimeDir, makeDraft())
      const h = harness()
      await spendStuck(h)
      const fingerprint = draftFingerprint(makeDraft())
      expect(allow(h, fingerprint).ok).toBe(true)
      expect(allow(h, fingerprint).ok).toBe(false)
      expect(statusOf(h).roundsAllowed).toBe(4)
    })

    test('a decision for an earlier fingerprint allows nothing for the current one', async () => {
      writePlanDraft(runtimeDir, makeDraft())
      const h = harness()
      await spendFive(h)
      const earlier = draftFingerprint(makeDraft())
      allow(h, earlier)
      writePlanDraft(runtimeDir, makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') }))
      const status = statusOf(h)
      expect(status.roundsAllowed).toBe(5)
      expect(status.limitReached).toBe(true)
    })
  })

  test('stopping the plan refuses every round for that fingerprint', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await spendStuck(h)
    const fingerprint = draftFingerprint(makeDraft())
    expect(decidePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint, choice: 'stop' }).ok).toBe(true)
    const outcome = await h.start()
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toBe('stopped')
    expect(decidePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint, choice: 'allow_one_more' }).ok).toBe(false)
  })
})

describe('review stops when it makes no progress', () => {
  type Harness = ReturnType<typeof harness>

  const open = () => readReviewState(runtimeDir, 'demo-v1').findings.filter((f) => f.state === 'open')

  /** Runs one round that resolves `resolve` of the open findings and makes `add` blocking ones, and notes. */
  async function round(h: Harness, { resolve = 0, add = 0, notes = 0 } = {}) {
    const state = readReviewState(runtimeDir, 'demo-v1')
    const draft = readPlanDraft(runtimeDir, 'demo-v1') as PlanDraft
    h.answer({
      ...(state.rounds.length === 0 ? {} : { tasks: [...laterRoundScope(draft, state).tasks] }),
      findings: [
        ...Array.from({ length: add }, () => blocking(3)),
        ...Array.from({ length: notes }, () => ({ ...blocking(3), kind: 'note' as const }))
      ],
      confirmations: open().map((f, i) => ({ finding: f.id, status: i < resolve ? 'resolved' : 'open' }))
    })
    const outcome = await h.start()
    if (!outcome.ok) throw new Error(outcome.findings.map((f) => f.message).join('\n'))
  }

  /** Runs rounds that leave these counts of blocking findings open, each with a note. */
  async function runCounts(h: Harness, counts: number[]) {
    for (const count of counts) {
      const before = open().length
      await round(h, { resolve: Math.max(0, before - count), add: Math.max(0, count - before), notes: 1 })
      expect(open()).toHaveLength(count)
    }
  }

  const refusedByLimit = async (h: Harness) => {
    const sessions = h.sessions.length
    const outcome = await h.start()
    if (outcome.ok) throw new Error('expected a refusal')
    expect(outcome.reason).toBe('limit')
    expect(h.sessions).toHaveLength(sessions)
    return outcome
  }

  const revised = (note: string) => makeDraft({ task1: rationale(`\`Depends-on: —\` \`Conflicts-with: —\` ${note}`) })

  const startOver = () => {
    rmSync(runtimeDir, { recursive: true, force: true })
    writePlanDraft(runtimeDir, makeDraft())
  }

  test('review goes on while it makes progress', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const long = harness()
    await runCounts(long, [5, 4, 4, 3, 2, 1, 0])
    expect(long.sessions).toHaveLength(7)
    expect(statusOf(long).approved).toBe(true)
    expect(statusOf(long).decisions).toEqual([])

    startOver()
    const stuck = harness()
    await runCounts(stuck, [5, 4, 4, 5])
    await refusedByLimit(stuck)

    startOver()
    const strict = harness({ roundLimit: 1 })
    await runCounts(strict, [2, 2])
    await refusedByLimit(strict)
  })

  test('solved and new findings in equal number are no progress', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await round(h, { add: 3 })
    await round(h, { resolve: 2, add: 2 })
    expect(statusOf(h).limitReached).toBe(false)
    await round(h, { resolve: 2, add: 2 })
    await refusedByLimit(h)
  })

  test('an approval starts the count again', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await runCounts(h, [1, 0])
    writePlanDraft(runtimeDir, revised('again'))
    await runCounts(h, [1, 1, 1])
    await refusedByLimit(h)

    startOver()
    const corrected = harness()
    await runCounts(corrected, [0])
    for (let i = 0; i < 4; i++) {
      writePlanDraft(runtimeDir, revised(`correction ${i}`))
      await runCounts(corrected, [0])
    }
    expect(statusOf(corrected).roundsSpent).toBe(5)
    expect(statusOf(corrected).limitReached).toBe(false)
  })

  test('a decision after no progress allows one round, and progress in it goes on', async () => {
    const allow = (h: Harness) =>
      decidePlanReview(h.deps(), {
        tranche: 'demo-v1',
        fingerprint: draftFingerprint(makeDraft()),
        choice: 'allow_one_more'
      })

    writePlanDraft(runtimeDir, makeDraft())
    const better = harness()
    await runCounts(better, [2, 2, 2])
    expect(allow(better).ok).toBe(true)
    await runCounts(better, [1])
    expect(statusOf(better).limitReached).toBe(false)
    await runCounts(better, [1])

    startOver()
    const same = harness()
    await runCounts(same, [2, 2, 2])
    expect(allow(same).ok).toBe(true)
    await runCounts(same, [2])
    await refusedByLimit(same)
  })

  test('the refusal names the rounds without progress, and the status agrees', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    const allowance = () => {
      const { roundsSpent, roundsAllowed, limitReached } = statusOf(h)
      return [roundsSpent, roundsAllowed, limitReached]
    }
    expect(allowance()).toEqual([0, 3, false])
    await runCounts(h, [2])
    expect(allowance()).toEqual([1, 3, false])
    await runCounts(h, [2])
    expect(allowance()).toEqual([2, 3, false])
    await runCounts(h, [2])
    expect(allowance()).toEqual([3, 3, true])
    const messages = (await refusedByLimit(h)).findings.map((f) => f.message)
    expect(messages[0]).toContain('rounds in a row without progress: 2')
    expect(messages[0]).toContain('lowest count of open blocking findings reached: 2')
    for (const finding of open()) expect(messages.join('\n')).toContain(`open: ${finding.id} `)

    startOver()
    await runCounts(h, [0])
    expect(allowance()).toEqual([1, 4, false])
  })

  test('a review state stored before this change is read as it is', () => {
    // Written by hand in the stored shape: an approving round, then two that did not approve.
    writePlanDraft(runtimeDir, makeDraft())
    const storedRound = (round: number, verdict: 'approved' | 'not_approved') => ({
      round,
      fingerprint: 'sha256:earlier',
      agent: 'codex',
      scope: null,
      review: answerFor(makeDraft(), {}).planReview,
      verdict,
      approvedTasks: [],
      taskHashes: {}
    })
    const finding = {
      id: 'r2-f1',
      round: 2,
      question: 1,
      task: 3,
      state: 'open',
      resolution: 'Fix task 3.',
      needsPerson: false,
      evidence: [],
      resolvedInRound: null
    }
    const text = JSON.stringify({
      schemaVersion: 1,
      tranche: 'demo-v1',
      rounds: [storedRound(1, 'approved'), storedRound(2, 'not_approved'), storedRound(3, 'not_approved')],
      findings: [finding],
      decisions: []
    })
    const file = reviewStatePath(runtimeDir, 'demo-v1')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    const status = statusOf(harness())
    expect([status.roundsSpent, status.roundsAllowed, status.limitReached]).toEqual([3, 4, false])
    expect(readFileSync(file, 'utf8')).toBe(text)
  })
})

describe('an edit after an approving round', () => {
  const fence = '```'
  /** A task body with every section the review judges, each part replaceable. */
  const fullBody = (over: Partial<Record<string, string>> = {}): string =>
    [
      '## Objectives',
      '',
      over.objectives ?? 'O1. A reader sees the first part on the page.',
      '',
      '## Premises',
      '',
      over.premises ?? '- `a.ts` contains `one`',
      '',
      '## Surface',
      '',
      over.surface ?? 'in: src',
      'out: docs',
      '',
      '## Test plan',
      '',
      fence,
      over.testPlan ?? 'bun test src/a.test.ts → the page renders (O1)',
      fence,
      '',
      '## Stop conditions',
      '',
      over.stop ?? '- The page cannot render.',
      '',
      '## Documentation',
      '',
      over.documentation ?? '- `a.ts` — what the page reads (O1)',
      '',
      '## Rationale',
      '',
      `**Boundary** — ${over.prose ?? 'Change the page.'} Pinned files: \`${over.pinned ?? 'src/a.ts'}\`. Out: ${over.out ?? 'the `docs/b.md` guide'}.`,
      '',
      `**Dependency rationale** — ${over.edges ?? '`Depends-on: —` `Conflicts-with: —`'}`,
      '',
      `**Parts** — ${over.parts ?? 'Part 1 (O1): write it.'}`
    ].join('\n')

  const fullDraft = (task1: Partial<Record<string, string>> = {}): PlanDraft => {
    const d = makeDraft()
    d.tasks[0] = { ...d.tasks[0]!, body: fullBody(task1) }
    d.tasks[1] = { ...d.tasks[1]!, body: fullBody({ edges: '`Depends-on: 1` `Conflicts-with: —`' }) }
    d.tasks[2] = { ...d.tasks[2]!, body: fullBody() }
    return d
  }

  const conflicts = (list: string) => `\`Depends-on: —\` \`Conflicts-with: ${list}\``

  const approvedAt = async (draft: PlanDraft) => {
    writePlanDraft(runtimeDir, draft)
    const h = harness()
    await h.start()
    expect(statusOf(h).approved).toBe(true)
    return h
  }

  test('outside the judged parts keeps the draft approved with every task, and the Principal approves the new fingerprint', async () => {
    const h = await approvedAt(fullDraft())
    const edited = fullDraft({
      prose: 'Change the page, as the reader asked.',
      parts: 'Part 1 (O1): write the page.',
      documentation: '- `a.ts` — what the page reads and shows (O1)'
    })
    edited.tasks[2] = { ...edited.tasks[2]!, title: 'Third, renamed' }
    writePlanDraft(runtimeDir, edited)
    const status = statusOf(h)
    expect(status.fingerprint).not.toBe(draftFingerprint(fullDraft()))
    expect(status.approved).toBe(true)
    expect(status.stale).toBe(false)
    expect(status.approvedTasks).toEqual([1, 2, 3])
    expect(status.roundsSpent).toBe(1)
    expect(status.principalApproved).toBe(false)
    const approval = approvePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint: status.fingerprint })
    expect(approval.ok).toBe(true)
    expect(statusOf(h).principalApproved).toBe(true)
  })

  test('an objective whose spacing an editor changed is no change to the judged parts', async () => {
    const h = await approvedAt(fullDraft())
    writePlanDraft(runtimeDir, fullDraft({ objectives: 'O1.   A reader sees the first   part on the page.  ' }))
    expect(statusOf(h).approved).toBe(true)
  })

  const judgedEdits: Array<[string, (d: PlanDraft) => PlanDraft]> = [
    ['an objective', () => fullDraft({ objectives: 'O1. A reader sees the whole page.' })],
    ['a premise', () => fullDraft({ premises: '- `a.ts` contains `two`' })],
    ['the Surface', () => fullDraft({ surface: 'in: src, lib' })],
    ['a Test plan line', () => fullDraft({ testPlan: 'bun test  src/a.test.ts → the page renders (O1)' })],
    ['a stop condition', () => fullDraft({ stop: '- The page cannot load.' })],
    ['an edge', () => fullDraft({ edges: '`Depends-on: 3` `Conflicts-with: —`' })],
    ['a dependency and a conflict edge', () => fullDraft({ edges: '`Depends-on: 3` `Conflicts-with: #41`' })],
    ['the Surface and a conflict edge', () => fullDraft({ surface: 'in: src, lib', edges: conflicts('#41') })],
    ['the revision and a conflict edge', () => ({ ...fullDraft({ edges: conflicts('3') }), revision: 'f'.repeat(40) })],
    ['a pinned file', () => fullDraft({ pinned: 'src/b.ts' })],
    ["the Boundary's Out: clause", () => fullDraft({ out: 'the `docs/c.md` guide' })],
    [
      'a label',
      (d) => {
        d.tasks[0] = { ...d.tasks[0]!, labels: ['vinaya/type:feat'] }
        return d
      }
    ],
    [
      'the scope',
      (d) => ({
        ...d,
        scope: d.scope.map((s, i) => (i === 0 ? { ...s, item: 'A reader sees the first part first' } : s))
      })
    ],
    ['the revision', (d) => ({ ...d, revision: 'f'.repeat(40) })],
    ['the document it was cut from', (d) => ({ ...d, scopeDocument: 'A reader sees the first part.' })],
    ['the head', (d) => ({ ...d, head: 'e'.repeat(40) })],
    ['the question version', (d) => ({ ...d, reviewQuestionVersion: `${d.reviewQuestionVersion}-next` })],
    [
      'a task number',
      (d) => ({
        ...d,
        tasks: d.tasks.map((t) => (t.number === 3 ? { ...t, number: 4 } : t)),
        scope: d.scope.map((s) =>
          s.disposition.kind === 'delivered' && s.disposition.task === 3
            ? { ...s, disposition: { kind: 'delivered' as const, task: 4 } }
            : s
        )
      })
    ]
  ]

  for (const [part, edit] of judgedEdits) {
    test(`to ${part} leaves the draft unapproved until a new round`, async () => {
      const h = await approvedAt(fullDraft())
      writePlanDraft(runtimeDir, edit(fullDraft()))
      const status = statusOf(h)
      expect(status.approved).toBe(false)
      expect(status.stale).toBe(true)
      const refused = approvePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint: status.fingerprint })
      expect(refused.ok).toBe(false)
    })
  }

  test('an edit to one task keeps the approval of every task whose judged parts are unchanged', async () => {
    const h = await approvedAt(fullDraft())
    const edited = fullDraft({ objectives: 'O1. A reader sees the whole page.' })
    edited.tasks[2] = { ...edited.tasks[2]!, body: fullBody({ prose: 'Change the third page.' }) }
    writePlanDraft(runtimeDir, edited)
    expect(statusOf(h).approvedTasks).toEqual([2, 3])
  })

  const edgeEdits: Array<[string, string, string]> = [
    ['an added edge to an Issue', '—', '#41'],
    ['an added edge to a task of the draft', '—', '3'],
    ['a removed edge to an Issue', '#41', '—'],
    ['a removed edge to a task of the draft', '3', '—'],
    ['a changed edge', '#41', '#42']
  ]

  for (const [what, from, to] of edgeEdits) {
    test(`only conflict edges changed: ${what} leaves the draft approved, with no round spent`, async () => {
      const before = fullDraft({ edges: conflicts(from) })
      const h = await approvedAt(before)
      expect(approvePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint: draftFingerprint(before) }).ok).toBe(true)
      writePlanDraft(runtimeDir, fullDraft({ edges: conflicts(to) }))
      const status = statusOf(h)
      expect(status.fingerprint).not.toBe(draftFingerprint(before))
      expect(status.approved).toBe(true)
      expect(status.stale).toBe(false)
      expect(status.approvedTasks).toEqual([1, 2, 3])
      expect(status.roundsSpent).toBe(1)
      expect(status.principalApproved).toBe(false)
      expect(status.principalApprovalStale).toBe(true)
      expect(h.sessions).toHaveLength(1)
    })
  }

  test('a round stored before conflict edges were left out keeps its approval as before, and loses it after an edge changed', async () => {
    const h = await approvedAt(fullDraft())
    const file = reviewStatePath(runtimeDir, 'demo-v1')
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    for (const r of stored.rounds) {
      delete r.judgedHashOutsideConflicts
      delete r.judgedTaskHashesOutsideConflicts
    }
    writeFileSync(file, JSON.stringify(stored))
    writePlanDraft(runtimeDir, fullDraft({ prose: 'Change the page, as the reader asked.' }))
    expect(statusOf(h).approved).toBe(true)
    expect(statusOf(h).approvedTasks).toEqual([1, 2, 3])
    writePlanDraft(runtimeDir, fullDraft({ edges: conflicts('#41') }))
    const status = statusOf(h)
    expect(status.approved).toBe(false)
    expect(status.stale).toBe(true)
    expect(status.approvedTasks).toEqual([2, 3])
  })

  test('a round stored before rounds carried the judged parts carries no approval to a changed fingerprint', async () => {
    const h = await approvedAt(fullDraft())
    const file = reviewStatePath(runtimeDir, 'demo-v1')
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    for (const r of stored.rounds) {
      delete r.judgedHash
      delete r.judgedTaskHashes
      delete r.judgedHashOutsideConflicts
      delete r.judgedTaskHashesOutsideConflicts
    }
    writeFileSync(file, JSON.stringify(stored))
    writePlanDraft(runtimeDir, fullDraft({ prose: 'Change the page, as the reader asked.' }))
    const status = statusOf(h)
    expect(status.approved).toBe(false)
    expect(status.stale).toBe(true)
    expect(status.approvedTasks).toEqual([2, 3])
    // The same legacy round still approves its exact fingerprint.
    writePlanDraft(runtimeDir, fullDraft())
    expect(statusOf(h).approved).toBe(true)
  })
})

describe('after a blocked round', () => {
  const body = (parts: string): string => `## Rationale\n\n**Parts** — ${parts}`
  const partsDraft = (parts: string): PlanDraft => {
    const d = makeDraft()
    d.tasks[0] = { ...d.tasks[0]!, body: body(parts) }
    return d
  }

  test('an edit outside the judged parts makes the verdict stale and lets the next round start', async () => {
    writePlanDraft(runtimeDir, partsDraft('Part 1: write it.'))
    const h = harness()
    h.answer({ findings: [blocking(3)] })
    await h.start()
    expect(statusOf(h).stale).toBe(false)
    writePlanDraft(runtimeDir, partsDraft('Part 1: write it again.'))
    expect(statusOf(h).stale).toBe(true)
    expect(statusOf(h).approved).toBe(false)
    expect(statusOf(h).roundsSpent).toBe(1)
  })

  test('the marker is stored and reported, and a stored round without it still reads', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ findings: [{ ...blocking(3), needsPerson: true }, blocking(1)] })
    await h.start()
    expect(statusOf(h).openFindings.map((f) => f.needsPerson)).toEqual([true, undefined])
    const file = reviewStatePath(runtimeDir, 'demo-v1')
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    for (const r of stored.rounds) for (const f of r.review.findings) delete f.needsPerson
    for (const f of stored.findings) delete f.needsPerson
    writeFileSync(file, JSON.stringify(stored))
    expect(statusOf(h).roundsSpent).toBe(1)
    expect(statusOf(h).openFindings).toHaveLength(2)
  })
})

describe('which agent reviews', () => {
  test('the same agent by default, the other vendor when the setting says different', () => {
    expect(resolveReviewerAgent('same', 'claude-code')).toBe('claude-code')
    expect(resolveReviewerAgent('same', 'codex')).toBe('codex')
    expect(resolveReviewerAgent('different', 'claude-code')).toBe('codex')
    expect(resolveReviewerAgent('different', 'codex')).toBe('claude-code')
  })

  test('the settings default to two rounds and the same agent', () => {
    expect(resolveReviewRoundLimit(null)).toBe(DEFAULT_REVIEW_ROUND_LIMIT)
    expect(DEFAULT_REVIEW_ROUND_LIMIT).toBe(2)
    expect(resolveReviewAgent(null)).toBe(DEFAULT_REVIEW_AGENT)
    expect(resolveReviewRoundLimit({ planning: { reviewRoundLimit: 4 } } as never)).toBe(4)
    expect(resolveReviewAgent({ planning: { reviewAgent: 'different' } } as never)).toBe('different')
  })
})

describe('the approval the configuration gives', () => {
  const approve = (h: ReturnType<typeof harness>, fingerprint: string, by?: 'configuration') =>
    approvePlanReview(h.deps(), { tranche: 'demo-v1', fingerprint, ...(by === undefined ? {} : { by }) })
  const reviewed = async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    await h.start()
    return { h, fingerprint: draftFingerprint(makeDraft()) }
  }
  const stored = () => readReviewState(runtimeDir, 'demo-v1').approvals

  test('is stored with the round it rests on, and counts as the configuration’s, never the Principal’s', async () => {
    const { h, fingerprint } = await reviewed()
    expect(approve(h, fingerprint, 'configuration').ok).toBe(true)
    approve(h, fingerprint, 'configuration')
    expect(stored()).toEqual([{ fingerprint, afterRounds: 1, by: 'configuration', round: 1 }])
    expect(statusOf(h)).toMatchObject({
      configurationApproved: true,
      configurationRound: 1,
      principalApproved: false,
      principalApprovalStale: false
    })
  })

  test('is refused when the newest round judged another fingerprint, although its approval still holds', async () => {
    const { h } = await reviewed()
    const edited = makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') })
    writePlanDraft(runtimeDir, edited)
    expect(statusOf(h).approved).toBe(true)
    const outcome = approve(h, draftFingerprint(edited), 'configuration')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.findings[0]?.message).toContain('did not itself judge')
    expect(stored()).toEqual([])
  })

  test('stops counting once a later round judged another text, although the draft is set back', async () => {
    const { h, fingerprint } = await reviewed()
    approve(h, fingerprint, 'configuration')
    writePlanDraft(runtimeDir, makeDraft({ task1: rationale('`Depends-on: —` `Conflicts-with: —` revised') }))
    // The later round judges the edited task and the one that depends on it.
    h.answer({ tasks: [1, 2] })
    expect((await h.start()).ok).toBe(true)
    writePlanDraft(runtimeDir, makeDraft())
    expect(statusOf(h)).toMatchObject({ approved: true, configurationApproved: false, configurationRound: null })
    expect(approve(h, fingerprint, 'configuration').ok).toBe(false)
  })

  test('is refused after a round that did not approve', async () => {
    writePlanDraft(runtimeDir, makeDraft())
    const h = harness()
    h.answer({ findings: [blocking(3)] })
    await h.start()
    expect(approve(h, draftFingerprint(makeDraft()), 'configuration').ok).toBe(false)
    expect(stored()).toEqual([])
  })

  test('is refused for a vibe draft, which no round judges', () => {
    const base = makeDraft()
    const vibe: PlanDraft = {
      ...base,
      tasks: [{ ...(base.tasks[0] as PlanDraft['tasks'][number]), labels: ['vinaya/vibe'] }],
      scope: [{ item: 'A reader sees the first part', disposition: { kind: 'delivered', task: 1 } }],
      singleIssue: true,
      head: revision
    }
    writePlanDraft(runtimeDir, vibe)
    recordDraftCheck(runtimeDir, 'demo-v1', draftFingerprint(vibe))
    const outcome = approve(harness(), draftFingerprint(vibe), 'configuration')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.findings[0]?.message).toContain('vibe draft')
    expect(stored()).toEqual([])
  })

  test('is followed by the Principal’s own approval when the Principal approves the same fingerprint', async () => {
    const { h, fingerprint } = await reviewed()
    approve(h, fingerprint, 'configuration')
    const outcome = approve(h, fingerprint)
    expect(outcome.ok && outcome.approval.by).toBeUndefined()
    expect(stored()).toHaveLength(2)
    expect(statusOf(h)).toMatchObject({ principalApproved: true, configurationApproved: true })
  })

  test('is not added when the Principal’s approval is already there, which is returned as it is', async () => {
    const { h, fingerprint } = await reviewed()
    approve(h, fingerprint)
    const outcome = approve(h, fingerprint, 'configuration')
    expect(outcome.ok && outcome.approval).toEqual({ fingerprint, afterRounds: 1 })
    expect(stored()).toEqual([{ fingerprint, afterRounds: 1 }])
    expect(statusOf(h).configurationApproved).toBe(false)
  })

  test('is absent from a state file with an old approval, which reads as the Principal’s', async () => {
    const { h, fingerprint } = await reviewed()
    const file = reviewStatePath(runtimeDir, 'demo-v1')
    const old = JSON.parse(readFileSync(file, 'utf8'))
    old.approvals = [{ fingerprint, afterRounds: 1 }]
    writeFileSync(file, JSON.stringify(old))
    expect(statusOf(h)).toMatchObject({ principalApproved: true, configurationApproved: false })
  })
})
