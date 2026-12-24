import type { HTMLAttributes } from 'react'
import { CARD_TONE, type Texture, type TextureTone, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'

type CardProps = HTMLAttributes<HTMLDivElement>

/**
 * The card's surface:
 * - `default`: the raised card
 * - `flat`: no shadow, tighter corners — a window drawn inside a page
 * - `inset`: flat on the muted surface — a terminal or a log
 * - `terminal`: an inset set in mono
 * - `link`: flat, its border darkening on hover — a card that is a link
 * - `square`: square corners — a mock of another product's surface
 * - `hover`: raised as `default`, its fill easing towards the muted surface on hover — a card inside a link
 * - `placeholder`: flat with a dashed border — a slot for something that has not happened yet
 * - `warning`, `destructive`: flat on a soft status fill — a callout that needs attention, or reports a failure
 */
type CardVariant =
  | 'default'
  | 'flat'
  | 'inset'
  | 'terminal'
  | 'link'
  | 'square'
  | 'hover'
  | 'placeholder'
  | 'warning'
  | 'destructive'

const cardVariants: Record<CardVariant, string> = {
  default: '',
  flat: 'rounded-md shadow-none',
  inset: 'rounded-md bg-muted shadow-none',
  terminal: 'rounded-md bg-muted font-mono shadow-none',
  link: 'shadow-none transition-colors hover:border-foreground/40',
  square: 'rounded-none',
  hover:
    'transition-colors duration-300 hover:bg-[color-mix(in_oklch,var(--card),var(--muted))] motion-reduce:transition-none',
  placeholder: 'border-dashed shadow-none',
  warning: 'border-warning/50 bg-warning/8 shadow-none',
  destructive: 'border-destructive/50 bg-destructive/8 shadow-none'
}

/**
 * The variants that are objects on the page: made of bead-blasted titanium on their own card colour, unless the
 * call site names another material or `texture={false}`. The others (a window, a terminal, a callout, a slot) hold
 * content and stay flat, so text and data never sit on grain.
 */
const MATERIAL_VARIANTS: ReadonlySet<CardVariant> = new Set(['default', 'hover', 'link'])

function Card({
  variant = 'default',
  texture,
  textureTone,
  className,
  ...props
}: CardProps & {
  variant?: CardVariant
  /**
   * The material the card is made of, laid under its content (`Texture`). Without one, a `default`, `hover` or `link`
   * card is titanium on its own colour; `false` keeps it flat.
   */
  texture?: Texture | false
  /** The theme colour the material is laid over (`TextureTone`); the material's own grey when not given. */
  textureTone?: TextureTone
}) {
  const material =
    texture === false ? undefined : (texture ?? (MATERIAL_VARIANTS.has(variant) ? 'titanium' : undefined))
  const tone = textureTone ?? (texture === undefined && material ? CARD_TONE : undefined)
  return (
    <div
      data-slot='card'
      data-texture={material}
      className={cn(
        'rounded-lg border border-border bg-card text-card-foreground',
        cardVariants[variant],
        textureClass(material, tone),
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
  size = '2xl',
  weight = 'semibold',
  family,
  className,
  ...props
}: CardProps & { size?: CardTitleSize; weight?: CardTitleWeight; family?: CardFamily }) {
  return (
    <h3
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

function CardDescription({ family, className, ...props }: CardProps & { family?: CardFamily }) {
  return (
    <p
      data-slot='card-description'
      className={cn('text-sm text-muted-foreground', family && families[family], className)}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: CardProps) {
  return (
    <div
      data-slot='card-action'
      className={cn('col-start-2 row-span-2 row-start-1 self-start justify-self-end', className)}
      {...props}
    />
  )
}

// `pt-6` comes before the caller's className, so an explicit `pt-*` still wins.
function CardContent({ className, ...props }: CardProps) {
  return <div data-slot='card-content' className={cn('p-6 pt-6', className)} {...props} />
}

function CardFooter({ className, ...props }: CardProps) {
  return <div data-slot='card-footer' className={cn('flex items-center p-6 pt-0', className)} {...props} />
}

export { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, type CardVariant }
