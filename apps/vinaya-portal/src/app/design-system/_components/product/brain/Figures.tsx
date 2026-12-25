'use client'

import { ChromeFrame, StatisticsCountStrip } from '@vinaya/ui'
import { COUNTS } from './demo'

export function Figures() {
  return (
    <ChromeFrame variant='window' className='w-full'>
      <StatisticsCountStrip counts={COUNTS} label='An example of a figure strip' />
    </ChromeFrame>
  )
}
