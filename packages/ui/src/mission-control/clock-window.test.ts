import { describe, expect, test } from 'bun:test'
import type { RoundView, TaskView } from '@vinaya/mission-control'
import { boxPlaces, clockWindow, placeOf, roundEnd, roundStart, turnReach } from './clock-window'

const MINUTE = 60_000
const NOW = 1_000 * 15 * MINUTE

const round = (over: Partial<RoundView>): RoundView => ({
  n: 1,
  startedAt: null,
  endedAt: null,
  wallMs: null,
  outcome: null,
  checksGreen: null,
  agents: {},
  seats: [],
  confidence: null,
  reviewers: [],
  findings: null,
  ...over
})
const task = (rounds: RoundView[], state: TaskView['state'] = 'running') => ({ rounds, state }) as TaskView

describe('the clock axis', () => {
  test('is never under an hour or over three', () => {
    expect(NOW - clockWindow([], NOW).from).toBe(60 * MINUTE)
    const old = clockWindow([task([round({ startedAt: NOW - 600 * MINUTE })])], NOW)
    expect(NOW - old.from).toBe(180 * MINUTE)
  })

  test('slides with now: a second later every time stands one second nearer the start', () => {
    const tasks = [task([round({ startedAt: NOW - 130 * MINUTE })])]
    const [before, after] = [clockWindow(tasks, NOW), clockWindow(tasks, NOW + 1_000)]
    expect(before.to - before.from).toBe(150 * MINUTE)
    expect(after.from - before.from).toBe(1_000)
    expect(after.ticks).toEqual(before.ticks)
  })

  test('holds a time outside it at its ends', () => {
    const window = clockWindow([], NOW)
    expect(placeOf(window, window.from - MINUTE)).toBe(0)
    expect(placeOf(window, NOW + MINUTE)).toBe(1)
    expect(placeOf(window, NOW - 30 * MINUTE)).toBe(0.5)
  })

  test('holds every seat inside its round', () => {
    const seats = [{ seat: 'developer', state: 'done' as const, endedAt: NOW - MINUTE }]
    const short = round({ startedAt: NOW - 60 * MINUTE, wallMs: 10 * MINUTE, outcome: 'green', seats })
    expect(roundEnd(task([short]), short, NOW)).toBe(NOW - MINUTE)
  })

  test('begins a round at its Developer turn when that is earlier than the round record', () => {
    const seats = [{ seat: 'developer', state: 'done' as const, startedAt: NOW - 20 * MINUTE }]
    expect(roundStart(round({ startedAt: NOW - 10 * MINUTE, seats }))).toBe(NOW - 20 * MINUTE)
  })

  test('draws an open round that recorded no start from its seats', () => {
    const seats = [{ seat: 'developer', state: 'working' as const, startedAt: NOW - 5 * MINUTE }]
    const open = round({ seats })
    expect([roundStart(open), roundEnd(task([open]), open, NOW)]).toEqual([NOW - 5 * MINUTE, NOW])
    expect(roundStart(round({}))).toBeNull()
  })

  test('runs an open round to now only while the task still runs', () => {
    const open = round({ startedAt: NOW - 5 * MINUTE })
    expect(roundEnd(task([open]), open, NOW)).toBe(NOW)
    expect(roundEnd(task([open], 'presumed_dead'), open, NOW)).toBeNull()
  })

  test('spans every turn of a seat, past the end the round recorded', () => {
    const turns = [
      { state: 'done' as const, startedAt: NOW - 50 * MINUTE, endedAt: NOW - 45 * MINUTE },
      { state: 'done' as const, startedAt: NOW - 20 * MINUTE, endedAt: NOW - 15 * MINUTE }
    ]
    const seats = [{ seat: 'developer', state: 'done' as const, startedAt: NOW - 20 * MINUTE, turns }]
    const closed = round({ startedAt: NOW - 40 * MINUTE, endedAt: NOW - 30 * MINUTE, outcome: 'green', seats })
    expect([roundStart(closed), roundEnd(task([closed]), closed, NOW)]).toEqual([NOW - 50 * MINUTE, NOW - 15 * MINUTE])
  })

  test('reaches now only from the newest turn of a round still going', () => {
    const turns = [
      { state: 'working' as const, startedAt: NOW - 20 * MINUTE, endedAt: null },
      { state: 'working' as const, startedAt: NOW - 5 * MINUTE, endedAt: null }
    ]
    const seat = { seat: 'developer', state: 'working' as const, turns }
    const open = round({ seats: [seat] })
    const reach = (state: TaskView['state'], index: number) => turnReach(task([open], state), open, seat, index, NOW)
    expect([reach('running', 0), reach('running', 1)]).toEqual([null, NOW])
    for (const state of ['merged', 'closed', 'presumed_dead'] as const) expect(reach(state, 1)).toBeNull()
    expect(roundEnd(task([open], 'merged'), open, NOW)).toBe(NOW - 5 * MINUTE)
  })

  test('keeps a short box from lying on the one before it', () => {
    const [older, newer] = boxPlaces(
      [
        { from: 0.5, to: 0.99 },
        { from: 0.99, to: 1 }
      ],
      '2rem'
    )
    const newerLeft = 'min(99%, 100% - 2rem)'
    expect(newer).toEqual({ left: `calc(${newerLeft})`, width: `calc(100% - ${newerLeft})` })
    expect(older?.width.startsWith(`calc(min(99%, ${newerLeft} - 2px) - `)).toBe(true)
  })
})
