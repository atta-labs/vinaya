import { Suspense } from 'react'
import { LiveStatisticsBoard } from '@/ui/statistics/live-statistics'

/**
 * Statistics: the twelve answers over the chosen repository's runs, read from its Log by the Brain's server. The period
 * and the process are the board's own filters, kept in the page address with the header's repository.
 */
export default function StatisticsPage() {
  return (
    <Suspense>
      <LiveStatisticsBoard />
    </Suspense>
  )
}
