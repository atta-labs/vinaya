'use client'

import { createContext, type ReactNode, use, useEffect, useMemo, useState } from 'react'
import { ArcherContainer, ArcherElement } from 'react-archer'
import { bandById, type DiagramTone, type Drawn, edges, nodes, shows } from './nodes'

/**
 * Arrows on react-archer. The diagram provides what it draws through context;
 * every card and stage frame wraps itself in `Linked`, which derives its
 * outgoing relations from the edge list: anchors from the edge's sides, line
 * style from its shape, arrowhead colour from the theme token resolved at mount.
 */
type RelationType = NonNullable<React.ComponentProps<typeof ArcherElement>['relations']>[number]

/** What the diagram draws, for the arrows and for the cards that show a flow's own run. */
export const DrawnContext = createContext<Drawn>('all')
/** True inside a `DiagramFrame`: only there can an element carry arrows. */
const FrameContext = createContext(false)

export function DiagramFrame({
  className,
  children,
  zoom = 1
}: {
  className?: string
  children: ReactNode
  /** The CSS zoom the frame is drawn at: react-archer measures in screen pixels, so its arrow layer takes the inverse. */
  zoom?: number
}) {
  // A frame inside a dialog is measured while the dialog is still zooming in, and react-archer only
  // re-measures on a window resize. So: a short burst of resize events after mount, and one on every
  // animation that ends anywhere on the page (the dialog's zoom included).
  useEffect(() => {
    const remeasure = () => window.dispatchEvent(new Event('resize'))
    const id = setInterval(remeasure, 200)
    const stop = setTimeout(() => clearInterval(id), 2200)
    document.addEventListener('animationend', remeasure)
    document.addEventListener('transitionend', remeasure)
    return () => {
      clearInterval(id)
      clearTimeout(stop)
      document.removeEventListener('animationend', remeasure)
      document.removeEventListener('transitionend', remeasure)
    }
  }, [])
  return (
    <FrameContext value={true}>
      <ArcherContainer
        className='relative'
        strokeColor='currentColor'
        strokeWidth={1.4}
        offset={2}
        endShape={{ arrow: { arrowLength: 5, arrowThickness: 5 } }}
        svgContainerStyle={zoom === 1 ? { zIndex: 1 } : { zIndex: 1, zoom: 1 / zoom }}
      >
        {/* react-archer renders its own inner wrapper; the layout lives on this element, not on the container */}
        <div className={className}>{children}</div>
      </ArcherContainer>
    </FrameContext>
  )
}

/** An arrow's colour, the same as the frames it joins: the ring at 70% for every stage arrow (no stage hue), muted for
 * the arrows into the Log and the Brain. */
const toneColor = (t: DiagramTone) =>
  t === 'neutral' ? 'var(--muted-foreground)' : 'color-mix(in oklab, var(--ring) 70%, transparent)'

/** Resolves a theme token to the colour string the browser computed for it, so SVG attributes can take it. */
function useResolvedTones(): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>({})
  useEffect(() => {
    const probe = document.createElement('span')
    document.body.appendChild(probe)
    const out: Record<string, string> = {}
    for (const t of ['think', 'exec', 'retro', 'hot', 'log', 'product', 'neutral'] as DiagramTone[]) {
      probe.style.color = toneColor(t)
      out[t] = getComputedStyle(probe).color
    }
    probe.remove()
    setMap(out)
  }, [])
  return map
}

/** Relations leaving `id` in what is drawn, ready for `ArcherElement`. */
function useRelations(id: string): RelationType[] {
  const drawn = use(DrawnContext)
  const tones = useResolvedTones()
  return useMemo(() => {
    const out: RelationType[] = []
    for (const e of edges) {
      if (e.from !== id || !shows(e, drawn)) continue
      const tone: DiagramTone = e.tone ?? nodes[e.to]?.tone ?? bandById[e.to]?.tone ?? 'neutral'
      out.push({
        targetId: e.to,
        sourceAnchor: e.fromSide ?? 'bottom',
        targetAnchor: e.toSide ?? 'top',
        className: 'diagram-edge',
        style: {
          strokeColor: tones[tone],
          strokeWidth: 1.4,
          strokeDasharray: e.dashed ? '4 4' : undefined,
          lineStyle: e.shape === 'straight' ? 'straight' : e.dashed ? 'angle' : 'curve'
        }
      })
    }
    return out
  }, [id, drawn, tones])
}

/** Wraps one element that arrows can leave from or land on. Outside a `DiagramFrame` it is transparent. */
export function Linked({ id, children }: { id: string; children: React.ReactElement }) {
  const relations = useRelations(id)
  const inFrame = use(FrameContext)
  if (!inFrame) return children
  return (
    <ArcherElement id={id} relations={relations}>
      {children}
    </ArcherElement>
  )
}
