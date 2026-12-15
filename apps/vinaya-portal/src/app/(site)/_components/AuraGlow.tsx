'use client'

import { cn } from '@vinaya/ui'
import { motion, useInView, useReducedMotion } from 'motion/react'
import { useRef } from 'react'

/* An aura: a section glow that lives like the northern lights, and is felt more than seen. It never travels; only its
   edges move: three soft layers of one colour (a body, a tongue reaching out of it and a thin wisp across it), each
   slowly changing its outline, leaning and stretching on its own beat, so the light swells in one place and thins in
   another. On the left edge of the site it is brightest against that edge and dissipates inward, irregularly; on the
   right edge the same, mirrored; in the middle it is fainter, a few loose patches of different sizes rather than one
   shape. Each place has three shapes (`shape` 0 to 2), so no two auras on the site are drawn alike.

   The colour is the box's own text colour (`tone`), reached through currentColor. A light page washes colour out, so
   the light is drawn a little stronger there and taken back down on a dark page. It is not held to its section: it
   reaches past the section's top and bottom (its box is 30% taller each way), and every layer fades out along its own
   outline, so it never ends on a straight edge. Under reduced motion it holds one shape. Put it first inside a
   `relative isolate` box. */

export type AuraPlace = 'left' | 'middle' | 'right'
export type AuraShape = 0 | 1 | 2

/** each layer's light, by place: the side ones brightest at the site's edge, the middle one even and fainter */
const FILLS: Record<AuraPlace, readonly [string, string, string]> = {
  left: [
    'bg-[radial-gradient(farthest-side_at_0%_50%,color-mix(in_oklch,currentColor_15%,transparent),color-mix(in_oklch,currentColor_7%,transparent)_45%,transparent)]',
    'bg-[radial-gradient(farthest-side_at_0%_50%,color-mix(in_oklch,currentColor_11%,transparent),color-mix(in_oklch,currentColor_4%,transparent)_50%,transparent)]',
    'bg-[radial-gradient(farthest-side_at_0%_50%,color-mix(in_oklch,currentColor_10%,transparent),color-mix(in_oklch,currentColor_4%,transparent)_50%,transparent)]'
  ],
  middle: [
    'bg-[radial-gradient(closest-side,color-mix(in_oklch,currentColor_13%,transparent),color-mix(in_oklch,currentColor_7%,transparent)_55%,transparent)]',
    'bg-[radial-gradient(closest-side,color-mix(in_oklch,currentColor_11%,transparent),color-mix(in_oklch,currentColor_6%,transparent)_60%,transparent)]',
    'bg-[radial-gradient(closest-side,color-mix(in_oklch,currentColor_10%,transparent),color-mix(in_oklch,currentColor_4%,transparent)_60%,transparent)]'
  ],
  right: [
    'bg-[radial-gradient(farthest-side_at_100%_50%,color-mix(in_oklch,currentColor_15%,transparent),color-mix(in_oklch,currentColor_7%,transparent)_45%,transparent)]',
    'bg-[radial-gradient(farthest-side_at_100%_50%,color-mix(in_oklch,currentColor_11%,transparent),color-mix(in_oklch,currentColor_4%,transparent)_50%,transparent)]',
    'bg-[radial-gradient(farthest-side_at_100%_50%,color-mix(in_oklch,currentColor_10%,transparent),color-mix(in_oklch,currentColor_4%,transparent)_50%,transparent)]'
  ]
}

/** a stronger middle, for a colour the eye reads as fainter than the rest (a cool teal against the dark, say) */
const MIDDLE_STRONG = [
  'bg-[radial-gradient(closest-side,color-mix(in_oklch,currentColor_18%,transparent),color-mix(in_oklch,currentColor_10%,transparent)_55%,transparent)]',
  'bg-[radial-gradient(closest-side,color-mix(in_oklch,currentColor_15%,transparent),color-mix(in_oklch,currentColor_8%,transparent)_60%,transparent)]',
  'bg-[radial-gradient(closest-side,color-mix(in_oklch,currentColor_14%,transparent),color-mix(in_oklch,currentColor_6%,transparent)_60%,transparent)]'
] as const

/** where each layer sits (body, tongue, wisp), by place and shape */
const PLACES: Record<AuraPlace, readonly (readonly [string, string, string])[]> = {
  left: [
    ['-left-[4%] top-[12%] h-[74%] w-[34%]', 'left-0 top-[46%] h-[34%] w-[24%]', 'left-0 top-[24%] h-[10%] w-[30%]'],
    ['-left-[6%] top-[4%] h-[60%] w-[28%]', 'left-0 top-[52%] h-[40%] w-[18%]', 'left-0 top-[68%] h-[8%] w-[38%]'],
    ['-left-[3%] top-[30%] h-[64%] w-[40%]', 'left-0 top-[8%] h-[30%] w-[20%]', 'left-0 top-[44%] h-[12%] w-[26%]']
  ],
  middle: [
    [
      'left-[24%] top-[10%] h-[62%] w-[36%]',
      'left-[50%] top-[46%] h-[38%] w-[24%]',
      'left-[16%] top-[38%] h-[11%] w-[46%]'
    ],
    [
      'left-[40%] top-[30%] h-[56%] w-[32%]',
      'left-[26%] top-[14%] h-[30%] w-[22%]',
      'left-[34%] top-[62%] h-[9%] w-[44%]'
    ],
    [
      'left-[30%] top-[18%] h-[50%] w-[44%]',
      'left-[58%] top-[52%] h-[34%] w-[18%]',
      'left-[20%] top-[58%] h-[12%] w-[36%]'
    ]
  ],
  right: [
    ['-right-[4%] top-[12%] h-[74%] w-[34%]', 'right-0 top-[46%] h-[34%] w-[24%]', 'right-0 top-[24%] h-[10%] w-[30%]'],
    ['-right-[6%] top-[36%] h-[60%] w-[28%]', 'right-0 top-[8%] h-[40%] w-[18%]', 'right-0 top-[24%] h-[8%] w-[38%]'],
    ['-right-[3%] top-[6%] h-[64%] w-[40%]', 'right-0 top-[62%] h-[30%] w-[20%]', 'right-0 top-[44%] h-[12%] w-[26%]']
  ]
}

/** each layer's outline over one loop: organic, never a circle, never the same twice in a row */
const OUTLINES = [
  [
    '58% 42% 63% 37% / 41% 55% 45% 59%',
    '38% 62% 44% 56% / 60% 38% 62% 40%',
    '66% 34% 52% 48% / 36% 62% 38% 64%',
    '45% 55% 35% 65% / 52% 44% 56% 48%',
    '58% 42% 63% 37% / 41% 55% 45% 59%'
  ],
  [
    '40% 60% 55% 45% / 62% 40% 60% 38%',
    '65% 35% 40% 60% / 38% 62% 42% 58%',
    '35% 65% 62% 38% / 55% 45% 35% 65%',
    '40% 60% 55% 45% / 62% 40% 60% 38%'
  ],
  [
    '50% 50% 70% 30% / 50% 30% 70% 50%',
    '70% 30% 40% 60% / 30% 60% 40% 70%',
    '35% 65% 60% 40% / 65% 40% 60% 35%',
    '50% 50% 70% 30% / 50% 30% 70% 50%'
  ]
] as const

/** each layer's lean, stretch and beat; each shape leans its own way and keeps its own time */
const MOTION = [
  { rotate: [0, 4, -3, 2, 0], scaleX: [1, 1.06, 0.97, 1.04, 1], scaleY: [1, 0.95, 1.07, 0.98, 1], seconds: 17 },
  { rotate: [-6, 6, -2, -6], scaleX: [1, 0.9, 1.12, 1], scaleY: [1, 1.15, 0.92, 1], seconds: 12 },
  { rotate: [-10, -2, -14, -10], scaleX: [1, 1.2, 0.9, 1], scaleY: [1, 0.7, 1.3, 1], seconds: 9 }
] as const
const LEAN = [1, -1, 0.6] as const
const PACE = [1, 1.2, 0.85] as const

export function AuraGlow({
  at,
  shape = 0,
  tone,
  strong = false,
  className
}: {
  at: AuraPlace
  shape?: AuraShape
  tone: string
  /** a middle aura drawn stronger, for a colour that reads faint */
  strong?: boolean
  className?: string
}) {
  // the shapes move only while near the screen: off it, each would still repaint a large blur every frame
  const box = useRef<HTMLDivElement>(null)
  const near = useInView(box, { margin: '200px 0px' })
  const reduced = (useReducedMotion() ?? false) || !near
  const places = PLACES[at][shape] ?? PLACES[at][0] ?? []
  const fills = strong && at === 'middle' ? MIDDLE_STRONG : FILLS[at]
  return (
    <div
      ref={box}
      aria-hidden='true'
      className={cn('pointer-events-none absolute inset-x-0 -inset-y-[30%] -z-10 dark:opacity-70', tone, className)}
    >
      {places.map((place, i) => {
        const move = MOTION[i] ?? MOTION[0]
        const outline = OUTLINES[(i + shape) % OUTLINES.length] ?? OUTLINES[0]
        const rotate = move.rotate.map((deg) => deg * LEAN[shape])
        return (
          <motion.div
            key={place}
            className={cn('absolute blur-2xl', place, fills[i])}
            initial={{ borderRadius: outline[0], rotate: rotate[0] }}
            animate={
              reduced
                ? { borderRadius: outline[0], rotate: rotate[0] }
                : { borderRadius: [...outline], rotate, scaleX: [...move.scaleX], scaleY: [...move.scaleY] }
            }
            transition={
              reduced
                ? { duration: 0 }
                : { duration: move.seconds * PACE[shape], repeat: Number.POSITIVE_INFINITY, ease: 'easeInOut' }
            }
          />
        )
      })}
    </div>
  )
}
