import { spawn, spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import type { AgentVendor } from '../dispatch/dispatch.js'
import { bunNeededSentence, bunTooOldSentence, type CommandThatNeedsBun, isBunTooOld } from './bun-needed.js'
import { isDriverPidAlive, readDriverLock } from '../driver/pause-resume.js'
import { programFile } from '@harness/workflow/tools/programs.js'
import { ensureRunDir, runPath, runtimeDirForThisRepo } from '@harness/kernel/run-paths.js'
import { readRunWait, roomWaitIsLive, type RunWait } from './run-wait.js'
import type { TaskRunner } from '@harness/workflow/integration/config/compose.js'
import { engineRunnerName, REMOVED_RUNNER } from '@harness/kernel/config/schema/config-schema.js'

export type EngineRunInput = { task: number; agent: AgentVendor; model?: string; effort?: string; flow?: string }

/** What a task's runner record holds: the Engine's name for every run this version starts. */
export type RecordedTaskRunner = { schemaVersion: 1; runner: TaskRunner; recordedAt: string }

/** What a task's runner record can name: the Engine, or the runner that was removed, recorded by an earlier version. */
export type RecordedRunner = TaskRunner | typeof REMOVED_RUNNER

export function taskRunnerRecordPath(task: number, root: string = runtimeDirForThisRepo()): string {
  return runPath(root, task, { area: 'task', file: 'runner.json' })
}

/**
 * The runner name a task's record holds, with the Engine's earlier name read as the Engine; null when there is no
 * record, it cannot be read, or it is not a version 1 record naming a runner.
 */
export function recordedRunnerName(task: number, root: string = runtimeDirForThisRepo()): string | null {
  try {
    const value = JSON.parse(readFileSync(taskRunnerRecordPath(task, root), 'utf8')) as Partial<{
      schemaVersion: unknown
      runner: unknown
    }>
    return value.schemaVersion === 1 && typeof value.runner === 'string' ? engineRunnerName(value.runner) : null
  } catch {
    return null
  }
}

/**
 * The runner a task's run belongs to. Only a record that names the removed runner reads as it; a task with no
 * record, an unreadable one, or one naming anything else is an Engine task.
 */
export function readTaskRunner(task: number, root: string = runtimeDirForThisRepo()): RecordedRunner {
  return recordedRunnerName(task, root) === REMOVED_RUNNER ? REMOVED_RUNNER : 'vinaya-engine'
}

export function recordTaskRunner(
  task: number,
  runner: TaskRunner,
  root: string = runtimeDirForThisRepo(),
  now: () => Date = () => new Date()
): void {
  const path = taskRunnerRecordPath(task, root)
  ensureRunDir(dirname(path), root)
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, runner, recordedAt: now().toISOString() })}\n`, {
    mode: 0o600
  })
  renameSync(temporary, path)
}

/** Why the Engine refuses a task: its record names the removed runner, so its run cannot be continued. */
export type RemovedRunnerRefusalReason = { code: 'recorded_on_removed_runner'; task: number }

/** The typed refusal a task recorded on the removed runner gets; null for an Engine task. The record is only read. */
export function removedRunnerRefusalReason(
  task: number,
  root: string = runtimeDirForThisRepo()
): RemovedRunnerRefusalReason | null {
  return readTaskRunner(task, root) === REMOVED_RUNNER ? { code: 'recorded_on_removed_runner', task } : null
}

/** The refusal's text, as start, resume, switch and status print it. */
export function removedRunnerRefusalText(reason: RemovedRunnerRefusalReason): string {
  return `task ${reason.task}'s run was recorded on the standalone runner, which was removed, so its run cannot be continued.`
}

/** The refusal a task recorded on the removed runner gets, as text; null for an Engine task. */
export function removedRunnerRefusal(task: number, root: string = runtimeDirForThisRepo()): string | null {
  const reason = removedRunnerRefusalReason(task, root)
  return reason === null ? null : removedRunnerRefusalText(reason)
}

/** One task's Engine run directory: `<runtimeDir>/engine-runs/<task>`, where the Engine keeps its checkpoints. */
export function engineRunDirectory(task: number, root: string = runtimeDirForThisRepo()): string {
  return join(root, 'engine-runs', String(task))
}

/** What the Operator reads of an Engine run: its run directory, whether a checkpoint is there, and the driver lock. */
export type EngineRunReading = {
  runDirectory: string
  checkpoint: boolean
  lock: { pid: number; alive: boolean } | null
  /** What the live run is waiting for; absent when it waits for nothing. */
  wait?: RunWait
}

/** The Engine run's own files, read by path: the run directory, its checkpoint file and the task's driver lock. */
export function readEngineRun(task: number, root: string = runtimeDirForThisRepo()): EngineRunReading {
  const runDirectory = engineRunDirectory(task, root)
  const lock = readDriverLock(root, task)
  const wait = readRunWait(root, task)
  // A start that waits for room holds no lock: its record counts while the very process it names lives. A run whose
  // tests wait is the lock's holder, or the Engine child a supervisor's lock names beside itself. A record counts only
  // while that process lives, so one a crashed run left says nothing.
  const waiting =
    wait !== null &&
    (wait.reason === 'room'
      ? roomWaitIsLive(wait)
      : (wait.pid === lock?.pid || wait.pid === lock?.childPid) && isDriverPidAlive(wait.pid))
  return {
    runDirectory,
    checkpoint: existsSync(join(runDirectory, 'checkpoints.sqlite')),
    lock: lock === null ? null : { pid: lock.pid, alive: isDriverPidAlive(lock.pid) },
    ...(waiting ? { wait } : {})
  }
}

/**
 * Whether the task's Engine run has not ended: its driver is live, its last leg ended short of completed or
 * cancelled, or it left a checkpoint and no trace at all. A held pause is not needed for a run to be in flight.
 */
export function engineRunInFlight(task: number, root: string = runtimeDirForThisRepo()): boolean {
  const reading = readEngineRun(task, root)
  if (reading.lock?.alive) return true
  const tracePath = join(reading.runDirectory, 'trace.json')
  if (!existsSync(tracePath)) return reading.checkpoint
  try {
    const outcome = (JSON.parse(readFileSync(tracePath, 'utf8')) as { outcome?: unknown }).outcome
    return outcome !== 'completed' && outcome !== 'cancelled'
  } catch {
    return true
  }
}

/** The continuation of a halted Engine run: `--resume <pr>` through its pull request, else its task's checkpoint. */
export function engineContinuationArgv(target: {
  issue: number
  pr: number | null
  agent: AgentVendor
  model?: string
  effort?: string
}): string[] {
  return [
    engineRunnerScriptPath(),
    ...(target.pr === null ? ['--task', String(target.issue)] : ['--resume', String(target.pr)]),
    '--agent',
    target.agent,
    ...(target.model ? ['--model', target.model] : []),
    ...(target.effort ? ['--effort', target.effort] : [])
  ]
}

/** The same continuation as a command a person runs. */
export function engineContinuationCommand(target: Parameters<typeof engineContinuationArgv>[0]): string {
  return ['bun', ...engineContinuationArgv(target)].join(' ')
}

export type EngineRunnerDeps = {
  scriptPath: () => string
  exists: (path: string) => boolean
  spawn: (argv: string[], options: { stdio: 'inherit' }) => Promise<number>
  /** The path of a `bun` executable on the PATH, or null when there is none. */
  findBun?: () => string | null
  /** The version that `bun` reports, or null when it cannot be read. */
  bunVersion?: (bun: string) => string | null
}

/** How long `bun --version` may take before its version counts as one that cannot be read. */
const BUN_VERSION_DEADLINE_MS = 5_000

/** What `<bun> --version` answers now; null when it fails, takes too long or says nothing. */
export function readBunVersion(bun: string): string | null {
  const asked = spawnSync(bun, ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: BUN_VERSION_DEADLINE_MS,
    killSignal: 'SIGKILL'
  })
  return (asked.status === 0 && asked.stdout.trim()) || null
}

const acceptedBuns = new Map<string, string | null>()

/**
 * The same answer, asked once per process for a `bun` that is accepted. A version that is too old is asked again, so a
 * process that stays up does not go on refusing a Bun that has since been updated.
 */
function bunVersionOnce(bun: string): string | null {
  const known = acceptedBuns.get(bun)
  if (known !== undefined) return known
  const version = readBunVersion(bun)
  if (version === null || !isBunTooOld(version)) acceptedBuns.set(bun, version)
  return version
}

/** The sentence `command` refuses with when this `bun` is older than the minimum; null when it is accepted. */
export function oldBunRefusal(
  command: CommandThatNeedsBun,
  bun: string,
  bunVersion: (bun: string) => string | null = bunVersionOnce
): string | null {
  const version = bunVersion(bun)
  return version !== null && isBunTooOld(version) ? bunTooOldSentence(command, bun, version) : null
}

/**
 * A plain `bun` executable (`bun.exe` on Windows) in one of the PATH's directories, or null. Scanned by hand rather
 * than asked of Bun, because the command runs under Node in an installed package.
 */
export function findBunOnPath(path: string | undefined = process.env.PATH): string | null {
  const name = process.platform === 'win32' ? 'bun.exe' : 'bun'
  for (const directory of (path ?? '').split(delimiter)) {
    if (directory === '') continue
    const candidate = join(directory, name)
    try {
      if (!statSync(candidate).isFile()) continue
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // Not here, or not executable: the next PATH entry.
    }
  }
  return null
}

/**
 * Whether the Engine runner can start: null when it can, otherwise the one refusal text `task run` and `runTask`
 * both print. It cannot when the runner's file is absent, or when Bun, which runs it, is not on the PATH or is older
 * than the minimum; the text names that cause and what to do. The Engine is the only runner, so no other is offered.
 */
export function engineStartRefusal(
  script: string = engineRunnerScriptPath(),
  exists: (path: string) => boolean = existsSync,
  findBun: () => string | null = () => findBunOnPath(),
  bunVersion?: (bun: string) => string | null
): string | null {
  if (!exists(script)) {
    return `the Engine runner cannot start: its program ${script} is absent. Nothing was started; reinstall the @attalabs/vinaya package so its Engine program is there, or in a checkout of this repository restore that file.`
  }
  const bun = findBun()
  const cause = bun === null ? bunNeededSentence('task run') : oldBunRefusal('task run', bun, bunVersion)
  return cause === null ? null : `the Engine runner cannot start: ${cause}`
}

export const defaultEngineRunnerDeps: Required<EngineRunnerDeps> = {
  scriptPath: engineRunnerScriptPath,
  exists: existsSync,
  spawn: (argv, options) =>
    new Promise((resolveExit, reject) => {
      const child = spawn(argv[0]!, argv.slice(1), options)
      child.once('error', reject)
      child.once('exit', (code, signal) => {
        resolveExit(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1))
      })
    }),
  findBun: () => findBunOnPath(),
  bunVersion: bunVersionOnce
}

/** The Vinaya process folder, relative to the root of a checkout of this repository. */
export const PROCESS_FOLDER_IN_CHECKOUT = 'harness/processes/vinaya-strict'

/**
 * The Engine runner `task run`, resume, status and cancel start: the program table's answer for its row, which is the
 * built runner in an installed package and the runner's source file in a checkout.
 */
export function engineRunnerScriptPath(): string {
  return programFile('run-engine')
}

/**
 * Starts the Engine runner by path, with `bun`: its checkpoint store is Bun's SQLite. Its caller has already asked
 * `engineStartRefusal`, so this always starts the Engine and answers its exit code. `starting` runs before it does.
 */
export async function runTaskEngine(
  input: EngineRunInput,
  overrides: Partial<EngineRunnerDeps> = {},
  starting: () => void = () => {}
): Promise<number> {
  const deps = { ...defaultEngineRunnerDeps, ...overrides }
  const script = deps.scriptPath()
  starting()
  return deps.spawn(
    [
      'bun',
      script,
      '--task',
      String(input.task),
      '--agent',
      input.agent,
      ...(input.model ? ['--model', input.model] : []),
      ...(input.effort ? ['--effort', input.effort] : []),
      ...(input.flow ? ['--flow', input.flow] : [])
    ],
    { stdio: 'inherit' }
  )
}
