'use client'

import { ChromeFrame, NextLink, TaskPageView, Text } from '@vinaya/ui'
import { useMemo } from 'react'
import { createTerminalReader } from '@/lib/live/terminal-reader'
import { LIVE_REPOSITORY_ID } from '@/lib/live/wire'
import { BoardSkeleton, LiveBadge, LiveLine, NoPicture } from './LiveStatus'
import { useLive, visitorTimeZone } from './live-picture'

/** One task's page of the live board: a task on it, or one that left it a short while ago. */
export function LiveTask({ taskNumber }: { taskNumber: number }) {
  const { picture, standing, now } = useLive()
  // One reader per task: a new one each render would start the terminal over.
  const read = useMemo(() => createTerminalReader(taskNumber), [taskNumber])
  const task = useMemo(() => {
    const found =
      picture && [...picture.repository.tasks, ...picture.finished].find((candidate) => candidate.task === taskNumber)
    return found ? { ...found, timeZone: visitorTimeZone() } : undefined
  }, [picture, taskNumber])
  return (
    <section aria-label={`Task ${taskNumber}`} className='flex flex-col gap-4 px-4 pt-6 pb-24 lg:px-10 lg:pt-8'>
      <div className='flex flex-wrap items-center gap-x-4 gap-y-2'>
        <LiveBadge standing={standing} />
        <LiveLine standing={standing} picture={picture} now={now} />
      </div>
      {task ? (
        <ChromeFrame variant='window'>
          <TaskPageView
            key={taskNumber}
            repository={LIVE_REPOSITORY_ID}
            taskNumber={taskNumber}
            task={task}
            now={now}
            read={read}
            backHref='/live'
          />
        </ChromeFrame>
      ) : picture ? (
        <TaskGone taskNumber={taskNumber} />
      ) : standing === 'offline' || standing === 'unavailable' ? (
        <NoPicture standing={standing} />
      ) : (
        <ChromeFrame variant='window'>
          <BoardSkeleton />
        </ChromeFrame>
      )}
    </section>
  )
}

/** A task the live picture does not hold: it ended a while ago, or it never ran. */
function TaskGone({ taskNumber }: { taskNumber: number }) {
  return (
    <ChromeFrame
      variant='window'
      className='flex min-h-112 flex-col items-center justify-center gap-3 px-6 text-center'
    >
      <Text size='lg'>Task {taskNumber} is not on the live board.</Text>
      <Text size='sm' tone='muted' className='max-w-120'>
        The board shows the work of the last hours. An older task keeps its record in the repository.
      </Text>
      <div className='flex flex-wrap justify-center gap-5'>
        <NextLink href='/live' variant='link'>
          Back to the live board
        </NextLink>
        <NextLink
          href={`https://github.com/${LIVE_REPOSITORY_ID}/issues/${taskNumber}`}
          variant='link'
          target='_blank'
          rel='noopener noreferrer'
          prefetch={false}
        >
          Open it on GitHub
        </NextLink>
      </div>
    </ChromeFrame>
  )
}
