'use client'

import type { ReactNode } from 'react'
import { useState } from 'react'
import { cn } from '../lib/utils'
import { Frame } from './frame'
import { SHOWCASE_FOOT, ShowcasePanel } from './showcase'
import { Heading } from './typography/heading'
import { Text } from './typography/text'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs'

/** One tab of a ShowcaseTabs: its label, the words the words card says about it, and the picture it shows. */
export interface ShowcaseTab {
  label: string
  /** The words card's title while this tab is picked. */
  title: ReactNode
  /** The words card's line, under its title. */
  line?: ReactNode
  /** The picture, under the tabs. */
  picture: ReactNode
}

/** Which side the side bar of tabs is laid on, on a wide screen. */
export type ShowcaseTabsLayout = 'words-left' | 'words-right'

/**
 * A showcase told in tabs, on one plain showcase panel. On a wide screen every tab is piled in a side bar, each with
 * its number, title and line, the picked one lit; a click picks it, and its picture stands on the panel's foot beside
 * the bar, with `footer` (a link) under the bar. On a narrow screen the tabs run across the top by their labels, the
 * picture under them, and the picked tab's title and line under the picture. `layout` puts the side bar on the left
 * or the right, so the sections of a page differ. One picture shows at a time, the first to begin with.
 */
export function ShowcaseTabs({
  tabs,
  footer,
  layout = 'words-right',
  label = tabs.map((tab) => tab.label).join(', '),
  className
}: {
  tabs: readonly ShowcaseTab[]
  /** What the row of tabs is, for assistive technology; the section's own title says it best. Their labels when absent. */
  label?: string
  footer?: ReactNode
  layout?: ShowcaseTabsLayout
  className?: string
}) {
  const [picked, setPicked] = useState(0)
  const right = layout === 'words-right'
  const count = (at: number) => `${String(at + 1).padStart(2, '0')} / ${String(tabs.length).padStart(2, '0')}`
  return (
    <Tabs value={String(picked)} onValueChange={(value) => setPicked(Number(value))} className={className}>
      <ShowcasePanel height='h-auto' floor light={right ? 'right' : 'left'}>
        {/* the gaps show the panel's own surface; the tabs and the picture's window stand on it as cards */}
        <Frame
          className={cn(
            'grid gap-5 rounded-none bg-transparent p-0 lg:items-end lg:gap-6 lg:px-6 lg:pt-6',
            'lg:[&_[data-slot=chrome-frame]]:shadow-lg lg:[&_[role=tab]]:border lg:[&_[role=tab]]:border-border lg:[&_[role=tab]]:shadow-md',
            right ? 'lg:grid-cols-[minmax(0,1fr)_--spacing(75)]' : 'lg:grid-cols-[--spacing(75)_minmax(0,1fr)]'
          )}
        >
          <div className={cn('flex min-w-0 flex-col gap-5 lg:gap-3 lg:self-stretch', right && 'lg:order-2')}>
            <TabsList
              aria-label={label}
              className='justify-center-safe overflow-x-auto px-3 pt-4 [scrollbar-width:none] lg:flex-col lg:items-stretch lg:gap-3 lg:overflow-visible lg:border-b-0 lg:p-0'
            >
              {tabs.map((item, at) => (
                <TabsTrigger
                  key={item.label}
                  value={String(at)}
                  className={cn(
                    'shrink-0',
                    'lg:rounded-xl lg:bg-background lg:p-4 lg:text-left lg:font-sans lg:normal-case lg:tracking-normal',
                    'lg:hover:bg-card lg:data-[active]:bg-card',
                    'lg:[&>[aria-hidden=true]]:hidden'
                  )}
                >
                  <span className='lg:hidden'>{item.label}</span>
                  <span className='hidden flex-col gap-1.5 lg:flex'>
                    <Text as='span' variant='eyebrow' size='xs' tone='muted'>
                      {count(at)}
                    </Text>
                    <Text as='span' size='lg' weight='semibold' leading='tight' tracking='tight'>
                      {item.title}
                    </Text>
                    {item.line && <span className='text-sm leading-normal text-muted-foreground'>{item.line}</span>}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
            {footer && <div className='hidden px-4 lg:mt-auto lg:block lg:py-3'>{footer}</div>}
          </div>
          <div className='grid min-w-0 overflow-x-clip px-3 lg:px-0'>
            {tabs.map((item, at) => (
              // below a wide screen the picked tab's words follow the picture, so it stands on no edge there
              <TabsContent key={item.label} value={String(at)} className={cn('mt-0', SHOWCASE_FOOT.lg)}>
                {item.picture}
              </TabsContent>
            ))}
          </div>
          <div className='flex flex-col gap-3 px-4 pb-8 lg:hidden'>
            {/* the picked tab's words, under the picture, on a narrow screen only */}
            <div aria-live='polite' className='flex flex-col gap-2'>
              <Text as='span' variant='eyebrow' size='xs' tone='muted'>
                {count(picked)}
              </Text>
              <Heading level={3} size='xl' weight='semibold' leading='tight' tone='foreground' className='m-0'>
                {tabs[picked]?.title}
              </Heading>
              {tabs[picked]?.line && (
                <Text size='sm' tone='muted' leading='normal' className='m-0'>
                  {tabs[picked]?.line}
                </Text>
              )}
            </div>
            {footer}
          </div>
        </Frame>
      </ShowcasePanel>
    </Tabs>
  )
}
