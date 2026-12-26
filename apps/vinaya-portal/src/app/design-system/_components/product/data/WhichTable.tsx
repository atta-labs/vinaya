import { Code, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from '@vinaya/ui'

const CHOICES = [
  { need: 'The same facts about several things', use: 'Table' },
  { need: 'A row with more to say than fits in it', use: 'TableDisclosureRow' },
  { need: 'The same things compared across columns', use: 'ComparisonTable' }
]

/** Which part to take for which table, itself a plain one. */
export function WhichTable() {
  return (
    <Table aria-label='Which table to use'>
      <TableHeader>
        <TableRow className='text-base'>
          <TableHead>You need</TableHead>
          <TableHead>Use</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {CHOICES.map(({ need, use }) => (
          <TableRow key={use} className='text-base'>
            <TableHead scope='row' className='font-normal text-foreground'>
              {need}
            </TableHead>
            <TableCell>
              <Code>{use}</Code>
            </TableCell>
          </TableRow>
        ))}
        <TableRow className='text-base'>
          <TableHead scope='row' className='font-normal text-foreground'>
            Sorting, filtering or pages
          </TableHead>
          <TableCell>
            <Text as='span' tone='muted'>
              Ask first: it is added to the library on TanStack Table, under the same parts
            </Text>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  )
}
