import { type Engraving, VINAYA_ENGRAVING } from '@vinaya/ui'
import { PART_ENGRAVINGS } from '@/app/(site)/_components/engravings'

/* The marks the opening's hexagon can carry, cut into it as every engraving of the site is. */

/** A solid shape the fire crosses along `d`. */
const solid = (d: string, shape: string, width: number, delay: number) => ({ d, width, delay, duration: 0.2, shape })
/** A nut at the end of an arm, solid: its slot is too fine to be cut. */
const nut = (d: string, shape: string, delay: number) => solid(d, shape, 5, delay)
const line = (d: string, width: number, delay: number, duration: number) => ({ d, width, delay, duration })

/** Vinaya Harness's icon (icons/harness.tsx) on a 24-unit square: main held at the centre by four arms, each with its
 * nut. Its lines are as wide as those of the site's other engraved icons (engravings.ts). The fire
 * runs round main first, and then out along the arms. */
const HARNESS_ENGRAVING: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M14.13 8.31L16.26 9.54V14.46L12 16.92L7.74 14.46V9.54L12 7.08Z', 1.6, 0, 0.6),
    line('M8.9 8.9L4.2 4.2', 1.6, 0.3, 0.25),
    line('M15.1 8.9L19.8 4.2', 1.6, 0.36, 0.25),
    line('M8.9 15.1L4.2 19.8', 1.6, 0.42, 0.25),
    line('M15.1 15.1L19.8 19.8', 1.6, 0.48, 0.25),
    nut('M4.6 4.6L0.5 0.5', 'M5.38 3.57L3.57 5.38L1.09 4.72L0.43 2.24L2.24 0.43L4.72 1.09Z', 0.52),
    nut('M19.4 4.6L23.5 0.5', 'M23.57 3.57L21.76 5.38L19.28 4.72L18.62 2.24L20.43 0.43L22.91 1.09Z', 0.58),
    nut('M4.6 19.4L0.5 23.5', 'M5.38 21.76L3.57 23.57L1.09 22.91L0.43 20.43L2.24 18.62L4.72 19.28Z', 0.64),
    nut('M19.4 19.4L23.5 23.5', 'M23.57 21.76L21.76 23.57L19.28 22.91L18.62 20.43L20.43 18.62L22.91 19.28Z', 0.7),
    nut('M10 12H14', 'M12 9.86L13.85 10.93V13.07L12 14.14L10.15 13.07V10.93Z', 0.35)
  ]
}

/** What the opening can carry: each mark's engraving, and how much of the hexagon's width its square takes. */
export const OPENING_MARKS = {
  harness: { engraving: HARNESS_ENGRAVING, share: 0.56 },
  brain: { engraving: PART_ENGRAVINGS.brain ?? VINAYA_ENGRAVING, share: 0.56 }
} satisfies Record<string, { engraving: Engraving; share: number }>

export type OpeningMark = keyof typeof OPENING_MARKS

/** The factory, one hexagon: its foot and its right side are the hexagon's own, its roof two saw teeth and a stack that
 * all rise as the hexagon's upper sides do, and what it makes is the solid hexagon in it, main in the harness. Its lines are
 * as wide as the harness's, and it stands on the same square. */
const FACTORY_ENGRAVING: Engraving = {
  size: 24,
  depth: 0.36,
  strokes: [
    line('M7.2 19.83L2.4 17.06V6.94L8.3 10.35V6.94L14.2 10.35V1.6L21.6 5.87V17.06L12 22.6Z', 1.6, 0, 0.8),
    solid('M9.2 16H14.8', 'M12.00 13.40L14.25 14.70L14.25 17.30L12.00 18.60L9.75 17.30L9.75 14.70Z', 6, 0.7)
  ]
}

/** What a tile can carry over its word: a page's own mark, or the factory's. */
export const CREST_MARKS = {
  ...OPENING_MARKS,
  factory: { engraving: FACTORY_ENGRAVING }
} satisfies Record<string, { engraving: Engraving }>

export type CrestMark = keyof typeof CREST_MARKS
