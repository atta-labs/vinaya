import { Badge } from '@vinaya/ui'

/** Whether a Brain part has its screen today, or a command with the screen still planned. */
export type PartStatus = 'built' | 'command'

/** The badge a Brain part's head carries: built and running in the local app today, or a command whose screen is planned. */
export function PartBadge({ status }: { status: PartStatus }) {
  return status === 'built' ? (
    <Badge variant='status' tone='success' size='sm'>
      Built · local app today
    </Badge>
  ) : (
    <Badge variant='status' size='sm' className='text-muted-foreground'>
      Command built · screen planned
    </Badge>
  )
}
