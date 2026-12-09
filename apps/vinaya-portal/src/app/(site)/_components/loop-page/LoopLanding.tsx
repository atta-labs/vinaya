import { LoopMark } from '../LoopPanel'
import { type LoopKind, loopAccent } from './accent'
import { type PartAuras, type PartLandingContent, PartLanding } from './PartLanding'

/** A review loop's page: the part page (PartLanding), its mark the loop itself, arriving and drawing itself, and its
 * close the other loop, running. */
export interface LoopLandingContent extends Omit<PartLandingContent, 'mark' | 'accent' | 'auras' | 'next'> {
  kind: LoopKind
  docs: string
  next: Omit<PartLandingContent['next'], 'mark' | 'accent'> & { kind: LoopKind; docs: string }
}

/** each loop's auras: no colour shared between the two pages */
const AURAS: Record<LoopKind, PartAuras> = {
  plan: { tones: ['text-chart-5', 'text-chart-2', 'text-ring'], places: ['left', 'right', 'middle'], shape: 1 },
  // teal reads faint against the dark, so the dev page's middle aura is drawn stronger
  dev: {
    tones: ['text-success', 'text-chart-4', 'text-chart-3'],
    places: ['right', 'left', 'middle'],
    shape: 2,
    strong: true
  }
}

export function LoopLanding({ page }: { page: LoopLandingContent }) {
  const { kind, next, ...rest } = page
  return (
    <PartLanding
      page={{
        ...rest,
        mark: <LoopMark kind={kind} arrive />,
        accent: loopAccent(kind),
        auras: AURAS[kind],
        next: { ...next, mark: <LoopMark kind={next.kind} running />, accent: loopAccent(next.kind) }
      }}
    />
  )
}
