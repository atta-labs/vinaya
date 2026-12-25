'use client'

import { FINE, Glyph, type GlyphAlign, type GlyphWeight, type IconSize, LINE, MARK, SIGNATURE } from '@vinaya/ui'
import { motion, useReducedMotion } from 'motion/react'
import { useId } from 'react'

/**
 * Vinaya Engine: the hexagon reactor, the one drawing the Engine has at every size. A housing holds six coil segments
 * around the inner hexagon; inside that hexagon, and never outside it, the fusion core burns: a plasma whose edge keeps
 * moving, brighter toward its centre, all of it in the accent, with a slow pulse. Nothing else lights up. It starts
 * cold and powers on when it is shown (POWER): the housing draws itself, the coils light one by one round it, and the
 * core ignites. As an icon it tells that again and again (ROUND), with a long rest while everything is lit. Under
 * reduced motion, or `still`, it is shown on, and the plasma and the pulse hold still.
 *
 * It is drawn on the shared Glyph, so its sizes and line weights are the icon family's. At the compact sizes (a menu
 * row, a sidebar label) the coils are left out, and the housing, the inner hexagon and the core igniting in it read on
 * their own. Shown large as an illustration it takes the Glyph's `light` stroke, powers on once and only breathes a little.
 */

const CENTRE = 50
const f = (n: number) => Number(n.toFixed(2))

/** The six corners of a pointy-top hexagon of radius `r` around the centre. */
function corners(r: number): [number, number][] {
  return Array.from({ length: 6 }, (_, i) => {
    const a = ((-90 + 60 * i) * Math.PI) / 180
    return [f(CENTRE + r * Math.cos(a)), f(CENTRE + r * Math.sin(a))]
  })
}
const hexagon = (r: number) => `M${corners(r).join('L')}Z`
const along = (p: [number, number], q: [number, number], t: number): [number, number] => [
  f(p[0] + (q[0] - p[0]) * t),
  f(p[1] + (q[1] - p[1]) * t)
]

// one coil per face: the band between the inner hexagon's ring and the housing's, with a gap at every corner
const INNER = corners(22)
const OUTER = corners(33)
const COILS = INNER.map((p, k) => {
  const n = (k + 1) % 6
  const q = INNER[n] ?? p
  const P = OUTER[k] ?? p
  const Q = OUTER[n] ?? p
  return `M${along(p, q, 0.12)}L${along(P, Q, 0.1)}L${along(P, Q, 0.9)}L${along(p, q, 0.88)}Z`
})

/** Its power-on, in seconds: the housing drawing itself, each coil lighting (`light`) a beat after the one before, the
 * core igniting after the last coil, and the whole of it. */
export const POWER = { housing: 0.6, coil: 0.12, light: 0.3, ignite: 1.3, on: 1.8 } as const

/** When coil `k` starts to light. */
const coilAt = (k: number) => POWER.housing * 0.6 + k * POWER.coil

/** An icon's round, in seconds: it powers on, rests lit, and its coils sink together so it can power on again. */
const ROUND = { sink: 5.2, end: 6.4 } as const

/** A loop from what is shown at each second. The easing is given to every step by itself: the browser runs an opacity
 * loop on its own, and would lay one easing over the whole of it. */
const round = (seconds: readonly number[]) => ({
  duration: ROUND.end,
  times: seconds.map((second) => second / ROUND.end),
  ease: seconds.slice(1).map(() => SIGNATURE),
  repeat: Number.POSITIVE_INFINITY
})

const coilRound = (k: number) => ({
  animate: { opacity: [0.15, 0.15, 1, 1, 0.15] },
  transition: round([0, coilAt(k), coilAt(k) + POWER.light, ROUND.sink, ROUND.end])
})

/** The core over a round: low while the coils light, it swells as the last one does, then takes one more breath. */
const CORE_ROUND = {
  animate: {
    scale: [0.7, 0.7, 1.04, 1.04, 0.8, 1.04, 1.04, 0.7],
    opacity: [0.5, 0.5, 1, 1, 0.65, 1, 1, 0.5]
  },
  transition: round([0, 1.1, 2.1, 2.5, 3.6, 4.6, 4.9, ROUND.end])
}

/** The core of the large illustration, where a deep breath would be busy. */
const CORE_LARGE = {
  animate: { scale: [0.95, 1.05, 0.98, 1.07, 0.95], opacity: [0.85, 1, 1, 1, 0.85] },
  transition: { duration: 4.5, ease: 'easeInOut' as const, repeat: Number.POSITIVE_INFINITY }
}

export function EngineReactor({
  className,
  size = 'display',
  weight,
  align,
  stroke = 'regular',
  still = false
}: {
  className?: string
  size?: IconSize
  weight?: GlyphWeight
  align?: GlyphAlign
  stroke?: 'regular' | 'light'
  /** shown on and holding still, as under reduced motion */
  still?: boolean
}) {
  const reduced = Boolean(useReducedMotion()) || still
  const compact = size === 'row' || size === 'sidebar'
  const large = stroke === 'light'
  const core = large ? CORE_LARGE : CORE_ROUND
  const id = useId().replace(/:/g, '')
  return (
    <Glyph
      key={reduced ? 'still' : 'moving'}
      size={size}
      weight={weight}
      align={align}
      stroke={stroke}
      className={className}
      viewBox='0 0 100 100'
    >
      <defs>
        <radialGradient id={`${id}-hot`}>
          <stop offset='0' stopColor='currentColor' className='text-ring' />
          <stop offset='0.45' stopColor='currentColor' stopOpacity='0.9' className='text-ring' />
          <stop offset='1' stopColor='currentColor' stopOpacity='0' className='text-ring' />
        </radialGradient>
        {/* the plasma: the core's edge pushed about by moving noise, then softened */}
        <filter id={`${id}-plasma`} x='-30%' y='-30%' width='160%' height='160%'>
          <feTurbulence type='fractalNoise' baseFrequency='0.09' numOctaves={2} seed={3} result='noise'>
            {reduced ? null : (
              <animate
                attributeName='baseFrequency'
                values='0.07;0.12;0.08;0.11;0.07'
                dur='6s'
                repeatCount='indefinite'
              />
            )}
          </feTurbulence>
          <feDisplacementMap
            in='SourceGraphic'
            in2='noise'
            scale={7}
            xChannelSelector='R'
            yChannelSelector='G'
            result='moved'
          />
          <feGaussianBlur in='moved' stdDeviation={1.2} />
        </filter>
        <filter id={`${id}-glow`} x='-50%' y='-50%' width='200%' height='200%'>
          <feGaussianBlur stdDeviation={2} />
        </filter>
        <clipPath id={`${id}-chamber`}>
          <path d={hexagon(16)} />
        </clipPath>
      </defs>
      <motion.path
        {...LINE}
        d={hexagon(46)}
        className='fill-background'
        initial={reduced ? undefined : { pathLength: 0 }}
        animate={reduced ? undefined : { pathLength: 1 }}
        transition={{ duration: POWER.housing, ease: 'easeInOut' }}
      />
      {compact
        ? null
        : COILS.map((d, k) => (
            <motion.path
              key={d}
              {...FINE}
              d={d}
              className='fill-ring/30 stroke-ring'
              initial={reduced ? undefined : { opacity: 0.08 }}
              {...(reduced
                ? {}
                : large
                  ? { animate: { opacity: 1 }, transition: { duration: POWER.light, delay: coilAt(k) } }
                  : coilRound(k))}
            />
          ))}
      <path {...MARK} d={hexagon(17)} />
      <motion.g
        clipPath={`url(#${id}-chamber)`}
        className='origin-center [transform-box:fill-box]'
        initial={reduced ? undefined : { opacity: 0, scale: 0.2 }}
        animate={reduced ? undefined : { opacity: 1, scale: 1 }}
        transition={{ duration: POWER.on - POWER.ignite, delay: POWER.ignite, ease: 'easeOut' }}
      >
        <motion.g
          className='origin-center [transform-box:fill-box]'
          initial={reduced ? undefined : { scale: core.animate.scale[0], opacity: core.animate.opacity[0] }}
          {...(reduced ? {} : core)}
        >
          <circle
            cx={CENTRE}
            cy={CENTRE}
            r={15}
            className='fill-ring'
            fillOpacity={0.5}
            filter={`url(#${id}-plasma)`}
          />
          <circle cx={CENTRE} cy={CENTRE} r={10} fill={`url(#${id}-hot)`} filter={`url(#${id}-plasma)`} />
          <circle cx={CENTRE} cy={CENTRE} r={6} className='fill-ring' filter={`url(#${id}-glow)`} />
        </motion.g>
      </motion.g>
    </Glyph>
  )
}
