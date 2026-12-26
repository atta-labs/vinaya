'use client'

import { Hexagon, Menu } from 'lucide-react'
import {
  Badge,
  Button,
  ChromeFrame,
  LiveMark,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Text,
  VinayaBrainIcon
} from '../components'
import { ColorSchemeToggle } from '../lib/color-scheme-toggle'
import { NextLink } from '../lib/next-link'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import type { Pulse } from '../mission-control'
import { BrainAbout, type BrainAboutProps } from './brain-about'

/** A screen of the Brain. One with no address is not there yet: it is named, marked "Soon" and is no link. */
export type BrainScreen = { label: string; href?: string; active: boolean }

export type BrainHeaderProps = Omit<BrainAboutProps, 'workflows'> & {
  /** Where the mark leads: the screen the Brain opens on. */
  homeHref: string
  /** The screens, in the order the bar shows them. */
  screens: readonly BrainScreen[]
  /** The workflows About lists; by default the one every screen shows. */
  workflows?: BrainAboutProps['workflows']
  /** How the reading stands: the hexagon's signal, and the words it is hovered and read out with. */
  pulse: Pulse
  /** Longer words for the hover title alone, such as an age that moves every second; by default, the pulse's words. */
  pulseTitle?: string
}

/** The word beside the hexagon: the pulse's own words, without the time they carry. */
function pulseWord(pulse: Pulse): string {
  const words = pulse.text.split(' · ')[0] ?? ''
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * Vinaya Brain's top bar, from its props alone: its mark, its screens, the live hexagon, About and the colour-scheme
 * switch. About holds the repository, the workflow, what ran, the surface, the motion switch and the way to the site.
 * Narrow, one menu button holds the screens and all of About.
 */
export function BrainHeader({ homeHref, screens, pulse, pulseTitle = pulse.text, ...about }: BrainHeaderProps) {
  const facts: BrainAboutProps = { ...about, workflows: about.workflows ?? [about.workflow] }
  const animated = about.paused !== true
  const navigation = (direction: 'row' | 'column') => (
    <nav
      aria-label='Vinaya Brain screens'
      className={cn('flex', direction === 'row' ? 'items-center gap-7' : 'flex-col items-start gap-4')}
    >
      {screens.map(({ label, href, active }) =>
        href ? (
          <NextLink
            key={label}
            href={href}
            variant='nav'
            active={active}
            aria-current={active ? 'page' : undefined}
            className='whitespace-nowrap py-1 text-sm'
          >
            {label}
          </NextLink>
        ) : (
          <span key={label} className='flex items-center gap-1.5 whitespace-nowrap' data-screen-soon={label}>
            <Text as='span' size='sm' tone='muted'>
              {label}
            </Text>
            <Badge variant='label' size='xs'>
              Soon
            </Badge>
          </span>
        )
      )}
    </nav>
  )
  return (
    <header>
      <ChromeFrame
        variant='topbar'
        className={cn('gap-3 px-4 sm:px-6', textureClass(CONTAINER_MATERIAL, CONTAINER_TONE))}
      >
        <NextLink
          href={homeHref}
          variant='unstyled'
          aria-label='Vinaya Brain'
          title='Vinaya Brain'
          className='flex shrink-0'
          data-header-field='logo'
        >
          <VinayaBrainIcon size='heading' still={about.paused} />
        </NextLink>
        <div className='absolute inset-y-0 left-1/2 hidden -translate-x-1/2 items-center lg:flex'>
          {navigation('row')}
        </div>
        <div className='ml-auto flex items-center gap-1 sm:gap-3'>
          <div
            className='flex min-w-6 items-center justify-center gap-2'
            role='status'
            title={pulseTitle}
            data-board-field='pulse'
            data-pulse={pulse.tone}
          >
            <LiveMark signal={pulse.tone === 'live' ? 'live' : 'quiet'} animated={animated} />
            <Text as='span' size='sm' tone='muted' aria-hidden className='hidden lg:inline'>
              {pulseWord(pulse)}
            </Text>
            <span className='sr-only' data-board-field='pulse-text'>
              {pulse.text}
            </span>
          </div>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant='ghost'
                size='sm'
                className='group hidden rounded-full text-muted-foreground aria-expanded:bg-muted aria-expanded:text-primary lg:inline-flex'
                data-header-control='about'
              >
                About
                <Hexagon aria-hidden className='size-2.5 group-aria-expanded:fill-ring group-aria-expanded:text-ring' />
              </Button>
            </PopoverTrigger>
            <PopoverContent align='end' sideOffset={12} aria-label='About Vinaya Brain' className='w-84 px-5 pt-6 pb-1'>
              <BrainAbout {...facts} />
            </PopoverContent>
          </Popover>
          <ColorSchemeToggle />
          <Sheet>
            <SheetTrigger asChild>
              <Button variant='outline' size='icon' className='lg:hidden' data-header-control='menu'>
                <Menu aria-hidden />
                <span className='sr-only'>Open the menu</span>
              </Button>
            </SheetTrigger>
            <SheetContent side='right' className='overflow-y-auto'>
              <SheetHeader>
                <SheetTitle className='sr-only'>Vinaya Brain menu</SheetTitle>
              </SheetHeader>
              <div className='flex flex-col gap-6 px-5 pb-6'>
                {navigation('column')}
                <BrainAbout {...facts} />
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </ChromeFrame>
    </header>
  )
}
