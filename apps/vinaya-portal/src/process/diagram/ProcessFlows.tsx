'use client'

import type { FlowKey } from '../types'
import { ProcessDiagram } from './ProcessDiagram'

/**
 * The five still diagrams: one per flow, each drawing only its own part, and the whole process with every flow.
 * They are not separate drawings. Each is `ProcessDiagram` with its own `drawn`, so every layer in them (the upstream
 * cards, the Architect and Planners, the dev-review loop, the runtimes, the gates, closure, retrospecting, the
 * Improver, the Log and the Brain) is the one component in `stages.tsx`: change a layer there and it changes in every
 * diagram that draws it. Nothing in them is picked or played; they are pictures.
 */

export const FLOW_NAMES: Record<FlowKey, string> = {
  feature: 'Deploy complex work',
  medium: 'Deploy medium work',
  backlog: 'Deploy backlog issues',
  hot: 'Deploy a vibe issue'
}

/** A flow's own diagram: what it never passes is left out. `scale` overrides the size where room is short. */
export function FlowOnlyDiagram({ flow, scale }: { flow: FlowKey; scale?: number }) {
  return <ProcessDiagram drawn={flow} scale={scale} />
}

/** Every flow on one diagram. */
export function WholeProcessDiagram() {
  return <ProcessDiagram drawn='all' />
}
