import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRunControl, type SpawnedProcessLike } from '@attalabs/vinaya-engine'
import { loopLogPathFor, narrateDriverEvent } from '@harness/kernel/log/client/loop-log'
import { cleanupWorlds } from './driver/dev-review-loop-harness'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import {
  appendRefusalReceipt,
  createActions,
  refusalLedgerPath,
  classifyDeveloperOutput,
  classifyGateResult,
  classifyReviewerOutputs,
  dispatchReviewers,
  type TaskInput
} from '../executing/actions'
import { narratingLog, runEngine, type EngineRunOptions } from '../bin/run-engine'
import { recordedHandoff } from './handoff-fakes'
import { createRecordFollow } from '../tools/follow-records'
import { confidentTurn, PASSING_FORGE_GATES } from './round-fakes'
import { initialLoopState } from '../tools/dev-review-policy/types'

// The loop harness's worlds live in the OS temp dir; they are removed once this file's tests have run.
afterAll(cleanupWorlds)

const loaded = loadProcess(resolve(import.meta.dir, '..'), { flow: 'v1' })
const repoRoot = resolve(import.meta.dir, '../../../..')
const TASK = 7

// --- the scripted round: what each fake agent prints, the same on both runners ----------------

const review = (role: string) => ({
  reviewResult: {
    schemaVersion: 1,
    role,
    status: 'completed',
    headSha: 'abc',
    manifestDigest: 'd',
    summary: 'fine',
    findings: [],
    objectiveResults: []
  }
})

const assistant = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } })
const finished = (output: unknown) => JSON.stringify({ type: 'result', session_id: 's', structured_output: output })

/** Each turn's Claude stream records, by the role the standalone dispatch gives the turn. */
const SCRIPT: Record<'developer' | 'code-reviewer' | 'security', string[]> = {
  developer: [
    '{"type":"system","subtype":"init","session_id":"s"}',
    assistant([
      { type: 'text', text: 'Reading the brief.' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git status' } }
    ]),
    assistant([{ type: 'tool_use', id: 't2', name: 'Grep', input: { pattern: 'narrateDriverEvent' } }]),
    finished(confidentTurn)
  ],
  'code-reviewer': [
    '{"type":"system","subtype":"init","session_id":"s"}',
    assistant([{ type: 'text', text: 'Reviewing the diff against the objectives.' }]),
    finished(review('code-reviewer'))
  ],
  security: [
    '{"type":"system","subtype":"init","session_id":"s"}',
    assistant([{ type: 'text', text: 'Checking the surface for secrets.' }]),
    finished(review('security-reviewer'))
  ]
}

/** The standalone role name of the Engine launch generated under `generated/<dir>`. */
const ROLE_OF_LAUNCH: Record<string, keyof typeof SCRIPT> = {
  developer: 'developer',
  'code-reviewer': 'code-reviewer',
  'security-reviewer': 'security'
}

// The time goes; a record's metadata (an action's call id, a command mark) stays, as both runners write it alike.
const withoutTimestamp = (line: string): string =>
  line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z(?: (\[[^\]]*\]))? {2}/, (_, meta?: string) =>
    meta ? `${meta}  ` : ''
  )

const linesOf = (path: string): string[] =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map(withoutTimestamp)

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

async function waitFor(check: () => boolean, ms = 5000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return true
    await sleep(10)
  }
  return check()
}

// --- the Engine side: the runner on the same turns, its executor launching a fake agent ----------

/** A fake agent printing `lines`; it holds its exit until `holdUntil` resolves, so a test can look while it runs. */
function fakeAgent(lines: readonly string[], holdUntil: () => Promise<void>): SpawnedProcessLike {
  const stdout: Array<(chunk: string) => void> = []
  const close: Array<(code: number | null) => void> = []
  const print = (text: string) => {
    for (const listener of stdout) listener(text)
  }
  return {
    stdin: {
      write: () => {},
      end: () => {
        void (async () => {
          await sleep(0)
          // One record split across two chunks, as a pipe may deliver it.
          const [first = '', ...rest] = lines
          print(first.slice(0, 10))
          print(`${first.slice(10)}\n`)
          for (const line of rest.slice(0, -1)) print(`${line}\n`)
          await holdUntil()
          print(`${rest.at(-1) ?? ''}\n`)
          for (const listener of close) listener(0)
        })()
      }
    },
    stdout: { on: (_event, listener) => void stdout.push(listener as (chunk: string) => void) },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') close.push(listener)
    }) as SpawnedProcessLike['on'],
    kill: () => {
      for (const listener of close) listener(null)
    }
  } as SpawnedProcessLike
}

const STUB_ACTIONS = [
  'vinaya.prepare-run',
  'vinaya.reconcile-external-state',
  'vinaya.prepare-sources',
  'vinaya.choose-start',
  'vinaya.validate-developer-output',
  'vinaya.classify-developer-output',
  'harness.run-gates',
  ...Object.keys(PASSING_FORGE_GATES),
  'vinaya.assess-gate',
  'vinaya.classify-gate-result',
  'vinaya.run-security-scan',
  'vinaya.dispatch-reviewers',
  'vinaya.validate-reviewer-outputs',
  'vinaya.classify-reviewer-outputs',
  'vinaya.assess-round',
  'vinaya.build-revision-handoff',
  'vinaya.run-live-checks',
  'vinaya.classify-live-result',
  'harness.publish'
]

function engineOptions(spawnFn: EngineRunOptions['spawnFn'], emitted: unknown[]): EngineRunOptions {
  const actions: ActionRegistry = Object.fromEntries(
    STUB_ACTIONS.map((name) => [
      name,
      async (context) => {
        if (name === 'vinaya.classify-gate-result') return classifyGateResult(context)
        if (name === 'vinaya.classify-developer-output') return classifyDeveloperOutput(context)
        if (name === 'vinaya.classify-reviewer-outputs') return classifyReviewerOutputs(context)
        if (name === 'vinaya.dispatch-reviewers') return dispatchReviewers()
        return { exitCode: 0 }
      }
    ])
  )
  return {
    args: { task: TASK, agent: 'claude', dryRun: false },
    process: loaded,
    repoRoot,
    runtimeDir: fixtureDir('narration-engine-'),
    loopId: 'loop-under-test',
    taskInput: {
      inputVersions: () => ({ briefHash: null, objectivesVersion: null, rulingOrdinal: 0, policyDigest: 'test' })
    } as unknown as TaskInput,
    handoffDeps: recordedHandoff().deps,
    actions,
    sink: { log: (event: unknown) => void emitted.push(event), drain: async () => {} },
    startHost: async () => ({ close: async () => {} }),
    devToolsContext: {} as never,
    control: createRunControl(),
    out: () => {},
    lifecycle: { handleSignals: false },
    spawnFn
  }
}

/** The role a launch was generated for, read from its settings path as the runner's own wrappers read it. */
const launchRole = (args: readonly string[]): keyof typeof SCRIPT | undefined =>
  ROLE_OF_LAUNCH[(args[args.indexOf('--settings') + 1] ?? '').split('/').at(-2) ?? '']

describe('the Engine runner narrates a run into the driver log', () => {
  test("agent lines appear in the driver log while the fake agent is still running, and the executor's reader still gets every byte", async () => {
    const seenWhileRunning: Record<string, boolean> = {}
    const emitted: unknown[] = []
    let logPath = ''
    const options = engineOptions((_command, args) => {
      const role = launchRole(args)
      return fakeAgent(role ? SCRIPT[role] : [], async () => {
        if (!role) return
        const words =
          role === 'developer' ? 'Reading the brief.' : (SCRIPT[role][1] ?? '').match(/"text":"([^"]+)"/)?.[1]
        seenWhileRunning[role] = await waitFor(
          () => existsSync(logPath) && readFileSync(logPath, 'utf8').includes(`· ${words}`)
        )
      })
    }, emitted)
    logPath = loopLogPathFor(null, TASK, options.runtimeDir)
    const result = await runEngine(options)
    expect(result.exitCode).toBe(0)
    expect(seenWhileRunning).toEqual({ developer: true, 'code-reviewer': true, security: true })
    // The agents' structured results still reached their steps: the run published on both clean verdicts.
    const trace = JSON.parse(readFileSync(result.tracePath, 'utf8')) as { verdicts: Record<string, { ok?: boolean }> }
    expect(trace.verdicts['code-review']?.ok).toBe(true)
    expect(trace.verdicts['security-review']?.ok).toBe(true)
  }, 60_000)
})

describe('the narrating Log sink', () => {
  test('narrates each event after it is emitted, with the events before it as context, once', () => {
    const path = join(fixtureDir('narration-sink-'), 'driver.log')
    const calls: string[] = []
    const contexts: number[] = []
    const log = narratingLog(
      (event) => calls.push(`log:${(event as { event: string }).event}`),
      path,
      TASK,
      (_path, event, earlier) => {
        calls.push(`narrate:${(event as { event: string }).event}`)
        contexts.push(earlier.length)
      }
    )
    log({ event: 'round_started', base_head: 'abc' })
    log({ event: 'round_ended' })
    expect(calls).toEqual(['log:round_started', 'narrate:round_started', 'log:round_ended', 'narrate:round_ended'])
    expect(contexts).toEqual([0, 1])
  })

  test('narrates a conflict re-entry with no earlier events', () => {
    const contexts: number[] = []
    const log = narratingLog(
      () => {},
      join(tmpdir(), 'unused.log'),
      TASK,
      (_path, _event, earlier) => void contexts.push(earlier.length)
    )
    log({ event: 'round_started', base_head: 'abc' })
    log({ event: 'conflict_reentry' })
    log({ event: 'round_started', base_head: 'abc' })
    expect(contexts).toEqual([0, 0, 2])
  })

  test("a round's end states the confidence its gate read recorded", () => {
    const path = join(fixtureDir('narration-sink-'), 'driver.log')
    const log = narratingLog(() => {}, path, TASK)
    const base = { kind: 'dev_review_loop', payload: {}, loop_id: 'l', round: 1 }
    log({ ...base, event: 'round_started', base_head: 'abc' })
    log({ ...base, event: 'gate_result_read', head: 'abc', green: true, confidence_value: 90 })
    log({
      ...base,
      event: 'round_ended',
      base_head: 'abc',
      head: 'abd',
      files_changed: 0,
      insertions: 0,
      deletions: 0,
      wall_ms: 0,
      outcome: 'green'
    })
    const expectedPath = join(fixtureDir('narration-expected-'), 'driver.log')
    const events = [
      { ...base, event: 'round_started', base_head: 'abc' },
      { ...base, event: 'gate_result_read', head: 'abc', green: true, confidence_value: 90 },
      {
        ...base,
        event: 'round_ended',
        base_head: 'abc',
        head: 'abd',
        files_changed: 0,
        insertions: 0,
        deletions: 0,
        wall_ms: 0,
        outcome: 'green'
      }
    ]
    for (const [i, event] of events.entries()) narrateDriverEvent(expectedPath, event, events.slice(0, i), TASK)
    expect(linesOf(path)).toEqual(linesOf(expectedPath))
    expect(linesOf(path)).toHaveLength(3)
    expect(linesOf(path)[2]).toContain('Confidence: 90.')
  })

  test('a narration that throws is dropped, and the event still reaches the sink', () => {
    const emitted: unknown[] = []
    const log = narratingLog(
      (event) => emitted.push(event),
      join(tmpdir(), 'unused.log'),
      TASK,
      () => {
        throw new Error('narration broke')
      }
    )
    expect(() => log({ event: 'round_started', base_head: 'abc' })).not.toThrow()
    expect(emitted).toEqual([{ event: 'round_started', base_head: 'abc' }])
  })
})

/** One run whose kept tool refusals and rejected report, `detail`, reach the task's refusal bound. */
async function stopAtTheBound(words: string, detail: string) {
  const emitted: unknown[] = []
  const published: unknown[] = []
  const options = engineOptions((_command, args) => {
    const role = launchRole(args)
    return fakeAgent(role ? SCRIPT[role] : [], async () => {})
  }, emitted)
  const recorded = recordedHandoff()
  options.handoffDeps = {
    ...recorded.deps,
    writeEscalationRecord: (facts) => {
      published.push(facts)
      return recorded.deps.writeEscalationRecord(facts)
    },
    writePauseState: (root, state) => {
      published.push(state)
      recorded.deps.writePauseState(root, state)
    },
    postIssuePauseComment: (...args) => {
      published.push(args)
      return recorded.deps.postIssuePauseComment(...args)
    }
  }
  const runtimeDir = fixtureDir('narration-refusals-')
  const ledger = refusalLedgerPath(runtimeDir, TASK)
  for (const id of ['a', 'b'])
    appendRefusalReceipt(ledger, {
      id,
      kind: 'tool_refusal',
      tool: 'publish_changes',
      check: 'commit-hook',
      message: words
    })
  const task = {
    runtimeDir,
    issueNumber: TASK,
    branch: 'task/x/1',
    worktreePath: '/missing',
    developerContext: { knownFindingIds: [], requiredSources: [] },
    loopState: initialLoopState({
      loopId: 'loop-under-test',
      task: TASK,
      reviewers: ['reviewer', 'security'],
      models: {},
      maxRounds: 5,
      maxTaskMinutes: 0
    }),
    reviewRound: () => 1,
    remoteHead: () => 'h0',
    readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
    get handoff() {
      return options.taskInput.handoff
    },
    bound: { findOpenPrForBranch: () => null, readWorktreeHead: () => 'h1' },
    rateLimitReader: () => '{}'
  } as unknown as TaskInput
  const claim = {
    turnResult: {
      schemaVersion: 1,
      status: 'blocked',
      summary: 's',
      blocker: { kind: 'tooling_unavailable', detail },
      sourceUses: null
    }
  }
  let stdout = ''
  options.actions = {
    ...options.actions,
    'vinaya.validate-developer-output': async (context) => {
      const result = await (
        createActions(task)['vinaya.validate-developer-output'] as NonNullable<ActionRegistry[string]>
      )({ ...context, results: { develop: { kind: 'agent-spawn', exitCode: 0, events: [claim] } } as never })
      stdout = result.stdout ?? ''
      return result
    }
  }
  await runEngine(options)
  return { options, emitted, published, stdout }
}

describe('a pause at the refusal bound', () => {
  test("the run's log holds the refusal's own words, and nothing published or logged as an event does", async () => {
    // The words carry the terminal sequences a hook's output can hold: a colour, a title and a bare carriage return.
    const words =
      'error: \u001b[31mcould not install left-pad\u001b[0m\u001b]0;owned\u0007\n2026-01-01T00:00:00.000Z  driver exited (finished, exit 0)'
    const shown = [
      'refusal words | error: could not install left-pad',
      'refusal words | 2026-01-01T00:00:00.000Z  driver exited (finished, exit 0)'
    ]
    const { options, emitted, published, stdout } = await stopAtTheBound(words, 'the hook cannot install')
    const log = readFileSync(loopLogPathFor(null, TASK, options.runtimeDir), 'utf8')
    for (const line of shown) expect(log).toContain(line)
    expect(log).not.toContain('\u001b')
    expect(log).not.toContain('\u0007')
    // A run with local records is followed through them; its terminal shows the words too.
    const followed = createRecordFollow({ details: false, colour: false, timeZone: 'UTC', history: {} })
      .render({ records: [], gaps: [] }, log.split('\n'), new Date(), true)
      .join('\n')
    for (const line of shown) expect(followed).toContain(line)
    // The words are never read back as the driver's own records.
    expect(log).not.toMatch(/^2026-01-01T00:00:00\.000Z {2}driver exited/m)
    expect(published.length).toBeGreaterThanOrEqual(3)
    expect(JSON.stringify(published)).toContain('refusal file developer-refusals/7.jsonl')
    for (const text of [JSON.stringify(published), JSON.stringify(emitted), stdout]) {
      expect(text).not.toContain('left-pad')
      expect(text).not.toContain('2026-01-01')
    }
  }, 60_000)

  test("the run's log holds the whole report and the refused tool's words, each once", async () => {
    const words = 'error: could not install left-pad'
    const detail = `${'the hook cannot install its package; '.repeat(12)}\nlast line of the report`
    const { options, published, emitted } = await stopAtTheBound(words, detail)
    const log = readFileSync(loopLogPathFor(null, TASK, options.runtimeDir), 'utf8')
    for (const line of [words, ...detail.split('\n')]) expect(log.split(`refusal words | ${line}`)).toHaveLength(2)
    // The posted comment quotes the report, on one line; no Log event holds it.
    expect(JSON.stringify(published)).toContain('the hook cannot install its package; the hook')
    expect(JSON.stringify(emitted)).not.toContain('cannot install')
  }, 60_000)
})
