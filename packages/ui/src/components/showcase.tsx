import { ArrowUpRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { useId } from 'react'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { Button } from './button'
import { Heading } from './typography/heading'
import { Text } from './typography/text'
import { ShowcaseDrift, ShowcaseGridWash, ShowcaseSlide, ShowcaseWhenNear } from './showcase-motion'
import { Frame, type FrameTint, type FrameTintFrom } from './frame'
import { ShowcaseOneBand } from './showcase-one-band'
import { ShowcaseTint, TintedFoot, TintedFrame } from './showcase-tint'

/* Showcase framing for landing pages: a section's frame (ShowcaseSection), a piece laid over another (ShowcaseElement),
   and a bento grid of tiles on one frame (ShowcaseGrid, ShowcaseTile); and the page they sit on, told one way on every page:
   a head (ShowcaseHead), one thing per section, each a big title and a line over a panel or a bento (ShowcaseHeading),
   then a close (ShowcaseClose), in one column (ShowcasePage). Styled with Tailwind on the theme's variables only. */

/** A colour a section's fill can be washed with: the three role colours, and amber and red. */
export type ShowcaseColor = 'purple' | 'orange' | 'green' | 'amber' | 'red'

/** How long the comet takes for one turn, in seconds; kept in step with the comet's `[animation-duration:40s]`. */
const COMET_TURN_S = 40

/** How far each colour's arc trails the one before it, in seconds of the turn (about 50 degrees). */
const ARC_TRAIL_S = 5.5

/** Each wash colour's comet arc. */
const COMET_CLASS: Record<ShowcaseColor, string> = {
  purple: 'via-chart-5/25',
  orange: 'via-ring/25',
  green: 'via-success/25',
  amber: 'via-warning/25',
  red: 'via-destructive/25'
}

/** Each wash colour at its comet arc's strength: the whole border's gradient under the pointer, no brighter. */
const COLOR_VAR: Record<ShowcaseColor, string> = {
  purple: 'color-mix(in oklab, var(--color-chart-5) 25%, transparent)',
  orange: 'color-mix(in oklab, var(--color-ring) 25%, transparent)',
  green: 'color-mix(in oklab, var(--color-success) 25%, transparent)',
  amber: 'color-mix(in oklab, var(--color-warning) 25%, transparent)',
  red: 'color-mix(in oklab, var(--color-destructive) 25%, transparent)'
}

/** A small, stable number from a string (FNV-1a), so each frame gets its own start on server and client. */
function seedOf(text: string): number {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}

/**
 * A showcase section's frame: a thin border round what a section shows (a big panel, a tile), with no band inside it.
 * The border carries a slow streak of the section's own `colors` round it; give each section on a page its own mix.
 * Size, position and grid span come from `className`; `contentClassName` lays out (and pads) what it holds. With
 * `lights`, inside a `group` (a link), the whole border turns to a gradient of the same colours under the pointer.
 */
export function ShowcaseSection({
  colors,
  lights,
  quiet,
  className,
  contentClassName,
  children
}: {
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  lights?: boolean
  /** No border and no streak, on a frame's band where the band already tells it apart. */
  quiet?: boolean
  className?: string
  contentClassName?: string
  children: ReactNode
}) {
  const seed = seedOf(useId())
  const shown = colors.slice(0, 3)
  return (
    <div className={cn('relative isolate overflow-hidden rounded-xl p-px', !quiet && 'bg-border', className)}>
      {/* One arc per colour, each trailing the one before; a runtime start point on the turn puts each frame's
          streak somewhere else on its border. */}
      {(quiet ? [] : shown).map((color, i) => (
        <div
          key={`comet-${color}-${i}`}
          aria-hidden
          className={cn(
            // A conic sweep far larger than the frame, centred on it and turning slowly: only the 1px the fill leaves
            // uncovered shows it, a short arc of the colour.
            'absolute left-1/2 top-1/2 -z-10 aspect-square w-[250%] -translate-1/2 animate-spin [animation-duration:40s] motion-reduce:animate-none',
            'bg-conic from-transparent from-0% via-11% to-transparent to-25%',
            COMET_CLASS[color]
          )}
          style={{ animationDelay: `-${(seed % COMET_TURN_S) + i * ARC_TRAIL_S}s` }}
        />
      ))}
      {lights && (
        <div
          aria-hidden
          className='absolute inset-0 -z-10 opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none'
          style={{
            background:
              shown.length > 1
                ? `linear-gradient(135deg, ${shown.map((color) => COLOR_VAR[color]).join(', ')})`
                : COLOR_VAR[shown[0] ?? 'orange']
          }}
        />
      )}
      <div
        className={cn(
          'relative isolate h-full overflow-hidden rounded-[calc(var(--radius-2xl)-1px)] bg-card',
          contentClassName
        )}
      >
        {children}
      </div>
    </div>
  )
}

/**
 * A showcase element's frame: a thin border round one piece laid over another inside a showcase section, on the
 * card's fill, so it reads as on top. `fade` fades what it holds out at its foot, inside the border; the border stays.
 * Size, position and stacking come from `className`.
 */
type PieceEdge = 'top' | 'right' | 'bottom' | 'left'

export function ShowcaseElement({
  edges = [],
  behind,
  tintFrom,
  fade,
  className,
  children
}: {
  /**
   * On a wide screen, the panel's edges the piece reaches. Along each it has no band of its own, so the panel's band is
   * the only one there; its corners there are square, and where its side leaves that edge, a curve joins the two bands,
   * so every join is the same curve, never a rounded corner pressed against a straight edge.
   */
  edges?: readonly PieceEdge[]
  /**
   * The piece behind another: on the page's own, darker colour, so its background differs from the piece in front (the
   * card colour); its contents are shown in full.
   */
  behind?: boolean
  /** The piece's own direction for the panel's tint: given, the piece is washed on its own, from that side. */
  tintFrom?: FrameTintFrom
  fade?: boolean
  className?: string
  children: ReactNode
}) {
  const on = (edge: PieceEdge) => edges.includes(edge)
  const [top, right, bottom, left] = [on('top'), on('right'), on('bottom'), on('left')]
  const foot = 'size-6 max-md:hidden'
  return (
    // The frame's band (`--secondary`) sets it off from the picture behind it, which never shows through it.
    <TintedFrame
      // a piece given its own direction is washed on its own, from that side; any other shows its slice of the panel's
      // wash, so the bands run on unbroken from piece to piece
      tintAlone={tintFrom !== undefined}
      tintFrom={tintFrom}
      open={edges}
      openFrom='md'
      className={cn(
        (top || left) && 'md:rounded-tl-none',
        (top || right) && 'md:rounded-tr-none',
        (bottom || right) && 'md:rounded-br-none',
        (bottom || left) && 'md:rounded-bl-none',
        className
      )}
    >
      {bottom && !left && <TintedFoot alone={tintFrom !== undefined} from={tintFrom} side='left' className={foot} />}
      {bottom && !right && <TintedFoot alone={tintFrom !== undefined} from={tintFrom} side='right' className={foot} />}
      {top && !left && (
        <TintedFoot alone={tintFrom !== undefined} from={tintFrom} side='left' edge='top' className={foot} />
      )}
      {top && !right && (
        <TintedFoot alone={tintFrom !== undefined} from={tintFrom} side='right' edge='top' className={foot} />
      )}
      {left && !top && (
        <TintedFoot
          alone={tintFrom !== undefined}
          from={tintFrom}
          side='right'
          className={cn(foot, 'bottom-full left-0')}
        />
      )}
      {left && !bottom && (
        <TintedFoot
          alone={tintFrom !== undefined}
          from={tintFrom}
          side='right'
          edge='top'
          className={cn(foot, 'top-full left-0')}
        />
      )}
      {right && !top && (
        <TintedFoot
          alone={tintFrom !== undefined}
          from={tintFrom}
          side='left'
          className={cn(foot, 'right-0 bottom-full')}
        />
      )}
      {right && !bottom && (
        <TintedFoot
          alone={tintFrom !== undefined}
          from={tintFrom}
          side='left'
          edge='top'
          className={cn(foot, 'top-full right-0')}
        />
      )}
      {/* on the band, the card needs no border of its own */}
      <div
        data-slot='showcase-piece-content'
        className={cn('h-full overflow-hidden rounded-xl', behind ? 'bg-background' : 'bg-card')}
      >
        {/* a window drawn inside (`ChromeFrame`, a console or a file) drops its own border, the band already sets it
            apart, and in the dark scheme sits on black: the page's own colour darkened, laid under its content so its text
            keeps its ink; in the light scheme it keeps the card's own fill */}
        <div
          className={cn(
            'h-full *:h-full [&_[data-slot=chrome-frame]]:relative [&_[data-slot=chrome-frame]]:isolate [&_[data-slot=chrome-frame]]:border-transparent dark:[&_[data-slot=chrome-frame]]:bg-transparent dark:[&_[data-slot=chrome-frame]]:before:absolute dark:[&_[data-slot=chrome-frame]]:before:inset-0 dark:[&_[data-slot=chrome-frame]]:before:-z-10 dark:[&_[data-slot=chrome-frame]]:before:bg-background dark:[&_[data-slot=chrome-frame]]:before:brightness-[0.3]',
            fade && 'mask-b-from-60%'
          )}
        >
          {children}
        </div>
      </div>
    </TintedFrame>
  )
}

/** The page's own fill: what a showcase's pictures sit on, on every page alike. */
export const SHOWCASE_BACKDROP = 'bg-background'

/**
 * A picture's backdrop: the page's own fill, rounded, with the picture inside it. On a wide screen `bleed` pins the
 * picture to the top left so it runs off the right and bottom edges; otherwise it sits centred under the top edge. On
 * a phone it sits 16px in on every side. Height comes from `className`.
 */
export function ShowcaseBackdrop({
  bleed,
  className,
  children
}: {
  bleed?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'relative min-w-0 overflow-hidden rounded-lg p-4 lg:pb-0',
        bleed ? 'lg:pl-11 lg:pr-0 lg:pt-11' : 'lg:px-9 lg:pt-10',
        SHOWCASE_BACKDROP,
        className
      )}
    >
      {children}
    </div>
  )
}

/** A fine film grain: white specks of noise with no colour of their own (an SVG noise filter), laid over a panel's
 * grey light to give it texture. */
const GRAIN =
  'bg-[url("data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27160%27%20height=%27160%27%3E%3Cfilter%20id=%27g%27%3E%3CfeTurbulence%20type=%27fractalNoise%27%20baseFrequency=%270.9%27%20numOctaves=%273%27%20stitchTiles=%27stitch%27/%3E%3CfeColorMatrix%20values=%270%200%200%200%201%200%200%200%200%201%200%200%200%200%201%200%200%200%200.9%200%27/%3E%3C/filter%3E%3Crect%20width=%27100%25%27%20height=%27100%25%27%20filter=%27url(%23g)%27/%3E%3C/svg%3E")] bg-size-[160px_160px]'

/** Where a panel's grey light falls from and how far it reaches: its glow, and the mask that lays its grain under the
 * same light, and the side it falls on. One is picked per panel, from those on its `light` side when it names one. */
type PanelLight = { glow: string; grain: string; side: 'left' | 'right' | 'middle' }
const PANEL_LIGHTS: readonly [PanelLight, ...PanelLight[]] = [
  {
    glow: 'bg-radial-[90%_80%_at_15%_10%] from-foreground/14 via-foreground/5 via-35% to-transparent to-70%',
    grain: 'mask-radial-[90%_80%] mask-radial-at-[15%_10%] mask-radial-from-10% mask-radial-to-70%',
    side: 'left'
  },
  {
    glow: 'bg-radial-[70%_60%_at_85%_15%] from-foreground/12 via-foreground/4 via-40% to-transparent to-75%',
    grain: 'mask-radial-[70%_60%] mask-radial-at-[85%_15%] mask-radial-from-10% mask-radial-to-75%',
    side: 'right'
  },
  {
    glow: 'bg-radial-[110%_70%_at_40%_0%] from-foreground/13 via-foreground/5 via-30% to-transparent to-65%',
    grain: 'mask-radial-[110%_70%] mask-radial-at-[40%_0%] mask-radial-from-10% mask-radial-to-65%',
    side: 'middle'
  },
  {
    glow: 'bg-radial-[60%_90%_at_10%_70%] from-foreground/12 via-foreground/4 via-35% to-transparent to-70%',
    grain: 'mask-radial-[60%_90%] mask-radial-at-[10%_70%] mask-radial-from-10% mask-radial-to-70%',
    side: 'left'
  },
  {
    glow: 'bg-radial-[80%_100%_at_75%_60%] from-foreground/11 via-foreground/4 via-40% to-transparent to-75%',
    grain: 'mask-radial-[80%_100%] mask-radial-at-[75%_60%] mask-radial-from-10% mask-radial-to-75%',
    side: 'right'
  }
]

/**
 * A showcase panel's light: a grey light, grained, fading out across what holds it. Each one falls from its own place,
 * reaches its own distance and drifts slowly, so no two look alike; `light` names the side or top corner it falls on.
 * Lay it first inside a `relative overflow-hidden` surface, and what the surface shows over it in a `relative` box.
 */
export function ShowcaseLight({ light: side }: { light?: 'left' | 'right' | 'top-left' | 'top-right' }) {
  const seed = seedOf(useId())
  const corner = side === 'top-left' ? PANEL_LIGHTS[0] : side === 'top-right' ? PANEL_LIGHTS[1] : undefined
  const lights = side ? PANEL_LIGHTS.filter((each) => each.side === side) : PANEL_LIGHTS
  const light = corner ?? lights[seed % lights.length] ?? PANEL_LIGHTS[0]
  return (
    <ShowcaseDrift seed={seed}>
      <div className={cn('absolute inset-0', light.glow)} />
      <div className={cn('absolute inset-0 opacity-20', GRAIN, light.grain)} />
    </ShowcaseDrift>
  )
}

/**
 * A showcase's big panel: a section frame round the page's own fill, lit by a slow-drifting grey, grained light of its own, with pieces laid on it by ShowcasePiece. Its pieces run into its foot and are cut there (`floor`, the default); with `floor={false}` the foot
 * fades into the frame's fill instead. `height` sizes it; `flip`
 * swaps its pieces' sides on a wide screen, so the small piece in front sits on the left.
 */
export function ShowcasePanel({
  height = 'h-190 md:h-175',
  floor = true,
  flip,
  tint,
  tintFrom,
  tintTo,
  oneBand = true,
  light: side,
  head,
  children
}: {
  /** Kept for the callers; the panel's band (`Frame`) carries no colour streak. */
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  height?: string
  /** What lies on top of the panel's light, above its pieces (tabs, say); the pieces then take the panel's height under it. */
  head?: ReactNode
  floor?: boolean
  /** The side the grey light falls on, where nothing covers it, or the top corner it falls from; any side when not given. */
  light?: 'left' | 'right' | 'top-left' | 'top-right'
  /** On a wide screen, lay the pieces out mirrored: what the page places on the right sits on the left. */
  flip?: boolean
  /** A colour washed into the panel's band from one side (`Frame`'s `tint`). */
  tint?: FrameTint
  tintFrom?: FrameTintFrom
  tintTo?: 'band' | 'black'
  /** The panel's band and its pieces' bands painted as one layer, cut to shape, the joins made by smoothing it (on by
   * default; `false` falls back to each piece's own band). */
  oneBand?: boolean
  children: ReactNode
}) {
  return (
    // One band, shared: the panel stands in a frame (`Frame`) and its pieces sit in the same band (`ShowcaseElement`).
    // The lit panel draws no border of its own, so where a piece stands on the panel's edge its band and the frame's
    // run together into one, never two bands with a line or a strip of the panel between them.
    <Frame tint={tint} tintFrom={tintFrom} tintTo={tintTo}>
      <ShowcaseTint value={{ tint, tintFrom, tintTo, oneBand }}>
        <div
          className={cn(
            'relative overflow-hidden rounded-xl',
            SHOWCASE_BACKDROP,
            !head && height,
            // mirrored as a whole, each piece's contents mirrored back, so the pieces swap sides and still read the right
            // way while their bands and joins stay mirrored with them, against the walls they now stand on
            flip && 'md:-scale-x-100 md:[&_[data-slot=showcase-piece-content]]:-scale-x-100'
          )}
        >
          <ShowcaseLight light={side} />
          {/* the band twice, one gradient: every band under every piece, then the front pieces' bands again over the
              piece behind them (between it and the front pieces), so a front piece's band shows where it lies on it */}
          {oneBand && <ShowcaseOneBand tint={tint} tintFrom={tintFrom} tintTo={tintTo} />}
          {oneBand && <ShowcaseOneBand tint={tint} tintFrom={tintFrom} tintTo={tintTo} front />}
          {/* a head lies on the same light, above what the panel holds, which then takes the panel's height */}
          {head && <div className='relative z-[3]'>{head}</div>}
          {head ? <div className={cn('relative', height)}>{children}</div> : children}
          {!floor && (
            <div
              aria-hidden
              className='pointer-events-none absolute inset-x-0 bottom-0 z-10 h-32 bg-linear-to-t from-card from-35% to-transparent'
            />
          )}
        </div>
      </ShowcaseTint>
    </Frame>
  )
}

/** Where the two pieces of a panel sit on a wide screen unless `at` says otherwise: the bigger one behind, wide and
 * high on the left; the smaller one in front, low on the right and running off its edge; the two barely overlapping. */
const PIECE_PLACE = {
  back: 'md:left-[3%] md:top-[12%] md:w-[74%]',
  front: 'md:-right-[2%] md:top-[42%] md:w-[32%]',
  /** a `tall` piece in front: the panel's whole height, running off its top and its floor */
  tall: 'md:-right-[2%] md:-top-2 md:w-[38%]'
} as const

/**
 * One piece on a ShowcasePanel. The piece behind fills the top of the panel on a phone; a `front` piece is laid over
 * its lower half, in a ShowcaseElement so it reads as on top. On a wide screen the bigger piece behind sits wide and
 * high on the left and the smaller piece in front low on the right, barely overlapping (`at`, md: position and width, places one elsewhere),
 * and every piece runs down into the panel's floor. `height` sizes each on a phone. `fade` fades the piece out at its
 * foot (a front piece inside its border, which stays). `tall` runs a piece in front down the panel's whole height; on a phone
 * it is a drawer that slides in from the right as the panel is scrolled into view.
 */
export function ShowcasePiece({
  front,
  tintFrom,
  tall,
  at,
  height,
  fade,
  inert,
  className,
  children
}: {
  front?: boolean
  /** This piece's own direction for the panel's tint (see `ShowcaseElement`). */
  tintFrom?: FrameTintFrom
  tall?: boolean
  at?: string
  height: string
  fade?: boolean
  inert?: boolean
  className?: string
  children: ReactNode
}) {
  // The panel's edges this piece reaches on a wide screen, from where it is placed: every piece stands on the floor; a
  // piece set flush on a side (`md:left-0`) or running off it (`md:-right-…`) reaches that side, and a `tall` one the top.
  const place = at ?? PIECE_PLACE[front ? (tall ? 'tall' : 'front') : 'back']
  const edges: PieceEdge[] = ['bottom']
  if (/(^|\s)md:(left-0|-left-)/.test(place)) edges.push('left')
  if (/(^|\s)md:(right-0|-right-)/.test(place)) edges.push('right')
  if (front && tall) edges.push('top')
  return (
    <div
      inert={inert}
      data-slot='showcase-piece'
      data-front={front ? '' : undefined}
      className={cn(
        'absolute md:inset-x-auto',
        // on a phone a `tall` piece is a drawer over the piece behind, sliding in from the right as the panel is
        // scrolled into view; any other piece in front is laid over the lower half of the one behind
        front
          ? tall
            ? 'top-3 right-0 z-[2] h-110 w-[85%] sm:w-[70%]'
            : 'inset-x-0 top-72 z-[2] h-115'
          : // on a phone the piece behind sits flush on the left, as on a wide screen, leaving the top right to the light
            'left-0 top-16 h-110 w-[72%]',
        place,
        height,
        // on a wide screen every piece stands on the panel's floor, so its band shows all the way round
        'md:bottom-0 md:h-auto',
        className
      )}
    >
      {front && tall ? (
        <ShowcaseSlide>
          <ShowcaseElement edges={edges} tintFrom={tintFrom} fade={fade} className='h-full'>
            {children}
          </ShowcaseElement>
        </ShowcaseSlide>
      ) : front ? (
        <ShowcaseElement edges={edges} tintFrom={tintFrom} fade={fade} className='h-full'>
          {children}
        </ShowcaseElement>
      ) : (
        <ShowcaseElement edges={edges} tintFrom={tintFrom} behind className='h-full'>
          <div className={cn('h-full *:h-full', fade && 'mask-b-from-72%')}>{children}</div>
        </ShowcaseElement>
      )}
    </div>
  )
}

/** One half of a ShowcaseSplit: the words over it, and what it shows. */
export interface ShowcaseHalf {
  label: ReactNode
  /** start this half lower, so it is shorter than the other */
  short?: boolean
  children: ReactNode
}

/**
 * A showcase panel split down the middle: two pieces side by side, each exactly half the width they share, touching
 * with no gap, each under its own centred title (a `short` half starts lower). They start below the titles and run down into the panel's floor. On a phone
 * the halves stack. `height` sizes the panel.
 */
export function ShowcaseSplit({
  colors,
  height = 'h-250 lg:h-160',
  halves
}: {
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  height?: string
  halves: readonly [ShowcaseHalf, ShowcaseHalf]
}) {
  return (
    <ShowcasePanel colors={colors} height={height}>
      <div className='relative grid h-full grid-rows-2 gap-6 px-4 pt-8 lg:grid-cols-2 lg:grid-rows-1 lg:px-10 lg:pt-12'>
        {halves.map((half, at) => (
          <div key={at} className={cn('flex min-h-0 min-w-0 flex-col gap-4', half.short && 'lg:pt-28')}>
            <Heading level={3} variant='title' weight='semibold' tone='foreground' className='m-0 px-1 text-center'>
              {half.label}
            </Heading>
            {/* each half's window stands on the panel's floor in its own band, as a piece does */}
            <ShowcaseElement edges={['bottom']} className='min-h-0 flex-1'>
              {half.children}
            </ShowcaseElement>
          </div>
        ))}
      </div>
    </ShowcasePanel>
  )
}

/**
 * A bento grid of showcase tiles on six tracks. A wide screen sets tiles side by side by their size; a tablet halves
 * the sizes (small and medium tiles two to a row, large and full ones alone); a phone stacks every tile. Every tile's
 * picture is cut at the same height, so the tiles of a row always line up, whatever the picture holds.
 */
export function ShowcaseGrid({
  tint,
  tintFrom,
  tintTo,
  alive,
  className,
  children
}: {
  /** A colour washed into the band from one side (`Frame`'s `tint`). */
  tint?: FrameTint
  tintFrom?: FrameTintFrom
  tintTo?: 'band' | 'black'
  /** For tiles that open somewhere: a soft light over the tile under the pointer, strongest at the pointer (`ShowcaseGridWash`). */
  alive?: boolean
  className?: string
  children: ReactNode
}) {
  // The tiles share one surface, the frame's band, and the band between them is as thick as its edge: the same
  // line that runs between the footer's two cards.
  return (
    <Frame
      tint={tint}
      tintFrom={tintFrom}
      tintTo={tintTo}
      className={cn('grid grid-cols-1 md:grid-cols-6', alive && 'relative isolate', className)}
    >
      {alive && <ShowcaseGridWash />}
      {children}
    </Frame>
  )
}

/** How many of the six tracks a tile takes on a wide screen: a third, a half, two thirds or all of the row. */
type TileSize = 'sm' | 'md' | 'lg' | 'full'

const SPAN: Record<TileSize, string> = {
  sm: 'md:col-span-3 xl:col-span-2',
  md: 'md:col-span-3',
  lg: 'md:col-span-6 xl:col-span-4',
  full: 'md:col-span-6'
}

/**
 * One tile of a ShowcaseGrid: its picture on top, cut at the grid's height and faded at its foot, then its title and
 * its line, if it has one. A tile with no picture is told in words: its `icon`, if any, over its title and line.
 * With `href` the whole tile is a link. With `wordsFirst` the title and line come first and the picture under them,
 * for a grid read by its names, such as a summary of parts.
 */
export function ShowcaseTile({
  colors,
  size = 'sm',
  icon,
  title,
  picture,
  href,
  wordsFirst,
  compact,
  className,
  children
}: {
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  /** The title and line above the picture rather than under it. */
  wordsFirst?: boolean
  /** A short picture: a tile in a summary of a page, not one that stands for a whole section. */
  compact?: boolean
  size?: TileSize
  icon?: ReactNode
  title: ReactNode
  picture?: ReactNode
  /** Where the tile leads: the whole tile is the link; the band round it does the rest. */
  href?: string
  className?: string
  children?: ReactNode
}) {
  const tile = (
    <ShowcaseSection
      colors={colors}
      quiet
      className={cn('min-w-0', href ? 'h-full' : cn(SPAN[size], className))}
      contentClassName={cn('flex flex-col p-4', compact ? 'gap-4 lg:p-5' : 'gap-5 lg:p-6')}
    >
      {picture && !wordsFirst && (
        <div
          className={cn(
            'relative overflow-hidden mask-b-from-[calc(100%-56px)]',
            compact ? 'h-36 lg:h-40' : 'h-75 lg:h-85'
          )}
        >
          <ShowcaseWhenNear className='h-full'>{picture}</ShowcaseWhenNear>
        </div>
      )}
      <div
        className={cn('flex flex-col gap-2 px-1.5', wordsFirst ? 'pt-1.5' : 'pb-1.5', !picture && 'gap-3 p-3 lg:p-4')}
      >
        {icon}
        <Heading level={3} size='xl' weight='semibold' leading='tight' tone='foreground' className='m-0'>
          {title}
        </Heading>
        {children && (
          <Text tone='muted' leading='normal' className='m-0 max-w-155'>
            {children}
          </Text>
        )}
      </div>
      {picture && wordsFirst && (
        <div
          className={cn(
            'relative mt-auto overflow-hidden mask-b-from-[calc(100%-56px)]',
            compact ? 'h-36 lg:h-40' : 'h-75 lg:h-85'
          )}
        >
          <ShowcaseWhenNear className='h-full'>{picture}</ShowcaseWhenNear>
        </div>
      )}
    </ShowcaseSection>
  )
  if (!href) return tile
  return (
    <NextLink
      href={href}
      variant='unstyled'
      className={cn(
        'group block min-w-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        SPAN[size],
        className
      )}
    >
      {tile}
    </NextLink>
  )
}

/** A bento tile's picture, straight on the tile: no box of its own, so tile and picture are one layer on the band. */
export function ShowcaseTilePicture({
  bleed,
  className,
  children
}: {
  bleed?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'relative h-full min-w-0 overflow-hidden p-4 lg:pt-7 lg:pb-0',
        bleed ? 'lg:pl-7 lg:pr-0' : 'lg:px-6',
        className
      )}
    >
      {children}
    </div>
  )
}

/** The page: one column, as wide as the site's content, with the same room between every section. */
export function ShowcasePage({
  id,
  titleId,
  className,
  children
}: {
  id?: string
  titleId?: string
  className?: string
  children: ReactNode
}) {
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className={cn('flex justify-center px-4 pb-24 pt-6 text-foreground lg:px-10 lg:pb-40 lg:pt-10', className)}
    >
      <div className='flex w-full max-w-300 flex-col gap-24 lg:gap-40'>{children}</div>
    </section>
  )
}

/** The docs link a head carries in its eyebrow row. */
function DocsLink({ href }: { href: string }) {
  return (
    <NextLink href={href} variant='nav' className='inline-flex min-h-11 items-center gap-1.5 font-mono text-xs'>
      Read the docs <ArrowUpRight aria-hidden className='size-3.25' />
    </NextLink>
  )
}

/**
 * The page's head: a mark, the eyebrow (its accent word, then its context, faded), a badge and a docs link, a title
 * of two lines (the second faded), the intro, and actions under it. `center` centres it, for a page told as one story.
 */
export function ShowcaseHead({
  eyebrow,
  context,
  eyebrowClassName = 'text-ring',
  badge,
  mark,
  docs,
  titleId,
  title,
  line,
  actions,
  center,
  children
}: {
  /** The accent word, in capitals. */
  eyebrow: ReactNode
  /** What the word belongs to, after a rule, faded. */
  context?: ReactNode
  /** The accent word's colour, a theme text class. */
  eyebrowClassName?: string
  badge?: ReactNode
  mark?: ReactNode
  docs?: string
  titleId?: string
  /** The title's first line. */
  title: ReactNode
  /** The title's second line, faded. */
  line?: ReactNode
  actions?: ReactNode
  center?: boolean
  children?: ReactNode
}) {
  return (
    <header className={cn('flex flex-col gap-5.5', center && 'items-center text-center')}>
      {mark}
      <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-3', center && 'justify-center')}>
        <Text as='span' variant='eyebrow' className={eyebrowClassName}>
          {eyebrow}
        </Text>
        {context && (
          <>
            <span aria-hidden className='h-px w-4.5 bg-input' />
            <Text as='span' variant='eyebrow' size='xs' tone='muted'>
              {context}
            </Text>
          </>
        )}
        {badge}
        {docs && !center && (
          <>
            <span className='grow' />
            <DocsLink href={docs} />
          </>
        )}
      </div>
      <Heading id={titleId} level={1} variant='display' weight='semibold' tone='foreground' className='m-0'>
        {title}
        {line && (
          <>
            <br />
            <span className='text-foreground/58'>{line}</span>
          </>
        )}
      </Heading>
      {children && (
        <Text variant='lead' tone='muted' className='m-0 max-w-160'>
          {children}
        </Text>
      )}
      {actions && <div className={cn('flex flex-wrap gap-3', center && 'justify-center')}>{actions}</div>}
    </header>
  )
}

/** A section's big title and its line, centred, the way a landing page states one thing at a time. */
function ShowcaseWords({
  id,
  eyebrow,
  eyebrowTone = 'accent',
  title,
  children
}: {
  id: string
  eyebrow?: ReactNode
  eyebrowTone?: 'accent' | 'muted'
  title: ReactNode
  children?: ReactNode
}) {
  return (
    <div className='flex flex-col items-center gap-4 text-center lg:gap-6'>
      {eyebrow && (
        <Text as='span' variant='eyebrow' tone={eyebrowTone}>
          {eyebrow}
        </Text>
      )}
      <Heading id={id} level={2} variant='headline' weight='semibold' tone='foreground' className='m-0 max-w-225'>
        {title}
      </Heading>
      {children && (
        <Text variant='lead' tone='muted' className='m-0 max-w-160'>
          {children}
        </Text>
      )}
    </div>
  )
}

/** A section: its big title and line, centred, under an optional eyebrow, above one big panel or a bento. */
export function ShowcaseHeading({
  id,
  eyebrow,
  eyebrowTone,
  title,
  line,
  className,
  children
}: {
  id: string
  eyebrow?: ReactNode
  /** `muted` for a step of a sequence; the default is the accent. */
  eyebrowTone?: 'accent' | 'muted'
  title: ReactNode
  line?: ReactNode
  className?: string
  children?: ReactNode
}) {
  const words = (
    <ShowcaseWords id={id} eyebrow={eyebrow} eyebrowTone={eyebrowTone} title={title}>
      {line}
    </ShowcaseWords>
  )
  return (
    <section aria-labelledby={id} className={cn('flex flex-col gap-10 lg:gap-14', className)}>
      {words}
      {children}
    </section>
  )
}

/**
 * The page's close: a mark, an eyebrow, a last title and line, and its actions; with no actions given, the docs.
 */
export function ShowcaseClose({
  id,
  title,
  line,
  docs,
  mark,
  eyebrow,
  eyebrowClassName = 'text-ring',
  actions
}: {
  id: string
  title: ReactNode
  line?: ReactNode
  docs?: string
  mark?: ReactNode
  eyebrow?: ReactNode
  eyebrowClassName?: string
  actions?: ReactNode
}) {
  return (
    <section aria-labelledby={id} className='flex flex-col items-center gap-10'>
      {(mark || eyebrow) && (
        <div className='-mb-4 flex flex-col items-center gap-5'>
          {mark}
          {eyebrow && (
            <Text as='span' variant='eyebrow' className={eyebrowClassName}>
              {eyebrow}
            </Text>
          )}
        </div>
      )}
      <ShowcaseWords id={id} title={title}>
        {line}
      </ShowcaseWords>
      <div className='flex flex-wrap justify-center gap-3'>
        {actions ??
          (docs && (
            <Button asChild size='lg'>
              <NextLink variant='unstyled' href={docs}>
                Read the docs <ArrowUpRight aria-hidden className='size-4' />
              </NextLink>
            </Button>
          ))}
      </div>
    </section>
  )
}
