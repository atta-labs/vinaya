'use client'

import { useEffect, useRef, useState } from 'react'
import { cn } from '@vinaya/ui'
import { DiagramFrame, DrawnContext, Linked } from './links'
import type { Drawn } from './nodes'
import { Observability, StageExecuting, StageImprovement, StageThinking, StageUpstream } from './stages'

/** The narrowest width a still diagram lays out at: below it, cards would crush, so the diagram shrinks instead.
 * The whole process sets the loop and hot mode side by side, so it needs the width a desktop gives it. */
const stillMinWidth = (drawn: Drawn) => (drawn === 'all' ? 1140 : 760)

/**
 * A still diagram's scale: its set scale while the room allows, smaller when the room is narrower than the
 * diagram's minimum width at that scale, so it always lays out at least its minimum width. Measured from the
 * element's parent, the width the diagram is given.
 */
function useFitScale(box: React.RefObject<HTMLDivElement | null>, scale: number, minWidth: number) {
  const [fit, setFit] = useState(scale)
  useEffect(() => {
    const parent = box.current?.parentElement
    if (!parent) return
    const measure = () => setFit(Math.min(scale, parent.clientWidth / minWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [box, scale, minWidth])
  return fit
}

/**
 * A still diagram on a scrolling page lights as the reader reaches it: every frame, the stages and each card in them,
 * is marked `data-active` once its top has passed a line two thirds down the reader's view, and stays lit below it,
 * so what has been read stays lit and scrolling back up un-lights in reverse. The root carries `data-scroll` while
 * this runs; unlit frames are dimmed by `DiagramContainer`. Under reduced motion nothing is marked, so all reads lit.
 * The view is the nearest ancestor that really scrolls.
 */
function useActiveFrames(box: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = box.current
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // The ancestor that really scrolls vertically: an `overflow-x` wrapper reads as `overflow-y: auto` but never scrolls.
    let view: HTMLElement | null = el.parentElement
    while (view && !(/(auto|scroll)/.test(getComputedStyle(view).overflowY) && view.scrollHeight > view.clientHeight))
      view = view.parentElement
    let frame = 0
    const check = () => {
      frame = 0
      const rect = view ? view.getBoundingClientRect() : { top: 0, height: window.innerHeight }
      const line = rect.top + (rect.height * 2) / 3
      for (const node of el.querySelectorAll<HTMLElement>('[data-node]'))
        node.toggleAttribute('data-active', node.getBoundingClientRect().top <= line)
    }
    const on = () => {
      if (!frame) frame = requestAnimationFrame(check)
    }
    el.setAttribute('data-scroll', '')
    check()
    // Scroll events do not bubble; captured on the document, any scroller's reach here.
    document.addEventListener('scroll', on, { capture: true, passive: true })
    window.addEventListener('resize', on)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('scroll', on, { capture: true })
      window.removeEventListener('resize', on)
      el.removeAttribute('data-scroll')
      for (const node of el.querySelectorAll<HTMLElement>('[data-active]')) node.removeAttribute('data-active')
    }
  }, [box])
}

/**
 * One flow's part of the process, or all of it, as a still picture at its natural size: the stage components stacked in
 * order, then the Log and the Brain side by side under them. Arrows are react-archer relations (`links.tsx`); the ones
 * into observability end at the flow's right edge.
 */
export function ProcessDiagram({
  drawn,
  scale = 1.35
}: {
  drawn: Drawn
  /** The whole diagram's scale (CSS zoom), text included: enlarged by default so its small type reads. */
  scale?: number
}) {
  const root = useRef<HTMLDivElement>(null)
  const shown = useFitScale(root, scale, stillMinWidth(drawn))
  useActiveFrames(root)
  return (
    <DrawnContext value={drawn}>
      {/* The diagram sits in a box whose width its content cannot push (inline-size containment), so the fit scale is
          measured from the room the page gives, not from the diagram itself. */}
      <div className='w-full min-w-0 [contain:inline-size]'>
        {/* The diagram's own line height, as a ratio of each text size: a page that sets a large fixed line height (the
            docs' prose) must not spread its small type. */}
        <div
          className='grid grid-rows-[auto_auto] bg-background leading-normal'
          ref={root}
          style={shown === 1 ? undefined : { zoom: shown }}
        >
          <div className='min-w-0'>
            <DiagramFrame
              zoom={shown}
              className={cn(
                'relative grid content-start gap-12 py-4 pl-10 pr-6',
                drawn === 'all' ? 'min-w-[1140px]' : 'min-w-[760px]'
              )}
            >
              <StageUpstream drawn={drawn} />
              <StageThinking drawn={drawn} />
              <StageExecuting drawn={drawn} />
              <StageImprovement drawn={drawn} />
              <Linked id='observe'>
                <div data-node='observe' aria-hidden className='pointer-events-none absolute inset-y-4 right-0 w-px' />
              </Linked>
            </DiagramFrame>
          </div>
          <Observability drawn={drawn} />
        </div>
      </div>
    </DrawnContext>
  )
}
