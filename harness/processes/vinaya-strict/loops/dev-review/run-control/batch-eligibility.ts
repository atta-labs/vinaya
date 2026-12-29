import type { PauseReason } from '@harness/workflow/tools/dev-review-policy/types'
import { describeShortages, judgeRoom, type RoomAmount, type RoomReading } from './free-space'
import type { PauseDisposition } from './start'

/**
 * The batch's eligibility decision: one snapshot in, one disposition per task
 * out. The decision is pure. It reads no clock, file or network, launches
 * nothing and writes nothing; the caller gathers the snapshot from the code
 * host and from this host's run records.
 */

/** The state of a task's pull request as the code host reports it. */
export type BatchPullRequestState = 'none' | 'open' | 'closed' | 'merged'

/** Who must act on a paused task. */
export type PauseAddressee = 'principal' | 'operator'

/** The pause a task's run is held in, already past any later publication that superseded it. */
export type BatchPauseReading = {
  reason: PauseReason
  detail?: string
  disposition: PauseDisposition
  /** The batch's own held start refusal, not a loop pause: the batch starts the task again once an input changes. */
  startRefused?: true
}

/**
 * What this host's run records say about a task.
 *
 * `driverLive` is a live driver or an accepted start still coming up. Beside a
 * `pause`, it is a run that waits for a person and goes on after the answer. It
 * never outranks `publishedRound`: the Engine runner stays alive after publication to
 * watch the pull request, so a live driver beside a published round is a
 * published task, not a running one. `pause` is null when no pause holds the
 * run or a later publication superseded it.
 */
export type BatchRunReading = {
  recorded: boolean
  driverLive: boolean
  publishedRound: number | null
  pause: BatchPauseReading | null
  /** Time of an on-host pause record, when available. */
  pausedAt?: string | undefined
  /** Start time of the newest driver lock on this host, when one exists. */
  driverStartedAt?: string | undefined
  /** The run's Engine checkpoint is unfinished and no process of it is alive: a run to continue, not a live one. */
  stopped?: true
  /** A start is coming up and no driver has shown: the task reads running, and has no run yet. */
  comingUp?: true
  /**
   * The task's pull request is open, its Engine run on this host was not cancelled, and no process of it is alive: the
   * merge step judges the pull request, as it does a published task's, and says whether the run has work left on it.
   */
  ended?: true
}

export const NO_RUN: BatchRunReading = { recorded: false, driverLive: false, publishedRound: null, pause: null }

export type BatchTaskSnapshot = {
  id: string
  dependsOn: readonly string[]
  conflictsWith: readonly string[]
  pullRequest: BatchPullRequestState
  /** The Principal closed the Issue by hand and the dispatch gate recognizes it as merged. */
  handClosedMerged?: boolean
  cancelled: boolean
  /** Set when the task's Issue carries the blocked label: why no run of it starts or is continued. */
  labelHold?: string
  run: BatchRunReading
}

export type BatchSnapshot = {
  capacity: number
  /** Set while this computer is paused: who paused it, when and why. No task starts. */
  hostPause?: string
  /** This computer's free disk space and memory, and the starts that count as recent. Absent: room is not checked. */
  room?: { reading: RoomReading; recentStarts: number }
  tasks: readonly BatchTaskSnapshot[]
}

export type TaskDisposition =
  | { kind: 'ready' }
  | { kind: 'running' }
  | { kind: 'stopped'; reason?: string }
  | { kind: 'waiting_dependency'; unmerged: string[] }
  | { kind: 'waiting_conflict'; siblings: string[] }
  | { kind: 'waiting_capacity'; inUse: number; capacity: number }
  /**
   * A task that would start or be continued, held by the pause of this computer, by its Issue's blocked label, or by
   * too little room, when `short` names the amounts.
   */
  | { kind: 'held'; reason: string; short?: RoomAmount[] }
  | {
      kind: 'paused'
      reason: PauseReason
      detail?: string
      addressee: PauseAddressee
      startRefused?: true
      /** A live run holds the pause and goes on by itself after the answer. */
      driverLive?: true
      /** The pause's time, when a live run holds it: a second pause reads as another one. */
      pausedAt?: string | undefined
    }
  | { kind: 'published' }
  | { kind: 'merged' }
  | { kind: 'cancelled' }

export type BatchDecision = { id: string; disposition: TaskDisposition }

const TASK_NUMBER = /^\d+$/

/** Ascending task number; a non-numeric id sorts after the numbers, by text. */
export function compareTaskIds(a: string, b: string): number {
  const aNumeric = TASK_NUMBER.test(a)
  const bNumeric = TASK_NUMBER.test(b)
  if (aNumeric && bNumeric) return Number(a) - Number(b)
  if (aNumeric) return -1
  if (bNumeric) return 1
  return a < b ? -1 : a > b ? 1 : 0
}

function isMerged(task: BatchTaskSnapshot): boolean {
  return task.pullRequest === 'merged' || task.handClosedMerged === true
}

/** A pause resolved as cancel is a cancellation, whatever the cancelled flag says. */
function isCancelled(task: BatchTaskSnapshot): boolean {
  return task.cancelled || task.run.pause?.disposition === 'resolved_cancel'
}

/** The seat a pause waits on: the Principal owes a ruling; every other pause continues through the Operator. */
export function pauseAddressee(disposition: PauseDisposition): PauseAddressee {
  return disposition === 'awaiting_ruling' ? 'principal' : 'operator'
}

/** A sibling occupies its collision domain while its pull request is open or a run on this host exists. */
function occupiesCollisionDomain(task: BatchTaskSnapshot): boolean {
  if (isMerged(task)) return false
  if (task.pullRequest === 'open') return true
  if (isCancelled(task)) return false
  // A held task with no run going takes no place: the task it conflicts with can start.
  const going = task.run.driverLive || task.run.publishedRound !== null || task.run.pause !== null
  if (task.labelHold !== undefined && !going) return false
  const { recorded, driverLive, publishedRound, pause } = task.run
  return recorded || driverLive || publishedRound !== null || pause !== null
}

/** The disposition a task holds regardless of siblings and capacity, or null when it is a start candidate. */
function settledDisposition(task: BatchTaskSnapshot): TaskDisposition | null {
  if (isMerged(task)) return { kind: 'merged' }
  if (isCancelled(task)) return { kind: 'cancelled' }
  const { pause, publishedRound, driverLive } = task.run
  if (pause) {
    return {
      kind: 'paused',
      reason: pause.reason,
      detail: pause.detail,
      addressee: pauseAddressee(pause.disposition),
      ...(pause.startRefused ? { startRefused: true as const } : {}),
      ...(driverLive ? { driverLive: true as const, pausedAt: task.run.pausedAt } : {})
    }
  }
  if (publishedRound !== null) return { kind: 'published' }
  if (driverLive) return { kind: 'running' }
  // A run that ended with its pull request open is judged by the merge step like a published task: it holds no slot,
  // and its pull request keeps its conflicting siblings waiting.
  if (task.run.ended && task.pullRequest === 'open') return { kind: 'published' }
  // A run with no live process keeps its slot and its conflict; with an open pull request it reads as it always did.
  if (task.run.stopped) {
    if (task.pullRequest === 'open') return { kind: 'running' }
    return task.labelHold === undefined ? { kind: 'stopped' } : { kind: 'held', reason: task.labelHold }
  }
  // An open pull request with no run on this host belongs to a run elsewhere: published work, not a start.
  if (task.pullRequest === 'open') return { kind: 'published' }
  return null
}

/**
 * Why one more start has no room, after `startsTaken` others of this reading, or null when it has. A paused computer
 * is shown as the pause, never as too little room.
 */
export function roomHold(snapshot: BatchSnapshot, startsTaken = 0): TaskDisposition | null {
  const { room } = snapshot
  if (!room || snapshot.hostPause !== undefined) return null
  const short = judgeRoom(room.reading, room.recentStarts + startsTaken)
  if (short.length === 0) return null
  return { kind: 'held', reason: `too little room: ${describeShortages(short)}`, short: short.map((s) => s.amount) }
}

/**
 * Give every task in the snapshot exactly one disposition.
 *
 * A candidate is ready only when every Depends-on task is merged, no
 * Conflicts-with sibling occupies its collision domain, and a capacity slot is
 * free. Only running and stopped tasks hold a slot; paused and published tasks do not.
 * A candidate whose Issue carries the blocked label, with no unmet dependency or conflict, is held: it takes no slot
 * and keeps no sibling waiting. A stopped task with the label is held the same way.
 * While this computer is paused a candidate with no unmet dependency or conflict is held instead, and takes no slot.
 * So is one the computer has no room for, and a stopped run it has no room to continue; each candidate taken in this
 * reading raises what the next one needs.
 * Candidates are taken in ascending task number, and a candidate that conflicts
 * with one already taken waits on it. The result is in ascending task number.
 */
export function decideBatch(snapshot: BatchSnapshot): BatchDecision[] {
  const tasks = [...snapshot.tasks].sort((a, b) => compareTaskIds(a.id, b.id))
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const conflictPairs = new Set<string>()
  for (const task of tasks) {
    for (const other of task.conflictsWith) {
      conflictPairs.add(`${task.id}|${other}`)
      conflictPairs.add(`${other}|${task.id}`)
    }
  }
  const conflicts = (a: string, b: string): boolean => a !== b && conflictPairs.has(`${a}|${b}`)

  const settled = new Map<string, TaskDisposition>()
  for (const task of tasks) {
    const disposition = settledDisposition(task)
    if (disposition) settled.set(task.id, disposition)
  }
  // A stopped run is continued only where it may run again: while it was held by its label, a conflicting task may
  // have started and taken the place it left. Among stopped runs, the lower task number is continued first.
  const stopped = new Set(tasks.filter((task) => settled.get(task.id)?.kind === 'stopped').map((task) => task.id))
  const continuing = new Set<string>()
  let going = tasks.filter((task) => settled.get(task.id)?.kind === 'running').length
  for (const task of tasks) {
    if (!stopped.has(task.id)) continue
    const siblings = tasks
      .filter((other) => conflicts(task.id, other.id) && occupiesCollisionDomain(other))
      .filter((other) => !stopped.has(other.id) || continuing.has(other.id))
      .map((other) => other.id)
    const short = siblings.length > 0 ? null : roomHold(snapshot)
    if (siblings.length > 0) settled.set(task.id, { kind: 'waiting_conflict', siblings })
    else if (short) settled.set(task.id, short)
    else if (going >= snapshot.capacity) {
      settled.set(task.id, { kind: 'waiting_capacity', inUse: going, capacity: snapshot.capacity })
    } else {
      continuing.add(task.id)
      going += 1
    }
  }

  // A stopped run that waits takes no slot: nothing of it runs.
  const inUse = tasks.filter((task) => {
    const kind = settled.get(task.id)?.kind
    return kind === 'running' || kind === 'stopped'
  }).length
  let free = Math.max(0, snapshot.capacity - inUse)
  const taken: string[] = []
  let ready = 0

  return tasks.map((task): BatchDecision => {
    const disposition = settled.get(task.id)
    if (disposition) return { id: task.id, disposition }

    const unmerged = [...new Set(task.dependsOn)]
      .filter((dep) => {
        const target = byId.get(dep)
        return !target || !isMerged(target)
      })
      .sort(compareTaskIds)
    if (unmerged.length > 0) return { id: task.id, disposition: { kind: 'waiting_dependency', unmerged } }

    const blocking = tasks
      .filter((other) => conflicts(task.id, other.id) && occupiesCollisionDomain(other))
      .map((other) => other.id)
    const raced = taken.filter((id) => conflicts(task.id, id))
    const siblings = [...new Set([...blocking, ...raced])].sort(compareTaskIds)
    if (siblings.length > 0) return { id: task.id, disposition: { kind: 'waiting_conflict', siblings } }

    // Not taken: a task held by its own label blocks no conflicting task.
    if (task.labelHold !== undefined) return { id: task.id, disposition: { kind: 'held', reason: task.labelHold } }

    if (snapshot.hostPause !== undefined) {
      taken.push(task.id)
      return { id: task.id, disposition: { kind: 'held', reason: snapshot.hostPause } }
    }

    const short = roomHold(snapshot, ready)
    if (short) {
      taken.push(task.id)
      return { id: task.id, disposition: short }
    }

    if (free <= 0) {
      return {
        id: task.id,
        disposition: { kind: 'waiting_capacity', inUse: inUse + ready, capacity: snapshot.capacity }
      }
    }
    free -= 1
    ready += 1
    taken.push(task.id)
    return { id: task.id, disposition: { kind: 'ready' } }
  })
}
