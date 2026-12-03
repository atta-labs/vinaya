import { Text } from '@vinaya/ui'
import { TaskTerminal } from '@/ui/task-terminal/task-terminal'

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/**
 * One task's terminal page: `/task/<owner>/<repo>/<task number>`. The server renders the frame; the browser reads the
 * terminal endpoint with the session it already holds and adds new lines at the bottom while the page is open.
 */
export default async function TaskTerminalPage({
  params
}: {
  params: Promise<{ owner: string; repo: string; task: string }>
}) {
  const { owner, repo, task } = await params
  if (!NAME.test(owner) || !NAME.test(repo) || !/^\d{1,15}$/.test(task)) {
    return <Text tone='muted'>A task page is addressed by a repository owner and name and a task number.</Text>
  }
  return <TaskTerminal repository={`${owner}/${repo}`} task={Number(task)} />
}
