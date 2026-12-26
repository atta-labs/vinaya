'use client'

import { cn } from '@vinaya/ui'
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import { type ReactNode, useEffect } from 'react'

/* A glass door over a portal: a sliding door the shape of the portal's own pointy-top hexagon, at 0.9 of its radius
   (the inner sheet the scene draws), split on the line from the top corner to the bottom one. Shut, the frosted glass
   blurs what is behind it; open, each half slides out from the centre to its side and disappears into the frame, so
   nothing is left over the portal. With reduced motion nothing slides: the glass fades.

   Its handle is the small hexagon at the heart of the Vinaya mark (the top bar's logo): an ink hexagon round a core
   in the accent, drawn across the seam, so half of it leaves with each half of the door. A door given a `handle` wears
   that drawing instead, larger, split the same way: each half draws it whole and shows its own side of the seam.

   It fills the portal's link box, a square of the portal's diameter, so every size is a fraction of that box: the
   hexagon's width is 2 × 0.9 × cos 30° of the radius, 77.94% of the box, from 11.03%; its height 90%, from 5%.

   Each half never moves: it cuts its own shape with clip-path, and sliding is that shape's seam edge running back to
   the frame. A clip-path on any ancestor would cut the glass off from what is behind it and kill the blur, so the
   clip lives on the glass itself.

   On the landing the door is open while its portal forms, so the tunnel and the land behind it show first, and it
   slides shut once the portal is whole (ProductPortals.tsx). A door that mounts open starts open, so it never plays a
   slide nobody asked for. */

const OPENING = { duration: 0.5, ease: [0.2, 0.7, 0.2, 1] } as const
const SHUTTING = { duration: 0.7, ease: [0.4, 0, 0.2, 1] } as const

/** frosted glass: a blur of what is behind it, a faint tint and a soft sheen in the page's own colour */
const GLASS =
  'bg-foreground/[0.04] backdrop-blur-[3px] [background-image:linear-gradient(118deg,color-mix(in_oklch,var(--background)_35%,transparent),transparent_45%,transparent_70%,color-mix(in_oklch,var(--background)_18%,transparent))]'

/** a pointy-top hexagon of circumradius r round the origin */
const hexagon = (r: number) =>
  [-90, -30, 30, 90, 150, 210]
    .map(
      (deg) => `${(r * Math.cos((deg * Math.PI) / 180)).toFixed(2)},${(r * Math.sin((deg * Math.PI) / 180)).toFixed(2)}`
    )
    .join(' ')

/** p is how far open, 0 to 1. A half's shape is its half of the hexagon cut at its seam edge, which runs from the
    centre line (p 0) back to the frame (p 1); along the way it meets the slanted top and bottom edges at 25p% of the
    height from each end. */
const SHAPE = {
  left: (p: number) => `polygon(${(1 - p) * 100}% ${25 * p}%, ${(1 - p) * 100}% ${100 - 25 * p}%, 0% 75%, 0% 25%)`,
  right: (p: number) => `polygon(${p * 100}% ${25 * p}%, 100% 25%, 100% 75%, ${p * 100}% ${100 - 25 * p}%)`
}
const SEAM = { left: (p: number) => `${(1 - p) * 100}%`, right: (p: number) => `${p * 100}%` }

function Half({
  side,
  open,
  reduced,
  handle
}: {
  side: 'left' | 'right'
  open: boolean
  reduced: boolean
  handle?: ReactNode
}) {
  const p = useMotionValue(open && !reduced ? 1 : 0)
  useEffect(() => {
    if (reduced) return
    const run = animate(p, open ? 1 : 0, open ? OPENING : SHUTTING)
    return () => run.stop()
  }, [open, reduced, p])
  const clipPath = useTransform(p, SHAPE[side])
  const seam = useTransform(p, SEAM[side])
  return (
    <motion.span
      className={cn('absolute inset-y-0 w-1/2', GLASS, side === 'left' ? 'left-0' : 'right-0')}
      style={{ clipPath }}
      initial={false}
      animate={{ opacity: reduced && open ? 0 : 1 }}
      transition={open ? OPENING : SHUTTING}
    >
      {/* the seam: a fine edge of the glass, and the handle across it */}
      <motion.span className='absolute inset-y-0 w-px -translate-x-1/2 bg-foreground/15' style={{ left: seam }} />
      <motion.span
        className={cn('absolute top-1/2 aspect-square -translate-x-1/2 -translate-y-1/2', handle ? 'w-2/3' : 'w-[34%]')}
        style={{ left: seam }}
      >
        {handle ?? (
          <svg viewBox='-50 -50 100 100' className='size-full overflow-visible' fill='none' aria-hidden='true'>
            <polygon points={hexagon(42)} className='stroke-foreground' strokeWidth={13} strokeLinejoin='round' />
            <polygon points={hexagon(24)} className='stroke-ring' strokeWidth={18} strokeLinejoin='round' />
          </svg>
        )}
      </motion.span>
    </motion.span>
  )
}

export function PortalDoor({ open, handle }: { open: boolean; handle?: ReactNode }) {
  const reduced = useReducedMotion() ?? false
  return (
    <span aria-hidden='true' className='pointer-events-none absolute top-[5%] left-[11.03%] h-[90%] w-[77.94%]'>
      <Half side='left' open={open} reduced={reduced} handle={handle} />
      <Half side='right' open={open} reduced={reduced} handle={handle} />
    </span>
  )
}
