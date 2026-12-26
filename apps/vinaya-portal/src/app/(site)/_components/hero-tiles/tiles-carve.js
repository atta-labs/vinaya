/* A cut that takes light, and is still a cut: what every mark, word and line cut into a tile (tiles-scene.js `engrave`) looks
   like while its tile is pointed at or focused. In a dark plate its floor is bare grey metal with a thin black edge round it,
   and the fire stays on the tile's rim; in a light one its floor glows as metal does that is still hot from the fire that cut
   it, a little of that comes out onto the plate, and the lip turns to the light. It is made from the cut's own shape and
   depth, once, and laid over the cut at rest as strongly as the tile is lit. The light on it is the one ENGRAVING_CUT has: it
   comes from the top left, and the wall there is in shadow. All its numbers are the library's, ENGRAVING_LIT. */
import { ENGRAVING_LIT } from '@vinaya/ui'
import { ENGRAVING } from './tiles-tokens'

/**
 * @param {{ spare: () => { canvas: HTMLCanvasElement, c: CanvasRenderingContext2D, w: number, h: number },
 *   draw: (c: CanvasRenderingContext2D, color: string, dx: number, dy: number) => void, depth: number, k: number, pixel: number,
 *   ink: any }} cut `spare` makes a sheet as large as the cut, `draw` draws its shape, `k` is how many of the sheet's pixels a
 *   unit is, `pixel` how many units one of the screen's is, and `ink` the scene's palette
 */
export function relight({ spare, draw, depth, k, pixel, ink }) {
  const lit = spare()
  const { w, h } = lit
  const { wallX, wallY } = ENGRAVING
  const fire = { ember: ink.cutting.coal, flame: ink.cutting.flame, bright: ink.cutting.gold }
  const tone = (color, alpha = 1) => `rgb(${fire[color].join(' ')} / ${alpha})`
  const lay = (sheet, alpha = 1) => {
    lit.c.globalAlpha = alpha
    lit.c.drawImage(sheet.canvas, -w / 2, -h / 2, w, h)
    lit.c.globalAlpha = 1
  }
  /** a soft copy of the shape on `c`, `far` from the light, its blur in units */
  const soft = (c, color, far, blur) => {
    c.save()
    c.shadowColor = color
    c.shadowBlur = 2 * blur * k
    c.shadowOffsetX = (far * wallX * depth + 2 * w) * k
    c.shadowOffsetY = far * wallY * depth * k
    draw(c, ink.cut(), -2 * w, 0)
    c.restore()
  }
  /** the shadow under the wall on the light's side: the band of the shape that a copy of it moved away from the light leaves
   * free, softened inside the shape. It lies along that one side only; the others stay clean. */
  const wall = ({ far, blur, strength }) => {
    const [band, sheet] = [spare(), spare()]
    draw(band.c, ink.cut(), 0, 0)
    band.c.globalCompositeOperation = 'destination-out'
    draw(band.c, ink.cut(), far * wallX * depth, far * wallY * depth)
    sheet.c.shadowColor = ink.cut()
    sheet.c.shadowBlur = 2 * depth * blur * k
    sheet.c.shadowOffsetX = 2 * w * k
    sheet.c.drawImage(band.canvas, -w / 2 - 2 * w, -h / 2, w, h)
    sheet.c.shadowColor = 'transparent'
    /* the shape as one picture: stroke by stroke, each would leave only what it covers itself */
    const whole = spare()
    draw(whole.c, ink.cut(), 0, 0)
    sheet.c.globalCompositeOperation = 'destination-in'
    sheet.c.drawImage(whole.canvas, -w / 2, -h / 2, w, h)
    lay(sheet, strength)
  }
  /** the edge of the plate right under the cut, where it turns to the light */
  const lip = ({ color, depths, pixels, strength }) => {
    const sheet = spare()
    const wide = Math.max(pixels * pixel, depths * depth) / Math.hypot(wallX, wallY)
    draw(sheet.c, tone(color), wide * wallX, wide * wallY)
    sheet.c.globalCompositeOperation = 'destination-out'
    draw(sheet.c, ink.cut(), 0, 0)
    lay(sheet, strength)
  }
  /** the black edge round the cut, outside it: the shape grown to every side, solid, and then soft */
  const edge = ({ solid, soft: fades }) => {
    const [grown, sheet] = [spare(), spare()]
    const turns = 24
    for (let n = 0; n < turns; n++) {
      const turn = (n / turns) * 2 * Math.PI
      draw(grown.c, ink.cut(), solid * Math.cos(turn), solid * Math.sin(turn))
    }
    sheet.c.shadowColor = ink.cut()
    sheet.c.shadowBlur = 2 * fades * k
    sheet.c.drawImage(grown.canvas, -w / 2, -h / 2, w, h)
    lay(sheet)
  }

  const bed = spare()
  if (ink.dark) {
    const { dark } = ENGRAVING_LIT
    const { small, shallow, ...shadow } = dark.wall
    edge(dark.edge)
    draw(bed.c, ink.bare(), 0, 0)
    lay(bed)
    wall(depth < shallow ? { ...shadow, far: small } : shadow)
    return lit
  }
  const { light } = ENGRAVING_LIT
  const { floor, heat, spill } = light
  /* what comes out onto the plate */
  soft(lit.c, tone(spill.color, spill.strength), 0, spill.pixels * pixel)
  draw(bed.c, tone(floor.color, floor.strength), 0, 0)
  bed.c.globalCompositeOperation = 'source-atop'
  for (const { color, strength, far, blur } of heat) soft(bed.c, tone(color, strength), far, depth * blur)
  lay(bed)
  wall(light.wall)
  lip(light.lip)
  return lit
}
