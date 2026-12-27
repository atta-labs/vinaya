'use client'

import { useStillPreference } from '../lib/reduced-motion'
import { motion, useInView } from 'motion/react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { ENGRAVING_CLASSES, ENGRAVING_CUT, ENGRAVING_FIRE } from '../lib/engraving'
import { cn } from '../lib/utils'

// A mark cut into a material: it stands alone on bare titanium, never in a diagram and never beside drawn icons. The
// plate's own grain shows through the floor of the cut; a shadow under one wall makes the depth. No light
// along its edges: a light line reads as a border drawn on the plate. Every colour is the theme's.

/** One stroke of an engraving, in the order the fire cuts them. */
export interface EngravingStroke {
  d: string
  width: number
  /** When the fire reaches this stroke and how long it takes to run it, in seconds. */
  delay: number
  duration: number
  /** A solid shape the stroke fills instead of a line it draws: `d` is then the path the fire takes through it. */
  shape?: string
}

export interface Engraving {
  /** The side of the drawing's square view box. */
  size: number
  /** How deep the cut looks, in the drawing's units; without one, what suits a large mark. */
  depth?: number
  strokes: EngravingStroke[]
}

/** Vinaya's own logo: the hexagon, the two blades of its V, the core. Closed lines start mid-edge, so their ends meet flat. */
export const VINAYA_ENGRAVING: Engraving = {
  size: 512,
  strokes: [
    { d: 'M358.2 79L460.4 138V374L256 492L51.6 374V138L256 20Z', width: 26, delay: 0, duration: 0.63 },
    {
      d: 'M96 118Q142 300 259 474',
      width: 120,
      delay: 0.5,
      duration: 0.45,
      shape: 'M64.6 145.5L134.6 105.1Q172 300 262 458L256 477Q118 298 64.6 145.5Z'
    },
    {
      d: 'M416 118Q370 300 253 474',
      width: 120,
      delay: 0.5,
      duration: 0.45,
      shape: 'M447.4 145.5L377.4 105.1Q340 300 250 458L256 477Q394 298 447.4 145.5Z'
    },
    { d: 'M237.8 286.5L219.6 276V234L256 213L292.4 234V276L256 297Z', width: 18, delay: 0.8, duration: 0.23 }
  ]
}

const RUN = [0.4, 0.05, 0.45, 1] as const
/** What a mark can stand in that takes the pointer and the keyboard for it. */
const LINKS = 'a, button, summary, [role=button]'
/** How fast the fire runs, against the times its strokes are written with: above 1 is slower. */
const PACE = 1.15
/** What still glows behind the fire's head, as shares of the stroke, laid over each other: hot right behind the head,
 * then cooling, then black. The mark is never all alight, so it is read while it is being cut. */
const GLOW = [
  { dash: 0.34, opacity: 0.3 },
  { dash: 0.22, opacity: 0.5 },
  { dash: 0.12, opacity: 1 }
]
const TAIL = 0.34

export interface EngravedMarkProps {
  engraving?: Engraving
  /**
   * Forge the mark the first time it is seen: the metal starts bare, a line of fire cuts the mark, and it cools into the
   * engraving. Off by default, the mark is simply engraved; so it is for a visitor who asks for less motion.
   */
  fire?: boolean
  /** Keep the engraving in the metal while the fire runs through it, for a mark its owner lights again and again. Any
   * other mark lights itself when the pointer comes over it, or over the link or button it is in, and when that is focused
   * from the keyboard, unless `hover` is off. */
  carved?: boolean
  /** The fire runs through it again when it, or the link or button it is in, is pointed at or focused (on by default). */
  hover?: boolean
  /** The fire has gone out. */
  onCold?: () => void
  /** Its width and its place; the height follows. */
  className?: string
}

/** A decorative mark cut into the material under it. */
export function EngravedMark({
  engraving = VINAYA_ENGRAVING,
  fire = false,
  carved = false,
  hover = true,
  onCold,
  className
}: EngravedMarkProps) {
  const box = useRef<HTMLDivElement>(null)
  const id = useId()
  // forged for the first time, it waits until it is well up the screen, where the eye already is
  const seen = useInView(box, { once: true, amount: 0.3, margin: carved ? '0px' : '0px 0px -20% 0px' })
  const still = useStillPreference()
  const [cold, setCold] = useState(false)
  const [touched, setTouched] = useState(false)
  const first = fire && !cold
  const forging = !still && (first || touched)
  const burning = forging && seen
  // only a first forging starts from bare metal
  const kept = carved || !first
  const asleep = carved || !hover

  // turned off and on again, the fire cuts the mark again
  useEffect(() => {
    if (!fire) setCold(false)
  }, [fire])

  // a fire already burning runs out first
  useEffect(() => {
    const host = box.current?.closest(LINKS) ?? box.current
    if (asleep || !host) return
    // the pointer has moved onto it and not left it since: one visit, one fire
    let pointed = false
    // only a pointer that moves onto it lights it: a page scrolled under a resting pointer enters it too, unmoved
    const onMove = (event: Event) => {
      if (pointed || !(event instanceof PointerEvent) || (event.movementX === 0 && event.movementY === 0)) return
      pointed = true
      setTouched(true)
    }
    const onLeave = () => {
      pointed = false
    }
    const onFocus = () => {
      if (host.matches(':focus-visible')) setTouched(true)
    }
    host.addEventListener('pointermove', onMove)
    host.addEventListener('pointerleave', onLeave)
    host.addEventListener('focus', onFocus)
    return () => {
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
      host.removeEventListener('focus', onFocus)
    }
  }, [asleep])

  const burnt = () => {
    setCold(true)
    setTouched(false)
    onCold?.()
  }

  const { size, strokes } = engraving
  const depth = engraving.depth ?? size * ENGRAVING_CUT.depth
  const ref = (name: string) => `url(#${id}${name})`
  const field = { x: -size, y: -size, width: size * 3, height: size * 3 }
  const around = { x: -size * 0.6, y: -size * 0.6, width: size * 2.2, height: size * 2.2 }

  const whole = strokes.map(({ d, width, shape }) =>
    shape ? (
      <path key={d} d={shape} fill='currentColor' stroke='none' />
    ) : (
      <path key={d} d={d} strokeWidth={width} fill='none' stroke='currentColor' strokeLinejoin='round' />
    )
  )
  /** When the last stroke has gone black, in seconds. */
  const over = Math.max(...strokes.map(({ delay, duration }) => (delay + duration * (1 + TAIL)) * PACE))
  /** The strokes as the fire runs them: `trail` leaves all it has passed, otherwise only a length `dash` behind its
   * head, which runs out at the stroke's end. */
  const run = (dash: number, scale = 1, trail = false) =>
    strokes.map(({ d, width, delay, duration, shape }, n) => {
      const line = (
        <motion.path
          key={d}
          d={d}
          pathLength={1}
          fill='none'
          stroke='currentColor'
          strokeLinejoin='round'
          strokeWidth={width * scale}
          strokeDasharray={`${trail ? 1 : dash} 3`}
          initial={{ strokeDashoffset: dash + 0.01 }}
          animate={burning ? { strokeDashoffset: trail ? 0 : [dash + 0.01, dash - 1, -1.01] } : undefined}
          transition={
            trail
              ? { duration: duration * PACE, delay: delay * PACE, ease: RUN }
              : {
                  duration: duration * (1 + dash) * PACE,
                  delay: delay * PACE,
                  times: [0, 1 / (1 + dash), 1],
                  ease: [RUN, 'linear']
                }
          }
        />
      )
      return shape ? (
        <g key={d} clipPath={ref(`clip${n}`)}>
          {line}
        </g>
      ) : (
        line
      )
    })

  const cut = (children: ReactNode) => (forging && !kept ? <g mask={ref('cut')}>{children}</g> : children)
  const layer = { viewBox: `0 0 ${size} ${size}`, className: 'absolute inset-0 size-full overflow-visible' }
  // the theme has no colour darker than a dark page, so shade is the page's own dark multiplied into the plate
  const shade = cn(layer.className, 'text-foreground mix-blend-multiply dark:text-background')

  return (
    <div
      ref={box}
      aria-hidden
      data-slot='engraved-mark'
      data-state={forging ? (burning ? 'forging' : 'bare') : 'engraved'}
      className={cn('relative aspect-square', asleep && 'pointer-events-none', className)}
    >
      {/* the floor of the cut */}
      <svg aria-hidden='true' {...layer} className={shade}>
        <defs>
          <filter id={`${id}soft`} {...around} filterUnits='userSpaceOnUse'>
            <feGaussianBlur stdDeviation={depth * ENGRAVING_CUT.blur} />
          </filter>
          <mask id={`${id}inside`} maskUnits='userSpaceOnUse' {...field}>
            <g color='white'>{whole}</g>
          </mask>
          <mask id={`${id}outside`} maskUnits='userSpaceOnUse' {...field}>
            <rect {...field} fill='white' />
            <g color='black'>{whole}</g>
          </mask>
          <mask id={`${id}wall`} maskUnits='userSpaceOnUse' {...field}>
            <rect {...field} fill='white' />
            <g
              color='black'
              filter={ref('soft')}
              transform={`translate(${depth * ENGRAVING_CUT.wallX} ${depth * ENGRAVING_CUT.wallY})`}
            >
              {whole}
            </g>
          </mask>
          {forging && (
            <>
              {strokes.map(({ d, shape }, n) =>
                shape ? (
                  <clipPath key={d} id={`${id}clip${n}`}>
                    <path d={shape} />
                  </clipPath>
                ) : null
              )}
              {/* the cut exists only where the fire has been, a hair wider than the fire so its walls show too */}
              <filter id={`${id}grown`} {...around} filterUnits='userSpaceOnUse'>
                <feMorphology operator='dilate' radius={depth * 0.95} />
              </filter>
              <mask id={`${id}glowing`} maskUnits='userSpaceOnUse' {...field}>
                {GLOW.map(({ dash, opacity }) => (
                  <g key={dash} color='white' opacity={opacity}>
                    {run(dash)}
                  </g>
                ))}
              </mask>
              <mask id={`${id}cut`} maskUnits='userSpaceOnUse' {...field}>
                <g color='white' filter={ref('grown')}>
                  {run(1, 1, true)}
                </g>
              </mask>
            </>
          )}
        </defs>
        {cut(<g className={ENGRAVING_CLASSES.floor}>{whole}</g>)}
      </svg>
      {burning && <Fire id={id} size={size} run={run} seconds={over} onCold={burnt} />}
      {/* the wall in shadow */}
      <svg aria-hidden='true' {...layer} className={shade}>
        {cut(
          <g mask={ref('inside')}>
            <rect {...field} mask={ref('wall')} fill='currentColor' className={ENGRAVING_CLASSES.wall} />
          </g>
        )}
      </svg>
    </div>
  )
}

interface FireProps {
  id: string
  size: number
  run: (dash: number, scale?: number) => ReactNode
  /** How long it burns, in seconds. */
  seconds: number
  onCold: () => void
}

/** The fire in the cut: its burning head, the molten metal right behind it, and its light on the plate around. */
function Fire({ id, size, run, seconds, onCold }: FireProps) {
  const ref = (name: string) => `url(#${id}${name})`
  const field = { x: -size, y: -size, width: size * 3, height: size * 3 }
  const around = { x: -size * 0.6, y: -size * 0.6, width: size * 2.2, height: size * 2.2 }
  const [dx, dy] = [size * 0.34, size * 0.42]
  // the bands of heat are torn into tongues, so moving through them they lick like flames
  const molten = (
    <g mask={ref('glowing')}>
      <g filter={ref('tongues')}>
        <rect {...field} fill={ref('molten')} />
      </g>
    </g>
  )
  // the fire is fire in every theme; the theme's own accent is the light it throws on the plate
  const [ember, flame, bright] = [ENGRAVING_FIRE.ember, ENGRAVING_FIRE.flame, ENGRAVING_FIRE.bright].map(
    (stopColor) => ({
      stopColor
    })
  )

  return (
    <motion.svg
      aria-hidden='true'
      viewBox={`0 0 ${size} ${size}`}
      className='absolute inset-0 size-full overflow-visible'
      initial={{ opacity: 1 }}
      animate={{ opacity: [1, 1, 0] }}
      transition={{ duration: seconds + 0.1, times: [0, 0.9, 1], ease: 'linear' }}
      onAnimationComplete={onCold}
    >
      <defs>
        <motion.linearGradient
          id={`${id}molten`}
          gradientUnits='userSpaceOnUse'
          spreadMethod='repeat'
          initial={{ x1: 0, y1: 0, x2: dx, y2: dy }}
          animate={{ x1: -dx, y1: -dy, x2: 0, y2: 0 }}
          transition={{ duration: 1.1, ease: 'linear', repeat: Number.POSITIVE_INFINITY }}
        >
          <stop offset='0' style={ember} />
          <stop offset='0.32' style={flame} />
          <stop offset='0.5' style={bright} />
          <stop offset='0.68' style={flame} />
          <stop offset='1' style={ember} />
        </motion.linearGradient>
        <filter id={`${id}tongues`} x={0} y={0} width={size} height={size} filterUnits='userSpaceOnUse'>
          <feTurbulence type='fractalNoise' baseFrequency={`${9 / size} ${4 / size}`} numOctaves='3' seed='7' />
          <feDisplacementMap in='SourceGraphic' scale={size / 1.6} xChannelSelector='R' yChannelSelector='G' />
        </filter>
        <filter id={`${id}ragged`} {...around} filterUnits='userSpaceOnUse'>
          <feTurbulence type='fractalNoise' baseFrequency={7 / size} numOctaves='2' seed='4' />
          <feDisplacementMap in='SourceGraphic' scale={size / 8} xChannelSelector='R' yChannelSelector='G' />
        </filter>
        <filter id={`${id}halo`} {...around} filterUnits='userSpaceOnUse'>
          <feGaussianBlur stdDeviation={size / 32} />
        </filter>
        <filter id={`${id}blur`} {...around} filterUnits='userSpaceOnUse'>
          <feGaussianBlur stdDeviation={size / 110} />
        </filter>
      </defs>
      <g filter={ref('halo')} mask={ref('outside')} className='text-ring opacity-60 dark:opacity-90'>
        <g mask={ref('glowing')}>
          <rect {...field} fill='currentColor' />
        </g>
      </g>
      {molten}
      <g filter={ref('blur')} className='text-warning'>
        {run(0.1, 0.8)}
      </g>
      <g mask={ref('inside')}>
        <g filter={ref('blur')} className='text-card dark:text-foreground'>
          <g filter={ref('ragged')}>{run(0.04, 0.8)}</g>
        </g>
      </g>
    </motion.svg>
  )
}
