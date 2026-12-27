'use client'

import { boardStatus, TaskPageView } from '@vinaya/ui'
import { useMemo } from 'react'
import type { TerminalFetch } from '@vinaya/mission-control'
import { TERMINAL_IS_PUBLIC } from '@/lib/live/public-terminal'
import { createTerminalReader } from '@/lib/live/terminal-reader'
import { LIVE_REPOSITORY_ID } from '@/lib/live/wire'
import { useLive, visitorTimeZone } from './live-picture'

const notFound: TerminalFetch = async () => 'not-found'

/** One task's page: a task on the board, or one that left it a short while ago. */
export function LiveTask({ taskNumber }: { taskNumber: number }) {
  const { state, picture, standing, now } = useLive()
  const task = useMemo(() => {
    const found =
      picture && [...picture.repository.tasks, ...picture.finished].find((candidate) => candidate.task === taskNumber)
    return found ? { ...found, timeZone: visitorTimeZone() } : undefined
  }, [picture, taskNumber])
  // The picture says whether it holds the task; a task it does not hold has no terminal to keep asking for.
  const gone = picture !== null && task === undefined
  // One reader per task: a new one each render would start the terminal over.
  const read = useMemo(
    () => (!TERMINAL_IS_PUBLIC ? undefined : gone ? notFound : createTerminalReader(taskNumber)),
    [gone, taskNumber]
  )
  return (
    <TaskPageView
      key={taskNumber}
      repository={LIVE_REPOSITORY_ID}
      taskNumber={taskNumber}
      task={task}
      now={now}
      // Said when it explains something: why the task is missing, or that its facts may be old.
      status={task === undefined || standing !== 'live' ? boardStatus(state) : undefined}
      read={read}
      backHref='/live'
    />
  )
}
