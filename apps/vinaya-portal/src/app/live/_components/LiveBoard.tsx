'use client'

import { LiveList } from '@vinaya/ui'
import { LIVE_LINKS, useLive } from './live-picture'

/** Mission Control's board on the live picture. Everything on it is read, and nothing on it can be acted on. */
export function LiveBoard() {
  const { state, now, picture } = useLive()
  return (
    <LiveList
      state={state}
      now={now}
      links={LIVE_LINKS}
      finished={picture?.finished}
      site=''
      statisticsHref='/live/statistics'
      findingsHref='/live/findings'
      quietScreen
      keepView
    />
  )
}
