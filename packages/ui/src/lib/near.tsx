'use client'

import { createContext, type RefObject, startTransition, useContext, useEffect, useState } from 'react'

/* Heavy pictures below the fold: built before they are reached, one piece at a time while the browser is idle, then
   kept. Once the page has loaded every one of them waits its turn, so a fast scroll finds them built; one that comes
   near goes ahead of those still far. Building one is long work, so it must never fall in the middle of a scroll, nor two of them in one frame. */

/** The box that scrolls `element`, or null when the window does. An observer's `rootMargin` only widens its own root,
 * so one meant to fire early must be rooted here: rooted in the window, it fires once the element already shows. */
function scrollerOf(element: Element): Element | null {
  for (let at = element.parentElement; at && at !== document.body; at = at.parentElement)
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at
  return null
}

/** The longest a queued piece waits for an idle moment, in ms. */
const IDLE_WITHIN = 400

const queue: (() => void)[] = []
/** Pieces nobody is near yet, built only once the queue above is empty. */
const later: (() => void)[] = []
let working = false

function whenIdle(work: () => void) {
  // Safari has no idle callback
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(work, { timeout: IDLE_WITHIN })
  else window.setTimeout(work, 50)
}

function next() {
  const job = queue.shift() ?? later.shift()
  working = job !== undefined
  if (!job) return
  whenIdle(() => {
    // a transition: React builds it in slices and lets a scroll in between them
    startTransition(job)
    whenIdle(next)
  })
}

/** Queues a build, ahead of the far ones when it is `near`; returns its cancel. */
function buildSoon(job: () => void, near: boolean): () => void {
  const line = near ? queue : later
  line.push(job)
  if (!working) next()
  return () => {
    const at = line.indexOf(job)
    if (at >= 0) line.splice(at, 1)
  }
}

/** Runs `work` once the page has loaded: at once when it already has. Returns its cancel. */
function onceLoaded(work: () => void): () => void {
  if (document.readyState === 'complete') {
    work()
    return () => {}
  }
  window.addEventListener('load', work, { once: true })
  return () => window.removeEventListener('load', work)
}

/**
 * How many of a picture's `steps` pieces are built, one after another and never fewer again: in turn, while the browser
 * is idle after the page has loaded, or ahead of the rest as soon as `ref` comes within `margin` of the box that
 * scrolls it.
 */
export function useNearBuild(
  ref: RefObject<Element | null>,
  { steps = 1, margin = '100% 0px' }: { steps?: number; margin?: string } = {}
): number {
  const [built, setBuilt] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const cancels: (() => void)[] = []
    const build = (near: boolean) => {
      for (let step = 1; step <= steps; step++)
        cancels.push(buildSoon(() => setBuilt((done) => Math.max(done, step)), near))
    }
    cancels.push(onceLoaded(() => build(false)))
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        watch.disconnect()
        // its far pieces give up their place, so none is built twice
        for (const cancel of cancels.splice(0)) cancel()
        build(true)
      },
      { root: scrollerOf(element), rootMargin: margin }
    )
    watch.observe(element)
    return () => {
      watch.disconnect()
      for (const cancel of cancels) cancel()
    }
  }, [ref, steps, margin])
  return built
}

/** Whether the picture round a component is on screen, so its clock may run. */
const LiveContext = createContext(true)
export const LiveProvider = LiveContext.Provider

/** False while the picture this is part of is off screen: a clock stops then and goes on from where it stood. Always
 * true outside such a picture. */
export function useLive(): boolean {
  return useContext(LiveContext)
}
