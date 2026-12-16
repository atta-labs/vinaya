import {
  type CommentRef,
  type Group,
  type Label,
  type NewLabel,
  type NewTask,
  type Task,
  type TaskComment,
  type TaskQuery,
  type TaskRef,
  type TaskUpdate,
  type Tracker,
  TrackerError,
  type TrackerOperation
} from './tracker'

export type MemoryTrackerOptions = {
  /** The login `authenticatedUser` answers. Defaults to `memory-user`. */
  user?: string
  /** Groups the tracker starts with; the contract has no group writes. */
  groups?: Group[]
  /** Labels the tracker starts with. */
  labels?: NewLabel[]
  /**
   * Test-only fault injection: an operation named here rejects with a `TrackerError`
   * carrying this message. It is no part of the contract, and the conformance cases never use it.
   */
  faults?: Partial<Record<TrackerOperation, string>>
}

type StoredTask = Task & { comments: TaskComment[] }

const copyTask = ({ comments: _comments, ...task }: StoredTask): Task => ({
  ...task,
  labels: [...task.labels],
  assignees: [...task.assignees]
})

/** A tracker that keeps everything in memory: no network call, no child process. */
export function createMemoryTracker(options: MemoryTrackerOptions = {}): Tracker {
  const user = options.user ?? 'memory-user'
  const tasks = new Map<TaskRef, StoredTask>()
  const labels = new Map<string, Label>()
  const groups: Group[] = (options.groups ?? []).map((group) => ({ ...group }))
  let nextTask = 1
  let nextComment = 1

  const toLabel = (label: NewLabel): Label => ({
    name: label.name,
    color: label.color ?? null,
    description: label.description ?? null
  })
  for (const label of options.labels ?? []) labels.set(label.name, toLabel(label))

  const guard = (operation: TrackerOperation): void => {
    const fault = options.faults?.[operation]
    if (fault !== undefined) throw new TrackerError(operation, fault)
  }
  const need = (operation: TrackerOperation, ref: TaskRef): StoredTask => {
    const task = tasks.get(ref)
    if (!task) throw new TrackerError(operation, `no task ${ref}`)
    return task
  }
  const checkGroup = (operation: TrackerOperation, group: string | null | undefined): void => {
    if (group != null && !groups.some((known) => known.title === group)) {
      throw new TrackerError(operation, `no group ${group}`)
    }
  }
  const ensureLabels = (names: string[]): void => {
    for (const name of names) if (!labels.has(name)) labels.set(name, toLabel({ name }))
  }

  return {
    async getTask(ref) {
      guard('getTask')
      const task = tasks.get(ref)
      return task ? copyTask(task) : null
    },
    async listTasks(query: TaskQuery = {}) {
      guard('listTasks')
      const state = query.state ?? 'open'
      return [...tasks.values()]
        .filter((task) => state === 'all' || task.state === state)
        .filter((task) => (query.labels ?? []).every((name) => task.labels.includes(name)))
        .map(copyTask)
    },
    async createTask(input: NewTask) {
      guard('createTask')
      checkGroup('createTask', input.group)
      const ref = `memory-${nextTask++}`
      const task: StoredTask = {
        ref,
        title: input.title,
        body: input.body ?? null,
        state: 'open',
        closeReason: null,
        labels: [...(input.labels ?? [])],
        group: input.group ?? null,
        assignees: [...(input.assignees ?? [])],
        comments: []
      }
      ensureLabels(task.labels)
      tasks.set(ref, task)
      return copyTask(task)
    },
    async updateTask(ref, update: TaskUpdate) {
      guard('updateTask')
      const task = need('updateTask', ref)
      checkGroup('updateTask', update.group)
      if (update.title !== undefined) task.title = update.title
      if (update.body !== undefined) task.body = update.body
      if (update.labels !== undefined) {
        task.labels = [...update.labels]
        ensureLabels(task.labels)
      }
      if (update.group !== undefined) task.group = update.group
      if (update.assignees !== undefined) task.assignees = [...update.assignees]
      if (update.state !== undefined) {
        task.state = update.state
        task.closeReason = update.state === 'closed' ? (update.closeReason ?? null) : null
      }
      return copyTask(task)
    },
    async listComments(ref) {
      guard('listComments')
      return need('listComments', ref).comments.map((comment) => ({ ...comment }))
    },
    async postComment(ref, body) {
      guard('postComment')
      const task = need('postComment', ref)
      const id: CommentRef = `${ref}/comment-${nextComment++}`
      const comment: TaskComment = { ref: id, body, url: `memory://${id}`, author: user }
      task.comments.push(comment)
      return { ...comment }
    },
    async editComment(ref, commentRef, body) {
      guard('editComment')
      const comment = need('editComment', ref).comments.find((c) => c.ref === commentRef)
      if (!comment) throw new TrackerError('editComment', `no comment ${commentRef} on task ${ref}`)
      comment.body = body
      return { ...comment }
    },
    async listLabels() {
      guard('listLabels')
      return [...labels.values()].map((label) => ({ ...label }))
    },
    async ensureLabel(label) {
      guard('ensureLabel')
      const known = labels.get(label.name)
      if (known) return { ...known }
      const made = toLabel(label)
      labels.set(made.name, made)
      return { ...made }
    },
    async listGroups() {
      guard('listGroups')
      return groups.map((group) => ({ ...group }))
    },
    async authenticatedUser() {
      guard('authenticatedUser')
      return user
    }
  }
}
