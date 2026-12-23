import { isPullRequestUrl, type TaskView } from '@vinaya/mission-control'
import { NextLink, TaskStateIcon, Text } from '@vinaya/ui'
import { ArrowUpRight } from 'lucide-react'
import { sinceText } from '@/lib/live/standing'

/** One finished task: what it was, how it ended and when, and the ways to it. */
function FinishedTask({ task, now }: { task: TaskView; now: number }) {
  const ended = task.prStateSince === null ? '' : ` ${sinceText(now, task.prStateSince)} ago`
  const rounds = task.rounds.length
  const facts = [
    `${task.state === 'merged' ? 'merged' : 'closed'}${ended}`,
    rounds > 0 ? `${rounds} ${rounds === 1 ? 'round' : 'rounds'}` : null,
    task.model
  ].filter(Boolean)
  return (
    <li
      className='flex gap-3 border-b border-border px-4 py-3.5 last:border-b-0 lg:px-6'
      data-finished-task={task.task}
    >
      <span className='flex h-6 shrink-0 items-center'>
        <TaskStateIcon state={task.state} animated={false} />
      </span>
      <div className='flex min-w-0 flex-col gap-1'>
        <NextLink href={`/live/task/${task.task}`} variant='unstyled' prefetch={false} className='hover:underline'>
          <Text as='span' weight='medium' className='wrap-anywhere'>
            {task.title ?? `Task ${task.task}`}
          </Text>
        </NextLink>
        <Text as='span' size='xs' family='mono' tone='muted' className='flex flex-wrap gap-x-3 gap-y-1'>
          <span>#{task.task}</span>
          <span>{facts.join(' · ')}</span>
          {isPullRequestUrl(task.prUrl) && (
            <NextLink
              href={task.prUrl}
              variant='link'
              target='_blank'
              rel='noopener noreferrer'
              prefetch={false}
              className='inline-flex items-center gap-0.5'
            >
              PR #{task.pr} <ArrowUpRight aria-hidden className='size-3' />
            </NextLink>
          )}
        </Text>
      </div>
    </li>
  )
}

/** The tasks that last left the board, newest end first. */
export function FinishedWork({ tasks, now }: { tasks: readonly TaskView[]; now: number }) {
  return (
    <section aria-label='Finished work' className='flex min-h-0 flex-1 flex-col'>
      <div className='border-b border-border px-4 py-3 lg:px-6'>
        <Text as='span' size='sm' family='mono' weight='bold' tracking='widest' caps>
          Last finished
        </Text>
      </div>
      {tasks.length === 0 ? (
        <Text size='sm' family='mono' tone='muted' className='px-4 py-4 lg:px-6'>
          No task ended in the stretch of the Log this page reads.
        </Text>
      ) : (
        <ul className='min-h-0 flex-1 overflow-y-auto'>
          {tasks.map((task) => (
            <FinishedTask key={task.task} task={task} now={now} />
          ))}
        </ul>
      )}
    </section>
  )
}
