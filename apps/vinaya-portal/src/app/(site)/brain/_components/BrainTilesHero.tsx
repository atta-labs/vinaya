'use client'

import type { ReactNode } from 'react'
import {
  FINDINGS_ENGRAVING,
  MISSION_CONTROL_ENGRAVING,
  PROPOSALS_ENGRAVING,
  STATISTICS_ENGRAVING
} from '@/app/(site)/_components/engravings'
import { BRAIN_PARTS, type BrainPart, brainPartHref } from '@/app/(site)/_components/site-pages'
import { TilesShell } from '@/app/(site)/_components/hero-tiles/TilesShell'
import { TilesStage } from '@/app/(site)/_components/hero-tiles/TilesStage'
import { weighsOf } from '@/app/(site)/_components/hero-tiles/tiles-place'
import type { TileDetail, TilesConfig } from '@/app/(site)/_components/hero-tiles/tiles-scene'

/* each part's own icon, engraved under its name */
const DETAILS: Record<BrainPart['id'], TileDetail> = {
  'mission-control': { kind: 'engraving', engraving: MISSION_CONTROL_ENGRAVING },
  statistics: { kind: 'engraving', engraving: STATISTICS_ENGRAVING },
  findings: { kind: 'engraving', engraving: FINDINGS_ENGRAVING },
  proposals: { kind: 'engraving', engraving: PROPOSALS_ENGRAVING }
}

/* the Brain's four parts, and one fire that comes in from the left, lights each in turn and ends on the
   last; a part that is not built yet is marked planned. Each leads to its part's own page */
export const PARTS: TilesConfig = {
  tiles: BRAIN_PARTS.map((part) => ({
    word: part.verb,
    label: part.name,
    detail: DETAILS[part.id],
    planned: !part.built,
    link: { href: brainPartHref(part), name: part.name }
  })),
  opening: { mark: 'brain' },
  enters: true
}

const weighs = weighsOf(PARTS)

const STORY = `A metal tile with the Brain mark breaks into four tiles, and one fire runs through them in order: ${BRAIN_PARTS.map(
  ({ verb, name, built }) => `${verb}, ${name}${built ? '' : ', planned'}.`
).join(' ')}`

/**
 * The Brain page's opening screen as one piece of metal that becomes the Brain's four parts: under the page's head, a
 * hexagon with the Brain mark breaks into See, Measure, Learn and Improve (TilesStage), each a link to its part's
 * own page once the fire has finished it. It is one screen tall (TilesShell), and the next section follows.
 */
export function BrainTilesHero({ shade, head }: { shade: boolean | number; head: ReactNode }) {
  return (
    <TilesShell aria-labelledby='brain-hero-title' shade={shade} head={head}>
      <TilesStage config={PARTS} label={STORY} weighs={weighs} />
    </TilesShell>
  )
}
