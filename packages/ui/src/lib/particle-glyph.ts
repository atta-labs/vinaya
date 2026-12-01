// A small icon drawn by particles: a few hundred specks that stream in, fast, to assemble a shape,
// and flow from one shape to another when the shape changes. It paints straight into an ImageData
// buffer, so its two colours are numbers read from the CMS theme (`tokenHex`), never CSS literals.
// Moving specks take the accent colour and settled ones the ink, so the flow itself glows.

export type GlyphShape = 'sun' | 'moon'

/** A target point in unit space (the icon spans -1…1 on each axis) and how bright a speck there is. */
interface Target {
  x: number
  y: number
  weight: number
}

const COUNT = 400

/** A seeded generator, so every page load draws the same shapes. */
function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A regular hexagon's corners: circumradius `r`, centred on (cx, cy), a corner pointing straight up. */
function hexCorners(r: number, cx = 0, cy = 0): { x: number; y: number }[] {
  return Array.from({ length: 6 }, (_, k) => {
    const a = -Math.PI / 2 + (k * Math.PI) / 3
    return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r }
  })
}

/** A point `t` (0…1) of the way round a closed polygon's outline, walking its edges in order. */
function alongOutline(corners: { x: number; y: number }[], t: number): { x: number; y: number } {
  const n = corners.length
  const at = (((t % 1) + 1) % 1) * n
  const k = Math.floor(at)
  const f = at - k
  const a = corners[k % n] as { x: number; y: number }
  const b = corners[(k + 1) % n] as { x: number; y: number }
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
}

/** Whether a point lies inside a convex polygon whose corners run clockwise on screen (y down). */
function insidePolygon(corners: { x: number; y: number }[], x: number, y: number): boolean {
  for (let k = 0; k < corners.length; k++) {
    const a = corners[k] as { x: number; y: number }
    const b = corners[(k + 1) % corners.length] as { x: number; y: number }
    if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < 0) return false
  }
  return true
}

/** Sun: a hexagon, its outline bright and its face speckled dim, with a ray out of each of its six corners. */
function sunTargets(rand: () => number): Target[] {
  const out: Target[] = []
  const core = 0.44
  const corners = hexCorners(core)
  const edge = Math.round(COUNT * 0.42)
  const face = Math.round(COUNT * 0.16)
  const rays = COUNT - edge - face
  for (let i = 0; i < edge; i++) {
    const p = alongOutline(corners, i / edge + rand() * 0.004)
    const n = Math.hypot(p.x, p.y) || 1
    const jitter = (rand() - 0.5) * 0.05
    out.push({ x: p.x + (p.x / n) * jitter, y: p.y + (p.y / n) * jitter, weight: 1 })
  }
  while (out.length < edge + face) {
    const x = (rand() * 2 - 1) * core
    const y = (rand() * 2 - 1) * core
    if (insidePolygon(hexCorners(core - 0.08), x, y)) out.push({ x, y, weight: 0.22 })
  }
  for (let i = 0; i < rays; i++) {
    const ray = i % 6
    // Each ray leaves its corner along the corner's own direction, a little gap out from it.
    const a = -Math.PI / 2 + (ray * Math.PI) / 3
    const t = rand()
    const r = 0.6 + t * 0.32
    // Each ray tapers toward its tip, so it reads as a ray, not an arrow.
    const side = (rand() - 0.5) * 0.07 * (1 - t * 0.6)
    out.push({
      x: Math.cos(a) * r - Math.sin(a) * side,
      y: Math.sin(a) * r + Math.cos(a) * side,
      weight: 1
    })
  }
  return out
}

/**
 * Moon: a faceted crescent, a hexagon with a smaller hexagon cut out of it off-centre, so it keeps the hexagon's
 * straight sides and corners and ends in two broad, pointed horns. Its two outlines are bright and its body dim.
 */
function moonTargets(rand: () => number): Target[] {
  const out: Target[] = []
  const outer = hexCorners(0.82)
  const cut = hexCorners(0.7, 0.4, -0.3)
  const insideCut = (x: number, y: number) => insidePolygon(cut, x, y)
  const insideBody = (x: number, y: number) => insidePolygon(outer, x, y)
  const edge = Math.round(COUNT * 0.7)
  // The outer outline runs where the hexagon is not cut; the inner one is the cut's outline inside the hexagon.
  // Walk both in fine steps and keep the visible points, then spread `edge` specks along them.
  const arc: { x: number; y: number }[] = []
  const steps = 900
  for (let i = 0; i < steps; i++) {
    const o = alongOutline(outer, i / steps)
    if (!insideCut(o.x, o.y)) arc.push(o)
    const c = alongOutline(cut, i / steps)
    if (insideBody(c.x, c.y)) arc.push(c)
  }
  for (let i = 0; i < edge; i++) {
    const p = arc[Math.floor((i / edge) * arc.length)] ?? { x: 0, y: 0 }
    const n = Math.hypot(p.x, p.y) || 1
    const jitter = (rand() - 0.5) * 0.05
    out.push({ x: p.x + (p.x / n) * jitter, y: p.y + (p.y / n) * jitter, weight: 1 })
  }
  while (out.length < COUNT) {
    const x = (rand() * 2 - 1) * 0.82
    const y = (rand() * 2 - 1) * 0.82
    if (insideBody(x * 1.1, y * 1.1) && !insideCut(x * 0.9 + 0.04, y * 0.9 - 0.03)) {
      out.push({ x, y, weight: 0.22 })
    }
  }
  return out
}

/** Both shapes' targets, each sorted by angle so speck `i` travels a short, sweeping path between them. */
function buildShapes(): Record<GlyphShape, Target[]> {
  const rand = seeded(7)
  const byAngle = (a: Target, b: Target) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x)
  return { sun: sunTargets(rand).sort(byAngle), moon: moonTargets(rand).sort(byAngle) }
}

const SHAPES = buildShapes()

/** How large the icon is drawn, in CSS pixels from its centre to its edge. */
const ICON_RADIUS = 20

// The spring every speck rides to its target. Each speck gets its own stiffness around these, so a
// change streams in rather than moving as one block; the swirl bends each path into a short arc.
const STIFFNESS = 520
const DAMPING = 0.72
const SWIRL = 0.34
// How much of last frame each pixel keeps: short motion trails, gone once the specks settle.
const TRAIL = 0.62
const FLASH_DECAY = 2.4

interface Speck {
  x: number
  y: number
  vx: number
  vy: number
  weight: number
  stiffness: number
  swirl: number
}

export interface ParticleGlyphColors {
  /** The colour of a settled speck, as 0xRRGGBB. */
  ink: number
  /** The colour of a moving or lit speck, as 0xRRGGBB. */
  accent: number
}

export class ParticleGlyph {
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly specks: Speck[]
  private shape: GlyphShape | null = null
  private colors: ParticleGlyphColors = { ink: 0, accent: 0 }
  private flash = 0
  private width = 0
  private height = 0
  private scale = 1
  private ink = new Float32Array(0)
  private lit = new Float32Array(0)
  private image: ImageData | null = null
  private frame = 0
  private last = 0
  private readonly resizer: ResizeObserver

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('ParticleGlyph: no 2D canvas')
    this.canvas = canvas
    this.ctx = ctx
    const rand = seeded(11)
    // Every speck starts outside the icon on a wide ring, so the first shape streams in from around it.
    this.specks = Array.from({ length: COUNT }, (_, i) => {
      const a = (i / COUNT) * Math.PI * 2 + rand() * 0.6
      const r = 1.7 + rand() * 0.6
      return {
        x: Math.cos(a) * r,
        y: Math.sin(a) * r,
        vx: 0,
        vy: 0,
        weight: 0,
        stiffness: STIFFNESS * (0.55 + rand() * 0.9),
        swirl: SWIRL * (rand() < 0.5 ? -1 : 1) * (0.6 + rand() * 0.8)
      }
    })
    this.resizer = new ResizeObserver(() => this.resize())
    this.resizer.observe(canvas)
    this.resize()
  }

  /** Sets the colours (theme numbers) and repaints. */
  setColors(colors: ParticleGlyphColors) {
    this.colors = colors
    this.wake()
  }

  /** Streams the specks to `shape`. */
  show(shape: GlyphShape) {
    if (shape === this.shape) return
    this.shape = shape
    this.wake()
  }

  /** Lights the icon up: every speck takes the accent colour and bursts a little, then gathers and cools. */
  pulse() {
    this.flash = 1
    for (const s of this.specks) {
      const n = Math.hypot(s.x, s.y) || 1
      s.vx += (s.x / n) * 2.2
      s.vy += (s.y / n) * 2.2
    }
    this.wake()
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.resizer.disconnect()
  }

  private resize() {
    const box = this.canvas.getBoundingClientRect()
    const dpr = Math.min(window.devicePixelRatio || 1, 3)
    const w = Math.max(1, Math.round(box.width * dpr))
    const h = Math.max(1, Math.round(box.height * dpr))
    if (w === this.width && h === this.height) return
    this.width = w
    this.height = h
    this.scale = ICON_RADIUS * dpr
    this.canvas.width = w
    this.canvas.height = h
    this.ink = new Float32Array(w * h)
    this.lit = new Float32Array(w * h)
    this.image = this.ctx.createImageData(w, h)
    this.wake()
  }

  private wake() {
    if (this.frame) return
    this.last = performance.now()
    this.frame = requestAnimationFrame((now) => this.tick(now))
  }

  private tick(now: number) {
    this.frame = 0
    // A frame timestamp can precede the clock read in wake(), so dt is held to 0…1/30 s.
    const dt = Math.min(Math.max(0, (now - this.last) / 1000), 1 / 30)
    this.last = now
    const unsettled = this.step(dt)
    // Keep animating, with trails, while any speck still moves, sits off its target or glows; the
    // resting frame has none, so the icon at rest is crisp.
    const active = unsettled > 0.004 || this.flash > 0.01
    this.paint(active)
    if (active) this.frame = requestAnimationFrame((t) => this.tick(t))
  }

  /**
   * Advances the springs by `dt` seconds. Returns how unsettled the specks are: their mean speed plus
   * their mean distance from their targets, so a frame with no elapsed time still reads as unsettled.
   */
  private step(dt: number): number {
    const targets = this.shape ? SHAPES[this.shape] : null
    if (!targets) return 0
    this.flash = Math.max(0, this.flash - dt * FLASH_DECAY)
    const sub = 2
    const h = dt / sub
    let unsettled = 0
    this.specks.forEach((s, i) => {
      const t = targets[i] as Target
      const damping = 2 * Math.sqrt(s.stiffness) * DAMPING
      for (let k = 0; k < sub; k++) {
        const dx = t.x - s.x
        const dy = t.y - s.y
        const ax = dx * s.stiffness - dy * s.stiffness * s.swirl - s.vx * damping
        const ay = dy * s.stiffness + dx * s.stiffness * s.swirl - s.vy * damping
        s.vx += ax * h
        s.vy += ay * h
        s.x += s.vx * h
        s.y += s.vy * h
      }
      s.weight += (t.weight - s.weight) * Math.min(1, dt * 10)
      unsettled += Math.hypot(s.vx, s.vy) + Math.hypot(t.x - s.x, t.y - s.y) * 10
    })
    return unsettled / COUNT
  }

  /** Paints the specks; with `trails`, over a fading copy of the last frame, otherwise over a clear one. */
  private paint(trails: boolean) {
    const { width: w, height: h } = this
    const ink = this.ink
    const lit = this.lit
    const image = this.image
    if (!image) return
    const keep = trails ? TRAIL : 0
    const fresh = 1 - keep
    for (let i = 0; i < ink.length; i++) {
      ink[i] = (ink[i] as number) * keep
      lit[i] = (lit[i] as number) * keep
    }
    const cx = w / 2
    const cy = h / 2
    for (const s of this.specks) {
      const px = cx + s.x * this.scale - 0.5
      const py = cy + s.y * this.scale - 0.5
      const x0 = Math.floor(px)
      const y0 = Math.floor(py)
      if (x0 < -1 || y0 < -1 || x0 >= w || y0 >= h) continue
      // A speck glows with its speed and with the click's flash, and rests as ink.
      const glow = Math.min(1, Math.min(0.6, Math.hypot(s.vx, s.vy) * 0.08) + this.flash)
      const amount = s.weight * fresh * 1.5
      const fx = px - x0
      const fy = py - y0
      const corners: [number, number, number][] = [
        [x0, y0, (1 - fx) * (1 - fy)],
        [x0 + 1, y0, fx * (1 - fy)],
        [x0, y0 + 1, (1 - fx) * fy],
        [x0 + 1, y0 + 1, fx * fy]
      ]
      for (const [x, y, part] of corners) {
        if (x < 0 || y < 0 || x >= w || y >= h) continue
        const at = y * w + x
        ink[at] = (ink[at] as number) + amount * part * (1 - glow)
        lit[at] = (lit[at] as number) + amount * part * glow
      }
    }
    const { ink: inkColor, accent } = this.colors
    const ir = (inkColor >> 16) & 255
    const ig = (inkColor >> 8) & 255
    const ib = inkColor & 255
    const ar = (accent >> 16) & 255
    const ag = (accent >> 8) & 255
    const ab = accent & 255
    const data = image.data
    for (let i = 0; i < ink.length; i++) {
      const a = ink[i] as number
      const b = lit[i] as number
      const total = a + b
      const o = i * 4
      if (total < 0.002) {
        data[o + 3] = 0
        continue
      }
      const m = b / total
      data[o] = ir + (ar - ir) * m
      data[o + 1] = ig + (ag - ig) * m
      data[o + 2] = ib + (ab - ib) * m
      data[o + 3] = Math.min(255, total * 255)
    }
    this.ctx.putImageData(image, 0, 0)
  }
}
