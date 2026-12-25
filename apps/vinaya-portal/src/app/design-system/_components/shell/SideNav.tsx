'use client'

import {
  cn,
  NextLink,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  Text
} from '@vinaya/ui'
import type { ReactNode } from 'react'
import { DESIGN_SYSTEM_PAGES, type DesignSystemPage, type PageSection } from '../../_data/nav'
import { RAIL } from './PageRail'

/** Where a row leads against what is being read: this very page, the part of it in view, or somewhere else. */
type Here = 'page' | 'location' | undefined

function Row({
  href,
  here,
  holds,
  stands,
  head,
  part,
  onNavigate,
  children
}: {
  href: string
  here: Here
  /** A row under this one is the one being read: that one wears the fill, this one only the stronger ink. */
  holds?: boolean
  /** The row it `holds` is hidden where the rail shows: there this one wears the fill in its place. */
  stands?: boolean
  /** The name of a page, over its own sections or alone. */
  head?: boolean
  /** A row of the deepest list, shown only while its page is read. */
  part?: boolean
  onNavigate?: () => void
  children: ReactNode
}) {
  const marked = here !== undefined && !holds
  const both = here !== undefined && holds && stands
  return (
    <SidebarMenuButton
      size='sm'
      isActive={marked}
      render={<NextLink variant='unstyled' href={href} aria-current={here} onClick={onNavigate} />}
      // the pointer's fill stays well under the current row's, so the two are never taken for each other
      className={cn(
        'h-auto min-h-8 px-2.5 py-1.5 hover:bg-sidebar-accent/40 active:bg-sidebar-accent/40 data-active:bg-ring/10',
        part && 'pl-6',
        both && RAIL.fill
      )}
    >
      <Text
        as='span'
        size={part ? 'xs' : 'sm'}
        family={part ? 'mono' : undefined}
        weight={holds ? 'semibold' : head || marked ? 'medium' : 'normal'}
        tone={marked ? 'accent' : head ? 'foreground' : 'muted'}
        className={both ? RAIL.replaces : undefined}
      >
        {children}
      </Text>
      {both && (
        <Text as='span' size='sm' weight='medium' tone='accent' className={RAIL.instead}>
          {children}
        </Text>
      )}
    </SidebarMenuButton>
  )
}

/** The deepest rows of the page being read, under the row they belong to, until the rail shows and lists them itself. */
function Parts({
  href,
  parts,
  section,
  onNavigate
}: {
  href: string
  parts: readonly PageSection[]
  section?: string
  onNavigate?: () => void
}) {
  if (parts.length === 0) return null
  return (
    <SidebarMenu className={cn('gap-0.5 pt-0.5', RAIL.replaces)}>
      {parts.map(({ id, name }) => (
        <SidebarMenuItem key={id}>
          <Row part href={`${href}#${id}`} here={id === section ? 'location' : undefined} onNavigate={onNavigate}>
            {name}
          </Row>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  )
}

/** Every page of the design system, with the sections of the `open` ones, and on a `deep` page being read what stands
 * under those: the parts of each section, or the sections themselves where the page is not `open`. Where the rail shows,
 * it lists these last ones and this list stops above them. */
export function SideNav({
  page,
  section,
  onNavigate
}: {
  page: DesignSystemPage
  /** The section of the page in view. */
  section?: string
  onNavigate?: () => void
}) {
  // a part marks the larger section it belongs to, and itself where the parts are listed
  const reading = page.sections.find(({ id }) => id === section)?.under ?? section
  return (
    <SidebarProvider className='min-h-0 flex-col'>
      <nav aria-label='Design system' className='flex flex-col px-3 py-4'>
        {DESIGN_SYSTEM_PAGES.map(({ href, name, open, deep, sections }) => {
          const here = href === page.href
          const tops = sections.filter(({ under }) => under === undefined)
          const listed = open ? tops : []
          const own = here && deep && !open ? tops : []
          return (
            <SidebarGroup key={href} className={listed.length > 0 ? undefined : own.length > 0 ? RAIL.alone : 'py-1'}>
              <SidebarGroupContent>
                <SidebarMenu className='gap-0.5'>
                  <SidebarMenuItem>
                    <Row
                      head
                      href={href}
                      here={here ? 'page' : undefined}
                      holds={here && [...listed, ...own].some(({ id }) => id === reading)}
                      stands={own.length > 0}
                      onNavigate={onNavigate}
                    >
                      {name}
                    </Row>
                    <Parts href={href} parts={own} section={reading} onNavigate={onNavigate} />
                  </SidebarMenuItem>
                  {listed.map((each) => {
                    const parts = here && deep ? sections.filter(({ under }) => under === each.id) : []
                    return (
                      <SidebarMenuItem key={each.id}>
                        <Row
                          href={`${href}#${each.id}`}
                          here={here && each.id === reading ? 'location' : undefined}
                          holds={parts.some(({ id }) => id === section)}
                          stands
                          onNavigate={onNavigate}
                        >
                          {each.name}
                        </Row>
                        <Parts href={href} parts={parts} section={section} onNavigate={onNavigate} />
                      </SidebarMenuItem>
                    )
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )
        })}
      </nav>
    </SidebarProvider>
  )
}
