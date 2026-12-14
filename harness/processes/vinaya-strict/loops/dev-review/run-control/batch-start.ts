import type { ForgeTrancheSource } from '../../../tools/sources/forge-adapter'
import type { BatchScope } from '@harness/kernel/run-paths'
import { cycleFindings } from '../../../tools/plan-draft/check'
import { deriveTranche } from '../../../tools/task-contract/derive-tranche'
import { classifyEdge } from '../../../tools/task-contract/forge/parse-rationale-deps'
import {
  checkEdgeIdsWholeNumbers,
  checkEdgesInBackticks,
  checkIssueRationale
} from '../../../tools/task-contract/issue-validation'
import { resolveDuplicateTasks } from '../../../tools/task-contract/forge/list-tasks'
import type { Task } from '../../../tools/task-contract/types'
import { type BatchIdentity, type BatchRecord, type BatchTask, existingBatch, recordBatch } from './batch-record'

export type BatchStartInput = Omit<BatchIdentity, 'capacity'> & { capacity?: number }
export const DEFAULT_BATCH_CAPACITY = 1

type BatchStartDeps = {
  source: Pick<ForgeTrancheSource, 'getTrancheSnapshot'>
  runtimeDir: string
  repo: BatchScope['repo']
  maxCapacity?: number | undefined
}

type OpenTask = Task & { issue: number }

function validatePlan(tranche: string, snapshot: Awaited<ReturnType<ForgeTrancheSource['getTrancheSnapshot']>>) {
  const { openIssues } = snapshot
  const open = (task: Task): task is OpenTask => task.issue !== null && openIssues.has(task.issue)
  const { tasks, conflicts } = resolveDuplicateTasks(snapshot.tranche.tasks, (issue) => openIssues.has(issue))
  const findings = conflicts.map(
    ({ id, issues }) => `task ${id}: multiple open Issues (${issues.map((issue) => `#${issue}`).join(', ')})`
  )

  const byId = new Map(tasks.map((task) => [task.id, task]))
  const members = snapshot.tranche.tasks.filter((task): task is OpenTask => task.issue !== null)
  const byIssue = new Map(members.map((task) => [`#${task.issue}`, task]))
  // Give each published Issue its own graph node, including closed originals
  // of re-cut tasks. Bare task numbers select the current preferred Issue.
  const issueKeyFor = (edge: string): string => {
    const ref = classifyEdge(edge, tranche)
    if (ref?.kind === 'task') {
      const issue = (byId.get(edge) ?? byId.get(String(ref.number)))?.issue
      return issue == null ? edge : `#${issue}`
    }
    if (ref?.kind === 'issue' || (ref?.kind === 'other-tranche' && ref.slug === tranche && ref.viaIssue)) {
      const key = `#${ref.number}`
      return byIssue.has(key) ? key : edge
    }
    return edge
  }

  const graph = deriveTranche(
    {
      ...snapshot.tranche,
      tasks: members.map((task) => ({
        ...task,
        id: `#${task.issue}`,
        dependsOn: open(task) ? [...new Set(task.dependsOn.map(issueKeyFor))] : [],
        conflictsWith: open(task) ? [...new Set(task.conflictsWith.map(issueKeyFor))] : []
      }))
    },
    new Map()
  )

  for (const { from, to, kind } of graph.unknownEdges) {
    const field = kind === 'depends-on' ? 'Depends-on' : 'Conflicts-with'
    findings.push(
      `task ${byIssue.get(from)?.id} (Issue ${from}): ${field} names ${to}, which tranche ${tranche} does not have`
    )
  }

  const planned: BatchTask[] = graph.tasks
    .map(({ task }) => task)
    .filter(open)
    .map(({ id, issue, dependsOn, conflictsWith }) => ({
      id: byIssue.get(id)?.id ?? id,
      issue,
      dependsOn,
      conflictsWith
    }))
  findings.push(
    ...cycleFindings(
      planned.map(({ issue, dependsOn }) => ({ task: `#${issue}`, dependsOnTasks: dependsOn })),
      'tranche',
      (key) => `task ${byIssue.get(key)?.id ?? key}`
    ).map(({ message }) => message)
  )

  const openTasks = snapshot.tranche.tasks.filter(open)
  for (const { id, issue, rationaleMarkdown } of openTasks) {
    for (const check of [checkIssueRationale, checkEdgeIdsWholeNumbers, checkEdgesInBackticks]) {
      findings.push(...check(rationaleMarkdown).errors.map((error) => `task ${id} (Issue #${issue}): ${error}`))
    }
  }
  if (openTasks.length === 0) findings.push(`tranche ${tranche} has no open task Issues`)
  return { findings, planned }
}

/** Validate a published plan and reserve its host-local batch before any task runs. */
export async function startBatch(input: BatchStartInput, deps: BatchStartDeps): Promise<BatchRecord> {
  const capacity = input.capacity ?? DEFAULT_BATCH_CAPACITY
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Batch capacity must be a positive integer.')

  const maxCapacity = deps.maxCapacity ?? DEFAULT_BATCH_CAPACITY
  const capacityError =
    capacity > maxCapacity
      ? `Batch capacity ${capacity} exceeds the configured maximum (batch.maxCapacity = ${maxCapacity}).`
      : undefined
  const identity = { ...input, capacity }
  const existing = existingBatch(deps.runtimeDir, deps.repo, identity, capacityError)
  if (existing) return existing
  if (capacityError) throw new Error(capacityError)

  const snapshot = await deps.source.getTrancheSnapshot(input.tranche)
  const { findings, planned } = validatePlan(input.tranche, snapshot)
  if (findings.length > 0) {
    throw new Error(`Cannot start batch for ${input.tranche}:\n${findings.map((finding) => `- ${finding}`).join('\n')}`)
  }
  return recordBatch(deps.runtimeDir, deps.repo, identity, planned)
}
