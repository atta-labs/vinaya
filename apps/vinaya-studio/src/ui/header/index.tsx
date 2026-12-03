'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  ColorSchemeToggle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  NextLink,
  Text
} from '@vinaya/ui'
import { ChevronDown } from 'lucide-react'
import type { MissionControlState } from '@/lib/mission-control-connection'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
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
}

/** The header's markup: its name, its four screens, the repository filter, the live dot and the colour-scheme switch. */
export function StudioHeaderView({ state, pathname, chosen, onChoose }: StudioHeaderViewProps) {
  const repositories = Object.values(state.repositories)
  const pulse = pulseOf(state, boardStatus(state))
  return (
    <header className='border-b border-border bg-[var(--header-background)]'>
      <div className='mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-8 gap-y-2 px-6 py-3'>
        <Text as='span' family='mono' weight='semibold'>
          VINAYA BRAIN
        </Text>
        <nav aria-label='Vinaya Brain screens' className='flex flex-1 items-center gap-6'>
          {STUDIO_SCREENS.map((screen) => {
            const active = isOnScreen(pathname, screen.href)
            return (
              <NextLink
                key={screen.href}
                href={hrefWithRepository(screen.href, chosen)}
                variant='nav'
                active={active}
                aria-current={active ? 'page' : undefined}
                className='text-sm'
              >
                {screen.label}
              </NextLink>
            )
          })}
        </nav>
        <DropdownMenu>
          <DropdownMenuTrigger
            className='inline-flex items-center gap-2 rounded-md border border-border px-3 py-1 text-sm'
            data-header-control='repository-filter'
          >
            <span data-header-field='repository-filter'>{chosen ?? ALL_REPOSITORIES}</span>
            <ChevronDown aria-hidden className='size-4' />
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
        <div className='flex items-center gap-2' role='status' data-board-field='pulse' data-pulse={pulse.tone}>
          <span aria-hidden className={`size-2 rounded-full ${DOT_CLASSES[pulse.tone]}`} data-board-dot={pulse.tone} />
          <Text as='span' size='sm' family='mono' data-board-field='pulse-text'>
            {pulse.text}
          </Text>
        </div>
        <ColorSchemeToggle />
      </div>
    </header>
  )
}

/** Vinaya Brain's header on the shared live connection; the repository choice lives in the page address. */
export function StudioHeader() {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { state } = useSharedMissionControl()
  const chosen = searchParams?.get(REPOSITORY_PARAM) || null

  const onChoose = (repository: string | null) => {
    const next = new URLSearchParams(searchParams?.toString() ?? '')
    if (repository === null) next.delete(REPOSITORY_PARAM)
    else next.set(REPOSITORY_PARAM, repository)
    const query = next.toString()
    router.replace(`${pathname ?? '/'}${query ? `?${query}` : ''}`)
  }

  return <StudioHeaderView state={state} pathname={pathname} chosen={chosen} onChoose={onChoose} />
}
