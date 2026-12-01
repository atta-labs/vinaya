import { tokenHex } from '@vinaya/ui'

/* Vinaya Brain as a three.js object: a network of neurons and the energy between them, no surface and no outline.

   It grows from inside out: energy enters at given points and spreads from neuron to neuron in straight steps until
   it reaches the brain's limit. Seen from above the limit is a real brain's: an oval split down the middle into two
   hemispheres, each a half-oval rounded at its front and back; in height it has a brain's profile made of flat facets. The shape is felt through
   where the neurons sit, through faint horizontal sections drawn through each hemisphere, and through the icon's
   folds lying on its top. After that neurons fire, up to three at a time: a few walks hop outward from each along
   straight lines and fade.

   Brain-local units: front is +z, up +y, the hemispheres either side of x = 0, about 2 long. The host scales and
   places the group. Colours are theme tokens only: the neurons, dust and lines in --foreground, the energy in
   --ring, read through `tokenHex` and repainted by `retheme()`. */

/* ── the limit. Seen from above it is a brain's, drawn in straight facets (HEMI): two hemispheres side by side,
   narrower and pointed at the front, widest behind the middle, the back broad and flatter; along the middle they
   touch, and at the front and the back the fissure opens into a notch where the two ends part. In
   height it has a brain's profile made of flat facets: each
   hemisphere is broad and nearly flat on top, highest about a third of the way out, dips only a little into the split
   (two low mountains side by side, as a real brain seen from the front), rounds down to its outer side and down to its
   front and back; the base is flatter. Every profile below is piecewise linear, [position,
   height] pairs: across runs from the split (0) to the outer side (1), along from the middle (0) to the front or
   back point (1). ── */
const HW = 0.66
const HL = 1.0
const HH = 0.44 // the top's highest point: low, so the brain reads as a cap over the harness, not a dome
const HB = 0.3 // the base's lowest point: flatter than the top
const GAP = 0.006 // the hemispheres touch along the middle at the base; the fold between them comes from the profile
/* how far the halves part toward the top, per unit of height: none, so they touch along the middle and only the
   rounded tops show the split */
const SPLIT_OPEN = 0
/* below its widest cut (level 0) the brain tucks in toward the ground, as a real brain's underside does: at the ground
   it is TUCK_X narrower across and TUCK_Z shorter front to back */
const TUCK_X = 0.2
const TUCK_Z = 0.1
/* the cerebellum: two flattened lobes under the back of the brain, on the ground, either side of the middle, drawn
   only as dust on their back faces, so they read from behind and stay quiet from above. Centre and radii in fractions
   of HW (across) and HL (along); its height runs from the ground up CEREBELLUM_RISE of the way to level 0. */
const CEREBELLUM = { x: 0.3, z: -0.64, rx: 0.27, rz: 0.27 }
const CEREBELLUM_RISE = 0.6
const TOP_ACROSS = [
  [0, 0.7],
  [0.05, 0.87],
  [0.14, 0.96],
  [0.32, 1],
  [0.6, 0.95],
  [0.85, 0.78],
  [1, 0.5]
]
const TOP_ALONG = [
  [0, 1],
  [0.5, 0.92],
  [0.82, 0.64],
  [1, 0.26]
]
const BASE_ACROSS = [
  [0, 0.65],
  [0.42, 1],
  [1, 0.5]
]
const BASE_ALONG = [
  [0, 1],
  [0.66, 0.82],
  [1, 0.3]
]
/* the border: the shape cut flat at its widest (level 0), the oval round each hemisphere, open at the split.
   The brain's other lines run across it, left to right (CROSS_LINES), and come down onto this border at both ends. */
const SECTION_LEVELS = [0]
/* the border is twice as strong as the brain's other lines and smoothed; it can also be drawn toward a circle round
   each hemisphere (OUTLINE_ROUND), which the oval plan no longer needs */
const OUTLINE_WEIGHT = 0 // 0: the border is not drawn; it still shapes the brain and catches the cross-lines
const OUTLINE_ROUND = 0
/* the plan: one hemisphere's outline as straight facets, [across, along] in fractions of HW and HL, the right-hand
   one (the left mirrors it), from the front of the split round the outside to the back of the split. A brain from
   above, faceted: narrower and pointed at the front, widest behind the middle, the back broad, flatter and squared
   off; along the middle it lies on the split, and at each end it leaves the split so the halves part in a notch. */
const HEMI = [
  [0, 0.88],
  [0.16, 1],
  [0.44, 0.96],
  [0.7, 0.8],
  [0.86, 0.52],
  [0.94, 0.16],
  [1, -0.26],
  [0.97, -0.6],
  [0.86, -0.86],
  [0.54, -0.99],
  [0.2, -1],
  [0, -0.93]
].map(([a, b]) => [a * HW, b * HL])
/* where a line across at z cuts the outline: [inner, outer] x, or null past the ends */
const spanAt = (z) => {
  let lo = Number.POSITIVE_INFINITY
  let hi = Number.NEGATIVE_INFINITY
  for (let i = 0; i < HEMI.length; i++) {
    const [ax, az] = HEMI[i]
    const [bx, bz] = HEMI[(i + 1) % HEMI.length]
    if ((z - az) * (z - bz) > 0 || az === bz) continue
    const x = ax + ((bx - ax) * (z - az)) / (bz - az)
    lo = Math.min(lo, x)
    hi = Math.max(hi, x)
  }
  return hi > lo ? [Math.max(GAP, lo), hi] : null
}
const outerEdge = (zf) => spanAt(zf * HL)?.[1] ?? 0
const innerEdge = (zf) => spanAt(zf * HL)?.[0] ?? 0
/* the cross-lines: hairlines running across each hemisphere's top, left to right, at these positions from the front
   point (+1) to the back point (-1); from above they read like the icon's folds, in perspective they draw the profile */
const CROSS_LINES = [0.84, 0.66, 0.48, 0.3, 0.12, -0.06, -0.24, -0.42, -0.6, -0.78]
const piecewise = (pts, x) => {
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i]
    const [x1, y1] = pts[i + 1]
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)
  }
  return pts[pts.length - 1][1]
}
/* where p sits in its hemisphere's plan: [across, along], or null outside it */
const plan = ([x, , z]) => {
  const zf = z / HL
  if (Math.abs(zf) >= 1) return null
  const a = innerEdge(zf)
  const b = outerEdge(zf)
  const u = (Math.abs(x) - a) / (b - a)
  return b > a && u >= 0 && u <= 1 ? [u, Math.abs(zf)] : null
}
const topHeight = (u, w) => HH * piecewise(TOP_ACROSS, u) * piecewise(TOP_ALONG, w)
const baseDepth = (u, w) => HB * piecewise(BASE_ACROSS, u) * piecewise(BASE_ALONG, w)
/* 0 deep inside a hemisphere, 1 on the limit, above 1 outside. Below level 0 the limit is the base, or, when the
   host gives a floor, the floor itself: the brain then reaches all the way down to whatever it stands on. */
const reachWith = (floor) => (p) => {
  const q = plan(p)
  if (!q) return 2
  const [u, w] = q
  const lim = p[1] >= 0 ? topHeight(u, w) : floor ? -floor(p[0], p[2]) : baseDepth(u, w)
  return Math.max(Math.abs(u - 0.5) * 2, w, Math.abs(p[1]) / lim)
}
/* The icon's folds on its 56-unit grid (front at the top), left hemisphere; the right one mirrors it. */
const ICON_FOLDS_LEFT = [
  [
    [14, 15],
    [19, 15],
    [22, 20.2]
  ],
  [
    [11.5, 26],
    [16.5, 26],
    [19.5, 31.2],
    [24.5, 31.2]
  ],
  [
    [13, 39],
    [18, 39],
    [21, 44.2]
  ]
]
const ICON_FOLDS = [...ICON_FOLDS_LEFT, ...ICON_FOLDS_LEFT.map((f) => f.map(([x, y]) => [56 - x, y]))]

function mulberry32(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
/* a plan position (across, along, side, front or back) as a brain-local x and z */
const planPoint = (u, w, side, front) => {
  const zf = front * w
  const a = innerEdge(zf)
  return [side * (a + u * Math.max(0, outerEdge(zf) - a)), zf * HL]
}

/* ── the geometry, pure data. `floor(x, z)`, when given, is the height (brain-local, below level 0) of the surface the
   brain stands on: the base, the border and the cross-lines' ends then lie on it instead of floating at level 0. ── */
function brainGeometry(seed, floor) {
  const rnd = mulberry32(seed)
  const reach = reachWith(floor)
  const inside = (p) => reach(p) <= 1
  /* the ground under a plan point: the floor, or level 0 */
  const ground = (x, z) => (floor ? floor(x, z) : 0)
  let lowest = -HB
  if (floor) {
    for (let i = 0; i <= 20; i++) {
      for (let j = 0; j <= 20; j++) lowest = Math.min(lowest, floor((i / 10 - 1) * HW, (j / 10 - 1) * HL))
    }
  }
  const ray = (cx, y, a, keep) => {
    let lo = 0
    let hi = 2.5
    for (let k = 0; k < 24; k++) {
      const m = (lo + hi) / 2
      const q = plan([cx + Math.cos(a) * m, 0, Math.sin(a) * m])
      if (q && keep(q)) lo = m
      else hi = m
    }
    return [cx + Math.cos(a) * lo, y, Math.sin(a) * lo]
  }
  /* a cut round a hemisphere's peak at height y, rounded: each point drawn toward the mean radius */
  const LOOP_N = 240
  const roundedLoop = (cx, y, keep) => {
    const loop = []
    for (let i = 0; i < LOOP_N; i++) loop.push(ray(cx, y, (i / LOOP_N) * Math.PI * 2, keep))
    const rad = loop.map((p) => Math.hypot(p[0] - cx, p[2]))
    const mean = rad.reduce((a, b) => a + b, 0) / rad.length
    return loop.map((p, i) => {
      const k = (rad[i] * (1 - OUTLINE_ROUND) + mean * OUTLINE_ROUND) / (rad[i] || 1)
      return [cx + (p[0] - cx) * k, y, p[2] * k]
    })
  }
  const peakX = (side, level) => side * (GAP + (level >= 0 ? 0.32 : 0.42) * (HW - GAP))
  /* the footprint: the border's rounded cut is the brain's widest area, and nothing above may reach outside it */
  const foot = new Map(
    [-1, 1].map((side) => {
      const cx = peakX(side, 0)
      return [side, { cx, rad: roundedLoop(cx, 0, () => true).map((p) => Math.hypot(p[0] - cx, p[2])) }]
    })
  )
  const inFoot = (x, z) => {
    const { cx, rad } = foot.get(x < 0 ? -1 : 1)
    const a = (Math.atan2(z, x - cx) + Math.PI * 2) % (Math.PI * 2)
    const f = (a / (Math.PI * 2)) * LOOP_N
    const i = Math.floor(f) % LOOP_N
    const r = rad[i] + (rad[(i + 1) % LOOP_N] - rad[i]) * (f - Math.floor(f))
    return Math.hypot(x - cx, z) <= r * 0.995
  }
  /* neurons, leaning toward the limit so the network itself traces the shape; none in the split */
  const nodes = []
  while (nodes.length < 240) {
    const p = [(rnd() * 2 - 1) * HW, lowest + rnd() * (HH - lowest), (rnd() * 2 - 1) * HL]
    const ok = inside(p) && inFoot(p[0], p[2]) && Math.abs(p[0]) > GAP + 0.03 && reach(p) < 0.97
    if (ok && (reach(p) > 0.62 || rnd() < 0.4)) nodes.push(p)
  }
  /* each neuron wired to its nearest neighbours on its own side only: nothing crosses the split */
  const adj = nodes.map(() => [])
  const seen = new Set()
  const link = (a, b) => {
    const key = a < b ? `${a}-${b}` : `${b}-${a}`
    if (seen.has(key)) return
    seen.add(key)
    adj[a].push(b)
    adj[b].push(a)
  }
  nodes.forEach((p, i) => {
    nodes
      .map((q, j) => [j, dist(p, q)])
      .filter(([j, d]) => j !== i && d < 0.4 && Math.sign(nodes[j][0]) === Math.sign(p[0]))
      .sort((a, b) => a[1] - b[1])
      .slice(0, 4)
      .forEach(([j]) => {
        link(i, j)
      })
  })
  /* the soft limit: dust on the top and base surfaces, most of it on the creases that run across */
  const dust = []
  const alongCreases = [0.5, 0.82]
  for (let i = 0; dust.length < 1100 && i < 40000; i++) {
    const u = rnd()
    const w = rnd()
    const onCrease = alongCreases.some((c) => Math.abs(w - c) < 0.015)
    if (!onCrease && rnd() > 0.3) continue
    const [x, z] = planPoint(u, w, rnd() < 0.5 ? -1 : 1, rnd() < 0.5 ? -1 : 1)
    if (!inFoot(x, z)) continue
    dust.push([x, rnd() < 0.78 ? topHeight(u, w) : floor ? floor(x, z) : -baseDepth(u, w), z])
  }
  /* sections: the shape cut by horizontal planes, one hairline per hemisphere at each height, found by walking out
     from the hemisphere's highest (or deepest) point; the widest is the brain's outline */
  const lines = []
  /* the border's paths per side, kept so the cross-lines can come down onto it */
  const border = new Map([
    [-1, []],
    [1, []]
  ])
  SECTION_LEVELS.forEach((level, li) => {
    for (const side of [-1, 1]) {
      const cx = peakX(side, level)
      const y = level >= 0 ? level * HH : level * HB
      const keep = level >= 0 ? ([u, w]) => topHeight(u, w) >= y : ([u, w]) => baseDepth(u, w) >= -y
      const round = roundedLoop(cx, y, keep)
      /* no edge along the split: the loop is cut where it runs against the split, so the halves stay apart; the cut
         starts where the loop does, so a run never wraps */
      const start = round.findIndex((p) => side * p[0] <= GAP + 0.04 * (HW - GAP))
      let run = []
      for (let j = 0; j <= round.length; j++) {
        const p = round[(start + j) % round.length]
        if (side * p[0] > GAP + 0.04 * (HW - GAP)) run.push(p)
        else {
          if (run.length > 1) addBorder(run, li, side, level)
          run = []
        }
      }
      if (run.length > 1) addBorder(run, li, side, level)
    }
  })
  function addBorder(run, li, side, level) {
    /* the widest cut, the border, lies on the ground */
    /* the border keeps the outline's corners; other cuts are smoothed */
    const path = (level === 0 ? run : smooth(run, 2)).map((p) => (level === 0 ? [p[0], ground(p[0], p[2]), p[2]] : p))
    if (OUTLINE_WEIGHT > 0) lines.push({ path, order: li, weight: OUTLINE_WEIGHT })
    if (level === 0) border.get(side).push(path)
  }
  /* where the border crosses depth z on a side's outer edge: the outermost crossing, or null with no border */
  const borderAt = (side, z) => {
    let best = null
    for (const path of border.get(side)) {
      for (let i = 0; i < path.length - 1; i++) {
        const [a, b] = [path[i], path[i + 1]]
        if ((z - a[2]) * (z - b[2]) > 0 || a[2] === b[2]) continue
        const x = a[0] + ((b[0] - a[0]) * (z - a[2])) / (b[2] - a[2])
        if (best === null || side * x > side * best) best = x
      }
    }
    return best
  }
  /* the cross-lines: across each hemisphere's top surface at a fixed distance front to back, from near the split to the
     outer side, following the profile; at its outer end each comes down onto the border, landing exactly on it, so it
     is a rib standing on the outline, never a line floating over the fabric */
  CROSS_LINES.forEach((zf, ci) => {
    for (const side of [-1, 1]) {
      let run = []
      const flush = () => {
        if (run.length > 1) {
          const last = run[run.length - 1]
          // down onto the outline at the outer side only, so the fissure stays clear
          const xb = borderAt(side, last[2]) ?? last[0]
          const path = [...run, [xb, ground(xb, last[2]), last[2]]]
          lines.push({ path, order: SECTION_LEVELS.length + ci * 0.25 })
        }
        run = []
      }
      for (let k = 0; k <= 48; k++) {
        const u = 0.05 + (0.95 * k) / 48
        const x = side * (GAP + u * (HW - GAP))
        const z = zf * HL
        const q = plan([x, 0, z])
        if (q && inFoot(x, z)) run.push([x, topHeight(q[0], q[1]) * 1.003, z])
        else flush()
      }
      flush()
    }
  })
  /* the icon's folds, lying on the top surface and following it */
  const toPlan = ([ix, iy]) => {
    const side = ix < 28 ? -1 : 1
    const u = (Math.abs(ix - 28) - 1.25) / (20 - 1.25)
    const z = ((28 - iy) / 24) * HL
    return [side * (GAP + u * (HW - GAP)), z]
  }
  ICON_FOLDS.forEach((f, fi) => {
    const path = []
    for (let i = 0; i < f.length - 1; i++) {
      const a = toPlan(f[i])
      const b = toPlan(f[i + 1])
      for (let k = 0; k <= 12; k++) {
        if (k === 0 && i > 0) continue
        const x = a[0] + ((b[0] - a[0]) * k) / 12
        const z = a[1] + ((b[1] - a[1]) * k) / 12
        const q = plan([x, 0, z])
        if (q && inFoot(x, z)) path.push([x, topHeight(q[0], q[1]) * 1.004, z])
      }
    }
    lines.push({ path, order: SECTION_LEVELS.length + CROSS_LINES.length * 0.25 + fi * 0.3 })
  })
  /* the halves part toward the top; below level 0 the brain tucks in toward the ground, keeping each point's share of
     the depth so what lay on the ground still does */
  const part = (p) => [p[0] + Math.sign(p[0]) * Math.max(0, p[1]) * SPLIT_OPEN, p[1], p[2]]
  const tuck = (p) => {
    if (p[1] >= 0) return p
    const g = floor ? floor(p[0], p[2]) : -HB
    const t = Math.min(1, p[1] / g) ** 1.3
    const x = p[0] * (1 - TUCK_X * t)
    const z = p[2] * (1 - TUCK_Z * t)
    return [x, floor ? (p[1] / g) * floor(x, z) : p[1], z]
  }
  const shape = (p) => tuck(part(p))
  const out = {
    nodes: nodes.map(shape),
    adj,
    dust: dust.map(shape),
    lines: lines.map((l) => ({ ...l, path: l.path.map(shape) }))
  }
  /* the cerebellum, in place (after the tuck): each lobe a flattened half-ellipsoid on the ground, dust on its back
     face */
  const cb = CEREBELLUM
  for (const side of [-1, 1]) {
    const cx = side * cb.x * HW
    const cz = cb.z * HL
    const rx = cb.rx * HW
    const rz = cb.rz * HL
    const g = ground(cx, cz)
    const top = g * (1 - CEREBELLUM_RISE)
    /* a point on the lobe's back face at across a (−1…1) and height h (0 ground, 1 top): widest at the top, under the
       brain, rounding off toward the ground */
    const face = (a, h) => {
      const k = Math.sqrt(Math.max(0, 1 - 0.85 * (1 - h) ** 2))
      const x = cx + a * rx * k
      const z = cz - rz * k * Math.sqrt(Math.max(0, 1 - a * a))
      return [x, ground(x, z) + (top - g) * h + 0.004, z]
    }
    for (let i = 0; i < 90; i++) out.dust.push(face(rnd() * 2 - 1, rnd() * 0.95))
  }
  return out
}
/* Chaikin corner cutting on an open path, n times: keeps the ends, doubles the points, rounds every corner */
function smooth(path, n) {
  let p = path
  for (let k = 0; k < n; k++) {
    const out = [p[0]]
    for (let i = 0; i < p.length - 1; i++) {
      out.push(lerp3(p[i], p[i + 1], 0.25), lerp3(p[i], p[i + 1], 0.75))
    }
    out.push(p[p.length - 1])
    p = out
  }
  return p
}

/* ── shaders: points a pixel or two wide (neurons, dust, the feed) with a soft one-pixel edge, and the brain's lines
   (energy, sections, ribs, folds) as smooth strips. Plain GL points and lines are hard-edged single device pixels and
   look rough at any density; these keep their size in screen pixels and fade out over their last pixel. ── */
const PT_VS = `
  attribute float aGlow; attribute float aBirth; attribute float aSize; attribute vec3 aCol;
  uniform float uClock; uniform float uDpr; uniform float uNear;
  varying float vA; varying float vG; varying vec3 vCol; varying float vSize;
  void main() {
    vA = smoothstep(0.0, 0.8, uClock - aBirth) * (1.0 + uNear * 3.0); vG = aGlow; vCol = aCol; // brighter on approach
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    // uNear > 0 grows a point as the camera comes close to it (0: every point keeps its screen size)
    float near = 1.0 + uNear / max(0.001, -mv.z);
    gl_PointSize = aSize * (1.0 + aGlow * 0.7) * uDpr * near + 1.0; // one pixel more for the soft edge
    vSize = gl_PointSize;
    gl_Position = projectionMatrix * mv;
  }`
const PT_FS = `
  uniform vec3 uBase; uniform vec3 uFire; uniform float uAlpha; uniform float uTint;
  varying float vA; varying float vG; varying vec3 vCol; varying float vSize;
  void main() {
    // coverage of a disc of the drawn size, falling off over its outermost pixel
    float d = length(gl_PointCoord - 0.5) * vSize;
    float cover = clamp((vSize - 1.0) * 0.5 + 0.5 - d, 0.0, 1.0);
    if (cover <= 0.0) discard;
    vec3 fire = mix(uFire, vCol, uTint); // uTint 1: each point flares in its own colour (aCol)
    gl_FragColor = vec4(mix(uBase, fire, clamp(vG, 0.0, 1.0)), clamp(vA * (uAlpha + vG * 0.6), 0.0, 1.0) * cover); // a lit point flares, but stays a little see-through
    #include <colorspace_fragment>
  }`
/* A strip: each segment is a quad, its two ends (aStart, aEnd) given to all four corners; aT picks the end, aSide the
   edge. The quad is widened in screen space to uWidth device pixels plus one for the soft edge. */
const STRIP_VS = `
  attribute vec3 aStart; attribute vec3 aEnd; attribute float aT; attribute float aSide;
  uniform vec2 uRes; uniform float uWidth;
  varying float vSide;
  vec4 stripPosition() {
    vec4 a = projectionMatrix * modelViewMatrix * vec4(aStart, 1.0);
    vec4 b = projectionMatrix * modelViewMatrix * vec4(aEnd, 1.0);
    vec2 d = (b.xy / b.w - a.xy / a.w) * uRes;
    d = length(d) < 1e-6 ? vec2(1.0, 0.0) : normalize(d);
    vec4 c = aT < 0.5 ? a : b;
    c.xy += vec2(-d.y, d.x) * aSide * (uWidth * 0.5 + 1.0) * 2.0 / uRes * c.w;
    vSide = aSide;
    return c;
  }`
const STRIP_EDGE = `
  uniform float uWidth; varying float vSide;
  // coverage across the strip: full inside the line, falling off over its last pixel
  float stripCover() { return clamp(uWidth * 0.5 + 0.5 - abs(vSide) * (uWidth * 0.5 + 1.0), 0.0, 1.0); }`
const SEC_VS = `${STRIP_VS}
  attribute float aBirth; attribute float aWeight; uniform float uClock; varying float vA;
  void main() { vA = smoothstep(0.0, 0.6, uClock - aBirth) * aWeight; gl_Position = stripPosition(); }`
const SEC_FS = `${STRIP_EDGE}
  uniform vec3 uBase; uniform float uAlpha; varying float vA;
  void main() {
    gl_FragColor = vec4(uBase, vA * uAlpha * stripCover());
    #include <colorspace_fragment>
  }`
const SEG_VS = `${STRIP_VS}
  attribute float aGlow; attribute vec3 aCol; varying float vG; varying vec3 vC;
  void main() { vG = aGlow; vC = aCol; gl_Position = stripPosition(); }`
const SEG_FS = `${STRIP_EDGE}
  uniform float uAlpha; varying float vG; varying vec3 vC;
  void main() {
    gl_FragColor = vec4(vC, clamp(vG, 0.0, 1.0) * uAlpha * stripCover()); // energy stays see-through
    #include <colorspace_fragment>
  }`
/* the lines' widths, CSS pixels: the hairlines (sections, ribs, folds) and the energy */
const HAIRLINE_PX = 0.6
const ENERGY_PX = 0.8

/* a strip geometry for n segments: four corners each, two triangles */
function stripGeometry(THREE, n) {
  const g = new THREE.BufferGeometry()
  const v = n * 4
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(v * 3), 3))
  g.setAttribute('aStart', new THREE.Float32BufferAttribute(new Float32Array(v * 3), 3))
  g.setAttribute('aEnd', new THREE.Float32BufferAttribute(new Float32Array(v * 3), 3))
  const t = new Float32Array(v)
  const side = new Float32Array(v)
  const index = new Uint32Array(n * 6)
  for (let i = 0; i < n; i++) {
    t.set([0, 0, 1, 1], i * 4)
    side.set([-1, 1, -1, 1], i * 4)
    const b = i * 4
    index.set([b, b + 1, b + 2, b + 1, b + 3, b + 2], i * 6)
  }
  g.setAttribute('aT', new THREE.Float32BufferAttribute(t, 1))
  g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1))
  g.setIndex(new THREE.BufferAttribute(index, 1))
  return g
}
/* segment i's two ends, on all four of its corners */
function setStrip(g, i, a, b) {
  const s = g.getAttribute('aStart')
  const e = g.getAttribute('aEnd')
  for (let c = 0; c < 4; c++) {
    s.setXYZ(i * 4 + c, a[0], a[1], a[2])
    e.setXYZ(i * 4 + c, b[0], b[1], b[2])
  }
}
/* a per-end value on segment i: va on its start corners, vb on its end corners */
function setStripEnds(attr, i, va, vb) {
  const k = attr.itemSize
  for (let c = 0; c < 4; c++) {
    const v = c < 2 ? va : vb
    for (let j = 0; j < k; j++) attr.array[(i * 4 + c) * k + j] = k === 1 ? v : v[j]
  }
}
function stripMaterial(THREE, vertexShader, fragmentShader, uniforms) {
  return new THREE.ShaderMaterial({
    uniforms: { uRes: { value: new THREE.Vector2(1, 1) }, uWidth: { value: 1 }, ...uniforms },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide // a strip's winding follows its screen direction
  })
}

const isDark = () => document.documentElement.dataset.theme === 'dark'
/* the brain's tokens as hexes, or null while any cannot be read yet: --foreground for the neurons and lines, --ring
   for the growth's energy, and the loop's ramp (--warning, --destructive, --success) for the firing */
function readBrainPalette() {
  try {
    return {
      fg: tokenHex('--foreground'),
      fire: tokenHex('--ring'),
      ramp: [tokenHex('--warning'), tokenHex('--destructive'), tokenHex('--success')],
      dark: isDark()
    }
  } catch {
    return null // a preview frame whose theme has not landed yet: keep the current colours
  }
}

function pointsGeometry(THREE, arr, size) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(arr.flat(), 3))
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(new Float32Array(arr.length), 1))
  g.setAttribute('aBirth', new THREE.Float32BufferAttribute(new Float32Array(arr.length), 1))
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(arr.map(size), 1))
  g.setAttribute('aCol', new THREE.Float32BufferAttribute(new Float32Array(arr.length * 3), 3))
  return g
}
function pointsMaterial(THREE) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color() },
      uFire: { value: new THREE.Color() },
      uAlpha: { value: 0 },
      uClock: { value: 1e4 },
      uDpr: { value: 1 },
      uNear: { value: 0 },
      uTint: { value: 0 }
    },
    vertexShader: PT_VS,
    fragmentShader: PT_FS,
    transparent: true,
    depthWrite: false
  })
}

export function buildBrain(THREE, { seed = 7, motion = true, floor = null } = {}) {
  const geo = brainGeometry(seed, floor)
  const rnd = mulberry32(seed * 13 + 5)
  const lin = (hex) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace)
  const group = new THREE.Group()
  group.name = 'vinaya-brain'

  const nodeGeo = pointsGeometry(THREE, geo.nodes, () => 1.5 + rnd() * 1.1)
  const nodeMat = pointsMaterial(THREE)
  const dustGeo = pointsGeometry(THREE, geo.dust, () => 1)
  const dustMat = pointsMaterial(THREE)
  /* energy: one pool of straight segments, used by the growth and by the firing */
  const MAXS = 700
  const segGeo = stripGeometry(THREE, MAXS)
  segGeo.setAttribute('aGlow', new THREE.Float32BufferAttribute(new Float32Array(MAXS * 4), 1))
  segGeo.setAttribute('aCol', new THREE.Float32BufferAttribute(new Float32Array(MAXS * 12), 3))
  const segMat = stripMaterial(THREE, SEG_VS, SEG_FS, { uAlpha: { value: 0.55 } })
  /* the sections and the folds: hairlines, drawn in one after another once the growth is done */
  const secSegs = []
  for (const { path, order, weight = 1 } of geo.lines) {
    for (let i = 0; i < path.length - 1; i++) {
      secSegs.push({
        a: path[i],
        b: path[i + 1],
        order,
        weight,
        u0: i / (path.length - 1),
        u1: (i + 1) / (path.length - 1)
      })
    }
  }
  const secGeo = stripGeometry(THREE, secSegs.length)
  secSegs.forEach((sg, i) => {
    setStrip(secGeo, i, sg.a, sg.b)
  })
  secGeo.setAttribute('aBirth', new THREE.Float32BufferAttribute(new Float32Array(secSegs.length * 4), 1))
  const secWeight = new THREE.Float32BufferAttribute(new Float32Array(secSegs.length * 4), 1)
  secSegs.forEach((sg, i) => {
    setStripEnds(secWeight, i, sg.weight, sg.weight)
  })
  secGeo.setAttribute('aWeight', secWeight)
  const secMat = stripMaterial(THREE, SEC_VS, SEC_FS, {
    uBase: { value: new THREE.Color() },
    uAlpha: { value: 0 },
    uClock: { value: 1e4 }
  })
  const sections = new THREE.Mesh(secGeo, secMat)
  sections.frustumCulled = false
  const dust = new THREE.Points(dustGeo, dustMat)
  const nodes = new THREE.Points(nodeGeo, nodeMat)
  const energy = new THREE.Mesh(segGeo, segMat)
  energy.frustumCulled = false
  for (const o of [sections, dust, nodes, energy]) o.renderOrder = 12
  group.add(sections, dust, nodes, energy)
  const pointMats = [nodeMat, dustMat]

  let clock = 1e4
  let nextFire = Number.POSITIVE_INFINITY
  let segs = []
  let births = new Float32Array(geo.nodes.length).fill(-100)
  let groupId = 0
  let ring = new THREE.Color()
  let ink = new THREE.Color()
  nodeMat.uniforms.uTint.value = 1
  /* a neuron's flare colour */
  const tint = (i, c) => {
    const nc = nodeGeo.getAttribute('aCol')
    nc.setXYZ(i, c.r, c.g, c.b)
    nc.needsUpdate = true
  }
  let ramp = [new THREE.Color(), new THREE.Color(), new THREE.Color()]
  const tmp = new THREE.Color()
  /* the loop's colours along a firing walk, as the infinity's current runs them: amber, then red, then green */
  const rampAt = (f) =>
    f < 0.5 ? tmp.copy(ramp[0]).lerp(ramp[1], f * 2) : tmp.copy(ramp[1]).lerp(ramp[2], (f - 0.5) * 2)

  function retheme() {
    const p = readBrainPalette()
    if (!p) return
    /* a neuron flares in its own colour (aCol): the ink by default, a loop colour where the cursor or a walk lit it */
    for (const m of pointMats) {
      m.uniforms.uBase.value.copy(lin(p.fg))
      m.uniforms.uFire.value.copy(lin(p.fg))
    }
    ink = lin(p.fg)
    const nc = nodeGeo.getAttribute('aCol')
    for (let i = 0; i < geo.nodes.length; i++) nc.setXYZ(i, ink.r, ink.g, ink.b)
    nc.needsUpdate = true
    ring = lin(p.fire)
    ramp = p.ramp.map(lin)
    secMat.uniforms.uBase.value.copy(lin(p.fg))
    secMat.uniforms.uAlpha.value = p.dark ? 0.055 : 0.075
    /* at rest the neurons and dust are faint; a neuron that lights flares, still a little see-through */
    nodeMat.uniforms.uAlpha.value = p.dark ? 0.2 : 0.24
    dustMat.uniforms.uAlpha.value = p.dark ? 0.1 : 0.12
    /* the energy: lower in dark, where it adds up */
    segMat.uniforms.uAlpha.value = p.dark ? 0.4 : 0.55
    for (const m of [...pointMats, segMat, secMat]) {
      m.blending = p.dark ? THREE.AdditiveBlending : THREE.NormalBlending
      m.needsUpdate = true
    }
  }
  /* point sizes and line widths are CSS pixels: pass the canvas size (CSS pixels) and the renderer's pixel ratio */
  function setResolution(w, h, dpr) {
    for (const m of pointMats) m.uniforms.uDpr.value = dpr
    for (const m of [secMat, segMat]) m.uniforms.uRes.value.set(w * dpr, h * dpr)
    secMat.uniforms.uWidth.value = HAIRLINE_PX * dpr
    segMat.uniforms.uWidth.value = ENERGY_PX * dpr
  }
  function setBirths(nodeBirth, dustBirth, linesStart) {
    const sb = secGeo.getAttribute('aBirth')
    secSegs.forEach((sg, i) => {
      setStripEnds(sb, i, linesStart + sg.order * 0.12 + sg.u0 * 0.7, linesStart + sg.order * 0.12 + sg.u1 * 0.7)
    })
    sb.needsUpdate = true
    const nb = nodeGeo.getAttribute('aBirth')
    const db = dustGeo.getAttribute('aBirth')
    nb.array.set(nodeBirth)
    db.array.set(dustBirth)
    nb.needsUpdate = true
    db.needsUpdate = true
    births = nodeBirth
  }

  /* Grow: energy enters at `entries` (brain-local points; by default under the middle) and spreads from neuron to
     neuron, picking its way outward, each neuron lighting as the energy reaches it. The limit's dust fades in where
     the growth has reached it; the sections and folds draw in last. */
  function grow({ entries = null, delay = 0 } = {}) {
    clock = 0
    segs = []
    const n = geo.nodes.length
    const nearest = (e) => {
      let best = 0
      let bd = 9
      geo.nodes.forEach((p, i) => {
        const d = dist(p, e)
        if (d < bd) {
          bd = d
          best = i
        }
      })
      return best
    }
    const starts = (
      entries ?? [
        [-0.2, -0.25, 0],
        [0.2, -0.25, 0]
      ]
    ).map(nearest)
    const birth = new Float32Array(n).fill(Number.POSITIVE_INFINITY)
    const parent = new Int32Array(n).fill(-1)
    const done = new Uint8Array(n)
    for (const s of starts) birth[s] = delay + rnd() * 0.1
    for (let k = 0; k < n; k++) {
      let u = -1
      for (let i = 0; i < n; i++)
        if (!done[i] && birth[i] < Number.POSITIVE_INFINITY && (u < 0 || birth[i] < birth[u])) u = i
      if (u < 0) break
      done[u] = 1
      for (const v of geo.adj[u]) {
        const t = birth[u] + dist(geo.nodes[u], geo.nodes[v]) * 1.9 + rnd() * 0.15
        if (t < birth[v]) {
          birth[v] = t
          parent[v] = u
        }
      }
    }
    let last = 0
    for (let i = 0; i < n; i++) {
      if (birth[i] === Number.POSITIVE_INFINITY) birth[i] = delay + 3
      last = Math.max(last, birth[i])
      if (parent[i] >= 0) {
        segs.push({
          a: geo.nodes[parent[i]],
          b: geo.nodes[i],
          t0: birth[parent[i]],
          t1: birth[i],
          end: birth[i],
          tau: 0.7,
          group: 0
        })
      }
    }
    const dustBirth = geo.dust.map((p) => {
      let bd = 9
      let bt = 0
      geo.nodes.forEach((q, i) => {
        const d = dist(p, q)
        if (d < bd) {
          bd = d
          bt = birth[i]
        }
      })
      return bt + 0.4 + rnd() * 0.4
    })
    setBirths(birth, dustBirth, last + 0.1)
    nextFire = motion ? last + 1.8 : Number.POSITIVE_INFINITY
  }
  /* everything in place at once, nothing moving: reduced motion */
  function revealAll() {
    clock = 1e4
    segs = []
    setBirths(
      new Float32Array(geo.nodes.length).fill(-100),
      geo.dust.map(() => -100),
      -100
    )
    nextFire = Number.POSITIVE_INFINITY
  }

  /* Firing: one neuron lights; 3–4 walks leave it, hop by hop along straight lines to neighbours further out, some
     short, some long; a walk may branch once. Each walk fades together once it has arrived. */
  const SPEED = 0.9
  function walk(from, hops, t0, canBranch, origin, g, visited) {
    const path = []
    let cur = from
    let t = t0
    let branch = canBranch
    for (let h = 0; h < hops; h++) {
      const opts = geo.adj[cur].filter((v) => !visited.has(v))
      if (!opts.length) break
      let next = opts[0]
      let score = -1
      for (const v of opts) {
        const sc = dist(geo.nodes[v], geo.nodes[origin]) + rnd() * 0.25
        if (sc > score) {
          score = sc
          next = v
        }
      }
      visited.add(next)
      const t1 = t + dist(geo.nodes[cur], geo.nodes[next]) / SPEED
      path.push({ a: geo.nodes[cur], b: geo.nodes[next], t0: t, t1, tau: 0.45, group: g, node: next, hop: h })
      if (branch && h >= 1 && rnd() < 0.45) {
        branch = false
        walk(cur, 1 + Math.floor(rnd() * 3), t, false, origin, g, visited)
      }
      t = t1
      cur = next
    }
    /* each hop takes its place on the loop's ramp: the walk starts amber and arrives green */
    for (const s of path) {
      s.end = t
      s.f0 = s.hop / path.length
      s.f1 = (s.hop + 1) / path.length
      segs.push(s)
    }
  }
  /* the cursor: neurons near the pointer's ray light up, and now and then one sends a short walk */
  const nodeVecs = geo.nodes.map((p) => new THREE.Vector3(p[0], p[1], p[2]))
  const toLocal = new THREE.Matrix4()
  const localRay = new THREE.Ray()
  const TOUCH = 0.07 // brain units from the ray
  let nextTouchWalk = 0
  function touch(worldRay) {
    if (clock > 1e3) return // nothing is shown yet, or reduced motion
    toLocal.copy(group.matrixWorld).invert()
    localRay.copy(worldRay).applyMatrix4(toLocal)
    const ng = nodeGeo.getAttribute('aGlow')
    for (let i = 0; i < nodeVecs.length; i++) {
      if (clock < births[i]) continue
      const d = Math.sqrt(localRay.distanceSqToPoint(nodeVecs[i]))
      if (d > TOUCH) continue
      const was = ng.array[i]
      if (was < 0.3) tint(i, rampAt(rnd())) // each neuron the cursor wakes takes one of the loop's colours
      ng.array[i] = Math.max(was, 0.9 * (1 - d / TOUCH) + 0.1)
      if (motion && was < 0.3 && clock > nextTouchWalk) {
        nextTouchWalk = clock + 0.15
        walk(i, 1 + Math.floor(rnd() * 2), clock, false, i, ++groupId, new Set([i]))
      }
    }
    ng.needsUpdate = true
  }
  function fire() {
    const o = Math.floor(rnd() * geo.nodes.length)
    const g = ++groupId
    const visited = new Set([o])
    nodeGeo.getAttribute('aGlow').array[o] = 1
    tint(o, ink)
    const n = 3 + Math.floor(rnd() * 2)
    for (let k = 0; k < n; k++) walk(o, 1 + Math.floor(rnd() ** 1.4 * 4), clock + rnd() * 0.05, true, o, g, visited)
  }
  const firing = () => new Set(segs.filter((s) => s.group > 0).map((s) => s.group)).size

  function update(dt) {
    clock += dt
    for (const m of [...pointMats, secMat]) m.uniforms.uClock.value = clock
    const ng = nodeGeo.getAttribute('aGlow')
    const decay = Math.exp(-dt * 2.2)
    for (let i = 0; i < ng.array.length; i++) {
      const since = clock - births[i]
      ng.array[i] = Math.max(ng.array[i] * decay, since >= 0 && since < 3 ? Math.exp(-since / 0.5) * 0.6 : 0)
    }
    if (clock > nextFire) {
      if (firing() < 3) fire()
      nextFire = clock + 0.35 + rnd() * 0.5
    }
    const gl = segGeo.getAttribute('aGlow')
    const col = segGeo.getAttribute('aCol')
    let k = 0
    segs = segs.filter((s) => clock < s.end + s.tau * 5)
    for (const s of segs) {
      if (k >= MAXS) break
      if (clock < s.t0) continue
      const x = Math.min(1, (clock - s.t0) / Math.max(1e-3, s.t1 - s.t0))
      const head = lerp3(s.a, s.b, x)
      const fade = clock < s.end ? 1 : Math.exp(-(clock - s.end) / s.tau)
      if (x >= 1 && s.node !== undefined && !s.lit) {
        s.lit = true
        tint(s.node, rampAt(s.f1 ?? 1)) // a walk's neurons light in the walk's colour where it reaches them
        ng.array[s.node] = Math.max(ng.array[s.node], 0.7)
      }
      setStrip(segGeo, k, s.a, head)
      setStripEnds(gl, k, 0.55 * fade, (x < 1 ? 1 : 0.8) * fade)
      /* the growth runs in --ring; a firing walk runs the loop's ramp */
      const c0 = s.f0 === undefined ? ring : rampAt(s.f0)
      const start = [c0.r, c0.g, c0.b]
      const c1 = s.f0 === undefined ? ring : rampAt(s.f0 + (s.f1 - s.f0) * x)
      setStripEnds(col, k, start, [c1.r, c1.g, c1.b])
      k++
    }
    segGeo.setDrawRange(0, k * 6)
    segGeo.getAttribute('aStart').needsUpdate = true
    segGeo.getAttribute('aEnd').needsUpdate = true
    gl.needsUpdate = true
    col.needsUpdate = true
    ng.needsUpdate = true
  }

  /* before grow() or revealAll() nothing is shown */
  setBirths(
    new Float32Array(geo.nodes.length).fill(1e9),
    geo.dust.map(() => 1e9),
    1e9
  )
  clock = 0
  retheme()
  /* the brain's full extent, grown or not, as brain-local points: its lines (every third point, border included) and
     its neurons. A host projects them to keep the brain clear of what is drawn over it. */
  const extent = [...geo.lines.flatMap(({ path }) => path.filter((_, i) => i % 3 === 0)), ...geo.nodes].map(
    (p) => new THREE.Vector3(p[0], p[1], p[2])
  )
  return {
    group,
    extent,
    /* the neurons, brain-local, for a host that flies to one */
    nodes: nodeVecs,
    /* how much the neurons grow as the camera comes close to them (0: never) */
    setApproach(k) {
      for (const m of pointMats) m.uniforms.uNear.value = k
    },
    grow,
    revealAll,
    update,
    retheme,
    setResolution,
    touch,
    dispose() {
      group.traverse((o) => {
        o.geometry?.dispose?.()
        o.material?.dispose?.()
      })
    }
  }
}

/* The harness feeding the brain: a soft pulse of points runs along each path (e.g. from a bolt in along its column to
   main) over `dur` seconds, in --ring. `paths` are pairs of world points. */
export function buildFeed(THREE, { paths, dur = 0.5, trail = 12, size = 2.5 }) {
  const n = paths.length * trail
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3))
  geo.setAttribute('aGlow', new THREE.Float32BufferAttribute(new Float32Array(n), 1))
  geo.setAttribute('aBirth', new THREE.Float32BufferAttribute(new Float32Array(n).fill(-100), 1))
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(new Float32Array(n).fill(size), 1))
  geo.setAttribute('aCol', new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3))
  const mat = pointsMaterial(THREE)
  const points = new THREE.Points(geo, mat)
  points.frustumCulled = false
  points.renderOrder = 12
  const lin = (hex) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace)
  let t = 1e4
  function retheme() {
    const p = readBrainPalette()
    if (!p) return
    mat.uniforms.uBase.value.copy(lin(p.fire))
    mat.uniforms.uFire.value.copy(lin(p.fire))
    mat.blending = p.dark ? THREE.AdditiveBlending : THREE.NormalBlending
    mat.needsUpdate = true
  }
  function update(dt) {
    t += dt
    const pos = geo.getAttribute('position')
    const gl = geo.getAttribute('aGlow')
    const alpha = t < dur ? Math.min(1, t / 0.12) * 0.9 : Math.max(0, 0.9 - (t - dur) / 0.35)
    paths.forEach(([a, b], pi) => {
      for (let j = 0; j < trail; j++) {
        const x = Math.min(1, Math.max(0, (t - j * 0.012) / dur))
        const e = x * x * (3 - 2 * x)
        const i = pi * trail + j
        pos.setXYZ(i, a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e, a.z + (b.z - a.z) * e)
        gl.array[i] = alpha
      }
    })
    pos.needsUpdate = true
    gl.needsUpdate = true
  }
  retheme()
  return {
    points,
    retheme,
    update,
    start() {
      t = 0
    },
    setPixelRatio(dpr) {
      mat.uniforms.uDpr.value = dpr
    },
    dispose() {
      geo.dispose()
      mat.dispose()
    }
  }
}
