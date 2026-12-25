'use client'

import { BuildArt } from '../../../../(site)/_components/loop-page/BuildArt'
import { Replay } from '../../sheet'

/** The Developer at work, as the build loop's page draws it, on the kit's one stage of 520 by 304. */
export function SmallPicture() {
  return (
    <Replay what='small picture'>
      {(run) => (
        <span className='block max-w-full overflow-hidden [zoom:0.62] sm:[zoom:0.9]'>
          <BuildArt key={run} />
        </span>
      )}
    </Replay>
  )
}
