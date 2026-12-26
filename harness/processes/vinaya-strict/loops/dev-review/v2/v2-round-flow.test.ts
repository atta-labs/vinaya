import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse } from 'yaml'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import { initialLoopState } from '@harness/workflow/tools/dev-review-policy/types'
import {
  appendRefusalReceipt,
  createActions,
  readRefusalReceipts,
  refusalLedgerPath,
  type TaskInput
} from '@harness/workflow/executing/actions'
import { tallyRefusals, type RefusalReceipt } from '@harness/workflow/executing/developer/developer-turn-result'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import {
  acceptedAssumptionsFor,
  acceptedContestsFor,
  decodeLoopState,
  type latestRecord,
  recordOutput
} from '@harness/workflow/executing/actions'
import {
  V2_APPROVED_REPAIR_ALLOWANCE,
  exhaustedPause,
  retryForgeRead,
  withPolicyCeilings
} from '@harness/workflow/bin/run-engine'
import { readRequiredCiLive } from './ci-recovery'
import { newestApprovedPair } from './v2-actions'
import { writeRunLifecycleEvent } from '../driver/driver-lifecycle'
import { attributeOf, createRunLifecycleWorld, eventNameOf } from '@harness/workflow/tests/run-lifecycle-world'
import { heldVerdictPath } from '../driver/reviewer-dispatch'
import { publicationEffectKey } from '../driver/publication'
import {
  conflictRepairFailure,
  openPullRequestStep,
  readyPush,
  readyTestPlanCommand,
  type ReadyFailureRuling,
  type ReadyGateResult,
  type RoundTestsResult
} from './v2-actions'
import { observeGitReads, setGitReadMemoEnabled, type GitReadEvent } from './git-read-memo'
import { evaluateTestPlanGate } from '@harness/workflow/checks/test-plan-gate'
import { withLiveRecord } from '@harness/workflow/tools/task-contract/live-record'
import {
  ALL_TESTS,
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

// Version 2 of the developer-review Flow (review locally, push once), end to end on the real runner, Flow and
// actions with fakes for the forge, the ready push and the agents: approve in round 1; revise then approve; a ready
// push refused by a failing test, then fixed with only that test re-run; CI red, then fixed.

beforeAll(setUpWorld)
afterAll(tearDownWorld)

const loopEvents = (events: string[]) =>
  events.filter((e) => e.startsWith('dev_review_loop/')).map((e) => e.slice('dev_review_loop/'.length))

for (const agent of AGENTS) {
  describe(`approve in round 1 (${agent})`, () => {
    test('local round, one ready push, the pull request opens and CI runs once', async () => {
      const observed = await runV2(agent)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.spawns['code-reviewer']).toBe(1)
      // The reviewers judged the local commit with no pull request open, and the storage push moved the remote.
      expect(observed.world.prOpenAtReview.every((open) => open === false)).toBe(true)
      expect(observed.world.remoteAfterTurn).toHaveLength(1)
      expect(observed.world.readyRuns).toEqual([ALL_TESTS])
      expect(observed.world.prsOpened).toBe(1)
      expect(observed.world.ciReads).toBe(1)
      expect(observed.world.storageEnded).toBe(1)
      expect(observed.published).toHaveLength(1)
      const events = loopEvents(observed.events)
      for (const name of ['local_checks_run', 'ready_push', 'pr_opened', 'ci_result_read', 'phase_time'])
        expect(events).toContain(name)
      expect(events).not.toContain('failed_tests_rerun')
      expect(events.indexOf('ready_push')).toBeLessThan(events.indexOf('pr_opened'))
      expect(events.indexOf('pr_opened')).toBeLessThan(events.indexOf('ci_result_read'))
      // No pull request round marker was posted while the rounds were local.
      expect(observed.markers).toEqual([])
    })
  })
}

for (const agent of AGENTS) {
  describe(`the controller's generated commit before the first review (${agent})`, () => {
    test('the head the Developer turn ends on, generated commit included, is the one reviewed, readied and given Evidence', async () => {
      let workHead = ''
      const observed = await runV2(agent, {
        developer: (_attempt, world) => ({
          output: confident(90),
          act: () => {
            // The Developer's own commit, then the controller's generated commit on top; one storage push moves both.
            workHead = world.commitFiles({ 'work.ts': 'export const work = 1\n' }, false)
            world.commitFiles({ 'generated.yaml': 'version: 1.0.1\n' }, true)
            world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
            world.remoteAfterTurn.push(world.remote)
          }
        })
      })
      expect(observed.outcome).toBe('completed')
      const generatedHead = observed.world.remote
      expect(generatedHead).not.toBe(workHead)
      // Judged, readied and evidenced on the one head the turn published.
      expect(observed.world.verdictHeads.every((head) => head === generatedHead)).toBe(true)
      expect(observed.world.evidenceWrites.map((write) => write.head)).toEqual([generatedHead])
      expect(observed.world.remoteAfterTurn).toEqual([generatedHead])
      // The reviewers saw no open pull request: the first review is local, and the change opens only after the ready push.
      expect(observed.world.prOpenAtReview.every((open) => open === false)).toBe(true)
      const events = loopEvents(observed.events)
      expect(events.indexOf('ready_push')).toBeLessThan(events.indexOf('pr_opened'))
    })
  })
}

describe('the Developer refusal bound', () => {
  test('stops on the third consecutive refusal, counts each receipt once and resets only the consecutive count', () => {
    const receipts: RefusalReceipt[] = [
      { id: '1', kind: 'tool_refusal' },
      { id: '2', kind: 'question_refusal' },
      { id: '2', kind: 'question_refusal' }
    ]
    expect(tallyRefusals(receipts)).toMatchObject({ consecutive: 2, capped: false })
    expect(tallyRefusals([...receipts, { id: '3', kind: 'tool_refusal' }]).cause).toContain('3 consecutive')
    expect(
      tallyRefusals([...receipts, { id: '3', kind: 'tool_success' }, { id: '4', kind: 'tool_refusal' }])
    ).toMatchObject({ consecutive: 1, total: 3 })
    const spread: RefusalReceipt[] = []
    for (let i = 0; i < 20; i++)
      spread.push({ id: `r${i}`, kind: 'tool_refusal' }, { id: `s${i}`, kind: 'tool_success' })
    expect(tallyRefusals(spread)).toMatchObject({ consecutive: 0, total: 20, capped: true })
  })
})

describe('the validate step spends the Developer refusal bound on the real path', () => {
  const completed = {
    turnResult: {
      schemaVersion: 1,
      status: 'completed',
      summary: 'Done.',
      confidence: 90,
      confidenceExplanation: 'Stub.',
      addressedFindingIds: [],
      sourceUses: [],
      reportedChecks: null
    }
  }
  const blocked = (kind: string) => ({
    turnResult: { schemaVersion: 1, status: 'blocked', summary: 's', blocker: { kind, detail: 'd' }, sourceUses: null }
  })
  const inBrief = (question: string) => ({
    turnResult: {
      schemaVersion: 1,
      status: 'needs_ruling',
      summary: 's',
      rulingRequest: { question, decisions: ['proceed_as_briefed'] },
      sourceUses: null
    }
  })
  const refusal = (id: string): RefusalReceipt => ({ id, kind: 'tool_refusal', tool: 'publish_changes' })

  function stub(over: Record<string, unknown> = {}, runtimeDir = fixtureDir('refusal-bound-')) {
    const paused: Array<{ reason: string; detail: string }> = []
    const task = {
      runtimeDir,
      issueNumber: 2759,
      branch: 'task/x/2',
      worktreePath: '/missing',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      loopState: initialLoopState({
        loopId: 'loop-1',
        task: 2759,
        reviewers: ['reviewer', 'security'],
        models: {},
        maxRounds: 5,
        maxTaskMinutes: 0
      }),
      reviewRound: () => 1,
      remoteHead: () => 'h0',
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      handoff: { pause: (request: { reason: string; detail: string }) => paused.push(request) },
      bound: { findOpenPrForBranch: () => ({ number: 70, branch: 'task/x/2' }), readWorktreeHead: () => 'h1' },
      ...over
    } as unknown as TaskInput
    return { task, paused }
  }
  async function validate(task: TaskInput, turn: unknown) {
    const result = await (
      createActions(task)['vinaya.validate-developer-output'] as NonNullable<ActionRegistry[string]>
    )({
      nodeId: 'validate-developer-output',
      action: 'vinaya.validate-developer-output',
      results: { develop: { kind: 'agent-spawn', exitCode: 0, events: [turn] } } as never
    })
    return {
      exit: result.exitCode,
      decision: (JSON.parse(result.stdout ?? '{}') as { decision?: { type?: string } }).decision?.type
    }
  }
  const ledgerOf = (task: TaskInput) => refusalLedgerPath(task.runtimeDir, task.issueNumber)

  test('three consecutive refusals pause before another effect; a success in between resets only the consecutive count', async () => {
    const spent = stub()
    for (const id of ['a', 'b', 'c']) appendRefusalReceipt(ledgerOf(spent.task), refusal(id))
    const stopped = await validate(spent.task, completed)
    expect(stopped).toEqual({ exit: 1, decision: 'pause' })
    expect(spent.paused[0]).toMatchObject({ reason: 'escalation' })
    expect(spent.paused[0]?.detail).toContain('3 consecutive')

    const reset = stub()
    appendRefusalReceipt(ledgerOf(reset.task), refusal('a'))
    appendRefusalReceipt(ledgerOf(reset.task), refusal('b'))
    appendRefusalReceipt(ledgerOf(reset.task), { id: 's', kind: 'tool_success', tool: 'run_checks' })
    appendRefusalReceipt(ledgerOf(reset.task), refusal('c'))
    expect((await validate(reset.task, completed)).decision).not.toBe('pause')
    expect(reset.paused).toEqual([])
  })

  test('twenty refusals in the task stop it even with a success between each', async () => {
    const { task, paused } = stub()
    for (let i = 0; i < 20; i++) {
      appendRefusalReceipt(ledgerOf(task), refusal(`r${i}`))
      appendRefusalReceipt(ledgerOf(task), { id: `s${i}`, kind: 'tool_success', tool: 'run_checks' })
    }
    expect((await validate(task, completed)).decision).toBe('pause')
    expect(paused[0]?.detail).toContain('20 refusals')
  })

  test('a restart keeps the cap, and an injected ledger read failure neither resets nor drops it', async () => {
    const first = stub()
    for (const id of ['a', 'b', 'c']) appendRefusalReceipt(ledgerOf(first.task), refusal(id))
    const path = ledgerOf(first.task)
    renameSync(path, `${path}.kept`)
    mkdirSync(path)
    await expect(validate(stub({}, first.task.runtimeDir).task, completed)).rejects.toThrow()
    rmSync(path, { recursive: true })
    renameSync(`${path}.kept`, path)
    const restarted = stub({}, first.task.runtimeDir)
    expect((await validate(restarted.task, completed)).decision).toBe('pause')
    expect(readRefusalReceipts(path).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })

  test('a refused in-brief question is charged once however often the same result is replayed', async () => {
    const { task } = stub()
    const first = await validate(task, inBrief('which name?'))
    await validate(task, inBrief('which name?'))
    expect(first).toEqual({ exit: 1, decision: 'correction' })
    expect(readRefusalReceipts(ledgerOf(task)).filter((r) => r.kind === 'question_refusal')).toHaveLength(1)
    await validate(task, inBrief('which colour?'))
    expect(readRefusalReceipts(ledgerOf(task)).filter((r) => r.kind === 'question_refusal')).toHaveLength(2)
  })

  test('a third refused question in a row stops the task instead of asking again', async () => {
    const { task, paused } = stub()
    for (const q of ['one', 'two', 'three']) await validate(task, inBrief(q))
    expect(paused[0]?.detail).toContain('3 consecutive')
  })

  test('each blocker kind routes on the controller observation through the real judge', async () => {
    const observe = (observation: 'confirmed' | 'unsupported' | 'unknown') =>
      stub({ blockerObservation: () => observation })
    const unsupported = observe('unsupported')
    expect(await validate(unsupported.task, blocked('dependency_unmerged'))).toEqual({
      exit: 1,
      decision: 'correction'
    })
    expect(readRefusalReceipts(ledgerOf(unsupported.task))[0]).toMatchObject({
      check: 'controller-unsupported-blocker'
    })

    const confirmed = observe('confirmed')
    expect((await validate(confirmed.task, blocked('conflict_open'))).decision).toBe('pause')
    expect(confirmed.paused[0]).toMatchObject({ reason: 'infrastructure' })

    const unread = observe('unknown')
    await validate(unread.task, blocked('preflight_failed'))
    expect(unread.paused[0]).toMatchObject({ reason: 'escalation' })

    const destructive = observe('unsupported')
    await validate(destructive.task, blocked('destructive_unauthorized'))
    expect(destructive.paused[0]).toMatchObject({ reason: 'escalation' })

    const tooling = observe('unknown')
    expect((await validate(tooling.task, blocked('tooling_unavailable'))).decision).toBe('correction')
    const spent = observe('unknown')
    for (const id of ['a', 'b', 'c']) appendRefusalReceipt(ledgerOf(spent.task), refusal(id))
    await validate(spent.task, blocked('tooling_unavailable'))
    expect(spent.paused[0]?.detail).toContain('3 consecutive')
  })

  test('a premise claim is refused until repair_plan returned in the same round, a success counting too', async () => {
    const none = stub()
    expect((await validate(none.task, blocked('premise_stale'))).decision).toBe('correction')
    const repaired = stub()
    appendRefusalReceipt(ledgerOf(repaired.task), { id: 'r', kind: 'tool_success', tool: 'repair_plan', round: 1 })
    await validate(repaired.task, blocked('premise_stale'))
    expect(repaired.paused[0]).toMatchObject({ reason: 'escalation' })
    const earlier = stub()
    appendRefusalReceipt(ledgerOf(earlier.task), { id: 'r', kind: 'tool_success', tool: 'repair_plan', round: 0 })
    expect((await validate(earlier.task, blocked('brief_contradicts_code'))).decision).toBe('correction')
  })

  test('the default observation reads readiness for the claimed kind, the worktree branch and the recorded round tests', async () => {
    const readiness = (ready: boolean, output: string) => ({
      bound: {
        checkTaskDispatchReadiness: () => ({ ready, output }),
        findOpenPrForBranch: () => null,
        readWorktreeHead: () => 'h1'
      }
    })
    const conflict = stub(readiness(false, 'dispatch-readiness: NOT READY\nconflicts-with: #12 open'))
    await validate(conflict.task, blocked('conflict_open'))
    expect(conflict.paused[0]).toMatchObject({ reason: 'infrastructure' })
    const wrongKind = stub(readiness(false, 'dispatch-readiness: NOT READY\nconflicts-with: #12 open'))
    expect((await validate(wrongKind.task, blocked('dependency_unmerged'))).decision).toBe('correction')
    const ready = stub(readiness(true, 'dispatch-readiness: READY'))
    expect((await validate(ready.task, blocked('dependency_unmerged'))).decision).toBe('correction')
    const unreadable = stub({
      bound: {
        checkTaskDispatchReadiness: () => {
          throw new Error('forge down')
        }
      }
    })
    await validate(unreadable.task, blocked('dependency_unmerged'))
    expect(unreadable.paused[0]).toMatchObject({ reason: 'escalation' })

    const repo = fixtureDir('preflight-wt-')
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' })
    git('init', '-q', '-b', 'other')
    writeFileSync(join(repo, 'a.txt'), 'a\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
    const wrongBranch = stub({ ...readiness(true, 'dispatch-readiness: READY'), worktreePath: repo })
    await validate(wrongBranch.task, blocked('preflight_failed'))
    expect(wrongBranch.paused[0]).toMatchObject({ reason: 'infrastructure' })
    git('checkout', '-q', '-b', 'task/x/2')
    const rightBranch = stub({ ...readiness(true, 'dispatch-readiness: READY'), worktreePath: repo })
    expect((await validate(rightBranch.task, blocked('preflight_failed'))).decision).toBe('correction')

    const noTests = stub()
    expect((await validate(noTests.task, blocked('test_failure'))).decision).toBe('correction')
  })
})

describe('the version 2 run writes its phases, ready push and opened change through the run Log handle', () => {
  test('the local copy holds one ready push, one opened change and the phases, and no earlier-format line', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const routed: string[] = []
    const observed = await runV2('claude', {
      onEvent: (event) => {
        if (
          writeRunLifecycleEvent(event as never, { runId: 'run-1' }, { recorder, runtimeDir: () => world.runtimeDir })
        )
          routed.push(String(event.event))
      }
    })
    expect(observed.outcome).toBe('completed')
    await recorder.drain()
    // Every one of these events was written through the handle: none is left for the earlier-format writer.
    for (const name of [
      'ready_push',
      'pr_opened',
      'phase_time',
      'round_started',
      'round_ended',
      'local_checks_run',
      'ci_result_read'
    ])
      expect(routed).toContain(name)
    // The loop's own local checks and its one CI read are checks spans, with their time.
    const checks = world.spans().filter((s) => s.name.startsWith('vinaya.checks'))
    expect(checks.filter((s) => s.name === 'vinaya.checks local').length).toBeGreaterThan(0)
    expect(checks.filter((s) => s.name === 'vinaya.checks ci')).toHaveLength(1)
    expect(
      attributeOf(
        checks.find((s) => s.name === 'vinaya.checks ci'),
        'vinaya.result'
      )
    ).toBe('green')
    const names = world.events().map(eventNameOf)
    expect(names.filter((n) => n === 'vinaya.change.pushed')).toHaveLength(1)
    const opened = world.events().filter((e) => eventNameOf(e) === 'vinaya.change.opened')
    expect(opened).toHaveLength(1)
    expect(attributeOf(opened[0], 'vinaya.change.id')).toBe(String(PR))
    expect(world.spans().filter((s) => s.name.startsWith('vinaya.phase')).length).toBeGreaterThan(0)
    expect(world.spans().filter((s) => s.name === 'vinaya.round 1')).toHaveLength(1)
    expect(world.errors).toEqual([])
  })
})

describe('the version 2 run writes a failed-test rerun through the run Log handle', () => {
  test("a ready push that re-ran only a refused push's failures is one rerun span, and no earlier-format line", async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const routed: string[] = []
    const observed = await runV2('claude', {
      failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
      onEvent: (event) => {
        if (
          writeRunLifecycleEvent(event as never, { runId: 'run-1' }, { recorder, runtimeDir: () => world.runtimeDir })
        )
          routed.push(String(event.event))
      }
    })
    expect(observed.outcome).toBe('completed')
    await recorder.drain()
    expect(routed.filter((n) => n === 'failed_tests_rerun')).toHaveLength(1)
    const reruns = world.spans().filter((s) => s.name === 'vinaya.checks rerun')
    expect(reruns).toHaveLength(1)
    expect(attributeOf(reruns[0], 'vinaya.checks.rerun_failed')).toBe(1)
    // The rerun's own record raised no error; the second round's end is the rounds subject's to judge.
    expect(world.errors.filter((e) => String(e).includes('checks'))).toEqual([])
  })
})

describe("the loop's own git processes in one scenario", () => {
  /**
   * One revise-then-approve run, counting every git process the loop itself started, as git's own trace reports it
   * (`GIT_TRACE2_EVENT`): a top-level git process whose arguments carry the test world's identity is the world's,
   * never the loop's. Also returns what the memo saw.
   */
  const countedRun = async (memo: boolean) => {
    const trace = join(fixtureDir('v2-git-census-'), 'trace.json')
    const events: GitReadEvent[] = []
    const stop = observeGitReads((event) => void events.push(event))
    const previous = setGitReadMemoEnabled(memo)
    process.env.GIT_TRACE2_EVENT = trace
    let observed: Awaited<ReturnType<typeof runV2>>
    try {
      observed = await runV2('claude', {
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
    } finally {
      delete process.env.GIT_TRACE2_EVENT
      setGitReadMemoEnabled(previous)
      stop()
    }
    const loopGit = (existsSync(trace) ? readFileSync(trace, 'utf8') : '')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as { event: string; sid: string; argv?: string[] })
      .filter((e) => e.event === 'start' && !e.sid.includes('/') && !(e.argv ?? []).includes('user.name=t'))
    return { observed, events, loopGit: loopGit.length }
  }

  test('the loop starts fewer git processes with the memo, by exactly its answers, and decides the same', async () => {
    const without = await countedRun(false)
    const withMemo = await countedRun(true)
    for (const { observed } of [without, withMemo]) {
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(observed.world.prsOpened).toBe(1)
      expect(observed.world.readyRuns).toHaveLength(1)
    }
    // The same Log lines, in the same order, either way.
    expect(withMemo.observed.events).toEqual(without.observed.events)
    const answered = withMemo.events.filter((event) => event.kind === 'hit').length
    expect(without.events.some((event) => event.kind === 'hit')).toBe(false)
    expect(answered).toBeGreaterThan(0)
    // Every answer the memo gave is one git process the loop did not start; nothing else changed.
    expect(without.loopGit).toBeGreaterThan(0)
    expect(withMemo.loopGit).toBe(without.loopGit - answered)
    // Between two clears, no read the memo keeps started git twice.
    const repeated: string[] = []
    let since = new Set<string>()
    for (const event of withMemo.events) {
      if (event.kind === 'clear') since = new Set()
      else if (event.kind === 'spawn' && event.served) {
        if (since.has(event.key)) repeated.push(event.key.replaceAll('\0', ' '))
        since.add(event.key)
      }
    }
    expect(repeated).toEqual([])
  })
})

/**
 * A Developer turn that commits and stages the pull request as the default turn does, reporting `output`. A
 * correction turn answers a rejected result and must leave the head where it was, so `commits` can hold it back.
 */
const reporting =
  (output: (attempt: number) => unknown, commits: (attempt: number) => boolean = () => true) =>
  (attempt: number, world: World): { output: unknown; act: () => void } => ({
    output: output(attempt),
    act: () => {
      if (!commits(attempt)) return
      world.commit(true)
      world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
      world.remoteAfterTurn.push(world.remote)
    }
  })

for (const agent of AGENTS) {
  describe(`a widen-only request (${agent})`, () => {
    const widening = (question: string, decisions: string[] = ['widen_surface']) => ({
      turnResult: {
        schemaVersion: 1,
        status: 'needs_ruling',
        summary: 's',
        rulingRequest: { question, decisions },
        sourceUses: null
      }
    })

    test('for an ordinary path is corrected, never paused, and the run goes on to completion', async () => {
      const observed = await runV2(agent, {
        // The work is already published when the request is made; the correction turn changes no head.
        developer: (attempt, world) =>
          reporting(
            (n) => (n === 1 ? widening('May I edit `packages/log/src/a.ts`?') : confident(90)),
            (n) => n === 1
          )(attempt, world)
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      const correction = records(observed, 'validate-developer-output').find(
        (record) => record.sendBack?.kind === 'correction'
      )
      expect(correction?.sendBack.failures.join(' ')).toContain('Edit and publish it')
    })

    test('that also offers amend_brief and stop_task for ordinary paths is corrected, never paused', async () => {
      const observed = await runV2(agent, {
        developer: (attempt, world) =>
          reporting(
            (n) =>
              n === 1
                ? widening('May I edit `packages/log/src/a.ts` and `packages/log/src/b.ts`?', [
                    'widen_surface',
                    'amend_brief',
                    'stop_task'
                  ])
                : confident(90),
            (n) => n === 1
          )(attempt, world)
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      const correction = records(observed, 'validate-developer-output').find(
        (record) => record.sendBack?.kind === 'correction'
      )
      expect(correction?.sendBack.failures.join(' ')).toContain('ask again with amend_brief or supersede_task alone')
    })

    test('that also offers amend_brief for a protected path the Surface does not cover pauses as an escalation', async () => {
      const observed = await runV2(agent, {
        developer: (attempt) =>
          attempt === 1
            ? { output: widening('Need `vinaya.config.json` changed', ['widen_surface', 'amend_brief']) }
            : undefined
      })
      expect(observed.outcome).toBe('pause:escalation')
      expect(observed.spawns.developer).toBe(1)
    })

    test('for a protected path the Surface does not cover pauses as an escalation', async () => {
      const observed = await runV2(agent, {
        developer: (attempt) => (attempt === 1 ? { output: widening('Need `vinaya.config.json` changed') } : undefined)
      })
      expect(observed.outcome).toBe('pause:escalation')
      expect(observed.spawns.developer).toBe(1)
    })
  })
}

for (const agent of AGENTS) {
  describe(`the Developer's assumptions reach both reviewers (${agent})`, () => {
    test('every launch schema requires a bounded assumptions list, and an empty list is explicit', async () => {
      const observed = await runV2(agent)
      expect(observed.outcome).toBe('completed')
      const completed = (observed.developerSchemas[0] as any).properties.turnResult.anyOf[0]
      expect(completed.required).toContain('assumptions')
      expect(completed.properties.assumptions.type).toBe('array')
      expect(completed.properties.assumptions.maxItems).toBe(8)
      expect(completed.properties.assumptions.items.maxLength).toBe(400)
      for (const role of ['code-reviewer', 'security-reviewer'] as const)
        expect(observed.prompts[role][0]).not.toContain("DEVELOPER'S ASSUMPTIONS")
    })

    test('the accepted list of the judged round and head is in both reviewer prompts, and no earlier round supplies it', async () => {
      const observed = await runV2(agent, {
        developer: reporting((attempt) =>
          confident(90, attempt === 1 ? [] : ['R1-CR-1'], [`assumed in turn ${attempt}`])
        ),
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('completed')
      for (const role of ['code-reviewer', 'security-reviewer'] as const) {
        expect(observed.prompts[role][0]).toContain('assumed in turn 1')
      }
      const second = observed.prompts['code-reviewer'][1]!
      expect(second).toContain('assumed in turn 2')
      expect(second).not.toContain('assumed in turn 1')
    })

    test('a rejected turn supplies nothing: only its corrected result reaches the reviewers', async () => {
      const tooMany = Array.from({ length: 9 }, (_, index) => `rejected claim ${index}`)
      const observed = await runV2(agent, {
        developer: reporting(
          (attempt) => confident(90, [], attempt === 1 ? tooMany : ['corrected claim']),
          (attempt) => attempt === 1
        )
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      for (const role of ['code-reviewer', 'security-reviewer'] as const) {
        expect(observed.prompts[role][0]).toContain('corrected claim')
        expect(observed.prompts[role][0]).not.toContain('rejected claim')
      }
    })

    test('a result recorded without the field is corrected on a fresh v2 turn, never read as an empty list', async () => {
      const legacy = confident(90)
      delete (legacy.turnResult as { assumptions?: unknown }).assumptions
      const observed = await runV2(agent, {
        developer: reporting(
          (attempt) => (attempt === 1 ? legacy : confident(90, [], ['now reported'])),
          (attempt) => attempt === 1
        )
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.prompts.developer[1]).toContain('assumptions: required')
      expect(observed.prompts['code-reviewer'][0]).toContain('now reported')
    })
  })
}

for (const agent of AGENTS) {
  describe(`a contested finding is judged afresh by its own seat (${agent})`, () => {
    const contest = { findingId: 'R1-CR-1', file: 'sample.ts', line: 1 }
    const codeReviewerRaises = (role: string, attempt: number) =>
      role === 'code-reviewer' && attempt <= 2 ? ('request-changes' as const) : ('approve' as const)
    const contesting = (attempt: number, world: World) =>
      attempt === 2
        ? reporting(() => ({
            turnResult: { ...confident(90, [], [], [contest]).turnResult, summary: 'WHY-IT-IS-WRONG' }
          }))(attempt, world)
        : undefined
    const assessments = (observed: Awaited<ReturnType<typeof runV2>>) =>
      observed.steps.filter((step) => step.node === 'assess-round').map((step) => JSON.parse(step.stdout))

    test('every launch schema names the handoff ids with a file and a line, and carries no prose', async () => {
      const observed = await runV2(agent, {
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('completed')
      const completed = (n: number) => (observed.developerSchemas[n] as any).properties.turnResult.anyOf[0]
      expect(completed(0).required).toContain('contestedFindings')
      expect(completed(0).properties.contestedFindings.maxItems).toBe(0)
      const entry = completed(1).properties.contestedFindings.items
      expect(entry.properties.findingId.enum).toEqual(['R1-CR-1'])
      expect(Object.keys(entry.properties).sort()).toEqual(['file', 'findingId', 'line'])
      expect([...entry.required].sort()).toEqual(['file', 'findingId', 'line'])
      expect(entry.additionalProperties).toBe(false)
      expect(completed(1).properties.contestedFindings.maxItems).toBe(1)
    })

    test('the seat that raised it receives the finding and the cited code, never the reasons; no other prompt does', async () => {
      const observed = await runV2(agent, { developer: contesting, reviewer: codeReviewerRaises })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      const second = observed.prompts['code-reviewer'][1]!
      expect(second).toContain('CONTESTED FINDINGS')
      expect(second).toContain('"R1-CR-1"')
      expect(second).toContain('a blocking finding to address')
      expect(second).toMatch(/1\| export const value = \d+/)
      expect(second).not.toContain('WHY-IT-IS-WRONG')
      expect(observed.prompts['security-reviewer'][1]).not.toContain('CONTESTED FINDINGS')
      expect(observed.prompts['code-reviewer'][0]).not.toContain('CONTESTED FINDINGS')
      expect(observed.prompts['code-reviewer'][2]).not.toContain('CONTESTED FINDINGS')
      // The contest decided nothing itself: the fresh review raised the finding again, which upheld it.
      const [, upheldRound] = assessments(observed)
      expect(upheldRound.state.findingLedger.upheld).toHaveLength(1)
      expect(Object.values(upheldRound.state.findingLedger.attempts)).toEqual([0])
    })

    for (const [name, bad, message] of [
      ['a line past the end of the file', { ...contest, line: 99 }, 'is past the end of the file'],
      ['a file the commit does not hold', { ...contest, file: 'missing.ts' }, 'does not exist at the judged commit'],
      ['an id the round never handed over', { ...contest, findingId: 'R9-CR-1' }, 'unknown finding id'],
      ['a path outside the repository', { ...contest, file: '../outside.ts' }, 'not a repository-relative path']
    ] as const) {
      test(`${name} is rejected and corrected, and nothing is handed to a reviewer`, async () => {
        const observed = await runV2(agent, {
          developer: (attempt, world) =>
            attempt === 2
              ? reporting(() => confident(90, [], [], [bad]))(attempt, world)
              : attempt === 3
                ? reporting(
                    () => confident(90, ['R1-CR-1']),
                    () => false
                  )(attempt, world)
                : undefined,
          reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
        })
        expect(observed.outcome).toBe('completed')
        expect(observed.prompts.developer[2]).toContain(message)
        expect(observed.prompts['code-reviewer'][1]).not.toContain('CONTESTED FINDINGS')
      })
    }

    test('a finding is never both contested and addressed', async () => {
      const observed = await runV2(agent, {
        developer: (attempt, world) =>
          attempt === 2
            ? reporting(() => confident(90, ['R1-CR-1'], [], [contest]))(attempt, world)
            : attempt === 3
              ? reporting(
                  () => confident(90, ['R1-CR-1']),
                  () => false
                )(attempt, world)
              : undefined,
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(observed.prompts.developer[2]).toContain('is also listed as addressed')
    })

    test('a finding still open after two actual fix attempts stops with every round report', async () => {
      const observed = await runV2(agent, {
        reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('pause:repeat_finding')
      expect(observed.spawns.developer).toBe(3)
      const detail = assessments(observed).at(-1).decision.detail as string
      expect(detail).toContain('open after 2 fix attempts')
      for (const n of [1, 2, 3]) expect(detail).toContain(`round ${n} (`)
    })

    test('the spent attempts and the reviewed head survive a restart of the driver', async () => {
      const observed = await runV2(agent, {
        reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve'),
        restartAfter: { step: 'assess-round', beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('pause:repeat_finding')
      expect(observed.spawns.developer).toBe(3)
      const detail = assessments(observed).at(-1).decision.detail as string
      expect(detail).toContain('round 1 (')
    })

    test('a contest repeated every round cannot outrun the count: the second contest of an upheld finding is an attempt', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        developer: (attempt, world) =>
          attempt >= 2
            ? reporting(() => confident(90, [], [], [{ ...contest, findingId: `R${attempt - 1}-CR-1` }]))(
                attempt,
                world
              )
            : undefined,
        reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve')
      })
      // The second contest of the upheld finding spent an attempt; the identity has blocked three reviewed rounds on
      // moving heads, which stops the run one round before the attempts alone would.
      expect(observed.outcome).toBe('pause:no_progress')
      expect(observed.spawns.developer).toBe(3)
      const last = assessments(observed).at(-1)
      expect(Object.values(last.state.findingLedger.attempts)).toEqual([1])
      expect(last.decision.detail).toContain('3 consecutive reviewed rounds')
    })

    test('three comparisons without a decrease stop, even when every round words its finding anew', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        // Each wording also sits a hundred lines from the last, outside the window, so no round continues another.
        reviewer: (role, attempt, world, prompt) => {
          if (role !== 'code-reviewer') return 'approve'
          const base = review(role, prompt, world, `reworded flaw number ${'x'.repeat(attempt)}`)
          const findings = base.reviewResult.findings.map((finding) => ({ ...finding, line: 1 + 100 * attempt }))
          return { output: { reviewResult: { ...base.reviewResult, findings } } }
        }
      })
      expect(observed.outcome).toBe('pause:no_progress')
      expect(observed.spawns.developer).toBe(4)
      const detail = assessments(observed).at(-1).decision.detail as string
      expect(detail).toContain('3 consecutive reviewed comparisons')
    })
  })
}

type Role = 'developer' | 'code-reviewer' | 'security-reviewer'

type LedgerJson = {
  attempts: Record<string, number>
  upheld: string[]
  open?: Record<string, { keys: string[] }>
  closed?: Record<string, { keys: string[] }>
  nextId?: number
  streaks?: Record<string, number>
  reports: Array<{
    blocking: string[]
    upheld: string[]
    attempts: Record<string, number>
    identities?: unknown
    labels?: Record<string, string>
  }>
}

/**
 * Rewrites a run's checkpoint to the shape the Engine recorded before loop identities existed: every recorded ledger keyed
 * by finding key with none of the identity fields, and no identity on a handed finding or an accepted contest. Returns how
 * many recorded ledgers were rewritten.
 */
function writeCheckpointBeforeIdentities(file: string): number {
  const db = new Database(file)
  let rewritten = 0
  const legacyLedger = (ledger: LedgerJson): void => {
    const keyOf = (id: string): string => ledger.open?.[id]?.keys.at(-1) ?? ledger.closed?.[id]?.keys.at(-1) ?? id
    const rekey = (record: Record<string, number>): Record<string, number> =>
      Object.fromEntries(Object.entries(record).map(([id, value]) => [keyOf(id), value]))
    ledger.attempts = rekey(ledger.attempts)
    ledger.upheld = ledger.upheld.map(keyOf)
    for (const report of ledger.reports) {
      report.attempts = Object.fromEntries(
        Object.entries(report.attempts).map(([id, value]) => [report.labels?.[id] ?? id, value])
      )
      report.blocking = report.blocking.map((id) => report.labels?.[id] ?? id)
      report.upheld = report.upheld.map((id) => report.labels?.[id] ?? id)
      delete report.identities
      delete report.labels
    }
    delete ledger.open
    delete ledger.closed
    delete ledger.nextId
    delete ledger.streaks
    rewritten += 1
  }
  const visit = (value: unknown): unknown => {
    if (typeof value === 'string' && value.startsWith('{')) {
      let parsed: Record<string, any>
      try {
        parsed = JSON.parse(value)
      } catch {
        return value
      }
      if (parsed.state?.findingLedger !== undefined) legacyLedger(parsed.state.findingLedger as LedgerJson)
      for (const entry of Object.values((parsed.handedFindings ?? {}) as Record<string, { id?: string }>))
        delete entry.id
      for (const contest of (parsed.acceptedContests?.contests ?? []) as Array<{ id?: string }>) delete contest.id
      return JSON.stringify(parsed)
    }
    if (Array.isArray(value)) return value.map(visit)
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, visit(inner)]))
    return value
  }
  const rewrite = (table: 'checkpoints' | 'writes', column: 'checkpoint' | 'value'): void => {
    const rows = db.query(`SELECT rowid AS id, type, ${column} AS bytes FROM ${table}`).all() as Array<{
      id: number
      type: string
      bytes: Uint8Array
    }>
    for (const row of rows) {
      if (row.type !== 'json') continue
      const next = JSON.stringify(visit(JSON.parse(new TextDecoder().decode(row.bytes))))
      db.query(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run(new TextEncoder().encode(next), row.id)
    }
  }
  rewrite('checkpoints', 'checkpoint')
  rewrite('writes', 'value')
  db.close()
  return rewritten
}

for (const agent of AGENTS) {
  describe(`finding continuity across a restart (${agent})`, () => {
    const flaws = { first: 'the first flaw of the change', second: 'the second flaw of the change' }
    /** The code reviewer's verdict naming each of `descriptions` as one blocking finding of the same file. */
    const naming = (role: Role, prompt: string, world: World, ...descriptions: string[]) => {
      const base = review(role, prompt, world, true)
      return {
        output: {
          reviewResult: {
            ...base.reviewResult,
            findings: descriptions.map((description) => ({
              severity: 'BLOCKER',
              file: 'sample.ts',
              // The two flaws sit far apart, so each keeps its own identity between rounds.
              line: description === flaws.second ? 100 : 1,
              description
            }))
          }
        }
      }
    }
    /** Round 1 raises both flaws, rounds 2 raises only the second again, and round 3 approves. */
    const reviewer = (role: Role, attempt: number, world: World, prompt: string) =>
      role !== 'code-reviewer' || attempt >= 3
        ? ('approve' as const)
        : attempt === 1
          ? naming(role, prompt, world, flaws.first, flaws.second)
          : naming(role, prompt, world, flaws.second)
    /** Round 2's turn fixes the first finding and contests the second; every other turn addresses what it was handed. */
    const developer = (attempt: number, world: World) =>
      attempt === 2
        ? reporting(() => confident(90, ['R1-CR-1'], [], [{ findingId: 'R1-CR-2', file: 'sample.ts', line: 1 }]))(
            attempt,
            world
          )
        : undefined
    const assessments = (observed: Awaited<ReturnType<typeof runV2>>) =>
      observed.steps.filter((step) => step.node === 'assess-round').map((step) => JSON.parse(step.stdout))

    test('finding continuity preserves contested ids across restart', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        developer,
        reviewer,
        // The driver ends after round 2's assessment, which recorded the upheld contest.
        restartAfter: { step: 'assess-round', occurrence: 2, beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      const [first, second, third] = assessments(observed)
      // Two handed findings of one seat each keep their own lookup entry and their own identity.
      const handed = first.handedFindings as Record<string, { id: string }>
      expect(Object.keys(handed).sort()).toEqual(['R1-CR-1', 'R1-CR-2'])
      const [firstId, secondId] = [handed['R1-CR-1']!.id, handed['R1-CR-2']!.id]
      expect(firstId).not.toBe(secondId)
      expect(Object.keys(first.state.findingLedger.open).sort()).toEqual([firstId, secondId].sort())
      // The contest named the second finding's identity; the fresh review raised it again: upheld, no attempt spent.
      expect(second.state.findingLedger.upheld).toEqual([secondId])
      expect(second.state.findingLedger.attempts).toEqual({ [secondId]: 0 })
      expect(second.state.findingLedger.lastHead).not.toBe(first.state.findingLedger.lastHead)
      // The restarted driver carries both identities, the contest, the reviewed head and the spent attempts forward.
      const ledger = third.state.findingLedger
      expect(Object.keys(ledger.closed).sort()).toEqual([firstId, secondId].sort())
      expect(ledger.upheld).toEqual([secondId])
      expect(ledger.nextId).toBe(3)
      expect(ledger.reports.map((report: { blocking: string[] }) => report.blocking)).toEqual([
        [firstId, secondId].sort(),
        [secondId],
        []
      ])
      expect(ledger.reports[1].attempts).toEqual({ [secondId]: 0 })
      expect(ledger.lastHead).not.toBe(second.state.findingLedger.lastHead)
    }, 60_000)

    test('finding continuity reads a pre-id checkpoint', async () => {
      let rewritten = 0
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        developer,
        reviewer,
        // The driver ends after round 1's assessment; its checkpoint is rewritten to the shape recorded before identities.
        restartAfter: {
          step: 'assess-round',
          beforeResume: ({ checkpointFile }) => {
            rewritten = writeCheckpointBeforeIdentities(checkpointFile)
          }
        }
      })
      expect(rewritten).toBeGreaterThan(0)
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      const [, second, third] = assessments(observed)
      // The recorded keys became identities once, each issued once: no duplicate, no id for a key twice.
      const ledger = third.state.findingLedger
      const ids = Object.keys(ledger.closed)
      expect(ids).toHaveLength(2)
      expect(new Set(ids).size).toBe(2)
      expect(ledger.nextId).toBe(3)
      // The contest of the second finding by key was carried, and no attempt was spent twice.
      expect(second.state.findingLedger.upheld).toHaveLength(1)
      expect(Object.values(second.state.findingLedger.attempts)).toEqual([0])
      expect(ledger.upheld).toEqual(second.state.findingLedger.upheld)
      expect(Object.values(ledger.attempts)).toEqual([])
    }, 60_000)
  })
}

for (const agent of AGENTS) {
  describe(`finding continuity claims (${agent})`, () => {
    type Claim = { file?: string; line?: number; description: string; continues?: string | null }
    /** The open identities the staged prior-findings file of a reviewer's prompt lists. */
    const openIdentities = (prompt: string, world: World): string[] => {
      const path = /PRIOR ROUND FINDINGS: (\S+)/.exec(prompt)?.[1]
      if (path === undefined) return []
      const file = existsSync(path) ? path : join(world.worktree, path)
      if (!existsSync(file)) return []
      return [...readFileSync(file, 'utf8').matchAll(/- identity "([^"]+)"/g)].map((m) => m[1]!)
    }
    const raising = (role: Role, prompt: string, world: World, claim: Claim) => {
      const base = review(role, prompt, world, false)
      const { continues, ...rest } = claim
      return {
        output: {
          reviewResult: {
            ...base.reviewResult,
            findings: [
              {
                severity: role === 'code-reviewer' ? 'BLOCKER' : 'HIGH',
                file: 'sample.ts',
                line: 1,
                ...rest,
                ...(continues === undefined ? {} : { continues })
              }
            ]
          }
        }
      }
    }
    const assessments = (observed: Awaited<ReturnType<typeof runV2>>) =>
      observed.steps.filter((step) => step.node === 'assess-round').map((step) => JSON.parse(step.stdout))
    /**
     * Round 1: the code reviewer raises a finding. Round 2 (the seat `seat`, at its second launch): that seat raises
     * `second`, given the identity the staged input lists. Every other review approves.
     */
    const scenario = (
      seat: Role,
      second: (identity: string) => Claim,
      earlier: Claim[] = []
    ): Parameters<typeof runV2>[1] => ({
      policy: { maxRounds: 8 },
      reviewer: (role, attempt, world, prompt) => {
        if (role === 'code-reviewer' && attempt <= earlier.length + 1) {
          const claim = attempt === 1 ? { description: 'the first wording of the flaw' } : earlier[attempt - 2]!
          return raising(role, prompt, world, claim)
        }
        if (role === seat && attempt === earlier.length + 2) {
          const [identity] = openIdentities(prompt, world)
          return raising(role, prompt, world, second(identity ?? 'missing'))
        }
        return 'approve'
      }
    })

    test('finding continuity carries valid claims across seats', async () => {
      const observed = await runV2(
        agent,
        scenario('security-reviewer', (identity) => ({
          line: 9,
          description: 'a different account of the same defect',
          continues: identity
        }))
      )
      expect(observed.outcome).toBe('completed')
      const [first, second] = assessments(observed)
      const identity = Object.keys(first.state.findingLedger.open)[0]!
      // The other seat's finding on another line, in other words, is the same identity: one id issued, one attempt spent.
      expect(Object.keys(second.state.findingLedger.open)).toEqual([identity])
      expect(second.state.findingLedger.nextId).toBe(first.state.findingLedger.nextId)
      expect(second.state.findingLedger.attempts[identity]).toBe(1)
      // Both seats read the same open identity and the field instructions, in the prompt of the next round.
      for (const role of ['code-reviewer', 'security-reviewer'] as const) {
        const prompt = observed.prompts[role][1]!
        expect(prompt).toContain("set a finding's continues to the identity of the open finding")
        expect(openIdentities(prompt, observed.world)).toEqual([identity])
      }
      // The claim is data beside the finding, never published in its wording.
      expect(JSON.stringify(observed.published)).not.toContain(`"continues"`)
    }, 60_000)

    test('finding continuity falls back on both vendor paths', async () => {
      // No round carries a claim: each reworded finding sits within the window of the last, and the other seat raises
      // the second. One identity spends both fix attempts and stops the run at the production budget.
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        reviewer: (role, attempt, world, prompt) => {
          if (role === 'code-reviewer' && attempt === 1)
            return raising(role, prompt, world, { line: 1, description: 'the first wording of the flaw' })
          if (role === 'security-reviewer' && attempt === 2)
            return raising(role, prompt, world, { line: 10, description: 'the other seat words the flaw anew' })
          if (role === 'code-reviewer' && attempt === 3)
            return raising(role, prompt, world, { line: 20, description: 'a third account of the same flaw' })
          return 'approve'
        }
      })
      expect(observed.outcome).toBe('pause:repeat_finding')
      const rounds = assessments(observed)
      const identity = Object.keys(rounds[0].state.findingLedger.open)[0]!
      const final = rounds.at(-1)
      expect(Object.keys(final.state.findingLedger.open)).toEqual([identity])
      expect(final.state.findingLedger.nextId).toBe(rounds[0].state.findingLedger.nextId)
      expect(final.state.findingLedger.attempts[identity]).toBe(2)
      expect(final.decision.detail).toContain(identity)
    }, 60_000)

    test('finding continuity ignores unknown claims', async () => {
      const observed = await runV2(
        agent,
        scenario('code-reviewer', () => ({
          line: 500,
          description: 'another flaw entirely',
          continues: 'no-such-loop:F99'
        }))
      )
      expect(observed.outcome).toBe('completed')
      const [first, second] = assessments(observed)
      const identity = Object.keys(first.state.findingLedger.open)[0]!
      expect(Object.keys(second.state.findingLedger.open)).not.toContain(identity)
      expect(Object.keys(second.state.findingLedger.open)).toHaveLength(1)
      expect(Object.keys(second.state.findingLedger.closed)).toEqual([identity])
    }, 60_000)

    test('finding continuity ignores closed claims', async () => {
      // Round 2 raises another flaw, closing the first identity; round 3 claims the closed one.
      let closed = ''
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        reviewer: (role, attempt, world, prompt) => {
          if (role !== 'code-reviewer' || attempt > 3) return 'approve'
          if (attempt === 1) return raising(role, prompt, world, { description: 'the first wording of the flaw' })
          if (attempt === 2) {
            closed = openIdentities(prompt, world)[0] ?? 'missing'
            return raising(role, prompt, world, { line: 500, description: 'a second, unrelated flaw' })
          }
          return raising(role, prompt, world, {
            line: 1000,
            description: 'a third, unrelated flaw',
            continues: closed
          })
        }
      })
      expect(observed.outcome).toBe('completed')
      const [first, second, third] = assessments(observed)
      const firstId = Object.keys(first.state.findingLedger.open)[0]!
      expect(closed).toBe(firstId)
      expect(Object.keys(second.state.findingLedger.closed)).toEqual([firstId])
      // The closed identity is not continued: the round's finding is issued a third identity.
      expect(Object.keys(third.state.findingLedger.open)).toHaveLength(1)
      expect(third.state.findingLedger.open[firstId]).toBeUndefined()
      expect(third.state.findingLedger.nextId).toBe(first.state.findingLedger.nextId + 2)
    }, 60_000)

    test('finding continuity ignores wrong-file claims', async () => {
      const observed = await runV2(
        agent,
        scenario('code-reviewer', (identity) => ({
          file: 'other.ts',
          description: 'a flaw in another file',
          continues: identity
        }))
      )
      expect(observed.outcome).toBe('completed')
      const [first, second] = assessments(observed)
      const identity = Object.keys(first.state.findingLedger.open)[0]!
      expect(Object.keys(second.state.findingLedger.open)).not.toContain(identity)
      expect(Object.values(second.state.findingLedger.open).map((record) => (record as { file: string }).file)).toEqual(
        ['other.ts']
      )
    }, 60_000)

    test('finding continuity accepts absent claims', async () => {
      // An older result omits the field; the nullable wire form sends null. Neither reuses an identity.
      for (const continues of [undefined, null]) {
        const observed = await runV2(
          agent,
          scenario('code-reviewer', () => ({ line: 500, description: 'yet another flaw', continues }))
        )
        expect(observed.outcome).toBe('completed')
        const [first, second] = assessments(observed)
        const identity = Object.keys(first.state.findingLedger.open)[0]!
        expect(Object.keys(second.state.findingLedger.open)).not.toContain(identity)
        expect(Object.keys(second.state.findingLedger.open)).toHaveLength(1)
      }
    }, 120_000)
  })
}

describe('a stored accepted contest stands only for its own round and head', () => {
  const stored = (round: number, head: string) =>
    ({
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: JSON.stringify({
          acceptedContests: {
            round,
            head,
            contests: [
              {
                findingId: 'R1-CR-1',
                key: 'reviewer:a.ts:fp',
                role: 'reviewer',
                severity: 'BLOCKER',
                location: 'a.ts:1',
                description: 'd',
                file: 'a.ts',
                line: 1
              }
            ]
          }
        })
      }
    }) as never
  test('another round, another head, a malformed record or none supplies no contest', () => {
    expect(acceptedContestsFor(stored(2, 'h1'), 2, 'h1').map((c) => c.key)).toEqual(['reviewer:a.ts:fp'])
    expect(acceptedContestsFor(stored(2, 'h1'), 3, 'h1')).toEqual([])
    expect(acceptedContestsFor(stored(2, 'h1'), 2, 'h2')).toEqual([])
    expect(acceptedContestsFor({} as never, 2, 'h1')).toEqual([])
    const malformed = {
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: JSON.stringify({ acceptedContests: { round: 2, head: 'h1', contests: [{ key: 1 }] } })
      }
    } as never
    expect(acceptedContestsFor(malformed, 2, 'h1')).toEqual([])
  })
})

describe('a stored accepted record stands only for its own round and head', () => {
  const stored = (round: number, head: string) =>
    ({
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: JSON.stringify({ acceptedAssumptions: { round, head, assumptions: ['kept'] } })
      }
    }) as never
  test('another round, another head, a malformed record or none supplies no assumptions', () => {
    expect(acceptedAssumptionsFor(stored(2, 'h1'), 2, 'h1')).toEqual(['kept'])
    expect(acceptedAssumptionsFor(stored(2, 'h1'), 3, 'h1')).toEqual([])
    expect(acceptedAssumptionsFor(stored(2, 'h1'), 2, 'h2')).toEqual([])
    expect(acceptedAssumptionsFor({} as never, 2, 'h1')).toEqual([])
    const malformed = {
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: JSON.stringify({ acceptedAssumptions: { round: 2, head: 'h1', assumptions: [1] } })
      }
    } as never
    expect(acceptedAssumptionsFor(malformed, 2, 'h1')).toEqual([])
  })
})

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

// A published pull request that falls into conflict with the default branch, re-entered by a fresh run: the
// Developer's conflict turn comes first, and no reviewer judges the repair until the controller proves the merge.
const conflictReentry = (developer: Scenario['developer'], extra: Scenario = {}): Scenario => ({
  attachAtRound: 1,
  setUp: (world) => {
    world.commit(true)
    world.moveMain()
  },
  developer,
  ...extra
})
const proofOutcomes = (observed: Awaited<ReturnType<typeof runV2>>) =>
  records(observed, 'prove-conflict-repair')
    .filter((record) => record.proof !== 'not-owed')
    .map((record) => (record.decision?.type === 'conflict_repair_proven' ? 'proven' : String(record.failure)))

for (const agent of AGENTS) {
  describe(`a conflict re-entry (${agent})`, () => {
    test('the first Developer turn is the conflict turn, with the paths and the fetched tip, before any check or reviewer', async () => {
      let tip = ''
      let merged = ''
      const observed = await runV2(
        agent,
        conflictReentry((attempt, world) =>
          attempt === 1
            ? {
                output: confident(90),
                act: () => {
                  tip = world.mainTip()
                  merged = world.mergeMain(true)
                }
              }
            : undefined
        )
      )
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      const [first] = observed.prompts.developer
      expect(first).toContain('- sample.ts')
      expect(first).toContain(`git merge --no-commit ${tip}`)
      // A fresh run's conflict turn starts the session, so it carries the brief as well.
      expect(first).toContain('# Frozen brief')
      expect(observed.world.gateRunsAtDeveloper).toEqual([0])
      const [reconciled] = records(observed, 'reconcile-external-state')
      expect(reconciled?.sendBack).toMatchObject({ kind: 'conflict', files: ['sample.ts'], mainTip: tip })
      expect(proofOutcomes(observed)).toEqual(['proven'])
      // The reviewers judged the proven merge, on the same pull request.
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.prompts['code-reviewer'][0]).toContain(merged)
      expect(observed.world.prsOpened).toBe(0)
      expect(observed.world.verdictHeads).toEqual([merged])
    })

    test('a single-parent commit is sent back unproven and never reaches a reviewer', async () => {
      let wording = ''
      const observed = await runV2(
        agent,
        conflictReentry((attempt, world) => ({
          output: confident(90),
          act: () => {
            if (attempt === 1) wording = world.commit(true)
            else world.mergeMain(true)
          }
        }))
      )
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(proofOutcomes(observed)).toEqual(['main-tip-missing', 'proven'])
      expect(observed.prompts.developer[1]).toContain("does not contain the default branch's tip")
      expect(observed.prompts.developer[1]).toContain('- sample.ts')
      expect(observed.spawns['code-reviewer']).toBe(1)
      for (const prompt of [...observed.prompts['code-reviewer'], ...observed.prompts['security-reviewer']])
        expect(prompt).not.toContain(wording)
      expect(observed.world.gateRunsAtDeveloper).toEqual([0, 0])
    })

    test('a merge of main followed by one more commit reaches the reviewers on the first proof', async () => {
      const observed = await runV2(
        agent,
        conflictReentry((attempt, world) => ({
          output: confident(90),
          act: () => {
            if (attempt === 1) {
              world.mergeMain(true)
              world.commit(true)
            }
          }
        }))
      )
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(proofOutcomes(observed)).toEqual(['proven'])
      expect(observed.spawns['code-reviewer']).toBe(1)
    })

    test('an unchanged head is sent back, and the same unproven repair twice pauses with no reviewer run', async () => {
      const observed = await runV2(
        agent,
        conflictReentry(() => ({ output: confident(90) }))
      )
      expect(observed.outcome).toBe('pause:repeat_failure')
      expect(proofOutcomes(observed)).toEqual(['unchanged-head', 'unchanged-head'])
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      expect(observed.gateRuns).toBe(0)
      expect(observed.published).toEqual([])
    })

    test('a mergeability other than MERGEABLE holds the proven merge back from the reviewers', async () => {
      let merged = ''
      const observed = await runV2(
        agent,
        conflictReentry(
          (attempt, world) => ({
            output: confident(90),
            act: () => {
              if (attempt === 1) merged = world.mergeMain(true)
            }
          }),
          { mergeable: (fromGit, world) => (merged !== '' && world.remote === merged ? 'UNKNOWN' : fromGit) }
        )
      )
      expect(proofOutcomes(observed)[0]).toBe('not-mergeable')
      expect(observed.prompts.developer[1]).toContain('mergeability is CONFLICTING, not MERGEABLE')
      expect(observed.outcome).toBe('pause:repeat_failure')
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.published).toEqual([])
    })

    test('a failed open-pull-request lookup during the proof fails closed: unproven, no reviewer', async () => {
      let merged = ''
      const observed = await runV2(
        agent,
        conflictReentry(
          (attempt, world) => ({
            output: confident(90),
            act: () => {
              if (attempt === 1) merged = world.mergeMain(true)
            }
          }),
          { pullRequestLookupFails: () => merged !== '' }
        )
      )
      expect(proofOutcomes(observed)[0]).toBe('pr-unreadable')
      expect(proofOutcomes(observed)).not.toContain('proven')
      expect(observed.prompts.developer[1]).toContain('could not be read, so its mergeability is unknown')
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      expect(observed.published).toEqual([])
    })

    test('main moving while the reviewers run lets both finish; the conflict is handled after their verdicts', async () => {
      let merged = ''
      const observed = await runV2(agent, {
        attachAtRound: 1,
        setUp: (world) => void world.commit(true),
        reviewer: (role, attempt, world) => {
          if (role === 'code-reviewer' && attempt === 1) world.moveMain()
          return 'approve'
        },
        developer: (attempt, world) =>
          attempt === 1
            ? {
                output: confident(90),
                act: () => {
                  merged = world.mergeMain(true)
                }
              }
            : undefined
      })
      expect(observed.outcome).toBe('completed')
      // One launch per reviewer per round: the first round's reviewers were neither cancelled nor replaced.
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(observed.spawns['security-reviewer']).toBe(2)
      expect(observed.spawns.developer).toBe(1)
      const nodes = observed.steps.map((step) => step.node)
      const conflictAt = observed.steps.findIndex(
        (step) => step.node === 'check-publish-mergeability' && step.exitCode === 1
      )
      expect(conflictAt).toBeGreaterThan(nodes.indexOf('validate-reviewer-outputs'))
      expect(proofOutcomes(observed)).toEqual(['proven'])
      expect(observed.world.verdictHeads.at(-1)).toBe(merged)
    })
  })
}

const mergeOnce: Scenario['developer'] = (attempt, world) =>
  attempt === 1
    ? {
        output: confident(90),
        act: () => {
          world.mergeMain(true)
        }
      }
    : undefined

for (const agent of AGENTS) {
  describe(`conflict state survives a checkpoint restart (${agent})`, () => {
    test('a restart after the conflict is recorded runs one conflict turn, not two and not none', async () => {
      const observed = await runV2(
        agent,
        conflictReentry(mergeOnce, { restartAfter: { step: 'reconcile-external-state', beforeResume: () => {} } })
      )
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.prompts.developer[0]).toContain('- sample.ts')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.published).toHaveLength(1)
    })

    test('a restart after the merge is proven keeps the proof: no second conflict turn, review or verdict post', async () => {
      const observed = await runV2(
        agent,
        conflictReentry(mergeOnce, { restartAfter: { step: 'prove-conflict-repair', beforeResume: () => {} } })
      )
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(proofOutcomes(observed)).toEqual(['proven'])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(observed.published).toHaveLength(1)
    })
  })
}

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

for (const agent of AGENTS) {
  describe(`a red CI re-entry (${agent})`, () => {
    test('the first Developer turn names each failing check, before any check or reviewer', async () => {
      const observed = await runV2(agent, ciRedReentry())
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      const [first] = observed.prompts.developer
      expect(first).toContain(`CI turned red on pull request #${PR}`)
      expect(first).toContain('evidence-fresh (run 601)')
      expect(first).toContain('test-cli (1) (run 602)')
      expect(first).toContain('(fail) watch > reads red')
      // A fresh run's red turn starts the session, so it carries the brief as well.
      expect(first).toContain('# Frozen brief')
      expect(observed.world.gateRunsAtDeveloper).toEqual([0])
      const [reconciled] = records(observed, 'reconcile-external-state')
      expect(reconciled?.sendBack).toMatchObject({ kind: 'ci-red' })
      expect(reconciled?.failingChecks).toEqual(['evidence-fresh (run 601)', 'test-cli (1) (run 602)'])
      // The fix is reviewed and published on the same pull request.
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.world.prsOpened).toBe(0)
      expect(observed.published).toHaveLength(1)
    })

    test('a restart after the red is recorded runs one red turn, not two and not none', async () => {
      const observed = await runV2(
        agent,
        ciRedReentry({ restartAfter: { step: 'reconcile-external-state', beforeResume: () => {} } })
      )
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.prompts.developer[0]).toContain('evidence-fresh (run 601)')
      expect(observed.published).toHaveLength(1)
    })
  })
}

test('an open pull request whose CI is not red attaches at the local checks, as before', async () => {
  const observed = await runV2('claude', ciRedReentry({ settledCi: 'pending' }))
  expect(observed.outcome).toBe('completed')
  const [reconciled] = records(observed, 'reconcile-external-state')
  // The step records the open pull request alone, with no send-back.
  expect(reconciled).toMatchObject({ number: PR })
  expect(reconciled?.sendBack).toBeUndefined()
  expect(observed.spawns.developer ?? 0).toBe(0)
})

// The proof's local half on real git histories: each way a repair can fall short, and the merges that hold.
describe('conflictRepairFailure on real git histories', () => {
  const setUpRepo = () => {
    const dir = fixtureDir('conflict-proof-')
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    const tryGit = (...args: string[]) => {
      try {
        git(...args)
      } catch {}
    }
    const write = (content: string) => writeFileSync(join(dir, 'a.ts'), content)
    git('init', '-q', '-b', 'main')
    write('base\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
    git('checkout', '-q', '-b', 'task')
    write('task\n')
    git('commit', '-q', '-am', 'task')
    const before = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    write('main\n')
    git('commit', '-q', '-am', 'main')
    const tip = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'task')
    return { dir, git, tryGit, write, before, tip }
  }
  type Repo = ReturnType<typeof setUpRepo>
  const resolveMerge = (repo: Repo, target: string) => {
    repo.tryGit('merge', '--no-commit', '--no-ff', target)
    repo.write('resolved\n')
    repo.git('add', 'a.ts')
    repo.git('commit', '-q', '--no-edit')
    return repo.git('rev-parse', 'HEAD')
  }
  const moveMain = (repo: Repo, file: string, content: string) => {
    repo.git('checkout', '-q', 'main')
    writeFileSync(join(repo.dir, file), content)
    repo.git('add', file)
    repo.git('commit', '-q', '-m', `main ${content.trim()}`)
    const moved = repo.git('rev-parse', 'HEAD')
    repo.git('checkout', '-q', 'task')
    return moved
  }
  const proof = (repo: Repo, head: string, overrides: { remote?: string; freshTip?: string } = {}) =>
    conflictRepairFailure({
      worktreePath: repo.dir,
      head,
      remote: overrides.remote ?? head,
      headBefore: repo.before,
      mainTip: repo.tip,
      freshTip: overrides.freshTip ?? repo.tip
    })

  test('a resolved merge of the fetched tip that merges cleanly with main is proven', () => {
    const repo = setUpRepo()
    expect(proof(repo, resolveMerge(repo, repo.tip))).toBeNull()
  })

  test('an unchanged head, and a merge not on the remote, are not proven', () => {
    const repo = setUpRepo()
    expect(proof(repo, repo.before)?.code).toBe('unchanged-head')
    expect(proof(repo, resolveMerge(repo, repo.tip), { remote: repo.before })?.code).toBe('unpublished')
  })

  test('a single-parent commit that does not contain the tip is not proven', () => {
    const repo = setUpRepo()
    repo.write('reworded\n')
    repo.git('commit', '-q', '-am', 'reword')
    expect(proof(repo, repo.git('rev-parse', 'HEAD'))?.code).toBe('main-tip-missing')
  })

  test('a resolved merge of the tip followed by one more commit is proven', () => {
    const repo = setUpRepo()
    resolveMerge(repo, repo.tip)
    repo.write('fixed\n')
    repo.git('commit', '-q', '-am', 'fix on top')
    expect(proof(repo, repo.git('rev-parse', 'HEAD'))).toBeNull()
  })

  test('a merge whose parents leave out the fetched main tip is not proven', () => {
    const repo = setUpRepo()
    repo.git('checkout', '-q', '-b', 'side', repo.before)
    repo.write('side\n')
    repo.git('commit', '-q', '-am', 'side')
    const side = repo.git('rev-parse', 'HEAD')
    repo.git('checkout', '-q', 'task')
    expect(proof(repo, resolveMerge(repo, side))?.code).toBe('main-tip-missing')
  })

  test('unresolved index entries are not proven, naming the files', () => {
    const repo = setUpRepo()
    const head = resolveMerge(repo, repo.tip)
    const again = moveMain(repo, 'a.ts', 'main again\n')
    repo.tryGit('merge', '--no-commit', '--no-ff', again)
    const failure = proof(repo, head)
    expect(failure?.code).toBe('unresolved-index')
    expect(failure?.files).toEqual(['a.ts'])
  })

  test('a merge that conflicts with main fetched again is not proven, naming the files', () => {
    const repo = setUpRepo()
    const head = resolveMerge(repo, repo.tip)
    const fresh = moveMain(repo, 'a.ts', 'main again\n')
    const failure = proof(repo, head, { freshTip: fresh })
    expect(failure?.code).toBe('not-clean')
    expect(failure?.files).toEqual(['a.ts'])
  })

  test('a merge of a later main commit that contains the fetched tip is proven', () => {
    const repo = setUpRepo()
    const later = moveMain(repo, 'b.ts', 'more\n')
    expect(proof(repo, resolveMerge(repo, later), { freshTip: later })).toBeNull()
  })
})

// The approvals a proven repair started from, on real git: one assertion both sides extend at the same place (each
// adds a `.replace(...)` after `.trim()`), so the merge conflicts. Keeping both lines leaves the pull request's own
// patch unchanged and the approvals carry; changing its own line gets an interdiff review against them.
const ASSERTION = 'assert.test.ts'
const assertion = (...calls: string[]) =>
  ['expect(', '  value', '    .trim()', ...calls.map((call) => `    ${call}`), ')', ''].join('\n')
const OWN_CALL = '.replace(/a/, "b")'
const MAIN_CALL = '.replace(/x/, "y")'
const KEPT_BOTH = assertion(MAIN_CALL, OWN_CALL)
const CHANGED_OWN = assertion(MAIN_CALL, '.replace(/a/, "c")')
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
    setUp: (world) => {
      branchWithOwnCall(world)
      posted = world.approvalsOfHead(approvals)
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

for (const agent of AGENTS) {
  describe(`approvals across a proven conflict repair (${agent})`, () => {
    test('an unchanged own patch carries both approvals: no reviewer, scan or local check; live check, ready tests and CI', async () => {
      const { scenario, merged } = approvedThenConflicting(KEPT_BOTH)
      const observed = await runV2(agent, scenario)
      const head = merged[0] as string
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.spawns.developer).toBe(1)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      const nodes = observed.steps.map((step) => step.node)
      for (const skipped of ['run-mechanical-gates', 'run-security-scan', 'dispatch-reviewers'])
        expect(nodes).not.toContain(skipped)
      expect(observed.gateRuns).toBe(0)
      // The ready push and CI ran on the merge itself, and nothing was posted again or relabeled.
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(records(observed, 'ready-push')[0]).toMatchObject({ outcome: 'passed', head })
      expect(observed.world.evidenceWrites).toEqual([{ pr: PR, head }])
      expect(observed.world.ciReads).toBe(1)
      expect(observed.published).toEqual([])
      // The review round did not move: the ready push is recorded in the round the approvals were cast in.
      const ready = observed.rawEvents.filter((event) => event.event === 'ready_push')
      expect(ready.map((event) => [event.round, event.head])).toEqual([[1, head]])
      expect(observed.rawEvents.filter((event) => event.event === 'round_started')).toEqual([])
    })

    test('a changed own patch is reviewed by its interdiff against the approvals, by both reviewers', async () => {
      const staged: Record<string, { diff: string; prior: string }> = {}
      const { scenario, merged } = approvedThenConflicting(CHANGED_OWN, {
        reviewer: (role, _attempt, _world, prompt) => {
          const diff = /staged diff file \(([^)]+)\)/.exec(prompt)?.[1]
          const prior = /staged prior-findings file \(([^)]+)\)/.exec(prompt)?.[1]
          staged[role] = {
            diff: diff ? readFileSync(diff, 'utf8') : '',
            prior: prior ? readFileSync(prior, 'utf8') : ''
          }
          return 'approve'
        }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['interdiff'])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      for (const role of ['code-reviewer', 'security-reviewer']) {
        const { diff, prior } = staged[role] ?? { diff: '', prior: '' }
        expect(diff).toContain('-+    .replace(/a/, "b")')
        expect(diff).toContain('++    .replace(/a/, "c")')
        // Main-only work never appears as a change to review.
        expect(diff).not.toContain('main-only.ts')
        expect(diff).not.toContain(MAIN_CALL)
        expect(prior).toContain('VERDICT: APPROVE')
        expect(prior).toContain('VERDICT: PASS')
      }
      for (const prompt of [...observed.prompts['code-reviewer'], ...observed.prompts['security-reviewer']])
        expect(prompt).toContain('This round reviews a conflict repair')
      expect(observed.world.verdictHeads).toEqual(merged)
    })

    test('a moved review input refuses the carry: the merge gets a whole review', async () => {
      // Approvals cast against an older ruling ordinal than the pull request holds now.
      const { scenario } = approvedThenConflicting(KEPT_BOTH, {}, { rulingOrdinal: 5 })
      const observed = await runV2(agent, scenario)
      expect(carries(observed)).toEqual(['none'])
      expect(records(observed, 'prove-conflict-repair').find((r) => r.carry)?.carry.reason).toContain('rulingOrdinal')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })

    test('an operational ruling posted after the approvals keeps them: the carry stands, with no new review', async () => {
      const { scenario } = approvedThenConflicting(KEPT_BOTH, {}, { rulingPostedAfter: { newest: 1, scope: 0 } })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
    })

    test('a scope ruling posted after the approvals voids them: the merge gets a whole review', async () => {
      const { scenario } = approvedThenConflicting(KEPT_BOTH, {}, { rulingPostedAfter: { newest: 1, scope: 1 } })
      const observed = await runV2(agent, scenario)
      expect(carries(observed)).toEqual(['none'])
      expect(records(observed, 'prove-conflict-repair').find((r) => r.carry)?.carry.reason).toContain('rulingOrdinal')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })

    test('within one run, a conflict read after CI carries the approvals held for the first opening', async () => {
      const merged: string[] = []
      let judged = ''
      const observed = await runV2(agent, {
        setUp: (world) => {
          world.moveMainWith({ [ASSERTION]: assertion() })
          world.git('merge', '-q', '--ff-only', world.mainTip())
        },
        reviewer: (role, attempt, world) => {
          if (role === 'code-reviewer' && attempt === 1)
            world.moveMainWith({ [ASSERTION]: assertion(MAIN_CALL), ...MAIN_ONLY })
          return 'approve'
        },
        developer: (attempt, world) =>
          attempt === 1
            ? {
                output: confident(90),
                act: () => {
                  judged = world.commitFiles({ [ASSERTION]: assertion(OWN_CALL) }, true)
                  world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
                  world.remoteAfterTurn.push(world.remote)
                }
              }
            : attempt === 2
              ? {
                  output: confident(90),
                  act: () => void merged.push(world.mergeMainWith({ [ASSERTION]: KEPT_BOTH }, true))
                }
              : undefined
      })
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      // The verdicts were posted once, for the head they judged; the merge got its own ready push, Evidence and CI.
      expect(observed.world.verdictHeads).toEqual([judged])
      expect(observed.world.readyRuns).toHaveLength(2)
      expect(observed.world.evidenceWrites.map((write) => write.head)).toEqual([judged, ...merged])
      expect(observed.world.ciReads).toBe(2)
    })
  })

  describe(`the approval decision survives a checkpoint restart (${agent})`, () => {
    test('a restart after a carrying proof: no reviewer, no verdict post, one ready push on the merge', async () => {
      const { scenario, merged } = approvedThenConflicting(KEPT_BOTH, {
        restartAfter: { step: 'prove-conflict-repair', beforeResume: () => {} }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.published).toEqual([])
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(observed.world.evidenceWrites).toEqual(merged.map((head) => ({ pr: PR, head })))
    })

    test('a restart after the carried ready push: no second ready push, no stale-head test, no post', async () => {
      const { scenario, merged } = approvedThenConflicting(KEPT_BOTH, {
        restartAfter: { step: 'ready-push', beforeResume: () => {} }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(records(observed, 'ready-push').map((record) => record.head)).toEqual(merged)
      expect(observed.published).toEqual([])
    })

    test('a restart after an interdiff decision reviews the interdiff once', async () => {
      const { scenario } = approvedThenConflicting(CHANGED_OWN, {
        restartAfter: { step: 'prove-conflict-repair', beforeResume: () => {} }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      for (const prompt of observed.prompts['code-reviewer'])
        expect(prompt).toContain('This round reviews a conflict repair')
      expect(observed.published).toHaveLength(1)
    })
  })
}

// A round both reviewers approved can end at a refused ready push before any pull request exists: the next turn
// leaves the candidate as it was, the approved pair carries to it, and the publication that opens the pull request
// posts each carried verdict the pull request does not hold, addressed to the head it judged.
describe('carried approvals the pull request does not hold', () => {
  const refusedThenCarried = (extra: Scenario = {}): Scenario => ({
    failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
    // The turn after the refusal leaves the approved candidate as it was.
    developer: (attempt) => (attempt === 2 ? { output: confident(90), act: () => {} } : undefined),
    ...extra
  })
  const postsOf = (observed: Awaited<ReturnType<typeof runV2>>) =>
    observed.world.carriedPosts.map((post) => [post.seat, post.head])

  test('a carried pair the pull request does not hold is posted once, each seat addressed to the head it judged', async () => {
    const observed = await runV2('claude', refusedThenCarried())
    expect(observed.outcome).toBe('completed')
    expect(carries(observed)).toEqual(['carry'])
    const [refused, passed] = records(observed, 'ready-push')
    const head = passed?.head as string
    expect(postsOf(observed)).toEqual([
      ['reviewer', head],
      ['security', head]
    ])
    // Each comment is the body its approval was cast with, never re-rendered for another head.
    expect(observed.world.carriedPosts[0]?.body).toBe(refused?.sendBack.baseline?.reviewer)
    expect(observed.world.carriedPosts[1]?.body).toBe(refused?.sendBack.baseline?.security)
    for (const post of observed.world.carriedPosts) expect(post.body).toContain(`Judged head: ${head}`)
    // No round's own verdict publication ran for the carried pair.
    expect(observed.published).toEqual([])
  })

  test('a carried pair the pull request already holds posts nothing', async () => {
    const { scenario } = approvedThenConflicting(KEPT_BOTH)
    const observed = await runV2('claude', scenario)
    expect(observed.outcome).toBe('completed')
    expect(carries(observed)).toEqual(['carry'])
    expect(observed.world.carriedPosts).toEqual([])
  })

  test('a carried pair held on one seat posts only the other seat', async () => {
    const observed = await runV2(
      'claude',
      refusedThenCarried({
        postedVerdicts: (world) =>
          world.prOpen ? { reviewer: world.approvalsOfHead().reviewer, security: null } : null
      })
    )
    expect(observed.outcome).toBe('completed')
    expect(carries(observed)).toEqual(['carry'])
    expect(observed.world.carriedPosts.map((post) => post.seat)).toEqual(['security'])
  })

  test('a restart after the carried post posts no verdict again', async () => {
    const observed = await runV2(
      'claude',
      refusedThenCarried({ restartAfter: { step: 'read-ci-once', beforeResume: () => {} } })
    )
    expect(observed.driverLegs).toBe(2)
    expect(observed.outcome).toBe('completed')
    expect(observed.world.carriedPosts).toHaveLength(2)
  })

  test('a carried post whose read-back names another head stops the publication', async () => {
    const observed = await runV2(
      'claude',
      refusedThenCarried({
        carriedPostBody: (body) => body.replace(/Judged head: \S+/, `Judged head: ${'f'.repeat(40)}`)
      })
    )
    expect(observed.outcome).not.toBe('completed')
    expect(observed.world.ciReads).toBe(0)
  })
})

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

    for (const agent of ['claude', 'codex'] as const) {
      test(`${agent}: a file that passed five head attempts and the base run is flaky, logged, and spends no extra Developer turn`, async () => {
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
    setUp: (world) => {
      world.commit(true)
      posted = world.approvalsOfHead(approvals)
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
        setUp: (world) => {
          world.commit(true)
          const clean = world.approvalsOfHead()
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
        setUp: (world) => {
          world.commit(true)
          const clean = world.approvalsOfHead()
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

const LIVE_LINE = 'bun test live.test.ts'
/** Names a vendor, so a host with no sign-in for it cannot run it. */
const VENDOR_LINE = 'bun test claude-live.test.ts'
const LIVE_BODY = `Closes #${TASK}\n\n## Test plan\n\n\`\`\`\nbun test a.test.ts → 0 fail\n\`\`\`\n`

/** The merge check's own grading of a body at the head the pull request holds. */
const graded = (body: string, command: string, head: string) =>
  evaluateTestPlanGate(body, `task/issue-${TASK}`, { liveCommands: [command], head }).verdict

const liveRun = (agent: (typeof AGENTS)[number], scenario: Scenario = {}) =>
  runV2(agent, { live: [LIVE_LINE], stagedBody: LIVE_BODY, ...scenario })

for (const agent of AGENTS) {
  describe(`live record of a first publication (${agent})`, () => {
    test('the passed line is on the body at the opened head before CI is read, and the line ran once', async () => {
      let openAtLiveRun: boolean | undefined
      const observed = await liveRun(agent, {
        after: {
          'run-live-checks': (world) => {
            openAtLiveRun = world.prOpen
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(openAtLiveRun).toBe(false)
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      const head = observed.world.remote
      const atCiRead = observed.world.bodyAtCiRead[0] as string
      expect(atCiRead).toContain(`- [x] **[live]** \`${LIVE_LINE}\` — passed at \`${head}\`, \`3\` passing`)
      expect(graded(atCiRead, LIVE_LINE, head)).toBe('pass')
    })

    test('a refused ready push with an unchanged head records the earlier pass, with one run of the line', async () => {
      const observed = await liveRun(agent, {
        failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
        developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined)
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.readyHeads).toHaveLength(2)
      expect(observed.world.readyHeads[1]).toBe(observed.world.readyHeads[0] as string)
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      expect(graded(observed.world.bodyAtCiRead[0] as string, LIVE_LINE, observed.world.remote)).toBe('pass')
    })

    test('a line the host cannot run is recorded unverified with its reason, and the merge stays held', async () => {
      const observed = await liveRun(agent, { live: [VENDOR_LINE], signedIn: false })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.liveRuns).toEqual([])
      const head = observed.world.remote
      expect(observed.world.body).toContain(
        `- [ ] **[live]** \`${VENDOR_LINE}\` — unverified at \`${head}\`: no claude subscription sign-in`
      )
      expect(graded(observed.world.body, VENDOR_LINE, head)).toBe('fail')
    })

    test('outcomes of another head are not recorded: the line runs again at the carried head', async () => {
      // The refused head takes a merge of a moved default branch: the approvals carry, and the line runs on the merge.
      const observed = await liveRun(agent, {
        failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
        developer: (attempt, world) =>
          attempt === 2
            ? {
                output: confident(90),
                act: () => {
                  world.moveMainWith({ 'other.ts': 'export const other = 1\n' })
                  world.mergeMainWith({}, true)
                }
              }
            : undefined
      })
      expect(observed.outcome).toBe('completed')
      const head = observed.world.remote
      expect(head).not.toBe(observed.world.readyHeads[0] as string)
      expect(observed.world.liveRuns).toEqual([LIVE_LINE, LIVE_LINE])
      expect(observed.world.body).not.toContain(observed.world.readyHeads[0] as string)
      expect(graded(observed.world.body, LIVE_LINE, head)).toBe('pass')
    })

    test('a body that already holds the same record is not written again', async () => {
      let healed = false
      const observed = await liveRun(agent, {
        evidenceResult: () => (healed ? { ok: true } : { ok: false, reason: 'policy_refusal', retryable: false }),
        continueAfterPause: {
          beforeResume: () => {
            healed = true
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.evidenceWrites).toHaveLength(2)
      expect(observed.world.bodyWrites).toHaveLength(1)
    })

    test('a tick the Principal set on an unverified line at the same head stays', async () => {
      const observed = await liveRun(agent, {
        live: [VENDOR_LINE],
        signedIn: false,
        after: {
          'open-pull-request': (world) => {
            world.body = withLiveRecord(world.body, [
              { command: VENDOR_LINE, head: world.remote, outcome: 'unverified', reason: 'earlier', ticked: true }
            ])
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.bodyWrites).toHaveLength(1)
      expect(observed.world.body).toContain(`- [x] **[live]** \`${VENDOR_LINE}\` — unverified`)
      expect(graded(observed.world.body, VENDOR_LINE, observed.world.remote)).toBe('pass')
    })

    test('a brief with no live line reaches the CI read with no body write and no live record', async () => {
      const observed = await runV2(agent, { stagedBody: LIVE_BODY })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.bodyAtCiRead).toHaveLength(1)
      expect(observed.world.bodyWriteAttempts).toBe(0)
      expect(observed.world.body).not.toContain('VINAYA:LIVE')
    })
  })

  describe(`live record that cannot be written (${agent})`, () => {
    test('one failed write is tried exactly once more, and the run goes on', async () => {
      const observed = await liveRun(agent, { bodyWriteFails: (attempt) => attempt === 1 })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.bodyWriteAttempts).toBe(2)
      expect(graded(observed.world.body, LIVE_LINE, observed.world.remote)).toBe('pass')
    })

    test('two failed writes pause as infrastructure before any CI read, naming the pull request and head', async () => {
      const observed = await liveRun(agent, { bodyWriteFails: () => true })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.bodyWriteAttempts).toBe(2)
      expect(observed.world.ciReads).toBe(0)
      expect(observed.world.evidenceWrites).toEqual([])
      const refused = observed.steps.find((step) => step.node === 'read-ci-once')?.stdout
      expect(refused).toContain(`pull request #${PR}`)
      expect(refused).toContain(observed.world.remote)
      expect(observed.rawEvents.filter((event) => event.event === 'paused')).toMatchObject([
        { reason_code: 'infrastructure', cause: 'evidence-not-written' }
      ])
    })

    test('the resume writes the record, and the line ran once in all', async () => {
      let healed = false
      const observed = await liveRun(agent, {
        bodyWriteFails: () => !healed,
        continueAfterPause: {
          beforeResume: () => {
            healed = true
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.driverLegs).toBe(2)
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      expect(graded(observed.world.bodyAtCiRead[0] as string, LIVE_LINE, observed.world.remote)).toBe('pass')
    })
  })
}

// A carried head is a new commit, so the brief's `[live]` lines run on it before the ready push: after a repair of
// a published pull request found by a fresh run, after one inside the run that approved it, and after a refused
// ready push.
const passedAt = (body: string, head: string) =>
  body.includes(`- [x] **[live]** \`${LIVE_LINE}\` — passed at \`${head}\``)

/** A published, approved pull request a fresh run repairs with a merge that leaves its own patch as it was. */
const publishedRepair = (extra: Scenario = {}) => {
  const { scenario, merged } = approvedThenConflicting(KEPT_BOTH, {
    live: [LIVE_LINE],
    stagedBody: LIVE_BODY,
    ...extra
  })
  const setUp = scenario.setUp
  scenario.setUp = (world) => {
    setUp?.(world)
    world.body = LIVE_BODY
  }
  return { scenario, merged }
}

/** A run that approves and publishes, then repairs a conflict its own CI read left behind. */
const repairInTheApprovingRun = (extra: Scenario = {}) => {
  const heads = { judged: '', merged: '' }
  const scenario: Scenario = {
    live: [LIVE_LINE],
    stagedBody: LIVE_BODY,
    setUp: (world) => {
      world.moveMainWith({ [ASSERTION]: assertion() })
      world.git('merge', '-q', '--ff-only', world.mainTip())
    },
    reviewer: (role, attempt, world) => {
      if (role === 'code-reviewer' && attempt === 1)
        world.moveMainWith({ [ASSERTION]: assertion(MAIN_CALL), ...MAIN_ONLY })
      return 'approve'
    },
    developer: (attempt, world) =>
      attempt === 1
        ? {
            output: confident(90),
            act: () => {
              heads.judged = world.commitFiles({ [ASSERTION]: assertion(OWN_CALL) }, true)
              world.staged = { title: 'Feat(sample): Do the thing', body: LIVE_BODY }
              world.remoteAfterTurn.push(world.remote)
            }
          }
        : attempt === 2
          ? {
              output: confident(90),
              act: () => {
                heads.merged = world.mergeMainWith({ [ASSERTION]: KEPT_BOTH }, true)
              }
            }
          : undefined,
    ...extra
  }
  return { scenario, heads }
}

/** A turn that only merges a moved default branch, leaving the pull request's own patch as it was. */
const mergeOnly = (attempt: number, world: World) => ({
  output: confident(90),
  act: () => {
    world.moveMainWith({ [`other-${attempt}.ts`]: 'export const other = 1\n' })
    world.mergeMainWith({}, true)
  }
})

/** A refused ready push before any pull request, then turns that only merge the moved default branch. */
const refusedThenMerged = (extra: Scenario = {}): Scenario => ({
  live: [LIVE_LINE],
  stagedBody: LIVE_BODY,
  failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
  developer: (attempt, world) => (attempt === 1 ? undefined : mergeOnly(attempt, world)),
  ...extra
})

for (const agent of AGENTS) {
  describe(`live check on a carried head (${agent})`, () => {
    test('after a repair of a published pull request in a fresh run, the line runs once at the new head', async () => {
      const { scenario, merged } = publishedRepair()
      const observed = await runV2(agent, scenario)
      const head = merged[0] as string
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      expect(observed.gateRuns).toBe(0)
      expect(passedAt(observed.world.body, head)).toBe(true)
      expect(graded(observed.world.body, LIVE_LINE, head)).toBe('pass')
      const nodes = observed.steps.map((step) => step.node)
      expect(nodes.indexOf('run-live-checks')).toBeGreaterThan(-1)
      expect(nodes.indexOf('run-live-checks')).toBeLessThan(nodes.indexOf('ready-push'))
    })

    test('after a repair inside the run that approved it, the line runs once at the new head', async () => {
      const { scenario, heads } = repairInTheApprovingRun()
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      // Once on the approved head, once on the merge.
      expect(observed.world.liveRuns).toEqual([LIVE_LINE, LIVE_LINE])
      expect(records(observed, 'run-live-checks').map((record) => record.head)).toEqual([heads.judged, heads.merged])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(passedAt(observed.world.body, heads.merged)).toBe(true)
      expect(graded(observed.world.body, LIVE_LINE, heads.merged)).toBe('pass')
    })
  })

  describe(`live check does not repeat (${agent})`, () => {
    const unchanged = (extra: Scenario = {}): Scenario => ({
      live: [LIVE_LINE],
      stagedBody: LIVE_BODY,
      failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
      developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined),
      ...extra
    })
    const ranOnce = (observed: Awaited<ReturnType<typeof runV2>>) => {
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      expect(passedAt(observed.world.body, observed.world.remote)).toBe(true)
      expect(graded(observed.world.body, LIVE_LINE, observed.world.remote)).toBe('pass')
    }

    test('a refused ready push with an unchanged head and no pull request', async () => {
      const observed = await runV2(agent, unchanged())
      expect(records(observed, 'run-live-checks')).toHaveLength(2)
      ranOnce(observed)
    })

    test('a restart behind the live check of a carried head', async () => {
      const observed = await runV2(
        agent,
        unchanged({ restartAfter: { step: 'run-live-checks', occurrence: 2, beforeResume: () => {} } })
      )
      expect(observed.driverLegs).toBe(2)
      ranOnce(observed)
    })
  })

  describe(`live check fails on a carried head (${agent})`, () => {
    test('the Developer gets the failed line and both reviewers judge the next head', async () => {
      // The fix leaves the pull request's own patch as it was: the posted approvals would carry, were they not withdrawn.
      const { scenario, merged } = publishedRepair({ liveFails: (run) => run === 1 })
      const repair = scenario.developer
      scenario.developer = (attempt, world) => (attempt === 2 ? mergeOnly(attempt, world) : repair?.(attempt, world))
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.prompts.developer[1]).toContain(LIVE_LINE)
      expect(observed.prompts.developer[1]).toContain(merged[0] as string)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(observed.world.remote).not.toBe(merged[0] as string)
      expect(graded(observed.world.body, LIVE_LINE, observed.world.remote)).toBe('pass')
    })

    test('after a failure in the run that approved the head, an unchanged own patch is reviewed in full', async () => {
      const observed = await runV2(agent, refusedThenMerged({ liveFails: (run) => run === 2 }))
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      expect(observed.prompts.developer[2]).toContain(LIVE_LINE)
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(observed.spawns['security-reviewer']).toBe(2)
    })

    test('at the last allowed round the run pauses with max_rounds', async () => {
      const { scenario } = publishedRepair({ liveFails: () => true, policy: { maxRounds: 1 } })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('pause:max_rounds')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.world.readyRuns).toEqual([])
    })

    test('at the last round of the run that approved it, the close is logged once as stopped', async () => {
      const { scenario } = repairInTheApprovingRun({ liveFails: (run) => run === 2, policy: { maxRounds: 1 } })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('pause:max_rounds')
      const closes = observed.rawEvents.filter((event) => event.event === 'journal_finalized')
      expect(closes.map((event) => event.result)).toEqual(['stopped'])
      expect(observed.rawEvents.filter((event) => event.event === 'paused')).toHaveLength(1)
    })
  })

  describe(`completion events after a carried live check (${agent})`, () => {
    const loggedOnce = (observed: Awaited<ReturnType<typeof runV2>>) => {
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(records(observed, 'run-live-checks')).toHaveLength(2)
      const green = observed.rawEvents.filter((event) => event.event === 'round_ended' && event.outcome === 'green')
      expect(green).toHaveLength(1)
      const closes = observed.rawEvents.filter((event) => event.event === 'journal_finalized')
      expect(closes.map((event) => event.result)).toEqual(['merged_ready'])
    }

    test('after a repair in the run that approved it, the round end and the close are each logged once', async () => {
      const { scenario } = repairInTheApprovingRun()
      loggedOnce(await runV2(agent, scenario))
    })

    test('after a refused ready push and a merge, the round end and the close are each logged once', async () => {
      loggedOnce(await runV2(agent, refusedThenMerged()))
    })
  })
}
