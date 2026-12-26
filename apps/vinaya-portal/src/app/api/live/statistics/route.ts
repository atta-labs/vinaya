import { filtersFromParams, isStatisticsAnswerId } from '@vinaya/statistics'
import { after } from 'next/server'
import { liveAnswer, liveFailure, liveRefusal } from '@/lib/live/server'
import { liveStatistics } from '@/lib/live/statistics-server'

// The Statistics board of Vinaya's own repository, or with `answer` that answer opened, from its Log. A request names a
// period, a project and an answer and nothing else: the repository and the workflow are fixed in the reading.
//
// It is not marked `force-dynamic`, which would keep the reading from the shared data cache; reading the request's
// address makes it dynamic already.

export const maxDuration = 60

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams
  const answer = query.get('answer')
  if (answer !== null && !isStatisticsAnswerId(answer)) return liveRefusal(404, 'no such answer')
  const { period } = filtersFromParams({ period: query.get('period') })
  const read = await liveStatistics().read({ period, project: query.get('project'), answer })
  // A first reading outlasts this answer: the platform keeps the function going for it as long as it may run.
  after(() => liveStatistics().settled())
  if (typeof read === 'string') return liveFailure(read)
  return read.settled
    ? liveAnswer(read.reply, { fresh: 30, stale: 300 })
    : Response.json(read.reply, { headers: { 'cache-control': 'no-store' } })
}
