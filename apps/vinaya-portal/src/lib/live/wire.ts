import {
  type MissionControlState,
  parseServerMessage,
  parseTerminalPage,
  type RepositoryView,
  type TaskView,
  type TerminalPageView
} from '@vinaya/mission-control'

/* What the live page's two routes answer, and how the browser reads it: Mission Control's own wire format, with the few
   facts a public page adds. Nothing here reaches the Log. */

/** The one repository the live page shows. Fixed here: no request, route or setting names another. */
export const LIVE_REPOSITORY = { owner: 'atta-labs', repo: 'vinaya' } as const
export const LIVE_REPOSITORY_ID = `${LIVE_REPOSITORY.owner}/${LIVE_REPOSITORY.repo}`

export const LIVE_PICTURE_ROUTE = '/api/live/mission-control'
export const LIVE_TERMINAL_ROUTE = '/api/live/terminal'

/** A task or a cursor in a terminal request: a whole number, no longer than any the Log can hold. */
export const WHOLE_NUMBER = /^\d{1,15}$/

/** Why a live route has nothing to show: this deployment holds no read credential, or the Log cannot be read now. */
export type LiveFailure = 'not-configured' | 'unreachable'

/** The picture route's answer: a Mission Control snapshot of the one repository, and what the page adds to it. */
export type LivePictureReply = {
  v: 1
  type: 'snapshot'
  generation: number
  repositories: [RepositoryView]
  /** The tasks that last left the board (merged or closed over an hour ago), newest end first. */
  finished: TaskView[]
  /** When the Log was last read to its newest record. */
  readAt: number
}

/** The terminal route's answer: a page of a task's lines, and which server reading numbered them. */
export type LiveTerminalReply = TerminalPageView & { reading: string }

export type LivePicture = { repository: RepositoryView; finished: TaskView[]; readAt: number }

function record(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** The one repository of a snapshot, checked field by field by the wire format's own reader. */
function repositoryOf(snapshot: string): RepositoryView | null {
  const message = parseServerMessage(snapshot)
  const repository = message?.type === 'snapshot' ? message.repositories[0] : undefined
  return repository?.id === LIVE_REPOSITORY_ID ? repository : null
}

/** Reads the picture route's answer; `null` for anything that is not one. */
export function parseLivePicture(text: string): LivePicture | null {
  const reply = record(text)
  const repository = repositoryOf(text)
  if (!reply || !repository || typeof reply.readAt !== 'number' || !Array.isArray(reply.finished)) return null
  // The finished tasks pass the same check the board's tasks do, as the tasks of a snapshot.
  const finished = repositoryOf(
    JSON.stringify({ v: 1, type: 'snapshot', generation: 0, repositories: [{ ...repository, tasks: reply.finished }] })
  )
  return finished ? { repository, finished: finished.tasks, readAt: reply.readAt } : null
}

/** Reads the terminal route's answer; `null` for anything that is not one. */
export function parseLiveTerminal(text: string): LiveTerminalReply | null {
  const page = parseTerminalPage(text)
  const reading = record(text)?.reading
  return page && typeof reading === 'string' ? { ...page, reading } : null
}

/**
 * The picture as the board's components take it, its times in `timeZone`. The live page states everything the reading
 * left out in words of its own under the board, so the board does not also call itself unsure of its source.
 */
export function boardState(
  { repository, readAt }: Pick<LivePicture, 'repository' | 'readAt'>,
  tasks: readonly TaskView[],
  { live, timeZone }: { live: boolean; timeZone: string }
): MissionControlState {
  return {
    phase: 'open',
    generation: 1,
    lastUpdateAt: readAt,
    attempts: 0,
    repositories: {
      [repository.id]: {
        id: repository.id,
        remote: repository.remote,
        status: live ? repository.status : { live: false, connection: 'reconnecting', reason: null },
        coverage: { limits: repository.coverage.limits, complete: true },
        timeZone,
        tasks: Object.fromEntries(tasks.map((task) => [task.task, { ...task, timeZone }]))
      }
    }
  }
}
