'use client'

import {
  STATISTICS_PROCESS_LABELS,
  STATISTICS_PROCESS_PARAM,
  STATISTICS_PROCESSES,
  type StatisticsProcess
} from '@vinaya/statistics'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  Button,
  ColorSchemeToggle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  cn,
  NextLink,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Toggle,
  VinayaBrainIcon
} from '@vinaya/ui'
import { ChevronDown, Menu } from 'lucide-react'
import type { MissionControlState } from '@/lib/mission-control/connection'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
import { useMotion } from '@/ui/mission-control/motion'
import { boardStatus, DOT_CLASSES, pulseOf, repositoryName } from '@/ui/mission-control/live-list'
import { compareRepositories } from '@/lib/scope'
import { useChosenRepository, useChosenWorkflow } from './chosen-repository'
import { hrefWithRepository, isOnScreen, REPOSITORY_PARAM, STUDIO_SCREENS, screenHref } from './screens'

/** What the closed filter reads before Studio has named any repository. */
export const NO_REPOSITORY_YET = 'No repository yet'

export type StudioHeaderViewProps = {
  state: MissionControlState
  pathname: string | null
  /** The repository every screen shows, `owner/repo`; `null` only while no repository is known yet. */
  chosen: string | null
  onChoose: (repository: string) => void
  /** The workflow every screen shows. */
  workflow: StatisticsProcess
  onChooseWorkflow: (workflow: StatisticsProcess) => void
  /** Whether the board's motion is paused; absent, the header shows no pause switch. */
  paused?: boolean
  onPause?: (paused: boolean) => void
}

/**
 * The header's markup: its mark, the scope menu, its four screens, the live dot and the colour-scheme switch. The scope
 * menu picks one repository and one workflow; there is no "all" choice, because Studio never mixes either.
 */
export function StudioHeaderView({
  state,
  pathname,
  chosen,
  onChoose,
  workflow,
  onChooseWorkflow,
  paused,
  onPause
}: StudioHeaderViewProps) {
  const repositories = Object.values(state.repositories).sort((a, b) =>
    compareRepositories(repositoryName(a), repositoryName(b))
  )
  const pulse = pulseOf(state, boardStatus(state))
  const repositoryFilter = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant='subtle' className='min-w-0 max-w-full shrink' data-header-control='repository-filter'>
          <span className='min-w-0 truncate' data-header-field='repository-filter'>
            {chosen ?? NO_REPOSITORY_YET}
          </span>
          <span aria-hidden className='text-muted-foreground'>
            ·
          </span>
          <span className='min-w-0 truncate' data-header-field='workflow-filter'>
            {STATISTICS_PROCESS_LABELS[workflow]}
          </span>
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label='Repository and workflow' className='min-w-80 p-2'>
        <DropdownMenuRadioGroup value={chosen ?? ''} onValueChange={onChoose}>
          <DropdownMenuLabel>Repository</DropdownMenuLabel>
          {repositories.map((repo) => (
            <DropdownMenuRadioItem key={repo.id} value={repositoryName(repo)}>
              {repositoryName(repo)} ({Object.keys(repo.tasks).length})
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={workflow}
          onValueChange={(value) => onChooseWorkflow(value as StatisticsProcess)}
        >
          <DropdownMenuLabel>Workflow</DropdownMenuLabel>
          {STATISTICS_PROCESSES.map((process) => (
            <DropdownMenuRadioItem key={process} value={process}>
              {STATISTICS_PROCESS_LABELS[process]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const screens = (direction: 'row' | 'column') => (
    <nav
      aria-label='Vinaya Brain screens'
      className={cn('flex gap-1', direction === 'row' ? 'items-center' : 'flex-col items-stretch')}
    >
      {STUDIO_SCREENS.map((screen) => {
        const active = isOnScreen(pathname, screen.href)
        return (
          <NextLink
            key={screen.href}
            href={hrefWithRepository(screenHref(pathname, screen.href), chosen, workflow)}
            variant='tab'
            active={active}
            aria-current={active ? 'page' : undefined}
          >
            {screen.label}
          </NextLink>
        )
      })}
    </nav>
  )
  const pauseSwitch =
    paused === undefined ? null : (
      <Toggle size='sm' variant='outline' pressed={paused} onPressedChange={onPause} data-board-control='pause-motion'>
        {paused ? 'Resume motion' : 'Pause motion'}
      </Toggle>
    )
  return (
    <header className='flex items-center gap-x-4 border-b border-border [background:var(--header-background)] px-4 py-3 font-mono sm:gap-x-6 sm:px-6 sm:py-3.5'>
      {/* Vinaya Brain's own mark, no words: it leads home, and its name is read out to assistive technology. */}
      <NextLink
        href={hrefWithRepository('/', chosen, workflow)}
        variant='unstyled'
        aria-label='Vinaya Brain'
        title='Vinaya Brain'
        className='flex shrink-0'
        data-header-field='logo'
      >
        <VinayaBrainIcon size='heading' still={paused} />
      </NextLink>
      {/* One row at every width: the repository filter, the screens (in the menu when narrow), the pause switch, the
          live dot and the colour-scheme switch. The filter is the one part that gives way: on a narrow screen its words
          are cut short, so it never runs under the dot or the switch. */}
      <div className='flex min-w-0 shrink items-center'>{repositoryFilter}</div>
      <div className='hidden lg:flex'>{screens('row')}</div>
      <div className='flex-1' />
      <div className='hidden lg:flex'>{pauseSwitch}</div>
      {/* The live dot alone: its words are its hover title and what assistive technology reads. */}
      <div
        className='flex items-center'
        role='status'
        title={pulse.text}
        data-board-field='pulse'
        data-pulse={pulse.tone}
      >
        <span aria-hidden className={`size-2 rounded-full ${DOT_CLASSES[pulse.tone]}`} data-board-dot={pulse.tone} />
        <span className='sr-only' data-board-field='pulse-text'>
          {pulse.text}
        </span>
      </div>
      <ColorSchemeToggle />
      {/* Narrow: one menu holds the screens and the pause switch. */}
      <Sheet>
        <SheetTrigger asChild>
          <Button variant='ghost' size='icon' className='lg:hidden' data-header-control='menu'>
            <Menu aria-hidden />
            <span className='sr-only'>Open the menu</span>
          </Button>
        </SheetTrigger>
        <SheetContent side='right'>
          <SheetHeader>
            <SheetTitle>Vinaya Brain</SheetTitle>
          </SheetHeader>
          <div className='flex flex-col items-start gap-6 px-4 font-mono'>
            {screens('column')}
            {pauseSwitch}
          </div>
        </SheetContent>
      </Sheet>
    </header>
  )
}

/** Vinaya Brain's header on the shared live connection; the repository choice lives in the page address. */
export function StudioHeader() {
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
