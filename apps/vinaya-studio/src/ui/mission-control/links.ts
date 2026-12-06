import type { MissionControlLinks, TerminalFetch } from '@vinaya/mission-control'
import { parseTerminalPage, TERMINAL_ROUTE } from '@/lib/mission-control-protocol'

/** Reads a task's terminal from Studio's own endpoint. */
export function endpointFetch(repository: string, task: number): TerminalFetch {
  return async (after) => {
    const [owner = '', repo = ''] = repository.split('/')
    const query = new URLSearchParams({ owner, repo, task: String(task), after: String(after) })
    try {
      const response = await fetch(`${TERMINAL_ROUTE}?${query}`, { cache: 'no-store' })
      if (response.status === 404) return 'not-found'
      if (!response.ok) return 'failed'
      return parseTerminalPage(await response.text()) ?? 'failed'
    } catch {
      return 'failed'
    }
  }
}

/** Studio's task page address for an `owner/repo` repository; `null` for any other shape. */
export function taskPageHref(repository: string, task: number): string | null {
  const [owner, repo, extra] = repository.split('/')
  return owner && repo && !extra ? `/task/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${task}` : null
}

/** Where Studio's board links: its own task page, and its own terminal endpoint. One object, so the drawer keeps its reader. */
export const STUDIO_LINKS: MissionControlLinks = { taskHref: taskPageHref, readTerminal: endpointFetch }
