'use client'

import { useEffect, useRef } from 'react'

/* The landing's universe and fabric behind the Brain page's hero (brain-sky.js): the flow of points above, the sheet
   below, the pointer's light on it. It takes no clicks; under reduced motion it draws one still frame. */

type Sky = { setRunning: (on: boolean) => void; dispose: () => void }

export function BrainSky() {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    let disposed = false
    let sky: Sky | null = null
    let watch: IntersectionObserver | null = null
    import('./brain-sky').then(({ startBrainSky }) => {
      if (disposed) return
      const started: Sky = startBrainSky(canvas, { reduced })
      sky = started
      watch = new IntersectionObserver((entries) => started.setRunning(entries.some((e) => e.isIntersecting)))
      watch.observe(canvas)
    })
    return () => {
      disposed = true
      watch?.disconnect()
      sky?.dispose()
    }
  }, [])

  return <canvas ref={canvasRef} aria-hidden className='pointer-events-none absolute inset-0 z-0 block size-full' />
}
