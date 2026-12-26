'use client'

import type { CMSTheme } from '@vinaya/cms'
import { usePathname } from 'next/navigation'
import { type ReactNode, useLayoutEffect, useRef } from 'react'
import { THEME_NAMES } from '../../_data/colour-roles'
import { DESIGN_SYSTEM_HREF, pageAt } from '../../_data/nav'
import { LiveTheme } from '../../_lib/theme-schemes'
import { DesignSystemBar } from './DesignSystemBar'
import { NavDrawer } from './NavDrawer'
import { PageRail, RAIL } from './PageRail'
import { SideColumn } from './SideColumn'
import { SideNav } from './SideNav'
import { useSectionInView } from './use-section-in-view'

/**
 * The frame of every design system page: its own bar over the pages on the left, the page, and its own sections on the
 * right, the one in view marked in both, and a foot of one line. The outer box is what scrolls, never the window; the bar
 * and the columns stay in it, and the columns end where the foot begins. Below `md` the left column folds into a drawer.
 */
export function DesignSystemShell({
  mark,
  themes,
  foot,
  children
}: {
  /** The Vinaya mark, in the bar. */
  mark: ReactNode
  /** The themes a visitor may pick from in the bar. */
  themes: CMSTheme[]
  foot: ReactNode
  children: ReactNode
}) {
  const path = usePathname() ?? DESIGN_SYSTEM_HREF
  const page = pageAt(path)
  const box = useRef<HTMLDivElement>(null)
  const main = useRef<HTMLElement>(null)
  const section = useSectionInView(page, box, main)
  const at = `${page.href}#${section}`
  // on each new path: the box outlives it, and Next brings the new page to the box's very edge, behind the bar
  useLayoutEffect(() => {
    if (box.current && !window.location.hash) box.current.scrollTop = 0
  }, [path])
  return (
    // `relative` keeps what is placed for screen readers alone inside the box, or it would make the window scroll too
    <div ref={box} className='relative h-dvh overflow-y-auto bg-background text-foreground'>
      <div className='flex min-h-full flex-col'>
        <DesignSystemBar
          page={page}
          mark={mark}
          themes={themes}
          menu={<NavDrawer>{(close) => <SideNav page={page} section={section} onNavigate={close} />}</NavDrawer>}
        />
        <div className='flex w-full flex-1'>
          <SideColumn at={at} className='md:block md:w-52 lg:w-64'>
            <SideNav page={page} section={section} />
          </SideColumn>
          <main ref={main} className='min-w-0 flex-1'>
            <LiveTheme names={THEME_NAMES}>{children}</LiveTheme>
          </main>
          <SideColumn at={at} className={RAIL.shown}>
            <div className='px-6 pt-10 pb-8'>
              <PageRail sections={page.sections} section={section} />
            </div>
          </SideColumn>
        </div>
        {foot}
      </div>
    </div>
  )
}
