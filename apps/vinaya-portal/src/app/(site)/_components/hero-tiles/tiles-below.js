/* The fabric far below: hexagons that face the reader hang in the sky, and the sheet lies deep under them and runs back to a
   horizon that is lower than they are (tiles-backdrop.js). Each hexagon curves it, as mass does: the lines sag to a point
   right under it, where its soft shadow lies too; the larger the hexagon, the deeper and the wider. The one that is pointed at
   or focused weighs a little more; and the pointer lights the lines round it, as it does on the landing.
   Where nothing hangs the sheet is flat.

   It is drawn while one of these moves, and else not at all. */
import { lerp, smoothstep } from '@vinaya/ui'
import { FABRIC } from '../hero-spec/sky'
import { TALL } from '../hero-spec/hexagon'

/**
 * @typedef {{ x: number, y: number, w: number, weight: number }} Mass one hexagon over the sheet: its middle, how wide it is, and
 *   how much it weighs, 0 to 1
 */

/** All of the sheet's numbers. Its own length is how high the eye is over it; pairs are [dark scheme, light scheme]. */
const BELOW = {
  /* where the horizon is: how far under the lowest hexagon, as a share of the room from there to the end of the hero, and in
     CSS pixels at least. `drop` is what is left under it */
  horizon: { under: 0.05, least: 8 },
  /* how far the eye is from the picture, in drops: less is a steeper look down */
  lens: 1.3,
  /* how far down the drop the point right under a hexagon lies; how large a square is, for the hexagons' width there; and how
     strong the lines are, for the site's own fabric */
  under: 0.36,
  square: 0.12,
  ink: [1.7, 1.35],
  /* the dip under a hexagon that weighs 1: how deep, and how far out it has mostly gone, for the hexagon's own width */
  dip: { depth: 0.12, reach: 0.5 },
  /* its shadow: how strong, and how far it reaches, for the hexagon's width */
  shadow: { strength: [0.7, 0.11], reach: 0.62 },
  /* where it goes: between these shares of the drop, all of it well before the hero ends, so nothing is ever cut there; and from
     this share of the half width out to the side */
  fades: { foot: [0.52, 0.94], side: 0.42 },
  /* and towards the horizon the lines thin away into the sky, as on the landing: from nothing there to all of them this share
     of the drop under it */
  comes: 0.5,
  /* a line that would stand closer to the next than this, in CSS pixels, is left out, and shows whole at the second */
  apart: [4, 12],
  /* how much more a hexagon weighs while it is pointed at or focused, and how soon it does, in seconds */
  hovered: { more: 0.45, takes: 0.22 },
  /* the pointer's light on the lines: how far it reaches, in squares, and how strong it is on them, both as on the landing
     (hero-canvas/field-3d.js); how high over the horizon the pointer still lights them, in drops; and how soon, in seconds */
  light: { reach: 6.8, strength: 0.5, high: 1.6, takes: 0.12 }
}

/** The sheet on a hero `w` by `h`, for hexagons that come no lower than `lowest` and are `wide`: where its horizon is, how much is
 * under it, and the lens, all in CSS pixels; how far away the points right under the hexagons are, and how large a square is.
 * @param {{ w: number, h: number, lowest: number, wide: number }} box */
export function viewOf({ w, h, lowest, wide }) {
  const horizon = lowest + Math.max(BELOW.horizon.least, (h - lowest) * BELOW.horizon.under)
  const drop = Math.max(1, h - horizon)
  const lens = drop * BELOW.lens
  const far = BELOW.lens / BELOW.under
  return { w, h, horizon, drop, lens, far, square: BELOW.square * ((wide * far) / lens) }
}

/** How far the sheet has sunk at a spot of it.
 * @param {number} x @param {number} z @param {readonly { x: number, reach: number, depth: number }[]} dips @param {number} far */
export function sunkAt(x, z, dips, far) {
  let sunk = 0
  for (const { x: at, reach, depth } of dips) {
    const off = ((x - at) ** 2 + (z - far) ** 2) / reach ** 2
    if (off < 9) sunk += depth * Math.exp(-off)
  }
  return sunk
}

/** The dips the hexagons make, in the sheet's own lengths. */
export function dipsOf(/** @type {readonly Mass[]} */ masses, /** @type {ReturnType<typeof viewOf>} */ view) {
  const unit = view.lens / view.far
  return masses
    .filter(({ weight }) => weight > 0.001)
    .map(({ x, w, weight }) => {
      const wide = w / unit
      return {
        x: (x - view.w / 2) / unit,
        wide,
        weight,
        reach: wide * BELOW.dip.reach,
        depth: wide * BELOW.dip.depth * weight
      }
    })
}

/** How low hexagons come, and how wide the narrowest is. */
const lowestOf = (/** @type {readonly Mass[]} */ masses) => ({
  lowest: Math.max(...masses.map(({ y, w }) => y + (w * TALL) / 2)),
  wide: Math.min(...masses.map(({ w }) => w))
})

/** The sheet on `canvas`; `still` moves nothing by itself. */
export function mountBelow(/** @type {HTMLCanvasElement} */ canvas, /** @type {boolean} */ still) {
  const c = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'))
  /** @type {any} */
  let on = null
  let view = viewOf({ w: 1, h: 1, lowest: 0, wide: 1 })
  /** @type {readonly Mass[]} */
  let masses = []
  /** how much each hexagon is pressed, now and where that goes, and the pointer's light: where it is, and how strong
   * now and soon */
  let pressed = []
  let over = -1
  let spot = { x: 0, y: 0 }
  let lit = 0
  let goes = 0
  let frame = 0
  let last = 0
  const draw = () => {
    if (!on) return
    const { w, h, horizon, drop, lens, far, square } = view
    const { k } = on.box
    const dips = dipsOf(
      masses.map((mass, i) => ({ ...mass, weight: mass.weight * (1 + BELOW.hovered.more * (pressed[i] ?? 0)) })),
      view
    )
    const at = (x, z) => [w / 2 + (x / z) * lens, horizon + (lens * (1 + sunkAt(x, z, dips, far))) / z]
    /* the spot of the sheet the light is on */
    const [lightZ, reach] = [lens / Math.max(1, spot.y - horizon), BELOW.light.reach * square]
    const lightX = ((spot.x - w / 2) * lightZ) / lens
    const litAt = (x, z) => smoothstep(reach, 0, Math.hypot(x - lightX, z - lightZ)) ** 2
    /** a line through `spots` of the sheet, as strong as `share` of its ink; and over it what the pointer lights */
    const line = (spots, share) => {
      const points = spots.map(([x, z]) => at(x, z))
      c.globalAlpha = ink * share
      c.beginPath()
      for (const [n, [x, y]] of points.entries()) c[n ? 'lineTo' : 'moveTo'](x, y)
      c.stroke()
      if (!lit) return
      for (let n = 1; n < spots.length; n++) {
        const bright = litAt((spots[n][0] + spots[n - 1][0]) / 2, (spots[n][1] + spots[n - 1][1]) / 2)
        if (bright < 0.01) continue
        c.globalAlpha = BELOW.light.strength * bright * lit * share
        c.beginPath()
        c.moveTo(...points[n - 1])
        c.lineTo(...points[n])
        c.stroke()
      }
    }
    c.setTransform(k, 0, 0, k, 0, 0)
    c.globalAlpha = 1
    c.globalCompositeOperation = 'source-over'
    c.clearRect(0, 0, w, h)
    c.strokeStyle = on.color
    c.lineWidth = 1 / k
    const scheme = on.dark ? 0 : 1
    const ink = FABRIC.ink[scheme] * FABRIC.share * BELOW.ink[scheme]
    const near = BELOW.lens / 1.25
    /* what lies aside is as wide as the hero at the horizon's end */
    const half = w / 2 / lens
    /* the lines across, each with its own strength, by how close the next one is */
    const [none, whole] = BELOW.apart
    /* far off only every second line is left, and then every fourth, each gone before it would crowd */
    for (let n = Math.ceil(near / square), step = 1; n * square < lens; n += step) {
      const z = n * square
      const gap = (lens * square) / z ** 2
      while (gap * step < none) step *= 2
      if (n % step !== 0) n += step - (n % step)
      const alone = Math.min(n & -n, 64)
      if (step > 64) break
      const wide = half * z + 1
      const stride = (8 * z) / lens
      line(
        Array.from({ length: Math.ceil((2 * wide) / stride) + 1 }, (_, i) => [i * stride - wide, z]),
        smoothstep(none, whole, gap * alone)
      )
    }
    /* and those that run to the horizon */
    const run = []
    for (let z = near; z < lens / 1.5; z *= z < far * 3 ? 1.022 : 1.2) run.push(z)
    const count = Math.ceil(w / 2 / (drop * 0.06) / square)
    for (let n = -count; n <= count; n++)
      line(
        run.map((z) => [n * square, z]),
        1
      )
    /* the shadow lies in the dip: it takes light off a dark sheet, and is ink on a light one */
    c.globalCompositeOperation = on.dark ? 'destination-out' : 'source-over'
    for (const { x, wide, weight } of dips) {
      const [px, py] = at(x, far)
      const r = wide * BELOW.shadow.reach * (lens / far)
      c.save()
      c.translate(px, py)
      c.scale(1, 1 / far + 0.06)
      const soft = c.createRadialGradient(0, 0, 0, 0, 0, r)
      for (const s of [0, 0.25, 0.5, 0.75, 1]) soft.addColorStop(s, on.tint(smoothstep(1, 0, s)))
      c.globalAlpha = Math.min(1, BELOW.shadow.strength[on.dark ? 0 : 1] * weight)
      c.fillStyle = soft
      c.fillRect(-r, -r, 2 * r, 2 * r)
      c.restore()
    }
    /* its fades: up into the sky, to the foot and to the sides */
    c.globalAlpha = 1
    c.globalCompositeOperation = 'destination-in'
    const sky = c.createLinearGradient(0, horizon, 0, horizon + drop * BELOW.comes)
    for (let s = 0; s <= 1; s += 0.125) sky.addColorStop(s, on.tint(smoothstep(0.16, 1, s) ** 1.2))
    c.fillStyle = sky
    c.fillRect(0, 0, w, h)
    const { foot, side } = BELOW.fades
    const down = c.createLinearGradient(0, horizon + drop * foot[0], 0, horizon + drop * foot[1])
    const across = c.createLinearGradient(0, 0, w, 0)
    for (let s = 0; s <= 1; s += 0.125) {
      const seen = on.tint(smoothstep(1, 0, s))
      down.addColorStop(s, seen)
      for (const way of [-1, 1]) across.addColorStop(0.5 + (way * lerp(side, 1, s)) / 2, seen)
    }
    for (const fade of [down, across]) {
      c.fillStyle = fade
      c.fillRect(0, 0, w, h)
    }
    c.globalCompositeOperation = 'source-over'
  }

  /** towards `goal`, softly; there once it is near */
  const near = (now, goal, dt, takes, enough) => {
    const next = lerp(now, goal, 1 - Math.exp(-dt / takes))
    return Math.abs(goal - next) < enough ? goal : next
  }
  const tick = (now) => {
    frame = 0
    const dt = last ? Math.min(now - last, 60) / 1000 : 1 / 60
    last = now
    pressed = masses.map((_, i) => near(pressed[i] ?? 0, i === over ? 1 : 0, dt, BELOW.hovered.takes, 0.004))
    lit = near(lit, goes, dt, BELOW.light.takes, 0.01)
    draw()
    if (lit !== goes || pressed.some((v, i) => v !== (i === over ? 1 : 0))) frame = requestAnimationFrame(tick)
    else last = 0
  }
  const run = () => {
    if (!frame && !still) frame = requestAnimationFrame(tick)
  }

  return {
    /** Lays it, for a size and a theme: `rests` is what hangs over it in the end, `masses` what does now.
     * @param {{ box: { w: number, h: number, k: number }, rests: readonly Mass[], masses: readonly Mass[], color: string,
     *   tint: (share: number) => string, dark: boolean }} sheet */
    lay: (sheet) => {
      on = sheet
      view = viewOf({ ...sheet.box, ...lowestOf(sheet.rests) })
      masses = sheet.masses
      draw()
    },
    /** What hangs over it now. */
    weigh: (/** @type {readonly Mass[]} */ now) => {
      masses = now
      if (!frame) draw()
    },
    /** The hexagon that is pointed at or focused, or -1. */
    lean: (/** @type {number} */ which) => {
      if (still || which === over) return
      over = which
      run()
    },
    /** Where the pointer is, in the sheet's box, or null when it is gone: the lines round it take light, and over the horizon
     * those right under it do, less the higher it is. */
    point: (/** @type {{ x: number, y: number } | null} */ to) => {
      if (still) return
      const { horizon, drop } = view
      goes = to ? smoothstep(horizon - BELOW.light.high * drop, horizon, to.y) : 0
      if (goes && to) spot = { x: to.x, y: Math.max(to.y, horizon + drop * BELOW.under) }
      if (goes || lit) run()
    },
    dispose: () => cancelAnimationFrame(frame)
  }
}
