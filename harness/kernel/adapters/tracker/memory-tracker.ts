import {
  type CommentRef,
  type Group,
  type GroupRef,
  type LabelEvent,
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
  /** Groups the tracker starts with. */
  groups?: Array<Pick<Group, 'title' | 'state'> & Partial<Pick<Group, 'description'>>>
  /** Labels the tracker starts with. */
  labels?: NewLabel[]
  /** Clock used for task and comment timestamps. */
  now?: () => string
  /** Optional reference format for callers that present a vendor's own numbers. */
  reference?: (kind: 'task' | 'group', sequence: number) => string
  /**
   * Test-only fault injection: an operation named here rejects with a `TrackerError`
   * carrying this message. It is no part of the contract, and the conformance cases never use it.
   */
  faults?: Partial<Record<TrackerOperation, string>>
}

type StoredTask = Omit<Task, 'group' | 'groupRef'> & {
  groupRef: GroupRef | null
  comments: TaskComment[]
  events: LabelEvent[]
}

/** A tracker that keeps everything in memory: no network call, no child process. */
export function createMemoryTracker(options: MemoryTrackerOptions = {}): Tracker {
  const user = options.user ?? 'memory-user'
  const tasks = new Map<TaskRef, StoredTask>()
  const labels = new Map<string, Label>()
  const groups = new Map<GroupRef, Group>()
  let nextGroup = 1
  let nextTask = 1
  let nextComment = 1
  const now = options.now ?? (() => new Date().toISOString())

  const addGroup = (title: string, description: string | null, state: Group['state']): Group => {
    const sequence = nextGroup++
    const ref = options.reference?.('group', sequence) ?? `memory-group-${sequence}`
    const group = { ref, title, description: description || null, state, url: `memory://${ref}` }
    groups.set(ref, group)
    return group
  }
  for (const group of options.groups ?? []) addGroup(group.title, group.description ?? null, group.state)

  const toLabel = (label: NewLabel): Label => ({
    name: label.name,
    color: label.color ?? null,
    description: label.description ?? null
  })
  for (const label of options.labels ?? []) labels.set(label.name, toLabel(label))

  const titleOf = (ref: GroupRef | null): string | null => (ref === null ? null : (groups.get(ref)?.title ?? null))
  const copyTask = ({ comments: _comments, events: _events, groupRef, ...task }: StoredTask): Task => ({
    ...task,
    group: titleOf(groupRef),
    ...(groupRef === null ? {} : { groupRef }),
    labels: [...task.labels],
    assignees: [...task.assignees]
  })

  const guard = (operation: TrackerOperation): void => {
    const fault = options.faults?.[operation]
    if (fault !== undefined) throw new TrackerError(operation, fault)
  }
  const need = (operation: TrackerOperation, ref: TaskRef): StoredTask => {
    const task = tasks.get(ref)
    if (!task) throw new TrackerError(operation, `no task ${ref}`)
    return task
  }
  /** The first group of a title: a title names a group only as far as it is the one group holding it. */
  const groupTitled = (operation: TrackerOperation, title: string | null | undefined): GroupRef | null => {
    if (title == null) return null
    const found = [...groups.values()].find((known) => known.title === title)
    if (found === undefined) throw new TrackerError(operation, `no group ${title}`)
    return found.ref
  }
  const ensureLabels = (names: string[]): void => {
    for (const name of names) if (!labels.has(name)) labels.set(name, toLabel({ name }))
  }
  const needGroup = (operation: TrackerOperation, ref: GroupRef): Group => {
    const group = groups.get(ref)
    if (!group) throw new TrackerError(operation, `no group ${ref}`)
    return group
  }
  const checkTitle = (operation: TrackerOperation, title: string, ref?: GroupRef): void => {
    if ([...groups.values()].some((group) => group.title === title && group.ref !== ref)) {
      throw new TrackerError(operation, `group title already in use: ${title}`)
    }
  }
  /** Stamps every member of a group, and takes them out of it when the group is going. */
  const touchGroupTasks = (ref: GroupRef, leave: boolean): void => {
    const at = now()
    for (const task of tasks.values()) {
      if (task.groupRef !== ref) continue
      if (leave) task.groupRef = null
      task.updatedAt = at
    }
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
      const text = query.text?.toLowerCase()
      const referenced = query.groupRef === undefined ? undefined : needGroup('listTasks', query.groupRef).ref
      return [...tasks.values()]
        .filter((task) => state === 'all' || task.state === state)
        .filter((task) => (query.labels ?? []).every((name) => task.labels.includes(name)))
        .filter((task) => query.group === undefined || titleOf(task.groupRef) === query.group)
        .filter((task) => referenced === undefined || task.groupRef === referenced)
        .filter(
          (task) =>
            !text ||
            [task.title, task.body, ...task.comments.map((comment) => comment.body)].some((field) =>
              field?.toLowerCase().includes(text)
            )
        )
        .slice(0, query.limit)
        .map(copyTask)
        .map((task) => (query.omitBody ? { ...task, body: null } : task))
    },
    async createTask(input: NewTask) {
      guard('createTask')
      const groupRef = groupTitled('createTask', input.group)
      const sequence = nextTask++
      const ref = options.reference?.('task', sequence) ?? `memory-${sequence}`
      const at = now()
      const task: StoredTask = {
        ref,
        url: `memory://${ref}`,
        createdAt: at,
        updatedAt: at,
        title: input.title,
        body: input.body ?? null,
        state: 'open',
        closeReason: null,
        labels: [...(input.labels ?? [])],
        groupRef,
        author: user,
        assignees: [...(input.assignees ?? [])],
        comments: [],
        events: [...new Set(input.labels)].map((label) => ({ label, actor: user, at }))
      }
      ensureLabels(task.labels)
      tasks.set(ref, task)
      return copyTask(task)
    },
    async updateTask(ref, update: TaskUpdate) {
      guard('updateTask')
      const task = need('updateTask', ref)
      if (update.group !== undefined && update.groupRef !== undefined) {
        throw new TrackerError('updateTask', 'name the group by `group` or by `groupRef`, not both')
      }
      const movedTo =
        update.groupRef !== undefined
          ? needGroup('updateTask', update.groupRef).ref
          : update.group !== undefined
            ? groupTitled('updateTask', update.group)
            : undefined
      const at = now()
      if (update.title !== undefined) task.title = update.title
      if (update.body !== undefined) task.body = update.body
      if (update.labels !== undefined || update.addLabels?.length || update.removeLabels?.length) {
        const retained = (update.labels ?? task.labels).filter((label) => !update.removeLabels?.includes(label))
        const next = [...retained, ...[...new Set(update.addLabels)].filter((label) => !retained.includes(label))]
        for (const label of new Set(next)) {
          if (!task.labels.includes(label)) task.events.push({ label, actor: user, at })
        }
        task.labels = next
        ensureLabels(task.labels)
      }
      if (movedTo !== undefined) task.groupRef = movedTo
      if (update.assignees !== undefined) task.assignees = [...update.assignees]
      if (update.state !== undefined) {
        task.state = update.state
        task.closeReason = update.state === 'closed' ? (update.closeReason ?? null) : null
      }
      if (
        update.title !== undefined ||
        update.body !== undefined ||
        update.labels !== undefined ||
        update.addLabels?.length ||
        update.removeLabels?.length ||
        movedTo !== undefined ||
        update.assignees !== undefined ||
        update.state !== undefined
      ) {
        task.updatedAt = at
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
      const comment: TaskComment = { ref: id, body, url: `memory://${id}`, author: user, createdAt: now() }
      task.comments.push(comment)
      task.updatedAt = comment.createdAt
      return { ...comment }
    },
    async editComment(ref, commentRef, body) {
      guard('editComment')
      const task = need('editComment', ref)
      const comment = task.comments.find((c) => c.ref === commentRef)
      if (!comment) throw new TrackerError('editComment', `no comment ${commentRef} on task ${ref}`)
      comment.body = body
      task.updatedAt = now()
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
    async countTasksByLabel(prefix) {
      guard('countTasksByLabel')
      const counts = new Map(
        [...labels.keys()].filter((name) => name.startsWith(prefix)).map((name) => [name, { name, open: 0, total: 0 }])
      )
      for (const task of tasks.values()) {
        for (const label of new Set(task.labels)) {
          const count = counts.get(label)
          if (count) {
            count.total++
            if (task.state === 'open') count.open++
          }
        }
      }
      return [...counts.values()]
    },
    async listLabelEvents(ref) {
      guard('listLabelEvents')
      return need('listLabelEvents', ref).events.map((event) => ({ ...event }))
    },
    async listMentions(ref) {
      guard('listMentions')
      need('listMentions', ref)
      const mention = new RegExp(`#${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`)
      return [...tasks.values()]
        .filter(
          (task) =>
            task.ref !== ref &&
            [task.body ?? '', ...task.comments.map((comment) => comment.body)].some((text) => mention.test(text))
        )
        .map(copyTask)
    },
    async listGroups() {
      guard('listGroups')
      return [...groups.values()].map((group) => ({ ...group }))
    },
    async getGroup(ref) {
      guard('getGroup')
      const group = groups.get(ref)
      return group ? { ...group } : null
    },
    async createGroup(input) {
      guard('createGroup')
      checkTitle('createGroup', input.title)
      return { ...addGroup(input.title, input.description ?? null, 'open') }
    },
    async updateGroup(ref, update) {
      guard('updateGroup')
      const group = needGroup('updateGroup', ref)
      if (update.title !== undefined && update.title !== group.title) {
        checkTitle('updateGroup', update.title, ref)
        group.title = update.title
        touchGroupTasks(ref, false)
      }
      if (update.description !== undefined) group.description = update.description || null
      if (update.state !== undefined) group.state = update.state
      return { ...group }
    },
    async deleteGroup(ref) {
      guard('deleteGroup')
      const group = needGroup('deleteGroup', ref)
      touchGroupTasks(group.ref, true)
      groups.delete(ref)
    },
    async authenticatedUser() {
      guard('authenticatedUser')
      return user
    }
  }
}
