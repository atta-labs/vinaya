'use client'

import { ActivityGlyph, type StationAt, StationTile } from '@vinaya/ui'
import { type At, AgentStation, STATIONS } from '@/app/(site)/_components/hero-canvas/product-showcase/HarnessShot'
import { State, States } from '../../sheet'

/** A station's four states, in the words the page uses for them. */
export const STATION_WORDS: Record<At, string> = { idle: 'Idle', working: 'Working', done: 'Done', back: 'Sent back' }

/** The states only a board's run reaches, drawn by the tile itself. */
const BOARD_STATES: readonly { at: StationAt; name: string }[] = [
  { at: 'waiting', name: 'Waiting' },
  { at: 'quiet', name: 'Quiet' },
  { at: 'finished', name: 'Finished' }
]

const developer = STATIONS.find(({ key }) => key === 'developer')

export function StationStates() {
  if (!developer) return null
  return (
    <States label='States of a station'>
      {(Object.keys(STATION_WORDS) as At[]).map((at) => (
        <State key={at} name={STATION_WORDS[at]}>
          <AgentStation station={developer} at={at} size='lg' />
        </State>
      ))}
      {BOARD_STATES.map(({ at, name }) => (
        <State key={at} name={name}>
          <StationTile at={at} size='lg' pulse={false}>
            <ActivityGlyph size='lg' mark='developer' state='not_started' seat='Developer' />
          </StationTile>
        </State>
      ))}
    </States>
  )
}
