import { Heading, ShowcasePage, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from '@vinaya/ui'
import { anchorOf, type Control, CONTROLS } from '../../_data/controls'
import { ANCHOR, Line, PAGE_TITLE, PageHead } from '../page-parts'
import { Block } from '../sheet'
import { ControlSpecimen, type SpecimenNeeds } from './specimens'

const KEYED = CONTROLS.filter((control: Control) => control.keys !== undefined) as readonly Control[]

/** Every control a page uses, on one sheet, and what the keyboard does with them. */
export function Controls({ themes }: SpecimenNeeds) {
  return (
    <ShowcasePage titleId={PAGE_TITLE}>
      <PageHead part='Controls' title='Controls' second='Only the ones a page uses'>
        Press them: they are the site’s own.
      </PageHead>
      <div>
        {CONTROLS.map(({ name, line }, at) => (
          <Block key={name} id={anchorOf(name)} level={2} group='Controls' at={at} name={name} line={line}>
            <ControlSpecimen name={name} themes={themes} />
          </Block>
        ))}
      </div>
      <section id='keyboard' aria-labelledby='keyboard-title' className={`flex flex-col gap-8 ${ANCHOR}`}>
        <div className='flex flex-col gap-3'>
          <Heading id='keyboard-title' level={2} variant='title' weight='semibold' tone='foreground'>
            By keyboard
          </Heading>
          <Line>This behaviour comes from one base, Ariakit</Line>
        </div>
        <Table variant='docs' aria-label='What the keyboard does'>
          <TableHeader>
            <TableRow>
              <TableHead scope='col'>Control</TableHead>
              <TableHead scope='col'>Keys</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {KEYED.map(({ name, keys }) => (
              <TableRow key={name}>
                <TableHead scope='row'>{name}</TableHead>
                <TableCell>
                  <Text as='span' size='sm' tone='muted'>
                    {keys}
                  </Text>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </ShowcasePage>
  )
}
