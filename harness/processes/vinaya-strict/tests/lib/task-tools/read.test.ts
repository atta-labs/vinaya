import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  classifyStateFreshness,
  describeTaskLoopState,
  paginate,
  readEscalationPacket,
  readTaskLoopStateObserved,
  whereTheRunIs
} from '@harness/workflow/loops/dev-review/run-control/read.js'
import type { TaskStatusRow } from '@harness/workflow/loops/dev-review/run-control/task-status.js'
import { START_CLAIM_REPORTING_WINDOW_MS } from '@harness/workflow/loops/dev-review/run-control/start.js'
import { taskRunnerRecordPath } from '@harness/workflow/loops/dev-review/run-control/task-run-engine.js'

const TASK = 558

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/**
 * Returns an `outbox` PATH inside a fresh, per-test unique parent directory
 * — never the unique `mkdtempSync` directory itself. `readEscalationPacket`
 * derives its control-store root from `dirname(root)` (code review, round
 * 2, MEDIUM — the same `GLOBAL_VINAYA_HOME` sibling layout production
 * uses); a bare `mkdtempSync(join(tmpdir(), …))` result's own `dirname` is
 * just the SHARED system tmpdir, identical across every call in this
 * process, so two tests' escalation fixtures would collide there. Neither
 * `outbox/` nor its `control-store` sibling need to pre-exist — every
 * writer here creates its own subdirectory with `{ recursive: true }`.
 */
function tempDir(): string {
  const parent = mkdtempSync(join(tmpdir(), 'vinaya-task-tools-read-'))
  tempDirs.push(parent)
  return join(parent, 'outbox')
}

/**
 * The task's own folder under an injected runtime directory — the same
 * layout `run-paths.ts` builds, written out by hand here so these fixtures
 * assert against literal strings rather than the function under test.
 */
function taskDir(root: string, task: number): string {
  return join(root, 'tasks-execution', String(task))
}

/**
 * Places a fixture file by the same classification production uses: the
 * driver lock at the task folder's root, a held verdict in its round's own
 * folder, and everything else (pause state, the legacy effect records) in
 * `control/`.
 */
function writeRunFile(root: string, task: number, name: string, content: string): void {
  const held = /^round-(\d+)-(reviewer|security)\.md$/.exec(name)
  const dir = held
    ? join(taskDir(root, task), 'rounds', held[1] as string)
    : name === 'driver.pid.json'
      ? taskDir(root, task)
      : join(taskDir(root, task), 'control')
  const file = held ? `${held[2]}.md` : name
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, file), content, 'utf8')
}

/**
 * Writes a fixture `EscalationRecord` at the SAME `dirname(root)/control-
 * store/<task>/escalation/<escalationId>.json` path `readEscalationPacket`
 * itself derives from `root` — proves the
 * derivation is a real, fixture-testable sibling of `root`, never a read
 * that escapes to this machine's real global control store.
 */
function writeEscalationFixture(
  root: string,
  task: number,
  escalationId: string,
  record: Record<string, unknown>
): void {
  const dir = join(taskDir(root, task), 'control', 'escalation')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${escalationId}.json`), JSON.stringify(record), 'utf8')
}

function deadPid(): number {
  const r = spawnSync('true', [])
  if (typeof r.pid !== 'number') throw new Error('spawnSync did not report a pid')
  return r.pid
}

function controlDir(root: string, task: number): string {
  return join(taskDir(root, task), 'control')
}

const REQUEST_ID = 'a1b2c3d4e5f60718'

/** A timestamp `ms` in the past, measured off the real clock — this read is the production wiring and takes no injected one, so a fixture's claim age has to be relative or it silently ages out of every window. */
function agoIso(ms: number): string {
  return new Date(Date.now() - ms).toISOString()
}

/** One `task_start` claim at the exact path its own store names for it — the unscoped control folder, one file per request identity — written out by hand so this fixture asserts against the literal layout rather than through the reader. */
function writeStartClaim(root: string, record: Record<string, unknown>): void {
  const dir = join(root, 'tasks-execution', 'unscoped', 'control')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `start-request-${String(record.requestId)}.json`), JSON.stringify(record, null, 2), 'utf8')
}

/**
 * A published round in the control store's own layout: the two verdict effect
 * records at `verified` under `<task>/control/effect/<key>.json`, plus the
 * `loop_state` record whose `round` bounds the shared reader's scan — raw JSON
 * matching the schemas, the same seed-without-ownership shape
 * `writeEscalationFixture` uses. Retires the old flat `control/effect-<key>`
 * markers this task removed.
 */
function writePublishedRound(root: string, task: number, round: number): void {
  const dir = controlDir(root, task)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'loop-state.json'),
    JSON.stringify({
      version: 1,
      kind: 'loop_state',
      task,
      round,
      phase: 'publish',
      pauseReason: null,
      budgets: { mechanicalRetries: 0, reviewRounds: round, infrastructureRetries: 0 },
      heldResult: null,
      deliveredFindings: null,
      recordedAt: '2026-09-15T00:00:00.000Z'
    }),
    'utf8'
  )
  const effectDir = join(dir, 'effect')
  mkdirSync(effectDir, { recursive: true })
  for (const role of ['reviewer', 'security'] as const) {
    const key = `${round}-${role}-verdict`
    writeFileSync(
      join(effectDir, `${key}.json`),
      JSON.stringify({
        version: 1,
        kind: 'effect',
        task,
        key,
        operation: 'pr-comment',
        target: 'pr:900',
        inputVersion: round,
        payloadDigest: 'digest',
        status: 'verified',
        url: 'https://example.test/comment',
        recordedAt: '2026-09-15T00:00:00.000Z'
      }),
      'utf8'
    )
  }
}

function writePause(
  root: string,
  task: number,
  overrides: Partial<{ round: number; reason: string; detail: string; prNumber: number | null }> = {}
): void {
  writeRunFile(
    root,
    task,
    'pause-state.json',
    JSON.stringify({
      task,
      round: overrides.round ?? 2,
      head: 'abc123',
      branch: `task/issue-${task}`,
      prNumber: overrides.prNumber === undefined ? 900 : overrides.prNumber,
      reason: overrides.reason ?? 'escalation',
      detail: overrides.detail,
      pausedAt: '2026-09-10T00:00:00.000Z'
    })
  )
}

describe('readTaskLoopStateObserved', () => {
  it('reports unknown freshness for a task with no outbox directory at all', () => {
    const root = tempDir()
    const observed = readTaskLoopStateObserved(root, TASK)
    expect(observed.value).toEqual({ kind: 'no_driver' })
    expect(observed.freshness).toBe('unknown')
    expect(() => new Date(observed.observedAt).toISOString()).not.toThrow()
  })

  it('reports fresh for a run mid-round (a live driver lock)', () => {
    const root = tempDir()
    writeRunFile(
      root,
      TASK,
      'driver.pid.json',
      JSON.stringify({ pid: process.pid, startedAt: '2026-09-10T00:00:00.000Z' })
    )
    const observed = readTaskLoopStateObserved(root, TASK)
    expect(observed.value).toEqual({ kind: 'running', pid: process.pid, startedAt: '2026-09-10T00:00:00.000Z' })
    expect(observed.freshness).toBe('fresh')
  })

  it('reports fresh for a currently-paused task', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 2, reason: 'max_rounds' })
    const observed = readTaskLoopStateObserved(root, TASK)
    expect(observed.value.kind).toBe('paused')
    expect(observed.freshness).toBe('fresh')
  })

  it('reports a just-accepted start as starting, and as fresh — the claim is a record, not an absence', () => {
    const root = tempDir()
    writeStartClaim(root, {
      requestId: REQUEST_ID,
      caller: 'operator',
      target: { issue: TASK },
      startedAt: new Date().toISOString()
    })
    const observed = readTaskLoopStateObserved(root, TASK)
    expect(observed.value.kind).toBe('starting')
    expect(observed.freshness).toBe('fresh')
  })

  it('reports a start that stopped being recent with no driver and no process as a start that did not come up', () => {
    const root = tempDir()
    // Past the start handler's own stale grace, well inside the window a claim
    // still describes the present in — measured off the real clock, because
    // this read is the production wiring and carries no injected one.
    const startedAt = agoIso(2 * 60_000)
    writeStartClaim(root, {
      requestId: REQUEST_ID,
      caller: 'operator',
      target: { issue: TASK },
      startedAt,
      pid: deadPid()
    })
    const observed = readTaskLoopStateObserved(root, TASK)
    expect(observed.value).toEqual({ kind: 'start_did_not_come_up', requestId: REQUEST_ID, startedAt })
    expect(observed.freshness).toBe('fresh')
  })

  it('stops reading a claim older than the reporting window at all — a run that came up is not a start that did not', () => {
    // A successful start never releases its claim, so the file outlives its run
    // by hours. Past the reporting window the claim cannot tell a launch that
    // never came up from a run that came up, worked and left nothing behind, so
    // it answers the absence it answered before this state existed.
    const root = tempDir()
    writeStartClaim(root, {
      requestId: REQUEST_ID,
      caller: 'operator',
      target: { issue: TASK },
      startedAt: agoIso(START_CLAIM_REPORTING_WINDOW_MS + 60_000),
      pid: deadPid()
    })
    expect(readTaskLoopStateObserved(root, TASK).value).toEqual({ kind: 'no_driver' })
  })

  it("stops reading a claim whose own launch was confirmed — that run's driver did appear", () => {
    const root = tempDir()
    writeStartClaim(root, {
      requestId: REQUEST_ID,
      caller: 'operator',
      target: { issue: TASK },
      startedAt: agoIso(2 * 60_000),
      pid: deadPid(),
      confirmedAt: agoIso(60_000)
    })
    expect(readTaskLoopStateObserved(root, TASK).value).toEqual({ kind: 'no_driver' })
  })

  it("matches a claim written against a tranche ordinal only when handed this task's address", () => {
    const root = tempDir()
    writeStartClaim(root, {
      requestId: REQUEST_ID,
      caller: 'operator',
      target: { tranche: 'unattended-run-v1', id: '20' },
      startedAt: new Date().toISOString()
    })
    expect(readTaskLoopStateObserved(root, TASK, { tranche: 'unattended-run-v1', id: '20' }).value.kind).toBe(
      'starting'
    )
    expect(readTaskLoopStateObserved(root, TASK).value.kind).toBe('no_driver')
  })
})

describe('describeTaskLoopState (the phrase `task_status` carries)', () => {
  it('names the start request for a start coming up, and the request and its time for one that never did', () => {
    expect(
      describeTaskLoopState({ kind: 'starting', requestId: REQUEST_ID, startedAt: '2026-09-26T10:00:00.000Z' })
    ).toBe(`starting (start request ${REQUEST_ID})`)
    expect(
      describeTaskLoopState({
        kind: 'start_did_not_come_up',
        requestId: REQUEST_ID,
        startedAt: '2026-09-26T10:00:00.000Z'
      })
    ).toBe(`start did not come up (start request ${REQUEST_ID}, accepted 2026-09-26T10:00:00.000Z)`)
  })

  it('classifies both start-claim states as fresh — `no driver` stays the one unknown', () => {
    expect(classifyStateFreshness({ kind: 'starting', requestId: REQUEST_ID, startedAt: 'x' })).toBe('fresh')
    expect(classifyStateFreshness({ kind: 'start_did_not_come_up', requestId: REQUEST_ID, startedAt: 'x' })).toBe(
      'fresh'
    )
    expect(classifyStateFreshness({ kind: 'no_driver' })).toBe('unknown')
  })
})

describe('readEscalationPacket', () => {
  it('returns null when the outbox carries no pause record at all', () => {
    const root = tempDir()
    expect(readEscalationPacket(root, TASK)).toBeNull()
  })

  it('returns a fresh packet with inputs and next actions from a live pause record', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 3, reason: 'infrastructure', detail: 'reviewer role missing report.txt' })
    const packet = readEscalationPacket(root, TASK)
    expect(packet).not.toBeNull()
    expect(packet?.freshness).toBe('fresh')
    expect(packet?.reason).toBe('infrastructure')
    expect(packet?.detail).toBe('reviewer role missing report.txt')
    expect(packet?.inputs).toEqual({
      task: TASK,
      round: 3,
      head: 'abc123',
      branch: `task/issue-${TASK}`,
      prNumber: 900
    })
    expect(packet?.requestedAuthority).toBe('operator')
    expect(packet?.permittedNextActions.length).toBeGreaterThan(0)
    expect(packet?.permittedNextActions.at(-1)).toContain('run-engine.ts --resume 900 --agent claude')
    expect(packet?.permittedNextActions.join('\n')).not.toContain('dev-review-loop')
  })

  it('reports a pause that has no pull request as having none, and names the continuation that exists for it', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 1, reason: 'escalation', prNumber: null })
    const packet = readEscalationPacket(root, TASK)
    expect(packet?.inputs?.prNumber).toBeNull()
    expect(packet?.permittedNextActions.at(-1)).toContain(`run-engine.ts --task ${TASK} --agent claude`)
    expect(packet?.permittedNextActions.at(-1)).not.toContain('--resume')
  })

  it('names no command for a task recorded on the removed runner, saying its run cannot be continued', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 1, reason: 'escalation', prNumber: 900 })
    const path = taskRunnerRecordPath(TASK, root)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(
      path,
      `${JSON.stringify({ schemaVersion: 1, runner: 'standalone', recordedAt: '2026-01-01T00:00:00.000Z' })}\n`
    )
    const last = readEscalationPacket(root, TASK)?.permittedNextActions.at(-1)
    expect(last).toContain(`task ${TASK}`)
    expect(last).toContain('cannot be continued')
    expect(last).not.toContain('run-engine.ts')
    expect(last).not.toContain('dev-review-loop')
  })

  it.each([-1, 0])(
    'reads a pause record already on disk carrying the %s sentinel as having no pull request',
    (sentinel) => {
      const root = tempDir()
      writePause(root, TASK, { round: 1, reason: 'escalation', prNumber: sentinel })
      const packet = readEscalationPacket(root, TASK)
      expect(packet?.inputs?.prNumber).toBeNull()
      // The exact string that used to reach an Operator, and `gh` as
      // `gh pr view -1` → "unknown shorthand flag: '1' in -1".
      expect(packet?.permittedNextActions.at(-1)).not.toContain(`--resume ${sentinel}`)
      expect(packet?.permittedNextActions.at(-1)).toContain(`run-engine.ts --task ${TASK} --agent claude`)
    }
  )

  it('marks a pause record stale once the outbox shows a later round already published', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 1, reason: 'max_rounds' })
    writePublishedRound(root, TASK, 2)
    const packet = readEscalationPacket(root, TASK)
    expect(packet?.freshness).toBe('stale')
  })

  it('grades a pause stale once the run finished after it, and fresh when the log ends at the pause', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 1, reason: 'infrastructure' })
    const logPath = join(taskDir(root, TASK), 'output', 'driver.log')
    mkdirSync(join(taskDir(root, TASK), 'output'), { recursive: true })
    writeFileSync(
      logPath,
      '2026-09-10T00:00:01.000Z  driver exited (paused, pause(infrastructure)); driver lock cleared\n',
      'utf8'
    )
    expect(readEscalationPacket(root, TASK)?.freshness).toBe('fresh')
    writeFileSync(
      logPath,
      [
        '2026-09-10T00:00:01.000Z  driver exited (paused, pause(infrastructure)); driver lock cleared',
        '2026-09-10T00:05:00.000Z  PR #9 was merged; ending',
        '2026-09-10T00:05:01.000Z  driver exited (finished, publish); driver lock cleared'
      ].join('\n') + '\n',
      'utf8'
    )
    expect(readEscalationPacket(root, TASK)?.freshness).toBe('stale')
  })

  it('carries the last round’s held verdict lines as evidence when present', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 4, reason: 'no_progress' })
    writeRunFile(root, TASK, 'round-4-reviewer.md', 'VERDICT: REQUEST_CHANGES\nsome finding')
    writeRunFile(root, TASK, 'round-4-security.md', 'VERDICT: APPROVE\nno findings')
    const packet = readEscalationPacket(root, TASK)
    expect(packet?.evidence).toEqual({
      round: 4,
      reviewer: 'VERDICT: REQUEST_CHANGES',
      security: 'VERDICT: APPROVE'
    })
  })

  it('routes a self-resolving pause reason to self, never to the principal', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 1, reason: 'ruling_posted' })
    expect(readEscalationPacket(root, TASK)?.requestedAuthority).toBe('self')
  })

  it('runIdentity/inputVersions are null when no durable escalation record exists yet (code review, round 2, MEDIUM)', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 3, reason: 'escalation' })
    const packet = readEscalationPacket(root, TASK)
    expect(packet?.runIdentity).toBeNull()
    expect(packet?.inputVersions).toBeNull()
  })

  it('exposes runIdentity/inputVersions from the durable escalation record, read through a root derived from the SAME outbox root — never the real machine global (code review, round 2, MEDIUM)', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 3, reason: 'escalation' })
    const escalationId = `${TASK}-3-abc123`
    writeEscalationFixture(root, TASK, escalationId, {
      version: 1,
      kind: 'escalation',
      task: TASK,
      escalationId,
      round: 3,
      head: 'abc123',
      branch: `task/issue-${TASK}`,
      pr: 900,
      runId: 'run-abc',
      pid: 4242,
      host: 'ci-box',
      reason: 'escalation',
      attemptedRecovery: 'none — an escalation is a decision request, not a retry condition.',
      requestedDecision: 'rule or redirect the work',
      recipient: 'principal',
      briefHash: 'brief-hash',
      objectivesVersion: 'v1',
      rulingOrdinal: 0,
      policyDigest: 'policy-digest',
      recordedAt: '2026-09-15T00:00:00.000Z'
    })

    const packet = readEscalationPacket(root, TASK)

    expect(packet?.runIdentity).toEqual({ runId: 'run-abc', pid: 4242, host: 'ci-box' })
    expect(packet?.inputVersions).toEqual({
      briefHash: 'brief-hash',
      objectivesVersion: 'v1',
      rulingOrdinal: 0,
      policyDigest: 'policy-digest'
    })
  })

  it('follows PauseState.escalationId, not the natural key, once a disambiguating suffix was claimed', () => {
    const root = tempDir()
    writePause(root, TASK, { round: 3, reason: 'ruling_posted' })
    // Simulate a `PauseState` whose own escalation collided and was written
    // to a suffixed slot — write the fixture there, not at the natural key.
    const suffixedId = `${TASK}-3-abc123-2`
    const raw = JSON.parse(readFileSync(join(taskDir(root, TASK), 'control', 'pause-state.json'), 'utf8')) as Record<
      string,
      unknown
    >
    writeFileSync(
      join(taskDir(root, TASK), 'control', 'pause-state.json'),
      JSON.stringify({ ...raw, escalationId: suffixedId }),
      'utf8'
    )
    writeEscalationFixture(root, TASK, suffixedId, {
      version: 1,
      kind: 'escalation',
      task: TASK,
      escalationId: suffixedId,
      round: 3,
      head: 'abc123',
      branch: `task/issue-${TASK}`,
      pr: 900,
      runId: 'run-suffixed',
      pid: 1,
      host: 'box',
      reason: 'ruling_posted',
      attemptedRecovery: 'none required — the driver detected a mid-round ruling itself and paused for safety.',
      requestedDecision: 'resume',
      recipient: 'self',
      briefHash: null,
      objectivesVersion: null,
      rulingOrdinal: 1,
      policyDigest: 'policy-digest',
      recordedAt: '2026-09-15T00:00:00.000Z'
    })

    const packet = readEscalationPacket(root, TASK)

    expect(packet?.runIdentity).toEqual({ runId: 'run-suffixed', pid: 1, host: 'box' })
  })

  it('a dead driver lock never turns a genuinely fresh pause into a mid-round read', () => {
    const root = tempDir()
    writeRunFile(
      root,
      TASK,
      'driver.pid.json',
      JSON.stringify({ pid: deadPid(), startedAt: '2026-09-10T00:00:00.000Z' })
    )
    writePause(root, TASK, { round: 1, reason: 'no_push' })
    // deriveLoopState still prefers the exited/no-trace fallback ordering it
    // already has; the escalation read stays independent of it entirely.
    expect(readEscalationPacket(root, TASK)?.reason).toBe('no_push')
  })
})

describe('readEscalationPacket: how the Advisor stands', () => {
  const STARTED = '2026-12-30T10:00:00.000Z'
  const ID = `${TASK}-2-abc123`
  const running = { self: () => ({ pid: 1, startedAt: 'then' }), alive: () => true }
  const gone = { ...running, alive: () => false }

  /** A pause that holds an accepted question, and the outcome file `over` describes. */
  function world(over: Record<string, unknown> | string | null) {
    const root = tempDir()
    writeRunFile(
      root,
      TASK,
      'pause-state.json',
      JSON.stringify({
        task: TASK,
        round: 2,
        head: 'abc123',
        branch: `task/issue-${TASK}`,
        prNumber: 900,
        reason: 'escalation',
        pausedAt: '2026-12-30T00:00:00.000Z',
        escalationId: ID,
        acceptedResult: {
          status: 'needs_ruling',
          task: TASK,
          round: 2,
          head: 'abc123',
          escalationId: ID,
          question: 'q',
          decisions: ['amend_brief'],
          summary: 's'
        }
      })
    )
    if (over !== null) {
      mkdirSync(join(root, 'advisor'), { recursive: true })
      writeFileSync(
        join(root, 'advisor', `${ID}.json`),
        typeof over === 'string'
          ? over
          : JSON.stringify({
              schemaVersion: 1,
              escalationId: ID,
              task: TASK,
              round: 2,
              head: 'abc123',
              question: 'digest',
              startedAt: STARTED,
              process: { pid: 1, startedAt: 'then' },
              state: 'done',
              outcome: null,
              ...over
            })
      )
    }
    return root
  }
  const actions = (root: string, processes = gone) =>
    readEscalationPacket(root, TASK, processes)?.permittedNextActions ?? []
  const asToday = () => actions(world(null))

  it('says at work since when', () => {
    const lines = actions(world({ state: 'advising' }), running)
    expect(lines[0]).toBe(`The Advisor is at work on this question since ${STARTED} (outcome ${ID}).`)
    expect(lines.slice(1)).toEqual(asToday())
  })

  it('gives a ruling that holds with its id and the command that posts it', () => {
    const root = world({
      outcome: {
        kind: 'ruling',
        ruling: 'Keep it.',
        changedFiles: [],
        citations: [],
        check: { agent: 'codex', model: 'm', reason: 'seen' }
      }
    })
    const lines = actions(root)
    expect(lines[0]).toBe(
      `The Advisor's ruling holds: read it with \`vinaya council show ${ID}\`; to post it: vinaya pr rule 900 --kind answer --file ${join(root, 'advisor', `${ID}.ruling.md`)}`
    )
    expect(lines.slice(1)).toEqual(asToday())
  })

  it('says a person must decide, with the reason', () => {
    const lines = actions(world({ outcome: { kind: 'person', reason: 'it spends\nmoney', citations: [] } }))
    expect(lines[0]).toBe(
      `The Advisor: a person must decide — it spends money (read it with \`vinaya council show ${ID}\`)`
    )
  })

  it('reads an outcome at work whose process is gone, or is not named, as ended without an answer', () => {
    const ended = 'a person must decide — it ended without an answer'
    expect(actions(world({ state: 'advising' }))[0]).toContain(ended)
    expect(actions(world({ state: 'advising', process: undefined }), running)[0]).toContain(ended)
    expect(actions(world({ state: 'advising', process: { pid: 1, startedAt: null } }), running)[0]).toContain(ended)
  })

  it('reads as today with a file that cannot be read, and with none', () => {
    expect(actions(world('{ torn'))).toEqual(asToday())
    expect(asToday().join('\n')).not.toContain('Advisor')
  })
})

describe('paginate', () => {
  it('returns everything with no cursor when it fits under the limit', () => {
    expect(paginate([1, 2, 3], undefined, 10)).toEqual({ items: [1, 2, 3], nextCursor: null })
  })

  it('bounds a page at limit and returns a cursor for the rest', () => {
    const page1 = paginate([1, 2, 3, 4, 5], undefined, 2)
    expect(page1).toEqual({ items: [1, 2], nextCursor: '2' })
    const page2 = paginate([1, 2, 3, 4, 5], page1.nextCursor ?? undefined, 2)
    expect(page2).toEqual({ items: [3, 4], nextCursor: '4' })
    const page3 = paginate([1, 2, 3, 4, 5], page2.nextCursor ?? undefined, 2)
    expect(page3).toEqual({ items: [5], nextCursor: null })
  })

  it('treats a malformed cursor as the start rather than throwing', () => {
    expect(paginate([1, 2, 3], 'not-a-number', 10)).toEqual({ items: [1, 2, 3], nextCursor: null })
  })
})

describe('whereTheRunIs', () => {
  const row: TaskStatusRow = {
    tranche: 'demo',
    id: '1',
    issue: 601,
    pr: { number: 701 },
    state: { kind: 'running', pid: 4242, startedAt: '2026-09-20T10:00:00.000Z' },
    round: 2,
    phase: 'reviewing',
    recordedPhase: 'dispatch_reviewers',
    minutesInPhase: 7,
    phaseIsCurrent: true,
    lastConfidence: { round: 2, percent: 90, source: 'stated' },
    lastConfidenceUnread: false,
    phaseHistory: { typicalPhaseMinutes: 5, typicalPhaseSamples: 4 },
    // The pull-request columns and the next action ride on the row the table
    // renders, never on the structured observation this function builds —
    // `task_pr_read` is where a caller reads a head's checks and verdicts as
    // data.
    prFacts: null,
    pauseDisposition: null
  }

  it("carries the row's round, shown phase, time in phase, confidence and typical time, as structured fields", () => {
    expect(whereTheRunIs(row)).toEqual({
      round: 2,
      phase: 'reviewing',
      minutesInPhase: 7,
      phaseIsCurrent: true,
      lastConfidence: { round: 2, percent: 90, source: 'stated' },
      lastConfidenceUnread: false,
      phaseHistory: { typicalPhaseMinutes: 5, typicalPhaseSamples: 4 }
    })
  })

  it("carries the recorded phase nowhere — a caller reads the shown phase, never the loop's internal word", () => {
    expect(whereTheRunIs(row)).not.toHaveProperty('recordedPhase')
  })

  it('reports every field a planned task has no record for as null, never as a zero or an estimate', () => {
    expect(
      whereTheRunIs({
        ...row,
        pr: null,
        state: { kind: 'not_started' },
        round: null,
        phase: null,
        recordedPhase: null,
        minutesInPhase: null,
        phaseIsCurrent: null,
        lastConfidence: null,
        lastConfidenceUnread: false,
        phaseHistory: null
      })
    ).toEqual({
      round: null,
      phase: null,
      minutesInPhase: null,
      phaseIsCurrent: null,
      lastConfidence: null,
      lastConfidenceUnread: false,
      phaseHistory: null
    })
  })
})
