/**
 * `vinaya task continue`: every batch and every single run of this repository on this computer whose process was cut
 * off, by a restart or by a kill, is found, shown and started again, one after the other, through the starts that exist.
 *
 * What was cut off is what still has its record with no live process: a batch removes its process record, and a run its
 * driver lock, when they end in order. A process id another program holds now counts as gone, by the same identity
 * checks the batch and the run already use. A checkpoint alone says nothing: finished tasks have those too.
 *
 * It answers no pause, removes no hold and merges nothing. A batch is started with the background start of `batch run`;
 * a single run through the handler of the start tool.
 */

import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { hostname as osHostname } from 'node:os'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { exclusiveCreateFile } from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  type BatchScope,
  DRIVER_LOCK_FILENAME,
  ensureRunDir,
  isSafeRepoSegment,
  runPath,
  runtimeDirForRepoAsync,
  tasksExecutionRoot
} from '@harness/kernel/run-paths'
import type { TaskStartResult, TaskToolRef } from '@harness/kernel/tools/catalog/task-tools'
import { appendDriverLine, loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import { liveStartTime, type StartTimeOf } from '@harness/workflow/bin/run-lifecycle.js'
import { programFile } from '@harness/workflow/tools/programs'
import { type AgentVendor, getProcessSnapshot, isAgentVendor, type ProcessSnapshot } from '../dispatch/dispatch'
import { developerBranchFor } from '../driver/developer-dispatch'
import { isDriverPidAlive, readDriverLock, readPauseState } from '../driver/pause-resume'
import { type BatchHandle, batchProcessRecordPath, identityIsLive, readLiveBatchProcess } from './batch-background'
import {
  type BatchRecord,
  EVERY_PLAN_BATCH,
  readBatchCompletion,
  readBatchRecord,
  readDispatchClaim,
  readUnfinishedBatch
} from './batch-record'
import { foregroundArgv, resolveBatchRepo } from './batch-run'
import {
  createRoomReaders,
  describeShortages,
  judgeRoom,
  readRoom,
  recentStartCount,
  type RoomReaders,
  unreadRoomLines
} from './free-space'
import { readTaskIssueFacts } from './handlers'
import { describeHostPause, type HostPause, hostPauseFolder, readHostPause } from './host-pause'
import { processStartedAfterRecord } from './process-start'
import { liveRoomWait, ROOM_LOOK_MS } from './run-wait'
import {
  createTaskStartHandler,
  defaultLaunch,
  defaultRulingPlacement,
  defaultTaskStartDeps,
  type LaunchOptions,
  type LaunchResult,
  type PauseDisposition,
  resolvePauseDisposition,
  type RulingPlacement,
  START_CONFIRM_TIMEOUT_MS,
  startRefusalForState,
  type TaskStartDeps
} from './start'
import { readTaskHold, type TaskHold, taskHoldRefusalText } from './task-hold'
import { findRecordedControllerRun } from './task-run-background'
import { findBunOnPath } from './task-run-engine'

/** The caller every start this command makes is claimed under. */
export const TASK_CONTINUE_CALLER = 'vinaya task continue'

/** How long a started run has to record itself as running. A wait for room does not count. */
export const RUNNING_TIMEOUT_MS = 5 * 60 * 1000
const RUNNING_POLL_MS = 500

/** What the newest checkpoint of a run recorded. */
export type RecordedRun = { agent?: string | undefined; model?: string | undefined; effort?: string | undefined }

/** A task's address, and whether its Issue is still open. */
export type ContinuedTask = { ref: TaskToolRef; open: boolean }

export type TaskContinueDeps = {
  runtimeDir: string
  repo: BatchScope['repo']
  say: (line: string) => void
  now: () => number
  sleep: (ms: number) => Promise<void>
  pid: number
  snapshot: (pid: number) => ProcessSnapshot | null
  /** A process's start time as the runner records it beside its Engine child. */
  startTime: StartTimeOf
  isPidAlive: (pid: number) => boolean
  /** Whether the process holding the pid started well after the record was written: another program's. */
  startedAfterRecord: (pid: number, recordedAt: string) => boolean
  room: () => RoomReaders
  hostPause: () => HostPause | null
  taskHold: (issue: number) => TaskHold | null
  /** Reads the task's address and Issue state. Throws when they cannot be read. */
  task: (issue: number) => ContinuedTask
  /** Whether the branch has a merged pull request. Throws when that cannot be read. */
  mergedPr: (branch: string) => boolean
  recorded: (issue: number) => Promise<RecordedRun>
  disposition: (issue: number) => PauseDisposition
  placement: (issue: number) => RulingPlacement | null
  startBatch: (scope: BatchScope, argv: string[]) => Promise<BatchHandle>
  /** The handler of the start tool's dependencies; this command gives it the run's own agent and launch. */
  startDeps: TaskStartDeps
  launch: (
    target: { ref: TaskToolRef; agent: AgentVendor; issue: number },
    meta: { requestId: string; caller: string },
    options: LaunchOptions
  ) => Promise<LaunchResult>
}

/** What the command does with one thing it found. `failed` is one that could not be read: it makes the code not zero. */
type Plan = { line: string } & (
  | { kind: 'batch'; scope: BatchScope; record: BatchRecord }
  | { kind: 'run'; issue: number; ref: TaskToolRef; agent: AgentVendor; recorded: RecordedRun }
  | { kind: 'leave'; failed?: boolean }
)

type Lock = { pid: number; startedAt: string; token?: string; childPid?: number; childStart?: string | null }

const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()
const errorText = (error: unknown): string => oneLine(error instanceof Error ? error.message : String(error))

const leave = (name: string, reason: string, failed = false): Plan => ({
  kind: 'leave',
  line: `${name}: not started: ${oneLine(reason)}`,
  ...(failed ? { failed } : {})
})

const describeRef = (ref: TaskToolRef): string => ('issue' in ref ? `--issue ${ref.issue}` : `${ref.tranche} ${ref.id}`)

const describeOptions = (values: Record<string, string | number | undefined>): string =>
  Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key} ${value}`)
    .join(', ')

function folderNames(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * The Issues the dispatch claims of a batch's folder name. The batch over every plan owns only what it marked as
 * started, and nothing of a plan with an unfinished batch of its own.
 */
function claimedIssues(deps: TaskContinueDeps, scope: BatchScope, record: BatchRecord | null): number[] {
  const control = dirname(batchProcessRecordPath(deps.runtimeDir, scope))
  return readdirSync(control).flatMap((file) => {
    const id = /^dispatch-(.+)\.json$/.exec(file)?.[1]
    if (id === undefined || !isSafeRepoSegment(id)) return []
    let issue: number | undefined
    try {
      const claim = readDispatchClaim(deps.runtimeDir, scope, id, true)
      if (scope.batch === EVERY_PLAN_BATCH) {
        if (claim?.startedAt === undefined) return []
        const plan = record?.tasks.find((task) => task.id === id)?.plan?.tranche
        if (plan && readUnfinishedBatch(deps.runtimeDir, { batch: plan, repo: scope.repo }) !== null) return []
      }
      issue = claim?.issue
    } catch {
      // A claim that cannot be read still stands for a dispatch: the batch's record says of which Issue.
      issue = record?.tasks.find((task) => task.id === id)?.issue
    }
    return issue === undefined ? [] : [issue]
  })
}

/**
 * The batches cut off, and the Issues their dispatch claims name: those runs belong to their batch, also when the
 * batch is not started.
 */
function findBatches(deps: TaskContinueDeps): { plans: Plan[]; claimed: Map<number, string> } {
  const { runtimeDir, repo } = deps
  const folder = dirname(dirname(dirname(batchProcessRecordPath(runtimeDir, { batch: 'any', repo }))))
  const plans: Plan[] = []
  const claimed = new Map<number, string>()
  for (const tranche of folderNames(folder).sort()) {
    // A completed batch's folder is set aside under `<tranche>.completed-<id>`.
    if (!isSafeRepoSegment(tranche) || tranche.includes('.completed-')) continue
    const scope = { batch: tranche, repo }
    const name = `batch ${tranche}`
    try {
      if (!existsSync(batchProcessRecordPath(runtimeDir, scope))) continue
      if (readLiveBatchProcess(runtimeDir, scope, deps) !== null) continue
      let record: BatchRecord | null = null
      let unreadable = 'its batch record is missing, so its options are unknown'
      try {
        record = readBatchRecord(runtimeDir, scope, true)
      } catch (error) {
        unreadable = errorText(error)
      }
      if (record !== null && readBatchCompletion(runtimeDir, scope, true)?.batchId === record.id) continue
      // Read also for a batch that cannot be started: its runs are still its own.
      for (const issue of claimedIssues(deps, scope, record)) claimed.set(issue, tranche)
      if (record === null) {
        plans.push(leave(name, unreadable, true))
        continue
      }
      const pause = deps.hostPause()
      if (pause !== null) {
        plans.push(leave(name, describeHostPause(pause)))
        continue
      }
      const options = describeOptions({
        agent: record.agent,
        model: record.model,
        effort: record.effort,
        capacity: record.capacity
      })
      plans.push({ kind: 'batch', scope, record, line: `${name}: will start it again (${options})` })
    } catch (error) {
      plans.push(leave(name, errorText(error), true))
    }
  }
  return { plans, claimed }
}

/** The runs whose driver lock is still there with no live driver process. */
function findRuns(deps: TaskContinueDeps): number[] {
  const root = tasksExecutionRoot(deps.runtimeDir)
  return folderNames(root)
    .filter((name) => /^[1-9][0-9]*$/.test(name))
    .map(Number)
    .filter((issue) => existsSync(runPath(deps.runtimeDir, issue, { area: 'task', file: DRIVER_LOCK_FILENAME })))
    .filter((issue) => !driverIsLive(issue, deps))
    .sort((a, b) => a - b)
}

const readLock = (issue: number, deps: TaskContinueDeps): Lock | null => readDriverLock(deps.runtimeDir, issue)

/** Whether the process the task's lock names is alive and is the one that wrote it. */
function driverIsLive(issue: number, deps: TaskContinueDeps): boolean {
  const lock = readLock(issue, deps)
  return lock !== null && deps.isPidAlive(lock.pid) && !deps.startedAfterRecord(lock.pid, lock.startedAt)
}

/** Why a run with a cut off lock is still going, or `null`. */
function stillRunning(issue: number, lock: Lock, deps: TaskContinueDeps): string | null {
  if (driverIsLive(issue, deps)) return `it is still running (process ${lock.pid})`
  const child = lock.childPid
  if (child !== undefined && deps.isPidAlive(child)) {
    const started = deps.startTime(child)
    // The same reading the runner's own lock makes: only a start time that differs says the pid is another program's.
    if (!lock.childStart || !started || lock.childStart === started) {
      return `it is still running (its Engine process ${child} is alive)`
    }
  }
  const controller = findRecordedControllerRun(issue, {
    root: () => tasksExecutionRoot(deps.runtimeDir),
    hostname: () => osHostname(),
    isPidAlive: deps.isPidAlive,
    startedAfterRecord: deps.startedAfterRecord
  })
  if (controller !== null) return `it is still running (process ${controller.pid})`
  const waiting = liveRoomWait(deps.runtimeDir, issue)
  return waiting === null ? null : `a start of it is running and waits for room (process ${waiting.pid})`
}

/** What to do with one cut off run. Every reading is made here, so a start reads them again right before it. */
async function planRun(issue: number, deps: TaskContinueDeps): Promise<Plan> {
  let name = `run #${issue}`
  try {
    const lock = readLock(issue, deps)
    if (lock === null) return leave(name, 'its driver lock cannot be read, or is gone', true)
    const running = stillRunning(issue, lock, deps)
    if (running !== null) return leave(name, running)
    const pause = deps.hostPause()
    if (pause !== null) return leave(name, describeHostPause(pause))

    const task = deps.task(issue)
    const { ref } = task
    if (!('issue' in ref)) name = `run #${issue} (${ref.tranche} ${ref.id})`
    const branch = 'issue' in ref ? `task/issue-${ref.issue}` : `task/${ref.tranche}/${ref.id}`
    if (deps.mergedPr(branch)) return leave(name, 'it has a merged pull request')
    if (!task.open) return leave(name, 'its Issue is closed')
    const held = deps.taskHold(issue)
    if (held !== null) return leave(name, taskHoldRefusalText(issue, held), held.kind === 'unreadable')

    const disposition = deps.disposition(issue)
    if (disposition === 'awaiting_ruling' || disposition === 'resolved_cancel' || disposition === 'unreadable') {
      const paused = readPauseState(deps.runtimeDir, issue)
      const refusal = startRefusalForState(
        paused
          ? { kind: 'paused', reason: paused.reason, detail: paused.detail, round: paused.round }
          : { kind: 'no_driver' },
        ref,
        disposition,
        disposition === 'awaiting_ruling' ? deps.placement(issue) : null
      )
      if (refusal !== null) return leave(name, refusal.message)
    }

    const recorded = await deps.recorded(issue).catch((): RecordedRun => ({}))
    const { agent, model, effort } = recorded
    if (agent === undefined || !isAgentVendor(agent)) {
      return leave(
        name,
        `its agent cannot be read from its checkpoint; continue it with \`vinaya task run ${describeRef(ref)} --agent <claude|codex>\``
      )
    }
    const options = describeOptions({ agent, model, effort })
    return { kind: 'run', issue, ref, agent, recorded, line: `${name}: will continue it (${options})` }
  } catch (error) {
    return leave(name, `it could not be read (${errorText(error)})`, true)
  }
}

async function findAll(deps: TaskContinueDeps): Promise<Plan[]> {
  const { plans, claimed } = findBatches(deps)
  for (const issue of findRuns(deps)) {
    const tranche = claimed.get(issue)
    plans.push(
      tranche === undefined
        ? await planRun(issue, deps)
        : leave(`run #${issue}`, `batch ${tranche} dispatched it, and continues it`)
    )
  }
  return plans
}

/** Holds the next start until the computer has room for it beside the starts of the last ten minutes. */
async function waitForRoom(
  name: string,
  issue: number | null,
  startedAt: readonly number[],
  told: Set<string>,
  deps: TaskContinueDeps
): Promise<void> {
  const readers = deps.room()
  const tell = (line: string): void => {
    deps.say(line)
    if (issue === null) return
    try {
      appendDriverLine(loopLogPathFor(null, issue, deps.runtimeDir), line, 'done')
    } catch {
      // Narration is never a reason to fail the start.
    }
  }
  let waited = false
  for (;;) {
    const reading = await readRoom(readers)
    for (const line of unreadRoomLines(reading)) {
      if (told.has(line)) continue
      told.add(line)
      tell(line)
    }
    const short = judgeRoom(reading, recentStartCount(startedAt, deps.now()))
    if (short.length === 0) break
    if (!waited) {
      tell(
        `${name} waits for room before it starts: ${describeShortages(short)}; process ${deps.pid} (end it to stop the wait)`
      )
      waited = true
    }
    await deps.sleep(ROOM_LOOK_MS)
  }
  if (waited) tell(`${name} goes on: there is room to start it`)
}

/**
 * Starts one run through the start tool's handler and returns once the run has recorded itself as running. Throws when
 * it did not come up.
 */
async function startRun(plan: Extract<Plan, { kind: 'run' }>, name: string, deps: TaskContinueDeps): Promise<string> {
  const { issue, ref, agent, recorded } = plan
  // A lock whose pid another program holds now would refuse the start: removed only while it is still that lock.
  const lock = readLock(issue, deps)
  if (lock !== null && deps.isPidAlive(lock.pid) && deps.startedAfterRecord(lock.pid, lock.startedAt)) {
    if (lock.token === undefined) throw new Error(`its driver lock names process ${lock.pid} of another program`)
    const { releaseEngineReservation } = await import('@harness/workflow/bin/run-lifecycle.js')
    releaseEngineReservation(deps.runtimeDir, issue, lock.pid, lock.token)
  }

  let launched: LaunchResult | null = null
  const handler = createTaskStartHandler({
    ...deps.startDeps,
    agent: () => agent,
    launch: async (target, meta) => {
      // A recorded model belongs to the agent that recorded it.
      launched = await deps.launch(target, meta, {
        model: target.agent === agent ? recorded.model : undefined,
        effort: recorded.effort
      })
      return launched
    }
  })
  const answer = await handler(ref, { caller: { id: TASK_CONTINUE_CALLER } })
  if (!answer.ok) throw new Error(answer.error.message)
  if (!(answer.result as TaskStartResult).started) {
    throw new Error('a start of it is already recorded, so none was made; run the command again in a minute')
  }

  const result = launched as LaunchResult | null
  if (result?.status === 'confirmed') return `${name}: running`
  const pid = result?.status === 'starting' ? result.pid : null
  let deadline = deps.now() + RUNNING_TIMEOUT_MS
  let toldRoom = false
  for (;;) {
    if (driverIsLive(issue, deps)) return `${name}: running`
    const waiting = liveRoomWait(deps.runtimeDir, issue)
    if (waiting !== null) {
      if (!toldRoom) deps.say(`${name}: its start waits for room (process ${waiting.pid}); the next start waits too`)
      toldRoom = true
      deadline = deps.now() + RUNNING_TIMEOUT_MS
    } else if (pid !== null && !deps.isPidAlive(pid)) {
      throw new Error('its process ended before it recorded itself as running')
    } else if (deps.now() >= deadline) {
      throw new Error('it has not recorded itself as running; see `vinaya task status`')
    }
    await deps.sleep(RUNNING_POLL_MS)
  }
}

function lockPath(runtimeDir: string): string {
  return runPath(runtimeDir, 'unscoped', { area: 'control', file: 'task-continue.json' })
}

/**
 * Takes the one place of this command on this repository, so two calls never start the same run. Returns what frees
 * it, or the process id of the call that holds it.
 */
function takeCommandLock(deps: TaskContinueDeps): { release: () => void } | { heldBy: number } {
  const path = lockPath(deps.runtimeDir)
  const self = deps.snapshot(deps.pid)
  const body = `${JSON.stringify({ pid: deps.pid, startedAt: self?.startedAt ?? null, command: self?.command ?? null })}\n`
  for (let attempt = 0; attempt < 5; attempt++) {
    ensureRunDir(dirname(path), deps.runtimeDir, true)
    if (exclusiveCreateFile(path, body, deps.runtimeDir).created) {
      return { release: () => rmSync(path, { force: true }) }
    }
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    const held = JSON.parse(text) as { pid: number; startedAt: string | null; command: string | null }
    if (identityIsLive(held, deps.snapshot)) return { heldBy: held.pid }
    // Its process is gone: only the call that moves the record aside takes its place.
    const aside = `${path}.dead-${deps.pid}-${attempt}`
    try {
      renameSync(path, aside)
    } catch {
      continue
    }
    if (readFileSync(aside, 'utf8') !== text) renameSync(aside, path)
    else rmSync(aside, { force: true })
  }
  throw new Error(`Cannot take the record at ${path}.`)
}

/** Show what was cut off and, without `list`, continue it. The code is not zero when something did not come up. */
export async function continueCutOff(input: { list: boolean }, deps: TaskContinueDeps): Promise<{ exitCode: number }> {
  let release: (() => void) | null = null
  if (!input.list) {
    const lock = takeCommandLock(deps)
    if ('heldBy' in lock) {
      deps.say(`Another \`vinaya task continue\` is running (process ${lock.heldBy}); nothing was started.`)
      return { exitCode: 0 }
    }
    release = lock.release
  }
  try {
    const plans = await findAll(deps)
    if (plans.length === 0) deps.say('Nothing was cut off.')
    for (const plan of plans) deps.say(plan.line)
    if (input.list) return { exitCode: 0 }

    let exitCode = plans.some((plan) => plan.kind === 'leave' && plan.failed) ? 1 : 0
    const startedAt: number[] = []
    const told = new Set<string>()
    for (const found of plans) {
      if (found.kind === 'leave') continue
      const name = found.kind === 'batch' ? `batch ${found.scope.batch}` : `run #${found.issue}`
      try {
        await waitForRoom(name, found.kind === 'run' ? found.issue : null, startedAt, told, deps)
        if (found.kind === 'batch') {
          // Time has passed since the list: the pause is read again.
          const pause = deps.hostPause()
          if (pause !== null) {
            deps.say(leave(name, describeHostPause(pause)).line)
            continue
          }
          const { record } = found
          const handle = await deps.startBatch(found.scope, foregroundArgv(record))
          if (handle.started) startedAt.push(deps.now())
          deps.say(
            `${name}: ${handle.started ? 'running' : 'already running'} (process ${handle.pid}${handle.logFile ? `, log ${handle.logFile}` : ''})`
          )
        } else {
          const plan = await planRun(found.issue, deps)
          if (plan.kind !== 'run') {
            deps.say(plan.line)
            if (plan.kind === 'leave' && plan.failed) exitCode = 1
            continue
          }
          startedAt.push(deps.now())
          deps.say(await startRun(plan, name, deps))
        }
      } catch (error) {
        exitCode = 1
        deps.say(`${name}: did not come up: ${errorText(error)}`)
      }
    }
    return { exitCode }
  } finally {
    release?.()
  }
}

/** The reading script for a command running under Node: the runner opens its checkpoint database only under Bun. */
const READ_RECORDED_SCRIPT = `const [runner, dir, task] = process.argv.slice(1)
const read = await import(runner)
process.stdout.write(JSON.stringify({
  agent: read.recordedCheckpointAgent(dir, Number(task)),
  model: read.recordedCheckpointModel(dir, Number(task)),
  effort: read.recordedCheckpointEffort(dir, Number(task))
}))`

/**
 * The agent, model and effort of the run's newest checkpoint, read with the runner's own readers. The runner is loaded
 * here, only when the command runs.
 */
export async function readRecordedRun(
  runtimeDir: string,
  issue: number,
  underBun: boolean = process.versions.bun !== undefined
): Promise<RecordedRun> {
  const runner = programFile('run-engine')
  if (underBun) {
    const read = (await import(runner)) as typeof import('@harness/workflow/bin/run-engine.js')
    return {
      agent: read.recordedCheckpointAgent(runtimeDir, issue),
      model: read.recordedCheckpointModel(runtimeDir, issue),
      effort: read.recordedCheckpointEffort(runtimeDir, issue)
    }
  }
  const bun = findBunOnPath()
  if (bun === null) return {}
  const { stdout } = await promisify(execFile)(bun, ['-e', READ_RECORDED_SCRIPT, runner, runtimeDir, String(issue)], {
    encoding: 'utf8',
    timeout: 60_000
  })
  return JSON.parse(stdout) as RecordedRun
}

function readContinuedTask(issue: number): ContinuedTask {
  const branch = developerBranchFor(issue)
  const facts = readTaskIssueFacts(issue)
  if (facts.kind !== 'issue') {
    throw new Error(facts.kind === 'unreadable' ? facts.detail : `Issue #${issue} does not exist`)
  }
  const tranche = /^task\/(?!issue-)([^/]+)\/(.+)$/.exec(branch)
  return {
    ref: tranche ? { tranche: tranche[1] as string, id: tranche[2] as string } : { issue },
    open: facts.open
  }
}

function hasMergedPr(branch: string): boolean {
  const out = execFileSync(
    'gh',
    ['pr', 'list', '--head', branch, '--state', 'merged', '--json', 'number,isCrossRepository'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }
  )
  return (JSON.parse(out) as { isCrossRepository?: boolean }[]).some((pr) => pr.isCrossRepository !== true)
}

export function defaultTaskContinueDeps(runtimeDir: string, repo: BatchScope['repo']): TaskContinueDeps {
  return {
    runtimeDir,
    repo,
    say: (line) => void process.stdout.write(`${line}\n`),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pid: process.pid,
    snapshot: getProcessSnapshot,
    startTime: liveStartTime,
    isPidAlive: isDriverPidAlive,
    startedAfterRecord: processStartedAfterRecord,
    room: () => createRoomReaders([process.cwd(), runtimeDir]),
    hostPause: () => readHostPause(hostPauseFolder(runtimeDir)),
    taskHold: (issue) => readTaskHold(issue),
    task: readContinuedTask,
    mergedPr: hasMergedPr,
    recorded: (issue) => readRecordedRun(runtimeDir, issue),
    disposition: (issue) => resolvePauseDisposition(issue, runtimeDir),
    placement: (issue) => defaultRulingPlacement(issue, runtimeDir),
    startBatch: async (scope, argv) => {
      const { startBatchInBackground } = await import('./batch-background')
      return startBatchInBackground(runtimeDir, scope, argv)
    },
    startDeps: defaultTaskStartDeps,
    launch: (target, meta, options) => defaultLaunch(target, meta, runtimeDir, START_CONFIRM_TIMEOUT_MS, options)
  }
}

/** `vinaya task continue` over this checkout's repository. */
export async function runTaskContinue(
  input: { list: boolean },
  overrides: Partial<TaskContinueDeps> = {}
): Promise<{ exitCode: number }> {
  const repo = overrides.repo ?? (await resolveBatchRepo())
  const runtimeDir = overrides.runtimeDir ?? (await runtimeDirForRepoAsync(repo))
  return continueCutOff(input, { ...defaultTaskContinueDeps(runtimeDir, repo), ...overrides })
}
