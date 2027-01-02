'use client'

import { useLayoutEffect, useRef, useState } from 'react'

/**
 * The height from the element's top to the foot of the window, less the room the page keeps under it, so the page has
 * nothing to scroll. A runtime measure: what stands above differs from page to page. In a window narrower than `from`
 * there is none, and the element is as high as what it holds.
 */
export function useRoomBelow(from = 0) {
  const box = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number>()
  const again = useRef<() => void>(() => {})
  // A line above that leaves moves the element up and changes no watched size, since the page keeps the window's height:
  // measured again at each draw of the caller, which the same line's leaving causes. An unchanged height draws nothing.
  useLayoutEffect(() => {
    again.current()
  })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      if (window.innerWidth < from) {
        setHeight(undefined)
        return
      }
      let under = 0
      for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const style = getComputedStyle(parent)
        under += Number.parseFloat(style.paddingBottom) || 0
        under += Number.parseFloat(style.borderBottomWidth) || 0
      }
      setHeight(window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - under)
    }
    again.current = measure
    measure()
    window.addEventListener('resize', measure)
    // what stands above can come, go or change height after the first draw
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    watch?.observe(document.body)
    if (el.parentElement) watch?.observe(el.parentElement)
    return () => {
      window.removeEventListener('resize', measure)
      watch?.disconnect()
    }
  }, [from])
  return { box, height }
}
