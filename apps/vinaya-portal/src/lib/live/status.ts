import { STALE_MS } from './standing'
import type { LiveFailure, LivePicture } from './wire'

/* Whether Vinaya's own Log is sending. One rule for the site's "Live" link and for the dot in the live page's header:
   the status route asks it of the server's picture, the header of the picture on screen. */

export const LIVE_STATUS_ROUTE = '/api/live/status'

/** A sign newer than this means the Log is sending. It is the age at which Mission Control calls a task silent. */
export const ACTIVE_MS = 5 * 60_000

const STATES = ['live', 'quiet', 'down'] as const
export type LiveState = (typeof STATES)[number]

/** `lastSignAt` is when the newest record of any task shown was written; `null` when there is none or it is not known. */
export type LiveStatus = { state: LiveState; lastSignAt: number | null }

const DOWN: LiveStatus = { state: 'down', lastSignAt: null }

/**
 * `live`: the Log was just read, and some task, running or finished, gave a sign in the last five minutes. `quiet`: the
 * Log was just read and nothing gave one. `down`: the Log cannot be read, or this copy of the site may not read it.
 * A task that only says it is running does not count: its loop may have died.
 */
export function liveStatusOf(picture: LivePicture | LiveFailure, now: number): LiveStatus {
  if (typeof picture === 'string') return DOWN
  const { repository, finished, readAt } = picture
  if (!repository.status.live || now - readAt >= STALE_MS) return DOWN
  const signs = [...repository.tasks, ...finished].flatMap(({ lastSign }) => lastSign ?? [])
  if (signs.length === 0) return { state: 'quiet', lastSignAt: null }
  const lastSignAt = Math.max(...signs)
  return { state: now - lastSignAt < ACTIVE_MS ? 'live' : 'quiet', lastSignAt }
}

/** Reads the status route's answer in the browser; anything that is not one reads as `down`. */
export function parseLiveState(text: string): LiveState {
  try {
    const { state } = JSON.parse(text) as { state?: unknown }
    return STATES.find((known) => known === state) ?? 'down'
  } catch {
    return 'down'
  }
}
