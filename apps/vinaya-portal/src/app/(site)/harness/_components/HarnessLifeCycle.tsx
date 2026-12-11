'use client'

import { ShippingDetail } from '@/app/(site)/_components/hero-canvas/product-showcase/ShippingDetail'
import { TwoWorlds } from '@/app/(site)/vinaya-process/_components/ProcessLanding'

function renderDiagram(progress?: number) {
  return <ShippingDetail progress={progress} />
}

export function HarnessLifeCycle() {
  return (
    <TwoWorlds
      id='three-stages'
      stages={3}
      docs='/docs/process#the-three-stages'
      shade={1}
      renderMiddle={renderDiagram}
    />
  )
}
