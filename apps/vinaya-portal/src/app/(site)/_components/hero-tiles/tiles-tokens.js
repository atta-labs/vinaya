import { ENGRAVING_CUT, ENGRAVING_LIT } from '@vinaya/ui'
import { TALL } from '../hero-spec/hexagon'
import { FIRE, MACHINE, METAL, OWN } from '../hero-spec/metal'

/* What only the tiles have: how they are cut, lit and shaped, and when everything happens, in one place, so every hero
   built from them (tiles-scene.js) is the same. The metal, its groove and the fire in it are the landing's too, and are in
   hero-spec/metal.ts. */

/** The fire where an edge stays alight: the calm light behind the flames, and the light of the whole edge once they have met.
 * How it dies away behind the head is OWN's `tail`. */
export const ALIGHT = { calm: 0.4, whole: 0.75 }

/** The cut, as every crafted icon of the site is cut (engraved-mark.tsx, ENGRAVING_CUT): the shape is only darker than the metal,
 * whose grain still shows through its floor, and a soft shadow lies inside it under the walls on the light's side. Nothing
 * is drawn outside the shape. Pairs are [dark scheme, light scheme]. */
export const ENGRAVING = {
  ...ENGRAVING_CUT,
  /* how deep lettering is, as a share of its size: its strokes are far finer for it than a mark's */
  wordDepth: 0.034,
  labelDepth: 0.05,
  /* lettering is a few pixels wide, so its floor is darker, to be read */
  letterFloor: [0.84, 0.5],
  labelFloor: [0.95, 0.54],
  /* a tile's groove once the fire has been through it, in pixels of the homepage's machine; the thin line it widens is
     under it already, so its floor is a mark's */
  groove: { width: 3, depth: 1.2, floor: [0.7, 0.1] }
}

/** The fire that cuts the metal, burning as in the site's crafted icons (engraved-mark.tsx): a white-hot head, a short trail
 * cooling behind it, and black metal behind that. There, what glows is a share of each stroke; here strokes are as short
 * as a letter's, so it is the time since the head passed, in seconds. */
export const CUTTING = {
  /* how long a spot takes from white-hot to black */
  cools: { crest: 0.16, word: 0.11, label: 0.085, icon: 0.12, planned: 0.085, opening: 0.2 },
  /* what it looks like on the way, in shares of that time, and how much of the black it covers */
  cooling: [
    { at: 0, color: 'core', strength: 1 },
    { at: 0.08, color: 'core', strength: 1 },
    { at: 0.18, color: 'gold', strength: 1 },
    { at: 0.36, color: 'flame', strength: 0.95 },
    { at: 0.6, color: 'coal', strength: 0.7 },
    { at: 1, color: 'coal', strength: 0 }
  ],
  /* the metal cools unevenly, by this much, in patches this large for the lettering's size; and sooner at the walls */
  uneven: 0.3,
  torn: 0.07,
  rim: 0.12,
  /* how long the cut takes to open under the head, and how much further than the nearest point of the fire's way another
     may be and still be the one that burns a spot, in the lettering's size */
  opens: 0.012,
  reach: 0.03,
  /* its light on the metal round it: how large for the lettering's size, how strong, for how much of the cooling, and how
     many spots of it lie along the trail */
  halo: { size: 0.85, strength: [0.3, 0.2], lasts: 0.45, spots: 7 }
}

/** A tile that leads somewhere, while it is pointed at or focused: round it the tile's own fire, and on a light plate the light
 * of the site's own cards on its face (packages/ui, ShowcaseGridWash), strongest at the pointer, which it trails. A dark plate
 * stays as dark as at rest behind what is lit. */
export const HOVER = {
  /* the light on a light plate, as strong as on a card and as large for the tile's width as it is there (a circle of 360
     pixels on a card 291 wide), and where in that it has died away */
  strength: 0.18,
  reach: 1.24,
  ends: 0.7,
  /* how long it takes to come and to go, and how closely it trails the pointer, in seconds */
  fade: ENGRAVING_LIT.fade,
  trail: 0.1,
  /* the fire, which fills the groove as molten metal does: how long its two flames take from where the
     pointer came in to where they meet, how far they are at once, and how long it is hotter still behind them */
  lap: 0.4,
  ahead: 0.06,
  tail: 0.16,
  /* what the filled groove looks like from wall to wall: bands over each other, as shares of its width, each as far on the
     way from white-hot to black as CUTTING's `cooling` tells it; and how strongly the shadow of its walls still lies on it */
  molten: [
    { width: 1.06, at: 0.56 },
    { width: 0.8, at: 0.35 },
    { width: 0.36, at: 0.07 }
  ],
  shadow: 0.42,
  /* its light on the metal right beside the groove: how wide, in pixels, and how strong at the groove itself */
  spill: { width: 15, strength: 0.24 },
  /* it simmers while it stays: hotter and cooler spots drift along it, this much, and it is drawn so many times a second */
  simmer: { depth: 0.09, pace: 0.09, rate: 12 },
  /* how long it takes to go black, and how much later it does so where the pointer left than on the far side */
  cools: 0.4,
  follows: 0.14,
  /* the ring round a tile focused from the keyboard, in pixels: how wide, and how far outside the tile */
  ring: { width: 2.5, off: 5 }
}

/** How strongly the lit details show: the coloured signs, and the words beside them. */
export const LIT = { sign: [0.82, 1], words: [0.74, 0.92] }

/** The tiles, in the stage's own units, which are the screen's pixels at the size they are meant for. */
export const SHAPE = {
  /* how large the sparks are, and a flame's head: for this many units to a pixel of the homepage's machine. All else on a
     hexagon is in its own share of the machine */
  spark: 0.8,
  /* the opening's hexagon: a little larger than a tile, and never taller than the room the row takes */
  big: 200,
  side: 0.018,
  raise: 0.03,
  /* one row of tiles: how wide each is and what is between them; the height the row takes, the hexagon of the opening
     too; and how much taller the canvas is, for the shadow under a raised tile to fade in */
  w: 190,
  gap: 18,
  room: 244,
  tall: 264,
  /* what is on a tile: how large its word and the line under it are written, and where they stand from its middle: with
     one line under the word, or with a label and a detail (`three`); and the mark of a tile
     that is only planned, which stands at its foot when it has a label */
  word: 27,
  wordY: -9,
  detail: 13,
  /* a label and the mark of a planned tile: larger than a lit line, as they are only a cut in the metal */
  label: 15,
  detailY: 24,
  three: [-23, 5, 33],
  mark: 66,
  /* a tile with a crest, a page's own mark over its word: how large that is, and where it, the word and what is under them
     stand: `two`, without a label; and `three`, with one, all of it higher, as the tile gets narrower under its sides */
  crest: { size: 78, two: [-31, 32, 58], three: [-42, 19, 46] },
  /* the side of an icon under a word */
  icon: 28,
  /* What does not shrink with the tiles, in pixels of the screen: how wide the lines of the edge and the groove stay, for
     the machine's, and the groove's in the screen's own `pixels`, `spark` as above, the size a word stops at (as large as
     `word`, on a tile large enough to give it `wordShare` of itself) and the most of its tile the row's widest word may
     take, the size of a line, and the most of its tile a line may take: where one would take more, every tile keeps
     only its detail's mark, and no label. */
  least: {
    line: 0.45,
    pixels: 1.75,
    spark: 0.52,
    word: 14.5,
    wordShare: 0.2,
    wordRoom: 0.72,
    text: 12,
    lineRoom: 0.74,
    depth: 0.6,
    icon: 24,
    iconLine: 1.9
  }
}

/** how long the fire takes for `way`, in units, and how long one of two flames has from the left side of a hexagon `w` wide,
 * along its groove, to the right one */
const at = (/** @type {number} */ way) => way / FIRE.speed
const half = (/** @type {number} */ w) => 3 * (w / 2 - (METAL.groove.inset * w) / MACHINE.w) * TALL
const LAP = at(half(SHAPE.big))
const RUN = at(half(SHAPE.w))

/** The timing, in seconds. The curve of every plain move is hero-spec/motion.ts's. */
export const TIMING = {
  /* the fire's way round the opening's edge, and when the hexagon breaks: just after it */
  lap: LAP,
  hold: LAP + 0.06,
  split: 0.74,
  /* the first spark sets out as the tiles come to rest, this long before they do */
  overlap: 0.14,
  /* the spark's way in, from tile to tile, and the flames' way round a tile */
  enter: 0.17,
  hop: at(SHAPE.gap + (2 * METAL.groove.inset * SHAPE.w) / MACHINE.w),
  run: RUN,
  lastRun: RUN,
  tail: 0.1,
  /* how long a groove takes to go black behind the flames; and how long the last tile's stays alight once it is closed, and how
     much later its right side then goes black than its left */
  cools: OWN.tail.tiles.cools,
  last: 0.3,
  follows: 0.12,
  /* when each thing on a tile is cut, from its first spot to its last, in shares of the tile's run: the word first, then
     what stands under it, and all of it black again before the edge closes; and the opening's mark, in shares of its lap */
  cuts: {
    crest: [0.02, 0.7],
    word: [0.03, 0.58],
    label: [0.36, 0.74],
    icon: [0.4, 0.74],
    planned: [0.54, 0.78],
    /* the lit details, drawn on the metal and not cut into it */
    detail: [0.38, 0.96],
    opening: [0.04, 0.66]
  }
}
