'use client'

import { motion } from 'motion/react'
import { siClaude, siOpenai } from 'simple-icons'
import { DOT, Glyph, FINE, LINE, MARK } from './glyph'
import { iconMotion, type IconProps, swapMotion, useIconStill } from './icon-motion'
import { CENTRED, hexPath as hex } from './vinaya-brain-icon'

// Product and subject drawings that more than one app shows: the Vinaya site's product icons and the Configuration
// screen of Vinaya Brain. The site's registry takes them from here, so each is drawn once.

/** Brand marks (24 x 24 paths) taking turns in one place, each fading out as the next fades in where it stands, so no
    mark is ever cut at the icon's edge; still, only the first shows. */
export function BrandSwap({ marks, at, size, paused }: { marks: string[]; at: number; size: number; paused: boolean }) {
  return marks.map((d, index) =>
    paused && index > 0 ? null : (
      <motion.g key={`${paused ? 'still' : 'moving'}-${d}`} {...swapMotion(index, marks.length, paused, 0)}>
        <path
          fill='currentColor'
          stroke='none'
          transform={`translate(${at} ${at}) scale(${(size / 24).toFixed(4)})`}
          d={d}
        />
      </motion.g>
    )
  )
}

export function VinayaHarnessIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='5.559 5.559 44.882 44.882'>
      <path {...LINE} d='M28 28L11 11' />
      <path {...LINE} d='M28 28L45 11' />
      <path {...LINE} d='M28 28L11 45' />
      <path {...LINE} d='M28 28L45 45' />
      {/* main, held at the centre as the hero holds it: a pointy-top hexagon, the brand's shape */}
      <path
        {...LINE}
        className='fill-background'
        d='M28.00 18.80 L35.97 23.40 L35.97 32.60 L28.00 37.20 L20.03 32.60 L20.03 23.40Z'
      />
      <motion.g
        key={paused ? 'still-1' : 'moving-1'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('a-nut', paused, 0.0)}
      >
        <path
          {...LINE}
          className='fill-background'
          d='M15.63 12.24 L12.24 15.63 L7.60 14.39 L6.36 9.75 L9.75 6.36 L14.39 7.60Z'
        />
        <path {...LINE} d='M9.13 12.86L12.86 9.13' />
      </motion.g>
      <motion.g
        key={paused ? 'still-2' : 'moving-2'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('a-nut', paused, 0.12)}
      >
        <path
          {...LINE}
          className='fill-background'
          d='M49.63 12.24 L46.24 15.63 L41.60 14.39 L40.36 9.75 L43.75 6.36 L48.39 7.60Z'
        />
        <path {...LINE} d='M43.13 9.13L46.86 12.86' />
      </motion.g>
      <motion.g
        key={paused ? 'still-3' : 'moving-3'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('a-nut', paused, 0.24)}
      >
        <path
          {...LINE}
          className='fill-background'
          d='M15.63 46.24 L12.24 49.63 L7.60 48.39 L6.36 43.75 L9.75 40.36 L14.39 41.60Z'
        />
        <path {...LINE} d='M12.86 46.86L9.13 43.13' />
      </motion.g>
      <motion.g
        key={paused ? 'still-4' : 'moving-4'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('a-nut', paused, 0.36)}
      >
        <path
          {...LINE}
          className='fill-background'
          d='M49.63 46.24 L46.24 49.63 L41.60 48.39 L40.36 43.75 L43.75 40.36 L48.39 41.60Z'
        />
        <path {...LINE} d='M46.86 43.13L43.13 46.86' />
      </motion.g>
      <motion.g
        key={paused ? 'still-5' : 'moving-5'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('a-pulse', paused)}
      >
        <path {...DOT} d='M28.00 24.00 L31.46 26.00 L31.46 30.00 L28.00 32.00 L24.54 30.00 L24.54 26.00Z' />
      </motion.g>
    </Glyph>
  )
}

export function CliIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.071 3.571 19.857 16.857'>
      <path {...LINE} d='M2.5 4H21.5V20H2.5ZM2.5 8.4H21.5' />
      <path {...DOT} d='M5.60 5.05 L6.59 5.62 L6.59 6.77 L5.60 7.35 L4.60 6.77 L4.60 5.62Z' />
      <path {...LINE} d='M8.90 5.05 L9.89 5.62 L9.89 6.77 L8.90 7.35 L7.90 6.77 L7.90 5.62Z' />
      <path {...LINE} d='M12.20 5.05 L13.19 5.62 L13.19 6.77 L12.20 7.35 L11.20 6.77 L11.20 5.62Z' />
      <path {...LINE} d='M6.5 11.8L9.6 14.4L6.5 17' />
      <motion.g key={paused ? 'still-24' : 'moving-24'} {...iconMotion('mv-blink', paused)}>
        <path {...LINE} d='M12 17H17' />
      </motion.g>
    </Glyph>
  )
}

/* The Log: a terminal window with LOGS in its top bar and the lines of the log; the newest line writes itself in. */
const LOGS_WORD =
  'M7.6 4V6H9.2M10.8 3.92L11.74 4.46V5.54L10.8 6.08L9.86 5.54V4.46ZM14 4H12.4V6H14V5H13.2M16.4 4H14.8V5H16.4V6H14.8'

export function LogIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.056 2.056 19.888 19.888'>
      <path {...LINE} d='M2.5 2.5H21.5V21.5H2.5ZM2.5 7.5H21.5M5.5 11.5H17.5M5.5 14.75H14.5' />
      {/* the word, a little lighter than the outline so its letters stay open */}
      <path {...FINE} d={LOGS_WORD} />
      <g>
        <motion.path
          key={paused ? 'still-1' : 'moving-1'}
          {...MARK}
          pathLength='1'
          d='M5.5 18H16'
          {...iconMotion('mv-draw', paused)}
          strokeDasharray={paused ? undefined : 1}
        />
      </g>
    </Glyph>
  )
}

export function RunBrainIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.071 3.071 19.857 18.357'>
      <path {...LINE} d='M2.5 3.5H21.5V17H2.5ZM9 21H15M12 17V21' />
      <path {...LINE} d='M5 7.8H19M5 12.8H19' />
      <motion.g key={paused ? 'still-4' : 'moving-4'} {...iconMotion('mv-seq', paused, 0)}>
        <path
          {...LINE}
          className='fill-background'
          d='M6.50 6.45 L7.66 7.12 L7.66 8.47 L6.50 9.15 L5.33 8.47 L5.33 7.12Z'
        />
      </motion.g>
      <motion.g key={paused ? 'still-5' : 'moving-5'} {...iconMotion('mv-seq', paused, 0.5)}>
        <path
          {...LINE}
          className='fill-background'
          d='M11.00 6.45 L12.16 7.12 L12.16 8.47 L11.00 9.15 L9.83 8.47 L9.83 7.12Z'
        />
      </motion.g>
      <motion.g key={paused ? 'still-6' : 'moving-6'} {...iconMotion('mv-seq', paused, 1.0)}>
        <path
          {...LINE}
          className='fill-background'
          d='M15.50 6.45 L16.66 7.12 L16.66 8.47 L15.50 9.15 L14.33 8.47 L14.33 7.12Z'
        />
      </motion.g>
      <motion.g key={paused ? 'still-7' : 'moving-7'} {...iconMotion('mv-seq', paused, 0.25)}>
        <path
          {...LINE}
          className='fill-background'
          d='M6.50 11.45 L7.66 12.12 L7.66 13.47 L6.50 14.15 L5.33 13.47 L5.33 12.12Z'
        />
      </motion.g>
      <motion.g key={paused ? 'still-8' : 'moving-8'} {...iconMotion('mv-seq', paused, 0.75)}>
        <path
          {...LINE}
          className='fill-background'
          d='M11.00 11.45 L12.16 12.12 L12.16 13.47 L11.00 14.15 L9.83 13.47 L9.83 12.12Z'
        />
      </motion.g>
      <motion.g
        key={paused ? 'still-9' : 'moving-9'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('mv-new', paused, 1.25)}
      >
        <path {...DOT} d='M15.50 11.45 L16.66 12.12 L16.66 13.47 L15.50 14.15 L14.33 13.47 L14.33 12.12Z' />
      </motion.g>
    </Glyph>
  )
}

export function ConfigurationIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 3.972 18.857 15.280'>
      <path {...LINE} d='M3 7H21M3 17H21' />
      <path
        {...LINE}
        className='fill-background'
        d='M10.25 5.70 L10.25 8.30 L8.00 9.60 L5.74 8.30 L5.74 5.70 L8.00 4.40Z'
      />
      <path {...LINE} d='M8.00 8.43L8.00 5.57' />
      <motion.g key={paused ? 'still-11' : 'moving-11'} {...iconMotion('mv-slide', paused)}>
        <path {...DOT} d='M17.30 14.74 L18.60 17.00 L17.30 19.25 L14.70 19.25 L13.40 17.00 L14.70 14.74Z' />
      </motion.g>
    </Glyph>
  )
}

export function ClaudeOrCodexIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='0 0 24 24'>
      {/* Claude slides out and Codex slides in, then back: the two marks and nothing else. */}
      <BrandSwap marks={[siClaude.path, siOpenai.path]} at={2} size={20} paused={paused} />
    </Glyph>
  )
}

export function MachineIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.161 5.811 19.678 13.378'>
      {/* Local or remote, in one place: the computer, with the work on its screen, gives way to a server with a cloud
          centred behind it, the cloud and the server sharing one centre, the work now on the server's light; then the computer again. Still, the computer. */}
      <motion.g key={paused ? 'still-1' : 'moving-1'} {...iconMotion('mv-fade-out', paused)}>
        <path {...LINE} d='M5 6.25H19V15.75H5ZM2.6 18.75H21.4' />
        <path {...DOT} d={hex(12, 11, 2)} />
      </motion.g>
      {paused ? null : (
        <motion.g key='moving-2' {...iconMotion('mv-fade-in', paused)}>
          <path
            {...LINE}
            d='M4 17.7L2.6 15.5L3.6 13.1L6 12.5L7.2 9.3L10 7.5L13 7.3L15.8 8.7L17 11.1L19.6 11.5L21.4 13.7L21 16.3L19.6 17.7Z'
          />
          <path {...LINE} className='fill-background' d='M8 8.5H16V12.1H8ZM8 12.9H16V16.5H8Z' />
          <path {...LINE} d='M9.6 10.3H11.6M9.6 14.7H11.6' />
          <path {...DOT} d={hex(14, 10.3, 1)} />
        </motion.g>
      )}
    </Glyph>
  )
}

export function ReviewedIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 6.071 19.357 12.357'>
      <path {...LINE} d='M3 13L7.5 17.5L16 7' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M11.5 16L13 17.5L21.5 6.5'
        {...iconMotion('mv-draw', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
    </Glyph>
  )
}

/** The factory as one hexagon, as it is carved into its tile (hero-tiles/tiles-marks.ts). */
export function FactoryModeIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.971 1.171 20.057 21.857'>
      <path {...LINE} d='M12 22.6L2.4 17.06V6.94L8.3 10.35V6.94L14.2 10.35V1.6L21.6 5.87V17.06Z' />
      <motion.g
        key={paused ? 'still-1' : 'moving-1'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('a-pulse', paused)}
      >
        <path {...DOT} d={hex(12, 16, 2.6)} />
      </motion.g>
    </Glyph>
  )
}

/** Who decides: a person, or Vinaya, side by side. */
export function WhoDecidesIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='0.4 2 23.2 20'>
      <path {...LINE} d={hex(5.8, 7.4, 3.1)} />
      <path {...LINE} d='M0.9 20V16.6L3.4 13.6H8.2L10.7 16.6V20Z' />
      <path {...LINE} d={hex(18, 12, 5.6)} />
      <motion.g key={paused ? 'still-1' : 'moving-1'} className={CENTRED} {...iconMotion('a-pulse', paused)}>
        <path {...MARK} d='M15.6 9.8L18 15L20.4 9.8' />
      </motion.g>
    </Glyph>
  )
}

export function OwnChecksIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='3.571 5.571 17.857 14.857'>
      <path {...LINE} d='M4 6H14M4 12H14M4 18H10' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} className={CENTRED} {...iconMotion('mv-new', paused)}>
        <path {...MARK} d='M18 14V20M15 17H21' />
      </motion.g>
    </Glyph>
  )
}

export function EventsIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.3 2.9 19.4 18.2'>
      {/* Two ends of an open connection: events stream one way without a pause, the other line answers. */}
      <path {...LINE} d={hex(5.5, 6.5, 3.2)} />
      <path {...LINE} d={hex(18.5, 17.5, 3.2)} />
      <path {...LINE} d='M15.7 17.5H8.5A3 3 0 0 1 5.5 14.5V9.7' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M8.3 6.5H15.5A3 3 0 0 1 18.5 9.5V14.3'
        {...iconMotion('mv-travel', paused)}
        strokeDasharray={paused ? undefined : '0.13 0.12'}
      />
    </Glyph>
  )
}

export function DeliveryIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 2.571 18.857 18.857'>
      <path {...LINE} d='M21 3L14.5 21L10.5 13.5L3 9.5Z' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M10.5 13.5L21 3'
        {...iconMotion('mv-draw', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
    </Glyph>
  )
}
