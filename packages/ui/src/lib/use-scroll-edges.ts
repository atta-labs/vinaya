'use client'

import { type RefObject, useEffect, useState } from 'react'

/** Which ends of a sideways box hold more than it shows. */
export interface ScrollEdges {
  start: boolean
  end: boolean
}

/** Watches a box that scrolls sideways. Off, it watches nothing and says there is no more at either end. */
export function useScrollEdges(box: RefObject<HTMLElement | null>, on = true): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>({ start: false, end: false })
  useEffect(() => {
    const el = box.current
    if (!el || !on) return
    const measure = () => {
      const start = el.scrollLeft > 1
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setEdges((last) => (last.start === start && last.end === end ? last : { start, end }))
    }
    measure()
    el.addEventListener('scroll', measure, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(el)
    for (const child of el.children) observer?.observe(child)
    return () => {
      el.removeEventListener('scroll', measure)
      observer?.disconnect()
    }
  }, [box, on])
  return edges
}
