/* The Brain page's hero backdrop: the landing's universe and its fabric, with nothing standing on them. The fabric is
   the landing's own sheet (field-3d.js buildField), flat, with its random ripples running through it and the pointer's
   light on it; the universe is the energy flowing above it (cosmos.js buildEnergyFlow). The view looks across the
   sheet towards its horizon, square to its grid as on the landing, so the sheet fills the lower part of the screen
   and the flow the upper part. The view holds still, unless a page turns it (`view`): at 0 it faces the other way, its
   back to the Brain; at 1 it is the hero's own view, facing it. It walks round the universe's middle, always facing it.

   Far behind it all a storm plays (brain-storm.js): the landing's brain hangs big and faint in the sky, and every few
   seconds lightning strikes the sheet on one side of the words, which ripples out from where it lands.

   Every colour comes from the theme (readToken, heroColor and heroFabricAlpha in harness-model.js, tokenHex inside
   cosmos.js), read again when <html>'s data-theme or class flips. Under reduced motion it draws one still frame. */
import { tokenHex } from '@vinaya/ui'
import * as THREE from 'three'
import { buildEnergyFlow } from '../../_components/hero-canvas/cosmos'
import { buildField } from '../../_components/hero-canvas/field-3d'
import { heroColor, heroFabricAlpha, readToken } from '../../_components/hero-canvas/harness-model'
import { buildBrainStorm } from './brain-storm'

/* the share of the fabric's ink the landing's and the harness's heroes draw it at (hero-scene.js PORTAL_FABRIC), so
   the three skies are one fabric */
const FABRIC_SHARE = 0.7
/* how fast the fabric goes dark again after a strike lights it, per second */
const FABRIC_FADE = 1.4

const FOV = 36
/* where the view stands: over the sheet, looking down across it to its horizon, the flow above */
const EYE = [0, 4.2, 10]
const AIM = [0, 1.6, 0]
/* how long the sheet stays lit where a bolt lands, in seconds */
const STRIKE_LIGHT = 0.9
/* how bright the Brain stays between strikes when the page turns the view to it: plain to see, so it comes round
   from the side with the sky and the sheet, one scene */
const SEEN_CAP = 0.3
/* and its size and height then: smaller and up in the sky, clear above the screen's title */
const SEEN_SIZE = 0.58
const SEEN_HIGH = 0.78
/* how far round the Brain sits from straight ahead when the turn starts, as a share of half a turn: just out of
   sight to the left, so it is there only once the view turns towards it, and far enough off that it moves slower
   than the sky in front of it */
const BRAIN_DRIFT = 0.42

/** The colours the scene needs, or null while the theme cannot be read yet. */
function readPalette(root) {
  const bg = readToken('--background')
  const card = readToken('--card')
  if (bg == null || card == null) return null
  try {
    return {
      bg,
      card,
      ink: heroColor(root, 'fabricInk'),
      ring: tokenHex('--ring'),
      cloud: tokenHex('--foreground'),
      alpha: heroFabricAlpha()
    }
  } catch {
    return null
  }
}

export function startBrainSky(canvas, { reduced, view, brain, bare = false }) {
  const palette = readPalette(canvas.parentElement ?? canvas)
  if (!palette) return { setRunning() {}, dispose() {} }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, stencil: true })
  renderer.setClearColor(0x000000, 0)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 400)
  camera.position.set(EYE[0], EYE[1], EYE[2])
  camera.lookAt(AIM[0], AIM[1], AIM[2])

  const field = buildField(THREE, {
    ink: palette.ink,
    radius: 34,
    divisions: 272,
    dishDepth: 0,
    dishR: 2.15,
    coreR: 0,
    opacity: palette.alpha * FABRIC_SHARE,
    horizonFade: 1,
    surface: palette.bg,
    flashHex: palette.card,
    activeRadius: 20,
    hole: false
  })
  /* the fabric stays dark: it shows only when a bolt lands on it, flaring up and fading back, as the Brain does */
  /* a bare sky (a phone under the places) shows the energy alone: no fabric, no Brain */
  field.mesh.visible = !bare
  scene.add(field.mesh)
  let fabric = palette.alpha * FABRIC_SHARE
  let struckAt = -1e6
  field.setOpacity(0)
  const flow = buildEnergyFlow(THREE, { pattern: 'synapse' })
  scene.add(flow.points)
  /* the storm: the brain far off in the sky and the bolts that strike the sheet; none under reduced motion */
  const storm =
    reduced || bare
      ? null
      : buildBrainStorm(THREE, {
          ink: palette.cloud,
          ring: palette.ring,
          cap: view ? SEEN_CAP : undefined,
          size: view ? SEEN_SIZE : undefined,
          high: view ? SEEN_HIGH : undefined
        })
  if (storm) scene.add(storm.sky)

  const resize = () => {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (w === 0 || h === 0) return
    /* at most one and a half pixels a point: a full-screen scene drawn at twice the pixels is four times the work a
       frame, for hairlines and soft points that look the same either way */
    const dpr = Math.min(devicePixelRatio || 1, 1.5)
    renderer.setPixelRatio(dpr)
    renderer.setSize(w, h, false)
    flow.setPixelRatio(dpr)
    storm?.setPixelRatio(dpr)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  /* the shaders are built now, at load, not on the first frame the sky shows: built then, they stall the page for a
     moment in the middle of the scroll that brings it in */
  renderer.compile(scene, camera)
  const sized = new ResizeObserver(resize)
  sized.observe(canvas)
  resize()

  const retheme = () => {
    const next = readPalette(canvas.parentElement ?? canvas)
    if (!next) return
    fabric = next.alpha * FABRIC_SHARE
    field.retheme({ ink: next.ink, surface: next.bg })
    flow.retheme()
    storm?.retheme({ ink: next.cloud, ring: next.ring })
  }
  const themed = new MutationObserver(retheme)
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })

  /* the pointer lights the sheet under it, as on the landing */
  const ray = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  const hit = new THREE.Vector3()
  let pointer = false
  const onMove = (event) => {
    const box = canvas.getBoundingClientRect()
    ndc.set(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1)
    pointer = event.clientY >= box.top && event.clientY <= box.bottom
  }
  const onLeave = () => {
    pointer = false
  }
  window.addEventListener('pointermove', onMove, { passive: true })
  document.addEventListener('pointerleave', onLeave)

  /* how far round the view has turned: 0 its back to the Brain, 1 the hero's view; it follows the page's `view()`,
     read every frame, so the scroll alone turns it */
  let turned = view ? view() : 1
  /* the view walks round the one universe, always facing its middle: turned away it stands on the far side, the
     Brain at its back; a half turn brings it round to the hero's own place, the Brain ahead. It turns to its left,
     as the page moves on to the left, so the sky, the Brain and the rack all come in from the left */
  const place = () => {
    const angle = -Math.PI * (1 - turned)
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    camera.position.set(EYE[0] * cos + EYE[2] * sin, EYE[1], -EYE[0] * sin + EYE[2] * cos)
    camera.lookAt(AIM[0] * cos + AIM[2] * sin, AIM[1], -AIM[0] * sin + AIM[2] * cos)
  }
  place()

  let faced = turned > 0.995
  let running = true
  let litUntil = -1
  const struck = new THREE.Vector3()
  let raf = 0
  let last = performance.now()
  const t0 = last
  const frame = (now) => {
    raf = running && !reduced ? requestAnimationFrame(frame) : 0
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    const t = reduced ? 0 : (now - t0) / 1000
    if (view) {
      /* the view turns with the page, step for step: the scroll alone turns it, so the sky, the sheet
         and the Brain all move on the one clock and the Brain comes round from the left with the slide */
      turned = view()
      place()
    }
    /* a bolt landing sends energy through the sheet from where it lands, and lights it there for a moment */
    /* the Brain hangs far behind everything, so as the view turns it drifts slower than the sky in front: it comes
       into sight early in the turn, well before the rack, and glides into place as the turn ends */
    const away = view ? Math.PI * BRAIN_DRIFT * (1 - turned) : 0
    /* the moment the view comes all the way round to face the Brain, it strikes */
    const facing = turned > 0.995
    if (facing && !faced) storm?.strikeNow()
    faced = facing
    /* a page can keep the Brain dark until it says so; the moment it is let on, it comes on with a strike */
    if (storm && brain) {
      const lit = brain()
      if (lit && !storm.sky.visible) storm.strikeNow()
      storm.sky.visible = lit
    }
    const landed = storm?.update(t, camera, away)
    if (landed) {
      struck.copy(landed)
      litUntil = t + STRIKE_LIGHT
      struckAt = t
      field.pulse({ amp: 0.6, decay: 3.4, at: { x: landed.x, z: landed.z } })
    }
    /* the flare: quick up, slow away */
    const since = t - struckAt
    field.setOpacity(fabric * (since < 0.12 ? since / 0.12 : Math.exp(-(since - 0.12) * FABRIC_FADE)))
    field.update(reduced ? 0 : dt, { mass: 0, time: t, lift: 0.5 })
    if (pointer) {
      ray.setFromCamera(ndc, camera)
      if (ray.ray.intersectPlane(ground, hit)) field.setCursor(hit)
    } else field.setCursor(t < litUntil ? struck : null)
    const dist = camera.position.length()
    field.setFade(dist * 0.8, dist * 2.7)
    flow.update(t)
    renderer.render(scene, camera)
  }
  raf = requestAnimationFrame(frame)

  return {
    /* off while the hero is out of view */
    setRunning(on) {
      if (on === running) return
      running = on
      if (on) {
        last = performance.now()
        raf = requestAnimationFrame(frame)
      } else cancelAnimationFrame(raf)
    },
    dispose() {
      running = false
      cancelAnimationFrame(raf)
      sized.disconnect()
      themed.disconnect()
      window.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerleave', onLeave)
      flow.dispose()
      storm?.dispose()
      field.mesh.geometry?.dispose?.()
      renderer.dispose()
    }
  }
}
