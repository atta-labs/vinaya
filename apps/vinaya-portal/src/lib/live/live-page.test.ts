import { describe, expect, it } from 'bun:test'
import { existsSync, readdirSync } from 'node:fs'
import type { TaskView, TerminalLineView } from '@vinaya/mission-control'
import { BrainAbout, BrainHeader, boardStatus, LiveList } from '@vinaya/ui'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { boardState, livePulse, pulseText } from './board'
import { liveScreens } from './screens'
import {
  clockOffset,
  holdRead,
  nextReadIn,
  NO_READS,
  sinceText,
  STALE_MS,
  standingOf,
  UPDATE_GRACE_MS,
  UPDATING_AFTER_MS,
  updatingSince
} from './standing'
import { ACTIVE_MS, liveStatusOf } from './status'
import { createTerminalReader } from './terminal-reader'
import { LIVE_REPOSITORY_ID, type LivePicture } from './wire'

const NOW = 1_800_000_000_000
const LIMITED = { complete: false, limits: [{ kind: 'opening-limited', detail: 'older records are not shown.' }] }
const picture = (tasks: Partial<TaskView>[], coverage: object = { complete: true, limits: [] }): LivePicture =>
  ({
    repository: {
      id: LIVE_REPOSITORY_ID,
      remote: LIVE_REPOSITORY_ID,
      status: { live: true, connection: 'live', reason: null },
      coverage,
      tasks
    },
    finished: [],
    readAt: NOW
  }) as unknown as LivePicture

it('keeps the picture on screen when an answer was read earlier, and counts a successful read', () => {
  const newest = picture([{ task: 42 }])
  const older = { ...picture([]), readAt: NOW - 60_000 }
  const held = holdRead(holdRead(holdRead(NO_READS, newest), 'unreachable'), 'unreachable')
  expect(held).toEqual({ picture: newest, failure: 'unreachable', failures: 2 })
  const next = holdRead(held, older)
  expect(next).toEqual({ picture: newest, failure: null, failures: 0 })
  expect(next.picture).toBe(newest)
  expect(nextReadIn(next.failures)).toBe(nextReadIn(0))
  expect(holdRead(next, 'not-configured')).toEqual({ picture: null, failure: 'not-configured', failures: 1 })
})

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
    const old = { picture: held, failure: null, failures: 0 }
    expect(standingOf(old, NOW + STALE_MS, NOW)).toBe('offline')
  })

  it('calls a picture the CDN hands out while the server is still reading being updated, not live', () => {
    const reads = { picture: picture([]), failure: null, failures: 0 }
    expect(standingOf(reads, NOW + UPDATING_AFTER_MS - 1)).toBe('live')
    for (const age of [UPDATING_AFTER_MS, 20_000, 30_000]) {
      const since = updatingSince(reads, NOW + age, null)
      expect(standingOf(reads, NOW + age, since)).toBe('updating')
    }
  })

  it('counts a picture’s age on the server’s clock, so a visitor’s fast clock never reads it as being updated', async () => {
    const skew = 60_000
    const route = await import('@/app/api/live/clock/route')
    const answer = route.GET()
    expect(answer.headers.get('cache-control')).toBe('no-store')
    const { now: serverNow } = (await answer.json()) as { now: number }
    const offset = clockOffset(serverNow, serverNow + skew - 100, serverNow + skew + 100)
    expect(offset).toBe(-skew)
    const reads = { picture: picture([]), failure: null, failures: 0 }
    expect(standingOf(reads, NOW + skew + 4_000 + offset)).toBe('live')
    expect(clockOffset('soon', 0, 1)).toBe(0)
    expect(clockOffset(serverNow, serverNow, serverNow + 10_001)).toBe(0)
  })

  it('returns to live from being updated once a fresh picture arrives', () => {
    const now = NOW + STALE_MS
    const old = { picture: picture([]), failure: null, failures: 0 }
    const since = updatingSince(old, now, null)
    expect(standingOf(old, now, since)).toBe('updating')
    const refreshed = { ...old, picture: { ...old.picture, readAt: now } }
    expect(updatingSince(refreshed, now, since)).toBeNull()
    expect(standingOf(refreshed, now, since)).toBe('live')
  })

  it('goes offline when the picture stays old past the time allowed for being updated', () => {
    const first = NOW + 3 * 60 * 60_000
    const old = { picture: picture([]), failure: null, failures: 0 }
    const since = updatingSince(old, first, null)
    const anotherOld = { ...old, picture: { ...old.picture, readAt: NOW + 60_000 } }
    const later = first + UPDATE_GRACE_MS
    expect(updatingSince(anotherOld, later, since)).toBe(first)
    expect(standingOf(anotherOld, later - 1, since)).toBe('updating')
    expect(standingOf(anotherOld, later, since)).toBe('offline')
    expect(standingOf({ ...old, failure: 'unreachable', failures: 2 }, first, since)).toBe('offline')
    expect(standingOf({ ...old, failure: 'not-configured', failures: 1 }, first, since)).toBe('unavailable')
  })
})

describe('nextReadIn', () => {
  it('waits longer after each failure, up to a minute', () => {
    const waits = [1, 2, 3, 4, 5, 50].map(nextReadIn)
    expect(waits).toEqual([...waits].sort((a, b) => a - b))
    expect(waits.at(-1)).toBe(60_000)
  })
})

describe('sinceText', () => {
  it('never shows an age below zero when this device’s clock is behind', () => {
    expect(sinceText(NOW, NOW + 5_000)).toBe('0s')
  })
})

describe('the live Brain, standing by standing', () => {
  const said = (held: LivePicture | null, standing: Parameters<typeof boardState>[1]) => {
    const state = boardState(held, standing, 'UTC')
    const pulse = livePulse(held, standing, NOW)
    const board = renderToStaticMarkup(createElement(LiveList, { state, now: NOW }))
    return { status: boardStatus(state).kind, pulse, title: pulseText(pulse, standing, held, NOW + 4_000), board }
  }

  it('shows the age of a first old picture being updated wherever the dot is read', () => {
    const old = { ...picture([]), readAt: NOW - 3 * 60 * 60_000 }
    const reads = { picture: old, failure: null, failures: 0 }
    const shown = said(old, standingOf(reads, NOW, updatingSince(reads, NOW, null)))
    expect(shown.status).toBe('catching-up')
    expect(shown.board).toContain('Catching up')
    expect(shown.board).not.toMatch(/disconnected|out of date|cannot be read/i)
    expect(shown.pulse).toEqual({ tone: 'updating', text: 'being updated · 3h ago' })
    expect(shown.title).toBe('being updated · 3h ago')
  })

  it('shows no notice while the reading leaves older records out, and lights the dot all the same', () => {
    const limited = said({ ...picture([], LIMITED), finished: [{ lastSign: NOW }] as TaskView[] }, 'live')
    expect(limited.status).toBe('source-limited')
    expect(limited.board).not.toContain('data-board-part="status"')
    expect(limited.board).not.toContain('older records are not shown.')
    expect(limited.pulse).toEqual({ tone: 'live', text: 'live' })
    expect(limited.title).toBe('live · updated 4s ago')
    expect(said(picture([]), 'live').board).not.toContain('data-board-part="status"')
  })

  it('lights the dot by the rule of the site’s “Live” link, for every answer that rule has', () => {
    const notLive = picture([{ lastSign: NOW }])
    notLive.repository = { ...notLive.repository, status: { live: false, connection: 'reconnecting', reason: null } }
    for (const [held, state, tone, text] of [
      [picture([{ lastSign: NOW - ACTIVE_MS + 1 }]), 'live', 'live', 'live'],
      [{ ...picture([]), finished: [{ lastSign: NOW }] as TaskView[] }, 'live', 'live', 'live'],
      [picture([{ lastSign: NOW - ACTIVE_MS }]), 'quiet', 'quiet', 'the Log is quiet'],
      [picture([]), 'quiet', 'quiet', 'the Log is quiet'],
      [notLive, 'down', 'down', 'not receiving from the Log']
    ] as const) {
      expect(liveStatusOf(held, NOW).state).toBe(state)
      expect(livePulse(held, 'live', NOW)).toEqual({ tone, text })
    }
  })

  it('is never live without a picture that is, and never shows a task it was not given', () => {
    for (const [held, standing, status, tone, text] of [
      [null, 'loading', 'catching-up', 'idle', 'connecting'],
      [null, 'offline', 'disconnected', 'down', 'offline'],
      [picture([]), 'offline', 'disconnected', 'down', 'offline'],
      [null, 'unavailable', 'disconnected', 'down', 'not available']
    ] as const) {
      const shown = said(held, standing)
      expect(shown.status).toBe(status)
      expect(shown.pulse).toEqual({ tone, text })
      expect(shown.board).not.toContain('data-task-row')
    }
    expect(said(null, 'unavailable').board).toContain('has no access to Vinaya&#x27;s Log')
    // With no task on screen there is no picture that could be old.
    for (const standing of ['unavailable', 'offline'] as const)
      expect(said(null, standing).board).not.toContain('may be out of date')
    expect(said(null, 'offline').board).toContain('The Log cannot be read right now')
    expect(boardStatus(boardState(picture([{ task: 1 }]), 'offline')).detail).toContain('may be out of date')
    expect(said(picture([]), 'offline').title).toBe('offline · this picture is from 4s ago')
  })
})

describe('the live Brain’s screens', () => {
  it('has a tab for each screen it shows and for no other, with inner pages on their own screen’s tab', () => {
    expect(liveScreens('/live').map(({ label, href, active }) => [label, href, active])).toEqual([
      ['Mission Control', '/live', true],
      ['Statistics', '/live/statistics', false],
      ['Findings', '/live/findings', false],
      ['Proposals', undefined, false],
      ['Configuration', '/live/configuration', false]
    ])
    const activeOn = (path: string) =>
      liveScreens(path)
        .filter((screen) => screen.active)
        .map((screen) => screen.label)
    expect(activeOn('/live/task/7')).toEqual(['Mission Control'])
    expect(activeOn('/live/statistics')).toEqual(['Statistics'])
    expect(activeOn('/live/statistics/q1')).toEqual(['Statistics'])
  })

  it('has a page behind every tab, and none at an address without a tab', () => {
    const app = new URL('../../app/', import.meta.url)
    for (const { href } of liveScreens('/live').filter((screen) => screen.href))
      expect(existsSync(new URL(`.${href}/page.tsx`, app))).toBe(true)
    const inner = readdirSync(new URL('live/', app)).filter((name) => !/^_|\.tsx$/.test(name))
    expect(inner.sort()).toEqual(['configuration', 'findings', 'statistics', 'task'])
  })

  it('stands outside the site’s own bar and footer', () => {
    const app = new URL('../../app/', import.meta.url)
    expect(existsSync(new URL('live/page.tsx', app))).toBe(true)
    expect(existsSync(new URL('(site)/live', app))).toBe(false)
  })

  const facts = {
    website: '/',
    repositories: [{ name: LIVE_REPOSITORY_ID, tasks: 1 }],
    chosen: LIVE_REPOSITORY_ID,
    onChoose: () => {},
    workflows: ['vinaya-strict'] as const,
    workflow: 'vinaya-strict' as const,
    onChooseWorkflow: () => {},
    lastUpdate: 'unknown'
  }

  it('names only the repository and workflow it is given, with nothing to choose between', () => {
    const about = renderToStaticMarkup(createElement(BrainAbout, facts))
    expect(about).toContain(LIVE_REPOSITORY_ID)
    expect(about).toContain('Vinaya strict')
    expect(about).not.toContain('Superpowers')
    expect(about).not.toContain('data-about-choice')
  })

  it('leaves out the versions no run recorded, and says one a start left out is not recorded', () => {
    const before = renderToStaticMarkup(createElement(BrainAbout, { ...facts, lastUpdate: 'unknown' }))
    for (const row of ['release', 'engine', 'loop', 'rules', 'last-update'])
      expect(before).not.toContain(`data-about="${row}"`)
    const ran = { release: '0.50.0', engine: null, loop: 'vinaya-dev-review-v2', rules: '0.5.72' }
    const about = renderToStaticMarkup(createElement(BrainAbout, { ...facts, ran }))
    expect(about).toMatch(/Vinaya<\/dt><dd[^>]*>0\.50\.0/)
    expect(about).toMatch(/Engine<\/dt><dd[^>]*>not recorded/)
  })

  it('reads an age on hover alone, and links only the screens that are there', () => {
    const header = renderToStaticMarkup(
      createElement(BrainHeader, {
        ...facts,
        homeHref: '/live',
        screens: liveScreens('/live'),
        pulse: { tone: 'live', text: 'live' },
        pulseTitle: 'live · updated 4s ago'
      })
    )
    expect(header).toContain('title="live · updated 4s ago"')
    expect(header).toContain('data-board-field="pulse-text">live<')
    expect(header).toContain('href="/live/findings"')
    expect(header).toContain('data-screen-soon="Proposals"')
    expect(header).not.toContain('href="/live/proposals"')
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

  it('hands on the running test count the server answered, and none once it answers none', async () => {
    const tests = { done: 3, total: 9, failed: 1 }
    let running = true
    const read = createTerminalReader(7, {
      rest: async () => {},
      fetchImpl: async () => {
        const page = { lines: [], next: 0, more: false, leftOut: 0, reading: 'a', ...(running ? { tests } : {}) }
        return { ok: true, text: async () => JSON.stringify(page) }
      }
    })
    expect(await read(0)).toHaveProperty('tests', tests)
    running = false
    expect(await read(0)).not.toHaveProperty('tests')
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
