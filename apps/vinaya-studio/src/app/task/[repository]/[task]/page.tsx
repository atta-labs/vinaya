import { Text } from '@vinaya/ui'
import { TaskTerminal } from '@/ui/task-terminal/task-terminal'

/**
 * One task's terminal page: `/task/<repository id>/<task number>`. The server renders the frame; the browser reads the
 * terminal endpoint with the session it already holds and adds new lines at the bottom while the page is open.
 */
export default async function TaskTerminalPage({ params }: { params: Promise<{ repository: string; task: string }> }) {
  const { repository, task } = await params
  if (!/^r[1-9]\d{0,5}$/.test(repository) || !/^\d{1,15}$/.test(task)) {
    return <Text tone='muted'>A task page is addressed by a repository id and a task number.</Text>
  }
  return <TaskTerminal repository={repository} task={Number(task)} />
}
