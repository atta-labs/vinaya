'use client'

import { Button, Input, ShowcaseGrid, ShowcaseTile, ShowcaseTilePicture, StatusMark, Text, Toggle } from '@vinaya/ui'
import { KEPT } from '../../_data/kept'
import { CONTROLS_HREF, GUIDANCE_HREF, LOOK_HREF, PRODUCT_HREF } from '../../_data/nav'
import { AgentStation, STATIONS } from '@/app/(site)/_components/hero-canvas/product-showcase/HarnessShot'
import { MATERIALS } from '../look/material-samples'
import { MaterialPlate } from '../look/MaterialPlate'
import { Fact, Rows } from '../page-parts'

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
        <AgentStation key={station.key} station={station} at={AT[i] ?? 'idle'} size='lg' />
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

const KEPT_SHOWN = KEPT.filter(({ id }) => ['kept-rules', 'kept-check', 'kept-tests'].includes(id))

/** Three of the groups, each with the name of its first file. */
const Guidance = () => (
  <Rows>
    {KEPT_SHOWN.map(({ id, name, keepers }) => (
      <li key={id} className='flex items-baseline justify-between gap-4 py-2.5'>
        <Text as='span' size='sm' weight='medium' tone='foreground'>
          {name}
        </Text>
        <Fact>{keepers[0]?.paths[0]?.split('/').at(-1)}</Fact>
      </li>
    ))}
  </Rows>
)

const DOORS = [
  { title: 'Look', href: LOOK_HREF, line: 'Material, colour, type and what moves.', Picture: Look },
  {
    title: 'Product',
    href: PRODUCT_HREF,
    line: 'Bento cards, panels, the Harness line, the Brain’s board.',
    Picture: Product
  },
  { title: 'Controls', href: CONTROLS_HREF, line: 'The few a page uses, on one sheet.', Picture: Controls },
  {
    title: 'Guidance',
    href: GUIDANCE_HREF,
    line: 'The rules, skills, checks and tests that keep it.',
    Picture: Guidance
  }
] as const

/** The other pages, two to a row, each a tile with a small picture of what stands there. The whole tile is one link, so
 * nothing in its picture can be pressed. */
export function Doors() {
  return (
    <ShowcaseGrid alive>
      {DOORS.map(({ title, href, line, Picture }) => (
        <ShowcaseTile
          key={title}
          size='md'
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
