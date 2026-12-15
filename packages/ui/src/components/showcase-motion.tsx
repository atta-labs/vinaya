'use client'

import { motion, useInView, useReducedMotion, useSpring } from 'motion/react'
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

/**
 * Draws its children only while they are on screen or near it, so a live picture below the fold (a bento tile's
 * ticking feed, its moving lines) does no work until it is scrolled to, and stops again once it is far away. The box
 * keeps its size meanwhile, from the caller's classes.
 */
export function ShowcaseWhenNear({ className, children }: { className?: string; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null)
  const near = useInView(place, { margin: '300px 0px' })
  return (
    <div ref={place} className={className}>
      {near ? children : null}
    </div>
  )
}

/** How the glow follows the pointer from tile to tile: quick, settled, no bounce. */
const GLOW_GLIDE = { stiffness: 260, damping: 34, mass: 0.6 }

/**
 * A bento grid's band, quiet: the plain band at rest, and under the pointer one soft glow of a single colour round the
 * tile it is over (the site's orange in the light scheme, the theme's `--primary` in the dark), gliding to the next
 * tile on a spring and fading when the pointer leaves the grid. One blurred element moved by transform, so the motion
 * stays on the compositor. Only the band shows it: the tiles sit on top. Still for a visitor who asked for less motion.
 */
export function ShowcaseGridWash() {
  const glow = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion()
  const x = useSpring(0, GLOW_GLIDE)
  const y = useSpring(0, GLOW_GLIDE)
  const width = useSpring(0, GLOW_GLIDE)
  const height = useSpring(0, GLOW_GLIDE)
  const opacity = useSpring(0, { stiffness: 120, damping: 26 })
  useEffect(() => {
    const layer = glow.current?.parentElement
    const grid = layer?.parentElement
    if (!layer || !grid || reduced) return
    let current: Element | null = null
    const move = (event: PointerEvent) => {
      // the tile under the pointer: the grid's own child the event came from
      let tile = event.target instanceof Element ? event.target : null
      while (tile && tile.parentElement !== grid) tile = tile.parentElement
      // between tiles the glow stays on the last one until the pointer reaches the next
      if (!tile || tile === layer || tile === current) return
      current = tile
      const g = grid.getBoundingClientRect()
      const b = tile.getBoundingClientRect()
      const to = { x: b.left - g.left - 8, y: b.top - g.top - 8, w: b.width + 16, h: b.height + 16 }
      // the first tile of a visit: the glow appears there, it does not fly in from the last place
      const arriving = opacity.get() < 0.05
      for (const [value, target] of [
        [x, to.x],
        [y, to.y],
        [width, to.w],
        [height, to.h]
      ] as const) {
        if (arriving) value.jump(target)
        else value.set(target)
      }
      opacity.set(0.6)
    }
    const leave = () => {
      current = null
      opacity.set(0)
    }
    grid.addEventListener('pointermove', move)
    grid.addEventListener('pointerleave', leave)
    return () => {
      grid.removeEventListener('pointermove', move)
      grid.removeEventListener('pointerleave', leave)
    }
  }, [reduced, x, y, width, height, opacity])
  return (
    <span aria-hidden='true' className='pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]'>
      <motion.span
        ref={glow}
        className='absolute top-0 left-0 block rounded-3xl bg-ring blur-md will-change-transform dark:bg-primary'
        style={{ x, y, width, height, opacity }}
      />
    </span>
  )
}
