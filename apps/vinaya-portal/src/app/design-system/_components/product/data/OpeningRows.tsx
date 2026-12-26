'use client'

import {
  ScoreBadge,
  Table,
  TableBody,
  TableCell,
  TableDisclosureRow,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useOpenRow
} from '@vinaya/ui'

const RUNS = [
  { id: 'monday', day: 'Monday', at: '09:12', right: 24, took: '6m 40s', line: 'Every check passed at the first try.' },
  {
    id: 'tuesday',
    day: 'Tuesday',
    at: '09:08',
    right: 22,
    took: '7m 05s',
    line: 'Two checks timed out while the package registry was slow. Both passed an hour later.'
  },
  { id: 'wednesday', day: 'Wednesday', at: '09:15', right: 24, took: '6m 31s', line: 'Every check passed again.' }
]

export function OpeningRows() {
  const { open, toggle } = useOpenRow('tuesday')
  return (
    <Table aria-label='Runs of the checks'>
      <TableHeader>
        <TableRow className='text-base'>
          <TableHead>Run</TableHead>
          <TableHead>Passed</TableHead>
          <TableHead className='text-right max-md:hidden'>Took</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {RUNS.map((run) => (
          <TableDisclosureRow
            key={run.id}
            id={`run-${run.id}`}
            open={open === run.id}
            onToggle={() => toggle(run.id)}
            title={run.day}
            line={run.at}
            columns={3}
            detail={
              <Text tone='muted' className='max-w-160 pl-6'>
                {run.line}
              </Text>
            }
          >
            <TableCell className='py-1.5'>
              <ScoreBadge right={run.right} tries={24} />
            </TableCell>
            <TableCell className='py-1.5 text-right tabular-nums max-md:hidden'>{run.took}</TableCell>
          </TableDisclosureRow>
        ))}
      </TableBody>
    </Table>
  )
}
