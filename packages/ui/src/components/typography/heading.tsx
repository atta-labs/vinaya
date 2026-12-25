import * as React from 'react'
import { cn } from '../../lib/utils'
import type { HeadingLevel, HeadingProps, HeadingSize, HeadingVariant } from '../../types/typography/heading'
import { familyClasses, leadingClasses, toneClasses, trackingClasses, weightClasses } from './type-classes'

const defaultSizeByLevel: Record<HeadingLevel, string> = {
  1: 'text-4xl',
  2: 'text-3xl',
  3: 'text-2xl',
  4: 'text-xl',
  5: 'text-lg',
  6: 'text-base'
}

const sizeClasses: Record<HeadingSize, string> = {
  xs: 'text-xs',
  sm: 'text-sm',
  md: 'text-base',
  lg: 'text-lg',
  xl: 'text-xl',
  '2xl': 'text-2xl',
  '3xl': 'text-3xl',
  '4xl': 'text-4xl'
}

/** A role's own type. Each part gives way to the prop that sets it: `size` replaces every step of the role's size. */
const roles: Record<HeadingVariant, { size: string; leading: string; weight?: string; tracking?: string }> = {
  display: { size: 'text-5xl sm:text-6xl lg:text-7xl', leading: 'leading-none', tracking: 'tracking-tighter' },
  headline: { size: 'text-4xl sm:text-6xl', leading: 'leading-none', tracking: 'tracking-tighter' },
  page: { size: 'text-4xl sm:text-5xl', leading: 'leading-tight' },
  title: { size: 'text-2xl sm:text-3xl', leading: 'leading-tight' },
  subtitle: { size: 'text-lg', leading: 'leading-snug' },
  docTitle: { size: 'text-4xl', leading: 'leading-tight', weight: 'font-semibold' },
  docSection: { size: 'text-2xl', leading: 'leading-snug', weight: 'font-semibold' },
  docSubsection: { size: 'text-lg', leading: 'leading-snug', weight: 'font-semibold' }
}

const Heading = React.forwardRef<HTMLHeadingElement, HeadingProps>(
  (
    { level = 2, variant, size, weight, family, tone, leading, tracking, caps, plain, className, children, ...props },
    ref
  ) => {
    const Tag = (plain ? 'div' : `h${level}`) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
    const role = variant && roles[variant]

    return (
      <Tag
        ref={ref}
        className={cn(
          // a written prop, else the role's own, else the heading's default; the size first, since a later size would
          // take the line height with it
          size ? sizeClasses[size] : (role?.size ?? defaultSizeByLevel[level]),
          leading ? leadingClasses[leading] : role?.leading,
          weight ? weightClasses[weight] : (role?.weight ?? weightClasses.bold),
          tracking ? trackingClasses[tracking] : (role?.tracking ?? trackingClasses.tight),
          family && familyClasses[family],
          tone && toneClasses[tone],
          caps && 'uppercase',
          className
        )}
        {...props}
      >
        {children}
      </Tag>
    )
  }
)
Heading.displayName = 'Heading'

export { Heading }
