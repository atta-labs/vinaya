'use client'

import { motion } from 'motion/react'
import { DOT, Glyph, LINE, MARK } from './glyph'
import { iconMotion, type IconProps, useIconStill } from './icon-motion'
import { hexPath as hex } from './vinaya-brain-icon'

// Mission Control's own mark, a radar. It lives in the library because more than one app shows it: the Vinaya site's
// product icons and the Brain's board while its Log is quiet.

/** A detail that turns about the middle of the 24-unit grid. */
const ABOUT_MIDDLE = 'origin-[12px_12px]! [transform-box:view-box]!'

export function MissionControlIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 2.571 18.857 18.857'>
      {/* A radar: the sweep turns at one even speed and lights the blip as it passes. */}
      <circle {...LINE} cx='12' cy='12' r='9' />
      <circle {...LINE} cx='12' cy='12' r='4.5' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} className={ABOUT_MIDDLE} {...iconMotion('mv-sweep', paused)}>
        <path fill='currentColor' stroke='none' className='fill-ring/15' d='M12 12L4.21 7.5A9 9 0 0 1 7.5 4.21Z' />
        <path fill='currentColor' stroke='none' className='fill-ring/35' d='M12 12L7.5 4.21A9 9 0 0 1 12 3Z' />
        <path {...MARK} d='M12 12V3' />
      </motion.g>
      <motion.g key={paused ? 'still-2' : 'moving-2'} {...iconMotion('mv-blip', paused)}>
        <path {...DOT} d={hex(16.6, 8.2, 1.4)} />
      </motion.g>
    </Glyph>
  )
}
