import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentEnvAllowlist } from '@harness/kernel/adapters/agents/launch-env'
import { type PlanDraft, draftFingerprint, parsePlanDraft } from '../plan-draft/draft'
import {
  PLAN_REVIEWER_SEAT_DIR,
  PLAN_REVIEW_AGENTS,
  planReviewerSeatDirFor,
  type PlanReviewAgent,
  type RoundFacts,
  type RoundLauncher,
  type RoundSession,
  planReviewFlow,
  planReviewPrompt,
  roundEnvAllowlist,
  runPlanReviewRound
} from './launch'
import { REVIEW_FIXTURES } from './review-fixtures'
import { stageRevision } from './stage'
import {
  MIN_PASSAGE_LENGTH,
  PLAN_REVIEW_QUESTION_NAMES,
  PLAN_REVIEW_QUESTION_VERSION,
  type PlanReview,
  type PlanReviewAnswer,
  type PlanReviewEvidence,
  planReviewJsonSchema
} from './result'

let repo: string
let revision: string
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', repo, ...args], {
    encoding: 'utf8'
  }).trim()

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'plan-review-launch-test-'))
  git('init', '-q')
  writeFileSync(join(repo, 'a.ts'), 'one\ntwo\nthree\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  revision = git('rev-parse', 'HEAD')
})
afterAll(() => rmSync(repo, { recursive: true, force: true }))

const makeDraft = (): PlanDraft => ({
  schemaVersion: 1,
  tranche: 'demo-v1',
  revision,
  reviewQuestionVersion: PLAN_REVIEW_QUESTION_VERSION,
  tasks: [{ number: 1, issue: null, title: 'First', body: 'Boundary one', labels: [] }],
  scope: [{ item: 'A reader sees the plan whole', disposition: { kind: 'delivered', task: 1 } }]
})

/** A valid answer for the draft: every question answered with evidence from the code and the scope. */
function answerFor(draft: PlanDraft, overrides: Partial<PlanReview> = {}): { planReview: PlanReview } {
  const code = {
    kind: 'code' as const,
    path: 'a.ts',
    revision: draft.revision,
    lineStart: 1,
    lineEnd: 2,
    passage: null
  }
  const scope: PlanReviewEvidence = {
    kind: 'scope',
    path: null,
    revision: null,
    lineStart: null,
    lineEnd: null,
    passage: 'A reader sees the plan whole'
  }
  const answers: PlanReviewAnswer[] = draft.tasks.flatMap((t) =>
    ([1, 2, 3, 4, 5] as const).map((question) => ({ question, task: t.number, answer: 'ok', evidence: [code] }))
  )
  answers.push({ question: 6, task: null, answer: 'ok', evidence: [scope] })
  return {
    planReview: {
      schemaVersion: 1,
      draftFingerprint: draftFingerprint(draft),
      questionVersion: draft.reviewQuestionVersion,
      revision: draft.revision,
      summary: 'reviewed',
      answers,
      findings: [],
      confirmations: [],
      ...overrides
    }
  }
}

type Seen = RoundSession & { stagedFiles: string; writable: boolean }

/** A fixture launcher: records what each session was handed and answers with `facts`. */
function fixtureLauncher(facts: (session: RoundSession) => Partial<RoundFacts>) {
  const seen: Seen[] = []
  const launch: RoundLauncher = async (session) => {
    let writable = true
    try {
      writeFileSync(join(session.stagedDir, 'a.ts'), 'edited')
    } catch {
      writable = false
    }
    seen.push({ ...session, stagedFiles: readFileSync(join(session.stagedDir, 'a.ts'), 'utf8'), writable })
    return {
      cancelled: false,
      terminal: 'success',
      errors: [],
      hasResult: true,
      raw: null,
      sessionId: `session-${seen.length}`,
      ...facts(session)
    }
  }
  return { launch, seen }
}

const request = (agent: PlanReviewAgent = 'claude-code', draft = makeDraft()) => ({
  agent,
  draft,
  repoRoot: repo,
  timeoutMs: 1000
})

describe('one review round', () => {
  test('stages the revision read-only, starts one session, returns the answer, removes the scratch folder', async () => {
    writeFileSync(join(repo, 'a.ts'), 'an uncommitted edit\n')
    const draft = makeDraft()
    const { launch, seen } = fixtureLauncher(() => ({ raw: answerFor(draft) }))
    const outcome = await runPlanReviewRound(request('claude-code', draft), launch)
    git('checkout', '--', 'a.ts')
    expect(outcome.kind).toBe('review')
    expect(seen).toHaveLength(1)
    expect(seen[0]?.stagedFiles).toBe('one\ntwo\nthree\n')
    expect(seen[0]?.writable).toBe(false)
    expect(seen[0]?.prompt).toContain(draftFingerprint(draft))
    expect(seen[0]?.prompt).toContain('data you judge')
    expect(existsSync(seen[0]?.scratch ?? '')).toBe(false)
    expect(existsSync(seen[0]?.stagedDir ?? '')).toBe(false)
  })

  test('refuses a resume before staging or starting anything', async () => {
    const { launch, seen } = fixtureLauncher(() => ({}))
    const outcome = await runPlanReviewRound({ ...request(), resume: 'session-1' }, launch)
    expect(outcome).toMatchObject({ kind: 'no_review', reason: 'resumed' })
    expect(seen).toHaveLength(0)
  })

  test('two rounds never share a session or a scratch folder', async () => {
    const draft = makeDraft()
    const { launch, seen } = fixtureLauncher(() => ({ raw: answerFor(draft) }))
    const one = await runPlanReviewRound(request('claude-code', draft), launch)
    const two = await runPlanReviewRound(request('claude-code', draft), launch)
    expect(seen).toHaveLength(2)
    expect(seen[0]?.scratch).not.toBe(seen[1]?.scratch)
    expect(one.kind === 'review' && two.kind === 'review' && one.sessionId !== two.sessionId).toBe(true)
  })

  test("the round's environment allowlist is the shared agent list and holds USER and LOGNAME", () => {
    expect(roundEnvAllowlist()).toEqual(agentEnvAllowlist())
    expect(roundEnvAllowlist()).toContain('USER')
    expect(roundEnvAllowlist()).toContain('LOGNAME')
  })

  test('the flow is one agent step that continues no session', () => {
    expect(planReviewFlow().match(/type: agent/g)).toHaveLength(1)
    expect(planReviewFlow()).not.toContain('resume')
  })

  test('the agent is an input: the same draft and questions go to both vendors and both answers are accepted', async () => {
    const draft = makeDraft()
    const { launch, seen } = fixtureLauncher(() => ({ raw: answerFor(draft) }))
    const outcomes = []
    for (const agent of PLAN_REVIEW_AGENTS) outcomes.push(await runPlanReviewRound(request(agent, draft), launch))
    expect(outcomes.map((o) => o.kind)).toEqual(['review', 'review'])
    expect(seen.map((s) => s.agent)).toEqual([...PLAN_REVIEW_AGENTS])
    expect(seen[0]?.prompt).toBe(seen[1]?.prompt)
    expect(seen[0]?.outputSchema).toEqual(seen[1]?.outputSchema)
  })

  test("the prompt carries the draft as data and the seat's short version", () => {
    const prompt = planReviewPrompt(makeDraft())
    expect(prompt).toContain('## The short version')
    expect(prompt).toContain('"scope"')
    expect(prompt).toContain(`revision: ${revision}`)
  })

  test('the prompt carries the look-and-feel proof rule and the disclaimed test importer rule, and still names version 1 of the questions', () => {
    const prompt = planReviewPrompt(makeDraft())
    expect(prompt).toContain('this is version 1 of the questions')
    expect(prompt).toContain(
      '2. **Proof.** Can the Developer run or observe every verification and stop condition, and would each verification fail if its outcome were missing?'
    )
    expect(prompt).toContain(
      'An objective about how something looks or moves is proven by a `[principal]` Test plan item'
    )
    expect(prompt).toContain('is at most a note, never a blocking finding')
    expect(prompt).toContain(
      'An objective about behaviour still needs a check the Developer can run that would fail if its outcome were missing.'
    )
    expect(prompt).toContain(
      'A test file that imports a pinned file and stays outside the Surface is read before you accept that it stays unchanged.'
    )
    expect(prompt).toContain(
      'When it asserts behaviour the task changes, that is a blocking finding under Facts, naming the test.'
    )
    // The rules sit after the six questions, never between them.
    expect(prompt.indexOf('6. **Coverage**')).toBeLessThan(
      prompt.indexOf('Two rules shape how you judge proof and facts')
    )
  })

  test('a draft that names a head puts the diff from the revision to it in the prompt; one without does not', async () => {
    writeFileSync(join(repo, 'a.ts'), 'one\ntwo\nthree\nfour-from-head\n')
    git('add', '.')
    git('commit', '-q', '-m', 'finished change')
    const head = git('rev-parse', 'HEAD')
    const draft = { ...makeDraft(), head }
    const { launch, seen } = fixtureLauncher(() => ({ raw: answerFor(draft) }))
    await runPlanReviewRound(request('claude-code', draft), launch)
    expect(seen[0]?.prompt).toContain('+four-from-head')
    expect(seen[0]?.prompt).toContain(`git diff ${revision}...${head}`)
    expect(seen[0]?.stagedFiles).toBe('one\ntwo\nthree\n')
    const plain = makeDraft()
    const bare = fixtureLauncher(() => ({ raw: answerFor(plain) }))
    await runPlanReviewRound(request('claude-code', plain), bare.launch)
    expect(bare.seen[0]?.prompt).toBe(planReviewPrompt(plain))
    expect(bare.seen[0]?.prompt).not.toContain('four-from-head')
    git('reset', '-q', '--hard', revision)
  })

  test('a plan cut from a document puts the document in every round as the agreed scope; one without does not', () => {
    const document = 'A reader sees the plan whole.\n```\ncode\n```\nThe plan prints at night.'
    const cut = { ...makeDraft(), scopeDocument: document }
    for (const prompt of [planReviewPrompt(cut), planReviewPrompt(cut, { tasks: [1], openFindings: [] })]) {
      expect(prompt).toContain(`\`\`\`\`text\n${document}\n\`\`\`\``)
      expect(prompt).toContain('the document is its agreed scope')
      expect(prompt).toContain('that `scope` does not hold is a blocking finding under question 6')
    }
    expect(planReviewPrompt(makeDraft())).not.toContain('agreed scope: the `scope` list')
  })

  test('first and later rounds ask for exactly the required answers in the prompt and schema', async () => {
    const draft = makeDraft()
    const taskNumbers = Array.from({ length: 15 }, (_, index) => index + 1)
    draft.tasks = taskNumbers.map((number) => ({
      number,
      issue: null,
      title: `Task ${number}`,
      body: 'Scope',
      labels: []
    }))
    const { launch, seen } = fixtureLauncher(() => ({ hasResult: false }))

    await runPlanReviewRound(request('claude-code', draft), launch)
    await runPlanReviewRound({ ...request('codex', draft), scope: { tasks: [3, 9], openFindings: [] } }, launch)

    const expected = [
      { count: 76, tasks: taskNumbers },
      { count: 11, tasks: [3, 9] }
    ]
    expect(seen).toHaveLength(expected.length)
    for (const [index, { count, tasks }] of expected.entries()) {
      const session = seen[index]
      expect(session?.outputSchema).toMatchObject({
        properties: { planReview: { properties: { answers: { minItems: count, maxItems: count } } } }
      })
      expect(session?.prompt).toContain(`Return exactly ${count} answers in \`planReview.answers\``)
      expect(session?.prompt.split('\n').filter((line) => line.startsWith('- Question '))).toEqual([
        ...tasks.flatMap((task) => [1, 2, 3, 4, 5].map((question) => `- Question ${question}, task ${task}`)),
        '- Question 6, whole plan'
      ])
      expect(session?.prompt).toContain(
        'For questions 1 to 5, always set `task` to the listed task number and never to `null`.'
      )
      expect(session?.prompt).toContain('For question 6, set `task` to `null`')
      expect(session?.prompt).toContain(`Quote at least ${MIN_PASSAGE_LENGTH} characters`)
    }
  })

  test('the answers a first round came back with and was rejected for are held to the rules while written', () => {
    const draft = makeDraft()
    const schema = planReviewJsonSchema() as {
      properties: {
        planReview: {
          properties: Record<string, { items: { properties: { evidence: { minItems?: number } } } }>
        }
      }
    }
    // An answer or a finding with no evidence: the output schema refuses it.
    const { answers, findings } = schema.properties.planReview.properties
    expect(answers?.items.properties.evidence.minItems).toBe(1)
    expect(findings?.items.properties.evidence.minItems).toBe(1)
    // A confirmation on a first round: the prompt says nothing is asked to be confirmed and the list stays empty.
    const first = planReviewPrompt(draft)
    expect(first).toContain('No finding is asked to be confirmed')
    expect(first).toContain('leave `confirmations` as an empty list')
    expect(first).not.toContain('Findings to confirm')
    // A later round keeps listing what it asks to confirm.
    const later = planReviewPrompt(draft, { tasks: [1], openFindings: ['f-1'] }, [
      { id: 'f-1', question: 2, task: 1, resolution: 'fix it' }
    ])
    expect(later).toContain('Findings to confirm')
    expect(later).toContain('f-1')
    expect(later).not.toContain('No finding is asked to be confirmed')
    // A scope passage that summarises the scope: every prompt says it is words copied verbatim from one item.
    for (const prompt of [first, later]) {
      expect(prompt).toContain('words copied verbatim from one single item')
      expect(prompt).toContain('Never a summary, a paraphrase, a count or a list of scope items')
      expect(prompt).toContain('a `path` inside the copy, the captured `revision` above, and a line range')
    }
  })

  test("a later round's prompt and session schema name a confirmed finding by its exact id", async () => {
    type Confirmations = { maxItems?: number; items: { properties: { finding: { enum?: string[] } } } }
    const confirmationsOf = (schema: Record<string, unknown> | undefined) =>
      (schema as { properties: { planReview: { properties: { confirmations: Confirmations } } } }).properties.planReview
        .properties.confirmations
    const draft = makeDraft()
    const brief = [
      { id: 'f-1', question: 2, task: 1, resolution: 'fix it' },
      { id: 'f-2', question: 6, task: null, resolution: 'cover it' }
    ]
    const later = planReviewPrompt(draft, { tasks: [1], openFindings: ['f-1', 'f-2'] }, brief)
    expect(later).toContain(
      "Each confirmation's `finding` field holds the finding's `id` exactly as the list below gives it, and nothing"
    )
    expect(later).toContain('"id": "f-1"')
    expect(later).toContain('"id": "f-2"')
    expect(planReviewPrompt(draft)).not.toContain("Each confirmation's `finding` field")

    const { launch, seen } = fixtureLauncher(() => ({ raw: answerFor(draft) }))
    await runPlanReviewRound(
      { ...request('claude-code', draft), scope: { tasks: [1], openFindings: ['f-1', 'f-2'] }, openFindings: brief },
      launch
    )
    await runPlanReviewRound(request('claude-code', draft), launch)
    await runPlanReviewRound(
      { ...request('codex', draft), scope: { tasks: [1], openFindings: [] }, openFindings: [] },
      launch
    )
    const [asked, first, none] = seen.map((s) => confirmationsOf(s.outputSchema))
    expect(asked?.items.properties.finding.enum).toEqual(['f-1', 'f-2'])
    expect(asked?.maxItems).toBeUndefined()
    for (const empty of [first, none]) {
      expect(empty?.maxItems).toBe(0)
      expect(empty?.items.properties.finding.enum).toBeUndefined()
    }
  })

  test('a later round whose confirmation names an id with other text after it is no review', async () => {
    const draft = makeDraft()
    const evidence = {
      kind: 'code' as const,
      path: 'a.ts',
      revision: draft.revision,
      lineStart: 1,
      lineEnd: 2,
      passage: null
    }
    const { launch } = fixtureLauncher(() => ({
      raw: answerFor(draft, {
        confirmations: [{ finding: 'f-1 — the task names no test', status: 'resolved', evidence: [evidence] }]
      })
    }))
    const outcome = await runPlanReviewRound(
      {
        ...request('claude-code', draft),
        scope: { tasks: [1], openFindings: ['f-1'] },
        openFindings: [{ id: 'f-1', question: 2, task: 1, resolution: 'fix it' }]
      },
      launch
    )
    expect(outcome.kind).toBe('no_review')
    if (outcome.kind === 'no_review') {
      expect(outcome.reason).toBe('incomplete')
      expect(outcome.detail).toContain('is not one this round asked to confirm')
    }
  })

  test('a revision the repository does not hold is not staged', async () => {
    const { launch, seen } = fixtureLauncher(() => ({}))
    const draft = { ...makeDraft(), revision: 'b'.repeat(40) }
    const outcome = await runPlanReviewRound(request('codex', draft), launch)
    expect(outcome).toMatchObject({ kind: 'no_review', reason: 'unstaged' })
    expect(seen).toHaveLength(0)
  })
})

describe('a round with no valid answer is classified and never retried', () => {
  // The draft names the revision the repository is given in `beforeAll`, so the cases are built when a test runs.
  const cases: [string, (draft: PlanDraft) => Partial<RoundFacts>, string][] = [
    ['missing', () => ({ hasResult: false, raw: null }), 'missing'],
    ['malformed', () => ({ raw: { planReview: { nope: true } } }), 'malformed'],
    ['bound to another draft', (draft) => ({ raw: answerFor(draft, { draftFingerprint: 'other' }) }), 'stale'],
    ['bound to another revision', (draft) => ({ raw: answerFor(draft, { revision: 'c'.repeat(40) }) }), 'stale'],
    ['from the wrong role', () => ({ raw: { reviewResult: { status: 'completed' } } }), 'wrong_role'],
    ['cancelled', () => ({ cancelled: true, hasResult: false }), 'cancelled'],
    ['timed out', () => ({ timedOut: true, hasResult: false }), 'timed_out'],
    [
      'out of context',
      () => ({ hasResult: false, terminal: 'error', errors: ['prompt is too long'] }),
      'context_exhausted'
    ],
    [
      'a provider error',
      () => ({ hasResult: false, terminal: 'turn.failed', errors: ['overloaded'] }),
      'provider_error'
    ],
    ['a resumed session', (draft) => ({ resumed: true, raw: answerFor(draft) }), 'resumed'],
    [
      'an answer missing a question',
      (draft) => ({ raw: answerFor(draft, { answers: answerFor(draft).planReview.answers.slice(1) }) }),
      'incomplete'
    ]
  ]
  for (const [name, facts, reason] of cases) {
    test(name, async () => {
      const draft = makeDraft()
      const { launch, seen } = fixtureLauncher(() => facts(draft))
      const outcome = await runPlanReviewRound(request('codex', draft), launch)
      expect(outcome).toMatchObject({ kind: 'no_review', reason })
      expect(seen).toHaveLength(1)
      expect(existsSync(seen[0]?.scratch ?? '')).toBe(false)
    })
  }

  test('a launcher that throws is a provider error and its scratch folder is removed', async () => {
    let scratch = ''
    const launch: RoundLauncher = async (session) => {
      scratch = session.scratch
      throw new Error('spawn failed')
    }
    const outcome = await runPlanReviewRound(request(), launch)
    expect(outcome).toMatchObject({ kind: 'no_review', reason: 'provider_error' })
    expect(existsSync(scratch)).toBe(false)
  })
})

describe('the staged copy', () => {
  test('a revision that is not a full commit id is never handed to git', async () => {
    const { launch, seen } = fixtureLauncher(() => ({}))
    const draft = { ...makeDraft(), revision: '--output=/tmp/x' }
    const outcome = await runPlanReviewRound(request('codex', draft), launch)
    expect(outcome).toMatchObject({ kind: 'no_review', reason: 'unstaged' })
    expect(seen).toHaveLength(0)
  })

  test('a tracked symlink is not a file of the copy', () => {
    symlinkSync('/etc/hosts', join(repo, 'link.ts'))
    git('add', 'link.ts')
    git('commit', '-q', '-m', 'link')
    const staged = stageRevision(repo, git('rev-parse', 'HEAD'))
    try {
      expect(staged.lineCount('a.ts')).toBe(3)
      expect(staged.lineCount('link.ts')).toBeNull()
    } finally {
      staged.remove()
    }
  })

  test("the seat's grants deny writing, commands and network", () => {
    const grants = readFileSync(join(PLAN_REVIEWER_SEAT_DIR, 'grants.yaml'), 'utf8')
    expect(grants).toContain('write_files: deny')
    expect(grants).toContain('run_commands: deny')
    expect(grants).toContain('network: []')
  })
})

describe('the seat folder', () => {
  test('a built layout resolves the seat to the plan-reviewer folder under the package process folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'plan-review-built-root-'))
    try {
      const seat = join(root, 'dist', 'vinaya-strict', 'thinking', 'plan-reviewer')
      mkdirSync(seat, { recursive: true })
      writeFileSync(join(seat, 'doctrine.md'), '# doctrine\n')
      writeFileSync(join(seat, 'grants.yaml'), 'write_files: deny\n')
      const resolved = planReviewerSeatDirFor(root, false)
      expect(resolved).toBe(seat)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a checkout resolves the seat to its own process folder's plan-reviewer folder", () => {
    expect(
      PLAN_REVIEWER_SEAT_DIR.endsWith(join('harness', 'processes', 'vinaya-strict', 'thinking', 'plan-reviewer'))
    ).toBe(true)
    expect(existsSync(join(PLAN_REVIEWER_SEAT_DIR, 'doctrine.md'))).toBe(true)
    expect(planReviewerSeatDirFor()).toBe(PLAN_REVIEWER_SEAT_DIR)
  })
})

describe('the reported-bug review fixtures', () => {
  const revisionOfFixtures = 'd'.repeat(40)
  const expected = [
    ['facts-false-claim', 3],
    ['facts-deferred-without-producer', 3],
    ['proof-undeliverable-objective', 2],
    ['proof-too-broad', 2],
    ['proof-no-measure', 2],
    ['inputs-unnamed-source', 1],
    ['relations-undeclared-reader', 4],
    ['relations-missing-conflict', 4],
    ['intent-prescribes-mechanism', 5],
    ['intent-changes-agreed-scope', 5]
  ] as const

  test('hold one fixture for each reported bug, each marked with its question', () => {
    expect(REVIEW_FIXTURES.map((f) => [f.id, f.question])).toEqual(expected.map(([id, q]) => [id, q]))
  })

  for (const fixture of REVIEW_FIXTURES) {
    test(`${fixture.id} loads as a draft and names the question ${PLAN_REVIEW_QUESTION_NAMES[fixture.question]}`, () => {
      const parsed = parsePlanDraft(fixture.draft(revisionOfFixtures))
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) return
      expect(parsed.draft.tasks.map((t) => t.number)).toContain(fixture.task)
      expect(fixture.bug.length).toBeGreaterThan(0)
    })
  }
})

describe('a round at a usage limit', () => {
  test('a usage limit is its own reason for no review, with the agent and the reset', async () => {
    const { launch } = fixtureLauncher(() => ({
      cancelled: true,
      hasResult: false,
      errors: ['exited with 1'],
      usageLimit: { agent: 'codex', message: 'You hit your usage limit.', resetAtMs: 1_900_000_000_000 }
    }))
    const outcome = await runPlanReviewRound(request('codex'), launch)
    expect(outcome).toMatchObject({
      kind: 'no_review',
      reason: 'usage_limit',
      usageLimit: { agent: 'codex', resetAtMs: 1_900_000_000_000 }
    })
  })
})
