'use client'

import { STATISTICS_PROCESS_LABELS, type StatisticsProcess } from '@vinaya/statistics'
import { Alert, AlertDescription, AlertTitle, LiveList as SharedLiveList, type LiveListProps } from '@vinaya/ui'
import { useSearchParams } from 'next/navigation'
import type { MissionControlState } from '@/lib/mission-control/connection'
import { repositoryChosenIn, useChosenWorkflow } from '@/ui/header/chosen-repository'
import { REPOSITORY_PARAM } from '@/ui/header/screens'
import { useSharedMissionControl } from './connection-provider'
import { useStudioLinks } from './links'

export {
  ageText,
  boardStatus,
  filterByRepository,
  type LiveListProps,
  LiveFeed,
  lastSignText,
  pulseOf,
  repositoryName,
  seatMark
} from '@vinaya/ui'

/** The shared board, linking to Studio's task page and reading Studio's terminal endpoint. */
export function LiveList(props: LiveListProps) {
  return <SharedLiveList links={useStudioLinks()} {...props} />
}

/**
 * The connected list: the page's one subscription to the live route, showing the one repository About picks.
 * Mission Control reads tasks the way Vinaya strict runs them; for another workflow it says so rather than showing
 * Vinaya strict's tasks under that workflow's name.
 */
export function MissionControlLiveList() {
  const { state, now, retry } = useSharedMissionControl()
  const named = useSearchParams()?.get(REPOSITORY_PARAM) || null
  return <MissionControlLiveView state={state} named={named} workflow={useChosenWorkflow()} now={now} onRetry={retry} />
}

export type MissionControlLiveViewProps = {
  state: MissionControlState
  /** The repository the page address names, if any; the board shows the launch's first when it names none it has. */
  named: string | null
  workflow: StatisticsProcess
  now: number
  onRetry?: () => void
}

/** The connected list's markup, from its props alone: one repository's tasks, or the notice for another workflow. */
export function MissionControlLiveView({ state, named, workflow, now, onRetry }: MissionControlLiveViewProps) {
  if (workflow !== 'vinaya-strict') {
    return (
      <Alert className='p-6' data-board-part='workflow-not-read'>
        <AlertTitle level={2}>Mission Control does not show {STATISTICS_PROCESS_LABELS[workflow]} tasks yet</AlertTitle>
        <AlertDescription>
          It reads tasks the way Vinaya strict runs them. Pick Vinaya strict in About to see this repository's tasks;
          Statistics already answers for {STATISTICS_PROCESS_LABELS[workflow]}.
        </AlertDescription>
      </Alert>
    )
  }
  return (
    <LiveList
      state={state}
      repository={repositoryChosenIn(state, named)}
      now={now}
      onRetry={onRetry}
      quietScreen
      keepView
    />
  )
}
