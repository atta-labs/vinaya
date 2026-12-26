import { TERMINAL_IS_PUBLIC } from '@/lib/live/public-terminal'
import { liveAnswer, liveFailure, liveReading, liveRefusal } from '@/lib/live/server'
import { WHOLE_NUMBER } from '@/lib/live/wire'

// One page of a task's terminal lines after a cursor, from the same picture the board shows. A request names a task
// number and a cursor and nothing else: the repository is fixed in the reading, and a task it does not hold is not found.

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: Request) {
  if (!TERMINAL_IS_PUBLIC) return liveRefusal(404, 'this page has no terminal')
  const query = new URL(request.url).searchParams
  const task = query.get('task') ?? ''
  const after = query.get('after') ?? '0'
  if (!WHOLE_NUMBER.test(task) || !WHOLE_NUMBER.test(after)) {
    return liveRefusal(400, 'name a task number and a whole-number cursor')
  }
  const page = await liveReading().terminal(Number(task), Number(after))
  if (page === 'not-found') return liveRefusal(404, 'no such task on the board')
  return typeof page === 'string' ? liveFailure(page) : liveAnswer(page)
}
