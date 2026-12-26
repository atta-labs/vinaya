import type { Metadata } from 'next'
import { Suspense } from 'react'
import { LiveStatistics } from '../_components/LiveStatistics'

export const metadata: Metadata = {
  title: 'Statistics · Vinaya Brain',
  description: "What Vinaya's own Log adds up to: eleven answers about the runs its agents made."
}

/** Statistics on the live Log. The period and the project are kept in the page address. */
export default function LiveStatisticsPage() {
  return (
    <Suspense>
      <LiveStatistics />
    </Suspense>
  )
}
