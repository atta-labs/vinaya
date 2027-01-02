'use client'

import { motion } from 'motion/react'
import { useStill } from './working-line'

/** A read answered sooner than this never shows the line: seconds. */
const UNSEEN_SECONDS = 0.6

/**
 * The thin amber line along the foot of the top bar while the Log is being read: it takes no room, so nothing on the
 * page moves. With motion paused or reduced it stands whole and still.
 */
export function BarLine() {
  const still = useStill()
  return (
    <motion.span
      aria-hidden
      data-slot='bar-line'
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay: UNSEEN_SECONDS, duration: 0.2 }}
      className='pointer-events-none absolute inset-x-0 bottom-0 z-10 h-0.5 overflow-hidden'
    >
      {still ? (
        <span className='block size-full bg-warning' />
      ) : (
        <motion.span
          className='block h-full w-1/3 bg-warning'
          initial={{ x: '-100%' }}
          animate={{ x: '300%' }}
          transition={{ duration: 1.4, ease: 'easeInOut', repeat: Number.POSITIVE_INFINITY }}
        />
      )}
    </motion.span>
  )
}
