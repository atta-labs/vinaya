// The look of a mark cut into the site's metal. Two drawings read it: `EngravedMark`, in SVG, and what cuts its marks on a
// canvas. Pairs are [dark scheme, light scheme].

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

/** `floor` and `wall` as the style sheet's classes, whole, as Tailwind reads them. */
export const ENGRAVING_CLASSES = { floor: 'opacity-10 dark:opacity-60', wall: 'opacity-50 dark:opacity-95' }

/** The fire that cuts it, in every theme the theme's red: dark where it cools, gold where it is hottest. Mixed in oklab, as in
 * oklch the hue would swing through purple on its way to the dark ink. */
export const ENGRAVING_FIRE = {
  ember: 'color-mix(in oklab, var(--destructive) 60%, var(--warning-foreground))',
  flame: 'color-mix(in oklch, var(--destructive) 66%, var(--warning))',
  bright: 'var(--warning)'
}
