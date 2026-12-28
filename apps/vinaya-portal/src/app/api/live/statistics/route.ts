import { isStatisticsAnswerId } from '@vinaya/statistics'
import { after } from 'next/server'
import { liveAnswer, liveFailure, liveRefusal } from '@/lib/live/server'
import { liveStatistics } from '@/lib/live/statistics-server'

// The Statistics board of Vinaya's own repository, or with `answer` that answer opened, from its Log. A request names a
// project and an answer and nothing else: the repository, the workflow and the period are fixed in the reading.
//
// It is not marked `force-dynamic`, which would keep the reading from the shared data cache; reading the request's
// address makes it dynamic already.

export const maxDuration = 60

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams
  const answer = query.get('answer')
  if (answer !== null && !isStatisticsAnswerId(answer)) return liveRefusal(404, 'no such answer')
  // Every distinct name is a cache entry and a pass over every run, so a name longer than any project's is refused.
  const project = query.get('project')
  if (project !== null && project.length > 100) return liveRefusal(404, 'no such project')
  const read = await liveStatistics().read({ project, answer })
  // A first reading outlasts this answer: the platform keeps the function going for it as long as it may run.
  after(() => liveStatistics().settled())
  if (typeof read === 'string') return liveFailure(read)
  return read.settled
    ? liveAnswer(read.reply, { fresh: 30, stale: 300 })
    : Response.json(read.reply, { headers: { 'cache-control': 'no-store' } })
}
