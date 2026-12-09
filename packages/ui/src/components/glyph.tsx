'use client'

import { Children, cloneElement, createContext, isValidElement, type ReactNode, useContext } from 'react'
import { cn } from '../lib/utils'

// The site's drawn icons: the outline in the text's ink (`currentColor`), and the one detail that carries the
// meaning in the theme's accent, `--ring` (the site's orange), so they follow light and dark mode.
// Each one's `viewBox` is its artwork's own box, strokes included, so the drawing touches the icon's edges: a square
// icon fills both sides, a taller or wider one fills its longer side and is centred on the other. The artwork is drawn
// on a 56-unit grid; the stroke widths scale with the box, so every icon has the same line weight at the same size.
// Size them with `size` and weigh them with `weight`, from the family's scales below; `className` never sizes an icon.

/** The family's line weights: an icon's outline, in units of the 56-unit grid. `weight` picks one. */
export const GLYPH_WEIGHT = { hair: 1.1, fine: 1.6, regular: 2, medium: 2.8, bold: 3.5 } as const
export type GlyphWeight = keyof typeof GLYPH_WEIGHT

/**
 * A detail's weight against the outline, named on the element by `data-weight` (or the LINE, MARK, FINE and HAIR
 * spreads below): the accent mark a quarter heavier, a small sign or lettering as the outline, the smallest lettering
 * lighter.
 */
export const GLYPH_DETAIL = { line: 1, mark: 1.25, fine: 1, hair: 0.69 } as const
export type GlyphDetail = keyof typeof GLYPH_DETAIL

/** A Glyph's stroke, against the family's: `light` for a drawing shown large as an illustration. */
const STROKE = { regular: 1, light: 0.56 } as const

/**
 * The family's sizes. `fill` takes the box its parent draws, for an icon inside a mark or cell.
 */
export const ICON_SIZE = {
  /** Beside a docs sidebar label. */
  sidebar: 'size-4',
  /** A list row in a menu or the footer. */
  row: 'size-7',
  /** Beside a docs or page heading. */
  heading: 'size-9',
  /** A card's icon: the menu's cards, a bridge between pages. */
  card: 'size-12',
  /** Beside a page section's title. */
  section: 'size-12 sm:size-14',
  /** On its own, at the family's drawn size. */
  display: 'size-14',
  /** A page's own title. */
  title: 'size-16 sm:size-22',
  /** The box its parent draws. */
  fill: 'size-full'
} as const

export type IconSize = keyof typeof ICON_SIZE

/** Each size's weight when the icon names none: fine, and heavier beside a sidebar label so
 * its lines stay legible (about 1px). */
const SIZE_WEIGHT: Record<IconSize, GlyphWeight> = {
  sidebar: 'bold',
  row: 'fine',
  heading: 'fine',
  card: 'fine',
  section: 'fine',
  display: 'fine',
  title: 'fine',
  fill: 'fine'
}

/**
 * Where a drawing narrower than its square box sits in it: centred, or against the box's start edge, so the drawings
 * of a list of icons (a menu's rows, its overview card) share one left edge whatever their shape.
 */
const ALIGN = { center: 'xMidYMid meet', start: 'xMinYMid meet' } as const
export type GlyphAlign = keyof typeof ALIGN

/** One outline's width in the drawing's own units, for parts drawn by their own components (an agent's role sign). */
const GlyphUnit = createContext<number>(GLYPH_WEIGHT.fine)

export function Glyph({
  className,
  size = 'display',
  weight = SIZE_WEIGHT[size],
  children,
  viewBox = '0 0 56 56',
  stroke = 'regular',
  align = 'center'
}: {
  className?: string
  size?: IconSize
  weight?: GlyphWeight
  children: ReactNode
  viewBox?: string
  stroke?: keyof typeof STROKE
  align?: GlyphAlign
}) {
  const [, , w = 56, h = 56] = viewBox.split(' ').map(Number)
  const unit = (Math.max(w, h) / 56) * STROKE[stroke] * GLYPH_WEIGHT[weight]
  return (
    <svg
      viewBox={viewBox}
      preserveAspectRatio={ALIGN[align]}
      fill='none'
      aria-hidden='true'
      className={cn('shrink-0', className, ICON_SIZE[size])}
    >
      <GlyphUnit.Provider value={unit}>
        <g strokeWidth={unit}>
          <GlyphStrokes>{children}</GlyphStrokes>
        </g>
      </GlyphUnit.Provider>
    </svg>
  )
}

/** An agent's role sign is drawn at this scale inside its frame. */
const ROLE_SIGN_SCALE = 0.80769

/**
 * Apply the Glyph's weight through the drawing, moving groups included: an element with `data-weight` takes that
 * detail's weight, and a group drawn scaled down (`data-scale`, or an agent's role sign) is compensated, so its lines
 * keep the outline's weight on screen. A part drawn by its own component wraps itself in GlyphStrokes to be reached.
 */
export function GlyphStrokes({ children }: { children: ReactNode }) {
  const unit = useContext(GlyphUnit)
  function weigh(nodes: ReactNode, k: number): ReactNode {
    return Children.map(nodes, (child) => {
      if (
        !isValidElement<{
          children?: ReactNode
          'data-weight'?: GlyphDetail
          'data-role-sign'?: boolean
          'data-scale'?: number
          strokeWidth?: number
        }>(child)
      )
        return child
      const scale = child.props['data-scale'] ?? (child.props['data-role-sign'] ? ROLE_SIGN_SCALE : 1)
      const next = k / scale
      const detail = child.props['data-weight'] ?? (scale === 1 ? undefined : 'line')
      return cloneElement(child, {
        ...(detail ? { strokeWidth: GLYPH_DETAIL[detail] * next } : {}),
        ...(child.props.children !== undefined ? { children: weigh(child.props.children, next) } : {})
      })
    })
  }
  return <>{weigh(children, unit)}</>
}

/** An outline, at the Glyph's weight. */
export const LINE = {
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round'
} as const

/** The one detail that carries the meaning: in the accent (`--ring`), a little heavier. */
export const MARK = {
  stroke: 'currentColor',
  className: 'stroke-ring',
  'data-weight': 'mark',
  strokeLinecap: 'round',
  strokeLinejoin: 'round'
} as const

/** A small sign or lettering inside an icon. */
export const FINE = { ...LINE, 'data-weight': 'fine' } as const

/** The smallest lettering, lighter than the outline so its letters stay open. */
export const HAIR = { ...LINE, 'data-weight': 'hair' } as const

/** A filled detail, in the accent (`--ring`). Spread after LINE, it turns that shape into a solid accent shape. */
export const DOT = { fill: 'currentColor', className: 'fill-ring', stroke: 'none' } as const
