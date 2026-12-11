'use client'

import { motion, useInView, useReducedMotion } from 'motion/react'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../lib/utils'

/* The two motions of a showcase panel, with motion: its grey light drifting slowly, and on a narrow screen a drawer
   sliding in over the piece behind. Both hold still under reduced motion. */

/**
 * A panel's grey light, drifting a little way and back. `seed` picks its pace, so no two panels drift in step.
 */
export function ShowcaseDrift({
  seed,
  className,
  children
}: {
  seed: number
  className?: string
  children: ReactNode
}) {
  const still = useReducedMotion() === true
  return (
    <motion.div
      aria-hidden
      className={cn('pointer-events-none absolute -inset-[15%]', className)}
      // the layer reaches 15% past the panel on every side: it moves less than that and only ever grows, so its edge
      // never shows inside the panel
      animate={still ? undefined : { x: ['0%', '6%', '-5%'], y: ['0%', '5%', '-4%'], scale: [1.04, 1.12, 1.06] }}
      transition={{
        duration: 26 + (seed % 8),
        ease: 'easeInOut',
        repeat: Number.POSITIVE_INFINITY,
        repeatType: 'reverse'
      }}
    >
      {children}
    </motion.div>
  )
}

/** Whether the screen is narrower than the wide layout (Tailwind's `lg`), where a drawer slides. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 63.999rem)')
    const update = () => setNarrow(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return narrow
}

/**
 * A drawer's content on a narrow screen: it waits off the right edge and slides in once most of its place is on
 * screen, and back out when that place is scrolled away. On a wide screen, or under reduced motion, it simply shows.
 */
export function ShowcaseSlide({ children }: { children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null)
  const shown = useInView(place, { amount: 0.6 })
  const narrow = useNarrow()
  const still = useReducedMotion() === true
  const slides = narrow && !still
  return (
    <div ref={place} className='h-full'>
      <motion.div
        className='h-full'
        initial={false}
        animate={{ x: slides && !shown ? '105%' : '0%' }}
        transition={{ duration: 0.6, ease: 'easeOut' }}
      >
        {children}
      </motion.div>
    </div>
  )
}
