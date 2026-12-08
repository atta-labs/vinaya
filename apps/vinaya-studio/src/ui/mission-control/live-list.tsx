'use client'

import { LiveList as SharedLiveList, type LiveListProps } from '@vinaya/ui'
import { useChosenRepository } from '@/ui/header/chosen-repository'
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

/** The connected list: the page's one subscription to the live route, showing the one repository the header picks. */
export function MissionControlLiveList() {
  const { state, now, retry } = useSharedMissionControl()
  const chosen = useChosenRepository()
  return <LiveList state={state} repository={chosen} now={now} onRetry={retry} />
}
