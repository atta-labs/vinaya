'use client'

import { cn } from '@vinaya/ui'
import { type ReactNode, useEffect, useRef } from 'react'

/** How near an edge of the column the marked row may come before the column moves, in px. */
const ROOM = 40

/**
 * A column beside the page: it stays under the bar (3.5rem) while the page scrolls, no taller than the window
 * below it, and scrolls inside itself when its list is longer. Its foot fades, so a longer list shows that it goes on.
 * The row being read is kept in sight.
 */
export function SideColumn({
  at,
  className,
  children
}: {
  /** What is being read: when it changes, its row is brought into sight. */
  at: string
  className?: string
  children: ReactNode
}) {
  const column = useRef<HTMLDivElement>(null)
  // on each new `at`
  useEffect(() => {
    const box = column.current
    // the deepest marked row stands after the page it belongs to; one hidden at this width has no box to bring into sight
    const row = [...(box?.querySelectorAll('[aria-current]') ?? [])]
      .filter((each) => each.getClientRects().length > 0)
      .at(-1)
    if (!box?.clientHeight || !row) return
    const edge = box.getBoundingClientRect()
    const { top, bottom } = row.getBoundingClientRect()
    // only the column moves: `scrollIntoView` would move the page too
    if (top < edge.top + ROOM) box.scrollTop -= edge.top + ROOM - top
    else if (bottom > edge.bottom - ROOM) box.scrollTop += bottom - edge.bottom + ROOM
  }, [at])
  return (
    <div
      ref={column}
      className={cn(
        'sticky top-14 hidden max-h-[calc(100dvh-3.5rem)] w-64 shrink-0 scroll-py-8 self-start overflow-y-auto',
        className
      )}
    >
      {children}
      <div
        aria-hidden
        className='pointer-events-none sticky bottom-0 -mt-6 h-6 bg-linear-to-t from-background to-transparent'
      />
    </div>
  )
}
