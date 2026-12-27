import type { HTMLAttributes } from 'react'
import { CARD_TONE, CONTAINER_MATERIAL, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import type { HeadingLevel } from '../types'

type CardProps = HTMLAttributes<HTMLDivElement>

/**
 * The card's surface:
 * - `default`: the card
 * - `flat`: tighter corners — a window drawn inside a page
 * - `inset`: flat on the muted surface — a terminal or a log
 * - `terminal`: an inset set in mono
 * - `link`: flat, its border darkening on hover — a card that is a link
 * - `placeholder`: flat with a dashed border — a slot for something that has not happened yet
 * - `warning`, `destructive`: flat on a soft status fill — a callout that needs attention, or reports a failure
 */
type CardVariant = 'default' | 'flat' | 'inset' | 'terminal' | 'link' | 'placeholder' | 'warning' | 'destructive'

const cardVariants: Record<CardVariant, string> = {
  default: '',
  flat: 'rounded-md shadow-none',
  inset: 'rounded-md bg-muted shadow-none',
  terminal: 'rounded-md bg-muted font-mono shadow-none',
  link: 'shadow-none transition-colors hover:border-foreground/40',
  placeholder: 'border-dashed shadow-none',
  warning: 'border-warning/50 bg-warning/8 shadow-none',
  destructive: 'border-destructive/50 bg-destructive/8 shadow-none'
}

/**
 * The variants that are objects on the page: made of the containers' material on their own card colour. The others (a
 * window, a terminal, a callout, a slot) hold content and stay flat, so text and data never sit on grain; so does one
 * whose call site says `texture={false}`.
 */
const MATERIAL_VARIANTS: ReadonlySet<CardVariant> = new Set(['default', 'link'])

function Card({
  variant = 'default',
  texture,
  className,
  ...props
}: CardProps & {
  variant?: CardVariant
  /** `false` keeps a card that would wear the containers' material flat. */
  texture?: false
}) {
  const material = texture !== false && MATERIAL_VARIANTS.has(variant) ? CONTAINER_MATERIAL : undefined
  return (
    <div
      data-slot='card'
      data-texture={material}
      className={cn(
        'rounded-lg border border-border bg-card text-card-foreground',
        cardVariants[variant],
        textureClass(material, CARD_TONE),
        className
      )}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: CardProps) {
  return <div data-slot='card-header' className={cn('flex flex-col space-y-1.5 p-6', className)} {...props} />
}

type CardTitleSize = 'md' | 'xl' | '2xl'
type CardTitleWeight = 'normal' | 'medium' | 'semibold'
type CardFamily = 'sans' | 'mono' | 'serif'

const titleSizes: Record<CardTitleSize, string> = { md: 'text-base', xl: 'text-xl', '2xl': 'text-2xl' }
const titleWeights: Record<CardTitleWeight, string> = {
  normal: 'font-normal',
  medium: 'font-medium',
  semibold: 'font-semibold'
}
const families: Record<CardFamily, string> = { sans: 'font-sans', mono: 'font-mono', serif: 'font-serif' }

function CardTitle({
  level = 3,
  size = '2xl',
  weight = 'semibold',
  family,
  className,
  ...props
}: CardProps & {
  /** Its place in the page's outline: one step under the heading the card stands beneath. It does not change the look. */
  level?: HeadingLevel
  size?: CardTitleSize
  weight?: CardTitleWeight
  family?: CardFamily
}) {
  const Tag = `h${level}` as const
  return (
    <Tag
      data-slot='card-title'
      className={cn(
        'leading-none tracking-tight',
        titleSizes[size],
        titleWeights[weight],
        family && families[family],
        className
      )}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: CardProps) {
  return <p data-slot='card-description' className={cn('text-base text-muted-foreground', className)} {...props} />
}

// `pt-6` comes before the caller's className, so an explicit `pt-*` still wins.
function CardContent({ className, ...props }: CardProps) {
  return <div data-slot='card-content' className={cn('p-6 pt-6', className)} {...props} />
}

export { Card, CardContent, CardDescription, CardHeader, CardTitle }
