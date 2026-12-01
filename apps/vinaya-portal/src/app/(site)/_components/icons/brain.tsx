'use client'

import { motion } from 'motion/react'
import { Glyph, LINE, MARK, DOT } from './glyph'
import { iconMotion, useIconStill, type IconProps } from './icon-motion'

// Vinaya Brain's own mark, and its steps Findings (Learn) and Proposals (Improve). Drawn like the rest of the family: straight lines at
// the hexagon's angles, the outline in the text's ink, one detail in the accent, one move.

/** A hexagon, point up, as a path: its centre and its radius. */
function hex(cx: number, cy: number, r: number): string {
  const x = r * 0.866
  const y = r * 0.5
  const at = (dx: number, dy: number) => `${(cx + dx).toFixed(2)} ${(cy + dy).toFixed(2)}`
  return `M${at(0, -r)} L${at(x, -y)} L${at(x, y)} L${at(0, r)} L${at(-x, y)} L${at(-x, -y)}Z`
}

/** A detail that scales about its own centre. */
const CENTRED = 'origin-center! [transform-box:fill-box]!'

/* ── Findings: a pointed bulb; the neurons inside fire one after another, then a check ── */

/** The pointed bulb, shared by Thinking and Findings (Learn): the same outline, a different sign inside. */
export const BULB = 'M12 2.5L17.63 5.75V12.25L14.8 14.4V17.2H9.2V14.4L6.37 12.25V5.75ZM9.6 20.5H14.4'
/** The pointed bulb's box. */
export const BULB_BOX = '5.949 2.079 12.101 18.841'
const NEURONS: [number, number][] = [
  [8.7, 7.4],
  [12.4, 5.4],
  [15.4, 8.0],
  [11.6, 9.9],
  [14.6, 12.2],
  [9.0, 12.1]
]
const WIRES =
  'M8.7 7.4L12.4 5.4M12.4 5.4L15.4 8M8.7 7.4L11.6 9.9M12.4 5.4L11.6 9.9M11.6 9.9L15.4 8M11.6 9.9L14.6 12.2M11.6 9.9L9 12.1M15.4 8L14.6 12.2'
const CHECK = 'M8.8 9.4L11 11.6L15.4 7'

export function FindingsIcon({ className, size, still = false }: IconProps) {
  const paused = useIconStill(still)
  const network = (
    <>
      <path {...LINE} d={WIRES} />
      {NEURONS.map(([x, y]) => (
        <path key={`${x}-${y}`} fill='currentColor' stroke='none' d={hex(x, y, 0.85)} />
      ))}
    </>
  )
  return (
    <Glyph size={size} className={className} viewBox={BULB_BOX}>
      <path {...LINE} d={BULB} />
      {/* Still (small, or reduced motion), the network sits quiet behind the check it led to. */}
      {paused ? (
        <g opacity='0.35'>{network}</g>
      ) : (
        <motion.g key='moving-net' {...iconMotion('learn-net', paused)}>
          {network}
        </motion.g>
      )}
      {paused
        ? null
        : NEURONS.map(([x, y], i) => (
            <motion.g key={`moving-fire-${x}-${y}`} className={CENTRED} {...iconMotion('learn-fire', paused, i * 0.3)}>
              <path {...DOT} d={hex(x, y, 1.15)} />
            </motion.g>
          ))}
      <g>
        <motion.path
          key={paused ? 'still-check' : 'moving-check'}
          {...MARK}
          pathLength='1'
          d={CHECK}
          {...iconMotion('learn-check', paused)}
          strokeDasharray={paused ? undefined : 1}
        />
      </g>
    </Glyph>
  )
}

/* ── Proposals: the harness with the Vinaya Brain at its centre ── */

const ARMS = 'M22.05 22.05L11 11M33.95 22.05L45 11M22.05 33.95L11 45M33.95 33.95L45 45'
const NUTS: [string, string][] = [
  ['M15.63 12.24 L12.24 15.63 L7.60 14.39 L6.36 9.75 L9.75 6.36 L14.39 7.60Z', 'M9.13 12.86L12.86 9.13'],
  ['M49.63 12.24 L46.24 15.63 L41.60 14.39 L40.36 9.75 L43.75 6.36 L48.39 7.60Z', 'M43.13 9.13L46.86 12.86'],
  ['M15.63 46.24 L12.24 49.63 L7.60 48.39 L6.36 43.75 L9.75 40.36 L14.39 41.60Z', 'M12.86 46.86L9.13 43.13'],
  ['M49.63 46.24 L46.24 49.63 L41.60 48.39 L40.36 43.75 L43.75 40.36 L48.39 41.60Z', 'M46.86 43.13L43.13 46.86']
]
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
function BrainMark({ paused, quiet = false }: { paused: boolean; quiet?: boolean }) {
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
              <path {...DOT} d={hex(x, y, 1.42)} />
            </motion.g>
          </g>
        )
      )}
    </>
  )
}

/** Vinaya Brain: its mark on its own, the box fitted to the hemispheres' outline. */
export function VinayaBrainIcon({ className, size, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} className={className} viewBox='17.05 16 21.9 24'>
      <BrainMark paused={paused} />
    </Glyph>
  )
}

export function ProposalsIcon({ className, size, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} className={className} viewBox='5.559 5.559 44.882 44.882'>
      <path {...LINE} d={ARMS} />
      {NUTS.map(([nut, screw], i) => (
        <motion.g
          key={`${paused ? 'still' : 'moving'}-nut-${screw}`}
          className={CENTRED}
          {...iconMotion('a-nut', paused, i * 0.12)}
        >
          <path {...LINE} className='fill-background' d={nut} />
          <path {...LINE} d={screw} />
        </motion.g>
      ))}
      <BrainMark paused={paused} quiet />
    </Glyph>
  )
}
