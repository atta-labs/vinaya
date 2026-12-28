'use client'

import { motion } from 'motion/react'
import { WireLight } from '../components'
import { useStillPreference } from '../lib/reduced-motion'

/** The light that says work is going on: it runs along the wire or the bar it is laid in, again and again. */
export function RunningLight({ seconds = 1.6 }: { seconds?: number }) {
  const still = useStillPreference()
  if (still) return null
  return (
    <motion.span
      aria-hidden
      className='absolute top-1/2'
      initial={{ left: '0%' }}
      animate={{ left: '100%' }}
      transition={{ duration: seconds, ease: 'linear', repeat: Number.POSITIVE_INFINITY }}
      data-running-light=''
    >
      <WireLight className='top-0 left-0' />
    </motion.span>
  )
}
