import type { MissionControlState, RepositoryState } from '@vinaya/mission-control'
import { boardStatus, type Pulse, pulseOf } from '@vinaya/ui'
import { type Standing, sinceText } from './standing'
import { LIVE_REPOSITORY_ID, type LivePicture } from './wire'

/* The live picture as the Brain's own components take it. How the reading stands is said in the source states Studio
   already has, so the board, its badge and the header's dot say it here as they do there. */

type SourceStatus = RepositoryState['status']

/** The repository's source, by how the page's reading of it stands. */
function sourceStatus(standing: Standing, picture: LivePicture | null): SourceStatus {
  switch (standing) {
    case 'live':
      return picture?.repository.status ?? { live: false, connection: 'opening', reason: null }
    case 'loading':
      return { live: false, connection: 'opening', reason: null }
    case 'offline':
      return {
        live: false,
        connection: picture ? 'reconnecting' : 'unavailable',
        reason: 'The Log cannot be reached right now; this page keeps trying.'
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

/** The header's dot: the board's own standing, in words a visitor reads out once, not at every second. */
export function livePulse(state: MissionControlState, standing: Standing): Pulse {
  if (standing === 'loading') return { tone: 'idle', text: 'connecting' }
  if (standing === 'offline') return { tone: 'down', text: 'offline' }
  if (standing === 'unavailable') return { tone: 'down', text: 'not available' }
  const status = boardStatus(state)
  const { tone } = pulseOf(state, status)
  return { tone, text: tone === 'live' ? 'live' : status.label.toLowerCase() }
}

/** The dot's hover title: its words, and how old the picture on screen is. */
export function pulseText(pulse: Pulse, standing: Standing, picture: LivePicture | null, now: number): string {
  if (picture === null) return pulse.text
  const age = `${sinceText(now, picture.readAt)} ago`
  return standing === 'live' ? `${pulse.text} · updated ${age}` : `${pulse.text} · this picture is from ${age}`
}
