'use client'

import { Badge } from '@vinaya/ui'
import { FlowLink } from '../../../../(site)/_components/hero-canvas/product-showcase/FlowLink'
import { OnScreen, Replay } from '../../sheet'

export function Flow() {
  return (
    <Replay what='flow link'>
      {(run) => (
        <OnScreen className='flex flex-wrap items-center gap-3'>
          <Badge variant='code' size='sm' className='whitespace-nowrap'>
            the Log
          </Badge>
          <FlowLink key={run} label='every event' />
          <Badge variant='code' size='sm' className='whitespace-nowrap'>
            Mission Control
          </Badge>
        </OnScreen>
      )}
    </Replay>
  )
}
