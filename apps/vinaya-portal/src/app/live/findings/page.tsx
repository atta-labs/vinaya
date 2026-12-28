import { LiveFindings } from '@vinaya/ui'
import type { Metadata } from 'next'
import { Suspense } from 'react'
import { LIVE_FINDINGS_PERIODS, LIVE_FINDINGS_ROUTE } from '@/lib/live/wire'

export const metadata: Metadata = {
  title: 'Findings · Vinaya Brain',
  description: "What happens again in Vinaya's own Log, and the time it costs."
}

/** Findings on the live Log. The period and the opened finding are kept in the page address. */
export default function LiveFindingsPage() {
  return (
    <Suspense>
      <LiveFindings endpoint={LIVE_FINDINGS_ROUTE} periods={LIVE_FINDINGS_PERIODS} decisions={false} />
    </Suspense>
  )
}
