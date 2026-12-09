'use client'

import { useEffect, useState } from 'react'
import { useReducedMotion } from '../../landing/LandingInteractions'

/** A frame counter that runs 0..total-1 every `ms` and wraps; stuck on the last frame under reduced motion. */
export function useClock(total: number, ms: number): number {
  const reduced = useReducedMotion()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (reduced) return
    const id = window.setInterval(() => setTick((t) => (t + 1) % total), ms)
    return () => window.clearInterval(id)
  }, [reduced, total, ms])
  return reduced ? total - 1 : tick
}
