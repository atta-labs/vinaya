import type { MissionControlState, RepositoryState } from '@vinaya/mission-control'
import type { Pulse } from '@vinaya/ui'
import { type Standing, sinceText } from './standing'
import { type LiveState, liveStatusOf } from './status'
import { LIVE_REPOSITORY_ID, type LivePicture } from './wire'

/* The live picture as the Brain's own components take it. How the reading stands is said in the source states the Brain
   already has, so the board and its badge say it here as they do there. The header's dot is this site's own: it follows
   the rule of the "Live" link that leads here. */

type SourceStatus = RepositoryState['status']

/** The repository's source, by how the page's reading of it stands. */
function sourceStatus(standing: Standing, picture: LivePicture | null): SourceStatus {
  switch (standing) {
    case 'live':
      return picture?.repository.status ?? { live: false, connection: 'opening', reason: null }
    case 'loading':
      return { live: false, connection: 'opening', reason: null }
    case 'updating':
      return { live: false, connection: 'catching-up', reason: null }
    case 'offline':
      return {
        live: false,
        connection: picture ? 'reconnecting' : 'unavailable',
        reason: 'The Log cannot be read right now; this page keeps trying.'
      }
    case 'unavailable':
      return {
        live: false,
        connection: 'unavailable',
        reason: "This copy of the site has no access to Vinaya's Log, so there is nothing live to show."
      }
  }
}

/** The state the board draws, its times in `timeZone`; without a picture, the one repository with no task yet. */
export function boardState(picture: LivePicture | null, standing: Standing, timeZone?: string): MissionControlState {
  const zone = timeZone ? { timeZone } : {}
  const tasks = picture?.repository.tasks ?? []
  return {
    phase: 'open',
    generation: 1,
    lastUpdateAt: picture?.readAt ?? null,
    attempts: 0,
    repositories: {
      [LIVE_REPOSITORY_ID]: {
        id: LIVE_REPOSITORY_ID,
        remote: picture?.repository.remote ?? LIVE_REPOSITORY_ID,
        status: sourceStatus(standing, picture),
        coverage: picture?.repository.coverage ?? { complete: false, limits: [] },
        ...zone,
        tasks: Object.fromEntries(tasks.map((task) => [task.task, { ...task, ...zone }]))
      }
    }
  }
}

/** The dot for each answer of the "Live" link's rule. */
const PULSES: Record<LiveState, Pulse> = {
  live: { tone: 'live', text: 'live' },
  quiet: { tone: 'quiet', text: 'the Log is quiet' },
  down: { tone: 'down', text: 'not receiving from the Log' }
}

/**
 * The header's dot, by the rule of the "Live" link's hexagon, so the two agree. Records the reading leaves out do not
 * colour it: the board says that above its rows. An old picture that is being updated gives its age.
 */
export function livePulse(picture: LivePicture | null, standing: Standing, now: number): Pulse {
  if (standing === 'loading') return { tone: 'idle', text: 'connecting' }
  if (standing === 'unavailable') return { tone: 'down', text: 'not available' }
  if (standing === 'offline' || picture === null) return { tone: 'down', text: 'offline' }
  if (standing === 'updating')
    return { tone: 'updating', text: `being updated · ${sinceText(now, picture.readAt)} ago` }
  return PULSES[liveStatusOf(picture, now).state]
}

/** The dot's hover title: its words, and how old the picture on screen is. */
export function pulseText(pulse: Pulse, standing: Standing, picture: LivePicture | null, now: number): string {
  if (picture === null || standing === 'updating') return pulse.text
  const age = `${sinceText(now, picture.readAt)} ago`
  return standing === 'live' ? `${pulse.text} · updated ${age}` : `${pulse.text} · this picture is from ${age}`
}
