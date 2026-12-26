import type { Engraving, EngravingStroke } from '@vinaya/ui'
import type { PartKey } from './hero-canvas/part-words'

/* The parts' and the Brain pages' own icons as engravings, to be cut small into the metal of each one's main panel: the icon's drawing with its
   finest lines left out, since a groove narrower than a few pixels no longer reads as one. The fire cuts the outline
   first, then what it holds. Closed lines start mid-edge, so their ends meet flat. */

const line = (d: string, width: number, delay: number, duration = 0.3): EngravingStroke => ({
  d,
  width,
  delay,
  duration
})

/** A record: its bar, and three written lines. */
const LOG: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M12 2.2H21.8V21.8H2.2V2.2Z', 1.7, 0, 0.7),
    line('M2.2 7.6H21.8', 1.7, 0.4),
    line('M6 11.7H18', 1.5, 0.6),
    line('M6 15H14.5', 1.5, 0.7),
    line('M6 18.3H16.5', 1.5, 0.8)
  ]
}

/** Two hemispheres, two folds a side. */
const BRAIN: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M10.7 12V22.6L2 17.6V6.4L10.7 1.4Z', 1.6, 0, 0.7),
    line('M13.3 12V1.4L22 6.4V17.6L13.3 22.6Z', 1.6, 0.15, 0.7),
    line('M2 8.2H5.6L7.1 10.8H10.7', 1.4, 0.6),
    line('M2 14H5.6L7.1 16.6H10.7', 1.4, 0.7),
    line('M22 8.2H18.4L16.9 10.8H13.3', 1.4, 0.65),
    line('M22 14H18.4L16.9 16.6H13.3', 1.4, 0.75)
  ]
}

/** A point `r` from the middle of a 100-unit drawing, on corner `i` of an upright hexagon. */
function corner(r: number, i: number): [number, number] {
  const a = ((-90 + 60 * i) * Math.PI) / 180
  return [50 + r * Math.cos(a), 50 + r * Math.sin(a)]
}
const between = (p: [number, number], q: [number, number], t: number) =>
  `${(p[0] + (q[0] - p[0]) * t).toFixed(2)} ${(p[1] + (q[1] - p[1]) * t).toFixed(2)}`
/** An upright hexagon, from the middle of its first side round to it again. */
const hexagon = (r: number) =>
  `M${between(corner(r, 0), corner(r, 1), 0.5)}L${[1, 2, 3, 4, 5, 6].map((i) => between(corner(r, i), corner(r, i), 0)).join('L')}Z`

/** The reactor: its housing, the six coils lit one by one round it, the core. */
const ENGINE: Engraving = {
  size: 100,
  depth: 1.5,
  strokes: [
    line(hexagon(45), 6, 0, 0.7),
    ...[0, 1, 2, 3, 4, 5].map((k) => {
      const [p, q, P, Q] = [corner(21, k), corner(21, k + 1), corner(34, k), corner(34, k + 1)]
      return {
        ...line(`M${between(P, p, 0.5)}L${between(Q, q, 0.5)}`, 13, 0.4 + k * 0.07, 0.2),
        shape: `M${between(p, q, 0.13)}L${between(P, Q, 0.1)}L${between(P, Q, 0.9)}L${between(p, q, 0.87)}Z`
      }
    }),
    { ...line('M38 50H62', 24, 0.85, 0.2), shape: hexagon(10) }
  ]
}

/** The Log going down into a package of your own, plugged in. */
const SDK: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M12 11.6H22V20.8L20.4 22.4H3.6L2 20.8V11.6Z', 1.7, 0, 0.7),
    line('M4.8 11.6V2H19.2V11.6', 1.6, 0.35, 0.4),
    line('M4.8 6.6H19.2', 1.5, 0.6),
    {
      ...line('M5 17H19', 5, 0.75),
      shape: 'M16.6 17.9H18.7L17.7 19.6H14.8L13.9 18H5.4V16H13.9L14.8 14.4H17.7L18.7 16.1H16.6Z'
    }
  ]
}

export const PART_ENGRAVINGS: Partial<Record<PartKey, Engraving>> = { log: LOG, brain: BRAIN, engine: ENGINE, sdk: SDK }

/** The radar: two rings, the sweep, and what it found. */
export const MISSION_CONTROL_ENGRAVING: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M12 2.2A9.8 9.8 0 0 1 12 21.8A9.8 9.8 0 0 1 12 2.2Z', 1.7, 0, 0.7),
    line('M12 8.7A3.3 3.3 0 0 1 12 15.3A3.3 3.3 0 0 1 12 8.7Z', 1.4, 0.35, 0.5),
    { ...line('M4 9L12 3', 14, 0.7), shape: 'M12 12L5.07 5.07A9.8 9.8 0 0 1 12 2.2Z' },
    { ...line('M15.2 8.4H19', 5, 0.95, 0.15), shape: 'M17.3 6.6L18.77 7.45V9.15L17.3 10L15.83 9.15V7.45Z' }
  ]
}

/** Four measures on one line, the last the highest. */
export const STATISTICS_ENGRAVING: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M2 21.6H22', 1.8, 0, 0.5),
    line('M5.2 21.6V14.6', 2.2, 0.35),
    line('M10 21.6V9.8', 2.2, 0.45),
    line('M14.8 21.6V12.4', 2.2, 0.55),
    line('M19.4 21.6V7.6', 2.2, 0.65),
    { ...line('M16.6 4.6H22.2', 7, 0.9, 0.2), shape: 'M19.4 1.4L22.17 3V6.2L19.4 7.8L16.63 6.2V3Z' }
  ]
}

/** The bulb, and the check it led to. */
export const FINDINGS_ENGRAVING: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M12 1.65L18.6 5.4V12.9L15.3 15.4V18.6H8.7V15.4L5.4 12.9V5.4Z', 1.7, 0, 0.8),
    line('M9 22.2H15', 1.7, 0.6, 0.2),
    line('M8.6 9.4L11 11.8L15.4 7.2', 1.7, 0.75)
  ]
}

/** The harness, its four arms holding the Brain. */
export const PROPOSALS_ENGRAVING: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M11.17 12V18.45L6.32 15.66V8.34L11.17 5.55Z', 1.5, 0, 0.6),
    line('M12.83 12V5.55L17.68 8.34V15.66L12.83 18.45Z', 1.5, 0.1, 0.6),
    line('M8.13 8.13L5.29 5.29', 1.5, 0.5, 0.2),
    line('M15.87 8.13L18.71 5.29', 1.5, 0.56, 0.2),
    line('M8.13 15.87L5.29 18.71', 1.5, 0.62, 0.2),
    line('M15.87 15.87L18.71 18.71', 1.5, 0.68, 0.2),
    {
      ...line('M0.39 3.23L6.06 3.23', 6, 0.65, 0.2),
      shape: 'M4.23 1.15L4.98 1.47L5.62 3.87L3.87 5.62L1.47 4.98L0.83 2.58L2.58 0.83Z'
    },
    {
      ...line('M17.94 3.23L23.61 3.23', 6, 0.71, 0.2),
      shape: 'M21.26 1.15L22.52 1.47L23.16 3.87L21.41 5.62L19.02 4.98L18.38 2.58L20.13 0.83Z'
    },
    {
      ...line('M0.39 20.77L6.06 20.77', 6, 0.77, 0.2),
      shape: 'M4.23 18.7L4.98 19.02L5.62 21.41L3.87 23.16L1.47 22.52L0.83 20.13L2.58 18.38Z'
    },
    {
      ...line('M17.94 20.77L23.61 20.77', 6, 0.83, 0.2),
      shape: 'M21.26 18.7L22.52 19.02L23.16 21.41L21.41 23.16L19.02 22.52L18.38 20.13L20.13 18.38Z'
    }
  ]
}
