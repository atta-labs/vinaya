'use client'

import type { ReactNode } from 'react'
import { VinayaHeroEmblem } from '@/app/(site)/_components/hero-canvas/VinayaHeroEmblem'
import { HARNESS_TIMELINE } from '@/app/(site)/_components/hero-canvas/hero-timeline'

/* The Harness page's other opening screen (`/harness?hero=3d`), kept to compare: the landing's own scene
   (VinayaHeroEmblem), the harness standing on the fabric with no loop round it (HARNESS_TIMELINE holds it there), under
   the page's head. The scene keeps the harness under the buttons (`data-hero-h1b`). */
export function HarnessSceneHero({ head }: { head: ReactNode }) {
  return (
    <VinayaHeroEmblem
      timeline={HARNESS_TIMELINE}
      copy={
        <div className='pointer-events-none absolute inset-x-0 top-0 z-2 mx-auto flex w-full max-w-5xl flex-col px-6 pt-24'>
          {head}
        </div>
      }
    />
  )
}
