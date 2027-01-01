'use client'

/** What a task that waits on a person says, in its drawer and on its page: since when, why, and the command to run. */
import type { TaskView } from '@vinaya/mission-control'
import { Alert, AlertAction, AlertDescription, AlertTitle, TerminalCommand, Text } from '../components'
import { durationText, elapsedSince, updateTimeText } from '../lib/format'
import { adviceNotice, waitingHead } from './task-words'

export function WaitingNotice({
  repository,
  task,
  now,
  level,
  className
}: {
  repository: string
  task: TaskView
  now: number
  /** The title's heading level, where the page around it has no title of its own for the box. */
  level?: 2
  className?: string
}) {
  const advice =
    task.state === 'needs_you'
      ? task.rounds.flatMap((round) => round.advice ?? []).find((entry) => entry.open)
      : undefined
  return (
    // its clock runs, so it is a named place, not something spoken again every second
    <Alert
      role='region'
      aria-label='What to do'
      variant={task.state === 'needs_you' ? 'warning' : 'destructive'}
      emphasis='strong'
      className={className}
    >
      <AlertTitle level={level}>
        {task.state === 'needs_you'
          ? `WAITING ON YOU · ${durationText(elapsedSince(now, task.attentionSince))}`
          : waitingHead(task, now)}
        {task.state !== 'needs_you' && task.attentionSince === null
          ? null
          : ` · SINCE ${updateTimeText(task.attentionSince, task.timeZone)}`}
      </AlertTitle>
      {task.reason ? (
        <Text size='md' leading='normal' tone='foreground' className='wrap-anywhere'>
          {task.reason}
        </Text>
      ) : null}
      {advice ? <AlertDescription data-advice-notice=''>{adviceNotice(advice)}</AlertDescription> : null}
      {task.command ? (
        <>
          <AlertAction>
            <TerminalCommand size='sm' command={task.command} />
          </AlertAction>
          <AlertDescription>
            Vinaya Brain only reads. Run it from a checkout of {repository}; the task moves on when the loop picks it
            up.
          </AlertDescription>
        </>
      ) : null}
    </Alert>
  )
}
