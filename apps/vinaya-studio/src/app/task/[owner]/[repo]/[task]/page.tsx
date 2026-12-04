import { Text } from '@vinaya/ui'
import { TaskPage } from '@/ui/task-terminal/task-page'

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/** One task's Mission Control page at `/task/<owner>/<repo>/<task number>`. */
export default async function TaskRoute({
  params
}: {
  params: Promise<{ owner: string; repo: string; task: string }>
}) {
  const { owner, repo, task } = await params
  if (!NAME.test(owner) || !NAME.test(repo) || !/^\d{1,15}$/.test(task)) {
    return <Text tone='muted'>A task page is addressed by a repository owner and name and a task number.</Text>
  }
  return <TaskPage repository={`${owner}/${repo}`} taskNumber={Number(task)} />
}
