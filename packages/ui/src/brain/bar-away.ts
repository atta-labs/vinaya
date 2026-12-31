'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'

/** The top bar's height, in pixels (`h-14`). */
export const BAR_HEIGHT = 56
/** How far the page goes one way before the bar follows, in pixels: a small slip of the hand moves nothing. */
const HIDE_AFTER = 8
const SHOW_AFTER = 24

/**
 * The room the top bar takes at the window's top now, as a length: what sticks under the bar stands at
 * `top-(--brain-bar)`, and moves up with it when it goes away.
 */
const ROOM = '--brain-bar'
/** Said on the window each time that room changes, for a page that reads places under the bar. */
export const BAR_MOVED = 'brain-bar-moved'

/** The room the top bar takes now, in pixels. */
export function barRoom(): number {
  return Number.parseFloat(document.documentElement.style.getPropertyValue(ROOM)) || 0
}

/**
 * Whether the page's top bar is out of the way: it goes as the page scrolls down, and comes back at the first scroll up,
 * at the page's top and when the keyboard reaches it (`show`).
 */
export function useBarAway(on: boolean) {
  const [away, setAway] = useState(false)
  useEffect(() => {
    if (!on) return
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
      else if (down && at - turned > HIDE_AFTER) setAway(true)
      else if (!down && turned - at > SHOW_AFTER) setAway(false)
    }
    window.addEventListener('scroll', follow, { passive: true })
    return () => window.removeEventListener('scroll', follow)
  }, [on])
  useEffect(() => {
    if (!on) return
    const page = document.documentElement.style
    page.setProperty(ROOM, away ? '0px' : `${BAR_HEIGHT}px`)
    window.dispatchEvent(new window.Event(BAR_MOVED))
    return () => {
      page.removeProperty(ROOM)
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
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.style.getPropertyValue(ROOM) === '0px',
    () => false
  )
}
