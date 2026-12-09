'use client'

import { TwoWorlds } from '@/app/(site)/vinaya-process/_components/ProcessLanding'
import { SHIPPING_FRAMES, ShippingDetail } from './ShippingDetail'

/** The harness, as the harness page's Life cycle, full screen and scrolled as it is there, under short words of its own, with Shipping opened in the middle: the
 * camera goes into the Vinaya box and the agents run across the screen (ShippingDetail.tsx), then it comes back out. */
export function LifeCycleOpened({ logoUrl }: { logoUrl: string | null }) {
  return (
    <TwoWorlds
      stages={3}
      logoUrl={logoUrl}
      id='part-harness'
      words={{ tag: 'Harness', title: 'Vinaya harness', line: 'From product to production, in three stages.' }}
      inside={{ frames: SHIPPING_FRAMES.length, draw: (frame) => <ShippingDetail index={frame} /> }}
    />
  )
}
