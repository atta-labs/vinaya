import type * as React from 'react'
import { cn } from '../lib/utils'
import type { TypeTone } from '../types'
import { Text } from './typography/text'

export type DescriptionListProps = React.HTMLAttributes<HTMLDListElement>

/** Facts about one thing, each a name and its value. Several things with the same facts are a `Table`. */
export function DescriptionList({ className, ...props }: DescriptionListProps) {
  return <dl data-slot='description-list' className={cn('m-0 flex flex-col gap-2.5', className)} {...props} />
}

export type DescriptionItemProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> & {
  /** The fact's name. */
  term: React.ReactNode
  /** Its value; `unknown` in words when it is not known. */
  children: React.ReactNode
  /** The value's colour, where it is itself a status. */
  tone?: TypeTone
  /** The name's colour: `muted` where the values are what is read. */
  termTone?: TypeTone
  size?: 'xs' | 'sm' | 'md'
  /** The value stands under its name, for facts laid out in columns. */
  stacked?: boolean
}

/** One fact: its name at the left, its value at the right, on a line of its own where the two do not fit. */
export function DescriptionItem({
  term,
  children,
  tone,
  termTone = 'foreground',
  size = 'sm',
  stacked = false,
  className,
  ...props
}: DescriptionItemProps) {
  return (
    <div
      data-slot='description-item'
      className={cn(
        'flex gap-y-1',
        stacked ? 'min-w-0 flex-col' : 'flex-wrap items-baseline justify-between gap-x-3',
        className
      )}
      {...props}
    >
      <Text as='dt' size={size} tone={termTone}>
        {term}
      </Text>
      <Text as='dd' size={size} family='mono' tone={tone} className='m-0 wrap-anywhere'>
        {children}
      </Text>
    </div>
  )
}
