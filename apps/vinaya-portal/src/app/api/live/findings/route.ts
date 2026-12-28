import { after } from 'next/server'
import { liveAnswer, liveFailure } from '@/lib/live/server'
import { liveStatistics } from '@/lib/live/statistics-server'
import { LIVE_FINDINGS_PERIODS } from '@/lib/live/wire'

// The findings of Vinaya's own repository, from the runs the Statistics board reads. A request names a period and
// nothing else: a value it does not know is the seven days.

export const maxDuration = 60

export async function GET(request: Request) {
  const asked = new URL(request.url).searchParams.get('period')
  const read = await liveStatistics().findings(LIVE_FINDINGS_PERIODS.find((period) => period === asked) ?? '7d')
  // A first reading outlasts this answer: the platform keeps the function going for it as long as it may run.
  after(() => liveStatistics().settled())
  if (read === 'reading') return Response.json({}, { status: 202, headers: { 'cache-control': 'no-store' } })
  if (typeof read === 'string') return liveFailure(read)
  return read.settled
    ? liveAnswer(read.answer, { fresh: 30, stale: 300 })
    : Response.json(read.answer, { headers: { 'cache-control': 'no-store' } })
}
