import type { LiveFailure, LivePicture } from './wire'

/* What the live page says about itself, from the last picture and how the last reads went. */

/** Time between two reads of the picture while they succeed. */
export const PICTURE_EVERY_MS = 4_000
/** Time to the next read after one, two, three… failures in a row; the last repeats. */
const AFTER_FAILURE_MS = [4_000, 8_000, 15_000, 30_000, 60_000] as const
/** A picture read longer ago than this is no longer called live, whatever the last request said. */
export const STALE_MS = 45_000
/** How long an old picture can show as being updated before the page calls it offline. */
export const UPDATE_GRACE_MS = 45_000

export type LiveReads = {
  picture: LivePicture | null
  /** Why the last read failed; `null` when it succeeded or none has ended. */
  failure: LiveFailure | null
  /** Failures in a row. */
  failures: number
}

export const NO_READS: LiveReads = { picture: null, failure: null, failures: 0 }

export type Standing =
  /** No answer yet. */
  | 'loading'
  /** This deployment has no read credential: there is no live view to wait for. */
  | 'unavailable'
  | 'updating'
  /** The Log cannot be read now; a picture, if any, is the last one read. */
  | 'offline'
  | 'live'

export function nextReadIn(failures: number): number {
  if (failures === 0) return PICTURE_EVERY_MS
  return AFTER_FAILURE_MS[Math.min(failures, AFTER_FAILURE_MS.length) - 1] ?? PICTURE_EVERY_MS
}

/** The first time this page saw a picture age out. Further old replies do not restart the wait. */
export function updatingSince({ picture }: LiveReads, now: number, since: number | null): number | null {
  return picture !== null && now - picture.readAt >= STALE_MS ? (since ?? now) : null
}

export function standingOf(
  { picture, failure, failures }: LiveReads,
  now: number,
  since: number | null = null
): Standing {
  if (failure === 'not-configured') return 'unavailable'
  if (picture === null) return failure === null ? 'loading' : 'offline'
  // One failed read is not yet an outage: the picture on screen is a few seconds old.
  const fresh = now - picture.readAt < STALE_MS
  if (failures >= 2) return 'offline'
  if (fresh) return 'live'
  return picture.repository.status.live && now - (since ?? now) < UPDATE_GRACE_MS ? 'updating' : 'offline'
}

/** `4s`, `12m`, `3h`, `2d`: how long ago a time was; a time ahead of this device's clock reads as now. */
export function sinceText(now: number, at: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`
  return `${Math.floor(seconds / 86_400)}d`
}
