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

/** Names one group. Opaque, like `TaskRef`. */
export type GroupRef = string

export type TaskState = 'open' | 'closed'

/** Why a task closed; `null` while it is open or when the tracker records no reason. */
export type TaskCloseReason = 'completed' | 'not_planned'

export type Task = {
  ref: TaskRef
  url: string
  createdAt: string
  updatedAt: string
  title: string
  body: string | null
  state: TaskState
  closeReason: TaskCloseReason | null
  /** The tracker's own word for a close reason that is neither of the two; left out otherwise. */
  otherCloseReason?: string
  /** The login of who wrote the task; left out when the tracker no longer knows it. */
  author?: string
  /** Label names. */
  labels: string[]
  /** The title of the group the task belongs to, or `null` when it belongs to none. */
  group: string | null
  /** The reference of that group, which tells apart groups that share a title; left out when there is none. */
  groupRef?: GroupRef
  /** Login names. */
  assignees: string[]
}

export type TaskComment = {
  ref: CommentRef
  createdAt: string
  body: string
  /** Where a person opens the comment. */
  url: string
  /** The author's login, or `null` when the tracker no longer knows it. */
  author: string | null
}

export type TaskCommentReadOptions = {
  /** Use the login as returned by the provider when applying a legacy allowlist. */
  author?: 'provider'
  /** Keep the existing cancel path's fallback when a provider reports a throttle. */
  fallbackOnThrottle?: boolean
}

export type Label = {
  name: string
  color: string | null
  description: string | null
}

/** A set of tasks the tracker groups under one title. */
export type Group = {
  ref: GroupRef
  title: string
  description: string | null
  state: TaskState
  url: string
}

export type NewGroup = { title: string; description?: string | null }
export type GroupUpdate = Partial<NewGroup> & { state?: TaskState }

export type LabelTaskCount = { name: string; open: number; total: number }
export type LabelEvent = { label: string; actor: string | null; at: string | null }

/** Which tasks `listTasks` returns. A task must carry every label named. */
export type TaskQuery = {
  labels?: string[]
  /** The title of the group. */
  group?: string
  /** The group itself. An adapter rejects a reference it does not know. */
  groupRef?: GroupRef
  /** Leave every task's `body` `null`, so a large list costs less to hold. */
  omitBody?: boolean
  /** A phrase in the title, body or comments. Callers verify search hits. */
  text?: string
  /** Defaults to `open`. */
  state?: TaskState | 'all'
  /** At most this many matching tasks, the first in the adapter's order. No page past the one that fills it is read. */
  limit?: number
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
 * Named label changes apply after any replacement, removing before adding.
 */
export type TaskUpdate = {
  title?: string
  body?: string | null
  labels?: string[]
  addLabels?: string[]
  removeLabels?: string[]
  state?: TaskState
  closeReason?: TaskCloseReason | null
  group?: string | null
  /** Moves the task into the group of this reference, which tells apart groups that share a title. Never with `group`. */
  groupRef?: GroupRef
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
  'countTasksByLabel',
  'listLabelEvents',
  'listMentions',
  'listGroups',
  'getGroup',
  'createGroup',
  'updateGroup',
  'deleteGroup',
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
  listComments(ref: TaskRef, options?: TaskCommentReadOptions): Promise<TaskComment[]>
  /** Throws `TrackerError` when the task does not exist. */
  postComment(ref: TaskRef, body: string): Promise<TaskComment>
  /** Throws `TrackerError` when the task or the comment does not exist. */
  editComment(ref: TaskRef, comment: CommentRef, body: string): Promise<TaskComment>
  listLabels(): Promise<Label[]>
  /** Returns the label of that name, creating it first when absent; an existing label is left as it is. */
  ensureLabel(label: NewLabel): Promise<Label>
  countTasksByLabel(prefix: string): Promise<LabelTaskCount[]>
  /** Label additions, oldest first. Throws when the history cannot be read. */
  listLabelEvents(ref: TaskRef): Promise<LabelEvent[]>
  /**
   * The other tasks, open and closed, that mention this one, each once. Throws `TrackerError` when the task does not
   * exist or its mentions cannot be read.
   */
  listMentions(ref: TaskRef): Promise<Task[]>
  listGroups(): Promise<Group[]>
  getGroup(ref: GroupRef): Promise<Group | null>
  createGroup(group: NewGroup): Promise<Group>
  updateGroup(ref: GroupRef, update: GroupUpdate): Promise<Group>
  deleteGroup(ref: GroupRef): Promise<void>
  /** The login the tracker knows the caller by. */
  authenticatedUser(): Promise<string>
}
