import type { BrainScreen } from '@vinaya/ui'

/* The live Brain's screens, in the Brain's own order. Mission Control is live; the others say why they are not here. */

const ROOT = '/live'

/** The screens with nothing to show yet. A screen with no `line` is not built anywhere, and says so by default. */
export const LIVE_PLACEHOLDERS: readonly { screen: string; label: string; line?: string }[] = [
  {
    screen: 'statistics',
    label: 'Statistics',
    line: 'Statistics is not on this page yet. It is in Vinaya Brain on your own machine.'
  },
  { screen: 'findings', label: 'Findings' },
  { screen: 'proposals', label: 'Proposals' }
]

/** The header's tabs from `pathname`. A task's page is on Mission Control's screen. */
export function liveScreens(pathname: string | null): BrainScreen[] {
  return [
    {
      label: 'Mission Control',
      href: ROOT,
      active: pathname === ROOT || (pathname?.startsWith(`${ROOT}/task/`) ?? false)
    },
    ...LIVE_PLACEHOLDERS.map(({ screen, label }) => ({
      label,
      href: `${ROOT}/${screen}`,
      active: pathname === `${ROOT}/${screen}`
    }))
  ]
}
