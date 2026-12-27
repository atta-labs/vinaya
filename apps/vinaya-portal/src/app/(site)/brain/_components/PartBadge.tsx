import { Badge } from '@vinaya/ui'

/** The badge of a Brain part that is a command today, its screen still planned. A part with its screen carries none. */
export function PartBadge() {
  return (
    <Badge variant='status' size='sm' className='text-muted-foreground'>
      Command built · screen planned
    </Badge>
  )
}
