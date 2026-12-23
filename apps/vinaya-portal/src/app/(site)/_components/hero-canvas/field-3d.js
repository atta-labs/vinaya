/* The spacetime fabric as REAL geometry: one ground mesh of ink hairlines that the core's
   mass dishes, and that the shock wave ripples outward through. Same math as the portal's
   fabric.ts (radial fold + three travelling fronts + shimmer) — now displacing actual
   vertices in the same scene as the harness, so the wave passes under and around it. */
import * as THREE from 'three'
import { clamp01 } from '@vinaya/ui'
import { FABRIC } from '../hero-spec/sky'

export function buildField(THREE_ = THREE, opts = {}) {
  const R = opts.radius ?? 9 // world radius of the sheet
  const N = opts.divisions ?? 56 // lines per axis
  // the ink colour is passed in from a design-system token — never defaulted to a literal
  if (opts.ink === undefined) throw new Error('buildField: opts.ink is required (from --primary)')
  if (opts.surface === undefined) throw new Error('buildField: opts.surface is required (from --background)')
  const inkHex = opts.ink
  const surfaceHex = opts.surface
  if (opts.flashHex == null) throw new Error('buildField: opts.flashHex is required (from --card)')
  const dishDepth = opts.dishDepth ?? 0.7
  const dishR = opts.dishR ?? 2.4
  const contactY = -dishDepth // its lowest point — the sheet meets it here

  const step = (R * 2) / N
  const base = [] // flat (x, z) per vertex
  for (let r = 0; r <= N; r++) {
    for (let c = 0; c <= N; c++) base.push(-R + c * step, -R + r * step)
  }
  /* A UNIFORM grid: constant spacing everywhere, extended far enough that the camera-depth
     fade hides its edge. Any stretch (radial or per-axis) makes spacing jump, which is what
     made the far field look broken. Only the vertices near the centre are ever moved, so a
     very large plane stays cheap. */
  const vertexCount = (N + 1) * (N + 1)
  const positions = new Float32Array(vertexCount * 3)
  const alphas = new Float32Array(vertexCount)
  const surfAlphas = new Float32Array(vertexCount)
  /* crest energy per vertex, 0..1 — the shock wave's fronts light the fabric's own lines as
     they pass (added foreground alpha, no new colour), the same idiom as the cursor light on
     the portal's 2D fabric. A lifted ridge is invisible from the plan view; this is what
     makes the wave readable there. */
  const crests = new Float32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) {
    positions[i * 3] = base[i * 2]
    positions[i * 3 + 2] = base[i * 2 + 1]
  }
  const activeR = opts.activeRadius ?? 13
  const active = []
  for (let i = 0; i < vertexCount; i++) {
    if (Math.hypot(base[i * 2], base[i * 2 + 1]) <= activeR) active.push(i)
  }
  /* the well shape, the radial direction and the shimmer phases never change — computed
     once here instead of ~400k transcendental calls per frame in update() */
  const AC = active.length
  const acIdx = new Int32Array(active)
  /* the moving vertices lie in one run of the buffer, the first active one to the last */
  const activeLo = AC > 0 ? acIdx[0] : 0
  const activeSpan = AC > 0 ? acIdx[AC - 1] - activeLo + 1 : 0
  const acX = new Float32Array(AC)
  const acZ = new Float32Array(AC)
  const acD = new Float32Array(AC)
  const acNx = new Float32Array(AC)
  const acNz = new Float32Array(AC)
  const acWell = new Float32Array(AC)
  const acP1 = new Float32Array(AC)
  const acP2 = new Float32Array(AC)
  const acRipple = new Float32Array(AC)
  for (let n = 0; n < AC; n++) {
    const i = acIdx[n]
    const x = base[i * 2]
    const z = base[i * 2 + 1]
    const d = Math.hypot(x, z)
    acX[n] = x
    acZ[n] = z
    acD[n] = d
    acNx[n] = d > 0.0001 ? x / d : 0
    acNz[n] = d > 0.0001 ? z / d : 0
    const t = d / dishR
    acWell[n] = Math.exp(-t * t * FABRIC.dent.falls)
    acP1[n] = x * 0.55 + z * 0.35
    acP2[n] = x * 0.4 + z * 0.6
    acRipple[n] = d * 2.6
  }

  const index = []
  const fineIndex = []
  const at = (r, c) => r * (N + 1) + c
  /* two densities from ONE vertex grid, like the portal's fabric: every second line is the
     coarse mesh, the rest is the fine mesh. Both are drawn by ONE material at ONE opacity:
     a fainter fine mesh made two kinds of lines and two kinds of squares. */
  for (let r = 0; r <= N; r++) {
    for (let c = 0; c < N; c++) (r % 2 === 0 ? index : fineIndex).push(at(r, c), at(r, c + 1))
  }
  for (let c = 0; c <= N; c++) {
    for (let r = 0; r < N; r++) (c % 2 === 0 ? index : fineIndex).push(at(r, c), at(r + 1, c))
  }

  const geo = new THREE_.BufferGeometry()
  const posAttr = new THREE_.BufferAttribute(positions, 3)
  geo.setAttribute('position', posAttr)
  geo.setAttribute('aAlpha', new THREE_.BufferAttribute(alphas, 1))
  geo.setAttribute('aCrest', new THREE_.BufferAttribute(crests, 1))
  geo.setIndex([...index, ...fineIndex])

  /* hairlines that fade with distance — the horizon dissolves instead of ending.
     SINGLE LAYER: LineSegments blends every segment on its own, so each pixel two segments
     share (every vertex along a line, every row×column crossing) took the ink twice and
     read as a bright dot that crawled with the shimmer. The stencil test lets the fabric
     ink each pixel at most once per frame; the renderer (created with `stencil: true` in
     hero-scene.js) clears the stencil every frame. */
  const mat = new THREE_.ShaderMaterial({
    name: 'fabric',
    transparent: true,
    depthWrite: false,
    stencilWrite: true,
    stencilRef: 1,
    stencilFunc: THREE_.NotEqualStencilFunc,
    stencilFail: THREE_.KeepStencilOp,
    stencilZFail: THREE_.KeepStencilOp,
    stencilZPass: THREE_.ReplaceStencilOp,
    uniforms: {
      uColor: { value: new THREE_.Color().setHex(inkHex, THREE_.LinearSRGBColorSpace) },
      uOpacity: { value: opts.opacity ?? 0.3 },
      uCursor: { value: new THREE_.Vector3(0, 0, 1e6) },
      uLitR: { value: opts.litRadius ?? 1.7 },
      uLitAmt: { value: opts.litAmount ?? 0.5 },
      uFade: { value: new THREE_.Vector2(opts.fadeStart ?? 7.5, opts.fadeEnd ?? 15) },
      /* how far from the sheet's middle the fabric has been built (world units): the shock wave builds it as it runs
         out, the lines fading in just behind its front. Far beyond the sheet means all of it, from the start. */
      uReveal: { value: 1e6 },
      uTime: { value: 0 },
      uFlicker: { value: 0 },
      uTime2: { value: 0 },
      uCrest: { value: opts.crestAmount ?? 0.35 },
      /* the portal test's soft horizon: lines fade as the sheet is seen edge-on (0 leaves them as they are) */
      uGraze: { value: opts.horizonFade ?? 0 }
    },
    defines: { LINE_DEPTH_PULL: '0.002', REVEAL_SOFT: '2.5' },
    vertexShader: `
      attribute float aAlpha;
      attribute float aCrest;
      varying float vCrest;
      varying float vA;
      varying float vLit;
      varying float vDepth;
      varying vec2 vXZ;
      varying float vHash;
      varying float vEdgeOn;
      uniform vec3 uCursor; uniform float uLitR;
      void main() {
        vA = aAlpha;
        vCrest = aCrest;
        vXZ = position.xz;
        vHash = fract(sin(dot(position.xz, vec2(12.9898, 78.233))) * 43758.5453);
        float d = length(position.xz - uCursor.xz);
        vLit = 1.0 - smoothstep(0.0, uLitR, d);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDepth = -mv.z;                 // distance from the EYE, not from the origin
        vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
        vEdgeOn = abs(normalize(cameraPosition - wp).y);
        gl_Position = projectionMatrix * mv;
        /* The lines lie exactly ON the opaque sheet (same vertices), so line and sheet have
           the same depth, and which one wins is down to each GPU's rounding: a line
           rasterises its depth differently from a triangle, and MSAA samples the triangle
           off the line's centre. polygonOffset(1, 1) on the sheet is one depth step, less
           than that mismatch on real GPUs, so the sheet hid the lines in blotchy patches
           that crept with the shimmer. Pull the lines' DEPTH (not their screen position)
           toward the eye by a fixed fraction of their distance, far beyond any rounding at
           every depth (precision falls off with distance, so a relative bias keeps the same
           margin), yet a hair — ~0.03 world units at the hero's framing — against the
           harness sitting on the sheet. */
        vec4 pulled = projectionMatrix * vec4(mv.xy, mv.z * (1.0 - LINE_DEPTH_PULL), 1.0);
        gl_Position.z = pulled.z / pulled.w * gl_Position.w;
      }`,
    fragmentShader: `
      uniform vec3 uColor; uniform float uOpacity; uniform float uLitAmt; uniform vec2 uFade; uniform float uReveal;
      uniform float uTime; uniform float uFlicker; uniform float uCrest; uniform float uGraze;
      varying float vEdgeOn;
      varying float vCrest;
      varying float vA;
      varying float vLit;
      varying float vDepth;
      varying vec2 vXZ;
      varying float vHash;
      void main() {
        /* The lines fade with DEPTH. A radial fade vanishes along a circle around the
           world's centre, which at a grazing angle projects as an arc — that arc was the
           "curved horizon". A constant-depth boundary is a straight line across the
           frame, which is what a real ground plane looks like. */
        float far = 1.0 - smoothstep(uFade.x, uFade.y, vDepth);
        /* the fabric is what the wave leaves: nothing ahead of its front, the lines coming in at its crest and settling
           behind it */
        float built = 1.0 - smoothstep(uReveal - REVEAL_SOFT, uReveal, length(vXZ));
        /* where the sheet is seen nearly edge-on its lines crowd into a bright band at the horizon: there they
           thin away instead, so the horizon is a soft fade */
        far *= mix(1.0, smoothstep(${FABRIC.edgeOn.join(', ')}, vEdgeOn), uGraze);
        /* (1) vacuum flicker: each node brightens briefly on its own random phase */
        float flick = pow(max(0.0, sin(6.2831853 * (uTime * 0.22 + vHash))), 46.0) * uFlicker;
        /* the shock wave: its crest lights the lines it passes, and only those */
        float a = (vA * uOpacity + vLit * vLit * uLitAmt * step(0.02, vA)
                   + flick * 0.55 * step(0.02, vA)
                   + vCrest * vCrest * uCrest * step(0.02, vA)
                 ) * far * built;
        if (a <= 0.002) discard;
        gl_FragColor = vec4(uColor, a);
      }`
  })

  const mesh = new THREE_.LineSegments(geo, mat)
  mesh.name = 'fabric'
  mesh.frustumCulled = false
  mesh.renderOrder = 1

  /* An OPAQUE surface sharing the same vertices: the sheet is a real skin, so anything
     below it is hidden instead of showing through and sorting badly. Rendered first and
     pushed back a hair with polygonOffset so the hairlines sit cleanly on top. */
  const surfGeo = new THREE_.BufferGeometry()
  surfGeo.setAttribute('position', posAttr)
  const tri = []
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      tri.push(at(r, c), at(r + 1, c), at(r + 1, c + 1))
      tri.push(at(r, c), at(r + 1, c + 1), at(r, c + 1))
    }
  }
  surfGeo.setIndex(tri)
  surfGeo.setAttribute('aSurf', new THREE_.BufferAttribute(surfAlphas, 1))
  /* The surface fades out at its rim, so the sheet dissolves into the page instead of
     ending on a visible disc edge — that hard border was what showed when zoomed out. */
  const surfMat = new THREE_.ShaderMaterial({
    name: 'fabric-surface',
    transparent: true,
    depthWrite: true,
    side: THREE_.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    uniforms: {
      uColor: { value: new THREE_.Color().setHex(surfaceHex, THREE_.LinearSRGBColorSpace) }
    },
    vertexShader: `
      attribute float aSurf;
      varying float vS;
      varying vec2 vXZ;
      void main() {
        vS = aSurf;
        vXZ = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      varying float vS;
      varying vec2 vXZ;
      void main() {
        if (vS <= 0.004) discard;
        gl_FragColor = vec4(uColor, vS);
      }`
  })
  const surface = new THREE_.Mesh(surfGeo, surfMat)
  surface.name = 'fabric-surface'
  surface.frustumCulled = false
  surface.renderOrder = 0
  mesh.add(surface)

  const pulses = []
  const FRONTS = [
    { speed: 2.2, sigma: 0.62, amp: 0.34 },
    { speed: 1.35, sigma: 0.8, amp: 0.2 },
    { speed: 0.7, sigma: 1.0, amp: 0.13 }
  ]

  /* The latch's shock wave, and — with opts — smaller ripples that read as events rather
     than announcements: `amp` scales height and in-plane swing (and the crest light), `decay`
     is how long the front lives, which is what sets how far it travels. Defaults are the
     latch wave exactly. `at` ({ x, z } on the sheet) starts the fronts there instead of at the sheet's middle. */
  function pulse(opts = {}) {
    pulses.push({ t: 0, life: 1, amp: opts.amp ?? 1, decay: opts.decay ?? 5.2, at: opts.at ?? null })
  }

  /* The fabric built by the wave: `hide()` takes it away until the wave comes, `build()` lets it settle in right behind
     the wave's front as the front runs out (its speed, the first front's), so the fabric is what the wave leaves. */
  let building = -1
  function hide() {
    building = -1
    mat.uniforms.uReveal.value = -10
  }
  function build() {
    building = 0
  }

  function update(dt, state = {}) {
    if (building >= 0) {
      building += dt
      mat.uniforms.uReveal.value = FRONTS[0].speed * building + 0.8
      if (mat.uniforms.uReveal.value > R * 2) building = -1
    }
    /* The well is the MASS's dent, not the pulse's: its depth tracks how much of main has
       arrived, so the fabric is already curved the moment the core exists. */
    const mass = clamp01(state.mass ?? 1)
    const time = state.time ?? 0
    /* How much of the shock wave's HEIGHT to render. From the plan view a lifted ridge
       reads as a ring; from the tipped view the same ridge is seen edge-on, and every
       hairline crossing its crest lands on one screen curve — their alphas stack into a
       bright arc per front. The caller fades this with the camera tip; the in-plane
       radial push below is what carries the wave once the camera is low. */
    const lift = clamp01(state.lift ?? 1)
    /* The harness is always on top of the fabric. Under its footprint (radius r) the sheet
       may never rise above the ring's underside (y) — the shock wave's crest otherwise passes
       through the spark arcs, which swing below the ring's mid-plane. The caller supplies
       both from the harness's real dimensions and seat. */
    const under = state.underHarness
    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i]
      p.t += dt
      p.life = Math.max(0, 1 - p.t / p.decay)
      if (p.life <= 0.01) pulses.splice(i, 1)
    }
    const pos = geo.attributes.position.array
    const floor = -dishDepth * mass
    /* spawn the random events */
    for (const arr of [commits, dents, waveFronts]) {
      for (let i = arr.length - 1; i >= 0; i--) {
        const e = arr[i]
        e.t += dt
        if (e.t > e.life) {
          arr.splice(i, 1)
          continue
        }
        e.env = Math.sin(Math.min(1, e.t / e.life) * Math.PI) // same for every vertex
      }
    }
    mat.uniforms.uTime.value = time

    const ph1 = -time * 0.6
    const ph2 = -time * 0.5
    for (let n = 0; n < AC; n++) {
      const i = acIdx[n]
      const x = acX[n]
      const z = acZ[n]
      const d = acD[n]
      let y = floor * acWell[n]
      // shimmer, in-plane so it reads from any angle
      let radial = Math.sin(acP1[n] + ph1) * 0.02
      y += Math.sin(acP2[n] + ph2) * 0.01
      /* the travelling fronts move the sheet BOTH ways: outward in-plane (which a top-down
         camera can see) and in height (which reads once the camera has tipped) */
      let crest = 0
      for (const p of pulses) {
        const pd = p.at ? Math.hypot(x - p.at.x, z - p.at.z) : d
        const osc0 = Math.sin((p.at ? pd * 2.6 : acRipple[n]) - p.t * 7) * p.life * p.amp
        for (const fr of FRONTS) {
          const dd = pd - p.t * fr.speed
          const env = Math.exp(-(dd * dd) / (fr.sigma * fr.sigma))
          const osc = osc0 * env
          y += osc * fr.amp * lift
          /* the in-plane push runs out from the sheet's middle, so a front started elsewhere only lifts */
          if (!p.at) radial += osc * fr.amp * 1.35
          crest += env * p.life * p.amp * (fr.amp / FRONTS[0].amp)
        }
      }
      crests[i] = Math.min(1, crest)
      for (const dn of dents) {
        const ddx = x - dn.x
        const ddz = z - dn.z
        const q = ddx * ddx + ddz * ddz
        y -= Math.exp(-q / 0.5) * dn.depth * dn.env
      }
      for (const w of waveFronts) {
        y += Math.sin((x * w.dx + z * w.dz) * 0.42 - w.t * 1.05) * 0.075 * w.env
      }
      if (under && d <= under.r && y > under.y) y = under.y
      pos[i * 3] = x + acNx[n] * radial
      pos[i * 3 + 1] = y
      pos[i * 3 + 2] = z + acNz[n] * radial
    }
    /* only the band of rows that moves goes up to the graphics card: the rest of the sheet never changes after its
       first upload, and sending all of it again every frame is most of a frame's cost on a fine sheet */
    const posAttr = geo.attributes.position
    posAttr.clearUpdateRanges()
    posAttr.addUpdateRange(activeLo * 3, activeSpan * 3)
    posAttr.needsUpdate = true
    const crestAttr = geo.attributes.aCrest
    crestAttr.clearUpdateRanges()
    crestAttr.addUpdateRange(activeLo, activeSpan)
    crestAttr.needsUpdate = true
  }

  /* the pointer, in world space on the sheet */
  /* (2) commits, (3) distant wavefronts, (4) micro-dents — all random, all physics */
  const fx = { flicker: 0, commits: false, waves: false, dents: false }
  const commits = []
  const dents = []
  const waveFronts = []
  function setEffects(o) {
    Object.assign(fx, o)
    mat.uniforms.uFlicker.value = fx.flicker ? 1 : 0
  }

  function setCursor(v) {
    if (v) mat.uniforms.uCursor.value.copy(v)
    else mat.uniforms.uCursor.value.set(0, 0, 1e6)
  }

  /* the depth window has to follow the camera: a fixed one is right for a tipped view and
     leaves the plan view almost empty */
  function setFade(start, end) {
    mat.uniforms.uFade.value.set(start, end)
  }

  /* the alpha mask is static: the outward fade is handled by depth in the shader, so
     this is only the small hole at the centre where main sits; `hole: false` keeps the
     sheet whole for a scene with nothing standing at its centre */
  const hole = opts.hole ?? true
  for (let i = 0; i < vertexCount; i++) {
    const d = Math.hypot(base[i * 2], base[i * 2 + 1])
    alphas[i] = hole ? clamp01((d - 0.35) / 0.5) : 1
    surfAlphas[i] = 1
  }
  geo.attributes.aAlpha.needsUpdate = true
  surfGeo.attributes.aSurf.needsUpdate = true

  /* The sheet's live displacement under a plan point (x, z), as of the last update():
     the in-plane push and the height, bilinear over the grid. Written into `out` as
     [dx, y, dz] so a caller riding the sheet allocates nothing per frame. Off the sheet: 0. */
  function sample(x, z, out) {
    const pos = geo.attributes.position.array
    const cx = (x + R) / step
    const rz = (z + R) / step
    const c0 = Math.floor(cx)
    const r0 = Math.floor(rz)
    out[0] = 0
    out[1] = 0
    out[2] = 0
    if (c0 < 0 || r0 < 0 || c0 >= N || r0 >= N) return out
    const fx = cx - c0
    const fz = rz - r0
    for (let q = 0; q < 4; q++) {
      const c = c0 + (q & 1)
      const r = r0 + (q >> 1)
      const w = (q & 1 ? fx : 1 - fx) * (q >> 1 ? fz : 1 - fz)
      const j = (r * (N + 1) + c) * 3
      out[0] += (pos[j] - (-R + c * step)) * w
      out[1] += pos[j + 1] * w
      out[2] += (pos[j + 2] - (-R + r * step)) * w
    }
    return out
  }

  update(0, { mass: 1, time: 0 })
  /* theme switch: repaint the two colour uniforms in place — never rebuild (see hero-scene.js) */
  /* the hairlines' strength alone, every frame if need be (retheme also repaints the colours) */
  function setOpacity(opacity) {
    mat.uniforms.uOpacity.value = opacity
  }
  function retheme({ ink, surface, opacity }) {
    mat.uniforms.uColor.value.setHex(ink, THREE_.LinearSRGBColorSpace)
    surfMat.uniforms.uColor.value.setHex(surface, THREE_.LinearSRGBColorSpace)
    if (opacity != null) mat.uniforms.uOpacity.value = opacity
  }
  return {
    mesh,
    surface,
    setOpacity,
    update,
    pulse,
    hide,
    build,
    sample,
    setCursor,
    setFade,
    setEffects,
    retheme,
    material: mat,
    surfaceMaterial: surfMat,
    contactY
  }
}
