'use client'

import { motion } from 'motion/react'
import { DOT, Glyph, LINE, MARK } from './glyph'
import { iconMotion, type IconProps, useIconStill } from './icon-motion'

// Vinaya Brain's own mark, drawn like the rest of the family: straight lines at the hexagon's angles, the outline in the
// text's ink, one detail in the accent, one move. It lives in the library because more than one app shows it: the
// Vinaya site's product icons and Vinaya Brain's own header.

/** A hexagon, point up, as a path: its centre and its radius. */
export function hexPath(cx: number, cy: number, r: number): string {
  const x = r * 0.866
  const y = r * 0.5
  const at = (dx: number, dy: number) => `${(cx + dx).toFixed(2)} ${(cy + dy).toFixed(2)}`
  return `M${at(0, -r)} L${at(x, -y)} L${at(x, y)} L${at(0, r)} L${at(-x, y)} L${at(-x, -y)}Z`
}

/** A detail that scales about its own centre. */
export const CENTRED = 'origin-center! [transform-box:fill-box]!'

/* The Vinaya Brain's mark, scaled into the harness's centre: a pointy-top hexagon split into two hemispheres, three
   folds a side on its 60° angles, one neuron a side that fires and lights its fold outward, left then right. */
const LOBES = 'M27.41 17L18.55 22.09V33.91L27.41 39ZM28.59 17L37.45 22.09V33.91L28.59 39Z'
const FOLDS =
  'M21.38 21.86H23.75L25.16 24.31M20.2 27.05H22.57L23.98 29.51H26.35M20.91 33.2H23.27L24.69 35.65M34.62 21.86H32.25L30.84 24.31M35.8 27.05H33.43L32.02 29.51H29.65M35.09 33.2H32.73L31.31 35.65'
/**
 * Two folds a side, a pair centred on the hemisphere's height, each running in to the middle line between the
 * hemispheres: the Brain kept quiet where it sits small inside another drawing.
 */
const QUIET_FOLDS =
  'M20.2 23.8H22.57L23.98 26.25H27.41M20.2 29.8H22.57L23.98 32.25H27.41M35.8 23.8H33.43L32.02 26.25H28.59M35.8 29.8H33.43L32.02 32.25H28.59'
const QUIET_FIRING: { at: [number, number]; traces: string[]; delay: number }[] = [
  { at: [22.57, 23.8], traces: ['M22.57 23.8H20.2', 'M22.57 23.8L23.98 26.25H27.41'], delay: 0 },
  { at: [33.43, 29.8], traces: ['M33.43 29.8H35.8', 'M33.43 29.8L32.02 32.25H28.59'], delay: 1.8 }
]
const FIRING: { at: [number, number]; traces: string[]; delay: number }[] = [
  { at: [22.57, 27.05], traces: ['M22.57 27.05H20.2', 'M22.57 27.05L23.98 29.51H26.35'], delay: 0 },
  { at: [32.25, 21.86], traces: ['M32.25 21.86H34.62', 'M32.25 21.86L30.84 24.31'], delay: 1.8 }
]

/**
 * The Brain's mark: its two hemispheres, their folds, and the neurons that fire; still, only the left one is lit.
 * `quiet` keeps two folds a side, for the mark drawn small inside another icon.
 */
export function BrainMark({ paused, quiet = false }: { paused: boolean; quiet?: boolean }) {
  return (
    <>
      <path {...LINE} className='fill-background' d={LOBES} />
      <path {...LINE} d={quiet ? QUIET_FOLDS : FOLDS} />
      {(quiet ? QUIET_FIRING : FIRING).map(({ at: [x, y], traces, delay }, n) =>
        paused && n > 0 ? null : (
          <g key={`${x}-${y}`}>
            {traces.map((d) => (
              <motion.path
                key={`${paused ? 'still' : 'moving'}-${d}`}
                {...MARK}
                pathLength='1'
                d={d}
                {...iconMotion('brain-trace', paused, delay)}
                strokeDasharray={paused ? undefined : 1}
              />
            ))}
            <motion.g
              key={`${paused ? 'still' : 'moving'}-neuron`}
              className={CENTRED}
              {...iconMotion('brain-fire', paused, delay)}
            >
              <path {...DOT} d={hexPath(x, y, 1.42)} />
            </motion.g>
          </g>
        )
      )}
    </>
  )
}

/** Vinaya Brain: its mark on its own, the box fitted to the hemispheres' outline. */
export function VinayaBrainIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='18.1 16.55 19.8 22.9'>
      <BrainMark paused={paused} />
    </Glyph>
  )
}
