'use client'

import { LiveMark } from '@vinaya/ui'
import { useSyncExternalStore } from 'react'
import { type LiveSignal, liveSignal } from './live-signal'

/** What the mark says, for the hover title and for a screen reader; nothing before the first answer. */
const WORDS: Record<LiveSignal, string | undefined> = {
  unknown: undefined,
  live: 'receiving from the Log now',
  quiet: 'the Log is quiet',
  down: 'not receiving from the Log'
}

/** The "Live" link's words: its hexagon, the word, and what the hexagon says. */
export function LiveLabel() {
  const signal = useSyncExternalStore(liveSignal.subscribe, liveSignal.read, () => 'unknown' as const)
  const words = WORDS[signal]
  return (
    <span className='flex items-center gap-2' title={words && `Live: ${words}`}>
      <LiveMark signal={signal} />
      Live
      {words && <span className='sr-only'>, {words}</span>}
    </span>
  )
}
