/* what stands on the factory opening's unit once it has turned (factory-stacks.js puts it there): four stacks of their
   own heights and widths, two domed tanks in front of them, and the two pipes that join them. All of it turned or swept
   metal under the same light. Measured in the unit's own pixels, as factory-hexagon.js is: x right, z towards us, y up. */
import * as THREE from 'three'

/** Each part: where it stands, its radius and height; the bands round it, or where it steps in. The energy leaves by the
 * first `MOUTHS` of them, the tallest. */
export const PARTS = [
  { x: -18, z: -44, r: 20, tall: 255, bands: [83, 176] },
  { x: 34, z: -74, r: 14.5, tall: 196, step: 120 },
  { x: -66, z: -20, r: 12.5, tall: 146, bands: [61] },
  { x: 86, z: -34, r: 10.5, tall: 91 },
  { x: 44, z: 30, r: 31, tall: 37, tank: true },
  { x: -28, z: 46, r: 19.5, tall: 25, tank: true }
]
export const MOUTHS = 3
/** Two pipes: from the big tank's dome up and over into the main stack, and from the small tank to the big one. `out` is
 * how far from each end of its way it leaves what it is joined to: a flange sits there. */
export const PIPES = [
  {
    r: 7.4,
    bend: 19,
    out: [1.6, 18.8],
    way: [
      [44, 34, 30],
      [44, 109, 30],
      [-18, 109, -44]
    ]
  },
  {
    r: 6,
    bend: 0,
    out: [18.3, 29.8],
    way: [
      [-28, 11.5, 46],
      [44, 11.5, 30]
    ]
  }
]

/* A solid turned from a profile. Each point of it: radius, height, and which way it looks, out and up. Each stretch is
   one kind of surface: 0 its wall, 1 its collar, 2 its bore, 3 the lit line under the collar, 4 the floor of the bore */
function lathe(path) {
  const AROUND = 72
  const at = []
  const normal = []
  const kind = []
  const index = []
  for (const { k, p } of path) {
    const base = at.length / 3
    for (const [r, y, out, up] of p)
      for (let i = 0; i <= AROUND; i++) {
        const a = (i / AROUND) * Math.PI * 2
        at.push(r * Math.cos(a), y, r * Math.sin(a))
        normal.push(out * Math.cos(a), up, out * Math.sin(a))
        kind.push(k)
      }
    for (let j = 0; j < p.length - 1; j++)
      for (let i = 0; i < AROUND; i++) {
        const a = base + j * (AROUND + 1) + i
        const c = a + AROUND + 1
        index.push(a, c, a + 1, a + 1, c, c + 1)
      }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(at, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
  geo.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1))
  geo.setIndex(index)
  return geo
}

/* a ring round a wall of radius `r`, `R` wide, from one height to another, its edges broken */
const ring = (r, R, from, to, broken = 0.7) =>
  [
    [
      [r, from, 0, -1],
      [R - broken, from, 0, -1]
    ],
    [
      [R - broken, from, 0.7, -0.7],
      [R, from + broken, 0.7, -0.7]
    ],
    [
      [R, from + broken, 1, 0],
      [R, to - broken, 1, 0]
    ],
    [
      [R, to - broken, 0.7, 0.7],
      [R - broken, to, 0.7, 0.7]
    ],
    [
      [R - broken, to, 0, 1],
      [Math.max(r - 2, 0.01), to, 0, 1]
    ]
  ].map((p) => ({ k: 1, p }))
const wall = (k, r, from, to) => ({
  k,
  p: [
    [r, from, 1, 0],
    [r, to, 1, 0]
  ]
})

function stack({ r: port, tall, step, bands = [] }) {
  const r = port - 1
  const neck = step ? r - 3.2 : r // over its step it is narrower
  const bore = neck - 2.2
  const low = tall - Math.max(7, port * 0.55)
  const deep = tall - port * 2.2
  return lathe([
    wall(0, r, -3, step ?? tall - 0.5),
    ...(step
      ? [
          {
            k: 1,
            p: [
              [r, step, 0.7, 0.7],
              [neck, step + 4.5, 0.7, 0.7]
            ]
          },
          wall(0, neck, step + 4.5, tall - 0.5)
        ]
      : []),
    ...bands.flatMap((y) => ring(r, r + 1.5, y - 2.1, y + 2.1, 0.6)),
    ...ring(r, r + 2.2, 0, 3.8),
    wall(3, neck + 0.2, low - 1.7, low),
    ...ring(neck, neck + 1.9, low, tall).slice(0, 4),
    {
      k: 1,
      p: [
        [neck + 1.2, tall, 0, 1],
        [bore, tall, 0, 1]
      ]
    },
    {
      k: 2,
      p: [
        [bore, tall, -1, 0],
        [bore, deep, -1, 0]
      ]
    },
    {
      k: 4,
      p: [
        [bore, deep, 0, 1],
        [0.01, deep, 0, 1]
      ]
    }
  ])
}

function tank({ r: port, tall }) {
  const r = port - 1
  const shoulder = tall * 0.6
  const high = tall - shoulder
  const dome = []
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * (Math.PI / 2)
    const [out, up] = [Math.cos(a) * high, Math.sin(a) * r]
    const n = Math.hypot(out, up)
    dome.push([Math.max((r - 1) * Math.cos(a), 0.01), shoulder + 0.8 + high * Math.sin(a), out / n, up / n])
  }
  return lathe([
    wall(0, r, -3, shoulder),
    { k: 5, p: dome },
    ...ring(r, r + 1.9, shoulder - 3.8, shoulder + 0.9),
    ...ring(r, r + 2, 0, 3.8)
  ])
}

export const partShape = (part) => (part.tank ? tank(part) : stack(part))

/** A pipe swept along its way: its elbows true quarter-turns, a collar where each straight run starts and ends, a flange
 * where it meets what it runs into. Each point knows how far along the pipe it is (aRun.y), so it can grow into place. */
export function pipeShape({ r, bend, out, way }) {
  const knots = way.map((p) => new THREE.Vector3(...p))
  const line = []
  const add = (at, along, wide = r, kind = 0) => line.push({ at: at.clone(), along: along.clone(), wide, kind })
  const run = (a, b, first, last) => {
    const along = b.clone().sub(a)
    const long = along.length()
    along.normalize()
    const on = (t) => a.clone().addScaledVector(along, t)
    const collar = (from, to, wide) => {
      add(on(from), along)
      add(on(from), along, wide - 0.5, 1)
      add(on(from + 0.5), along, wide, 1)
      add(on(to - 0.5), along, wide, 1)
      add(on(to), along, wide - 0.5, 1)
      add(on(to), along)
    }
    add(a, along)
    if (first) collar(out[0], out[0] + 3.4, r + 2.8)
    else collar(0.6, 5, r + 1.7)
    if (last) collar(long - out[1] - 3.4, long - out[1], r + 2.8)
    else collar(long - 5, long - 0.6, r + 1.7)
    add(b, along)
  }
  let from = knots[0]
  knots.slice(1).forEach((to, i) => {
    if (i === knots.length - 2) {
      run(from, to, i === 0, true)
      return
    }
    const into = to.clone().sub(knots[i]).normalize()
    const away = knots[i + 2].clone().sub(to).normalize()
    const start = to.clone().addScaledVector(into, -bend)
    run(from, start, i === 0, false)
    const middle = start.clone().addScaledVector(away, bend)
    for (let j = 1; j < 18; j++) {
      const a = (j / 18) * (Math.PI / 2)
      add(
        middle
          .clone()
          .addScaledVector(away, -bend * Math.cos(a))
          .addScaledVector(into, bend * Math.sin(a)),
        into.clone().multiplyScalar(Math.cos(a)).addScaledVector(away, Math.sin(a))
      )
    }
    from = to.clone().addScaledVector(away, bend)
  })
  const AROUND = 36
  const [at, normal, kind, axis, runs, index] = [[], [], [], [], [], []]
  let side = Math.abs(line[0].along.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  let long = 0
  line.forEach((p, j) => {
    const before = line[j - 1]
    if (before) {
      side = side.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(before.along, p.along))
      long += before.at.distanceTo(p.at)
    }
    const other = p.along.clone().cross(side)
    for (let i = 0; i <= AROUND; i++) {
      const a = (i / AROUND) * Math.PI * 2
      const out = side.clone().multiplyScalar(Math.cos(a)).addScaledVector(other, Math.sin(a))
      at.push(p.at.x + out.x * p.wide, p.at.y + out.y * p.wide, p.at.z + out.z * p.wide)
      normal.push(out.x, out.y, out.z)
      kind.push(p.kind)
      axis.push(p.along.x, p.along.y, p.along.z)
      runs.push(a * r, long)
    }
    if (!before) return
    for (let i = 0; i < AROUND; i++) {
      const a = (j - 1) * (AROUND + 1) + i
      const c = a + AROUND + 1
      index.push(a, c, a + 1, a + 1, c, c + 1)
    }
  })
  const geo = new THREE.BufferGeometry()
  const attribute = (name, list, size) => geo.setAttribute(name, new THREE.Float32BufferAttribute(list, size))
  attribute('position', at, 3)
  attribute('normal', normal, 3)
  attribute('aKind', kind, 1)
  attribute('aAxis', axis, 3)
  attribute('aRun', runs, 2)
  geo.setIndex(index)
  return { geo, long }
}

/* one surface for all of it; a pipe (PIPE) lies as it likes, so it is lit by how it lies, and shows as far as it has grown */
export const PART_VS = `
  attribute float aKind;
  varying vec3 vAt; varying vec3 vUp; varying vec3 vView; varying float vKind;
  #ifdef PIPE
  attribute vec3 aAxis; attribute vec2 aRun; varying vec3 vAxis; varying vec2 vRun;
  #endif
  void main() {
    vAt = position; vUp = normal; vKind = aKind;
    vView = normalize(normalMatrix * normal);
    #ifdef PIPE
    vAxis = normalize(normalMatrix * aAxis); vRun = aRun;
    #endif
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`
export const PART_FS = `
  uniform vec3 uMetal; uniform vec3 uInk; uniform vec3 uCard; uniform vec3 uFire; uniform vec3 uPale; uniform vec3 uShade;
  uniform sampler2D uGrain; uniform vec2 uSheet; uniform float uDark; uniform float uIn; uniform vec2 uFloor;
  uniform float uHeat; uniform float uRad; uniform float uTop; uniform float uFoot; uniform float uSeed;
  varying vec3 vAt; varying vec3 vUp; varying vec3 vView; varying float vKind;
  #ifdef PIPE
  uniform float uGrown; varying vec3 vAxis; varying vec2 vRun;
  #endif
  float rnd(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }
  float strip(float x, float m, float w) { float d = (x - m) / w; return exp(-d * d); }
  vec3 fired(vec3 c, float a) { return mix(mix(c, uFire, clamp(a * 0.8, 0.0, 1.0)), c + uFire * a, uDark); }
  /* a round bar under the one soft light from the top left, and a thin one behind it on the right */
  float key(float x) { return strip(x, -0.46, 0.20) * 0.40 + strip(x, -0.34, 0.46) * 0.15; }
  float back(float x) { return strip(x, 0.80, 0.085) * 0.17 + strip(x, 0.70, 0.22) * 0.05; }
  void main() {
    vec3 n = normalize(vView);
    vec3 light = mix(uCard, uInk, uDark);
    float down = uTop - vAt.y;
    vec2 run = vec2(atan(vAt.z, vAt.x) * uRad, vAt.y);
    float x = n.x; float lit = key(x) + back(x);
    #ifdef PIPE
    if (vRun.y > uGrown) discard;
    run = vRun;
    /* across the pipe on the screen, from its lit side to its dark one */
    vec2 across = normalize(vec2(vAxis.y, -vAxis.x) + vec2(0.0001, 0.0));
    float side = dot(across, vec2(0.5, -0.85));
    if (side < 0.0) across = -across;
    x = dot(n.xy, across);
    float sure = 0.5 + 0.5 * smoothstep(0.0, 0.5, abs(side));
    lit = mix(key(-x) + back(-x), key(x) + back(x), sure);
    #endif
    vec4 t = texture2D(uGrain, run / uSheet + uSeed * vec2(1.0, 0.37));
    if (vKind > 4.5) t = texture2D(uGrain, vAt.xz / uSheet + uSeed);
    float caught = clamp(1.0 + (t.r - t.a * 0.515) * 4.0, 0.7, 1.35);
    vec3 c;
    if (vKind < 1.5) {
      c = mix(uMetal * 1.12, t.rgb + uMetal * (1.0 - t.a), 0.55);
      c = mix(c, uShade, (0.36 + 0.40 * smoothstep(0.55, 1.0, abs(x))) * mix(0.42, 1.0, uDark));
      c = mix(c, light, lit * caught * (vKind > 0.5 ? 1.35 : 1.0) * mix(1.6, 1.0, uDark));
      if (vKind > 0.5) {
        c = mix(c, light, 0.09 * max(vUp.y, 0.0) + 0.04);
        c = mix(c, uShade, 0.65 * max(-vUp.y, 0.0));
      }
      #ifndef PIPE
      /* darker down where it stands, with the warm light of its opening on its foot, and what burns in it under the collar */
      float up = max(vAt.y - uFoot, 0.0);
      c = mix(c, uShade, exp(-up / 12.0) * 0.6 * mix(0.5, 1.0, uDark));
      c = fired(c, exp(-up / 26.0) * uHeat * (0.35 + 0.65 * smoothstep(-0.2, 0.9, x)) * 0.11);
      #ifndef TANK
      c = fired(c, uHeat * exp(-abs(down - uRad * 0.62 - 3.0) / 5.0) * 0.32 * (0.55 + 0.45 * caught));
      #endif
      #endif
    } else if (vKind < 2.5) {
      float d = clamp(down / (uRad * 2.2), 0.0, 1.0);
      c = uShade * mix(0.5, 1.0, uDark) + uFire * uHeat * (0.10 + 0.95 * pow(d, 0.85));
      c = mix(c, uPale, uHeat * 0.4 * smoothstep(0.55, 1.0, d));
    } else if (vKind < 3.5) {
      c = mix(uShade, mix(uFire, uPale, 0.30 + 0.25 * strip(x, -0.3, 0.5)), max(uHeat * 0.9, 0.05)) * (0.72 + 0.28 * (1.0 - smoothstep(0.6, 1.0, abs(x))));
    } else if (vKind < 4.5) {
      c = mix(uShade, mix(uFire, uPale, 0.7), uHeat);
    } else {
      /* a dome: broad light from the top left, falling away round it, a thin edge of light behind */
      float over = max(dot(n, normalize(vec3(-0.46, 0.66, 0.59))), 0.0);
      c = mix(uMetal * 1.12, t.rgb + uMetal * (1.0 - t.a), 0.7);
      c = mix(c, uShade, (0.62 - 0.42 * over) * mix(0.42, 1.0, uDark));
      c = mix(c, light, (pow(over, 14.0) * 0.26 + pow(over, 3.0) * 0.13) * caught * mix(1.5, 1.0, uDark));
      c = mix(c, light, 0.10 * pow(1.0 - clamp(n.z, 0.0, 1.0), 3.0) * smoothstep(0.1, 0.8, n.x));
    }
    gl_FragColor = vec4(c + (rnd(gl_FragCoord.xy) - 0.5) * 1.8 / 255.0, uIn * smoothstep(uFloor.x, uFloor.y, gl_FragCoord.y));
  }`
