import { Badge } from '../components'
import { Laptop } from 'lucide-react'

/**
 * On a setting a developer may change for their own computer: whether they did. The team's settings carry nothing.
 * On a section's title, `count` says how many of its settings that is.
 */
export function OwnBadge({ mine, count }: { mine: boolean; count?: number }) {
  const words = mine ? 'Yours' : 'Can be yours'
  return (
    <Badge
      size='xs'
      variant={mine ? 'outline' : 'label'}
      tone={mine ? 'accent' : undefined}
      data-slot='own-badge'
      className='gap-1 align-middle whitespace-nowrap'
    >
      <Laptop aria-hidden className='size-3 shrink-0' />
      {count === undefined ? words : mine ? `${count} ${count === 1 ? 'is' : 'are'} yours` : `${count} can be yours`}
    </Badge>
  )
}
