import type * as React from 'react'
import { cn } from '../lib/utils'
import { STATUS_INK, type StatusRole } from './status-table'
import { Text } from './typography/text'

export type StatTone = StatusRole | 'primary'

export type StatProps = Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & {
  /** The figure, already written. `null` when it is not known: it draws a dash and says so in speech, never a zero. */
  value: React.ReactNode
  /** What the figure counts. */
  label: React.ReactNode
  /** One line more under the label: what it rests on, or what it was before. */
  note?: React.ReactNode
  /** Several such lines, one under the other, after `note`. Keep to three: more is a `DescriptionList`. */
  notes?: readonly React.ReactNode[]
  /** The figure's colour: a status, never a mood. */
  tone?: StatTone
  /** `row` sets the label beside the figure, for a strip of them; `stack` sets it under. */
  layout?: 'row' | 'stack'
  /**
   * `sm` with a small tracked label; `lg` with a line of text, for the one figure of a card; `md` with the label and the
   * notes in body text, for a figure whose words are read with it.
   */
  size?: 'sm' | 'md' | 'lg'
  /** The one figure of a strip that calls for a person: larger, bold, figure and label both in the ink of what holds them. */
  emphasis?: boolean
}

/** One figure and what it counts. Plain spans, so it stands inside a `Toggle` or a `Card` alike. */
export function Stat({
  value,
  label,
  note,
  notes,
  tone = 'foreground',
  layout = 'stack',
  size = 'sm',
  emphasis = false,
  className,
  ...props
}: StatProps) {
  const known = value !== null && value !== undefined
  const large = size === 'lg'
  const body = size === 'md'
  const ink = !known ? STATUS_INK['muted-foreground'] : tone === 'primary' ? 'text-primary' : STATUS_INK[tone]
  return (
    <span
      data-slot='stat'
      className={cn(
        layout === 'row' ? 'flex items-center gap-2.5' : cn('flex flex-col', !body && 'gap-1.5'),
        className
      )}
      {...props}
    >
      <Text
        as='span'
        family={body ? undefined : 'mono'}
        size={emphasis || body ? '2xl' : 'xl'}
        weight={emphasis ? 'bold' : body ? 'semibold' : 'medium'}
        leading={body ? undefined : 'none'}
        aria-hidden={known ? undefined : true}
        data-slot='stat-value'
        className={cn('tabular-nums', large && 'text-3xl leading-none', emphasis && known ? undefined : ink)}
      >
        {known ? value : '—'}
      </Text>
      {known ? null : <span className='sr-only'>not known</span>}
      {body ? (
        <Text as='span' weight='normal' tone={emphasis ? undefined : 'foreground'} data-slot='stat-label'>
          {label}
        </Text>
      ) : large ? (
        <Text as='span' size='md' tone={emphasis ? undefined : 'muted'} leading='snug' data-slot='stat-label'>
          {label}
        </Text>
      ) : (
        <Text
          as='span'
          family='mono'
          size={emphasis ? 'sm' : 'xs'}
          weight={emphasis ? 'bold' : undefined}
          tone={emphasis ? undefined : 'muted'}
          tracking='widest'
          caps
          data-slot='stat-label'
        >
          {label}
        </Text>
      )}
      {[note, ...(notes ?? [])].map((each, at) =>
        each ? (
          <Text
            key={at}
            as='span'
            size={body ? 'md' : 'sm'}
            weight={body ? 'normal' : undefined}
            tone='muted'
            data-slot='stat-note'
          >
            {each}
          </Text>
        ) : null
      )}
    </span>
  )
}
