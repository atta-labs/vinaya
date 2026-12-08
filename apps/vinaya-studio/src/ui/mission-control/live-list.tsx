'use client'

import { STATISTICS_PROCESS_LABELS } from '@vinaya/statistics'
import { Heading, LiveList as SharedLiveList, type LiveListProps, Text } from '@vinaya/ui'
import { useChosenRepository, useChosenWorkflow } from '@/ui/header/chosen-repository'
import { useSharedMissionControl } from './connection-provider'
import { STUDIO_LINKS } from './links'

export {
  ageText,
  boardStatus,
  DOT_CLASSES,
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
  return <SharedLiveList links={STUDIO_LINKS} {...props} />
}

/**
 * The connected list: the page's one subscription to the live route, showing the one repository the header picks.
 * Mission Control reads tasks the way Vinaya strict runs them; for another workflow it says so rather than showing
 * Vinaya strict's tasks under that workflow's name.
 */
export function MissionControlLiveList() {
  const { state, now, retry } = useSharedMissionControl()
  const chosen = useChosenRepository()
  const workflow = useChosenWorkflow()
  if (workflow !== 'vinaya-strict') {
    return (
      <section className='flex flex-col gap-2 p-6' data-board-part='workflow-not-read'>
        <Heading level={2} size='lg'>
          Mission Control does not show {STATISTICS_PROCESS_LABELS[workflow]} tasks yet
        </Heading>
        <Text tone='muted'>
          It reads tasks the way Vinaya strict runs them. Pick Vinaya strict in the header to see this repository's
          tasks; Statistics already answers for {STATISTICS_PROCESS_LABELS[workflow]}.
        </Text>
      </section>
    )
  }
  return <LiveList state={state} repository={chosen} now={now} onRetry={retry} />
}
