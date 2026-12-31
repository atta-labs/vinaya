import type { BrainScreen } from '@vinaya/ui'

/* The live Brain's screens, in the Brain's own order. One with no address is not there yet. */

const ROOT = '/live'
const STATISTICS = `${ROOT}/statistics`
const FINDINGS = `${ROOT}/findings`
const CONFIGURATION = `${ROOT}/configuration`

/** The top bar's screens from `pathname`. A task's page is on Mission Control's screen, an opened answer on Statistics'. */
export function liveScreens(pathname: string | null): BrainScreen[] {
  const under = (path: string) => pathname?.startsWith(`${path}/`) ?? false
  return [
    { label: 'Mission Control', href: ROOT, active: pathname === ROOT || under(`${ROOT}/task`) },
    { label: 'Statistics', href: STATISTICS, active: pathname === STATISTICS || under(STATISTICS) },
    { label: 'Findings', href: FINDINGS, active: pathname === FINDINGS },
    { label: 'Proposals', active: false },
    { label: 'Configuration', href: CONFIGURATION, active: pathname === CONFIGURATION }
  ]
}
