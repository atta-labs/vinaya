'use client'

import { type ReactNode, useRef } from 'react'
import { SkyBackdrop } from './SkyBackdrop'

/* One sky under a stretch of the page (sky-scene.js): pinned to the screen behind everything inside, so the hero and
   the sections after it stand in the same universe, with no join between them. What is inside paints no background of
   its own (the hero's `skyUnder` timeline, the sections' `sky`). */
/** `density`: the share of the sky's points shown, 1 for the landing, less for a quieter page. */
export function SkyPage({ children, density = 1 }: { children: ReactNode; density?: number }) {
  const box = useRef<HTMLDivElement>(null)
  return (
    // clipped to its own stretch: once the page ends, the pinned sky would otherwise hang a screen below it, over
    // whatever comes next (the footer); `clip`, not `hidden`, so the sky stays pinned
    // `isolate` keeps the sky above this page's own background and below everything on it; it never takes a click
    <div ref={box} className='relative isolate overflow-clip bg-background'>
      <div className='pointer-events-none sticky top-0 -z-10 -mb-[100dvh] h-dvh'>
        <SkyBackdrop box={box} density={density} />
      </div>
      {children}
    </div>
  )
}
