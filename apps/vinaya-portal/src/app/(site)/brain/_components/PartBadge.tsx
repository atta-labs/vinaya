import { Badge } from '@vinaya/ui'

/** Whether a Brain part runs today or is only defined. */
export type PartStatus = 'built' | 'defined'

/** The badge a Brain part's head carries: built and running in the local app today, or defined and not built yet. */
export function PartBadge({ status }: { status: PartStatus }) {
  return status === 'built' ? (
    <Badge variant='status' tone='success' size='sm' className='text-success'>
      Built · local app today
    </Badge>
  ) : (
    <Badge variant='status' size='sm' className='text-muted-foreground'>
      Defined · not built yet
    </Badge>
  )
}
