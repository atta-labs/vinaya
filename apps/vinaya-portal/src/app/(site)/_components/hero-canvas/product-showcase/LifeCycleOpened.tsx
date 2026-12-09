'use client'

import { PART_WORDS } from '../part-words'
import { TwoWorlds } from '@/app/(site)/vinaya-process/_components/ProcessLanding'
import { SHIPPING_FRAMES, ShippingDetail } from './ShippingDetail'

/** The harness, as the harness page's Life cycle, full screen and scrolled as it is there, under short words of its own, with Shipping opened in the middle: the
 * camera goes into the Vinaya box and the agents run across the screen (ShippingDetail.tsx), then it comes back out. */
export function LifeCycleOpened({ logoUrl }: { logoUrl: string | null }) {
  return (
    <TwoWorlds
      stages={3}
      logoUrl={logoUrl}
      id={PART_WORDS.harness.id}
      words={{ tag: PART_WORDS.harness.tag, title: PART_WORDS.harness.title, line: PART_WORDS.harness.line }}
      inside={{ frames: SHIPPING_FRAMES.length, draw: (frame) => <ShippingDetail index={frame} /> }}
    />
  )
}
