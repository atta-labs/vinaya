'use client'

import type { CMSTheme } from '@vinaya/cms'
import { STATISTICS_PROCESS_PARAM, STATISTICS_PROCESSES, type StatisticsProcess } from '@vinaya/statistics'
import { Globe, Monitor } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useSyncExternalStore } from 'react'
import { type BrainAboutProps, BrainHeader, latestRan, updateTimeText, VINAYA_SITE_URL } from '@vinaya/ui'
import type { MissionControlState } from '@/lib/mission-control/connection'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
import { useMotion } from '@/ui/mission-control/motion'
import { boardStatus, pulseOf, repositoryName } from '@/ui/mission-control/live-list'
import { compareRepositories } from '@/lib/scope'
import { useChosenRepository, useChosenWorkflow } from './chosen-repository'
import { hrefWithRepository, isOnScreen, REPOSITORY_PARAM, BRAIN_SCREENS, screenHref } from './screens'

export type BrainAppHeaderViewProps = {
  state: MissionControlState
  pathname: string | null
  /** The repository every screen shows, `owner/repo`; `null` only while no repository is known yet. */
  chosen: string | null
  onChoose: (repository: string) => void
  /** The workflow every screen shows. */
  workflow: StatisticsProcess
  onChooseWorkflow: (workflow: StatisticsProcess) => void
  /** Whether the board's motion is paused; absent, the look shows no motion switch. */
  paused?: boolean
  onPause?: (paused: boolean) => void
  /** The themes Theme and look offers; absent, it has no theme row. */
  themes?: CMSTheme[]
  /** Where this Brain is served from, for About. */
  servedFrom?: BrainAboutProps['servedFrom']
}

/** The shared Brain header, given the Brain's screens at their addresses and the repositories of its live picture. */
export function BrainAppHeaderView({ state, pathname, chosen, workflow, ...header }: BrainAppHeaderViewProps) {
  const tasks = Object.values(state.repositories)
    .filter((repository) => repositoryName(repository) === chosen)
    .flatMap((repository) => Object.values(repository.tasks))
  return (
    <BrainHeader
      sticky
      {...header}
      homeHref={hrefWithRepository('/', chosen, workflow)}
      screens={BRAIN_SCREENS.map(({ label, href }) => ({
        label,
        href: hrefWithRepository(screenHref(pathname, href), chosen, workflow),
        active: isOnScreen(pathname, href)
      }))}
      workflows={STATISTICS_PROCESSES}
      website={VINAYA_SITE_URL}
      ran={latestRan(tasks, workflow)}
      lastUpdate={updateTimeText(state.lastUpdateAt, tasks[0]?.timeZone)}
      repositories={Object.values(state.repositories)
        .map((repository) => ({ name: repositoryName(repository), tasks: Object.keys(repository.tasks).length }))
        .sort((a, b) => compareRepositories(a.name, b.name))}
      chosen={chosen}
      workflow={workflow}
      pulse={pulseOf(state, boardStatus(state))}
    />
  )
}

/** The names a Brain on the reader's own computer is reached by. */
const OWN_COMPUTER = ['localhost', '127.0.0.1', '[::1]']
const ON_THIS_COMPUTER = 'On this computer'

/** Where the page was served from, known only in the browser: the server's first drawing says nothing. */
function useServedFrom(): BrainAboutProps['servedFrom'] {
  // the snapshot is the words alone, which compare equal from one drawing to the next
  const words = useSyncExternalStore(
    () => () => {},
    () => (OWN_COMPUTER.includes(window.location.hostname) ? ON_THIS_COMPUTER : window.location.host),
    () => undefined
  )
  return words === undefined ? undefined : { words, Mark: words === ON_THIS_COMPUTER ? Monitor : Globe }
}

/** Vinaya Brain's header on the shared live connection; the repository choice lives in the page address. */
export function BrainAppHeader({ themes }: { themes?: CMSTheme[] }) {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { state } = useSharedMissionControl()
  const motion = useMotion()
  const chosen = useChosenRepository()
  const workflow = useChosenWorkflow()
  const servedFrom = useServedFrom()

  const choose = (param: string, value: string) => {
    const next = new URLSearchParams(searchParams?.toString() ?? '')
    next.set(param, value)
    const query = next.toString()
    router.replace(`${pathname ?? '/'}${query ? `?${query}` : ''}`)
  }

  return (
    <BrainAppHeaderView
      themes={themes}
      servedFrom={servedFrom}
      state={state}
      pathname={pathname}
      chosen={chosen}
      onChoose={(repository) => choose(REPOSITORY_PARAM, repository)}
      workflow={workflow}
      onChooseWorkflow={(value) => choose(STATISTICS_PROCESS_PARAM, value)}
      paused={motion.paused}
      onPause={motion.setPaused}
    />
  )
}
