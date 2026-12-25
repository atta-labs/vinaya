'use client'

import { CraftedHexagon, EngravedMark, Frame, FrameSurface } from '@vinaya/ui'
import { MISSION_CONTROL_ENGRAVING, STATISTICS_ENGRAVING } from '../../../../(site)/_components/engravings'
import { State, States } from '../../sheet'

export function HexagonTile() {
  return (
    <States label='The hexagon tile'>
      <State name='Whole'>
        <Frame>
          <FrameSurface className='grid size-24 place-items-center'>
            <CraftedHexagon className='w-10' />
          </FrameSurface>
        </Frame>
      </State>
      <State name='Right half'>
        <Frame>
          <FrameSurface className='grid size-24 place-items-center'>
            <CraftedHexagon half className='w-12' />
          </FrameSurface>
        </Frame>
      </State>
    </States>
  )
}

const MARKS = [
  { name: 'Vinaya', engraving: undefined },
  { name: 'Mission Control', engraving: MISSION_CONTROL_ENGRAVING },
  { name: 'Statistics', engraving: STATISTICS_ENGRAVING }
]

export function Engraved() {
  return (
    <States label='Engraved marks'>
      {MARKS.map(({ name, engraving }) => (
        <State key={name} name={name}>
          <Frame>
            <FrameSurface className='grid size-36 place-items-center'>
              <EngravedMark engraving={engraving} className='w-20' />
            </FrameSurface>
          </Frame>
        </State>
      ))}
    </States>
  )
}
