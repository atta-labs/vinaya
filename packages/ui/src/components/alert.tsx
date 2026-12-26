import { CircleAlert, Info, type LucideIcon, TriangleAlert } from 'lucide-react'
import type * as React from 'react'
import { cn } from '../lib/utils'
import type { HeadingLevel } from '../types'
import { STATUS_INK, type StatusRole } from './status-table'
import { Heading } from './typography/heading'
import { Text } from './typography/text'

export type AlertVariant = 'info' | 'warning' | 'destructive'

const VARIANTS: Record<AlertVariant, { icon: LucideIcon; tone: StatusRole; role: 'status' | 'alert' }> = {
  info: { icon: Info, tone: 'muted-foreground', role: 'status' },
  warning: { icon: TriangleAlert, tone: 'warning', role: 'status' },
  destructive: { icon: CircleAlert, tone: 'destructive', role: 'alert' }
}

/** The box of a strong notice: a soft fill and edge in its colour, its title in that colour too, the rest in plain ink. */
const STRONG: Record<Exclude<AlertVariant, 'info'>, string> = {
  warning: 'border-warning/40 bg-warning/10 [&_[data-slot=alert-title]]:text-warning-ink',
  // a step paler than the warning's, so the title still reads on it in the dark scheme
  destructive: 'border-destructive/40 bg-destructive/8 [&_[data-slot=alert-title]]:text-destructive'
}

export type AlertProps = React.HTMLAttributes<HTMLDivElement> &
  (
    | { variant?: 'info'; emphasis?: 'quiet' }
    | {
        variant: Exclude<AlertVariant, 'info'>
        /** `strong` draws the box that calls a person to act. Only for work that waits on them; `quiet` for all else. */
        emphasis?: 'quiet' | 'strong'
      }
  )

/**
 * A notice beside content that stands: something to know, something that needs a person, something that failed. In the
 * same calm look as `StatePanel`, which takes the place of content that is not there: no box, a small thin sign, a
 * colour only on the sign of a warning or a failure. It is spoken when it appears; a notice whose words keep changing,
 * such as a running clock, takes `role='region'` and a name instead. `emphasis='strong'` is the one loud form: work has
 * stopped until a person acts.
 */
export function Alert({ variant = 'info', emphasis = 'quiet', className, children, ...props }: AlertProps) {
  const { icon: Icon, tone, role } = VARIANTS[variant]
  return (
    <div
      role={role}
      data-slot='alert'
      data-variant={variant}
      data-emphasis={emphasis}
      className={cn(
        'flex items-start gap-2.5',
        emphasis === 'strong' &&
          variant !== 'info' && ['rounded-lg border p-4 [&_[data-slot=alert-title]]:font-semibold', STRONG[variant]],
        className
      )}
      {...props}
    >
      <Icon aria-hidden strokeWidth={1.5} className={cn('mt-0.5 size-4 shrink-0', STATUS_INK[tone])} />
      <div className='flex min-w-0 flex-1 flex-col gap-1'>{children}</div>
    </div>
  )
}

export type AlertTitleProps = {
  /** Makes it a heading of this level; without it, it is plain text and adds nothing to the page's outline. */
  level?: HeadingLevel
  className?: string
  children: React.ReactNode
}

/** What is so, in one short sentence. */
export function AlertTitle({ level, className, children }: AlertTitleProps) {
  const type = { size: 'sm', weight: 'normal', leading: 'snug', tone: 'foreground', className } as const
  return level === undefined ? (
    <Text as='div' data-slot='alert-title' {...type}>
      {children}
    </Text>
  ) : (
    <Heading level={level} tracking='normal' data-slot='alert-title' {...type}>
      {children}
    </Heading>
  )
}

/** What it means, or what to do about it. */
export function AlertDescription({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <Text
      as='div'
      size='sm'
      tone='muted'
      leading='normal'
      data-slot='alert-description'
      className={cn('wrap-anywhere', className)}
      {...props}
    />
  )
}

/** The way on: a command to copy, a button, a link. */
export function AlertAction({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot='alert-action'
      className={cn('flex min-w-0 flex-wrap items-center gap-2 pt-1.5', className)}
      {...props}
    />
  )
}
