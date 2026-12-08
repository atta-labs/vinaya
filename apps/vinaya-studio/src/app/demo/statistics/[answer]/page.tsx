import { isStatisticsAnswerId } from '@vinaya/statistics'
import { notFound } from 'next/navigation'
import { MockStatisticsAnswer } from '@/ui/statistics/mock-statistics'

/** One mock answer opened, under its question id: `/demo/statistics/q1` … `/demo/statistics/confidence`. */
export default async function StatisticsDemoAnswerPage({ params }: { params: Promise<{ answer: string }> }) {
  const { answer } = await params
  if (!isStatisticsAnswerId(answer)) notFound()
  return <MockStatisticsAnswer id={answer} />
}
