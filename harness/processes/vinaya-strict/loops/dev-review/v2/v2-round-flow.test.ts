import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import { initialLoopState } from '@harness/workflow/tools/dev-review-policy/types'
import {
  appendRefusalReceipt,
  createActions,
  readRefusalReceipts,
  refusalLedgerPath,
  type TaskInput
} from '@harness/workflow/executing/actions'
import {
  OUTSIDE_SURFACE_UNRULED_REASON,
  tallyRefusals,
  type RefusalReceipt
} from '@harness/workflow/executing/developer/developer-turn-result'
import { BESIDE_NOTE_V2 } from '@harness/workflow/executing/developer-prompt'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { publicationComment } from '../driver/publication'
import type { Journal } from '@harness/workflow/tools/dev-review-policy/types'
import { writeRunLifecycleEvent } from '../driver/driver-lifecycle'
import { heldVerdictPath } from '../driver/reviewer-dispatch'
import { reviewerCandidateDir } from '../driver/reviewer-isolation'
import { attributeOf, createRunLifecycleWorld, eventNameOf } from '@harness/workflow/tests/run-lifecycle-world'
import { observeGitReads, setGitReadMemoEnabled, type GitReadEvent } from './git-read-memo'
import {
  ALL_TESTS,
  AGENTS,
  confident,
  PR,
  records,
  review,
  TASK,
  runV2,
  type World,
  setUpWorld,
  tearDownWorld
} from './v2-world'
import { askToLookInside, fixtureGit, innerRepository } from '@harness/workflow/tests/inner-repository-fixture'

// Version 2 of the developer-review Flow (review locally, push once), end to end on the real runner, Flow and
// actions with fakes for the forge, the ready push and the agents. This file holds approval in round 1, the
// Developer's refusals and requests, the run Log, and the Developer's assumptions; the other `v2-round-*` files
// hold the rest of the round.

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

for (const agent of AGENTS) {
  describe(`the publication comment of a real run (${agent})`, () => {
    const commentOf = (published: Record<string, unknown>) =>
      publicationComment(published.journal as Journal, published.expectedHead as string)

    test('a task approved in its second round publishes both rounds and the stated confidence', async () => {
      const observed = await runV2(agent, {
        developer: (attempt, world) =>
          attempt === 2
            ? {
                output: confident(70, ['R1-CR-1']),
                act: () => {
                  world.commitFiles({ 'fix.ts': 'export const fix = 1\n' }, true)
                  world.remoteAfterTurn.push(world.remote)
                }
              }
            : undefined,
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.published).toHaveLength(1)
      // No round comment was ever posted on the pull request: the rounds come from the run's own record.
      expect(observed.markers).toEqual([])
      const [published] = observed.published
      expect(commentOf(published!)).toBe(
        `<!-- vinaya:loop:published head=${published!.expectedHead} confidence=1:-,2:70 -->\n\nThe review is finished after 2 rounds, and the two verdicts are in the comments above.\n\n### Found in review and repaired\n\nAn earlier round raised these remarks, and the last review no longer raises them.\n\n- Round 1, code reviewer, BLOCKER, sample.ts: a blocking finding to address`
      )
    })

    test('a check red then green within the first round gives one entry and counts one round', async () => {
      const observed = await runV2(agent, {
        gates: [
          { code: 1, output: 'checks failed' },
          { code: 0, output: 'checks passed' }
        ]
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.published).toHaveLength(1)
      const [published] = observed.published
      expect((published!.journal as Journal).rounds.map((r) => r.round)).toEqual([1, 1])
      expect(commentOf(published!)).toBe(
        `<!-- vinaya:loop:published head=${published!.expectedHead} confidence=1:- -->\n\nThe review is finished after 1 round, and the two verdicts are in the comments above.`
      )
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

    test('asked again after the publication was refused for that path pauses with the question', async () => {
      const question = 'May I edit `packages/log/src/a.ts`?'
      const observed = await runV2(agent, {
        developer: (attempt, world) => {
          const turn = reporting(
            () => widening(question),
            (n) => n === 1
          )(attempt, world)
          if (attempt === 1) return turn
          // The correction turn publishes as it was told, and the publication is refused.
          return {
            ...turn,
            act: () =>
              appendRefusalReceipt(refusalLedgerPath(world.runtimeDir, TASK), {
                id: 'refused-publication',
                kind: 'tool_refusal',
                tool: 'publish_changes',
                check: 'scope-boundary',
                reason: OUTSIDE_SURFACE_UNRULED_REASON
              })
          }
        }
      })
      expect(observed.outcome).toBe('pause:escalation')
      expect(observed.spawns.developer).toBe(2)
      const ledger = readRefusalReceipts(refusalLedgerPath(observed.world.runtimeDir, TASK))
      expect(ledger.map((receipt) => receipt.check)).toEqual(['widen-not-needed', 'scope-boundary'])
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
  describe(`the cases beside the change reach both reviewers (${agent})`, () => {
    test('the launch carries the text, and the judged round’s entries reach both reviewers without an earlier round’s', async () => {
      const observed = await runV2(agent, {
        developer: reporting((attempt) =>
          confident(90, attempt === 1 ? [] : ['R1-CR-1'], [`Beside: sample.ts, case of turn ${attempt}, line 1`])
        ),
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.prompts.developer).toHaveLength(2)
      for (const prompt of observed.prompts.developer) expect(prompt).toContain(BESIDE_NOTE_V2)
      for (const role of ['code-reviewer', 'security-reviewer'] as const) {
        expect(observed.prompts[role][0]).toContain('Beside: sample.ts, case of turn 1')
        expect(observed.prompts[role][1]).toContain('Beside: sample.ts, case of turn 2')
        expect(observed.prompts[role][1]).not.toContain('case of turn 1')
      }
    })

    test('a result without such an entry is accepted', async () => {
      const observed = await runV2(agent, {
        developer: reporting(() => confident(90, [], ['an assumption only']))
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.prompts.developer[0]).toContain(BESIDE_NOTE_V2)
    })
  })
}

for (const agent of AGENTS) {
  describe(`a round beside an inner repository of the default branch (${agent})`, () => {
    test('a whole round ends approved and the controller starts its program at no point', async () => {
      const hold = fixtureDir('v2-inner-repository-')
      let main: ReturnType<typeof innerRepository> | undefined
      let task: ReturnType<typeof innerRepository> | undefined
      let worktreePath = ''
      const observed = await runV2(agent, {
        seedRepository: (repo, git) => {
          main = innerRepository(join(repo, 'dep'), join(hold, 'held'), { name: 'main' })
          askToLookInside(repo, 'dep')
          git('add', '.gitmodules', 'dep')
          git('commit', '-q', '-m', 'record an inner repository')
        },
        seedWorktree: (worktree, repo) => {
          worktreePath = worktree
          fixtureGit(worktree, 'clone', '-q', join(repo, 'dep'), 'dep')
          task = innerRepository(join(worktree, 'dep'), join(hold, 'held'), { name: 'task', existing: true })
          main!.arm()
          task.arm()
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns['code-reviewer']).toBe(1)
      // The world's own git and its stand-in Developer carry the world's identity; theirs are not the controller's.
      const controller = [...main!.starts(), ...task!.starts()].filter((line) => !/user\.name(=|'=')t'/.test(line))
      expect(controller).toEqual([])
      // The program was there to start all along.
      task!.forget()
      fixtureGit(worktreePath, 'status', '--porcelain')
      expect(task!.starts().length).toBeGreaterThan(0)
    })
  })
}

/** Every round copy of the code on the disk now, as `<round>/<name>`. */
function roundCopies(world: World): string[] {
  const rounds = dirname(dirname(reviewerCandidateDir(world.runtimeDir, TASK, 1)))
  if (!existsSync(rounds)) return []
  return readdirSync(rounds)
    .flatMap((round) =>
      readdirSync(join(rounds, round))
        .filter((name) => name === 'candidate' || /-scratch(-retry\d+)?$/.test(name))
        .map((name) => `${round}/${name}`)
    )
    .sort()
}

const heldVerdicts = (world: World, round: number) =>
  (['reviewer', 'security'] as const).map((role) => existsSync(heldVerdictPath(world.runtimeDir, TASK, round, role)))

for (const agent of AGENTS) {
  describe(`a round's copies are removed when its reviews end (${agent})`, () => {
    test("a round's copies are removed when its reviews end: sent back, then approved", async () => {
      const atReview: string[][] = []
      const observed = await runV2(agent, {
        reviewer: (role, attempt, world) => {
          if (role === 'code-reviewer') atReview.push(roundCopies(world))
          return role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve'
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(atReview).toHaveLength(2)
      expect(atReview[0]).toContain('1/candidate')
      expect(atReview[1]).toContain('2/candidate')
      expect(atReview[1]!.filter((copy) => copy.startsWith('1/'))).toEqual([])
      expect(roundCopies(observed.world)).toEqual([])
      for (const round of [1, 2]) expect(heldVerdicts(observed.world, round)).toEqual([true, true])
    })

    test("a round's copies are removed when its reviews end: kept while a reviewer is tried again", async () => {
      const atReview: Array<{ copies: string[]; candidate: string }> = []
      const observed = await runV2(agent, {
        reviewer: (role, attempt, world) => {
          if (role !== 'code-reviewer') return 'approve'
          const { ino, birthtimeMs } = statSync(reviewerCandidateDir(world.runtimeDir, TASK, 1))
          atReview.push({ copies: roundCopies(world), candidate: `${ino}:${birthtimeMs}` })
          return attempt === 1 ? { output: { nothing: 'usable' } } : 'approve'
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(atReview).toHaveLength(2)
      expect(atReview[1]!.candidate).toBe(atReview[0]!.candidate)
      for (const copy of atReview[0]!.copies) expect(atReview[1]!.copies).toContain(copy)
      expect(roundCopies(observed.world)).toEqual([])
      expect(heldVerdicts(observed.world, 1)).toEqual([true, true])
    })
  })
}

describe('a round reviewed again gets fresh copies', () => {
  test('a round reviewed again gets fresh copies: only the base moved while the head stayed', async () => {
    let earlier = ''
    let head = ''
    const starts: Array<{ work: string | null; head: string }> = []
    const observed = await runV2('claude', {
      developer: (_attempt, world) => ({
        output: confident(90),
        act: () => {
          earlier = world.commitFiles({ 'earlier.ts': 'export const earlier = 1\n' }, false)
          head = world.commitFiles({ 'work.ts': 'export const work = 1\n' }, true)
          world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
          world.remoteAfterTurn.push(world.remote)
        }
      }),
      reviewer: (role, attempt, world, prompt) => {
        const dir = /(\/[^\s`'"]*\/(?:reviewer|security)-scratch[^/\s`'"]*)\//.exec(prompt)?.[1]
        const file = dir === undefined ? undefined : join(dir, 'work.ts')
        starts.push({
          work: file !== undefined && existsSync(file) ? readFileSync(file, 'utf8') : null,
          head: /headSha (\S+), and manifestDigest/.exec(prompt)?.[1] ?? ''
        })
        // The default branch takes the branch's first commit: the merge base moves, the judged head does not.
        if (role === 'code-reviewer' && attempt === 1) world.git('update-ref', 'refs/remotes/origin/main', earlier)
        return 'approve'
      }
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns['code-reviewer']).toBe(2)
    expect(observed.spawns['security-reviewer']).toBe(2)
    expect(observed.spawns.developer).toBe(1)
    expect(starts).toHaveLength(4)
    for (const start of starts) expect(start).toEqual({ work: 'export const work = 1\n', head })
    expect(roundCopies(observed.world)).toEqual([])
  })
})

for (const agent of AGENTS) {
  describe(`the repaired remarks of a real run (${agent})`, () => {
    const firstRoundRaisesTwo: NonNullable<Parameters<typeof runV2>[1]>['reviewer'] = (
      role,
      attempt,
      world,
      prompt
    ) => {
      if (role !== 'code-reviewer' || attempt !== 1) return 'approve'
      const output = review(role, prompt, world, true)
      output.reviewResult.findings.push({
        severity: 'MINOR',
        file: 'sample.ts',
        line: 40,
        description: 'a small remark about a name'
      })
      return { output }
    }
    const listed = [
      '- Round 1, code reviewer, BLOCKER, sample.ts: a blocking finding to address',
      '- Round 1, code reviewer, MINOR, sample.ts: a small remark about a name'
    ].join('\n')

    for (const stopped of [false, true]) {
      test(`a blocking and a small remark repaired after round 1 reach the closing comment${stopped ? ' of a stopped and continued run' : ''}`, async () => {
        const observed = await runV2(agent, {
          reviewer: firstRoundRaisesTwo,
          ...(stopped ? { restartAfter: { step: 'assess-round', beforeResume: () => {} } } : {})
        })
        expect(observed.outcome).toBe('completed')
        expect(observed.driverLegs).toBe(stopped ? 2 : 1)
        const [published] = observed.published
        const comment = publicationComment(published!.journal as Journal, published!.expectedHead as string)
        expect(comment.endsWith(`\n\n${listed}`)).toBe(true)
      })
    }
  })
}
