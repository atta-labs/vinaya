/**
 * Live progress of the pushes, test runs and CI wait a version-2 run waits on: the one module that defines the
 * progress record, the reserved progress directory under the task's run directory, the closed-block rule for Bun's
 * test output, the runner-group lines that limit a native run's count to its scheduled files, and the moment behind
 * every progress line the driver log receives. A moment is what the run's Log records too, and its words come from the
 * Log's own narration, so a line and its record always say the same.
 *
 * Progress is narration, never authority. Nothing reads a record as evidence that a check, a test or a push passed:
 * no grant, skip, success, Evidence entry or test-run receipt is derived from it. Every writer is best-effort and
 * every failure discards progress without touching the check, push or decision it narrates.
 *
 * **Writers** — the check command (one `check` record per finished check), the pre-push hook's helper (`lint` and
 * `typecheck` records, and a byte copy of the hook's own test-output capture with its start and end records), and the
 * driver's explicit-command run (one `command` record per command, and a copy of a Bun test command's output). Each
 * writer resolves the task's run directory itself: the driver marks the worktree for one push with the task it runs
 * and its own process identity (`PROGRESS_MARKER`, under the worktree's git directory), and a writer accepts that
 * mark only while that driver is alive, then resolves the runtime directory the way every run file does and accepts
 * only `<runtimeDir>/engine-runs/<task>/progress` with no symlinked component. No path is ever read from the
 * environment or from the marker.
 *
 * **Reader** — the progress observer (`push-progress-observer.ts`), a separate process the driver starts before each
 * push, round of tests or explicit-command run, which tails the directory into the driver log and the run's Log.
 */
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { plainText, pushProgressWords } from '@attalabs/vinaya-log-sdk/narration'
import type { ChangePushProgress } from '@attalabs/vinaya-log-sdk/writer'
import { gitPath } from './pre-push-failed-tests.js'
import {
  identityOf,
  type ProcessIdentity,
  registerProcess,
  stopRegistered
} from '@harness/kernel/conformance/unit/process-registry.js'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths.js'

/** The reserved progress directory's name under the task's run directory. */
export const PROGRESS_DIRNAME = 'progress'

/** The Engine run directories' parent under the runtime directory (`engineRunDirectory`'s own segment). */
export const ENGINE_RUNS_DIRNAME = 'engine-runs'

/** The driver's mark for one push or explicit-command run, under the worktree's git directory. */
export const PROGRESS_MARKER = 'vinaya/push-progress'

/** How long a mark stays valid: longer than the ready push's default deadline. */
export const PROGRESS_MARKER_TTL_MS = 60 * 60 * 1000

/** How often a test run or the CI wait writes its summary line. */
export const PROGRESS_SUMMARY_INTERVAL_MS = 60_000

/** One record, one line of a writer's `.ndjson` file. */
export type ProgressRecord =
  | { v: 1; kind: 'check'; name: string; outcome: CheckProgressOutcome; ms: number }
  | {
      v: 1
      kind: 'tests-start'
      stream: string
      total: number | null
      label: string
      at?: number
      selected?: string[]
      source?: 'capture'
    }
  | { v: 1; kind: 'tests-end'; stream: string; at?: number; result?: 'passed' | 'failed' }
  | { v: 1; kind: 'tests-group'; stream: string; executed: string[]; failed: string[] }
  | { v: 1; kind: 'commands-start'; count: number }
  | { v: 1; kind: 'command'; command: string; outcome: CommandProgressOutcome; ms: number }

export type CheckProgressOutcome = 'pass' | 'fail' | 'skip' | 'error' | 'timeout'
export type CommandProgressOutcome = 'pass' | 'fail' | 'timeout' | 'reused'

/** The driver's mark: which task the push belongs to, and which live driver asked. */
export type ProgressMarker = { version: 1; task: number; driver: ProcessIdentity; expiresAt: string }

export const progressMarkerText = (marker: Omit<ProgressMarker, 'version'>): string =>
  `${JSON.stringify({ version: 1, ...marker })}\n`

/** A mark of the right shape, or null. */
export function parseProgressMarker(text: string | null): ProgressMarker | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as Partial<ProgressMarker>
    if (value.version !== 1 || !Number.isInteger(value.task) || (value.task as number) <= 0) return null
    const driver = value.driver
    if (!driver || !Number.isInteger(driver.pid) || driver.pid <= 0 || typeof driver.startTime !== 'string') return null
    if (typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt))) return null
    return value as ProgressMarker
  } catch {
    return null
  }
}

/** The reserved progress directory of `task`'s run under `runtimeDir`. */
export function progressDirFor(runtimeDir: string, task: number): string {
  return join(runtimeDir, ENGINE_RUNS_DIRNAME, String(task), PROGRESS_DIRNAME)
}

/** True when `path` exists as a real directory owned by this user, never through a symbolic link. */
function isPlainOwnDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false
    return typeof process.getuid !== 'function' || stat.uid === process.getuid()
  } catch {
    return false
  }
}

/**
 * The reserved progress directory for `task` under `runtimeDir`, or null. The runtime directory is canonicalized
 * (the writer resolved it itself); every component beneath it — the Engine runs folder, the task's run directory and
 * the progress directory — must be a real directory, so a symlinked parent is refused exactly like a symlinked leaf.
 */
export function containedProgressDir(runtimeDir: string, task: number): string | null {
  if (!Number.isInteger(task) || task <= 0) return null
  let root: string
  try {
    root = realpathSync(runtimeDir)
  } catch {
    return null
  }
  const runs = join(root, ENGINE_RUNS_DIRNAME)
  const run = join(runs, String(task))
  const dir = join(run, PROGRESS_DIRNAME)
  return [runs, run, dir].every(isPlainOwnDirectory) ? dir : null
}

export type ResolveProgressDeps = {
  /** The driver's mark under the worktree's git directory. */
  readMarker: () => string | null
  /** The runtime directory, resolved the way every run file resolves it. */
  runtimeDir: () => string
  isDriverAlive: (driver: ProcessIdentity) => boolean
  now: () => number
}

/** The progress directory a writer may write into, or null: no live driver's mark, or no contained directory. */
export function resolveProgressDir(deps: ResolveProgressDeps): string | null {
  try {
    const marker = parseProgressMarker(deps.readMarker())
    if (marker === null) return null
    if (Date.parse(marker.expiresAt) <= deps.now()) return null
    if (!deps.isDriverAlive(marker.driver)) return null
    return containedProgressDir(deps.runtimeDir(), marker.task)
  } catch {
    return null
  }
}

/** The live resolution for a writer running in `cwd` (the hook's worktree). */
export function resolveProgressDirLive(cwd: string): string | null {
  try {
    const markerPath = gitPath(cwd, PROGRESS_MARKER)
    // A push with no driver behind it stops here: it resolves nothing else.
    if (!markerPath || !existsSync(markerPath)) return null
    return resolveProgressDir({
      readMarker: () => readFileSync(markerPath, 'utf8'),
      runtimeDir: () => runtimeDirForThisRepo(),
      isDriverAlive: (driver) => identityOf(driver.pid)?.startTime === driver.startTime,
      now: () => Date.now()
    })
  } catch {
    return null
  }
}

/** Opens `name` in `dir` for appending without following a link; null when it cannot. */
function openForAppend(dir: string, name: string): number | null {
  if (name.includes('/') || name.startsWith('.')) return null
  try {
    const fd = openSync(
      join(dir, name),
      fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW,
      0o600
    )
    if (!fstatSync(fd).isFile()) {
      closeSync(fd)
      return null
    }
    return fd
  } catch {
    return null
  }
}

/** Appends raw bytes to `name` in `dir`. Never throws; false when nothing was written. */
export function appendProgressBytes(dir: string, name: string, bytes: Uint8Array | string): boolean {
  const fd = openForAppend(dir, name)
  if (fd === null) return false
  try {
    writeSync(fd, typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes)
    return true
  } catch {
    return false
  } finally {
    closeSync(fd)
  }
}

/** Appends one record to `name` (an `.ndjson` file) in `dir`. Never throws. */
export function appendProgressRecord(dir: string, name: string, record: ProgressRecord): boolean {
  const timed =
    record.kind === 'tests-start' || record.kind === 'tests-end' ? { ...record, at: record.at ?? Date.now() } : record
  return appendProgressBytes(dir, name, `${JSON.stringify(timed)}\n`)
}

/** How long the hook's final drain of its test-output capture may take before it stops copying. */
export const FINAL_DRAIN_BOUND_MS = 5000

/** A progress copy's stream name: a plain lowercase word, never a path. */
export const isProgressStreamName = (stream: string): boolean => /^[a-z0-9][a-z0-9-]{0,63}$/.test(stream)

/**
 * Appends the capture's bytes, from the progress copy's current size (the copy is a byte-for-byte prefix of the
 * capture, so its size is the offset) up to the capture's size now, in chunks, until `deadline`. The capture is only
 * read. Returns false once the capture or the copy cannot be read or written.
 */
export function copyCaptureTail(input: {
  capture: string
  dir: string
  stream: string
  deadline: number
  now?: () => number
}): boolean {
  if (!isProgressStreamName(input.stream)) return false
  const now = input.now ?? (() => Date.now())
  let fd: number
  try {
    fd = openSync(input.capture, 'r')
  } catch {
    return false
  }
  try {
    const end = fstatSync(fd).size
    let offset = 0
    try {
      offset = statSync(join(input.dir, `${input.stream}.out`)).size
    } catch {
      offset = 0
    }
    const chunk = Buffer.alloc(64 * 1024)
    while (offset < end && now() < input.deadline) {
      const read = readSync(fd, chunk, 0, Math.min(chunk.length, end - offset), offset)
      if (read <= 0) break
      if (!appendProgressBytes(input.dir, `${input.stream}.out`, chunk.subarray(0, read))) return false
      offset += read
    }
    return true
  } catch {
    return false
  } finally {
    closeSync(fd)
  }
}

/** The record of one finished check, from the runner's outcome. */
export function checkProgressRecord(outcome: { name: string; status: string; durationMs?: number }): ProgressRecord {
  const mapped: CheckProgressOutcome =
    outcome.status === 'pass'
      ? 'pass'
      : outcome.status === 'skipped'
        ? 'skip'
        : outcome.status === 'timeout'
          ? 'timeout'
          : outcome.status === 'error'
            ? 'error'
            : 'fail'
  return { v: 1, kind: 'check', name: outcome.name, outcome: mapped, ms: Math.round(outcome.durationMs ?? 0) }
}

/**
 * The check command's progress writer: for a hook's run (`host` is `hook`) behind a live driver, a function that
 * records each finished check into the reserved directory; null otherwise. Call it before any check starts — the
 * resolution spawns `git` and `ps`.
 */
export function checkProgressWriter(
  host: string | undefined,
  cwd: string
): ((outcome: { name: string; status: string; durationMs?: number }) => void) | null {
  if (host !== 'hook') return null
  const dir = resolveProgressDirLive(cwd)
  if (dir === null) return null
  const file = `checks-${process.pid}.ndjson`
  return (outcome) => {
    appendProgressRecord(dir, file, checkProgressRecord(outcome))
  }
}

/** A record of the right shape, or null. */
export function parseProgressRecord(line: string): ProgressRecord | null {
  try {
    const value = JSON.parse(line) as Partial<ProgressRecord> & Record<string, unknown>
    if (value.v !== 1) return null
    switch (value.kind) {
      case 'check':
        return typeof value.name === 'string' && typeof value.outcome === 'string' && typeof value.ms === 'number'
          ? (value as ProgressRecord)
          : null
      case 'tests-start':
        return typeof value.stream === 'string' && (value.total === null || typeof value.total === 'number')
          ? (value as ProgressRecord)
          : null
      case 'tests-end':
        return typeof value.stream === 'string' ? (value as ProgressRecord) : null
      case 'tests-group':
        return typeof value.stream === 'string' && isStrings(value.executed) && isStrings(value.failed)
          ? (value as ProgressRecord)
          : null
      case 'commands-start':
        return typeof value.count === 'number' ? (value as ProgressRecord) : null
      case 'command':
        return typeof value.command === 'string' && typeof value.outcome === 'string' && typeof value.ms === 'number'
          ? (value as ProgressRecord)
          : null
      default:
        return null
    }
  } catch {
    return null
  }
}

/**
 * The driver's side, before one push or explicit-command run: the progress directory exists empty under the run
 * directory, and the worktree carries the mark naming the task and this driver. Returns the directory, or null when
 * either could not be set up (progress is then off for this push; nothing else changes).
 */
export function beginProgress(input: {
  runDir: string
  task: number
  worktreePath: string
  now?: () => number
}): string | null {
  try {
    const driver = identityOf(process.pid)
    if (driver === null) return null
    mkdirSync(input.runDir, { recursive: true, mode: 0o700 })
    const dir = join(input.runDir, PROGRESS_DIRNAME)
    if (existsSync(dir) || lstatExists(dir)) {
      if (!isPlainOwnDirectory(dir)) return null
      for (const entry of readdirSync(dir)) rmSync(join(dir, entry), { force: true, recursive: true })
    } else {
      mkdirSync(dir, { mode: 0o700 })
    }
    const markerPath = gitPath(input.worktreePath, PROGRESS_MARKER)
    if (!markerPath) return null
    mkdirSync(dirname(markerPath), { recursive: true })
    const now = input.now ?? (() => Date.now())
    writeFileSync(
      markerPath,
      progressMarkerText({
        task: input.task,
        driver,
        expiresAt: new Date(now() + PROGRESS_MARKER_TTL_MS).toISOString()
      }),
      { mode: 0o600 }
    )
    return dir
  } catch {
    return null
  }
}

/** Removes the worktree's mark. Never throws. */
export function endProgress(worktreePath: string): void {
  try {
    const markerPath = gitPath(worktreePath, PROGRESS_MARKER)
    if (markerPath) rmSync(markerPath, { force: true })
  } catch {
    // Progress cleanup never changes the push it narrates.
  }
}

function lstatExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Bun output: the closed-block rule
// ---------------------------------------------------------------------------

/** A test file's header line in Bun's output: `<path>.test.<ext>:`. */
const FILE_HEADER = /^(\S.*\.test\.[a-zA-Z]+):$/

/** A line of the batch's closing summary: ` 3 pass`, ` 1 fail`, `Ran 4 tests across 2 files.`. */
const SUMMARY_LINE =
  /^(?:\s*\d+ (?:pass|fail|skip|todo|snapshots?|expect\(\) calls?)\b|Ran \d+ tests? across \d+ files?\.)/

/** The head of Bun's end-of-run failure recap, the same line `pre-push-failed-tests.ts` resets on. */
const FAILURE_RECAP = /^\s*\d+ tests? failed:/

/** A test's result line, with its duration in brackets when Bun printed one. */
const RESULT_LINE = /^\((pass|fail|skip|todo)\) (.*?)(?: \[(\d+(?:\.\d+)?)(ms|s)\])?$/

/** The name Bun prints for a failure that has no test name, such as a hook that throws. */
const UNNAMED_FAILURE = '(unnamed)'

/** The line Bun opens an error's message on; its stack and the failure line follow it. */
const ERROR_LINE = /^error:\s*\S/

/** The longest error text a progress line carries; a longer one is cut and ends with `…`. */
const ERROR_TEXT_MAX_CHARS = 200

/** `line` as the error text a failure with no name is reported by, or null when it is not an error line. */
function errorText(line: string): string | null {
  if (!ERROR_LINE.test(line)) return null
  const chars = Array.from(line.trimEnd())
  return chars.length > ERROR_TEXT_MAX_CHARS ? `${chars.slice(0, ERROR_TEXT_MAX_CHARS - 1).join('')}…` : chars.join('')
}

/** What a failure is reported by: its name, or the error above it when the name is Bun's placeholder. */
const failureName = (name: string, error: string | null): string =>
  name === UNNAMED_FAILURE && error !== null ? error : name

/** One test file whose block closed, or the open file the stream ended in. */
export type FileProgress =
  | { file: string; outcome: 'pass' | 'fail'; firstFailure: string | null; ms: number }
  | { file: string; outcome: 'interrupted' }

/**
 * Incremental parser of Bun's test output. A file header opens a file's block; the block closes — and only then is
 * the file complete — when the next file header or the batch's summary line arrives. A header followed by a
 * long-running test is therefore not complete, and the end of the stream with a block still open is an interrupted
 * file whose outcome is unknown.
 */
export class BunProgressParser {
  private buffered = ''
  private open: { file: string; failures: string[]; ms: number; unhandled: boolean; error: string | null } | null = null
  private inRecap = false

  /**
   * When set, a header opens a block only when this names it — the scheduled file it names, as the block's file — and
   * any other header-shaped line (one a test prints from an inner fixture run) is skipped: it neither opens nor
   * closes a block.
   */
  accept: ((header: string) => string | null) | null = null

  /** Feeds a chunk; returns every file whose block it closed. */
  feed(chunk: string): FileProgress[] {
    this.buffered += chunk
    const lines = this.buffered.split('\n')
    this.buffered = lines.pop() ?? ''
    const closed: FileProgress[] = []
    for (const raw of lines) this.line(raw.replace(/\r$/, ''), closed)
    return closed
  }

  /** The stream ended: a partial last line is read, and a block still open is interrupted. */
  end(): FileProgress[] {
    const closed: FileProgress[] = []
    if (this.buffered !== '') this.line(this.buffered, closed)
    this.buffered = ''
    if (this.open) closed.push({ file: this.open.file, outcome: 'interrupted' })
    this.open = null
    return closed
  }

  /** Reads one whole line; returns every file whose block it closed. */
  readLine(line: string): FileProgress[] {
    const closed: FileProgress[] = []
    this.line(line, closed)
    return closed
  }

  /** The runner of the open block exited: the block closes as complete. */
  closeOpen(): FileProgress[] {
    const closed: FileProgress[] = []
    this.close(closed)
    this.inRecap = false
    return closed
  }

  private line(line: string, closed: FileProgress[]): void {
    const header = FILE_HEADER.exec(line)
    const file = header?.[1] ? (this.accept ? this.accept(header[1]) : header[1]) : null
    if (file) {
      this.close(closed)
      this.inRecap = false
      this.open = { file, failures: [], ms: 0, unhandled: false, error: null }
      return
    }
    if (header?.[1]) {
      if (this.open) this.open.error = null
      return
    }
    // The end-of-run recap (`N tests failed:` then every failing test again) belongs to no file: it closes the open
    // block, and its repeated lines are never counted against the last file.
    if (FAILURE_RECAP.test(line)) {
      this.close(closed)
      this.inRecap = true
      return
    }
    if (SUMMARY_LINE.test(line)) {
      this.close(closed)
      this.inRecap = false
      return
    }
    if (!this.open || this.inRecap) return
    const result = RESULT_LINE.exec(line)
    if (result) {
      if (result[1] === 'fail') this.open.failures.push(failureName(result[2] ?? '', this.open.error))
      this.open.error = null
      if (result[3]) this.open.ms += Number(result[3]) * (result[4] === 's' ? 1000 : 1)
      return
    }
    if (/^# Unhandled error between tests/.test(line)) this.open.unhandled = true
    this.open.error = errorText(line) ?? this.open.error
  }

  private close(closed: FileProgress[]): void {
    if (!this.open) return
    const failed = this.open.failures.length > 0 || this.open.unhandled
    closed.push({
      file: this.open.file,
      outcome: failed ? 'fail' : 'pass',
      firstFailure: this.open.failures[0] ?? (this.open.unhandled ? 'an unhandled error between tests' : null),
      ms: Math.round(this.open.ms)
    })
    this.open = null
  }
}

/**
 * What a test run has done so far: the 60-second line's inputs. A file of a runner group counts once, by name, and
 * when the group ends its count becomes exactly what the group's report says executed and failed; a file outside any
 * group (an explicit command's output, a stream with no group lines) simply counts.
 */
export class TestRunTally {
  private loose = 0
  private looseFailed = 0
  private readonly groups = new Map<string, { done: Set<string>; failed: Set<string> }>()
  private msSum = 0
  private timed = 0
  constructor(public total: number | null) {}

  /** Adds a closed file; false when it was not counted (interrupted, or a file its group already counted). */
  add(file: FileProgress, group: string | null = null): boolean {
    if (file.outcome === 'interrupted') return false
    if (group !== null) {
      const counted = this.group(group)
      if (counted.done.has(file.file)) return false
      counted.done.add(file.file)
      if (file.outcome === 'fail') counted.failed.add(file.file)
    } else {
      this.loose += 1
      if (file.outcome === 'fail') this.looseFailed += 1
    }
    this.msSum += file.ms
    this.timed += 1
    return true
  }

  /** A group ended: its count is its report's executed and failing files, whatever its output showed. */
  reconcile(group: string, executed: readonly string[], failed: readonly string[]): void {
    this.groups.set(group, { done: new Set(executed), failed: new Set(failed.filter((f) => executed.includes(f))) })
  }

  get done(): number {
    let done = this.loose
    for (const counted of this.groups.values()) done += counted.done.size
    return done
  }

  get failed(): number {
    let failed = this.looseFailed
    for (const counted of this.groups.values()) failed += counted.failed.size
    return failed
  }

  get averageMs(): number | null {
    return this.timed === 0 ? null : this.msSum / this.timed
  }

  private group(group: string): { done: Set<string>; failed: Set<string> } {
    let counted = this.groups.get(group)
    if (!counted) {
      counted = { done: new Set(), failed: new Set() }
      this.groups.set(group, counted)
    }
    return counted
  }
}

// ---------------------------------------------------------------------------
// Runner groups: the lines the native group runner prints around each group
// ---------------------------------------------------------------------------

/** The prefix of the line the native group runner prints, when its caller asks, as a runner group starts. */
export const TEST_GROUP_START = 'vinaya-test-group-start '

/** The prefix of the line it prints once that group's report is read. */
export const TEST_GROUP_END = 'vinaya-test-group-end '

/** A group's start: its runner, its working directory and the repository-relative files it was scheduled to run. */
export type TestGroupStart = { group: string; runner: 'bun' | 'vitest'; cwd: string; tests: string[] }

/** A group's end: the scheduled files its report lists as executed, and those it names failing. */
export type TestGroupEnd = { group: string; executed: string[]; failed: string[] }

export const testGroupStartLine = (start: TestGroupStart): string => `${TEST_GROUP_START}${JSON.stringify(start)}`
export const testGroupEndLine = (end: TestGroupEnd): string => `${TEST_GROUP_END}${JSON.stringify(end)}`

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/** A group line of the right shape, or null. */
export function parseTestGroupLine(
  line: string
): { kind: 'start'; start: TestGroupStart } | { kind: 'end'; end: TestGroupEnd } | null {
  const start = line.startsWith(TEST_GROUP_START)
  if (!start && !line.startsWith(TEST_GROUP_END)) return null
  try {
    const value = JSON.parse(line.slice((start ? TEST_GROUP_START : TEST_GROUP_END).length)) as Record<string, unknown>
    if (typeof value.group !== 'string') return null
    if (start) {
      if ((value.runner !== 'bun' && value.runner !== 'vitest') || typeof value.cwd !== 'string') return null
      return isStrings(value.tests) ? { kind: 'start', start: value as TestGroupStart } : null
    }
    return isStrings(value.executed) && isStrings(value.failed) ? { kind: 'end', end: value as TestGroupEnd } : null
  } catch {
    return null
  }
}

/**
 * The scheduled file of `start` a runner's output line names, as its repository-relative identity, or null: the
 * name as the runner prints it (relative to the group's folder, with or without `./`), the identity itself, or an
 * absolute path ending in it. A name that matches no scheduled file — a header an inner fixture run prints — is null.
 */
export function scheduledFileNamed(start: TestGroupStart, written: string): string | null {
  const slashed = written.replace(/\\/g, '/').replace(/^\.\//, '')
  for (const id of start.tests) {
    const relative = start.cwd === '.' ? id : id.startsWith(`${start.cwd}/`) ? id.slice(start.cwd.length + 1) : null
    if (slashed === id || slashed === relative) return id
    if (slashed.startsWith('/') && slashed.endsWith(`/${id}`)) return id
  }
  return null
}

/** A Vitest default-reporter file line: ` ✓ src/a.test.ts (3 tests) 12ms`, ` ❯ src/b.test.ts (2 tests | 1 failed)`. */
const VITEST_FILE_LINE = /^\s*([✓×❯✗])\s+(?:\|[^|]*\|\s+)?(\S+\.(?:test|spec)\.[a-zA-Z]+)(?=\s|$)(.*)$/

/** One event of a test run's output: a file closed, or a runner group's report reconciled its files. */
export type TestOutputEvent =
  | { kind: 'file'; file: FileProgress; group: string | null }
  | { kind: 'group-end'; end: TestGroupEnd }

/**
 * Incremental parser of a test run's whole output. Without group lines it is the closed-block rule of
 * {@link BunProgressParser}. Once the native group runner prints a group's start, only that group's scheduled files
 * count: a Bun header opens a block only for a scheduled file, and a Vitest file line is a finished file only for
 * one; every other header-shaped line is skipped, and a header outside every group is skipped too. A group's end
 * closes its last block and hands on its report's files.
 */
export class TestOutputParser {
  private readonly bun = new BunProgressParser()
  private buffered = ''
  private group: TestGroupStart | null = null
  private grouped = false

  feed(chunk: string): TestOutputEvent[] {
    this.buffered += chunk
    const lines = this.buffered.split('\n')
    this.buffered = lines.pop() ?? ''
    const events: TestOutputEvent[] = []
    for (const raw of lines) this.line(raw.replace(/\r$/, ''), events)
    return events
  }

  end(): TestOutputEvent[] {
    const events: TestOutputEvent[] = []
    if (this.buffered !== '') this.line(this.buffered, events)
    this.buffered = ''
    for (const file of this.bun.end()) events.push(this.fileEvent(file))
    return events
  }

  private fileEvent(file: FileProgress): TestOutputEvent {
    return { kind: 'file', file, group: this.group?.group ?? null }
  }

  private line(line: string, events: TestOutputEvent[]): void {
    const marker = parseTestGroupLine(line)
    if (marker?.kind === 'start') {
      for (const file of this.bun.closeOpen()) events.push(this.fileEvent(file))
      this.group = marker.start
      this.grouped = true
      const start = marker.start
      this.bun.accept = start.runner === 'bun' ? (header) => scheduledFileNamed(start, header) : () => null
      return
    }
    if (marker?.kind === 'end') {
      for (const file of this.bun.closeOpen()) events.push(this.fileEvent(file))
      events.push({ kind: 'group-end', end: marker.end })
      this.group = null
      this.bun.accept = () => null
      return
    }
    if (this.group?.runner === 'vitest') {
      const vitest = VITEST_FILE_LINE.exec(line)
      const file = vitest?.[2] ? scheduledFileNamed(this.group, vitest[2]) : null
      if (vitest && file) {
        const ms = /(\d+(?:\.\d+)?)\s*ms\s*$/.exec(vitest[3] ?? '')
        const failed = vitest[1] !== '✓'
        events.push(
          this.fileEvent({
            file,
            outcome: failed ? 'fail' : 'pass',
            firstFailure: null,
            ms: ms ? Math.round(Number(ms[1])) : 0
          })
        )
      }
      return
    }
    if (this.grouped && this.group === null) return
    for (const file of this.bun.readLine(line)) events.push(this.fileEvent(file))
  }
}

// ---------------------------------------------------------------------------
// Moments: what each progress line the driver log receives says, as the Log records it
// ---------------------------------------------------------------------------

export { plainText }

/** One moment of a test run, a check, an explicit command or a CI wait. */
export type ProgressMoment = ChangePushProgress

/**
 * The driver-log line of a moment, or `null` for one only the Log holds (a test run's start and end, a failing file no
 * line named). Its words are the narration a reader of the record sees.
 */
export function progressLine(moment: ProgressMoment): string | null {
  return pushProgressWords(moment)
}

const CHECK_RESULT: Record<CheckProgressOutcome, string> = {
  pass: 'passed',
  fail: 'failed',
  skip: 'skipped',
  error: 'error',
  timeout: 'timeout'
}

/**
 * The fixed forms every progress line starts with. A reader that must tell these lines from the driver's other
 * runner lines selects by this list, so a new form is added here and nowhere else.
 */
export const PROGRESS_LINE_PREFIXES: readonly string[] = [
  'push progress: ',
  'test progress: ',
  'ready push: ',
  'command progress: ',
  'CI progress: '
]

/** Whether a line's words are one of the progress lines. */
export function isProgressLine(text: string): boolean {
  return PROGRESS_LINE_PREFIXES.some((prefix) => text.startsWith(prefix))
}

/** One local check finished. */
export function checkMoment(name: string, outcome: CheckProgressOutcome, ms: number): ProgressMoment {
  return { moment: 'check_done', check: name, result: CHECK_RESULT[outcome] ?? outcome, ms: Math.round(ms) }
}

/** The files a test run has done, of its total when known. */
export type FileCount = { done: number; total: number | null }

const countOf = (at: FileCount): Pick<ProgressMoment, 'done' | 'total'> => ({
  done: at.done,
  ...(at.total === null ? {} : { total: at.total })
})

/** One test file closed (or the stream ended inside it). */
export function testFileMoment(file: FileProgress, at: FileCount | null): ProgressMoment {
  const position = at === null ? {} : countOf(at)
  if (file.outcome === 'interrupted')
    return { moment: 'file_done', file: file.file, result: 'interrupted', ...position }
  return {
    moment: 'file_done',
    file: file.file,
    result: file.outcome === 'pass' ? 'passed' : 'failed',
    ms: Math.round(file.ms),
    ...(file.outcome === 'fail' && file.firstFailure ? { firstFailure: file.firstFailure } : {}),
    ...position
  }
}

/**
 * The 60-second moment of a test run: files done (of the total when known), failures so far, the average per file and,
 * only with a known total, the estimated time left for the files left.
 */
export function testSummaryMoment(tally: TestRunTally, testRun: TestRunKind): ProgressMoment {
  const average = tally.averageMs
  return {
    moment: 'progress',
    testRun,
    ...countOf(tally),
    failed: tally.failed,
    ...(average === null ? {} : { averageMs: Math.round(average) }),
    ...(average === null || tally.total === null
      ? {}
      : { leftMs: Math.round(average * Math.max(0, tally.total - tally.done)) })
  }
}

/** The explicit-command run starts. */
export function commandsStartMoment(count: number): ProgressMoment {
  return { moment: 'commands_started', commands: count }
}

const COMMAND_RESULT: Record<CommandProgressOutcome, string> = {
  pass: 'passed',
  fail: 'failed',
  timeout: 'timeout',
  reused: 'reused'
}

/** One explicit command finished. */
export function commandMoment(command: string, outcome: CommandProgressOutcome, ms: number): ProgressMoment {
  return { moment: 'command_done', command, result: COMMAND_RESULT[outcome] ?? outcome, ms: Math.round(ms) }
}

/**
 * One CI job completed. A job that completed with a conclusion that is neither a success nor a failure (`skipped`,
 * `neutral`) has that conclusion as its result, so it never reads as a pass.
 */
export function ciJobMoment(job: {
  name: string
  ok: boolean
  ms: number | null
  /** The job's conclusion, when known. Absent or `success` reads as a pass. */
  conclusion?: string | null
  firstFailure?: { file: string | null; test: string } | null
}): ProgressMoment {
  const other = job.ok && job.conclusion && job.conclusion !== 'success' ? job.conclusion : null
  const failure = job.ok ? null : job.firstFailure
  return {
    moment: 'ci_job_done',
    job: job.name,
    result: other ?? (job.ok ? 'passed' : 'failed'),
    ...(job.ms === null ? {} : { ms: Math.round(job.ms) }),
    ...(failure ? { firstFailure: failure.test, ...(failure.file ? { file: failure.file } : {}) } : {})
  }
}

/** A state the strict CI read reached. */
export function ciStateMoment(
  state:
    | { kind: 'draft-wait'; check: string; pr: number }
    | { kind: 'queued-without-runner'; job: string; minutes: number }
    | { kind: 'first-red'; job: string }
    | { kind: 'infrastructure-pause'; detail: string }
    | { kind: 'poll-budget'; detail: string }
    | { kind: 'execution-ceiling'; detail: string }
): ProgressMoment {
  const reached = { moment: 'ci_state', ciState: state.kind } as const
  switch (state.kind) {
    case 'draft-wait':
      return { ...reached, job: state.check, change: String(state.pr) }
    case 'queued-without-runner':
      return { ...reached, job: state.job, queuedMinutes: state.minutes }
    case 'first-red':
      return { ...reached, job: state.job }
    default:
      return { ...reached, detail: state.detail }
  }
}

/** How many running jobs the CI wait's 60-second moment names before it only counts them. */
const NAMED_RUNNING_JOBS = 3

/**
 * The CI wait's 60-second moment. It names up to three of the jobs still running and counts them all; while the head
 * has no run yet (`noRun`) it says so in place of the job counts.
 */
export function ciSummaryMoment(input: {
  done: number
  total: number
  failed: number
  elapsedMs: number
  running?: readonly string[]
  noRun?: boolean
}): ProgressMoment {
  const elapsed = { moment: 'ci_progress', ms: Math.round(input.elapsedMs) } as const
  if (input.noRun) return { ...elapsed, ciState: 'no-run' }
  const running = input.running ?? []
  return {
    ...elapsed,
    done: input.done,
    total: input.total,
    failed: input.failed,
    ...(running.length === 0 ? {} : { running: running.slice(0, NAMED_RUNNING_JOBS), runningCount: running.length })
  }
}

/**
 * The first failing test in a Bun output excerpt (`<file>.test.<ext>:` … `(fail) <name>`), or null. A failure with no
 * name is reported by the last error line since the previous file header or result line, as a live run reports it.
 */
export function firstFailingTest(excerpt: string): { file: string | null; test: string } | null {
  let file: string | null = null
  let error: string | null = null
  for (const line of excerpt.split('\n')) {
    const unstamped = line.replace(/^\S+T\d\d:\d\d:\d\d(?:\.\d+)?Z /, '')
    const stripped = unstamped.trim()
    const header = FILE_HEADER.exec(stripped)
    if (header?.[1]) {
      file = header[1]
      error = null
      continue
    }
    const fail = /^\(fail\) (.*?)(?: \[\d+(?:\.\d+)?m?s\])?$/.exec(stripped)
    if (fail?.[1]) return { file, test: failureName(fail[1], error) }
    // The untrimmed line: only an error at the start of its line counts, as in a live run.
    error = RESULT_LINE.test(stripped) ? null : (errorText(unstamped) ?? error)
  }
  return null
}

/** True for a command that runs Bun's test runner: its output is read per file under the closed-block rule. */
export const isBunTestCommand = (command: string): boolean => /(?:^|[\s;&|(])bun\s+test(?:\s|$)/.test(command)

// ---------------------------------------------------------------------------
// The observer process: started and stopped by the driver
// ---------------------------------------------------------------------------

/** How long the observer may take to start and be registered before progress is given up for the push. */
export const OBSERVER_STARTUP_BOUND_MS = 5000

/** How long the observer gets between TERM (its final drain) and KILL. */
export const OBSERVER_SHUTDOWN_GRACE_MS = 2000

/** The longest the whole stop may take, KILL included; past it the driver goes on without waiting. */
export const OBSERVER_SHUTDOWN_BOUND_MS = 6000

export type ProgressObserverHandle = { stop: () => Promise<void> }

const NO_OBSERVER: ProgressObserverHandle = { stop: async () => {} }

function withinBound<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const bound = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms)
  })
  return Promise.race([work, bound]).finally(() => clearTimeout(timer))
}

/**
 * Starts the progress observer for one push or explicit-command run: a separate process, in its own process group,
 * registered under a registry token of its own (never the ready gate's), which tails `dir` into the driver log at
 * `logPath` and exits by itself once this driver is gone. Startup and registration are bounded; any failure kills
 * what started (after checking it is still the same process) and returns a handle that does nothing — progress is
 * off for the push, and nothing else changes. `stop` ends only the observer's own token, bounded, and never throws.
 */
export async function startProgressObserver(input: {
  dir: string
  logPath: string
  /** How to start the observer program — the caller names it; the kernel names no program of its own. */
  entry: { command: string; args: string[] }
  registryDir?: string
  register?: typeof registerProcess
  stopRegistered?: typeof stopRegistered
  startupBoundMs?: number
  shutdownGraceMs?: number
  shutdownBoundMs?: number
}): Promise<ProgressObserverHandle> {
  let pid: number | undefined
  try {
    const entry = input.entry
    const child = spawn(entry.command, [...entry.args, input.dir, input.logPath, String(process.pid)], {
      detached: true,
      stdio: 'ignore'
    })
    child.on('error', () => {})
    child.unref()
    pid = child.pid
  } catch {
    return NO_OBSERVER
  }
  if (pid === undefined) return NO_OBSERVER
  const registry = input.registryDir ? { dir: input.registryDir } : {}
  const runToken = `push-progress-${randomUUID()}`
  const identity = identityOf(pid)
  try {
    if (identity === null) throw new Error('the progress observer exited before it was registered')
    await withinBound(
      (input.register ?? registerProcess)(
        { ...identity, runToken, label: 'push progress observer', processGroup: true },
        registry
      ),
      input.startupBoundMs ?? OBSERVER_STARTUP_BOUND_MS,
      'registering the progress observer'
    )
  } catch {
    if (identity !== null && identityOf(identity.pid)?.startTime === identity.startTime) {
      try {
        process.kill(-identity.pid, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
    return NO_OBSERVER
  }
  return {
    stop: async () => {
      try {
        await withinBound(
          (input.stopRegistered ?? stopRegistered)(runToken, {
            graceMs: input.shutdownGraceMs ?? OBSERVER_SHUTDOWN_GRACE_MS,
            ...registry
          }),
          input.shutdownBoundMs ?? OBSERVER_SHUTDOWN_BOUND_MS,
          'stopping the progress observer'
        )
      } catch {
        // Stopping progress never changes the push it narrated.
      }
    }
  }
}

/**
 * The driver's whole progress session around one push or explicit-command run: the directory and the worktree's
 * mark, then the observer. `end` stops the observer and removes the mark; neither ever throws. With no usable
 * directory nothing starts.
 */
export async function beginProgressSession(input: {
  runDir: string
  task: number
  worktreePath: string
  logPath: string
  observer: Omit<Parameters<typeof startProgressObserver>[0], 'dir' | 'logPath'>
}): Promise<{ dir: string | null; end: () => Promise<void> }> {
  const dir = beginProgress(input)
  if (dir === null) return { dir: null, end: async () => endProgress(input.worktreePath) }
  const observer = await startProgressObserver({ dir, logPath: input.logPath, ...input.observer })
  return {
    dir,
    end: async () => {
      await observer.stop()
      endProgress(input.worktreePath)
    }
  }
}

// ---------------------------------------------------------------------------
// The reader: the progress directory into driver-log lines
// ---------------------------------------------------------------------------

/** The files a run's end counts, by one source: those that ran and those that failed. */
type RanFiles = { executed: Set<string>; failed: Set<string> }

type StreamState = {
  parser: TestOutputParser
  tally: TestRunTally
  run: TestRunKind
  /** The command a command's test run belongs to, from its start record. */
  command?: string
  startedAt?: number
  ended: boolean
  lastSummaryAt: number
  /** The files the hook selected, when its start record names them: only these count in the run's end. */
  selection?: Set<string>
  /** What the output says. */
  shown: RanFiles
  /** Failures only the open runner group's lines showed: its report decides, so they count only if none comes. */
  unreportedFailures: Set<string>
  /** What the hook's own records of its runner groups say; once there is one, they decide in place of the output. */
  recorded?: RanFiles
  /** Failing files a line already named. */
  namedFailures: Set<string>
}

/** Which test run a progress stream belongs to. */
export type TestRunKind = NonNullable<ProgressMoment['testRun']>

/** The test run a stream's name says it belongs to: the hook's, a review round's, or an explicit command's. */
const testRunOf = (stream: string): TestRunKind =>
  stream.startsWith('round-tests-') ? 'round' : /^tests-\d+$/.test(stream) ? 'selected' : 'command'

const relativeFile = (name: string): string => name.replace(/^\.\//, '')

/**
 * Reads the progress directory into moments: each finished check, command and closed test file once, as it appears,
 * a test run's 60-second moment while the run is open, and the run's start and end. A moment with a driver-log line is
 * written as that line first, then handed to `observe` with the same time; the others are only handed on. Files are
 * read without following a link, from the offset already read; a stream's end record reads its copy (`.out`) to the end
 * before it ends the stream, so no closed file is lost to the order of two writes.
 */
export class ProgressReader {
  private readonly offsets = new Map<string, number>()
  private readonly partial = new Map<string, string>()
  private readonly streams = new Map<string, StreamState>()

  constructor(
    private readonly dir: string,
    private readonly write: (line: string, at: number) => void,
    private readonly now: () => number = () => Date.now(),
    private readonly observe?: (moment: ProgressMoment & { when: number }) => void
  ) {}

  /** One pass over the directory. */
  scan(): void {
    let names: string[]
    try {
      names = readdirSync(this.dir).sort()
    } catch {
      return
    }
    // Records first, so a copy's start (its total) is known before its first file; an end record reads its copy to
    // the end itself.
    for (const name of names) if (name.endsWith('.ndjson')) this.readRecords(name)
    for (const name of names) if (name.endsWith('.out')) this.readCopy(name.slice(0, -'.out'.length))
  }

  /** The 60-second moment of every open test run whose last one is a minute old. */
  tick(): void {
    const now = this.now()
    for (const state of this.streams.values()) {
      if (state.ended || now - state.lastSummaryAt < PROGRESS_SUMMARY_INTERVAL_MS) continue
      state.lastSummaryAt = now
      this.emit(testSummaryMoment(state.tally, state.run))
    }
  }

  /** The reader stops: a last scan, and every copy still open ends with its open file interrupted. */
  close(): void {
    this.scan()
    for (const stream of this.streams.keys()) this.endStream(stream)
  }

  private emit(moment: ProgressMoment): void {
    const at = this.now()
    try {
      const line = progressLine(moment)
      if (line !== null) this.write(line, at)
    } catch {
      // A line that cannot be written is dropped.
    }
    try {
      this.observe?.({ ...moment, when: at })
    } catch {
      // Progress reporting is best-effort.
    }
  }

  private stream(stream: string): StreamState {
    let state = this.streams.get(stream)
    if (!state) {
      state = {
        parser: new TestOutputParser(),
        tally: new TestRunTally(null),
        run: testRunOf(stream),
        ended: false,
        lastSummaryAt: this.now(),
        shown: { executed: new Set(), failed: new Set() },
        unreportedFailures: new Set(),
        namedFailures: new Set()
      }
      this.streams.set(stream, state)
    }
    return state
  }

  private readNew(name: string): string {
    const offset = this.offsets.get(name) ?? 0
    let fd: number
    try {
      fd = openSync(join(this.dir, name), fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    } catch {
      return ''
    }
    try {
      if (!fstatSync(fd).isFile()) return ''
      const size = fstatSync(fd).size
      if (size <= offset) return ''
      const buffer = Buffer.alloc(size - offset)
      const read = readSync(fd, buffer, 0, buffer.length, offset)
      this.offsets.set(name, offset + read)
      return buffer.subarray(0, read).toString('utf8')
    } catch {
      return ''
    } finally {
      closeSync(fd)
    }
  }

  private readCopy(stream: string): void {
    if (!isProgressStreamName(stream)) return
    const state = this.stream(stream)
    if (state.ended) return
    const text = this.readNew(`${stream}.out`)
    if (text === '') return
    for (const event of state.parser.feed(text)) this.outputEvent(state, event)
  }

  /** A runner group's report: what it executed, and every file it names failing, one that never ran included. */
  private report(ran: RanFiles, executed: readonly string[], failed: readonly string[]): void {
    for (const file of executed) ran.executed.add(relativeFile(file))
    for (const file of failed) ran.failed.add(relativeFile(file))
  }

  private outputEvent(state: StreamState, event: TestOutputEvent): void {
    if (event.kind === 'group-end') {
      state.tally.reconcile(event.end.group, event.end.executed, event.end.failed)
      this.report(state.shown, event.end.executed, event.end.failed)
      state.unreportedFailures.clear()
      return
    }
    const { file, group } = event
    if (file.outcome !== 'interrupted') {
      if (!state.tally.add(file, group)) return
      const name = relativeFile(file.file)
      state.shown.executed.add(name)
      if (file.outcome === 'fail') {
        state.namedFailures.add(name)
        // Outside a group no report follows, so the output itself says what failed.
        if (group === null) state.shown.failed.add(name)
        else state.unreportedFailures.add(name)
      }
    }
    this.emit({ ...testFileMoment(file, state.tally), testRun: state.run })
  }

  /** A run's end: the failing files no line named, then the end with the counts the reports support. */
  private endStream(stream: string, end?: Extract<ProgressRecord, { kind: 'tests-end' }>): void {
    const state = this.stream(stream)
    if (state.ended) return
    this.readCopy(stream)
    for (const event of state.parser.end()) this.outputEvent(state, event)
    state.ended = true
    const counted = (files: Set<string>): string[] =>
      [...files].filter((file) => state.selection === undefined || state.selection.has(file))
    const ran = state.recorded ?? {
      executed: state.shown.executed,
      failed: new Set([...state.shown.failed, ...state.unreportedFailures])
    }
    const failing = counted(ran.failed)
    const total = state.selection?.size ?? state.tally.total
    const counts = {
      testRun: state.run,
      ...(total === null ? {} : { total }),
      done: counted(ran.executed).length,
      failed: failing.length
    }
    for (const file of failing)
      if (!state.namedFailures.has(file)) this.emit({ moment: 'file_failed', ...counts, file })
    const endedAt = typeof end?.at === 'number' && Number.isFinite(end.at) ? end.at : this.now()
    this.emit({
      moment: 'ended',
      ...counts,
      ...(end?.result === 'passed' || end?.result === 'failed' ? { result: end.result } : {}),
      ...(state.command === undefined ? {} : { command: state.command }),
      ...(state.startedAt === undefined ? {} : { ms: Math.max(0, endedAt - state.startedAt) })
    })
  }

  private readRecords(name: string): void {
    const text = (this.partial.get(name) ?? '') + this.readNew(name)
    const lines = text.split('\n')
    this.partial.set(name, lines.pop() ?? '')
    for (const line of lines) {
      const record = line.trim() === '' ? null : parseProgressRecord(line)
      if (record) this.record(record)
    }
  }

  private record(record: ProgressRecord): void {
    switch (record.kind) {
      case 'check':
        this.emit(checkMoment(record.name, record.outcome, record.ms))
        return
      case 'tests-start': {
        if (!isProgressStreamName(record.stream)) return
        const state = this.stream(record.stream)
        // A hook writes its start record again at the end, in case the first never landed: the run starts once.
        if (state.ended) return
        state.tally.total ??= record.total
        if (state.startedAt !== undefined) return
        state.startedAt = typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : this.now()
        if (isStrings(record.selected)) state.selection = new Set(record.selected)
        if (state.run === 'command') state.command = record.label
        this.emit({
          moment: 'started',
          testRun: state.run,
          ...(record.total === null ? {} : { total: record.total }),
          ...(state.command === undefined ? {} : { command: state.command })
        })
        return
      }
      case 'tests-end':
        if (isProgressStreamName(record.stream)) this.endStream(record.stream, record)
        return
      case 'tests-group': {
        if (!isProgressStreamName(record.stream)) return
        const state = this.stream(record.stream)
        if (state.ended) return
        state.recorded ??= { executed: new Set(), failed: new Set() }
        this.report(state.recorded, record.executed, record.failed)
        return
      }
      case 'commands-start':
        this.emit(commandsStartMoment(record.count))
        return
      case 'command':
        this.emit(commandMoment(record.command, record.outcome, record.ms))
        return
    }
  }
}
