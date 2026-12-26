/* Draws the Factory hero (deploy.js says where everything is), flat, on one canvas: the factory's plate and the two tiles
   are pictures the tiles' own scene has drawn (hero-tiles/tiles-scene.js), and a pipe runs from the factory round each of the
   two (deploy-pipe.js). Lengths are the tiles' units. */
import { hexagonPath } from '../hero-spec/hexagon'
import { CORNER } from '../hero-spec/metal'
import { seg, smooth } from '../hero-tiles/tiles-place'
import { readPalette } from '../hero-tiles/tiles-scene'
import { SHAPE } from '../hero-tiles/tiles-tokens'
import { FACTORY, GROWS, WAYS } from './deploy'
import { pipesOn } from './deploy-pipe'

/** the light that comes out round the lifted factory: how far it reaches, how strong it is, and how many rings it is laid in */
const LEAK = { reach: 30, strength: 0.55, rings: 20 }
/** the piece of the tiles' picture one tile is shown with, its ring and its shadow too */
const PIECE = [220, 250]
/** how large a tile is as it begins to rise into its frame, for its own size */
const RISES_FROM = 0.9

/** The hero's drawing on `canvas`, in the colours read where `host` stands.
 * @param {HTMLCanvasElement} canvas @param {HTMLElement} host */
export function drawFactory(canvas, host) {
  const c = canvas.getContext('2d')
  const factoryEdge = new Path2D(hexagonPath(FACTORY, FACTORY * CORNER, [0, 0]))
  let ink = readPalette(host)
  /* the two pipes, for the way the products lie */
  let piped = { way: '', pipes: pipesOn(c, []) }

  /** the light round the factory: strongest at its outline, and gone, softly, `reach` away */
  const leak = (open) => {
    const { reach, strength, rings } = LEAK
    c.strokeStyle = ink.fire((strength * open) / rings)
    c.lineJoin = 'round'
    for (let i = 1; i <= rings; i++) {
      c.lineWidth = 2 * reach * (i / rings) ** 2
      c.stroke(factoryEdge)
    }
  }

  return {
    /** the theme's colours, read again */
    paint: () => {
      ink = readPalette(host)
    },
    /**
     * One picture, `w` by `h` device pixels, `k` of them to a unit and `dpr` to a CSS pixel, the factory's middle at `x`, `y`:
     * the hero at `pose` (deploy.js), its products lying `way`, what runs in its pipes at `time`. `tiles` and `plate` are the two
     * pictures, each a canvas and the frame it was drawn with, and `raised` is how far each tile is lit, for its pipe.
     * `pipesOnly`: all but the pipes is as it was, and only they are drawn again.
     */
    draw({ w, h, k, dpr, x, y, time, way, pose, tiles, plate, raised, pipesOnly }) {
      if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h })
      if (piped.way !== way) piped = { way, pipes: pipesOn(c, WAYS[way].turn) }
      const inUnits = () => c.setTransform(k, 0, 0, k, x, y)
      const inPixels = () => c.setTransform(1, 0, 0, 1, 0, 0)
      const layPipes = () => {
        inUnits()
        for (const [i, pipe] of pose.pipes.entries()) piped.pipes.draw(i, pipe, time, raised[i], dpr / k, ink)
      }
      const layTile = (i) => {
        const { out, x: tx, y: ty } = pose.tiles[i]
        if (out <= 0) return
        const { canvas: picture, frame } = tiles
        /* the piece of the picture, in whole pixels of it, and once at rest on whole pixels of the screen */
        const size = PIECE.map((v) => Math.round(v * frame.scale))
        const from = frame.middles[i].map((v, n) => Math.round(v - size[n] / 2))
        const fine = k / frame.scale
        const middle = [x + tx * k, y + ty * k]
        const at = middle.map((v, n) => {
          const corner = v - (frame.middles[i][n] - from[n]) * fine
          return corner + (Math.round(corner) - corner) * smooth(seg(out, 0.98, 1))
        })
        inPixels()
        if (out < 1) {
          const small = RISES_FROM + (1 - RISES_FROM) * out
          c.globalAlpha = out
          c.translate(...middle)
          c.scale(small, small)
          c.translate(-middle[0], -middle[1])
        }
        c.drawImage(picture, ...from, ...size, ...at, size[0] * fine, size[1] * fine)
        c.globalAlpha = 1
      }
      const layPlate = () => {
        const { canvas: picture, frame } = plate
        const near = ((k * FACTORY) / SHAPE.w / frame.scale) * (1 + GROWS * pose.open)
        const off = [x - frame.middles[0][0] * near, y - frame.middles[0][1] * near].map((v) =>
          pose.open > 0 ? v : Math.round(v)
        )
        inPixels()
        c.drawImage(picture, ...off, picture.width * near, picture.height * near)
      }

      c.save()
      if (pipesOnly) {
        inUnits()
        piped.pipes.clip()
      }
      inPixels()
      c.clearRect(0, 0, w, h)
      if (pipesOnly) layPipes()
      else {
        if (pose.open > 0) {
          inUnits()
          leak(pose.open)
        }
        layPipes()
        /* the lower of the two first, and the factory over them */
        layTile(1)
        layTile(0)
        layPlate()
      }
      c.restore()
    }
  }
}
