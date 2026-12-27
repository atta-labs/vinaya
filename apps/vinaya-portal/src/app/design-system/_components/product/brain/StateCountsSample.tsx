'use client'

import { type CountedState, StateCounts } from '@vinaya/ui'
import { useState } from 'react'

/** The board's count tiles with made-up figures: one state waiting, some at work, the rest empty. */
export function StateCountsSample() {
  const [picked, setPicked] = useState<CountedState | null>(null)
  return (
    <StateCounts
      className='w-full'
      counts={{ needs_you: 1, running: 3, stopped_itself: 0, presumed_dead: 0, needs_a_look: 0, ready_to_merge: 2 }}
      picked={picked}
      onPickedChange={setPicked}
    />
  )
}
