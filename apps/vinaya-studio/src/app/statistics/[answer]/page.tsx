import { StatisticsAnswerRoute } from '@/ui/statistics/answer-route'

/** One Statistics answer opened at `/statistics/<answer>`. */
export default function StatisticsAnswerPage({ params }: { params: Promise<{ answer: string }> }) {
  return StatisticsAnswerRoute({ params })
}
