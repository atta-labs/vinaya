import { runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import {
  defaultBatchReadDeps,
  describeDisposition,
  describePublished,
  gatherBatchSnapshot,
  publishedPullRequest,
  STOPPED_REASON,
  stoppedWithWorkReason,
  workLeftOf
} from './batch-controller'
import { compareTaskIds, decideBatch, type PauseAddressee, roomHold, type TaskDisposition } from './batch-eligibility'
import { defaultMergeStepDeps, inspectMerge, type MergeDecision } from './batch-merge'
import {
  type BatchRecord,
  type BatchTask,
  readBatchCompletion,
  readBatchRecord,
  readDispatchClaim
} from './batch-record'
import type { Queue } from './batch-queue'
import { resolveBatchRepo } from './batch-run'

export type BatchStatusRow = {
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

  const gathered = await gatherBatchSnapshot(batch, deps, true)
  const byId = new Map(batch.tasks.map((task) => [task.id, task]))
  return decideBatch(gathered.snapshot).flatMap(({ id, disposition }): BatchStatusRow[] => {
    const task = byId.get(id)
    if (!task) return []
    const row = {
      task: id,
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

export function renderBatchStatus(rows: readonly BatchStatusRow[], json: boolean): string {
  if (json) return JSON.stringify(rows, null, 2)
  return renderCells([
    ['Task', 'Issue', 'Agent', 'Model', 'Disposition', 'Who must act', 'Reason'],
    ...rows.map((row) => [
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

export async function batchStatus(tranche: string, json: boolean): Promise<string> {
  const repo = await resolveBatchRepo()
  const runtimeDir = await runtimeDirForRepoAsync(repo)
  const batch = readBatchRecord(runtimeDir, { batch: tranche, repo }, true)
  if (!batch) throw new Error(`No batch record for tranche ${tranche} on this host.`)
  const mergeDeps = defaultMergeStepDeps(repo)
  const rows = await readBatchRows(batch, defaultBatchReadDeps({ runtimeDir, repo }), (task, pr) =>
    inspectMerge(mergeDeps, tranche, task, pr, false)
  )
  return renderBatchStatus(rows, json)
}
