'use client'

import { Button, cn, Heading, type HeadingLevel, LiveProvider, Text } from '@vinaya/ui'
import { RotateCcw } from 'lucide-react'
import { useInView } from 'motion/react'
import { type ReactNode, useRef, useState } from 'react'
import { ANCHOR, Fact } from './page-parts'

/* The sheet Product and Controls are laid out on: a numbered title on the left or on top, the live thing beside or under
   it, its states in one row. */

/** One thing on the sheet: its number in its group, its name as a title, a line, and the live thing. */
export function Block({
  id,
  level,
  group,
  at,
  name,
  line,
  wide,
  children
}: {
  id: string
  level: Extract<HeadingLevel, 2 | 3>
  /** What it belongs to, as the eyebrow says it. */
  group: string
  /** Its index in the group's list. */
  at: number
  name: string
  line: string
  /** The specimen under the name, across the whole sheet. */
  wide?: boolean
  children: ReactNode
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-name`}
      data-block={name}
      className={cn(
        'grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-7 border-t border-border py-12 lg:py-16',
        !wide && 'lg:grid-cols-[--spacing(52)_minmax(0,1fr)]',
        ANCHOR
      )}
    >
      <div className='flex flex-col gap-2'>
        <Text variant='eyebrow' tone='muted'>
          {`${String(at + 1).padStart(2, '0')} · ${group}`}
        </Text>
        <Heading id={`${id}-name`} level={level} size='2xl' weight='semibold' tone='foreground' leading='snug'>
          {name}
        </Heading>
        <Text tone='muted' leading='normal'>
          {line}
        </Text>
      </div>
      <div data-specimen className='flex min-w-0 flex-col items-start gap-7'>
        {children}
      </div>
    </section>
  )
}

/** One look of a control: its name, then its states in a row. */
export function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className='grid w-full grid-cols-[minmax(0,1fr)] items-center gap-x-6 gap-y-3 sm:grid-cols-[--spacing(24)_minmax(0,1fr)]'>
      <Fact>{name}</Fact>
      <div className='flex min-w-0 flex-wrap items-center gap-4'>{children}</div>
    </div>
  )
}

/** Drawings side by side, each with the word for its state. */
export function States({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className='flex flex-wrap items-end gap-x-9 gap-y-7'>
      {children}
    </ul>
  )
}

export function State({ name, children }: { name: string; children: ReactNode }) {
  return (
    <li className='flex flex-col items-start gap-3'>
      {children}
      <Text as='span' size='xs' tone='muted'>
        {name}
      </Text>
    </li>
  )
}

/** A piece that moves, and the button that plays it again. */
export function Replay({ what, children }: { what: string; children: (run: number) => ReactNode }) {
  const [run, setRun] = useState(0)
  return (
    <>
      {children(run)}
      <Button
        variant='outline'
        size='sm'
        aria-label={`Replay the ${what}`}
        className='max-lg:h-11'
        onClick={() => setRun((last) => last + 1)}
      >
        <RotateCcw aria-hidden />
        Replay
      </Button>
    </>
  )
}

/** Runs the clocks inside it only while it is on screen. */
export function OnScreen({ className, children }: { className?: string; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null)
  const live = useInView(place)
  return (
    <div ref={place} className={cn('w-full min-w-0', className)}>
      <LiveProvider value={live}>{children}</LiveProvider>
    </div>
  )
}
