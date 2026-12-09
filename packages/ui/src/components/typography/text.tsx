import * as React from 'react'
import { cn } from '../../lib/utils'
import type { TextProps, TextSize, TextVariant } from '../../types'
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

const variantClasses: Record<TextVariant, string> = {
  eyebrow: 'font-mono font-bold uppercase tracking-widest',
  lead: 'text-lg leading-normal sm:text-xl',
  intro: 'text-xl leading-snug sm:text-2xl',
  title: 'text-xl leading-tight tracking-tight',
  figure: 'text-4xl leading-none tracking-tighter sm:text-6xl',
  stat: 'text-6xl leading-none tracking-tighter sm:text-8xl',
  numeral: 'text-8xl font-extralight leading-none tracking-tighter sm:text-9xl'
}

/** The size a role starts from: an eyebrow is small, a role that carries its own size takes none. */
function sizeFor(variant: TextVariant | undefined, size: TextSize | undefined): TextSize | undefined {
  if (size) return size
  if (!variant) return 'md'
  return variant === 'eyebrow' ? 'xs' : undefined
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
    const resolvedSize = sizeFor(variant, size)
    return (
      <Tag
        ref={ref as any}
        className={cn(
          variant && variantClasses[variant],
          resolvedSize && sizeClasses[resolvedSize],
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
