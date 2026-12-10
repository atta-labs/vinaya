'use client'

import { type ReactNode, useRef } from 'react'
import { cn } from '@vinaya/ui'
import { useSeen } from './LandingInteractions'

// The title reveal: a clip-path wipe, left to right, over 1100ms, once the section title's
// top passes 80% of the viewport. Under reduced motion `useSeen` is already true, so the title shows.
// The clip ends half an em past the line on every side, so the last letter's overhang is never cut off.
// `late` holds it back until the line before it has landed, so a title of two lines plays line by line.
export function WipeReveal({ children, late = false }: { children: ReactNode; late?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const seen = useSeen(ref, 0.8)

  return (
    <span
      ref={ref}
      className={cn(
        'block transition-[clip-path] duration-[1100ms] ease-[cubic-bezier(0.2,0.7,0.2,1)] motion-reduce:transition-none',
        late && 'delay-[700ms]',
        seen ? '[clip-path:inset(-0.2em_-0.5em_-0.2em_-0.5em)]' : '[clip-path:inset(-0.2em_100%_-0.2em_-0.5em)]'
      )}
    >
      {children}
    </span>
  )
}
