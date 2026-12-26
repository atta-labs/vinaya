'use client'

import { createContext, type ReactNode, useContext } from 'react'
import { cn } from '../lib/utils'
import { Badge, type BadgeProps, type BadgeTone } from './badge'
import { Text } from './typography/text'

export type ScoreBadgeVariant = 'pill' | 'plain'

const VariantContext = createContext<ScoreBadgeVariant>('pill')

/** The look of every score inside it that is not told its own. Each table of the library sets `plain` for what it holds. */
export function ScoreBadgeLook({ variant, children }: { variant: ScoreBadgeVariant; children: ReactNode }) {
  return <VariantContext.Provider value={variant}>{children}</VariantContext.Provider>
}

export type ScoreBadgeProps = Omit<BadgeProps, 'variant' | 'size' | 'tone' | 'children'> & {
  /**
   * `pill`: a bordered badge, for a score that stands on its own. `plain`: a dot and body text with no edge and no fill,
   * so a column of them reads as one line of dots and figures. Inside a `Table` or a `ComparisonTable` it is `plain` unless told.
   */
  variant?: ScoreBadgeVariant
} & (
    | {
        /** How many of the tries were right. */
        right: number
        tries: number
        label?: undefined
        tone?: undefined
      }
    | {
        /** Words in place of the score, for tries that make none: they were stopped, or never ran. */
        label: ReactNode
        /** The badge's tone, none for a neutral one. `muted` is quiet words: no pill, and a hollow dot where it is plain. */
        tone?: BadgeTone | 'muted'
        right?: number
        tries?: number
      }
  )

/** Green when every try was right, red when none was, amber between. No tries say nothing, so they take no tone. */
function toneOf(right: number, tries: number): BadgeTone | undefined {
  if (tries === 0) return undefined
  if (right === tries) return 'success'
  return right === 0 ? 'destructive' : 'warning'
}

/** The plain look's dot, level with the first line of its words. */
const PLAIN =
  "inline-flex items-start gap-2 tabular-nums before:mt-2 before:size-2 before:shrink-0 before:rounded-full before:content-['']"

const DOT: Record<BadgeTone | 'muted' | 'none', string> = {
  primary: 'before:bg-primary',
  accent: 'before:bg-ring',
  success: 'before:bg-success',
  warning: 'before:bg-warning',
  destructive: 'before:bg-destructive',
  none: 'before:bg-muted-foreground',
  muted: 'before:border before:border-muted-foreground'
}

/** Right out of tries, as "3 of 5", or "3/5" on a phone. With a `label`, the state that stands where a score would. */
export function ScoreBadge({ right = 0, tries = 0, label, tone, variant: own, className, ...props }: ScoreBadgeProps) {
  const around = useContext(VariantContext)
  const variant = own ?? around
  const said =
    label === undefined ? (
      <>
        <span aria-hidden className='max-md:hidden'>
          {right} of {tries}
        </span>
        <span aria-hidden className='md:hidden'>
          {right}/{tries}
        </span>
        <span className='sr-only'>
          {right} of {tries} right
        </span>
      </>
    ) : (
      label
    )
  const shown = label === undefined ? toneOf(right, tries) : tone
  if (variant === 'plain')
    return (
      <Text
        as='span'
        weight='normal'
        tone={shown === 'muted' ? 'muted' : 'foreground'}
        className={cn(PLAIN, DOT[shown ?? 'none'], label === undefined && 'whitespace-nowrap', className)}
        {...props}
        data-slot='score-badge'
        data-variant='plain'
      >
        <span>{said}</span>
      </Text>
    )
  if (shown === 'muted')
    return (
      <Text as='span' tone='muted' className={className} {...props} data-slot='score-badge' data-variant='pill'>
        {said}
      </Text>
    )
  return (
    <Badge
      variant='status'
      size='md'
      tone={shown}
      className={cn('whitespace-nowrap tabular-nums max-md:px-2', className)}
      {...props}
      data-slot='score-badge'
      data-variant='pill'
    >
      {said}
    </Badge>
  )
}
