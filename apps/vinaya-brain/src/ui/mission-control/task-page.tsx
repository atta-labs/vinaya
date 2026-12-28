'use client'

import { boardStatus, TaskPageView as SharedTaskPageView, type TaskPageViewProps } from '@vinaya/ui'
import { useSearchParams } from 'next/navigation'
import { useMemo } from 'react'
import { hrefWithRepository, REPOSITORY_PARAM } from '@/ui/header/screens'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
import { endpointFetch, useBrainRoutes } from '@/ui/mission-control/links'

type TaskAddress = { repository: string; taskNumber: number }

export function TaskPage({ repository, taskNumber }: TaskAddress) {
  const { state, now, retry } = useSharedMissionControl()
  const known = state.repositories[repository]
  const task = known?.tasks[taskNumber]
  // The standing of this task's own repository; of the whole connection while the Brain has not named it.
  const status = boardStatus(known ? { ...state, repositories: { [repository]: known } } : state)
  return (
    <TaskPageView
      key={`${repository}#${taskNumber}`}
      repository={repository}
      taskNumber={taskNumber}
      task={task}
      now={now}
      status={status}
      onRetry={state.phase === 'failed' ? retry : undefined}
    />
  )
}

/**
 * The shared task page with the Brain's defaults: the terminal reads the Brain's endpoint, and the breadcrumb leads back to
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
  const routes = useBrainRoutes()
  const endpoint = useMemo(() => endpointFetch(repository, taskNumber, routes), [repository, taskNumber, routes])
  return (
    <SharedTaskPageView
      {...props}
      read={read ?? endpoint}
      backHref={backHref ?? hrefWithRepository(`${routes.pages}/mission-control`, chosenRepository)}
    />
  )
}
