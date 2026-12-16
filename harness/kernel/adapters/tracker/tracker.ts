/**
 * The tracker contract: what the kernel asks of any place that keeps tasks.
 *
 * Every operation is asynchronous, so an adapter may reach a tracker over the
 * network. A task is named by a `TaskRef`, an opaque string the adapter
 * renders and no caller parses. The contract names no vendor and holds no
 * marker, label convention or brief logic: those belong to the callers. The
 * durable statement of every rule is `tracker.md`, beside this file.
 */

/** Names one task. Opaque: only the adapter that made it knows how it reads. */
export type TaskRef = string

/** Names one comment of one task. Opaque, like `TaskRef`. */
export type CommentRef = string

export type TaskState = 'open' | 'closed'

/** Why a task closed; `null` while it is open or when the tracker records no reason. */
export type TaskCloseReason = 'completed' | 'not_planned'

export type Task = {
  ref: TaskRef
  title: string
  body: string | null
  state: TaskState
  closeReason: TaskCloseReason | null
  /** Label names. */
  labels: string[]
  /** The title of the group the task belongs to, or `null` when it belongs to none. */
  group: string | null
  /** Login names. */
  assignees: string[]
}

export type TaskComment = {
  ref: CommentRef
  body: string
  /** Where a person opens the comment. */
  url: string
  /** The author's login, or `null` when the tracker no longer knows it. */
  author: string | null
}

export type Label = {
  name: string
  color: string | null
  description: string | null
}

/** A set of tasks the tracker groups under one title. */
export type Group = {
  title: string
  state: TaskState
}

/** Which tasks `listTasks` returns. A task must carry every label named. */
export type TaskQuery = {
  labels?: string[]
  /** Defaults to `open`. */
  state?: TaskState | 'all'
}

export type NewTask = {
  title: string
  body?: string | null
  labels?: string[]
  group?: string | null
  assignees?: string[]
}

/**
 * The fields to change; a field left out stays as it is. `labels` and
 * `assignees` replace the whole list. `closeReason` applies only when `state`
 * is `closed` and is ignored otherwise.
 */
export type TaskUpdate = {
  title?: string
  body?: string | null
  labels?: string[]
  state?: TaskState
  closeReason?: TaskCloseReason | null
  group?: string | null
  assignees?: string[]
}

export type NewLabel = {
  name: string
  color?: string | null
  description?: string | null
}

/** Every operation of the contract, in the order the contract document states them. */
export const TRACKER_OPERATIONS = [
  'getTask',
  'listTasks',
  'createTask',
  'updateTask',
  'listComments',
  'postComment',
  'editComment',
  'listLabels',
  'ensureLabel',
  'listGroups',
  'authenticatedUser'
] as const

export type TrackerOperation = (typeof TRACKER_OPERATIONS)[number]

/** A tracker call that could not complete. It names the operation, so a failure is never an empty result. */
export class TrackerError extends Error {
  readonly operation: TrackerOperation

  constructor(operation: TrackerOperation, message: string, options?: { cause?: unknown }) {
    super(`${operation}: ${message}`, options)
    this.name = 'TrackerError'
    this.operation = operation
  }
}

export interface Tracker {
  /** The task, or `null` when the tracker has no such task. A read that could not complete throws `TrackerError`. */
  getTask(ref: TaskRef): Promise<Task | null>
  listTasks(query?: TaskQuery): Promise<Task[]>
  createTask(task: NewTask): Promise<Task>
  /** Throws `TrackerError` when the task does not exist. */
  updateTask(ref: TaskRef, update: TaskUpdate): Promise<Task>
  /** Oldest first. Throws `TrackerError` when the task does not exist. */
  listComments(ref: TaskRef): Promise<TaskComment[]>
  /** Throws `TrackerError` when the task does not exist. */
  postComment(ref: TaskRef, body: string): Promise<TaskComment>
  /** Throws `TrackerError` when the task or the comment does not exist. */
  editComment(ref: TaskRef, comment: CommentRef, body: string): Promise<TaskComment>
  listLabels(): Promise<Label[]>
  /** Returns the label of that name, creating it first when absent; an existing label is left as it is. */
  ensureLabel(label: NewLabel): Promise<Label>
  listGroups(): Promise<Group[]>
  /** The login the tracker knows the caller by. */
  authenticatedUser(): Promise<string>
}
