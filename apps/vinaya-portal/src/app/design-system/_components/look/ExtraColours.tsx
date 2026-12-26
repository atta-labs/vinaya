'use client'

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from '@vinaya/ui'
import { COLOUR_EXTRAS } from '../../_data/colour-roles'
import { useSchemes } from '../../_lib/theme-schemes'
import { Fact, Words } from '../page-parts'
import { SCHEMES, wear } from './scheme-ground'

/** The theme's values with no Tailwind name, each on both schemes' page. */
export function ExtraColours() {
  const schemes = useSchemes()
  return (
    <Table variant='docs' aria-label='Theme values with no Tailwind name'>
      <TableHeader>
        <TableRow>
          <TableHead scope='col'>Value</TableHead>
          <TableHead scope='col'>What it is for</TableHead>
          <TableHead scope='col'>Light, dark</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {COLOUR_EXTRAS.map(({ name, line }) => (
          <TableRow key={name}>
            <TableHead scope='row' className='h-auto py-3'>
              <Fact tone='foreground' className='whitespace-nowrap'>
                var(--{name})
              </Fact>
            </TableHead>
            <TableCell className='min-w-60 py-3'>
              <Text as='span' size='xs' tone='muted'>
                <Words>{line}</Words>
              </Text>
            </TableCell>
            <TableCell className='py-3'>
              <span aria-hidden className='flex w-fit overflow-hidden rounded-md border border-border'>
                {SCHEMES.map((scheme) => (
                  <span key={scheme} className='p-1.5' style={wear(schemes, scheme, { background: 'background' })}>
                    <span
                      className='block h-6 w-14 rounded-sm border'
                      style={wear(schemes, scheme, { background: name, borderColor: 'border' })}
                    />
                  </span>
                ))}
              </span>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
