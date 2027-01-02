'use client'

/**
 * One task on the board's Line view: its state and title, the facts its run recorded, its line of rounds, and what is
 * happening now.
 */
import type { TaskView } from '@vinaya/mission-control'
import { memo, useContext } from 'react'
import { Button, FrameSurface, StatusMark, Text } from '../components'
import { cn } from '../lib/utils'
import { ClockContext, LineEnd, Rounds } from './line-rounds'
import { lastSignClass, lastSignText, lastSignTone, notBegun, nowClass, ROW_EDGES, taskSentence } from './task-words'

function LastSign({ task }: { task: TaskView }) {
  const { now, ages } = useContext(ClockContext)
  return lastSignText(now, task, ages)
}

/** What the run recorded about the task: where it is, what ran it, and what it was started from. */
function Facts({ task, repository, beforeRun }: { task: TaskView; repository: string; beforeRun: boolean }) {
  const sources = task.sources ?? []
  const start = [task.group, task.milestone].filter((part): part is string => Boolean(part))
  const model = task.model ?? (beforeRun ? null : 'model unknown')
  const machine = task.machine ?? (beforeRun ? null : 'machine unknown')
  return (
    <Text as='div' size='xs' family='mono' tone='muted' className='flex min-w-0 flex-col gap-1'>
      <span className='flex flex-wrap gap-x-2 @min-[1100px]/board:gap-x-3' data-cell='label'>
        <span className='text-foreground'>{repository}</span>
        <span>#{task.task}</span>
        {model !== null ? <span>{model}</span> : null}
        {machine !== null ? <span>{machine}</span> : null}
      </span>
      {start.length > 0 || sources.length > 0 ? (
        <span className='flex flex-wrap gap-x-2 @min-[1100px]/board:gap-x-3' data-cell='start'>
          {start.map((part) => (
            <span key={part}>{part}</span>
          ))}
          {sources.length > 0 ? (
            <span className='underline decoration-dotted' title={sources.join('\n')} data-cell='sources'>
              {sources.length} {sources.length === 1 ? 'source' : 'sources'}
            </span>
          ) : null}
        </span>
      ) : null}
    </Text>
  )
}

export type LineRowProps = {
  task: TaskView
  repositoryId: string
  /** The repository's name. */
  repository: string
  selected: boolean
  animated: boolean
  /** One line a task, without its rounds: for a picture of the board, where the whole list reads at a glance. */
  compact?: boolean
  /** Opens the task's drawer; the button pressed takes the focus back when it closes. */
  onOpen: (repository: string, task: number, button: HTMLButtonElement) => void
}

/**
 * One task's row. It is drawn again when its task changes, not when the clock ticks. On a narrow board the parts stack:
 * state and title, the now line, the rounds, then the pull request with the last sign, and the facts at the foot.
 */
export const LineRow = memo(function LineRow({
  task,
  repositoryId,
  repository,
  selected,
  animated,
  compact = false,
  onOpen
}: LineRowProps) {
  const title = taskSentence(task.title, task.task)
  const beforeRun = notBegun(task)
  const open = (button: HTMLButtonElement) => onOpen(repositoryId, task.task, button)
  if (compact)
    return (
      <li data-task-row='' data-repository={repositoryId} data-task={task.task} data-state={task.state}>
        <FrameSurface
          className={cn(
            'grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2.5 @min-[600px]/board:grid-cols-[2rem_minmax(0,1.2fr)_minmax(0,1fr)_6rem] @min-[600px]/board:gap-x-4 @min-[600px]/board:px-4',
            ROW_EDGES[task.state]
          )}
        >
          <div className='flex justify-center' data-cell='state'>
            <StatusMark kind='task' state={task.state} size='lg' iconOnly animated={animated} />
          </div>
          <div className='min-w-0' data-cell='task'>
            <Text as='div' size='md' weight='semibold' tone='foreground' leading='snug' className='truncate'>
              {title}
            </Text>
            <Text as='div' size='xs' family='mono' tone='muted' className='truncate'>
              {repository} #{task.task} {task.model ?? (beforeRun ? null : 'model unknown')}
              {beforeRun && task.machine ? ` ${task.machine}` : null}
            </Text>
          </div>
          {/* on a narrow board the line about now goes under the task, so its title stays readable */}
          <Text
            as='p'
            size='sm'
            leading='snug'
            className={cn(
              'col-span-2 col-start-2 row-start-2 line-clamp-2 wrap-anywhere @min-[600px]/board:col-span-1 @min-[600px]/board:col-start-auto @min-[600px]/board:row-start-auto',
              nowClass(task)
            )}
            data-cell='now'
          >
            {task.nowLine || 'unknown'}
          </Text>
          <Text
            as='div'
            size='sm'
            family='mono'
            className={cn('text-right', lastSignClass(task))}
            data-cell='last-sign'
          >
            <LastSign task={task} />
          </Text>
        </FrameSurface>
      </li>
    )
  return (
    <li
      data-task-row=''
      data-repository={repositoryId}
      data-task={task.task}
      data-state={task.state}
      className='flex flex-col'
    >
      <FrameSurface
        className={cn(
          'grid flex-1 grid-cols-[2rem_minmax(0,1fr)_auto] gap-x-3 gap-y-3 p-3 @min-[1100px]/board:grid-cols-[2.25rem_minmax(0,384fr)_minmax(0,620fr)_minmax(0,232fr)] @min-[1100px]/board:gap-x-6 @min-[1100px]/board:gap-y-2 @min-[1100px]/board:px-6 @min-[1100px]/board:py-5',
          ROW_EDGES[task.state]
        )}
      >
        <div className='col-start-1 row-start-1 flex justify-center self-start' data-cell='state'>
          <StatusMark kind='task' state={task.state} size='lg' iconOnly animated={animated} />
        </div>
        <div className='contents @min-[1100px]/board:col-start-2 @min-[1100px]/board:row-start-1 @min-[1100px]/board:flex @min-[1100px]/board:min-w-0 @min-[1100px]/board:flex-col @min-[1100px]/board:gap-2'>
          <div
            className='col-span-2 col-start-2 row-start-1 flex min-h-11 min-w-0 flex-col justify-center'
            data-cell='task'
          >
            <Button
              variant='link'
              size='block'
              title={task.title ?? title}
              data-cell='title'
              aria-haspopup='dialog'
              aria-expanded={selected}
              className='min-w-0'
              onClick={(event) => open(event.currentTarget)}
            >
              <Text
                as='span'
                size='md'
                weight='semibold'
                tone='foreground'
                leading='snug'
                className='wrap-anywhere @min-[1100px]/board:text-lg'
              >
                {title}
              </Text>
            </Button>
          </div>
          <div className={cn('col-span-3 col-start-1 min-w-0', beforeRun ? 'row-start-4' : 'row-start-6')}>
            <Facts task={task} repository={repository} beforeRun={beforeRun} />
          </div>
        </div>
        {/* one line of stations on a wide board; on a narrow one the rounds and the pull request take a row each */}
        {beforeRun ? null : (
          <div
            className='contents @min-[1100px]/board:col-start-3 @min-[1100px]/board:row-start-1 @min-[1100px]/board:flex @min-[1100px]/board:min-w-0 @min-[1100px]/board:items-start'
            data-cell='rounds'
          >
            <Rounds task={task} animated={animated} />
            <LineEnd task={task} />
          </div>
        )}
        <div className='contents @min-[1100px]/board:col-start-4 @min-[1100px]/board:row-start-1 @min-[1100px]/board:flex @min-[1100px]/board:min-w-0 @min-[1100px]/board:flex-col @min-[1100px]/board:items-start @min-[1100px]/board:gap-2'>
          <Text
            as='p'
            size='md'
            leading='snug'
            className={cn('col-span-3 col-start-1 row-start-2 wrap-anywhere', nowClass(task))}
            data-cell='now'
          >
            {task.nowLine || 'unknown'}
          </Text>
          <Text
            as='div'
            size='sm'
            family='mono'
            className={cn(
              'col-start-3 self-center text-right @min-[1100px]/board:self-start @min-[1100px]/board:text-left',
              beforeRun ? 'row-start-3' : 'row-start-4',
              lastSignClass(task)
            )}
            data-cell='last-sign'
            data-last-sign-tone={lastSignTone(task)}
          >
            <LastSign task={task} />
          </Text>
          {task.state === 'needs_you' ? (
            <div className='col-span-3 col-start-1 row-start-5'>
              <Button
                size='sm'
                aria-haspopup='dialog'
                className='w-full @min-[1100px]/board:w-auto'
                data-board-control='decision'
                onClick={(event) => open(event.currentTarget)}
              >
                See the decision
              </Button>
            </div>
          ) : null}
        </div>
      </FrameSurface>
    </li>
  )
})
