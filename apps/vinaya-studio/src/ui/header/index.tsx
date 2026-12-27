'use client'

import type { CMSTheme } from '@vinaya/cms'
import { STATISTICS_PROCESS_PARAM, STATISTICS_PROCESSES, type StatisticsProcess } from '@vinaya/statistics'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { BrainHeader, latestRan, updateTimeText, VINAYA_SITE_URL } from '@vinaya/ui'
import type { MissionControlState } from '@/lib/mission-control/connection'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
import { useMotion } from '@/ui/mission-control/motion'
import { boardStatus, pulseOf, repositoryName } from '@/ui/mission-control/live-list'
import { compareRepositories } from '@/lib/scope'
import { useChosenRepository, useChosenWorkflow } from './chosen-repository'
import { hrefWithRepository, isOnScreen, REPOSITORY_PARAM, STUDIO_SCREENS, screenHref } from './screens'

export type StudioHeaderViewProps = {
  state: MissionControlState
  pathname: string | null
  /** The repository every screen shows, `owner/repo`; `null` only while no repository is known yet. */
  chosen: string | null
  onChoose: (repository: string) => void
  /** The workflow every screen shows. */
  workflow: StatisticsProcess
  onChooseWorkflow: (workflow: StatisticsProcess) => void
  /** Whether the board's motion is paused; absent, Settings shows no motion switch. */
  paused?: boolean
  onPause?: (paused: boolean) => void
  /** The themes Settings offers; absent, it has no theme row. */
  themes?: CMSTheme[]
}

/** The shared Brain header, given Studio's four screens at their addresses and the repositories of its live picture. */
export function StudioHeaderView({ state, pathname, chosen, workflow, ...header }: StudioHeaderViewProps) {
  const tasks = Object.values(state.repositories)
    .filter((repository) => repositoryName(repository) === chosen)
    .flatMap((repository) => Object.values(repository.tasks))
  return (
    <BrainHeader
      {...header}
      homeHref={hrefWithRepository('/', chosen, workflow)}
      screens={STUDIO_SCREENS.map(({ label, href, soon }) => ({
        label,
        href: soon ? undefined : hrefWithRepository(screenHref(pathname, href), chosen, workflow),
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

/** Vinaya Brain's header on the shared live connection; the repository choice lives in the page address. */
export function StudioHeader({ themes }: { themes?: CMSTheme[] }) {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { state } = useSharedMissionControl()
  const motion = useMotion()
  const chosen = useChosenRepository()
  const workflow = useChosenWorkflow()

  const choose = (param: string, value: string) => {
    const next = new URLSearchParams(searchParams?.toString() ?? '')
    next.set(param, value)
    const query = next.toString()
    router.replace(`${pathname ?? '/'}${query ? `?${query}` : ''}`)
  }

  return (
    <StudioHeaderView
      themes={themes}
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
