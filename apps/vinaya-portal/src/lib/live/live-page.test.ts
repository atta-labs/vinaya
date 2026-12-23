import { describe, expect, it } from 'bun:test'
import type { TaskView, TerminalLineView } from '@vinaya/mission-control'
import { activityText, nextReadIn, NO_READS, sinceText, STALE_MS, standingOf } from './standing'
import { createTerminalReader } from './terminal-reader'
import type { LivePicture } from './wire'

const NOW = 1_800_000_000_000
const picture = (tasks: Partial<TaskView>[], finished: Partial<TaskView>[] = [], readAt = NOW): LivePicture =>
  ({ repository: { tasks }, finished, readAt }) as unknown as LivePicture

describe('standingOf', () => {
  it('waits for a first answer, then tells a missing setting from an outage', () => {
    expect(standingOf(NO_READS, NOW)).toBe('loading')
    expect(standingOf({ picture: null, failure: 'not-configured', failures: 1 }, NOW)).toBe('unavailable')
    expect(standingOf({ picture: null, failure: 'unreachable', failures: 1 }, NOW)).toBe('offline')
  })

  it('is live only while the picture is recent, forgiving one failed read', () => {
    const held = picture([])
    expect(standingOf({ picture: held, failure: null, failures: 0 }, NOW)).toBe('live')
    expect(standingOf({ picture: held, failure: 'unreachable', failures: 1 }, NOW)).toBe('live')
    expect(standingOf({ picture: held, failure: 'unreachable', failures: 2 }, NOW)).toBe('offline')
    // A route that still answers, with a picture its server could not bring up to date, is not live either.
    expect(standingOf({ picture: held, failure: null, failures: 0 }, NOW + STALE_MS)).toBe('offline')
  })
})

describe('nextReadIn', () => {
  it('waits longer after each failure, up to a minute', () => {
    const waits = [1, 2, 3, 4, 5, 50].map(nextReadIn)
    expect(waits).toEqual([...waits].sort((a, b) => a - b))
    expect(waits.at(-1)).toBe(60_000)
  })
})

describe('activityText', () => {
  it('counts what runs, and says when the last task ended if nothing does', () => {
    expect(activityText(picture([{ state: 'running' }]), NOW)).toBe('1 task is running right now.')
    expect(activityText(picture([{ state: 'needs_you', prStateSince: null }]), NOW)).toBe(
      'Nothing is running right now.'
    )
    expect(activityText(picture([], [{ state: 'merged', prStateSince: NOW - 7_200_000 }]), NOW)).toBe(
      'Nothing is running right now. The last task ended 2h ago.'
    )
  })

  it('never shows an age below zero when this device’s clock is behind', () => {
    expect(sinceText(NOW, NOW + 5_000)).toBe('0s')
  })
})

describe('createTerminalReader', () => {
  const line = (n: number, words: string): TerminalLineView => ({
    n,
    recordName: 'x',
    position: n,
    at: NOW,
    mark: 'done',
    seat: 'Loop',
    round: 1,
    words,
    detail: null
  })

  /** A route answered by whichever reading is `current`, two lines a page. */
  function route(readings: Record<string, string[]>) {
    const state = { current: Object.keys(readings)[0] as string, down: false, rests: 0 }
    const read = createTerminalReader(7, {
      rest: async () => void state.rests++,
      fetchImpl: async (url) => {
        const after = Number(new URL(url, 'https://site.example').searchParams.get('after'))
        const all = (readings[state.current] ?? []).map((words, i) => line(i + 1, words))
        const lines = all.slice(after, after + 2)
        const next = after + lines.length
        const page = { lines, next, more: next < all.length, leftOut: 0, reading: state.current }
        return { ok: !state.down, text: async () => JSON.stringify(page) }
      }
    })
    /** Reads as the component does, until there is no more. */
    async function readOn(after: number) {
      const words: string[] = []
      const numbers: number[] = []
      for (let cursor = after; ; ) {
        const page = await read(cursor)
        if (typeof page === 'string') return { words, numbers, next: cursor, ended: page }
        words.push(...page.lines.map((l) => l.words))
        numbers.push(...page.lines.map((l) => l.n))
        cursor = page.next
        if (!page.more) return { words, numbers, next: cursor, ended: 'open' }
      }
    }
    return { state, read, readOn }
  }

  it('hands every line once when another server answers with the same lines in another order', async () => {
    const { state, readOn } = route({ a: ['one', 'same', 'same', 'four'], b: ['one', 'same', 'four', 'same', 'five'] })
    const first = await readOn(0)
    expect(first.words).toEqual(['one', 'same', 'same', 'four'])
    state.current = 'b'
    const second = await readOn(first.next)
    expect(second.words).toEqual(['five'])
    expect([...first.numbers, ...second.numbers]).toEqual([1, 2, 3, 4, 5])
  })

  it('starts over for a component that starts over, though an earlier run is still waiting for its answer', async () => {
    const { read, readOn } = route({ a: ['one', 'two', 'three'] })
    const abandoned = read(0)
    expect((await readOn(0)).words).toEqual(['one', 'two', 'three'])
    await abandoned
  })

  it('rests between reads that bring nothing more, and after a failure', async () => {
    const { state, readOn } = route({ a: ['one', 'two', 'three'] })
    const { next } = await readOn(0)
    expect(state.rests).toBe(0)
    state.down = true
    expect((await readOn(next)).ended).toBe('failed')
    expect(state.rests).toBe(1)
    state.down = false
    expect((await readOn(next)).words).toEqual([])
    expect(state.rests).toBe(2)
  })
})
