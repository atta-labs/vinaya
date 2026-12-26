'use client'

import * as React from 'react'

const SCROLLS = /auto|scroll/

/** Whether `el` is cut and can be scrolled: it holds more than it shows, in a direction it scrolls in. */
function canScroll(el: HTMLElement): boolean {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el)
  if (!style) return false
  return (
    (SCROLLS.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1) ||
    (SCROLLS.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1)
  )
}

/**
 * Whether an element can be scrolled now, measured again when it or what it holds changes size and when `held` changes.
 * A box a keyboard must scroll takes focus while this is so, and is no stop on the way through the page otherwise.
 */
export function useScrolls(box: React.RefObject<HTMLElement | null>, held?: unknown): boolean {
  const [scrolls, setScrolls] = React.useState(false)
  const measure = React.useCallback(() => {
    if (box.current) setScrolls(canScroll(box.current))
  }, [box])
  React.useLayoutEffect(measure, [measure, held])
  React.useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    for (const child of el.children) observer.observe(child)
    return () => observer.disconnect()
  }, [box, measure, held])
  return scrolls
}

export type ScrollBoxProps = React.HTMLAttributes<HTMLElement> & {
  as?: 'div' | 'pre' | 'section'
  [data: `data-${string}`]: unknown
}

/** A box whose own classes let it scroll, reached by the Tab key only while there is something to scroll to. */
export function ScrollBox({ as: Tag = 'div', children, ...props }: ScrollBoxProps) {
  const box = React.useRef<HTMLElement>(null)
  const scrolls = useScrolls(box, children)
  return (
    <Tag ref={box as React.Ref<never>} tabIndex={scrolls ? 0 : undefined} {...props}>
      {children}
    </Tag>
  )
}
