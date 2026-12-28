import { liveAnswer, liveReading } from '@/lib/live/server'
import { liveStatusOf } from '@/lib/live/status'

// Whether Vinaya's own Log is sending, for the site's "Live" link. Every page of the site asks it, so the CDN keeps an
// answer longer than the live page's own. It takes no parameters, and a Log that cannot be read is an answer too.

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET() {
  const reply = await liveReading().picture()
  const picture = typeof reply === 'string' ? reply : { ...reply, repository: reply.repositories[0] }
  return liveAnswer(liveStatusOf(picture, Date.now()), { fresh: 20, stale: 60 })
}
