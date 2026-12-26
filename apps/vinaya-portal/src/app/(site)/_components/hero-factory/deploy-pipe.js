/* The pipe between the factory and each of its two products (deploy.js `PIPE`): it comes out of the factory's side, runs once
   round the product at an even distance, a frame for it, and goes back in beside where it came out; and one light runs round
   in it. It is flat, as the plates are: a tube of their metal with their broken edge and their groove along it, and the fire
   in the groove. Lengths are the tiles' units.

   A side of the hexagon looks the same from each of its six ways, so one run of it, to the right, is turned to wherever a tile
   is. */
import { smoothstep } from '@vinaya/ui'
import { hexagon, hexagonPath } from '../hero-spec/hexagon'
import { CORNER, METAL } from '../hero-spec/metal'
import { AWAY, EDGE, FACTORY, PIPE } from './deploy'

/** What it is made of, and the fire in it. The landing's Factory card draws its pipe from the same measures. */
export const TUBE = {
  /* the broken edge along each side of it, and the groove in it */
  edge: 1.3,
  groove: 3,
  /* the fire: how wide, in units and in CSS pixels at least; how strong when nothing runs by, [dark, light], and how much
     stronger while its tile is lit */
  fire: { wide: 1.5, least: 1.1 },
  calm: [0.26, 0.34],
  lit: 0.4,
  /* the light that runs in it: how fast, in units a second; how long its tail is, and in how many steps that dies away; how large
     its head is; how strong it is while its tile is not lit; and over how much of the way it comes out from under the factory */
  speed: 125,
  tail: 170,
  steps: 16,
  head: 11,
  rests: 0.72,
  comes: 20,
  /* how far beyond the pipe that light is drawn again: outside its frame, inside it, and beside its mouth */
  reach: { out: 8, in: 7.5, mouth: 14 }
}

/** The way the pipe runs, to the right: out of the factory, round, and in again, as points close enough for a curve. */
export function pipeWay() {
  const half = (FACTORY - PIPE.wide) / 2
  const [, top, upper, lower, foot] = hexagon(2 * half)
  const side = AWAY - half
  const { mouth, inside } = PIPE
  const near = upper[1]
  const corners = [
    [EDGE - inside, -mouth],
    [side, -mouth],
    [side, near],
    ...[top, upper, lower, foot].map(([x, y]) => [AWAY + x, y]),
    [side, -near],
    [side, mouth],
    [EDGE - inside, mouth]
  ]
  return corners.flatMap((p, n) => {
    const [from, to] = [corners[n - 1], corners[n + 1]]
    if (!from || !to) return [p]
    const towards = (q) => {
      const long = Math.hypot(q[0] - p[0], q[1] - p[1])
      const k = Math.min(PIPE.bend, long / 2) / long
      return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]
    }
    const [a, b] = [towards(from), towards(to)]
    return [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) =>
      [0, 1].map((i) => (1 - t) ** 2 * a[i] + 2 * t * (1 - t) * p[i] + t ** 2 * b[i])
    )
  })
}

/** Both pipes on the canvas `c`, for tiles that lie `turn` from the factory. */
export function pipesOn(/** @type {CanvasRenderingContext2D} */ c, /** @type {readonly number[]} */ turn) {
  const pipes = turn.map((angle, i) => {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
    /* one is the other in a mirror */
    const points = pipeWay().map(([x, y]) => {
      const aside = i ? y : -y
      return [x * cos - aside * sin, x * sin + aside * cos]
    })
    const path = new Path2D()
    const lengths = [0]
    for (const [n, [x, y]] of points.entries()) {
      path[n ? 'lineTo' : 'moveTo'](x, y)
      if (n) lengths.push(lengths[n - 1] + Math.hypot(x - points[n - 1][0], y - points[n - 1][1]))
    }
    /* what a light in it can reach, and no plate: a ring, and the room up to the factory */
    const { reach } = TUBE
    const [mx, my] = [AWAY * cos, AWAY * sin]
    const strip = new Path2D(hexagonPath(FACTORY + 2 * reach.out, FACTORY * CORNER, [mx, my]))
    const within = FACTORY - 2 * (PIPE.wide + reach.in)
    strip.addPath(new Path2D(hexagonPath(within, within * CORNER, [0, 0])), new DOMMatrix([-1, 0, 0, 1, mx, my]))
    const room = new Path2D()
    room.rect(EDGE, -PIPE.mouth - reach.mouth, PIPE.gap, 2 * (PIPE.mouth + reach.mouth))
    strip.addPath(room, new DOMMatrix([cos, sin, -sin, cos, 0, 0]))
    return { points, path, lengths, long: lengths[lengths.length - 1], strip }
  })

  const spot = ({ points, lengths }, at) => {
    const n = Math.max(
      1,
      lengths.findIndex((v) => v >= at)
    )
    const k = (at - lengths[n - 1]) / (lengths[n] - lengths[n - 1] || 1)
    return [0, 1].map((i) => points[n - 1][i] + (points[n][i] - points[n - 1][i]) * k)
  }

  return {
    /** the strips the lights run in, for a picture in which nothing else changes */
    clip: () => {
      const both = new Path2D()
      for (const { strip } of pipes) both.addPath(strip)
      c.clip(both)
    },
    /** Pipe `i`: `drawn` of its way, with its fire `lit` of the way up, `time` seconds on, and its tile lit by `raised`. `px` is
     * how many units a CSS pixel is, and `ink` the palette. */
    draw: (i, { drawn, lit }, time, raised, px, ink) => {
      const { path, long, points } = pipes[i]
      if (drawn <= 0) return
      const end = drawn * long
      const stroke = (colour, wide, from = 0, to = end) => {
        if (to <= from) return
        c.setLineDash([to - from, 2 * long])
        c.lineDashOffset = -from
        c.strokeStyle = colour
        c.lineWidth = wide
        c.stroke(path)
      }
      const high = points.map(([, y]) => y)
      const lightFalls = c.createLinearGradient(0, Math.min(...high), 0, Math.max(...high))
      const { edge, plate } = METAL
      if (ink.dark) {
        lightFalls.addColorStop(0, ink.light(edge.round + edge.towards * 0.8))
        lightFalls.addColorStop(1, ink.light(edge.round + edge.near * 0.6))
      } else {
        lightFalls.addColorStop(0, ink.ink(plate.edge.round + 0.08))
        lightFalls.addColorStop(1, ink.ink(plate.edge.round + plate.edge.away + 0.08))
      }
      const rim = Math.max(TUBE.edge, px)
      c.save()
      c.lineJoin = 'round'
      stroke(ink.metal(), PIPE.wide)
      stroke(lightFalls, PIPE.wide)
      stroke(ink.metal(), PIPE.wide - 2 * rim)
      c.save()
      c.translate(METAL.groove.lipX, METAL.groove.lipY)
      stroke(ink.lip(METAL.groove.lip), TUBE.groove)
      c.restore()
      stroke(ink.shade(METAL.groove.dark), TUBE.groove)

      /* the fire that opens it goes ahead of it */
      const fine = Math.max(TUBE.fire.wide, TUBE.fire.least * px)
      const head = (at, strength) => {
        const [x, y] = spot(pipes[i], at)
        const round = c.createRadialGradient(x, y, 0, x, y, TUBE.head)
        round.addColorStop(0, ink.head(0.9 * strength))
        round.addColorStop(0.14, ink.hot(0.6 * strength))
        round.addColorStop(0.4, ink.fire(0.2 * strength))
        round.addColorStop(1, ink.fire(0))
        c.fillStyle = round
        c.fillRect(x - TUBE.head, y - TUBE.head, 2 * TUBE.head, 2 * TUBE.head)
      }
      const tail = (at, strength) => {
        for (let n = 0; n < TUBE.steps; n++) {
          const [from, to] = [n, n + 1].map((v) => at - TUBE.tail * (1 - v / TUBE.steps))
          stroke(ink.hot(strength * ((n + 1) / TUBE.steps) ** 1.6), fine, Math.max(0, from), Math.min(end, to))
        }
      }
      stroke(ink.fire(ink.scheme(TUBE.calm) + TUBE.lit * raised), fine)
      if (drawn < 1) {
        tail(end, 1)
        head(end, 1)
      }
      if (lit > 0) {
        const way = long + TUBE.tail
        const at = (time * TUBE.speed) % way
        const strength = lit * (TUBE.rests + (1 - TUBE.rests) * raised)
        tail(at, strength)
        /* it comes out from under the factory, and goes in under it */
        const shown = smoothstep(0, TUBE.comes, at) * smoothstep(long, long - TUBE.comes, at)
        if (at < long) head(at, strength * shown)
      }
      c.restore()
    }
  }
}
