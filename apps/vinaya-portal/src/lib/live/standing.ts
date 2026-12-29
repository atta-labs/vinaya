import type { LiveFailure, LivePicture } from './wire'

/* What the live page says about itself, from the last picture and how the last reads went. */

/** Time between two reads of the picture while they succeed. */
export const PICTURE_EVERY_MS = 4_000
/** Time to the next read after one, two, three… failures in a row; the last repeats. */
const AFTER_FAILURE_MS = [4_000, 8_000, 15_000, 30_000, 60_000] as const
/**
 * A picture this old is no longer called live on this page: it is past the few seconds that reading every
 * `PICTURE_EVERY_MS` through the CDN takes, so the server has not brought it up to date yet.
 */
export const UPDATING_AFTER_MS = 15_000
/**
 * The age at which the "Live" link calls the Log down, and until which this page leaves on screen as read a picture the
 * server says it is not following.
 */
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

export function holdRead(held: LiveReads, result: LivePicture | LiveFailure): LiveReads {
  if (result === 'not-configured') return { picture: null, failure: result, failures: held.failures + 1 }
  if (typeof result === 'string') return { ...held, failure: result, failures: held.failures + 1 }
  const picture = held.picture && held.picture.readAt > result.readAt ? held.picture : result
  return { picture, failure: null, failures: 0 }
}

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

/** A clock answer slower than this says too little about when the server read its clock. */
const CLOCK_ANSWER_MS = 10_000

/**
 * What to add to this device's clock to get the server's, from the server's time in an answer asked for at `sentAt`
 * and received at `receivedAt`: a picture's age is counted against the clock that dated it. 0 when it cannot be told.
 */
export function clockOffset(serverNow: unknown, sentAt: number, receivedAt: number): number {
  if (typeof serverNow !== 'number' || !Number.isFinite(serverNow) || receivedAt - sentAt > CLOCK_ANSWER_MS) return 0
  return Math.round(serverNow - (sentAt + receivedAt) / 2)
}

/** The first time this page saw a picture age out. Further old replies do not restart the wait. */
export function updatingSince({ picture }: LiveReads, now: number, since: number | null): number | null {
  return picture !== null && now - picture.readAt >= UPDATING_AFTER_MS ? (since ?? now) : null
}

export function standingOf(
  { picture, failure, failures }: LiveReads,
  now: number,
  since: number | null = null
): Standing {
  if (failure === 'not-configured') return 'unavailable'
  if (picture === null) return failure === null ? 'loading' : 'offline'
  // One failed read is not yet an outage: the picture on screen may be a few seconds old.
  if (failures >= 2) return 'offline'
  const age = now - picture.readAt
  if (age < UPDATING_AFTER_MS) return 'live'
  if (!picture.repository.status.live) return age < STALE_MS ? 'live' : 'offline'
  return now - (since ?? now) < UPDATE_GRACE_MS ? 'updating' : 'offline'
}

/** `4s`, `12m`, `3h`, `2d`: how long ago a time was; a time ahead of this device's clock reads as now. */
export function sinceText(now: number, at: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`
  return `${Math.floor(seconds / 86_400)}d`
}
