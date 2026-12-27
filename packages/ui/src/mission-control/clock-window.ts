/** The Clock view's time axis, worked out from the rounds on show. No React, so each is tested as a function. */
import type { RoundView, TaskView } from '@vinaya/mission-control'

const MINUTE = 60_000
const SHORTEST = 60 * MINUTE
const LONGEST = 180 * MINUTE

export type ClockWindow = { from: number; to: number; ticks: number[] }

/** A seat's turns: each it recorded, else the one its own times describe. */
export function turnsOf(seat: RoundView['seats'][number]) {
  return seat.turns && seat.turns.length > 0
    ? seat.turns
    : [{ state: seat.state, startedAt: seat.startedAt ?? null, endedAt: seat.endedAt ?? null }]
}

/**
 * When a round began on the axis: the earliest of its own recorded start and its seats' starts, since a round is often
 * recorded after its Developer's turn began. `null` when none is known.
 */
export function roundStart(round: RoundView): number | null {
  const turns = round.seats.flatMap(turnsOf)
  const starts = [round.startedAt, ...turns.map((turn) => turn.startedAt)].filter((at) => at != null)
  return starts.length > 0 ? Math.min(...starts) : null
}

/** From the earliest round on show to now, never under one hour or over three, starting on a quarter hour. */
export function clockWindow(tasks: readonly TaskView[], now: number): ClockWindow {
  const starts = tasks.flatMap((task) => task.rounds.flatMap((round) => roundStart(round) ?? []))
  const reach = starts.length > 0 ? now - Math.min(...starts) : SHORTEST
  const span = Math.min(LONGEST, Math.max(SHORTEST, reach))
  const quarter = 15 * MINUTE
  const from = Math.floor((now - span) / quarter) * quarter
  const step = span > 120 * MINUTE ? 2 * quarter : quarter
  const ticks: number[] = []
  // a tick close to now would run into the clock's own reading
  for (let at = from + step; at < now - step / 2; at += step) ticks.push(at)
  return { from, to: now, ticks }
}

/** A time's place on the axis, from 0 to 1; times outside it are held at its ends. */
export function placeOf({ from, to }: ClockWindow, at: number): number {
  return to <= from ? 0 : Math.min(1, Math.max(0, (at - from) / (to - from)))
}

/**
 * When a round ended: now while it is the open round of a running task; else the latest of its recorded end, its start
 * plus its measured length, and the ends its seats recorded, so no seat's bar falls outside it. `null` when none is
 * known.
 */
export function roundEnd(task: TaskView, round: RoundView, now: number): number | null {
  const latest = round.n === Math.max(...task.rounds.map((each) => each.n))
  const open = round.endedAt === null && round.outcome === null
  if (latest && open && (task.state === 'running' || task.state === 'needs_you')) return now
  const ends = [
    ...(round.endedAt === null ? [] : [round.endedAt]),
    ...(round.startedAt === null || round.wallMs === null ? [] : [round.startedAt + round.wallMs]),
    ...round.seats.flatMap(turnsOf).flatMap((turn) => turn.endedAt ?? [])
  ]
  return ends.length > 0 ? Math.max(...ends) : null
}
