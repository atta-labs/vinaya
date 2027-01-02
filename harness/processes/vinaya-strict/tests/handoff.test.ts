import { initialLoopState, type VerdictObservation } from '../tools/dev-review-policy/types'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { afterEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { createRunControl } from '@attalabs/vinaya-engine'
import {
  acceptedScopeResultOf,
  escalationPrOf,
  pauseGrantsBareResume,
  readPauseState,
  askAboutUnretriedPause,
  resolveEscalation,
  writeEscalationRecord,
  writePauseState,
  type PauseState
} from '../loops/dev-review/driver/pause-resume'
import {
  DispatchSignInRefused,
  DispatchUsageLimit,
  FORGE_OUTAGE_PAUSE_DETAIL,
  MAX_INFRASTRUCTURE_RETRIES
} from '../loops/dev-review/driver/round-assess'
import { renderNoPushStopComment, renderPauseComment } from '../loops/dev-review/driver/pause-resume'
import { createActions, judgeBeforeMechanicalGates, type TaskInput } from '../executing/actions'
import { readinessRefusedForLimit } from '../loops/dev-review/run-control/start-readiness'
import {
  createHandoff,
  type Handoff,
  type HandoffResult,
  type HandoffRun,
  type PauseRequest
} from '../executing/handoff'
import { createVinayaLogProducers, handoffHaltReason } from '../executing/log-events'
import { takeHandoffCause } from '../executing/pause-cause'
import { keepRunWords, readRunWords, runWordsPath, type WordsToKeep } from '../executing/run-words'
import { heldReviews } from './round-fakes'
import {
  askAboutHeldPause,
  liveResumeDeps,
  type SuperviseDeps,
  superviseEngine,
  watchForRuling
} from '../bin/run-lifecycle'
import { recordedHandoff } from './handoff-fakes'
import { runRecorder } from '@harness/kernel/log/run-recorder'
import { cleanupWorlds, type LoopWorld, makeWorld, withWorldEnv } from './driver/dev-review-loop-harness'
import { personRecordsOf } from './driver/person-span-support'

const TASK = 9
const BRANCH = 'task/issue-9'

type Action = (context: never) => Promise<{ exitCode: number; stdout?: string }> | { exitCode: number; stdout?: string }

// A worktree whose `origin/main` sits one commit behind HEAD, so the gate observation can read a diff.
function worktree(): string {
  const dir = fixtureDir('handoff-wt-')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-q')
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  writeFileSync(join(dir, 'b.txt'), 'b\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'change')
  return dir
}

/** One run's handoff over a run folder of its own, the records and posts recorded in order. */
function setup(options: {
  agent: 'claude' | 'codex'
  pr?: number | null
  versions?: () => never
  runtimeDir?: string
  /** The restarts the supervisor has already spent on the task. */
  restarts?: number
  /** The checkpoint generation the run names; absent, the run names none. */
  generation?: () => number | null
  /** How the run keeps the words of a stop, when the test keeps them. */
  keep?: Parameters<typeof keepRunWords>[2]
  /** Whether the run continues a moved review input by itself, as version 2 does. */
  inputRecovery?: boolean
  waitForIssuePost?: Promise<void>
  /** How the run reads its head, when the test makes the read fail. */
  head?: () => string
}) {
  const invocations: unknown[] = []
  const runtimeDir = options.runtimeDir ?? fixtureDir('handoff-run-')
  const control = createRunControl()
  const recorded = recordedHandoff()
  // The pause record must already be on disk when the forge is told: a comment is the last thing written.
  const onDisk: boolean[] = []
  const inner = recorded.deps
  const reported: string[] = []
  const deps = {
    ...inner,
    rateLimitReader: () => '{"resources":{}}',
    report: (line: string) => void reported.push(line),
    ...(options.restarts === undefined ? {} : { readRestarts: () => options.restarts as number }),
    postPauseComment: (...args: Parameters<typeof inner.postPauseComment>) => {
      onDisk.push(readPauseState(runtimeDir, TASK) !== null)
      invocations.push(args[6])
      return inner.postPauseComment(...args)
    },
    postIssuePauseComment: async (...args: Parameters<typeof inner.postIssuePauseComment>) => {
      onDisk.push(readPauseState(runtimeDir, TASK) !== null)
      if (options.waitForIssuePost) await options.waitForIssuePost
      return inner.postIssuePauseComment(...args)
    }
  }
  let pr: number | null = options.pr === undefined ? 70 : options.pr
  const run: HandoffRun = {
    task: TASK,
    branch: BRANCH,
    runtimeDir,
    runId: 'run-1',
    agent: options.agent,
    round: () => 2,
    head: options.head ?? (() => 'abc123'),
    ...(options.generation ? { generation: options.generation } : {}),
    prNumber: () => pr,
    versions:
      options.versions ??
      (() => ({ briefHash: 'brief', objectivesVersion: 'objectives', rulingOrdinal: 3, policyDigest: 'policy' })),
    halt: (reason) => control.halt(handoffHaltReason(reason)),
    ...(options.inputRecovery ? { inputRecovery: true } : {}),
    ...(options.keep
      ? {
          keepWords: (words: WordsToKeep) =>
            keepRunWords(runWordsPath(runtimeDir, TASK), { ...words, runId: 'log-run' }, options.keep)
        }
      : {})
  }
  const handoff = createHandoff(run, 'loop-1', deps)
  return {
    handoff,
    reported,
    control,
    recorded,
    runtimeDir,
    onDisk,
    invocations,
    setPr: (n: number | null) => {
      pr = n
    }
  }
}

/** A fresh run over a run folder an earlier one left behind. */
function again(first: ReturnType<typeof setup>, agent: 'claude' | 'codex') {
  return setup({ agent, runtimeDir: first.runtimeDir })
}

const blocking = {
  id: 'F1',
  severity: 'blocker',
  state: 'open',
  severityScale: 'code-review',
  policyTreatment: 'blocking'
} as const

const verdictsOf = (reviewer: VerdictObservation): VerdictObservation[] => [
  reviewer,
  { role: 'security', verdict: 'PASS', objectives: [], findings: [] }
]

/** The assess-round action over a task whose rounds observe `rounds` in turn, handing off through `handoff`. */
function assessing(handoff: Handoff, rounds: VerdictObservation[][]) {
  let round = 0
  const task = {
    worktreePath: worktree(),
    loopState: initialLoopState({
      loopId: 'loop-1',
      task: TASK,
      reviewers: ['reviewer', 'security'],
      models: {},
      maxRounds: 5,
      maxTaskMinutes: 0
    }),
    handoff,
    reviewRound: () => round + 1
  } as unknown as TaskInput
  const actions = createActions(task)
  const gateAction = actions['vinaya.assess-gate'] as unknown as Action
  const action = actions['vinaya.assess-round'] as unknown as Action
  const develop = {
    kind: 'agent-spawn',
    nodeId: 'develop',
    exitCode: 0,
    events: [{ turnResult: { confidence: 90, confidenceExplanation: 'tested' } }]
  }
  const gate = {
    kind: 'mechanical',
    nodeId: 'run-mechanical-gates',
    exitCode: 0,
    stdout: '',
    stderr: '',
    durationMs: 5
  }
  const results: Record<string, unknown> = { develop, 'run-mechanical-gates': gate }
  // Each round: the gate assessed first, then the verdicts the reviewer step held for it.
  return async () => {
    const gated = await gateAction({ results } as never)
    results['assess-gate'] = { kind: 'mechanical', nodeId: 'assess-gate', ...gated }
    results['validate-reviewer-outputs'] = { kind: 'mechanical', ...heldReviews(round + 1, rounds[round]!) }
    const result = await action({ results } as never)
    results['assess-round'] = { kind: 'mechanical', nodeId: 'assess-round', ...result }
    round += 1
    return result
  }
}

for (const agent of ['claude', 'codex'] as const) {
  describe(`a pause on the Engine path (${agent})`, () => {
    test('the step and a repeated pause wait for the Issue post before halting', async () => {
      let finishPost!: () => void
      const waitForIssuePost = new Promise<void>((resolve) => {
        finishPost = resolve
      })
      const { handoff, control, recorded, onDisk } = setup({ agent, pr: null, waitForIssuePost })
      const assess = assessing(handoff, [
        verdictsOf({ role: 'reviewer', verdict: 'ESCALATE', objectives: [], findings: [] })
      ])
      let stepEnded = false
      const step = assess().then((result) => {
        stepEnded = true
        return result
      })
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(onDisk).toEqual([true])
      expect(control.halted).toBe(false)
      expect(stepEnded).toBe(false)

      const repeated = handoff.pause({ reason: 'escalation', detail: 'duplicate request' })
      finishPost()
      expect((await step).exitCode).toBe(1)
      expect(await repeated).toMatchObject({ repeated: true, commentPosted: true })
      expect(recorded.calls).toEqual(['escalation:escalation', 'pause-state:escalation', 'comment:issue:escalation'])
      expect(control.halted).toBe(true)
    })

    test('a pause that failed before the halt is tried again by the next call', async () => {
      let reads = 0
      const head = () => {
        if (reads++ === 0) throw new Error('the head could not be read')
        return 'abc123'
      }
      const { handoff, control } = setup({ agent, pr: null, head })
      await expect(handoff.pause({ reason: 'escalation', detail: 'first' })).rejects.toThrow('could not be read')
      expect(control.halted).toBe(false)
      expect(await handoff.pause({ reason: 'escalation', detail: 'second' })).toMatchObject({ repeated: false })
      expect(control.halted).toBe(true)
    })

    test('an infrastructure pause the handoff halts writes the cause its typed error names; any other writes none', async () => {
      const endOf = async (reason: string, error?: Error) => {
        const { handoff, control } = setup({ agent, pr: null })
        await handoff.pause({
          reason: reason as never,
          detail: 'detail text that names nothing',
          ...(error === undefined ? {} : { error })
        })
        const producers = createVinayaLogProducers({ loopId: 'loop-1', task: TASK })
        const ended = producers.runEnded?.({
          outcome: { reason: 'paused', haltReason: control.haltReason },
          cancelled: false,
          steps: {}
        })
        return ended?.find((event) => event.event === 'paused') as Record<string, unknown>
      }
      expect((await endOf('infrastructure', new Error('API rate limit already exceeded for user ID 1'))).cause).toBe(
        'forge-rate-limit'
      )
      expect((await endOf('infrastructure', new DispatchSignInRefused('claude', 'the developer'))).cause).toBe(
        'sign-in-refused'
      )
      expect((await endOf('infrastructure')).cause).toBe('unknown')
      expect(await endOf('escalation')).not.toHaveProperty('cause')
      expect(await endOf('refusal_cap')).not.toHaveProperty('cause')
    })

    test('an escalation writes the escalation record, then the pause record, then one comment, and halts the run', async () => {
      const { handoff, control, recorded, runtimeDir, onDisk } = setup({ agent, pr: null })
      const assess = assessing(handoff, [
        verdictsOf({ role: 'reviewer', verdict: 'ESCALATE', objectives: [], findings: [] })
      ])
      const result = await assess()
      // The action returns the decision; it does not throw to pause.
      expect(result.exitCode).toBe(1)
      expect(JSON.parse(result.stdout ?? '').decision).toMatchObject({ type: 'pause', reason: 'escalation' })
      expect(recorded.calls).toEqual(['escalation:escalation', 'pause-state:escalation', 'comment:issue:escalation'])
      expect(onDisk).toEqual([true])
      expect(control.halted).toBe(true)
      expect(control.haltReason).toBe(handoffHaltReason('escalation'))
      const held = readPauseState(runtimeDir, TASK)
      expect(held).toMatchObject({
        task: TASK,
        round: 2,
        head: 'abc123',
        branch: BRANCH,
        prNumber: null,
        reason: 'escalation',
        agent,
        escalationId: `${TASK}-2-abc123`
      })
    })

    test('an outage pause writes its escalation record with no forge read and spends no infrastructure retry', async () => {
      const reads: string[] = []
      const { handoff, recorded, runtimeDir } = setup({
        agent,
        pr: null,
        versions: () => {
          reads.push('versions')
          throw new Error('gh: Service Unavailable (HTTP 503)')
        }
      })
      const result = await handoff.pause({ reason: 'infrastructure', detail: FORGE_OUTAGE_PAUSE_DETAIL })
      expect(reads).toEqual([])
      expect(recorded.calls).toEqual([
        'escalation:infrastructure',
        'pause-state:infrastructure',
        'comment:issue:infrastructure'
      ])
      expect(result.infrastructureRetries).toBe(0)
      const held = readPauseState(runtimeDir, TASK)
      expect(held).toMatchObject({
        reason: 'infrastructure',
        infrastructureRetries: 0,
        detail: FORGE_OUTAGE_PAUSE_DETAIL
      })
      expect(held?.escalationId).toBeDefined()
      // Any other infrastructure pause with no error still spends one.
      const other = setup({ agent, pr: null })
      expect(
        (await other.handoff.pause({ reason: 'infrastructure', detail: 'something else' })).infrastructureRetries
      ).toBe(1)
    })

    test('an accepted needs_ruling result is bound to the pause record by task, round, head, generation and escalation', async () => {
      const { handoff, runtimeDir } = setup({ agent, pr: null })
      await handoff.pause({
        reason: 'escalation',
        detail: 'the Developer asks for a ruling',
        acceptedResult: {
          question: 'May the Surface widen to `a/b`?',
          decisions: ['widen_surface', 'stop_task'],
          summary: 'needs a/b'
        }
      })
      const held = readPauseState(runtimeDir, TASK) as PauseState
      expect(held.acceptedResult).toEqual({
        status: 'needs_ruling',
        task: TASK,
        round: 2,
        head: 'abc123',
        escalationId: `${TASK}-2-abc123`,
        question: 'May the Surface widen to `a/b`?',
        decisions: ['widen_surface', 'stop_task'],
        summary: 'needs a/b'
      })
      expect(acceptedScopeResultOf(held)).toEqual(held.acceptedResult as never)
      // A reader holding the pause after the head moved, or a different escalation, never takes the result for its own.
      expect(acceptedScopeResultOf({ ...held, head: 'moved' })).toBeNull()
      expect(acceptedScopeResultOf({ ...held, escalationId: `${TASK}-2-abc123-2` })).toBeNull()
      expect(acceptedScopeResultOf({ ...held, round: 3 })).toBeNull()
      expect(
        acceptedScopeResultOf({ ...held, acceptedResult: { ...held.acceptedResult!, decisions: 'x' as never } })
      ).toBeNull()
    })

    test('the generation the checkpoint names is carried; a generation read that fails leaves it out', async () => {
      const first = setup({ agent, pr: null, generation: () => 3 })
      await first.handoff.pause({
        reason: 'escalation',
        detail: 'd',
        acceptedResult: { question: 'q', decisions: ['widen_surface'], summary: 's' }
      })
      expect(readPauseState(first.runtimeDir, TASK)?.acceptedResult?.generation).toBe(3)
      const second = setup({
        agent,
        pr: null,
        generation: () => {
          throw new Error('checkpoint not read yet')
        }
      })
      await second.handoff.pause({
        reason: 'escalation',
        detail: 'd',
        acceptedResult: { question: 'q', decisions: ['widen_surface'], summary: 's' }
      })
      expect(readPauseState(second.runtimeDir, TASK)?.acceptedResult).not.toHaveProperty('generation')
    })

    test('a pause with no accepted result, and one whose escalation record could not be written, bind nothing', async () => {
      const plain = setup({ agent, pr: null })
      await plain.handoff.pause({ reason: 'escalation', detail: 'd' })
      expect(readPauseState(plain.runtimeDir, TASK)).not.toHaveProperty('acceptedResult')
      const unrecorded = setup({
        agent,
        pr: null,
        versions: () => {
          throw new Error('forge unreachable')
        }
      })
      await unrecorded.handoff.pause({
        reason: 'escalation',
        detail: 'd',
        acceptedResult: { question: 'q', decisions: ['widen_surface'], summary: 's' }
      })
      const held = readPauseState(unrecorded.runtimeDir, TASK) as PauseState
      expect(held.escalationId).toBeUndefined()
      // Recorded without an escalation id, the result still reads back for this pause, so the continuation
      // refuses on the missing escalation record rather than on a missing result.
      expect(acceptedScopeResultOf(held)).not.toBeNull()
    })

    test('a blocking finding open in two rounds pauses as a repeated finding, with the comment on the pull request', async () => {
      const { handoff, control, recorded, runtimeDir } = setup({ agent, pr: 70 })
      const reviewer = (): VerdictObservation => ({
        role: 'reviewer',
        verdict: 'REQUEST CHANGES',
        objectives: [],
        findings: [blocking]
      })
      const assess = assessing(handoff, [verdictsOf(reviewer()), verdictsOf(reviewer())])
      const first = await assess()
      expect(JSON.parse(first.stdout ?? '').decision.type).toBe('dispatch_developer')
      expect(recorded.calls).toEqual([])
      expect(control.halted).toBe(false)
      const second = await assess()
      expect(JSON.parse(second.stdout ?? '').decision).toMatchObject({ type: 'pause', reason: 'repeat_finding' })
      expect(recorded.calls).toEqual([
        'escalation:repeat_finding',
        'pause-state:repeat_finding',
        'comment:pr:repeat_finding'
      ])
      expect(control.halted).toBe(true)
      expect(readPauseState(runtimeDir, TASK)).toMatchObject({ reason: 'repeat_finding', prNumber: 70 })
    })

    test('an infrastructure error pauses the run through the same records, spending one retry', async () => {
      const { handoff, control, recorded, runtimeDir } = setup({ agent, pr: 70 })
      const result = await handoff.pause({
        reason: 'infrastructure',
        detail: 'an uncaught error ended round 2',
        error: new Error('socket closed')
      })
      expect(recorded.calls).toEqual([
        'escalation:infrastructure',
        'pause-state:infrastructure',
        'comment:pr:infrastructure'
      ])
      expect(control.halted).toBe(true)
      expect(result).toMatchObject({ commentPosted: true, infrastructureRetries: 1, retryBudgetSpent: false })
      expect(readPauseState(runtimeDir, TASK)?.infrastructureRetries).toBe(1)
    })

    test('a forge read that fails once still leaves the escalation record a ruling resolves', async () => {
      const runtimeDir = fixtureDir('handoff-run-')
      const recorded = recordedHandoff()
      const reported: string[] = []
      let reads = 0
      const handoff = createHandoff(
        {
          task: TASK,
          branch: BRANCH,
          runtimeDir,
          runId: 'run-1',
          agent,
          round: () => 2,
          head: () => 'abc123',
          prNumber: () => 70,
          versions: () => {
            reads += 1
            if (reads === 1) throw new Error('HTTP 502 from the forge')
            return { briefHash: 'b', objectivesVersion: 'o', rulingOrdinal: 0, policyDigest: 'p' }
          },
          halt: () => {}
        },
        'loop-1',
        { ...recorded.deps, report: (line) => void reported.push(line), sleepSync: () => {} }
      )
      await handoff.pause({ reason: 'escalation', detail: 'needs a call' })
      expect(recorded.calls[0]).toBe('escalation:escalation')
      expect(reported).toEqual([
        'the escalation record for this pause could not be written (attempt 1 of 3): HTTP 502 from the forge'
      ])
    })

    test('the pause comment names the Engine resume command, with and without a pull request', async () => {
      for (const pr of [70, null]) {
        const runtimeDir = fixtureDir('handoff-run-')
        const recorded = recordedHandoff()
        const bodies: string[] = []
        const deps = {
          ...recorded.deps,
          postPauseComment: (...args: Parameters<typeof recorded.deps.postPauseComment>) => {
            const [, , , prNumber, reason, detail, invocation] = args
            bodies.push(renderPauseComment(prNumber, reason, detail, invocation))
            return recorded.deps.postPauseComment(...args)
          },
          postIssuePauseComment: (...args: Parameters<typeof recorded.deps.postIssuePauseComment>) => {
            const [task, branch, , reason, detail, invocation, ordinal] = args
            bodies.push(renderNoPushStopComment(task, branch, reason, detail, invocation, ordinal))
            return recorded.deps.postIssuePauseComment(...args)
          }
        }
        const control = createRunControl()
        const handoff = createHandoff(
          {
            task: TASK,
            branch: BRANCH,
            runtimeDir,
            runId: 'run-1',
            agent,
            round: () => 2,
            head: () => 'abc123',
            prNumber: () => pr,
            versions: () => ({ briefHash: 'b', objectivesVersion: 'o', rulingOrdinal: 0, policyDigest: 'p' }),
            halt: (reason) => control.halt(handoffHaltReason(reason))
          },
          'loop-1',
          deps
        )
        await handoff.pause({ reason: 'escalation', detail: 'needs a call' })
        expect(bodies).toHaveLength(1)
        expect(bodies[0]).toContain(`vinaya task run --issue ${TASK} --agent ${agent} --runner vinaya-engine`)
        expect(bodies[0]).not.toContain('dev-review-loop --resume')
      }
    })

    test('the comment is told a moved review input continues by itself only when the run does that', async () => {
      for (const [inputRecovery, reason, told] of [
        [true, 'ruling_posted', true],
        [false, 'ruling_posted', undefined],
        [true, 'escalation', undefined]
      ] as const) {
        const { handoff, invocations } = setup({ agent, inputRecovery })
        await handoff.pause({ reason, detail: 'moved' })
        expect((invocations[0] as { inputRecovery?: boolean }).inputRecovery).toBe(told)
      }
    })

    test('a pause handed off twice in one run writes its records and its comment once', async () => {
      const { handoff, recorded } = setup({ agent })
      await handoff.pause({ reason: 'escalation', detail: 'needs a call' })
      const again = await handoff.pause({ reason: 'infrastructure', detail: 'a later error', error: new Error('x') })
      expect(again.repeated).toBe(true)
      expect(recorded.calls).toEqual(['escalation:escalation', 'pause-state:escalation', 'comment:pr:escalation'])
    })

    test('an escalation record that cannot be written leaves the pause record and the comment', async () => {
      const unreadable = () => {
        throw new Error('the forge is unreachable')
      }
      const { handoff, control, recorded, runtimeDir } = setup({ agent, versions: unreadable })
      const result = await handoff.pause({ reason: 'escalation', detail: 'needs a call' })
      expect(recorded.calls).toEqual(['pause-state:escalation', 'comment:pr:escalation'])
      expect(result.escalationId).toBeUndefined()
      expect(control.halted).toBe(true)
      expect(readPauseState(runtimeDir, TASK)?.escalationId).toBeUndefined()
    })

    test('a pause comment that took several attempts, or never landed, is logged as an infrastructure retry', async () => {
      const slow = setup({ agent })
      slow.recorded.postResult = { attempts: 3, posted: true }
      await slow.handoff.pause({ reason: 'escalation', detail: 'd' })
      expect(slow.recorded.logged).toEqual([
        expect.objectContaining({
          kind: 'dev_review_loop',
          event: 'infrastructure_retry',
          loop_id: 'loop-1',
          round: 2,
          failure_kind: 'pause_comment_post',
          attempts: 3,
          outcome: 'recovered'
        })
      ])
      const lost = setup({ agent })
      lost.recorded.postResult = { attempts: 5, posted: false }
      const result = await lost.handoff.pause({ reason: 'escalation', detail: 'd' })
      expect(result.commentPosted).toBe(false)
      expect(lost.recorded.logged).toEqual([expect.objectContaining({ attempts: 5, outcome: 'exhausted' })])
      const quiet = setup({ agent })
      await quiet.handoff.pause({ reason: 'escalation', detail: 'd' })
      expect(quiet.recorded.logged).toEqual([])
    })

    test('each infrastructure pause spends the retry budget, and a run that has spent it no longer grants a bare resume', async () => {
      let last = setup({ agent })
      for (let spent = 1; spent <= MAX_INFRASTRUCTURE_RETRIES; spent++) {
        const next = spent === 1 ? last : again(last, agent)
        const result = await next.handoff.pause({ reason: 'infrastructure', detail: 'd', error: new Error('boom') })
        expect(result.infrastructureRetries).toBe(spent)
        expect(result.retryBudgetSpent).toBe(spent >= MAX_INFRASTRUCTURE_RETRIES)
        const held = readPauseState(next.runtimeDir, TASK)!
        expect(held.infrastructureRetries).toBe(spent)
        expect(pauseGrantsBareResume(held)).toBe(spent < MAX_INFRASTRUCTURE_RETRIES)
        last = next
      }
      // A sixth pause stays at the spent budget and still pauses.
      const sixth = again(last, agent)
      const result = await sixth.handoff.pause({ reason: 'infrastructure', detail: 'd', error: new Error('boom') })
      expect(result.retryBudgetSpent).toBe(true)
      expect(sixth.control.halted).toBe(true)
      expect(pauseGrantsBareResume(readPauseState(sixth.runtimeDir, TASK)!)).toBe(false)
    })

    test('a clean infrastructure pause and a stale-driver stop each spend one retry, once', async () => {
      const clean = setup({ agent })
      const result = await clean.handoff.pause({ reason: 'infrastructure', detail: 'the child exited' })
      expect(result.infrastructureRetries).toBe(1)
      // A repeated call on the same leg writes nothing and spends nothing more.
      expect(await clean.handoff.pause({ reason: 'infrastructure', detail: 'the child exited' })).toMatchObject({
        infrastructureRetries: 1,
        repeated: true
      })
      const stale = setup({ agent })
      expect(
        (await stale.handoff.pause({ reason: 'stale_driver', detail: 'git pull failed' })).infrastructureRetries
      ).toBe(1)
      const decision = setup({ agent })
      expect(
        (await decision.handoff.pause({ reason: 'escalation', detail: 'needs a call' })).infrastructureRetries
      ).toBe(0)
    })

    test('the supervisor’s restarts and the pauses draw on one budget', async () => {
      const run = setup({ agent, restarts: 4 })
      const result = await run.handoff.pause({ reason: 'infrastructure', detail: 'd' })
      expect(result.infrastructureRetries).toBe(5)
      expect(result.retryBudgetSpent).toBe(true)
    })

    test('a refused sign-in spends no retry', async () => {
      const run = setup({ agent })
      const result = await run.handoff.pause({
        reason: 'infrastructure',
        detail: 'sign in again',
        error: new DispatchSignInRefused('claude', 'the developer')
      })
      expect(result.infrastructureRetries).toBe(0)
      expect(readPauseState(run.runtimeDir, TASK)?.infrastructureRetries).toBe(0)
    })

    test('a pause raised before any pull request existed is bound to the pull request once one opens', async () => {
      const run = setup({ agent, pr: null })
      await run.handoff.pause({ reason: 'escalation', detail: 'needs a call' })
      expect(readPauseState(run.runtimeDir, TASK)?.prNumber).toBeNull()
      run.setPr(70)
      const bound = run.handoff.bindToPullRequest(70)
      expect(bound).toMatchObject({ prNumber: 70, reason: 'escalation', escalationId: `${TASK}-2-abc123` })
      expect(bound?.boundAt).toBeDefined()
      const held = readPauseState(run.runtimeDir, TASK)
      expect(held).toEqual(bound)
      // The ruling stays on the task Issue where the comment went, as the escalation record names no pull request.
      expect(escalationPrOf(held!)).toBeNull()
      // Binding is once: a pause that names a pull request is left alone.
      expect(run.handoff.bindToPullRequest(71)).toBeNull()
      expect(readPauseState(run.runtimeDir, TASK)?.prNumber).toBe(70)
    })

    test('no pause is held, or one on another branch, binds nothing', async () => {
      const none = setup({ agent, pr: null })
      expect(none.handoff.bindToPullRequest(70)).toBeNull()
      const other = setup({ agent, pr: null })
      await other.handoff.pause({ reason: 'escalation', detail: 'needs a call' })
      const stranger = createHandoff(
        {
          task: TASK,
          branch: 'task/issue-10',
          runtimeDir: other.runtimeDir,
          runId: 'r',
          agent,
          round: () => 1,
          head: () => 'h',
          prNumber: () => null,
          versions: () => {
            throw new Error('unused')
          },
          halt: () => {}
        },
        'loop-1',
        other.recorded.deps
      )
      expect(stranger.bindToPullRequest(70)).toBeNull()
      expect(readPauseState(other.runtimeDir, TASK)?.prNumber).toBeNull()
    })
  })
}

/** One run of a world's task over the real escalation records, so the question each pause records can be read back. */
function pauseOf(world: LoopWorld, request: PauseRequest, restarts?: number): Promise<HandoffResult> {
  const deps = {
    ...recordedHandoff().deps,
    writeEscalationRecord,
    ...(restarts === undefined ? {} : { readRestarts: () => restarts })
  }
  const run: HandoffRun = {
    task: world.task,
    branch: world.branch,
    runtimeDir: world.runtimeDir,
    runId: 'run-1',
    agent: 'claude',
    round: () => 1,
    head: () => world.head,
    prNumber: () => world.prNumber,
    versions: () => ({ briefHash: 'brief', objectivesVersion: 'objectives', rulingOrdinal: 0, policyDigest: 'policy' }),
    halt: () => {}
  }
  return createHandoff(run, 'loop-1', deps).pause(request)
}

/** Runs `body` over a world of its own, with the Log bound to it. */
async function inWorld(body: (world: LoopWorld) => Promise<void>): Promise<void> {
  const world = makeWorld()
  await withWorldEnv(world, async () => {
    runRecorder().bind({})
    await body(world)
  })
}

const askedIn = (world: LoopWorld) => personRecordsOf(world).asked()

const resumedByTheRun = (world: LoopWorld, paused: HandoffResult) =>
  resolveEscalation(world.task, paused.escalationId!, world.prNumber, 'resume', 'driver-self', 'infrastructure-retry')

const ruled = (world: LoopWorld, paused: HandoffResult) =>
  resolveEscalation(world.task, paused.escalationId!, world.prNumber, 'resume', 'principal', `${world.prNumber}-1`)

describe('a retried pause asks nobody', () => {
  afterEach(cleanupWorlds)

  const failed: PauseRequest = { reason: 'infrastructure', detail: 'the child exited', error: new Error('boom') }
  const unreached: PauseRequest = {
    reason: 'infrastructure',
    detail: 'the code host could not be reached',
    error: Object.assign(new Error('getaddrinfo failed'), { code: 'ENOTFOUND', hostname: 'api.github.com' })
  }

  test('a retried pause asks nobody: five pauses in a row record one question, at the fifth', async () => {
    await inWorld(async (world) => {
      for (let spent = 1; spent < MAX_INFRASTRUCTURE_RETRIES; spent++) {
        const paused = await pauseOf(world, failed)
        expect(paused.infrastructureRetries).toBe(spent)
        expect(askedIn(world)).toHaveLength(0)
        await resumedByTheRun(world, paused)
      }
      expect((await pauseOf(world, failed)).retryBudgetSpent).toBe(true)
      expect(askedIn(world)).toHaveLength(1)
      expect(personRecordsOf(world).spans()).toHaveLength(0)
    })
  })

  test('a retried pause asks nobody: a lost connection spends no retry, and asks only once they are spent', async () => {
    await inWorld(async (world) => {
      const paused = await pauseOf(world, unreached)
      expect(paused.infrastructureRetries).toBe(0)
      expect(askedIn(world)).toHaveLength(0)
      await resumedByTheRun(world, paused)
      await pauseOf(world, unreached, MAX_INFRASTRUCTURE_RETRIES)
      expect(askedIn(world)).toHaveLength(1)
    })
  })

  test('a retried pause asks nobody: an unresolved fourth pause repeated as the fifth records the question', async () => {
    await inWorld(async (world) => {
      const fourth = await pauseOf(world, failed, 3)
      expect(askedIn(world)).toHaveLength(0)
      const fifth = await pauseOf(world, failed, 3)
      expect(fifth.escalationId).toBe(fourth.escalationId!)
      expect(fifth.retryBudgetSpent).toBe(true)
      expect(askedIn(world)).toHaveLength(1)
      await ruled(world, fifth)
      expect(personRecordsOf(world).spans()).toHaveLength(1)
    })
  })

  test('a retried pause asks nobody: a wait that finds the retries spent by a restart records the question', async () => {
    const world = makeWorld()
    await withWorldEnv(world, async () => {
      runRecorder().bind({})
      for (let spent = 1; spent < 3; spent++) await resumedByTheRun(world, await pauseOf(world, failed))
      const fourth = await pauseOf(world, failed, 3)
      expect(askedIn(world)).toHaveLength(0)
      const stop = new AbortController()
      const waited = await watchForRuling(
        world.runtimeDir,
        world.task,
        {
          deps: {
            ...liveResumeDeps,
            fetchRulingKind: () => 'continue' as const,
            fenceCancelledEffects: () => [],
            infrastructureRetries: () => MAX_INFRASTRUCTURE_RETRIES,
            fetchPrState: () => 'OPEN',
            fetchNewestRulingOrdinal: () => 0
          },
          pollMs: 1,
          sleep: async () => stop.abort()
        },
        stop.signal
      )
      expect(waited.kind).toBe('stopped')
      expect(askedIn(world)).toHaveLength(1)
      await ruled(world, fourth)
      expect(personRecordsOf(world).spans()).toHaveLength(1)
    })
  })

  test('a retried pause asks nobody: a spent wait never asks about an earlier, answered pause at the head', async () => {
    const world = makeWorld()
    await withWorldEnv(world, async () => {
      runRecorder().bind({})
      await resumedByTheRun(world, await pauseOf(world, failed))
      // A pause raised while the code host was down holds no escalation id of its own.
      const { escalationId: _none, ...held } = readPauseState(world.runtimeDir, world.task)!
      writePauseState(world.runtimeDir, { ...held, infrastructureRetries: MAX_INFRASTRUCTURE_RETRIES })
      const stop = new AbortController()
      await watchForRuling(
        world.runtimeDir,
        world.task,
        {
          deps: {
            ...liveResumeDeps,
            fetchRulingKind: () => 'continue' as const,
            fenceCancelledEffects: () => [],
            fetchPrState: () => 'OPEN',
            fetchNewestRulingOrdinal: () => 0
          },
          pollMs: 1,
          sleep: async () => stop.abort()
        },
        stop.signal
      )
      askAboutUnretriedPause(world.task, `${world.task}-1-${world.head}`)
      expect(askedIn(world)).toHaveLength(0)
    })
  })

  test('a retried pause asks nobody: a supervisor that gives up on a crashed child records the question', async () => {
    const exits = (code: number) => ({ pid: 1, exited: Promise.resolve({ code, signal: null }) })
    const crashThenExit = (code: number): Partial<SuperviseDeps> => {
      let launched = 0
      return {
        spawnChild: () =>
          ++launched === 1 ? { pid: 1, exited: Promise.resolve({ code: null, signal: 'SIGKILL' }) } : exits(code)
      }
    }
    const stops: [Partial<SuperviseDeps>, number, ('OPEN' | 'MERGED' | 'CLOSED')?][] = [
      // A replacement child that fails while starting ends with exit 1.
      [crashThenExit(1), 1],
      [{ ...crashThenExit(1), liveDriver: () => ({ pid: 2 }) as never }, 0],
      // The child ended because a person merged or closed the pull request: nothing is left to ask about.
      [crashThenExit(2), 0, 'MERGED'],
      [{ readBudget: () => MAX_INFRASTRUCTURE_RETRIES }, 0, 'CLOSED'],
      [{ readBudget: () => MAX_INFRASTRUCTURE_RETRIES }, 1],
      [{ readBudget: () => null }, 1],
      [{ spawnChild: () => ({ pid: 1, exited: Promise.resolve({ code: 2, signal: null }) }) }, 1],
      // Another live driver owns the pause, and a child that ended well left nothing unwatched.
      [{ liveDriver: () => ({ pid: 2 }) as never }, 0],
      [{ spawnChild: () => ({ pid: 1, exited: Promise.resolve({ code: 0, signal: null }) }) }, 0]
    ]
    for (const [stopsBy, questions, prState = 'OPEN'] of stops) {
      const world = makeWorld()
      await withWorldEnv(world, async () => {
        runRecorder().bind({})
        await pauseOf(world, failed, 3)
        expect(askedIn(world)).toHaveLength(0)
        await superviseEngine({
          spawnChild: () => ({ pid: 1, exited: Promise.resolve({ code: null, signal: 'SIGKILL' }) }),
          readBudget: () => 0,
          recordRestart: () => 1,
          liveDriver: () => null,
          fenceChild: () => {},
          cancelled: () => false,
          narrate: () => {},
          reportStop: () => {},
          recordRecovery: () => {},
          askAboutHeldPause: () => askAboutHeldPause(world.runtimeDir, world.task, () => prState),
          ...stopsBy
        })
        expect(askedIn(world)).toHaveLength(questions)
      })
    }
  })

  test('a retried pause asks nobody: the repeat of a later pause at one head records its question and answer', async () => {
    await inWorld(async (world) => {
      for (let spent = 1; spent < 4; spent++) await resumedByTheRun(world, await pauseOf(world, failed))
      const fourth = await pauseOf(world, failed)
      const fifth = await pauseOf(world, failed)
      expect(fifth.escalationId).toBe(fourth.escalationId!)
      expect(askedIn(world)).toHaveLength(1)
      await ruled(world, fifth)
      expect(personRecordsOf(world).spans()).toHaveLength(1)
    })
  })
})

describe('a pause a person can act on asks at once', () => {
  afterEach(cleanupWorlds)

  const asksOnce = (request: PauseRequest) =>
    inWorld(async (world) => {
      await pauseOf(world, request)
      expect(askedIn(world)).toHaveLength(1)
    })

  const plain = (detail: string, cause: PauseRequest['cause']): PauseRequest => ({
    reason: 'infrastructure',
    detail,
    error: new Error('plain'),
    cause
  })

  test('a pause a person can act on asks at once: a refused sign-in, also under a plain error', async () => {
    await asksOnce(plain('the agent is signed out', 'sign-in-refused'))
    await asksOnce({
      reason: 'infrastructure',
      detail: 'the agent is signed out',
      error: new DispatchSignInRefused('claude', 'the developer')
    })
  })

  test('a pause a person can act on asks at once: a usage limit, also under a plain error', async () => {
    await asksOnce(plain('the limit was reached', 'usage-limit'))
    await asksOnce({
      reason: 'infrastructure',
      detail: 'the limit was reached',
      error: new DispatchUsageLimit({ resetsAt: null, message: 'usage limit' } as never, 'the developer')
    })
  })

  test('a pause a person can act on asks at once: an escalation', async () => {
    await asksOnce({ reason: 'escalation', detail: 'needs a call', error: new Error('plain') })
  })
})

describe('the words of a stop are kept', () => {
  const stop = (detail: string) => ({ reason: 'escalation' as const, detail })

  test('one line with the run, round, time, kind and text', async () => {
    const { handoff, runtimeDir } = setup({ agent: 'claude', keep: {} })
    await handoff.pause(stop('the coherence check got no answer from the code host'))
    expect(readRunWords(runtimeDir)).toEqual([
      {
        id: expect.stringMatching(/^stop:/),
        runId: 'log-run',
        round: 2,
        type: 'stop',
        kind: 'escalation',
        time: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        text: 'the coherence check got no answer from the code host'
      }
    ])
  })

  test('a second call of the same handoff leaves no other', async () => {
    const { handoff, runtimeDir } = setup({ agent: 'claude', keep: {} })
    await handoff.pause(stop('first'))
    expect((await handoff.pause(stop('second'))).repeated).toBe(true)
    expect(readRunWords(runtimeDir).map((w) => w.text)).toEqual(['first'])
  })

  test('a secret, an address with credentials and the home folder are gone, and a long text is cut', async () => {
    const { handoff, runtimeDir } = setup({ agent: 'claude', keep: { home: '/Users/someone' } })
    const token = `ghp_${'a1B2'.repeat(9)}`
    await handoff.pause(
      stop(`token ${token} at postgres://admin:hunter2@db.example/x in /Users/someone/work ${'y'.repeat(3000)}`)
    )
    const [kept] = readRunWords(runtimeDir)
    expect(kept?.text).not.toContain(token)
    expect(kept?.text).not.toContain('hunter2')
    expect(kept?.text).not.toContain('/Users/someone')
    expect(kept?.text).toHaveLength(2000)
  })

  test('when the cleaning fails the line holds no text and says so', async () => {
    const { handoff, runtimeDir } = setup({ agent: 'claude', keep: { clean: () => undefined } })
    await handoff.pause(stop('raw words'))
    const [kept] = readRunWords(runtimeDir)
    expect(kept).toMatchObject({ kind: 'escalation', notKept: true })
    expect(kept).not.toHaveProperty('text')
    expect(readFileSync(runWordsPath(runtimeDir, TASK), 'utf8')).not.toContain('raw words')
  })

  test('a folder that cannot be written leaves the stop, its record and its comment as they were', async () => {
    const broken = setup({ agent: 'claude', keep: {} })
    writeFileSync(dirname(runWordsPath(broken.runtimeDir, TASK)), 'a file where the folder belongs')
    const whole = setup({ agent: 'claude' })
    expect(await broken.handoff.pause(stop('words'))).toEqual(await whole.handoff.pause(stop('words')))
    expect(broken.recorded.calls).toEqual(whole.recorded.calls)
    expect(broken.control.haltReason).toBe(handoffHaltReason('escalation'))
    expect(readPauseState(broken.runtimeDir, TASK)).toMatchObject({ reason: 'escalation', detail: 'words' })
  })
})

describe('a pause whose refused read is handed on waits for the reset', () => {
  const refusal = new Error('gh: API rate limit exceeded for user ID 1. (HTTP 403)')
  const wrapped = new Error(`forge read the run attempt jobs list failed at once: ${refusal.message}`, {
    cause: refusal
  })

  test('no retry is spent, the cause is the request limit, and the record needs no read of the code host', async () => {
    takeHandoffCause('loop-1')
    const run = setup({
      agent: 'claude',
      // Every read of the code host fails.
      versions: () => {
        throw refusal
      }
    })
    const result = await run.handoff.pause({
      reason: 'infrastructure',
      detail: 'the required CI could not be read',
      cause: 'forge-unreadable',
      error: wrapped
    })
    expect(result.infrastructureRetries).toBe(0)
    expect(result.escalationId).toBeDefined()
    expect(run.recorded.calls).toContain('escalation:infrastructure')
    expect(takeHandoffCause('loop-1')).toBe('forge-rate-limit')
    const held = readPauseState(run.runtimeDir, TASK)
    expect(held?.escalationId).toBe(result.escalationId as string)
    expect(held?.detail).toStartWith('GitHub rate limit: GitHub refused a REST request')
    // The step's own words stay in the driver log.
    expect(run.reported.some((line) => line.includes('the required CI could not be read'))).toBe(true)
  })

  test("an error made of the pause's own words changes nothing", async () => {
    const run = setup({ agent: 'claude' })
    const detail = 'head abc unchanged after dispatch; failing check(s): rate limit exceeded'
    await run.handoff.pause({ reason: 'infrastructure', detail, error: new Error(detail) })
    expect(readPauseState(run.runtimeDir, TASK)?.detail).toBe(detail)
  })
})

describe('a refusal told only in words keeps the request limit behind it', () => {
  const limit = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)'

  test('the protected-change judgement hands on the error its shortened words came from', async () => {
    const paused: PauseRequest[] = []
    await judgeBeforeMechanicalGates({
      bound: {
        protectedChangeRefusal: async () => ({
          error: { check: 'protected-change', errorClass: 'infrastructure', output: 'Command failed: gh api', fix: '' },
          cause: new Error(`Command failed: gh api\n${limit}`)
        })
      },
      handoff: { pause: async (request: PauseRequest) => void paused.push(request) }
    } as unknown as TaskInput)
    const handed = paused[0]?.error as Error | undefined
    expect(handed?.message).toContain(limit)
  })

  test('a readiness result that failed only on forge reads is told apart from one that says not ready', () => {
    const output = [
      JSON.stringify({ severity: 'error', message: `severity:infra ${limit}` }),
      'all required controls are active'
    ].join('\n')
    expect(readinessRefusedForLimit(output)?.message).toContain(limit)
    expect(readinessRefusedForLimit(`${output}\nNOT READY`)).toBeUndefined()
    expect(readinessRefusedForLimit(output.replace(limit, 'HTTP 401: Bad credentials'))).toBeUndefined()
  })
})
