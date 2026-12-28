import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse } from 'yaml'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { decodeLoopState, type latestRecord, recordOutput } from '@harness/workflow/executing/actions'
import { V2_APPROVED_REPAIR_ALLOWANCE, exhaustedPause, withPolicyCeilings } from '@harness/workflow/bin/run-engine'
import { heldVerdictPath } from '../driver/reviewer-dispatch'
import { publicationEffectKey } from '../driver/publication'
import {
  openPullRequestStep,
  readyPush,
  readyTestPlanCommand,
  type ReadyFailureRuling,
  type ReadyGateResult
} from './v2-actions'
import { ALL_TESTS, AGENTS, confident, PR, review, records, TASK, runV2, setUpWorld, tearDownWorld } from './v2-world'

// Version 2 of the developer-review Flow, end to end on the shared world:
// the revise, ready push, CI and Evidence steps, the round records and budgets, and the ready-push pauses.

beforeAll(setUpWorld)
afterAll(tearDownWorld)

const loopEvents = (events: string[]) =>
  events.filter((e) => e.startsWith('dev_review_loop/')).map((e) => e.slice('dev_review_loop/'.length))

describe('revise then approve', () => {
  test('two local rounds, then one ready push and one CI read', async () => {
    const observed = await runV2('claude', {
      reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(observed.spawns['code-reviewer']).toBe(2)
    expect(observed.world.prOpenAtReview.every((open) => open === false)).toBe(true)
    // Each Developer turn was backed up by a storage push.
    expect(new Set(observed.world.remoteAfterTurn).size).toBe(2)
    expect(observed.world.readyRuns).toHaveLength(1)
    expect(observed.world.prsOpened).toBe(1)
    expect(observed.world.ciReads).toBe(1)
    expect(loopEvents(observed.events).filter((e) => e === 'ready_push')).toHaveLength(1)
  })
})

describe('a ready push refused by a failing test', () => {
  test('goes back to the Developer, and the next ready push re-runs only that test', async () => {
    const observed = await runV2('claude', {
      failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : [])
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyRuns).toEqual([ALL_TESTS, ['/repo/b.test.ts']])
    expect(observed.spawns.developer).toBe(2)
    // The Developer's second turn was told which test failed.
    expect(observed.prompts.developer[1]).toContain('the ready push refused it')
    expect(observed.prompts.developer[1]).toContain('/repo/b.test.ts')
    // No pull request opened before the passing ready push; it opened once.
    expect(observed.world.prsOpened).toBe(1)
    expect(observed.world.ciReads).toBe(1)
    const [refused, passed] = records(observed, 'ready-push')
    expect(refused?.outcome).toBe('refused')
    expect(refused?.sendBack).toMatchObject({ kind: 'ready-refused' })
    // The refusal keeps the approved pair on its record, so an unchanged candidate is never reviewed twice.
    expect(refused?.sendBack.baseline?.reviewer).toContain('VERDICT: APPROVE')
    expect(refused?.sendBack.baseline?.security).toContain('VERDICT: PASS')
    expect(passed?.outcome).toBe('passed')
    const events = loopEvents(observed.events)
    expect(events.filter((e) => e === 'ready_push')).toHaveLength(2)
    expect(events.filter((e) => e === 'failed_tests_rerun')).toHaveLength(1)
    const rerun = observed.rawEvents.find((e) => e.event === 'failed_tests_rerun')
    expect(rerun).toMatchObject({ failed_files: 1, affected_files: 0, full_count: 3 })
  })
})

describe('CI red after the pull request opened', () => {
  test('goes back to the Developer, whose fix is reviewed and pushed again; CI is read once per approval', async () => {
    const observed = await runV2('claude', { ci: ['red', 'green'] })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    // One CI read per approval by the flow (the round-2 reviewers, with the pull request now open, also see its CI).
    expect(records(observed, 'read-ci-once')).toHaveLength(2)
    // The pull request opened once; the second approval kept it.
    expect(observed.world.prsOpened).toBe(1)
    expect(records(observed, 'open-pull-request').map((r) => r.opened)).toEqual([true, false])
    expect(observed.prompts.developer[1]).toContain(`CI is red on pull request #${PR}`)
    const ci = observed.rawEvents.filter((e) => e.event === 'ci_result_read').map((e) => e.conclusion)
    expect(ci).toEqual(['red', 'green'])
    expect(observed.published).toHaveLength(2)
    // The red read compared the head with its parent, whose name the fake forge answered: no live git or gh ran.
    expect(observed.world.parentBranchReads.length).toBeGreaterThan(0)
    expect(new Set(observed.world.parentBranchReads)).toEqual(new Set(['main']))
  })
})

describe('CI red answered by a turn that leaves the head unchanged', () => {
  for (const agent of AGENTS) {
    test(`mechanical CI still red pauses as infrastructure with the head and checks (${agent})`, async () => {
      const observed = await runV2(agent, {
        ci: ['red'],
        failingRuns: [{ name: 'test-shard-1', id: 501 }],
        developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined)
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.ciReads).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.published).toHaveLength(1)
      expect(records(observed, 'read-ci-once')).toHaveLength(1)
      const paused = records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
      expect(paused?.decision?.reason).toBe('infrastructure')
      expect(paused?.decision?.detail).toContain(observed.world.remote)
      expect(paused?.decision?.detail).toContain('test-shard-1 (run 501)')
    })
  }
})

describe('CI red on an unchanged head read by the ordinary reader: one automatic rerun', () => {
  const unchanged = (attempt: number) => (attempt === 2 ? { output: confident(90) } : undefined)
  const failingRuns = [{ name: 'test-shard-1', id: 501 }]
  // The first red read's own recovery reads the failed runs after one ordinary read; only the recheck's reads see them.
  const recheckRuns =
    (...ids: number[]) =>
    (ciReads: number) =>
      ciReads >= 2 ? ids : []
  const pausedOf = (observed: Awaited<ReturnType<typeof runV2>>) =>
    records(observed, 'prove-conflict-repair').find((r) => r.decision?.type === 'pause')
  for (const agent of AGENTS) {
    test(`the head's failed workflow runs are rerun once, the stale red is no result, and green continues (${agent})`, async () => {
      const observed = await runV2(agent, {
        ci: ['red', 'red', 'red', 'green'],
        ciPolls: 4,
        failingRuns,
        failedWorkflowRunIds: recheckRuns(7, 8),
        developer: unchanged
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.world.reruns).toEqual([7, 8])
      const logged = observed.world.evidenceLogs.filter((line) => line.includes('one automatic rerun'))
      expect(logged).toHaveLength(2)
      expect(logged[0]).toContain(observed.world.remote)
      expect(logged[0]).toContain('run 7')
      expect(logged[0]).toContain('test-shard-1 (run 501)')
    })

    test(`a rerun the code host has not shown, the head still reading red to the budget, pauses naming a rerun not yet visible (${agent})`, async () => {
      const observed = await runV2(agent, {
        ci: ['red'],
        ciPolls: 3,
        failingRuns,
        failedWorkflowRunIds: recheckRuns(7),
        developer: unchanged
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([7])
      const paused = pausedOf(observed)
      expect(paused?.decision?.detail).toContain('not yet visible')
      expect(paused?.decision?.detail).not.toContain('read red again')
      expect(paused?.failingChecks).toEqual(['test-shard-1 (run 501)'])
    })

    test(`pending and then red after the ask is the rerun's own red result and pauses (${agent})`, async () => {
      const observed = await runV2(agent, {
        ci: ['red', 'red', 'pending', 'red'],
        ciPolls: 5,
        failingRuns,
        failedWorkflowRunIds: recheckRuns(7),
        developer: unchanged
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([7])
      expect(pausedOf(observed)?.decision?.detail).toContain('read red again')
    })

    test(`pending and then green after the ask continues the round (${agent})`, async () => {
      const observed = await runV2(agent, {
        ci: ['red', 'red', 'pending', 'green'],
        ciPolls: 5,
        failingRuns,
        failedWorkflowRunIds: recheckRuns(7),
        developer: unchanged
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.reruns).toEqual([7])
    })

    test(`a refused rerun pauses at once naming the refusal (${agent})`, async () => {
      const observed = await runV2(agent, {
        ci: ['red'],
        failingRuns,
        failedWorkflowRunIds: recheckRuns(7),
        developer: unchanged,
        rerun: () => {
          throw new Error('Cannot rerun a workflow run that is still in progress')
        }
      })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.reruns).toEqual([7])
      const paused = pausedOf(observed)
      expect(paused?.decision?.detail).toContain('Cannot rerun a workflow run that is still in progress')
      expect(paused?.autoRerun?.refused).toContain('Cannot rerun')
    })

    test(`a poll budget spent after the ask, then a resume, never asks for the same head twice (${agent})`, async () => {
      const observed = await runV2(agent, {
        ci: ['red', 'red', 'red', 'green'],
        ciPolls: 2,
        failingRuns,
        failedWorkflowRunIds: recheckRuns(7),
        developer: unchanged,
        continueAfterPause: { beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.world.reruns).toEqual([7])
      expect(pausedOf(observed)?.autoRerun).toMatchObject({ runIds: [7], attemptBefore: null })
    })
  }
})

describe('CI red with failed jobs on the head', () => {
  test('the Developer prompt carries each failed job’s failure lines, and names a job whose log was unreadable', async () => {
    const observed = await runV2('claude', {
      ci: ['red', 'green'],
      failingRuns: [
        { name: 'test-shard-1', id: 501 },
        { name: 'test-shard-2', id: 502 },
        { name: 'workflow CI', id: 503, detail: 'workflow CI run 503 ended failure with no failing job' }
      ],
      jobExcerpts: { 501: '(fail) loop > sends back on red CI\nExpected: 1\nReceived: 2', 502: null }
    })
    expect(observed.outcome).toBe('completed')
    const prompt = observed.prompts.developer[1] ?? ''
    expect(prompt).toContain('(fail) loop > sends back on red CI')
    expect(prompt).toContain('Received: 2')
    expect(prompt).toContain('Failure lines of `test-shard-1` (run 501)')
    expect(prompt).toContain('Failure lines of `test-shard-2` (run 502): the job log could not be read.')
    expect(prompt).not.toContain('(run 503)')
  })

  test('the CI event names each failing check by its name alone while the send-back keeps the run detail', async () => {
    const observed = await runV2('claude', {
      ci: ['red', 'green'],
      failingRuns: [
        { name: 'test-shard-1', id: 501 },
        { name: 'test-shard-2', id: 502 }
      ]
    })
    const red = observed.rawEvents.find((e) => e.event === 'ci_result_read' && e.conclusion === 'red')
    expect(red?.failing_checks).toEqual(['test-shard-1', 'test-shard-2'])
    const prompt = observed.prompts.developer[1] ?? ''
    expect(prompt).toContain('test-shard-1 (run 501)')
  })
})

describe('the ready push tests exactly the approved commit', () => {
  test('remote confirmation keeps the required CI obligation and refuses a head moved during the ready gate', async () => {
    const observed = await runV2('codex')
    const assess = observed.steps.find((step) => step.node === 'assess-round')!
    const requiredCi = { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
    const head = observed.world.remote
    const context: Parameters<typeof readyPush>[1] = {
      nodeId: 'ready-push',
      action: 'vinaya.v2-ready-push',
      results: {
        'assess-round': {
          kind: 'mechanical',
          nodeId: assess.node,
          action: 'harness.assess-round',
          command: 'harness.assess-round',
          exitCode: assess.exitCode,
          stdout: assess.stdout,
          stderr: '',
          durationMs: 0
        }
      }
    }
    let remote = head
    const unexpected = (): never => {
      throw new Error('unexpected action while checking the ready ref')
    }
    const task: Parameters<typeof readyPush>[0] = {
      issueNumber: TASK,
      flow: 'v2',
      branch: 'task/test/1',
      runtimeDir: observed.world.runtimeDir,
      worktreePath: observed.world.worktree,
      checkProgram: 'vinaya-check',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      verdicts: unexpected,
      publish: unexpected,
      buildVerdict: unexpected,
      loopState: decodeLoopState(JSON.stringify(JSON.parse(assess.stdout).state)),
      reviewRound: () => 1,
      remoteHead: () => remote,
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      bound: { discardHeldVerdicts: () => {} },
      v2: {
        stagedPullRequest: unexpected,
        findOpenPullRequest: unexpected,
        openPullRequest: unexpected,
        endStoragePushes: unexpected,
        requiredCiPolicy: () => requiredCi,
        runReadyGate: () => ({ passed: true, output: '', selection: null, failed: [], wallMs: 1 }),
        verifyReadyHead: () => remote
      }
    }
    const ready = JSON.parse((await readyPush(task, context)).stdout)
    expect(ready).toMatchObject({ outcome: 'passed', head, requiredCi: { ...requiredCi, head } })
    task.v2!.runReadyGate = () => {
      remote = 'different'
      return { passed: true, output: '', selection: null, failed: [], wallMs: 1 }
    }
    const moved = JSON.parse((await readyPush(task, context)).stdout)
    expect(moved).toMatchObject({ outcome: 'refused', sendBack: { kind: 'ready-refused' } })
    expect(moved.sendBack.detail).toContain('now holds different')
    expect(moved.requiredCi).toBeUndefined()
    const opening = JSON.parse((await openPullRequestStep(task, context)).stdout)
    expect(opening.sendBack.detail).toContain('before opening the pull request')
  })

  for (const vendor of ['claude', 'codex'] as const) {
    test(`${vendor}: the file-level test rule clears a flaky-only refusal and keeps every other one`, async () => {
      const observed = await runV2(vendor)
      const assess = observed.steps.find((step) => step.node === 'assess-round')!
      const head = observed.world.remote
      const context: Parameters<typeof readyPush>[1] = {
        nodeId: 'ready-push',
        action: 'vinaya.v2-ready-push',
        results: {
          'assess-round': {
            kind: 'mechanical',
            nodeId: assess.node,
            action: 'harness.assess-round',
            command: 'harness.assess-round',
            exitCode: assess.exitCode,
            stdout: assess.stdout,
            stderr: '',
            durationMs: 0
          }
        }
      }
      const unexpected = (): never => {
        throw new Error('unexpected action while ruling the failing files')
      }
      const gate = (over: Record<string, unknown> = {}): ReadyGateResult =>
        ({
          passed: false,
          output: '',
          selection: {
            version: 1,
            head,
            selected: ['/repo/pkg/a.test.ts'],
            mode: 'full',
            fullCount: 1,
            native: {
              base: 'b'.repeat(40),
              baseKind: 'merge-base',
              groups: [{ tests: ['pkg/a.test.ts'], runner: 'bun', cwd: '.' }]
            }
          },
          failed: ['/repo/pkg/a.test.ts'],
          wallMs: 1,
          ...over
        }) as unknown as ReadyGateResult
      const ruling = (classification: 'flaky' | 'blocking' | 'pre-existing', over: Record<string, unknown> = {}) =>
        ({
          head,
          baseCommit: 'b'.repeat(40),
          files: [{ test: 'pkg/a.test.ts', classification, reason: 'ruled', names: ['case one'] }],
          ...over
        }) as unknown as ReadyFailureRuling
      let ruled = 0
      const task = {
        issueNumber: TASK,
        flow: 'v2',
        branch: 'task/test/1',
        runtimeDir: observed.world.runtimeDir,
        worktreePath: observed.world.worktree,
        checkProgram: 'vinaya-check',
        developerContext: { knownFindingIds: [], requiredSources: [] },
        verdicts: unexpected,
        publish: unexpected,
        buildVerdict: unexpected,
        loopState: decodeLoopState(JSON.stringify(JSON.parse(assess.stdout).state)),
        reviewRound: () => 1,
        remoteHead: () => head,
        readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
        bound: { discardHeldVerdicts: () => {} },
        v2: {
          stagedPullRequest: unexpected,
          findOpenPullRequest: unexpected,
          openPullRequest: unexpected,
          endStoragePushes: unexpected,
          runReadyGate: () => gate(),
          classifyReadyFailures: () => {
            ruled++
            return ruling('flaky')
          },
          verifyReadyHead: () => head
        }
      } as unknown as Parameters<typeof readyPush>[0]
      const run = async () => JSON.parse((await readyPush(task, context)).stdout)
      // Flaky only: ready, no send-back, the ruling kept with its head and base.
      const flaky = await run()
      expect(flaky).toMatchObject({ outcome: 'passed', head, failureRuling: { head, baseCommit: 'b'.repeat(40) } })
      expect(flaky.sendBack).toBeNull()
      expect(flaky.failureRuling.files[0]).toMatchObject({ test: 'pkg/a.test.ts', classification: 'flaky' })
      // One blocking file keeps the refusal, and the send-back names the rule's ruling.
      task.v2!.classifyReadyFailures = () =>
        ruling('blocking', {
          files: [{ test: 'pkg/a.test.ts', classification: 'blocking', reason: 'it failed again at the head' }]
        })
      const blocking = await run()
      expect(blocking).toMatchObject({ outcome: 'refused', sendBack: { kind: 'ready-refused' } })
      expect(blocking.sendBack.detail).toContain('blocking (it failed again at the head)')
      // A ruling made at another head, or leaving a failing file unruled, never clears the refusal.
      task.v2!.classifyReadyFailures = () => ruling('flaky', { head: 'different' })
      expect((await run()).outcome).toBe('refused')
      task.v2!.classifyReadyFailures = () => ruling('flaky', { files: [] })
      expect((await run()).outcome).toBe('refused')
      // A failure the hook could not attribute, or a selected file nothing ran, is never ruled.
      ruled = 0
      task.v2!.classifyReadyFailures = () => {
        ruled++
        return ruling('flaky')
      }
      task.v2!.runReadyGate = () => gate({ failed: 'all' })
      expect((await run()).outcome).toBe('refused')
      task.v2!.runReadyGate = () => gate({ unreported: ['/repo/pkg/b.test.ts'] })
      expect((await run()).outcome).toBe('refused')
      expect(ruled).toBe(0)
      // A rule that throws leaves the refusal as it was.
      task.v2!.runReadyGate = () => gate()
      task.v2!.classifyReadyFailures = () => {
        throw new Error('no worktree')
      }
      expect((await run()).outcome).toBe('refused')
    })
  }

  test('a head moved after approval is refused without running the tests, and goes back through review', async () => {
    let moved = false
    const observed = await runV2('claude', {
      after: {
        'assess-round': (world) => {
          if (moved) return
          moved = true
          world.commit(true)
        }
      }
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(observed.spawns['code-reviewer']).toBe(2)
    // The moved head never reached the hook: the only ready run is the one after the second approval.
    expect(observed.world.readyRuns).toHaveLength(1)
    const refused = observed.steps.find(
      (step) => step.node === 'ready-push' && step.stdout.includes('not the approved head')
    )
    expect(refused).toBeDefined()
  })

  test('uncommitted changes after approval are refused without running the tests', async () => {
    let dirtied = false
    const observed = await runV2('claude', {
      after: {
        'assess-round': (world) => {
          if (dirtied) return
          dirtied = true
          writeFileSync(join(world.worktree, 'stray.ts'), 'export const stray = 1\n')
        }
      },
      developer: (_attempt, world) => ({
        output: confident(90),
        act: () => {
          rmSync(join(world.worktree, 'stray.ts'), { force: true })
          world.commit(true)
          world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
          world.remoteAfterTurn.push(world.remote)
        }
      })
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyRuns).toHaveLength(1)
    const refused = observed.steps.find(
      (step) => step.node === 'ready-push' && step.stdout.includes('uncommitted changes')
    )
    expect(refused).toBeDefined()
  })
})

describe('a ready push past its deadline', () => {
  test('pauses for a person naming the limit and the selected files, with no send-back and no Developer turn', async () => {
    const observed = await runV2('claude', {
      policy: { readyPushTimeoutMinutes: 45 },
      readyTimesOut: () => true
    })
    expect(observed.outcome).toBe('pause:ready_push_failed')
    expect(observed.trace.pauseReason).toBe('ready_push_failed')
    expect(observed.world.readyRuns).toEqual([ALL_TESTS])
    expect(observed.spawns.developer).toBe(1)
    const [timedOut] = records(observed, 'ready-push')
    expect(timedOut?.outcome).toBe('timed-out')
    expect(timedOut?.sendBack ?? null).toBeNull()
    expect(timedOut?.readyPushFailures).toBe(0)
    expect(timedOut?.decision).toMatchObject({
      type: 'pause',
      reason: 'ready_push_failed',
      detail: expect.stringContaining(`${ALL_TESTS.length} selected test files at its 45-minute limit`)
    })
  })

  test('names the default limit when the policy sets none', async () => {
    const observed = await runV2('claude', { readyTimesOut: () => true })
    expect(records(observed, 'ready-push')[0]?.decision).toMatchObject({
      detail: expect.stringContaining('at its 20-minute limit')
    })
  })

  test('a real test failure is still sent back with its failing lines', async () => {
    const observed = await runV2('claude', { failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []) })
    expect(observed.outcome).toBe('completed')
    const [refused] = records(observed, 'ready-push')
    expect(refused?.outcome).toBe('refused')
    expect(refused?.sendBack).toMatchObject({ kind: 'ready-refused' })
    expect(observed.prompts.developer[1]).toContain('/repo/b.test.ts')
  })
})

describe('the loop writes the Evidence block', () => {
  test('retries a transient failure once and logs the failed attempt', async () => {
    const observed = await runV2('claude', {
      evidenceResult: (attempt) =>
        attempt === 1 ? { ok: false, reason: 'forge unavailable', retryable: true } : { ok: true }
    })
    expect(observed.world.evidenceWrites).toHaveLength(2)
    expect(observed.world.evidenceWaits).toEqual([1000])
    expect(observed.world.evidenceLogs).toEqual([`Evidence write for pull request #${PR} failed: forge unavailable`])
    expect(records(observed, 'read-ci-once')[0]?.evidence).toBe('written')
    expect(observed.outcome).not.toBe('pause:infrastructure')
  })

  test('does not retry a policy refusal and pauses before the CI read', async () => {
    const observed = await runV2('claude', {
      evidenceResult: () => ({ ok: false, reason: 'policy_refusal', retryable: false })
    })
    expect(observed.world.evidenceWrites).toHaveLength(1)
    expect(observed.world.evidenceWaits).toEqual([])
    expect(observed.world.evidenceLogs).toEqual([`Evidence write for pull request #${PR} failed: policy_refusal`])
    expect(observed.outcome).toBe('pause:infrastructure')
    const refused = observed.steps.filter((step) => step.node === 'read-ci-once')
    expect(refused).toHaveLength(1)
    expect(refused[0]?.stdout).toContain(`pull request #${PR}`)
    expect(refused[0]?.stdout).toContain(observed.world.remote)
    expect(refused[0]?.stdout).toContain('policy_refusal')
    expect(records(observed, 'read-ci-once')).toHaveLength(0)
    expect(observed.world.ciReads).toBe(0)
    expect(observed.spawns.developer).toBe(1)
  })

  test('carries a reason naming Test Plan commands with no green receipt into the pause', async () => {
    const reason = 'these Test Plan commands hold no green receipt at head:\nbun test a.test.ts'
    const observed = await runV2('claude', { evidenceResult: () => ({ ok: false, reason, retryable: false }) })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.steps.find((step) => step.node === 'read-ci-once')?.stdout).toContain(
      'these Test Plan commands hold no green receipt at head: bun test a.test.ts'
    )
  })

  test('a continued run writes the Evidence for the open pull request, then reads CI', async () => {
    let healed = false
    const observed = await runV2('claude', {
      evidenceResult: () => (healed ? { ok: true } : { ok: false, reason: 'policy_refusal', retryable: false }),
      continueAfterPause: {
        beforeResume: () => {
          healed = true
        }
      }
    })
    expect(observed.driverLegs).toBe(2)
    expect(observed.world.evidenceWrites).toEqual([
      { pr: PR, head: observed.world.remote },
      { pr: PR, head: observed.world.remote }
    ])
    expect(observed.world.ciReads).toBe(1)
    expect(observed.world.prsOpened).toBe(1)
    expect(observed.published).toHaveLength(1)
    expect(observed.spawns.developer).toBe(1)
    expect(records(observed, 'read-ci-once')[0]?.evidence).toBe('written')
  })

  test('pauses after the single retry, logging both attempts', async () => {
    const observed = await runV2('claude', {
      evidenceResult: (attempt) => ({ ok: false, reason: `forge failure ${attempt}`, retryable: true })
    })
    expect(observed.world.evidenceWrites).toHaveLength(2)
    expect(observed.world.evidenceWaits).toEqual([1000])
    expect(observed.world.evidenceLogs).toEqual([
      `Evidence write for pull request #${PR} failed: forge failure 1`,
      `Evidence write for pull request #${PR} failed: forge failure 2`
    ])
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.steps.find((step) => step.node === 'read-ci-once')?.stdout).toContain('forge failure 2')
    expect(observed.world.ciReads).toBe(0)
    expect(observed.spawns.developer).toBe(1)
  })

  test('retries a thrown forge failure without sleeping in the fake world', async () => {
    const observed = await runV2('claude', {
      evidenceResult: (attempt) => {
        if (attempt === 1) throw new Error('forge threw\nretry later')
        return { ok: true }
      }
    })
    expect(observed.world.evidenceWrites).toHaveLength(2)
    expect(observed.world.evidenceWaits).toEqual([1000])
    expect(observed.world.evidenceLogs).toEqual([
      `Evidence write for pull request #${PR} failed: forge threw retry later`
    ])
    expect(records(observed, 'read-ci-once')[0]?.evidence).toBe('written')
  })

  test('before the CI read, for the head the ready push passed; every ready push gets the run signal', async () => {
    const observed = await runV2('claude')
    expect(observed.world.evidenceWrites).toEqual([{ pr: PR, head: observed.world.remote }])
    expect(records(observed, 'read-ci-once')[0]?.evidence).toBe('written')
    expect(observed.world.readySignals).toEqual([true])
  })
})

describe('the opened body carries the ready push command as its Test Plan line', () => {
  test('so the Evidence write reuses that run instead of running the tests again', async () => {
    const body = ['## Test plan', '', '```', 'bun test other.test.ts → passes', '```', ''].join('\n')
    const observed = await runV2('claude', {
      after: {
        'ready-push': (world) => {
          world.staged = { title: 'Feat(x): y', body }
        }
      }
    })
    expect(observed.world.openedBodies).toHaveLength(1)
    expect(observed.world.openedBodies[0]).toContain(readyTestPlanCommand(ALL_TESTS, observed.world.worktree))
    expect(observed.world.openedBodies[0]).not.toContain('other.test.ts')
  })
})

describe('Log rounds follow review rounds', () => {
  function expectReviewRounds(observed: Awaited<ReturnType<typeof runV2>>) {
    expect(observed.outcome).toBe('completed')
    const loop = observed.rawEvents.filter((event) => event.kind === 'dev_review_loop')
    expect(loop.filter((event) => event.event === 'round_ended').map((event) => event.round)).toEqual([1, 2])
    const checks = loop.filter((event) => event.event === 'local_checks_run')
    expect(checks.map((event) => event.round)).toEqual([1, 2])
    for (const round of [1, 2]) {
      const start = loop.findIndex(
        (event) => event.event === 'phase_time' && event.step === 'develop' && event.round === round
      )
      expect(start).toBeGreaterThanOrEqual(0)
      const next = loop.findIndex(
        (event, index) =>
          index > start && event.event === 'phase_time' && event.step === 'develop' && event.round === round + 1
      )
      const events = loop.slice(start, next < 0 ? undefined : next).filter((event) => typeof event.round === 'number')
      expect(events.length).toBeGreaterThan(0)
      expect([...new Set(events.map((event) => event.round))]).toEqual([round])
    }
  }

  test('validation re-dispatch keeps round 1 and the next review round is round 2', async () => {
    const observed = await runV2('claude', {
      developer: (attempt, world) =>
        attempt === 1
          ? {
              act: () => {
                world.commit(true)
                world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
              }
            }
          : attempt === 2
            ? { output: confident(90) }
            : undefined,
      reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
    })
    expect(observed.spawns.developer).toBe(3)
    expect(
      observed.steps.filter((step) => step.node === 'validate-developer-output' && step.exitCode !== 0)
    ).toHaveLength(1)
    expectReviewRounds(observed)
  })

  test('successful tool-host loss keeps the review round without replay after a validation retry', async () => {
    const observed = await runV2('claude', {
      developer: (attempt, world) =>
        attempt === 1
          ? {
              act: () => {
                world.commit(true)
                world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
              }
            }
          : attempt === 2
            ? { output: confident(90) }
            : undefined,
      loseDeveloperToolsAt: 3,
      reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
    })
    expect(observed.spawns.developer).toBe(3)
    expect(observed.steps.filter((step) => step.node === 'validate-developer-output')).toHaveLength(3)
    expectReviewRounds(observed)
  })
})

for (const agent of AGENTS) {
  describe(`ready-push failures have their own budget (${agent})`, () => {
    test('two refused ready pushes after approval at the review cap still get fresh Developer turns', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 2 },
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve'),
        failingTests: (attempt) => (attempt <= 2 ? ['/repo/b.test.ts'] : [])
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(4)
      expect(observed.world.readyRuns).toHaveLength(3)
      expect(observed.trace.pauseReason ?? null).toBeNull()
    })
    test('approved CI repairs never spend the review ceiling before three ready-push failures', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 1 },
        ci: ['red'],
        failingTests: (attempt) => (attempt >= 5 ? ['/repo/b.test.ts'] : [])
      })
      expect(observed.outcome).toBe('pause:ready_push_failed')
      expect(observed.trace.pauseReason).toBe('ready_push_failed')
      expect(records(observed, 'read-ci-once')).toHaveLength(4)
      expect(observed.world.readyRuns).toHaveLength(7)
      expect(observed.spawns.developer).toBe(7)
      expect(observed.spawns['code-reviewer']).toBe(7)
      expect(
        observed.rawEvents.filter((event) => event.event === 'round_ended').every((event) => event.round === 1)
      ).toBe(true)
      expect(records(observed, 'ready-push').at(-1)?.readyPushFailures).toBe(3)
    }, 120_000)
    test('requested changes still pause at the configured review ceiling', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 1 },
        reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('pause:max_rounds')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.world.readyRuns).toHaveLength(0)
    })
    test('the third consecutive ready-push failure pauses by name with its failing files', async () => {
      const observed = await runV2(agent, { policy: { maxRounds: 1 }, failingTests: () => ['/repo/b.test.ts'] })
      expect(observed.outcome).toBe('pause:ready_push_failed')
      expect(observed.trace.pauseReason).toBe('ready_push_failed')
      expect(observed.world.readyRuns).toHaveLength(3)
      expect(observed.spawns.developer).toBe(3)
      expect(records(observed, 'ready-push').at(-1)?.decision).toMatchObject({
        type: 'pause',
        reason: 'ready_push_failed',
        detail: expect.stringContaining('/repo/b.test.ts')
      })
    })
  })
}

test('approved repairs whose CI never turns green pause by name, never as max_rounds', async () => {
  const observed = await runV2('claude', { policy: { maxRounds: 1, maxTaskMinutes: 0 }, ci: ['red'] })
  expect(observed.outcome).toBe('exhausted')
  expect(exhaustedPause('v2').reason).toBe('approved_repairs_spent')
  expect(exhaustedPause('v1').reason).toBe('max_rounds')
  expect(observed.rawEvents.filter((event) => event.event === 'round_ended').every((event) => event.round === 1)).toBe(
    true
  )
}, 60_000)

test('approved CI repairs remain bounded by the configured active-time budget', async () => {
  const clock = { elapsedMs: 0, byPhaseMs: {} }
  const observed = await runV2('claude', {
    policy: { maxRounds: 1, maxTaskMinutes: 1 },
    ci: ['red'],
    clock,
    after: {
      'read-ci-once': () => {
        clock.elapsedMs += 30001
      }
    }
  })
  expect(observed.outcome).toBe('pause:time_budget')
  expect(records(observed, 'read-ci-once')).toHaveLength(2)
  expect(observed.world.readyRuns).toHaveLength(2)
})

test('version 2 policy budgets are independent of dispatch counts and version 1 ceilings stay unchanged', () => {
  for (const flow of ['v1', 'v2'] as const) {
    const loaded = loadProcess(resolve(import.meta.dir, '../../..'), { flow })
    const rendered = withPolicyCeilings(loaded, fixtureDir('ceilings-'), 2)
    const parsed = parse(readFileSync(rendered.flowPath, 'utf8')) as {
      steps: Array<{ decision?: { max_revisions: number } }>
    }
    const ceilings = parsed.steps.flatMap((step) => (step.decision ? [step.decision.max_revisions] : []))
    expect(ceilings.length).toBeGreaterThan(0)
    expect(new Set(ceilings)).toEqual(new Set([flow === 'v2' ? 2 + V2_APPROVED_REPAIR_ALLOWANCE : 2]))
  }
})

test('the repair turn names the failed files and the ready-hook contract', async () => {
  const observed = await runV2('claude', { failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []) })
  expect(observed.outcome).toBe('completed')
  const prompt = observed.prompts.developer[1] ?? ''
  expect(prompt).toContain('/repo/b.test.ts')
  expect(prompt).toContain('selected test files on the approved head')
  expect(prompt).toContain("repository's pre-push hook in ready mode")
  expect(prompt).not.toContain('deadline')
  expect(prompt).toContain('Run the named failing files before publishing')
})

test('each round duration includes Developer and reviewer time rather than just local checks', async () => {
  let now = 1000
  const observed = await runV2('claude', {
    now: () => now,
    reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve'),
    after: {
      'validate-developer-output': () => {
        now += 60000
      },
      'assess-gate': () => {
        now += 2000
      },
      'validate-reviewer-outputs': () => {
        now += 30000
      }
    }
  })
  expect(observed.outcome).toBe('completed')
  const rounds = observed.rawEvents.filter((event) => event.event === 'round_ended')
  expect(rounds.map((event) => [event.round, event.wall_ms])).toEqual([
    [1, 92000],
    [2, 92000]
  ])
})

test('a restarted driver measures the round from its checkpointed start', async () => {
  let now = 1000
  const observed = await runV2('claude', {
    now: () => now,
    restartAfter: {
      step: 'dispatch-reviewers',
      beforeResume: () => {
        now += 120000
      }
    },
    after: {
      'validate-developer-output': () => {
        now += 60000
      },
      'assess-gate': () => {
        now += 2000
      },
      'validate-reviewer-outputs': () => {
        now += 30000
      }
    }
  })
  expect(observed.driverLegs).toBe(2)
  expect(observed.outcome).toBe('completed')
  expect(observed.spawns.developer).toBe(1)
  expect(
    observed.rawEvents.filter((event) => event.event === 'round_ended').map((event) => [event.round, event.wall_ms])
  ).toEqual([[1, 212000]])
})

test("a paused round's duration leaves out the time the run was halted", async () => {
  let now = 1000
  let developerOutputReads = 0
  const observed = await runV2('claude', {
    now: () => now,
    continueAfterPause: {
      resumes: 2,
      beforeResume: (pause) => {
        // The two measured pauses: an infrastructure pause, then one for the Principal.
        now += pause === 1 ? 1332000 : 1637000
      }
    },
    after: {
      'validate-developer-output': () => {
        developerOutputReads += 1
        // The step runs again after each pause; only its first run does work, and its first two runs throw.
        if (developerOutputReads === 1) now += 1000000
        if (developerOutputReads <= 2) throw new Error('the forge connection dropped')
      },
      'validate-reviewer-outputs': () => {
        now += 1913000
      }
    }
  })
  expect(observed.driverLegs).toBe(3)
  expect(observed.outcome).toBe('completed')
  const ended = observed.rawEvents.filter((event) => event.event === 'round_ended' && event.round === 1)
  // Work took 48m33s; the round sat 22m12s and 27m17s in pauses, so it reads 2,913,000 and not 5,882,000.
  expect(ended.at(-1)?.wall_ms).toBe(2913000)
})

for (const agent of ['claude', 'codex'] as const)
  for (const moved of ['objectives', 'brief'] as const)
    test(`${moved} that moved while the reviewers ran are continued with two fresh ${agent} reviewers on one new manifest, publishing once`, async () => {
      const observed = await runV2(agent, {
        reviewer: (role, attempt, world, prompt) =>
          role === 'security-reviewer' && attempt === 1
            ? {
                output: review(role, prompt, world, false),
                act: () => {
                  if (moved === 'objectives') world.objectives.push({ id: 'O2', text: 'Also do this.' })
                  else world.briefNote = '\nA superseding note.\n'
                }
              }
            : 'approve',
        continueAfterPause: { beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      // Both reviewers ran again: the first dispatch's verdicts were discarded, never held.
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(observed.spawns['security-reviewer']).toBe(2)
      const dispatches = records(observed, 'dispatch-reviewers')
      expect(dispatches).toHaveLength(2)
      const [before, after] = dispatches
      const field = moved === 'objectives' ? 'objectivesVersion' : 'briefHash'
      expect(after?.inputs.manifest[field]).not.toBe(before?.inputs.manifest[field])
      // The held and published verdicts are bound to the second manifest alone, and each effect lands once.
      expect(observed.published).toHaveLength(1)
      expect(observed.published[0]?.manifest).toEqual(after?.inputs.manifest)
      expect(observed.published[0]?.manifest).not.toEqual(before?.inputs.manifest)
    })

for (const ci of [['green'], ['red', 'green']] as Array<Array<'green' | 'red'>>) {
  test(`verdicts precede each approved head's CI read without a final duplicate (${ci.join(',')})`, async () => {
    const readHeads: string[] = []
    const observed = await runV2('claude', {
      ci,
      after: {
        'read-ci-once': (world) => {
          expect(world.verdictHeads).toContain(world.remote)
          readHeads.push(world.remote)
        }
      }
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.verdictHeads).toEqual(readHeads)
    expect(observed.published).toHaveLength(ci.length)
    expect(new Set(readHeads).size).toBe(ci.length)
  })
}

test('publication effects bind to each approved head without changing legacy identities', () => {
  for (const kind of ['reviewer-verdict', 'security-verdict', 'summary'] as const) {
    const first = { round: 1, expectedHead: 'head-one', headScopedEffects: true }
    expect(publicationEffectKey(first, kind)).toBe(publicationEffectKey({ ...first }, kind))
    expect(publicationEffectKey(first, kind)).not.toBe(
      publicationEffectKey({ ...first, expectedHead: 'head-two' }, kind)
    )
    expect(publicationEffectKey({ round: 1, expectedHead: 'anything' }, kind)).toBe(`1-${kind}`)
  }
})

test('the first record after a ready-push pause, written on resume, starts a fresh failure count', async () => {
  const observed = await runV2('codex', { policy: { maxRounds: 1 }, failingTests: () => ['/repo/b.test.ts'] })
  const paused = records(observed, 'ready-push').at(-1) as Record<string, unknown>
  expect(paused.readyPushFailures).toBe(3)
  const results = { 'ready-push': { stdout: JSON.stringify(paused) } } as unknown as Parameters<typeof latestRecord>[0]
  const resumed = JSON.parse(recordOutput(results, decodeLoopState(JSON.stringify(paused.state)), {})) as {
    readyPushFailures?: number
  }
  expect(resumed.readyPushFailures).toBe(0)
})

test('a ready-push pause leaves no held approval that resume could publish', async () => {
  const observed = await runV2('codex', { policy: { maxRounds: 1 }, failingTests: () => ['/repo/b.test.ts'] })
  expect(observed.outcome).toBe('pause:ready_push_failed')
  for (const role of ['reviewer', 'security'] as const)
    expect(existsSync(heldVerdictPath(observed.world.runtimeDir, TASK, 1, role))).toBe(false)
})

const stopLine = (part: string) =>
  `vinaya pre-push: the ${part} step stopped this push — its findings are printed above; with none above it did not start, so install the dependencies and try again`
const slowOutput = [
  '✓ doc-claims: pass (210ms)',
  '✗ doc-coverage: timeout (11004ms)',
  '✗ surface-scope: timeout (11011ms)',
  '✗ prose: fail (40ms) — advisory',
  stopLine('checks')
].join('\n')
const checksOutput = (...marks: string[]) => [...marks, stopLine('checks')].join('\n')

const finding = (check: string, message: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ schema: 1, check, severity: 'error', message, agent_recovery_prompt: 'x', ...extra })
const noAnswer = finding('coherence', 'coherence severity:infra — Milestone index unavailable for o/r: HTTP 502')
const warning = finding('coherence', 'one older tranche was not read', { severity: 'warning' })
const silentMark = '✗ coherence: fail (900ms)'
const silentOutput = checksOutput(noAnswer, warning, silentMark)

describe('a push only a silent host stopped', () => {
  const firstOnly = (output: string) => (attempt: number) => (attempt === 1 ? output : null)

  const expectMadeOnceMore = async (output: string) => {
    const observed = await runV2('claude', { hookRefuses: firstOnly(output) })
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyHeads).toHaveLength(2)
    expect(new Set(observed.world.readyHeads).size).toBe(1)
    expect(observed.spawns.developer).toBe(1)
    expect(observed.spawns['code-reviewer']).toBe(1)
    expect(observed.spawns['security-reviewer']).toBe(1)
    expect(records(observed, 'ready-push').map((r) => r.outcome)).toEqual(['passed'])
    return observed
  }

  test('is made once more on the same commit, a warning of the same check beside it', async () => {
    const observed = await expectMadeOnceMore(silentOutput)
    const logged = observed.world.evidenceLogs.filter((line) => line.includes('GitHub gave no answer'))
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('coherence')
  })

  test('is made once more when another check ran out of time', async () => {
    await expectMadeOnceMore(checksOutput(noAnswer, silentMark, '✗ doc-coverage: timeout (11004ms)'))
  })

  test('twice the same way pauses as infrastructure, the code host unreadable and no failure counted', async () => {
    const observed = await runV2('claude', {
      hookRefuses: () => checksOutput(noAnswer, silentMark, '✗ doc-coverage: timeout (11004ms)')
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.world.readyHeads).toHaveLength(2)
    expect(observed.spawns.developer).toBe(1)
    const [paused] = records(observed, 'ready-push')
    expect(paused?.outcome).toBe('checks-unanswered')
    expect(paused?.readyPushFailures).toBe(0)
    expect(paused?.sendBack ?? null).toBeNull()
    const detail = (paused?.decision as { detail?: string } | undefined)?.detail
    expect(detail).toContain('GitHub gave no answer')
    expect(detail).toContain('coherence')
    expect(detail).toContain('doc-coverage')
    expect(observed.rawEvents.filter((event) => event.event === 'paused')).toEqual([
      expect.objectContaining({ reason_code: 'infrastructure', cause: 'forge-unreadable' })
    ])
  })

  test('the retry after that pause pushes the same commit with no new review', async () => {
    let healed = false
    const observed = await runV2('claude', {
      hookRefuses: () => (healed ? null : silentOutput),
      continueAfterPause: {
        beforeResume: () => {
          healed = true
        }
      }
    })
    expect(observed.driverLegs).toBe(2)
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyHeads).toHaveLength(3)
    expect(new Set(observed.world.readyHeads).size).toBe(1)
    expect(observed.spawns.developer).toBe(1)
    expect(observed.spawns['code-reviewer']).toBe(1)
    expect(observed.spawns['security-reviewer']).toBe(1)
  })

  const sentBack: [string, string][] = [
    [
      'a second failed check with an ordinary error',
      checksOutput(noAnswer, silentMark, finding('surface-scope', 'a path is outside'), '✗ surface-scope: fail (1ms)')
    ],
    [
      'a check with one silent and one ordinary error',
      checksOutput(noAnswer, finding('coherence', 'a real finding'), silentMark)
    ],
    ['a check with no error line', checksOutput(noAnswer, silentMark, '✗ surface-scope: fail (1ms)')],
    [
      'an error that waits for a person',
      checksOutput(finding('coherence', 'coherence severity:infra — no answer', { pending: true }), silentMark)
    ],
    [
      'an error that quotes the words later in its text',
      checksOutput(finding('coherence', 'loop.md claims `severity:infra`, which the file does not hold'), silentMark)
    ],
    ['a silent advisory check alone beside an ordinary stop', checksOutput(noAnswer, `${silentMark} — advisory`)]
  ]
  for (const [name, output] of sentBack) {
    test(`${name} sends the change back after one push`, async () => {
      const observed = await runV2('claude', { hookRefuses: firstOnly(output) })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(records(observed, 'ready-push').map((r) => r.outcome)).toEqual(['refused', 'passed'])
      expect(observed.world.readyHeads).toHaveLength(2)
      expect(new Set(observed.world.readyHeads).size).toBe(2)
    })
  }
})

describe('a push only slow checks stopped', () => {
  const firstOnly = (output: string) => (attempt: number) => (attempt === 1 ? output : null)

  test('is made once more, and passing it finishes the run with no Developer turn', async () => {
    const observed = await runV2('claude', { hookRefuses: firstOnly(slowOutput) })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(1)
    expect(observed.world.readyHeads).toHaveLength(2)
    expect(new Set(observed.world.readyHeads).size).toBe(1)
    expect(records(observed, 'ready-push').map((r) => r.outcome)).toEqual(['passed'])
    const logged = observed.world.evidenceLogs.filter((line) => line.includes('ran out of their time'))
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('doc-coverage, surface-scope')
    expect(logged[0]).not.toContain('prose')
  })

  test('stopped the same way twice pauses as infrastructure, naming the checks, with no failure counted', async () => {
    const observed = await runV2('claude', { hookRefuses: () => slowOutput })
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(observed.spawns.developer).toBe(1)
    expect(observed.world.readyHeads).toHaveLength(2)
    const [paused] = records(observed, 'ready-push')
    expect(paused?.outcome).toBe('checks-timed-out')
    expect(paused?.readyPushFailures).toBe(0)
    expect(paused?.sendBack ?? null).toBeNull()
    expect(paused?.decision).toMatchObject({
      type: 'pause',
      reason: 'infrastructure',
      detail: expect.stringContaining('doc-coverage, surface-scope')
    })
  })

  test('a retry after that pause pushes the same head again with no new review', async () => {
    let healed = false
    const observed = await runV2('claude', {
      hookRefuses: () => (healed ? null : slowOutput),
      continueAfterPause: {
        beforeResume: () => {
          healed = true
        }
      }
    })
    expect(observed.driverLegs).toBe(2)
    expect(observed.outcome).toBe('completed')
    expect(observed.world.readyHeads).toHaveLength(3)
    expect(new Set(observed.world.readyHeads).size).toBe(1)
    expect(observed.spawns.developer).toBe(1)
    expect(observed.spawns['code-reviewer']).toBe(1)
    expect(observed.spawns['security-reviewer']).toBe(1)
  })

  test('a check that failed beside one that ran out of time goes to the Developer after one push', async () => {
    const observed = await runV2('claude', {
      hookRefuses: firstOnly(checksOutput('✗ doc-coverage: timeout (11004ms)', '✗ surface-scope: fail (12ms)'))
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    // One refused push, then the passing one of the Developer's fix.
    expect(records(observed, 'ready-push').map((r) => r.outcome)).toEqual(['refused', 'passed'])
    expect(observed.world.readyHeads).toHaveLength(2)
    expect(new Set(observed.world.readyHeads).size).toBe(2)
  })

  test('a check that errored is no reason to push again', async () => {
    const observed = await runV2('claude', {
      hookRefuses: firstOnly(checksOutput('✗ doc-coverage: timeout (11004ms)', '✗ surface-scope: error (12ms)'))
    })
    expect(observed.spawns.developer).toBe(2)
    expect(new Set(observed.world.readyHeads).size).toBe(2)
  })

  test('an advisory check that ran out of time never leads to a repeat', async () => {
    const observed = await runV2('claude', {
      hookRefuses: firstOnly(checksOutput('✗ prose: timeout (11004ms) — advisory'))
    })
    expect(observed.spawns.developer).toBe(2)
    expect(new Set(observed.world.readyHeads).size).toBe(2)
    expect(observed.world.evidenceLogs.filter((line) => line.includes('ran out of their time'))).toEqual([])
  })

  test('a second push that stops another way is routed by what it shows', async () => {
    const observed = await runV2('claude', {
      hookRefuses: (attempt) =>
        attempt === 1 ? slowOutput : attempt === 2 ? checksOutput('✗ surface-scope: fail (12ms)') : null
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(observed.prompts.developer[1]).toContain('Failed checks: surface-scope.')
  })

  test('a cancelled run makes no second push', async () => {
    const observed = await runV2('claude')
    const assess = observed.steps.find((step) => step.node === 'assess-round')!
    const head = observed.world.remote
    const cancel = new AbortController()
    let pushes = 0
    const unexpected = (): never => {
      throw new Error('unexpected action after a cancel')
    }
    const context: Parameters<typeof readyPush>[1] = {
      nodeId: 'ready-push',
      action: 'vinaya.v2-ready-push',
      signal: cancel.signal,
      results: {
        'assess-round': {
          kind: 'mechanical',
          nodeId: assess.node,
          action: 'harness.assess-round',
          command: 'harness.assess-round',
          exitCode: assess.exitCode,
          stdout: assess.stdout,
          stderr: '',
          durationMs: 0
        }
      }
    }
    const task: Parameters<typeof readyPush>[0] = {
      issueNumber: TASK,
      flow: 'v2',
      branch: 'task/test/1',
      runtimeDir: observed.world.runtimeDir,
      worktreePath: observed.world.worktree,
      checkProgram: 'vinaya-check',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      verdicts: unexpected,
      publish: unexpected,
      buildVerdict: unexpected,
      loopState: decodeLoopState(JSON.stringify(JSON.parse(assess.stdout).state)),
      reviewRound: () => 1,
      remoteHead: () => head,
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      v2: {
        stagedPullRequest: unexpected,
        findOpenPullRequest: unexpected,
        openPullRequest: unexpected,
        endStoragePushes: unexpected,
        runReadyGate: () => {
          pushes += 1
          cancel.abort()
          return { passed: false, output: slowOutput, selection: null, failed: 'all', wallMs: 1 }
        }
      }
    }
    await expect(readyPush(task, context)).rejects.toThrow()
    expect(pushes).toBe(1)
  })
})

describe('a refused ready push names the part that refused', () => {
  const sentBackWith = async (output: string) => {
    const observed = await runV2('claude', { hookRefuses: (attempt) => (attempt === 1 ? output : null) })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    return observed.prompts.developer[1] ?? ''
  }
  const namesNoTest = (prompt: string) => {
    expect(prompt).not.toContain('the selected tests failed')
    expect(prompt).not.toContain('Run the named failing files')
    expect(prompt).not.toContain('run the full selection')
  }

  for (const part of ['lint', 'typecheck']) {
    test(`${part}`, async () => {
      const prompt = await sentBackWith(['src/a.ts: something is wrong', stopLine(part)].join('\n'))
      expect(prompt).toContain(`the ${part} step of the pre-push hook stopped the push`)
      expect(prompt).toContain('src/a.ts: something is wrong')
      namesNoTest(prompt)
    })
  }

  test('failed checks and the ones that ran out of time, by name', async () => {
    const prompt = await sentBackWith(
      checksOutput(
        '✗ surface-scope: fail (12ms)',
        '    error: a path is outside the surface',
        '✗ doc-coverage: timeout (11004ms)',
        '✗ prose: fail (40ms) — advisory'
      )
    )
    expect(prompt).toContain('the checks step of the pre-push hook stopped the push')
    expect(prompt).toContain('Failed checks: surface-scope.')
    expect(prompt).toContain('Checks that ran out of their time: doc-coverage.')
    expect(prompt).toContain('a path is outside the surface')
    namesNoTest(prompt)
  })

  test('an output without the hook’s last line says only that the hook refused, with the end of it', async () => {
    const prompt = await sentBackWith('our own hook\nthe licence header is missing')
    expect(prompt).toContain("the repository's pre-push hook refused the push")
    expect(prompt).toContain('the licence header is missing')
    namesNoTest(prompt)
  })

  test('a named failing test keeps the words of a test failure', async () => {
    const observed = await runV2('claude', { failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []) })
    const prompt = observed.prompts.developer[1] ?? ''
    expect(prompt).toContain('the ready push refused it: the selected tests failed.')
    expect(prompt).toContain('- /repo/b.test.ts')
    expect(prompt).toContain('Run the named failing files before publishing')
  })

  test('a test run that named no file keeps the words of a test failure', async () => {
    const prompt = await sentBackWith(['the runner crashed', stopLine('tests')].join('\n'))
    expect(prompt).toContain('the ready push refused it: the selected tests failed.')
    expect(prompt).toContain('the test run failed without naming a test file')
    expect(prompt).toContain('run the full selection')
  })

  test('the pause at the failure limit names the part, not test files', async () => {
    const observed = await runV2('claude', {
      policy: { maxRounds: 1 },
      hookRefuses: () => stopLine('lint')
    })
    expect(observed.outcome).toBe('pause:ready_push_failed')
    const detail = records(observed, 'ready-push').at(-1)?.decision?.detail
    expect(detail).toContain('stopped by the lint step')
    expect(detail).not.toContain('failing test files')
  })
})

describe('the count of a refused push', () => {
  const firstRefused = (observed: Awaited<ReturnType<typeof runV2>>) =>
    observed.rawEvents.find((event) => event.event === 'ready_push')

  test('a push refused by checks alone records no failed test', async () => {
    const observed = await runV2('claude', {
      hookRefuses: (attempt) => (attempt === 1 ? checksOutput('✗ surface-scope: fail (1ms)') : null)
    })
    expect(firstRefused(observed)).toMatchObject({ outcome: 'refused', failed: 0 })
  })

  test('a push refused by two failed test files records two', async () => {
    const observed = await runV2('claude', {
      failingTests: (attempt) => (attempt === 1 ? ['/repo/a.test.ts', '/repo/b.test.ts'] : [])
    })
    expect(firstRefused(observed)).toMatchObject({ outcome: 'refused', failed: 2 })
  })
})
