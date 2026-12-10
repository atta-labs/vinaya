/* The three doors into the product, on the landing below the hero (ProductPortals.tsx): Vinaya Harness, the Log and
   Vinaya Brain, each a portal built the way the hero's ring is (intelligence.js), in the same space.

   The scroll drives it. Energy comes down from above the frame — the visitor is scrolling down — and parts into three
   strands, one to each portal's top corner; each portal forms out of its strand from that corner round both ways, one
   after another: left, right, then the middle; then each opens into its tunnel. A door asked for (fly) takes the camera through that
   portal and down its tunnel, and the host then goes to the page behind it.

   Colours are theme variables only, read through tokenHex: the canvas in --background, the stars in --foreground; the
   portals keep intelligence.js's own (--foreground and --ring). Everything repaints when <html>'s data-theme flips. */
import * as THREE from 'three'
import { clamp01, easeInOutCubic, lerp, smoothstep, tokenHex } from '@vinaya/ui'
import { buildHarness } from './harness-model'
import { buildIntelligence } from './intelligence'

const isDark = () => document.documentElement.dataset.theme === 'dark'

/* the portals: how many, their radius (world units), the gap between their centres in radii */
export const PORTALS = 3
const R = 1
const GAP = 2.5
/* the side portals stand a little further back than the middle one, in radii */
const SIDE_BACK = 2
/* where the one thread of energy splits into three, one to each portal: over the middle one, in radii. The thread
   comes down to it from the frame's top edge, the section's own top edge. */
const SOURCE_UP = 1.9
/* the camera looks this far above the portals, in radii, so they stand low in the frame and the thread has room */
const AIM_UP = 0.5
/* a portal opens the moment its outline has closed (FORMED is the share of forming that counts as closed), and its
   inside then builds on its own clock, whatever the scroll, from the front to the back, in OPEN_S seconds: first the
   liquid sheet across its mouth, blurred light (SHEET), then the tunnel running back from the mouth into its depth
   (DEPTH), and last the land at its end (LAND), each a share of that time. Scrolling back unbuilds it the same way, back
   to front. ProductPortals.tsx shuts the glass door and shows the words once it has built. */
const FORMED = 0.98
const OPEN_S = 1.2
const SHEET = [0, 0.3]
const TUNNEL_IN = [0.12, 0.3]
const DEPTH = [0.18, 0.8]
const LAND = [0.62, 1]
/* the point of no return: once the furthest-formed portal is COMMIT of the way formed by the scroll, all three finish
   forming on their own clock (FORM_S seconds from nothing to whole, each FORM_STAGGER seconds after the one before,
   in ORDER), however the scroll then stops, so no portal is ever left half made beside a whole one. Scrolling back
   until every portal's own scroll forming is under RELEASE lets them go again, undoing on the same clock. */
const COMMIT = 0.45
const RELEASE = 0.15
const FORM_S = 0.9
const FORM_STAGGER = 0.15
/* the beats from the moment the section's top edge comes up on screen, in screens of scroll since (`entered()`): the
   energy grows down as the section scrolls in, then each portal forms out of its strand; each portal ENTER_STAGGER
   after the one before */
const ENTER_THREAD = [0, 0.4]
const THREAD_HEAD = 0.3
const THREAD_STAGGER = 0.18
/* subtle: the energy's strands narrower than the hero's and fainter (a share of the theme's own strength) */
const STRAND_WIDTH = 0.28
const STRAND_VEIL = 0.6
const ENTER_GROW = [0.35, 0.75]
const ENTER_FORM = [0.6, 1.15]
const ENTER_STAGGER = 0.06
/* the order they come in: the left one, then the right, then the one in the middle */
const ORDER = [0, 2, 1]
/* their tunnels flow slower than the hero's */
const TUNNEL_PACE = 0.55
/* subtle: the ring's points fainter than the hero's; the tunnel's far fainter, and only a share of them drawn; the door
   (the liquid across each mouth) a little denser than its own */
const VEIL = 0.45
const TUNNEL_VEIL = 0.18
const TUNNEL_SHARE = 0.4
const DOOR = 0.45
/* depth: each tunnel is a channel running back (deep), a share of its points gathered into rings across it (RIBS), and
   at its end a land (vista), so the door's film and what lies beyond it read as two things */
const RIBS = 0.45
/* what each land shows (intelligence.js's show), in ProductPortals.tsx's door order: the harness's loop, the Log's
   lines, the Brain's folds lit by firing */
const SHOWS = [2, 1, 3]
/* the harness behind its door: how small (world units per metre of the model), how far up its land, its tilt toward
   the camera, radians, and how fast it turns, radians a second (very slow: a lap in about two minutes) */
const HARNESS_SCALE = 0.17
const HARNESS_UP = 0.05
const HARNESS_TILT = Math.PI / 2
const HARNESS_ORBIT = 0.05
/* how far the camera stands from the portals, in radii: the hero's own (RING_FAR in hero-scene.js), so each portal and
   its tunnel look exactly as the hero's did; the view widens instead to fit all three */
const CAMERA_FAR = 8
const FOV = 36
/* the door: how long the flight through a portal takes, seconds, and how deep down its tunnel it ends, in radii */
const FLY_S = 1.2
const FLY_DEEP = 6.5

const STAR_COUNT = 1400
const STAR_VS = `
  attribute float aSeed; attribute float aSize;
  uniform float uTime; uniform float uDpr;
  varying float vA;
  void main() {
    vec3 p = position;
    p.x += sin(uTime * 0.05 + aSeed * 40.0) * 0.15;
    p.y += cos(uTime * 0.04 + aSeed * 30.0) * 0.15;
    vA = 0.35 + 0.45 * (0.5 + 0.5 * sin(uTime * (0.4 + aSeed) + aSeed * 60.0));
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = uDpr * aSize;
    gl_Position = projectionMatrix * mv;
  }`
const STAR_FS = `
  uniform vec3 uInk; uniform float uAlpha;
  varying float vA;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    gl_FragColor = vec4(uInk, vA * uAlpha * (1.0 - smoothstep(0.15, 0.5, d)));
  }`

function buildStars() {
  let s = 20261124
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
  const pos = new Float32Array(STAR_COUNT * 3)
  const seed = new Float32Array(STAR_COUNT)
  const size = new Float32Array(STAR_COUNT)
  for (let i = 0; i < STAR_COUNT; i++) {
    const z = -2 - rnd() * 40
    const spread = 6 + -z * 0.9
    pos[i * 3] = (rnd() - 0.5) * spread * 2.4
    pos[i * 3 + 1] = (rnd() - 0.5) * spread * 2.4
    pos[i * 3 + 2] = z
    seed[i] = rnd()
    size[i] = rnd() < 0.04 ? 3 + rnd() * 2 : 1 + rnd() * 1.4
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uDpr: { value: 1 }, uInk: { value: new THREE.Color() }, uAlpha: { value: 1 } },
    vertexShader: STAR_VS,
    fragmentShader: STAR_FS,
    transparent: true,
    depthWrite: false
  })
  const points = new THREE.Points(g, mat)
  points.frustumCulled = false
  return {
    points,
    retheme() {
      mat.uniforms.uInk.value.setHex(tokenHex('--foreground'), THREE.SRGBColorSpace)
      mat.blending = isDark() ? THREE.AdditiveBlending : THREE.NormalBlending
      mat.uniforms.uAlpha.value = isDark() ? 0.8 : 0.45
      mat.needsUpdate = true
    },
    update(t, dpr) {
      mat.uniforms.uTime.value = t
      mat.uniforms.uDpr.value = dpr
    },
    dispose() {
      g.dispose()
      mat.dispose()
    }
  }
}

/* canvas: the canvas to draw on; entered(): how far the page has
   scrolled since the section's top edge came up on screen, in screens (0 before), which grows the energy and forms them; onFrame(state): each frame, with
   each portal's centre and radius on screen (CSS pixels) and how formed it is; reduced: no motion of its own */
/* sky: a sky is pinned behind the page already (SkyPage.tsx), so the canvas is see-through and draws no stars of its
   own */
export function startProductPortals(canvas, { entered = () => 0, onFrame, reduced, sky = false }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: sky })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 200)
  const bg = new THREE.Color()

  const stars = buildStars()
  scene.add(stars.points)
  stars.points.visible = !sky
  /* each its own ring (variant): other clumps, other arms, its own time and turn, so no two move alike */
  const portals = Array.from({ length: PORTALS }, (_, i) =>
    buildIntelligence(THREE, {
      fromTop: true,
      variant: i + 1,
      tunnelPace: TUNNEL_PACE,
      membrane: true,
      deep: true,
      ribs: RIBS,
      vista: true,
      /* each land shows what its door leads to */
      show: SHOWS[i],
      water: true,
      sparkle: 0,
      accent: 0.3,
      veil: VEIL,
      tunnelVeil: TUNNEL_VEIL,
      tunnelShare: TUNNEL_SHARE,
      doorAlpha: DOOR,
      outline: true
    })
  )
  for (const p of portals) scene.add(p.ring, p.energy)

  /* behind the harness's door, the harness itself (harness-model.js), small and far off over its land, tilted to show
     its top and turning very slowly, as if in orbit */
  const harnessAt = SHOWS.indexOf(2)
  const harnessHolder = new THREE.Group()
  const harnessSpin = new THREE.Group()
  harnessHolder.add(harnessSpin)
  harnessHolder.rotation.x = HARNESS_TILT
  harnessHolder.visible = false
  let harnessGone = false
  if (harnessAt >= 0) {
    const landAt = portals[harnessAt].land.position
    harnessHolder.position.set(0, HARNESS_UP, landAt.z + 0.05)
    harnessHolder.scale.setScalar(HARNESS_SCALE)
    portals[harnessAt].ring.add(harnessHolder)
    buildHarness(THREE, { ring: false }).then((harness) => {
      if (harnessGone) return
      harnessSpin.add(harness.group)
    })
  }

  const centres = portals.map((_, i) => {
    const off = i - (PORTALS - 1) / 2
    return new THREE.Vector3(off * GAP * R, 0, -Math.abs(off) * SIDE_BACK * R)
  })
  const source = new THREE.Vector3(0, SOURCE_UP * R, 0)
  /* the one thread from the frame's top edge down to the source: a strand like a portal's, with a material of its own
     so it grows on its own beat; the rest of its look (time, size, colour) follows the middle portal's strand */
  const thread = portals[1].energy.clone()
  const threadPts = thread.children[0]
  const strandMat = portals[1].energy.children[0].material
  threadPts.material = strandMat.clone()
  /* the thread begins at the frame's top edge, which is the section's own edge and stands mid-screen while the section
     scrolls in: each of its strands fades in from nothing over THREAD_HEAD of its length, one after another,
     THREAD_STAGGER further down each time, so a single faint strand comes out of the dark first and the other two join
     it, rather than all three starting on a cut */
  threadPts.material.uniforms.uHead.value = THREAD_HEAD
  threadPts.material.uniforms.uHeadStagger.value = THREAD_STAGGER
  scene.add(thread)
  const threadTop = new THREE.Vector3()
  const threadDir = new THREE.Vector3()
  for (const [i, p] of portals.entries()) {
    p.ring.position.copy(centres[i])
    p.ring.scale.setScalar(R)
    /* the strand from the source to this portal's top corner: its own up (local y) turned to point there */
    const top = centres[i].clone().add(new THREE.Vector3(0, R, 0))
    const d = top.clone().sub(source)
    p.energy.position.copy(source)
    p.energy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize())
    p.energy.scale.set(R * STRAND_WIDTH, d.length(), R * STRAND_WIDTH)
  }

  const retheme = () => {
    bg.setHex(tokenHex('--background'), THREE.SRGBColorSpace)
    renderer.setClearColor(bg, sky ? 0 : 1)
    stars.retheme()
    for (const p of portals) p.retheme()
    for (const p of portals) p.energy.children[0].material.uniforms.uAlpha.value *= STRAND_VEIL
  }
  retheme()
  const themeWatch = new MutationObserver(retheme)
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })

  let w = 1
  let h = 1
  let dpr = 1
  const dist = CAMERA_FAR * R
  const resize = () => {
    w = canvas.clientWidth || 1
    h = canvas.clientHeight || 1
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    renderer.setPixelRatio(dpr)
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    /* the hero's lens, widened just enough that all three portals fit across */
    const halfW = ((PORTALS - 1) / 2) * GAP * R + R * 1.6
    const fit = (2 * Math.atan(halfW / (dist * camera.aspect)) * 180) / Math.PI
    camera.fov = Math.min(80, Math.max(FOV, fit))
    camera.updateProjectionMatrix()
    for (const p of portals) p.setPixelRatio(dpr)
  }
  resize()
  const sizeWatch = new ResizeObserver(resize)
  sizeWatch.observe(canvas)

  let eSmooth = entered()
  let fly = -1
  let flyK = 0
  let flyDone = null
  let last = performance.now()
  let t = 0
  let running = false
  let raf = 0
  const look = new THREE.Vector3()
  const at = new THREE.Vector3()
  const onScreen = new THREE.Vector3()
  const edge = new THREE.Vector3()
  const labels = portals.map(() => ({ x: 0, y: 0, r: 0, formed: 0, opened: 0 }))
  /* how far each portal's inside has built, 0 to 1, on its own clock */
  const built = portals.map(() => 0)
  /* the forming each portal has reached on its own clock, once committed; and whether it is committed, and since when */
  const forming = portals.map(() => 0)
  let committed = false
  let committedFor = 0

  const frame = (now) => {
    raf = running ? requestAnimationFrame(frame) : 0
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    t += reduced ? 0 : dt
    const enter = entered()
    /* the energy follows the scroll both ways: scrolling down grows it and forms the portals, scrolling back up runs
       the same beats in reverse, the portals unforming and the energy drawing back up the way it came */
    eSmooth = reduced ? enter : lerp(eSmooth, enter, 1 - Math.exp(-dt * 8))

    /* the thread runs from just above the frame's top edge (where the camera looks, plus half the view) to the source */
    const aim = AIM_UP * R
    threadTop.set(0, aim + dist * Math.tan((camera.fov * Math.PI) / 360) + 0.05 * R, 0)
    threadDir.copy(source).sub(threadTop)
    thread.position.copy(threadTop)
    thread.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), threadDir.clone().normalize())
    thread.scale.set(R * STRAND_WIDTH, threadDir.length(), R * STRAND_WIDTH)
    const threadGrow = smoothstep(ENTER_THREAD[0], ENTER_THREAD[1], eSmooth)
    const tu = threadPts.material.uniforms
    for (const key of ['uTime', 'uPx', 'uDpr', 'uAlpha']) tu[key].value = strandMat.uniforms[key].value
    tu.uFire.value.copy(strandMat.uniforms.uFire.value)
    tu.uGrow.value = threadGrow
    thread.visible = threadGrow > 0

    const scrolled = portals.map((_, i) =>
      smoothstep(ENTER_FORM[0], ENTER_FORM[1], eSmooth - ORDER.indexOf(i) * ENTER_STAGGER)
    )
    if (!committed && Math.max(...scrolled) >= COMMIT) committed = true
    else if (committed && Math.max(...scrolled) < RELEASE) committed = false
    committedFor = committed ? committedFor + dt : 0
    for (const [i, p] of portals.entries()) {
      const beat = eSmooth - ORDER.indexOf(i) * ENTER_STAGGER
      const scrollForm = scrolled[i] ?? 0
      const started = committedFor >= ORDER.indexOf(i) * FORM_STAGGER
      forming[i] = reduced
        ? committed
          ? 1
          : 0
        : clamp01(
            Math.max(forming[i] ?? 0, committed ? 0 : scrollForm) + ((committed && started ? 1 : -1) * dt) / FORM_S
          )
      if (committed) forming[i] = Math.max(forming[i] ?? 0, scrollForm)
      const form = Math.max(scrollForm, forming[i] ?? 0)
      // a portal forming on its own clock has its strand of energy whole
      const grow = Math.max(smoothstep(ENTER_GROW[0], ENTER_GROW[1], beat), form > 0 ? 1 : 0)
      const whole = form >= FORMED || fly === i
      built[i] = reduced || fly === i ? (whole ? 1 : 0) : clamp01((built[i] ?? 0) + ((whole ? 1 : -1) * dt) / OPEN_S)
      const b = built[i] ?? 0
      p.update({
        t,
        grow,
        form,
        open: smoothstep(TUNNEL_IN[0], TUNNEL_IN[1], b),
        sheet: smoothstep(SHEET[0], SHEET[1], b),
        depth: b >= 1 ? 1 : smoothstep(DEPTH[0], DEPTH[1], b),
        land: smoothstep(LAND[0], LAND[1], b),
        px: dist
      })
      p.sway(0.05 * Math.sin(t * 0.2 + i * 1.7))
      if (i === harnessAt) {
        harnessHolder.visible = smoothstep(LAND[0], LAND[1], b) > 0.4
        harnessSpin.rotation.y = t * HARNESS_ORBIT
        harnessHolder.position.x = 0.03 * Math.sin(t * 0.05)
      }
      labels[i].formed = form
      labels[i].opened = b
    }

    /* the camera comes down with the energy, from looking up at where it comes from to level with the portals */
    /* the camera stands level, looking a little above the portals, so they stand low in the frame */
    at.set(0, aim, dist)
    look.set(0, aim, 0)
    /* each portal turns to face the camera, so every tunnel runs straight away from the eye; held still in flight */
    if (fly < 0) for (const p of portals) p.ring.lookAt(at)
    if (fly >= 0) {
      if (!reduced) flyK = clamp01(flyK + dt / FLY_S)
      else flyK = 1
      const k = easeInOutCubic(flyK)
      const c = centres[fly]
      const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(portals[fly].ring.quaternion)
      const before = c.clone().addScaledVector(axis, R * 1.2)
      const deep = c.clone().addScaledVector(axis, -R * FLY_DEEP)
      if (k < 0.55) at.lerp(before, k / 0.55)
      else at.copy(before).lerp(deep, (k - 0.55) / 0.45)
      look.lerp(c.clone().addScaledVector(axis, -R * (FLY_DEEP + 4)), Math.min(1, k * 2))
      if (flyK >= 1 && flyDone) {
        const done = flyDone
        flyDone = null
        done()
      }
    }
    camera.position.copy(at)
    camera.lookAt(look)

    stars.update(t, dpr)
    renderer.render(scene, camera)

    for (const [i, c] of centres.entries()) {
      onScreen.copy(c).project(camera)
      edge
        .copy(c)
        .add(new THREE.Vector3(0, R, 0))
        .project(camera)
      labels[i].x = (onScreen.x * 0.5 + 0.5) * w
      labels[i].y = (-onScreen.y * 0.5 + 0.5) * h
      labels[i].r = Math.abs(edge.y - onScreen.y) * 0.5 * h
    }
    onFrame({ labels, flying: fly >= 0 })
  }

  return {
    /* draw only while the section is on screen */
    setRunning(on) {
      if (on === running) return
      running = on
      if (on) {
        last = performance.now()
        raf = requestAnimationFrame(frame)
      } else if (raf) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    },
    /* fly through portal i, then call done */
    fly(i, done) {
      fly = i
      flyK = 0
      flyDone = done
      if (!running) this.setRunning(true)
    },
    /* back from a flight (the page came back from history) */
    land() {
      fly = -1
      flyK = 0
      flyDone = null
    },
    dispose() {
      this.setRunning(false)
      themeWatch.disconnect()
      sizeWatch.disconnect()
      stars.dispose()
      harnessGone = true
      for (const p of portals) p.dispose()
      threadPts.material.dispose()
      renderer.dispose()
    }
  }
}
