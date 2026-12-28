import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import {
  type BatchScope,
  DRIVER_LOCK_FILENAME,
  isSafeRepoSegment,
  runPath,
  tasksExecutionRoot
} from '@harness/kernel/run-paths'
import type { ForgeTrancheSource } from '@harness/workflow/tools/sources/forge-adapter'
import { findTrancheSlug } from '@harness/workflow/tools/task-contract/forge/labels'
import { type BatchReadDeps, describeDisposition, gatherBatchSnapshot, type PlanTask } from './batch-controller'
import {
  type BatchDecision,
  type BatchRunReading,
  type BatchSnapshot,
  type BatchTaskSnapshot,
  decideBatch,
  NO_RUN
} from './batch-eligibility'
import { type BatchRecord, type BatchTask, EVERY_PLAN_BATCH, readUnfinishedBatch } from './batch-record'
import { escapeDiagnostic, validatePlan } from './batch-start'

/**
 * The list across plans: every open task of every published plan of this repository, decided together by the decision
 * a batch of one plan uses, with each task's Issue number as its id, so the oldest Issue is taken first. It reads the
 * code host and this host's records, and writes nothing.
 */

/** The most open Issues one read lists. An answer that reaches it may be incomplete and is refused. */
export const OPEN_ISSUE_LIMIT = 1000

export type OpenIssue = { number: number; labels: readonly { name: string }[]; updatedAt?: string }

/** Every open Issue of the repository in one read that no plan filters. */
export async function listOpenIssues(repo: BatchScope['repo']): Promise<OpenIssue[]> {
  const { stdout } = await promisify(execFile)(
    'gh',
    [
      'issue',
      'list',
      '--repo',
      `${repo.owner}/${repo.repo}`,
      '--state',
      'open',
      '--json',
      'number,labels,updatedAt',
      '--limit',
      String(OPEN_ISSUE_LIMIT)
    ],
    { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }
  )
  return JSON.parse(stdout) as OpenIssue[]
}

export type QueueDeps = {
  reads: BatchReadDeps
  listOpenIssues: () => Promise<readonly OpenIssue[]>
  /** One plan with all its tasks, open and closed, as a batch start reads it. */
  source: Pick<ForgeTrancheSource, 'getTrancheSnapshot'>
}

export type QueueRow = {
  plan: string
  task: string
  issue: number
  starts: boolean
  /** Why the task would not start now; empty when it would. */
  reason: string
}

export type Queue = {
  /** Oldest Issue first. */
  rows: QueueRow[]
  invalidPlans: { plan: string; findings: string[] }[]
  /** Task folders that cannot be read: each counts as a used place. */
  unreadableFolders: number[]
}

type Plan = {
  name: string
  findings: string[]
  unfinishedBatch: { id: string | null } | null
  tasks: ReturnType<typeof validatePlan>['planned']
}

const ISSUE_EDGE = /^#\d+$/

/** A run that uses a place and about which nothing else is known. */
const WORKING: BatchRunReading = { recorded: true, driverLive: true, publishedRound: null, pause: null }

/** Why a plan published under the reserved name of the batch over every plan takes no part. */
const RESERVED_NAME_FINDING = `its name ${EVERY_PLAN_BATCH} is reserved for the batch over every plan`

/** A plan read earlier, kept while none of its open Issues changed. */
type KeptPlan = { seen: string; findings: string[]; tasks: Plan['tasks'] }

async function readPlans(
  deps: QueueDeps,
  listedOpen?: readonly OpenIssue[],
  kept?: Map<string, KeptPlan>
): Promise<Plan[]> {
  const open = listedOpen ?? (await deps.listOpenIssues())
  if (open.length >= OPEN_ISSUE_LIMIT) {
    throw new Error(
      `Cannot list the open tasks: the read of open Issues reached its ${OPEN_ISSUE_LIMIT}-Issue limit, so the list would be incomplete.`
    )
  }
  const names = new Map<string, string[]>()
  for (const issue of open) {
    const name = findTrancheSlug(issue.labels.map((l) => l.name))
    if (name !== null) names.set(name, [...(names.get(name) ?? []), `${issue.number}:${issue.updatedAt ?? ''}`])
  }
  const plans: Plan[] = []
  for (const [name, issues] of [...names].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (name === EVERY_PLAN_BATCH) {
      plans.push({ name, findings: [RESERVED_NAME_FINDING], unfinishedBatch: null, tasks: [] })
      continue
    }
    const seen = issues.sort().join(',')
    let read = kept?.get(name)
    if (read?.seen !== seen) {
      let validated: ReturnType<typeof validatePlan>
      try {
        validated = validatePlan(name, await deps.source.getTrancheSnapshot(name))
      } catch (error) {
        // A plan that cannot be read may hold a conflict nothing else names, so no list is given without it.
        const cause = error instanceof Error ? error.message : String(error)
        throw new Error(escapeDiagnostic(`Cannot read plan ${name}: ${cause}`))
      }
      read = { seen, findings: validated.findings, tasks: validated.planned }
      kept?.set(name, read)
    }
    const safe = isSafeRepoSegment(name)
    plans.push({
      name,
      findings: safe ? [...read.findings] : [...read.findings, 'its name is not a safe plan name'],
      unfinishedBatch: safe ? readUnfinishedBatch(deps.reads.runtimeDir, { batch: name, repo: deps.reads.repo }) : null,
      // Copied: an edge set aside below changes this reading's tasks, never the kept ones.
      tasks: read.tasks.map((task) => ({ ...task }))
    })
  }
  return plans
}

/** The task numbers that have a folder on this host. A folder list that cannot be read throws: places are unknown. */
function taskFolders(runtimeDir: string): number[] {
  try {
    return readdirSync(tasksExecutionRoot(runtimeDir))
      .filter((name) => /^[1-9]\d*$/.test(name))
      .map(Number)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Throws when the task's folder, or the driver lock in it, cannot be read. A missing one is no failure. */
function checkTaskFolder(runtimeDir: string, task: number): void {
  try {
    readdirSync(runPath(runtimeDir, task, { area: 'task' }))
    JSON.parse(readFileSync(runPath(runtimeDir, task, { area: 'task', file: DRIVER_LOCK_FILENAME }), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** A record that stands for no batch: the readers take tasks in one, and nothing stores it. */
function unstoredBatch(repo: BatchScope['repo'], capacity: number, tasks: PlanTask[]): BatchRecord {
  return {
    tranche: '',
    repo,
    agent: 'claude',
    capacity,
    version: 1,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    tasks
  }
}

function planHold(plan: Plan): string | null {
  if (plan.findings.length > 0) return 'its plan does not validate'
  if (!plan.unfinishedBatch) return null
  const { id } = plan.unfinishedBatch
  return id === null
    ? 'held by the batch of its plan, whose record cannot be read'
    : `held by the unfinished batch ${id} of its plan`
}

/** Whether nothing of the task runs or waits here, so a hold of its plan keeps it from starting. */
function isCandidate(task: BatchTaskSnapshot): boolean {
  const { driverLive, publishedRound, pause, stopped, ended } = task.run
  return !driverLive && publishedRound === null && !pause && !stopped && !ended
}

const issueNames = (ids: readonly string[]): string => ids.map((id) => `#${id.replace(/^\??#?/, '')}`).join(', ')

function reasonOf({ disposition }: BatchDecision): string {
  switch (disposition.kind) {
    case 'ready':
      return ''
    case 'waiting_dependency':
      return `waiting on ${issueNames(disposition.unmerged)}`
    case 'waiting_conflict':
      return `waiting on conflicting ${issueNames(disposition.siblings)}`
    case 'published':
      return 'its pull request is published'
    case 'merged':
      return 'its pull request is merged'
    default:
      return describeDisposition(disposition)
  }
}

/** The numbers the code host answered are no Issue: a mistyped edge, or the number of a pull request. */
function numbersThatAreNoIssue(error: unknown): number[] {
  const message = error instanceof Error ? error.message : String(error)
  return [...message.matchAll(/Could not resolve to an Issue with the number of (\d+)/g)].map((m) => Number(m[1]))
}

/**
 * Give each plan that names one of these numbers a finding, and take the number out of what is asked: a dependency on
 * it stays unmet. Returns whether an edge named one, so the read is worth repeating.
 */
function setAsideEdges(plans: readonly Plan[], numbers: readonly number[]): boolean {
  let found = false
  for (const number of numbers) {
    const edge = `#${number}`
    for (const plan of plans) {
      for (const task of plan.tasks) {
        if (!task.dependsOn.includes(edge) && !task.conflictsWith.includes(edge)) continue
        found = true
        plan.findings.push(`task ${task.id} (Issue #${task.issue}): names ${edge}, which is no Issue`)
        task.dependsOn = task.dependsOn.map((named) => (named === edge ? `?${edge}` : named))
        task.conflictsWith = task.conflictsWith.filter((named) => named !== edge)
      }
    }
  }
  return found
}

export async function readQueue(deps: QueueDeps, capacity: number): Promise<Queue> {
  const plans = await readPlans(deps)
  // One request reads every task. It is made again only when it named a number that is no Issue.
  for (;;) {
    try {
      return await decideQueue(deps, capacity, plans)
    } catch (error) {
      if (!setAsideEdges(plans, numbersThatAreNoIssue(error))) throw error
    }
  }
}

/** Every task of the read plans as one batch reads it, with its Issue number as its id, keyed by Issue. */
function listPlanTasks(plans: readonly Plan[]): Map<number, { plan: Plan; task: PlanTask }> {
  const listed = new Map<number, { plan: Plan; task: PlanTask }>()
  for (const plan of plans) {
    const invalid = plan.findings.length > 0
    for (const task of plan.tasks) {
      if (listed.has(task.issue)) continue
      listed.set(task.issue, {
        plan,
        task: {
          id: String(task.issue),
          issue: task.issue,
          // A task of an invalid plan never starts, so only what it conflicts with still matters.
          dependsOn: invalid ? [] : task.dependsOn.map((edge) => (ISSUE_EDGE.test(edge) ? edge : `?${edge}`)),
          conflictsWith: task.conflictsWith.filter((edge) => ISSUE_EDGE.test(edge)),
          plan: { tranche: plan.name, number: task.id, unfinishedBatch: plan.unfinishedBatch !== null }
        }
      })
    }
  }

  return listed
}

/**
 * This host's run records with every task folder checked: one that cannot be read reads as a working run.
 * `addOtherLoops` adds every working loop of this host that the snapshot's own tasks do not already count.
 */
function hostLoops(reads: BatchReadDeps) {
  const folders = taskFolders(reads.runtimeDir)
  const unreadable = new Set<number>()
  for (const folder of folders) {
    try {
      checkTaskFolder(reads.runtimeDir, folder)
    } catch {
      unreadable.add(folder)
    }
  }
  const readRun: BatchReadDeps['readRun'] = (task, batch) => {
    if (unreadable.has(task.issue)) return WORKING
    try {
      return reads.readRun(task, batch)
    } catch {
      unreadable.add(task.issue)
      return WORKING
    }
  }

  // Every other working loop of this host: a task of no listed plan, or one the snapshot holds only as an edge.
  const usesPlace = (run: BatchRunReading) => run.driverLive && !run.pause && run.publishedRound === null
  const addOtherLoops = (
    snapshot: readonly BatchTaskSnapshot[],
    batch: BatchRecord,
    own: ReadonlySet<number>
  ): BatchTaskSnapshot[] => {
    const tasks = new Map(snapshot.map((task) => [task.id, task]))
    for (const folder of new Set([...folders, ...unreadable])) {
      if (own.has(folder)) {
        // A merged or cancelled task takes no place of its own, yet its unreadable folder still counts as one.
        const task = tasks.get(String(folder))
        if (unreadable.has(folder) && task && (task.pullRequest === 'merged' || task.cancelled)) {
          const id = `unreadable-${folder}`
          tasks.set(id, { id, dependsOn: [], conflictsWith: [], pullRequest: 'none', cancelled: false, run: WORKING })
        }
        continue
      }
      const run = readRun({ id: String(folder), issue: folder, dependsOn: [], conflictsWith: [] }, batch)
      if (!unreadable.has(folder) && !usesPlace(run)) continue
      const id = tasks.has(`#${folder}`) ? `#${folder}` : String(folder)
      const edge = tasks.get(id)
      tasks.set(id, {
        id,
        dependsOn: [],
        conflictsWith: [],
        pullRequest: edge?.pullRequest ?? 'none',
        cancelled: false,
        run: unreadable.has(folder) ? WORKING : { ...NO_RUN, ...run }
      })
    }
    return [...tasks.values()]
  }

  return { readRun, unreadable, addOtherLoops }
}

async function decideQueue(deps: QueueDeps, capacity: number, plans: readonly Plan[]): Promise<Queue> {
  const listed = listPlanTasks(plans)
  const { readRun, unreadable, addOtherLoops } = hostLoops(deps.reads)
  const batch = unstoredBatch(
    deps.reads.repo,
    capacity,
    [...listed.values()].map(({ task }) => task)
  )
  const { snapshot } = await gatherBatchSnapshot(batch, { ...deps.reads, readRun }, true)

  const gathered = new Map(snapshot.tasks.map((task) => [task.id, task]))
  for (const [issue, { plan }] of listed) {
    const task = gathered.get(String(issue))
    const hold = planHold(plan)
    if (task && hold !== null && isCandidate(task)) gathered.set(task.id, { ...task, labelHold: hold })
  }
  const counted = addOtherLoops([...gathered.values()], batch, new Set(listed.keys()))
  const tasks = new Map(counted.map((task) => [task.id, task]))

  const decided: BatchSnapshot = { ...snapshot, tasks: [...tasks.values()] }
  const rows = decideBatch(decided).flatMap((decision): QueueRow[] => {
    const entry = listed.get(Number(decision.id))
    if (!entry) return []
    const { plan, task } = entry
    const hold = planHold(plan)
    const snapshotTask = tasks.get(decision.id)
    let reason = reasonOf(decision)
    if (hold !== null && decision.disposition.kind !== 'merged') {
      reason = snapshotTask && isCandidate(snapshotTask) ? hold : `${hold}; ${reason}`
    }
    if (unreadable.has(task.issue)) reason = 'its task folder cannot be read'
    return [
      {
        plan: plan.name,
        task: task.plan?.number ?? task.id,
        issue: task.issue,
        starts: decision.disposition.kind === 'ready' && hold === null,
        reason
      }
    ]
  })

  return {
    rows,
    invalidPlans: plans
      .filter((plan) => plan.findings.length > 0)
      .map((plan) => ({ plan: plan.name, findings: plan.findings })),
    unreadableFolders: [...unreadable].sort((a, b) => a - b)
  }
}

/** The plans as the batch over every plan reads them, at each reading of the code host. It writes nothing. */
export type PlanReader = {
  /**
   * The open tasks of every published plan, then each known task the plans no longer hold: marked closed when its
   * Issue is no longer open. Such a task's plan is asked again whether it has an unfinished batch.
   */
  read: (known: readonly BatchTask[]) => Promise<PlanTask[]>
  /** Takes numbers the code host answered are no Issue out of the next reading's edges; true when a plan named one. */
  setAside: (error: unknown) => boolean
}

export function createPlanReader(deps: QueueDeps, log: (line: string) => void = () => {}): PlanReader {
  const kept = new Map<string, KeptPlan>()
  const noIssue = new Set<number>()
  const told = new Set<string>()
  let named = new Set<number>()
  return {
    async read(known) {
      const open = await deps.listOpenIssues()
      const plans = await readPlans(deps, open, kept)
      named = new Set(
        plans.flatMap((plan) =>
          plan.tasks.flatMap((task) =>
            [...task.dependsOn, ...task.conflictsWith]
              .filter((edge) => ISSUE_EDGE.test(edge))
              .map((edge) => Number(edge.slice(1)))
          )
        )
      )
      setAsideEdges(plans, [...noIssue])
      for (const plan of plans) {
        if (plan.findings.length === 0) continue
        const line = `plan ${plan.name} starts nothing: ${plan.findings.join('; ')}`
        if (!told.has(line)) log(escapeDiagnostic(line))
        told.add(line)
      }
      const listed = listPlanTasks(plans)
      const tasks = [...listed.values()].map(({ plan, task }): PlanTask => {
        const hold = planHold(plan)
        return hold === null || !task.plan ? task : { ...task, plan: { ...task.plan, hold } }
      })
      const openNumbers = new Set(open.map((issue) => issue.number))
      for (const task of known as readonly PlanTask[]) {
        if (listed.has(task.issue) || !task.plan) continue
        const { tranche, number } = task.plan
        const unfinished = readUnfinishedBatch(deps.reads.runtimeDir, { batch: tranche, repo: deps.reads.repo })
        const stillOpen = openNumbers.has(task.issue)
        tasks.push({
          id: task.id,
          issue: task.issue,
          dependsOn: task.dependsOn,
          conflictsWith: task.conflictsWith,
          // An open Issue its plan's reading no longer holds starts nothing until the plan holds it again.
          ...(stillOpen ? {} : { closed: true as const }),
          plan: {
            tranche,
            number,
            unfinishedBatch: unfinished !== null,
            ...(stillOpen ? { hold: 'its plan no longer lists it' } : {})
          }
        })
      }
      return tasks
    },
    setAside(error) {
      const found = numbersThatAreNoIssue(error).filter((number) => !noIssue.has(number) && named.has(number))
      for (const number of found) noIssue.add(number)
      return found.length > 0
    }
  }
}

/** The working loops of this host that take places of the batch over every plan beside its own tasks. */
export function createOtherLoops(
  reads: BatchReadDeps
): (tasks: readonly BatchTaskSnapshot[], batch: BatchRecord) => BatchTaskSnapshot[] {
  return (tasks, batch) => hostLoops(reads).addOtherLoops(tasks, batch, new Set(batch.tasks.map((task) => task.issue)))
}
