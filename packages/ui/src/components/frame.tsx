import type { ReactNode } from 'react'
import { CONTAINER_MATERIAL, CONTAINER_TONE, PLATE_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'

// A tile on a band is rounded by the frame's radius less the band (`rounded-xl` inside an `md` frame's `rounded-3xl`), so
// its corners run parallel to the frame's and the band keeps one thickness round them.
const FRAME_SIZE = {
  /** the thinnest band: 4px */
  xs: 'gap-1 rounded-2xl p-1',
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
  md: { gap: 'gap-2', top: 'top-2', bandAfter: 'after:h-2' }
} as const satisfies Record<FrameSize, { gap: string; top: string; bandAfter: string }>

/**
 * A band round elements that share one surface, in the theme's chrome colour (`--secondary`), with the elements set
 * in from its edge and as far apart as they are from it, so the band between two of them is as thick as its edge. It
 * tells them apart without a hard line, the same everywhere: a bento grid's tiles, the footer's two cards, a card laid
 * over a showcase's picture. Its padding, the gap between its parts and its radius are its own, set by `size`: `md` (the
 * default), an 8px band (a menu's panel, the footer); `xs`, the thinnest, 4px. The layout (flex or grid), width and
 * position come from `className`. The band itself wears no material: what it holds does (`FrameSurface`, a tile). `textured` turns that round, for a
 * frame that is a whole pane: the band wears the material and what it holds is `plain`.
 *
 * `grounded` stands it on the page's foot: no band along its bottom edge, and on each side its foot curves out into
 * the page instead of meeting it at a right angle. Lay a strip of the same colour (`bg-secondary`) along the bottom
 * edge under it, from side to side, for the curves to run into.
 */
export function Frame({
  size = 'md',
  grounded,
  textured = false,
  className,
  children
}: {
  size?: FrameSize
  grounded?: boolean
  textured?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div
      data-slot='frame'
      data-texture={textured ? CONTAINER_MATERIAL : undefined}
      className={cn(
        'relative bg-secondary',
        textured && textureClass(CONTAINER_MATERIAL, PLATE_TONE),
        FRAME_SIZE[size],
        grounded && 'rounded-b-none pb-0',
        className
      )}
    >
      {/* the feet as round as a tile's corner on the band, not larger than the frame's own */}
      {grounded && <FrameFoot side='left' />}
      {grounded && <FrameFoot side='right' />}
      {children}
    </div>
  )
}

/** A row pinned to the top of a `textured` frame's scroll: it wears the band's material, so what scrolls under it is hidden. */
export function FrameBar({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      data-slot='frame-bar'
      className={cn('sticky top-0 z-20', textureClass(CONTAINER_MATERIAL, PLATE_TONE), className)}
    >
      {children}
    </div>
  )
}

/**
 * A surface on a frame's band, for contents that bring none of their own: the container's material
 * (`CONTAINER_MATERIAL`), its corners running parallel to the frame's. A frame's band is plain, so what it holds is
 * either a tile that has its own surface or stands on one of these.
 */
export function FrameSurface({
  edged = false,
  plain = false,
  className,
  children
}: {
  /** No material, for a surface on a `textured` frame: drawn as a card is, with its fill and its line. */
  plain?: boolean
  /** A line round the surface in the dark scheme, where its own fill barely parts it from the frame behind it. */
  edged?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div
      data-slot='frame-surface'
      data-texture={plain ? undefined : CONTAINER_MATERIAL}
      className={cn(
        'rounded-xl',
        plain ? 'border bg-card text-card-foreground' : textureClass(CONTAINER_MATERIAL, CONTAINER_TONE),
        edged && 'dark:border dark:border-muted-foreground/30',
        className
      )}
    >
      {children}
    </div>
  )
}

/**
 * A grounded frame's foot on one side: the band's colour filling the corner between its side and the edge it stands on,
 * cut by a quarter circle, so the band curves out into that edge instead of meeting it at a right angle. A shape, not
 * an icon.
 */
function FrameFoot({ side }: { side: 'left' | 'right' }) {
  return (
    <svg
      aria-hidden='true'
      viewBox='0 0 32 32'
      className={cn(
        'pointer-events-none absolute bottom-0 size-3',
        side === 'left' ? 'right-full' : 'left-full -scale-x-100'
      )}
    >
      <path d='M32 0 L32 32 L0 32 A32 32 0 0 0 32 0 Z' className='fill-secondary' />
    </svg>
  )
}
