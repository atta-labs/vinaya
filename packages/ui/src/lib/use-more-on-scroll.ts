'use client'

import { useCallback, useEffect, useState } from 'react'

/** How far under the window's foot the end of the list may be when the next ones are drawn, so nobody waits for them. */
const AHEAD = '600px'

/**
 * How many of `total` to draw: `step` at first and `step` more each time the element `end` is put on comes near the
 * window. A list that holds everything already is so drawn as it is read. Where nothing can tell what is in view, all.
 */
export function useMoreOnScroll(total: number, step: number): { shown: number; end: (el: Element | null) => void } {
  const [shown, setShown] = useState(step)
  const [last, setLast] = useState<Element | null>(null)
  const end = useCallback((el: Element | null) => setLast(el), [])
  useEffect(() => {
    if (!last || shown >= total) return
    if (typeof IntersectionObserver === 'undefined') {
      setShown(total)
      return
    }
    // watched anew after each step: an end that is still in view then asks for the next one
    const watch = new IntersectionObserver(
      (seen) => {
        if (seen.some((each) => each.isIntersecting)) setShown((count) => count + step)
      },
      { rootMargin: AHEAD }
    )
    watch.observe(last)
    return () => watch.disconnect()
  }, [last, shown, total, step])
  return { shown: Math.min(shown, total), end }
}
