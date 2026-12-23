import type { ReactNode } from 'react'
import { CONTAINER_MATERIAL, CONTAINER_TONE, type Texture, type TextureTone, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'

/**
 * A band round elements that share one surface, in the theme's chrome colour (`--secondary`), with the elements set
 * in from its edge and as far apart as they are from it, so the band between two of them is as thick as its edge. It
 * tells them apart without a hard line, the same everywhere: a bento grid's tiles, the footer's two cards, a card laid
 * over a showcase's picture. Its padding, the gap between its parts and its radius are its own, set by `size`: `sm`,
 * the band at 12px everywhere (a menu's panel, a card laid over a picture); `md` (the default), 12px growing to 16px
 * from the `sm` breakpoint (a bento grid, the footer). The layout (flex or grid), width and position come from
 * `className`.
 *
 * `grounded` stands it on the page's foot: no band along its bottom edge, and on each side its foot curves out into
 * the page instead of meeting it at a right angle. Lay a strip of the same colour (`bg-secondary`) along the bottom
 * edge under it, from side to side, for the curves to run into.
 */
/** Each side's band taken away, from the `md` breakpoint up (`openFrom='md'`) or at every size. */
const OPEN_SIDE = {
  all: { top: 'pt-0 sm:pt-0', right: 'pr-0 sm:pr-0', bottom: 'pb-0 sm:pb-0', left: 'pl-0 sm:pl-0' },
  md: { top: 'md:pt-0', right: 'md:pr-0', bottom: 'md:pb-0', left: 'md:pl-0' }
} as const
type FrameSide = keyof (typeof OPEN_SIDE)['all']

/**
 * A colour washed into the band from one side, fading out toward the other, so the band reads as one colour lit from
 * that side. Mixed in oklab, so the colour keeps its own hue (in oklch, orange into the band's violet turns purple). `tint` names a theme colour (the accent ring, the accent, a status, a chart colour); `tintFrom` the side or
 * corner it comes from. Without a tint the band is the theme's chrome colour, flat.
 */
const TINT = {
  ring: 'from-[color-mix(in_oklab,var(--ring)_45%,var(--secondary))]',
  accent: 'from-[color-mix(in_oklab,var(--accent)_70%,var(--secondary))]',
  primary: 'from-[color-mix(in_oklab,var(--primary)_40%,var(--secondary))]',
  success: 'from-[color-mix(in_oklab,var(--success)_40%,var(--secondary))]',
  warning: 'from-[color-mix(in_oklab,var(--warning)_40%,var(--secondary))]',
  'chart-1': 'from-[color-mix(in_oklab,var(--chart-1)_40%,var(--secondary))]',
  'chart-5': 'from-[color-mix(in_oklab,var(--chart-5)_45%,var(--secondary))]',
  /** the page's own colour, the darkest the theme has: the band fades in out of the page */
  background: 'from-background',
  /** black: the page's colour taken darker still, on its own layer under the tiles (see `Frame`) */
  black: ''
} as const
export type FrameTint = keyof typeof TINT

/** The same colours, for a tint that sits in the middle of the band (`tintFrom='middle'`). */
const TINT_VIA: Record<FrameTint, string> = {
  ring: 'via-[color-mix(in_oklab,var(--ring)_45%,var(--secondary))]',
  accent: 'via-[color-mix(in_oklab,var(--accent)_70%,var(--secondary))]',
  primary: 'via-[color-mix(in_oklab,var(--primary)_40%,var(--secondary))]',
  success: 'via-[color-mix(in_oklab,var(--success)_40%,var(--secondary))]',
  warning: 'via-[color-mix(in_oklab,var(--warning)_40%,var(--secondary))]',
  'chart-1': 'via-[color-mix(in_oklab,var(--chart-1)_40%,var(--secondary))]',
  'chart-5': 'via-[color-mix(in_oklab,var(--chart-5)_45%,var(--secondary))]',
  background: 'via-background',
  black: 'via-background'
}

/** Where the tint comes from: the gradient runs away from that side or corner. */
const TINT_FROM = {
  left: 'bg-linear-to-r',
  right: 'bg-linear-to-l',
  top: 'bg-linear-to-b',
  bottom: 'bg-linear-to-t',
  'top-left': 'bg-linear-to-br',
  'top-right': 'bg-linear-to-bl',
  'bottom-left': 'bg-linear-to-tr',
  'bottom-right': 'bg-linear-to-tl',
  /** across, the colour in the middle and the band on both sides */
  middle: 'bg-linear-to-r'
} as const
export type FrameTintFrom = keyof typeof TINT_FROM

// A tile on a band is rounded by the frame's radius less the band (`rounded-xl` inside an `md` frame's `rounded-3xl`), so
// its corners run parallel to the frame's and the band keeps one thickness round them.
const FRAME_SIZE = {
  /** the thinnest band: 4px */
  xs: 'gap-1 rounded-2xl p-1',
  sm: 'gap-2 rounded-3xl p-2',
  md: 'gap-2 rounded-3xl p-2'
} as const
export type FrameSize = keyof typeof FRAME_SIZE

/**
 * The band's thickness, by `Frame` size, for what lays tiles out on a band without being a `Frame` itself (the tiles
 * inside one, a band drawn elsewhere such as the top bar's foot), so a change to a size reaches them too. `gap`: the
 * space between tiles; `top`: an offset as far down as the band is thick; `bandAfter`: a pseudo-element band as thick.
 * Whole class strings, for Tailwind; keep each in step with its size above.
 */
export const FRAME_BAND = {
  xs: { gap: 'gap-1', top: 'top-1', bandAfter: 'after:h-1' },
  sm: { gap: 'gap-2', top: 'top-2', bandAfter: 'after:h-2' },
  md: { gap: 'gap-2', top: 'top-2', bandAfter: 'after:h-2' }
} as const satisfies Record<FrameSize, { gap: string; top: string; bandAfter: string }>

/**
 * The layers a tinted band is painted with, each absolutely placed under what the band holds. The one carrying the
 * gradient is marked `data-tint-layer`: a showcase panel lines every such layer inside it up with its own (see
 * `ShowcaseTint`), so the wash runs on unbroken across the panel's band, its pieces' bands and their curved joins.
 * Black is the page's colour darkened by a filter: the theme has no black of its own.
 */
function TintLayers({
  tint,
  tintFrom,
  tintTo,
  round = true,
  material
}: {
  tint: FrameTint
  tintFrom: FrameTintFrom
  tintTo: 'band' | 'black'
  /** Unused here: a band washed on its own marks itself `data-tint-root` instead (see `Frame`). */
  alone?: boolean
  round?: boolean
  /** The band is made of a material: no flat base under the wash, so the metal shows through it. */
  material?: boolean
}) {
  const layer = cn('pointer-events-none absolute inset-0 -z-10 bg-no-repeat', round && 'rounded-[inherit]')
  const base =
    tint !== 'black' && tintTo === 'black' ? cn(layer, 'bg-background brightness-[0.15]') : cn(layer, 'bg-secondary')
  const wash =
    tintFrom === 'middle'
      ? cn(
          layer,
          TINT_FROM.middle,
          'from-transparent to-transparent',
          TINT_VIA[tint],
          tint === 'black' && 'brightness-[0.15]'
        )
      : tint === 'black'
        ? cn(layer, TINT_FROM[tintFrom], 'from-background from-35% to-transparent brightness-[0.15]')
        : cn(layer, TINT_FROM[tintFrom], TINT[tint], 'to-transparent', tintTo === 'band' && 'to-70%')
  return (
    <>
      {!material && <span aria-hidden='true' className={base} />}
      <span aria-hidden='true' data-tint-layer='' className={wash} />
    </>
  )
}

export function Frame({
  size = 'md',
  grounded,
  open,
  openFrom,
  tint,
  tintFrom = 'top-left',
  tintTo = 'band',
  tintAlone,
  texture,
  textureTone,
  className,
  children
}: {
  size?: FrameSize
  /**
   * The material the band is made of (`Texture`). None by default: a band is the flat chrome colour, so the texture
   * stays on the surfaces it holds (a tile, a section, a `FrameSurface`) and reads as theirs.
   */
  texture?: Texture
  /** The theme colour the material is laid over (`TextureTone`); the material's own grey when not given. */
  textureTone?: TextureTone
  /** A theme colour washed into the band from `tintFrom`, fading out across it. */
  tint?: FrameTint
  tintFrom?: FrameTintFrom
  /** Where the tint fades to: the band's own colour (`band`), or black (`black`). */
  tintTo?: 'band' | 'black'
  /** Wash this band on its own, over its own box, instead of as a slice of the panel's (see `ShowcaseTint`). */
  tintAlone?: boolean
  grounded?: boolean
  /**
   * The sides with no band of their own, where the frame stands against another frame's band that already runs
   * there, so the two never show as one band twice as thick.
   */
  open?: readonly FrameSide[]
  /** Open those sides only from this breakpoint up; at every size when not given. */
  openFrom?: 'md'
  className?: string
  children: ReactNode
}) {
  const paint = tint ? { tint, tintFrom, tintTo, alone: tintAlone, material: texture !== undefined } : undefined
  return (
    <div
      data-slot='frame'
      // washed on its own: its gradient, and its curved joins', run over this frame's box, not the panel's
      data-tint-root={tint && tintAlone ? '' : undefined}
      data-texture={texture}
      className={cn(
        'relative',
        tint ? 'isolate' : !texture && 'bg-secondary',
        textureClass(texture, textureTone),
        FRAME_SIZE[size],
        grounded && 'rounded-b-none pb-0 sm:pb-0',
        open?.map((side) => OPEN_SIDE[openFrom ?? 'all'][side]),
        className
      )}
    >
      {paint && <TintLayers {...paint} />}
      {/* the feet as round as a tile's corner on the band, not larger than the frame's own */}
      {grounded && <FrameFoot side='left' paint={paint} className='size-3' />}
      {grounded && <FrameFoot side='right' paint={paint} className='size-3' />}
      {children}
    </div>
  )
}

/**
 * A surface on a frame's band, for contents that bring none of their own: the container's material
 * (`CONTAINER_MATERIAL`), its corners running parallel to the frame's. A frame's band is plain, so what it holds is
 * either a tile that has its own surface or stands on one of these.
 */
export function FrameSurface({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      data-slot='frame-surface'
      data-texture={CONTAINER_MATERIAL}
      className={cn('rounded-xl', textureClass(CONTAINER_MATERIAL, CONTAINER_TONE), className)}
    >
      {children}
    </div>
  )
}

/** Where a foot's corner is filled, by its side and edge: the quarter circle is cut round the opposite corner. */
const FOOT_MASK = {
  'left-bottom': '[mask-image:radial-gradient(100%_100%_at_0_0,transparent_99%,currentColor_100%)]',
  'right-bottom': '[mask-image:radial-gradient(100%_100%_at_100%_0,transparent_99%,currentColor_100%)]',
  'left-top': '[mask-image:radial-gradient(100%_100%_at_0_100%,transparent_99%,currentColor_100%)]',
  'right-top': '[mask-image:radial-gradient(100%_100%_at_100%_100%,transparent_99%,currentColor_100%)]'
} as const

/**
 * A frame's foot on one side: the band's colour filling the corner between its side and the edge it stands on, cut
 * by a quarter circle, so the band curves out into that edge instead of meeting it at a right angle. `edge='top'`
 * hangs it from an edge above, as the open menu's band hangs from the top bar's. A shape, not an icon. On a tinted band
 * (`paint`) it is painted with the band's own layers, so the curve takes the colour the band has there.
 */
export function FrameFoot({
  side,
  edge = 'bottom',
  paint,
  className
}: {
  side: 'left' | 'right'
  edge?: 'top' | 'bottom'
  paint?: { tint: FrameTint; tintFrom: FrameTintFrom; tintTo: 'band' | 'black'; alone?: boolean }
  className?: string
}) {
  if (paint)
    return (
      <span
        aria-hidden='true'
        className={cn(
          'pointer-events-none absolute isolate size-8',
          side === 'left' ? 'right-full' : 'left-full',
          edge === 'top' ? 'top-0' : 'bottom-0',
          FOOT_MASK[`${side}-${edge}`],
          className
        )}
      >
        <TintLayers {...paint} round={false} />
      </span>
    )
  return (
    <svg
      aria-hidden='true'
      viewBox='0 0 32 32'
      className={cn(
        'pointer-events-none absolute size-8',
        side === 'left' ? 'right-full' : 'left-full -scale-x-100',
        edge === 'top' ? 'top-0 -scale-y-100' : 'bottom-0',
        className
      )}
    >
      <path d='M32 0 L32 32 L0 32 A32 32 0 0 0 32 0 Z' className='fill-secondary' />
    </svg>
  )
}
