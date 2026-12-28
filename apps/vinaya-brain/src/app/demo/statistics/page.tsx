import { Suspense } from 'react'
import { LiveStatisticsBoard } from '@/ui/statistics/live-statistics'

/**
 * Statistics on the demo Log: the same board, reading the made-up Log the Brain's server writes at launch through the
 * same collect, answers and translation every real repository goes through. Only the Log is made up.
 */
export default function DemoStatisticsPage() {
  return (
    <Suspense>
      <LiveStatisticsBoard />
    </Suspense>
  )
}
