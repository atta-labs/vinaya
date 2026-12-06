'use client'

import { LiveList as SharedLiveList, type LiveListProps } from '@vinaya/ui'
import { useSearchParams } from 'next/navigation'
import { REPOSITORY_PARAM } from '@/ui/header/screens'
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

/** The connected list: the page's one subscription to the live route. */
export function MissionControlLiveList() {
  const { state, now, retry } = useSharedMissionControl()
  const chosen = useSearchParams()?.get(REPOSITORY_PARAM) || null
  return <LiveList state={state} repository={chosen} now={now} onRetry={retry} />
}
