/**
 * Each Log seat's title, as the Log's own roles name it: what a task page shows beside a seat's glyph. A seat with no
 * title here reads as recorded. The Brain's tests hold this table to Vinaya's Log roles, so the two never drift.
 */
export const SEAT_TITLES: Readonly<Record<string, string>> = {
  planner: 'Planner',
  developer: 'Developer',
  'code-reviewer': 'Code review',
  security: 'Security review',
  'plan-reviewer': 'Plan review',
  principal: 'Principal',
  archivist: 'Archivist',
  architect: 'Architect'
}

/** A seat's title, or the seat as recorded when it has none. */
export function seatTitle(seat: string): string {
  return SEAT_TITLES[seat] ?? seat
}

/** Seat titles the Log wrote before a seat was renamed, each with the title it has now. */
export const EARLIER_SEAT_TITLES: Readonly<Record<string, string>> = {
  Security: 'Security review'
}

/** A recorded line's seat title as the seat is called now, so lines written before a rename filter with it. */
export function currentSeatTitle(title: string): string {
  return EARLIER_SEAT_TITLES[title] ?? title
}

/** The seats a task's terminal filters by: the loop's three agent seats and the loop itself. */
export const TERMINAL_SEATS: readonly string[] = [
  SEAT_TITLES.developer as string,
  SEAT_TITLES['code-reviewer'] as string,
  SEAT_TITLES.security as string,
  'Loop'
]
