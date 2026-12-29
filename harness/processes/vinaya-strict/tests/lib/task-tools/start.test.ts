import { describe, expect, it } from 'bun:test'
import type { TaskResumeResult, TaskToolRef } from '@harness/kernel/tools/catalog/task-tools'
import { spawnSync } from 'node:child_process'
import { spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runPath } from '@harness/kernel/run-paths.js'
import { readCapturedStderr } from '@harness/workflow/loops/dev-review/run-control/detached-launch.js'
import { buildForNode, nodePath } from '@harness/workflow/tests/built-copy'
import { isDriverPidAlive, readDriverLock } from '@harness/workflow/loops/dev-review/driver/pause-resume.js'
import {
  readTaskIssueFacts,
  resolveOpenTaskIssueForRef
} from '@harness/workflow/loops/dev-review/run-control/handlers.js'
import type { TaskIssueFacts } from '@harness/workflow/loops/dev-review/run-control/handlers.js'
import type { AgentVendor, ProcessSnapshot } from '@harness/workflow/loops/dev-review/dispatch/dispatch.js'
import {
  deriveLoopState,
  readStartClaim,
  type StartClaimDeps,
  type TaskLoopState
} from '@harness/workflow/loops/dev-review/run-control/task-status.js'
import { appendRoleLine, loopLogPathFor } from '@harness/kernel/log/client/loop-log.js'
import type { CallerContext } from '@harness/workflow/integration/server.js'
import { rulingCommand } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import type { HostPause } from '@harness/workflow/loops/dev-review/run-control/host-pause.js'
import type { TaskHold } from '@harness/workflow/loops/dev-review/run-control/task-hold.js'
import { liveRoomWait, type RoomRunWait, runWaitPath } from '@harness/workflow/loops/dev-review/run-control/run-wait.js'
import {
  createTaskStartHandler,
  type PauseDisposition,
  defaultLaunch,
  defaultPauseDisposition,
  isSafeRequestId,
  normalizeStartRecord,
  readStartClaims,
  type RulingPlacement,
  type StartReadinessDeps,
  START_STALE_CLAIM_GRACE_MS,
  TASK_RUN_COMMAND_ENV,
  type LaunchResult,
  type RequestStore,
  type StartRecord
} from '@harness/workflow/loops/dev-review/run-control/start.js'
import type { TaskToolCallResult } from '@harness/workflow/loops/dev-review/run-control/handlers.js'
import type { StartRecorder } from '@harness/workflow/loops/dev-review/run-control/start-refusal.js'

/**
 * `task_start` driven in-process with injected deps: an in-memory idempotency
 * store and a recording launcher, so every branch — validation, the
 * absent-caller refusal, the missing-agent refusal, a confirmed-alive first
 * start, the idempotent replay, a launch that never confirms alive, and a dead
 * claim's own supersede-and-relaunch — is exercised with no real forge, git, or
 * detached process. Both address forms are driven through every one of those:
 * `{ tranche, id }` and a standalone `{ issue }`, which launches `task run
 * --issue <n>` instead and is refused when its number is closed, missing, or
 * claimed by a tranche. The protocol-level end-to-end path (a real client over
 * stdio, disconnect leaves one run) is `protocol.test.ts`.
 */

const REPO_ROOT = '/repo/checkout-a'
const CALLER: CallerContext = { caller: { id: 'operator-1' } }
const NO_CALLER: CallerContext = { caller: null }
const ISSUE = 601
/** A standalone task Issue: open, and claimed by no tranche — the one shape `{ issue }` accepts. */
const STANDALONE: TaskIssueFacts = { kind: 'issue', open: true, tranche: null }

/** A pid that has definitely already exited — `spawnSync` blocks until the child is gone before returning its pid (mirrors `task-status.test.ts`'s own `deadPid`). Used where the REAL `deriveLoopState` reads a lock's liveness, so a recycled or kernel pid can never read as running. */
function deadPid(): number {
  const r = spawnSync('true', [])
  if (typeof r.pid !== 'number') throw new Error('spawnSync did not report a pid')
  return r.pid
}

function memStore(): { store: RequestStore; map: Map<string, StartRecord> } {
  const map = new Map<string, StartRecord>()
  return {
    map,
    store: {
      existing: (requestId) => map.get(requestId) ?? null,
      claim(record) {
        const existing = map.get(record.requestId)
        if (existing) return { claimed: false, record: existing }
        map.set(record.requestId, record)
        return { claimed: true, record }
      },
      update(record) {
        // Never creates a claim — the same rule the durable store's own `r+`
        // write enforces.
        if (map.has(record.requestId)) map.set(record.requestId, record)
      },
      release(requestId) {
        map.delete(requestId)
      }
    }
  }
}

type LaunchRecord = { ref: TaskToolRef; agent: AgentVendor; issue: number }

function harness(
  overrides: {
    launch?: (target: LaunchRecord, meta: { requestId: string; caller: string }) => LaunchResult | Promise<LaunchResult>
    repoRoot?: string | null
    agent?: 'claude' | 'codex' | null
    resolveIssue?: (ref: TaskToolRef) => number | null
    issueFacts?: (issue: number) => TaskIssueFacts
    isRunAlive?: (issue: number) => boolean
    loopState?: (issue: number, ref: TaskToolRef, ownRequestId: string) => TaskLoopState
    pauseDisposition?: (issue: number) => PauseDisposition
    heldAgent?: (issue: number) => AgentVendor | null
    resume?: (
      input: { task: TaskToolRef },
      ctx: CallerContext
    ) => TaskToolCallResult<TaskResumeResult> | Promise<TaskToolCallResult<TaskResumeResult>>
    rulingPlacement?: (issue: number) => RulingPlacement | null
    isPidAlive?: (pid: number) => boolean
    processSnapshot?: (pid: number) => ProcessSnapshot | null
    captureChildSnapshot?: (pid: number) => ProcessSnapshot | null
    pruneClaims?: () => void
    now?: () => string
    readiness?: StartReadinessDeps
    hostPause?: () => HostPause | null
    taskHold?: (issue: number) => TaskHold | null
    waitingStart?: (issue: number) => RoomRunWait | null
    recordStart?: StartRecorder
  } = {}
) {
  const launches: LaunchRecord[] = []
  const resumes: { task: TaskToolRef }[] = []
  const { store, map } = memStore()
  const handler = createTaskStartHandler({
    ...(overrides.recordStart ? { recordStart: overrides.recordStart } : {}),
    ...(overrides.readiness ? { readiness: overrides.readiness } : {}),
    ...(overrides.hostPause ? { hostPause: overrides.hostPause } : {}),
    ...(overrides.taskHold ? { taskHold: overrides.taskHold } : {}),
    ...(overrides.waitingStart ? { waitingStart: overrides.waitingStart } : {}),
    repoRoot: () => overrides.repoRoot ?? REPO_ROOT,
    store,
    agent: () => (overrides.agent === undefined ? 'claude' : overrides.agent),
    resolveIssue: overrides.resolveIssue ?? (() => ISSUE),
    issueFacts: overrides.issueFacts ?? (() => STANDALONE),
    isRunAlive: overrides.isRunAlive ?? (() => true),
    // `not_started` by default: every pre-existing case here drives a task
    // `task_start` owns, so the state gate must be transparent to them.
    loopState: overrides.loopState ?? (() => ({ kind: 'not_started' })),
    // No pause holding the run — the disposition that matches the
    // `not_started` default above. It is read for every state but a live
    // driver now, so anything else here would refuse every case that does
    // not set its own.
    pauseDisposition: overrides.pauseDisposition ?? (() => 'none'),
    // No pause record by default, so the configured agent is the one used.
    heldAgent: overrides.heldAgent ?? (() => null),
    // The `task_resume` hand-off a `ruled` pause takes — records the call so a
    // test can prove the ruled path delegates rather than launching, and
    // answers a started continuation by default.
    resume: async (input, ctx) => {
      resumes.push(input)
      return (
        overrides.resume?.(input, ctx) ?? {
          ok: true,
          result: {
            task: ISSUE,
            pr: null,
            escalationId: 'esc-1',
            outcome: 'started',
            authenticatedBy: 'principal-1',
            authenticatedFrom: 'issue-1'
          }
        }
      )
    },
    // No ruling placement by default; the refusal falls back to generic text.
    rulingPlacement: overrides.rulingPlacement ?? (() => null),
    isPidAlive: overrides.isPidAlive ?? (() => false),
    processSnapshot: overrides.processSnapshot ?? (() => null),
    // The capture and the later check answer the same table by default, so a
    // fixture that sets one identity gets a claim that matches itself.
    captureChildSnapshot: overrides.captureChildSnapshot ?? overrides.processSnapshot ?? (() => null),
    pruneClaims: overrides.pruneClaims ?? (() => {}),
    launch: async (target, meta) => {
      launches.push(target)
      return (overrides.launch?.(target, meta) ?? { status: 'confirmed', pid: null }) as
        | LaunchResult
        | Promise<LaunchResult>
    },
    now: overrides.now ?? (() => '2026-01-01T00:00:00.000Z')
  })
  return { handler, launches, resumes, map }
}

const DEPENDENCY_FINDING =
  'dispatch-gate depends-on: task 10 depends on 9 (#9), whose PR is not merged yet — not dispatchable, it serializes behind it.'
const NOT_READY_FINDING = 'dispatch-gate depends-on: task 10 names an ambiguous bare edge'
const NOT_READY_OUTPUT = [
  '$ bun check-dispatch-readiness.ts --issue 601',
  JSON.stringify({ schema: 1, check: 'dispatch-readiness', severity: 'error', message: NOT_READY_FINDING }),
  '$ bun verify-dispatch.ts --issue 601 --existing-work',
  'dispatch-readiness: NOT READY',
  `  ✗ ${NOT_READY_FINDING}`,
  'verify-dispatch: NOT READY',
  'enforcement controls',
  'all required controls are active'
].join('\n')
const DEPENDENCY_OUTPUT = [
  '$ bun check-dispatch-readiness.ts --issue 601',
  JSON.stringify({ schema: 1, check: 'dispatch-readiness', severity: 'error', message: DEPENDENCY_FINDING }),
  '$ bun verify-dispatch.ts --issue 601 --existing-work',
  'dispatch-readiness: NOT READY',
  `  ✗ ${DEPENDENCY_FINDING}`,
  'leftover-detection: clean',
  'verify-dispatch: NOT READY',
  'all required controls are active'
].join('\n')
const FORGE_OUTAGE_OUTPUT = [
  '$ bun check-dispatch-readiness.ts --issue 601',
  '{"schema":1,"check":"dispatch-readiness","severity":"error","message":"dispatch-gate prior-tranche-archival severity:infra — could not read the active tranches (Command failed: gh issue list --repo o/r)."}',
  '$ bun verify-dispatch.ts --issue 601 --existing-work',
  'verify-dispatch: READY TO DISPATCH',
  'enforcement controls',
  'all required controls are active'
].join('\n')

function readinessOf(
  output: string,
  facts: { openPr?: boolean; pause?: boolean } = {}
): { deps: StartReadinessDeps; checks: string[] } {
  const checks: string[] = []
  return {
    checks,
    deps: {
      branchFor: (issue) => `task/issue-${issue}`,
      openPullRequest: () => facts.openPr ?? false,
      heldPause: () => facts.pause ?? false,
      check: (branch) => {
        checks.push(branch)
        return { ready: false, output }
      }
    }
  }
}

describe('task_start fresh-start readiness', () => {
  it('refuses a not-ready fresh start with every finding, before any claim is written', async () => {
    const { deps, checks } = readinessOf(NOT_READY_OUTPUT)
    const { handler, launches, map } = harness({ readiness: deps })
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toContain(NOT_READY_FINDING)
      expect(result.error.message).toContain('verify-dispatch: NOT READY')
    }
    expect(checks).toEqual([`task/issue-${ISSUE}`])
    expect(launches).toHaveLength(0)
    expect(map.size).toBe(0)
  })

  it('starts a task whose only finding is an unmerged dependency', async () => {
    const { deps } = readinessOf(DEPENDENCY_OUTPUT)
    const { handler, launches } = harness({ readiness: deps })
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(result.ok).toBe(true)
    expect(launches).toHaveLength(1)
  })

  it('starts a task whose check could not read the forge', async () => {
    const { deps } = readinessOf(FORGE_OUTAGE_OUTPUT)
    const { handler, launches } = harness({ readiness: deps })
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(result.ok).toBe(true)
    expect(launches).toHaveLength(1)
  })

  it('does not refuse when the readiness read itself throws', async () => {
    const { deps } = readinessOf(NOT_READY_OUTPUT)
    const { handler, launches } = harness({
      readiness: {
        ...deps,
        check: () => {
          throw new Error('gh unavailable')
        }
      }
    })
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(result.ok).toBe(true)
    expect(launches).toHaveLength(1)
  })

  it('never checks a continuation: a held pause or an open pull request', async () => {
    for (const facts of [{ pause: true }, { openPr: true }]) {
      const { deps, checks } = readinessOf(NOT_READY_OUTPUT, facts)
      const { handler, launches } = harness({ readiness: deps })
      const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
      expect(result.ok).toBe(true)
      expect(checks).toEqual([])
      expect(launches).toHaveLength(1)
    }
  })

  it('answers a replayed claim from the claim without checking again', async () => {
    let ready = true
    const checks: string[] = []
    const deps: StartReadinessDeps = {
      branchFor: (issue) => `task/issue-${issue}`,
      openPullRequest: () => false,
      heldPause: () => false,
      check: (branch) => {
        checks.push(branch)
        return ready ? { ready: true, output: 'READY' } : { ready: false, output: NOT_READY_OUTPUT }
      }
    }
    const { handler, launches } = harness({ readiness: deps })
    const first = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    ready = false
    const second = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(first.ok && second.ok).toBe(true)
    if (second.ok) expect(second.result.started).toBe(false)
    expect(checks).toHaveLength(1)
    expect(launches).toHaveLength(1)
  })

  it('checks nothing when no readiness dependency is given', async () => {
    const { handler, launches } = harness()
    const result = await handler({ issue: ISSUE }, CALLER)
    expect(result.ok).toBe(true)
    expect(launches).toHaveLength(1)
  })
})

describe('task_start handler', () => {
  it('refuses malformed input with a validation error, before any caller check or launch', async () => {
    const { handler, launches } = harness()
    const result = await handler({}, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('validation')
    expect(launches).toHaveLength(0)
  })

  it('refuses with an authority error when the invocation context carries no caller', async () => {
    const { handler, launches } = harness()
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, NO_CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('authority')
    expect(launches).toHaveLength(0)
  })

  it('refuses before claiming when no `dispatch.agent` is configured (O2)', async () => {
    const { handler, launches, map } = harness({ agent: null })
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toContain('dispatch.agent')
    }
    expect(launches).toHaveLength(0)
    expect(map.size).toBe(0) // never claimed
  })

  it('launches with the configured agent and returns the durable run identity only once confirmed alive', async () => {
    const { handler, launches } = harness()
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.started).toBe(true)
    expect(result.result.run).toEqual({ tranche: 'task-operator-v1', id: '2' })
    expect(result.result.mode).toBe('attended')
    expect(result.result.requestId).toMatch(/^req_/)
    expect(launches).toEqual([{ ref: { tranche: 'task-operator-v1', id: '2' }, agent: 'claude', issue: ISSUE }])
  })

  it('is idempotent per request identity — a duplicate start returns the same run and launches nothing new', async () => {
    const { handler, launches } = harness()
    const first = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    const second = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(second.result.requestId).toBe(first.result.requestId)
    expect(second.result.started).toBe(false)
    expect(second.result.startedAt).toBe(first.result.startedAt)
    expect(launches).toHaveLength(1)
  })

  it('scopes the request identity to the caller — a different caller is a distinct start', async () => {
    const { handler, launches } = harness()
    const a = await handler({ tranche: 'task-operator-v1', id: '2' }, { caller: { id: 'operator-1' } })
    const b = await handler({ tranche: 'task-operator-v1', id: '2' }, { caller: { id: 'operator-2' } })
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.result.requestId).not.toBe(b.result.requestId)
    expect(launches).toHaveLength(2)
  })

  it('scopes the request identity to the local checkout — two repos sharing the durable store never collide', async () => {
    const launches: LaunchRecord[] = []
    const { store: sharedStore } = memStore()
    const handlerFor = (root: string) =>
      createTaskStartHandler({
        repoRoot: () => root,
        store: sharedStore,
        agent: () => 'claude',
        resolveIssue: () => ISSUE,
        issueFacts: () => STANDALONE,
        isRunAlive: () => true,
        loopState: () => ({ kind: 'not_started' }),
        pauseDisposition: () => 'none',
        heldAgent: () => null,
        resume: async () => ({
          ok: false as const,
          error: { kind: 'precondition' as const, message: 'not used in this test' }
        }),
        rulingPlacement: () => null,
        isPidAlive: () => false,
        processSnapshot: () => null,
        captureChildSnapshot: () => null,
        pruneClaims: () => {},
        launch: async (target) => {
          launches.push(target)
          return { status: 'confirmed', pid: null }
        },
        now: () => '2026-01-01T00:00:00.000Z'
      })
    const a = await handlerFor('/repo/checkout-a')({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    const b = await handlerFor('/repo/checkout-b')({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.result.requestId).not.toBe(b.result.requestId)
    expect(a.result.started).toBe(true)
    expect(b.result.started).toBe(true)
    expect(launches).toHaveLength(2)
  })

  it('is unaffected by a flaky repo lookup — the same underlying checkout always computes the same identity', async () => {
    // A network-resolved repo (the old identity input) can return successfully
    // on one call and fail transiently on the next for the same checkout;
    // `repoRoot` never does, since it is local and synchronous — this pins that
    // the identity computation itself has no such input to begin with.
    const { handler: first } = harness({ repoRoot: REPO_ROOT })
    const a = await first({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    const { handler: second } = harness({ repoRoot: REPO_ROOT })
    const b = await second({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.result.requestId).toBe(b.result.requestId)
  })

  it('refuses when the task has no resolvable Issue — never launches blind', async () => {
    const { handler, launches, map } = harness({ resolveIssue: () => null })
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('infrastructure')
    expect(launches).toHaveLength(0)
    expect(map.size).toBe(0) // claim released — no stale record blocking a retry
  })

  it('releases the claimed identity when the launch fails synchronously, so a retry can start it', async () => {
    let fail = true
    const { handler, launches, map } = harness({
      launch: () => {
        if (fail) throw new Error('launcher missing')
        return { status: 'confirmed', pid: null }
      }
    })
    const first = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(first.ok).toBe(false)
    if (!first.ok) expect(first.error.kind).toBe('infrastructure')
    expect(map.size).toBe(0) // claim released — no stale record blocking a retry

    fail = false
    const retry = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(retry.ok).toBe(true)
    if (retry.ok) expect(retry.result.started).toBe(true)
    expect(launches).toHaveLength(2) // the failed attempt, then the retry
  })

  it('reports a failed start carrying the run’s own error output, and releases the claim (O1)', async () => {
    const { handler, launches, map } = harness({
      launch: () => ({
        status: 'exited',
        error: new Error('process exited before its driver confirmed alive (code 2)')
      })
    })
    const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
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
    let alive = false
    const { handler, launches } = harness({
      launch: () => (alive ? { status: 'confirmed', pid: null } : { status: 'exited', error: new Error('no agent') })
    })
    const first = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(first.ok).toBe(false)

    alive = true
    const retry = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(retry.ok).toBe(true)
    if (retry.ok) expect(retry.result.started).toBe(true)
    expect(launches).toHaveLength(2)
  })

  it('reports a launch still alive when the confirm wait ends as started, and keeps its claim (O1)', async () => {
    // The failure this closes: `task run` renders and posts the frozen brief
    // and runs its start-of-run sweep BEFORE the loop writes its driver lock,
    // so a real launch routinely outlasts a bounded wait. The process is
    // alive — the run is coming up, and reporting it failed (and releasing
    // its claim) is what let a repeat call put a second developer on the
    // branch.
    const { handler, launches, map } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      isRunAlive: () => false // no driver lock yet — that is the whole case
    })
    const result = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.started).toBe(true)
    expect(launches).toHaveLength(1)
    expect(map.size).toBe(1) // the claim is KEPT — a repeat call has something to replay
    expect([...map.values()][0]?.pid).toBe(4242) // …and it names the process it launched
  })

  it('never launches a second run while the launched process is still alive, however old the claim (O2)', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { handler, launches } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      isRunAlive: () => false, // still preparing: no driver lock has appeared
      isPidAlive: (pid) => pid === 4242,
      now: () => now
    })
    const first = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(first.ok).toBe(true)

    // Past even the stale-claim grace, with the run still preparing: the
    // driver lock cannot answer yet, and the launched process can.
    now = new Date(Date.parse(now) + START_STALE_CLAIM_GRACE_MS + 60_000).toISOString()
    const second = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.result.started).toBe(false) // replayed, never relaunched
    expect(launches).toHaveLength(1)
  })

  it("records the child's identity beside its pid, so a recycled pid is not read as the launch still coming up", async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const child = { ppid: 1, startedAt: 'Wed Jan  1 00:00:00 2026', command: 'bun' }
    let snapshot: ProcessSnapshot | null = child
    const { handler, map, launches } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      isRunAlive: () => false,
      isPidAlive: (pid) => pid === 4242, // the NUMBER is live either way
      processSnapshot: () => snapshot,
      now: () => now
    })
    const first = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(first.ok).toBe(true)
    expect([...map.values()][0]?.childStartedAt).toBe(child.startedAt)
    expect([...map.values()][0]?.childCommand).toBe(child.command)

    // Same pid, different process: the claim is dead and an identical call
    // launches again rather than replaying a start that is gone.
    snapshot = { ppid: 1, startedAt: 'Wed Jan  1 09:00:00 2026', command: 'nginx' }
    now = new Date(Date.parse(now) + START_STALE_CLAIM_GRACE_MS + 60_000).toISOString()
    const second = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.result.started).toBe(true)
    expect(launches).toHaveLength(2)
  })

  it('captures the child identity through the SETTLING read, never the plain one', async () => {
    // A `#!/usr/bin/env node` launcher execs twice, so `comm` read the instant
    // spawn returns can name `env` rather than the image that survives — and a
    // capture that never matches a later re-read makes `claimLaunchIsAlive`
    // call a live launch gone, which is how the supersede path stops refusing
    // a second launch.
    const settled = { ppid: 1, startedAt: 'Wed Jan  1 00:00:00 2026', command: 'bun' }
    const midExec = { ppid: 1, startedAt: 'Wed Jan  1 00:00:00 2026', command: 'env' }
    const { handler, map } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      processSnapshot: () => midExec,
      captureChildSnapshot: () => settled
    })
    expect((await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)).ok).toBe(true)
    expect([...map.values()][0]?.childCommand).toBe('bun')
  })

  it('prunes the claims already proven dead before writing another', async () => {
    let pruned = 0
    const { handler } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      pruneClaims: () => {
        pruned += 1
      }
    })
    expect((await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)).ok).toBe(true)
    expect(pruned).toBe(1)
  })

  it('marks a claim whose launch was CONFIRMED, so no later read calls that run a start still coming up', async () => {
    const { handler, map } = harness({
      launch: () => ({ status: 'confirmed', pid: 4242 }),
      now: () => '2026-01-01T00:00:00.000Z'
    })
    const result = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(result.ok).toBe(true)
    expect([...map.values()][0]?.confirmedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('marks a confirmed launch that reported no pid at all', async () => {
    const { handler, map } = harness({
      launch: () => ({ status: 'confirmed', pid: null }),
      now: () => '2026-01-01T00:00:00.000Z'
    })
    const result = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(result.ok).toBe(true)
    expect([...map.values()][0]?.confirmedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('leaves a launch that only ever reported `starting` unmarked — its driver has not appeared', async () => {
    const { handler, map } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      now: () => '2026-01-01T00:00:00.000Z'
    })
    const result = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(result.ok).toBe(true)
    expect([...map.values()][0]?.confirmedAt).toBeUndefined()
  })

  it('supersedes a stale claim once the process it launched has exited too (O2)', async () => {
    // The other half of the same rule: a recorded pid is a liveness signal,
    // never a permanent block. Once it is gone and no driver lock exists, the
    // claim is dead and an identical call launches again.
    let now = '2026-01-01T00:00:00.000Z'
    let childAlive = true
    const { handler, launches } = harness({
      launch: () => ({ status: 'starting', pid: 4242 }),
      isRunAlive: () => false,
      isPidAlive: () => childAlive,
      now: () => now
    })
    expect((await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)).ok).toBe(true)

    now = new Date(Date.parse(now) + START_STALE_CLAIM_GRACE_MS + 60_000).toISOString()
    childAlive = false
    const second = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.result.started).toBe(true)
    expect(launches).toHaveLength(2)
  })

  it('replays a claim still within its own confirm window without checking liveness or relaunching (O3, no race)', async () => {
    // `now` never advances past the claim's own `startedAt` — this call must
    // never treat a fresh claim as dead just because it cannot yet observe a
    // driver lock a concurrent launch may still be in the middle of writing.
    const { handler, launches, map } = harness({ isRunAlive: () => false })
    const first = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    const second = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(second.result.started).toBe(false)
    expect(launches).toHaveLength(1)
    expect(map.size).toBe(1)
  })

  it('supersedes a stale claim whose task has no live driver, and relaunches (O3)', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { handler, launches, map } = harness({ isRunAlive: () => false, now: () => now })
    const first = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.result.started).toBe(true)

    // Time passes well past the confirm window — the driver this claim named
    // has since died (`isRunAlive` returns false throughout).
    now = new Date(Date.parse(now) + START_STALE_CLAIM_GRACE_MS + 1_000).toISOString()
    const second = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.result.started).toBe(true) // superseded and relaunched, not replayed
    expect(second.result.requestId).toBe(first.result.requestId) // same identity throughout
    expect(launches).toHaveLength(2)
    expect(map.size).toBe(1)
  })

  it('never supersedes a stale claim whose task still has a live driver — replays instead', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { handler, launches } = harness({ isRunAlive: () => true, now: () => now })
    const first = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(first.ok).toBe(true)

    now = new Date(Date.parse(now) + START_STALE_CLAIM_GRACE_MS + 1_000).toISOString()
    const second = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.result.started).toBe(false) // still alive — a genuine replay
    expect(launches).toHaveLength(1)
  })

  describe('the state gate — every run state has one tool, and this one names it', () => {
    it('re-attaches a run that exited with no pause record, rather than refusing it', async () => {
      // The live failure this closes: a driver ended by a signal mid developer
      // dispatch wrote no pause, so `task_resume` refused it for want of one —
      // and the doctrine named no other tool. `runTask` re-attaches to the
      // task's own open pull request whenever no driver is live, so the start
      // path is the continuation path for this state.
      const { handler, launches } = harness({
        loopState: () => ({ kind: 'exited', reason: 'signal', lastDecision: 'developer_dispatched' })
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.result.started).toBe(true)
      expect(launches).toHaveLength(1)
    })

    it('refuses a task whose driver is live, naming `task_status`, and never claims the identity', async () => {
      const { handler, launches, map } = harness({
        loopState: () => ({ kind: 'running', pid: 9091, startedAt: '2026-01-01T00:00:00.000Z' })
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('task_status')
        expect(result.error.message).toContain('9091')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0) // released — the refusal never blocks the tool that does own this state
    })

    it('refuses a start already coming up, naming `task_status`, and never claims the identity', async () => {
      // The same request never reaches this gate — its own claim replays
      // before any state is read — so a call that DOES reach it with a start
      // in flight is a different caller or a different payload, about to put
      // a second developer on one branch in the window before the first
      // start's driver lock exists.
      const { handler, launches, map } = harness({
        loopState: () => ({ kind: 'starting', requestId: 'a1b2c3d4e5f60718', startedAt: '2026-01-01T00:00:00.000Z' })
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('task_status')
        expect(result.error.message).toContain('a1b2c3d4e5f60718')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0)
    })

    it('refuses a second developer once the real derivation reads a fresh start over an earlier exit record (O1)', async () => {
      // The reported failure, end to end and through the REAL `deriveLoopState`,
      // not an injected state: a task whose previous run exited on a signal (a
      // dead lock AND a `driver_exited` trace) was started again, and the
      // accepted start's own driver lock had not appeared yet. Before the fix the
      // derivation read that window as `exited` — a state THIS gate launches — so
      // a second caller reaching it put a second developer on the one branch. The
      // fresh claim now outranks the exit trace, the state reads `starting`, and
      // the gate refuses, naming `task_status`.
      const root = mkdtempSync(join(tmpdir(), 'vinaya-start-gate-'))
      try {
        const REF = { tranche: 'unattended-run-v1', id: '17' } as const
        // The previous run's remains, under the Issue the ref resolves to.
        const taskDir = join(root, 'tasks-execution', String(ISSUE))
        mkdirSync(taskDir, { recursive: true })
        writeFileSync(
          join(taskDir, 'driver.pid.json'),
          JSON.stringify({ pid: deadPid(), startedAt: '2026-09-26T09:00:00.000Z' }),
          'utf8'
        )
        appendRoleLine(
          loopLogPathFor(null, ISSUE, root),
          'dev-review-loop',
          'driver_exited: reason=signal last_decision=dispatch_developer'
        )
        // A start ANOTHER caller already has in flight for this task — its claim
        // on disk, its driver lock not yet written. Its request identity is not
        // this call's own, so the state read below does not exclude it.
        const claimDir = join(root, 'tasks-execution', 'unscoped', 'control')
        mkdirSync(claimDir, { recursive: true })
        writeFileSync(
          join(claimDir, 'start-request-deadbeefdeadbeef.json'),
          JSON.stringify({
            requestId: 'deadbeefdeadbeef',
            caller: 'operator-2',
            target: REF,
            startedAt: '2026-09-26T10:00:00.000Z'
          }),
          'utf8'
        )
        // A fixed clock inside the claim's own grace, and no pid alive: a fresh
        // claim reads `starting` on age alone, whatever a pid says.
        const claimStateDeps: StartClaimDeps = {
          claims: readStartClaims,
          isPidAlive: () => false,
          snapshot: () => null,
          now: () => '2026-09-26T10:00:10.000Z'
        }
        const { handler, launches, map } = harness({
          loopState: (issue, ref, ownRequestId) =>
            deriveLoopState(root, issue, { repo: null, loopsRoot: root }, () =>
              readStartClaim(
                root,
                issue,
                'issue' in ref ? null : { tranche: ref.tranche, id: ref.id },
                claimStateDeps,
                ownRequestId
              )
            )
        })
        const result = await handler(REF, CALLER)
        expect(result.ok).toBe(false)
        if (!result.ok) {
          expect(result.error.kind).toBe('precondition')
          expect(result.error.message).toContain('task_status')
          expect(result.error.message).toContain('deadbeefdeadbeef')
        }
        expect(launches).toHaveLength(0)
        // Its own claim released, so the tool that does own this state is not blocked.
        expect(map.size).toBe(0)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })

    it('starts a start that did not come up — the one claim state whose own action is this tool', async () => {
      // What bounds the refusal above: a claim stops reading `starting` once
      // its grace has passed with its process gone, and this state is the
      // doctrine's `task_start` row. Refusing both would stand the Operator
      // in front of a task with no driver and nothing that starts one.
      const { handler, launches } = harness({
        loopState: () => ({
          kind: 'start_did_not_come_up',
          requestId: 'a1b2c3d4e5f60718',
          startedAt: '2026-01-01T00:00:00.000Z'
        })
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      expect(launches).toHaveLength(1)
    })

    it("reads the state for the ADDRESS this start names, and excludes this call's own claim", async () => {
      // A claim written against a tranche ordinal names that ordinal, not the
      // Issue number, so a state read that was handed no address could never
      // match one — and the `starting` refusal above would be dead code for
      // the address form every tranche task uses. The request identity goes
      // with it because this call's OWN claim is already on disk by now:
      // counted, it would make every start a duplicate of itself.
      const seen: Array<{ ref: TaskToolRef; ownRequestId: string }> = []
      const { handler, launches, map } = harness({
        loopState: (_issue, ref, ownRequestId) => {
          seen.push({ ref, ownRequestId })
          return { kind: 'not_started' }
        }
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      expect(launches).toHaveLength(1)
      expect(seen).toHaveLength(1)
      expect(seen[0]?.ref).toEqual({ tranche: 'unattended-run-v1', id: '17' })
      // The identity this call claimed and the one it hands the reader are the
      // same string — the claim it must not be refused by.
      expect(seen[0]?.ownRequestId).toBe([...map.keys()][0] as string)
    })

    it('refuses a pause still awaiting a decision, naming `task_resume`, and never claims the identity', async () => {
      // Load-bearing, not cosmetic: `runTask` continues a paused task from its
      // pause, so without this gate `task_start` would walk straight past the
      // ruling `task_resume` exists to require.
      const { handler, launches, map } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'awaiting_ruling'
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('task_resume')
        expect(result.error.message).toContain('Principal ruling')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0)
    })

    it('continues a ruled pause by handing it to task_resume, never by launching itself (O1)', async () => {
      // A ruling that postdates the pause is already posted: the authentication
      // `task_resume` makes has, in effect, passed. `task_start` finishes it by
      // delegating to the resume handler — reusing its resolution write and Log
      // event — rather than relaunching `task run` past that authentication.
      const { handler, launches, resumes } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'ruled'
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.result.started).toBe(true)
      expect(launches).toHaveLength(0) // never its own launch
      expect(resumes).toEqual([{ task: { tranche: 'unattended-run-v1', id: '17' } }])
    })

    it('reports a ruled continuation already launched by an earlier call as started:false', async () => {
      const { handler } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'ruled',
        resume: () => ({
          ok: true,
          result: {
            task: ISSUE,
            pr: 900,
            escalationId: 'esc-1',
            outcome: 'already_resumed',
            authenticatedBy: 'principal-1',
            authenticatedFrom: '900-9'
          }
        })
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.result.started).toBe(false)
    })

    it('releases its claim and surfaces the error when the ruled hand-off refuses, so a retry re-delegates', async () => {
      let refuseOnce = true
      const { handler, map, resumes } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'ruled',
        resume: () =>
          refuseOnce
            ? { ok: false, error: { kind: 'authority', message: 'ruling went stale between the read and the call' } }
            : {
                ok: true,
                result: {
                  task: ISSUE,
                  pr: 900,
                  escalationId: 'esc-1',
                  outcome: 'started',
                  authenticatedBy: 'principal-1',
                  authenticatedFrom: '900-10'
                }
              }
      })
      const first = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(first.ok).toBe(false)
      if (!first.ok) expect(first.error.kind).toBe('authority')
      expect(map.size).toBe(0) // claim released — a retry is not stuck replaying a continuation that never happened

      refuseOnce = false
      const retry = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(retry.ok).toBe(true)
      if (retry.ok) expect(retry.result.started).toBe(true)
      expect(resumes).toHaveLength(2) // re-delegated, not stuck
    })

    it('is idempotent for a ruled pause — a repeat of the same request hands it over once', async () => {
      const { handler, resumes } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'ruled'
      })
      const first = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      const second = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(first.ok && second.ok).toBe(true)
      if (second.ok) expect(second.result.started).toBe(false)
      expect(resumes).toHaveLength(1) // the claim this call kept replays, never a second hand-off
    })

    it('names the pull request, the next marker and the command when a pause still awaits a ruling (O2)', async () => {
      const { handler } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'awaiting_ruling',
        rulingPlacement: () => ({ pr: 517, issue: 601, nextOrdinal: 4 })
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.message).toContain('PR #517')
        expect(result.error.message).toContain(rulingCommand('pr', 517))
        expect(result.error.message).toContain('<!-- vinaya:principal:ruling:517-4 -->')
        expect(result.error.message).toContain('task_resume')
      }
    })

    it('names the Issue and the marker for a pause that predates any pull request (O2)', async () => {
      const { handler } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'awaiting_ruling',
        rulingPlacement: () => ({ pr: null, issue: 729, nextOrdinal: 1 })
      })
      const result = await handler({ issue: 729 }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.message).toContain('Issue #729')
        expect(result.error.message).toContain(rulingCommand('issue', 729))
        expect(result.error.message).toContain('<!-- vinaya:principal:ruling:729-1 -->')
      }
    })

    it('continues a pause whose ruling was already given and whose driver then died', async () => {
      // The stranding this closes: the resolution record already holds the
      // Principal's `resume`, so `task_resume` replays `already_resumed` and
      // launches nothing at all. Refusing here too left that run with no tool.
      const { handler, launches } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'resolved_resume'
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.result.started).toBe(true)
      expect(launches).toHaveLength(1)
    })

    it('continues a recoverable infrastructure pause, which no Principal ever rules on', async () => {
      // The loop waives a ruling for this reason inside its own retry bound
      // and recovers itself. `task_resume` carries no such waiver and refuses
      // `authority` for a ruling nobody posts for an automatic hiccup, so
      // this tool is the one that moves it.
      const { handler, launches } = harness({
        loopState: () => ({ kind: 'paused', reason: 'infrastructure', round: 2 }),
        pauseDisposition: () => 'self_resuming'
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.result.started).toBe(true)
      expect(launches).toHaveLength(1)
    })

    it('continues a held pause under the agent that run was dispatched with, not the configured one', async () => {
      // `runTask` takes its resume path for any task with a pause record,
      // and the loop refuses outright when the agent it is handed is not the
      // one that pause was dispatched with. Relaunching under whatever
      // `dispatch.agent` the repository configures today kills the run on
      // arrival — and `task_resume` answers `already_resumed` without
      // launching for a ruled pause, so that state would have nothing left
      // that moves it.
      for (const disposition of ['resolved_resume', 'self_resuming'] as const) {
        const { handler, launches } = harness({
          agent: 'claude',
          loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
          pauseDisposition: () => disposition,
          heldAgent: () => 'codex'
        })
        const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
        expect(result.ok).toBe(true)
        expect(`${disposition}: ${launches[0]?.agent}`).toBe(`${disposition}: codex`)
      }
    })

    it('falls back to the configured agent for a pause whose record names none', async () => {
      // A legacy pause records no agent, and the loop accepts the one it is
      // handed in that case.
      const { handler, launches } = harness({
        agent: 'codex',
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'resolved_resume',
        heldAgent: () => null
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      expect(launches[0]?.agent).toBe('codex')
    })

    it("starts a fresh run under the configured agent — a held run's agent is not consulted", async () => {
      const asked: number[] = []
      const { handler, launches } = harness({
        agent: 'claude',
        loopState: () => ({ kind: 'not_started' }),
        pauseDisposition: () => 'none',
        heldAgent: (issue) => {
          asked.push(issue)
          return 'codex'
        }
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      expect(launches[0]?.agent).toBe('claude')
      expect(asked).toEqual([])
    })

    it('refuses a pause already resolved as cancel, naming `task_cancel` rather than restarting it', async () => {
      const { handler, launches, map } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'resolved_cancel'
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('task_cancel')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0)
    })

    it('refuses a pause whose driver was killed, though the state reads exited, not paused', async () => {
      // `task run` composes the WATCHING driver, which retains its lock at
      // every pause reason, so a killed pause leaves a dead lock plus an
      // exit trace and derives `exited` while its record still holds the
      // run. Asking for the disposition only when the state read `paused`
      // let exactly this pause launch past the ruling the refusal requires.
      const { handler, launches, map } = harness({
        loopState: () => ({ kind: 'exited', reason: 'signal', lastDecision: 'dispatch_developer' }),
        pauseDisposition: () => 'awaiting_ruling'
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('task_resume')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0)
    })

    it('reads the disposition for every state but a live driver — a running task needs no pause read', async () => {
      const asked: number[] = []
      const record = (kind: 'exited' | 'running') =>
        harness({
          loopState: () =>
            kind === 'running'
              ? { kind: 'running', pid: 9091, startedAt: '2026-01-01T00:00:00.000Z' }
              : { kind: 'exited', reason: 'signal', lastDecision: 'dispatch_developer' },
          pauseDisposition: (issue) => {
            asked.push(issue)
            return 'none'
          }
        })

      const live = record('running')
      await live.handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(asked).toEqual([]) // a live driver is refused on the state alone

      const dead = record('exited')
      const result = await dead.handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(true)
      expect(asked).toHaveLength(1) // …every other state asks the record itself
    })

    it('refuses when the pause record or its resolution cannot be read, rather than guessing', async () => {
      const { handler, launches, map } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => 'unreadable'
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('could not read')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0)
    })

    it('releases its claim when a state read throws, so a retry is not stuck replaying a run that never began', async () => {
      // `readIfExists` rethrows anything that is not ENOENT, so a real
      // filesystem error here would otherwise escape the handler with the
      // claim already written.
      let fail = true
      const { handler, launches, map } = harness({
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 2 }),
        pauseDisposition: () => {
          if (fail) throw new Error('EACCES: permission denied')
          return 'self_resuming'
        }
      })
      const first = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(first.ok).toBe(false)
      if (!first.ok) {
        expect(first.error.kind).toBe('infrastructure')
        expect(first.error.message).toContain('EACCES')
      }
      expect(map.size).toBe(0) // released — no claim held over a run that never started
      expect(launches).toHaveLength(0)

      fail = false
      const retry = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(retry.ok).toBe(true)
      if (retry.ok) expect(retry.result.started).toBe(true)
      expect(launches).toHaveLength(1)
    })

    it('launches for every state neither of those two names — never started, no driver, published', async () => {
      const states: TaskLoopState[] = [{ kind: 'not_started' }, { kind: 'no_driver' }, { kind: 'published', round: 3 }]
      for (const state of states) {
        const { handler, launches } = harness({ loopState: () => state })
        const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
        expect(result.ok).toBe(true)
        expect(launches).toHaveLength(1)
      }
    })

    it('reads the state after the Issue resolves, so an unresolvable target still refuses first', async () => {
      // Ordering matters: the state read is keyed by Issue number, so a target
      // that resolves to none must never reach it.
      let stateReads = 0
      const { handler } = harness({
        resolveIssue: () => null,
        loopState: () => {
          stateReads += 1
          return { kind: 'not_started' }
        }
      })
      const result = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.kind).toBe('infrastructure')
      expect(stateReads).toBe(0)
    })

    it('never re-reads the state on an idempotent replay — the gate guards a launch, not an answer', async () => {
      let state: TaskLoopState = { kind: 'not_started' }
      const { handler, launches } = harness({ loopState: () => state })
      const first = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(first.ok).toBe(true)
      // The very run this call started is now live; a replay of the same
      // identity must still answer with it rather than refuse its own run.
      state = { kind: 'running', pid: 9091, startedAt: '2026-01-01T00:00:00.000Z' }
      const second = await handler({ tranche: 'unattended-run-v1', id: '17' }, CALLER)
      expect(second.ok).toBe(true)
      if (!second.ok) return
      expect(second.result.started).toBe(false)
      expect(launches).toHaveLength(1)
    })
  })

  describe('a standalone task Issue — the `{ issue }` address form', () => {
    it('launches the run that Issue number names, and reports it only once confirmed alive', async () => {
      const { handler, launches } = harness({ resolveIssue: (ref) => ('issue' in ref ? ref.issue : ISSUE) })
      const result = await handler({ issue: 729 }, CALLER)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.result.started).toBe(true)
      expect(result.result.run).toEqual({ issue: 729 })
      expect(result.result.mode).toBe('attended')
      // The Issue it confirms against is the number itself — nothing resolved
      // over the tranche-labeled list, which would not contain it.
      expect(launches).toEqual([{ ref: { issue: 729 }, agent: 'claude', issue: 729 }])
    })

    it('is idempotent per request identity exactly as a tranche start is', async () => {
      const { handler, launches } = harness({ resolveIssue: (ref) => ('issue' in ref ? ref.issue : ISSUE) })
      const first = await handler({ issue: 729 }, CALLER)
      const second = await handler({ issue: 729 }, CALLER)
      expect(first.ok && second.ok).toBe(true)
      if (!first.ok || !second.ok) return
      expect(second.result.requestId).toBe(first.result.requestId)
      expect(second.result.started).toBe(false)
      expect(second.result.run).toEqual({ issue: 729 })
      expect(launches).toHaveLength(1)
    })

    it('never shares a claim with a tranche ref that resolves to the same Issue', async () => {
      // The trap this rules out: both forms addressing Issue 729 would collapse
      // into one claim, and the second call would replay a run it never started.
      const { handler, launches } = harness({ resolveIssue: () => 729 })
      const byIssue = await handler({ issue: 729 }, CALLER)
      const byOrdinal = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
      expect(byIssue.ok && byOrdinal.ok).toBe(true)
      if (!byIssue.ok || !byOrdinal.ok) return
      expect(byIssue.result.requestId).not.toBe(byOrdinal.result.requestId)
      expect(byIssue.result.started).toBe(true)
      expect(byOrdinal.result.started).toBe(true)
      expect(launches).toHaveLength(2)
    })

    it('leaves the tranche form byte-for-byte as it was — same launch, same Issue resolution (O2)', async () => {
      const seen: TaskToolRef[] = []
      const { handler, launches } = harness({
        resolveIssue: (ref) => {
          seen.push(ref)
          return ISSUE
        }
      })
      const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.result.run).toEqual({ tranche: 'task-operator-v1', id: '2' })
      expect(seen).toEqual([{ tranche: 'task-operator-v1', id: '2' }])
      expect(launches).toEqual([{ ref: { tranche: 'task-operator-v1', id: '2' }, agent: 'claude', issue: ISSUE }])
    })

    it('never reads the forge for a tranche target — the labeled-Issue resolution already proves that one', async () => {
      const { handler } = harness({
        issueFacts: () => {
          throw new Error('issueFacts must not be consulted for a tranche target')
        }
      })
      const result = await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
      expect(result.ok).toBe(true)
    })

    it('supersedes a stale claim whose Issue has no live driver, and relaunches it (O3)', async () => {
      let now = '2026-01-01T00:00:00.000Z'
      const { handler, launches, map } = harness({
        resolveIssue: (ref) => ('issue' in ref ? ref.issue : ISSUE),
        isRunAlive: () => false,
        now: () => now
      })
      const first = await handler({ issue: 729 }, CALLER)
      expect(first.ok).toBe(true)
      if (!first.ok) return
      expect(first.result.started).toBe(true)

      now = new Date(Date.parse(now) + START_STALE_CLAIM_GRACE_MS + 1_000).toISOString()
      const second = await handler({ issue: 729 }, CALLER)
      expect(second.ok).toBe(true)
      if (!second.ok) return
      expect(second.result.started).toBe(true) // superseded and relaunched, not replayed
      expect(second.result.requestId).toBe(first.result.requestId)
      expect(second.result.run).toEqual({ issue: 729 })
      expect(launches).toEqual([
        { ref: { issue: 729 }, agent: 'claude', issue: 729 },
        { ref: { issue: 729 }, agent: 'claude', issue: 729 }
      ])
      expect(map.size).toBe(1)
    })

    it('replays a stale claim whose Issue still has a live driver, launching nothing new (O3)', async () => {
      let now = '2026-01-01T00:00:00.000Z'
      const { handler, launches } = harness({
        resolveIssue: (ref) => ('issue' in ref ? ref.issue : ISSUE),
        isRunAlive: () => true,
        now: () => now
      })
      expect((await handler({ issue: 729 }, CALLER)).ok).toBe(true)
      now = new Date(Date.parse(now) + START_STALE_CLAIM_GRACE_MS + 1_000).toISOString()
      const second = await handler({ issue: 729 }, CALLER)
      expect(second.ok).toBe(true)
      if (!second.ok) return
      expect(second.result.started).toBe(false)
      expect(launches).toHaveLength(1)
    })

    it('refuses an Issue that belongs to a tranche, naming the tranche and the form to use (O3)', async () => {
      const { handler, launches, map } = harness({
        issueFacts: () => ({ kind: 'issue', open: true, tranche: 'unattended-run-v1' })
      })
      const result = await handler({ issue: 750 }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('unattended-run-v1')
        expect(result.error.message).toContain('{ tranche, id }')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0) // the refusal left no claim behind
    })

    it('refuses a closed Issue (O3)', async () => {
      const { handler, launches, map } = harness({
        issueFacts: () => ({ kind: 'issue', open: false, tranche: null })
      })
      const result = await handler({ issue: 729 }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('closed')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0)
    })

    it('refuses a number that is no Issue at all (O3)', async () => {
      const { handler, launches, map } = harness({ issueFacts: () => ({ kind: 'not_found' }) })
      const result = await handler({ issue: 99999 }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('precondition')
        expect(result.error.message).toContain('does not exist')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0)
    })

    it('reports a forge read that failed as infrastructure, not as a bad Issue number', async () => {
      // The distinction matters to the caller: a retry is worth making here,
      // and is not worth making for a closed or tranche-owned Issue.
      const { handler, launches, map } = harness({
        issueFacts: () => ({ kind: 'unreadable', detail: 'gh: could not connect to api.github.com' })
      })
      const result = await handler({ issue: 729 }, CALLER)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.kind).toBe('infrastructure')
        expect(result.error.detail).toContain('api.github.com')
      }
      expect(launches).toHaveLength(0)
      expect(map.size).toBe(0) // released — an identical retry launches again
    })

    it('refuses an unknown field in either form — the union stays strict', async () => {
      const { handler, launches } = harness()
      for (const input of [
        { issue: 729, agent: 'claude' },
        { tranche: 'demo', id: '1', agent: 'claude' }
      ]) {
        const result = await handler(input, CALLER)
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error.kind).toBe('validation')
      }
      expect(launches).toHaveLength(0)
    })
  })

  /**
   * The durable store reads a record back in either shape it has ever been
   * written: a tranche start's request identity is unchanged by the widening
   * that added the `{ issue }` form, so a claim an older build wrote is found at
   * the very same path by this one — and reading it as a `{ target }` record
   * would replay a run with no identity at all.
   */
  describe('normalizeStartRecord — a claim file written by any build', () => {
    const base = { requestId: 'req_x', caller: 'operator-1', startedAt: '2026-01-01T00:00:00.000Z' }

    it('reads the flat tranche shape an older build wrote as a tranche target', () => {
      expect(normalizeStartRecord({ ...base, tranche: 'demo', id: '3' })).toEqual({
        ...base,
        target: { tranche: 'demo', id: '3' }
      })
    })

    it('reads back the launched pid a live claim recorded, and ignores one that is not a whole number', () => {
      expect(normalizeStartRecord({ ...base, target: { issue: 729 }, pid: 4242 })).toEqual({
        ...base,
        target: { issue: 729 },
        pid: 4242
      })
      // A record from a build that never wrote one, or a junk value, simply
      // carries no pid — the supersede path then falls back to the driver
      // lock alone, exactly as it did before.
      expect(normalizeStartRecord({ ...base, target: { issue: 729 }, pid: 'nope' })).toEqual({
        ...base,
        target: { issue: 729 }
      })
    })

    it('reads both current shapes unchanged', () => {
      expect(normalizeStartRecord({ ...base, target: { tranche: 'demo', id: '3' } })).toEqual({
        ...base,
        target: { tranche: 'demo', id: '3' }
      })
      expect(normalizeStartRecord({ ...base, target: { issue: 729 } })).toEqual({ ...base, target: { issue: 729 } })
    })

    it('reads nothing out of a record whose own requestId could name a path', () => {
      // `release` hands this identity to `rmSync` through the store's own path
      // builder, so a body carrying a traversal sequence — or anything that is
      // not a request identity — is never a record this store reads back.
      for (const requestId of ['../../../etc/passwd', 'a b', 'a/b', '', 'x'.repeat(200)]) {
        expect(normalizeStartRecord({ ...base, requestId, target: { issue: 729 } })).toBeNull()
      }
      expect(isSafeRequestId('a1b2c3d4e5f60718')).toBe(true)
      expect(isSafeRequestId('../escape')).toBe(false)
    })

    it('reads nothing out of a record that is neither shape', () => {
      expect(normalizeStartRecord(null)).toBeNull()
      expect(normalizeStartRecord('a string')).toBeNull()
      expect(normalizeStartRecord({ ...base })).toBeNull() // no target, no legacy tranche/id
      expect(normalizeStartRecord({ ...base, target: { issue: 'not-a-number' } })).toBeNull()
      expect(normalizeStartRecord({ target: { issue: 729 } })).toBeNull() // no identity fields
    })
  })

  /**
   * The start-side resolver `defaultResolveIssue` binds (O1/O2): it reads the
   * open tranche-labeled Issues directly and resolves an ordinal WITHOUT ever
   * asking whether the task's brief is frozen — the whole point, since
   * `task_start` starts a planned task `task run` preparation has not frozen
   * yet. The `gh` stub below returns a bare `issue list` and FAILS LOUDLY if
   * `issue view` is ever called, which is exactly how a frozen-brief check
   * would show up — so a green run proves the resolver never makes one.
   */
  describe('resolveOpenTaskIssueForRef — the start-side resolver over open, planned Issues', () => {
    let sandbox: string
    let savedPath: string | undefined

    function withStubbedForge(issuesJson: string, run: () => void): void {
      sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-start-resolve-'))
      const gh = join(sandbox, 'gh')
      writeFileSync(
        gh,
        `#!/bin/sh
if [ "$1" = "issue" ] && [ "$2" = "list" ]; then
  cat <<'JSON'
${issuesJson}
JSON
  exit 0
fi
echo "gh stub: unexpected call (a frozen-brief check would land here): $*" >&2
exit 1
`,
        { mode: 0o755 }
      )
      chmodSync(gh, 0o755)
      savedPath = process.env.PATH
      process.env.PATH = `${sandbox}:${process.env.PATH ?? ''}`
      try {
        run()
      } finally {
        if (savedPath === undefined) delete process.env.PATH
        else process.env.PATH = savedPath
        rmSync(sandbox, { recursive: true, force: true })
      }
    }

    // A planned task Issue: open, tranche-labeled, its title carrying the
    // ordinal — and NO frozen brief. `resolveIssueForRef`'s status-list read
    // would skip it; this resolver must find it (O1).
    const PLANNED_ISSUES = JSON.stringify([
      {
        number: 741,
        title: '[unattended-run-v1] 10 — a planned task, brief not frozen',
        labels: [{ name: 'vinaya/tranche:unattended-run-v1' }]
      },
      {
        number: 742,
        title: '[unattended-run-v1] 11 — another planned task',
        labels: [{ name: 'vinaya/tranche:unattended-run-v1' }]
      }
    ])

    it('resolves a planned task whose brief is not frozen — the open, labeled Issue task run preparation resolves (O1)', () => {
      withStubbedForge(PLANNED_ISSUES, () => {
        expect(resolveOpenTaskIssueForRef({ tranche: 'unattended-run-v1', id: '10' })).toBe(741)
      })
    })

    it('refuses (null) an ordinal that names no open task Issue — never resolves blind (O2)', () => {
      withStubbedForge(PLANNED_ISSUES, () => {
        expect(resolveOpenTaskIssueForRef({ tranche: 'unattended-run-v1', id: '99' })).toBeNull()
      })
    })

    it('returns a raw Issue ref unchanged, with no forge read at all', () => {
      // No stub on PATH: an `{ issue }` ref must never shell out to `gh`.
      expect(resolveOpenTaskIssueForRef({ issue: 741 })).toBe(741)
    })
  })

  /**
   * `deps.issueFacts` binds this: the one `gh issue view` read that decides
   * whether a bare Issue number is startable. Driven against a `gh` stub on
   * `PATH`, the same way the start-side resolver above is.
   */
  describe('readTaskIssueFacts — what the forge says about one Issue number', () => {
    function withGh(script: string, run: () => void): void {
      const sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-start-facts-'))
      const gh = join(sandbox, 'gh')
      writeFileSync(gh, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
      chmodSync(gh, 0o755)
      const savedPath = process.env.PATH
      process.env.PATH = `${sandbox}:${process.env.PATH ?? ''}`
      try {
        run()
      } finally {
        if (savedPath === undefined) delete process.env.PATH
        else process.env.PATH = savedPath
        rmSync(sandbox, { recursive: true, force: true })
      }
    }

    it('reads an open, unlabeled Issue as a standalone one', () => {
      withGh(`echo '{"state":"OPEN","labels":[{"name":"bug"}]}'`, () => {
        expect(readTaskIssueFacts(729)).toEqual({ kind: 'issue', open: true, tranche: null })
      })
    })

    it('reads the tranche off the LABEL, never off a title that happens to look like one', () => {
      withGh(`echo '{"state":"OPEN","labels":[{"name":"vinaya/tranche:unattended-run-v1"},{"name":"bug"}]}'`, () => {
        expect(readTaskIssueFacts(750)).toEqual({ kind: 'issue', open: true, tranche: 'unattended-run-v1' })
      })
      // A `[slug] 3`-shaped title with no tranche label stays standalone — the
      // label is what decides a task's identity everywhere else in this codebase.
      withGh(`echo '{"state":"OPEN","labels":[]}'`, () => {
        expect(readTaskIssueFacts(729)).toEqual({ kind: 'issue', open: true, tranche: null })
      })
    })

    it('reads a closed Issue as closed', () => {
      withGh(`echo '{"state":"CLOSED","labels":[]}'`, () => {
        expect(readTaskIssueFacts(729)).toEqual({ kind: 'issue', open: false, tranche: null })
      })
    })

    it('tells a number that names no Issue apart from a forge read that failed', () => {
      withGh(`echo 'gh: Could not resolve to an Issue with the number 99999.' >&2\nexit 1`, () => {
        expect(readTaskIssueFacts(99999)).toEqual({ kind: 'not_found' })
      })
      withGh(`echo 'error connecting to api.github.com' >&2\nexit 1`, () => {
        // No real waits: a dropped connection is read again before it is unreadable.
        const facts = readTaskIssueFacts(729, undefined, () => {})
        expect(facts.kind).toBe('unreadable')
        if (facts.kind === 'unreadable') expect(facts.detail).toContain('api.github.com')
      })
    })

    it('reports output it cannot parse as unreadable, never as a startable Issue', () => {
      withGh(`echo 'not json at all'`, () => {
        expect(readTaskIssueFacts(729).kind).toBe('unreadable')
      })
      // A well-formed JSON body with no `state` field is the same failure —
      // never silently read as open.
      withGh(`echo '{"labels":[]}'`, () => {
        expect(readTaskIssueFacts(729).kind).toBe('unreadable')
      })
    })
  })

  describe('defaultLaunch — the real spawn, confirmed on a real driver lock', () => {
    let sandbox: string

    function cleanup(): void {
      if (sandbox) rmSync(sandbox, { recursive: true, force: true })
    }

    it('resolves alive once the launched process writes its own driver lock', async () => {
      sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-start-launch-'))
      try {
        const script = join(sandbox, 'stays-alive.sh')
        const dir = join(sandbox, 'tasks-execution', String(ISSUE))
        mkdirSync(dir, { recursive: true })
        writeFileSync(
          script,
          `#!/bin/sh\necho '{"pid": '"$$"', "startedAt": "2026-01-01T00:00:00.000Z"}' > "${dir}/driver.pid.json"\nexec sleep 3\n`,
          { mode: 0o755 }
        )
        const original = process.env[TASK_RUN_COMMAND_ENV]
        process.env[TASK_RUN_COMMAND_ENV] = script
        try {
          const outcome = await defaultLaunch(
            { ref: { tranche: 'task-operator-v1', id: '2' }, agent: 'claude', issue: ISSUE },
            { requestId: 'req_x', caller: 'operator-1' },
            sandbox
          )
          expect(outcome.status).toBe('confirmed')
        } finally {
          if (original === undefined) delete process.env[TASK_RUN_COMMAND_ENV]
          else process.env[TASK_RUN_COMMAND_ENV] = original
        }
      } finally {
        cleanup()
      }
    })

    it('spawns `task run --issue <n>` for a standalone Issue, and `task run <tranche> <id>` for a tranche task', async () => {
      sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-start-launch-'))
      try {
        const argvLog = join(sandbox, 'argv.log')
        const script = join(sandbox, 'record-argv.sh')
        const dir = join(sandbox, 'tasks-execution', String(ISSUE))
        mkdirSync(dir, { recursive: true })
        writeFileSync(
          script,
          `#!/bin/sh\necho "$@" >> "${argvLog}"\necho '{"pid": '"$$"', "startedAt": "2026-01-01T00:00:00.000Z"}' > "${dir}/driver.pid.json"\nexec sleep 3\n`,
          { mode: 0o755 }
        )
        const original = process.env[TASK_RUN_COMMAND_ENV]
        process.env[TASK_RUN_COMMAND_ENV] = script
        try {
          const byIssue = await defaultLaunch(
            { ref: { issue: ISSUE }, agent: 'claude', issue: ISSUE },
            { requestId: 'req_issue', caller: 'operator-1' },
            sandbox
          )
          expect(byIssue.status).toBe('confirmed')
          const byTranche = await defaultLaunch(
            { ref: { tranche: 'demo', id: '3' }, agent: 'codex', issue: ISSUE },
            { requestId: 'req_tranche', caller: 'operator-1' },
            sandbox
          )
          expect(byTranche.status).toBe('confirmed')
          expect(readFileSync(argvLog, 'utf8').trim().split('\n')).toEqual([
            `task run --issue ${ISSUE} --agent claude`,
            'task run demo 3 --agent codex'
          ])
        } finally {
          if (original === undefined) delete process.env[TASK_RUN_COMMAND_ENV]
          else process.env[TASK_RUN_COMMAND_ENV] = original
        }
      } finally {
        cleanup()
      }
    })

    /**
     * The whole failure, end to end, against a REAL detached process: a
     * launcher whose preparation outlasts the confirm wait — exactly what
     * `task run` does on a real repository, where posting the frozen brief
     * and the start-of-run sweep are forge-bound steps that run before the
     * loop writes any lock. The wait is shortened here so the fixture takes
     * a second rather than the shipped thirty; nothing else is faked.
     */
    describe('a launcher slower than the confirm wait', () => {
      /** Writes its driver lock only AFTER the wait below has ended, then stays alive — and records every argv it was called with, so "launched nothing" is an observation, not an assumption. */
      function slowLauncher(root: string, argvLog: string): string {
        const script = join(root, 'slow-launcher.sh')
        const dir = join(root, 'tasks-execution', String(ISSUE))
        mkdirSync(dir, { recursive: true })
        writeFileSync(
          script,
          `#!/bin/sh\necho "$@" >> "${argvLog}"\nsleep 1\necho '{"pid": '"$$"', "startedAt": "2026-01-01T00:00:00.000Z"}' > "${dir}/driver.pid.json"\nexec sleep 5\n`,
          { mode: 0o755 }
        )
        return script
      }

      function killGroup(pid: number | null): void {
        if (pid === null) return
        try {
          // Detached, so the child leads its own process group — the whole
          // group goes, never a stray `sleep` left on the machine.
          process.kill(-pid, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }

      async function until(predicate: () => boolean, budgetMs: number): Promise<boolean> {
        const deadline = Date.now() + budgetMs
        while (Date.now() < deadline) {
          if (predicate()) return true
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        return predicate()
      }

      it('is reported as starting with its process alive, and is confirmed on the next read (O3)', async () => {
        sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-start-slow-'))
        const original = process.env[TASK_RUN_COMMAND_ENV]
        let launched: number | null = null
        try {
          process.env[TASK_RUN_COMMAND_ENV] = slowLauncher(sandbox, join(sandbox, 'argv.log'))
          const outcome = await defaultLaunch(
            { ref: { tranche: 'unattended-run-v1', id: '14' }, agent: 'claude', issue: ISSUE },
            { requestId: 'req_slow', caller: 'operator-1' },
            sandbox,
            200
          )
          expect(outcome.status).toBe('starting')
          if (outcome.status !== 'starting') return
          launched = outcome.pid
          // The wait genuinely ended first: no lock yet…
          expect(readDriverLock(sandbox, ISSUE)).toBeNull()
          // …and the process it launched is alive, which is what makes this a
          // started run rather than a failed one.
          expect(outcome.pid).not.toBeNull()
          expect(outcome.pid === null || isDriverPidAlive(outcome.pid)).toBe(true)

          // The run comes up after the call returned — the next read finds it.
          expect(await until(() => readDriverLock(sandbox, ISSUE) !== null, 8_000)).toBe(true)
          const lock = readDriverLock(sandbox, ISSUE)
          expect(lock !== null && isDriverPidAlive(lock.pid)).toBe(true)
        } finally {
          killGroup(launched)
          if (original === undefined) delete process.env[TASK_RUN_COMMAND_ENV]
          else process.env[TASK_RUN_COMMAND_ENV] = original
          cleanup()
        }
      })

      it('keeps its claim, so a repeat call replays it and launches nothing (O2, O3)', async () => {
        sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-start-slow-'))
        const argvLog = join(sandbox, 'argv.log')
        const original = process.env[TASK_RUN_COMMAND_ENV]
        let launched: number | null = null
        try {
          process.env[TASK_RUN_COMMAND_ENV] = slowLauncher(sandbox, argvLog)
          let now = '2026-01-01T00:00:00.000Z'
          const { handler, launches } = harness({
            // The real launcher, the real spawn, the real confirm race — only
            // the wait is shortened.
            launch: (target, meta) => {
              const outcome = defaultLaunch(target, meta, sandbox, 200)
              return outcome.then((result) => {
                if (result.status !== 'exited') launched = result.pid
                return result
              })
            },
            // The real observables the shipped deps bind, pointed at the sandbox.
            isRunAlive: (issue) => {
              const lock = readDriverLock(sandbox, issue)
              return lock !== null && isDriverPidAlive(lock.pid)
            },
            isPidAlive: isDriverPidAlive,
            now: () => now
          })

          const first = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
          expect(first.ok).toBe(true)
          if (!first.ok) return
          expect(first.result.started).toBe(true)

          // Past even the stale-claim grace, while the launcher is still
          // preparing: the only thing that can say the run is alive is the
          // process itself, and it does.
          now = new Date(Date.parse(now) + START_STALE_CLAIM_GRACE_MS + 60_000).toISOString()
          const second = await handler({ tranche: 'unattended-run-v1', id: '14' }, CALLER)
          expect(second.ok).toBe(true)
          if (!second.ok) return
          expect(second.result.started).toBe(false) // replayed
          expect(second.result.requestId).toBe(first.result.requestId)
          expect(launches).toHaveLength(1)

          // Let the launcher finish coming up, then read its own record of
          // what it was asked to do: ONE invocation, never two developers on
          // one branch.
          expect(await until(() => readDriverLock(sandbox, ISSUE) !== null, 8_000)).toBe(true)
          expect(readFileSync(argvLog, 'utf8').trim().split('\n')).toEqual([
            'task run unattended-run-v1 14 --agent claude'
          ])
        } finally {
          killGroup(launched)
          if (original === undefined) delete process.env[TASK_RUN_COMMAND_ENV]
          else process.env[TASK_RUN_COMMAND_ENV] = original
          cleanup()
        }
      })
    })

    it('reports a real ENOENT through its own LaunchResult, never as an unhandled error', async () => {
      sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-start-launch-'))
      try {
        const original = process.env[TASK_RUN_COMMAND_ENV]
        process.env[TASK_RUN_COMMAND_ENV] = '/does/not/exist/vinaya-launcher-fixture'
        try {
          const outcome = await defaultLaunch(
            { ref: { tranche: 'task-operator-v1', id: '2' }, agent: 'claude', issue: ISSUE },
            { requestId: 'req_x', caller: 'operator-1' },
            sandbox
          )
          expect(outcome.status).toBe('exited')
          if (outcome.status === 'exited') expect(outcome.error.message).toContain('ENOENT')
        } finally {
          if (original === undefined) delete process.env[TASK_RUN_COMMAND_ENV]
          else process.env[TASK_RUN_COMMAND_ENV] = original
        }
      } finally {
        cleanup()
      }
    })
  })
})

describe('the program a task start spawns', () => {
  const START = join(import.meta.dir, '../../../loops/dev-review/run-control/start')
  const TASK_ARGS = ['task', 'run', 'task-operator-v1', '2', '--agent', 'claude']

  /** A `#!/bin/sh` program that records its name and arguments, one run per line. */
  const recorder = (path: string, record: string, name: string) => {
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> '${record}'\n`)
    chmodSync(path, 0o755)
  }

  /** Calls `defaultLaunch` of `module` from a process of `runtime` with exactly `env`. */
  const launch = (runtime: string, module: string, folder: string, env: Record<string, string>) => {
    const caller = join(folder, 'caller.mjs')
    writeFileSync(
      caller,
      `import { defaultLaunch } from ${JSON.stringify(module)}
await defaultLaunch(
  { ref: { tranche: 'task-operator-v1', id: '2' }, agent: 'claude', issue: 101 },
  { requestId: 'req_built', caller: 'operator-1' },
  ${JSON.stringify(join(folder, 'runtime'))}
)
`
    )
    const run = spawnSyncBudgeted(runtime, [caller], { cwd: folder, env, encoding: 'utf8' })
    expect({ status: run.status, stderr: run.stderr }).toMatchObject({ status: 0 })
  }

  it("a built copy on Node starts its own package's entry on Node, whatever the PATH holds, unless overridden", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-task-start-built-')))
    try {
      const packageDir = join(folder, 'node_modules/@attalabs/vinaya')
      const module = await buildForNode(`${START}.ts`, packageDir, 'start-module')
      const record = join(folder, 'started.log')
      writeFileSync(
        join(packageDir, 'dist/index.js'),
        `import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(record)}, JSON.stringify({ runtime: process.execPath, args: process.argv.slice(2) }) + '\\n')
`
      )
      const decoys = join(folder, 'decoys')
      const empty = join(folder, 'empty')
      mkdirSync(decoys)
      mkdirSync(empty)
      recorder(join(decoys, 'vinaya'), record, 'decoy')
      const override = join(folder, 'override')
      recorder(override, record, 'override')
      const node = nodePath()
      const started = () => {
        const lines = readFileSync(record, 'utf8').trim().split('\n')
        rmSync(record)
        return lines
      }
      const own = [JSON.stringify({ runtime: node, args: TASK_ARGS })]

      launch(node, module, folder, { PATH: `${decoys}:/usr/bin:/bin`, HOME: folder })
      expect(started()).toEqual(own)
      launch(node, module, folder, { PATH: empty, HOME: folder })
      expect(started()).toEqual(own)
      launch(node, module, folder, { PATH: `${decoys}:/usr/bin:/bin`, HOME: folder, [TASK_RUN_COMMAND_ENV]: override })
      expect(started()).toEqual([`override ${TASK_ARGS.join(' ')}`])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }, 120_000)

  it('from source it starts the `vinaya` on the PATH', () => {
    const folder = mkdtempSync(join(tmpdir(), 'vinaya-task-start-source-'))
    try {
      const record = join(folder, 'started.log')
      recorder(join(folder, 'vinaya'), record, 'on-path')
      launch(process.execPath, `${START}.ts`, folder, { PATH: `${folder}:/usr/bin:/bin`, HOME: folder })
      expect(readFileSync(record, 'utf8')).toBe(`on-path ${TASK_ARGS.join(' ')}\n`)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }, 120_000)
})

describe('defaultPauseDisposition: a pause the run finished past', () => {
  const TASK_ID = 3044
  const PAUSED_AT = '2026-12-21T03:25:30.000Z'

  const withSandbox = (logLines: string[], body: (root: string) => void): void => {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-start-finished-'))
    try {
      const taskDir = join(root, 'tasks-execution', String(TASK_ID))
      mkdirSync(join(taskDir, 'control', 'resolution'), { recursive: true })
      writeFileSync(
        join(taskDir, 'control', 'pause-state.json'),
        JSON.stringify({
          task: TASK_ID,
          round: 1,
          head: 'abc123',
          branch: 'task/batch-end-state-v1/2',
          prNumber: null,
          reason: 'infrastructure',
          pausedAt: PAUSED_AT,
          infrastructureRetries: 1
        }),
        'utf8'
      )
      writeFileSync(
        join(taskDir, 'control', 'resolution', `${TASK_ID}-1-abc123.json`),
        JSON.stringify({
          version: 1,
          kind: 'resolution',
          task: TASK_ID,
          escalationId: `${TASK_ID}-1-abc123`,
          decision: 'resume',
          authenticatedBy: 'driver-self',
          authenticatedFrom: 'self-recovery',
          consumedAt: '2026-12-21T03:26:00.000Z'
        }),
        'utf8'
      )
      mkdirSync(join(taskDir, 'output'), { recursive: true })
      writeFileSync(loopLogPathFor(null, TASK_ID, root), `${logLines.join('\n')}\n`, 'utf8')
      body(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('reads none once the run finished after the pause, and leaves the pause record unchanged', () => {
    withSandbox(
      [
        '2026-12-21T03:26:00.000Z  # Loop   Resumed',
        '2026-12-21T03:47:50.000Z  PR #9 was merged; ending',
        '2026-12-21T03:47:51.000Z  driver exited (finished, publish); driver lock cleared'
      ],
      (root) => {
        const path = join(root, 'tasks-execution', String(TASK_ID), 'control', 'pause-state.json')
        const before = readFileSync(path, 'utf8')
        expect(defaultPauseDisposition(TASK_ID, root)).toBe('none')
        expect(readFileSync(path, 'utf8')).toBe(before)
      }
    )
  })

  it('still reads resolved_resume when the resolved run has not finished since', () => {
    withSandbox(['2026-12-21T03:26:00.000Z  # Loop   Resumed'], (root) => {
      expect(defaultPauseDisposition(TASK_ID, root)).toBe('resolved_resume')
    })
  })
})

describe('task_start on a paused computer', () => {
  it('a paused computer refuses the start, claims nothing and hands no ruling on; after the lift it starts', async () => {
    let pause: HostPause | null = {
      kind: 'paused' as const,
      pausedBy: 'ada',
      pausedAt: '2026-12-20T10:00:00.000Z',
      reason: 'disk is full'
    }
    let pruned = 0
    for (const disposition of ['none', 'ruled'] as const) {
      const { handler, launches, resumes, map } = harness({
        hostPause: () => pause,
        pauseDisposition: () => disposition,
        pruneClaims: () => {
          pruned += 1
        }
      })
      const refused = await handler({ issue: ISSUE }, CALLER)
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
      expect({ claims: map.size, launches, resumes, pruned }).toEqual({
        claims: 0,
        launches: [],
        resumes: [],
        pruned: 0
      })
    }
    pause = null
    const { handler, launches } = harness({ hostPause: () => pause })
    const started = await handler({ issue: ISSUE }, CALLER)
    expect(started.ok).toBe(true)
    expect(launches).toHaveLength(1)
  })
})

describe('task_start of a labelled task', () => {
  it('hold label: the start is refused by Issue and by tranche, claiming nothing; without the label it starts', async () => {
    let hold: TaskHold | null = { kind: 'held', setBy: 'ada', setAt: '2026-12-20T10:00:00Z' }
    let pruned = 0
    const refs = [{ issue: ISSUE }, { tranche: 'task-run-v1', id: '2' }]
    for (const read of [hold, { kind: 'unreadable', detail: 'offline' } as TaskHold]) {
      hold = read
      for (const ref of refs) {
        const { handler, launches, resumes, map } = harness({
          taskHold: () => hold,
          pauseDisposition: () => 'ruled',
          pruneClaims: () => {
            pruned += 1
          }
        })
        const refused = await handler(ref, CALLER)
        expect(refused.ok).toBe(false)
        if (!refused.ok) {
          expect(refused.error.message).toContain(read.kind === 'held' ? 'set by ada' : 'could not be read')
          expect(refused.error.message).toContain('vinaya/blocked')
        }
        expect({ claims: map.size, launches, resumes, pruned }).toEqual({
          claims: 0,
          launches: [],
          resumes: [],
          pruned: 0
        })
      }
    }
    hold = null
    const { handler, launches } = harness({ taskHold: () => hold })
    expect((await handler({ issue: ISSUE }, CALLER)).ok).toBe(true)
    expect(launches).toHaveLength(1)
  })
})

describe('task_start of a start that waits for room', () => {
  it('a start that waits for room refuses a second one, with or without a claim, naming the waiting process', async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-start-waits-'))
    const record = (pid: number, childStartedAt: string | null) => {
      mkdirSync(join(runWaitPath(root, ISSUE), '..'), { recursive: true })
      writeFileSync(
        runWaitPath(root, ISSUE),
        JSON.stringify({
          schemaVersion: 1,
          reason: 'room',
          since: '2026-12-20T10:00:00.000Z',
          short: [{ amount: 'memory', availableBytes: 1, neededBytes: 2 }],
          pid,
          childStartedAt,
          childCommand: null
        })
      )
    }
    try {
      const { handler, launches, map } = harness({
        waitingStart: (issue) => liveRoomWait(root, issue),
        loopState: () => ({ kind: 'paused', reason: 'escalation', round: 1 }),
        pauseDisposition: () => 'resolved_resume'
      })
      record(process.pid, null)
      const refused = await handler({ issue: ISSUE }, CALLER)
      expect(refused.ok).toBe(false)
      if (!refused.ok) {
        expect(refused.error.message).toContain('already waits for room')
        expect(refused.error.message).toContain(`process ${process.pid}`)
      }
      expect({ claims: map.size, launches }).toEqual({ claims: 0, launches: [] })
      // A process that is gone, or one given the same number since, refuses nothing.
      record(deadPid(), null)
      expect(liveRoomWait(root, ISSUE)).toBeNull()
      record(process.pid, 'Mon Jan  1 00:00:00 2001')
      expect((await handler({ issue: ISSUE }, CALLER)).ok).toBe(true)
      expect(launches).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('task_start: the record of a start', () => {
  function recording(overrides: Parameters<typeof harness>[0] = {}) {
    const records: unknown[] = []
    const made = harness({ ...overrides, recordStart: (subject, refusal) => void records.push([subject, refusal]) })
    return { ...made, records }
  }

  it('a paused computer leaves one record with the task and the kind', async () => {
    const { handler, records } = recording({
      hostPause: () => ({ kind: 'paused', pausedBy: 'ada', pausedAt: '2026-12-20T10:00:00.000Z', reason: 'x' })
    })
    await handler({ issue: ISSUE }, CALLER)
    expect(records).toEqual([[{ issue: ISSUE }, 'host_paused']])
  })

  it('a held task leaves one record', async () => {
    const { handler, records } = recording({ taskHold: () => ({ kind: 'held', setBy: null, setAt: null }) })
    await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(records).toEqual([[{ tranche: 'task-operator-v1', n: '2', issue: ISSUE }, 'task_held']])
  })

  it('a task that is not ready leaves one record', async () => {
    const { handler, records } = recording({ readiness: readinessOf(NOT_READY_OUTPUT).deps })
    await handler({ tranche: 'task-operator-v1', id: '2' }, CALLER)
    expect(records).toEqual([[{ tranche: 'task-operator-v1', n: '2', issue: ISSUE }, 'task_not_ready']])
  })

  it('writes none when the launched command ended by itself, for wrong input, or for a resume it handed over', async () => {
    const ended = recording({ launch: () => ({ status: 'exited', error: new Error('the command refused') }) })
    expect((await ended.handler({ issue: ISSUE }, CALLER)).ok).toBe(false)
    const wrong = recording()
    expect((await wrong.handler({} as never, CALLER)).ok).toBe(false)
    const resumed = recording({ pauseDisposition: () => 'ruled' })
    await resumed.handler({ issue: ISSUE }, CALLER)
    expect(resumed.resumes).toHaveLength(1)
    expect([ended.records, wrong.records, resumed.records]).toEqual([[], [], []])
  })
})

describe('task_start: a launched command that ended before recording', () => {
  it('is recorded by the tool, once', async () => {
    const records: unknown[] = []
    const { handler } = harness({
      recordStart: (subject, refusal) => void records.push([subject, refusal]),
      launch: () => ({ status: 'exited', error: new Error('it crashed'), unrecorded: true })
    })
    await handler({ issue: ISSUE }, CALLER)
    expect(records).toEqual([[{ issue: ISSUE }, 'other']])
  })

  it('is told apart by the real launcher', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'start-unrecorded-')))
    const previous = process.env[TASK_RUN_COMMAND_ENV]
    process.env[TASK_RUN_COMMAND_ENV] = '/usr/bin/false'
    try {
      const outcome = await defaultLaunch(
        { ref: { issue: ISSUE }, agent: 'claude', issue: ISSUE },
        { requestId: 'unrecorded', caller: 'operator-1' },
        root,
        20_000
      )
      expect(outcome).toMatchObject({ status: 'exited', unrecorded: true })
    } finally {
      if (previous === undefined) delete process.env[TASK_RUN_COMMAND_ENV]
      else process.env[TASK_RUN_COMMAND_ENV] = previous
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('task_start of a slow start: the beginning of its own error text', () => {
  async function slowStart(earlier: string) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'start-late-')))
    const script = join(root, 'launcher.sh')
    writeFileSync(script, '#!/bin/sh\nsleep 1\necho "this refusal" >&2\nexit 1\n', { mode: 0o755 })
    const previous = process.env[TASK_RUN_COMMAND_ENV]
    process.env[TASK_RUN_COMMAND_ENV] = script
    try {
      const { handler } = harness({
        launch: (target, meta) => {
          const output = runPath(root, target.issue, {
            area: 'output',
            file: `task-start-${meta.requestId}.stderr.log`
          })
          mkdirSync(dirname(output), { recursive: true })
          if (earlier) writeFileSync(output, earlier)
          return defaultLaunch(target, meta, root, 100)
        }
      })
      const answer = await handler({ issue: ISSUE }, CALLER)
      const launched = answer.launched
      if (!launched) throw new Error('the slow start named no launch')
      while (isDriverPidAlive(launched.pid)) await new Promise((resolve) => setTimeout(resolve, 50))
      return { answer, launched, said: readCapturedStderr(launched.errorPath, launched.errorFrom) }
    } finally {
      if (previous === undefined) delete process.env[TASK_RUN_COMMAND_ENV]
      else process.env[TASK_RUN_COMMAND_ENV] = previous
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('names the process of the launch, beside the tool result', async () => {
    const { answer, launched, said } = await slowStart('')
    expect(answer).toMatchObject({ ok: true, result: { started: true } })
    expect(answer.ok && 'launched' in answer.result).toBe(false)
    expect(launched.pid).toBeGreaterThan(0)
    expect(launched.errorFrom).toBe(0)
    expect(said).toContain('this refusal')
  })

  it('reads only the new part of a file that holds an earlier start', async () => {
    const { launched, said } = await slowStart('an earlier refusal\n')
    expect(launched.errorFrom).toBe('an earlier refusal\n'.length)
    expect(said).toContain('this refusal')
    expect(said).not.toContain('earlier')
  })
})
