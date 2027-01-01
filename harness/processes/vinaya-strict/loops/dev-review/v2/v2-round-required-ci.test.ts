import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ENGINE_RUNS_DIRNAME } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import {
  ALL_TESTS,
  AGENTS,
  confident,
  PR,
  records,
  TASK,
  runV2,
  type Scenario,
  setUpWorld,
  tearDownWorld
} from './v2-world'

// Version 2 of the developer-review Flow, end to end on the shared world:
// the required-CI wait, ready tests deferred to it, and the publications that still owe it.

beforeAll(setUpWorld)
afterAll(tearDownWorld)

const proofOutcomes = (observed: Awaited<ReturnType<typeof runV2>>) =>
  records(observed, 'prove-conflict-repair')
    .filter((record) => record.proof !== 'not-owed')
    .map((record) => (record.decision?.type === 'conflict_repair_proven' ? 'proven' : String(record.failure)))

// The approvals a proven repair started from, on real git: one assertion both sides extend at the same place (each
// adds a `.replace(...)` after `.trim()`), so the merge conflicts. Keeping both lines leaves the pull request's own
// patch unchanged and the approvals carry; changing its own line gets an interdiff review against them.
const ASSERTION = 'assert.test.ts'

const assertion = (...calls: string[]) =>
  ['expect(', '  value', '    .trim()', ...calls.map((call) => `    ${call}`), ')', ''].join('\n')

const OWN_CALL = '.replace(/a/, "b")'

const MAIN_CALL = '.replace(/x/, "y")'

const KEPT_BOTH = assertion(MAIN_CALL, OWN_CALL)

const MAIN_ONLY = { 'main-only.ts': 'export const fromMain = true\n' }

/** The default branch holds the assertion, the task branch has it too, then extends it with its own call. */
const branchWithOwnCall = (world: Parameters<NonNullable<Scenario['setUp']>>[0]) => {
  world.moveMainWith({ [ASSERTION]: assertion() })
  world.git('merge', '-q', '--ff-only', world.mainTip())
  return world.commitFiles({ [ASSERTION]: assertion(OWN_CALL) }, true)
}

/** A published, approved pull request whose assertion main extended too: the re-entry's first turn merges main. */
const approvedThenConflicting = (
  resolution: string,
  extra: Scenario = {},
  approvals: { rulingOrdinal?: number; rulingPostedAfter?: { newest: number; scope: number } } = {}
) => {
  let posted: { reviewer: string; security: string } | null = null
  const merged: string[] = []
  const scenario: Scenario = {
    attachAtRound: 1,
    setUp: async (world) => {
      branchWithOwnCall(world)
      posted = await world.approvalsOfHead(approvals)
      // A ruling posted after the approvals were cast: the newest ordinal moves; the scope ordinal only for a scope ruling.
      if (approvals.rulingPostedAfter) {
        world.rulingOrdinal = approvals.rulingPostedAfter.newest
        world.scopeRulingOrdinal = approvals.rulingPostedAfter.scope
      }
      world.moveMainWith({ [ASSERTION]: assertion(MAIN_CALL), ...MAIN_ONLY })
    },
    postedVerdicts: () => posted,
    developer: (attempt, world) =>
      attempt === 1
        ? { output: confident(90), act: () => void merged.push(world.mergeMainWith({ [ASSERTION]: resolution }, true)) }
        : undefined,
    ...extra
  }
  return { scenario, merged, posted: () => posted }
}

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

const EXPLICIT = ['cd apps/cli && bun test --timeout=30000 tests/a.test.ts', 'bunx turbo run typecheck --filter=@x/y']

const pendingRead = { state: 'pending' as const, detail: 'run 1 attempt 1 is in_progress' }

const codeRed = {
  state: 'red' as const,
  runId: 1,
  runUrl: 'https://github.com/o/r/actions/runs/1',
  failures: [{ job: 'Test (apps/cli, shard 2)', jobId: 11, url: null, step: 'Test shard 2', kind: 'code' as const }]
}

for (const agent of AGENTS) {
  describe(`required CI after an unchanged Developer turn (${agent})`, () => {
    const unchangedTurn: Scenario = {
      readyTests: READY_CI,
      developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined)
    }
    const green = (head: string) => ({
      state: 'green' as const,
      identity: { ...READY_CI, head, runId: 1, runAttempt: 2, checkRunId: 99, url: null }
    })

    test('a pending recheck polls the same head and green takes the approval-carry path', async () => {
      const observed = await runV2(agent, { ...unchangedTurn, requiredCi: [codeRed, pendingRead, green] })
      const head = observed.world.remote
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.requiredCiReads).toEqual([head, head, head, head])
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(observed.world.readyRuns).toHaveLength(2)
      expect(records(observed, 'read-ci-once').map((r) => r.conclusion)).toEqual(['red', 'green'])
      expect(observed.world.reruns).toEqual([])
    })

    test('required CI still pending at the poll bound pauses before review or publication', async () => {
      const observed = await runV2(agent, { ...unchangedTurn, requiredCi: [codeRed, pendingRead], ciPolls: 3 })
      const head = observed.world.remote
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.requiredCiReads).toEqual([head, head, head, head])
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.world.readyRuns).toHaveLength(1)
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.decision?.detail).toContain('did not complete within the poll budget')
    })

    test('a remote advance after validation still rechecks the send-back commit', async () => {
      let sendBackHead = ''
      const observed = await runV2(agent, {
        ...unchangedTurn,
        requiredCi: [codeRed, pendingRead, codeRed],
        after: {
          'validate-developer-output': (world) => {
            if (world.requiredCiReads.length !== 1) return
            sendBackHead = world.remote
            world.remote = world.git('commit-tree', 'HEAD^{tree}', '-p', sendBackHead, '-m', 'Remote advance')
          }
        }
      })
      expect(observed.world.remote).not.toBe(sendBackHead)
      expect(observed.world.git('rev-parse', 'HEAD')).toBe(sendBackHead)
      expect(observed.world.requiredCiReads).toEqual([sendBackHead, sendBackHead, sendBackHead])
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(observed.world.reruns).toEqual([1])
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.decision?.detail).toContain(sendBackHead)
      expect(paused?.decision?.detail).toContain('one automatic rerun')
      expect(paused?.failingChecks).toEqual(['Test (apps/cli, shard 2) (job 11, step "Test shard 2")'])
    })

    test('required CI still red names the latest failing job even after the base makes the head conflicting', async () => {
      const latestRed = {
        ...codeRed,
        runAttempt: 2,
        failures: [{ job: 'Runner setup', jobId: 12, url: null, step: 'Setup', kind: 'infrastructure' as const }]
      }
      const observed = await runV2(agent, {
        ...unchangedTurn,
        requiredCi: [codeRed, latestRed],
        developer: (attempt, world) =>
          attempt === 2 ? { output: confident(90), act: () => void world.moveMain() } : undefined
      })
      const head = observed.world.remote
      expect(observed.outcome).toBe('pause:infrastructure')
      // The recheck's first red asks the one automatic rerun; the same attempt read again is not its result.
      expect(observed.world.requiredCiReads).toEqual([head, head, head])
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(observed.world.reruns).toEqual([1])
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.decision?.detail).toContain(head)
      expect(paused?.decision?.detail).toContain('one automatic rerun')
      expect(paused?.failingChecks).toEqual(['Runner setup (job 12, step "Setup")'])
    })

    const rerunRuling = { rulingId: '2969-3', kind: 'rerun' }
    const rerunGreen = (head: string) => ({ ...green(head), identity: { ...green(head).identity, runAttempt: 2 } })

    test('a rerun ruling asks the code host for one rerun, never reads the old attempt as its result, and green continues', async () => {
      const observed = await runV2(agent, {
        ...unchangedTurn,
        continuation: rerunRuling,
        ciPolls: 6,
        requiredCi: [codeRed, codeRed, codeRed, pendingRead, rerunGreen]
      })
      const head = observed.world.remote
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.reruns).toEqual([1])
      expect(observed.world.requiredCiReads).toEqual([head, head, head, head, head, head])
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.world.evidenceLogs.join('\n')).toContain('ruling 2969-3 asked the code host to rerun run 1')
    })

    test('a pause on the poll budget after the ask, then a resume, reads CI again and never asks for the same ruling twice', async () => {
      const observed = await runV2(agent, {
        ...unchangedTurn,
        continuation: rerunRuling,
        ciPolls: 3,
        requiredCi: [codeRed, codeRed, pendingRead, pendingRead, pendingRead, rerunGreen],
        continueAfterPause: { beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.world.reruns).toEqual([1])
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.rulingRerun).toMatchObject({ rulingId: '2969-3', runId: 1 })
    })

    test('a rerun ruling whose rerun fails again pauses after the one request, with the new failure', async () => {
      const observed = await runV2(agent, {
        ...unchangedTurn,
        continuation: rerunRuling,
        ciPolls: 4,
        requiredCi: [codeRed, codeRed, { ...codeRed, runAttempt: 2 }]
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([1])
      expect(observed.spawns.developer).toBe(2)
    })

    test('a ruling of another kind asks for no ruling rerun: only the one automatic rerun is asked, and the pause stays', async () => {
      for (const kind of ['continue', 'answer', 'send-back']) {
        const other = await runV2(agent, {
          ...unchangedTurn,
          continuation: { rulingId: '2969-4', kind },
          requiredCi: [codeRed, codeRed]
        })
        expect(other.world.reruns).toEqual([1])
        const record = records(other, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
        expect(record?.rulingRerun).toBeUndefined()
        expect(record?.autoRerun).toMatchObject({ runIds: [1], attemptBefore: 1 })
      }
      const observed = await runV2(agent, { ...unchangedTurn, continuation: null, requiredCi: [codeRed, codeRed] })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([1])
    })

    test('an unchanged red head is rerun once: the old attempt is no result, and a later green continues the round', async () => {
      const observed = await runV2(agent, {
        ...unchangedTurn,
        ciPolls: 6,
        requiredCi: [codeRed, codeRed, codeRed, pendingRead, rerunGreen]
      })
      const head = observed.world.remote
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.reruns).toEqual([1])
      expect(carries(observed)).toEqual(['carry'])
      const logged = observed.world.evidenceLogs.filter((line) => line.includes('one automatic rerun'))
      expect(logged).toHaveLength(1)
      expect(logged[0]).toContain(head)
      expect(logged[0]).toContain('run 1')
      expect(logged[0]).toContain('Test (apps/cli, shard 2)')
    })

    test('the one automatic rerun reading red on a later attempt pauses infrastructure naming the rerun', async () => {
      const observed = await runV2(agent, {
        ...unchangedTurn,
        ciPolls: 4,
        requiredCi: [codeRed, codeRed, { ...codeRed, runAttempt: 2 }]
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([1])
      expect(observed.spawns.developer).toBe(2)
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.decision?.reason).toBe('infrastructure')
      expect(paused?.decision?.detail).toContain('one automatic rerun')
      expect(paused?.decision?.detail).toContain('read red again')
    })

    test('a refused automatic rerun pauses at once naming the refusal and is never asked again', async () => {
      const observed = await runV2(agent, {
        ...unchangedTurn,
        requiredCi: [codeRed, codeRed, codeRed, codeRed],
        rerun: () => {
          throw new Error('Cannot rerun a workflow run that is still in progress')
        }
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([1])
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.decision?.detail).toContain('refused the one automatic rerun')
      expect(paused?.decision?.detail).toContain('Cannot rerun a workflow run that is still in progress')
      expect(paused?.autoRerun?.refused).toContain('Cannot rerun')
      expect(observed.world.evidenceLogs.join('\n')).toContain('refused the one automatic rerun of run 1')
    })

    test('a poll budget spent after the ask pauses naming the rerun, and a resume reads the recorded ask and never asks again', async () => {
      const observed = await runV2(agent, {
        ...unchangedTurn,
        ciPolls: 3,
        requiredCi: [codeRed, codeRed, pendingRead, pendingRead, pendingRead, rerunGreen],
        continueAfterPause: { beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.world.reruns).toEqual([1])
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.autoRerun).toMatchObject({ runIds: [1], attemptBefore: 1 })
      expect(paused?.rulingRerun).toBeUndefined()
    })

    test('a refused rerun request is named in the driver log and the pause stays', async () => {
      const observed = await runV2(agent, {
        ...unchangedTurn,
        continuation: rerunRuling,
        requiredCi: [codeRed, codeRed, codeRed, codeRed],
        rerun: () => {
          throw new Error('Cannot rerun a workflow run that is still in progress')
        }
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([1])
      expect(observed.world.evidenceLogs.join('\n')).toContain('the code host refused to rerun run 1 of Vinaya CI')
      const paused = records(observed, 'prove-conflict-repair').filter((r) => r.decision?.type === 'pause')
      expect(paused.length).toBeGreaterThan(0)
      expect(paused[0]?.decision?.detail).toContain('Cannot rerun a workflow run that is still in progress')
    })
  })
}

describe('ready tests deferred to required CI', () => {
  test('the hook defers, the driver runs the explicit commands once on the head, the plan names the required check, and only green CI completes', async () => {
    const observed = await runV2('claude', { readyTests: READY_CI, stagedBody: PLAN_BODY })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyDeferrals).toEqual([true])
    expect(observed.world.explicitRuns.map((run) => run.commands)).toEqual([EXPLICIT])
    const [ready] = records(observed, 'ready-push')
    expect(ready?.localTests).toBe('deferred')
    expect(ready?.requiredCi).toMatchObject({ check: 'Vinaya CI', head: ready?.head })
    expect(observed.world.explicitRuns[0]?.head).toBe(ready?.head)
    // The opened body's Test Plan leads with the required-CI line and keeps both explicit commands in order.
    const opened = observed.world.openedBodies[0] ?? ''
    expect(opened).toContain(
      'required-ci "Vinaya CI" .github/workflows/ci.yml → the selected tests pass in the required current-head CI check'
    )
    expect(opened).not.toContain('bun test ./a.test.ts')
    expect(opened.indexOf('required-ci')).toBeLessThan(opened.indexOf(EXPLICIT[0] as string))
    expect(observed.world.requiredCiReads).toEqual([ready?.head])
    const [ci] = records(observed, 'read-ci-once')
    expect(ci?.conclusion).toBe('green')
    expect(ci?.requiredCiIdentity).toMatchObject({ runId: 1, checkRunId: 2, head: ready?.head })
  })

  test('a repository that does not opt in tests locally, unchanged', async () => {
    const observed = await runV2('claude', { readyTests: { mode: 'local' }, stagedBody: PLAN_BODY })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyDeferrals).toEqual([false])
    expect(observed.world.readyRuns).toEqual([ALL_TESTS])
    // The hook ran the selected suite; the driver then ran the other Test Plan commands once, on the ready head.
    const [ready] = records(observed, 'ready-push')
    expect(observed.world.explicitRuns).toEqual([{ head: ready?.head as string, commands: EXPLICIT }])
    expect(ready?.explicit).toEqual(EXPLICIT.map((command) => ({ command, outcome: 'passed' })))
    expect(observed.world.requiredCiReads).toEqual([])
    expect(ready?.requiredCi).toBeUndefined()
  })

  test('a hook that ran no local tests: the driver runs every Test Plan command once on the head, the plan unchanged', async () => {
    const observed = await runV2('claude', { readyTests: { mode: 'local' }, stagedBody: PLAN_BODY, noLocalTests: true })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyRuns).toEqual([[]])
    const [ready] = records(observed, 'ready-push')
    expect(ready?.localTests).toBe('none')
    // No hook run stands for the test-run line, so the driver runs it with the rest, in the Test Plan's order.
    const all = ['bun test ./a.test.ts', ...EXPLICIT]
    expect(observed.world.explicitRuns).toEqual([{ head: ready?.head as string, commands: all }])
    expect(ready?.explicit).toEqual(all.map((command) => ({ command, outcome: 'passed' })))
    const opened = observed.world.openedBodies[0] ?? ''
    expect(opened).toContain('bun test ./a.test.ts → passes')
    expect(opened).not.toContain('.vinaya/test-runner')
  })

  test('a failing explicit command on the local path goes back to the Developer with its command and output', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      stagedBody: PLAN_BODY,
      explicit: (attempt, commands) =>
        attempt === 1
          ? {
              outcome: 'failed',
              results: [
                { command: commands[0] as string, outcome: 'failed', output: 'expected 1 to be 2', exitCode: 1 }
              ],
              wallMs: 3
            }
          : {
              outcome: 'passed',
              results: commands.map((command) => ({ command, outcome: 'passed', output: 'ok' })),
              wallMs: 1
            }
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.prompts.developer[1]).toContain(`the Test Plan command \`${EXPLICIT[0]}\` failed`)
    expect(observed.prompts.developer[1]).toContain('expected 1 to be 2')
    expect(observed.world.explicitRuns).toHaveLength(2)
    expect(observed.world.prsOpened).toBe(1)
  })

  test('a failed trusted read of the policy pauses before anything runs, never deferring', async () => {
    const observed = await runV2('claude', { readyTests: 'unreadable', stagedBody: PLAN_BODY })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.world.readyRuns).toEqual([])
    expect(observed.world.explicitRuns).toEqual([])
    expect(records(observed, 'ready-push')[0]?.outcome).toBe('policy-unreadable')
  })

  test('a stale loop baseline sends the Developer back, naming the refresh, before the hook or any command', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      baseline: (attempt) =>
        attempt === 1
          ? {
              ok: false,
              reason:
                'the recorded loop baseline is stale; run `bun harness/processes/vinaya-strict/integration/conformance/unit/refresh-loop-baseline.ts`'
            }
          : { ok: true }
    })
    expect(observed.outcome).toBe('completed')
    const [refused] = records(observed, 'ready-push')
    expect(refused?.outcome).toBe('baseline-refused')
    expect(refused?.sendBack).toMatchObject({ kind: 'ready-refused' })
    expect(observed.prompts.developer[1]).toContain('refresh-loop-baseline.ts')
    // The refused attempt ran neither the hook nor any command; only the next one did.
    expect(observed.world.readyDeferrals).toEqual([true])
    expect(observed.world.explicitRuns).toHaveLength(1)
  })

  test('a failing explicit command goes back to the Developer with its command and output, then a passing one completes', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      explicit: (attempt, commands) =>
        attempt === 1
          ? {
              outcome: 'failed',
              results: [
                { command: commands[0] as string, outcome: 'failed', output: 'expected 1 to be 2', exitCode: 1 }
              ],
              wallMs: 3
            }
          : {
              outcome: 'passed',
              results: commands.map((command) => ({ command, outcome: 'passed', output: 'ok' })),
              wallMs: 1
            }
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.prompts.developer[1]).toContain(`the Test Plan command \`${EXPLICIT[0]}\` failed`)
    expect(observed.prompts.developer[1]).toContain('expected 1 to be 2')
    expect(observed.world.explicitRuns).toHaveLength(2)
    expect(observed.world.prsOpened).toBe(1)
  })

  test('an explicit command past its limit pauses, with no Developer turn', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      explicit: (_attempt, commands) => ({
        outcome: 'timed-out',
        results: [{ command: commands[0] as string, outcome: 'timed-out', output: '' }],
        wallMs: 9
      })
    })
    expect(observed.outcome).toBe('pause:ready_push_failed')
    expect(observed.spawns.developer).toBe(1)
    expect(observed.world.prsOpened).toBe(0)
  })

  test('pending is never green, a code failure in required CI goes back to the Developer, and only a later green completes', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      requiredCi: [
        pendingRead,
        codeRed,
        pendingRead,
        (head) => ({
          state: 'green',
          identity: {
            head,
            workflow: READY_CI.workflow,
            check: READY_CI.check,
            runId: 9,
            runAttempt: 2,
            checkRunId: 99,
            url: null
          }
        })
      ]
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(observed.prompts.developer[1]).toContain('The required check Vinaya CI is red')
    expect(observed.prompts.developer[1]).toContain('Test (apps/cli, shard 2)')
    const reads = records(observed, 'read-ci-once')
    expect(reads.map((r) => r.conclusion)).toEqual(['red', 'green'])
    expect(reads[1]?.requiredCiIdentity).toMatchObject({ runId: 9, runAttempt: 2 })
  })

  const setupRed = (runAttempt: number) => ({
    state: 'red' as const,
    runId: 1,
    runAttempt,
    runUrl: 'https://github.com/o/r/actions/runs/1',
    failures: [
      {
        job: 'Sandbox conformance (Linux)',
        jobId: 12,
        url: 'https://github.com/o/r/actions/runs/1/job/12',
        step: 'Install the Linux sandbox tools',
        kind: 'infrastructure' as const,
        diagnostic: 'the setup step "Install the Linux sandbox tools" failed'
      }
    ]
  })
  const greenAfterRerun = (head: string) => ({
    state: 'green' as const,
    identity: {
      head,
      workflow: READY_CI.workflow,
      check: READY_CI.check,
      runId: 1,
      runAttempt: 2,
      checkRunId: 99,
      url: null
    }
  })

  test('a recognized setup failure is rerun once, its old attempt is never the result, and only the rerun attempt green completes', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      ciPolls: 6,
      // The second read still shows attempt 1's failure: the forge has not shown the rerun yet.
      requiredCi: [setupRed(1), setupRed(1), pendingRead, greenAfterRerun]
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(1)
    expect(observed.world.reruns).toEqual([1])
    const reads = records(observed, 'read-ci-once')
    expect(reads.map((r) => r.conclusion)).toEqual(['green'])
    expect(reads[0]?.rerunLedger).toMatchObject([{ runId: 1, attemptBefore: 1, source: 'strict' }])
  })

  test('two reruns of one head are all it gets: a third failure pauses naming the head, check, run and attempts', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      ciPolls: 8,
      requiredCi: [setupRed(1), pendingRead, setupRed(2), pendingRead, setupRed(3)]
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.spawns.developer).toBe(1)
    expect(observed.world.reruns).toEqual([1, 1])
    const [ci] = records(observed, 'read-ci-once')
    const detail = ci?.decision?.detail ?? ''
    expect(detail).toContain('after 2 of 2 allowed rerun(s)')
    expect(detail).toContain('Vinaya CI')
    expect(detail).toContain('https://github.com/o/r/actions/runs/1')
    expect(detail).toContain('from attempt 1')
    expect(detail).toContain('from attempt 2')
    expect(detail).toContain(observed.world.requiredCiReads[0] as string)
  })

  test('a refused rerun spends nothing, and an unclassified failure pauses for the Principal without a rerun', async () => {
    const refused = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      ciPolls: 3,
      rerun: () => {
        throw new Error('HTTP 403: run is still in progress')
      },
      requiredCi: [setupRed(1)]
    })
    expect(refused.outcome).toBe('pause:infrastructure')
    const [refusedCi] = records(refused, 'read-ci-once')
    expect(refusedCi?.rerunLedger).toEqual([])
    const unknown = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      requiredCi: [
        {
          state: 'red',
          runId: 1,
          runAttempt: 1,
          runUrl: null,
          failures: [{ job: 'Vinaya CI', jobId: 5, url: null, step: null, kind: 'unknown', diagnostic: 'cancelled' }]
        }
      ]
    })
    expect(unknown.outcome).toBe('pause:infrastructure')
    expect(unknown.world.reruns).toEqual([])
    expect(unknown.spawns.developer).toBe(1)
  })

  test('a queue that expired pauses distinctly from a code failure', async () => {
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
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.spawns.developer).toBe(1)
    expect(records(observed, 'read-ci-once')[0]?.stalled).toBe('queue')
  })

  test('a required-CI read that could not be read pauses as infrastructure naming the read, with no send-back and no rerun', async () => {
    const detail =
      'the workflow runs could not be read: forge read the workflow runs list failed after 6 retries (the bound of 6 attempts is spent), so its answer is unknown — never read as a result: connect ETIMEDOUT'
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      requiredCi: [{ state: 'unreadable', detail }]
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.spawns.developer).toBe(1)
    // The pause is the first read's: an unreadable answer is neither polled on as pending nor read as red.
    expect(observed.world.requiredCiReads).toHaveLength(1)
    const [ci] = records(observed, 'read-ci-once')
    expect(ci?.decision?.detail).toContain('could not be read')
    expect(ci?.decision?.detail).toContain('forge read the workflow runs list failed after 6 retries')
    expect(ci?.conclusion).toBe('pending')
    expect(ci?.sendBack ?? null).toBeNull()
  })

  test('another required check failing is still sent back even when the test check passed', async () => {
    const observed = await runV2('claude', { readyTests: READY_CI, stagedBody: PLAN_BODY, ci: ['red', 'green'] })
    expect(observed.outcome).toBe('completed')
    expect(observed.prompts.developer[1]).toContain(`CI is red on pull request #${PR}`)
  })

  test('a restart after the deferred ready push keeps its CI obligation: no second ready push, the strict read completes it', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      restartAfter: { step: 'ready-push', beforeResume: () => {} }
    })
    expect(observed.driverLegs).toBe(2)
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyDeferrals).toEqual([true])
    expect(observed.world.requiredCiReads).toHaveLength(1)
  })
})

// No pull-request workflow starts on a head that conflicts with its base, so the required-CI wait reads the forge's
// mergeable state itself: a conflict goes back to the Developer, never waited out as pending.
describe('a conflict while waiting on required CI', () => {
  // The Developer's second turn answers the conflict by merging the default branch; the time it starts is recorded.
  const repairTurn =
    (atRepair: number[]): Scenario['developer'] =>
    (attempt, world) =>
      attempt === 2
        ? {
            output: confident(90),
            act: () => {
              atRepair.push(world.requiredCiReads.length)
              world.mergeMain(true)
            }
          }
        : undefined
  const conflictWaitRecord = (observed: Awaited<ReturnType<typeof runV2>>) =>
    records(observed, 'read-ci-once').find((record) => record.sendBack?.kind === 'conflict')
  // The fake reader repeats its last entry, so each scenario's wait ends green once it reaches it.
  const greenRead = (head: string) => ({
    state: 'green' as const,
    identity: {
      head,
      workflow: READY_CI.workflow,
      check: READY_CI.check,
      runId: 1,
      runAttempt: 1,
      checkRunId: 2,
      url: null
    }
  })

  test('a conflict read before the wait sends the Developer back with its files, before any required-CI read', async () => {
    const atRepair: number[] = []
    let moved = false
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      // No read before the conflict; the repaired head's wait reads pending, then green.
      requiredCi: [pendingRead, greenRead],
      mergeable: (fromGit, world) => {
        if (!world.prOpen || moved) return fromGit
        moved = true
        world.moveMain()
        return 'CONFLICTING'
      },
      developer: repairTurn(atRepair)
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(atRepair).toEqual([0])
    expect(observed.prompts.developer[1]).toContain('- sample.ts')
    expect(conflictWaitRecord(observed)?.sendBack).toMatchObject({ kind: 'conflict', files: ['sample.ts'] })
    expect(proofOutcomes(observed)).toEqual(['proven'])
  })

  test('a conflict read on a pending poll ends the wait after one required-CI read, not the whole budget', async () => {
    const atRepair: number[] = []
    let moved = false
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      // One pending read before the conflict; the repaired head's wait reads pending, then green.
      requiredCi: [pendingRead, pendingRead, greenRead],
      mergeable: (fromGit, world) => {
        if (!world.prOpen || moved || world.requiredCiReads.length === 0) return fromGit
        moved = true
        world.moveMain()
        return 'CONFLICTING'
      },
      developer: repairTurn(atRepair)
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(atRepair).toEqual([1])
    expect(conflictWaitRecord(observed)?.sendBack).toMatchObject({ kind: 'conflict', files: ['sample.ts'] })
    expect(proofOutcomes(observed)).toEqual(['proven'])
  })

  test('an UNKNOWN mergeable state keeps polling the required CI to green', async () => {
    const observed = await runV2('claude', {
      readyTests: READY_CI,
      stagedBody: PLAN_BODY,
      requiredCi: [pendingRead, greenRead],
      // Unknown through the wait; the publication step's own mergeability poll then reads the forge's answer.
      mergeable: (fromGit, world) => (world.prOpen && world.requiredCiReads.length < 2 ? 'UNKNOWN' : fromGit)
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(1)
    expect(observed.world.requiredCiReads).toHaveLength(2)
    expect(observed.world.mergeableReads.filter((read) => read === 'UNKNOWN').length).toBeGreaterThanOrEqual(2)
    expect(records(observed, 'read-ci-once').map((record) => record.conclusion)).toEqual(['green'])
  })
})

describe('a locally tested publication that still owes required CI', () => {
  const REQUIRED = { workflow: READY_CI.workflow, check: READY_CI.check }
  // The fake reader repeats its last entry, so a scenario that recovers ends on this later attempt's success.
  const greenRead = (head: string) => ({
    state: 'green' as const,
    identity: { head, ...REQUIRED, runId: 9, runAttempt: 2, checkRunId: 99, url: null }
  })

  test('the hook runs the selected suite locally, the plan keeps its real test command, and only the strict green read completes', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED,
      stagedBody: PLAN_BODY
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyDeferrals).toEqual([false])
    expect(observed.world.readyRuns).toEqual([ALL_TESTS])
    const [ready] = records(observed, 'ready-push')
    expect(ready?.localTests).toBeUndefined()
    expect(ready?.requiredCi).toMatchObject({ ...REQUIRED, head: ready?.head })
    expect(observed.world.explicitRuns).toEqual([{ head: ready?.head as string, commands: EXPLICIT }])
    const opened = observed.world.openedBodies[0] ?? ''
    expect(opened).not.toContain('required-ci')
    expect(opened).toContain('bun test --timeout=30000 -- ')
    expect(observed.world.requiredCiReads).toEqual([ready?.head])
    const [ci] = records(observed, 'read-ci-once')
    expect(ci?.conclusion).toBe('green')
    expect(ci?.requiredCiIdentity).toMatchObject({ head: ready?.head })
  })

  test('pending is never green and a code failure goes back to the Developer; only a later green completes', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED,
      stagedBody: PLAN_BODY,
      requiredCi: [pendingRead, codeRed, pendingRead, greenRead]
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(observed.prompts.developer[1]).toContain('The required check Vinaya CI is red')
    expect(records(observed, 'read-ci-once').map((r) => r.conclusion)).toEqual(['red', 'green'])
  })

  test('another required check failing is sent back even when the required test check passed', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED,
      stagedBody: PLAN_BODY,
      ci: ['red', 'green']
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.prompts.developer[1]).toContain(`CI is red on pull request #${PR}`)
  })

  test('with no strict required-CI reader the run refuses to complete rather than read the generic checks', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED,
      strictReader: false,
      stagedBody: PLAN_BODY
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.world.requiredCiReads).toEqual([])
    const [ci] = records(observed, 'read-ci-once')
    expect(ci?.decision?.detail).toContain('no strict required-CI reader')
    expect(ci?.conclusion).toBe('pending')
  })

  test('a failed trusted read of the required-CI policy pauses before the hook runs', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: 'unreadable',
      stagedBody: PLAN_BODY
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.world.readyRuns).toEqual([])
    expect(records(observed, 'ready-push')[0]?.outcome).toBe('policy-unreadable')
  })

  test('a restart after the locally tested ready push keeps its obligation: no second ready push, the strict read completes it', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED,
      stagedBody: PLAN_BODY,
      restartAfter: { step: 'ready-push', beforeResume: () => {} }
    })
    expect(observed.driverLegs).toBe(2)
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyRuns).toEqual([ALL_TESTS])
    expect(observed.world.requiredCiReads).toHaveLength(1)
  })

  test('a repair after red CI is read on the new head, never the earlier ready head', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED,
      stagedBody: PLAN_BODY,
      requiredCi: [codeRed, greenRead]
    })
    const heads = records(observed, 'ready-push').map((r) => r.head)
    expect(heads).toHaveLength(2)
    expect(heads[0]).not.toBe(heads[1])
    expect(observed.world.requiredCiReads).toEqual(heads)
  })

  // What the strict reader answers for a required check it cannot count: never green, so never complete.
  const notComplete = (detail: string) => ({ state: 'pending' as const, detail })
  test.each([
    ['a missing workflow run or required job', notComplete('no run of .github/workflows/ci.yml has the job Vinaya CI')],
    ['a skipped required job', notComplete('the job Vinaya CI completed skipped')],
    ['a neutral required job', notComplete('the job Vinaya CI completed neutral')],
    ['an older run attempt', notComplete('run 1 attempt 1 is superseded by attempt 2, still in progress')]
  ])('%s with every other check green never completes the locally tested run', async (_name, read) => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED,
      stagedBody: PLAN_BODY,
      requiredCi: [read],
      ci: ['green']
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    const reads = records(observed, 'read-ci-once')
    expect(reads.map((r) => r.conclusion)).not.toContain('green')
    expect(reads.at(-1)?.decision?.detail).toContain('pending never counts as the tests passing')
  })

  test.each([
    ['another head', () => ({ head: 'e'.repeat(40) })],
    ['another workflow', () => ({ workflow: '.github/workflows/other.yml' })],
    ['another check', () => ({ check: 'Unrelated' })]
  ])('a green read for %s never completes the locally tested run', async (_name, over) => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: REQUIRED,
      stagedBody: PLAN_BODY,
      requiredCi: [(head: string) => ({ ...greenRead(head), identity: { ...greenRead(head).identity, ...over() } })],
      ci: ['green']
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(records(observed, 'read-ci-once').map((r) => r.conclusion)).not.toContain('green')
    expect(records(observed, 'read-ci-once').at(-1)?.decision?.detail).toContain('not the owed check on this head')
  })

  test('no descriptor and no opt-in owes nothing beyond the ordinary CI read', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'local' },
      requiredCiPolicy: null,
      stagedBody: PLAN_BODY
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.requiredCiReads).toEqual([])
    expect(records(observed, 'ready-push')[0]?.requiredCi).toBeUndefined()
  })

  test('test deferral with the same declared descriptor still names the CI-pending line only for the deferred head', async () => {
    const observed = await runV2('claude', { readyTests: READY_CI, requiredCiPolicy: REQUIRED, stagedBody: PLAN_BODY })
    expect(observed.outcome).toBe('completed')
    const [ready] = records(observed, 'ready-push')
    expect(ready?.localTests).toBe('deferred')
    expect(observed.world.openedBodies[0]).toContain('required-ci "Vinaya CI" .github/workflows/ci.yml')
  })
})

const SILENT_JOB = 'vinaya check --all --diff-only'
const SILENT_RUN = 42

/**
 * A code host whose checks job is red: each accepted rerun gives it a new check run, `visibleAfter` polls later, and
 * the rerun numbered `greenAfter` turns it green. Its clock moves 30 seconds at each poll.
 */
function silentHost(options: { greenAfter?: number; visibleAfter?: number; extra?: Scenario } = {}) {
  const host = { clock: 0, visible: 0, waited: 0, asked: [] as number[] }
  const { greenAfter = Number.POSITIVE_INFINITY, visibleAfter = 0 } = options
  const scenario: Scenario = {
    readyTests: READY_CI,
    ciPolls: 60,
    ci: () => (host.visible >= greenAfter ? 'green' : 'red'),
    failingRuns: () => [{ name: SILENT_JOB, id: 600 + host.visible, workflowRunId: SILENT_RUN }],
    failedWorkflowRunIds: () => [SILENT_RUN],
    silentJob: () => true,
    rerun: () => {
      host.asked.push(host.clock)
      host.waited = 0
    },
    onPoll: () => {
      host.clock += 30_000
      if (host.asked.length > host.visible && ++host.waited > visibleAfter) host.visible = host.asked.length
    },
    v2: () => ({ wallNow: () => host.clock }),
    ...options.extra
  }
  return { host, scenario }
}

const silentFile = (runtimeDir: string) => join(runtimeDir, ENGINE_RUNS_DIRNAME, String(TASK), 'silent-reruns.json')

const lastCiRead = (observed: Awaited<ReturnType<typeof runV2>>) => records(observed, 'read-ci-once').at(-1)

const passed = (head: string) => ({
  state: 'green' as const,
  identity: { ...READY_CI, head, runId: 1, runAttempt: 2, checkRunId: 99, url: null }
})

for (const agent of AGENTS) {
  describe(`a published head red only because the code host was silent (${agent})`, () => {
    test('the failed run is asked again after one minute, the old red is not its result, and green completes', async () => {
      const { host, scenario } = silentHost({ greenAfter: 1, visibleAfter: 6 })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(host.asked).toEqual([60_000])
      expect(observed.world.reruns).toEqual([SILENT_RUN])
      expect(observed.spawns.developer).toBe(1)
      expect(observed.world.evidenceLogs.filter((line) => line.includes('asking the code host'))).toHaveLength(1)
    })

    test('the second and third requests come after three and five minutes', async () => {
      const { host, scenario } = silentHost({ greenAfter: 3 })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(host.asked).toHaveLength(3)
      // Each rerun's red is first seen at the poll after its request.
      const [first = 0, second = 0, third = 0] = host.asked
      expect([first, second - first - 30_000, third - second - 30_000]).toEqual([60_000, 180_000, 300_000])
      expect(observed.spawns.developer).toBe(1)
    })

    test('a driver stopped after a request and before the step returns keeps the count', async () => {
      let stopped = false
      const { host, scenario } = silentHost()
      const observed = await runV2(agent, {
        ...scenario,
        onPoll: () => {
          scenario.onPoll?.()
          if (!stopped && host.asked.length === 2) {
            stopped = true
            throw new Error('the driver stopped')
          }
        },
        continueAfterPause: { beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(records(observed, 'read-ci-once')).toHaveLength(1)
      expect(observed.world.reruns).toHaveLength(3)
    })

    test('an unreadable file of requests asks for nothing and pauses', async () => {
      const { scenario } = silentHost({
        extra: {
          setUp: (world) => {
            mkdirSync(dirname(silentFile(world.runtimeDir)), { recursive: true })
            writeFileSync(silentFile(world.runtimeDir), 'not json')
          }
        }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([])
      expect(lastCiRead(observed)?.decision?.detail).toContain('cannot be read')
    })

    test('a fourth rerun is never asked, also after a resume', async () => {
      const { scenario } = silentHost()
      const observed = await runV2(agent, {
        ...scenario,
        // The resumed Developer turn leaves the head where it was, so the count of this head stands.
        developer: (attempt) => (attempt === 1 ? undefined : { output: confident(90) }),
        continueAfterPause: { beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toHaveLength(3)
    })

    test('a failed advisory run beside the silent job is never asked, so its refusal pauses nothing', async () => {
      // The reader of every failed run names the advisory one too; the failing list leaves it out.
      const advisoryRun = 99
      const { scenario } = silentHost({ greenAfter: 1 })
      const rerun = scenario.rerun
      const observed = await runV2(agent, {
        ...scenario,
        failedWorkflowRunIds: () => [advisoryRun, SILENT_RUN],
        rerun: (runId, request) => {
          if (runId === advisoryRun) throw new Error('the run is still in progress')
          rerun?.(runId, request)
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.reruns).toEqual([SILENT_RUN])
    })

    test('the ledger of the required test check gains no entry', async () => {
      const { scenario } = silentHost({ greenAfter: 1 })
      const observed = await runV2(agent, scenario)
      expect(lastCiRead(observed)?.conclusion).toBe('green')
      expect(lastCiRead(observed)?.rerunLedger).toEqual([])
    })

    test('the recheck of an unchanged head does the same', async () => {
      const { scenario } = silentHost({ greenAfter: 1 })
      const observed = await runV2(agent, {
        ...scenario,
        requiredCi: [codeRed, passed],
        developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined)
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.reruns).toEqual([SILENT_RUN])
    })
  })

  describe(`silence that lasts pauses the run (${agent})`, () => {
    test('after the third red rerun, naming the head, the check, the run and the count', async () => {
      const { scenario } = silentHost()
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.world.reruns).toHaveLength(3)
      const detail = lastCiRead(observed)?.decision?.detail
      expect(detail).toContain(observed.world.remote)
      expect(detail).toContain(SILENT_JOB)
      expect(detail).toContain(`workflow run(s) ${SILENT_RUN}`)
      expect(detail).toContain('after 3 reruns were asked')
      expect(JSON.stringify(observed.rawEvents)).toContain('forge-unreadable')
    })

    test('after a refused request', async () => {
      const { scenario } = silentHost()
      const observed = await runV2(agent, {
        ...scenario,
        rerun: () => {
          throw new Error('HTTP 403 refused')
        }
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.world.reruns).toEqual([SILENT_RUN])
      const detail = lastCiRead(observed)?.decision?.detail
      expect(detail).toContain(observed.world.remote)
      expect(detail).toContain(SILENT_JOB)
      expect(detail).toContain('HTTP 403 refused')
      expect(detail).toContain('Reruns asked: 1')
      expect(JSON.stringify(observed.rawEvents)).toContain('forge-unreadable')
    })
  })

  describe(`a real red beside a silent one (${agent})`, () => {
    const expectSentBackAtOnce = (observed: Awaited<ReturnType<typeof runV2>>) => {
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.reruns).toEqual([])
    }

    test('one silent job and one job with a finding go back to the Developer at once', async () => {
      const { scenario } = silentHost()
      const failingRuns = [
        { name: SILENT_JOB, id: 600, workflowRunId: SILENT_RUN },
        { name: 'body checks', id: 700, workflowRunId: 43 }
      ]
      expectSentBackAtOnce(
        await runV2(agent, { ...scenario, ci: ['red', 'green'], failingRuns, silentJob: (id) => id === 600 })
      )
    })

    test('a failed workflow run with no failing job goes back to the Developer at once', async () => {
      const { scenario } = silentHost()
      const detail = `workflow CI run ${SILENT_RUN} ended startup_failure with no failing job — its jobs were not all created`
      const failingRuns = [
        { name: SILENT_JOB, id: 600, workflowRunId: SILENT_RUN },
        { name: 'CI', id: SILENT_RUN, detail }
      ]
      expectSentBackAtOnce(await runV2(agent, { ...scenario, ci: ['red', 'green'], failingRuns }))
    })

    test('a silent red that turns into a finding after its rerun goes back too', async () => {
      let fixed = false
      const { host, scenario } = silentHost()
      const observed = await runV2(agent, {
        ...scenario,
        ci: () => (fixed ? 'green' : 'red'),
        silentJob: () => host.visible === 0,
        developer: (attempt) => {
          if (attempt === 2) fixed = true
          return undefined
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.reruns).toEqual([SILENT_RUN])
    })
  })
}

describe('a carried-approval merge on a deferred run', () => {
  test('the driver obtains the explicit-command receipts on the merge head itself, with no Developer receipt turn, and the suite stays deferred', async () => {
    const { scenario, merged } = approvedThenConflicting(KEPT_BOTH, {
      readyTests: READY_CI,
      // The approved Test Plan the run staged when it first opened the pull request.
      after: {
        'reconcile-external-state': (world) => {
          world.staged = { title: 'Feat(sample): Do the thing', body: PLAN_BODY }
        }
      }
    })
    const observed = await runV2('claude', scenario)
    expect(observed.outcome).toBe('completed')
    expect(carries(observed)).toEqual(['carry'])
    // One Developer turn: the merge itself. No reviewer, and no turn spent writing receipts.
    expect(observed.spawns.developer).toBe(1)
    expect(observed.spawns['code-reviewer']).toBe(0)
    expect(observed.world.readyDeferrals).toEqual([true])
    expect(observed.world.explicitRuns).toEqual([{ head: merged[0] as string, commands: EXPLICIT }])
    expect(observed.world.requiredCiReads).toEqual(merged)
    expect(observed.published).toEqual([])
  })
})
