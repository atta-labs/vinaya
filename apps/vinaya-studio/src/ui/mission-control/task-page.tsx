'use client'

import { TaskPageView as SharedTaskPageView, type TaskPageViewProps } from '@vinaya/ui'
import { useSearchParams } from 'next/navigation'
import { useMemo } from 'react'
import { hrefWithRepository, REPOSITORY_PARAM } from '@/ui/header/screens'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
import { endpointFetch, useStudioRoutes } from '@/ui/mission-control/links'

type TaskAddress = { repository: string; taskNumber: number }

export function TaskPage({ repository, taskNumber }: TaskAddress) {
  const { state, now } = useSharedMissionControl()
  const task = state.repositories[repository]?.tasks[taskNumber]
  return (
    <TaskPageView
      key={`${repository}#${taskNumber}`}
      repository={repository}
      taskNumber={taskNumber}
      task={task}
      now={now}
    />
  )
}

/**
 * The shared task page with Studio's defaults: the terminal reads Studio's endpoint, and the breadcrumb leads back to
 * the live board with the chosen repository.
 */
export function TaskPageView({
  read,
  backHref,
  ...props
}: Omit<TaskPageViewProps, 'read' | 'backHref'> & Partial<Pick<TaskPageViewProps, 'read' | 'backHref'>>) {
  const { repository, taskNumber } = props
  const chosenRepository = useSearchParams()?.get(REPOSITORY_PARAM) ?? null
  // One reader per task: a new function each render would restart the terminal's polling.
  const routes = useStudioRoutes()
  const endpoint = useMemo(() => endpointFetch(repository, taskNumber, routes), [repository, taskNumber, routes])
  return (
    <SharedTaskPageView
      {...props}
      read={read ?? endpoint}
      backHref={backHref ?? hrefWithRepository(`${routes.pages}/mission-control`, chosenRepository)}
    />
  )
}
