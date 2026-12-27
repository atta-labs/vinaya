'use client'

/** What a task that waits on a person says on its page: since when, why, and the command to run. */
import type { TaskView } from '@vinaya/mission-control'
import { Alert, AlertAction, AlertDescription, AlertTitle, TerminalCommand, Text } from '../components'
import { durationText, elapsedSince, updateTimeText } from '../lib/format'
import { waitingHead } from './task-words'

export function WaitingNotice({
  repository,
  task,
  now,
  picture = false
}: {
  repository: string
  task: TaskView
  now: number
  /** Draw it as a picture inside another page, whose title is no heading. */
  picture?: boolean
}) {
  return (
    // its clock runs, so it is a named place, not something spoken again every second
    <Alert
      role='region'
      aria-label='What to do'
      variant={task.state === 'needs_you' ? 'warning' : 'destructive'}
      emphasis='strong'
    >
      <AlertTitle level={picture ? undefined : 2}>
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
      {task.command ? (
        <>
          <AlertAction>
            <TerminalCommand size='sm' command={task.command} />
          </AlertAction>
          <AlertDescription>
            Vinaya Brain only reads. Run it from a checkout of {repository}; this page moves on when the loop picks it
            up.
          </AlertDescription>
        </>
      ) : null}
    </Alert>
  )
}
