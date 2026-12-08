'use client'

import type { ReactNode } from 'react'
import { useState } from 'react'
import { cn } from '../lib/utils'
import { type ShowcaseColor, ShowcasePanel } from './showcase'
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
  colors,
  tabs,
  footer,
  layout = 'words-right',
  className
}: {
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  tabs: readonly ShowcaseTab[]
  footer?: ReactNode
  layout?: ShowcaseTabsLayout
  className?: string
}) {
  const [picked, setPicked] = useState(0)
  const right = layout === 'words-right'
  const count = (at: number) => `${String(at + 1).padStart(2, '0')} / ${String(tabs.length).padStart(2, '0')}`
  return (
    <Tabs value={String(picked)} onValueChange={(value) => setPicked(Number(value))} className={className}>
      <ShowcasePanel colors={colors} height='h-auto' floor light={right ? 'right' : 'left'}>
        <div
          className={cn(
            'relative grid gap-5 lg:items-end lg:gap-8',
            right ? 'lg:grid-cols-[minmax(0,1fr)_--spacing(75)]' : 'lg:grid-cols-[--spacing(75)_minmax(0,1fr)]'
          )}
        >
          <div
            className={cn(
              'flex min-w-0 flex-col gap-5 lg:self-stretch lg:py-8',
              right ? 'lg:order-2 lg:pr-8' : 'lg:pl-8'
            )}
          >
            <TabsList className='justify-center-safe overflow-x-auto px-3 pt-4 [scrollbar-width:none] lg:flex-col lg:items-stretch lg:gap-2 lg:overflow-visible lg:border-b-0 lg:p-0'>
              {tabs.map((item, at) => (
                <TabsTrigger
                  key={item.label}
                  value={String(at)}
                  className={cn(
                    'shrink-0',
                    'lg:rounded-xl lg:border lg:border-transparent lg:p-4 lg:text-left lg:font-sans lg:normal-case lg:tracking-normal',
                    'lg:hover:border-border lg:data-[active]:border-border lg:data-[active]:bg-card',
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
            {footer && <div className='hidden px-4 lg:block'>{footer}</div>}
          </div>
          <div
            className={cn(
              'grid min-w-0 overflow-x-clip px-3 lg:px-0',
              // on a wide screen the picture's window (its outermost card or video) is square at the corner facing
              // the panel's top edge on its own side and at the corner facing the side bar on the floor
              right
                ? 'lg:[&_:is(video,[data-slot=card]):not(:is(video,[data-slot=card])_*)]:rounded-tl-none lg:[&_:is(video,[data-slot=card]):not(:is(video,[data-slot=card])_*)]:rounded-br-none'
                : 'lg:[&_:is(video,[data-slot=card]):not(:is(video,[data-slot=card])_*)]:rounded-tr-none lg:[&_:is(video,[data-slot=card]):not(:is(video,[data-slot=card])_*)]:rounded-bl-none'
            )}
          >
            {tabs.map((item, at) => (
              <TabsContent key={item.label} value={String(at)} className='mt-0 lg:pt-8'>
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
        </div>
      </ShowcasePanel>
    </Tabs>
  )
}
