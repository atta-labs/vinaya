'use client'

import { cn } from '@vinaya/ui'
import { type ReactNode, useRef } from 'react'
import '../hero-canvas/hero-core.css'
import { usePlay } from '../hero-canvas/LetterText'

/** A box whose words (LetterText) play the first time it is well in view, as the landing's sections do. */
export function Play({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  usePlay(ref)
  return (
    <div ref={ref} className={cn(className)}>
      {children}
    </div>
  )
}
