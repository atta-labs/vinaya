'use client'

import { ShippingDetail } from '@/app/(site)/_components/hero-canvas/product-showcase/ShippingDetail'
import { TwoWorlds } from '@/app/(site)/vinaya-process/_components/ProcessLanding'

/* one plain sentence for each part of the animation, in the order the camera reaches them */
const CAPTIONS = [
  'Your team decides what to build.',
  'Vinaya plans it, builds it, merges it with the merge switch on, and learns.',
  "Vinaya Brain proposes what's next. You approve; the next plan is better."
] as const

function renderDiagram(progress?: number) {
  return <ShippingDetail progress={progress} />
}

export function HarnessLifeCycle() {
  return (
    <TwoWorlds
      id='three-stages'
      docs='/docs/process#the-three-stages'
      shade={1}
      underSky
      renderMiddle={renderDiagram}
      captions={CAPTIONS}
    />
  )
}
