import { describe, expect, it } from 'bun:test'
import { type Tracker, TrackerError, type TaskQuery } from './tracker'

export type TrackerConformanceOptions = {
  /** A reference the tracker holds no task for. Defaults to `no-such-task`. */
  absentRef?: string
}

/**
 * Registers the contract's cases for whatever tracker `makeTracker` returns.
 * Each case asks for its own tracker and uses only the contract, so any adapter
 * runs the same cases. A tracker that lists an open group gets the group join case.
 */
export function runTrackerConformance(
  name: string,
  makeTracker: () => Tracker | Promise<Tracker>,
  options: TrackerConformanceOptions = {}
): void {
  const absentRef = options.absentRef ?? 'no-such-task'

  describe(`tracker conformance: ${name}`, () => {
    it('answers absent for a task that does not exist', async () => {
      const tracker = await makeTracker()
      expect(await tracker.getTask(absentRef)).toBeNull()
    })

    it('creates a task and reads it back by its reference', async () => {
      const tracker = await makeTracker()
      const made = await tracker.createTask({ title: 'First', body: 'Body', labels: ['alpha'] })
      expect(typeof made.ref).toBe('string')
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

    it('updates title, body, labels and assignees, leaving unnamed fields alone', async () => {
      const tracker = await makeTracker()
      const user = await tracker.authenticatedUser()
      const made = await tracker.createTask({ title: 'Old', body: 'Old body', labels: ['x'] })
      const changed = await tracker.updateTask(made.ref, { title: 'New', labels: ['y', 'z'], assignees: [user] })
      expect(changed).toMatchObject({ title: 'New', body: 'Old body', labels: ['y', 'z'], assignees: [user] })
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
      const tracker = await makeTracker()
      const made = await tracker.createTask({ title: 'Talk' })
      expect(await tracker.listComments(made.ref)).toEqual([])
      const first = await tracker.postComment(made.ref, 'one')
      const second = await tracker.postComment(made.ref, 'two')
      expect(first.ref).not.toBe(second.ref)
      expect(first.body).toBe('one')
      expect(typeof first.url).toBe('string')
      expect((await tracker.listComments(made.ref)).map((c) => c.body)).toEqual(['one', 'two'])
      const edited = await tracker.editComment(made.ref, first.ref, 'uno')
      expect(edited).toMatchObject({ ref: first.ref, body: 'uno' })
      expect((await tracker.listComments(made.ref)).map((c) => c.body)).toEqual(['uno', 'two'])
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
      const groups = await tracker.listGroups()
      expect(Array.isArray(groups)).toBe(true)
      const group = groups.find((g) => g.state === 'open')
      if (!group) return
      const made = await tracker.createTask({ title: 'Grouped', group: group.title })
      expect(made.group).toBe(group.title)
      const left = await tracker.updateTask(made.ref, { group: null })
      expect(left.group).toBeNull()
      const joined = await tracker.updateTask(made.ref, { group: group.title })
      expect(joined.group).toBe(group.title)
    })

    it('rejects a group the tracker does not list with a tracker error naming the operation', async () => {
      const tracker = await makeTracker()
      const error = await tracker.createTask({ title: 'Lost', group: 'no-such-group' }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(TrackerError)
      expect((error as TrackerError).operation).toBe('createTask')
    })

    it('names the authenticated user', async () => {
      const tracker = await makeTracker()
      const user = await tracker.authenticatedUser()
      expect(typeof user).toBe('string')
      expect(user.length).toBeGreaterThan(0)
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
