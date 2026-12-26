'use client'

import { STATISTICS_PROCESS_LABELS, STATISTICS_PROCESSES, type StatisticsProcess } from '@vinaya/statistics'
import { ArrowLeft, ChevronDown, Menu } from 'lucide-react'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Toggle,
  VinayaBrainIcon
} from '../components'
import { ColorSchemeToggle } from '../lib/color-scheme-toggle'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { DOT_CLASSES, type Pulse } from '../mission-control'

/** What the closed filter reads before any repository is known. */
export const NO_REPOSITORY_YET = 'No repository yet'

export type BrainScreen = { label: string; href: string; active: boolean }

export type BrainHeaderProps = {
  /** A quiet link out of the Brain, before its mark, for an app that is part of a larger site; absent, none shows. */
  back?: { href: string; label: string }
  /** Where the mark leads: the screen the Brain opens on. */
  homeHref: string
  /** The screens, in the order the tabs show them. */
  screens: readonly BrainScreen[]
  /** The repositories the scope menu lists, in its order, each with its number of tasks. */
  repositories: readonly { name: string; tasks: number }[]
  /** The repository every screen shows, `owner/repo`; `null` only while no repository is known yet. */
  chosen: string | null
  onChoose: (repository: string) => void
  /** The workflows the scope menu lists; by default every one there is. */
  workflows?: readonly StatisticsProcess[]
  /** The workflow every screen shows. */
  workflow: StatisticsProcess
  onChooseWorkflow: (workflow: StatisticsProcess) => void
  /** The live dot: its colour, and the words it is hovered and read out with. */
  pulse: Pulse
  /** Longer words for the hover title alone, such as an age that moves every second; by default, the pulse's words. */
  pulseTitle?: string
  /** Whether the board's motion is paused; absent, the header shows no pause switch. */
  paused?: boolean
  onPause?: (paused: boolean) => void
}

/**
 * Vinaya Brain's header, from its props alone: its mark, the scope menu, its screens, the pause switch, the live dot and
 * the colour-scheme switch. The scope menu picks one repository and one workflow; there is no "all" choice, because the
 * Brain never mixes either.
 */
export function BrainHeader({
  back,
  homeHref,
  screens,
  repositories,
  chosen,
  onChoose,
  workflows = STATISTICS_PROCESSES,
  workflow,
  onChooseWorkflow,
  pulse,
  pulseTitle = pulse.text,
  paused,
  onPause
}: BrainHeaderProps) {
  // Where there is one workflow to pick, a narrow header leaves its name to the menu, so the repository's can be read.
  const onlyWorkflow = workflows.length === 1 && 'max-sm:hidden'
  const repositoryFilter = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant='subtle' className='min-w-0 max-w-full shrink' data-header-control='repository-filter'>
          <span className='min-w-0 truncate' data-header-field='repository-filter'>
            {chosen ?? NO_REPOSITORY_YET}
          </span>
          <span aria-hidden className={cn('text-muted-foreground', onlyWorkflow)}>
            ·
          </span>
          <span className={cn('min-w-0 truncate', onlyWorkflow)} data-header-field='workflow-filter'>
            {STATISTICS_PROCESS_LABELS[workflow]}
          </span>
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label='Repository and workflow' className='min-w-80 p-2'>
        <DropdownMenuRadioGroup value={chosen ?? ''} onValueChange={onChoose}>
          <DropdownMenuLabel>Repository</DropdownMenuLabel>
          {repositories.map(({ name, tasks }) => (
            <DropdownMenuRadioItem key={name} value={name}>
              {name} ({tasks})
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={workflow}
          onValueChange={(value) => onChooseWorkflow(value as StatisticsProcess)}
        >
          <DropdownMenuLabel>Workflow</DropdownMenuLabel>
          {workflows.map((process) => (
            <DropdownMenuRadioItem key={process} value={process}>
              {STATISTICS_PROCESS_LABELS[process]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const navigation = (direction: 'row' | 'column') => (
    <nav
      aria-label='Vinaya Brain screens'
      className={cn('flex gap-1', direction === 'row' ? 'items-center' : 'flex-col items-stretch')}
    >
      {screens.map(({ label, href, active }) => (
        <NextLink key={label} href={href} variant='tab' active={active} aria-current={active ? 'page' : undefined}>
          {label}
        </NextLink>
      ))}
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
      {/* The way out reads as a step before the Brain, a line between them; narrow, its arrow stands alone. */}
      {back && (
        <NextLink
          href={back.href}
          variant='nav'
          aria-label={`Back to ${back.label}`}
          title={`Back to ${back.label}`}
          className='flex min-h-6 min-w-6 shrink-0 items-center gap-2 text-sm sm:border-r sm:border-border sm:pr-6'
          data-header-field='back'
        >
          <ArrowLeft aria-hidden className='size-4' />
          <span className='hidden sm:inline'>{back.label}</span>
        </NextLink>
      )}
      {/* Vinaya Brain's own mark, no words: it leads home, and its name is read out to assistive technology. */}
      <NextLink
        href={homeHref}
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
      <div className='hidden lg:flex'>{navigation('row')}</div>
      <div className='flex-1' />
      <div className='hidden lg:flex'>{pauseSwitch}</div>
      {/* The live dot alone: its words are its hover title and what assistive technology reads. */}
      <div
        className='flex items-center'
        role='status'
        title={pulseTitle}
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
            {navigation('column')}
            {pauseSwitch}
          </div>
        </SheetContent>
      </Sheet>
    </header>
  )
}
