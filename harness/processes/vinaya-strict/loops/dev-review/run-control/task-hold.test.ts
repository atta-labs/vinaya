import { describe, expect, it } from 'bun:test'
import { readTaskHold, TASK_HELD_PHRASE, taskHoldRefusalText, type TaskHoldReaders } from './task-hold'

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
  it('hold label: the refusal names the label, the author and time of its newest setting, and what lifts it', () => {
    const hold = readTaskHold(5, readers())
    expect(hold).toEqual({ kind: 'held', setBy: 'ada', setAt: '2026-12-20T10:00:00Z' })
    const text = taskHoldRefusalText(5, hold as never)
    expect(text).toContain(TASK_HELD_PHRASE)
    expect(text).toContain('set by ada at 2026-12-20T10:00:00Z')
    expect(text).toContain('the task can start once the label is gone')
  })

  it('hold label: without the label no timeline is read', () => {
    let timelines = 0
    const hold = readTaskHold(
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

  it('hold label: with a timeline that cannot be read the start is still refused', () => {
    const hold = readTaskHold(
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

  it('hold label: labels that cannot be read are never taken for no label', () => {
    const hold = readTaskHold(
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
  function labelRead(failures: number, error: Error) {
    let calls = 0
    const waits: number[] = []
    const hold = readTaskHold(
      5,
      readers({
        labels: () => {
          calls += 1
          if (calls <= failures) throw error
          return ['bug']
        }
      }),
      (ms) => void waits.push(ms)
    )
    return { hold, calls, waits }
  }
  const dropped = Object.assign(new Error('Command failed: gh'), { stderr: 'error connecting to api.github.com\n' })

  it('answers after a dropped connection, and after a fourth reads unreadable', () => {
    expect(labelRead(1, dropped)).toEqual({ hold: null, calls: 2, waits: [2000] })
    const lost = labelRead(4, dropped)
    expect(lost.hold?.kind).toBe('unreadable')
    expect(lost.calls).toBe(4)
    expect(lost.waits).toEqual([2000, 5000, 15000])
  })

  it('a refusal and a read stopped by its own time limit are no dropped connection: asked once', () => {
    const refusal = Object.assign(new Error('Command failed: gh'), { stderr: 'gh: Forbidden (HTTP 403)' })
    const timedOut = Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT', path: 'gh' })
    for (const error of [refusal, timedOut]) {
      const read = labelRead(9, error)
      expect(read.hold?.kind).toBe('unreadable')
      expect(read.calls).toBe(1)
    }
  })
})
