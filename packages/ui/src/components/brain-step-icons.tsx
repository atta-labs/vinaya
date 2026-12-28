'use client'

import { motion } from 'motion/react'
import { DOT, Glyph, LINE, MARK } from './glyph'
import { type IconProps, iconMotion, useIconStill } from './icon-motion'
import { BrainMark, CENTRED, hexPath } from './vinaya-brain-icon'

// Vinaya Brain's steps Findings (Learn) and Proposals (Improve), drawn like the Brain's own mark: straight lines at
// the hexagon's angles, the outline in the text's ink, one detail in the accent, one move.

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

export function FindingsIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  const network = (
    <>
      <path {...LINE} d={WIRES} />
      {NEURONS.map(([x, y]) => (
        <path key={`${x}-${y}`} fill='currentColor' stroke='none' d={hexPath(x, y, 0.85)} />
      ))}
    </>
  )
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox={BULB_BOX}>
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
              <path {...DOT} d={hexPath(x, y, 1.15)} />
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
export function ProposalsIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='5.559 5.559 44.882 44.882'>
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

/* ── Statistics: rising bars with a hexagon over the newest ── */

export function TelemetryIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 3.8 18.857 17.735'>
      <path {...LINE} d='M3 21H21M6 21V15M10.5 21V11M15 21V13' />
      <motion.g
        key={paused ? 'still-2' : 'moving-2'}
        className='origin-bottom! [transform-box:fill-box]!'
        {...iconMotion('mv-grow', paused)}
      >
        <path {...MARK} d='M19 21V9.2' />
      </motion.g>
      <motion.g key={paused ? 'still-3' : 'moving-3'} {...iconMotion('mv-rise', paused)}>
        <path {...DOT} d='M19.00 3.80 L21.07 5.00 L21.07 7.40 L19.00 8.60 L16.92 7.40 L16.92 5.00Z' />
      </motion.g>
    </Glyph>
  )
}
