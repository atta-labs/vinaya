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

/** `href` carrying the chosen repository, so the choice survives moving between screens. */
export function hrefWithRepository(href: string, repository: string | null): string {
  return repository ? `${href}?${REPOSITORY_PARAM}=${encodeURIComponent(repository)}` : href
}
