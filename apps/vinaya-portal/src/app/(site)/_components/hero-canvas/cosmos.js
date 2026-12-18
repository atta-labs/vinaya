import { tokenHex } from '@vinaya/ui'
import { injectCarbon, lookHex, WEAVE } from './harness-metal'

/* The cosmos of the portal test (the `portal` option of hero-scene.js): main as a black hole, the shield of hexagons
   round it, and the energy flowing through the universe round it all.

   Colours: --foreground for every glow, the darker of --background and --foreground for the horizon (so main is a
   hole in either scheme), and the loop's ramp (--warning, --destructive, --success) for the few warm sparks. Read
   through `tokenHex`; each builder's retheme() re-reads them. Additive light in dark, plain alpha in light. The hole
   itself is a ball of dark carbon metal when dark, and a well (a pit in the ink, no ball) when light, with nothing
   round it but its disk's dust (buildBlackHole's retheme). */

const isDark = () => document.documentElement.dataset.theme === 'dark'

/* the light scheme's ball: fibre (carbon fibre) by default; ?ball= picks another to compare (carbon, graphite, pewter,
   pearl, dusk, gunmetal, fibre, smoke) */
const LIGHT_BALLS = {
  carbon: { colour: '--foreground', metal: 1, rough: 0.4, env: 0.1, mark: '--background' },
  graphite: {
    colour: { from: '--foreground', to: '--muted-foreground', share: 45 },
    metal: 1,
    rough: 0.35,
    env: 0.5,
    mark: '--background'
  },
  pewter: {
    colour: { from: '--hero-muted', to: '--muted-foreground', share: 35 },
    metal: 1,
    rough: 0.3,
    env: 1,
    mark: '--foreground'
  },
  pearl: {
    colour: { from: '--hero-muted', to: '--muted-foreground', share: 12 },
    metal: 0.5,
    rough: 0.25,
    env: 0.9,
    mark: '--foreground'
  },
  dusk: {
    colour: { from: '--foreground', to: '--hero-muted', share: 55 },
    metal: 1,
    rough: 0.3,
    env: 0.6,
    mark: '--background'
  },
  gunmetal: {
    colour: { from: '--foreground', to: '--hero-muted', share: 62, space: 'oklab' },
    metal: 1,
    rough: 0.22,
    env: 1.2,
    mark: '--background'
  },
  fibre: {
    colour: { from: '--foreground', to: '--hero-muted', share: 16, space: 'oklab' },
    metal: 1,
    rough: 0.5,
    env: 0.4,
    mark: '--background',
    fibre: true
  },
  smoke: {
    colour: { from: '--foreground', to: '--muted-foreground', share: 20 },
    metal: 0.6,
    rough: 0.22,
    env: 0.7,
    mark: '--background'
  }
}
/* the light halo: none by default; ?halo= brings one back to compare (well, soft or dust) */
const lightHalo = () => new URLSearchParams(location.search).get('halo') ?? 'none'
const lightBall = () => {
  const name = new URLSearchParams(location.search).get('ball')
  /* only the object's own keys count, so a name such as `constructor` falls back to the default */
  return name && Object.hasOwn(LIGHT_BALLS, name) ? LIGHT_BALLS[name] : LIGHT_BALLS.fibre
}

function readCosmosPalette() {
  try {
    const dark = isDark()
    return {
      glow: tokenHex('--foreground'),
      fire: tokenHex('--ring'),
      horizon: dark ? tokenHex('--background') : tokenHex('--foreground'),
      ramp: [tokenHex('--warning'), tokenHex('--destructive'), tokenHex('--success')],
      dark
    }
  } catch {
    return null // a preview frame whose theme has not landed yet: keep the current colours
  }
}

const lin = (THREE, hex) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace)

function mulberry32(a) {
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const gauss = (rnd) => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd())

/* ── the black hole ────────────────────────────────────────────────────────
   Three parts, all at main's centre: the horizon (a sphere at main's radius, darker than anything round it, a breath
   of light at its limb), the halo (a camera-facing sheet: the photon ring, a glow hugging the edge and a band of fine
   grain and swirling streaks, turning faster the closer it is), and the accretion disk (thousands of points in main's
   plane, orbiting at Kepler's rate and falling slowly inward). Seen from above the disk is a ring round the hole;
   tipped, it flattens to an ellipse crossing in front of the hole while the halo stays round. */

const HORIZON_VS = `
  varying vec3 vN; varying vec3 vV;
  void main() {
    vN = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`
const HORIZON_FS = `
  uniform vec3 uHorizon; uniform vec3 uGlow; uniform float uRim;
  varying vec3 vN; varying vec3 vV;
  void main() {
    float f = 1.0 - abs(dot(normalize(vN), normalize(vV)));
    gl_FragColor = vec4(mix(uHorizon, uGlow, pow(f, 6.0) * uRim), 1.0);
    #include <colorspace_fragment>
  }`

const HALO_VS = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`
const HALO_FS = `
  uniform float uR; uniform float uHalf; uniform float uTime; uniform float uAlpha;
  uniform vec3 uGlow; uniform vec3 uHorizon; uniform float uBurn; uniform float uPit; uniform vec3 uPage; uniform float uPitAmt; uniform float uReach;
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float soft(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    vec2 p = (vUv - 0.5) * 2.0 * uHalf;
    float x = length(p) / uR;
    /* the well (light only): a pit in the ink round the hole, solid to its edge and thinning out into the page, and
       a thin ring of matter in the page's colour orbiting just outside the edge, faster the closer it is, so the
       hole's limit shows against the pit */
    if (uPit > 0.5) {
      float pit = uPitAmt * (x < 1.0 ? 1.0 : pow(1.0 - smoothstep(1.0, uReach, x), 2.2));
      float ph = atan(p.y, p.x) + uTime * 0.5 * pow(1.0 / max(x, 1.0), 3.0);
      vec2 pc = vec2(floor(ph * 240.0), floor(log(max(x, 1.0)) * 260.0));
      float speck = pow(hash(pc), 9.0) * 2.2;
      vec2 sc = vec2(floor(ph / 6.2832 * 48.0), floor(log(max(x, 1.0)) * 40.0));
      float streak = step(0.72, hash(sc)) * sin(3.1416 * fract(ph / 6.2832 * 48.0)) * (0.4 + 0.6 * hash(sc + 5.0));
      float ring = exp(-pow((x - 1.06) / 0.07, 2.0)) * 0.55 + exp(-pow((x - 1.16) / 0.16, 2.0)) * 0.45;
      float lit = x < 1.0 ? 0.0 : clamp(ring * (speck + streak + 0.2), 0.0, 1.0);
      gl_FragColor = vec4(mix(uHorizon, uPage, lit), max(pit, lit));
      #include <colorspace_fragment>
      return;
    }
    if (x < 0.99) discard;
    float th = atan(p.y, p.x);
    float lx = log(x);
    /* everything turns, faster near the edge */
    float sw = th + uTime * 0.22 * pow(1.0 / x, 1.5);
    /* swirling streaks: long along the orbit, thin across it */
    float na = 70.0;
    vec2 cell = vec2(floor(sw / 6.2832 * na), floor(lx * 58.0));
    float h = hash(cell);
    float streak = step(0.8, h) * sin(3.1416 * fract(sw / 6.2832 * na)) * (0.45 + 0.55 * hash(cell + 7.0));
    /* fine grain, drifting inward */
    vec2 g = vec2(floor(sw * 380.0), floor(lx * 340.0 + uTime * 0.2));
    float grain = pow(hash(g), 7.0) * 1.7 + 0.07 * hash(g + 3.0);
    float band = exp(-pow((x - 1.42) / 0.5, 2.0)) + 0.3 * exp(-(x - 1.0) / 0.9);
    float fade = 1.0 - smoothstep(2.3, 3.3, x);
    /* no photon ring and no glow hugging the edge for now: only the grain and streaks */
    float a = band * (grain * 0.32 + streak * 0.18 + 0.06) * fade * uAlpha;
    /* the hole's edge burns: its own colour, no other, reaching a little way out in soft tongues that waver and
       drift outward, so the edge is never a clean circle (uBurn: how strongly; none where the hole is the page's own
       colour and it could not show) */
    vec2 dir = p / max(length(p), 0.0001);
    float lick = 0.6 * soft(dir * 3.4 + vec2(0.0, uTime * 0.9) - dir * uTime * 0.5)
      + 0.4 * soft(dir * 8.0 - dir * uTime * 1.1 + 11.0);
    float burn = uBurn * (1.0 - smoothstep(0.99, 1.08 + 0.5 * lick, x));
    gl_FragColor = vec4(mix(uGlow, uHorizon, burn / max(a + burn, 0.001)), clamp(a + burn, 0.0, 1.0));
    #include <colorspace_fragment>
  }`

const DISK_VS = `
  uniform float uTime; uniform float uR; uniform float uIn; uniform float uOut; uniform float uDpr;
  attribute float aU; attribute float aA; attribute float aH; attribute float aS; attribute float aT;
  varying float vA; varying float vT; varying float vOver;
  void main() {
    float u = fract(aU - uTime * 0.012);
    float r = mix(uIn, uOut, pow(u, 1.7));
    float ang = aA + uTime * 0.3 * pow(uR / r, 1.5);
    vec3 pos = vec3(cos(ang) * r, aH * 0.035 * r, sin(ang) * r);
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aS * uDpr * (1.0 + 2.5 / -mv.z);
    vA = smoothstep(0.0, 0.06, u) * (1.0 - smoothstep(0.5, 1.0, u)) * (0.3 + 0.7 * pow(uIn / r, 2.0));
    vT = aT;
    /* in front of the hole as the camera sees it: the view ray through it passes within the hole's radius of its
       centre (this group's origin) */
    vec3 cv = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    vec3 dir = normalize(mv.xyz);
    float holeR = uR * length(modelViewMatrix[0].xyz);
    vOver = 1.0 - smoothstep(holeR * 0.92, holeR, length(cv - dot(cv, dir) * dir));
  }`
/* the disk's dust: DOT_FS, and in light, where a speck crosses the dark hole it is drawn in the page's colour,
   stronger, so the dust shows over the ball as it does in the dark */
const DISK_FS = `
  uniform vec3 uGlow; uniform vec3 uW; uniform vec3 uD; uniform vec3 uS; uniform float uAlpha;
  uniform vec3 uOverCol; uniform float uOver; uniform float uOverGain;
  varying float vA; varying float vT; varying float vOver;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    vec3 col = vT < 0.5 ? uGlow : vT < 1.5 ? uW : vT < 2.5 ? uD : uS;
    col = mix(uGlow, col, 0.45);
    float over = vOver * uOver;
    col = mix(col, uOverCol, over);
    gl_FragColor = vec4(col, min(1.0, smoothstep(0.5, 0.08, d) * vA * uAlpha * mix(1.0, uOverGain, over)));
    #include <colorspace_fragment>
  }`
const DOT_FS = `
  uniform vec3 uGlow; uniform vec3 uW; uniform vec3 uD; uniform vec3 uS; uniform float uAlpha;
  varying float vA; varying float vT;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    vec3 col = vT < 0.5 ? uGlow : vT < 1.5 ? uW : vT < 2.5 ? uD : uS;
    /* quiet: a lit group only leans toward its colour */
    col = mix(uGlow, col, 0.45);
    gl_FragColor = vec4(col, smoothstep(0.5, 0.08, d) * vA * uAlpha);
    #include <colorspace_fragment>
  }`

const rampUniforms = (THREE) => ({
  uGlow: { value: new THREE.Color() },
  uW: { value: new THREE.Color() },
  uD: { value: new THREE.Color() },
  uS: { value: new THREE.Color() },
  uAlpha: { value: 1 }
})
function paintRamp(THREE, m, p) {
  m.uniforms.uGlow.value.copy(lin(THREE, p.glow))
  m.uniforms.uW.value.copy(lin(THREE, p.ramp[0]))
  m.uniforms.uD.value.copy(lin(THREE, p.ramp[1]))
  m.uniforms.uS.value.copy(lin(THREE, p.ramp[2]))
}

/* every particle that turns round the hole (its grain, its disk, the streams of energy) runs on this share of the
   scene clock: all slower in the same proportion, so their speeds against each other stay as they are */
const SPIN = 0.6

/* how far behind the hole's centre the halo sits, in hole radii: past the harness's far bolts */
const HALO_BACK = 8

export function buildBlackHole(THREE, { radius, seed = 11 }) {
  const group = new THREE.Group()
  group.name = 'black-hole'
  const rnd = mulberry32(seed)

  const horizonMat = new THREE.ShaderMaterial({
    uniforms: { uHorizon: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() }, uRim: { value: 0.3 } },
    vertexShader: HORIZON_VS,
    fragmentShader: HORIZON_FS
  })
  /* in light the hole is a ball of dark carbon metal lit by the room the harness is lit by (harness-metal.js sets
     the scene's environment): the same family as the harness's plates, and nothing round it (retheme) */
  const carbonMat = new THREE.MeshPhysicalMaterial({ name: 'black-hole-carbon', metalness: 1, roughness: 0.32 })
  const fibre = { uCarbon: { value: 0 }, uWeave: { value: WEAVE } }
  carbonMat.onBeforeCompile = (shader) => injectCarbon(shader, fibre)
  const horizon = new THREE.Mesh(new THREE.SphereGeometry(radius, 96, 64), horizonMat)
  horizon.name = 'black-hole-horizon'
  group.add(horizon)

  const HALF = radius * 3.4
  const haloMat = new THREE.ShaderMaterial({
    uniforms: {
      uR: { value: radius },
      uHalf: { value: HALF },
      uTime: { value: 0 },
      uAlpha: { value: 1 },
      uGlow: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uBurn: { value: 0 },
      uPit: { value: 0 },
      uPage: { value: new THREE.Color() },
      uPitAmt: { value: 1 },
      uReach: { value: 2.75 }
    },
    vertexShader: HALO_VS,
    fragmentShader: HALO_FS,
    transparent: true,
    depthWrite: false
  })
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(HALF * 2, HALF * 2), haloMat)
  halo.name = 'black-hole-halo'
  group.add(halo)

  const N = 4500
  const geo = new THREE.BufferGeometry()
  const pos = new Float32Array(N * 3)
  const at = (n) => new Float32Array(n)
  const aU = at(N)
  const aA = at(N)
  const aH = at(N)
  const aS = at(N)
  const aT = at(N)
  for (let i = 0; i < N; i++) {
    aU[i] = rnd()
    aA[i] = rnd() * Math.PI * 2
    aH[i] = gauss(rnd)
    aS[i] = 0.55 + rnd() ** 4 * 1.5
    const w = rnd()
    aT[i] = w < 0.985 ? 0 : 1 + Math.floor(rnd() * 3)
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  for (const [k, a] of Object.entries({ aU, aA, aH, aS, aT })) geo.setAttribute(k, new THREE.BufferAttribute(a, 1))
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 4)
  const diskMat = new THREE.ShaderMaterial({
    uniforms: {
      ...rampUniforms(THREE),
      uTime: { value: 0 },
      uR: { value: radius },
      uIn: { value: radius * 1.12 },
      uOut: { value: radius * 3.4 },
      uDpr: { value: 1 },
      uOverCol: { value: new THREE.Color() },
      uOver: { value: 0 },
      uOverGain: { value: 1.8 }
    },
    vertexShader: DISK_VS,
    fragmentShader: DISK_FS,
    transparent: true,
    depthWrite: false
  })
  const disk = new THREE.Points(geo, diskMat)
  disk.name = 'black-hole-disk'
  group.add(disk)

  /* what the hole is: main, the branch the harness guards — its name and the git-branch glyph, in the ink, on the
     hole's face toward the camera (face()), like the label the hero's main sphere carries (harness-model.js) */
  const markCanvas = document.createElement('canvas')
  markCanvas.width = 512
  markCanvas.height = 512
  const markTex = new THREE.CanvasTexture(markCanvas)
  markTex.colorSpace = THREE.SRGBColorSpace
  markTex.anisotropy = 8
  const markMat = new THREE.MeshBasicMaterial({ map: markTex, transparent: true, depthWrite: false })
  const mark = new THREE.Mesh(new THREE.PlaneGeometry(radius * 1.15, radius * 1.15), markMat)
  mark.name = 'black-hole-mark'
  mark.renderOrder = 3
  group.add(mark)
  function paintMark(hex) {
    const g = markCanvas.getContext('2d')
    const css = `#${hex.toString(16).padStart(6, '0')}`
    g.clearRect(0, 0, 512, 512)
    g.fillStyle = css
    g.strokeStyle = css
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace'
    g.font = `700 120px ${mono}`
    g.fillText('main', 256, 210)
    /* the git-branch glyph: trunk, two nodes, the branch's arc */
    g.lineWidth = 2.1
    g.lineJoin = 'round'
    g.lineCap = 'round'
    g.save()
    g.translate(256 - 12 * 6, 270)
    g.scale(6, 6)
    g.beginPath()
    g.moveTo(6, 3)
    g.lineTo(6, 15)
    g.stroke()
    for (const [cx, cy] of [
      [18, 6],
      [6, 18]
    ]) {
      g.beginPath()
      g.arc(cx, cy, 3, 0, Math.PI * 2)
      g.stroke()
    }
    g.beginPath()
    g.arc(9, 9, 9, 0, Math.PI / 2)
    g.stroke()
    g.restore()
    markTex.needsUpdate = true
  }

  function retheme() {
    /* the mark stands off the hole: the ink's light colour on the dark ball when dark, the light ball's own mark colour
       (the page's colour on the carbon ball) when light */
    paintMark(tokenHex(isDark() ? '--foreground' : lightBall().mark))
    const p = readCosmosPalette()
    if (!p) return
    /* the ball in both schemes: when dark in the scheme's darkest colour; when light the light ball (LIGHT_BALLS,
       carbon fibre by default, its weave from harness-metal.js injectCarbon). The halo shows only in light and only
       when ?halo= asks for it (well: the pit in the ink | soft: a lighter, shorter pit | dust: the swirling grain, no
       pit); by default the net and the dust drawn over the ball carry the hole */
    horizon.material = carbonMat
    const hv = lightHalo()
    halo.visible = !p.dark && hv !== 'none'
    haloMat.uniforms.uPit.value = hv === 'well' || hv === 'soft' ? 1 : 0
    haloMat.uniforms.uPitAmt.value = hv === 'soft' ? 0.5 : 1
    haloMat.uniforms.uReach.value = hv === 'soft' ? 2.0 : 2.75
    haloMat.uniforms.uPage.value.copy(lin(THREE, tokenHex('--background')))
    const lb = lightBall()
    carbonMat.color.copy(lin(THREE, p.dark ? p.horizon : lookHex(lb.colour)))
    carbonMat.envMapIntensity = p.dark ? 0.1 : lb.env
    carbonMat.roughness = p.dark ? 0.4 : lb.rough
    carbonMat.metalness = p.dark ? 1 : lb.metal
    fibre.uCarbon.value = !p.dark && lb.fibre ? 1 : 0
    carbonMat.clearcoat = !p.dark && lb.fibre ? 0.15 : 0
    carbonMat.clearcoatRoughness = 0.4
    horizonMat.uniforms.uHorizon.value.copy(lin(THREE, p.horizon))
    horizonMat.uniforms.uGlow.value.copy(lin(THREE, p.glow))
    horizonMat.uniforms.uRim.value = 0 // no line round main: the hole's edge is the hole's own colour
    haloMat.uniforms.uGlow.value.copy(lin(THREE, p.glow))
    haloMat.uniforms.uAlpha.value = p.dark ? 0.7 : lightHalo() === 'dust' ? 1 : 0.55
    haloMat.uniforms.uHorizon.value.copy(lin(THREE, p.horizon))
    haloMat.uniforms.uBurn.value = p.dark || lightHalo() === 'dust' ? 0 : 1
    paintRamp(THREE, diskMat, p)
    diskMat.uniforms.uAlpha.value = p.dark ? 0.32 : 0.55
    /* in light the dust that crosses the ball is drawn in the page's colour; ?dust=plain keeps it in the ink */
    diskMat.uniforms.uOver.value = p.dark || new URLSearchParams(location.search).get('dust') === 'plain' ? 0 : 1
    diskMat.uniforms.uOverCol.value.copy(lin(THREE, tokenHex('--background')))
    for (const m of [haloMat, diskMat]) {
      m.blending = p.dark ? THREE.AdditiveBlending : THREE.NormalBlending
      m.needsUpdate = true
    }
  }
  retheme()

  /* the halo and the disk draw after the fabric's sheet (field-3d.js, renderOrder 0) */
  halo.renderOrder = 2
  disk.renderOrder = 2

  const q = new THREE.Quaternion()
  const centre = new THREE.Vector3()
  const away = new THREE.Vector3()
  const scale = new THREE.Vector3()
  return {
    group,
    /* The halo faces the camera and sits well behind the hole, scaled up so it covers the same circle on screen: a
       flat sheet through the centre would cut the harness in two, light on the parts behind it and none on the parts
       in front, with a straight seam between. Pushed back past the whole harness, every part of it is in front.
       `time` is the scene clock, held still under reduced motion. */
    update(time, camera) {
      this.face(camera)
      haloMat.uniforms.uTime.value = time * SPIN
      diskMat.uniforms.uTime.value = time * SPIN
    },
    /* turn the halo to `camera` as it is about to be drawn: called again just before each render, after the camera
       has moved, or the halo trails the hole by a frame when the view moves fast */
    face(camera) {
      group.getWorldQuaternion(q).invert()
      halo.quaternion.copy(q.multiply(camera.quaternion))
      /* the mark sits on the hole's surface toward the camera, turned to it */
      mark.quaternion.copy(halo.quaternion)
      mark.position.copy(group.worldToLocal(camera.position.clone())).setLength(radius * 1.01)
      group.getWorldPosition(centre)
      group.getWorldScale(scale)
      away.copy(centre).sub(camera.position)
      const dist = away.length()
      if (dist > 1e-4) {
        const back = HALO_BACK * radius * scale.x
        away.multiplyScalar(back / dist).add(centre)
        halo.position.copy(group.worldToLocal(away))
        halo.scale.setScalar((dist + back) / dist)
      }
    },
    setPixelRatio(dpr) {
      diskMat.uniforms.uDpr.value = dpr
    },
    retheme,
    dispose() {
      markTex.dispose()
      carbonMat.dispose()
      for (const o of [horizon, halo, disk, mark]) {
        o.geometry.dispose()
        o.material.dispose()
      }
    }
  }
}

/* ── energy flowing through the universe ──────────────────────────────────
   A handful of streams, each a loose current of fine points wound round the scene well outside the harness: a closed
   path that rises and falls and breathes, the points drifting along it inside a cross-section that swells and thins
   like smoke. A few points sparkle; one in a hundred is a warm spark in the loop's colours. All placed and moved on the
   graphics card. */

/* each page draws the same flow in its own figure, six streams each (the shader holds six):
   `streams`, the landing's loose rings at every height; `halo`, the harness's crown, tight rings orbiting the mark at its own
   height, close and quick, turning against each other, and a little far off, floating just above the horizon; `synapse`, the brain's, loose rings like the landing's at every
   height, slower and set at their own angles. Columns: radius, height, wave amplitude, wave count · speed, width, squash, phase */
const PATTERNS = {
  halo: [
    [2.2, 0.9, 0.12, 2, 0.04, 0.12, 1, 0.0],
    [2.7, 1.4, 0.16, 3, -0.034, 0.14, 1, 1.6],
    [3.3, 0.5, 0.2, 3, 0.028, 0.16, 1, 3.1],
    [4.0, 1.1, 0.24, 4, -0.022, 0.2, 1, 4.7],
    [26.0, 3.2, 0.8, 5, 0.003, 1.4, 0.6, 2.0],
    [30.0, 4.6, 1.0, 7, -0.002, 1.8, 0.55, 5.0]
  ],
  synapse: [
    [5.4, 1.6, 1.0, 3, 0.006, 0.45, 0.75, 0.6],
    [7.2, 3.0, 1.2, 2, -0.004, 0.6, 0.8, 2.1],
    [9.6, 1.2, 1.5, 3, 0.003, 0.75, 0.68, 3.5],
    [6.2, 4.0, 0.8, 4, -0.005, 0.4, 0.88, 4.8],
    [12.0, 2.4, 2.0, 2, 0.0025, 0.95, 0.7, 0.2],
    [8.2, 0.9, 0.7, 5, 0.0045, 0.42, 0.78, 5.9]
  ],
  streams: null
}
/* the share of each figure's points shown (the rest fade out one by one, as setFull does): the halo is sparser */
const KEEP = { halo: 0.5 }
const STREAMS = [
  [5.0, 1.8, 0.9, 2, 0.012, 0.42, 0.72, 0.0],
  [6.8, 3.2, 1.3, 3, -0.009, 0.6, 0.8, 1.7],
  [9.0, 1.6, 1.6, 2, 0.007, 0.75, 0.66, 3.1],
  [5.8, 4.4, 0.7, 4, -0.014, 0.36, 0.9, 4.4],
  [11.5, 2.8, 2.2, 3, 0.005, 0.95, 0.7, 5.6],
  [7.6, 1.2, 0.6, 5, 0.01, 0.4, 0.78, 2.4]
]
const PER_STREAM = 630

const FLOW_VS = `
  uniform float uTime; uniform float uDpr; uniform float uKeep;
  uniform vec4 uA[6]; uniform vec4 uB[6];
  attribute float aI; attribute float aU; attribute vec2 aOff; attribute float aS; attribute float aSpark; attribute float aT;
  varying float vA; varying float vT;
  void main() {
    int i = int(aI);
    vec4 A = uA[i]; vec4 B = uB[i];
    float s = fract(aU + uTime * B.x);
    float ang = 6.2832 * s;
    float rr = A.x * (1.0 + 0.16 * sin(3.0 * ang + B.w + uTime * 0.05));
    float y = A.y + A.z * sin(A.w * ang + B.w + uTime * 0.09);
    vec3 radial = vec3(cos(ang), 0.0, sin(ang));
    float w = B.y * (0.3 + 0.7 * pow(sin(3.1416 * fract(s * 2.0 + B.w * 0.31 + uTime * 0.01)), 2.0));
    vec3 pos = vec3(cos(ang) * rr, y, sin(ang) * rr * B.z) + radial * aOff.x * w + vec3(0.0, aOff.y * w * 0.6, 0.0);
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mv;
    float tw = aSpark > 0.0 ? 0.6 + 0.4 * sin(uTime * 2.6 + aSpark * 40.0) : 1.0;
    gl_PointSize = aS * (aSpark > 0.0 ? 2.4 : 1.0) * uDpr * (1.0 + 3.0 / -mv.z);
    vA = (aSpark > 0.0 ? tw : 0.38) * (0.5 + 0.5 * exp(-dot(aOff, aOff) * 0.8));
    /* the share of the points kept: each has its own place in the order they go out, fading, never cut */
    vA *= 1.0 - smoothstep(uKeep - 0.08, uKeep, fract(aU * 57.31 + aI * 0.37));
    vT = aT;
  }`

export function buildEnergyFlow(THREE, { seed = 31, pattern = 'streams' } = {}) {
  const rnd = mulberry32(seed)
  const streams = PATTERNS[pattern] ?? STREAMS
  const N = streams.length * PER_STREAM
  const geo = new THREE.BufferGeometry()
  const f = (n) => new Float32Array(n)
  const aI = f(N)
  const aU = f(N)
  const aOff = f(N * 2)
  const aS = f(N)
  const aSpark = f(N)
  const aT = f(N)
  for (let i = 0; i < N; i++) {
    aI[i] = Math.floor(i / PER_STREAM)
    aU[i] = rnd()
    aOff[i * 2] = gauss(rnd)
    aOff[i * 2 + 1] = gauss(rnd)
    aS[i] = 1.0 + rnd() ** 4 * 2.2
    aSpark[i] = rnd() < 0.025 ? 0.1 + rnd() : 0
    aT[i] = rnd() < 0.01 ? 1 + Math.floor(rnd() * 3) : 0
  }
  geo.setAttribute('position', new THREE.BufferAttribute(f(N * 3), 3))
  geo.setAttribute('aOff', new THREE.BufferAttribute(aOff, 2))
  for (const [k, a] of Object.entries({ aI, aU, aS, aSpark, aT })) geo.setAttribute(k, new THREE.BufferAttribute(a, 1))
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 40)
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...rampUniforms(THREE),
      uTime: { value: 0 },
      uDpr: { value: 1 },
      uKeep: { value: (KEEP[pattern] ?? 1) * 1.08 },
      uA: { value: streams.map((s) => new THREE.Vector4(s[0], s[1], s[2], s[3])) },
      uB: { value: streams.map((s) => new THREE.Vector4(s[4], s[5], s[6], s[7])) }
    },
    vertexShader: FLOW_VS,
    fragmentShader: DOT_FS,
    transparent: true,
    depthWrite: false
  })
  const points = new THREE.Points(geo, mat)
  points.name = 'energy-flow'
  /* after the fabric's sheet (field-3d.js, renderOrder 0), like the hole's halo and disk: the sheet writes no depth
     here, so at the same order three.js sorts the two by distance, and whenever the sheet came second it painted the
     page's colour over every point behind it — the lower sky went black partway down the scroll */
  points.renderOrder = 2

  function retheme() {
    const p = readCosmosPalette()
    if (!p) return
    paintRamp(THREE, mat, p)
    mat.uniforms.uAlpha.value = p.dark ? 1 : 0.8
    mat.blending = p.dark ? THREE.AdditiveBlending : THREE.NormalBlending
    mat.needsUpdate = true
  }
  retheme()

  return {
    points,
    update(time) {
      mat.uniforms.uTime.value = time * SPIN
    },
    setPixelRatio(dpr) {
      mat.uniforms.uDpr.value = dpr
    },
    /* how full the flow is: 1 every point, less a thinner sky (the points go out one by one) */
    setFull(share) {
      mat.uniforms.uKeep.value = share * 1.08
    },
    retheme,
    dispose() {
      geo.dispose()
      mat.dispose()
    }
  }
}

/* ── the shield: a sphere of hexagons round the black hole, made of energy ─
   The energy that runs in along the columns once the harness has latched does not grow a brain here: it spreads over a
   shell round main, cell by cell from the four points where it arrives, in the brain's growth colour (--ring), and
   settles into a faint shield of hexagons (a Goldberg tiling: the dual of a subdivided icosahedron, hexagons and twelve
   pentagons). Each cell is fine points along its inset outline, never a drawn line, and there is no shell and no rim:
   only the near half is drawn, lying over the hole's face, and its cells thin out toward the edge so it never reads as
   a ring. A slow band of light sweeps across it, and now and then a small group of two or three touching cells lights
   in one of the loop's colours. `cells` and `outlines` let the dive pick one to go through, and `setTarget` lights
   that one before the camera reaches it. */

const SHIELD_VS = `
  uniform float uTime; uniform float uGrow0; uniform float uDpr; uniform vec3 uE[4]; uniform float uGap; uniform float uH;
  uniform float uTarget; uniform float uTargetOn; uniform float uOpenI; uniform float uOpenAmt;
  uniform float uHoleR;
  attribute vec3 aC; attribute float aG; attribute float aI;
  varying float vA; varying float vF; varying float vT; varying float vOver;
  void main() {
    /* one cell can open (uOpenI, by uOpenAmt): its outline widens out from its middle and fades */
    float opening = abs(aI - uOpenI) < 0.5 ? uOpenAmt : 0.0;
    vec3 mid = aC * length(position);
    vec4 mv = modelViewMatrix * vec4(mid + (position - mid) * (1.0 + 1.4 * opening), 1.0);
    vec3 n = normalize(normalMatrix * aC);
    float facing = dot(n, normalize(-mv.xyz));
    float fr = 1.0 - abs(facing);
    float d = 10.0;
    for (int i = 0; i < 4; i++) d = min(d, acos(clamp(dot(aC, uE[i]), -1.0, 1.0)));
    float age = uTime - (uGrow0 + d * 0.6);
    float on = smoothstep(0.0, 0.4, age);
    float flash = age > 0.0 ? exp(-age * 2.0) : 0.0;
    float wave = pow(0.5 + 0.5 * sin(dot(aC, vec3(0.62, 0.48, 0.62)) * 5.0 - uTime * 0.5), 16.0);
    /* a whole group of touching cells lights together (aG is the group's own random), fading in and out */
    float slot = uTime * 0.35 + aG * 3.0;
    float lit = step(0.993, fract(aG * 91.7 + floor(slot) * 0.137)) * sin(3.1416 * fract(slot));
    float target = abs(aI - uTarget) < 0.5 ? uTargetOn : 0.0;
    /* the near half only: the far half would show only outside the hole and double the cells there, a ring */
    /* quiet: a faint net, its growth a soft brightening (no colour); only a rare lit group leans to the ring colour */
    float edge = (1.0 - 0.85 * pow(fr, 3.0)) * smoothstep(0.0, 0.25, facing);
    vA = ((on * (0.11 + 0.05 * wave + 0.35 * lit) + flash * 0.2) * edge + target * 0.7) * (1.0 - opening);
    vF = clamp(lit * 0.7 + target * 0.8, 0.0, 1.0);
    vT = 0.0;
    /* whether this point lies in front of the hole as the camera sees it: the view ray through it passes within the
       hole's radius of main's centre (the shield's own centre) */
    vec3 cv = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    vec3 dir = normalize(mv.xyz);
    float miss = length(cv - dot(cv, dir) * dir);
    float holeR = uHoleR * length(modelViewMatrix[0].xyz);
    vOver = 1.0 - smoothstep(holeR * 0.92, holeR, miss);
    gl_Position = projectionMatrix * mv;
    /* the gap between two dots of an outline, in device pixels: as the camera comes close the cells grow on screen
       and the dots would drift apart into nothing, so they grow with it (only as far as it takes, to a limit) */
    float gap = uGap * length(modelViewMatrix[0].xyz) * projectionMatrix[1][1] / -mv.z * uH * 0.5;
    gl_PointSize = max(uDpr * (1.4 + 0.4 * flash + 0.4 * lit + 0.6 * target), min(gap * 0.45, uDpr * 2.3));
  }`
const SHIELD_FS = `
  uniform vec3 uGlow; uniform vec3 uFire; uniform vec3 uW; uniform vec3 uD; uniform vec3 uS; uniform float uAlpha;
  uniform vec3 uOverCol; uniform float uOver; uniform float uOverGain;
  varying float vA; varying float vF; varying float vT; varying float vOver;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    vec3 col = vT < 0.5 ? uGlow : vT < 1.5 ? uW : vT < 2.5 ? uD : uS;
    /* quiet: a lit group only leans toward its colour */
    col = mix(uGlow, col, 0.45);
    /* light: where the net crosses the dark hole it is drawn in the page's colour, stronger, so it shows on the ball
       as it does in the dark */
    float over = vOver * uOver;
    col = mix(col, uOverCol, over);
    float alpha = vA * uAlpha * mix(1.0, uOverGain, over);
    gl_FragColor = vec4(mix(col, uFire, vF), smoothstep(0.5, 0.1, d) * alpha);
    #include <colorspace_fragment>
  }`

/* ── neurons on the shield ────────────────────────────────────────────────
   Any cell of the shield can hold a neuron, but two neurons in a row are never neighbours: the next one sits at least
   three cells away, two whole hexagons between them, and the signal runs between them as a little path of electricity
   along the walls between the hexagons. A neuron grows in the middle of its cell (a thin membrane round a small nucleus,
   fine dendrites reaching toward its cell's corners); then its signal leaves it for the nearest corner, runs the
   walls (a bright head, a short fading tail, a faint trace left behind) to a corner of the next neuron's cell and in to
   its middle, and only there does that neuron grow. A neuron fires on in branches, as one does: one to three signals
   leave it at once, each to its own next neuron, so a cascade spreads across the shield, mostly onward, several at a
   time, and what it lit fades out behind it. All of it is light in one
   colour, the energy's (--ring), added onto the scene, and only on the near half of the shield: soft points, sized
   with distance. */

/* how big the neurons draw: every point of them scaled by this */
const NEURON_SIZE = 1.8
const NEURON_VS = `
  uniform float uDpr;
  attribute float aA; attribute float aS;
  varying float vA;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * normalize(position));
    vA = aA * smoothstep(0.0, 0.25, dot(n, normalize(-mv.xyz)));
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uDpr * aS * (${(6 * NEURON_SIZE).toFixed(2)} / -mv.z);
  }`
const NEURON_FS = `
  uniform vec3 uFire; uniform float uAlpha; uniform float uQuiet;
  varying float vA;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    gl_FragColor = vec4(uFire, exp(-d * d * 3.2) * vA * uAlpha * (1.0 - uQuiet));
    #include <colorspace_fragment>
  }`

/* Timings, in seconds: a neuron grows over N_GROW and fires its branches once it is N_SEND of the way grown; a signal
   runs the walls at N_SPEED walls a second; the neuron stays lit until all its signals have landed and N_HOLD more,
   then goes out over N_FADE, as each signal's trace does once it has landed. A cascade runs at most N_DEPTH neurons
   deep, at most N_CASCADES run at once, and a new one starts every N_START_MIN to N_START_MAX seconds. */
const N_GROW = 0.45
const N_SEND = 0.7
const N_SPEED = 9
const N_HOLD = 0.25
const N_FADE = 0.9
const N_DEPTH = 5
const N_CASCADES = 4
const N_START_MIN = 0.4
const N_START_MAX = 1.6
/* how many branches a neuron fires: the first of a cascade N_BRANCH_MAX, the rest one to N_BRANCH_MAX */
const N_BRANCH_MAX = 3
/* how far the next neuron sits, in cells across walls: 3 leaves two hexagons between them, the least it may */
const N_HOPS = 3
/* the signal's tail, in walls, and the trace it leaves (its brightness) */
const N_TAIL = 1.2
const N_TRACE = 0.25
/* a neuron: its body (a thin membrane of N_MEM_PTS round one small nucleus) and up to six dendrites with a twig each,
   points close enough together to read as fine lines */
const N_MEM_PTS = 24
const N_DEND_PTS = 16
const N_TWIG_PTS = 6
const N_BODY = N_MEM_PTS + 1 + 6 * (N_DEND_PTS + N_TWIG_PTS)
/* a signal's path: its points per wall's length, and at most this many in all */
const N_PATH_PER_WALL = 16
const N_PATH_MAX = 360
/* how many neurons and signals can be alive at once (lit or fading) */
const N_POOL = 40

function buildNeurons(THREE, { centres, faces, radius, seed = 41 }) {
  const rnd = mulberry32(seed)
  const shuffled = (list) => [...list].sort(() => rnd() - 0.5)
  /* each cell's neighbours: the cells across its walls */
  const near = centres.map(() => new Set())
  for (const [a, b, c] of faces) {
    near[a].add(b).add(c)
    near[b].add(a).add(c)
    near[c].add(a).add(b)
  }
  const links = near.map((n) => [...n])
  /* the corners: one per face of the icosphere, where three cells meet; a wall runs between the two corners of the
     two faces that share an edge (the edge between two cells' middles) */
  const corners = faces.map(([a, b, c]) => centres[a].clone().add(centres[b]).add(centres[c]).normalize())
  const cellCorners = centres.map(() => [])
  const edges = new Map()
  faces.forEach((ids, f) => {
    for (const id of ids) cellCorners[id].push(f)
    for (let j = 0; j < 3; j++) {
      const a = ids[j]
      const b = ids[(j + 1) % 3]
      const key = a < b ? a * centres.length + b : b * centres.length + a
      if (!edges.has(key)) edges.set(key, [])
      edges.get(key).push(f)
    }
  })
  const cornerNear = faces.map(() => [])
  for (const [f, g] of edges.values()) {
    if (g === undefined) continue
    cornerNear[f].push(g)
    cornerNear[g].push(f)
  }
  /* a wall's length on the unit shell, the unit the signal's speed and tail are measured in */
  const wall = corners[0].distanceTo(corners[cornerNear[0][0]])
  const lift = radius * 1.004

  const count = N_POOL * (N_BODY + N_PATH_MAX)
  const pos = new Float32Array(count * 3)
  const aA = new Float32Array(count)
  const aS = new Float32Array(count)
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('aA', new THREE.BufferAttribute(aA, 1))
  geo.setAttribute('aS', new THREE.BufferAttribute(aS, 1))
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 1.2)
  const pointMat = new THREE.ShaderMaterial({
    uniforms: { uDpr: { value: 1 }, uFire: { value: new THREE.Color() }, uAlpha: { value: 1 }, uQuiet: { value: 0 } },
    vertexShader: NEURON_VS,
    fragmentShader: NEURON_FS,
    transparent: true,
    depthWrite: false
  })
  const points = new THREE.Points(geo, pointMat)
  points.name = 'shield-neurons'
  const object = new THREE.Group()
  object.add(points)

  const A = new THREE.Vector3()
  const D = new THREE.Vector3()
  const P = new THREE.Vector3()
  const T = new THREE.Vector3()
  const Q = new THREE.Vector3()
  /* the direction to the camera from the shield's middle, as last seen (shield-local), or null */
  const view = new THREE.Vector3()
  let seen = false

  /* the cells exactly `hops` walls away from cell `k` */
  function cellsWithin(k, hops) {
    const dist = new Map([[k, 0]])
    const queue = [k]
    for (let qi = 0; qi < queue.length; qi++) {
      const c = queue[qi]
      const d = dist.get(c)
      if (d === hops) continue
      for (const x of links[c])
        if (!dist.has(x)) {
          dist.set(x, d + 1)
          queue.push(x)
        }
    }
    return dist
  }
  function cellsAt(k, hops) {
    return [...cellsWithin(k, hops)].filter(([, d]) => d === hops).map(([c]) => c)
  }
  /* whether cell `x` keeps two hexagons between it and every neuron lit now or about to be (a signal on its way) */
  function apart(x) {
    const close = cellsWithin(x, N_HOPS - 1)
    return !neurons.some((n) => close.has(n.k)) && !signals.some((s) => !s.landed && close.has(s.to))
  }
  /* the next neuron's cell: N_HOPS cells on (now and then one more), one its cascade has not lit, two hexagons clear of
     every other lit neuron, where the camera sees it, and mostly straight on from the way the cascade came */
  function nextCell(k, dir, lit) {
    const hops = rnd() < 0.25 ? N_HOPS + 1 : N_HOPS
    let best = -1
    let score = Number.NEGATIVE_INFINITY
    for (const x of cellsAt(k, hops)) {
      if (lit.has(x) || (seen && centres[x].dot(view) < 0.4) || !apart(x)) continue
      const s = (dir ? D.subVectors(centres[x], centres[k]).normalize().dot(dir) : 0) + rnd() * 0.8
      if (s > score) {
        score = s
        best = x
      }
    }
    return best
  }
  /* the shortest run of walls from any corner of cell `a` to any corner of cell `b`: corners, in order */
  function wallPath(a, b) {
    const goal = new Set(cellCorners[b])
    const prev = new Map()
    const queue = []
    for (const f of shuffled(cellCorners[a])) {
      prev.set(f, -1)
      queue.push(f)
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const f = queue[qi]
      if (goal.has(f)) {
        const out = []
        for (let g = f; g >= 0; g = prev.get(g)) out.push(g)
        return out.reverse()
      }
      for (const g of shuffled(cornerNear[f]))
        if (!prev.has(g)) {
          prev.set(g, f)
          queue.push(g)
        }
    }
    return null
  }
  /* a signal's path from cell `a`'s middle out to a corner, along the walls, and in to cell `b`'s middle: points on
     the unit shell, each with its sideways direction and its distance from the start (in walls) */
  function tracePath(a, b, run) {
    const stops = [centres[a], ...run.map((f) => corners[f]), centres[b]]
    const pts = []
    const side = []
    const at = []
    let s = 0
    for (let i = 0; i < stops.length - 1; i++) {
      const p0 = stops[i]
      const p1 = stops[i + 1]
      const len = p0.distanceTo(p1) / wall
      const n = Math.max(2, Math.ceil(len * N_PATH_PER_WALL))
      D.subVectors(p1, p0)
      const across = new THREE.Vector3().crossVectors(D, P.addVectors(p0, p1)).normalize()
      for (let j = i === 0 ? 0 : 1; j <= n && pts.length < N_PATH_MAX; j++) {
        pts.push(
          p0
            .clone()
            .lerp(p1, j / n)
            .normalize()
        )
        side.push(across)
        at.push(s + (len * j) / n)
      }
      s += len
    }
    return { pts, side, at, len: s }
  }

  const neurons = []
  const signals = []
  let nextAt = 0
  let last = 0
  function grow(k, depth, chain, dir, entry) {
    if (neurons.length >= N_POOL) return
    chain.add(k)
    const own = cellCorners[k]
    neurons.push({
      k,
      age: 0,
      depth,
      chain,
      dir,
      entry,
      exits: [],
      pending: 0,
      sent: false,
      until: Number.POSITIVE_INFINITY,
      rot: rnd() * 6.28,
      /* a frame on the shell round the cell's middle, toward one neighbour */
      toward: centres[links[k][0]],
      /* the dendrites: one toward each corner of its cell, of its own length, never out past the cell's outline */
      dendrites: own.map((f) => ({
        f,
        seed: rnd() * 100,
        amp: 0.03 + rnd() * 0.04,
        len: 0.45 + rnd() * 0.25,
        twig: { at: 0.3 + rnd() * 0.25, side: rnd() < 0.5 ? 1 : -1, len: 0.15 + rnd() * 0.15 }
      }))
    })
  }
  /* neuron `n` fires its branches: a signal to each next neuron there is room for; with none, the cascade ends there */
  function send(n) {
    n.sent = true
    const want = n.depth >= N_DEPTH - 1 ? 0 : n.depth === 0 ? N_BRANCH_MAX : 1 + Math.floor(rnd() * N_BRANCH_MAX)
    for (let i = 0; i < want && signals.length < N_POOL; i++) {
      /* each branch keeps two hexagons clear of the ones already on their way (apart, through nextCell) */
      const to = nextCell(n.k, n.dir, n.chain)
      if (to < 0) break
      const run = wallPath(n.k, to)
      if (!run) continue
      n.exits.push(run[0])
      n.pending++
      signals.push({ from: n, to, age: 0, landed: false, entry: run[run.length - 1], ...tracePath(n.k, to, run) })
    }
    if (!n.pending) n.until = n.age + N_HOLD
  }

  let w = 0
  const put = (v, a, size) => {
    pos[w * 3] = v.x
    pos[w * 3 + 1] = v.y
    pos[w * 3 + 2] = v.z
    aA[w] = a
    aS[w] = size
    w++
  }
  /* a point `f` of the way from a to b (unit vectors), nudged sideways by `side` (in a-to-b lengths), on the shell */
  const along = (out, a, b, f, side) => {
    D.subVectors(b, a)
    T.crossVectors(D, P.addVectors(a, b)).normalize()
    return out
      .copy(a)
      .addScaledVector(D, f)
      .addScaledVector(T, side * D.length())
      .normalize()
      .multiplyScalar(lift)
  }

  /* `toCamera`: the direction to the camera from the shield's middle (shield-local), so a cascade runs where it is seen */
  function update(t, on, toCamera) {
    const dt = Math.min(0.05, Math.max(0, t - last))
    last = t
    seen = !!toCamera
    if (toCamera) view.copy(toCamera)
    const chains = new Set(neurons.map((n) => n.chain)).size
    if (on && t >= nextAt && chains < N_CASCADES) {
      /* where the camera sees it, two hexagons clear of every lit neuron */
      for (let i = 0; i < 40; i++) {
        const start = Math.floor(rnd() * centres.length)
        if ((seen && centres[start].dot(view) < 0.55) || !apart(start)) continue
        grow(start, 0, new Set(), null, -1)
        break
      }
      /* a new cascade every so often, so several run at once */
      nextAt = t + N_START_MIN + rnd() * (N_START_MAX - N_START_MIN)
    }
    w = 0
    /* the signals: a bright head running the walls, a short tail fading behind it, a faint trace where it has been */
    for (const s of signals) {
      s.age += dt
      const head = s.age * N_SPEED
      if (!s.landed && head >= s.len) {
        s.landed = true
        if (--s.from.pending === 0) s.from.until = s.from.age + N_HOLD
        const dir = D.subVectors(centres[s.to], centres[s.from.k]).normalize().clone()
        grow(s.to, s.from.depth + 1, s.from.chain, dir, s.entry)
      }
      const gone = s.landed ? Math.max(0, 1 - (s.age - s.len / N_SPEED) / N_FADE) : 1
      for (let i = 0; i < s.pts.length; i++) {
        const behind = head - s.at[i]
        if (behind < 0) break
        const tail = Math.exp(-behind / N_TAIL)
        /* right behind the head it flickers and jumps a hair sideways, as a spark does; the trace lies still */
        const live = Math.max(0, 1 - behind / 0.5)
        const jump = live > 0 ? (Math.random() - 0.5) * 0.12 * wall * live : 0
        Q.copy(s.pts[i]).addScaledVector(s.side[i], jump).normalize().multiplyScalar(lift)
        const flicker = live > 0 && Math.random() < 0.25 ? 0.55 : 1
        put(Q, (N_TRACE + 0.45 * tail * flicker) * gone, 1.8 + 1.4 * tail * tail + (behind < 0.15 ? 2.5 : 0))
      }
    }
    for (let i = signals.length - 1; i >= 0; i--)
      if (signals[i].landed && signals[i].age > signals[i].len / N_SPEED + N_FADE) signals.splice(i, 1)
    /* the neurons */
    for (const n of neurons) {
      n.age += dt
      if (!n.sent && n.age >= N_GROW * N_SEND) send(n)
      const grown = Math.min(1, n.age / N_GROW)
      const reach = 1 - (1 - grown) ** 2
      const bloom = grown * grown * (3 - 2 * grown)
      const fade = n.age < n.until ? 1 : Math.max(0, 1 - (n.age - n.until) / N_FADE)
      const c = centres[n.k]
      const n0 = n.toward
      /* the body, in the middle of its cell: a thin membrane, a slightly uneven ring, round one small nucleus; no glow
         round it, so it reads as a cell, not a flare */
      for (let i = 0; i < N_MEM_PTS; i++) {
        const an = n.rot + (i / N_MEM_PTS) * 6.283
        const r = 0.11 * (1 + 0.12 * Math.sin(an * 3 + n.rot)) * bloom
        along(Q, c, n0, r * Math.cos(an), r * Math.sin(an))
        put(Q, 0.3 * fade * bloom, 1.6)
      }
      put(A.copy(c).multiplyScalar(lift), 0.4 * fade * bloom, 3 * bloom)
      /* the dendrites, out from the body toward the cell's corners, thick at the body and thinning; none toward the
         corners its signals leave and arrive by, where the signal's own path runs */
      for (const d of n.dendrites) {
        const skip = d.f === n.entry || n.exits.includes(d.f)
        const corner = corners[d.f]
        const wv = (f) => Math.sin(f * 11 + d.seed) * d.amp * Math.sin(f * Math.PI)
        const end = 0.14 + (d.len - 0.14) * reach
        for (let j = 0; j < N_DEND_PTS; j++) {
          const f = 0.14 + (end - 0.14) * (j / (N_DEND_PTS - 1))
          const root = Math.max(0, 1 - (f - 0.14) / 0.25)
          along(Q, c, corner, f, wv(f))
          put(Q, skip ? 0 : (0.22 + 0.18 * root) * fade * bloom, 1.2 + 1.6 * root * root)
        }
        const tg = reach * d.len < d.twig.at ? 0 : Math.min(1, (reach * d.len - d.twig.at) / 0.2)
        for (let j = 0; j < N_TWIG_PTS; j++) {
          const k2 = j / (N_TWIG_PTS - 1)
          along(
            Q,
            c,
            corner,
            d.twig.at + 0.3 * d.twig.len * k2 * tg,
            wv(d.twig.at) + d.twig.side * 0.6 * d.twig.len * k2 * tg
          )
          put(Q, skip || tg === 0 ? 0 : 0.18 * fade, 1.1)
        }
      }
    }
    for (let i = neurons.length - 1; i >= 0; i--) if (neurons[i].age > neurons[i].until + N_FADE) neurons.splice(i, 1)
    aA.fill(0, w)
    for (const k of ['position', 'aA', 'aS']) geo.getAttribute(k).needsUpdate = true
  }
  function retheme() {
    const pal = readCosmosPalette()
    if (!pal) return
    pointMat.uniforms.uFire.value.copy(lin(THREE, pal.fire))
    pointMat.uniforms.uAlpha.value = pal.dark ? 0.4 : 0.34
    pointMat.blending = pal.dark ? THREE.AdditiveBlending : THREE.NormalBlending
    pointMat.needsUpdate = true
  }
  retheme()
  return {
    object,
    update,
    retheme,
    setPixelRatio(dpr) {
      pointMat.uniforms.uDpr.value = dpr
    },
    /* dim every neuron by `amount` (0..1): 1 is all of them out */
    quiet(amount) {
      pointMat.uniforms.uQuiet.value = amount
    },
    dispose() {
      geo.dispose()
      pointMat.dispose()
    }
  }
}

export function buildShield(THREE, { radius, detail = 5, inset = 0.82, perEdge = 16, seed = 3 }) {
  const rnd = mulberry32(seed)
  /* the icosphere's vertices (merged) are the cells' centres; its faces' centroids are their corners */
  const ico = new THREE.IcosahedronGeometry(1, detail)
  const p = ico.getAttribute('position')
  const key = (v) => `${v.x.toFixed(5)},${v.y.toFixed(5)},${v.z.toFixed(5)}`
  const index = new Map()
  const centres = []
  const outlines = [] // each cell's corners on the shell, in order round it (group-local)
  const tiles = [] // each cell's full outline, not inset: the cells tile the shell with no gap between them
  const faces = []
  for (let f = 0; f < p.count; f += 3) {
    const ids = [0, 1, 2].map((j) => {
      const v = new THREE.Vector3().fromBufferAttribute(p, f + j).normalize()
      const k = key(v)
      if (!index.has(k)) {
        index.set(k, centres.length)
        centres.push(v)
      }
      return index.get(k)
    })
    faces.push(ids)
  }
  ico.dispose()
  const corners = centres.map(() => [])
  for (const ids of faces) {
    const c = centres[ids[0]].clone().add(centres[ids[1]]).add(centres[ids[2]]).normalize()
    for (const id of ids) corners[id].push(c)
  }
  /* the cells in small groups of touching neighbours (two or three), each with one random of its own */
  const near = centres.map(() => new Set())
  for (const [a, b, c] of faces) {
    near[a].add(b).add(c)
    near[b].add(a).add(c)
    near[c].add(a).add(b)
  }
  const groupOf = centres.map(() => -1)
  const groupRnd = []
  const order = centres.map((_, i) => i).sort(() => rnd() - 0.5)
  for (const i of order) {
    if (groupOf[i] >= 0) continue
    const g = groupRnd.length
    groupRnd.push(rnd())
    groupOf[i] = g
    const want = 1 + Math.floor(rnd() * 2)
    let added = 0
    for (const j of near[i]) {
      if (added >= want) break
      if (groupOf[j] >= 0) continue
      groupOf[j] = g
      added++
    }
  }
  const pos = []
  const aC = []
  const aG = []
  const aI = []
  const v = new THREE.Vector3()
  centres.forEach((cn, i) => {
    /* order the corners round the centre, inset them toward it, and lay points along each side */
    const t1 = new THREE.Vector3(0, 1, 0).cross(cn)
    if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0)
    t1.normalize()
    const t2 = cn.clone().cross(t1)
    const full = corners[i]
      .map((c) => ({ c, a: Math.atan2(c.dot(t2), c.dot(t1)) }))
      .sort((a, b) => a.a - b.a)
      .map(({ c }) => c)
    tiles.push(full.map((c) => c.clone().multiplyScalar(radius)))
    const ring = full.map((c) => cn.clone().lerp(c, inset))
    outlines.push(ring.map((a) => a.clone().normalize().multiplyScalar(radius)))
    const r = groupRnd[groupOf[i]]
    ring.forEach((a, j) => {
      const b = ring[(j + 1) % ring.length]
      for (let m = 0; m < perEdge; m++) {
        v.copy(a)
          .lerp(b, m / perEdge)
          .normalize()
          .multiplyScalar(radius)
        pos.push(v.x, v.y, v.z)
        aC.push(cn.x, cn.y, cn.z)
        aG.push(r)
        aI.push(i)
      }
    })
  })
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('aC', new THREE.Float32BufferAttribute(aC, 3))
  geo.setAttribute('aG', new THREE.Float32BufferAttribute(aG, 1))
  geo.setAttribute('aI', new THREE.Float32BufferAttribute(aI, 1))
  const NEVER = 1e9
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...rampUniforms(THREE),
      uFire: { value: new THREE.Color() },
      uTime: { value: 0 },
      uDpr: { value: 1 },
      uGap: { value: 0 },
      uH: { value: 1 },
      uGrow0: { value: NEVER },
      uTarget: { value: -1 },
      uTargetOn: { value: 0 },
      uOpenI: { value: -1 },
      uOpenAmt: { value: 0 },
      uE: { value: [0, 1, 2, 3].map(() => new THREE.Vector3(0, 1, 0)) },
      uHoleR: { value: radius / 1.6 },
      uOverCol: { value: new THREE.Color() },
      uOver: { value: 0 },
      uOverGain: { value: 2.5 }
    },
    vertexShader: SHIELD_VS,
    fragmentShader: SHIELD_FS,
    transparent: true,
    depthWrite: false
  })
  const points = new THREE.Points(geo, mat)
  points.name = 'shield-cells'
  const group = new THREE.Group()
  group.name = 'shield'
  group.add(points)
  /* The shield is solid, cell by cell: each cell is a filled tile just under its outline, in the page's own
     background (flat), and it turns solid at the moment its own hexagon grows in, so the solid shield spreads out from
     the arms with the hexagons and covers the sphere one cell at a time (nothing is there before its cell is). Once
     there, it covers whatever lies behind or inside it (its far side, the hole's grain, the grips), and only the
     cells, and what is in front of them, show. */
  const fan = []
  const fanC = []
  tiles.forEach((tile, i) => {
    const c = centres[i]
    for (let j = 0; j < tile.length; j++) {
      const p0 = tile[j]
      const p1 = tile[(j + 1) % tile.length]
      for (const v of [c.clone().multiplyScalar(radius), p0, p1]) {
        const w = v.clone().multiplyScalar(0.99)
        fan.push(w.x, w.y, w.z)
        fanC.push(c.x, c.y, c.z)
      }
    }
  })
  const shellGeo = new THREE.BufferGeometry()
  shellGeo.setAttribute('position', new THREE.Float32BufferAttribute(fan, 3))
  shellGeo.setAttribute('aC', new THREE.Float32BufferAttribute(fanC, 3))
  const shellMat = new THREE.ShaderMaterial({
    /* the same growth clock as the cells (shared uniforms), so each tile comes in with its own hexagon */
    uniforms: {
      uColor: { value: new THREE.Color() },
      uTime: mat.uniforms.uTime,
      uGrow0: mat.uniforms.uGrow0,
      uE: mat.uniforms.uE
    },
    vertexShader: `
      uniform float uTime; uniform float uGrow0; uniform vec3 uE[4];
      attribute vec3 aC;
      varying float vOn;
      void main() {
        float d = 10.0;
        for (int i = 0; i < 4; i++) d = min(d, acos(clamp(dot(aC, uE[i]), -1.0, 1.0)));
        vOn = smoothstep(0.0, 0.4, uTime - (uGrow0 + d * 0.6));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      varying float vOn;
      void main() {
        if (vOn < 0.02) discard;
        gl_FragColor = vec4(uColor, vOn);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    side: THREE.DoubleSide
  })
  const shell = new THREE.Mesh(shellGeo, shellMat)
  shell.name = 'shield-shell'
  shell.frustumCulled = false
  /* drawn before the cells and the neurons, so they lie on it */
  shell.renderOrder = -1
  group.add(shell)
  const neurons = buildNeurons(THREE, {
    centres,
    faces,
    radius
  })
  group.add(neurons.object)

  /* the cells' circumradius on the shell, near enough: its area over the hexagon's */
  const cellRadius = radius * Math.sqrt((4 * Math.PI) / centres.length / 2.598)
  /* the distance between two dots along a cell's outline (group-local): a side of the inset outline over its dots */
  mat.uniforms.uGap.value = (cellRadius * inset) / perEdge
  let now = 0
  function retheme() {
    const pal = readCosmosPalette()
    if (!pal) return
    shellMat.uniforms.uColor.value.copy(lin(THREE, tokenHex('--background')))
    paintRamp(THREE, mat, pal)
    mat.uniforms.uFire.value.copy(lin(THREE, pal.fire))
    mat.uniforms.uAlpha.value = pal.dark ? 0.45 : 0.6
    /* in light the net's cells that cross the ball are drawn in the page's colour; ?shield=plain keeps them in the ink */
    const plain = new URLSearchParams(location.search).get('shield') === 'plain'
    mat.uniforms.uOver.value = pal.dark || plain ? 0 : 1
    mat.uniforms.uOverCol.value.copy(lin(THREE, tokenHex('--background')))
    mat.blending = pal.dark ? THREE.AdditiveBlending : THREE.NormalBlending
    mat.needsUpdate = true
    neurons.retheme()
  }
  retheme()

  return {
    group,
    cells: centres.map((c) => c.clone().multiplyScalar(radius)),
    /* each cell's drawn outline: its corners, in order round it, as its points lie (group-local) */
    outlines,
    /* each cell's whole outline, in order round it, not inset (group-local): the portal opens cell by cell over these */
    tiles,
    /* where the drawn outline lies, from a cell's middle (0) to its whole outline (1) */
    inset,
    cellRadius,
    /* the six ends of the shell's axes: what the hero frames */
    extent: [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1]
    ].map(([x, y, z]) => new THREE.Vector3(x, y, z).multiplyScalar(radius)),
    /* spread from the points where the energy arrives (group-local), `delay` seconds from now */
    grow({ entries, delay = 0 }) {
      entries.forEach((e, i) => {
        mat.uniforms.uE.value[i].copy(e).normalize()
      })
      mat.uniforms.uGrow0.value = now + delay
    },
    revealAll() {
      mat.uniforms.uGrow0.value = -NEVER
    },
    /* light cell `index` (of `cells`) by `amount` (0..1), in the growth colour: the one the dive goes through */
    setTarget(index, amount) {
      mat.uniforms.uTarget.value = index
      mat.uniforms.uTargetOn.value = amount
    },
    /* open cell `index` (of `cells`) by `amount` (0..1): its outline widens out from its middle and fades */
    openCell(index, amount) {
      mat.uniforms.uOpenI.value = index
      mat.uniforms.uOpenAmt.value = amount
    },
    /* the opaque shell under the cells on or off: off, the shield is only its glowing outlines */
    setShell(on) {
      shell.visible = on
    },
    update(time, camera) {
      now = time
      mat.uniforms.uTime.value = time
      /* the neurons start firing once the shield has grown, where the camera sees them */
      const view = camera ? group.worldToLocal(camera.getWorldPosition(new THREE.Vector3())).normalize() : null
      neurons.update(time, time > mat.uniforms.uGrow0.value + 2, view)
    },
    setPixelRatio(dpr) {
      mat.uniforms.uDpr.value = dpr
      neurons.setPixelRatio(dpr)
    },
    /* the canvas's height in device pixels, for the outlines' dots (see SHIELD_VS) */
    setViewHeight(h) {
      mat.uniforms.uH.value = h
    },
    /* the neurons dimmed by `amount` (0..1), as when the shield turns into the portal */
    quietNeurons(amount) {
      neurons.quiet(amount)
    },
    retheme,
    dispose() {
      geo.dispose()
      mat.dispose()
      shell.geometry.dispose()
      shellMat.dispose()
      neurons.dispose()
    }
  }
}
