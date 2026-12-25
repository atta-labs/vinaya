'use client'

import { type ColorScheme, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from '@vinaya/ui'
import { Fragment, type ReactNode } from 'react'
import { COLOUR_GROUPS, COLOUR_MEETINGS, type ColourMeeting, type ColourRole } from '../../_data/colour-roles'
import { useSchemes } from '../../_lib/theme-schemes'
import { Fact, Words } from '../page-parts'
import { SCHEMES, wear } from './scheme-ground'
import { Verdict } from './Verdict'

/** One role in one scheme: the colour on its own ground, the values the theme holds now, and what they measure. */
function RoleInScheme({ role, scheme }: { role: ColourRole; scheme: ColorScheme }) {
  const schemes = useSchemes()
  const values = schemes?.[scheme]
  const { name, ink, edge, tests } = role
  return (
    <TableCell
      className='@max-3xl/tbl:block'
      style={wear(schemes, scheme, { background: 'background', color: 'foreground', borderColor: 'border' })}
    >
      <span className='flex items-center gap-3'>
        <span className='sr-only'>{scheme === 'light' ? 'In light: ' : 'In dark: '}</span>
        <span
          aria-hidden
          className='grid size-11 shrink-0 place-items-center rounded-md border'
          style={wear(schemes, scheme, {
            background: edge ? 'background' : name,
            borderColor: edge ? name : 'border',
            ...(ink && { color: ink })
          })}
        >
          {ink && (
            <Text as='span' size='sm' weight='semibold'>
              Aa
            </Text>
          )}
        </span>
        <span className='flex flex-1 flex-col gap-0.5'>
          <Text as='span' size='2xs' family='mono' className='whitespace-nowrap'>
            {values?.[name] || `var(--${name})`}
          </Text>
          {ink && (
            <Text
              as='span'
              size='2xs'
              family='mono'
              className='whitespace-nowrap'
              style={wear(schemes, scheme, { color: 'muted-foreground' })}
            >
              {values?.[ink] || `var(--${ink})`}
            </Text>
          )}
        </span>
        <Verdict scheme={scheme} tests={tests} />
      </span>
    </TableCell>
  )
}

/** Two roles as they meet: words set in the ink, or a box with the ink as its edge, on the ground they have. */
function MeetingInScheme({ meeting, scheme }: { meeting: ColourMeeting; scheme: ColorScheme }) {
  const schemes = useSchemes()
  const { ink, on, sample } = meeting
  const edge = sample.kind === 'edge'
  return (
    <TableCell
      className='@max-3xl/tbl:block'
      style={wear(schemes, scheme, { background: 'background', color: 'foreground', borderColor: 'border' })}
    >
      <span className='flex items-center justify-between gap-3'>
        <span className='sr-only'>{scheme === 'light' ? 'In light: ' : 'In dark: '}</span>
        <span
          className={edge ? 'rounded-md border-2 px-3 py-1.5' : 'rounded-md px-3 py-1.5'}
          style={wear(
            schemes,
            scheme,
            edge ? { background: on, borderColor: ink, color: 'foreground' } : { background: on, color: ink }
          )}
        >
          <Text as='span' size='sm' weight='medium' className='whitespace-nowrap'>
            {sample.words}
          </Text>
        </span>
        <Verdict scheme={scheme} tests={[meeting]} />
      </span>
    </TableCell>
  )
}

/** A band over the rows that belong together: their name, and what they are. */
function GroupRow({ name, line }: { name: string; line: string }) {
  return (
    <TableRow className='bg-secondary @max-3xl/tbl:block'>
      <TableHead scope='colgroup' colSpan={3} className='h-auto py-2.5 @max-3xl/tbl:block'>
        <span className='flex flex-wrap items-baseline gap-x-3'>
          <Text as='span' size='sm' weight='semibold' tone='foreground'>
            {name}
          </Text>
          <Text as='span' size='xs' weight='normal' tone='muted'>
            {line}
          </Text>
        </span>
      </TableHead>
    </TableRow>
  )
}

/** The head of a row: a role's name in mono, what it is for, and what else belongs to it. */
function RowHead({ name, line, children }: { name: string; line: string; children?: ReactNode }) {
  return (
    <TableHead scope='row' className='h-auto py-4 align-top @max-3xl/tbl:block'>
      <span className='flex flex-col gap-1.5'>
        <Text as='span' size='sm' family='mono' weight='semibold' tone='foreground'>
          {name}
        </Text>
        <Text as='span' size='xs' weight='normal' tone='muted' leading='normal'>
          <Words>{line}</Words>
        </Text>
        {children}
      </span>
    </TableHead>
  )
}

/**
 * Every colour role in both schemes at once. Where the table is too narrow for two halves side by side, a role's words
 * stand over them and the halves one under the other.
 */
export function RoleTable() {
  return (
    <Table variant='docs' aria-label='Colour roles in light and in dark'>
      <TableHeader className='@max-3xl/tbl:sr-only'>
        <TableRow>
          <TableHead scope='col' className='w-1/4'>
            Role
          </TableHead>
          <TableHead scope='col'>Light</TableHead>
          <TableHead scope='col'>Dark</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {COLOUR_GROUPS.map((group) => (
          <Fragment key={group.name}>
            <GroupRow name={group.name} line={group.line} />
            {group.roles.map((role) => (
              <TableRow key={role.name} className='@max-3xl/tbl:block'>
                <RowHead name={role.name} line={role.line}>
                  {role.classes.map((each) => (
                    <Fact key={each}>{each}</Fact>
                  ))}
                </RowHead>
                {SCHEMES.map((scheme) => (
                  <RoleInScheme key={scheme} role={role} scheme={scheme} />
                ))}
              </TableRow>
            ))}
          </Fragment>
        ))}
        <GroupRow name='Where two roles meet' line='An ink on a ground that is not its own pair' />
        {COLOUR_MEETINGS.map((meeting) => (
          <TableRow key={meeting.name} className='@max-3xl/tbl:block'>
            <RowHead name={meeting.name} line={meeting.line} />
            {SCHEMES.map((scheme) => (
              <MeetingInScheme key={scheme} meeting={meeting} scheme={scheme} />
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
