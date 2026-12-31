import type { BrainScreenName } from '@vinaya/ui'

/** Vinaya Brain's screens, in the order the header shows them; Brain opens on Mission Control. */
export const BRAIN_SCREENS: readonly { label: BrainScreenName; href: string }[] = [
  { label: 'Mission Control', href: '/mission-control' },
  { label: 'Statistics', href: '/statistics' },
  { label: 'Findings', href: '/findings' },
  { label: 'Proposals', href: '/proposals' },
  { label: 'Configuration', href: '/configuration' }
]

/** The page-address search parameter that keeps the repository filter's choice. */
export const REPOSITORY_PARAM = 'repository'

/** Where the demo's pages live: each screen's twin on the demo Log sits under it, as `/demo/mission-control`. */
const DEMO_PREFIX = '/demo'

/**
 * Whether `pathname` is on `href`'s screen: the screen's own subtree. A demo page counts as the screen it stands in
 * for, so `/demo/statistics` is on Statistics and `/demo/mission-control` on Mission Control.
 */
/** The screens with a twin on the demo Log. Findings, Proposals and Configuration have none. */
const DEMO_SCREENS: ReadonlySet<string> = new Set(['/mission-control', '/statistics'])

/** Where `href`'s tab leads from `pathname`: inside the demo, a screen with a demo twin stays in the demo. */
export function screenHref(pathname: string | null, href: string): string {
  const inDemo = pathname === DEMO_PREFIX || (pathname?.startsWith(`${DEMO_PREFIX}/`) ?? false)
  return inDemo && DEMO_SCREENS.has(href) ? `${DEMO_PREFIX}${href}` : href
}

export function isOnScreen(pathname: string | null, href: string): boolean {
  if (!pathname) return false
  const path = pathname.startsWith(`${DEMO_PREFIX}/`) ? pathname.slice(DEMO_PREFIX.length) : pathname
  return path === href || path.startsWith(`${href}/`)
}

/** The page-address search parameter that keeps the About's workflow choice; Vinaya strict is left out. */
export const WORKFLOW_PARAM = 'process'

/** `href` carrying the chosen repository and workflow, so the choice survives moving between screens. */
export function hrefWithRepository(href: string, repository: string | null, workflow = 'vinaya-strict'): string {
  const params = new URLSearchParams()
  if (repository) params.set(REPOSITORY_PARAM, repository)
  if (workflow !== 'vinaya-strict') params.set(WORKFLOW_PARAM, workflow)
  const query = params.toString()
  return query ? `${href}?${query}` : href
}
