'use client'

import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Text } from '../components'
import { useMotion } from '../mission-control/motion'

/** The three dots' turns, and the wave that runs along the words: seconds. */
const DOT_STEP = 0.18
const LETTER_STEP = 0.045

/** Whether motion is to stand still: the page's pause switch, or the system's reduced motion. */
export function useStill(): boolean {
  const { paused } = useMotion()
  return useReducedMotion() === true || paused
}

/**
 * A line that says work is going on, as an agent says it: three dots taking turns, a light running along the words and,
 * with `timed`, the seconds it has been there. With motion paused or reduced all of it stands still. Assistive
 * technology reads the words once, without the dots, the light or the seconds.
 */
export function WorkingLine({ words, timed = false }: { words: string; timed?: boolean }) {
  const still = useStill()
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!timed) return
    const from = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - from) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [timed])
  return (
    <span data-slot='working-line' className='flex max-w-full items-center justify-center gap-3'>
      <span aria-hidden data-still={still || undefined} data-part='dots' className='flex shrink-0 gap-1'>
        {[0, 1, 2].map((dot) => (
          <motion.span
            key={dot}
            className='block size-1.5 rounded-full bg-ring'
            animate={still ? { opacity: 1, y: 0 } : { opacity: [0.35, 1, 0.35], y: [0, -4, 0] }}
            transition={{ duration: 0.9, delay: dot * DOT_STEP, repeat: still ? 0 : Number.POSITIVE_INFINITY }}
          />
        ))}
      </span>
      <Text as='span' size='md' tone='foreground'>
        <span className='sr-only'>{words}</span>
        <span aria-hidden>
          {Array.from(words).map((letter, at) => (
            <motion.span
              key={`${words}-${at}`}
              initial={{ opacity: still ? 1 : 0 }}
              animate={{ opacity: still ? 1 : [0.45, 1, 0.45] }}
              transition={{ duration: 1.8, delay: at * LETTER_STEP, repeat: still ? 0 : Number.POSITIVE_INFINITY }}
            >
              {letter}
            </motion.span>
          ))}
        </span>
      </Text>
      {timed && seconds > 0 ? (
        <Text as='span' size='sm' family='mono' tone='muted' aria-hidden>
          {seconds}s
        </Text>
      ) : null}
    </span>
  )
}
