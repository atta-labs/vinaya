'use client'

import { useEffect, useRef } from 'react'

/* The landing's universe and fabric behind where the Brain runs (HowItLearns.tsx, brain-sky.js): the flow of points above, the sheet
   below, the pointer's light on it. It takes no clicks; under reduced motion it draws one still frame. */

type Sky = { setRunning: (on: boolean) => void; dispose: () => void }

/** `view`, when given, turns the view round: 0 a half turn away from the Brain, 1 the plain view facing it.
 * `bareOnPhone` draws only the floating energy on a narrow screen, with no fabric and no Brain. */
export function BrainSky({
  view,
  brain,
  bareOnPhone = false
}: {
  view?: () => number
  brain?: () => boolean
  bareOnPhone?: boolean
} = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const bare = bareOnPhone && !matchMedia('(min-width: 48rem)').matches
    let disposed = false
    let sky: Sky | null = null
    let watch: IntersectionObserver | null = null
    import('./brain-sky').then(({ startBrainSky }) => {
      if (disposed) return
      const started: Sky = startBrainSky(canvas, { reduced, view, brain, bare })
      sky = started
      // the sky fades in once its first frame is on the canvas
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!disposed) canvas.dataset.on = 'on'
        })
      )
      watch = new IntersectionObserver((entries) => started.setRunning(entries.some((e) => e.isIntersecting)))
      watch.observe(canvas)
    })
    return () => {
      disposed = true
      watch?.disconnect()
      sky?.dispose()
    }
  }, [view, brain, bareOnPhone])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      data-on='off'
      className='pointer-events-none absolute inset-0 z-0 block size-full opacity-0 transition-opacity duration-1600 ease-out data-[on=on]:opacity-100 motion-reduce:opacity-100'
    />
  )
}
