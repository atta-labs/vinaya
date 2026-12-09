'use client'

import { SHIPPING_FRAMES, ShippingDetail } from '@/app/(site)/_components/hero-canvas/product-showcase/ShippingDetail'
import { TwoWorlds } from '@/app/(site)/vinaya-process/_components/ProcessLanding'

/** The harness page's Life cycle, with Shipping opened in the middle: the camera goes into the Vinaya box, its agents
 * run across the screen (ShippingDetail.tsx), then it comes back out. A client component, since what Shipping draws
 * is a function. */
export function HarnessLifeCycle({ logoUrl }: { logoUrl: string | null }) {
  return (
    <TwoWorlds
      id='three-stages'
      stages={3}
      logoUrl={logoUrl}
      docs='/docs/process#the-three-stages'
      shade={1}
      inside={{ frames: SHIPPING_FRAMES.length, draw: (frame) => <ShippingDetail index={frame} /> }}
    />
  )
}
