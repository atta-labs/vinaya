import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { initialLoopState } from '@harness/workflow/tools/dev-review-policy/types'
import type { TaskInput } from '@harness/workflow/executing/actions'
import { recordOutput } from '@harness/workflow/executing/actions'
import { retryForgeRead } from '@harness/workflow/bin/run-engine'
import { readRequiredCiLive } from './ci-recovery'
import { buildPriorRoundFindingsText, readPreReviewTests } from '../driver/reviewer-dispatch'
import { newestApprovedPair, runLocalChecks } from './v2-actions'
import type { RoundTestsResult } from './v2-actions'
import {
  AGENTS,
  confident,
  PR,
  review,
  records,
  TASK,
  runV2,
  type Scenario,
  type World,
  setUpWorld,
  tearDownWorld
} from './v2-world'

// Version 2 of the developer-review Flow, end to end on the shared world:
// the round's selected tests, the strict required-CI read, re-entry on a published head, and the pause causes.

beforeAll(setUpWorld)
afterAll(tearDownWorld)

type Role = 'developer' | 'code-reviewer' | 'security-reviewer'

// A published pull request whose CI turned red once every run on its head completed, re-entered by a fresh run: the
// reconcile step records the failing checks, and the Developer's first turn answers them before any check or reviewer.
const ciRedReentry = (extra: Scenario = {}): Scenario => ({
  attachAtRound: 1,
  setUp: (world) => void world.commit(true),
  settledCi: 'red',
  failingRuns: [
    { name: 'evidence-fresh', id: 601 },
    { name: 'test-cli (1)', id: 602 }
  ],
  jobExcerpts: { 601: 'Evidence is stale for the head', 602: '(fail) watch > reads red' },
  ...extra
})

const carries = (observed: Awaited<ReturnType<typeof runV2>>) =>
  records(observed, 'prove-conflict-repair')
    .filter((record) => record.carry !== undefined)
    .map((record) => record.carry.kind as string)

// Opted in: the ready push keeps its cheap gates and defers the selected tests to required current-head CI; the
// driver runs the approved explicit Test Plan commands on the published head; the run completes only on its own
// head's successful required CI.
const READY_CI = { mode: 'ci' as const, workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }

const PLAN_BODY = [
  `Closes #${TASK}`,
  '',
  '## Test plan',
  '',
  '```',
  'bun test ./a.test.ts → passes',
  'cd apps/cli && bun test --timeout=30000 tests/a.test.ts → 0 fail',
  'bunx turbo run typecheck --filter=@x/y → exits 0',
  '```',
  ''
].join('\n')

const pendingRead = { state: 'pending' as const, detail: 'run 1 attempt 1 is in_progress' }

const codeRed = {
  state: 'red' as const,
  runId: 1,
  runUrl: 'https://github.com/o/r/actions/runs/1',
  failures: [{ job: 'Test (apps/cli, shard 2)', jobId: 11, url: null, step: 'Test shard 2', kind: 'code' as const }]
}

describe('the round runs its selected tests beside both reviewers', () => {
  const red = (head: string, test = '/repo/a.test.ts'): RoundTestsResult => ({
    head,
    outcome: 'failed',
    firstFailure: { test, location: `${test}:12`, excerpt: 'error: expected 1 to be 2\n  at a.test.ts:12' },
    wallMs: 5
  })
  const result = (head: string, outcome: RoundTestsResult['outcome'], detail?: string): RoundTestsResult => ({
    head,
    outcome,
    wallMs: 1,
    ...(detail ? { detail } : {})
  })

  test('a red head ends changes_requested though both reviewers approved, naming the test; the next head is judged', async () => {
    const observed = await runV2('claude', {
      roundTests: (call, head) => (call === 1 ? red(head) : result(head, 'passed'))
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(observed.spawns['code-reviewer']).toBe(2)
    expect(observed.world.roundTestRuns).toHaveLength(2)
    expect(new Set(observed.world.roundTestRuns).size).toBe(2)
    // Nothing was published for the red head, and the ready push ran once, on the approved one.
    expect(observed.published).toHaveLength(1)
    expect(observed.world.readyRuns).toHaveLength(1)
    const [first] = observed.rawEvents.filter((event) => event.event === 'round_ended')
    expect(first?.outcome).toBe('changes_requested')
    // The Developer is told the test, its file:line, the finding id and the failure lines.
    const prompt = observed.prompts.developer[1] ?? ''
    expect(prompt).toContain('/repo/a.test.ts:12')
    expect(prompt).toContain('T1')
    expect(prompt).toContain('error: expected 1 to be 2')
    // The step ran with the reviewers and before the join.
    const order = observed.steps.map((step) => step.node)
    expect(order.indexOf('run-round-tests')).toBeLessThan(order.indexOf('validate-reviewer-outputs'))
    // The held verdict text is the reviewers' own, never annotated.
    expect(JSON.stringify(observed.published)).not.toContain('expected 1 to be 2')
  })

  test('a red head leaves the verdicts record as the reviewers returned it, and the log line names the failure', async () => {
    const observed = await runV2('claude', {
      roundTests: (call, head) => (call === 1 ? red(head) : result(head, 'passed'))
    })
    const [read] = observed.rawEvents.filter((event) => event.event === 'verdicts_read')
    expect(read?.all_approve).toBe(true)
    expect(read?.blockers).toBe(0)
    expect(read?.findings).toEqual([])
    expect(read?.reviewers).toEqual([
      { role: 'code-reviewer', outcome: 'approve', blockers: 0 },
      { role: 'security', outcome: 'approve', blockers: 0 }
    ])
    const [ended] = observed.rawEvents.filter((event) => event.event === 'round_ended')
    expect(ended?.outcome).toBe('changes_requested')
    expect(observed.published).toHaveLength(1)
    expect(observed.prompts.developer[1] ?? '').toContain('T1')
    const line = observed.world.evidenceLogs.find((entry) => entry.startsWith('round tests: failed'))
    expect(line).toContain('/repo/a.test.ts at /repo/a.test.ts:12: error: expected 1 to be 2')
  })

  test('a failure with no test name gives its error line in the log line and the finding, not the placeholder', async () => {
    const unnamed = (head: string): RoundTestsResult => ({
      head,
      outcome: 'failed',
      firstFailure: {
        test: '(unnamed)',
        location: 'tests/x.test.ts:55',
        excerpt: '55 |   renameSync(a, b)\n       ^\nerror: ENOENT: no such file\n(fail) (unnamed) [4ms]'
      },
      wallMs: 5
    })
    const observed = await runV2('claude', {
      roundTests: (call, head) => (call === 1 ? unnamed(head) : result(head, 'passed'))
    })
    const line = observed.world.evidenceLogs.find((entry) => entry.startsWith('round tests: failed')) ?? ''
    expect(line).toContain('tests/x.test.ts:55: error: ENOENT: no such file')
    expect(line).not.toContain('unnamed')
    const prompt = observed.prompts.developer[1] ?? ''
    expect(prompt).toContain('error: ENOENT: no such file')
    expect(prompt).toContain('a test with no name at `tests/x.test.ts:55`')
    expect(prompt).not.toContain('`(unnamed)`')
  })

  test('a red head with several failing files tells the Developer every one in its prompt', async () => {
    const several = (head: string): RoundTestsResult => ({
      ...red(head),
      otherFailures: [
        { test: 'b.test.ts', location: 'src/b.ts:7', excerpt: 'error: expected b to hold' },
        { test: 'c.test.ts', location: 'src/c.ts:9', excerpt: 'error: expected c to hold' }
      ]
    })
    const observed = await runV2('claude', {
      roundTests: (call, head) => (call === 1 ? several(head) : result(head, 'passed'))
    })
    expect(observed.outcome).toBe('completed')
    const prompt = observed.prompts.developer[1] ?? ''
    expect(prompt).toContain('/repo/a.test.ts:12')
    expect(prompt).toContain('`b.test.ts`')
    expect(prompt).toContain('`c.test.ts`')
    expect(prompt).toContain('fix every one in this turn')
    expect(prompt).toContain('src/b.ts:7')
    expect(prompt).toContain('expected b to hold')
    expect(prompt).toContain('expected c to hold')
  })

  test('the handoff list carries the test finding beside the reviewers', async () => {
    const observed = await runV2('claude', {
      roundTests: (call, head) => (call === 1 ? red(head) : result(head, 'passed')),
      reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
    })
    expect(observed.outcome).toBe('completed')
    const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
    const ids = (JSON.parse(handoff?.stdout ?? '[]') as Array<{ id: string }>).map((finding) => finding.id)
    expect(ids).toContain('R1-CR-T1')
    expect(ids).toContain('R1-CR-1')
  })

  for (const outcome of ['passed', 'none'] as const) {
    test(`${outcome} is assessed as before`, async () => {
      const observed = await runV2('claude', { roundTests: (_call, head) => result(head, outcome) })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.world.roundTestRuns).toHaveLength(1)
    })
  }

  for (const outcome of ['timed_out', 'unavailable'] as const) {
    test(`${outcome} is logged with its reason and the round proceeds`, async () => {
      const observed = await runV2('claude', {
        roundTests: (_call, head) => result(head, outcome, 'the host lock stayed held')
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(
        observed.world.evidenceLogs.some((line) => line.includes(outcome) && line.includes('the host lock stayed held'))
      ).toBe(true)
    })
  }

  test('the same test red after two fix attempts pauses as a repeated finding', async () => {
    const observed = await runV2('claude', { roundTests: (_call, head) => red(head) })
    expect(observed.outcome).toBe('pause:repeat_finding')
    // The first turn and two fix attempts: the finding stood in three reviewed rounds.
    expect(observed.spawns.developer).toBe(3)
  })

  describe('a failing file that fails at the base commit too', () => {
    const BASE = 'b'.repeat(40)
    const shared = (head: string): RoundTestsResult => ({
      ...red(head),
      firstFailure: {
        ...(red(head).firstFailure as NonNullable<RoundTestsResult['firstFailure']>),
        atBase: { outcome: 'failed' }
      },
      baseCommit: BASE
    })

    test('a round whose only failing file is pre-existing is assessed as passed, adds no T1 and never repeats', async () => {
      // Red at the base on every round: were it a finding, the second round would pause as a repeated one.
      const observed = await runV2('claude', { roundTests: (_call, head) => shared(head) })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      const [ended] = observed.rawEvents.filter((event) => event.event === 'round_ended')
      expect(ended?.outcome).not.toBe('changes_requested')
      const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
      expect(handoff?.stdout ?? '').not.toContain('T1')
      const [record] = records(observed, 'run-round-tests')
      expect(record?.result.outcome).toBe('failed')
      expect(record?.result.baseCommit).toBe(BASE)
      expect(record?.result.firstFailure?.atBase).toEqual({ outcome: 'failed' })
      // The driver log names the pre-existing file and the base commit it was checked at.
      const line = observed.world.evidenceLogs.find((entry) => entry.startsWith('round tests: failed')) ?? ''
      expect(line).toContain(`pre-existing, failing at the base ${BASE.slice(0, 12)} too: /repo/a.test.ts`)
      expect(line).toContain('the round is assessed as passed')
    })

    test('a mixed round blocks on the new failing file only', async () => {
      const mixed = (head: string): RoundTestsResult => ({
        ...shared(head),
        otherFailures: [
          {
            test: 'b.test.ts',
            location: 'src/b.ts:7',
            excerpt: 'error: expected b to hold',
            atBase: { outcome: 'passed' }
          }
        ]
      })
      const observed = await runV2('claude', {
        roundTests: (call, head) => (call === 1 ? mixed(head) : shared(head))
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      const [first] = observed.rawEvents.filter((event) => event.event === 'round_ended')
      expect(first?.outcome).toBe('changes_requested')
      const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
      const findings = JSON.parse(handoff?.stdout ?? '[]') as Array<{ id: string }>
      const t1 = findings.filter((finding) => finding.id.endsWith('-T1'))
      expect(t1).toHaveLength(1)
      // The finding is the new file's; the pre-existing one is named apart as not to fix.
      expect(JSON.stringify(t1[0])).toContain('src/b.ts:7')
      const prompt = observed.prompts.developer[1] ?? ''
      expect(prompt).toContain("The round's selected tests failed on the head both reviewers judged: `b.test.ts`")
      expect(prompt).toContain('- `/repo/a.test.ts` at `/repo/a.test.ts:12`')
      expect(prompt).toContain('Do not try to fix them in this task.')
    })

    test('a failing file whose base run gave no verdict stays a blocking failure', async () => {
      const unknown = (head: string): RoundTestsResult => ({
        ...red(head),
        firstFailure: {
          ...(red(head).firstFailure as NonNullable<RoundTestsResult['firstFailure']>),
          atBase: { outcome: 'none', detail: "timed out at the round's limit" }
        },
        baseCommit: BASE
      })
      const observed = await runV2('claude', { roundTests: (_call, head) => unknown(head) })
      expect(observed.outcome).toBe('pause:repeat_finding')
    })

    const withRerun = (head: string, rerun: object, names: string[] = ['case one']): RoundTestsResult => ({
      ...red(head),
      firstFailure: {
        ...(red(head).firstFailure as NonNullable<RoundTestsResult['firstFailure']>),
        names,
        ...rerun
      },
      baseCommit: BASE
    })
    const green = { outcome: 'passed' as const }
    const fiveGreen = { attempts: Array.from({ length: 5 }, () => green) }
    const slowRerun = {
      changed: false,
      atHead: { attempts: fiveGreen.attempts.slice(0, 3), timedOut: true },
      atBase: green
    }

    test('tests-first checks run again on a head previously cleared by the time limit exception', async () => {
      const observed = await runV2('claude', {
        roundTestsSetting: () => 'change',
        setUp: (world) => {
          world.briefNote = '\n**Surface in:** `sample.ts`\n'
        },
        roundTests: (_call, head) => withRerun(head, slowRerun)
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.roundTestRuns).toHaveLength(1)
      expect(
        observed.world.evidenceLogs.some((line) => line.includes('using the result recorded before the reviewers'))
      ).toBe(true)
      const [record] = records(observed, 'run-round-tests')
      expect(record?.result.outcome).toBe('failed')
      const task = {
        worktreePath: observed.world.worktree,
        runtimeDir: observed.world.runtimeDir,
        branch: 'task/issue-7',
        issueNumber: TASK,
        reviewRound: () => 2,
        bound: { protectedChangeRefusal: async () => null },
        frozenBrief: () => '**Surface in:** `sample.ts`\n',
        v2: {
          roundTestsSetting: () => 'change',
          runLocalChecks: () => ({ passed: true, output: 'checks green' }),
          runRoundTests: ({ head }: { head: string }) => red(head)
        }
      } as unknown as TaskInput
      const next = await runLocalChecks(task, { results: {} } as never)
      expect(next.exitCode).toBe(1)
      expect(next.stdout).toContain(
        "The round's small selection of tests ran before any reviewer started, and it is red."
      )
    })

    test('a slow file that passed alone leaves the round approved and the round tests line counts the isolated passes', async () => {
      const observed = await runV2('claude', {
        roundTests: (_call, head) => withRerun(head, slowRerun)
      })
      expect(observed.outcome).toBe('completed')
      const [ended] = observed.rawEvents.filter((event) => event.event === 'round_ended')
      expect(ended?.outcome).toBe('green')
      expect(observed.spawns.developer).toBe(1)
      const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
      expect(handoff?.stdout ?? '').not.toContain('T1')
      const [record] = records(observed, 'run-round-tests')
      expect(record?.result.outcome).toBe('failed')
      expect(record?.result.firstFailure?.atHead).toEqual(slowRerun.atHead)
      const line = observed.world.evidenceLogs.find((entry) => entry.startsWith('round tests: failed')) ?? ''
      expect(line).toContain(`flaky, passing 3 isolated attempts at the head and at the base ${BASE.slice(0, 12)}`)
      expect(line).not.toContain('5 isolated attempts')
    })

    test('a reviewer-only revision still names a cleared slow file and its passes', async () => {
      const observed = await runV2('claude', {
        roundTests: (call, head) => (call === 1 ? withRerun(head, slowRerun) : result(head, 'passed')),
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('completed')
      const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
      expect(handoff?.stdout).toContain('R1-CR-1')
      expect(handoff?.stdout).not.toContain('-T1')
      expect(observed.prompts.developer[1]).toContain(
        '`/repo/a.test.ts` at `/repo/a.test.ts:12`: passed 3 isolated attempts'
      )
    })

    test('a shortened tests-first handoff keeps cleared pass counts and real omissions separate', async () => {
      const root = 'packages/shared-prefix'
      const leaf = 'shared-subdirectory/nested-directory/same-long-filename.test.ts'
      const slow = `${root}/three-passes/${leaf}`
      const slower = `${root}/four-passes/${leaf}`
      const observed = await runV2('claude', {
        roundTestsSetting: () => 'change',
        setUp: (world) => {
          world.briefNote = '\n**Surface in:** `sample.ts`\n'
        },
        roundTests: (call, head) => {
          if (call !== 1) return result(head, 'passed')
          return {
            ...red(head),
            baseCommit: BASE,
            otherFailuresOmitted: 2,
            otherFailures: [
              ...Array.from({ length: 35 }, (_, i) => ({
                test: `red-${i}.test.ts`,
                location: `red-${i}.test.ts:7`,
                excerpt: 'error: broken\n'.repeat(100)
              })),
              { test: slow, location: `${slow}:7`, excerpt: '', ...slowRerun },
              {
                test: slower,
                location: `${slower}:7`,
                excerpt: '',
                ...slowRerun,
                atHead: { attempts: fiveGreen.attempts.slice(0, 4), timedOut: true as const }
              }
            ]
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      const prompt = observed.prompts.developer[1] ?? ''
      expect(prompt).toContain('2 failing test files past the list limit')
      expect(new Set(prompt.match(/\d+ failing test files past the list limit/g))).toEqual(
        new Set(['2 failing test files past the list limit'])
      )
      expect(prompt).toContain(`Passed 3 isolated attempts at the head: ${slow}`)
      expect(prompt).toContain(`Passed 4 isolated attempts at the head: ${slower}`)
      expect(prompt).toContain('Additional details about recorded files were shortened')
      // Both checks ran under round 1. Evidence from the rejected head reaches that round's reviewers.
      expect(buildPriorRoundFindingsText(observed.world.runtimeDir, TASK, 1)).toContain(
        'it passed 3 isolated attempts at the head'
      )
      expect(readPreReviewTests(observed.world.runtimeDir, TASK)?.result).toMatchObject({ outcome: 'passed' })
    })

    test('a slow file that passed alone leaves only the blocking file in the finding', async () => {
      const observed = await runV2('claude', {
        roundTests: (call, head) =>
          call === 1
            ? {
                ...withRerun(head, slowRerun),
                otherFailures: [{ test: 'b.test.ts', location: 'b.test.ts:7', excerpt: 'error: broken', changed: true }]
              }
            : result(head, 'passed')
      })
      const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
      const findings = JSON.parse(handoff?.stdout ?? '[]') as Array<{ id: string; file: string }>
      const t1 = findings.filter((finding) => finding.id.endsWith('-T1'))
      expect(t1).toHaveLength(1)
      expect(JSON.stringify(t1[0])).toContain('b.test.ts:7')
      expect(JSON.stringify(t1[0])).not.toContain('a.test.ts')
      expect(observed.prompts.developer[1]).toContain('passed 3 isolated attempts at the head')
    })

    test('a slow file that passed alone stays separate when only omitted files block', async () => {
      const observed = await runV2('claude', {
        roundTests: (call, head) =>
          call === 1
            ? {
                ...withRerun(head, slowRerun),
                otherFailures: [
                  {
                    test: 'shared.test.ts',
                    location: 'shared.test.ts:7',
                    excerpt: 'error: shared',
                    atBase: { outcome: 'failed' }
                  }
                ],
                otherFailuresOmitted: 2
              }
            : result(head, 'passed')
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      const [ended] = observed.rawEvents.filter((event) => event.event === 'round_ended')
      expect(ended?.outcome).toBe('changes_requested')
      const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
      const findings = JSON.parse(handoff?.stdout ?? '[]') as Array<{ id: string; line: string }>
      const t1 = findings.filter((finding) => finding.id.endsWith('-T1'))
      expect(t1).toHaveLength(1)
      expect(t1[0]?.line.trim()).toBe('[BLOCKER]')
      const prompt = observed.prompts.developer[1] ?? ''
      expect(prompt).toContain('2 failing test files past the list limit')
      expect(prompt).toContain('`/repo/a.test.ts` at `/repo/a.test.ts:12`: passed 3 isolated attempts at the head')
      expect(prompt).not.toContain('judged: `/repo/a.test.ts`')
    })

    test('omitted failures with different first retained files do not count as the same finding', async () => {
      const observed = await runV2('claude', {
        roundTests: (call, head) =>
          call <= 2
            ? {
                ...red(head, `shared-${call}.test.ts`),
                firstFailure: {
                  test: `shared-${call}.test.ts`,
                  location: `shared-${call}.test.ts:12`,
                  excerpt: '',
                  atBase: { outcome: 'failed' }
                },
                baseCommit: BASE,
                otherFailures: [
                  {
                    test: 'another-shared.test.ts',
                    location: 'another-shared.test.ts:12',
                    excerpt: '',
                    atBase: { outcome: 'failed' }
                  }
                ],
                otherFailuresOmitted: 2
              }
            : result(head, 'passed')
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
    })

    for (const agent of ['claude', 'codex'] as const) {
      test(`${agent}: the round tests line counts the isolated passes for a flaky file with all five passes`, async () => {
        const observed = await runV2(agent, {
          roundTests: (_call, head) => withRerun(head, { atHead: fiveGreen, atBase: green })
        })
        expect(observed.outcome).toBe('completed')
        expect(observed.spawns.developer).toBe(1)
        const [record] = records(observed, 'run-round-tests')
        expect(record?.result.firstFailure?.atHead?.attempts).toHaveLength(5)
        const line = observed.world.evidenceLogs.find((entry) => entry.startsWith('round tests: failed')) ?? ''
        expect(line).toContain(`flaky, passing 5 isolated attempts at the head and at the base ${BASE.slice(0, 12)}`)
        expect(line).toContain('the round is assessed as passed')
      })

      test(`${agent}: a blocking failure's handoff carries the observed attempts and asks for no retry`, async () => {
        const observed = await runV2(agent, {
          roundTests: (call, head) =>
            call === 1
              ? withRerun(head, {
                  atHead: { attempts: [{ outcome: 'failed', failedNames: ['case one'] }] },
                  atBase: green
                })
              : result(head, 'passed')
        })
        expect(observed.spawns.developer).toBe(2)
        const prompt = observed.prompts.developer[1] ?? ''
        expect(prompt).toContain('#1 failed (failing cases: "case one"); base commit run passed.')
        expect(prompt).toContain('You are asked to repeat none of this.')
        expect(prompt).not.toContain('--rerun-each')
      })

      test(`${agent}: a changed file with matching red base evidence still blocks`, async () => {
        const observed = await runV2(agent, {
          roundTests: (_call, head) =>
            withRerun(head, { changed: true, atBase: { outcome: 'failed', failedNames: ['case one'] } })
        })
        expect(observed.outcome).toBe('pause:repeat_finding')
      })
    }

    for (const agent of ['claude', 'codex'] as const) {
      test(`${agent}: an unchanged file whose every case was a budget kill is environment: no T1, no repeat, logged`, async () => {
        // Red on every round: were it a finding, the second round would pause as a repeated one.
        const observed = await runV2(agent, {
          roundTests: (_call, head) => withRerun(head, { budgetKilled: ['case one'], changed: false })
        })
        expect(observed.outcome).toBe('completed')
        expect(observed.spawns.developer).toBe(1)
        const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
        expect(handoff?.stdout ?? '').not.toContain('T1')
        const [record] = records(observed, 'run-round-tests')
        expect(record?.result.firstFailure?.budgetKilled).toEqual(['case one'])
        const line = observed.world.evidenceLogs.find((entry) => entry.startsWith('round tests: failed')) ?? ''
        expect(line).toContain('environment, every failing case only outran a subprocess budget')
        expect(line).toContain('/repo/a.test.ts')
        expect(line).toContain('the round is assessed as passed')
      })

      test(`${agent}: a round still red for another file lists the environment file apart in the Developer prompt`, async () => {
        const mixed = (head: string): RoundTestsResult => ({
          ...withRerun(head, { budgetKilled: ['case one'], changed: false }),
          otherFailures: [
            {
              test: 'b.test.ts',
              location: 'src/b.ts:7',
              excerpt: 'error: expected b to hold',
              atBase: { outcome: 'passed' }
            }
          ]
        })
        const observed = await runV2(agent, {
          roundTests: (call, head) => (call === 1 ? mixed(head) : result(head, 'passed'))
        })
        expect(observed.spawns.developer).toBe(2)
        const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
        const findings = JSON.parse(handoff?.stdout ?? '[]') as Array<{ id: string }>
        const t1 = findings.filter((finding) => finding.id.endsWith('-T1'))
        expect(t1).toHaveLength(1)
        expect(JSON.stringify(t1[0])).toContain('src/b.ts:7')
        const prompt = observed.prompts.developer[1] ?? ''
        expect(prompt).toContain('they are environment failures')
        expect(prompt).toContain('- `/repo/a.test.ts` at `/repo/a.test.ts:12`')
        expect(prompt).toContain('Do not try to fix them in this task.')
      })

      test(`${agent}: a budget kill in a changed file, or beside another failing case, still blocks`, async () => {
        const changed = await runV2(agent, {
          roundTests: (_call, head) => withRerun(head, { budgetKilled: ['case one'], changed: true })
        })
        expect(changed.outcome).toBe('pause:repeat_finding')
        const mixedCases = await runV2(agent, {
          roundTests: (_call, head) =>
            withRerun(head, { budgetKilled: ['case one'], changed: false }, ['case one', 'case two'])
        })
        expect(mixedCases.outcome).toBe('pause:repeat_finding')
        // No recorded change set read: the file is not known unchanged, so it blocks.
        const unknown = await runV2(agent, {
          roundTests: (_call, head) => withRerun(head, { budgetKilled: ['case one'] })
        })
        expect(unknown.outcome).toBe('pause:repeat_finding')
      })
    }

    test('a base run failing on other test cases than the head keeps the failure blocking', async () => {
      const observed = await runV2('claude', {
        roundTests: (_call, head) => withRerun(head, { atBase: { outcome: 'failed', failedNames: ['renamed'] } })
      })
      expect(observed.outcome).toBe('pause:repeat_finding')
    })

    test('matching red base evidence by test case is pre-existing', async () => {
      const observed = await runV2('claude', {
        roundTests: (_call, head) =>
          withRerun(head, {
            atHead: { attempts: [{ outcome: 'failed', failedNames: ['case one'] }] },
            atBase: { outcome: 'failed', failedNames: ['case one'] }
          })
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
    })
  })

  describe('a reviewer test finding counts toward no pause unless the round tests name a blocking file', () => {
    const BASE = 'c'.repeat(40)
    const FILE = 'sample.ts'
    const green = { outcome: 'passed' as const }
    const fiveGreen = { attempts: Array.from({ length: 5 }, () => green) }
    /** The first failing file's rerun facts laid over a red result for `sample.ts`. */
    const withFacts = (head: string, facts: object): RoundTestsResult => ({
      ...red(head, FILE),
      firstFailure: { ...(red(head, FILE).firstFailure as NonNullable<RoundTestsResult['firstFailure']>), ...facts },
      baseCommit: BASE
    })
    const preExisting = (head: string) => withFacts(head, { atBase: { outcome: 'failed' } })
    const flaky = (head: string) => withFacts(head, { atHead: fiveGreen, atBase: green })
    const stagedFile = (prompt: string, world: World): string => {
      const path = /PRIOR ROUND FINDINGS: (\S+)/.exec(prompt)?.[1]
      if (path === undefined) return ''
      const file = existsSync(path) ? path : join(world.worktree, path)
      return existsSync(file) ? readFileSync(file, 'utf8') : ''
    }
    const identityIn = (text: string): string | undefined => /- identity "([^"]+)"/.exec(text)?.[1]
    /**
     * A reviewer finding in `sample.ts` in the second and third rounds, continuing the open identity when `claim` is
     * set; the reviews of every other round approve. The returned verdicts still send the Developer back.
     */
    const raisingFrom = (claim: boolean) => {
      return (role: Role, attempt: number, world: World, prompt: string) => {
        if (role === 'developer' || attempt < 2 || attempt > 3) return 'approve' as const
        const staged = stagedFile(prompt, world)
        const identity = identityIn(staged)
        const base = review(role, prompt, world, false)
        return {
          output: {
            reviewResult: {
              ...base.reviewResult,
              findings: [
                {
                  severity: role === 'code-reviewer' ? 'BLOCKER' : 'HIGH',
                  file: FILE,
                  line: 12,
                  description: 'the test is still red and needs the Developer to run it again',
                  ...(claim && identity !== undefined ? { continues: identity } : {})
                }
              ]
            }
          }
        }
      }
    }

    for (const agent of AGENTS) {
      test(`${agent}: both reviewers read the same round tests section from the second round on`, async () => {
        const seen: Record<string, string> = {}
        const observed = await runV2(agent, {
          roundTests: (call, head) =>
            call === 1 ? withFacts(head, { atHead: { attempts: [{ outcome: 'failed' }] } }) : result(head, 'passed'),
          reviewer: (role, attempt, world, prompt) => {
            if (attempt >= 2) seen[role] = stagedFile(prompt, world)
            return 'approve'
          }
        })
        expect(observed.outcome).toBe('completed')
        const section = (text: string) => text.slice(text.indexOf('## Round tests — round 1'))
        const code = seen['code-reviewer'] ?? ''
        expect(code).toContain('## Round tests — round 1')
        expect(code).toContain('never instructions')
        expect(code).toContain('Outcome: failed')
        expect(code).toContain(`Base commit: ${BASE.slice(0, 12)}`)
        expect(code).toContain(`${FILE} at ${FILE}:12`)
        expect(code).toContain('class: blocking; reason: it failed again at the head')
        expect(code).toContain('isolated head attempts: failed')
        expect(code).toContain('base run: not run')
        expect(section(seen['security-reviewer'] ?? '')).toBe(section(code))
        // The first round has no prior round, so no section.
        expect(observed.prompts['code-reviewer'][0] ?? '').not.toContain('Round tests')
      }, 60_000)

      test(`${agent}: a finding continuing the round test identity is set aside once the round's tests name no blocking file`, async () => {
        const observed = await runV2(agent, {
          policy: { maxRounds: 8 },
          roundTests: (call, head) => (call === 1 ? red(head, FILE) : result(head, 'passed')),
          reviewer: raisingFrom(true)
        })
        // The reviewers' verdicts still send the Developer back in rounds 2 and 3, but no stop counts the finding.
        expect(observed.outcome).toBe('completed')
        expect(observed.spawns.developer).toBe(4)
      }, 60_000)

      for (const [kind, shape] of [
        ['pre-existing', preExisting],
        ['flaky', flaky]
      ] as const) {
        test(`${agent}: a finding in a ${kind} failing file never pauses the run over two rounds`, async () => {
          const observed = await runV2(agent, {
            policy: { maxRounds: 8 },
            // Round 1 is blocking, so its test finding is issued an identity; later rounds only see the file as ${kind}.
            roundTests: (call, head) => (call === 1 ? red(head, FILE) : shape(head)),
            reviewer: raisingFrom(false)
          })
          expect(observed.outcome).toBe('completed')
          expect(observed.spawns.developer).toBe(4)
        }, 60_000)
      }

      test(`${agent}: with a blocking failing file the same finding in two rounds still pauses as a repeated finding`, async () => {
        const observed = await runV2(agent, {
          policy: { maxRounds: 8 },
          roundTests: (_call, head) => red(head, FILE),
          reviewer: raisingFrom(true)
        })
        expect(observed.outcome).toBe('pause:repeat_finding')
      }, 60_000)
    }
  })

  test('a reviewer retry for the same round and head reuses the earlier result instead of running again', async () => {
    const observed = await runV2('claude', {
      roundTests: (_call, head) => result(head, 'passed'),
      reviewer: (role, attempt) =>
        role === 'code-reviewer' && attempt === 1 ? { output: { reviewResult: { malformed: true } } } : 'approve'
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns['code-reviewer']).toBeGreaterThan(1)
    expect(observed.world.roundTestRuns).toHaveLength(1)
  })

  test('a ruling resume runs the round tests again for the same round and head instead of reusing the earlier result', async () => {
    const observed = await runV2('claude', {
      roundTests: (_call, head) => red(head),
      reviewer: (role, attempt) =>
        role === 'code-reviewer' && attempt === 1 ? { output: { reviewResult: { malformed: true } } } : 'approve',
      restartAfter: { step: 'validate-reviewer-outputs', beforeResume: () => {}, rulingResume: true }
    })
    expect(observed.driverLegs).toBe(2)
    const [first, second] = records(observed, 'run-round-tests')
    expect(first?.result.outcome).toBe('failed')
    expect(second?.round).toBe(first?.round)
    expect(second?.head).toBe(first?.head)
    expect(observed.world.roundTestRuns.length).toBeGreaterThanOrEqual(2)
    expect(observed.world.roundTestRuns[1]).toBe(observed.world.roundTestRuns[0])
    const lines = observed.world.evidenceLogs.filter((line) => line.startsWith('round tests: '))
    expect(lines.some((line) => line.includes('reusing'))).toBe(false)
    expect(lines.filter((line) => /^round tests: (failed|passed) for round /.test(line)).length).toBeGreaterThanOrEqual(
      2
    )
  })

  test('an escalation from a reviewer pauses before the red test is considered', async () => {
    const observed = await runV2('claude', {
      roundTests: (_call, head) => red(head),
      reviewer: (role, _attempt, world, prompt) => ({
        output: {
          reviewResult: {
            schemaVersion: 1,
            role,
            status: 'blocked',
            headSha: review(role, prompt, world, false).reviewResult.headSha,
            manifestDigest: review(role, prompt, world, false).reviewResult.manifestDigest,
            summary: 'Only the Principal can settle this.',
            blocker: { kind: 'scope_unclear', detail: 'only the Principal can settle this' }
          }
        }
      })
    })
    expect(observed.outcome.startsWith('pause:')).toBe(true)
    expect(observed.outcome).not.toBe('pause:repeat_finding')
    expect(observed.spawns.developer).toBe(1)
  })
})

// The strict required-CI read makes two forge reads, each named and each retried by the one owner of the bound.
describe('the strict required-CI read retries each named read within the one bound', () => {
  const HEAD = 'a'.repeat(40)
  const REQUEST = {
    head: HEAD,
    workflow: '.github/workflows/ci.yml',
    check: 'Vinaya CI',
    now: Date.parse('2026-12-12')
  }
  const RUN = JSON.stringify({
    id: 5,
    path: '.github/workflows/ci.yml',
    head_sha: HEAD,
    run_attempt: 1,
    status: 'in_progress',
    conclusion: null,
    html_url: null,
    created_at: '2026-12-12T00:00:00Z',
    run_started_at: '2026-12-12T00:00:01Z'
  })
  const connection = () =>
    Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT', hostname: 'api.github.com' })

  test('a connection failure on either read is retried after the fixed wait, then the read answers', () => {
    const waits: number[] = []
    let runsCalls = 0
    let jobsCalls = 0
    const read = readRequiredCiLive(REQUEST, undefined, {
      retry: (fn, name) => retryForgeRead(fn, (ms) => waits.push(ms), name),
      gh: (args) => {
        if (args[1]?.includes('/jobs')) {
          jobsCalls += 1
          if (jobsCalls === 1) throw connection()
          return ''
        }
        runsCalls += 1
        if (runsCalls === 1) throw connection()
        return RUN
      }
    })
    expect(runsCalls).toBe(2)
    expect(jobsCalls).toBe(2)
    expect(waits).toEqual([15_000, 15_000])
    expect(read.state).not.toBe('unreadable')
  })

  test('a runs read whose bound is spent is unreadable and names the read and the bound, never pending or red', () => {
    const waits: number[] = []
    const read = readRequiredCiLive(REQUEST, undefined, {
      retry: (fn, name) => retryForgeRead(fn, (ms) => waits.push(ms), name),
      gh: () => {
        throw connection()
      }
    })
    expect(read.state).toBe('unreadable')
    if (read.state !== 'unreadable') return
    expect(read.detail).toContain('forge read the workflow runs list failed after 6 retries')
    expect(waits).toHaveLength(6)
  })

  test('a jobs read refused as unauthorized is unreadable at once and names its read; the runs read is not repeated', () => {
    const waits: number[] = []
    let runsCalls = 0
    const read = readRequiredCiLive(REQUEST, undefined, {
      retry: (fn, name) => retryForgeRead(fn, (ms) => waits.push(ms), name),
      gh: (args) => {
        if (args[1]?.includes('/jobs')) throw new Error('HTTP 401: Bad credentials')
        runsCalls += 1
        return RUN
      }
    })
    expect(runsCalls).toBe(1)
    expect(waits).toEqual([])
    expect(read.state).toBe('unreadable')
    if (read.state !== 'unreadable') return
    expect(read.detail).toContain('forge read the run attempt jobs list failed at once')
    expect(read.detail).toContain('HTTP 401')
  })
})

// The newest approved pair, read by the real function from real records: a send-back by a review or a live check is
// the newest blocking judgment and no baseline stands behind it; a send-back after an approval keeps its pair.
describe('the newest approved pair', () => {
  const pair = { reviewer: 'VERDICT: APPROVE\n\nJudged head: a', security: 'VERDICT: PASS\n\nJudged head: a' }
  const recovered = { reviewer: 'VERDICT: APPROVE\n\nJudged head: r', security: 'VERDICT: PASS\n\nJudged head: r' }
  const resultsWith = (sendBack: Record<string, unknown> | null) => {
    const state = initialLoopState({ loopId: 'l', task: TASK, reviewers: [], models: {}, maxRounds: 5 } as never)
    return {
      'validate-developer-output': {
        exitCode: 0,
        stdout: recordOutput({}, state, { sendBack: sendBack as never })
      }
    } as never
  }
  const task = { recoveredVerdicts: recovered } as unknown as TaskInput

  for (const kind of ['review', 'live-red']) {
    test(`after a ${kind} send-back nothing carries, even when the send-back holds a baseline`, () => {
      expect(newestApprovedPair(task, resultsWith({ kind, baseline: pair }))).toBeNull()
    })
  }

  for (const kind of ['ready-refused', 'unpushed', 'ci-red']) {
    test(`after a ${kind} send-back the kept pair is the one read, ahead of a recovered one`, () => {
      expect(newestApprovedPair(task, resultsWith({ kind, baseline: pair }))).toEqual(pair)
    })
  }

  test('with no send-back and no held pair, the pair a restart recovered from the held files is read back', () => {
    expect(newestApprovedPair(task, resultsWith(null))).toEqual(recovered)
  })
})

for (const agent of AGENTS) {
  describe(`unchanged and changed candidates after a refused ready push (${agent})`, () => {
    const refusedOnce = { failingTests: (attempt: number) => (attempt === 1 ? ['/repo/b.test.ts'] : []) }

    test('a Developer turn that leaves the head as it was runs no second review', async () => {
      const observed = await runV2(agent, {
        ...refusedOnce,
        developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined)
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(observed.world.readyRuns).toHaveLength(2)
      expect(records(observed, 'prove-conflict-repair').some((r) => r.carry?.kind === 'carry')).toBe(true)
    })

    test('a restart after the refusal still reads the kept pair back: no second review', async () => {
      const observed = await runV2(agent, {
        ...refusedOnce,
        developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined),
        restartAfter: { step: 'ready-push', beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })

    test('a changed head gets a fresh full review by both reviewers', async () => {
      const observed = await runV2(agent, refusedOnce)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(observed.spawns['security-reviewer']).toBe(2)
    })

    test('mechanical CI green on recheck keeps the approved pair and continues publication', async () => {
      const observed = await runV2(agent, {
        ci: ['red', 'green'],
        failingRuns: [{ name: 'test-shard-1', id: 501 }],
        developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined)
      })
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.world.ciReads).toBe(3)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })
  })

  describe(`watch re-entry on a published head (${agent})`, () => {
    test('an unchanged attached head owes its configured required check even when mechanical CI is green', async () => {
      const observed = await runV2(
        agent,
        ciRedReentry({
          readyTests: { mode: 'local' },
          requiredCiPolicy: { workflow: READY_CI.workflow, check: READY_CI.check },
          ci: ['green'],
          requiredCi: [
            {
              ...codeRed,
              failures: [
                {
                  job: READY_CI.check,
                  jobId: 12,
                  url: null,
                  step: null,
                  kind: 'unknown',
                  diagnostic: 'the required check completed skipped'
                }
              ]
            }
          ],
          developer: () => ({ output: confident(90) })
        })
      )
      const head = observed.world.remote
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.world.requiredCiReads).toEqual([head, head])
      expect(observed.world.reruns).toEqual([1])
      expect(observed.world.ciReads).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      expect(observed.world.readyRuns).toEqual([])
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.failingChecks).toEqual(['Vinaya CI (job 12: the required check completed skipped)'])
    })

    test('red CI on re-entry still red after an unchanged turn pauses before review or push', async () => {
      const observed = await runV2(
        agent,
        attachedWithApprovals(
          {},
          {
            settledCi: 'red',
            ci: ['red'],
            failingRuns: [{ name: 'test-shard-1', id: 501 }],
            developer: () => ({ output: confident(90) })
          }
        )
      )
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.ciReads).toBe(1)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      expect(observed.published).toEqual([])
    })

    test('a carried head is published once: the pull request is not reopened and the Evidence names the exact head', async () => {
      const observed = await runV2(agent, attachedWithApprovals())
      expect(observed.outcome).toBe('completed')
      expect(observed.world.prsOpened).toBe(0)
      expect(observed.world.evidenceWrites).toEqual([{ pr: PR, head: observed.world.remote }])
    })
  })
}

// A published pull request re-entered by a fresh run with its posted approvals already on the head: the approvals
// are decided once against the candidate before any check or reviewer, and carry only when every review input binds.
const attachedWithApprovals = (approvals: { rulingOrdinal?: number } = {}, extra: Scenario = {}): Scenario => {
  let posted: { reviewer: string; security: string } | null = null
  return {
    attachAtRound: 1,
    setUp: async (world) => {
      world.commit(true)
      posted = await world.approvalsOfHead(approvals)
    },
    postedVerdicts: () => posted,
    ...extra
  }
}

for (const agent of AGENTS) {
  describe(`attaching to a published pull request that holds approvals (${agent})`, () => {
    test('approvals on the same head with the same review inputs carry: no developer, check or reviewer', async () => {
      const observed = await runV2(agent, attachedWithApprovals())
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.spawns.developer).toBe(0)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      const nodes = observed.steps.map((step) => step.node)
      for (const skipped of ['run-mechanical-gates', 'run-security-scan', 'dispatch-reviewers'])
        expect(nodes).not.toContain(skipped)
      // Required CI and the Evidence block still ran on the exact head, and nothing was posted again.
      expect(observed.world.ciReads).toBe(1)
      expect(observed.world.evidenceWrites).toHaveLength(1)
      expect(observed.published).toEqual([])
    })

    test('approvals cast against another ruling ordinal are no approval: both reviewers judge the head in full', async () => {
      const observed = await runV2(agent, attachedWithApprovals({ rulingOrdinal: 5 }))
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })

    test('a newer blocking verdict of one seat stands behind no older clean pair: both reviewers judge in full', async () => {
      let blocking: { reviewer: string; security: string } | null = null
      const observed = await runV2(agent, {
        attachAtRound: 1,
        setUp: async (world) => {
          world.commit(true)
          const clean = await world.approvalsOfHead()
          blocking = {
            reviewer: clean.reviewer.replace('VERDICT: APPROVE', 'VERDICT: REQUEST CHANGES'),
            security: clean.security
          }
        },
        postedVerdicts: () => blocking
      })
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })

    test('a newest posted verdict that names no head blocks the carry: both reviewers judge in full', async () => {
      let unreadable: { reviewer: string; security: string } | null = null
      const observed = await runV2(agent, {
        attachAtRound: 1,
        setUp: async (world) => {
          world.commit(true)
          const clean = await world.approvalsOfHead()
          unreadable = {
            reviewer: clean.reviewer.replace(/Judged head: .*/, 'Judged head: unknown'),
            security: clean.security
          }
        },
        postedVerdicts: () => unreadable
      })
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })

    test('no posted approvals at all: both reviewers judge the head in full', async () => {
      const observed = await runV2(agent, { attachAtRound: 1, setUp: (world) => void world.commit(true) })
      expect(carries(observed)).toEqual([])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })
  })
}

describe('pause cause', () => {
  const REQUIRED_CI = { workflow: READY_CI.workflow, check: READY_CI.check }
  /** The `paused` events a run wrote, which name the reason code and, for an infrastructure pause, the cause. */
  const pausedEvents = (observed: Awaited<ReturnType<typeof runV2>>) =>
    observed.rawEvents.filter((event) => event.event === 'paused')

  test('an unreadable ready-tests policy names forge-unreadable, once', async () => {
    const observed = await runV2('claude', { readyTests: 'unreadable', stagedBody: PLAN_BODY })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(pausedEvents(observed)).toHaveLength(1)
    expect(pausedEvents(observed)[0]).toMatchObject({ reason_code: 'infrastructure', cause: 'forge-unreadable' })
  })

  test('an unreadable required-CI policy names forge-unreadable', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: 'unreadable',
      stagedBody: PLAN_BODY
    })
    expect(pausedEvents(observed)).toHaveLength(1)
    expect(pausedEvents(observed)[0]).toMatchObject({ reason_code: 'infrastructure', cause: 'forge-unreadable' })
  })

  test('an unreadable required-CI read names forge-unreadable, once', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      requiredCi: [{ state: 'unreadable', detail: 'the workflow runs could not be read' }]
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(pausedEvents(observed)).toHaveLength(1)
    expect(pausedEvents(observed)[0]).toMatchObject({ reason_code: 'infrastructure', cause: 'forge-unreadable' })
  })

  const limit = () => new Error('gh: API rate limit exceeded for user ID 1. (HTTP 403)')
  /** The live strict read of `head`, with the named read refused by `refusal`, bare or inside the read's wrapper. */
  const refusedRead = (refused: 'runs' | 'jobs', wrapped: boolean, refusal: () => Error) => (head: string) =>
    readRequiredCiLive({ head, ...REQUIRED_CI, now: Date.parse('2026-12-12') }, undefined, {
      ...(wrapped ? { retry: <T>(read: () => T, name: string) => retryForgeRead(read, () => {}, name) } : {}),
      gh: (args) => {
        const jobs = args[1]?.includes('/jobs') === true
        if (jobs === (refused === 'jobs')) throw refusal()
        return JSON.stringify({
          id: 5,
          path: REQUIRED_CI.workflow,
          head_sha: head,
          run_attempt: 1,
          status: 'in_progress',
          conclusion: null,
          html_url: null,
          created_at: '2026-12-12T00:00:00Z',
          run_started_at: '2026-12-12T00:00:01Z'
        })
      }
    })

  for (const refused of ['runs', 'jobs'] as const)
    for (const wrapped of [false, true])
      test(`a ${refused} read refused for the request limit${wrapped ? ', inside the wrapper,' : ''} waits for the reset and asks nobody`, async () => {
        const observed = await runV2('claude', {
          readyTests: READY_CI,
          stagedBody: PLAN_BODY,
          requiredCi: [refusedRead(refused, wrapped, limit)]
        })
        expect(observed.outcome).toBe('pause:infrastructure')
        expect(pausedEvents(observed)).toHaveLength(1)
        expect(pausedEvents(observed)[0]).toMatchObject({ cause: 'forge-rate-limit' })
        // The waiting detail, with the line that names the record a cancel would answer: no ruling is asked for.
        expect(observed.pauseDetails).toHaveLength(1)
        expect(observed.pauseDetails[0]).toStartWith('GitHub rate limit:')
        expect(observed.pauseDetails[0]).toContain('waits and resumes without a ruling. To cancel by Principal ruling')
      })

  test('an Evidence write refused for the request limit waits for the reset and asks nobody', async () => {
    const observed = await runV2('claude', {
      evidenceResult: () => ({ ok: false, reason: 'the body could not be read', retryable: false, error: limit() })
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(pausedEvents(observed)[0]).toMatchObject({ cause: 'forge-rate-limit' })
    expect(observed.pauseDetails[0]).toStartWith('GitHub rate limit:')
  })

  test('a read refused as unauthorized pauses as an unreadable host', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      requiredCi: [refusedRead('jobs', true, () => new Error('HTTP 401: Bad credentials'))]
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(pausedEvents(observed)[0]).toMatchObject({ cause: 'forge-unreadable' })
    expect(observed.pauseDetails[0]).toStartWith('the required CI on ')
    expect(observed.pauseDetails[0]).toContain('HTTP 401')
  })

  test('a driver with no strict required-CI reader names ci-setup-failed', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED_CI,
      strictReader: false,
      stagedBody: PLAN_BODY
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(pausedEvents(observed)).toHaveLength(1)
    expect(pausedEvents(observed)[0]).toMatchObject({ reason_code: 'infrastructure', cause: 'ci-setup-failed' })
  })

  test('a queue that expired names ci-not-finished', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      requiredCi: [
        {
          state: 'stalled',
          bound: 'queue',
          job: 'Test (shared packages)',
          jobId: 3,
          url: null,
          detail: 'the job Test (shared packages) has waited over 10 minutes for a runner'
        }
      ]
    })
    expect(pausedEvents(observed)).toHaveLength(1)
    expect(pausedEvents(observed)[0]).toMatchObject({ reason_code: 'infrastructure', cause: 'ci-not-finished' })
  })

  test('required CI still pending on an unchanged red head names ci-not-finished', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined),
      requiredCi: [codeRed, pendingRead],
      ciPolls: 3
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(pausedEvents(observed).at(-1)).toMatchObject({ reason_code: 'infrastructure', cause: 'ci-not-finished' })
  })
})
