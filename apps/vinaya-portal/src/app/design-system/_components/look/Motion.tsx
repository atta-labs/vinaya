'use client'

import {
  ShowcaseHeading,
  SIGNATURE,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text
} from '@vinaya/ui'
import { ELEMENT_ICONS } from '../../../(site)/_components/icons/registry'
import { MOTION_RULES, MOVEMENTS } from '../../_data/look'
import { Fact, Line, Rows, Words } from '../page-parts'
import { OnScreen } from '../sheet'

const Gear = ELEMENT_ICONS.executing
const Branch = ELEMENT_ICONS['dev-process']

/** The drawn icons' one easing, by its own value, and two of them moving with it. */
function IconEasing() {
  return (
    <OnScreen className='flex flex-wrap items-center justify-center gap-x-10 gap-y-6'>
      <Gear />
      <Branch />
      <div className='flex flex-col gap-1.5'>
        <Line tone='foreground'>The drawn icons share one easing: a slow start, then speed, then a short stop.</Line>
        <Fact className='wrap-anywhere'>{`SIGNATURE = cubic-bezier(${SIGNATURE.join(', ')})`}</Fact>
      </div>
    </OnScreen>
  )
}

/** Motion: what moves, for how long and how, and the house rules. */
export function Motion() {
  return (
    <ShowcaseHeading
      id='motion-title'
      title='Cards never move'
      line='Under the pointer a tile changes its light. These are the real numbers in the code.'
    >
      <IconEasing />
      <Table variant='docs' aria-label='What moves, and for how long'>
        <TableHeader>
          <TableRow>
            {['What moves', 'In', 'Out', 'How'].map((name) => (
              <TableHead key={name} scope='col'>
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {MOVEMENTS.map(({ what, enter, leave, how }) => (
            <TableRow key={what}>
              <TableHead scope='row' className='h-auto min-w-48 py-4'>
                <Words>{what}</Words>
              </TableHead>
              <TableCell>{enter}</TableCell>
              <TableCell>{leave}</TableCell>
              <TableCell className='min-w-60'>
                <Text as='span' size='sm' tone='muted'>
                  <Words>{how}</Words>
                </Text>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Rows className='mx-auto w-full max-w-3xl'>
        {MOTION_RULES.map((rule) => (
          <li key={rule} className='py-4'>
            <Line tone='foreground'>{rule}</Line>
          </li>
        ))}
      </Rows>
    </ShowcaseHeading>
  )
}
