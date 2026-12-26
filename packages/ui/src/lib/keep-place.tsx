'use client'

import * as React from 'react'
import { cn } from '../lib/utils'

/**
 * Keeps the reader's place when what a retry button stood on is replaced by what it asked for. While `pending` the button
 * stays; when it goes and takes the focus with it, the focus lands here, so the next Tab goes on from this spot and not
 * from the top of the page. A reader who has moved on meanwhile is left alone.
 */
export function KeepPlace({
  pending,
  className,
  children,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, 'tabIndex'> & { pending: boolean }) {
  const box = React.useRef<HTMLDivElement>(null)
  const was = React.useRef(pending)
  React.useEffect(() => {
    const ended = was.current && !pending
    was.current = pending
    const page = box.current?.ownerDocument
    if (ended && page && (page.activeElement === null || page.activeElement === page.body))
      box.current?.focus({ preventScroll: true })
  }, [pending])
  return (
    <div
      ref={box}
      data-slot='keep-place'
      tabIndex={-1}
      className={cn('flex flex-1 flex-col -outline-offset-2', className)}
      {...props}
    >
      {children}
    </div>
  )
}
