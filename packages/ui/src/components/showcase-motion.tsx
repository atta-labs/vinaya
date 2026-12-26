'use client'

import {
  animate,
  motion,
  useInView,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
  useSpring
} from 'motion/react'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { LiveProvider, useNearBuild } from '../lib/near'
import { cn } from '../lib/utils'

/* The two motions of a showcase panel, with motion: its grey light drifting slowly, and a drawer opening over the piece
   behind. Both hold still under reduced motion. */

/**
 * A panel's grey light, drifting a little way and back. `seed` picks its pace, so no two panels drift in step. It holds
 * where it is while the panel is off screen, and goes on from there.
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
  const layer = useRef<HTMLDivElement>(null)
  const drift = useRef<ReturnType<typeof animate> | null>(null)
  const still = useReducedMotion() === true
  const seen = useInView(layer)
  useEffect(() => {
    const el = layer.current
    if (!el || still || !seen) return
    // the layer reaches 15% past the panel on every side: it moves less than that and only ever grows, so its edge
    // never shows inside the panel
    drift.current ??= animate(
      el,
      { x: ['0%', '6%', '-5%'], y: ['0%', '5%', '-4%'], scale: [1.04, 1.12, 1.06] },
      { duration: 26 + (seed % 8), ease: 'easeInOut', repeat: Number.POSITIVE_INFINITY, repeatType: 'reverse' }
    )
    drift.current.play()
    return () => drift.current?.pause()
  }, [seen, still, seed])
  useEffect(
    () => () => {
      drift.current?.stop()
      drift.current = null
    },
    []
  )
  return (
    <div ref={layer} aria-hidden className={cn('pointer-events-none absolute -inset-[15%]', className)}>
      {children}
    </div>
  )
}

/**
 * A drawer on a showcase panel, opened as the app opens its own: shut, it is wholly off the panel's side, so what it
 * covers is read first; once most of its place is on screen it comes out in one go, quick off the edge and braking
 * softly to its stop, and stays open however the page is scrolled after. Under reduced motion it is simply open, and
 * with `phone={false}` on a phone too (a drawer the phone stacks under the piece behind).
 */
export function ShowcaseDrawer({ phone = true, children }: { phone?: boolean; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null)
  const open = useInView(place, { amount: 0.6, once: true })
  return (
    <div ref={place} className='h-full'>
      <div
        data-slot='showcase-drawer'
        data-open={open ? '' : undefined}
        className={cn(
          'h-full translate-x-[105%] shadow-2xl transition-[translate] delay-200 duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] data-open:translate-x-0',
          'motion-reduce:translate-x-0 motion-reduce:transition-none',
          !phone && 'max-md:translate-x-0'
        )}
      >
        {children}
      </div>
    </div>
  )
}

/**
 * Draws its children while the browser is idle after the page has loaded, or as soon as they are a screen away, and
 * keeps them: a live picture below the fold (a bento tile's ticking feed, its moving lines) is built before it is
 * reached, even by a fast scroll, and never twice. Its clocks
 * (`useLive`) and its endless loops run only while it is on screen, and its box is contained, so a change in it never lays out the page
 * around it. It is not `content-visibility: auto`: the browser would then draw it only once it is on screen, and a fast
 * scroll shows it empty. The box keeps its size meanwhile, from the caller's classes.
 */
export function ShowcaseWhenNear({ className, children }: { className?: string; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null)
  const built = useNearBuild(place)
  const live = useInView(place)
  // Endless loops hold while the picture is away. Only those: an entrance held halfway would show the box empty.
  useEffect(() => {
    const box = place.current
    if (!box || live || built === 0) return
    const held = box
      .getAnimations({ subtree: true })
      .filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Number.POSITIVE_INFINITY)
    for (const a of held) a.pause()
    return () => {
      for (const a of held) if (a.playState === 'paused') a.play()
    }
  }, [live, built])
  return (
    <div ref={place} className={cn('contain-content', className)}>
      {built > 0 ? <LiveProvider value={live}>{children}</LiveProvider> : null}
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
 * visitor who asked for less motion. The tiles are the children of the element it stands in; `tile` picks them by
 * selector instead, for tiles set deeper, such as the links of a list.
 */
export function ShowcaseGridWash({ tile: selector }: { tile?: string } = {}) {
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
    let current: HTMLElement | null = null
    // the tile's corner on screen, and how much the page has scaled the grid (a scaled container draws it smaller than
    // its own size): the light's box is set in the grid's own pixels, so a scaled grid's tile is still covered exactly
    let box = { left: 0, top: 0, scale: 1 }
    const move = (event: PointerEvent) => {
      // the tile under the pointer: the grid's own child the event came from
      let found = event.target instanceof Element ? event.target : null
      if (selector) found = found?.closest(selector) ?? null
      else while (found && found.parentElement !== grid) found = found.parentElement
      const tile = found instanceof HTMLElement ? found : null
      if (tile && tile !== own && tile !== current) {
        current = tile
        const b = tile.getBoundingClientRect()
        box = { left: b.left, top: b.top, scale: tile.offsetWidth ? b.width / tile.offsetWidth : 1 }
        x.set(tile.offsetLeft)
        y.set(tile.offsetTop)
        width.set(tile.offsetWidth)
        height.set(tile.offsetHeight)
        // a new tile: the light starts where the pointer came in, it does not slide over from the last one
        px.jump((event.clientX - b.left) / box.scale)
        py.jump((event.clientY - b.top) / box.scale)
      }
      if (!current) return
      // between tiles the light rests on the last one until the pointer reaches the next
      if (tile === current) {
        px.set((event.clientX - box.left) / box.scale)
        py.set((event.clientY - box.top) / box.scale)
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
  }, [reduced, selector, x, y, width, height, px, py, opacity])
  return (
    <motion.span
      ref={light}
      aria-hidden='true'
      // the tile's hairline is the one tile light's (`tile-edge`); the glow that follows the pointer is laid in it
      className='pointer-events-none absolute top-0 left-0 z-10 block rounded-xl tile-edge'
      style={{ x, y, width, height, opacity, background }}
    />
  )
}
