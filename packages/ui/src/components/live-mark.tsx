'use client'

import { useStillPreference } from '../lib/reduced-motion'
import { Hexagon } from 'lucide-react'
import { motion } from 'motion/react'
import { cn } from '../lib/utils'

/** Whether what is watched is sending now: not answered yet, sending, quiet, or out of reach. */
export type LiveMarkSignal = 'unknown' | 'live' | 'quiet' | 'down'

/** One slow breath, in and out. */
const BREATH = { duration: 2.6, repeat: Number.POSITIVE_INFINITY, repeatType: 'mirror', ease: 'easeInOut' } as const

/**
 * The hexagon beside "Live", from its signal alone. While it is live it is filled green and a faint green hexagon behind
 * it swells and fades like slow breath. Otherwise it is an outline, a little larger so its six sides still read when it
 * is filled. `animated={false}`, or a reduced-motion preference, holds it still.
 */
export function LiveMark({ signal, animated = true }: { signal: LiveMarkSignal; animated?: boolean }) {
  const reduced = useStillPreference()
  const live = signal === 'live'
  return (
    <span className='relative size-3.5 shrink-0' aria-hidden data-live-signal={signal}>
      {live && animated && !reduced && (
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
