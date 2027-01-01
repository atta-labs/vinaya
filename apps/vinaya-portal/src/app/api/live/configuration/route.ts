import { createLiveConfiguration } from '@/lib/live/configuration'
import { liveAnswer } from '@/lib/live/server'

// The settings of Vinaya's own repository. A request names nothing: the repository and the file are fixed.

export const dynamic = 'force-dynamic'

const configuration = createLiveConfiguration({ env: process.env })

export async function GET() {
  const answer = await configuration()
  return answer.state === 'read'
    ? liveAnswer(answer, { fresh: 60, stale: 300 })
    : Response.json(answer, { headers: { 'cache-control': 'no-store' } })
}
