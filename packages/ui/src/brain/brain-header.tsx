'use client'

import type { ReactNode } from 'react'
import type { CMSTheme } from '@vinaya/cms'
import { Info } from 'lucide-react'
import {
  AppearanceRows,
  Badge,
  Button,
  ChromeFrame,
  LiveMark,
  type LiveMarkSignal,
  Switch,
  Text,
  ThemeButton,
  Frame,
  FrameSurface,
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuTrigger,
  NavigationMenuViewport,
  closeNavigationMenus,
  useAnyNavigationMenuOpen,
  VinayaBrainIcon
} from '../components'
import { NextLink } from '../lib/next-link'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass, WINDOW_SURFACE } from '../lib/texture'
import { cn } from '../lib/utils'
import type { Pulse } from '../mission-control'
import { BAR_SLIDE, useBarAway } from './bar-away'
import { BarLine } from './bar-line'
import { BrainAbout, type BrainAboutProps } from './brain-about'

/** Each screen's name on a phone, where the five share the bar with the logo, the look and About. */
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
  /** The themes the look offers; absent, there is no theme row. */
  themes?: CMSTheme[]
  /** Told when the look's motion switch moves; absent, there is no switch. */
  onPause?: (paused: boolean) => void
  /** The workflows About lists; by default the one every screen shows. */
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

/** Every panel opens from the same place, flush under the bar at its far right end, not under its own button. */
function toBarEnd(button: Element | null | undefined, side: 'start' | 'end') {
  const bar = button?.closest('[data-slot=chrome-frame]')?.getBoundingClientRect()
  return bar ? { x: side === 'start' ? bar.left : bar.right, y: bar.bottom, width: 0, height: 0 } : null
}

/** A panel of controls hanging from one end of the bar: a dialog to a screen reader, not a list of links. */
function BarPanel({ label, side = 'end', children }: { label: string; side?: 'start' | 'end'; children: ReactNode }) {
  return (
    <NavigationMenuContent
      role='dialog'
      aria-label={label}
      placement={`bottom-${side}`}
      getAnchorRect={(anchor) => toBarEnd(anchor, side)}
      // no room kept between it and the window's edge
      overflowPadding={0}
    >
      <Frame size='md' className='flex flex-col'>
        {children}
      </Frame>
    </NavigationMenuContent>
  )
}

/** Over the page while a panel hangs from the bar, clear so the page stays readable: a click on it closes the panel. */
function BarPanelsBackdrop() {
  const open = useAnyNavigationMenuOpen()
  return (
    <div
      aria-hidden='true'
      onClick={closeNavigationMenus}
      className={cn('fixed inset-x-0 top-14 bottom-0 z-40', open ? '' : 'pointer-events-none')}
    />
  )
}

/**
 * Vinaya Brain's top bar, from its props alone: its mark, its screens, the live hexagon, the look and About. The look
 * holds the theme, the surface, the colour scheme and the motion switch; About the repository, the workflow, what ran and
 * the way to the site. On a phone the screens keep their place in the bar, by shorter names, and the live hexagon sits on the
 * mark's corner; no menu hides them. A screen that is not there yet is dimmed there, with no room to say
 * "Soon".
 */
export function BrainHeader({
  homeHref,
  screens,
  pulse,
  pulseTitle = pulse.text,
  sticky = false,
  themes,
  onPause,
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
    <nav aria-label='Vinaya Brain screens' className='flex items-center gap-1.5 min-[390px]:gap-2.5 sm:gap-6'>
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
    <>
      <header
        data-bar={sticky ? (bar.away ? 'away' : 'shown') : undefined}
        onFocus={bar.show}
        className={sticky ? cn('sticky top-0 z-30 bg-background', BAR_SLIDE) : undefined}
      >
        <ChromeFrame
          variant='topbar'
          data-navigation-menu-zone=''
          className={cn(
            'gap-3 px-4 max-sm:gap-1.5 max-sm:px-2.5 sm:px-6',
            textureClass(CONTAINER_MATERIAL, CONTAINER_TONE)
          )}
        >
          <div className='flex shrink-0 items-center gap-2 max-sm:gap-0.5'>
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
            <NavigationMenu>
              <NavigationMenuTrigger
                aria-haspopup='dialog'
                render={<Button variant='ghost' size='icon-sm' />}
                className='w-8 text-muted-foreground max-sm:size-7'
                aria-label='About this Brain'
                data-header-control='about'
              >
                <Info aria-hidden />
              </NavigationMenuTrigger>
              <BarPanel label='About this Brain' side='start'>
                <FrameSurface
                  data-unlit=''
                  className={cn('w-84 max-w-[calc(var(--popover-available-width)-1rem)] rounded-xl', WINDOW_SURFACE)}
                >
                  <BrainAbout {...facts} />
                </FrameSurface>
              </BarPanel>
            </NavigationMenu>
          </div>
          <div className='absolute inset-y-0 left-1/2 hidden -translate-x-1/2 items-center md:flex'>{words}</div>
          <div className='flex min-w-0 flex-1 justify-center md:hidden'>{shortWords}</div>
          <div className='ml-auto flex items-center gap-3 max-sm:gap-0.5'>
            <div
              className='flex items-center justify-center gap-2 max-md:pointer-events-none max-md:absolute max-md:top-1.5 max-md:left-8 sm:max-md:left-11 md:min-w-6'
              role='status'
              title={pulseTitle}
              data-board-field='pulse'
              data-pulse={pulse.tone}
            >
              {/* a narrow bar has no room for it in its row: it sits on the Brain mark's corner, without its heartbeat line */}
              <span className='flex lg:hidden'>
                <LiveMark signal={SIGNAL[pulse.tone]} animated={animated} />
              </span>
              <span className='hidden lg:flex'>
                <LiveMark signal={SIGNAL[pulse.tone]} animated={animated} wide />
              </span>
              <Text
                as='span'
                size='sm'
                tone={pulse.tone === 'updating' ? 'warning' : pulse.tone === 'down' ? 'destructive' : 'muted'}
                aria-hidden
                className='hidden lg:inline'
              >
                {pulseWord(pulse)}
              </Text>
              <span className='sr-only' data-board-field='pulse-text'>
                {pulse.text}
              </span>
            </div>
            <NavigationMenu>
              <NavigationMenuTrigger
                aria-haspopup='dialog'
                render={<ThemeButton themes={themes} still={!animated} />}
                // the menu's own trigger is as wide as its words: these keep the buttons' sizes
                className='w-10 max-sm:w-8'
                aria-label='Theme and look'
                data-header-control='look'
              />
              <BarPanel label='Theme and look'>
                <FrameSurface data-unlit='' className={cn('flex flex-col gap-4 rounded-xl p-4', WINDOW_SURFACE)}>
                  <AppearanceRows themes={themes} plain sideBySide />
                  {onPause ? (
                    <div className='flex min-h-8 items-center justify-between gap-4'>
                      <Text as='span' size='sm' weight='semibold' tone='foreground'>
                        Motion
                      </Text>
                      <Switch
                        checked={animated}
                        onCheckedChange={(on) => onPause(!on)}
                        aria-label='Motion'
                        data-board-control='motion'
                      />
                    </div>
                  ) : null}
                </FrameSurface>
              </BarPanel>
            </NavigationMenu>
          </div>
        </ChromeFrame>
        {pulse.tone === 'updating' || pulse.tone === 'idle' ? <BarLine /> : null}
      </header>
      <BarPanelsBackdrop />
      <NavigationMenuViewport />
    </>
  )
}
