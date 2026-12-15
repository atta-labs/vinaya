'use client'

import { motion, useInView, useMotionTemplate, useMotionValue, useReducedMotion, useSpring } from 'motion/react'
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

/** How the light trails the pointer inside a tile: close behind it, soft, no bounce. */
const LIGHT_TRAIL = { stiffness: 320, damping: 38, mass: 0.5 }

/**
 * A bento grid's light, for tiles that open somewhere: over the tile under the pointer, a very soft glow of one
 * colour (the site's orange in the light scheme, the theme's `--primary` in the dark) that is strongest where the
 * pointer is and fades to nothing around it, never strong enough to hide the words. It follows the pointer inside the
 * tile and fades when the pointer leaves the grid. One element laid over the tile and moved by transform; still for a
 * visitor who asked for less motion.
 */
export function ShowcaseGridWash() {
  const light = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion()
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  const width = useMotionValue(0)
  const height = useMotionValue(0)
  const px = useSpring(0, LIGHT_TRAIL)
  const py = useSpring(0, LIGHT_TRAIL)
  const opacity = useSpring(0, { stiffness: 160, damping: 28 })
  const [tone, setTone] = useState('var(--ring)')
  const background = useMotionTemplate`radial-gradient(360px circle at ${px}px ${py}px, color-mix(in oklch, ${tone} 18%, transparent), transparent 70%)`
  // and a hairline round the tile in the same colour, as faint
  const edge = `inset 0 0 0 1px color-mix(in oklch, ${tone} 30%, transparent)`
  useEffect(() => {
    const own = light.current
    const grid = own?.parentElement
    if (!own || !grid || reduced) return
    const root = document.documentElement
    const read = () =>
      setTone(root.dataset.theme === 'dark' || root.classList.contains('dark') ? 'var(--primary)' : 'var(--ring)')
    read()
    const scheme = new MutationObserver(read)
    scheme.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    let current: Element | null = null
    let box = { left: 0, top: 0 }
    const move = (event: PointerEvent) => {
      // the tile under the pointer: the grid's own child the event came from
      let tile = event.target instanceof Element ? event.target : null
      while (tile && tile.parentElement !== grid) tile = tile.parentElement
      if (tile && tile !== own && tile !== current) {
        current = tile
        const g = grid.getBoundingClientRect()
        const b = tile.getBoundingClientRect()
        box = { left: b.left, top: b.top }
        x.set(b.left - g.left)
        y.set(b.top - g.top)
        width.set(b.width)
        height.set(b.height)
        // a new tile: the light starts where the pointer came in, it does not slide over from the last one
        px.jump(event.clientX - b.left)
        py.jump(event.clientY - b.top)
      }
      if (!current) return
      // between tiles the light rests on the last one until the pointer reaches the next
      if (tile === current) {
        px.set(event.clientX - box.left)
        py.set(event.clientY - box.top)
        opacity.set(1)
      } else {
        opacity.set(0)
      }
    }
    const leave = () => {
      current = null
      opacity.set(0)
    }
    // a scroll moves the tile under a still pointer: measure again on the next move
    const scrolled = () => {
      current = null
    }
    grid.addEventListener('pointermove', move)
    grid.addEventListener('pointerleave', leave)
    window.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      scheme.disconnect()
      grid.removeEventListener('pointermove', move)
      grid.removeEventListener('pointerleave', leave)
      window.removeEventListener('scroll', scrolled)
    }
  }, [reduced, x, y, width, height, px, py, opacity])
  return (
    <motion.span
      ref={light}
      aria-hidden='true'
      className='pointer-events-none absolute top-0 left-0 z-10 block rounded-xl'
      style={{ x, y, width, height, opacity, background, boxShadow: edge }}
    />
  )
}
