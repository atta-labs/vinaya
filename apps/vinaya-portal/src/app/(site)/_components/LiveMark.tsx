'use client'

import { cn } from '@vinaya/ui'
import { Hexagon } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useSyncExternalStore } from 'react'
import { type LiveSignal, liveSignal } from './live-signal'

/** What the mark says, for the hover title and for a screen reader; nothing before the first answer. */
const WORDS: Record<LiveSignal, string | undefined> = {
  unknown: undefined,
  live: 'receiving from the Log now',
  quiet: 'the Log is quiet',
  down: 'not receiving from the Log'
}

/** One slow breath, in and out. */
const BREATH = { duration: 2.6, repeat: Number.POSITIVE_INFINITY, repeatType: 'mirror', ease: 'easeInOut' } as const

/**
 * The hexagon beside "Live", from its signal alone. While the Log is sending it is filled green and a faint green
 * hexagon behind it swells and fades like slow breath. Otherwise it is an outline, as the bar's menus carry, a little
 * larger so its six sides still read when it is filled.
 */
export function LiveMark({ signal }: { signal: LiveSignal }) {
  const still = useReducedMotion()
  const live = signal === 'live'
  return (
    <span className='relative size-3.5 shrink-0' aria-hidden data-live-signal={signal}>
      {live && !still && (
        <motion.span
          className='absolute inset-0'
          initial={{ opacity: 0.1, scale: 1.1 }}
          animate={{ opacity: 0.3, scale: 1.55 }}
          transition={BREATH}
        >
          <Hexagon className='size-3.5 fill-success text-success' />
        </motion.span>
      )}
      <Hexagon
        className={cn(
          'relative size-3.5 transition-colors duration-700 motion-reduce:transition-none',
          live ? 'fill-success text-success' : 'fill-transparent text-muted-foreground'
        )}
      />
    </span>
  )
}

/** The "Live" link's words: its hexagon, the word, and what the hexagon says. */
export function LiveLabel() {
  const signal = useSyncExternalStore(liveSignal.subscribe, liveSignal.read, () => 'unknown' as const)
  const words = WORDS[signal]
  return (
    <span className='flex items-center gap-2' title={words && `Live: ${words}`}>
      <LiveMark signal={signal} />
      Live
      {words && <span className='sr-only'>, {words}</span>}
    </span>
  )
}
