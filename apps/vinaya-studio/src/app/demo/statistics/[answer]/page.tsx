import { StatisticsAnswerRoute } from '@/ui/statistics/answer-route'

/** One Statistics answer of the demo Log, on the same view: `/demo/statistics/<answer>`. */
export default function DemoStatisticsAnswerPage({ params }: { params: Promise<{ answer: string }> }) {
  return StatisticsAnswerRoute({ params })
}
