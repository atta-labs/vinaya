/** Vinaya Brain's screens, in the order the header shows them. Mission Control is the landing screen, at `/`. */
export const STUDIO_SCREENS = [
  { label: 'Mission Control', href: '/' },
  { label: 'Statistics', href: '/statistics' },
  { label: 'Findings', href: '/findings' },
  { label: 'Proposals', href: '/proposals' }
] as const

/** The page-address search parameter that keeps the repository filter's choice. */
export const REPOSITORY_PARAM = 'repository'

/** Whether `pathname` is on `href`'s screen: the landing screen matches only `/`, the others their own subtree. */
export function isOnScreen(pathname: string | null, href: string): boolean {
  if (!pathname) return false
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`)
}

/** The page-address search parameter that keeps the scope menu's workflow; Vinaya strict is left out. */
export const WORKFLOW_PARAM = 'process'

/** `href` carrying the chosen repository and workflow, so the choice survives moving between screens. */
export function hrefWithRepository(href: string, repository: string | null, workflow = 'vinaya-strict'): string {
  const params = new URLSearchParams()
  if (repository) params.set(REPOSITORY_PARAM, repository)
  if (workflow !== 'vinaya-strict') params.set(WORKFLOW_PARAM, workflow)
  const query = params.toString()
  return query ? `${href}?${query}` : href
}
