'use client'

import type { CMSTheme } from '@vinaya/cms'
import { ChromeFrame, NextLink, Separator, Text, ThemeSwitch } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { DESIGN_SYSTEM_HREF, DESIGN_SYSTEM_PAGES, type DesignSystemPage } from '../../_data/nav'

/**
 * The design system's own bar, as tall as the site's and on the same glass: the way back to the site, the section's name,
 * its pages and the one button for the look. It stays at the top of the shell's scroll box. On a phone the side column is
 * folded away and `menu` opens it. The pages stand in the middle from `lg`, where there is room; under that they are in
 * the side column or its drawer.
 *
 * It draws no line at its foot, so the whole even height is its own: the mark, the divider and every word share one middle,
 * on a whole pixel. The words beside the mark stand in line boxes of one height, so on one baseline.
 */
export function DesignSystemBar({
  page,
  mark,
  themes,
  menu
}: {
  page: DesignSystemPage
  mark: ReactNode
  themes: CMSTheme[]
  menu: ReactNode
}) {
  return (
    <header className='sticky top-0 z-30'>
      <ChromeFrame
        variant='topbar'
        className='justify-between gap-2 border-b-0 bg-background/90 px-4 backdrop-blur-md sm:px-6'
      >
        <div className='flex items-center gap-2'>
          <NextLink
            variant='nav'
            href='/'
            aria-label='Back to Vinaya'
            className='flex shrink-0 items-center gap-1.5 text-sm'
          >
            {mark}
            <span className='max-sm:hidden'>Vinaya</span>
          </NextLink>
          <Separator orientation='vertical' className='mx-1 h-5' />
          <NextLink variant='unstyled' href={DESIGN_SYSTEM_HREF} className='py-1 text-sm whitespace-nowrap'>
            <Text as='span' size='sm' weight='medium' tone='foreground'>
              Design system
            </Text>
          </NextLink>
        </div>
        <nav
          aria-label='Design system pages'
          className='absolute inset-y-0 left-1/2 hidden -translate-x-1/2 items-center gap-7 lg:flex'
        >
          {DESIGN_SYSTEM_PAGES.map(({ href, name }) => (
            <NextLink key={href} variant='nav' href={href} active={href === page.href} className='py-1 text-sm'>
              {name}
            </NextLink>
          ))}
        </nav>
        <div className='flex items-center gap-2'>
          <ThemeSwitch variant='compact' themes={themes} />
          {menu}
        </div>
      </ChromeFrame>
    </header>
  )
}
