import type * as React from 'react'
import { cn } from '../lib/utils'

type BadgeVariant = 'default' | 'secondary' | 'outline' | 'label' | 'code' | 'status'
type BadgeSize = '2xs' | 'xs' | 'sm' | 'md'
/** A status colour on an outlined badge: its text and a light border in that colour. */
type BadgeTone = 'primary' | 'accent' | 'success' | 'warning' | 'destructive'

type BadgeProps = Omit<React.ComponentProps<'span'>, 'onClick'> & {
  size?: BadgeSize
  variant?: BadgeVariant
  tone?: BadgeTone
}

const sizeClasses: Record<BadgeSize, string> = {
  '2xs': 'h-4 px-1.5 text-[9px]',
  xs: 'px-1.5 py-0.5 text-xs',
  sm: 'px-2.5 py-0.5 text-xs',
  md: 'px-3 py-1.5 text-sm'
}

const variantClasses: Record<BadgeVariant, string> = {
  default: 'bg-primary text-primary-foreground',
  secondary: 'bg-secondary text-secondary-foreground',
  outline: 'border border-border bg-background text-foreground',
  // a quiet outlined tag: regular weight, muted ink
  label: 'border border-border bg-background font-normal text-muted-foreground',
  // a label set in mono: an identifier, a version, a type
  code: 'border border-border bg-background font-mono font-normal text-muted-foreground',
  // a status pill: a dot in the tone's colour, the label in plain ink, so it reads on either scheme
  status:
    "gap-1.5 rounded-full border border-border bg-background font-mono font-normal text-foreground before:size-1.5 before:shrink-0 before:rounded-full before:bg-muted-foreground before:content-['']"
}

const toneClasses: Record<BadgeTone, string> = {
  primary: 'border-primary/40 text-primary',
  accent: 'border-ring/40 text-ring-ink',
  success: 'border-success/40 text-success',
  warning: 'border-warning/40 text-warning-ink',
  destructive: 'border-destructive/40 text-destructive'
}

/** On a status pill the tone tints the border, the fill and the dot; the label keeps its plain ink. */
const statusToneClasses: Record<BadgeTone, string> = {
  primary: 'border-primary/40 bg-primary/10 before:bg-primary',
  accent: 'border-ring/40 bg-ring/12 before:bg-ring',
  success: 'border-success/40 bg-success/12 before:bg-success',
  warning: 'border-warning/40 bg-warning/12 before:bg-warning',
  destructive: 'border-destructive/40 bg-destructive/12 before:bg-destructive'
}

/** A small tag: a state, a kind, an identifier. It is never pressed itself: wrap it in a `NextLink` or a `Button`. */
function Badge({ size = 'md', variant = 'default', tone, className, ...props }: BadgeProps) {
  return (
    <span
      data-slot='badge'
      className={cn(
        'inline-flex items-center justify-center rounded-md font-medium',
        sizeClasses[size],
        variantClasses[variant],
        tone && (variant === 'status' ? statusToneClasses[tone] : toneClasses[tone]),
        className
      )}
      {...props}
    />
  )
}

export { Badge, type BadgeProps, type BadgeSize, type BadgeTone, type BadgeVariant }
