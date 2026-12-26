// Carved: the one look of a mark or a name cut into the site's metal, in its two states, at rest (`ENGRAVING_CUT`) and lit
// (`ENGRAVING_LIT`). `EngravedMark`, in SVG, reads the first, and what cuts its marks on a canvas reads both: pointed at, a
// mark on the page burns again instead, and one on a canvas is lit. Plain numbers, and colours by the names of `ENGRAVING_FIRE`. Pairs are [dark scheme, light scheme].

/** A cut at rest. */
export const ENGRAVING_CUT = {
  /** How deep a mark is where it does not say itself, as a share of its size. */
  depth: 1 / 150,
  /** The shadow under the wall on the light's side: how soft it is, and how far it falls, in depths of the cut. */
  blur: 1.1,
  wallX: 1.5,
  wallY: 1.9,
  /** How dark the floor is, and the shadow over it. */
  floor: [0.6, 0.1],
  wall: [0.95, 0.5]
}

/** A cut that is pointed at, or focused from the keyboard. In a dark plate it is bare grey metal, and no fire is in it; in a
 * light one its floor glows as metal does that is still hot from the fire that cut it. Its walls keep their depth in both.
 * `far` is how far a thing lies from the light, in shares of the shadow at rest (`wallX`, `wallY`); `blur` is in depths of the
 * cut. */
export const ENGRAVING_LIT: EngravingLight = {
  /** How long it takes to come and to go, in seconds. Asked for less motion, a cut is lit or not, with nothing on the way. */
  fade: 0.3,
  /** How deep a cut looks at least while it is lit, as a share of its strokes' size: with light in it, a large mark cut no
   * deeper than at rest would look flat. */
  mark: 0.026,
  dark: {
    /** The floor: the plate's own colour, with this much of the ink's in it. */
    floor: 0.55,
    /** The shadow inside it, under the wall on the light's side only; it falls `small` far in a cut less than `shallow` deep,
     * in the units the cut is drawn in, whose fine strokes have less room for it. */
    wall: { far: 0.5, small: 0.4, shallow: 0.8, blur: 0.5, strength: 0.55 },
    /** The thin black edge right outside the cut, all round it: how wide it is where it is solid, and how soft beyond that,
     * in the same units. */
    edge: { solid: 0.35, soft: 0.35 }
  },
  light: {
    /** The floor, a coal. */
    floor: { color: 'ember', strength: 0.9 },
    /** The heat inside it, stronger where the light would reach it. */
    heat: [
      { color: 'flame', far: 1.1, blur: 2, strength: 0.68 },
      { color: 'bright', far: 2.2, blur: 2.2, strength: 0.18 }
    ],
    /** The shadow inside it, under the wall on the light's side only. */
    wall: { far: 0.65, blur: 0.5, strength: 0.55 },
    /** The lit lip, right under the cut: how wide in depths of it, and at least in pixels of the screen. */
    lip: { color: 'bright', depths: 0.35, pixels: 1, strength: 0.3 },
    /** What comes out onto the plate: its blur, in pixels of the screen. */
    spill: { color: 'flame', pixels: 2, strength: 0.12 }
  }
}

/** The size of a drawing's strokes that `ENGRAVING_LIT.mark` is a share of, as a share of its side. */
export const ENGRAVING_STROKES = 0.7

/** `floor` and `wall` as the style sheet's classes, whole, as Tailwind reads them. */
export const ENGRAVING_CLASSES = { floor: 'opacity-10 dark:opacity-60', wall: 'opacity-50 dark:opacity-95' }

/** The fire that cuts it, in every theme the theme's red: dark where it cools, gold where it is hottest. Mixed in oklab, as in
 * oklch the hue would swing through purple on its way to the dark ink. */
export const ENGRAVING_FIRE = {
  ember: 'color-mix(in oklab, var(--destructive) 60%, var(--warning-foreground))',
  flame: 'color-mix(in oklch, var(--destructive) 66%, var(--warning))',
  bright: 'var(--warning)'
}

interface Glow {
  /** By its name in `ENGRAVING_FIRE`. */
  color: keyof typeof ENGRAVING_FIRE
  strength: number
}

/** The shadow inside a lit cut. */
interface Wall {
  far: number
  blur: number
  strength: number
}

/** What `ENGRAVING_LIT` says of a lit cut. */
interface EngravingLight {
  fade: number
  mark: number
  /** In a dark plate. */
  dark: {
    floor: number
    wall: Wall & { small: number; shallow: number }
    edge: { solid: number; soft: number }
  }
  /** In a light plate. */
  light: {
    floor: Glow
    heat: (Glow & { far: number; blur: number })[]
    wall: Wall
    lip: Glow & { depths: number; pixels: number }
    spill: Glow & { pixels: number }
  }
}
