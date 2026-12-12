import { describe, expect, it } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { storedEvents } from '@harness/kernel/gates/checks/runner/local-copy-probe'
import { isolatedConfigFixture } from '@harness/kernel/conformance/unit/process-fixture'

const FIXTURES = join(import.meta.dir, '..', 'fixtures')
const RUN_AND_HANG = join(FIXTURES, 'run-and-hang.ts')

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

/** Interrupt only once the check itself reports ready, with bounded startup and exit. */
async function interruptCheck(signals: readonly NodeJS.Signals[]) {
  const fixture = isolatedConfigFixture('vinaya-gate-cancelled-')
  const readyFile = join(fixture.cwd, 'check-ready')
  const wrapper = Bun.spawn([process.execPath, RUN_AND_HANG, '--ready-file', readyFile], {
    cwd: fixture.cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...fixture.env, VINAYA_TASK: '905' }
  })
  const stdout = new Response(wrapper.stdout).text()
  const stderr = new Response(wrapper.stderr).text()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    wrapper.kill('SIGTERM')
  }, 15_000)
  const killTimer = setTimeout(() => wrapper.kill('SIGKILL'), 18_000)
  try {
    // The wrapper imports configuration and the Log before installing the
    // runner's signal handlers. Elapsed time alone cannot prove it got there.
    const deadline = Date.now() + 10_000
    while (!existsSync(readyFile) && wrapper.exitCode === null && Date.now() < deadline) {
      await Bun.sleep(20)
    }
    if (!existsSync(readyFile)) {
      throw new Error(
        `check did not report ready before exit or startup deadline (exit ${wrapper.exitCode}); events: ${JSON.stringify(storedEvents(fixture.logsDir))}`
      )
    }
    for (const signal of signals) wrapper.kill(signal)
    const code = await wrapper.exited
    if (timedOut) throw new Error('interrupted wrapper exceeded its exit budget')
    expect(code).toBe(130)
    // Process exit follows the runner's flush, so its local copy is now durable.
    return notPassedEvents(fixture.logsDir)
  } catch (error) {
    // Let the wrapper forward termination to its detached check before the
    // hard deadline: killing the wrapper alone could leave that check alive.
    wrapper.kill('SIGTERM')
    await wrapper.exited
    throw new Error(`${String(error)}\nstdout: ${await stdout}\nstderr: ${await stderr}`)
  } finally {
    clearTimeout(timer)
    clearTimeout(killTimer)
    rmSync(fixture.home, { recursive: true, force: true })
  }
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
 * `vinaya.config.json` declaring its own local-copy folder, where that walk stops.
 *
 * The fixture also strips the parent's Vinaya environment so an inherited
 * runtime directory cannot redirect the child away from its own local copy.
 * Readiness comes from the sleeping check's marker; startup and exit are
 * bounded, and failure terminates the wrapper through its child-forwarding path.
 */
describe('runChecks — SIGINT/SIGTERM records every in-flight check as cancelled', () => {
  it('an interrupted check gets one gate line with outcome cancelled, not silence', async () => {
    const gateLines = await interruptCheck(['SIGINT'])
    expect(gateLines).toHaveLength(1)
    expect(gateLines[0]?.name).toBe('hang')
    expect(gateLines[0]?.result).toBe('cancelled')
    expect(gateLines[0]?.reason).toBe('signal:SIGINT')
  }, 20_000)

  it('a second SIGINT before the kill-grace exit does not double-emit the cancelled observation', async () => {
    // Two signals within the KILL_GRACE_MS window before `process.exit` fires
    // — a double Ctrl+C, or a supervisor sending TERM then INT/KILL — must
    // still yield exactly one `cancelled` gate observation per check.
    const gateLines = await interruptCheck(['SIGINT', 'SIGINT'])
    expect(gateLines).toHaveLength(1)
    expect(gateLines[0]?.name).toBe('hang')
    expect(gateLines[0]?.result).toBe('cancelled')
  }, 20_000)
})
