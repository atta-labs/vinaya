'use client'

import { motion, useReducedMotion, type Transition } from 'motion/react'
import { DOT, Glyph, type IconSize, LINE, MARK } from '@vinaya/ui'

const SIMPLE = 'M12 7L21 12L12 17L3 12Z'
const MEDIUM = 'M12 5L21 9.5L12 14L3 9.5Z'
const COMPLEX = 'M12 3L21 7.5L12 12L3 7.5Z'
const MIDDLE = ['M3 14.5L12 19L21 14.5', 'M3 12L12 16.5L21 12'] as const
const MIDDLE_STATES = [MIDDLE[0], MIDDLE[0], MIDDLE[0], MIDDLE[0], MIDDLE[1], MIDDLE[1], MIDDLE[0]]
const LOWER = 'M3 16.5L12 21L21 16.5'
const CENTER = 'M12 10.1L13.65 11.05L13.65 12.95L12 13.9L10.35 12.95L10.35 11.05Z'

const transition: Transition = {
  duration: 6,
  times: [0, 0.22, 1 / 3, 0.55, 2 / 3, 0.89, 1],
  ease: 'easeInOut',
  repeat: Number.POSITIVE_INFINITY
}

export function WaysOfWorkMorph({ size = 'card' }: { size?: IconSize }) {
  const reducedMotion = useReducedMotion()

  return (
    <Glyph size={size} viewBox='2.571 2.571 18.857 18.857'>
      {reducedMotion ? (
        <>
          <path {...LINE} d={SIMPLE} />
          <path {...DOT} d={CENTER} />
        </>
      ) : (
        <>
          <motion.path
            {...LINE}
            d={SIMPLE}
            animate={{ d: [SIMPLE, SIMPLE, MEDIUM, MEDIUM, COMPLEX, COMPLEX, SIMPLE] }}
            transition={transition}
          />
          <motion.path
            {...LINE}
            d={MIDDLE[0]}
            initial={{ opacity: 0 }}
            animate={{
              d: MIDDLE_STATES,
              opacity: [0, 0, 0, 0, 1, 1, 0]
            }}
            transition={transition}
          />
          <motion.path
            {...MARK}
            d={MIDDLE[0]}
            initial={{ opacity: 0, pathLength: 0 }}
            animate={{
              d: MIDDLE_STATES,
              opacity: [0, 0, 1, 1, 0, 0, 0],
              pathLength: [0, 0, 1, 1, 1, 1, 0]
            }}
            transition={transition}
          />
          <motion.path
            {...MARK}
            d={LOWER}
            initial={{ opacity: 0, pathLength: 0 }}
            animate={{ opacity: [0, 0, 0, 0, 1, 1, 0], pathLength: [0, 0, 0, 0, 1, 1, 0] }}
            transition={transition}
          />
          <motion.path {...DOT} d={CENTER} animate={{ opacity: [1, 1, 0, 0, 0, 0, 1] }} transition={transition} />
        </>
      )}
    </Glyph>
  )
}
