import {
  continuationFlow,
  engineLiveDevToolsContext,
  pauseStillHeld,
  publishedRunFinished,
  recordRunFlow,
  runFlowPath
} from '../../bin/run-engine'
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { appendRefusalReceipt, readRefusalReceipts, refusalLedgerPath } from '@harness/workflow/executing/actions'
import { tallyRefusals } from '@harness/workflow/executing/developer/developer-turn-result'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentTurnsOf, processLocalCopyFolder } from '../lib/dispatch/dispatch-fixtures'
import {
  acquireOwnership,
  type EffectRecord,
  defaultControlStoreDeps,
  readEffect,
  readExecutionRoundMirror,
  writeEffect,
  writeExecutionRoundMirror
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { clearDriverLock, readPauseState, writePauseState } from '../../loops/dev-review/driver/pause-resume'
import { verdictJudgmentDigest } from '../../loops/dev-review/driver/publication'
import { controlStoreRootFor } from '../../loops/dev-review/driver/reviewer-dispatch'
import {
  encodeExecutionRound,
  readAgentProvenance,
  readEffectiveResumedState,
  readExecutionRound
} from '@harness/kernel/loops/runtimes/engine/checkpoint-round'
import { SqliteCheckpointer } from '@harness/kernel/loops/runtimes/engine/sqlite-checkpointer'
import { liveResumeDeps, restoreExecutionRound, superviseEngine, watchForRuling } from '../../bin/run-lifecycle'
import {
  checkpointFile,
  createWorld,
  expectCleanRun,
  type Interrupt,
  leg,
  scratch,
  TASK,
  threadOf
} from './engine-recovery-world'
import { ENGINE_RUNNERS } from './runners'
import {
  createLiveDeveloperContext,
  createLivePublicationState,
  type EnginePublication
} from '../../loops/dev-review/actions/live-developer-context'
import {
  BASE,
  BRANCH,
  fakeDeps,
  makeWorld,
  passedPushHookTrace,
  withPublicationLaunch
} from '../live-developer-context-world'

test('a fresh publication context settles the started effect at its original round after the remote returns', async () => {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'publication-resume-'))
  try {
    await withPublicationLaunch(runtimeRoot, 'claude', async () => {
      const world = makeWorld()
      let unavailable = false
      let readsUntilFailure = 0
      let pushes = 0
      const transport: EnginePublication = {
        remoteUrl: 'https://github.com/controller/repo.git',
        readHead: () => {
          if (unavailable || (readsUntilFailure > 0 && --readsUntilFailure === 0)) throw new Error('remote unavailable')
          return world.remote
        },
        push: (input, trace) => {
          pushes++
          writeFileSync(trace, passedPushHookTrace())
          world.remote = input.sha
          unavailable = true
          throw new Error('push acknowledgement lost')
        }
      }
      const invoke = (round: number) => {
        const state = createLivePublicationState(BASE)
        state.turnPreHead = world.head
        return createLiveDeveloperContext({
          d: fakeDeps(world),
          task: 8,
          branch: BRANCH,
          repo: null,
          worktree: '/worktree',
          runtimeRoot,
          loopLogPath: join(runtimeRoot, 'driver.log'),
          state,
          agent: 'claude',
          round: () => round,
          enginePublication: transport,
          helpers: {
            ownChangesRangeBase: (_worktree, base) => base,
            defaultGitWorktreeUntrackedPaths: () => [],
            worktreeCheckEnv: () => ({})
          }
        }).publishChanges('Fix(engine): Resume publication')
      }
      const store = defaultControlStoreDeps(() => controlStoreRootFor(runtimeRoot))
      expect(await invoke(1)).toMatchObject({ ok: false, error: { effectState: 'uncertain' } })
      expect(readEffect(store, 8, 'branch-push-commit-1')).toMatchObject({
        status: 'ok',
        value: { inputVersion: 1, status: 'started' }
      })
      unavailable = false
      const landed = world.remote
      world.remote = 'different'
      const resumed = engineLiveDevToolsContext({
        deps: fakeDeps(world),
        task: 8,
        branch: BRANCH,
        repo: null,
        worktreePath: '/worktree',
        runtimeDir: runtimeRoot,
        agent: 'claude',
        round: () => 2,
        enginePublication: transport
      })
      await expect(resumed.settlePublication(world.head)).rejects.toThrow('holds different')
      world.remote = null
      await expect(resumed.settlePublication(world.head)).rejects.toThrow('is absent')
      world.remote = landed
      // Preconditions can read the landed SHA, then the replay callback loses connectivity.
      readsUntilFailure = 4
      await expect(resumed.settlePublication(world.head)).rejects.toThrow('remote unavailable')
      expect(readEffect(store, 8, 'branch-push-commit-1')).toMatchObject({
        status: 'ok',
        value: { inputVersion: 1, status: 'started' }
      })
      await resumed.settlePublication(world.head)
      expect(await invoke(3)).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
      expect(readEffect(store, 8, 'branch-push-commit-1')).toMatchObject({
        status: 'ok',
        value: { inputVersion: 1, status: 'verified', url: 'commit-1' }
      })
      expect(pushes).toBe(1)
      expect(world.commits).toHaveLength(1)
    })
  } finally {
    rmSync(runtimeRoot, { recursive: true, force: true })
  }
})

test('before anything of the branch runs is judged, a leg killed after a push was sent settles it and is not refused', async () => {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'publication-settled-protected-'))
  try {
    await withPublicationLaunch(runtimeRoot, 'claude', async () => {
      const world = makeWorld()
      let lost = true
      let pushes = 0
      let untracked: string[] = []
      const transport: EnginePublication = {
        remoteUrl: 'https://github.com/controller/repo.git',
        readHead: () => {
          if (lost && pushes > 0) throw new Error('remote unavailable')
          return world.remote
        },
        push: (input, trace) => {
          pushes++
          writeFileSync(trace, passedPushHookTrace())
          world.remote = input.sha
          if (lost) throw new Error('push acknowledgement lost')
        }
      }
      const publish = () => {
        const state = createLivePublicationState(BASE)
        state.turnPreHead = world.head
        return createLiveDeveloperContext({
          d: fakeDeps(world),
          task: 8,
          branch: BRANCH,
          repo: null,
          worktree: '/worktree',
          runtimeRoot,
          loopLogPath: join(runtimeRoot, 'driver.log'),
          state,
          agent: 'claude',
          round: () => 1,
          enginePublication: transport,
          helpers: {
            ownChangesRangeBase: (_worktree, base) => base,
            defaultGitWorktreeUntrackedPaths: () => untracked,
            worktreeCheckEnv: () => ({})
          }
        }).publishChanges('Fix(engine): Settle after a killed leg')
      }
      expect(await publish()).toMatchObject({ ok: false, error: { effectState: 'uncertain' } })
      // The lost leg leaves a protected file in the worktree; the next leg only settles the push already sent.
      lost = false
      untracked = ['.vinaya/hooks/left-behind']
      expect(await publish()).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
      expect(pushes).toBe(1)
      // With nothing left to settle, the same file is refused.
      expect(await publish()).toMatchObject({ ok: false, error: { check: 'protected-path' } })
      expect(world.commits).toHaveLength(1)
    })
  } finally {
    rmSync(runtimeRoot, { recursive: true, force: true })
  }
})

test('a push that failed before its pre-push hook started is pushed again after a restart, never refused', async () => {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'publication-unstarted-'))
  try {
    await withPublicationLaunch(runtimeRoot, 'claude', async () => {
      const world = makeWorld()
      const base = world.remote
      let pushes = 0
      let loginMissing = true
      const transport: EnginePublication = {
        remoteUrl: 'https://github.com/controller/repo.git',
        readHead: () => world.remote,
        push: (input, trace) => {
          pushes++
          if (loginMissing) {
            // The shape of a push with no GitHub login: the transport fails and the root exits 128
            // before the pre-push hook ever starts, so nothing reached the remote.
            writeFileSync(
              trace,
              [
                { event: 'start', sid: 'root' },
                { event: 'child_start', sid: 'root', child_class: 'remote-https', child_id: 0 },
                { event: 'child_exit', sid: 'root', child_id: 0, code: 128 },
                { event: 'exit', sid: 'root', code: 128 }
              ]
                .map((event) => JSON.stringify(event))
                .join('\n')
            )
            throw new Error("fatal: could not read Username for 'https://github.com': terminal prompts disabled")
          }
          writeFileSync(trace, passedPushHookTrace())
          world.remote = input.sha
        }
      }
      const publish = (round: number) => {
        const state = createLivePublicationState(BASE)
        state.turnPreHead = world.head
        return createLiveDeveloperContext({
          d: fakeDeps(world),
          task: 8,
          branch: BRANCH,
          repo: null,
          worktree: '/worktree',
          runtimeRoot,
          loopLogPath: join(runtimeRoot, 'driver.log'),
          state,
          agent: 'claude',
          round: () => round,
          enginePublication: transport,
          helpers: {
            ownChangesRangeBase: (_worktree, base) => base,
            defaultGitWorktreeUntrackedPaths: () => [],
            worktreeCheckEnv: () => ({})
          }
        }).publishChanges('Fix(engine): Publish after a failed login')
      }
      expect((await publish(1)).ok).toBe(false)
      expect(world.remote).toBe(base)
      loginMissing = false
      const resumed = engineLiveDevToolsContext({
        deps: fakeDeps(world),
        task: 8,
        branch: BRANCH,
        repo: null,
        worktreePath: '/worktree',
        runtimeDir: runtimeRoot,
        agent: 'claude',
        round: () => 1,
        enginePublication: transport
      })
      // Before this was proven, settlement refused: "the controller's task ref holds <base>".
      await resumed.settlePublication(world.head)
      expect(await publish(1)).toMatchObject({ ok: true })
      expect(world.remote).toBe(world.head)
      expect(pushes).toBe(2)
    })
  } finally {
    rmSync(runtimeRoot, { recursive: true, force: true })
  }
})

for (const changedSince of [false, true]) {
  const name = changedSince
    ? 'files changed after a push stopped during its pre-push hook are committed on top and both are published'
    : 'a push stopped during its pre-push hook is settled without a refusal and pushed once more'
  test(name, async () => {
    const runtimeRoot = mkdtempSync(join(tmpdir(), 'publication-cut-off-'))
    try {
      await withPublicationLaunch(runtimeRoot, 'claude', async () => {
        const world = makeWorld()
        const base = world.remote
        const pushed: string[] = []
        // A process that has already ended: the number the stopped git left in its trace.
        const gonePid = spawnSync('true').pid
        const transport: EnginePublication = {
          remoteUrl: 'https://github.com/controller/repo.git',
          readHead: () => world.remote,
          push: (input, trace) => {
            pushed.push(input.sha)
            if (pushed.length === 1) {
              const sid = `20260101T000000.000000Z-H0a1b2c3d-P${gonePid.toString(16).padStart(8, '0')}`
              writeFileSync(
                trace,
                [
                  { event: 'start', sid },
                  { event: 'child_start', sid, child_class: 'hook', hook_name: 'pre-push', child_id: 1 }
                ]
                  .map((event) => JSON.stringify(event))
                  .join('\n')
              )
              throw new Error('the driver was stopped during the pre-push hook')
            }
            writeFileSync(trace, passedPushHookTrace())
            world.remote = input.sha
          }
        }
        const publish = () => {
          const state = createLivePublicationState(BASE)
          state.turnPreHead = world.head
          return createLiveDeveloperContext({
            d: fakeDeps(world),
            task: 8,
            branch: BRANCH,
            repo: null,
            worktree: '/worktree',
            runtimeRoot,
            loopLogPath: join(runtimeRoot, 'driver.log'),
            state,
            agent: 'claude',
            round: () => 1,
            enginePublication: transport,
            helpers: {
              ownChangesRangeBase: (_worktree, base) => base,
              defaultGitWorktreeUntrackedPaths: () => [],
              worktreeCheckEnv: () => ({})
            }
          }).publishChanges('Fix(engine): Publish after a stopped push')
        }
        expect((await publish()).ok).toBe(false)
        expect(world.remote).toBe(base)
        const resumed = engineLiveDevToolsContext({
          deps: fakeDeps(world),
          task: 8,
          branch: BRANCH,
          repo: null,
          worktreePath: '/worktree',
          runtimeDir: runtimeRoot,
          agent: 'claude',
          round: () => 1,
          enginePublication: transport
        })
        await resumed.settlePublication(world.head)
        if (changedSince) world.dirty = [...world.changed]
        expect(await publish()).toMatchObject({ ok: true, result: { pushedHead: world.head } })
        expect(pushed).toEqual(changedSince ? ['commit-1', 'commit-2'] : ['commit-1', 'commit-1'])
        expect(world.commits).toHaveLength(changedSince ? 2 : 1)
        expect(world.remote).toBe(world.head)
        const store = defaultControlStoreDeps(() => controlStoreRootFor(runtimeRoot))
        expect(readEffect(store, 8, `branch-push-${world.head}`)).toMatchObject({
          status: 'ok',
          value: { status: 'verified', url: world.head }
        })
      })
    } finally {
      rmSync(runtimeRoot, { recursive: true, force: true })
    }
  })
}

describe.each(ENGINE_RUNNERS)('%s', (runner) => {
  test('an uninterrupted run publishes round 3 with every round ended once', async () => {
    const world = createWorld()
    const run = await leg(runner, world)
    expect(run.result.exitCode).toBe(0)
    await expectCleanRun(world)
  })

  const points: Interrupt[] = [
    { round: 2, at: 'developer-turn-before-handoff' },
    { round: 2, at: 'after-handoff' },
    { round: 2, at: 'push-before-acknowledgement' },
    { round: 3, at: 'after-round-marker' }
  ]
  for (const interrupt of points)
    test(`a driver restart ${interrupt.at} in round ${interrupt.round} resumes with no replayed input version`, async () => {
      const world = createWorld()
      const first = await leg(runner, world, interrupt)
      expect(first.stopped).toBe(true)
      expect(first.result.exitCode).toBe(2)
      const second = await leg(runner, world)
      expect(second.result.exitCode).toBe(0)
      await expectCleanRun(world)
    })

  for (const round of [2, 3] as const)
    test(`a child lost in round ${round} is restarted by the supervisor and continues the same checkpoint with one reconciled effect`, async () => {
      const world = createWorld()
      const children: Array<ReturnType<typeof leg>> = []
      let budget = 0
      const result = await superviseEngine({
        spawnChild: () => {
          const first = children.length === 0
          const run = leg(runner, world, first ? { round, at: 'push-before-acknowledgement' } : undefined)
          children.push(run)
          return {
            pid: 7000 + children.length,
            // The lost child is reported as killed; the fresh one reports its own exit.
            exited: run.then((done) =>
              first ? { code: null, signal: 'SIGKILL' } : { code: done.result.exitCode, signal: null }
            )
          }
        },
        readBudget: () => budget,
        recordRestart: () => ++budget,
        liveDriver: () => null,
        fenceChild: () => clearDriverLock(world.runtimeDir, TASK),
        cancelled: () => false,
        narrate: () => {},
        reportStop: () => {},
        recordRecovery: () => {}
      })
      expect(result).toEqual({ outcome: 'finished', exitCode: 0, restarts: 1 })
      expect(children).toHaveLength(2)
      // Round restored from the checkpoint, every head on the remote once, every effect acknowledged.
      await expectCleanRun(world)
    })

  test('a crash between each pair of persistence writes leaves no double increment and no repeated effect', async () => {
    // Checkpoint commit, then mirror write: the mirror cannot be written, so the run stops before its next step.
    const blocked = createWorld()
    const mirrorDir = join(controlStoreRootFor(blocked.runtimeDir), String(TASK), 'control')
    mkdirSync(mirrorDir, { recursive: true })
    writeFileSync(join(mirrorDir, 'execution-round'), 'not a folder')
    const failed = await leg(runner, blocked)
    expect(failed.result.exitCode).not.toBe(0)
    // Round 1 recorded at prepare-run could not be mirrored: nothing past it was dispatched.
    expect(blocked.remoteWrites).toEqual([])
    rmSync(join(mirrorDir, 'execution-round'))
    // The failed driver's lock names a process that, restarted for real, would be dead.
    clearDriverLock(blocked.runtimeDir, TASK)
    expect((await leg(runner, blocked)).result.exitCode).toBe(0)
    await expectCleanRun(blocked)

    // Mirror write, then effect record: the driver dies after the round moved and was mirrored, before the next push.
    const beforeEffect = createWorld()
    expect((await leg(runner, beforeEffect, { round: 2, at: 'developer-turn-before-push' })).stopped).toBe(true)
    const mirrored = readExecutionRoundMirror(beforeEffect.store, TASK, threadOf())
    expect(mirrored.status === 'ok' && mirrored.value.round).toBe(2)
    expect((await leg(runner, beforeEffect)).result.exitCode).toBe(0)
    await expectCleanRun(beforeEffect)

    // Effect record, then its acknowledgement: covered by the push interruption above; here the mirror is also
    // stale (ahead of the checkpoint), and the checkpoint wins.
    const stale = createWorld()
    expect((await leg(runner, stale, { round: 2, at: 'push-before-acknowledgement' })).stopped).toBe(true)
    const recorded = readExecutionRoundMirror(stale.store, TASK, threadOf())
    if (recorded.status !== 'ok') throw new Error('no mirror after the first leg')
    writeExecutionRoundMirror(stale.store, TASK, { ...recorded.value, round: 1, checkpointId: 'stale' })
    expect((await leg(runner, stale)).result.exitCode).toBe(0)
    await expectCleanRun(stale)
  })

  test('a crash after pending writes and before the next full checkpoint resumes at the right round', async () => {
    const world = createWorld()
    expect((await leg(runner, world, { round: 2, at: 'after-handoff' })).stopped).toBe(true)
    // The round-ending step's writes are stored under the checkpoint before it; drop every full checkpoint saved
    // after that, as a driver killed before its next (non-blocking) save would have left the file.
    const db = new Database(checkpointFile(world))
    const handoffCheckpoint = db
      .query<{ checkpoint_id: string }, [string]>(
        `SELECT checkpoint_id FROM writes WHERE thread_id = ? AND channel = 'results'
         ORDER BY checkpoint_id DESC LIMIT 1`
      )
      .get(threadOf())
    if (handoffCheckpoint === null) throw new Error('no stored step writes')
    db.query('DELETE FROM checkpoints WHERE thread_id = ? AND checkpoint_id > ?').run(
      threadOf(),
      handoffCheckpoint.checkpoint_id
    )
    db.close()
    const state = await readEffectiveResumedState(checkpointFile(world), threadOf())
    expect(readExecutionRound(state)?.round).toBe(3)
    expect((await leg(runner, world)).result.exitCode).toBe(0)
    await expectCleanRun(world)
  })

  test('a resume of a later generation dispatches past effects an earlier run generation recorded at higher input versions', async () => {
    const world = createWorld()
    const first = await leg(runner, world, { round: 1, at: 'after-handoff' })
    expect(first.stopped).toBe(true)
    // The pull request reads in conflict, so the next leg starts the second generation, which stops in round 2 and
    // so holds round 3 in its own checkpoint.
    clearDriverLock(world.runtimeDir, TASK)
    const reentry = await leg(runner, world, { round: 2, at: 'after-handoff' }, true)
    expect(reentry.stopped).toBe(true)
    expect(readAgentProvenance(checkpointFile(world), threadOf(2))?.agent).toBe('claude')
    // The first generation recorded effects at input versions above the round the second generation's checkpoint holds.
    const acquired = acquireOwnership(world.store, TASK, 'earlier-generation-fixture')
    if (!acquired.acquired) throw new Error('no epoch for the fixture')
    for (const inputVersion of [4, 5, 6])
      writeEffect(world.store, TASK, acquired.epoch, `earlier-generation-push-${inputVersion}`, {
        operation: 'branch-push',
        target: 't',
        inputVersion,
        payloadDigest: 'd',
        status: 'verified',
        recordedAt: '2000-01-01T00:00:00.000Z'
      })
    clearDriverLock(world.runtimeDir, TASK)
    const second = await leg(runner, world)
    expect(second.lines.join('\n')).not.toContain('not dispatching')
    expect(second.result.exitCode).toBe(0)
  })

  test('the agent the run started with is recorded in its checkpoint provenance and read back', async () => {
    const world = createWorld()
    await leg(runner, world, { round: 1, at: 'after-handoff' })
    expect(readAgentProvenance(checkpointFile(world), threadOf())?.agent).toBe('claude')
  })

  test('a checkpoint written before the agent was recorded reads agent null', async () => {
    const world = createWorld()
    await leg(runner, world, { round: 1, at: 'after-handoff' })
    const db = new Database(checkpointFile(world))
    db.query('UPDATE checkpoints SET agent = NULL').run()
    db.close()
    expect(readAgentProvenance(checkpointFile(world), threadOf())?.agent).toBeNull()
  })

  // The refusal of these resumes is the Engine dispatch path's, built on `readAgentProvenance` above.
})

describe('the durable refusal ledger', () => {
  test('keeps order and stores a replayed receipt once across generations, skipping a torn line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'refusal-ledger-'))
    try {
      const path = refusalLedgerPath(dir, 2759)
      appendRefusalReceipt(path, { id: 'a', kind: 'tool_refusal', tool: 'publish_changes' })
      appendRefusalReceipt(path, { id: 'a', kind: 'tool_refusal', tool: 'publish_changes' })
      appendRefusalReceipt(path, { id: 'b', kind: 'tool_success', tool: 'run_checks' })
      appendFileSync(path, '{"id":"torn', 'utf8')
      expect(readRefusalReceipts(path).map((r) => r.id)).toEqual(['a', 'b'])
      expect(tallyRefusals(readRefusalReceipts(path))).toMatchObject({ consecutive: 0, total: 1 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('restoring the execution round before dispatch', () => {
  const mechanical = (round: number) => ({
    nodeId: 'build-revision-handoff',
    kind: 'mechanical' as const,
    action: 'vinaya.build-revision-handoff',
    command: 'in-process',
    exitCode: 0,
    stdout: '',
    stderr: encodeExecutionRound({ round, advancedBy: 'build-revision-handoff' }),
    durationMs: 0
  })
  const resumed = (round: number) => ({
    checkpointId: 'cp-2',
    results: { 'build-revision-handoff': mechanical(round) }
  })
  const effect = (inputVersion: number, status: EffectRecord['status']) => ({
    status: 'ok' as const,
    value: {
      version: 1 as const,
      kind: 'effect' as const,
      task: TASK,
      key: `branch-push-${inputVersion}`,
      operation: 'branch-push',
      target: 't',
      inputVersion,
      payloadDigest: 'd',
      status,
      recordedAt: 'now'
    }
  })
  const mirror = (round: number, checkpointId = 'cp-2') => ({
    status: 'ok' as const,
    value: {
      version: 1 as const,
      kind: 'execution_round' as const,
      task: TASK,
      repository: 'o/r',
      threadId: 'thread',
      checkpointId,
      round,
      recordedAt: 'now'
    }
  })

  test('the checkpoint round wins over a disagreeing mirror, which is rewritten', () => {
    const restore = restoreExecutionRound({
      threadId: 'thread',
      resumed: resumed(3),
      mirror: mirror(5),
      effects: []
    })
    expect(restore).toMatchObject({ kind: 'restored', round: 3, rewriteMirror: true })
    if (restore.kind === 'restored') expect(restore.note).toContain('checkpoint holds round 3')
  })

  test('an agreeing mirror at the same checkpoint is left as it is', () => {
    expect(
      restoreExecutionRound({ threadId: 'thread', resumed: resumed(3), mirror: mirror(3), effects: [] })
    ).toMatchObject({ kind: 'restored', rewriteMirror: false, note: null })
  })

  test('an effect issued at a later input version refuses the resume', () => {
    const restore = restoreExecutionRound({
      threadId: 'thread',
      resumed: resumed(2),
      mirror: { status: 'absent' },
      effects: [effect(3, 'verified')]
    })
    expect(restore.kind).toBe('refused')
  })

  test('an unacknowledged effect is handed back with the input version it was issued with', () => {
    const restore = restoreExecutionRound({
      threadId: 'thread',
      resumed: resumed(3),
      mirror: { status: 'absent' },
      effects: [effect(2, 'started'), effect(3, 'verified'), { status: 'corrupt', reason: 'torn' }]
    })
    expect(restore.kind === 'restored' && restore.interrupted).toEqual([
      { key: 'branch-push-2', operation: 'branch-push', inputVersion: 2 }
    ])
  })

  test('a thread with no recorded round is left to the start-of-run rules', () => {
    expect(
      restoreExecutionRound({
        threadId: 'thread',
        resumed: { checkpointId: 'c', results: {} },
        mirror: { status: 'absent' },
        effects: []
      })
    ).toEqual({ kind: 'unrecorded' })
    expect(
      restoreExecutionRound({ threadId: 'thread', resumed: null, mirror: { status: 'absent' }, effects: [] })
    ).toEqual({ kind: 'unrecorded' })
  })

  describe('a later run generation', () => {
    // Records shaped exactly as an existing store holds them: no run identity, only the time they were recorded.
    const recordedAt = (value: ReturnType<typeof effect>, at: string) => ({
      status: 'ok' as const,
      value: { ...value.value, recordedAt: at }
    })
    const generationStart = '2026-12-10T10:00:00.000Z'
    const before = '2026-12-10T09:00:00.000Z'
    const after = '2026-12-10T11:00:00.000Z'

    test('a checkpoint at round 1 is restored at round 1 despite earlier run generation effects at input versions 2, 3 and 4', () => {
      const restore = restoreExecutionRound({
        threadId: 'thread',
        resumed: resumed(1),
        mirror: { status: 'absent' },
        effects: [
          recordedAt(effect(2, 'verified'), before),
          recordedAt(effect(3, 'verified'), before),
          recordedAt(effect(4, 'verified'), before)
        ],
        generationStartedAt: generationStart
      })
      expect(restore).toMatchObject({ kind: 'restored', round: 1 })
    })

    test('an effect recorded by the resuming generation above its round still refuses the resume', () => {
      const restore = restoreExecutionRound({
        threadId: 'thread',
        resumed: resumed(1),
        mirror: { status: 'absent' },
        effects: [recordedAt(effect(4, 'verified'), before), recordedAt(effect(2, 'verified'), after)],
        generationStartedAt: generationStart
      })
      expect(restore.kind).toBe('refused')
      if (restore.kind === 'refused') {
        expect(restore.detail).toContain('branch-push-2 at input version 2')
        expect(restore.detail).not.toContain('branch-push-4')
      }
    })

    test('with no generation information every effect of the task is still judged', () => {
      const restore = restoreExecutionRound({
        threadId: 'thread',
        resumed: resumed(1),
        mirror: { status: 'absent' },
        effects: [recordedAt(effect(4, 'verified'), before)]
      })
      expect(restore.kind).toBe('refused')
    })
  })

  test('a fresh saver records the agent it is given', () => {
    const dir = mkdtempSync(join(tmpdir(), 'round-recovery-saver-'))
    scratch.push(dir)
    const saver = new SqliteCheckpointer({ path: join(dir, 'c.sqlite'), revision: 'r', agent: 'codex' })
    expect(saver.latestAgent('none')).toBeUndefined()
    saver.close()
  })
})

describe('version 2 resumed Log', () => {
  test('the first resumed and phase events use the restored review round with an empty translator cache', async () => {
    const world = createWorld()
    const first = await leg('engine-v2', world, { round: 3, at: 'after-round-marker' })
    expect(first.stopped).toBe(true)
    const resumed = await leg('engine-v2', world)
    expect(resumed.result.exitCode).toBe(0)
    expect(resumed.events.find((event) => event.event === 'resumed')).toMatchObject({ round: 3 })
    const phases = resumed.events.filter((event) => event.event === 'phase_time')
    expect(phases.length).toBeGreaterThan(0)
    expect(phases.every((event) => event.round === 3)).toBe(true)
    expect(resumed.round()).toBe(3)
    await expectCleanRun(world)
  })
})

describe('checkpoint flow continuity', () => {
  test('task continuation takes v2 from its checkpoint and cannot overwrite it with v1', async () => {
    const world = createWorld()
    await leg('engine-v2', world, { round: 1, at: 'after-round-marker' })
    recordRunFlow(world.runtimeDir, TASK, 'v2')
    expect(continuationFlow(world.runtimeDir, TASK)).toBe('v2')
    expect(() => continuationFlow(world.runtimeDir, TASK, 'v1')).toThrow('never switches')
    expect(() => recordRunFlow(world.runtimeDir, TASK, 'v1')).toThrow('never switches')
    await expect(leg('engine-v1', world)).rejects.toThrow('never switches')
    writeFileSync(runFlowPath(world.runtimeDir, TASK), JSON.stringify({ schemaVersion: 1, flow: 'v1' }))
    expect(continuationFlow(world.runtimeDir, TASK)).toBe('v2')
  })
})

// Every role launch's tokens, read from the agent's own output as the standalone dispatch reads them: recorded on the
// task input for the verdict's Tokens line, and written to the run's local copy as an agent span carrying its usage.
const USAGE_OUTPUT = {
  claude: (input: number, output: number) => [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: `s-${input}`, model: 'claude-opus-test' }),
    JSON.stringify({
      type: 'result',
      usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 5, cache_creation_input_tokens: 1 }
    })
  ],
  codex: (input: number, output: number) => [
    JSON.stringify({ type: 'thread.started', thread_id: `t-${input}` }),
    JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: input, output_tokens: output, cached_input_tokens: 6 }
    })
  ]
} as const
const ROLE_TOKENS = { developer: [101, 11], 'code-reviewer': [202, 22], 'security-reviewer': [303, 33] } as const
// The cached input the span adds to a launch's input, as OpenTelemetry counts input: Claude reports its cache read and
// cache creation apart from its input, so both are added; Codex's input already counts its cached input.
const SPAN_CACHED_INPUT = { claude: 5 + 1, codex: 0 } as const
const RECORDED_ROLE = { developer: 'developer', 'code-reviewer': 'reviewer', 'security-reviewer': 'security' } as const

describe.each(ENGINE_RUNNERS)('%s records token usage', (runner) => {
  for (const agent of ['claude', 'codex'] as const) {
    test(`every ${agent} Developer, Reviewer and Security launch reports its tokens`, async () => {
      // A stub Codex login of this test's own: another file's teardown may already have removed the shared one.
      const codexHome = mkdtempSync(join(tmpdir(), 'usage-codex-home-'))
      scratch.push(codexHome)
      writeFileSync(join(codexHome, 'auth.json'), '{}\n')
      process.env.CODEX_HOME = codexHome
      const world = createWorld({
        agent,
        agentOutput: Object.fromEntries(
          Object.entries(ROLE_TOKENS).map(([role, [input, output]]) => [role, [...USAGE_OUTPUT[agent](input, output)]])
        )
      })
      const run = await leg(runner, world)
      expect(run.result.exitCode).toBe(0)
      for (const [launchRole, [input, output]] of Object.entries(ROLE_TOKENS)) {
        const role = RECORDED_ROLE[launchRole as keyof typeof RECORDED_ROLE]
        expect(world.recordedUsage).toContainEqual({ role, usage: { input, output } })
      }
      // Each launch's turn is one span in the run's local copy, its tokens on it, and no earlier-format event.
      const turns = agentTurnsOf(processLocalCopyFolder(), run.runId)
      for (const [launchRole, [input, output]] of Object.entries(ROLE_TOKENS)) {
        const seat = launchRole === 'security-reviewer' ? 'security' : launchRole
        const ofSeat = turns.filter((turn) => turn.seat === seat)
        expect(ofSeat.length).toBeGreaterThan(0)
        for (const turn of ofSeat)
          expect(turn.usage).toMatchObject({
            input: input + SPAN_CACHED_INPUT[agent],
            output,
            cacheRead: agent === 'claude' ? 5 : 6
          })
      }
      expect(run.events.filter((event) => ['dispatch', 'role_attempt', 'usage'].includes(String(event.kind)))).toEqual(
        []
      )
    })
  }
})

describe.each(['claude', 'codex'] as const)('%s automatic recovery attribution', (agent) => {
  test('an infrastructure pause held in round 3 resumes as driver-self, once, in the same round', async () => {
    const claims: Array<{ by: string; from: string }> = []
    const held = {
      task: TASK,
      round: 3,
      head: 'abc',
      branch: `task/issue-${TASK}`,
      prNumber: 81,
      reason: 'infrastructure' as const,
      pausedAt: '2026-01-01T00:00:00.000Z',
      agent,
      escalationId: 'esc-round-3',
      detail: 'the child was lost',
      infrastructureRetries: 2
    }
    const deps = {
      ...liveResumeDeps,
      fetchRulingKind: () => 'continue' as const,
      fenceCancelledEffects: () => [],
      readPauseState: () => held,
      readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
      readResolution: () => null,
      infrastructureRetries: () => 2,
      resolveEscalation: (
        _task: number,
        _id: string,
        _pr: number | null,
        _decision: string,
        by: string,
        from: string
      ) => {
        claims.push({ by, from })
        return {} as never
      },
      fetchPrState: () => 'OPEN' as const
    }
    const dir = mkdtempSync(join(tmpdir(), 'attribution-'))
    scratch.push(dir)
    const result = await watchForRuling(
      dir,
      TASK,
      { deps: deps as never, pollMs: 1, sleep: async () => {} },
      new AbortController().signal
    )
    expect(result).toEqual({ kind: 'recovered', escalationId: 'esc-round-3' })
    expect(claims).toEqual([{ by: 'driver-self', from: '81-infrastructure-retry' }])
  })
})

describe('verdict publication identity', () => {
  const HEAD = 'a'.repeat(40)
  const verdict = (summary: string, ruling = 0) =>
    [
      'VERDICT: APPROVE',
      '',
      `Judged head: ${HEAD}`,
      '',
      `Ruling ordinal: ${ruling}`,
      '',
      'Manifest version: 2',
      '',
      'Pause-bound ruling: (none)',
      '',
      `BRIEF CONFORMANCE: ${summary}`,
      '',
      'FINDINGS (ordered by severity):',
      'None.'
    ].join('\n')

  test('a verdict worded differently but judging the same inputs has the same identity', () => {
    expect(verdictJudgmentDigest(verdict('Fine.'), 'reviewer')).toBe(
      verdictJudgmentDigest(verdict('Looks good.'), 'reviewer')
    )
  })

  test('a changed review input or a different seat is another identity', () => {
    expect(verdictJudgmentDigest(verdict('Fine.', 1), 'reviewer')).not.toBe(
      verdictJudgmentDigest(verdict('Fine.'), 'reviewer')
    )
    expect(verdictJudgmentDigest(verdict('Fine.'), 'security')).not.toBe(
      verdictJudgmentDigest(verdict('Fine.'), 'reviewer')
    )
  })
})

describe('a supervised leg killed while it waits', () => {
  /** A leg that hangs where it waits, standing for a process killed there: it runs nothing further. */
  const killedAt = () => {
    let reached: () => void = () => {}
    const waited = new Promise<void>((resolve) => {
      reached = resolve
    })
    return {
      waited,
      hang: () => {
        reached()
        return new Promise<never>(() => {})
      }
    }
  }

  /** The supervisor over in-process legs: the first is lost when `lost` resolves, the second runs to its end. */
  async function supervise(
    world: ReturnType<typeof createWorld>,
    first: () => Promise<unknown>,
    lost: Promise<void>,
    second: () => ReturnType<typeof leg>,
    prState: () => 'OPEN' | 'MERGED'
  ) {
    // A killed process restores nothing: the environment the lost leg set is put back here.
    const saved = { ...process.env }
    let children = 0
    let budget = 0
    try {
      return await superviseEngine({
        spawnChild: () => {
          children += 1
          if (children === 1) {
            void first()
            return { pid: 9001, exited: lost.then(() => ({ code: null, signal: 'SIGKILL' })) }
          }
          return {
            pid: 9002,
            exited: second().then(({ result }) => ({ code: result.exitCode, signal: null }))
          }
        },
        readBudget: () => budget,
        recordRestart: () => ++budget,
        liveDriver: () => null,
        fenceChild: () => clearDriverLock(world.runtimeDir, TASK),
        cancelled: () => false,
        completed: () => publishedRunFinished(world.runtimeDir, TASK, prState),
        heldPause: () => pauseStillHeld(world.runtimeDir, TASK),
        narrate: () => {},
        reportStop: () => {},
        recordRecovery: () => {}
      })
    } finally {
      for (const key of ['VINAYA_TASK', 'VINAYA_HOST', 'VINAYA_PR']) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    }
  }

  for (const runner of ENGINE_RUNNERS) {
    test(`${runner}: killed while it waits in a pause, the replacement waits there again and then finishes`, async () => {
      const world = createWorld()
      const killed = killedAt()
      let ruled = 0
      let resolution: unknown = null
      let launchesAtPause = -1
      let launchesAtClaim = -1
      const deps = {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        infrastructureRetries: () => 0,
        readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
        readResolution: () => resolution as never,
        resolveEscalation: (_task: number, escalationId: string, _pr: unknown, decision: string) => {
          launchesAtClaim = world.launches.length
          resolution = { escalationId, decision, consumedAt: '2026-01-01T00:00:00.000Z' }
          return { escalation: {} as never, resolution: resolution as never, epoch: 1 }
        },
        fetchNewestIssueRulingOrdinal: () => ruled,
        fetchNewestIssueRulingAuthor: () => 'principal'
      }
      const watching = (sleep: () => Promise<void>) => ({ deps, pollMs: 1, now: () => 0, sleep })
      const result = await supervise(
        world,
        () =>
          leg(runner, world, undefined, false, {
            breaksAt: 2,
            lifecycle: {
              supervised: { replacement: false },
              watch: watching(() => {
                // The pause the killed leg waits in asks for a Principal ruling.
                const held = readPauseState(world.runtimeDir, TASK)!
                writePauseState(world.runtimeDir, { ...held, reason: 'escalation' })
                launchesAtPause = world.launches.length
                return killed.hang()
              })
            }
          }),
        killed.waited,
        () =>
          leg(runner, world, undefined, false, {
            lifecycle: {
              supervised: { replacement: true },
              watch: watching(async () => {
                expect(world.launches).toHaveLength(launchesAtPause)
                ruled = 1
              })
            }
          }),
        () => 'OPEN'
      )
      expect(result).toEqual({ outcome: 'finished', exitCode: 0, restarts: 1 })
      expect(launchesAtClaim).toBe(launchesAtPause)
      await expectCleanRun(world)
    })

    test(`${runner}: killed while it waits on its pull request, the replacement watches it again with no agent`, async () => {
      const world = createWorld()
      const killed = killedAt()
      let state: 'OPEN' | 'MERGED' = 'OPEN'
      const ended: number[] = []
      let launchesAtWatch = -1
      const watching = (sleep: (ms: number) => Promise<void>) => ({
        supervised: { replacement: launchesAtWatch >= 0 },
        recordChangeEnded: ({ pr }: { pr: number }) => void ended.push(pr),
        publishedWatch: {
          fetchPrState: () => state,
          fetchMergeableState: () => 'MERGEABLE' as const,
          pollMs: 1,
          sleep
        }
      })
      const result = await supervise(
        world,
        () =>
          leg(runner, world, undefined, false, {
            openPullRequest: true,
            lifecycle: watching(() => {
              launchesAtWatch = world.launches.length
              return killed.hang()
            })
          }),
        killed.waited,
        () =>
          leg(runner, world, undefined, false, {
            openPullRequest: true,
            lifecycle: watching(async () => {
              state = 'MERGED'
            })
          }),
        () => state
      )
      expect(result).toEqual({ outcome: 'finished', exitCode: 0, restarts: 1 })
      expect(world.launches).toHaveLength(launchesAtWatch)
      expect(ended).toEqual([31])
      await expectCleanRun(world)
    })
  }
})
