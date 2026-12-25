'use client'

import { MOCK_REPOSITORY, mockTerminal, type TerminalFetch } from '@vinaya/mission-control'
import { ChromeFrame, TaskTerminal, useLive } from '@vinaya/ui'
import { useEffect, useMemo, useRef } from 'react'
import { OnScreen } from '../../sheet'

/** The demo's task whose lines are read: the one the Mission Control page reads too. */
const TASK = 2611

function Live() {
  const live = useLive()
  const on = useRef(live)
  useEffect(() => {
    on.current = live
  }, [live])
  const read = useMemo((): TerminalFetch => {
    const page = mockTerminal(MOCK_REPOSITORY, TASK)
    // off screen it asks for nothing
    return async (after) => (on.current ? page(after) : { lines: [], next: after, more: false, leftOut: 0 })
  }, [])
  return (
    <TaskTerminal
      picture
      embedded
      repository={MOCK_REPOSITORY}
      task={TASK}
      read={read}
      placement='drawer'
      pollMs={1_000}
    />
  )
}

export function Terminal() {
  return (
    <OnScreen>
      <ChromeFrame variant='window' className='flex h-120 flex-col p-4 sm:p-6'>
        <Live />
      </ChromeFrame>
    </OnScreen>
  )
}
