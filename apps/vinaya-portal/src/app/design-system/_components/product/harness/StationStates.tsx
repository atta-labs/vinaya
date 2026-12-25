'use client'

import { type At, StationTile, STATIONS } from '../../../../(site)/_components/hero-canvas/product-showcase/HarnessShot'
import { State, States } from '../../sheet'

/** A station's four states, in the words the page uses for them. */
export const STATION_WORDS: Record<At, string> = { idle: 'Idle', working: 'Working', done: 'Done', back: 'Sent back' }

const developer = STATIONS.find(({ key }) => key === 'developer')

export function StationStates() {
  if (!developer) return null
  return (
    <States label='States of a station'>
      {(Object.keys(STATION_WORDS) as At[]).map((at) => (
        <State key={at} name={STATION_WORDS[at]}>
          <StationTile station={developer} at={at} size='lg' />
        </State>
      ))}
    </States>
  )
}
