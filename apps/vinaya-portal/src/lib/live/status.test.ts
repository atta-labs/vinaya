import { describe, expect, it } from 'bun:test'
import { STALE_MS } from './standing'
import { ACTIVE_MS, liveStatusOf, parseLiveState } from './status'
import type { LivePicture } from './wire'

const NOW = 1_800_000_000_000
const DOWN = { state: 'down', lastSignAt: null } as const

const picture = (signs: (number | null)[], finished: number[] = [], live = true, readAt = NOW) =>
  ({
    repository: { status: { live }, tasks: signs.map((lastSign) => ({ state: 'running', lastSign })) },
    finished: finished.map((lastSign) => ({ lastSign })),
    readAt
  }) as unknown as LivePicture

describe('liveStatusOf', () => {
  it('is live while the newest sign of any task is under five minutes old, a finished task’s included', () => {
    const recent = NOW - ACTIVE_MS + 1
    expect(liveStatusOf(picture([NOW - 9 * ACTIVE_MS, recent, null]), NOW)).toEqual({
      state: 'live',
      lastSignAt: recent
    })
    expect(liveStatusOf(picture([], [recent]), NOW)).toEqual({ state: 'live', lastSignAt: recent })
  })

  it('is quiet when the Log reads well and nothing gave a sign, even with a task that says it is running', () => {
    const old = NOW - ACTIVE_MS
    expect(liveStatusOf(picture([old]), NOW)).toEqual({ state: 'quiet', lastSignAt: old })
    expect(liveStatusOf(picture([]), NOW)).toEqual({ state: 'quiet', lastSignAt: null })
  })

  it('is down when the Log cannot be read, was last read too long ago, or may not be read', () => {
    expect(liveStatusOf('unreachable', NOW)).toEqual(DOWN)
    expect(liveStatusOf('not-configured', NOW)).toEqual(DOWN)
    expect(liveStatusOf(picture([NOW], [], false), NOW)).toEqual(DOWN)
    expect(liveStatusOf(picture([NOW], [], true, NOW - STALE_MS), NOW)).toEqual(DOWN)
  })
})

describe('parseLiveState', () => {
  it('reads the three states, and anything else as down', () => {
    expect(parseLiveState('{"state":"live","lastSignAt":1}')).toBe('live')
    expect(parseLiveState('{"state":"quiet"}')).toBe('quiet')
    for (const text of ['{"state":"green"}', 'null', '<html>']) expect(parseLiveState(text)).toBe('down')
  })
})
