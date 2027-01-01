/**
 * `vinaya task switch`: changes the agent or model the next `task run` of a task uses. A checkpoint the Engine can
 * continue stays in place: the run resumes it on the new agent with its round, findings and effects, leaving behind
 * only a Developer session another agent started. A checkpoint that is cancelled, completed, exhausted or records no agent
 * cannot be continued, so it is set aside, and the next run starts from the task's branch and pull request, which are
 * never touched. The checkpoint is moved, never deleted: its three sqlite files go together into a timestamped folder
 * of the task's run directory, and the record of a cancelled pause goes into the same folder, so the next run does not
 * return to it. A task whose record names the removed runner is refused, and nothing is changed.
 */

import { execFileSync } from 'node:child_process'
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readSync, renameSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { assembleAndRenderBrief } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { defaultControlStoreDeps, readResolution } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { tasksExecutionRoot } from '@harness/kernel/run-paths.js'
import { REMOVED_RUNNER } from '@harness/kernel/config/schema/config-schema.js'
import { type AgentVendor, type DispatchEffort, isDispatchEffort } from '../dispatch/dispatch.js'
import { developerBranchAndTitleFor, developerBranchFor, findOpenPrForBranch } from '../driver/developer-dispatch.js'
import {
  answersPause,
  escalationIdFor,
  isDriverPidAlive,
  pauseStatePath,
  readDriverLock,
  readPauseState,
  writePauseState
} from '../driver/pause-resume.js'
import { runtimeDir as thisRepoRuntimeDir } from '../driver/reviewer-dispatch.js'
import { appendDriverLine, loopLogPathFor } from '@harness/kernel/log/client/loop-log.js'
import { engineRunDirectory, type RecordedRunner, readTaskRunner, removedRunnerRefusalText } from './task-run-engine.js'
import { startBackgroundRun } from './task-run-background.js'
import { type HostPause, hostPauseFolder, hostPauseRefusalText, readHostPause } from './host-pause.js'
import { readTaskHold, type TaskHold, taskHoldRefusalText } from './task-hold.js'

/** The checkpoint file and the write-ahead-log siblings that must travel with it. */
export const CHECKPOINT_FILES = ['checkpoints.sqlite', 'checkpoints.sqlite-wal', 'checkpoints.sqlite-shm'] as const

/** What a checkpoint recorded of the run that wrote it; a field is null when the checkpoint never recorded it. */
export type CheckpointRecord = { agent: string | null; model: string | null }

/** The two address forms a run accepts: `<tranche> <n>` for a tranche task, `--issue <n>` for a backlog Issue. */
export type TaskAddress = { tranche: string; n: number } | { issue: number }

export type SwitchTaskInput = {
  task: number
  /** The form the run is started and printed in; the `--issue` form of `task` when absent. */
  address?: TaskAddress | undefined
  agent: AgentVendor
  model?: string | undefined
}

/** The address as `task run` takes it on its command line. */
export function addressWords(address: TaskAddress): string {
  return 'tranche' in address ? `${address.tranche} ${address.n}` : `--issue ${address.issue}`
}

/** Whether a run accepts the address: a non-empty tranche with a positive whole task id, or a positive whole Issue. */
function addressIsRunnable(address: TaskAddress): boolean {
  if ('tranche' in address) {
    return (
      address.tranche.trim() !== '' && !address.tranche.startsWith('--') && Number.isInteger(address.n) && address.n > 0
    )
  }
  return Number.isInteger(address.issue) && address.issue > 0
}

export type SwitchTaskDeps = {
  runtimeDir: string
  /** The pause of this computer, read before anything is stopped or moved. */
  hostPause?: () => HostPause | null
  /** The blocked label of the task's Issue, read before anything is stopped or moved. */
  taskHold?: (task: number) => TaskHold | null | Promise<TaskHold | null>
  readRunner: (task: number) => RecordedRunner
  /** The pid of the live driver holding the task's lock, or null. */
  liveDriverPid: (task: number) => number | null
  /** The agent and model the newest checkpoint of the task recorded; null when the file cannot be read. */
  readCheckpointRecord: (checkpointFile: string) => Promise<CheckpointRecord | null>
  /**
   * How the checkpoint's run ended, when it did: `completed` or `exhausted`; null while the run can be continued, or
   * when the file cannot be read. Absent, no checkpoint reads as ended.
   */
  readCheckpointEnd?: (checkpointFile: string, task: number) => Promise<'completed' | 'exhausted' | null>
  /**
   * Whether the task's held pause was resolved as a cancel, which ends the run its checkpoint belongs to: the
   * checkpoint and the pause record are both set aside. Absent, none is.
   */
  pauseCancelled?: (task: number) => boolean
  /** Whether the task's branch carries commits beyond main or has a pull request. */
  hasPublishedWork: (task: number) => boolean | Promise<boolean>
  /**
   * Makes a held pause record name the new agent and model, so `--resume` on the new agent is accepted too; true when a
   * pause was held and rewritten. Nothing else of the pause changes.
   */
  rewritePauseAgent: (task: number, agent: AgentVendor, model: string | undefined) => boolean
  logLine: (task: number, words: string) => void
  now: () => Date
  /**
   * Whether the task holds a pause a live driver can only be waiting in: one nobody has answered, or a cancelled one.
   * False with no pause, a pause already answered to go on, or an answer that cannot be read.
   */
  holdsPause: (task: number) => boolean
  /** Sends the driver a SIGTERM. */
  stopDriver: (pid: number) => void
  /** Waits `ms` between two reads of the driver's liveness. */
  sleep: (ms: number) => Promise<void>
  /** Starts the task's run in the background on the agent and model; returns the acknowledgement to print. */
  startBackground: (
    address: TaskAddress,
    agent: AgentVendor,
    model: string | undefined,
    effort?: DispatchEffort
  ) => Promise<string>
  /** The effort a held pause records, kept across a switch because effort levels are the same for both agents; absent when none is held. */
  heldEffort?: (task: number) => DispatchEffort | undefined
  /** Moves one checkpoint file into the folder; a rename when absent. */
  moveCheckpointFile?: (from: string, to: string) => void
}

/** How long a stopped driver has to exit, and how often that is checked. */
export const DRIVER_EXIT_WAIT_MS = 30_000
const DRIVER_EXIT_POLL_MS = 500

export type SwitchTaskResult =
  | { kind: 'refused'; message: string }
  | {
      kind: 'switched'
      message: string
      publishedWork: boolean
      /** The folder the checkpoint and a cancelled pause went to; null when nothing was set aside. */
      folder: string | null
      moved: string[]
    }

/** A folder name for the moment of the switch, safe on every filesystem. */
const folderStamp = (at: Date): string => at.toISOString().replaceAll(':', '-')

/** The timestamped folder inside `runDir` that does not exist yet. */
function freshFolder(runDir: string, at: Date): string {
  const base = join(runDir, `switched-${folderStamp(at)}`)
  let candidate = base
  for (let suffix = 2; existsSync(candidate); suffix++) candidate = `${base}-${suffix}`
  return candidate
}

export async function switchTask(input: SwitchTaskInput, deps: SwitchTaskDeps): Promise<SwitchTaskResult> {
  const { task, agent } = input
  const address: TaskAddress = input.address ?? { issue: task }
  // Read before the pause is rewritten: the held effort stays, where the held model does not.
  const heldEffort = deps.heldEffort?.(task)
  const run = `vinaya task run ${addressWords(address)} --agent ${agent}${input.model ? ` --model ${input.model}` : ''}${heldEffort ? ` --effort ${heldEffort}` : ''}`
  if (!addressIsRunnable(address)) {
    return {
      kind: 'refused',
      message: `vinaya task switch: task ${task}'s address (${addressWords(address)}) is not one a run accepts; nothing was changed.`
    }
  }
  // Read before a waiting run is stopped or a checkpoint moved: the switch ends by starting the run.
  const hostPause = deps.hostPause?.() ?? null
  if (hostPause !== null) {
    return {
      kind: 'refused',
      message: `vinaya task switch: ${hostPauseRefusalText(hostPause)} Nothing was changed.`
    }
  }
  const held = (await deps.taskHold?.(task)) ?? null
  if (held !== null) {
    return { kind: 'refused', message: `vinaya task switch: ${taskHoldRefusalText(task, held)} Nothing was changed.` }
  }
  if (deps.readRunner(task) === REMOVED_RUNNER) {
    return {
      kind: 'refused',
      message: `vinaya task switch: ${removedRunnerRefusalText({ code: 'recorded_on_removed_runner', task })} Nothing was changed.`
    }
  }
  const pid = deps.liveDriverPid(task)
  if (pid !== null) {
    if (!deps.holdsPause(task)) {
      return {
        kind: 'refused',
        message: `vinaya task switch: task ${task}'s driver (pid ${pid}) is still running; nothing was changed. Let it reach its pause, or stop it, then switch.`
      }
    }
    // The driver only waits in its held pause: it is stopped, and the switch goes on once it has exited.
    deps.stopDriver(pid)
    let waited = 0
    while (deps.liveDriverPid(task) !== null && waited < DRIVER_EXIT_WAIT_MS) {
      await deps.sleep(DRIVER_EXIT_POLL_MS)
      waited += DRIVER_EXIT_POLL_MS
    }
    const stillAlive = deps.liveDriverPid(task)
    if (stillAlive !== null) {
      return {
        kind: 'refused',
        message: `vinaya task switch: task ${task}'s driver (pid ${stillAlive}) did not exit within ${DRIVER_EXIT_WAIT_MS / 1000} seconds of being stopped; nothing was changed.`
      }
    }
  }
  const runDir = engineRunDirectory(task, deps.runtimeDir)
  const database = join(runDir, CHECKPOINT_FILES[0])
  const record = existsSync(database) ? await deps.readCheckpointRecord(database) : null
  const publishedWork = await deps.hasPublishedWork(task)
  // The Engine continues a checkpoint on either agent, so one it can still continue stays where it is. One it cannot
  // is set aside: a cancelled, completed or exhausted run has nothing to continue, and a checkpoint with no recorded
  // agent (or one that cannot be read) is refused by the run.
  const cancelled = deps.pauseCancelled?.(task) === true
  const runEnded = existsSync(database)
    ? cancelled || ((await deps.readCheckpointEnd?.(database, task)) ?? null) !== null
    : false
  const resumable = existsSync(database) && record !== null && record.agent !== null && !runEnded
  // Listed after the reads: opening a database to read it can remove its write-ahead siblings.
  const present = CHECKPOINT_FILES.filter((name) => existsSync(join(runDir, name)))
  // A cancelled pause left in place would end the next run as cancelled, with or without a checkpoint.
  const pauseFile = pauseStatePath(deps.runtimeDir, task)
  const cancelledPause = cancelled && existsSync(pauseFile)
  let folder: string | null = null
  if (!resumable && (present.length > 0 || cancelledPause)) {
    folder = freshFolder(runDir, deps.now())
    mkdirSync(folder, { recursive: true })
    // The record is in the folder before the database file moves, and leaves its own place only after: a switch cut
    // short still finds the task cancelled, and a second switch completes it.
    if (cancelledPause) copyFileSync(pauseFile, join(folder, basename(pauseFile)))
    // The database file goes last: a switch cut short leaves it in place, so the next run still refuses rather than
    // opening a lone file whose log it lost.
    const move = deps.moveCheckpointFile ?? renameSync
    for (const name of [...present].reverse()) move(join(runDir, name), join(folder, name))
    if (cancelledPause) unlinkSync(pauseFile)
  }
  // A cancelled pause keeps the agent it was raised with: it is history, not a pause the new agent resumes.
  if (!cancelled) deps.rewritePauseAgent(task, agent, input.model)
  // A state that is there and could not be read says nothing of its agent or model, which is not the same as one read
  // and recording neither.
  const unread = record === null && present.includes(CHECKPOINT_FILES[0])
  const from = unread
    ? 'a saved state that could not be read'
    : `${record?.agent ?? 'unrecorded'} (${record?.model ? record.model : 'vendor default'})`
  const toModel = input.model ?? 'vendor default'
  deps.logLine(
    task,
    `Switched task ${task} from ${from} to ${agent} (${toModel}); old checkpoint ${
      resumable
        ? 'kept in place, continued on the new agent'
        : present.length > 0
          ? folder
          : 'none, the task had no checkpoint'
    }${cancelledPause ? `; cancelled pause set aside in ${folder}` : ''}`
  )
  const where = resumable
    ? `Its checkpoint stays in place: the run continues it on ${agent}, with its round and findings. It resumes the stored Developer session only if ${agent} started it, and otherwise starts a fresh one.`
    : folder === null
      ? 'The task had no checkpoint to set aside.'
      : present.length === 0
        ? `The task had no checkpoint; the cancelled pause is kept in ${folder}.`
        : `${unread ? 'Its saved state could not be read, so the agent and model that wrote it are not known. ' : ''}${
            cancelledPause
              ? `The old checkpoint and the cancelled pause are kept in ${folder}.`
              : `The old checkpoint is kept in ${folder}.`
          }`
  const work = resumable
    ? 'Its branch and pull request are untouched.'
    : publishedWork
      ? 'Its branch and pull request are untouched; the next run continues them from the next round.'
      : 'It has no published work; the next run starts fresh.'
  let acknowledgement: string
  try {
    acknowledgement = await deps.startBackground(address, agent, input.model, heldEffort)
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return {
      kind: 'refused',
      message: `vinaya task switch: task ${task} was switched to ${agent} (${toModel}), but its background run did not start: ${reason}\n${where} Start the run with: ${run} --background`
    }
  }
  return {
    kind: 'switched',
    message: `vinaya task switch: task ${task} now continues on ${agent} (${toModel}). ${where} ${work} Started: ${run} --background\n${acknowledgement}`,
    publishedWork,
    folder,
    moved: resumable ? [] : [...present, ...(cancelledPause ? [basename(pauseFile)] : [])]
  }
}

/**
 * The newest checkpoint's agent and model, both null when the open database records none; null when it holds no
 * checkpoint table, so it is no saved state.
 */
function checkpointRecordIn(db: DatabaseSync): CheckpointRecord | null {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(checkpoints)').all() as { name: string }[]).map((column) => column.name)
  )
  if (columns.size === 0) return null
  const row = columns.has('model')
    ? (db
        .prepare(
          `SELECT model, ${columns.has('agent') ? 'agent' : 'NULL AS agent'} FROM checkpoints WHERE checkpoint_ns = '' ORDER BY rowid DESC LIMIT 1`
        )
        .get() as CheckpointRecord | undefined)
    : undefined
  return { agent: row?.agent ?? null, model: row?.model ?? null }
}

/**
 * Whether the file's header marks it a database in write-ahead mode with no log, shared memory or journal beside it.
 * Throws when there is no file to read.
 */
function leftInWriteAheadAlone(file: string): boolean {
  if (['-wal', '-shm', '-journal'].some((suffix) => existsSync(`${file}${suffix}`))) return false
  const header = Buffer.alloc(20)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, header, 0, header.length, 0)
  } finally {
    closeSync(fd)
  }
  // Bytes 18 and 19 are the file format's write and read versions; both are 2 in write-ahead mode.
  return header.subarray(0, 16).toString('latin1') === 'SQLite format 3\0' && header[18] === 2 && header[19] === 2
}

/**
 * Reads the newest checkpoint's agent and model; null when the file cannot be read. The handle is read-only, except for
 * a file left in write-ahead mode with nothing beside it. A read-only handle on such a file either cannot open it or,
 * in other SQLite builds, opens it and leaves `-wal` and `-shm` files behind, so that one is opened for writing and only
 * read. The choice is made before the file is opened. A writing handle is never chosen over a log or a journal, which it
 * would merge into the file, nor at a path with no file, where it would create one.
 */
export async function readCheckpointRecordFromFile(file: string): Promise<CheckpointRecord | null> {
  try {
    // Loaded here: only a switch that finds a checkpoint needs a database.
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: !leftInWriteAheadAlone(file) })
    try {
      return checkpointRecordIn(db)
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

/** How the newest run generation's checkpoint ended, `completed` or `exhausted`; null while it can be continued or cannot be read. */
export async function readCheckpointEndFromFile(file: string, task: number): Promise<'completed' | 'exhausted' | null> {
  try {
    // Loaded here: only a switch that finds a checkpoint needs the Engine.
    const { SqliteCheckpointer } = await import('@harness/kernel/loops/runtimes/engine/sqlite-checkpointer.js')
    const { readRunOutcome } = await import('@attalabs/vinaya-engine')
    const { currentRunGeneration, runIdentityOfTask } = await import('@harness/workflow/bin/run-lifecycle.js')
    const saver = new SqliteCheckpointer({ path: file, revision: 'unknown' })
    try {
      const reason = (await readRunOutcome(saver, runIdentityOfTask(task, currentRunGeneration(saver, task))))?.reason
      return reason === 'completed' || reason === 'exhausted' ? reason : null
    } finally {
      saver.close()
    }
  } catch {
    return null
  }
}

/** Whether the task's branch has a pull request or commits beyond main, read from the forge and the local git. */
export async function realHasPublishedWork(
  task: number,
  deps: {
    developerBranchFor: (issue: number) => string | Promise<string>
    findOpenPrForBranch: (branch: string) => unknown
    commitsBeyondMain: (branch: string) => number
  }
): Promise<boolean> {
  const branch = await deps.developerBranchFor(task)
  return deps.findOpenPrForBranch(branch) !== null || deps.commitsBeyondMain(branch) > 0
}

/**
 * The held pause's answer, pause and answer both read from `runtimeDir`. A damaged answer is `unreadable`, never taken
 * for a missing one: the switch sends a stop signal only to a driver it knows is waiting.
 */
function readPauseAnswer(
  runtimeDir: string,
  task: number
): 'none' | 'unanswered' | 'continued' | 'cancelled' | 'unreadable' {
  const held = readPauseState(runtimeDir, task)
  if (held === null) return 'none'
  try {
    const answer = readResolution(
      defaultControlStoreDeps(() => tasksExecutionRoot(runtimeDir)),
      task,
      held.escalationId ?? escalationIdFor(held.task, held.round, held.head)
    )
    if (answer.status === 'corrupt') return 'unreadable'
    if (answer.status === 'absent' || !answersPause(held, answer.value))
      return held.continuedAt === undefined ? 'unanswered' : 'continued'
    return answer.value.decision === 'cancel' ? 'cancelled' : 'continued'
  } catch {
    return 'unreadable'
  }
}

export function liveSwitchDeps(runtimeDir: string, published: SwitchTaskDeps['hasPublishedWork']): SwitchTaskDeps {
  return {
    runtimeDir,
    hostPause: () => readHostPause(hostPauseFolder(runtimeDir)),
    taskHold: (task) => readTaskHold(task),
    readRunner: (task) => readTaskRunner(task, runtimeDir),
    liveDriverPid: (task) => {
      const lock = readDriverLock(runtimeDir, task)
      return lock !== null && isDriverPidAlive(lock.pid) ? lock.pid : null
    },
    readCheckpointRecord: readCheckpointRecordFromFile,
    readCheckpointEnd: readCheckpointEndFromFile,
    pauseCancelled: (task) => readPauseAnswer(runtimeDir, task) === 'cancelled',
    hasPublishedWork: published,
    rewritePauseAgent: (task, agent, model) => {
      const held = readPauseState(runtimeDir, task)
      if (held === null) return false
      // The recorded model belongs to the old vendor and is never carried over; the recorded effort is, because
      // its levels are the same for both agents.
      const { model: _heldModel, ...withoutModel } = held
      writePauseState(runtimeDir, { ...withoutModel, agent, ...(model ? { model } : {}) })
      return true
    },
    logLine: (task, words) => appendDriverLine(loopLogPathFor(null, task, runtimeDir), words),
    now: () => new Date(),
    holdsPause: (task) => {
      const answer = readPauseAnswer(runtimeDir, task)
      return answer === 'unanswered' || answer === 'cancelled'
    },
    stopDriver: (pid) => {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        // Already gone: the exit wait sees it.
      }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    heldEffort: (task) => {
      const effort = readPauseState(runtimeDir, task)?.effort
      return isDispatchEffort(effort) ? effort : undefined
    },
    startBackground: async (address, agent, model, effort) => {
      const handle = await startBackgroundRun({
        ...address,
        agent,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {})
      })
      return [
        `vinaya task run: task ${handle.task} — background controller acknowledged (pid ${handle.pid}, run ${handle.runId})`,
        `Follow with: vinaya task status --issue ${handle.task} --follow`,
        `Log: ${handle.logPath}`
      ].join('\n')
    }
  }
}

/** Commits the branch holds beyond the default branch, counted against the remote when the branch is there; 0 when git cannot say. */
function commitsBeyondMain(branch: string): number {
  for (const ref of [`origin/${branch}`, branch]) {
    try {
      const count = execFileSync('git', ['rev-list', '--count', `origin/main..${ref}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      })
      return Number.parseInt(count.trim(), 10) || 0
    } catch {
      // The ref is not there: try the next one.
    }
  }
  return 0
}

export type TaskSwitchRequest = ({ tranche: string; n: number } | { issue: number }) & {
  agent: AgentVendor
  model?: string | undefined
}

/** The reads that tell a `--issue` request whether its Issue is a tranche task; injectable so no forge is needed. */
export type SwitchResolution = {
  fetchLabels?: (issue: number) => string[] | Promise<string[]>
  fetchTitle?: (issue: number, options?: { once?: boolean }) => string | Promise<string>
  /** The switch's own dependencies; the live ones over this repository when absent. */
  switchDeps?: SwitchTaskDeps
}

/**
 * The tranche address of a tranche-labeled Issue, read from its label and its `[<tranche>] <n> —` title by the
 * standalone dispatch's own branch derivation; the `--issue` form for an Issue without a tranche label. Throws when
 * the Issue cannot be read or carries a tranche label with a malformed title.
 */
export async function resolveIssueAddress(issue: number, resolution: SwitchResolution = {}): Promise<TaskAddress> {
  const { branch } = await developerBranchAndTitleFor(issue, resolution.fetchTitle, resolution.fetchLabels)
  const tranche = /^task\/([^/]+)\/(\d+)$/.exec(branch)
  return tranche ? { tranche: tranche[1] as string, n: Number.parseInt(tranche[2] as string, 10) } : { issue }
}

/**
 * The command's whole run over this repository: resolves the task's Issue (a `<tranche> <n>` address through the
 * read-only brief render, `--issue` as given) and the address the run is started in (a tranche-labeled `--issue`
 * Issue resolves to its tranche address), then switches it. Throws when the address cannot be resolved, before
 * anything changes.
 */
export async function runTaskSwitch(
  request: TaskSwitchRequest,
  resolution: SwitchResolution = {}
): Promise<SwitchTaskResult> {
  let task: number
  let address: TaskAddress
  if ('issue' in request) {
    task = request.issue
    try {
      address = await resolveIssueAddress(task, resolution)
    } catch (err) {
      throw new Error(
        `vinaya task switch: could not resolve the address of Issue #${task}; nothing was changed: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  } else {
    const rendered = await assembleAndRenderBrief(request.tranche, String(request.n))
    if (!rendered.ok) {
      throw new Error(
        `vinaya task switch: could not resolve task ${request.n} in tranche \`${request.tranche}\`:\n${rendered.missing.map((m) => `  - ${m}`).join('\n')}`
      )
    }
    task = rendered.issue
    address = { tranche: request.tranche, n: request.n }
  }
  const deps =
    resolution.switchDeps ??
    liveSwitchDeps(thisRepoRuntimeDir(), (issue) =>
      realHasPublishedWork(issue, { developerBranchFor, findOpenPrForBranch, commitsBeyondMain })
    )
  return switchTask({ task, address, agent: request.agent, ...(request.model ? { model: request.model } : {}) }, deps)
}
