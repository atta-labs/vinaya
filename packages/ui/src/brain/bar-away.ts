'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'

/** The top bar's height, in pixels (`h-14`). */
export const BAR_HEIGHT = 56
/** Whether the bar goes away as the page scrolls. Off for now: too much moved at once. */
export const BAR_HIDES: boolean = false
/** How far the page goes one way before the bar follows, in pixels: a small slip of the hand moves nothing. */
const TURN_AFTER = 8

/**
 * The bar and all that sticks under it keep their places in the page and slide by this one length, so they move as one
 * piece, in one time, however the page is scrolled: `BAR_SLIDE`. What sticks under the bar stands at
 * `top-(--brain-bar,0px)`, the bar's height.
 */
const SHIFT = '--brain-bar-shift'
const HEIGHT = '--brain-bar'
export const BAR_SLIDE =
  'translate-y-(--brain-bar-shift,0px) transition-[translate] duration-300 ease-in-out motion-reduce:transition-none'
/** Said on the window each time that room changes, for a page that reads places under the bar. */
export const BAR_MOVED = 'brain-bar-moved'

const isAway = () => document.documentElement.style.getPropertyValue(SHIFT) === `-${BAR_HEIGHT}px`

/** The room the top bar takes at the window's top now, in pixels. */
export function barRoom(): number {
  return document.documentElement.style.getPropertyValue(HEIGHT) === '' || isAway() ? 0 : BAR_HEIGHT
}

/**
 * Whether the page's top bar is out of the way: it goes as the page scrolls down, and comes back at the first scroll up,
 * at the page's top and when the keyboard reaches it (`show`).
 */
export function useBarAway(on: boolean, hides = BAR_HIDES) {
  const [away, setAway] = useState(false)
  useEffect(() => {
    if (!on || !hides) return
    let last = window.scrollY
    let turned = last
    let down = false
    const follow = () => {
      // a page pulled past its end springs back, which is no scroll up
      const end = document.documentElement.scrollHeight - window.innerHeight
      const at = Math.max(0, Math.min(window.scrollY, end))
      if (at === last) return
      if (at > last !== down) {
        down = at > last
        turned = last
      }
      last = at
      if (at <= BAR_HEIGHT) setAway(false)
      else if (down && at - turned > TURN_AFTER) setAway(true)
      else if (!down && turned - at > TURN_AFTER) setAway(false)
    }
    window.addEventListener('scroll', follow, { passive: true })
    return () => window.removeEventListener('scroll', follow)
  }, [on, hides])
  useEffect(() => {
    if (!on) return
    const page = document.documentElement.style
    page.setProperty(HEIGHT, `${BAR_HEIGHT}px`)
    page.setProperty(SHIFT, away ? `-${BAR_HEIGHT}px` : '0px')
    window.dispatchEvent(new window.Event(BAR_MOVED))
    return () => {
      page.removeProperty(HEIGHT)
      page.removeProperty(SHIFT)
    }
  }, [on, away])
  return { away, show: () => setAway(false) }
}

function subscribe(onChange: () => void) {
  window.addEventListener(BAR_MOVED, onChange)
  return () => window.removeEventListener(BAR_MOVED, onChange)
}

/** Whether the page's top bar is out of sight now, for a bar under it that then says where the reader is. */
export function useBarIsAway(): boolean {
  return useSyncExternalStore(subscribe, isAway, () => false)
}
