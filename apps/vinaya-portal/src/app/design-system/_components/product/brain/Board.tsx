'use client'

import { ChromeFrame, LiveList, MotionProvider, useMockMissionControl } from '@vinaya/ui'
import { OnScreen } from '../../sheet'

function Live() {
  const { state, now, links } = useMockMissionControl()
  return <LiveList state={state} now={now} links={links} ages='seconds' />
}

/** The board itself, with its counts, its rows and what a row opens. Drawn smaller on a wide screen, where the room
 * beside the two side lists would give it its phone layout. */
export function Board() {
  return (
    <OnScreen>
      <MotionProvider>
        <ChromeFrame variant='window'>
          <div className='h-150 overflow-y-auto xl:h-[calc(--spacing(150)/0.8)] xl:[zoom:0.8]'>
            <Live />
          </div>
        </ChromeFrame>
      </MotionProvider>
    </OnScreen>
  )
}
