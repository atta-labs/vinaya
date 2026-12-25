// The one way Vinaya's screens write a time, a length of time, a count and a share. No React and no import, so a server
// reads it alone, as `@vinaya/ui/format`. A value that was not recorded reads "unknown", never zero.

export const UNKNOWN_WORD = 'unknown'

// --- a length of time

/**
 * How much of a length of time is written: `unit`, the largest unit alone (`2h`), for an age that only has to be about
 * right; `short`, the two largest (`2h 05m`), for a length that was measured; `seconds`, down to the second
 * (`2h 05m 09s`), for a clock running in sight, its parts held together so a narrow cell never breaks inside it.
 */
export type DurationDetail = 'unit' | 'short' | 'seconds'

const two = (part: number) => String(part % 60).padStart(2, '0')

export function durationText(ms: number | null | undefined, detail: DurationDetail = 'short'): string {
  if (ms == null || !Number.isFinite(ms)) return UNKNOWN_WORD
  const seconds = Math.max(0, Math.floor(ms / 1_000))
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  if (minutes === 0) return `${seconds}s`
  if (detail === 'unit') return hours === 0 ? `${minutes}m` : hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
  if (detail === 'short') return hours === 0 ? `${minutes}m ${two(seconds)}s` : `${hours}h ${two(minutes)}m`
  const parts = hours === 0 ? [`${minutes}m`] : [`${hours}h`, `${two(minutes)}m`]
  return [...parts, `${two(seconds)}s`].join('\u00a0')
}

/** The time between two recorded moments; `null` when either is missing or they are out of order. */
export function elapsedBetween(start: number | null | undefined, end: number | null | undefined): number | null {
  return start != null && end != null && start > 0 && end >= start && Number.isFinite(end - start) ? end - start : null
}

/** The time since a recorded moment, by the page's own clock: a moment a little ahead of that clock is just now. */
export function elapsedSince(now: number, since: number | null | undefined): number | null {
  return since != null && Number.isFinite(since) && since > 0 ? Math.max(0, now - since) : null
}

/** How an age reads: its largest unit, or down to the second so it counts in sight. */
export type AgeDetail = Extract<DurationDetail, 'unit' | 'seconds'>

/** How long something has waited or been silent: `4m`. */
export function waitText(now: number, since: number | null | undefined, detail: AgeDetail = 'unit'): string {
  return durationText(elapsedSince(now, since), detail)
}

/** How long ago something was: `4m ago`. */
export function ageText(now: number, since: number | null | undefined, detail?: AgeDetail): string {
  const age = waitText(now, since, detail)
  return age === UNKNOWN_WORD ? age : `${age} ago`
}

// --- a moment

/** The zone a payload that names none is read in. */
const FALLBACK_TIME_ZONE = 'UTC'

/** The zone to read times in: the one the server served when the runtime knows it, else the fallback. */
export function timeZoneOf(timeZone: string | null | undefined): string {
  if (!timeZone) return FALLBACK_TIME_ZONE
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone })
    return timeZone
  } catch {
    return FALLBACK_TIME_ZONE
  }
}

/** A recorded moment as the clock to the second in the served zone: `10:05:00`. */
export function clockText(at: number | null | undefined, timeZone?: string | null): string {
  if (at == null || !Number.isFinite(at) || at <= 0) return UNKNOWN_WORD
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone: timeZoneOf(timeZone)
  }).format(new Date(at))
}

/** The same clock followed by its zone's name: `10:05:00 UTC`. */
export function updateTimeText(at: number | null | undefined, timeZone?: string | null): string {
  const clock = clockText(at, timeZone)
  return clock === UNKNOWN_WORD ? clock : `${clock} ${timeZoneOf(timeZone)}`
}

// --- a count and a share

const GROUPED = new Intl.NumberFormat('en-US')

/** A count in full: `1,204`. */
export function countText(count: number): string {
  return GROUPED.format(count)
}

/**
 * A token count, in full (`1,204,300`) or `compact` for a figure read at a glance (`940`, `12K`, `1.9M`). `partial` marks
 * a sum that misses a part: `+` where there is room for a mark, ` + unknown` where there is room for the word.
 */
export function tokenText(
  tokens: number | null,
  { compact = false, partial = '' }: { compact?: boolean; partial?: '' | '+' | ' + unknown' } = {}
): string {
  if (tokens === null) return UNKNOWN_WORD
  return (compact ? compactText(tokens) : countText(tokens)) + partial
}

function compactText(count: number): string {
  if (count < 1_000) return String(Math.round(count))
  // the bounds stand where a figure would round up to the next unit, so none ever reads "1000K"
  if (count < 999_500) return `${Math.round(count / 1_000)}K`
  if (count < 999_500_000) return `${(count / 1_000_000).toFixed(count < 9_950_000 ? 1 : 0)}M`
  return `${(count / 1_000_000_000).toFixed(count < 9_950_000_000 ? 1 : 0)}B`
}

/** A share of a whole, 0 to 1, as a whole percentage: `57%`. */
export function percentText(share: number): string {
  return `${Math.round(share * 100)}%`
}
