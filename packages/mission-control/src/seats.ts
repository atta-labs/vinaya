/**
 * Each Log seat's title, as the Log's own roles name it: what a task page shows beside a seat's glyph. A seat with no
 * title here reads as recorded. Studio's tests hold this table to Vinaya's Log roles, so the two never drift.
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
