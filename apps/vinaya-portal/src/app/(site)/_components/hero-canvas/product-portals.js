/* The three doors into the product, on the landing below the hero (ProductPortals.tsx): Vinaya Harness, Vinaya
   Factory and Vinaya Brain, each a portal built the way the hero's ring is (intelligence.js), in the same space.

   Each portal is drawn into its slot in ProductPortals.tsx. A door asked for (fly) takes the camera through that
   portal into its tunnel, and the host goes to the page behind it.

   Colours are theme variables only, read through tokenHex: the canvas in --background, the stars in --foreground; the
   portals keep intelligence.js's own (--foreground and --ring). Everything repaints when <html>'s data-theme flips. */
import * as THREE from 'three'
import { clamp01, easeInOutCubic, tokenHex } from '@vinaya/ui'
import { buildFactory } from './factory-model'
import { buildHarness } from './harness-model'
import { buildIntelligence } from './intelligence'

const isDark = () => document.documentElement.dataset.theme === 'dark'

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
/* what each land shows (intelligence.js's show), in ProductPortals.tsx's door order: the harness, the factory, the
   Brain's folds lit by firing */
const SHOWS = [2, 1, 3]
/* the harness behind its door: how small (world units per metre of the model), how far up its land, its tilt toward
   the camera, radians, and how fast it turns, radians a second (very slow: a lap in about two minutes) */
const HARNESS_SCALE = 0.17
const HARNESS_UP = 0.05
const HARNESS_TILT = Math.PI / 2
const HARNESS_ORBIT = 0.05
/* the factory behind its door: how small (ring units per pixel of the unit), how far down its land, the turn it
   starts from, one of its sides square to the camera, and the hair it leans back, radians, as the camera is a little over its
   face: it is seen in profile, dead level. It floats: how far up and down, in ring units, and how fast, and how fast it
   turns, as if in orbit, radians a second (a lap in about two minutes) */
const FACTORY_SCALE = 0.0014
const FACTORY_UP = -0.2
const FACTORY_TURN = -Math.PI / 6
const FACTORY_LEVEL = -0.02
const FACTORY_FLOAT = 0.022
const FACTORY_BOB = 0.55
const FACTORY_ORBIT = 0.05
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

export function startProductPortals(canvas, { slots, onFlight, reduced, sky = false }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: sky })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 200)
  const slotCamera = camera.clone()
  renderer.autoClear = false
  const bg = new THREE.Color()

  const stars = buildStars()
  scene.add(stars.points)
  stars.points.visible = !sky
  /* each its own ring (variant): other clumps, other arms, its own time and turn, so no two move alike */
  const portals = slots.map((_, i) =>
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
  for (const [i, p] of portals.entries()) {
    p.ring.traverse((object) => object.layers.enable(i + 1))
    scene.add(p.ring)
  }
  stars.points.layers.set(portals.length + 1)
  camera.layers.enable(portals.length + 1)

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
      harness.group.traverse((object) => object.layers.enable(harnessAt + 1))
      harnessSpin.add(harness.group)
    })
  }

  /* behind the Factory's, the hero's own factory (factory-model.js), far off on its land and at work: the current runs
     round it and the energy rises out of its stacks. Drawn over its land and under the tunnel it is seen down */
  const factoryAt = SHOWS.indexOf(1)
  const { ring: factoryRing, land: factoryLand, energy } = portals[factoryAt]
  const factory = buildFactory(canvas, energy.children[0])
  factory.group.position.set(0, FACTORY_UP, factoryLand.position.z + 0.3)
  factory.group.scale.setScalar(FACTORY_SCALE)
  factory.group.rotation.set(FACTORY_LEVEL, FACTORY_TURN, 0)
  factoryRing.add(factory.group)
  scene.add(factory.streams)
  factoryLand.renderOrder = -2
  for (const [order, part] of [
    [-1, factory.group],
    [-0.5, factory.streams]
  ])
    part.traverse((object) => {
      object.renderOrder = order
      object.layers.enable(factoryAt + 1)
    })

  const retheme = () => {
    bg.setHex(tokenHex('--background'), THREE.SRGBColorSpace)
    renderer.setClearColor(bg, sky ? 0 : 1)
    stars.retheme()
    for (const p of portals) p.retheme()
  }
  retheme()
  const themeWatch = new MutationObserver(retheme)
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })

  const viewports = portals.map(() => new THREE.Vector4())
  const canvasSize = new THREE.Vector2()
  let dpr = 1
  const resize = () => {
    const frame = canvas.getBoundingClientRect()
    if (!frame.width || !frame.height) return
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    renderer.setPixelRatio(dpr)
    renderer.setSize(frame.width, frame.height, false)
    canvasSize.set(frame.width, frame.height)
    camera.aspect = frame.width / frame.height
    camera.updateProjectionMatrix()

    // Convert CSS pixels to world units on the plane of the portal mouths.
    const unit = (2 * CAMERA_FAR * Math.tan((FOV * Math.PI) / 360)) / frame.height
    for (const [i, p] of portals.entries()) {
      const slot = slots[i].getBoundingClientRect()
      p.ring.position.set(
        (slot.left + slot.width / 2 - frame.left - frame.width / 2) * unit,
        (frame.top + frame.height / 2 - slot.top - slot.height / 2) * unit,
        0
      )
      p.ring.scale.setScalar(slot.width * 0.47 * unit)
      viewports[i].set(slot.left - frame.left, frame.bottom - slot.bottom, slot.width, slot.height)
      p.setPixelRatio(dpr)
    }
  }
  resize()
  const sizeWatch = new ResizeObserver(resize)
  sizeWatch.observe(canvas)
  for (const slot of slots) sizeWatch.observe(slot)

  let fly = -1
  let flyK = 0
  let flyDone = null
  let last = performance.now()
  let t = 0
  let running = false
  let raf = 0
  const look = new THREE.Vector3()
  const at = new THREE.Vector3()
  const frame = (now) => {
    raf = running ? requestAnimationFrame(frame) : 0
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    t += reduced ? 0 : dt
    for (const [i, p] of portals.entries()) {
      p.update({ t, grow: 0, form: 1, open: 1, sheet: 1, depth: 1, land: 1, px: CAMERA_FAR })
      p.sway(0.05 * Math.sin(t * 0.2 + i * 1.7))
    }
    harnessHolder.visible = true
    harnessSpin.rotation.y = t * HARNESS_ORBIT
    harnessHolder.position.x = 0.03 * Math.sin(t * 0.05)

    at.set(0, 0, CAMERA_FAR)
    look.set(0, 0, 0)
    if (fly >= 0) {
      if (!reduced) flyK = clamp01(flyK + dt / FLY_S)
      else flyK = 1
      const k = easeInOutCubic(flyK)
      const { position: c, scale } = portals[fly].ring
      const before = c.clone().setZ(scale.x * 1.2)
      const deep = c.clone().setZ(-scale.x * FLY_DEEP)
      if (k < 0.55) at.lerp(before, k / 0.55)
      else at.copy(before).lerp(deep, (k - 0.55) / 0.45)
      look.lerp(c.clone().setZ(-scale.x * (FLY_DEEP + 4)), Math.min(1, k * 2))
      if (flyK >= 1 && flyDone) {
        const done = flyDone
        flyDone = null
        done()
      }
    }
    camera.position.copy(at)
    camera.lookAt(look)

    const { position: mouth } = factoryRing
    factory.group.position.y = FACTORY_UP + FACTORY_FLOAT * Math.sin(t * FACTORY_BOB)
    factory.group.rotation.y = FACTORY_TURN + t * FACTORY_ORBIT
    factory.update(t, fly >= 0 ? at : look.set(mouth.x, mouth.y, CAMERA_FAR))

    stars.update(t, dpr)
    renderer.setScissorTest(false)
    renderer.setViewport(0, 0, canvasSize.x, canvasSize.y)
    renderer.clear()
    if (fly >= 0) {
      factory.seenBy(camera, 0, canvasSize.y * dpr)
      renderer.render(scene, camera)
      return
    }

    if (!sky) {
      camera.layers.set(portals.length + 1)
      renderer.render(scene, camera)
      camera.layers.enable(0)
    }

    // Centre the camera on each mouth so the tunnel stays inside the hexagon on tall screens.
    renderer.setScissorTest(true)
    for (const [i, p] of portals.entries()) {
      const viewport = viewports[i]
      if (!viewport.z || !viewport.w) continue
      slotCamera.position.copy(p.ring.position).setZ(CAMERA_FAR)
      slotCamera.layers.set(i + 1)
      slotCamera.setViewOffset(
        canvasSize.x,
        canvasSize.y,
        (canvasSize.x - viewport.z) / 2,
        (canvasSize.y - viewport.w) / 2,
        viewport.z,
        viewport.w
      )
      if (i === factoryAt) factory.seenBy(slotCamera, viewport.y * dpr, viewport.w * dpr)
      renderer.setViewport(viewport)
      renderer.setScissor(viewport)
      renderer.render(scene, slotCamera)
    }
    renderer.setScissorTest(false)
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
      onFlight(true)
      flyK = 0
      flyDone = done
      if (!running) this.setRunning(true)
    },
    /* back from a flight (the page came back from history) */
    land() {
      fly = -1
      onFlight(false)
      flyK = 0
      flyDone = null
    },
    dispose() {
      this.setRunning(false)
      themeWatch.disconnect()
      sizeWatch.disconnect()
      stars.dispose()
      harnessGone = true
      factory.dispose()
      for (const p of portals) p.dispose()
      renderer.dispose()
    }
  }
}
