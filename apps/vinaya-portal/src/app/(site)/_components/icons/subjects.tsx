'use client'

import { motion } from 'motion/react'
import { useId } from 'react'
import { BULB, BULB_BOX } from './brain'
import { DOT, Glyph, iconMotion, type IconProps, LINE, MARK, useIconStill } from '@vinaya/ui'

export function IntegrationIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='4.972 2.064 14.057 19.965'>
      <motion.g key={paused ? 'still-1' : 'moving-1'} {...iconMotion('mv-plug', paused)}>
        <path {...LINE} d='M18.60 12.60 L15.30 18.31 L8.70 18.31 L5.40 12.60 L8.70 6.88 L15.30 6.88Z' />
        <path {...MARK} d='M9.5 2.6V6.9M14.5 2.6V6.9' />
      </motion.g>
      <motion.g
        key={paused ? 'still-2' : 'moving-2'}
        className='origin-[12px_21.6px]! [transform-box:view-box]!'
        {...iconMotion('mv-cable', paused)}
      >
        <path {...LINE} d='M12 18.3V21.6' />
      </motion.g>
    </Glyph>
  )
}

export function ThinkingIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox={BULB_BOX}>
      {/* The pointed bulb Findings uses, with a thought inside: one orange hexagon glowing. */}
      <path {...LINE} d={BULB} />
      <motion.g
        key={paused ? 'still-3' : 'moving-3'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('mv-glow', paused)}
      >
        <path {...MARK} d='M12.00 6.30 L14.25 7.60 L14.25 10.20 L12.00 11.50 L9.75 10.20 L9.75 7.60Z' />
      </motion.g>
    </Glyph>
  )
}

export function ExecutingIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.917 1.917 20.166 20.166'>
      {/* A gear whose six teeth are hexagons set into its rim, turning slowly round its hub, the orange hexagon set in it like a nut on an axle: work running. */}
      <motion.g
        key={paused ? 'still-4' : 'moving-4'}
        className='origin-[12px_12px]! [transform-box:view-box]!'
        {...iconMotion('mv-gear', paused)}
      >
        <path
          {...LINE}
          d='M9.92 5.95 L9.92 3.55 L12.00 2.35 L14.08 3.55 L14.08 5.95 A6.4 6.4 0 0 1 16.20 7.17 L18.28 5.97 L20.36 7.17 L20.36 9.57 L18.28 10.77 A6.4 6.4 0 0 1 18.28 13.23 L20.36 14.43 L20.36 16.83 L18.28 18.03 L16.20 16.83 A6.4 6.4 0 0 1 14.08 18.05 L14.08 20.45 L12.00 21.65 L9.92 20.45 L9.92 18.05 A6.4 6.4 0 0 1 7.80 16.83 L5.72 18.03 L3.64 16.83 L3.64 14.43 L5.72 13.23 A6.4 6.4 0 0 1 5.72 10.77 L3.64 9.57 L3.64 7.17 L5.72 5.97 L7.80 7.17 A6.4 6.4 0 0 1 9.92 5.95Z'
        />
      </motion.g>
      <path {...MARK} d='M12.00 9.00 L14.59 10.50 L14.59 13.50 L12.00 15.00 L9.40 13.50 L9.40 10.50Z' />
    </Glyph>
  )
}

/* Retrospecting: an eye that looks back. Its six-cornered outline is always drawn; shut, a line runs across its
   middle, then parts, one half rising to the top lid and one falling to the bottom, and the iris shows between them; it
   looks back over the run and holds there. Still (small, or reduced motion), it is open and looking back. */
const EYE = 'M2 12L8 7H16L22 12L16 17H8Z'
const IRIS = 'M12 9.1L14.51 10.55V13.45L12 14.9L9.49 13.45V10.55Z'
const PUPIL = 'M12 10.75L13.08 11.38V12.62L12 13.25L10.92 12.62V11.38Z'

export function RetrospectingIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  const clip = `eye-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const iris = (
    <>
      <path {...LINE} className='fill-background' d={IRIS} />
      <path {...DOT} d={PUPIL} />
    </>
  )
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.533 6.533 20.935 10.935'>
      {paused ? (
        <g transform='translate(-2.6 0)'>{iris}</g>
      ) : (
        <>
          <clipPath id={clip}>
            <motion.path key='moving-opening' d={EYE} {...iconMotion('eye-opening', paused)} />
          </clipPath>
          <g clipPath={`url(#${clip})`}>
            <motion.g key='moving-iris' {...iconMotion('eye-look', paused)}>
              {iris}
            </motion.g>
          </g>
          <motion.path key='moving-lid-top' {...LINE} d='M2 12L8 7H16L22 12' {...iconMotion('eye-lid-top', paused)} />
          <motion.path
            key='moving-lid-bottom'
            {...LINE}
            d='M2 12L8 17H16L22 12'
            {...iconMotion('eye-lid-bottom', paused)}
          />
        </>
      )}
      <path {...LINE} d={EYE} />
    </Glyph>
  )
}

export function GatesIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 3.571 18.857 17.964'>
      <path {...LINE} d='M3 21V6H6V4H10V6H14V4H18V6H21V21' />
      <path {...LINE} d='M8 21V13.5L12 9.5L16 13.5V21' />
      <motion.g key={paused ? 'still-6' : 'moving-6'} {...iconMotion('mv-drop', paused)}>
        <path {...MARK} d='M10.2 12.2V21M12 10.6V21M13.8 12.2V21' />
      </motion.g>
    </Glyph>
  )
}

export function UsingItIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='4.572 2.371 14.856 19.058'>
      <motion.g
        key={paused ? 'still-7' : 'moving-7'}
        className='origin-[12px_2.8px]! [transform-box:view-box]!'
        {...iconMotion('mv-swing', paused)}
      >
        <path {...LINE} d='M5 6.5H19V21H5ZM10 6.5L12 2.8L14 6.5' />
        <path {...MARK} d='M12.00 9.00 L14.59 10.50 L14.59 13.50 L12.00 15.00 L9.40 13.50 L9.40 10.50Z' />
        <path {...LINE} d='M8.5 17.5H15.5' />
      </motion.g>
    </Glyph>
  )
}

export function GuidesIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.071 4.072 19.857 17.356'>
      <path
        {...LINE}
        d='M2.5 5C5.8 4 9 4.5 12 6.5C15 4.5 18.2 4 21.5 5V19.5C18.2 18.5 15 19 12 21C9 19 5.8 18.5 2.5 19.5ZM12 6.5V21'
      />
      <path {...MARK} d='M16.5 5V10.5' />
      <motion.g key={paused ? 'still-8' : 'moving-8'} {...iconMotion('mv-bob', paused)}>
        <path {...DOT} d='M16.50 10.40 L18.05 11.30 L18.05 13.10 L16.50 14.00 L14.94 13.10 L14.94 11.30Z' />
      </motion.g>
    </Glyph>
  )
}

export function ReferenceIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='4.072 2.571 15.856 18.857'>
      <path {...LINE} d='M4.5 3H19.5V21H4.5Z' />
      <motion.g key={paused ? 'still-9' : 'moving-9'} {...iconMotion('mv-step', paused)}>
        <path {...DOT} d='M8.20 6.70 L9.32 7.35 L9.32 8.65 L8.20 9.30 L7.07 8.65 L7.07 7.35Z' />
      </motion.g>
      <path {...LINE} d='M8.20 10.70 L9.32 11.35 L9.32 12.65 L8.20 13.30 L7.07 12.65 L7.07 11.35Z' />
      <path {...LINE} d='M8.20 14.70 L9.32 15.35 L9.32 16.65 L8.20 17.30 L7.07 16.65 L7.07 15.35Z' />
      <path {...LINE} d='M11 8H16.5M11 12H16.5M11 16H14.5' />
    </Glyph>
  )
}

export function PartsIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.393 1.393 27.195 22.214'>
      {/* Four parts: two sit on a diagonal, the third locks into one corner, the fourth, in the accent, into the
          opposite corner. Still, all four in place. */}
      <path {...LINE} d='M12.39 2.00 L17.59 5.00 L17.59 11.00 L12.39 14.00 L7.20 11.00 L7.20 5.00Z' />
      <path {...LINE} d='M17.59 11.00 L22.78 14.00 L22.78 20.00 L17.59 23.00 L12.39 20.00 L12.39 14.00Z' />
      <motion.g key={paused ? 'still-10' : 'moving-10'} {...iconMotion('parts-corner', paused)}>
        <path {...LINE} d='M22.78 2.00 L27.98 5.00 L27.98 11.00 L22.78 14.00 L17.59 11.00 L17.59 5.00Z' />
      </motion.g>
      <motion.g key={paused ? 'still-11' : 'moving-11'} {...iconMotion('parts-corner-last', paused)}>
        <path {...MARK} d='M7.20 11.00 L12.39 14.00 L12.39 20.00 L7.20 23.00 L2.00 20.00 L2.00 14.00Z' />
      </motion.g>
    </Glyph>
  )
}

export function LifeCycleIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.4 1.1 19.2 20.7'>
      {/* The three stages on one ring, each arrow leading to the next and the last back to the first; the work, in
          the accent, runs round them. Still, it rests on the first stage. */}
      <path {...LINE} d='M12.00 1.60 L14.08 2.80 L14.08 5.20 L12.00 6.40 L9.92 5.20 L9.92 2.80Z' />
      <path {...LINE} d='M18.93 13.60 L21.01 14.80 L21.01 17.20 L18.93 18.40 L16.85 17.20 L16.85 14.80Z' />
      <path {...LINE} d='M5.07 13.60 L7.15 14.80 L7.15 17.20 L5.07 18.40 L2.99 17.20 L2.99 14.80Z' />
      <path
        {...LINE}
        d='M15.25 4.69A8 8 0 0 1 19.96 12.84M16.70 18.47A8 8 0 0 1 7.30 18.47M4.04 12.84A8 8 0 0 1 8.75 4.69'
      />
      <path
        {...LINE}
        d='M19.22 11.19L19.96 12.84L21.01 11.38M9.09 18.66L7.30 18.47L8.03 20.12M7.69 6.15L8.75 4.69L6.96 4.50'
      />
      <motion.g
        key={paused ? 'still-lc' : 'moving-lc'}
        className='origin-[12px_12px]! [transform-box:view-box]!'
        {...iconMotion('mv-sweep', paused)}
      >
        <path {...DOT} d='M12.00 2.75 L13.08 3.38 L13.08 4.62 L12.00 5.25 L10.92 4.62 L10.92 3.38Z' />
      </motion.g>
    </Glyph>
  )
}
