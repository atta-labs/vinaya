'use client'

import { EngravedMark, Frame, FrameSurface, NextLink, ShowcaseHeading, Text } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { CARVED } from '../../_data/look'
import { Line } from '../page-parts'
import { Replay } from '../sheet'

const SIZE = 'w-28 md:w-32'
const PLATE = 'grid h-64 place-items-center md:h-80'

/** The mark on its plate, with its name and one line under it. */
function CarvedState({ name, line, children }: { name: string; line: string; children: ReactNode }) {
  return (
    <figure className='flex min-w-0 flex-col gap-3'>
      <Frame>{children}</Frame>
      <figcaption className='flex flex-col gap-0.5'>
        <Text as='span' size='xs' tone='foreground'>
          {name}
        </Text>
        <Text as='span' size='xs' tone='muted'>
          {line}
        </Text>
      </figcaption>
    </figure>
  )
}

/** The carved mark at rest, and one in a link, which the fire cuts as it comes into view and runs through again. */
export function Carved() {
  const { what, where, rest, live, rule } = CARVED
  return (
    <ShowcaseHeading id='carved-title' title='Carved' line={what}>
      <div className='flex flex-col gap-8'>
        <Line>{where}</Line>
        <div className='grid gap-x-3 gap-y-8 md:grid-cols-2'>
          <CarvedState {...rest}>
            <FrameSurface className={PLATE}>
              <EngravedMark hover={false} className={SIZE} />
            </FrameSurface>
          </CarvedState>
          <div className='flex min-w-0 flex-col items-start gap-5 *:first:w-full'>
            <Replay what='fire'>
              {(run) => (
                <CarvedState {...live}>
                  <FrameSurface>
                    <NextLink
                      href='/design-system/product#engraved-mark'
                      variant='unstyled'
                      aria-label='The engraved marks, on the Product page'
                      className={`rounded-xl ${PLATE}`}
                    >
                      <EngravedMark key={run} fire className={SIZE} />
                    </NextLink>
                  </FrameSurface>
                </CarvedState>
              )}
            </Replay>
          </div>
        </div>
        <Line>{rule}</Line>
      </div>
    </ShowcaseHeading>
  )
}
