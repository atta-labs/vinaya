import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  acquireOwnership,
  consumeResolutionOnce,
  defaultControlStoreDeps,
  type EscalationInput,
  readResolution,
  writeEscalation
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import type { AgentVendor } from '@harness/workflow/loops/dev-review/dispatch/dispatch.js'
import type { CallerContext } from '@harness/workflow/integration/server.js'
import type { HostPause } from '@harness/workflow/loops/dev-review/run-control/host-pause.js'
import type { TaskHold } from '@harness/workflow/loops/dev-review/run-control/task-hold.js'
import { liveRoomWait, type RoomRunWait, runWaitPath } from '@harness/workflow/loops/dev-review/run-control/run-wait.js'
import {
  createTaskResumeHandler,
  defaultResumeLaunch,
  resumeContinuation,
  RESUME_STALE_CLAIM_GRACE_MS,
  type LaunchResult,
  type ResumeClaimStore,
  type ResumeRecord,
  type TaskResumeDeps
} from '@harness/workflow/loops/dev-review/run-control/resume.js'
import {
  isDriverPidAlive,
  readDriverLock,
  readPauseState,
  resolveEscalation,
  writePauseState
} from '@harness/workflow/loops/dev-review/driver/pause-resume.js'
import { writeTurnResultRecord } from '@harness/workflow/loops/dev-review/driver/turn-result.js'
import { readEscalationPacket } from '@harness/workflow/loops/dev-review/run-control/read.js'
import { type CommandRecord, type RecordScope, writeCommand } from '@harness/kernel/log/outside-log'
import { isolatedLocalCopy } from '@harness/workflow/integration/log/client/local-copy-fixture'
import { runRecorder } from '@harness/kernel/log/run-recorder'
import {
  engineRunnerScriptPath,
  taskRunnerRecordPath
} from '@harness/workflow/loops/dev-review/run-control/task-run-engine.js'

/**
 * `task_resume` driven in-process with injected
 * deps and a real, temp-directory-backed outbox/control-store — the SAME
 * durable records the Engine's continuation reads, so every gate (no
 * pause, no PR yet, a stale/superseded pause, a missing or wrong-target
 * escalation record, a live driver lock, no Principal ruling, an already-
 * consumed resolution) is exercised against real reads, never a mocked
 * shortcut. `fetchRulings`/`fetchNewestRulingAuthor`/`fetchNewestRulingOrdinal`
 * and the launcher are injected — no real `gh` call, no real detached spawn.
 */

const CALLER: CallerContext = { caller: { id: 'operator-1' } }
const NO_CALLER: CallerContext = { caller: null }
const ISSUE = 558
const PR = 900

let sandbox: string
let outbox: string
let controlStoreDeps: ReturnType<typeof defaultControlStoreDeps>

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-resume-'))
  outbox = join(sandbox, 'outbox')
  mkdirSync(outbox, { recursive: true })
  controlStoreDeps = defaultControlStoreDeps(() => join(outbox, 'tasks-execution'))
})

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

const ESCALATION_ID = `${ISSUE}-1-headsha1`

function writePause(overrides: Partial<Parameters<typeof writePauseState>[1]> = {}) {
  writePauseState(outbox, {
    task: ISSUE,
    round: 1,
    head: 'headsha1',
    branch: 'task/x/1',
    prNumber: PR,
    reason: 'escalation',
    pausedAt: '2026-01-01T00:00:00.000Z',
    escalationId: `${ISSUE}-1-headsha1`,
    ...overrides
  })
}

function writeEscalationFixture(overrides: Partial<EscalationInput> = {}) {
  const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'test-fixture')
  if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
  return writeEscalation(controlStoreDeps, ISSUE, acquired.epoch, {
    escalationId: `${ISSUE}-1-headsha1`,
    round: 1,
    head: 'headsha1',
    branch: 'task/x/1',
    pr: PR,
    runId: 'run-1',
    pid: 12345,
    host: 'test-host',
    agent: 'claude',
    reason: 'escalation',
    attemptedRecovery: 'none',
    requestedDecision: 'resume or cancel',
    recipient: 'principal',
    briefHash: null,
    objectivesVersion: null,
    rulingOrdinal: 0,
    policyDigest: 'digest',
    recordedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  })
}

/**
 * A published round in the control store's own layout — both verdict effects
 * at `verified` under `<task>/control/effect/<key>.json`, plus the `loop_state`
 * record whose `round` bounds the shared `newestPublishedRound` reader — the
 * same shape a clean publish leaves behind (retires the old flat
 * `control/effect-<key>.json` markers this task removed).
 */
function markRoundPublished(round: number) {
  const control = join(outbox, 'tasks-execution', String(ISSUE), 'control')
  mkdirSync(control, { recursive: true })
  writeFileSync(
    join(control, 'loop-state.json'),
    JSON.stringify({
      version: 1,
      kind: 'loop_state',
      task: ISSUE,
      round,
      phase: 'publish',
      pauseReason: null,
      budgets: { mechanicalRetries: 0, reviewRounds: round, infrastructureRetries: 0 },
      heldResult: null,
      deliveredFindings: null,
      recordedAt: '2026-01-01T00:00:00.000Z'
    })
  )
  const effectDir = join(control, 'effect')
  mkdirSync(effectDir, { recursive: true })
  for (const role of ['reviewer', 'security'] as const) {
    const key = `${round}-${role}-verdict`
    writeFileSync(
      join(effectDir, `${key}.json`),
      JSON.stringify({
        version: 1,
        kind: 'effect',
        task: ISSUE,
        key,
        operation: 'pr-comment',
        target: `pr:${PR}`,
        inputVersion: round,
        payloadDigest: 'digest',
        status: 'verified',
        url: 'https://example.test/comment',
        recordedAt: '2026-01-01T00:00:00.000Z'
      })
    )
  }
}

function memClaimStore(): { store: ResumeClaimStore; map: Map<string, ResumeRecord> } {
  const map = new Map<string, ResumeRecord>()
  return {
    map,
    store: {
      claim(record) {
        const existing = map.get(record.escalationId)
        if (existing) return { claimed: false, record: existing }
        map.set(record.escalationId, record)
        return { claimed: true, record }
      },
      update(record) {
        // Never creates a claim — the same rule the durable store's own `r+`
        // write enforces.
        if (map.has(record.escalationId)) map.set(record.escalationId, record)
      },
      release(escalationId) {
        map.delete(escalationId)
      }
    }
  }
}

function harness(
  overrides: {
    rulings?: string[]
    newestRulingOrdinal?: number
    /** Rulings read off the task ISSUE — the only place a pause with no pull request could carry one. Defaults to none, so a test that posts nothing there proves the refusal. */
    issueRulings?: string[]
    newestIssueRulingOrdinal?: number
    launch?: (
      target: { pr: number | null; agent: AgentVendor; issue: number; branch: string; model?: string },
      meta: { escalationId: string; caller: string }
    ) => LaunchResult | Promise<LaunchResult>
    resolveIssue?: (ref: unknown) => number | null
    isPidAlive?: (pid: number) => boolean
    now?: () => string
    /** Replaces the capturing writer, so a test can write through the run's own handle. */
    record?: (record: CommandRecord, scope: RecordScope) => void
    hostPause?: () => HostPause | null
    taskHold?: (issue: number) => TaskHold | null
    waitingStart?: (root: string, issue: number) => RoomRunWait | null
    /** The kind of the newest ruling; `continue` unless the test says otherwise. */
    rulingKind?: TaskResumeDeps['fetchRulingKind']
    rulingsAround?: TaskResumeDeps['fetchRulingOrdinalsAround']
  } = {}
) {
  const launches: Array<{ pr: number | null; agent: AgentVendor; issue: number; branch: string; model?: string }> = []
  const prRulingReads: number[] = []
  const events: Array<{ operation: string; target: string; result: string; error_class: string | null }> = []
  const { store, map } = memClaimStore()
  const handler = createTaskResumeHandler({
    ...(overrides.rulingsAround ? { fetchRulingOrdinalsAround: overrides.rulingsAround } : {}),
    ...(overrides.hostPause ? { hostPause: overrides.hostPause } : {}),
    ...(overrides.taskHold ? { taskHold: overrides.taskHold } : {}),
    ...(overrides.waitingStart ? { waitingStart: overrides.waitingStart } : {}),
    runtimeDir: () => outbox,
    resolveIssueForRef: (overrides.resolveIssue as never) ?? (() => ISSUE),
    fetchRulings: (pr) => {
      prRulingReads.push(pr)
      return overrides.rulings ?? ['LGTM, resume.']
    },
    fetchNewestRulingAuthor: (pr) => {
      prRulingReads.push(pr)
      return 'principal-1'
    },
    fetchNewestRulingOrdinal: (pr) => {
      prRulingReads.push(pr)
      return overrides.newestRulingOrdinal ?? 1
    },
    fetchIssueRulings: () => overrides.issueRulings ?? [],
    fetchNewestIssueRulingAuthor: () => 'principal-1',
    fetchNewestIssueRulingOrdinal: () => overrides.newestIssueRulingOrdinal ?? 0,
    fetchRulingKind: overrides.rulingKind ?? (() => 'continue'),
    // The REAL single-consumption write, against this suite's own sandboxed
    // control store — never the machine-global one, and never a fake: O4's
    // whole claim is that a second resume is refused by that real guard.
    resolveEscalation: (task, escalationId, expectedPr, decision, by, from) =>
      resolveEscalation(task, escalationId, expectedPr, decision, by, from, controlStoreDeps),
    store,
    isPidAlive: overrides.isPidAlive ?? (() => false),
    launch: async (target, meta) => {
      launches.push(target)
      return (overrides.launch?.(target, meta) ?? { status: 'confirmed', pid: null }) as
        | LaunchResult
        | Promise<LaunchResult>
    },
    now: overrides.now ?? (() => '2026-01-01T00:00:00.000Z'),
    record:
      overrides.record ??
      ((r, scope) => {
        // The record names the task the handler acts on, as its scope, never as the process's environment.
        expect(scope).toEqual({ task: ISSUE })
        events.push({ operation: r.action, target: r.target ?? '', result: r.result, error_class: r.errorType ?? null })
      })
  })
  return { handler, launches, map, events, prRulingReads }
}

describe('task_resume handler', () => {
  it('refuses malformed input with a validation error', async () => {
    const { handler, launches } = harness()
    const result = await handler({}, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('validation')
    expect(launches).toHaveLength(0)
  })

  it('refuses with an authority error when the invocation context carries no caller', async () => {
    const { handler, launches } = harness()
    const result = await handler({ task: { issue: ISSUE } }, NO_CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('authority')
    expect(launches).toHaveLength(0)
  })

  it('refuses a pause whose newest ruling is a cancel, or of an unreadable kind, and starts nothing', async () => {
    writePause()
    writeEscalationFixture()
    for (const [rulingKind, says] of [
      [() => 'cancel' as const, 'was cancelled'],
      [() => null, 'cannot be read'],
      [
        async () => {
          throw new Error('gh: Service Unavailable')
        },
        'cannot be read'
      ]
    ] as const) {
      const { handler, launches, map } = harness({ rulingKind })
      const result = await handler({ task: { issue: ISSUE } }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.message).toContain(says)
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0)
    }
  })

  it('refuses when no pause is recorded for the task', async () => {
    const { handler } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('precondition')
  })

  it('refuses a published run that holds no pause, naming the round it published at (O2)', async () => {
    // The log-server failure: the loop published clean verdicts and cleared
    // nothing else, so there is no pause on disk — a generic "no paused run"
    // refusal reads as a task that never ran. The refusal names the published
    // round instead.
    markRoundPublished(1)
    const { handler, launches, events } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toBe(
        `task ${ISSUE}'s run already published at round 1 and holds no pause — nothing to resume`
      )
    }
    expect(launches).toHaveLength(0)
    expect(events).toEqual([
      { operation: 'task_resume', target: `task:${ISSUE}`, result: 'refused', error_class: 'precondition' }
    ])
  })

  it('refuses when the pause carries no PR and no ruling was posted on its Issue either', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    const { handler, launches, prRulingReads } = harness({ issueRulings: [] })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('authority')
      expect(result.error.message).toContain(`Issue ${ISSUE} carries no Principal ruling comment yet`)
    }
    expect(launches).toHaveLength(0)
    // Never the pull-request read this pause has no number for.
    expect(prRulingReads).toEqual([])
  })

  it('refuses a stale pause — a later round has already published', async () => {
    writePause()
    markRoundPublished(1)
    const { handler } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('precondition')
  })

  it('refuses when the escalation has no durable record at all', async () => {
    writePause()
    const { handler } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toContain('no durable record')
      // A pause that asks for a ruling names the decision it needs, never a command.
      expect(result.error.message).toContain('is a Principal decision')
    }
  })

  it('names `task run` as the continuation of a stale-driver pause whose escalation has no durable record (O4)', async () => {
    writePause({ reason: 'stale_driver', detail: 'base moved while the driver was running' })
    const { handler, launches } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toContain('no durable record')
      expect(result.error.message).toContain('no ruling is needed')
      expect(result.error.message).toContain('Continue it with `vinaya task run x 1 --runner vinaya-engine`')
      expect(result.error.message).not.toContain('--runner standalone')
    }
    expect(launches).toHaveLength(0)
  })

  it('names the Principal decision, not `task run`, for a stale-driver pause whose bare-resume budget is spent and whose record is missing', async () => {
    writePause({ reason: 'stale_driver', infrastructureRetries: 5 })
    const { handler } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.message).toContain('is a Principal decision')
      expect(result.error.message).not.toContain('vinaya task run')
    }
  })

  it('rejects a wrong-target decision — the escalation names a different PR', async () => {
    writePause()
    writeEscalationFixture({ pr: PR + 1 })
    const { handler } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toContain('names PR 901, not PR 900')
    }
  })

  it('rejects a forged decision — no Principal ruling posted yet', async () => {
    writePause()
    writeEscalationFixture()
    const { handler, launches, events } = harness({ rulings: [] })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('authority')
    expect(launches).toHaveLength(0)
    expect(events).toEqual([
      { operation: 'task_resume', target: `task:${ISSUE}`, result: 'refused', error_class: 'authority' }
    ])
  })

  it('rejects a stale ruling — its ordinal has not advanced past the one this escalation was already raised under', async () => {
    writePause()
    writeEscalationFixture({ rulingOrdinal: 1 })
    const { handler, launches, events } = harness({ newestRulingOrdinal: 1 })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('authority')
      expect(result.error.message).toContain('no newer than the ruling this escalation was already raised under')
    }
    expect(launches).toHaveLength(0)
    expect(events).toEqual([
      { operation: 'task_resume', target: `task:${ISSUE}`, result: 'refused', error_class: 'authority' }
    ])
  })

  it('accepts a valid, authenticated resume and triggers the existing continuation exactly once', async () => {
    writePause()
    writeEscalationFixture()
    const { handler, launches, events } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('started')
    expect(result.result.pr).toBe(PR)
    expect(result.result.authenticatedBy).toBe('principal-1')
    expect(launches).toEqual([{ pr: PR, agent: 'claude', issue: ISSUE, branch: 'task/x/1' }])
    expect(events).toEqual([{ operation: 'task_resume', target: `task:${ISSUE}`, result: 'ok', error_class: null }])
  })

  it("writes one command.completed to the run's local copy, filed under the task, and no earlier-format operation event (O2, O4)", async () => {
    writePause()
    writeEscalationFixture()
    const copy = isolatedLocalCopy()
    try {
      const { handler } = harness({ record: writeCommand })
      const result = await handler({ task: { issue: ISSUE } }, CALLER)
      expect(result.ok).toBe(true)
      const written = copy.events().filter((e) => e.name.startsWith('vinaya.command.'))
      expect(written.map((e) => e.name)).toEqual(['vinaya.command.completed'])
      expect(written[0]?.attributes).toMatchObject({
        'vinaya.outside.action': 'task_resume',
        'vinaya.outside.target': `task:${ISSUE}`,
        'vinaya.result': 'ok',
        'vinaya.work.ref': String(ISSUE)
      })
      expect(copy.earlierFormatFiles()).toEqual([])
    } finally {
      copy.restore()
    }
  })

  it("ends the person span another process asked, once, from the escalation's own run, with no earlier-format handoff event (O2, O4)", async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    const copy = isolatedLocalCopy()
    try {
      const asker = join(import.meta.dir, '../../../loops/dev-review/driver/pause-resume.ts')
      const outside = join(import.meta.dir, '../../../../../kernel/log/outside-log.ts')
      const script = `import { personQuestionKey } from ${JSON.stringify(asker)}
import { writePersonAsked } from ${JSON.stringify(outside)}
writePersonAsked({ kind: 'authority', key: personQuestionKey(${JSON.stringify(`${ISSUE}-1-headsha1`)}), why: 'escalation', decision: 'ruling', howToAnswer: 'a first next action', startTime: new Date() }, { task: ${ISSUE}, runId: 'run-1' })
process.exit(0)`
      const asked = spawnSyncBudgeted(process.execPath, ['-e', script], {
        env: {
          ...stripVinayaEnv(),
          HOME: process.env.HOME,
          VINAYA_RUNTIME_DIR: process.env.VINAYA_RUNTIME_DIR,
          VINAYA_REPO: process.env.VINAYA_REPO
        },
        encoding: 'utf8'
      })
      expect(asked.status).toBe(0)
      const { handler } = harness({ issueRulings: ['Ruling: proceed as briefed.'], newestIssueRulingOrdinal: 1 })
      const result = await handler({ task: { issue: ISSUE } }, CALLER)
      expect(result.ok).toBe(true)
      await runRecorder().drain()
      expect(copy.events().filter((e) => e.name === 'vinaya.person.asked')).toHaveLength(1)
      const spans = copy.spans().filter((s) => s.name.startsWith('vinaya.person '))
      expect(spans).toHaveLength(1)
      expect(spans[0]?.name).toBe('vinaya.person authority')
      expect(spans[0]?.attributes).toMatchObject({
        'vinaya.person.answer': 'resume',
        'vinaya.person.answered_by': 'principal-1'
      })
      expect(copy.earlierFormatFiles()).toEqual([])
    } finally {
      copy.restore()
    }
  })

  it('is idempotent per escalation — a duplicate call never launches a second worker', async () => {
    writePause()
    writeEscalationFixture()
    const { handler, launches } = harness()
    const first = await handler({ task: { issue: ISSUE } }, CALLER)
    const second = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.result.outcome).toBe('started')
    expect(second.result.outcome).toBe('already_resumed')
    expect(launches).toHaveLength(1)
  })

  it('refuses when the run already has a live driver — never starts a second worker', async () => {
    writePause()
    writeEscalationFixture()
    const lockDir = join(outbox, 'tasks-execution', String(ISSUE))
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(
      join(lockDir, 'driver.pid.json'),
      JSON.stringify({ pid: process.pid, startedAt: '2026-01-01T00:00:00.000Z' })
    )
    const { handler, launches } = harness()
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toContain('second worker')
    expect(launches).toHaveLength(0)
  })

  it("reports a failed start carrying the continuation's own error output, and releases the claim (O1)", async () => {
    writePause()
    writeEscalationFixture()
    const { handler, launches, map } = harness({
      launch: () => ({
        status: 'exited',
        error: new Error('process exited before its driver confirmed alive (code 2)')
      })
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('infrastructure')
      expect(result.error.message).toContain('code 2')
      expect(result.error.detail).toContain('code 2')
    }
    expect(map.size).toBe(0) // released — an identical retry launches again
    expect(launches).toHaveLength(1)
  })

  it('a retry after a failed start launches again rather than replaying the dead attempt', async () => {
    writePause()
    writeEscalationFixture()
    let alive = false
    const { handler, launches } = harness({
      launch: () => (alive ? { status: 'confirmed', pid: null } : { status: 'exited', error: new Error('no agent') })
    })
    const first = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(first.ok).toBe(false)

    alive = true
    const retry = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(retry.ok).toBe(true)
    if (retry.ok) expect(retry.result.outcome).toBe('started')
    expect(launches).toHaveLength(2)
  })

  it('reports a continuation still alive when the confirm wait ends as started, and keeps its claim (O1)', async () => {
    // A continuation whose driver lock has not appeared inside the bounded
    // wait is still a launched, live process — reporting it failed and
    // releasing its claim is what would let a repeat call hand the same
    // escalation to a second continuation.
    writePause()
    writeEscalationFixture()
    const { handler, launches, map } = harness({ launch: () => ({ status: 'starting', pid: 4242 }) })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('started')
    expect(launches).toHaveLength(1)
    expect(map.size).toBe(1) // the claim is KEPT
    expect([...map.values()][0]?.pid).toBe(4242) // …and names the process it launched
  })

  it('never launches a second continuation while the one it launched is still alive (O2)', async () => {
    writePause()
    writeEscalationFixture()
    let now = '2026-01-01T00:00:00.000Z'
    const { handler, launches } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      isPidAlive: (pid) => pid === 4242,
      now: () => now
    })
    expect((await handler({ task: { issue: ISSUE } }, CALLER)).ok).toBe(true)

    // Past the stale grace, with no driver lock ever written for this
    // fixture's task — the launched process is the only liveness signal
    // there is, and it says the continuation is still coming up.
    now = new Date(Date.parse(now) + RESUME_STALE_CLAIM_GRACE_MS + 60_000).toISOString()
    const second = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.result.outcome).toBe('already_resumed')
    expect(launches).toHaveLength(1)
  })

  it('supersedes a stale claim once the continuation it launched has exited too (O2)', async () => {
    writePause()
    writeEscalationFixture()
    let now = '2026-01-01T00:00:00.000Z'
    let childAlive = true
    const { handler, launches } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      isPidAlive: () => childAlive,
      now: () => now
    })
    expect((await handler({ task: { issue: ISSUE } }, CALLER)).ok).toBe(true)

    now = new Date(Date.parse(now) + RESUME_STALE_CLAIM_GRACE_MS + 60_000).toISOString()
    childAlive = false
    const second = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.result.outcome).toBe('started') // superseded and relaunched
    expect(launches).toHaveLength(2)
  })

  /**
   * The same rule against a REAL detached continuation: a launcher whose own
   * driver lock lands after the confirm wait has ended. The wait is shortened
   * here so the fixture costs a second rather than the shipped ten; the spawn,
   * the race and the liveness reads are the real ones.
   */
  it('a continuation slower than the wait is started, keeps its claim, and a repeat call launches nothing (O3)', async () => {
    writePause()
    writeEscalationFixture()
    const argvLog = join(sandbox, 'argv.log')
    const script = join(sandbox, 'slow-continuation.sh')
    const taskDir = join(outbox, 'tasks-execution', String(ISSUE))
    mkdirSync(taskDir, { recursive: true })
    // Sleeps well past both the shortened wait and the repeat call below, so
    // the repeat is decided by the claim — not by a driver lock that has
    // already appeared, which the gate above would refuse on instead.
    writeFileSync(
      script,
      `#!/bin/sh\necho "$@" >> "${argvLog}"\nsleep 2\necho '{"pid": '"$$"', "startedAt": "2026-01-01T00:00:00.000Z"}' > "${taskDir}/driver.pid.json"\nexec sleep 5\n`,
      { mode: 0o755 }
    )
    // The script stands in for `bun`, with the Engine continuation's own argv.
    const recording: typeof resumeContinuation = (t) => ({ command: script, argv: resumeContinuation(t).argv })
    let launched: number | null = null
    try {
      const { handler, launches } = harness({
        launch: (target, meta) =>
          defaultResumeLaunch(target, meta, outbox, 200, recording).then((result) => {
            if (result.status !== 'exited') launched = result.pid
            return result
          }),
        isPidAlive: isDriverPidAlive
      })

      const first = await handler({ task: { issue: ISSUE } }, CALLER)
      expect(first.ok).toBe(true)
      if (!first.ok) return
      expect(first.result.outcome).toBe('started') // still coming up, never a failed start

      const second = await handler({ task: { issue: ISSUE } }, CALLER)
      expect(second.ok).toBe(true)
      if (!second.ok) return
      expect(second.result.outcome).toBe('already_resumed')
      expect(launches).toHaveLength(1)

      // Let it finish coming up: the run is there, and the launcher's own
      // record shows one invocation, never a second continuation.
      const deadline = Date.now() + 8_000
      while (Date.now() < deadline && readDriverLock(outbox, ISSUE) === null) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      const lock = readDriverLock(outbox, ISSUE)
      expect(lock !== null && isDriverPidAlive(lock.pid)).toBe(true)
      expect(readFileSync(argvLog, 'utf8').trim().split('\n')).toEqual([
        `${engineRunnerScriptPath()} --resume ${PR} --agent claude`
      ])
    } finally {
      if (launched !== null) {
        try {
          process.kill(-launched, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }
    }
  })

  it('replays a claim still within its own confirm window without relaunching (O3, no race)', async () => {
    // The driver-lock gate above already proves no live driver exists before
    // this call ever reaches the claim step; without the staleness guard, a
    // second call racing the first's own in-flight confirm-wait would
    // wrongly treat the first's claim as dead and launch a second worker.
    writePause()
    writeEscalationFixture()
    const { handler, launches } = harness()
    const first = await handler({ task: { issue: ISSUE } }, CALLER)
    const second = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(second.result.outcome).toBe('already_resumed')
    expect(launches).toHaveLength(1)
  })

  it('supersedes a stale claim once its task has no live driver, and relaunches (O3)', async () => {
    writePause()
    writeEscalationFixture()
    let now = '2026-01-01T00:00:00.000Z'
    const { handler, launches } = harness({ now: () => now })
    const first = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.result.outcome).toBe('started')

    // Time passes well past the confirm window — no driver lock was ever
    // written for this fixture's `ISSUE`, so the run this claim named is
    // (and always was) dead by the time this second call arrives.
    now = new Date(Date.parse(now) + RESUME_STALE_CLAIM_GRACE_MS + 1_000).toISOString()
    const second = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.result.outcome).toBe('started') // superseded and relaunched, not replayed
    expect(second.result.escalationId).toBe(first.result.escalationId)
    expect(launches).toHaveLength(2)
  })
})

/**
 * O4 — a pause recorded before its pull request existed. `dev-review-loop
 * --resume` derives its task from a pull request body and so has no entry for
 * it at all; the continuation that does exist is `vinaya task run --issue <n>`.
 * The handler therefore consumes the ruling itself, as this escalation's own
 * resolution, and only then relaunches — the order that makes a second resume a
 * replay rather than a second run of the same task.
 */
describe('task_resume handler — a pause recorded before its pull request existed', () => {
  function readResolutionRecord() {
    return readResolution(controlStoreDeps, ISSUE, `${ISSUE}-1-headsha1`)
  }

  it('carries the agent AND model the pause recorded into the launch, not only into the printed command', async () => {
    writePause({ prNumber: null, agent: 'codex', model: 'gpt-5.6-terra' })
    writeEscalationFixture({ host: 'test-host', pr: null, agent: 'codex' })
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    expect(launches).toEqual([{ pr: null, agent: 'codex', issue: ISSUE, branch: 'task/x/1', model: 'gpt-5.6-terra' }])
  })

  it('launches the switched agent with its own model when the pause record names an agent the escalation does not (O1)', async () => {
    writePause({ prNumber: null, agent: 'claude', model: 'claude-sonnet-5-5' })
    writeEscalationFixture({ host: 'test-host', pr: null, agent: 'codex' })
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    expect(launches).toEqual([
      { pr: null, agent: 'claude', issue: ISSUE, branch: 'task/x/1', model: 'claude-sonnet-5-5' }
    ])
  })

  it('passes no model when the agent comes from the escalation record because the pause record names none (O2, O3)', async () => {
    writePause({ prNumber: null, model: 'claude-sonnet-5-5' })
    writeEscalationFixture({ host: 'test-host', pr: null, agent: 'codex' })
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    expect(launches).toEqual([{ pr: null, agent: 'codex', issue: ISSUE, branch: 'task/x/1' }])
  })

  it('consumes the Issue ruling as the resolution, then relaunches through `task run`', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    const { handler, launches, prRulingReads } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('started')
    // Reported as having no pull request, never as a number nothing was opened
    // against — and the resolution names where its decision was read from.
    expect(result.result.pr).toBeNull()
    expect(result.result.authenticatedBy).toBe('principal-1')
    expect(result.result.authenticatedFrom).toBe(`issue-${ISSUE}-1`)
    // The launch target carries no pull request, so `defaultResumeLaunch`
    // builds a `task run` argv rather than `--resume <pr>` — and it carries
    // the pause's OWN branch, which is what decides between `task run
    // <tranche> <n>` and `task run --issue <n>`. Handing the launcher only a
    // task number is what made it always pick `--issue`, the one form a
    // tranche-labeled Issue refuses.
    expect(launches).toEqual([{ pr: null, agent: 'claude', issue: ISSUE, branch: 'task/x/1' }])
    expect(prRulingReads).toEqual([])

    // Consumed durably, by this handler — nothing else was going to.
    const consumed = readResolutionRecord()
    expect(consumed.status).toBe('ok')
    if (consumed.status !== 'ok') return
    expect(consumed.value.decision).toBe('resume')
    expect(consumed.value.authenticatedBy).toBe('principal-1')
    expect(consumed.value.authenticatedFrom).toBe(`issue-${ISSUE}-1`)
  })

  it('consumes the ruling BEFORE launching — a launch that never confirms leaves the resolution spent, and says so', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    const { handler } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1,
      launch: () => ({ status: 'exited', error: new Error('process exited before its driver confirmed alive') })
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('infrastructure')
      expect(result.error.message).toContain('Its ruling was already consumed')
      // Truthful about what a new ruling can and cannot do: this escalation is
      // closed to this tool for good, so the message names the command that
      // still works rather than an action that would refuse again.
      expect(result.error.message).toContain('no later ruling reopens that escalation')
      expect(result.error.message).toContain('vinaya task run x 1')
    }
    expect(readResolutionRecord().status).toBe('ok')
  })

  it('continues a held pause whose escalation was resolved before it was raised, once a newer ruling is posted', async () => {
    writePause({ prNumber: null })
    // The decision was consumed on the first of January; the same pause was raised again on the second.
    writeEscalationFixture({ pr: null, recordedAt: '2026-01-02T00:00:00.000Z' })
    const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'test-fixture')
    if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
    consumeResolutionOnce(controlStoreDeps, ISSUE, acquired.epoch, {
      escalationId: ESCALATION_ID,
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `issue-${ISSUE}-0`,
      consumedAt: '2026-01-01T00:00:00.000Z'
    })
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('started')
    expect(result.result.escalationId).toBe(`${ESCALATION_ID}-2`)
    expect(launches).toHaveLength(1)
    expect(readPauseState(outbox, ISSUE)?.escalationId).toBe(`${ESCALATION_ID}-2`)
    // The new escalation's decision is the one the ruling consumed; the earlier one stays as it was.
    expect(readResolution(controlStoreDeps, ISSUE, `${ESCALATION_ID}-2`)).toMatchObject({
      status: 'ok',
      value: { decision: 'resume', authenticatedFrom: `issue-${ISSUE}-1` }
    })
    expect(readResolution(controlStoreDeps, ISSUE, ESCALATION_ID)).toMatchObject({
      status: 'ok',
      value: { consumedAt: '2026-01-01T00:00:00.000Z' }
    })
  })

  it('continues a pull-request pause resolved before it was raised instead of answering already resumed', async () => {
    writePause()
    writeEscalationFixture({ recordedAt: '2026-01-02T00:00:00.000Z' })
    const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'test-fixture')
    if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
    consumeResolutionOnce(controlStoreDeps, ISSUE, acquired.epoch, {
      escalationId: ESCALATION_ID,
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `${PR}-0`,
      consumedAt: '2026-01-01T00:00:00.000Z'
    })
    const { handler, launches } = harness({ newestRulingOrdinal: 1 })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('started')
    expect(launches).toHaveLength(1)
    expect(readPauseState(outbox, ISSUE)?.escalationId).toBe(`${ESCALATION_ID}-2`)
  })

  it('refuses the ruling an earlier pause used, for a pause without a record of its own', async () => {
    writePause({ escalationId: undefined })
    writeEscalationFixture()
    const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'test-fixture')
    if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
    consumeResolutionOnce(controlStoreDeps, ISSUE, acquired.epoch, {
      escalationId: ESCALATION_ID,
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `${PR}-1`,
      consumedAt: '2025-12-31T00:00:00.000Z'
    })
    const rulingsAround = async () => ({ atPause: 1, newest: 1 })
    const { handler, launches } = harness({ newestRulingOrdinal: 1, rulingsAround })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    expect(launches).toHaveLength(0)
    const ruled = harness({ newestRulingOrdinal: 2, rulingsAround })
    expect((await ruled.handler({ task: { issue: ISSUE } }, CALLER)).ok).toBe(true)
    expect(ruled.launches).toHaveLength(1)
  })

  it('refuses a second resume of the same escalation as a replay, launching nothing twice', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const first = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(first.ok).toBe(true)

    const second = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(second.ok).toBe(false)
    if (!second.ok) {
      expect(second.error.kind).toBe('precondition')
      expect(second.error.message).toContain('replay refused')
      // The old text promised a new ruling reopens this escalation.
      // `consumeResolutionOnce` refuses the same id forever, so it does not.
      expect(second.error.message).toContain('no later ruling reopens it')
      expect(second.error.message).not.toContain('A new Principal ruling')
      expect(second.error.message).toContain('vinaya task run x 1')
      expect(second.error.message).toContain('--runner vinaya-engine')
      expect(second.error.message).not.toContain('--runner standalone')
    }
    expect(launches).toHaveLength(1)
  })

  it('refuses a task recorded on the removed runner, naming it, consuming and launching nothing', async () => {
    const path = taskRunnerRecordPath(ISSUE, outbox)
    mkdirSync(dirname(path), { recursive: true })
    const record = `${JSON.stringify({ schemaVersion: 1, runner: 'standalone', recordedAt: '2026-01-01T00:00:00.000Z' })}\n`
    writeFileSync(path, record)
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toContain(`task ${ISSUE}`)
      expect(result.error.message).toContain('cannot be continued')
      expect(result.error.message).not.toContain('dev-review-loop')
    }
    expect(launches).toHaveLength(0)
    expect(readFileSync(path, 'utf8')).toBe(record)
  })

  it('continues a task with no runner record as an Engine task', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    expect((await handler({ task: { issue: ISSUE } }, CALLER)).ok).toBe(true)
    expect(launches).toHaveLength(1)
  })

  it('refuses when the escalation records a real pull request the pause does not — never resolving the wrong target', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: PR })
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('precondition')
    expect(launches).toHaveLength(0)
    expect(readResolutionRecord().status).not.toBe('ok')
  })

  it('resumes one bound since to the pull request opened afterwards as the no-pull-request pause it was raised as', async () => {
    writePause({ prNumber: PR, boundAt: '2026-01-01T01:00:00.000Z' })
    writeEscalationFixture({ pr: null })
    const { handler, launches, prRulingReads } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('started')
    // The ruling is read off the Issue its pause comment went to, and the
    // continuation is `task run`, which routes to the bound pull request.
    expect(result.result.authenticatedFrom).toBe(`issue-${ISSUE}-1`)
    expect(prRulingReads).toEqual([])
    expect(launches).toEqual([{ pr: null, agent: 'claude', issue: ISSUE, branch: 'task/x/1' }])
    expect(readResolutionRecord().status).toBe('ok')
  })

  it('rejects a stale Issue ruling whose ordinal has not advanced past the one this escalation was raised under', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null, rulingOrdinal: 2 })
    const { handler, launches } = harness({
      issueRulings: ['An older ruling, already accounted for.'],
      newestIssueRulingOrdinal: 2
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('authority')
      expect(result.error.message).toContain('no newer than the ruling this escalation was already raised under')
    }
    expect(launches).toHaveLength(0)
    expect(readResolutionRecord().status).not.toBe('ok')
  })
})

describe('defaultResumeLaunch — the argv each pause shape continues through', () => {
  it('launches the Engine with `--task <n>` for a pause with no pull request, and `--resume <pr>` otherwise', async () => {
    // One recorder per launch, each writing to its OWN log — never one shared
    // append target two concurrently-alive children both write into, whose
    // interleaving is not this case's subject. The log path is baked into the
    // script rather than passed through the environment: a confined `bun` reads
    // its own `process.env` back empty, so an env-carried path is not a
    // reliable channel to a spawned child here. `sleep` outlasts the
    // confirm-wait below on purpose — the child must still be alive when that
    // wait ends, which is the `'starting'` outcome.
    function recorderWriting(logPath: string, name: string): string {
      const script = join(sandbox, name)
      writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$@" > '${logPath}'\nsleep 3\n`, { mode: 0o755 })
      return script
    }
    async function argvOf(
      target: { pr: number | null; agent: AgentVendor; branch: string; model?: string },
      name: string
    ): Promise<string[]> {
      const logPath = join(sandbox, `${name}.log`)
      const script = recorderWriting(logPath, `${name}.sh`)
      // The recorder stands in for `bun`, so the argv it records is the one the Engine program would get.
      const recording: typeof resumeContinuation = (t) => {
        const real = resumeContinuation(t)
        expect(real.command).toBe('bun')
        return { command: script, argv: real.argv }
      }
      // A real detached spawn, its own bounded confirm-wait cut to a fraction
      // of a second: no driver lock is ever written for this fixture, so the
      // launch resolves `'starting'` — alive, which is all this case needs.
      const launched = await defaultResumeLaunch(
        { ...target, issue: ISSUE },
        { escalationId: `${ISSUE}-1-headsha1`, caller: 'operator-1' },
        outbox,
        300,
        recording
      )
      expect(launched.status).toBe('starting')
      // The launch resolves on its own bounded wait, which can end before a
      // just-spawned child has finished exec'ing and written anything —
      // waited for here rather than assumed, so this case never reads an
      // empty (or half-written) log as a wrong argv.
      const written = () => (existsSync(logPath) ? readFileSync(logPath, 'utf8').trim() : '')
      for (let i = 0; i < 200 && written() === ''; i++) await new Promise((r) => setTimeout(r, 25))
      return written().split('\n')
    }

    const engine = engineRunnerScriptPath()
    expect(await argvOf({ pr: null, agent: 'claude', branch: `task/issue-${ISSUE}` }, 'no-pr-backlog')).toEqual([
      engine,
      '--task',
      String(ISSUE),
      '--agent',
      'claude'
    ])
    expect(await argvOf({ pr: PR, agent: 'codex', branch: `task/issue-${ISSUE}` }, 'with-pr')).toEqual([
      engine,
      '--resume',
      String(PR),
      '--agent',
      'codex'
    ])
    // The model the paused run was dispatched under travels with the launch,
    // not only with the printed command. Dropping it silently re-resolved a
    // model from the Issue's own agent-class mapping instead.
    expect(
      await argvOf(
        { pr: null, agent: 'codex', branch: 'task/unattended-run-v1/22', model: 'gpt-5.6-terra' },
        'no-pr-model'
      )
    ).toEqual([engine, '--task', String(ISSUE), '--agent', 'codex', '--model', 'gpt-5.6-terra'])
  })
})

describe('task_resume handler — a widen-surface escalation is the Planner’s', () => {
  function writeWidenRequest(decisions: string[] = ['widen_surface', 'stop_task']) {
    writeTurnResultRecord(outbox, ISSUE, {
      version: 1,
      runId: 'run-1',
      round: 1,
      attempt: 1,
      head: 'headsha1',
      outcome: 'accepted',
      result: {
        schemaVersion: 1,
        status: 'needs_ruling',
        summary: 'The command reference row lives outside the Surface.',
        rulingRequest: {
          question:
            'May the Surface widen to `harness/processes/vinaya-strict/integration` for the command reference row?',
          decisions
        },
        sourceUses: null
      },
      failures: [],
      recordedAt: '2026-01-01T00:00:00.000Z'
    })
  }

  it('refuses a pre-pull-request widen_surface escalation, naming the Planner command with the requested globs', async () => {
    writePause({ prNumber: null, agent: 'codex' })
    writeEscalationFixture({ pr: null, agent: 'codex' })
    writeWidenRequest()
    const { handler, launches, events } = harness({
      issueRulings: ['Ruling: widen the Surface.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('authority')
      expect(result.error.message).toBe(
        `task ${ISSUE}'s escalation '${ISSUE}-1-headsha1' asks for \`widen_surface\` — widening a Surface is the Planner's act, not the Operator's, so task_resume does not continue it. The Planner continues it with \`vinaya task run x 1 --runner vinaya-engine --widen-surface harness/processes/vinaya-strict/integration --reason '<why the Surface widens>' --agent codex\`.`
      )
    }
    expect(launches).toHaveLength(0)
    // Nothing consumed: the Planner's command records the widening as the resolution.
    expect(readResolution(controlStoreDeps, ISSUE, `${ISSUE}-1-headsha1`).status).toBe('absent')
    expect(events).toEqual([
      { operation: 'task_resume', target: `task:${ISSUE}`, result: 'refused', error_class: 'authority' }
    ])
  })

  it('names the same command in the escalation packet’s permitted next actions', () => {
    writePause({ prNumber: null, agent: 'codex' })
    writeEscalationFixture({ pr: null, agent: 'codex' })
    writeWidenRequest()
    const packet = readEscalationPacket(outbox, ISSUE)
    expect(packet?.permittedNextActions).toContain(
      "To widen the Surface the Developer asked for (Planner): vinaya task run x 1 --runner vinaya-engine --widen-surface harness/processes/vinaya-strict/integration --reason '<why the Surface widens>' --agent codex"
    )
  })

  it('still continues a pre-pull-request escalation whose Developer asked for no widen_surface', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    writeWidenRequest(['proceed_as_briefed', 'stop_task'])
    const { handler, launches } = harness({
      issueRulings: ['Ruling: proceed as briefed.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(result.ok).toBe(true)
    expect(launches).toHaveLength(1)
    expect(readEscalationPacket(outbox, ISSUE)?.permittedNextActions.some((a) => a.includes('--widen-surface'))).toBe(
      false
    )
  })
})

describe('task_resume on a paused computer', () => {
  it('a paused computer refuses the resume and uses up no ruling; after the lift it resumes', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    let pause: HostPause | null = {
      kind: 'paused' as const,
      pausedBy: 'ada',
      pausedAt: '2026-12-20T10:00:00.000Z',
      reason: 'disk is full'
    }
    const { handler, launches, map } = harness({
      hostPause: () => pause,
      issueRulings: ['resume'],
      newestIssueRulingOrdinal: 1
    })
    const refused = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      for (const part of [
        'this computer is paused',
        'by ada',
        '2026-12-20T10:00:00.000Z',
        'disk is full',
        'vinaya pause --lift'
      ]) {
        expect(refused.error.message).toContain(part)
      }
    }
    expect(launches).toEqual([])
    expect(map.size).toBe(0)
    expect(readResolution(controlStoreDeps, ISSUE, ESCALATION_ID).status).toBe('absent')

    pause = null
    const resumed = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(resumed.ok).toBe(true)
    expect(launches).toHaveLength(1)
    expect(readResolution(controlStoreDeps, ISSUE, ESCALATION_ID).status).toBe('ok')
  })
})

describe('task_resume of a labelled task', () => {
  it('hold label: the resume is refused and uses up no ruling; without the label it resumes', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    let hold: TaskHold | null = { kind: 'held', setBy: 'ada', setAt: '2026-12-20T10:00:00Z' }
    const { handler, launches, map } = harness({
      taskHold: () => hold,
      issueRulings: ['resume'],
      newestIssueRulingOrdinal: 1
    })
    const refused = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error.message).toContain('set by ada at 2026-12-20T10:00:00Z')
    hold = { kind: 'unreadable', detail: 'offline' }
    expect((await handler({ task: { issue: ISSUE } }, CALLER)).ok).toBe(false)
    expect(launches).toEqual([])
    expect(map.size).toBe(0)
    expect(readResolution(controlStoreDeps, ISSUE, ESCALATION_ID).status).toBe('absent')

    hold = null
    expect((await handler({ task: { issue: ISSUE } }, CALLER)).ok).toBe(true)
    expect(launches).toHaveLength(1)
  })
})

describe('task_resume of a start that waits for room', () => {
  it('a start that waits for room refuses a resume before a ruling is used up, naming the waiting process', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ pr: null })
    mkdirSync(dirname(runWaitPath(outbox, ISSUE)), { recursive: true })
    writeFileSync(
      runWaitPath(outbox, ISSUE),
      JSON.stringify({
        schemaVersion: 1,
        reason: 'room',
        since: '2026-12-20T10:00:00.000Z',
        short: [{ amount: 'disk', availableBytes: 1, neededBytes: 2, folder: '/repo' }],
        pid: process.pid,
        childStartedAt: null,
        childCommand: null
      })
    )
    const { handler, launches, map } = harness({
      waitingStart: (root, issue) => liveRoomWait(root, issue),
      issueRulings: ['resume'],
      newestIssueRulingOrdinal: 1
    })
    const refused = await handler({ task: { issue: ISSUE } }, CALLER)
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.error.message).toContain('already waits for room')
      expect(refused.error.message).toContain(`process ${process.pid}`)
    }
    expect({ launches, claims: map.size }).toEqual({ launches: [], claims: 0 })
    expect(readResolution(controlStoreDeps, ISSUE, ESCALATION_ID).status).toBe('absent')
  })
})
