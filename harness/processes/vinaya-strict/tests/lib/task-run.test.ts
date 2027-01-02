/**
 * `runTask`'s Sizing verification story is composition, not re-derivation:
 * `prepareTask` and the Engine runner are each already covered by their own
 * suites (`dispatch-task.test.ts`, `task-run-engine.test.ts`) —
 * this file never re-proves either one's internals. It proves the ONE thing
 * `runTask` itself owns: it calls `prepareTask` then starts the Engine, exactly
 * once each on the fresh-task path, in that order, with the right arguments,
 * and it implements the three O3 refusals — using the exact same
 * fully-injected-deps discipline `dispatch-task.test.ts` already established
 * for this exact composition shape (`dispatchTask` faking
 * `assembleAndRenderBrief`/`postMarkedComment`/`resolveDispatchRole` rather
 * than hitting a real forge).
 *
 * A genuine end-to-end CLI-subprocess proof (a fake-`claude`/fake-`gh`
 * fixture) is not reachable for the fresh-task path here: `prepareTask`
 * always renders first (its own doc comment), and that render
 * (`assembleAndRenderBrief` -> `createForgeSource`/`fetchOpenIssuesByLabel`)
 * goes straight to `@octokit/graphql` over HTTP, never through a stubbable
 * `gh` binary — the same reason `apps/cli/tests/commands/brief-render.test.ts`
 * and `harness/processes/vinaya-strict/checks/branch-topology.test.ts` document for declining
 * to build a live-network/GraphQL-mock fixture themselves. See this task's
 * PR Decisions section.
 */

import { describe, expect, it, spyOn } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  type EngineRunnerDeps,
  removedRunnerRefusalReason,
  taskRunnerRecordPath
} from '../../loops/dev-review/run-control/task-run-engine.js'
import type { ResolutionRecord } from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  describeModelResolution,
  isAlreadyDispatchedError,
  resolveIssueForRunTask,
  RunTaskError,
  runTask,
  type RunTaskDeps,
  type WidenSurfaceDeps,
  type WidenSurfaceFacts,
  widenSurfaceCommandFor,
  widenSurfaceContinuationFor,
  widenSurfaceEvidenceOf,
  widenSurfaceRequestOf
} from '../../loops/dev-review/run-control/task-run.js'
import { recordStart, startRefusalKind } from '../../loops/dev-review/run-control/start-refusal.js'
import { readPauseState, writePauseState, type PauseState } from '../../loops/dev-review/driver/pause-resume.js'
import type { TurnResultRecord } from '../../loops/dev-review/driver/turn-result.js'
import {
  createDispatchTrackerDeps,
  createDispatchTrackerOps,
  DispatchTaskError,
  prepareTask,
  type PrepareTaskDeps
} from '../../tools/task-contract/dispatch-task.js'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'

function neverCalled(name: string) {
  return (...args: unknown[]) => {
    throw new Error(`${name} should not have been called (args: ${JSON.stringify(args)})`)
  }
}

/** What the Engine was started with, read back off the argv `runTask` spawned. */
type EngineStart = { task: number; agent: string; model?: string; effort?: string; flow?: string }

/**
 * An Engine stand-in: answers its own lookups, reads each start's argv back into an `EngineStart` and hands it to
 * `onStart`, whose number is the run's exit code.
 */
function engineStart(onStart: (start: EngineStart) => number | Promise<number> = () => 0): EngineRunnerDeps {
  return {
    scriptPath: () => '/engine/run-engine.ts',
    exists: () => true,
    findBun: () => '/usr/local/bin/bun',
    spawn: async (argv) => {
      const flag = (name: string) => {
        const at = argv.indexOf(name)
        return at === -1 ? undefined : argv[at + 1]
      }
      const start: EngineStart = { task: Number(flag('--task')), agent: flag('--agent') as string }
      for (const [key, name] of [
        ['model', '--model'],
        ['effort', '--effort'],
        ['flow', '--flow']
      ] as const) {
        const value = flag(name)
        if (value !== undefined) start[key] = value
      }
      return onStart(start)
    }
  }
}

function deps(overrides: Partial<RunTaskDeps> = {}): RunTaskDeps {
  return {
    prepareTask: neverCalled('prepareTask') as unknown as RunTaskDeps['prepareTask'],
    prepareIssueTask: neverCalled('prepareIssueTask') as unknown as RunTaskDeps['prepareIssueTask'],
    assembleAndRenderBrief: neverCalled('assembleAndRenderBrief') as unknown as RunTaskDeps['assembleAndRenderBrief'],
    assembleAndRenderBriefForIssue: neverCalled(
      'assembleAndRenderBriefForIssue'
    ) as unknown as RunTaskDeps['assembleAndRenderBriefForIssue'],
    developerBranchFor: neverCalled('developerBranchFor') as unknown as RunTaskDeps['developerBranchFor'],
    findOpenPrForBranch: neverCalled('findOpenPrForBranch') as unknown as RunTaskDeps['findOpenPrForBranch'],
    // O5: defaults to `true` — every EXISTING open-PR-refuses
    // test in this file models a driver genuinely still running, the one
    // case that must still refuse. The dead-lock takeover tests below
    // override this to `false` explicitly.
    isDriverAlive: () => true,
    // Defaults to `false`: every test in this file models a task that was
    // never paused unless it says otherwise.
    hasPauseState: () => false,
    // Not `neverCalled`: `runTask` always calls this right after the Issue
    // is resolved (O1) — every existing test in this file exercises a
    // vendor/task pair with no rationale to read, so `undefined` (vendor
    // default, no explicit model) is the correct default for all of them;
    // the dedicated model-resolution tests below override it.
    resolveModelForDispatch: () => undefined,
    // An Engine that must not start unless a test says so.
    engine: engineStart(() => {
      throw new Error('the Engine should not have been started')
    }),
    // No runner record unless a test says so: an Engine task.
    removedRunnerRefusalReason: () => null,
    // Not `neverCalled`: `runTask` calls this on every run that passes the
    // live-driver refusal; the refusal tests below override it to prove a
    // refused run never touches the Issue.
    assignIssue: () => {},
    // The Engine, whatever runner the repository's own config names.
    runnerConfig: () => ({}),
    ...overrides
  }
}

describe('isAlreadyDispatchedError', () => {
  it('is true only for prepareTask\'s specific "already dispatched" DispatchTaskError', () => {
    expect(
      isAlreadyDispatchedError(new DispatchTaskError('Task 5 in tranche `x` is already dispatched — see url'))
    ).toBe(true)
  })

  it('is false for a render-refusal DispatchTaskError', () => {
    expect(
      isAlreadyDispatchedError(new DispatchTaskError('cannot dispatch — brief_render refused:\n  - missing'))
    ).toBe(false)
  })

  it('is false for a plain Error, or a non-Error value', () => {
    expect(isAlreadyDispatchedError(new Error('is already dispatched'))).toBe(false)
    expect(isAlreadyDispatchedError('is already dispatched')).toBe(false)
    expect(isAlreadyDispatchedError(null)).toBe(false)
  })
})

describe('runTask — a new run needs a current review record; a run already started continues', () => {
  const BRIEF = { ok: true as const, brief: 'brief text', issue: 480 }
  const frozen = { body: 'x', url: 'https://github.com/x/y/issues/480#issuecomment-1', author: 'p', version: 1 }
  /** The real `prepareTask`, with its forge reads and writes replaced. */
  const realPrepare =
    (over: Partial<PrepareTaskDeps>): RunTaskDeps['prepareTask'] =>
    (input) =>
      prepareTask(input, {
        assembleAndRenderBrief: async () => BRIEF,
        findExistingFrozenBrief: () => null,
        postMarkedComment: () => 'https://github.com/x/y/issues/480#issuecomment-2',
        resolveDispatchAuthorization: () => ({ authorized: true, login: 'p' }),
        runIssueWriteGate: async () => {},
        widenSurface: async () => {},
        readReviewRecord: () => ({ state: 'current' }),
        ...over
      })

  it('starts no agent for a task without a current record, and names the planner tools', async () => {
    let posted = false
    const err = await runTask(
      { tranche: 't', n: 1, agent: 'claude' },
      deps({
        prepareTask: realPrepare({
          readReviewRecord: () => ({ state: 'missing' }),
          postMarkedComment: () => {
            posted = true
            return 'u'
          }
        })
      })
    ).catch((e: Error) => e)
    expect(err).toBeInstanceOf(DispatchTaskError)
    const message = (err as Error).message
    for (const tool of ['plan_draft_from_issues', 'plan_review_start', 'plan_approve', 'plan_publish']) {
      expect(message).toContain(tool)
    }
    expect(posted).toBe(false)
  })

  it('continues a task whose frozen brief already exists, without reading the record', async () => {
    const calls: string[] = []
    const result = await runTask(
      { tranche: 't', n: 1, agent: 'claude' },
      deps({
        prepareTask: realPrepare({
          findExistingFrozenBrief: () => frozen,
          readReviewRecord: () => {
            throw new Error('the record must not be read for a continuing run')
          }
        }),
        assembleAndRenderBrief: async () => BRIEF,
        developerBranchFor: () => 'task/t/1',
        findOpenPrForBranch: () => null,
        engine: engineStart(async () => {
          calls.push('engine')
          return 0
        })
      })
    )
    expect(calls).toEqual(['engine'])
    expect(result.branch).toBe('task/t/1')
  })
})

describe('runTask — O1: fresh task, one developer started', () => {
  it('calls prepareTask, then developerBranchFor/findOpenPrForBranch off the resolved Issue, then the Engine exactly once with { task: issue, agent }', async () => {
    const calls: string[] = []
    const result = await runTask(
      { tranche: 'task-run-v1', n: 2, agent: 'claude' },
      deps({
        prepareTask: async (input) => {
          calls.push('prepareTask')
          expect(input).toEqual({ tranche: 'task-run-v1', n: 2 })
          return {
            issue: 480,
            brief: 'brief text',
            commentUrl: 'https://github.com/x/y/issues/480#issuecomment-1',
            version: 1
          }
        },
        developerBranchFor: (issueNumber) => {
          calls.push('developerBranchFor')
          expect(issueNumber).toBe(480)
          return 'task/task-run-v1/2'
        },
        findOpenPrForBranch: (branch) => {
          calls.push('findOpenPrForBranch')
          expect(branch).toBe('task/task-run-v1/2')
          return null
        },
        assignIssue: (issueNumber) => {
          calls.push('assignIssue')
          expect(issueNumber).toBe(480)
        },
        engine: engineStart(async (input) => {
          calls.push('engine')
          expect(input).toEqual({ task: 480, agent: 'claude', effort: 'medium' })
          return 0
        })
      })
    )

    expect(calls).toEqual(['prepareTask', 'developerBranchFor', 'findOpenPrForBranch', 'assignIssue', 'engine'])
    expect(result).toEqual({
      exitCode: 0,
      task: 480,
      branch: 'task/task-run-v1/2',
      prUrl: null,
      prNumber: null,
      finalDecision: null
    })
  })

  it('never passes --agent-shaped data into prepareTask (Traps to avoid) — prepareTask only ever sees { tranche, n }', async () => {
    let sawInput: unknown
    await runTask(
      { tranche: 't', n: 1, agent: 'codex' },
      deps({
        prepareTask: async (input) => {
          sawInput = input
          return { issue: 1, brief: '', commentUrl: '', version: 1 }
        },
        developerBranchFor: () => 'task/t/1',
        findOpenPrForBranch: () => null,
        engine: engineStart()
      })
    )
    expect(Object.keys(sawInput as object).sort()).toEqual(['n', 'tranche'])
  })

  it("returns the Engine run's own exit code unchanged", async () => {
    const result = await runTask(
      { tranche: 't', n: 1, agent: 'codex' },
      deps({
        prepareTask: async () => ({ issue: 1, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/t/1',
        findOpenPrForBranch: () => null,
        engine: engineStart(() => 17)
      })
    )
    expect(result).toMatchObject({ exitCode: 17, task: 1, branch: 'task/t/1' })
  })
})

describe('runTask — the Engine is the only runner', () => {
  const prepared = {
    prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
    developerBranchFor: () => 'task/t/1',
    findOpenPrForBranch: () => null
  }

  it('refuses `--runner standalone` before the Issue is resolved, assigned or anything recorded', async () => {
    const calls: string[] = []
    const err = await runTask(
      { tranche: 't', n: 1, agent: 'claude', runner: 'standalone' },
      deps({
        prepareTask: async () => {
          calls.push('prepareTask')
          return { issue: 480, brief: '', commentUrl: '', version: 1 }
        },
        assignIssue: () => void calls.push('assignIssue'),
        recordRunner: () => void calls.push('recordRunner')
      })
    ).catch((e: Error) => e)
    expect((err as Error).message).toContain('standalone runner was removed')
    expect((err as Error).message).toContain('runs on the Engine')
    expect(calls).toEqual([])
  })

  it('refuses a `runner` setting naming the removed runner the same way', async () => {
    const calls: string[] = []
    await expect(
      runTask(
        { tranche: 't', n: 1, agent: 'claude' },
        deps({
          runnerConfig: () => ({ runner: 'standalone' }) as never,
          prepareTask: async () => {
            calls.push('prepareTask')
            return { issue: 480, brief: '', commentUrl: '', version: 1 }
          }
        })
      )
    ).rejects.toThrow('standalone runner was removed')
    expect(calls).toEqual([])
  })

  it('refuses a task whose record names the removed runner, naming it, before the Issue is assigned', async () => {
    const calls: string[] = []
    const err = await runTask(
      { tranche: 't', n: 1, agent: 'claude' },
      deps({
        ...prepared,
        removedRunnerRefusalReason: (issue) => ({ code: 'recorded_on_removed_runner', task: issue }),
        assignIssue: () => void calls.push('assignIssue'),
        recordRunner: () => void calls.push('recordRunner')
      })
    ).catch((e: Error) => e)
    expect((err as Error).message).toBe(
      "runTask: task 480's run was recorded on the standalone runner, which was removed, so its run cannot be continued."
    )
    expect(calls).toEqual([])
  })

  it('reads the record from disk by default, and leaves it as it is', async () => {
    const root = mkdtempSync(join(tmpdir(), 'task-run-removed-'))
    try {
      const path = taskRunnerRecordPath(480, root)
      mkdirSync(dirname(path), { recursive: true })
      const record = `${JSON.stringify({ schemaVersion: 1, runner: 'standalone', recordedAt: '2026-01-01T00:00:00.000Z' })}\n`
      writeFileSync(path, record)
      await expect(
        runTask(
          { tranche: 't', n: 1, agent: 'claude' },
          deps({ ...prepared, removedRunnerRefusalReason: (issue) => removedRunnerRefusalReason(issue, root) })
        )
      ).rejects.toThrow('cannot be continued')
      expect(readFileSync(path, 'utf8')).toBe(record)
      // A task with no record is an Engine task.
      expect(removedRunnerRefusalReason(481, root)).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses an Engine that cannot start naming the cause and what to install, offering no other runner', async () => {
    const calls: string[] = []
    const err = await runTask(
      { tranche: 't', n: 1, agent: 'claude' },
      deps({
        ...prepared,
        assignIssue: () => void calls.push('assignIssue'),
        engine: { ...engineStart(), findBun: () => null }
      })
    ).catch((e: Error) => e)
    expect((err as Error).message).toContain('Bun is not on the PATH')
    expect((err as Error).message).toContain('install Bun')
    expect((err as Error).message).not.toContain('--runner')
    expect(calls).toEqual([])
  })
})

describe('runTask — O1 (issue-661): model resolution reaches the Engine', () => {
  it("an explicit --model wins outright — passed straight through as the resolver's explicitModel argument", async () => {
    let sawExplicit: string | undefined
    let sawEngineStart: unknown
    await runTask(
      { tranche: 't', n: 1, agent: 'claude', model: 'claude-opus-5' },
      deps({
        prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/t/1',
        findOpenPrForBranch: () => null,
        resolveModelForDispatch: (agent, issue, explicitModel) => {
          expect(agent).toBe('claude')
          expect(issue).toBe(480)
          sawExplicit = explicitModel
          return explicitModel
        },
        engine: engineStart(async (input) => {
          sawEngineStart = input
          return 0
        })
      })
    )
    expect(sawExplicit).toBe('claude-opus-5')
    expect(sawEngineStart).toEqual({ task: 480, agent: 'claude', model: 'claude-opus-5', effort: 'medium' })
  })

  it("no explicit model — the Issue's suggested-agent-class resolution (fake resolver) reaches the Engine", async () => {
    let sawEngineStart: unknown
    await runTask(
      { tranche: 't', n: 1, agent: 'claude' },
      deps({
        prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/t/1',
        findOpenPrForBranch: () => null,
        resolveModelForDispatch: (_agent, _issue, explicitModel) => {
          expect(explicitModel).toBeUndefined()
          return 'sonnet'
        },
        engine: engineStart(async (input) => {
          sawEngineStart = input
          return 0
        })
      })
    )
    expect(sawEngineStart).toEqual({ task: 480, agent: 'claude', model: 'sonnet', effort: 'medium' })
  })

  it('no explicit model and no class mapping — the Engine is called with no model field at all (vendor default)', async () => {
    let sawEngineStart: unknown
    await runTask(
      { tranche: 't', n: 1, agent: 'codex' },
      deps({
        prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/t/1',
        findOpenPrForBranch: () => null,
        resolveModelForDispatch: () => undefined,
        engine: engineStart(async (input) => {
          sawEngineStart = input
          return 0
        })
      })
    )
    expect(sawEngineStart).toEqual({ task: 480, agent: 'codex', effort: 'medium' })
    expect('model' in (sawEngineStart as object)).toBe(false)
  })
})

describe("describeModelResolution (issue-661, O1) — the driver's first log line, pure", () => {
  it('names each of the four sources', () => {
    expect(describeModelResolution('command-line', 'claude-opus-5')).toBe('model claude-opus-5 (explicit --model)')
    expect(describeModelResolution('model-line', 'claude-sonnet-5-6')).toBe(
      "model claude-sonnet-5-6 (the Issue's **Model:** line)"
    )
    expect(describeModelResolution('agent-class', 'sonnet')).toBe("model sonnet (Issue's suggested agent-class)")
    expect(describeModelResolution('agent-default', undefined)).toBe(
      "vendor default model (the agent's own default: no --model, Model line or agent-class mapping applies)"
    )
  })
})

describe("runTask — the Issue's model line, through the real resolver", () => {
  const issueBody = (...header: string[]) => [...header, '', '**Suggested agent-class** — high — hard.'].join('\n')

  async function start(body: string, input: { agent: 'claude' | 'codex'; model?: string }) {
    const tracker = createMemoryTracker({ user: 'a-principal' })
    await tracker.createTask({ title: 'task', body, labels: ['planned'] })
    const ops = createDispatchTrackerOps(
      async () => tracker,
      (issue) => `memory-${issue}`
    )
    const seen: { engine?: unknown; assigned: boolean; lines: string[] } = { assigned: false, lines: [] }
    const log = spyOn(console, 'error').mockImplementation((line: unknown) => {
      seen.lines.push(String(line))
    })
    try {
      await runTask(
        { tranche: 't', n: 1, ...input },
        deps({
          prepareTask: async () => ({ issue: 1, brief: '', commentUrl: '', version: 1 }),
          developerBranchFor: () => 'task/t/1',
          findOpenPrForBranch: () => null,
          resolveModelForDispatch: createDispatchTrackerDeps(ops).resolveModelForDispatch,
          assignIssue: () => {
            seen.assigned = true
          },
          engine: engineStart(async (engineInput) => {
            seen.engine = engineInput
            return 0
          })
        })
      )
      return { ...seen, error: undefined }
    } catch (error) {
      return { ...seen, error }
    } finally {
      log.mockRestore()
    }
  }

  const NAMED = issueBody('**Agent:** claude', '**Model:** claude-sonnet-5-6')

  it('hands the Engine exactly the model the Issue names, and says so first', async () => {
    const run = await start(NAMED, { agent: 'claude' })
    expect(run.engine).toEqual({ task: 1, agent: 'claude', model: 'claude-sonnet-5-6', effort: 'medium' })
    expect(run.lines[0]).toBe(
      "vinaya task run: task 1 in tranche `t` — model claude-sonnet-5-6 (the Issue's **Model:** line)"
    )
  })

  it.each([
    [NAMED, { agent: 'claude', model: 'fable' }, 'model fable (explicit --model)'],
    [issueBody(), { agent: 'claude' }, "model opus (Issue's suggested agent-class)"],
    [NAMED, { agent: 'codex' }, 'vendor default model']
  ] as const)('names the source of the model on the first line (case %#)', async (body, input, expected) => {
    expect((await start(body, input)).lines[0]).toContain(`— ${expected}`)
  })

  it('stops a refused model line before the Issue is assigned or the Engine starts', async () => {
    const run = await start(issueBody('**Agent:** claude', '**Model:** --dangerous'), { agent: 'claude' })
    expect(String(run.error)).toContain('("--dangerous") names a model that is not a plain model name')
    expect(startRefusalKind(run.error)).toBe('task_not_ready')
    expect(run.engine).toBeUndefined()
    expect(run.assigned).toBe(false)
  })
})

// The identical
// composition story, off `{ issue }` instead of `{ tranche, n }` — a
// backlog Issue with no tranche runs through `prepareIssueTask`/
// `assembleAndRenderBriefForIssue` rather than `prepareTask`/
// `assembleAndRenderBrief`, never both, and every other step (branch
// derivation, the open-PR guard, the one `the Engine` call) is
// unchanged code shared with the tranche path already proven above.
describe('runTask — O1 (task-run-v1 21, #541): a backlog Issue runs the identical unattended path off --issue', () => {
  it('calls prepareIssueTask (never prepareTask), then developerBranchFor/findOpenPrForBranch off the resolved Issue, then the Engine exactly once', async () => {
    const calls: string[] = []
    const result = await runTask(
      { issue: 541, agent: 'claude' },
      deps({
        prepareIssueTask: async (input) => {
          calls.push('prepareIssueTask')
          expect(input).toEqual({ issue: 541 })
          return {
            issue: 541,
            brief: 'brief text',
            commentUrl: 'https://github.com/x/y/issues/541#issuecomment-1',
            version: 1
          }
        },
        developerBranchFor: (issueNumber) => {
          calls.push('developerBranchFor')
          expect(issueNumber).toBe(541)
          return 'task/issue-541'
        },
        findOpenPrForBranch: (branch) => {
          calls.push('findOpenPrForBranch')
          expect(branch).toBe('task/issue-541')
          return null
        },
        engine: engineStart(async (input) => {
          calls.push('engine')
          expect(input).toEqual({ task: 541, agent: 'claude', effort: 'medium' })
          return 0
        })
      })
    )

    expect(calls).toEqual(['prepareIssueTask', 'developerBranchFor', 'findOpenPrForBranch', 'engine'])
    expect(result).toMatchObject({ exitCode: 0, task: 541, branch: 'task/issue-541' })
  })

  it('on an "already dispatched" refusal, re-resolves the Issue via assembleAndRenderBriefForIssue (read-only) and still calls the Engine once', async () => {
    const calls: string[] = []
    const result = await runTask(
      { issue: 541, agent: 'claude' },
      deps({
        prepareIssueTask: async () => {
          calls.push('prepareIssueTask')
          throw new DispatchTaskError('Issue #541 is already dispatched — see some-url')
        },
        assembleAndRenderBriefForIssue: async (issueNumber) => {
          calls.push('assembleAndRenderBriefForIssue')
          expect(issueNumber).toBe(541)
          return { ok: true, brief: 'irrelevant', issue: 541 }
        },
        developerBranchFor: () => 'task/issue-541',
        findOpenPrForBranch: () => null,
        engine: engineStart(async (input) => {
          calls.push('engine')
          expect(input).toEqual({ task: 541, agent: 'claude', effort: 'medium' })
          return 0
        })
      })
    )

    expect(calls).toEqual(['prepareIssueTask', 'assembleAndRenderBriefForIssue', 'engine'])
    expect(result).toMatchObject({ exitCode: 0, task: 541, branch: 'task/issue-541' })
  })

  it('an open developer pull request refuses a second start on the --issue path too, never calling the Engine', async () => {
    let loopCalled = false
    await expect(
      runTask(
        { issue: 541, agent: 'claude' },
        deps({
          prepareIssueTask: async () => ({ issue: 541, brief: '', commentUrl: '', version: 1 }),
          developerBranchFor: () => 'task/issue-541',
          findOpenPrForBranch: (branch) => {
            expect(branch).toBe('task/issue-541')
            return { number: 601, branch }
          },
          engine: engineStart(async () => {
            loopCalled = true
            return 0
          })
        })
      )
    ).rejects.toThrow(RunTaskError)
    expect(loopCalled).toBe(false)
  })

  it('propagates a refused preparation unchanged, calling neither assembleAndRenderBriefForIssue nor the Engine', async () => {
    await expect(
      runTask(
        { issue: 541, agent: 'claude' },
        deps({
          prepareIssueTask: async () => {
            throw new DispatchTaskError('cannot dispatch — brief_render refused:\n  - missing ## Objectives')
          }
        })
      )
    ).rejects.toThrow(/brief_render refused/)
  })
})

describe('runTask — O3: already-frozen brief is reused, not re-posted', () => {
  it('on an "already dispatched" refusal, re-resolves the Issue via assembleAndRenderBrief (read-only) and still calls the Engine once — never re-posting', async () => {
    const calls: string[] = []
    const result = await runTask(
      { tranche: 'task-run-v1', n: 2, agent: 'claude' },
      deps({
        prepareTask: async () => {
          calls.push('prepareTask')
          throw new DispatchTaskError('Task 2 in tranche `task-run-v1` is already dispatched — see some-url')
        },
        assembleAndRenderBrief: async (tranche, taskId) => {
          calls.push('assembleAndRenderBrief')
          expect(tranche).toBe('task-run-v1')
          expect(taskId).toBe('2')
          return { ok: true, brief: 'irrelevant', issue: 480 }
        },
        developerBranchFor: (issueNumber) => {
          expect(issueNumber).toBe(480)
          return 'task/task-run-v1/2'
        },
        findOpenPrForBranch: () => null,
        engine: engineStart(async (input) => {
          calls.push('engine')
          expect(input).toEqual({ task: 480, agent: 'claude', effort: 'medium' })
          return 0
        })
      })
    )

    expect(calls).toEqual(['prepareTask', 'assembleAndRenderBrief', 'engine'])
    expect(result).toMatchObject({ exitCode: 0, branch: 'task/task-run-v1/2' })
  })

  it('fails clearly (never starts the loop) when the already-dispatched re-resolution itself cannot derive the Issue', async () => {
    let loopCalled = false
    await expect(
      runTask(
        { tranche: 't', n: 3, agent: 'claude' },
        deps({
          prepareTask: async () => {
            throw new DispatchTaskError('Task 3 in tranche `t` is already dispatched — see some-url')
          },
          assembleAndRenderBrief: async () => ({ ok: false, missing: ['could not resolve owner/repo'] }),
          engine: engineStart(async () => {
            loopCalled = true
            return 0
          })
        })
      )
    ).rejects.toThrow(/already dispatched, but re-resolving its Issue number failed/)
    expect(loopCalled).toBe(false)
  })
})

describe('runTask — O3: a refused preparation refuses before any agent starts', () => {
  it('propagates a render-refusal DispatchTaskError unchanged, calling neither assembleAndRenderBrief nor the Engine', async () => {
    await expect(
      runTask(
        { tranche: 't', n: 9, agent: 'claude' },
        deps({
          prepareTask: async () => {
            throw new DispatchTaskError('cannot dispatch — brief_render refused:\n  - missing ## Objectives')
          },
          assignIssue: neverCalled('assignIssue')
        })
      )
    ).rejects.toThrow(/brief_render refused/)
  })

  it('propagates a non-DispatchTaskError from prepareTask unchanged too', async () => {
    await expect(
      runTask(
        { tranche: 't', n: 9, agent: 'claude' },
        deps({
          prepareTask: async () => {
            throw new Error('gh issue view failed')
          }
        })
      )
    ).rejects.toThrow('gh issue view failed')
  })
})

describe('runTask — O3: an open developer pull request refuses a second start', () => {
  it('refuses before calling the Engine when the derived developer branch already has an open PR', async () => {
    let loopCalled = false
    await expect(
      runTask(
        { tranche: 'task-run-v1', n: 2, agent: 'claude' },
        deps({
          prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
          developerBranchFor: () => 'task/task-run-v1/2',
          findOpenPrForBranch: (branch) => {
            expect(branch).toBe('task/task-run-v1/2')
            return { number: 501, branch }
          },
          assignIssue: neverCalled('assignIssue'),
          engine: engineStart(async () => {
            loopCalled = true
            return 0
          })
        })
      )
    ).rejects.toThrow(RunTaskError)
    expect(loopCalled).toBe(false)
  })

  it('the refusal names the branch and the open PR number, and points at the running driver rather than a `--resume` its lock would refuse', async () => {
    await expect(
      runTask(
        { tranche: 'task-run-v1', n: 2, agent: 'claude' },
        deps({
          prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
          developerBranchFor: () => 'task/task-run-v1/2',
          findOpenPrForBranch: () => ({ number: 501, branch: 'task/task-run-v1/2' })
        })
      )
    ).rejects.toThrow(/task\/task-run-v1\/2.*#501.*that driver continues the task by itself.*vinaya task status/s)
  })

  it('also applies on the already-frozen path — reusing the brief still refuses a second start when a PR is already open', async () => {
    let loopCalled = false
    await expect(
      runTask(
        { tranche: 'task-run-v1', n: 2, agent: 'claude' },
        deps({
          prepareTask: async () => {
            throw new DispatchTaskError('Task 2 in tranche `task-run-v1` is already dispatched — see some-url')
          },
          assembleAndRenderBrief: async () => ({ ok: true, brief: '', issue: 480 }),
          developerBranchFor: () => 'task/task-run-v1/2',
          findOpenPrForBranch: () => ({ number: 501, branch: 'task/task-run-v1/2' }),
          assignIssue: neverCalled('assignIssue'),
          engine: engineStart(async () => {
            loopCalled = true
            return 0
          })
        })
      )
    ).rejects.toThrow(RunTaskError)
    expect(loopCalled).toBe(false)
  })
})

describe('runTask — the Issue is assigned when the run starts', () => {
  it('assigns on the already-frozen path too, once, with the re-resolved Issue, before the loop starts', async () => {
    const calls: string[] = []
    await runTask(
      { tranche: 't', n: 2, agent: 'claude' },
      deps({
        prepareTask: async () => {
          throw new DispatchTaskError('Task 2 in tranche `t` is already dispatched — see some-url')
        },
        assembleAndRenderBrief: async () => ({ ok: true, brief: '', issue: 480 }),
        developerBranchFor: () => 'task/t/2',
        findOpenPrForBranch: () => null,
        assignIssue: (issueNumber) => {
          calls.push(`assignIssue:${issueNumber}`)
        },
        engine: engineStart(async () => {
          calls.push('engine')
          return 0
        })
      })
    )
    expect(calls).toEqual(['assignIssue:480', 'engine'])
  })

  it('assigns on a dead-lock takeover of an open pull request, before the loop resumes it', async () => {
    const calls: string[] = []
    await runTask(
      { issue: 480, agent: 'claude' },
      deps({
        prepareIssueTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/t/2',
        findOpenPrForBranch: () => ({ number: 501, branch: 'task/t/2' }),
        isDriverAlive: () => false,
        assignIssue: () => {
          calls.push('assignIssue')
        },
        engine: engineStart(async () => {
          calls.push('engine')
          return 0
        })
      })
    )
    expect(calls).toEqual(['assignIssue', 'engine'])
  })
})

describe('runTask — delayed model resolution and assignment finish before the loop starts', () => {
  const later = <T>(value: T, ms = 10) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))

  for (const agent of ['claude', 'codex'] as const) {
    it(`${agent}: awaits the model, then the assignment, then starts the loop with that model`, async () => {
      const calls: string[] = []
      let loopInput: unknown
      await runTask(
        { tranche: 't', n: 1, agent },
        deps({
          prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
          developerBranchFor: () => {
            calls.push('branch')
            return 'task/t/1'
          },
          findOpenPrForBranch: () => null,
          resolveModelForDispatch: async () => {
            calls.push('model:start')
            const model = await later('resolved-model')
            calls.push('model:done')
            return model
          },
          assignIssue: async () => {
            calls.push('assign:start')
            await later(undefined)
            calls.push('assign:done')
          },
          engine: engineStart(async (input) => {
            calls.push('loop')
            loopInput = input
            return 0
          })
        })
      )
      expect(calls).toEqual(['model:start', 'model:done', 'branch', 'assign:start', 'assign:done', 'loop'])
      expect(loopInput).toEqual({ task: 480, agent, model: 'resolved-model', effort: 'medium' })
    })

    it(`${agent}: a failed model resolution starts nothing, assigns nothing`, async () => {
      let started = false
      await expect(
        runTask(
          { tranche: 't', n: 1, agent },
          deps({
            prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
            developerBranchFor: () => 'task/t/1',
            findOpenPrForBranch: () => null,
            resolveModelForDispatch: async () => {
              throw new Error('tracker down')
            },
            assignIssue: async () => {
              started = true
            },
            engine: engineStart(async () => {
              started = true
              return 0
            })
          })
        )
      ).rejects.toThrow('tracker down')
      expect(started).toBe(false)
    })
  }
})

describe('runTask — O5: a dead driver lock is taken over, never refused', () => {
  it('a dead lock with an open PR and no pause state is taken over — the Engine runs, nothing thrown', async () => {
    let loopCalled = false
    const result = await runTask(
      { tranche: 'task-run-v1', n: 2, agent: 'claude' },
      deps({
        prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/task-run-v1/2',
        findOpenPrForBranch: () => ({ number: 501, branch: 'task/task-run-v1/2' }),
        // The refusal that today points at --resume is gone: an open PR
        // alone is no longer grounds to refuse when the lock naming it is
        // dead — `isDriverAlive` false is the ONLY fact that changes here
        // from the still-refuses fixtures above.
        isDriverAlive: () => false,
        engine: engineStart(async (input) => {
          loopCalled = true
          expect(input).toEqual({ task: 480, agent: 'claude', effort: 'medium' })
          return 0
        })
      })
    )
    expect(loopCalled).toBe(true)
    expect(result.exitCode).toBe(0)
  })

  it('the --issue path takes over a dead lock identically — never calling isDriverAlive before an open PR is even found', async () => {
    let isDriverAliveCalled = false
    let loopCalled = false
    const result = await runTask(
      { issue: 583, agent: 'claude' },
      deps({
        prepareIssueTask: async () => ({ issue: 583, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/issue-583',
        findOpenPrForBranch: () => ({ number: 701, branch: 'task/issue-583' }),
        isDriverAlive: (task) => {
          isDriverAliveCalled = true
          expect(task).toBe(583)
          return false
        },
        engine: engineStart(async () => {
          loopCalled = true
          return 0
        })
      })
    )
    expect(isDriverAliveCalled).toBe(true)
    expect(loopCalled).toBe(true)
    expect(result.exitCode).toBe(0)
  })

  it('no open PR at all never even asks isDriverAlive — the dead-lock check is only meaningful once a PR exists to take over', async () => {
    let isDriverAliveCalled = false
    const result = await runTask(
      { tranche: 'task-run-v1', n: 2, agent: 'claude' },
      deps({
        prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/task-run-v1/2',
        findOpenPrForBranch: () => null,
        isDriverAlive: () => {
          isDriverAliveCalled = true
          return true
        },
        engine: engineStart()
      })
    )
    expect(isDriverAliveCalled).toBe(false)
    expect(result.exitCode).toBe(0)
  })
})

describe('runTask — a paused task with an open pull request continues on the Engine', () => {
  it('starts the Engine on the task, which continues the pause itself, with the agent and model the run names', async () => {
    let started: EngineStart | undefined
    const result = await runTask(
      { tranche: 'task-run-v1', n: 2, agent: 'claude', model: 'opus' },
      deps({
        prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
        developerBranchFor: () => 'task/task-run-v1/2',
        findOpenPrForBranch: () => ({ number: 501, branch: 'task/task-run-v1/2' }),
        isDriverAlive: () => false,
        hasPauseState: () => true,
        resolveModelForDispatch: (_agent, _issue, explicitModel) => explicitModel,
        engine: engineStart(async (input) => {
          started = input
          return 0
        })
      })
    )
    expect(started).toEqual({ task: 480, agent: 'claude', model: 'opus', effort: 'medium' })
    expect(result.exitCode).toBe(0)
  })
})

describe('runTask — --widen-surface continues a pre-pull-request widen-surface escalation', () => {
  const PAUSE: PauseState = {
    task: 1245,
    round: 1,
    head: 'headsha1',
    branch: 'task/t-v1/10',
    prNumber: null,
    reason: 'escalation',
    pausedAt: '2026-01-01T00:00:00.000Z',
    escalationId: '1245-1-headsha1',
    agent: 'claude'
  }

  function needsRuling(decisions: string[]): TurnResultRecord {
    return {
      version: 1,
      runId: 'run-1',
      round: 1,
      attempt: 1,
      head: 'headsha1',
      outcome: 'accepted',
      result: {
        schemaVersion: 1,
        status: 'needs_ruling',
        summary: 'Needs `harness/processes/vinaya-strict/integration` for the command row.',
        rulingRequest: {
          question: 'May the Surface widen to `harness/processes/vinaya-strict/integration`?',
          decisions
        },
        sourceUses: null
      },
      failures: [],
      recordedAt: '2026-01-01T00:00:00.000Z'
    }
  }

  const WIDEN_FACTS: WidenSurfaceFacts = {
    pause: PAUSE,
    escalationRecorded: true,
    resolution: null,
    turnResults: [needsRuling(['widen_surface', 'stop_task'])]
  }

  const INPUT = {
    tranche: 't-v1',
    n: 10,
    agent: 'claude' as const,
    widenSurface: { globs: ['harness/processes/vinaya-strict/integration'], reason: 'the command reference row' }
  }

  /** Every widen step and the run's start append to one `calls` log, so the order is asserted, not inferred. */
  function widenDeps(
    calls: string[],
    over: { widen?: Partial<WidenSurfaceDeps> } & Omit<Partial<RunTaskDeps>, 'widen'> = {}
  ) {
    const { widen: widenOver, ...rest } = over
    const widen: WidenSurfaceDeps = {
      readFacts: () => WIDEN_FACTS,
      resolveAuthorization: () => ({ authorized: true, login: 'principal-1' }),
      gradeWidenedSurface: async () => {
        calls.push('grade')
      },
      supersede: async (input) => {
        calls.push('supersede')
        expect(input).toEqual({
          tranche: 't-v1',
          n: 10,
          supersede: { reason: 'the command reference row', surfaceIn: ['harness/processes/vinaya-strict/integration'] }
        })
        return { issue: 1245, brief: 'brief v2', commentUrl: 'https://example.test/c/2', version: 2 }
      },
      recordResolution: (issue, escalationId, by, from) => {
        calls.push('record')
        expect([issue, escalationId, by, from]).toEqual([
          1245,
          '1245-1-headsha1',
          'principal-1',
          'widen-surface:https://example.test/c/2'
        ])
      },
      runIssueWriteGate: async () => {
        calls.push('gate')
      },
      ...widenOver
    }
    return deps({
      assembleAndRenderBrief: (async () => ({ ok: true, issue: 1245, brief: 'brief v1' })) as never,
      developerBranchFor: () => 'task/t-v1/10',
      findOpenPrForBranch: () => null,
      isDriverAlive: () => false,
      engine: engineStart(async (input) => {
        calls.push('start')
        expect(input).toEqual({ task: 1245, agent: 'claude', effort: 'medium' })
        return 0
      }),
      widen,
      ...rest
    })
  }

  it('supersedes, records the resolution, runs the write gate, then starts the run — in that order, once each', async () => {
    const calls: string[] = []
    await runTask(INPUT, widenDeps(calls))
    // `grade` is the read-only pre-check every refusal relies on; nothing is written before it.
    expect(calls).toEqual(['grade', 'supersede', 'record', 'gate', 'start'])
  })

  it('reads an entry naming a tracked file as its folder for the grade, the supersede and the printed line', async () => {
    const calls: string[] = []
    const graded: string[][] = []
    const superseded: string[][] = []
    const lines: string[] = []
    const spy = spyOn(console, 'error').mockImplementation((line: unknown) => {
      lines.push(String(line))
    })
    try {
      await runTask(
        {
          ...INPUT,
          widenSurface: {
            globs: ['apps/cli/README.md', 'harness/processes/vinaya-strict/integration'],
            reason: 'the command reference row'
          }
        },
        widenDeps(calls, {
          widen: {
            trackedFiles: () => ['apps/cli/README.md', 'apps/cli/src/index.ts'],
            gradeWidenedSurface: async (_issue, globs) => {
              calls.push('grade')
              graded.push(globs)
            },
            supersede: async (input) => {
              calls.push('supersede')
              superseded.push(input.supersede?.surfaceIn ?? [])
              return { issue: 1245, brief: 'brief v2', commentUrl: 'https://example.test/c/2', version: 2 }
            }
          }
        })
      )
    } finally {
      spy.mockRestore()
    }
    const want = ['apps/cli', 'harness/processes/vinaya-strict/integration']
    expect(graded).toEqual([want])
    expect(superseded).toEqual([want])
    expect(lines).toContain('vinaya task run: `apps/cli/README.md` is a file — read as its folder `apps/cli`.')
  })

  it('refuses an entry naming no tracked file before anything is superseded', async () => {
    const calls: string[] = []
    const run = runTask(
      { ...INPUT, widenSurface: { globs: ['apps/cli/NOPE.md'], reason: 'r' } },
      widenDeps(calls, {
        widen: {
          trackedFiles: () => ['apps/cli/README.md'],
          gradeWidenedSurface: async (_issue, globs) => {
            calls.push(`grade:${globs.join(',')}`)
            throw new Error('not a folder holding a file')
          }
        }
      })
    )
    await expect(run).rejects.toThrow('refused before anything was superseded')
    expect(calls).toEqual(['grade:apps/cli/NOPE.md'])
  })

  it('names the folder of each tracked file a Developer named in its printed widen request', () => {
    const records = [
      {
        ...needsRuling(['widen_surface']),
        result: {
          schemaVersion: 1 as const,
          status: 'needs_ruling' as const,
          summary: 'Needs `apps/cli/README.md` and `apps/cli/src/*`.',
          rulingRequest: { question: 'May the Surface widen?', decisions: ['widen_surface'] },
          sourceUses: null
        }
      }
    ] as unknown as TurnResultRecord[]
    expect(widenSurfaceRequestOf(records)).toEqual({ globs: ['apps/cli', 'apps/cli/src/*'] })
  })

  it('refuses a pause that is not a widen-surface escalation, before any write', async () => {
    const calls: string[] = []
    const run = runTask(
      INPUT,
      widenDeps(calls, {
        widen: { readFacts: () => ({ ...WIDEN_FACTS, turnResults: [needsRuling(['proceed_as_briefed'])] }) }
      })
    )
    await expect(run).rejects.toThrow(
      "runTask: task 10 in tranche `t-v1`'s pause (reason `escalation`, round 1) is not a widen-surface escalation — the round's accepted Developer result asks for no `widen_surface` decision. Continue it with `vinaya task run t-v1 10 --agent claude --runner vinaya-engine` once its own ruling is settled."
    )
    expect(calls).toEqual([])
  })

  it('refuses a pause that already has a pull request — its continuation is the ruling there', async () => {
    const calls: string[] = []
    const run = runTask(
      INPUT,
      widenDeps(calls, { widen: { readFacts: () => ({ ...WIDEN_FACTS, pause: { ...PAUSE, prNumber: 1300 } }) } })
    )
    await expect(run).rejects.toThrow(
      'pause has pull request #1300 — its continuation is a Principal ruling on that pull request'
    )
    expect(calls).toEqual([])
  })

  it('refuses when no pause is held at all', async () => {
    const calls: string[] = []
    const run = runTask(INPUT, widenDeps(calls, { widen: { readFacts: () => ({ ...WIDEN_FACTS, pause: null }) } }))
    await expect(run).rejects.toThrow('holds no paused run')
    expect(calls).toEqual([])
  })

  describe.each(['claude', 'codex'] as const)('an Engine pause held by %s', (agent) => {
    const ENGINE_PAUSE: PauseState = {
      ...PAUSE,
      agent,
      acceptedResult: {
        status: 'needs_ruling',
        task: 1245,
        round: 1,
        head: 'headsha1',
        generation: 1,
        escalationId: '1245-1-headsha1',
        question: 'May the Surface widen to `harness/processes/vinaya-strict/integration`?',
        decisions: ['widen_surface', 'stop_task'],
        summary: 'Needs the command row.'
      }
    }
    const engineFacts = (pause: PauseState): WidenSurfaceFacts => ({
      ...WIDEN_FACTS,
      pause,
      turnResults: []
    })
    const engineInput = { ...INPUT, agent, runner: 'vinaya-engine' as const }

    it('reads its request from the pause record alone and names the Engine runner in its command', () => {
      expect(widenSurfaceEvidenceOf(ENGINE_PAUSE, [])).toEqual({
        kind: 'request',
        globs: ['harness/processes/vinaya-strict/integration']
      })
      expect(widenSurfaceCommandFor(1245, 'task/t-v1/10', ['a/b'], agent)).toBe(
        `vinaya task run t-v1 10 --runner vinaya-engine --widen-surface a/b --reason '<why the Surface widens>' --agent ${agent}`
      )
    })

    it('shows the packet and the continuation one command, read from the same pause record', () => {
      const root = mkdtempSync(join(tmpdir(), 'widen-engine-'))
      try {
        const command = widenSurfaceContinuationFor(root, ENGINE_PAUSE)
        expect(command).toContain('--runner vinaya-engine')
        expect(command).toContain('--widen-surface harness/processes/vinaya-strict/integration')
        // A restart reads the same record back from disk and names the same command.
        writePauseState(root, ENGINE_PAUSE)
        expect(widenSurfaceContinuationFor(root, readPauseState(root, 1245) as PauseState)).toBe(command)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })

    it('widens, supersedes and consumes the escalation once before any run starts', async () => {
      const calls: string[] = []
      const issue = await resolveIssueForRunTask(
        engineInput,
        widenDeps(calls, {
          widen: { readFacts: () => engineFacts(ENGINE_PAUSE) },
          removedRunnerRefusalReason: () => null
        })
      )
      expect(issue).toBe(1245)
      expect(calls).toEqual(['grade', 'supersede', 'record', 'gate'])
    })

    it('refuses a stale record that names another head, before any write', async () => {
      const calls: string[] = []
      const stale = { ...ENGINE_PAUSE, acceptedResult: { ...ENGINE_PAUSE.acceptedResult!, head: 'oldhead' } }
      const run = runTask(engineInput, widenDeps(calls, { widen: { readFacts: () => engineFacts(stale) } }))
      await expect(run).rejects.toThrow('does not belong to its held pause')
      expect(calls).toEqual([])
    })

    it('refuses a record bound to another escalation, before any write', async () => {
      const calls: string[] = []
      const stale = { ...ENGINE_PAUSE, acceptedResult: { ...ENGINE_PAUSE.acceptedResult!, escalationId: 'other' } }
      const run = runTask(engineInput, widenDeps(calls, { widen: { readFacts: () => engineFacts(stale) } }))
      await expect(run).rejects.toThrow('does not belong to its held pause')
      expect(calls).toEqual([])
    })

    it('refuses an escalation with no accepted result recorded, naming the missing evidence', async () => {
      const calls: string[] = []
      const { acceptedResult: _dropped, ...bare } = ENGINE_PAUSE
      const run = runTask(engineInput, widenDeps(calls, { widen: { readFacts: () => engineFacts(bare) } }))
      await expect(run).rejects.toThrow('has no accepted Developer result recorded')
      expect(calls).toEqual([])
    })

    it('refuses a result that asks for no widening, and a consumed resolution, each with its own text', async () => {
      const calls: string[] = []
      const narrow = {
        ...ENGINE_PAUSE,
        acceptedResult: { ...ENGINE_PAUSE.acceptedResult!, decisions: ['proceed_as_briefed'] }
      }
      await expect(
        runTask(engineInput, widenDeps(calls, { widen: { readFacts: () => engineFacts(narrow) } }))
      ).rejects.toThrow('asks for no `widen_surface` decision')
      const consumed: ResolutionRecord = {
        decision: 'resume',
        authenticatedBy: 'principal-1',
        authenticatedFrom: 'widen-surface:x'
      } as ResolutionRecord
      await expect(
        runTask(
          engineInput,
          widenDeps(calls, { widen: { readFacts: () => ({ ...engineFacts(ENGINE_PAUSE), resolution: consumed }) } })
        )
      ).rejects.toThrow('replay refused')
      expect(calls).toEqual([])
    })

    it('refuses `--runner standalone` before superseding anything', async () => {
      const calls: string[] = []
      const run = runTask(
        { ...INPUT, agent, runner: 'standalone' },
        widenDeps(calls, { widen: { readFacts: () => engineFacts(ENGINE_PAUSE) } })
      )
      await expect(run).rejects.toThrow('standalone runner was removed')
      expect(calls).toEqual([])
    })

    it('refuses a task recorded on the removed runner through the real reader, on disk, before superseding anything', async () => {
      const root = mkdtempSync(join(tmpdir(), 'widen-real-runner-'))
      try {
        writePauseState(root, ENGINE_PAUSE)
        const path = taskRunnerRecordPath(1245, root)
        mkdirSync(dirname(path), { recursive: true })
        const record = `${JSON.stringify({ schemaVersion: 1, runner: 'standalone', recordedAt: '2026-01-01T00:00:00.000Z' })}\n`
        writeFileSync(path, record)
        const calls: string[] = []
        const run = runTask(
          { ...INPUT, agent },
          widenDeps(calls, {
            widen: { readFacts: () => engineFacts(readPauseState(root, 1245) as PauseState) },
            removedRunnerRefusalReason: (task) => removedRunnerRefusalReason(task, root)
          })
        )
        await expect(run).rejects.toThrow("task 1245's run was recorded on the standalone runner")
        expect(calls).toEqual([])
        expect(readFileSync(path, 'utf8')).toBe(record)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  })

  it('refuses while a driver is still alive for the task, before any write', async () => {
    const calls: string[] = []
    const run = runTask(INPUT, widenDeps(calls, { isDriverAlive: () => true }))
    await expect(run).rejects.toThrow(
      'runTask: a driver is still running task 10 in tranche `t-v1` — refused before anything was superseded.'
    )
    expect(calls).toEqual([])
  })

  it('stops a driver halted at this escalation, then widens and starts the run', async () => {
    const calls: string[] = []
    const stopped: Array<[number, string]> = []
    await runTask(
      INPUT,
      widenDeps(calls, {
        isDriverAlive: () => true,
        stopHaltedDriver: (task, escalationId) => {
          stopped.push([task, escalationId])
          return true
        }
      })
    )
    expect(stopped).toHaveLength(1)
    expect(stopped[0]?.[0]).toBe(1245)
    expect(calls).toEqual(['grade', 'supersede', 'record', 'gate', 'start'])
  })

  it('refuses when the live driver is not halted at this escalation, stopping nothing it does not own', async () => {
    const calls: string[] = []
    const run = runTask(INPUT, widenDeps(calls, { isDriverAlive: () => true, stopHaltedDriver: () => false }))
    await expect(run).rejects.toThrow('runTask: a driver is still running task 10 in tranche `t-v1`')
    expect(calls).toEqual([])
  })

  it('refuses when the widened body fails the write gate, passing its findings through and superseding nothing', async () => {
    const calls: string[] = []
    const finding =
      "Issue #1245's write gate refused — the same findings `task_issue_edit` would report:\n  - [error] [issue-content] Add a second registered `Project(s)` this task also touches"
    const run = runTask(
      INPUT,
      widenDeps(calls, {
        widen: {
          gradeWidenedSurface: async (_issue, _globs, retry) => {
            calls.push('grade')
            expect(retry).toBe(
              "vinaya task run t-v1 10 --widen-surface harness/processes/vinaya-strict/integration --reason 'the command reference row'"
            )
            throw new DispatchTaskError(finding)
          }
        }
      })
    )
    await expect(run).rejects.toThrow(
      `runTask: refused before anything was superseded — the widened \`## Surface\` does not pass:\n${finding}`
    )
    expect(calls).toEqual(['grade'])
  })

  it('passes widenSurfaceInLine’s broader-out: refusal through verbatim', async () => {
    const calls: string[] = []
    const refusal =
      'cannot widen `## Surface` — `packages/core/src` still falls under the broader `out:` glob `packages/core`.'
    const run = runTask(
      INPUT,
      widenDeps(calls, {
        widen: {
          gradeWidenedSurface: async () => {
            throw new DispatchTaskError(refusal)
          }
        }
      })
    )
    await expect(run).rejects.toThrow(refusal)
    expect(calls).toEqual([])
  })

  it('refuses a second run against the same escalation as a replay — the Surface is never widened twice', async () => {
    const calls: string[] = []
    const consumed: ResolutionRecord = {
      version: 1,
      kind: 'resolution',
      task: 1245,
      escalationId: '1245-1-headsha1',
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: 'widen-surface:https://example.test/c/2',
      consumedAt: '2026-01-01T00:00:00.000Z'
    }
    const run = runTask(
      INPUT,
      widenDeps(calls, { widen: { readFacts: () => ({ ...WIDEN_FACTS, resolution: consumed }) } })
    )
    await expect(run).rejects.toThrow(
      "already has a consumed 'resume' resolution (by principal-1, from widen-surface:https://example.test/c/2) — replay refused; the Surface is not widened twice"
    )
    expect(calls).toEqual([])
  })

  it('refuses an identity off the Principal allowlist before reading anything', async () => {
    const calls: string[] = []
    const run = runTask(
      INPUT,
      widenDeps(calls, { widen: { resolveAuthorization: () => ({ authorized: false, login: 'someone' }) } })
    )
    await expect(run).rejects.toThrow('`someone` is not on the Principal allowlist')
    expect(calls).toEqual([])
  })

  it('never starts the run when the supersede refuses', async () => {
    const calls: string[] = []
    const run = runTask(
      INPUT,
      widenDeps(calls, {
        widen: {
          supersede: async () => {
            calls.push('supersede')
            throw new DispatchTaskError('could not write the widened `## Surface`')
          }
        }
      })
    )
    await expect(run).rejects.toThrow('could not write the widened')
    expect(calls).toEqual(['grade', 'supersede'])
  })
})

describe('widenSurfaceRequestOf / widenSurfaceCommandFor', () => {
  it('reads the backticked repository paths of the newest accepted needs_ruling that asks for widen_surface', () => {
    const record = (decisions: string[], question: string): TurnResultRecord => ({
      version: 1,
      runId: 'r',
      round: 1,
      attempt: 1,
      head: null,
      outcome: 'accepted',
      result: {
        schemaVersion: 1,
        status: 'needs_ruling',
        summary: 'see `widen_surface` and `apps/cli/specs`',
        rulingRequest: { question, decisions },
        sourceUses: null
      },
      failures: [],
      recordedAt: 'x'
    })
    expect(
      widenSurfaceRequestOf([
        record(['widen_surface'], 'Add `harness/processes/vinaya-strict/integration` and `../etc`?')
      ])
    ).toEqual({
      globs: ['harness/processes/vinaya-strict/integration', 'apps/cli/specs']
    })
    expect(widenSurfaceRequestOf([record(['proceed_as_briefed'], 'x')])).toBeNull()
    expect(widenSurfaceRequestOf([])).toBeNull()
  })

  it('renders the address form the branch takes, quoting what a shell would split', () => {
    expect(widenSurfaceCommandFor(77, 'task/issue-77', [], 'codex', 'gpt-5')).toBe(
      "vinaya task run --issue 77 --runner vinaya-engine --widen-surface '<glob,...>' --reason '<why the Surface widens>' --agent codex --model gpt-5"
    )
    expect(widenSurfaceCommandFor(77, 'task/t-v1/3', ['a/b', 'c/**'])).toBe(
      "vinaya task run t-v1 3 --runner vinaya-engine --widen-surface a/b,c/** --reason '<why the Surface widens>'"
    )
  })
})

describe('vinaya task run ends the person span an earlier process asked', () => {
  it('records a widen-surface resolution through its real default: one asked event, one whole person span, no handoff', async () => {
    const harness = await import('../driver/dev-review-loop-harness')
    const support = await import('../driver/person-span-support')
    const { defaultRunTaskDeps } = await import('../../loops/dev-review/run-control/task-run')
    const { escalationIdFor } = await import('../../loops/dev-review/driver/pause-resume')
    const world = harness.makeWorld()
    try {
      const facts = support.escalationFactsFor(world, { pr: null })
      const escalationId = escalationIdFor(facts.task, facts.round, facts.head)
      await harness.withWorldEnv(world, async () => {
        support.raiseInAnotherProcess(facts)
        defaultRunTaskDeps.widen?.recordResolution(facts.task, escalationId, 'principal-1', 'issue-ruling')
        await (await import('@harness/kernel/log/run-recorder')).runRecorder().drain()
      })
      const seen = support.personRecordsOf(world)
      expect(seen.asked()).toHaveLength(1)
      expect(seen.spans()).toHaveLength(1)
      expect(seen.spans()[0]?.attributes).toMatchObject({
        'vinaya.person.answer': 'resume',
        'vinaya.person.answered_by': 'principal-1'
      })
      expect(seen.earlier()).toEqual([])
    } finally {
      harness.cleanupWorlds()
    }
  })
})

describe('runTask on a paused computer', () => {
  it('a paused computer refuses before anything is prepared, widened or assigned; after the lift it starts', async () => {
    let pause: ReturnType<NonNullable<RunTaskDeps['hostPause']>> = {
      kind: 'paused' as const,
      pausedBy: 'ada',
      pausedAt: '2026-12-20T10:00:00.000Z',
      reason: 'disk is full'
    }
    // Every preparation and widening dependency of `deps` throws when called, so a refusal proves none ran.
    for (const widenSurface of [undefined, { globs: ['apps/cli'], reason: 'why' }]) {
      const refused = await runTask(
        { tranche: 'task-run-v1', n: 2, agent: 'claude', ...(widenSurface ? { widenSurface } : {}) },
        deps({
          hostPause: () => pause,
          assignIssue: () => {
            throw new Error('assigned')
          }
        })
      ).catch((error: Error) => error.message)
      for (const part of [
        'this computer is paused',
        'by ada',
        '2026-12-20T10:00:00.000Z',
        'disk is full',
        'vinaya pause --lift'
      ]) {
        expect(refused).toContain(part)
      }
    }
    pause = null
    const started: number[] = []
    await runTask(
      { issue: 480, agent: 'claude' },
      deps({
        hostPause: () => pause,
        prepareIssueTask: async () => ({ issue: 480, brief: 'b', commentUrl: 'https://example.test/1', version: 1 }),
        developerBranchFor: () => 'task/issue-480',
        findOpenPrForBranch: () => null,
        engine: engineStart((start) => {
          started.push(start.task)
          return 0
        })
      })
    )
    expect(started).toEqual([480])
  })
})

describe('runTask of a labelled task', () => {
  it('hold label: a run by tranche or Issue is refused before anything is prepared, widened or assigned', async () => {
    const inputs = [
      { tranche: 'task-run-v1', n: 2, agent: 'claude' as const },
      { issue: 480, agent: 'claude' as const },
      { issue: 480, agent: 'claude' as const, widenSurface: { globs: ['apps/cli'], reason: 'why' } }
    ]
    const refusalOf = (input: (typeof inputs)[number], overrides: Partial<RunTaskDeps>) =>
      // Every preparation dependency of `deps` throws when called, so a refusal proves none ran.
      runTask(
        input,
        deps({
          findTaskIssue: () => 480,
          assignIssue: () => {
            throw new Error('assigned')
          },
          ...overrides
        })
      ).catch((error: Error) => error.message)
    for (const input of inputs) {
      expect(
        await refusalOf(input, { taskHold: () => ({ kind: 'held', setBy: 'ada', setAt: '2026-12-20T10:00:00Z' }) })
      ).toContain('Issue #480 carries the label `vinaya/blocked`, set by ada')
      expect(await refusalOf(input, { taskHold: () => ({ kind: 'unreadable', detail: 'offline' }) })).toContain(
        'could not be read (offline)'
      )
    }
    const unresolved = await refusalOf(inputs[0] as (typeof inputs)[number], {
      findTaskIssue: () => {
        throw new Error('offline')
      },
      taskHold: () => null
    })
    expect(unresolved).toContain("the task's Issue could not be read (offline)")

    const started: number[] = []
    await runTask(
      { issue: 480, agent: 'claude' },
      deps({
        taskHold: () => null,
        prepareIssueTask: async () => ({ issue: 480, brief: 'b', commentUrl: 'https://example.test/1', version: 1 }),
        developerBranchFor: () => 'task/issue-480',
        findOpenPrForBranch: () => null,
        engine: engineStart((start) => {
          started.push(start.task)
          return 0
        })
      })
    )
    expect(started).toEqual([480])
  })
})

describe('runTask: the record of a start', () => {
  const prepared = {
    prepareTask: async () => ({ issue: 480, brief: '', commentUrl: '', version: 1 }),
    developerBranchFor: () => 'task/plan/2',
    findOpenPrForBranch: () => null,
    engine: engineStart()
  }

  it('records a start that goes on once, naming the plan, the number and the Issue', async () => {
    const records: unknown[] = []
    await runTask(
      { tranche: 'plan', n: 2, agent: 'claude' },
      deps({ ...prepared, recordStart: (subject, refusal) => void records.push([subject, refusal]) })
    )
    expect(records).toEqual([[{ tranche: 'plan', n: 2, issue: 480 }, null]])
  })

  it.each([
    ['a task of a plan', { tranche: 'plan', n: 2, agent: 'claude' } as const, { tranche: 'plan', n: 2, issue: 480 }],
    ['a single task', { issue: 480, agent: 'claude' } as const, { issue: 480 }]
  ])('hands the title the read of the branch gives to the record, for %s', async (_name, input, subject) => {
    const records: unknown[] = []
    let reads = 0
    await runTask(
      input,
      deps({
        ...prepared,
        prepareIssueTask: prepared.prepareTask,
        taskHold: () => null,
        developerBranchFor: () => {
          reads += 1
          return { branch: 'task/issue-480', title: 'A task with a title' }
        },
        recordStart: (of, refusal) => void records.push([of, refusal])
      })
    )
    expect(records).toEqual([[{ ...subject, title: 'A task with a title' }, null]])
    expect(reads).toBe(1)
  })

  it('records a start without a title when the read of the branch gives none', async () => {
    const records: unknown[] = []
    await runTask(
      { tranche: 'plan', n: 2, agent: 'claude' },
      deps({
        ...prepared,
        developerBranchFor: async () => ({ branch: 'task/plan/2' }),
        recordStart: (subject, refusal) => void records.push([subject, refusal])
      })
    )
    expect(records).toEqual([[{ tranche: 'plan', n: 2, issue: 480 }, null]])
  })

  it('a record that cannot be written changes nothing about the run', async () => {
    const result = await runTask(
      { tranche: 'plan', n: 2, agent: 'claude' },
      deps({
        ...prepared,
        recordStart: (subject, refusal) =>
          recordStart(subject, refusal, () => {
            throw new Error('the Log is not writable')
          })
      })
    )
    expect(result.exitCode).toBe(0)
  })
})
