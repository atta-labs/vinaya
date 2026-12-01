'use client'

import { useEffect, useRef, useState } from 'react'
import { VinayaPresentation } from './VinayaPresentation'

/* The portal test's other side (the hero's `portal` option): once the dive the Discover button asked for has crossed
   the tunnel, the presentation opens over the scene (VinayaPresentation.tsx). hero-scene.js writes how far the crossing
   has played on the viewport (`data-hero-arrive`, 0..1); the moment it reaches 1 the presentation opens. Closing it
   clears the viewport's `data-hero-discover`, and the dive plays back out to the hero. */

export function HeroArrival() {
  const rootRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const viewport = rootRef.current?.closest<HTMLElement>('[data-hero-viewport]')
    if (!viewport) return
    viewportRef.current = viewport
    let landed = false
    const watch = new MutationObserver(() => {
      const arrive = Number(viewport.dataset.heroArrive ?? 0)
      if (arrive < 1) {
        landed = false
        return
      }
      if (landed || viewport.dataset.heroDiscover !== 'on') return
      landed = true
      setOpen(true)
    })
    watch.observe(viewport, { attributes: true, attributeFilter: ['data-hero-arrive'] })
    return () => watch.disconnect()
  }, [])

  return (
    <div ref={rootRef} className='contents'>
      <VinayaPresentation
        open={open}
        onClose={() => {
          setOpen(false)
          if (viewportRef.current) viewportRef.current.dataset.heroDiscover = 'off'
        }}
      />
    </div>
  )
}
