import { type MockStatisticsState, MockStatisticsBoard } from '@/ui/statistics/mock-statistics'

const STATES: readonly MockStatisticsState[] = ['answers', 'reading', 'empty', 'gap']

/**
 * Statistics on the mock picture, with no Log read. `?state=reading`, `empty` or `gap` shows the board in that state
 * instead of its answers.
 */
export default async function StatisticsDemoPage({ searchParams }: { searchParams: Promise<{ state?: string }> }) {
  const { state } = await searchParams
  const shown = STATES.find((s) => s === state) ?? 'answers'
  return <MockStatisticsBoard state={shown} />
}
