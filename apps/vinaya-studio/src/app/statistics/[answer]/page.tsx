import { isStatisticsAnswerId } from '@vinaya/statistics'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { LiveStatisticsAnswer } from '@/ui/statistics/live-statistics'

/** One Statistics answer opened: its per-key table and the runs behind each key. An unknown answer is not found. */
export default async function StatisticsAnswerRoute({ params }: { params: Promise<{ answer: string }> }) {
  const { answer } = await params
  if (!isStatisticsAnswerId(answer)) notFound()
  return (
    <Suspense>
      <LiveStatisticsAnswer id={answer} />
    </Suspense>
  )
}
