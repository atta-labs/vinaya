import { LoopMark } from '../LoopPanel'
import type { LoopKind } from './loop-kind'
import { type PartAuras, type PartLandingContent, PartLanding } from './PartLanding'

/** A review loop's page: the part page (PartLanding), its mark the loop itself, arriving and drawing itself, and its
 * close the other loop, running. */
export interface LoopLandingContent extends Omit<PartLandingContent, 'mark' | 'auras' | 'next'> {
  kind: LoopKind
  docs: string
  next: Omit<PartLandingContent['next'], 'mark'> & { kind: LoopKind; docs: string }
}

/** each loop's auras: the site's one accent, in its own places and shape */
const AURAS: Record<LoopKind, PartAuras> = {
  plan: { tones: ['text-ring'], places: ['left', 'right', 'middle'], shape: 1 },
  dev: {
    tones: ['text-ring'],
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
        auras: AURAS[kind],
        next: { ...next, mark: <LoopMark kind={next.kind} running /> }
      }}
    />
  )
}
