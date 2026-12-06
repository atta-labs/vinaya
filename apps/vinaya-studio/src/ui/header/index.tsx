'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  Button,
  ColorSchemeToggle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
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
import type { MissionControlState } from '@/lib/mission-control-connection'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
import { useMotion } from '@/ui/mission-control/motion'
import { boardStatus, DOT_CLASSES, pulseOf, repositoryName } from '@/ui/mission-control/live-list'
import { hrefWithRepository, isOnScreen, REPOSITORY_PARAM, STUDIO_SCREENS } from './screens'

export const ALL_REPOSITORIES = 'All repositories'
/** The radio value of the "All repositories" item; a repository's own value is its `owner/repo`, which never holds `*`. */
const ALL_VALUE = '*'

export type StudioHeaderViewProps = {
  state: MissionControlState
  pathname: string | null
  /** The chosen repository's `owner/repo`, `null` for all of them. */
  chosen: string | null
  onChoose: (repository: string | null) => void
  /** Whether the board's motion is paused; absent, the header shows no pause switch. */
  paused?: boolean
  onPause?: (paused: boolean) => void
}

/** The header's markup: its mark, the repository filter, its four screens, the live dot and the colour-scheme switch. */
export function StudioHeaderView({ state, pathname, chosen, onChoose, paused, onPause }: StudioHeaderViewProps) {
  const repositories = Object.values(state.repositories)
  const pulse = pulseOf(state, boardStatus(state))
  const repositoryFilter = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant='subtle' className='min-w-0' data-header-control='repository-filter'>
          <span className='truncate' data-header-field='repository-filter'>
            {chosen ?? ALL_REPOSITORIES}
          </span>
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label='Repository'>
        <DropdownMenuRadioGroup
          value={chosen ?? ALL_VALUE}
          onValueChange={(value) => onChoose(value === ALL_VALUE ? null : value)}
        >
          <DropdownMenuRadioItem value={ALL_VALUE}>{ALL_REPOSITORIES}</DropdownMenuRadioItem>
          {repositories.map((repo) => (
            <DropdownMenuRadioItem key={repo.id} value={repositoryName(repo)}>
              {repositoryName(repo)} ({Object.keys(repo.tasks).length})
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
            href={hrefWithRepository(screen.href, chosen)}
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
        href={hrefWithRepository('/', chosen)}
        variant='unstyled'
        aria-label='Vinaya Brain'
        title='Vinaya Brain'
        className='flex shrink-0'
        data-header-field='logo'
      >
        <VinayaBrainIcon size='heading' still={paused} />
      </NextLink>
      {/* One row at every width: the repository filter, the screens (in the menu when narrow), the pause switch, the
          live dot and the colour-scheme switch. */}
      <div className='flex min-w-0 items-center'>{repositoryFilter}</div>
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
  const chosen = searchParams?.get(REPOSITORY_PARAM) || null

  const onChoose = (repository: string | null) => {
    const next = new URLSearchParams(searchParams?.toString() ?? '')
    if (repository === null) next.delete(REPOSITORY_PARAM)
    else next.set(REPOSITORY_PARAM, repository)
    const query = next.toString()
    router.replace(`${pathname ?? '/'}${query ? `?${query}` : ''}`)
  }

  return (
    <StudioHeaderView
      state={state}
      pathname={pathname}
      chosen={chosen}
      onChoose={onChoose}
      paused={motion.paused}
      onPause={motion.setPaused}
    />
  )
}
