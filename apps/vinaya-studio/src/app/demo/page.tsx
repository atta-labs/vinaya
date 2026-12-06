import { MockMissionControlBoard } from '@/ui/mission-control/mock-board'

/**
 * Mission Control on the mock engine: five made-up tasks playing by themselves, with no Log read. `?tasks=<n>` keeps
 * only the first n tasks, to see the board with none or a few.
 */
export default async function MissionControlDemoPage({ searchParams }: { searchParams: Promise<{ tasks?: string }> }) {
  const { tasks } = await searchParams
  const limit = tasks === undefined ? undefined : Number.parseInt(tasks, 10)
  return <MockMissionControlBoard limit={Number.isNaN(limit) ? undefined : limit} />
}
