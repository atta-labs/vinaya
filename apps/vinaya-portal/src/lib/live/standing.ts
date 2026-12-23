import type { LiveFailure, LivePicture } from './wire'

/* What the live page says about itself, from the last picture and how the last reads went. */

/** Time between two reads of the picture while they succeed. */
export const PICTURE_EVERY_MS = 4_000
/** Time to the next read after one, two, three… failures in a row; the last repeats. */
const AFTER_FAILURE_MS = [4_000, 8_000, 15_000, 30_000, 60_000] as const
/** A picture read longer ago than this is no longer called live, whatever the last request said. */
export const STALE_MS = 45_000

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
  /** The Log cannot be read now; a picture, if any, is the last one read. */
  | 'offline'
  | 'live'

export function nextReadIn(failures: number): number {
  if (failures === 0) return PICTURE_EVERY_MS
  return AFTER_FAILURE_MS[Math.min(failures, AFTER_FAILURE_MS.length) - 1] ?? PICTURE_EVERY_MS
}

export function standingOf({ picture, failure, failures }: LiveReads, now: number): Standing {
  if (picture === null) return failure === null ? 'loading' : failure === 'not-configured' ? 'unavailable' : 'offline'
  // One failed read is not yet an outage: the picture on screen is a few seconds old.
  const fresh = now - picture.readAt < STALE_MS
  return fresh && failures < 2 ? 'live' : 'offline'
}

/** `4s`, `12m`, `3h`, `2d`: how long ago a time was; a time ahead of this device's clock reads as now. */
export function sinceText(now: number, at: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`
  return `${Math.floor(seconds / 86_400)}d`
}

/** What is happening on the board now, in one sentence. */
export function activityText({ repository, finished }: LivePicture, now: number): string {
  const tasks = repository.tasks
  const running = tasks.filter((task) => task.state === 'running').length
  if (running > 0) return `${running} ${running === 1 ? 'task is' : 'tasks are'} running right now.`
  const last = Math.max(0, ...[...tasks, ...finished].map((task) => task.prStateSince ?? 0))
  const lastEnd = last > 0 ? ` The last task ended ${sinceText(now, last)} ago.` : ''
  return `Nothing is running right now.${lastEnd}`
}
