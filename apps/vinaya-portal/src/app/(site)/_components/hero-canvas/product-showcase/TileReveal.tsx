'use client'

import { cn } from '@vinaya/ui'
import type { ReactNode } from 'react'

/** A bento tile's picture that shows only part of what it holds, and slides slowly to show more while the pointer is
 * on the tile (the tile is the `group`), sliding back when it leaves. `reveal` is the hover class that moves it, as a
 * whole literal (`group-hover:-translate-y-48`), so the styles are generated for it. Still under reduced motion. */
export function TileReveal({
  reveal,
  className,
  children
}: {
  reveal: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className='h-full overflow-hidden'>
      <div
        className={cn(
          'transition-transform duration-[1800ms] ease-in-out motion-reduce:transition-none',
          reveal,
          className
        )}
      >
        {children}
      </div>
    </div>
  )
}
