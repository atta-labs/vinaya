'use client'

import { motion } from 'motion/react'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { cn } from '../lib/utils'
import { type ShowcaseColor, ShowcasePanel } from './showcase'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs'
import { Heading } from './typography/heading'
import { Text } from './typography/text'

/** One tab of a ShowcasePanelTabs: its word on the frame's top edge, its picture, and the caption under the panel. */
export interface ShowcasePanelTab {
  /** The tab's word, large, on the frame's top edge. */
  label: string
  /** The caption's title while this tab is open. */
  title: ReactNode
  /** The caption's line, under its title. */
  line?: ReactNode
  /** What the caption leads to: a link, say. */
  action?: ReactNode
  /** The picture on the panel: ShowcasePiece pieces, or anything laid out to fill it. */
  picture: ReactNode
}

/**
 * A showcase told in tabs built into its frame. The tabs are the frame's top edge: each a large word, side by side,
 * the open one see-through, on the panel's own light, with no rule under it, so it runs straight into the panel below, and an accent
 * line along its top that slides to the next tab picked. The panel is a ShowcasePanel, lit from under the open tab;
 * its picture is the open tab's. Under the frame sits the open tab's caption: its title, its line and its action.
 * On a phone the words run in a row that scrolls sideways. `height` sizes the panel.
 */
export function ShowcasePanelTabs({
  colors,
  tabs,
  height = 'h-150 lg:h-160',
  label,
  className
}: {
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  tabs: readonly ShowcasePanelTab[]
  height?: string
  /** What the row of tabs is, for assistive technology. */
  label: string
  className?: string
}) {
  const [picked, setPicked] = useState(0)
  const open = tabs[picked]
  return (
    <Tabs
      value={String(picked)}
      onValueChange={(value) => setPicked(Number(value))}
      className={cn('flex flex-col gap-8 lg:gap-10', className)}
    >
      <ShowcasePanel
        colors={colors}
        height={height}
        head={
          <TabsList
            aria-label={label}
            className='flex items-stretch overflow-x-auto border-b-0 [scrollbar-width:none] md:grid md:grid-cols-[repeat(auto-fit,minmax(0,1fr))] md:overflow-visible'
          >
            {tabs.map((tab, at) => (
              <TabsTrigger
                key={tab.label}
                value={String(at)}
                className={cn(
                  'shrink-0 border-r border-b border-border px-5 pt-4 pb-4 text-left last:border-r-0 md:px-6 md:pt-6 md:pb-6 lg:px-7',
                  'whitespace-nowrap font-sans text-xl font-semibold leading-none tracking-tight normal-case sm:text-2xl lg:text-3xl xl:text-4xl',
                  'bg-card text-muted-foreground/70 hover:text-foreground/80',
                  // the open tab is see-through: the panel's own light runs up into it
                  'data-[active]:border-b-transparent data-[active]:bg-transparent data-[active]:text-foreground',
                  'focus-visible:ring-inset',
                  // the shared indicator is the open tab's accent line, along its top edge
                  '[&>[aria-hidden]]:top-0 [&>[aria-hidden]]:bottom-auto [&>[aria-hidden]]:bg-ring'
                )}
              >
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        }
      >
        {/* a soft light falling from the open tab into the panel, following the pick */}
        <motion.div
          aria-hidden
          className='pointer-events-none absolute -top-1/3 hidden aspect-square w-1/2 -translate-x-1/2 bg-radial from-foreground/9 to-transparent to-65% md:block'
          initial={false}
          animate={{ left: `${((picked + 0.5) / Math.max(tabs.length, 1)) * 100}%` }}
          transition={{ type: 'spring', duration: 0.6, bounce: 0.1 }}
        />
        <div className='relative grid h-full overflow-hidden'>
          {tabs.map((tab, at) => (
            <TabsContent key={tab.label} value={String(at)} className='relative mt-0 h-full min-h-0'>
              {tab.picture}
            </TabsContent>
          ))}
        </div>
      </ShowcasePanel>
      {open && (
        <div aria-live='polite' className='flex flex-col items-center gap-3 px-4 text-center'>
          <Heading level={3} size='2xl' weight='semibold' leading='tight' tone='foreground' className='m-0'>
            {open.title}
          </Heading>
          {open.line && (
            <Text tone='muted' leading='normal' className='m-0 max-w-160 text-balance'>
              {open.line}
            </Text>
          )}
          {open.action}
        </div>
      )}
    </Tabs>
  )
}
