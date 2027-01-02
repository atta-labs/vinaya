import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acquireOwnership,
  consumeResolutionOnce,
  defaultControlStoreDeps,
  type EscalationInput,
  listStartedEffectKeys,
  markEffectUncertain,
  readResolution,
  readEffect,
  StaleEpochWriteError,
  writeEffect,
  writeEscalation
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import type { CallerContext } from '@harness/workflow/integration/server.js'
import { createTaskCancelHandler, type TaskCancelDeps } from '@harness/workflow/loops/dev-review/run-control/cancel.js'
import { cancelPausedTask, type CancelInput } from '@harness/workflow/loops/dev-review/driver/cancel.js'
import { CodeHostBudgetsSpentError } from '@harness/workflow/loops/dev-review/driver/developer-dispatch.js'
import {
  readPauseState,
  ReplayedResolutionError,
  writePauseState
} from '@harness/workflow/loops/dev-review/driver/pause-resume.js'
import { isolatedConfigFixture } from '@harness/kernel/conformance/unit/process-fixture'
import { type CommandRecord, type RecordScope, writeCommand } from '@harness/kernel/log/outside-log'
import { isolatedLocalCopy } from '@harness/workflow/integration/log/client/local-copy-fixture'

/**
 * `task_cancel` driven in-process against a real,
 * temp-directory-backed outbox/control-store, with `cancelPausedTask`
 * itself INJECTED (a fake standing in for the already-tested real one —
 * `dev-review-loop.test.ts` owns proving the real continuation's own
 * termination/fencing behavior; this suite proves the HANDLER's own
 * translation: outcome classification, idempotent replay, and the forged/
 * stale/wrong-target refusals it detects before ever calling the
 * continuation at all).
 */

/**
 * This process's OWN environment, when it is itself a
 * dispatched Developer/Reviewer session, carries `VINAYA_RUNTIME_DIR`
 * (checked before `$HOME` by `resolveRuntimeDirUncached`). Spreading
 * `...process.env` into these fixtures' real subprocesses hands them THIS
 * machine's real, shared runtime directory regardless of the fixture's own
 * isolated `$HOME` — confirmed live: this file's own `ISSUE`
 * collided with a stale record from an earlier leaked run of this exact
 * file. Same fix `dev-review-loop.test.ts`'s `fixtureChildEnv` already
 * applies.
 */
function stripVinayaEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  for (const key of Object.keys(out)) {
    if (key.startsWith('VINAYA_')) delete out[key]
  }
  // Left in place, a leaked GITHUB_ACTIONS makes a spawned child's own
  // log() resolve its destination to 'none' (log-sink.ts's
  // resolveLogDestinationFrom) instead of the folder/server a test expects
  // — the same leak the in-process loop harness guards against.
  delete out.GITHUB_ACTIONS
  return out
}

/**
 * This file's own doc comment above
 * claimed "the same fix `dev-review-loop.test.ts`'s `fixtureChildEnv`
 * already applies", but only the env-stripping half was ported: both
 * `execFileSync` calls below ran with no timeout, so the exact lock-
 * contention scenario this guards against (another fixture or task run still
 * holding this file's epoch/outbox path) hung synchronously forever with
 * zero diagnostic output rather than failing on a bounded budget with the
 * child's own stdout/stderr. Below the smallest `it(...)` timeout this file
 * uses, same as `dev-review-loop.test.ts`'s own `SUBPROCESS_BUDGET_MS`.
 */
const SUBPROCESS_BUDGET_MS = 18_000

function runFixtureScript(scriptPath: string, cwd: string, env: NodeJS.ProcessEnv): string {
  try {
    return execFileSync('bun', [scriptPath], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: SUBPROCESS_BUDGET_MS,
      killSignal: 'SIGKILL'
    })
  } catch (e) {
    const err = e as { signal?: string | null; stdout?: string; stderr?: string }
    if (err.signal) {
      throw new Error(
        `cancel.test.ts subprocess killed by ${err.signal} after exceeding its ${SUBPROCESS_BUDGET_MS}ms budget ` +
          `(script: ${scriptPath})\n--- stdout ---\n${err.stdout ?? ''}\n--- stderr ---\n${err.stderr ?? ''}`
      )
    }
    throw e
  }
}

const CALLER: CallerContext = { caller: { id: 'operator-1' } }
const NO_CALLER: CallerContext = { caller: null }
const ISSUE = 558
const PR = 900
const ESCALATION_ID = `${ISSUE}-1-headsha1`

let sandbox: string
let outbox: string
let controlStoreDeps: ReturnType<typeof defaultControlStoreDeps>

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'vinaya-task-cancel-'))
  outbox = join(sandbox, 'outbox')
  mkdirSync(outbox, { recursive: true })
  controlStoreDeps = defaultControlStoreDeps(() => join(outbox, 'tasks-execution'))
})

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

function writePause(overrides: Partial<Parameters<typeof writePauseState>[1]> = {}) {
  writePauseState(outbox, {
    task: ISSUE,
    round: 1,
    head: 'headsha1',
    branch: 'task/x/1',
    reason: 'escalation',
    pausedAt: '2026-01-01T00:00:00.000Z',
    escalationId: ESCALATION_ID,
    ...overrides,
    prNumber: overrides.prNumber === undefined ? PR : overrides.prNumber
  })
}

function writeEscalationFixture(overrides: Partial<EscalationInput> = {}) {
  const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'test-fixture')
  if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
  return writeEscalation(controlStoreDeps, ISSUE, acquired.epoch, {
    escalationId: ESCALATION_ID,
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

function harness(
  overrides: {
    rulings?: string[]
    newestRulingOrdinal?: number
    /** Rulings read off the task ISSUE — the only place a pause with no pull request could carry one. Defaults to none, so a test that does not post one proves the refusal. */
    issueRulings?: string[]
    newestIssueRulingOrdinal?: number
    hostname?: string
    rulingsAround?: TaskCancelDeps['fetchRulingOrdinalsAround']
    cancelResult?: { escalationId: string; fencedEffectKeys: string[] }
    cancelError?: Error
    /** Replaces the capturing writer, so a test can write through the run's own handle. */
    record?: (record: CommandRecord, scope: RecordScope) => void
  } = {}
) {
  const calls: CancelInput[] = []
  const prRulingReads: number[] = []
  const events: Array<{ operation: string; target: string; result: string; error_class: string | null }> = []
  const handler = createTaskCancelHandler({
    ...(overrides.rulingsAround ? { fetchRulingOrdinalsAround: overrides.rulingsAround } : {}),
    runtimeDir: () => outbox,
    resolveIssueForRef: () => ISSUE,
    fetchRulings: (pr) => {
      prRulingReads.push(pr)
      return overrides.rulings ?? ['LGTM, cancel.']
    },
    fetchNewestRulingOrdinal: (pr) => {
      prRulingReads.push(pr)
      return overrides.newestRulingOrdinal ?? 1
    },
    fetchIssueRulings: () => overrides.issueRulings ?? [],
    fetchNewestIssueRulingOrdinal: () => overrides.newestIssueRulingOrdinal ?? 0,
    hostname: () => overrides.hostname ?? 'test-host',
    cancelPausedTask: async (input) => {
      calls.push(input)
      if (overrides.cancelError) throw overrides.cancelError
      // The real cancel moves a spent escalation once its own ruling reads have answered.
      const held = readPauseState(outbox, ISSUE)
      if (held?.escalationId) input.moveSpentEscalation?.(held, held.escalationId)
      return {
        task: ISSUE,
        escalationId: overrides.cancelResult?.escalationId ?? ESCALATION_ID,
        fencedEffectKeys: overrides.cancelResult?.fencedEffectKeys ?? []
      }
    },
    record:
      overrides.record ??
      ((r, scope) => {
        // The record names the task the handler acts on, as its scope, never as the process's environment.
        expect(scope).toEqual({ task: ISSUE })
        events.push({ operation: r.action, target: r.target ?? '', result: r.result, error_class: r.errorType ?? null })
      })
  })
  return { handler, calls, events, prRulingReads }
}

describe('task_cancel handler', () => {
  it('refuses malformed input with a validation error', async () => {
    const { handler, calls } = harness()
    const result = await handler({}, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('validation')
    expect(calls).toHaveLength(0)
  })

  it('refuses with an authority error when the invocation context carries no caller', async () => {
    const { handler } = harness()
    const result = await handler({ task: { issue: ISSUE }, reason: 'no longer needed' }, NO_CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('authority')
  })

  it('refuses when no pause is recorded at all', async () => {
    const { handler, calls } = harness()
    const result = await handler({ task: { issue: ISSUE }, reason: 'no longer needed' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('precondition')
    expect(calls).toHaveLength(0)
  })

  it('rejects a forged decision — no Principal ruling posted yet', async () => {
    writePause()
    const { handler, calls } = harness({ rulings: [] })
    const result = await handler({ task: { issue: ISSUE }, reason: 'no longer needed' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('authority')
    expect(calls).toHaveLength(0)
  })

  it('rejects a stale ruling — its ordinal has not advanced past the one this escalation was already raised under', async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host', rulingOrdinal: 1 })
    const { handler, calls } = harness({ newestRulingOrdinal: 1 })
    const result = await handler({ task: { issue: ISSUE }, reason: 'no longer needed' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('authority')
      expect(result.error.message).toContain('no newer than the ruling this escalation was already raised under')
    }
    expect(calls).toHaveLength(0)
  })

  it('confirms a local cancel with nothing fenced', async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host' })
    const { handler, calls, events } = harness({ hostname: 'test-host' })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('confirmed')
    expect(result.result.pr).toBe(PR)
    expect(calls).toEqual([{ cancelPr: PR, agent: 'claude' }])
    expect(events).toEqual([{ operation: 'task_cancel', target: `task:${ISSUE}`, result: 'ok', error_class: null }])
  })

  it("writes one command.completed with its result to the run's local copy, filed under the task, and no earlier-format operation event (O2, O4)", async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host' })
    const copy = isolatedLocalCopy()
    try {
      const { handler } = harness({ hostname: 'test-host', record: writeCommand })
      const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
      expect(result.ok).toBe(true)
      const written = copy.events().filter((e) => e.name.startsWith('vinaya.command.'))
      expect(written.map((e) => e.name)).toEqual(['vinaya.command.completed'])
      expect(written[0]?.attributes).toMatchObject({
        'vinaya.outside.action': 'task_cancel',
        'vinaya.outside.target': `task:${ISSUE}`,
        'vinaya.result': 'ok',
        'vinaya.work.ref': String(ISSUE)
      })
      expect(copy.earlierFormatFiles()).toEqual([])
    } finally {
      copy.restore()
    }
  })

  it('reports pending when the run was dispatched on a different host', async () => {
    writePause()
    writeEscalationFixture({ host: 'a-different-host' })
    const { handler } = harness({ hostname: 'this-host' })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('pending')
  })

  it('reports uncertain when an in-flight effect had to be fenced', async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host' })
    const { handler } = harness({
      hostname: 'test-host',
      cancelResult: { escalationId: ESCALATION_ID, fencedEffectKeys: ['effect-1'] }
    })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('uncertain')
    expect(result.result.fencedEffectKeys).toEqual(['effect-1'])
  })

  it('reports the same truthful outcome again on a replayed cancel — never an error', async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host' })
    const { ReplayedResolutionError } = await import('@harness/workflow/loops/dev-review/driver/pause-resume.js')
    const err = new ReplayedResolutionError(ISSUE, ESCALATION_ID, {
      version: 1,
      kind: 'resolution',
      task: ISSUE,
      escalationId: ESCALATION_ID,
      decision: 'cancel',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `${PR}-1`,
      consumedAt: '2026-01-01T00:00:00.000Z'
    })
    const { handler } = harness({ hostname: 'test-host', cancelError: err })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('confirmed')
    expect(result.result.authenticatedBy).toBe('principal-1')
  })

  it('refuses a cancel against an escalation already resolved as resume', async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host' })
    const { ReplayedResolutionError } = await import('@harness/workflow/loops/dev-review/driver/pause-resume.js')
    const err = new ReplayedResolutionError(ISSUE, ESCALATION_ID, {
      version: 1,
      kind: 'resolution',
      task: ISSUE,
      escalationId: ESCALATION_ID,
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `${PR}-1`,
      consumedAt: '2026-01-01T00:00:00.000Z'
    })
    const { handler } = harness({ hostname: 'test-host', cancelError: err })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toContain('resume')
    }
  })

  it('cancels a held pause whose escalation was resolved before it was raised, once a newer ruling is posted', async () => {
    writePause()
    // The decision was consumed on the first of January; the same pause was raised again on the second.
    writeEscalationFixture({ host: 'test-host', recordedAt: '2026-01-02T00:00:00.000Z' })
    const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'test-fixture')
    if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
    consumeResolutionOnce(controlStoreDeps, ISSUE, acquired.epoch, {
      escalationId: ESCALATION_ID,
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `${PR}-1`,
      consumedAt: '2026-01-01T00:00:00.000Z'
    })
    const { handler, calls } = harness({ hostname: 'test-host', newestRulingOrdinal: 1 })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(true)
    // The pause now names a new escalation with no resolution; the consumed record is untouched.
    const held = readPauseState(outbox, ISSUE)
    expect(held?.escalationId).toBe(`${ESCALATION_ID}-2`)
    expect(readResolution(controlStoreDeps, ISSUE, `${ESCALATION_ID}-2`)).toEqual({ status: 'absent' })
    expect(readResolution(controlStoreDeps, ISSUE, ESCALATION_ID)).toMatchObject({
      status: 'ok',
      value: { decision: 'resume', consumedAt: '2026-01-01T00:00:00.000Z' }
    })
    expect(calls).toMatchObject([{ cancelPr: PR, agent: 'claude' }])
  })

  it('keeps refusing a stale ruling for a pause resolved before it was raised', async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host', recordedAt: '2026-01-02T00:00:00.000Z', rulingOrdinal: 1 })
    const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'test-fixture')
    if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
    consumeResolutionOnce(controlStoreDeps, ISSUE, acquired.epoch, {
      escalationId: ESCALATION_ID,
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `${PR}-1`,
      consumedAt: '2026-01-01T00:00:00.000Z'
    })
    const { handler, calls } = harness({ hostname: 'test-host', newestRulingOrdinal: 1 })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(false)
    expect(readPauseState(outbox, ISSUE)?.escalationId).toBe(ESCALATION_ID)
    expect(calls).toHaveLength(0)
  })

  it('refuses the ruling an earlier pause used, for a pause without a record of its own', async () => {
    writePause({ escalationId: undefined })
    writeEscalationFixture({ host: 'test-host' })
    const { handler, calls } = harness({
      hostname: 'test-host',
      newestRulingOrdinal: 1,
      rulingsAround: async () => ({ atPause: 1, newest: 1 })
    })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('fences a late in-flight effect on cancel — a write under the old epoch is refused after', async () => {
    // Exercises the SAME control-store primitives `cancelPausedTask`'s own
    // `resolveEscalation` + `fenceStartedEffectsAsUncertain` compose, against
    // this suite's own sandboxed `controlStoreDeps` (those two convenience
    // wrappers hardcode the real machine control store — see `resume.ts`'s
    // header on why this handler never calls them directly either), proving
    // O3's "cancel and fence a late result" end to end: a write still
    // `'started'` when cancellation runs is fenced to `'uncertain'`, and any
    // later attempt to complete it under the pre-cancel epoch is refused.
    const acquiredBefore = acquireOwnership(controlStoreDeps, ISSUE, 'developer-in-flight')
    if (!acquiredBefore.acquired) throw new Error('fixture: could not acquire epoch')
    const staleEpoch = acquiredBefore.epoch
    writeEffect(controlStoreDeps, ISSUE, staleEpoch, 'late-pr-comment', {
      operation: 'pr-comment',
      target: `pr:${PR}`,
      inputVersion: 1,
      payloadDigest: 'digest-1',
      status: 'started',
      recordedAt: '2026-01-01T00:00:00.000Z'
    })

    // The cancel itself: a fresh epoch, the resolution consumed exactly once,
    // then every still-`'started'` effect fenced under THAT epoch.
    const cancelAcquire = acquireOwnership(controlStoreDeps, ISSUE, 'cancel')
    if (!cancelAcquire.acquired) throw new Error('fixture: could not acquire cancel epoch')
    const consumed = consumeResolutionOnce(controlStoreDeps, ISSUE, cancelAcquire.epoch, {
      escalationId: ESCALATION_ID,
      decision: 'cancel',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `${PR}-1`,
      consumedAt: '2026-01-01T00:01:00.000Z'
    })
    expect(consumed.outcome).toBe('consumed')
    const fenced = listStartedEffectKeys(controlStoreDeps, ISSUE).map(
      (key) => markEffectUncertain(controlStoreDeps, ISSUE, cancelAcquire.epoch, key)?.key
    )
    expect(fenced).toEqual(['late-pr-comment'])
    expect(readEffect(controlStoreDeps, ISSUE, 'late-pr-comment')).toMatchObject({
      status: 'ok',
      value: { status: 'uncertain' }
    })

    // The late result: the in-flight write from BEFORE the cancel finally
    // tries to confirm itself, still holding the now-superseded `staleEpoch`.
    expect(() =>
      writeEffect(controlStoreDeps, ISSUE, staleEpoch, 'late-pr-comment', {
        operation: 'pr-comment',
        target: `pr:${PR}`,
        inputVersion: 1,
        payloadDigest: 'digest-1',
        status: 'verified',
        url: 'https://github.com/example/pr/comment/1',
        recordedAt: '2026-01-01T00:02:00.000Z'
      })
    ).toThrow(StaleEpochWriteError)
  })

  it('names `task run` when a stale-driver pause has no durable escalation record', async () => {
    writePause({ reason: 'stale_driver' })
    writeEscalationFixture({ host: 'test-host' })
    const { StaleEscalationError } = await import('@harness/workflow/loops/dev-review/driver/pause-resume.js')
    const err = new StaleEscalationError(ISSUE, ESCALATION_ID, 'no escalation record was ever written for it')
    const { handler } = harness({ hostname: 'test-host', cancelError: err })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('precondition')
      expect(result.error.message).toContain('no ruling is needed')
      expect(result.error.message).toContain('Continue it with `vinaya task run x 1 --runner vinaya-engine`')
    }
  })
})

/**
 * Every test above injects a fake `cancelPausedTask`, so none of them
 * exercises the REAL function's own error-wrapping — which must keep
 * `ReplayedResolutionError`'s identity (rethrowing the same instance, never
 * `new Error(...)`), or `task_cancel`'s `instanceof` translation breaks the
 * instant it is wired to the real default dependency. `cancelPausedTask`'s own
 * control-store reads default to this machine's real `~/.vinaya/` (`config.ts`'s
 * `GLOBAL_VINAYA_HOME` is a module-level constant frozen at first import —
 * `dev-review-loop.test.ts`'s own header explains why an in-process fixture
 * can never isolate it), so proving the real function's behavior needs a
 * real subprocess with its own scratch `HOME`, the same pattern that file
 * already uses. This fixture calls `cancelPausedTask` itself directly
 * (never through the CLI, which never inspects `instanceof`) so a
 * regression in the error identity is caught here even though the CLI's own
 * existing replay test (message-substring only) could not have caught it.
 */

/**
 * `log()`'s own default `resolveRepo` (unlike `cancelDeps.resolveRepo`
 * above, which only affects `cancelPausedTask`'s own repo lookups) reads
 * the repo identity of whatever `cwd` the fixture script runs in — here the
 * isolated fixture's own declared `VINAYA_REPO` — so a test asserting on the
 * outbox layout searches for the file by name instead of assuming a fixed
 * directory.
 */
function findOutboxFile(root: string, name: string): string {
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop() as string
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) stack.push(full)
      else if (entry === name) return full
    }
  }
  throw new Error(`no file named ${name} found under ${root}`)
}

/** Every `command.completed` record under a folder's local copy: its action, target, result and the work reference it is filed under. */
function commandRecordsUnder(root: string): Array<{ action: string; target: string; result: string; workRef: string }> {
  const out: Array<{ action: string; target: string; result: string; workRef: string }> = []
  const stack = [root]
  const text = (list: Array<{ key: string; value: { stringValue?: string } }>, key: string): string =>
    list.find((a) => a.key === key)?.value.stringValue ?? ''
  while (stack.length > 0) {
    const dir = stack.pop() as string
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) stack.push(full)
      else if (entry.endsWith('.logs.jsonl')) {
        for (const line of readFileSync(full, 'utf8').split('\n').filter(Boolean)) {
          for (const group of JSON.parse(line).resourceLogs ?? []) {
            for (const scope of group.scopeLogs ?? []) {
              for (const record of scope.logRecords ?? []) {
                if (record.eventName !== 'vinaya.command.completed') continue
                out.push({
                  action: text(record.attributes, 'vinaya.outside.action'),
                  target: text(record.attributes, 'vinaya.outside.target'),
                  result: text(record.attributes, 'vinaya.result'),
                  workRef: text(record.attributes, 'vinaya.work.ref')
                })
              }
            }
          }
        }
      }
    }
  }
  return out
}

/**
 * Both fixtures below spawn their child with `isolatedConfigFixture`'s own
 * working directory rather than this checkout's. `config.ts`'s
 * `findLocalConfig()` walks up from the CHILD's `cwd`, so a child run from
 * this repository reads THIS repository's `logs` setting: declare a
 * `logs.url` here and the child delivers every event to that server and
 * writes no lasting local file — and the env-restore case below, which reads
 * `<task>.ndjson` under its own temporary `$HOME`, fails for a reason that
 * has nothing to do with what it tests. The fixture directory's own
 * `vinaya.config.json` is where that walk stops instead, and it DECLARES a
 * `logs.folder`: an empty configuration would leave the default branch's own
 * declared destination in scope for an unattended child, which is what these
 * two fixtures are (`cancelPausedTask` classifies its own process that
 * way). So no repository setting, present or future, reaches these children.
 * Nothing about what they assert changes — only where they run.
 */
describe('cancelPausedTask — real subprocess, real control store (security review round 3)', () => {
  it('a replayed cancel throws an error still instanceof ReplayedResolutionError, not a generic Error', () => {
    const fixture = isolatedConfigFixture('vinaya-cancel-integration-')
    const home = fixture.home
    const scriptPath = join(import.meta.dir, `.cancel-integration-fixture-${process.pid}-${Date.now()}.ts`)
    const script = `
import { acquireOwnership, defaultControlStoreDeps, writeEscalation } from '../../../../../kernel/connectors/checkpoint/control-store/index.js'
import { readPauseState, writePauseState } from '../../../loops/dev-review/driver/pause-resume.js'
import { cancelPausedTask } from '../../../loops/dev-review/driver/cancel.js'
import { ReplayedResolutionError } from '../../../loops/dev-review/driver/pause-resume.js'
import { runtimeDir } from '../../../loops/dev-review/driver/reviewer-dispatch.js'
import { installVinayaLogSinkFactory } from '../../../integration/log/log-sink-factory.js'
// This program is an entry point: it installs the process's Log sink factory, as the command line does.
installVinayaLogSinkFactory()
import { controlStoreRoot } from '../../../../../kernel/effects/effects.js'

const ISSUE = 558
const PR = 900
const ESCALATION_ID = \`\${ISSUE}-1-headsha1\`

writePauseState(runtimeDir(), {
  task: ISSUE,
  round: 1,
  head: 'headsha1',
  branch: 'task/x/1',
  prNumber: PR,
  reason: 'escalation',
  pausedAt: new Date().toISOString(),
  escalationId: ESCALATION_ID
})

const controlStoreDeps = defaultControlStoreDeps(controlStoreRoot)
const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'fixture')
if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
writeEscalation(controlStoreDeps, ISSUE, acquired.epoch, {
  escalationId: ESCALATION_ID,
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
  recordedAt: new Date().toISOString()
})

const cancelDeps = {
  fetchPrBody: () => 'Closes #558',
  fetchRulings: () => ['LGTM, cancel.'],
  fetchNewestRulingOrdinal: () => 1,
  fetchNewestRulingAuthor: () => 'principal-1',
  resolveRepo: async () => null,
  terminateInFlightLaunchesOnShutdown: () => {},
  flushOutbox: async () => {}
}

await cancelPausedTask({ cancelPr: PR, agent: 'claude' }, cancelDeps)
console.log('FIRST_OK')

try {
  await cancelPausedTask({ cancelPr: PR, agent: 'claude' }, cancelDeps)
  console.log('SECOND_NO_THROW')
} catch (err) {
  console.log('SECOND_IS_REPLAYED:' + (err instanceof ReplayedResolutionError))
  console.log('SECOND_MESSAGE:' + err.message)
}
`
    writeFileSync(scriptPath, script)
    try {
      // `stripVinayaEnv` (below) supersedes `hermeticSpawnEnv`'s narrower
      // `VINAYA_RUNTIME_DIR`-only delete — merged from origin/main's
      // independent fix, same root cause. Both agree `VINAYA_REPO`
      // must survive: `stripVinayaEnv` only ever strips `VINAYA_*`-prefixed
      // keys, so the fixture's own declared `VINAYA_REPO` — spread in last —
      // is the repo identity these subprocesses resolve.
      const output = runFixtureScript(scriptPath, fixture.cwd, stripVinayaEnv({ ...process.env, ...fixture.env }))
      expect(output).toContain('FIRST_OK')
      expect(output).toContain('SECOND_IS_REPLAYED:true')
      expect(output).toContain('SECOND_MESSAGE:task_cancel:')
      expect(output).not.toContain('SECOND_NO_THROW')
    } finally {
      rmSync(scriptPath, { force: true })
      rmSync(home, { recursive: true, force: true })
    }
    // Two full `bun` subprocesses, each a real control-store
    // round trip against a properly HOME-isolated (never VINAYA_RUNTIME_DIR-
    // redirected) directory: legitimately slower than bun's own default
    // per-test budget, borderline over it even before this fix (the prior
    // leak into the operator's already-warm real `~/.vinaya` masked this by
    // accident). Same accommodation `dev-review-loop.test.ts`'s own
    // real-subprocess tests already carry.
  }, 20000)

  it("restores process.env.VINAYA_TASK/VINAYA_RUN after returning, and never lets a later, unrelated task's own task_resume land in this run's outbox (round 2 security review, HIGH)", () => {
    // `cancelPausedTask` is called IN-PROCESS from `task-tools/cancel.ts`
    // inside the shared, multi-task `vinaya task-tools serve` MCP server —
    // never as its own dedicated subprocess there. This fixture models
    // exactly that: one process, one cancel for ISSUE, then a REAL
    // `task_resume` call (via `createTaskResumeHandler`, the actual code
    // path `server.ts` dispatches through) for a COMPLETELY DIFFERENT task.
    // Calling `log()` directly with `VINAYA_TASK` set by the fixture itself
    // would test a shape the real code path never takes: the variable is
    // scoped by each handler's own `emitOperationEvent`. Driving the real
    // handler here means a handler that stopped scoping it fails this test
    // (the ambient sentinel would leak into the 991 event).
    const fixture = isolatedConfigFixture('vinaya-cancel-env-restore-')
    const home = fixture.home
    const scriptPath = join(import.meta.dir, `.cancel-env-restore-fixture-${process.pid}-${Date.now()}.ts`)
    const script = `
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { acquireOwnership, defaultControlStoreDeps, writeEscalation } from '../../../../../kernel/connectors/checkpoint/control-store/index.js'
import { readPauseState, writePauseState } from '../../../loops/dev-review/driver/pause-resume.js'
import { cancelPausedTask } from '../../../loops/dev-review/driver/cancel.js'
import { runtimeDir } from '../../../loops/dev-review/driver/reviewer-dispatch.js'
import { installVinayaLogSinkFactory } from '../../../integration/log/log-sink-factory.js'
// This program is an entry point: it installs the process's Log sink factory, as the command line does.
installVinayaLogSinkFactory()
import { controlStoreRoot } from '../../../../../kernel/effects/effects.js'
import { writeCommand } from '../../../../../kernel/log/outside-log.js'
import { createTaskResumeHandler } from '../../../loops/dev-review/run-control/resume.js'

const ISSUE = 558
const OTHER_ISSUE = 991
const PR = 900
const ESCALATION_ID = \`\${ISSUE}-1-headsha1\`

writePauseState(runtimeDir(), {
  task: ISSUE,
  round: 1,
  head: 'headsha1',
  branch: 'task/x/1',
  prNumber: PR,
  reason: 'escalation',
  pausedAt: new Date().toISOString(),
  escalationId: ESCALATION_ID
})

const controlStoreDeps = defaultControlStoreDeps(controlStoreRoot)
const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'fixture')
if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
writeEscalation(controlStoreDeps, ISSUE, acquired.epoch, {
  escalationId: ESCALATION_ID,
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
  recordedAt: new Date().toISOString()
})

const cancelDeps = {
  fetchPrBody: () => 'Closes #558',
  fetchRulings: () => ['LGTM, cancel.'],
  fetchNewestRulingOrdinal: () => 1,
  fetchNewestRulingAuthor: () => 'principal-1',
  resolveRepo: async () => null,
  terminateInFlightLaunchesOnShutdown: () => {},
  flushOutbox: async () => {}
}

// A sentinel ambient value — never touched by this task's own work — proves
// the restore puts things back exactly as found, not merely "unset".
process.env.VINAYA_TASK = 'sentinel-task'
process.env.VINAYA_RUN = 'sentinel-run'

await cancelPausedTask({ cancelPr: PR, agent: 'claude' }, cancelDeps)

console.log('TASK_AFTER:' + process.env.VINAYA_TASK)
console.log('RUN_AFTER:' + process.env.VINAYA_RUN)

// The REAL \`task_resume\` handler for a DIFFERENT task, driven right after
// \`cancelPausedTask\` returns, in the SAME process — the actual code path
// \`task-tools/server.ts\` dispatches through, never a fixture that sets
// VINAYA_TASK itself. No pause state is recorded for OTHER_ISSUE, so the
// handler refuses fast ("nothing to resume") but still reaches its own
// \`emitOperationEvent\`, which must scope VINAYA_TASK to OTHER_ISSUE
// internally — nothing here reads or depends on whatever
// \`cancelPausedTask\` left behind, and the ambient sentinel set above is
// never touched by this call.
const resumeHandler = createTaskResumeHandler({
  runtimeDir,
  resolveIssueForRef: () => OTHER_ISSUE,
  fetchRulings: () => [],
  fetchNewestRulingAuthor: () => null,
  fetchNewestRulingOrdinal: () => 0,
  store: { claim: () => ({ claimed: false, record: { escalationId: '', caller: '', pr: 0, startedAt: '' } }), release: () => {} },
  launch: () => {},
  now: () => new Date().toISOString(),
  record: writeCommand
})
const resumeOutcome = await resumeHandler({ task: { issue: OTHER_ISSUE } }, { caller: { id: 'other-caller' } })
console.log('RESUME_REFUSED:' + (resumeOutcome.ok === false))

console.log('DONE')
`
    writeFileSync(scriptPath, script)
    try {
      const output = runFixtureScript(scriptPath, fixture.cwd, stripVinayaEnv({ ...process.env, ...fixture.env }))
      expect(output).toContain('TASK_AFTER:sentinel-task')
      expect(output).toContain('RUN_AFTER:sentinel-run')
      expect(output).toContain('RESUME_REFUSED:true')
      expect(output).toContain('DONE')

      // `log()`'s own default destination is now a
      // folder under this repository's own `runtimeDir`, not
      // `~/.vinaya/outbox/` — searching the whole `~/.vinaya` tree keeps
      // this fixture robust to exactly which folder that resolves to.
      const outboxRoot = join(home, '.vinaya')
      // The other task's own command record is filed under that task — its work reference — and not under the
      // ambient one the process carried (`sentinel-task`), which the handler never touched.
      const records = commandRecordsUnder(outboxRoot)
      expect(records.map((r) => r.action)).toEqual(['task_resume'])
      expect(records[0]).toMatchObject({ target: 'task:991', result: 'refused', workRef: '991' })

      // The cancelled task's own record is the cancel on the run's Log handle: no earlier-format line lands for
      // either task.
      expect(() => findOutboxFile(outboxRoot, '558.ndjson')).toThrow()
      expect(() => findOutboxFile(outboxRoot, '991.ndjson')).toThrow()
    } finally {
      rmSync(scriptPath, { force: true })
      rmSync(home, { recursive: true, force: true })
    }
  }, 20000)
})

describe('a cancel while a GitHub budget is spent', () => {
  const BOTH_SPENT = new CodeHostBudgetsSpentError(
    `PR #${PR}'s comments`,
    'GitHub rate limit (GraphQL), resets at 11:00 UTC',
    'GitHub rate limit (REST), resets at 11:10 UTC'
  )

  function unboundPause(): void {
    writePause({ prNumber: null, branch: 'task/x/1' })
  }

  function cancelWith(overrides: Parameters<typeof cancelPausedTask>[1]) {
    return cancelPausedTask(
      { cancelPr: PR, agent: 'claude' },
      {
        fetchPrBody: () => `Closes #${ISSUE}`,
        runtimeDir: () => outbox,
        resolveRepo: async () => null,
        terminateInFlightLaunchesOnShutdown: () => {},
        ...overrides
      }
    )
  }

  it('refuses when the branch lookup fails, instead of reading it as no pull request, and binds nothing', async () => {
    unboundPause()
    const refusal = cancelWith({
      findOpenPrForBranch: () => {
        throw new Error('GraphQL: API rate limit already exceeded')
      }
    })
    await expect(refusal).rejects.toThrow('could not read the open pull request on branch `task/x/1`')
    await expect(refusal).rejects.toThrow('nothing was changed')
    expect(readPauseState(outbox, ISSUE)?.prNumber).toBeNull()
  })

  it('refuses naming both resets when both budgets refuse the ruling read, and leaves the pause unbound', async () => {
    unboundPause()
    const refusal = cancelWith({
      findOpenPrForBranch: (branch) => ({ number: PR, branch }),
      fetchIssueRulings: async () => {
        throw BOTH_SPENT
      }
    })
    await expect(refusal).rejects.toThrow(CodeHostBudgetsSpentError)
    await expect(refusal).rejects.toThrow('resets at 11:00 UTC')
    await expect(refusal).rejects.toThrow('resets at 11:10 UTC')
    const held = readPauseState(outbox, ISSUE)
    expect(held?.prNumber).toBeNull()
    expect(held?.boundAt).toBeUndefined()
  })

  it('leaves the pause unbound when the resolution check itself finds both budgets spent', async () => {
    unboundPause()
    const refusal = cancelWith({
      findOpenPrForBranch: (branch) => ({ number: PR, branch }),
      fetchIssueRulings: () => ['Go ahead.'],
      fetchNewestIssueRulingOrdinal: () => 1,
      fetchNewestIssueRulingAuthor: () => 'principal-1',
      resolveEscalation: async () => {
        throw BOTH_SPENT
      }
    })
    await expect(refusal).rejects.toThrow(CodeHostBudgetsSpentError)
    const held = readPauseState(outbox, ISSUE)
    expect(held?.prNumber).toBeNull()
    expect(held?.boundAt).toBeUndefined()
  })

  it('task_cancel answers an infrastructure refusal naming the resets, and cancels nothing', async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host' })
    const calls: unknown[] = []
    const events: string[] = []
    const handler = createTaskCancelHandler({
      runtimeDir: () => outbox,
      resolveIssueForRef: () => ISSUE,
      fetchRulings: () => {
        throw BOTH_SPENT
      },
      fetchNewestRulingOrdinal: () => 1,
      fetchIssueRulings: () => [],
      fetchNewestIssueRulingOrdinal: () => 0,
      hostname: () => 'test-host',
      cancelPausedTask: async (input) => {
        calls.push(input)
        return { task: ISSUE, escalationId: ESCALATION_ID, fencedEffectKeys: [] }
      },
      record: (r) => events.push(`${r.result}:${r.errorType ?? ''}`)
    })
    const result = await handler({ task: { issue: ISSUE }, reason: 'no longer needed' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('infrastructure')
      expect(result.error.message).toContain('resets at 11:00 UTC')
      expect(result.error.message).toContain('nothing was written')
    }
    expect(calls).toHaveLength(0)
    expect(events).toEqual(['refused:infrastructure'])
  })
})

/**
 * O1/O2 — the pause the loop records BEFORE any pull request exists (the
 * before-any-push escalation, whose comment goes on the task Issue). Its
 * `prNumber` is `null`, so its ruling is read from the Issue and the cancel is
 * addressed by task: the handler must never hand a non-existent pull-request
 * number to a forge read. Observed live before this: `task_cancel` on such a
 * pause shelled `gh pr view -1` and failed with an infrastructure error,
 * leaving the run untouched and unclearable by any tool.
 */
describe('task_cancel handler — a pause recorded before its pull request existed', () => {
  it('reads the ruling from the task Issue, cancels by task, and never touches a pull-request read', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ host: 'test-host', pr: null })
    const { handler, calls, events, prRulingReads } = harness({
      hostname: 'test-host',
      issueRulings: ['Ruling: abandon this task.'],
      newestIssueRulingOrdinal: 1
    })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded by a re-plan' }, CALLER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.outcome).toBe('confirmed')
    // Reported as having none, never as a number nothing was opened against.
    expect(result.result.pr).toBeNull()
    expect(calls).toEqual([{ cancelTask: ISSUE, agent: 'claude' }])
    expect(prRulingReads).toEqual([])
    expect(events).toEqual([{ operation: 'task_cancel', target: `task:${ISSUE}`, result: 'ok', error_class: null }])
  })

  it.each([-1, 0])(
    'treats a pause record already on disk carrying the %s sentinel as having no pull request',
    async (sentinel) => {
      writePause({ prNumber: sentinel })
      writeEscalationFixture({ host: 'test-host', pr: null })
      const { handler, calls, prRulingReads } = harness({
        hostname: 'test-host',
        issueRulings: ['Ruling: abandon this task.'],
        newestIssueRulingOrdinal: 1
      })
      const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.result.pr).toBeNull()
      expect(calls).toEqual([{ cancelTask: ISSUE, agent: 'claude' }])
      // The read that used to become `gh pr view -1`.
      expect(prRulingReads).toEqual([])
    }
  )

  it('rejects a forged decision — no Principal ruling on the Issue yet, and never falls back to the pull-request read', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ host: 'test-host', pr: null })
    const { handler, calls, prRulingReads } = harness({ issueRulings: [] })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('authority')
      expect(result.error.message).toContain(`Issue ${ISSUE} carries no Principal ruling comment yet`)
    }
    expect(calls).toHaveLength(0)
    expect(prRulingReads).toEqual([])
  })

  it('rejects a stale Issue ruling whose ordinal has not advanced past the one this escalation was raised under', async () => {
    writePause({ prNumber: null })
    writeEscalationFixture({ host: 'test-host', pr: null, rulingOrdinal: 2 })
    const { handler, calls } = harness({
      issueRulings: ['An older ruling, already accounted for.'],
      newestIssueRulingOrdinal: 2
    })
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('authority')
      expect(result.error.message).toContain('no newer than the ruling this escalation was already raised under')
    }
    expect(calls).toHaveLength(0)
  })
})

describe('two cancels of one pause', () => {
  it('accepts one and refuses the other when both start before either is recorded', async () => {
    writePause()
    writeEscalationFixture({ host: 'test-host' })
    const handler = createTaskCancelHandler({
      runtimeDir: () => outbox,
      resolveIssueForRef: () => ISSUE,
      fetchRulings: () => ['Stop this.'],
      fetchNewestRulingOrdinal: () => 1,
      fetchIssueRulings: () => [],
      fetchNewestIssueRulingOrdinal: () => 0,
      hostname: () => 'test-host',
      cancelPausedTask: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        const existing = readResolution(controlStoreDeps, ISSUE, ESCALATION_ID)
        if (existing.status === 'ok') throw new ReplayedResolutionError(ISSUE, ESCALATION_ID, existing.value)
        const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'cancel')
        if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
        consumeResolutionOnce(controlStoreDeps, ISSUE, acquired.epoch, {
          escalationId: ESCALATION_ID,
          decision: 'cancel',
          authenticatedBy: 'principal-1',
          authenticatedFrom: `${PR}-1`,
          consumedAt: '2026-01-01T00:01:00.000Z'
        })
        return { task: ISSUE, escalationId: ESCALATION_ID, fencedEffectKeys: [] }
      },
      record: () => {}
    })
    const call = () => handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)

    const [first, second] = await Promise.all([call(), call()])
    expect([first.ok, second.ok].sort()).toEqual([false, true])
    const refused = first.ok ? second : first
    if (!refused.ok) expect(refused.error.message).toContain('cancelled by another call')
    // A call made after the cancel is recorded is a repeat of it, answered as before.
    expect((await call()).ok).toBe(true)
  })
})

describe('a cancel of a pause whose escalation decision is spent', () => {
  function spentPause(): void {
    writePause()
    writeEscalationFixture({ host: 'test-host', recordedAt: '2026-01-02T00:00:00.000Z' })
    const acquired = acquireOwnership(controlStoreDeps, ISSUE, 'fixture')
    if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
    consumeResolutionOnce(controlStoreDeps, ISSUE, acquired.epoch, {
      escalationId: ESCALATION_ID,
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `${PR}-1`,
      consumedAt: '2026-01-01T00:00:00.000Z'
    })
  }

  function handlerReading(author: () => string, claimed: string[]) {
    return createTaskCancelHandler({
      runtimeDir: () => outbox,
      resolveIssueForRef: () => ISSUE,
      fetchRulings: () => ['Stop this.'],
      fetchNewestRulingOrdinal: () => 1,
      fetchIssueRulings: () => [],
      fetchNewestIssueRulingOrdinal: () => 0,
      hostname: () => 'test-host',
      cancelPausedTask: (input) =>
        cancelPausedTask(input, {
          fetchPrBody: () => `Closes #${ISSUE}`,
          runtimeDir: () => outbox,
          fetchRulings: () => ['Stop this.'],
          fetchNewestRulingOrdinal: () => 1,
          fetchNewestRulingAuthor: author,
          resolveEscalation: async (_task, escalationId) => {
            claimed.push(escalationId)
            throw new Error('fixture: stop at the claim')
          }
        }),
      record: () => {}
    })
  }

  it('leaves the pause on its escalation when a later ruling read is refused', async () => {
    spentPause()
    const claimed: string[] = []
    const handler = handlerReading(() => {
      throw new Error('the ruling author could not be read')
    }, claimed)
    const result = await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(result.ok).toBe(false)
    expect(readPauseState(outbox, ISSUE)?.escalationId).toBe(ESCALATION_ID)
    expect(claimed).toEqual([])
  })

  it('moves it onto a fresh escalation once every ruling read has answered', async () => {
    spentPause()
    const claimed: string[] = []
    const handler = handlerReading(() => 'principal-1', claimed)
    await handler({ task: { issue: ISSUE }, reason: 'superseded' }, CALLER)
    expect(claimed).toEqual([`${ESCALATION_ID}-2`])
    expect(readPauseState(outbox, ISSUE)?.escalationId).toBe(`${ESCALATION_ID}-2`)
  })
})
