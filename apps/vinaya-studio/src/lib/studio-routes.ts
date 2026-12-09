import { TERMINAL_ROUTE } from '@vinaya/mission-control'
import { STATISTICS_ROUTE } from '@vinaya/statistics'

/**
 * Where a Studio page reads from. A real page reads the launch's repositories; a demo page (under `/demo`) reads the
 * demo Log the server writes at launch, through the same live socket, terminal and Statistics code, at routes of its
 * own. The only thing a demo page does differently is which routes it asks.
 */
export type StudioRoutes = {
  demo: boolean
  /** The application WebSocket route. */
  live: string
  /** One task's terminal lines, paged. */
  terminal: string
  /** The Statistics picture and one answer opened. */
  statistics: string
  /** Where pages live: `''` for real pages, `/demo` for the demo's. */
  pages: string
}

/** The pages every demo page sits under. */
export const DEMO_PAGES = '/demo'

/** The real pages' routes. */
export const LIVE_ROUTES: StudioRoutes = {
  demo: false,
  live: '/api/mission-control/live',
  terminal: TERMINAL_ROUTE,
  statistics: STATISTICS_ROUTE,
  pages: ''
}

/** The demo pages' routes: the same handlers as the real ones, over the demo Log. */
export const DEMO_ROUTES: StudioRoutes = {
  demo: true,
  live: '/api/demo/mission-control/live',
  terminal: '/api/demo/mission-control/terminal',
  statistics: '/api/demo/statistics',
  pages: DEMO_PAGES
}

/** The routes a page at `pathname` reads. */
export function routesFor(pathname: string | null | undefined): StudioRoutes {
  const path = pathname ?? ''
  return path === DEMO_PAGES || path.startsWith(`${DEMO_PAGES}/`) ? DEMO_ROUTES : LIVE_ROUTES
}
