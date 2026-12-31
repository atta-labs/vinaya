import { runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import { numbersThatAreNoIssue } from '@harness/workflow/tools/plan-draft/check'
import { createForgeSource } from '@harness/workflow/tools/sources/forge-adapter'
import {
  defaultBatchReadDeps,
  describeDisposition,
  describePublished,
  type EveryPlanDeps,
  type PlanTask,
  gatherBatchSnapshot,
  publishedPullRequest,
  STOPPED_REASON,
  stoppedWithWorkReason,
  workLeftOf
} from './batch-controller'
import { compareTaskIds, decideBatch, type PauseAddressee, roomHold, type TaskDisposition } from './batch-eligibility'
import { defaultMergeStepDeps, inspectMerge, type MergeDecision, type MergeStepDeps } from './batch-merge'
import {
  type BatchRecord,
  type BatchTask,
  EVERY_PLAN_BATCH,
  readBatchCompletion,
  readBatchRecord,
  readDispatchClaim
} from './batch-record'
import { createOtherLoops, createPlanReader, listOpenIssues, type Queue } from './batch-queue'
import { resolveBatchRepo } from './batch-run'
import { noIssueFindings } from './batch-start'

export type BatchStatusRow = {
  /** The task's own plan, in the rows of the batch over every plan. */
  plan?: string
  task: string
  issue: number
  disposition:
    | Exclude<TaskDisposition['kind'], 'published' | 'ready'>
    | 'ready_to_dispatch'
    | ReturnType<typeof describePublished>['kind']
  reason?: string
  addressee?: PauseAddressee
  /** The agent the task runs on: the one its start recorded, else the batch's own. */
  agent: string
  /** The model the task runs on, or `default` when the agent's own configured default applies. */
  model: string
}

/** The agent and model a task started with, from its dispatch claim; a task not yet started shows the batch's own. */
function taskChoice(batch: BatchRecord, deps: { runtimeDir: string; repo: BatchRecord['repo'] }, id: string) {
  let claim: ReturnType<typeof readDispatchClaim> = null
  try {
    claim = readDispatchClaim(deps.runtimeDir, { batch: batch.tranche, repo: deps.repo }, id, true)
  } catch {
    // An unreadable claim shows the batch's own choice.
  }
  if (claim?.agent === undefined) return { agent: batch.agent, model: batch.model ?? 'default' }
  return { agent: claim.agent, model: claim.model ?? 'default' }
}

export function inspectBatchStatusMerge(deps: MergeStepDeps, plan: string, task: BatchTask, pr: number): MergeDecision {
  return inspectMerge(deps, plan, task, pr, deps.readFactoryMode)
}

export async function readBatchRows(
  batch: BatchRecord,
  deps: Parameters<typeof gatherBatchSnapshot>[1],
  inspect: (task: BatchTask, pr: number) => MergeDecision
): Promise<BatchStatusRow[]> {
  const done = readBatchCompletion(deps.runtimeDir, { batch: batch.tranche, repo: deps.repo }, true)
  if (done) {
    return [...done.tasks]
      .sort((a, b) => compareTaskIds(a.id, b.id))
      .map(({ id, issue, outcome }) => ({
        task: id,
        issue,
        ...taskChoice(batch, deps, id),
        disposition: outcome.kind,
        ...(outcome.kind === 'cancelled' ? { reason: cancelReason(outcome.cause) } : {})
      }))
  }

  const { gathered, wrong } = await gatherPastNoIssue(batch, deps)
  const byId = new Map(batch.tasks.map((task) => [task.id, task]))
  const rows = decideBatch(gathered.snapshot).flatMap(({ id, disposition }): BatchStatusRow[] => {
    const task = byId.get(id)
    if (!task) return []
    const own = (task as PlanTask).plan
    const row = {
      ...(own ? { plan: own.tranche } : {}),
      task: own?.number ?? id,
      issue: task.issue,
      ...taskChoice(batch, deps, id)
    }
    switch (disposition.kind) {
      case 'published': {
        const pr = publishedPullRequest(gathered, id)
        let outcome: MergeDecision | undefined
        if (pr !== undefined) {
          try {
            outcome = inspect(task, pr)
          } catch (error) {
            outcome = {
              kind: 'waiting',
              reasons: [`Could not read merge conditions: ${error instanceof Error ? error.message : String(error)}`]
            }
          }
        }
        // A run that ended with its pull request open and still has work on it reads stopped, with that work as its reason.
        const snapshotTask = gathered.snapshot.tasks.find((snapshot) => snapshot.id === id)
        const work = snapshotTask?.run.ended ? workLeftOf(outcome) : undefined
        if (work !== undefined && snapshotTask?.labelHold !== undefined) {
          return [{ ...row, disposition: 'held', reason: snapshotTask.labelHold }]
        }
        const short = work !== undefined ? roomHold(gathered.snapshot) : null
        if (short?.kind === 'held') return [{ ...row, disposition: 'held', reason: short.reason }]
        if (work !== undefined) {
          return [{ ...row, disposition: 'stopped', reason: stoppedWithWorkReason(work) }]
        }
        const view = describePublished(
          outcome?.kind === 'merge' ? { kind: 'ready_to_merge', head: outcome.head } : outcome
        )
        return [{ ...row, disposition: view.kind, ...(view.reason ? { reason: view.reason } : {}) }]
      }
      case 'ready':
        return [{ ...row, disposition: 'ready_to_dispatch' }]
      case 'paused':
        return [
          {
            ...row,
            disposition: 'paused',
            reason: disposition.detail ? `${disposition.reason} — ${disposition.detail}` : disposition.reason,
            addressee: disposition.addressee
          }
        ]
      case 'waiting_dependency':
      case 'waiting_conflict':
      case 'waiting_capacity':
        return [{ ...row, disposition: disposition.kind, reason: describeDisposition(disposition) }]
      case 'held':
        return [{ ...row, disposition: 'held', reason: disposition.reason }]
      case 'stopped':
        return [{ ...row, disposition: 'stopped', reason: STOPPED_REASON }]
      case 'cancelled':
        return [{ ...row, disposition: 'cancelled', reason: cancelReason(gathered.cancelCauses.get(id)) }]
      default:
        return [{ ...row, disposition: disposition.kind }]
    }
  })
  return rows.map((row) => withFindings(row, wrong.get(row.issue)))
}

/**
 * The snapshot of a recorded batch whose edges may name a number that is no Issue: such an edge is set aside for
 * this reading, a dependency on it staying unmet, and its finding is kept by the task's Issue. Any other failed
 * read, and every one of the batch over every plan, is thrown.
 */
async function gatherPastNoIssue(batch: BatchRecord, deps: Parameters<typeof gatherBatchSnapshot>[1]) {
  const wrong = new Map<number, string[]>()
  const planTasks = new Set(batch.tasks.map((task) => task.id))
  let tasks = batch.tasks
  for (;;) {
    try {
      return { gathered: await gatherBatchSnapshot({ ...batch, tasks }, deps, true), wrong }
    } catch (error) {
      if (batch.tranche === EVERY_PLAN_BATCH) throw error
      const numbers = numbersThatAreNoIssue(error)
      const found = noIssueFindings(tasks, numbers, planTasks)
      if (found.length === 0) throw error
      for (const { issue, finding } of found) wrong.set(issue, [...(wrong.get(issue) ?? []), finding])
      const named = new Set(numbers.map((n) => `#${n}`))
      tasks = tasks.map((task) => ({
        ...task,
        dependsOn: task.dependsOn.map((edge) => (named.has(edge) ? `?${edge}` : edge)),
        conflictsWith: task.conflictsWith.filter((edge) => !named.has(edge))
      }))
    }
  }
}

/** A task with a wrong edge shows its findings; one that would otherwise start or wait reads held. */
function withFindings(row: BatchStatusRow, findings: readonly string[] | undefined): BatchStatusRow {
  if (!findings) return row
  const idle = ['ready_to_dispatch', 'waiting_dependency', 'waiting_conflict', 'waiting_capacity'].includes(
    row.disposition
  )
  if (idle) return { ...row, disposition: 'held', reason: findings.join('; ') }
  return { ...row, reason: [...findings, ...(row.reason ? [row.reason] : [])].join('; ') }
}

function cancelReason(cause: 'pause_resolved_as_cancel' | 'issue_closed_as_not_planned' | undefined): string {
  return cause === 'issue_closed_as_not_planned' ? 'Issue closed as not planned' : 'pause resolved as cancel'
}

const labels: Record<BatchStatusRow['disposition'], string> = {
  running: 'running',
  stopped: 'stopped',
  waiting_dependency: 'waiting on dependency',
  waiting_conflict: 'waiting on conflict',
  waiting_capacity: 'waiting on capacity',
  held: 'held',
  paused: 'paused',
  waiting_on_ci: 'waiting on CI',
  waiting_to_merge: 'waiting to merge',
  ready_to_merge: 'ready to merge',
  ready_to_dispatch: 'ready to dispatch',
  merged: 'merged',
  cancelled: 'cancelled'
}

export function renderBatchStatus(rows: readonly BatchStatusRow[], json: boolean, everyPlan = false): string {
  if (json) return JSON.stringify(rows, null, 2)
  const plan = (name: string) => (everyPlan ? [name] : [])
  return renderCells([
    [...plan('Plan'), 'Task', 'Issue', 'Agent', 'Model', 'Disposition', 'Who must act', 'Reason'],
    ...rows.map((row) => [
      ...plan(row.plan ?? ''),
      row.task,
      `#${row.issue}`,
      row.agent,
      row.model,
      labels[row.disposition],
      row.addressee ?? '',
      row.reason ?? ''
    ])
  ])
}

/** Aligned columns, with no control character from any cell. */
function renderCells(raw: readonly (readonly string[])[]): string {
  const cells = raw.map((row) => row.map(printable))
  const widths = (cells[0] ?? []).map((_, i) => Math.max(...cells.map((row) => row[i]?.length ?? 0)))
  return cells
    .map((row) =>
      row
        .map((cell, i) => cell.padEnd(widths[i] ?? 0))
        .join('  ')
        .trimEnd()
    )
    .join('\n')
}

/** The line under the table: the list checks nothing a start checks for itself. */
export const OWN_START_NOTE =
  'A listed task can still be refused by its own start, for example because its text went out of date.'

const printable = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')

/** The list across plans: the table, the line under it, then the unreadable folders and each invalid plan once. */
export function renderPlanTable(queue: Queue): string {
  const table = renderCells([
    ['Plan', 'Task', 'Issue', 'Starts now', 'Why not'],
    ...queue.rows.map((row) => [row.plan, row.task, `#${row.issue}`, row.starts ? 'yes' : 'no', row.reason])
  ])
  const notes = [
    OWN_START_NOTE,
    ...queue.unreadableFolders.map((task) => `Task folder ${task} cannot be read: it counts as a used place.`),
    ...queue.invalidPlans.flatMap(({ plan, findings }) => [
      `Plan ${plan} does not validate:`,
      ...findings.map((finding) => `- ${finding}`)
    ])
  ]
  return [table, ...notes.map(printable)].join('\n')
}

/**
 * The rows of the batch over every plan: every open task of every published plan, and every task it started that is
 * not merged yet. It writes nothing.
 */
export async function readEveryPlanRows(
  batch: BatchRecord,
  deps: Parameters<typeof gatherBatchSnapshot>[1],
  every: EveryPlanDeps,
  inspect: (tranche: string, task: BatchTask, pr: number) => MergeDecision
): Promise<BatchStatusRow[]> {
  const read = async () => {
    const tasks = await every.plans.read(batch.tasks)
    const rows = await readBatchRows(
      { ...batch, tasks },
      { ...deps, otherLoops: every.otherLoops },
      (task: PlanTask, pr) =>
        inspect(task.plan?.tranche ?? batch.tranche, { ...task, id: task.plan?.number ?? task.id }, pr)
    )
    return { tasks, rows }
  }
  let answer: Awaited<ReturnType<typeof read>>
  try {
    answer = await read()
  } catch (error) {
    if (!every.plans.setAside(error)) throw error
    answer = await read()
  }
  const closed = new Set(answer.tasks.filter((task) => task.closed).map((task) => task.issue))
  const scope = { batch: batch.tranche, repo: deps.repo }
  return answer.rows.filter(
    (row) =>
      !closed.has(row.issue) ||
      (row.disposition !== 'merged' &&
        readDispatchClaim(deps.runtimeDir, scope, String(row.issue), true)?.startedAt !== undefined)
  )
}

/** `tranche` null: the batch over every plan. */
export async function batchStatus(tranche: string | null, json: boolean): Promise<string> {
  if (tranche === EVERY_PLAN_BATCH) {
    throw new Error(`The name ${EVERY_PLAN_BATCH} is reserved; run vinaya batch status --all.`)
  }
  const repo = await resolveBatchRepo()
  const runtimeDir = await runtimeDirForRepoAsync(repo)
  const batch = readBatchRecord(runtimeDir, { batch: tranche ?? EVERY_PLAN_BATCH, repo }, true)
  if (!batch) {
    throw new Error(
      tranche === null
        ? 'No batch over every plan has a record on this host.'
        : `No batch record for tranche ${tranche} on this host.`
    )
  }
  const mergeDeps = defaultMergeStepDeps(repo)
  const reads = defaultBatchReadDeps({ runtimeDir, repo })
  const inspect = (plan: string, task: BatchTask, pr: number) => inspectBatchStatusMerge(mergeDeps, plan, task, pr)
  if (tranche === null) {
    const plans = createPlanReader({
      reads,
      listOpenIssues: () => listOpenIssues(repo),
      source: createForgeSource(repo)
    })
    const every = { plans, otherLoops: createOtherLoops(reads) }
    return renderBatchStatus(await readEveryPlanRows(batch, reads, every, inspect), json, true)
  }
  const rows = await readBatchRows(batch, reads, (task, pr) => inspect(tranche, task, pr))
  return renderBatchStatus(rows, json)
}
