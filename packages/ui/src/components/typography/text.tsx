import * as React from 'react'
import { cn } from '../../lib/utils'
import type { TextProps, TextSize, TextSizeAt, TextVariant } from '../../types'
import { familyClasses, leadingClasses, toneClasses, trackingClasses, weightClasses } from './type-classes'

const sizeClasses: Record<TextSize, string> = {
  // the small print under a body line: a step under xs, in rem so it follows the root size
  '2xs': 'text-[0.6875rem]',
  xs: 'text-xs',
  sm: 'text-sm',
  md: 'text-base',
  lg: 'text-lg',
  xl: 'text-xl',
  '2xl': 'text-2xl'
}

// written out whole for each width, so Tailwind finds them
const smSizeClasses: Record<TextSize, string> = {
  '2xs': 'sm:text-[0.6875rem]',
  xs: 'sm:text-xs',
  sm: 'sm:text-sm',
  md: 'sm:text-base',
  lg: 'sm:text-lg',
  xl: 'sm:text-xl',
  '2xl': 'sm:text-2xl'
}
const lgSizeClasses: Record<TextSize, string> = {
  '2xs': 'lg:text-[0.6875rem]',
  xs: 'lg:text-xs',
  sm: 'lg:text-sm',
  md: 'lg:text-base',
  lg: 'lg:text-lg',
  xl: 'lg:text-xl',
  '2xl': 'lg:text-2xl'
}

function sizeOf(size: TextSize | TextSizeAt): string {
  if (typeof size === 'string') return sizeClasses[size]
  return cn(sizeClasses[size.base], size.sm && smSizeClasses[size.sm], size.lg && lgSizeClasses[size.lg])
}

/** A role's own type: `size` replaces every step of the role's size, and the other props come after its `style`. */
const roles: Record<TextVariant, { size: string; style: string }> = {
  eyebrow: { size: sizeClasses.xs, style: 'font-mono font-bold uppercase tracking-widest' },
  lead: { size: 'text-lg sm:text-xl', style: 'leading-normal' },
  intro: { size: 'text-xl sm:text-2xl', style: 'leading-snug' },
  title: { size: sizeClasses.xl, style: 'leading-tight tracking-tight' },
  figure: { size: 'text-4xl sm:text-6xl', style: 'leading-none tracking-tighter' },
  stat: { size: 'text-6xl sm:text-8xl', style: 'leading-none tracking-tighter' }
}

const Text = React.forwardRef<HTMLElement, TextProps>(
  (
    {
      as: Tag = 'p',
      variant,
      size,
      weight,
      family,
      tone,
      leading,
      tracking,
      caps,
      italic,
      className,
      children,
      ...props
    },
    ref
  ) => {
    const role = variant && roles[variant]
    return (
      <Tag
        ref={ref as any}
        className={cn(
          // a written prop beats the role: the size takes the place of the role's, the rest come after its style
          size ? sizeOf(size) : (role?.size ?? sizeClasses.md),
          role?.style,
          weight && weightClasses[weight],
          family && familyClasses[family],
          tone && toneClasses[tone],
          leading && leadingClasses[leading],
          tracking && trackingClasses[tracking],
          caps && 'uppercase',
          italic && 'italic',
          className
        )}
        {...props}
      >
        {children}
      </Tag>
    )
  }
)
Text.displayName = 'Text'

export { Text }
