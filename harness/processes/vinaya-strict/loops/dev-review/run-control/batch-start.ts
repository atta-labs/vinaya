import type { ForgeTrancheSource } from '@harness/workflow/tools/sources/forge-adapter'
import type { BatchScope } from '@harness/kernel/run-paths'
import { cycleFindings } from '@harness/workflow/tools/plan-draft/check'
import { deriveTranche } from '@harness/workflow/tools/task-contract/derive-tranche'
import {
  AmbiguousBareEdgeError,
  classifyEdge,
  isBareTaskEdge,
  requireTrancheQualifiedEdges
} from '@harness/workflow/tools/task-contract/forge/parse-rationale-deps'
import {
  checkEdgeIdsWholeNumbers,
  checkEdgesInBackticks,
  checkIssueRationale
} from '@harness/workflow/tools/task-contract/issue-validation'
import { resolveDuplicateTasks } from '@harness/workflow/tools/task-contract/forge/list-tasks'
import type { Task } from '@harness/workflow/tools/task-contract/types'
import {
  type BatchIdentity,
  type BatchRecord,
  type BatchTask,
  EVERY_PLAN_BATCH,
  existingBatch,
  readBatchCompletion,
  readBatchRecord,
  recordBatch,
  setAsideBatch
} from './batch-record'

export type BatchStartInput = Omit<BatchIdentity, 'capacity'> & { capacity?: number }
export const DEFAULT_BATCH_CAPACITY = 1
/** How long a start waits between two reads of a list that misses a just-published Issue. */
export const PUBLISHED_ISSUE_PAUSE_MS = 5_000
/** How many further reads follow the first one: with the pause, about one minute. */
export const PUBLISHED_ISSUE_FURTHER_READS = 12

type BatchStartDeps = {
  source: Pick<ForgeTrancheSource, 'getTrancheSnapshot'>
  runtimeDir: string
  repo: BatchScope['repo']
  maxCapacity?: number | undefined
  /** The Issues `vinaya build` has just published: the start waits until the list holds every one of them. */
  publishedIssues?: readonly number[] | undefined
  pause?: (ms: number) => Promise<void>
  onCreated?: (record: BatchRecord) => void
  /** Called once when a start set a completed batch aside and recorded a fresh one. */
  onCompletedBatchSetAside?: (set: {
    completedBatchId: string
    folder: string
    openTasks: number
    batchId: string
  }) => void
}

type OpenTask = Task & { issue: number }
type TrancheSnapshot = Awaited<ReturnType<ForgeTrancheSource['getTrancheSnapshot']>>

export function escapeDiagnostic(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`)
}

export function validatePlan(tranche: string, snapshot: TrancheSnapshot) {
  const { openIssues } = snapshot
  const open = (task: Task): task is OpenTask => task.issue !== null && openIssues.has(task.issue)
  const { tasks, conflicts } = resolveDuplicateTasks(snapshot.tranche.tasks, (issue) => openIssues.has(issue))
  const findings = conflicts.map(
    ({ id, issues }) => `task ${id}: multiple open Issues (${issues.map((issue) => `#${issue}`).join(', ')})`
  )

  const byId = new Map(tasks.map((task) => [task.id, task]))
  const members = snapshot.tranche.tasks.filter((task): task is OpenTask => task.issue !== null)
  const byIssue = new Map(members.map((task) => [`#${task.issue}`, task]))
  for (const issue of openIssues.keys()) {
    if (!byIssue.has(`#${issue}`)) {
      findings.push(`Issue #${issue}: the title does not identify a tranche task. Use [<tranche>] <task-id> — <title>.`)
    }
  }

  const ambiguous = new Set<number>()
  const openTasks = members.filter(open)
  for (const { id, issue, dependsOn, conflictsWith } of openTasks) {
    try {
      requireTrancheQualifiedEdges([...dependsOn, ...conflictsWith], snapshot.milestoneTranchesByIssue.get(issue) ?? [])
    } catch (error) {
      if (!(error instanceof AmbiguousBareEdgeError)) throw error
      ambiguous.add(issue)
      findings.push(`task ${id} (Issue #${issue}): ${error.message}`)
    }
  }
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

  const resolvedEdges = (edges: string[], issue: number): string[] => [
    ...new Set(edges.filter((edge) => !ambiguous.has(issue) || !isBareTaskEdge(edge)).map(issueKeyFor))
  ]

  const graph = deriveTranche(
    {
      ...snapshot.tranche,
      tasks: members.map((task) => ({
        ...task,
        id: `#${task.issue}`,
        dependsOn: open(task) ? resolvedEdges(task.dependsOn, task.issue) : [],
        conflictsWith: open(task) ? resolvedEdges(task.conflictsWith, task.issue) : []
      }))
    },
    new Map()
  )

  for (const { from, to, kind } of graph.unknownEdges) {
    const ref = classifyEdge(to, tranche)
    // An Issue named by its number is a published Issue outside the tranche; it stays on the recorded edge.
    if (ref?.kind === 'issue') continue
    const field = kind === 'depends-on' ? 'Depends-on' : 'Conflicts-with'
    const advice =
      ref?.kind === 'other-tranche' ? `. To name an Issue of another tranche, write its number as #${ref.number}` : ''
    findings.push(
      `task ${byIssue.get(from)?.id} (Issue ${from}): ${field} names ${to}, which tranche ${tranche} does not have${advice}`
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

  for (const { id, issue, rationaleMarkdown } of openTasks) {
    for (const check of [checkIssueRationale, checkEdgeIdsWholeNumbers, checkEdgesInBackticks]) {
      findings.push(...check(rationaleMarkdown).errors.map((error) => `task ${id} (Issue #${issue}): ${error}`))
    }
  }
  return { findings, planned, noOpenTask: openTasks.length === 0 }
}

/** The published Issues the snapshot does not hold, open or closed. */
function unlisted(snapshot: TrancheSnapshot, published: readonly number[]): number[] {
  const listed = new Set([...snapshot.openIssues.keys(), ...snapshot.tranche.tasks.map((task) => task.issue)])
  return published.filter((issue) => !listed.has(issue))
}

/** Read the plan, again after a pause while the list misses a published Issue, up to the limit of further reads. */
async function readPlan(tranche: string, deps: BatchStartDeps) {
  const published = deps.publishedIssues ?? []
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  for (let furtherReads = 0; ; furtherReads++) {
    let snapshot: TrancheSnapshot
    try {
      snapshot = await deps.source.getTrancheSnapshot(tranche)
    } catch (error) {
      throw new Error(escapeDiagnostic(error instanceof Error ? error.message : String(error)))
    }
    const missing = unlisted(snapshot, published)
    if (missing.length === 0 || furtherReads === PUBLISHED_ISSUE_FURTHER_READS) return { snapshot, missing }
    await pause(PUBLISHED_ISSUE_PAUSE_MS)
  }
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
  const scope = { batch: input.tranche, repo: deps.repo }
  // A held record with a completed record beside it is finished: it holds no live slot, whatever options it had.
  const held = readBatchRecord(deps.runtimeDir, scope)
  const completion = held ? readBatchCompletion(deps.runtimeDir, scope) : null
  const completed = held && completion && completion.batchId === held.id ? held : null
  if (!completed) {
    const existing = existingBatch(deps.runtimeDir, deps.repo, identity, capacityError)
    if (existing) return existing
  }
  if (capacityError) throw new Error(capacityError)

  const { snapshot, missing } = await readPlan(input.tranche, deps)
  const { findings, planned, noOpenTask } = validatePlan(input.tranche, snapshot)
  findings.unshift(...missing.map((issue) => `Issue #${issue}: published, but not found in the code host's list`))
  // A completed batch with no open task is not a failure: the controller ends it as completed.
  if (noOpenTask && completed && findings.length === 0) return completed
  if (noOpenTask) findings.push(`tranche ${input.tranche} has no open task Issues`)
  if (findings.length > 0) {
    throw new Error(
      `Cannot start batch for ${escapeDiagnostic(input.tranche)}:\n${findings.map((finding) => `- ${escapeDiagnostic(finding)}`).join('\n')}`
    )
  }
  if (!completed) return recordBatch(deps.runtimeDir, deps.repo, identity, planned, deps.onCreated)

  const { folder } = setAsideBatch(deps.runtimeDir, scope, completed.id)
  const fresh = recordBatch(deps.runtimeDir, deps.repo, identity, planned, deps.onCreated)
  deps.onCompletedBatchSetAside?.({
    completedBatchId: completed.id,
    folder,
    openTasks: planned.length,
    batchId: fresh.id
  })
  return fresh
}

/**
 * Reserve the batch over every plan on this host. Its record starts with no task: each reading of the code host adds
 * the open tasks of every published plan. It never completes, so its options stay as first recorded.
 */
export function startEveryPlanBatch(
  input: Omit<BatchStartInput, 'tranche'>,
  deps: Pick<BatchStartDeps, 'runtimeDir' | 'repo' | 'maxCapacity' | 'onCreated'>
): BatchRecord {
  const capacity = input.capacity ?? DEFAULT_BATCH_CAPACITY
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Batch capacity must be a positive integer.')
  const maxCapacity = deps.maxCapacity ?? DEFAULT_BATCH_CAPACITY
  const capacityError =
    capacity > maxCapacity
      ? `Batch capacity ${capacity} exceeds the configured maximum (batch.maxCapacity = ${maxCapacity}).`
      : undefined
  const identity = { ...input, tranche: EVERY_PLAN_BATCH, capacity }
  const existing = existingBatch(deps.runtimeDir, deps.repo, identity, capacityError)
  if (existing) return existing
  if (capacityError) throw new Error(capacityError)
  return recordBatch(deps.runtimeDir, deps.repo, identity, [], deps.onCreated)
}
