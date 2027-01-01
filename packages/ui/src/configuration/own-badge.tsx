import { Badge } from '../components'
import { Laptop, Lock, ShieldCheck } from 'lucide-react'

/**
 * Who a setting belongs to, when it is not simply the team's: `yours` is changed on this computer, `any` can be, and
 * `careful` can be too, but only to a stricter value; `locked` is one the team lets nobody change alone. On a section's
 * title, `count` says how many of its settings that is.
 */
export type OwnState = 'yours' | 'any' | 'careful' | 'locked'

const SIGNS = {
  yours: { Icon: Laptop, words: 'Yours' },
  any: { Icon: Laptop, words: 'Can be yours' },
  careful: { Icon: ShieldCheck, words: 'Can be stricter' },
  locked: { Icon: Lock, words: 'Locked by the team' }
}

export function OwnBadge({ state, count }: { state: OwnState; count?: number }) {
  const { Icon, words } = SIGNS[state]
  const mine = state === 'yours'
  return (
    <Badge
      size='xs'
      variant={mine ? 'outline' : 'label'}
      tone={mine ? 'accent' : undefined}
      data-slot='own-badge'
      className='gap-1 align-middle whitespace-nowrap'
    >
      <Icon aria-hidden className='size-3 shrink-0' />
      {count === undefined
        ? words
        : mine
          ? `${count} ${count === 1 ? 'is' : 'are'} yours`
          : `${count} ${words.toLowerCase()}`}
    </Badge>
  )
}
