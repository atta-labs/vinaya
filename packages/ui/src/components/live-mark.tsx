'use client'

import { useStillPreference } from '../lib/reduced-motion'
import { Hexagon } from 'lucide-react'
import { motion } from 'motion/react'
import { cn } from '../lib/utils'

/** Whether what is watched is sending now: not answered yet, sending, being read again, quiet, or out of reach. */
export type LiveMarkSignal = 'unknown' | 'live' | 'updating' | 'quiet' | 'down'

/** One slow breath, in and out. */
const BREATH = { duration: 2.6, repeat: Number.POSITIVE_INFINITY, repeatType: 'mirror', ease: 'easeInOut' } as const

/** The three hexagons' turns, in the rhythm of `WorkingLine`'s dots: seconds. */
const TURN = 0.18

/** Three small hexagons taking turns: what is watched is being read again. Smaller where one hexagon has its place. */
function Updating({ still, wide }: { still: boolean; wide: boolean }) {
  return (
    <span
      className={cn('flex h-3.5 shrink-0 items-center', wide ? 'gap-1' : 'gap-0.5')}
      aria-hidden
      data-live-signal='updating'
    >
      {[0, 1, 2].map((at) => (
        <motion.span
          key={at}
          className='block'
          animate={still ? { opacity: 1, y: 0 } : { opacity: [0.35, 1, 0.35], y: [1, -2, 1] }}
          transition={{ duration: 1.2, delay: at * TURN, repeat: still ? 0 : Number.POSITIVE_INFINITY }}
        >
          <Hexagon className={cn('fill-ring text-ring', wide ? 'size-2' : 'size-1.5')} />
        </motion.span>
      ))}
    </span>
  )
}

/** One beat of the resting line, 40 wide: nearly flat, one low soft wave. The next one starts where it ends. */
const beat = (x: number) =>
  `M${x} 7h11c1.6 0 1.9-1.4 3.2-1.4s1.6 1.4 2.8 1.4c1 0 1.2.9 1.9.9 1.2 0 1.3-5.4 2.5-5.4s1.4 7.5 2.7 7.5c1.1 0 1.2-3 2.9-3h13`
/** How long one beat takes to pass: a calm one. */
const BEAT_SECONDS = 4.5

/** A heart monitor at rest: a nearly flat line with one soft beat passing. Nothing is being sent, and it is there. */
function Resting({ still }: { still: boolean }) {
  return (
    <span
      className='block h-3.5 w-10 shrink-0 overflow-hidden mask-l-from-50% mask-r-from-85% text-muted-foreground'
      aria-hidden
      data-live-signal='quiet'
    >
      <motion.span
        className='block h-3.5 w-20'
        animate={{ x: still ? 0 : [0, -40] }}
        transition={
          still ? { duration: 0 } : { duration: BEAT_SECONDS, ease: 'linear', repeat: Number.POSITIVE_INFINITY }
        }
      >
        <svg viewBox='0 0 80 14' fill='none' className='block size-full'>
          <path
            d={`${beat(0)}${beat(40)}`}
            stroke='currentColor'
            strokeWidth='1.25'
            strokeLinecap='round'
            strokeLinejoin='round'
          />
        </svg>
      </motion.span>
    </span>
  )
}

/**
 * The hexagon beside "Live", from its signal alone. While it is live it is filled green and a faint green hexagon behind
 * it swells and fades like slow breath. Otherwise it is an outline, a little larger so its six sides still read when it
 * is filled. Being updated is three small hexagons taking turns, and with `wide`, where it has the room of a word, quiet is a
 * heart monitor's calm line. `animated={false}`, or a reduced-motion preference, holds it still.
 */
export function LiveMark({
  signal,
  animated = true,
  wide = false
}: {
  signal: LiveMarkSignal
  animated?: boolean
  wide?: boolean
}) {
  const reduced = useStillPreference()
  const still = !animated || reduced
  if (signal === 'updating') return <Updating still={still} wide={wide} />
  if (wide && signal === 'quiet') return <Resting still={still} />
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
