import { describe, expect, it } from 'bun:test'
import { type Tracker, TrackerError, type TaskQuery } from './tracker'

export type TrackerConformanceOptions = {
  /** A reference the tracker holds no task for. Defaults to `no-such-task`. */
  absentRef?: string
}

/**
 * Registers the contract's cases for whatever tracker `makeTracker` returns.
 * Each case asks for its own tracker and uses only the contract, so any adapter
 * runs the same cases. The factory uses the supplied clock for timestamps.
 */
export function runTrackerConformance(
  name: string,
  makeWithClock: (now: () => string) => Tracker | Promise<Tracker>,
  options: TrackerConformanceOptions = {}
): void {
  const absentRef = options.absentRef ?? 'no-such-task'
  const createdAt = '2026-10-18T09:00:00Z'
  const updatedAt = '2026-10-18T10:00:00Z'
  const laterAt = '2026-10-18T11:00:00Z'
  const lastAt = '2026-10-18T12:00:00Z'
  const makeTracker = () => makeWithClock(() => createdAt)

  describe(`tracker conformance: ${name}`, () => {
    it('answers absent for a task that does not exist', async () => {
      const tracker = await makeTracker()
      expect(await tracker.getTask(absentRef)).toBeNull()
    })

    it('creates a task and reads it back by its reference', async () => {
      const tracker = await makeTracker()
      const made = await tracker.createTask({ title: 'First', body: 'Body', labels: ['alpha'] })
      expect(typeof made.ref).toBe('string')
      expect(() => new URL(made.url)).not.toThrow()
      expect(Number.isFinite(Date.parse(made.createdAt))).toBe(true)
      expect(Date.parse(made.updatedAt)).toBeGreaterThanOrEqual(Date.parse(made.createdAt))
      expect(made).toMatchObject({ title: 'First', body: 'Body', state: 'open', closeReason: null, labels: ['alpha'] })
      expect(await tracker.getTask(made.ref)).toEqual(made)
    })

    it('lists tasks by label and by state', async () => {
      const tracker = await makeTracker()
      const a = await tracker.createTask({ title: 'A', labels: ['red', 'big'] })
      const b = await tracker.createTask({ title: 'B', labels: ['red'] })
      const c = await tracker.createTask({ title: 'C', labels: ['blue'] })
      await tracker.updateTask(c.ref, { state: 'closed' })
      const refs = async (query?: TaskQuery) => (await tracker.listTasks(query)).map((task) => task.ref).sort()
      expect(await refs()).toEqual([a.ref, b.ref].sort())
      expect(await refs({ labels: ['red'] })).toEqual([a.ref, b.ref].sort())
      expect(await refs({ labels: ['red', 'big'] })).toEqual([a.ref])
      expect(await refs({ state: 'closed' })).toEqual([c.ref])
      expect(await refs({ state: 'all' })).toEqual([a.ref, b.ref, c.ref].sort())
      expect(await refs({ labels: ['blue'] })).toEqual([])
      expect(await refs({ labels: ['blue'], state: 'closed' })).toEqual([c.ref])
    })

    it('returns no more matching tasks than the limit', async () => {
      const tracker = await makeTracker()
      for (const title of ['First', 'Second', 'Third']) await tracker.createTask({ title, labels: ['tag'] })
      const all = await tracker.listTasks({ labels: ['tag'] })
      expect(await tracker.listTasks({ labels: ['tag'], limit: 2 })).toEqual(all.slice(0, 2))
      expect(await tracker.listTasks({ labels: ['tag'], limit: 5 })).toEqual(all)
    })

    it('edits named labels without replacing labels or assignees added since a read', async () => {
      const tracker = await makeTracker()
      const user = await tracker.authenticatedUser()
      const made = await tracker.createTask({ title: 'Old', labels: ['keep', 'drop'] })
      const before = await tracker.getTask(made.ref)
      expect(before?.labels).toEqual(['keep', 'drop'])
      await tracker.updateTask(made.ref, { addLabels: ['concurrent'], assignees: [user] })
      const edit = { title: 'New', addLabels: ['add'], removeLabels: ['drop'] }
      await tracker.updateTask(made.ref, edit)
      const updated = await tracker.updateTask(made.ref, edit)
      expect(updated.title).toBe('New')
      expect([...updated.labels].sort()).toEqual(['add', 'concurrent', 'keep'])
      expect(updated.assignees).toEqual([user])
    })

    it('updates title, body, labels and assignees, leaving unnamed fields alone', async () => {
      let time = createdAt
      const tracker = await makeWithClock(() => time)
      const user = await tracker.authenticatedUser()
      const made = await tracker.createTask({ title: 'Old', body: 'Old body', labels: ['x'] })
      expect(made).toMatchObject({ createdAt, updatedAt: createdAt })
      time = updatedAt
      const changed = await tracker.updateTask(made.ref, { title: 'New', labels: ['y', 'z'], assignees: [user] })
      expect(changed).toMatchObject({ title: 'New', body: 'Old body', labels: ['y', 'z'], assignees: [user] })
      expect(changed).toMatchObject({ createdAt, updatedAt })
      const cleared = await tracker.updateTask(made.ref, { body: null, assignees: [] })
      expect(cleared).toMatchObject({ title: 'New', body: null, labels: ['y', 'z'], assignees: [] })
      expect(await tracker.getTask(made.ref)).toEqual(cleared)
    })

    it('closes with a reason and reopens', async () => {
      const tracker = await makeTracker()
      const made = await tracker.createTask({ title: 'Close me' })
      const closed = await tracker.updateTask(made.ref, { state: 'closed', closeReason: 'not_planned' })
      expect(closed.state).toBe('closed')
      expect(closed.closeReason).toBe('not_planned')
      const reopened = await tracker.updateTask(made.ref, { state: 'open' })
      expect(reopened.state).toBe('open')
      expect(reopened.closeReason).toBeNull()
    })

    it('rejects an update of a task that does not exist with a tracker error naming the operation', async () => {
      const tracker = await makeTracker()
      const error = await tracker.updateTask(absentRef, { title: 'x' }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(TrackerError)
      expect((error as TrackerError).operation).toBe('updateTask')
    })

    it('posts, lists and edits comments, oldest first', async () => {
      let time = createdAt
      const tracker = await makeWithClock(() => time)
      const made = await tracker.createTask({ title: 'Talk' })
      expect(await tracker.listComments(made.ref)).toEqual([])
      const first = await tracker.postComment(made.ref, 'one')
      time = updatedAt
      const second = await tracker.postComment(made.ref, 'two')
      expect(first.ref).not.toBe(second.ref)
      expect(first).toMatchObject({ body: 'one', createdAt })
      expect(second).toMatchObject({ body: 'two', createdAt: updatedAt })
      expect(typeof first.url).toBe('string')
      expect(await tracker.listComments(made.ref)).toEqual([first, second])
      time = laterAt
      const edited = await tracker.editComment(made.ref, first.ref, 'uno')
      expect(edited).toEqual({ ...first, body: 'uno', createdAt })
      expect(await tracker.listComments(made.ref)).toEqual([edited, second])
    })

    it('rejects a comment operation on a task that does not exist with a tracker error naming the operation', async () => {
      const tracker = await makeTracker()
      const calls = {
        listComments: () => tracker.listComments(absentRef),
        postComment: () => tracker.postComment(absentRef, 'x'),
        editComment: () => tracker.editComment(absentRef, 'no-comment', 'x')
      }
      for (const [operation, call] of Object.entries(calls)) {
        const error = await call().catch((e: unknown) => e)
        expect(error).toBeInstanceOf(TrackerError)
        expect((error as TrackerError).operation).toBe(operation as keyof typeof calls)
      }
    })

    it('ensures a label once and lists it', async () => {
      const tracker = await makeTracker()
      const label = await tracker.ensureLabel({ name: 'ensured', color: 'ff0000', description: 'A label' })
      expect(label.name).toBe('ensured')
      const again = await tracker.ensureLabel({ name: 'ensured' })
      expect(again.name).toBe('ensured')
      const named = (await tracker.listLabels()).filter((l) => l.name === 'ensured')
      expect(named).toHaveLength(1)
    })

    it('lists its groups, and a task joins and leaves one by title', async () => {
      const tracker = await makeTracker()
      const group = await tracker.createGroup({ title: 'Joining' })
      expect(await tracker.listGroups()).toContainEqual(group)
      const made = await tracker.createTask({ title: 'Grouped', group: group.title })
      expect(made.group).toBe(group.title)
      const left = await tracker.updateTask(made.ref, { group: null })
      expect(left.group).toBeNull()
      const joined = await tracker.updateTask(made.ref, { group: group.title })
      expect(joined.group).toBe(group.title)
    })

    it('reads, renames, closes and deletes a group without deleting its tasks', async () => {
      const tracker = await makeTracker()
      const group = await tracker.createGroup({ title: 'Cycle', description: 'Initial description' })
      expect(group).toMatchObject({ title: 'Cycle', description: 'Initial description', state: 'open' })
      expect(() => new URL(group.url)).not.toThrow()
      expect(await tracker.getGroup(group.ref)).toEqual(group)
      const task = await tracker.createTask({ title: 'Keep this task', group: group.title })
      const changed = await tracker.updateGroup(group.ref, { title: 'Renamed', state: 'closed' })
      expect(changed).toEqual({ ...group, title: 'Renamed', state: 'closed' })
      const cleared = await tracker.updateGroup(group.ref, { description: null })
      expect(cleared).toEqual({ ...changed, description: null })
      expect(await tracker.listGroups()).toContainEqual(cleared)
      expect(await tracker.getGroup(group.ref)).toEqual(cleared)
      expect(await tracker.getTask(task.ref)).toMatchObject({ group: cleared.title })
      expect(await tracker.listTasks({ group: group.title })).toEqual([])
      expect(await tracker.listTasks({ group: cleared.title })).toMatchObject([{ ref: task.ref }])
      await tracker.deleteGroup(group.ref)
      expect(await tracker.getGroup(group.ref)).toBeNull()
      expect(await tracker.getTask(task.ref)).toMatchObject({ group: null })
      await expect(tracker.updateGroup(group.ref, { title: 'Lost' })).rejects.toMatchObject({
        operation: 'updateGroup'
      })
      await expect(tracker.updateGroup(group.ref, {})).rejects.toMatchObject({ operation: 'updateGroup' })
      await expect(tracker.deleteGroup(group.ref)).rejects.toMatchObject({ operation: 'deleteGroup' })
    })

    it('searches the title, body and comments and combines the query filters', async () => {
      const tracker = await makeTracker()
      const group = await tracker.createGroup({ title: 'Search group' })
      const title = await tracker.createTask({ title: 'A rare phrase', group: group.title, labels: ['wanted'] })
      const body = await tracker.createTask({ title: 'Body match', body: 'a rare phrase', group: group.title })
      const comment = await tracker.createTask({ title: 'Comment match', group: group.title, labels: ['wanted'] })
      await tracker.postComment(comment.ref, 'Found a rare phrase in a comment')
      await tracker.updateTask(comment.ref, { state: 'closed' })
      const ungrouped = await tracker.createTask({ title: 'Rare phrase elsewhere', labels: ['wanted'] })
      await tracker.createTask({ title: 'Only a rare word', group: group.title, labels: ['wanted'] })
      const refs = async (query: TaskQuery) => (await tracker.listTasks(query)).map((task) => task.ref).sort()
      expect(await refs({ text: 'rare phrase' })).toEqual([title.ref, body.ref, ungrouped.ref].sort())
      expect(await refs({ text: 'rare phrase', group: group.title, labels: ['wanted'], state: 'all' })).toEqual(
        [title.ref, comment.ref].sort()
      )
    })

    it('counts open and total tasks for each matching label, including unused labels', async () => {
      const tracker = await makeTracker()
      await tracker.ensureLabel({ name: 'area:unused' })
      await tracker.ensureLabel({ name: 'other', description: 'area:' })
      await tracker.createTask({ title: 'Open', labels: ['area:used', 'other'] })
      const closed = await tracker.createTask({ title: 'Closed', labels: ['area:used'] })
      await tracker.updateTask(closed.ref, { state: 'closed' })
      expect(await tracker.countTasksByLabel('area:')).toEqual(
        expect.arrayContaining([
          { name: 'area:used', open: 1, total: 2 },
          { name: 'area:unused', open: 0, total: 0 }
        ])
      )
      expect(await tracker.countTasksByLabel('area:')).toHaveLength(2)
      expect(await tracker.countTasksByLabel('no-such-prefix')).toEqual([])
    })

    it('creates an open group from an existing closed group', async () => {
      const tracker = await makeTracker()
      const original = await tracker.createGroup({ title: 'Original', description: 'Shared description' })
      const closed = await tracker.updateGroup(original.ref, { state: 'closed' })
      const copy = await tracker.createGroup({ ...closed, title: 'Copy' })
      expect(copy).toMatchObject({ title: 'Copy', description: closed.description, state: 'open' })
      expect(copy.ref).not.toBe(closed.ref)
      expect(copy.url).not.toBe(closed.url)
      expect(await tracker.getGroup(closed.ref)).toEqual(closed)
    })

    it('lists additions oldest first, including a label removed and added again', async () => {
      let time = createdAt
      const tracker = await makeWithClock(() => time)
      const made = await tracker.createTask({ title: 'Label timeline' })
      const user = await tracker.authenticatedUser()
      expect(await tracker.listLabelEvents(made.ref)).toEqual([])
      await tracker.updateTask(made.ref, { labels: ['first'] })
      time = updatedAt
      await tracker.updateTask(made.ref, { labels: ['first', 'second'] })
      time = laterAt
      await tracker.updateTask(made.ref, { labels: ['second'] })
      time = lastAt
      await tracker.updateTask(made.ref, { labels: ['first', 'second'] })
      expect(await tracker.listLabelEvents(made.ref)).toEqual([
        { label: 'first', actor: user, at: createdAt },
        { label: 'second', actor: user, at: updatedAt },
        { label: 'first', actor: user, at: lastAt }
      ])
      await expect(tracker.listLabelEvents(absentRef)).rejects.toMatchObject({ operation: 'listLabelEvents' })
    })

    it('rejects a group the tracker does not list with a tracker error naming the operation', async () => {
      const tracker = await makeTracker()
      const error = await tracker.createTask({ title: 'Lost', group: 'no-such-group' }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(TrackerError)
      expect((error as TrackerError).operation).toBe('createTask')
    })

    it('lists a group by its reference, and leaves bodies out when asked', async () => {
      const tracker = await makeTracker()
      const group = await tracker.createGroup({ title: 'By reference' })
      const made = await tracker.createTask({ title: 'Grouped', body: 'Text', group: group.title })
      await tracker.createTask({ title: 'Ungrouped', body: 'Text' })
      expect(made.groupRef).toBe(group.ref)
      expect(await tracker.listTasks({ groupRef: group.ref })).toEqual([made])
      expect(await tracker.listTasks({ groupRef: group.ref, omitBody: true })).toEqual([{ ...made, body: null }])
    })

    it('names the authenticated user', async () => {
      const tracker = await makeTracker()
      const user = await tracker.authenticatedUser()
      expect(typeof user).toBe('string')
      expect(user.length).toBeGreaterThan(0)
    })

    it('says who wrote a task', async () => {
      const tracker = await makeTracker()
      const user = await tracker.authenticatedUser()
      const made = await tracker.createTask({ title: 'Written' })
      expect(made.author).toBe(user)
      expect((await tracker.getTask(made.ref))?.author).toBe(user)
      expect((await tracker.listTasks({ omitBody: true })).map((task) => task.author)).toEqual([user])
      expect((await tracker.updateTask(made.ref, { title: 'Rewritten' })).author).toBe(user)
    })

    it('lists the tasks that mention a task, open and closed, each once', async () => {
      const tracker = await makeTracker()
      const target = await tracker.createTask({ title: 'Target' })
      const inBody = await tracker.createTask({ title: 'Body', body: `Fixes #${target.ref}, see #${target.ref}` })
      const inComment = await tracker.createTask({ title: 'Comment' })
      await tracker.postComment(inComment.ref, `Related to #${target.ref}.`)
      await tracker.createTask({ title: 'Unrelated', body: 'Nothing here.' })
      const closed = await tracker.updateTask(inBody.ref, { state: 'closed', closeReason: 'completed' })
      const mentions = await tracker.listMentions(target.ref)
      expect(mentions.map((task) => task.ref).sort()).toEqual([inBody.ref, inComment.ref].sort())
      expect(mentions.find((task) => task.ref === inBody.ref)).toEqual(closed)
      expect(await tracker.listMentions(inComment.ref)).toEqual([])
      await expect(tracker.listMentions(absentRef)).rejects.toMatchObject({ operation: 'listMentions' })
    })

    it('moves a task into a group named by its reference', async () => {
      const tracker = await makeTracker()
      const first = await tracker.createGroup({ title: 'First home' })
      const second = await tracker.createGroup({ title: 'Second home' })
      const made = await tracker.createTask({ title: 'Movable', group: first.title })
      const moved = await tracker.updateTask(made.ref, { groupRef: second.ref })
      expect(moved).toMatchObject({ group: second.title, groupRef: second.ref })
      expect(await tracker.listTasks({ groupRef: second.ref })).toEqual([moved])
      expect(await tracker.listTasks({ groupRef: first.ref })).toEqual([])
      await expect(tracker.updateTask(made.ref, { groupRef: 'no-such-group' })).rejects.toMatchObject({
        operation: 'updateTask'
      })
      await expect(tracker.updateTask(made.ref, { group: first.title, groupRef: first.ref })).rejects.toMatchObject({
        operation: 'updateTask'
      })
      expect(await tracker.getTask(made.ref)).toEqual(moved)
    })

    it('hands out copies, so changing a returned task changes nothing in the tracker', async () => {
      const tracker = await makeTracker()
      const made = await tracker.createTask({ title: 'Mine', labels: ['keep'] })
      made.labels.push('leak')
      made.title = 'Leaked'
      const read = await tracker.getTask(made.ref)
      expect(read?.labels).toEqual(['keep'])
      expect(read?.title).toBe('Mine')
    })
  })
}
