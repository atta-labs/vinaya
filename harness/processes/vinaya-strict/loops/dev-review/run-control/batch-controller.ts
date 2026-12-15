import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import type { BatchScope } from '@harness/kernel/run-paths'
import { taskToolError, type TaskStartResult } from '@harness/kernel/tools/catalog/task-tools'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths'
import type { CallerContext } from '@harness/workflow/integration/server'
import {
  type BatchDecision,
  type BatchPullRequestState,
  type BatchRunReading,
  type BatchSnapshot,
  type BatchTaskSnapshot,
  decideBatch,
  NO_RUN,
  type TaskDisposition
} from './batch-eligibility'
import {
  acquireDispatchLock,
  type BatchRecord,
  type BatchTask,
  readDispatchClaim,
  recordDispatchClaim
} from './batch-record'
import {
  createTaskStartHandler,
  defaultLaunch,
  defaultTaskStartDeps,
  type LaunchOptions,
  resolvePauseDisposition,
  type TaskStartDeps
} from './start'
import { defaultMergeStepDeps, describeMergeOutcome, type MergeStepOutcome, stepMerge } from './batch-merge'
import { deriveLoopState, readStartClaim } from './task-status'
import type { TaskToolCallResult } from './handlers'

/**
 * The batch controller's tick and the process that repeats it.
 *
 * A tick gathers one fresh snapshot (the code host's view of each task's branch and pull
 * request, this host's run records), asks the eligibility decision which tasks start, and
 * starts each through the task start handler. The controller launches nothing itself: the
 * handler's request identity, claims, readiness check and liveness checks stay the one
 * implementation every start shares.
 */

/** The reason shown for a task whose branch or pull request exists with no run on this host. */
export const OUTSIDE_RUN_DETAIL =
  'a run found outside this host: its branch or pull request exists, and this host has no run record for it'

/** The process exit code for each way a batch ends. A failure of the process itself exits one. */
export const BATCH_EXIT = { merged: 0, failed: 1, paused: 3, cancelled: 4 } as const

export type BatchEnding = 'merged' | 'paused' | 'cancelled'

/** What the code host says about one task's branch and pull request. */
export type ForgeTaskReading = {
  pullRequest: BatchPullRequestState
  remoteBranch: boolean
  /** The number of the task's open pull request, when it has one. */
  openPullRequest?: number | null
}

export type BatchControllerDeps = {
  runtimeDir: string
  repo: BatchScope['repo']
  /** The code host's reading of every named task, keyed by task id. Read fresh on every tick. */
  readForge: (batch: BatchRecord, tasks: readonly BatchTask[]) => Promise<ReadonlyMap<string, ForgeTaskReading>>
  /** Whether an Issue outside the batch that a task depends on is closed as completed. */
  readOutsideMerged: (issue: number) => Promise<boolean>
  /** This host's run records for a task. */
  readRun: (task: BatchTask, batch: BatchRecord) => BatchRunReading
  /** The merge step for a published task's open pull request. Absent: the batch merges nothing. */
  merge?: (task: BatchTask, pullRequest: number) => Promise<MergeStepOutcome>
  /** The task start handler built for this batch. */
  startHandler: (input: unknown, ctx: CallerContext) => Promise<TaskToolCallResult<TaskStartResult>>
  sleep?: (ms: number) => Promise<void>
  intervalMs?: number
  isPidAlive?: (pid: number) => boolean
  log?: (line: string) => void
}

export const DEFAULT_TICK_INTERVAL_MS = 30_000

/** The caller identity the batch presents to the start handler. It is fixed per tranche, so a retry computes the same request identity. */
export function batchCaller(tranche: string): CallerContext {
  return { caller: { id: `batch:${tranche}` } }
}

export function developerBranchForTask(tranche: string, task: BatchTask): string {
  return `task/${tranche}/${task.id}`
}

// --- the start handler ------------------------------------------------------

/**
 * The start handler a batch dispatches through: the shared handler over the shared deps, with the batch's
 * own agent and a launch that also passes the batch's model and effort to the task run. A continuation is
 * never taken: the loop resumes a paused task itself after a ruling.
 */
export function createBatchStartHandler(
  batch: Pick<BatchRecord, 'agent' | 'model' | 'effort'>,
  base: TaskStartDeps = defaultTaskStartDeps,
  launchFor: (options: LaunchOptions) => TaskStartDeps['launch'] = (options) => (target, meta) =>
    defaultLaunch(target, meta, undefined, undefined, options)
) {
  return createTaskStartHandler({
    ...base,
    agent: () => batch.agent,
    launch: launchFor({ model: batch.model, effort: batch.effort }),
    resume: async () => ({
      ok: false as const,
      error: taskToolError('precondition', 'a batch never continues a paused task; the loop resumes it after a ruling')
    })
  })
}

// --- the snapshot ------------------------------------------------------------

type GatheredSnapshot = {
  snapshot: BatchSnapshot
  batchIds: ReadonlySet<string>
  /** The open pull request of each batch task that has one, by task id. */
  openPullRequests: ReadonlyMap<string, number>
}

/** Edges are recorded as Issue references; the eligibility decision names tasks by their task id. */
function edgeTarget(edge: string, byIssue: ReadonlyMap<number, string>): { id: string; issue: number | null } {
  const match = /^#(\d+)$/.exec(edge)
  if (!match) return { id: edge, issue: null }
  const issue = Number(match[1])
  return { id: byIssue.get(issue) ?? edge, issue }
}

function hasRunOnThisHost(run: BatchRunReading): boolean {
  return run.recorded || run.driverLive || run.publishedRound !== null || run.pause !== null
}

/** A run found outside this host: shown as a pause the Principal owes a ruling on, never started. */
function outsideRun(): BatchRunReading {
  return {
    recorded: false,
    driverLive: false,
    publishedRound: null,
    pause: { reason: 'escalation', detail: OUTSIDE_RUN_DETAIL, disposition: 'awaiting_ruling' }
  }
}

export async function gatherBatchSnapshot(batch: BatchRecord, deps: BatchControllerDeps): Promise<GatheredSnapshot> {
  const forge = await deps.readForge(batch, batch.tasks)
  const byIssue = new Map(batch.tasks.map((task) => [task.issue, task.id]))
  const scope = { batch: batch.tranche, repo: deps.repo }
  const outside = new Map<string, number | null>()
  const openPullRequests = new Map<string, number>()

  const tasks: BatchTaskSnapshot[] = batch.tasks.map((task) => {
    const reading = forge.get(task.id) ?? { pullRequest: 'none' as const, remoteBranch: false }
    let run = deps.readRun(task, batch)
    // A branch or an open pull request with no run record here, and no dispatch of this host's own, is another host's run.
    const dispatchedHere = readDispatchClaim(deps.runtimeDir, scope, task.id) !== null
    if (
      !hasRunOnThisHost(run) &&
      !dispatchedHere &&
      reading.pullRequest !== 'merged' &&
      (reading.remoteBranch || reading.pullRequest === 'open')
    ) {
      run = outsideRun()
    }
    if (reading.pullRequest === 'open' && reading.openPullRequest)
      openPullRequests.set(task.id, reading.openPullRequest)
    const targets = [...task.dependsOn, ...task.conflictsWith].map((edge) => edgeTarget(edge, byIssue))
    for (const target of targets) if (!byIssue.has(target.issue ?? -1)) outside.set(target.id, target.issue)
    return {
      id: task.id,
      dependsOn: task.dependsOn.map((edge) => edgeTarget(edge, byIssue).id),
      conflictsWith: task.conflictsWith
        .map((edge) => edgeTarget(edge, byIssue))
        .filter((target) => byIssue.has(target.issue ?? -1))
        .map((target) => target.id),
      pullRequest: reading.pullRequest,
      cancelled: false,
      run
    }
  })

  // A dependency on an Issue the batch does not hold is a closed sibling: merged only when the code host closed it as completed.
  for (const [id, issue] of outside) {
    const merged = issue !== null && (await deps.readOutsideMerged(issue))
    tasks.push({
      id,
      dependsOn: [],
      conflictsWith: [],
      pullRequest: merged ? 'merged' : 'none',
      cancelled: !merged,
      run: NO_RUN
    })
  }
  return {
    snapshot: { capacity: batch.capacity, tasks },
    batchIds: new Set(batch.tasks.map((task) => task.id)),
    openPullRequests
  }
}

/** The decisions for the batch's own tasks, in ascending task number. */
export async function decideTick(batch: BatchRecord, deps: BatchControllerDeps): Promise<BatchDecision[]> {
  return (await decideGathered(await gatherBatchSnapshot(batch, deps))).decisions
}

function decideGathered(gathered: GatheredSnapshot): { decisions: BatchDecision[]; gathered: GatheredSnapshot } {
  const decisions = decideBatch(gathered.snapshot).filter(({ id }) => gathered.batchIds.has(id))
  return { decisions, gathered }
}

// --- the ending --------------------------------------------------------------

/**
 * How the batch ends, or null while it still moves: a task is ready, running or published.
 * A task waiting on a paused or cancelled sibling cannot move, so the batch ends with that
 * pause. Paused outranks cancelled outranks merged.
 */
export function classifyEnding(decisions: readonly BatchDecision[]): BatchEnding | null {
  const kinds = decisions.map(({ disposition }) => disposition.kind)
  if (kinds.some((kind) => kind === 'ready' || kind === 'running' || kind === 'published')) return null
  if (kinds.some((kind) => kind === 'paused')) return 'paused'
  if (kinds.some((kind) => kind === 'cancelled')) return 'cancelled'
  if (kinds.every((kind) => kind === 'merged')) return 'merged'
  return null
}

function stuckDetail(decisions: readonly BatchDecision[]): string {
  return decisions
    .filter(({ disposition }) => disposition.kind !== 'merged')
    .map(({ id, disposition }) => `${id}: ${describeDisposition(disposition)}`)
    .join('; ')
}

export function describeDisposition(disposition: TaskDisposition): string {
  switch (disposition.kind) {
    case 'waiting_dependency':
      return `waiting on ${disposition.unmerged.join(', ')}`
    case 'waiting_conflict':
      return `waiting on conflicting ${disposition.siblings.join(', ')}`
    case 'waiting_capacity':
      return `waiting for capacity (${disposition.inUse}/${disposition.capacity})`
    case 'paused':
      return `paused for the ${disposition.addressee}: ${disposition.reason}${disposition.detail ? ` — ${disposition.detail}` : ''}`
    default:
      return disposition.kind
  }
}

// --- dispatch ----------------------------------------------------------------

export type DispatchOutcome =
  | { task: string; outcome: 'started' }
  | { task: string; outcome: 'already_claimed' }
  | { task: string; outcome: 'held_elsewhere' }
  | { task: string; outcome: 'has_run' }
  | { task: string; outcome: 'refused'; message: string }

export type BatchController = {
  dispatch: (task: BatchTask) => Promise<DispatchOutcome>
  tick: () => Promise<{
    decisions: BatchDecision[]
    dispatched: DispatchOutcome[]
    merges: { task: string; outcome: MergeStepOutcome }[]
  }>
  run: (stop?: AbortSignal) => Promise<number>
}

export function createBatchController(batch: BatchRecord, deps: BatchControllerDeps): BatchController {
  const scope = { batch: batch.tranche, repo: deps.repo }
  const inflight = new Map<string, Promise<DispatchOutcome>>()
  const log = deps.log ?? (() => {})
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  async function dispatchOnce(task: BatchTask): Promise<DispatchOutcome> {
    const lock = acquireDispatchLock(deps.runtimeDir, scope, task.id, deps.isPidAlive)
    if (!lock) return { task: task.id, outcome: 'held_elsewhere' }
    try {
      // Read again under the lock: another batch process may have started the task since the snapshot.
      if (hasRunOnThisHost(deps.readRun(task, batch))) return { task: task.id, outcome: 'has_run' }
      recordDispatchClaim(deps.runtimeDir, deps.repo, batch, task)
      const result = await deps.startHandler({ tranche: batch.tranche, id: task.id }, batchCaller(batch.tranche))
      if (!result.ok) return { task: task.id, outcome: 'refused', message: result.error.message }
      return { task: task.id, outcome: result.result.started ? 'started' : 'already_claimed' }
    } catch (error) {
      return { task: task.id, outcome: 'refused', message: error instanceof Error ? error.message : String(error) }
    } finally {
      lock.release()
    }
  }

  /** One dispatch per task at a time inside this process; the lock holds it across processes. */
  function dispatch(task: BatchTask): Promise<DispatchOutcome> {
    const running = inflight.get(task.id)
    if (running) return running
    const started = dispatchOnce(task).finally(() => inflight.delete(task.id))
    inflight.set(task.id, started)
    return started
  }

  /**
   * The merge step for each published task whose run published a round on this host and whose pull request is open.
   * A task in a Developer or review round reads running, and a task with a pause reads paused: neither is merged.
   */
  async function mergePublished(gathered: GatheredSnapshot, decisions: readonly BatchDecision[]) {
    const merge = deps.merge
    if (!merge) return []
    const byId = new Map(batch.tasks.map((task) => [task.id, task]))
    const runs = new Map(gathered.snapshot.tasks.map((task) => [task.id, task.run]))
    const outcomes: { task: string; outcome: MergeStepOutcome }[] = []
    for (const { id, disposition } of decisions) {
      const task = byId.get(id)
      const pullRequest = gathered.openPullRequests.get(id)
      if (disposition.kind !== 'published' || !task || !pullRequest) continue
      if (runs.get(id)?.publishedRound == null) continue
      outcomes.push({ task: id, outcome: await merge(task, pullRequest) })
    }
    return outcomes
  }

  async function tick() {
    const gathered = await gatherBatchSnapshot(batch, deps)
    const { decisions } = decideGathered(gathered)
    const ready = decisions.filter(({ disposition }) => disposition.kind === 'ready')
    const byId = new Map(batch.tasks.map((task) => [task.id, task]))
    const dispatched = await Promise.all(
      ready.flatMap(({ id }) => {
        const task = byId.get(id)
        return task ? [dispatch(task)] : []
      })
    )
    const merges = await mergePublished(gathered, decisions)
    return { decisions, dispatched, merges }
  }

  async function run(stop?: AbortSignal): Promise<number> {
    const interval = deps.intervalMs ?? DEFAULT_TICK_INTERVAL_MS
    let previous = ''
    while (!stop?.aborted) {
      const { decisions, dispatched, merges } = await tick()
      const mergeLines = merges.map(({ task, outcome }) => `merge ${task}: ${describeMergeOutcome(outcome)}`)
      const summary = [
        ...decisions.map(({ id, disposition }) => `${id}: ${describeDisposition(disposition)}`),
        ...mergeLines
      ].join('\n')
      if (summary !== previous || dispatched.length > 0) {
        log(summary)
        for (const outcome of dispatched) {
          log(`dispatch ${outcome.task}: ${outcome.outcome}${'message' in outcome ? ` — ${outcome.message}` : ''}`)
        }
        previous = summary
      }
      const ending = classifyEnding(decisions)
      if (ending) return BATCH_EXIT[ending]
      // Nothing can move and nothing is waiting on a pause: the plan is stuck on something no run can change.
      const moving = decisions.some(({ disposition }) =>
        ['ready', 'running', 'published', 'waiting_capacity', 'waiting_conflict'].includes(disposition.kind)
      )
      if (
        !moving &&
        !decisions.some(({ disposition }) => disposition.kind === 'paused' || disposition.kind === 'cancelled')
      ) {
        log(`batch cannot move: ${stuckDetail(decisions)}`)
        return BATCH_EXIT.failed
      }
      await sleep(interval)
    }
    return BATCH_EXIT.failed
  }

  return { dispatch, tick, run }
}

// --- this host's run records and the code host --------------------------------

/** What this host's run records say about a task, read the way `task status` reads them. */
export function readRunOnThisHost(task: BatchTask, batch: Pick<BatchRecord, 'tranche'>): BatchRunReading {
  const root = runtimeDirForThisRepo()
  const state = deriveLoopState(root, task.issue, undefined, () =>
    readStartClaim(root, task.issue, { tranche: batch.tranche, id: task.id })
  )
  switch (state.kind) {
    case 'running':
    case 'starting':
      return { recorded: true, driverLive: true, publishedRound: null, pause: null }
    case 'published':
      return { recorded: true, driverLive: false, publishedRound: state.round, pause: null }
    case 'paused':
      return {
        recorded: true,
        driverLive: false,
        publishedRound: null,
        pause: { reason: state.reason, detail: state.detail, disposition: resolvePauseDisposition(task.issue) }
      }
    case 'exited':
      // Continuing an exited run is a restart, which the batch leaves to the Operator.
      return {
        recorded: true,
        driverLive: false,
        publishedRound: null,
        pause: { reason: 'stale_driver', detail: 'the run exited on this host', disposition: 'resolved_resume' }
      }
    default:
      return NO_RUN
  }
}

const execFileAsync = promisify(execFile)
const FORGE_TIMEOUT_MS = 30_000
const FORGE_MAX_BUFFER = 16 * 1024 * 1024

async function gh(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('gh', args, { timeout: FORGE_TIMEOUT_MS, maxBuffer: FORGE_MAX_BUFFER })
  return stdout
}

type ListedPullRequest = { state: string; isCrossRepository?: boolean; number?: number }

/** The number of the task's open pull request from the same repository, when it has one. */
export function openPullRequestOf(listed: readonly ListedPullRequest[]): number | null {
  return listed.find((pr) => pr.isCrossRepository !== true && pr.state === 'OPEN')?.number ?? null
}

/** The state of a task's pull request: merged wins over open, open over closed. Pull requests from forks never count. */
export function pullRequestStateOf(listed: readonly ListedPullRequest[]): BatchPullRequestState {
  const own = listed.filter((pr) => pr.isCrossRepository !== true)
  if (own.some((pr) => pr.state === 'MERGED')) return 'merged'
  if (own.some((pr) => pr.state === 'OPEN')) return 'open'
  return own.length > 0 ? 'closed' : 'none'
}

/** One `git ls-remote` for the tranche's branches, one `gh pr list` per task. */
export function defaultReadForge(repo: BatchScope['repo']): BatchControllerDeps['readForge'] {
  return async (batch, tasks) => {
    const prefix = `refs/heads/task/${batch.tranche}/`
    const remote = execFileSync('git', ['ls-remote', '--heads', 'origin', `${prefix}*`], {
      encoding: 'utf8',
      timeout: FORGE_TIMEOUT_MS
    })
    const branches = new Set(
      remote
        .split('\n')
        .map((line) => line.split('\t')[1])
        .filter((ref): ref is string => ref !== undefined)
    )
    const readings = await Promise.all(
      tasks.map(async (task) => {
        const branch = developerBranchForTask(batch.tranche, task)
        const listed = JSON.parse(
          await gh([
            'pr',
            'list',
            '--repo',
            `${repo.owner}/${repo.repo}`,
            '--head',
            branch,
            '--state',
            'all',
            '--json',
            'state,isCrossRepository,number'
          ])
        ) as ListedPullRequest[]
        const reading: ForgeTaskReading = {
          pullRequest: pullRequestStateOf(listed),
          openPullRequest: openPullRequestOf(listed),
          remoteBranch: branches.has(`refs/heads/${branch}`)
        }
        return [task.id, reading] as const
      })
    )
    return new Map(readings)
  }
}

export function defaultReadOutsideMerged(repo: BatchScope['repo']): BatchControllerDeps['readOutsideMerged'] {
  return async (issue) => {
    const view = JSON.parse(
      await gh(['issue', 'view', String(issue), '--repo', `${repo.owner}/${repo.repo}`, '--json', 'state,stateReason'])
    ) as { state: string; stateReason?: string | null }
    return view.state === 'CLOSED' && view.stateReason === 'COMPLETED'
  }
}

/** The controller over this host's real records, the code host and the shared start handler. */
export function createDefaultBatchController(
  batch: BatchRecord,
  base: { runtimeDir: string; repo: BatchScope['repo'] },
  log: (line: string) => void
): BatchController {
  const mergeDeps = defaultMergeStepDeps(base.repo)
  return createBatchController(batch, {
    ...base,
    merge: (task, pullRequest) => stepMerge(mergeDeps, batch.tranche, task, pullRequest),
    readForge: defaultReadForge(base.repo),
    readOutsideMerged: defaultReadOutsideMerged(base.repo),
    readRun: readRunOnThisHost,
    startHandler: createBatchStartHandler(batch),
    log
  })
}
