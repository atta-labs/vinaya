import { LiveConfiguration } from '@vinaya/ui'
import type { Metadata } from 'next'
import { Suspense } from 'react'
import { LIVE_CONFIGURATION_ROUTE } from '@/lib/live/wire'

export const metadata: Metadata = {
  title: 'Configuration · Vinaya Brain',
  description: "Every setting of Vinaya in plain words, with the value Vinaya's own team uses."
}

/** The Brain's Configuration screen on Vinaya's own repository. The open part is kept in the page address. */
export default function LiveConfigurationPage() {
  return (
    <Suspense>
      <LiveConfiguration endpoint={LIVE_CONFIGURATION_ROUTE} visitor />
    </Suspense>
  )
}
