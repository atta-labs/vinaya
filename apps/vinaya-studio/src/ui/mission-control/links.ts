'use client'

import type { MissionControlLinks, TerminalFetch } from '@vinaya/mission-control'
import { usePathname } from 'next/navigation'
import { useMemo } from 'react'
import { parseTerminalPage } from '@/lib/mission-control/protocol'
import { LIVE_ROUTES, routesFor, type StudioRoutes } from '@/lib/studio-routes'

/** Reads a task's terminal from Studio's own endpoint: the real one, or the demo's over the demo Log. */
export function endpointFetch(repository: string, task: number, routes: StudioRoutes = LIVE_ROUTES): TerminalFetch {
  return async (after) => {
    const [owner = '', repo = ''] = repository.split('/')
    const query = new URLSearchParams({ owner, repo, task: String(task), after: String(after) })
    try {
      const response = await fetch(`${routes.terminal}?${query}`, { cache: 'no-store' })
      if (response.status === 404) return 'not-found'
      if (!response.ok) return 'failed'
      return parseTerminalPage(await response.text()) ?? 'failed'
    } catch {
      return 'failed'
    }
  }
}

/** Studio's task page address for an `owner/repo` repository, under the demo's pages on a demo page; `null` for any other shape. */
export function taskPageHref(repository: string, task: number, routes: StudioRoutes = LIVE_ROUTES): string | null {
  const [owner, repo, extra] = repository.split('/')
  return owner && repo && !extra
    ? `${routes.pages}/mission-control/task/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${task}`
    : null
}

/** Where Studio's board links: its own task page, and its own terminal endpoint. One object, so the drawer keeps its reader. */
export function studioLinks(routes: StudioRoutes): MissionControlLinks {
  return {
    taskHref: (repository, task) => taskPageHref(repository, task, routes),
    readTerminal: (repository, task) => endpointFetch(repository, task, routes)
  }
}

/** The routes the current page reads: the demo's under `/demo`, the real ones everywhere else. */
export function useStudioRoutes(): StudioRoutes {
  return routesFor(usePathname())
}

/** The board's links for the current page. */
export function useStudioLinks(): MissionControlLinks {
  const routes = useStudioRoutes()
  return useMemo(() => studioLinks(routes), [routes])
}
