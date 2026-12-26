import {
  containerColor,
  ENGRAVING_FIRE,
  ENGRAVING_LIT,
  ENGRAVING_STROKES,
  lerp,
  materialSheet,
  onSurfaceChange,
  pageMaterial
} from '@vinaya/ui'
import { hexagon, outside, TALL } from '../hero-spec/hexagon'
import { COLORS, CORNER, FIRE, LIGHT_FROM, MACHINE, METAL, OWN } from '../hero-spec/metal'
import { strokesOf } from './tiles-letters'
import {
  breakAt,
  clamp,
  CUT_FROM,
  halfTurn,
  layOut,
  move,
  PIECE_MIDDLES,
  PIECES,
  raisedAt,
  seg,
  smooth
} from './tiles-place'
import { relight } from './tiles-carve'
import { CREST_MARKS, OPENING_MARKS } from './tiles-marks'
import { timesOf } from './tiles-timing'
import { ALIGHT, CUTTING, ENGRAVING, HOVER, LIT, SHAPE, TIMING } from './tiles-tokens'

/* Hexagon tiles of the page's own metal, drawn on one canvas, that one fire runs through in order. It comes in at a tile's
   left side, splits, and runs round both ways while it cuts the tile's word into the metal; where the two flames meet,
   on the right side, the word is already a cold black engraving, and the fire leaves as a spark for the next tile. The
   groove burns as the word does: what the flames have passed cools after them into a cut, so nothing glows on a tile the
   fire has left. Round the last tile it stays alight for a moment, and then goes black too. What the tiles say and how the
   fire behaves at either end is the caller's (`TilesConfig`); everything they are made of is in tiles-tokens.js. It plays
   once, and after it only a tile that is pointed at or focused is drawn again: all that is cut into it glows.

   With an opening, the tiles start as one large hexagon with a mark cut into it, which breaks into them.

   Everything is measured in the stage's own units, from its middle. */

/**
 * What stands under a tile's word.
 * @typedef {{ kind: 'none' } | { kind: 'check', text?: string, after?: boolean } | { kind: 'code', text: string } | { kind: 'branch' } | { kind: 'engraving', engraving: import('@vinaya/ui').Engraving }} TileDetail
 *   `check`: a check that draws itself, beside its text when it has one, or `after` it. `code`: typed, then checked.
 *   `branch`: a branch leaves main, comes back, and is marked merged. `engraving`: one of the site's icons, cut into the
 *   metal by the fire as the word is.
 *
 * @typedef {object} Tile
 * @property {string} word cut into the metal by the fire
 * @property {string} [label] a small quiet line under the word, over the detail when there is one
 * @property {TileDetail} [detail]
 * @property {import('./tiles-marks').CrestMark} [crest] a page's own mark, or the factory's, cut large over the word
 * @property {number} [from] which way the fire comes to it, as an angle: from the left without one
 * @property {{ href: string, name: string }} [link] where it leads, and what that is called (TilesStage.tsx)
 * @property {boolean | string} [planned] not there yet. The fire runs through it and cuts its word like any other, but
 *   under its detail a small engraved mark says so ("Planned", or the words given)
 *
 * @typedef {{ x: number, y: number, width: number, height: number }} TileRect in CSS pixels, from the canvas's corner
 *
 * @typedef {{ middles: [number, number][], scale: number, k: number }} TilesFrame each tile's middle in the picture, in its
 *   own pixels, and how many of those, and of CSS's, a unit is
 *
 * @typedef {object} TilesConfig
 * @property {Tile[]} tiles one row of them, at every width
 * @property {{ mark: import('./tiles-marks').OpeningMark }} [opening] start as one hexagon, with this mark cut into it, that
 *   breaks into the tiles. It breaks in four, so only with four tiles
 * @property {boolean} [enters] the fire comes in from the stage's left edge; otherwise it starts at the first tile
 * @property {boolean} [together] the fire cuts every tile at once, and none of it is seen on its way to them
 * @property {number} [apart] how far apart the tiles stand, in the stage's units, when not as the tokens have it
 * @property {{ labels: string[], larger: number }} [beside] the labels of tiles that another scene draws beside these, and how many
 *   times larger than theirs these are: all show their labels, or none does
 */

const TAU = Math.PI * 2
const out3 = (k) => 1 - (1 - k) ** 3

/* ── shapes ── */
/** when each corner lets go: the rim first and the inner corners last, so the joint runs inwards */
const LET_GO_A = [1, 0.6, 0, 1, 0.15, 0]
const LET_GO_B = [0, 0.6, 1, 0, 1, 1]
const LET_GO = [LET_GO_A, LET_GO_B, halfTurn(LET_GO_B), halfTurn(LET_GO_A)]
const BIG_CORNER = SHAPE.big * CORNER
const CORNER_A = [BIG_CORNER, 0, 0, 0, 0, 0]
const CORNER_B = [0, BIG_CORNER, BIG_CORNER, 0, 0, 0]
const CORNERS = [CORNER_A, CORNER_B, halfTurn(CORNER_B), halfTurn(CORNER_A)]
/** the first small give of each piece, away from the middle */
const GIVE = [
  [-1.5, -1.5],
  [1.4, -1.6],
  [-1.4, 1.6],
  [1.5, 1.5]
]
/** how many steps of a spot's cooling are told apart */
const HEATS = 63
const average = (...points) => [
  points.reduce((sum, p) => sum + p[0], 0) / points.length,
  points.reduce((sum, p) => sum + p[1], 0) / points.length
]

/** how far in the groove of a hexagon `w` wide lies, and how round its corners are for the hexagon's own */
const grooveIn = (w) => (METAL.groove.inset * w) / MACHINE.w
const GROOVE_ROUND = METAL.groove.corner / (CORNER * MACHINE.w)
/** how far from a corner its rounding begins, as `trace` takes it, for the radius it has */
const CUT = Math.tan(Math.PI / 6)

/** the same outline, `d` further in */
const inset = (points, d) => {
  const n = points.length
  const normals = points.map((p, i) => {
    const q = points[(i + 1) % n]
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1
    return [-(q[1] - p[1]) / l, (q[0] - p[0]) / l]
  })
  return points.map((p, i) => {
    const a = normals[(i + n - 1) % n]
    const b = normals[i]
    const k = Math.max(0.35, 1 + a[0] * b[0] + a[1] * b[1])
    return [p[0] + (d * (a[0] + b[0])) / k, p[1] + (d * (a[1] + b[1])) / k]
  })
}

/** an outline with rounded corners as the current path; `r` is one radius, or one for each corner */
const trace = (c, points, r, dx = 0, dy = 0) => {
  const n = points.length
  c.beginPath()
  for (let i = 0; i < n; i++) {
    const p = points[i]
    const a = points[(i + n - 1) % n]
    const b = points[(i + 1) % n]
    const radius = r[i] ?? r
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]) || 1
    const lb = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1
    const ma = Math.min(radius, la * 0.48) / la
    const mb = Math.min(radius, lb * 0.48) / lb
    const x = p[0] + (a[0] - p[0]) * ma + dx
    const y = p[1] + (a[1] - p[1]) * ma + dy
    if (i) c.lineTo(x, y)
    else c.moveTo(x, y)
    c.quadraticCurveTo(p[0] + dx, p[1] + dy, p[0] + (b[0] - p[0]) * mb + dx, p[1] + (b[1] - p[1]) * mb + dy)
  }
  c.closePath()
}

/** the place a flame has reached on a groove whose sides stand `a` from the middle, after `k` of its way from the middle
 * of the left side, over the top, to the middle of the right one. The other flame is its mirror image, under the foot. */
const flameAt = (k, a) => {
  const side = a * TALL
  const d = k * 3 * side
  if (d < side / 2) return [-a, -d]
  if (d < side * 1.5) {
    const u = d / side - 0.5
    return [a * (u - 1), (-side / 2) * (1 + u)]
  }
  if (d < side * 2.5) {
    const u = d / side - 1.5
    return [a * u, (-side / 2) * (2 - u)]
  }
  return [a, d - 3 * side]
}

/** how much of its way a flame has gone when it is `degrees` round from the middle of the left side, for every degree */
const WAY_ROUND = (() => {
  const way = new Float32Array(181).fill(1)
  let degrees = 0
  for (let n = 0; n <= 2000; n++) {
    const [x, y] = flameAt(n / 2000, 1)
    const at = 180 - (Math.atan2(-y, x) * 180) / Math.PI
    while (degrees <= 180 && at >= degrees) way[degrees++] = n / 2000
  }
  way[0] = 0
  return way
})()

/** the same for a whole turn: how much of the edge's length lies between the middle of its left side and `degrees` on,
 * clockwise */
const roundEdge = (degrees) => {
  const turn = ((degrees % 360) + 360) % 360
  return turn <= 180 ? WAY_ROUND[Math.round(turn)] / 2 : 1 - WAY_ROUND[Math.round(360 - turn)] / 2
}

/** `points` with their turns rounded */
const rounded = (points) => {
  let line = points
  for (let pass = 0; pass < 3 && line.length > 2; pass++)
    line = [
      line[0],
      ...line.slice(1).flatMap((q, i) => {
        const p = line[i]
        return [0.25, 0.75].map((k) => [lerp(p[0], q[0], k), lerp(p[1], q[1], k)])
      }),
      line[line.length - 1]
    ]
  return line
}
/** a way along `line`: how long it is, and the place `d` along it */
const wayAlong = (line) => {
  const lengths = line.slice(1).map((q, i) => Math.hypot(q[0] - line[i][0], q[1] - line[i][1]))
  const length = lengths.reduce((sum, l) => sum + l, 0)
  const at = (d) => {
    let left = clamp(d, 0, length)
    let i = 0
    while (i < lengths.length - 1 && left > lengths[i]) left -= lengths[i++]
    const k = lengths[i] ? left / lengths[i] : 0
    return [lerp(line[i][0], line[i + 1][0], k), lerp(line[i][1], line[i + 1][1], k)]
  }
  return { length, at }
}

/** a spare canvas `w` by `h` units at `k` pixels a unit, its origin in its middle; `read` when its pixels are asked for */
const spareCanvas = (w, h, k, read = false) => {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(w * k))
  canvas.height = Math.max(1, Math.ceil(h * k))
  const c = canvas.getContext('2d', { willReadFrequently: read })
  c.setTransform(k, 0, 0, k, canvas.width / 2, canvas.height / 2)
  return { canvas, c, w: canvas.width / k, h: canvas.height / k }
}
const wipe = ({ c, w, h }) => {
  c.globalCompositeOperation = 'source-over'
  c.globalAlpha = 1
  c.clearRect(-w, -h, 2 * w, 2 * h)
}
const flood = ({ c, w, h }, color) => {
  c.fillStyle = color
  c.fillRect(-w, -h, 2 * w, 2 * h)
}
/** the same, on whole pixels of `c`, so a picture as fine as `c` keeps all of its grain; for a `c` that is not turned */
const lay = (c, spare, x = 0, y = 0) => c.drawImage(spare.canvas, ...onPixels(c, spare, x, y))
const onPixels = (c, spare, x = 0, y = 0) => {
  const { a: k, e, f } = c.getTransform()
  const whole = (v, off) => (Math.round(v * k + off) - off) / k
  return [whole(x - spare.w / 2, e), whole(y - spare.h / 2, f), spare.canvas.width / k, spare.canvas.height / k]
}
const stamp = (c, spare, x = 0, y = 0) => c.drawImage(spare.canvas, x - spare.w / 2, y - spare.h / 2, spare.w, spare.h)

/* ── the theme, and the grain ── */
const isDark = () => document.documentElement.dataset.theme === 'dark'
/** what the metal and all on it are drawn from: the page's scheme and its theme's colours, and its material */
const marks = () => {
  const root = document.documentElement
  const css = getComputedStyle(root)
  const names = [...Object.values(COLORS), '--success', '--chart-5', '--font-sans']
  return {
    look: [root.dataset.theme, ...names.map((name) => css.getPropertyValue(name))].join(' '),
    material: pageMaterial()
  }
}
const same = (a, b) => a.look === b.look && a.material === b.material

/* The palette, read where `host` stands. Each colour is a function of its opacity. */
export function readPalette(host) {
  const probe = document.createElement('span')
  probe.hidden = true
  host.append(probe)
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const read = (color) => {
    probe.style.color = color
    pixel.clearRect(0, 0, 1, 1)
    pixel.fillStyle = getComputedStyle(probe).color
    pixel.fillRect(0, 0, 1, 1)
    return [...pixel.getImageData(0, 0, 1, 1).data.slice(0, 3)]
  }
  const mix = (a, b, k) => a.map((v, i) => Math.round(lerp(v, b[i], k)))
  const dark = isDark()
  const scheme = ([onDark, onLight]) => (dark ? onDark : onLight)
  const [ink, page, card, fire] = [COLORS.ink, COLORS.page, COLORS.card, COLORS.fire].map((name) =>
    read(`var(${name})`)
  )
  const good = read('var(--success)')
  const merged = read('var(--chart-5)')
  const metal = dark ? read(`var(${COLORS.metal})`) : read(containerColor(host))
  const shade = dark ? page.map((v) => Math.round(v * METAL.shadeDepth)) : ink
  const light = dark ? ink : card
  const pale = mix(fire, light, FIRE.pale)
  const gold = read(ENGRAVING_FIRE.bright)
  /* the fire that cuts the metal, from white-hot to the last red before it is black: engraved-mark.tsx's own colours */
  const cutting = {
    core: mix(light, gold, dark ? 0.3 : 0.55),
    gold,
    flame: read(ENGRAVING_FIRE.flame),
    coal: read(ENGRAVING_FIRE.ember)
  }
  probe.remove()
  const tone =
    (rgb, strength = 1) =>
    (alpha = 1) =>
      `rgb(${rgb.join(' ')} / ${Math.min(1, alpha * strength)})`
  const css = getComputedStyle(host)
  return {
    dark,
    scheme,
    fireRgb: fire,
    ink: tone(ink),
    light: tone(light),
    /* light on the lip of a cut, and the dark in it, each as strong as the scheme takes it */
    lip: tone(light, scheme(METAL.groove.lipStrength)),
    /* the light on a tile pointed at, which only a light plate takes */
    pointed: tone(fire, HOVER.strength),
    shade: tone(shade, scheme(METAL.shadeStrength)),
    cut: tone(shade),
    metal: tone(metal),
    /* the floor of a lit cut in a dark plate */
    bare: tone(mix(metal, ink, ENGRAVING_LIT.dark.floor)),
    wall: tone(mix(metal, shade, dark ? 0.5 : 0.3)),
    wallLow: tone(mix(metal, shade, dark ? 0.8 : 0.5)),
    /* the fire, from what is left of it to the white-hot of its head */
    ember: tone(mix([0, 0, 0], fire, scheme(FIRE.ember))),
    fire: tone(fire),
    hot: tone(mix(fire, pale, FIRE.hot)),
    head: tone(mix(fire, pale, 0.8)),
    cutting,
    /* the lit details, as the homepage's display has them on a dark page; on light metal, the theme's own */
    good: tone(dark ? mix(good, ink, 0.34) : good, scheme(LIT.sign)),
    merged: tone(dark ? mix(mix(page, merged, LIT.sign[0]), ink, 0.1) : merged),
    onMerged: tone(dark ? ink : card),
    sans: css.getPropertyValue('--font-sans').trim() || 'sans-serif',
    mono: css.getPropertyValue('--font-mono').trim() || 'monospace'
  }
}

const loadImage = (src) =>
  new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(`tiles: could not load ${src}`))
    image.src = src
  })

/** The grain of the material the page is made of now, and how large, in CSS pixels, it is laid side by side. None for a flat
 * one. */
async function loadGrain(host) {
  const sheet = materialSheet(host)
  const image = sheet && (await loadImage(sheet.url).catch(() => null))
  if (!image) return null
  const [w, h] = sheet.size ?? [image.naturalWidth, image.naturalHeight]
  return { image, w, h }
}

/** how much of the grain the hexagons show, all of them on their way from the opening to the row too */
const GRAINED = { w: 600, h: 400 }

const FONT_WAIT_MS = 1200
/** the longest the first picture rests while the run is made ready */
const WARM_MS = 600
const loadFonts = ({ sans, mono }) =>
  Promise.race([
    new Promise((resolve) => setTimeout(resolve, FONT_WAIT_MS)),
    Promise.all(
      [`500 20px ${sans}`, `400 20px ${sans}`, `500 20px ${mono}`].map((font) => document.fonts.load(font))
    ).catch(() => null)
  ])

/** a check that draws itself, `q` from 0 to 1 */
const check = (c, x, y, k, color, width, q) => {
  if (q <= 0) return
  const down = Math.min(1, q / 0.35)
  const up = clamp((q - 0.35) / 0.65)
  c.beginPath()
  c.moveTo(x - 3.1 * k, y + 0.2 * k)
  c.lineTo(x - 3.1 * k + 2.2 * k * down, y + 0.2 * k + 2.3 * k * down)
  if (up > 0) c.lineTo(x - 0.9 * k + 4.2 * k * up, y + 2.5 * k - 4.7 * k * up)
  c.strokeStyle = color
  c.lineWidth = width
  c.lineCap = 'round'
  c.lineJoin = 'round'
  c.stroke()
}

/* ── where the tiles stand, and when ── */
/** where each tile stands on a canvas `width` by `height` in CSS pixels, for a page to lay its links over them */
export function tileRects(
  /** @type {TilesConfig} */ config,
  /** @type {number} */ width,
  /** @type {number} */ height
) {
  const count = config.tiles.length
  const place = layOut(count, width, height, Boolean(config.opening) && count === PIECES.length, config.apart)
  const { k } = place
  const [w, h] = [place.w * k, place.w * TALL * k]
  return place.at.map(([x, y]) => ({
    x: width / 2 + x * k - w / 2,
    y: (SHAPE.room / 2 + y) * k - h / 2,
    width: w,
    height: h
  }))
}

/**
 * Plays the scene on `canvas` once it is on screen, from its first picture. `host` is where the theme is read.
 * `onShown` is called when the canvas first shows a picture, and `onPlaced` with each tile's rectangle then and whenever
 * the canvas changes size. `faceless` leaves the metal's own face out, for a still picture that is laid over
 * the page's. The fire waits `wait` milliseconds at least, while the first picture comes in. `onSettled` is called once, when the tiles have reached their places, and `onReady`
 * each time one more tile is finished, with a yes or no for every tile: all that is cut into it is there, and cold. `freezeAt`, in seconds, draws that moment and nothing else.
 * A `driven` scene has no clock of its own: it stands at its start, or at `freezeAt`, until it is told where to be (`seek`),
 * and `onWarm` is called when it is ready to run and its `wait` is over. `onFrame` is called with every picture drawn, and
 * where in it the tiles are, for whoever shows the canvas somewhere else.
 * `onMoment` is told the scene's time with each picture that shows a new one, for what moves with the tiles behind them.
 *
 * @param {{ canvas: HTMLCanvasElement, host: HTMLElement, config: TilesConfig, freezeAt?: number | null, wait?: number, faceless?: boolean, onShown?: () => void, onPlaced?: (rects: TileRect[]) => void, onSettled?: () => void, onReady?: (ready: boolean[]) => void, driven?: boolean, onWarm?: () => void, onFrame?: (frame: TilesFrame) => void, onMoment?: (T: number) => void }} options
 */
export function mountTiles({
  canvas,
  host,
  config,
  freezeAt = null,
  wait = 0,
  faceless = false,
  onShown,
  onPlaced,
  onSettled,
  onReady,
  driven = false,
  onWarm,
  onFrame,
  onMoment
}) {
  const screen = canvas.getContext('2d')
  const count = config.tiles.length
  const opening = Boolean(config.opening) && count === PIECES.length
  const carried = config.opening && OPENING_MARKS[config.opening.mark]
  const story = { ...config, opening: opening ? config.opening : undefined }
  /* one tile with a label and a detail sets every tile's lines, so the words stand level along the row */
  const stacked = config.tiles.some(({ label, detail }) => label && (detail?.kind ?? 'none') !== 'none')
  const earliest = performance.now() + wait
  let disposed = false
  let stop = () => {}
  let point = () => {}
  let focus = () => {}
  let seek = () => {}

  const start = async () => {
    const started = marks()
    let ink = readPalette(host)
    let [grain] = await Promise.all([loadGrain(host), loadFonts(ink)])
    if (disposed) return

    /* ── the metal ── */
    const sideOf = (c, points, r, depth) => {
      const y = points.map((p) => p[1])
      const g = c.createLinearGradient(0, Math.min(...y), 0, Math.max(...y))
      g.addColorStop(0, ink.wall())
      g.addColorStop(1, ink.wallLow())
      c.fillStyle = g
      trace(c, points, r, 0, depth)
      c.fill()
      trace(c, points, r, 0, depth / 2)
      c.fill()
    }
    /** The material's grain as large as on the rest of the page, laid once for all a hexagon can show of it, wherever it
     * stands: laid again for each picture it would be the slowest thing in it. */
    let grained = null
    const layGrain = () => {
      grained = null
      if (!grain) return
      const { x: aside, y: down } = OWN.grain.tiles
      const { image, w, h } = grain
      grained = spareCanvas(GRAINED.w, GRAINED.h, scale)
      const pattern = grained.c.createPattern(image, 'repeat')
      pattern.setTransform(
        new DOMMatrix()
          .translate(-(w / 2 + aside) / place.k, -(h / 2 + down) / place.k)
          .scale(w / image.naturalWidth / place.k, h / image.naturalHeight / place.k)
      )
      flood(grained, pattern)
    }
    /** a hexagon `w` wide about `x`, `y`: the box its light falls across */
    const faceOf = (c, points, r, [x, y, w], cut) => {
      const { light, plate } = METAL
      const h = w * TALL
      c.save()
      trace(c, points, r)
      c.clip()
      if (faceless) {
        c.save()
        c.globalCompositeOperation = 'destination-out'
        c.fillRect(x - w, y - h, 2 * w, 2 * h)
        c.restore()
      } else {
        c.fillStyle = ink.metal()
        c.fillRect(x - w, y - h, 2 * w, 2 * h)
        /* `cut` is where the middle of this hexagon's part of the grain lies */
        if (grained) {
          const [left, top, wide, high] = onPixels(c, grained, ...cut)
          c.drawImage(grained.canvas, left, top + ink.scheme(METAL.softened) / c.getTransform().a, wide, high)
        }
      }
      const at = ink.dark ? light : plate
      c.translate(x + at.x * w, y + at.y * h)
      c.scale(at.rx * w, at.ry * h)
      if (!faceless && !ink.dark) {
        /* a flat container has no light either */
        const g = c.createRadialGradient(0, 0, 0, 0, 0, 1)
        g.addColorStop(plate.from, ink.ink(0))
        g.addColorStop(1, ink.ink(grain ? plate.ink : 0))
        c.fillStyle = g
        c.fillRect(-4, -4, 8, 8)
      } else if (!faceless) {
        const g = c.createRadialGradient(0, 0, 0, 0, 0, light.end)
        for (const k of [0, 0.25, 0.5, 0.75, 1])
          g.addColorStop(k, ink.light(grain ? ink.scheme(light.strength) * (1 - smooth(k)) : 0))
        c.fillStyle = g
        c.fillRect(-2, -2, 4, 4)
      }
      c.restore()
    }
    /** For an outline of straight sides about its own middle: a stroke's colour, side by side, by which way each faces, one
     * turning into the next round the corner between them. */
    const roundSides = (c, points) => {
      const [mx, my] = average(...points)
      const turn = 0.012
      const angles = points.map(([x, y]) => Math.atan2(y - my, x - mx))
      const from = angles[0]
      return (color) => {
        const g = c.createConicGradient(from, mx, my)
        points.forEach((p, i) => {
          const q = points[(i + 1) % points.length]
          const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1
          const shade = color([(q[1] - p[1]) / l, -(q[0] - p[0]) / l])
          const [a, b] = [angles[i], angles[i + 1] ?? from + TAU].map((v) => (((v - from) % TAU) + TAU) % TAU)
          const [start, end] = [a / TAU + turn / 2, (b || TAU) / TAU - turn / 2]
          if (end <= start) return
          g.addColorStop(start, shade)
          g.addColorStop(end, shade)
        })
        return g
      }
    }
    /** the broken edge that takes the light, and the groove inside it; `fine` is one pixel of the homepage's machine */
    const rimOf = (c, points, r, [, , w], fine) => {
      const { edge, groove, plate } = METAL
      const round = roundSides(c, points)
      c.save()
      trace(c, points, r)
      c.clip()
      c.strokeStyle = round(([nx, ny]) => {
        const lit = nx * LIGHT_FROM[0] + ny * LIGHT_FROM[1]
        if (!ink.dark) return ink.ink(plate.edge.round + plate.edge.away * Math.max(-lit, 0))
        return ink.light(edge.round + edge.towards * Math.max(lit, 0) + edge.near * Math.max(ny, 0))
      })
      c.lineWidth = 2 * edge.width * fine
      c.stroke()
      if (ink.dark) {
        trace(c, inset(points, (edge.width + edge.line) * fine), r)
        c.strokeStyle = round(([nx, ny]) =>
          ink.light(edge.lineRound + edge.lineTowards * Math.max(nx * LIGHT_FROM[0] + ny * LIGHT_FROM[1], 0))
        )
        c.lineWidth = 2 * edge.line * fine
        c.stroke()
      }
      c.restore()
      const line = inset(points, grooveIn(w))
      const rounding = GROOVE_ROUND * CUT
      const corner = r.map ? r.map((v) => v * rounding) : r * rounding
      c.lineWidth = groove.width * fine
      trace(c, line, corner, groove.lipX * fine, groove.lipY * fine)
      c.strokeStyle = ink.lip(groove.lip)
      c.stroke()
      trace(c, line, corner)
      c.strokeStyle = ink.shade(groove.dark)
      c.stroke()
    }

    /* ── the cut ── */
    /** A shape cut into the metal, `draw(c, color)` drawing it, `depth` deep and its floor as dark as `floor`. Each part is
     * drawn whole and then laid on, so strokes that cross stay one shape. */
    const engrave = (w, h, k, depth, draw, floor) => {
      const { blur, wallX, wallY, wall: wallDark } = ENGRAVING
      const [cut, wall] = [0, 1].map(() => spareCanvas(w, h, k))
      const lay = (alpha) => {
        cut.c.globalAlpha = ink.scheme(alpha)
        stamp(cut.c, wall)
      }
      draw(wall.c, ink.cut(), 0, 0)
      lay(floor)
      /* what the light does not reach: the shape, less a soft copy of itself further from the light */
      wall.c.globalCompositeOperation = 'destination-out'
      wall.c.shadowColor = ink.cut()
      wall.c.shadowBlur = 2 * depth * blur * k
      wall.c.shadowOffsetX = (depth * wallX + 2 * w) * k
      wall.c.shadowOffsetY = depth * wallY * k
      draw(wall.c, ink.cut(), -2 * w, 0)
      lay(wallDark)
      return cut
    }
    /** a drawing to be cut, `side` large, its lines no thinner than `least` */
    const drawingOf = ({ size, strokes }, side, least = 0) => {
      const paths = strokes.map(({ d, width, shape }) => ({ path: new Path2D(shape ?? d), width, shape }))
      const thin = Math.min(...strokes.filter(({ shape }) => !shape).map(({ width }) => width))
      const wider = Math.max(1, (least * size) / (side * thin))
      return (c, color, dx, dy) => {
        c.save()
        c.translate(dx, dy)
        c.scale(side / size, side / size)
        c.translate(-size / 2, -size / 2)
        c.fillStyle = color
        c.strokeStyle = color
        c.lineJoin = 'round'
        for (const { path, width, shape } of paths) {
          c.lineWidth = width * wider
          if (shape) c.fill(path)
          else c.stroke(path)
        }
        c.restore()
      }
    }

    /** What the fire is to cut, `w` by `h` with strokes about `em` large: its engraving, and the fire's way through it.
     * `parts` are its pieces, each with the strokes that run it, `line` their points and when in the whole cut (0 to 1) each
     * is reached, and `covers` or `draw` saying which of the shape is that piece's. Every spot of the shape burns when the
     * head passes the point of its own strokes nearest to it, so what is cut and what burns are the same metal, however
     * wide the shape is. */
    const forge = (w, h, k, em, parts, draw, depth, floor = ENGRAVING.letterFloor) => {
      const deep = Math.max(depth, SHAPE.least.depth / place.k)
      const cut = engrave(w, h, k, deep, draw, floor)
      const track = parts.flatMap(({ line }) => line).sort((a, b) => a.at - b.at)
      const relit = () =>
        relight({
          spare: () => spareCanvas(w, h, k),
          draw,
          depth: Math.max(deep, em * ENGRAVING_LIT.mark),
          k,
          pixel: 1 / place.k,
          ink
        })
      return {
        w,
        h,
        em,
        track,
        cut,
        spots: null,
        map: () => mapHeat({ w, h, em, parts, draw, cut }, k),
        lit: null,
        relit
      }
    }
    /** when the fire reaches each spot of a shape, and how fast that spot cools: the metal does not cool evenly */
    const mapHeat = ({ w, h, em, parts, draw, cut }, k) => {
      const live = spareCanvas(w, h, k)
      const { width, height } = live.canvas
      const solid = (paint) => {
        const spare = spareCanvas(w, h, k, true)
        paint(spare.c, ink.cut(), 0, 0)
        return spare.c.getImageData(0, 0, width, height).data
      }
      const whole = solid(draw)
      const reached = new Float32Array(width * height).fill(2)
      const off = new Float32Array(width * height)
      for (const { line, covers, draw: piece } of parts) {
        const own = piece ? solid(piece) : whole
        const [left, right] = (covers ?? [-w, w]).map((x) => clamp(Math.round(x * k + width / 2), 0, width))
        for (let j = 0; j < height; j++)
          for (let i = left; i < right; i++) {
            const n = j * width + i
            if (!own[n * 4 + 3]) continue
            const x = (i + 0.5 - width / 2) / k
            const y = (j + 0.5 - height / 2) / k
            let near = Number.POSITIVE_INFINITY
            for (const p of line) near = Math.min(near, (p.x - x) ** 2 + (p.y - y) ** 2)
            /* of the points about as near as the nearest, the first one the fire comes to, and from it to right beside the
               spot */
            const within = (Math.sqrt(near) + em * CUTTING.reach) ** 2
            const first = line.find((p) => (p.x - x) ** 2 + (p.y - y) ** 2 <= within)
            const at = clamp(first.at + (x - first.x) * first.vx + (y - first.y) * first.vy, first.from, first.to)
            if (at >= reached[n]) continue
            reached[n] = at
            off[n] = Math.sqrt(near) / em
          }
      }
      const cold = cut.c.getImageData(0, 0, width, height).data
      const at = []
      for (let n = 0; n < reached.length; n++) if (whole[n * 4 + 3]) at.push(n)
      const uneven = at.map((n) => {
        const [x, y] = [n % width, Math.floor(n / width)].map((v) => v / (k * em * CUTTING.torn))
        const wave = Math.sin(x + 1.5 * Math.sin(y * 1.3)) + Math.sin(y * 1.7 + x * 0.6)
        return 1 + (CUTTING.uneven * wave) / 2
      })
      return { live, picture: live.c.createImageData(width, height), at, reached, off, uneven, whole, cold }
    }
    /** a way as the fire runs it from `from` on, `lasts` long: a point every `step`, when it is reached, and how that
     * changes from there on (`vx`, `vy`) */
    const runOf = ({ length, at }, from, lasts, step) => {
      const n = Math.max(1, Math.ceil(length / step))
      return Array.from({ length: n + 1 }, (_, i) => {
        const [x, y] = at((length * i) / n)
        const [a, b] = [Math.max(0, i - 1), Math.min(n, i + 1)].map((v) => at((length * v) / n))
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
        const pace = lasts / (length * (Math.hypot(dx, dy) || 1) || 1)
        return { x, y, at: from + (lasts * i) / n, vx: dx * pace, vy: dy * pace, from, to: from + lasts }
      })
    }
    /** lettering, `em` large: one head goes through it as a hand does, at one speed, letter by letter */
    const forgeWord = (word, em, k, label = false) => {
      const font = `500 ${em}px ${ink.sans}`
      screen.save()
      screen.setTransform(1, 0, 0, 1, 0, 0)
      screen.font = font
      screen.textAlign = 'left'
      const width = screen.measureText(word).width
      const letters = []
      for (let i = 0; i < word.length; i++) {
        const m = screen.measureText(word[i])
        const x = screen.measureText(word.slice(0, i + 1)).width - m.width - width / 2
        const [left, right] = [x - m.actualBoundingBoxLeft, x + m.actualBoundingBoxRight]
        const [foot, head] = [m.actualBoundingBoxDescent, -m.actualBoundingBoxAscent]
        if (right <= left) continue
        const ways = strokesOf(word[i]).map(({ points, round }) => {
          const line = points.map(([px, py]) => [lerp(left, right, px), lerp(foot, head, py) + em * 0.35])
          return wayAlong(round ? rounded(line) : line)
        })
        letters.push({ left, right, ways })
      }
      screen.restore()
      const whole = letters.flatMap(({ ways }) => ways).reduce((sum, { length }) => sum + length, 0)
      let gone = 0
      const parts = letters.map(({ left, right, ways }, i) => ({
        covers: [
          i ? (letters[i - 1].right + left) / 2 : Number.NEGATIVE_INFINITY,
          i < letters.length - 1 ? (right + letters[i + 1].left) / 2 : Number.POSITIVE_INFINITY
        ],
        line: ways.flatMap((way) => {
          const from = gone / whole
          gone += way.length
          return runOf(way, from, way.length / whole, em * 0.06)
        })
      }))
      const draw = (c, color, dx, dy) => {
        c.font = font
        c.textAlign = 'center'
        c.fillStyle = color
        c.fillText(word, dx, dy + em * 0.35)
      }
      return forge(
        width + em * 1.6,
        em * 2.4,
        k,
        em,
        parts,
        draw,
        em * (label ? ENGRAVING.labelDepth : ENGRAVING.wordDepth),
        label ? ENGRAVING.labelFloor : undefined
      )
    }
    /** one of the site's engravings, `side` large, its lines no thinner than `least`, cut on its own strokes and beats */
    const forgeIcon = (icon, side, k, least, floor) => {
      const whole = Math.max(...icon.strokes.map(({ delay, duration }) => delay + duration)) || 1
      const parts = icon.strokes.map((stroke) => {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
        path.setAttribute('d', stroke.d)
        const length = path.getTotalLength()
        const line = Array.from({ length: 41 }, (_, n) => {
          const { x, y } = path.getPointAtLength((length * n) / 40)
          return [x, y].map((v) => (v / icon.size - 0.5) * side)
        })
        return {
          line: runOf(wayAlong(line), stroke.delay / whole, stroke.duration / whole, side * 0.04),
          draw: drawingOf({ ...icon, strokes: [stroke] }, side, least)
        }
      })
      const depth = ((icon.depth ?? icon.size * ENGRAVING.depth) / icon.size) * side
      return forge(
        side * 1.4,
        side * 1.4,
        k,
        side * ENGRAVING_STROKES,
        parts,
        drawingOf(icon, side, least),
        depth,
        floor
      )
    }

    /** the groove of a hexagon as a cut like any other, for when the fire has been through it */
    const engraveGroove = (points, r, fine, k, floor = ENGRAVING.groove.floor) => {
      const line = inset(points, grooveIn(2 * points[2][0]))
      const [w, h] = [2 * points[2][0] + 8, 2 * points[4][1] + 8]
      const draw = (c, color, dx, dy) => {
        trace(c, line, r * GROOVE_ROUND * CUT, dx, dy)
        c.strokeStyle = color
        c.lineWidth = ENGRAVING.groove.width * fine
        c.stroke()
      }
      const depth = Math.max(ENGRAVING.groove.depth * fine, SHAPE.least.depth / place.k)
      return engrave(w, h, k, depth, draw, floor)
    }

    /* ── the fire in the groove ── */
    /** How a full groove's light falls on a hexagon `w` wide, as the homepage's machine throws it, for each spot: what the
     * brushing catches, what it does not, and how much of the spot is metal. One hexagon's is every hexagon's of its size. */
    let falls = new Map()
    const fallOn = (w, fine, width, height) => {
      const known = falls.get(w)
      if (known) return known
      const { wash, rim, edge } = FIRE
      const r = w * CORNER
      const [caught, even] = [0, 1].map(() => new Float32Array(width * height))
      const metal = new Float32Array(width * height)
      for (let j = 0; j < height; j++)
        for (let i = 0; i < width; i++) {
          const n = j * width + i
          const x = ((i + 0.5) / width - 0.5) * (w + 2)
          const y = ((j + 0.5) / height - 0.5) * (w * TALL + 2)
          const out = outside(x, y, w / 2, r)
          if (out > 0) continue
          metal[n] = Math.min(1, -out)
          if (out > -METAL.edge.width * fine) {
            even[n] = edge
            continue
          }
          const g = outside(x, y, w / 2 - grooveIn(w), r * GROOVE_ROUND) * (MACHINE.w / w)
          caught[n] =
            Math.exp((-g * g) / wash.wide) * wash.wideStrength + Math.exp((-g * g) / wash.near) * wash.nearStrength
          even[n] = Math.exp(-Math.abs(g) / rim.reach) * rim.strength
        }
      const fall = { caught, even, metal }
      falls.set(w, fall)
      return fall
    }
    /** the light a full groove throws on a hexagon `w` wide, grain and all */
    const glowOf = (w, fine, cut) => {
      const glow = spareCanvas(w + 2, w * TALL + 2, Math.min(1.5, scale))
      const { width, height } = glow.canvas
      const picture = glow.c.createImageData(width, height)
      const { wash } = FIRE
      const strength = ink.scheme(FIRE.strength)
      const [red, green, blue] = ink.fireRgb
      const { caught, even, metal } = fallOn(w, fine, width, height)
      /* the grain where this glow falls, to catch its light */
      const under = spareCanvas(glow.w, glow.h, width / glow.w, true)
      if (grained) stamp(under.c, grained, ...cut)
      const { data } = under.c.getImageData(0, 0, width, height)
      for (let n = 0; n < metal.length; n++) {
        if (metal[n] === 0) continue
        const m = n * 4
        const brushed = (data[m + 3] / 255) * (data[m] / 255 - wash.middle)
        const taken = wash.plain + wash.caught * clamp(0.5 + brushed * wash.grain, 0, 1.8)
        picture.data[m] = red
        picture.data[m + 1] = green
        picture.data[m + 2] = blue
        picture.data[m + 3] = Math.min(1, (caught[n] * taken + even[n]) * strength) * metal[n] * 255
      }
      glow.c.putImageData(picture, 0, 0)
      return glow
    }
    /** a flame's colour in the groove: `level` is 1 at its head and dies away behind it */
    const flame = (level) => {
      const shown = smooth(seg(level, 0, 0.3))
      if (level > 0.93) return ink.head(shown)
      if (level > 0.7) return ink.hot(shown)
      return level > 0.35 ? ink.fire(shown) : ink.ember(shown)
    }
    /** Lights a groove: `line` is the fire in it, and `thrown` says how much light it throws, by how much of a turn from
     * the `from` angle on. */
    const lightGroove = (c, spare, glow, points, r, fine, { from, line, thrown }) => {
      const mask = spare.c.createConicGradient(from, 0, 0)
      for (let n = 0; n <= 40; n++) mask.addColorStop(n / 40, ink.cut(thrown(n / 40) ** 1.25))
      wipe(spare)
      stamp(spare.c, glow)
      spare.c.globalCompositeOperation = 'destination-in'
      flood(spare, mask)
      c.save()
      if (ink.dark) c.globalCompositeOperation = 'lighter'
      stamp(c, spare)
      c.restore()
      trace(c, inset(points, grooveIn(2 * points[2][0])), r * GROOVE_ROUND * CUT)
      c.strokeStyle = line
      c.lineWidth = FIRE.width * fine
      c.stroke()
    }
    /** how much of a flame's light has come where its head is `ahead` of a turn away: it runs before the head */
    const comes = (ahead) => smooth(clamp(1 - ahead / FIRE.lead))
    /** a flame's white-hot head */
    const spotAt = (c, x, y, size, alpha) => {
      if (alpha <= 0) return
      const g = c.createRadialGradient(x, y, 0, x, y, size)
      g.addColorStop(0, ink.head(0.9 * alpha))
      g.addColorStop(0.3, ink.hot(0.45 * alpha))
      g.addColorStop(1, ink.fire(0))
      c.fillStyle = g
      c.fillRect(x - size, y - size, 2 * size, 2 * size)
    }

    /* ── what the canvas's size settles ── */
    let place = layOut(count, SHAPE.big * 4, SHAPE.tall, opening, config.apart)
    /* whether there is room for the words of the details, or only for their marks */
    let worded = true
    let labelled = true
    let times = timesOf(story)
    let scale = 1
    let bigTile = null
    let bigGlow = null
    let mark = null
    let tiles = []
    let shadow = null
    let cutGroove = null
    let grooveWalls = null
    let spares = []
    let warmth = null
    let heats = []
    let outline = hexagon(place.w)
    const corner = () => place.w * CORNER
    const side = () => place.w * SHAPE.side
    const grooveAt = () => place.w / 2 - grooveIn(place.w)
    /** each tile keeps its own part of the grain */
    const sheetAt = (i) => [place.at[i][0] * -0.3, place.at[i][1] * -0.3]
    /** the metal itself, of the material the page is made of now */
    const finish = () => {
      layGrain()
      if (opening) {
        const { big } = SHAPE
        bigTile = spareCanvas(big + 8, big * TALL + 24, scale)
        sideOf(bigTile.c, hexagon(big), BIG_CORNER, big * SHAPE.side)
        faceOf(bigTile.c, hexagon(big), BIG_CORNER, [0, 0, big], [0, 0])
        bigGlow = glowOf(big, place.bigFine, [0, 0])
      }
      for (const [i, tile] of tiles.entries()) {
        const metal = spareCanvas(place.w + 8, place.w * TALL + 20, scale)
        const cut = sheetAt(i)
        sideOf(metal.c, outline, corner(), side())
        faceOf(metal.c, outline, corner(), [0, 0, place.w], cut)
        rimOf(metal.c, outline, corner(), [0, 0, place.w], place.fine)
        Object.assign(tile, { metal, glow: glowOf(place.w, place.fine, cut) })
      }
    }
    const measure = () => {
      falls = new Map()
      const box = canvas.getBoundingClientRect()
      /* a small canvas can afford a phone's every pixel, and its small letters need them */
      const dpr = Math.min(window.devicePixelRatio || 1, box.width < 600 ? 3 : 2)
      place = layOut(count, box.width, box.height, opening, config.apart)
      times = timesOf(story)
      canvas.width = Math.max(1, Math.round(box.width * dpr))
      canvas.height = Math.max(1, Math.round(box.height * dpr))
      scale = place.k * (canvas.height / box.height)
      const { least } = SHAPE
      /* on a coarse screen the lines stay as wide as a slanted one needs to be smooth */
      const smoothest = least.pixels / (METAL.groove.width * scale)
      place.fine = Math.max(place.fine, smoothest)
      place.bigFine = Math.max(place.bigFine, smoothest)
      const span = (font, text) => {
        screen.font = `${font.replace('px', '100px')}`
        return screen.measureText(text).width / 100
      }
      /* the words stop getting smaller before they stop being read, and the lines under them too */
      const sans = `500 px ${ink.sans}`
      const broadest = Math.max(...config.tiles.map(({ word }) => span(sans, word)))
      const readable = Math.min(least.word / place.k, place.w * least.wordShare, (place.w * least.wordRoom) / broadest)
      const word = Math.max(SHAPE.word, readable)
      const detail = Math.max(SHAPE.detail, least.text / place.k)
      const hasRoom = (font, text, sign = 0) => (span(font, text) + sign) * detail <= place.w * least.lineRoom
      worded = config.tiles.every(({ detail: d }) => {
        if (!d || !('text' in d) || !d.text) return true
        return hasRoom(d.kind === 'code' ? `500 px ${ink.mono}` : `400 px ${ink.sans}`, d.text, 15 / 11)
      })
      const larger = SHAPE.label / SHAPE.detail
      const beside = config.beside ?? { labels: [], larger: 1 }
      const smallest = Math.max(SHAPE.detail, (least.text / place.k) * beside.larger) * larger
      labelled = [...config.tiles.map(({ label }) => label), ...beside.labels].every(
        (label) => !label || span(sans, label) * smallest <= place.w * least.lineRoom
      )
      const icon = Math.max(SHAPE.icon, least.icon / place.k)
      const drop = (word - SHAPE.word) * 0.45 + (detail - SHAPE.detail) * 0.5
      const up = (detail - SHAPE.detail) * 0.25
      Object.assign(place, {
        word,
        detail,
        label: detail * larger,
        wordY: SHAPE.wordY - up,
        detailY: SHAPE.detailY + drop,
        three: [SHAPE.three[0] - up - drop, SHAPE.three[1], SHAPE.three[2] + drop],
        mark: SHAPE.mark
      })
      if (config.tiles.some(({ crest }) => crest)) {
        const under = labelled && config.tiles.some(({ label }) => label)
        const [crestY, wordY, detailY] = under ? SHAPE.crest.three : SHAPE.crest.two
        Object.assign(place, { crestY, wordY, detailY })
      }
      outline = hexagon(place.w)
      if (opening) {
        const { big } = SHAPE
        mark = forgeIcon(carried.engraving, big * carried.share, scale, 0, ENGRAVING.floor)
      }
      onPlaced?.(tileRects(config, box.width, box.height))
      const fits = scale * (1 + SHAPE.raise)
      tiles = config.tiles.map((tile) => ({
        word: forgeWord(tile.word, place.word, fits),
        crest: tile.crest && forgeIcon(CREST_MARKS[tile.crest].engraving, SHAPE.crest.size, fits, 0, ENGRAVING.floor),
        icon:
          tile.detail?.kind === 'engraving' && forgeIcon(tile.detail.engraving, icon, fits, least.iconLine / place.k),
        label: tile.label && forgeWord(tile.label, place.label, fits, true),
        mark: tile.planned && forgeWord(tile.planned === true ? 'Planned' : tile.planned, place.label, fits, true)
      }))
      finish()
      cutGroove = engraveGroove(outline, corner(), place.fine, fits)
      grooveWalls = engraveGroove(outline, corner(), place.fine, fits, [0, 0])
      shadow = spareCanvas(place.w + 90, place.w * TALL + 100, scale / 2)
      const c = shadow.c
      c.shadowColor = ink.cut(ink.dark ? 0.9 : 0.22)
      c.shadowBlur = (12 * scale) / 2
      c.shadowOffsetX = 2000
      c.shadowOffsetY = (9 * scale) / 2
      c.translate(-2000 / (scale / 2), 0)
      trace(c, outline, corner())
      c.fill()
      spares = [0, 1].map(() => spareCanvas(place.w + 4, place.w * TALL + 4, scale))
      if (opening) spares.push(spareCanvas(SHAPE.big + 4, SHAPE.big * TALL + 4, scale))
      /* the light a burning spot throws round it, and what a spot looks like as it cools, from white-hot to black */
      warmth = spareCanvas(1, 1, 48)
      const round = warmth.c.createRadialGradient(0, 0, 0, 0, 0, 0.5)
      for (const k of [0, 0.2, 0.4, 0.6, 0.8, 1]) round.addColorStop(k, ink.fire((1 - smooth(k)) ** 1.5))
      warmth.c.fillStyle = round
      warmth.c.fillRect(-0.5, -0.5, 1, 1)
      heats = Array.from({ length: HEATS + 1 }, (_, n) => {
        const k = n / HEATS
        const i = CUTTING.cooling.findIndex(({ at }, j) => j > 0 && k <= at)
        const [a, b] = [CUTTING.cooling[i - 1], CUTTING.cooling[i]]
        const u = seg(k, a.at, b.at)
        const rgb = ink.cutting[a.color].map((v, j) => lerp(v, ink.cutting[b.color][j], u))
        return [...rgb, lerp(a.strength, b.strength, u)]
      })
    }

    /** A hexagon's edge `t` seconds into the scene: two flames set out from its left side at `land` and meet on its right at
     * `close`. What they have passed cools behind them, as the word does. `stays`: it keeps a calm light instead, flares up
     * whole as it closes, burns until `stays` seconds after, and only then cools, from the left side round to the right.
     * `groove` is the cut the fire leaves. */
    const edgeFire = (c, t, { spare, glow, groove, points, radius, fine, land, close, stays }) => {
      if (t <= land) return
      const run = close - land
      const [x, y] = flameAt(seg(t, land, close), points[2][0] - grooveIn(2 * points[2][0]))
      const reached = t >= close ? 180 : 180 - (Math.atan2(-y, x) * 180) / Math.PI
      if (groove) {
        c.save()
        c.beginPath()
        c.moveTo(0, 0)
        const turn = (reached * Math.PI) / 180
        c.arc(0, 0, points[2][0] * 2, Math.PI - turn, Math.PI + turn)
        c.clip()
        stamp(c, groove)
        c.restore()
      }
      const cold = stays === undefined ? close : close + stays + TIMING.follows
      if (t >= cold + TIMING.cools) return
      const cooling = (age) => (1 - clamp(age / TIMING.cools)) ** OWN.tail.tiles.dies
      const closed = smooth(seg(t, close, close + 0.08))
      const levelAt = (degrees) => {
        const way = WAY_ROUND[Math.round(clamp(degrees, 0, 180))]
        const behind = cooling(t - land - way * run)
        if (stays === undefined) return behind
        const from = close + stays + way * TIMING.follows
        return lerp(lerp(ALIGHT.calm, 1, behind), ALIGHT.whole, closed) * cooling(t - from)
      }
      const line = c.createConicGradient(Math.PI, 0, 0)
      const both = (degrees, level) => {
        line.addColorStop(degrees / 360, flame(level))
        line.addColorStop(1 - degrees / 360, flame(level))
      }
      for (let degrees = 0; degrees < reached; degrees += 6) both(degrees, levelAt(degrees))
      both(reached, levelAt(reached))
      /* past the heads the groove is dark, until they meet */
      if (reached < 178) {
        both(reached + 1.2, 0)
        both(180, 0)
      }
      const began = smooth(seg(t, land - 0.02, land + 0.08))
      const thrown = (turn) => {
        const degrees = Math.min(turn, 1 - turn) * 360
        return levelAt(Math.min(reached, degrees)) * began * comes((degrees - reached) / 360)
      }
      lightGroove(c, spare, glow, points, radius, fine, { from: Math.PI, line, thrown })
      const heads = seg(t, land, land + 0.03) * (1 - smooth(seg(t, close, close + 0.16)))
      spotAt(c, x, y, 8.75 * place.spark, heads)
      spotAt(c, x, -y, 8.75 * place.spark, heads)
    }
    const tileFire = (c, i, t) =>
      edgeFire(c, t, {
        spare: spares[i % 2],
        glow: tiles[i].glow,
        groove: cutGroove,
        points: outline,
        radius: corner(),
        fine: place.fine,
        land: times.land[i],
        close: times.close[i],
        stays: i === count - 1 || story.together ? TIMING.last : undefined
      })
    /** the opening's: it breaks only once its edge is closed, and all of it lit */
    const bigFire = (c, t) =>
      edgeFire(c, t, {
        spare: spares[2],
        glow: bigGlow,
        points: hexagon(SHAPE.big),
        radius: BIG_CORNER,
        fine: place.bigFine,
        land: 0,
        close: TIMING.lap,
        stays: TIMING.hold
      })

    /** What the fire cuts, `since` seconds after its head set out on a run that lasts `lasts`: bare metal before the head,
     * a short trail cooling behind it, and the finished black cut behind that. `carved`: the cut is there already, and the
     * fire only runs through it. `cools`: how long a spot takes to go black. */
    const burn = (c, forged, since, lasts, cools, carved = false) => {
      const over = lasts + cools * (1 + CUTTING.uneven + CUTTING.rim)
      if (since <= 0 || since >= over) {
        if (carved || since > 0) stamp(c, forged.cut)
        return
      }
      forged.spots ??= forged.map()
      const { live, picture, at, reached, off, uneven, whole, cold } = forged.spots
      const { data } = picture
      for (let i = 0; i < at.length; i++) {
        const n = at[i]
        const p = n * 4
        const age = since - reached[n] * lasts
        const shown = carved ? 1 : clamp(age / CUTTING.opens)
        const step = age < 0 ? HEATS : ((age / cools) * uneven[i] + CUTTING.rim * Math.min(1, off[n] * 10)) * HEATS
        const [red, green, blue, strength] = heats[Math.min(HEATS, Math.round(step))]
        /* the fire lies in the cut: over its floor and its shadow, and inside its shape */
        const fire = (strength * whole[p + 3]) / 255
        const under = (cold[p + 3] / 255) * (1 - fire)
        const alpha = fire + under
        data[p] = (red * fire + cold[p] * under) / (alpha || 1)
        data[p + 1] = (green * fire + cold[p + 1] * under) / (alpha || 1)
        data[p + 2] = (blue * fire + cold[p + 2] * under) / (alpha || 1)
        data[p + 3] = alpha * shown * 255
      }
      live.c.putImageData(picture, 0, 0)
      stamp(c, live)
      /* its light on the metal round it, only where it still burns bright, and strongest at the head */
      const { halo } = CUTTING
      const before = c.globalAlpha
      c.save()
      if (ink.dark) c.globalCompositeOperation = 'lighter'
      const glows = cools * halo.lasts
      const size = forged.em * halo.size
      let last = Number.NEGATIVE_INFINITY
      for (const { x, y, at: reaches } of forged.track) {
        const age = since - reaches * lasts
        if (age < 0 || age > glows || reaches * lasts - last < glows / halo.spots) continue
        last = reaches * lasts
        c.globalAlpha = before * ink.scheme(halo.strength) * (1 - age / glows) ** 2
        c.drawImage(warmth.canvas, x - size / 2, y - size / 2, size, size)
      }
      c.restore()
    }
    /** what a tile's fire cuts, `t` seconds into the scene, in its own part of the tile's run (TIMING.cuts); and the same cut
     * lit (tiles-carve.js), as far as its tile is */
    const cutInto = (c, forged, i, t, kind) => {
      const run = times.close[i] - times.land[i]
      const [from, to] = TIMING.cuts[kind]
      const on = smooth(lights[i].on)
      c.save()
      /* a lit cut has no black one under it, which would show round it as an outline */
      c.globalAlpha *= 1 - on ** 3
      burn(c, forged, t - times.land[i] - from * run, (to - from) * run, CUTTING.cools[kind])
      c.restore()
      if (on <= 0) return
      forged.lit ??= forged.relit()
      c.save()
      c.globalAlpha *= on
      stamp(c, forged.lit)
      c.restore()
    }

    const raised = (i, t) => raisedAt(times, i, t, story.together)
    const raise = (i, t) => 1 + SHAPE.raise * raised(i, t)

    /** a spark with a short tail running `points` from `sets` to `lands` */
    const TAIL = 40
    const sparkAlong = (c, points, sets, lands, t, comes) => {
      if (t < sets || t > lands + TIMING.tail) return
      const way = wayAlong(points)
      const tail = Math.min(TAIL, way.length)
      const head = way.length * seg(t, sets, lands)
      const end = Math.max(0, head - tail) + tail * seg(t, lands, lands + TIMING.tail)
      if (head <= end) return
      const shown = comes ? seg(t, sets, sets + 0.06) : 1
      /* white-hot on a dark page; on a light one the core is the fire itself, or it would not be seen */
      const core = ink.dark ? ink.head : ink.fire
      const [x, y] = way.at(head)
      const [ex, ey] = way.at(end)
      c.save()
      c.lineCap = 'round'
      c.lineJoin = 'round'
      c.beginPath()
      c.moveTo(ex, ey)
      for (let n = 1; n <= 16; n++) c.lineTo(...way.at(lerp(end, head, n / 16)))
      for (const [width, color, alpha] of [
        [7.5 * place.spark, ink.fire, 0.18],
        [4 * place.spark, ink.fire, 0.5],
        [FIRE.width * place.spark, core, 1]
      ]) {
        const fade = c.createLinearGradient(ex, ey, x, y)
        fade.addColorStop(0, color(0))
        fade.addColorStop(0.5, color(0.4 * alpha * shown))
        fade.addColorStop(1, color(alpha * shown))
        c.strokeStyle = fade
        c.lineWidth = width
        c.stroke()
      }
      const landed = 1 - seg(t, lands, lands + TIMING.tail)
      const size = 15 * place.spark
      const halo = c.createRadialGradient(x, y, 0, x, y, size)
      halo.addColorStop(0, core(0.95 * shown * landed))
      halo.addColorStop(0.16, core(0.8 * shown * landed))
      halo.addColorStop(0.36, ink.fire(0.42 * shown * landed))
      halo.addColorStop(1, ink.fire(0))
      c.fillStyle = halo
      c.fillRect(x - size, y - size, 2 * size, 2 * size)
      c.restore()
    }
    /** the fire between tiles, over everything: in from the stage's edge, from each tile to the next, and out again */
    const sparks = (c, t) => {
      if (story.together) return
      const mid = (i, sign) => [place.at[i][0] + sign * grooveAt() * raise(i, t), place.at[i][1]]
      const far = canvas.width / scale / 2
      config.tiles.forEach((_, i) => {
        if (i === 0 && !story.enters) return
        const to = mid(i, -1)
        const from = i === 0 ? [Math.max(-far, to[0] - 110), to[1]] : mid(i - 1, 1)
        sparkAlong(c, [from, to], times.sets[i], times.land[i], t, i === 0)
      })
    }

    /* ── the small lit detail on each tile, `t` from 0 as it sets out to 1 when it is whole (TIMING.cuts) ── */
    const text = (c, words, x, q) => {
      c.textAlign = 'left'
      c.fillStyle = ink.ink(ink.scheme(LIT.words) * q)
      c.fillText(words, x, place.detail * 0.35)
    }
    const details = {
      none: () => {},
      check: (c, t, { text: words = '', after = false }) => {
        const k = place.detail / 11
        c.font = `400 ${place.detail}px ${ink.sans}`
        const w = words ? c.measureText(words).width : 0
        const room = words ? 15 * k : 0
        const x = -(w + room) / 2
        if (words) text(c, words, after ? x : x + room, out3(seg(t, 0.12, 0.5)))
        const at = words ? (after ? x + w + 10 * k : x + 4 * k) : 0
        check(c, at, 0, k * (words ? 1.05 : 1.5), ink.good(), 1.5 * k, seg(t, 0.55, 0.92))
      },
      code: (c, t, { text: words }) => {
        const k = place.detail / 11
        c.font = `500 ${place.detail}px ${ink.mono}`
        const typed = words.slice(0, Math.floor(clamp((t - 0.08) / 0.55) * words.length))
        const w = c.measureText(words).width
        const x = -(w + (words ? 14 * k : 0)) / 2
        c.textAlign = 'left'
        c.fillStyle = ink.good()
        c.fillText(typed, x, place.detail * 0.35)
        const done = seg(t, 0.66, 0.94)
        /* with no words beside it, the check waits until the caret has left its place */
        const caret = seg(t, 0.02, 0.06) * (1 - (words ? done : seg(t, 0.54, 0.64)))
        c.fillStyle = ink.good(0.8 * caret)
        c.fillRect(words ? x + c.measureText(typed).width + 3 : -k, -6 * k, 2 * k, 11.2 * k)
        check(c, words ? x + w + 9.5 * k : 0, 0, (words ? 1.05 : 1.5) * k, ink.good(), 1.5 * k, done)
      },
      branch: (c, t, { text: words }) => {
        if (words === '') {
          /* no room for the branch: only where it ends */
          const r = place.detail * 0.5
          const whole = out3(seg(t, 0.5, 0.75))
          c.beginPath()
          c.arc(0, 0, r * whole, 0, TAU)
          c.fillStyle = ink.merged()
          c.fill()
          return check(c, 0, 0, r / 7, ink.onMerged(), r / 4.4, seg(t, 0.72, 0.96))
        }
        const main = move(seg(t, 0.05, 0.4))
        const branch = move(seg(t, 0.25, 0.7))
        const joined = out3(seg(t, 0.66, 0.82))
        const y = -4
        c.lineCap = 'round'
        if (main > 0) {
          c.beginPath()
          c.moveTo(-45, y)
          c.lineTo(-45 + 90 * main, y)
          c.strokeStyle = ink.ink(0.85)
          c.lineWidth = 1.5
          c.stroke()
        }
        if (branch > 0) {
          c.save()
          c.beginPath()
          c.rect(-33, -9, 60 * branch, 24)
          c.clip()
          c.beginPath()
          c.moveTo(-32, y)
          c.bezierCurveTo(-22, y, -26, 8, -16, 8)
          c.lineTo(9, 8)
          c.bezierCurveTo(19, 8, 16, y, 26, y)
          c.strokeStyle = ink.merged()
          c.lineWidth = 1.7
          c.stroke()
          c.restore()
        }
        const node = seg(t, 0.18, 0.3)
        if (node > 0) {
          c.beginPath()
          c.arc(-32, y, 2.6, 0, TAU)
          c.fillStyle = ink.metal(node)
          c.fill()
          c.strokeStyle = ink.ink(0.85 * node)
          c.lineWidth = 1.4
          c.stroke()
        }
        if (joined > 0) {
          c.beginPath()
          c.arc(28, y, 6.6 * joined, 0, TAU)
          c.fillStyle = ink.merged()
          c.fill()
          check(c, 28, y, 0.9, ink.onMerged(), 1.5, seg(t, 0.78, 0.98))
        }
      }
    }

    /* ── the two scenes ── */
    /** the big hexagon's rim, its current and its mark, over its bare metal */
    const dressBig = (c, t) => {
      rimOf(c, hexagon(SHAPE.big), BIG_CORNER, [0, 0, SHAPE.big], place.bigFine)
      bigFire(c, t)
      const [from, to] = TIMING.cuts.opening
      burn(c, mark, t - from * TIMING.lap, (to - from) * TIMING.lap, CUTTING.cools.opening, true)
    }

    const drawBreak = (c, t) => {
      const { u, shaped, moved, w, ways } = breakAt(t, place.w)
      const ends = hexagon(w)
      const glow = out3(seg(u, 0, 0.16)) * (1 - smooth(seg(u, 0.5, 0.98)))
      const dim = 0.34 * smooth(seg(u, 0.12, 0.3)) * (1 - smooth(seg(u, 0.38, 0.66)))
      const old = 1 - smooth(seg(u, 0.1, 0.32))
      const pieces = PIECES.map((points, i) => {
        const stage = CUT_FROM.indexOf(i)
        const to = place.at[stage]
        const m = ways[i]
        const from = PIECE_MIDDLES[i]
        const x = lerp(from[0], to[0], m)
        const y = lerp(from[1], to[1], m)
        const corners = points.map((p, j) => {
          const give = out3(seg(u, LET_GO[i][j] * 0.12, LET_GO[i][j] * 0.12 + 0.16)) * (1 - shaped)
          return [
            x + lerp(p[0] - from[0], ends[j][0], shaped) + GIVE[i][0] * give,
            y + lerp(p[1] - from[1], ends[j][1], shaped) + GIVE[i][1] * give
          ]
        })
        const radii = CORNERS[i].map((r) => lerp(r, w * CORNER, shaped))
        const sheetTo = sheetAt(stage)
        const cut = [lerp(0, to[0] + sheetTo[0], m), lerp(0, to[1] + sheetTo[1], m)]
        return { x, y, dx: x - from[0], dy: y - from[1], corners, radii, cut }
      })
      const thick = lerp(SHAPE.big * SHAPE.side, side(), shaped)
      for (const piece of pieces) sideOf(c, piece.corners, piece.radii, thick)
      /* while the joint runs in, the whole hexagon lies under the pieces, so nothing shows ahead of it */
      if (u < 0.11) {
        stamp(c, bigTile)
        dressBig(c, TIMING.hold)
      }

      /* the warm light behind the pieces, only ever seen through the gaps between them */
      const gap = glow * (1 - smooth(seg(u, 0.22, 0.41)))
      if (gap > 0) {
        const [a, b, d, e] = pieces.map((piece) => piece.corners)
        const j1 = average(a[3], b[5], d[1])
        const j2 = average(b[4], d[2], e[0])
        const top = average(a[2], b[0])
        const foot = average(d[3], e[5])
        const towards = (p, q) => [lerp(p[0], q[0], 0.4 * shaped), lerp(p[1], q[1], 0.4 * shaped)]
        const left = towards(average(a[5], d[0]), j1)
        const right = towards(average(b[3], e[2]), j2)
        const open = 1 - Math.min(1, shaped * 5)
        const g = c.createRadialGradient(0, 0, 0, 0, 0, SHAPE.big * (0.39 + 0.19 * open))
        const front = 0.92 * (1 - seg(u, 0, 0.13))
        if (front > 0) {
          g.addColorStop(0, ink.fire(0))
          g.addColorStop(front, ink.fire(0))
          g.addColorStop(Math.min(0.99, front + 0.1), ink.hot())
          g.addColorStop(1, ink.fire(0.8))
        } else {
          g.addColorStop(0, ink.dark ? ink.head() : ink.hot())
          g.addColorStop(0.4, ink.hot())
          g.addColorStop(0.75, ink.fire(0.6))
          g.addColorStop(1, ink.fire(0.1 * open))
        }
        c.save()
        c.beginPath()
        for (const path of [
          [top, j1, left],
          [j1, j2, right],
          [j2, foot]
        ])
          path.forEach((p, i) => {
            if (i) c.lineTo(p[0], p[1])
            else c.moveTo(p[0], p[1])
          })
        c.strokeStyle = g
        c.lineJoin = 'round'
        for (const [width, alpha] of [
          [12, 0.1],
          [8.5, 0.16],
          [6, 0.24],
          [3.6, 0.4],
          [1.8, 0.55]
        ]) {
          c.lineWidth = width
          c.globalAlpha = alpha * gap
          c.stroke()
        }
        c.restore()
      }

      pieces.forEach(({ x, y, dx, dy, corners, radii, cut }, i) => {
        const light = [lerp(dx, x, shaped), lerp(dy, y, shaped), lerp(SHAPE.big, w, shaped)]
        faceOf(c, corners, radii, light, cut)
        if (old > 0) {
          /* the big hexagon's own face, leaving with its piece */
          const give = 0.8 * seg(u, 0.08, 0.2)
          c.save()
          trace(c, corners, radii)
          c.clip()
          c.translate(dx + GIVE[i][0] * give, dy + GIVE[i][1] * give)
          c.globalAlpha = old
          dressBig(c, TIMING.hold)
          c.restore()
        }
        if (dim > 0) {
          trace(c, corners, radii)
          c.fillStyle = ink.shade(dim)
          c.fill()
        }
        c.save()
        c.globalAlpha = smooth(seg(u, 0.17, 0.4))
        rimOf(c, corners, radii, light, lerp(place.bigFine, place.fine, moved) * Math.min(1, w / place.w))
        c.restore()
        if (glow > 0) {
          /* the fire on the edges that were cut */
          c.save()
          trace(c, corners, radii)
          c.clip()
          const g = c.createRadialGradient(0, 0, 0, 0, 0, SHAPE.big * 0.47)
          g.addColorStop(0, ink.head())
          g.addColorStop(0.5, ink.hot(0.8))
          g.addColorStop(1, ink.fire(0))
          c.strokeStyle = g
          const lit = glow * smooth(seg(u, 0.06, 0.3))
          for (const [width, alpha] of [
            [9, 0.1],
            [5.4, 0.16],
            [1.8, 0.8]
          ]) {
            c.lineWidth = width
            c.globalAlpha = alpha * lit
            c.stroke()
          }
          c.restore()
        }
      })
    }

    /* ── the light on a tile pointed at ── */
    /** for each tile: how lit it is and is to be, where on it the light falls and is to fall, and the fires round it: the one
     * that burns, and those still cooling */
    const lights = config.tiles.map(() => ({ on: 0, goal: 0, x: 0, y: 0, toX: 0, toY: 0, fires: [] }))
    /** under all that is cut into the tile, so a cut stands off from it the more; a dark plate stays as it is at rest */
    const lightTile = (c, i) => {
      const { on, x, y } = lights[i]
      if (ink.dark || on <= 0) return
      const g = c.createRadialGradient(x, y, 0, x, y, place.w * HOVER.reach * HOVER.ends)
      g.addColorStop(0, ink.pointed(smooth(on)))
      g.addColorStop(1, ink.pointed(0))
      c.save()
      trace(c, outline, corner())
      c.clip()
      c.fillStyle = g
      c.fillRect(-place.w, -place.w, 2 * place.w, 2 * place.w)
      c.restore()
    }
    /** when it is, for what simmers */
    let now = 0
    /** The fires a pointer has lit round tile `i`: from the spot of the groove nearest to where it came in two flames run to
     * the far side, and the groove behind them is full of molten metal, from wall to wall. When the pointer goes, what was
     * filled cools where it lies, last where the pointer left, and the cut is there again. */
    const pointFire = (c, i) => {
      for (const { from, age, gone, reach, left } of lights[i].fires) {
        const far = Math.min(1, gone === null ? HOVER.ahead + age / HOVER.lap : reach)
        /* for each spot round the edge, whether it is filled, how hot it still is right behind the flames, and how far it
           has cooled */
        const spots = Array.from({ length: 121 }, (_, n) => {
          const at = roundEdge(n * 3)
          const wayFrom = (place) => 2 * Math.min(Math.abs(at - place), 1 - Math.abs(at - place))
          const way = wayFrom(from)
          const hot = 1 - clamp((age - (way - HOVER.ahead) * HOVER.lap) / HOVER.tail)
          const cooled = gone === null ? 0 : clamp((gone - (1 - wayFrom(left)) * HOVER.follows) / HOVER.cools)
          const drift = reduced
            ? 0
            : Math.sin(TAU * (3 * at - now * HOVER.simmer.pace * 3)) +
              Math.sin(TAU * (7 * at + now * HOVER.simmer.pace * 4))
          return { filled: way <= far, hot, cooled, drift: (HOVER.simmer.depth * drift) / 2 }
        })
        const round = (color) => {
          const g = c.createConicGradient(Math.PI, 0, 0)
          for (const [n, spot] of spots.entries()) g.addColorStop(n / 120, color(spot))
          return g
        }
        const pool = spares[i % 2]
        wipe(pool)
        trace(pool.c, inset(outline, grooveIn(place.w)), corner() * GROOVE_ROUND * CUT)
        for (const { width, at } of HOVER.molten) {
          pool.c.strokeStyle = round(({ filled, hot, cooled, drift }) => {
            const k = filled ? lerp(at * (1 - 0.5 * hot) + drift, 1, cooled) : 1
            const [red, green, blue, strength] = heats[Math.round(clamp(k) * HEATS)]
            return `rgb(${red} ${green} ${blue} / ${strength})`
          })
          pool.c.lineWidth = ENGRAVING.groove.width * place.fine * width
          pool.c.stroke()
        }
        /* it lies in the cut, under the shadow of the wall on the light's side */
        pool.c.globalCompositeOperation = 'source-atop'
        pool.c.globalAlpha = HOVER.shadow
        stamp(pool.c, grooveWalls)
        c.save()
        trace(c, outline, corner())
        c.clip()
        trace(c, inset(outline, grooveIn(place.w)), corner() * GROOVE_ROUND * CUT)
        /* strokes over each other, each a little narrower, so it dies away without an edge */
        const layers = 8
        c.strokeStyle = round(({ filled, cooled }) =>
          ink.fire(filled ? (HOVER.spill.strength / layers) * (1 - cooled) ** 2 : 0)
        )
        for (let n = 0; n < layers; n++) {
          c.lineWidth = (HOVER.spill.width * (1 - n / layers)) / place.k
          c.stroke()
        }
        stamp(c, pool)
        c.restore()
      }
    }
    /** the lights `seconds` later; false once they are all where they are to be */
    const moveLights = (seconds) => {
      let moving = false
      for (const light of lights) {
        const near = 1 - Math.exp(-seconds / HOVER.trail)
        light.x = lerp(light.x, light.toX, near)
        light.y = lerp(light.y, light.toY, near)
        light.on = clamp(light.on + (Math.sign(light.goal - light.on) * seconds) / HOVER.fade)
        if (Math.abs(light.goal - light.on) < 0.01) light.on = light.goal
        const settled = Math.hypot(light.toX - light.x, light.toY - light.y) < 0.4
        for (const fire of light.fires) {
          if (fire.gone === null) {
            if (fire.age < HOVER.lap + HOVER.tail) moving = true
            fire.age += seconds
          } else fire.gone += seconds
        }
        light.fires = light.fires.filter(({ gone }) => gone === null || gone < HOVER.cools + HOVER.follows)
        if (light.fires.some(({ gone }) => gone !== null)) moving = true
        if (light.on !== light.goal || (light.on > 0 && !settled)) moving = true
      }
      return moving
    }

    /** the tile focused from the keyboard, and the ring round it: a hexagon as it is, outside its edge */
    let focused = -1
    const drawRing = (c) => {
      if (focused < 0) return
      const { width, off } = HOVER.ring
      const [x, y] = place.at[focused]
      trace(c, inset(outline, -off / place.k), corner() * 1.6, x, y)
      c.strokeStyle = ink.fire()
      c.lineWidth = width / place.k
      c.stroke()
    }

    const drawTiles = (c, t) => {
      const height = tiles.map((_, i) => raised(i, t))
      /* the raised tile is drawn last, over its neighbours */
      const order = [...tiles.keys()].sort((a, b) => height[a] - height[b])
      for (const i of order) {
        const { detail = { kind: 'none' }, planned } = config.tiles[i]
        const label = labelled ? config.tiles[i].label : undefined
        const [x, y] = place.at[i]
        if (height[i] > 0) {
          c.globalAlpha = height[i] * 0.8
          stamp(c, shadow, x, y)
          c.globalAlpha = 1
        }
        c.save()
        c.translate(x, y)
        /* where it lies at rest, so it does not shift as it is raised */
        const at = onPixels(c, tiles[i].metal)
        c.scale(raise(i, t), raise(i, t))
        c.drawImage(tiles[i].metal.canvas, ...at)
        lightTile(c, i)
        const lit = t >= times.land[i]
        if (lit) {
          c.save()
          if (config.tiles[i].from !== undefined) c.rotate(config.tiles[i].from - Math.PI)
          tileFire(c, i, t)
          c.restore()
        }
        pointFire(c, i)
        const [wordY, labelY, detailY] =
          stacked && labelled
            ? place.three
            : [
                label || planned || tiles[i].crest || detail.kind !== 'none' ? place.wordY : 0,
                place.detailY,
                place.detailY
              ]
        const cutAt = (forged, y, kind) => {
          c.save()
          c.translate(0, y)
          cutInto(c, forged, i, t, kind)
          c.restore()
        }
        if (lit && tiles[i].crest) cutAt(tiles[i].crest, place.crestY, 'crest')
        if (lit) cutAt(tiles[i].word, wordY, 'word')
        if (label && lit) cutAt(tiles[i].label, labelY, 'label')
        if (lit) {
          const run = times.close[i] - times.land[i]
          const [from, to] = TIMING.cuts.detail
          const k = seg(t - times.land[i], from * run, to * run)
          c.save()
          /* an icon is taller than a line, and stands a little lower for it */
          c.translate(0, detailY + (tiles[i].icon ? (labelled ? 2 : 5) : 0))
          if (tiles[i].icon) cutInto(c, tiles[i].icon, i, t, 'icon')
          else details[detail.kind](c, k, worded ? detail : { ...detail, text: '' })
          c.restore()
          /* the mark of a planned tile stands at its foot, or in the detail's place when it has none; a small tile has room
             for only one of the two */
          const bare = detail.kind === 'none'
          if (planned && (bare || labelled)) cutAt(tiles[i].mark, bare && !label ? detailY : place.mark, 'planned')
        }
        c.restore()
      }
      drawRing(c)
      sparks(c, t)
    }

    /** the moment `onMoment` heard last */
    const heard = { at: -1 }
    /** one picture for one moment */
    const render = (t, c = screen) => {
      c.setTransform(1, 0, 0, 1, 0, 0)
      c.globalAlpha = 1
      c.clearRect(0, 0, canvas.width, canvas.height)
      c.setTransform(scale, 0, 0, scale, canvas.width / 2, (SHAPE.room / 2) * scale)
      if (opening && t < TIMING.hold) {
        lay(c, bigTile)
        dressBig(c, t)
      } else if (t < times.settled) {
        drawBreak(c, t)
        sparks(c, t)
      } else drawTiles(c, t)
      if (c !== screen) return
      if (t !== heard.at) onMoment?.(t)
      heard.at = t
      onFrame?.({
        middles: place.at.map(([x, y]) => [canvas.width / 2 + x * scale, (SHAPE.room / 2 + y) * scale]),
        scale,
        k: place.k
      })
    }

    /* ── one clock: it runs only while the scene is seen, and stops for good at the end ── */
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const playing = freezeAt === null && !reduced && !driven
    measure()
    let time = playing ? 0 : clamp(freezeAt ?? (driven ? 0 : times.end), 0, times.end)
    let frame = 0
    let last = 0
    let stalls = 0
    let seen = false
    let warming = false
    let begun = false
    let begins = 0
    let ready = false

    /* While the first picture still rests, what the run needs is made ready: the heat of all that is to be cut, and each
       kind of moment drawn once on a spare canvas, so its first real frame is not a slow one. Each is one idle slice. A
       slow machine starts all the same when its time is up, and makes the rest as it goes. */
    const idle = window.requestIdleCallback
      ? (fn) => window.requestIdleCallback(fn, { timeout: 30 })
      : (fn) => window.setTimeout(fn, 4)
    const warmUp = () => {
      const until = Math.max(performance.now() + WARM_MS, earliest)
      const cuts = [
        mark,
        ...tiles.flatMap(({ word, crest, label, icon, mark }) => [word, crest, label, icon, mark])
      ].filter(Boolean)
      const spare = document.createElement('canvas')
      spare.width = canvas.width
      spare.height = canvas.height
      const c = spare.getContext('2d')
      const moments = [
        ...(opening ? [0.05, 0.12, 0.3, 0.6].map((k) => TIMING.hold + k * TIMING.split) : []),
        times.land[0] + 0.3,
        times.close[0] + 0.1,
        times.end
      ]
      const next = () => {
        if (disposed) return
        const late = performance.now() > until
        const forged = cuts.shift()
        const moment = forged || late ? undefined : moments.shift()
        if (forged) forged.spots ??= forged.map()
        /* before the run as many as a slice holds, and one in each once it is on */
        const full = performance.now() + (ready ? 0 : 20)
        while (cuts.length > 0 && performance.now() < full) {
          const more = cuts.shift()
          more.spots ??= more.map()
        }
        if (moment !== undefined) {
          render(moment, c)
          /* reading one spot of it onto the screen's canvas, unseen, makes the browser really draw it */
          screen.save()
          screen.setTransform(1, 0, 0, 1, 0, 0)
          screen.globalAlpha = 0.004
          screen.drawImage(spare, 0, 0, 2, 2)
          screen.restore()
        }
        if (!begun && (late || (!forged && moment === undefined))) {
          begun = true
          begins = window.setTimeout(
            () => {
              ready = true
              onWarm?.()
              run()
            },
            Math.max(0, earliest - performance.now())
          )
        }
        if (forged || moment !== undefined) idle(next)
      }
      idle(next)
    }

    const pause = () => {
      cancelAnimationFrame(frame)
      frame = 0
      last = 0
    }
    const run = () => {
      if (frame || !playing || !seen || document.hidden || time >= times.end) return
      if (ready) frame = requestAnimationFrame(tick)
      else if (!warming) {
        warming = true
        warmUp()
      }
    }
    const tick = (at) => {
      frame = 0
      now = at / 1000
      if (!last) {
        last = at
        run()
        return
      }
      /* one stall is skipped over; a machine that is always slow still keeps real time */
      const real = at - last
      last = at
      stalls = real > 100 ? stalls + 1 : 0
      time = Math.min(time + Math.min(real, stalls > 2 ? 1000 : 60) / 1000, times.end)
      const moving = moveLights(Math.min(real, 60) / 1000)
      render(time)
      tell()
      run()
      if (moving || (time >= times.end && lights.some(({ fires }) => fires.length > 0))) wake()
    }

    /* At rest nothing is drawn; a light that comes, goes or follows the pointer wakes the drawing for as long as it moves,
       and a groove that stays filled is drawn a few times a second.
       While the scene runs, its own clock moves the lights. */
    let glowing = 0
    let glowed = 0
    let simmering = 0
    const wake = () => {
      window.clearTimeout(simmering)
      if (!frame && !glowing) glowing = requestAnimationFrame(glow)
    }
    const glow = (at) => {
      glowing = 0
      now = at / 1000
      if (frame) {
        glowed = 0
        return
      }
      const moving = moveLights(glowed ? Math.min(at - glowed, 60) / 1000 : 1 / 60)
      glowed = moving ? at : 0
      render(time)
      if (moving) wake()
      else if (!reduced && lights.some(({ fires }) => fires.length > 0))
        simmering = window.setTimeout(wake, 1000 / HOVER.simmer.rate)
    }
    /** a place in the window as one of the stage, and the tile a link lies over */
    const onStage = (x, y) => {
      const box = canvas.getBoundingClientRect()
      return [(x - box.left - box.width / 2) / place.k, (y - box.top) / place.k - SHAPE.room / 2]
    }
    const underLink = (link) => {
      if (!link) return -1
      const [x, y] = onStage(link.left + link.width / 2, link.top + link.height / 2)
      return place.at.findIndex((at) => Math.hypot(at[0] - x, at[1] - y) < place.w / 2)
    }
    /** the spot of tile `i`'s edge that a place in the window lies towards, as `roundEdge` counts */
    const turnTo = (i, at) => {
      if (!at) return undefined
      const [x, y] = onStage(at.x, at.y)
      return roundEdge((Math.atan2(y - place.at[i][1], x - place.at[i][0]) * 180) / Math.PI + 180)
    }
    focus = (link) => {
      const now = underLink(link)
      if (now === focused) return
      focused = now
      wake()
    }
    point = (link, pointer) => {
      const over = underLink(link)
      const [x, y] = place.at[over] ?? [0, 0]
      lights.forEach((light, i) => {
        const was = light.goal
        light.goal = i === over && time >= Math.min(times.ready[i], times.end) ? 1 : 0
        if (light.goal !== was) {
          if (light.goal === 0) {
            for (const fire of light.fires)
              if (fire.gone === null)
                Object.assign(fire, {
                  gone: 0,
                  reach: HOVER.ahead + fire.age / HOVER.lap,
                  left: turnTo(i, pointer) ?? fire.from
                })
          } else {
            light.fires.push({ from: turnTo(i, pointer) ?? 0, age: 0, gone: null, reach: 0, left: 0 })
          }
        }
        if (light.goal === 0) return
        const [px, py] = pointer ? onStage(pointer.x, pointer.y) : [x, y]
        light.toX = px - place.at[i][0]
        light.toY = py - place.at[i][1]
        /* it comes up where the pointer came in, and does not slide over from where it last was */
        if (light.on === 0) [light.x, light.y] = [light.toX, light.toY]
      })
      if (reduced) {
        for (const light of lights) {
          Object.assign(light, { on: light.goal, x: light.toX, y: light.toY })
          light.fires = light.fires.filter(({ gone }) => gone === null)
          for (const fire of light.fires) fire.age = HOVER.lap + HOVER.tail
        }
        render(time)
      } else wake()
    }

    /* told once, as soon as the tiles stand where they stay */
    let told = false
    let finished = 0
    const tell = () => {
      const ready = times.ready.map((at) => time >= Math.min(at, times.end))
      const count = ready.filter(Boolean).length
      if (count > finished) onReady?.(ready)
      finished = Math.max(finished, count)
      if (told || time < times.settled) return
      told = true
      onSettled?.()
    }
    render(time)
    onShown?.()
    tell()
    seek = (t) => {
      time = clamp(t, 0, times.end)
      render(time)
      tell()
    }
    if (driven && freezeAt === null) warmUp()

    const sight = new IntersectionObserver(
      (entries) => {
        /* it begins once a good part of it is on screen, and then stops only out of sight: never on screen half burnt */
        const { isIntersecting, intersectionRatio } = entries[entries.length - 1]
        seen = isIntersecting && (time > 0 || intersectionRatio >= 0.25)
        if (seen) run()
        else pause()
      },
      { threshold: [0, 0.25] }
    )
    sight.observe(canvas)
    const onHidden = () => (document.hidden ? pause() : run())
    document.addEventListener('visibilitychange', onHidden)
    const sizeNow = () => `${canvas.clientWidth} ${canvas.clientHeight}`
    let size = sizeNow()
    const redraw = () => {
      measure()
      render(time)
    }
    const resized = new ResizeObserver(() => {
      if (sizeNow() === size) return
      size = sizeNow()
      redraw()
    })
    resized.observe(canvas)
    /* The scheme and the material are marks on the page, and another theme is told by marking it again. A new material keeps the old metal until its picture is here, and
       then only the metal is made again: a run goes on through it. */
    let marked = started
    const follow = async () => {
      if (same(marks(), marked)) return
      const { look } = marked
      marked = marks()
      const asked = marked
      const next = await loadGrain(host)
      if (disposed || !same(asked, marks())) return
      grain = next
      ink = readPalette(host)
      if (marked.look === look) finish()
      else measure()
      render(time)
    }
    const settle = onSurfaceChange(follow)
    follow()

    stop = () => {
      pause()
      cancelAnimationFrame(glowing)
      window.clearTimeout(simmering)
      window.clearTimeout(begins)
      sight.disconnect()
      resized.disconnect()
      settle()
      document.removeEventListener('visibilitychange', onHidden)
    }
  }

  /* a scene that cannot start leaves the still picture in place */
  start().catch((error) => {
    if (!disposed) console.warn(error)
  })
  return {
    /**
     * Lights the tile a link lies over, `link` being its box, at `pointer` or in its middle, and puts out any other; none
     * without a link: `pointer` then says which way it went. Only a finished tile takes light. Places are the window's, in CSS pixels.
     * @param {DOMRect | null} link
     * @param {{ x: number, y: number }} [pointer]
     */
    point: (link, pointer) => point(link, pointer),
    /**
     * Rings the tile a link lies over, `link` being its box, as focused from the keyboard; none without a link.
     * @param {DOMRect | null} link
     */
    focus: (link) => focus(link),
    /**
     * Has a `driven` scene be at `t` seconds.
     * @param {number} t
     */
    seek: (t) => seek(t),
    dispose: () => {
      disposed = true
      stop()
    }
  }
}
