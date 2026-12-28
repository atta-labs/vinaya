'use client'

import { useEffect, useState } from 'react'
import { Heading, MissionControlIcon, Text } from '../components'
import { cn } from '../lib/utils'
import { useStill, WorkingLine } from './working-line'

/** What the Brain says while nothing runs, one after another. Never records: they carry no time, task or count. */
export const LISTENING_LINES: readonly string[] = [
  'Listening to the Log',
  'Waiting for workers',
  'Listening for the first record',
  'Keeping an ear on the repository',
  'Ready to write down the next round',
  'Watching for a developer to start',
  'Waiting for a review to come in',
  'Nothing running, still listening',
  'Ears open, pen ready',
  'The next run appears here by itself'
]
/** How long one line stays. */
const LINE_MS = 4_000

/**
 * A board with nothing at work: the radar turning, what the screen says about it, and a line that changes, so it reads
 * as listening and not as broken. With motion paused or reduced all of it stands still and the line stays. Assistive
 * technology hears the title and the text, not the changing line.
 */
export function Listening({ title, text, tight = false }: { title?: string; text?: string; tight?: boolean }) {
  const [at, setAt] = useState(0)
  const still = useStill()
  useEffect(() => {
    if (still) return
    // a random one of the other lines, so the same line never comes twice in a row
    const next = (now: number) =>
      (now + 1 + Math.floor(Math.random() * (LISTENING_LINES.length - 1))) % LISTENING_LINES.length
    const timer = setInterval(() => setAt(next), LINE_MS)
    return () => clearInterval(timer)
  }, [still])
  return (
    <div
      data-slot='listening'
      className={cn(
        'flex flex-col items-center justify-center text-center',
        tight ? 'gap-2' : 'flex-1 gap-5 px-6 py-12'
      )}
    >
      <span className={cn('block text-foreground', tight ? 'size-20' : 'size-24')}>
        <MissionControlIcon size='fill' still={still} />
      </span>
      {title ? (
        <span className='flex max-w-xl flex-col items-center gap-1'>
          {tight ? (
            <Heading level={2} variant='title'>
              {title}
            </Heading>
          ) : (
            <Text as='span' size='lg' tone='foreground'>
              {title}
            </Text>
          )}
          {text ? (
            <Text as='span' size='md' tone='muted'>
              {text}
            </Text>
          ) : null}
        </span>
      ) : null}
      <span aria-hidden data-slot='listening-line' className='flex justify-center'>
        <WorkingLine words={LISTENING_LINES[at] as string} />
      </span>
    </div>
  )
}
