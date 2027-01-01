import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { emptyCheckpoint } from '@langchain/langgraph'
import { loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import { SqliteCheckpointer } from '@harness/kernel/loops/runtimes/engine/sqlite-checkpointer'
import { parseSwitchFlags } from '../../../../../apps/cli/src/commands/task-switch'
import { removeTrackerOnlyWorlds, trackerOnlyWorld } from '../tracker-only-world'
import {
  pauseStatePath,
  readPauseState,
  writeDriverLock,
  writePauseState
} from '../../loops/dev-review/driver/pause-resume'
import {
  acquireOwnership,
  consumeResolutionOnce,
  defaultControlStoreDeps,
  readResolution
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { type ChildProcess, spawn } from 'node:child_process'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import {
  CHECKPOINT_FILES,
  liveSwitchDeps,
  readCheckpointRecordFromFile,
  realHasPublishedWork,
  runTaskSwitch,
  switchTask,
  type SwitchTaskDeps
} from '../../loops/dev-review/run-control/task-switch'

let root: string
let lines: string[]

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'task-switch-'))
  lines = []
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const runDir = (task: number) => join(root, 'engine-runs', String(task))

function seedCheckpoint(task: number): void {
  mkdirSync(runDir(task), { recursive: true })
  for (const name of CHECKPOINT_FILES) writeFileSync(join(runDir(task), name), `content of ${name}`)
}

function deps(overrides: Partial<SwitchTaskDeps> = {}): SwitchTaskDeps {
  return {
    runtimeDir: root,
    readRunner: () => 'vinaya-engine',
    liveDriverPid: () => null,
    readCheckpointRecord: async () => ({ agent: 'codex', model: 'gpt-5.5' }),
    hasPublishedWork: () => false,
    rewritePauseAgent: () => false,
    logLine: (_task, words) => lines.push(words),
    now: () => new Date('2026-10-27T03:04:05.678Z'),
    holdsPause: () => false,
    stopDriver: () => {},
    sleep: async () => {},
    startBackground: async () => 'acknowledged',
    ...overrides
  }
}

/** Deps whose checkpoint records a run that already completed: nothing in it can be continued, so a switch sets it aside. */
const ended = { readCheckpointEnd: async () => 'completed' as const }

describe('`vinaya task switch` over the in-memory tracker with a `gh` that refuses every Issue request', () => {
  afterEach(removeTrackerOnlyWorlds)

  it('resolves the Issue’s address and switches it, and no call is refused', () => {
    const world = trackerOnlyWorld()
    const run = world.cli(['task', 'switch', '--issue', '9401', '--agent', 'codex'], undefined, world.checkout())
    // The restart that follows renders the brief, which asks the code host over HTTP: with no token it stops there.
    expect(`${run.stdout}${run.stderr}`).toContain('task 9401 was switched to codex')
    expect(world.refused()).toEqual([])
  }, 90_000)
})

describe('switchTask', () => {
  it('refuses with a live driver, naming its pid and changing nothing', async () => {
    seedCheckpoint(7)
    const result = await switchTask({ task: 7, agent: 'claude' }, deps({ liveDriverPid: () => 4242 }))
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('pid 4242')
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)
    expect(lines).toEqual([])
  })

  it('stops a live driver that only holds a pause, waits for its exit, and switches', async () => {
    seedCheckpoint(7)
    let alive = true
    const stopped: number[] = []
    const result = await switchTask(
      { task: 7, agent: 'claude' },
      deps({
        ...ended,
        liveDriverPid: () => (alive ? 4242 : null),
        holdsPause: () => true,
        stopDriver: (pid) => {
          stopped.push(pid)
          alive = false
        }
      })
    )
    expect(stopped).toEqual([4242])
    expect(result.kind).toBe('switched')
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(false)
  })

  it('refuses a live driver with no pause as before, stopping nothing and starting nothing', async () => {
    seedCheckpoint(7)
    const stopped: number[] = []
    const started: unknown[] = []
    const result = await switchTask(
      { task: 7, agent: 'claude' },
      deps({
        liveDriverPid: () => 4242,
        stopDriver: (pid) => stopped.push(pid),
        startBackground: async (...args) => {
          started.push(args)
          return ''
        }
      })
    )
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(
      'is still running; nothing was changed. Let it reach its pause, or stop it, then switch.'
    )
    expect(stopped).toEqual([])
    expect(started).toEqual([])
  })

  it('refuses a driver that does not exit within 30 seconds, naming its pid, moving and starting nothing', async () => {
    seedCheckpoint(7)
    let slept = 0
    const started: unknown[] = []
    const result = await switchTask(
      { task: 7, agent: 'claude' },
      deps({
        liveDriverPid: () => 4242,
        holdsPause: () => true,
        sleep: async (ms) => {
          slept += ms
        },
        startBackground: async (...args) => {
          started.push(args)
          return ''
        }
      })
    )
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('pid 4242')
    expect(slept).toBe(30_000)
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)
    expect(lines).toEqual([])
    expect(started).toEqual([])
  })

  it('starts the run in the background once on the new agent and model after a switch, printing its acknowledgement', async () => {
    const started: unknown[] = []
    const result = await switchTask(
      { task: 7, agent: 'claude', model: 'opus' },
      deps({
        startBackground: async (...args) => {
          started.push(args)
          return 'background controller acknowledged'
        }
      })
    )
    expect(started).toEqual([[{ issue: 7 }, 'claude', 'opus']])
    expect(result.message).toContain('background controller acknowledged')
  })

  it('moves all three checkpoint files aside when the task has no published work', async () => {
    seedCheckpoint(7)
    const result = await switchTask({ task: 7, agent: 'claude', model: 'opus' }, deps(ended))
    expect(result.kind).toBe('switched')
    if (result.kind !== 'switched') return
    expect(result.publishedWork).toBe(false)
    expect(result.folder).toBe(join(runDir(7), 'switched-2026-10-27T03-04-05.678Z'))
    for (const name of CHECKPOINT_FILES) {
      expect(existsSync(join(runDir(7), name))).toBe(false)
      expect(readFileSync(join(result.folder as string, name), 'utf8')).toBe(`content of ${name}`)
    }
  })

  it('keeps going on the same branch when work is published, moving the checkpoint the same way', async () => {
    seedCheckpoint(7)
    const result = await switchTask({ task: 7, agent: 'claude' }, deps({ ...ended, hasPublishedWork: () => true }))
    expect(result.kind).toBe('switched')
    if (result.kind !== 'switched') return
    expect(result.publishedWork).toBe(true)
    expect(result.message).toContain('branch and pull request are untouched')
    expect(readdirSync(runDir(7)).filter((name) => name.startsWith('checkpoints'))).toEqual([])
  })

  it('writes one driver-log line with the from and to agent, model and the folder', async () => {
    seedCheckpoint(7)
    const result = await switchTask({ task: 7, agent: 'claude', model: 'opus' }, deps(ended))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('from codex (gpt-5.5) to claude (opus)')
    expect(lines[0]).toContain(result.kind === 'switched' ? (result.folder as string) : 'unreachable')
  })

  it('moves the files of a second switch into its own folder, never over the first', async () => {
    seedCheckpoint(7)
    await switchTask({ task: 7, agent: 'claude' }, deps(ended))
    seedCheckpoint(7)
    await switchTask({ task: 7, agent: 'codex' }, deps(ended))
    expect(readdirSync(runDir(7)).filter((name) => name.startsWith('switched-'))).toHaveLength(2)
  })

  for (const [from, to] of [
    ['codex', 'claude'],
    ['claude', 'codex']
  ] as const) {
    it(`keeps a resumable ${from} checkpoint in place, rewrites the held pause and starts the run on ${to}`, async () => {
      seedCheckpoint(7)
      const started: unknown[] = []
      const rewritten: unknown[] = []
      const result = await switchTask(
        { task: 7, agent: to, model: 'named' },
        deps({
          readCheckpointRecord: async () => ({ agent: from, model: 'old-model' }),
          rewritePauseAgent: (...args) => {
            rewritten.push(args)
            return true
          },
          startBackground: async (...args) => {
            started.push(args)
            return 'acknowledged'
          }
        })
      )
      expect(result.kind).toBe('switched')
      if (result.kind !== 'switched') return
      expect(result.folder).toBeNull()
      expect(result.moved).toEqual([])
      for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)
      expect(readdirSync(runDir(7)).filter((name) => name.startsWith('switched-'))).toEqual([])
      expect(rewritten).toEqual([[7, to, 'named']])
      expect(started).toEqual([[{ issue: 7 }, to, 'named']])
      expect(lines[0]).toContain(`from ${from} (old-model) to ${to} (named)`)
      expect(lines[0]).toContain('kept in place')
      expect(result.message).toContain('checkpoint stays in place')
    })
  }

  for (const [name, over] of [
    ['cancelled', { pauseCancelled: () => true }],
    ['completed', { readCheckpointEnd: async () => 'completed' as const }],
    ['exhausted', { readCheckpointEnd: async () => 'exhausted' as const }],
    ['agentless', { readCheckpointRecord: async () => ({ agent: null, model: 'gpt-5.5' }) }],
    ['unreadable', { readCheckpointRecord: async () => null }]
  ] as const) {
    it(`sets a ${name} checkpoint aside, all three files together, and still starts the run`, async () => {
      seedCheckpoint(7)
      const started: unknown[] = []
      const result = await switchTask(
        { task: 7, agent: 'claude' },
        deps({
          ...over,
          startBackground: async (...args) => {
            started.push(args)
            return 'acknowledged'
          }
        })
      )
      expect(result.kind).toBe('switched')
      if (result.kind !== 'switched') return
      expect(result.moved).toEqual([...CHECKPOINT_FILES])
      for (const file of CHECKPOINT_FILES) {
        expect(existsSync(join(runDir(7), file))).toBe(false)
        expect(existsSync(join(result.folder as string, file))).toBe(true)
      }
      expect(started).toHaveLength(1)
    })
  }

  it('still refuses a live driver working a turn, keeping the checkpoint and the pause', async () => {
    seedCheckpoint(7)
    const rewritten: unknown[] = []
    const result = await switchTask(
      { task: 7, agent: 'claude' },
      deps({
        liveDriverPid: () => 4242,
        rewritePauseAgent: (...args) => {
          rewritten.push(args)
          return true
        }
      })
    )
    expect(result.kind).toBe('refused')
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)
    expect(rewritten).toEqual([])
  })

  it('refuses a task recorded on the removed runner, naming it and changing nothing', async () => {
    seedCheckpoint(7)
    const started: unknown[] = []
    const result = await switchTask(
      { task: 7, agent: 'claude' },
      deps({
        readRunner: () => 'standalone',
        startBackground: async (...args) => {
          started.push(args)
          return 'ok'
        }
      })
    )
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('task 7')
    expect(result.message).toContain('cannot be continued')
    expect(result.message).not.toContain('--runner standalone')
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)
    expect(lines).toEqual([])
    expect(started).toEqual([])
  })

  it('switches a task with no runner record as an Engine task', async () => {
    seedCheckpoint(7)
    const live = {
      ...liveSwitchDeps(root, () => false),
      taskHold: () => null,
      logLine: () => {},
      startBackground: async () => 'acknowledged'
    }
    const result = await switchTask({ task: 7, agent: 'claude' }, live)
    expect(result.kind).toBe('switched')
  })

  it('logs and reports a task with no checkpoint, moving nothing', async () => {
    const result = await switchTask({ task: 9, agent: 'codex' }, deps())
    expect(result.kind).toBe('switched')
    if (result.kind !== 'switched') return
    expect(result.folder).toBeNull()
    expect(lines).toHaveLength(1)
  })

  it('rewrites a held pause to the new agent and drops the old vendor model, so --resume is accepted too', async () => {
    seedCheckpoint(7)
    writePauseState(root, {
      task: 7,
      round: 2,
      head: 'abc',
      branch: 'task/issue-7',
      prNumber: 70,
      reason: 'escalation',
      pausedAt: '2026-10-27T00:00:00.000Z',
      agent: 'codex',
      model: 'gpt-5.5'
    } as Parameters<typeof writePauseState>[1])
    const live = {
      ...liveSwitchDeps(root, () => true),
      taskHold: () => null,
      readRunner: () => 'vinaya-engine' as const,
      logLine: () => {},
      startBackground: async () => 'acknowledged'
    }
    const result = await switchTask({ task: 7, agent: 'claude', model: 'opus' }, live)
    expect(result.kind).toBe('switched')
    const held = readPauseState(root, 7)
    expect(held?.agent).toBe('claude')
    expect(held?.model).toBe('opus')
    expect(held?.prNumber).toBe(70)
    expect(held?.round).toBe(2)
  })

  it('leaves no pause record behind when none was held', async () => {
    const live = {
      ...liveSwitchDeps(root, () => false),
      taskHold: () => null,
      readRunner: () => 'vinaya-engine' as const,
      logLine: () => {},
      startBackground: async () => 'acknowledged'
    }
    await switchTask({ task: 8, agent: 'claude' }, live)
    expect(readPauseState(root, 8)).toBeNull()
  })
})

const AGENTS = ['claude', 'codex'] as const
const storeRoot = () => dirname(dirname(dirname(pauseStatePath(root, 7))))
const store = () => defaultControlStoreDeps(storeRoot)

/** A pause on the other agent than the one switched to, with a model and an effort recorded. */
function holdPause(to: (typeof AGENTS)[number]): void {
  writePauseState(root, {
    task: 7,
    round: 2,
    head: 'abc',
    branch: 'task/issue-7',
    prNumber: 70,
    reason: 'escalation',
    pausedAt: '2026-10-27T00:00:00.000Z',
    agent: to === 'claude' ? 'codex' : 'claude',
    model: 'old-model',
    effort: 'high',
    escalationId: 'esc-7'
  } as Parameters<typeof writePauseState>[1])
}

function answerPause(decision: 'resume' | 'cancel', escalationId = 'esc-7'): void {
  const owned = acquireOwnership(store(), 7, 'answer')
  if (!owned.acquired) throw new Error('no control-store epoch')
  consumeResolutionOnce(store(), 7, owned.epoch, {
    escalationId,
    decision,
    authenticatedBy: 'operator',
    authenticatedFrom: decision,
    consumedAt: '2026-10-27T01:00:00.000Z'
  })
}

/** The real wiring over the temporary runtime directory; only the background start is recorded instead of run. */
function wired(started: unknown[] = []): SwitchTaskDeps {
  return {
    ...liveSwitchDeps(root, () => false),
    taskHold: () => null,
    startBackground: async (...args) => {
      started.push(args)
      return 'acknowledged'
    }
  }
}

describe('a switch over an answered pause', () => {
  let driver: ChildProcess

  /** A real idle process holding the task's driver lock. */
  function startDriver(): void {
    driver = spawn('sleep', ['60'], { stdio: 'ignore' })
    writeDriverLock(root, 7, { pid: driver.pid as number, token: 't', startedAt: new Date().toISOString() })
  }
  const alive = () => driver.exitCode === null && driver.signalCode === null
  afterEach(() => void driver.kill('SIGKILL'))

  /** A refusal leaves the driver, the checkpoint and the pause as they were. */
  async function expectRefusal(agent: (typeof AGENTS)[number]): Promise<void> {
    const before = readFileSync(pauseStatePath(root, 7), 'utf8')
    const started: unknown[] = []
    const result = await switchTask({ task: 7, agent }, wired(started))
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(`pid ${driver.pid}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(alive()).toBe(true)
    expect(readFileSync(pauseStatePath(root, 7), 'utf8')).toBe(before)
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)
    expect(started).toEqual([])
  }

  for (const agent of AGENTS) {
    it(`refuses, the driver left alive, over an answered pause that was continued (${agent})`, async () => {
      seedCheckpoint(7)
      holdPause(agent)
      answerPause('resume')
      startDriver()
      await expectRefusal(agent)
    })

    for (const answer of ['unanswered', 'cancelled'] as const) {
      it(`stops a driver that waits in a pause left ${answer} (${agent})`, async () => {
        seedCheckpoint(7)
        holdPause(agent)
        if (answer === 'cancelled') answerPause('cancel')
        startDriver()
        const result = await switchTask({ task: 7, agent }, wired())
        expect(result.kind).toBe('switched')
        expect(driver.signalCode).toBe('SIGTERM')
      })
    }

    it(`refuses, the driver left alive, over an answered pause gone past with no record (${agent})`, async () => {
      seedCheckpoint(7)
      holdPause(agent)
      const held = readPauseState(root, 7) as NonNullable<ReturnType<typeof readPauseState>>
      writePauseState(root, { ...held, escalationId: undefined, continuedAt: '2026-10-27T02:00:00.000Z' })
      startDriver()
      await expectRefusal(agent)
    })

    it(`stops a driver whose answered pause belongs to an earlier pause at the same head (${agent})`, async () => {
      seedCheckpoint(7)
      holdPause(agent)
      const held = readPauseState(root, 7) as NonNullable<ReturnType<typeof readPauseState>>
      writePauseState(root, { ...held, escalationId: undefined, pausedAt: '2026-10-27T02:00:00.000Z' })
      // Answered an hour before this pause was raised, under the id both share.
      answerPause('resume', '7-2-abc')
      startDriver()
      const result = await switchTask({ task: 7, agent }, wired())
      expect(result.kind).toBe('switched')
      expect(driver.signalCode).toBe('SIGTERM')
    })

    it(`refuses, the driver left alive, over an answered pause whose record is damaged (${agent})`, async () => {
      seedCheckpoint(7)
      holdPause(agent)
      answerPause('cancel')
      const resolutions = join(storeRoot(), '7', 'control', 'resolution')
      writeFileSync(join(resolutions, 'esc-7.json'), '{ torn')
      expect(readResolution(store(), 7, 'esc-7').status).toBe('corrupt')
      startDriver()
      await expectRefusal(agent)
    })
  }
})

describe('a switch of a cancelled pause', () => {
  for (const agent of AGENTS) {
    for (const checkpoint of ['with', 'without'] as const) {
      it(`sets the cancelled pause aside ${checkpoint} a checkpoint and passes its effort on (${agent})`, async () => {
        if (checkpoint === 'with') seedCheckpoint(7)
        holdPause(agent)
        answerPause('cancel')
        const record = readFileSync(pauseStatePath(root, 7), 'utf8')
        const started: unknown[] = []
        const result = await switchTask({ task: 7, agent }, wired(started))
        expect(result.kind).toBe('switched')
        if (result.kind !== 'switched') return
        const folder = result.folder as string
        expect(folder.startsWith(join(runDir(7), 'switched-'))).toBe(true)
        expect(readFileSync(join(folder, 'pause-state.json'), 'utf8')).toBe(record)
        expect(existsSync(pauseStatePath(root, 7))).toBe(false)
        for (const name of CHECKPOINT_FILES) {
          expect(existsSync(join(runDir(7), name))).toBe(false)
          expect(existsSync(join(folder, name))).toBe(checkpoint === 'with')
        }
        expect(readResolution(store(), 7, 'esc-7').status).toBe('ok')
        expect(started).toEqual([[{ issue: 7 }, agent, undefined, 'high']])
      })
    }

    it(`completes, on a second switch, a cancelled pause move cut short before the database (${agent})`, async () => {
      seedCheckpoint(7)
      holdPause(agent)
      answerPause('cancel')
      const cut = {
        ...wired(),
        moveCheckpointFile: (from: string, to: string) => {
          if (from.endsWith('checkpoints.sqlite')) throw new Error('cut short')
          renameSync(from, to)
        }
      }
      await expect(switchTask({ task: 7, agent }, cut)).rejects.toThrow('cut short')
      // Still cancelled: the database and the pause that says so are both in place.
      expect(existsSync(join(runDir(7), 'checkpoints.sqlite'))).toBe(true)
      expect(cut.pauseCancelled?.(7)).toBe(true)
      const result = await switchTask({ task: 7, agent }, wired())
      expect(result.kind).toBe('switched')
      if (result.kind !== 'switched') return
      expect(existsSync(join(runDir(7), 'checkpoints.sqlite'))).toBe(false)
      expect(existsSync(pauseStatePath(root, 7))).toBe(false)
      expect(existsSync(join(result.folder as string, 'checkpoints.sqlite'))).toBe(true)
      expect(existsSync(join(result.folder as string, 'pause-state.json'))).toBe(true)
    })

    it(`leaves a pause that is not a cancelled pause in place under the new agent (${agent})`, async () => {
      seedCheckpoint(7)
      holdPause(agent)
      answerPause('resume')
      const result = await switchTask({ task: 7, agent }, wired())
      expect(result.kind).toBe('switched')
      if (result.kind !== 'switched') return
      expect(readPauseState(root, 7)?.agent).toBe(agent)
      expect(readPauseState(root, 7)?.model).toBeUndefined()
      expect(existsSync(join(result.folder as string, 'pause-state.json'))).toBe(false)
    })
  }
})

describe('the address a switch restarts a task in', () => {
  const tranche = { tranche: 'some-tranche-v1', n: 4 }

  it('starts a tranche-addressed task with the tranche address and prints that form everywhere', async () => {
    const started: unknown[] = []
    const result = await switchTask(
      { task: 7, address: tranche, agent: 'claude', model: 'opus' },
      deps({
        startBackground: async (...args) => {
          started.push(args)
          return 'ok'
        }
      })
    )
    expect(started).toEqual([[tranche, 'claude', 'opus']])
    expect(result.message).toContain(
      'Started: vinaya task run some-tranche-v1 4 --agent claude --model opus --background'
    )
    expect(result.message).not.toContain('--issue')
  })

  const resolution = (labels: string[], title: string, started: unknown[]) => ({
    fetchLabels: () => labels,
    fetchTitle: () => title,
    switchDeps: deps({
      startBackground: async (...args) => {
        started.push(args)
        return 'ok'
      }
    })
  })

  it('resolves a tranche-labeled --issue request to its tranche address', async () => {
    const started: unknown[] = []
    const result = await runTaskSwitch(
      { issue: 7, agent: 'claude' },
      resolution(['vinaya/tranche:some-tranche-v1'], '[some-tranche-v1] 4 — A title', started)
    )
    expect(started).toEqual([[tranche, 'claude', undefined]])
    expect(result.message).toContain('vinaya task run some-tranche-v1 4 --agent claude --background')
  })

  it('keeps the --issue form for an Issue without a tranche label', async () => {
    const started: unknown[] = []
    await runTaskSwitch(
      { issue: 7, agent: 'claude' },
      resolution([], '[some-tranche-v1] 4 — Looks like a tranche task', started)
    )
    expect(started).toEqual([[{ issue: 7 }, 'claude', undefined]])
  })

  it('throws before changing anything when a labeled Issue has a malformed title', async () => {
    seedCheckpoint(7)
    const started: unknown[] = []
    let rewritten = false
    const r = resolution(['vinaya/tranche:some-tranche-v1'], 'no shape here', started)
    r.switchDeps.rewritePauseAgent = () => {
      rewritten = true
      return true
    }
    await expect(runTaskSwitch({ issue: 7, agent: 'claude' }, r)).rejects.toThrow('nothing was changed')
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)
    expect(rewritten).toBe(false)
    expect(started).toEqual([])
  })

  it('refuses an address no run accepts before stopping a driver, moving a file or rewriting a pause', async () => {
    seedCheckpoint(7)
    const stopped: number[] = []
    let rewritten = false
    const result = await switchTask(
      { task: 7, address: { tranche: '', n: 4 }, agent: 'claude' },
      deps({
        liveDriverPid: () => 4242,
        holdsPause: () => true,
        stopDriver: (pid) => stopped.push(pid),
        rewritePauseAgent: () => {
          rewritten = true
          return true
        }
      })
    )
    expect(result.kind).toBe('refused')
    expect(stopped).toEqual([])
    expect(rewritten).toBe(false)
    expect(lines).toEqual([])
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)
  })

  it('reports the checkpoint folder and the start command when the background start fails after the move', async () => {
    seedCheckpoint(7)
    const result = await switchTask(
      { task: 7, address: tranche, agent: 'claude' },
      deps({
        ...ended,
        startBackground: async () => {
          throw new Error('spawn failed')
        }
      })
    )
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('spawn failed')
    expect(result.message).toContain(join(runDir(7), 'switched-2026-10-27T03-04-05.678Z'))
    expect(result.message).toContain('vinaya task run some-tranche-v1 4 --agent claude --background')
  })
})

describe('the task switch command line', () => {
  it('parses the agent, model and issue flags and collects any other token as unknown', () => {
    expect(parseSwitchFlags(['--issue', '5', '--agent', 'claude', '--model', 'opus'])).toEqual({
      issue: '5',
      agent: 'claude',
      model: 'opus',
      unknown: []
    })
    expect(parseSwitchFlags(['--agent', 'codex', '--background']).unknown).toEqual(['--background'])
  })

  const usage = (args: string[]) =>
    spawnSyncBudgeted(
      'bun',
      [join(import.meta.dir, '../../../../../apps/cli/src/index.ts'), 'task', 'switch', ...args],
      {
        encoding: 'utf8',
        env: { ...stripVinayaEnv(), VINAYA_RUNTIME_DIR: root }
      }
    )

  it('exits 2 and names --agent when the agent is missing', () => {
    const run = usage(['--issue', '1'])
    expect(run.status).toBe(2)
    expect(run.stderr).toContain('--agent')
  })

  it('exits 2 for an unknown flag, a mixed address and a non-numeric task', () => {
    expect(usage(['--issue', '1', '--agent', 'claude', '--rollback']).status).toBe(2)
    expect(usage(['tranche', '1', '--issue', '1', '--agent', 'claude']).status).toBe(2)
    expect(usage(['--issue', 'x', '--agent', 'claude']).status).toBe(2)
  })
})

describe('readCheckpointRecordFromFile', () => {
  it('reads the agent and model of the newest checkpoint', async () => {
    mkdirSync(root, { recursive: true })
    const file = join(root, 'checkpoints.sqlite')
    const db = new DatabaseSync(file)
    db.exec('CREATE TABLE checkpoints (thread_id TEXT, checkpoint_ns TEXT, checkpoint_id TEXT, model TEXT, agent TEXT)')
    db.exec("INSERT INTO checkpoints VALUES ('t', '', '1', 'old-model', 'claude')")
    db.exec("INSERT INTO checkpoints VALUES ('t', '', '2', 'gpt-5.5', 'codex')")
    db.close()
    expect(await readCheckpointRecordFromFile(file)).toEqual({ agent: 'codex', model: 'gpt-5.5' })
  })

  it('reads null from a file that is not a checkpoint database', async () => {
    const file = join(root, 'not-a-db.sqlite')
    writeFileSync(file, 'plain text')
    expect(await readCheckpointRecordFromFile(file)).toBeNull()
  })
})

const database = () => join(runDir(7), 'checkpoints.sqlite')
const beside = () => CHECKPOINT_FILES.slice(1).filter((name) => existsSync(join(runDir(7), name)))

/** The product's saver on task 7's file, with one checkpoint written by the agent and model. */
async function writingSaver(agent: string, model: string): Promise<SqliteCheckpointer> {
  const saver = new SqliteCheckpointer({ path: database(), revision: 'abc', agent, model })
  const metadata = { source: 'input' as const, step: -1, writes: null, parents: {} }
  await saver.put({ configurable: { thread_id: 't' } }, emptyCheckpoint(), metadata)
  return saver
}

describe('a saved state left in write-ahead mode', () => {
  /** The writer closes while a second saver that only read holds the file; that one closes last. */
  async function leftInWriteAhead(agent: string, model: string): Promise<void> {
    const writer = await writingSaver(agent, model)
    const onlyReader = new SqliteCheckpointer({ path: database(), revision: 'abc' })
    expect(onlyReader.latestAgent('t')).toBe(agent)
    writer.close()
    onlyReader.close()
    // Bytes 18 and 19 of the header are 2 for a file in write-ahead mode.
    expect([...readFileSync(database()).subarray(18, 20)]).toEqual([2, 2])
    expect(beside()).toEqual([])
  }

  for (const [from, to] of [
    ['codex', 'claude'],
    ['claude', 'codex']
  ] as const) {
    it(`reads the agent and model of a ${from} state, changing no byte and leaving nothing beside it`, async () => {
      await leftInWriteAhead(from, 'old-model')
      const before = readFileSync(database())
      expect(await readCheckpointRecordFromFile(database())).toEqual({ agent: from, model: 'old-model' })
      expect(readFileSync(database()).equals(before)).toBe(true)
      expect(beside()).toEqual([])
    })

    it(`keeps a ${from} state in place through a whole switch, naming ${from} in the driver log`, async () => {
      await leftInWriteAhead(from, 'old-model')
      const result = await switchTask({ task: 7, agent: to }, wired())
      expect(result.kind).toBe('switched')
      if (result.kind !== 'switched') return
      expect(result.folder).toBeNull()
      expect(existsSync(database())).toBe(true)
      expect(readFileSync(loopLogPathFor(null, 7, root), 'utf8')).toContain(`from ${from} (old-model) to ${to}`)
    })

    it(`reads a ${from} state with a log beside it, as a killed run leaves, changing neither`, async () => {
      const writer = await writingSaver(from, 'old-model')
      // The files as they are while the run is writing are what a killed run leaves behind.
      const left = CHECKPOINT_FILES.map((name) => [name, readFileSync(join(runDir(7), name))] as const)
      writer.close()
      for (const [name, bytes] of left) writeFileSync(join(runDir(7), name), bytes)
      const state = () => [database(), `${database()}-wal`].map((file) => readFileSync(file).toString('base64'))
      const before = state()
      expect(before[1]).not.toBe('')
      expect(await readCheckpointRecordFromFile(database())).toEqual({ agent: from, model: 'old-model' })
      expect(state()).toEqual(before)
    })
  }
})

describe('a saved state that cannot be read', () => {
  it('sets a text file aside, and the log line and the answer say it could not be read', async () => {
    mkdirSync(runDir(7), { recursive: true })
    writeFileSync(database(), 'plain text')
    const result = await switchTask({ task: 7, agent: 'claude' }, wired())
    expect(result.kind).toBe('switched')
    if (result.kind !== 'switched') return
    expect(readFileSync(join(result.folder as string, 'checkpoints.sqlite'), 'utf8')).toBe('plain text')
    const log = readFileSync(loopLogPathFor(null, 7, root), 'utf8')
    expect(log).toContain('from a saved state that could not be read to claude')
    expect(log).not.toContain('unrecorded')
    expect(log).not.toContain('from vendor default')
    expect(result.message).toContain('saved state could not be read')
    expect(result.message).not.toContain('unrecorded')
  })

  for (const [name, schema] of [
    ['with no agent column', 'model TEXT'],
    ['with an empty agent', 'model TEXT, agent TEXT']
  ] as const) {
    it(`sets a state ${name} aside and calls its agent unrecorded`, async () => {
      mkdirSync(runDir(7), { recursive: true })
      const db = new DatabaseSync(database())
      db.exec(`CREATE TABLE checkpoints (thread_id TEXT, checkpoint_ns TEXT, checkpoint_id TEXT, ${schema})`)
      db.exec("INSERT INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id) VALUES ('t', '', '1')")
      db.close()
      const result = await switchTask(
        { task: 7, agent: 'claude' },
        deps({
          readCheckpointRecord: readCheckpointRecordFromFile
        })
      )
      expect(result.kind).toBe('switched')
      if (result.kind !== 'switched') return
      expect(result.folder).not.toBeNull()
      expect(lines[0]).toContain('from unrecorded (vendor default) to claude')
      expect(result.message).not.toContain('could not be read')
    })
  }

  it('creates no file at a path where none is', async () => {
    const file = join(root, 'absent.sqlite')
    expect(await readCheckpointRecordFromFile(file)).toBeNull()
    expect(readdirSync(root)).toEqual([])
  })
})

describe('realHasPublishedWork', () => {
  const base = { developerBranchFor: (n: number) => `task/issue-${n}` }
  it('is true with an open pull request, or with commits beyond main, and false with neither', async () => {
    expect(
      await realHasPublishedWork(3, { ...base, findOpenPrForBranch: () => ({}), commitsBeyondMain: () => 0 })
    ).toBe(true)
    expect(
      await realHasPublishedWork(3, { ...base, findOpenPrForBranch: () => null, commitsBeyondMain: () => 2 })
    ).toBe(true)
    expect(
      await realHasPublishedWork(3, { ...base, findOpenPrForBranch: () => null, commitsBeyondMain: () => 0 })
    ).toBe(false)
  })
})

describe('a switch on a paused computer', () => {
  it('a paused computer refuses the switch: no waiting run is stopped, no checkpoint moved; after the lift it goes through', async () => {
    seedCheckpoint(7)
    let pause: ReturnType<NonNullable<SwitchTaskDeps['hostPause']>> = {
      kind: 'paused' as const,
      pausedBy: 'ada',
      pausedAt: '2026-12-20T10:00:00.000Z',
      reason: 'disk is full'
    }
    let alive = true
    const stopped: number[] = []
    const started: string[] = []
    const wired = deps({
      ...ended,
      hostPause: () => pause,
      liveDriverPid: () => (alive ? 4242 : null),
      holdsPause: () => true,
      stopDriver: (pid) => {
        stopped.push(pid)
        alive = false
      },
      rewritePauseAgent: () => {
        throw new Error('pause rewritten')
      },
      startBackground: async () => {
        started.push('start')
        return 'acknowledged'
      }
    })
    const refused = await switchTask({ task: 7, agent: 'claude' }, wired)
    expect(refused.kind).toBe('refused')
    for (const part of [
      'this computer is paused',
      'by ada',
      '2026-12-20T10:00:00.000Z',
      'disk is full',
      'vinaya pause --lift'
    ]) {
      expect(refused.message).toContain(part)
    }
    expect({ stopped, started, lines }).toEqual({ stopped: [], started: [], lines: [] })
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)

    pause = null
    const switched = await switchTask({ task: 7, agent: 'claude' }, { ...wired, rewritePauseAgent: () => false })
    expect(switched.kind).toBe('switched')
    expect(stopped).toEqual([4242])
    expect(started).toEqual(['start'])
  })
})

describe('a switch of a labelled task', () => {
  it('hold label: no waiting run is stopped and no checkpoint moved; without the label it goes through', async () => {
    seedCheckpoint(7)
    let hold: ReturnType<NonNullable<SwitchTaskDeps['taskHold']>> = {
      kind: 'held',
      setBy: 'ada',
      setAt: '2026-12-20T10:00:00Z'
    }
    let alive = true
    const stopped: number[] = []
    const started: string[] = []
    const wired = deps({
      ...ended,
      taskHold: () => hold,
      liveDriverPid: () => (alive ? 4242 : null),
      holdsPause: () => true,
      stopDriver: (pid) => {
        stopped.push(pid)
        alive = false
      },
      rewritePauseAgent: () => false,
      startBackground: async () => {
        started.push('start')
        return 'acknowledged'
      }
    })
    for (const read of [hold, { kind: 'unreadable', detail: 'offline' } as const]) {
      hold = read
      const refused = await switchTask({ task: 7, agent: 'claude' }, wired)
      expect(refused.kind).toBe('refused')
      expect(refused.message).toContain('vinaya/blocked')
    }
    expect({ stopped, started, lines }).toEqual({ stopped: [], started: [], lines: [] })
    for (const name of CHECKPOINT_FILES) expect(existsSync(join(runDir(7), name))).toBe(true)

    hold = null
    expect((await switchTask({ task: 7, agent: 'claude' }, wired)).kind).toBe('switched')
    expect(started).toEqual(['start'])
  })
})
