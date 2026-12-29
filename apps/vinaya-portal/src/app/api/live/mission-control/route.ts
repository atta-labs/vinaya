import { isCurrentPicture, liveAnswer, liveFailure, liveReading } from '@/lib/live/server'

// Mission Control's picture of Vinaya's own repository, read live from its Log. It takes no parameters: the repository
// is fixed in the reading, and whatever a request's address carries is not read.

export const dynamic = 'force-dynamic'
// Leave time for several sequential records pages, settling reads, and the cache write after a cold reply.
export const maxDuration = 300

export async function GET() {
  const picture = await liveReading().missionControl()
  if (typeof picture === 'string') return liveFailure(picture)
  if ('kept' in picture) {
    return new Response(picture.kept, { headers: { 'cache-control': 'no-store', 'content-type': 'application/json' } })
  }
  return liveAnswer(picture, isCurrentPicture(picture, Date.now()) ? { fresh: 2, stale: 86_400 } : undefined)
}
