'use client'

import { useEffect, useRef } from 'react'

/* The faint field of firing neurons behind the Brain page's hero (neuron-field.js). It sits under the hero's words,
   takes no clicks, stays at low opacity and fades further on a phone; under reduced motion it draws one still
   frame. */

type Field = { setRunning: (on: boolean) => void; dispose: () => void }

export function NeuronBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    let disposed = false
    let field: Field | null = null
    let watch: IntersectionObserver | null = null
    import('./neuron-field').then(({ startNeuronField }) => {
      if (disposed) return
      const started: Field = startNeuronField(canvas, { reduced })
      field = started
      watch = new IntersectionObserver((entries) => started.setRunning(entries.some((e) => e.isIntersecting)))
      watch.observe(canvas)
    })
    return () => {
      disposed = true
      watch?.disconnect()
      field?.dispose()
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className='pointer-events-none absolute inset-0 z-0 block size-full opacity-20 sm:opacity-40'
    />
  )
}
