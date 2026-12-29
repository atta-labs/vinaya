import { isCurrentPicture, liveAnswer, liveFailure, liveReading } from '@/lib/live/server'

// Mission Control's picture of Vinaya's own repository, read live from its Log. It takes no parameters: the repository
// is fixed in the reading, and whatever a request's address carries is not read.

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET() {
  const picture = await liveReading().picture()
  if (typeof picture === 'string') return liveFailure(picture)
  return liveAnswer(picture, isCurrentPicture(picture, Date.now()) ? { fresh: 2, stale: 86_400 } : undefined)
}
