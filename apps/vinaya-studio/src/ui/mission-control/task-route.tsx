import { StatePanel } from '@vinaya/ui'
import { TaskPage } from '@/ui/mission-control/task-page'

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/** The parts of a task page's address: a repository owner and name and a task number. */
export type TaskRouteParams = Promise<{ owner: string; repo: string; task: string }>

/** One task's Mission Control page, from its address; an address that names no task says so. */
export async function TaskRoute({ params }: { params: TaskRouteParams }) {
  const { owner, repo, task } = await params
  if (!NAME.test(owner) || !NAME.test(repo) || !/^\d{1,15}$/.test(task)) {
    return (
      <StatePanel state='not-found' level={1} title='This address names no task'>
        A task page is addressed by a repository owner and name and a task number.
      </StatePanel>
    )
  }
  return <TaskPage repository={`${owner}/${repo}`} taskNumber={Number(task)} />
}
