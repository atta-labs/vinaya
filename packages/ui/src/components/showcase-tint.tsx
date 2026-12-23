'use client'

import { type ComponentProps, createContext, type ReactNode, useContext, useEffect, useRef } from 'react'
import { Frame, FrameFoot, type FrameTint, type FrameTintFrom } from './frame'
import { cn } from '../lib/utils'

/* A showcase panel's tint, handed down to the pieces on it: each piece's band (`ShowcaseElement`) and its curved joins
   take the panel's colour, and every gradient layer inside the panel is lined up with the panel's own, so the wash runs
   on unbroken from the panel's band through the pieces' bands, never restarting in each. */

type Tint = {
  tint?: FrameTint
  tintFrom?: FrameTintFrom
  tintTo?: 'band' | 'black'
  oneBand?: boolean
  /** `false` on a panel with no band at all: its pieces stand on it as cards, each with a soft shadow. */
  framed?: boolean
}

const PanelTint = createContext<Tint>({})

/** How far past its root's box a gradient runs, in px: as far as a curved join reaches out of a band. */
const REACH = 32

/**
 * Lines every gradient layer inside `panel` up with its root's box: the band washed on its own that holds it
 * (`data-tint-root`: a piece and its curved joins), else the panel itself, as one gradient across all of it.
 */
function alignLayers(panel: HTMLElement) {
  const panelBox = panel.getBoundingClientRect()
  for (const layer of panel.querySelectorAll<HTMLElement>('[data-tint-layer]')) {
    const root = layer.closest<HTMLElement>('[data-tint-root]')
    const box = root && panel.contains(root) ? root.getBoundingClientRect() : panelBox
    const at = layer.getBoundingClientRect()
    // a little past the box on every side, so the curved joins just outside it are inside the gradient too
    layer.style.backgroundSize = `${box.width + 2 * REACH}px ${box.height + 2 * REACH}px`
    layer.style.backgroundPosition = `${box.left - REACH - at.left}px ${box.top - REACH - at.top}px`
  }
}

/** Hands the panel's tint to the pieces inside it, and keeps their gradients lined up with the panel's. */
export function ShowcaseTint({ value, children }: { value: Tint; children: ReactNode }) {
  const marker = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!value.tint || value.oneBand) return
    const panel = marker.current?.closest<HTMLElement>('[data-slot=frame]')
    if (!panel) return
    let frame = 0
    const align = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => alignLayers(panel))
    }
    align()
    // the pieces settle in after a moment (a drawer slides in, a piece drifts): line up again as they move
    const settle = [300, 900, 1800].map((ms) => window.setTimeout(align, ms))
    const resize = new ResizeObserver(align)
    resize.observe(panel)
    window.addEventListener('scroll', align, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      for (const t of settle) window.clearTimeout(t)
      resize.disconnect()
      window.removeEventListener('scroll', align)
    }
  }, [value.tint])
  return (
    <PanelTint.Provider value={value}>
      <span ref={marker} hidden />
      {children}
    </PanelTint.Provider>
  )
}

/** A `Frame` that takes the tint of the panel it sits on, unless given its own. */
export function TintedFrame(props: ComponentProps<typeof Frame>) {
  const { oneBand, framed: _framed, ...tint } = useContext(PanelTint)
  // on a one-band panel the band is painted once for the whole panel (`ShowcaseOneBand`): the piece's frame only
  // keeps its place, painted nothing
  // at every size it holds no padding either: the card fills the piece, and the one band runs round the card itself
  if (oneBand)
    return <Frame {...props} texture={undefined} className={cn(props.className, 'bg-transparent p-0 sm:p-0 md:p-0')} />
  return <Frame {...tint} {...props} />
}

/** A `FrameFoot` painted with the tint of the panel it sits on; `alone`, washed over its own box instead. */
export function TintedFoot({
  alone,
  from,
  ...props
}: Omit<ComponentProps<typeof FrameFoot>, 'paint'> & { alone?: boolean; from?: FrameTintFrom }) {
  const { tint, tintFrom = 'top-left', tintTo = 'band', oneBand } = useContext(PanelTint)
  // one band: its smoothed shape makes the joins itself
  if (oneBand) return null
  return <FrameFoot {...props} paint={tint ? { tint, tintFrom: from ?? tintFrom, tintTo, alone } : undefined} />
}
