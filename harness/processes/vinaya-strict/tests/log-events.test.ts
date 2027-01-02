import { assessRound } from '../tools/dev-review-policy/assess-round'
import { initialLoopState, type LoopState, type Observations } from '../tools/dev-review-policy/types'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { describe, expect, test } from 'bun:test'
import { MemorySaver } from '@langchain/langgraph'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse } from 'yaml'

import { buildReviewInputManifest } from '../tools/task-contract/review-input-manifest'
import { DEFAULT_REVIEW_POLICY } from '../tools/task-contract/review-policy'
import { buildHeader } from '@harness/kernel/log/envelope'
import { DevReviewLoopEventSchema, HandoffEventSchema, RoleAttemptEventSchema } from '@harness/kernel/log/schema'
import { createRunControl, type RunOutcome, type SpawnedProcessLike } from '@attalabs/vinaya-engine'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  resumeProcessRun,
  startProcessRun,
  type ActionRegistry,
  type ProcessRunOptions
} from '@harness/kernel/loops/runtimes/engine/run-process'
import {
  createLogTranslator,
  recordingActions,
  type LogEventInput,
  type LogTranslator
} from '@harness/kernel/log/client/translate'
import { loadRoleGrants } from '@harness/kernel/adapters/agents/manifest'
import { VINAYA_LAUNCHED_ROLES } from '../integration/policies/launched-roles'
import {
  ACTION_BINDINGS,
  createActions,
  createRoleLaunchers,
  decisions,
  encodeLoopState,
  STATE_STEPS,
  type TaskInput
} from '../executing/actions'
import { encodeExecutionRound } from '@harness/kernel/loops/runtimes/engine/checkpoint-round'
import {
  AGENT_STEP_ROLES,
  createVinayaLogProducers,
  handoffHaltReason,
  SEND_BACK_CAUSE_OF,
  toolJudgedEvent
} from '../executing/log-events'
import { DEVELOPER_TOOL_GATES } from '../loops/dev-review/actions/developer-dev-tools-context'
import { LOG_INVENTORY } from '../executing/log-inventory'
import { createHandoff } from '../executing/handoff'
import { keepRunWords, readRunWords, runWordsPath } from '../executing/run-words'
import { manifestDigest } from '../executing/code-reviewer/review-result'
import { reviewerCandidateDir, reviewerScratchDir } from '../loops/dev-review/driver/reviewer-isolation'
import { noteHandoffCause, pauseCauseOf } from '../executing/pause-cause'
import { driverDecidedPauseEvents, isHandleEvent } from '../loops/dev-review/driver/round-assess'
import { recordedHandoff } from './handoff-fakes'
import { writeRunLifecycleEvent } from '../loops/dev-review/driver/driver-lifecycle'
import { attributeOf, createRunLifecycleWorld, eventNameOf } from './run-lifecycle-world'

const processFolder = resolve(import.meta.dir, '..')
const loaded = loadProcess(processFolder, { flow: 'v1' })
const steps = (parse(readFileSync(loaded.flowPath, 'utf8')) as { steps: { id: string; type: string; role?: string }[] })
  .steps

// ---------------------------------------------------------------------------
// The inventory and its coverage

const loopEventNames = DevReviewLoopEventSchema.options.map((option) => option.shape.event.value as string)
const attemptEventNames = RoleAttemptEventSchema.options.map((option) => option.shape.event.value as string)

function rowsFor(family: string, event: string) {
  return LOG_INVENTORY.filter((row) => row.family === family && row.events.includes(event))
}

describe('the log inventory', () => {
  test('every event the old driver could write has a row', () => {
    const uncovered = [
      ...loopEventNames
        .filter((event) => rowsFor('dev_review_loop', event).length !== 1)
        .map((e) => `dev_review_loop/${e}`),
      ...attemptEventNames
        .filter((event) => rowsFor('role_attempt', event).length !== 1)
        .map((e) => `role_attempt/${e}`),
      ...['raised', 'resolved'].filter((event) => rowsFor('handoff', event).length !== 1).map((e) => `handoff/${e}`)
    ]
    expect(uncovered).toEqual([])
    expect(loopEventNames).toHaveLength(25)
    expect(LOG_INVENTORY).toHaveLength(27)
  })

  test('each loop event the inventory lists as produced is one the run handle takes', () => {
    const produced = LOG_INVENTORY.flatMap((row) =>
      row.family === 'dev_review_loop' && row.status === 'produced' ? row.events : []
    )
    expect(produced.length).toBeGreaterThan(0)
    const untaken = produced.filter((event) => !isHandleEvent({ kind: 'dev_review_loop', event }))
    expect(untaken).toEqual([])
  })

  test('no row names an event the schemas do not have', () => {
    const known = new Set([
      ...loopEventNames.map((event) => `dev_review_loop/${event}`),
      ...attemptEventNames.map((event) => `role_attempt/${event}`),
      'handoff/raised',
      'handoff/resolved'
    ])
    const named = LOG_INVENTORY.flatMap((row) => row.events.map((event) => `${row.family}/${event}`))
    expect(named.filter((name) => !known.has(name))).toEqual([])
  })

  test('only the role attempt and the heartbeat are dropped: an agent turn is a span, and liveness is the run alive event; the unpushed-work resume is written by a deciding step', () => {
    const dropped = LOG_INVENTORY.flatMap((row) => (row.status === 'dropped' ? [row] : []))
    expect(dropped.map((row) => `${row.family}/${row.events.join(',')}`)).toEqual([
      'dev_review_loop/driver_heartbeat',
      'role_attempt/attempted'
    ])
    expect(dropped[1]?.status === 'dropped' && dropped[1].reason).toContain('invoke_agent span')
    const from = (family: string, event: string) =>
      rowsFor(family, event).map((row) => (row.status === 'produced' ? row.from : row.status))
    expect(from('dev_review_loop', 'unpushed_work_resume')).toEqual([
      expect.stringMatching(/^the validate-developer-output step/)
    ])
  })

  test('the one deferred row is handoff resolved, with its exact deferral reason; the judged tool is produced by the runner', () => {
    const deferred = LOG_INVENTORY.flatMap((row) => (row.status === 'deferred' ? [row] : []))
    expect(deferred).toEqual([
      {
        family: 'handoff',
        events: ['resolved'],
        status: 'deferred',
        reason:
          'deferred: produced once a ruling on a handed-off pause is consumed and the run continues from it; the handoff only raises the pause'
      }
    ])
    expect(rowsFor('dev_review_loop', 'tool_judged').map((row) => row.status)).toEqual(['produced'])
  })

  describe('toolJudgedEvent', () => {
    const declared = DEVELOPER_TOOL_GATES.publish_changes ?? []
    const event = (outcome: Parameters<typeof toolJudgedEvent>[3], tool = 'publish_changes', gates = declared) =>
      toolJudgedEvent('loop-1', 2, tool, outcome, gates) as unknown as Record<string, unknown>

    test('an accepted publish names every declared gate and no refusal', () => {
      const judged = event({ ok: true })
      expect(judged).toEqual({
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'loop-1',
        event: 'tool_judged',
        round: 2,
        tool: 'publish_changes',
        judged_by: ['commit-header', 'inner-repository', 'publication-preconditions']
      })
      expect('refused_by' in judged || 'refusal_reason' in judged).toBe(false)
    })

    test('a commit-header refusal names the gates up to commit-header plus the check and its reason', () => {
      expect(event({ ok: false, check: 'commit-header', reason: 'too-long' })).toMatchObject({
        judged_by: ['commit-header'],
        refused_by: 'commit-header',
        refusal_reason: 'too-long'
      })
      expect(event({ ok: false, check: 'publication-preconditions' })).toMatchObject({
        judged_by: ['commit-header', 'inner-repository', 'publication-preconditions'],
        refused_by: 'publication-preconditions'
      })
      expect('refusal_reason' in event({ ok: false, check: 'publication-preconditions' })).toBe(false)
    })

    test('an undeclared tool-input refusal names tool-input alone, and a gate-less tool accepted names none', () => {
      expect(event({ ok: false, check: 'tool-input' }, 'publish_changes')).toMatchObject({
        judged_by: ['tool-input'],
        refused_by: 'tool-input'
      })
      expect(event({ ok: true }, 'run_checks', DEVELOPER_TOOL_GATES.run_checks ?? [])).toMatchObject({ judged_by: [] })
    })
  })

  test('the handoff rows and the infrastructure-retry row are produced by the handoff function', () => {
    const produced = (family: string, event: string) =>
      rowsFor(family, event).map((row) => (row.status === 'produced' ? row.from : row.status))
    expect(produced('handoff', 'raised')).toEqual([expect.stringMatching(/^the handoff function/)])
    expect(produced('dev_review_loop', 'infrastructure_retry')).toEqual([
      expect.stringMatching(/^the handoff function/)
    ])
  })
})

// ---------------------------------------------------------------------------
// Running the Flow with stubs

const config = {
  loopId: 'loop-test',
  task: 1570,
  reviewers: ['code-reviewer', 'security'],
  models: {},
  maxRounds: 3,
  maxTaskMinutes: 0
}

const stats = (round: number) => ({
  baseHead: `base-${round}`,
  head: `head-${round}`,
  filesChanged: 2,
  insertions: 10,
  deletions: 1,
  wallMs: 1000
})

const finding = { id: 'F1', severity: 'major', state: 'open' as const, description: 'a blocking problem' }
const verdicts = (approve: boolean): Observations => ({
  kind: 'verdicts',
  round: 0,
  verdicts: [
    {
      role: 'reviewer',
      verdict: approve ? 'APPROVE' : 'REQUEST CHANGES',
      objectives: [{ id: 'O1', met: approve }],
      findings: approve ? [] : [finding]
    },
    { role: 'security', verdict: 'PASS', objectives: [], findings: [] }
  ]
})

/** What the assess-round step reports for one pass, produced by the real assessment over a loop state that carries from pass to pass. */
function assessments(passes: boolean[]): Array<{ exitCode: number; stdout: string }> {
  let state: LoopState = initialLoopState(config)
  return passes.map((approve, index) => {
    const round = index + 1
    const observed: Observations[] = [
      {
        kind: 'gate',
        round,
        green: true,
        stats: stats(round),
        ...(round > 1 ? { confidence: { value: 90 } } : {})
      },
      { ...verdicts(approve), round } as Observations
    ]
    const events: unknown[] = []
    let decision = { type: 'publish' } as { type: string }
    for (const observation of observed) {
      const assessment = assessRound(state, observation)
      state = assessment.state
      events.push(...assessment.events)
      decision = assessment.decision
    }
    return { exitCode: decision.type === 'publish' ? 0 : 1, stdout: JSON.stringify({ decision, events }) }
  })
}

interface Scenario {
  gates?: number[]
  /** What each pass of the assess-round step reports. */
  assess?: Array<{ exitCode: number; stdout: string }>
  onAction?: (step: string) => void
  /** Takes each event the translator emits, as the sink would. */
  emit?: (event: LogEventInput) => void
}

function fakeAgent(): SpawnedProcessLike {
  const closeListeners: Array<(code: number | null) => void> = []
  let stdout: ((chunk: string) => void) | undefined
  return {
    stdin: {
      write: () => {},
      end: () => {
        setTimeout(() => {
          stdout?.('{"type":"result"}\n')
          for (const listener of closeListeners) listener(0)
        }, 0)
      }
    },
    stdout: {
      on: (_event, listener) => {
        stdout = listener as (chunk: string) => void
      }
    },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') closeListeners.push(listener)
    }) as SpawnedProcessLike['on'],
    kill: () => {
      for (const listener of closeListeners) listener(null)
    }
  }
}

/** The envelope every test event is completed with before it is checked against its schema. */
function envelope(seq: number) {
  return buildHeader({
    now: new Date('2026-01-01T00:00:00.000Z'),
    runId: 'run-test',
    seq,
    repo: 'attalabs/vinaya',
    vinaya: '0.0.0',
    doctrine: 'test',
    host: 'loop',
    hostname: 'test-host',
    env: {},
    eventId: `event-${seq}`,
    processId: 'process-test',
    branchIssue: 1570
  })
}

/** The live-check step's result for an approved head: the assessment's events, the journal's close held for the publish step. */
function approvedLive(results: Readonly<Record<string, unknown>>) {
  const assessed = JSON.parse((results['assess-round'] as { stdout?: string } | undefined)?.stdout ?? '{}') as {
    events: { event: string }[]
  }
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      outcome: 'publish',
      events: assessed.events.filter((e) => e.event !== 'journal_finalized'),
      deferred: assessed.events.filter((e) => e.event === 'journal_finalized'),
      from: 0
    })
  }
}

function setup(scenario: Scenario = {}) {
  const gates = [...(scenario.gates ?? [0])]
  const assess = [...(scenario.assess ?? assessments([true]))]
  const next = <T>(queue: T[]): T => (queue.length > 1 ? (queue.shift() as T) : (queue[0] as T))

  const real = createActions({ reviewRound: () => 1 } as unknown as TaskInput)
  let lastGate = 0
  const stubs: ActionRegistry = Object.fromEntries(
    Object.keys(ACTION_BINDINGS).map((name) => [
      name,
      async (context) => {
        scenario.onAction?.(context.nodeId)
        if (name === 'harness.run-gates') {
          lastGate = next(gates)
          return { exitCode: lastGate }
        }
        // The gate's assessment here is the assess-round stub's: a red gate only sends the Developer back.
        if (name === 'vinaya.assess-gate') return { exitCode: lastGate === 0 ? 0 : 1 }
        if (name === 'vinaya.assess-round') return next(assess)
        if (name === 'vinaya.run-live-checks') return approvedLive(context.results)
        if (name === 'harness.publish') {
          const live = JSON.parse(
            (context.results['run-live-checks'] as { stdout?: string } | undefined)?.stdout ?? '{}'
          )
          return { exitCode: 0, stdout: JSON.stringify({ events: live.deferred ?? [] }) }
        }
        if (name === 'vinaya.classify-gate-result' || name === 'vinaya.dispatch-reviewers') {
          return (real[name] as NonNullable<ActionRegistry[string]>)(context)
        }
        return { exitCode: 0 }
      }
    ])
  )

  const startSlices: LogEventInput[][] = []
  const emitted: Array<{ event: LogEventInput; enveloped: Record<string, unknown> }> = []
  const translator: LogTranslator = createLogTranslator(createVinayaLogProducers(config), (event) => {
    emitted.push({ event, enveloped: { ...event, ...envelope(emitted.length) } })
    scenario.emit?.(event)
  })

  const roles = createRoleLaunchers({ vendor: 'claude-code', generatedRoot: fixtureDir('log-roles-') })
  // The role launcher stubs are plain spawn stubs: nothing here hands them the emit function.
  const spawnFn: ProcessRunOptions['spawnFn'] = () => fakeAgent()
  const options: ProcessRunOptions = {
    process: loaded,
    question: 'the task',
    bindings: { actions: recordingActions(stubs, translator), decisions, roles },
    checkpointer: new MemorySaver(),
    workingDirectoryRoot: fixtureDir('log-root-'),
    spawnFn,
    onEvent: (event) => {
      const before = translator.produced.length
      translator.onEvent(event)
      if (event.type === 'node:start') startSlices.push(translator.produced.slice(before) as LogEventInput[])
    }
  }
  return { options, translator, emitted, startSlices }
}

async function runLeg(
  translator: LogTranslator,
  leg: () => Promise<RunOutcome>,
  start: { resumed: boolean; resumedBy?: 'principal' | 'driver'; resumedRound?: number },
  cancelled = false
): Promise<RunOutcome> {
  translator.beginLeg(start)
  const outcome = await leg()
  translator.endLeg(
    {
      reason: outcome.reason,
      ...(outcome.reason === 'failed' ? { error: outcome.error } : {}),
      ...('checkpoint' in outcome && outcome.checkpoint ? { checkpoint: outcome.checkpoint } : {})
    },
    { cancelled }
  )
  return outcome
}

/** Every `family/event` a producer wrote in this file's tests. */
const seen = new Set<string>()
const note = (events: LogEventInput[] | undefined) => {
  for (const event of events ?? []) seen.add(`${event.kind}/${event.event}`)
}

function schemaFor(kind: unknown) {
  if (kind === 'dev_review_loop') return DevReviewLoopEventSchema
  if (kind === 'role_attempt') return RoleAttemptEventSchema
  if (kind === 'handoff') return HandoffEventSchema
  throw new Error(`The Engine path emitted an event of the unexpected family ${String(kind)}`)
}

/** Asserts the emitted list is the translator's output and that every event parses against its family's schema. */
function expectValid(run: ReturnType<typeof setup>): string[] {
  expect(run.emitted.map((entry) => entry.event)).toEqual([...run.translator.produced])
  for (const { enveloped } of run.emitted) {
    const parsed = schemaFor(enveloped.kind).safeParse(enveloped)
    if (!parsed.success) throw new Error(`${String(enveloped.event)} does not parse: ${parsed.error.message}`)
  }
  note(run.translator.produced as LogEventInput[])
  // Version 1's Log is unchanged: no step logs the time it spent (`phase_time` is version 2's alone).
  const all = run.emitted.map((entry) => String(entry.event.event))
  expect(all).not.toContain('phase_time')
  return all
}

const heartbeat = 'driver_heartbeat'
const attempted = 'attempted'
const exited = 'driver_exited'
// A round's assessment, as the assess-round step records it.
const assessedRound = [
  'round_started',
  'gate_result_read',
  'verdicts_read',
  'findings_compared',
  'stop_condition_met',
  'round_ended',
  'journal_finalized'
]

describe('the Engine path writes the review loop events from the run', () => {
  test('green run', async () => {
    const run = setup()
    const outcome = await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false })
    expect(outcome.reason).toBe('completed')
    // No node writes a heartbeat or an attempt, and the exit record is the runner's, written once after the leg.
    expect(expectValid(run)).toEqual(['loop_started', ...assessedRound])
  })

  test('one revision loop-back', async () => {
    const run = setup({ assess: assessments([false, true]) })
    const outcome = await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false })
    expect(outcome.reason).toBe('completed')
    const names = expectValid(run)
    expect(names).toEqual([
      'loop_started',
      'round_started',
      'gate_result_read',
      'verdicts_read',
      'findings_compared',
      'round_ended',
      // round two
      ...assessedRound
    ])
    const secondRound = run.emitted.filter((entry) => entry.event.event === 'round_started').at(-1)
    expect(secondRound?.event.round).toBe(2)
  })

  test('a halt, then a resume', async () => {
    const control = createRunControl()
    const run = setup({
      onAction: (step) => {
        if (step === 'validate-developer-output') control.halt('stop here')
      }
    })
    run.options.control = control
    const paused = await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false })
    expect(paused.reason).toBe('paused')
    const resumed = await runLeg(
      run.translator,
      () => resumeProcessRun({ ...run.options, control: undefined }, paused.identity),
      { resumed: true }
    )
    expect(resumed.reason).toBe('completed')
    const pausedEvent = run.emitted.find((entry) => entry.event.event === 'paused')?.event
    expect(pausedEvent).toMatchObject({ reason: 'principal_item', reason_code: 'halt', round: 1 })
    const resumedEvent = run.emitted.find((entry) => entry.event.event === 'resumed')?.event
    expect(resumedEvent).toMatchObject({ by: 'principal', round: 1 })
    expect(expectValid(run)).toEqual(['paused', 'resumed', 'loop_started', ...assessedRound])
  })

  test('a fresh leg after a ruling or a usage-limit reset writes the resume its caller names, in the paused round', async () => {
    const resumesOf = async (start: { resumedBy?: 'principal' | 'driver'; resumedRound?: number }) => {
      const run = setup()
      await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false, ...start })
      return run.emitted.map((entry) => entry.event).filter((event) => event.event === 'resumed')
    }
    expect(await resumesOf({})).toEqual([])
    expect(await resumesOf({ resumedBy: 'principal', resumedRound: 4 })).toMatchObject([{ by: 'principal', round: 4 }])
    expect(await resumesOf({ resumedBy: 'driver', resumedRound: 4 })).toMatchObject([{ by: 'driver', round: 4 }])
  })

  test('gates that exhaust the revision ceiling', async () => {
    const run = setup({ gates: [1] })
    const outcome = await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false })
    expect(outcome.reason).toBe('exhausted')
    expect(expectValid(run)).toEqual(['stop_condition_met', 'paused'])
  })

  test('no node start writes a heartbeat and no agent step writes an attempt', async () => {
    const run = setup({ assess: assessments([false, true]) })
    await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false })
    expect(run.startSlices.length).toBeGreaterThan(0)
    for (const slice of run.startSlices) expect(slice).toEqual([])
    const names = run.emitted.map((entry) => String(entry.event.event))
    expect(names).not.toContain(heartbeat)
    expect(names).not.toContain(attempted)
    expect(names).not.toContain(exited)
  })

  test('the role launchers are handed no emit function, and no role may write to the Log', () => {
    const roles = createRoleLaunchers({ vendor: 'claude-code', generatedRoot: fixtureDir('log-roles-') })
    for (const launcher of Object.values(roles)) {
      expect(Object.keys(launcher).sort()).toEqual(['allowedPermissions', 'buildArgs', 'command', 'env'])
    }
    for (const role of VINAYA_LAUNCHED_ROLES) {
      const grants = loadRoleGrants(
        join(
          existsSync(resolve(import.meta.dir, '..', 'executing', role))
            ? resolve(import.meta.dir, '..', 'executing')
            : resolve(import.meta.dir, '..', 'thinking'),
          role,
          'grants.yaml'
        )
      )
      const allowed = [
        ...Object.entries(grants.tools.claude).flatMap(([tool, decision]) => (decision === 'allow' ? [tool] : [])),
        ...Object.entries(grants.tools.codex).flatMap(([tool, decision]) => (decision === 'allow' ? [tool] : [])),
        ...Object.entries(grants.tools.mcp).flatMap(([server, tools]) => [server, ...tools]),
        ...grants.shell.allow
      ]
      // `git log` reads history; a Log writer is any other grant that names the Log.
      expect(allowed.filter((name) => /\blog\b/i.test(name.replace(/\bgit log\b/g, '')))).toEqual([])
    }
  })
})

describe('the producers cover every end a run can come to', () => {
  const producers = () => createVinayaLogProducers(config)
  const names = (events: LogEventInput[] | undefined) => {
    note(events)
    return (events ?? []).map((event) => String(event.event))
  }

  test("phase_time is version 2's alone: a version 1 run's steps write none", () => {
    const steps = { 'run-mechanical-gates': { exitCode: 0, stdout: '' } } as never
    let clock = 0
    for (const [flow, expected] of [
      ['v1', []],
      [undefined, []],
      ['v2', ['phase_time', 'local_checks_run']]
    ] as const) {
      const run = createVinayaLogProducers({ ...config, ...(flow ? { flow } : {}), now: () => (clock += 10) })
      run.nodeStarted?.({ nodeId: 'run-mechanical-gates', attempt: 1 } as never)
      const produced = names(run.nodeCompleted?.({ nodeId: 'run-mechanical-gates', steps } as never))
      expect(produced.filter((name) => name === 'phase_time' || name === 'local_checks_run')).toEqual([...expected])
    }
  })

  test('a cancelled leg writes cancelled, and its exit is by signal', () => {
    const context = { outcome: { reason: 'failed', error: 'x' }, cancelled: true, steps: {} } as const
    const run = producers()
    expect(names(run.runEnded?.(context))).toEqual(['cancelled'])
    expect(run.exit(context)).toEqual({ reason: 'signal', lastDecision: 'cancel' })
  })

  test('a crash writes paused, never a round_ended, and its exit is by error', () => {
    const context = { outcome: { reason: 'failed', error: 'x' }, cancelled: false, steps: {} } as const
    const run = producers()
    const ends = run.runEnded?.(context)
    expect(names(ends)).toEqual(['paused'])
    expect(ends?.[0]?.reason_code).toBe('infrastructure')
    expect(ends?.[0]?.cause).toBe('unknown')
    expect(run.exit(context)).toEqual({ reason: 'error', lastDecision: 'error', failedStep: true })
  })

  test('a pause that is not infrastructure writes no cause', () => {
    const run = producers()
    const exhausted = run.runEnded?.({ outcome: { reason: 'exhausted' }, cancelled: false, steps: {} })
    expect(exhausted?.find((event) => event.event === 'paused')).not.toHaveProperty('cause')
    const refused = run.runEnded?.({
      outcome: { reason: 'paused', haltReason: handoffHaltReason('refusal_cap') },
      cancelled: false,
      steps: {}
    })
    expect(refused?.find((event) => event.event === 'paused')).not.toHaveProperty('cause')
  })

  test('an infrastructure pause a handoff halted carries the cause unknown', () => {
    const run = producers()
    const ended = run.runEnded?.({
      outcome: { reason: 'paused', haltReason: handoffHaltReason('infrastructure') },
      cancelled: false,
      steps: {}
    })
    const event = ended?.find((entry) => entry.event === 'paused')
    expect(event?.cause).toBe('unknown')
  })

  test('a decided infrastructure pause from a rate-limited forge read writes the cause the Engine named', () => {
    const stats = { baseHead: 'a', head: 'b', filesChanged: 0, insertions: 0, deletions: 0, wallMs: 0 }
    const state = initialLoopState(config)
    const rateLimited = new Error('API rate limit already exceeded for user ID 1')
    const cause = pauseCauseOf({ error: rateLimited })
    expect(cause).toBe('forge-rate-limit')
    const events = driverDecidedPauseEvents('loop-test', state, 1, stats, 'infrastructure', cause)
    const paused = events.find((event) => event.event === 'paused')
    expect(paused).toMatchObject({ reason_code: 'infrastructure', cause: 'forge-rate-limit' })
    const other = driverDecidedPauseEvents('loop-test', state, 1, stats, 'max_rounds').find(
      (event) => event.event === 'paused'
    )
    expect(other).not.toHaveProperty('cause')
  })

  test('a crash after a real round end closes the journal from that round and writes no second round_ended', () => {
    const [pass] = assessments([false])
    const run = producers()
    const recorded = { 'assess-round': { exitCode: 1, stdout: pass?.stdout ?? '', stderr: '' } }
    const fromAssessment = names(
      run.nodeCompleted?.({ nodeId: 'assess-round', runId: 'r', attempt: 1, steps: recorded })
    )
    expect(fromAssessment.filter((name) => name === 'round_ended')).toHaveLength(1)
    const ends = names(run.runEnded?.({ outcome: { reason: 'failed', error: 'x' }, cancelled: false, steps: recorded }))
    expect(ends).toEqual(['paused', 'journal_finalized'])
  })

  describe('the recorded round count is the highest round ended, never the number of endings', () => {
    const loopEvent = (event: Record<string, unknown>) => ({
      kind: 'dev_review_loop',
      payload: {},
      loop_id: 'l',
      ...event
    })
    const ended = (round: number, outcome: string) =>
      loopEvent({
        event: 'round_ended',
        round,
        base_head: `base-${round}`,
        head: `head-${round}`,
        files_changed: 2,
        insertions: 10,
        deletions: 1,
        wall_ms: 1000,
        outcome
      })
    const assessed = (...events: unknown[]) => ({
      'assess-round': { exitCode: 1, stdout: JSON.stringify({ decision: { type: 'develop' }, events }), stderr: '' }
    })
    /** Round 1 ends with changes requested; round 2 ends three times, twice sent back by the ready push. */
    const roundTwoThreeTimes = (run: ReturnType<typeof producers>) => {
      run.nodeCompleted?.({
        nodeId: 'assess-round',
        runId: 'r',
        attempt: 1,
        steps: assessed(ended(1, 'changes_requested'))
      })
      for (const attempt of [2, 3, 4])
        run.nodeCompleted?.({ nodeId: 'assess-round', runId: 'r', attempt, steps: assessed(ended(2, 'green')) })
    }

    test('a run whose round 2 ends three times and goes green records 2 rounds', () => {
      const run = producers()
      roundTwoThreeTimes(run)
      const close = loopEvent({
        event: 'journal_finalized',
        rounds: 4,
        total_wall_ms: 4000,
        time_to_green_ms: 4000,
        files_changed_total: 8,
        final_head: 'head-2',
        result: 'merged_ready'
      })
      const steps = {
        'publish-ready-for-merge': { exitCode: 0, stdout: JSON.stringify({ events: [close] }), stderr: '' }
      }
      const published = run.nodeCompleted?.({ nodeId: 'publish-ready-for-merge', runId: 'r', attempt: 1, steps })
      expect(names(published)).toEqual(['journal_finalized'])
      expect(published?.[0]).toMatchObject({ rounds: 2, total_wall_ms: 4000, files_changed_total: 8 })
    })

    test('a resumed process that only publishes closes on the highest round its recorded loop state names', () => {
      // A later process: its producers saw no round end, and the recorded state holds one record per ending.
      const run = producers()
      const state = {
        config: { task: 1570, maxRounds: 3, reviewers: [], models: {} },
        pending: null,
        rounds: [{ round: 1 }, { round: 2 }, { round: 2 }, { round: 2 }]
      }
      const close = loopEvent({
        event: 'journal_finalized',
        rounds: 4,
        total_wall_ms: 4000,
        time_to_green_ms: 4000,
        files_changed_total: 8,
        final_head: 'head-2',
        result: 'merged_ready'
      })
      const steps = {
        'assess-round': {
          exitCode: 0,
          stdout: JSON.stringify({ seq: 4, state, decision: { type: 'publish' }, events: [] }),
          stderr: ''
        },
        'publish-ready-for-merge': { exitCode: 0, stdout: JSON.stringify({ events: [close] }), stderr: '' }
      }
      const published = run.nodeCompleted?.({ nodeId: 'publish-ready-for-merge', runId: 'r', attempt: 1, steps })
      const closes = (published ?? []).filter((event) => event.event === 'journal_finalized')
      expect(closes).toHaveLength(1)
      expect(closes[0]).toMatchObject({ rounds: 2, total_wall_ms: 4000, files_changed_total: 8 })
    })

    test('a stopped close it writes itself names the highest round, and still adds every ending', () => {
      const run = producers()
      roundTwoThreeTimes(run)
      const ends = run.runEnded?.({ outcome: { reason: 'failed', error: 'x' }, cancelled: false, steps: {} })
      expect(names(ends)).toEqual(['paused', 'journal_finalized'])
      expect(ends?.[1]).toMatchObject({ rounds: 2, total_wall_ms: 4000, files_changed_total: 8 })
    })
  })

  test('a decided pause is not written a second time when its run fails', () => {
    const run = producers()
    const pause = JSON.stringify({
      decision: { type: 'pause', reason: 'confidence' },
      events: [{ kind: 'dev_review_loop', loop_id: 'loop-test', event: 'paused', payload: {} }]
    })
    const recorded = { 'assess-round': { exitCode: 1, stdout: pause, stderr: '' } }
    expect(
      names(run.nodeFailed?.({ nodeId: 'assess-round', runId: 'r', attempt: 1, steps: recorded, error: 'x' }))
    ).toEqual(['paused'])
    const context = { outcome: { reason: 'failed', error: 'x' }, cancelled: false, steps: recorded } as const
    expect(names(run.runEnded?.(context))).toEqual([])
    expect(run.exit(context)).toEqual({ reason: 'paused', lastDecision: 'pause(confidence)' })
  })

  describe('a pause decided by a step that logged no paused event', () => {
    const decided = (reason: string) => JSON.stringify({ decision: { type: 'pause', reason }, events: [] })
    const recordedBy = (step: string, reason: string) => ({
      [step]: { exitCode: 1, stdout: decided(reason), stderr: '' }
    })
    const pausedOf = (events: LogEventInput[] | undefined) => events?.filter((event) => event.event === 'paused') ?? []

    test.each(['ready-push', 'read-ci-once'])(
      'the %s pause is written once, with the cause its handoff noted',
      (step) => {
        const run = producers()
        const steps = recordedBy(step, 'infrastructure')
        run.legStarted?.({ resumed: false, steps: {} })
        expect(names(run.nodeCompleted?.({ nodeId: step, runId: 'r', attempt: 1, steps }))).toEqual([])
        noteHandoffCause('loop-test', 'ci-not-finished')
        const ended = run.runEnded?.({
          outcome: { reason: 'paused', haltReason: handoffHaltReason('infrastructure') },
          cancelled: false,
          steps
        })
        expect(pausedOf(ended)).toHaveLength(1)
        expect(pausedOf(ended)[0]).toMatchObject({ reason_code: 'infrastructure', cause: 'ci-not-finished' })
      }
    )

    test('a decided pause with no noted cause records unknown, and a failed step ending is written the same way', () => {
      const run = producers()
      const steps = recordedBy('read-ci-once', 'infrastructure')
      run.nodeFailed?.({ nodeId: 'read-ci-once', runId: 'r', attempt: 1, steps, error: 'x' })
      const ended = run.runEnded?.({ outcome: { reason: 'failed', error: 'x' }, cancelled: false, steps })
      expect(pausedOf(ended)).toHaveLength(1)
      expect(pausedOf(ended)[0]).toMatchObject({ reason_code: 'infrastructure', cause: 'unknown' })
    })

    test('a ready push that failed its tests is written once, with no cause', () => {
      const run = producers()
      const steps = recordedBy('ready-push', 'ready_push_failed')
      run.nodeCompleted?.({ nodeId: 'ready-push', runId: 'r', attempt: 1, steps })
      noteHandoffCause('loop-test', undefined)
      const ended = run.runEnded?.({
        outcome: { reason: 'paused', haltReason: handoffHaltReason('ready_push_failed') },
        cancelled: false,
        steps
      })
      expect(pausedOf(ended)).toHaveLength(1)
      expect(pausedOf(ended)[0]).toMatchObject({ reason_code: 'ready_push_failed' })
      expect(pausedOf(ended)[0]).not.toHaveProperty('cause')
    })

    test('a pause whose step logged its own paused event is written once', () => {
      const run = producers()
      const own = JSON.stringify({
        decision: { type: 'pause', reason: 'infrastructure' },
        events: [{ kind: 'dev_review_loop', loop_id: 'loop-test', event: 'paused', payload: {} }]
      })
      const steps = { 'read-ci-once': { exitCode: 1, stdout: own, stderr: '' } }
      expect(pausedOf(run.nodeCompleted?.({ nodeId: 'read-ci-once', runId: 'r', attempt: 1, steps }))).toHaveLength(1)
      expect(
        names(
          run.runEnded?.({
            outcome: { reason: 'paused', haltReason: handoffHaltReason('infrastructure') },
            cancelled: false,
            steps
          })
        )
      ).toEqual([])
    })

    test('a resumed leg that pauses again writes again', () => {
      const run = producers()
      const own = JSON.stringify({
        decision: { type: 'pause', reason: 'infrastructure' },
        events: [{ kind: 'dev_review_loop', loop_id: 'loop-test', event: 'paused', payload: {} }]
      })
      run.legStarted?.({ resumed: false, steps: {} })
      run.nodeCompleted?.({
        nodeId: 'read-ci-once',
        runId: 'r',
        attempt: 1,
        steps: { 'read-ci-once': { exitCode: 1, stdout: own, stderr: '' } }
      })
      // The next leg's step decides a pause and logs none: the first leg's logged event never covers it.
      run.legStarted?.({ resumed: true, steps: {} })
      const steps = recordedBy('ready-push', 'infrastructure')
      run.nodeCompleted?.({ nodeId: 'ready-push', runId: 'r', attempt: 1, steps })
      const ended = run.runEnded?.({
        outcome: { reason: 'paused', haltReason: handoffHaltReason('infrastructure') },
        cancelled: false,
        steps
      })
      expect(pausedOf(ended)).toHaveLength(1)
    })

    test('a crash with no decided pause still records unknown', () => {
      const run = producers()
      const ended = run.runEnded?.({ outcome: { reason: 'failed', error: 'x' }, cancelled: false, steps: {} })
      expect(pausedOf(ended)[0]).toMatchObject({ reason_code: 'infrastructure', cause: 'unknown' })
    })
  })

  test('a leg a handoff halted for an error ends on that pause reason', () => {
    const run = producers()
    const crashed = {
      outcome: { reason: 'paused', haltReason: handoffHaltReason('infrastructure') },
      cancelled: false,
      steps: {}
    } as const
    expect(names(run.runEnded?.(crashed))).toEqual(['paused'])
    expect(run.exit(crashed)).toEqual({ reason: 'paused', lastDecision: 'pause(infrastructure)' })
    const halted = { outcome: { reason: 'paused', haltReason: 'stop here' }, cancelled: false, steps: {} } as const
    expect(run.exit(halted)).toEqual({ reason: 'paused', lastDecision: 'pause(halt)' })
  })

  test('a decided pause the handoff halted is not written a second time', () => {
    const run = producers()
    const pause = JSON.stringify({
      decision: { type: 'pause', reason: 'escalation' },
      events: [{ kind: 'dev_review_loop', loop_id: 'loop-test', event: 'paused', payload: {} }]
    })
    const recorded = { 'assess-round': { exitCode: 1, stdout: pause, stderr: '' } }
    expect(names(run.nodeCompleted?.({ nodeId: 'assess-round', runId: 'r', attempt: 1, steps: recorded }))).toEqual([
      'paused'
    ])
    const context = {
      outcome: { reason: 'paused', haltReason: handoffHaltReason('escalation') },
      cancelled: false,
      steps: recorded
    } as const
    expect(names(run.runEnded?.(context))).toEqual([])
    expect(run.exit(context)).toEqual({ reason: 'paused', lastDecision: 'pause(escalation)' })
  })

  test('each way a leg ends names its exit', () => {
    const run = producers()
    const exit = (reason: 'completed' | 'paused' | 'exhausted') =>
      run.exit({ outcome: { reason }, cancelled: false, steps: {} })
    expect(exit('completed')).toEqual({ reason: 'finished', lastDecision: 'publish' })
    expect(exit('paused')).toEqual({ reason: 'paused', lastDecision: 'pause(halt)' })
    expect(exit('exhausted')).toEqual({ reason: 'paused', lastDecision: 'pause(max_rounds)' })
  })

  test('an agent step that fails writes no attempt', () => {
    const events = producers().nodeFailed?.({ nodeId: 'develop', runId: 'r', attempt: 2, steps: {}, error: 'x' })
    expect(events).toEqual([])
  })

  test('an unreadable assessment result produces nothing', () => {
    const recorded = { 'assess-round': { exitCode: 1, stdout: '{"decision":', stderr: '' } }
    expect(producers().nodeCompleted?.({ nodeId: 'assess-round', runId: 'r', attempt: 1, steps: recorded })).toEqual([])
  })

  test('the agent steps are the Flow agent steps', () => {
    const flowAgents: Record<string, string> = Object.fromEntries(
      steps.flatMap((step) => (step.type === 'agent' && step.role ? [[step.id, step.role]] : []))
    )
    expect(AGENT_STEP_ROLES).toEqual(flowAgents)
  })
})

describe('the deciding steps write their own rows', () => {
  const pausing = { pause: () => ({}), bindToPullRequest: () => null } as unknown as TaskInput['handoff']
  const written = (step: string, result: { exitCode: number; stdout?: string }) => {
    const events = createVinayaLogProducers(config).nodeCompleted?.({
      nodeId: step,
      runId: 'r',
      attempt: 1,
      steps: { [step]: { exitCode: result.exitCode, stdout: result.stdout ?? '', stderr: '' } }
    })
    for (const [seq, event] of (events ?? []).entries()) {
      const parsed = schemaFor(event.kind).safeParse({ ...event, ...envelope(seq) })
      if (!parsed.success) throw new Error(`${String(event.event)} does not parse: ${parsed.error.message}`)
    }
    note(events)
    return (events ?? []).map((event) => `${event.kind}/${event.event}`)
  }

  test('a reviewer with no usable review on its fresh retry writes the pause and no role attempt, its turn being a span on the run Log handle', async () => {
    const task = {
      runtimeDir: fixtureDir('log-reviewers-'),
      issueNumber: 1570,
      worktreePath: '/missing',
      loopState: initialLoopState(config),
      reviewRound: () => 1,
      handoff: pausing,
      buildVerdict: () => {
        throw new Error('no review is accepted here')
      },
      bound: { writeHeldVerdict: () => {}, discardHeldVerdicts: () => {} }
    } as unknown as TaskInput
    const manifest = buildReviewInputManifest({
      headSha: 'h',
      baseSha: 'b',
      briefContent: 'brief',
      objectivesVersion: null,
      rulingOrdinal: 0,
      policy: DEFAULT_REVIEW_POLICY
    })
    const missing = { kind: 'agent-spawn', exitCode: 0, events: [] }
    const result = await (
      createActions(task)['vinaya.validate-reviewer-outputs'] as NonNullable<ActionRegistry[string]>
    )({
      nodeId: 'validate-reviewer-outputs',
      action: 'vinaya.validate-reviewer-outputs',
      results: {
        'dispatch-reviewers': {
          kind: 'mechanical',
          exitCode: 0,
          stdout: JSON.stringify({ round: 1, attempt: 2, inputs: { manifest, objectives: [] } })
        },
        'code-review': missing,
        'security-review': missing
      } as never
    })
    expect(written('validate-reviewer-outputs', result)).toEqual([
      'dev_review_loop/stop_condition_met',
      'dev_review_loop/paused',
      'dev_review_loop/journal_finalized'
    ])
  })

  test('an approval a deciding step records before the publication writes no ready close', () => {
    const loopEvent = (event: Record<string, unknown>) => ({
      kind: 'dev_review_loop',
      payload: {},
      loop_id: 'l',
      ...event
    })
    const stdout = JSON.stringify({
      decision: { type: 'publish' },
      events: [
        loopEvent({ event: 'stop_condition_met', round: 3, condition: 'green' }),
        loopEvent({
          event: 'journal_finalized',
          rounds: 3,
          total_wall_ms: 10,
          time_to_green_ms: 10,
          files_changed_total: 1,
          final_head: 'abc',
          result: 'merged_ready'
        })
      ]
    })
    for (const step of ['validate-reviewer-outputs', 'ready-push', 'open-pull-request', 'read-ci-once'])
      expect(written(step, { exitCode: 0, stdout })).toEqual(['dev_review_loop/stop_condition_met'])
  })

  test('a red-gate turn that left work unpushed writes its one resume', async () => {
    const turn = {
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
    const task = {
      runtimeDir: fixtureDir('log-unpushed-'),
      issueNumber: 1570,
      branch: 'task/issue-1570',
      worktreePath: '/missing',
      developerContext: { knownFindingIds: [], requiredSources: [] },
      loopState: initialLoopState(config),
      reviewRound: () => 1,
      remoteHead: () => 'head-0',
      readUnpushedWork: () => ({ dirtyFiles: ['a.ts'], aheadCount: 0 }),
      bound: {
        findOpenPrForBranch: () => ({ number: 70, branch: 'task/issue-1570' }),
        readWorktreeHead: () => 'head-1'
      }
    } as unknown as TaskInput
    const sentBack = JSON.stringify({
      seq: 1,
      state: JSON.parse(encodeLoopState(initialLoopState(config))),
      sendBack: { kind: 'gate-red', headBefore: 'head-0' }
    })
    const result = await (
      createActions(task)['vinaya.validate-developer-output'] as NonNullable<ActionRegistry[string]>
    )({
      nodeId: 'validate-developer-output',
      action: 'vinaya.validate-developer-output',
      results: {
        'assess-gate': { kind: 'mechanical', exitCode: 1, stdout: sentBack },
        develop: { kind: 'agent-spawn', exitCode: 0, events: [turn] }
      } as never
    })
    expect(result.exitCode).toBe(1)
    expect(written('validate-developer-output', result)).toEqual([
      'dev_review_loop/unpushed_work_resume',
      'dev_review_loop/sent_back'
    ])
  })
})

describe('the handoff writes its rows', () => {
  test('one raised for the escalation record and one infrastructure_retry for a pause comment that took several attempts', async () => {
    const recorded = recordedHandoff()
    const events: Array<Record<string, unknown>> = []
    // The real escalation writer logs one raised event once its records are written; the stand-in does the same.
    const deps = {
      ...recorded.deps,
      writeEscalationRecord: (facts: Parameters<typeof recorded.deps.writeEscalationRecord>[0]) => {
        const record = recorded.deps.writeEscalationRecord(facts)
        events.push({
          kind: 'handoff',
          event: 'raised',
          payload: {},
          class: 'authority',
          reason: facts.reason,
          requested_decision: facts.detail ?? null
        })
        return record
      },
      log: (event: unknown) => void events.push(event as Record<string, unknown>)
    }
    recorded.postResult = { attempts: 3, posted: true }
    const runtimeDir = fixtureDir('handoff-log-')
    await createHandoff(
      {
        task: 1570,
        branch: 'task/issue-1570',
        runtimeDir,
        runId: 'r',
        agent: 'claude',
        round: () => 1,
        head: () => 'h',
        prNumber: () => 70,
        versions: () => ({ briefHash: null, objectivesVersion: null, rulingOrdinal: 0, policyDigest: 'p' }),
        halt: () => {}
      },
      config.loopId,
      deps
    ).pause({ reason: 'escalation', detail: 'needs a call' })
    expect(events.map((event) => `${event.kind}/${event.event}`)).toEqual([
      'handoff/raised',
      'dev_review_loop/infrastructure_retry'
    ])
    for (const [seq, event] of events.entries()) {
      const parsed = schemaFor(event.kind).safeParse({ ...event, ...envelope(seq) })
      if (!parsed.success) throw new Error(`${String(event.event)} does not parse: ${parsed.error.message}`)
      seen.add(`${event.kind}/${event.event}`)
    }
  })
})

describe('the Engine path writes the run lifecycle through the run Log handle', () => {
  test('a start, a pause, a resume in a new leg and an end give one run span and one pause span, and alive carries the round and phase', async () => {
    const world = createRunLifecycleWorld()
    const where = { runId: 'run-1', repository: 'atta-labs/vinaya' }
    let recorder = world.process()
    const control = createRunControl()
    const run = setup({
      onAction: (step) => {
        if (step === 'validate-developer-output') control.halt('stop here')
      },
      emit: (event) =>
        void writeRunLifecycleEvent(event as never, where, { recorder, runtimeDir: () => world.runtimeDir })
    })
    run.options.control = control
    // The runner starts the run on its handle as the first leg begins, before any step has been assessed.
    writeRunLifecycleEvent(
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: config.loopId,
        event: 'loop_started',
        task: config.task,
        policy: { max_rounds: 3, reviewers: ['code-reviewer', 'security'], models: { developer: 'opus' } }
      } as never,
      where,
      { recorder, runtimeDir: () => world.runtimeDir }
    )
    // The Developer's turn in round 2 starts it.
    writeRunLifecycleEvent(
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: config.loopId,
        event: 'round_started',
        round: 2,
        base_head: 'base'
      } as never,
      where,
      { recorder, runtimeDir: () => world.runtimeDir }
    )
    const paused = await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false })
    expect(paused.reason).toBe('paused')
    // The Engine records stage changes: the run is in review of round 2 when two minutes pass with no record.
    recorder.stageChanged({ stage: 'review', round: 2 }, where.runId)
    world.advance(121_000)
    await recorder.drain()
    const alive = world.events().filter((e) => eventNameOf(e) === 'vinaya.run.alive')
    expect(alive).toHaveLength(1)
    expect(attributeOf(alive[0], 'vinaya.round.number')).toBe(2)
    expect(attributeOf(alive[0], 'vinaya.phase.name')).toBe('review')

    // The next leg is a new process: it carries on the same run and ends the pause the first one began.
    recorder = world.process()
    const resumed = await runLeg(
      run.translator,
      () => resumeProcessRun({ ...run.options, control: undefined }, paused.identity),
      { resumed: true }
    )
    expect(resumed.reason).toBe('completed')
    await recorder.drain()

    expect(world.events().filter((e) => eventNameOf(e) === 'vinaya.run.started')).toHaveLength(1)
    const runSpans = world.spans().filter((s) => s.name.startsWith('invoke_workflow'))
    expect(runSpans).toHaveLength(1)
    expect(attributeOf(runSpans[0], 'vinaya.run.outcome')).toBe('ready')
    const pauses = world.spans().filter((s) => s.name === 'vinaya.pause')
    expect(pauses).toHaveLength(1)
    expect(attributeOf(pauses[0], 'vinaya.pause.by')).toBe('person')
    // No two run ids: every record of both legs is on the one run.
    expect(
      new Set(
        world
          .events()
          .map((e) => attributeOf(e, 'vinaya.run.id'))
          .filter(Boolean)
      )
    ).toEqual(new Set(['run-1']))
    expect(world.errors).toEqual([])
  })
})

describe('the Engine path writes rounds, review and the change through the run Log handle', () => {
  const where = { runId: 'run-1', repository: 'atta-labs/vinaya' }
  const loopStarted = {
    kind: 'dev_review_loop',
    payload: {},
    loop_id: config.loopId,
    event: 'loop_started',
    task: config.task,
    policy: { max_rounds: 3, reviewers: ['code-reviewer', 'security'], models: { developer: 'opus' } }
  }

  test('two rounds are two round spans, each with its review, and no earlier-format line carries them', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const routed: string[] = []
    const run = setup({
      assess: assessments([false, true]),
      emit: (event) => {
        if (writeRunLifecycleEvent(event as never, where, { recorder, runtimeDir: () => world.runtimeDir }))
          routed.push(String(event.event))
      }
    })
    writeRunLifecycleEvent(loopStarted as never, where, { recorder, runtimeDir: () => world.runtimeDir })
    const outcome = await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false })
    expect(outcome.reason).toBe('completed')
    await recorder.drain()

    expect(world.errors).toEqual([])
    // Every round, review and gate-read event the run emitted was written through the handle.
    for (const name of ['round_started', 'round_ended', 'gate_result_read', 'verdicts_read', 'findings_compared'])
      expect(routed.filter((n) => n === name)).toHaveLength(2)
    expect(
      world
        .spans()
        .filter((s) => s.name.startsWith('vinaya.round'))
        .map((s) => s.name)
        .sort()
    ).toEqual(['vinaya.round 1', 'vinaya.round 2'])
    const names = world.events().map(eventNameOf)
    expect(names.filter((n) => n === 'vinaya.review.verdicts')).toHaveLength(2)
    expect(names.filter((n) => n === 'vinaya.checks.read')).toHaveLength(2)
    expect(names.filter((n) => n === 'vinaya.review.findings_compared')).toHaveLength(2)
  })

  test('a round the first leg opened and a later leg ended is one round span', async () => {
    const world = createRunLifecycleWorld()
    let recorder = world.process()
    const control = createRunControl()
    const run = setup({
      onAction: (step) => {
        if (step === 'validate-developer-output') control.halt('stop here')
      },
      emit: (event) =>
        void writeRunLifecycleEvent(event as never, where, { recorder, runtimeDir: () => world.runtimeDir })
    })
    run.options.control = control
    // The first leg starts the run on its handle with round 1 open, then halts before the round is assessed.
    writeRunLifecycleEvent(loopStarted as never, where, { recorder, runtimeDir: () => world.runtimeDir })
    writeRunLifecycleEvent(
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: config.loopId,
        event: 'round_started',
        round: 1,
        base_head: 'base'
      } as never,
      where,
      { recorder, runtimeDir: () => world.runtimeDir }
    )
    const paused = await runLeg(run.translator, () => startProcessRun(run.options), { resumed: false })
    expect(paused.reason).toBe('paused')
    await recorder.drain()

    // The next leg is a new process: it ends the round the first one opened.
    recorder = world.process()
    const resumed = await runLeg(
      run.translator,
      () => resumeProcessRun({ ...run.options, control: undefined }, paused.identity),
      { resumed: true }
    )
    expect(resumed.reason).toBe('completed')
    await recorder.drain()

    const rounds = world.spans().filter((s) => s.name === 'vinaya.round 1')
    expect(rounds).toHaveLength(1)
    expect(attributeOf(rounds[0], 'vinaya.round.outcome')).toBe('green')
    expect(world.errors).toEqual([])
  })
})

describe("the Engine path writes the loop's own checks through the run Log handle", () => {
  const where = { runId: 'run-1', repository: 'atta-labs/vinaya' }
  const loopEvent = (fields: Record<string, unknown>) =>
    ({ kind: 'dev_review_loop', payload: {}, loop_id: config.loopId, ...fields }) as never
  const nanos = (span: any, key: 'startTimeUnixNano' | 'endTimeUnixNano'): bigint => BigInt(span[key])

  test('local checks, a CI read and a rerun are checks spans with their own time, and no earlier-format line', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const options = { recorder, runtimeDir: () => world.runtimeDir }
    const written = [
      loopEvent({ event: 'loop_started', task: config.task, policy: { max_rounds: 3, reviewers: [], models: {} } }),
      loopEvent({ event: 'local_checks_run', round: 1, head: 'abc', passed: false, wall_ms: 1500 }),
      loopEvent({
        event: 'ready_push',
        round: 1,
        head: 'abc',
        outcome: 'passed',
        selected: 3,
        failed: 0,
        rerun: true,
        wall_ms: 4000
      }),
      loopEvent({
        event: 'failed_tests_rerun',
        round: 1,
        head: 'abc',
        rerun_of: 'def',
        failed_files: 1,
        affected_files: 2,
        full_count: 9
      }),
      loopEvent({
        event: 'ci_result_read',
        round: 1,
        pr: 7,
        head: 'abc',
        conclusion: 'red',
        failing_checks: ['lint'],
        wait_ms: 2000
      })
    ].map((event) => writeRunLifecycleEvent(event, where, options))
    // Every one of them was written through the handle: no earlier-format line is left to write.
    expect(written).toEqual([true, true, true, true, true])
    await recorder.drain()
    expect(world.errors).toEqual([])

    const spans = world.spans().filter((s) => s.name.startsWith('vinaya.checks'))
    expect(spans.map((s) => s.name).sort()).toEqual(['vinaya.checks ci', 'vinaya.checks local', 'vinaya.checks rerun'])
    const local = spans.find((s) => s.name === 'vinaya.checks local')
    expect(attributeOf(local, 'vinaya.result')).toBe('failed')
    expect(nanos(local, 'endTimeUnixNano') - nanos(local, 'startTimeUnixNano')).toBe(1_500_000_000n)
    const ci = spans.find((s) => s.name === 'vinaya.checks ci')
    expect(attributeOf(ci, 'vinaya.result')).toBe('red')
    expect(attributeOf(ci, 'vinaya.checks.wait_ms')).toBe(2000)
    expect(nanos(ci, 'endTimeUnixNano') - nanos(ci, 'startTimeUnixNano')).toBe(2_000_000_000n)
    const rerun = spans.find((s) => s.name === 'vinaya.checks rerun')
    expect(attributeOf(rerun, 'vinaya.checks.rerun_failed')).toBe(1)
    expect(attributeOf(rerun, 'vinaya.checks.rerun_affected')).toBe(2)
    expect(attributeOf(rerun, 'vinaya.checks.rerun_total')).toBe(9)
    expect(nanos(rerun, 'endTimeUnixNano') - nanos(rerun, 'startTimeUnixNano')).toBe(4_000_000_000n)
  })

  test('a CI read with a conclusion the Log does not know writes nothing', () => {
    const world = createRunLifecycleWorld()
    const options = { recorder: world.process(), runtimeDir: () => world.runtimeDir }
    writeRunLifecycleEvent(
      loopEvent({ event: 'ci_result_read', round: 1, pr: 7, head: 'abc', conclusion: 'unpushed', wait_ms: 1 }),
      where,
      options
    )
    expect(world.spans().filter((s) => s.name.startsWith('vinaya.checks'))).toEqual([])
  })
})

describe('every produced row has a producer that wrote it', () => {
  test('each event a produced row names was written by a run or a producer above', () => {
    // The run's liveness is the Log handle's own alive; the runner writes only the exit record, which its own suite runs.
    const missing = LOG_INVENTORY.flatMap((row) =>
      row.status === 'produced' && !row.from.startsWith('the runner')
        ? row.events.map((event) => `${row.family}/${event}`)
        : []
    ).filter((name) => !seen.has(name))
    expect(missing).toEqual([])
  })
})

describe('version 1 Log compatibility', () => {
  test('review-round markers leave the version 1 Log bytes unchanged', () => {
    for (const flow of [undefined, 'v1']) {
      const producer = createVinayaLogProducers({ loopId: 'compatibility', task: 7, flow })
      const steps = {
        'build-revision-handoff': {
          exitCode: 0,
          stdout: '',
          stderr: encodeExecutionRound({ round: 2, advancedBy: 'build-revision-handoff' })
        }
      }
      producer.nodeStarted?.({ nodeId: 'develop', attempt: 3, runId: 'run', steps })
      const bytes = JSON.stringify([
        ...producer.legStarted!({ resumed: true, steps }),
        ...producer.runEnded!({ outcome: { reason: 'failed' }, cancelled: true, steps })
      ])
      expect(bytes).toBe(
        '[{"kind":"dev_review_loop","payload":{},"loop_id":"compatibility","event":"resumed","round":3,"by":"principal"},{"kind":"dev_review_loop","payload":{},"loop_id":"compatibility","event":"cancelled","round":3,"by":"principal"}]'
      )
    }
  })
})

describe('a resumed event carries the ruling kind', () => {
  const producer = () => createVinayaLogProducers({ loopId: 'kind', task: 7, flow: 'v2' })

  test('a leg begun with a ruling kind writes it on the resumed event', () => {
    const events = producer().legStarted!({
      resumed: true,
      resumedBy: 'principal',
      resumedRound: 2,
      resumedRulingKind: 'send-back',
      steps: {}
    })
    expect(events).toEqual([
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'kind',
        event: 'resumed',
        round: 2,
        by: 'principal',
        ruling_kind: 'send-back'
      }
    ] as never)
  })

  test('a leg begun without one writes the event unchanged', () => {
    const events = producer().legStarted!({ resumed: true, resumedBy: 'driver', resumedRound: 2, steps: {} })
    expect(JSON.stringify(events)).toBe(
      '[{"kind":"dev_review_loop","payload":{},"loop_id":"kind","event":"resumed","round":2,"by":"driver"}]'
    )
  })
})

describe('loop_started names the task title', () => {
  const title = '[brain-v1] 3 — A loop records its task title'
  const gate: Observations = { kind: 'gate', round: 1, green: true, stats: stats(1) }
  const loopStarted = (events: readonly unknown[]) =>
    events.find((event) => (event as { event?: unknown }).event === 'loop_started') as
      | Record<string, unknown>
      | undefined
  const expectParses = (event: Record<string, unknown> | undefined) => {
    const parsed = DevReviewLoopEventSchema.safeParse({ ...event, ...envelope(0) })
    if (!parsed.success) throw new Error(`loop_started does not parse: ${parsed.error.message}`)
  }

  test('a loop that starts with a title records it', () => {
    const started = loopStarted(assessRound(initialLoopState({ ...config, title }), gate).events)
    expect(started).toMatchObject({ event: 'loop_started', task: 1570, title })
    expectParses(started)
  })

  test('a loop whose Issue read gave no title records none', () => {
    const started = loopStarted(assessRound(initialLoopState(config), gate).events)
    expect(started).toBeDefined()
    expect(started && 'title' in started).toBe(false)
    expectParses(started)
  })

  test('a restarted leg names the title its recorded loop state kept', () => {
    const recorded = (state: LoopState) => ({
      'assess-gate': {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          seq: 1,
          state: JSON.parse(encodeLoopState(state)),
          decision: { type: 'dispatch_reviewers' },
          events: [
            {
              kind: 'dev_review_loop',
              payload: {},
              loop_id: 'loop-test',
              event: 'round_started',
              round: 1,
              base_head: 'base-1'
            }
          ]
        })
      }
    })
    const restart = (state: LoopState) => {
      const producer = createVinayaLogProducers(config)
      producer.legStarted!({ resumed: true, steps: {} })
      return producer.nodeCompleted!({ nodeId: 'assess-gate', runId: 'r', attempt: 1, steps: recorded(state) }) ?? []
    }

    const titled = loopStarted(restart(initialLoopState({ ...config, title })))
    expect(titled).toMatchObject({ event: 'loop_started', task: 1570, title })
    expectParses(titled)

    // A state recorded before the title existed restarts with no title, as before.
    const untitled = loopStarted(restart(initialLoopState(config)))
    expect(untitled).toBeDefined()
    expect(untitled && 'title' in untitled).toBe(false)
    expectParses(untitled)
  })

  test('a restarted leg carries the task facts its recorded loop state kept, and a state without them none', () => {
    const taskStart = {
      tracker: 'github',
      url: 'https://github.com/acme/repo/issues/1570',
      group: 'brain-v1',
      milestone: 'Brain',
      sources: ['docs/a.md', 'docs/b.md']
    }
    const recorded = (state: LoopState) => ({
      'assess-gate': {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          seq: 1,
          state: JSON.parse(encodeLoopState(state)),
          decision: { type: 'dispatch_reviewers' },
          events: [
            {
              kind: 'dev_review_loop',
              payload: {},
              loop_id: 'loop-test',
              event: 'round_started',
              round: 1,
              base_head: 'b'
            }
          ]
        })
      }
    })
    const restart = (state: LoopState) => {
      const producer = createVinayaLogProducers(config)
      producer.legStarted!({ resumed: true, steps: {} })
      return producer.nodeCompleted!({ nodeId: 'assess-gate', runId: 'r', attempt: 1, steps: recorded(state) }) ?? []
    }
    const kept = loopStarted(restart(initialLoopState({ ...config, taskStart })))
    expect(kept).toMatchObject(taskStart)
    expectParses(kept)
    const none = loopStarted(restart(initialLoopState(config)))
    for (const key of ['tracker', 'url', 'group', 'milestone', 'sources']) expect(none && key in none).toBe(false)
    expectParses(none)
  })
})

describe("the reviewer-output step removes a round's copies once no attempt follows", () => {
  const manifest = buildReviewInputManifest({
    headSha: 'h',
    baseSha: 'b',
    briefContent: 'brief',
    objectivesVersion: null,
    rulingOrdinal: 0,
    policy: DEFAULT_REVIEW_POLICY
  })
  const review = (role: 'code-reviewer' | 'security-reviewer') => ({
    kind: 'agent-spawn',
    exitCode: 0,
    events: [
      {
        reviewResult: {
          schemaVersion: 1,
          role,
          status: 'completed',
          headSha: manifest.headSha,
          manifestDigest: manifestDigest(manifest),
          summary: 'ok',
          findings: [],
          objectiveResults: []
        }
      }
    ]
  })
  const missing = { kind: 'agent-spawn', exitCode: 0, events: [] }

  /** A round folder holding every copy of the round and a record beside them. */
  function round() {
    const runtimeDir = fixtureDir('log-copies-')
    const copies = [
      reviewerCandidateDir(runtimeDir, 1570, 1),
      reviewerScratchDir(runtimeDir, 1570, 1, 'reviewer'),
      reviewerScratchDir(runtimeDir, 1570, 1, 'security'),
      reviewerScratchDir(runtimeDir, 1570, 1, 'reviewer', 2)
    ]
    for (const dir of copies) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'a.txt'), 'a')
    }
    const folder = resolve(copies[0]!, '..')
    const record = join(folder, 'report.txt')
    writeFileSync(record, 'kept')
    return { runtimeDir, copies, folder, record }
  }

  async function answer(runtimeDir: string, attempt: number, code: unknown, current = manifest) {
    const task = {
      runtimeDir,
      issueNumber: 1570,
      worktreePath: '/missing',
      loopState: initialLoopState(config),
      reviewRound: () => 1,
      currentManifest: () => current,
      handoff: { pause: () => ({}), bindToPullRequest: () => null },
      buildVerdict: (role: string) => ({
        observation: { role, verdict: 'APPROVE', findings: [] },
        rendered: `held ${role}`
      }),
      bound: { writeHeldVerdict: () => {}, discardHeldVerdicts: () => {} }
    } as unknown as TaskInput
    const result = await (
      createActions(task)['vinaya.validate-reviewer-outputs'] as NonNullable<ActionRegistry[string]>
    )({
      nodeId: 'validate-reviewer-outputs',
      action: 'vinaya.validate-reviewer-outputs',
      results: {
        'dispatch-reviewers': {
          kind: 'mechanical',
          exitCode: 0,
          stdout: JSON.stringify({ round: 1, attempt, inputs: { manifest, objectives: [] } })
        },
        'code-review': code,
        'security-review': review('security-reviewer')
      } as never
    })
    return (JSON.parse(result.stdout ?? '{}') as { next: string }).next
  }

  const answers = [
    ['an accepted round', 'hold', 1, review('code-reviewer'), manifest],
    ['a round whose inputs moved', 'redispatch', 1, review('code-reviewer'), { ...manifest, baseSha: 'moved' }],
    ['a second missing review', 'pause', 2, missing, manifest],
    ['a first missing review', 'retry', 1, missing, manifest]
  ] as const
  for (const [what, next, attempt, code, current] of answers)
    test(`removes the round's copies on every answer but retry: ${what}`, async () => {
      const { runtimeDir, copies, record } = round()
      expect(await answer(runtimeDir, attempt, code, current)).toBe(next)
      expect(copies.map((dir) => existsSync(dir))).toEqual(copies.map(() => next === 'retry'))
      expect(readFileSync(record, 'utf8')).toBe('kept')
    })

  test("removes the round's copies on every answer but retry: a copy that cannot be removed leaves the answer", async () => {
    const { runtimeDir, copies, folder } = round()
    // A round folder that takes no write keeps its entries, whatever is asked of them.
    chmodSync(folder, 0o500)
    try {
      expect(await answer(runtimeDir, 1, review('code-reviewer'))).toBe('hold')
      expect(existsSync(copies[0]!)).toBe(true)
    } finally {
      chmodSync(folder, 0o700)
    }
  })
})

// ---------------------------------------------------------------------------
// Why a round was sent back

describe('a round sent back writes one record with its cause', () => {
  type Sent = { event: string; round: number; cause: string; tests?: unknown[]; tests_omitted?: number }
  const result = (value: unknown, exitCode = 0) => ({ exitCode, stdout: JSON.stringify(value), stderr: '' })
  const sending = (seq: number, kind: string, decision = 'develop') =>
    result({ seq, sendBack: { kind }, decision: { type: decision }, events: [] }, 1)
  const sentBy = (events: LogEventInput[] | undefined): Sent[] =>
    (events ?? []).filter((event) => event.event === 'sent_back') as unknown as Sent[]
  const complete = (
    steps: Record<string, { exitCode: number; stdout: string; stderr: string }>,
    nodeId = 'assess-gate',
    producer = createVinayaLogProducers(config),
    prior?: Record<string, { exitCode: number; stdout: string; stderr: string }>
  ) => sentBy(producer.nodeCompleted?.({ nodeId, runId: 'r', attempt: 1, steps, ...(prior ? { prior } : {}) }))

  /** The recorded results of a round whose tests ran and whose two reviews were returned. */
  const reviewed = (failures: Array<Record<string, unknown>>, verdict = 'APPROVE', extra = {}) => {
    const [first, ...others] = failures
    const review = (role: string, returned: string) => ({
      observation: { role, verdict: returned, objectives: [], findings: [] }
    })
    return {
      'dispatch-reviewers': result({ round: 1, attempt: 1, inputs: { manifest: { headSha: 'h' } } }),
      'run-round-tests': result({
        round: 1,
        head: 'h',
        result: {
          outcome: first ? 'failed' : 'passed',
          ...(first ? { firstFailure: first, otherFailures: others } : {}),
          ...extra
        }
      }),
      'validate-reviewer-outputs': result({
        round: 1,
        next: 'hold',
        accepted: { reviewer: review('reviewer', verdict), security: review('security', 'PASS') }
      }),
      'assess-round': sending(4, 'review')
    }
  }
  const failure = (test: string, extra: Record<string, unknown> = {}) => ({
    test,
    location: `${test}:1`,
    excerpt: 'error: SECRET-OUTPUT',
    names: ['SECRET-CASE'],
    changed: false,
    atHead: { attempts: [{ outcome: 'passed' }, { outcome: 'failed' }] },
    ...extra
  })

  test('every kind the loop knows of a round sent back gives its cause', () => {
    const source = readFileSync(join(processFolder, 'executing/actions.ts'), 'utf8')
    const union = /export type SendBackKind =([\s\S]*?)\n\n/.exec(source)?.[1] ?? ''
    const kinds = [...union.matchAll(/'([a-z-]+)'/g)].map((match) => match[1] as string)
    expect(kinds.length).toBeGreaterThan(0)
    expect(Object.keys(SEND_BACK_CAUSE_OF).sort()).toEqual(kinds.sort())
    for (const kind of kinds.filter((kind) => kind !== 'gate-red'))
      expect(complete({ 'assess-gate': sending(1, kind) })[0]?.cause).toBe(
        SEND_BACK_CAUSE_OF[kind as keyof typeof SEND_BACK_CAUSE_OF]
      )
    expect(complete({ 'assess-gate': sending(1, 'something-new') })[0]?.cause).toBe('unknown')
  })

  test('a red gate sent back is told apart: local checks, the code host, or work not pushed', () => {
    const gate = (exitCode: number) => ({ exitCode, stdout: '', stderr: '' })
    const causeAfter = (steps: Record<string, { exitCode: number; stdout: string; stderr: string }>) =>
      complete({ ...steps, 'assess-gate': sending(1, 'gate-red') })[0]?.cause
    expect(causeAfter({ 'run-mechanical-gates': gate(1) })).toBe('local-checks')
    const ci = (conclusion: string) => ({
      'run-mechanical-gates': gate(0),
      'read-forge-ci': result({ round: 1, head: 'h', conclusion, failing: [] })
    })
    expect(causeAfter(ci('red'))).toBe('red-ci')
    expect(causeAfter(ci('unpushed'))).toBe('no-result')
  })

  test('each step that keeps loop state writes a record for a result that has it sent back', () => {
    for (const step of STATE_STEPS) {
      const records = complete({ [step]: sending(1, 'conflict') }, step)
      expect(records.map((record) => record.cause)).toEqual(['conflict'])
    }
  })

  test('a pause that only carries an earlier send-back is not sent back again', () => {
    for (const step of ['validate-developer-output', 'prove-conflict-repair'])
      expect(complete({ [step]: sending(2, 'correction', 'pause') }, step)).toEqual([])
  })

  test('a step completed again, in a restarted process too, is not sent back a second time', () => {
    const steps = { 'assess-gate': sending(3, 'conflict') }
    const producer = createVinayaLogProducers(config)
    expect(complete(steps, 'assess-gate', producer)).toHaveLength(1)
    expect(complete(steps, 'assess-gate', producer)).toEqual([])
    expect(complete(steps, 'assess-gate', createVinayaLogProducers(config), steps)).toEqual([])
  })

  test('the recorded results of an earlier process reach the producer, so the step sent back is not written twice', async () => {
    const recorded = sending(3, 'conflict')
    const written: LogEventInput[] = []
    const translator = createLogTranslator(createVinayaLogProducers(config), (event) => written.push(event))
    const actions = recordingActions({ step: async () => recorded }, translator)
    translator.onEvent({ type: 'node:start', nodeId: 'assess-gate', runId: 'r' } as never)
    await actions.step?.({ nodeId: 'assess-gate', results: { 'assess-gate': recorded } } as never)
    translator.onEvent({ type: 'node:complete', nodeId: 'assess-gate', runId: 'r' } as never)
    expect(sentBy(written)).toEqual([])
  })

  test('the round of a record is the one sent back, also when the step has opened the next one', () => {
    let round = 2
    const producer = createVinayaLogProducers({ ...config, reviewRound: () => round })
    producer.nodeStarted?.({ nodeId: 'ready-push', runId: 'r', attempt: 1, steps: {} })
    round = 3
    expect(complete({ 'ready-push': sending(1, 'ready-refused') }, 'ready-push', producer)[0]).toMatchObject({
      round: 2,
      cause: 'refused-push'
    })
  })

  test('a red round test sent back beside two approvals has the test as its cause', () => {
    const [record] = complete(reviewed([failure('a.test.ts')]), 'assess-round')
    expect(record).toMatchObject({ cause: 'round-test' })
  })

  test('a red round test sent back beside a remark of a reviewer keeps the remark as cause and names the tests', () => {
    const [record] = complete(reviewed([failure('a.test.ts')], 'REQUEST CHANGES'), 'assess-round')
    expect(record?.cause).toBe('review-remark')
    expect(record?.tests).toHaveLength(1)
  })

  test('each test of a round sent back says whether the task changed it and how its runs alone ended', () => {
    const [record] = complete(
      reviewed([failure('a.test.ts'), failure('b.test.ts', { changed: true, atHead: undefined })]),
      'assess-round'
    )
    expect(record?.tests).toEqual([
      { file: 'a.test.ts', changed: false, runs: 2, passed: 1, failed: 1 },
      { file: 'b.test.ts', changed: true, runs: 0, passed: 0, failed: 0 }
    ])
  })

  test('eleven failing files of a round sent back name ten and count one, with no output or error text', () => {
    const [record] = complete(reviewed(Array.from({ length: 11 }, (_, i) => failure(`t${i}.test.ts`))), 'assess-round')
    expect(record?.tests).toHaveLength(10)
    expect(record?.tests_omitted).toBe(1)
    expect(JSON.stringify(record)).not.toContain('SECRET')
  })

  test('of two records of rounds sent back after one review, the first recorded is written first', () => {
    const producer = createVinayaLogProducers(config)
    const written = [
      ...complete({ 'ready-push': sending(1, 'ready-refused') }, 'ready-push', producer),
      ...complete({ 'assess-gate': sending(2, 'correction') }, 'assess-gate', producer)
    ]
    expect(written.map((record) => record.cause)).toEqual(['refused-push', 'no-result'])
  })

  test('a failing write of a record sent back leaves the result of the loop as it was', async () => {
    const recorded = sending(1, 'conflict')
    const translator = createLogTranslator(createVinayaLogProducers(config), () => {
      throw new Error('disk full')
    })
    const actions = recordingActions({ step: async () => recorded }, translator)
    translator.onEvent({ type: 'node:start', nodeId: 'assess-gate', runId: 'r' } as never)
    expect(await actions.step?.({ nodeId: 'assess-gate', results: {} } as never)).toEqual(recorded)
    expect(() =>
      translator.onEvent({ type: 'node:complete', nodeId: 'assess-gate', runId: 'r' } as never)
    ).not.toThrow()
  })
})

describe('a round sent back after a fresh run generation', () => {
  test('a later generation sent back numbers its records again and each is written, on its own results', async () => {
    const written: Array<Record<string, unknown>> = []
    const translator = createLogTranslator(createVinayaLogProducers(config), (event) =>
      written.push(event as unknown as Record<string, unknown>)
    )
    const gate = (exitCode: number) => ({ exitCode, stdout: '', stderr: '' })
    const ran = async (runId: string, nodeId: string, result: object, results: object) => {
      const actions = recordingActions({ step: async () => result as never }, translator)
      translator.onEvent({ type: 'node:start', nodeId, runId } as never)
      await actions.step?.({ nodeId, results } as never)
      translator.onEvent({ type: 'node:complete', nodeId, runId } as never)
    }
    const sending = (seq: number, kind: string) => ({
      exitCode: 1,
      stdout: JSON.stringify({ seq, sendBack: { kind }, decision: { type: 'develop' }, events: [] }),
      stderr: ''
    })

    await ran('run-g1', 'run-mechanical-gates', gate(1), {})
    await ran('run-g1', 'assess-gate', sending(8, 'conflict'), {})
    const ci = {
      exitCode: 0,
      stdout: JSON.stringify({ round: 1, head: 'h', conclusion: 'red', failing: [] }),
      stderr: ''
    }
    await ran('run-g2', 'assess-gate', sending(1, 'gate-red'), { 'read-forge-ci': ci })

    expect(written.filter((event) => event.event === 'sent_back').map((event) => event.cause)).toEqual([
      'conflict',
      'red-ci'
    ])
  })
})

describe('the words of a return are kept', () => {
  /** A producer whose kept words go to `runtimeDir`, and one step result completed on it. */
  const returning = (runtimeDir: string) => {
    const producers = createVinayaLogProducers({
      loopId: 'loop-1',
      task: 7,
      keepWords: (words) => keepRunWords(runWordsPath(runtimeDir, 7), { ...words, runId: 'log-run' })
    })
    return (nodeId: string, record: object, prior?: object) =>
      producers.nodeCompleted?.({
        nodeId,
        runId: 'task-7',
        steps: { [nodeId]: { exitCode: 1, stdout: JSON.stringify({ seq: 1, ...record }), stderr: '' } },
        ...(prior === undefined ? {} : { prior })
      } as never) ?? []
  }
  const keptAfter = (nodeId: string, record: object) => {
    const runtimeDir = fixtureDir('return-words-')
    const events = returning(runtimeDir)(nodeId, record)
    expect(events.map((event) => event.event)).toContain('sent_back')
    return { kept: readRunWords(runtimeDir), events: JSON.stringify(events) }
  }

  for (const [name, nodeId, sendBack] of [
    [
      'a push refused by a check without an answer',
      'ready-push',
      { kind: 'ready-refused', detail: 'GitHub gave no answer to the coherence check' }
    ],
    ['a red check on the code host', 'read-ci-once', { kind: 'ci-red', detail: 'the lint check-run failed' }],
    [
      'a conflict repair that is not proven',
      'prove-conflict-repair',
      { kind: 'conflict', files: ['a.ts'], detail: 'The merge is not proven: the tip is not included.' }
    ]
  ] as const)
    test(`${name} leaves one line with the text its record holds, and no event holds it`, () => {
      const { kept, events } = keptAfter(nodeId, { sendBack })
      expect(kept).toEqual([
        expect.objectContaining({ runId: 'log-run', type: 'return', kind: sendBack.kind, text: sendBack.detail })
      ])
      expect(events).not.toContain(sendBack.detail)
    })

  test('a conflict found before the publication leaves one that names its files', () => {
    const { kept, events } = keptAfter('check-publish-mergeability', {
      sendBack: { kind: 'conflict', files: ['src/one.ts', 'src/two.ts'] }
    })
    expect(kept.map((w) => w.text)).toEqual(['the files in conflict: src/one.ts, src/two.ts'])
    expect(events).not.toContain('src/one.ts')
  })

  test('a failed live check leaves its reason', () => {
    const { kept, events } = keptAfter('run-live-checks', {
      sendBack: { kind: 'live-red' },
      withdrawal: 'the live check failed on it: the agent did not sign in',
      failures: [{ command: 'bun live', detail: 'exit 1', tail: null }]
    })
    expect(kept.map((w) => w.text)).toEqual(['the live check failed on it: the agent did not sign in'])
    expect(events).not.toContain('did not sign in')
  })

  test('a rejected answer leaves its failures', () => {
    const { kept } = keptAfter('validate-developer-output', {
      sendBack: { kind: 'correction', failures: ['summary: missing', 'confidence: not a number'] }
    })
    expect(kept.map((w) => w.text)).toEqual(['summary: missing\nconfidence: not a number'])
  })

  test('a return for review remarks leaves its kind alone', () => {
    const { kept } = keptAfter('assess-round', { sendBack: { kind: 'review' } })
    expect(kept).toEqual([expect.objectContaining({ kind: 'review' })])
    expect(kept[0]).not.toHaveProperty('text')
    expect(kept[0]).not.toHaveProperty('notKept')
  })

  test('the same step result completed again, also after a restart, leaves no second line', () => {
    const runtimeDir = fixtureDir('return-words-')
    const record = { sendBack: { kind: 'ci-red', detail: 'red' } }
    const first = returning(runtimeDir)
    first('read-ci-once', record)
    first('read-ci-once', record)
    // A restarted process, with and without the recorded result of the step.
    returning(runtimeDir)('read-ci-once', record)
    returning(runtimeDir)('read-ci-once', record, {
      'read-ci-once': { stdout: JSON.stringify({ seq: 1, ...record }) }
    })
    expect(readRunWords(runtimeDir)).toHaveLength(1)
  })

  test('a run that starts over keeps its return, though its run ids and sequence number repeat', () => {
    const runtimeDir = fixtureDir('return-words-')
    const from = (loopId: string, detail: string) =>
      returning(runtimeDir)('read-ci-once', { state: { config: { loopId } }, sendBack: { kind: 'ci-red', detail } })
    from('first-checkpoint', 'red before')
    from('second-checkpoint', 'red after')
    from('second-checkpoint', 'red after')
    expect(readRunWords(runtimeDir).map((w) => w.text)).toEqual(['red before', 'red after'])
  })

  test('a writer that throws leaves the event as it is', () => {
    const producers = createVinayaLogProducers({
      loopId: 'loop-1',
      task: 7,
      keepWords: () => {
        throw new Error('no room')
      }
    })
    const events = producers.nodeCompleted?.({
      nodeId: 'read-ci-once',
      runId: 'task-7',
      steps: { 'read-ci-once': { stdout: JSON.stringify({ seq: 1, sendBack: { kind: 'ci-red', detail: 'x' } }) } }
    } as never)
    expect(events?.map((event) => event.event)).toEqual(['sent_back'])
  })
})

// ---------------------------------------------------------------------------
// The outcome a round ends with

const roundOutcomes = (events: readonly { event: string }[]) =>
  events.flatMap((event) => (event.event === 'round_ended' ? [(event as unknown as { outcome: string }).outcome] : []))

/** The loop events schema-checked as the Log takes them, so an outcome the schema lacks fails here. */
const roundEndedValid = (events: readonly { event: string }[]) =>
  events
    .filter((event) => event.event === 'round_ended')
    .every((event) => DevReviewLoopEventSchema.safeParse({ ...envelope(1), ...event }).success)

describe('a round a pause of the loop ends is recorded as stopped', () => {
  test.each([
    ['a Developer turn the loop cannot accept', 'no_push', undefined],
    ['a Developer that stalled while a check was red', 'infrastructure', { siteCause: 'developer-stalled' }],
    ['checks red only because the default branch is red', 'infrastructure', { defaultBranchRed: true }],
    ['a conflict the Developer did not resolve', 'infrastructure', { siteCause: 'conflict-unresolved' }],
    ['review inputs that changed under the reviewers', 'objectives_changed', undefined],
    ['a reviewer that delivered no review', 'infrastructure', { error: new Error('no review') }]
  ] as const)('%s', (_what, reason, facts) => {
    const cause = facts === undefined ? undefined : pauseCauseOf(facts)
    const events = driverDecidedPauseEvents('loop-test', initialLoopState(config), 1, stats(1), reason, cause)
    expect(roundOutcomes(events)).toEqual(['stopped'])
    expect(roundEndedValid(events)).toBe(true)
  })
})

describe('a judged round keeps its outcome', () => {
  const gate = (round: number, green: boolean, failure?: string): Observations => ({
    kind: 'gate',
    round,
    green,
    stats: stats(round),
    ...(round > 1 ? { confidence: { value: 90 } } : {}),
    ...(failure === undefined ? {} : { failure })
  })
  const verdictsAt = (round: number, approve: boolean) => ({ ...verdicts(approve), round }) as Observations
  const escalated = (round: number): Observations => ({
    kind: 'verdicts',
    round,
    verdicts: [{ role: 'reviewer', verdict: 'ESCALATE', objectives: [], findings: [] }]
  })

  test.each([
    ['requested changes', config, [gate(1, true), verdictsAt(1, false)], 'changes_requested'],
    ['failed checks', config, [gate(1, false, 'check test failed')], 'changes_requested'],
    ['approved', config, [gate(1, true), verdictsAt(1, true)], 'green'],
    ['escalated', config, [gate(1, true), escalated(1)], 'escalated'],
    ['the round limit', { ...config, maxRounds: 1 }, [gate(1, true), verdictsAt(1, false)], 'changes_requested']
  ] as const)('%s', (_what, loopConfig, observations, outcome) => {
    let state: LoopState = initialLoopState({ ...loopConfig })
    const events = observations.flatMap((observation) => {
      const assessed = assessRound(state, observation)
      state = assessed.state
      return assessed.events
    })
    expect(roundOutcomes(events)).toEqual([outcome])
    expect(roundEndedValid(events)).toBe(true)
  })
})

describe('a paused and resumed run counts its rounds as before', () => {
  test('the pause changes no loop state, and the resumed run takes the same round again', () => {
    let state: LoopState = initialLoopState(config)
    for (const observation of [
      { kind: 'gate', round: 1, green: true, stats: stats(1) },
      { ...verdicts(false), round: 1 }
    ] as Observations[])
      state = assessRound(state, observation).state
    const before = encodeLoopState(state)

    const pause = driverDecidedPauseEvents('loop-test', state, 2, stats(2), 'infrastructure')
    expect(encodeLoopState(state)).toBe(before)
    expect(pause.find((event) => event.event === 'journal_finalized')).toMatchObject({ rounds: 2 })

    const run = createVinayaLogProducers(config)
    const steps = {
      'assess-round': {
        exitCode: 1,
        stdout: JSON.stringify({ decision: { type: 'pause', reason: 'infrastructure' }, events: pause }),
        stderr: ''
      }
    }
    const logged = run.nodeCompleted?.({ nodeId: 'assess-round', runId: 'r', attempt: 1, steps }) ?? []
    expect(logged.find((event) => event.event === 'journal_finalized')).toMatchObject({ rounds: 2 })

    const resumed = assessRound(state, {
      kind: 'gate',
      round: 2,
      green: true,
      confidence: { value: 90 },
      stats: stats(2)
    })
    expect(resumed.decision).toEqual({ type: 'dispatch_reviewers' })
    expect(resumed.state.rounds).toHaveLength(1)
    expect(resumed.events.find((event) => event.event === 'round_started')).toMatchObject({ round: 2 })
  })
})
