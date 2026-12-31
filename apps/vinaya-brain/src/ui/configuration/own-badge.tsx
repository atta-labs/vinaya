import { Badge } from '@vinaya/ui'
import { Laptop } from 'lucide-react'

/** On a setting a developer may change for their own computer: whether they did. The team's settings carry nothing. */
export function OwnBadge({ mine }: { mine: boolean }) {
  return (
    <Badge
      size='xs'
      variant={mine ? 'outline' : 'label'}
      tone={mine ? 'accent' : undefined}
      data-slot='own-badge'
      className='gap-1 align-middle whitespace-nowrap'
    >
      <Laptop aria-hidden className='size-3 shrink-0' />
      {mine ? 'Yours' : 'Can be yours'}
    </Badge>
  )
}
