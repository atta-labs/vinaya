/* Where the hexagons of a row of tiles are at each moment, as plain numbers: the one of the opening, the four pieces it breaks
   into on their way, and the tiles, raised while the fire is on them. The scene (tiles-scene.js) draws them there, and the
   fabric below them (tiles-below.js) bends to them there; this holds nothing of either, so a page may read it before the
   scene is fetched. Everything is in the stage's own units, from its middle. */
import { lerp } from '@vinaya/ui'
import { TALL } from '../hero-spec/hexagon'
import { MACHINE } from '../hero-spec/metal'
import { move as moveFinely } from '../hero-spec/motion'
import { timesOf } from './tiles-timing'
import { SHAPE, TIMING } from './tiles-tokens'

/** the least room left at each side of the tiles, in CSS pixels */
const MARGIN = 8
/** how much a tile weighs on the fabric below it, for the 1 of the one hexagon that a hero opens with */
export const TILE_WEIGHS = 0.72

export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v)
export const seg = (t, a, b) => clamp((t - a) / (b - a))
export const smooth = (k) => k * k * (3 - 2 * k)
/** as finely as a tile, a few hundred pixels wide, needs it */
export const move = (k) => moveFinely(k, 16)

/* The four pieces of the big hexagon, each with six corners in a hexagon's order, so a piece turns into a tile corner
   by corner. The lower two are the upper two turned half round. */
const R = SHAPE.big / 2
const JOINT = R * 0.25
const PEAK = (-SHAPE.big * TALL) / 2
const SHOULDER = PEAK / 2
const JOINT_TOP = PEAK + JOINT / Math.sqrt(3)
const PIECE_A = [
  [-R, SHOULDER],
  [(-R - JOINT) / 2, (SHOULDER + JOINT_TOP) / 2],
  [-JOINT, JOINT_TOP],
  [-JOINT, 0],
  [-R * 0.8, 0],
  [-R, 0]
]
const PIECE_B = [
  [-JOINT, JOINT_TOP],
  [0, PEAK],
  [R, SHOULDER],
  [R, 0],
  [JOINT, 0],
  [-JOINT, 0]
]
export const halfTurn = (list) => [...list.slice(3), ...list.slice(0, 3)]
const opposite = (piece) => halfTurn(piece.map(([x, y]) => [-x, -y]))
export const PIECES = [PIECE_A, PIECE_B, opposite(PIECE_B), opposite(PIECE_A)]
/** the piece each tile is cut from: the two on the left go left, the two on the right go right */
export const CUT_FROM = [0, 2, 1, 3]

const middleOf = (points) => {
  const x = points.map((p) => p[0])
  const y = points.map((p) => p[1])
  return [(Math.min(...x) + Math.max(...x)) / 2, (Math.min(...y) + Math.max(...y)) / 2]
}
export const PIECE_MIDDLES = PIECES.map(middleOf)

/** The tiles on a stage `width` by `height` in CSS pixels, in their row. `k` is a unit in pixels: the stage's height sets
 * it, so whoever makes the stage says how large the tiles are. Lines keep a width the eye can see on small ones. */
export function layOut(count, width, height, opening, gap = SHAPE.gap) {
  const { w, tall, least } = SHAPE
  const wide = Math.max(w * count + gap * (count - 1), opening ? SHAPE.big : 0)
  const k = Math.min((width - 2 * MARGIN) / wide, height / tall)
  return {
    k,
    w,
    at: Array.from({ length: count }, (_, i) => [(i - (count - 1) / 2) * (w + gap), 0]),
    /* a pixel of the machine in units, for the width of a line on a tile and on the opening, and for a spark */
    fine: Math.max(w / MACHINE.w, least.line / k),
    bigFine: Math.max(SHAPE.big / MACHINE.w, least.line / k),
    spark: Math.max(SHAPE.spark, least.spark / k)
  }
}

/** The break of the opening at `t`, for tiles `end` wide: `u`, its own clock, 1.02 long; how far the pieces have the tiles' shape
 * and their size; how wide that shape is; and how far each piece is on its way. */
export function breakAt(t, end) {
  const u = ((t - TIMING.hold) * 1.02) / TIMING.split
  const moved = move(seg(u, 0.12, 1.02))
  return {
    u,
    shaped: move(seg(u, 0.08, 0.56)),
    moved,
    w: lerp(SHAPE.big * 0.46, end, moved ** 1.7),
    /* the outer pair leads and the inner pair follows, so neighbours never touch on the way */
    ways: PIECES.map((_, i) => move(i === 0 || i === 3 ? seg(u, 0.1, 0.97) : seg(u, 0.16, 1.02)))
  }
}

/** How far tile `i` is raised at `t`, from 0 to 1: from just before the fire reaches it until the fire has reached the next.
 * @param {ReturnType<typeof timesOf>} times @param {number} i @param {number} t @param {boolean} [together] */
export function raisedAt(times, i, t, together) {
  const up = move(seg(t, times.land[i] - 0.08, times.land[i] + 0.22))
  const leaves = i < times.land.length - 1 && !together ? times.land[i + 1] : times.close[i] + TIMING.last
  return up * (1 - move(seg(t, leaves, leaves + 0.28)))
}

/** What weighs on the fabric far below a row of tiles (tiles-backdrop.js `Weighs`), for the tiles of `config`: the hexagon of
 * the opening, which hands its weight on to the four it breaks into while they come apart; and the tiles. Each is where the
 * scene draws it. */
export function weighsOf(/** @type {import('./tiles-scene').TilesConfig} */ config) {
  const count = config.tiles.length
  const opening = Boolean(config.opening) && count === PIECES.length
  const times = timesOf({ ...config, opening: opening ? config.opening : undefined })
  return (/** @type {number} */ width, /** @type {number} */ height, /** @type {number} */ T) => {
    const place = layOut(count, width, (height * SHAPE.tall) / SHAPE.room, opening, config.apart)
    const { k } = place
    const mass = (x, y, w, weight) => ({ x: width / 2 + x * k, y: height / 2 + y * k, w: w * k, weight })
    const broken = opening && T < times.settled ? breakAt(T, place.w) : null
    /* the pieces cover the hexagon until they part, so the weight goes over with the shape they take */
    const over = broken ? smooth(broken.shaped) : 1
    const tiles = place.at.map(([x, y], i) => {
      const w = place.w * (1 + SHAPE.raise * raisedAt(times, i, T, config.together))
      if (!broken) return mass(x, y, w, TILE_WEIGHS)
      const piece = CUT_FROM[i]
      const [fromX, fromY] = PIECE_MIDDLES[piece]
      const way = broken.ways[piece]
      return mass(lerp(fromX, x, way), lerp(fromY, y, way), broken.w, TILE_WEIGHS * over)
    })
    return over < 1 ? [...tiles, mass(0, 0, SHAPE.big, 1 - over)] : tiles
  }
}
