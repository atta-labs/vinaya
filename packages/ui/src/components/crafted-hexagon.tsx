'use client'

import { useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../lib/utils'
import { EngravedMark, type Engraving } from './engraved-mark'

// The hexagon of a switch cut into the material under it, with the logo's own engraving and fire, for a mark this small:
// the groove is wider and deeper for its size than the logo's, so its two walls still read.

/** The whole hexagon, for one about 32px wide; it starts mid-edge, so its ends meet flat. */
const WHOLE: Engraving = {
  size: 512,
  depth: 15,
  strokes: [{ d: 'M353 88L450 144V368L256 480L62 368V144L256 32Z', width: 58, delay: 0, duration: 0.63 }]
}
/** Its right half, for one about 48px wide. */
const RIGHT: Engraving = {
  size: 512,
  depth: 11,
  strokes: [{ d: 'M256 32L450 144V368L256 480', width: 48, delay: 0, duration: 0.63 }]
}

/** The wait before a fire of its own, in ms: at least this long, and up to as long again. */
const REST_MS = 6000

export interface CraftedHexagonProps {
  /** Only the right half, cut off clean at the middle. */
  half?: boolean
  /** Pointed at or focused: a fire runs through the groove once each time this turns on. */
  hot?: boolean
  /** Take fire on its own too, now and then, while it is on screen. */
  restless?: boolean
  /** Its size and its place. */
  className?: string
}

/** A hexagon engraved in the material under it, the groove catching fire when it is pointed at. */
export function CraftedHexagon({ half = false, hot = false, restless = false, className }: CraftedHexagonProps) {
  const box = useRef<HTMLSpanElement>(null)
  const shown = useInView(box)
  const reduce = useReducedMotion() === true
  const [fire, setFire] = useState(false)

  useEffect(() => {
    if (hot) setFire(true)
  }, [hot])

  useEffect(() => {
    if (!restless || !shown || reduce || fire) return
    const timer = window.setTimeout(() => setFire(true), REST_MS * (1 + Math.random()))
    return () => window.clearTimeout(timer)
  }, [restless, shown, reduce, fire])

  return (
    <span ref={box} aria-hidden className={cn('block', half && '[clip-path:inset(-50%_-50%_-50%_50%)]', className)}>
      <EngravedMark engraving={half ? RIGHT : WHOLE} carved fire={fire} onCold={() => setFire(false)} />
    </span>
  )
}
