'use client'

import { SlidersHorizontal } from 'lucide-react'
import {
  Badge,
  Button,
  ChromeFrame,
  Dialog,
  DialogContent,
  DialogTrigger,
  LiveMark,
  type LiveMarkSignal,
  Text,
  VinayaBrainIcon
} from '../components'
import { NextLink } from '../lib/next-link'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass, WINDOW_SURFACE } from '../lib/texture'
import { cn } from '../lib/utils'
import type { Pulse } from '../mission-control'
import { useBarAway } from './bar-away'
import { BrainAbout, type BrainAboutProps } from './brain-about'

/** Each screen's name on a phone, where the five share the bar with the logo and Settings. */
const SHORT_NAME = {
  'Mission Control': 'Control',
  Statistics: 'Stats',
  Findings: 'Findings',
  Proposals: 'Proposals',
  Configuration: 'Config'
}

export type BrainScreenName = keyof typeof SHORT_NAME

/** A screen of the Brain. One with no address is not there yet: it is named, marked "Soon" and is no link. */
export type BrainScreen = { label: BrainScreenName; href?: string; active: boolean }

export type BrainHeaderProps = Omit<BrainAboutProps, 'workflows'> & {
  /** Where the mark leads: the screen the Brain opens on. */
  homeHref: string
  /** The screens, in the order the bar shows them. */
  screens: readonly BrainScreen[]
  /** The workflows Settings lists; by default the one every screen shows. */
  workflows?: BrainAboutProps['workflows']
  /** How the reading stands: the hexagon's signal, and the words it is hovered and read out with. */
  pulse: Pulse
  /** Longer words for the hover title alone, such as an age that moves every second; by default, the pulse's words. */
  pulseTitle?: string
  /** The page's own bar, not one drawn in a picture: it goes as the page scrolls down and comes back at a scroll up. */
  sticky?: boolean
}

/** The hexagon's signal for each standing of the reading; one still being made out is a plain outline. */
const SIGNAL: Record<Pulse['tone'], LiveMarkSignal> = {
  live: 'live',
  updating: 'updating',
  quiet: 'quiet',
  working: 'unknown',
  idle: 'unknown',
  down: 'down'
}

/** The word beside the hexagon: the pulse's own words, without the time they carry. */
function pulseWord(pulse: Pulse): string {
  const words = pulse.text.split(' · ')[0] ?? ''
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * Vinaya Brain's top bar, from its props alone: its mark, its screens, the live hexagon and Settings. Settings holds the
 * theme, the surface, the colour scheme and the motion switch, the repository, the workflow and what ran, and the way
 * to the site. On a phone the screens keep their place in the bar, by shorter names, and Settings is a mark alone with the hexagon on its corner; no
 * menu hides them. A screen that is not there yet is dimmed there, with no room to say "Soon".
 */
export function BrainHeader({
  homeHref,
  screens,
  pulse,
  pulseTitle = pulse.text,
  sticky = false,
  ...about
}: BrainHeaderProps) {
  const bar = useBarAway(sticky)
  const facts: BrainAboutProps = { ...about, workflows: about.workflows ?? [about.workflow] }
  const animated = about.paused !== true
  // the screens by their names from `md`, and by their short names under it
  const words = (
    <nav aria-label='Vinaya Brain screens' className='flex items-center gap-7'>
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
  const shortWords = (
    <nav aria-label='Vinaya Brain screens' className='flex items-center gap-2 min-[390px]:gap-2.5 sm:gap-6'>
      {screens.map(({ label, href, active }) =>
        href ? (
          <NextLink
            key={label}
            href={href}
            variant='nav'
            active={active}
            aria-label={label}
            aria-current={active ? 'page' : undefined}
            className='flex min-h-11 items-center whitespace-nowrap text-xs sm:text-sm'
          >
            {SHORT_NAME[label]}
          </NextLink>
        ) : (
          <Text
            key={label}
            as='span'
            size='xs'
            tone='muted'
            className='whitespace-nowrap opacity-60 sm:text-sm'
            title='Soon'
          >
            {SHORT_NAME[label]}
            <span className='sr-only'>, soon</span>
          </Text>
        )
      )}
    </nav>
  )
  return (
    <header
      data-bar={sticky ? (bar.away ? 'away' : 'shown') : undefined}
      onFocus={bar.show}
      // it moves by its place, as what sticks under it does, so no gap opens between the two on the way
      className={
        sticky
          ? 'sticky top-[calc(var(--brain-bar,56px)-56px)] z-30 bg-background transition-[top] duration-200 ease-out motion-reduce:transition-none'
          : undefined
      }
    >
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
        <div className='absolute inset-y-0 left-1/2 hidden -translate-x-1/2 items-center md:flex'>{words}</div>
        <div className='flex min-w-0 flex-1 justify-center md:hidden'>{shortWords}</div>
        <div className='relative ml-auto flex items-center gap-3'>
          <div
            className='flex items-center justify-center gap-2 max-md:pointer-events-none max-md:absolute max-md:-top-1.5 max-md:-right-1.5 max-md:z-10 md:min-w-6'
            role='status'
            title={pulseTitle}
            data-board-field='pulse'
            data-pulse={pulse.tone}
          >
            {/* on the corner of a narrow Settings there is room for one hexagon only */}
            <span className='flex lg:hidden'>
              <LiveMark signal={SIGNAL[pulse.tone]} animated={animated} />
            </span>
            <span className='hidden lg:flex'>
              <LiveMark signal={SIGNAL[pulse.tone]} animated={animated} wide />
            </span>
            <Text as='span' size='sm' tone='muted' aria-hidden className='hidden lg:inline'>
              {pulseWord(pulse)}
            </Text>
            <span className='sr-only' data-board-field='pulse-text'>
              {pulse.text}
            </span>
          </div>
          <Dialog>
            <DialogTrigger asChild>
              <Button variant='outline' size='sm' className='hidden lg:inline-flex' data-header-control='settings'>
                <SlidersHorizontal aria-hidden />
                Settings
              </Button>
            </DialogTrigger>
            <DialogTrigger asChild>
              <Button variant='outline' size='icon' className='lg:hidden' data-header-control='settings-narrow'>
                <SlidersHorizontal aria-hidden />
                <span className='sr-only'>Settings</span>
              </Button>
            </DialogTrigger>
            <DialogContent
              data-unlit=''
              aria-label='Vinaya Brain settings'
              className={cn('max-w-212 p-0', WINDOW_SURFACE)}
            >
              <BrainAbout {...facts} />
            </DialogContent>
          </Dialog>
        </div>
      </ChromeFrame>
    </header>
  )
}
