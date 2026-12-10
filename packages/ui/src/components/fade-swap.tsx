'use client'

import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type * as React from 'react'
import { cn } from '../lib/utils'

type FadeSwapProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> & {
  /** Identifies the content: when it changes, the old content fades out and the new fades in, in the same place. */
  swapKey: React.Key
  children: React.ReactNode
}

/**
 * Content that replaces other content in place: opacity only, 300ms ease-out, no travel. The old and the new share
 * one grid cell, so the box never jumps while they cross. Under reduced motion the swap is at once. The first render
 * does not animate.
 */
function FadeSwap({ swapKey, children, className, ...props }: FadeSwapProps) {
  const reduce = useReducedMotion()
  const duration = reduce ? 0 : 0.3
  return (
    <div data-slot='fade-swap' className={cn('grid', className)} {...props}>
      <AnimatePresence initial={false}>
        <motion.div
          key={swapKey}
          className='col-start-1 row-start-1'
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration, ease: 'easeOut' }}
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

export { FadeSwap, type FadeSwapProps }
