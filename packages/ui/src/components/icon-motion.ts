'use client'

import { useStillPreference } from '../lib/reduced-motion'
import type { TargetAndTransition, Transition } from 'motion/react'

import { useLive } from '../lib/near'
import type { GlyphAlign, GlyphWeight, IconSize } from './glyph'

/**
 * Every drawn icon's props. `size` is the one way to size it, from the family's scale (`ICON_SIZE` in `glyph.tsx`);
 * `className` is for layout and colour only, never a size.
 */
export type IconProps = {
  className?: string
  size?: IconSize
  weight?: GlyphWeight
  /** where a drawing narrower than its box sits in it; `start` lines a list's icons up on one edge */
  align?: GlyphAlign
  still?: boolean
}

/** Whether an icon rests: asked to, under reduced motion, or while the picture it is part of is off screen (`useLive`). */
export function useIconStill(still: boolean) {
  const live = useLive()
  return useStillPreference() || still || !live
}

const stepEnd = (progress: number) => (progress < 1 ? 0 : 1)

// The family's one easing: every move eases in slowly, gathers speed and stops short, never mirrored, so each
// icon moves with the same asymmetric character.
export const SIGNATURE = [0.75, 0, 0.12, 1] as const

/**
 * The family's easing on each of `steps` steps by itself. The browser runs an opacity loop on its own and lays a single
 * easing over the whole of it, which moves every hold and fade off its time and away from the scale beside it, that eases
 * step by step; a list is taken step by step by both.
 */
const eachStep = (steps: number) => Array.from({ length: steps }, () => SIGNATURE)

// Timings from the approved motion reference. Important origin utilities on the drawings
// override Motion’s SVG centering defaults without constant inline styles.
const moves = {
  'a-nut': {
    animate: { rotate: [0, 0, 180, 180] },
    transition: { duration: 3.6, times: [0, 0.08, 0.3, 1], ease: SIGNATURE }
  },
  'a-pulse': {
    animate: { scale: [1, 1, 1.4, 1, 1] },
    transition: { duration: 3.6, times: [0, 0.34, 0.44, 0.56, 1], ease: SIGNATURE }
  },
  'a-flag': {
    animate: { transform: ['skewY(0deg) scaleX(1)', 'skewY(-8deg) scaleX(0.86)', 'skewY(0deg) scaleX(1)'] },
    transition: { duration: 1.6, times: [0, 0.5, 1], ease: SIGNATURE }
  },
  'a-draw': {
    animate: { strokeDashoffset: [1, 1, 0, 0] },
    transition: { duration: 3, times: [0, 0.08, 0.4, 1], ease: SIGNATURE }
  },
  'a-blink': {
    animate: { opacity: [1, 1, 0.15, 1] },
    transition: { duration: 2.4, times: [0, 0.6, 0.75, 1], ease: SIGNATURE }
  },
  'a-fall': {
    animate: { rotate: [0, 0, -10.4, -10.4, 0] },
    transition: { duration: 3.2, times: [0, 0.15, 0.45, 0.9, 1], ease: SIGNATURE }
  },
  'a-opl': {
    animate: {
      d: [
        'M23 18L31 23L31 33L23 38Z',
        'M23 18L31 23L31 33L23 38Z',
        'M20 18L25 18L25 38L20 38Z',
        'M20 18L25 18L25 38L20 38Z',
        'M23 18L31 23L31 33L23 38Z',
        'M23 18L31 23L31 33L23 38Z'
      ]
    },
    transition: { duration: 3.2, times: [0, 0.3, 0.45, 0.8, 0.95, 1], ease: SIGNATURE }
  },
  'a-opr': {
    animate: {
      d: [
        'M31 23L39 28L39 28L31 33Z',
        'M31 23L39 28L39 28L31 33Z',
        'M31 18L36 18L36 38L31 38Z',
        'M31 18L36 18L36 38L31 38Z',
        'M31 23L39 28L39 28L31 33Z',
        'M31 23L39 28L39 28L31 33Z'
      ]
    },
    transition: { duration: 3.2, times: [0, 0.3, 0.45, 0.8, 0.95, 1], ease: SIGNATURE }
  },
  antL: {
    animate: { rotate: [0, 0, -12, 2, 0, -5, 3, 0] },
    transition: { duration: 5, times: [0, 0.04, 0.09, 0.15, 0.2, 0.45, 0.75, 1], ease: SIGNATURE }
  },
  antR: {
    animate: { rotate: [0, 0, 12, -2, 0, 4, -4, 0] },
    transition: { duration: 5, times: [0, 0.04, 0.09, 0.15, 0.2, 0.45, 0.75, 1], ease: SIGNATURE }
  },
  pupil: {
    animate: { x: [0, 0, -1.7, -1.7, 1.7, 1.7, 0, 0], y: [0, 0, 0.3, 0.3, 0.3, 0.3, 0, 0] },
    transition: { duration: 5, times: [0, 0.24, 0.32, 0.48, 0.56, 0.58, 0.64, 1], ease: SIGNATURE }
  },
  eyeR: {
    animate: { scaleY: [1, 1, 0.12, 0.12, 1, 1] },
    transition: { duration: 5, times: [0, 0.7, 0.74, 0.77, 0.82, 1], ease: SIGNATURE }
  },
  'mv-draw': {
    animate: { strokeDashoffset: [1, 1, 0, 0] },
    transition: { duration: 3, times: [0, 0.1, 0.45, 1], ease: SIGNATURE }
  },
  'mv-grow': {
    animate: { scaleY: [0.4, 0.4, 1, 1] },
    transition: { duration: 3, times: [0, 0.1, 0.45, 1], ease: SIGNATURE }
  },
  'mv-rise': {
    animate: { y: [7.1, 7.1, 0, 0] },
    transition: { duration: 3, times: [0, 0.1, 0.45, 1], ease: SIGNATURE }
  },
  'mv-seq': {
    animate: { opacity: [0, 0, 1, 1, 0] },
    transition: { duration: 3, times: [0, 0.08, 0.16, 0.88, 1], ease: eachStep(4) }
  },
  'mv-new': {
    animate: { opacity: [0, 0, 1, 1, 1, 0], scale: [0.3, 0.3, 1.3, 1, 1, 1] },
    transition: { duration: 3, times: [0, 0.08, 0.18, 0.26, 0.88, 1], ease: eachStep(5) }
  },
  'mv-orbit': {
    animate: { strokeDashoffset: [1, 0, 0, 0], opacity: [1, 1, 1, 0] },
    transition: { duration: 4.5, times: [0, 0.75, 0.92, 1], ease: SIGNATURE }
  },
  'mv-slide': {
    animate: { x: [-8, -8, 0, 0, -8] },
    transition: { duration: 3, times: [0, 0.15, 0.45, 0.85, 1], ease: SIGNATURE }
  },
  // Moves that never pause run at one even speed, so their loop has no seam: a dash travelling its whole path, and
  // a radar's sweep with the blip it lights as it passes.
  'mv-travel': { animate: { strokeDashoffset: [1, 0] }, transition: { duration: 3.2, times: [0, 1], ease: 'linear' } },
  'mv-sweep': { animate: { rotate: [0, 360] }, transition: { duration: 4, times: [0, 1], ease: 'linear' } },
  'mv-blip': {
    animate: { opacity: [0.2, 0.2, 1, 0.2, 0.2] },
    transition: { duration: 4, times: [0, 0.1, 0.15, 0.7, 1], ease: 'easeOut' }
  },
  // Two things taking turns in one place without moving: the first fades as the second appears.
  'mv-fade-out': {
    animate: { opacity: [1, 1, 0, 0, 1] },
    transition: { duration: 5, times: [0, 0.38, 0.5, 0.88, 1], ease: 'easeInOut' }
  },
  'mv-fade-in': {
    animate: { opacity: [0, 0, 1, 1, 0] },
    transition: { duration: 5, times: [0, 0.38, 0.5, 0.88, 1], ease: 'easeInOut' }
  },
  // A cursor's blink: on for one half, off for the other, with no fade. The holds are in the keyframes, not in a step
  // easing: the browser runs an opacity loop itself and lays an easing function over the whole loop, so a step hides it.
  'mv-blink': {
    animate: { opacity: [1, 1, 0, 0] },
    transition: { duration: 1.1, times: [0, 0.5, 0.5, 1], ease: 'linear' }
  },
  'mv-flame': {
    animate: { scaleY: [0.6, 1.15] },
    transition: { duration: 0.6, times: [0, 1], ease: SIGNATURE, repeatType: 'reverse' }
  },
  // Dev Process: the branch draws, its head lands, both hold, then branch and head leave together over the same
  // window; the branch is invisible while undrawn, so its round cap never leaves a dot behind.
  'mv-branch': {
    animate: { strokeDashoffset: [1, 1, 0, 0, 1, 1], opacity: [0, 0, 1, 1, 0, 0] },
    transition: { duration: 3.6, times: [0, 0.08, 0.38, 0.84, 0.96, 1], ease: SIGNATURE }
  },
  // Retrospecting: shut, the eye's middle line parts to the lids and the iris shows; it looks back and holds.
  'eye-opening': {
    animate: {
      d: [
        'M2 12L8 12H16L22 12L16 12H8Z',
        'M2 12L8 12H16L22 12L16 12H8Z',
        'M2 12L8 7H16L22 12L16 17H8Z',
        'M2 12L8 7H16L22 12L16 17H8Z',
        'M2 12L8 12H16L22 12L16 12H8Z',
        'M2 12L8 12H16L22 12L16 12H8Z'
      ]
    },
    transition: { duration: 5, times: [0, 0.1, 0.26, 0.86, 0.98, 1], ease: SIGNATURE }
  },
  'eye-lid-top': {
    animate: {
      d: [
        'M2 12L8 12H16L22 12',
        'M2 12L8 12H16L22 12',
        'M2 12L8 7H16L22 12',
        'M2 12L8 7H16L22 12',
        'M2 12L8 12H16L22 12',
        'M2 12L8 12H16L22 12'
      ]
    },
    transition: { duration: 5, times: [0, 0.1, 0.26, 0.86, 0.98, 1], ease: SIGNATURE }
  },
  'eye-lid-bottom': {
    animate: {
      d: [
        'M2 12L8 12H16L22 12',
        'M2 12L8 12H16L22 12',
        'M2 12L8 17H16L22 12',
        'M2 12L8 17H16L22 12',
        'M2 12L8 12H16L22 12',
        'M2 12L8 12H16L22 12'
      ]
    },
    transition: { duration: 5, times: [0, 0.1, 0.26, 0.86, 0.98, 1], ease: SIGNATURE }
  },
  'eye-look': {
    animate: { x: [0, 0, -2.6, -2.6] },
    transition: { duration: 5, times: [0, 0.3, 0.46, 1], ease: SIGNATURE }
  },
  // Findings: the bulb's neurons fire one after another, the network quiets, a check draws itself.
  'learn-fire': {
    animate: { opacity: [0, 1, 0, 0], scale: [0.4, 1.3, 1, 1] },
    transition: { duration: 4, times: [0, 0.06, 0.16, 1], ease: eachStep(3) }
  },
  'learn-net': {
    animate: { opacity: [1, 1, 0.28, 0.28, 1] },
    transition: { duration: 4, times: [0, 0.5, 0.6, 0.9, 1], ease: SIGNATURE }
  },
  'learn-check': {
    animate: { strokeDashoffset: [1, 1, 0, 0, 0], opacity: [0, 0, 1, 1, 0] },
    transition: { duration: 4, times: [0, 0.55, 0.7, 0.92, 1], ease: SIGNATURE }
  },
  // Proposals: a neuron of the Brain lights and its fold lights outward from it, then fades.
  'brain-fire': {
    animate: { opacity: [0, 1, 1, 1, 0, 0], scale: [0.3, 1.3, 1, 1, 1, 1] },
    transition: { duration: 3.6, times: [0, 0.06, 0.14, 0.38, 0.52, 1], ease: SIGNATURE }
  },
  'brain-trace': {
    animate: { strokeDashoffset: [1, 1, 0, 0, 0], opacity: [1, 1, 1, 0, 0] },
    transition: { duration: 3.6, times: [0, 0.05, 0.3, 0.5, 1], ease: SIGNATURE }
  },
  // Log SDK: the Log's terminal rises a little out of the toolbox, then goes back in and holds.
  'sdk-enter': {
    animate: { y: [-3.6, -3.6, 0, 0, -3.6] },
    transition: { duration: 3.6, times: [0, 0.12, 0.48, 0.84, 1], ease: SIGNATURE }
  },
  'mv-branch-head': {
    animate: { opacity: [0, 0, 1, 1, 0, 0], scale: [0.2, 0.2, 1, 1, 0.2, 0.2] },
    transition: { duration: 3.6, times: [0, 0.38, 0.48, 0.84, 0.96, 1], ease: SIGNATURE }
  },
  'mv-commit': {
    animate: { opacity: [0, 0, 1, 1, 0], scale: [0.2, 0.2, 1, 1, 1] },
    transition: { duration: 3, times: [0, 0.4, 0.55, 0.9, 1], ease: SIGNATURE }
  },
  'mv-plug': {
    animate: { y: [3, 3, 0, 0, 3] },
    transition: { duration: 3, times: [0, 0.15, 0.5, 0.85, 1], ease: SIGNATURE }
  },
  'mv-cable': {
    animate: { scaleY: [0.09, 0.09, 1, 1, 0.09] },
    transition: { duration: 3, times: [0, 0.15, 0.5, 0.85, 1], ease: SIGNATURE }
  },
  'mv-glow': {
    animate: { opacity: [0.35, 1, 0.35], scale: [0.85, 1.08, 0.85] },
    transition: { duration: 2.4, times: [0, 0.5, 1], ease: SIGNATURE }
  },
  // Executing: the gear eases into a turn, gathers speed, stops short two teeth on (120°: the drawing repeats every
  // 60°, so the loop is seamless), then rests before the next turn.
  'mv-gear': {
    animate: { rotate: [0, 0, 120, 120] },
    transition: { duration: 2.6, times: [0, 0.12, 0.7, 1], ease: SIGNATURE }
  },
  'mv-drop': {
    animate: { y: [-4, -4, 0, 0, -4], opacity: [0.25, 0.25, 1, 1, 0.25] },
    transition: { duration: 3.2, times: [0, 0.15, 0.4, 0.8, 1], ease: SIGNATURE }
  },
  'mv-swing': {
    animate: { rotate: [-6, 6, -6] },
    transition: { duration: 2.6, times: [0, 0.5, 1], ease: SIGNATURE }
  },
  'mv-bob': {
    animate: { y: [-1.2, 0.6] },
    transition: { duration: 1.8, times: [0, 1], ease: SIGNATURE, repeatType: 'reverse' }
  },
  'mv-step': { animate: { y: [0, 4, 8, 0] }, transition: { duration: 3.6, times: [0, 0.33, 0.66, 1], ease: stepEnd } },
  /* How it is built: two parts sit on a diagonal; the third locks into one corner, then the fourth into the opposite. */
  'parts-corner': {
    animate: { x: [3, 3, 0, 0, 0], y: [-5.2, -5.2, 0, 0, 0], opacity: [0, 0, 1, 1, 0] },
    transition: { duration: 4, times: [0, 0.1, 0.3, 0.85, 1], ease: SIGNATURE }
  },
  'parts-corner-last': {
    animate: { x: [-3, -3, 0, 0, 0], y: [5.2, 5.2, 0, 0, 0], opacity: [0, 0, 1, 1, 0] },
    transition: { duration: 4, times: [0, 0.35, 0.55, 0.85, 1], ease: SIGNATURE }
  },
  fsig: {
    animate: { opacity: [0, 1, 1, 0, 0] },
    transition: { duration: 10, times: [0, 0.02, 0.2, 0.22, 1], ease: SIGNATURE }
  },
  pl1: {
    animate: { rotate: [0, 0, -28, -28, 0, 0] },
    transition: { duration: 6, times: [0, 0.2, 0.38, 0.7, 0.88, 1], ease: SIGNATURE }
  },
  pl2: {
    animate: { rotate: [0, 0, 24, 24, 0, 0] },
    transition: { duration: 6, times: [0, 0.2, 0.38, 0.7, 0.88, 1], ease: SIGNATURE }
  },
  pl4: {
    animate: { rotate: [0, 0, 18, 18, 0, 0] },
    transition: { duration: 6, times: [0, 0.2, 0.38, 0.7, 0.88, 1], ease: SIGNATURE }
  },
  pl3: {
    animate: { opacity: [1, 1, 0, 0, 1, 1], scale: [1, 1, 0.6, 0.6, 1, 1] },
    transition: { duration: 6, times: [0, 0.2, 0.34, 0.74, 0.88, 1], ease: SIGNATURE }
  },
  pl5: {
    animate: { opacity: [0, 0, 1, 1, 0, 0], scale: [0.6, 0.6, 1, 1, 0.6, 0.6] },
    transition: { duration: 6, times: [0, 0.26, 0.4, 0.7, 0.84, 1], ease: SIGNATURE }
  }
} satisfies Record<string, { animate: TargetAndTransition; transition: Transition }>

export function iconMotion(name: keyof typeof moves, still: boolean, delay = 0, duration?: number) {
  const move = moves[name]
  return {
    initial: still
      ? (false as const)
      : Object.fromEntries(Object.entries(move.animate).map(([property, values]) => [property, values[0]])),
    animate: still ? undefined : move.animate,
    transition: {
      ...move.transition,
      duration: duration ?? move.transition.duration,
      delay,
      repeat: Number.POSITIVE_INFINITY
    }
  }
}

/**
 * Two or three things taking turns in one place, side to side: each holds, slides out to the left as it fades, and
 * the next arrives from the right; after the last, the first comes back the same way. `index` is the thing's turn,
 * `count` how many take turns, `distance` how far it slides, in the drawing's own units.
 */
export function swapMotion(index: number, count: number, still: boolean, distance = 5) {
  const hold = 2
  const change = 0.6
  const duration = count * (hold + change)
  const t = change / duration
  const start = index / count
  const end = (index + 1) / count
  const frames =
    index === 0
      ? { times: [0, end - t, end, 1 - t, 1], opacity: [1, 1, 0, 0, 1], x: [0, 0, -distance, distance, 0] }
      : index === count - 1
        ? { times: [0, start - t, start, 1 - t, 1], opacity: [0, 0, 1, 1, 0], x: [distance, distance, 0, 0, -distance] }
        : {
            times: [0, start - t, start, end - t, end, 1],
            opacity: [0, 0, 1, 1, 0, 0],
            x: [distance, distance, 0, 0, -distance, -distance]
          }
  return {
    initial: still ? (false as const) : { opacity: frames.opacity[0], x: frames.x[0] },
    animate: still ? undefined : { opacity: frames.opacity, x: frames.x },
    transition: { duration, times: frames.times, ease: 'easeInOut' as const, repeat: Number.POSITIVE_INFINITY }
  }
}
