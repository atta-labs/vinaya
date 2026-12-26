/* The Factory hero's one move, as numbers. The factory is a tile like its two products, a larger one. The fire cuts its mark
   into it, it lifts a little, and a pipe comes out of each of its two sides and runs round the place of a product, which rises
   into that frame and is cut. Told on one clock, `T` seconds, with nothing carried from one picture to the next.
   deploy-draw.js draws it and deploy-scene.js runs it.

   Lengths are the tiles' own units, as on every tile hero (hero-tiles/tiles-tokens.js), from the factory's middle. */
import { TALL } from '../hero-spec/hexagon'
import { move } from '../hero-spec/motion'
import { seg, smooth, TILE_WEIGHS } from '../hero-tiles/tiles-place'
import { SHAPE } from '../hero-tiles/tiles-tokens'

/** how wide the factory's hexagon is */
export const FACTORY = 236
/** from the middle of the factory to its side */
export const EDGE = FACTORY / 2
/** how much larger the factory is drawn while it is lifted */
export const GROWS = 0.035

/** The two ways the products lie: in a row, Harness to the left and Brain to the right; or, on a narrow stage, down from the
 * factory's two lower sides. `turn`: which way each is; the room all of it takes, and how far under the top of that the
 * factory's middle is. */
export const WAYS = {
  row: { turn: [Math.PI, 0], wide: 822, high: 298, top: 149 },
  down: { turn: [(2 * Math.PI) / 3, Math.PI / 3], wide: 484, high: 516, top: 149 }
}

/** Where the pipe runs (deploy-pipe.js): how wide it is; how far its frame round a tile stays from the factory; how far from the
 * middle of the side it comes out, and goes in again; how round its bends are; and how far under the factory it begins. */
export const PIPE = { wide: 9, gap: 24, mouth: 21, bend: 13, inside: 8 }
/** From the middle of the factory to the middle of a product. The pipe's frame round it is as large as the factory, so the three
 * stand on one level. */
export const AWAY = FACTORY + PIPE.gap

/** a stage narrower than this, in CSS pixels, has them go down (FactoryStage.tsx gives it the height for it) */
export const NARROW = 640

/** how much taller the canvas is than the stage, over it and under it, for the light round the factory, as a share of the
 * stage */
export const OVER = 0.08

/** When, in seconds: the factory lifts and comes down; each pipe runs round, and how long its fire then takes to come up; each
 * tile rises into its frame, and the fire that cuts both sets out; and when all of it is at rest. */
export const AT = {
  lifts: [0.42, 0.84],
  shuts: [1.5, 2.05],
  pipes: [
    [0.6, 1.56],
    [0.7, 1.66]
  ],
  lights: 0.6,
  rises: [
    [0.98, 1.6],
    [1.08, 1.7]
  ],
  burns: 1.28,
  end: 3.1
}

/** Where everything stands on a canvas `width` by `height` in CSS pixels, `OVER` taller than its stage: which way the
 * products lie, how many pixels a unit is, and the factory's middle. */
export function placeOn(/** @type {number} */ width, /** @type {number} */ height) {
  const way = /** @type {keyof typeof WAYS} */ (width < NARROW ? 'down' : 'row')
  const { wide, high, top } = WAYS[way]
  const stage = height / (1 + 2 * OVER)
  const k = Math.min(width / wide, stage / high)
  return { way, k, x: width / 2, y: OVER * stage + (stage - high * k) / 2 + top * k }
}

/** Where the two tiles stand on such a canvas, for a page to lay its links over them. */
export function restingRects(/** @type {number} */ width, /** @type {number} */ height) {
  const { way, k, x, y } = placeOn(width, height)
  const [w, h] = [SHAPE.w * k, SHAPE.w * TALL * k]
  return poseAt(way, AT.end).tiles.map((tile) => ({
    x: x + tile.x * k - w / 2,
    y: y + tile.y * k - h / 2,
    width: w,
    height: h
  }))
}

/** What weighs on the fabric far below the hero (hero-tiles/tiles-below.js) at `T`: the factory, and then the two products, each
 * with its own weight only once it has risen. From the corner of a stage of this size, in CSS pixels. */
export function weighsAt(/** @type {number} */ width, /** @type {number} */ height, /** @type {number} */ T) {
  const { way, k, x, y: under } = placeOn(width, height * (1 + 2 * OVER))
  const y = under - OVER * height
  const { open, tiles } = poseAt(way, T)
  const products = tiles.map((tile) => ({
    x: x + tile.x * k,
    y: y + tile.y * k,
    w: SHAPE.w * k,
    weight: TILE_WEIGHS * smooth(tile.out)
  }))
  return [{ x, y, w: FACTORY * (1 + GROWS * open) * k, weight: 1 }, ...products]
}

/**
 * The whole picture at `T`: how far the factory is lifted, `open`; where each tile is, and how far it has risen there, `out`;
 * and how much of each pipe is there, `drawn`, and how far its fire is up, `lit`.
 *
 * @param {keyof typeof WAYS} way
 * @param {number} T
 */
export function poseAt(way, T) {
  return {
    open: smooth(seg(T, AT.lifts[0], AT.lifts[1])) * (1 - smooth(seg(T, AT.shuts[0], AT.shuts[1]))),
    tiles: WAYS[way].turn.map((angle, i) => ({
      out: move(seg(T, AT.rises[i][0], AT.rises[i][1])),
      x: Math.cos(angle) * AWAY,
      y: Math.sin(angle) * AWAY
    })),
    pipes: AT.pipes.map(([from, to]) => ({
      drawn: smooth(seg(T, from, to)),
      lit: smooth(seg(T, to, to + AT.lights))
    }))
  }
}
