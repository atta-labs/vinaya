'use client'

import { Button, Input, ShowcaseGrid, ShowcaseTile, ShowcaseTilePicture, StatusMark, Toggle } from '@vinaya/ui'
import { CONTROLS_HREF, LOOK_HREF, PRODUCT_HREF } from '../../_data/nav'
import { StationTile, STATIONS } from '../../../(site)/_components/hero-canvas/product-showcase/HarnessShot'
import { MATERIALS } from '../look/material-samples'
import { MaterialPlate } from '../look/MaterialPlate'

const Look = () => (
  <div className='grid grid-cols-3 gap-3'>
    {MATERIALS.map((material) => (
      <MaterialPlate key={material.id} material={material} small className='h-28' />
    ))}
  </div>
)

const AT = ['done', 'working', 'back'] as const
const SHOWN = STATIONS.filter(({ key }) => ['planner', 'developer', 'gates'].includes(key))

const Product = () => (
  <div className='flex flex-col items-center gap-6'>
    <div className='flex gap-5'>
      {SHOWN.map((station, i) => (
        <StationTile key={station.key} station={station} at={AT[i] ?? 'idle'} size='lg' />
      ))}
    </div>
    <div className='flex gap-6'>
      <StatusMark kind='task' state='running' animated={false} />
      <StatusMark kind='task' state='merged' />
    </div>
  </div>
)

const Controls = () => (
  <div className='flex flex-col items-center gap-5'>
    <div className='flex items-center gap-3'>
      <Button>Install</Button>
      <Button variant='outline'>Expand</Button>
      <Toggle variant='chip' size='sm' pressed className='px-3'>
        All
      </Toggle>
    </div>
    <Input aria-label='Find' placeholder='Find in the terminal' className='max-w-64' />
  </div>
)

const DOORS = [
  { title: 'Look', href: LOOK_HREF, size: 'full', line: 'Material, colour, type and what moves.', Picture: Look },
  {
    title: 'Product',
    href: PRODUCT_HREF,
    size: 'md',
    line: 'Bento cards, panels, the Harness line, the Brain’s board.',
    Picture: Product
  },
  { title: 'Controls', href: CONTROLS_HREF, size: 'md', line: 'The few a page uses, on one sheet.', Picture: Controls }
] as const

/** The three pages, each a tile with a small picture of what stands there. The whole tile is one link, so nothing in its
 * picture can be pressed. */
export function Doors() {
  return (
    <ShowcaseGrid alive>
      {DOORS.map(({ title, href, size, line, Picture }) => (
        <ShowcaseTile
          key={title}
          size={size}
          compact
          title={title}
          href={href}
          pictureClassName='mask-none'
          picture={
            <ShowcaseTilePicture className='flex flex-col justify-center lg:py-4'>
              <div inert aria-hidden>
                <Picture />
              </div>
            </ShowcaseTilePicture>
          }
        >
          {line}
        </ShowcaseTile>
      ))}
    </ShowcaseGrid>
  )
}
