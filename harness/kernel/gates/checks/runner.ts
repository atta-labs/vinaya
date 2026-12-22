import { spawn } from 'node:child_process'
import { cpus } from 'node:os'
import { globToRegex } from '../glob-to-regex'
import type { GateOutcome } from '../../log/schema'
import type { LogHandle } from '@attalabs/vinaya-log-sdk/writer'
import { LOG_FOLDER_ONLY_ENV } from '../../log/log-sink.js'
import { runRecorder } from '../../log/run-recorder.js'
import { CHECK_SCHEMA_VERSION, type CheckError, type CheckOutcome, type CheckSpec, type CheckStatus } from './contract'

/**
 * The folder file earlier check runs wrote their `gate` events to when they named no Issue:
 * `<folder>/<repository>/none-gates.ndjson`. A check run no longer writes it — its records go through the run's Log
 * handle — but a machine that ran earlier versions still holds one, so the real-runtime guard
 * (`harness/kernel/conformance/unit/real-runtime-guard-core.ts`) keeps exempting this one file and
 * `vinaya log send` still delivers it as unattributed.
 */
export const GATE_STREAM = 'none-gates'

/** Where a run of checks happens, as the Log records it. */
export type ChecksWhere = 'hook' | 'local' | 'push' | 'ci' | 'write'

/** What a check run writes through: the checks functions of the run's Log handle, and the flush that lands them. */
export type CheckLog = {
  checks: Pick<LogHandle['checks'], 'ran' | 'notPassed'>
  flush?: () => Promise<void>
}

export type RunOptions = {
  /** Concurrency cap; excess checks queue. */
  parallel: number
  /** ring-1 default is diff-scoped. */
  diffOnly: boolean
  /** null = full scope (no skip logic applies, regardless of `diffOnly`). */
  changedFiles: string[] | null
  defaultTimeoutMs: number
  /**
   * Caller environment used both for the pre-spawn required-env check and
   * `buildCheckEnv`'s construction. Defaults to `process.env` — overridable
   * so tests can assert against a synthetic environment instead of the real
   * one the test process happens to be running under.
   */
  callerEnv?: NodeJS.ProcessEnv
  /**
   * Set by the generated `pre-commit`/`pre-push` hooks — never by CI, which
   * always runs after a PR is open. Skips every `requiresOpenPr` check
   * (`skipped`, not run) instead of letting them fail against a PR that
   * cannot exist yet at commit/push time. See `CheckSpec.requiresOpenPr`.
   */
  localOnly?: boolean
  /**
   * Set by the generated
   * `pre-commit` hook only — never pre-push, never CI, both of which need
   * every `scope: 'full'` check to genuinely run. `--diff-only` cannot be
   * that switch: CI passes it too (`vinaya check --all --diff-only`), and
   * `shouldSkip` already runs every `scope: 'full'` check regardless of it
   * (see that function's own doc comment) — a `scope: 'full'` check has no
   * `changedFiles` list to test an `include` glob against in the first
   * place. `skipFull` is the first flag scoped narrowly enough to
   * distinguish "pre-commit, where a full-scope check is deferred to
   * pre-push/CI" from every other caller.
   */
  skipFull?: boolean
  /**
   * Check names to leave OUT of this run entirely — skipped (`skipped`, not
   * run) at the same point `skipFull`/`localOnly` skip, ahead of the
   * scope/diff logic and independent of every one of them. Unlike those two
   * blanket switches this names specific checks by identity: its one caller is
   * `vinaya pr report`'s Group C (`lib/pr-report-engine.ts`), which runs a
   * Test Plan's own `vinaya check --all` from the PR head and would otherwise
   * grade `evidence-fresh` against the very EVIDENCE block that same
   * report is about to write — a self-inflicted staleness failure the command
   * could never record passing, never a fact about the command.
   * The command text a Group C run records is never rewritten to carry an
   * exclude flag; the exclusion travels as `CHECK_EXCLUDE_ENV` into the spawned
   * `vinaya check` process instead. Never set by CI, the pre-push hook, or
   * Group B's own `check --all --diff-only` — see `pr-report-engine.ts`.
   */
  excludeChecks?: string[]
  /**
   * Injectable for tests — defaults to the process's run handle (`runRecorder().handle()`), the one every check
   * attempt in a real `vinaya check`/hook/CI invocation shares: one process, one run id, or the task run's id inside
   * a task run. A test passes its own capturing functions instead of writing a local copy. A Log that cannot be
   * written gives a warning at most, never a different check result.
   */
  log?: CheckLog
  /**
   * Where this run happens, for its span: `hook` for the commit hook, `push` for the push hook, `ci` under CI,
   * `local` otherwise. Absent, it is derived from the other options and the caller's environment.
   */
  where?: ChecksWhere
  /**
   * Told as each check finishes, for every outcome (pass, skip, fail, error, timeout) — a push's live progress.
   * Best-effort and strictly additional: it runs inside a try/catch after the outcome is already recorded, so it
   * changes no check's scheduling, concurrency or result, nor the run's exit, and a throwing observer is ignored.
   */
  onCheckComplete?: (outcome: CheckOutcome) => void
}

/** Tells `observe` about one finished check; anything it throws is swallowed. */
function notifyComplete(observe: RunOptions['onCheckComplete'], outcome: CheckOutcome): void {
  if (!observe) return
  try {
    observe(outcome)
  } catch {
    // Progress never changes the run it narrates.
  }
}

/** A sane cpu-derived default — callers may override via `--parallel`. */
export function defaultParallelism(): number {
  return Math.max(1, cpus().length)
}

/**
 * The environment channel a caller populates `RunOptions.excludeChecks` from
 * when it spawns `vinaya check` as a subprocess and, by contract, must not
 * edit the command text it runs — `vinaya pr report`'s Group C.
 * A comma-separated list of check names; `commands/check.ts` reads it into
 * `excludeChecks`. The runner itself never reads the environment — this
 * constant only names the agreed variable so the one reader and the one
 * writer cannot drift. It is NOT a declared `env` key on any check, so
 * `buildCheckEnv` strips it from every spawned CHECK's own child environment:
 * an exclusion can never propagate past the single `vinaya check` process a
 * caller set it on into the checks that process itself runs.
 */
export const CHECK_EXCLUDE_ENV = 'VINAYA_CHECK_EXCLUDE'

function isCheckError(value: unknown): value is CheckError {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    v.schema === CHECK_SCHEMA_VERSION &&
    typeof v.check === 'string' &&
    (v.severity === 'error' || v.severity === 'warning') &&
    typeof v.message === 'string' &&
    typeof v.agent_recovery_prompt === 'string'
  )
}

/** The sink a check run writes to: its injected one, else the process's run handle; `undefined` while recording is off. */
type CheckSink = { log: CheckLog | undefined; where: ChecksWhere }

/** Runs a write to the Log; a failure to write is a warning on stderr at most and never reaches the check's result. */
function writeToLog(sink: CheckSink, write: (log: CheckLog) => void): void {
  try {
    if (sink.log !== undefined) write(sink.log)
  } catch (error) {
    try {
      process.stderr.write(`vinaya: a check run could not be written to the Log — ${String(error)}\n`)
    } catch {
      // A warning that cannot be written is not a failure of the run it reports.
    }
  }
}

/** The run's own handle's checks; `undefined` when recording is off or the handle cannot be opened. */
function defaultCheckLog(): CheckLog | undefined {
  try {
    const handle = runRecorder().handle()
    return handle === undefined ? undefined : { checks: handle.checks, flush: () => handle.flush() }
  } catch {
    return undefined
  }
}

/**
 * Where a run of checks happens: the commit hook (`skipFull`), the push hook (`localOnly`), CI (the `CI` variable),
 * or anywhere else on the machine (`local`). An explicit `where` wins.
 */
function whereOf(opts: RunOptions, callerEnv: NodeJS.ProcessEnv): ChecksWhere {
  if (opts.where !== undefined) return opts.where
  if (opts.skipFull) return 'hook'
  if (opts.localOnly) return 'push'
  const ci = callerEnv.CI
  return ci !== undefined && ci !== '' && ci !== 'false' ? 'ci' : 'local'
}

/**
 * Records one check that did NOT pass, as one `log.checks.notPassed` event: the check, its version, its result and
 * the reason. Called at the point each terminal state `runOne`/`runChecks` can reach is decided (fail as rejected,
 * fail as waiting, timeout, the two flavors of `error`, `cancelled` from the SIGINT/SIGTERM path), exactly once per
 * (spec, attempt) — there is no retry inside this file.
 *
 * A pass or a skip returns without writing: a run of thirty checks that all pass would otherwise write thirty
 * records no reader needs, and the run's one span counts them instead. `version` is this contract's own schema
 * version (`CHECK_SCHEMA_VERSION`). `reason` is always a short structured code, never a check's own free-text
 * message — the message may itself echo PR/Issue body content the check was validating.
 */
function logCheckNotPassed(params: { spec: CheckSpec; outcome: GateOutcome; reason?: string; sink: CheckSink }): void {
  if (params.outcome === 'pass' || params.outcome === 'skip') return
  writeToLog(params.sink, (log) =>
    log.checks.notPassed({
      name: params.spec.name,
      version: String(CHECK_SCHEMA_VERSION),
      result: params.outcome,
      where: params.sink.where,
      ...(params.reason !== undefined ? { reason: params.reason } : {})
    })
  )
}

/**
 * The ONE `vinaya.checks {where}` span a check run records: where it ran, how many checks executed, passed, failed
 * and were skipped, and the names of those that did not pass, from the run's start to its end. Derived from the
 * returned outcomes, so it can never disagree with what `runChecks` returned.
 */
function logChecksRan(params: {
  results: CheckOutcome[]
  where: ChecksWhere
  startTime: number
  sink: CheckSink
}): void {
  const skipped = params.results.filter((r) => r.status === 'skipped').length
  const passed = params.results.filter((r) => r.status === 'pass').length
  const ranNames = params.results.filter((r) => r.status !== 'skipped').map((r) => r.name)
  const failedNames = params.results.filter((r) => r.status !== 'pass' && r.status !== 'skipped').map((r) => r.name)
  writeToLog(params.sink, (log) =>
    log.checks.ran({
      where: params.where,
      ran: passed + failedNames.length,
      passed,
      failed: failedNames.length,
      skipped,
      failedNames,
      ranNames,
      startTime: params.startTime,
      endTime: Date.now()
    })
  )
}

/**
 * A `scope: 'diff'` check is skipped when `--diff-only` is active, changed
 * files are known, the check declares `include` globs, and none match. A
 * check with no `include` globs declares no scoping preference and is never
 * skipped on that basis alone. `scope: 'full'` checks always run — UNLESS
 * `opts.skipFull` is set (pre-commit only), which skips every
 * `scope: 'full'` check unconditionally, independent of `include`: a
 * full-scope check's own `include` (where declared) stays exactly what it
 * was before this flag existed — pinning/documentation only, never consulted
 * here — because `skipFull` is a blanket "defer every full-scope check to
 * pre-push/CI" switch, not a per-check scoping decision.
 *
 * Independently, a `requiresOpenPr` check is skipped whenever `opts.localOnly`
 * is set, regardless of scope/diff — see `RunOptions.localOnly`. And ahead of
 * all of those, a check whose name the caller named in `opts.excludeChecks` is
 * skipped outright, regardless of scope/diff/localOnly/skipFull — see
 * `RunOptions.excludeChecks`.
 */
function shouldSkip(spec: CheckSpec, opts: RunOptions): { skip: boolean; reason?: string } {
  if (opts.excludeChecks?.includes(spec.name)) return { skip: true, reason: 'excluded-by-caller' }
  if (opts.localOnly && spec.requiresOpenPr) return { skip: true, reason: 'requires-open-pr, local-only' }
  if (opts.skipFull && spec.scope === 'full') return { skip: true, reason: 'full-scope, pre-commit' }
  if (spec.scope !== 'diff') return { skip: false }
  if (!opts.diffOnly) return { skip: false }
  if (opts.changedFiles === null) return { skip: false }
  if (!spec.include || spec.include.length === 0) return { skip: false }
  const regexes = spec.include.map(globToRegex)
  const matched = opts.changedFiles.some((f) => regexes.some((re) => re.test(f)))
  return matched ? { skip: false } : { skip: true, reason: 'no-matching-include-glob' }
}

/** Grace period between SIGTERM and SIGKILL for a timed-out check. */
const KILL_GRACE_MS = 2000

/**
 * One entry per check currently spawned (registered right after `spawn`,
 * removed right before `runOne` returns) — the SIGINT/SIGTERM handler below
 * reads this to both kill every in-flight check's whole process tree AND
 * also record it as `cancelled` before this
 * process exits, since a check killed this way never reaches one of
 * `runOne`'s own `return` statements to log itself.
 */
type ActiveCheck = {
  spec: CheckSpec
  start: number
  sink: CheckSink
  kill: (signal: NodeJS.Signals) => void
  /** Set by the signal handler right before it logs `cancelled` for this
   * entry — `runOne` reads it back to suppress its OWN normal-completion
   * log call for the same attempt (see `installSignalForwarding`). */
  cancelled: boolean
}
const activeChecks = new Map<number, ActiveCheck>()
let activeCheckSeq = 0
let signalForwardingInstalled = false

/**
 * Installed once per process (guarded, so repeated `runChecks` calls in a
 * long-lived host — or in this file's own test suite — never pile up
 * duplicate listeners). On SIGINT/SIGTERM: log every in-flight check as
 * `cancelled`, SIGTERM every active check's group, grace period, SIGKILL
 * whatever's still alive, then exit with the conventional 128+signal code —
 * mirroring the per-check escalation below at the whole-CLI level.
 */
function installSignalForwarding(): void {
  if (signalForwardingInstalled) return
  signalForwardingInstalled = true
  const forward = (signal: NodeJS.Signals, exitCode: number): void => {
    for (const entry of activeChecks.values()) {
      // A second SIGINT/SIGTERM arriving before the first one's
      // `KILL_GRACE_MS` timer fires `process.exit` (a double Ctrl+C, or a
      // supervisor sending TERM then INT/KILL) re-enters this loop while an
      // entry from the FIRST call is still in `activeChecks` — skip it
      // rather than logging the same attempt as `cancelled` twice.
      if (entry.cancelled) continue
      // Marked BEFORE the kill below: `killTree('SIGTERM')` can make the
      // child's own `proc.on('close', …)` in `runOne` resolve before this
      // process actually exits, and `runOne` would otherwise carry on to
      // its own normal-completion `logCheckNotPassed` call for the SAME
      // attempt — a real double-emission this flag exists to prevent.
      // `runOne` checks it right before every one of its own remaining log
      // calls and skips when it's already set.
      entry.cancelled = true
      logCheckNotPassed({ spec: entry.spec, outcome: 'cancelled', reason: `signal:${signal}`, sink: entry.sink })
    }
    // The process exits after the grace period below: land what was just written first.
    for (const entry of activeChecks.values()) void entry.sink.log?.flush?.().catch(() => undefined)
    for (const entry of activeChecks.values()) entry.kill('SIGTERM')
    setTimeout(() => {
      for (const entry of activeChecks.values()) entry.kill('SIGKILL')
      process.exit(exitCode)
    }, KILL_GRACE_MS)
  }
  process.on('SIGINT', () => forward('SIGINT', 130))
  process.on('SIGTERM', () => forward('SIGTERM', 143))
}

/**
 * The fixed baseline every constructed env starts from — always forwarded
 * from the caller's env when present, and never removed by a declared
 * entry (an entry may only override a baseline key's VALUE).
 */
const ENV_BASELINE_KEYS = ['PATH', 'LANG', 'HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'TMPDIR'] as const

/**
 * Builds the env object a check's child process actually receives —
 * `runOne` below passes this as `spawn()`'s `env` option, the spawn default
 * since the flip. Exported and unit-tested independently of
 * the spawn path itself.
 *
 * Expansion, never spread: the baseline keys above are forwarded from
 * `callerEnv` when set, then each declared entry in `spec.env` layers on
 * top, per its own form:
 *   - `true` / `{ optional: true }` — forward `callerEnv[key]` if set;
 *     both forms behave identically here (the difference between them is a
 *     documentation-time contract — "this check hard-needs it" vs "this
 *     check tolerates its absence" — not a construction-time one).
 *   - `{ anyOf: [...] }` — for each member, forward `callerEnv[member]`
 *     under ITS OWN name if the caller has it set — never renamed to `key`.
 *   - a literal string — set `key` to that exact string, ignoring
 *     `callerEnv` entirely (never interpolated: `"$PATH"` is four literal
 *     characters, not an expansion).
 */
export function buildCheckEnv(
  env: CheckSpec['env'],
  callerEnv: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const out: Record<string, string> = {}

  for (const key of ENV_BASELINE_KEYS) {
    const value = callerEnv[key]
    if (value !== undefined) out[key] = value
  }

  for (const [key, decl] of Object.entries(env ?? {})) {
    if (decl === true || (typeof decl === 'object' && 'optional' in decl)) {
      const value = callerEnv[key]
      if (value !== undefined) out[key] = value
    } else if (typeof decl === 'object' && 'anyOf' in decl) {
      for (const member of decl.anyOf) {
        const value = callerEnv[member]
        if (value !== undefined) out[member] = value
      }
    } else if (typeof decl === 'string') {
      out[key] = decl
    }
  }

  // A check may narrow its environment, but never relax its Engine parent's Log restriction.
  if (callerEnv[LOG_FOLDER_ONLY_ENV] === '1') out[LOG_FOLDER_ONLY_ENV] = '1'
  return out
}

/**
 * Pre-spawn required-env check, run before a check's process ever exists. A
 * `true` declaration absent from `callerEnv`, or an `anyOf` group with no
 * member set, synthesizes a `CheckError` — same shape as the
 * missing-executable error below, since both are "the check could not run
 * at all" outcomes. `{ optional: true }` and a literal string never
 * synthesize: optional-by-declaration means absence is tolerated by
 * contract, and a literal never depends on the caller's environment.
 *
 * `keys` names every offending declared key or `anyOf` group (joined with
 * `|`) alongside the synthesized errors — never a value, only the
 * declaration's own key name(s) — so the gate observation below can name
 * `unavailable_dependency`'s reason without re-deriving it from `errors[].message`.
 */
function missingEnvErrors(spec: CheckSpec, callerEnv: NodeJS.ProcessEnv): { errors: CheckError[]; keys: string[] } {
  if (!spec.env) return { errors: [], keys: [] }
  const errors: CheckError[] = []
  const keys: string[] = []
  for (const [key, decl] of Object.entries(spec.env)) {
    if (decl === true) {
      if (callerEnv[key] === undefined) {
        keys.push(key)
        errors.push({
          schema: CHECK_SCHEMA_VERSION,
          check: spec.name,
          severity: 'error',
          message: `Could not run check "${spec.name}": required environment variable \`${key}\` is not set.`,
          agent_recovery_prompt: `Set \`${key}\` in the environment before re-running \`vinaya-check ${spec.name}\`, or relax its declaration to \`{ optional: true }\` in its \`env\` registration if the check can tolerate absence.`
        })
      }
    } else if (typeof decl === 'object' && decl !== null && 'anyOf' in decl) {
      const satisfied = decl.anyOf.some((member) => callerEnv[member] !== undefined)
      if (!satisfied) {
        keys.push(decl.anyOf.join('|'))
        errors.push({
          schema: CHECK_SCHEMA_VERSION,
          check: spec.name,
          severity: 'error',
          message: `Could not run check "${spec.name}": none of its required environment variables (${decl.anyOf.join(', ')}) are set.`,
          agent_recovery_prompt: `Set one of ${decl.anyOf.join(', ')} in the environment before re-running \`vinaya-check ${spec.name}\`.`
        })
      }
    }
  }
  return { errors, keys }
}

async function runOne(
  spec: CheckSpec,
  timeoutMs: number,
  callerEnv: NodeJS.ProcessEnv,
  sink: CheckSink
): Promise<CheckOutcome> {
  const start = performance.now()

  const { errors: envErrors, keys: missingKeys } = missingEnvErrors(spec, callerEnv)
  if (envErrors.length > 0) {
    const durationMs = performance.now() - start
    logCheckNotPassed({
      spec,
      outcome: 'unavailable_dependency',
      reason: `missing_env:${missingKeys.join(',')}`,
      sink
    })
    return {
      name: spec.name,
      status: 'error',
      exitCode: null,
      errors: envErrors,
      durationMs
    }
  }

  // `env` is the constructed baseline+allowlist object (`buildCheckEnv`),
  // the spawn default since the flip — the child no longer
  // inherits the full parent environment. `detached: true` puts the child
  // in its OWN process group (pid becomes the group's pgid on POSIX) so the
  // timeout handler below can kill the whole tree, not just this direct
  // child. `VINAYA_CHECK_NAME` is stamped here, outside `buildCheckEnv`, so
  // the check's fingerprint and its declared env stay as they were: it tells
  // code inside the check (the config loader) to report on the check-error
  // channel, under this check's name, instead of in plain text.
  const proc = spawn(spec.run, spec.args ?? [], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    env: { ...buildCheckEnv(spec.env, callerEnv), VINAYA_CHECK_NAME: spec.name }
  })

  // Best-effort process-GROUP kill: negative pid targets every process in
  // the child's group, reaching a grandchild the check itself shelled out
  // to (previously survived the timeout entirely — the direct-child-only
  // `proc.kill()` never reached it). Falls back to the single-pid form if
  // the group kill throws (e.g. the group already exited, or a platform
  // where negative-pid signaling isn't supported) — never left as the ONLY
  // attempt, since a thrown group-kill must not mean "gave up."
  function killTree(signal: NodeJS.Signals): void {
    const pid = proc.pid
    if (pid === undefined) return
    try {
      process.kill(-pid, signal)
    } catch {
      try {
        proc.kill(signal)
      } catch {
        // Already gone — nothing left to signal.
      }
    }
  }

  installSignalForwarding()
  const activeKey = activeCheckSeq++
  activeChecks.set(activeKey, { spec, start, sink, kill: killTree, cancelled: false })

  /**
   * True once the child's own PID is confirmed gone — but a process GROUP
   * can outlive its own leader (a grandchild the check spawned before
   * dying). `process.kill(-pid, 0)` sends no real signal, it only probes
   * whether the group still has a live member; ESRCH means it doesn't.
   */
  function groupStillAlive(pid: number): boolean {
    try {
      process.kill(-pid, 0)
      return true
    } catch {
      return false
    }
  }

  let timedOut = false
  // Resolves once the escalation decision is actually made (grace period
  // elapsed, group-liveness probed, SIGKILL sent if still needed) — awaited
  // below before `runOne` returns, so the caller (and therefore the CLI
  // process, which exits right after `runChecks` resolves) cannot exit out
  // from under a still-pending escalation. A bare `setTimeout` with no
  // await on it was the earlier bug's other half: the direct child's own
  // 'close' let `runOne` return, and the CLI exited, before the scheduled
  // SIGKILL ever got to fire — the escalation existed but nothing waited
  // for it.
  let escalationDone: Promise<void> = Promise.resolve()
  // Lets the post-exitCode fast path (below) skip the rest of the grace
  // period once it can already SEE the whole group is dead, instead of
  // blocking every timed-out check for a full `KILL_GRACE_MS` regardless —
  // the common case (nothing traps SIGTERM, direct child and every
  // grandchild all die on the first group-wide signal).
  let cancelEscalation: (() => void) | undefined
  const timer = setTimeout(() => {
    timedOut = true
    // SIGTERM first; a check that traps/ignores it would otherwise run
    // forever past its declared timeout — escalate to SIGKILL after a
    // grace period so "the runner enforces the timeout" is actually true.
    killTree('SIGTERM')
    escalationDone = new Promise((resolve) => {
      // NOT cancelled merely because the DIRECT child's own 'close' fires
      // (a group-wide SIGTERM commonly kills the direct child fast, well
      // inside this grace period, while a grandchild that traps SIGTERM is
      // still alive) — the group-liveness probe is the actual cancellation
      // condition, applied by the caller via `cancelEscalation` once it can
      // confirm the group's really gone. Gating on "direct child closed"
      // alone (the previous shape) left a SIGTERM-trapping grandchild
      // unreaped even though its group DID receive the escalation window.
      const graceTimer = setTimeout(() => {
        const pid = proc.pid
        // Only signal if the group still has a live member. Sending
        // SIGKILL to a group that has already fully exited risks hitting
        // an OS-recycled, unrelated pgid instead — the group-liveness
        // probe is the guard against that, not a correctness guarantee
        // against every possible recycling race (POSIX gives no atomic
        // "is this still MY group" check), but it closes the window from
        // KILL_GRACE_MS down to this callback's own execution.
        if (pid !== undefined && groupStillAlive(pid)) killTree('SIGKILL')
        resolve()
      }, KILL_GRACE_MS)
      cancelEscalation = () => {
        clearTimeout(graceTimer)
        resolve()
      }
    })
  }, timeoutMs)

  let stderrText = ''
  proc.stderr.setEncoding('utf-8')
  proc.stderr.on('data', (chunk: string) => {
    stderrText += chunk
  })
  // Drain stdout so the child never blocks on a full pipe buffer; the
  // runner never prints stdout (Part 6's command owns human output).
  proc.stdout.resume()

  // Retained so the failure can be reported. Resolving `null` alone tells the
  // caller THAT the spawn failed but never why, which reads identically to a
  // check that exited non-zero in silence.
  let spawnError: Error | undefined
  let eventSettled = false
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  const exitCode = await Promise.race([
    new Promise<number | null>((resolve) => {
      // 'close', not 'exit' — it fires after the stdio pipes have drained, so
      // stderr is complete before parsing.
      proc.on('close', (code) => {
        eventSettled = true
        resolve(code)
      })
      // A spawn failure (e.g. the executable does not exist) must surface as a
      // loud `status: 'error'` outcome, never an unhandled 'error' crash.
      proc.on('error', (err: Error) => {
        eventSettled = true
        spawnError = err
        resolve(null)
      })
    }),
    // Absolute safety net, independent of `proc`'s own events: observed
    // live, a check that exits near-instantly (`process.exit(0)` before its
    // own output even matters) can have its 'close' event never delivered
    // at all — no error, no signal, the child genuinely gone (confirmed
    // `<defunct>` in the process table) but this promise waiting forever
    // regardless, since neither 'close' nor 'error' ever fires again. The
    // per-check timeout above only sets `timedOut` and signals a process
    // that, in this exact failure, is already dead — it never by itself
    // unblocks a promise with nothing left to resolve it. This second race
    // arm is the one thing that does: past the full escalation window
    // (timeout, SIGTERM, `KILL_GRACE_MS` for SIGKILL) plus a real margin,
    // resolve `null` unconditionally rather than hang the whole run on one
    // check's undelivered event. Cleared the moment the real race arm wins
    // (the overwhelmingly common case) — an uncleared timer would otherwise
    // hold the whole CLI process alive for its full duration after every
    // single healthy check.
    new Promise<number | null>((resolve) => {
      deadlineTimer = setTimeout(
        () => {
          if (!eventSettled) timedOut = true
          resolve(null)
        },
        timeoutMs + KILL_GRACE_MS * 2 + 5000
      )
    })
  ])
  if (deadlineTimer !== undefined) clearTimeout(deadlineTimer)
  clearTimeout(timer)
  if (timedOut) {
    // Fast path: the direct child's own close/error just fired — if the
    // WHOLE group is already confirmed dead, skip the rest of the grace
    // period instead of blocking this check for a full `KILL_GRACE_MS` for
    // nothing. If anything in the group is still alive (a SIGTERM-trapping
    // grandchild), leave the already-scheduled grace timer to run to its
    // full duration — `escalationDone` below then blocks on ITS resolution.
    const pid = proc.pid
    if (pid === undefined || !groupStillAlive(pid)) cancelEscalation?.()
    // Blocks until the escalation decision is actually made, not just
    // scheduled — see the comment on `escalationDone` above.
    await escalationDone
  }
  // Read BEFORE deleting — set by the SIGINT/SIGTERM handler
  // (`installSignalForwarding`) when it already logged this exact attempt as
  // `cancelled`. `runOne` reaching this point after that is expected (the
  // handler's kill can make `proc`'s own `close` resolve before the process
  // actually exits) — `maybeLog` below is what stops that race from
  // double-emitting the same check under two different outcomes.
  const wasCancelled = activeChecks.get(activeKey)?.cancelled === true
  activeChecks.delete(activeKey)
  const durationMs = performance.now() - start
  const maybeLog = (params: { outcome: GateOutcome; reason?: string }): void => {
    if (wasCancelled) return
    logCheckNotPassed({ spec, sink, ...params })
  }

  if (timedOut) {
    maybeLog({ outcome: 'timeout', reason: `timeout_ms:${timeoutMs}` })
    return { name: spec.name, status: 'timeout', exitCode: null, errors: [], durationMs }
  }

  // The executable never ran. Synthesize the finding the check itself could
  // not emit — an empty `errors: []` here would leave `--json` consumers with
  // a bare `error` status and nothing to act on.
  if (spawnError) {
    const code = (spawnError as NodeJS.ErrnoException).code
    maybeLog({ outcome: 'unavailable_dependency', reason: `spawn_failed:${code ?? 'unknown'}` })
    return {
      name: spec.name,
      status: 'error',
      exitCode: null,
      errors: [
        {
          schema: 1,
          check: spec.name,
          severity: 'error',
          message:
            code === 'ENOENT'
              ? `Could not run check "${spec.name}": executable \`${spec.run}\` was not found on PATH.`
              : `Could not run check "${spec.name}": ${spawnError.message}`,
          agent_recovery_prompt:
            code === 'ENOENT'
              ? `Install \`${spec.run}\` or correct the \`run\` field for check "${spec.name}" in vinaya.config.json, then re-run.`
              : `Inspect the \`run\` and \`args\` fields for check "${spec.name}" in vinaya.config.json, then re-run.`
        }
      ],
      durationMs
    }
  }

  const lines = stderrText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

  const errors: CheckError[] = []
  let malformed = false
  let firstUnreadable: string | null = null
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line)
      if (isCheckError(parsed)) {
        errors.push(parsed)
      } else {
        malformed = true
        firstUnreadable ??= line
      }
    } catch {
      malformed = true
      firstUnreadable ??= line
    }
  }

  // A check that emits garbage must be loud (`status: 'error'`), never a
  // silent pass — regardless of its own exit code.
  let status: CheckStatus
  if (malformed) {
    status = 'error'
  } else if (exitCode === 0) {
    status = 'pass'
  } else if (exitCode === 1) {
    status = 'fail'
  } else {
    status = 'error'
  }

  if (status === 'error') {
    maybeLog({ outcome: 'invalid_input', reason: malformed ? 'malformed_output' : `unexpected_exit_code:${exitCode}` })
  } else if (status === 'pass') {
    maybeLog({ outcome: 'pass' })
  } else {
    // `status === 'fail'` — a `pending: true` error is "has not happened
    // YET" (contract.ts), never "is wrong": every reported error pending
    // means this attempt is waiting on a step outside the diff (the
    // Principal ticking a Test Plan box, most often), not a rejection of it.
    const waiting = errors.length > 0 && errors.every((e) => e.pending === true)
    maybeLog({
      outcome: waiting ? 'wait' : 'fail',
      reason: waiting ? 'pending_principal_action' : `errors:${errors.length}`
    })
  }

  if (malformed && firstUnreadable !== null) {
    // Shown to the person at the command line only; the Log record above keeps its reason alone.
    // Control characters (escape sequences, carriage returns) are replaced so the quote cannot steer a terminal.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
    const readable = firstUnreadable.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?')
    const quoted = readable.length > 300 ? `${readable.slice(0, 297)}...` : readable
    return {
      name: spec.name,
      status,
      exitCode,
      errors: [
        {
          schema: 1,
          check: spec.name,
          severity: 'error',
          message: `Check "${spec.name}" wrote standard-error output that is not a check-contract finding; the first such line reads: ${quoted}`,
          agent_recovery_prompt: `Change check "${spec.name}" to report every finding through \`emitCheckError\` and write nothing else to standard error, then re-run.`
        }
      ],
      durationMs
    }
  }

  return { name: spec.name, status, exitCode, errors, durationMs }
}

/**
 * Runs every spec through exactly one spawn path — this IS the no-privileged-
 * API invariant. `runChecks` never branches on whether a
 * `CheckSpec` came from the built-in registry or from `vinaya.config.json`;
 * see `tests/checks/no-privileged-api.test.ts` for the mechanical proof.
 *
 * The runner enforces the per-check timeout itself (spawn, SIGTERM, escalate
 * to SIGKILL after `KILL_GRACE_MS`, both targeting the check's whole process
 * GROUP via `detached: true` + negative-pid signaling — closed live, this
 * task) — a check trusted to time itself out cannot be trusted at all, and a
 * check trusted to kill its own children on the way out cannot be trusted
 * at that either. The SIGKILL escalation is awaited (`escalationDone`), not
 * fire-and-forget: `runOne` does not return until the grace period has
 * elapsed AND a group-liveness probe (`process.kill(-pid, 0)`) has run —
 * cancelling it merely because the DIRECT child's own `'close'` fired left a
 * SIGTERM-trapping grandchild unreaped, and not awaiting it at all let the
 * CLI exit (right after `runChecks` resolves) before the scheduled SIGKILL
 * ever got to fire. `detached: true`'s other side effect — removing every
 * check from the terminal's foreground process group, so Ctrl+C no longer
 * reaches them — is closed by `installSignalForwarding`: every in-flight
 * check is registered in `activeChecks`, and a SIGINT/SIGTERM to the CLI
 * itself logs each as `cancelled` and forwards the
 * signal to all of them before the CLI exits.
 *
 * Env allowlist, live since the flip: a spawned check's
 * child process sees only the fixed baseline plus its own declared `env`
 * keys (`buildCheckEnv`), never the full parent environment. A `true` or
 * unsatisfied `anyOf` declaration missing from the caller's environment
 * synthesizes a `CheckError` and the check never spawns at all
 * (`missingEnvErrors`, above) — the contract's no-privileged-API invariant
 * extended to the check's own process environment, not just its spawn path.
 * The skip decision above (`shouldSkip`) runs before any of this: a
 * `scope: 'diff'` check skipped by `--diff-only` never reaches `runOne`, so
 * it can never fail over an env var it was never going to read.
 *
 * Every outcome this function or `runOne` reaches that is NOT a pass or a
 * skip — fail (rejected or waiting), timeout, and the two `error` flavors
 * (`unavailable_dependency`/`invalid_input`) — is recorded as one
 * `log.checks.notPassed` event (`logCheckNotPassed`) at the exact point the
 * outcome is decided, so the recorded reason always matches real local
 * context rather than being re-derived from the returned `CheckOutcome` after
 * the fact. The whole run is then recorded as one `vinaya.checks {where}`
 * span (`logChecksRan`), derived from the returned outcomes. This never
 * changes what `runChecks` returns or what `isRunFailed` reads from it, and
 * never modifies a gate decision while adding an observation — the log call
 * is strictly additional to every existing return statement, and a Log that
 * cannot be written gives a warning, never a different result.
 */
export async function runChecks(specs: CheckSpec[], opts: RunOptions): Promise<CheckOutcome[]> {
  const callerEnv = opts.callerEnv ?? process.env
  // `--skip-full` is exclusive to the generated pre-commit hook. Stamp its
  // child checks here instead of trusting Git's GIT_INDEX_FILE, which Git
  // also exports to pre-push. Conversely, remove any ambient marker from
  // every other invocation so pre-push and CI always retain committed diffs.
  const checkCallerEnv = { ...callerEnv }
  if (opts.skipFull) checkCallerEnv.VINAYA_COMMIT_HOOK = '1'
  else delete checkCallerEnv.VINAYA_COMMIT_HOOK
  // The run's records go through the process's run handle: the task run's id inside a task run, the process's own
  // run id outside one.
  const where = whereOf(opts, callerEnv)
  const sink: CheckSink = { log: opts.log ?? defaultCheckLog(), where }
  const runStart = Date.now()
  const results: CheckOutcome[] = new Array(specs.length)
  const toRun: number[] = []

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i] as CheckSpec
    const skip = shouldSkip(spec, opts)
    if (skip.skip) {
      results[i] = {
        name: spec.name,
        status: 'skipped',
        exitCode: null,
        errors: [],
        durationMs: 0,
        ...(skip.reason ? { skipReason: skip.reason } : {})
      }
      notifyComplete(opts.onCheckComplete, results[i] as CheckOutcome)
    } else {
      toRun.push(i)
    }
  }

  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < toRun.length) {
      const idx = toRun[cursor] as number
      cursor += 1
      const spec = specs[idx] as CheckSpec
      results[idx] = await runOne(spec, spec.timeoutMs ?? opts.defaultTimeoutMs, checkCallerEnv, sink)
      notifyComplete(opts.onCheckComplete, results[idx] as CheckOutcome)
    }
  }

  const workerCount = Math.max(1, Math.min(opts.parallel, toRun.length))
  await Promise.all(Array.from({ length: workerCount }, worker))

  logChecksRan({ results, where, startTime: runStart, sink })
  // A process that exits right after the run still finds the records in its local copy.
  await sink.log?.flush?.().catch(() => undefined)
  return results
}
