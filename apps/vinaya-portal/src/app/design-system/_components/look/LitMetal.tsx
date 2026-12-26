'use client'

import { TilesShell } from '@/app/(site)/_components/hero-tiles/TilesShell'
import { TilesStage } from '@/app/(site)/_components/hero-tiles/TilesStage'
import { weighsOf } from '@/app/(site)/_components/hero-tiles/tiles-place'
import { STEPS } from '@/app/(site)/harness/_components/HarnessTilesHero'

const weighs = weighsOf(STEPS)

/** The tiles that open the Harness page, on that page's own stage and shell, only as tall as they need. */
export function LitMetal() {
  return (
    <TilesShell head={null} className='min-h-0 overflow-hidden rounded-3xl border border-border'>
      <TilesStage
        config={STEPS}
        label='The four metal tiles that open the Harness page: Plan, Build, Review and Merge.'
        weighs={weighs}
      />
    </TilesShell>
  )
}
