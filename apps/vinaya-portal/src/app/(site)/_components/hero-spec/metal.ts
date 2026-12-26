/* What the heroes' hexagons are made of, in one place: the metal, the groove in it, the fire in the groove. Two drawings
   read it: the landing's machine, worked out per pixel on the graphics card (hero-canvas/factory-hexagon.js and
   factory-scene.js), and the tiles, drawn on a flat canvas (hero-tiles/tiles-scene.js). What only one of them has stays
   with it. Colours are the theme's variables, by name; the grain is the page's own material (@vinaya/ui `materialSheet`).

   Lengths are pixels of the landing's machine, `MACHINE` wide, where not said otherwise. Pairs are [dark scheme, light
   scheme]. */

type Pair = [dark: number, light: number]

/** The landing's machine: its outline, how deep it is, and the display in its face. */
export const MACHINE = { w: 353, h: 408, deep: 92, screen: { w: 298, h: 344 } }
/** how round a hexagon's corners are, for its width */
export const CORNER = 0.0312

/** The theme's variables the metal and the fire are made of. The light on the metal, and the pale of the fire, are the ink
 * on a dark page and the card on a light one. */
export const COLORS = {
  page: '--background',
  ink: '--foreground',
  card: '--card',
  metal: '--muted',
  fire: '--ring'
} as const

/** which way the light comes from, across the face: from the top left */
export const LIGHT_FROM: [number, number] = [-0.5524, -0.8336]

export const METAL = {
  /* the tone: on a dark page `COLORS.metal`; on a light one, the landing's machine is the page with this much ink */
  lightInk: 0.15,
  /* and the tiles are what every container of the site is made of there: its colour, its material, and its light, this one, as
     `texture-titanium-toned` has it (packages/ui, globals.css): a little ink towards the far side, from `from` of its
     reach on. Shares of the hexagon's box, from its middle. Their broken edge is shaded, as such a face has no room for
     light: some all round, and more away from it */
  plate: { x: -0.25, y: -0.4, rx: 1.2, ry: 0.9, from: 0.35, ink: 0.05, edge: { round: 0.12, away: 0.16 } },
  /* the one soft light: where it is and how far it reaches, in the hexagon's widths and heights, and how strong */
  light: { x: -0.22, y: -0.44, rx: 1.1, ry: 0.8, end: 0.7, strength: [0.13, 0.45] as Pair },
  /* shade is the page's own dark, deepened, on a dark page; the ink, laid on lightly, on a light one */
  shadeDepth: 0.35,
  shadeStrength: [1, 0.42] as Pair,
  /* the grain is as strong as on the rest of a light page; on a dark one it is a little softer, as the machine's is by being
     drawn in depth: how far between two pixels a flat drawing lays it for that */
  softened: [0.3, 0] as Pair,
  /* the broken edge: its width, and the light on it by which way a side faces: some all round, more towards the light, a little
     on the side nearest; and a thin line inside it, faint all round and brighter towards the light */
  edge: { width: 2.6, round: 0.16, towards: 0.4, near: 0.12, line: 0.6, lineRound: 0.05, lineTowards: 0.2 },
  /* the groove inside it: how far in, how wide, how round its corners, how dark, and the lip beside it that takes the light,
     as strongly as the scheme lets any lip take it */
  groove: {
    inset: 10,
    width: 2.2,
    corner: 8,
    dark: 0.92,
    lip: 0.27,
    lipX: 0.55,
    lipY: 0.7,
    lipStrength: [1, 2.6] as Pair
  }
}

/** The fire in the groove. */
export const FIRE = {
  /* how far it runs in a second: on the landing in pixels of the screen, in the tiles in pixels at their full size */
  speed: 440,
  /* the pale of its head: this much of the light's colour in `COLORS.fire`; what is hot has this much of the pale in it; and
     what is left of it dark, this much of its own strength */
  pale: 0.72,
  hot: 0.2,
  ember: [0.5, 0.85] as Pair,
  /* its line in the groove, and how much of a turn its light runs before its head */
  width: 1.96,
  lead: 0.055,
  /* its light on the metal: two washes, wide and near, caught by the grain, and a rim right along the groove; and on the
     broken edge */
  wash: {
    wide: 330,
    near: 60,
    wideStrength: 0.72,
    nearStrength: 0.4,
    plain: 0.2,
    caught: 0.36,
    grain: 13,
    middle: 0.515
  },
  rim: { reach: 2.6, strength: 0.42 },
  edge: 0.6,
  /* on a light page the fire stains the metal; on a dark one its light is added to it */
  strength: [1, 0.8] as Pair
}

/**
 * What each does its own way, on purpose: the landing looks at one large machine from close by, the tiles are four small ones
 * that are cut one after the other.
 */
export const OWN = {
  /** the fire's tail. On the landing it is one light that goes round again and again: a share of the whole groove, dying away
   * evenly. In the tiles it has cut the groove and leaves it: the seconds a spot takes to go black, and how steeply */
  tail: { landing: 0.47, tiles: { cools: 0.44, dies: 1.4 } },
  /** which spot of the grain's picture lies in the middle of a hexagon, in pixels of the picture: on the landing from its
   * corner, in the tiles from its middle, where a still can lay it too */
  grain: { landing: { x: 696.5, y: 334 }, tiles: { x: 90, y: 10 } }
}
