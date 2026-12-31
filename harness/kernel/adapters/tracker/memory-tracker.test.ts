import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createMemoryTracker } from './memory-tracker'
import { TRACKER_OPERATIONS, TrackerError } from './tracker'
import { runTrackerConformance } from './tracker-conformance'

runTrackerConformance('in-memory tracker', (now) =>
  createMemoryTracker({ now, user: 'tester', groups: [{ title: 'Group one', state: 'open' }] })
)
runTrackerConformance('in-memory tracker with no groups', (now) => createMemoryTracker({ now }))

describe('in-memory tracker, beyond the contract', () => {
  it('refreshes only member task timestamps on a group rename or deletion', async () => {
    const createdAt = '2026-10-18T09:00:00Z'
    let time = createdAt
    const tracker = createMemoryTracker({ now: () => time })
    const group = await tracker.createGroup({ title: 'Original' })
    const member = await tracker.createTask({ title: 'Member', group: group.title })
    const other = await tracker.createTask({ title: 'Other task' })

    time = '2026-10-18T10:00:00Z'
    await tracker.updateGroup(group.ref, { title: 'Renamed' })
    expect(await tracker.getTask(member.ref)).toMatchObject({ group: 'Renamed', createdAt, updatedAt: time })

    time = '2026-10-18T11:00:00Z'
    await tracker.updateGroup(group.ref, { title: 'Renamed', description: 'New description' })
    expect(await tracker.getTask(member.ref)).toMatchObject({ updatedAt: '2026-10-18T10:00:00Z' })

    await tracker.deleteGroup(group.ref)
    await expect(tracker.deleteGroup(group.ref)).rejects.toMatchObject({ operation: 'deleteGroup' })
    expect(await tracker.getTask(member.ref)).toMatchObject({ group: null, createdAt, updatedAt: time })
    expect(await tracker.getTask(other.ref)).toEqual(other)
  })

  it('rejects a failed read with a tracker error naming the operation, never an empty result', async () => {
    const tracker = createMemoryTracker({ faults: { getTask: 'the tracker is down', listTasks: 'timed out' } })
    const one = await tracker.getTask('memory-1').catch((e: unknown) => e)
    expect(one).toBeInstanceOf(TrackerError)
    expect((one as TrackerError).operation).toBe('getTask')
    expect((one as TrackerError).message).toContain('getTask')
    const many = await tracker.listTasks().catch((e: unknown) => e)
    expect(many).toBeInstanceOf(TrackerError)
    expect((many as TrackerError).operation).toBe('listTasks')
  })

  it('leaves operations without a fault working', async () => {
    const tracker = createMemoryTracker({ faults: { listLabels: 'down' } })
    expect(await tracker.getTask('memory-1')).toBeNull()
  })

  it('rejects an unreadable group, label count and label history', async () => {
    const tracker = createMemoryTracker({
      faults: { getGroup: 'down', countTasksByLabel: 'down', listLabelEvents: 'down' }
    })
    const group = await tracker.createGroup({ title: 'Readable later' })
    const task = await tracker.createTask({ title: 'Task', group: group.title })
    await expect(tracker.getGroup(group.ref)).rejects.toMatchObject({ operation: 'getGroup' })
    await expect(tracker.countTasksByLabel('')).rejects.toMatchObject({ operation: 'countTasksByLabel' })
    await expect(tracker.listLabelEvents(task.ref)).rejects.toMatchObject({ operation: 'listLabelEvents' })
  })

  it('runs no child process and makes no network call', () => {
    const source = readFileSync(join(import.meta.dir, 'memory-tracker.ts'), 'utf8')
    expect(source).not.toMatch(/child_process|fetch\(|node:net|node:http|Bun\.spawn|Bun\.\$/)
  })
})

describe('the contract document', () => {
  const document = readFileSync(join(import.meta.dir, 'tracker.md'), 'utf8')

  it('names every operation of the contract', () => {
    for (const operation of TRACKER_OPERATIONS) expect(document).toContain(`\`${operation}(`)
  })

  it('names the tracker error and the reference rule', () => {
    expect(document).toContain('TrackerError')
    expect(document).toContain('TaskRef')
  })

  it('is pointed at by the folder readme, which no longer says the folder holds no code', () => {
    const readme = readFileSync(join(import.meta.dir, 'README.md'), 'utf8')
    expect(readme).toContain('tracker.md')
    expect(readme).not.toContain('holds no code')
  })
})
