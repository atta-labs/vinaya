/* A storm far behind the Brain page's hero. The landing's brain, its cap only (the mark's, from intelligence.js, without
   the V or its branches), hangs still in the sky above the words, so faint it is all but invisible. When lightning
   strikes, the side of the brain nearest the bolt shows for a moment, lit by the flashes, and goes dark again. Every few seconds lightning strikes the fabric on one side of the words: a straight bolt from the top of the
   view, flashing a few times, with a straight branch from its second flash; the host sends energy through the sheet
   from where it lands.

   Nothing in it moves: the brain and the bolt are drawn in the camera's own space. The brain is drawn over the sheet's
   filled surface and under its lines and the flow; the bolt is drawn over the sheet it strikes. Colours are theme variables
   only: the cap in --foreground, the bolt in --ring, repainted by retheme(). */
import { brainMap, neuronPlace } from '../../_components/hero-canvas/intelligence'

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* how far off the brain hangs; how big, as a share of the view's half height (capped by its half width on narrow
   views); where its middle sits, as a share of the view's half height above the view's middle; and the middle of its
   drawing, in map units (the map runs over [-1, 1]) */
const FAR = 240
const SIZE = 0.78
const WIDE = 0.8
const HIGH = 0.76
const MIDDLE = 0.6
/* the bolt's two sides, taken in turn: across the view, as a share of its half width, and how high in the view, in
   its half height, the bolt meets the sheet */
const SIDES = [-0.72, 0.72]
const LAND_Y = -0.1
const CAP_POINTS = 30000
/* the neuron at the brain's heart: its points, where its middle sits (map units) and how big it is */
const NEURON_POINTS = 900
const NEURON = { x: 0, y: 0.42, scale: 0.85 }
const BOLT_POINTS = 420

/* the storm's rhythm, in seconds: a strike every GAP_MIN to GAP_MAX. A strike is lightning: four flashes, each on at
   once (the cloud, its neurons and the bolt all there the moment the light is) and dark again a breath later, each
   [from, to, how bright] */
const GAP_MIN = 5
const GAP_MAX = 8.5
const FLASHES = [
  [0, 0.16, 1],
  [0.26, 0.4, 0.6],
  [0.52, 0.78, 0.95],
  [0.92, 1.04, 0.5]
]
/* how long a flash takes to go dark once it ends */
const AFTER = 0.08
const STRIKE = 1.3
/* how bright the brain always is (all but invisible), how bright its near side gets in a flash, how bright the neuron
   is dark and lit, and the bolt at its peak */
const BRAIN = { cap: 0.035, lit: 1, neuron: 0.02, fire: 0.5 }
/* the neuron takes the flash and holds its light a little after it, fading at this rate per second */
const FIRE_FADE = 2.2
const PEAK_BOLT = 0.6

/* one point material for the brain and the bolt: each point's kind (0 cap, 1 neuron, 2 bolt), its value (for the cap, how bright
   the map is there; for the bolt, where it sits on the bolt's path, 0 at the top, 1 at the sheet) and its own seed */
function pointMaterial(THREE, uniforms) {
  return new THREE.ShaderMaterial({
    name: 'brain-storm',
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms,
    vertexShader: `
      attribute float aKind;
      attribute float aPath;
      attribute float aSeed;
      attribute float aSize;
      uniform float uPx;
      uniform float uCap;
      uniform float uLit;
      uniform float uSide;
      uniform float uFire;
      uniform float uFall;
      uniform float uBolt;
      uniform float uTime;
      varying float vA;
      varying float vMix;
      void main() {
        float a;
        vMix = aKind < 0.5 ? 0.0 : 1.0;
        if (aKind < 0.5) {
          /* the flash lights the half nearest the bolt, fading across the middle to nothing on the far side */
          float near = smoothstep(-0.3, 0.8, position.x * uSide);
          a = (uCap + uLit * near) * aPath * (0.7 + 0.3 * aSeed);
        } else if (aKind < 1.5) {
          /* the neuron: in the ink and all but dark at rest; it fires with the bolt, its nucleus (value 1) in the ring's colour */
          a = (${BRAIN.neuron.toFixed(3)} + ${BRAIN.fire.toFixed(3)} * uFire) * aPath * (0.7 + 0.3 * aSeed);
          vMix = step(0.99, aPath) * smoothstep(0.0, 0.35, uFire);
        } else {
          a = uBolt * step(aPath, uFall) * (0.5 + 0.5 * aSeed);
        }
        vA = a;
        gl_PointSize = aSize * uPx;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        if (a < 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uInk;
      uniform vec3 uRing;
      varying float vA;
      varying float vMix;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        float soft = 1.0 - smoothstep(0.2, 0.5, d);
        gl_FragColor = vec4(mix(uInk, uRing, vMix), vA * soft);
      }`
  })
}

/* `cap`: how bright the brain is between strikes; the hero keeps it all but invisible, a page that turns its view to
   it keeps it plain to see, so it comes round with the sky */
export function buildBrainStorm(THREE, { ink, ring, cap = BRAIN.cap, size: sizeShare = SIZE, high = HIGH }) {
  const rnd = mulberry32(31)
  const map = brainMap()
  const jitter = () => (rnd() - 0.5) * map.cell * 0.9

  const uniforms = {
    uPx: { value: 1 },
    uCap: { value: 0 },
    uLit: { value: 0 },
    uSide: { value: 1 },
    uFire: { value: 0 },
    uFall: { value: 0 },
    uBolt: { value: 0 },
    uTime: { value: 0 },
    uInk: { value: new THREE.Color().setHex(ink, THREE.LinearSRGBColorSpace) },
    uRing: { value: new THREE.Color().setHex(ring, THREE.LinearSRGBColorSpace) }
  }
  const material = pointMaterial(THREE, uniforms)

  /* the brain: the landing mark's cap, its two halves in turn, and the mark's neuron at its heart */
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd())
  const brainCount = CAP_POINTS + NEURON_POINTS
  const pos = new Float32Array(brainCount * 3)
  const kind = new Float32Array(brainCount)
  const path = new Float32Array(brainCount)
  const seed = new Float32Array(brainCount)
  const size = new Float32Array(brainCount)
  for (let p = 0; p < brainCount; p++) {
    let x
    let y
    let value
    if (p < CAP_POINTS) {
      ;[x, y, value] = (p % 2 ? map.right : map.left)(rnd())
      size[p] = 1 + rnd() * 0.8
    } else {
      ;[x, y, value] = neuronPlace(rnd, gauss)
      x = NEURON.x + x * NEURON.scale
      y = NEURON.y + y * NEURON.scale
      kind[p] = 1
      size[p] = value > 0.99 ? 1.2 + rnd() * 0.6 : 0.7 + rnd() * 0.4
    }
    path[p] = value
    /* the cap's cells are spread over their cell; the neuron's points are already where they belong */
    const spread = p < CAP_POINTS ? 1 : 0
    pos[p * 3] = x + jitter() * spread
    pos[p * 3 + 1] = y - MIDDLE + jitter() * spread
    pos[p * 3 + 2] = 0
    seed[p] = rnd()
  }
  const brainGeo = new THREE.BufferGeometry()
  brainGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  brainGeo.setAttribute('aKind', new THREE.BufferAttribute(kind, 1))
  brainGeo.setAttribute('aPath', new THREE.BufferAttribute(path, 1))
  brainGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
  brainGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
  const brain = new THREE.Points(brainGeo, material)
  brain.frustumCulled = false
  /* over the sheet's filled surface (0) and under its lines (1) and the flow, so it shows through the fabric */
  brain.renderOrder = 0.5

  /* the bolt: points along a straight line, rebuilt for every strike; its path runs from the top of the view (0) to
     the sheet (1) */
  const boltPos = new Float32Array(BOLT_POINTS * 3)
  const boltKind = new Float32Array(BOLT_POINTS).fill(2)
  const boltPath = new Float32Array(BOLT_POINTS)
  const boltSeed = new Float32Array(BOLT_POINTS)
  const boltSize = new Float32Array(BOLT_POINTS)
  for (let p = 0; p < BOLT_POINTS; p++) {
    boltSeed[p] = rnd()
    boltSize[p] = 1.1 + rnd() * 0.8
  }
  const boltGeo = new THREE.BufferGeometry()
  boltGeo.setAttribute('position', new THREE.BufferAttribute(boltPos, 3))
  boltGeo.setAttribute('aKind', new THREE.BufferAttribute(boltKind, 1))
  boltGeo.setAttribute('aPath', new THREE.BufferAttribute(boltPath, 1))
  boltGeo.setAttribute('aSeed', new THREE.BufferAttribute(boltSeed, 1))
  boltGeo.setAttribute('aSize', new THREE.BufferAttribute(boltSize, 1))
  const bolt = new THREE.Points(boltGeo, material)
  bolt.frustumCulled = false
  /* the bolt is drawn over the sheet, so it can be seen reaching it */
  bolt.renderOrder = 10

  /* the brain and the bolt, carried with the view: in here, x runs across the view, y up it and -z away from it */
  const sky = new THREE.Group()
  sky.add(brain, bolt)

  const star = new THREE.Vector3()
  const side = new THREE.Vector3(1, 0, 0)
  const landing = new THREE.Vector3()
  const landed = new THREE.Vector3()
  let turn = 0

  /* hangs the brain big in the middle of the view, behind the words; every frame, so it keeps its place as the view
     is resized */
  /* `away` turns the brain round the view, in radians: 0 straight ahead, Math.PI behind the viewer, out of sight */
  function hangBrain(camera, away) {
    const half = FAR * Math.tan((camera.fov * Math.PI) / 360)
    const size = Math.min(half * sizeShare, half * camera.aspect * WIDE)
    brain.scale.setScalar(size)
    brain.position.set(-FAR * Math.sin(away), half * high, -FAR * Math.cos(away))
    brain.rotation.y = away
  }

  /* for this strike: the next side, the top of the view the bolt falls from, and where it meets the sheet */
  function placeBolt(camera) {
    const sx = SIDES[turn % SIDES.length]
    turn += 1
    uniforms.uSide.value = Math.sign(sx)
    const half = FAR * Math.tan((camera.fov * Math.PI) / 360)
    star.set(sx * half * camera.aspect, half * 1.05, -FAR)
    /* the view looks down at the sheet at a fixed tilt: below the bolt's side, where the line of sight meets it */
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(sx * 0.95, LAND_Y), camera)
    const hit = new THREE.Vector3()
    if (ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit))
      landing.copy(camera.worldToLocal(hit))
    else landing.set(star.x, -half, -FAR)
  }

  /* a straight line from the top of the view down to where it lands, and one straight branch off it that only the second flash
     and those after it light (aPath 2, past uFall until then) */
  function shapeBolt() {
    /* in camera space a sideways step looks bigger the nearer it is, so the branch's end moves aside by a share of its
       own distance: the same small angle wherever it ends */
    const at = 0.2 + 0.15 * rnd()
    const from = star.clone().lerp(landing, at)
    const to = star.clone().lerp(landing, at + 0.5)
    to.addScaledVector(side, (rnd() < 0.5 ? -1 : 1) * to.length() * (0.012 + 0.006 * rnd()))
    const branchShare = 0.3
    for (let p = 0; p < BOLT_POINTS; p++) {
      const onBranch = p < BOLT_POINTS * branchShare
      const u = onBranch
        ? p / (BOLT_POINTS * branchShare)
        : (p - BOLT_POINTS * branchShare) / (BOLT_POINTS * (1 - branchShare))
      const a = onBranch ? from : star
      const b = onBranch ? to : landing
      boltPath[p] = onBranch ? 2 : u
      const spread = 0.015 + 0.015 * rnd()
      boltPos[p * 3] = a.x + (b.x - a.x) * u + (rnd() - 0.5) * spread
      boltPos[p * 3 + 1] = a.y + (b.y - a.y) * u + (rnd() - 0.5) * spread
      boltPos[p * 3 + 2] = a.z + (b.z - a.z) * u + (rnd() - 0.5) * spread
    }
    boltGeo.attributes.position.needsUpdate = true
    boltGeo.attributes.aPath.needsUpdate = true
  }

  let next = 1.6
  let before = 0
  let start = -1
  let struck = false

  /** Plays the storm; returns where the bolt lands on the sheet, on the frame it lands, and null otherwise. `away`
   * turns the brain round the view (see hangBrain); a viewer facing away sees no brain and no bolt. */
  function update(t, camera, away = 0) {
    uniforms.uTime.value = t
    sky.position.copy(camera.position)
    sky.quaternion.copy(camera.quaternion)
    hangBrain(camera, away)
    uniforms.uCap.value = cap
    /* the neuron's light fades on its own after the flash that lit it */
    const dt = Math.min(0.1, Math.max(0, t - before))
    before = t
    uniforms.uFire.value *= Math.exp(-FIRE_FADE * dt)
    /* no strike while the viewer is turned from the brain; it waits until they face it */
    if (start < 0 && t >= next && Math.cos(away) < 0.98) next = t
    else if (start < 0 && t >= next) {
      start = t
      struck = false
      camera.updateMatrixWorld()
      placeBolt(camera)
      shapeBolt()
    }
    if (start < 0) {
      uniforms.uBolt.value = 0
      uniforms.uLit.value = 0
      return null
    }
    const s = t - start
    let flash = 0
    for (const [a, b, peak] of FLASHES) {
      if (s >= a && s <= b) flash = Math.max(flash, peak)
      else if (s > b) flash = Math.max(flash, peak * Math.max(0, 1 - (s - b) / AFTER))
    }
    uniforms.uFall.value = s >= FLASHES[1][0] ? 2 : 1
    uniforms.uBolt.value = PEAK_BOLT * flash
    uniforms.uLit.value = BRAIN.lit * flash
    uniforms.uFire.value = Math.max(uniforms.uFire.value, flash)
    let hit = null
    if (!struck) {
      struck = true
      sky.updateMatrixWorld()
      hit = sky.localToWorld(landed.copy(landing))
    }
    if (s > STRIKE) {
      start = -1
      next = t + GAP_MIN + rnd() * (GAP_MAX - GAP_MIN)
    }
    return hit
  }

  return {
    sky,
    update,
    /** Strikes on the next frame, unless a strike is playing. */
    strikeNow() {
      if (start < 0) next = 0
    },
    setPixelRatio(dpr) {
      uniforms.uPx.value = dpr
    },
    retheme({ ink: nextInk, ring: nextRing }) {
      uniforms.uInk.value.setHex(nextInk, THREE.LinearSRGBColorSpace)
      uniforms.uRing.value.setHex(nextRing, THREE.LinearSRGBColorSpace)
    },
    dispose() {
      brainGeo.dispose()
      boltGeo.dispose()
      material.dispose()
    }
  }
}
