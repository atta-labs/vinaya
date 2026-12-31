'use client'

import { motion } from 'motion/react'
import { Glyph, iconMotion, type IconProps, LINE, MARK, useIconStill, TelemetryIcon } from '@vinaya/ui'
export { ConfigurationIcon, LogIcon, RunBrainIcon } from '@vinaya/ui'

/**
 * Narration: the Log read as plain sentences. A pointed speech bubble holding two written lines; the newest line writes
 * itself in the accent, as the Log icon's does.
 */
export function NarrationIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.5 3 19 18'>
      <path {...LINE} d='M3 3.5H21V16.5H10L6 20.5V16.5H3ZM6 7.5H18M6 10.5H15' />
      <g>
        <motion.path
          key={paused ? 'still-1' : 'moving-1'}
          {...MARK}
          pathLength='1'
          d='M6 13.5H16.5'
          {...iconMotion('mv-draw', paused)}
          strokeDasharray={paused ? undefined : 1}
        />
      </g>
    </Glyph>
  )
}

// Telemetry's drawing is in the shared library, since the Brain shows it for Statistics too.
export { TelemetryIcon }

export function SelfImprovementIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.052 7.152 21.896 9.697'>
      <path {...LINE} d='M12 12L15.05 8.95A4.31 4.31 0 1 1 15.05 15.05L8.95 8.95A4.31 4.31 0 1 0 8.95 15.05L12 12' />
      <motion.path
        key={paused ? 'still-10' : 'moving-10'}
        {...MARK}
        pathLength='1'
        d='M12 12L15.05 8.95A4.31 4.31 0 1 1 15.05 15.05L8.95 8.95A4.31 4.31 0 1 0 8.95 15.05L12 12'
        {...iconMotion('mv-orbit', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
      {/* Flat-top, corners pointing into the two loops: the hexagon shares the loop's own mirror axes, so all four
          strands meet it the same way. The screw line stands upright between its flat top and bottom. */}
      <path
        {...LINE}
        className='fill-background'
        d='M14.10 12.00 L13.05 13.81 L10.95 13.81 L9.90 12.00 L10.95 10.18 L13.05 10.18Z'
      />
      <path {...LINE} d='M12.00 13.15L12.00 10.84' />
    </Glyph>
  )
}
