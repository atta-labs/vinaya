import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { coreCheckRegistry } from '@harness/workflow/checks/registry'
import type { CheckSpec } from '@harness/kernel/gates/checks/contract'
import { buildCheckEnv, runChecks } from '@harness/kernel/gates/checks/runner'
import { identityOf, isSameProcessAlive, type ProcessIdentity } from '@harness/kernel/conformance/unit/process-registry'

const FIXTURES = join(import.meta.dir, '../../../../../kernel/gates/checks/fixtures')
/** The check fixtures that read Vinaya's own configuration, beside this test. */
const PROCESS_FIXTURES = join(import.meta.dir, 'fixtures')
const PASSING = join(FIXTURES, 'passing-check.ts')
const FAILING = join(FIXTURES, 'failing-check.ts')
const MALFORMED = join(FIXTURES, 'malformed-check.ts')
const SLEEPER = join(FIXTURES, 'sleeper.ts')
const STUBBORN_SLEEPER = join(FIXTURES, 'stubborn-sleeper.ts')
const SPAWNS_GRANDCHILD = join(FIXTURES, 'spawns-grandchild.ts')
const SPAWNS_STUBBORN_GRANDCHILD = join(FIXTURES, 'spawns-stubborn-grandchild.ts')
const RUN_AND_HANG = join(PROCESS_FIXTURES, 'run-and-hang.ts')
const ENV_PROBE = join(FIXTURES, 'env-probe.ts')
const LOADS_CONFIG = join(PROCESS_FIXTURES, 'loads-config.ts')

function fullScope(overrides: Partial<CheckSpec> & Pick<CheckSpec, 'name' | 'run'>): CheckSpec {
  return { scope: 'full', ...overrides }
}

/**
 * A check that should finish is given this long before the runner reports it
 * as `timeout`. The window only catches a hung fixture, so it is sized for a
 * loaded machine where several copies of this file run at once. A short
 * window turned a slow passing check into a load-dependent `timeout`.
 */
const BASE_OPTS = { parallel: 1, diffOnly: false, changedFiles: null, defaultTimeoutMs: 20_000 }

/** A process a fixture started, as the fixture recorded it in the pid file this test named. */
type RecordedProcess = ProcessIdentity & { label: string }

/** How long a recorded process may take to disappear: the runner's own SIGKILL grace window plus generous slack. */
const GONE_BUDGET_MS = 15_000
/**
 * How long a fixture may take to start and record its processes on a loaded
 * machine. The cases that end a check by its timeout use this as that
 * timeout. The runner gives the test no way to poll for readiness before it
 * kills the check, so the window the fixture gets to record itself is the
 * same budget the polling case waits.
 */
const READY_BUDGET_MS = 15_000
/** The bun:test bound for a case that waits out a timeout, the SIGKILL grace window and the gone poll. */
const TIMEOUT_CASE_BOUND_MS = 60_000
const POLL_MS = 50

/**
 * Whether `p` may still be running. `ESRCH` from a zero signal is the only
 * proof that the pid is free. Once the pid exists, a start time that differs
 * from the recorded one means the pid was reused, so the recorded process is
 * gone. A start time that cannot be read (for example, `ps` failing under
 * load) proves nothing, so it counts as still running and the poll keeps
 * waiting, never reporting a survivor as gone.
 */
function mayStillRun(p: RecordedProcess): boolean {
  try {
    process.kill(p.pid, 0)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false
  }
  const now = identityOf(p.pid)
  return now === null || now.startTime === p.startTime
}

/** A fresh, empty pid file for one test, in a directory of its own. */
function freshPidFile(): { pidFile: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-runner-pids-'))
  return { pidFile: join(dir, 'pids.ndjson'), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** Every complete line the fixtures have appended so far; a line still being written is left for the next read. */
function readRecorded(pidFile: string): RecordedProcess[] {
  if (!existsSync(pidFile)) return []
  const text = readFileSync(pidFile, 'utf8')
  const complete = text.slice(0, text.lastIndexOf('\n') + 1)
  return complete
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as RecordedProcess)
}

/** Polls until the fixtures have recorded every label in `labels`, or the budget runs out. */
async function waitForRecorded(pidFile: string, labels: string[], budgetMs: number): Promise<RecordedProcess[]> {
  const deadline = Date.now() + budgetMs
  for (;;) {
    const recorded = readRecorded(pidFile)
    if (labels.every((label) => recorded.some((r) => r.label === label))) return recorded
    if (Date.now() > deadline) return recorded
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}

/** Polls until none of `processes` is still the same running process, or the budget runs out; returns the ones still alive. */
async function waitUntilGone(processes: RecordedProcess[], budgetMs: number): Promise<RecordedProcess[]> {
  const deadline = Date.now() + budgetMs
  for (;;) {
    const alive = processes.filter((p) => mayStillRun(p))
    if (alive.length === 0 || Date.now() > deadline) return alive
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}

/** Ends any recorded process a failing assertion would otherwise leave behind, checked by start time so a reused pid is never signalled. */
function killSurvivors(survivors: RecordedProcess[]): void {
  for (const p of survivors) {
    if (!isSameProcessAlive(p)) continue
    try {
      process.kill(p.pid, 'SIGKILL')
    } catch {
      // Gone between the check and the signal — nothing left to end.
    }
  }
}

/** Waits for the recorded processes to disappear, ends any that did not, and asserts there were none. */
async function expectAllGone(recorded: RecordedProcess[]): Promise<void> {
  const survivors = await waitUntilGone(recorded, GONE_BUDGET_MS)
  killSurvivors(survivors)
  expect(survivors).toEqual([])
}

describe('runChecks', () => {
  it('reports pass for a check that exits 0 with no findings', async () => {
    const [outcome] = await runChecks([fullScope({ name: 'passing', run: PASSING })], BASE_OPTS)
    expect(outcome?.status).toBe('pass')
    expect(outcome?.exitCode).toBe(0)
    expect(outcome?.errors).toEqual([])
  })

  it('reports a diagnostic error when the executable does not exist', async () => {
    const [outcome] = await runChecks(
      [fullScope({ name: 'missing-bin', run: join(FIXTURES, 'no-such-executable') })],
      BASE_OPTS
    )
    expect(outcome?.status).toBe('error')
    expect(outcome?.exitCode).toBeNull()
    // The point of the test: a spawn failure must not resolve to `errors: []`,
    // which would leave a --json consumer with a bare status and no cause.
    expect(outcome?.errors).toHaveLength(1)
    expect(outcome?.errors[0]?.message).toContain('was not found on PATH')
    expect(outcome?.errors[0]?.agent_recovery_prompt).toContain('vinaya.config.json')
  })

  it('reports fail and parses the CheckError JSON line for a check that exits 1', async () => {
    const [outcome] = await runChecks([fullScope({ name: 'failing', run: FAILING })], BASE_OPTS)
    expect(outcome?.status).toBe('fail')
    expect(outcome?.exitCode).toBe(1)
    expect(outcome?.errors).toHaveLength(1)
    expect(outcome?.errors[0]?.check).toBe('fixture-failing')
    expect(outcome?.errors[0]?.agent_recovery_prompt).toBeTruthy()
  })

  it('reports error (never a silent pass) when a check emits non-JSON stderr', async () => {
    const [outcome] = await runChecks([fullScope({ name: 'malformed', run: MALFORMED })], BASE_OPTS)
    expect(outcome?.status).toBe('error')
    expect(outcome?.errors).toHaveLength(1)
    expect(outcome?.errors[0]?.severity).toBe('error')
    expect(outcome?.errors[0]?.check).toBe('malformed')
    expect(outcome?.errors[0]?.message).toContain('this is not json')
    expect(outcome?.errors[0]?.agent_recovery_prompt).toBeTruthy()
  })

  it('enforces the runner timeout — a slow check is killed and reported as timeout', async () => {
    // A ten-second sleeper reported as `timeout` with no exit code was ended
    // by the runner, not by finishing: no upper bound on elapsed time is
    // needed to prove it, and one would only measure the machine's load.
    const [outcome] = await runChecks(
      [fullScope({ name: 'slow', run: SLEEPER, args: ['10000'], timeoutMs: 500 })],
      BASE_OPTS
    )
    expect(outcome?.status).toBe('timeout')
    expect(outcome?.exitCode).toBeNull()
  })

  it(
    'escalates to SIGKILL when a timed-out check traps/ignores SIGTERM',
    async () => {
      // stubborn-sleeper.ts ignores SIGTERM entirely — if the runner only ever
      // sent SIGTERM, `proc.exited` would never resolve and this test would
      // hang past bun:test's own timeout. Its completion IS the proof the
      // SIGKILL escalation actually terminates the process. The fixture records
      // itself only once its trap is installed, so a recorded identity proves
      // the trap was in place before the runner's first signal; the timeout
      // leaves a loaded machine room to start it.
      const { pidFile, cleanup } = freshPidFile()
      try {
        const [outcome] = await runChecks(
          [
            fullScope({ name: 'stubborn', run: STUBBORN_SLEEPER, args: ['60000', pidFile], timeoutMs: READY_BUDGET_MS })
          ],
          BASE_OPTS
        )
        expect(outcome?.status).toBe('timeout')
        expect(outcome?.exitCode).toBeNull()
        const recorded = readRecorded(pidFile)
        expect(recorded.map((r) => r.label)).toEqual(['stubborn-sleeper'])
        await expectAllGone(recorded)
      } finally {
        killSurvivors(readRecorded(pidFile))
        cleanup()
      }
    },
    TIMEOUT_CASE_BOUND_MS
  )

  it('caps concurrency — 6 checks at 300ms each with parallel=2 take at least ~900ms', async () => {
    // Only a lower bound: three waves of 300ms cannot finish sooner when at
    // most two run at once, while a loaded machine may make them take longer.
    const specs = Array.from({ length: 6 }, (_, i) => fullScope({ name: `sleep-${i}`, run: SLEEPER, args: ['300'] }))
    const start = performance.now()
    await runChecks(specs, { ...BASE_OPTS, parallel: 2 })
    const elapsed = performance.now() - start
    expect(elapsed).toBeGreaterThanOrEqual(850)
  })

  it('skips a diff-scoped check under --diff-only when no changed file matches its include globs', async () => {
    const spec = fullScope({ name: 'scoped', run: PASSING, scope: 'diff', include: ['apps/other/**'] })
    const [outcome] = await runChecks([spec], {
      ...BASE_OPTS,
      diffOnly: true,
      changedFiles: ['apps/vinaya/cli/src/index.ts']
    })
    expect(outcome?.status).toBe('skipped')
    expect(outcome?.exitCode).toBeNull()
  })

  it('runs a diff-scoped check under --diff-only when a changed file matches its include globs', async () => {
    const spec = fullScope({ name: 'scoped', run: PASSING, scope: 'diff', include: ['apps/vinaya/**'] })
    const [outcome] = await runChecks([spec], {
      ...BASE_OPTS,
      diffOnly: true,
      changedFiles: ['apps/vinaya/cli/src/index.ts']
    })
    expect(outcome?.status).toBe('pass')
  })

  it('never skips a scope: full check regardless of --diff-only', async () => {
    const spec = fullScope({ name: 'always', run: PASSING, scope: 'full' })
    const [outcome] = await runChecks([spec], { ...BASE_OPTS, diffOnly: true, changedFiles: [] })
    expect(outcome?.status).toBe('pass')
  })

  it('skipFull skips every scope: full check and runs the scope: diff one (#397 round 2)', async () => {
    const full = fullScope({ name: 'full-one', run: FAILING, scope: 'full' })
    const diff = fullScope({ name: 'diff-one', run: PASSING, scope: 'diff' })
    const [fullOutcome, diffOutcome] = await runChecks([full, diff], { ...BASE_OPTS, skipFull: true })
    expect(fullOutcome?.status).toBe('skipped')
    expect(fullOutcome?.exitCode).toBeNull()
    expect(fullOutcome?.skipReason).toBe('full-scope, pre-commit')
    expect(diffOutcome?.status).toBe('pass')
    expect(diffOutcome?.skipReason).toBeUndefined()
  })

  it('skipFull: false (the default) runs both a scope: full and a scope: diff check', async () => {
    const full = fullScope({ name: 'full-one', run: PASSING, scope: 'full' })
    const diff = fullScope({ name: 'diff-one', run: PASSING, scope: 'diff' })
    const [fullOutcome, diffOutcome] = await runChecks([full, diff], BASE_OPTS)
    expect(fullOutcome?.status).toBe('pass')
    expect(diffOutcome?.status).toBe('pass')
  })

  it('skipFull does not affect a scope: diff check already skipped by --diff-only/include', async () => {
    const spec = fullScope({ name: 'scoped', run: PASSING, scope: 'diff', include: ['apps/other/**'] })
    const [outcome] = await runChecks([spec], {
      ...BASE_OPTS,
      diffOnly: true,
      changedFiles: ['apps/vinaya/cli/src/index.ts'],
      skipFull: true
    })
    expect(outcome?.status).toBe('skipped')
    expect(outcome?.skipReason).toBe('no-matching-include-glob')
  })

  it('reports the core PR-body checks as skipped at both local hooks', async () => {
    const names = ['brief-shape', 'pr-report-density', 'pr-premise-reassert']
    const specs = coreCheckRegistry().filter((spec) => names.includes(spec.name))
    expect(specs.map((spec) => spec.name).sort()).toEqual([...names].sort())
    for (const skipFull of [true, false]) {
      const outcomes = await runChecks(specs, { ...BASE_OPTS, localOnly: true, skipFull })
      for (const outcome of outcomes) {
        expect(outcome.status).toBe('skipped')
        expect(outcome.exitCode).toBeNull()
        expect(outcome.skipReason).toBe('requires-open-pr, local-only')
      }
    }
  })

  it('skips a requiresOpenPr check under localOnly, even though the fixture would fail', async () => {
    // Uses FAILING (which always exits 1) to prove this is a real skip, not a
    // pass that happens to coincide with a fixture that never runs a PR-only
    // predicate — the bootstrap deadlock this exists to close (real bug found
    // live: `closes-n`/`test-plan` failing the first commit on a fresh task
    // branch, because a PR cannot exist yet at commit time).
    const spec = fullScope({ name: 'pr-only', run: FAILING, requiresOpenPr: true })
    const [outcome] = await runChecks([spec], { ...BASE_OPTS, localOnly: true })
    expect(outcome?.status).toBe('skipped')
    expect(outcome?.exitCode).toBeNull()
    expect(outcome?.skipReason).toBe('requires-open-pr, local-only')
  })

  it("runs a requiresOpenPr check for real when localOnly is not set (CI's own invocation)", async () => {
    const spec = fullScope({ name: 'pr-only', run: PASSING, requiresOpenPr: true })
    const [outcome] = await runChecks([spec], BASE_OPTS)
    expect(outcome?.status).toBe('pass')
  })

  it('excludeChecks leaves a named check out and runs every unnamed one (#788)', async () => {
    // FAILING for the excluded one, to prove this is a real skip — not a pass
    // that coincides with a fixture whose predicate never ran (the exact
    // self-inflicted `evidence-fresh` red a Group C `check --all` run hits).
    const excluded = fullScope({ name: 'evidence-fresh', run: FAILING, scope: 'diff' })
    const other = fullScope({ name: 'other', run: PASSING })
    const [excludedOutcome, otherOutcome] = await runChecks([excluded, other], {
      ...BASE_OPTS,
      excludeChecks: ['evidence-fresh']
    })
    expect(excludedOutcome?.status).toBe('skipped')
    expect(excludedOutcome?.exitCode).toBeNull()
    expect(excludedOutcome?.skipReason).toBe('excluded-by-caller')
    expect(otherOutcome?.status).toBe('pass')
    expect(otherOutcome?.skipReason).toBeUndefined()
  })

  it('excludeChecks unset (the default) runs the check that another run would exclude (#788 — O3)', async () => {
    const spec = fullScope({ name: 'evidence-fresh', run: PASSING, scope: 'diff' })
    const [outcome] = await runChecks([spec], BASE_OPTS)
    expect(outcome?.status).toBe('pass')
    expect(outcome?.skipReason).toBeUndefined()
  })

  // The three cases below check only the processes their own fixtures
  // started, by the pid and start time each fixture recorded in a file this
  // test named — never the machine's process list, which another run of this
  // same file, or anything else on the machine, also writes to.

  it(
    "kills a timed-out check's whole process group — a grandchild it spawned does not survive",
    async () => {
      // The timeout leaves a loaded machine room to start the fixture and let it
      // record both processes before the runner signals the group.
      const { pidFile, cleanup } = freshPidFile()
      try {
        const [outcome] = await runChecks(
          [
            fullScope({
              name: 'spawns-grandchild',
              run: SPAWNS_GRANDCHILD,
              args: [pidFile],
              timeoutMs: READY_BUDGET_MS
            })
          ],
          BASE_OPTS
        )
        expect(outcome?.status).toBe('timeout')
        const recorded = readRecorded(pidFile)
        expect(recorded.map((r) => r.label).sort()).toEqual(['fixture', 'grandchild'])

        // The SIGKILL escalation is async relative to runChecks() resolving on
        // the direct child's own exit, so poll for the grandchild being gone.
        await expectAllGone(recorded)
      } finally {
        killSurvivors(readRecorded(pidFile))
        cleanup()
      }
    },
    TIMEOUT_CASE_BOUND_MS
  )

  it(
    "kills a SIGTERM-trapping grandchild even though the DIRECT child's own close fires almost immediately",
    async () => {
      // The direct child (spawns-stubborn-grandchild.ts) does not trap
      // SIGTERM, so it dies on the group's initial signal well inside
      // KILL_GRACE_MS — its own 'close' event resolving early is exactly the
      // condition that used to cancel the pending SIGKILL escalation. The
      // grandchild it spawned (stubborn-sleeper.ts) DOES trap SIGTERM — it
      // records itself only once the trap is installed — and can only be
      // reaped by that escalation actually running to completion.
      const { pidFile, cleanup } = freshPidFile()
      try {
        const [outcome] = await runChecks(
          [
            fullScope({
              name: 'stubborn-grandchild',
              run: SPAWNS_STUBBORN_GRANDCHILD,
              args: [pidFile],
              timeoutMs: READY_BUDGET_MS
            })
          ],
          BASE_OPTS
        )
        expect(outcome?.status).toBe('timeout')
        const recorded = readRecorded(pidFile)
        expect(recorded.map((r) => r.label).sort()).toEqual(['fixture', 'stubborn-sleeper'])

        // `runOne` awaits the escalation decision before returning, so the
        // grandchild is normally gone already; polling only absorbs the time
        // the OS takes to reap it.
        await expectAllGone(recorded)
      } finally {
        killSurvivors(readRecorded(pidFile))
        cleanup()
      }
    },
    TIMEOUT_CASE_BOUND_MS
  )

  it(
    'forwards SIGINT to every in-flight check so Ctrl+C does not orphan them',
    async () => {
      // Runs in a SEPARATE process (not this test process) — sending SIGINT
      // to the test runner itself would kill the whole suite, not exercise
      // the runner's own forwarding path. The check the wrapper starts is the
      // sleeper fixture, in a detached group of its own; only it can record
      // its own pid, which it does once it is running.
      const { pidFile, cleanup } = freshPidFile()
      const wrapper = Bun.spawn(['bun', RUN_AND_HANG, pidFile], { stdio: ['ignore', 'ignore', 'ignore'] })
      try {
        const recorded = await waitForRecorded(pidFile, ['sleeper'], READY_BUDGET_MS)
        expect(recorded.map((r) => r.label)).toEqual(['sleeper'])

        wrapper.kill('SIGINT')
        await wrapper.exited

        // The forwarded SIGTERM/SIGKILL escalation reaps the detached check
        // group; poll for its recorded member being gone.
        await expectAllGone(recorded)
      } finally {
        if (wrapper.exitCode === null && wrapper.signalCode === null) wrapper.kill('SIGKILL')
        killSurvivors(readRecorded(pidFile))
        cleanup()
      }
    },
    TIMEOUT_CASE_BOUND_MS
  )
})

describe('runChecks — env allowlist flip (task 3, #776)', () => {
  // Real PATH so bun's shebang (`#!/usr/bin/env bun`) actually resolves —
  // everything else in this synthetic caller env is deliberately minimal so
  // each test controls exactly which keys the spawned check can see.
  const REAL_PATH = { PATH: process.env.PATH as string }

  it('an undeclared env var is invisible to the check — baseline only, no full-environment inheritance', async () => {
    const spec = fullScope({ name: 'probe', run: ENV_PROBE, args: ['UNDECLARED_VAR'] })
    const [outcome] = await runChecks([spec], {
      ...BASE_OPTS,
      callerEnv: { ...REAL_PATH, UNDECLARED_VAR: 'leaked' }
    })
    expect(outcome?.status).toBe('pass')
    expect(outcome?.errors[0]?.message).toBe('UNDECLARED_VAR=<unset>')
  })

  it('a declared env var is forwarded on top of the baseline', async () => {
    const spec = fullScope({ name: 'probe', run: ENV_PROBE, args: ['MY_VAR'], env: { MY_VAR: true } })
    const [outcome] = await runChecks([spec], {
      ...BASE_OPTS,
      callerEnv: { ...REAL_PATH, MY_VAR: 'forwarded' }
    })
    expect(outcome?.status).toBe('pass')
    expect(outcome?.errors[0]?.message).toBe('MY_VAR=forwarded')
  })

  it('a spawned check sees VINAYA_CHECK_NAME equal to its own name, even with no env declared', async () => {
    const spec = fullScope({ name: 'named-probe', run: ENV_PROBE, args: ['VINAYA_CHECK_NAME'] })
    const [outcome] = await runChecks([spec], {
      ...BASE_OPTS,
      callerEnv: { ...REAL_PATH, VINAYA_CHECK_NAME: 'a-parent-value' }
    })
    expect(outcome?.status).toBe('pass')
    expect(outcome?.errors[0]?.message).toBe('VINAYA_CHECK_NAME=named-probe')
  })

  it('an invalid vinaya.config.json under a passing check arrives as one warning check-error line, never malformed output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-runner-invalid-config-'))
    writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ rings: { ring2_asyncAudits: 'no' } }))
    const spec = fullScope({ name: 'loads-config', run: LOADS_CONFIG, args: [dir] })
    const [outcome] = await runChecks([spec], {
      ...BASE_OPTS,
      defaultTimeoutMs: 20000,
      callerEnv: { ...REAL_PATH, HOME: dir }
    })
    expect(outcome?.status).toBe('pass')
    expect(outcome?.errors).toHaveLength(1)
    expect(outcome?.errors[0]?.check).toBe('loads-config')
    expect(outcome?.errors[0]?.severity).toBe('warning')
    expect(outcome?.errors[0]?.message).toContain('vinaya.config.json')
    expect(outcome?.errors[0]?.message).toContain('rings.ring2_asyncAudits:')
  })

  it('a missing `true` env var synthesizes a CheckError and the check never spawns', async () => {
    const spec = fullScope({
      name: 'needs-token',
      run: join(FIXTURES, 'no-such-executable'),
      env: { MISSING_TOKEN: true }
    })
    const [outcome] = await runChecks([spec], { ...BASE_OPTS, callerEnv: { ...REAL_PATH } })
    expect(outcome?.status).toBe('error')
    expect(outcome?.exitCode).toBeNull()
    expect(outcome?.errors).toHaveLength(1)
    // Names the missing var, not a "not found on PATH" spawn failure — proof
    // the pre-spawn env check ran before the (nonexistent) executable was
    // ever attempted.
    expect(outcome?.errors[0]?.message).toContain('MISSING_TOKEN')
    expect(outcome?.errors[0]?.message).not.toContain('was not found on PATH')
  })

  it('an anyOf group with no member set synthesizes a CheckError and the check never spawns', async () => {
    const spec = fullScope({
      name: 'needs-one-of',
      run: join(FIXTURES, 'no-such-executable'),
      env: { GITHUB_TOKEN: { anyOf: ['GITHUB_TOKEN', 'GH_TOKEN'] } }
    })
    const [outcome] = await runChecks([spec], { ...BASE_OPTS, callerEnv: { ...REAL_PATH } })
    expect(outcome?.status).toBe('error')
    expect(outcome?.errors).toHaveLength(1)
    expect(outcome?.errors[0]?.message).toContain('GITHUB_TOKEN')
    expect(outcome?.errors[0]?.message).toContain('GH_TOKEN')
  })

  it('`{ optional: true }` and a literal string never synthesize a pre-spawn error, even when unset', async () => {
    const spec = fullScope({
      name: 'optional-and-literal',
      run: PASSING,
      env: { MAYBE_SET: { optional: true }, FIXED: 'a-literal-value' }
    })
    const [outcome] = await runChecks([spec], { ...BASE_OPTS, callerEnv: { ...REAL_PATH } })
    expect(outcome?.status).toBe('pass')
    expect(outcome?.errors).toEqual([])
  })

  it('skip-before-env: a diff-scoped check with unmatched globs and a missing required var is skipped, never errors', async () => {
    const spec = fullScope({
      name: 'diff-scoped-needs-token',
      run: join(FIXTURES, 'no-such-executable'),
      scope: 'diff',
      include: ['apps/other/**'],
      env: { MISSING_TOKEN: true }
    })
    const [outcome] = await runChecks([spec], {
      ...BASE_OPTS,
      diffOnly: true,
      changedFiles: ['apps/vinaya/cli/src/index.ts'],
      callerEnv: { ...REAL_PATH }
    })
    expect(outcome?.status).toBe('skipped')
    expect(outcome?.errors).toEqual([])
  })
})

describe('runChecks — what a run records in the Log', () => {
  /** What a run writes through the handle's checks functions, kept in order. */
  const capture = () => {
    const ran: Array<Record<string, unknown>> = []
    const notPassed: Array<Record<string, unknown>> = []
    return {
      ran,
      notPassed,
      log: {
        checks: {
          ran: (d: object) => void ran.push(d as Record<string, unknown>),
          notPassed: (d: object) => void notPassed.push(d as Record<string, unknown>)
        }
      }
    }
  }

  it('a run of thirty checks with two failures records one span and two not-passed events', async () => {
    const { ran, notPassed, log } = capture()
    const specs = Array.from({ length: 30 }, (_, i) =>
      fullScope({ name: `check-${i}`, run: i === 3 || i === 17 ? FAILING : PASSING })
    )
    await runChecks(specs, { ...BASE_OPTS, parallel: 8, where: 'local', log })
    expect(ran).toHaveLength(1)
    expect(ran[0]).toMatchObject({
      where: 'local',
      ran: 30,
      passed: 28,
      failed: 2,
      skipped: 0,
      failedNames: ['check-3', 'check-17']
    })
    expect(typeof ran[0]?.startTime).toBe('number')
    expect(typeof ran[0]?.endTime).toBe('number')
    expect(notPassed.map((e) => e.name).sort()).toEqual(['check-17', 'check-3'])
    expect(notPassed.every((e) => e.result === 'fail' && e.reason === 'errors:1' && e.version === '1')).toBe(true)
  })

  it('counts a skipped check in the span and records no not-passed event for it', async () => {
    const { ran, notPassed, log } = capture()
    await runChecks([fullScope({ name: 'ran', run: PASSING }), fullScope({ name: 'full-one', run: PASSING })], {
      ...BASE_OPTS,
      skipFull: true,
      log
    })
    expect(notPassed).toHaveLength(0)
    expect(ran).toHaveLength(1)
    expect(ran[0]).toMatchObject({ where: 'hook', ran: 0, passed: 0, failed: 0, skipped: 2 })
  })

  it('names where the run happened: the push hook, CI, or an explicit place', async () => {
    const places: unknown[] = []
    const log = { checks: { ran: (d: { where: string }) => void places.push(d.where), notPassed: () => {} } }
    const spec = [fullScope({ name: 'one', run: PASSING })]
    await runChecks(spec, { ...BASE_OPTS, localOnly: true, log })
    await runChecks(spec, { ...BASE_OPTS, callerEnv: { PATH: process.env.PATH as string, CI: 'true' }, log })
    await runChecks(spec, { ...BASE_OPTS, callerEnv: { PATH: process.env.PATH as string, CI: 'false' }, log })
    await runChecks(spec, { ...BASE_OPTS, where: 'ci', log })
    expect(places).toEqual(['push', 'ci', 'local', 'ci'])
  })

  it('a Log that cannot be written never changes a check result', async () => {
    const log = {
      checks: {
        ran: () => {
          throw new Error('the Log is down')
        },
        notPassed: () => {
          throw new Error('the Log is down')
        }
      }
    }
    const [failing, passing] = await runChecks(
      [fullScope({ name: 'failing', run: FAILING }), fullScope({ name: 'passing', run: PASSING })],
      { ...BASE_OPTS, log }
    )
    expect([failing?.status, passing?.status]).toEqual(['fail', 'pass'])
  })
})
