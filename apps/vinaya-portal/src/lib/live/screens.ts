import type { BrainScreen } from '@vinaya/ui'

/* The live Brain's screens, in the Brain's own order: only the ones this page shows. */

const ROOT = '/live'
const STATISTICS = `${ROOT}/statistics`

/** The header's tabs from `pathname`. A task's page is on Mission Control's screen, an opened answer on Statistics'. */
export function liveScreens(pathname: string | null): BrainScreen[] {
  const under = (path: string) => pathname?.startsWith(`${path}/`) ?? false
  return [
    { label: 'Mission Control', href: ROOT, active: pathname === ROOT || under(`${ROOT}/task`) },
    { label: 'Statistics', href: STATISTICS, active: pathname === STATISTICS || under(STATISTICS) }
  ]
}
