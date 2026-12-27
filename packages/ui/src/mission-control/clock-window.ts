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

/**
 * From the earliest round on show to now, never under one hour or over three. The stretch is a whole number of half
 * hours, so the axis slides with now at one speed instead of jumping each time it takes in a little more.
 */
export function clockWindow(tasks: readonly TaskView[], now: number): ClockWindow {
  const starts = tasks.flatMap((task) => task.rounds.flatMap((round) => roundStart(round) ?? []))
  const reach = starts.length > 0 ? now - Math.min(...starts) : SHORTEST
  const quarter = 15 * MINUTE
  const span = Math.min(LONGEST, Math.max(SHORTEST, Math.ceil(reach / (2 * quarter)) * 2 * quarter))
  const from = now - span
  const step = span > 120 * MINUTE ? 2 * quarter : quarter
  const ticks: number[] = []
  // an hour's name is centred on its line: too close to the start it leaves the axis, too close to now it meets the clock
  for (let at = Math.ceil((from + span / 40) / step) * step; at < now - step / 2; at += step) ticks.push(at)
  return { from, to: now, ticks }
}

/** A time's place on the axis, from 0 to 1; times outside it are held at its ends. */
export function placeOf({ from, to }: ClockWindow, at: number): number {
  return to <= from ? 0 : Math.min(1, Math.max(0, (at - from) / (to - from)))
}

/** Whether a round is still going: the latest one, not closed, of a task that runs or waits on a person. */
export function isLive(task: TaskView, round: RoundView): boolean {
  const latest = round.n === Math.max(...task.rounds.map((each) => each.n))
  const open = round.endedAt === null && round.outcome === null
  return latest && open && (task.state === 'running' || task.state === 'needs_you')
}

/**
 * How far a turn's bar reaches: its recorded end; now only for the newest turn, still working, of a round still going;
 * else `null`, an end nobody recorded.
 */
export function turnReach(
  task: TaskView,
  round: RoundView,
  seat: RoundView['seats'][number],
  index: number,
  now: number
): number | null {
  const turns = turnsOf(seat)
  const turn = turns[index]
  if (!turn || turn.endedAt !== null) return turn?.endedAt ?? null
  return index === turns.length - 1 && turn.state === 'working' && isLive(task, round) ? now : null
}

/**
 * Where a task's boxes stand, as CSS lengths of the track, oldest first. A box is never narrower than `least` and never
 * reaches the next one: a short box grows back towards the start, and the one before it gives way.
 */
export function boxPlaces(spans: readonly { from: number; to: number }[], least: string, gap = '2px') {
  const places: { left: string; width: string }[] = []
  let next: string | null = null
  for (const span of [...spans].reverse()) {
    const own = `${span.to * 100}%`
    const end: string = next === null ? own : `min(${own}, ${next} - ${gap})`
    const left = `min(${span.from * 100}%, ${end} - ${least})`
    places.unshift({ left: `calc(${left})`, width: `calc(${end} - ${left})` })
    next = left
  }
  return places
}

/**
 * When a round ended: now while it is the open round of a running task; else the latest of its recorded end, its start
 * plus its measured length, and the ends its seats recorded, so no seat's bar falls outside it. `null` when none is
 * known.
 */
export function roundEnd(task: TaskView, round: RoundView, now: number): number | null {
  if (isLive(task, round)) return now
  const ends = [
    ...(round.endedAt === null ? [] : [round.endedAt]),
    ...(round.startedAt === null || round.wallMs === null ? [] : [round.startedAt + round.wallMs]),
    // a turn with no recorded end still has its start to hold inside the box
    ...round.seats.flatMap(turnsOf).flatMap((turn) => turn.endedAt ?? turn.startedAt ?? [])
  ]
  return ends.length > 0 ? Math.max(...ends) : null
}
