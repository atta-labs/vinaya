import { describe, expect, it } from 'bun:test'
import { createMemoryTracker, type MemoryTrackerOptions } from '@harness/kernel/adapters/tracker/memory-tracker'
import {
  readTaskHold,
  TASK_HELD_PHRASE,
  TASK_HOLD_UNKNOWN_PHRASE,
  taskHoldRefusalText,
  type TaskHoldReaders,
  taskHoldStartRefusal,
  trackerTaskHoldReaders
} from './task-hold'

const readers = (overrides: Partial<TaskHoldReaders> = {}): TaskHoldReaders => ({
  labels: () => ['vinaya/blocked'],
  labeledEvents: () => [
    { label: 'vinaya/blocked', actor: 'bob', at: '2026-12-01T00:00:00Z' },
    { label: 'vinaya/blocked', actor: 'ada', at: '2026-12-20T10:00:00Z' },
    { label: 'bug', actor: 'eve', at: '2026-12-21T00:00:00Z' }
  ],
  ...overrides
})

describe('hold label', () => {
  it('hold label: the refusal names the label, the author and time of its newest setting, and what lifts it', async () => {
    const hold = await readTaskHold(5, readers())
    expect(hold).toEqual({ kind: 'held', setBy: 'ada', setAt: '2026-12-20T10:00:00Z' })
    const text = taskHoldRefusalText(5, hold as never)
    expect(text).toContain(TASK_HELD_PHRASE)
    expect(text).toContain('set by ada at 2026-12-20T10:00:00Z')
    expect(text).toContain('the task can start once the label is gone')
  })

  it('hold label: without the label no timeline is read', async () => {
    let timelines = 0
    const hold = await readTaskHold(
      5,
      readers({
        labels: () => ['vinaya/needs:ruling', 'bug'],
        labeledEvents: () => {
          timelines += 1
          return []
        }
      })
    )
    expect(hold).toBeNull()
    expect(timelines).toBe(0)
  })

  it('hold label: with a timeline that cannot be read the start is still refused', async () => {
    const hold = await readTaskHold(
      5,
      readers({
        labeledEvents: () => {
          throw new Error('offline')
        }
      })
    )
    expect(hold).toEqual({ kind: 'held', setBy: null, setAt: null })
    expect(taskHoldRefusalText(5, hold as never)).toContain('who set it and when could not be read')
  })

  it('hold label: labels that cannot be read are never taken for no label', async () => {
    const hold = await readTaskHold(
      5,
      readers({
        labels: () => {
          throw new Error('offline')
        }
      })
    )
    expect(hold).toEqual({ kind: 'unreadable', detail: 'offline' })
    const text = taskHoldRefusalText(5, hold as never)
    expect(text).toContain('could not be read (offline)')
    expect(text).not.toContain(TASK_HELD_PHRASE)
  })
})

describe('the hold label read over a dropped connection', () => {
  async function labelRead(failures: number, error: Error) {
    let calls = 0
    const waits: number[] = []
    const hold = await readTaskHold(
      5,
      readers({
        labels: () => {
          calls += 1
          if (calls <= failures) throw error
          return ['bug']
        }
      }),
      async (ms) => void waits.push(ms)
    )
    return { hold, calls, waits }
  }
  const dropped = Object.assign(new Error('Command failed: gh'), { stderr: 'error connecting to api.github.com\n' })

  it('answers after a dropped connection, and after a fourth reads unreadable', async () => {
    expect(await labelRead(1, dropped)).toEqual({ hold: null, calls: 2, waits: [2000] })
    const lost = await labelRead(4, dropped)
    expect(lost.hold?.kind).toBe('unreadable')
    expect(lost.calls).toBe(4)
    expect(lost.waits).toEqual([2000, 5000, 15000])
  })

  it('a refusal and a read stopped by its own time limit are no dropped connection: asked once', async () => {
    const refusal = Object.assign(new Error('Command failed: gh'), { stderr: 'gh: Forbidden (HTTP 403)' })
    const timedOut = Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT', path: 'gh' })
    for (const error of [refusal, timedOut]) {
      const read = await labelRead(9, error)
      expect(read.hold?.kind).toBe('unreadable')
      expect(read.calls).toBe(1)
    }
  })
})

describe('the hold read through the tracker', () => {
  async function trackerWith(labels: string[], options: MemoryTrackerOptions = {}) {
    const tracker = createMemoryTracker(options)
    const task = await tracker.createTask({ title: 'a task', labels })
    return { tracker, ref: task.ref }
  }
  async function refusalOf(labels: string[], options: MemoryTrackerOptions = {}, missing = false) {
    const { tracker, ref } = await trackerWith(labels, options)
    const issue = missing ? 999 : Number(ref.replace(/\D+/g, ''))
    const readers = trackerTaskHoldReaders(async () => tracker)
    return taskHoldStartRefusal(
      () => issue,
      (n) => readTaskHold(n, readers)
    )
  }
  const numbered: MemoryTrackerOptions = { reference: (_kind, sequence) => String(sequence) }

  it('refuses a held task with the words of a held one, and starts one without the label', async () => {
    const held = await refusalOf(['vinaya/blocked'], numbered)
    expect(held?.blocked).toBe(true)
    expect(held?.message).toContain(TASK_HELD_PHRASE)
    expect(await refusalOf(['bug'], numbered)).toBeNull()
  })

  it('refuses labels that cannot be read, quoting the tracker, and an absent Issue with its own words', async () => {
    const unread = await refusalOf([], { ...numbered, faults: { getTask: 'the tracker is down' } })
    expect(unread?.blocked).toBe(false)
    expect(unread?.message).toContain('getTask: the tracker is down')
    expect(unread?.message).toContain(TASK_HOLD_UNKNOWN_PHRASE)
    const absent = await refusalOf([], numbered, true)
    expect(absent?.blocked).toBe(false)
    expect(absent?.message).toContain('there is no Issue #999')
  })

  it('leaves the task held when its label history cannot be read', async () => {
    const held = await refusalOf(['vinaya/blocked'], { ...numbered, faults: { listLabelEvents: 'down' } })
    expect(held?.blocked).toBe(true)
    expect(held?.message).toContain('who set it and when could not be read')
  })

  it('lets a timer fire while a read that got no answer is repeated', async () => {
    let calls = 0
    let fired = false
    setTimeout(() => {
      fired = true
    }, 0)
    const hold = await readTaskHold(
      5,
      readers({
        labels: () => {
          calls += 1
          if (calls === 1) {
            throw Object.assign(new Error('Command failed: gh'), { stderr: 'error connecting to api.github.com\n' })
          }
          return ['bug']
        }
      }),
      // The real default waits on a timer; a short one stands in for its two seconds.
      () => new Promise((resolve) => setTimeout(resolve, 5))
    )
    expect(hold).toBeNull()
    expect(calls).toBe(2)
    expect(fired).toBe(true)
  })
})
