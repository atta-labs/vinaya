'use client'

import { useEffect, useRef } from 'react'

/* The hero's own sky behind the sections under it (sky-scene.js): pinned to the screen while they pass, so the page
   leaves the hero and stays in the same universe. `box` is the sections' own box: how far it has scrolled, in
   screens, is how far the view has sunk. */

type Sky = { setRunning: (on: boolean) => void; dispose: () => void }

export function SkyBackdrop({
  box,
  density = 1,
  steady = false
}: {
  box: React.RefObject<HTMLElement | null>
  density?: number
  steady?: boolean
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const track = box.current
    if (!canvas || !track) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    let disposed = false
    let sky: Sky | null = null
    let watch: IntersectionObserver | null = null
    /* under reduced motion the view does not move with the page */
    const screens = () => (reduced ? 0 : -track.getBoundingClientRect().top / (window.innerHeight || 1))
    import('./sky-scene').then(({ startSky }) => {
      if (disposed) return
      const started: Sky = startSky(canvas, { screens, reduced, density, steady })
      sky = started
      watch = new IntersectionObserver((entries) => started.setRunning(entries.some((e) => e.isIntersecting)))
      watch.observe(track)
    })
    return () => {
      disposed = true
      watch?.disconnect()
      sky?.dispose()
    }
  }, [box, density, steady])

  return <canvas ref={canvasRef} data-sky aria-hidden className='absolute inset-0 block size-full' />
}
