import type { Metadata } from 'next'
import { isStatisticsAnswerId, STATISTICS_ANSWER_IDS } from '@vinaya/statistics'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { LiveStatistics } from '../../_components/LiveStatistics'

type Params = { params: Promise<{ answer: string }> }

export const metadata: Metadata = { title: 'Statistics · Vinaya Brain' }

export const dynamicParams = false

export function generateStaticParams() {
  return STATISTICS_ANSWER_IDS.map((answer) => ({ answer }))
}

/** One Statistics answer opened: its table and the runs behind each key. An unknown answer is not found. */
export default async function LiveStatisticsAnswerPage({ params }: Params) {
  const { answer } = await params
  if (!isStatisticsAnswerId(answer)) notFound()
  return (
    <Suspense>
      <LiveStatistics answer={answer} />
    </Suspense>
  )
}
