import { describe, expect, it } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { storedEvents } from '@harness/kernel/gates/checks/runner/local-copy-probe'
import { isolatedConfigFixture } from '@harness/kernel/conformance/unit/process-fixture'

const FIXTURES = join(import.meta.dir, '..', 'fixtures')
const RUN_AND_HANG = join(FIXTURES, 'run-and-hang.ts')

async function interruptRunningCheck(signalCount: number) {
  const fixture = isolatedConfigFixture('vinaya-gate-cancelled-')
  const ready = join(fixture.cwd, 'runner.ready')
  const wrapper = Bun.spawn(['bun', RUN_AND_HANG, '', ready], {
    cwd: fixture.cwd,
    stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...fixture.env, VINAYA_TASK: '905' }
  })
  try {
    const deadline = performance.now() + 15_000
    // The wrapper marks readiness once the runner can forward signals to the check.
    while (!existsSync(ready) && wrapper.exitCode === null && performance.now() < deadline) await Bun.sleep(25)
    if (!existsSync(ready)) throw new Error('The check did not start before the cancellation test deadline')
    for (let sent = 0; sent < signalCount; sent++) wrapper.kill('SIGINT')
    expect(await wrapper.exited).toBe(130)
    return notPassedEvents(fixture.logsDir)
  } finally {
    if (wrapper.exitCode === null && wrapper.signalCode === null) wrapper.kill('SIGTERM')
    await wrapper.exited
    rmSync(fixture.home, { recursive: true, force: true })
  }
}

/** The not-passed events in the child's local copy: `<runtimeDir>/logs/<repo>/<run>~<writer>~<n>.logs.jsonl`. */
function notPassedEvents(logsDir: string): Array<{ name?: unknown; result?: unknown; reason?: unknown }> {
  return storedEvents(logsDir)
    .filter((event) => event.name === 'vinaya.checks.not_passed')
    .map((event) => ({
      name: event.attributes['vinaya.checks.name'],
      result: event.attributes['vinaya.result'],
      reason: event.attributes['vinaya.reason']
    }))
}

/**
 * A check killed by SIGINT/SIGTERM never reaches one of
 * `runOne`'s own `return` statements, so it can only be recorded from the
 * signal handler itself (`installSignalForwarding`'s `forward`). Exercised
 * out-of-process, same as `runner.test.ts`'s own SIGINT-forwarding test —
 * sending SIGINT to the test runner itself would kill the whole suite. The
 * wrapper calls the REAL, un-injected `runChecks` (no `log` override), so
 * this is the real production singleton (`harness/kernel/log/log-sink.ts`'s
 * `log`) actually writing — `isolatedConfigFixture`'s `HOME` is what makes
 * its output readable without touching the real machine's `~/.vinaya`.
 *
 * That same fixture's working directory is what keeps the destination the
 * wrapper writes to knowable at all: the child resolves its configuration by
 * walking up from its own `cwd`, so run inside this repository it reads this
 * repository's `logs` setting, and the day that setting names a server this
 * file's reads find nothing on disk. The fixture's own directory holds an
 * empty `vinaya.config.json`, which is where that walk stops.
 *
 * `stripVinayaEnv`, which the fixture's env also carries, matters for a
 * third reason ([task-files-v1] 5): `log()`'s own default destination is
 * resolved through `runtimeDirForRepo`, which honours a leaked
 * `VINAYA_RUNTIME_DIR` from THIS test process's own environment ahead of
 * `$HOME` entirely — the exact cross-run collision Issue #660 closed for
 * every other real-process fixture. This file is still on
 * `process-fixture-coverage.test.ts`'s own grandfather list (it carries no
 * kill-budget evidence at its own spawn scope, a separate, later-task
 * concern), so this fixes only the leak, not full compliance.
 */
describe('runChecks — SIGINT/SIGTERM records every in-flight check as cancelled', () => {
  it('an interrupted check gets one gate line with outcome cancelled, not silence', async () => {
    const gateLines = await interruptRunningCheck(1)
    expect(gateLines).toHaveLength(1)
    expect(gateLines[0]?.name).toBe('hang')
    expect(gateLines[0]?.result).toBe('cancelled')
    expect(gateLines[0]?.reason).toBe('signal:SIGINT')
  }, 20_000)

  it('a second SIGINT before the kill-grace exit does not double-emit the cancelled observation', async () => {
    // Two signals within the KILL_GRACE_MS window before `process.exit` fires
    // — a double Ctrl+C, or a supervisor sending TERM then INT/KILL — must
    // still yield exactly one `cancelled` gate observation per check.
    const gateLines = await interruptRunningCheck(2)
    expect(gateLines).toHaveLength(1)
    expect(gateLines[0]?.name).toBe('hang')
    expect(gateLines[0]?.result).toBe('cancelled')
  }, 20_000)
})
